//! A driven Codex session whose agent starts a sub-agent (docs/extension.md section 7.3): the
//! sub-agent is another thread of the same app-server, and only the session's own thread says
//! when the person's turn begins and ends.
use super::support::*;
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);
const SUB: &str = "thread-subagent";

fn turn_of_sub(method: &str, status: &str) -> Value {
    json!({"emit": {"method": method, "params": {"threadId": SUB,
        "turn": {"id": "turn-subagent", "status": status, "items": []}}}})
}

fn command_of_sub() -> Value {
    json!({"emit": {"method": "item/started", "params": {"threadId": SUB, "turnId": "turn-subagent",
        "item": {"type": "commandExecution", "id": "item-subagent", "command": "npm test",
        "cwd": "/", "processId": null, "status": "inProgress", "commandActions": [],
        "aggregatedOutput": null, "exitCode": null, "durationMs": null}}}})
}

/// Waits until the host stored the message `text`: everything the agent sent before it is read.
fn read_to(client: &mut Client, workspace: &str, session: i64, text: &str) {
    wait_for(20 * SECOND, text, || {
        client
            .events(workspace)
            .iter()
            .any(|e| e["session"] == json!(session) && e["detail"]["text"] == text)
            .then_some(())
    });
}

fn started(rig: &Rig, client: &mut Client, change: &str) -> (String, i64) {
    let workspace = rig.workspace(client);
    let session = client.ok("session.start", start_params(&workspace, "codex", change))["session"]
        .as_i64()
        .unwrap();
    (workspace, session)
}

#[test]
fn the_end_of_a_subagents_turn_leaves_the_persons_turn_and_its_request() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            {"emit": {"id": 70, "method": "item/commandExecution/requestApproval", "params": {
                "threadId": "{{thread}}", "turnId": "{{turn}}", "itemId": "item-main",
                "command": "npm publish", "cwd": null,
                "commandActions": [{"type": "unknown", "command": "npm publish"}]}}},
            turn_of_sub("turn/started", "inProgress"),
            {"text": "The helper began."},
            {"sleep": 1500},
            turn_of_sub("turn/completed", "completed"),
            {"text": "The helper is done."},
            {"sleep": 6000},
            {"result": "Done."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = started(&rig, &mut client, "threads-request");
    let shown = |client: &mut Client| client.show(session)["session"].clone();

    read_to(&mut client, &workspace, session, "The helper began.");
    let began = shown(&mut client);
    let turn = began["process"]["turn"].clone();
    assert!(turn.is_string(), "{began}");
    assert_ne!(turn, "turn-subagent", "a message would steer the helper");

    read_to(&mut client, &workspace, session, "The helper is done.");
    let after = shown(&mut client);
    assert_eq!(after["process"]["turn"], turn, "{after}");
    assert_eq!(after["process"]["state"], "waiting", "{after}");
    assert_eq!(after["state"], began["state"], "{after}");
    let episodes = client.show(session)["episodes"].clone();
    assert_eq!(episodes[0]["state"], "running", "{episodes}");
    let pending = client.ok(
        "approval.list",
        json!({"workspace": workspace, "state": "pending"}),
    );
    let asked = &pending["approvals"][0];
    assert_eq!(asked["session"], json!(session), "{pending}");
    client.ok(
        "approval.decide",
        json!({"approval": asked["id"], "decision": "allow", "change": "threads-allow"}),
    );
    wait_for(10 * SECOND, "the answer at the agent", || {
        rig.traffic("in")
            .iter()
            .any(|m| m["id"] == json!(70) && m["result"] == json!({"decision": "accept"}))
            .then_some(())
    });
    // The person's own turn ends the session's.
    client.wait_for_state(session, "idle", 20 * SECOND);
}

#[test]
fn a_pause_does_not_wait_for_a_command_of_a_subagent_whose_turn_ended() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            turn_of_sub("turn/started", "inProgress"),
            command_of_sub(),
            {"text": "The helper works."},
            {"sleep": 1500},
            turn_of_sub("turn/completed", "interrupted"),
            {"text": "The helper was ended."},
            {"sleep": 20000},
            {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = started(&rig, &mut client, "threads-pause");
    read_to(&mut client, &workspace, session, "The helper was ended.");
    assert_eq!(client.process_state(session), "running");
    client.ok(
        "session.pause",
        json!({"session": session, "change": "threads-pause-now"}),
    );
    client.wait_for_state(session, "paused", 10 * SECOND);
}

