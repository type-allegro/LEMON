//! Pause, Continue and Resume of attached Codex sessions (docs/extension.md sections 7.1, 7.4 and
//! 11.6): an attached session pauses the way a driven Codex session does, through the daemon
//! connection. During a running item the pause waits for its `item/completed`, then sends
//! `turn/interrupt`, and the session is `paused` on `turn/completed` interrupted. An idle session
//! pauses at once. Continue sends the text, or `Continue.`, as `turn/start` with an
//! episode `via` `resume`. Resume is refused: the TUI owns the process.
#[path = "../question/codex_daemon.rs"]
mod codex_daemon;

// The attached session's process record and its states (section 7.4).
#[path = "attached_process.rs"]
mod attached_process;

// The command, the model and the end of an attached session, whichever channel tells them.
#[path = "attached_facts.rs"]
mod attached_facts;

// A revert during a turn of the attached session.
#[path = "attached_revert.rs"]
mod attached_revert;

// A daemon reconnect: requests sent again, answered meanwhile, or of a thread that is gone.
#[path = "attached_reconnect.rs"]
mod attached_reconnect;

use super::support::*;
use codex_daemon::{SECOND, THREAD, attach, state_of, wait_state_of};
use serde_json::{Value, json};

fn session_events(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    client
        .events(workspace)
        .into_iter()
        .filter(|e| e["session"] == json!(session))
        .collect()
}

fn newest_episode(client: &mut Client, session: i64) -> Value {
    let shown = client.show(session);
    shown["episodes"]
        .as_array()
        .and_then(|all| all.iter().max_by_key(|e| e["id"].as_i64()).cloned())
        .unwrap_or(Value::Null)
}

#[test]
fn c1_a_pause_during_a_running_item_waits_for_its_completion_then_interrupts() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-c1");
    daemon.command_started("turn-c1", "item-c1", "cargo build");
    wait_for(10 * SECOND, "the host to see the item", || {
        session_events(&mut client, &workspace, session)
            .iter()
            .any(|e| e["kind"] == "command")
            .then_some(())
    });
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "c1-pause"}),
    );
    // The session waits for its pause point: not paused yet, and its process shows `pausing`.
    assert_eq!(paused["state"], "running", "{paused}");
    assert_eq!(paused["process"]["state"], "pausing", "{paused}");
    assert_eq!(paused["control"], "attached", "{paused}");
    assert!(
        daemon.received("turn/interrupt").is_empty(),
        "the pause waits for the running item"
    );
    // The same change pauses once.
    let again = client.ok(
        "session.pause",
        json!({"session": session, "change": "c1-pause"}),
    );
    assert_eq!(again, paused);
    daemon.command_completed("turn-c1", "item-c1", "cargo build");
    let interrupts = daemon.wait_received("turn/interrupt", 1);
    assert_eq!(interrupts.len(), 1, "{interrupts:?}");
    assert_eq!(interrupts[0]["params"]["threadId"], THREAD);
    assert_eq!(interrupts[0]["params"]["turnId"], "turn-c1");
    assert_eq!(state_of(&mut client, session), "running");
    daemon.turn_completed("turn-c1", "interrupted");
    wait_state_of(&mut client, session, "paused");
    let events = session_events(&mut client, &workspace, session);
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "session" && e["detail"]["phase"] == "paused"),
        "{events:?}"
    );
    // The thread's idle status after the turn leaves it paused.
    assert_eq!(state_of(&mut client, session), "paused");
    assert!(rig.agent_pids().is_empty(), "no process of LEMON's");
}

