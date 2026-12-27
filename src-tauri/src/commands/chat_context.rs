//! Local excerpts and optional AI summaries share the same input filters.
//! Preview and paginated reads share the same filtered, numbered transcript.
use crate::{
    acp::session_info::{SessionMessageItem, SessionMessages, MAX_SESSION_MESSAGES},
    models::{ContentBlock, MessageTurn, TurnRole},
};
use regex::Regex;
use serde::Serialize;
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

// Reserve space in the existing 16k UTF-16 editor for localized headings and
// the history reference. Split oversized turns, so their tails remain readable.
const BUDGET: usize = 14_800;
const CHUNK: usize = 2_200;

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SmartContext {
    pub original: Option<String>,
    pub decisions: Vec<String>,
    pub recent: Vec<String>,
    pub results: Vec<String>,
    pub before_turn: Option<usize>,
}

struct Entry<'a> {
    role: &'static str,
    text: Cow<'a, str>,
    cost: usize,
}

fn outcome(text: String) -> Entry<'static> {
    Entry {
        role: "result",
        cost: text.len() + 28,
        text: Cow::Owned(text),
    }
}

fn push_text<'a>(entries: &mut Vec<Entry<'a>>, role: &'static str, mut text: &'a str) {
    while !text.is_empty() {
        let mut units = 0;
        let mut end = text.len();
        for (i, c) in text.char_indices() {
            if units + c.len_utf16() > CHUNK {
                end = i;
                break;
            }
            units += c.len_utf16();
        }
        entries.push(Entry {
            role,
            text: Cow::Borrowed(&text[..end]),
            cost: units + 28,
        });
        text = &text[end..];
    }
}

// Never quote commands, raw stdout, file contents, arguments, tool metadata or
// error messages. Only report known operations, exit codes and numeric results.
static EXIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?im)(?:^|\n|[,{]\s*")\s*(?:process exited with code|exit[ _]code"?)[ :=\t]+(-?\d{1,6})\b"#
).unwrap()
});
static TESTS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b[0-9]{1,8} (?:passed|failed|skipped|ignored|succeeded|errors?|warnings?)\b")
        .unwrap()
});

fn result(tool: &str, failed: bool, output: Option<&str>) -> Option<String> {
    let name = match tool.to_ascii_lowercase().as_str() {
        "bash" | "shell" | "shell_command" | "exec_command" | "run_command" | "execute_command"
        | "terminal" | "run_terminal_cmd" | "commandexecution" | "command_execution"
        | "powershell" | "write_stdin" | "execute" => "shell",
        "write" | "write_file" | "create_file" | "write_to_file" => "write",
        "edit"
        | "multiedit"
        | "apply_patch"
        | "replace"
        | "edit_file"
        | "str_replace"
        | "replace_file_content" => "edit",
        "delete" | "delete_file" => "delete",
        _ if failed => "tool",
        _ => return None,
    };
    let mut details = Vec::new();
    let mut error = failed;
    if let ("shell", Some(raw)) = (name, output) {
        // Bound scanning even when a parser retained a large command log.
        let summary = &raw[raw.ceil_char_boundary(raw.len().saturating_sub(8192))..];
        if let Some(code) = EXIT
            .captures(summary)
            .and_then(|m| m[1].parse::<i32>().ok())
        {
            error |= code != 0;
            details.push(format!("exit {code}"));
        }
        for m in TESTS.find_iter(summary).take(5) {
            details.push(m.as_str().to_ascii_lowercase());
        }
    }
    let state = if error { "failed" } else { "completed" };
    Some(
        std::iter::once(format!("{name}: {state}"))
            .chain(details)
            .collect::<Vec<_>>()
            .join(", "),
    )
}

fn entries(turns: &[MessageTurn]) -> Vec<Entry<'_>> {
    let mut out = Vec::new();
    let mut calls = HashMap::new();
    for turn in turns {
        let role = match turn.role {
            TurnRole::User => "user",
            TurnRole::Assistant => "assistant",
            TurnRole::System => {
                if turn
                    .blocks
                    .iter()
                    .any(|b| matches!(b, ContentBlock::TurnError { .. }))
                {
                    push_text(&mut out, "result", "turn: failed");
                }
                continue;
            }
        };
        for block in &turn.blocks {
            match block {
                ContentBlock::Text { text } => push_text(&mut out, role, text.trim()),
                ContentBlock::ToolUse {
                    tool_use_id,
                    tool_name,
                    status,
                    ..
                } => {
                    let failed = status.as_deref() == Some("failed");
                    // Some adapters persist only a terminal status. If a matching
                    // result follows, enrich that entry instead of counting twice.
                    let mut slot = None;
                    if failed || status.as_deref() == Some("completed") {
                        if let Some(text) = result(tool_name, failed, None) {
                            slot = Some(out.len());
                            out.push(outcome(text));
                        }
                    }
                    if let Some(id) = tool_use_id {
                        calls.insert(id, (tool_name.as_str(), failed, slot));
                    }
                }
                ContentBlock::ToolResult {
                    tool_use_id: Some(id),
                    is_error,
                    output_preview,
                    ..
                } => {
                    let Some((tool, failed, slot)) = calls.remove(id) else {
                        continue;
                    };
                    if let Some(text) = result(tool, failed || *is_error, output_preview.as_deref())
                    {
                        if let Some(index) = slot {
                            out[index] = outcome(text);
                        } else {
                            out.push(outcome(text));
                        }
                    }
                }
                _ => {}
            }
        }
    }
    out
}

