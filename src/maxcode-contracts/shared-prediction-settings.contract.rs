use super::*;
use crate::db::test_helpers::fresh_in_memory_db;
use serde_json::{json, Value};

fn update(value: Value) -> Update {
    serde_json::from_value(value).unwrap()
}

#[tokio::test]
async fn shared_profile_is_redacted_versioned_and_scoped_to_one_server() {
    let db = fresh_in_memory_db().await;
    let other = fresh_in_memory_db().await;
    let conn = &db.conn;
    assert!(get(conn).await.unwrap().is_none());
    let draft = json!({"baseUrl":"https://example.invalid/v1","apiKey":"private-key","model":"reply","prompt":"next","headers":{"X-Key":"private-header"},"params":{"temperature":0.1}});
    let first = save(conn, update(json!({"config":draft,"enabled":true})))
        .await
        .unwrap();
    assert!(get(&other.conn).await.unwrap().is_none());
    let public = serde_json::to_value(get(conn).await.unwrap()).unwrap();
    assert_eq!(public["apiKeyConfigured"], true);
    assert_eq!(public["headers"]["X-Key"], "");
    assert!(!public.to_string().contains("private-"));
    assert_eq!(public["params"]["temperature"], 0.1);
    let admitted = runtime(conn).await.unwrap().unwrap();
    assert!(is_current(&admitted).await);
    assert!(save(conn, update(json!({"config":draft}))).await.is_err());
    let off = save(
        conn,
        update(json!({"revision":first.revision,"enabled":false})),
    )
    .await
    .unwrap();
    assert!(runtime(conn).await.unwrap().is_none());
    assert!(!is_current(&admitted).await);
    assert!(save(
        conn,
        update(json!({"revision":first.revision,"enabled":true}))
    )
    .await
    .is_err());
    let mut edited = public;
    edited["model"] = json!("changed");
    let saved = save(
        conn,
        update(json!({"revision":off.revision,"enabled":true,"config":edited})),
    )
    .await
    .unwrap();
    let active = runtime(conn).await.unwrap().unwrap();
    assert_eq!(active.api_key, "private-key");
    assert_eq!(active.headers["X-Key"], "private-header");
    assert_eq!(active.model, "changed");
    assert!(!is_current(&admitted).await);
    let cleared = merge(
        load(conn).await.unwrap(),
        update(json!({"revision":saved.revision,"config":edited,"clearApiKey":true})),
    )
    .unwrap();
    assert!(cleared.config.api_key.is_empty());
    edited["baseUrl"] = json!("https://other.invalid/v1");
    let test_only = merge(
        load(conn).await.unwrap(),
        update(json!({"revision":saved.revision,"config":edited})),
    )
    .unwrap();
    assert!(test_only.config.api_key.is_empty());
    assert!(test_only.config.headers["X-Key"].is_empty());
    assert_eq!(runtime(conn).await.unwrap().unwrap().api_key, "private-key");
}
