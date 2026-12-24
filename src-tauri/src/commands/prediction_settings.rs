//! One prediction profile per MaxCode database. Only View crosses the read API.
use crate::db::error::DbError;
use crate::{
    acp::types::PredictionConfig, app_error::AppCommandError, db::service::app_metadata_service,
};
use sea_orm::{ConnectionTrait, DatabaseConnection, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const KEY: &str = "system_prediction_model_settings";
const OLD_DEFAULT: &str = include_str!("../acp/connection/codex/suggestion-prompt.txt");
const DEFAULT: &str = include_str!("../acp/prediction-prompt.txt");

fn upgrade_default_prompt(config: &mut PredictionConfig) {
    if config.prompt.trim() == OLD_DEFAULT.trim() {
        config.prompt = DEFAULT.trim_end().to_owned();
    }
}

#[derive(Deserialize, Serialize)]
struct Stored {
    enabled: bool,
    config: PredictionConfig,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub revision: String,
    pub enabled: bool,
    base_url: String,
    model: String,
    api_key_configured: bool,
    prompt: String,
    headers: BTreeMap<String, String>,
    params: serde_json::Map<String, serde_json::Value>,
}

impl From<Stored> for View {
    fn from(stored: Stored) -> Self {
        let c = stored.config;
        Self {
            revision: c.client_id,
            enabled: stored.enabled,
            base_url: c.base_url,
            model: c.model,
            api_key_configured: !c.api_key.is_empty(),
            prompt: c.prompt,
            headers: c
                .headers
                .into_keys()
                .map(|name| (name, String::new()))
                .collect(),
            params: c.params,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    revision: Option<String>,
    enabled: Option<bool>,
    config: Option<PredictionConfig>,
    #[serde(default)]
    clear_api_key: bool,
}

async fn load(conn: &impl sea_orm::ConnectionTrait) -> Result<Option<Stored>, AppCommandError> {
    app_metadata_service::get_value_conn(conn, KEY)
        .await?
        .map(|raw| {
            let mut stored: Stored = serde_json::from_str(&raw).map_err(|_| {
                AppCommandError::configuration_invalid("Invalid saved prediction profile")
            })?;
            upgrade_default_prompt(&mut stored.config);
            Ok(stored)
        })
        .transpose()
}

pub async fn get(conn: &DatabaseConnection) -> Result<Option<View>, AppCommandError> {
    Ok(load(conn).await?.map(View::from))
}

pub async fn runtime(
    conn: &DatabaseConnection,
) -> Result<Option<PredictionConfig>, AppCommandError> {
    Ok(load(conn).await?.filter(|s| s.enabled).map(|mut s| {
        s.config.source = Some(conn.clone());
        s.config
    }))
}

pub(crate) async fn is_current(config: &PredictionConfig) -> bool {
    let Some(conn) = &config.source else {
        return true;
    };
    matches!(load(conn).await, Ok(Some(saved)) if saved.enabled && saved.config.client_id == config.client_id)
}

fn merge(old: Option<Stored>, update: Update) -> Result<Stored, AppCommandError> {
    let invalid = || AppCommandError::invalid_input("Invalid prediction model settings");
    if old.as_ref().map(|s| &s.config.client_id) != update.revision.as_ref() {
        return Err(AppCommandError::invalid_input(
            "Prediction settings changed. Reload before saving.",
        ));
    }
    let enabled = update
        .enabled
        .unwrap_or_else(|| old.as_ref().is_some_and(|s| s.enabled));
    let mut config = if let Some(mut draft) = update.config {
        draft.base_url = draft.base_url.trim().trim_end_matches('/').to_owned();
        let url = reqwest::Url::parse(&draft.base_url).map_err(|_| invalid())?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || draft.model.trim().is_empty()
            || draft.prompt.trim().is_empty()
            || draft.prompt.len() > 32000
        {
            return Err(invalid());
        }
        // Do not carry credentials to any different URL, even for a test.
        if let Some(previous) = old
            .map(|s| s.config)
            .filter(|c| c.base_url == draft.base_url)
        {
            if draft.api_key.is_empty() && !update.clear_api_key {
                draft.api_key = previous.api_key;
            }
            for (key, value) in &mut draft.headers {
                if value.is_empty() {
                    if let Some(secret) = previous.headers.get(key) {
                        value.clone_from(secret);
                    }
                }
            }
        }
        draft
    } else {
        old.ok_or_else(invalid)?.config
    };
    // Reuse the existing wire field as an opaque profile generation. Never
    // accept a caller-supplied generation, or reuse one after toggling off/on.
    upgrade_default_prompt(&mut config);
    config.client_id = uuid::Uuid::new_v4().to_string();
    Ok(Stored { enabled, config })
}

pub async fn save(conn: &DatabaseConnection, update: Update) -> Result<View, AppCommandError> {
    let tx = conn.begin().await.map_err(DbError::from)?;
    let stored = merge(load(&tx).await?, update)?;
    let raw = serde_json::to_string(&stored)
        .map_err(|_| AppCommandError::invalid_input("Invalid prediction settings"))?;
    app_metadata_service::upsert_value(&tx, KEY, &raw).await?;
    // Saving or toggling rotates the revision, including for in-flight offers.
    tx.execute_unprepared("DELETE FROM reply_cache")
        .await
        .map_err(DbError::from)?;
    tx.commit().await.map_err(DbError::from)?;
    Ok(stored.into())
}

pub async fn test(conn: &DatabaseConnection, update: Update) -> Result<String, AppCommandError> {
    let config = merge(load(conn).await?, update)?.config;
    crate::acp::test_prediction(config)
        .await
        .ok_or_else(|| AppCommandError::task_execution_failed("No valid suggestion returned"))
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/shared-prediction-settings.contract.rs"]
mod contract;
