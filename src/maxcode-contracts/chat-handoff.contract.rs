use super::*;
use crate::{
    commands::chat_history::{clean_prompt, segments},
    db::test_helpers::*,
    models::{MessageTurn, TurnRole},
};

fn input(id: &str, revision: &str) -> Submission {
    Submission {
        request_id: id.into(),
        revision: revision.to_owned(),
        connection_id: "fixture".into(),
        context: "prior".into(),
        history_before: None,
        display_text: "continue".into(),
        blocks: vec![PromptInputBlock::Text {
            text: "continue".into(),
        }],
        mode_id: None,
    }
}
fn to_pi(summary: &DbConversationSummary) -> Switch<'_> {
    Switch {
        summary,
        folder: None,
        agent: AgentType::Pi,
        source_end: 4,
        target_start: 0,
        target: None,
        digest: "one".into(),
    }
}

#[tokio::test]
async fn folder_switch_keeps_native_members_separate_and_validates_the_destination() {
    let db = fresh_in_memory_db().await;
    let conn = &db.conn;
    let a = seed_folder(&db, "/first").await;
    let b = seed_folder(&db, "/second").await;
    let dest = crate::db::service::folder_service::get_open_folder_by_id(conn, b)
        .await.unwrap().unwrap();
    let source = seed_conversation(&db, a, AgentType::Codex).await;
    let original = conversation_service::get_by_id(conn, source).await.unwrap();
    let version = revision(conn, source, &original, 4, 0).await.unwrap();
    let switch = || Switch {
        folder: Some(&dest),
        agent: AgentType::Codex,
        ..to_pi(&original)
    };
    assert!(commit(conn, switch(), input("wrong-folder", &version)).await.is_err());
    let version = folder_revision(version, Some(&dest)).unwrap();
    let target = commit(conn, switch(), input("move", &version)).await.unwrap();
    let old = conversation_service::get_by_id(conn, source).await.unwrap();
    assert!(old.hide_from_conversation_list);
    assert_eq!(old.folder_id, a);
    let (mut current, _) = get_folder_conversation_core(conn, target).await.unwrap();
    assert_eq!(current.summary.folder_id, b);
    assert_eq!(current.summary.agent_type, AgentType::Codex);
    assert!(!current.summary.hide_from_conversation_list);
    assert_eq!(lookup(conn, target, AgentType::Codex, a).await.unwrap(), (source, Some(source)));
    merge_history(conn, &mut current, None).await.unwrap();
    assert!(commit(conn, switch(), input("busy", &version)).await.is_err());
}

#[tokio::test]
async fn move_and_first_prompt_are_atomic_and_round_trip_reuses_the_original() {
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/project").await;
    let source = seed_conversation(&db, folder, AgentType::Codex).await;
    let conn = &db.conn;
    let original = conversation_service::get_by_id(conn, source).await.unwrap();
    let initial = revision(conn, source, &original, 4, 0).await.unwrap();
    let target = commit(conn, to_pi(&original), input("first", &initial))
        .await
        .unwrap();
    assert_ne!(target, source);
    assert_eq!(
        commit(conn, to_pi(&original), input("first", &initial))
            .await
            .unwrap(),
        target
    );
    assert!(commit(conn, to_pi(&original), input("race", &initial))
        .await
        .is_err());
    let archived = conversation_service::get_by_id(conn, source).await.unwrap();
    assert!(archived.hide_from_conversation_list);
    assert_eq!(archived.agent_type, AgentType::Codex);
    let pi = conversation_service::get_by_id(conn, target).await.unwrap();
    assert!(!pi.hide_from_conversation_list);
    assert_eq!(pi.handoff_agents.len(), 2);
    // Search must not expose archived members independently or advance the
    // destination binding before its first prompt establishes a native ID.
    for id in [source, target] {
        assert!(crate::commands::chat_history::searchable_turns(conn, id)
            .await
            .unwrap()
            .is_empty());
    }
    assert_eq!(
        conversation_service::get_by_id(conn, target)
            .await
            .unwrap()
            .external_id,
        pi.external_id
    );
    let steps = segments(conn, target).await.unwrap();
    assert_eq!(steps.len(), 1);
    let next = revision(conn, source, &pi, 2, 4).await.unwrap();
    let switch = || Switch {
        summary: &pi,
        folder: None,
        agent: AgentType::Codex,
        source_end: 2,
        target_start: 4,
        target: Some(source),
        digest: "two".into(),
    };
    assert!(commit(conn, switch(), input("second", &next))
        .await
        .is_err());
    assert_eq!(
        conn.execute_unprepared("UPDATE conversation_message_queue SET payload=NULL")
            .await
            .unwrap()
            .rows_affected(),
        1
    );
    assert_eq!(
        commit(conn, switch(), input("second", &next))
            .await
            .unwrap(),
        source
    );
    assert_eq!(segments(conn, source).await.unwrap().len(), 2);
    // Simulate a native branch with a shorter prefix on return. The prompt
    // marker, not the old four-turn offset, now identifies the new interval.
    let (mut detail, _) = get_folder_conversation_core(conn, source).await.unwrap();
    detail.turns = vec![
        text_turn("user", "kept on branch"),
        text_turn(
            "user",
            "[MaxCode context second]\nold context\n[/MaxCode context second]\n\nnew task",
        ),
        text_turn("assistant", "new reply"),
    ];
    let mut interval = detail.clone();
    merge_history(conn, &mut interval, Some(target))
        .await
        .unwrap();
    assert_eq!(
        preview(&interval.turns),
        vec![
            json!({"role":"user","text":"new task"}),
            json!({"role":"assistant","text":"new reply"}),
        ]
    );
    merge_history(conn, &mut detail, None).await.unwrap();
    assert_eq!(detail.turns.len(), 3);
    assert!(!serde_json::to_string(&smart_context(&detail.turns))
        .unwrap()
        .contains("old context"));
    assert!(
        !conversation_service::get_by_id(conn, source)
            .await
            .unwrap()
            .hide_from_conversation_list
    );
    assert!(
        conversation_service::get_by_id(conn, target)
            .await
            .unwrap()
            .hide_from_conversation_list
    );
}