#[test]
fn c2_a_pause_while_idle_pauses_at_once_and_resume_is_refused() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "c2-pause"}),
    );
    assert_eq!(paused["state"], "paused", "{paused}");
    assert!(
        daemon.received("turn/interrupt").is_empty(),
        "no turn to interrupt"
    );
    let events = session_events(&mut client, &workspace, session);
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "session" && e["detail"]["phase"] == "paused"),
        "{events:?}"
    );
    let (kind, message) = client.refused(
        "session.resume",
        json!({"session": session, "change": "c2-resume"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "invalid",
            "This conversation runs in Codex itself, so send it a message instead of resuming it."
        )
    );
    assert!(rig.agent_pids().is_empty(), "resume started nothing");
    let shown = client.show(session);
    assert_eq!(shown["session"]["control"], "attached", "{shown}");
}

/// A session at work in the TUI, paused at its hooks before the host found it in the daemon: its hooks
/// still read the control file, so what continues it, stops it or gives it a message ends that pause.
#[test]
fn a_session_paused_at_its_hooks_goes_on_once_the_daemon_has_it() {
    for (method, more) in [
        ("session.continue", json!({})),
        ("session.continue", json!({"text": "Go on."})),
        ("session.send", json!({"text": "Go on."})),
        ("session.stop", json!({})),
    ] {
        let mut rig = Rig::new();
        let daemon = codex_daemon::serve(&rig);
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let hook = |phase: &str, name: &str, call: &str| {
            let payload = json!({"session_id": THREAD, "hook_event_name": name, "cwd": rig.repo,
                "prompt": "Fix it", "tool_name": "Bash", "tool_input": {"command": "ls"},
                "tool_use_id": call});
            rig.record("codex", phase, &payload).1
        };
        hook("post", "UserPromptSubmit", "");
        let id = wait_for(10 * SECOND, "the observed session", || {
            client.ok("session.list", json!({"workspace": workspace}))["sessions"][0]["id"].as_i64()
        });
        client.ok("session.pause", json!({"session": id, "change": "w-pause"}));
        assert_eq!(state_of(&mut client, id), "paused");
        daemon.lists();
        assert_eq!(codex_daemon::attached_session(&mut client, &workspace), id);
        assert_eq!(state_of(&mut client, id), "paused", "{method}");
        assert!(hook("pre", "PreToolUse", "call_1").contains("Paused in LEMON."));
        // Pausing it again adds nothing: it is paused.
        client.ok("session.pause", json!({"session": id, "change": "w-again"}));
        assert!(daemon.received("turn/interrupt").is_empty());

        let mut params = json!({"session": id, "change": "w-on"});
        for (key, value) in more.as_object().unwrap() {
            params[key] = value.clone();
        }
        client.ok(method, params);
        assert_ne!(state_of(&mut client, id), "paused", "{method}");
        assert_eq!(hook("pre", "PreToolUse", "call_2").trim(), "", "{method}");
        if more["text"].is_string() {
            let told = wait_for(10 * SECOND, "the message at the daemon", || {
                let mut all = daemon.received("turn/start");
                all.extend(daemon.received("turn/steer"));
                all.pop()
            });
            assert_eq!(told["params"]["input"][0]["text"], "Go on.", "{told}");
        }
    }
}

/// A message that waited for a tool call when the host found the session in the daemon: the turn ends
/// without one, and the daemon, which leads the thread, gets it as the next turn.
#[test]
fn a_message_no_tool_call_took_goes_to_the_daemon_that_has_the_session() {
    let mut rig = Rig::new();
    let daemon = codex_daemon::serve(&rig);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let hook = |name: &str| {
        let payload = json!({"session_id": THREAD, "hook_event_name": name, "cwd": rig.repo,
            "prompt": "Fix it", "last_assistant_message": "Done."});
        rig.record("codex", "post", &payload)
    };
    hook("UserPromptSubmit");
    let id = wait_for(10 * SECOND, "the observed session", || {
        client.ok("session.list", json!({"workspace": workspace}))["sessions"][0]["id"].as_i64()
    });
    let sent = client.ok(
        "session.send",
        json!({"session": id, "text": "Use tabs.", "change": "l-send"}),
    );
    assert_eq!(sent["delivered"], "control", "{sent}");
    daemon.lists();
    assert_eq!(codex_daemon::attached_session(&mut client, &workspace), id);
    hook("Stop");
    let told = wait_for(10 * SECOND, "the message at the daemon", || {
        daemon.received("turn/start").pop()
    });
    assert_eq!(told["params"]["input"][0]["text"], "Use tabs.", "{told}");
    daemon.turn_started("turn-left");
    daemon.turn_completed("turn-left", "completed");
    wait_state_of(&mut client, id, "idle");
    assert_eq!(daemon.received("turn/start").len(), 1);
    assert!(rig.agent_pids().is_empty(), "no agent of LEMON's own");
    let files = std::fs::read_dir(rig.root.join("control")).map_or(0, Iterator::count);
    assert_eq!(files, 0, "nothing waits any more");
}

