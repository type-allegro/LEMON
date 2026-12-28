//! The episode of a driven turn stays running until the turn ends (docs/extension.md sections
//! 3.1 and 7.1): the episodes of every path that starts a turn (a send to an idle session, a
//! steer, a continue after a pause, a resume, a turn after an interrupt) are running while their
//! turn runs, and then done or interrupted with their end at the turn's result.
use super::support::*;
use serde_json::{Value, json};
use std::{fs, path::PathBuf, time::Duration};

const SECOND: Duration = Duration::from_secs(1);

fn name(tool: &str) -> &'static str {
    if tool == "codex" { "codex" } else { "claude" }
}

/// A command step that holds its turn until the test opens the gate; `started` appears when
/// the command runs.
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

    /// Waits until the held command runs: the turn is in progress.
    fn wait_started(&self) {
        wait_for(10 * SECOND, "the held command to start", || {
            self.started.exists().then_some(())
        });
    }

    fn open(&self) {
        fs::write(&self.gate, "").unwrap();
    }

    fn reset(&self) {
        let _ = fs::remove_file(&self.gate);
        let _ = fs::remove_file(&self.started);
    }
}

fn start(client: &mut Client, workspace: &str, tool: &str, prompt: &str) -> i64 {
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": prompt, "change": "e-start"}),
    );
    started["session"].as_i64().unwrap()
}

fn episodes(client: &mut Client, session: i64) -> Vec<Value> {
    client.show(session)["episodes"].as_array().unwrap().clone()
}

/// The newest episode of a session.
fn newest(client: &mut Client, session: i64) -> Value {
    episodes(client, session).pop().unwrap()
}

/// The newest episode is running: not ended, and its turn's events came after its start.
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

/// The newest episode ended with `state` at the turn's final message or later, and not at its
/// start.
fn assert_ended_at_the_result(
    client: &mut Client,
    workspace: &str,
    session: i64,
    state: &str,
    final_text: Option<&str>,
) {
    let episode = newest(client, session);
    assert_eq!(episode["state"], state, "{episode}");
    let ended = episode["ended"].as_i64().expect("ended is set");
    assert!(ended > episode["started"].as_i64().unwrap(), "{episode}");
    if let Some(text) = final_text {
        let events = events_of(client, workspace, session);
        let message = events
            .iter()
            .find(|e| {
                e["episode"] == episode["id"]
                    && e["kind"] == "message"
                    && e["detail"]["text"] == text
            })
            .unwrap_or_else(|| panic!("no message {text}: {events:?}"));
        assert!(
            ended >= message["at"].as_i64().unwrap(),
            "ended {ended} before the result {message}"
        );
    }
}

/// The events of a session with their episodes (`journal.session`: contract 2 events, whose
/// `episode` is the episode of section 3.1).
fn events_of(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    let shown = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session, "limit": 500}),
    );
    shown["events"].as_array().unwrap().clone()
}

/// A message of the newest episode is in the journal while the episode runs.
fn wait_for_message(client: &mut Client, workspace: &str, session: i64, text: &str) {
    wait_for(10 * SECOND, "the message", || {
        let episode = newest(client, session);
        events_of(client, workspace, session)
            .iter()
            .any(|e| {
                e["episode"] == episode["id"]
                    && e["kind"] == "message"
                    && e["detail"]["text"] == text
            })
            .then_some(())
    });
}

fn stop(client: &mut Client, session: i64) {
    client.ok(
        "session.stop",
        json!({"session": session, "change": "e-stop"}),
    );
}

/// A send to an idle session: its episode runs until the turn's result (Claude Code user line,
/// Codex `turn/start`).
fn send_to_an_idle_session(tool: &str) {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "idle-send");
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"}, {"result": "First."},
            {"expect": "user"}, {"text": "Working."}, hold.step.clone(), {"result": "Second."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, tool, "First turn");
    client.wait_state(session, "idle", 10 * SECOND);
    let first = newest(&mut client, session);
    assert_eq!(first["state"], "done", "{first}");
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Second turn", "change": "e-send"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    hold.wait_started();
    wait_for_message(&mut client, &workspace, session, "Working.");
    assert_running(&mut client, session, "lemon", 2);
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "done", Some("Second."));
    stop(&mut client, session);
}

#[test]
fn e1_claude_code_the_episode_of_a_send_to_an_idle_session_runs_until_the_result() {
    send_to_an_idle_session("claude-code");
}

#[test]
fn e1_codex_the_episode_of_a_turn_start_to_an_idle_session_runs_until_the_result() {
    send_to_an_idle_session("codex");
}

/// A steer during a running turn: the first episode ends at the steer, the steer's episode runs
/// until the result.
fn steer_a_running_turn(tool: &str) {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "steer");
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"}, {"text": "Starting."},
            {"expect": "steer"}, {"text": "Steered."}, hold.step.clone(), {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, tool, "Begin");
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Change course", "change": "e-steer"}),
    );
    assert_eq!(sent["delivered"], "steer", "{sent}");
    hold.wait_started();
    wait_for_message(&mut client, &workspace, session, "Steered.");
    assert_running(&mut client, session, "steer", 2);
    let all = episodes(&mut client, session);
    assert_eq!(all[0]["state"], "done", "{all:?}");
    assert_eq!(all[0]["ended"], all[1]["started"], "{all:?}");
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "done", Some("Done."));
    stop(&mut client, session);
}

