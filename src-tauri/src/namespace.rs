//! First launch after the storage rename. The old installation is a fallback
//! for rollback, never a second writable database. In particular, the two
//! markers shipped briefly in 0.30.45/46 are NOT proof that maxcode.db exists.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};

use crate::commands::backup::restore;
use crate::db::{self, database_file_name, error::DbError};

pub const APP_DIR: &str = "app.maxcode";
const LEGACY_DB: &str = "codeg.db";
const COMPLETE: &str = ".maxcode-storage-v2";
const PREVIOUS_IMPORT: &str = ".maxcode-imported-from-codeg.json";
pub(crate) const IMPORTED: &str = ".maxcode-db-import-v2";
const STAGE_PREFIX: &str = ".maxcode-upgrade-v2-";
const STAGE_OWNER: &str = ".maxcode-stage-owner";

/// Resolve pre-rename launch scripts before threads start. Only consume knobs
/// owned by the server; arbitrary environment variables belong to the caller.
pub fn normalize_environment() {
    for suffix in [
        "DATA_DIR",
        "HOME",
        "STATIC_DIR",
        "HOST",
        "PORT",
        "TOKEN",
        "PUBLIC_URL",
        "LOG",
        "LOG_MAX_FILES",
        "LOG_MAX_BYTES",
        "RUNTIME",
        "ELECTRON_READY_FILE",
        "SUPERVISED",
        "RESTART_DELAY_MS",
        "UPGRADE_TRIAL_SECS",
        "MCP_BIN",
        "UPLOAD_MAX_TOTAL_BYTES",
        "UPLOAD_QUOTA_STRICT",
        "BACKUP_UPLOAD_MAX_BYTES",
        "WORKSPACE_UPLOAD_MAX_CONCURRENCY",
        "WORKSPACE_ZIP_MAX_CONCURRENCY",
        "WORKSPACE_TRANSFER_IDLE_TIMEOUT_SECS",
        "REMOTE_WORKSPACE_DOWNLOAD_MAX_CONCURRENCY",
        "REMOTE_WORKSPACE_UPLOAD_MAX_CONCURRENCY",
        "OFFICE_WATCH_IDLE_TIMEOUT_SECS",
        "ACP_TMP_ROOT",
        "ACP_TMP_ISOLATION",
        "ACP_IDLE_TIMEOUT_SECS",
        "ACP_BACKGROUND_KEEPALIVE_MAX_SECS",
        "ACP_SPAWN_HANDSHAKE_TIMEOUT_SECS",
        "ACP_DEBUG",
        "ACP_FS_EXTRA_ROOTS",
        "ACP_FS_POLICY",
        "ACP_HOST_TOOLS",
    ] {
        let name = format!("MAXCODE_{suffix}");
        if std::env::var_os(&name).is_none_or(|v| v.is_empty()) {
            if let Some(old) = std::env::var_os(format!("CODEG_{suffix}")).filter(|v| !v.is_empty())
            {
                std::env::set_var(name, old);
            }
        }
    }
}

pub fn server_data_dir() -> PathBuf {
    dirs::data_dir()
        .map(|d| d.join("maxcode"))
        .unwrap_or_else(|| PathBuf::from(".maxcode-data"))
}

pub struct Layout {
    pub data: PathBuf,
    previous: Option<PathBuf>,
    home: Option<(PathBuf, PathBuf)>,
    auxiliary: Vec<(PathBuf, PathBuf)>,
}

impl Layout {
    /// Also covers a bind mount or operator-selected directory: change only
    /// the DB filename inside it. Never search a neighbouring installation.
    pub(crate) fn local(data: PathBuf) -> Self {
        Self {
            data,
            previous: None,
            home: None,
            auxiliary: Vec::new(),
        }
    }

