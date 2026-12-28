//! The wait after a steered Claude Code result (docs/extension.md sections 3.1 and 7.1): a result
//! that may be followed by a queued turn is held for 1.5 s, and no command may be undone or
//! ended by that wait. A message, a pause, an interrupt or a stop inside the window acts on the
//! session as it is: a message keeps the episode it starts running until its own result, and the
//! others settle the held result at once, with no control request for a turn that is over.
use super::support::*;
use serde_json::{Value, json};
use std::{fs, path::PathBuf, thread, time::Duration};

const SECOND: Duration = Duration::from_secs(1);
/// How long after a steered result a command comes (the wait holds the result for 1.5 s).
const INSIDE_MS: i64 = 1300;
/// When the stand-in's next turn begins after the result: after the wait ran out.
const LATE_INIT_MS: u64 = 1800;

/// A command step that holds its turn until the test opens the gate.
struct Hold {
    step: Value,
    gate: PathBuf,
    started: PathBuf,
}

impl Hold {
    fn new(rig: &Rig, label: &str) -> Hold {
        let gate = rig.dir.path().join(format!("{label}.gate"));
        let started = rig.dir.path().join(format!("{label}.started"));
        let command = format!(
            "touch '{}'; while [ ! -e '{}' ]; do sleep 0.05; done",
            started.display(),
            gate.display()
        );
        Hold {
            step: json!({"run": command}),
            gate,
            started,
        }
    }

    fn wait_started(&self) {
        wait_for(10 * SECOND, "the held command to start", || {
            self.started.exists().then_some(())
        });
    }

    fn open(&self) {
        fs::write(&self.gate, "").unwrap();
    }
}

fn now_ms() -> i64 {
    lemonade_host::standin::now_ms()
}

fn sleep_until(at: i64) {
    let left = at - now_ms();
    if left > 0 {
        thread::sleep(Duration::from_millis(u64::try_from(left).unwrap_or(0)));
    }
}

fn episodes(client: &mut Client, session: i64) -> Vec<Value> {
    client.show(session)["episodes"].as_array().unwrap().clone()
}

fn events_of(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    let shown = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session, "limit": 500}),
    );
    shown["events"].as_array().unwrap().clone()
}

/// The time of the message with the given text, once the journal has it.
fn message_at(client: &mut Client, workspace: &str, session: i64, text: &str) -> i64 {
    wait_for(10 * SECOND, "the message", || {
        events_of(client, workspace, session)
            .iter()
            .find(|e| e["kind"] == "message" && e["detail"]["text"] == text)
            .and_then(|e| e["at"].as_i64())
    })
}

/// The newest episode runs: not ended, started by a message sent with this "via".
fn assert_running(client: &mut Client, session: i64, via: &str, number: usize) {
    let all = episodes(client, session);
    assert_eq!(all.len(), number, "{all:?}");
    let episode = all.last().unwrap();
    assert_eq!(episode["state"], "running", "{all:?}");
    assert_eq!(episode["ended"], Value::Null, "{all:?}");
    assert_eq!(episode["via"], via, "{all:?}");
    let shown = client.show(session);
    assert_eq!(shown["session"]["state"], "running", "{shown}");
}

/// The newest episode ended with this state at the turn's final message or later.
fn assert_ended_at(
    client: &mut Client,
    workspace: &str,
    session: i64,
    state: &str,
    final_text: &str,
) {
    let episode = episodes(client, session).pop().unwrap();
    assert_eq!(episode["state"], state, "{episode}");
    let ended = episode["ended"].as_i64().expect("ended is set");
    let at = message_at(client, workspace, session, final_text);
    assert!(
        ended >= at,
        "the episode ended at {ended}, before the result at {at}: {episode}"
    );
}

/// Control requests the stand-in read from its stdin.
fn control_requests(rig: &Rig) -> Vec<Value> {
    rig.traffic("in")
        .into_iter()
        .filter(|m| m["type"] == "control_request")
        .collect()
}

/// A session whose first turn was steered and ended with "Done.": the result is held back for
/// 1.5 s. Returns the client, the workspace, the session and the time of the result. The steps
/// in "after" follow the result in the stand-in's scenario.
fn steered_result(rig: &mut Rig, after: Value) -> (Client, String, i64, i64) {
    let mut steps = vec![
        json!({"expect": "user"}),
        json!({"text": "Starting."}),
        json!({"expect": "steer"}),
        json!({"text": "Steered."}),
        json!({"result": "Done."}),
    ];
    steps.extend(after.as_array().unwrap().iter().cloned());
    rig.scenario("claude", Value::Array(steps));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Begin", "change": "s-start"}),
    );
    let session = started["session"].as_i64().unwrap();
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Change course", "change": "s-steer"}),
    );
    assert_eq!(sent["delivered"], "steer", "{sent}");
    let at = message_at(&mut client, &workspace, session, "Done.");
    (client, workspace, session, at)
}

