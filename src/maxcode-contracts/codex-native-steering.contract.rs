use super::*;

#[test]
fn only_explicitly_unconsumed_steers_can_be_requeued() {
    assert!(not_consumed("no active turn to steer"));
    assert!(not_consumed("expected turn id does not match"));
    assert!(!not_consumed("Codex turn/steer timed out"));
    assert!(!not_consumed("connection reset"));
}
