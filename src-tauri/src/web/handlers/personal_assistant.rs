use std::sync::Arc;

use axum::{Extension, Json};
use serde::Deserialize;

use crate::app_error::AppCommandError;
use crate::app_state::AppState;
use crate::commands::personal_assistant::{
    self as assistants, PersonalAssistant, PersonalAssistantDraft,
};

#[derive(Deserialize)]
pub struct CreateRequest {
    draft: PersonalAssistantDraft,
}

#[derive(Deserialize)]
pub struct UpdateRequest {
    id: String,
    draft: PersonalAssistantDraft,
}

#[derive(Deserialize)]
pub struct OpenChatRequest {
    id: String,
}

pub async fn list(
    Extension(state): Extension<Arc<AppState>>,
) -> Result<Json<Vec<PersonalAssistant>>, AppCommandError> {
    Ok(Json(
        assistants::list(&state.db.conn, &state.data_dir).await?,
    ))
}

pub async fn create(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<CreateRequest>,
) -> Result<Json<PersonalAssistant>, AppCommandError> {
    let assistant = assistants::create(&state.db.conn, &state.data_dir, request.draft).await?;
    Ok(Json(assistant))
}

pub async fn update(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<UpdateRequest>,
) -> Result<Json<PersonalAssistant>, AppCommandError> {
    let assistant =
        assistants::update(&state.db.conn, &state.data_dir, &request.id, request.draft).await?;
    Ok(Json(assistant))
}

pub async fn open_chat(
    Extension(state): Extension<Arc<AppState>>,
    Json(request): Json<OpenChatRequest>,
) -> Result<Json<PersonalAssistant>, AppCommandError> {
    let assistant = assistants::open_chat(&state.db.conn, &state.data_dir, &request.id).await?;
    if let Some(id) = assistant.conversation_id {
        crate::commands::conversations::emit_conversation_upsert(
            &state.emitter,
            &state.db.conn,
            id,
        )
        .await;
    }
    Ok(Json(assistant))
}
