//! Who ended a Run agent's session (docs/extension.md sections 7.1 and 9.4): a stop the person
//! asked for (`session.stop` from a client, or the agent card's `Stop`, `coderun.cancel
//! { agent }`) has no reason and reads `Stopped by you`; a session the Run ends itself after
//! apply, reject, `Cancel Run` or a recheck names that reason in its `stop` event and gives no
//! fact of the person.
use super::support::{Client, Rig, two_agents, wait_for, writes};
use serde_json::{Value, json};
use std::time::Duration;

/// The agents' sessions of a Run, in letter order.
fn sessions(run: &Value) -> Vec<i64> {
    run["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["session"].as_i64().expect("the agent has a session"))
        .collect()
}

/// The `stop` events and the steps of a session, once it has ended.
fn ended(client: &mut Client, workspace: &str, session: i64) -> (Vec<Value>, Vec<String>) {
    wait_for(Duration::from_secs(30), "the session ended", || {
        let view = client.ok(
            "journal.session",
            json!({"workspace": workspace, "id": session}),
        );
        (view["session"]["state"] == "ended").then(|| {
            let stops = view["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| e["kind"] == "session" && e["detail"]["phase"] == "stop")
                .cloned()
                .collect();
            let steps = view["steps"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| {
                    format!(
                        "{} {}",
                        s["provenance"].as_str().unwrap_or(""),
                        s["text"].as_str().unwrap_or("")
                    )
                })
                .collect();
            (stops, steps)
        })
    })
}

/// Each agent's session of `run` was ended by LEMON for `reason`: its `stop` event says so and
/// no step says the person stopped or paused it.
fn ended_by_lemon(client: &mut Client, workspace: &str, run: &Value, reason: &str) {
    for session in sessions(run) {
        let (stops, steps) = ended(client, workspace, session);
        assert!(!stops.is_empty(), "session {session} has a stop event");
        for stop in &stops {
            assert_eq!(
                stop["detail"]["reason"], reason,
                "session {session}: {stop}"
            );
        }
        assert!(
            !steps
                .iter()
                .any(|s| s.ends_with("Stopped by you") || s.ends_with("Paused by you")),
            "session {session} ({reason}): {steps:#?}"
        );
    }
}

/// A session the person stopped: its first `stop` event has no reason and its steps say
/// `Stopped by you` as a fact.
fn stopped_by_person(client: &mut Client, workspace: &str, session: i64) {
    let (stops, steps) = ended(client, workspace, session);
    let first = stops.first().expect("a stop event");
    assert!(
        first["detail"]["reason"].is_null(),
        "session {session}: {first}"
    );
    assert!(
        steps.iter().any(|s| s == "fact Stopped by you"),
        "session {session}: {steps:#?}"
    );
}

fn verified_pair(rig: &mut Rig, tag: &str) -> (Client, String, Value) {
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(
        &workspace,
        two_agents(),
        "git --version",
        &format!("start-{tag}"),
    );
    let id = run["id"].as_str().unwrap().to_owned();
    let verified = client.wait_state(&id, "verified");
    (client, workspace, verified)
}

/// Two agents that stay in their turn, both running.
fn running_pair(rig: &mut Rig, tag: &str) -> (Client, String, Value) {
    rig.scenario("claude", None, writes(60_000, &[("a.txt", "late a\n")]));
    rig.scenario("codex", None, writes(60_000, &[("b.txt", "late b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(
        &workspace,
        two_agents(),
        "git --version",
        &format!("start-{tag}"),
    );
    let id = run["id"].as_str().unwrap().to_owned();
    let running = client.wait_run(&id, "both agents running", |r| {
        r["agents"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["state"] == "running" && a["session"].is_i64())
    });
    (client, workspace, running)
}

#[test]
fn an_applied_run_ends_its_agents_as_run_applied_not_stopped_by_you() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) = verified_pair(&mut rig, "applied");
    let id = run["id"].as_str().unwrap();
    client.approve(id, None, "approve-ended").unwrap();
    assert_eq!(client.show(id)["state"], "approved");
    ended_by_lemon(&mut client, &workspace, &run, "run-applied");
}

#[test]
fn a_rejected_run_ends_its_agents_as_run_rejected() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) = verified_pair(&mut rig, "rejected");
    let id = run["id"].as_str().unwrap();
    client.ok(
        "coderun.reject",
        json!({"run": id, "command": "reject-ended"}),
    );
    ended_by_lemon(&mut client, &workspace, &run, "run-rejected");
}

#[test]
fn cancel_run_ends_its_working_agents_as_run_cancelled() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) = running_pair(&mut rig, "cancelled");
    let id = run["id"].as_str().unwrap();
    client.ok(
        "coderun.cancel",
        json!({"run": id, "command": "cancel-ended"}),
    );
    client.wait_state(id, "cancelled");
    ended_by_lemon(&mut client, &workspace, &run, "run-cancelled");
}

