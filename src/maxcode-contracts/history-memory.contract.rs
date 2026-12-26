//! History projection keeps payload ownership and the parsers' distinct turn boundaries.
use super::{claude, group_tool_messages, relocate_orphaned_tool_results};
use crate::models::{ContentBlock, MessageRole, MessageTurn, TurnRole, TurnUsage, UnifiedMessage};
use chrono::{TimeZone, Utc};
use serde_json::json;

fn record(role: MessageRole, time: i64, content: ContentBlock) -> UnifiedMessage {
    let timestamp = Utc.timestamp_opt(time, 0).unwrap();
    UnifiedMessage {
        id: time.to_string(),
        role,
        timestamp,
        content: vec![content],
        usage: None,
        model: None,
        duration_ms: None,
        completed_at: Some(timestamp),
        agent_message_id: Some(format!("fork-{time}")),
    }
}

fn result(id: &str, text: String) -> ContentBlock {
    ContentBlock::ToolResult {
        tool_use_id: Some(id.into()),
        output_preview: Some(text),
        is_error: false,
        agent_stats: None,
        images: vec![],
    }
}

#[test]
fn tool_results_keep_their_storage_and_only_claude_keeps_the_fork_id() {
    use MessageRole::{Assistant, System, Tool, User};
    for claude in [false, true] {
        let text = "x".repeat(65536);
        let original = text.as_ptr();
        let next_role = || if claude { User } else { Tool };
        let mut tool = record(next_role(), 2, result("a", text));
        tool.duration_ms = Some(41);
        tool.model = Some("model".into());
        tool.usage = Some(TurnUsage {
            output_tokens: 10,
            ..Default::default()
        });
        let messages = vec![
            record(
                Assistant,
                1,
                ContentBlock::Text {
                    text: "answer".into(),
                },
            ),
            tool,
            record(next_role(), 3, result("b", "second".into())),
            record(
                Assistant,
                4,
                ContentBlock::Text {
                    text: "next".into(),
                },
            ),
            record(
                System,
                5,
                ContentBlock::Text {
                    text: "system".into(),
                },
            ),
            record(
                User,
                6,
                ContentBlock::Text {
                    text: "prompt".into(),
                },
            ),
        ];
        let turns = if claude {
            claude::group_into_turns(messages)
        } else {
            group_tool_messages(messages)
        };
        assert_eq!(turns.len(), 4);
        let first = &turns[0];
        assert_eq!(first.blocks.len(), 3);
        assert!(
            matches!(&first.blocks[1], ContentBlock::ToolResult { output_preview: Some(text), .. } if text.as_ptr() == original)
        );
        assert_eq!(first.timestamp.timestamp(), 1);
        assert_eq!(first.completed_at.unwrap().timestamp(), 3);
        assert_eq!(
            first.agent_message_id.as_deref(),
            claude.then_some("fork-1")
        );
        assert_eq!(first.duration_ms, (!claude).then_some(41));
        assert_eq!(first.model.as_deref(), (!claude).then_some("model"));
        assert_eq!(
            first.usage.as_ref().map(|u| u.output_tokens),
            (!claude).then_some(10)
        );
        assert!(matches!(turns[1].role, TurnRole::Assistant));
        assert!(matches!(turns[2].role, TurnRole::System));
        assert!(matches!(turns[3].role, TurnRole::User));
        assert_eq!(turns[3].id, "turn-3");
    }
}

#[test]
fn exchanging_results_keeps_source_order_and_drops_only_emptied_turns() {
    let mut turns: Vec<MessageTurn> = serde_json::from_value(json!([
        {"id":"a","role":"assistant","timestamp":"2026-10-15T01:00:00Z","blocks":[
            {"type":"tool_use","tool_use_id":"a","tool_name":"Edit"}
        ]},
        {"id":"b","role":"assistant","timestamp":"2026-10-15T01:00:01Z","blocks":[
            {"type":"tool_use","tool_use_id":"b","tool_name":"Edit"}
        ]},
        {"id":"c","role":"assistant","timestamp":"2026-10-15T01:00:02Z","blocks":[]}
    ]))
    .unwrap();
    let large = "y".repeat(65536);
    let original = large.as_ptr();
    turns[0].blocks.push(result("b", large));
    turns[1].blocks.push(result("a", "first".into()));
    turns[1].blocks.push(result("unknown", "keep".into()));
    turns[2].blocks.push(result("a", "second".into()));
    relocate_orphaned_tool_results(&mut turns);
    assert_eq!(turns.len(), 2);
    let outputs = |turn: &MessageTurn| {
        turn.blocks
            .iter()
            .filter_map(|b| match b {
                ContentBlock::ToolResult { output_preview, .. } => output_preview.clone(),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(outputs(&turns[0]), ["first", "second"]);
    assert!(
        matches!(&turns[1].blocks[1], ContentBlock::ToolResult { output_preview: Some(t), .. } if t == "keep")
    );
    assert!(
        matches!(&turns[1].blocks[2], ContentBlock::ToolResult { output_preview: Some(t), .. } if t.as_ptr() == original)
    );
}
