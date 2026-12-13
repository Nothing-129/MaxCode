//! Runtime source for codex's official model catalog.
//!
//! Use the same official CLI as chat and quota, including CODEX_PATH and
//! older managed runtime installations. Fall back to cached/bundled models
//! offline, never to another installation after a known CLI fails.
//!
//! The cache lives under [`crate::paths::maxcode_home_dir`] (not the app data dir)
//! so both the async editor path and the **synchronous** config-write paths can
//! reach it with zero `data_dir` threading.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::Value;

/// On-disk cache freshness window — matches the OpenCode catalog cache.
const CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
/// Upper bound on the CLI catalog query.
const CODEX_TIMEOUT: Duration = Duration::from_secs(15);

fn cache_path() -> PathBuf {
    crate::paths::maxcode_home_dir()
        .join("cache")
        .join("codex")
        .join("bundled-catalog.json")
}

/// Extract the `models` array from a `{"models":[...]}` document, in codex's
/// picker order: `debug models --bundled` prints FILE order, which is not
/// priority order since 0.159.1 (see
/// [`crate::acp::codex_model_catalog::sort_by_priority`]).
fn parse_models(text: &str) -> Option<Vec<Value>> {
    let mut models = serde_json::from_str::<Value>(text)
        .ok()?
        .get("models")?
        .as_array()
        .cloned()?;
    crate::acp::codex_model_catalog::sort_by_priority(&mut models);
    Some(models)
}

fn read_cache(require_fresh: bool) -> Option<Vec<Value>> {
    let path = cache_path();
    let metadata = std::fs::metadata(&path).ok()?;
    if require_fresh {
        let age = metadata
            .modified()
            .ok()
            .and_then(|m| SystemTime::now().duration_since(m).ok())?;
        if age > CACHE_TTL {
            return None;
        }
    }
    let text = std::fs::read_to_string(&path).ok()?;
    parse_models(&text).filter(|m| !m.is_empty())
}

fn write_cache(models: &[Value]) {
    let path = cache_path();
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    if let Ok(text) = serde_json::to_string(&serde_json::json!({ "models": models })) {
        let _ = std::fs::write(&path, text);
    }
}

/// Legacy npm installs may still contain an official CLI in this package.
fn codex_acp_dir(prefix: &Path) -> PathBuf {
    let base = if cfg!(windows) {
        prefix.join("node_modules")
    } else {
        prefix.join("lib").join("node_modules")
    };
    base.join("@agentclientprotocol").join("codex-acp")
}

pub(crate) fn adapter_dir_for_command(command: &Path) -> Option<PathBuf> {
    if let Ok(real) = std::fs::canonicalize(command) {
        for parent in real.ancestors().skip(1) {
            if std::fs::read_to_string(parent.join("package.json"))
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .is_some_and(|value| value["name"] == "@agentclientprotocol/codex-acp")
            {
                return Some(parent.to_path_buf());
            }
        }
    }
    let bin_dir = command.parent()?;
    let prefix = if cfg!(windows) {
        bin_dir
    } else {
        bin_dir.parent()?
    };
    let dir = codex_acp_dir(prefix);
    dir.is_dir().then_some(dir)
}

pub(crate) async fn account_command(
    override_path: Option<&str>,
) -> Option<tokio::process::Command> {
    Some(crate::process::tokio_command(
        crate::commands::acp::codex_cli(override_path).await?,
    ))
}

async fn query_models(mut cmd: tokio::process::Command) -> Option<Vec<Value>> {
    cmd.args(["debug", "models", "--bundled"])
        .kill_on_drop(true);
    let output = tokio::time::timeout(CODEX_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_models(&String::from_utf8_lossy(&output.stdout)).filter(|models| !models.is_empty())
}

/// Resolve the official codex catalog with the live → cache → bundled-snapshot
/// fallback chain. Infallible. Used by the editor (may spawn codex + refresh the
/// cache); the write paths use the sync [`cached_or_bundled_snapshot`] instead.
pub async fn runtime_catalog(force_refresh: bool, override_path: Option<&str>) -> Vec<Value> {
    // A fresh cache can still belong to the previous CLI when CODEX_PATH
    // has just changed. Ask the selected executable directly in that case.
    if !force_refresh && override_path.is_none() && std::env::var_os("CODEX_PATH").is_none() {
        if let Some(fresh) = read_cache(true) {
            return fresh;
        }
    }
    if let Some(models) = refresh_live_catalog(override_path).await {
        return models;
    }
    read_cache(false).unwrap_or_else(crate::acp::codex_model_catalog::bundled_snapshot_models)
}

/// Re-read the catalog from the installed codex and store it in the cache.
/// `None` when no live catalog could be produced — unlike [`runtime_catalog`]
/// this never falls back, so a caller about to rewrite files from the result
/// can tell a real refresh from a stale cache or the compiled-in snapshot.
pub async fn refresh_live_catalog(override_path: Option<&str>) -> Option<Vec<Value>> {
    let models = query_models(account_command(override_path).await?).await?;
    write_cache(&models);
    Some(models)
}

/// Synchronous catalog for the config-write paths: the on-disk cache (kept warm
/// by the editor's [`runtime_catalog`] fetch), else the bundled snapshot. Never
/// spawns a subprocess, so saving stays fast and works from sync contexts.
pub fn cached_or_bundled_snapshot() -> Vec<Value> {
    read_cache(false).unwrap_or_else(crate::acp::codex_model_catalog::bundled_snapshot_models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_models_extracts_array() {
        assert_eq!(
            parse_models(r#"{"models":[{"slug":"a"}]}"#).unwrap().len(),
            1
        );
        assert!(parse_models("not json").is_none());
        assert!(parse_models(r#"{"nope":1}"#).is_none());
    }

    /// `debug models --bundled` prints file order; the editor, the cache and
    /// the catalog writers all read position as codex's rank.
    #[test]
    fn parse_models_returns_codex_priority_order() {
        let models = parse_models(
            r#"{"models":[{"slug":"astra","priority":2},{"slug":"sol","priority":1},{"slug":"x"},{"slug":"luna","priority":2}]}"#,
        )
        .unwrap();
        let slugs: Vec<&str> = models.iter().map(|m| m["slug"].as_str().unwrap()).collect();
        // Ascending, ties in file order, no priority last.
        assert_eq!(slugs, ["sol", "astra", "luna", "x"]);
    }

    #[test]
    fn cached_or_bundled_falls_back_to_snapshot() {
        // Whatever the cache state, the fallback guarantees a non-empty catalog
        // (the compiled-in snapshot), so callers never get an empty list.
        assert!(!cached_or_bundled_snapshot().is_empty());
    }
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/codex-managed-catalog-source.contract.rs"]
mod maxcode_codex_managed_catalog_source_contract;
