use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let conn = manager.get_connection();
        conn.execute_unprepared("DROP TABLE IF EXISTS opened_tab")
            .await?;
        conn.execute_unprepared("DELETE FROM app_metadata WHERE key = 'opened_tabs_version'")
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        super::m20260420_000001_opened_tabs::Migration
            .up(manager)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm_migration::sea_orm::{Database, DbBackend, Statement};

    #[tokio::test]
    async fn removes_only_the_obsolete_list_from_an_existing_workspace() -> Result<(), DbErr> {
        let conn = Database::connect("sqlite::memory:").await?;
        let manager = SchemaManager::new(&conn);
        for statement in [
            "CREATE TABLE folder (id INTEGER PRIMARY KEY)",
            "CREATE TABLE conversation (id INTEGER PRIMARY KEY, title TEXT, pinned_at TEXT)",
            "CREATE TABLE app_metadata (key TEXT PRIMARY KEY, value TEXT)",
            "INSERT INTO folder VALUES (1)",
            "INSERT INTO conversation VALUES (7, 'Saved conversation', '2026-01-01')",
            "INSERT INTO app_metadata VALUES ('opened_tabs_version', '80'), ('keep', 'yes')",
        ] {
            conn.execute_unprepared(statement).await?;
        }
        Migration.down(&manager).await?;
        conn.execute_unprepared("INSERT INTO opened_tab (folder_id, conversation_id, agent_type, position, created_at, updated_at) VALUES (1, 7, 'codex', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").await?;
        Migration.up(&manager).await?;
        assert!(!manager.has_table("opened_tab").await?);
        let row = conn.query_one_raw(Statement::from_string(DbBackend::Sqlite,
            "SELECT title, pinned_at, (SELECT group_concat(key) FROM app_metadata) AS keys FROM conversation WHERE id = 7"
        )).await?.expect("conversation survives upgrade");
        assert_eq!(row.try_get::<String>("", "title")?, "Saved conversation");
        assert_eq!(row.try_get::<String>("", "pinned_at")?, "2026-01-01");
        assert_eq!(row.try_get::<String>("", "keys")?, "keep");
        Ok(())
    }
}
