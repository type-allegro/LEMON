//! A3, A4, the Codex half of A5, A12 and A15 (docs/extension.md sections 8.3 and 8.8): Codex server
//! requests of a driven session. In this process through the `Bridge` (every platform), and with
//! the stand-in Codex through a served host (Unix).
use super::local::{Local, command_request, process, wait_for};
use super::support::{Client, Rig};
use serde_json::{Value, json};
use std::{sync::atomic::Ordering, time::Duration};

const SECOND: Duration = Duration::from_secs(1);
const COMMAND: &str = "item/commandExecution/requestApproval";
const FILE: &str = "item/fileChange/requestApproval";

fn codex_session(local: &Local, tools: Value) -> i64 {
    local.session("codex", Some(process(&local.repo, tools)))
}

fn asking() -> Value {
    json!({"edit": "ask", "bash": "ask", "web": "ask"})
}

#[test]
fn a3_a_denied_codex_command_is_declined_and_not_run() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    let approval = local.ask_codex(
        session,
        7,
        COMMAND,
        command_request(&local.repo, "item-a3", "touch blocked.txt", "unknown", None),
    );
    assert_eq!(approval["state"], "pending");
    assert_eq!(approval["tool"], "codex");
    assert_eq!(approval["toolName"], "command");
    assert_eq!(approval["kind"], "command");
    assert_eq!(approval["title"]["text"], "Run touch blocked.txt");
    assert_eq!(approval["detail"]["command"], "touch blocked.txt");
    assert_eq!(approval["detail"]["actions"][0]["type"], "unknown");
    assert!(
        local.driven.answers().is_empty(),
        "nothing is answered before the person"
    );
    local.decide(approval["id"].as_str().unwrap(), "deny", None, "a3-deny");
    assert_eq!(
        local.driven.answers(),
        vec![(session, json!(7), json!({"decision": "decline"}))]
    );
    assert!(local.driven.steers().is_empty(), "no reason, no steer");
    assert!(!local.repo.join("blocked.txt").exists());
}

#[test]
fn a4_a_file_change_request_takes_the_diff_of_the_file_change_item_before_it() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    let diff = "@@ -1 +1,2 @@\n synthetic\n+line two\n";
    let item = json!({"type": "fileChange", "id": "item-a4", "status": "inProgress",
        "changes": [{"path": local.repo.join("README.md"),
                     "kind": {"type": "update", "move_path": null}, "diff": diff}]});
    local.bridge.item(session, &item);
    let approval = local.ask_codex(
        session,
        8,
        FILE,
        json!({"threadId": "thread-1", "turnId": "turn-1", "itemId": "item-a4", "startedAtMs": 1,
               "reason": null, "grantRoot": null}),
    );
    assert_eq!(approval["kind"], "edit");
    assert_eq!(approval["toolName"], "fileChange");
    assert_eq!(approval["detail"]["diff"], diff);
    assert_eq!(
        approval["detail"]["files"],
        json!([{"path": "README.md", "added": 1, "removed": 0}])
    );
    assert_eq!(approval["title"]["text"], "Edit README.md (+1 \u{2212}0)");
    local.decide(approval["id"].as_str().unwrap(), "allow", None, "a4-allow");
    assert_eq!(
        local.driven.answers(),
        vec![(session, json!(8), json!({"decision": "accept"}))]
    );
}

#[test]
fn a5_deny_and_stop_on_codex_answers_cancel() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    let approval = local.ask_codex(
        session,
        3,
        COMMAND,
        command_request(&local.repo, "item-a5", "npm publish", "unknown", None),
    );
    local.decide(
        approval["id"].as_str().unwrap(),
        "denyStop",
        None,
        "a5-codex",
    );
    assert_eq!(
        local.driven.answers(),
        vec![(session, json!(3), json!({"decision": "cancel"}))]
    );
    assert!(
        local.driven.interrupts().is_empty(),
        "Codex ends the turn itself on cancel"
    );
}