#[test]
fn deny_and_stop_of_a_subagents_request_is_no_stop_of_the_persons_turn() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            turn_of_sub("turn/started", "inProgress"),
            {"emit": {"id": 71, "method": "item/commandExecution/requestApproval", "params": {
                "threadId": SUB, "turnId": "turn-subagent", "itemId": "item-subagent",
                "command": "npm version", "cwd": null,
                "commandActions": [{"type": "unknown", "command": "npm version"}]}}},
            {"sleep": 4000},
            turn_of_sub("turn/completed", "interrupted"),
            {"text": "The helper was stopped."},
            // Codex ends the person's turn itself, later and for a reason of its own.
            {"emit": {"method": "turn/completed", "params": {"threadId": "{{thread}}",
                "turn": {"id": "{{turn}}", "status": "interrupted", "items": []}}}},
            {"sleep": 20000}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = started(&rig, &mut client, "threads-deny");
    let asked = wait_for(20 * SECOND, "the helper's request", || {
        client.ok(
            "approval.list",
            json!({"workspace": workspace, "state": "pending"}),
        )["approvals"][0]["id"]
            .as_str()
            .map(str::to_owned)
    });
    client.ok(
        "approval.decide",
        json!({"approval": asked, "decision": "denyStop", "change": "threads-deny-stop"}),
    );
    read_to(&mut client, &workspace, session, "The helper was stopped.");
    client.wait_for_state(session, "idle", 10 * SECOND);
    let steps = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    )["steps"]
        .clone();
    let said: Vec<&str> = steps
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|step| step["text"].as_str())
        .collect();
    assert!(
        said.contains(&"You declined to run npm version"),
        "{said:?}"
    );
    assert!(!said.contains(&"You stopped this reply"), "{said:?}");
}

const HELPER: &str = "The cause is the helper's own finding in units.js.";

/// The events of the session, oldest first.
fn events_of(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    let mut events: Vec<Value> = client
        .events(workspace)
        .into_iter()
        .filter(|e| e["session"] == json!(session))
        .collect();
    events.sort_by_key(|e| e["id"].as_i64());
    events
}

/// What a sub-agent said is a row of the raw events and nothing more: marked with `agent`, never
/// final, and no step, plan, prompt or reply of the session.
fn assert_own_words_only(client: &mut Client, workspace: &str, session: i64, agent: &str) {
    let events = events_of(client, workspace, session);
    let of = |kind: &str| -> Vec<&Value> { events.iter().filter(|e| e["kind"] == kind).collect() };
    let helper = of("message")
        .into_iter()
        .find(|e| e["detail"]["text"] == HELPER)
        .unwrap_or_else(|| panic!("the helper's words are kept: {events:#?}"));
    assert_eq!(helper["detail"]["subagent"], agent, "{helper}");
    assert_eq!(helper["detail"]["phase"], "commentary", "{helper}");
    assert_eq!(
        helper["summary"],
        format!("Sub-agent: {HELPER}"),
        "{helper}"
    );
    assert_eq!(
        helper["summaryCode"],
        json!({"code": "summary.message.subagent", "args": {"text": HELPER},
            "text": format!("Sub-agent: {HELPER}")}),
        "{helper}"
    );
    // The helper said `Done.` too: the session's reply is its own.
    let said = |own: bool| -> Vec<(&Value, &Value)> {
        of("message")
            .into_iter()
            .filter(|e| e["detail"].get("subagent").is_none() == own)
            .map(|e| (&e["detail"]["text"], &e["detail"]["phase"]))
            .collect()
    };
    assert_eq!(said(true), [(&json!("Done."), &json!("final"))]);
    assert_eq!(
        said(false),
        [
            (&json!(HELPER), &json!("commentary")),
            (&json!("Done."), &json!("commentary"))
        ]
    );
    assert_eq!(of("prompt").len(), 1, "only the person's: {events:#?}");
    let thoughts: Vec<&Value> = of("telemetry")
        .into_iter()
        .filter(|e| e["detail"]["name"] == "thinking")
        .collect();
    assert_eq!(thoughts.len(), 1, "{events:#?}");
    assert_eq!(thoughts[0]["detail"]["subagent"], agent, "{thoughts:?}");
    let shown = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    assert_eq!(shown["episodes"].as_array().unwrap().len(), 1, "{shown}");
    // The one claim is the session's own end, and it has no plan.
    let claims: Vec<(&Value, &Value)> = shown["steps"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|step| step["provenance"] == "claim" || step["kind"] == "plan")
        .map(|step| (&step["kind"], &step["text"]))
        .collect();
    assert_eq!(claims, [(&json!("done"), &json!("Done."))], "{shown}");
    assert_eq!(shown["session"]["plan"], json!([]), "{shown}");
}

