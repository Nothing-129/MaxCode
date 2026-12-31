//! Direct CLI conversations. Native launch is explicit; a failed restore never
//! falls back to an unrelated empty session or silently changes accounts.
use super::*;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStdin;

pub(super) struct Launch {
    pub agent: AcpAgent,
    pub session: Session,
}

pub(super) struct Session {
    pub id: String,
    pub tools: bool,
    pub gate: Option<native_tools::Gate>,
    pub claude_dir: Option<tempfile::TempDir>,
    pub plan: Option<native_fork::Plan>,
}

impl Session {
    pub async fn configure_companion(
        &mut self,
        injection: Option<&DelegationInjection>,
        id: &str,
        cwd: &Path,
        policy: HostToolsPolicy,
        state: &Arc<RwLock<SessionState>>,
    ) -> Result<(), AcpError> {
        if !self.tools {
            return Ok(());
        }
        let dir = self
            .gate
            .as_ref()
            .map(|g| &g.dir)
            .or(self.claude_dir.as_ref())
            .ok_or_else(|| AcpError::protocol("Missing private native CLI directory"))?;
        let mut servers = Vec::new();
        let mut config = json!({"mcpServers":{}});
        if let Some(injection) = injection {
            let tasks = state.read().await.owner_window_label == "work_task";
            if let Some(c) =
                inject_maxcode_mcp(&mut servers, injection, id, cwd, tasks, policy).await
            {
                let mut s = state.write().await;
                s.delegation_token = Some(c.token);
                s.delegation_enabled = c.delegation_enabled;
                s.feedback_tool_available = c.feedback_available;
            }
        }
        for server in servers {
            if let McpServer::Stdio(server) = server {
                config["mcpServers"]["maxcode-mcp"] =
                    json!({"type":"stdio","command":server.command,"args":server.args});
            }
        }
        if let Some(plan) = &mut self.plan {
            plan.companion = Some(config.clone());
        }
        Self::install_config(dir, &config)
    }

    fn install_config(dir: &tempfile::TempDir, config: &Value) -> Result<(), AcpError> {
        let mut file = tempfile::NamedTempFile::new_in(dir.path())
            .map_err(|e| AcpError::SpawnFailed(e.to_string()))?;
        serde_json::to_writer(&mut file, &config)
            .map_err(|_| AcpError::protocol("Could not write native companion configuration"))?;
        file.persist_noclobber(dir.path().join("companion.json"))
            .map_err(|e| AcpError::SpawnFailed(e.error.to_string()))?;
        Ok(())
    }
}

