//! Generate a draft only. Sampling is tied to a completed turn and never
//! starts a turn, writes to the conversation, or executes a tool.
use super::*;
use tokio::time::Instant;

const PROMPT: &str = "Predict the short message the user is most likely to type next in this conversation. \
    Write from the user's perspective in their language and style. Continue the last exchange naturally. \
    Do not answer, perform work, call tools, invent a new task, or grant permission. \
    Return only one line of editable user text without labels or quotes. \
    If there is no clear follow-up, return exactly NONE.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Disabled,
    Native,
    Sample,
}

struct Pending {
    request_id: String,
    turn_id: String,
    deadline: Instant,
}

pub(super) struct Suggestions {
    mode: Mode,
    pending: Option<Pending>,
}

impl Suggestions {
    pub fn new(enabled: bool) -> Self {
        Self {
            mode: if enabled {
                Mode::Native
            } else {
                Mode::Disabled
            },
            pending: None,
        }
    }

    pub fn pending(&self) -> bool {
        self.pending.is_some()
    }

    pub fn expired(&self) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|p| p.deadline <= Instant::now())
    }
}

impl Driver {
    pub(super) async fn request_suggestion(&mut self, turn_id: &str) -> Result<(), AcpError> {
        if self.open_goal.is_some() || self.active.is_some() || self.suggestions.pending() {
            return Ok(());
        }
        let (method, params) = match self.suggestions.mode {
            Mode::Disabled => return Ok(()),
            Mode::Native => (
                "thread/prediction/request",
                json!({"threadId":self.sid, "sourceTurnId":turn_id}),
            ),
            Mode::Sample => (
                "thread/sample",
                json!({
                    "threadId":self.sid, "expectedTurnId":turn_id, "prompt":PROMPT,
                    "disableMcp":true, "interruptOnCancel":true, "effort":"low"
                }),
            ),
        };
        if self.session.state.read().await.turn_in_flight {
            return Ok(());
        }
        let request_id = self.rpc.background(method, params).await?;
        self.suggestions.pending = Some(Pending {
            request_id,
            turn_id: turn_id.into(),
            deadline: Instant::now() + Duration::from_secs(20),
        });
        Ok(())
    }

    pub(super) async fn cancel_suggestion(&mut self) -> Result<(), AcpError> {
        if let Some(pending) = self.suggestions.pending.take() {
            if self.suggestions.mode == Mode::Sample {
                self.rpc
                    .background(
                        "thread/sample/cancel",
                        json!({"requestId":pending.request_id}),
                    )
                    .await?;
            }
        }
        Ok(())
    }

    pub(super) async fn suggestion_response(&mut self, frame: &Value) -> Result<(), AcpError> {
        let Some(pending) = self.suggestions.pending.as_ref() else {
            return Ok(());
        };
        if frame["id"] != pending.request_id {
            // An older sample or the acknowledgement of its cancellation.
            return Ok(());
        }
        if self.suggestions.expired() {
            return self.cancel_suggestion().await;
        }
        if !frame["error"].is_null() {
            let turn_id = pending.turn_id.clone();
            self.suggestions.pending = None;
            // 0.177.1 advertises prediction/request but rejects it with -32601.
            // Remember that for this process. Never retry a model error.
            if frame["error"]["code"] == -32601 {
                if self.suggestions.mode == Mode::Native {
                    self.suggestions.mode = Mode::Sample;
                    return self.request_suggestion(&turn_id).await;
                }
                self.suggestions.mode = Mode::Disabled;
            }
            return Ok(());
        }
        // Native prediction acknowledges the request and notifies separately.
        if self.suggestions.mode == Mode::Sample {
            let result = &frame["result"];
            if result["sourceTurnId"] == pending.turn_id {
                self.offer_suggestion(&result["text"]).await;
            }
            self.suggestions.pending = None;
        }
        Ok(())
    }

    pub(super) async fn native_suggestion(&mut self, params: &Value) {
        if self.suggestions.mode == Mode::Native
            && params["threadId"] == self.sid
            && self
                .suggestions
                .pending
                .as_ref()
                .is_some_and(|p| params["sourceTurnId"] == p.turn_id)
        {
            if params["result"]["type"] == "completed" {
                self.offer_suggestion(&params["result"]["text"]).await;
            }
            self.suggestions.pending = None;
        }
    }

    async fn offer_suggestion(&self, text: &Value) {
        if self.active.is_some() || self.open_goal.is_some() || self.suggestions.expired() {
            return;
        }
        let text = text.as_str().unwrap_or_default().trim();
        if text.is_empty()
            || text.eq_ignore_ascii_case("NONE")
            || text.chars().any(char::is_control)
            || text.chars().count() > 256
        {
            return;
        }
        // A prompt can already be admitted by the manager before begin() runs.
        emit_with_state_gated(
            &self.session.state,
            &self.session.emitter,
            AcpEvent::PromptSuggestion {
                text: Some(text.into()),
            },
            |s| !s.turn_in_flight && s.external_id.as_deref() == Some(&self.sid),
        )
        .await;
    }
}
