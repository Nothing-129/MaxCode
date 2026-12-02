use super::*;
use crate::db::{
    entities::conversation::ConversationStatus,
    service::conversation_service,
    test_helpers::{seed_conversation, seed_folder},
};
use crate::models::AgentType;

#[tokio::test]
async fn conversation_timer_uses_only_the_current_automation_run() {
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let folder = seed_folder(&db, "/tmp/automation-conversation-timer").await;
    let id = seed_conversation(&db, folder, AgentType::Codex).await;
    let other_id = seed_conversation(&db, folder, AgentType::Codex).await;
    let automation = create(conn, draft("Scheduled chat", Some("0 0 * * *")))
        .await
        .unwrap();
    let previous = start_run(conn, automation.id, "schedule", None)
        .await
        .unwrap();
    attach_run_runtime(conn, previous.id, Some(id), None, None)
        .await
        .unwrap();
    settle_run(
        conn,
        previous.id,
        AutomationRunStatus::Succeeded,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    conversation_service::update_status(conn, id, ConversationStatus::InProgress)
        .await
        .unwrap();
    assert_eq!(
        conversation_service::get_by_id(conn, id)
            .await
            .unwrap()
            .automation_started_at,
        None
    );

    let current = start_run(conn, automation.id, "schedule", None)
        .await
        .unwrap();
    attach_run_runtime(conn, current.id, Some(id), None, None)
        .await
        .unwrap();
    let expected_start = current.started_at.unwrap();
    let summary = conversation_service::get_by_id(conn, id).await.unwrap();
    assert_eq!(summary.automation_started_at, Some(expected_start));
    let rows = conversation_service::list_all(conn, None, None, None, None, None, false)
        .await
        .unwrap();
    assert_eq!(
        rows.iter()
            .find(|row| row.id == id)
            .unwrap()
            .automation_started_at,
        Some(expected_start)
    );
    assert_eq!(
        rows.iter()
            .find(|row| row.id == other_id)
            .unwrap()
            .automation_started_at,
        None
    );

    // The conversation can finish before the automation engine settles its run.
    conversation_service::update_status(conn, id, ConversationStatus::PendingReview)
        .await
        .unwrap();
    assert_eq!(
        conversation_service::get_by_id(conn, id)
            .await
            .unwrap()
            .automation_started_at,
        None
    );
}