pub(super) async fn prepare(
    kind: AgentType,
    env: &BTreeMap<String, String>,
    cwd: &Path,
    resume: Option<&str>,
    scratch: Option<&Path>,
    published: Arc<std::sync::atomic::AtomicU32>,
) -> Result<Option<Launch>, AcpError> {
    let var = match kind {
        AgentType::Pi => "MAXCODE_NATIVE_PI_CHAT",
        AgentType::ClaudeCode => "MAXCODE_NATIVE_CLAUDE_CHAT",
        _ => return Ok(None),
    };
    let selected = env.get("MAXCODE_CLI_DRIVER").map(String::as_str);
    if selected == Some("acp") {
        return Ok(None);
    }
    let tools = selected == Some("native");
    let program = match std::env::var(var).ok().filter(|s| !s.is_empty()) {
        Some(path) => path,
        None if tools || selected == Some("native_text") => {
            let (key, default) = if kind == AgentType::Pi {
                ("PI_ACP_PI_COMMAND", "pi")
            } else {
                ("CLAUDE_CODE_EXECUTABLE", "claude")
            };
            let configured = env
                .get(key)
                .cloned()
                .or_else(|| std::env::var(key).ok())
                .filter(|s| !s.trim().is_empty());
            let managed =
                crate::commands::agent_auto_updates::managed_runtime(kind).map(|(_, p)| p);
            let path = match configured {
                Some(s) if Path::new(&s).is_absolute() => Some(PathBuf::from(s)),
                Some(s) if !s.contains(['/', '\\']) => {
                    crate::commands::acp::resolve_command_on_path(&s)
                }
                Some(_) => None,
                None => managed.or_else(|| crate::commands::acp::resolve_command_on_path(default)),
            };
            path.ok_or_else(|| AcpError::SdkNotInstalled(format!("{default} CLI not found")))?
                .to_string_lossy()
                .into_owned()
        }
        None => return Ok(None),
    };
    let mut gate = None;
    let mut claude_dir = None;
    if !Path::new(&program).is_absolute() || !Path::new(&program).is_file() {
        return Err(AcpError::SdkNotInstalled(format!(
            "{var} must name an absolute CLI executable"
        )));
    }
    let id = match resume {
        Some(value) if uuid::Uuid::parse_str(value).is_ok() => value.to_owned(),
        Some(_) => {
            return Err(AcpError::protocol(
                "Native chat requires the original session UUID",
            ))
        }
        None => uuid::Uuid::new_v4().to_string(),
    };
    let mut parts: Vec<String> = merge_agent_env(&[], env, scratch)
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect();
    let program_index = parts.len();
    parts.push(program);
    if kind == AgentType::Pi {
        if let Some(reason) = crate::commands::acp::pi_project_trust_launch_block(cwd, env) {
            return Err(AcpError::PiProjectTrustRequired(reason));
        }
        parts.extend(
            [
                "--mode",
                "rpc",
                "--no-extensions",
                "--no-mcp",
                "--no-skills",
                "--no-prompt-templates",
                "--no-context-files",
            ]
            .map(String::from),
        );
        if tools {
            let approval = native_tools::Gate::install()?;
            parts.extend([
                "--tools".into(),
                "read,write,edit,bash,grep,find,ls,mcp__maxcode-mcp__*".into(),
                "--extension".into(),
                approval
                    .dir
                    .path()
                    .join("approve.js")
                    .to_string_lossy()
                    .into_owned(),
            ]);
            gate = Some(approval);
        } else {
            parts.push("--no-tools".into());
        }
        if let Some(existing) = resume {
            let vars = crate::parsers::AgentEnv::from_overrides(env.clone());
            let existing = existing.to_owned();
            let path = tokio::task::spawn_blocking(move || {
                crate::parsers::pi::PiParser::for_env(&vars).native_session_file(&existing)
            })
            .await
            .map_err(|_| AcpError::protocol("Pi session lookup failed"))?
            .ok_or_else(|| {
                AcpError::protocol("Pi session not found; refusing to start an empty conversation")
            })?;
            parts.extend([
                "--session".to_string(),
                path.into_os_string()
                    .into_string()
                    .map_err(|_| AcpError::protocol("Invalid Pi session path"))?,
            ]);
        } else {
            parts.extend(["--session-id".to_string(), id.clone()]);
        }
    } else {
        if let Some(existing) = resume {
            let vars = crate::parsers::AgentEnv::from_overrides(env.clone());
            let existing = existing.to_owned();
            tokio::task::spawn_blocking(move || {
                let base = crate::parsers::claude::resolve_claude_projects_dir_for_env(&vars);
                crate::parsers::claude::find_session_file_in(&base, &existing)
                    .filter(|path| path.metadata().is_ok_and(|m| m.len() > 0))
            })
            .await
            .map_err(|_| AcpError::protocol("Claude session lookup failed"))?
            .ok_or_else(|| {
                AcpError::protocol(
                    "Claude session not found; refusing to start an empty conversation",
                )
            })?;
        }
        parts.extend(
            [
                "--print",
                "--verbose",
                "--include-partial-messages",
                "--replay-user-messages",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--permission-mode",
                if tools { "default" } else { "dontAsk" },
                "--tools",
                if tools {
                    "Read,Edit,Write,Bash,Grep,Glob"
                } else {
                    ""
                },
                "--strict-mcp-config",
                "--setting-sources",
                "user",
                "--disable-slash-commands",
            ]
            .map(String::from),
        );
        if tools {
            let dir = tempfile::Builder::new()
                .prefix("maxcode-claude-")
                .tempdir()
                .map_err(|e| AcpError::SpawnFailed(e.to_string()))?;
            parts.extend([
                "--mcp-config".to_string(),
                dir.path().join("companion.json").to_string_lossy().into_owned(),
                "--permission-prompt-tool".to_string(),
                "stdio".to_string(),
                "--settings".to_string(),
                json!({"permissions":{"ask":["Read","Edit","Write","Bash","Grep","Glob","mcp__maxcode-mcp__*"]}})
                    .to_string(),
            ]);
            claude_dir = Some(dir);
        }
        parts.push(
            if resume.is_some() {
                "--resume"
            } else {
                "--session-id"
            }
            .to_string(),
        );
        parts.push(id.clone());
    }
    // Both launch variants end with exactly one identity selector and value.
    // Retain the pinned executable and tool policy, never the parent's ID.
    let plan = native_fork::Plan {
        cwd: cwd.to_owned(),
        env: env.clone(),
        published,
        args: parts[program_index..parts.len() - 2].to_vec(),
        companion: None,
    };
    let agent = AcpAgent::from_args(parts.iter().map(String::as_str))
        .map_err(|err| AcpError::SpawnFailed(err.to_string()))?
        .with_current_dir(cwd);
    Ok(Some(Launch {
        agent,
        session: Session {
            id,
            tools,
            gate,
            claude_dir,
            plan: Some(plan),
        },
    }))
}

