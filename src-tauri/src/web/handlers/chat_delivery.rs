//! One receipt per logical UI submission. "Accepted" means enqueued by the
//! connection manager, not that a model finished (or even began) the turn.
use super::acp::{dispatch_prompt, AcpPromptParams};
use crate::{
    app_error::{AppCommandError, AppErrorCode},
    app_state::AppState,
    db::error::DbError,
    web::event_bridge::emit_event,
};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;

pub(super) fn sql(text: &str, args: Vec<Value>) -> Statement {
    Statement::from_sql_and_values(DbBackend::Sqlite, text, args)
}

pub(super) fn fingerprint(value: &impl serde::Serialize) -> Result<String, DbError> {
    let bytes = serde_json::to_vec(value).map_err(|e| DbError::Validation(e.to_string()))?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

struct Receipt {
    conv: i32,
    id: String,
    attempt: Option<String>,
    digest: String,
}

impl Receipt {
    fn key(&self) -> Vec<Value> {
        vec![self.conv.into(), self.id.clone().into()]
    }

    // Acquire the write lock first. No two sockets can both start this prompt.
    async fn reserve(&self, db: &DatabaseConnection) -> Result<bool, DbError> {
        let tx = db.begin().await?;
        let mut args = self.key();
        args.push(self.digest.clone().into());
        let claim = tx
            .execute_raw(sql(
                "INSERT INTO chat_receipt(conversation_id,message_id,fingerprint)
             VALUES(?,?,?) ON CONFLICT DO NOTHING",
                args,
            ))
            .await?;
        if claim.rows_affected() == 0 {
            let row = tx
                .query_one_raw(sql(
                    "SELECT fingerprint,accepted FROM chat_receipt
                 WHERE conversation_id=? AND message_id=?",
                    self.key(),
                ))
                .await?
                .ok_or_else(|| DbError::Conflict("Missing receipt".into()))?;
            if row.try_get::<String>("", "fingerprint")? != self.digest {
                return Err(DbError::Conflict(
                    "Message ID reused with different content".into(),
                ));
            }
            if !row.try_get::<bool>("", "accepted")? {
                return Err(DbError::Conflict(
                    "Message already pending or delivery unknown".into(),
                ));
            }
            tx.commit().await?;
            return Ok(false);
        }
        if tx
            .query_one_raw(sql(
                "SELECT 1 FROM chat_member WHERE conversation_id=? AND active=0",
                vec![self.conv.into()],
            ))
            .await?
            .is_some()
        {
            return Err(DbError::Conflict(
                "This conversation has switched agents. Reopen the active session.".into(),
            ));
        }
        if let Some(token) = &self.attempt {
            let mut args = self.key();
            args.push(token.clone().into());
            if tx
                .query_one_raw(sql(
                    "SELECT 1 FROM conversation_message_queue
                 WHERE conversation_id=? AND id=? AND attempt=? AND payload IS NOT NULL",
                    args,
                ))
                .await?
                .is_none()
            {
                return Err(DbError::Conflict("Message queue claim expired".into()));
            }
        }
        tx.commit().await?;
        Ok(true)
    }

    // Notify queue listeners only if an item actually left the queue.
    async fn finish(&self, db: &DatabaseConnection, accepted: bool) -> Result<bool, DbError> {
        let tx = db.begin().await?;
        let removed = if accepted {
            tx.execute_raw(sql(
                "UPDATE chat_receipt SET accepted=1 WHERE conversation_id=? AND message_id=?",
                self.key(),
            ))
            .await?;
            // A direct send has no claim. Only a blocked recovery copy can
            // match it, never a draft already reserved for editing.
            let mut args = self.key();
            args.push(self.attempt.clone().into());
            let updated = tx
                .execute_raw(sql(
                    "UPDATE conversation_message_queue SET payload=NULL,attempt=NULL
                 WHERE conversation_id=? AND id=? AND (attempt=? OR
                   (attempt IS NULL AND json_extract(payload,'$.flushBlocked')=1))",
                    args,
                ))
                .await?;
            updated.rows_affected() > 0
        } else {
            // The manager returned before admission. A busy bounce is retryable.
            tx.execute_raw(sql(
                "DELETE FROM chat_receipt WHERE conversation_id=? AND message_id=? AND accepted=0",
                self.key(),
            ))
            .await?;
            false
        };
        tx.commit().await?;
        Ok(removed)
    }
}

// A reconnect can change the destination during either a direct or queued send.
async fn validate_destination(
    state: &AppState,
    conv: i32,
    params: &AcpPromptParams,
) -> Result<(), AppCommandError> {
    let connection = state
        .connection_manager
        .get_state(&params.connection_id)
        .await
        .ok_or_else(|| AppCommandError::invalid_input("Agent disconnected"))?;
    let agent = {
        let live = connection.read().await;
        if live.conversation_id.is_some_and(|id| id != conv)
            || live
                .folder_id
                .is_some_and(|id| Some(id) != params.folder_id)
        {
            return Err(AppCommandError::invalid_input(
                "Conversation changed while sending",
            ));
        }
        live.agent_type.as_wire().into_owned()
    };
    let row = state.db.conn.query_one_raw(sql(
        "SELECT EXISTS(SELECT 1 FROM conversation_message_queue q
                       WHERE q.conversation_id=c.id AND q.payload IS NOT NULL) AS queued
         FROM conversation c WHERE c.id=? AND c.folder_id=? AND c.agent_type=? AND c.deleted_at IS NULL",
        vec![conv.into(), params.folder_id.into(), agent.into()],
    )).await.map_err(DbError::from)?.ok_or_else(|| {
        AppCommandError::invalid_input("Message destination no longer matches the agent")
    })?;
    // A different device may have queued work since the last snapshot.
    // Refuse admission so this submission can join the tail instead.
    if params.queue_attempt.is_none() && row.try_get::<bool>("", "queued").map_err(DbError::from)? {
        return Err(AppCommandError::new(
            AppErrorCode::TurnInProgress,
            "This conversation already has queued messages",
        ));
    }
    Ok(())
}

