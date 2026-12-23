//! The process record of an attached Codex session (docs/extension.md sections 3.1, 7.4 and
//! 11.6): `process { mode direct, cwd, pid null, turn, state, paused, tools all ask, model,
//! started, ended, exit null, error }`, its state from the daemon's thread status and LEMON's
//! pause. One check per transition with the stand-in daemon: idle → running, running → waiting
//! and back for an approval and for a question, running → pausing (shown by session.show,
//! journal.session and journal.since), pausing → paused, paused → running, running → idle, and
//! ended when the thread is closed, when it is not loaded any more and when the daemon is gone.
use super::codex_daemon::{Daemon, SECOND, THREAD, attach, pending_approval, pending_questions};
use crate::support::*;
use serde_json::{Value, json};

const COMMAND: &str = "item/commandExecution/requestApproval";
const USER_INPUT: &str = "item/tool/requestUserInput";

fn process(client: &mut Client, session: i64) -> Value {
    client.show(session)["session"]["process"].clone()
}

/// Waits until the process state is `state` and returns the session record.
fn session_in(client: &mut Client, session: i64, state: &str) -> Value {
    client.wait_state(session, state, 10 * SECOND)["session"].clone()
}

fn session_events(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    client
        .events(workspace)
        .into_iter()
        .filter(|e| e["session"] == json!(session))
        .collect()
}

fn phases(client: &mut Client, workspace: &str, session: i64) -> Vec<String> {
    session_events(client, workspace, session)
        .iter()
        .filter(|e| e["kind"] == "session")
        .filter_map(|e| e["detail"]["phase"].as_str().map(str::to_owned))
        .collect()
}

/// The newest `seq` of the workspace's journal.
fn newest_seq(client: &mut Client, workspace: &str) -> i64 {
    let mut after = 0;
    loop {
        let page = client.ok(
            "journal.since",
            json!({"workspace": workspace, "after": after, "limit": 1000}),
        );
        let last = page["last"].as_i64().unwrap_or(after);
        if last == after {
            return after;
        }
        after = last;
    }
}

fn command(rig: &Rig, turn: &str, item: &str, script: &str) -> Value {
    json!({"threadId": THREAD, "turnId": turn, "itemId": item, "startedAtMs": 1,
           "environmentId": "local", "command": format!("/usr/bin/zsh -lc '{script}'"),
           "cwd": rig.repo, "commandActions": [{"type": "unknown", "command": script}],
           "availableDecisions": ["accept", "cancel"], "reason": null})
}

/// Attached, idle, then running the turn `turn`.
fn running(rig: &mut Rig, turn: &str) -> (Client, Daemon, String, i64) {
    let (mut client, daemon, workspace, session) = attach(rig);
    daemon.turn_started(turn);
    session_in(&mut client, session, "running");
    (client, daemon, workspace, session)
}

/// Running `turn` with a command item, then paused during it: pausing.
fn pausing(rig: &mut Rig, turn: &str) -> (Client, Daemon, String, i64) {
    let (mut client, daemon, workspace, session) = running(rig, turn);
    daemon.command_started(turn, "item-pause", "cargo build");
    wait_for(10 * SECOND, "the host to see the item", || {
        session_events(&mut client, &workspace, session)
            .iter()
            .any(|e| e["kind"] == "command")
            .then_some(())
    });
    client.ok(
        "session.pause",
        json!({"session": session, "change": format!("{turn}-pause")}),
    );
    (client, daemon, workspace, session)
}

#[test]
fn p1_idle_to_running_when_the_thread_starts_a_turn_with_the_attached_process_record() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    let idle = session_in(&mut client, session, "idle");
    let record = &idle["process"];
    assert_eq!(record["mode"], "direct", "{record}");
    assert_eq!(record["cwd"], json!(rig.repo), "{record}");
    assert_eq!(record["pid"], Value::Null, "{record}");
    assert_eq!(record["turn"], Value::Null, "{record}");
    assert_eq!(record["paused"], false, "{record}");
    assert_eq!(
        record["tools"],
        json!({"edit": "ask", "bash": "ask", "web": "ask"}),
        "{record}"
    );
    assert_eq!(record["model"], "gpt-6.3-astra", "{record}");
    assert!(record["started"].as_i64().unwrap() > 0, "{record}");
    assert_eq!(record["ended"], Value::Null, "{record}");
    assert_eq!(record["exit"], Value::Null, "{record}");
    assert_eq!(record["error"], Value::Null, "{record}");
    assert_eq!(idle["state"], "idle", "{idle}");
    daemon.turn_started("turn-p1");
    let shown = session_in(&mut client, session, "running");
    assert_eq!(shown["process"]["turn"], "turn-p1", "{shown}");
    assert_eq!(shown["state"], "running", "{shown}");
    let listed = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    assert_eq!(listed["session"]["process"]["state"], "running", "{listed}");
    assert!(rig.agent_pids().is_empty(), "no process of LEMON's");
}

