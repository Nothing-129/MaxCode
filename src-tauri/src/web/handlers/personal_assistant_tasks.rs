use std::sync::Arc;

use axum::{extract::Extension, Json};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::app_error::AppCommandError;
use crate::app_state::AppState;
use crate::commands::{folders, personal_assistant, work_task};
use crate::db::entities::folder::FolderKind;
use crate::db::service::folder_service;
use crate::models::{AgentType, WorkTaskConfig, WorkTaskDraft, WorkTaskInfo};

#[derive(Deserialize)]
pub struct TasksParams {
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchParams {
    pub id: String,
    pub folder_id: i32,
    pub title: String,
    pub request: String,
    pub request_id: Option<String>,
}

pub async fn list(
    Extension(state): Extension<Arc<AppState>>,
    Json(params): Json<TasksParams>,
) -> Result<Json<Vec<WorkTaskInfo>>, AppCommandError> {
    let assistant = personal_assistant::get(&state.db.conn, &params.id).await?;
    Ok(Json(
        work_task::work_task_list_for_assistant_core(&state.db, &assistant.id).await?,
    ))
}

pub async fn dispatch(
    Extension(state): Extension<Arc<AppState>>,
    Json(params): Json<DispatchParams>,
) -> Result<Json<WorkTaskInfo>, AppCommandError> {
    if params.title.trim().is_empty() || params.request.trim().is_empty() {
        return Err(AppCommandError::invalid_input(
            "A task title and request are required",
        ));
    }
    let request_id = params
        .request_id
        .as_deref()
        .map(Uuid::parse_str)
        .transpose()
        .map_err(|_| AppCommandError::invalid_input("The request ID must be a UUID"))?
        .map(|id| id.to_string());
    let assistant = personal_assistant::get(&state.db.conn, &params.id).await?;
    if let Some(request_id) = request_id.as_deref() {
        if let Some(task) =
            work_task::work_task_find_assistant_dispatch_core(&state.db, &assistant.id, request_id)
                .await?
        {
            return Ok(Json(task));
        }
    }

    let folder = folder_service::get_folder_by_id(&state.db.conn, params.folder_id)
        .await?
        .ok_or_else(|| AppCommandError::not_found("Project folder not found"))?;
    if folder.kind != FolderKind::Regular || folder.parent_id.is_some() {
        return Err(AppCommandError::invalid_input(
            "Choose a project folder to run this task in a worktree",
        ));
    }
    let head = folders::resolve_git_head(&folder.path).await?;
    if !head.is_repo || head.branch.is_none() {
        return Err(AppCommandError::invalid_input(
            "Choose a Git project that is on a branch",
        ));
    }
    crate::work_task::git::rev_parse(&folder.path, "HEAD")
        .await
        .map_err(|err| {
            AppCommandError::invalid_input("The project needs an initial Git commit")
                .with_detail(err.to_string())
        })?;

    let settings =
        work_task::work_task_settings_effective_core(&state.db, params.folder_id).await?;
    let mut config = task_config(
        assistant.worker,
        &assistant.work_instructions,
        params.request,
    );
    let project_agent = settings
        .default_agent_type
        .as_deref()
        .and_then(AgentType::from_wire)
        .or(folder.default_agent_type);
    if project_agent == Some(assistant.worker) {
        config.mode_id = settings.mode_id;
        config.config_values = settings.config_values;
    }
    let task = work_task::work_task_dispatch_for_assistant_core(
        &state.emitter,
        &state.db,
        WorkTaskDraft {
            folder_id: params.folder_id,
            title: params.title,
            config: json!(config),
        },
        &assistant.id,
        request_id.as_deref(),
    )
    .await?;
    Ok(Json(task))
}

fn task_config(worker: AgentType, work_instructions: &str, request: String) -> WorkTaskConfig {
    let mut prompt_blocks = Vec::with_capacity(2);
    if !work_instructions.trim().is_empty() {
        prompt_blocks.push(json!({
            "type": "text",
            "text": format!("Standing instructions from the personal assistant:\n{work_instructions}"),
        }));
    }
    prompt_blocks.push(json!({ "type": "text", "text": request }));
    WorkTaskConfig {
        display_text: request,
        prompt_blocks,
        agent_type: Some(worker.as_wire().into_owned()),
        ..WorkTaskConfig::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_preserves_the_original_request_separately_from_work_instructions() {
        let request = "  Check only the test data.\nKeep the evidence.\n";
        let config = task_config(
            AgentType::Codex,
            "List the decision and its evidence.",
            request.into(),
        );
        assert_eq!(config.display_text, request);
        assert_eq!(config.agent_type.as_deref(), Some("codex"));
        assert_eq!(config.prompt_blocks.len(), 2);
        assert_eq!(config.prompt_blocks[1]["text"], request);
        assert_eq!(
            config.prompt_blocks[0]["text"],
            "Standing instructions from the personal assistant:\nList the decision and its evidence."
        );
    }
}
