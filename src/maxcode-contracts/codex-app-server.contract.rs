//! End-to-end checks through MaxCode's real process launcher, connection
//! manager, command channel, event stream and session snapshot.
use super::*;
use crate::acp::{fork::ForkPoint, manager::ConnectionManager, types::EventEnvelope};
use std::{fs, os::unix::fs::PermissionsExt};
use tokio::time::timeout;

#[path = "codex-app-server-web.contract.rs"]
mod web_contract;

#[path = "codex-suggestions.contract.rs"]
mod suggestion_contract;

fn text(t: &str) -> PromptInputBlock {
    PromptInputBlock::Text { text: t.into() }
}

fn image() -> PromptInputBlock {
    PromptInputBlock::Image {
        data: "YWJj".into(),
        mime_type: "image/png".into(),
        uri: None,
    }
}

fn fixture_prediction(url: String) -> crate::acp::types::PredictionConfig {
    serde_json::from_value(json!({"baseUrl":url,"clientId":"local-test","model":"reply-only","prompt":suggestions::PROMPT,"apiKey":"fixture-key","headers":{"X-Client":"test"},"params":{"temperature":0.1}})).unwrap()
}
async fn prediction_endpoint(root: PathBuf) -> String {
    use axum::{http::HeaderMap, routing::post, Json, Router};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app=Router::new().route("/v1/responses",post(move |headers:HeaderMap,Json(body):Json<Value>|async move{
        use std::io::Write;
        assert_eq!(headers["x-client"],"test");
        assert_eq!(headers["authorization"],"Bearer fixture-key");
        assert_eq!(body["temperature"],0.1);
        let mut file=fs::OpenOptions::new().create(true).append(true).open(root.join("wire.jsonl")).unwrap();
        file.write_all(format!("{}\n",json!({"prediction":body})).as_bytes()).unwrap();
        Json(json!({"status":"completed","model":"actual-reply","output":[{"role":"assistant","content":[{"type":"output_text","text":json!({"suggestions":["next","review the changes"]}).to_string()}]}],"usage":{"input_tokens":1000,"input_tokens_details":{"cached_tokens":800},"output_tokens":12}}))
    }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}/v1")
}
struct Client {
    prediction: Option<crate::acp::types::PredictionConfig>,
    manager: ConnectionManager,
    id: String,
    state: Arc<RwLock<SessionState>>,
    tx: mpsc::Sender<ConnectionCommand>,
    rx: tokio::sync::broadcast::Receiver<Arc<EventEnvelope>>,
    root: PathBuf,
}

impl Client {
    async fn scripted(root: &Path, binary: &Path, sid: Option<&str>) -> Self {
        // Explicitly reserve every model request for the scripted foreground turns.
        Self::launch_for(root, binary, sid, "{}", "web", false).await
    }

    async fn launch_for(
        root: &Path,
        binary: &Path,
        sid: Option<&str>,
        config: &str,
        owner: &str,
        suggestions: bool,
    ) -> Self {
        let manager = ConnectionManager::new();
        let path = root.to_string_lossy().into_owned();
        let env = BTreeMap::from([
            ("HOME".to_owned(), path.clone()),
            ("CODEX_HOME".to_owned(), path.clone()),
            (
                "CODEX_PATH".to_owned(),
                binary.to_string_lossy().into_owned(),
            ),
            ("CODEX_CONFIG".to_owned(), config.into()),
            ("INITIAL_AGENT_MODE".to_owned(), String::new()),
            (
                CODEX_PROMPT_SUGGESTIONS_ENV.to_owned(),
                suggestions.to_string(),
            ),
        ]);
        let injection = if sid == Some("interactive") {
            use crate::acp::{
                connection::tests,
                manager::{ConnectionManagerPlanApprovalLookup, ConnectionManagerQuestionLookup},
                question::QuestionConfig,
            };
            let mut injection =
                tests::test_delegation_injection(Arc::new(tests::TestAllAgentsAvailable));
            injection.ask.set(QuestionConfig { enabled: true }).await;
            injection.socket_path = root.join("test.sock");
            injection.questions = Arc::new(ConnectionManagerQuestionLookup {
                manager: Arc::new(manager.clone_ref()),
            });
            injection.plan_approvals = Arc::new(ConnectionManagerPlanApprovalLookup {
                manager: Arc::new(manager.clone_ref()),
            });
            Some(injection)
        } else {
            None
        };
        // Subscribe before a failed resume can be removed by the cleanup guard.
        let id = uuid::Uuid::new_v4().to_string();
        let _started = spawn_agent_connection(
            id.clone(),
            AgentType::Codex,
            Some(path),
            sid.map(str::to_owned),
            env,
            owner.into(),
            EventEmitter::Noop,
            manager.connections.clone(),
            None,
            BTreeMap::new(),
            injection,
            manager.terminal_shell_config(),
            None,
        )
        .await
        .unwrap();
        let (state, tx) = {
            let connections = manager.connections.lock().await;
            let connection = &connections[&id];
            (connection.state.clone(), connection.cmd_tx.clone())
        };
        let rx = state.read().await.event_stream().subscribe();
        Self {
            prediction: if suggestions {
                Some(fixture_prediction(prediction_endpoint(root.into()).await))
            } else {
                None
            },
            manager,
            id,
            state,
            tx,
            rx,
            root: root.into(),
        }
    }

    fn fixture_binary(root: &Path) -> PathBuf {
        let binary = root.join("codex cli");
        fs::write(&binary, include_bytes!("fixtures/codex-app-server.cjs")).unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
        binary
    }

    async fn fake(root: &Path, sid: Option<&str>) -> Self {
        Self::launch_for(
            root,
            &Self::fixture_binary(root),
            sid,
            r#"{"model_provider":"global","features.apps":false}"#,
            "web",
            true,
        )
        .await
    }

    async fn next(&mut self) -> AcpEvent {
        timeout(Duration::from_secs(12), self.rx.recv())
            .await
            .expect("timed out waiting for a Codex event")
            .unwrap()
            .payload
            .clone()
    }

    async fn ready(&mut self) -> String {
        loop {
            let state = self.state.read().await;
            if state.selectors_ready {
                assert!(state.native_steering_available);
                return state.external_id.clone().unwrap();
            }
            drop(state);
            match self.next().await {
                AcpEvent::Error { message, .. } | AcpEvent::SessionLoadFailed { message, .. } => {
                    panic!("startup failed: {message}")
                }
                _ => {}
            }
        }
    }

    async fn send(&self, s: &str) {
        self.manager
            .send_prompt_inner(&self.id, vec![text(s)], None, self.prediction.clone())
            .await
            .unwrap();
    }

    async fn turn(&mut self, reason: &str) -> Vec<AcpEvent> {
        let mut events = vec![];
        loop {
            let e = self.next().await;
            if let AcpEvent::TurnComplete { stop_reason, .. } = e {
                assert_eq!(stop_reason, reason, "{events:?}");
                return events;
            }
            events.push(e);
        }
    }

    fn wire(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("wire.jsonl"))
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    async fn close(self) {
        self.manager.disconnect_all().await;
    }

    async fn steer(&self, value: &str, admitted: u64) -> Result<SteerOutcome, AcpError> {
        self.steer_blocks(vec![text(value), image()], admitted)
            .await
    }

    async fn steer_blocks(
        &self,
        blocks: Vec<PromptInputBlock>,
        admitted: u64,
    ) -> Result<SteerOutcome, AcpError> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(ConnectionCommand::Steer {
                blocks,
                admitted_turns_completed: admitted,
                reply,
            })
            .await
            .unwrap();
        timeout(Duration::from_secs(5), rx).await.unwrap().unwrap()
    }

    async fn fork(&self, point: Option<ForkPoint>) -> Result<String, AcpError> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(ConnectionCommand::Fork {
                fork_point: point,
                reply,
            })
            .await
            .unwrap();
        timeout(Duration::from_secs(12), rx)
            .await
            .unwrap()
            .unwrap()
            .map(|r| r.forked_session_id)
    }
}