#[test]
fn e2_claude_code_the_episode_of_a_steer_runs_until_the_result() {
    steer_a_running_turn("claude-code");
}

#[test]
fn e2_codex_the_episode_of_a_steer_runs_until_the_result() {
    steer_a_running_turn("codex");
}

/// Pause of a running turn, then continue: the paused turn's episode is interrupted at the pause,
/// the continue's episode runs until the result.
fn pause_and_continue(tool: &str) {
    let mut rig = Rig::new();
    let first = Hold::new(&rig, "pause-first");
    let second = Hold::new(&rig, "pause-second");
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"}, first.step.clone(), {"sleep": 30_000}, {"result": "Not reached."},
            {"expect": "user"}, {"text": "Continuing."}, second.step.clone(), {"result": "Continued."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, tool, "Begin");
    first.wait_started();
    client.ok(
        "session.pause",
        json!({"session": session, "change": "e-pause"}),
    );
    // The pause waits for the running call; the turn goes on until then.
    assert_running(&mut client, session, "lemon", 1);
    first.open();
    client.wait_state(session, "paused", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "interrupted", None);
    client.ok(
        "session.continue",
        json!({"session": session, "change": "e-continue"}),
    );
    second.wait_started();
    wait_for_message(&mut client, &workspace, session, "Continuing.");
    assert_running(&mut client, session, "resume", 2);
    second.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "done", Some("Continued."));
    stop(&mut client, session);
}

#[test]
fn e3_claude_code_pause_interrupts_its_episode_and_a_continue_runs_until_the_result() {
    pause_and_continue("claude-code");
}

#[test]
fn e3_codex_pause_interrupts_its_episode_and_a_continue_runs_until_the_result() {
    pause_and_continue("codex");
}

/// A pause of an idle session holds it at once; a send then continues it.
fn send_to_a_session_paused_while_idle(tool: &str) {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "idle-pause");
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"}, {"result": "First."},
            {"expect": "user"}, {"text": "Working."}, hold.step.clone(), {"result": "Second."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, tool, "First turn");
    client.wait_state(session, "idle", 10 * SECOND);
    client.ok(
        "session.pause",
        json!({"session": session, "change": "e-idle-pause"}),
    );
    client.wait_state(session, "paused", 10 * SECOND);
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go on", "change": "e-paused-send"}),
    );
    assert_eq!(sent["delivered"], "continued", "{sent}");
    hold.wait_started();
    wait_for_message(&mut client, &workspace, session, "Working.");
    assert_running(&mut client, session, "resume", 2);
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "done", Some("Second."));
    stop(&mut client, session);
}

#[test]
fn e4_claude_code_a_send_to_a_session_paused_while_idle_runs_until_the_result() {
    send_to_a_session_paused_while_idle("claude-code");
}

#[test]
fn e4_codex_a_send_to_a_session_paused_while_idle_runs_until_the_result() {
    send_to_a_session_paused_while_idle("codex");
}

