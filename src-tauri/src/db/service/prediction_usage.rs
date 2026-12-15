//! Separate from transcript-derived usage, which a full re-sync replaces.
use crate::acp::types::{AcpEvent, EventEnvelope};
use crate::db::error::DbError;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

pub async fn record(db: &DatabaseConnection, event: &EventEnvelope) -> Result<(), DbError> {
    let AcpEvent::PredictionUsage {
        conversation_id,
        request_id,
        model,
        input_tokens,
        cached_input_tokens,
        output_tokens,
    } = &event.payload
    else {
        return Ok(());
    };
    db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO prediction_usage (conversation_id, connection_id, request_id, model, input_tokens, cached_input_tokens, output_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(conversation_id, connection_id, request_id) DO NOTHING",
        [
            (*conversation_id).into(),
            event.connection_id.clone().into(),
            request_id.clone().into(),
            model.clone().into(),
            (*input_tokens).into(),
            (*cached_input_tokens).into(),
            (*output_tokens).into(),
        ],
    )).await?;
    Ok(())
}

#[derive(serde::Serialize, Debug)]
pub struct PredictionTotals {
    pub model: String,
    pub requests: i64,
    pub measured: i64,
    pub input_tokens: i64,
    pub cached_input_tokens: i64,
    pub output_tokens: i64,
}

pub async fn totals(
    db: &DatabaseConnection,
    conversation_id: i32,
) -> Result<Vec<PredictionTotals>, DbError> {
    let rows = db.query_all_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "WITH samples AS (
          SELECT *, (cached_input_tokens BETWEEN 0 AND input_tokens AND output_tokens >= 0) AS measured
          FROM prediction_usage WHERE conversation_id = ?
         )
         SELECT model, COUNT(*) AS requests, COUNT(*) FILTER (WHERE measured) AS measured,
             COALESCE(SUM(input_tokens) FILTER (WHERE measured),0) AS input_tokens,
             COALESCE(SUM(cached_input_tokens) FILTER (WHERE measured),0) AS cached_input_tokens,
             COALESCE(SUM(output_tokens) FILTER (WHERE measured),0) AS output_tokens
         FROM samples GROUP BY model ORDER BY model",
        [conversation_id.into()],
    )).await?;
    rows.iter()
        .map(|r| {
            Ok(PredictionTotals {
                model: r.try_get("", "model")?,
                requests: r.try_get("", "requests")?,
                measured: r.try_get("", "measured")?,
                input_tokens: r.try_get("", "input_tokens")?,
                cached_input_tokens: r.try_get("", "cached_input_tokens")?,
                output_tokens: r.try_get("", "output_tokens")?,
            })
        })
        .collect()
}
