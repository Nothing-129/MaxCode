use super::*;

#[test]
fn pi_fork_uses_only_the_confirmed_branch_and_preserves_the_parent() {
    use crate::parsers::pi::PiParser;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fixture.jsonl");
    let original = [
        json!({"type":"session","id":"parent"}),
        json!({"type":"message","id":"u1","parentId":null,"message":{"role":"user","content":"question"}}),
        json!({"type":"message","id":"abandoned","parentId":"u1","message":{"role":"assistant","content":"discard"}}),
        json!({"type":"message","id":"chosen","parentId":"u1","message":{"role":"assistant","content":"answer"}}),
        json!({"type":"message","id":"out","parentId":"chosen","message":{"role":"toolResult"}}),
        json!({"type":"message","id":"u2","parentId":"out","message":{"role":"user","content":"later"}}),
    ].iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    std::fs::write(&path, &original).unwrap();
    for invalid in ["abandoned", "u1", "missing"] {
        assert!(PiParser::fork_prefix(&path, "parent", invalid).is_none());
    }
    assert!(PiParser::fork_prefix(&path, "wrong", "chosen").is_none());
    let fork = PiParser::fork_prefix(&path, "parent", "chosen").unwrap();
    let copy = std::fs::read_to_string(fork.path()).unwrap();
    assert!(copy.contains("chosen") && copy.contains("toolResult"));
    assert!(!copy.contains("abandoned") && !copy.contains("later"));
    assert_eq!(std::fs::read_to_string(path).unwrap(), original);
}

#[test]
fn native_catalog_does_not_forward_headers_or_accept_unknown_models() {
    let mut opts = native_options::Options::default();
    opts.observe_pi(
        "get_available_models",
        &json!({"models":[{"provider":"p","id":"org/model","headers":{"secret":"private-token"}}]}),
    );
    opts.observe_pi(
        "get_available_thinking_levels",
        &json!({"levels":["off","high"]}),
    );
    assert!(!serde_json::to_string(&opts.event())
        .unwrap()
        .contains("private-token"));
    assert!(opts.change(true, "model", "p/other", "id").is_none());
    assert_eq!(
        opts.change(true, "model", "p/org/model", "id").unwrap()["modelId"],
        "org/model"
    );
    assert!(opts.change(true, "thought_level", "max", "id").is_none());
    let mut opts = native_options::Options::claude(
        &json!({"response":{"response":{"models":[{"value":"sample","supportedEffortLevels":["low","high"]}]}}}),
    );
    opts.confirmed("model", "sample".into());
    assert_eq!(
        opts.change(false, "thought_level", "high", "id").unwrap()["request"]["settings"]
            ["effortLevel"],
        "high"
    );
}

#[test]
fn native_prompts_preserve_images_and_resource_text() {
    for pi in [false, true] {
        let value = native_input(
            pi,
            "s",
            vec![
                PromptInputBlock::Resource {
                    uri: "file:///notes".into(),
                    text: Some("notes".into()),
                    mime_type: None,
                    blob: None,
                },
                PromptInputBlock::Image {
                    data: "YQ==".into(),
                    mime_type: "image/png".into(),
                    uri: None,
                },
            ],
            "req",
        )
        .unwrap();
        assert!(value.to_string().contains("file:///notes"));
        assert_eq!(
            if pi {
                &value["images"][0]["data"]
            } else {
                &value["message"]["content"][0]["source"]["data"]
            },
            "YQ=="
        );
    }
}