#[test]
fn a12_a_request_resolved_elsewhere_is_cancelled_without_a_decider() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    let approval = local.ask_codex(
        session,
        9,
        COMMAND,
        command_request(&local.repo, "item-a12", "ls -la", "unknown", None),
    );
    let id = approval["id"].as_str().unwrap().to_owned();
    local.bridge.resolved(session, &json!(9));
    let cancelled = wait_for(5 * SECOND, "the cancel", || {
        let found = local.get(&id);
        (found["state"] == "cancelled").then_some(found)
    });
    assert!(cancelled["decidedBy"].is_null());
    assert!(cancelled["decision"].is_null());
    // The timeline says so, which also tells the views the card is gone.
    assert!(
        local
            .events()
            .iter()
            .any(|e| e["kind"] == "approval" && e["detail"]["phase"] == "cancelled"),
        "a cancelled event"
    );
    let (kind, message) = local.refused(
        "approval.decide",
        json!({"approval": id, "decision": "allow", "change": "a12-late"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "stale",
            "The agent withdrew this request before you answered. Nothing was decided."
        )
    );
    assert!(local.driven.answers().is_empty());
    assert!(
        local.list(json!({"state": "pending"})).is_empty(),
        "the card is gone"
    );
}

#[test]
fn a15_a_denial_with_a_reason_steers_the_running_turn_or_opens_the_next_one() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    local.driven.turn.store(true, Ordering::SeqCst);
    let first = local.ask_codex(
        session,
        1,
        COMMAND,
        command_request(
            &local.repo,
            "item-a15",
            "npm install date-fns@4",
            "unknown",
            None,
        ),
    );
    local.decide(
        first["id"].as_str().unwrap(),
        "deny",
        Some("use date-fns 3"),
        "a15-first",
    );
    assert_eq!(
        local.driven.answers(),
        vec![(session, json!(1), json!({"decision": "decline"}))]
    );
    assert_eq!(
        local.driven.steers(),
        vec![(
            session,
            "I declined Run npm install date-fns@4. use date-fns 3".to_owned()
        )]
    );
    // The turn ended before the person decided: the reason opens the next turn.
    local.driven.turn.store(false, Ordering::SeqCst);
    let second = local.ask_codex(
        session,
        2,
        COMMAND,
        command_request(
            &local.repo,
            "item-a15b",
            "npm install left-pad",
            "unknown",
            None,
        ),
    );
    local.decide(
        second["id"].as_str().unwrap(),
        "deny",
        Some("use date-fns 3"),
        "a15-second",
    );
    assert_eq!(local.driven.steers().len(), 1, "no steer without a turn");
    assert_eq!(
        local.bridge.next_turn_text(session, "Go on."),
        "I declined Run npm install left-pad. use date-fns 3\nGo on."
    );
    assert_eq!(
        local.bridge.next_turn_text(session, "Again."),
        "Again.",
        "only once"
    );
    let stored = local.get(second["id"].as_str().unwrap());
    assert_eq!(stored["reason"], "use date-fns 3");
}

/// The turn ended, the person denied with a reason, and the host started again before the next
/// turn: the reason still opens it, once.
#[test]
fn a15_a_reason_kept_for_the_next_turn_survives_a_restart_of_the_host() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    let asked = local.ask_codex(
        session,
        1,
        COMMAND,
        command_request(
            &local.repo,
            "item-a15r",
            "npm install left-pad",
            "unknown",
            None,
        ),
    );
    local.decide(
        asked["id"].as_str().unwrap(),
        "deny",
        Some("use date-fns 3"),
        "a15-restart",
    );
    assert!(local.driven.steers().is_empty(), "no turn runs");
    let journal = std::sync::Arc::new(lemonade_host::journal::Shared::open(&local.root));
    let next = lemonade_host::approval::Approvals::new(&local.root)
        .connect(journal, std::sync::Arc::clone(&local.driven) as _);
    assert_eq!(
        next.next_turn_text(session, "Go on."),
        "I declined Run npm install left-pad. use date-fns 3\nGo on."
    );
    assert_eq!(next.next_turn_text(session, "Again."), "Again.");
}

#[test]
fn legacy_requests_get_the_legacy_answers_and_a_codex_reason_is_an_agent_claim() {
    let local = Local::new();
    let session = codex_session(&local, asking());
    let approval = local.ask_codex(
        session,
        11,
        "execCommandApproval",
        json!({"conversationId": "c", "callId": "call-1",
               "command": ["/bin/sh", "-lc", "make build"], "cwd": local.repo,
               "reason": "to build the parser"}),
    );
    assert_eq!(approval["title"]["text"], "Run make build");
    assert_eq!(
        approval["detail"]["reason"],
        json!({"text": "to build the parser", "provenance": "claim"})
    );
    local.decide(
        approval["id"].as_str().unwrap(),
        "allow",
        None,
        "legacy-allow",
    );
    let mut changes = serde_json::Map::new();
    changes.insert(
        local.repo.join("src/a.ts").to_string_lossy().into_owned(),
        json!({"add": {"content": "a\nb\n"}}),
    );
    let patch = local.ask_codex(
        session,
        12,
        "applyPatchApproval",
        json!({"conversationId": "c", "callId": "call-2", "fileChanges": changes}),
    );
    assert_eq!(patch["title"]["text"], "Write src/a.ts (new file, 2 lines)");
    local.decide(
        patch["id"].as_str().unwrap(),
        "denyStop",
        None,
        "legacy-stop",
    );
    assert_eq!(
        local.driven.answers(),
        vec![
            (session, json!(11), json!({"decision": "approved"})),
            (session, json!(12), json!({"decision": "abort"})),
        ]
    );
}

