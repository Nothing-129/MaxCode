//! Native Codex driver. Only the process owner, commands, event stream and
//! session snapshot are shared with ACP. No ACP messages cross this boundary.
mod events;
mod requests;
mod rpc;
mod settings;
mod suggestions;
mod terminals;
mod turns;

use super::*;
use crate::acp::{codex_compaction::CompactionLogCursor, codex_retry::RetryLogCursor};
use crate::acp_transcript::now_epoch_ms;
use serde_json::{json, Value};
use settings::Settings;
use std::time::Duration;

pub(in crate::acp) fn initialize_params() -> Value {
    json!({
        "clientInfo":{"name":"maxcode","title":"MaxCode","version":env!("CARGO_PKG_VERSION")},
        "capabilities":{"experimentalApi":true,"requiredHumanApproval":true}
    })
}

struct Session {
    id: String,
    state: Arc<RwLock<SessionState>>,
    emitter: EventEmitter,
    injection: Option<DelegationInjection>,
}

impl Session {
    async fn emit(&self, event: AcpEvent) {
        emit_with_state(&self.state, &self.emitter, event).await;
    }

    async fn status(&self, status: ConnectionStatus) {
        self.emit(AcpEvent::StatusChanged { status }).await;
    }

    async fn error(&self, message: impl ToString) {
        self.emit(AcpEvent::Error {
            message: message.to_string(),
            agent_type: AgentType::Codex.to_string(),
            code: None,
            details: None,
            terminal: false,
        })
        .await;
    }

    async fn configure(&self, cwd: &Path, policy: HostToolsPolicy, config: &mut Value) {
        let mut servers = vec![];
        // The CLI loads the user's own MCP settings (including disabled entries,
        // headers and trust decisions). Add only the per-connection companion.
        let companion = if let Some(inj) = &self.injection {
            let tasks = self.state.read().await.owner_window_label == "work_task";
            inject_maxcode_mcp(&mut servers, inj, &self.id, cwd, tasks, policy).await
        } else {
            None
        };
        let mut s = self.state.write().await;
        s.native_steering_available = true;
        s.goal_actions = Some(vec!["pause".into(), "clear".into()]);
        if let Some(c) = companion {
            s.delegation_token = Some(c.token);
            s.delegation_enabled = c.delegation_enabled;
            s.feedback_tool_available = c.feedback_available;
        }
        for server in servers {
            if let McpServer::Stdio(server) = server {
                config["mcp_servers.maxcode-mcp"] = json!({
                    "command":server.command,"args":server.args,"enabled":true
                });
            }
        }
    }
}

