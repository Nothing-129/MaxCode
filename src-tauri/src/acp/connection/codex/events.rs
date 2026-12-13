use super::*;
use crate::acp::{codex_context::ContextReadings, codex_goal};

#[derive(Default)]
pub(super) struct Events {
    readings: ContextReadings,
    streamed: HashMap<String, usize>,
    completed: HashSet<String>,
    tools: HashSet<String>,
    pub edits: HashMap<String, Value>,
    subagents: HashMap<String, (String, String)>,
    pub terminals: terminals::Terminals,
    prediction_turn: Option<String>,
}

impl Events {
    pub fn reset_turn(&mut self) {
        self.readings.turn_started();
        self.streamed.clear();
        self.completed.clear();
        // Background processes and subagents can complete in a later turn.
        // Their final update still belongs to the original tool card.
        self.tools.clear();
        self.tools.extend(self.terminals.commands.iter().cloned());
        self.tools
            .extend(self.subagents.values().map(|(id, _)| id.clone()));
        self.edits.clear();
        self.prediction_turn = None;
    }
}

impl Driver {
    pub(super) async fn goal(&mut self, goal: &Value) {
        if self.last_goal.as_ref() == Some(goal) {
            return;
        }
        self.last_goal = Some(goal.clone());
        let Some(marker) = codex_goal::next_goal_marker(&mut self.open_goal, goal) else {
            return;
        };
        self.session.state.write().await.goal_active = self.open_goal.is_some();
        self.goal_seq += 1;
        self.session
            .emit(AcpEvent::ToolCall {
                tool_call_id: codex_goal::goal_tool_call_id(self.goal_seq),
                title: marker.title,
                kind: "other".into(),
                status: "completed".into(),
                content: None,
                raw_input: Some(marker.input_json),
                raw_output: Some(marker.output_json),
                locations: None,
                meta: None,
                images: None,
            })
            .await;
    }

    async fn progress(&mut self, native: bool) {
        if let Some(turn) = &mut self.active {
            let now = now_epoch_ms();
            if let Some(cursor) = &mut turn.retry {
                cursor.observe_output(now);
            }
            if let Some(cursor) = &mut turn.compaction {
                let end = if native {
                    cursor.observe_native(now)
                } else {
                    cursor.finish(now, "completed")
                };
                if let Some(end) = end {
                    self.session.emit(end).await;
                }
            }
        }
    }

    async fn text(&mut self, id: &str, text: &str, thinking: bool, complete: bool) {
        if self.events.completed.contains(id) {
            return;
        }
        let offset = self.events.streamed.entry(id.to_owned()).or_default();
        let delta = if complete {
            self.events.completed.insert(id.into());
            text.get(*offset..).unwrap_or_default()
        } else {
            text
        };
        if delta.is_empty() {
            return;
        }
        *offset += delta.len();
        self.progress(false).await;
        let event = if thinking {
            AcpEvent::Thinking {
                text: delta.into(),
                parent_tool_use_id: None,
            }
        } else {
            AcpEvent::ContentDelta {
                text: delta.into(),
                parent_tool_use_id: None,
            }
        };
        self.session.emit(event).await;
    }

    async fn completed(&mut self, turn: &Value) -> Result<(), AcpError> {
        let Some(active) = self.active.as_mut() else {
            return Ok(());
        };
        if turn["id"].as_str() != active.id.as_deref() || self.requests.plan.is_some() {
            return Ok(());
        }
        match turn["status"].as_str() {
            Some("completed") if active.error.is_none() => {
                if self.settings.collaboration == "plan" {
                    if let Some((id, plan)) = active.plan.take() {
                        if self.review_plan(id, plan).await {
                            return Ok(());
                        }
                    }
                }
                self.finish("end_turn").await;
                if self.suggestions && self.open_goal.is_none() {
                    if let Some(id) = turn["id"].as_str() {
                        self.events.prediction_turn = Some(id.to_owned());
                        if let Err(e) = self
                            .rpc
                            .call(
                                "thread/prediction/request",
                                json!({"threadId":self.sid,"sourceTurnId":id}),
                            )
                            .await
                        {
                            if self.rpc.broken {
                                return Err(e);
                            }
                            self.suggestions = false;
                        }
                    }
                }
            }
            Some("interrupted") => self.finish("cancelled").await,
            _ => {
                let msg = turn["error"]["message"]
                    .as_str()
                    .or(active.error.as_deref())
                    .unwrap_or("Codex turn failed");
                let info = &turn["error"]["codexErrorInfo"];
                let category = match info.as_str() {
                    Some("usageLimitExceeded" | "contextWindowExceeded") => "limit",
                    Some("unauthorized") => "access",
                    _ => "service",
                };
                let mut record = SessionFailureRecord {
                    id: format!("codex:{}", turn["id"]),
                    revision: 1,
                    title: msg.into(),
                    details: turn["error"]["additionalDetails"]
                        .as_str()
                        .map(String::from),
                    severity: "error".into(),
                    category: category.into(),
                    actions: vec![],
                    resolved: false,
                    echoed_in_reply: false,
                };
                reclassify_codex_spend_limit(&mut record);
                self.session.emit(AcpEvent::SessionFailure { record }).await;
                self.session.error(msg).await;
                self.finish(if category == "access" {
                    "auth_required"
                } else {
                    "error"
                })
                .await;
            }
        }
        self.refresh_terminals().await?;
        Ok(())
    }

