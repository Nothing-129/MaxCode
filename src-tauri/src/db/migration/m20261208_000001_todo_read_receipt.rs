use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "CREATE TABLE maxcode_todo_read_receipt (
                    todo_id TEXT NOT NULL REFERENCES maxcode_todo_item(id) ON DELETE CASCADE,
                    member_id TEXT NOT NULL,
                    PRIMARY KEY (todo_id, member_id)
                )",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared("DROP TABLE maxcode_todo_read_receipt")
            .await?;
        Ok(())
    }
}
