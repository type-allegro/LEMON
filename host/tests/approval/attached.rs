//! Approvals of Codex sessions attached to the shared daemon (docs/extension.md sections 8.1 to
//! 8.4 and 11.6): every pending request of an attached session is an approval like a driven
//! session's, answered through the daemon by the person's decision or a rule the person made; a
//! request the TUI answers first is cancelled; deny-and-stop interrupts the turn and never ends
//! the session.
#[path = "../question/codex_daemon.rs"]
mod codex_daemon;

use codex_daemon::{SECOND, THREAD, approval_in, attach, pending_approval, state_of};
use serde_json::{Value, json};

const COMMAND: &str = "item/commandExecution/requestApproval";

/// A command request of the thread for a command inside the workspace.
fn command(rig: &crate::support::Rig, turn: &str, item: &str, script: &str) -> Value {
    json!({"kind": "command", "threadId": THREAD, "turnId": turn, "itemId": item,
           "startedAtMs": 1, "environmentId": "local",
           "command": format!("/usr/bin/zsh -lc '{script}'"), "cwd": rig.repo,
           "commandActions": [{"type": "unknown", "command": script}],
           "availableDecisions": ["accept", "cancel"], "reason": null})
}

#[test]
fn t1_a_pending_attached_request_is_an_approval_and_approve_answers_the_daemon() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    // The recorded request, as the daemon sent it during the attach.
    let recorded = daemon.approval.clone();
    daemon.request(&recorded["id"], COMMAND, &recorded["params"]);
    let approval = pending_approval(&mut client, session);
    assert_eq!(approval["state"], "pending", "{approval}");
    assert_eq!(approval["tool"], "codex", "{approval}");
    assert_eq!(approval["kind"], "command", "{approval}");
    assert_eq!(approval["toolName"], "command", "{approval}");
    assert_eq!(
        approval["title"]["text"], "Run touch /var/tmp/lemon-b10-outside.txt",
        "{approval}"
    );
    assert_eq!(
        approval["detail"]["command"], "touch /var/tmp/lemon-b10-outside.txt",
        "{approval}"
    );
    let events = client.events(&workspace);
    assert!(
        events.iter().any(|e| e["kind"] == "approval"
            && e["session"] == json!(session)
            && e["detail"]["phase"] == "requested"),
        "journal.since has the request: {events:?}"
    );
    assert!(
        daemon.answers(&recorded["id"]).is_empty(),
        "nothing before the person"
    );
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "t1-allow"}),
    );
    assert_eq!(
        daemon.answer(&recorded["id"]),
        json!({"decision": "accept"})
    );
    let decided = approval_in(&mut client, &approval["id"], "approved");
    assert_eq!(decided["decidedBy"], "person");
}

#[test]
fn t2_deny_answers_decline_and_a_reason_steers_the_running_turn() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-t2");
    daemon.request(
        &json!(7),
        COMMAND,
        &command(&rig, "turn-t2", "item-t2", "npm install left-pad"),
    );
    let approval = pending_approval(&mut client, session);
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "deny", "reason": "use the standard library",
               "change": "t2-deny"}),
    );
    assert_eq!(daemon.answer(&json!(7)), json!({"decision": "decline"}));
    let steers = daemon.wait_received("turn/steer", 1);
    assert_eq!(steers[0]["params"]["expectedTurnId"], "turn-t2");
    assert_eq!(
        steers[0]["params"]["input"][0]["text"],
        "I declined Run npm install left-pad. use the standard library"
    );
    // The person wrote the reason alone: LEMON's sentence before it is not theirs. What Codex got
    // stands beside it.
    let page = client.ok(
        "journal.session",
        json!({ "workspace": workspace, "id": session }),
    );
    let prompt = page["events"]
        .as_array()
        .unwrap()
        .iter()
        .rfind(|e| e["kind"] == "prompt")
        .unwrap()
        .clone();
    assert_eq!(
        prompt["detail"]["text"], "use the standard library",
        "{prompt}"
    );
    assert_eq!(
        prompt["detail"]["sent"],
        "I declined Run npm install left-pad. use the standard library"
    );
    let episode = page["episodes"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(episode["title"], "use the standard library", "{episode}");
}

