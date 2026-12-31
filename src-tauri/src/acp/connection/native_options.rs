//! Project native model catalogs onto the same selectors as an ACP session.
//! Never forward the full Pi model descriptor (it may include HTTP headers).
use super::*;
use serde_json::{json, Value};

#[derive(Default)]
pub(super) struct Options {
    pub model: String,
    pub effort: String,
    models: BTreeMap<String, String>,
    levels: Vec<String>,
    per_model: HashMap<String, Vec<String>>,
}
fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}
fn choice(id: &str, name: &str) -> SessionConfigSelectOptionInfo {
    SessionConfigSelectOptionInfo {
        value: id.to_owned(),
        name: name.to_owned(),
        description: None,
    }
}
fn select(
    id: &str,
    name: &str,
    current: &str,
    options: Vec<SessionConfigSelectOptionInfo>,
) -> SessionConfigOptionInfo {
    SessionConfigOptionInfo {
        id: id.into(),
        name: name.into(),
        description: None,
        category: Some(id.into()),
        recommended_value: None,
        kind: SessionConfigKindInfo::Select(SessionConfigSelectInfo {
            current_value: current.into(),
            groups: vec![],
            options,
        }),
    }
}
impl Options {
    pub fn claude(init: &Value) -> Self {
        let mut result = Self {
            model: "default".into(),
            effort: "default".into(),
            ..Default::default()
        };
        for entry in init["response"]["response"]["models"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let Some(id) = entry["value"].as_str() else {
                continue;
            };
            result.models.insert(
                id.into(),
                entry["displayName"].as_str().unwrap_or(id).to_owned(),
            );
            let mut levels = strings(&entry["supportedEffortLevels"]);
            if !levels.is_empty() {
                levels.insert(0, "default".into());
            }
            result.per_model.insert(id.into(), levels);
        }
        if !result.models.is_empty() {
            result
                .models
                .entry("default".into())
                .or_insert_with(|| "Default".into());
        }
        result
    }
    pub fn observe_pi(&mut self, command: &str, data: &Value) {
        match command {
            "get_state" => {
                if let (Some(provider), Some(id)) = (
                    data["model"]["provider"].as_str(),
                    data["model"]["id"].as_str(),
                ) {
                    self.model = format!("{provider}/{id}");
                }
                if let Some(level) = data["thinkingLevel"].as_str() {
                    self.effort = level.into();
                }
            }
            "get_available_models" => {
                self.models.clear();
                for model in data["models"].as_array().into_iter().flatten() {
                    if let (Some(p), Some(id)) = (model["provider"].as_str(), model["id"].as_str())
                    {
                        let name = model["name"].as_str().unwrap_or(id);
                        self.models
                            .insert(format!("{p}/{id}"), format!("{name} · {p}"));
                    }
                }
            }
            "get_available_thinking_levels" => self.levels = strings(&data["levels"]),
            _ => {}
        }
    }
    fn levels(&self) -> &[String] {
        self.per_model.get(&self.model).unwrap_or(&self.levels)
    }
    pub fn event(&self) -> AcpEvent {
        let mut config_options = vec![];
        if !self.models.is_empty() {
            config_options.push(select(
                "model",
                "Model",
                &self.model,
                self.models.iter().map(|(k, v)| choice(k, v)).collect(),
            ));
        }
        if self.levels().len() > 1 {
            config_options.push(select(
                "thought_level",
                "Thinking",
                &self.effort,
                self.levels()
                    .iter()
                    .map(|level| choice(level, level))
                    .collect(),
            ));
        }
        AcpEvent::SessionConfigOptions { config_options }
    }
    pub fn change(&self, pi: bool, id: &str, value: &str, key: &str) -> Option<Value> {
        let request = match id {
            "model" if self.models.contains_key(value) => {
                if pi {
                    let (provider, model) = value.split_once('/')?;
                    return Some(
                        json!({"type":"set_model","id":key,"provider":provider,"modelId":model}),
                    );
                }
                if value == "default" {
                    json!({"subtype":"set_model"})
                } else {
                    json!({"subtype":"set_model","model":value})
                }
            }
            "thought_level" if self.levels().iter().any(|level| level == value) => {
                if pi {
                    return Some(json!({"type":"set_thinking_level","id":key,"level":value}));
                }
                json!({"subtype":"apply_flag_settings","settings":{"effortLevel":(value!="default").then_some(value)}})
            }
            _ => return None,
        };
        Some(json!({"type":"control_request","request_id":key,"request":request}))
    }
    pub fn confirmed(&mut self, id: &str, value: String) {
        if id == "model" {
            self.model = value;
            if !self.levels().contains(&self.effort) {
                self.effort = "default".into();
            }
        } else {
            self.effort = value;
        }
    }
}
