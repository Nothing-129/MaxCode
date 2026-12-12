//! One unclaimed Codex stdio process per backend. Its CLI can load account and
//! plugin state and negotiate ACP before checkout; it receives no session or message.
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
};

use super::{
    agent_process::{AcpAgent, StandbyProcess},
    scratch_dir::LaunchScratch,
    stderr_tail::StderrTail,
};
use crate::models::AgentType;
use agent_client_protocol::schema::v1::McpServer;
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

// Give a cold foreground process the CPU first. A fast (or reused) handshake
// immediately releases the refill. A slower one can overlap just the adapter
// load, with the receiver retained as a gate on the first protocol request.
const FOREGROUND_HEAD_START: std::time::Duration = std::time::Duration::from_millis(10);

async fn pending_handshake_after_head_start(
    mut handshake: oneshot::Receiver<()>,
) -> Result<Option<oneshot::Receiver<()>>, oneshot::error::RecvError> {
    match tokio::time::timeout(FOREGROUND_HEAD_START, &mut handshake).await {
        Ok(result) => result.map(|()| None),
        Err(_) => Ok(Some(handshake)),
    }
}

// A local handshake usually takes a few hundred milliseconds. Never wait for
// a prior session to open, or inherit the speculative 60s initialize timeout.
const REFILL_GRACE: std::time::Duration = std::time::Duration::from_millis(650);
struct Starting {
    key: [u8; 32],
    finished: tokio::sync::watch::Receiver<()>,
}

struct Idle {
    key: [u8; 32],
    process: StandbyProcess,
    since: tokio::time::Instant,
}

impl Idle {
    fn new(key: [u8; 32], process: StandbyProcess) -> Self {
        Self {
            key,
            process,
            since: tokio::time::Instant::now(),
        }
    }
}

#[derive(Default)]
struct Slot {
    generation: u64,
    idle: Option<Idle>,
    starting: Option<Starting>,
    refill: Option<tokio::task::JoinHandle<()>>,
}

#[derive(Default)]
pub(crate) struct CodexStandby(Mutex<Slot>);

impl Slot {
    fn claim(&mut self, key: [u8; 32]) -> Option<StandbyProcess> {
        self.invalidate();
        let idle = self.idle.take()?;
        (idle.key == key).then_some(idle.process)
    }
    fn invalidate(&mut self) {
        self.starting = None;
        self.generation = self.generation.wrapping_add(1);
        if let Some(job) = self.refill.take() {
            job.abort();
        }
    }
}

impl CodexStandby {
    pub(super) async fn clear(&self) {
        let idle = {
            let mut slot = self.0.lock().unwrap();
            slot.invalidate();
            slot.idle.take()
        };
        if let Some(idle) = idle {
            idle.process.stop().await;
        }
    }

    /// Only a published, unclaimed spare can expire. Claim and removal
    /// share the lock, and process shutdown runs after releasing the lock.
    pub(super) async fn sweep_idle(&self, timeout: std::time::Duration) {
        let expired = {
            let mut slot = self.0.lock().unwrap();
            if !slot
                .idle
                .as_ref()
                .is_some_and(|idle| idle.since.elapsed() >= timeout)
            {
                return;
            }
            slot.invalidate();
            slot.idle.take()
        };
        if let Some(idle) = expired {
            idle.process.stop().await;
        }
    }

    async fn wait_for_matching_start(&self, key: [u8; 32]) -> Option<u64> {
        let (generation, mut finished) = {
            let slot = self.0.lock().unwrap();
            let start = slot.starting.as_ref()?;
            if start.key != key || slot.idle.is_some() {
                return None;
            }
            (slot.generation, start.finished.clone())
        };
        // Success, failure and invalidation all drop the sender. Never hold
        // the slot mutex while the producer needs it to publish the child.
        let _ = tokio::time::timeout(REFILL_GRACE, finished.changed()).await;
        Some(generation)
    }

