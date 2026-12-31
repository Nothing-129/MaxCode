use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // No transcript text, identifiers from the provider or prompt payloads.
        // Never infer an outcome for rows written by an older build.
        manager.get_connection().execute_unprepared(
            "CREATE TABLE IF NOT EXISTS maxcode_turn_outcome (
                conversation_id INTEGER PRIMARY KEY REFERENCES conversation(id) ON DELETE CASCADE,
                outcome TEXT NOT NULL CHECK(outcome IN ('running','completed','failed','stopped','disconnected','interrupted'))
            )",
        ).await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared("DROP TABLE IF EXISTS maxcode_turn_outcome")
            .await?;
        Ok(())
    }
}
