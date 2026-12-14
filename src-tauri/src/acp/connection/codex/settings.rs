//! Keep MaxCode's existing picker ids and persisted values. The native thread
//! is authoritative for settings not explicitly chosen by this conversation.
use super::*;
use serde_json::Value;

const MODES: [(&str, &str); 4] = [
    ("read-only", "Read-only"),
    ("workspace-write", "Workspace access"),
    ("agent", "Auto review"),
    ("agent-full-access", "Full access"),
];

fn mode_params(mode: &str, opening: bool) -> Value {
    let (sandbox, policy, reviewer) = match mode {
        "read-only" => ("read-only", "on-request", "user"),
        "workspace-write" => ("workspace-write", "on-request", "user"),
        "agent" => ("workspace-write", "on-request", "auto_review"),
        "agent-full-access" => ("danger-full-access", "never", "user"),
        _ => return json!({}),
    };
    let mut params = json!({"approvalPolicy":policy,"approvalsReviewer":reviewer});
    if opening {
        params["sandbox"] = sandbox.into();
    } else {
        params["sandboxPolicy"] = match sandbox {
            "read-only" => json!({"type":"readOnly","networkAccess":false}),
            "workspace-write" => {
                json!({"type":"workspaceWrite","writableRoots":[],"networkAccess":false,
                "excludeTmpdirEnvVar":false,"excludeSlashTmp":false})
            }
            _ => json!({"type":"dangerFullAccess"}),
        };
    }
    params
}

fn selected_mode(open: &Value) -> &'static str {
    // Custom policies must survive a future resume without being rounded
    // to a more permissive preset by the persistence layer.
    if open["activePermissionProfile"]["id"]
        .as_str()
        .is_some_and(|id| !id.starts_with(':'))
    {
        return "configured";
    }
    if !matches!(
        open["approvalPolicy"].as_str(),
        Some("on-request" | "never")
    ) {
        return "configured";
    }
    match open["sandbox"]["type"]
        .as_str()
        .or_else(|| open["sandboxPolicy"]["type"].as_str())
    {
        Some("dangerFullAccess") if open["approvalPolicy"] == "never" => "agent-full-access",
        _ if open["approvalPolicy"] != "on-request" => "configured",
        Some("workspaceWrite")
            if matches!(
                open["approvalsReviewer"].as_str(),
                Some("auto_review" | "guardian_subagent")
            ) =>
        {
            "agent"
        }
        Some("workspaceWrite") => "workspace-write",
        Some("readOnly") => "read-only",
        _ => "configured",
    }
}

fn speed(values: &BTreeMap<String, String>) -> Option<Value> {
    let fast = values.get("fast-mode").or_else(|| values.get("fast_mode"));
    let ultra = values.get("ultrafast-mode");
    let on = |s: &String| matches!(s.as_str(), "true" | "on");
    if ultra.is_some_and(on) {
        Some("ultrafast".into())
    } else if fast.is_some_and(on) {
        Some("priority".into())
    } else if fast.is_some() || ultra.is_some() {
        Some(Value::Null)
    } else {
        None
    }
}

pub(super) fn open_params(
    cwd: &Path,
    config: &Value,
    values: &BTreeMap<String, String>,
    mode: Option<&str>,
) -> Value {
    let mut params = mode_params(
        values
            .get("mode")
            .map(String::as_str)
            .or(mode)
            .unwrap_or_default(),
        true,
    );
    params["cwd"] = json!(cwd);
    params["config"] = config.clone();
    if let Some(model) = values.get("model").filter(|s| !s.trim().is_empty()) {
        params["model"] = json!(model);
    }
    if let Some(effort) = values
        .get("reasoning_effort")
        .filter(|s| !s.trim().is_empty())
    {
        params["config"]["model_reasoning_effort"] = json!(effort);
    }
    if let Some(tier) = speed(values) {
        params["serviceTier"] = tier;
    }
    params
}

fn choice(id: &str, name: &str, description: Option<&str>) -> SessionConfigSelectOptionInfo {
    SessionConfigSelectOptionInfo {
        value: id.into(),
        name: name.into(),
        description: description.map(str::to_owned),
    }
}

