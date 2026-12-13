//! Per-prompt billing and wall time supplied by the ZCode ACP bridge.
//!
//! `usage_update` describes context occupancy, not a billable turn. These
//! counters are already cache-exclusive ACP usage; never subtract the cache
//! again or add the deprecated alias/standard context updates to them.
//!
//! The bridge reports each busy window as a running/ended pair, and the end
//! carries that window's own usage. One prompt can hold several windows: an
//! `/auto` or `/goal` loop runs every round inside the prompt that started it,
//! a sandbox approval re-runs the prompt as a continuation round, and a
//! compaction the prompt waited behind reports a window of its own. The bridge
//! scopes each report to one backend turn, so the prompt's usage is their sum.

use agent_client_protocol::schema::v1::StopReason;

pub(crate) const TURN_STATE_METHOD: &str = "_zcode/turnState";

pub(crate) fn is_turn_state_method(method: &str) -> bool {
    matches!(method, TURN_STATE_METHOD | "$/zcode/turnState")
}

#[derive(Debug, Default, PartialEq)]
pub(crate) struct TurnMetrics {
    pub usage: Option<serde_json::Value>,
    pub duration_ms: Option<u64>,
}

impl TurnMetrics {
    /// Replace the measurements on the ONE normal turn-end record rather than
    /// append a second end. Missing extras keep the ordinary MaxCode-measured
    /// duration and do not fabricate billing usage.
    pub fn apply_to(&self, payload: &mut serde_json::Value) {
        if let Some(usage) = &self.usage {
            payload["usage"] = usage.clone();
        }
        if let Some(duration_ms) = self.duration_ms {
            payload["durationMs"] = duration_ms.into();
        }
    }
}

/// Constructed for each prompt, observed only inside its update drain, and
/// discarded when MaxCode ends that prompt. Load replay and idle notifications
/// never enter this tracker. The protocol has no turn ID: its ordered
/// running/ended pairs and the sequential prompt boundary are the available
/// correlation markers. An end with no running report before it in this
/// prompt (a repeated end, or a late end of an earlier prompt) closes nothing.
#[derive(Debug, Default)]
pub(crate) struct TurnTracker {
    running: bool,
    /// Busy windows that closed during this prompt.
    windows: u32,
    /// Set once the windows' total no longer fits; no later window revives it.
    usage_unrepresentable: bool,
    metrics: Option<TurnMetrics>,
}

impl TurnTracker {
    pub fn observe(&mut self, method: &str, params: &serde_json::Value, session_id: &str) {
        if method != TURN_STATE_METHOD
            || params.get("sessionId").and_then(|v| v.as_str()) != Some(session_id)
        {
            return;
        }
        match params.get("running").and_then(|v| v.as_bool()) {
            Some(true) => self.running = true,
            Some(false) if self.running => {
                self.running = false;
                self.windows += 1;
                let metrics = self.metrics.get_or_insert_with(TurnMetrics::default);
                if let Some(report) = params.get("usage").and_then(valid_usage) {
                    if !self.usage_unrepresentable {
                        metrics.usage = match metrics.usage.take() {
                            Some(total) => add_usage(&total, &report),
                            None => Some(report),
                        };
                        self.usage_unrepresentable = metrics.usage.is_none();
                    }
                }
                // One window's clock is the prompt's own. Several leave gaps
                // between them (a compaction hold, judging the next round, a
                // restart) that only MaxCode's measurement of the prompt spans.
                metrics.duration_ms = if self.windows == 1 {
                    params.get("turnMs").and_then(|v| v.as_u64())
                } else {
                    None
                };
            }
            _ => {}
        }
    }

    pub fn metrics(&self) -> Option<&TurnMetrics> {
        self.metrics.as_ref()
    }
}

