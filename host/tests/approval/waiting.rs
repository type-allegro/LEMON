//! `waiting` of a driven session (docs/extension.md section 7.1): it holds while an approval or a
//! question of the session is pending, for every tool, and every change of it is a newer row. And
//! what the person stopped while it waited is withdrawn, not expired (section 8.6).
use super::support::{Client, Rig};
use serde_json::{Value, json};
use std::time::Duration;

use super::claude::Mcp;
use super::local::wait_for;

const SECOND: Duration = Duration::from_secs(1);

fn rig() -> Rig {
    let mut rig = Rig::new();
    if cfg!(windows) {
        rig.root = rig.home.join("lemon");
        std::fs::create_dir_all(&rig.root).unwrap();
    }
    rig
}

fn start(rig: &Rig, client: &mut Client, tool: &str) -> (String, i64) {
    let workspace = rig.workspace(client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go",
               "tools": {"edit": "ask", "bash": "ask", "web": "ask"}, "change": "w-start"}),
    );
    (workspace, started["session"].as_i64().unwrap())
}

/// The one pending request of `list` (`approval.list` or `question.list`).
fn pending(client: &mut Client, method: &str) -> Value {
    let name = method.replace(".list", "s");
    wait_for(20 * SECOND, "the request", || {
        let all = client.ok(method, json!({}))[&name].clone();
        let waits = |r: &&Value| r["state"] == "pending";
        all.as_array().unwrap().iter().find(waits).cloned()
    })
}

