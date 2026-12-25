//! Reserve before dispatch. A lost response, task panic or process restart must
//! never turn an ambiguous write into a second agent invocation.
use super::{call, metadata, AppState, Config, Tool};
use crate::db::entities::app_metadata;
use chrono::{Duration, Utc};
use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait, QueryFilter,
    Statement,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

const PREFIX: &str = "mcp.receipt.";
const DB_ERROR: &str = "Cannot verify request_id. Retry with the same request_id.";
const UNKNOWN: &str = "Operation pending or outcome unknown. Retry with the same request_id or check MaxCode. Do not submit a fresh ID.";
type Outcome = Result<Value, String>;

#[derive(Serialize, Deserialize)]
struct Receipt {
    fingerprint: String,
    outcome: Option<Outcome>,
}

pub(super) async fn execute(
    state: Arc<AppState>,
    config: Arc<Config>,
    input: Tool,
    id: Uuid,
) -> Outcome {
    // The key survives token rotation and scope changes. A different caller or
    // scope may neither read the old response nor repeat the original action.
    let bytes = serde_json::to_vec(&(&input, config.as_ref(), &config.token_sha256))
        .map_err(|_| DB_ERROR)?;
    let fingerprint = format!("{:x}", Sha256::digest(bytes));
    run_once(&state.db.conn, id, fingerprint, async {
        call(state.clone(), config, input)
            .await
            .map_err(str::to_owned)
    })
    .await
}

pub(super) async fn run_once(
    db: &DatabaseConnection,
    id: Uuid,
    fingerprint: String,
    action: impl std::future::Future<Output = Outcome>,
) -> Outcome {
    let now = Utc::now();
    let key = format!("{PREFIX}{id}");
    let mut receipt = Receipt {
        fingerprint,
        outcome: None,
    };
    let pending = serde_json::to_string(&receipt).map_err(|_| DB_ERROR)?;
    // Only remove this namespace. A pending operation is never retried
    // automatically; its reservation also survives a crash for 24 hours.
    app_metadata::Entity::delete_many()
        .filter(app_metadata::Column::Key.starts_with(PREFIX))
        .filter(app_metadata::Column::UpdatedAt.lt(now - Duration::hours(24)))
        .exec(db)
        .await
        .map_err(|_| DB_ERROR)?;
    let claim = db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO app_metadata (key,value,created_at,updated_at) VALUES (?,?,?,?) \
             ON CONFLICT(key) DO NOTHING",
            [
                key.clone().into(),
                pending.clone().into(),
                now.into(),
                now.into(),
            ],
        ))
        .await
        .map_err(|_| DB_ERROR)?;
    if claim.rows_affected() == 0 {
        let raw = metadata::get_value(db, &key)
            .await
            .map_err(|_| DB_ERROR)?
            .ok_or(DB_ERROR)?;
        let existing: Receipt = serde_json::from_str(&raw).map_err(|_| DB_ERROR)?;
        if existing.fingerprint != receipt.fingerprint {
            return Err(
                "request_id already used for a different operation or authorization scope".into(),
            );
        }
        return existing.outcome.unwrap_or_else(|| Err(UNKNOWN.into()));
    }
    let outcome = action.await;
    receipt.outcome = Some(outcome.clone());
    let completed = serde_json::to_string(&receipt).map_err(|_| UNKNOWN)?;
    let saved = db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE app_metadata SET value=?,updated_at=? WHERE key=? AND value=? AND created_at=?",
            [
                completed.into(),
                Utc::now().into(),
                key.into(),
                pending.into(),
                now.into(),
            ],
        ))
        .await;
    if !saved.is_ok_and(|r| r.rows_affected() == 1) {
        tracing::warn!("Cannot persist external MCP response; retaining request reservation");
    }
    outcome
}
