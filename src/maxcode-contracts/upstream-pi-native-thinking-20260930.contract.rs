//! Native pi-acp selectors stay authoritative while older adapters retain MaxCode's custom map projection.
use super::*;

#[tokio::test]
async fn native_pi_selector_is_not_rewritten_from_a_local_models_file() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("models.json"),
        r#"{"providers":{"proxy":{"models":[{"id":"model","reasoning":false}]}}}"#,
    )
    .unwrap();
    let mut session = SessionState::new(
        "pi-contract".into(),
        AgentType::Pi,
        None,
        "test".into(),
        None,
    );
    session.pi_agent_dir = Some(dir.path().to_path_buf());
    session.pi_native_thinking_levels = true;
    let state = Arc::new(RwLock::new(session));
    let options: Vec<SessionConfigOption> = serde_json::from_value(serde_json::json!([
        {"id":"model","name":"Model","category":"model","type":"select",
         "currentValue":"proxy/model","options":[{"value":"proxy/model","name":"Model"}]},
        {"id":"thought_level","name":"Thinking","category":"thought_level","type":"select",
         "currentValue":"max","options":[{"value":"off","name":"Off"},{"value":"max","name":"Maximum"}]}
    ]))
    .unwrap();
    for (native, expected) in [(true, "max"), (false, "off")] {
        state.write().await.pi_native_thinking_levels = native;
        emit_session_config_options_values(
            &state,
            &EventEmitter::Noop,
            AgentType::Pi,
            options.clone(),
        )
        .await;
        let snapshot = state.read().await;
        let thinking = snapshot
            .config_options
            .as_ref()
            .unwrap()
            .iter()
            .find(|option| option.id == "thought_level")
            .unwrap();
        let SessionConfigKindInfo::Select(select) = &thinking.kind else {
            panic!("expected selector")
        };
        assert_eq!(select.current_value, expected);
        assert_eq!(
            select.options.iter().any(|option| option.value == "max"),
            native
        );
    }
}

#[test]
fn newer_pi_adapter_is_never_modified_by_the_legacy_max_patch() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("pi-acp");
    let dist = package.join("dist");
    std::fs::create_dir_all(&dist).unwrap();
    std::fs::write(package.join("package.json"), r#"{"version":"0.0.34"}"#).unwrap();
    let entry = dist.join("index.js");
    let original = "export const levels = 'native model capabilities';\n";
    std::fs::write(&entry, original).unwrap();
    ensure_pi_acp_max_support(&entry).unwrap();
    assert_eq!(std::fs::read_to_string(entry).unwrap(), original);
}

#[test]
fn pi_fast_follows_model_capabilities_and_defers_to_native_speed() {
    let dir = tempfile::tempdir().unwrap();
    let options = |model: &str| {
        let source: Vec<SessionConfigOption> = serde_json::from_value(serde_json::json!([
            {"id":"model","name":"Model","category":"model","type":"select",
             "currentValue":model,"options":[{"value":model,"name":"Model"}]}
        ]))
        .unwrap();
        map_session_config_options(&source)
    };
    let catalog = pi_fast::catalog(&[
        serde_json::json!({"slug":"gpt-6.3-astra","additional_speed_tiers":["fast"]}),
        serde_json::json!({"slug":"gpt-6.2-sol","service_tiers":[{"id":"priority"},{"id":"ultrafast"}]}),
        serde_json::json!({"slug":"new-model","service_tiers":[{"id":"ultrafast"}]}),
    ]);
    std::fs::write(
        dir.path().join("priority.models"),
        serde_json::to_vec(&catalog).unwrap(),
    )
    .unwrap();
    let mut astra = options("openai-codex/gpt-6.3-astra");
    pi_fast::project(dir.path(), &mut astra);
    assert!(
        !pi_fast::local(&astra),
        "no control until Pi loads the extension"
    );
    std::fs::write(dir.path().join("priority.ready"), "").unwrap();
    pi_fast::project(dir.path(), &mut astra);
    assert!(pi_fast::local(&astra));
    assert_eq!(
        current_config_option_values(&astra)["service_tier"],
        "default"
    );
    pi_fast::set(dir.path(), "priority", &astra).unwrap();
    let mut sol = options("openai-codex/gpt-6.2-sol");
    pi_fast::project(dir.path(), &mut sol);
    assert_eq!(
        current_config_option_values(&sol)["service_tier"],
        "priority"
    );
    let mut cpa = options("cpa/gpt-6.3-astra");
    pi_fast::project(dir.path(), &mut cpa);
    assert!(pi_fast::local(&cpa));
    assert_eq!(
        current_config_option_values(&cpa)["service_tier"],
        "priority"
    );
    pi_fast::set(dir.path(), "ultrafast", &sol).unwrap();
    let mut other = options("third-party/gpt-6.2-sol");
    pi_fast::project(dir.path(), &mut other);
    assert_eq!(
        current_config_option_values(&other)["service_tier"],
        "ultrafast"
    );
    let mut future = options("proxy/new-model");
    pi_fast::project(dir.path(), &mut future);
    assert!(pi_fast::set(dir.path(), "priority", &future).is_err());
    let mut flash = options("cpa/deepseek-flash");
    pi_fast::project(dir.path(), &mut flash);
    assert!(!pi_fast::local(&flash));
    assert!(!dir.path().join("priority").exists());
    assert!(pi_fast::set(dir.path(), "ultrafast", &astra).is_err());
    astra[1].category = None;
    pi_fast::project(dir.path(), &mut astra);
    assert_eq!(astra.len(), 2);
    assert!(!pi_fast::local(&astra));
}

#[test]
fn pi_fast_launches_keep_runtime_overrides_and_speed_state_separate() {
    let root = tempfile::tempdir().unwrap();
    let mut launches = Vec::new();
    for name in ["first session", "second session"] {
        let dir = root.path().join(name);
        std::fs::create_dir(&dir).unwrap();
        let mut env = vec![("PI_ACP_PI_COMMAND".into(), "custom pi".into())];
        pi_fast::prepare(&dir, &mut env).unwrap();
        let vars: BTreeMap<_, _> = env.into_iter().collect();
        assert_eq!(vars["MAXCODE_PI_BIN"], "custom pi");
        assert!(Path::new(&vars["PI_ACP_PI_COMMAND"]).is_file());
        assert!(Path::new(&vars["MAXCODE_PI_EXTENSION"]).is_file());
        launches.push(vars);
    }
    std::fs::write(&launches[0]["MAXCODE_PI_FAST"], "priority").unwrap();
    assert!(Path::new(&launches[0]["MAXCODE_PI_FAST"]).exists());
    assert!(!Path::new(&launches[1]["MAXCODE_PI_FAST"]).exists());
}
