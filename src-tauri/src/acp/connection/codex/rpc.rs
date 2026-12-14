//! Codex App Server v2 over newline-delimited stdio. One connection owns a
//! single foreground thread. An RPC only waits for its acknowledgement, never
//! for the model, a tool, or a human. Notifications can beat that ack.
use std::{collections::VecDeque, io::Cursor, time::Duration};

use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Chain},
    process::{ChildStdin, ChildStdout},
    time::timeout,
};

use super::AcpError;

const MAX_FRAME: usize = 64 * 1024 * 1024;
const MAX_PENDING: usize = 4096;
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const BACKGROUND_ID: &str = "maxcode-bg-";

pub(super) struct Rpc {
    input: ChildStdin,
    reader: BufReader<Chain<Cursor<Vec<u8>>, ChildStdout>>,
    partial: Vec<u8>,
    next_id: u64,
    pending: VecDeque<Value>,
    // Only an explicit RPC rejection is recoverable. A write failure or a
    // timeout leaves delivery ambiguous. Never retry a turn in that state.
    pub broken: bool,
}

impl Rpc {
    pub fn new(input: ChildStdin, output: ChildStdout, prefix: Vec<u8>) -> Self {
        Self {
            input,
            reader: BufReader::new(Cursor::new(prefix).chain(output)),
            partial: vec![],
            next_id: 1,
            pending: VecDeque::new(),
            broken: false,
        }
    }

    pub async fn write(&mut self, message: Value) -> Result<(), AcpError> {
        let mut bytes = serde_json::to_vec(&message).map_err(|e| AcpError::codex(e.to_string()))?;
        bytes.push(b'\n');
        self.broken = true;
        timeout(WRITE_TIMEOUT, self.input.write_all(&bytes))
            .await
            .map_err(|_| AcpError::codex("Codex App Server stdin stalled"))?
            .map_err(|e| AcpError::codex(e.to_string()))?;
        self.broken = false;
        Ok(())
    }

    // read_until is cancellation-safe in the command/notification select.
    // Keep the partial frame across polls and bound an unterminated line.
    async fn read(&mut self) -> Result<(Value, usize), AcpError> {
        let remaining = MAX_FRAME.saturating_sub(self.partial.len());
        let n = (&mut self.reader)
            .take(remaining as u64)
            .read_until(b'\n', &mut self.partial)
            .await
            .map_err(|e| AcpError::codex(e.to_string()))?;
        if n == 0 {
            return Err(AcpError::ProcessExited);
        }
        if self.partial.last() != Some(&b'\n') {
            return Err(AcpError::codex(
                "Codex App Server sent an incomplete or oversized frame",
            ));
        }
        let frame = serde_json::from_slice(&self.partial)
            .map_err(|e| AcpError::codex(format!("Invalid Codex App Server response: {e}")))?;
        let size = self.partial.len();
        self.partial.clear();
        if self.partial.capacity() > 1024 * 1024 {
            self.partial.shrink_to(8192);
        }
        Ok((frame, size))
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub async fn next(&mut self) -> Result<Value, AcpError> {
        if let Some(frame) = self.pending.pop_front() {
            return Ok(frame);
        }
        self.read().await.map(|(frame, _)| frame)
    }

    // Samples and metadata may arrive late. Give them a separate id namespace
    // so they never hold up turn/start or interfere with foreground replies.
    pub async fn background(&mut self, method: &str, params: Value) -> Result<String, AcpError> {
        if self.broken {
            return Err(AcpError::ProcessExited);
        }
        let id = format!("{BACKGROUND_ID}{}", self.next_id);
        self.next_id += 1;
        self.write(json!({"method":method,"id":id,"params":params}))
            .await?;
        Ok(id)
    }

    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value, AcpError> {
        if self.broken {
            return Err(AcpError::ProcessExited);
        }
        let started = std::time::Instant::now();
        let id = self.next_id;
        self.next_id += 1;
        self.write(json!({"method":method,"id":id,"params":params}))
            .await?;
        self.broken = true;
        let deadline = match method {
            "initialize" | "thread/start" | "thread/resume" | "thread/fork" => 60,
            "turn/interrupt" | "thread/goal/clear" | "thread/goal/set" => 10,
            _ => 30,
        };
        let mut response = timeout(Duration::from_secs(deadline), self.read_reply(Some(id)))
            .await
            .map_err(|_| {
                if method == "initialize" {
                    AcpError::InitializeTimeout
                } else {
                    AcpError::codex(format!("Codex {method} timed out"))
                }
            })??;
        if matches!(
            method,
            "initialize" | "thread/read" | "thread/start" | "thread/resume"
        ) && started.elapsed() >= Duration::from_secs(2)
        {
            tracing::info!(
                method,
                elapsed_ms = started.elapsed().as_millis(),
                "Slow Codex startup RPC"
            );
        }
        if let Some(error) = response.get("error").filter(|v| !v.is_null()) {
            self.broken = false;
            let message = error["message"].as_str().unwrap_or("Request failed");
            return Err(AcpError::codex(format!("Codex {method}: {message}")));
        }
        let result = response
            .get_mut("result")
            .ok_or_else(|| AcpError::codex("Missing Codex result"))?;
        self.broken = false;
        Ok(result.take())
    }

    // During startup only background queries are outstanding. During a
    // foreground RPC defer their replies in wire order alongside notifications.
    // read() retains a partial frame when the startup grace period expires.
    pub(super) async fn read_reply(&mut self, foreground: Option<u64>) -> Result<Value, AcpError> {
        let mut bytes = 0;
        loop {
            let (frame, size) = self.read().await?;
            if !frame["method"].is_string() {
                let background = frame["id"]
                    .as_str()
                    .is_some_and(|id| id.starts_with(BACKGROUND_ID));
                if foreground.map_or(background, |id| frame["id"] == id) {
                    return Ok(frame);
                }
                if !background {
                    return Err(AcpError::codex("Unexpected Codex response id"));
                }
            }
            bytes += size;
            if self.pending.len() >= MAX_PENDING || bytes > MAX_FRAME {
                return Err(AcpError::codex("Too many pending Codex notifications"));
            }
            self.pending.push_back(frame);
        }
    }
}
