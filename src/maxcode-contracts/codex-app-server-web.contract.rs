//! Use the same HTTP and WebSocket endpoints as the desktop and browser UI.
//! The test runs in an isolated child so HOME and CODEX_PATH cannot leak
//! into other tests, and the settings loader sees only the fixture.
use axum_test::{TestServer, TestWebSocket};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, sync::Arc, time::Duration};
use tokio::time::timeout;

const TOKEN: &str = "codex-test-token";

async fn post(server: &TestServer, method: &str, params: Value) -> Value {
    let response = server
        .post(&format!("/api/{method}"))
        .add_header("authorization", format!("Bearer {TOKEN}"))
        .json(&params)
        .await;
    assert_eq!(response.status_code(), 200, "{method}: {}", response.text());
    response.json()
}

async fn frame(ws: &mut TestWebSocket) -> Value {
    let text = timeout(Duration::from_secs(8), ws.receive_text())
        .await
        .expect("waiting for Codex event");
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn native_codex_serves_the_existing_http_and_websocket_clients() {
    use crate::{
        app_state::AppState,
        db::test_helpers::fresh_in_memory_db,
        web::{router::build_router, shutdown::ShutdownSignal},
    };
    const CHILD: &str = "MAXCODE_CODEX_WEB_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        let bin = cwd.join("codex fixture");
        fs::write(&bin, include_bytes!("fixtures/codex-app-server.cjs")).unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
        let result = tokio::process::Command::new(std::env::current_exe().unwrap())
            .arg("native_codex_serves_the_existing_http_and_websocket_clients")
            .arg("--nocapture")
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env("HOME", &cwd)
            .env("MAXCODE_HOME", &cwd)
            .env("MAXCODE_HOME", &cwd)
            .env("CODEX_HOME", &cwd)
            .env("CODEX_PATH", &bin)
            .env(CHILD, "1")
            .current_dir(&cwd)
            .kill_on_drop(true)
            .output();
        let result = timeout(Duration::from_secs(45), result)
            .await
            .unwrap()
            .unwrap();
        assert!(
            result.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let log = fs::read_to_string(cwd.join("wire.jsonl")).unwrap();
        assert!(log.contains(r#""method":"turn/start""#));
        assert!(log.contains(r#""model":"two""#));
        assert_eq!(log.matches(r#""method":"turn/start""#).count(), 3);
        assert_eq!(log.matches(r#""method":"turn/steer""#).count(), 1);
        assert_eq!(log.matches(r#""method":"thread/turns/list""#).count(), 1);
        assert!(log.contains(r#""prediction":{"#));
        assert!(log.contains("Custom prompt"));
        assert!(!log.contains("fixture-key"));
        assert_eq!(log.matches(r#""method":"thread/resume""#).count(), 2);
        assert!(!log.contains(r#""method":"session/"#));
        return;
    }

    let cwd = std::env::current_dir().unwrap();
    let url = super::prediction_endpoint(cwd.clone()).await;
    let db = fresh_in_memory_db().await;
    let state = Arc::new(AppState::new_for_test(db, cwd.clone()));
    let _dispatcher = tokio::spawn(crate::acp::lifecycle_subscriber_task(
        state.db.conn.clone(),
        state.connection_manager.clone_ref(),
        state.acp_event_bus.clone(),
        None,
    ));
    let router = build_router(
        state,
        TOKEN.into(),
        cwd.clone(),
        Arc::new(ShutdownSignal::new()),
    );
    let server = TestServer::builder()
        .http_transport()
        .build(router)
        .unwrap();
    let mut defaults = json!({"enabled":false,"codex_enabled":true,"pi_enabled":true,
        "claude_code_enabled":true,"deepseek_enabled":true,"zcode_enabled":true});
    assert_eq!(
        post(&server, "get_feedback_settings", json!({})).await,
        defaults
    );
    for enabled in [false, true] {
        let saved = post(
            &server,
            "set_feedback_settings",
            json!({
                "settings":{"codex_enabled":enabled}
            }),
        )
        .await;
        defaults["codex_enabled"] = json!(enabled);
        assert_eq!(saved, defaults);
    }
    let folder = post(&server, "open_folder", json!({"path":cwd})).await;
    assert!(folder["id"].is_number());
    let id = post(
        &server,
        "acp_connect",
        json!({"agentType":"codex","workingDir":cwd}),
    )
    .await;
    assert!(id.is_string());
    let connection = json!({"connectionId":id});
    timeout(Duration::from_secs(12), async {
        loop {
            let snapshot = post(&server, "acp_get_session_snapshot", connection.clone()).await;
            if snapshot["selectors_ready"] == true {
                assert_eq!(snapshot["external_id"], "parent");
                assert_eq!(snapshot["native_steering_available"], true);
                break;
            }
            assert!(!snapshot.is_null(), "disconnected during startup");
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
    let mut ws = server
        .get_websocket("/ws/events")
        .add_header(
            "sec-websocket-protocol",
            format!(
                "codeg-events, codeg-token.{}",
                URL_SAFE_NO_PAD.encode(TOKEN)
            ),
        )
        .await
        .into_websocket()
        .await;
    assert_eq!(frame(&mut ws).await["channel"], "__ready__");
    ws.send_json(
        &json!({"action":"attach","subscription_id":"chat","connection_id":id,"since_seq":null}),
    )
    .await;
    let snapshot = frame(&mut ws).await;
    assert_eq!(snapshot["type"], "snapshot");
    let mut seq = snapshot["event_seq"].as_u64().unwrap();
    post(
        &server,
        "acp_set_config_option",
        json!({"connectionId":id,"configId":"model","valueId":"two"}),
    )
    .await;
    assert_eq!(
        post(&server, "get_prediction_model", json!({})).await,
        Value::Null
    );
    let saved = post(&server, "update_prediction_model", json!({"enabled":true,"config":{"model":"reply-only","baseUrl":url,"apiKey":"fixture-key","headers":{"X-Client":"test"},"params":{"temperature":0.1},"prompt":"Custom prompt"}})).await;
    assert_eq!(
        saved,
        post(&server, "get_prediction_model", json!({})).await
    );
    assert_eq!(saved["apiKeyConfigured"], true);
    assert!(!saved.to_string().contains("fixture-key"));
    assert_eq!(saved["headers"]["X-Client"], "");
    post(
        &server,
        "acp_prompt",
        json!({"connectionId":id,"folderId":folder["id"],"blocks":[{"type":"text","text":"web prompt"}]}),
    )
    .await;
    let mut text = String::new();
    let mut completed = false;
    loop {
        let event = frame(&mut ws).await;
        if event["type"] != "event" || event["subscription_id"] != "chat" {
            continue;
        }
        let envelope = &event["envelope"];
        assert_eq!(envelope["connection_id"], id);
        seq += 1;
        assert_eq!(envelope["seq"], seq);
        match envelope["type"].as_str() {
            Some("content_delta") => text.push_str(envelope["text"].as_str().unwrap()),
            Some("turn_complete") => {
                assert_eq!(envelope["stop_reason"], "end_turn");
                completed = true;
            }
            Some("prompt_suggestion") => {
                assert!(completed);
                assert_eq!(envelope["text"], "next");
                break;
            }
            Some("error") => panic!("Codex error: {envelope}"),
            _ => {}
        }
    }
    assert_eq!(text, "你好! done");
    let snapshot = post(&server, "acp_get_session_snapshot", connection.clone()).await;
    assert_eq!(snapshot["external_id"], "parent");
    assert_eq!(snapshot["prompt_suggestion"], "next");
    assert_eq!(snapshot["prediction_client"], saved["revision"]);
    assert!(!snapshot.to_string().contains("fixture-key"));
    assert_eq!(snapshot["folder_id"], folder["id"]);
    assert!(snapshot["conversation_id"].is_number());
    let usage = timeout(Duration::from_secs(3), async {
        loop {
            let rows = post(
                &server,
                "prediction_usage",
                json!({"conversationId":snapshot["conversation_id"]}),
            )
            .await;
            if rows != json!([]) {
                break rows;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("prediction usage persisted");
    assert_eq!(
        usage,
        json!([{"model":"actual-reply","requests":1,"measured":1,"input_tokens":1000,"cached_input_tokens":800,"output_tokens":12}])
    );
    // Cold resume must replay the cached offer, not sample again. The wire
    // assertions above still require exactly one thread/turns/list request.
    let conversation_id = &snapshot["conversation_id"];
    post(&server, "acp_disconnect", connection).await;
    let id = post(&server, "acp_connect", json!({
        "agentType":"codex", "workingDir":cwd, "sessionId":"parent", "conversationId":conversation_id
    })).await;
    let connection = json!({"connectionId":id});
    ws.send_json(
        &json!({"action":"attach","subscription_id":"resumed","connection_id":id,"since_seq":null}),
    )
    .await;
    loop {
        let event = frame(&mut ws).await;
        if event["subscription_id"] == "resumed" && event["type"] == "snapshot" {
            assert_eq!(
                event["snapshot"]["prompt_suggestions"],
                snapshot["prompt_suggestions"]
            );
            assert_eq!(event["snapshot"]["prediction_client"], saved["revision"]);
            break;
        }
    }
    // An exhausted quota ends the turn, not the connection. The sidebar
    // must receive the new status independently of the open chat's error.
    post(
        &server,
        "acp_prompt",
        json!({"connectionId":id,"folderId":folder["id"],"conversationId":conversation_id,"blocks":[{"type":"text","text":"usage-limit"}]}),
    )
    .await;
    let mut quota_error_seen = false;
    let mut sidebar_updated = false;
    while !quota_error_seen || !sidebar_updated {
        let event = frame(&mut ws).await;
        let envelope = &event["envelope"];
        if envelope["type"] == "error" {
            assert_eq!(envelope["message"], "You’ve hit your usage limit.");
            quota_error_seen = true;
        }
        let summary = &event["payload"]["summary"];
        if event["channel"] == "conversation://changed"
            && summary["id"] == *conversation_id
            && summary["status"] == "cancelled"
        {
            sidebar_updated = true;
        }
    }
    let detail = post(
        &server,
        "get_folder_conversation",
        json!({"conversationId":conversation_id}),
    )
    .await;
    assert_eq!(detail["summary"]["status"], "cancelled");

    // Native steering works on a running turn with the optional MCP tool off.
    post(
        &server,
        "acp_prompt",
        json!({"connectionId":id,"folderId":folder["id"],"blocks":[{"type":"text","text":"hold"}]}),
    )
    .await;
    loop {
        let event = frame(&mut ws).await;
        if event["envelope"]["type"] == "content_delta" && event["envelope"]["text"] == "waiting" {
            break;
        }
    }
    let note = post(
        &server,
        "submit_session_feedback",
        json!({
            "connectionId": id, "text":"use the new instructions"
        }),
    )
    .await;
    assert_eq!(note["status"], "delivered");
    let snapshot = post(&server, "acp_get_session_snapshot", connection.clone()).await;
    assert!(snapshot["prompt_suggestion"].is_null());
    assert_eq!(snapshot["feedback"][0]["id"], note["id"]);
    assert_eq!(snapshot["external_id"], "parent");
    post(&server, "acp_cancel", connection.clone()).await;
    post(&server, "acp_disconnect", connection).await;

    // Both desktop clients wait for SessionStarted inside acp_connect.
    // Neither should wait on a catalog which never replies, or open a second writer.
    let resume = json!({"agentType":"codex","workingDir":cwd,"sessionId":"slow-catalog"});
    timeout(Duration::from_secs(5), async {
        let (a, b) = tokio::join!(
            post(&server, "acp_connect", resume.clone()),
            post(&server, "acp_connect", resume.clone())
        );
        assert!(a.is_string());
        assert_eq!(a, b);
        let connection = json!({"connectionId":a});
        loop {
            let snapshot = post(&server, "acp_get_session_snapshot", connection.clone()).await;
            assert_eq!(snapshot["external_id"], "slow-catalog");
            if snapshot["selectors_ready"] == true {
                assert_eq!(snapshot["status"], "connected");
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        post(&server, "acp_disconnect", connection).await;
    })
    .await
    .expect("slow catalog blocked concurrent resume");
}