// Explicit constraints outrank generic conversation. Extract verbatim, keep
// the speaker and chronology, and do not turn an agent suggestion into a user
// instruction. Other languages also retain earlier user turns as space allows.
static DECISION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?ix)
        必须|不要|不能|禁止|只允许|只显示|仅限|保留|改成|改为|决定|确认|采用|就按|就用|不再|约束|同意|
        必須|決定|確認|採用|僅限|只顯示|しないで|のみ|변경|금지|결정|يجب|ممنوع|
        \b(?:must|never|only|do\s+not|don't|keep|instead|required|decided|decision|approved|agreed|
        avoid|muss|behalten|nur|debe|solo|mantener|garder|uniquement|décision|apenas|manter)\b"
    ).unwrap()
});
static CONFIRMATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:好[的]?|可以|就按这个|就这样|同意|确认|yes|ok(?:ay)?|approved|agreed)[。！.! ]*$",
    )
    .unwrap()
});

pub(crate) fn smart_context(turns: &[MessageTurn]) -> SmartContext {
    select_context(turns, BUDGET, false)
}

// Allow the model to see more than the local preview, including messages
// without decision keywords. Keep the same priority rules for long threads.
pub(crate) fn model_transcript(turns: &[MessageTurn]) -> Option<String> {
    let lines = select_context(turns, 48000, true).recent;
    (!lines.is_empty()).then(|| lines.join("\n"))
}

fn select_context(turns: &[MessageTurn], mut budget: usize, chronological: bool) -> SmartContext {
    let rows = entries(turns);
    let mut selected = vec![false; rows.len()];
    let mut take = |i: usize, pool: &mut usize| {
        let cost = rows[i].cost;
        if selected[i] {
            return true;
        }
        if cost > budget || cost > *pool {
            return false;
        }
        selected[i] = true;
        budget -= cost;
        *pool -= cost;
        true
    };
    let mut all = usize::MAX;
    let first = rows.iter().position(|r| r.role == "user");
    if let Some(i) = first {
        take(i, &mut all);
    }
    // Tool-heavy replies must not crowd the newest question or answer out.
    for role in ["user", "assistant"] {
        if let Some(i) = rows.iter().rposition(|r| r.role == role) {
            take(i, &mut all);
        }
    }
    let mut results = 1800;
    for important in [true, false] {
        for (i, row) in rows.iter().enumerate().rev() {
            if row.role == "result"
                && (!important || row.text.contains("failed") || row.text.contains("passed"))
            {
                take(i, &mut results);
            }
        }
    }
    // Prefer direct constraints. Keep an accepted proposal next to a short
    // confirmation, and leave room for dialogue even on repetitive threads.
    let mut decisions = 3600;
    let mut highlights = vec![false; rows.len()];
    let mut seen = HashSet::new();
    for role in ["user", "assistant"] {
        for (i, row) in rows.iter().enumerate().rev() {
            if decisions < 30 || seen.len() >= 10 {
                break;
            }
            if row.role != role || Some(i) == first {
                continue;
            }
            if role == "user" && CONFIRMATION.is_match(&row.text) {
                if i > 0
                    && rows[i - 1].role == "assistant"
                    && rows[i - 1].cost + row.cost <= decisions
                    && seen.insert(rows[i - 1].text.as_ref())
                {
                    highlights[i - 1] = take(i - 1, &mut decisions);
                    highlights[i] = take(i, &mut decisions);
                }
            } else if DECISION.is_match(&row.text) && seen.insert(row.text.as_ref()) {
                highlights[i] = take(i, &mut decisions);
            }
        }
    }
    // Keep the recent exchange contiguous instead of filling tiny holes with
    // unrelated older questions that happen to be short.
    for (i, row) in rows.iter().enumerate().rev() {
        if row.role != "result" && !take(i, &mut all) {
            break;
        }
    }
    let mut context = SmartContext::default();
    for (i, row) in rows.iter().enumerate() {
        if !selected[i] {
            // One-based, exclusive. Start with the newest omitted excerpt.
            context.before_turn = Some(i + 2);
            continue;
        }
        let line = format!("#{} {}: {}", i + 1, row.role, row.text);
        if chronological {
            context.recent.push(line);
        } else if Some(i) == first {
            context.original = Some(line);
        } else if row.role == "result" {
            context.results.push(line);
        } else if highlights[i] {
            context.decisions.push(line);
        } else {
            context.recent.push(line);
        }
    }
    context
}

pub(crate) fn history_page(
    turns: &[MessageTurn],
    before: usize,
    limit: u32,
) -> Option<SessionMessages> {
    let rows = entries(turns);
    if before < 2 || before - 1 > rows.len() || limit == 0 {
        return None;
    }
    let mut budget = BUDGET;
    let mut items = Vec::new();
    for (i, row) in rows[..before - 1]
        .iter()
        .enumerate()
        .rev()
        .take(limit.min(MAX_SESSION_MESSAGES) as usize)
    {
        if row.cost > budget {
            break;
        }
        budget -= row.cost;
        items.push(SessionMessageItem {
            role: row.role.to_string(),
            text: format!("#{} {}", i + 1, row.text),
            tools: Vec::new(),
        });
    }
    items.reverse();
    let next = before - items.len();
    Some(SessionMessages {
        total: rows.len() as u32,
        included: items.len() as u32,
        truncated: next > 1,
        next_before_turn: (next > 1).then_some(next),
        items,
    })
}
