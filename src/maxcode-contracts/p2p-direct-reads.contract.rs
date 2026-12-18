use super::*;
use axum::{routing::post, Router};
use std::net::Ipv4Addr;
use tower::ServiceExt;

#[tokio::test]
async fn p2p_requires_auth_is_opt_in_and_only_diverts_large_reads() {
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    let router = crate::web::router::build_router(
        state.clone(),
        "test-token".into(),
        dir.path().into(),
        state.web_server_state.shutdown_signal(),
    );
    let call = |path: &str, token: &str, body: &str| {
        router.clone().oneshot(
            Request::post(format!("/api/{path}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap(),
        )
    };
    assert_eq!(
        call("p2p_offer", "wrong", "{}").await.unwrap().status(),
        401
    );
    assert_eq!(
        call("p2p_offer", "test-token", r#"{"sdp":""}"#)
            .await
            .unwrap()
            .status(),
        204
    );
    assert!(!call("set_p2p_port", "test-token", r#"{"port":80}"#)
        .await
        .unwrap()
        .status()
        .is_success());
    let udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = udp.local_addr().unwrap().port();
    let setting = format!(r#"{{"port":{port}}}"#);
    assert!(!call("set_p2p_port", "test-token", &setting)
        .await
        .unwrap()
        .status()
        .is_success());
    drop(udp);
    assert_eq!(
        call("set_p2p_port", "test-token", &setting)
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(super::port(&state.db.conn).await.unwrap(), Some(port));
    assert_eq!(
        call("p2p_offer", "test-token", r#"{"sdp":"not SDP"}"#)
            .await
            .unwrap()
            .status(),
        400
    );
    let (tx, mut rx) = mpsc::channel(1);
    let task = tokio::spawn(async move {
        while let Some(Command::Transfer(_, t, ack)) = rx.recv().await {
            assert_eq!(t.bytes.len(), 65536);
            ack.send(true).unwrap()
        }
    });
    *state.web_server_state.p2p.0.lock().await = Some(Worker { tx, task });
    let app = Router::new()
        .fallback(post(|| async { vec![1u8; 65536] }))
        .layer(axum::middleware::from_fn(|req, next| {
            deliver(req, next, true)
        }))
        .layer(Extension(state.clone()));
    let read = |path: &str| {
        app.clone().oneshot(
            Request::post(path)
                .header(
                    "x-maxcode-direct",
                    format!("{}:{}", Uuid::new_v4(), Uuid::new_v4()),
                )
                .body(Body::empty())
                .unwrap(),
        )
    };
    assert_eq!(read("/acp_prompt").await.unwrap().status(), 200);
    assert_eq!(read("/get_conversation").await.unwrap().status(), 204);
    assert_eq!(
        call("set_p2p_port", "test-token", r#"{"port":0}"#)
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(read("/get_conversation").await.unwrap().status(), 200);
}

// Manual loopback-only interoperability check for a browser DataChannel. No
// application data, STUN server, router mapping or credentials are used.
#[tokio::test]
#[ignore = "requires a browser to send an offer"]
async fn p2p_browser_smoke() {
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let addr = socket.local_addr().unwrap();
    let (tx, mut rx) = mpsc::channel(8);
    tokio::spawn(async move {
        let (worker, input) = mpsc::channel(8);
        let first = rx.recv().await.unwrap();
        worker.send(first).await.unwrap();
        tokio::spawn(peer::run(socket, addr, input));
        while let Some(cmd) = rx.recv().await {
            if worker.send(cmd).await.is_err() {
                break;
            }
        }
    });
    let send = tx.clone();
    let app = Router::new()
        .route(
            "/",
            axum::routing::get(|| async { axum::response::Html("<p>Loopback test</p>") }),
        )
        .route(
            "/api/p2p_offer",
            post(move |Json(o): Json<Offer>| async move {
                assert!(peer::valid_offer(&o.sdp));
                let (ack, answer) = oneshot::channel();
                send.send(Command::Offer(o.sdp, ack)).await.unwrap();
                let (id, sdp) = answer.await.unwrap();
                Json(serde_json::json!({"sdp":sdp,"peer":id.to_string()}))
            }),
        )
        .route(
            "/api/get_conversation",
            post(move |headers: axum::http::HeaderMap| async move {
                let (peer, id) = headers["x-maxcode-direct"]
                    .to_str()
                    .unwrap()
                    .split_once(':')
                    .unwrap();
                let (ack, rx) = oneshot::channel();
                tx.send(Command::Transfer(
                    peer.parse().unwrap(),
                    Transfer {
                        id: id.parse().unwrap(),
                        bytes: Bytes::from(vec![42; 1024 * 1024]),
                    },
                    ack,
                ))
                .await
                .unwrap();
                assert!(rx.await.unwrap());
                StatusCode::NO_CONTENT
            }),
        );
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    println!("Browser smoke http://{}", listener.local_addr().unwrap());
    axum::serve(listener, app)
        .with_graceful_shutdown(tokio::time::sleep(Duration::from_secs(180)))
        .await
        .unwrap();
}
