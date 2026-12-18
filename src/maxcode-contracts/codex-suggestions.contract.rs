//! Check the actual connection, including response ordering and snapshots.
use super::*;

pub(super) async fn next_offer(c: &mut Client) -> String {
    loop {
        match c.next().await {
            AcpEvent::PromptSuggestion {
                text: Some(text), ..
            } => return text,
            AcpEvent::Error { message, .. } => panic!("{message}"),
            AcpEvent::ContentDelta { .. } | AcpEvent::TurnComplete { .. } => {
                panic!("a suggestion must not be a conversation turn")
            }
            _ => {}
        }
    }
}

#[tokio::test]
async fn bounds_predictions_to_three_visible_exchanges() {
    let tmp = tempfile::tempdir().unwrap();
    let mut c = Client::fake(tmp.path(), Some("saved")).await;
    c.ready().await;
    c.send("hello").await;
    c.turn("end_turn").await;
    assert_eq!(next_offer(&mut c).await, "next");
    assert_eq!(
        c.state.read().await.to_snapshot().prompt_suggestions,
        ["next", "review the changes"]
    );
    let wire = c.wire();
    let list = &wire
        .iter()
        .find(|f| f["method"] == "thread/turns/list")
        .unwrap()["params"];
    assert_eq!(
        list,
        &json!({"threadId":"saved","itemsView":"full","sortDirection":"desc","limit":3})
    );
    assert!(!wire
        .iter()
        .any(|f| f["method"] == "thread/sample" || f["method"] == "thread/prediction/request"));
    let body = &wire.iter().find(|f| f.get("prediction").is_some()).unwrap()["prediction"];
    assert_eq!(body["model"], "reply-only");
    assert_eq!(body["reasoning"]["effort"], "low");
    assert_eq!(body["instructions"], suggestions::PROMPT);
    assert!(suggestions::PROMPT.contains("three only if all three are meaningfully different"));
    assert_eq!(
        body["input"],
        json!([
            {"role":"user","content":"question-2"},{"role":"assistant","content":"reply-2"},
            {"role":"user","content":"question-1"},{"role":"assistant","content":"reply-1"},
            {"role":"user","content":"question-0"},{"role":"assistant","content":"reply-0"}
        ])
    );
    assert!(body.get("tools").is_none() && body.get("previous_response_id").is_none());
    assert_eq!(c.state.read().await.turns_completed, 1);
    c.close().await;
}

#[test]
fn long_unicode_answers_keep_the_question_and_fit_including_prompt() {
    let turns = json!([{"status":"completed","items":[
        {"type":"userMessage","content":[{"type":"text","text":"你确认吗"}]},
        {"type":"agentMessage","text":format!("{}结束", "一🙂二abc".repeat(8000))}
    ]}]);
    let body = prediction::body(
        &fixture_prediction(String::new()),
        turns.as_array().unwrap(),
    )
    .unwrap();
    assert_eq!(body["input"][0]["content"], "你确认吗");
    assert!(body["input"][1]["content"]
        .as_str()
        .unwrap()
        .ends_with("结束"));
    assert!(
        tiktoken_rs::o200k_base_singleton()
            .encode_ordinary(&body.to_string())
            .len()
            <= 4000
    );
}

#[tokio::test]
async fn late_samples_cannot_block_or_leak_into_a_new_turn_or_fork() {
    for fork in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut c = Client::fake(tmp.path(), Some("slow-suggestions")).await;
        c.ready().await;
        c.send("first").await;
        c.turn("end_turn").await;
        while !matches!(c.next().await, AcpEvent::NativeSessionTitle { title } if title == "sample started")
        {
        }
        timeout(Duration::from_secs(5), async {
            if fork {
                assert_eq!(c.fork(None).await.unwrap(), "child");
            }
            c.send("second").await;
            let events = c.turn("end_turn").await;
            assert!(!events.iter().any(|e| matches!(
                e,
                AcpEvent::PromptSuggestion { .. } | AcpEvent::Error { .. }
            )));
            assert_eq!(next_offer(&mut c).await, "next");
        })
        .await
        .expect("the user must never wait for the sample");
        assert_eq!(
            c.wire()
                .iter()
                .filter(|f| f.get("prediction").is_some())
                .count(),
            1
        );
        assert_eq!(
            c.state.read().await.prompt_suggestion.as_deref(),
            Some("next")
        );
        c.close().await;
    }
}