#[test]
fn s1_a_message_inside_the_wait_keeps_its_episode_running_until_its_own_result() {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "late");
    // The agent starts the turn of the new message after the 1.5 s wait ran out.
    let (mut client, workspace, session, result_at) = steered_result(
        &mut rig,
        json!([
            {"sleep": LATE_INIT_MS}, {"expect": "user"}, {"text": "Reply."}, hold.step.clone(),
            {"result": "Second."}
        ]),
    );
    sleep_until(result_at + INSIDE_MS);
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "One more thing", "change": "s-late"}),
    );
    assert_eq!(sent["delivered"], "steer", "{sent}");
    hold.wait_started();
    // The wait of the first result ran out meanwhile; the new turn's episode still runs.
    assert!(now_ms() > result_at + 1500, "the wait did not run out");
    assert_running(&mut client, session, "steer", 3);
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at(&mut client, &workspace, session, "done", "Second.");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "s-stop"}),
    );
}

#[test]
fn s2_a_pause_inside_the_wait_ends_paused_at_once_without_a_control_request() {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "pause");
    let (mut client, workspace, session, result_at) = steered_result(
        &mut rig,
        json!([{"expect": "user"}, {"text": "Continuing."}, hold.step.clone(), {"result": "Continued."}]),
    );
    sleep_until(result_at + INSIDE_MS);
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "s-pause"}),
    );
    assert_eq!(paused["process"]["state"], "paused", "{paused}");
    assert_ended_at(&mut client, &workspace, session, "done", "Done.");
    // The wait would have run out by now: nothing changes.
    sleep_until(result_at + 1900);
    let shown = client.show(session);
    assert_eq!(shown["session"]["process"]["state"], "paused", "{shown}");
    assert_eq!(shown["session"]["process"]["error"], Value::Null, "{shown}");
    assert_ended_at(&mut client, &workspace, session, "done", "Done.");
    assert!(
        control_requests(&rig).is_empty(),
        "an interrupt went to an idle agent: {:?}",
        control_requests(&rig)
    );
    // The session continues from the pause.
    client.ok(
        "session.continue",
        json!({"session": session, "change": "s-continue"}),
    );
    hold.wait_started();
    assert_running(&mut client, session, "resume", 3);
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at(&mut client, &workspace, session, "done", "Continued.");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "s-stop"}),
    );
}

#[test]
fn s3_an_interrupt_inside_the_wait_ends_idle_at_once_without_a_control_request() {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "interrupt");
    let (mut client, workspace, session, result_at) = steered_result(
        &mut rig,
        json!([{"expect": "user"}, {"text": "Again."}, hold.step.clone(), {"result": "Again done."}]),
    );
    sleep_until(result_at + INSIDE_MS);
    let interrupted = client.ok(
        "session.interrupt",
        json!({"session": session, "change": "s-interrupt"}),
    );
    assert_eq!(interrupted["process"]["state"], "idle", "{interrupted}");
    // The turn had ended before the interrupt: its episode is done, not interrupted.
    assert_ended_at(&mut client, &workspace, session, "done", "Done.");
    sleep_until(result_at + 1900);
    let shown = client.show(session);
    assert_eq!(shown["session"]["process"]["state"], "idle", "{shown}");
    assert_eq!(shown["session"]["process"]["error"], Value::Null, "{shown}");
    assert_ended_at(&mut client, &workspace, session, "done", "Done.");
    assert!(
        control_requests(&rig).is_empty(),
        "an interrupt went to an idle agent: {:?}",
        control_requests(&rig)
    );
    // The session takes the next message as a turn of its own.
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go again", "change": "s-again"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    hold.wait_started();
    assert_running(&mut client, session, "lemon", 3);
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at(&mut client, &workspace, session, "done", "Again done.");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "s-stop"}),
    );
}

#[test]
fn s4_a_stop_inside_the_wait_ends_the_session_without_a_control_request() {
    let mut rig = Rig::new();
    let (mut client, workspace, session, result_at) = steered_result(&mut rig, json!([]));
    sleep_until(result_at + INSIDE_MS);
    client.ok(
        "session.stop",
        json!({"session": session, "change": "s-stop"}),
    );
    let ended = client.wait_state(session, "ended", 12 * SECOND);
    assert_eq!(ended["session"]["process"]["error"], Value::Null, "{ended}");
    assert_ended_at(&mut client, &workspace, session, "done", "Done.");
    assert!(
        control_requests(&rig).is_empty(),
        "an interrupt went to an idle agent: {:?}",
        control_requests(&rig)
    );
}
