//! A disposable search database, independent of the authoritative workspace.
//! Indexing is read-only with respect to native transcripts and session IDs.
use crate::app_error::AppCommandError;
use crate::app_state::AppState;
use crate::db::entities::conversation::ConversationKind;
use crate::db::service::{agent_setting_service, conversation_service};
use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::sync::{Mutex, Notify};

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MessageHit {
    pub conversation_id: i32,
    pub turn_id: String,
    pub turn_index: i64,
    pub block_index: i64,
    pub snippet: String,
}

#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum IndexAction {
    Status,
    Enable,
    Disable,
    Rebuild,
}
#[derive(serde::Serialize)]
pub struct IndexStatus {
    pub enabled: bool,
    pub bytes: i64,
    pub conversations: i64,
}

const MEMORY_LIMIT: i64 = 48 * 1024 * 1024;
// One rowid interval per conversation lets SQLite apply a range constraint even
// to two-character queries. Never reuse a removed conversation's coordinates.
fn bounds(id: i32) -> (i64, i64) {
    let first = i64::from(id) << 32;
    (first, first | 0xffff_ffff)
}

struct Store {
    db: Connection,
    persistent: bool,
}
impl Store {
    fn open(path: Option<&Path>) -> rusqlite::Result<Self> {
        let db = match path {
            Some(p) => Connection::open(p)?,
            None => Connection::open_in_memory()?,
        };
        db.execute_batch("PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY, stamp TEXT NOT NULL, indexed INTEGER NOT NULL);
        CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(body,turn_id UNINDEXED,turn_idx UNINDEXED,block_idx UNINDEXED,tokenize='trigram');")?;
        Ok(Self {
            db,
            persistent: path.is_some(),
        })
    }
    fn status(&self) -> rusqlite::Result<IndexStatus> {
        self.db.query_row("SELECT page_count*page_size,(SELECT count(*) FROM revisions) FROM pragma_page_count,pragma_page_size",[],|r|Ok(IndexStatus{enabled:self.persistent,bytes:r.get(0)?,conversations:r.get(1)?}))
    }
    fn fresh(&self, id: i32, stamp: &str) -> rusqlite::Result<bool> {
        // External terminals do not always update MaxCode's row. Periodically
        // reconcile even an unchanged stamp; live rows use the shorter TTL.
        let ttl = if self.persistent { 86400 } else { 60 };
        Ok(self
            .db
            .query_row(
                "SELECT 1 FROM revisions WHERE id=? AND stamp=? AND indexed>unixepoch()-?",
                params![id, stamp, ttl],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }
    fn prune(&mut self, visible: &HashSet<i32>) -> rusqlite::Result<()> {
        let ids = self
            .db
            .prepare("SELECT id FROM revisions")?
            .query_map([], |r| r.get::<_, i32>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let tx = self.db.transaction()?;
        for id in ids.into_iter().filter(|id| !visible.contains(id)) {
            tx.execute(
                "DELETE FROM messages WHERE rowid BETWEEN ? AND ?",
                bounds(id),
            )?;
            tx.execute("DELETE FROM revisions WHERE id=?", [id])?;
        }
        tx.commit()
    }
    fn replace(&mut self, id: i32, stamp: &str, turns: Vec<MessageTurn>) -> rusqlite::Result<()> {
        if !self.persistent && self.status()?.bytes > MEMORY_LIMIT {
            *self = Self::open(None)?;
        }
        let tx = self.db.transaction()?;
        let (mut row, last) = bounds(id);
        tx.execute(
            "DELETE FROM messages WHERE rowid BETWEEN ? AND ?",
            (row, last),
        )?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO messages(rowid,body,turn_id,turn_idx,block_idx) VALUES(?,?,?,?,?)",
            )?;
            for (i, turn) in turns.into_iter().enumerate() {
                if matches!(turn.role, TurnRole::System) {
                    continue;
                }
                for (j, block) in turn.blocks.into_iter().enumerate() {
                    let ContentBlock::Text { mut text } = block else {
                        continue;
                    };
                    if matches!(turn.role, TurnRole::User) {
                        if let Some((key, _)) = text
                            .strip_prefix("[MaxCode context ")
                            .and_then(|s| s.split_once(']'))
                        {
                            if key.len() <= 36 {
                                let key = key.to_owned();
                                super::chat_history::strip_context(&mut text, &key);
                            }
                        }
                    }
                    if text.is_empty() {
                        continue;
                    }
                    if row == last {
                        return Err(rusqlite::Error::InvalidQuery);
                    }
                    row += 1;
                    insert.execute(params![row, text, turn.id, i as i64, j as i64])?;
                }
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO revisions VALUES(?,?,unixepoch())",
            params![id, stamp],
        )?;
        tx.commit()
    }
    fn find(&self, id: i32, query: &str) -> rusqlite::Result<Vec<MessageHit>> {
        let indexed = query.chars().count() >= 3;
        let predicate = if indexed {
            "messages MATCH ?1"
        } else {
            "instr(lower(body),lower(?1))>0"
        };
        let term = if indexed {
            format!("\"{}\"", query.replace('"', "\"\""))
        } else {
            query.to_owned()
        };
        let (lo, hi) = bounds(id);
        let mut stmt=self.db.prepare(&format!("SELECT turn_id,turn_idx,block_idx,body FROM messages WHERE {predicate} AND rowid BETWEEN ?2 AND ?3 ORDER BY rowid DESC LIMIT 20"))?;
        let pattern = regex::RegexBuilder::new(&regex::escape(query))
            .case_insensitive(true)
            .build()
            .expect("bounded literal");
        let rows = stmt.query_map(params![term, lo, hi], |row| {
            let body: String = row.get(3)?;
            let pos = pattern.find(&body).map_or(0, |m| m.start());
            let start = body[..pos]
                .char_indices()
                .rev()
                .nth(29)
                .map_or(0, |(i, _)| i);
            Ok(MessageHit {
                conversation_id: id,
                turn_id: row.get(0)?,
                turn_index: row.get(1)?,
                block_index: row.get(2)?,
                snippet: body[start..].chars().take(240).collect(),
            })
        })?;
        rows.collect()
    }
}

#[derive(Default)]
pub struct MessageIndex {
    store: Arc<Mutex<Option<Store>>>,
    // Serialize refreshes and deletion, including in-flight parses. A cancelled
    // HTTP request cannot reopen the file after the user has disabled it.
    gate: Mutex<()>,
    wake: Notify,
}

fn visible(c: &DbConversationSummary) -> bool {
    !c.hide_from_conversation_list
        && c.parent_id.is_none()
        && (c.external_id.is_some() || !c.handoff_agents.is_empty())
        && matches!(c.kind, ConversationKind::Regular | ConversationKind::Chat)
}

impl MessageIndex {
    async fn blocking<T: Send + 'static>(
        &self,
        data: &Path,
        f: impl FnOnce(&mut Option<Store>, &Path) -> Result<T, AppCommandError> + Send + 'static,
    ) -> Result<T, AppCommandError> {
        let store = self.store.clone();
        let file = data.join("message-search-v1.sqlite");
        tokio::task::spawn_blocking(move || f(&mut store.blocking_lock(), &file))
            .await
            .map_err(|e| AppCommandError::task_execution_failed(e.to_string()))?
    }
    async fn access<T: Send + 'static>(
        &self,
        data: &Path,
        f: impl FnOnce(&mut Store) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T, AppCommandError> {
        self.blocking(data, move |slot, path| {
            if slot.is_none() {
                *slot = Some(Store::open(path.is_file().then_some(path)).map_err(index_error)?);
            }
            f(slot.as_mut().unwrap()).map_err(index_error)
        })
        .await
    }
    pub async fn configure(
        &self,
        data: &Path,
        action: IndexAction,
    ) -> Result<IndexStatus, AppCommandError> {
        let _guard = self.gate.lock().await;
        self.blocking(data, move |slot, path| {
            if matches!(action, IndexAction::Disable | IndexAction::Rebuild) {
                *slot = None;
                if path.try_exists().map_err(AppCommandError::io)? {
                    std::fs::remove_file(path).map_err(AppCommandError::io)?;
                }
            }
            if matches!(action, IndexAction::Enable | IndexAction::Rebuild) {
                if !path.try_exists().map_err(AppCommandError::io)? {
                    let file = tempfile::NamedTempFile::new_in(path.parent().unwrap())
                        .map_err(AppCommandError::io)?;
                    file.persist_noclobber(path)
                        .map_err(|e| AppCommandError::io(e.error))?;
                }
                *slot = Some(Store::open(Some(path)).map_err(index_error)?);
            }
            Ok(())
        })
        .await?;
        if matches!(action, IndexAction::Enable | IndexAction::Rebuild) {
            self.wake.notify_one();
        }
        self.access(data, |s| s.status()).await
    }
    async fn refresh(
        &self,
        state: &AppState,
        c: DbConversationSummary,
        revision: i64,
        query: Option<String>,
    ) -> Result<Vec<MessageHit>, AppCommandError> {
        if !visible(&c) {
            return Ok(vec![]);
        }
        let id = c.id;
        let stamp = format!(
            "{}:{}:{}:{}:{}:{}",
            c.agent_type,
            c.folder_id,
            c.updated_at,
            c.status,
            revision,
            c.external_id.as_deref().unwrap_or_default()
        );
        let data = &state.data_dir;
        let background = query.is_none();
        let handoff = !c.handoff_agents.is_empty();
        let key = stamp.clone();
        let hit = self
            .access(data, move |store| {
                if background && !store.persistent {
                    return Ok(true);
                }
                if handoff || c.status == "in_progress" {
                    return Ok(false);
                }
                store.fresh(id, &key)
            })
            .await?;
        let turns = if hit {
            None
        } else {
            let conn = &state.db.conn;
            let result = if handoff {
                super::chat_history::searchable_turns(conn, id).await
            } else {
                super::conversations::get_conversation_core(
                    conn,
                    c.agent_type,
                    c.external_id.unwrap_or_default(),
                )
                .await
                .map(|d| d.turns)
            };
            let Ok(turns) = result else { return Ok(vec![]) };
            Some(turns)
        };
        self.access(data, move |store| {
            if let Some(turns) = turns {
                store.replace(id, &stamp, turns)?;
            }
            match query {
                Some(q) => store.find(id, &q),
                None => Ok(Vec::new()),
            }
        })
        .await
    }
    pub(crate) async fn search(
        &self,
        state: &AppState,
        ids: Vec<i32>,
        query: &str,
    ) -> Result<Vec<MessageHit>, AppCommandError> {
        let query = query.trim();
        if ids.len() > 8 || query.is_empty() || query.contains('\0') || query.chars().count() > 200
        {
            return Err(AppCommandError::invalid_input("Invalid message search"));
        }
        let mut hits = Vec::new();
        let mut seen = HashSet::new();
        let settings = agent_setting_service::list_map_by_agent_type(&state.db.conn).await?;
        for id in ids.into_iter().filter(|id| seen.insert(*id)) {
            let _guard = self.gate.lock().await;
            let c = conversation_service::get_by_id(&state.db.conn, id).await?;
            let revision = settings
                .get(&c.agent_type)
                .map_or(0, |s| s.updated_at.timestamp_micros());
            hits.extend(
                self.refresh(state, c, revision, Some(query.to_owned()))
                    .await?,
            );
        }
        Ok(hits)
    }
    async fn reconcile(state: &Arc<AppState>) -> Result<(), AppCommandError> {
        let index = &state.message_index;
        if !index.access(&state.data_dir, |s| Ok(s.persistent)).await? {
            return Ok(());
        }
        let db = &state.db.conn;
        let rows = conversation_service::list_all(db, None, None, None, None, None, false).await?;
        let ids = rows
            .iter()
            .filter(|c| visible(c))
            .map(|c| c.id)
            .collect::<HashSet<_>>();
        index
            .access(&state.data_dir, move |s| s.prune(&ids))
            .await?;
        let settings = agent_setting_service::list_map_by_agent_type(db).await?;
        for c in rows
            .into_iter()
            .filter(|c| visible(c) && c.status != "in_progress" && c.handoff_agents.is_empty())
        {
            let rev = settings
                .get(&c.agent_type)
                .map_or(0, |s| s.updated_at.timestamp_micros());
            let guard = index.gate.lock().await;
            if !index.access(&state.data_dir, |s| Ok(s.persistent)).await? {
                break;
            }
            index.refresh(state, c, rev, None).await?;
            drop(guard);
            tokio::task::yield_now().await;
        }
        Ok(())
    }
    pub async fn worker(weak: Weak<AppState>) {
        while let Some(state) = weak.upgrade() {
            if let Err(err) = Self::reconcile(&state).await {
                tracing::warn!("Message search refresh failed: {}", err.message);
            }
            tokio::select! {_=state.message_index.wake.notified()=>{},_=tokio::time::sleep(Duration::from_secs(60))=>{}}
        }
    }
}
fn index_error(err: rusqlite::Error) -> AppCommandError {
    AppCommandError::io_error(err.to_string())
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/message-index.contract.rs"]
mod tests;
