use super::*;

fn layout(root: &Path) -> Layout {
    Layout {
        data: root.join(APP_DIR),
        previous: Some(root.join("app.codeg")),
        home: Some((root.join(".codeg"), root.join(".maxcode"))),
        auxiliary: vec![],
    }
}

async fn seed(root: &Path) -> Connection {
    private_dir(root).unwrap();
    let db = root.join(LEGACY_DB);
    File::create(&db).unwrap();
    db::migrate_schema(&db).await.unwrap();
    seed_history(&db)
}

fn seed_history(db: &Path) -> Connection {
    let conn = Connection::open(db).unwrap();
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
         INSERT INTO folder(id,name,path,last_opened_at,created_at,updated_at)
         VALUES(42,'project','/Users/a/.codeg/project',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO conversation(id, folder_id, title, agent_type, external_id, status, created_at, updated_at)
         VALUES(7,42,'do not rewrite /.codeg/','codex','original-session','completed',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO app_metadata(key,value,created_at,updated_at)
         VALUES('web_service_token','old-web-token',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
    ).unwrap();
    conn
}

fn title(root: &Path) -> String {
    open_source(&root.join(database_file_name())).unwrap()
        .query_row("SELECT title FROM conversation WHERE id=7 AND folder_id=42 AND external_id='original-session'", [], |row| row.get(0)).unwrap()
}

// Recreate the on-disk state of the next launch without maxcode.db. On
// Windows a SQLite worker can still hold the original file after pool close.
// Carry over the real upgrade markers and the stale fallback database.
fn after_database_loss(mut plan: Layout) -> Layout {
    let data = plan.data.with_file_name("after-loss");
    private_dir(&data).unwrap();
    for name in [COMPLETE, IMPORTED, LEGACY_DB] {
        fs::copy(plan.data.join(name), data.join(name)).unwrap();
    }
    if let Some((_, home)) = &mut plan.home {
        if *home == plan.data {
            *home = data.clone();
        }
    }
    plan.data = data;
    plan
}

#[tokio::test]
async fn upgrades_wal_settings_and_sessions_even_after_the_reverted_import() {
    let tmp = tempfile::tempdir().unwrap();
    let plan = layout(tmp.path());
    let old = plan.previous.as_ref().unwrap();
    let (home, new_home) = plan.home.as_ref().unwrap();
    let _writer = seed(old).await;
    let before = fs::read(old.join(LEGACY_DB)).unwrap();
    let wal = fs::read(old.join("codeg.db-wal")).unwrap();
    assert!(!wal.is_empty());
    private_dir(&plan.data.join("logs")).unwrap();
    fs::write(plan.data.join(".maxcode-layout-complete"), "1").unwrap();
    fs::write(plan.data.join(LEGACY_DB), "obsolete v1").unwrap();
    private_dir(&home.join("skills/local")).unwrap();
    private_dir(new_home).unwrap();
    fs::write(new_home.join(PREVIOUS_IMPORT), "{}").unwrap();
    fs::write(new_home.join("preferences.json"), "outdated").unwrap();
    fs::write(home.join("skills/local/SKILL.md"), "local").unwrap();
    fs::write(home.join("preferences.json"), "current").unwrap();
    for name in [
        "uploads/a",
        "turn-timings/session",
        "acp-transcripts/zcode",
        "backgrounds",
        "chat-sessions/2026/uuid",
    ] {
        private_dir(&old.join(name)).unwrap();
        fs::write(old.join(name).join("data.jsonl"), b"/old/app.codeg/file\n").unwrap();
    }
    let db = db::init_with_layout(&plan, "test").await.unwrap();
    assert_eq!(title(&plan.data), "do not rewrite /.codeg/");
    assert_eq!(
        db::service::app_metadata_service::get_value(&db.conn, "web_service_token")
            .await
            .unwrap()
            .as_deref(),
        Some("old-web-token")
    );
    db.conn.close().await.unwrap();
    assert_eq!(fs::read(old.join(LEGACY_DB)).unwrap(), before);
    assert_eq!(fs::read(old.join("codeg.db-wal")).unwrap(), wal);
    assert_eq!(
        fs::read(new_home.join("preferences.json")).unwrap(),
        b"current"
    );
    assert_eq!(
        fs::read(new_home.join("skills/local/SKILL.md")).unwrap(),
        b"local"
    );
    assert!(fs::read_dir(new_home).unwrap().flatten().any(|e| fs::read(
        e.path().join("preferences.json")
    )
    .ok()
    .as_deref()
        == Some(b"outdated")));
    for name in [
        "uploads/a",
        "turn-timings/session",
        "acp-transcripts/zcode",
        "backgrounds",
        "chat-sessions/2026/uuid",
    ] {
        assert_eq!(
            fs::read(plan.data.join(name).join("data.jsonl")).unwrap(),
            b"/old/app.codeg/file\n"
        );
    }
    // Lose only the final marker, as if the process crashed after publishing.
    fs::remove_file(plan.data.join(COMPLETE)).unwrap();
    Connection::open(plan.data.join(database_file_name()))
        .unwrap()
        .execute("UPDATE conversation SET title='edited'", [])
        .unwrap();
    fs::write(new_home.join("preferences.json"), "edited").unwrap();
    db::init_with_layout(&plan, "test")
        .await
        .unwrap()
        .conn
        .close()
        .await
        .unwrap();
    assert_eq!(title(&plan.data), "edited");
    assert_eq!(
        fs::read(new_home.join("preferences.json")).unwrap(),
        b"edited"
    );
    let plan = after_database_loss(plan);
    assert!(
        matches!(plan.prepare().await, Err(DbError::Migration(message)) if message.contains("missing after a previous successful launch")),
        "must not re-import a stale DB after losing the new one"
    );
    assert!(!plan.data.join(database_file_name()).exists());
}

#[tokio::test]
async fn same_directory_and_reverted_only_upgrades_keep_the_original() {
    for local in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let plan = if local {
            Layout::local(temp.path().join("mounted"))
        } else {
            layout(temp.path())
        };
        drop(seed(&plan.data).await);
        let old = fs::read(plan.data.join(LEGACY_DB)).unwrap();
        db::init_with_layout(&plan, "new")
            .await
            .unwrap()
            .conn
            .close()
            .await
            .unwrap();
        assert_eq!(title(&plan.data), "do not rewrite /.codeg/");
        assert_eq!(fs::read(plan.data.join(LEGACY_DB)).unwrap(), old);
    }
}

#[tokio::test]
async fn previous_safety_snapshot_can_restore_the_new_name_without_touching_originals() {
    let tmp = tempfile::tempdir().unwrap();
    let plan = layout(tmp.path());
    let old = plan.previous.as_ref().unwrap();
    drop(seed(old).await);
    let id = "20261201-124500-old";
    let prior = old.join(".codeg-restore-backup").join(id);
    let store = prior.join("db");
    let backup = seed(&store).await;
    backup
        .execute("UPDATE conversation SET title='from snapshot'", [])
        .unwrap();
    drop(backup);
    fs::write(
        prior.join(".codeg-snapshot.json"),
        r#"{"v":1,"layout":"staging","created_at":"2026-12-01T12:45:00Z","present":["db"],"absent":[]}"#,
    ).unwrap();
    let before = fs::read(store.join(LEGACY_DB)).unwrap();
    db::init_with_layout(&plan, "new")
        .await
        .unwrap()
        .conn
        .close()
        .await
        .unwrap();
    let snapshots = restore::list_safety_snapshots_core(&plan.data);
    assert!(snapshots.iter().any(|s| s.id == id && s.rollback_supported));
    restore::rollback_to_snapshot_core(&plan.data, id).unwrap();
    db::init_with_layout(&plan, "new")
        .await
        .unwrap()
        .conn
        .close()
        .await
        .unwrap();
    assert_eq!(title(&plan.data), "from snapshot");
    assert_eq!(fs::read(store.join(LEGACY_DB)).unwrap(), before);
    assert_eq!(restore::list_safety_snapshots_core(&plan.data).len(), 1);
}

#[tokio::test]
async fn interrupted_file_copy_and_invalid_db_never_publish_an_empty_workspace() {
    let tmp = tempfile::tempdir().unwrap();
    let plan = layout(tmp.path());
    let old = plan.previous.as_ref().unwrap();
    let (home, new_home) = plan.home.as_ref().unwrap();
    private_dir(old).unwrap();
    fs::write(old.join("codeg.db.tasks.lock"), b"").unwrap();
    assert!(plan.prepare().await.is_err());
    assert!(!plan.data.join(database_file_name()).exists());
    fs::remove_file(old.join("codeg.db.tasks.lock")).unwrap();
    fs::write(old.join(LEGACY_DB), b"not a database").unwrap();
    assert!(db::init_with_layout(&plan, "test").await.is_err());
    assert!(!plan.data.join(database_file_name()).exists());
    fs::remove_file(old.join(LEGACY_DB)).unwrap();
    fs::write(old.join("codeg.db-wal"), "orphaned wal").unwrap();
    assert!(plan.prepare().await.is_err());
    fs::remove_file(old.join("codeg.db-wal")).unwrap();
    drop(seed(old).await);
    private_dir(home).unwrap();
    fs::write(home.join("preferences.json"), "custom").unwrap();
    fs::write(new_home, "blocked").unwrap();
    assert!(plan.prepare().await.is_err());
    assert!(!plan.data.join(database_file_name()).exists());
    assert!(!plan.data.join(COMPLETE).exists());
    fs::remove_file(new_home).unwrap();
    let lock = lock_directory(&plan.data).unwrap();
    assert!(plan.prepare().await.is_err());
    drop(lock);
    fs::write(old.join(restore::PENDING_MARKER), "{}").unwrap();
    assert!(plan.prepare().await.is_err());
    fs::remove_file(old.join(restore::PENDING_MARKER)).unwrap();
    let guard = File::create(old.join("codeg.db.lock")).unwrap();
    guard.lock().unwrap();
    assert!(plan.prepare().await.is_err());
    drop(guard);
    drop(plan.prepare().await.unwrap());
    assert_eq!(title(&plan.data), "do not rewrite /.codeg/");
    assert_eq!(
        fs::read(new_home.join("preferences.json")).unwrap(),
        b"custom"
    );
}

#[tokio::test]
async fn settings_only_and_fresh_install_do_not_require_a_legacy_database() {
    let tmp = tempfile::tempdir().unwrap();
    let plan = layout(tmp.path());
    let (home, new_home) = plan.home.as_ref().unwrap();
    private_dir(home).unwrap();
    private_dir(new_home).unwrap();
    fs::write(home.join("preferences.json"), "old").unwrap();
    fs::write(new_home.join("preferences.json"), "new").unwrap();
    fs::write(home.join("pi-project-trust-ack.json"), "ok").unwrap();
    db::init_with_layout(&plan, "test")
        .await
        .unwrap()
        .conn
        .close()
        .await
        .unwrap();
    assert_eq!(fs::read(new_home.join("preferences.json")).unwrap(), b"new");
    assert_eq!(
        fs::read(new_home.join("pi-project-trust-ack.json")).unwrap(),
        b"ok"
    );
    assert!(!plan.data.join(IMPORTED).exists());
    assert!(!plan.data.join(LEGACY_DB).exists());
}

#[cfg(unix)]
#[test]
fn links_are_rebased_inside_the_copy_and_never_followed_outside() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join(".codeg");
    let new = tmp.path().join(".maxcode");
    private_dir(&old).unwrap();
    fs::write(old.join("file"), "ok").unwrap();
    symlink("../.codeg/file", old.join("internal")).unwrap();
    symlink(tmp.path(), old.join("outside")).unwrap();
    symlink("missing", old.join("broken")).unwrap();
    import_tree(&old, &new, false).unwrap();
    assert_eq!(
        fs::read_link(new.join("internal")).unwrap(),
        new.join("file")
    );
    assert!(entry(&new.join("outside")).unwrap().is_none());
    assert!(entry(&new.join("broken")).unwrap().is_none());
    assert!(regular(&old.join("internal")).is_err());
}

