//! What answers at once while an agent starts slowly (docs/extension.md section 7.1). Part of the
//! timing binary `host/tests/timing.rs`: its limits measure the host and not the other tests.
use super::driven::*;
use serde_json::{Value, json};
use std::{thread, time::Duration};

const SECOND: Duration = Duration::from_secs(1);
/// What a command may take that no agent answers.
const AT_ONCE: Duration = Duration::from_millis(500);

#[test]
fn while_a_start_waits_9_seconds_a_stop_of_another_session_and_a_read_answer_at_once() {
    let _serial = crate::serial();
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"expect": "user"}, {"sleep": 60_000}]));
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    rig.slow("codex", "app-server", 9);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        start_params(&workspace, "claude-code", "g-other"),
    );
    let other = started["session"].as_i64().unwrap();
    // The start of the `client` process itself is not what is measured.
    let mut second = rig.client();
    second.ok("journal.status", json!({}));
    let slow = aside(
        &rig,
        "session.start",
        start_params(&workspace, "codex", "g-slow"),
    );
    thread::sleep(SECOND);
    // On one connection, one after the other, as the window sends them.
    let (_, stop) = timed(
        &mut client,
        "session.stop",
        json!({"session": other, "change": "g-stop"}),
    );
    let (_, read) = timed(&mut client, "session.show", json!({"session": other}));
    // And on another one, open since before the start.
    let (_, elsewhere) = timed(&mut second, "journal.status", json!({}));
    assert!(!slow.is_finished(), "the start still waits");
    let (answer, took) = slow.join().unwrap();
    for (what, time) in [("stop", stop), ("read", read), ("other read", elsewhere)] {
        assert!(time < AT_ONCE, "the {what} took {time:?}");
    }
    assert!(took > 8 * SECOND, "{took:?}");
    let session = answer.unwrap()["session"].as_i64().unwrap();
    client.wait_state(session, "idle", 10 * SECOND);
}

/// A stop of the session that starts ends it at once; what waited behind the start is refused and
/// starts nothing again.
#[test]
fn a_stop_ends_the_codex_session_that_starts_and_what_waited_behind_the_start() {
    let _serial = crate::serial();
    let mut rig = Rig::new();
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    rig.slow("codex", "app-server", 9);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let start = aside(
        &rig,
        "session.start",
        start_params(&workspace, "codex", "e-start"),
    );
    let session = starting(&mut client, &workspace, "codex");
    let send = aside(
        &rig,
        "session.send",
        json!({"session": session, "text": "And this", "change": "e-send"}),
    );
    thread::sleep(AT_ONCE);
    let (stopped, took) = timed(
        &mut client,
        "session.stop",
        json!({"session": session, "change": "e-stop"}),
    );
    assert!(took < AT_ONCE, "the stop took {took:?}");
    assert_eq!(stopped["id"], json!(session));
    let shown = client.wait_state(session, "ended", 3 * SECOND);
    assert_eq!(shown["session"]["state"], "ended", "{shown}");
    assert_eq!(shown["session"]["process"]["error"], Value::Null, "{shown}");
    for (what, asked) in [("start", start), ("send", send)] {
        let (answer, _) = asked.join().unwrap();
        let error = answer.expect_err(what);
        assert_eq!(code(&error), "session.refused.stopped", "{what}: {error}");
    }
    thread::sleep(SECOND);
    assert_eq!(client.process_state(session), "ended", "nothing resumed it");
    let events = client.events(&workspace);
    let phases: Vec<&str> = events
        .iter()
        .filter(|e| e["kind"] == "session")
        .filter_map(|e| e["detail"]["phase"].as_str())
        .collect();
    assert_eq!(phases, ["start", "stop", "end"], "{events:?}");
}

#[test]
fn a_stop_ends_the_claude_code_session_that_starts() {
    let _serial = crate::serial();
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
    rig.slow("claude", "-p", 9);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (started, _) = timed(
        &mut client,
        "session.start",
        start_params(&workspace, "claude-code", "c-start"),
    );
    let session = started["session"].as_i64().unwrap();
    assert_eq!(client.process_state(session), "starting");
    let (_, took) = timed(
        &mut client,
        "session.stop",
        json!({"session": session, "change": "c-stop"}),
    );
    assert!(took < AT_ONCE, "the stop took {took:?}");
    let shown = client.wait_state(session, "ended", 3 * SECOND);
    assert_eq!(shown["session"]["process"]["error"], Value::Null, "{shown}");
}
