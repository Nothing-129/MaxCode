//! HTTP authorizes each request. UDP carries only correlated payloads and ACKs.
mod files;
pub(super) use files::file_transfer;
mod peer;
mod stun;

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/p2p-direct-reads.contract.rs"]
mod direct_reads_contract;

use crate::{app_error::AppCommandError, app_state::AppState, db::service::app_metadata_service};
use axum::{
    body::{Body, Bytes, HttpBody},
    extract::{Extension, Request},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use sea_orm::DatabaseConnection;
use serde::Deserialize;
use std::{sync::Arc, time::Duration};
use tokio::{
    net::UdpSocket,
    sync::{mpsc, oneshot, Mutex},
    task::JoinHandle,
};
use uuid::Uuid;

const KEY: &str = "web_service_p2p_port";
const MAX_BODY: usize = 16 * 1024 * 1024;

pub(super) async fn port(conn: &DatabaseConnection) -> Result<Option<u16>, AppCommandError> {
    Ok(app_metadata_service::get_value(conn, KEY)
        .await?
        .and_then(|v| v.parse().ok())
        .filter(|p| *p >= 1024))
}

#[derive(Default)]
pub(super) struct Service(Mutex<Option<Worker>>);
struct Worker {
    tx: mpsc::Sender<Command>,
    task: JoinHandle<()>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.task.abort()
    }
}
impl Service {
    pub(super) async fn stop(&self) {
        self.0.lock().await.take();
    }
}

enum OfferTarget {
    New(Vec<std::net::SocketAddr>),
    Upload { peer: Uuid, id: Uuid },
}

struct FileInput {
    frames: mpsc::Sender<Bytes>,
    secondary: Option<mpsc::Sender<Bytes>>,
    packets: Arc<std::sync::atomic::AtomicU64>,
}

enum Command {
    Offer(String, OfferTarget, oneshot::Sender<(Uuid, String)>),
    File(Uuid, Uuid, FileInput, oneshot::Sender<()>),
    Transfer(Uuid, Transfer, oneshot::Sender<bool>),
}
struct Transfer {
    id: Uuid,
    bytes: Bytes,
}

#[derive(Deserialize)]
pub(super) struct Setting {
    port: u16,
}
pub(super) async fn configure(
    Extension(state): Extension<Arc<AppState>>,
    Json(setting): Json<Setting>,
) -> Result<Json<u16>, AppCommandError> {
    let ws = &state.web_server_state;
    let mut worker = ws.p2p.0.lock().await;
    let p = setting.port;
    if (1..1024).contains(&p) {
        return Err(AppCommandError::invalid_input("web_server.invalid_address"));
    }
    if p != 0 && port(&state.db.conn).await? != Some(p) {
        UdpSocket::bind((std::net::Ipv4Addr::UNSPECIFIED, p))
            .await
            .map_err(|_| AppCommandError::invalid_input("web_server.port_in_use"))?;
    }
    app_metadata_service::upsert_value(&state.db.conn, KEY, &p.to_string()).await?;
    worker.take();
    Ok(Json(p))
}

fn local_candidates(port: u16) -> Vec<std::net::SocketAddr> {
    let mut local = Vec::new();
    for iface in if_addrs::get_if_addrs().unwrap_or_default() {
        if let std::net::IpAddr::V4(ip) = iface.ip() {
            let addr = (ip, port).into();
            if ip.is_private() && !local.contains(&addr) {
                local.push(addr);
            }
        }
    }
    local.truncate(8);
    local
}

