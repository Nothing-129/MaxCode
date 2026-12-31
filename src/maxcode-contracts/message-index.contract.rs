use super::*;

fn build(turns: Vec<MessageTurn>) -> rusqlite::Result<Store> {
    let mut db = Store::open(None)?;
    db.replace(1, "one", turns)?;
    Ok(db)
}

#[tokio::test]
async fn persistent_index_is_opt_in_and_rebuild_and_disable_remove_the_old_text() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path();
    let index = MessageIndex::default();
    assert!(
        !index
            .configure(path, IndexAction::Status)
            .await
            .unwrap()
            .enabled
    );
    assert_eq!(path.read_dir().unwrap().count(), 0);
    assert!(
        index
            .configure(path, IndexAction::Enable)
            .await
            .unwrap()
            .enabled
    );
    index
        .access(path, |s| {
            s.replace(12, "v1", vec![turn(TurnRole::User, "database 数据库")])?;
            s.replace(2, "v2", vec![turn(TurnRole::User, "database")])?;
            Ok(())
        })
        .await
        .unwrap();
    drop(index);
    let reopened = MessageIndex::default();
    reopened
        .access(path, |s| {
            assert!(s.fresh(12, "v1")?);
            assert!(!s.fresh(12, "v2")?);
            assert_eq!(s.find(12, "database")?.len(), 1);
            assert!(s.find(2, "数据")?.is_empty());
            s.replace(12, "v2", vec![turn(TurnRole::User, "new text")])?;
            assert!(s.find(12, "database")?.is_empty());
            s.prune(&HashSet::from([12]))?;
            assert!(s.find(2, "database")?.is_empty());
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        reopened
            .configure(path, IndexAction::Rebuild)
            .await
            .unwrap()
            .conversations,
        0
    );
    assert!(
        !reopened
            .configure(path, IndexAction::Disable)
            .await
            .unwrap()
            .enabled
    );
    assert_eq!(path.read_dir().unwrap().count(), 0);
}

fn turn(role: TurnRole, text: &str) -> MessageTurn {
    MessageTurn {
        id: text.into(),
        role,
        blocks: vec![
            ContentBlock::Thinking {
                text: "private".into(),
            },
            ContentBlock::Text { text: text.into() },
        ],
        timestamp: chrono::Utc::now(),
        usage: None,
        duration_ms: None,
        model: None,
        completed_at: None,
        agent_message_id: None,
    }
}

#[test]
fn locates_visible_blocks_with_original_offsets() {
    let db = build(vec![
        turn(TurnRole::System, "private"),
        turn(TurnRole::User, "搜索🔎"),
        turn(TurnRole::Assistant, "搜索结果"),
    ])
    .unwrap();
    assert!(db.find(1, "private").unwrap().is_empty());
    let hits = db.find(1, "搜索").unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].turn_id, "搜索结果");
    assert_eq!((hits[0].turn_index, hits[0].block_index), (2, 1));
    assert_eq!(db.find(1, "搜索🔎").unwrap()[0].turn_index, 1);
}

#[test]
fn injected_handoff_is_not_indexed() {
    let db = build(vec![turn(
        TurnRole::User,
        "[MaxCode context abc]hidden[/MaxCode context abc]\n\nvisible",
    )])
    .unwrap();
    assert!(db.find(1, "hidden").unwrap().is_empty());
    assert_eq!(db.find(1, "visible").unwrap()[0].snippet, "visible");
}

#[test]
fn fts_syntax_is_literal_and_snippets_are_unicode_safe() {
    let text = format!("{}foo \"OR\" %_", "中".repeat(300));
    let db = build(vec![turn(TurnRole::User, &text)]).unwrap();
    let hits = db.find(1, "FOO \"OR\"").unwrap();
    assert_eq!(hits[0].snippet, format!("{}foo \"OR\" %_", "中".repeat(30)));
    assert!(db.find(1, "foo OR other").unwrap().is_empty());
    assert!(db.find(1, "__").unwrap().is_empty());
}
