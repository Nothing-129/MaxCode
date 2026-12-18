use super::*;
use crate::acp::AcpEvent;
use axum::{routing::post, Json, Router};
use serde_json::Value;

fn config(url: &str, client: &str) -> PredictionConfig {
    serde_json::from_value(
        json!({"clientId":client,"model":"reply","baseUrl":url,"prompt":"Next?"}),
    )
    .unwrap()
}

async fn turn(
    state: &Arc<RwLock<SessionState>>,
    config: Option<PredictionConfig>,
    text: &str,
    reason: &str,
) {
    let agent = {
        let mut s = state.write().await;
        admit(
            &mut s,
            config,
            &[
                PromptInputBlock::Text { text: text.into() },
                PromptInputBlock::Resource {
                    uri: "secret".into(),
                    mime_type: None,
                    text: Some("secret".into()),
                    blob: None,
                },
            ],
        );
        s.turn_in_flight = true;
        s.agent_type
    };
    let emitter = EventEmitter::Noop;
    emit_with_state(
        state,
        &emitter,
        AcpEvent::StatusChanged {
            status: ConnectionStatus::Prompting,
        },
    )
    .await;
    for (text, parent_tool_use_id) in [("secret", Some("child".into())), ("answer", None)] {
        emit_with_state(
            state,
            &emitter,
            AcpEvent::ContentDelta {
                text: text.into(),
                parent_tool_use_id,
            },
        )
        .await;
    }
    emit_with_state(
        state,
        &emitter,
        AcpEvent::TurnComplete {
            session_id: "s".into(),
            stop_reason: reason.into(),
            origin: TurnCompletionOrigin::Prompt,
            agent_type: agent.to_string(),
        },
    )
    .await;
}

fn session(agent: AgentType, owner: &str) -> Arc<RwLock<SessionState>> {
    let mut s = SessionState::new("conn".into(), agent, None, owner.into(), None);
    s.external_id = Some("s".into());
    s.conversation_id = Some(42);
    Arc::new(RwLock::new(s))
}

#[tokio::test]
async fn six_live_adapters_offer_ranked_drafts_and_meter_one_sample_per_reply() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/chat/completions", listener.local_addr().unwrap());
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let app = Router::new().route("/chat/completions",post(move |Json(body):Json<Value>|async move {
        tx.send(body).unwrap();
        Json(json!({"model":"actual","choices":[{"message":{"content":json!({"suggestions":["next","check the result"]}).to_string()}}],"usage":{"prompt_tokens":10,"completion_tokens":1}}))
    }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    for agent in [
        AgentType::ClaudeCode,
        AgentType::Grok,
        AgentType::Pi,
        AgentType::DeepSeek,
        AgentType::Antigravity,
        AgentType::Zcode,
    ] {
        let state = session(agent, "web");
        for (n, client) in ["a", "a", "a", "a", "b"].into_iter().enumerate() {
            let seq = state.read().await.event_seq;
            turn(
                &state,
                Some(config(&url, client)),
                &format!("question-{n}"),
                "end_turn",
            )
            .await;
            let job = state.write().await.reply_history.job.take().unwrap();
            tokio::time::timeout(Duration::from_secs(10), job)
                .await
                .unwrap()
                .unwrap();
            let body = rx.try_recv().unwrap();
            assert!(!body.to_string().contains("secret"));
            let pairs = if client == "b" { 1 } else { (n + 1).min(3) };
            assert_eq!(body["messages"].as_array().unwrap().len(), 1 + 2 * pairs);
            assert_eq!(
                body["messages"][1]["content"],
                format!("question-{}", n + 1 - pairs)
            );
            assert_eq!(body["messages"][2 * pairs]["content"], "answer");
            let s = state.read().await;
            assert_eq!(s.prompt_suggestion.as_deref(), Some("next"));
            assert_eq!(
                s.to_snapshot().prompt_suggestions,
                ["next", "check the result"]
            );
            assert_eq!(s.prediction_client.as_deref(), Some(client));
            assert_eq!(s.recent_events_after(seq).unwrap().iter().filter(|e|matches!(&e.payload,AcpEvent::PredictionUsage { conversation_id:42,model,input_tokens:Some(10), .. } if model == "actual")).count(),1);
        }
        turn(&state, None, "disabled", "end_turn").await;
        assert!(state.read().await.reply_history.pairs.is_empty());
    }
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn live_sampler_skips_codex_legacy_unattended_and_incomplete_turns() {
    for (agent, owner, reason) in [
        (AgentType::Codex, "web", "end_turn"),
        (AgentType::Gemini, "web", "end_turn"),
        (AgentType::Pi, "automation", "end_turn"),
        (AgentType::Grok, "chat_channel:1", "end_turn"),
        (AgentType::DeepSeek, "web", "cancelled"),
        (AgentType::Zcode, "web", "error"),
    ] {
        let state = session(agent, owner);
        turn(
            &state,
            Some(config("http://127.0.0.1:1", "a")),
            "test",
            reason,
        )
        .await;
        let s = state.read().await;
        assert!(s.reply_history.job.is_none());
        assert_eq!(s.prediction_config.is_some(), agent == AgentType::Codex);
    }
}
