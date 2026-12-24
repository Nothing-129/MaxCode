use super::*;
use crate::{commands::prediction_settings, db::test_helpers::*, models::AgentType};
use serde_json::json;

async fn profile(db: &DatabaseConnection) -> PredictionConfig {
    prediction_settings::save(db, serde_json::from_value(json!({"enabled":true,"config":{
        "baseUrl":"https://example.invalid/v1","apiKey":"fixture","model":"reply","prompt":"next"
    }})).unwrap()).await.unwrap();
    prediction_settings::runtime(db).await.unwrap().unwrap()
}

#[tokio::test]
async fn disk_reopen_restores_only_latest_three_and_rejects_late_results() {
    let dir = tempfile::tempdir().unwrap();
    let cid = {
        let db = fresh_disk_db(dir.path()).await;
        let folder = seed_folder(&db, "/example").await;
        let cid = seed_conversation(&db, folder, AgentType::Pi).await;
        let mut config = profile(&db.conn).await;
        begin(&db.conn, cid, Some(&mut config)).await;
        let old = config.reply_ticket.take().unwrap();
        old.fill("sid", &["old".into()]).await.unwrap();
        begin(&db.conn, cid, Some(&mut config)).await;
        assert!(load(&db.conn, cid, "sid").await.unwrap().is_none());
        let ticket = config.reply_ticket.take().unwrap();
        ticket
            .fill("sid", &["a".into(), "b".into(), "c".into(), "d".into()])
            .await
            .unwrap();
        old.fill("sid", &["late".into()]).await.unwrap();
        cid
    };
    let db = fresh_disk_db(dir.path()).await;
    assert!(load(&db.conn, cid, "other").await.unwrap().is_none());
    let mut s = SessionState::new("new".into(), AgentType::Pi, None, "web".into(), None);
    s.model_config_conversation_id = Some(cid);
    s.apply_event(&AcpEvent::SessionStarted {
        session_id: "sid".into(),
    });
    let state = Arc::new(RwLock::new(s));
    restore(&db.conn, &state, &EventEmitter::Noop).await;
    let snap = state.read().await.to_snapshot();
    assert_eq!(snap.prompt_suggestions, ["a", "b", "c"]);
    assert_eq!(snap.prompt_suggestion.as_deref(), Some("a"));
    begin(&db.conn, cid, None).await;
    assert!(load(&db.conn, cid, "sid").await.unwrap().is_none());
}

#[tokio::test]
async fn cache_expires_evicts_and_follows_conversation_deletion() {
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/example").await;
    let mut config = profile(&db.conn).await;
    let mut ids = vec![];
    for _ in 0..1001 {
        let id = seed_conversation(&db, folder, AgentType::Codex).await;
        begin(&db.conn, id, Some(&mut config)).await;
        ids.push(id);
    }
    let conn = &db.conn;
    let count = |sql: &'static str| async move {
        conn
            .query_one_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .unwrap()
            .unwrap()
            .try_get_by_index::<i64>(0)
            .unwrap()
    };
    assert_eq!(count("SELECT count(*) FROM reply_cache").await, 1000);
    assert_eq!(
        count("SELECT min(conversation_id) FROM reply_cache").await,
        i64::from(ids[1])
    );
    let last = ids[1000];
    config
        .reply_ticket
        .take()
        .unwrap()
        .fill("sid", &["test".into()])
        .await
        .unwrap();
    db.conn
        .execute_unprepared("UPDATE reply_cache SET touched=1")
        .await
        .unwrap();
    assert!(load(&db.conn, last, "sid").await.unwrap().is_none());
    begin(&db.conn, last, Some(&mut config)).await;
    assert_eq!(count("SELECT count(*) FROM reply_cache").await, 1);
    db.conn
        .execute_unprepared("UPDATE conversation SET deleted_at=CURRENT_TIMESTAMP")
        .await
        .unwrap();
    assert_eq!(count("SELECT count(*) FROM reply_cache").await, 0);
}