async fn write(input: &mut ChildStdin, value: Value) -> Result<(), AcpError> {
    let mut line = serde_json::to_vec(&value).map_err(|e| AcpError::protocol(e.to_string()))?;
    line.push(b'\n');
    tokio::time::timeout(std::time::Duration::from_secs(15), input.write_all(&line))
        .await
        .map_err(|_| AcpError::protocol("Native CLI write timed out"))?
        .map_err(|_| AcpError::ProcessExited)
}

async fn flush_pi_denials(
    input: &mut ChildStdin,
    answers: &mut mpsc::UnboundedReceiver<Value>,
) -> Result<(), AcpError> {
    while let Ok(answer) = answers.try_recv() {
        if answer["type"] == "extension_ui_response" && answer["confirmed"] == false {
            write(input, answer).await?;
        }
    }
    Ok(())
}

fn hello(pi: bool) -> Value {
    if pi {
        json!({"id":"init","type":"get_state"})
    } else {
        json!({"type":"control_request","request_id":"init","request":{"subtype":"initialize"}})
    }
}

fn ready(pi: bool, frame: &Value, sid: &str) -> Result<bool, AcpError> {
    if pi && frame["type"] == "response" && frame["id"] == "init" {
        if frame["command"] == "get_state"
            && frame["success"] == true
            && frame["data"]["sessionId"] == sid
        {
            return Ok(true);
        }
        return Err(AcpError::protocol("Pi did not open the requested session"));
    }
    if !pi && frame["type"] == "control_response" && frame["response"]["request_id"] == "init" {
        if frame["response"]["subtype"] == "success" {
            if frame["session_id"].as_str().is_some_and(|id| id != sid) {
                return Err(AcpError::protocol(
                    "Unexpected Claude session during initialization",
                ));
            }
            return Ok(true);
        }
        return Err(AcpError::protocol("Claude initialization failed"));
    }
    if frame["type"] == "result" || frame["type"] == "control_request" {
        return Err(AcpError::protocol(
            "Native CLI rejected session initialization",
        ));
    }
    Ok(false)
}

fn prompt(pi: bool, sid: &str, text: &str, request: &str) -> Value {
    if pi {
        json!({"type":"prompt","id":request,"message":text})
    } else {
        json!({"type":"user","session_id":sid,"uuid":request,"origin":{"kind":"human"},"parent_tool_use_id":null,"message":{"role":"user","content":text}})
    }
}

fn native_input(
    pi: bool,
    sid: &str,
    blocks: Vec<PromptInputBlock>,
    request: &str,
) -> Result<Value, AcpError> {
    let mut text = Vec::new();
    let mut images = Vec::new();
    for block in blocks {
        match block {
            PromptInputBlock::Text { text: t } => text.push(t),
            PromptInputBlock::ResourceLink { uri, name, .. } => {
                text.push(format!("[{name}]({uri})"))
            }
            PromptInputBlock::Resource {
                uri, text: Some(t), ..
            } => text.push(format!("[{uri}]\n{t}")),
            PromptInputBlock::Image {
                data, mime_type, ..
            }
            | PromptInputBlock::Resource {
                blob: Some(data),
                mime_type: Some(mime_type),
                ..
            } if mime_type.starts_with("image/") => {
                images.push(if pi {json!({"type":"image","data":data,"mimeType":mime_type})}else{json!({"type":"image","source":{"type":"base64","data":data,"media_type":mime_type}})});
            }
            PromptInputBlock::Resource { uri, .. } => text.push(format!("[{uri}]({uri})")),
            _ => return Err(AcpError::protocol("Unsupported native attachment")),
        }
    }
    let text = text.join("\n");
    let mut value = prompt(pi, sid, &text, request);
    if !images.is_empty() {
        if pi {
            value["images"] = Value::Array(images);
        } else {
            if !text.is_empty() {
                images.push(json!({"type":"text","text":text}));
            }
            value["message"]["content"] = Value::Array(images);
        }
    }
    Ok(value)
}

