use super::*;
use std::io::Cursor;

#[test]
fn claude_replays_partial_tails_and_rewritten_prefixes_without_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("claude.jsonl");
    let mut bytes = format!("{{\"uuid\":\"a\",\"text\":\"{}\"}}\n", "x".repeat(140_000));
    let replay = |source: &str| {
        let mut ids = Vec::new();
        Records::replay_claude(&path, source.as_bytes(), |v| {
            ids.push(v["uuid"].as_str().unwrap().to_owned());
        });
        ids
    };
    bytes.push_str("{\"uuid\":");
    assert_eq!(replay(&bytes), ["a"]);
    bytes.push_str("\"b\"}");
    assert_eq!(replay(&bytes), ["a", "b"]);
    bytes.push_str("\n{\"uuid\":\"c\"}\n");
    assert_eq!(replay(&bytes), ["a", "b", "c"]);
    assert_eq!(
        replay(&bytes.replacen("\"a\"", "\"z\"", 1)),
        ["z", "b", "c"]
    );
    assert_eq!(replay("{\"uuid\":\"d\"}\n"), ["d"]);
}

#[test]
fn append_reuses_records_but_rewrites_and_truncations_invalidate_them() {
    let first = "{\"type\":\"session\",\"id\":\"s\"}\ninvalid\n{\"id\":\"old\"}\n";
    let mut text = first.repeat(5000);
    let start = Instant::now();
    let cold = Records::decode(Cursor::new(&text), None, true).unwrap();
    let elapsed = start.elapsed();
    assert!(cold.complete && cold.cost < BUDGET && cold.bytes >= MIN_BYTES);
    let ptr = cold.entries[0].value["id"].as_str().unwrap().as_ptr();
    text.push_str("{\"id\":\"added\"}\n");
    let start = Instant::now();
    let warm = Records::decode(Cursor::new(&text), Some(cold), true).unwrap();
    eprintln!(
        "15k Pi JSONL records: cold {elapsed:?}, append {:?}",
        start.elapsed()
    );
    assert_eq!(warm.entries[0].value["id"].as_str().unwrap().as_ptr(), ptr);
    assert_eq!(warm.entries.last().unwrap().line_idx, 15000);
    let changed = text.replacen("old", "new", 1);
    let rewritten = Records::decode(Cursor::new(&changed), Some(warm), true).unwrap();
    assert_eq!(rewritten.entries[0].value["id"], "new");
    let short = Records::decode(Cursor::new(first), Some(rewritten), true).unwrap();
    assert_eq!(short.entries.len(), 1);
    let partial = Records::decode(Cursor::new(format!("{first}{{")), Some(short), true).unwrap();
    assert!(!partial.complete);
}
