use super::*;
use crate::db::test_helpers::{fresh_disk_db, seed_conversation, seed_folder};
use crate::models::agent::AgentType;
use sea_orm::Database;
use serde_json::{json, Value as JsonValue};

async fn op(db: &DatabaseConnection, conv: i32, op: JsonValue) -> Snapshot {
    apply(
        db,
        Request {
            conversation_id: conv,
            operation: serde_json::from_value(op).unwrap(),
        },
    )
    .await
    .unwrap()
}

fn add(id: &str) -> JsonValue {
    json!({"type":"add","front":false,"item":{"id":id,"modeId":"plan","adoptSendTimeMode":true,
        "submittedAt":"2026-12-04T09:00:00Z",
        "draft":{"displayText":id,"blocks":[{"type":"text","text":id},{"type":"image","data":"abcd","mime_type":"image/png","uri":null}]}}})
}

fn claim(id: &str, attempt: &str) -> JsonValue {
    json!({"type":"claim","id":id,"attempt":attempt,"manual":false})
}

#[tokio::test]
async fn reconnect_does_not_restore_a_direct_message_with_a_confirmed_receipt() {
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/work").await;
    let conv = seed_conversation(&db, folder, AgentType::Codex).await;
    db.conn.execute_raw(sql(
        "INSERT INTO chat_receipt(conversation_id,message_id,fingerprint,accepted) VALUES(?,'direct','body',1)",
        vec![conv.into()],
    )).await.unwrap();
    let mut recovery = add("direct");
    recovery["item"]["flushBlocked"] = json!(true);
    let snapshot = op(&db.conn, conv, recovery).await;
    assert!(!snapshot.applied);
    assert!(snapshot.items.is_empty());
    assert!(op(&db.conn, conv, add("next")).await.applied);
}

#[tokio::test]
async fn another_client_restores_the_queue_after_reopen_and_only_one_client_can_deliver() {
    let dir = tempfile::tempdir().unwrap();
    let db = fresh_disk_db(dir.path()).await;
    let folder = seed_folder(&db, "/work").await;
    let conv = seed_conversation(&db, folder, AgentType::Codex).await;
    let other = seed_conversation(&db, folder, AgentType::Codex).await;
    for id in ["first", "second"] {
        assert!(op(&db.conn, conv, add(id)).await.applied);
    }
    db.conn.close().await.unwrap();

    let url = format!("sqlite:{}", dir.path().join("source.db").display());
    let phone = Database::connect(&url).await.unwrap();
    let desktop = Database::connect(&url).await.unwrap();
    let read = op(&phone, conv, json!({"type":"read"})).await;
    assert_eq!(read.items.len(), 2);
    assert_eq!(
        serde_json::to_value(&read.items[0].item).unwrap(),
        add("first")["item"]
    );
    assert!(op(&phone, other, json!({"type":"read"}))
        .await
        .items
        .is_empty());
    let (a, b) = tokio::join!(
        op(&phone, conv, claim("first", "a")),
        op(&desktop, conv, claim("first", "b"))
    );
    assert_ne!(a.applied, b.applied);
    let attempt = if a.applied { "a" } else { "b" };
    let interrupted = op(&desktop, conv, json!({"type":"read"})).await;
    assert_eq!(interrupted.items[0].attempt.as_deref(), Some(attempt));
    assert_eq!(interrupted.items[0].item.draft.blocks.len(), 2);
    assert!(!op(&desktop, conv, claim("second", "later")).await.applied);
    assert!(
        !op(
            &phone,
            conv,
            json!({"type":"settle","id":"first","attempt":"stale","outcome":"delivered"})
        )
        .await
        .applied
    );
    assert!(
        op(
            &phone,
            conv,
            json!({"type":"settle","id":"first","attempt":attempt,"outcome":"retry"})
        )
        .await
        .applied
    );
    assert!(op(&desktop, conv, claim("first", "retry")).await.applied);
    let sent = op(
        &desktop,
        conv,
        json!({"type":"settle","id":"first","attempt":"retry","outcome":"delivered"}),
    )
    .await;
    assert_eq!(sent.items.len(), 1);
    assert!(!op(&phone, conv, add("first")).await.applied);
    assert_eq!(sent.items[0].item.id, "second");
}

#[tokio::test]
async fn edit_remove_and_reorder_preserve_pending_work_and_reject_stale_changes() {
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/work").await;
    let conv = seed_conversation(&db, folder, AgentType::Codex).await;
    for id in ["a", "b"] {
        op(&db.conn, conv, add(id)).await;
    }
    assert!(
        op(&db.conn, conv, json!({"type":"reorder","ids":["b","a"]}))
            .await
            .applied
    );
    assert!(!op(&db.conn, conv, claim("a", "x")).await.applied);
    assert!(op(&db.conn, conv, claim("b", "x")).await.applied);
    assert!(
        !op(&db.conn, conv, json!({"type":"remove","id":"b"}))
            .await
            .applied
    );
    assert!(
        !op(
            &db.conn,
            conv,
            json!({"type":"reserveEdit", "id":"b", "attempt":"edit"})
        )
        .await
        .applied
    );
    assert!(
        !op(
            &db.conn,
            conv,
            json!({"type":"claim", "id":"b", "attempt":"manual", "manual":true})
        )
        .await
        .applied
    );
    let blocked = op(
        &db.conn,
        conv,
        json!({"type":"settle","id":"b","attempt":"x","outcome":"blocked"}),
    )
    .await;
    assert!(blocked.items[0].item.flush_blocked);
    assert!(!op(&db.conn, conv, claim("b", "y")).await.applied);
    assert!(
        op(
            &db.conn,
            conv,
            json!({"type":"reserveEdit","id":"b","attempt":"edit"})
        )
        .await
        .applied
    );
    assert!(!op(&db.conn, conv, claim("b", "duplicate")).await.applied);
    let revised = json!({"displayText":"edited","blocks":[{"type":"text","text":"edited"}]});
    let edited = op(
        &db.conn,
        conv,
        json!({"type":"edit","id":"b","draft":revised,"attempt":"edit"}),
    )
    .await;
    assert!(!edited.items[0].item.flush_blocked);
    assert_eq!(edited.items[0].item.draft.display_text, "edited");
    assert!(
        op(&db.conn, conv, json!({"type":"remove","id":"b"}))
            .await
            .applied
    );
    assert!(
        !op(&db.conn, conv, json!({"type":"reorder","ids":["b","a"]}))
            .await
            .applied
    );
}