#[test]
fn bounded_context_excludes_tools_images_thinking_system_and_old_handoffs() {
    let mut turn:MessageTurn=serde_json::from_value(json!({"role":"user","id":"turn-0","timestamp":"2026-12-25T00:00:00Z","blocks":[{"type":"text","text":"[MaxCode context a]old context[/MaxCode context a]\nhello"},{"type":"image","mime_type":"image/png","data":"secret"},{"type":"thinking","text":"secret"},{"type":"tool_use","tool_name":"read","input_preview":"secret"}]})).unwrap();
    clean_prompt(&mut turn, "a");
    assert_eq!(
        preview(&[turn.clone()]),
        vec![json!({"role":"user","text":"hello"})]
    );
    assert_eq!(preview(&vec![turn.clone(); 100]).len(), 10);
    turn.role = TurnRole::System;
    assert!(preview(&[turn]).is_empty());
}

#[tokio::test]
async fn stale_preview_cannot_move_a_conversation_or_create_a_draft() {
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/project").await;
    let source = seed_conversation(&db, folder, AgentType::Codex).await;
    let conn = &db.conn;
    let original = conversation_service::get_by_id(conn, source).await.unwrap();
    let old = revision(conn, source, &original, 4, 0).await.unwrap();
    conn.execute_raw(sql(
        "INSERT INTO chat_receipt(conversation_id,message_id,fingerprint,accepted)
         VALUES(?,'new','body',1)",
        vec![source.into()],
    ))
    .await
    .unwrap();
    assert!(matches!(
        commit(conn, to_pi(&original), input("stale", &old)).await,
        Err(DbError::Conflict(_))
    ));
    let wrong_length = revision(conn, source, &original, 3, 0).await.unwrap();
    assert!(
        commit(conn, to_pi(&original), input("old-file", &wrong_length))
            .await
            .is_err()
    );
    assert!(conn
        .query_one_raw(sql("SELECT 1 FROM chat_member", vec![]))
        .await
        .unwrap()
        .is_none());
    assert!(conn
        .query_one_raw(sql("SELECT 1 FROM conversation_message_queue", vec![]))
        .await
        .unwrap()
        .is_none());
    // A crashed delivery blocks switching until the retained draft is dismissed.
    conn.execute_raw(sql(
        "INSERT INTO chat_receipt(conversation_id,message_id,fingerprint) VALUES(?,'unknown','body')",
        vec![source.into()],
    )).await.unwrap();
    let latest = revision(conn, source, &original, 4, 0).await.unwrap();
    assert!(commit(conn, to_pi(&original), input("blocked", &latest))
        .await
        .is_err());
    conn.execute_raw(sql(
        "INSERT INTO conversation_message_queue(conversation_id,id,position,payload)
         VALUES(?,'unknown',0,NULL)",
        vec![source.into()],
    ))
    .await
    .unwrap();
    commit(conn, to_pi(&original), input("reviewed", &latest))
        .await
        .unwrap();
}