/// Retain only unsigned ACP counters, without inventing missing values. A bad
/// counter drops the usage report as a whole; the independent clock can still
/// be used. Guard the four-bucket sum the history parser will compute as well.
fn valid_usage(value: &serde_json::Value) -> Option<serde_json::Value> {
    value.as_object()?;
    let mut counters = serde_json::Map::new();
    let mut total = 0_u64;
    let mut billing_counter = false;
    for key in [
        "inputTokens",
        "outputTokens",
        "cachedReadTokens",
        "cachedWriteTokens",
        "totalTokens",
        "thoughtTokens",
    ] {
        let Some(value) = value.get(key).filter(|v| !v.is_null()) else {
            continue;
        };
        let count = value.as_u64()?;
        if matches!(
            key,
            "inputTokens" | "outputTokens" | "cachedReadTokens" | "cachedWriteTokens"
        ) {
            total = total.checked_add(count)?;
            billing_counter = true;
        }
        counters.insert(key.to_string(), count.into());
    }
    billing_counter.then_some(serde_json::Value::Object(counters))
}

/// One more window's counters on top of the prompt's total, revalidated as a
/// whole. `None` when the sum no longer fits: the usage is dropped rather than
/// saturated into a number nobody reported.
fn add_usage(total: &serde_json::Value, report: &serde_json::Value) -> Option<serde_json::Value> {
    let mut sum = total.as_object()?.clone();
    for (key, count) in report.as_object()? {
        let prior = sum
            .get(key)
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        sum.insert(key.clone(), prior.checked_add(count.as_u64()?)?.into());
    }
    valid_usage(&serde_json::Value::Object(sum))
}

/// The notices `zcode-acp-server` sends as the turn's last reply chunk when it
/// ends a failed turn `end_turn` instead of failing the prompt, as (start, end,
/// failed only when it is the turn's sole reply) in each language its messages
/// come in (`src/i18n.ts`: `turnFailed`, `contentBlocked`, `requestFailed`).
/// The failure detail sits between start and end. The content-safety notice
/// also ends a prompt whose reply was done when the background follow-up the
/// bridge held it open for is refused (`heldFollowUpFailed`'s place), which the
/// bridge counts as completed; only a turn that streamed no reply before it
/// failed.
const ZCODE_FAILED_TURN_NOTICES: &[(&str, &str, bool)] = &[
    (
        "[Turn failed: ",
        "This reply was not completed — resolve the cause above, then resend.]",
        false,
    ),
    (
        "[回合失败：",
        "本次回复未完成——请先处理上述问题，再重新发送。]",
        false,
    ),
    (
        "[Request blocked by the provider's content-safety check: ",
        "or continue in a new conversation.]",
        true,
    ),
    (
        "[请求被模型服务商的内容安全检查拦截：",
        "或新开会话继续。]",
        true,
    ),
    (
        "[Request failed: ",
        "The session is still usable — please resend.]",
        false,
    ),
    ("[请求失败：", "会话仍可用，请重新发送消息重试。]", false),
];

