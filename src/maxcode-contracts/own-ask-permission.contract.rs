use super::*;

fn permission_request(name: &str, kinds: &[PermissionOptionKind]) -> RequestPermissionRequest {
    RequestPermissionRequest::new(
        SessionId::new("maxcode-contract"),
        agent_client_protocol::schema::v1::ToolCallUpdate::new(
            "ask",
            agent_client_protocol::schema::v1::ToolCallUpdateFields::new().title(name.to_owned()),
        ),
        kinds
            .iter()
            .enumerate()
            .map(|(index, kind)| {
                agent_client_protocol::schema::v1::PermissionOption::new(
                    index.to_string(),
                    "Choose",
                    *kind,
                )
            })
            .collect(),
    )
}

#[test]
fn only_our_exact_ask_tool_can_skip_its_redundant_approval() {
    for name in [
        "mcp__maxcode-mcp__ask_user_question",
        "maxcode-mcp/ask_user_question",
        "maxcode-mcp: ask_user_question",
        "MCP.MaxCode-MCP.Ask_User_Question",
    ] {
        let req = permission_request(name, &[PermissionOptionKind::AllowOnce]);
        assert_eq!(
            maxcode_ask_auto_allow_option(&req, true).as_deref(),
            Some("0")
        );
        assert_eq!(maxcode_ask_auto_allow_option(&req, false), None);
    }
    for name in [
        "mcp__codeg-mcp__ask_user_question",
        "mcp__maxcode-mcp-ask__user_question",
        "mcp__codeg__mcp_ask_user_question",
        "maxcode-mcp-ask/user_question",
        "mcp__maxcode_mcp__ask_user_question",
        "mcp__not-maxcode-mcp__ask_user_question",
        "mcp__maxcode-mcp-external__ask_user_question",
        "mcp__other__maxcode_mcp_ask_user_question",
        "mcp__maxcode-mcp__dangerous_ask_user_question",
        "mcp__maxcode-mcp__ask_user_question_and_execute",
        "mcp__maxcode-mcp__delegate_to_agent",
        "ask_user_question",
    ] {
        let req = permission_request(name, &[PermissionOptionKind::AllowOnce]);
        assert_eq!(maxcode_ask_auto_allow_option(&req, true), None, "{name}");
    }
}

#[test]
fn own_ask_never_writes_a_persistent_allow_rule() {
    let name = "mcp__maxcode-mcp__ask_user_question";
    let req = permission_request(name, &[PermissionOptionKind::AllowAlways]);
    assert_eq!(maxcode_ask_auto_allow_option(&req, true), None);
    let req = permission_request(
        name,
        &[
            PermissionOptionKind::AllowAlways,
            PermissionOptionKind::AllowOnce,
        ],
    );
    assert_eq!(
        maxcode_ask_auto_allow_option(&req, true).as_deref(),
        Some("1")
    );
}