struct Driver {
    session: Session,
    rpc: rpc::Rpc,
    sid: String,
    provider: Option<String>,
    open: Value,
    settings: Settings,
    active: Option<turns::ActiveTurn>,
    requests: requests::Requests,
    events: events::Events,
    open_goal: Option<String>,
    goal_seq: u64,
    last_goal: Option<Value>,
    suggestions: suggestions::Suggestions,
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn run(
    mut agent: AcpAgent,
    refill: Option<oneshot::Sender<()>>,
    id: String,
    cwd: PathBuf,
    session_id: Option<String>,
    commands: mpsc::Receiver<ConnectionCommand>,
    handshake: CancellationToken,
    emitter: EventEmitter,
    state: Arc<RwLock<SessionState>>,
    preferred_mode: Option<String>,
    values: BTreeMap<String, String>,
    injection: Option<DelegationInjection>,
    policy: HostToolsPolicy,
    env: &BTreeMap<String, String>,
) -> Result<(), AcpError> {
    let session = Session {
        id,
        state,
        emitter,
        injection,
    };
    let io = agent
        .open_stdio()
        .map_err(|e| AcpError::SpawnFailed(agent_error_text(&e)))?;
    let mut rpc = rpc::Rpc::new(io.input, io.output, io.unread);
    let suggestions = session.state.read().await.wants_prompt_suggestions
        && env
            .get(CODEX_PROMPT_SUGGESTIONS_ENV)
            .cloned()
            .or_else(|| std::env::var(CODEX_PROMPT_SUGGESTIONS_ENV).ok())
            .is_none_or(|v| v != "false");
    let drive = async {
        if !io.initialized {
            let init = rpc.call("initialize", initialize_params()).await?;
            if !init["userAgent"].is_string() {
                return Err(AcpError::codex(
                    "Expected a Codex App Server initialize response",
                ));
            }
        }
        rpc.write(json!({"method":"initialized"})).await?;
        if let Some(kickoff) = refill {
            let _ = kickoff.send(());
        }
        session
            .emit(AcpEvent::PromptCapabilities {
                prompt_capabilities: PromptCapabilitiesInfo {
                    image: true,
                    audio: false,
                    embedded_context: true,
                },
            })
            .await;
        session
            .emit(AcpEvent::ForkSupported { supported: true })
            .await;
        session.status(ConnectionStatus::Connected).await;

        let setting = |key: &str| {
            env.get(key)
                .cloned()
                .or_else(|| std::env::var(key).ok())
                .filter(|s| !s.trim().is_empty())
        };
        let mut config = match setting("CODEX_CONFIG") {
            Some(raw) => Value::Object(
                serde_json::from_str(&raw)
                    .map_err(|_| AcpError::codex("CODEX_CONFIG must be a JSON object"))?,
            ),
            None => json!({}),
        };
        session.configure(&cwd, policy, &mut config).await;
        let mode = preferred_mode.or_else(|| setting("INITIAL_AGENT_MODE"));
        let mut open = settings::open_params(&cwd, &config, &values, mode.as_deref());
        let response = match open_thread(&mut rpc, session_id.as_deref(), &mut open).await {
            Ok(v) => v,
            Err(e) => {
                if let Some(sid) = session_id {
                    let message = e.to_string();
                    let code = load_failure_code(&message);
                    session
                        .emit(AcpEvent::SessionLoadFailed {
                            session_id: sid,
                            message,
                            code: code.into(),
                        })
                        .await;
                    return Ok(());
                }
                return Err(e);
            }
        };
        let sid = thread_id(&response)?.to_owned();
        let provider = provider_id(&response).map(str::to_owned);
        let models = load_models(&mut rpc, provider.as_deref()).await?;
        let settings = Settings::new(&response, models, &values);
        let mut driver = Driver {
            suggestions: suggestions::Suggestions::new(suggestions),
            session,
            rpc,
            sid,
            provider,
            open,
            settings,
            active: None,
            requests: Default::default(),
            events: Default::default(),
            open_goal: None,
            goal_seq: 0,
            last_goal: None,
        };
        if driver.open.get("threadId").is_some() {
            match driver
                .rpc
                .call("thread/goal/get", json!({"threadId":driver.sid}))
                .await
            {
                Ok(current) => {
                    // Restore controls without adding a duplicate card to history.
                    crate::acp::codex_goal::next_goal_marker(
                        &mut driver.open_goal,
                        &current["goal"],
                    );
                    driver.session.state.write().await.goal_active = driver.open_goal.is_some();
                }
                Err(error) if driver.rpc.broken => return Err(error),
                Err(_) => {}
            }
        }
        driver.ready().await;
        let result = driver.listen(commands).await;
        driver.clear_requests().await;
        result
    };
    tokio::select! {
        biased;
        _=handshake.cancelled() => Ok(()),
        result=drive => result,
        result=io.monitor => Err(result.err().map(|e|AcpError::codex(agent_error_text(&e))).unwrap_or(AcpError::ProcessExited)),
    }
}

fn load_failure_code(message: &str) -> &'static str {
    if message.contains("already has an active writer") || message.contains("already locked") {
        "session_busy"
    } else if message.contains("is archived") {
        "session_archived"
    } else if message.contains("no longer configured")
        || message.contains("unknown model provider")
        || message.contains("not found in provider")
    {
        "session_provider_missing"
    } else if codex_thread_provider_refused(message) {
        "provider_mismatch"
    } else if message.contains("no rollout found") || message.contains("thread not found") {
        "resource_not_found"
    } else {
        "session_unavailable"
    }
}

fn thread_id(response: &Value) -> Result<&str, AcpError> {
    response["thread"]["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| AcpError::codex("Missing Codex thread id"))
}

fn provider_id(response: &Value) -> Option<&str> {
    response["modelProvider"]
        .as_str()
        .or_else(|| response["thread"]["modelProvider"].as_str())
        .filter(|s| !s.is_empty())
}

async fn open_thread(
    rpc: &mut rpc::Rpc,
    sid: Option<&str>,
    params: &mut Value,
) -> Result<Value, AcpError> {
    let Some(sid) = sid else {
        return rpc.call("thread/start", params.clone()).await;
    };
    // Read only metadata. Old threads belong to their recorded provider even
    // when a different one is now the global default. Never manufacture a new
    // thread if this read, the provider check or the resume itself fails.
    let saved = rpc
        .call("thread/read", json!({"threadId":sid,"includeTurns":false}))
        .await?;
    if thread_id(&saved)? != sid {
        return Err(AcpError::codex("Codex returned a different thread"));
    }
    let provider = provider_id(&saved)
        .ok_or_else(|| AcpError::codex("Saved Codex model provider is missing"))?;
    if let Some(config) = params["config"].as_object_mut() {
        config.remove("model_provider");
    }
    params["threadId"] = json!(sid);
    params["modelProvider"] = json!(provider);
    params["excludeTurns"] = json!(true);
    let response = rpc.call("thread/resume", params.clone()).await?;
    if thread_id(&response)? != sid {
        return Err(AcpError::codex("Codex resumed a different thread"));
    }
    if provider_id(&response) != Some(provider)
        || response["thread"]["modelProvider"]
            .as_str()
            .is_some_and(|id| id != provider)
    {
        return Err(AcpError::codex(format!(
            "{CODEX_PROVIDER_CHANGE_REFUSAL}{provider}"
        )));
    }
    Ok(response)
}

async fn load_models(rpc: &mut rpc::Rpc, provider: Option<&str>) -> Result<Vec<Value>, AcpError> {
    let mut models = vec![];
    let mut seen = HashSet::new();
    let mut params = json!({"modelProvider":provider, "limit":100});
    loop {
        let mut page = match rpc.call("model/list", params.clone()).await {
            Ok(page) => page,
            Err(error) if !rpc.broken => {
                tracing::warn!("Codex model list unavailable: {error}");
                break;
            }
            Err(error) => return Err(error),
        };
        if let Some(data) = page["data"].as_array_mut() {
            models.append(data);
        }
        let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
            break;
        };
        if !seen.insert(next.to_owned()) || seen.len() >= 50 {
            break;
        }
        params["cursor"] = json!(next);
    }
    Ok(models)
}

