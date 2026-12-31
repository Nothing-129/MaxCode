//! Last runtime outcome, committed with the existing sidebar status. A boot
//! never dispatches work, touches read receipts or changes native bindings.
use crate::db::{entities::conversation::ConversationStatus, error::DbError};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

pub(super) enum Cause {
    Runtime,
    Manual,
    Stopped,
    Disconnected,
}

pub(super) async fn record(
    tx: &impl ConnectionTrait,
    id: i32,
    status: &ConversationStatus,
    cause: Cause,
) -> Result<(), DbError> {
    if matches!(cause, Cause::Manual) {
        // A sidebar edit is not evidence that a prompt ran or succeeded.
        // Retire a stale recovery offer, preserving known terminal outcomes.
        tx.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            "DELETE FROM maxcode_turn_outcome WHERE conversation_id=? AND outcome IN ('interrupted','running')",
            [id.into()])).await?;
        return Ok(());
    }
    let outcome = match status {
        ConversationStatus::InProgress => "running",
        ConversationStatus::PendingReview | ConversationStatus::Completed => "completed",
        ConversationStatus::Cancelled if matches!(cause, Cause::Stopped) => "stopped",
        ConversationStatus::Cancelled if matches!(cause, Cause::Disconnected) => "disconnected",
        ConversationStatus::Cancelled => "failed",
    };
    tx.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO maxcode_turn_outcome(conversation_id,outcome) VALUES(?,?)
         ON CONFLICT(conversation_id) DO UPDATE SET outcome=excluded.outcome
         WHERE excluded.outcome='running' OR maxcode_turn_outcome.outcome NOT IN ('stopped','disconnected')",
        [id.into(), outcome.into()],
    ))
    .await?;
    Ok(())
}

/// Run once before the first connection can be accepted. Delegations and
/// scheduled runs have independent recovery owners; do not settle them here.
pub async fn reconcile(conn: &DatabaseConnection) -> Result<u64, DbError> {
    let result = conn
        .execute_unprepared(
            "UPDATE maxcode_turn_outcome SET outcome='interrupted'
         WHERE outcome='running' AND EXISTS (
           SELECT 1 FROM conversation c WHERE c.id=maxcode_turn_outcome.conversation_id
           AND c.deleted_at IS NULL AND c.parent_id IS NULL AND c.kind IN ('regular','chat')
           AND c.status='in_progress'
           AND NOT EXISTS (SELECT 1 FROM automation_run a WHERE a.conversation_id=c.id)
           AND NOT EXISTS (SELECT 1 FROM work_task w WHERE w.conversation_id=c.id))",
        )
        .await?;
    Ok(result.rows_affected())
}

pub async fn get(conn: &DatabaseConnection, id: i32) -> Result<Option<String>, DbError> {
    let row = conn
        .query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT outcome FROM maxcode_turn_outcome WHERE conversation_id=?",
            [id.into()],
        ))
        .await?;
    Ok(row.map(|r| r.try_get("", "outcome")).transpose()?)
}

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/turn-outcome.contract.rs"]
mod tests;
