//! A command may outlive its turn. Only the native terminal list can confirm
//! that the process is still alive. Keep the UI item id and process id distinct.
use super::*;

#[derive(Default)]
pub(super) struct Terminals {
    pub commands: HashSet<String>,
    live: HashMap<String, String>,
}

impl Terminals {
    pub fn running(&self) -> bool {
        !self.live.is_empty()
    }
}

impl Driver {
    async fn terminal_event(&self, item: &str, name: Option<&str>, state: &str) {
        self.session
            .emit(AcpEvent::AsyncTask {
                delta: AsyncTaskDelta {
                    task_id: item.into(),
                    spawned: name.is_some(),
                    name: name.map(String::from),
                    task_type: Some("shell".into()),
                    description: None,
                    show_in_transcript: Some(false),
                    can_stop: Some(state == "running"),
                    state: Some(state.into()),
                    summary: None,
                    last_tool_name: None,
                    usage: None,
                    output_file_path: None,
                    tool_call_id: Some(item.into()),
                    phase: None,
                    current_agent: None,
                },
            })
            .await;
    }

    pub(super) async fn terminal_finished(&mut self, item: &str, state: &str) {
        self.events.terminals.commands.remove(item);
        if self.events.terminals.live.remove(item).is_some() {
            self.terminal_event(item, None, state).await;
        }
    }

    /// A successful terminate or a process disappearing from the list may
    /// be the only terminal signal. Close the originating tool card as well.
    async fn close_terminal(&mut self, item: &str, state: &str) {
        self.session
            .emit(AcpEvent::ToolCallUpdate {
                tool_call_id: item.into(),
                status: Some("completed".into()),
                title: None,
                content: None,
                raw_input: None,
                raw_output: None,
                raw_output_append: None,
                locations: None,
                meta: None,
                images: None,
            })
            .await;
        self.terminal_finished(item, state).await;
    }

    pub(super) async fn stop_terminal(&mut self, item: &str) -> Result<bool, AcpError> {
        let Some(process) = self.events.terminals.live.get(item) else {
            return Ok(false);
        };
        let reply = self
            .rpc
            .call(
                "thread/backgroundTerminals/terminate",
                json!({
                    "threadId":self.sid,"processId":process
                }),
            )
            .await?;
        if reply["terminated"] == true {
            self.close_terminal(item, "stopped").await;
            return Ok(true);
        }
        self.refresh_terminals().await?;
        Ok(!self.events.terminals.live.contains_key(item))
    }

    pub(super) async fn refresh_terminals(&mut self) -> Result<(), AcpError> {
        if self.events.terminals.commands.is_empty() {
            return Ok(());
        }
        let mut alive = HashMap::new();
        let mut seen = HashSet::new();
        let mut params = json!({"threadId":self.sid,"limit":100});
        loop {
            let result = self
                .rpc
                .call("thread/backgroundTerminals/list", params.clone())
                .await;
            let page = match result {
                Ok(page) => page,
                Err(e) if self.rpc.broken => return Err(e),
                // A CLI without background terminals can still finish a turn.
                Err(_) => return Ok(()),
            };
            let Some(terminals) = page["data"].as_array() else {
                return Ok(());
            };
            for term in terminals {
                let (Some(item), Some(process), Some(command)) = (
                    term["itemId"].as_str(),
                    term["processId"].as_str(),
                    term["command"].as_str(),
                ) else {
                    continue;
                };
                alive.insert(item.to_owned(), (process.to_owned(), command.to_owned()));
            }
            let Some(cursor) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
                break;
            };
            if !seen.insert(cursor.to_owned()) || seen.len() > 50 {
                return Ok(());
            }
            params["cursor"] = json!(cursor);
        }
        // Only a complete native listing can renew a running terminal. Do not
        // publish duplicate task events or count polling as user activity.
        let mut confirmed = false;
        for item in self.events.terminals.commands.clone() {
            if let Some((process, command)) = alive.remove(&item) {
                if self
                    .events
                    .terminals
                    .live
                    .insert(item.clone(), process)
                    .is_none()
                {
                    self.terminal_event(&item, Some(&command), "running").await;
                } else {
                    confirmed = true;
                }
            } else if self.active.is_none() || self.events.terminals.live.contains_key(&item) {
                self.close_terminal(&item, "completed").await;
            }
        }
        if confirmed {
            self.session.state.write().await.async_task_activity_at = Some(chrono::Utc::now());
        }
        Ok(())
    }
}