    pub fn resolve(electron: bool) -> Self {
        let setting = |name| {
            std::env::var_os(name)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        };
        let custom = setting("MAXCODE_DATA_DIR");
        let data = custom.clone().unwrap_or_else(server_data_dir);
        let mut layout = Self::local(crate::git_credential::absolutize(&data));
        layout.previous = if electron {
            // Only the ordinary Electron launcher passes a source; smoke and
            // explicitly selected directories do not.
            setting("MAXCODE_LEGACY_DATA_DIR")
        } else if custom.is_none() {
            Some(
                dirs::data_dir()
                    .map(|d| d.join("codeg"))
                    .unwrap_or_else(|| crate::git_credential::absolutize(Path::new(".codeg-data"))),
            )
        } else {
            None
        };
        if setting("MAXCODE_HOME").is_none() {
            layout.home = dirs::home_dir()
                .map(|home| (home.join(".codeg"), home.join(crate::paths::HOME_DIR_NAME)));
        }
        if layout.previous.is_some()
            && (!electron || layout.data.parent() == dirs::data_dir().as_deref())
        {
            // Windows local data is separate from roaming data. On macOS and
            // Linux it can coincide with the desktop data tree. Do not copy
            // the desktop DB when starting a standalone server.
            for (base, leaf) in [
                (dirs::data_local_dir(), "agent-updates"),
                (dirs::cache_dir(), "acp-binaries"),
            ] {
                if let Some(base) = base {
                    let old = base.join("app.codeg");
                    if layout.previous.as_ref() != Some(&old) {
                        layout
                            .auxiliary
                            .push((old.join(leaf), base.join(APP_DIR).join(leaf)));
                    }
                }
            }
        }
        layout
    }

    /// Create the default destination privately before the logger can create
    /// it with inherited permissions. Explicit mount points stay as selected.
    pub fn prepare_root(&self) -> io::Result<()> {
        if self.previous.is_some() {
            real_directory(&self.data)?;
        }
        private_dir(&self.data)
    }

