use super::*;
use crate::acp::manager::ConnectionManager;
use crate::web::event_bridge::{EventEmitter, WebEventBroadcaster};

#[cfg(unix)]
#[tokio::test]
async fn an_unused_process_can_only_be_claimed_once_and_only_by_its_launch_key() {
    let plan = AcpAgent::from_args(["/bin/cat"]).unwrap();
    let mut slot = Slot {
        idle: Some(Idle::new([1; 32], plan.prestart(None).unwrap())),
        ..Default::default()
    };
    assert!(slot.claim([2; 32]).is_none());
    assert!(slot.claim([1; 32]).is_none());
    slot.idle = Some(Idle::new([1; 32], plan.prestart(None).unwrap()));
    let first = slot.claim([1; 32]).unwrap();
    assert!(slot.claim([1; 32]).is_none());
    drop(first);
}

#[test]
fn only_drafts_under_the_configured_chat_root_skip_preheating() {
    let data = tempfile::tempdir().unwrap();
    let draft = crate::commands::conversations::create_chat_dir_core(data.path()).unwrap();
    let path = Path::new(&draft);
    assert!(is_chat_draft(path, data.path()));
    assert!(!is_chat_draft(path, &data.path().join("other")));
    assert!(!is_chat_draft(&path.join("subfolder"), data.path()));
    assert!(!is_chat_draft(&path.with_file_name("project"), data.path()));
    assert!(!is_chat_draft(data.path(), data.path()));
}

#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn sweep_only_disposes_an_expired_unclaimed_spare() {
    use tokio::time::{advance, Duration};
    let plan = AcpAgent::from_args(["/bin/cat"]).unwrap();
    let pool = CodexStandby::default();
    let timeout = Duration::from_secs(super::super::idle_sweep::DEFAULT_IDLE_TIMEOUT_SECS);
    pool.0.lock().unwrap().idle = Some(Idle::new([1; 32], plan.prestart(None).unwrap()));
    advance(timeout - Duration::from_secs(1)).await;
    pool.sweep_idle(timeout).await;
    let claimed = pool.0.lock().unwrap().claim([1; 32]).unwrap();
    assert!(claimed.pid().is_some());
    pool.0.lock().unwrap().idle = Some(Idle::new([2; 32], plan.prestart(None).unwrap()));
    advance(Duration::from_secs(1)).await;
    pool.sweep_idle(timeout).await;
    assert!(pool.0.lock().unwrap().idle.is_some());
    advance(timeout).await;
    pool.sweep_idle(timeout).await;
    assert!(pool.0.lock().unwrap().idle.is_none());
    assert!(claimed.pid().is_some());
    claimed.stop().await;
}

#[tokio::test(start_paused = true)]
async fn fast_handshakes_and_failures_do_not_wait_for_the_head_start() {
    let start = tokio::time::Instant::now();
    let (ready, handshake) = oneshot::channel();
    ready.send(()).unwrap();
    assert!(pending_handshake_after_head_start(handshake)
        .await
        .unwrap()
        .is_none());

    let (failed, handshake) = oneshot::channel();
    drop(failed);
    assert!(pending_handshake_after_head_start(handshake).await.is_err());
    assert!(start.elapsed().is_zero());
}

