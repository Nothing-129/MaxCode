use std::sync::Arc;

use axum::{extract::Extension, Json};
use chrono::{DateTime, NaiveDateTime, Utc};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::json;

use crate::app_error::AppCommandError;
use crate::app_state::AppState;
use crate::personal_assistant_schedule::{
    store::{self, RepeatKind, Schedule, ScheduleAction, ScheduleDraft, ScheduleKind},
    time::local_at,
    SCHEDULE_CHANGED_EVENT,
};
use crate::web::event_bridge::emit_event;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRequest {
    assistant_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    assistant_id: String,
    id: Option<i32>,
    draft: WireDraft,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireDraft {
    name: String,
    prompt: String,
    kind: ScheduleKind,
    cron: Option<String>,
    timezone: String,
    due_at: Option<String>,
    repeat: Option<RepeatKind>,
}

impl WireDraft {
    fn into_draft(self) -> Result<ScheduleDraft, AppCommandError> {
        let zone: Tz = self
            .timezone
            .parse()
            .map_err(|_| AppCommandError::invalid_input("Unknown time zone"))?;
        let due_at = self
            .due_at
            .as_deref()
            .map(|value| parse_due_at(value, zone))
            .transpose()?;
        Ok(ScheduleDraft {
            name: self.name,
            prompt: self.prompt,
            kind: self.kind,
            cron: self.cron,
            timezone: self.timezone,
            due_at,
            repeat: self.repeat,
        })
    }
}

fn parse_due_at(value: &str, zone: Tz) -> Result<DateTime<Utc>, AppCommandError> {
    if let Ok(explicit) = DateTime::parse_from_rfc3339(value) {
        return Ok(explicit.with_timezone(&Utc));
    }
    NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M")
        .map(|local| local_at(zone, local))
        .map_err(|_| AppCommandError::invalid_input("Invalid reminder time"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActRequest {
    assistant_id: String,
    id: i32,
    action: ScheduleAction,
}

pub async fn list(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<ListRequest>,
) -> Result<Json<Vec<Schedule>>, AppCommandError> {
    Ok(Json(
        store::list(&state.db.conn, &request.assistant_id).await?,
    ))
}

pub async fn save(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<SaveRequest>,
) -> Result<Json<Schedule>, AppCommandError> {
    let draft = request.draft.into_draft()?;
    let schedule = store::save(&state.db.conn, &request.assistant_id, request.id, draft).await?;
    emit_event(
        &state.emitter,
        SCHEDULE_CHANGED_EVENT,
        json!({ "assistantId": request.assistant_id }),
    );
    Ok(Json(schedule))
}

pub async fn act(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<ActRequest>,
) -> Result<Json<()>, AppCommandError> {
    store::act(
        &state.db.conn,
        &request.assistant_id,
        request.id,
        request.action,
    )
    .await?;
    emit_event(
        &state.emitter,
        SCHEDULE_CHANGED_EVENT,
        json!({ "assistantId": request.assistant_id }),
    );
    Ok(Json(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_selected_zone_when_saving_a_reminder() {
        let zone = chrono_tz::Asia::Shanghai;
        let due = parse_due_at("2026-12-10T17:05", zone).unwrap();
        assert_eq!(due.to_rfc3339(), "2026-12-10T09:05:00+00:00");
        assert_eq!(parse_due_at("2026-12-10T09:05:00Z", zone).unwrap(), due);
        assert!(parse_due_at("tomorrow", zone).is_err());
    }
}