#[tokio::test]
async fn direct_stdio_selectors_content_tools_and_usage() {
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), None).await;
    assert_eq!(c.ready().await, "parent");
    assert_eq!(
        c.state.read().await.current_mode.as_deref(),
        Some("read-only")
    );
    for (id, value) in [
        ("model", "two"),
        ("reasoning_effort", "high"),
        ("mode", "workspace-write"),
        ("fast-mode", "true"),
    ] {
        c.manager
            .set_config_option(&c.id, id.into(), value.into())
            .await
            .unwrap();
    }
    c.manager
        .send_prompt_inner(
            &c.id,
            vec![text("hello"), image()],
            None,
            c.prediction.clone(),
        )
        .await
        .unwrap();
    let events = c.turn("end_turn").await;
    {
        let state = c.state.read().await;
        let modes = state.modes.as_ref().unwrap();
        assert_eq!(state.current_mode.as_deref(), Some("workspace-write"));
        assert_eq!(modes.current_mode_id, "workspace-write");
        assert!(modes.available_modes.iter().any(|m| m.id == "read-only"));
    }
    let mut content = String::new();
    let mut thinking = String::new();
    for e in &events {
        match e {
            AcpEvent::ContentDelta { text, .. } => content.push_str(text),
            AcpEvent::Thinking { text, .. } => thinking.push_str(text),
            AcpEvent::Error { message, .. } => panic!("{message}"),
            _ => {}
        }
    }
    assert_eq!(content, "你好! done");
    assert_eq!(thinking, "think");
    assert!(events
        .iter()
        .any(|e| matches!(e,AcpEvent::PlanUpdate{entries} if entries[0].status=="in_progress")));
    assert!(events.iter().any(|e|matches!(e,AcpEvent::ToolCallUpdate{raw_output:Some(o),raw_output_append:Some(true),..} if o=="log")));
    assert!(events.iter().any(|e|matches!(e,AcpEvent::ToolCallUpdate{raw_output:Some(o),raw_output_append:Some(false),..} if o=="logs")));
    let tool = |id: &str| {
        events
            .iter()
            .find_map(|e| match e {
                AcpEvent::ToolCall {
                    tool_call_id,
                    raw_input: Some(input),
                    raw_output,
                    title,
                    ..
                } if tool_call_id == id => Some((
                    title.as_str(),
                    serde_json::from_str::<Value>(input).unwrap(),
                    raw_output.as_deref(),
                )),
                _ => None,
            })
            .unwrap_or_else(|| panic!("missing {id}"))
    };
    let (_, edit, _) = tool("file");
    assert_eq!(edit["file_path"], "a.txt");
    assert!(edit["changes"]["a.txt"]["diff"]
        .as_str()
        .unwrap()
        .contains("+ok"));
    let (title, input, output) = tool("mcp");
    let output = output.unwrap();
    assert!(output.contains("Done") && !output.contains("YWJj"));
    assert!(events.iter().any(
        |e| matches!(e, AcpEvent::ToolCall{tool_call_id,images:Some(images),..}
        if tool_call_id=="mcp" && images[0].data=="YWJj" && images[0].mime_type=="image/png")
    ));
    assert_eq!(title, "maxcode-mcp: get_delegation_status");
    assert_eq!(
        input,
        json!({"server":"maxcode-mcp", "tool":"get_delegation_status", "arguments":{"task_id":"example"}})
    );
    let (_, _, output) = tool("search");
    assert_eq!(
        serde_json::from_str::<Value>(output.unwrap()).unwrap(),
        json!({"formatted_output":"","exit_code":1})
    );
    let (title, input, _) = tool("child-started");
    assert_eq!(title, "Agent");
    assert_eq!(input["agent_id"], "agent-1");
    assert!(events.iter().any(|e| matches!(e,AcpEvent::ToolCallUpdate{tool_call_id,status:Some(s),..} if tool_call_id=="child-started" && s=="completed")));
    assert!(events.iter().any(|e| matches!(
        e,
        AcpEvent::UsageUpdate {
            used: 25,
            size: 100
        }
    )));
    while !matches!(c.next().await,AcpEvent::PromptSuggestion{text:Some(t),..} if t=="next") {}
    let log = c.wire();
    assert_eq!(
        log[0]["argv"],
        json!(["app-server", "--listen", "stdio://"])
    );
    assert_eq!(log[1]["method"], "initialize");
    assert_eq!(log[1]["params"]["capabilities"]["experimentalApi"], true);
    assert_eq!(log[2]["method"], "initialized");
    assert_eq!(log[3]["method"], "thread/start");
    assert!(log[3]["params"].get("sandbox").is_none());
    assert_eq!(log[4]["method"], "model/list");
    assert_eq!(log[5]["params"]["cursor"], "p2");
    assert!(log
        .iter()
        .any(|f| f["params"]["sandboxPolicy"]["type"] == "workspaceWrite"));
    let p = &log.iter().find(|f| f["method"] == "turn/start").unwrap()["params"];
    assert_eq!(p["model"], "two");
    assert_eq!(p["effort"], "high");
    assert_eq!(p["serviceTier"], "priority");
    assert_eq!(p["input"][1]["url"], "data:image/png;base64,YWJj");
    assert!(!log.iter().any(|f| f["method"]
        .as_str()
        .is_some_and(|m| m.starts_with("session/"))));
    c.close().await;
}

