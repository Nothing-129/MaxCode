//! Check the actual connection, including response ordering and snapshots.
use super::*;

pub(super) async fn next_offer(c: &mut Client) -> String {
    loop {
        match c.next().await {
            AcpEvent::PromptSuggestion { text: Some(text) } => return text,
            AcpEvent::Error { message, .. } => panic!("{message}"),
            AcpEvent::ContentDelta { .. } | AcpEvent::TurnComplete { .. } => {
                panic!("a suggestion must not be a conversation turn")
            }
            _ => {}
        }
    }
}

#[tokio::test]
async fn prefers_native_predictions_and_samples_only_on_method_not_found() {
    for (sid, expected) in [("native-suggestions", "native next"), ("saved", "next")] {
        let tmp = tempfile::tempdir().unwrap();
        let mut c = Client::fake(tmp.path(), Some(sid)).await;
        assert_eq!(c.ready().await, sid);
        for number in 1..=2 {
            c.send("hello").await;
            c.turn("end_turn").await;
            assert_eq!(next_offer(&mut c).await, expected);
            let state = c.state.read().await;
            assert_eq!(state.turns_completed, number);
            assert!(!state.turn_in_flight);
            assert_eq!(
                state.to_snapshot().prompt_suggestion.as_deref(),
                Some(expected)
            );
        }
        let wire = c.wire();
        let count = |method: &str| wire.iter().filter(|f| f["method"] == method).count();
        assert_eq!(count("turn/start"), 2);
        assert_eq!(count("thread/fork"), 0);
        if sid == "native-suggestions" {
            assert_eq!(count("thread/prediction/request"), 2);
            assert_eq!(count("thread/sample"), 0);
        } else {
            assert_eq!(count("thread/prediction/request"), 1);
            assert_eq!(count("thread/sample"), 2);
            for (i, request) in wire
                .iter()
                .filter(|f| f["method"] == "thread/sample")
                .enumerate()
            {
                let params = &request["params"];
                assert_eq!(params["threadId"], sid);
                assert_eq!(params["expectedTurnId"], format!("t-{}", i + 1));
                assert_eq!(params["disableMcp"], true);
                assert!(params.get("model").is_none());
                assert!(!params["prompt"].as_str().unwrap().is_empty());
            }
        }
        c.close().await;
    }
}

#[tokio::test]
async fn late_samples_cannot_block_or_leak_into_a_new_turn_or_fork() {
    for fork in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut c = Client::fake(tmp.path(), Some("slow-suggestions")).await;
        c.ready().await;
        c.send("first").await;
        c.turn("end_turn").await;
        while !matches!(c.next().await, AcpEvent::NativeSessionTitle { title } if title == "sample started")
        {
        }
        timeout(Duration::from_secs(5), async {
            if fork {
                assert_eq!(c.fork(None).await.unwrap(), "child");
            }
            c.send("second").await;
            let events = c.turn("end_turn").await;
            assert!(!events.iter().any(|e| matches!(
                e,
                AcpEvent::PromptSuggestion { .. } | AcpEvent::Error { .. }
            )));
            assert_eq!(next_offer(&mut c).await, "next");
        })
        .await
        .expect("the user must never wait for the sample");
        let wire = c.wire();
        let sample = wire
            .iter()
            .find(|f| f["method"] == "thread/sample")
            .unwrap();
        let cancel = wire
            .iter()
            .find(|f| f["method"] == "thread/sample/cancel")
            .unwrap();
        assert_eq!(cancel["params"]["requestId"], sample["id"]);
        assert_eq!(
            c.state.read().await.prompt_suggestion.as_deref(),
            Some("next")
        );
        c.close().await;
    }
}