#[test]
fn c3_continue_sends_continue_or_the_text_as_turn_start_with_a_resume_episode() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    // Not paused: nothing to continue.
    let (kind, message) = client.refused(
        "session.continue",
        json!({"session": session, "change": "c3-early"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        ("invalid", "The conversation is not paused.")
    );
    client.ok(
        "session.pause",
        json!({"session": session, "change": "c3-pause"}),
    );
    let continued = client.ok(
        "session.continue",
        json!({"session": session, "change": "c3-continue"}),
    );
    assert_eq!(continued["id"], json!(session), "{continued}");
    let starts = daemon.wait_received("turn/start", 1);
    assert_eq!(starts.len(), 1, "{starts:?}");
    assert_eq!(starts[0]["params"]["threadId"], THREAD);
    assert_eq!(starts[0]["params"]["input"][0]["text"], "Continue.");
    let episode = wait_for(10 * SECOND, "the resume episode", || {
        let newest = newest_episode(&mut client, session);
        (newest["via"] == "resume").then_some(newest)
    });
    assert_eq!(episode["via"], "resume", "{episode}");
    assert!(daemon.received("turn/steer").is_empty());

    // Paused again: a message continues the session with its text.
    daemon.turn_started("turn-started");
    wait_state_of(&mut client, session, "running");
    daemon.turn_completed("turn-started", "completed");
    wait_state_of(&mut client, session, "idle");
    client.ok(
        "session.pause",
        json!({"session": session, "change": "c3-pause-2"}),
    );
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go on with the parser.", "change": "c3-send"}),
    );
    assert_eq!(sent["delivered"], "continued", "{sent}");
    let starts = daemon.wait_received("turn/start", 2);
    assert_eq!(
        starts[1]["params"]["input"][0]["text"],
        "Go on with the parser."
    );
    wait_for(10 * SECOND, "the second resume episode", || {
        let all = client.show(session)["episodes"].as_array().cloned()?;
        (all.iter().filter(|e| e["via"] == "resume").count() == 2).then_some(())
    });
}

/// The steps of a session that say who stopped a turn.
fn stops(client: &mut Client, workspace: &str, session: i64) -> Vec<String> {
    client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    )["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|step| step["text"].as_str())
        .filter(|text| text.contains("topped"))
        .map(str::to_owned)
        .collect()
}