#[tokio::test]
async fn resume_and_fork_keep_saved_identity_and_provider() {
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), Some("saved")).await;
    assert_eq!(c.ready().await, "saved");
    let point = ForkPoint {
        message_id: "local-message".into(),
        message_fingerprint: Some(crate::acp::fork::fingerprint_agent_message("hello world")),
        message_occurrence: Some(1),
    };
    assert_eq!(c.fork(Some(point)).await.unwrap(), "child");
    c.send("after fork").await;
    c.turn("end_turn").await;
    let log = c.wire();
    assert!(!log.iter().any(|f| f["method"] == "thread/start"));
    assert_eq!(log[3]["method"], "thread/read");
    for method in ["thread/resume", "thread/fork"] {
        let p = &log.iter().find(|f| f["method"] == method).unwrap()["params"];
        assert_eq!(p["threadId"], "saved");
        assert_eq!(p["modelProvider"], "original");
        assert!(p["config"].get("model_provider").is_none());
        assert!(p.get("sandbox").is_none());
        if method == "thread/fork" {
            assert_eq!(p["lastTurnId"], "split-point");
        }
    }
    assert!(log
        .iter()
        .any(|f| f["method"] == "turn/start" && f["params"]["threadId"] == "child"));
    c.close().await;
}

#[tokio::test(start_paused = true)]
async fn catalog_refresh_keeps_last_good_result_until_expiry() {
    use catalog::Lookup;
    let scope = Some([73; 32]);
    let provider = Some("test-refresh");
    let models = Arc::new(vec![json!({"model":"first"})]);
    let mut cold = Lookup::default();
    assert_eq!(cold.start(scope, provider), (None, true));
    cold.finish(Some(models.clone()));
    tokio::time::advance(Duration::from_secs(599)).await;
    assert_eq!(
        Lookup::default().start(scope, provider),
        (Some(models.clone()), false)
    );
    tokio::time::advance(Duration::from_secs(2)).await;
    let mut refresh = Lookup::default();
    assert_eq!(refresh.start(scope, provider), (Some(models.clone()), true));
    let mut waiting = Lookup::default();
    assert_eq!(
        waiting.start(scope, provider),
        (Some(models.clone()), false)
    );
    refresh.finish(None);
    assert!(waiting.shared().await.is_none());
    let mut retry = Lookup::default();
    assert_eq!(retry.start(scope, provider), (Some(models), true));
    let mut peer = Lookup::default();
    assert!(!peer.start(scope, provider).1);
    let newer = Arc::new(vec![json!({"model":"second"})]);
    retry.finish(Some(newer.clone()));
    assert_eq!(peer.shared().await, Some(newer.clone()));
    assert_eq!(
        Lookup::default().start(scope, provider),
        (Some(newer), false)
    );
    tokio::time::advance(Duration::from_secs(3601)).await;
    assert_eq!(Lookup::default().start(scope, provider), (None, true));
}

#[tokio::test]
async fn codex_reuses_complete_catalog_across_threads_without_sharing_selections() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let binary = Client::fixture_binary(root);
    let mut first = Client::scripted(root, &binary, None).await;
    first.ready().await;
    first
        .manager
        .set_config_option(&first.id, "model".into(), "two".into())
        .await
        .unwrap();
    first.send("select two").await;
    first.turn("end_turn").await;
    assert!(first
        .wire()
        .iter()
        .any(|m| m["method"] == "turn/start" && m["params"]["model"] == "two"));
    first.close().await;

    for (sid, expected_pages) in [
        ("saved", 2),
        ("other-effort", 2),
        ("other-provider", 4),
        ("saved", 4),
        ("config-change", 6),
        ("account-change", 8),
    ] {
        if sid == "config-change" {
            fs::write(root.join("config.toml"), "# changed").unwrap();
        }
        if sid == "account-change" {
            fs::write(root.join("auth.json"), "{}").unwrap();
        }
        let mut c = if sid == "other-effort" {
            Client::launch_for(
                root,
                &binary,
                Some(sid),
                r#"{"model":"one","model_reasoning_effort":"high"}"#,
                "web",
                false,
            )
            .await
        } else {
            Client::scripted(root, &binary, Some(sid)).await
        };
        assert_eq!(c.ready().await, sid);
        let log = c.wire();
        assert_eq!(
            log.iter().filter(|f| f["method"] == "model/list").count(),
            expected_pages,
            "{sid}"
        );
        assert!(c
            .state
            .read()
            .await
            .config_options
            .iter()
            .flatten()
            .any(|option| {
                matches!(&option.kind, SessionConfigKindInfo::Select(sel)
                if option.id == "model" && sel.current_value == "one"
                    && sel.options.iter().any(|m| m.value == "two"))
            }));
        c.close().await;
    }
}

#[tokio::test]
async fn codex_retries_incomplete_pages_and_shares_concurrent_catalog_reads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let binary = Client::fixture_binary(root);
    let mut failed = Client::scripted(root, &binary, Some("broken-page")).await;
    failed.ready().await;
    failed.close().await;
    let (mut a, mut b) = tokio::join!(
        Client::scripted(root, &binary, Some("a")),
        Client::scripted(root, &binary, Some("b"))
    );
    assert_eq!(tokio::join!(a.ready(), b.ready()), ("a".into(), "b".into()));
    for c in [a, b] {
        assert_eq!(
            c.wire()
                .iter()
                .filter(|f| f["method"] == "model/list")
                .count(),
            4
        );
        assert!(c
            .state
            .read()
            .await
            .config_options
            .iter()
            .flatten()
            .any(|option| {
                matches!(&option.kind, SessionConfigKindInfo::Select(sel)
                if option.id == "model" && sel.options.iter().any(|m| m.value == "two"))
            }));
        c.close().await;
    }
}

