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
        call("network_probe", "wrong", "").await.unwrap().status(),
        401
    );
    assert_eq!(
        call("network_probe", "test-token", "foo")
            .await
            .unwrap()
            .status(),
        400
    );
    let probe_response = call("network_probe", "test-token", "").await.unwrap();
    assert_eq!(probe_response.body().size_hint().exact(), Some(1048576));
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
    assert_eq!(
        call("p2p_file", "wrong", "{}").await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert!(!call("set_p2p_port", "test-token", r#"{"port":80}"#)
        .await
        .unwrap()
        .status()
        .is_success());
    let udp = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await.unwrap();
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

#[test]
fn p2p_upload_grants_only_complete_windows_and_supports_old_clients() {
    let block = 512 * 1024;
    for (size, expected) in [
        (block, vec![1]),
        (block + 1, vec![2, 0]),
        (2 * block + 37, vec![2, 0, 1]),
        (4 * block, vec![2, 0, 2, 0]),
    ] {
        for (index, credit) in expected.into_iter().enumerate() {
            let left = size - index as u64 * block;
            assert_eq!(files::upload_credit(true, size, left), credit);
            assert_eq!(files::upload_credit(false, size, left), 1);
        }
    }
}

#[tokio::test]
async fn parallel_upload_orders_blocks_replays_only_missing_data_and_rejects_corruption() {
    use sha2::{Digest, Sha256};
    const BLOCK: usize = 512 * 1024;
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    let mut content = vec![17; BLOCK];
    content.extend(vec![42; BLOCK]);
    content.extend(b"tail");
    for mode in ["parallel", "disconnect", "stall", "corrupt", "wrong-retry"] {
        let peer = Uuid::new_v4();
        let id = Uuid::new_v4();
        let (tx, mut commands) = mpsc::channel(8);
        let task = tokio::spawn(async move {
            let Some(Command::File(p, i, input, ready)) = commands.recv().await else {
                panic!()
            };
            assert_eq!((p, i), (peer, id));
            let primary = input.frames;
            let secondary = input.secondary.unwrap();
            ready.send(()).unwrap();
            let mut grant = async |count: u8| {
                let Some(Command::Transfer(p, t, ack)) = commands.recv().await else {
                    panic!()
                };
                assert_eq!((p, t.id), (peer, id));
                assert_eq!(t.bytes.as_ref(), &[count]);
                ack.send(true).unwrap();
            };
            grant(2).await;
            // Simulate a faster second connection and a partially delivered block.
            let second = vec![42; BLOCK];
            let payload = match mode {
                "disconnect" | "stall" | "wrong-retry" => vec![42; 4096],
                "corrupt" => vec![3; BLOCK],
                _ => second.clone(),
            };
            for part in payload.chunks(16368) {
                secondary.send(Bytes::copy_from_slice(part)).await.unwrap();
            }
            // Keeping the sender alive in the stall case forces the deadline path.
            let stalled = (mode == "stall").then_some(secondary);
            let block = |bytes: &[u8]| [Sha256::digest(bytes).to_vec(), bytes.to_vec()].concat();
            for part in block(&vec![17; BLOCK]).chunks(16368) {
                primary.send(Bytes::copy_from_slice(part)).await.unwrap();
            }
            primary
                .send(Sha256::digest(&second).to_vec().into())
                .await
                .unwrap();
            if mode == "corrupt" {
                return;
            }
            if matches!(mode, "disconnect" | "stall" | "wrong-retry") {
                grant(0).await;
                if let Some(late) = stalled {
                    assert!(late.is_closed());
                }
                if mode == "wrong-retry" {
                    primary.send(block(b"different").into()).await.unwrap();
                    return;
                }
                for part in block(&second).chunks(16368) {
                    primary.send(Bytes::copy_from_slice(part)).await.unwrap();
                }
            }
            grant(1).await;
            primary.send(block(b"tail").into()).await.unwrap();
        });
        *state.web_server_state.p2p.0.lock().await = Some(Worker { tx, task });
        let meta = serde_json::json!({
            "kind":"workspace", "root_path":dir.path(), "target_path":"",
            "relative_path":mode, "name":"sample.bin", "mime":"application/octet-stream",
            "size":content.len(), "peer":peer.to_string(),"id":id.to_string(),
            "upload_window":2,"parallel_upload":true
        });
        tokio::time::pause();
        let response = file_transfer(
            Extension(state.clone()),
            Json(serde_json::from_value(meta).unwrap()),
        )
        .await
        .unwrap();
        tokio::time::resume();
        let path = dir.path().join(mode);
        if matches!(mode, "corrupt" | "wrong-retry") {
            assert_eq!(response.headers()["x-maxcode-file-reason"], "hash");
            assert!(!path.exists());
        } else {
            assert!(response.status().is_success());
            assert!(response.headers().contains_key("x-maxcode-processing-ms"));
            assert_eq!(response.headers()["x-maxcode-udp-received"], "0");
            assert_eq!(std::fs::read(path).unwrap(), content);
        }
    }
}

#[tokio::test]
async fn direct_file_validates_before_publish_and_keeps_workspace_guards() {
    use sha2::{Digest, Sha256};
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    for (name, corrupt, success) in [
        ("bad.bin", true, false),
        ("../escape.bin", false, false),
        ("ok.bin", false, true),
        ("ok.bin", false, false),
    ] {
        let (tx, mut rx) = mpsc::channel(8);
        let task = tokio::spawn(async move {
            let Some(Command::File(_, _, send, ready)) = rx.recv().await else {
                panic!()
            };
            ready.send(()).unwrap();
            if let Some(Command::Transfer(_, _, ack)) = rx.recv().await {
                ack.send(true).unwrap();
                let mut hash = Sha256::digest(b"test").to_vec();
                if corrupt {
                    hash[0] ^= 1;
                }
                if !corrupt {
                    tokio::time::sleep(Duration::from_secs(11)).await;
                }
                send.frames.send(hash.into()).await.unwrap();
                if !corrupt {
                    tokio::time::sleep(Duration::from_secs(11)).await;
                }
                let _ = send.frames.send(Bytes::from_static(b"test")).await;
            }
        });
        *state.web_server_state.p2p.0.lock().await = Some(Worker { tx, task });
        let meta = serde_json::json!({"kind":"workspace","root_path":dir.path(),"target_path":"","relative_path":name,"name":"data.bin","mime":"application/octet-stream","size":4,"peer":Uuid::new_v4().to_string(),"id":Uuid::new_v4().to_string()});
        // Virtual clock: two active frames 11s apart cross the old 20s total timeout.
        tokio::time::pause();
        let res = file_transfer(
            Extension(state.clone()),
            Json(serde_json::from_value(meta).unwrap()),
        )
        .await
        .unwrap();
        tokio::time::resume();
        assert_eq!(res.status().is_success(), success);
        if corrupt {
            assert_eq!(res.headers()["x-maxcode-file"], "discarded");
            assert_eq!(res.headers()["x-maxcode-file-reason"], "hash");
            assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        }
    }
    assert_eq!(std::fs::read(dir.path().join("ok.bin")).unwrap(), b"test");
}

#[test]
fn offers_all_lan_interfaces_even_without_a_public_mapping() {
    let mut client = str0m::Rtc::new(std::time::Instant::now());
    let mut api = client.sdp_api();
    api.add_channel("maxcode-read-v1".into());
    let (offer, _) = api.apply().unwrap();
    let addresses =
        ["192.168.10.12:39086", "10.1.2.3:39086", "203.0.113.9:39086"].map(|v| v.parse().unwrap());
    for count in [2, 3] {
        let (_, answer) = peer::Peer::new(&offer.to_sdp_string(), &addresses[..count]).unwrap();
        let candidates: Vec<_> = answer
            .lines()
            .filter(|s| s.starts_with("a=candidate:"))
            .collect();
        assert_eq!(candidates.len(), count);
        for addr in &addresses[..count] {
            assert!(candidates
                .iter()
                .any(|line| line.contains(&format!(" {} 39086 ", addr.ip()))));
        }
    }
}

// Manual browser test. Signaling remains loopback-only. Optionally exercise a
// local interface with synthetic packets, without touching public mappings.
#[tokio::test]
#[ignore = "requires a browser to send an offer"]
async fn p2p_browser_smoke() {
    let lan = std::env::var_os("MAXCODE_TEST_LAN").is_some();
    let bind = if lan {
        Ipv4Addr::UNSPECIFIED
    } else {
        Ipv4Addr::LOCALHOST
    };
    let socket = UdpSocket::bind((bind, 0)).await.unwrap();
    let addr = socket.local_addr().unwrap();
    let mut candidates = if lan {
        local_candidates(addr.port())
    } else {
        vec![]
    };
    candidates.push((Ipv4Addr::LOCALHOST, addr.port()).into());
    let (tx, mut rx) = mpsc::channel(8);
    tokio::spawn(async move {
        let (worker, input) = mpsc::channel(8);
        let first = rx.recv().await.unwrap();
        worker.send(first).await.unwrap();
        tokio::spawn(peer::run(socket, input));
        while let Some(cmd) = rx.recv().await {
            if worker.send(cmd).await.is_err() {
                break;
            }
        }
    });
    let send = tx.clone();
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(AppState::new_for_test(db, dir.path().into()));
    *state.web_server_state.p2p.0.lock().await = Some(Worker {
        tx,
        task: tokio::spawn(std::future::pending()),
    });
    let root = dir.path().to_string_lossy().to_string();
    let ticket = state
        .workspace_transfer
        .issue_workspace_download_ticket(crate::workspace_transfer::DownloadTicketSpec {
            root_path: dir.path().into(),
            target_path: dir.path().join("test.bin"),
            relative_path: "test.bin".into(),
            filename: "test.bin".into(),
            kind: crate::workspace_transfer::DownloadKind::File,
        })
        .await
        .ticket;
    let reads = Router::new()
        .route("/p2p_file",post(move |state:Extension<Arc<AppState>>, Json(value):Json<serde_json::Value>| async move {
            let mut meta=match value["kind"].as_str(){
                Some("workspace") => serde_json::json!({"kind":"workspace","root_path":root,"target_path":"","name":"test.bin","mime":"application/octet-stream","size":value["size"]}),
                Some("download") =>serde_json::json!({"kind":"download","ticket":ticket}),
                _=>return Err(StatusCode::BAD_REQUEST),
            };
            meta["upload_window"]=value["upload_window"].clone();
            meta["parallel_upload"]=serde_json::json!(value["parallel_upload"].as_bool().unwrap_or(false));
            meta["peer"]=value["peer"].clone();
            meta["id"]=value["id"].clone();
            file_transfer(state,Json(serde_json::from_value(meta).map_err(|_|StatusCode::BAD_REQUEST)?)).await
        }))
        .route(
            "/get_conversation",
            post(|| async { vec![42u8; 1024 * 1024] }),
        )
        .route("/network_probe", post(probe))
        .layer(axum::middleware::from_fn(|req, next| {
            deliver(req, next, true)
        }))
        .layer(Extension(state));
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
                let target = match o.upload {
                    Some(u) => OfferTarget::Upload { peer: u.peer.parse().unwrap(), id: u.id.parse().unwrap() },
                    None => OfferTarget::New(candidates),
                };
                send.send(Command::Offer(o.sdp, target, ack))
                    .await
                    .unwrap();
                let (id, sdp) = answer.await.unwrap();
                Json(serde_json::json!({"sdp":sdp,"peer":id.to_string(),"files":true,"parallel_upload":true}))
            }),
        )
        .nest("/api", reads);
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    println!("Browser smoke http://{}", listener.local_addr().unwrap());
    axum::serve(listener, app)
        .with_graceful_shutdown(tokio::time::sleep(Duration::from_secs(180)))
        .await
        .unwrap();
}
