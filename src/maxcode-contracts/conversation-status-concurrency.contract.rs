use super::*;
use crate::commands::conversation_read::current;
use crate::db::entities::conversation::ConversationStatus::{Completed, InProgress, PendingReview};
use crate::db::test_helpers::{fresh_disk_db, fresh_in_memory_db, seed_conversation, seed_folder};

async fn row(conn: &DatabaseConnection, id: i32) -> conversation::Model {
    conversation::Entity::find_by_id(id)
        .one(conn)
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn simultaneous_prompts_and_completions_do_not_lose_or_duplicate_receipts() {
    // A shared file and multiple pooled connections reproduce the SQLite
    // snapshot upgrade race that a single in-memory connection hides.
    let folder = tempfile::tempdir().unwrap();
    let db = fresh_disk_db(folder.path()).await;
    let project = seed_folder(&db, "/parallel").await;
    let mut ids = Vec::new();
    for _ in 0..10 {
        ids.push(seed_conversation(&db, project, AgentType::Codex).await);
    }
    for revision in 1..=3 {
        for status in [InProgress, PendingReview] {
            let start = std::sync::Arc::new(tokio::sync::Barrier::new(ids.len() * 2));
            let mut writes = tokio::task::JoinSet::new();
            for &id in ids.iter().chain(&ids) {
                let start = start.clone();
                let conn = db.conn.clone();
                let status = status.clone();
                writes.spawn(async move {
                    start.wait().await;
                    update_status(&conn, id, status).await
                });
            }
            while let Some(outcome) = writes.join_next().await {
                outcome.unwrap().unwrap();
            }
            for &id in &ids {
                assert_eq!(row(&db.conn, id).await.status, status);
            }
        }
        for &id in &ids {
            let receipt = current(&db.conn, id.into()).await.unwrap();
            assert!(receipt.unread);
            assert_eq!(receipt.revision, revision);
        }
    }
}

#[tokio::test]
async fn failed_receipt_rolls_back_the_status_too() {
    let db = fresh_in_memory_db().await;
    let id = seed_conversation(&db, seed_folder(&db, "/rollback").await, AgentType::Codex).await;
    update_status(&db.conn, id, InProgress).await.unwrap();
    let before = row(&db.conn, id).await;
    db.conn
        .execute_unprepared(
            "CREATE TRIGGER fail_receipt BEFORE INSERT ON app_metadata
             WHEN NEW.key LIKE 'conversation_read:%'
             BEGIN SELECT RAISE(ABORT, 'fail receipt'); END",
        )
        .await
        .unwrap();
    assert!(update_status(&db.conn, id, PendingReview).await.is_err());
    assert_eq!(row(&db.conn, id).await, before);
}

#[tokio::test]
async fn manual_and_automatic_transitions_keep_their_distinct_side_effects() {
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let project = seed_folder(&db, "/manual").await;
    let parent = seed_conversation(&db, project, AgentType::Codex).await;
    let child = seed_conversation(&db, project, AgentType::Codex).await;
    let deleted = seed_conversation(&db, project, AgentType::Codex).await;
    conversation::Entity::update_many()
        .col_expr(conversation::Column::ParentId, Expr::value(parent))
        .filter(conversation::Column::Id.eq(child))
        .exec(conn)
        .await
        .unwrap();
    soft_delete(conn, deleted).await.unwrap();
    for id in [child, deleted] {
        update_status(conn, id, InProgress).await.unwrap();
        update_status(conn, id, PendingReview).await.unwrap();
        assert_eq!(current(conn, id.into()).await.unwrap().revision, 0);
        update_manual_status(conn, id, Completed).await.unwrap();
        let updated = row(conn, id).await;
        assert_eq!(updated.status, Completed);
        assert_eq!(updated.lab_settled_at, None);
    }
    update_manual_status(conn, parent, PendingReview)
        .await
        .unwrap();
    assert_eq!(current(conn, parent.into()).await.unwrap().revision, 0);
    update_status(conn, parent, Completed).await.unwrap();
    assert_eq!(row(conn, parent).await.lab_settled_at, None);
    update_manual_status(conn, parent, Completed).await.unwrap();
    let settled = row(conn, parent).await.lab_settled_at.unwrap();
    assert!(settled > 0);
    update_manual_status(conn, parent, Completed).await.unwrap();
    assert_eq!(row(conn, parent).await.lab_settled_at, Some(settled));
    for status in [InProgress, PendingReview, Completed] {
        assert!(matches!(
            update_status(conn, -1, status).await,
            Err(DbError::Migration(_))
        ));
    }
}
