use super::*;
use crate::acp::{fork::ForkPoint, types::ForkProtocolResult};
use tokio::time::Instant;

pub(super) struct ActiveTurn {
    pub id: Option<String>,
    pub origin: TurnCompletionOrigin,
    pub retry: Option<RetryLogCursor>,
    pub compaction: Option<CompactionLogCursor>,
    pub error: Option<String>,
    pub cancel_deadline: Option<Instant>,
    pub start_deadline: Option<Instant>,
    pub plan: Option<(String, String)>,
}

pub(super) fn input(blocks: Vec<PromptInputBlock>) -> Vec<Value> {
    let text = |text: String| json!({"type":"text","text":text,"text_elements":[]});
    let image = |data: String, mime: String| json!({"type":"image","url":format!("data:{mime};base64,{data}")});
    blocks
        .into_iter()
        .map(|block| match block {
            PromptInputBlock::Text { text: t } => text(t),
            PromptInputBlock::Image {
                data, mime_type, ..
            } => image(data, mime_type),
            PromptInputBlock::Resource {
                uri,
                mime_type,
                text: t,
                blob,
            } => match (t, blob, mime_type) {
                (Some(body), _, _) => text(format!("[{uri}]\n{body}")),
                (_, Some(data), Some(mime)) if mime.starts_with("image/") => image(data, mime),
                _ => text(format!("[{uri}]({uri})")),
            },
            PromptInputBlock::ResourceLink { uri, name, .. } => text(format!("[{name}]({uri})")),
        })
        .collect()
}

impl Driver {
    pub(super) async fn command(&mut self, cmd: ConnectionCommand) -> Result<(), AcpError> {
        match cmd {
            ConnectionCommand::Prompt {
                blocks,
                user_message,
            } => {
                if let Some(turn) = &self.active {
                    if turn.origin == TurnCompletionOrigin::AgentInitiated {
                        self.interrupt().await?;
                        self.finish("cancelled").await;
                    } else {
                        self.session.error(AcpError::TurnInProgress).await;
                        return Ok(());
                    }
                }
                self.begin(None, TurnCompletionOrigin::Prompt).await?;
                if let Some((message_id, blocks)) = user_message {
                    self.session
                        .emit(AcpEvent::UserMessage { message_id, blocks })
                        .await;
                }
                if let Err(e) = self.prompt(blocks).await {
                    self.session.error(&e).await;
                    self.finish("error").await;
                    if self.rpc.broken {
                        return Err(e);
                    }
                }
            }
            ConnectionCommand::SetMode { mode_id } => {
                if let Err(e) = self.update("mode", &mode_id).await {
                    self.session.error(e).await;
                }
            }
            ConnectionCommand::SetConfigOption {
                config_id,
                value_id,
            } => {
                if let Err(e) = self.update(&config_id, &value_id).await {
                    self.session.error(e).await;
                    self.options().await;
                }
            }
            ConnectionCommand::Cancel => {
                if self.requests.plan.is_some() {
                    // The native turn already ended. Only the local review remains.
                    self.finish("cancelled").await;
                    return Ok(());
                }
                if let Err(e) = self.interrupt().await {
                    if self.rpc.broken {
                        return Err(e);
                    }
                    self.session.error(e).await;
                }
            }
            ConnectionCommand::Steer {
                blocks,
                admitted_turns_completed,
                reply,
            } => {
                let _ = reply.send(self.steer(blocks, admitted_turns_completed).await);
            }
            ConnectionCommand::GoalControl { action, reply } => {
                let result = self.control(action).await;
                if let Some(reply) = reply {
                    let _ = reply.send(result.is_ok());
                }
                if let Err(e) = result {
                    self.session.error(e).await;
                }
            }
            ConnectionCommand::RespondPermission {
                request_id,
                option_id,
            } => {
                resolve_permission(
                    &self.requests.perms,
                    &self.session.state,
                    &self.session.emitter,
                    request_id,
                    option_id,
                )
                .await;
            }
            ConnectionCommand::StopAsyncTask { task_id, reply } => {
                let _ = reply.send(self.stop_terminal(&task_id).await);
            }
            ConnectionCommand::Fork { fork_point, reply } => {
                let result = self.fork(fork_point).await;
                let _ = reply.send(result);
            }
            ConnectionCommand::Disconnect => unreachable!(),
        }
        Ok(())
    }