/// The notices `zcode-acp-server` streams as reply chunks of its own besides
/// the failure ones above (`src/i18n.ts` at 0.96.4, every message there that
/// is one bracketed line, in each language): retries, recoveries, queued
/// prompts, sandbox and filesystem-permission hints, sub-agent status lines.
/// As (start, end), the text around the message's placeholders (the sub-agent
/// lines end on their counts, so only their start is matched). They can come
/// before the attempt whose reply follows, so they are not the model's reply.
const ZCODE_BRIDGE_NOTICES: &[(&str, &str)] = &[
    // backendRecovered (en)
    ("[Backend process was interrupted; it has been restarted and the session restored — continuing the task (", ")…]"),
    // backendRecovered (zh)
    ("[后端进程异常中断，已重启并恢复会话，自动继续刚才的任务 (", ")…]"),
    // fsPermDeniedHint (en)
    ("[A command was denied by filesystem permissions (Permission denied): ", ". This is not a sandbox block and cannot be granted via popup — check the directory's permissions (chmod/chown) or macOS privacy settings, or steer the agent to a path it may access. (One-time notice per path.)]"),
    // fsPermDeniedHint (zh)
    ("[命令被文件系统权限拒绝(Permission denied):", "。这不是沙箱拦截,弹窗无法放行——请检查该目录的权限(chmod/chown)或 macOS 隐私设置,或让 Agent 改用有权限的路径。(同一路径仅提示一次。)]"),
    // goalBackendRecovered (en)
    ("[Backend process was interrupted; the auto task recovered automatically and is continuing…]", "]"),
    // goalBackendRecovered (zh)
    ("[后端进程异常中断，auto 任务已自动恢复并继续…]", "]"),
    // heldFollowUpFailed (en)
    ("[A background follow-up turn failed; its partial result stays in the conversation — send a message to continue.]", "]"),
    // heldFollowUpFailed (zh)
    ("[后台跟进回合失败；已完成的结果仍保留在对话中——发送一条消息即可继续。]", "]"),
    // messageSwallowedByTurn (en)
    ("[The message was merged into a still-generating turn and will be dropped; please resend it.]", "]"),
    // messageSwallowedByTurn (zh)
    ("[消息被并入仍在生成的回合，将被丢弃，请重新发送]", "]"),
    // networkRetry (en)
    ("[Network error, retrying (", ")…]"),
    // networkRetry (zh)
    ("[网络异常，正在重试 (", ")…]"),
    // promptQueuedBehindTurn (en)
    ("[The previous reply is still generating; sending once it finishes…]", "]"),
    // promptQueuedBehindTurn (zh)
    ("[上一个回复仍在生成，等待结束后发送…]", "]"),
    // sandboxAskUndeliveredContinuation (en)
    ("[The sandbox grant request for ", " could not be delivered (client error or connection drop) — no user decision was obtained; the write stays denied. Write inside already-granted directories, or adjust the plan and continue the task.]"),
    // sandboxAskUndeliveredContinuation (zh)
    ("[沙箱授权请求未能送达(客户端错误或连接中断),未获得用户决定:", " 的写入仍被沙箱拒绝。请改在已授权的目录内完成写入,或调整方案后继续任务。]"),
    // sandboxAskUndeliveredHint (en)
    ("[The sandbox grant request for ", " could not be delivered (client error or connection drop); it is treated as ungranted for now — no decision was saved, and the same write will ask again after the cooldown.]"),
    // sandboxAskUndeliveredHint (zh)
    ("[沙箱授权请求未能送达客户端(客户端错误或连接中断):", " 暂按未授权处理;未保存任何决定,冷却后同类写入会再次询问。]"),
    // sandboxContinuationFailed (en)
    ("[Sandbox granted, but the automatic continuation failed: ", ". Resend a message (e.g. \"continue the previous task\") to resume the work.]"),
    // sandboxContinuationFailed (zh)
    ("[沙箱已放行,但自动续接失败:", "。请重新发送一条消息(例如\"继续刚才的任务\")以恢复工作。]"),
    // sandboxContinuationPrompt (en)
    ("[Sandbox granted ", "; please continue the previous task.]"),
    // sandboxContinuationPrompt (zh)
    ("[沙箱已放行 ", ",请继续刚才的任务。]"),
    // sandboxDenyListedHint (en)
    ("[", " (you chose \"Always reject\" earlier). Edit that file's deny array to undo.]"),
    // sandboxDenyListedHint (zh)
    ("[", " 的 deny 列表中(你之前选择过始终拒绝)。要撤销,编辑该文件的 deny 数组即可。]"),
    // sandboxGenericDenialHint (en)
    ("[The sandbox denied a write outside the whitelist. To grant a directory: choose Allow in the popup, or edit ~/.config/zcode-acp/sandbox.json and restart the session.]", "]"),
    // sandboxGenericDenialHint (zh)
    ("[沙箱拒绝了白名单外的写入。可放行目录:在弹窗中选择允许,或编辑 ~/.config/zcode-acp/sandbox.json 后重启会话。]", "]"),
    // sandboxOverBroadHint (en)
    ("[", " is too broad ($HOME or an ancestor) for a popup grant; to allow it, edit the allow list in ~/.config/zcode-acp/sandbox.json by hand.]"),
    // sandboxOverBroadHint (zh)
    ("[", " 范围过宽($HOME 或其上级),沙箱不会弹窗放行;确需放行请手动编辑 ~/.config/zcode-acp/sandbox.json 的 allow 列表。]"),
    // sandboxProtectedHint (en)
    ("[This path is sandbox-protected (the global config dir ~/.config/zcode-acp/, a workspace's own .zcode/acp/ config dir, or .git under strictGit) and cannot be granted via popup. strictGit can be disabled in ~/.config/zcode-acp/sandbox.json.]", "]"),
    // sandboxProtectedHint (zh)
    ("[该路径受沙箱保护(全局配置目录 ~/.config/zcode-acp/、工作区自身的配置目录 .zcode/acp/ 或 strictGit 的 .git),不能通过弹窗放行。strictGit 可在 ~/.config/zcode-acp/sandbox.json 中关闭。]", "]"),
    // sandboxRejectAlwaysPersisted (en)
    ("[Recorded as always-rejected: ", ", editable to undo).]"),
    // sandboxRejectAlwaysPersisted (zh)
    ("[已记入始终拒绝 ", " 的 deny 列表,可编辑撤销)。]"),
    // sandboxRejectAlwaysUnpersisted (en)
    ("[Rejected ", " (config not writable, nothing persisted; the same write will ask again.)]"),
    // sandboxRejectAlwaysUnpersisted (zh)
    ("[已拒绝 ", "(配置不可写,未持久化,同类写入下次仍会询问。)]"),
    // sandboxRejectContinuation (en)
    ("[The user rejected the sandbox write grant for ", "; the sandbox is unchanged. Write inside already-granted directories, or adjust the plan and continue the task.]"),
    // sandboxRejectContinuation (zh)
    ("[用户拒绝了对 ", " 的沙箱写入授权,沙箱保持原样。请改在已授权的目录内完成写入,或调整方案后继续任务。]"),
    // sandboxRejectOnceHint (en)
    ("[Sandbox grant rejected for ", "; no decision was saved and the same write will ask again. To grant, edit the allow list in ~/.config/zcode-acp/sandbox.json (bridge-written, not agent-writable).]"),
    // sandboxRejectOnceHint (zh)
    ("[已拒绝沙箱放行 ", ",未保存任何决定,同类写入会再次询问;如需放行,可编辑 ~/.config/zcode-acp/sandbox.json 的 allow 列表(由桥写入,Agent 不可改)。]"),
    // sandboxRestartHint (en)
    ("[Sandbox granted ", "; the backend restarts in a few seconds to apply it (approvals meanwhile join the same restart). If the task does not auto-continue after the restart, resend a message (e.g. \"continue the previous task\").]"),
    // sandboxRestartHint (zh)
    ("[沙箱已放行 ", ",数秒内将合并重启后端以应用新权限;若重启后任务未自动继续,请重新发送一条消息(例如\"继续刚才的任务\")。]"),
    // sandboxResumedStatus (en)
    ("[Sandbox backend restarted, session restored; continuing the task…]", "]"),
    // sandboxResumedStatus (zh)
    ("[沙箱后端已重启,会话已恢复,自动继续刚才的任务…]", "]"),
    // sandboxUnattendedTimeoutContinuation (en)
    ("[The sandbox grant request for ", " timed out unanswered; for the rest of this automated run it counts as denied (no further asks). Write inside already-granted directories, or adjust the plan and continue the task.]"),
    // sandboxUnattendedTimeoutContinuation (zh)
    ("[沙箱授权请求未获答复已超时:", " 在本次自动运行期间视同拒绝,不会再弹窗询问。请改在已授权的目录内完成写入,或调整方案后继续任务。]"),
    // sandboxUnattendedTimeoutHint (en)
    ("[Sandbox ask for ", " timed out while unattended (auto run / workflow): it counts as denied for the rest of this run; the task continues, writing only inside granted directories.]"),
    // sandboxUnattendedTimeoutHint (zh)
    ("[无人值守(auto/工作流)中沙箱授权请求超时:", " 在本次自动运行期间视同拒绝;任务将继续,相关写入仅限已授权目录。]"),
    // subagentEndedLine (en)
    ("[subagents finished] ", ""),
    // subagentEndedLine (zh)
    ("[子代理完成] ", ""),
    // subagentStatusLine (en)
    ("[subagents] ", ""),
    // subagentStatusLine (zh)
    ("[子代理] ", ""),
];

