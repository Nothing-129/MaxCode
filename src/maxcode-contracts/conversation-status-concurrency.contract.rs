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

#[tokio::test]
async fn accepted_message_reopens_settled_conversation_and_broadcasts_the_row() {
    use crate::acp::{manager::ConnectionManager, types::PromptInputBlock};
    use crate::web::event_bridge::{EventEmitter, WebEventBroadcaster, CONVERSATION_CHANGED_EVENT};
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/settled").await;
    let id = seed_conversation(&db, folder, AgentType::Codex).await;
    update_title(&db.conn, id, "Keep this title".into())
        .await
        .unwrap();
    update_pin(&db.conn, id, true).await.unwrap();
    update_lab_settlement(&db.conn, id, 100, false)
        .await
        .unwrap();
    let manager = ConnectionManager::new();
    let bus = std::sync::Arc::new(WebEventBroadcaster::new());
    let mut events = bus.subscribe();
    for (conn, accepted) in [("closed", false), ("live", true)] {
        let receiver = manager
            .insert_test_connection_live(
                conn,
                AgentType::Codex,
                Some("/settled".into()),
                EventEmitter::test_web_only(bus.clone()),
            )
            .await;
        let _keep = accepted.then_some(receiver);
        assert_eq!(row(&db.conn, id).await.lab_settled_at, Some(100));
        let result = manager
            .send_prompt_linked(
                &db,
                conn,
                vec![PromptInputBlock::Text {
                    text: "continue".into(),
                }],
                Some(folder),
                Some(id),
                None,
            )
            .await;
        assert_eq!(result.is_ok(), accepted, "{result:?}");
    }
    let saved = row(&db.conn, id).await;
    assert_eq!(saved.lab_settled_at, Some(0));
    assert!(saved.pinned_at.is_some());
    assert_eq!(saved.title.as_deref(), Some("Keep this title"));
    assert_eq!(
        settled_page(&db.conn, 0, 0, None, None)
            .await
            .unwrap()
            .total,
        0
    );
    assert!(std::iter::from_fn(|| events.try_recv().ok()).any(|e| {
        e.channel == CONVERSATION_CHANGED_EVENT
            && e.payload["summary"]["id"] == id
            && e.payload["summary"]["lab_settled_at"] == 0
    }));
    update_lab_settlement(&db.conn, id, 100, true)
        .await
        .unwrap();
    assert_eq!(row(&db.conn, id).await.lab_settled_at, Some(0));
}

#[tokio::test]
async fn new_reply_reopens_chat_but_replayed_completion_and_rename_do_not() {
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let folder = seed_folder(&db, "/settled-reply").await;
    let id = create_chat(conn, folder, AgentType::Codex, None, None)
        .await
        .unwrap()
        .id;
    update_manual_status(conn, id, Completed).await.unwrap();
    update_status(conn, id, PendingReview).await.unwrap();
    assert_eq!(row(conn, id).await.lab_settled_at, Some(0));
    assert!(current(conn, id.into()).await.unwrap().unread);
    update_lab_settlement(conn, id, 200, false).await.unwrap();
    update_status(conn, id, PendingReview).await.unwrap();
    update_title(conn, id, "Renamed".into()).await.unwrap();
    assert_eq!(row(conn, id).await.lab_settled_at, Some(200));
    assert_eq!(current(conn, id.into()).await.unwrap().revision, 1);
}

#[tokio::test]
async fn external_messages_must_be_newer_than_settlement_and_increase_the_count() {
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let id = seed_conversation(
        &db,
        seed_folder(&db, "/settled-import").await,
        AgentType::Codex,
    )
    .await;
    let start = row(conn, id).await.updated_at;
    let at = |n| start + chrono::Duration::seconds(n);
    let settled = at(2).timestamp_millis();
    update_lab_settlement(conn, id, settled, false)
        .await
        .unwrap();
    for (n, count, expected) in [(1, 3, settled), (3, 3, settled), (4, 4, 0)] {
        refresh_external_activity(conn, id, at(n), count)
            .await
            .unwrap();
        assert_eq!(row(conn, id).await.lab_settled_at, Some(expected));
    }
}

#[tokio::test]
async fn proactive_reply_reopens_a_settled_pending_row_once_without_a_user_prompt() {
    use crate::acp::{
        lifecycle::handle_event,
        manager::ConnectionManager,
        types::{AcpEvent, EventEnvelope, TurnCompletionOrigin},
    };
    use crate::web::event_bridge::EventEmitter;
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let id = seed_conversation(
        &db,
        seed_folder(&db, "/settled-proactive").await,
        AgentType::Codex,
    )
    .await;
    update_status(conn, id, PendingReview).await.unwrap();
    update_lab_settlement(conn, id, 100, false).await.unwrap();
    let manager = ConnectionManager::new();
    manager
        .insert_test_connection("active", AgentType::Codex, None, EventEmitter::Noop)
        .await;
    manager
        .get_state("active")
        .await
        .unwrap()
        .write()
        .await
        .conversation_id = Some(id);
    let reply = EventEnvelope {
        seq: 42,
        connection_id: "active".into(),
        payload: AcpEvent::TurnComplete {
            origin: TurnCompletionOrigin::AgentInitiated,
            session_id: "old".into(),
            agent_type: "codex".into(),
            stop_reason: "end_turn".into(),
        },
    };
    for _ in 0..2 {
        handle_event(conn, &manager, &reply, None).await.unwrap();
        assert_eq!(row(conn, id).await.lab_settled_at, Some(0));
        assert_eq!(current(conn, id.into()).await.unwrap().revision, 2);
    }
}