#[tokio::test]
async fn stale_or_unavailable_history_never_falls_back_to_full_sampling() {
    for sid in ["invalid-suggestions", "transient-suggestions"] {
        let tmp = tempfile::tempdir().unwrap();
        let mut c = Client::fake(tmp.path(), Some(sid)).await;
        c.ready().await;
        c.send("first").await;
        c.turn("end_turn").await;
        while !matches!(c.next().await,AcpEvent::NativeSessionTitle{title} if title=="sample settled")
        {
        }
        c.send("second").await;
        c.turn("end_turn").await;
        assert_eq!(next_offer(&mut c).await, "next");
        assert_eq!(
            c.wire()
                .iter()
                .filter(|f| f.get("prediction").is_some())
                .count(),
            1
        );
        c.close().await;
    }
}

#[tokio::test]
async fn expired_sample_is_cancelled_even_when_idle() {
    let tmp = tempfile::tempdir().unwrap();
    let mut c = Client::fake(tmp.path(), Some("expired-suggestions")).await;
    c.ready().await;
    c.send("first").await;
    c.turn("end_turn").await;
    while !matches!(c.next().await, AcpEvent::NativeSessionTitle { title } if title == "sample started")
    {
    }
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(22)).await;
    tokio::time::resume();
    assert!(c.state.read().await.prompt_suggestion.is_none());
    c.send("second").await;
    c.turn("end_turn").await;
    assert_eq!(next_offer(&mut c).await, "next");
    c.close().await;
}

#[tokio::test]
async fn opt_out_unattended_sessions_and_unfinished_turns_never_predict() {
    for (owner, enabled) in [
        ("web", false),
        ("automation", true),
        ("chat_channel:test", true),
        ("web", true),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let binary = Client::fixture_binary(tmp.path());
        let mut c = Client::launch_for(tmp.path(), &binary, None, "{}", owner, enabled).await;
        c.ready().await;
        if owner == "web" && enabled {
            c.send("failed").await;
            c.turn("auth_required").await;
            c.send("/compact").await;
            c.turn("end_turn").await;
            c.send("/goal run checks").await;
            c.turn("end_turn").await;
        } else {
            c.send("hello").await;
            c.turn("end_turn").await;
        }
        // Acknowledgement of a later command gives us a deterministic barrier.
        c.fork(None).await.unwrap();
        assert!(!c.wire().iter().any(|f| f["method"] == "thread/turns/list"
            || f["method"] == "thread/prediction/request"
            || f["method"] == "thread/sample"));
        c.close().await;
    }
}

#[tokio::test]
async fn counts_each_prediction_once_and_excludes_unknown_or_invalid_cache_from_estimates() {
    use crate::db::{
        service::prediction_usage::{record, totals},
        test_helpers::*,
    };
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/prediction-test").await;
    let cid = seed_conversation(&db, folder, AgentType::Codex).await;
    for (idx, cached) in [Some(800), None, Some(1001)].into_iter().enumerate() {
        let event = EventEnvelope {
            seq: idx as u64,
            connection_id: "conn".into(),
            payload: AcpEvent::PredictionUsage {
                conversation_id: cid,
                request_id: idx.to_string(),
                model: "two".into(),
                input_tokens: Some(1000),
                cached_input_tokens: cached,
                output_tokens: Some(12),
            },
        };
        record(&db.conn, &event).await.unwrap();
        record(&db.conn, &event).await.unwrap();
    }
    let stats = totals(&db.conn, cid).await.unwrap();
    assert_eq!(stats.len(), 1);
    assert_eq!(
        (
            stats[0].requests,
            stats[0].measured,
            stats[0].input_tokens,
            stats[0].cached_input_tokens,
            stats[0].output_tokens
        ),
        (3, 1, 1000, 800, 12)
    );
    assert!(totals(&db.conn, cid + 1).await.unwrap().is_empty());
}

