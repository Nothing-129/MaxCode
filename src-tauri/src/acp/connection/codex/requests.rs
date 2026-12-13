//! Route Codex server requests through the same human-facing queues as the
//! other drivers. The opaque UI id is independent of Codex's numeric/string
//! RPC id, which can be reused after a request is withdrawn.
use super::*;
use crate::acp::{
    plan_approval::{PlanApprovalAnswer, PlanApprovalDecision},
    question::{self, ElicitationPeer, ElicitationPlan, QuestionOutcome, QuestionSpec},
};

pub(super) enum Response {
    Reply(String, Value),
    Plan(String, Option<PlanApprovalAnswer>),
}

#[derive(Default)]
pub(super) struct Requests {
    pub perms: PendingPermissions<Approval>,
    pending: HashMap<String, Value>,
    questions: HashMap<String, String>,
    pub plan: Option<String>,
    pub rx: Replies,
}

pub(super) struct Replies {
    tx: mpsc::UnboundedSender<Response>,
    receiver: mpsc::UnboundedReceiver<Response>,
}
impl Default for Replies {
    fn default() -> Self {
        let (tx, receiver) = mpsc::unbounded_channel();
        Self { tx, receiver }
    }
}
impl Replies {
    pub async fn recv(&mut self) -> Option<Response> {
        self.receiver.recv().await
    }
}

pub(super) struct Approval {
    key: String,
    tx: mpsc::UnboundedSender<Response>,
    decisions: HashMap<String, Value>,
    denied: Value,
}

impl PermissionResponder for Approval {
    fn respond_selected(mut self, option: String) {
        let response = self.decisions.remove(&option).unwrap_or(self.denied);
        let _ = self.tx.send(Response::Reply(self.key, response));
    }
    fn respond_cancelled(self) {}
    fn is_withdrawn(&self) -> bool {
        false
    }
}

fn command_options(
    params: &Value,
    permission: bool,
) -> Vec<(&'static str, &'static str, &'static str, Value)> {
    if permission {
        return vec![
            (
                "accept",
                "Allow for this turn",
                "allow_once",
                json!({"permissions":params["permissions"],"scope":"turn"}),
            ),
            (
                "decline",
                "Decline",
                "reject_once",
                json!({"permissions":{},"scope":"turn"}),
            ),
        ];
    }
    let available = params["availableDecisions"].as_array();
    [
        ("accept", "Allow once", "allow_once"),
        ("acceptForSession", "Allow for this session", "allow_always"),
        ("decline", "Decline", "reject_once"),
        ("cancel", "Cancel turn", "reject_once"),
    ]
    .into_iter()
    .filter(|(id, _, _)| {
        (*id != "acceptForSession" || params["kind"] != "humanCommand" && available.is_some())
            && available.is_none_or(|v| v.iter().any(|a| a == id))
    })
    .map(|(id, label, kind)| (id, label, kind, json!({"decision":id})))
    .collect()
}

/// Display the actual access being requested even when the assistant's reason
/// omits it. Preserve special paths and glob patterns without expanding them.
fn permission_scope(profile: &Value) -> String {
    let mut scopes = Vec::new();
    if profile["network"]["enabled"] == true {
        scopes.push("network access".to_owned());
    }
    let fs = &profile["fileSystem"];
    for access in ["read", "write"] {
        for path in fs[access]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            scopes.push(format!("{access} {path}"));
        }
    }
    for entry in fs["entries"].as_array().into_iter().flatten() {
        let path = &entry["path"];
        let target = path["path"]
            .as_str()
            .or_else(|| path["pattern"].as_str())
            .map(String::from)
            .unwrap_or_else(|| path.to_string());
        let access = entry["access"].as_str().unwrap_or("access");
        scopes.push(format!("{access} {target}"));
    }
    if scopes.is_empty() {
        profile.to_string()
    } else {
        scopes.join(", ")
    }
}