#[derive(Default)]
struct Turn {
    request: String,
    failed: bool,
    cancelled: bool,
    output: bool,
    // Claude emits both incremental text and a final assistant snapshot. The
    // snapshot may complete a partial block, but must never repeat its prefix.
    streamed: String,
    permissions: HashMap<String, String>,
}
impl Turn {
    fn consume(&mut self, pi: bool, frame: &Value) -> (String, Option<&'static str>) {
        let mut text = String::new();
        let done = match (pi, frame["type"].as_str().unwrap_or_default()) {
            (true, "message_update") if frame["assistantMessageEvent"]["type"] == "text_delta" => {
                text.push_str(
                    frame["assistantMessageEvent"]["delta"]
                        .as_str()
                        .unwrap_or_default(),
                );
                false
            }
            (true, "message_end") if frame["message"]["role"] == "assistant" => {
                self.failed |= frame["message"]["stopReason"] == "error";
                self.cancelled |= frame["message"]["stopReason"] == "aborted";
                false
            }
            (true, "response") if frame["id"] == self.request && frame["success"] == false => {
                self.failed = true;
                true
            }
            (true, "agent_end") => true,
            (false, "stream_event") if frame["parent_tool_use_id"].is_null() => {
                let event = &frame["event"];
                if event["type"] == "message_start" {
                    self.streamed.clear();
                } else if event["type"] == "content_block_delta"
                    && event["delta"]["type"] == "text_delta"
                {
                    let delta = event["delta"]["text"].as_str().unwrap_or_default();
                    self.streamed.push_str(delta);
                    text.push_str(delta);
                }
                false
            }
            (false, "assistant") if frame["parent_tool_use_id"].is_null() => {
                if let Some(blocks) = frame["message"]["content"].as_array() {
                    for b in blocks {
                        if b["type"] == "text" {
                            text.push_str(b["text"].as_str().unwrap_or_default());
                        }
                    }
                }
                if !self.streamed.is_empty() && !text.is_empty() {
                    if let Some(rest) = text.strip_prefix(self.streamed.as_str()) {
                        text = rest.to_owned();
                        self.streamed.clear();
                    } else if self.streamed.starts_with(&text) {
                        self.streamed.drain(..text.len());
                        text.clear();
                    } else {
                        self.streamed.clear();
                    }
                }
                false
            }
            (false, "result") => {
                self.failed |= frame["is_error"] == true || frame["subtype"] != "success";
                true
            }
            _ => false,
        };
        self.output |= !text.is_empty();
        let reason = if self.cancelled {
            "cancelled"
        } else if self.failed || !self.output {
            "failed"
        } else {
            "end_turn"
        };
        (text, done.then_some(reason))
    }
}

type Lines = tokio::io::Lines<BufReader<tokio::process::ChildStdout>>;

// Only issue synchronous requests between turns. During a turn, permissions,
// text, steering receipts and cancellation must all share the main event loop.
async fn idle_request(
    input: &mut ChildStdin,
    lines: &mut Lines,
    pi: bool,
    key: &str,
    request: Value,
) -> Result<Option<Value>, AcpError> {
    write(input, request).await?;
    tokio::time::timeout(std::time::Duration::from_secs(15), async {
        while let Some(line) = lines
            .next_line()
            .await
            .map_err(|_| AcpError::ProcessExited)?
        {
            let v: Value = serde_json::from_str(&line)
                .map_err(|_| AcpError::protocol("Invalid native control response"))?;
            if pi && v["type"] == "response" && v["id"] == key {
                return Ok((v["success"] == true).then(|| v["data"].clone()));
            }
            if !pi && v["type"] == "control_response" && v["response"]["request_id"] == key {
                return Ok((v["response"]["subtype"] == "success").then_some(Value::Null));
            }
            if matches!(
                v["type"].as_str(),
                Some("control_request" | "result" | "extension_ui_request")
            ) {
                return Err(AcpError::protocol(
                    "Unexpected CLI request during configuration",
                ));
            }
        }
        Err(AcpError::ProcessExited)
    })
    .await
    .map_err(|_| AcpError::protocol("Native CLI configuration timed out"))?
}

