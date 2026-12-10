use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "CREATE TABLE personal_assistant (
                    id TEXT PRIMARY KEY NOT NULL,
                    name TEXT NOT NULL,
                    brain TEXT NOT NULL,
                    worker TEXT NOT NULL,
                    persona TEXT NOT NULL,
                    rules TEXT NOT NULL,
                    memory TEXT NOT NULL,
                    work_instructions TEXT NOT NULL,
                    folder_id INTEGER UNIQUE REFERENCES folder(id) ON DELETE SET NULL,
                    conversation_id INTEGER UNIQUE REFERENCES conversation(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE personal_assistant_task (
                    assistant_id TEXT NOT NULL REFERENCES personal_assistant(id) ON DELETE RESTRICT,
                    task_id INTEGER PRIMARY KEY REFERENCES work_task(id) ON DELETE CASCADE,
                    request_id TEXT,
                    UNIQUE (assistant_id, request_id)
                );
                CREATE INDEX personal_assistant_task_by_assistant
                    ON personal_assistant_task (assistant_id, task_id);",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "DROP TABLE personal_assistant_task; DROP TABLE personal_assistant;",
            )
            .await?;
        Ok(())
    }
}
