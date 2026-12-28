//! Conversation-owned model/thinking/permission choices and Codex/Pi Fast mode. Global
//! selector preferences seed new sessions, never an existing conversation.
use std::collections::BTreeMap;
use std::sync::Arc;

use sea_orm::{
    sea_query::{Expr, ExprTrait},
    ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter,
};
use tokio::sync::RwLock;

use crate::db::{entities::conversation, error::DbError};
use crate::models::AgentType;

use super::session_state::SessionState;
use super::types::{SessionConfigKindInfo, SessionConfigOptionInfo};

/// The standard ACP mode channel is separate from config option ids.
const SESSION_MODE_KEY: &str = "$session_mode";

pub(crate) fn is_permission_config_id(id: &str) -> bool {
    matches!(
        id.replace('-', "_").to_ascii_lowercase().as_str(),
        "mode"
            | "permission"
            | "permissions"
            | "permission_mode"
            | "approval"
            | "approval_mode"
            | "approval_policy"
            | "sandbox"
            | "sandbox_mode"
            | "auto_approve"
    )
}

fn is_permission_option(option: &SessionConfigOptionInfo) -> bool {
    is_permission_config_id(&option.id)
        || matches!(
            option.category.as_deref(),
            Some("mode" | "permission" | "permissions" | "approval" | "sandbox")
        )
}

/// Consume stored mode metadata before passing real config ids to the adapter.
pub fn take_mode_for_connect(
    restoring: bool,
    default: Option<String>,
    values: &mut BTreeMap<String, String>,
) -> Option<String> {
    let saved = values.remove(SESSION_MODE_KEY);
    if restoring {
        saved
    } else {
        default
    }
}

/// codex-acp seeds its permission preset on session creation and resume.
/// Use only known presets confirmed by this conversation's earlier session.
pub(super) fn codex_resume_permission_mode(
    agent_type: AgentType,
    resuming: bool,
    preferences: &BTreeMap<String, String>,
) -> Option<&str> {
    if agent_type != AgentType::Codex || !resuming {
        return None;
    }
    let mode = preferences.get("mode")?.as_str();
    matches!(
        mode,
        "read-only" | "workspace-write" | "agent" | "agent-full-access"
    )
    .then_some(mode)
}

/// codex-acp merges CODEX_CONFIG into thread/resume before returning selectors.
/// Restore the conversation pair there, rather than first resuming with the
/// global default and only correcting it through session/set_config_option.
pub fn codex_resume_config(
    agent_type: AgentType,
    resuming: bool,
    preferences: &BTreeMap<String, String>,
    existing: Option<&str>,
) -> Result<Option<String>, super::error::AcpError> {
    if agent_type != AgentType::Codex || !resuming {
        return Ok(None);
    }
    let Some(model) = preferences.get("model").filter(|v| !v.trim().is_empty()) else {
        return Ok(None);
    };
    let mut config = match existing.filter(|v| !v.trim().is_empty()) {
        Some(raw) => serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(raw)
            .map_err(|_| {
                super::error::AcpError::Protocol("CODEX_CONFIG must be a JSON object".into())
            })?,
        None => serde_json::Map::new(),
    };
    config.insert("model".into(), model.clone().into());
    if let Some(effort) = preferences
        .get("reasoning_effort")
        .filter(|v| !v.trim().is_empty())
    {
        config.insert("model_reasoning_effort".into(), effort.clone().into());
    }
    Ok(Some(serde_json::Value::Object(config).to_string()))
}

pub async fn preferences_for_connect(
    db: &DatabaseConnection,
    agent_type: AgentType,
    conversation_id: Option<i32>,
    session_id: Option<&str>,
    mut defaults: BTreeMap<String, String>,
) -> Result<(Option<conversation::Model>, BTreeMap<String, String>), DbError> {
    if conversation_id.is_none() && session_id.is_none() {
        return Ok((None, defaults));
    }
    let agent = serde_json::to_value(agent_type).map_err(|e| DbError::Validation(e.to_string()))?;
    let mut query = conversation::Entity::find()
        .filter(conversation::Column::AgentType.eq(agent.as_str().unwrap_or_default()))
        .filter(conversation::Column::DeletedAt.is_null());
    query = if let Some(id) = conversation_id {
        query.filter(conversation::Column::Id.eq(id))
    } else {
        query.filter(conversation::Column::ExternalId.eq(session_id.unwrap_or_default()))
    };
    let row = query.one(db).await?;
    if conversation_id.is_some() && row.is_none() {
        return Err(DbError::NotFound("conversation for selected agent".into()));
    }
    let values = row
        .as_ref()
        .and_then(|row| row.model_config.as_deref())
        .map(serde_json::from_str::<BTreeMap<String, String>>)
        .transpose()
        .map_err(|e| DbError::Validation(format!("invalid conversation model config: {e}")))?
        .unwrap_or_default();
    defaults.retain(|id, _| {
        !is_model_config_id(id)
            && !is_conversation_speed(agent_type, id)
            && !is_permission_config_id(id)
            && id != SESSION_MODE_KEY
            && !values.contains_key(id)
    });
    defaults.extend(values);
    // No snapshot yet (including externally imported histories): keep the
    // native session's restored choices, rather than guessing from defaults
    // or `conversation.model`, which only records the initial model.
    Ok((row, defaults))
}

