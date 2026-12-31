use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::TransactionTrait;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        rebuild(manager, true).await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        rebuild(manager, false).await
    }
}

async fn rebuild(manager: &SchemaManager<'_>, scoped: bool) -> Result<(), DbErr> {
    // SQLite cannot drop UNIQUE(root, agent) in place. Pin existing native
    // sessions to their own folders. A lossy downgrade fails atomically.
    let tx = manager.get_connection().begin().await?;
    let (constraint, columns) = if scoped {
        (
            "folder_id INTEGER NOT NULL, UNIQUE(root, agent, folder_id)",
            ", (SELECT c.folder_id FROM conversation c WHERE c.id=m.conversation_id)",
        )
    } else {
        ("UNIQUE(root, agent)", "")
    };
    tx.execute_unprepared(&format!(
        "CREATE TABLE chat_member_next (
            conversation_id INTEGER PRIMARY KEY REFERENCES conversation(id) ON DELETE CASCADE,
            root INTEGER NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
            active INTEGER NOT NULL, agent TEXT NOT NULL, {constraint}
        )"
    ))
    .await?;
    tx.execute_unprepared(&format!(
        "INSERT INTO chat_member_next
         SELECT m.conversation_id,m.root,m.active,m.agent{columns} FROM chat_member m"
    ))
    .await?;
    tx.execute_unprepared("DROP TABLE chat_member").await?;
    tx.execute_unprepared("ALTER TABLE chat_member_next RENAME TO chat_member").await?;
    tx.execute_unprepared("CREATE UNIQUE INDEX chat_active ON chat_member(root) WHERE active=1")
        .await?;
    tx.commit().await
}