#[tokio::test]
async fn reverted_profile_with_the_only_sessions_wins_over_an_empty_database() {
    use crate::db::migration::Migrator;
    use sea_orm_migration::MigratorTrait;

    let temp = tempfile::tempdir().unwrap();
    let plan = layout(temp.path());
    let old = plan.previous.as_ref().unwrap();
    private_dir(old).unwrap();
    let empty = old.join(LEGACY_DB);
    File::create(&empty).unwrap();
    db::migrate_schema(&empty).await.unwrap();
    // Reproduce the schema in 159600c27, the release before the rollback.
    // New migrations (including settlement and retirement of opened_tab)
    // must run on the copy, never on the only database containing sessions.
    private_dir(&plan.data).unwrap();
    fs::write(plan.data.join(".maxcode-layout-complete"), b"1").unwrap();
    let legacy = plan.data.join(LEGACY_DB);
    let mut opts = sea_orm::ConnectOptions::new(format!(
        "sqlite:{}?mode=rwc",
        urlencoding::encode(&legacy.to_string_lossy())
    ));
    opts.max_connections(1);
    let conn = sea_orm::Database::connect(opts).await.unwrap();
    let last = Migrator::migrations()
        .iter()
        .position(|m| m.name() == "m20261026_000001_todo_verification")
        .unwrap();
    Migrator::up(&conn, Some((last + 1) as u32)).await.unwrap();
    conn.close().await.unwrap();
    drop(seed_history(&legacy));
    let original = fs::read(&legacy).unwrap();
    drop(plan.prepare().await.unwrap());
    assert_eq!(title(&plan.data), "do not rewrite /.codeg/");
    let settled: i64 = open_source(&plan.data.join(database_file_name()))
        .unwrap()
        .query_row(
            "SELECT lab_settled_at FROM conversation WHERE id=7",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(settled > 0);
    assert_eq!(fs::read(&legacy).unwrap(), original);
}

#[tokio::test]
async fn gallery_draft_with_an_old_uri_reads_only_the_migrated_upload() {
    use crate::acp::{prompt_hydration::hydrate_prompt_blocks, types::PromptInputBlock};
    let temp = tempfile::tempdir().unwrap();
    let uploads = temp.path().join(APP_DIR).join("uploads");
    private_dir(&uploads).unwrap();
    fs::write(uploads.join("a.png"), b"abc").unwrap();
    let old = temp.path().join("app.codeg/uploads/a.png");
    let uri = url::Url::from_file_path(old).unwrap().to_string();
    let mut blocks = vec![PromptInputBlock::Image {
        data: String::new(),
        mime_type: "image/png".into(),
        uri: Some(uri),
    }];
    hydrate_prompt_blocks(&mut blocks, &uploads).await.unwrap();
    assert!(matches!(&blocks[0], PromptInputBlock::Image {data,..} if data=="YWJj"));
}

#[cfg(unix)]
#[test]
fn existing_agent_skill_links_are_recognized_without_rewriting_the_agent_home() {
    use crate::commands::experts::{classify_link, ExpertLinkState};
    use std::os::unix::fs::symlink;
    let temp = tempfile::tempdir().unwrap();
    let old = temp.path().join(".codeg/skills/mine");
    let new = temp.path().join(".maxcode/skills/mine");
    let link = temp.path().join("enabled");
    private_dir(&old).unwrap();
    private_dir(&new).unwrap();
    symlink(&old, &link).unwrap();
    assert_eq!(classify_link(&link, &new), ExpertLinkState::LinkedToMaxcode);
    assert_eq!(fs::read_link(link).unwrap(), old);
}

#[tokio::test]
async fn a_bad_restore_marker_can_never_create_a_blank_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let plan = layout(temp.path());
    private_dir(&plan.data).unwrap();
    write_marker(&plan.data, COMPLETE).unwrap();
    fs::write(plan.data.join(restore::PENDING_MARKER), b"invalid").unwrap();
    assert!(db::init_with_layout(&plan, "test").await.is_err());
    assert!(!plan.data.join(database_file_name()).exists());
}