    /// Held through schema initialization and the completion marker. The OS
    /// releases the advisory lock even if an update is killed part-way through.
    pub(crate) async fn prepare(&self) -> Result<(File, bool), DbError> {
        self.prepare_root()?;
        let lock = lock_directory(&self.data)?;
        let current = self.data.join(database_file_name());
        let completed = regular(&self.data.join(COMPLETE))?;
        if regular(&current)? {
            if fs::metadata(&current)?.len() == 0 {
                return Err(DbError::Migration(format!(
                    "{} is empty. Refusing to initialize over existing data.",
                    current.display()
                )));
            }
            // A previous launch can have died between publishing the verified
            // DB and writing COMPLETE. Never replay the import over it.
            if !completed {
                history_digest(&open_source(&current)?)?;
                self.import_settings()?;
            } else if !self.data.join(restore::PENDING_MARKER).try_exists()? {
                // Never let the schema migrator initialize an unrelated, valid
                // SQLite file that replaced a previously published database.
                has_history(&current)?;
            }
            return Ok((lock, false));
        }
        if completed {
            // During a crash-resumable restore the old DB can already be in
            // its safety snapshot. Only the restore engine may fill that gap.
            if !self.data.join(restore::PENDING_MARKER).try_exists()? {
                return Err(DbError::Migration(format!("{} is missing after a previous successful launch. Restore it before restarting.", current.display())));
            }
            return Ok((lock, false));
        }
        reject_orphan_sidecars(&current)?;
        let previous = match &self.previous {
            Some(path) if real_directory(path)? => Some(path.as_path()),
            _ => None,
        };
        let local = self.data.join(LEGACY_DB);
        let local_exists = regular(&local)?;
        let mut source = None;
        if let Some(dir) = previous {
            let old = dir.join(LEGACY_DB);
            if regular(&old)? {
                // 0.30.47+ went back to app.codeg. A stale codeg.db and
                // "complete" marker in app.maxcode must not hide its updates.
                source = if local_exists && !has_history(&old)? && has_history(&local)? {
                    // The user may have rolled back to an empty profile while
                    // the only populated database is still in the v1 tree.
                    Some(self.data.as_path())
                } else {
                    Some(dir)
                };
            } else {
                reject_orphan_sidecars(&old)?;
            }
        }
        if source.is_none() && local_exists {
            source = Some(&self.data);
        }
        if !local_exists {
            reject_orphan_sidecars(&local)?;
        }
        for dir in previous.into_iter().chain([self.data.as_path()]) {
            // Unlike a log directory these locks are only made after the
            // database has actually been opened by an older release.
            if source.is_none()
                && (regular(&dir.join("codeg.db.lock"))?
                    || regular(&dir.join("codeg.db.tasks.lock"))?)
            {
                return Err(DbError::Migration(format!(
                    "A previous database is missing from {}. Restore it before restarting.",
                    dir.display()
                )));
            }
            if dir.join(restore::PENDING_MARKER).try_exists()?
                || dir.join(".codeg-restore-pending.json").try_exists()?
            {
                return Err(DbError::Migration(format!("A restore is pending in {}. Finish it with the previous version before upgrading.", dir.display())));
            }
        }
        self.pin_source(source)?;
        let mut locks = Vec::new();
        let stage = staging(&self.data)?;
        let staged_db = tempfile::NamedTempFile::new_in(stage.path())?.into_temp_path();
        let mut watcher = None;
        if let Some(dir) = source {
            eprintln!("[maxcode-upgrade] begin SQLite snapshot");
            for name in ["codeg.db.lock", "codeg.db.tasks.lock"] {
                let path = dir.join(name);
                if regular(&path)? {
                    let file = File::open(&path)?;
                    file.try_lock().map_err(|_| {
                        DbError::Migration(format!(
                            "Another instance is using {}. Close it and retry.",
                            dir.display()
                        ))
                    })?;
                    locks.push(file);
                }
            }
            let mut db = open_source(&dir.join(LEGACY_DB))?;
            let version = data_version(&db)?;
            let digest = snapshot(&mut db, &staged_db)?;
            // Apply even historic SeaORM upgrades to the private copy.
            db::migrate_schema(&staged_db).await?;
            verify_snapshot(&staged_db, Some(digest))?;
            watcher = Some((db, version));
        } else {
            // Stage new installations too. An interrupted first boot must
            // never leave a half-initialized file looking like a live DB.
            db::migrate_schema(&staged_db).await?;
            verify_snapshot(&staged_db, None)?;
        }

        self.import_settings()?;
        if let Some(old) = previous.filter(|_| source != Some(self.data.as_path())) {
            import_tree(old, &self.data, true)?;
        }
        if let Some((db, version)) = watcher {
            if data_version(&db)? != version {
                return Err(DbError::Migration(
                    "Legacy data changed during upgrade. Close the old application and retry."
                        .into(),
                ));
            }
        }

        // No-clobber publication is the commit point. Even a writer ignoring
        // our advisory lock cannot have its new database overwritten here.
        reject_orphan_sidecars(&current)?;
        staged_db.persist_noclobber(&current).map_err(|e| e.error)?;
        sync_dir(&self.data)?;
        Ok((lock, true))
    }

    // Remember the chosen source before the first potentially long operation.
    // If a disconnected drive or a rollback leaves only a stale v1 copy, a
    // retry must not silently switch to that copy or initialize an empty store.
    fn pin_source(&self, source: Option<&Path>) -> Result<(), DbError> {
        let path = self.data.join(IMPORTED);
        let origin = source.map(|dir| {
            if dir == self.data {
                "local"
            } else {
                "previous"
            }
        });
        if regular(&path)? {
            if Some(fs::read_to_string(path)?.as_str()) != origin {
                return Err(DbError::Migration(
                    "The original database for the interrupted upgrade is missing or changed location. Reconnect it and retry.".into(),
                ));
            }
        } else if let Some(origin) = origin {
            let mut file = tempfile::NamedTempFile::new_in(&self.data)?;
            file.write_all(origin.as_bytes())?;
            file.as_file().sync_all()?;
            file.persist_noclobber(path).map_err(|e| e.error)?;
            sync_dir(&self.data)?;
        }
        Ok(())
    }