#[tokio::test]
async fn resumed_thread_can_send_before_optional_metadata_arrives() {
    for sid in ["slow-catalog", "slow-goal"] {
        let dir = tempfile::tempdir().unwrap();
        let mut c = Client::fake(dir.path(), Some(sid)).await;
        // Exclude process startup from the metadata budget even on a busy CI host.
        timeout(Duration::from_secs(10), async {
            while !fs::read_to_string(dir.path().join("wire.jsonl"))
                .unwrap_or_default()
                .contains("thread/goal/get")
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("metadata query was never sent");
        let ready = timeout(Duration::from_millis(500), c.ready())
            .await
            .unwrap_or_else(|_| panic!("resume blocked by {sid}"));
        assert_eq!(ready, sid);
        c.send("continue").await;
        c.turn("end_turn").await;
        timeout(Duration::from_secs(3), async {
            loop {
                let s = c.state.read().await;
                let has_catalog = s.config_options.iter().flatten().any(|option| {
                    matches!(&option.kind, SessionConfigKindInfo::Select(sel)
                        if option.id == "model" && sel.current_value == "one"
                            && sel.options.iter().any(|m| m.value == "two"))
                });
                if has_catalog && (sid != "slow-goal" || s.goal_active) {
                    break;
                }
                drop(s);
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("late metadata was not restored");
        let log = c.wire();
        assert!(!log.iter().any(|f| f["method"] == "thread/start"));
        let turns: Vec<_> = log.iter().filter(|f| f["method"] == "turn/start").collect();
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0]["params"]["threadId"], sid);
        assert_eq!(turns[0]["params"]["model"], "one");
        assert_eq!(turns[0]["params"]["effort"], "medium");
        c.close().await;
    }
}

#[tokio::test]
async fn failed_resume_never_substitutes_a_new_thread() {
    for sid in ["missing", "wrong-provider", "wrong-id"] {
        let dir = tempfile::tempdir().unwrap();
        let mut c = Client::fake(dir.path(), Some(sid)).await;
        loop {
            match c.next().await {
                AcpEvent::SessionLoadFailed { session_id, .. } => {
                    assert_eq!(session_id, sid);
                    break;
                }
                AcpEvent::SessionStarted { .. } => panic!("opened an unrelated thread"),
                _ => {}
            }
        }
        assert!(!c.wire().iter().any(|f| f["method"] == "thread/start"));
        c.close().await;
    }
}

#[tokio::test]
async fn turn_steering_is_scoped_and_interrupt_releases_the_gate() {
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), None).await;
    c.ready().await;
    c.send("hold").await;
    while !matches!(c.next().await, AcpEvent::ContentDelta { .. }) {}
    assert!(matches!(
        c.steer("new", 0).await,
        Ok(SteerOutcome::Injected)
    ));
    assert!(matches!(
        c.steer("stale", 0).await,
        Ok(SteerOutcome::PromptRequired)
    ));
    assert!(c.steer("unknown", 0).await.is_err());
    assert!(c.steer("wrong generation", 1).await.is_err());
    c.tx.send(ConnectionCommand::Cancel).await.unwrap();
    c.turn("cancelled").await;
    assert!(c.steer("after", 0).await.is_err());
    let log = c.wire();
    let requests: Vec<_> = log.iter().filter(|f| f["method"] == "turn/steer").collect();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[0]["params"]["expectedTurnId"], "t-1");
    assert_eq!(requests[0]["params"]["input"][1]["type"], "image");
    assert_eq!(
        log.iter().filter(|f| f["method"] == "turn/start").count(),
        1
    );
    assert!(!c.state.read().await.turn_in_flight);
    for (prompt, reason) in [
        ("rejected", "error"),
        ("failed", "auth_required"),
        ("ok", "end_turn"),
    ] {
        c.send(prompt).await;
        c.turn(reason).await;
    }
    c.close().await;
}

#[tokio::test]
async fn approvals_are_serialized_and_withdrawn_requests_stay_closed() {
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), None).await;
    c.ready().await;
    c.send("approve").await;
    for option in ["accept", "decline"] {
        loop {
            let event = c.next().await;
            if let AcpEvent::PermissionRequest {
                request_id,
                options,
                tool_call,
                ..
            } = event
            {
                assert_eq!(options.len(), 2);
                if option == "decline" {
                    let title = tool_call["title"].as_str().unwrap();
                    for scope in [
                        "Sync files",
                        "network access",
                        "read /workspace",
                        "write /output",
                    ] {
                        assert!(title.contains(scope), "{title}");
                    }
                }
                c.manager
                    .respond_permission(&c.id, &request_id, option)
                    .await
                    .unwrap();
                break;
            }
        }
    }
    c.turn("end_turn").await;
    c.send("edit").await;
    loop {
        if let AcpEvent::PermissionRequest {
            request_id,
            tool_call,
            ..
        } = c.next().await
        {
            assert!(tool_call["rawInput"]["changes"]["a.txt"]["diff"]
                .as_str()
                .unwrap()
                .contains("+ok"));
            assert_eq!(
                tool_call["_meta"]["permission"]["description"],
                "write file"
            );
            c.manager
                .respond_permission(&c.id, &request_id, "decline")
                .await
                .unwrap();
            break;
        }
    }
    c.turn("end_turn").await;
    c.send("question").await;
    c.turn("end_turn").await;
    let log = c.wire();
    assert!(!log.iter().any(|f| f["id"] == "old"));
    assert!(log.iter().any(|f| f["result"]["decision"] == "accept"));
    assert!(log
        .iter()
        .any(|f| f["id"] == "permission" && f["result"]["permissions"] == json!({})));
    assert!(log
        .iter()
        .any(|f| f["id"] == "edit" && f["result"]["decision"] == "decline"));
    assert!(log
        .iter()
        .any(|f| f["id"] == "question" && f["result"]["answers"] == json!({})));
    c.close().await;
}

#[tokio::test]
async fn native_commands_use_their_own_methods() {
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), None).await;
    c.ready().await;
    for command in [
        "/goal write tests",
        "/goal pause",
        "/goal clear",
        "/compact",
        "/review",
        "/plan check",
    ] {
        c.send(command).await;
        let events = c.turn("end_turn").await;
        if command == "/goal write tests" {
            assert!(c.state.read().await.goal_active);
            assert!(events
                .iter()
                .any(|e| matches!(e,AcpEvent::ContentDelta{text,..} if text=="working on goal")));
        } else {
            assert!(!c.state.read().await.goal_active);
        }
    }
    let log = c.wire();
    for method in [
        "thread/goal/set",
        "thread/goal/clear",
        "thread/compact/start",
        "review/start",
    ] {
        assert!(log.iter().any(|f| f["method"] == method), "{method}");
    }
    let turns: Vec<_> = log.iter().filter(|f| f["method"] == "turn/start").collect();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0]["params"]["collaborationMode"]["mode"], "plan");
    assert_eq!(turns[0]["params"]["input"][0]["text"], "check");
    c.close().await;
}