#[test]
fn p2_running_to_waiting_while_an_approval_is_pending_and_back_after_the_decision() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = running(&mut rig, "turn-p2");
    daemon.request(
        &json!(20),
        COMMAND,
        &command(&rig, "turn-p2", "item-p2", "npm install left-pad"),
    );
    let approval = pending_approval(&mut client, session);
    let waiting = session_in(&mut client, session, "waiting");
    assert_eq!(waiting["state"], "running", "{waiting}");
    assert_eq!(waiting["process"]["turn"], "turn-p2", "{waiting}");
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "p2-allow"}),
    );
    assert_eq!(daemon.answer(&json!(20)), json!({"decision": "accept"}));
    session_in(&mut client, session, "running");
}

#[test]
fn p3_running_to_waiting_while_a_question_is_pending_and_back_after_the_answer() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = running(&mut rig, "turn-p3");
    daemon.request(
        &json!(30),
        USER_INPUT,
        &json!({"threadId": THREAD, "turnId": "turn-p3", "itemId": "item-p3",
                "isBlocking": true, "questions": [
                {"id": "db", "header": "Database", "question": "Which database?",
                 "isOther": false, "isSecret": false,
                 "options": [{"label": "SQLite", "description": "A file"}]}]}),
    );
    let asked = pending_questions(&mut client, session, 1);
    session_in(&mut client, session, "waiting");
    client.ok(
        "question.answer",
        json!({"question": asked[0]["id"], "option": 0, "change": "p3-answer"}),
    );
    assert_eq!(
        daemon.answer(&json!(30)),
        json!({"answers": {"db": {"answers": ["SQLite"]}}})
    );
    session_in(&mut client, session, "running");
}

#[test]
fn p4_running_to_pausing_shown_by_the_session_the_session_window_and_journal_since() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = running(&mut rig, "turn-p4");
    daemon.command_started("turn-p4", "item-p4", "cargo build");
    wait_for(10 * SECOND, "the host to see the item", || {
        session_events(&mut client, &workspace, session)
            .iter()
            .any(|e| e["kind"] == "command")
            .then_some(())
    });
    let before = newest_seq(&mut client, &workspace);
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "p4-pause"}),
    );
    assert_eq!(paused["process"]["state"], "pausing", "{paused}");
    assert_eq!(paused["process"]["paused"], false, "{paused}");
    assert_eq!(paused["state"], "running", "{paused}");
    assert_eq!(process(&mut client, session)["state"], "pausing");
    let window = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    assert_eq!(window["session"]["process"]["state"], "pausing", "{window}");
    let since = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": before, "limit": 1000}),
    );
    let changed = since["sessions"]
        .as_array()
        .and_then(|all| all.iter().find(|s| s["id"] == json!(session)).cloned())
        .unwrap_or_else(|| panic!("journal.since names the session: {since}"));
    assert_eq!(changed["process"]["state"], "pausing", "{changed}");
    assert!(daemon.received("turn/interrupt").is_empty());
}

#[test]
fn p5_pausing_to_paused_when_the_interrupted_turn_completes() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = pausing(&mut rig, "turn-p5");
    session_in(&mut client, session, "pausing");
    daemon.command_completed("turn-p5", "item-pause", "cargo build");
    daemon.wait_received("turn/interrupt", 1);
    assert_eq!(process(&mut client, session)["state"], "pausing");
    daemon.turn_completed("turn-p5", "interrupted");
    let paused = session_in(&mut client, session, "paused");
    assert_eq!(paused["process"]["paused"], true, "{paused}");
    assert_eq!(paused["process"]["turn"], Value::Null, "{paused}");
    assert_eq!(paused["state"], "paused", "{paused}");
    assert!(phases(&mut client, &workspace, session).contains(&"paused".to_owned()));
}