#[test]
fn native_approvals_require_a_valid_gate_and_exact_single_use_choice() {
    let gate = native_tools::Gate::install().unwrap();
    let extension = std::fs::read_to_string(gate.dir.path().join("approve.js")).unwrap();
    assert!(extension.contains("notifications/cancelled"));
    assert!(!extension.contains("__MAXCODE_COMPANION_PATH__"));
    assert!(!extension.contains("--token"));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut pi = json!({"type":"extension_ui_request","method":"confirm","id":"pi-1","title":"other","message":json!({"name":"read","input":{"path":"notes"}}).to_string()});
    assert!(native_tools::approval(&pi, Some(&gate), tx.clone()).is_err());
    pi["title"] = json!(gate.token);
    let (responder, card) = native_tools::approval(&pi, Some(&gate), tx.clone()).unwrap();
    assert_ne!(card.request_id, "pi-1");
    responder.respond_selected("allow_always".into());
    assert_eq!(rx.try_recv().unwrap()["confirmed"], false);
    let (pending, _) = native_tools::approval(&pi, Some(&gate), tx.clone()).unwrap();
    pending.respond_cancelled();
    assert_eq!(
        rx.try_recv().unwrap(),
        json!({"type":"extension_ui_response","id":"pi-1","confirmed":false})
    );
    let claude = json!({"request_id":"c","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"a"}}});
    let (responder, _) = native_tools::approval(&claude, None, tx).unwrap();
    responder.respond_selected("allow_once".into());
    let result = rx.try_recv().unwrap();
    assert_eq!(
        result["response"]["response"]["updatedInput"]["file_path"],
        "a"
    );
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires the real Pi CLI on PATH; no external API or credentials"]
async fn real_pi_driver_forks_a_saved_reply_and_keeps_the_source() {
    use crate::web::event_bridge::WebEventBroadcaster;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let parent = uuid::Uuid::new_v4().to_string();
    let path = dir.join(format!("{parent}.jsonl"));
    let ts = "2026-12-01T00:00:00.000Z";
    let original = [
        json!({"type":"session","version":3,"id":parent,"cwd":root.path(),"timestamp":ts}),
        json!({"type":"message","id":"01aaa111","parentId":null,"timestamp":ts,"message":{"role":"user","content":"hello","timestamp":1000}}),
        json!({"type":"message","id":"02bbb222","parentId":"01aaa111","timestamp":ts,"message":{"role":"assistant","content":[{"type":"text","text":"answer"}],"model":"fixture","provider":"fixture","stopReason":"stop","timestamp":2000}}),
        json!({"type":"message","id":"03ccc333","parentId":"02bbb222","timestamp":ts,"message":{"role":"user","content":"exclude-me","timestamp":3000}}),
    ].iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\n";
    std::fs::write(&path, &original).unwrap();
    let pi = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|p| p.join("pi"))
        .find(|p| p.is_absolute() && p.is_file())
        .unwrap();
    let env = BTreeMap::from([
        ("MAXCODE_CLI_DRIVER".into(), "native_text".into()),
        ("PI_ACP_PI_COMMAND".into(), pi.display().to_string()),
        (
            "PI_CODING_AGENT_DIR".into(),
            root.path().display().to_string(),
        ),
        (
            "PI_CODING_AGENT_SESSION_DIR".into(),
            dir.display().to_string(),
        ),
        ("PI_OFFLINE".into(), "1".into()),
        ("HOME".into(), root.path().display().to_string()),
    ]);
    let launch = prepare(
        AgentType::Pi,
        &env,
        root.path(),
        Some(&parent),
        None,
        Arc::default(),
    )
    .await
    .unwrap()
    .unwrap();
    let (tx, rx) = mpsc::channel(2);
    let state = Arc::new(RwLock::new(SessionState::new(
        "test".into(),
        AgentType::Pi,
        None,
        "main".into(),
        None,
    )));
    let emitter = EventEmitter::test_web_only(Arc::new(WebEventBroadcaster::new()));
    let drive = run(
        launch.agent,
        AgentType::Pi,
        launch.session,
        rx,
        CancellationToken::new(),
        emitter,
        state.clone(),
    );
    let client = async {
        while !state.read().await.selectors_ready {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        // Pi can append its effective thinking level on resume for a model
        // absent from the offline catalog. No pre-existing byte may change,
        // and the subsequent fork itself must not append anything at all.
        let resumed = std::fs::read_to_string(&path).unwrap();
        let extra = resumed
            .strip_prefix(&original)
            .expect("resume rewrote history");
        for line in extra.lines() {
            assert_eq!(
                serde_json::from_str::<Value>(line).unwrap()["type"],
                "thinking_level_change"
            );
        }
        let (reply, result) = oneshot::channel();
        tx.send(ConnectionCommand::Fork {
            fork_point: Some(crate::acp::fork::ForkPoint {
                message_id: "02bbb222".into(),
                message_fingerprint: None,
                message_occurrence: None,
            }),
            reply,
        })
        .await
        .unwrap();
        let child = result.await.unwrap().unwrap();
        assert_eq!(child.original_session_id, parent);
        assert_ne!(child.forked_session_id, parent);
        let parser =
            crate::parsers::pi::PiParser::for_env(&crate::parsers::AgentEnv::from_overrides(env));
        let child_file = parser
            .native_session_file(&child.forked_session_id)
            .unwrap();
        let body = std::fs::read_to_string(child_file).unwrap();
        assert!(body.contains("answer") && !body.contains("exclude-me"));
        assert_eq!(std::fs::read_to_string(path).unwrap(), resumed);
        assert_eq!(
            state.read().await.external_id.as_ref(),
            Some(&child.forked_session_id)
        );
        tx.send(ConnectionCommand::Disconnect).await.unwrap();
    };
    tokio::time::timeout(std::time::Duration::from_secs(60), async {
        tokio::join!(drive, client)
    })
    .await
    .unwrap()
    .0
    .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn cli_stdio_drives_the_same_session_state_as_the_workspace() {
    use crate::web::event_bridge::WebEventBroadcaster;
    for kind in [AgentType::Pi, AgentType::ClaudeCode] {
        let script = if kind == AgentType::Pi {
            r#"read -r init || exit 1
            case "$init" in *get_state*) ;; *) exit 2;; esac
            echo '{"type":"response","command":"get_state","id":"init","success":true,"data":{"sessionId":"s1"}}'
            read -r turn || exit 3
            case "$turn" in *hello*) ;; *) exit 4;; esac
            read -r steer || exit 5
            case "$steer" in *'"type":"steer"'*) ;; *) exit 6;; esac
            key=${steer#*'"id":"'}
            key=${key%%\"*}
            printf '{"type":"response","command":"steer","id":"%s","success":true}\n' "$key"
            echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"ok"}}'
            echo '{"type":"agent_end"}'
            read -r end"#
        } else {
            r#"read -r init || exit 1
            case "$init" in *initialize*) ;; *) exit 2;; esac
            echo '{"type":"control_response","response":{"request_id":"init","subtype":"success"}}'
            read -r turn || exit 3
            case "$turn" in *hello*) ;; *) exit 4;; esac
            read -r steer || exit 5
            case "$steer" in *'"priority":"next"'*) ;; *) exit 6;; esac
            printf '%s\n' "$steer"
            echo '{"type":"assistant","session_id":"s1","message":{"content":[{"type":"text","text":"ok"}]}}'
            echo '{"type":"result","subtype":"success"}'
            read -r end"#
        };
        let agent = AcpAgent::from_args(["/bin/sh", "-c", script]).unwrap();
        let (tx, rx) = mpsc::channel(2);
        let state = Arc::new(RwLock::new(SessionState::new(
            "test".into(),
            kind,
            None,
            "main".into(),
            None,
        )));
        let emitter = EventEmitter::test_web_only(Arc::new(WebEventBroadcaster::new()));
        let drive = run(
            agent,
            kind,
            Session {
                id: "s1".into(),
                tools: false,
                gate: None,
                claude_dir: None,
                plan: None,
            },
            rx,
            CancellationToken::new(),
            emitter,
            state.clone(),
        );
        let client = async {
            tx.send(ConnectionCommand::Prompt {
                blocks: vec![PromptInputBlock::Text {
                    text: "hello".into(),
                }],
                user_message: None,
            })
            .await
            .unwrap();
            let (reply, ack) = oneshot::channel();
            tx.send(ConnectionCommand::Steer {
                blocks: vec![PromptInputBlock::Text {
                    text: "adjust".into(),
                }],
                admitted_turns_completed: 0,
                reply,
            })
            .await
            .unwrap();
            assert!(matches!(
                ack.await.unwrap().unwrap(),
                SteerOutcome::Injected
            ));
            while state.read().await.turns_completed == 0 {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            tx.send(ConnectionCommand::Disconnect).await.unwrap();
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(drive, client)
        })
        .await
        .unwrap();
        result.unwrap();
        assert_eq!(state.read().await.turns_completed, 1);
    }
}

