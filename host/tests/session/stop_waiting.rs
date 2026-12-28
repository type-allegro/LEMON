//! `Stop this reply` while a request of Claude Code waits (docs/extension.md sections 4.12 and 7.2):
//! the agent answers the interrupt with the words of a refusal and nothing that says who refused.
//! The command never ran, so no reader takes it for one that failed.
use super::support::*;
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);

/// The command event of a session.
fn command(client: &mut Client, workspace: &str, session: i64) -> Value {
    let events = client.events(workspace);
    let found = events
        .iter()
        .find(|e| e["session"] == json!(session) && e["kind"] == "command");
    found.cloned().unwrap_or(Value::Null)
}

#[test]
fn a_turn_stopped_while_its_request_waits_leaves_a_command_that_did_not_run() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"approve": {"tool": "Bash", "input": {"command": "npm test"}}},
            {"run": "npm test"},
            {"result": "Over"},
            {"expect": "user"},
            {"result": "Still here."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct",
               "prompt": "Run the tests", "change": "waiting-start"}),
    );
    let session = started["session"].as_i64().unwrap();
    let pending = json!({"workspace": workspace, "state": "pending"});
    wait_for(20 * SECOND, "the request", || {
        let list = client.ok("approval.list", pending.clone());
        (list["approvals"].as_array()?.len() == 1).then_some(())
    });
    client.ok(
        "session.interrupt",
        json!({"session": session, "change": "waiting-stop"}),
    );
    client.wait_state(session, "idle", 10 * SECOND);
    let event = wait_for(10 * SECOND, "the end of the call", || {
        let event = command(&mut client, &workspace, session);
        (event["detail"]["failed"] == true).then_some(event)
    });
    assert_eq!(event["summary"], "Did not run npm test (not allowed)");
    assert_eq!(event["summaryCode"]["code"], "summary.command.notRun");
    assert_eq!(event["detail"]["declined"], true, "{event}");
    assert_eq!(event["detail"]["check"], false, "{event}");
    let shown = client.show(session);
    assert_eq!(shown["episodes"][0]["counts"]["failures"], 0, "{shown}");
    assert_eq!(shown["session"]["counts"]["failures"], 0, "{shown}");
    assert_eq!(shown["session"]["verification"]["state"], "none", "{shown}");
    let since = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 100}),
    );
    let steps = since["steps"].as_array().unwrap();
    assert!(steps.iter().all(|s| s["kind"] != "verify"), "{steps:?}");
    // The stand-in went on in the same process, as Claude Code does.
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go on", "change": "waiting-next"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    client.wait_state(session, "idle", 10 * SECOND);
    assert_eq!(rig.agent_pids().len(), 1);
}