/// Waits until the row a window and `lemonade sessions` read says `state`, newer than `after`.
/// Returns its `seq`.
fn row(client: &mut Client, workspace: &str, session: i64, state: &str, after: i64) -> i64 {
    let mut last = Value::Null;
    let started = std::time::Instant::now();
    loop {
        let list = client.ok(
            "journal.sessions",
            json!({"workspace": workspace, "limit": 50}),
        );
        let found = list["sessions"].as_array().unwrap().iter();
        for row in found.filter(|s| s["id"] == json!(session)) {
            last = json!([row["process"]["state"], row["seq"]]);
            if row["process"]["state"] == state && row["seq"].as_i64() > Some(after) {
                return row["seq"].as_i64().unwrap();
            }
        }
        assert!(
            started.elapsed() < 10 * SECOND,
            "not {state} after {after}: {last}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn ask_decision(question: &str) -> Value {
    json!({"mcp": {"tool": "ask_decision", "arguments": {"question": question,
        "options": [{"label": "SQLite", "value": "sqlite"}, {"label": "Files", "value": "files"}]}}})
}

/// The turn of `tool` asks for a command and then for a decision, and works 5 s after each answer,
/// so that a reader on a busy computer sees every state.
fn waits_and_runs(tool: &str, name: &str) {
    let mut rig = rig();
    rig.scenario(
        name,
        json!([
            {"expect": "user"},
            {"approve": {"tool": "Bash"}},
            {"run": "echo one"},
            {"sleep": 5000},
            ask_decision("Which store?"),
            {"sleep": 5000},
            {"result": "Done."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = start(&rig, &mut client, tool);
    let approval = pending(&mut client, "approval.list");
    let seq = row(&mut client, &workspace, session, "waiting", 0);
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "w-allow"}),
    );
    let seq = row(&mut client, &workspace, session, "running", seq);
    let question = pending(&mut client, "question.list");
    let seq = row(&mut client, &workspace, session, "waiting", seq);
    client.ok(
        "question.answer",
        json!({"question": question["id"], "option": 0, "change": "w-answer"}),
    );
    let seq = row(&mut client, &workspace, session, "running", seq);
    row(&mut client, &workspace, session, "idle", seq);
}

#[test]
fn a29_claude_code_waits_while_its_approval_or_question_does_and_runs_with_the_answer() {
    waits_and_runs("claude-code", "claude");
}

#[test]
fn a29_codex_waits_while_its_approval_or_question_does_and_runs_with_the_answer() {
    waits_and_runs("codex", "codex");
}

#[test]
fn a30_a_turn_the_person_stopped_withdraws_its_request_whichever_line_comes_first() {
    let mut rig = rig();
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"approve": {"tool": "Bash", "input": {"command": "npm publish"}}},
            {"run": "npm publish"},
            {"result": "Over"},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = start(&rig, &mut client, "claude-code");
    let approval = pending(&mut client, "approval.list");
    let seq = row(&mut client, &workspace, session, "waiting", 0);
    client.ok(
        "session.interrupt",
        json!({"session": session, "change": "w-stop"}),
    );
    row(&mut client, &workspace, session, "idle", seq);
    let gone = wait_for(10 * SECOND, "the end of the request", || {
        let all = client.ok("approval.list", json!({}))["approvals"].clone();
        let found = all.as_array().unwrap().iter();
        found
            .into_iter()
            .find(|a| a["id"] == approval["id"] && a["state"] != "pending")
            .cloned()
    });
    assert_eq!(gone["state"], "cancelled", "{gone}");
    let events = client.events(&workspace);
    let says = |code: &str| events.iter().any(|e| e["summaryCode"]["code"] == code);
    assert!(says("approval.event.withdrawn"), "{events:?}");
    assert!(!says("approval.event.expired"), "{events:?}");
    // Nobody answered it, here or anywhere else.
    let steps = wait_for(10 * SECOND, "the step of the request", || {
        let shown = client.ok(
            "journal.session",
            json!({"workspace": workspace, "id": session}),
        )["steps"]
            .to_string();
        shown.contains("npm publish").then_some(shown)
    });
    assert!(steps.contains("Not answered: "), "{steps}");
    assert!(!steps.contains("Declined outside LEMON"), "{steps}");
}

#[test]
fn a31_a_request_that_ends_without_an_answer_ends_the_wait_and_so_does_a_question_left_open() {
    let mut rig = rig();
    let call = json!({"emit": {"type": "assistant", "session_id": "{{session}}", "parent_tool_use_id": null,
        "message": {"id": "msg-w", "role": "assistant", "content": [
            {"type": "tool_use", "id": "call-w", "name": "Bash", "input": {"command": "echo late"}}]}}});
    let result = json!({"emit": {"type": "user", "session_id": "{{session}}", "parent_tool_use_id": null,
        "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "call-w", "is_error": true, "content": "gone"}]}}});
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, call, {"sleep": 5000}, result, {"sleep": 30000},
               {"result": "Done."}, {"expect": "user"}]),
    );
    let mut client = rig.serve();
    let (workspace, session) = start(&rig, &mut client, "claude-code");
    let mut server = Mcp::of(&rig, Some(session));
    server.hello("claude-code");
    server.ask(2, "Bash", &json!({"command": "echo late"}), "call-w");
    pending(&mut client, "approval.list");
    let seq = row(&mut client, &workspace, session, "waiting", 0);
    // The call has a result, and nobody answered: the request expires and the turn goes on.
    let seq = row(&mut client, &workspace, session, "running", seq);
    let link = json!({"session": session, "cwd": rig.repo, "client": {"name": "claude-code"},
                      "ancestry": []});
    let ask = ask_decision("Which store?")["mcp"].clone();
    client.ok(
        "mcp.call",
        json!({"tool": ask["tool"], "arguments": ask["arguments"], "client": link["client"],
               "link": link}),
    );
    let question = pending(&mut client, "question.list");
    let seq = row(&mut client, &workspace, session, "waiting", seq);
    // Its call is over and the question stays open: the agent works on.
    client.ok(
        "mcp.call",
        json!({"tool": "leave", "arguments": {"question": question["id"]},
               "client": link["client"], "link": link}),
    );
    row(&mut client, &workspace, session, "running", seq);
    assert_eq!(
        pending(&mut client, "question.list")["id"],
        question["id"],
        "it can still be answered"
    );
    client.ok(
        "session.stop",
        json!({"session": session, "change": "w-end"}),
    );
}