    fn import_settings(&self) -> io::Result<()> {
        if let Some((old, new)) = &self.home {
            // A custom DATA_DIR may be ~/.maxcode itself. The data lock and
            // completion marker then belong to both stores.
            import_tree(old, new, *new == self.data)?;
        }
        for (old, new) in &self.auxiliary {
            import_tree(old, new, false)?;
        }
        Ok(())
    }

    pub(crate) fn finish(&self) -> io::Result<()> {
        if !regular(&self.data.join(COMPLETE))? {
            remove_abandoned_stages(&self.data);
            write_marker(&self.data, COMPLETE)?;
            eprintln!("[maxcode-upgrade] ready");
        }
        Ok(())
    }
}

fn open_source(path: &Path) -> Result<Connection, DbError> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| DbError::Migration(format!("Cannot open {}: {e}", path.display())))
}

fn has_history(path: &Path) -> Result<bool, DbError> {
    open_source(path)?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM conversation) OR EXISTS(SELECT 1 FROM folder)",
            [],
            |row| row.get(0),
        )
        .map_err(sqlite_error)
}

fn sqlite_error(error: rusqlite::Error) -> DbError {
    DbError::Migration(format!("Cannot verify the MaxCode database: {error}"))
}

/// Check the actual bindings, not just a count. Do not rewrite user messages,
/// provider names, native CLI working directories or transcript byte offsets.
fn history_digest(db: &Connection) -> Result<[u8; 32], DbError> {
    let mut hash = Sha256::new();
    for query in [
        "SELECT id, path FROM folder ORDER BY id",
        "SELECT id, folder_id, agent_type, external_id FROM conversation ORDER BY id",
    ] {
        let mut stmt = db.prepare(query).map_err(sqlite_error)?;
        let columns = stmt.column_count();
        let mut rows = stmt.query([]).map_err(sqlite_error)?;
        while let Some(row) = rows.next().map_err(sqlite_error)? {
            for i in 0..columns {
                use rusqlite::types::ValueRef;
                match row.get_ref(i).map_err(sqlite_error)? {
                    ValueRef::Integer(n) => hash.update(n.to_le_bytes()),
                    ValueRef::Text(bytes) => {
                        hash.update((bytes.len() as u64).to_le_bytes());
                        hash.update(bytes);
                    }
                    ValueRef::Null => hash.update(u64::MAX.to_le_bytes()),
                    _ => return Err(DbError::Migration("Invalid session binding".into())),
                }
            }
        }
    }
    Ok(hash.finalize().into())
}

fn data_version(db: &Connection) -> Result<i64, DbError> {
    db.query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(sqlite_error)
}

fn snapshot(db: &mut Connection, dest: &Path) -> Result<[u8; 32], DbError> {
    db.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(sqlite_error)?;
    // One pinned read transaction includes committed WAL pages, including
    // writes not yet checkpointed into codeg.db. Never copy live sidecars.
    let tx = db.transaction().map_err(sqlite_error)?;
    let digest = history_digest(&tx)?;
    tx.backup(rusqlite::MAIN_DB, dest, rusqlite::backup::NO_PROGRESS)
        .map_err(sqlite_error)?;
    Ok(digest)
}

fn verify_snapshot(path: &Path, expected: Option<[u8; 32]>) -> Result<(), DbError> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(sqlite_error)?;
    // Force the staging WAL into the main file before publishing just that file.
    let mode: String = db
        .query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))
        .map_err(sqlite_error)?;
    let check: String = db
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(sqlite_error)?;
    let actual = history_digest(&db)?;
    if mode != "delete" || check != "ok" || expected.is_some_and(|digest| actual != digest) {
        return Err(DbError::Migration(
            "Database integrity or session binding verification failed".into(),
        ));
    }
    drop(db);
    File::options().write(true).open(path)?.sync_all()?;
    Ok(())
}

