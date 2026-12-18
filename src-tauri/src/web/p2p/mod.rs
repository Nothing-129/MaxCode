//! Only the return path changes: every request still runs through HTTP auth and
//! its normal handler. No commands, tokens or file paths are accepted over UDP.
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

enum Command {
    Offer(String, oneshot::Sender<(Uuid, String)>),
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

#[derive(Deserialize)]
pub(super) struct Offer {
    sdp: String,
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
        let ip = stun::discover().await.ok_or(unavailable)?;
        let (tx, rx) = mpsc::channel(8);
        let task = tokio::spawn(peer::run(socket, (ip, port).into(), rx));
        *worker = Some(Worker { tx, task });
    }
    let (tx, rx) = oneshot::channel();
    worker
        .as_ref()
        .unwrap()
        .tx
        .try_send(Command::Offer(offer.sdp, tx))
        .map_err(|_| unavailable)?;
    drop(worker);
    let (id, sdp) = tokio::time::timeout(Duration::from_secs(3), rx)
        .await
        .map_err(|_| unavailable)?
        .map_err(|_| unavailable)?;
    Ok(Json(serde_json::json!({"peer":id.to_string(),"sdp":sdp})).into_response())
}

fn allowed(path: &str) -> bool {
    matches!(
        path,
        "/get_conversation"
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
