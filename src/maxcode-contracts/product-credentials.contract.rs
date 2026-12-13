use super::*;

#[tokio::test]
async fn database_selects_only_known_accounts_channels_and_locally_owned_teams() {
    use sea_orm::ConnectionTrait;
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    crate::db::service::app_metadata_service::upsert_value(
        &db.conn,
        "github_accounts",
        r#"{"accounts":[{"id":"original","server_url":"https://github.com","username":"test","scopes":[],"is_default":true,"created_at":"2026-01-01"}]}"#,
    ).await.unwrap();
    db.conn.execute_unprepared(
        "INSERT INTO chat_channel(id,name,channel_type,enabled,config_json,daily_report_enabled,created_at,updated_at)
         VALUES(42,'old','test',0,'{}',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO maxcode_todo_team(id,name,is_local,self_id,member_token)
         VALUES('owner','a',1,'u','a'),('remote','b',0,'v','b');"
    ).await.unwrap();
    let mut keys = imported_credential_keys(&db.conn).await.unwrap();
    keys.sort();
    assert_eq!(
        keys,
        [
            "chat-channel:42",
            "github-token:original",
            "github-token:todo-minio:owner"
        ]
    );
}

#[test]
fn migrate_only_imported_keys_retry_denied_items_and_never_resurrect_signouts() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let mut keys = vec![
        token_key("account"),
        channel_token_key(2),
        token_key("todo-minio:team"),
    ];
    let mut writes = Vec::new();
    import_keys(
        data,
        &keys,
        |service, key| match (service, key) {
            ("maxcode", "chat-channel:2") => Ok(Some("new".into())),
            ("maxcode", _) => Ok(None),
            ("codeg", "github-token:account") => Ok(Some("old".into())),
            ("codeg", "github-token:todo-minio:team") => Err(()),
            _ => panic!("unrelated credential"),
        },
        |key, value| {
            writes.push((key.to_owned(), value.to_owned()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(writes, [(keys[0].clone(), "old".to_owned())]);
    keys.push(channel_token_key(3));
    import_keys(
        data,
        &keys,
        |service, key| {
            assert_eq!(key, keys[2]);
            Ok((service == "codeg").then(|| "retried".to_owned()))
        },
        |key, value| {
            writes.push((key.to_owned(), value.to_owned()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(writes[1], (keys[2].clone(), "retried".into()));
    import_keys(
        data,
        &keys,
        |_, _| panic!("must not reread after sign-out"),
        |_, _| unreachable!(),
    )
    .unwrap();
}