fn select(
    id: &str,
    name: &str,
    category: &str,
    current: &str,
    mut options: Vec<SessionConfigSelectOptionInfo>,
) -> SessionConfigOptionInfo {
    if !current.is_empty() && !options.iter().any(|o| o.value == current) {
        let label = if id == "mode" && current == "configured" {
            "Codex configuration"
        } else {
            current
        };
        options.insert(0, choice(current, label, None));
    }
    if id == "reasoning_effort" {
        for option in &mut options {
            if let Some(first) = option.name.get_mut(..1) {
                first.make_ascii_uppercase();
            }
        }
    }
    SessionConfigOptionInfo {
        id: id.into(),
        name: name.into(),
        description: None,
        category: Some(category.into()),
        recommended_value: None,
        kind: SessionConfigKindInfo::Select(SessionConfigSelectInfo {
            current_value: current.into(),
            options,
            groups: vec![],
        }),
    }
}

#[derive(Clone)]
pub(super) struct Settings {
    pub model: String,
    pub effort: Option<String>,
    pub mode: String,
    pub collaboration: String,
    tier: Value,
    models: Arc<Vec<Value>>,
}

fn model_id(model: &Value) -> Option<&str> {
    model["model"].as_str().or_else(|| model["id"].as_str())
}

impl Settings {
    pub fn new(open: &Value, models: Vec<Value>, values: &BTreeMap<String, String>) -> Self {
        let model = open["model"]
            .as_str()
            .or_else(|| open["thread"]["model"].as_str())
            .unwrap_or_default();
        let collaboration = values
            .get("collaboration_mode")
            .map(String::as_str)
            .or_else(|| open["collaborationMode"]["mode"].as_str());
        let mut settings = Self {
            model: model.to_owned(),
            effort: values
                .get("reasoning_effort")
                .cloned()
                .or_else(|| open["reasoningEffort"].as_str().map(str::to_owned)),
            mode: selected_mode(open).into(),
            collaboration: if collaboration == Some("plan") {
                "plan"
            } else {
                "default"
            }
            .into(),
            tier: speed(values).unwrap_or_else(|| open["serviceTier"].clone()),
            models: Arc::new(models),
        };
        settings.normalize_effort();
        settings
    }

    /// Codex may route a turn to another model or change permissions after
    /// initialization. Reflect confirmed, server-side choices in the pickers.
    pub fn observe(&mut self, settings: &Value) -> bool {
        let before = (
            &self.model,
            &self.mode,
            &self.collaboration,
            &self.effort,
            &self.tier,
        );
        let model = settings["model"].as_str().unwrap_or(&self.model).to_owned();
        let mode = if settings.get("sandboxPolicy").is_some() {
            selected_mode(settings).to_owned()
        } else {
            self.mode.clone()
        };
        let collaboration = settings["collaborationMode"]["mode"]
            .as_str()
            .unwrap_or(&self.collaboration)
            .to_owned();
        let effort = settings
            .get("effort")
            .map(|e| e.as_str().map(String::from))
            .unwrap_or_else(|| self.effort.clone());
        let tier = settings.get("serviceTier").unwrap_or(&self.tier).clone();
        if before == (&model, &mode, &collaboration, &effort, &tier) {
            return false;
        }
        self.model = model;
        self.mode = mode;
        self.collaboration = collaboration;
        self.effort = effort;
        self.tier = tier;
        self.normalize_effort();
        true
    }

    pub(super) fn install_models(&mut self, models: Arc<Vec<Value>>) {
        self.models = models;
        self.normalize_effort();
    }

    fn descriptor(&self) -> Option<&Value> {
        self.models
            .iter()
            .find(|m| model_id(m) == Some(self.model.as_str()))
    }

    fn efforts(&self) -> Vec<SessionConfigSelectOptionInfo> {
        self.descriptor()
            .and_then(|m| m["supportedReasoningEfforts"].as_array())
            .into_iter()
            .flatten()
            .filter_map(|e| {
                let id = e["reasoningEffort"].as_str()?;
                Some(choice(id, id, e["description"].as_str()))
            })
            .collect()
    }

    fn normalize_effort(&mut self) {
        let efforts = self.efforts();
        if !efforts.is_empty()
            && !efforts
                .iter()
                .any(|e| Some(&e.value) == self.effort.as_ref())
        {
            self.effort = self
                .descriptor()
                .and_then(|m| m["defaultReasoningEffort"].as_str())
                .map(str::to_owned)
                .or_else(|| Some(efforts[0].value.clone()));
        }
    }

