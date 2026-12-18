//! Live history for maintained agents without Codex's native turns/list.
//! Only opted-in turns from this profile revision and conversation are retained.
use super::{
    prediction,
    registry::is_maintained_agent,
    types::{ConnectionStatus, PredictionConfig, PromptInputBlock, TurnCompletionOrigin},
    AcpEvent, SessionState,
};
use crate::{
    models::AgentType,
    web::event_bridge::{emit_with_state, emit_with_state_gated, EventEmitter},
};
use serde_json::json;
use std::{collections::VecDeque, sync::Arc, time::Duration};
use tokio::sync::RwLock;
use tokio_util::task::AbortOnDropHandle;

#[derive(Default)]
pub(crate) struct History {
    scope: Option<(i32, String)>,
    user: Option<String>,
    pairs: VecDeque<(String, String)>,
    job: Option<AbortOnDropHandle<()>>,
}

impl std::fmt::Debug for History {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("History([redacted])")
    }
}

fn tail(text: &str) -> &str {
    let start = text.len().saturating_sub(prediction::LIMIT * 8);
    &text[text.ceil_char_boundary(start)..]
}

// Called under the send gate, before any adapter adds its own context.
pub(super) fn admit(
    s: &mut SessionState,
    config: Option<PredictionConfig>,
    blocks: &[PromptInputBlock],
) {
    s.prediction_config =
        config.filter(|_| s.wants_prompt_suggestions && is_maintained_agent(s.agent_type));
    if s.agent_type == AgentType::Codex {
        return;
    }
    let (Some(config), Some(cid)) = (&s.prediction_config, s.conversation_id) else {
        s.reply_history = History::default();
        return;
    };
    let history = &mut s.reply_history;
    history.job = None;
    let scope = (cid, config.client_id.clone());
    if history.scope.as_ref() != Some(&scope) {
        history.pairs.clear();
        history.scope = Some(scope);
    }
    let user = blocks
        .iter()
        .filter_map(|block| match block {
            PromptInputBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    history.user = Some(tail(&user).to_owned());
}

// apply_event has already assembled the final, main-thread text after the
// last tool call. Consume the config at most once, even for duplicate stops.
pub(crate) fn complete(
    s: &mut SessionState,
    state: &Arc<RwLock<SessionState>>,
    emitter: &EventEmitter,
    reason: &str,
    origin: TurnCompletionOrigin,
) {
    if s.agent_type == AgentType::Codex || origin != TurnCompletionOrigin::Prompt {
        return;
    }
    let Some(config) = s.prediction_config.take() else {
        return;
    };
    let history = &mut s.reply_history;
    let (Some(cid), Some(user), Some(answer)) = (
        s.conversation_id,
        history.user.take(),
        s.last_assistant_text.as_deref(),
    ) else {
        return;
    };
    if reason != "end_turn"
        || s.turn_in_flight
        || user.trim().is_empty()
        || answer.trim().is_empty()
        || !matches!(&history.scope, Some((id, client)) if *id == cid && client == &config.client_id)
    {
        return;
    }
    history.pairs.truncate(2);
    history.pairs.push_front((user, tail(answer).to_owned()));
    let pairs = history.pairs.clone();
    let turn = s.turns_completed;
    let sid = s.external_id.clone();
    let weak = Arc::downgrade(state);
    let emitter = emitter.clone();
    history.job = Some(AbortOnDropHandle::new(tokio::spawn(async move {
        let turns = pairs
            .into_iter()
            .map(|(user, answer)| {
                json!({"status":"completed","items":[
                    {"type":"userMessage","content":[{"type":"text","text":user}]},
                    {"type":"agentMessage","text":answer}
                ]})
            })
            .collect();
        let client = config.client_id.clone();
        let model = config.model.clone();
        let Ok(Some(result)) =
            tokio::time::timeout(Duration::from_secs(20), prediction::predict(config, turns)).await
        else {
            return;
        };
        let Some(state) = weak.upgrade() else { return };
        emit_with_state(
            &state,
            &emitter,
            prediction::usage(cid, uuid::Uuid::new_v4().to_string(), &model, &result),
        )
        .await;
        let Some(text) = prediction::draft(&result) else {
            return;
        };
        emit_with_state_gated(
            &state,
            &emitter,
            AcpEvent::PromptSuggestion {
                text: Some(text),
                prediction_client: Some(client),
            },
            |s| {
                s.turns_completed == turn
                    && !s.turn_in_flight
                    && !s.agent_initiated_turn
                    && s.external_id == sid
                    && s.conversation_id == Some(cid)
                    && matches!(s.status, ConnectionStatus::Connected)
            },
        )
        .await;
    })));
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/agent-reply-suggestions.contract.rs"]
mod contract;
