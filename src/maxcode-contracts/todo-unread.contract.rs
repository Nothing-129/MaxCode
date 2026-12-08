use super::*;
use axum::{body::Body, http::Request, Router};
use futures_util::StreamExt;
use serde_json::{json, Value as JsonValue};
use std::sync::Arc;
use tower::ServiceExt;

fn router(db: crate::db::AppDatabase, dir: &std::path::Path) -> Router {
    crate::web::router::build_router(
        Arc::new(crate::app_state::AppState::new_for_test(
            db,
            dir.to_path_buf(),
        )),
        "unread-contract".into(),
        dir.to_path_buf(),
        Arc::new(crate::web::shutdown::ShutdownSignal::new()),
    )
}

async fn post(app: &Router, command: &str, body: JsonValue) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::post(format!("/api/{command}"))
                .header("Authorization", "Bearer unread-contract")
                .header("Content-Type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn json_call(app: &Router, command: &str, body: JsonValue) -> JsonValue {
    let response = post(app, command, body).await;
    let status = response.status();
    let data = axum::body::to_bytes(response.into_body(), 128 * 1024)
        .await
        .unwrap();
    assert!(status.is_success(), "{command}: {status} {data:?}");
    serde_json::from_slice(&data).unwrap()
}

#[tokio::test]
async fn only_todos_waiting_for_me_are_unread_across_clients_and_pagination() {
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let desktop = router(db, dir.path());
    let mobile = desktop.clone();
    let mut created = Vec::new();
    for (title, action) in [
        ("First", None),
        ("Second", None),
        ("Unclaimed", None),
        ("Pending verification", Some("complete")),
        ("Completed", Some("finish")),
        ("Older completed", Some("finish")),
    ] {
        let assignee = (title != "Unclaimed").then_some("personal");
        let state = json_call(
            &desktop,
            "todo_call",
            json!({"action":"create", "title":title, "content":"Review", "assignee_id":assignee}),
        )
        .await;
        let item = state["todos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["title"] == title)
            .unwrap();
        created.push(item["id"].clone());
        assert_eq!(item["unread"], assignee.is_some());
        if let Some(action) = action {
            json_call(
                &desktop,
                "todo_call",
                json!({"action":action, "id":item["id"], "revision":item["revision"]}),
            )
            .await;
        }
    }
    let scope = json!({"scope_id":"personal"});
    let origin = json!({"scope_id":"personal", "todo_id":created[0]});
    let read_only = json_call(
        &mobile,
        "todo_origin_call",
        json!({"action":"get", "origin":origin}),
    )
    .await;
    assert_eq!(read_only["todo"]["unread"], true);
    for page in [1, 2] {
        let state = json_call(
            &mobile,
            "todo_call",
            json!({"action":"state", "completed_page":page, "completed_page_size":1}),
        )
        .await;
        assert_eq!(state["completed_pagination"]["page"], page);
        let todos = state["todos"].as_array().unwrap();
        assert_eq!(todos.len(), 5);
        for item in todos {
            assert_eq!(item["unread"], created[..2].contains(&item["id"]));
        }
    }
    for id in &created[2..] {
        let excluded = json_call(
            &mobile,
            "todo_origin_call",
            json!({"action":"get", "origin":{"scope_id":"personal", "todo_id":id}}),
        )
        .await;
        assert_eq!(excluded["todo"]["unread"], false);
    }
    assert_eq!(
        json_call(&mobile, "todo_unread_count", scope.clone()).await["count"],
        2
    );
    for _ in 0..2 {
        let opened = json_call(
            &desktop,
            "todo_origin_call",
            json!({"action":"mark_read", "origin":origin}),
        )
        .await;
        assert_eq!(opened["todo"]["unread"], false);
        for field in ["status", "revision", "updated_at", "completed_at"] {
            assert_eq!(opened["todo"][field], read_only["todo"][field]);
        }
    }
    assert_eq!(
        json_call(&mobile, "todo_unread_count", scope.clone()).await["count"],
        1
    );
    let synced = json_call(
        &mobile,
        "todo_origin_call",
        json!({"action":"get", "origin":origin}),
    )
    .await;
    assert_eq!(synced["todo"]["unread"], false);
    let second = json!({"scope_id":"personal", "todo_id":created[1]});
    let unread = json_call(
        &mobile,
        "todo_origin_call",
        json!({"action":"get", "origin":second}),
    )
    .await;
    assert_eq!(unread["todo"]["unread"], true);
    json_call(
        &mobile,
        "todo_origin_call",
        json!({"action":"delete", "origin":second, "revision":unread["todo"]["revision"]}),
    )
    .await;
    assert_eq!(
        json_call(&desktop, "todo_unread_count", scope).await["count"],
        0
    );

    let unclaimed = json!({"scope_id":"personal", "todo_id":created[2]});
    let opened = json_call(
        &mobile,
        "todo_origin_call",
        json!({"action":"mark_read", "origin":unclaimed}),
    )
    .await;
    assert_eq!(opened["todo"]["unread"], false);
    let claimed = json_call(
        &desktop,
        "todo_origin_call",
        json!({"action":"claim", "origin":unclaimed, "revision":opened["todo"]["revision"]}),
    )
    .await;
    assert_eq!(claimed["todo"]["unread"], true);
}

#[tokio::test]
async fn a_joined_team_syncs_reads_on_its_host_without_marking_for_other_members() {
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let team = new_id();
    let owner = new_id();
    let reader = new_id();
    let owner_token = new_id();
    let reader_token = new_id();
    execute(&db.conn, "INSERT INTO maxcode_todo_team (id,name,is_local,self_id,member_token) VALUES (?,'Team',1,?,?)", vec![team.clone().into(), owner.clone().into(), owner_token.into()]).await.unwrap();
    execute(
        &db.conn,
        "INSERT INTO maxcode_todo_member (id,team_id,name,avatar,token) VALUES (?,?,'Reader','',?)",
        vec![
            reader.clone().into(),
            team.clone().into(),
            reader_token.clone().into(),
        ],
    )
    .await
    .unwrap();
    let todo = new_id();
    let owner_todo = new_id();
    for (id, assignee) in [(&todo, &reader), (&owner_todo, &owner)] {
        execute(
            &db.conn,
            "INSERT INTO maxcode_todo_item
             (id,scope_id,title,content,status,assignee_id,creator_id,created_at,updated_at)
             VALUES (?,?,'Review','Details','claimed',?,?,'now','now')",
            vec![
                id.as_str().into(),
                team.clone().into(),
                assignee.as_str().into(),
                owner.as_str().into(),
            ],
        )
        .await
        .unwrap();
    }
    let host = router(db, dir.path());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host_url = format!("http://{}", listener.local_addr().unwrap());
    let host_server = host.clone();
    let serving = tokio::spawn(async move { axum::serve(listener, host_server).await.unwrap() });
    let joined_db = crate::db::test_helpers::fresh_in_memory_db().await;
    execute(&joined_db.conn, "INSERT INTO maxcode_todo_team (id,name,url,is_local,self_id,member_token) VALUES (?,'Team',?,0,?,?)", vec![team.clone().into(), host_url.into(), reader.into(), reader_token.clone().into()]).await.unwrap();
    let joined = router(joined_db, dir.path());
    let scope = json!({"scope_id":team});
    let origin = json!({"scope_id":team, "todo_id":todo});
    let mut stream = post(&joined, "todo_team_events", json!({"team_id":team}))
        .await
        .into_body()
        .into_data_stream();
    async fn next_refresh(
        stream: &mut (impl futures_util::Stream<Item = Result<axum::body::Bytes, axum::Error>> + Unpin),
    ) {
        let data = tokio::time::timeout(std::time::Duration::from_secs(2), stream.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(String::from_utf8_lossy(&data).contains("data: refresh"));
    }
    next_refresh(&mut stream).await;
    assert_eq!(
        json_call(&joined, "todo_unread_count", scope.clone()).await["count"],
        1
    );
    let state = json_call(
        &joined,
        "todo_call",
        json!({"action":"set_mode", "mode":"team", "team_id":team}),
    )
    .await;
    let todos = state["todos"].as_array().unwrap();
    assert_eq!(todos.len(), 2);
    for item in todos {
        assert_eq!(item["unread"], item["id"] == todo);
    }
    let opened = json_call(
        &joined,
        "todo_origin_call",
        json!({"action":"mark_read", "origin":origin}),
    )
    .await;
    assert_eq!(opened["todo"]["unread"], false);
    next_refresh(&mut stream).await;
    assert_eq!(
        json_call(&joined, "todo_unread_count", scope.clone()).await["count"],
        0
    );
    assert_eq!(
        json_call(
            &host,
            "team_todo_unread_count",
            json!({"token":reader_token})
        )
        .await["count"],
        0
    );
    assert_eq!(
        json_call(&host, "todo_unread_count", scope.clone()).await["count"],
        1
    );
    let owner_item = json_call(
        &host,
        "todo_origin_call",
        json!({"action":"get", "origin":{"scope_id":team, "todo_id":owner_todo}}),
    )
    .await;
    assert_eq!(owner_item["todo"]["unread"], true);
    let rejected = post(&host, "team_todo_unread_count", json!({"token":new_id()})).await;
    assert_eq!(rejected.status(), axum::http::StatusCode::FORBIDDEN);
    serving.abort();
}
