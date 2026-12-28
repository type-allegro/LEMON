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

/// The open requests to run `npm install left-pad` and `npm publish`.
fn both(client: &mut crate::support::Client, session: i64) -> (Value, Value) {
    crate::support::wait_for(10 * SECOND, "both approvals", || {
        let listed = client.ok("approval.list", json!({"state": "pending"}));
        let of = |command: &str| {
            (listed["approvals"].as_array()?.iter())
                .find(|a| a["session"] == json!(session) && a["detail"]["command"] == command)
                .cloned()
        };
        Some((of("npm install left-pad")?, of("npm publish")?))
    })
}

/// docs/desktop.md section 7.2: every request keeps its state when the host starts again. The daemon
/// sends again what still waits: it is the same request, and the next host answers it. What it does not
/// send again was answered in Codex meanwhile.
#[test]
fn t6_the_next_host_goes_on_with_what_the_daemon_still_asks() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-t6");
    let first = command(&rig, "turn-t6", "item-t6-a", "npm install left-pad");
    let second = command(&rig, "turn-t6", "item-t6-b", "npm publish");
    let waiting = json!({"type": "active", "activeFlags": ["waitingOnApproval"]});
    daemon.request(&json!(0), COMMAND, &first);
    daemon.request(&json!(1), COMMAND, &second);
    let (a, b) = both(&mut client, session);
    drop(client);
    rig.stop_host();

    // The person answered the second one in Codex while no host ran. The first one waits still.
    daemon.set_resume_status(waiting);
    daemon.set_after_resume(vec![
        json!({"id": 0, "method": COMMAND, "params": first}),
        json!({"id": 1, "method": COMMAND,
            "params": command(&rig, "turn-t6", "item-t6-c", "npm audit")}),
    ]);
    let mut client = rig.serve();
    let ended = approval_in(&mut client, &b["id"], "cancelled");
    assert!(ended["decidedBy"].is_null(), "{ended}");
    let pending = client.ok("approval.list", json!({"state": "pending"}))["approvals"].clone();
    let of = |command: &str| {
        let mine = pending.as_array().unwrap().iter();
        let mut mine = mine.filter(|p| p["detail"]["command"] == command);
        let found = mine.next().cloned().unwrap_or_default();
        assert!(mine.next().is_none(), "{pending}");
        found
    };
    assert_eq!(of("npm install left-pad")["id"], a["id"], "{pending}");
    let new = of("npm audit");
    assert!(new["id"].is_string() && new["id"] != b["id"], "{pending}");
    // Each answer goes to its own request.
    client.ok(
        "approval.decide",
        json!({"approval": new["id"], "decision": "deny", "change": "t6-deny"}),
    );
    assert_eq!(
        daemon.answer_on(2, &json!(1)),
        json!({"decision": "decline"})
    );
    client.ok(
        "approval.decide",
        json!({"approval": a["id"], "decision": "allow", "change": "t6-allow"}),
    );
    assert_eq!(
        daemon.answer_on(2, &json!(0)),
        json!({"decision": "accept"})
    );
    let (kind, message) = client.refused(
        "approval.decide",
        json!({"approval": b["id"], "decision": "allow", "change": "t6-late"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "stale",
            "This request was already answered or closed in Codex."
        )
    );
}

/// docs/desktop.md section 7.2: the person can answer before the daemon has asked the next host again.
/// What Codex still asks gets that answer, and what it decided meanwhile is not decided once more.
#[test]
fn t7_an_answer_waits_until_the_daemon_has_asked_the_next_host_again() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-t7");
    let first = command(&rig, "turn-t7", "item-t7-a", "npm install left-pad");
    let second = command(&rig, "turn-t7", "item-t7-b", "npm publish");
    daemon.request(&json!(0), COMMAND, &first);
    daemon.request(&json!(1), COMMAND, &second);
    let (a, b) = both(&mut client, session);
    let rules = client.ok("approval.rules", json!({"workspace": workspace}));
    drop(client);
    rig.stop_host();

    // The second one was answered in Codex while no host ran.
    daemon.set_resume_status(json!({"type": "active", "activeFlags": ["waitingOnApproval"]}));
    daemon.set_after_resume(vec![json!({"id": 0, "method": COMMAND, "params": first})]);
    daemon.keeps_its_list();
    let mut client = rig.serve();
    daemon.lists_after(SECOND / 2);
    client.ok(
        "approval.decide",
        json!({"approval": a["id"], "decision": "allow", "change": "t7-allow"}),
    );
    assert_eq!(
        daemon.answer_on(2, &json!(0)),
        json!({"decision": "accept"})
    );
    let (kind, message) = client.refused(
        "approval.decide",
        json!({"approval": b["id"], "decision": "allowAlways", "change": "t7-late"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "stale",
            "This request was already answered or closed in Codex."
        )
    );
    let over = approval_in(&mut client, &b["id"], "cancelled");
    assert!(over["decision"].is_null(), "{over}");
    assert!(over["decidedBy"].is_null(), "{over}");
    let after = client.ok("approval.rules", json!({"workspace": workspace}));
    assert_eq!(after, rules, "no rule comes from it");
}

/// A decision is written down only when Codex has it: the daemon can be gone when the person decides.
#[test]
fn t8_nothing_is_decided_when_the_daemon_is_gone_at_that_moment() {
    let mut rig = crate::support::Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-t8");
    let asked = command(&rig, "turn-t8", "item-t8", "npm install left-pad");
    daemon.request(&json!(0), COMMAND, &asked);
    let approval = pending_approval(&mut client, session);
    let rules = client.ok("approval.rules", json!({"workspace": workspace}));
    daemon.vanish();
    client.refused(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allowAlways", "change": "t8-always"}),
    );
    let after = client.ok("approval.rules", json!({"workspace": workspace}));
    assert_eq!(after, rules, "no rule comes from it");
    let list = client.ok("approval.list", json!({"workspace": workspace}));
    let list = list["approvals"].as_array().unwrap().clone();
    let of = list.iter().find(|one| one["id"] == approval["id"]).unwrap();
    assert_ne!(of["state"], "approved", "{of}");
    assert!(of["decision"].is_null(), "{of}");
}