#[test]
fn p6_paused_to_running_when_continue_starts_a_turn() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    client.ok(
        "session.pause",
        json!({"session": session, "change": "p6-pause"}),
    );
    session_in(&mut client, session, "paused");
    client.ok(
        "session.continue",
        json!({"session": session, "change": "p6-continue"}),
    );
    daemon.wait_received("turn/start", 1);
    let continued = session_in(&mut client, session, "running");
    assert_eq!(continued["process"]["paused"], false, "{continued}");
    daemon.turn_started("turn-p6");
    let shown = wait_for(10 * SECOND, "the started turn", || {
        let record = process(&mut client, session);
        (record["turn"] == "turn-p6").then_some(record)
    });
    assert_eq!(shown["state"], "running", "{shown}");
    let seen = phases(&mut client, &workspace, session);
    assert!(seen.contains(&"resumed".to_owned()), "{seen:?}");
}

#[test]
fn p7_running_to_idle_when_the_turn_completes() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = running(&mut rig, "turn-p7");
    daemon.turn_completed("turn-p7", "completed");
    let idle = session_in(&mut client, session, "idle");
    assert_eq!(idle["process"]["turn"], Value::Null, "{idle}");
    assert_eq!(idle["state"], "idle", "{idle}");
}

/// The session's process ended, the session ended and observed, nothing of LEMON's to stop.
fn ended(client: &mut Client, session: i64) -> Value {
    let shown = session_in(client, session, "ended");
    let record = &shown["process"];
    assert!(record["ended"].as_i64().is_some(), "{record}");
    assert_eq!(record["exit"], Value::Null, "{record}");
    assert_eq!(record["pid"], Value::Null, "{record}");
    assert_eq!(shown["state"], "ended", "{shown}");
    assert_eq!(shown["control"], "observed", "{shown}");
    shown
}

#[test]
fn p8_ended_when_the_daemon_closes_the_thread() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = running(&mut rig, "turn-p8");
    daemon.push(&json!({"method": "thread/closed", "params": {"threadId": THREAD}}));
    ended(&mut client, session);
    assert!(rig.agent_pids().is_empty());
}

#[test]
fn p9_ended_when_the_thread_is_not_loaded_any_more() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.push(
        &json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
                        "status": {"type": "notLoaded"}}}),
    );
    ended(&mut client, session);
}

#[test]
fn p10_ended_when_the_daemon_is_gone() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = running(&mut rig, "turn-p10");
    daemon.vanish();
    ended(&mut client, session);
}

#[test]
fn p11_a_thread_in_system_error_shows_the_error_in_its_process_as_a_driven_session_does() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = running(&mut rig, "turn-p11");
    let before = newest_seq(&mut client, &workspace);
    daemon.push(
        &json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
                        "status": {"type": "systemError"}}}),
    );
    let failing = wait_for(10 * SECOND, "the error in the process record", || {
        let shown = client.show(session)["session"].clone();
        (!shown["process"]["error"].is_null()).then_some(shown)
    });
    let expected = json!({
        "code": "session.error.systemError",
        "args": {"tool": "Codex"},
        "text": "Codex reported a system error for this thread.",
    });
    // The state is the one of section 7.4: no turn runs, so the thread is idle, still attached.
    assert_eq!(failing["process"]["state"], "idle", "{failing}");
    assert_eq!(failing["process"]["error"], expected, "{failing}");
    assert_eq!(failing["process"]["turn"], Value::Null, "{failing}");
    assert_eq!(failing["process"]["ended"], Value::Null, "{failing}");
    assert_eq!(failing["process"]["exit"], Value::Null, "{failing}");
    assert_eq!(failing["state"], "idle", "{failing}");
    assert_eq!(failing["control"], "attached", "{failing}");
    let window = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    assert_eq!(window["session"]["process"]["error"], expected, "{window}");
    assert_eq!(window["session"]["process"]["state"], "idle", "{window}");
    let since = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": before, "limit": 1000}),
    );
    let changed = since["sessions"]
        .as_array()
        .and_then(|all| all.iter().find(|s| s["id"] == json!(session)).cloned())
        .unwrap_or_else(|| panic!("journal.since names the session: {since}"));
    assert_eq!(changed["process"]["error"], expected, "{changed}");
    assert_eq!(changed["process"]["state"], "idle", "{changed}");
    // The error belongs to the status: a new turn clears it.
    daemon.turn_started("turn-p11b");
    let again = session_in(&mut client, session, "running");
    assert_eq!(again["process"]["error"], Value::Null, "{again}");
    assert_eq!(again["process"]["turn"], "turn-p11b", "{again}");
}
