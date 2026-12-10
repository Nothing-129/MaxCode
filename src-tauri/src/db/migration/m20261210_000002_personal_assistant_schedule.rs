use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "CREATE TABLE personal_assistant_schedule (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    assistant_id TEXT NOT NULL REFERENCES personal_assistant(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    kind TEXT NOT NULL CHECK (kind IN ('routine', 'reminder')),
                    cron TEXT,
                    timezone TEXT NOT NULL,
                    due_at TIMESTAMP,
                    repeat TEXT,
                    enabled BOOLEAN NOT NULL DEFAULT TRUE,
                    next_run_at TIMESTAMP,
                    queued_at TIMESTAMP,
                    queued_by_owner BOOLEAN NOT NULL DEFAULT FALSE,
                    paused_reason TEXT,
                    failures INTEGER NOT NULL DEFAULT 0,
                    deleted_at TIMESTAMP
                );
                CREATE INDEX personal_assistant_schedule_by_assistant
                    ON personal_assistant_schedule (assistant_id, deleted_at, id);
                CREATE INDEX personal_assistant_schedule_due
                    ON personal_assistant_schedule (enabled, deleted_at, next_run_at);
                CREATE TABLE personal_assistant_schedule_run (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    schedule_id INTEGER NOT NULL REFERENCES personal_assistant_schedule(id) ON DELETE CASCADE,
                    assistant_id TEXT NOT NULL REFERENCES personal_assistant(id) ON DELETE CASCADE,
                    scheduled_at TIMESTAMP NOT NULL,
                    owner_started BOOLEAN NOT NULL DEFAULT FALSE,
                    outcome TEXT NOT NULL CHECK (outcome IN ('running', 'reported', 'quiet', 'failed', 'missed')),
                    completed_at TIMESTAMP,
                    detail TEXT
                );
                CREATE INDEX personal_assistant_schedule_run_by_schedule
                    ON personal_assistant_schedule_run (schedule_id, id DESC);
                CREATE UNIQUE INDEX personal_assistant_schedule_running_by_assistant
                    ON personal_assistant_schedule_run (assistant_id) WHERE outcome = 'running';",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "DROP TABLE personal_assistant_schedule_run; DROP TABLE personal_assistant_schedule;",
            )
            .await?;
        Ok(())
    }
}