/// Whether a ZCode reply chunk (trimmed) is one of [`ZCODE_BRIDGE_NOTICES`].
fn is_zcode_bridge_notice(chunk: &str) -> bool {
    ZCODE_BRIDGE_NOTICES
        .iter()
        .any(|(start, end)| chunk.starts_with(start) && chunk.ends_with(end))
}

/// Track the text needed to distinguish a failed bridge prompt from a reply.
/// Retry, queue and sandbox notices do not indicate that a reply was produced.
#[derive(Debug, Default)]
pub(crate) struct PromptOutcome {
    last_chunk: Option<String>,
    earlier_reply: bool,
}

impl PromptOutcome {
    pub fn note_text(&mut self, text: &str) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        if let Some(last) = self.last_chunk.as_deref() {
            self.earlier_reply |= !is_zcode_bridge_notice(last);
        }
        self.last_chunk = Some(text.to_owned());
    }

    /// Bridge 0.96.3+ can stream a failure notice and answer `end_turn`
    /// without `_meta.zcode.usage`. Keep the notice in chat, but report the
    /// turn as a refusal to the live UI, history and background consumers.
    pub fn stop_reason(
        &self,
        reason: StopReason,
        meta: Option<&serde_json::Map<String, serde_json::Value>>,
    ) -> StopReason {
        if reason != StopReason::EndTurn {
            return reason;
        }
        let reported_usage = meta
            .and_then(|meta| meta.get("zcode"))
            .and_then(|zcode| zcode.get("usage"))
            .is_some_and(|usage| !usage.is_null());
        let failure_notice = self.last_chunk.as_deref().is_some_and(|chunk| {
            ZCODE_FAILED_TURN_NOTICES.iter().any(|(start, end, alone)| {
                chunk.starts_with(start) && chunk.ends_with(end) && !(*alone && self.earlier_reply)
            })
        });
        if failure_notice && !reported_usage {
            StopReason::Refusal
        } else {
            reason
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn zcode_failure_requires_a_terminal_notice_without_usage() {
        let usage = json!({"zcode": {"usage": {"outputTokens": 2}}});
        for notice in [
            "[Turn failed: context window exceeded. This reply was not completed — resolve the cause above, then resend.]",
            "[回合失败：模型不可用。本次回复未完成——请先处理上述问题，再重新发送。]",
            "[Request failed: network error. The session is still usable — please resend.]",
            "[请求失败：网络错误。会话仍可用，请重新发送消息重试。]",
        ] {
            let mut outcome = PromptOutcome::default();
            outcome.note_text("Partial reply");
            outcome.note_text(notice);
            outcome.note_text(" ");
            assert_eq!(outcome.stop_reason(StopReason::EndTurn, None), StopReason::Refusal);
            assert_eq!(outcome.stop_reason(StopReason::EndTurn, usage.as_object()), StopReason::EndTurn);
            assert_eq!(outcome.stop_reason(StopReason::Cancelled, None), StopReason::Cancelled);
            outcome.note_text("Recovered reply");
            assert_eq!(outcome.stop_reason(StopReason::EndTurn, None), StopReason::EndTurn);
        }
    }

    fn start(tracker: &mut TurnTracker) {
        tracker.observe(
            TURN_STATE_METHOD,
            &json!({"sessionId":"s", "running":true}),
            "s",
        );
    }

    fn end() -> serde_json::Value {
        json!({"sessionId":"s", "running":false, "turnMs":4200,
            "usage":{"inputTokens":180,"outputTokens":350,"cachedReadTokens":900,
                "cachedWriteTokens":120,"thoughtTokens":200,"totalTokens":1550}})
    }

    #[test]
    fn an_ordered_terminal_report_keeps_cache_exclusive_usage_and_wall_time() {
        let mut tracker = TurnTracker::default();
        start(&mut tracker);
        tracker.observe(TURN_STATE_METHOD, &end(), "s");
        assert_eq!(
            tracker.metrics().unwrap().usage.as_ref().unwrap(),
            &end()["usage"]
        );
        assert_eq!(tracker.metrics().unwrap().duration_ms, Some(4200));
    }

    #[test]
    fn aliases_other_sessions_and_unopened_ends_do_not_count() {
        let mut tracker = TurnTracker::default();
        tracker.observe(TURN_STATE_METHOD, &end(), "s");
        tracker.observe(
            TURN_STATE_METHOD,
            &json!({"sessionId":"other", "running":true}),
            "s",
        );
        tracker.observe(
            "$/zcode/turnState",
            &json!({"sessionId":"s", "running":true}),
            "s",
        );
        tracker.observe(TURN_STATE_METHOD, &end(), "s");
        assert!(tracker.metrics().is_none());
        start(&mut tracker);
        tracker.observe("$/zcode/turnState", &end(), "s");
        assert!(tracker.metrics().is_none());
        tracker.observe(TURN_STATE_METHOD, &end(), "other");
        assert!(tracker.metrics().is_none());
    }

    #[test]
    fn a_repeated_end_counts_once_and_each_further_window_adds_its_report() {
        let mut tracker = TurnTracker::default();
        start(&mut tracker);
        tracker.observe(TURN_STATE_METHOD, &end(), "s");
        let mut second = end();
        second["usage"]["inputTokens"] = json!(9999);
        second["turnMs"] = json!(1700);
        // The deprecated alias repeats the same transition, and an end with no
        // running report before it closes no window: neither counts again.
        tracker.observe("$/zcode/turnState", &second, "s");
        tracker.observe(TURN_STATE_METHOD, &second, "s");
        assert_eq!(
            tracker.metrics().unwrap().usage.as_ref().unwrap(),
            &end()["usage"]
        );
        assert_eq!(tracker.metrics().unwrap().duration_ms, Some(4200));
        // A second window (the next `/auto` round, a sandbox continuation) is
        // another backend turn with its own report. It adds up, and the clock
        // goes back to MaxCode's measurement of the whole prompt.
        start(&mut tracker);
        tracker.observe(TURN_STATE_METHOD, &second, "s");
        assert_eq!(
            tracker.metrics().unwrap().usage.as_ref().unwrap(),
            &json!({"inputTokens":10179,"outputTokens":700,"cachedReadTokens":1800,
                "cachedWriteTokens":240,"totalTokens":3100,"thoughtTokens":400})
        );
        assert_eq!(tracker.metrics().unwrap().duration_ms, None);
        let next = TurnTracker::default();
        assert!(
            next.metrics().is_none(),
            "a cancelled or rejected next prompt inherits nothing"
        );
    }

    #[test]
    fn a_window_without_a_report_still_hands_the_clock_back_to_maxcode() {
        // A compaction the prompt waited behind settles its busy window bare;
        // the prompt's own round follows with the real report.
        let mut tracker = TurnTracker::default();
        start(&mut tracker);
        tracker.observe(
            TURN_STATE_METHOD,
            &json!({"sessionId":"s","running":false}),
            "s",
        );
        start(&mut tracker);
        tracker.observe(TURN_STATE_METHOD, &end(), "s");
        assert_eq!(
            tracker.metrics().unwrap().usage.as_ref().unwrap(),
            &end()["usage"]
        );
        assert_eq!(tracker.metrics().unwrap().duration_ms, None);
    }

    #[test]
    fn a_total_that_no_longer_fits_drops_the_usage_for_good() {
        let window = |tracker: &mut TurnTracker, input: u64| {
            start(tracker);
            tracker.observe(
                TURN_STATE_METHOD,
                &json!({"sessionId":"s","running":false,"usage":{"inputTokens":input}}),
                "s",
            );
        };
        let mut tracker = TurnTracker::default();
        window(&mut tracker, u64::MAX - 1);
        window(&mut tracker, 2);
        assert_eq!(tracker.metrics().unwrap().usage, None);
        window(&mut tracker, 5);
        assert_eq!(
            tracker.metrics().unwrap().usage,
            None,
            "a later window does not stand in for the whole prompt"
        );
    }

    #[test]
    fn absent_usage_does_not_fabricate_zero_counters() {
        let mut tracker = TurnTracker::default();
        start(&mut tracker);
        tracker.observe(
            TURN_STATE_METHOD,
            &json!({"sessionId":"s","running":false}),
            "s",
        );
        assert_eq!(tracker.metrics(), Some(&TurnMetrics::default()));
    }

    #[test]
    fn malformed_counters_do_not_discard_a_valid_independent_clock() {
        for usage in [
            json!({"inputTokens":-1}),
            json!({"outputTokens":"3"}),
            json!({"inputTokens":1.5}),
            json!({"inputTokens":u64::MAX,"outputTokens":1}),
            json!({"totalTokens":10}),
            json!(null),
        ] {
            let mut tracker = TurnTracker::default();
            start(&mut tracker);
            tracker.observe(
                TURN_STATE_METHOD,
                &json!({"sessionId":"s","running":false,"usage":usage,"turnMs":0}),
                "s",
            );
            assert_eq!(tracker.metrics().unwrap().usage, None);
            assert_eq!(tracker.metrics().unwrap().duration_ms, Some(0));
        }
    }

    #[test]
    fn partial_usage_and_invalid_duration_remain_independent() {
        let mut tracker = TurnTracker::default();
        start(&mut tracker);
        tracker.observe(TURN_STATE_METHOD, &json!({"sessionId":"s","running":false,"usage":{"cachedReadTokens":42,"cachedWriteTokens":null,"other":"ignored"},"turnMs":-5}), "s");
        assert_eq!(
            tracker.metrics().unwrap().usage,
            Some(json!({"cachedReadTokens":42}))
        );
        assert_eq!(tracker.metrics().unwrap().duration_ms, None);
    }

    #[test]
    fn one_turn_end_retains_fallbacks_and_replaces_counters_instead_of_adding() {
        let mut payload = json!({"stopReason":"cancelled","model":"glm-test","durationMs":9999});
        TurnMetrics::default().apply_to(&mut payload);
        assert_eq!(payload["durationMs"], 9999);
        assert!(payload.get("usage").is_none());
        let metrics = TurnMetrics {
            usage: Some(end()["usage"].clone()),
            duration_ms: Some(4200),
        };
        metrics.apply_to(&mut payload);
        metrics.apply_to(&mut payload);
        assert_eq!(payload["usage"], end()["usage"]);
        assert_eq!(payload["durationMs"], 4200);
        assert_eq!(payload["stopReason"], "cancelled");
        assert_eq!(payload["model"], "glm-test");
    }
}