#[test]
fn the_tools_choice_makes_session_rules_and_a_risky_call_still_asks() {
    let local = Local::new();
    let session = codex_session(
        &local,
        json!({"edit": "allow", "bash": "allow", "web": "ask"}),
    );
    let ran = local.ask_codex(
        session,
        21,
        COMMAND,
        command_request(&local.repo, "item-t1", "npm test", "unknown", None),
    );
    assert_eq!(ran["state"], "approved");
    assert_eq!(ran["decidedBy"], "rule");
    assert_eq!(
        local.driven.answers(),
        vec![(session, json!(21), json!({"decision": "accept"}))]
    );
    let file = local.ask_codex(
        session,
        22,
        FILE,
        json!({"threadId": "thread-1", "turnId": "turn-1", "itemId": "no-item", "reason": null}),
    );
    assert_eq!(
        file["decidedBy"], "rule",
        "the Edit rule's ** covers a change it did not see"
    );
    let risky = local.ask_codex(
        session,
        23,
        COMMAND,
        command_request(&local.repo, "item-t2", "git push --force", "unknown", None),
    );
    assert_eq!(
        risky["state"], "pending",
        "risky calls still ask (section 7.4)"
    );
    let rules = local.rules();
    let session_rules: Vec<&Value> = rules
        .iter()
        .filter(|r| r["session"] == json!(session))
        .collect();
    assert_eq!(session_rules.len(), 2, "{rules:?}");
    assert!(
        session_rules
            .iter()
            .any(|r| r["toolName"] == "Edit" && r["match"] == json!({"pathGlob": "**"}))
    );
    assert!(
        session_rules
            .iter()
            .any(|r| r["toolName"] == "command" && r["match"] == json!({"any": true}))
    );
    // A removed Tools rule stays removed, and the next command asks.
    let bash = session_rules
        .iter()
        .find(|r| r["toolName"] == "command")
        .unwrap();
    local.ok(
        "approval.removeRule",
        json!({"rule": bash["id"], "change": "rm-bash"}),
    );
    let asked = local.ask_codex(
        session,
        24,
        COMMAND,
        command_request(&local.repo, "item-t3", "npm test", "unknown", None),
    );
    assert_eq!(asked["state"], "pending");
    assert!(local.rules().iter().all(|r| r["id"] != bash["id"]));
}

// ---------------------------------------------------------------------------- stand-in Codex

fn start_codex(rig: &mut Rig, prompt: &str, change: &str) -> (Client, String, i64) {
    start_codex_with(rig, prompt, change, None)
}

/// With a Tools choice of its own (section 7.4); the default lets edits through without asking.
fn start_codex_with(
    rig: &mut Rig,
    prompt: &str,
    change: &str,
    tools: Option<Value>,
) -> (Client, String, i64) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let mut params = json!({"workspace": workspace, "tool": "codex", "mode": "direct",
                            "prompt": prompt, "change": change});
    if let Some(tools) = tools {
        params["tools"] = tools;
    }
    let started = client.ok("session.start", params);
    let session = started["session"].as_i64().unwrap();
    (client, workspace, session)
}

fn pending_of(client: &mut Client, session: i64) -> Value {
    wait_for(20 * SECOND, "the stand-in's approval", || {
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| a["session"] == json!(session))
                    .cloned()
            })
    })
}

fn decided_with(rig: &Rig, word: &str) -> bool {
    rig.position("in", |m| m["result"]["decision"] == word)
        .is_some()
}

fn standin_a3() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"approve": {}}, {"run": "touch blocked.txt"},
               {"result": "Done."}]),
    );
    let (mut client, _workspace, session) = start_codex(&mut rig, "Touch it", "a3-start");
    let approval = pending_of(&mut client, session);
    assert_eq!(approval["title"]["text"], "Run touch blocked.txt");
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "deny", "change": "a3-standin"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(decided_with(&rig, "decline"));
    assert!(!rig.repo.join("blocked.txt").exists());
}

