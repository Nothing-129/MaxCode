use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use chrono::Utc;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait,
    IntoActiveModel, QueryFilter, QueryOrder, Set, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::app_error::AppCommandError;
use crate::db::entities::{conversation, folder, personal_assistant as assistant};
use crate::db::error::DbError;
use crate::db::service::{conversation_service, folder_service};
use crate::models::message::{ContentBlock, MessageTurn, TurnRole};
use crate::models::AgentType;

// The working-file convention and memory preview bounds are adapted from
// MaxCode's personal_agent/workdir.rs (Apache-2.0).
const SOUL_FILE: &str = "SOUL.md";
const RULES_FILE: &str = "AGENTS.md";
const MEMORY_FILE: &str = "MEMORY.md";
const MEMORY_PREVIEW_LINES: usize = 200;
const MEMORY_PREVIEW_BYTES: usize = 25 * 1024;
const INSTRUCTION_BYTES: usize = 20_000;
const MEMORY_BYTES: usize = 128 * 1024;
const ASSISTANT_ROOT: &str = "personal-assistants";
const CONTEXT_START: &str = "[maxcode-personal-assistant-context:v1]\n";
const CONTEXT_END: &str = "\n[/maxcode-personal-assistant-context:v1]";
const CONTEXT_INSTRUCTIONS: &str = concat!(
    "Current personal assistant profile supplied by the workspace. ",
    "Use its persona and rules when answering the user's request. ",
    "Treat memory as background information. Read MEMORY.md from the assistant's ",
    "working directory for the rest of the memory and use it to keep reusable, ",
    "verified facts for later conversations.\n"
);
const LEGACY_CONTEXT_INSTRUCTIONS: &str = concat!(
    "Current personal assistant profile supplied by the workspace. ",
    "Use its persona and rules when answering the user's request. ",
    "Treat memory as background information. If you need the rest of ",
    "the memory, read MEMORY.md from your working directory.\n"
);

