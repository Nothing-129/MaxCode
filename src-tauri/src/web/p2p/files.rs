//! One bounded window per peer. HTTPS carries metadata and the final application
//! result. A block is SHA-256 checked before advancing the receiver's window.
use super::{AppState, Bytes, Command, FileInput, Transfer};
use crate::web::handlers::{files, workspace_files};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Extension, FromRequest, Multipart, Path, Request},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{stream, StreamExt};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    io,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, oneshot},
    time::timeout,
};
use uuid::Uuid;

const BLOCK: usize = 512 * 1024;
const WAIT: Duration = Duration::from_secs(20);
const RETRY: StatusCode = StatusCode::SERVICE_UNAVAILABLE;

#[derive(Deserialize)]
pub(in crate::web) struct FileRequest {
    peer: String,
    id: String,
    #[serde(default)]
    upload_window: Option<u8>,
    #[serde(default)]
    parallel_upload: bool,
    #[serde(flatten)]
    action: Action,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Action {
    Download {
        ticket: String,
    },
    Attachment {
        name: String,
        mime: String,
        size: u64,
        session_id: Option<String>,
    },
    Workspace {
        name: String,
        mime: String,
        size: u64,
        root_path: String,
        target_path: String,
        relative_path: Option<String>,
    },
}
struct Pipe {
    peer: Uuid,
    id: Uuid,
    tx: mpsc::Sender<Command>,
    rx: mpsc::Receiver<Bytes>,
    secondary: Option<mpsc::Receiver<Bytes>>,
}
impl Pipe {
    async fn send(&self, bytes: Bytes) -> Result<(), StatusCode> {
        let (ack, done) = oneshot::channel();
        self.tx
            .try_send(Command::Transfer(
                self.peer,
                Transfer { id: self.id, bytes },
                ack,
            ))
            .map_err(|_| RETRY)?;
        timeout(WAIT, done)
            .await
            .map_err(|_| RETRY)?
            .map_err(|_| RETRY)?;
        Ok(())
    }
    async fn block(&mut self, len: usize, credit: u8) -> Result<Bytes, &'static str> {
        if credit != 0 {
            self.send(Bytes::from(vec![credit]))
                .await
                .map_err(|_| "credit")?;
        }
        let first = Self::frame(&mut self.rx).await?;
        // For a split pair, the primary sends only the second block's digest.
        // The secondary can never select an offset or publish a file of its own.
        if credit == 0 && len == BLOCK && first.len() == 32 {
            if let Some(rx) = &mut self.secondary {
                match timeout(Duration::from_secs(5), Self::collect(rx, len, &first)).await {
                    Ok(Ok(block)) => return Ok(block),
                    Ok(Err("closed")) | Err(_) => {
                        // Retire the lane before requesting the missing block.
                        // No delayed fragment may be consumed by the next pair.
                        self.secondary = None;
                        self.send(Bytes::from_static(&[0]))
                            .await
                            .map_err(|_| "credit")?;
                        let retry = Self::frame(&mut self.rx).await?;
                        if !retry.starts_with(&first) {
                            return Err("hash");
                        }
                        return Self::collect(&mut self.rx, len, &retry).await;
                    }
                    Ok(Err(reason)) => return Err(reason),
                }
            }
        }
        Self::collect(&mut self.rx, len, &first).await
    }
    async fn frame(rx: &mut mpsc::Receiver<Bytes>) -> Result<Bytes, &'static str> {
        timeout(WAIT, rx.recv())
            .await
            .map_err(|_| "idle")?
            .ok_or("closed")
    }
    async fn collect(
        rx: &mut mpsc::Receiver<Bytes>,
        len: usize,
        first: &[u8],
    ) -> Result<Bytes, &'static str> {
        if first.is_empty() || first.len() > len + 32 {
            return Err("frame");
        }
        let mut block = Vec::with_capacity(len + 32);
        block.extend_from_slice(first);
        while block.len() < len + 32 {
            let part = Self::frame(rx).await?;
            if part.is_empty() || part.len() > len + 32 - block.len() {
                return Err("frame");
            }
            block.extend_from_slice(&part);
        }
        if Sha256::digest(&block[32..])[..] != block[..32] {
            return Err("hash");
        }
        Ok(Bytes::from(block).slice(32..))
    }
    async fn download_block(&mut self, data: &[u8]) -> Result<(), StatusCode> {
        let mut block = Vec::with_capacity(data.len() + 32);
        block.extend_from_slice(&Sha256::digest(data));
        block.extend_from_slice(data);
        self.send(block.into()).await?;
        if self.rx.recv().await.as_deref() != Some(&[1][..]) {
            return Err(RETRY);
        }
        Ok(())
    }
    async fn download(mut self, response: Response) -> Result<Response, StatusCode> {
        let expected = response
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|h| h.to_str().ok()?.parse::<u64>().ok());
        let mut stream = response.into_body().into_data_stream();
        let mut block = Vec::with_capacity(BLOCK);
        let mut size = 0u64;
        while let Some(part) = stream.next().await {
            let bytes = part.map_err(|_| RETRY)?;
            size += bytes.len() as u64;
            let mut rest = &bytes[..];
            while !rest.is_empty() {
                let n = rest.len().min(BLOCK - block.len());
                block.extend_from_slice(&rest[..n]);
                rest = &rest[n..];
                if block.len() == BLOCK {
                    timeout(WAIT, self.download_block(&block))
                        .await
                        .map_err(|_| RETRY)??;
                    block.clear();
                }
            }
        }
        if expected.is_some_and(|n| n != size) {
            return Err(RETRY);
        }
        if !block.is_empty() {
            timeout(WAIT, self.download_block(&block))
                .await
                .map_err(|_| RETRY)??;
        }
        Ok(Json(size).into_response())
    }
}

