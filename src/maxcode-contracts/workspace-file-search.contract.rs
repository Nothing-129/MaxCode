use super::{
    search_workspace_files, visit_workspace_files, workspace_score, WorkspaceSearchMode::*,
};
use std::fs;

#[tokio::test]
async fn workspace_search_bounds_responses_and_keeps_deep_matches() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_string_lossy().into_owned();
    fs::write(root.path().join(".ignore"), "excluded/\n").unwrap();
    fs::create_dir(root.path().join("excluded")).unwrap();
    fs::write(root.path().join("excluded/config"), "").unwrap();
    for i in 0..150 {
        fs::write(root.path().join(format!("config-{i:03}")), "").unwrap();
    }
    fs::create_dir_all(root.path().join("z/deep")).unwrap();
    fs::write(root.path().join("z/deep/Config"), "").unwrap();
    let mut count = 0;
    visit_workspace_files(root.path(), |_| {
        count += 1;
        count < 51
    });
    assert_eq!(count, 51);
    let mentions = search_workspace_files(path.clone(), "CONFIG".into(), Mention)
        .await
        .unwrap();
    assert_eq!(mentions.len(), 51);
    assert_eq!(mentions[50].name, "config-050");
    let ranked = search_workspace_files(path.clone(), "config".into(), Ranked)
        .await
        .unwrap();
    assert_eq!(ranked.len(), 100);
    assert_eq!(ranked[0].path, "z/deep/Config");
    assert_eq!(ranked[1].name, "config-000");
    assert!(
        search_workspace_files(path.clone(), "excluded".into(), Ranked)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(search_workspace_files(path.clone(), "cfg".into(), Mention)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        search_workspace_files(path, "".into(), Mention)
            .await
            .unwrap()
            .len(),
        51
    );
}

#[test]
fn workspace_search_preserves_ranking_and_unicode() {
    let scores = [
        "app",
        "app.ts",
        "myapp",
        "app/index",
        "a-p-p.ts",
        "a/p/p/index",
    ]
    .map(|s| workspace_score("app", s.rsplit('/').next().unwrap(), s).unwrap());
    assert!(scores.windows(2).all(|pair| pair[0] > pair[1]));
    assert!(workspace_score("中文", "中-文", "中-文").is_some());
    assert!(workspace_score("foo", "bar", "bar").is_none());
}