/// A resume of an ended session through `session.send`: the first turn's episode runs until the
/// result.
fn resume_an_ended_session(tool: &str) {
    let mut rig = Rig::new();
    let hold = Hold::new(&rig, "resume");
    rig.scenario(
        name(tool),
        json!([{"expect": "user"}, {"text": "Working."}, hold.step.clone(), {"result": "Done."}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    hold.open();
    let session = start(&mut client, &workspace, tool, "First turn");
    client.wait_state(session, "idle", 10 * SECOND);
    stop(&mut client, session);
    client.wait_state(session, "ended", 12 * SECOND);
    // The new process runs the scenario again and holds this time.
    hold.reset();
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Again", "change": "e-resume"}),
    );
    assert_eq!(sent["delivered"], "resumed", "{sent}");
    hold.wait_started();
    wait_for_message(&mut client, &workspace, session, "Working.");
    assert_running(&mut client, session, "resume", 2);
    hold.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "done", Some("Done."));
    stop(&mut client, session);
}

#[test]
fn e5_claude_code_the_episode_of_a_resumed_session_runs_until_the_result() {
    resume_an_ended_session("claude-code");
}

#[test]
fn e5_codex_the_episode_of_a_resumed_session_runs_until_the_result() {
    resume_an_ended_session("codex");
}

/// An interrupt ends its episode as interrupted at the interrupt; the next send's episode runs
/// until its own result.
fn interrupt_then_send(tool: &str) {
    let mut rig = Rig::new();
    let first = Hold::new(&rig, "int-first");
    let second = Hold::new(&rig, "int-second");
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"}, first.step.clone(), {"result": "Too late."},
            {"expect": "user"}, {"text": "Working."}, second.step.clone(), {"result": "Second."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, tool, "Hold on");
    first.wait_started();
    assert_running(&mut client, session, "lemon", 1);
    client.ok(
        "session.interrupt",
        json!({"session": session, "change": "e-int"}),
    );
    client.wait_state(session, "idle", 5 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "interrupted", None);
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go on", "change": "e-after-int"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    second.wait_started();
    wait_for_message(&mut client, &workspace, session, "Working.");
    assert_running(&mut client, session, "lemon", 2);
    second.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(&mut client, &workspace, session, "done", Some("Second."));
    stop(&mut client, session);
}

#[test]
fn e6_claude_code_an_interrupt_ends_its_episode_and_the_next_send_runs_until_the_result() {
    interrupt_then_send("claude-code");
}

#[test]
fn e6_codex_an_interrupt_ends_its_episode_and_the_next_send_runs_until_the_result() {
    interrupt_then_send("codex");
}

/// A resume that sends "Continue." and a message written at once: Claude Code answers both, one
/// turn after the other. The first result ends only its own turn; the episode of the message
/// runs until the result of its own turn (the case of the real session of 2026-12-20, where
/// the first result ended the second episode 1.1 s before its reply).
fn two_turns_queued_back_to_back(tool: &str) {
    let mut rig = Rig::new();
    let first = Hold::new(&rig, "queue-first");
    let second = Hold::new(&rig, "queue-second");
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"}, {"text": "First reply."}, first.step.clone(), {"result": "First done."},
            {"expect": "user"}, {"text": "Second reply."}, second.step.clone(), {"result": "Second done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    // The first process runs both turns of the scenario for its own two prompts; open both gates.
    first.open();
    second.open();
    let session = start(&mut client, &workspace, tool, "Begin");
    client.wait_state(session, "idle", 10 * SECOND);
    stop(&mut client, session);
    client.wait_state(session, "ended", 12 * SECOND);
    first.reset();
    second.reset();
    client.ok(
        "session.resume",
        json!({"session": session, "change": "e-queue-resume"}),
    );
    first.wait_started();
    // The first turn runs: this message waits behind it (or steers it).
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "And this too", "change": "e-queue-send"}),
    );
    assert_eq!(sent["delivered"], "steer", "{sent}");
    first.open();
    second.wait_started();
    // The first turn's result is in; the second turn runs, and so does its episode.
    wait_for_message(&mut client, &workspace, session, "Second reply.");
    assert_running(&mut client, session, "steer", 3);
    let all = episodes(&mut client, session);
    assert_eq!(all[1]["state"], "done", "{all:?}");
    assert_eq!(all[1]["ended"], all[2]["started"], "{all:?}");
    second.open();
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ended_at_the_result(
        &mut client,
        &workspace,
        session,
        "done",
        Some("Second done."),
    );
    stop(&mut client, session);
}

#[test]
fn e7_claude_code_the_result_of_a_queued_turn_ends_only_its_own_episode() {
    two_turns_queued_back_to_back("claude-code");
}

/// An explicit stop ends the session without an error whatever the exit status of the agent: the
/// launcher here stands for a CLI that exits 1 when its stdin closes (the real Claude Code
/// recorded exit 1 after an interrupted turn). Section 7.1: `session.stop` leads to `stopping`,
/// then `ended` when the process is gone; only a process that exits on its own with a status
/// other than 0 while idle is `failed` (`exit` and `error` set).
fn stop_with_a_failing_exit_status(tool: &str) {
    let mut rig = Rig::new();
    let tool_name = if tool == "codex" {
        "codex"
    } else {
        "claude-code"
    };
    let script = rig.dir.path().join(format!("{}.json", name(tool)));
    write_launcher(&rig.bin, name(tool), tool_name, &script, &rig.log, true);
    rig.scenario(name(tool), json!([{"expect": "user"}, {"result": "One."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, tool, "Begin");
    client.wait_state(session, "idle", 10 * SECOND);
    stop(&mut client, session);
    let shown = client.wait_state(session, "ended", 12 * SECOND);
    let process = &shown["session"]["process"];
    assert_eq!(process["error"], Value::Null, "{process}");
    assert_eq!(
        process["exit"], 1,
        "the status the process gave is kept: {process}"
    );
    assert_eq!(process["pid"], Value::Null, "{process}");
    assert_eq!(shown["session"]["state"], "ended", "{shown}");
    let events = events_of(&mut client, &workspace, session);
    let phases: Vec<&str> = events
        .iter()
        .filter(|e| e["kind"] == "session")
        .filter_map(|e| e["detail"]["phase"].as_str())
        .collect();
    assert!(phases.ends_with(&["stop", "end"]), "{phases:?}");
}

#[test]
fn e8_claude_code_a_stop_ends_the_session_without_an_error_whatever_the_exit_status() {
    stop_with_a_failing_exit_status("claude-code");
}

#[test]
fn e8_codex_a_stop_ends_the_session_without_an_error_whatever_the_exit_status() {
    stop_with_a_failing_exit_status("codex");
}
