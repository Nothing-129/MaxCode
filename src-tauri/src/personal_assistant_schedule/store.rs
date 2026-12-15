use chrono::{DateTime, Duration, Utc};
use chrono_tz::Tz;
use sea_orm::{
    ConnectionTrait, DatabaseBackend, DatabaseConnection, DbErr, FromQueryResult, Statement,
    TransactionTrait, Value,
};
use serde::{Deserialize, Serialize};

pub use super::time::Every as RepeatKind;
use super::time::{self, DueNow, Repeat};
use crate::app_error::AppCommandError;
use crate::db::error::DbError;
use crate::db::service::automation_service::compute_next_run;

const RUN_HISTORY_LIMIT: u64 = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScheduleKind {
    Routine,
    Reminder,
}

impl ScheduleKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Routine => "routine",
            Self::Reminder => "reminder",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleDraft {
    pub name: String,
    pub prompt: String,
    pub kind: ScheduleKind,
    pub cron: Option<String>,
    pub timezone: String,
    pub due_at: Option<DateTime<Utc>>,
    pub repeat: Option<RepeatKind>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub id: i32,
    pub assistant_id: String,
    #[serde(flatten)]
    pub draft: ScheduleDraft,
    pub enabled: bool,
    pub next_run_at: Option<DateTime<Utc>>,
    pub queued_at: Option<DateTime<Utc>>,
    pub paused_reason: Option<String>,
    pub runs: Vec<ScheduleRun>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunOutcome {
    Running,
    Reported,
    Quiet,
    Failed,
    Missed,
}

impl RunOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Reported => "reported",
            Self::Quiet => "quiet",
            Self::Failed => "failed",
            Self::Missed => "missed",
        }
    }

    fn parse(value: &str) -> Result<Self, AppCommandError> {
        match value {
            "running" => Ok(Self::Running),
            "reported" => Ok(Self::Reported),
            "quiet" => Ok(Self::Quiet),
            "failed" => Ok(Self::Failed),
            "missed" => Ok(Self::Missed),
            _ => Err(AppCommandError::configuration_invalid(
                "Invalid schedule run outcome",
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRun {
    pub id: i32,
    pub scheduled_at: DateTime<Utc>,
    pub outcome: RunOutcome,
    pub completed_at: Option<DateTime<Utc>>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScheduleAction {
    RunNow,
    Snooze,
    Pause,
    Resume,
    Delete,
}

#[derive(Debug)]
pub struct ClaimedRun {
    pub schedule: Schedule,
    pub run: ScheduleRun,
    pub owner_started: bool,
}

#[derive(FromQueryResult)]
struct ScheduleRow {
    id: i32,
    assistant_id: String,
    name: String,
    prompt: String,
    kind: String,
    cron: Option<String>,
    timezone: String,
    due_at: Option<DateTime<Utc>>,
    repeat: Option<String>,
    enabled: bool,
    next_run_at: Option<DateTime<Utc>>,
    queued_at: Option<DateTime<Utc>>,
    queued_by_owner: bool,
    paused_reason: Option<String>,
}

impl ScheduleRow {
    fn into_schedule(self, runs: Vec<ScheduleRun>) -> Schedule {
        let kind = if self.kind == "routine" {
            ScheduleKind::Routine
        } else {
            ScheduleKind::Reminder
        };
        Schedule {
            id: self.id,
            assistant_id: self.assistant_id,
            draft: ScheduleDraft {
                name: self.name,
                prompt: self.prompt,
                kind,
                cron: self.cron,
                timezone: self.timezone,
                due_at: self.due_at,
                repeat: self.repeat.as_deref().and_then(RepeatKind::from_str),
            },
            enabled: self.enabled,
            next_run_at: self.next_run_at,
            queued_at: self.queued_at,
            paused_reason: self.paused_reason,
            runs,
        }
    }
}

#[derive(FromQueryResult)]
struct RunRow {
    id: i32,
    schedule_id: i32,
    scheduled_at: DateTime<Utc>,
    owner_started: bool,
    outcome: String,
    completed_at: Option<DateTime<Utc>>,
    detail: Option<String>,
}

impl RunRow {
    fn into_run(self) -> Result<ScheduleRun, AppCommandError> {
        Ok(ScheduleRun {
            id: self.id,
            scheduled_at: self.scheduled_at,
            outcome: RunOutcome::parse(&self.outcome)?,
            completed_at: self.completed_at,
            detail: self.detail,
        })
    }
}

fn sql(query: &str, values: impl IntoIterator<Item = Value>) -> Statement {
    Statement::from_sql_and_values(DatabaseBackend::Sqlite, query, values)
}

fn db_error(error: DbErr) -> AppCommandError {
    DbError::from(error).into()
}

fn missing() -> AppCommandError {
    AppCommandError::not_found("Assistant schedule not found")
}

async fn schedule_row(
    db: &impl ConnectionTrait,
    assistant_id: &str,
    id: i32,
) -> Result<ScheduleRow, AppCommandError> {
    ScheduleRow::find_by_statement(sql(
        "SELECT * FROM personal_assistant_schedule
         WHERE id = ? AND assistant_id = ? AND deleted_at IS NULL",
        [id.into(), assistant_id.into()],
    ))
    .one(db)
    .await
    .map_err(db_error)?
    .ok_or_else(missing)
}

async fn run_row(db: &impl ConnectionTrait, id: i32) -> Result<Option<RunRow>, AppCommandError> {
    RunRow::find_by_statement(sql(
        "SELECT * FROM personal_assistant_schedule_run WHERE id = ? AND outcome = 'running'",
        [id.into()],
    ))
    .one(db)
    .await
    .map_err(db_error)
}

async fn with_history(
    db: &impl ConnectionTrait,
    row: ScheduleRow,
) -> Result<Schedule, AppCommandError> {
    let runs = RunRow::find_by_statement(sql(
        "SELECT * FROM personal_assistant_schedule_run
         WHERE schedule_id = ? ORDER BY id DESC LIMIT ?",
        [row.id.into(), RUN_HISTORY_LIMIT.into()],
    ))
    .all(db)
    .await
    .map_err(db_error)?
    .into_iter()
    .map(RunRow::into_run)
    .collect::<Result<Vec<_>, _>>()?;
    Ok(row.into_schedule(runs))
}

fn next_for_new_edit(
    draft: &mut ScheduleDraft,
    now: DateTime<Utc>,
    same_timing: bool,
) -> Result<DateTime<Utc>, AppCommandError> {
    draft.name = draft.name.trim().to_owned();
    draft.prompt = draft.prompt.trim().to_owned();
    draft.timezone = draft.timezone.trim().to_owned();
    if draft.name.is_empty() || draft.name.chars().count() > 120 {
        return Err(AppCommandError::invalid_input(
            "Use 1 to 120 characters for a name",
        ));
    }
    if draft.prompt.is_empty() || draft.prompt.chars().count() > 4_000 {
        return Err(AppCommandError::invalid_input(
            "Use 1 to 4000 characters for instructions",
        ));
    }
    let timezone = draft
        .timezone
        .parse::<Tz>()
        .map_err(|_| AppCommandError::invalid_input("Choose an IANA time zone"))?;

    match draft.kind {
        ScheduleKind::Routine => {
            let cron = draft
                .cron
                .as_deref()
                .ok_or_else(|| AppCommandError::invalid_input("A routine needs a schedule"))?
                .trim();
            if cron.split_whitespace().count() != 5 {
                return Err(AppCommandError::invalid_input(
                    "Use a five-field cron schedule",
                ));
            }
            let next = compute_next_run(cron, timezone.name(), now)?.ok_or_else(|| {
                AppCommandError::invalid_input("This schedule has no upcoming run")
            })?;
            draft.cron = Some(cron.to_owned());
            draft.due_at = None;
            draft.repeat = None;
            Ok(next)
        }
        ScheduleKind::Reminder => {
            let first = draft
                .due_at
                .ok_or_else(|| AppCommandError::invalid_input("A reminder needs a due time"))?;
            let next = match draft.repeat {
                Some(repeat)
                    if !same_timing && first < now - Duration::seconds(time::PAST_GRACE_SECS) =>
                {
                    time::next_after(&Repeat::from_first(repeat, first, timezone), timezone, now)
                        .ok_or_else(|| {
                            AppCommandError::invalid_input("The reminder has no upcoming time")
                        })?
                }
                None if !same_timing && first < now - Duration::seconds(time::PAST_GRACE_SECS) => {
                    return Err(AppCommandError::invalid_input(
                        "Choose a future reminder time",
                    ));
                }
                _ => first,
            };
            draft.cron = None;
            Ok(next)
        }
    }
}

pub async fn list(
    db: &DatabaseConnection,
    assistant_id: &str,
) -> Result<Vec<Schedule>, AppCommandError> {
    let rows = ScheduleRow::find_by_statement(sql(
        "SELECT * FROM personal_assistant_schedule
         WHERE assistant_id = ? AND deleted_at IS NULL ORDER BY id",
        [assistant_id.into()],
    ))
    .all(db)
    .await
    .map_err(db_error)?;
    let mut schedules = Vec::with_capacity(rows.len());
    for row in rows {
        schedules.push(with_history(db, row).await?);
    }
    Ok(schedules)
}

pub async fn save(
    db: &DatabaseConnection,
    assistant_id: &str,
    id: Option<i32>,
    mut draft: ScheduleDraft,
) -> Result<Schedule, AppCommandError> {
    let tx = db.begin().await.map_err(db_error)?;
    let current = match id {
        Some(id) => Some(schedule_row(&tx, assistant_id, id).await?),
        None => None,
    };
    if current
        .as_ref()
        .is_some_and(|row| row.kind != draft.kind.as_str())
    {
        return Err(AppCommandError::invalid_input(
            "The schedule kind cannot be changed",
        ));
    }
    let now = Utc::now();
    // Text edits keep the due key, including one-time reminders that already fired.
    let same_timing = current.as_ref().filter(|row| {
        row.timezone == draft.timezone.trim()
            && match draft.kind {
                ScheduleKind::Routine => {
                    row.cron.as_deref() == draft.cron.as_deref().map(str::trim)
                }
                ScheduleKind::Reminder => {
                    row.due_at == draft.due_at
                        && row.repeat.as_deref() == draft.repeat.map(RepeatKind::as_str)
                }
            }
    });
    let calculated = next_for_new_edit(&mut draft, now, same_timing.is_some())?;
    let next = same_timing.map_or(Some(calculated), |row| row.next_run_at);
    let columns = [
        draft.name.into(),
        draft.prompt.into(),
        draft.kind.as_str().into(),
        draft.cron.into(),
        draft.timezone.into(),
        draft.due_at.into(),
        draft.repeat.map(RepeatKind::as_str).into(),
    ];
    let id = if let Some(id) = id {
        tx.execute_raw(sql(
            "UPDATE personal_assistant_schedule
             SET name = ?, prompt = ?, kind = ?, cron = ?, timezone = ?, due_at = ?, repeat = ?,
                 next_run_at = CASE WHEN enabled THEN ? ELSE NULL END
             WHERE id = ?",
            columns.into_iter().chain([next.into(), id.into()]),
        ))
        .await
        .map_err(db_error)?;
        id
    } else {
        let queued_at = (draft.kind == ScheduleKind::Routine).then_some(now);
        let new = tx
            .execute_raw(sql(
                "INSERT INTO personal_assistant_schedule
                 (name, prompt, kind, cron, timezone, due_at, repeat, next_run_at,
                  assistant_id, queued_at, queued_by_owner)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                columns.into_iter().chain([
                    next.into(),
                    assistant_id.into(),
                    queued_at.into(),
                    queued_at.is_some().into(),
                ]),
            ))
            .await
            .map_err(db_error)?;
        i32::try_from(new.last_insert_id()).map_err(|_| {
            AppCommandError::task_execution_failed("Schedule ID exceeds the supported range")
        })?
    };
    let saved = with_history(&tx, schedule_row(&tx, assistant_id, id).await?).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(saved)
}

pub async fn act(
    db: &DatabaseConnection,
    assistant_id: &str,
    id: i32,
    action: ScheduleAction,
) -> Result<(), AppCommandError> {
    let tx = db.begin().await.map_err(db_error)?;
    let row = schedule_row(&tx, assistant_id, id).await?;
    let now = Utc::now();
    let query = match action {
        ScheduleAction::RunNow => {
            if !row.enabled {
                return Err(AppCommandError::invalid_input("Resume the schedule before running it"));
            }
            sql(
                "UPDATE personal_assistant_schedule
                 SET queued_at = ?, queued_by_owner = TRUE WHERE id = ? AND queued_at IS NULL",
                [now.into(), id.into()],
            )
        }
        ScheduleAction::Snooze => {
            let was_delivered = RunRow::find_by_statement(sql(
                "SELECT * FROM personal_assistant_schedule_run
                 WHERE schedule_id = ? AND outcome = 'reported' LIMIT 1",
                [id.into()],
            ))
            .one(&tx)
            .await
            .map_err(db_error)?
            .is_some();
            if !row.enabled || row.kind != "reminder" || !was_delivered {
                return Err(AppCommandError::invalid_input("Only a delivered reminder can be snoozed"));
            }
            sql(
                "UPDATE personal_assistant_schedule
                 SET queued_at = ?, queued_by_owner = FALSE WHERE id = ? AND queued_at IS NULL",
                [(now + Duration::minutes(15)).into(), id.into()],
            )
        }
        ScheduleAction::Pause => sql(
            "UPDATE personal_assistant_schedule
             SET enabled = FALSE, queued_at = NULL, next_run_at = NULL, paused_reason = 'owner'
             WHERE id = ?",
            [id.into()],
        ),
        ScheduleAction::Resume => {
            if row.enabled {
                return Ok(());
            }
            let mut draft = row.into_schedule(Vec::new()).draft;
            let next = if draft.kind == ScheduleKind::Reminder && draft.repeat.is_none() {
                let was_delivered = RunRow::find_by_statement(sql(
                    "SELECT * FROM personal_assistant_schedule_run
                     WHERE schedule_id = ? AND scheduled_at = ? AND outcome = 'reported' LIMIT 1",
                    [id.into(), draft.due_at.into()],
                ))
                .one(&tx)
                .await
                .map_err(db_error)?
                .is_some();
                if was_delivered { None } else { draft.due_at }
            } else {
                Some(next_for_new_edit(&mut draft, now, false)?)
            };
            sql(
                "UPDATE personal_assistant_schedule
                 SET enabled = TRUE, next_run_at = ?, paused_reason = NULL, failures = 0
                 WHERE id = ?",
                [next.into(), id.into()],
            )
        }
        ScheduleAction::Delete => sql(
            "UPDATE personal_assistant_schedule
             SET deleted_at = ?, enabled = FALSE, next_run_at = NULL, queued_at = NULL WHERE id = ?",
            [now.into(), id.into()],
        ),
    };
    tx.execute_raw(query).await.map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(())
}

struct DueOccurrence {
    at: DateTime<Utc>,
    next: Option<DateTime<Utc>>,
    outcome: RunOutcome,
    missed: u32,
    owner_started: bool,
}

fn next_due(row: &ScheduleRow, now: DateTime<Utc>) -> Option<DueOccurrence> {
    if let Some(queued) = row.queued_at.filter(|queued| *queued <= now) {
        return Some(DueOccurrence {
            at: queued,
            next: row.next_run_at,
            outcome: RunOutcome::Running,
            missed: 0,
            owner_started: row.queued_by_owner,
        });
    }
    let due = row.next_run_at.filter(|due| *due <= now)?;
    let tz = row.timezone.parse::<Tz>().ok()?;
    let (at, next, outcome, missed) = if row.kind == "routine" {
        match time::due_now(row.cron.as_deref()?, tz, due, now) {
            DueNow::Run { at, missed, next } => (at, next, RunOutcome::Running, missed),
            DueNow::Missed { at, times, next } => (at, next, RunOutcome::Missed, times),
        }
    } else {
        let rule = row
            .repeat
            .as_deref()
            .and_then(RepeatKind::from_str)
            .zip(row.due_at)
            .map(|(repeat, first)| Repeat::from_first(repeat, first, tz));
        let (at, missed) = time::catch_up(rule.as_ref(), tz, due, now);
        let next = rule
            .as_ref()
            .and_then(|rule| time::next_after(rule, tz, now));
        (at, next, RunOutcome::Running, missed)
    };
    Some(DueOccurrence {
        at,
        next,
        outcome,
        missed,
        owner_started: false,
    })
}

async fn insert_run(
    db: &impl ConnectionTrait,
    row: &ScheduleRow,
    at: DateTime<Utc>,
    outcome: RunOutcome,
    owner_started: bool,
    now: DateTime<Utc>,
    detail: Option<String>,
) -> Result<ScheduleRun, AppCommandError> {
    let completed_at = (outcome != RunOutcome::Running).then_some(now);
    let result = db
        .execute_raw(sql(
            "INSERT INTO personal_assistant_schedule_run
             (schedule_id, assistant_id, scheduled_at, owner_started, outcome, completed_at, detail)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                row.id.into(),
                row.assistant_id.as_str().into(),
                at.into(),
                owner_started.into(),
                outcome.as_str().into(),
                completed_at.into(),
                detail.clone().into(),
            ],
        ))
        .await
        .map_err(db_error)?;
    let id = i32::try_from(result.last_insert_id()).map_err(|_| {
        AppCommandError::task_execution_failed("Schedule run ID exceeds the supported range")
    })?;
    Ok(ScheduleRun {
        id,
        scheduled_at: at,
        outcome,
        completed_at,
        detail,
    })
}

pub async fn claim_due(db: &DatabaseConnection) -> Result<Vec<ClaimedRun>, AppCommandError> {
    claim_due_at(db, Utc::now()).await
}

async fn claim_due_at(
    db: &DatabaseConnection,
    now: DateTime<Utc>,
) -> Result<Vec<ClaimedRun>, AppCommandError> {
    let tx = db.begin().await.map_err(db_error)?;
    let rows = ScheduleRow::find_by_statement(sql(
        "SELECT schedule.* FROM personal_assistant_schedule schedule
         WHERE enabled AND deleted_at IS NULL AND (queued_at <= ? OR next_run_at <= ?)
           AND NOT EXISTS (
             SELECT 1 FROM personal_assistant_schedule_run
             WHERE assistant_id = schedule.assistant_id AND outcome = 'running'
           )
         ORDER BY COALESCE(queued_at, next_run_at), id",
        [now.into(), now.into()],
    ))
    .all(&tx)
    .await
    .map_err(db_error)?;
    let mut claims = Vec::new();
    for mut row in rows {
        let Some(due) = next_due(&row, now) else {
            continue;
        };
        let takes_queue = row.queued_at.is_some_and(|queued| queued <= now);
        // This write both consumes the due key and checks for another active
        // run in the same transaction. The partial unique index backs that up.
        let changed = tx
            .execute_raw(sql(
                "UPDATE personal_assistant_schedule
                 SET next_run_at = ?, queued_at = CASE WHEN ? THEN NULL ELSE queued_at END
                 WHERE id = ? AND enabled AND deleted_at IS NULL AND next_run_at IS ?
                   AND queued_at IS ? AND NOT EXISTS (
                     SELECT 1 FROM personal_assistant_schedule_run run
                     WHERE run.assistant_id = personal_assistant_schedule.assistant_id
                       AND run.outcome = 'running'
                   )",
                [
                    due.next.into(),
                    takes_queue.into(),
                    row.id.into(),
                    row.next_run_at.into(),
                    row.queued_at.into(),
                ],
            ))
            .await
            .map_err(db_error)?
            .rows_affected();
        if changed == 0 {
            continue;
        }
        let missed_note =
            |n| format!("{n} occurrence(s) passed while the assistant was unavailable");
        if let Some(original) = row.next_run_at.filter(|_| {
            due.outcome == RunOutcome::Running && due.missed > 0 && row.kind == "routine"
        }) {
            insert_run(
                &tx,
                &row,
                original,
                RunOutcome::Missed,
                false,
                now,
                Some(missed_note(due.missed)),
            )
            .await?;
        }
        let detail = if due.outcome == RunOutcome::Missed {
            Some(missed_note(due.missed))
        } else if row.kind == "reminder" {
            let elapsed = (now - due.at).num_seconds();
            let mut note = Vec::new();
            if elapsed >= time::LATE_AFTER_SECS {
                note.push(format!("{} minutes late", elapsed / 60));
            }
            if due.missed > 0 {
                note.push(missed_note(due.missed));
            }
            (!note.is_empty()).then(|| note.join(". "))
        } else {
            None
        };
        let run = insert_run(
            &tx,
            &row,
            due.at,
            due.outcome,
            due.owner_started,
            now,
            detail,
        )
        .await?;
        row.next_run_at = due.next;
        if takes_queue {
            row.queued_at = None;
        }
        claims.push(ClaimedRun {
            schedule: row.into_schedule(Vec::new()),
            run,
            owner_started: due.owner_started,
        });
    }
    tx.commit().await.map_err(db_error)?;
    Ok(claims)
}

pub async fn finish(
    db: &DatabaseConnection,
    run_id: i32,
    outcome: RunOutcome,
    detail: Option<&str>,
) -> Result<(), AppCommandError> {
    if matches!(outcome, RunOutcome::Running | RunOutcome::Missed) {
        return Err(AppCommandError::invalid_input("Invalid final run outcome"));
    }
    let tx = db.begin().await.map_err(db_error)?;
    let changed = tx
        .execute_raw(sql(
            "UPDATE personal_assistant_schedule_run SET outcome = ?, completed_at = ?, detail = ?
             WHERE id = ? AND outcome = 'running'",
            [
                outcome.as_str().into(),
                Utc::now().into(),
                detail.into(),
                run_id.into(),
            ],
        ))
        .await
        .map_err(db_error)?
        .rows_affected();
    if changed == 0 {
        return Ok(());
    }
    let threshold = time::FAILURES_TO_PAUSE;
    let update = if outcome == RunOutcome::Failed {
        sql(
            "UPDATE personal_assistant_schedule
             SET failures = failures + 1,
                 enabled = CASE WHEN failures + 1 >= ? THEN FALSE ELSE enabled END,
                 paused_reason = CASE WHEN enabled AND failures + 1 >= ? THEN 'failures' ELSE paused_reason END,
                 next_run_at = CASE WHEN failures + 1 >= ? THEN NULL ELSE next_run_at END,
                 queued_at = CASE WHEN failures + 1 >= ? THEN NULL ELSE queued_at END
             WHERE kind = 'routine' AND deleted_at IS NULL AND id = (
               SELECT schedule_id FROM personal_assistant_schedule_run WHERE id = ?
             )",
            [threshold.into(), threshold.into(), threshold.into(), threshold.into(), run_id.into()],
        )
    } else {
        sql(
            "UPDATE personal_assistant_schedule SET failures = 0
             WHERE id = (SELECT schedule_id FROM personal_assistant_schedule_run WHERE id = ?)",
            [run_id.into()],
        )
    };
    tx.execute_raw(update).await.map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(())
}

/// A claimed occurrence may be returned to the queue only before any
/// work was started. Keep the next cron time and original trigger.
pub async fn defer(db: &DatabaseConnection, run_id: i32) -> Result<(), AppCommandError> {
    let tx = db.begin().await.map_err(db_error)?;
    let Some(run) = run_row(&tx, run_id).await? else {
        return Ok(());
    };
    tx.execute_raw(sql(
        "UPDATE personal_assistant_schedule SET queued_at = ?, queued_by_owner = ?
         WHERE id = ? AND enabled AND deleted_at IS NULL AND (queued_at IS NULL OR queued_at > ?)",
        [
            run.scheduled_at.into(),
            run.owner_started.into(),
            run.schedule_id.into(),
            run.scheduled_at.into(),
        ],
    ))
    .await
    .map_err(db_error)?;
    tx.execute_raw(sql(
        "DELETE FROM personal_assistant_schedule_run WHERE id = ? AND outcome = 'running'",
        [run_id.into()],
    ))
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(())
}

/// Pausing affects future occurrences. A deleted row must not deliver a new
/// notification after its in-flight run settles.
pub async fn can_notify(
    db: &DatabaseConnection,
    schedule_id: i32,
) -> Result<bool, AppCommandError> {
    Ok(ScheduleRow::find_by_statement(sql(
        "SELECT * FROM personal_assistant_schedule WHERE id = ? AND deleted_at IS NULL",
        [schedule_id.into()],
    ))
    .one(db)
    .await
    .map_err(db_error)?
    .is_some())
}

/// At startup the one scheduler owner closes runs interrupted by the
/// previous process. Starting them again could repeat external work.
pub async fn recover_running(db: &DatabaseConnection) -> Result<(), AppCommandError> {
    let rows = RunRow::find_by_statement(sql(
        "SELECT * FROM personal_assistant_schedule_run WHERE outcome = 'running'",
        [],
    ))
    .all(db)
    .await
    .map_err(db_error)?;
    for run in rows {
        finish(
            db,
            run.id,
            RunOutcome::Failed,
            Some("The app stopped before this run finished"),
        )
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use sea_orm::Database;
    use sea_orm_migration::MigratorTrait;

    use super::*;
    use crate::db::migration::Migrator;

    const BOT: &str = "93b6504e-17b3-4ff3-a9d0-174763def462";
    const OTHER: &str = "cb30b751-ba36-48b8-983b-3f782f480fea";

    async fn fixture() -> DatabaseConnection {
        let db = Database::connect("sqlite::memory:").await.unwrap();
        let prev = u32::try_from(Migrator::migrations().len() - 1).unwrap();
        Migrator::up(&db, Some(prev)).await.unwrap();
        for assistant in [BOT, OTHER] {
            db.execute_raw(sql(
                "INSERT INTO personal_assistant(id, name, brain, worker, persona, rules, memory,
                 work_instructions, created_at)
                 VALUES (?, 'Existing assistant', 'codex', 'codex', '', '', '', '', ?)",
                [assistant.into(), Utc::now().into()],
            ))
            .await
            .unwrap();
        }
        Migrator::up(&db, None).await.unwrap();
        db
    }

    fn routine() -> ScheduleDraft {
        ScheduleDraft {
            name: "Read my messages".into(),
            prompt: "Report messages needing a reply.".into(),
            kind: ScheduleKind::Routine,
            cron: Some("*/20 * * * *".into()),
            timezone: "Asia/Shanghai".into(),
            due_at: None,
            repeat: None,
        }
    }

    #[tokio::test]
    async fn trial_is_claimed_once_and_deferral_keeps_its_due_key_and_cron() {
        let db = fixture().await;
        let first = save(&db, BOT, None, routine()).await.unwrap();
        let second = save(&db, BOT, None, routine()).await.unwrap();
        assert!(list(&db, OTHER).await.unwrap().is_empty());
        let claims = claim_due(&db).await.unwrap();
        assert_eq!(claims.len(), 1);
        let claim = &claims[0];
        assert_eq!(claim.schedule.id, first.id);
        assert_eq!(claim.schedule.next_run_at, first.next_run_at);
        assert!(claim.owner_started);
        assert!(claim_due(&db).await.unwrap().is_empty());

        defer(&db, claim.run.id).await.unwrap();
        let deferred = claim_due(&db).await.unwrap().pop().unwrap();
        assert_eq!(deferred.schedule.id, first.id);
        assert_eq!(deferred.run.scheduled_at, claim.run.scheduled_at);
        assert_eq!(deferred.schedule.next_run_at, first.next_run_at);
        assert!(deferred.owner_started);
        finish(&db, deferred.run.id, RunOutcome::Quiet, None)
            .await
            .unwrap();
        let other = claim_due(&db).await.unwrap().pop().unwrap();
        assert_eq!(other.schedule.id, second.id);
        assert_eq!(list(&db, BOT).await.unwrap()[0].runs.len(), 1);
    }

    #[tokio::test]
    async fn three_failures_pause_only_this_routine_and_resume_restores_its_cron() {
        let db = fixture().await;
        let schedule = save(&db, BOT, None, routine()).await.unwrap();
        for attempt in 0..3 {
            if attempt > 0 {
                act(&db, BOT, schedule.id, ScheduleAction::RunNow)
                    .await
                    .unwrap();
            }
            let run = claim_due(&db).await.unwrap().pop().unwrap();
            finish(
                &db,
                run.run.id,
                RunOutcome::Failed,
                Some("Synthetic failure"),
            )
            .await
            .unwrap();
            // Settlement may be retried without incrementing the count twice.
            finish(&db, run.run.id, RunOutcome::Failed, None)
                .await
                .unwrap();
        }
        let paused = list(&db, BOT).await.unwrap().pop().unwrap();
        assert!(!paused.enabled);
        assert_eq!(paused.paused_reason.as_deref(), Some("failures"));
        assert!(paused.next_run_at.is_none());
        assert!(act(&db, BOT, schedule.id, ScheduleAction::RunNow)
            .await
            .is_err());
        assert!(act(&db, OTHER, schedule.id, ScheduleAction::Resume)
            .await
            .is_err());
        act(&db, BOT, schedule.id, ScheduleAction::Resume)
            .await
            .unwrap();
        let resumed = list(&db, BOT).await.unwrap().pop().unwrap();
        assert!(resumed.enabled);
        assert!(resumed.next_run_at.is_some());
        assert!(resumed.paused_reason.is_none());
    }

    #[tokio::test]
    async fn one_time_reminder_fires_once_even_after_editing_its_text() {
        let db = fixture().await;
        let due = Utc::now() + Duration::minutes(5);
        let draft = ScheduleDraft {
            kind: ScheduleKind::Reminder,
            cron: None,
            due_at: Some(due),
            ..routine()
        };
        let reminder = save(&db, BOT, None, draft.clone()).await.unwrap();
        assert!(claim_due(&db).await.unwrap().is_empty());
        let firing = claim_due_at(&db, due + Duration::hours(1))
            .await
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(firing.run.scheduled_at, due);
        assert!(!firing.owner_started);
        finish(&db, firing.run.id, RunOutcome::Reported, None)
            .await
            .unwrap();
        let mut updated = draft;
        updated.name = "New title".into();
        let saved = save(&db, BOT, Some(reminder.id), updated).await.unwrap();
        assert_eq!(saved.draft.name, "New title");
        assert!(saved.next_run_at.is_none());
        assert!(claim_due_at(&db, due + Duration::days(1))
            .await
            .unwrap()
            .is_empty());

        act(&db, BOT, reminder.id, ScheduleAction::Snooze)
            .await
            .unwrap();
        let snoozed = list(&db, BOT).await.unwrap().pop().unwrap();
        let queued = snoozed.queued_at.unwrap();
        assert!(snoozed.next_run_at.is_none());
        assert!(claim_due(&db).await.unwrap().is_empty());
        let snooze = claim_due_at(&db, queued).await.unwrap().pop().unwrap();
        assert_eq!(snooze.run.scheduled_at, queued);
        assert!(snooze.schedule.queued_at.is_none());
        act(&db, BOT, reminder.id, ScheduleAction::Delete)
            .await
            .unwrap();
        assert!(!can_notify(&db, reminder.id).await.unwrap());
        finish(&db, snooze.run.id, RunOutcome::Reported, None)
            .await
            .unwrap();
        assert!(list(&db, BOT).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn expired_occurrences_record_a_miss_without_claiming_an_assistant_turn() {
        let db = fixture().await;
        let routine = save(&db, BOT, None, routine()).await.unwrap();
        let trial = claim_due(&db).await.unwrap().pop().unwrap();
        finish(&db, trial.run.id, RunOutcome::Quiet, None)
            .await
            .unwrap();
        let due: DateTime<Utc> = "2026-12-10T08:00:00Z".parse().unwrap();
        db.execute_raw(sql(
            "UPDATE personal_assistant_schedule SET next_run_at = ? WHERE id = ?",
            [due.into(), routine.id.into()],
        ))
        .await
        .unwrap();
        let now = due + Duration::minutes(51);
        let audit = claim_due_at(&db, now).await.unwrap().pop().unwrap();
        assert_eq!(audit.run.outcome, RunOutcome::Missed);
        assert_eq!(audit.run.scheduled_at, due + Duration::minutes(40));
        assert_eq!(audit.schedule.next_run_at, Some(due + Duration::hours(1)));
        assert!(audit.run.completed_at.is_some());
        assert!(claim_due_at(&db, now).await.unwrap().is_empty());
    }
}