fn is_model_config_id(id: &str) -> bool {
    matches!(
        id,
        "model" | "reasoning_effort" | "thought_level" | "thinking_level" | "effort" | "thinking"
    )
}

pub(super) fn is_codex_speed_toggle_id(agent_type: AgentType, id: &str) -> bool {
    agent_type == AgentType::Codex && matches!(id, "fast-mode" | "fast_mode" | "ultrafast-mode")
}

fn is_conversation_speed(agent_type: AgentType, id: &str) -> bool {
    is_codex_speed_toggle_id(agent_type, id)
        || (agent_type == AgentType::Pi && id == "service_tier")
}

fn model_config_values(
    agent_type: AgentType,
    options: &[SessionConfigOptionInfo],
) -> BTreeMap<String, String> {
    options
        .iter()
        .filter(|option| {
            matches!(option.category.as_deref(), Some("model" | "thought_level"))
                || is_model_config_id(&option.id)
                || is_conversation_speed(agent_type, &option.id)
                || is_permission_option(option)
        })
        .filter_map(|option| match &option.kind {
            SessionConfigKindInfo::Select(select) => {
                Some((option.id.clone(), select.current_value.clone()))
            }
            SessionConfigKindInfo::Boolean(boolean)
                if is_codex_speed_toggle_id(agent_type, &option.id)
                    || is_permission_option(option) =>
            {
                Some((option.id.clone(), boolean.current_value.to_string()))
            }
            SessionConfigKindInfo::Boolean(_) => None,
        })
        .collect()
}

async fn save_model_config(
    db: &DatabaseConnection,
    conversation_id: i32,
    agent_type: AgentType,
    options: &[SessionConfigOptionInfo],
    mode: Option<&str>,
) -> Result<(), DbError> {
    let mut values = model_config_values(agent_type, options);
    // Adapters exposing a config "mode" restore through set_config_option.
    // Mode-only adapters need the standard session/set_mode channel instead.
    if !values.contains_key("mode") {
        if let Some(mode) = mode {
            values.insert(SESSION_MODE_KEY.into(), mode.into());
        }
    }
    if values.is_empty() {
        return Ok(());
    }
    let json = serde_json::to_string(&values).map_err(|e| DbError::Validation(e.to_string()))?;
    conversation::Entity::update_many()
        .col_expr(conversation::Column::ModelConfig, Expr::value(json.clone()))
        .filter(conversation::Column::Id.eq(conversation_id))
        .filter(conversation::Column::DeletedAt.is_null())
        .filter(
            conversation::Column::ModelConfig
                .is_null()
                .or(conversation::Column::ModelConfig.ne(json)),
        )
        .exec(db)
        .await?;
    // Selector persistence is not conversation activity: don't bump updated_at.
    Ok(())
}

pub async fn persist_state(
    db: &DatabaseConnection,
    state: &Arc<RwLock<SessionState>>,
) -> Result<(), DbError> {
    let (conversation_id, agent_type, options, mode) = {
        let state = state.read().await;
        if !state.selectors_ready {
            return Ok(());
        }
        (
            state.conversation_id.or(state.model_config_conversation_id),
            state.agent_type,
            state.config_options.clone(),
            state.current_mode.clone(),
        )
    };
    if let Some(id) = conversation_id {
        save_model_config(
            db,
            id,
            agent_type,
            &options.unwrap_or_default(),
            mode.as_deref(),
        )
        .await?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/conversation-model-memory.contract.rs"]
mod contracts;

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/conversation-fast-mode.contract.rs"]
mod fast_mode_contracts;

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/conversation-permission-memory.contract.rs"]
mod permission_memory_contracts;