    async fn begin(
        &mut self,
        id: Option<String>,
        origin: TurnCompletionOrigin,
    ) -> Result<(), AcpError> {
        self.cancel_suggestion().await?;
        let path = self.session.state.read().await.codex_retry_log_path.clone();
        let start = now_epoch_ms();
        self.active = Some(ActiveTurn {
            id,
            origin,
            retry: path
                .clone()
                .map(|p| RetryLogCursor::new(p, self.sid.clone(), start)),
            compaction: path.map(|p| CompactionLogCursor::new(p, self.sid.clone(), start)),
            error: None,
            cancel_deadline: None,
            start_deadline: None,
            plan: None,
        });
        self.events.reset_turn();
        self.session.status(ConnectionStatus::Prompting).await;
        Ok(())
    }

    pub(super) async fn finish(&mut self, reason: &str) {
        let Some(mut active) = self.active.take() else {
            return;
        };
        if let Some(end) = active.compaction.as_mut().and_then(|c| {
            c.finish(
                now_epoch_ms(),
                if reason == "end_turn" {
                    "completed"
                } else {
                    "failed"
                },
            )
        }) {
            self.session.emit(end).await;
        }
        self.clear_requests().await;
        let origin = if active.origin == TurnCompletionOrigin::AgentInitiated
            && self.session.state.read().await.turn_in_flight
        {
            TurnCompletionOrigin::AgentInitiatedSuperseded
        } else {
            active.origin
        };
        self.session
            .emit(AcpEvent::TurnComplete {
                session_id: self.sid.clone(),
                stop_reason: reason.into(),
                agent_type: AgentType::Codex.to_string(),
                origin,
            })
            .await;
        if let Some(inj) = &self.session.injection {
            inj.broker.cancel_by_parent_turn(&self.session.id).await;
        }
        self.session.status(ConnectionStatus::Connected).await;
    }

    pub(super) async fn poll_logs(&mut self) -> Result<(), AcpError> {
        let Some(turn) = self.active.as_mut() else {
            return Ok(());
        };
        if turn.cancel_deadline.is_some_and(|d| d <= Instant::now()) {
            self.finish("cancelled").await;
            return Err(AcpError::codex("Codex did not confirm turn interruption"));
        }
        if turn.id.is_none() && turn.start_deadline.is_some_and(|d| d <= Instant::now()) {
            // A goal can be recorded but blocked from running. The metadata
            // operation is complete. A later native turn is agent-initiated.
            self.finish("end_turn").await;
            return Ok(());
        }
        if let Some(cursor) = &mut turn.compaction {
            if let Some(event) = cursor.poll().await {
                self.session.emit(event).await;
            }
        }
        if let Some(cursor) = &mut turn.retry {
            if let Some(event) = cursor.poll().await {
                self.session.emit(event).await;
            }
        }
        Ok(())
    }

    pub(super) async fn update(&mut self, id: &str, value: &str) -> Result<(), AcpError> {
        let mut next = self.settings.clone();
        let params = next.change(id, value, &self.sid)?;
        self.rpc.call("thread/settings/update", params).await?;
        if id == "mode" {
            // Only propagate explicit changes to forks. Inferred picker labels
            // do not capture the user's full native permissions profile.
            settings::fork_permissions(&mut self.open, value);
        }
        self.settings = next;
        self.options().await;
        Ok(())
    }