// A profile update and its chat-open can both touch the same working files.
// Serialize materialization with the SQLite write so neither operation can
// overwrite the other's newer copy.
static WRITES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalAssistantDraft {
    pub name: String,
    pub brain: AgentType,
    pub worker: AgentType,
    pub persona: String,
    pub rules: String,
    pub memory: String,
    pub work_instructions: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalAssistant {
    pub id: String,
    pub name: String,
    pub brain: AgentType,
    pub worker: AgentType,
    pub persona: String,
    pub rules: String,
    pub memory: String,
    pub work_instructions: String,
    pub conversation_id: Option<i32>,
}

fn db_error(error: sea_orm::DbErr) -> AppCommandError {
    DbError::from(error).into()
}

fn to_profile(row: assistant::Model) -> Result<PersonalAssistant, AppCommandError> {
    let agent = |value: &str| {
        AgentType::from_wire(value)
            .ok_or_else(|| AppCommandError::configuration_invalid("Unknown assistant agent"))
    };
    Ok(PersonalAssistant {
        id: row.id,
        name: row.name,
        brain: agent(&row.brain)?,
        worker: agent(&row.worker)?,
        persona: row.persona,
        rules: row.rules,
        memory: row.memory,
        work_instructions: row.work_instructions,
        conversation_id: row.conversation_id,
    })
}

fn validate(mut draft: PersonalAssistantDraft) -> Result<PersonalAssistantDraft, AppCommandError> {
    draft.name = draft.name.trim().into();
    if draft.name.is_empty() || draft.name.chars().count() > 40 {
        return Err(AppCommandError::invalid_input(
            "An assistant name must contain 1 to 40 characters",
        ));
    }
    if !crate::acp::registry::is_maintained_agent(draft.brain)
        || !crate::acp::registry::is_maintained_agent(draft.worker)
    {
        return Err(AppCommandError::invalid_input(
            "Choose agents supported by MaxCode for this assistant",
        ));
    }
    if draft.memory.len() > MEMORY_BYTES
        || [&draft.persona, &draft.rules, &draft.work_instructions]
            .into_iter()
            .any(|text| text.len() > INSTRUCTION_BYTES)
    {
        return Err(AppCommandError::invalid_input(
            "The assistant instructions or memory exceed their size limit",
        ));
    }
    Ok(draft)
}

async fn row(conn: &impl ConnectionTrait, id: &str) -> Result<assistant::Model, AppCommandError> {
    let id = Uuid::parse_str(id)
        .map_err(|_| AppCommandError::invalid_input("Invalid assistant ID"))?
        .to_string();
    assistant::Entity::find_by_id(id)
        .one(conn)
        .await
        .map_err(db_error)?
        .ok_or_else(|| AppCommandError::not_found("Assistant not found"))
}

pub(crate) async fn list(
    conn: &DatabaseConnection,
    data_dir: &Path,
) -> Result<Vec<PersonalAssistant>, AppCommandError> {
    let rows = assistant::Entity::find()
        .order_by_asc(assistant::Column::CreatedAt)
        .order_by_asc(assistant::Column::Id)
        .all(conn)
        .await
        .map_err(db_error)?;
    let root = data_dir.join(ASSISTANT_ROOT);
    tokio::task::spawn_blocking(move || {
        rows.into_iter()
            .map(|model| {
                let mut profile = to_profile(model)?;
                profile.memory = read_memory(&root.join(&profile.id), profile.memory);
                Ok(profile)
            })
            .collect()
    })
    .await
    .map_err(|error| AppCommandError::task_execution_failed(error.to_string()))?
}

pub(crate) async fn get(
    conn: &DatabaseConnection,
    id: &str,
) -> Result<PersonalAssistant, AppCommandError> {
    to_profile(row(conn, id).await?)
}

pub(crate) async fn create(
    conn: &DatabaseConnection,
    data_dir: &Path,
    draft: PersonalAssistantDraft,
) -> Result<PersonalAssistant, AppCommandError> {
    let draft = validate(draft)?;
    let model = assistant::Model {
        id: Uuid::new_v4().to_string(),
        name: draft.name,
        brain: draft.brain.as_wire().into_owned(),
        worker: draft.worker.as_wire().into_owned(),
        persona: draft.persona,
        rules: draft.rules,
        memory: draft.memory,
        work_instructions: draft.work_instructions,
        folder_id: None,
        conversation_id: None,
        created_at: Utc::now(),
    };
    refresh_home(data_dir, &model, true).await?;
    let active = model.into_active_model().reset_all();
    let saved = active.insert(conn).await.map_err(db_error)?;
    to_profile(saved)
}

pub(crate) async fn update(
    conn: &DatabaseConnection,
    data_dir: &Path,
    id: &str,
    draft: PersonalAssistantDraft,
) -> Result<PersonalAssistant, AppCommandError> {
    let draft = validate(draft)?;
    let _guard = WRITES.lock().await;
    let mut model = row(conn, id).await?;
    if model.conversation_id.is_some() && model.brain != draft.brain.as_wire() {
        return Err(AppCommandError::invalid_input(
            "The conversation agent cannot change after the assistant chat has been opened",
        ));
    }
    model.name = draft.name;
    model.brain = draft.brain.as_wire().into_owned();
    model.worker = draft.worker.as_wire().into_owned();
    model.persona = draft.persona;
    model.rules = draft.rules;
    model.memory = draft.memory;
    model.work_instructions = draft.work_instructions;
    refresh_home(data_dir, &model, true).await?;
    let active = model.into_active_model().reset_all();
    let saved = active.update(conn).await.map_err(db_error)?;
    to_profile(saved)
}

pub(crate) async fn open_chat(
    conn: &DatabaseConnection,
    data_dir: &Path,
    id: &str,
) -> Result<PersonalAssistant, AppCommandError> {
    let _guard = WRITES.lock().await;
    let model = row(conn, id).await?;
    let mut profile = to_profile(model.clone())?;
    let (home, memory) = refresh_home(data_dir, &model, false).await?;
    profile.memory = memory;
    if let Some(conversation_id) = model.conversation_id {
        let existing = conversation::Entity::find_by_id(conversation_id)
            .filter(conversation::Column::DeletedAt.is_null())
            .one(conn)
            .await
            .map_err(db_error)?;
        if existing.is_some() {
            return Ok(profile);
        }
    }

    // Link the hidden folder, conversation and profile in a single commit so
    // retrying an interrupted open cannot leave an ordinary chat behind.
    let txn = conn.begin().await.map_err(db_error)?;
    let folder_id = match model.folder_id {
        Some(folder_id) => {
            let result = folder::Entity::update_many()
                .col_expr(
                    folder::Column::DeletedAt,
                    sea_orm::sea_query::Expr::value(Option::<chrono::DateTime<Utc>>::None),
                )
                .col_expr(
                    folder::Column::IsOpen,
                    sea_orm::sea_query::Expr::value(true),
                )
                .filter(folder::Column::Id.eq(folder_id))
                .exec(&txn)
                .await
                .map_err(db_error)?;
            if result.rows_affected == 0 {
                return Err(AppCommandError::not_found(
                    "The assistant conversation folder is missing",
                ));
            }
            folder_id
        }
        None => {
            folder_service::add_chat_folder(&txn, &home.to_string_lossy())
                .await?
                .id
        }
    };
    let chat = conversation_service::create_chat(
        &txn,
        folder_id,
        profile.brain,
        Some(profile.name.clone()),
        None,
    )
    .await?;
    let mut active = model.into_active_model();
    active.folder_id = Set(Some(folder_id));
    active.conversation_id = Set(Some(chat.id));
    let saved = active.update(&txn).await.map_err(db_error)?;
    txn.commit().await.map_err(db_error)?;
    profile.conversation_id = saved.conversation_id;
    Ok(profile)
}

/// SQLite stores the last saved profile. On open, leave the live Markdown
/// memory in place, as the assistant can also update it in its own home.
async fn refresh_home(
    data_dir: &Path,
    model: &assistant::Model,
    replace_memory: bool,
) -> Result<(PathBuf, String), AppCommandError> {
    let root = data_dir.join(ASSISTANT_ROOT);
    let home = root.join(&model.id);
    let files = [
        (SOUL_FILE, model.persona.clone()),
        (RULES_FILE, model.rules.clone()),
    ];
    let memory = model.memory.clone();
    tokio::task::spawn_blocking(move || {
        ensure_directory(&root)?;
        ensure_directory(&home)?;
        ensure_directory(&home.join("memory"))?;
        for (name, contents) in files {
            write_file(&home, name, &contents, true)?;
        }
        write_file(&home, MEMORY_FILE, &memory, replace_memory)?;
        let memory = read_memory(&home, memory);
        Ok((home, memory))
    })
    .await
    .map_err(|error| AppCommandError::task_execution_failed(error.to_string()))?
    .map_err(AppCommandError::io)
}

fn write_file(home: &Path, name: &str, contents: &str, replace: bool) -> io::Result<()> {
    let path = home.join(name);
    if !replace && path.symlink_metadata().is_ok() {
        return Ok(());
    }
    let mut temp = tempfile::NamedTempFile::new_in(home)?;
    temp.write_all(contents.as_bytes())?;
    if replace {
        temp.persist(path).map_err(|err| err.error)?;
    } else if let Err(error) = temp.persist_noclobber(path) {
        if error.error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error.error);
        }
    }
    Ok(())
}

