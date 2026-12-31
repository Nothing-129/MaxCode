//! Reconstruct the visible timeline without modifying the original agent files.
use crate::{
    acp::session_info::SessionMessages,
    app_error::AppCommandError,
    commands::{
        chat_context::history_page,
        conversations::{get_folder_conversation_core, load_folder_snapshot, HistoryRead},
    },
    db::{error::DbError, service::conversation_service},
    models::{ContentBlock, DbConversationDetail, MessageTurn, TurnRole},
};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde_json::{json, Value};
use std::collections::HashMap;

pub(crate) struct Segment {
    from_agent: String,
    source_folder: i32,
    target_folder: i32,
    to_agent: String,
    source: i32,
    end: usize,
    target: i32,
    start: usize,
    history_before: usize,
    request: String,
    seq: i64,
}

pub(crate) async fn segments(db: &DatabaseConnection, id: i32) -> Result<Vec<Segment>, DbError> {
    db.query_all_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT h.*,s.agent AS from_agent,t.agent AS to_agent,
                    s.folder_id AS source_folder,t.folder_id AS target_folder
                    FROM chat_member m JOIN chat_handoff h ON h.root=m.root
                    JOIN chat_member s ON s.conversation_id=h.source
                    JOIN chat_member t ON t.conversation_id=h.target
                    WHERE m.conversation_id=? AND m.active=1 ORDER BY seq",
        [id.into()],
    ))
    .await?
    .into_iter()
    .map(|row| {
        Ok(Segment {
            source_folder: row.try_get("", "source_folder")?,
            target_folder: row.try_get("", "target_folder")?,
            from_agent: row.try_get("", "from_agent")?,
            to_agent: row.try_get("", "to_agent")?,
            source: row.try_get("", "source")?,
            end: row.try_get::<i64>("", "source_end")? as usize,
            target: row.try_get("", "target")?,
            start: row.try_get::<i64>("", "target_start")? as usize,
            history_before: row.try_get::<i64>("", "history_before")? as usize,
            request: row.try_get("", "request_id")?,
            seq: row.try_get("", "seq")?,
        })
    })
    .collect()
}

/// Only a marker for this specific submitted prompt may be removed.
/// Both the live broadcast and parsed history show the user's actual request.
pub(crate) fn strip_context(text: &mut String, id: &str) {
    if !text.starts_with("[MaxCode context ") {
        return;
    }
    let prefix = format!("[MaxCode context {id}]");
    let suffix = format!("[/MaxCode context {id}]");
    if let Some((_, body)) = text
        .strip_prefix(&prefix)
        .and_then(|s| s.split_once(&suffix))
    {
        *text = body
            .strip_prefix("\n\n")
            .or_else(|| body.strip_prefix('\n'))
            .unwrap_or(body)
            .to_owned();
    }
}

pub(crate) fn clean_prompt(turn: &mut MessageTurn, id: &str) {
    if !matches!(turn.role, TurnRole::User) {
        return;
    }
    for block in &mut turn.blocks {
        if let ContentBlock::Text { text } = block {
            strip_context(text, id);
        }
    }
}

// A native rewind (e.g. Pi's /tree) can move an incoming prompt *before*
// its saved offset. Respect that prompt's exact handoff id: never copy the
// new branch into an earlier segment or drop the beginning of the new one.
fn align_rewound_segments(id: i32, turns: &[MessageTurn], steps: &mut [Segment]) {
    if !steps.iter().any(|s| s.target == id && s.start > 0) {
        return;
    }
    let mut markers = HashMap::new();
    for (index, turn) in turns.iter().enumerate() {
        if !matches!(turn.role, TurnRole::User) {
            continue;
        }
        for block in &turn.blocks {
            let ContentBlock::Text { text } = block else {
                continue;
            };
            if let Some((key, rest)) = text
                .strip_prefix("[MaxCode context ")
                .and_then(|s| s.split_once(']'))
            {
                if key.len() <= 36 && rest.contains(&format!("[/MaxCode context {key}]")) {
                    markers.entry(key).or_insert(index);
                }
            }
        }
    }
    let mut boundary = usize::MAX;
    for step in steps.iter_mut().rev() {
        if step.target == id {
            if let Some(&position) = markers.get(step.request.as_str()) {
                if position < step.start {
                    boundary = boundary.min(position);
                }
            }
            step.start = step.start.min(boundary);
        } else if step.source == id {
            step.end = step.end.min(boundary);
        }
    }
}

