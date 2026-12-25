use super::*;
use crate::db::test_helpers::{fresh_in_memory_db, seed_conversation, seed_folder};
use axum::body::{to_bytes, Body};
use tower::ServiceExt;

const TOKEN: &str = "test-credential-only-0123456789abcdef";
fn config() -> Config {
    Config {
        enabled: true,
        public_origin: None,
        token_sha256: format!("{:x}", Sha256::digest(TOKEN)),
        projects: vec!["/allowed".into()],
        agents: vec![AgentType::Codex],
        read_history: false,
    }
}

async fn test_router(state: Arc<AppState>) -> Router {
    let stored = Stored {
        digest: config().token_sha256,
        config: config(),
    };
    metadata::upsert_value(
        &state.db.conn,
        CONFIG_KEY,
        &serde_json::to_string(&stored).unwrap(),
    )
    .await
    .unwrap();
    router()
        .layer(Extension(LocalListener(Default::default())))
        .layer(Extension(state))
}

async fn request(app: &Router, token: &str, origin: bool, body: Value) -> (StatusCode, Value) {
    let mut builder = Request::post("/mcp")
        .header("host", "127.0.0.1:3080")
        .extension(ConnectInfo("127.0.0.1:1234".parse::<SocketAddr>().unwrap()))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json");
    if origin {
        builder = builder.header("origin", "https://example.org");
    }
    let res = app
        .clone()
        .oneshot(builder.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = to_bytes(res.into_body(), 128 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn handshake_requires_independent_token_and_advertises_permission_tools() {
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(AppState::new_for_test(
        fresh_in_memory_db().await,
        dir.path().into(),
    ));
    let app = test_router(state).await;
    let init = json!({"jsonrpc":"2.0","id":"abc","method":"initialize","params":{"protocolVersion":"2025-06-18"}});
    assert_eq!(
        request(&app, "wrong", false, init.clone()).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(&app, TOKEN, true, init.clone()).await.0,
        StatusCode::FORBIDDEN
    );
    let (_, res) = request(&app, TOKEN, false, init).await;
    assert_eq!(res["id"], "abc");
    assert_eq!(res["result"]["protocolVersion"], "2025-06-18");
    let (_, res) = request(
        &app,
        TOKEN,
        false,
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
    )
    .await;
    let names = res["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        names,
        [
            "list_projects",
            "list_agents",
            "list_chats",
            "start_chat",
            "send_message",
            "get_status",
            "get_result",
            "get_permission",
            "set_permission",
            "respond_approval",
            "stop_chat"
        ]
    );
    let bad = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"start_chat","arguments":{"project_id":1,"agent":"codex","message":"hi","mode":"bypass","request_id":uuid::Uuid::new_v4().to_string()}}});
    assert_eq!(
        request(&app, TOKEN, false, bad).await.1["error"]["code"],
        -32602
    );
    let notify = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
    assert_eq!(
        request(&app, TOKEN, false, notify).await.0,
        StatusCode::ACCEPTED
    );
}

#[tokio::test]
async fn project_and_history_permissions_apply_to_direct_id_lookups() {
    let dir = tempfile::tempdir().unwrap();
    let db = fresh_in_memory_db().await;
    let allowed = seed_folder(&db, "/allowed").await;
    let hidden = seed_folder(&db, "/hidden").await;
    let old = seed_conversation(&db, allowed, AgentType::Codex).await;
    let other = seed_conversation(&db, hidden, AgentType::Codex).await;
    let excluded = seed_conversation(&db, allowed, AgentType::Pi).await;
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    let cfg = Arc::new(config());
    let list = call(state.clone(), cfg.clone(), Tool::ListProjects {})
        .await
        .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["project_id"], allowed);
    assert_eq!(
        call(state.clone(), cfg, Tool::GetResult { chat_id: old }).await,
        Err(DENIED)
    );
    let cfg = Arc::new(Config {
        read_history: true,
        ..config()
    });
    for id in [other, excluded] {
        assert_eq!(
            call(state.clone(), cfg.clone(), Tool::GetStatus { chat_id: id }).await,
            Err(DENIED)
        );
    }
    for action in [
        Tool::GetPermission { chat_id: old },
        Tool::SetPermission {
            chat_id: old,
            permission_mode: "full_access".into(),
            config_id: None,
        },
        Tool::RespondApproval {
            chat_id: old,
            approval_id: "a".into(),
            option_id: "allow".into(),
        },
    ] {
        assert_eq!(call(state.clone(), cfg.clone(), action).await, Err(DENIED));
    }
    let list = call(
        state.clone(),
        cfg.clone(),
        Tool::ListChats {
            project_id: allowed,
            offset: 0,
        },
    )
    .await
    .unwrap();
    assert_eq!(list["chats"].as_array().unwrap().len(), 1);
    assert_eq!(list["chats"][0]["writable"], false);
    assert_eq!(
        call(state.clone(), cfg.clone(), Tool::StopChat { chat_id: old }).await,
        Err(DENIED)
    );
    assert_eq!(
        call(
            state,
            cfg,
            Tool::SendMessage {
                chat_id: old,
                message: "hi".into()
            }
        )
        .await,
        Err(DENIED)
    );
}

