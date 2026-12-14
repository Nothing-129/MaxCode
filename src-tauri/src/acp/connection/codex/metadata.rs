//! The open response already identifies the thread, provider and effective
//! settings. A slow catalog or goal lookup must not hold the first turn.
use super::*;
use tokio::time::{timeout_at, Instant};

#[derive(Default)]
pub(super) struct Metadata {
    pub lookup: catalog::Lookup,
    catalog: Option<String>,
    pub goal: Option<String>,
    models: Vec<Value>,
    cursors: HashSet<String>,
}

impl Metadata {
    pub fn matches(&self, frame: &Value) -> bool {
        frame["id"].as_str().is_some_and(|id| {
            self.catalog.as_deref() == Some(id) || self.goal.as_deref() == Some(id)
        })
    }
}

impl Driver {
    async fn request_models(&mut self, cursor: Option<&str>) -> Result<(), AcpError> {
        let mut params = json!({"modelProvider":self.provider, "limit":100});
        if let Some(cursor) = cursor {
            params["cursor"] = json!(cursor);
        }
        self.metadata.catalog = Some(self.rpc.background("model/list", params).await?);
        Ok(())
    }

    pub(super) async fn accept_shared_models(
        &mut self,
        models: Option<Arc<Vec<Value>>>,
        live: bool,
    ) -> Result<(), AcpError> {
        if let Some(models) = models {
            self.settings.install_models(models);
            if live {
                self.options().await;
            }
        } else {
            // The connection fetching the catalog closed or failed mid-page.
            self.request_models(None).await?;
        }
        Ok(())
    }

    pub(super) async fn load_metadata(
        &mut self,
        scope: Option<catalog::Key>,
    ) -> Result<(), AcpError> {
        let (cached, fetch) = self.metadata.lookup.start(scope, self.provider.as_deref());
        if fetch {
            self.request_models(None).await?;
        }
        if self.open.get("threadId").is_some() {
            self.metadata.goal = Some(
                self.rpc
                    .background("thread/goal/get", json!({"threadId":self.sid}))
                    .await?,
            );
        }
        if let Some(models) = cached {
            self.settings.install_models(models);
            // The goal belongs to this thread. Refresh it independently.
            return Ok(());
        }
        // Give fast local replies a single budget across both requests and
        // all pages, so the initial picker normally has its entire catalog.
        let deadline = Instant::now() + Duration::from_millis(750);
        if self.metadata.lookup.following() {
            if let Ok(models) = timeout_at(deadline, self.metadata.lookup.shared()).await {
                self.accept_shared_models(models, false).await?;
            }
        }
        while self.metadata.catalog.is_some() || self.metadata.goal.is_some() {
            let Ok(reply) = timeout_at(deadline, self.rpc.read_reply(None)).await else {
                tracing::info!(
                    connection_id = %self.session.id,
                    catalog_pending = self.metadata.catalog.is_some(),
                    goal_pending = self.metadata.goal.is_some(),
                    "Codex metadata continuing in background"
                );
                break;
            };
            self.metadata_reply(reply?, false).await?;
        }
        Ok(())
    }

    pub(super) async fn metadata_reply(
        &mut self,
        mut frame: Value,
        live: bool,
    ) -> Result<(), AcpError> {
        let Some(id) = frame["id"].as_str() else {
            return Ok(());
        };
        if self.metadata.goal.as_deref() == Some(id) {
            self.metadata.goal = None;
            // Never overwrite a later goal notification or create a duplicate card.
            if self.last_goal.is_none() && frame["result"].get("goal").is_some() {
                crate::acp::codex_goal::next_goal_marker(
                    &mut self.open_goal,
                    &frame["result"]["goal"],
                );
                self.session.state.write().await.goal_active = self.open_goal.is_some();
            }
        } else if self.metadata.catalog.as_deref() == Some(id) {
            self.metadata.catalog = None;
            let page = &mut frame["result"];
            let Some(data) = page["data"].as_array_mut() else {
                self.metadata.lookup.finish(None);
                self.metadata.models.clear();
                tracing::warn!("Codex model list unavailable");
                return Ok(());
            };
            self.metadata.models.append(data);
            if let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) {
                if self.metadata.cursors.insert(next.to_owned()) && self.metadata.cursors.len() < 50
                {
                    return self.request_models(Some(next)).await;
                }
                self.metadata.lookup.finish(None);
                self.metadata.models.clear();
                return Ok(());
            }
            self.metadata.cursors.clear();
            let models = Arc::new(std::mem::take(&mut self.metadata.models));
            if models.is_empty() {
                self.metadata.lookup.finish(None);
                return Ok(());
            }
            self.metadata.lookup.finish(Some(models.clone()));
            self.settings.install_models(models);
            if live {
                self.options().await;
            }
        }
        Ok(())
    }
}