/// The official CLI gets a local Responses stream. A script can request real
/// tools in the temporary home. No credentials or external model are involved.
enum LocalReply {
    Text,
    Suggestion,
    Wait,
    RequestCommand,
    RequestEdit,
    ReadOnlyCommand,
    BackgroundSleep,
}

fn local_response(index: usize, action: LocalReply) -> String {
    let id = format!("resp_{index}");
    let message_id = format!("msg_{index}");
    let text = match action {
        LocalReply::Suggestion => r#"{"suggestion":"再跑一次测试"}"#,
        _ => "Local test reply",
    };
    let arguments = match action {
        LocalReply::RequestCommand => Some(json!({
            "cmd":"printf approval-test",
            "sandbox_permissions":"require_escalated",
            "justification":"Confirm the local test?"
        })),
        LocalReply::RequestEdit => Some(json!({
            "cmd":"apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: denied.txt\n+sample\n*** End Patch\nPATCH"
        })),
        LocalReply::BackgroundSleep => Some(json!({"cmd":"sleep 32", "yield_time_ms":100})),
        LocalReply::ReadOnlyCommand => Some(json!({"cmd":"printf local-check"})),
        _ => None,
    };
    let item = if let Some(args) = arguments {
        json!({"type":"function_call","id":format!("fc_{index}"),"call_id":format!("call_{index}"),
            "name":"exec_command","arguments":args.to_string(),"status":"completed"})
    } else {
        json!({"type":"message","id":message_id,"role":"assistant","status":"completed",
            "content":[{"type":"output_text","text":text,"annotations":[]}]})
    };
    let mut partial = item.clone();
    partial["status"] = json!("in_progress");
    if item["type"] == "message" {
        partial["content"] = json!([]);
    }
    let mut frames = vec![
        json!({"type":"response.created","response":{"id":id,"object":"response","status":"in_progress","output":[]}}),
        json!({"type":"response.output_item.added","output_index":0,"item":partial}),
    ];
    if item["type"] == "message" {
        frames.push(json!({"type":"response.output_text.delta","item_id":message_id,"output_index":0,"content_index":0,"delta":text}));
    }
    frames.push(json!({"type":"response.output_item.done","output_index":0,"item":item}));
    frames.push(json!({"type":"response.completed","response":{"id":id,"object":"response","status":"completed","output":[item],
        "usage":{"input_tokens":20,"output_tokens":5,"total_tokens":25}}}));
    frames
        .iter()
        .map(|f| format!("event: {}\ndata: {f}\n\n", f["type"].as_str().unwrap()))
        .collect()
}

