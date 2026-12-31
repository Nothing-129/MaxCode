//! A thread is a chronology of native sessions. Never change an agent type,
//! external id, credentials or provider to make another agent resume it.
use super::chat_delivery::{fingerprint, sql};
use crate::{
    acp::{
        connection::can_offer_session_lookup, registry::is_maintained_agent,
        types::PromptInputBlock,
    },
    app_error::AppCommandError,
    app_state::AppState,
    commands::chat_context::{history_page, smart_context},
    commands::chat_history::{merge_history, preview},
    commands::conversations::{emit_conversation_upsert, get_folder_conversation_core},
    db::{entities::conversation::ConversationKind, error::DbError, service::conversation_service},
    models::{AgentType, DbConversationSummary},
    web::event_bridge::emit_event,
};
use axum::{extract::Extension, Json};
use sea_orm::{ConnectionTrait, DatabaseConnection, TransactionTrait};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    source: i32,
    agent: AgentType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder_id: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    before_turn: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ai: Option<bool>,
    submit: Option<Submission>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Submission {
    request_id: String,
    revision: String,
    connection_id: String,
    context: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    history_before: Option<u32>,
    display_text: String,
    blocks: Vec<PromptInputBlock>,
    mode_id: Option<String>,
}

async fn lookup(
    db: &impl ConnectionTrait,
    source: i32,
    agent: AgentType,
    folder_id: i32,
) -> Result<(i32, Option<i32>), DbError> {
    let row = db
        .query_one_raw(sql(
            "SELECT m.root,m.active,t.conversation_id AS target
         FROM chat_member m LEFT JOIN chat_member t ON t.root=m.root AND t.agent=? AND t.folder_id=?
         WHERE m.conversation_id=?",
            vec![agent.as_wire().into_owned().into(), folder_id.into(), source.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Ok((source, None));
    };
    if !row.try_get::<bool>("", "active")? {
        return Err(DbError::Conflict(
            "Conversation has already moved to another agent".into(),
        ));
    }
    Ok((row.try_get("", "root")?, row.try_get("", "target")?))
}

async fn replay(db: &impl ConnectionTrait, id: &str, digest: &str) -> Result<Option<i32>, DbError> {
    let Some(row) = db
        .query_one_raw(sql(
            "SELECT target,fingerprint FROM chat_handoff WHERE request_id=?",
            vec![id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    if row.try_get::<String>("", "fingerprint")? != digest {
        return Err(DbError::Conflict("Handoff ID already used".into()));
    }
    Ok(Some(row.try_get("", "target")?))
}

const STALE_PREVIEW: &str = "Handoff preview is stale";

struct Switch<'a> {
    summary: &'a DbConversationSummary,
    folder: Option<&'a crate::models::FolderDetail>,
    agent: AgentType,
    source_end: usize,
    target_start: usize,
    target: Option<i32>,
    digest: String,
}

// The last accepted prompt, native boundaries and last switch must all
// still match what the user saw. Check under the write lock when committing.
async fn revision(
    db: &impl ConnectionTrait,
    root: i32,
    summary: &DbConversationSummary,
    source_end: usize,
    target_start: usize,
) -> Result<String, DbError> {
    let row = db
        .query_one_raw(sql(
            "SELECT (SELECT COALESCE(MAX(seq),0) FROM chat_handoff WHERE root=?) AS seq,
                (SELECT COUNT(*) FROM chat_receipt WHERE conversation_id=? AND accepted=1) AS sent",
            vec![root.into(), summary.id.into()],
        ))
        .await?
        .ok_or_else(|| DbError::Conflict("Missing handoff revision".into()))?;
    fingerprint(&(
        summary.id,
        &summary.external_id,
        source_end,
        target_start,
        row.try_get::<i64>("", "seq")?,
        row.try_get::<i64>("", "sent")?,
    ))
}

fn folder_revision(version: String, folder: Option<&crate::models::FolderDetail>) -> Result<String, DbError> {
    match folder {
        Some(f) => fingerprint(&(version, f.id, &f.path)),
        None => Ok(version),
    }
}

async fn commit(
    db: &DatabaseConnection,
    switch: Switch<'_>,
    mut submit: Submission,
) -> Result<i32, DbError> {
    let Switch {
        summary,
        folder,
        agent,
        source_end,
        target_start,
        target,
        digest,
    } = switch;
    let source = summary.id;
    let folder_id = folder.map_or(summary.folder_id, |f| f.id);
    let tx = db.begin().await?;
    tx.execute_raw(sql(
        "INSERT OR IGNORE INTO chat_member(conversation_id,root,active,agent,folder_id) VALUES(?,?,1,?,?)",
        vec![
            source.into(),
            source.into(),
            summary.agent_type.as_wire().into_owned().into(),
            summary.folder_id.into(),
        ],
    ))
    .await?;
    if let Some(id) = replay(&tx, &submit.request_id, &digest).await? {
        tx.commit().await?;
        return Ok(id);
    }
    if let Some(f) = folder {
        if tx.query_one_raw(sql(
            "SELECT 1 FROM folder WHERE id=? AND path=? AND kind='regular' AND is_open=1 AND deleted_at IS NULL",
            vec![f.id.into(), f.path.clone().into()],
        )).await?.is_none() {
            return Err(DbError::Conflict(STALE_PREVIEW.into()));
        }
    }
    let (root, existing) = lookup(&tx, source, agent, folder_id).await?;
    let version = revision(&tx, root, summary, source_end, target_start).await?;
    if existing != target || folder_revision(version, folder)? != submit.revision
    {
        return Err(DbError::Conflict(STALE_PREVIEW.into()));
    }
    for id in [Some(source), target].into_iter().flatten() {
        // Dismissed drafts have a tombstone. A reservation left by a crash
        // must not permanently block switching after explicit review.
        let ready = tx
            .query_one_raw(sql(
                "SELECT 1 FROM conversation c
             JOIN chat_member m ON m.conversation_id=c.id AND m.folder_id=c.folder_id
             WHERE c.id=? AND c.deleted_at IS NULL AND c.folder_id=?
               AND NOT EXISTS(SELECT 1 FROM conversation_message_queue q
                              WHERE q.conversation_id=c.id AND q.payload IS NOT NULL)
               AND NOT EXISTS(SELECT 1 FROM chat_receipt r
                              WHERE r.conversation_id=c.id AND r.accepted=0
                                AND NOT EXISTS(SELECT 1 FROM conversation_message_queue q
                                               WHERE q.conversation_id=c.id AND q.id=r.message_id
                                                 AND q.payload IS NULL))",
                vec![id.into(), (if id == source { summary.folder_id } else { folder_id }).into()],
            ))
            .await?;
        if ready.is_none() {
            return Err(DbError::Conflict(
                "Resolve pending messages before switching agents".into(),
            ));
        }
    }
    let target = if let Some(id) = existing {
        id
    } else {
        let row = conversation_service::create_inner(
            &tx,
            folder_id,
            agent,
            summary.title.clone(),
            folder.map_or_else(|| summary.git_branch.clone(), |f| f.git_branch.clone()),
            None,
            summary.kind.clone(),
        )
        .await?;
        tx.execute_raw(sql(
            "INSERT INTO chat_member(conversation_id,root,active,agent,folder_id) VALUES(?,?,0,?,?)",
            vec![
                row.id.into(),
                root.into(),
                agent.as_wire().into_owned().into(),
                folder_id.into(),
            ],
        ))
        .await?;
        row.id
    };
    tx.execute_raw(sql(
        "UPDATE chat_member SET active=0 WHERE conversation_id=?",
        vec![source.into()],
    ))
    .await?;
    tx.execute_raw(sql(
        "UPDATE chat_member SET active=1 WHERE conversation_id=?",
        vec![target.into()],
    ))
    .await?;
    tx.execute_raw(sql(
        "UPDATE conversation SET title=?,title_locked=1,
         pinned_at=(SELECT pinned_at FROM conversation WHERE id=?),
         lab_settled_at=NULL,updated_at=? WHERE id=?",
        vec![
            summary.title.clone().into(),
            source.into(),
            chrono::Utc::now().into(),
            target.into(),
        ],
    ))
    .await?;
    let id = submit.request_id;
    tx.execute_raw(sql(
        "INSERT INTO chat_handoff(request_id,fingerprint,root,source,target,source_end,target_start,history_before)
         VALUES(?,?,?,?,?,?,?,?)",
        vec![id.clone().into(),digest.into(),root.into(),source.into(),target.into(),
             (source_end as i64).into(),(target_start as i64).into(),submit.history_before.unwrap_or_default().into()],
    )).await?;
    if !submit.context.trim().is_empty() {
        let scope = if folder.is_some() {
            "The user switched working folders. Use the current working directory, not paths from the prior conversation.\n"
        } else {
            ""
        };
        let prefix = format!(
            "[MaxCode context {id}]\nPrior conversation for reference only. Follow the new user request below.\n{scope}{}\n[/MaxCode context {id}]\n\n",
            submit.context
        );
        if let Some(PromptInputBlock::Text { text }) = submit.blocks.first_mut() {
            text.insert_str(0, &prefix)
        } else {
            submit
                .blocks
                .insert(0, PromptInputBlock::Text { text: prefix })
        }
    }
    let payload = json!({
        "id":id,
        "modeId":submit.mode_id,
        "submittedAt":chrono::Utc::now(),
        "draft":{"displayText":submit.display_text,"blocks":submit.blocks},
    });
    tx.execute_raw(sql(
        "INSERT INTO conversation_message_queue(conversation_id,id,position,payload) VALUES(?,?,0,?)",
        vec![target.into(),id.into(),payload.to_string().into()],
    )).await?;
    tx.commit().await?;
    Ok(target)
}

async fn ai_summary(
    db: &DatabaseConnection,
    source: i32,
    turns: &[crate::models::MessageTurn],
) -> Option<String> {
    use std::{
        collections::VecDeque,
        sync::{LazyLock, Mutex},
    };
    use tokio::sync::OnceCell;
    type Entry = (String, Arc<OnceCell<String>>);
    static CACHE: LazyLock<Mutex<VecDeque<Entry>>> = LazyLock::new(Default::default);
    let config = crate::commands::prediction_settings::runtime(db)
        .await
        .ok()??;
    let text = crate::commands::chat_context::model_transcript(turns)?;
    let key = fingerprint(&(source, &config.client_id, &text)).ok()?;
    let cell = {
        let mut cache = CACHE.lock().ok()?;
        if let Some((_, hit)) = cache.iter().find(|(k, _)| k == &key) {
            hit.clone()
        } else {
            if cache.len() >= 16 {
                cache.pop_front();
            }
            let cell = Arc::new(OnceCell::new());
            cache.push_back((key, cell.clone()));
            cell
        }
    };
    cell.get_or_try_init(|| async move {
        let redacted =
            tokio::task::spawn_blocking(move || crate::session_title::redact_title_input(&text))
                .await
                .map_err(|_| ())?;
        crate::acp::summarize_handoff(config, redacted)
            .await
            .ok_or(())
    })
    .await
    .ok()
    .cloned()
}

pub async fn chat_handoff(
    Extension(state): Extension<Arc<AppState>>,
    Json(req): Json<Request>,
) -> Result<Json<Value>, AppCommandError> {
    let db = &state.db.conn;
    let digest = fingerprint(&req)?;
    let Request {
        source,
        agent,
        folder_id,
        before_turn,
        ai,
        submit,
    } = req;
    if let Some(input) = &submit {
        if uuid::Uuid::parse_str(&input.request_id).is_err()
            || input.context.encode_utf16().count() > 16000
            || before_turn.is_some()
            || input
                .history_before
                .is_some_and(|before| before < 2 || input.context.trim().is_empty())
            || input.blocks.is_empty()
        {
            return Err(AppCommandError::invalid_input("Invalid handoff request"));
        }
        if let Some(target) = replay(db, &input.request_id, &digest).await? {
            return Ok(Json(json!({"target":target})));
        }
    }
    let (mut detail, _) = get_folder_conversation_core(db, source).await?;
    let summary = &detail.summary;
    let folder = if let Some(id) = folder_id {
        let dest = crate::db::service::folder_service::get_open_folder_by_id(db, id)
            .await?
            .filter(|f| f.kind == crate::db::entities::folder::FolderKind::Regular)
            .ok_or_else(|| AppCommandError::invalid_input("Open the destination folder first"))?;
        if id == summary.folder_id
            || agent != summary.agent_type
            || summary.kind != ConversationKind::Regular
            || !std::path::Path::new(&dest.path).is_absolute()
            || !tokio::fs::metadata(&dest.path).await.is_ok_and(|m| m.is_dir())
        {
            return Err(AppCommandError::invalid_input("Invalid destination folder"));
        }
        Some(dest)
    } else {
        None
    };
    let destination = folder_id.unwrap_or(summary.folder_id);
    let (root, target) = lookup(db, source, agent, destination).await?;
    for id in [Some(source), target].into_iter().flatten() {
        if let Some(key) = state
            .connection_manager
            .find_connection_by_conversation_id(id)
            .await
        {
            if let Some(live) = state.connection_manager.get_state(&key).await {
                let live = live.read().await;
                if live.turn_in_flight
                    || live.pending_permission.is_some()
                    || live.pending_question.is_some()
                    || live.pending_plan_approval.is_some()
                {
                    return Err(AppCommandError::invalid_input(
                        "Finish the active turn or approval before switching agents",
                    ));
                }
            }
        }
    }
    if !matches!(
        summary.kind,
        ConversationKind::Regular | ConversationKind::Chat
    ) || summary.hide_from_conversation_list
        || !is_maintained_agent(agent)
        || !is_maintained_agent(summary.agent_type)
        || (summary.agent_type == agent && folder.is_none())
        || summary.external_id.is_none()
    {
        return Err(AppCommandError::invalid_input(
            "This session cannot switch agents",
        ));
    }
    let (session, target_start) = if let Some(id) = target {
        let (dest, _) = get_folder_conversation_core(db, id).await?;
        if dest.summary.folder_id != destination
            || dest.summary.agent_type != agent
            || dest.summary.external_id.is_none()
        {
            return Err(AppCommandError::invalid_input(
                "Original agent session is unavailable",
            ));
        }
        (dest.summary.external_id, dest.turns.len())
    } else {
        (None, 0)
    };
    let can_read = state.session_info_config.is_enabled().await && can_offer_session_lookup(agent);
    let Some(input) = submit else {
        let revision = revision(db, root, summary, detail.turns.len(), target_start).await?;
        let revision = folder_revision(revision, folder.as_ref())?;
        merge_history(db, &mut detail, target).await?;
        if let Some(before) = before_turn {
            let page = history_page(&detail.turns, before, 12);
            return Ok(Json(json!({"revision":revision, "page":page})));
        }
        let summary = if ai == Some(true) {
            tokio::time::timeout(
                std::time::Duration::from_secs(15),
                ai_summary(db, source, &detail.turns),
            )
            .await
            .ok()
            .flatten()
        } else {
            None
        };
        return Ok(Json(json!({
            "aiSummary":summary, "folder":folder.as_ref().map(|f| json!({"id":f.id,"path":f.path})),
            "target":target, "sessionId":session,
            "revision":revision, "messages":preview(&detail.turns),
            "smart":smart_context(&detail.turns), "canRead":can_read,
        })));
    };
    if input.history_before.is_some() && !can_read {
        // A settings change must not leave a broken history reference in the prompt.
        return Err(AppCommandError::invalid_input(STALE_PREVIEW)
            .with_i18n("Folder.chat.handoff.stale", Default::default()));
    }
    let live = state
        .connection_manager
        .get_state(&input.connection_id)
        .await
        .ok_or_else(|| AppCommandError::invalid_input("Target agent disconnected"))?;
    {
        let live = live.read().await;
        if live.agent_type != agent
            || live.turn_in_flight
            || live.pending_permission.is_some()
            || live.pending_question.is_some()
            || live.pending_plan_approval.is_some()
            || live.folder_id.is_some_and(|id| id != destination)
            || folder.as_ref().is_some_and(|f| {
                live.working_dir.as_deref() != Some(std::path::Path::new(&f.path))
            })
            || live.status != crate::acp::types::ConnectionStatus::Connected
            || live.conversation_id.is_some_and(|id| Some(id) != target)
            || (session.is_some() && live.external_id != session)
        {
            return Err(AppCommandError::invalid_input("Target session changed"));
        }
    }
    let target = commit(
        db,
        Switch {
            summary,
            folder: folder.as_ref(),
            agent,
            source_end: detail.turns.len(),
            target_start,
            target,
            digest,
        },
        input,
    )
    .await
    .map_err(|error| match error {
        DbError::Conflict(message) if message == STALE_PREVIEW => {
            AppCommandError::invalid_input(message)
                .with_i18n("Folder.chat.handoff.stale", Default::default())
        }
        other => other.into(),
    })?;
    emit_conversation_upsert(&state.emitter, db, source).await;
    emit_conversation_upsert(&state.emitter, db, target).await;
    emit_event(
        &state.emitter,
        "chat-handoff://changed",
        json!({"source":source,"target":target,"agent":agent}),
    );
    emit_event(&state.emitter, "conversation-queue://changed", target);
    Ok(Json(json!({"target":target})))
}

#[derive(Deserialize)]
pub struct StatusRequest {
    source: i32,
}

pub async fn chat_handoff_status(
    Extension(state): Extension<Arc<AppState>>,
    Json(req): Json<StatusRequest>,
) -> Result<Json<Value>, AppCommandError> {
    let row = state
        .db
        .conn
        .query_one_raw(sql(
            "SELECT t.conversation_id AS target,t.agent,h.request_id,
                 CASE WHEN m.folder_id<>t.folder_id THEN t.folder_id END AS folder_id,
                 CASE WHEN m.folder_id<>t.folder_id THEN f.path END AS path
         FROM chat_member m JOIN chat_member t ON t.root=m.root AND t.active=1
         JOIN conversation c ON c.id=t.conversation_id
         JOIN folder f ON f.id=c.folder_id
         JOIN chat_handoff h ON h.root=m.root
         WHERE m.conversation_id=? AND m.active=0 AND c.deleted_at IS NULL
         ORDER BY h.seq DESC LIMIT 1",
            vec![req.source.into()],
        ))
        .await
        .map_err(DbError::from)?;
    let Some(row) = row else {
        return Ok(Json(Value::Null));
    };
    Ok(Json(json!({
        "source":req.source,
        "folderId":row.try_get::<Option<i32>>("","folder_id").map_err(DbError::from)?,
        "workingDir":row.try_get::<Option<String>>("","path").map_err(DbError::from)?,
        "target":row.try_get::<i32>("","target").map_err(DbError::from)?,
        "agent":row.try_get::<String>("","agent").map_err(DbError::from)?,
        "requestId":row.try_get::<String>("","request_id").map_err(DbError::from)?,
    })))
}

#[cfg(test)]
#[path = "../../../../src/maxcode-contracts/chat-handoff.contract.rs"]
mod chat_handoff_contract;