#[tokio::test]
async fn live_turn_never_returns_a_previous_answer() {
    let dir = tempfile::tempdir().unwrap();
    let db = fresh_in_memory_db().await;
    let project = seed_folder(&db, "/allowed").await;
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    let manager = &state.connection_manager;
    let mut rx = manager
        .insert_test_connection_live(
            "mock",
            AgentType::Codex,
            Some("/allowed".into()),
            state.emitter.clone(),
        )
        .await;
    let id = prompt(&state, "mock", project, None, "test").await.unwrap();
    assert!(rx.try_recv().is_ok());
    let row = conversation::Entity::find_by_id(id)
        .one(&state.db.conn)
        .await
        .unwrap()
        .unwrap();
    metadata::upsert_value(&state.db.conn, &owner_key(id), &row.created_at.to_rfc3339())
        .await
        .unwrap();
    let cfg = Arc::new(config());
    let session = manager.get_state("mock").await.unwrap();
    session.write().await.last_assistant_text = Some("previous".into());
    let result = || call(state.clone(), cfg.clone(), Tool::GetResult { chat_id: id });
    let running = result().await.unwrap();
    assert_eq!(running["status"], "running");
    assert!(running["result"].is_null());
    assert_eq!(
        prompt(&state, "mock", project, Some(id), "duplicate").await,
        Err("Conversation busy")
    );
    {
        let mut s = session.write().await;
        s.turns_completed = 1;
        s.turn_in_flight = false;
        s.status = ConnectionStatus::Connected;
        s.last_assistant_text = Some("done".into());
    }
    assert_eq!(result().await.unwrap()["result"], "done");
    let app = test_router(state.clone()).await;
    let body = json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"send_message","arguments":{"chat_id":id,"message":"again","request_id":uuid::Uuid::new_v4().to_string()}}});
    let mut retry = body.clone();
    retry["id"] = json!(5);
    let (_, response) = request(&app, TOKEN, false, body).await;
    let (_, replay) = request(&app, TOKEN, false, retry.clone()).await;
    assert_eq!(replay["id"], 5);
    assert_eq!(replay["result"], response["result"]);
    retry["params"]["arguments"]["message"] = json!("different");
    let (_, conflict) = request(&app, TOKEN, false, retry).await;
    assert_eq!(conflict["result"]["isError"], true);
    assert!(conflict["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("different"));
    assert!(rx.try_recv().is_ok());
    assert!(rx.try_recv().is_err());
    assert_eq!(response["result"]["isError"], false, "{response}");
    let sent: Value =
        serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(sent["chat_id"], id);
    session.write().await.pending_permission =
        Some(crate::acp::session_state::PendingPermissionState {
            request_id: "permission".into(),
            tool_call_id: "tool".into(),
            tool_call: json!({}),
            options: vec![crate::acp::types::PermissionOptionInfo {
                option_id: "deny".into(),
                name: "Deny".into(),
                kind: "reject_once".into(),
                meta: None,
            }],
            created_at: chrono::Utc::now(),
            queued: 0,
        });
    assert_eq!(result().await.unwrap()["status"], "waiting_for_approval");
    let info = call(
        state.clone(),
        cfg.clone(),
        Tool::GetPermission { chat_id: id },
    )
    .await
    .unwrap();
    assert_eq!(info["pending_approval"]["approval_id"], "permission");
    let answer = |a: &str, o: &str| Tool::RespondApproval {
        chat_id: id,
        approval_id: a.into(),
        option_id: o.into(),
    };
    for bad in [answer("old", "deny"), answer("permission", "allow")] {
        assert!(call(state.clone(), cfg.clone(), bad).await.is_err());
    }
    assert!(rx.try_recv().is_err());
    let key = uuid::Uuid::new_v4();
    for _ in 0..2 {
        receipts::execute(
            state.clone(),
            cfg.clone(),
            answer("permission", "deny"),
            key,
        )
        .await
        .unwrap();
    }
    assert!(
        matches!(rx.try_recv().unwrap(),crate::acp::connection::ConnectionCommand::RespondPermission{request_id,option_id} if request_id=="permission" && option_id=="deny")
    );
    assert!(rx.try_recv().is_err());
    assert!(result().await.unwrap()["result"].is_null());
    assert_eq!(
        call(state.clone(), cfg.clone(), Tool::StopChat { chat_id: id })
            .await
            .unwrap()["cancel_requested"],
        true
    );
}

#[test]
fn invalid_configuration_fails_closed() {
    assert!(config().valid());
    assert!(!Config {
        projects: vec![],
        ..config()
    }
    .valid());
    assert!(!Config {
        agents: vec![AgentType::Gemini],
        ..config()
    }
    .valid());
    assert!(!Config {
        token_sha256: String::new(),
        ..config()
    }
    .valid());
}

#[tokio::test]
async fn shared_web_listener_applies_live_scope_and_token_changes() {
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(AppState::new_for_test(
        fresh_in_memory_db().await,
        dir.path().into(),
    ));
    let app = crate::web::router::build_router(
        state.clone(),
        "web-secret".into(),
        dir.path().into(),
        state.web_server_state.shutdown_signal(),
    );
    let send = |path: &str, host: &str, token: &str, data: Value| {
        let req = Request::post(path)
            .header("host", host)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .extension(ConnectInfo(
                "127.0.0.1:44321".parse::<SocketAddr>().unwrap(),
            ))
            .body(Body::from(data.to_string()))
            .unwrap();
        let app = app.clone();
        async move {
            let res = app.oneshot(req).await.unwrap();
            let status = res.status();
            let bytes = to_bytes(res.into_body(), 128 * 1024).await.unwrap();
            (
                status,
                serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null),
            )
        }
    };
    let ping = json!({"id":1,"jsonrpc":"2.0","method":"ping"});
    let public = "mcp.example.org";
    let local = "127.0.0.1:3080";
    let save = "/api/update_external_mcp";
    let mut input = json!({"config":config(),"resetToken":false});
    assert_eq!(send("/mcp", local, TOKEN, ping.clone()).await.0, 404);
    assert_eq!(send(save, local, TOKEN, input.clone()).await.0, 401);
    let (status, out) = send(save, local, "web-secret", input.clone()).await;
    assert_eq!(status, 200, "{out}");
    let token = out["token"].as_str().unwrap();
    // Even a loopback peer, local Host, no proxy headers and a valid MCP
    // credential cannot use the shared listener with public access off.
    assert_eq!(send("/mcp", local, token, ping.clone()).await.0, 403);
    assert_eq!(send("/mcp", public, token, ping.clone()).await.0, 403);
    assert_eq!(
        send("/api/get_external_mcp", local, token, json!({}))
            .await
            .0,
        401
    );
    let (_, read) = send("/api/get_external_mcp", local, "web-secret", json!({})).await;
    assert_eq!(read["hasToken"], true);
    assert!(read.get("token").is_none());
    assert!(read["config"].get("tokenSha256").is_none());
    input["config"]["publicOrigin"] = json!("https://mcp.example.org");
    assert_ne!(send(save, local, "web-secret", input.clone()).await.0, 200);
    metadata::upsert_value(
        &state.db.conn,
        crate::web::WEB_SERVICE_PUBLIC_SHARE_URL_KEY,
        "https://mcp.example.org",
    )
    .await
    .unwrap();
    assert_eq!(send(save, local, "web-secret", input.clone()).await.0, 200);
    assert_eq!(send("/mcp", public, token, ping.clone()).await.0, 200);
    assert_eq!(
        send("/mcp", public, "web-secret", ping.clone()).await.0,
        401
    );
    assert_eq!(send("/mcp", local, token, ping.clone()).await.0, 403);
    input["config"]["publicOrigin"] = Value::Null;
    assert_eq!(send(save, local, "web-secret", input.clone()).await.0, 200);
    assert_eq!(send("/mcp", public, token, ping.clone()).await.0, 403);
    assert_eq!(send("/mcp", local, token, ping.clone()).await.0, 403);
    input["config"]["publicOrigin"] = json!("https://mcp.example.org");
    assert_eq!(send(save, local, "web-secret", input.clone()).await.0, 200);
    assert_eq!(
        send("/mcp", "wrong.example.org", token, ping.clone())
            .await
            .0,
        403
    );
    input["resetToken"] = json!(true);
    let (_, new) = send(save, local, "web-secret", input.clone()).await;
    assert_eq!(send("/mcp", public, token, ping.clone()).await.0, 401);
    let new_token = new["token"].as_str().unwrap();
    assert_eq!(send("/mcp", public, new_token, ping.clone()).await.0, 200);
    metadata::upsert_value(
        &state.db.conn,
        crate::web::WEB_SERVICE_PUBLIC_SHARE_URL_KEY,
        "https://other.example.org",
    )
    .await
    .unwrap();
    assert_eq!(send("/mcp", public, new_token, ping.clone()).await.0, 403);
    input["config"]["enabled"] = json!(false);
    input["resetToken"] = json!(false);
    assert_eq!(send(save, local, "web-secret", input).await.0, 200);
    assert_eq!(send("/mcp", local, new_token, ping).await.0, 404);
}