// The second block of a pair was already authorized with the first.
pub(super) fn upload_credit(paired: bool, size: u64, left: u64) -> u8 {
    if !paired {
        1
    } else if (size - left) / BLOCK as u64 % 2 == 1 {
        0
    } else if left > BLOCK as u64 {
        2
    } else {
        1
    }
}

pub(in crate::web) async fn file_transfer(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<FileRequest>,
) -> Result<Response, StatusCode> {
    let started = Instant::now();
    let peer = Uuid::parse_str(&request.peer).map_err(|_| StatusCode::BAD_REQUEST)?;
    let id = Uuid::parse_str(&request.id).map_err(|_| StatusCode::BAD_REQUEST)?;
    let tx = state
        .web_server_state
        .p2p
        .0
        .lock()
        .await
        .as_ref()
        .ok_or(RETRY)?
        .tx
        .clone();
    // Legacy clients expect exactly one block per credit.
    let paired = request.upload_window == Some(2);
    let (frames, rx) = mpsc::channel(if paired { 80 } else { 40 });
    let parallel =
        paired && request.parallel_upload && !matches!(request.action, Action::Download { .. });
    let (spare, secondary) = parallel.then(|| mpsc::channel(40)).unzip();
    let packets = Arc::new(AtomicU64::new(0));
    let input = FileInput {
        frames,
        secondary: spare,
        packets: packets.clone(),
    };
    let (ack, ready) = oneshot::channel();
    tx.try_send(Command::File(peer, id, input, ack))
        .map_err(|_| RETRY)?;
    timeout(WAIT, ready)
        .await
        .map_err(|_| RETRY)?
        .map_err(|_| RETRY)?;
    let pipe = Pipe {
        peer,
        id,
        tx,
        rx,
        secondary,
    };
    let mut fields = Vec::new();
    let (name, mime, size, attachment) = match request.action {
        Action::Download { ticket } => {
            let response = workspace_files::consume_download_ticket(Extension(state), Path(ticket))
                .await
                .map_err(|_| RETRY)?;
            return pipe.download(response).await;
        }
        Action::Attachment {
            name,
            mime,
            size,
            session_id,
        } => {
            if size > files::UPLOAD_MAX_BYTES {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            if let Some(session) = session_id {
                fields.push(("session_id", session))
            }
            (name, mime, size, true)
        }
        Action::Workspace {
            name,
            mime,
            size,
            root_path,
            target_path,
            relative_path,
        } => {
            fields.push(("root_path", root_path));
            fields.push(("target_path", target_path));
            if let Some(path) = relative_path {
                fields.push(("relative_path", path))
            }
            (name, mime, size, false)
        }
    };
    if size == 0
        || name.contains(['\r', '\n', '"', '\0'])
        || !mime.bytes().all(|b| (32..=126).contains(&b))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Reuse both normal multipart handlers, including their quota, path, staging
    // and no-overwrite checks. Only produce the closing boundary after validation.
    let boundary = Uuid::new_v4().simple().to_string();
    let mut prefix = String::new();
    for (key, value) in fields {
        prefix.push_str(&format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n"
        ));
    }
    prefix.push_str(&format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n"));
    let suffix = format!("\r\n--{boundary}--\r\n");
    let length = size
        .checked_add((prefix.len() + suffix.len()) as u64)
        .ok_or(StatusCode::BAD_REQUEST)?;
    let (failed, mut interrupted) = oneshot::channel();
    let waiting = Arc::new(AtomicU64::new(0));
    let chunks = stream::try_unfold(
        (pipe, size, failed, waiting.clone()),
        move |(mut pipe, left, failed, waiting)| async move {
            if left == 0 {
                return Ok(None);
            }
            let len = left.min(BLOCK as u64) as usize;
            // A slow trickle must still be bounded even if it never goes idle.
            let start = Instant::now();
            let bytes = match timeout(
                Duration::from_secs(60),
                pipe.block(len, upload_credit(paired, size, left)),
            )
            .await
            .unwrap_or(Err("deadline"))
            {
                Ok(bytes) => bytes,
                Err(reason) => {
                    let _ = failed.send(reason);
                    return Err(io::Error::other("P2P file interrupted"));
                }
            };
            waiting.fetch_add(start.elapsed().as_micros() as u64, Ordering::Relaxed);
            Ok::<_, io::Error>(Some((bytes, (pipe, left - len as u64, failed, waiting))))
        },
    );
    let body = Body::from_stream(
        stream::once(async move { Ok(Bytes::from(prefix)) })
            .chain(chunks)
            .chain(stream::once(async move { Ok(Bytes::from(suffix)) })),
    );
    let mut req = Request::post("/")
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .header(header::CONTENT_LENGTH, length)
        .body(body)
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    DefaultBodyLimit::disable().apply(&mut req);
    let headers = req.headers().clone();
    let multipart = Multipart::from_request(req, &())
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    // Let handler cleanup run even if the HTTP client disconnects mid-stream.
    let mut response = tokio::spawn(async move {
        if attachment {
            files::upload_attachment(headers, multipart)
                .await
                .into_response()
        } else {
            workspace_files::upload_workspace_file(Extension(state), multipart)
                .await
                .into_response()
        }
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if !response.status().is_success() {
        if let Ok(reason) = interrupted.try_recv() {
            return Ok((
                RETRY,
                [
                    ("x-maxcode-file", "discarded"),
                    ("x-maxcode-file-reason", reason),
                ],
            )
                .into_response());
        }
    } else {
        // Time outside receiving/verifying blocks includes staging and finalization.
        let processing = started
            .elapsed()
            .saturating_sub(Duration::from_micros(waiting.load(Ordering::Relaxed)));
        response.headers_mut().insert(
            "x-maxcode-processing-ms",
            (processing.as_millis() as u64).into(),
        );
        response.headers_mut().insert(
            "x-maxcode-udp-received",
            packets.load(Ordering::Relaxed).into(),
        );
    }
    Ok(response)
}