fn native_questions(params: &Value) -> Option<Vec<QuestionSpec>> {
    let specs = params["questions"]
        .as_array()?
        .iter()
        .map(|q| {
            let options = q["options"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|o| {
                    Some(question::QuestionOption {
                        label: o["label"].as_str()?.into(),
                        description: o["description"].as_str().unwrap_or_default().into(),
                    })
                })
                .collect::<Option<Vec<_>>>()?;
            Some(QuestionSpec {
                id: q["id"].as_str()?.into(),
                question: q["question"].as_str()?.into(),
                header: q["header"].as_str()?.into(),
                multi_select: false,
                options,
                is_secret: q["isSecret"] == true,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    question::validate_specs(&specs).ok()?;
    Some(specs)
}

fn answers(specs: &[QuestionSpec], outcome: &QuestionOutcome) -> Value {
    let mut answers = json!({});
    if !outcome.declined {
        for item in &outcome.answers {
            if let Some(spec) = specs.iter().find(|s| {
                s.question == item.question
                    && s.header == item.header
                    && answers.get(&s.id).is_none()
            }) {
                answers[&spec.id] = json!({"answers":item.selected});
            }
        }
    }
    json!({"answers":answers})
}

impl Driver {
    pub(super) async fn clear_requests(&mut self) {
        self.requests.pending.clear();
        self.requests.questions.clear();
        self.requests.plan = None;
        drain_permissions(
            &self.requests.perms,
            &self.session.state,
            &self.session.emitter,
        )
        .await;
        if let Some(inj) = &self.session.injection {
            inj.questions
                .cancel_questions_by_parent(&self.session.id)
                .await;
            inj.plan_approvals
                .cancel_plan_approvals_by_parent(&self.session.id)
                .await;
        }
    }

    pub(super) async fn withdraw(&mut self, id: &Value) {
        let Some(key) = self
            .requests
            .pending
            .iter()
            .find_map(|(k, v)| (v == id).then(|| k.clone()))
        else {
            return;
        };
        self.requests.pending.remove(&key);
        if let Some(q) = self.requests.questions.remove(&key) {
            if let Some(inj) = &self.session.injection {
                inj.questions.cancel_question(&self.session.id, &q).await;
            }
        } else {
            withdraw_permission(
                &self.requests.perms,
                &self.session.state,
                &self.session.emitter,
                key,
            )
            .await;
        }
    }

    pub(super) async fn respond(&mut self, response: Response) -> Result<(), AcpError> {
        match response {
            Response::Reply(key, result) => {
                self.requests.questions.remove(&key);
                if let Some(id) = self.requests.pending.remove(&key) {
                    self.rpc.write(json!({"id":id,"result":result})).await?;
                }
            }
            Response::Plan(id, answer) => {
                if self.requests.plan.as_deref() != Some(&id) {
                    return Ok(());
                }
                self.requests.plan = None;
                let Some(answer) = answer else {
                    self.finish("cancelled").await;
                    return Ok(());
                };
                let text = match answer.decision {
                    PlanApprovalDecision::Approve | PlanApprovalDecision::Abandon => {
                        if let Err(e) = self.update("collaboration_mode", "default").await {
                            self.session.error(e).await;
                            self.finish("error").await;
                            return Ok(());
                        }
                        if answer.decision == PlanApprovalDecision::Approve {
                            "Implement the approved plan.".to_owned()
                        } else {
                            String::new()
                        }
                    }
                    PlanApprovalDecision::RequestChanges => answer.normalized_feedback(),
                };
                if text.is_empty() {
                    self.finish("end_turn").await;
                    return Ok(());
                }
                if let Some(active) = &mut self.active {
                    active.id = None;
                }
                self.events.reset_turn();
                // Feedback is plain text even if the reviewer typed a slash command.
                let mut params = self.settings.turn_params(&self.sid);
                params["input"] = Value::Array(turns::input(vec![PromptInputBlock::Text { text }]));
                match self.rpc.call("turn/start", params).await {
                    Ok(result) => {
                        let id = result["turn"]["id"]
                            .as_str()
                            .ok_or_else(|| AcpError::codex("Missing review turn id"))?;
                        if let Some(active) = &mut self.active {
                            active.id = Some(id.to_owned());
                        }
                    }
                    Err(error) => {
                        self.session.error(error).await;
                        self.finish("error").await;
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) async fn review_plan(&mut self, item: String, plan: String) -> bool {
        let Some(inj) = &self.session.injection else {
            return false;
        };
        let Some(approval) = inj
            .plan_approvals
            .register_plan_approval(&self.session.id, item, plan)
            .await
        else {
            return false;
        };
        self.requests.plan = Some(approval.approval_id.clone());
        let tx = self.requests.rx.tx.clone();
        tokio::spawn(async move {
            let _ = tx.send(Response::Plan(
                approval.approval_id,
                approval.answer_rx.await.ok(),
            ));
        });
        true
    }

    async fn ask(
        &mut self,
        key: String,
        specs: Vec<QuestionSpec>,
        yielding: bool,
        form: Option<question::ElicitationQuestions>,
    ) {
        let declined = if form.is_some() {
            json!({"action":"decline","content":null,"_meta":null})
        } else {
            json!({"answers":{}})
        };
        let registered = if let Some(inj) = &self.session.injection {
            if !inj.ask.is_enabled().await {
                None
            } else if yielding {
                inj.questions
                    .register_yielding_question(&self.session.id, specs.clone())
                    .await
            } else {
                inj.questions
                    .register_question(&self.session.id, specs.clone())
                    .await
            }
        } else {
            None
        };
        let tx = self.requests.rx.tx.clone();
        let Some(registered) = registered else {
            let _ = tx.send(Response::Reply(key, declined));
            return;
        };
        self.requests
            .questions
            .insert(key.clone(), registered.question_id);
        tokio::spawn(async move {
            let result = match registered.answer_rx.await {
                Ok(outcome) => {
                    if let Some(form) = form {
                        serde_json::to_value(question::build_elicitation_response(&form, &outcome))
                            .unwrap_or(declined)
                    } else {
                        answers(&specs, &outcome)
                    }
                }
                Err(_) => declined,
            };
            let _ = tx.send(Response::Reply(key, result));
        });
    }

    pub(super) async fn server_request(
        &mut self,
        method: &str,
        id: Value,
        mut params: Value,
    ) -> Result<(), AcpError> {
        if self.requests.pending.values().any(|v| v == &id) {
            return Err(AcpError::codex("Duplicate Codex server request id"));
        }
        if params["turnId"]
            .as_str()
            .is_some_and(|turn| self.active.as_ref().and_then(|a| a.id.as_deref()) != Some(turn))
        {
            return self
                .rpc
                .write(json!({"id":id,"error":{"code":-32602,"message":"Inactive Codex turn"}}))
                .await;
        }
        let key = uuid::Uuid::new_v4().to_string();
        self.requests.pending.insert(key.clone(), id.clone());
        let mut decisions = HashMap::new();
        let mut options = vec![];
        let mut title = params["command"]
            .as_str()
            .or_else(|| params["reason"].as_str())
            .unwrap_or("Codex permission request")
            .to_owned();
        let mut kind = "execute";
        let denied = match method {
            "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval" => {
                let permission = method == "item/permissions/requestApproval";
                if permission {
                    title.push_str(" — ");
                    title.push_str(&permission_scope(&params["permissions"]));
                }
                if method == "item/fileChange/requestApproval" {
                    kind = "edit";
                    if let Some(item) = params["itemId"]
                        .as_str()
                        .and_then(|id| self.events.edits.get(id))
                    {
                        params["changes"] = events::file_changes(item).0;
                    }
                }
                for (id, name, kind, result) in command_options(&params, permission) {
                    options.push(PermissionOptionInfo {
                        option_id: id.into(),
                        name: name.into(),
                        kind: kind.into(),
                        meta: None,
                    });
                    decisions.insert(id.to_owned(), result);
                }
                if permission {
                    json!({"permissions":{},"scope":"turn"})
                } else if !decisions.contains_key("decline") && decisions.contains_key("cancel") {
                    json!({"decision":"cancel"})
                } else {
                    json!({"decision":"decline"})
                }
            }
            "item/tool/requestUserInput" => {
                if let Some(specs) = native_questions(&params) {
                    self.ask(key, specs, params["isBlocking"] == false, None)
                        .await;
                    return Ok(());
                }
                json!({"answers":{}})
            }
            "mcpServer/elicitation/request" => {
                let declined = json!({"action":"decline","content":null,"_meta":null});
                params["sessionId"] = json!(self.sid);
                if params["_meta"].is_null() {
                    params["_meta"] = json!({});
                }
                match question::classify_elicitation(&params, ElicitationPeer::Codex(None)) {
                    Ok(ElicitationPlan::Questions(form)) => {
                        self.ask(key, form.specs.clone(), false, Some(form)).await;
                        return Ok(());
                    }
                    Ok(ElicitationPlan::Approval(approval)) => {
                        title = approval.message.clone();
                        for option in &approval.options {
                            options.push(PermissionOptionInfo {
                                option_id: option.option_id.clone(),
                                name: option.label.clone(),
                                kind: option.kind.into(),
                                meta: None,
                            });
                            let mut result = serde_json::to_value(
                                question::build_elicitation_approval_response(
                                    &approval,
                                    &option.option_id,
                                ),
                            )
                            .unwrap_or_else(|_| declined.clone());
                            if let Some(persist) = result.pointer("/content/persist").cloned() {
                                result["content"] = json!({});
                                result["_meta"] = json!({"persist":persist});
                            }
                            decisions.insert(option.option_id.clone(), result);
                        }
                    }
                    Err(_) => {}
                }
                declined
            }
            _ => {
                self.requests.pending.remove(&key);
                return self.rpc.write(json!({"id":id,"error":{"code":-32601,"message":"Unsupported Codex server request"}})).await;
            }
        };
        if options.is_empty() {
            self.requests.pending.remove(&key);
            return self.rpc.write(json!({"id":id,"result":denied})).await;
        }
        // The dialog hides unstructured content when it can show the actual
        // command or diff. Put the reason in the shared permission metadata.
        let mut details = Vec::new();
        if let Some(reason) = params["reason"].as_str().filter(|s| !s.trim().is_empty()) {
            details.push(reason.to_owned());
        }
        if let Some(host) = params["networkApprovalContext"]["host"].as_str() {
            details.push(format!("Network access to {host}"));
        }
        if let Some(root) = params["grantRoot"].as_str() {
            details.push(format!("Write access to {root}"));
        }
        if params["additionalPermissions"].is_object() {
            details.push(permission_scope(&params["additionalPermissions"]));
        }
        let heading = match method {
            "item/fileChange/requestApproval" => "Make edits?",
            "item/commandExecution/requestApproval" => "Run command?",
            "item/permissions/requestApproval" => "Allow additional permissions?",
            _ => &title,
        };
        let mut tool_call = json!({
            "toolCallId":params["itemId"].as_str().unwrap_or(&key),
            "title":title, "kind":kind, "status":"pending", "rawInput":params,
            "_meta":{"permission":{"version":1, "title":heading}},
            "content":[{"type":"content","content":{"type":"text","text":title}}]
        });
        if !details.is_empty() {
            tool_call["_meta"]["permission"]["description"] = json!(details.join("\n"));
        }
        let responder = Approval {
            key: key.clone(),
            tx: self.requests.rx.tx.clone(),
            decisions,
            denied,
        };
        let card = QueuedPermission {
            request_id: key,
            tool_call,
            options,
        };
        admit_card(
            &self.requests.perms,
            &self.session.state,
            &self.session.emitter,
            responder,
            card,
        )
        .await;
        Ok(())
    }
}
