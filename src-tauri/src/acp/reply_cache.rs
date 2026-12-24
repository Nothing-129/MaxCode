//! A single disposable offer per conversation. Never cache the prediction inputs.
use super::{
    types::{AcpEvent, PredictionConfig},
    SessionState,
};
use crate::web::event_bridge::{emit_with_state_gated, EventEmitter};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, DbErr, Statement};
use std::sync::Arc;
use tokio::sync::RwLock;

const TTL_MS: i64 = chrono::Duration::days(30).num_milliseconds();

pub(crate) async fn prune(db: &DatabaseConnection) {
    let cutoff = chrono::Utc::now().timestamp_millis() - TTL_MS;
    if db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "DELETE FROM reply_cache WHERE touched <= ?",
            [cutoff.into()],
        ))
        .await
        .is_err()
    {
        tracing::warn!("could not prune expired reply cache");
    }
}

#[derive(Clone)]
pub(crate) struct Ticket {
    db: DatabaseConnection,
    cid: i32,
    id: String,
}

pub(super) async fn begin(
    db: &DatabaseConnection,
    cid: i32,
    config: Option<&mut PredictionConfig>,
) {
    let result = if let Some(config) = config {
        let id = uuid::Uuid::new_v4().to_string();
        config.reply_ticket = Some(Ticket {
            db: db.clone(),
            cid,
            id: id.clone(),
        });
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT OR REPLACE INTO reply_cache(conversation_id,ticket,revision,touched)
             SELECT id,?,?,? FROM conversation WHERE id=? AND deleted_at IS NULL",
            [
                id.into(),
                config.client_id.clone().into(),
                chrono::Utc::now().timestamp_millis().into(),
                cid.into(),
            ],
        ))
        .await
    } else {
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "DELETE FROM reply_cache WHERE conversation_id=?",
            [cid.into()],
        ))
        .await
    };
    if result.is_err() {
        tracing::warn!(cid, "could not reset reply cache");
    }
}

pub(crate) async fn publish(
    state: &Arc<RwLock<SessionState>>,
    emitter: &EventEmitter,
    offer: AcpEvent,
    ticket: Option<Ticket>,
    gate: impl FnOnce(&SessionState) -> bool,
) {
    let mut sid = None;
    let drafts = match &offer {
        AcpEvent::PromptSuggestion { suggestions, .. } => suggestions.clone(),
        _ => return,
    };
    if !emit_with_state_gated(state, emitter, offer, |s| {
        sid = s.external_id.clone();
        gate(s)
    })
    .await
    {
        return;
    }
    if let (Some(ticket), Some(sid)) = (ticket, sid) {
        if ticket.fill(&sid, &drafts).await.is_err() {
            tracing::warn!(cid = ticket.cid, "could not save reply cache");
        }
    }
}

impl Ticket {
    async fn fill(&self, sid: &str, drafts: &[String]) -> Result<(), DbErr> {
        let json = serde_json::json!(&drafts[..drafts.len().min(3)]).to_string();
        self.db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            "UPDATE reply_cache SET session_id=?, suggestions=? WHERE conversation_id=? AND ticket=?",
            [sid.into(), json.into(), self.cid.into(), self.id.clone().into()])).await?;
        Ok(())
    }
}

async fn load(db: &DatabaseConnection, cid: i32, sid: &str) -> Result<Option<AcpEvent>, DbErr> {
    let now = chrono::Utc::now().timestamp_millis();
    let Some(row) = db
        .query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT revision,suggestions,ticket FROM reply_cache WHERE conversation_id=?
             AND session_id=? AND suggestions IS NOT NULL AND touched > ?",
            [cid.into(), sid.into(), (now - TTL_MS).into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let revision: String = row.try_get("", "revision")?;
    if !matches!(crate::commands::prediction_settings::get(db).await, Ok(Some(profile)) if profile.enabled && profile.revision == revision)
    {
        return Ok(None);
    }
    let raw: String = row.try_get("", "suggestions")?;
    let Ok(mut suggestions) = serde_json::from_str::<Vec<String>>(&raw) else {
        return Ok(None);
    };
    suggestions.truncate(3);
    let ticket: String = row.try_get("", "ticket")?;
    let touched = db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reply_cache SET touched=? WHERE conversation_id=? AND ticket=?",
            [now.into(), cid.into(), ticket.into()],
        ))
        .await?;
    if touched.rows_affected() == 0 {
        return Ok(None);
    }
    Ok(suggestions
        .first()
        .cloned()
        .map(|text| AcpEvent::PromptSuggestion {
            text: Some(text),
            suggestions,
            prediction_client: Some(revision),
        }))
}

// SessionStarted and the HTTP conversation binding can arrive in either order.
// Only the second one has both keys. Never replay into a later turn or fork.
pub(crate) async fn restore(
    db: &DatabaseConnection,
    state: &Arc<RwLock<SessionState>>,
    emitter: &EventEmitter,
) {
    let (cid, sid) = {
        let s = state.read().await;
        let (Some(cid), Some(sid)) = (s.model_config_conversation_id, s.external_id.clone()) else {
            return;
        };
        if !eligible(&s, cid, &sid) {
            return;
        }
        (cid, sid)
    };
    match load(db, cid, &sid).await {
        Ok(Some(offer)) => {
            emit_with_state_gated(state, emitter, offer, |s| eligible(s, cid, &sid)).await;
        }
        Err(_) => tracing::warn!(cid, "could not load reply cache"),
        Ok(None) => {}
    }
}

fn eligible(s: &SessionState, cid: i32, sid: &str) -> bool {
    s.wants_prompt_suggestions
        && s.turns_completed == 0
        && !s.turn_in_flight
        && !s.agent_initiated_turn
        && s.prompt_suggestion.is_none()
        && s.prompt_suggestions.is_empty()
        && s.model_config_conversation_id == Some(cid)
        && s.conversation_id.is_none_or(|id| id == cid)
        && s.external_id.as_deref() == Some(sid)
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/reply-cache.contract.rs"]
mod contract;
