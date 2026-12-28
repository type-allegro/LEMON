//! A10, A11 and A17 (docs/extension.md sections 8.6 to 8.8): two decisions at once, a session
//! that ends, and a request that waits with nobody connected.
use super::local::{Local, command_request, process};
use super::support::{Client, Rig};
use lemonade_host::{approval::Approvals, journal::Shared};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Barrier},
    thread,
    time::{Duration, Instant},
};

const SECOND: Duration = Duration::from_secs(1);

#[test]
fn a10_of_two_decisions_at_once_one_applies_and_the_other_is_stale() {
    let local = Arc::new(Local::new());
    let session = local.session("claude-code", None);
    for round in 0..5 {
        let asked = local.ask_claude(
            session,
            "Bash",
            json!({"command": format!("touch r{round}.txt")}),
            &format!("race-{round}"),
        );
        let id = asked["approval"]["id"].as_str().unwrap().to_owned();
        let barrier = Arc::new(Barrier::new(2));
        let racers: Vec<_> = [("allow", "a"), ("deny", "b")]
            .into_iter()
            .map(|(decision, side)| {
                let local = Arc::clone(&local);
                let barrier = Arc::clone(&barrier);
                let id = id.clone();
                let change = format!("race-{round}-{side}");
                thread::spawn(move || {
                    barrier.wait();
                    local.tried(
                        "approval.decide",
                        json!({"approval": id, "decision": decision, "change": change}),
                    )
                })
            })
            .collect();
        let results: Vec<_> = racers.into_iter().map(|r| r.join().unwrap()).collect();
        let applied: Vec<&Value> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
        let stale: Vec<_> = results.iter().filter_map(|r| r.as_ref().err()).collect();
        assert_eq!(applied.len(), 1, "{results:?}");
        assert_eq!(stale.len(), 1, "{results:?}");
        assert_eq!(stale[0].kind.as_str(), "stale");
        let stored = local.get(&id);
        let state = stored["state"].as_str().unwrap();
        assert_eq!(
            stale[0].message,
            format!("This request was already {state}.")
        );
        assert_eq!(stale[0].approval.as_deref(), Some(&stored));
        assert_eq!(
            &stored, applied[0],
            "the stored approval is the one applied"
        );
        // The winner's change repeated returns the stored result.
        let winner = if stored["decision"] == "allow" {
            "a"
        } else {
            "b"
        };
        let again = local.ok(
            "approval.decide",
            json!({"approval": id, "decision": stored["decision"],
                   "change": format!("race-{round}-{winner}")}),
        );
        assert_eq!(again, stored);
    }
}

#[test]
fn a11_a_session_that_ends_expires_its_pending_approvals_and_the_waiter_hears_why() {
    let local = Arc::new(Local::new());
    let session = local.session(
        "claude-code",
        Some(process(
            &local.repo,
            json!({"edit": "ask", "bash": "ask", "web": "ask"}),
        )),
    );
    let asked = local.ask_claude(session, "Bash", json!({"command": "npm publish"}), "end-1");
    let id = asked["approval"]["id"].as_str().unwrap().to_owned();
    let waiter = {
        let local = Arc::clone(&local);
        let id = id.clone();
        thread::spawn(move || {
            let started = Instant::now();
            let decided = local.wait(&id, 15_000);
            (decided, started.elapsed())
        })
    };
    thread::sleep(Duration::from_millis(300));
    local.set_state(session, "ended");
    let (decided, took) = waiter.join().unwrap();
    assert!(took < 5 * SECOND, "the waiter woke up: {took:?}");
    assert_eq!(decided.len(), 1);
    assert_eq!(decided[0]["decision"], "deny");
    assert_eq!(decided[0]["message"], "The session ended.");
    assert_eq!(decided[0]["approval"]["state"], "expired");
    assert!(decided[0]["approval"]["decidedBy"].is_null());
    let events = local.events();
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "approval" && e["detail"]["phase"] == "expired"),
        "the timeline says it expired"
    );
    // A Codex request of an ended session expires the same way.
    let codex = local.session(
        "codex",
        Some(process(
            &local.repo,
            json!({"edit": "ask", "bash": "ask", "web": "ask"}),
        )),
    );
    let pending = local.ask_codex(
        codex,
        1,
        "item/commandExecution/requestApproval",
        command_request(&local.repo, "item-end", "npm publish", "unknown", None),
    );
    local.set_state(codex, "ended");
    let listed = local.get(pending["id"].as_str().unwrap());
    assert_eq!(listed["state"], "expired");
}

#[test]
fn a17_a_request_waits_with_nobody_connected_and_survives_a_host_restart() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let asked = local.ask_claude(
        session,
        "Bash",
        json!({"command": "make release"}),
        "wait-1",
    );
    let id = asked["approval"]["id"].as_str().unwrap().to_owned();
    // Nobody decides: the agent's call keeps waiting.
    assert!(local.wait(&id, 2000).is_empty());
    // A new host on the same root still holds it.
    let journal = Arc::new(Shared::open(&local.root));
    let approvals = Approvals::new(&local.root);
    let call = |method: &str, params: Value| {
        lemonade_host::approval::call_method(
            &approvals,
            &journal,
            method,
            &params,
            super::local::now(),
        )
        .unwrap()
    };
    let pending = call("approval.list", json!({"state": "pending"}));
    assert_eq!(pending["approvals"][0]["id"], json!(id));
    call(
        "approval.decide",
        json!({"approval": id, "decision": "allow", "change": "a17-allow"}),
    );
    let decided = call("approval.wait", json!({"ids": [id], "timeoutMs": 1000}));
    assert_eq!(decided["decided"][0]["decision"], "allow");
}

// ---------------------------------------------------------------------------- stand-in

fn standin_a17() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"approve": {"tool": "Bash"}}, {"run": "touch later.txt"},
               {"result": "Done."}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct",
               "prompt": "Touch it later", "change": "a17-start"}),
    );
    let session = started["session"].as_i64().unwrap();
    let pending = |client: &mut Client| -> Option<Value> {
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| a["session"] == json!(session))
                    .cloned()
            })
    };
    let deadline = Instant::now() + 20 * SECOND;
    while pending(&mut client).is_none() {
        assert!(Instant::now() < deadline, "the request came");
        thread::sleep(Duration::from_millis(50));
    }
    // No extension is connected for 60 s.
    drop(client);
    thread::sleep(60 * SECOND);
    let mut client = rig.client();
    let since = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 1000}),
    );
    assert!(since["last"].as_i64().unwrap() > 0);
    let approval = pending(&mut client).expect("still pending after 60 s");
    assert!(
        !rig.repo.join("later.txt").exists(),
        "the stand-in still waits"
    );
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "a17-standin"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(rig.repo.join("later.txt").exists());
}

#[test]
fn a17_standin_claude_code_waits_60_seconds_with_no_client_then_continues() {
    standin_a17();
}