#[tokio::test]
async fn transient_native_errors_never_double_bill_and_missing_methods_are_cached() {
    for sid in ["transient-suggestions", "no-suggestions"] {
        let tmp = tempfile::tempdir().unwrap();
        let mut c = Client::fake(tmp.path(), Some(sid)).await;
        c.ready().await;
        c.send("first").await;
        c.turn("end_turn").await;
        loop {
            match c.next().await {
                AcpEvent::NativeSessionTitle { title } if title == "sample settled" => break,
                AcpEvent::Error { .. } | AcpEvent::PromptSuggestion { .. } => panic!(),
                _ => {}
            }
        }
        c.send("second").await;
        c.turn("end_turn").await;
        if sid == "transient-suggestions" {
            assert_eq!(next_offer(&mut c).await, "native next");
        } else {
            c.fork(None).await.unwrap();
        }
        let wire = c.wire();
        let count = |method: &str| wire.iter().filter(|f| f["method"] == method).count();
        if sid == "transient-suggestions" {
            assert_eq!(count("thread/prediction/request"), 2);
            assert_eq!(count("thread/sample"), 0);
        } else {
            assert_eq!(count("thread/prediction/request"), 1);
            assert_eq!(count("thread/sample"), 1);
        }
        c.close().await;
    }
}

#[tokio::test]
async fn expired_sample_is_cancelled_even_when_idle() {
    let tmp = tempfile::tempdir().unwrap();
    let mut c = Client::fake(tmp.path(), Some("expired-suggestions")).await;
    c.ready().await;
    c.send("first").await;
    c.turn("end_turn").await;
    while !matches!(c.next().await, AcpEvent::NativeSessionTitle { title } if title == "sample started")
    {
    }
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(22)).await;
    tokio::time::resume();
    loop {
        match c.next().await {
            AcpEvent::NativeSessionTitle { title } if title == "sample cancelled" => break,
            AcpEvent::Error { .. } | AcpEvent::PromptSuggestion { .. } => panic!(),
            _ => {}
        }
    }
    assert!(c.state.read().await.prompt_suggestion.is_none());
    c.send("second").await;
    c.turn("end_turn").await;
    assert_eq!(next_offer(&mut c).await, "next");
    c.close().await;
}

#[tokio::test]
async fn unavailable_or_invalid_predictions_are_quiet_and_do_not_disable_later_turns() {
    let tmp = tempfile::tempdir().unwrap();
    let mut c = Client::fake(tmp.path(), Some("invalid-suggestions")).await;
    c.ready().await;
    for n in 1..=8 {
        c.send("hello").await;
        c.turn("end_turn").await;
        let mut offers = vec![];
        loop {
            match c.next().await {
                AcpEvent::NativeSessionTitle { title } if title == "sample settled" => break,
                AcpEvent::Error { message, .. } => panic!("{message}"),
                AcpEvent::PromptSuggestion { text } => offers.push(text.unwrap()),
                _ => {}
            }
        }
        if n < 8 {
            assert!(offers.is_empty());
            assert!(c.state.read().await.prompt_suggestion.is_none());
        } else {
            assert_eq!(offers, ["再跑一次测试"]);
        }
    }
    c.close().await;
}

#[tokio::test]
async fn opt_out_unattended_sessions_and_unfinished_turns_never_predict() {
    for (owner, enabled) in [
        ("web", false),
        ("automation", true),
        ("chat_channel:test", true),
        ("web", true),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let binary = Client::fixture_binary(tmp.path());
        let mut c = Client::launch_for(tmp.path(), &binary, None, "{}", owner, enabled).await;
        c.ready().await;
        if owner == "web" && enabled {
            c.send("failed").await;
            c.turn("auth_required").await;
            c.send("/compact").await;
            c.turn("end_turn").await;
            c.send("/goal run checks").await;
            c.turn("end_turn").await;
        } else {
            c.send("hello").await;
            c.turn("end_turn").await;
        }
        // Acknowledgement of a later command gives us a deterministic barrier.
        c.fork(None).await.unwrap();
        assert!(!c
            .wire()
            .iter()
            .any(|f| f["method"] == "thread/prediction/request" || f["method"] == "thread/sample"));
        c.close().await;
    }
}