fn reject_orphan_sidecars(db: &Path) -> io::Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut name = db.as_os_str().to_owned();
        name.push(suffix);
        if regular(Path::new(&name))? {
            return Err(io::Error::other(format!(
                "Missing database with existing sidecars: {}",
                db.display()
            )));
        }
    }
    Ok(())
}

fn lock_directory(path: &Path) -> io::Result<File> {
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.join(".maxcode-upgrade.lock"))?;
    file.try_lock().map_err(|e| {
        io::Error::other(format!("Cannot lock {} for upgrade: {e}", path.display()))
    })?;
    Ok(file)
}

fn private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn sync_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn write_marker(root: &Path, marker: &str) -> io::Result<()> {
    let file = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join(marker))?;
    file.sync_all()?;
    sync_dir(root)
}

fn staging(root: &Path) -> io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let dir = builder.prefix(STAGE_PREFIX).tempdir_in(root)?;
    fs::write(
        dir.path().join(STAGE_OWNER),
        dir.path().file_name().unwrap().as_encoded_bytes(),
    )?;
    Ok(dir)
}

// TempDir handles ordinary errors. After a hard kill, reclaim only our own
// scratch copies under the store lock. Only the reproducible agent cache
// can reclaim scratch space before retrying. Keep data stages until commit.
fn remove_abandoned_stages(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for item in entries.flatten() {
        let name = item.file_name();
        if !name.as_encoded_bytes().starts_with(STAGE_PREFIX.as_bytes())
            || !real_directory(&item.path()).unwrap_or(false)
        {
            continue;
        }
        let owner = item.path().join(STAGE_OWNER);
        if regular(&owner).unwrap_or(false)
            && fs::read(owner).is_ok_and(|contents| contents == name.as_encoded_bytes())
        {
            let _ = fs::remove_dir_all(item.path());
        }
    }
}