#[test]
fn write_tools_require_stable_operation_ids_only_on_writes() {
    let catalog = tools();
    for (name, mut args) in [
        (
            "start_chat",
            json!({"project_id":1,"agent":"codex","message":"go"}),
        ),
        ("send_message", json!({"chat_id":2,"message":"go"})),
        (
            "set_permission",
            json!({"chat_id":2,"permission_mode":"full_access"}),
        ),
        (
            "respond_approval",
            json!({"chat_id":2,"approval_id":"p","option_id":"deny"}),
        ),
        ("stop_chat", json!({"chat_id":2})),
    ] {
        let spec = catalog["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == name)
            .unwrap();
        assert!(spec["inputSchema"]["required"]
            .as_array()
            .unwrap()
            .contains(&json!("request_id")));
        assert!(parse_tool(name, args.clone()).is_none());
        args["request_id"] = json!("invalid");
        assert!(parse_tool(name, args.clone()).is_none());
        let uuid = uuid::Uuid::new_v4();
        args["request_id"] = json!(uuid.to_string());
        assert_eq!(parse_tool(name, args).unwrap().1, Some(uuid));
    }
    assert!(parse_tool("list_projects", json!({})).unwrap().1.is_none());
}

#[tokio::test]
async fn simultaneous_writes_and_lost_responses_execute_once() {
    use receipts::run_once;
    let db = fresh_in_memory_db().await;
    let id = uuid::Uuid::new_v4();
    let (entered, wait) = tokio::sync::oneshot::channel();
    let (finish, done) = tokio::sync::oneshot::channel();
    let first = run_once(&db.conn, id, "one".into(), async {
        entered.send(()).unwrap();
        done.await.unwrap();
        Ok(json!({"chat_id":42}))
    });
    let second = async {
        wait.await.unwrap();
        let pending = run_once(&db.conn, id, "one".into(), async {
            panic!("duplicate dispatched")
        })
        .await
        .unwrap_err();
        assert!(pending.contains("pending"));
        finish.send(()).unwrap();
    };
    let (original, ()) = tokio::join!(first, second);
    assert_eq!(original.unwrap()["chat_id"], 42);
    assert_eq!(
        run_once(&db.conn, id, "one".into(), async {
            panic!("replay dispatched")
        })
        .await
        .unwrap()["chat_id"],
        42
    );
    assert!(run_once(&db.conn, id, "changed".into(), async {
        panic!("scope conflict dispatched")
    })
    .await
    .unwrap_err()
    .contains("different"));
    let new_id = uuid::Uuid::new_v4();
    assert_eq!(
        run_once(&db.conn, new_id, "one".into(), async { Ok(json!(43)) })
            .await
            .unwrap(),
        43
    );
    let abandoned = uuid::Uuid::new_v4();
    let (entered, wait) = tokio::sync::oneshot::channel();
    tokio::select! {
        _=run_once(&db.conn,abandoned,"one".into(),async{
            entered.send(()).unwrap();
            std::future::pending().await
        })=>panic!("unreachable"),
        _=wait=>{}
    }
    assert!(run_once(&db.conn, abandoned, "one".into(), async {
        panic!("ambiguous write repeated")
    })
    .await
    .unwrap_err()
    .contains("unknown"));
}

#[tokio::test]
async fn only_the_separate_loopback_socket_accepts_local_calls() {
    let dir = tempfile::tempdir().unwrap();
    let db = fresh_in_memory_db().await;
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    let web = crate::web::do_start_web_server_with_state(
        state.clone(),
        dir.path().into(),
        Some(0),
        Some("127.0.0.1".into()),
        Some("web-secret".into()),
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = |p| format!("http://127.0.0.1:{p}/mcp");
    let save = |cfg: Config| {
        client
            .post(format!(
                "http://127.0.0.1:{}/api/update_external_mcp",
                web.port
            ))
            .bearer_auth(&web.token)
            .json(&json!({"config":cfg,"resetToken":false}))
            .send()
    };
    let saved = save(config()).await.unwrap().json::<Value>().await.unwrap();
    let local = saved["localPort"].as_u64().unwrap() as u16;
    assert_ne!(local, web.port);
    let ping = |p: u16| {
        client
            .post(url(p))
            .bearer_auth(saved["token"].as_str().unwrap())
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"ping"}))
    };
    assert_eq!(ping(web.port).send().await.unwrap().status(), 403);
    assert_eq!(ping(local).send().await.unwrap().status(), 200);
    assert_eq!(
        ping(local)
            .header("x-forwarded-for", "192.0.2.1")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let disabled = save(Config::default())
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert!(disabled["localPort"].is_null());
    assert!(!ping(local)
        .send()
        .await
        .is_ok_and(|r| r.status().is_success()));
    let saved = save(config()).await.unwrap().json::<Value>().await.unwrap();
    assert_eq!(saved["localPort"], local);
    assert_eq!(ping(local).send().await.unwrap().status(), 200);
    crate::web::do_stop_web_server(&state.web_server_state).await;
    assert!(!ping(local)
        .send()
        .await
        .is_ok_and(|r| r.status().is_success()));
}

