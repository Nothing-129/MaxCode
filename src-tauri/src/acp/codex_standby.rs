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

#[derive(Default)]
struct Slot {
    generation: u64,
    idle: Option<([u8; 32], StandbyProcess)>,
    refill: Option<tokio::task::JoinHandle<()>>,
}

#[derive(Default)]
pub(crate) struct CodexStandby(Mutex<Slot>);

impl Slot {
    fn claim(&mut self, key: [u8; 32]) -> Option<StandbyProcess> {
        self.invalidate();
        let (stored, process) = self.idle.take()?;
        (stored == key).then_some(process)
    }
    fn invalidate(&mut self) {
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
        if let Some((_, process)) = idle {
            process.stop().await;
        }
    }

    pub(super) fn prepare_next(
        self: &Arc<Self>,
        agent: &mut AcpAgent,
        scratch: Option<&LaunchScratch>,
        cwd: &Path,
        env: &BTreeMap<String, String>,
        suggestions: bool,
        ready: tokio::sync::oneshot::Receiver<()>,
    ) {
        let Some(key) = identity(agent, cwd, scratch, env) else {
            return;
        };
        let mut slot = self.0.lock().unwrap();
        agent.standby = slot.claim(key);
        let generation = slot.generation;
        let owner = Arc::downgrade(self);
        let env = env.clone();
        let cwd = cwd.to_owned();
        slot.refill = Some(tokio::spawn(async move {
            if ready.await.is_err() {
                return;
            }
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
            let Ok(plan) = plan else {
                if let Some(scratch) = scratch {
                    scratch.release();
                }
                return;
            };
            if identity(&plan, &cwd, scratch.as_ref(), &env) != Some(key) {
                if let Some(scratch) = scratch {
                    scratch.release();
                }
                return;
            }
            let Some(mut child) = plan.prestart(scratch) else {
                return;
            };
            let request = super::connection::initialize_request(
                AgentType::Codex,
                super::host_tools_policy::HostToolsPolicy::from_env(&env),
            );
            if !matches!(
                tokio::time::timeout(
                    std::time::Duration::from_secs(60),
                    child.initialize(&request)
                )
                .await,
                Ok(Some(()))
            ) {
                return;
            }
            let Some(owner) = owner.upgrade() else {
                return;
            };
            let mut slot = owner.0.lock().unwrap();
            if slot.generation == generation {
                slot.idle = Some((key, child));
            }
        }));
    }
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
