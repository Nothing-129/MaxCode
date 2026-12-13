use super::*;
use crate::acp::codex_model_catalog::{
    bundled_snapshot_models, CATALOG_REL, LEGACY_CATALOG_REL, LEGACY_SOURCE_REL, SOURCE_REL,
};

#[test]
fn existing_provider_bindings_survive_the_product_rename() {
    for (source, expected) in [
        ("", "maxcode"),
        ("[model_providers.codeg]\n", "codeg"),
        ("model_provider = 'codeg'\n", "codeg"),
        (
            "model_provider = 'maxcode'\n[model_providers.codeg]\n",
            "maxcode",
        ),
        (
            "model_provider = 'custom'\n[model_providers.codeg]\n",
            "custom",
        ),
        ("model_provider = 'gcp'\n", "gcp"),
    ] {
        let value = parse_codex_config_for_update(source).unwrap();
        assert_eq!(codex_provider_id(value.as_table().unwrap()), expected);
    }
    assert!(parse_codex_config_for_update("model_provider = 'truncated").is_err());
}

#[test]
fn a_catalog_without_an_active_reference_never_revives_the_other_model_list() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    for file in [LEGACY_SOURCE_REL, SOURCE_REL] {
        fs::write(home.join(file), "orphaned models").unwrap();
    }
    for value in [
        "",
        "team.json",
        "team/codeg-model-catalog.json",
        "nested/maxcode-model-catalog.json",
    ] {
        let config = format!("model_catalog_json = '{value}'");
        assert_eq!(codex_catalog_source_path(&config, home), None);
        assert_eq!(remove_codex_catalog_key(&config, home).unwrap(), None);
    }
    for (name, kind) in [
        (CATALOG_REL, ManagedCatalog::Current),
        (LEGACY_CATALOG_REL, ManagedCatalog::Legacy),
    ] {
        let absolute = home.join(name);
        let config = format!("model_catalog_json = '{}'", absolute.display());
        assert_eq!(managed_codex_catalog(&config, home), Some(kind));
    }
}

#[test]
fn refresh_keeps_the_active_catalog_pair_and_preserves_config_and_source() {
    for (catalog, source, other_catalog, other_source) in [
        (
            LEGACY_CATALOG_REL,
            LEGACY_SOURCE_REL,
            CATALOG_REL,
            SOURCE_REL,
        ),
        (
            CATALOG_REL,
            SOURCE_REL,
            LEGACY_CATALOG_REL,
            LEGACY_SOURCE_REL,
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let config =
            format!("# keep this\nmodel_provider = 'codeg'\nmodel_catalog_json = '{catalog}'\n");
        let intent =
            r#"{"customs":[{"slug":"gateway/mine","base":"gpt-5.5"}],"default":"gateway/mine"}"#;
        fs::write(home.join("config.toml"), &config).unwrap();
        fs::write(home.join(source), intent).unwrap();
        fs::write(home.join(other_source), "other source").unwrap();
        fs::write(home.join(other_catalog), "other catalog").unwrap();
        assert_eq!(
            codex_catalog_source_path(&config, home),
            Some(home.join(source))
        );
        assert_eq!(
            resync_codex_generated_catalog_at(home, &bundled_snapshot_models()).unwrap(),
            CodexCatalogResync::Rewritten
        );
        assert!(fs::read_to_string(home.join(catalog))
            .unwrap()
            .contains("gateway/mine"));
        assert_eq!(
            fs::read_to_string(home.join("config.toml")).unwrap(),
            config
        );
        assert_eq!(fs::read_to_string(home.join(source)).unwrap(), intent);
        assert_eq!(
            fs::read_to_string(home.join(other_source)).unwrap(),
            "other source"
        );
        assert_eq!(
            fs::read_to_string(home.join(other_catalog)).unwrap(),
            "other catalog"
        );
    }
}

#[test]
fn missing_codex_login_is_distinct_from_invalid_or_unreadable_login() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("auth.json");
    assert_eq!(
        read_codex_auth_for_update(&file).unwrap(),
        serde_json::json!({})
    );
    assert!(read_codex_auth_for_update(dir.path()).is_err());
    for broken in [r#"{"token":"private-value"#, "null", "[]"] {
        fs::write(&file, broken).unwrap();
        let error = read_codex_auth_for_update(&file).unwrap_err();
        assert!(!error.to_string().contains("private-value"));
        assert_eq!(fs::read_to_string(&file).unwrap(), broken);
    }
    let user = serde_json::json!({"auth_mode":"chatgpt", "tokens":{"refresh_token":"keep"}});
    fs::write(&file, user.to_string()).unwrap();
    assert_eq!(read_codex_auth_for_update(&file).unwrap(), user);
}

#[test]
fn only_maxcode_log_targets_are_relocated() {
    use crate::logging::TargetDirective;
    for (before, after) in [
        ("codeg_lib::acp", "maxcode_lib::acp"),
        ("codeg_server", "maxcode_server"),
        ("codeg_mcp::stdio", "maxcode_mcp::stdio"),
        ("my_codeg_lib", "my_codeg_lib"),
        ("my::codeg_lib", "my::codeg_lib"),
        ("codeg_library", "codeg_library"),
    ] {
        let value: TargetDirective =
            serde_json::from_value(serde_json::json!({"target":before, "level":"debug"})).unwrap();
        assert_eq!(value.target, after);
    }
}