#[tokio::test]
async fn permission_changes_use_advertised_values_and_wait_for_confirmation() {
    use crate::acp::{connection::ConnectionCommand, types::*};
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new_for_test(fresh_in_memory_db().await, dir.path().into());
    let manager = &state.connection_manager;
    let mut rx = manager
        .insert_test_connection_live(
            "mock",
            AgentType::Codex,
            Some("/allowed".into()),
            state.emitter.clone(),
        )
        .await;
    let session = manager.get_state("mock").await.unwrap();
    let config = |id: &str, current: &str| SessionConfigOptionInfo {
        id: id.into(),
        name: id.into(),
        category: None,
        description: None,
        recommended_value: None,
        kind: SessionConfigKindInfo::Select(SessionConfigSelectInfo {
            current_value: current.into(),
            groups: vec![],
            options: vec![SessionConfigSelectOptionInfo {
                value: "agent-full-access".into(),
                name: "Full access".into(),
                description: None,
            }],
        }),
    };
    {
        let mut s = session.write().await;
        s.selectors_ready = true;
        let mut effort = config("reasoning_effort", "high");
        effort.category = Some("mode".into());
        s.config_options = Some(vec![config("model", "a"), effort, config("mode", "agent")]);
        assert_eq!(
            permissions::describe(&s)["controls"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    assert!(
        permissions::set(&state, "mock", None, "full_access", Some("model"))
            .await
            .is_err()
    );
    assert!(permissions::set(&state, "mock", None, "unknown", None)
        .await
        .is_err());
    assert!(rx.try_recv().is_err());
    let apply = async {
        assert!(
            matches!(rx.recv().await.unwrap(),ConnectionCommand::SetConfigOption{config_id,value_id} if config_id=="mode" && value_id=="agent-full-access")
        );
        session.write().await.config_options = Some(vec![config("mode", "agent-full-access")]);
    };
    let changed = permissions::set(&state, "mock", None, "full_access", None);
    tokio::pin!(changed);
    tokio::select! {
        biased;
        result=&mut changed=>panic!("returned before confirmation: {result:?}"),
        _=apply=>{}
    }
    changed.await.unwrap();
    permissions::set(&state, "mock", None, "full_access", None)
        .await
        .unwrap();
    assert!(rx.try_recv().is_err());
}

#[test]
fn only_current_plan_can_be_approved_or_abandoned() {
    use crate::acp::{
        plan_approval::{PendingPlanApprovalState, PlanApprovalDecision},
        SessionState,
    };
    let mut s = SessionState::new("test".into(), AgentType::Grok, None, "test".into(), None);
    s.pending_plan_approval = Some(PendingPlanApprovalState {
        approval_id: "current".into(),
        tool_call_id: "tool".into(),
        plan_markdown: "plan".into(),
        created_at: chrono::Utc::now(),
    });
    assert_eq!(
        permissions::describe(&s)["pending_approval"]["plan"],
        "plan"
    );
    assert!(permissions::approval(&s, "old", "approve").is_err());
    assert!(permissions::approval(&s, "current", "allow_always").is_err());
    for (option, expected) in [
        ("approve", PlanApprovalDecision::Approve),
        ("abandon", PlanApprovalDecision::Abandon),
    ] {
        assert!(
            matches!(permissions::approval(&s,"current",option),Ok(permissions::Approval::Plan(_,decision)) if decision==expected)
        );
    }
}
