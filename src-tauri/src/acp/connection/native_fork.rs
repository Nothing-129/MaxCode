//! Prepare an independent CLI process. No change to the current process or
//! parent transcript until the new identity has passed the normal handshake.
use super::*;
use crate::acp::fork::ForkPoint;
use crate::parsers::{claude, pi::PiParser, AgentEnv};
use serde_json::Value;
use std::sync::atomic::{AtomicU32, Ordering::SeqCst};

pub(super) struct Plan {
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub args: Vec<String>,
    pub published: Arc<AtomicU32>,
    pub companion: Option<Value>,
}

pub(super) struct Candidate {
    pub agent: AcpAgent,
    pub id: String,
    pub pid: Arc<AtomicU32>,
    // Pi opens this during initialization. It is never a user-owned file.
    pub _prefix: Option<tempfile::NamedTempFile>,
}

fn missing() -> AcpError {
    AcpError::protocol("The selected native fork point could not be verified")
}

fn claude_uuid(path: &Path, point: &ForkPoint) -> Option<String> {
    use std::io::{BufRead, BufReader};
    let file = std::fs::File::open(path).ok()?;
    let mut matched = None;
    for line in BufReader::new(file).lines() {
        let value: Value = serde_json::from_str(&line.ok()?).ok()?;
        if value["type"] != "assistant" || value["isSidechain"] == true {
            continue;
        }
        if value["message"]["id"] == point.message_id || value["uuid"] == point.message_id {
            // An API response may span several assistant records. Keep all of
            // its content, selecting the last physical UUID for that message.
            matched = Some(
                uuid::Uuid::parse_str(value["uuid"].as_str()?)
                    .ok()?
                    .to_string(),
            );
        }
    }
    matched
}

impl Plan {
    pub async fn candidate(
        &self,
        pi: bool,
        parent: &str,
        at: Option<ForkPoint>,
    ) -> Result<Candidate, AcpError> {
        uuid::Uuid::parse_str(parent).map_err(|_| missing())?;
        let vars = AgentEnv::from_overrides(self.env.clone());
        let parent = parent.to_owned();
        let id = uuid::Uuid::new_v4().to_string();
        let (extra, prefix) = tokio::task::spawn_blocking(move || {
            let mut extra = Vec::<String>::new();
            let mut prefix = None;
            if pi {
                let path = PiParser::for_env(&vars)
                    .native_session_file(&parent)
                    .ok_or_else(missing)?;
                if let Some(point) = at {
                    prefix = Some(
                        PiParser::fork_prefix(&path, &parent, &point.message_id)
                            .ok_or_else(missing)?,
                    );
                }
                let source = prefix.as_ref().map_or(path.as_path(), |f| f.path());
                extra.extend(["--fork".into(), source.to_str().ok_or_else(missing)?.into()]);
            } else {
                let root = claude::resolve_claude_projects_dir_for_env(&vars);
                let path = claude::find_session_file_in(&root, &parent).ok_or_else(missing)?;
                extra.extend(["--resume".into(), parent, "--fork-session".into()]);
                if let Some(point) = at {
                    let uuid = claude_uuid(&path, &point).ok_or_else(missing)?;
                    extra.extend(["--resume-session-at".into(), uuid]);
                }
            }
            Ok::<_, AcpError>((extra, prefix))
        })
        .await
        .map_err(|_| missing())??;
        let scratch = crate::acp::scratch_dir::create();
        let mut args: Vec<_> = merge_agent_env(&[], &self.env, scratch.as_ref().map(|d| d.path()))
            .into_iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect();
        args.extend(self.args.iter().cloned());
        args.extend(extra);
        args.extend(["--session-id".into(), id.clone()]);
        let pid = Arc::new(AtomicU32::new(0));
        let spawned = pid.clone();
        let reaped = pid.clone();
        let published = self.published.clone();
        let scratch = std::sync::Mutex::new(scratch);
        let agent = AcpAgent::from_args(args.iter().map(String::as_str))
            .map_err(|e| AcpError::SpawnFailed(e.to_string()))?
            .with_current_dir(&self.cwd)
            .on_spawn(move |p| spawned.store(p, SeqCst))
            .on_exit(move || {
                let p = reaped.swap(0, SeqCst);
                let _ = published.compare_exchange(p, 0, SeqCst, SeqCst);
                if let Ok(mut held) = scratch.lock() {
                    if let Some(dir) = held.take() {
                        dir.release();
                    }
                }
            });
        Ok(Candidate {
            agent,
            id,
            pid,
            _prefix: prefix,
        })
    }
}
