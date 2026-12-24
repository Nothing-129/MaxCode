use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared(
            "CREATE TABLE reply_cache (
            conversation_id INTEGER PRIMARY KEY REFERENCES conversation(id) ON DELETE CASCADE,
            ticket TEXT NOT NULL, revision TEXT NOT NULL, session_id TEXT,
            suggestions TEXT, touched INTEGER NOT NULL
        )",
        )
        .await?;
        db.execute_unprepared("CREATE INDEX reply_cache_lru ON reply_cache(touched)")
            .await?;
        db.execute_unprepared("CREATE TRIGGER reply_cache_delete AFTER UPDATE OF deleted_at, external_id ON conversation
            WHEN NEW.deleted_at IS NOT NULL OR (OLD.external_id IS NOT NULL AND OLD.external_id IS NOT NEW.external_id)
            BEGIN DELETE FROM reply_cache WHERE conversation_id = NEW.id; END").await?;
        db.execute_unprepared("CREATE TRIGGER reply_cache_limit AFTER INSERT ON reply_cache BEGIN
            DELETE FROM reply_cache WHERE touched <= NEW.touched - 2592000000 OR conversation_id IN (
                SELECT conversation_id FROM reply_cache ORDER BY touched DESC, conversation_id DESC LIMIT -1 OFFSET 1000
            ); END").await?;
        Ok(())
    }
    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared("DROP TRIGGER reply_cache_delete")
            .await?;
        db.execute_unprepared("DROP TABLE reply_cache").await?;
        Ok(())
    }
}
