//! Reuse decoded JSON only. Always replay the tree: appending a fork may
//! invalidate the very first visible turn, even if no old bytes changed.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const BUDGET: usize = 48 << 20;
const MIN_BYTES: u64 = 128 << 10;
static CACHE: Mutex<VecDeque<(PathBuf, Instant, Records)>> = Mutex::new(VecDeque::new());

pub(super) struct SessionRecord {
    pub value: Value,
    pub line_idx: usize,
}

#[derive(Default)]
pub(super) struct Records {
    claude: bool,
    pub header: Option<Value>,
    pub entries: Vec<SessionRecord>,
    lines: usize,
    bytes: u64,
    cost: usize,
    digest: [u8; 32],
    complete: bool,
}

// Account for expanded JSON arrays and maps, not just source byte length.
fn heap(v: &Value) -> usize {
    match v {
        Value::String(s) => s.capacity(),
        Value::Array(a) => {
            a.capacity() * std::mem::size_of::<Value>() + a.iter().map(heap).sum::<usize>()
        }
        Value::Object(m) => m
            .iter()
            .map(|(key, v)| 192 + key.capacity() + heap(v))
            .sum(),
        _ => 0,
    }
}

impl Records {
    fn take(path: &Path, claude: bool) -> Option<Self> {
        let mut slots = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        slots.retain(|(_, t, _)| t.elapsed() < Duration::from_secs(90));
        let index = slots
            .iter()
            .position(|(p, _, r)| p == path && r.claude == claude)?;
        slots.remove(index).map(|(_, _, r)| r)
    }

    // Claude's accumulator also consults subagent files, so only reuse the
    // decoded source records, never its prior derived results. Cap retention
    // while streaming rather than materializing a second full transcript.
    pub fn replay_claude(path: &Path, bytes: &[u8], mut feed: impl FnMut(&Value)) {
        let mut records = Self::take(path, true)
            .filter(|old| {
                bytes
                    .get(..old.bytes as usize)
                    .is_some_and(|prefix| Sha256::digest(prefix)[..] == old.digest)
            })
            .unwrap_or_else(|| Self {
                claude: true,
                ..Default::default()
            });
        for entry in &records.entries {
            feed(&entry.value);
        }
        let offset = records.bytes as usize;
        let mut tracking = bytes.len() >= MIN_BYTES as usize && records.cost < BUDGET / 2;
        for line in bytes[offset..].split_inclusive(|b| *b == b'\n') {
            let parsed = serde_json::from_slice::<Value>(line).ok();
            if let Some(value) = &parsed {
                feed(value);
            }
            if !tracking || !line.ends_with(b"\n") {
                continue;
            }
            let cost = parsed
                .as_ref()
                .map_or(0, |v| heap(v) + 2 * std::mem::size_of::<SessionRecord>());
            if records.cost + cost > BUDGET / 2 || records.bytes + line.len() as u64 > BUDGET as u64
            {
                tracking = false;
                continue;
            }
            if let Some(value) = parsed {
                records.entries.push(SessionRecord {
                    value,
                    line_idx: records.lines,
                });
            }
            records.bytes += line.len() as u64;
            records.lines += 1;
            records.cost += cost;
            records.complete = true;
        }
        if records.bytes as usize != offset {
            records.digest = Sha256::digest(&bytes[..records.bytes as usize]).into();
        }
        records.retain(path);
    }

    pub fn load(path: &Path, file: std::fs::File, cache: bool) -> Self {
        let old = if cache { Self::take(path, false) } else { None };
        Self::decode(BufReader::with_capacity(65536, file), old, cache).unwrap_or_default()
    }

    fn decode(
        mut input: impl BufRead + Seek,
        old: Option<Self>,
        cache: bool,
    ) -> std::io::Result<Self> {
        let mut result = Self::default();
        let mut hash = Sha256::new();
        if let Some(old) = old {
            let bytes = std::io::copy(&mut input.by_ref().take(old.bytes), &mut hash)?;
            if bytes == old.bytes && hash.clone().finalize()[..] == old.digest {
                result = old;
            } else {
                input.rewind()?;
                hash = Sha256::new();
            }
        }
        let mut line = Vec::new();
        loop {
            line.clear();
            let size = input.read_until(b'\n', &mut line)?;
            if size == 0 {
                break;
            }
            let line_idx = result.lines;
            result.lines += 1;
            result.bytes += size as u64;
            result.complete = line.ends_with(b"\n");
            let track = cache && result.bytes <= BUDGET as u64 && result.cost <= BUDGET;
            if track {
                hash.update(&line);
            }
            let Ok(value) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if track {
                result.cost += heap(&value) + 2 * std::mem::size_of::<SessionRecord>();
            }
            if value.get("type").and_then(Value::as_str) == Some("session") {
                result.header.get_or_insert(value);
            } else {
                result.entries.push(SessionRecord { value, line_idx });
            }
        }
        result.digest = hash.finalize().into();
        Ok(result)
    }

    pub fn retain(self, path: &Path) {
        if !self.complete
            || self.bytes < MIN_BYTES
            || self.bytes > BUDGET as u64
            || self.cost > BUDGET
        {
            return;
        }
        let mut slots = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        slots.retain(|(p, _, _)| p != path);
        while slots.len() >= 8
            || self.cost + slots.iter().map(|(_, _, r)| r.cost).sum::<usize>() > BUDGET
        {
            slots.pop_front();
        }
        slots.push_back((path.into(), Instant::now(), self));
    }
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/pi-record-cache.contract.rs"]
mod tests;
