//! Durable pending prompts. Only the client that atomically claims an item may
//! deliver it. A lost response leaves the original draft available for review.
use std::{collections::HashSet, sync::Arc};

use axum::{extract::Extension, Json};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait, Value};
use serde::{Deserialize, Serialize};

use crate::acp::types::PromptInputBlock;
use crate::app_error::AppCommandError;
use crate::app_state::AppState;
use crate::db::error::DbError;
use crate::web::event_bridge::emit_event;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    display_text: String,
    blocks: Vec<PromptInputBlock>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    draft: Draft,
    mode_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    submitted_at: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    adopt_send_time_mode: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    flush_blocked: bool,
}

#[derive(Serialize)]
struct StoredItem {
    #[serde(flatten)]
    item: Item,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Operation {
    Read,
    Add {
        item: Item,
        front: bool,
        attempt: Option<String>,
    },
    Remove {
        id: String,
        attempt: Option<String>,
    },
    Edit {
        id: String,
        draft: Draft,
        attempt: Option<String>,
    },
    Reorder {
        ids: Vec<String>,
    },
    ReserveEdit {
        id: String,
        attempt: String,
        previous: Option<String>,
    },
    Claim {
        id: String,
        attempt: String,
        manual: bool,
    },
    Settle {
        id: String,
        attempt: String,
        outcome: Outcome,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Delivered,
    Retry,
    Blocked,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    conversation_id: i32,
    operation: Operation,
}

#[derive(Serialize)]
pub struct Snapshot {
    applied: bool,
    items: Vec<StoredItem>,
}

fn sql(query: &str, values: Vec<Value>) -> Statement {
    Statement::from_sql_and_values(DbBackend::Sqlite, query, values)
}

async fn items(
    conn: &impl ConnectionTrait,
    conversation_id: i32,
) -> Result<Vec<StoredItem>, DbError> {
    conn.query_all_raw(sql(
        "SELECT payload, attempt FROM conversation_message_queue
         WHERE conversation_id = ? AND payload IS NOT NULL ORDER BY position, id",
        vec![conversation_id.into()],
    ))
    .await?
    .into_iter()
    .map(|row| {
        let payload: String = row.try_get("", "payload")?;
        let item = serde_json::from_str(&payload)
            .map_err(|e| DbError::Validation(format!("Invalid queued message: {e}")))?;
        Ok(StoredItem {
            item,
            attempt: row.try_get("", "attempt")?,
        })
    })
    .collect()
}

async fn apply(db: &DatabaseConnection, request: Request) -> Result<Snapshot, DbError> {
    let conv = request.conversation_id;
    if matches!(request.operation, Operation::Read) {
        return Ok(Snapshot {
            applied: false,
            items: items(db, conv).await?,
        });
    }
    let tx = db.begin().await?;
    let changed = match request.operation {
        Operation::Read => unreachable!(),
        Operation::Add { item, front, attempt } => {
            // An uncertain direct send may have been accepted while the client
            // was reconnecting. Never resurrect it as a pending draft.
            let payload = serde_json::to_string(&item).map_err(|e| DbError::Validation(e.to_string()))?;
            tx.execute_raw(sql(
                "INSERT INTO conversation_message_queue (conversation_id, id, position, payload, attempt)
                 SELECT ?1, ?2, CASE WHEN ?3 THEN COALESCE(MIN(position), 0) - 1 ELSE COALESCE(MAX(position), 0) + 1 END, ?4, ?5
                 FROM conversation_message_queue WHERE conversation_id = ?1 AND payload IS NOT NULL
                 HAVING NOT EXISTS (SELECT 1 FROM chat_receipt WHERE conversation_id = ?1 AND message_id = ?2 AND accepted = 1)
                 ON CONFLICT(conversation_id, id) DO NOTHING",
                vec![conv.into(), item.id.into(), front.into(), payload.into(), attempt.into()],
            )).await?.rows_affected() > 0
        }
        Operation::Remove { id, attempt } => {
            // Keep only the id after removal: replaying an unacknowledged Add
            // must not resurrect a deleted or already accepted prompt.
            tx.execute_raw(sql(
                "UPDATE conversation_message_queue SET payload = NULL, attempt = NULL
                 WHERE conversation_id = ? AND id = ? AND attempt IS ? AND payload IS NOT NULL",
                vec![conv.into(), id.into(), attempt.into()],
            )).await?.rows_affected() > 0
        }
        Operation::Edit { id, draft, attempt } => {
            let draft = serde_json::to_string(&draft).map_err(|e| DbError::Validation(e.to_string()))?;
            tx.execute_raw(sql(
                "UPDATE conversation_message_queue SET payload = json_remove(json_set(payload, '$.draft', json(?)), '$.flushBlocked'), attempt = NULL
                 WHERE conversation_id = ? AND id = ? AND attempt IS ? AND payload IS NOT NULL",
                vec![draft.into(), conv.into(), id.into(), attempt.into()],
            )).await?.rows_affected() > 0
        }
        Operation::Reorder { ids } => {
            let current = items(&tx, conv).await?;
            let unique: HashSet<_> = ids.iter().collect();
            let valid = current.len() == ids.len() && unique.len() == ids.len() &&
                current.iter().all(|entry| entry.attempt.is_none() && unique.contains(&entry.item.id));
            if valid {
                for (position, id) in ids.into_iter().enumerate() {
                    tx.execute_raw(sql(
                        "UPDATE conversation_message_queue SET position = ? WHERE conversation_id = ? AND id = ?",
                        vec![(position as i64).into(), conv.into(), id.into()],
                    )).await?;
                }
            }
            valid
        }
        Operation::ReserveEdit { id, attempt, previous } => {
            tx.execute_raw(sql(
                "UPDATE conversation_message_queue SET attempt = ?
                 WHERE conversation_id = ? AND id = ? AND payload IS NOT NULL AND attempt IS ?",
                vec![attempt.into(), conv.into(), id.into(), previous.into()],
            )).await?.rows_affected() > 0
        }
        Operation::Claim { id, attempt, manual } => {
            tx.execute_raw(sql(
                "UPDATE conversation_message_queue SET attempt = ?
                 WHERE conversation_id = ? AND id = ? AND payload IS NOT NULL AND attempt IS NULL
                 AND NOT EXISTS (SELECT 1 FROM conversation_message_queue WHERE conversation_id = ? AND payload IS NOT NULL AND attempt IS NOT NULL)
                 AND (? OR id = (
                     SELECT id FROM conversation_message_queue WHERE conversation_id = ?
                     AND payload IS NOT NULL AND attempt IS NULL AND NOT COALESCE(json_extract(payload, '$.flushBlocked'), 0)
                     ORDER BY position, id LIMIT 1
                 ))",
                vec![attempt.into(), conv.into(), id.into(), conv.into(), manual.into(), conv.into()],
            )).await?.rows_affected() > 0
        }
        Operation::Settle { id, attempt, outcome } => {
            let expression = match outcome {
                Outcome::Delivered => "NULL",
                Outcome::Retry => "json_remove(payload, '$.flushBlocked')",
                Outcome::Blocked => "json_set(payload, '$.flushBlocked', json('true'))",
            };
            tx.execute_raw(sql(
                &format!("UPDATE conversation_message_queue SET payload = {expression}, attempt = NULL
                          WHERE conversation_id = ? AND id = ? AND attempt = ? AND payload IS NOT NULL"),
                vec![conv.into(), id.into(), attempt.into()],
            )).await?.rows_affected() > 0
        }
    };
    let snapshot = Snapshot {
        applied: changed,
        items: items(&tx, conv).await?,
    };
    tx.commit().await?;
    Ok(snapshot)
}

pub async fn conversation_message_queue(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<Request>,
) -> Result<Json<Snapshot>, AppCommandError> {
    let conversation_id = request.conversation_id;
    let snapshot = apply(&state.db.conn, request).await?;
    if snapshot.applied {
        emit_event(
            &state.emitter,
            "conversation-queue://changed",
            conversation_id,
        );
    }
    Ok(Json(snapshot))
}

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/queued-message-recovery.contract.rs"]
mod queued_message_recovery_contract;
