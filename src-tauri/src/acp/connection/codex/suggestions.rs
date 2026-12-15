//! Generate a draft only. Sampling is tied to a completed turn and never
//! starts a turn, writes to the conversation, or executes a tool.
use super::*;
use crate::acp::types::PredictionConfig;
use tokio::time::Instant;

// @agentclientprotocol/codex-acp 2.13.1-preview.13, PromptSuggestionGenerator.ts.
// Copyright 2025 JetBrains s.r.o. Licensed under Apache-2.0.
// https://www.apache.org/licenses/LICENSE-2.0
#[cfg(all(test, unix))]
pub(super) const PROMPT: &str = include_str!("suggestion-prompt.txt");

struct Pending {
    request_id: String,
    turn_id: String,
    deadline: Instant,
    model: String,
    conversation_id: Option<i32>,
    client_id: String,
    config: Option<PredictionConfig>,
    job: Option<futures::future::BoxFuture<'static, Option<Value>>>,
}

pub(super) struct Suggestions {
    enabled: bool,
    pending: Option<Pending>,
}

impl Suggestions {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            pending: None,
        }
    }
    pub fn pending(&self) -> bool {
        self.pending.is_some()
    }
    pub fn expired(&self) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|p| p.deadline <= Instant::now())
    }
    pub async fn result(&mut self) -> Option<Value> {
        match self.pending.as_mut().and_then(|p| p.job.as_mut()) {
            Some(job) => job.await,
            _ => std::future::pending().await,
        }
    }
}

impl Driver {
    pub(super) async fn request_suggestion(&mut self, turn_id: &str) -> Result<(), AcpError> {
        if !self.suggestions.enabled
            || self.open_goal.is_some()
            || self.active.is_some()
            || self.suggestions.pending()
        {
            return Ok(());
        }
        let (conversation_id, config) = {
            let mut state = self.session.state.write().await;
            if state.turn_in_flight {
                return Ok(());
            }
            let Some(config) = state.prediction_config.take() else {
                return Ok(());
            };
            (state.conversation_id, config)
        };
        let request_id = self
            .rpc
            .background(
                "thread/turns/list",
                json!({"threadId":self.sid,"limit":3,"sortDirection":"desc","itemsView":"full"}),
            )
            .await?;
        self.suggestions.pending = Some(Pending {
            request_id,
            turn_id: turn_id.into(),
            model: config.model.clone(),
            client_id: config.client_id.clone(),
            config: Some(config),
            conversation_id,
            deadline: Instant::now() + Duration::from_secs(20),
            job: None,
        });
        Ok(())
    }

    pub(super) fn cancel_suggestion(&mut self) {
        // Dropping the in-flight HTTP future also cancels the response stream.
        self.suggestions.pending = None;
    }

    pub(super) fn suggestion_response(&mut self, mut frame: Value) {
        let Some(p) = self.suggestions.pending.as_mut() else {
            return;
        };
        if frame["id"] != p.request_id || p.job.is_some() {
            return;
        }
        let mut data = frame
            .get_mut("result")
            .and_then(|v| v.get_mut("data"))
            .map(Value::take)
            .unwrap_or_default();
        if !frame["error"].is_null() || p.deadline <= Instant::now() || data[0]["id"] != p.turn_id {
            self.cancel_suggestion();
            return;
        }
        let Some(config) = p.config.take() else {
            return;
        };
        let Some(turns) = data.as_array_mut() else {
            self.cancel_suggestion();
            return;
        };
        turns.truncate(3);
        p.job = Some(Box::pin(prediction::predict(config, std::mem::take(turns))));
    }

    pub(super) async fn finish_prediction(&mut self, result: Option<Value>) {
        let (Some(p), Some(result)) = (self.suggestions.pending.take(), result) else {
            return;
        };
        if p.deadline <= Instant::now() {
            return;
        }
        if let Some(conversation_id) = p.conversation_id {
            let usage = &result["usage"];
            self.session
                .emit(AcpEvent::PredictionUsage {
                    conversation_id,
                    request_id: p.request_id,
                    model: result["model"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&p.model)
                        .to_owned(),
                    input_tokens: usage["input_tokens"].as_i64().filter(|n| *n >= 0),
                    cached_input_tokens: usage["input_tokens_details"]["cached_tokens"]
                        .as_i64()
                        .filter(|n| *n >= 0),
                    output_tokens: usage["output_tokens"].as_i64().filter(|n| *n >= 0),
                })
                .await;
        }
        let Some(text) = draft(&result) else { return };
        if self.active.is_some() || self.open_goal.is_some() || p.deadline <= Instant::now() {
            return;
        }
        // A prompt can already be admitted by the manager before begin() runs.
        emit_with_state_gated(
            &self.session.state,
            &self.session.emitter,
            AcpEvent::PromptSuggestion {
                text: Some(text),
                prediction_client: Some(p.client_id),
            },
            |s| !s.turn_in_flight && s.external_id.as_deref() == Some(&self.sid),
        )
        .await;
    }
}

pub(super) fn draft(result: &Value) -> Option<String> {
    let text = result["output"]
        .as_array()?
        .iter()
        .filter(|m| m["role"] == "assistant")
        .filter_map(|m| m["content"].as_array())
        .flatten()
        .filter(|c| c["type"] == "output_text")
        .filter_map(|c| c["text"].as_str())
        .collect::<String>();
    let text = text.trim();
    let parsed = serde_json::from_str::<Value>(text);
    let draft = match &parsed {
        Ok(value) => value["suggestion"].as_str()?.trim(),
        Err(_) if !text.starts_with(['{', '[', '`', '"']) => text,
        _ => return None,
    };
    if draft.is_empty()
        || draft.eq_ignore_ascii_case("NONE")
        || draft.chars().any(char::is_control)
        || draft.chars().count() > 240
    {
        return None;
    }
    Some(draft.to_owned())
}

pub(crate) async fn test_prediction(config: PredictionConfig) -> Option<String> {
    let turns = vec![json!({"status":"completed","items":[
        {"type":"userMessage","content":[{"type":"text","text":"Please review the tests."}]},
        {"type":"agentMessage","text":"I found a failing test. Would you like me to explain it?"}
    ]})];
    let result = tokio::time::timeout(Duration::from_secs(20), prediction::predict(config, turns))
        .await
        .ok()??;
    draft(&result)
}