#[test]
fn pi_requires_the_requested_session_and_does_not_finish_on_ack() {
    let init = json!({"type":"response","id":"init","command":"get_state","success":true,"data":{"sessionId":"expected"}});
    assert!(ready(true, &init, "expected").unwrap());
    assert!(ready(true, &init, "different").is_err());
    let mut turn = Turn::default();
    assert_eq!(
        turn.consume(true, &json!({"type":"response","id":"turn","success":true}))
            .1,
        None
    );
    assert_eq!(turn.consume(true,&json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"你好"}})).0,"你好");
    turn.consume(
        true,
        &json!({"type":"message_end","message":{"role":"assistant","stopReason":"error"}}),
    );
    assert_eq!(
        turn.consume(true, &json!({"type":"agent_end"})).1,
        Some("failed")
    );
}

#[test]
fn claude_partial_text_and_snapshot_emit_each_character_once() {
    let mut turn = Turn::default();
    let delta = json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}});
    let full = json!({"type":"assistant","message":{"content":[{"type":"text","text":"你好！"}]}});
    assert_eq!(turn.consume(false, &delta).0, "你好");
    assert_eq!(turn.consume(false, &full).0, "！");
    let mut child = delta.clone();
    child["parent_tool_use_id"] = json!("sub");
    assert!(turn.consume(false, &child).0.is_empty());
    assert_eq!(turn.consume(false, &delta).0, "你好");
    let same = json!({"type":"assistant","message":{"content":[{"type":"text","text":"你好"}]}});
    assert!(turn.consume(false, &same).0.is_empty());
}