async fn assemble(
    db: &DatabaseConnection,
    detail: &mut DbConversationDetail,
    steps: &mut [Segment],
    since: Option<i32>,
    mode: HistoryRead,
) -> Result<(), AppCommandError> {
    let current = detail.summary.id;
    if steps.is_empty() {
        return Ok(());
    }
    let mut histories = HashMap::new();
    let mut result = Vec::new();
    // Returning to an agent only needs the turns since its last departure.
    let skip = steps
        .iter()
        .rposition(|step| Some(step.source) == since)
        .map_or(0, |i| i + 1);
    for step in steps.iter().skip(skip).filter(|s| s.source != current) {
        if let std::collections::hash_map::Entry::Vacant(entry) = histories.entry(step.source) {
            let (history, _) = load_folder_snapshot(db, step.source, mode).await?;
            if history.summary.folder_id != step.source_folder {
                return Err(AppCommandError::invalid_input("Handoff workspace changed"));
            }
            entry.insert(history.turns);
        }
    }
    align_rewound_segments(current, &detail.turns, steps);
    for (id, turns) in &histories {
        align_rewound_segments(*id, turns, steps);
    }
    let mut start = if skip > 0 { steps[skip - 1].start } else { 0 };
    for (index, step) in steps.iter().enumerate().skip(skip) {
        let turns = histories.get(&step.source).unwrap_or(&detail.turns);
        let offset = result.len();
        for mut turn in turns.iter().take(step.end).skip(start).cloned() {
            turn.id = format!("history-{}-{}", step.source, turn.id);
            turn.agent_message_id = None;
            result.push(turn);
        }
        if let Some(prev) = index.checked_sub(1).and_then(|n| steps.get(n)) {
            if let Some(turn) = result[offset..]
                .iter_mut()
                .find(|t| matches!(t.role, TurnRole::User))
            {
                clean_prompt(turn, &prev.request);
            }
        }
        if result.len() > offset {
            let last = result.last_mut().unwrap();
            last.id = format!(
                "handoff:{}:{}:{}:{}",
                step.from_agent, step.to_agent, step.seq, last.id
            );
        }
        start = step.start;
    }
    if let Some(last) = steps.last() {
        if last.target != current || last.target_folder != detail.summary.folder_id {
            return Err(AppCommandError::invalid_input("Handoff session changed"));
        }
        let mut tail = std::mem::take(&mut detail.turns)
            .into_iter()
            .skip(start)
            .collect::<Vec<_>>();
        if let Some(first) = tail.iter_mut().find(|t| matches!(t.role, TurnRole::User)) {
            clean_prompt(first, &last.request);
        }
        result.extend(tail);
        detail.turns = result;
    }
    Ok(())
}

pub(crate) async fn merge_history(
    db: &DatabaseConnection,
    detail: &mut DbConversationDetail,
    since: Option<i32>,
) -> Result<(), AppCommandError> {
    if detail.summary.handoff_agents.is_empty() {
        return Ok(());
    }
    let mut steps = segments(db, detail.summary.id).await?;
    assemble(db, detail, &mut steps, since, HistoryRead::Open).await
}

/// Use the same segment boundaries and synthetic turn IDs as the rendered
/// thread, but do not normalize or rebind any participating native session.
pub(crate) async fn searchable_turns(
    db: &DatabaseConnection,
    id: i32,
) -> Result<Vec<MessageTurn>, AppCommandError> {
    let (mut detail, _) = load_folder_snapshot(db, id, HistoryRead::Search).await?;
    if detail.summary.hide_from_conversation_list {
        return Ok(Vec::new());
    }
    let mut steps = segments(db, id).await?;
    assemble(db, &mut detail, &mut steps, None, HistoryRead::Search).await?;
    Ok(detail.turns)
}

/// Resolve the *last accepted* handoff for this caller, not an arbitrary
/// native session. Rebuild exactly the interval offered in its preview,
/// including intermediate agents and excluding later native messages.
pub(crate) async fn handoff_page(
    db: &DatabaseConnection,
    caller: i32,
    source: i32,
    before: usize,
    limit: u32,
) -> Option<SessionMessages> {
    let mut steps = segments(db, caller).await.ok()?;
    let (last, earlier) = steps.split_last_mut()?;
    if last.target != caller || last.source != source || before < 2 || before > last.history_before
    {
        return None;
    }
    let target = conversation_service::get_by_id(db, caller).await.ok()?;
    let (mut detail, _) = get_folder_conversation_core(db, source).await.ok()?;
    if target.folder_id != last.target_folder || detail.summary.folder_id != last.source_folder
        || detail.turns.len() < last.end
    {
        return None;
    }
    detail.turns.truncate(last.end);
    assemble(db, &mut detail, earlier, Some(caller), HistoryRead::Open)
        .await
        .ok()?;
    let page = history_page(&detail.turns, before, limit)?;
    // Parsing can race a new handoff or a deletion.
    if segments(db, caller).await.ok()?.last()?.seq != last.seq {
        return None;
    }
    Some(page)
}

// No tool arguments, files, thinking, system prompts or raw event payloads.
// The text sent to the new session is exactly the editable preview.
pub(crate) fn preview(turns: &[MessageTurn]) -> Vec<Value> {
    let mut budget: usize = 16000;
    let mut messages = Vec::new();
    let mut questions = 0;
    for turn in turns.iter().rev() {
        let role = match turn.role {
            TurnRole::User => "user",
            TurnRole::Assistant => "assistant",
            _ => continue,
        };
        let text = turn
            .blocks
            .iter()
            .filter_map(|block| match block {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");
        if text.trim().is_empty() {
            continue;
        }
        // Include the role labels, line breaks and UTF-16 surrogate pairs in
        // the editor's maxlength budget.
        let label = role.len() + 2 + if messages.is_empty() { 0 } else { 2 };
        if budget <= label + 1 {
            break;
        }
        let mut remaining = (budget - label).min(4000);
        let excerpt: String = text
            .chars()
            .take_while(|ch| {
                if ch.len_utf16() > remaining {
                    return false;
                }
                remaining -= ch.len_utf16();
                true
            })
            .collect();
        budget -= label + excerpt.encode_utf16().count();
        messages.push(json!({"role":role,"text":excerpt}));
        if role == "user" {
            questions += 1
        }
        if questions == 10 || budget == 0 || messages.len() == 40 {
            break;
        }
    }
    messages.reverse();
    messages
}
