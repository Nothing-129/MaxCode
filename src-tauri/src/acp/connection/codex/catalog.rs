//! Share only complete App Server model descriptors, never a thread's choices.
//! The bundled settings-editor catalog has a different schema and account scope.
use super::*;
use crate::acp::{codex_model_catalog, codex_standby::stamp};
use sha2::{Digest, Sha256};
use std::sync::{LazyLock, Mutex};
use tokio::{sync::watch, time::Instant};

type Models = Arc<Vec<Value>>;
pub(super) type Key = [u8; 32];
const FRESH: Duration = Duration::from_secs(10 * 60);
const STALE: Duration = Duration::from_secs(60 * 60);
const FETCH_LIMIT: Duration = Duration::from_secs(30);

// Temporary launch paths, MCP tokens and individual thread preferences must
// not fragment the cache. Hash launch overrides, never store their values.
pub(super) fn scope(agent: &AcpAgent, cwd: &Path, env: &BTreeMap<String, String>) -> Option<Key> {
    let McpServer::Stdio(spec) = agent.launch_spec() else {
        return None;
    };
    let mut hash = Sha256::new();
    stamp(&mut hash, &spec.command);
    // codex_resume_config copies the saved thread choices into CODEX_CONFIG.
    // Normalize only the cache key. The CLI still gets the original values.
    let mut overrides = env.clone();
    if let Some(raw) = overrides
        .remove("CODEX_CONFIG")
        .or_else(|| std::env::var("CODEX_CONFIG").ok())
        .filter(|value| !value.trim().is_empty())
    {
        let mut config = serde_json::from_str::<BTreeMap<String, Value>>(&raw).ok()?;
        config.remove("model");
        config.remove("model_reasoning_effort");
        if !config.is_empty() {
            overrides.insert("CODEX_CONFIG".into(), serde_json::to_string(&config).ok()?);
        }
    }
    hash.update(serde_json::to_vec(&overrides).ok()?);
    let home = crate::parsers::codex::resolve_codex_home_dir_for_env(
        &crate::parsers::AgentEnv::from_overrides(overrides),
    );
    for name in [
        "auth.json",
        "config.toml",
        "requirements.toml",
        codex_model_catalog::CATALOG_REL,
        codex_model_catalog::LEGACY_CATALOG_REL,
    ] {
        stamp(&mut hash, &home.join(name));
    }
    for dir in cwd.ancestors() {
        let config = dir.join(".codex/config.toml");
        if config.try_exists().ok()? {
            stamp(&mut hash, &config);
        }
    }
    Some(hash.finalize().into())
}

#[derive(Clone)]
struct Saved {
    models: Models,
    fetched: Instant,
}

struct Entry {
    started: Instant,
    result: watch::Receiver<Option<Saved>>,
}

static CACHE: LazyLock<Mutex<HashMap<Key, Entry>>> = LazyLock::new(Default::default);

#[derive(Default)]
pub(super) struct Lookup {
    publish: Option<watch::Sender<Option<Saved>>>,
    following: Option<watch::Receiver<Option<Saved>>>,
}

impl Lookup {
    // Return (immediate catalog, should query). Only the first caller owns
    // pagination. Dropping that connection closes its sender and wakes peers.
    pub fn start(&mut self, scope: Option<Key>, provider: Option<&str>) -> (Option<Models>, bool) {
        let (Some(scope), Some(provider)) = (scope, provider) else {
            return (None, true);
        };
        let key: Key = Sha256::new()
            .chain_update(scope)
            .chain_update(provider)
            .finalize()
            .into();
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let mut stale = None;
        if let Some(entry) = cache.get(&key) {
            let mut rx = entry.result.clone();
            let active = rx.has_changed().is_ok();
            let saved = rx.borrow_and_update().clone();
            if let Some(saved) = saved.filter(|s| s.fetched.elapsed() < STALE) {
                if saved.fetched.elapsed() < FRESH {
                    return (Some(saved.models), false);
                }
                stale = Some(saved);
            }
            if entry.started.elapsed() < FETCH_LIMIT && active {
                self.following = Some(rx);
                return (stale.map(|s| s.models), false);
            }
        }
        if cache.len() >= 32 && !cache.contains_key(&key) {
            if let Some(oldest) = cache.iter().min_by_key(|(_, e)| e.started).map(|(k, _)| *k) {
                cache.remove(&oldest);
            }
        }
        let (tx, result) = watch::channel(stale.clone());
        cache.insert(
            key,
            Entry {
                started: Instant::now(),
                result,
            },
        );
        self.publish = Some(tx);
        (stale.map(|s| s.models), true)
    }

    pub fn finish(&mut self, models: Option<Models>) {
        if let (Some(tx), Some(models)) = (self.publish.take(), models) {
            tx.send_replace(Some(Saved {
                models,
                fetched: Instant::now(),
            }));
        }
    }

    pub fn following(&self) -> bool {
        self.following.is_some()
    }

    pub async fn shared(&mut self) -> Option<Models> {
        let rx = self.following.as_mut()?;
        let result = rx
            .changed()
            .await
            .ok()
            .and_then(|_| rx.borrow().as_ref().map(|s| s.models.clone()));
        self.following = None;
        result
    }
}