fn standin_a4() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"approve": {}},
               {"write": {"path": "notes.txt", "text": "hello"}}, {"result": "Done."}]),
    );
    // Edits ask: the default Tools choice (edit allow) would approve the file change by itself.
    let tools = json!({"edit": "ask", "bash": "ask", "web": "ask"});
    let (mut client, _workspace, session) =
        start_codex_with(&mut rig, "Write it", "a4-start", Some(tools));
    let approval = pending_of(&mut client, session);
    let item = rig
        .traffic("out")
        .into_iter()
        .find(|m| m["method"] == "item/started" && m["params"]["item"]["type"] == "fileChange")
        .expect("the fileChange item");
    assert_eq!(
        approval["detail"]["diff"],
        item["params"]["item"]["changes"][0]["diff"]
    );
    assert_eq!(approval["detail"]["files"][0]["path"], "notes.txt");
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "a4-standin"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(decided_with(&rig, "accept"));
    assert!(rig.repo.join("notes.txt").exists());
}

fn standin_a5_codex() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"approve": {}}, {"run": "touch stopped.txt"},
               {"result": "Done."}]),
    );
    let (mut client, _workspace, session) = start_codex(&mut rig, "Touch it", "a5c-start");
    let approval = pending_of(&mut client, session);
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "denyStop", "change": "a5c-standin"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(decided_with(&rig, "cancel"));
    assert!(!rig.repo.join("stopped.txt").exists());
}

fn standin_a15() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"approve": {}}, {"run": "npm install date-fns@4"},
               {"sleep": 3000}, {"result": "First."},
               {"expect": "user"}, {"approve": {}}, {"run": "npm install left-pad"},
               {"result": "Second."},
               {"expect": "user"}, {"result": "Third."}]),
    );
    let (mut client, _workspace, session) = start_codex(&mut rig, "Install it", "a15-start");
    let first = pending_of(&mut client, session);
    client.ok(
        "approval.decide",
        json!({"approval": first["id"], "decision": "deny", "reason": "use date-fns 3",
               "change": "a15-first"}),
    );
    wait_for(20 * SECOND, "the steer", || {
        rig.position("in", |m| {
            m["method"] == "turn/steer"
                && m["params"]["input"][0]["text"]
                    == "I declined Run npm install date-fns@4. use date-fns 3"
        })
    });
    assert!(decided_with(&rig, "decline"));
    client.wait_state(session, "idle", 20 * SECOND);
    // The second request waits while the person interrupts the turn: it ends with the turn, and
    // a denial that comes later is refused instead of reaching nobody (section 8.6).
    client.ok(
        "session.send",
        json!({"session": session, "text": "Now the second.", "change": "a15-send"}),
    );
    let second = pending_of(&mut client, session);
    client.ok(
        "session.interrupt",
        json!({"session": session, "change": "a15-interrupt"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    // The idle session waits for nothing: no request of it is left, and its activity says so.
    let left = client.ok("approval.list", json!({"state": "pending"}));
    assert_eq!(left["approvals"], json!([]), "{left}");
    let workspace = rig.workspace(&mut client);
    let view = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    let now = &view["session"]["now"];
    assert_eq!(now["activity"], "idle", "{now}");
    assert_eq!(now["approval"], Value::Null, "{now}");
    let (kind, message) = client.refused(
        "approval.decide",
        json!({"approval": second["id"], "decision": "deny", "reason": "use date-fns 3",
               "change": "a15-second"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "stale",
            "The reply that asked this ended before you answered. Nothing was allowed or denied."
        )
    );
    client.ok(
        "session.send",
        json!({"session": session, "text": "Go on.", "change": "a15-next"}),
    );
    wait_for(20 * SECOND, "the next turn", || {
        rig.position("in", |m| {
            m["method"] == "turn/start" && m["params"]["input"][0]["text"] == "Go on."
        })
    });
}

#[test]
fn a3_standin_codex_denied_command_gets_decline_and_does_not_run() {
    standin_a3();
}

#[test]
fn a4_standin_codex_file_change_shows_the_item_diff() {
    standin_a4();
}

#[test]
fn a5_standin_codex_deny_and_stop_answers_cancel() {
    standin_a5_codex();
}

#[test]
fn a15_standin_codex_denial_reason_is_steered_and_a_request_ends_with_its_turn() {
    standin_a15();
}