#[test]
fn context_limit_includes_labels_separators_and_unicode() {
    let turn: MessageTurn = serde_json::from_value(json!({
        "role":"user","id":"turn-0","timestamp":"2026-12-25T00:00:00Z",
        "blocks":[{"type":"text","text":"🌲".repeat(5000)}],
    }))
    .unwrap();
    let messages = preview(&vec![turn; 12]);
    let context = messages
        .iter()
        .map(|m| format!("user: {}", m["text"].as_str().unwrap()))
        .collect::<Vec<_>>()
        .join("\n\n");
    assert!(!context.is_empty());
    assert!(context.encode_utf16().count() <= 16000);
}

#[test]
fn live_context_only_disappears_for_the_bound_message() {
    let mut text = "[MaxCode context foo]secret[/MaxCode context foo]\n\n  step".to_string();
    crate::commands::chat_history::strip_context(&mut text, "other");
    assert!(text.contains("secret"));
    crate::commands::chat_history::strip_context(&mut text, "foo");
    assert_eq!(text, "  step");
}

fn text_turn(role: &str, text: &str) -> MessageTurn {
    serde_json::from_value(json!({
        "role":role, "id":"test","timestamp":"2026-12-25T00:00:00Z",
        "blocks":[{"type":"text","text":text}]
    }))
    .unwrap()
}

#[test]
fn smart_handoff_keeps_the_request_constraints_recent_pair_and_sanitized_outcomes() {
    let mut turns = vec![
        text_turn("user", "为现有项目添加模型选择器"),
        text_turn("assistant", "决定复用现有对话框"),
        text_turn("user", "只显示已开启的智能体，不要恢复搜索框"),
        text_turn("system", "secret from system"),
    ];
    turns.push(serde_json::from_value(json!({
        "role": "assistant","id":"tools","timestamp":"2026-12-25T00:00:00Z",
        "blocks":[
            {"type":"thinking","text":"secret reasoning"},
            {"type":"image","mime_type":"image/png","data":"secret image"},
            {"type":"tool_use","tool_use_id":"edit","tool_name":"Edit","status":"completed","input_preview":"secret path"},
            {"type":"tool_result","tool_use_id":"edit","is_error":false,"output_preview":"secret diff"},
            {"type":"tool_use","tool_use_id":"test","tool_name":"exec_command","input_preview":"secret command"}
        ]
    })).unwrap());
    turns.push(serde_json::from_value(json!({
        "role":"user","id":"done","timestamp":"2026-12-25T00:00:00Z",
        "blocks":[
            {"type":"tool_result","tool_use_id":"test","is_error":true,"output_preview":"Process exited with code 1\n9 passed; 1 failed\nTOKEN=secret"},
            {"type":"tool_use","tool_use_id":"read","tool_name":"Read","input_preview":"secret"},
            {"type":"tool_result","tool_use_id":"read","is_error":false,"output_preview":"secret file contents"},
            {"type":"tool_use","tool_use_id":"pending","tool_name":"Bash","status":"in_progress","input_preview":"secret"},
            {"type":"tool_use","tool_name":"Write","status":"failed","input_preview":"secret"}
        ]
    })).unwrap());
    for i in 0..80 {
        turns.push(text_turn(
            "assistant",
            &format!("Progress {i} {}", "🌱".repeat(333)),
        ));
    }
    turns.push(text_turn("user", "验证手机端"));
    turns.push(text_turn("assistant", "最新回复"));
    let smart = smart_context(&turns);
    assert!(smart.original.as_deref().unwrap().contains("现有项目"));
    assert!(smart.decisions.join("\n").contains("不要恢复搜索框"));
    assert!(smart.decisions.join("\n").contains("复用现有对话框"));
    assert!(smart.recent.join("\n").contains("验证手机端"));
    assert!(smart.recent.last().unwrap().contains("最新回复"));
    assert_eq!(smart.results.len(), 3);
    assert!(smart.results[0].contains("edit: completed"));
    assert!(smart.results[1].contains("shell: failed, exit 1, 9 passed, 1 failed"));
    assert!(smart.results[2].contains("write: failed"));
    let wire = serde_json::to_string(&smart).unwrap();
    assert!(!wire.contains("secret"));
    assert!(wire.encode_utf16().count() < 16000);
    let mut cursor = smart.before_turn;
    let mut older = Vec::new();
    while let Some(before) = cursor {
        let page = history_page(&turns, before, 4).unwrap();
        assert!(page.included > 0 && page.included <= 4);
        assert!(!serde_json::to_string(&page).unwrap().contains("secret"));
        cursor = page.next_before_turn;
        older.extend(page.items.into_iter().map(|row| row.text));
    }
    assert!(older.iter().any(|s| s.contains("Progress 0 ")));
    assert!(older.iter().any(|s| s.contains("现有项目")));
    let count = older.len();
    older.sort();
    older.dedup();
    assert_eq!(older.len(), count);
    assert_eq!(count, smart.before_turn.unwrap() - 1);
    assert!(history_page(&turns, usize::MAX, 1).is_none());
    assert!(history_page(&turns, 1, 1).is_none());
    assert!(history_page(&turns, 2, 0).is_none());
}

