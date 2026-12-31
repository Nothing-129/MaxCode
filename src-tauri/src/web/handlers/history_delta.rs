//! Only omit complete blocks whose entire wire content the reader already has.
//! The structural paging fingerprint alone cannot detect rewritten tool output.
use crate::models::{ContentBlock, DbConversationDetail, MessageTurn};
use sha2::{Digest, Sha256};

const BLOCK: usize = 32;
const LARGE_OUTPUT: usize = 64 * 1024;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputRef {
    pub conversation_id: i32,
    turn_id: String,
    block_index: usize,
    tool_id: String,
    digest: String,
}

impl OutputRef {
    pub fn resolve(&self, turns: Vec<MessageTurn>) -> Option<String> {
        let turn = turns.into_iter().find(|turn| turn.id == self.turn_id)?;
        let ContentBlock::ToolResult {
            tool_use_id: Some(id),
            output_preview: Some(output),
            is_error: false,
            ..
        } = turn.blocks.into_iter().nth(self.block_index)?
        else {
            return None;
        };
        (id == self.tool_id && format!("{:x}", Sha256::digest(output.as_bytes())) == self.digest)
            .then_some(output)
    }
}

// Defer only successful, paired shell results. A preview must never replace
// a structured tool payload, an error, or a result in a full-history export.
fn defer_shell_outputs(id: i32, turns: &mut [MessageTurn]) -> Vec<OutputRef> {
    let mut refs = Vec::new();
    for turn in turns {
        let mut shells = std::collections::HashSet::new();
        for (block_index, block) in turn.blocks.iter_mut().enumerate() {
            match block {
                ContentBlock::ToolUse {
                    tool_use_id: Some(tool_id),
                    tool_name,
                    ..
                } if tool_name.eq_ignore_ascii_case("bash") => {
                    shells.insert(tool_id.clone());
                }
                ContentBlock::ToolResult {
                    tool_use_id: Some(tool_id),
                    output_preview: Some(output),
                    is_error: false,
                    agent_stats: None,
                    images,
                } if images.is_empty()
                    && output.len() > LARGE_OUTPUT
                    && shells.remove(tool_id.as_str()) =>
                {
                    refs.push(OutputRef {
                        conversation_id: id,
                        turn_id: turn.id.clone(),
                        block_index,
                        tool_id: tool_id.clone(),
                        digest: format!("{:x}", Sha256::digest(output.as_bytes())),
                    });
                    let mut end = 1024;
                    while !output.is_char_boundary(end) {
                        end -= 1;
                    }
                    *output = format!("{}\n…", &output[..end]);
                }
                _ => {}
            }
        }
    }
    refs
}

#[derive(serde::Serialize)]
pub struct HistoryResponse {
    #[serde(flatten)]
    detail: DbConversationDetail,
    #[serde(skip_serializing_if = "Option::is_none")]
    history_blocks: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reused_turns: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interrupted_at_restart: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn_outcome: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    deferred_outputs: Vec<OutputRef>,
}

fn fingerprints(turns: &[MessageTurn]) -> Result<Vec<String>, serde_json::Error> {
    turns
        .chunks_exact(BLOCK)
        .map(|chunk| {
            let mut hash = Sha256::new();
            serde_json::to_writer(&mut hash, chunk)?;
            Ok(format!("{:x}", hash.finalize()))
        })
        .collect()
}

fn common_prefix(blocks: &[String], known: &[String]) -> usize {
    blocks.iter().zip(known).take_while(|(a, b)| a == b).count() * BLOCK
}

impl HistoryResponse {
    pub fn new(
        mut detail: DbConversationDetail,
        known: Option<Vec<String>>,
        started_at: chrono::DateTime<chrono::Utc>,
        turn_outcome: Option<String>,
        defer_outputs: bool,
    ) -> Self {
        // A stale running status is a hint, not proof of non-execution. The
        // client can offer a manual continuation but must never replay input.
        let summary = &detail.summary;
        // A rename or title backfill can change updated_at after boot. Only
        // pre-journal conversations need the old timestamp heuristic.
        let interrupted = match turn_outcome.as_deref() {
            Some("interrupted") => true,
            None => summary.updated_at < started_at,
            _ => false,
        };
        let interrupted_at_restart = (summary.status == "in_progress"
            && interrupted
            && summary.external_id.is_some()
            && summary.parent_id.is_none()
            && summary.automation_started_at.is_none()
            && !summary.hide_from_conversation_list
            && detail.in_flight_user_turn_id.is_none()
            && detail.turns.last().is_some_and(|t| {
                !matches!(t.role, crate::models::TurnRole::System) && t.timestamp < started_at
            }))
        .then_some(true);
        let mut history_blocks = None;
        let mut reused_turns = None;
        if let Some(known) =
            known.filter(|_| detail.turns_offset.is_some() && detail.turns.len() >= BLOCK)
        {
            if let Ok(blocks) = fingerprints(&detail.turns) {
                let skip = common_prefix(&blocks, &known);
                if skip != 0 {
                    detail.turns.drain(..skip);
                    reused_turns = Some(skip);
                }
                history_blocks = Some(blocks);
            }
        }
        // Fingerprint complete content before replacing any wire previews.
        let deferred_outputs = if defer_outputs
            && detail.turns_offset.is_some()
            && !detail.summary.hide_from_conversation_list
        {
            defer_shell_outputs(detail.summary.id, &mut detail.turns)
        } else {
            Vec::new()
        };
        Self {
            detail,
            deferred_outputs,
            history_blocks,
            reused_turns,
            interrupted_at_restart,
            turn_outcome,
        }
    }
}

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/history-delta.contract.rs"]
mod tests;
