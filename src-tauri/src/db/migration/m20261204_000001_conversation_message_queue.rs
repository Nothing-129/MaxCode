use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "CREATE TABLE conversation_message_queue (
                conversation_id INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
                id TEXT NOT NULL,
                position INTEGER NOT NULL,
                payload TEXT,
                attempt TEXT,
                PRIMARY KEY (conversation_id, id)
            )",
            )
            .await?;
        manager.get_connection().execute_unprepared(
            "CREATE INDEX idx_pending_message_order ON conversation_message_queue (conversation_id, position, id) WHERE payload IS NOT NULL",
        ).await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared("DROP TABLE conversation_message_queue")
            .await?;
        Ok(())
    }
}