pub(super) async fn dispatch(
    state: Arc<AppState>,
    params: AcpPromptParams,
) -> Result<(), AppCommandError> {
    let (Some(conv), Some(id)) = (params.conversation_id, params.client_message_id.clone()) else {
        if params.queue_attempt.is_some() {
            return Err(AppCommandError::invalid_input("Missing message identity"));
        }
        return dispatch_prompt(&state, params).await;
    };
    if id.is_empty() || id.len() > 180 {
        return Err(AppCommandError::invalid_input("Invalid message identity"));
    }
    let receipt = Receipt {
        conv,
        id,
        attempt: params.queue_attempt.clone(),
        digest: fingerprint(&(params.folder_id, &params.blocks))?,
    };
    if !receipt.reserve(&state.db.conn).await? {
        return Ok(());
    }
    if let Err(error) = validate_destination(&state, conv, &params).await {
        receipt.finish(&state.db.conn, false).await?;
        return Err(error);
    }
    let result = dispatch_prompt(&state, params).await;
    if receipt.finish(&state.db.conn, result.is_ok()).await? {
        emit_event(&state.emitter, "conversation-queue://changed", conv);
    }
    result
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptQuery {
    conversation_id: i32,
    client_message_id: String,
}

pub async fn chat_receipt(
    axum::Extension(state): axum::Extension<Arc<AppState>>,
    axum::Json(query): axum::Json<ReceiptQuery>,
) -> Result<axum::Json<bool>, AppCommandError> {
    let accepted = state
        .db
        .conn
        .query_one_raw(sql(
            "SELECT 1 FROM chat_receipt WHERE conversation_id=? AND message_id=? AND accepted=1",
            vec![query.conversation_id.into(), query.client_message_id.into()],
        ))
        .await
        .map_err(DbError::from)?
        .is_some();
    Ok(axum::Json(accepted))
}

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/chat-delivery.contract.rs"]
mod chat_delivery_contract;