#[test]
fn smart_handoff_does_not_cut_off_short_threads_at_ten_rounds_or_lose_long_message_tails() {
    let turns = (1..=25)
        .map(|n| text_turn("user", &format!("Q{n}")))
        .collect::<Vec<_>>();
    let short = smart_context(&turns);
    assert!(short.before_turn.is_none());
    assert_eq!(short.original.unwrap(), "#1 user: Q1");
    assert_eq!(short.recent.len(), 24);
    let long = [text_turn(
        "user",
        &format!("Start {} end", "🌱".repeat(12000)),
    )];
    let smart = smart_context(&long);
    assert!(smart.original.unwrap().contains("Start"));
    assert!(smart.recent.last().unwrap().ends_with("end"));
    let older = history_page(&long, smart.before_turn.unwrap(), 1000).unwrap();
    assert!(older
        .items
        .iter()
        .all(|row| row.text.encode_utf16().count() < 2300));
}

#[tokio::test]
async fn granted_page_is_bound_to_the_receiver_source_range_and_current_settings() {
    check_granted_history(false).await;
}

#[tokio::test]
async fn folder_switch_preserves_the_visible_transcript_and_scoped_history_access() {
    check_granted_history(true).await;
}

async fn check_granted_history(switch_folder: bool) {
    use crate::{
        acp::session_info::SessionInfoAccess,
        commands::session_info::DbSessionInfoLookup,
        db::service::agent_setting_service::{self, AgentDefaultInput, AgentSettingsUpdate},
    };
    let db = Arc::new(fresh_in_memory_db().await);
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("projects/demo");
    std::fs::create_dir_all(&project).unwrap();
    let log = (0..8).map(|n|json!({
        "type": if n % 2 == 0 {"user"} else {"assistant"},
        "sessionId":"source", "uuid":format!("msg-{n}"),"timestamp":format!("2026-12-25T00:00:0{n}Z"),
        "message":{"role":if n % 2 == 0 {"user"} else {"assistant"},"id":format!("msg-{n}"),
          "content":[{"type":"text","text":format!("saved-{n}")}]}
    }).to_string()).collect::<Vec<_>>().join("\n");
    std::fs::write(project.join("source.jsonl"), log).unwrap();
    let conn = &db.conn;
    let folder = seed_folder(&db, dir.path().to_str().unwrap()).await;
    let source = seed_conversation(&db, folder, AgentType::ClaudeCode).await;
    agent_setting_service::ensure_defaults(
        conn,
        &[AgentDefaultInput {
            agent_type: AgentType::ClaudeCode,
            registry_id: "claude".into(),
            default_sort_order: 1,
        }],
    )
    .await
    .unwrap();
    agent_setting_service::update(
        conn,
        AgentType::ClaudeCode,
        AgentSettingsUpdate {
            enabled: true,
            env_json: Some(json!({"CLAUDE_CONFIG_DIR":dir.path()}).to_string()),
            model_provider_id: None,
        },
    )
    .await
    .unwrap();
    conversation_service::bind_external_id(conn, source, "source", &[])
        .await
        .unwrap();
    let original = conversation_service::get_by_id(conn, source).await.unwrap();
    let initial = revision(conn, source, &original, 4, 0).await.unwrap();
    let dest = if switch_folder {
        let id = seed_folder(&db, project.to_str().unwrap()).await;
        crate::db::service::folder_service::get_open_folder_by_id(conn, id).await.unwrap()
    } else {
        None
    };
    let initial = folder_revision(initial, dest.as_ref()).unwrap();
    let mut prompt = input("grant", &initial);
    prompt.history_before = Some(5);
    let receiver = commit(
        conn,
        Switch {
            folder: dest.as_ref(),
            agent: if switch_folder { AgentType::ClaudeCode } else { AgentType::Codex },
            ..to_pi(&original)
        },
        prompt,
    )
    .await
    .unwrap();
    let (mut visible, _) = get_folder_conversation_core(conn, receiver).await.unwrap();
    merge_history(conn, &mut visible, None).await.unwrap();
    assert_eq!(visible.turns.len(), 4);
    assert!(visible.turns.last().unwrap().id.starts_with("handoff:"));
    let reader = DbSessionInfoLookup::new(Arc::clone(&db));
    let read = |caller, from, before| reader.resolve_handoff(caller, from, before, 2);
    let page = read(receiver, source, 5).await.messages.unwrap();
    assert_eq!(page.next_before_turn, Some(3));
    assert_eq!(page.total, 4);
    assert!(page.items.last().unwrap().text.contains("saved-3"));
    assert!(!read(receiver, source, 6).await.found);
    assert!(!read(source, source, 5).await.found);
    assert!(!read(receiver, receiver, 5).await.found);
    let earlier = read(receiver, source, 3).await.messages.unwrap();
    assert!(earlier.items[0].text.contains("saved-0"));
    assert!(earlier.next_before_turn.is_none());
    conn.execute_unprepared("UPDATE chat_handoff SET history_before=0")
        .await
        .unwrap();
    assert!(!read(receiver, source, 3).await.found);
    conn.execute_unprepared("UPDATE chat_handoff SET history_before=5")
        .await
        .unwrap();
    crate::db::service::app_metadata_service::upsert_value(conn, "session_info.enabled", "false")
        .await
        .unwrap();
    assert!(!read(receiver, source, 3).await.found);
}