#[test]
fn what_a_codex_subagent_says_is_not_the_sessions() {
    let mut rig = Rig::new();
    let item = |method: &str, item: Value| {
        json!({"emit": {"method": method, "params": {"threadId": SUB, "turnId": "turn-subagent",
            "item": item}}})
    };
    let reasoning =
        json!({"type": "reasoning", "id": "item-thought", "summary": [], "content": []});
    let command = |status: &str, exit: Value| {
        json!({"type": "commandExecution", "id": "item-subagent", "command": "npm test",
            "cwd": "/", "processId": null, "status": status, "commandActions": [],
            "aggregatedOutput": "", "exitCode": exit, "durationMs": 5})
    };
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            turn_of_sub("turn/started", "inProgress"),
            item("item/completed", json!({"type": "userMessage", "id": "item-asked",
                "content": [{"type": "text", "text": "Look at units.js"}]})),
            {"emit": {"method": "turn/plan/updated", "params": {"threadId": SUB,
                "turnId": "turn-subagent", "explanation": null,
                "plan": [{"step": "Read the helper's file", "status": "inProgress"}]}}},
            item("item/started", reasoning.clone()),
            item("item/completed", reasoning),
            {"emit": {"method": "item/agentMessage/delta", "params": {"threadId": SUB,
                "turnId": "turn-subagent", "itemId": "item-said", "delta": "The cause is"}}},
            {"sleep": 1500},
            item("item/completed", json!({"type": "agentMessage", "id": "item-said",
                "text": HELPER, "phase": "final_answer"})),
            item("item/completed", json!({"type": "agentMessage", "id": "item-done",
                "text": "Done.", "phase": "final_answer"})),
            item("item/started", command("inProgress", Value::Null)),
            item("item/completed", command("completed", json!(0))),
            turn_of_sub("turn/completed", "completed"),
            {"sleep": 1500},
            {"result": "Done."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = started(&rig, &mut client, "threads-words");
    // While the helper writes, the session itself neither writes nor thinks.
    wait_for(20 * SECOND, "the helper's plan or thought", || {
        events_of(&mut client, &workspace, session)
            .iter()
            .any(|e| e["detail"]["name"] == "thinking")
            .then_some(())
    });
    for _ in 0..8 {
        let now = client.show(session)["session"]["now"].clone();
        assert_ne!(now["activity"], "writing", "{now}");
        std::thread::sleep(Duration::from_millis(100));
    }
    client.wait_for_state(session, "idle", 20 * SECOND);
    assert_own_words_only(&mut client, &workspace, session, SUB);
    let events = events_of(&mut client, &workspace, session);
    let ran = events.iter().find(|e| e["kind"] == "command").unwrap();
    assert_eq!(ran["detail"]["subagent"], SUB, "{ran}");
    let now = client.show(session)["session"]["now"].clone();
    assert_eq!(now["text"]["code"], "now.done", "{now}");
    assert_eq!(now["text"]["args"]["text"], "Done.", "{now}");
}

#[test]
fn what_a_claude_code_subagent_says_is_not_the_sessions() {
    let mut rig = Rig::new();
    let line = |parent: Value, id: &str, block: Value| {
        json!({"emit": {"type": "assistant", "message": {"model": "claude-haiku-5-5", "id": id,
            "type": "message", "role": "assistant", "content": [block],
            "usage": {"input_tokens": 1, "output_tokens": 1}},
            "parent_tool_use_id": parent, "session_id": "{{session}}", "uuid": id}})
    };
    let used = |id: &str, name: &str, input: Value| json!({"type": "tool_use", "id": id, "name": name, "input": input});
    let task = || json!("toolu_task");
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            line(Value::Null, "msg_task", used("toolu_task", "Task",
                json!({"description": "Look", "prompt": "Look", "subagent_type": "Explore"}))),
            {"emit": {"type": "user", "message": {"role": "user",
                "content": [{"type": "text", "text": "Look at units.js"}]},
                "parent_tool_use_id": "toolu_task", "session_id": "{{session}}", "uuid": "u1"}},
            line(task(), "msg_thought", json!({"type": "thinking", "thinking": "", "signature": "s"})),
            line(task(), "msg_said", json!({"type": "text", "text": HELPER})),
            line(task(), "msg_done", json!({"type": "text", "text": "Done."})),
            line(task(), "msg_plan", used("toolu_todo", "TodoWrite", json!({"todos": [
                {"content": "Read the helper's file", "status": "in_progress", "activeForm": "Reading"}]}))),
            line(task(), "msg_read", used("toolu_read", "Read", json!({"file_path": "src/a.txt"}))),
            {"sleep": 1000},
            {"result": "Done."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = client.ok(
        "session.start",
        start_params(&workspace, "claude-code", "threads-claude"),
    )["session"]
        .as_i64()
        .unwrap();
    client.wait_for_state(session, "idle", 20 * SECOND);
    assert_own_words_only(&mut client, &workspace, session, "toolu_task");
    let events = events_of(&mut client, &workspace, session);
    let read = events.iter().find(|e| e["kind"] == "read").unwrap();
    assert_eq!(read["detail"]["subagent"], "toolu_task", "{read}");
    let plan = events
        .iter()
        .find(|e| e["detail"]["name"] == "TodoWrite")
        .unwrap();
    assert_eq!(plan["detail"]["subagent"], "toolu_task", "{plan}");
}