async fn pi_catalog(
    input: &mut ChildStdin,
    lines: &mut Lines,
    opts: &mut native_options::Options,
    initial: bool,
    sid: &str,
) -> Result<(), AcpError> {
    for kind in [
        if initial {
            "get_available_models"
        } else {
            "get_state"
        },
        "get_available_thinking_levels",
    ] {
        let id = uuid::Uuid::new_v4().to_string();
        if let Some(data) =
            idle_request(input, lines, true, &id, json!({"type":kind,"id":id})).await?
        {
            if kind == "get_state" && data["sessionId"] != sid {
                return Err(AcpError::protocol("Unexpected Pi session"));
            }
            opts.observe_pi(kind, &data);
        }
    }
    Ok(())
}

struct Live {
    input: ChildStdin,
    lines: Lines,
    monitor: futures::future::BoxFuture<'static, Result<(), agent_client_protocol::Error>>,
    options: native_options::Options,
}

async fn open(
    mut agent: AcpAgent,
    pi: bool,
    sid: &str,
    gate: Option<&native_tools::Gate>,
    claude_dir: Option<&tempfile::TempDir>,
    forking: bool,
) -> Result<Live, AcpError> {
    let io = agent
        .open_stdio()
        .map_err(|e| AcpError::SpawnFailed(e.to_string()))?;
    let mut input = io.input;
    let mut lines = BufReader::new(io.output).lines();
    let mut monitor = io.monitor;
    let init = async {
        write(&mut input, hello(pi)).await?;
        let mut gate_ready = gate.is_none();
        let init = tokio::time::timeout(std::time::Duration::from_secs(30), async {
            while let Some(line) = lines
                .next_line()
                .await
                .map_err(|_| AcpError::ProcessExited)?
            {
                let frame: Value = serde_json::from_str(&line)
                    .map_err(|_| AcpError::protocol("Invalid CLI handshake"))?;
                if gate.as_ref().is_some_and(|g| g.recognizes(&frame)) {
                    gate_ready = true;
                    continue;
                }
                if ready(pi, &frame, sid)? {
                    if forking
                        && pi
                        && (frame["data"]["messageCount"].as_u64().unwrap_or(0) == 0
                            || !frame["data"]["sessionFile"].is_string())
                    {
                        return Err(AcpError::protocol("Pi returned an empty fork"));
                    }
                    if !gate_ready {
                        return Err(AcpError::protocol(
                            "Pi approval extension did not initialize; refusing to send prompts",
                        ));
                    }
                    return Ok(frame);
                }
            }
            Err(AcpError::ProcessExited)
        })
        .await
        .map_err(|_| AcpError::protocol("Native CLI initialization timed out"))??;
        // The CLI has read its launch settings. Do not keep the companion
        // token file around while the assistant is allowed to use tools.
        if let Some(dir) = claude_dir.as_ref() {
            std::fs::remove_file(dir.path().join("companion.json")).map_err(|_| {
                AcpError::protocol("Could not retire Claude companion configuration")
            })?;
        }
        let mut options = if pi {
            native_options::Options::default()
        } else {
            native_options::Options::claude(&init)
        };
        if pi {
            options.observe_pi("get_state", &init["data"]);
            if init["data"]["model"].is_object() {
                pi_catalog(&mut input, &mut lines, &mut options, true, sid).await?;
            }
        }
        Ok::<_, AcpError>(options)
    };
    let options = tokio::select! { result=init=>result?, _=&mut monitor=>return Err(AcpError::ProcessExited) };
    Ok(Live {
        input,
        lines,
        monitor,
        options,
    })
}