#[test]
fn smart_handoff_keeps_accepted_proposals_and_excludes_recurring_progress_from_decisions() {
    let mut history = vec![
        text_turn("user", "Prepare a launch plan"),
        text_turn("assistant", "Start with an offline trial in store 12?"),
        text_turn("user", "好的"),
        text_turn("user", "Never publish the working copy."),
    ];
    for i in 0..100 {
        history.push(text_turn("user", &format!("补充要求编号 {i}")));
        history.push(text_turn("assistant", &"校对中".repeat(80)));
    }
    history.push(text_turn("user", "Test the last change"));
    history.push(text_turn("assistant", "Ready"));
    let smart = smart_context(&history);
    assert_eq!(smart.decisions.len(), 3);
    assert!(smart.decisions[0].contains("store 12"));
    assert!(smart.decisions[1].contains("好的"));
    assert!(smart.decisions[2].contains("Never publish"));
    assert!(smart.recent.last().unwrap().contains("Ready"));
}

#[tokio::test]
async fn ai_handoff_reuses_prediction_profile_but_never_its_prompt_or_raw_secrets() {
    use crate::commands::prediction_settings;
    use axum::{routing::post, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};
    let db = fresh_in_memory_db().await;
    let turns = vec![
        text_turn("user", "Contact me at alice@example.com"),
        text_turn("assistant", "Ready"),
    ];
    assert!(ai_summary(&db.conn, 1, &turns).await.is_none());
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let app = Router::new().route(
        "/chat/completions",
        post(move |Json(body): Json<Value>| async move {
            counter.fetch_add(1, Ordering::SeqCst);
            assert_eq!(body["model"], "fixture");
            assert_eq!(body["temperature"], 0);
            let wire = body.to_string();
            assert!(!wire.contains("alice@example.com"));
            assert!(!wire.contains("predict-only"));
            assert!(wire.contains("redacted-email") && wire.contains("Ready"));
            Json(json!({"choices":[{"message":{"content":r#"{"summary":"Review next"}"#}}]}))
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/chat/completions", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let profile = prediction_settings::save(&db.conn, serde_json::from_value(json!({
        "enabled":true, "config":{"baseUrl":url, "model":"fixture","prompt":"predict-only","params":{"temperature":0}}
    })).unwrap()).await.unwrap();
    for _ in 0..2 {
        assert_eq!(
            ai_summary(&db.conn, 1, &turns).await.as_deref(),
            Some("Review next")
        );
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    prediction_settings::save(
        &db.conn,
        serde_json::from_value(json!({
            "enabled":false, "revision":profile.revision
        }))
        .unwrap(),
    )
    .await
    .unwrap();
    assert!(ai_summary(&db.conn, 1, &turns).await.is_none());
    server.abort();
}
