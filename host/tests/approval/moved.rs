//! A session's `seq` moves with every change of its approvals (docs/extension.md section 5.2): a
//! client that has the session open reads it again only then, and shows or takes away the card.
use super::local::{Local, command_request, now, process, wait_for};
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);

/// The `seq` of a session and of an approval, as a client reads them.
fn seqs(local: &Local, session: i64, approval: &str) -> (i64, i64) {
    let workspace = local.workspace.clone();
    let since = local
        .journal
        .with(|j| j.since(&workspace, 0, 1000, now()))
        .unwrap();
    let since = serde_json::to_value(since).unwrap();
    let of = since["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == json!(session))
        .unwrap_or_else(|| panic!("no session {session}"))["seq"]
        .as_i64()
        .unwrap();
    (of, local.get(approval)["seq"].as_i64().unwrap())
}

fn asking(local: &Local, actor: &str) -> i64 {
    let ask = json!({"edit": "ask", "bash": "ask", "web": "ask"});
    local.session(actor, Some(process(&local.repo, ask)))
}

fn id(asked: &Value) -> String {
    asked["approval"]["id"].as_str().unwrap().to_owned()
}

#[test]
fn the_seq_of_a_session_moves_with_each_change_of_its_approvals() {
    let local = Local::new();
    let session = asking(&local, "claude-code");
    let asked = id(&local.ask_claude(session, "Bash", json!({"command": "npm test"}), "m-1"));
    let (requested, approval) = seqs(&local, session, &asked);
    assert!(requested > approval, "the request");

    local.decide(&asked, "allow", None, "m-allow");
    let (decided, approval) = seqs(&local, session, &asked);
    assert!(decided > requested && decided > approval, "the decision");

    // The session ends, and the request with it.
    let asked = id(&local.ask_claude(session, "Bash", json!({"command": "npm ci"}), "m-2"));
    let (waiting, _) = seqs(&local, session, &asked);
    local.set_state(session, "ended");
    assert_eq!(local.wait(&asked, 5_000)[0]["approval"]["state"], "expired");
    let (expired, approval) = seqs(&local, session, &asked);
    assert!(expired > waiting && expired > approval, "the expiry");

    // Codex took the request back, as at the end of its turn.
    let session = asking(&local, "codex");
    let params = command_request(&local.repo, "item-1", "touch m.txt", "unknown", None);
    let asked = local.ask_codex(session, 9, "item/commandExecution/requestApproval", params);
    let asked = asked["id"].as_str().unwrap().to_owned();
    let (waiting, approval) = seqs(&local, session, &asked);
    assert!(waiting > approval, "the Codex request");
    local.bridge.resolved(session, &json!(9));
    wait_for(5 * SECOND, "the cancel", || {
        (local.get(&asked)["state"] == "cancelled").then_some(())
    });
    let (cancelled, approval) = seqs(&local, session, &asked);
    assert!(cancelled > waiting && cancelled > approval, "the cancel");
}

#[test]
fn the_seq_of_a_session_moves_when_a_restarted_host_expires_its_approvals() {
    let local = Local::new();
    let session = asking(&local, "claude-code");
    let asked = id(&local.ask_claude(session, "Bash", json!({"command": "npm test"}), "m-3"));
    let recovered = local.journal.with(|j| j.recover_driven(now())).unwrap();
    assert_eq!(recovered, [session]);
    assert_eq!(local.get(&asked)["state"], "expired");
    let (session, approval) = seqs(&local, session, &asked);
    assert!(
        session > approval,
        "the session was read before its approval ended"
    );
}

#[test]
fn an_answer_that_comes_too_late_moves_nothing() {
    let local = Local::new();
    let session = asking(&local, "claude-code");
    let asked = id(&local.ask_claude(session, "Bash", json!({"command": "npm test"}), "m-4"));
    local.decide(&asked, "allow", None, "m-first");
    let (decided, _) = seqs(&local, session, &asked);
    let late = json!({"approval": asked, "decision": "deny", "change": "m-late"});
    assert_eq!(local.refused("approval.decide", late).0, "stale");
    assert_eq!(seqs(&local, session, &asked).0, decided);
}