    fn supports_speed(&self, tier: &str) -> bool {
        let Some(model) = self.descriptor() else {
            return false;
        };
        model["serviceTiers"]
            .as_array()
            .is_some_and(|tiers| tiers.iter().any(|t| t["id"] == tier))
            || model["additionalSpeedTiers"]
                .as_array()
                .is_some_and(|tiers| {
                    tiers
                        .iter()
                        .any(|t| t == if tier == "priority" { "fast" } else { tier })
                })
    }

    pub fn options(&self) -> Vec<SessionConfigOptionInfo> {
        let models = self
            .models
            .iter()
            .filter(|m| m["hidden"] != true)
            .filter_map(|m| {
                let id = model_id(m)?;
                Some(choice(
                    id,
                    m["displayName"].as_str().unwrap_or(id),
                    m["description"].as_str(),
                ))
            })
            .collect();
        let mut result = vec![
            select(
                "mode",
                "Approval Preset",
                "mode",
                &self.mode,
                MODES
                    .iter()
                    .map(|(id, name)| choice(id, name, None))
                    .collect(),
            ),
            select("model", "Model", "model", &self.model, models),
            select(
                "collaboration_mode",
                "Collaboration mode",
                "other",
                &self.collaboration,
                vec![
                    choice("default", "Default", None),
                    choice("plan", "Plan", None),
                ],
            ),
        ];
        if let Some(effort) = &self.effort {
            let mut option = select(
                "reasoning_effort",
                "Reasoning effort",
                "thought_level",
                effort,
                self.efforts(),
            );
            option.recommended_value = self
                .descriptor()
                .and_then(|m| m["defaultReasoningEffort"].as_str())
                .map(str::to_owned);
            result.push(option);
        }
        for (id, name, tier) in [
            ("fast-mode", "Fast mode", "priority"),
            ("ultrafast-mode", "Ultrafast mode", "ultrafast"),
        ] {
            if self.supports_speed(tier) || self.tier == tier {
                result.push(SessionConfigOptionInfo {
                    id: id.into(),
                    name: name.into(),
                    description: None,
                    category: Some("other".into()),
                    recommended_value: None,
                    kind: SessionConfigKindInfo::Boolean(SessionConfigBooleanInfo {
                        current_value: self.tier == tier,
                    }),
                });
            }
        }
        result
    }

    pub fn turn_params(&self, sid: &str) -> Value {
        let mut params = json!({"threadId":sid, "serviceTier":self.tier});
        if !self.model.is_empty() {
            params["model"] = json!(self.model);
            params["collaborationMode"] = json!({"mode":self.collaboration,"settings":{
                "model":self.model,"reasoning_effort":self.effort,"developer_instructions":null
            }});
        }
        if let Some(effort) = &self.effort {
            params["effort"] = json!(effort);
        }
        params
    }

    pub fn change(&mut self, id: &str, value: &str, sid: &str) -> Result<Value, AcpError> {
        match id {
            "mode" if MODES.iter().any(|(name, _)| *name == value) => {
                self.mode = value.into();
                let mut p = mode_params(value, false);
                p["threadId"] = json!(sid);
                return Ok(p);
            }
            "model"
                if self.models.iter().any(|m| model_id(m) == Some(value))
                    || value == self.model =>
            {
                self.model = value.into();
                self.normalize_effort();
                if self
                    .tier
                    .as_str()
                    .is_some_and(|tier| !self.supports_speed(tier))
                {
                    self.tier = Value::Null;
                }
            }
            "reasoning_effort" if self.efforts().iter().any(|e| e.value == value) => {
                self.effort = Some(value.into())
            }
            "collaboration_mode" if matches!(value, "default" | "plan") => {
                self.collaboration = value.into()
            }
            "fast-mode" | "fast_mode" | "ultrafast-mode"
                if matches!(value, "true" | "false" | "on" | "off") =>
            {
                let tier = if id == "ultrafast-mode" {
                    "ultrafast"
                } else {
                    "priority"
                };
                if matches!(value, "true" | "on") {
                    if !self.supports_speed(tier) {
                        return Err(AcpError::codex(
                            "Speed tier unavailable for this Codex model",
                        ));
                    }
                    self.tier = tier.into();
                } else if self.tier == tier {
                    self.tier = Value::Null;
                }
            }
            _ => {
                return Err(AcpError::codex(format!(
                    "Unsupported Codex option {id}={value}"
                )))
            }
        }
        Ok(self.turn_params(sid))
    }
}

pub(super) fn fork_permissions(params: &mut Value, mode: &str) {
    if let (Some(target), Value::Object(update)) = (params.as_object_mut(), mode_params(mode, true))
    {
        target.extend(update);
    }
}