#[test]
fn t3_a_rule_answers_an_attached_request_and_a_risk_outside_it_still_asks() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    client.ok(
        "approval.saveRule",
        json!({"rule": {"workspace": workspace, "agent": "codex", "toolName": "command",
                        "match": {"commandPrefix": ["npm", "test"]}, "session": null,
                        "risk": []},
               "change": "t3-rule"}),
    );
    daemon.turn_started("turn-t3");
    daemon.request(
        &json!(8),
        COMMAND,
        &command(&rig, "turn-t3", "item-t3", "npm test"),
    );
    assert_eq!(daemon.answer(&json!(8)), json!({"decision": "accept"}));
    let decided = wait_for_decided(&mut client, session);
    assert_eq!(decided["decidedBy"], "rule", "{decided}");
    assert_eq!(decided["state"], "approved", "{decided}");
    // The recorded request writes outside the workspace: a rule for touch does not cover it.
    client.ok(
        "approval.saveRule",
        json!({"rule": {"workspace": workspace, "agent": "codex", "toolName": "command",
                        "match": {"commandPrefix": ["touch"]}, "session": null, "risk": []},
               "change": "t3-touch"}),
    );
    let recorded = daemon.approval.clone();
    daemon.request(&recorded["id"], COMMAND, &recorded["params"]);
    let asked = pending_approval(&mut client, session);
    assert_eq!(
        asked["title"]["text"],
        "Run touch /var/tmp/lemon-b10-outside.txt"
    );
    assert!(
        daemon.answers(&recorded["id"]).is_empty(),
        "the person decides"
    );
}

fn wait_for_decided(client: &mut crate::support::Client, session: i64) -> Value {
    crate::support::wait_for(10 * SECOND, "the decided approval", || {
        client.ok("approval.list", json!({}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| a["session"] == json!(session) && a["state"] != "pending")
                    .cloned()
            })
    })
}

#[test]
fn t4_a_request_the_tui_answers_first_is_cancelled_without_a_decider() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-t4");
    daemon.request(
        &json!(9),
        COMMAND,
        &command(&rig, "turn-t4", "item-t4", "ls -la"),
    );
    let approval = pending_approval(&mut client, session);
    daemon.resolved(&json!(9));
    let cancelled = approval_in(&mut client, &approval["id"], "cancelled");
    assert!(cancelled["decidedBy"].is_null(), "{cancelled}");
    assert!(cancelled["decision"].is_null(), "{cancelled}");
    let events = client.events(&workspace);
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "approval" && e["detail"]["phase"] == "cancelled"),
        "{events:?}"
    );
    let (kind, message) = client.refused(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "t4-late"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "stale",
            "This request was already answered or closed in Codex."
        )
    );
    assert!(daemon.answers(&json!(9)).is_empty(), "LEMON sends nothing");
}

#[test]
fn t5_deny_and_stop_cancels_and_interrupts_the_attached_turn_without_ending_the_session() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-t5");
    daemon.request(
        &json!(10),
        COMMAND,
        &command(&rig, "turn-t5", "item-t5", "npm publish"),
    );
    let approval = pending_approval(&mut client, session);
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "denyStop", "change": "t5-stop"}),
    );
    assert_eq!(daemon.answer(&json!(10)), json!({"decision": "cancel"}));
    let interrupts = daemon.wait_received("turn/interrupt", 1);
    assert_eq!(interrupts[0]["params"]["threadId"], THREAD);
    assert_eq!(interrupts[0]["params"]["turnId"], "turn-t5");
    daemon.turn_completed("turn-t5", "interrupted");
    codex_daemon::wait_state_of(&mut client, session, "idle");
    let shown = client.show(session);
    assert_eq!(shown["session"]["control"], "attached", "{shown}");
    assert_ne!(state_of(&mut client, session), "ended");
}
