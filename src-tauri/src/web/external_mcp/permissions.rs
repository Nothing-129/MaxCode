use super::{AppState, DENIED};
use crate::acp::{
    conversation_model_config::is_permission_config_id,
    plan_approval::{PlanApprovalAnswer, PlanApprovalDecision},
    types::{ConnectionStatus, SessionConfigKindInfo},
    SessionState,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Serialize)]
struct Control<'a> {
    config_id: &'a str,
    current: &'a str,
    options: Vec<Choice<'a>>,
    #[serde(skip)]
    legacy: bool,
}

#[derive(Serialize)]
struct Choice<'a> {
    value: &'a str,
    name: &'a str,
    description: Option<&'a str>,
}

fn controls(s: &SessionState) -> Vec<Control<'_>> {
    let mut result = Vec::new();
    for config in s
        .config_options
        .iter()
        .flatten()
        // Grok also labels reasoning_effort as category "mode".
        .filter(|c| {
            is_permission_config_id(&c.id)
                || matches!(
                    c.category.as_deref(),
                    Some("permission" | "permissions" | "approval" | "sandbox")
                )
        })
    {
        let (current, options) = match &config.kind {
            SessionConfigKindInfo::Select(select) => (
                select.current_value.as_str(),
                select
                    .options
                    .iter()
                    .chain(select.groups.iter().flat_map(|g| &g.options))
                    .map(|v| Choice {
                        value: &v.value,
                        name: &v.name,
                        description: v.description.as_deref(),
                    })
                    .collect(),
            ),
            SessionConfigKindInfo::Boolean(flag) => (
                if flag.current_value { "true" } else { "false" },
                ["true", "false"]
                    .into_iter()
                    .map(|value| Choice {
                        value,
                        name: value,
                        description: None,
                    })
                    .collect(),
            ),
        };
        result.push(Control {
            config_id: &config.id,
            current,
            options,
            legacy: false,
        });
    }
    if let Some(modes) = &s.modes {
        if !result.iter().any(|c| c.config_id == "mode") {
            result.push(Control {
                config_id: "mode",
                current: s.current_mode.as_deref().unwrap_or(&modes.current_mode_id),
                options: modes
                    .available_modes
                    .iter()
                    .map(|m| Choice {
                        value: &m.id,
                        name: &m.name,
                        description: m.description.as_deref(),
                    })
                    .collect(),
                legacy: true,
            });
        }
    }
    result
}

pub(super) fn describe(s: &SessionState) -> Value {
    let pending = s.pending_permission.as_ref().map(|p|json!({
        "kind":"permission","approval_id":p.request_id,"tool_call":p.tool_call,"options":p.options
    })).or_else(||s.pending_plan_approval.as_ref().map(|p|json!({
        "kind":"plan","approval_id":p.approval_id,"plan":p.plan_markdown,
        "options":[{"option_id":"approve"},{"option_id":"abandon"}]
    })));
    json!({"chat_id":s.conversation_id,"controls":controls(s),"pending_approval":pending})
}

fn matches_mode(value: &str, requested: &str) -> bool {
    value == requested
        || (requested == "full_access"
            && matches!(
                value,
                "agent-full-access"
                    | "danger-full-access"
                    | "full-access"
                    | "agent_full_access"
                    | "danger_full_access"
                    | "bypassPermissions"
            ))
}

pub(super) async fn set(
    state: &AppState,
    conn: &str,
    chat: Option<i32>,
    mode: &str,
    config: Option<&str>,
) -> Result<(), &'static str> {
    let manager = &state.connection_manager;
    let session = manager.get_state(conn).await.ok_or("Session changed")?;
    if chat.is_none() {
        // The connection handshake may precede the final selector snapshot.
        tokio::time::timeout(Duration::from_secs(10), async {
            while !session.read().await.selectors_ready {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .map_err(|_| "Agent permissions unavailable. No message sent.")?;
    }
    let (id, value, legacy) = {
        let s = session.read().await;
        if s.conversation_id != chat {
            return Err(DENIED);
        }
        if !matches!(s.status, ConnectionStatus::Connected)
            || s.turn_in_flight
            || s.pending_permission.is_some()
            || s.pending_plan_approval.is_some()
            || s.pending_question.is_some()
        {
            return Err("Permission changes require an idle session");
        }
        let choices = controls(&s);
        let mut found = choices
            .iter()
            .filter(|c| config.is_none_or(|id| id == c.config_id))
            .flat_map(|c| {
                c.options
                    .iter()
                    .filter(move |v| matches_mode(v.value, mode))
                    .map(move |v| (c, v.value))
            });
        let (control, value) = found
            .next()
            .ok_or("Unsupported permission mode or config_id")?;
        if found.next().is_some() {
            return Err("Ambiguous permission mode. Specify config_id and exact value");
        }
        if value == control.current {
            return Ok(());
        }
        (
            control.config_id.to_owned(),
            value.to_owned(),
            control.legacy,
        )
    };
    // ACP setters acknowledge queueing only. Never send a first prompt until
    // the live adapter reports the requested permission.
    let change = async {
        if legacy {
            manager.set_mode(conn, value.clone()).await
        } else {
            manager
                .set_config_option(conn, id.clone(), value.clone())
                .await
        }
        .map_err(|_| "Cannot request permission change")?;
        loop {
            {
                let s = session.read().await;
                if s.conversation_id != chat || !matches!(s.status, ConnectionStatus::Connected) {
                    return Err("Session changed");
                }
                if controls(&s)
                    .iter()
                    .any(|c| c.config_id == id && c.legacy == legacy && c.current == value)
                {
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), change)
        .await
        .map_err(|_| "Permission change unconfirmed. Check live permissions before retrying.")?
}

pub(super) enum Approval {
    Permission(String, String),
    Plan(String, PlanApprovalDecision),
}

pub(super) fn approval(s: &SessionState, id: &str, option: &str) -> Result<Approval, &'static str> {
    if let Some(p) = &s.pending_permission {
        if p.request_id == id && p.options.iter().any(|v| v.option_id == option) {
            return Ok(Approval::Permission(id.into(), option.into()));
        }
    } else if s
        .pending_plan_approval
        .as_ref()
        .is_some_and(|p| p.approval_id == id)
    {
        let decision = match option {
            "approve" => PlanApprovalDecision::Approve,
            "abandon" => PlanApprovalDecision::Abandon,
            _ => return Err("Unknown plan option"),
        };
        return Ok(Approval::Plan(id.into(), decision));
    }
    Err("Approval expired or invalid option. Check get_permission.")
}

impl Approval {
    pub(super) async fn submit(self, state: &AppState, conn: &str) -> Result<(), &'static str> {
        let manager = &state.connection_manager;
        match self {
            Self::Permission(id, option) => manager.respond_permission(conn, &id, &option).await,
            Self::Plan(id, decision) => {
                manager
                    .answer_plan_approval(
                        conn,
                        &id,
                        PlanApprovalAnswer {
                            decision,
                            feedback: None,
                        },
                    )
                    .await
            }
        }
        .map_err(|_| "Cannot submit approval")
    }
}