#[tokio::test]
async fn retry_never_switches_to_an_empty_or_stale_store_when_source_disappears() {
    let tmp = tempfile::tempdir().unwrap();
    let plan = layout(tmp.path());
    let old = plan.previous.as_ref().unwrap();
    drop(seed(old).await);
    let (home, new_home) = plan.home.as_ref().unwrap();
    private_dir(home).unwrap();
    fs::write(new_home, "blocked").unwrap();
    assert!(plan.prepare().await.is_err());
    assert!(plan.data.join(IMPORTED).is_file());
    let scratch = staging(&plan.data).unwrap().keep();
    fs::write(scratch.join("partial.db"), "incomplete").unwrap();
    let unrelated = plan.data.join(format!("{STAGE_PREFIX}user"));
    private_dir(&unrelated).unwrap();
    fs::write(unrelated.join(STAGE_OWNER), "another owner").unwrap();
    fs::remove_file(new_home).unwrap();
    let offline = tmp.path().join("offline");
    fs::rename(old, &offline).unwrap();
    assert!(plan.prepare().await.is_err());
    drop(seed(&plan.data).await);
    assert!(plan.prepare().await.is_err());
    assert!(!plan.data.join(database_file_name()).exists());
    assert!(scratch.exists());
    fs::rename(offline, old).unwrap();
    db::init_with_layout(&plan, "new")
        .await
        .unwrap()
        .conn
        .close()
        .await
        .unwrap();
    assert_eq!(title(&plan.data), "do not rewrite /.codeg/");
    assert!(!scratch.exists());
    assert!(unrelated.is_dir());
}