#[tokio::test(start_paused = true)]
async fn slow_start_only_permits_loading_until_the_foreground_confirms() {
    for success in [true, false] {
        let (foreground, handshake) = oneshot::channel();
        let start = tokio::time::Instant::now();
        let mut gate = pending_handshake_after_head_start(handshake)
            .await
            .unwrap()
            .expect("loading early must keep the protocol gate");
        assert_eq!(start.elapsed(), FOREGROUND_HEAD_START);
        assert!(matches!(
            gate.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        if success {
            foreground.send(()).unwrap();
        } else {
            drop(foreground);
        }
        assert_eq!(gate.await.is_ok(), success);
    }
}

#[tokio::test(start_paused = true)]
async fn only_wait_for_an_active_matching_refill_and_bound_the_wait() {
    use tokio::time::Instant;
    let pool = CodexStandby::default();
    assert_eq!(pool.wait_for_matching_start([1; 32]).await, None);
    let (producer, finished) = tokio::sync::watch::channel(());
    pool.0.lock().unwrap().starting = Some(Starting {
        key: [1; 32],
        finished,
    });
    let start = Instant::now();
    assert_eq!(pool.wait_for_matching_start([2; 32]).await, None);
    assert!(start.elapsed().is_zero());
    assert_eq!(pool.wait_for_matching_start([1; 32]).await, Some(0));
    assert_eq!(start.elapsed(), std::time::Duration::from_millis(100));
    drop(producer);
    assert_eq!(pool.wait_for_matching_start([1; 32]).await, Some(0));
    assert_eq!(start.elapsed(), REFILL_GRACE);
}

#[tokio::test(start_paused = true)]
async fn invalidation_during_checkout_keeps_the_next_generation_separate() {
    let pool = CodexStandby::default();
    let (producer, finished) = tokio::sync::watch::channel(());
    pool.0.lock().unwrap().starting = Some(Starting {
        key: [1; 32],
        finished,
    });
    let (generation, ()) = tokio::join!(
        biased;
        pool.wait_for_matching_start([1; 32]),
        async { pool.clear().await; drop(producer); }
    );
    assert_eq!(generation, Some(0));
    assert_ne!(generation, Some(pool.0.lock().unwrap().generation));
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn managed_fixture_bin(data: &Path) -> std::path::PathBuf {
    use std::fs;
    let root = data
        .join(crate::namespace::APP_DIR)
        .join("agent-updates")
        .join(AgentType::Codex.to_string());
    let directory = uuid::Uuid::new_v4().to_string();
    let bin = root.join(&directory).join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(
        root.join("active.json"),
        serde_json::json!({
            "directory": directory, "version": "0.0.0-test",
            "identity": "npm:@openai/codex:codex"
        })
        .to_string(),
    )
    .unwrap();
    bin
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
async fn managed_codex_connect_skips_version_process_but_still_checks_overrides() {
    use crate::commands::acp::verify_agent_installed_with_env;
    use std::{fs, os::unix::fs::PermissionsExt};
    if std::env::var_os("MAXCODE_TEST_MANAGED_CHECK").is_some() {
        verify_agent_installed_with_env(AgentType::Codex, &BTreeMap::new())
            .await
            .unwrap();
        assert!(!Path::new("probed").exists());
        let env = BTreeMap::from([(
            "CODEX_PATH".to_string(),
            std::env::current_dir()
                .unwrap()
                .join("override")
                .to_string_lossy()
                .into_owned(),
        )]);
        assert!(verify_agent_installed_with_env(AgentType::Codex, &env)
            .await
            .is_err());
        assert!(Path::new("probed").exists());
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let data = home.join("Library/Application Support");
    let bin = managed_fixture_bin(&data);
    for path in [bin.join("codex"), home.join("override")] {
        fs::write(&path, "#!/bin/sh\n: > probed\nexit 1\n").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let status = tokio::process::Command::new(std::env::current_exe().unwrap())
        .arg("managed_codex_connect_skips_version_process_but_still_checks_overrides")
        .env_clear()
        .env("HOME", &home)
        .env("XDG_DATA_HOME", data)
        .env("MAXCODE_TEST_MANAGED_CHECK", "1")
        .current_dir(&home)
        .status()
        .await
        .unwrap();
    assert!(status.success());
}

// Exercise the real managed-install lookup without installing anything into
// the user's data directory. Run the measurement in a child because HOME and
// dirs::data_local_dir() are process-wide. The child receives no API keys.
#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn isolated_codex_drafts(binary: std::path::PathBuf) {
    use std::{fs, os::unix::fs::symlink};
    assert!(binary.is_absolute() && binary.is_file());
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let data = home.join("Library/Application Support");
    let codex = home.join(".codex");
    let bin = managed_fixture_bin(&data);
    symlink(binary, bin.join("codex")).unwrap();
    fs::create_dir(&codex).unwrap();
    fs::write(
        codex.join("config.toml"),
        r#"
model_provider = "fixture"
model = "gpt-5.4"
approval_policy = "on-request"
sandbox_mode = "read-only"
[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:9/v1"
wire_api = "responses"
[analytics]
enabled = false
[features]
apps = false
"#,
    )
    .unwrap();
    let mut child = tokio::process::Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "measure_cold_warm_and_concurrent_codex_drafts",
            "--ignored",
            "--nocapture",
        ])
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap())
        .env("HOME", &home)
        .env("XDG_DATA_HOME", &data)
        .env("CODEX_HOME", &codex)
        .env("MAXCODE_DATA_DIR", home.join("data"))
        .env("MAXCODE_STANDBY_FIXTURE", &bin)
        .current_dir(&home)
        .kill_on_drop(true);
    if std::env::var_os("MAXCODE_TEST_CODEX_INTERVALS").is_some() {
        child.env("MAXCODE_TEST_CODEX_INTERVALS", "1");
    }
    assert!(child.status().await.unwrap().success());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "requires Codex CLI and waits for an idle managed process"]
async fn measure_cold_warm_and_concurrent_codex_drafts() {
    use std::time::{Duration, Instant};
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    match std::env::var_os("MAXCODE_STANDBY_FIXTURE") {
        None => {
            let binary = std::env::var_os("MAXCODE_TEST_CODEX_BINARY")
                .map(std::path::PathBuf::from)
                .expect("set MAXCODE_TEST_CODEX_BINARY to an absolute CLI path");
            return isolated_codex_drafts(binary).await;
        }
        Some(dir) => {
            let (cli, _) = crate::commands::agent_auto_updates::active_for_agent(AgentType::Codex)
                .expect("missing Codex fixture in the managed install directory");
            assert_eq!(cli, Path::new(&dir).join("codex"));
        }
    }
    let manager = ConnectionManager::new();
    let emitter = EventEmitter::test_web_only(Arc::new(WebEventBroadcaster::new()));
    let cwd = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_str()
        .unwrap();
    async fn open(m: &ConnectionManager, e: &EventEmitter, cwd: &str) -> (String, String, u128) {
        let t = Instant::now();
        let id = m
            .spawn_agent(
                AgentType::Codex,
                Some(cwd.to_string()),
                None,
                BTreeMap::new(),
                "web".into(),
                e.clone(),
                None,
                BTreeMap::new(),
            )
            .await
            .unwrap();
        let (state, _) = m.get_state_and_emitter(&id).await.unwrap();
        let sid = tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let s = state.read().await;
                if s.selectors_ready {
                    break s.external_id.clone().unwrap();
                }
                drop(s);
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        (id, sid, t.elapsed().as_millis())
    }
    async fn pid(m: &ConnectionManager, id: &str) -> u32 {
        m.connections.lock().await[id]
            .child_pid
            .load(std::sync::atomic::Ordering::SeqCst)
    }
    // Optional rapid-fire diagnostic. Reuse the exact same client and readiness
    // boundary as the long-idle test, without pre-opening speculative sessions.
    if std::env::var_os("MAXCODE_TEST_CODEX_INTERVALS").is_some() {
        for gap in [0, 0, 500, 1000, 2000, 4000] {
            tokio::time::sleep(Duration::from_millis(gap)).await;
            let before = manager
                .codex_standby
                .0
                .lock()
                .unwrap()
                .idle
                .as_ref()
                .and_then(|idle| idle.process.pid());
            let run = open(&manager, &emitter, cwd).await;
            eprintln!(
                "gap_ms={gap} standby_before={before:?} actual_pid={} ready_ms={}",
                pid(&manager, &run.0).await,
                run.2
            );
            manager.disconnect(&run.0).await.unwrap();
        }
        manager.disconnect_all().await;
        return;
    }
    let mut baseline = vec![];
    for _ in 0..2 {
        let run = open(&manager, &emitter, cwd).await;
        baseline.push(run.2);
        manager.codex_standby.clear().await;
        manager.disconnect(&run.0).await.unwrap();
    }
    let cold = open(&manager, &emitter, cwd).await;
    baseline.push(cold.2);
    let mut samples = vec![];
    // The first sample crosses the former two-minute expiry.
    for idle_seconds in [125, 4, 4] {
        tokio::time::sleep(Duration::from_secs(idle_seconds)).await;
        let standby_pid = manager
            .codex_standby
            .0
            .lock()
            .unwrap()
            .idle
            .as_ref()
            .expect("no initialized spare after the foreground thread opened")
            .process
            .pid()
            .unwrap();
        let warm = open(&manager, &emitter, cwd).await;
        assert_eq!(pid(&manager, &warm.0).await, standby_pid);
        assert_ne!(cold.1, warm.1);
        samples.push(warm.2);
        manager.disconnect(&warm.0).await.unwrap();
    }
    tokio::time::sleep(Duration::from_secs(4)).await;
    let (a, b) = tokio::join!(open(&manager, &emitter, cwd), open(&manager, &emitter, cwd));
    assert_ne!(a.0, b.0);
    assert_ne!(a.1, b.1);
    assert_ne!(pid(&manager, &a.0).await, pid(&manager, &b.0).await);
    let (a_state, _) = manager.get_state_and_emitter(&a.0).await.unwrap();
    let (b_state, _) = manager.get_state_and_emitter(&b.0).await.unwrap();
    let original = b_state.read().await.current_mode.clone();
    let alternative = a_state
        .read()
        .await
        .modes
        .as_ref()
        .unwrap()
        .available_modes
        .iter()
        .find(|m| Some(&m.id) != original.as_ref())
        .unwrap()
        .id
        .clone();
    manager.set_mode(&a.0, alternative.clone()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if a_state.read().await.current_mode.as_deref() == Some(alternative.as_str()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(b_state.read().await.current_mode, original);
    manager.disconnect(&a.0).await.unwrap();
    let (other, _) = manager.get_state_and_emitter(&b.0).await.unwrap();
    let other = other.read().await;
    assert!(other.selectors_ready);
    assert_eq!(other.external_id.as_deref(), Some(b.1.as_str()));
    drop(other);
    manager.disconnect_all().await;
    eprintln!(
        "Codex selectors ready, ms: cold={:?} warm={:?} concurrent=[{}, {}]",
        baseline, samples, a.2, b.2
    );
}

#[cfg(unix)]
#[tokio::test]
async fn simultaneous_claims_use_disjoint_input_and_output_streams() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let plan = AcpAgent::from_args(["/bin/cat"]).unwrap();
    let probe = |text: &'static str| {
        let mut spare = plan.prestart(None).unwrap();
        async move {
            let (mut input, output, _, mut child) = spare.take_live().unwrap();
            let pid = child.id().unwrap();
            input.write_all(text.as_bytes()).await.unwrap();
            drop(input);
            let mut output = BufReader::new(output).lines();
            assert_eq!(
                output.next_line().await.unwrap().as_deref(),
                Some(text.trim_end())
            );
            assert!(output.next_line().await.unwrap().is_none());
            assert!(child.wait().await.unwrap().success());
            pid
        }
    };
    let (a, b) = tokio::join!(probe("only A\n"), probe("only B\n"));
    assert_ne!(a, b);
}

#[cfg(unix)]
#[tokio::test]
async fn warm_initialize_preserves_notifications_and_leaves_the_session_unopened() {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let script = r#"read -r line
case "$line" in *'"method":"initialize"'*) ;; *) exit 4;; esac
printf '%s\n' '{"jsonrpc":"2.0","method":"test/before"}' '{"id":-1,"result":{"userAgent":"codex/test"}}' '{"jsonrpc":"2.0","method":"test/after"}'
read -r next
printf '%s\n' "$next""#;
    let plan = AcpAgent::from_args(["/bin/sh", "-c", script]).unwrap();
    let mut child = plan.prestart(None).unwrap();
    let req = super::super::connection::codex::initialize_params();
    child.initialize(&req).await.unwrap();
    let (response, prefix) = child.take_handshake();
    assert!(response);
    let (mut input, output, _, mut proc) = child.take_live().unwrap();
    input.write_all(b"initialized from owner\n").await.unwrap();
    drop(input);
    let mut lines = BufReader::new(std::io::Cursor::new(prefix).chain(output)).lines();
    assert!(lines
        .next_line()
        .await
        .unwrap()
        .unwrap()
        .contains("test/before"));
    assert!(lines
        .next_line()
        .await
        .unwrap()
        .unwrap()
        .contains("test/after"));
    assert_eq!(
        lines.next_line().await.unwrap().as_deref(),
        Some("initialized from owner")
    );
    assert!(proc.wait().await.unwrap().success());
}
