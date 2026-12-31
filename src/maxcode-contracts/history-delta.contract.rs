use super::*;
use crate::models::TurnRole;

#[test]
fn large_shell_outputs_are_verified_on_disclosure() {
    let output = "中文".repeat(15000);
    let turn = MessageTurn {
        id: "turn".into(),
        role: TurnRole::Assistant,
        timestamp: chrono::Utc::now(),
        usage: None,
        duration_ms: None,
        model: None,
        completed_at: None,
        agent_message_id: None,
        blocks: vec![
            ContentBlock::ToolUse {
                tool_use_id: Some("call".into()),
                tool_name: "Bash".into(),
                input_preview: None,
                status: None,
                meta: None,
            },
            ContentBlock::ToolResult {
                tool_use_id: Some("call".into()),
                output_preview: Some(output.clone()),
                is_error: false,
                agent_stats: None,
                images: vec![],
            },
        ],
    };
    let mut wire = vec![turn.clone()];
    let refs = defer_shell_outputs(9, &mut wire);
    assert_eq!(refs.len(), 1);
    assert!(serde_json::to_string(&wire).unwrap().len() < 2048);
    assert_eq!(refs[0].resolve(wire), None);
    assert_eq!(refs[0].resolve(vec![turn.clone()]), Some(output));
    let mut failed = vec![turn];
    if let ContentBlock::ToolResult { is_error, .. } = &mut failed[0].blocks[1] {
        *is_error = true;
    }
    assert!(defer_shell_outputs(9, &mut failed).is_empty());
}

#[test]
fn rewritten_content_invalidates_the_block_and_everything_after_it() {
    let mut turns = (0..99)
        .map(|i| MessageTurn {
            id: i.to_string(),
            role: TurnRole::Assistant,
            blocks: vec![ContentBlock::Text {
                text: "running".into(),
            }],
            timestamp: chrono::Utc::now(),
            usage: None,
            duration_ms: None,
            model: None,
            completed_at: None,
            agent_message_id: None,
        })
        .collect::<Vec<_>>();
    let original = fingerprints(&turns).unwrap();
    assert_eq!(common_prefix(&original, &original), 96);
    assert_eq!(common_prefix(&original, &[]), 0);
    turns[45].blocks = vec![ContentBlock::Text {
        text: "done".into(),
    }];
    assert_eq!(common_prefix(&fingerprints(&turns).unwrap(), &original), 32);
    turns.truncate(31);
    assert_eq!(common_prefix(&fingerprints(&turns).unwrap(), &original), 0);
}