impl Driver {
    async fn ready(&self) {
        self.session
            .emit(AcpEvent::SessionStarted {
                session_id: self.sid.clone(),
            })
            .await;
        self.options().await;
        emit_selectors_ready(&self.session.state, &self.session.emitter).await;
        let commands = [
            ("compact", "Compact the conversation"),
            ("goal", "Set or resume a goal"),
            ("review", "Review local changes"),
            ("plan", "Plan before implementing"),
        ]
        .into_iter()
        .map(|(name, description)| AvailableCommandInfo {
            name: name.into(),
            description: description.into(),
            input_hint: None,
        })
        .collect();
        self.session
            .emit(AcpEvent::AvailableCommands { commands })
            .await;
    }

    async fn options(&self) {
        let config_options = self.settings.options();
        // Mode-only clients and the delegation probe consume SessionModes.
        // Derive it from the same confirmed preset as the composer.
        let current = self.session.state.read().await.current_mode.clone();
        if current.as_ref() != Some(&self.settings.mode) {
            if let Some(SessionConfigKindInfo::Select(preset)) = config_options
                .iter()
                .find(|option| option.id == "mode")
                .map(|option| &option.kind)
            {
                let modes = SessionModeStateInfo {
                    current_mode_id: preset.current_value.clone(),
                    available_modes: preset
                        .options
                        .iter()
                        .map(|option| SessionModeInfo {
                            id: option.value.clone(),
                            name: option.name.clone(),
                            description: option.description.clone(),
                        })
                        .collect(),
                };
                self.session.emit(AcpEvent::SessionModes { modes }).await;
            }
        }
        self.session
            .emit(AcpEvent::SessionConfigOptions { config_options })
            .await;
    }

    async fn listen(
        &mut self,
        mut commands: mpsc::Receiver<ConnectionCommand>,
    ) -> Result<(), AcpError> {
        let mut poll = tokio::time::interval(Duration::from_secs(1));
        poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut background = tokio::time::interval(Duration::from_secs(5));
        background.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            if self.rpc.broken {
                return Err(AcpError::ProcessExited);
            }
            // Frames received before an RPC ack precede newly submitted input.
            if self.rpc.has_pending() {
                let frame = self.rpc.next().await?;
                self.frame(frame).await?;
                continue;
            }
            tokio::select! {
                msg=self.rpc.next()=> self.frame(msg?).await?,
                cmd=commands.recv()=>match cmd {
                    None|Some(ConnectionCommand::Disconnect)=>{
                        self.cancel_suggestion().await?;
                        break
                    },
                    Some(cmd)=>self.command(cmd).await?,
                },
                Some(response)=self.requests.rx.recv()=> self.respond(response).await?,
                _=poll.tick(),if self.active.is_some() || self.suggestions.pending()=>{
                    if self.suggestions.expired() {
                        self.cancel_suggestion().await?;
                    }
                    self.poll_logs().await?;
                },
                _=background.tick(),if self.events.terminals.running()=>self.refresh_terminals().await?,
            }
        }
        Ok(())
    }

    async fn frame(&mut self, mut frame: Value) -> Result<(), AcpError> {
        let params = frame["params"].take();
        let Some(method) = frame["method"].as_str() else {
            return self.suggestion_response(&frame).await;
        };
        let other = params["threadId"].as_str().is_some_and(|id| id != self.sid);
        if let Some(id) = frame.get("id") {
            if other {
                return self
                    .rpc
                    .write(
                        json!({"id":id,"error":{"code":-32602,"message":"Inactive Codex thread"}}),
                    )
                    .await;
            }
            return self.server_request(method, id.clone(), params).await;
        }
        if !other {
            self.notify(method, params).await?;
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
#[path = "../../../../../src/maxcode-contracts/codex-app-server.contract.rs"]
mod contract;
