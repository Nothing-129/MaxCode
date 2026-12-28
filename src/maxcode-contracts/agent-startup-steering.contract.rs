use super::*;
use serde_json::json;

#[test]
fn startup_refusals_preserve_sessions_and_authentication() {
    for (reason, code, classified, refuses) in [
        (
            "session_held_by_background",
            -32603,
            Some("session_busy"),
            false,
        ),
        (
            "worktree_resume_refused",
            -32603,
            Some("session_unavailable"),
            false,
        ),
        (
            "worktree_unverified",
            -32603,
            Some("session_unavailable"),
            false,
        ),
        ("proxy_invalid", -32603, None, true),
        ("cli_version_too_old", -32603, None, true),
        ("cwd_unavailable", -32602, None, true),
        ("gateway_signin_required", -32000, None, false),
    ] {
        let error = serde_json::from_value(json!({
            "code": code, "message": "Fix the runtime and reopen this session.",
            "data": {"startupFailureReason": reason}
        }))
        .unwrap();
        assert_eq!(classify_session_load_error(&error), classified, "{reason}");
        assert_eq!(claude_refused_to_start(&error), refuses, "{reason}");
        assert_eq!(
            agent_error_text(&error),
            "Fix the runtime and reopen this session."
        );
    }
}

#[test]
fn pi_steering_requires_a_reviewed_running_adapter_and_explicit_capability() {
    let advertised = json!({"steering":{"supported":true}});
    for (version, expected) in [("0.0.34", false), ("0.0.35", false), ("0.0.36", true)] {
        let info = agent_client_protocol::schema::v1::Implementation::new("pi-acp", version);
        assert_eq!(
            synthesize_native_steering(AgentType::Pi, advertised.as_object(), Some(&info)),
            expected
        );
        assert!(!synthesize_native_steering(
            AgentType::Pi,
            None,
            Some(&info)
        ));
    }
    assert!(!synthesize_native_steering(
        AgentType::Pi,
        advertised.as_object(),
        None
    ));
}

#[test]
fn codex_steering_uses_the_app_server_and_waits_for_approvals() {
    let advertised = json!({"steering":{"supported":true,"maxcodePromptRequired":1}});
    for version in ["2.2.2", "2.4.0", "2.5.0"] {
        let info = agent_client_protocol::schema::v1::Implementation::new("codex-acp", version);
        assert!(!synthesize_native_steering(
            AgentType::Codex,
            advertised.as_object(),
            Some(&info)
        ));
    }
    assert!(registry::steering_waits_out_open_permission(
        AgentType::Codex
    ));
    assert!(!registry::steering_waits_out_open_permission(
        AgentType::ClaudeCode
    ));
}

#[test]
fn steering_requires_reviewed_adapters_and_only_zcode_owns_queued_guides() {
    let meta = json!({"steering":{"supported":true}});
    let queued = json!({"outcome":"queued"});
    for (agent, old, current) in [
        (AgentType::ClaudeCode, "0.64.2", "0.115.0"),
        (AgentType::DeepSeek, "0.9.0", "0.15.0"),
        (AgentType::Zcode, "0.104.0", "0.105.0"),
    ] {
        for (version, accepted) in [(old, false), (current, true)] {
            let info = agent_client_protocol::schema::v1::Implementation::new("adapter", version);
            assert_eq!(
                synthesize_native_steering(agent, meta.as_object(), Some(&info)),
                accepted
            );
            assert!(!synthesize_native_steering(agent, None, Some(&info)));
        }
        assert_eq!(
            matches!(
                parse_agent_steer_outcome(agent, &queued),
                Ok(SteerOutcome::AdapterQueued)
            ),
            agent == AgentType::Zcode
        );
    }
}

#[test]
fn codex_predictions_use_shared_events_and_disable_unattended_calls() {
    let meta = json!({"promptSuggestions":{"suggestions":[{"text":"Run checks"}]}});
    assert_eq!(
        prompt_suggestion_update(AgentType::Codex, meta.as_object()),
        Some(Some("Run checks".into()))
    );
    let clear = json!({"promptSuggestions":{"suggestions":[]}});
    assert_eq!(
        prompt_suggestion_update(AgentType::Codex, clear.as_object()),
        Some(None)
    );
    let mut env = vec![("CODEX_ACP_PROMPT_SUGGESTIONS".into(), "true".into())];
    apply_codex_prompt_suggestion_policy(AgentType::Codex, &mut env, false);
    assert_eq!(
        env,
        vec![("CODEX_ACP_PROMPT_SUGGESTIONS".into(), "false".into())]
    );
    apply_codex_prompt_suggestion_policy(AgentType::Codex, &mut env, true);
    assert_eq!(
        env[0].1, "false",
        "interactive launches preserve user opt-out"
    );
}