#[test]
fn c4_a_turn_the_person_stops_says_so_and_one_the_agent_ended_does_not() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    let turn = |client: &mut Client, turn: &str, stop: &mut dyn FnMut(&mut Client)| {
        client.ok(
            "session.send",
            json!({"session": session, "text": format!("Go on with {turn}."), "change": turn}),
        );
        daemon.turn_started(turn);
        // The session runs from the message on; the turn is there once the host names it.
        wait_for(10 * SECOND, "the running turn", || {
            let shown = client.show(session)["session"]["process"].clone();
            (shown["turn"] == turn && shown["state"] == "running").then_some(())
        });
        daemon.command_started(turn, &format!("item-{turn}"), "cargo build");
        stop(client);
        daemon.turn_completed(turn, "interrupted");
        wait_state_of(client, session, "idle");
    };
    // Interrupted in Codex itself: LEMON does not know by whom.
    turn(&mut client, "turn-tui", &mut |_| {});
    // `Stop this reply`.
    turn(&mut client, "turn-stop", &mut |client| {
        client.ok(
            "session.interrupt",
            json!({"session": session, "change": "c4-interrupt"}),
        );
        daemon.wait_received("turn/interrupt", 1);
    });
    let said = wait_for(10 * SECOND, "the row of the stop", || {
        let all = stops(&mut client, &workspace, session);
        (!all.is_empty()).then_some(all)
    });
    assert_eq!(said, ["You stopped this reply"]);
    // `Deny and stop` of an approval.
    turn(&mut client, "turn-deny", &mut |client| {
        daemon.request(
            &json!(40),
            "item/commandExecution/requestApproval",
            &json!({"threadId": THREAD, "turnId": "turn-deny", "itemId": "item-deny",
                    "command": "npm publish", "cwd": null,
                    "commandActions": [{"type": "unknown", "command": "npm publish"}]}),
        );
        let approval = codex_daemon::pending_approval(client, session);
        client.ok(
            "approval.decide",
            json!({"approval": approval["id"], "decision": "denyStop", "change": "c4-deny"}),
        );
        daemon.answer(&json!(40));
    });
    wait_for(10 * SECOND, "the row of the second stop", || {
        (stops(&mut client, &workspace, session).len() == 2).then_some(())
    });
    // A turn that ends by itself after them says nothing.
    daemon.turn_started("turn-last");
    wait_state_of(&mut client, session, "running");
    daemon.turn_completed("turn-last", "completed");
    wait_state_of(&mut client, session, "idle");
    let phases: Vec<Value> = session_events(&mut client, &workspace, session)
        .into_iter()
        .filter(|e| e["kind"] == "session" && e["detail"]["phase"] == "interrupted")
        .map(|e| e["detail"]["reason"].clone())
        .collect();
    assert_eq!(phases, [Value::Null, Value::Null]);
    assert_eq!(
        stops(&mut client, &workspace, session),
        ["You stopped this reply", "You stopped this reply"]
    );
}

#[test]
fn c5_a_turn_that_is_over_at_once_leaves_the_session_and_its_episode_ended() {
    let mut rig = Rig::new();
    let (mut client, daemon, _, session) = attach(&mut rig);
    let mut last = 0;
    let mut over = |client: &mut Client, turn: &str, end: &str| {
        // The episode of this turn's prompt is there, and it ended with the session's turn.
        let episode = wait_for(10 * SECOND, &format!("the end of the turn {turn}"), || {
            let episode = newest_episode(client, session);
            (episode["id"].as_i64() > Some(last) && episode["state"] != "running")
                .then_some(episode)
        });
        last = episode["id"].as_i64().unwrap();
        assert_eq!(episode["state"], end, "{turn}: {episode}");
        let shown = client.show(session)["session"].clone();
        assert_eq!(shown["state"], "idle", "{turn}: {shown}");
        assert_eq!(shown["process"]["state"], "idle", "{turn}: {shown}");
    };
    // Sent from LEMON: the turn begins and ends before the host looks again.
    for (status, end) in [("completed", "done"), ("failed", "interrupted")] {
        client.ok(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": format!("c5-{status}")}),
        );
        daemon.turn_started(&format!("turn-{status}"));
        daemon.turn_completed(&format!("turn-{status}"), status);
        over(&mut client, status, end);
    }
    // Typed in Codex itself.
    daemon.turn_started("turn-typed");
    daemon.push(
        &json!({"method": "item/completed", "params": {"threadId": THREAD, "turnId": "turn-typed",
            "item": {"type": "userMessage", "id": "item-typed",
                     "content": [{"type": "text", "text": "Typed in Codex.", "text_elements": []}]}}}),
    );
    daemon.turn_completed("turn-typed", "failed");
    over(&mut client, "typed", "interrupted");
    // Refused: no turn begins at all.
    daemon.set_refuses_turns();
    client.ok(
        "session.send",
        json!({"session": session, "text": "Go on.", "change": "c5-refused"}),
    );
    over(&mut client, "refused", "done");
}

