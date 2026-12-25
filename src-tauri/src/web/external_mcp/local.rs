//! Local MCP is never mounted on the mapped Web port. Only this loopback-only
//! listener supplies LocalListener, regardless of proxy headers or peer address.
use super::{metadata, router, AppState, Config, Extension, LocalListener, SocketAddr};
use crate::web::{socket_inherit, WebServerState};
use std::{net::Ipv4Addr, sync::atomic::Ordering, sync::Arc};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

const PORT_KEY: &str = "web_service_mcp_loopback_port";

pub(in crate::web) struct LocalServer {
    pub(super) port: u16,
    pub(super) handle: tokio::task::JoinHandle<()>,
    stop: CancellationToken,
}

async fn close(slot: &mut Option<LocalServer>) {
    if let Some(mut server) = slot.take() {
        server.stop.cancel();
        // Let Hyper close pooled keep-alives before the same port is reused.
        if tokio::time::timeout(std::time::Duration::from_secs(2), &mut server.handle)
            .await
            .is_err()
        {
            server.handle.abort();
            let _ = server.handle.await;
        }
    }
}

pub(in crate::web) async fn stop_local(ws: &WebServerState) {
    close(&mut *ws.local_mcp.lock().await).await;
}

pub(in crate::web) async fn sync_local(state: &Arc<AppState>) -> Option<u16> {
    let ws = &state.web_server_state;
    let mut slot = ws.local_mcp.lock().await;
    if ws.port.load(Ordering::Acquire) == 0
        || ws.shutdown_signal.is_triggered()
        || !Config::load(state).await.is_ok_and(|c| c.valid())
    {
        close(&mut slot).await;
        return None;
    }
    if let Some(server) = slot.as_ref().filter(|s| !s.handle.is_finished()) {
        return Some(server.port);
    }
    let preferred = metadata::get_value(&state.db.conn, PORT_KEY)
        .await
        .ok()?
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(0);
    // Never advertise a port occupied by a different service.
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, preferred)).await {
        Ok(listener) => listener,
        Err(e) if preferred != 0 && e.kind() == std::io::ErrorKind::AddrInUse => {
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.ok()?
        }
        Err(e) => {
            tracing::warn!("Local MCP unavailable: {e}");
            return None;
        }
    };
    socket_inherit::mark_listener_non_inheritable(&listener).ok()?;
    let port = listener.local_addr().ok()?.port();
    if port != preferred {
        metadata::upsert_value(&state.db.conn, PORT_KEY, &port.to_string())
            .await
            .ok()?;
    }
    let stop = CancellationToken::new();
    let app = router()
        .layer(Extension(LocalListener(stop.clone())))
        .layer(Extension(state.clone()));
    let shutdown = ws.shutdown_signal();
    let cancelled = stop.clone();
    let handle = tokio::spawn(async move {
        if let Err(e) = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            tokio::select! {
                _ = shutdown.wait() => {},
                _ = cancelled.cancelled() => {},
            }
        })
        .await
        {
            tracing::warn!("Local MCP stopped: {e}");
        }
    });
    *slot = Some(LocalServer { port, handle, stop });
    Some(port)
}