#[test]
fn a_cancelled_run_leaves_no_request_and_its_sessions_say_they_ended() {
    let mut rig = Rig::new();
    let asks = |command: &str| {
        json!([{"expect": "user"}, {"approve": {"tool": "Bash"}}, {"run": command},
               {"result": "Done with the task."}])
    };
    rig.scenario("claude", None, asks("npm publish"));
    rig.scenario("codex", None, asks("npm version"));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-waiting");
    let id = run["id"].as_str().unwrap().to_owned();
    let list = |client: &mut Client| {
        client.ok("approval.list", json!({}))["approvals"]
            .as_array()
            .unwrap()
            .clone()
    };
    wait_for(Duration::from_secs(60), "both agents wait", || {
        (list(&mut client)
            .iter()
            .filter(|a| a["state"] == "pending")
            .count()
            == 2)
            .then_some(())
    });
    let run = client.wait_run(&id, "both agents have a session", |r| {
        let agents = r["agents"].as_array().unwrap();
        agents.iter().all(|a| a["session"].is_i64())
    });
    for session in sessions(&run) {
        let view = client.ok(
            "journal.session",
            json!({"workspace": workspace, "id": session}),
        );
        assert_eq!(view["session"]["now"]["activity"], "approval", "{view}");
    }
    let mut read = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 1000}),
    )["last"]
        .as_i64()
        .unwrap();
    client.ok(
        "coderun.cancel",
        json!({"run": id, "command": "cancel-waiting"}),
    );
    // As a window follows the journal: no record of a session says that it ended and waits.
    let mut over = std::collections::BTreeMap::new();
    wait_for(Duration::from_secs(30), "both sessions ended", || {
        let news = client.ok(
            "journal.since",
            json!({"workspace": workspace, "after": read, "limit": 1000}),
        );
        read = news["last"].as_i64().unwrap();
        for session in news["sessions"].as_array().unwrap() {
            if session["state"] == "ended" {
                over.insert(session["id"].as_i64().unwrap(), session["now"].clone());
                assert_eq!(session["now"]["activity"], "ended", "{session}");
            }
        }
        (over.len() == 2 && list(&mut client).iter().all(|a| a["state"] != "pending")).then_some(())
    });
    client.wait_state(&id, "cancelled");
    for session in sessions(&run) {
        ended(&mut client, &workspace, session);
        let view = client.ok(
            "journal.session",
            json!({"workspace": workspace, "id": session}),
        );
        let now = &view["session"]["now"];
        assert_eq!(now["activity"], "ended", "session {session}: {now}");
        assert_eq!(now["approval"], Value::Null, "session {session}: {now}");
    }
    for approval in list(&mut client) {
        assert_ne!(approval["state"], "pending", "{approval}");
    }
}

#[test]
fn a_rechecked_run_ends_its_agents_as_run_superseded() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) = verified_pair(&mut rig, "superseded");
    let id = run["id"].as_str().unwrap();
    // The person changes a file after the start: the Run is stale and is rebuilt.
    rig.file("README.md", "changed by the person\n");
    client.wait_run(id, "stale", |r| r["stale"] == true);
    client.ok(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-ended"}),
    );
    assert_eq!(client.show(id)["state"], "superseded");
    ended_by_lemon(&mut client, &workspace, &run, "run-superseded");
}

#[test]
fn the_cards_stop_and_a_clients_session_stop_are_stopped_by_you() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) = running_pair(&mut rig, "person");
    let id = run["id"].as_str().unwrap();
    let [a, b] = sessions(&run)[..] else {
        panic!("two agents: {run}")
    };
    // The agent card's Stop: `coderun.cancel` with the agent.
    client.ok(
        "coderun.cancel",
        json!({"run": id, "agent": "a", "command": "card-stop-a"}),
    );
    // The session window's Stop: `session.stop` from a client.
    client.ok(
        "session.stop",
        json!({"session": b, "change": "person-stop-b"}),
    );
    stopped_by_person(&mut client, &workspace, a);
    stopped_by_person(&mut client, &workspace, b);
}