#[test]
fn c6_a_subagent_in_the_daemon_is_a_session_of_its_own() {
    const HELPER: &str = "thread-helper";
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    let of_helper = |method: &str, rest: Value| {
        let mut params = json!({"threadId": HELPER, "turnId": "turn-helper"});
        for (key, value) in rest.as_object().unwrap() {
            params[key] = value.clone();
        }
        daemon.push(&json!({"method": method, "params": params}));
    };
    let says = |text: &str| {
        of_helper(
            "item/completed",
            json!({"item": {"type": "agentMessage", "id": format!("item-{text}"), "text": text,
                "phase": "final_answer"}}),
        );
    };
    let turn = |method: &str, status: &str| {
        of_helper(
            method,
            json!({"turn": {"id": "turn-helper", "status": status, "items": []}}),
        );
    };
    daemon.turn_started("turn-c6");
    wait_state_of(&mut client, session, "running");
    // Before LEMON knows the helper's thread, and after its status brought LEMON to attach it.
    turn("turn/started", "inProgress");
    says("The cause is in units.js.");
    of_helper(
        "thread/status/changed",
        json!({"status": {"type": "active", "activeFlags": []}}),
    );
    daemon.wait_received("thread/resume", 2);
    says("The helper is done.");
    turn("turn/completed", "completed");
    let own = wait_for(10 * SECOND, "the helper's own session", || {
        client
            .events(&workspace)
            .into_iter()
            .find(|e| e["detail"]["text"] == "The helper is done.")
    });
    assert_ne!(own["session"], json!(session), "{own}");
    assert!(own["detail"].get("subagent").is_none(), "{own}");
    // Nothing of it is the person's session: no message, no step and no end of the turn.
    let events = session_events(&mut client, &workspace, session);
    assert!(events.iter().all(|e| e["kind"] != "message"), "{events:?}");
    let shown = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    assert_eq!(shown["steps"], json!([]), "{shown}");
    assert_eq!(state_of(&mut client, session), "running");
    daemon.turn_completed("turn-c6", "completed");
    wait_state_of(&mut client, session, "idle");
}

#[test]
fn c7_a_pause_asked_before_the_daemon_named_the_turn_holds() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    client.ok(
        "session.send",
        json!({"session": session, "text": "Fix the parser.", "change": "c7-send"}),
    );
    daemon.wait_received("turn/start", 1);
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "c7-pause"}),
    );
    assert_eq!(paused["process"]["state"], "pausing", "{paused}");
    assert!(daemon.received("turn/interrupt").is_empty());
    // The turn begins: it is the one the pause is for.
    daemon.turn_started("turn-c7");
    let interrupts = daemon.wait_received("turn/interrupt", 1);
    assert_eq!(interrupts[0]["params"]["turnId"], "turn-c7");
    daemon.turn_completed("turn-c7", "interrupted");
    wait_state_of(&mut client, session, "paused");
    let phases: Vec<Value> = session_events(&mut client, &workspace, session)
        .into_iter()
        .filter(|e| e["kind"] == "session")
        .map(|e| e["detail"]["phase"].clone())
        .collect();
    assert_eq!(phases.last(), Some(&json!("paused")), "{phases:?}");
    assert!(!phases.contains(&json!("resumed")), "{phases:?}");
    // Continue goes on with it, and the turn that begins then runs.
    client.ok(
        "session.continue",
        json!({"session": session, "change": "c7-continue"}),
    );
    daemon.wait_received("turn/start", 2);
    daemon.turn_started("turn-c7-next");
    wait_state_of(&mut client, session, "running");
    assert_eq!(daemon.received("turn/interrupt").len(), 1);
}