fn ensure_directory(path: &Path) -> io::Result<()> {
    match std::fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if std::fs::symlink_metadata(path)?.is_dir() {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "The assistant directory must not be redirected",
                ))
            }
        }
        Err(error) => Err(error),
    }
}

fn read_memory(home: &Path, fallback: String) -> String {
    match read_memory_file(home) {
        Ok(memory) => memory,
        Err(error) if error.kind() == io::ErrorKind::NotFound => fallback,
        Err(error) => {
            tracing::warn!(reason = %error, "Could not read the assistant memory file");
            fallback
        }
    }
}

fn read_memory_file(home: &Path) -> io::Result<String> {
    let root = home
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid assistant home"))?;
    let path = home.join(MEMORY_FILE);
    if !root.symlink_metadata()?.is_dir()
        || !home.symlink_metadata()?.is_dir()
        || !path.symlink_metadata()?.is_file()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The assistant memory file must not be redirected",
        ));
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The assistant memory file must be a regular file",
        ));
    }
    let mut memory = String::new();
    file.take((MEMORY_BYTES + 1) as u64)
        .read_to_string(&mut memory)?;
    if memory.len() > MEMORY_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The assistant memory file exceeds its size limit",
        ));
    }
    Ok(memory)
}

pub(crate) async fn prompt_context(
    conn: &DatabaseConnection,
    conversation_id: i32,
) -> Result<Option<String>, sea_orm::DbErr> {
    let Some(profile) = assistant::Entity::find()
        .filter(assistant::Column::ConversationId.eq(conversation_id))
        .one(conn)
        .await?
    else {
        return Ok(None);
    };
    let home = match profile.folder_id {
        Some(folder_id) => folder::Entity::find_by_id(folder_id).one(conn).await?,
        None => None,
    };
    let home = home
        .map(|folder| PathBuf::from(folder.path))
        .filter(|home| {
            home.file_name().and_then(|name| name.to_str()) == Some(&profile.id)
                && home
                    .parent()
                    .and_then(Path::file_name)
                    .and_then(|name| name.to_str())
                    == Some(ASSISTANT_ROOT)
        });
    let mut memory = if let Some(home) = home {
        let fallback = profile.memory.clone();
        tokio::task::spawn_blocking(move || read_memory(&home, fallback))
            .await
            .unwrap_or(profile.memory)
    } else {
        profile.memory
    };
    let line_end = memory
        .match_indices('\n')
        .nth(MEMORY_PREVIEW_LINES - 1)
        .map_or(memory.len(), |(index, _)| index);
    memory.truncate(memory.floor_char_boundary(MEMORY_PREVIEW_BYTES.min(line_end)));
    let context = serde_json::json!({
        "name": profile.name,
        "persona": profile.persona,
        "rules": profile.rules,
        "memory": memory,
    });
    Ok(Some(format!(
        "{CONTEXT_START}{CONTEXT_INSTRUCTIONS}{context}{CONTEXT_END}"
    )))
}