#[tokio::test]
async fn shared_config_and_data_root_uses_one_lock_and_rejects_an_unrelated_database() {
    let tmp = tempfile::tempdir().unwrap();
    let mut plan = layout(tmp.path());
    let (home, new_home) = plan.home.as_ref().unwrap();
    plan.data = new_home.clone();
    plan.previous = None;
    private_dir(home).unwrap();
    fs::write(home.join("preferences.json"), b"shared").unwrap();
    drop(seed(&plan.data).await);
    db::init_with_layout(&plan, "test")
        .await
        .unwrap()
        .conn
        .close()
        .await
        .unwrap();
    assert_eq!(title(&plan.data), "do not rewrite /.codeg/");
    assert_eq!(
        fs::read(plan.data.join("preferences.json")).unwrap(),
        b"shared"
    );
    let plan = after_database_loss(plan);
    let path = plan.data.join(database_file_name());
    Connection::open(&path)
        .unwrap()
        .execute_batch("CREATE TABLE unrelated(id INTEGER);")
        .unwrap();
    assert!(db::init_with_layout(&plan, "test").await.is_err());
    let count: i64 = open_source(&path)
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn missing_import_source_is_not_retried_or_silently_ignored() {
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("missing-file");
    let dst = tmp.path().join("target");
    let mut attempts = 0;
    let error = transfer(&src, &dst, || {
        attempts += 1;
        fs::copy(&src, &dst)
    })
    .unwrap_err();
    assert_eq!(attempts, 1);
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
    assert!(error.to_string().contains("missing-file"));
    assert!(!dst.exists());
}

#[cfg(windows)]
#[test]
fn windows_recovers_when_an_exclusive_handle_is_released_during_upgrade() {
    use std::os::windows::fs::OpenOptionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("旧资料 attachment.json");
    let dst = tmp.path().join("new attachment.json");
    fs::write(&src, b"kept").unwrap();
    let mut exclusive = Some(File::options().read(true).share_mode(0).open(&src).unwrap());
    let mut attempts = 0;
    transfer(&src, &dst, || {
        attempts += 1;
        let result = fs::copy(&src, &dst);
        drop(exclusive.take());
        result
    })
    .unwrap();
    assert_eq!(attempts, 2);
    assert_eq!(fs::read(&src).unwrap(), b"kept");
    assert_eq!(fs::read(&dst).unwrap(), b"kept");
}

#[test]
fn managed_agent_cache_keeps_active_and_one_spare_without_touching_originals() {
    for separate in [true, false] {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("app.codeg");
        let new = tmp.path().join(APP_DIR);
        let src = old.join("agent-updates/Codex CLI");
        let dst = new.join("agent-updates/Codex CLI");
        let cli = if cfg!(windows) {
            "runtime/codex.cmd"
        } else {
            "runtime/bin/codex"
        };
        let ids: Vec<_> = (0..24).map(|_| uuid::Uuid::new_v4().to_string()).collect();
        for (i, id) in ids.iter().enumerate() {
            let exe = src.join(id).join(cli);
            fs::create_dir_all(exe.parent().unwrap()).unwrap();
            fs::write(exe, [i as u8]).unwrap();
        }
        let marker = serde_json::json!({
            "directory": ids[0], "version": "0.3.0", "runtime_version": "0.177.4",
            "identity": "npm:@agentclientprotocol/codex-acp:codex-acp"
        })
        .to_string();
        fs::write(src.join("active.json"), &marker).unwrap();
        fs::create_dir_all(src.join("notes")).unwrap();
        fs::write(src.join("notes/keep"), "user file").unwrap();
        if separate {
            let cache = new.join("agent-updates");
            fs::create_dir_all(&cache).unwrap();
            let scratch = staging(&cache).unwrap().keep();
            let unrelated = cache.join(".maxcode-upgrade-v2-foreign");
            fs::create_dir(&unrelated).unwrap();
            fs::write(unrelated.join(STAGE_OWNER), "wrong").unwrap();
            import_tree(&old.join("agent-updates"), &cache, false).unwrap();
            assert!(!scratch.exists());
            assert!(unrelated.is_dir());
        } else {
            import_tree(&old, &new, true).unwrap();
        }
        assert_eq!(fs::read(dst.join(&ids[0]).join(cli)).unwrap(), [0]);
        assert_eq!(fs::read_to_string(dst.join("active.json")).unwrap(), marker);
        assert!(dst.join("notes/keep").is_file());
        assert_eq!(
            ids.iter()
                .filter(|id| dst.join(id).join(cli).is_file())
                .count(),
            2
        );
        assert!(ids.iter().all(|id| src.join(id).join(cli).is_file()));
    }
}

#[test]
fn untrusted_or_missing_active_marker_never_filters_the_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("app.codeg/agent-updates");
    let src = old.join("Codex CLI");
    fs::create_dir_all(&src).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    for marker in [
        None,
        Some("bad".to_string()),
        Some(serde_json::json!({"directory":id,"version":"1.0","entry":"missing"}).to_string()),
    ] {
        if let Some(text) = marker {
            fs::write(src.join("active.json"), text).unwrap();
        }
        assert!(agent_import(&src, &old).unwrap().is_none());
    }
}
