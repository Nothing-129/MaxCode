use super::*;
use crate::db::service::conversation_service as conversations;
use crate::db::test_helpers::{fresh_in_memory_db, seed_folder};
use crate::models::AgentType;

#[tokio::test]
async fn restart_does_not_replay_or_reclassify_finished_turns() {
    use ConversationStatus::*;
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let folder = seed_folder(&db, "/tmp/turn-outcomes").await;
    let id = conversations::create(conn, folder, AgentType::Pi, None, None)
        .await
        .unwrap()
        .id;
    assert_eq!(get(conn, id).await.unwrap(), None);
    conversations::update_status(conn, id, InProgress)
        .await
        .unwrap();
    assert_eq!(reconcile(conn).await.unwrap(), 1);
    assert_eq!(reconcile(conn).await.unwrap(), 0);
    assert_eq!(get(conn, id).await.unwrap().as_deref(), Some("interrupted"));
    conversations::update_title(conn, id, "Renamed".into())
        .await
        .unwrap();
    assert_eq!(get(conn, id).await.unwrap().as_deref(), Some("interrupted"));
    conversations::update_status(conn, id, InProgress)
        .await
        .unwrap();
    assert_eq!(get(conn, id).await.unwrap().as_deref(), Some("running"));
    assert!(conversations::stop_running_turn(conn, id).await.unwrap());
    assert!(
        !conversations::update_status_if(conn, id, InProgress, Cancelled)
            .await
            .unwrap()
    );
    assert_eq!(get(conn, id).await.unwrap().as_deref(), Some("stopped"));
    conversations::update_status(conn, id, InProgress)
        .await
        .unwrap();
    assert!(
        conversations::update_status_if(conn, id, InProgress, Cancelled)
            .await
            .unwrap()
    );
    assert_eq!(
        get(conn, id).await.unwrap().as_deref(),
        Some("disconnected")
    );
    for (status, expected) in [(Cancelled, "failed"), (PendingReview, "completed")] {
        conversations::update_status(conn, id, InProgress)
            .await
            .unwrap();
        conversations::update_status(conn, id, status)
            .await
            .unwrap();
        assert!(!conversations::stop_running_turn(conn, id).await.unwrap());
        assert_eq!(reconcile(conn).await.unwrap(), 0);
        assert_eq!(get(conn, id).await.unwrap().as_deref(), Some(expected));
    }
}