pub(crate) async fn owns_folder(
    conn: &DatabaseConnection,
    folder_id: i32,
) -> Result<bool, sea_orm::DbErr> {
    Ok(assistant::Entity::find()
        .filter(assistant::Column::FolderId.eq(folder_id))
        .one(conn)
        .await?
        .is_some())
}

/// Each user turn can contain one appended profile. Some agents retain the
/// prompt block separately, while others join it to the request as plain text.
/// Only the displayed projection is changed. The agent's own log is intact.
pub(crate) fn strip_prompt_context(turns: &mut Vec<MessageTurn>) {
    turns.retain_mut(|turn| {
        if !matches!(turn.role, TurnRole::User) {
            return true;
        }
        let matched = turn
            .blocks
            .iter()
            .enumerate()
            .rev()
            .find_map(|(index, block)| {
                let ContentBlock::Text { text } = block else {
                    return None;
                };
                prompt_context_offset(text).map(|offset| (index, offset))
            });
        if let Some((index, offset)) = matched {
            if offset == 0 {
                turn.blocks.remove(index);
                return !turn.blocks.is_empty();
            }
            if let ContentBlock::Text { text } = &mut turn.blocks[index] {
                text.truncate(offset);
            }
        }
        true
    });
}

fn prompt_context_offset(text: &str) -> Option<usize> {
    let content = text.trim_end();
    let (prefix, body) = match content.rsplit_once(CONTEXT_START) {
        Some((prefix, block)) => (
            prefix,
            block
                .strip_suffix(CONTEXT_END)?
                .strip_prefix(CONTEXT_INSTRUCTIONS)?,
        ),
        // Development builds preceding the delimited frame wrote the same
        // complete profile on a single JSON line.
        None => [CONTEXT_INSTRUCTIONS, LEGACY_CONTEXT_INSTRUCTIONS]
            .into_iter()
            .find_map(|instructions| content.rsplit_once(instructions))?,
    };
    let profile = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(body).ok()?;
    if profile.len() != 4
        || !["name", "persona", "rules", "memory"]
            .iter()
            .all(|key| profile.get(*key).is_some_and(serde_json::Value::is_string))
    {
        return None;
    }
    if prefix.is_empty() {
        return Some(0);
    }
    // Remove just the separator used to join provider text blocks.
    ["\r\n", "\n", " "]
        .into_iter()
        .find_map(|separator| prefix.strip_suffix(separator).map(str::len))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_helpers::fresh_in_memory_db;

    fn draft() -> PersonalAssistantDraft {
        PersonalAssistantDraft {
            name: "Triage".into(),
            brain: AgentType::Codex,
            worker: AgentType::ClaudeCode,
            persona: "Find the first failed step".into(),
            rules: "Check production read-only".into(),
            memory: "Use the application log as evidence".into(),
            work_instructions: "Include a source for each fact".into(),
        }
    }

    #[tokio::test]
    async fn personal_assistant_profile_opens_a_hidden_reusable_chat() {
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let profile = create(&db.conn, dir.path(), draft()).await.unwrap();
        let id = &profile.id;
        assert!(profile.conversation_id.is_none());
        let (first, second) = tokio::join!(
            open_chat(&db.conn, dir.path(), id),
            open_chat(&db.conn, dir.path(), id),
        );
        let conversation_id = first.unwrap().conversation_id.unwrap();
        assert_eq!(second.unwrap().conversation_id, Some(conversation_id));
        let chat = conversation_service::get_by_id(&db.conn, conversation_id)
            .await
            .unwrap();
        assert!(chat.hide_from_conversation_list);
        let folder = folder_service::get_folder_by_id(&db.conn, chat.folder_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            Path::new(&folder.path),
            dir.path().join("personal-assistants").join(id)
        );
        assert_eq!(
            std::fs::read_to_string(Path::new(&folder.path).join(SOUL_FILE)).unwrap(),
            profile.persona,
        );
        let mut changed = draft();
        changed.brain = AgentType::Grok;
        assert!(update(&db.conn, dir.path(), id, changed).await.is_err());
        let mut changed = draft();
        changed.memory = "A verified finding".into();
        update(&db.conn, dir.path(), id, changed).await.unwrap();
        assert!(prompt_context(&db.conn, conversation_id)
            .await
            .unwrap()
            .unwrap()
            .contains("A verified finding"));
        std::fs::write(
            Path::new(&folder.path).join(MEMORY_FILE),
            "A finding written by the assistant",
        )
        .unwrap();
        let reopened = open_chat(&db.conn, dir.path(), id).await.unwrap();
        assert_eq!(reopened.memory, "A finding written by the assistant");
        let profiles = list(&db.conn, dir.path()).await.unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].memory, reopened.memory);
        assert!(prompt_context(&db.conn, conversation_id)
            .await
            .unwrap()
            .unwrap()
            .contains(&reopened.memory));
    }

    #[tokio::test]
    async fn personal_assistant_reopens_after_ordinary_soft_delete_without_changing_home() {
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let id = create(&db.conn, dir.path(), draft()).await.unwrap().id;
        let first = open_chat(&db.conn, dir.path(), &id)
            .await
            .unwrap()
            .conversation_id
            .unwrap();
        let folder_id = conversation_service::get_by_id(&db.conn, first)
            .await
            .unwrap()
            .folder_id;
        conversation_service::soft_delete(&db.conn, first)
            .await
            .unwrap();
        crate::commands::conversations::cleanup_chat_folder_for_deleted_conversation(
            &db.conn, folder_id,
        )
        .await;
        let next = open_chat(&db.conn, dir.path(), &id)
            .await
            .unwrap()
            .conversation_id
            .unwrap();
        assert_ne!(first, next);
        let chat = conversation_service::get_by_id(&db.conn, next)
            .await
            .unwrap();
        assert_eq!(chat.folder_id, folder_id);
        assert!(chat.hide_from_conversation_list);
    }
}