// Do not mistake inaccessible roots, broken links or non-files for a fresh install.
fn entry(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn link_like(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn regular(path: &Path) -> io::Result<bool> {
    match entry(path)? {
        None => Ok(false),
        Some(m) if m.is_file() && !link_like(&m) => Ok(true),
        _ => Err(io::Error::other(format!(
            "Expected a regular file: {}",
            path.display()
        ))),
    }
}

fn real_directory(path: &Path) -> io::Result<bool> {
    match entry(path)? {
        None => Ok(false),
        Some(m) if m.is_dir() && !link_like(&m) => Ok(true),
        _ => Err(io::Error::other(format!(
            "Expected a private directory: {}",
            path.display()
        ))),
    }
}

/// Each independent store can be resumed after a crash. A directory created
/// early by logging is harmless. For a v1 import, prefer the active pre-update
/// files but retain every displaced file under a separate recovery directory.
fn import_tree(old: &Path, new: &Path, data: bool) -> io::Result<()> {
    if !real_directory(old)? {
        return Ok(());
    }
    if !real_directory(new)? {
        private_dir(new)?;
    }
    let _lock = if data {
        None
    } else {
        Some(lock_directory(new)?)
    };
    if !data && regular(&new.join(COMPLETE))? {
        return Ok(());
    }
    eprintln!("[maxcode-upgrade] begin file copy");
    let prior = regular(&new.join(PREVIOUS_IMPORT))? || (data && regular(&old.join(LEGACY_DB))?);
    let canonical = old.canonicalize()?;
    let target = new.canonicalize()?;
    if target.starts_with(&canonical) || canonical.starts_with(&target) {
        return Err(io::Error::other("Overlapping old and new data directories"));
    }
    if !data
        && old.ends_with("app.codeg/agent-updates")
        && new.ends_with("app.maxcode/agent-updates")
    {
        eprintln!("[maxcode-upgrade] begin agent cache");
        remove_abandoned_stages(new);
    }
    let stage = staging(new)?;
    let files = stage.path().join("files");
    private_dir(&files)?;
    let mut progress = ImportProgress::new();
    copy_tree(&canonical, &files, &canonical, new, &mut progress)?;
    let recovery = new.join(format!(".maxcode-before-upgrade-{}", uuid::Uuid::new_v4()));
    publish_tree(
        &files,
        new,
        prior.then_some(recovery.as_path()),
        &mut progress,
    )?;
    drop(stage);
    if !data {
        remove_abandoned_stages(new);
        write_marker(new, COMPLETE)?;
    }
    Ok(())
}

// Renew the desktop startup deadline only while work actually advances.
// Never include filenames, user settings or conversation text in progress events.
struct ImportProgress {
    last: std::time::Instant,
    entries: u64,
}

impl ImportProgress {
    fn new() -> Self {
        Self {
            last: std::time::Instant::now(),
            entries: 0,
        }
    }

    fn advance(&mut self) {
        self.entries += 1;
        if self.last.elapsed() >= std::time::Duration::from_secs(5) {
            eprintln!("[maxcode-upgrade] progress {}", self.entries);
            self.last = std::time::Instant::now();
        }
    }
}

// Windows scanners can hold a newly written file briefly. Retry only sharing
// and lock violations, never a missing source or an access-control failure.
fn transfer<T>(from: &Path, to: &Path, mut action: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let mut result = action();
    if cfg!(windows) {
        for ms in [50, 100, 200, 400, 800] {
            if !matches!(&result, Err(e) if matches!(e.raw_os_error(), Some(32 | 33))) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(ms));
            result = action();
        }
    }
    result.map_err(|err| {
        io::Error::new(
            err.kind(),
            format!(
                "Cannot migrate {} to {}: {err}",
                from.display(),
                to.display()
            ),
        )
    })
}

// Immutable UUID prefixes are managed by agent_auto_updates. The old
// profile remains the authoritative rollback copy. Keep one additional
// launchable candidate, never select the active version by timestamp.
struct AgentImport {
    marker: Vec<u8>,
    skip: std::collections::HashSet<std::ffi::OsString>,
}

fn agent_import(src: &Path, root: &Path) -> io::Result<Option<AgentImport>> {
    let Some(parent) = src.parent() else {
        return Ok(None);
    };
    if !(parent == root && root.ends_with("app.codeg/agent-updates")
        || parent.parent() == Some(root)
            && root.ends_with("app.codeg")
            && parent.ends_with("agent-updates"))
    {
        return Ok(None);
    }
    let marker_path = src.join("active.json");
    if !regular(&marker_path).unwrap_or(false) {
        return Ok(None);
    }
    let marker = fs::read(marker_path)?;
    let Some((active, executable)) =
        crate::commands::agent_auto_updates::migration_entry(src, &marker)
    else {
        return Ok(None);
    };
    let prefix = src.join(&active);
    if !real_directory(&prefix)? || !prefix.join(&executable).is_file() {
        return Ok(None);
    }
    let mut candidates = Vec::new();
    for item in fs::read_dir(src)? {
        let item = item?;
        let name = item.file_name();
        let Some(id) = name.to_str().and_then(|s| uuid::Uuid::parse_str(s).ok()) else {
            continue;
        };
        if id.to_string() != name.to_string_lossy() || name.eq_ignore_ascii_case(&active) {
            continue;
        }
        let meta = fs::symlink_metadata(item.path())?;
        if meta.is_dir() && !link_like(&meta) && item.path().join(&executable).is_file() {
            candidates.push((meta.modified()?, name));
        }
    }
    candidates.sort_unstable();
    candidates.pop();
    Ok(Some(AgentImport {
        marker,
        skip: candidates.into_iter().map(|(_, name)| name).collect(),
    }))
}

fn copy_tree(
    src: &Path,
    dst: &Path,
    root: &Path,
    final_root: &Path,
    progress: &mut ImportProgress,
) -> io::Result<()> {
    let agent = agent_import(src, root)?;
    for item in fs::read_dir(src)? {
        let item = item?;
        let name = item.file_name();
        if agent.as_ref().is_some_and(|plan| plan.skip.contains(&name)) {
            continue;
        }
        let text = name.to_string_lossy();
        if src == root
            && (matches!(
                text.as_ref(),
                "codeg.db"
                    | "codeg.db-wal"
                    | "codeg.db-shm"
                    | "codeg.db-journal"
                    | "codeg.db.lock"
                    | "codeg.db.tasks.lock"
                    | "maxcode.db"
                    | "maxcode.db-wal"
                    | "maxcode.db-shm"
                    | "maxcode.db-journal"
                    | "git-credential-codeg.sh"
                    | "git-credential-codeg.bat"
                    | "logs"
                    | restore::STAGING_DIR
                    | restore::PENDING_MARKER
                    | ".codeg-restore-staging"
                    | ".codeg-backup-tmp"
                    | ".codeg-restore-upload"
                    | ".codeg-restore-prepared"
            ) || text.starts_with(".maxcode-")
                || text.starts_with(".codeg-update-"))
        {
            continue;
        }
        let from = item.path();
        let to = dst.join(name);
        let meta = fs::symlink_metadata(&from)?;
        if link_like(&meta) {
            // Preserve internal npm/skill links, rebasing even relative links
            // that would otherwise lead back to the old installation.
            let resolved = match from.canonicalize() {
                Ok(path) => path,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            };
            let Ok(relative) = resolved.strip_prefix(root) else {
                continue;
            };
            let target = final_root.join(relative);
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, to)?;
            #[cfg(windows)]
            if resolved.is_dir() {
                junction::create(target, to)?;
            } else {
                // Creating file symlinks may require developer mode on Windows.
                fs::copy(resolved, to)?;
            }
        } else if meta.is_dir() {
            if src == root && root.ends_with("app.codeg") && from.ends_with("agent-updates") {
                eprintln!("[maxcode-upgrade] begin agent cache");
            }
            private_dir(&to)?;
            copy_tree(&from, &to, root, final_root, progress)?;
        } else if meta.is_file() && transfer(&from, &to, || fs::copy(&from, &to))? != meta.len() {
            return Err(io::Error::other(format!(
                "File changed during migration: {}",
                from.display()
            )));
        }
        progress.advance();
    }
    if let Some(plan) = agent {
        if fs::read(src.join("active.json"))? != plan.marker
            || fs::read(dst.join("active.json"))? != plan.marker
        {
            return Err(io::Error::other(
                "Active agent changed during upgrade. Close the old application and retry.",
            ));
        }
    }
    Ok(())
}

fn publish_tree(
    staged: &Path,
    target: &Path,
    recovery: Option<&Path>,
    progress: &mut ImportProgress,
) -> io::Result<()> {
    for item in fs::read_dir(staged)? {
        let item = item?;
        let name = item.file_name();
        let dest = target.join(&name);
        if let Some(existing) = entry(&dest)? {
            let incoming = fs::symlink_metadata(item.path())?;
            if existing.is_dir()
                && !link_like(&existing)
                && incoming.is_dir()
                && !link_like(&incoming)
            {
                publish_tree(
                    &item.path(),
                    &dest,
                    recovery.map(|r| r.join(&name)).as_deref(),
                    progress,
                )?;
                continue;
            }
            let Some(backup) = recovery else {
                // User-owned, unmarked configuration always takes precedence.
                continue;
            };
            private_dir(backup)?;
            let saved = backup.join(&name);
            transfer(&dest, &saved, || fs::rename(&dest, &saved))?;
        }
        transfer(&item.path(), &dest, || fs::rename(item.path(), &dest))?;
        progress.advance();
    }
    sync_dir(target)
}

#[cfg(test)]
#[path = "../../src/maxcode-contracts/product-namespace.contract.rs"]
mod contract;
