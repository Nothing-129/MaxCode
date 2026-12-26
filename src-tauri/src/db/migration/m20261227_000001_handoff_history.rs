use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // Existing handoffs never granted access to older history.
        manager
            .get_connection()
            .execute_unprepared(
                "ALTER TABLE chat_handoff ADD COLUMN history_before INTEGER NOT NULL DEFAULT 0",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared("ALTER TABLE chat_handoff DROP COLUMN history_before")
            .await?;
        Ok(())
    }
}