#[test]
fn claude_emits_only_root_text_and_checks_the_result() {
    let mut turn = Turn::default();
    let mut answer = json!({"type":"assistant","parent_tool_use_id":"child","message":{"content":[{"type":"thinking","text":"private"},{"type":"text","text":"ok"}]}});
    assert!(turn.consume(false, &answer).0.is_empty());
    answer["parent_tool_use_id"] = Value::Null;
    assert_eq!(turn.consume(false, &answer).0, "ok");
    assert_eq!(
        turn.consume(
            false,
            &json!({"type":"result","subtype":"success","result":"ok"})
        ),
        (String::new(), Some("end_turn"))
    );
    assert_eq!(
        turn.consume(
            false,
            &json!({"type":"result","subtype":"success","is_error":true})
        )
        .1,
        Some("failed")
    );
}

#[test]
fn cancellation_and_empty_results_cannot_report_success() {
    for pi in [true, false] {
        let done = if pi {
            json!({"type":"agent_end"})
        } else {
            json!({"type":"result","subtype":"success"})
        };
        let mut turn = Turn::default();
        assert_eq!(turn.consume(pi, &done).1, Some("failed"));
        turn.cancelled = true;
        assert_eq!(turn.consume(pi, &done).1, Some("cancelled"));
        let line = serde_json::to_string(&prompt(pi, "test", "first\n第二行", "r1")).unwrap();
        assert!(!line.contains('\n'));
    }
}
