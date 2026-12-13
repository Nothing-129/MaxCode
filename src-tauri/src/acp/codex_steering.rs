//! A turn/steer rejection can return the message to the host only when
//! Codex explicitly did not consume it. A transport failure is ambiguous.
pub(super) fn not_consumed(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    message.contains("no active turn")
        || message.contains("expected turn id") && message.contains("does not match")
}

#[cfg(test)]
#[path = "../../../src/maxcode-contracts/codex-native-steering.contract.rs"]
mod contract;