#[derive(Deserialize)]
struct UploadLink {
    peer: String,
    id: String,
}
#[derive(Deserialize)]
pub(super) struct Offer {
    sdp: String,
    upload: Option<UploadLink>,
}
pub(super) async fn offer(
    Extension(state): Extension<Arc<AppState>>,
    Json(offer): Json<Offer>,
) -> Result<Response, StatusCode> {
    let ws = &state.web_server_state;
    let unavailable = StatusCode::SERVICE_UNAVAILABLE;
    let mut worker = ws.p2p.0.lock().await;
    let Some(port) = port(&state.db.conn).await.map_err(|_| unavailable)? else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    if ws.shutdown_signal.is_triggered() {
        return Err(unavailable);
    }
    if !peer::valid_offer(&offer.sdp) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if worker.as_ref().is_none_or(|w| w.task.is_finished()) {
        let socket = UdpSocket::bind((std::net::Ipv4Addr::UNSPECIFIED, port))
            .await
            .map_err(|_| unavailable)?;
        let (tx, rx) = mpsc::channel(8);
        let task = tokio::spawn(peer::run(socket, rx));
        *worker = Some(Worker { tx, task });
    }
    let sender = worker.as_ref().unwrap().tx.clone();
    drop(worker);
    // A second connection belongs to a live upload. Reuse its server
    // candidates instead of blocking the transfer on a second STUN lookup.
    let target = if let Some(link) = offer.upload {
        OfferTarget::Upload {
            peer: link.peer.parse().map_err(|_| StatusCode::BAD_REQUEST)?,
            id: link.id.parse().map_err(|_| StatusCode::BAD_REQUEST)?,
        }
    } else {
        let local = tokio::task::spawn_blocking(move || local_candidates(port));
        let (local, public) = tokio::join!(local, stun::discover());
        let mut addresses = local.unwrap_or_default();
        if let Some(ip) = public {
            addresses.push((ip, port).into());
        }
        if addresses.is_empty() {
            return Err(unavailable);
        }
        OfferTarget::New(addresses)
    };
    let (tx, rx) = oneshot::channel();
    sender
        .try_send(Command::Offer(offer.sdp, target, tx))
        .map_err(|_| unavailable)?;
    let (id, sdp) = tokio::time::timeout(Duration::from_secs(3), rx)
        .await
        .map_err(|_| unavailable)?
        .map_err(|_| unavailable)?;
    Ok(Json(
        serde_json::json!({"peer":id.to_string(),"sdp":sdp,"files":true,"parallel_upload":true}),
    )
    .into_response())
}

// Authenticated, fixed-size synthetic traffic only. Never read a user's files
// or persist the upload. A one-byte request measures HTTP round-trip time.
pub(super) async fn probe(body: Bytes) -> Response {
    use rand::RngCore;
    let mut response = match body.len() {
        0 => {
            let mut bytes = vec![0; 1024 * 1024];
            rand::thread_rng().fill_bytes(&mut bytes);
            bytes.into_response()
        }
        1 | 1_048_576 => "ok".into_response(),
        _ => StatusCode::BAD_REQUEST.into_response(),
    };
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}

fn allowed(path: &str) -> bool {
    matches!(
        path,
        "/network_probe"
            | "/get_conversation"
            | "/acp_get_session_snapshot"
            | "/acp_get_session_snapshot_by_conversation"
            | "/read_workspace_file_base64"
    )
}

pub(super) async fn deliver(req: Request, next: Next, direct: bool) -> Response {
    fn ids(req: &Request) -> Option<(Uuid, Uuid)> {
        let parts = req
            .headers()
            .get("x-maxcode-direct")?
            .to_str()
            .ok()?
            .split_once(':')?;
        Some((
            Uuid::parse_str(parts.0).ok()?,
            Uuid::parse_str(parts.1).ok()?,
        ))
    }
    let target = if direct && allowed(req.uri().path()) {
        ids(&req)
    } else {
        None
    };
    let Some((peer, id)) = target else {
        return next.run(req).await;
    };
    let state = req.extensions().get::<Arc<AppState>>().unwrap().clone();
    let response = next.run(req).await;
    if response.status() != StatusCode::OK
        || !matches!(response.body().size_hint().exact(),Some(n) if (32768..=MAX_BODY as u64).contains(&n))
    {
        return response;
    }
    let Ok(worker) = state.web_server_state.p2p.0.try_lock() else {
        return response;
    };
    let Some(tx) = worker.as_ref().map(|w| w.tx.clone()) else {
        return response;
    };
    drop(worker);
    let (parts, body) = response.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, MAX_BODY).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let (ack, rx) = oneshot::channel();
    if tx
        .try_send(Command::Transfer(
            peer,
            Transfer {
                id,
                bytes: bytes.clone(),
            },
            ack,
        ))
        .is_ok()
        && matches!(
            tokio::time::timeout(Duration::from_millis(250), rx).await,
            Ok(Ok(true))
        )
    {
        return StatusCode::NO_CONTENT.into_response();
    }
    Response::from_parts(parts, Body::from(bytes))
}
