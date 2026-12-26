use super::*;
use crate::{db::test_helpers::*, models::AgentType};

#[tokio::test]
async fn confirmed_receipt_and_queue_removal_survive_lost_http_reply_and_restart() {
    let temp = tempfile::tempdir().unwrap();
    let db = fresh_disk_db(temp.path()).await;
    let folder = seed_folder(&db, "/demo").await;
    let conv = seed_conversation(&db, folder, AgentType::Codex).await;
    db.conn.execute_raw(sql("INSERT INTO conversation_message_queue(conversation_id,id,position,payload,attempt) VALUES(?,'one',0,'{}','ticket')",vec![conv.into()])).await.unwrap();
    let mut r = Receipt {
        conv,
        id: "one".into(),
        attempt: Some("stale".into()),
        digest: "payload".into(),
    };
    assert!(r.reserve(&db.conn).await.is_err());
    r.attempt = Some("ticket".into());
    assert!(r.reserve(&db.conn).await.unwrap());
    assert!(r.reserve(&db.conn).await.is_err());
    r.finish(&db.conn, true).await.unwrap();
    db.conn.close().await.unwrap();
    let reopened = sea_orm::Database::connect(format!(
        "sqlite:{}",
        temp.path().join("source.db").display()
    ))
    .await
    .unwrap();
    assert!(!r.reserve(&reopened).await.unwrap());
    assert!(reopened
        .query_one_raw(sql(
            "SELECT 1 FROM conversation_message_queue WHERE payload IS NOT NULL",
            vec![]
        ))
        .await
        .unwrap()
        .is_none());
    r.digest = "different".into();
    assert!(r.reserve(&reopened).await.is_err());
}

#[tokio::test]
async fn only_one_dispatch_and_only_a_known_rejection_allows_retry() {
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/demo").await;
    let conv = seed_conversation(&db, folder, AgentType::Pi).await;
    let r = Receipt {
        conv,
        id: "one".into(),
        attempt: None,
        digest: "body".into(),
    };
    let (a, b) = tokio::join!(r.reserve(&db.conn), r.reserve(&db.conn));
    assert_ne!(matches!(a, Ok(true)), matches!(b, Ok(true)));
    r.finish(&db.conn, false).await.unwrap();
    assert!(r.reserve(&db.conn).await.unwrap());
    r.finish(&db.conn, true).await.unwrap();
    assert!(!r.reserve(&db.conn).await.unwrap());
}

#[tokio::test]
async fn delayed_ack_clears_blocked_draft_but_never_overwrites_another_edit() {
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/project").await;
    let conv = seed_conversation(&db, folder, AgentType::ClaudeCode).await;
    for (id, edited) in [("blocked", false), ("editing", true)] {
        let receipt = Receipt {
            conv,
            id: id.into(),
            attempt: Some("ticket".into()),
            digest: "body".into(),
        };
        db.conn.execute_raw(sql(
            "INSERT INTO conversation_message_queue(conversation_id,id,position,payload,attempt)
             VALUES(?,?,0,'{}','ticket')",
            receipt.key(),
        )).await.unwrap();
        assert!(receipt.reserve(&db.conn).await.unwrap());
        let mut args = vec![if edited { Some("editor") } else { None }.into()];
        args.extend(receipt.key());
        db.conn
            .execute_raw(sql(
                r#"UPDATE conversation_message_queue SET attempt=?,payload='{"flushBlocked":true}'
               WHERE conversation_id=? AND id=?"#,
                args,
            ))
            .await
            .unwrap();
        receipt.finish(&db.conn, true).await.unwrap();
        let remaining=db.conn.query_one_raw(sql(
            "SELECT 1 FROM conversation_message_queue WHERE conversation_id=? AND id=? AND payload IS NOT NULL",
            receipt.key(),
        )).await.unwrap().is_some();
        assert_eq!(remaining, edited);
    }
}