    pub(super) async fn prepare_next(
        self: &Arc<Self>,
        agent: &mut AcpAgent,
        scratch: Option<&LaunchScratch>,
        cwd: &Path,
        env: &BTreeMap<String, String>,
        suggestions: bool,
        ready: oneshot::Receiver<()>,
    ) -> Option<oneshot::Sender<()>> {
        // A no-folder draft gets a unique cwd. A later draft cannot use a
        // spare bound to it. Leave an existing project spare alone as well.
        if std::env::var_os("CODEG_DATA_DIR")
            .filter(|base| !base.is_empty())
            .is_some_and(|base| is_chat_draft(cwd, Path::new(&base)))
        {
            return None;
        }
        let key = identity(agent, cwd, scratch, env)?;
        let waited = self.wait_for_matching_start(key).await;
        if waited.is_some() && identity(agent, cwd, scratch, env) != Some(key) {
            return None;
        }
        let mut slot = self.0.lock().unwrap();
        // Another caller claimed it or the pool was cleared during the wait.
        // Leave the new generation (and its replacement job) alone.
        if waited.is_some_and(|generation| generation != slot.generation) {
            return None;
        }
        agent.standby = slot.claim(key);
        let generation = slot.generation;
        let owner = Arc::downgrade(self);
        let env = env.clone();
        let cwd = cwd.to_owned();
        let (kickoff, handshake) = oneshot::channel();
        slot.refill = Some(tokio::spawn(async move {
            let Ok(pending) = pending_handshake_after_head_start(handshake).await else {
                return;
            };
            let (_finished, finished) = tokio::sync::watch::channel(());
            let admitted = async {
                ready.await.map_err(|_| ())?;
                let pool = owner.upgrade().ok_or(())?;
                let mut slot = pool.0.lock().unwrap();
                if slot.generation != generation {
                    return Err(());
                }
                slot.starting = Some(Starting { key, finished });
                Ok(())
            };
            let initialize = async {
                let scratch = super::scratch_dir::create();
                let plan = super::connection::build_agent(
                    AgentType::Codex,
                    &env,
                    &cwd,
                    &Arc::new(StderrTail::new()),
                    scratch.as_ref().map(LaunchScratch::path),
                    suggestions,
                    None,
                )
                .await;
                let Some(plan) = plan
                    .ok()
                    .filter(|plan| identity(plan, &cwd, scratch.as_ref(), &env) == Some(key))
                else {
                    if let Some(scratch) = scratch {
                        scratch.release();
                    }
                    return Err(());
                };
                // The managed adapter owns no session. If the foreground fails,
                // dropping the unused process reaps it and its scratch directory.
                let mut child = plan.prestart(scratch).ok_or(())?;
                if let Some(handshake) = pending {
                    handshake.await.map_err(|_| ())?;
                }
                let request = super::connection::initialize_request(
                    AgentType::Codex,
                    super::host_tools_policy::HostToolsPolicy::from_env(&env),
                );
                tokio::time::timeout(
                    std::time::Duration::from_secs(60),
                    child.initialize(&request),
                )
                .await
                .map_err(|_| ())?
                .ok_or(())?;
                Ok::<_, ()>(child)
            };
            let Ok(((), child)) = tokio::try_join!(admitted, initialize) else {
                return;
            };
            let Some(owner) = owner.upgrade() else {
                return;
            };
            let mut slot = owner.0.lock().unwrap();
            if slot.generation == generation {
                slot.starting = None;
                slot.idle = Some(Idle::new(key, child));
            }
        }));
        Some(kickoff)
    }
}

// See create_chat_dir_core. Limit this optimization to the server's pinned
// data root, so a project with a similar directory name is still eligible.
fn is_chat_draft(cwd: &Path, data: &Path) -> bool {
    let Some(date) = cwd.parent() else {
        return false;
    };
    date.parent() == Some(data.join("chat-sessions").as_path())
        && date
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| chrono::NaiveDate::parse_from_str(name, "%Y-%m-%d").is_ok())
        && cwd
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.len() == 32
                    && uuid::Uuid::parse_str(name).is_ok_and(|id| id.get_version_num() == 4)
            })
}

fn stamp(hash: &mut Sha256, path: &Path) {
    hash.update(path.as_os_str().as_encoded_bytes());
    if let Ok(meta) = path.metadata() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            hash.update(meta.dev().to_le_bytes());
            hash.update(meta.ino().to_le_bytes());
        }
        hash.update(meta.len().to_le_bytes());
        if let Ok(time) = meta.modified().and_then(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .map_err(std::io::Error::other)
        }) {
            hash.update(time.as_nanos().to_le_bytes());
        }
    }
    hash.update([0]);
}

/// Use the same resolved executable, launch arguments, environment and workspace
/// as the requested process. The second launch owns a separate temp directory.
fn identity(
    agent: &AcpAgent,
    cwd: &Path,
    scratch: Option<&LaunchScratch>,
    env: &BTreeMap<String, String>,
) -> Option<[u8; 32]> {
    let McpServer::Stdio(mut spec) = agent.launch_spec().clone() else {
        return None;
    };
    // Only speculate on MaxCode's managed adapter. A custom executable may
    // perform other work before the first request.
    let (adapter, version) =
        crate::commands::agent_auto_updates::active_for_agent(AgentType::Codex)?;
    if spec.command != adapter {
        return None;
    }
    let mut hash = Sha256::new();
    let (_, managed_cli) = crate::commands::agent_auto_updates::managed_runtime(AgentType::Codex)?;
    let inherited_cli = std::env::var_os("CODEX_PATH");
    let cli = spec
        .env
        .iter()
        .find(|v| v.name == "CODEX_PATH")
        .map(|v| Path::new(&v.value))
        .or_else(|| inherited_cli.as_deref().map(Path::new))?;
    if cli != managed_cli {
        return None;
    }
    stamp(&mut hash, cli);
    hash.update(version);
    stamp(&mut hash, &adapter);
    let home = crate::parsers::codex::resolve_codex_home_dir_for_env(
        &crate::parsers::AgentEnv::from_overrides(env.clone()),
    );
    for name in ["auth.json", "config.toml", "requirements.toml"] {
        stamp(&mut hash, &home.join(name));
    }
    for dir in cwd.ancestors() {
        stamp(&mut hash, &dir.join(".codex/config.toml"));
    }
    let directory = cwd.canonicalize().ok()?;
    let metadata = directory.metadata().ok()?;
    if !metadata.is_dir() {
        return None;
    }
    hash.update(directory.as_os_str().as_encoded_bytes());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(metadata.dev().to_le_bytes());
        hash.update(metadata.ino().to_le_bytes());
    }
    hash.update(cwd.as_os_str().as_encoded_bytes());
    if let Some(scratch) = scratch {
        for var in &mut spec.env {
            if matches!(var.name.as_str(), "TMPDIR" | "TEMP" | "TMP")
                && Path::new(&var.value) == scratch.path()
            {
                var.value.clear();
            }
        }
    }

    hash.update(serde_json::to_vec(&spec).ok()?);
    Some(hash.finalize().into())
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/codex-standby.contract.rs"]
mod contract;
