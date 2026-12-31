//! Translate native requests into MaxCode's existing permission queue. Only
//! an explicit answer for the currently displayed card can grant one call.
use super::*;
use serde_json::{json, Value};

pub(super) struct Gate {
    pub token: String,
    pub dir: tempfile::TempDir,
}
impl Gate {
    pub fn install() -> Result<Self, AcpError> {
        let dir = tempfile::Builder::new()
            .prefix("maxcode-pi-")
            .tempdir()
            .map_err(|e| AcpError::SpawnFailed(e.to_string()))?;
        let token = uuid::Uuid::new_v4().to_string();
        let path = dir.path().join("companion.json");
        let source = format!(
            "{}\n{}",
            include_str!("pi_companion.js"),
            include_str!("pi_approval.js")
        )
        .replace("__MAXCODE_GATE__", &token)
        .replace("\"__MAXCODE_COMPANION_PATH__\"", &json!(path).to_string());
        std::fs::write(dir.path().join("approve.js"), source)
            .map_err(|e| AcpError::SpawnFailed(e.to_string()))?;
        Ok(Self { token, dir })
    }
    pub fn recognizes(&self, frame: &Value) -> bool {
        frame["type"] == "extension_ui_request"
            && frame["method"] == "notify"
            && frame["message"] == self.token
    }
}

pub(super) struct Approval {
    tx: mpsc::UnboundedSender<Value>,
    accept: Value,
    reject: Value,
}
impl PermissionResponder for Approval {
    fn respond_selected(self, option: String) {
        let _ = self.tx.send(if option == "allow_once" {
            self.accept
        } else {
            self.reject
        });
    }
    fn respond_cancelled(self) {
        // Pi's abort does not resolve an extension UI confirmation. Only a
        // negative response can release that waiter without running the tool.
        if self.reject["type"] == "extension_ui_response" {
            let _ = self.tx.send(self.reject);
        }
    }
    fn is_withdrawn(&self) -> bool {
        false
    }
}

fn kind(name: &str) -> &'static str {
    match name.to_ascii_lowercase().as_str() {
        "bash" | "shell" => "execute",
        "read" => "read",
        "write" | "edit" | "multiedit" => "edit",
        "find" | "grep" | "glob" | "ls" => "search",
        _ => "other",
    }
}

pub(super) fn approval(
    frame: &Value,
    gate: Option<&Gate>,
    tx: mpsc::UnboundedSender<Value>,
) -> Result<(Approval, QueuedPermission), AcpError> {
    let invalid = || AcpError::protocol("Invalid native tool permission request");
    let (name, args, tool_id, accept, reject) = if let Some(gate) = gate {
        if frame["method"] != "confirm" || frame["title"] != gate.token {
            return Err(invalid());
        }
        let id = frame["id"].as_str().ok_or_else(invalid)?;
        let data: Value = serde_json::from_str(frame["message"].as_str().ok_or_else(invalid)?)
            .map_err(|_| invalid())?;
        let reply = |yes: bool| json!({"type":"extension_ui_response","id":id,"confirmed":yes});
        (
            data["name"].clone(),
            data["input"].clone(),
            data["toolCallId"].clone(),
            reply(true),
            reply(false),
        )
    } else {
        let id = frame["request_id"].as_str().ok_or_else(invalid)?;
        let req = &frame["request"];
        if req["subtype"] != "can_use_tool" {
            return Err(invalid());
        }
        let reply = |response: Value| json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":response}});
        (
            req["tool_name"].clone(),
            req["input"].clone(),
            req["tool_use_id"].clone(),
            reply(json!({"behavior":"allow","updatedInput":req["input"]})),
            reply(json!({"behavior":"deny","message":"Not approved"})),
        )
    };
    let name = name.as_str().ok_or_else(invalid)?;
    if !args.is_object() {
        return Err(invalid());
    }
    let key = uuid::Uuid::new_v4().to_string();
    let description = serde_json::to_string_pretty(&args).map_err(|_| invalid())?;
    let card = QueuedPermission {
        request_id: key.clone(),
        tool_call: json!({"title":name,"kind":kind(name),"status":"pending","rawInput":args,"toolCallId":tool_id.as_str().unwrap_or(&key),"_meta":{"permission":{"version":1,"title":name,"description":description}}}),
        options: [("allow_once", "Allow once"), ("reject_once", "Decline")]
            .into_iter()
            .map(|(id, name)| PermissionOptionInfo {
                option_id: id.into(),
                name: name.into(),
                kind: id.into(),
                meta: None,
            })
            .collect(),
    };
    Ok((Approval { tx, accept, reject }, card))
}

fn start(id: &str, name: &str, input: &Value) -> AcpEvent {
    AcpEvent::ToolCall {
        tool_call_id: id.to_owned(),
        title: name.to_owned(),
        kind: kind(name).into(),
        status: "in_progress".into(),
        content: None,
        raw_input: Some(input.to_string()),
        raw_output: None,
        locations: None,
        meta: None,
        images: None,
    }
}
fn finish(id: &str, result: &Value, error: bool) -> AcpEvent {
    let content = result.as_str().map(String::from).or_else(|| {
        result.as_array().map(|blocks| {
            blocks
                .iter()
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        })
    });
    AcpEvent::ToolCallUpdate {
        tool_call_id: id.to_owned(),
        title: None,
        status: Some(if error { "failed" } else { "completed" }.into()),
        content,
        raw_input: None,
        raw_output: Some(result.to_string()),
        raw_output_append: None,
        locations: None,
        meta: None,
        images: None,
    }
}

pub(super) fn events(pi: bool, frame: &Value) -> Vec<AcpEvent> {
    let mut output = Vec::new();
    if pi {
        match frame["type"].as_str() {
            Some("tool_execution_start") => {
                if let (Some(id), Some(name)) =
                    (frame["toolCallId"].as_str(), frame["toolName"].as_str())
                {
                    output.push(start(id, name, &frame["args"]));
                }
            }
            Some("tool_execution_end") => {
                if let Some(id) = frame["toolCallId"].as_str() {
                    output.push(finish(
                        id,
                        &frame["result"]["content"],
                        frame["isError"] == true,
                    ));
                }
            }
            Some("message_update")
                if frame["assistantMessageEvent"]["type"] == "thinking_delta" =>
            {
                if let Some(text) = frame["assistantMessageEvent"]["delta"].as_str() {
                    output.push(AcpEvent::Thinking {
                        text: text.into(),
                        parent_tool_use_id: None,
                    });
                }
            }
            _ => {}
        }
    } else if matches!(frame["type"].as_str(), Some("user" | "assistant")) {
        for part in frame["message"]["content"].as_array().into_iter().flatten() {
            match part["type"].as_str() {
                Some("tool_use") => {
                    if let (Some(id), Some(name)) = (part["id"].as_str(), part["name"].as_str()) {
                        output.push(start(id, name, &part["input"]));
                    }
                }
                Some("tool_result") => {
                    if let Some(id) = part["tool_use_id"].as_str() {
                        output.push(finish(id, &part["content"], part["is_error"] == true));
                    }
                }
                Some("thinking") => {
                    if let Some(text) = part["thinking"].as_str() {
                        output.push(AcpEvent::Thinking {
                            text: text.into(),
                            parent_tool_use_id: frame["parent_tool_use_id"]
                                .as_str()
                                .map(String::from),
                        });
                    }
                }
                _ => {}
            }
        }
    }
    output
}