pub(super) async fn run(
    agent: AcpAgent,
    kind: AgentType,
    session: Session,
    mut commands: mpsc::Receiver<ConnectionCommand>,
    handshake: CancellationToken,
    emitter: EventEmitter,
    state: Arc<RwLock<SessionState>>,
) -> Result<(), AcpError> {
    let Session {
        id: mut sid,
        tools,
        gate,
        claude_dir,
        plan,
    } = session;
    let pi = kind == AgentType::Pi;
    let perms = PendingPermissions::<native_tools::Approval>::default();
    let (answer_tx, mut answers) = mpsc::unbounded_channel();
    let drive = async {
        let Live {
            mut input,
            mut lines,
            mut monitor,
            mut options,
        } = open(agent, pi, &sid, gate.as_ref(), claude_dir.as_ref(), false).await?;
        state.write().await.native_steering_available = true;
        let emit = |event| emit_with_state(&state, &emitter, event);
        emit(AcpEvent::ForkSupported {
            supported: plan.is_some(),
        })
        .await;
        emit(AcpEvent::PromptCapabilities {
            prompt_capabilities: PromptCapabilitiesInfo {
                image: true,
                audio: false,
                embedded_context: true,
            },
        })
        .await;
        emit(AcpEvent::StatusChanged {
            status: ConnectionStatus::Connected,
        })
        .await;
        emit(AcpEvent::SessionStarted {
            session_id: sid.clone(),
        })
        .await;
        emit(options.event()).await;
        emit_selectors_ready(&state, &emitter).await;
        let mut steering =
            HashMap::<String, oneshot::Sender<Result<SteerOutcome, AcpError>>>::new();
        let mut active: Option<Turn> = None;
        let mut abort_deadline = None;
        loop {
            let command = tokio::select! {
                _ = &mut monitor => return Err(AcpError::ProcessExited),
                cmd = commands.recv() => Ok(cmd),
                line = lines.next_line() => Err(line),
                _ = async { if let Some(deadline) = abort_deadline { tokio::time::sleep_until(deadline).await } else { std::future::pending().await } } => return Err(AcpError::protocol("Native CLI did not acknowledge cancellation")),
            };
            match command {
                Ok(cmd) => match cmd {
                    None | Some(ConnectionCommand::Disconnect) => return Ok(()),
                    Some(ConnectionCommand::Prompt {
                        blocks,
                        user_message,
                    }) => {
                        if active.is_some() {
                            return Err(AcpError::protocol("Native CLI turn still active"));
                        }
                        let request = uuid::Uuid::new_v4().to_string();
                        let payload = native_input(pi, &sid, blocks, &request)?;
                        if let Some((message_id, blocks)) = user_message {
                            emit(AcpEvent::UserMessage { message_id, blocks }).await;
                        }
                        emit(AcpEvent::StatusChanged {
                            status: ConnectionStatus::Prompting,
                        })
                        .await;
                        write(&mut input, payload).await?;
                        active = Some(Turn {
                            request,
                            ..Default::default()
                        });
                    }
                    Some(ConnectionCommand::RespondPermission {
                        request_id,
                        option_id,
                    }) => {
                        resolve_permission(&perms, &state, &emitter, request_id, option_id).await;
                        // Flush the decision before polling another command, so an
                        // approval cannot be delayed past cancellation or a new turn.
                        while let Ok(answer) = answers.try_recv() {
                            if active.as_ref().is_some_and(|turn| !turn.cancelled) {
                                write(&mut input, answer).await?;
                            }
                        }
                    }
                    Some(ConnectionCommand::Cancel) => {
                        drain_permissions(&perms, &state, &emitter).await;
                        if let Some(t) = active.as_mut() {
                            if t.cancelled {
                                continue;
                            }
                            t.cancelled = true;
                            abort_deadline = Some(
                                tokio::time::Instant::now() + std::time::Duration::from_secs(15),
                            );
                            let abort = if pi {
                                json!({"type":"abort","id":"cancel"})
                            } else {
                                json!({"type":"control_request","request_id":"cancel","request":{"subtype":"interrupt"}})
                            };
                            write(&mut input, abort).await?;
                            // Abort first so a denied tool cannot start another model round.
                            if pi {
                                flush_pi_denials(&mut input, &mut answers).await?;
                            }
                        }
                    }
                    Some(ConnectionCommand::SetConfigOption {
                        config_id,
                        value_id,
                    }) => {
                        let key = uuid::Uuid::new_v4().to_string();
                        let change = options.change(pi, &config_id, &value_id, &key);
                        let confirmed = if let (None, Some(request)) = (&active, change) {
                            idle_request(&mut input, &mut lines, pi, &key, request)
                                .await?
                                .is_some()
                        } else {
                            false
                        };
                        if confirmed {
                            options.confirmed(&config_id, value_id);
                            if pi {
                                pi_catalog(&mut input, &mut lines, &mut options, false, &sid)
                                    .await?;
                            }
                        } else {
                            let actual = if config_id == "model" {
                                options.model.clone()
                            } else {
                                options.effort.clone()
                            };
                            emit(AcpEvent::ConfigOptionRejected {
                                config_id: config_id.clone(),
                                option_name: config_id,
                                requested: value_id.clone(),
                                actual: actual.clone(),
                                requested_value: value_id,
                                actual_value: actual,
                            })
                            .await;
                        }
                        emit(options.event()).await;
                    }
                    Some(ConnectionCommand::Steer {
                        blocks,
                        admitted_turns_completed,
                        reply,
                    }) => {
                        if active.as_ref().is_none_or(|t| t.cancelled)
                            || state.read().await.turns_completed != admitted_turns_completed
                        {
                            let _ = reply.send(Err(AcpError::NoActiveTurn));
                            continue;
                        }
                        let key = uuid::Uuid::new_v4().to_string();
                        let mut payload = match native_input(pi, &sid, blocks, &key) {
                            Ok(p) => p,
                            Err(err) => {
                                let _ = reply.send(Err(err));
                                continue;
                            }
                        };
                        if pi {
                            payload["type"] = json!("steer");
                        } else {
                            payload["priority"] = json!("next");
                        }
                        write(&mut input, payload).await?;
                        steering.insert(key, reply);
                    }
                    Some(ConnectionCommand::Fork { fork_point, reply }) => {
                        let result = async {
                            if active.is_some() {
                                return Err(AcpError::TurnInProgress);
                            }
                            let plan = plan
                                .as_ref()
                                .ok_or_else(|| AcpError::protocol("Missing fork launch plan"))?;
                            let child = plan.candidate(pi, &sid, fork_point).await?;
                            let dir = gate.as_ref().map(|g| &g.dir).or(claude_dir.as_ref());
                            if let (Some(dir), Some(config)) = (dir, plan.companion.as_ref()) {
                                Session::install_config(dir, config)?;
                            }
                            let opened = open(
                                child.agent,
                                pi,
                                &child.id,
                                gate.as_ref(),
                                claude_dir.as_ref(),
                                true,
                            )
                            .await;
                            if let Some(dir) = dir {
                                let _ = std::fs::remove_file(dir.path().join("companion.json"));
                            }
                            let live = opened?;
                            use std::sync::atomic::Ordering::SeqCst;
                            let pid = child.pid.load(SeqCst);
                            if pid == 0 {
                                return Err(AcpError::ProcessExited);
                            }
                            plan.published.store(pid, SeqCst);
                            let parent = std::mem::replace(&mut sid, child.id);
                            input = live.input;
                            lines = live.lines;
                            monitor = live.monitor;
                            options = live.options;
                            emit(AcpEvent::SessionStarted {
                                session_id: sid.clone(),
                            })
                            .await;
                            emit(options.event()).await;
                            emit_selectors_ready(&state, &emitter).await;
                            Ok(crate::acp::types::ForkProtocolResult {
                                original_session_id: parent,
                                forked_session_id: sid.clone(),
                            })
                        }
                        .await;
                        let _ = reply.send(result);
                    }
                    Some(ConnectionCommand::StopAsyncTask { reply, .. }) => {
                        let _ = reply.send(Ok(false));
                    }
                    Some(ConnectionCommand::GoalControl {
                        reply: Some(reply), ..
                    }) => {
                        let _ = reply.send(false);
                    }
                    Some(_) => {}
                },
                Err(line) => {
                    let line = line
                        .map_err(|_| AcpError::ProcessExited)?
                        .ok_or(AcpError::ProcessExited)?;
                    let frame: Value = serde_json::from_str(&line)
                        .map_err(|_| AcpError::protocol("Invalid native CLI frame"))?;
                    if pi && frame["type"] == "response" && frame["command"] == "steer" {
                        if let Some(reply) = frame["id"].as_str().and_then(|id| steering.remove(id))
                        {
                            let _ = reply.send(if frame["success"] == true {
                                Ok(SteerOutcome::Injected)
                            } else {
                                Err(AcpError::protocol("Pi declined steering"))
                            });
                        }
                        continue;
                    }
                    if !pi && frame["session_id"].as_str().is_some_and(|id| id != sid) {
                        return Err(AcpError::protocol("Unexpected Claude session"));
                    }
                    if !pi && frame["type"] == "user" && frame["parent_tool_use_id"].is_null() {
                        if let Some(reply) =
                            frame["uuid"].as_str().and_then(|id| steering.remove(id))
                        {
                            let _ = reply.send(Ok(SteerOutcome::Injected));
                            continue;
                        }
                    }
                    if !pi && frame["type"] == "control_cancel_request" {
                        if let Some(card) = active
                            .as_ref()
                            .and_then(|turn| turn.permissions.get(frame["request_id"].as_str()?))
                        {
                            withdraw_permission(&perms, &state, &emitter, card.clone()).await;
                        }
                        continue;
                    }
                    if (pi && frame["type"] == "extension_ui_request")
                        || (!pi && frame["type"] == "control_request")
                    {
                        // A Pi confirm already buffered when Cancel won the select
                        // also needs a denial, never a fresh permission card.
                        if pi && tools && active.as_ref().is_some_and(|t| t.cancelled) {
                            let (responder, _) =
                                native_tools::approval(&frame, gate.as_ref(), answer_tx.clone())?;
                            responder.respond_cancelled();
                            flush_pi_denials(&mut input, &mut answers).await?;
                            continue;
                        }
                        let turn = active
                            .as_mut()
                            .filter(|t| tools && !t.cancelled)
                            .ok_or_else(|| AcpError::protocol("Unexpected native tool request"))?;
                        let wire_id = frame[if pi { "id" } else { "request_id" }]
                            .as_str()
                            .filter(|id| !id.is_empty())
                            .ok_or_else(|| AcpError::protocol("Missing permission identifier"))?;
                        if turn.permissions.contains_key(wire_id) {
                            return Err(AcpError::protocol(
                                "Repeated native permission identifier",
                            ));
                        }
                        let (responder, card) =
                            native_tools::approval(&frame, gate.as_ref(), answer_tx.clone())?;
                        turn.permissions
                            .insert(wire_id.to_owned(), card.request_id.clone());
                        admit_card(&perms, &state, &emitter, responder, card).await;
                        continue;
                    }
                    let Some(t) = active.as_mut() else { continue };
                    for event in native_tools::events(pi, &frame) {
                        if matches!(event, AcpEvent::ToolCall { .. }) && !tools {
                            return Err(AcpError::protocol("Unexpected tool in text-only mode"));
                        }
                        emit(event).await;
                    }
                    let (text, end) = t.consume(pi, &frame);
                    if !text.is_empty() {
                        emit(AcpEvent::ContentDelta {
                            text,
                            parent_tool_use_id: None,
                        })
                        .await;
                    }
                    if let Some(reason) = end {
                        abort_deadline = None;
                        for (_, reply) in steering.drain() {
                            let _ = reply.send(Err(AcpError::protocol(
                                "Native steering delivery unconfirmed; do not replay automatically",
                            )));
                        }
                        drain_permissions(&perms, &state, &emitter).await;
                        // An ended turn has no live waiters; never carry its
                        // responses into the next turn or a forked process.
                        while answers.try_recv().is_ok() {}
                        if reason == "failed" {
                            emit(AcpEvent::Error {
                                message: "Native CLI turn failed or returned no text".into(),
                                agent_type: kind.to_string(),
                                code: None,
                                details: None,
                                terminal: false,
                            })
                            .await;
                        }
                        emit(AcpEvent::TurnComplete {
                            session_id: sid.clone(),
                            stop_reason: if reason == "failed" { "error" } else { reason }.into(),
                            agent_type: kind.to_string(),
                            origin: TurnCompletionOrigin::Prompt,
                        })
                        .await;
                        emit(AcpEvent::StatusChanged {
                            status: ConnectionStatus::Connected,
                        })
                        .await;
                        active = None;
                    }
                }
            }
        }
    };
    let result = tokio::select! {_=handshake.cancelled()=>Ok(()),result=drive=>result};
    drain_permissions(&perms, &state, &emitter).await;
    result
}

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/native-chat.contract.rs"]
mod tests;
