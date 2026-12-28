//! Keep Pi Fast independent of the installed pi-acp bundle. Each connection owns
//! its launcher, extension and switch inside the existing launch scratch directory.
use super::*;
use std::fs;

pub(super) const ID: &str = "service_tier";
const LOCAL: &str = "maxcode_pi_speed";

pub(super) fn prepare(dir: &Path, env: &mut Vec<(String, String)>) -> std::io::Result<()> {
    let command = crate::commands::acp::pi_command_for_env(&env.iter().cloned().collect());
    let mut models = crate::acp::codex_catalog_source::cached_or_bundled_snapshot();
    // The live catalog can advertise newer tiers than the bundled CLI.
    let cache = crate::commands::acp::codex_home_dir().join("models_cache.json");
    if let Some(mut live) = fs::read(cache)
        .ok()
        .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
    {
        if let Some(rows) = live["models"].as_array_mut() {
            models.append(rows);
        }
    }
    fs::write(
        dir.join("priority.models"),
        serde_json::to_vec(&catalog(&models))?,
    )?;
    let extension = dir.join("pi-fast.js");
    fs::write(&extension, include_str!("pi_fast.js"))?;
    #[cfg(unix)]
    let launcher = {
        use std::os::unix::fs::PermissionsExt;
        let file = dir.join("maxcode-pi");
        fs::write(
            &file,
            r#"#!/bin/sh
exec "$MAXCODE_PI_BIN" "$@" --extension "$MAXCODE_PI_EXTENSION"
"#,
        )?;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700))?;
        file
    };
    #[cfg(windows)]
    let launcher = {
        let file = dir.join("maxcode-pi.cmd");
        fs::write(
            &file,
            "@echo off\r\n\"%MAXCODE_PI_BIN%\" %* --extension \"%MAXCODE_PI_EXTENSION%\"\r\n",
        )?;
        file
    };
    for (key, value) in [
        ("MAXCODE_PI_BIN", command),
        (
            "MAXCODE_PI_EXTENSION",
            extension.to_string_lossy().into_owned(),
        ),
        (
            "MAXCODE_PI_FAST",
            dir.join("priority").to_string_lossy().into_owned(),
        ),
        ("PI_ACP_PI_COMMAND", launcher.to_string_lossy().into_owned()),
    ] {
        env.retain(|(name, _)| name != key);
        env.push((key.into(), value));
    }
    Ok(())
}

type Catalog = BTreeMap<String, Vec<String>>;

pub(super) fn catalog(models: &[serde_json::Value]) -> Catalog {
    let mut result = Catalog::new();
    for model in models {
        let Some(slug) = model["slug"].as_str() else {
            continue;
        };
        let services = model["service_tiers"].as_array();
        let speeds = model["additional_speed_tiers"].as_array();
        if services.is_none() && speeds.is_none() {
            continue;
        }
        let mut tiers = vec![];
        for (wire, label) in [("priority", "fast"), ("ultrafast", "ultrafast")] {
            if services.map_or_else(
                || speeds.is_some_and(|rows| rows.iter().any(|s| s == label)),
                |rows| rows.iter().any(|s| s["id"] == wire),
            ) {
                tiers.push(wire.to_owned());
            }
        }
        result.insert(slug.to_owned(), tiers);
    }
    result
}

fn tiers(dir: &Path, options: &[SessionConfigOptionInfo]) -> Vec<String> {
    let Some(model) = current_model_id_from_opts(options) else {
        return vec![];
    };
    // ACP prefixes the actual Pi model ID with its provider.
    let id = model.split_once('/').map_or(model.as_str(), |(_, id)| id);
    fs::read(dir.join("priority.models"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Catalog>(&bytes).ok())
        .and_then(|mut catalog| catalog.remove(id))
        .unwrap_or_default()
}

pub(super) fn set(
    dir: &Path,
    value: &str,
    options: &[SessionConfigOptionInfo],
) -> std::io::Result<()> {
    let marker = dir.join("priority");
    match value {
        "priority" | "ultrafast" if tiers(dir, options).iter().any(|tier| tier == value) => {
            fs::write(marker, value)
        }
        "default" => match fs::remove_file(marker) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        },
        _ => Err(std::io::ErrorKind::InvalidInput.into()),
    }
}

pub(super) fn project(dir: &Path, options: &mut Vec<SessionConfigOptionInfo>) {
    // Native selectors (including older local customizations) take precedence.
    let available = tiers(dir, options);
    if available.is_empty()
        || options.iter().any(|o| {
            matches!(
                o.id.as_str(),
                ID | "service-tier" | "speed" | "fast-mode" | "fast_mode"
            )
        })
    {
        if let Err(e) = set(dir, "default", options) {
            tracing::warn!("Failed to reset Pi Fast: {e}");
        }
        return;
    }
    if !dir.join("priority.ready").is_file() {
        return;
    }
    let current = fs::read_to_string(dir.join("priority")).unwrap_or_default();
    let current = if available.contains(&current) {
        current
    } else {
        if !current.is_empty() {
            if let Err(e) = set(dir, "default", options) {
                tracing::warn!("Failed to reset unsupported Pi speed: {e}");
            }
        }
        "default".to_owned()
    };
    options.push(SessionConfigOptionInfo {
        id: ID.into(),
        name: "Speed".into(),
        category: Some(LOCAL.into()),
        description: None,
        recommended_value: None,
        kind: SessionConfigKindInfo::Select(SessionConfigSelectInfo {
            current_value: current,
            groups: vec![],
            options: [
                ("default", "Standard"),
                ("priority", "Fast"),
                ("ultrafast", "Ultrafast"),
            ]
            .into_iter()
            .filter(|(value, _)| *value == "default" || available.iter().any(|s| s == value))
            .map(|(value, name)| SessionConfigSelectOptionInfo {
                value: value.into(),
                name: name.into(),
                description: None,
            })
            .collect(),
        }),
    });
}

pub(super) fn local(options: &[SessionConfigOptionInfo]) -> bool {
    options
        .iter()
        .any(|o| o.id == ID && o.category.as_deref() == Some(LOCAL))
}
