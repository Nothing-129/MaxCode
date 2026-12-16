//! Keep private profiles out of historical conversation text.
use crate::db::entities::personal_assistant as assistant;
use crate::models::message::{ContentBlock, MessageTurn, TurnRole};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};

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