/// Opt in with MAXCODE_TEST_CODEX_BINARY=/absolute/path/to/codex. Uses the
/// real CLI and rollout store but only a loopback model and an empty home.
#[tokio::test]
#[ignore = "requires an installed Codex CLI with App Server v2"]
async fn real_codex_roundtrip_and_provider_change() {
    use axum::{routing::post, Router};
    use std::sync::{atomic::AtomicUsize, Mutex as StdMutex};
    use tokio::sync::Notify;
    let binary = PathBuf::from(std::env::var_os("MAXCODE_TEST_CODEX_BINARY").unwrap());
    assert!(binary.is_absolute() && binary.is_file());
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    let script = Arc::new(StdMutex::new(
        std::collections::VecDeque::<LocalReply>::new(),
    ));
    let pending = Arc::new(Notify::new());
    let responses = script.clone();
    let started = pending.clone();
    let predictions = Arc::new(StdMutex::new(Vec::new()));
    let captured = predictions.clone();
    let mock = Router::new().route(
        "/v1/responses",
        post(move |body: axum::body::Bytes| {
            let i = calls.fetch_add(1, Ordering::SeqCst);
            let action = responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(LocalReply::Text);
            let started = started.clone();
            if matches!(action, LocalReply::Wait | LocalReply::Suggestion) {
                captured
                    .lock()
                    .unwrap()
                    .push(serde_json::from_slice::<Value>(&body).unwrap());
            }
            async move {
                if matches!(action, LocalReply::Wait) {
                    started.notify_one();
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
                (
                    [("content-type", "text/event-stream")],
                    local_response(i, action),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let config = |provider: &str| {
        format!(
            r#"
model_provider = "{provider}"
model = "gpt-5.4"
approval_policy = "on-request"
sandbox_mode = "read-only"
[model_providers.local_fixture]
name = "Local test"
base_url = "http://{addr}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[model_providers.other_fixture]
name = "Changed default"
base_url = "http://{addr}/wrong"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[features]
apps = false
[analytics]
enabled = false
"#
        )
    };
    let settings = root.join("config.toml");
    fs::write(&settings, config("local_fixture")).unwrap();
    let mut c = Client::scripted(&root, &binary, None).await;
    let sid = c.ready().await;
    // Select a model offered by this CLI. A provider may start on a custom
    // model for which the catalog exposes no reasoning controls.
    let selected = {
        let s = c.state.read().await;
        s.config_options
            .as_ref()
            .unwrap()
            .iter()
            .find_map(|opt| match &opt.kind {
                SessionConfigKindInfo::Select(sel) if opt.id == "model" => sel
                    .options
                    .iter()
                    .find(|m| m.value != sel.current_value)
                    .map(|m| m.value.clone()),
                _ => None,
            })
            .expect("no alternate model offered")
    };
    c.manager
        .set_config_option(&c.id, "model".into(), selected)
        .await
        .unwrap();
    c.manager
        .set_config_option(&c.id, "reasoning_effort".into(), "high".into())
        .await
        .unwrap();
    c.manager.set_mode(&c.id, "read-only".into()).await.unwrap();
    c.send("first local test").await;
    let events = c.turn("end_turn").await;
    assert!(
        !events.iter().any(|e| matches!(e, AcpEvent::Error { .. })),
        "{events:?}"
    );
    assert!(
        events
            .iter()
            .any(|e| matches!(e,AcpEvent::ContentDelta{text,..} if text=="Local test reply")),
        "{events:?}"
    );
    c.close().await;
    fs::write(&settings, config("other_fixture")).unwrap();
    let mut c = Client::scripted(&root, &binary, Some(&sid)).await;
    assert_eq!(c.ready().await, sid);
    c.send("continue local test").await;
    let events = c.turn("end_turn").await;
    assert!(events
        .iter()
        .any(|e| matches!(e,AcpEvent::ContentDelta{text,..} if text=="Local test reply")));
    let child = c.fork(None).await.unwrap();
    assert_ne!(sid, child);
    c.send("forked local test").await;
    c.turn("end_turn").await;
    // Hold a live model request so the test can steer and interrupt without
    // racing a completed answer, then prove the next prompt still works.
    script.lock().unwrap().push_back(LocalReply::Wait);
    c.send("pending local turn").await;
    timeout(Duration::from_secs(10), pending.notified())
        .await
        .unwrap();
    let generation = c.state.read().await.turns_completed;
    assert!(matches!(
        c.steer_blocks(vec![text("live feedback")], generation)
            .await
            .unwrap(),
        SteerOutcome::Injected
    ));
    c.tx.send(ConnectionCommand::Cancel).await.unwrap();
    c.turn("cancelled").await;
    assert!(!c.state.read().await.turn_in_flight);
    c.send("new request after interrupt").await;
    c.turn("end_turn").await;
    assert!(count.load(Ordering::SeqCst) >= 5);
    // A denied approval must never execute. Let a plain, read-only command
    // run afterwards and check its output reached MaxCode's existing UI.
    for (expected, decision) in [("execute", "cancel"), ("edit", "decline")] {
        if expected == "execute" {
            script.lock().unwrap().push_back(LocalReply::RequestCommand);
            c.send("test command approval").await;
        } else {
            script
                .lock()
                .unwrap()
                .extend([LocalReply::RequestEdit, LocalReply::ReadOnlyCommand]);
            c.send("test file approval").await;
        }
        loop {
            match c.next().await {
                AcpEvent::PermissionRequest {
                    request_id,
                    tool_call,
                    options,
                    ..
                } => {
                    assert_eq!(tool_call["kind"], expected);
                    assert!(
                        options.iter().any(|o| o.option_id == decision),
                        "{options:?}"
                    );
                    if expected == "edit" {
                        let edits = tool_call["rawInput"]["changes"].as_object().unwrap();
                        assert!(edits
                            .iter()
                            .any(|(path, edit)| path.ends_with("/denied.txt")
                                && edit["diff"].as_str().unwrap().contains("+sample")));
                    } else {
                        assert_eq!(
                            tool_call["_meta"]["permission"]["description"],
                            "Confirm the local test?"
                        );
                        assert!(tool_call["rawInput"]["command"]
                            .as_str()
                            .unwrap()
                            .contains("approval-test"));
                    }
                    c.manager
                        .respond_permission(&c.id, &request_id, decision)
                        .await
                        .unwrap();
                    break;
                }
                AcpEvent::Error { message, .. } => panic!("real CLI approval: {message}"),
                AcpEvent::TurnComplete { .. } => panic!("missing {expected} approval"),
                _ => {}
            }
        }
        if decision == "cancel" {
            c.turn("cancelled").await;
            assert!(!c.state.read().await.turn_in_flight);
        }
    }
    let events = c.turn("end_turn").await;
    assert!(!root.join("denied.txt").exists());
    assert!(events.iter().any(|e|matches!(e, AcpEvent::ToolCallUpdate {status:Some(status),raw_output:Some(output),..}
        if status=="completed" && output.contains("local-check"))), "missing command output: {events:?}");
    c.close().await;
    // Repeated assistant messages must still select the requested occurrence.
    let mut c = Client::scripted(&root, &binary, Some(&sid)).await;
    assert_eq!(c.ready().await, sid);
    let branch = c
        .fork(Some(ForkPoint {
            message_id: "first-reply".into(),
            message_fingerprint: Some(crate::acp::fork::fingerprint_agent_message(
                "Local test reply",
            )),
            message_occurrence: Some(1),
        }))
        .await
        .unwrap();
    c.send("from first reply").await;
    c.turn("end_turn").await;
    assert_eq!(
        fs::read_to_string(settings).unwrap(),
        config("other_fixture")
    );
    c.close().await;
    // MaxCode's ordinary history reader must see both the original rollout
    // and child, including the parent's turns inherited by reference.
    use crate::parsers::{codex::CodexParser, AgentParser};
    let history = CodexParser::with_base_dir(root.join("sessions"));
    let original = history.get_conversation(&sid).unwrap();
    let fork = history.get_conversation(&child).unwrap();
    let original_text = serde_json::to_string(&original.turns).unwrap();
    let fork_text = serde_json::to_string(&fork.turns).unwrap();
    assert!(original_text.contains("first local test"));
    assert!(original_text.contains("continue local test"));
    assert!(!original_text.contains("forked local test"));
    assert!(fork_text.contains("continue local test"));
    assert!(fork_text.contains("forked local test"));
    assert!(fork_text.contains("new request after interrupt"));
    let cut = history.get_conversation(&branch).unwrap();
    let cut_text = serde_json::to_string(&cut.turns).unwrap();
    assert!(cut_text.contains("first local test"));
    assert!(cut_text.contains("from first reply"));
    assert!(!cut_text.contains("continue local test"));
    // These commands have different native acknowledgement shapes. For
    // compaction the turn id arrives later in a notification.
    let mut c = Client::scripted(&root, &binary, Some(&branch)).await;
    assert_eq!(c.ready().await, branch);
    c.send("/compact").await;
    let events = c.turn("end_turn").await;
    assert!(events
        .iter()
        .any(|event| matches!(event,AcpEvent::ToolCall{kind,..} if kind=="think")));
    c.send("/review inspect the fixture").await;
    let events = c.turn("end_turn").await;
    assert!(events.iter().any(
        |event| matches!(event,AcpEvent::ContentDelta{text,..} if text.contains("Local test reply"))
    ));
    c.send("after review").await;
    c.turn("end_turn").await;
    c.close().await;

    // Make the real CLI wait 30 seconds for a prediction. A new user prompt
    // must still get both its own answer and a fresh suggestion immediately.
    let mut c = Client::launch_for(&root, &binary, Some(&branch), "{}", "web", true).await;
    assert_eq!(c.ready().await, branch);
    script.lock().unwrap().extend([
        LocalReply::Text,
        LocalReply::Wait,
        LocalReply::Text,
        LocalReply::Suggestion,
    ]);
    c.prediction = Some(fixture_prediction(format!("http://{addr}/v1")));
    c.send("first prompt with suggestions").await;
    c.turn("end_turn").await;
    timeout(Duration::from_secs(10), pending.notified())
        .await
        .expect("real CLI never started sampling");
    c.send("new message during sampling").await;
    let events = c.turn("end_turn").await;
    assert!(events
        .iter()
        .any(|e| matches!(e, AcpEvent::ContentDelta {text, ..} if text == "Local test reply")));
    assert!(!events.iter().any(|e| matches!(
        e,
        AcpEvent::PromptSuggestion { .. } | AcpEvent::Error { .. }
    )));
    assert_eq!(
        suggestion_contract::next_offer(&mut c).await,
        "再跑一次测试"
    );
    c.close().await;
    let turns = serde_json::to_string(&history.get_conversation(&branch).unwrap().turns).unwrap();
    assert!(turns.contains("new message during sampling"));
    assert!(!turns.contains("再跑一次测试"));
    let requests = predictions.lock().unwrap();
    let body = requests.last().unwrap();
    assert_eq!(body["instructions"], suggestions::PROMPT);
    assert_eq!(body["reasoning"]["effort"], "low");
    assert_eq!(body["model"], "reply-only");
    let input = body["input"].as_array().unwrap();
    assert!(input.len() <= 6);
    assert_eq!(
        input[input.len() - 2]["content"],
        "new message during sampling"
    );
    assert_eq!(input.last().unwrap()["content"], "Local test reply");
    assert!(!body.to_string().contains("skills_instructions"));
    assert!(!body.to_string().contains("AGENTS.md"));
    assert!(body.get("tools").is_none());
    server.abort();
}

// Run separately with MAXCODE_ACP_BACKGROUND_KEEPALIVE_MAX_SECS=12 and
// MAXCODE_TEST_CODEX_BINARY set. The model is local, the shell process is real.
#[tokio::test]
#[ignore = "requires Codex CLI and a shortened keepalive window"]
async fn real_codex_background_sleep_outlives_two_keepalive_windows() {
    use axum::{routing::post, Router};
    use std::sync::atomic::AtomicUsize;
    assert_eq!(
        std::env::var("MAXCODE_ACP_BACKGROUND_KEEPALIVE_MAX_SECS").unwrap(),
        "12"
    );
    let binary = PathBuf::from(std::env::var_os("MAXCODE_TEST_CODEX_BINARY").unwrap());
    let count = Arc::new(AtomicUsize::new(0));
    let app = Router::new().route(
        "/v1/responses",
        post(move || {
            let index = count.fetch_add(1, Ordering::SeqCst);
            async move {
                let reply = if index == 0 {
                    LocalReply::BackgroundSleep
                } else {
                    LocalReply::Text
                };
                (
                    [("content-type", "text/event-stream")],
                    local_response(index, reply),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::write(
        root.join("config.toml"),
        format!(
            r#"
model_provider = "local_fixture"
model = "gpt-5.4"
approval_policy = "never"
sandbox_mode = "read-only"
[model_providers.local_fixture]
name = "Local test"
base_url = "http://{addr}/v1"
wire_api = "responses"
[features]
apps = false
[analytics]
enabled = false
"#
        ),
    )
    .unwrap();
    let mut c = Client::scripted(&root, &binary, None).await;
    c.ready().await;
    c.send("test background terminal").await;
    c.turn("end_turn").await;
    timeout(Duration::from_secs(8), async {
        while !c.state.read().await.has_live_async_task(chrono::Utc::now()) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    for _ in 0..5 {
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(c.state.read().await.has_live_async_task(chrono::Utc::now()));
        assert_eq!(c.manager.sweep_idle(Duration::from_secs(2)).await, 0);
    }
    timeout(Duration::from_secs(20), async {
        while c
            .state
            .read()
            .await
            .async_tasks
            .values()
            .any(|t| t.state == "running")
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(c.manager.sweep_idle(Duration::from_secs(2)).await, 1);
    server.abort();
}

#[tokio::test]
async fn background_terminals_renew_only_while_confirmed_alive() {
    use chrono::Utc;
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), None).await;
    c.ready().await;
    c.send("background").await;
    c.turn("end_turn").await;
    while !matches!(c.next().await, AcpEvent::AsyncTask { .. }) {}

    // Age the session past both deadlines. Let real native polls renew it twice.
    let expired = Utc::now() - chrono::Duration::hours(2);
    for _ in 0..2 {
        {
            let mut state = c.state.write().await;
            state.last_activity_at = expired;
            state.async_task_activity_at = Some(expired);
            assert!(!state.has_active_background_work(Utc::now()));
        }
        timeout(Duration::from_secs(12), async {
            while !c.state.read().await.has_active_background_work(Utc::now()) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("live terminal did not renew its lease");
        assert_eq!(c.state.read().await.last_activity_at, expired);
        assert_eq!(c.manager.sweep_idle(Duration::from_secs(180)).await, 0);
    }

    assert!(c.manager.stop_async_task(&c.id, "shell").await.unwrap());
    loop {
        if let AcpEvent::AsyncTask { delta } = c.next().await {
            assert!(!delta.spawned);
            assert_eq!(delta.state.as_deref(), Some("stopped"));
            break;
        }
    }
    assert!(!c.state.read().await.has_active_background_work(Utc::now()));
    c.state.write().await.last_activity_at = expired;
    assert_eq!(c.manager.sweep_idle(Duration::from_secs(180)).await, 1);
}

#[tokio::test]
async fn background_terminals_are_stopped_by_native_process_id() {
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), None).await;
    c.ready().await;
    c.send("background").await;
    c.turn("end_turn").await;
    loop {
        if let AcpEvent::AsyncTask { delta } = c.next().await {
            assert_eq!(delta.task_id, "shell");
            assert!(delta.spawned && delta.can_stop == Some(true));
            break;
        }
    }
    assert!(!c.manager.stop_async_task(&c.id, "fake").await.unwrap());
    assert!(c.manager.stop_async_task(&c.id, "shell").await.unwrap());
    let mut card_closed = false;
    loop {
        match c.next().await {
            AcpEvent::ToolCallUpdate {
                tool_call_id,
                status,
                ..
            } if tool_call_id == "shell" => {
                card_closed = status.as_deref() == Some("completed");
            }
            AcpEvent::AsyncTask { delta } => {
                assert_eq!(delta.state.as_deref(), Some("stopped"));
                assert!(card_closed);
                break;
            }
            _ => {}
        }
    }
    assert_eq!(
        c.wire()
            .iter()
            .filter(|v| v["method"] == "thread/backgroundTerminals/terminate")
            .count(),
        1
    );
    c.close().await;
}

#[tokio::test]
async fn interactive_questions_and_plan_reviews_use_the_existing_cards() {
    use crate::acp::{
        plan_approval::{PlanApprovalAnswer, PlanApprovalDecision},
        question::{QuestionAnswer, QuestionAnswerItem},
    };
    let dir = tempfile::tempdir().unwrap();
    let mut c = Client::fake(dir.path(), Some("interactive")).await;
    c.ready().await;
    c.send("question").await;
    loop {
        if let AcpEvent::QuestionRequest {
            question_id,
            questions,
        } = c.next().await
        {
            assert_eq!(questions[0].question, "Who?");
            let answer = QuestionAnswer {
                declined: false,
                answers: vec![QuestionAnswerItem {
                    question_id: questions[0].id.clone(),
                    labels: vec!["Max".into()],
                }],
            };
            c.manager
                .answer_question(&c.id, &question_id, answer)
                .await
                .unwrap();
            break;
        }
    }
    c.turn("end_turn").await;
    assert!(
        c.wire()
            .iter()
            .any(|f| f["id"] == "question"
                && f["result"]["answers"]["a"]["answers"] == json!(["Max"]))
    );
    for decision in [
        Some(PlanApprovalDecision::RequestChanges),
        Some(PlanApprovalDecision::Abandon),
        Some(PlanApprovalDecision::Approve),
        None,
    ] {
        c.send("/plan plan").await;
        loop {
            if let AcpEvent::PlanApprovalRequest {
                approval_id,
                plan_markdown,
                ..
            } = c.next().await
            {
                assert_eq!(plan_markdown, "Proposed plan");
                if let Some(decision) = decision {
                    c.manager
                        .answer_plan_approval(
                            &c.id,
                            &approval_id,
                            PlanApprovalAnswer {
                                decision,
                                feedback: Some("/compact".into()),
                            },
                        )
                        .await
                        .unwrap();
                } else {
                    c.tx.send(ConnectionCommand::Cancel).await.unwrap();
                }
                break;
            }
        }
        c.turn(if decision.is_none() {
            "cancelled"
        } else {
            "end_turn"
        })
        .await;
    }
    let log = c.wire();
    assert!(log
        .iter()
        .any(|m| m["method"] == "turn/start" && m["params"]["input"][0]["text"] == "/compact"));
    assert!(log.iter().any(|m| m["method"] == "turn/start"
        && m["params"]["collaborationMode"]["mode"] == "default"
        && m["params"]["input"][0]["text"] == "Implement the approved plan."));
    assert_eq!(
        log.iter()
            .filter(|m| m["method"] == "thread/settings/update"
                && m["params"]["collaborationMode"]["mode"] == "default")
            .count(),
        2
    );
    assert!(!log
        .iter()
        .any(|m| m["method"] == "turn/interrupt" || m["method"] == "thread/compact/start"));
    c.close().await;
}

#[tokio::test]
async fn uncertain_delivery_and_process_exit_do_not_replay() {
    for prompt in ["crash", "malformed"] {
        let root = tempfile::tempdir().unwrap();
        let mut c = Client::fake(root.path(), None).await;
        c.ready().await;
        c.send(prompt).await;
        let mut failure = false;
        loop {
            match c.next().await {
                AcpEvent::StatusChanged {
                    status: ConnectionStatus::Disconnected,
                } => break,
                AcpEvent::Error { terminal: true, .. } => failure = true,
                _ => {}
            }
        }
        assert!(failure);
        assert_eq!(
            c.wire()
                .iter()
                .filter(|v| v["method"] == "turn/start")
                .count(),
            1
        );
        c.close().await;
    }
}

#[tokio::test]
async fn preflight_checks_the_selected_cli_and_never_falls_back_on_a_bad_override() {
    use crate::acp::preflight::run_preflight_with_env;
    let dir = tempfile::tempdir().unwrap();
    let cli = dir.path().join("test codex");
    let env = BTreeMap::from([("CODEX_PATH".into(), cli.to_string_lossy().into_owned())]);
    assert!(!run_preflight_with_env(AgentType::Codex, &env).await.passed);
    fs::write(&cli, "#!/bin/sh\necho 'codex-cli 0.170'\n").unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(!run_preflight_with_env(AgentType::Codex, &env).await.passed);
    fs::write(&cli,"#!/bin/sh\ntest \"$*\" = 'app-server --help' || exit 1\necho 'app-server --listen stdio://'\n").unwrap();
    let result = run_preflight_with_env(AgentType::Codex, &env).await;
    assert!(result.passed);
    assert!(result.adapter.is_none());
    assert_eq!(result.checks.len(), 1);
    assert_eq!(result.checks[0].check_id, "codex_cli");
}

#[test]
fn codex_effort_labels_keep_lowercase_values() {
    let open = json!({"model":"example","reasoningEffort":"xhigh"});
    let levels = [
        ("low", "Low"),
        ("medium", "Medium"),
        ("high", "High"),
        ("xhigh", "Xhigh"),
    ];
    let model = json!({
        "model": "example",
        "supportedReasoningEfforts": levels.map(|(id, _)| json!({"reasoningEffort":id}))
    });
    for models in [vec![model], vec![]] {
        let expected = if models.is_empty() {
            &levels[3..]
        } else {
            &levels[..]
        };
        let settings = Settings::new(&open, models, &BTreeMap::new());
        let option = settings
            .options()
            .into_iter()
            .find(|o| o.id == "reasoning_effort")
            .unwrap();
        let SessionConfigKindInfo::Select(select) = option.kind else {
            panic!("expected reasoning effort selector");
        };
        assert_eq!(select.current_value, "xhigh");
        let actual: Vec<_> = select
            .options
            .iter()
            .map(|o| (o.value.as_str(), o.name.as_str()))
            .collect();
        assert_eq!(actual, expected);
    }
}

#[test]
fn custom_permission_profiles_are_never_rounded_to_broader_presets() {
    for settings in [
        json!({"sandbox":{"type":"workspaceWrite"},"approvalPolicy":"untrusted"}),
        json!({"sandbox":{"type":"dangerFullAccess"},"approvalPolicy":"on-request"}),
        json!({"sandbox":{"type":"workspaceWrite"},"approvalPolicy":"on-request","activePermissionProfile":{"id":"restricted"}}),
        json!({"sandbox":{"type":"readOnly"},"approvalPolicy":{"granular":{"sandbox_approval":true}}}),
    ] {
        let state = Settings::new(&settings, vec![], &BTreeMap::new());
        assert_eq!(state.mode, "configured");
        let params = settings::open_params(
            Path::new("/tmp"),
            &json!({}),
            &BTreeMap::from([("mode".into(), state.mode)]),
            None,
        );
        assert!(params.get("approvalPolicy").is_none());
        assert!(params.get("sandbox").is_none());
    }
    let params = settings::open_params(
        Path::new("/tmp"),
        &json!({}),
        &BTreeMap::from([("mode".into(), "read-only".into())]),
        Some("agent-full-access"),
    );
    assert_eq!(params["sandbox"], "read-only");
    assert_eq!(params["approvalPolicy"], "on-request");
}
