use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared(
            "CREATE TABLE chat_receipt (
            conversation_id INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
            message_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
            accepted INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(conversation_id, message_id)
        )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE TABLE chat_member (
            conversation_id INTEGER PRIMARY KEY REFERENCES conversation(id) ON DELETE CASCADE,
            root INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
            active INTEGER NOT NULL, agent TEXT NOT NULL,
            UNIQUE(root, agent)
        )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE UNIQUE INDEX chat_active ON chat_member(root) WHERE active = 1",
        )
        .await?;
        db.execute_unprepared(
            "CREATE TABLE chat_handoff (
            seq INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
            root INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
            source INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
            target INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
            source_end INTEGER NOT NULL, target_start INTEGER NOT NULL
        )",
        )
        .await?;
        db.execute_unprepared("CREATE INDEX chat_handoff_history ON chat_handoff(root,seq)")
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        for table in ["chat_handoff", "chat_member", "chat_receipt"] {
            manager
                .get_connection()
                .execute_unprepared(&format!("DROP TABLE {table}"))
                .await?;
        }
        Ok(())
    }
}
