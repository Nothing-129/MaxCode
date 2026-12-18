#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deepseek_chat_resume_cwd_mismatch_never_creates_a_sibling() {
    let error = serde_json::json!({
        "code": -32602,
        "message": "Invalid params: cwd mismatch: session s-old was created in /chat, request asked for /app/backend"
    });
    let (ended, events, requests) = reopen_as(
        AgentType::DeepSeek,
        HandshakeScript {
            resume_error: Some(error.clone()),
            load_error: Some(error),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(requests, ["initialize", "session/resume", "session/load"]);
    ended.unwrap();
    assert!(events.iter().any(|event| matches!(event,
        AcpEvent::SessionLoadFailed { session_id, code, message }
        if session_id == "s-old" && code == "session_unavailable" && message.contains("cwd mismatch")
    )), "{events:#?}");
    assert!(!events
        .iter()
        .any(|event| matches!(event, AcpEvent::SessionStarted { .. })));
}