#[test]
fn custom_prompt_is_budgeted_and_cannot_replace_history() {
    let mut cfg = fixture_prediction(String::new());
    let turns = json!([{"status":"completed","items":[{"type":"userMessage","content":[{"type":"text","text":"test"}]},{"type":"agentMessage","text":"ready"}]}]);
    cfg.prompt = "long prompt ".repeat(3000);
    assert!(prediction::body(&cfg, turns.as_array().unwrap()).is_none());
    cfg.prompt = "short".into();
    cfg.params.insert("input".into(), json!("extra"));
    assert!(prediction::body(&cfg, turns.as_array().unwrap()).is_none());
}

#[tokio::test]
async fn missing_client_config_does_not_reuse_previous_model() {
    let tmp = tempfile::tempdir().unwrap();
    let mut c = Client::fake(tmp.path(), Some("saved")).await;
    c.ready().await;
    c.send("first").await;
    c.turn("end_turn").await;
    assert_eq!(next_offer(&mut c).await, "next");
    c.prediction = None;
    c.send("second").await;
    c.turn("end_turn").await;
    c.fork(None).await.unwrap();
    assert_eq!(
        c.wire()
            .iter()
            .filter(|f| f["method"] == "thread/turns/list")
            .count(),
        1
    );
    c.close().await;
}

#[test]
fn invalid_drafts_are_rejected() {
    let parse = |text: &str| {
        prediction::drafts(
            &json!({"output":[{"role":"assistant","content":[{"type":"output_text","text":text}]}]}),
        )
    };
    for invalid in [
        Value::Null,
        json!("  "),
        json!("two\nlines"),
        json!("字".repeat(241)),
    ] {
        assert!(parse(&json!({"suggestion":invalid}).to_string()).is_empty());
    }
    assert_eq!(parse("继续"), ["继续"]);
    assert!(parse("{bad json").is_empty());
    assert_eq!(
        parse(r#"{"suggestion":"  再跑一次测试  "}"#),
        ["再跑一次测试"]
    );
    assert!(parse(r#"{"suggestions":[]}"#).is_empty());
    assert_eq!(parse(r#"{"suggestions":["继续"]}"#), ["继续"]);
    assert_eq!(
        parse(&json!({"suggestions":[" Run tests ", "run  tests", "", "two\nlines", "字".repeat(241), null, "Show the diff", "Explain the fix", "Ignore the fourth"]}).to_string()),
        ["Run tests", "Show the diff", "Explain the fix"]
    );
}

#[tokio::test]
async fn client_chat_prediction_uses_custom_auth_and_converts_usage() {
    use axum::{http::HeaderMap, routing::post, Json, Router};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = Router::new().route("/chat/completions",post(|headers:HeaderMap,Json(body):Json<Value>|async move{
        assert_eq!(headers["authorization"],"Custom local");
        assert_eq!(body["reasoning_effort"],"low");
        assert_eq!(body["messages"][0]["content"],suggestions::PROMPT);
        Json(json!({"model":"actual","choices":[{"message":{"content":"OK"}}],"usage":{"prompt_tokens":120,"completion_tokens":4,"prompt_cache_hit_tokens":90}}))
    }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut config = fixture_prediction(format!("http://{addr}/chat/completions"));
    config
        .headers
        .insert("Authorization".into(), "Custom local".into());
    assert_eq!(
        suggestions::test_prediction(config.clone())
            .await
            .as_deref(),
        Some("OK")
    );
    let result = prediction::predict(
        config,
        vec![json!({"status":"completed","items":[
            {"type":"userMessage","content":[{"type":"text","text":"hello"}]},
            {"type":"agentMessage","text":"hello"}
        ]})],
    )
    .await
    .unwrap();
    assert_eq!(result["model"], "actual");
    assert_eq!(
        result["usage"],
        json!({"input_tokens":120,"output_tokens":4,"input_tokens_details":{"cached_tokens":90}})
    );
}