    pub(super) async fn notify(&mut self, method: &str, params: Value) -> Result<(), AcpError> {
        // Account, goal and background-process updates can outlive a turn.
        match method {
            "turn/started" => {
                if let Some(id) = params["turn"]["id"].as_str() {
                    self.started(id).await?;
                }
            }
            "turn/completed" => self.completed(&params["turn"]).await?,
            "serverRequest/resolved" => self.withdraw(&params["requestId"]).await,
            "thread/goal/updated" => self.goal(&params["goal"]).await,
            "thread/goal/cleared" => self.goal(&Value::Null).await,
            "thread/settings/updated" => {
                let settings = &params["threadSettings"];
                if let Some(provider) = settings["modelProvider"].as_str() {
                    if self
                        .provider
                        .as_deref()
                        .is_some_and(|saved| saved != provider)
                    {
                        return Err(AcpError::codex(
                            "Codex unexpectedly changed this thread's provider",
                        ));
                    }
                }
                if self.settings.observe(settings) {
                    self.options().await;
                }
            }
            "thread/name/updated" => {
                if let Some(title) = params["threadName"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                {
                    self.session
                        .emit(AcpEvent::NativeSessionTitle {
                            title: title.into(),
                        })
                        .await;
                }
            }
            "thread/prediction/updated"
                if self.suggestions
                    && self.active.is_none()
                    && self
                        .events
                        .prediction_turn
                        .as_ref()
                        .is_some_and(|id| params["sourceTurnId"] == *id) =>
            {
                let text = params["result"]["text"].as_str().map(str::to_owned);
                self.session.emit(AcpEvent::PromptSuggestion { text }).await;
            }
            "warning" | "configWarning" | "guardianWarning" => {
                if let Some(title) = params["message"]
                    .as_str()
                    .or_else(|| params["summary"].as_str())
                {
                    self.session
                        .emit(AcpEvent::SessionNotice {
                            notice: SessionNotice {
                                title: title.into(),
                                description: params["details"].as_str().map(str::to_owned),
                                severity: "warning".into(),
                            },
                        })
                        .await;
                }
            }
            "thread/closed" if params["threadId"] == self.sid => {
                return Err(AcpError::ProcessExited)
            }
            _ => {
                let in_turn = self.active.as_ref().is_some_and(|t| {
                    params["turnId"]
                        .as_str()
                        .is_none_or(|id| Some(id) == t.id.as_deref())
                });
                let background = method == "item/completed"
                    && params["item"]["id"]
                        .as_str()
                        .is_some_and(|id| self.events.terminals.commands.contains(id));
                if in_turn || background {
                    self.turn_event(method, params).await;
                }
            }
        }
        Ok(())
    }

    async fn turn_event(&mut self, method: &str, mut p: Value) {
        let id = p["itemId"].as_str().unwrap_or_default();
        let delta = p["delta"].as_str().unwrap_or_default();
        match method {
            "item/agentMessage/delta" | "item/plan/delta" => {
                self.text(id, delta, false, false).await
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                self.text(id, delta, true, false).await
            }
            "item/started" | "item/completed" => {
                self.item(p["item"].take(), method == "item/completed")
                    .await
            }
            "item/commandExecution/outputDelta"
            | "item/fileChange/outputDelta"
            | "item/mcpToolCall/progress" => {
                let text = p["message"].as_str().unwrap_or(delta);
                self.progress(false).await;
                self.session
                    .emit(AcpEvent::ToolCallUpdate {
                        tool_call_id: id.into(),
                        title: None,
                        status: None,
                        content: None,
                        raw_input: None,
                        raw_output: Some(text.into()),
                        raw_output_append: Some(true),
                        locations: None,
                        meta: None,
                        images: None,
                    })
                    .await;
            }
            "item/fileChange/patchUpdated" => {
                self.item(
                    json!({"type":"fileChange","id":id,"changes":p["changes"]}),
                    false,
                )
                .await;
            }
            "thread/tokenUsage/updated" => {
                let tokens = &p["tokenUsage"];
                if let (Some(used), Some(size)) = (
                    tokens["last"]["totalTokens"].as_u64(),
                    tokens["modelContextWindow"].as_u64(),
                ) {
                    if size > 0 && self.events.readings.admit(used) {
                        self.session
                            .emit(AcpEvent::UsageUpdate { used, size })
                            .await;
                    }
                }
            }
            "turn/plan/updated" => {
                let entries = p["plan"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| {
                        Some(PlanEntryInfo {
                            content: entry["step"].as_str()?.into(),
                            priority: "medium".into(),
                            status: match entry["status"].as_str() {
                                Some("inProgress") => "in_progress",
                                Some("completed") => "completed",
                                _ => "pending",
                            }
                            .into(),
                        })
                    })
                    .collect();
                self.session.emit(AcpEvent::PlanUpdate { entries }).await;
            }
            "error" => {
                let err = &p["error"];
                let message = err["message"].as_str().unwrap_or("Codex error").to_owned();
                if p["willRetry"] == true {
                    let error_status = err["codexErrorInfo"]
                        .as_object()
                        .and_then(|o| o.values().find_map(|v| v["httpStatusCode"].as_i64()));
                    self.session
                        .emit(AcpEvent::TurnRetrying {
                            message,
                            error_status,
                            attempt: None,
                            max_retries: None,
                            retry_delay_ms: None,
                            retry_at_ms: None,
                        })
                        .await;
                } else if let Some(active) = &mut self.active {
                    active.error = Some(message);
                }
            }
            _ => {}
        }
    }

    async fn item(&mut self, item: Value, done: bool) {
        let (Some(id), Some(kind)) = (item["id"].as_str(), item["type"].as_str()) else {
            return;
        };
        if self.events.completed.contains(id) {
            return;
        }
        match kind {
            "agentMessage" | "plan" => {
                if done {
                    let text = item["text"].as_str().unwrap_or_default();
                    self.text(id, text, false, true).await;
                    if kind == "plan" && !text.trim().is_empty() {
                        if let Some(turn) = &mut self.active {
                            turn.plan = Some((id.into(), text.into()));
                        }
                    }
                }
                return;
            }
            "reasoning" => {
                if done && !self.events.streamed.contains_key(id) {
                    let mut text = string_list(&item["summary"]);
                    if text.is_empty() {
                        text = string_list(&item["content"]);
                    }
                    self.text(id, &text, true, true).await;
                }
                return;
            }
            "webSearch" => self.events.readings.web_search_ran(),
            "fileChange" => {
                if done {
                    self.events.edits.remove(id);
                } else {
                    self.events.edits.insert(id.into(), item["changes"].clone());
                }
            }
            "userMessage" | "hookPrompt" | "functionCallOutput" => return,
            _ => {}
        }
        self.progress(kind == "contextCompaction").await;
        let mut tool = Tool::new(id, kind, &item, done);
        if kind == "subAgentActivity" {
            let meta = json!({"codex":{"subagent":{"threadId":item["agentThreadId"],"activity":item["kind"],"path":item["agentPath"]}}});
            match classify_codex_subagent_activity(AgentType::Codex, meta.as_object()) {
                CodexSubagentActivity::Started {
                    thread_id: Some(t),
                    input,
                } => {
                    if self.events.subagents.contains_key(&t) {
                        return;
                    }
                    self.events.subagents.insert(t, (id.into(), input.clone()));
                    tool.input = Some(input);
                    tool.status = "in_progress";
                }
                CodexSubagentActivity::Terminal { thread_id, kind } => {
                    let Some((launch, input)) = self.events.subagents.remove(&thread_id) else {
                        return;
                    };
                    tool.id = launch;
                    tool.input = Some(codex_subagent_terminal_input(&input, &kind));
                    tool.status = if kind == "completed" {
                        "completed"
                    } else {
                        "failed"
                    };
                }
                _ => return,
            }
            tool.title = "Agent".into();
        }
        if kind == "commandExecution" {
            if done {
                self.terminal_finished(id, tool.status).await;
            } else {
                self.events.terminals.commands.insert(id.to_owned());
            }
        }
        if done {
            self.events.completed.insert(id.into());
        }
        let initial = self.events.tools.insert(tool.id.clone());
        self.session.emit(tool.event(initial)).await;
    }
}

fn string_list(value: &Value) -> String {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join("\n")
}

struct Tool {
    id: String,
    title: String,
    kind: &'static str,
    status: &'static str,
    input: Option<String>,
    output: Option<String>,
    content: Option<String>,
    meta: Option<Value>,
    locations: Option<Value>,
    images: Option<Vec<ToolCallImageInfo>>,
}

/// Both the live tool renderer and the approval dialog read the same
/// path-keyed map of unified diffs. Native App Server sends an array.
pub(super) fn file_changes(entries: &Value) -> (Value, Vec<Value>) {
    let mut changes = serde_json::Map::new();
    let mut locations = vec![];
    for change in entries.as_array().into_iter().flatten() {
        let Some(path) = change["path"].as_str() else {
            continue;
        };
        let dest = change["kind"]["move_path"].as_str().unwrap_or(path);
        locations.push(json!({"path":dest}));
        let diff = change["diff"].as_str().unwrap_or_default();
        let patch = match change["kind"]["type"].as_str() {
            Some("add") => build_new_file_diff(dest, diff),
            Some("delete") => {
                let lines = diff.split('\n');
                let count = lines.clone().count();
                let mut patch = format!("--- a/{path}\n+++ /dev/null\n@@ -1,{count} +0,0 @@");
                for line in lines {
                    patch.push_str("\n-");
                    patch.push_str(line);
                }
                patch
            }
            _ if diff.starts_with("--- ") || diff.starts_with("diff --git ") => {
                normalize_git_patch(diff, dest).unwrap_or_else(|| diff.into())
            }
            _ => format!("--- a/{path}\n+++ b/{dest}\n{diff}"),
        };
        changes.insert(dest.to_owned(), json!({"diff":patch}));
    }
    (Value::Object(changes), locations)
}

impl Tool {
    fn new(id: &str, kind: &str, item: &Value, done: bool) -> Self {
        let mut tool = Self {
            id: id.into(),
            title: kind.into(),
            kind: "other",
            status: if !done {
                "in_progress"
            } else if matches!(
                item["status"].as_str(),
                Some("failed" | "declined" | "interrupted")
            ) || item["success"] == false
            {
                "failed"
            } else {
                "completed"
            },
            input: None,
            output: None,
            content: None,
            meta: None,
            locations: None,
            images: None,
        };
        match kind {
            "commandExecution" => {
                tool.kind = "execute";
                let command = item["command"].as_str().unwrap_or_default();
                tool.title = command.into();
                tool.input = Some(json!({"command":command,"cwd":item["cwd"]}).to_string());
                if let Some([action]) = item["commandActions"].as_array().map(Vec::as_slice) {
                    let path = action["path"].as_str().unwrap_or(".");
                    match action["type"].as_str() {
                        Some("read") => {
                            tool.kind = "read";
                            tool.title = format!("Read file '{path}'");
                            tool.input = Some(json!({"file_path":path}).to_string());
                        }
                        Some("search") => {
                            let query = action["query"].as_str().unwrap_or_default();
                            tool.kind = "search";
                            tool.title = format!("Search for '{query}' in {path}");
                            tool.input = Some(json!({"pattern":query,"path":path}).to_string());
                            tool.meta = Some(json!({"maxcode.codexSearchAction":true}));
                        }
                        Some("listFiles") => {
                            tool.kind = "search";
                            tool.title = format!("List files in '{path}'");
                            tool.input = Some(json!({"path":path}).to_string());
                        }
                        _ => {}
                    }
                }
                if done {
                    tool.output = if let Some(code) = item["exitCode"].as_i64() {
                        let output = item["aggregatedOutput"].as_str().unwrap_or_default();
                        Some(json!({"formatted_output":output, "exit_code":code}).to_string())
                    } else {
                        item["aggregatedOutput"].as_str().map(str::to_owned)
                    };
                }
            }
            "fileChange" => {
                tool.kind = "edit";
                tool.title = "Apply patch".into();
                let (changes, locations) = file_changes(&item["changes"]);
                let mut input = json!({});
                if let [location] = locations.as_slice() {
                    input["file_path"] = location["path"].clone();
                }
                input["changes"] = changes;
                tool.input = Some(input.to_string());
                tool.locations = Some(Value::Array(locations));
            }
            "mcpToolCall" | "dynamicToolCall" => {
                let name = item["tool"].as_str().unwrap_or(kind);
                if let Some(server) = item["server"].as_str() {
                    // The renderer recognizes this envelope before guessing the
                    // tool type from arguments (including patches and task ids).
                    tool.title = format!("{server}: {name}");
                    tool.input = Some(
                        json!({"server":server,"tool":name,"arguments":item["arguments"]})
                            .to_string(),
                    );
                } else {
                    tool.title = name.into();
                    tool.input = Some(item["arguments"].to_string());
                }
                if done {
                    tool.output = Some(if kind == "mcpToolCall" {
                        let mut result = item["result"].clone();
                        // Keep image bytes only in the image channel, outside the
                        // textual output rendered and indexed by the transcript.
                        let mut images = vec![];
                        if let Some(content) =
                            result.get_mut("content").and_then(Value::as_array_mut)
                        {
                            for block in content {
                                if block["type"] != "image" {
                                    continue;
                                }
                                let Some(mime) = block["mimeType"]
                                    .as_str()
                                    .filter(|m| m.starts_with("image/"))
                                    .map(String::from)
                                else {
                                    continue;
                                };
                                if let Value::String(data) = block["data"].take() {
                                    images.push(ToolCallImageInfo {
                                        data,
                                        mime_type: mime,
                                        uri: None,
                                    });
                                }
                            }
                        }
                        if !images.is_empty() {
                            tool.images = Some(images);
                        }
                        json!({"result":result,"error":item["error"]}).to_string()
                    } else {
                        item["contentItems"].to_string()
                    });
                }
            }
            "imageGeneration" => {
                tool.title = "Image generation".into();
                tool.content = item["revisedPrompt"]
                    .as_str()
                    .map(|s| format!("Revised prompt: {s}"));
                if let Some(data) = item["result"].as_str().filter(|s| !s.is_empty()) {
                    tool.images = Some(vec![ToolCallImageInfo {
                        data: data.into(),
                        mime_type: "image/png".into(),
                        uri: item["savedPath"].as_str().map(str::to_owned),
                    }]);
                }
            }
            "contextCompaction" => {
                tool.title = "Context compaction".into();
                tool.kind = "think";
                tool.meta = Some(json!({"contextCompaction":{"version":1}}));
            }
            "webSearch" => {
                tool.kind = "search";
                tool.title = "WebSearch".into();
                tool.input = Some(item.to_string());
                tool.output = item
                    .get("results")
                    .filter(|v| v.is_array())
                    .map(Value::to_string);
            }
            "imageView" => {
                tool.kind = "read";
                tool.title = "View image".into();
                tool.input = Some(json!({"file_path":item["path"]}).to_string());
            }
            "collabAgentToolCall" => {
                tool.title = item["tool"].as_str().unwrap_or(kind).into();
                tool.input = Some(item.to_string());
            }
            _ => tool.input = Some(item.to_string()),
        }
        tool
    }

    fn event(self, initial: bool) -> AcpEvent {
        if initial {
            AcpEvent::ToolCall {
                tool_call_id: self.id,
                title: self.title,
                kind: self.kind.into(),
                status: self.status.into(),
                content: self.content,
                raw_input: self.input,
                raw_output: self.output,
                locations: self.locations,
                meta: self.meta,
                images: self.images,
            }
        } else {
            AcpEvent::ToolCallUpdate {
                tool_call_id: self.id,
                title: Some(self.title),
                status: Some(self.status.into()),
                content: self.content,
                raw_input: self.input,
                raw_output: self.output,
                raw_output_append: Some(false),
                locations: self.locations,
                meta: self.meta,
                images: self.images,
            }
        }
    }
}
