//! Managed runtime ownership protects catalogs from another global installation.
use super::*;

#[tokio::test]
async fn invalid_explicit_sources_do_not_fall_through_to_managed_or_global_packages() {
    assert!(account_command(Some("./missing/codex")).await.is_none());
    assert!(account_command(Some("/missing/codex")).await.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn native_catalog_queries_need_no_node_and_keep_failure_explicit() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let runtime = dir.path().join("codex");
    std::fs::write(&runtime,"#!/bin/sh\n[ \"$*\" = \"debug models --bundled\" ] || exit 3\nprintf '%s' '{\"models\":[{\"slug\":\"active\",\"priority\":1}]}'\n").unwrap();
    std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o755)).unwrap();
    let result = query_models(account_command(runtime.to_str()).await.unwrap())
        .await
        .unwrap();
    assert_eq!(result[0]["slug"], "active");
    std::fs::write(&runtime, "#!/bin/sh\nexit 1\n").unwrap();
    assert!(
        query_models(account_command(runtime.to_str()).await.unwrap())
            .await
            .is_none()
    );
}

#[cfg(unix)]
#[test]
fn adapter_symlinks_resolve_the_actual_package() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("active-package");
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@agentclientprotocol/codex-acp"}"#,
    )
    .unwrap();
    std::fs::write(package.join("dist/main.js"), "").unwrap();
    let shim = dir.path().join("codex-acp");
    std::os::unix::fs::symlink(package.join("dist/main.js"), &shim).unwrap();
    assert_eq!(
        adapter_dir_for_command(&shim),
        Some(std::fs::canonicalize(package).unwrap())
    );
}