    pub(super) async fn prompt(
        &mut self,
        mut blocks: Vec<PromptInputBlock>,
    ) -> Result<(), AcpError> {
        let mut params = self.settings.turn_params(&self.sid);
        let mut method = "turn/start";
        if let [PromptInputBlock::Text { text }] = blocks.as_mut_slice() {
            let (command, args) = text
                .trim()
                .split_once(char::is_whitespace)
                .unwrap_or((text.trim(), ""));
            let args = args.trim();
            match command {
                "/compact" if args.is_empty() => {
                    self.rpc
                        .call("thread/compact/start", json!({"threadId":self.sid}))
                        .await?;
                    return Ok(());
                }
                "/review" => {
                    method = "review/start";
                    let target = if args.is_empty() {
                        json!({"type":"uncommittedChanges"})
                    } else {
                        json!({"type":"custom","instructions":args})
                    };
                    params = json!({"threadId":self.sid,"target":target,"delivery":"inline"});
                }
                "/plan" => {
                    self.update("collaboration_mode", "plan").await?;
                    if args.is_empty() {
                        self.finish("end_turn").await;
                        return Ok(());
                    }
                    *text = args.to_owned();
                    params = self.settings.turn_params(&self.sid);
                }
                "/goal" => {
                    match args {
                        "pause" => self.control(GoalControlAction::Pause).await?,
                        "clear" => self.control(GoalControlAction::Clear).await?,
                        "" => {
                            let result = self
                                .rpc
                                .call("thread/goal/get", json!({"threadId":self.sid}))
                                .await?;
                            if result["goal"].is_null() {
                                self.session
                                    .emit(AcpEvent::ContentDelta {
                                        text: "No goal is set.".into(),
                                        parent_tool_use_id: None,
                                    })
                                    .await;
                            } else {
                                self.last_goal = None;
                                self.goal(&result["goal"]).await;
                            }
                        }
                        _ => {
                            let mut goal =
                                json!({"threadId":self.sid,"origin":"user","status":"active"});
                            if args != "resume" {
                                goal["objective"] = json!(args);
                            }
                            // The CLI starts a native turn on activation. Keep
                            // the submitted prompt open for that turn. Sending
                            // another turn/start would execute the goal twice.
                            let result = self.rpc.call("thread/goal/set", goal).await?;
                            self.goal(&result["goal"]).await;
                            if result["goal"]["status"] == "active" {
                                if let Some(turn) = self.active.as_mut() {
                                    turn.start_deadline =
                                        Some(Instant::now() + Duration::from_secs(5));
                                }
                                return Ok(());
                            }
                        }
                    }
                    self.finish("end_turn").await;
                    return Ok(());
                }
                _ => {}
            }
        }
        if method == "turn/start" {
            append_agent_routes(
                &mut blocks,
                self.session.state.read().await.delegation_enabled,
            );
            params["input"] = Value::Array(input(blocks));
        }
        let result = self.rpc.call(method, params).await?;
        let id = result["turn"]["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                self.rpc.broken = true;
                AcpError::codex("Missing Codex turn id")
            })?;
        if let Some(active) = &mut self.active {
            active.id = Some(id.into());
        }
        Ok(())
    }

    async fn control(&mut self, action: GoalControlAction) -> Result<(), AcpError> {
        let response = match action {
            GoalControlAction::Pause => {
                self.rpc
                    .call(
                        "thread/goal/set",
                        json!({"threadId":self.sid,"origin":"user","status":"paused"}),
                    )
                    .await?
            }
            GoalControlAction::Clear => {
                self.rpc
                    .call("thread/goal/clear", json!({"threadId":self.sid}))
                    .await?
            }
        };
        if let Some(goal) = response.get("goal") {
            self.goal(goal).await;
        } else if response["cleared"] == true {
            self.goal(&Value::Null).await;
        }
        Ok(())
    }

    async fn interrupt(&mut self) -> Result<(), AcpError> {
        let Some(active) = self.active.as_mut() else {
            return Ok(());
        };
        if active.cancel_deadline.is_some() {
            return Ok(());
        }
        active.cancel_deadline = Some(Instant::now() + Duration::from_secs(15));
        let Some(id) = &active.id else {
            // /compact emits turn/started after its acknowledgement.
            return Ok(());
        };
        self.rpc
            .call("turn/interrupt", json!({"threadId":self.sid,"turnId":id}))
            .await?;
        Ok(())
    }

    pub(super) async fn started(&mut self, id: &str) -> Result<(), AcpError> {
        if let Some(turn) = &mut self.active {
            if turn.id.is_none() {
                turn.id = Some(id.to_owned());
                turn.start_deadline = None;
                if turn.cancel_deadline.take().is_some() {
                    self.interrupt().await?;
                }
            }
        } else {
            let claimed = self
                .session
                .state
                .write()
                .await
                .begin_agent_initiated_turn();
            if claimed {
                self.begin(Some(id.to_owned()), TurnCompletionOrigin::AgentInitiated)
                    .await?;
            }
        }
        Ok(())
    }

    async fn steer(
        &mut self,
        blocks: Vec<PromptInputBlock>,
        admitted: u64,
    ) -> Result<SteerOutcome, AcpError> {
        if self.requests.plan.is_some() {
            return Err(AcpError::NoActiveTurn);
        }
        let turn = self
            .active
            .as_ref()
            .filter(|t| t.cancel_deadline.is_none())
            .and_then(|t| t.id.as_deref())
            .ok_or(AcpError::NoActiveTurn)?;
        {
            let state = self.session.state.read().await;
            if !state.turn_in_flight || state.turns_completed != admitted {
                return Err(AcpError::NoActiveTurn);
            }
        }
        if let Some(inj) = &self.session.injection {
            inj.questions
                .cancel_questions_by_parent(&self.session.id)
                .await;
        }
        let result = self
            .rpc
            .call(
                "turn/steer",
                json!({"threadId":self.sid,"expectedTurnId":turn,"input":input(blocks)}),
            )
            .await;
        match result {
            Ok(response) if response["turnId"] == turn => Ok(SteerOutcome::Injected),
            Ok(_) => Err(AcpError::codex("Unexpected Codex steering response")),
            Err(e)
                if !self.rpc.broken && crate::acp::codex_steering::not_consumed(&e.to_string()) =>
            {
                Ok(SteerOutcome::PromptRequired)
            }
            Err(e) => Err(e),
        }
    }

    async fn fork(&mut self, point: Option<ForkPoint>) -> Result<ForkProtocolResult, AcpError> {
        if self.active.is_some() {
            return Err(AcpError::TurnInProgress);
        }
        self.cancel_suggestion().await?;
        let mut params = self.open.clone();
        params["threadId"] = json!(self.sid);
        params["modelProvider"] = json!(self.provider);
        params["excludeTurns"] = json!(true);
        params["model"] = json!(self.settings.model);
        params["serviceTier"] = self.settings.turn_params(&self.sid)["serviceTier"].clone();
        if let Some(effort) = &self.settings.effort {
            params["config"]["model_reasoning_effort"] = json!(effort);
        }
        if let Some(point) = point {
            params["lastTurnId"] = json!(self.fork_turn(point).await?);
        }
        let response = self.rpc.call("thread/fork", params).await?;
        let child = thread_id(&response)?.to_owned();
        if child == self.sid || provider_id(&response) != self.provider.as_deref() {
            return Err(AcpError::codex("Invalid Codex fork identity"));
        }
        let parent = std::mem::replace(&mut self.sid, child.clone());
        self.metadata.goal = None;
        self.open_goal = None;
        self.last_goal = None;
        self.session.state.write().await.goal_active = false;
        self.events = Default::default();
        self.ready().await;
        // Release the writer on the original thread. The fork already owns
        // its thread and the companion, so no second resume is needed.
        if let Err(error) = self
            .rpc
            .call("thread/unsubscribe", json!({"threadId":parent}))
            .await
        {
            tracing::warn!("Could not release Codex fork parent: {error}");
        }
        Ok(ForkProtocolResult {
            original_session_id: parent,
            forked_session_id: child,
        })
    }

    async fn fork_turn(&mut self, point: ForkPoint) -> Result<String, AcpError> {
        let mut params =
            json!({"threadId":self.sid,"sortDirection":"asc","itemsView":"full","limit":50});
        let mut seen = HashSet::new();
        let mut occurrence = 0u32;
        loop {
            let page = self.rpc.call("thread/turns/list", params.clone()).await?;
            for turn in page["data"].as_array().into_iter().flatten() {
                // MaxCode history fingerprints all contiguous assistant text.
                // Native history can split one reply into several message items.
                let mut group = String::new();
                let mut matched = false;
                for item in turn["items"].as_array().into_iter().flatten() {
                    if item["type"] == "agentMessage" {
                        let Some(text) = item["text"].as_str() else {
                            continue;
                        };
                        group.push_str(text);
                        matched |= Some(crate::acp::fork::fingerprint_agent_message(text))
                            == point.message_fingerprint;
                    }
                }
                if matched
                    || (!group.is_empty()
                        && Some(crate::acp::fork::fingerprint_agent_message(&group))
                            == point.message_fingerprint)
                {
                    occurrence += 1;
                    if point.message_occurrence == Some(occurrence) {
                        if let Some(id) = turn["id"].as_str() {
                            return Ok(id.to_owned());
                        }
                    }
                }
            }
            let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
                break;
            };
            if !seen.insert(next.to_owned()) {
                break;
            }
            params["cursor"] = json!(next);
        }
        Err(AcpError::codex(
            "The selected Codex message could not be located for forking",
        ))
    }
}
