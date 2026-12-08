use super::*;

#[test]
fn claude_startup_errors_report_settings_and_cli_without_fresh_session_fallback() {
    let settings: agent_client_protocol::Error = serde_json::from_value(serde_json::json!({
        "code": -32603,
        "message": "Claude Code skipped the invalid settings file",
        "data": { "settingsErrors": [{ "file": "settings.json", "message": "Invalid JSON" }] }
    }))
    .unwrap();
    assert!(claude_refused_to_start(&settings));
    assert_eq!(agent_error_text(&settings), settings.message);

    let old_cli: agent_client_protocol::Error = serde_json::from_value(serde_json::json!({
        "code": -32603,
        "message": "The Claude Code that CLAUDE_CODE_EXECUTABLE names (2.1.320) is too old",
        "data": { "details": "Claude Code process exited with code 1" }
    }))
    .unwrap();
    assert!(claude_refused_to_start(&old_cli));
    assert!(agent_error_text(&old_cli).contains("CLAUDE_CODE_EXECUTABLE"));
}
