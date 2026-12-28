//! Requests that nobody waits for any more (docs/extension.md sections 8.6, 8.8 and 10.3, checks
//! A19 to A25 and A27): a cancelled call, a call with a result, a server that ended, a turn that
//! ended or was stopped and a session whose process is gone each end what they left waiting, a late decision is refused
//! with what happened, and what still waits stays.
use super::claude::Mcp;
use super::local::{Local, now, process, wait_for};
use super::support::{Client, Rig};
use lemonade_host::approval::TurnEnd;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Barrier, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

const SECOND: Duration = Duration::from_secs(1);
const COMMAND: &str = "item/commandExecution/requestApproval";

/// A rig whose root is one the host takes on every platform.
fn rig() -> Rig {
    let mut rig = Rig::new();
    if cfg!(windows) {
        // Windows keeps LEMON data inside the user profile, which the rig points at `home`.
        rig.root = rig.home.join("lemon");
        std::fs::create_dir_all(&rig.root).unwrap();
    }
    rig
}

fn approval_of(client: &mut Client, command: &str) -> Option<Value> {
    client.ok("approval.list", json!({}))["approvals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["detail"]["command"] == command)
        .cloned()
}

fn question_of(client: &mut Client, text: &str) -> Option<Value> {
    client.ok("question.list", json!({}))["questions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|q| q["question"] == text)
        .cloned()
}

fn asked(client: &mut Client, command: &str) -> Value {
    wait_for(20 * SECOND, "the approval", || {
        approval_of(client, command).filter(|a| a["state"] == "pending")
    })
}

fn questioned(client: &mut Client, text: &str) -> Value {
    wait_for(20 * SECOND, "the question", || {
        question_of(client, text).filter(|q| q["state"] == "pending")
    })
}

/// The approval of `command` once it left `pending`.
fn ended(client: &mut Client, command: &str, limit: Duration) -> Value {
    wait_for(limit, "the end of the approval", || {
        approval_of(client, command).filter(|a| a["state"] != "pending")
    })
}

fn question_ended(client: &mut Client, text: &str, limit: Duration) -> Value {
    wait_for(limit, "the end of the question", || {
        question_of(client, text).filter(|q| q["state"] != "pending")
    })
}

/// A decision that comes late: refused as `stale` with the code of what happened.
fn refused_late(client: &mut Client, approval: &Value, code: &str) {
    let change = format!("late-{}", approval["id"].as_str().unwrap());
    let error = client
        .rpc(
            "approval.decide",
            json!({"approval": approval["id"], "decision": "allow", "change": change}),
        )
        .expect_err("a late decision is refused");
    assert_eq!(error["data"]["kind"], "stale", "{error}");
    assert_eq!(error["data"]["coded"]["code"], code, "{error}");
    let after = client.ok("approval.list", json!({}))["approvals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == approval["id"])
        .cloned()
        .unwrap();
    assert!(after["decision"].is_null(), "nothing was decided: {after}");
    assert!(after["decidedBy"].is_null(), "{after}");
}

fn answer_refused_late(client: &mut Client, question: &Value, code: &str) {
    let change = format!("late-{}", question["id"].as_str().unwrap());
    let error = client
        .rpc(
            "question.answer",
            json!({"question": question["id"], "answer": "yes", "change": change}),
        )
        .expect_err("a late answer is refused");
    assert_eq!(error["data"]["kind"], "stale", "{error}");
    assert_eq!(error["data"]["coded"]["code"], code, "{error}");
}

fn said(client: &mut Client, workspace: &str, code: &str, about: &Value) -> bool {
    client.events(workspace).iter().any(|e| {
        e["kind"] == "approval"
            && e["detail"]["approval"] == about["id"]
            && e["summaryCode"]["code"] == code
    })
}

#[test]
fn a19_a_cancelled_call_withdraws_its_approval_and_its_question_and_no_other() {
    let mut rig = rig();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let mut agent = Mcp::start(&rig);
    agent.hello("claude-code");
    let mut other = Mcp::start(&rig);
    other.hello("claude-code");
    agent.ask(2, "Bash", &json!({"command": "npm publish"}), "toolu_a18");
    let given_up = asked(&mut client, "npm publish");
    agent.question(3, "Publish now?");
    let question = questioned(&mut client, "Publish now?");
    other.ask(2, "Bash", &json!({"command": "npm version"}), "toolu_b18");
    let kept = asked(&mut client, "npm version");
    agent.cancel(2);
    agent.cancel(3);
    let withdrawn = ended(&mut client, "npm publish", 3 * SECOND);
    assert_eq!(withdrawn["state"], "cancelled", "{withdrawn}");
    let no_answer = question_ended(&mut client, "Publish now?", 3 * SECOND);
    assert_eq!(no_answer["state"], "cancelled");
    assert!(said(
        &mut client,
        &workspace,
        "approval.event.withdrawn",
        &given_up
    ));
    assert!(said(
        &mut client,
        &workspace,
        "approval.event.questionWithdrawn",
        &question
    ));
    refused_late(&mut client, &given_up, "approval.refused.withdrawn");
    answer_refused_late(&mut client, &question, "approval.refused.questionWithdrawn");
    // The other agent's request still waits, and its answer arrives.
    assert_eq!(
        approval_of(&mut client, "npm version").unwrap()["state"],
        "pending"
    );
    client.ok(
        "approval.decide",
        json!({"approval": kept["id"], "decision": "allow", "change": "a18-allow"}),
    );
    assert_eq!(other.answer(2)["behavior"], "allow");
}

#[test]
fn a20_a_server_that_ended_or_was_killed_withdraws_what_it_asked() {
    let mut rig = rig();
    let mut client = rig.serve();
    rig.workspace(&mut client);
    let mut closed = Mcp::start(&rig);
    closed.hello("claude-code");
    let mut killed = Mcp::start(&rig);
    killed.hello("claude-code");
    let mut kept = Mcp::start(&rig);
    kept.hello("claude-code");
    closed.ask(2, "Bash", &json!({"command": "echo closed"}), "toolu_c1");
    closed.question(3, "Closed?");
    killed.ask(2, "Bash", &json!({"command": "echo killed"}), "toolu_c2");
    killed.question(3, "Killed?");
    kept.ask(2, "Bash", &json!({"command": "echo kept"}), "toolu_c3");
    for command in ["echo closed", "echo killed", "echo kept"] {
        asked(&mut client, command);
    }
    for question in ["Closed?", "Killed?"] {
        questioned(&mut client, question);
    }
    // Its call to the host is held open now: the end does not wait for it.
    let at = Instant::now();
    closed.close();
    assert_eq!(
        ended(&mut client, "echo closed", 5 * SECOND)["state"],
        "cancelled"
    );
    assert_eq!(
        question_ended(&mut client, "Closed?", 5 * SECOND)["state"],
        "cancelled"
    );
    assert!(at.elapsed() < 5 * SECOND);
    killed.kill();
    let withdrawn = ended(&mut client, "echo killed", 5 * SECOND);
    assert_eq!(withdrawn["state"], "cancelled");
    assert_eq!(
        question_ended(&mut client, "Killed?", 5 * SECOND)["state"],
        "cancelled"
    );
    refused_late(&mut client, &withdrawn, "approval.refused.withdrawn");
    assert_eq!(
        approval_of(&mut client, "echo kept").unwrap()["state"],
        "pending"
    );
}

/// The hook payload of an attached Claude Code session.
fn hook(rig: &Rig, name: &str) -> Value {
    json!({"session_id": "ended-session", "cwd": rig.repo, "hook_event_name": name,
           "source": "startup", "model": "synthetic-model", "prompt": "Go", "reason": "other",
           "last_assistant_message": "Done.", "stop_hook_active": false})
}

fn session_id(client: &mut Client, workspace: &str) -> i64 {
    wait_for(10 * SECOND, "the recorded session", || {
        client.ok("session.list", json!({"workspace": workspace}))["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["agentSession"] == "ended-session")
            .and_then(|s| s["id"].as_i64())
    })
}

#[test]
fn a21_the_end_of_a_turn_ends_what_nobody_waits_for_and_keeps_a_background_tasks_request() {
    let mut rig = rig();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    rig.record("claude-code", "post", &hook(&rig, "SessionStart"));
    rig.record("claude-code", "post", &hook(&rig, "UserPromptSubmit"));
    let session = session_id(&mut client, &workspace);
    // A background task of the session: its server waits all the time.
    let mut background = Mcp::of(&rig, Some(session));
    background.hello("claude-code");
    background.ask(
        2,
        "Bash",
        &json!({"command": "echo background"}),
        "toolu_bg",
    );
    background.question(3, "Background?");
    asked(&mut client, "echo background");
    questioned(&mut client, "Background?");
    // What an older server gave up without a word: nobody waits for it.
    let left = client.ok(
        "approval.request",
        json!({"link": {"session": session, "toolUseId": "toolu_left", "ancestry": [],
                        "cwd": rig.repo, "client": {"name": "claude-code", "version": "2.1"}},
               "tool": "claude-code",
               "request": {"toolName": "Bash", "input": {"command": "echo left"}}}),
    );
    thread::sleep(2 * SECOND);
    assert_eq!(
        approval_of(&mut client, "echo left").unwrap()["state"],
        "pending",
        "the turn runs"
    );
    rig.record("claude-code", "post", &hook(&rig, "Stop"));
    let over = ended(&mut client, "echo left", 15 * SECOND);
    assert_eq!(over["state"], "cancelled");
    refused_late(&mut client, &left["approval"], "approval.refused.turnEnded");
    assert_eq!(
        approval_of(&mut client, "echo background").unwrap()["state"],
        "pending"
    );
    assert_eq!(
        question_of(&mut client, "Background?").unwrap()["state"],
        "pending"
    );
    // The session ends: nothing of it is left.
    rig.record("claude-code", "post", &hook(&rig, "SessionEnd"));
    let expired = ended(&mut client, "echo background", 5 * SECOND);
    assert_eq!(expired["state"], "expired");
    let question = question_ended(&mut client, "Background?", 5 * SECOND);
    assert_eq!(question["state"], "expired");
    refused_late(&mut client, &expired, "approval.refused.sessionEnded");
    answer_refused_late(
        &mut client,
        &question,
        "approval.refused.questionSessionEnded",
    );
    assert!(said(
        &mut client,
        &workspace,
        "approval.event.questionExpired",
        &question
    ));
    let denied = background.answer(2);
    assert_eq!(denied["message"], "The session ended.");
}

fn start(rig: &Rig, client: &mut Client, tool: &str, change: &str) -> (String, i64) {
    let workspace = rig.workspace(client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go",
               "tools": {"edit": "ask", "bash": "ask", "web": "ask"}, "change": change}),
    );
    (workspace, started["session"].as_i64().unwrap())
}

#[test]
fn a22_a_driven_session_whose_process_ended_expires_its_requests() {
    let mut rig = rig();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"approve": {"tool": "Bash"}}, {"run": "npm publish"},
               {"result": "Done."}]),
    );
    let mut client = rig.serve();
    let (_, session) = start(&rig, &mut client, "claude-code", "a21-start");
    let approval = asked(&mut client, "npm publish");
    let mut other = Mcp::start(&rig);
    other.hello("claude-code");
    other.ask(2, "Bash", &json!({"command": "echo other"}), "toolu_d21");
    asked(&mut client, "echo other");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "a21-stop"}),
    );
    let gone = ended(&mut client, "npm publish", 25 * SECOND);
    assert!(
        ["expired", "cancelled"].contains(&gone["state"].as_str().unwrap()),
        "{gone}"
    );
    let error = client
        .rpc(
            "approval.decide",
            json!({"approval": approval["id"], "decision": "allow", "change": "a21-late"}),
        )
        .expect_err("a late decision is refused");
    assert_eq!(error["data"]["kind"], "stale");
    assert_eq!(
        approval_of(&mut client, "echo other").unwrap()["state"],
        "pending"
    );
}

#[test]
fn a23_the_calls_of_a_claude_turn_end_with_it_and_a_background_agents_call_does_not() {
    let mut rig = rig();
    let line = |kind: &str, parent: Value, content: Value| {
        json!({"emit": {"type": kind, "session_id": "{{session}}", "parent_tool_use_id": parent,
                        "message": {"id": format!("msg-{}", content["id"]), "role": kind,
                                    "content": [content]}}})
    };
    let call = |id: &str, name: &str| json!({"type": "tool_use", "id": id, "name": name, "input": {"command": "x"}});
    let done = |id: &str| json!({"type": "tool_result", "tool_use_id": id, "content": "started"});
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            // A background agent: its own call has a result, and it goes on.
            line("assistant", Value::Null, call("task-background", "Task")),
            line("user", Value::Null, done("task-background")),
            line("assistant", json!("task-background"), call("call-background", "Bash")),
            // An agent the turn waits for, and a call of the turn itself.
            line("assistant", Value::Null, call("task-turn", "Task")),
            line("assistant", json!("task-turn"), call("call-agent", "Bash")),
            line("assistant", Value::Null, call("call-turn", "Bash")),
            {"sleep": 6000},
            {"result": "Interrupted."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (_, session) = start(&rig, &mut client, "claude-code", "a22-start");
    let mut server = Mcp::of(&rig, Some(session));
    server.hello("claude-code");
    for (id, call) in [(2, "call-background"), (3, "call-agent"), (4, "call-turn")] {
        server.ask(
            id,
            "Bash",
            &json!({"command": format!("echo {call}")}),
            call,
        );
        asked(&mut client, &format!("echo {call}"));
    }
    // The turn ends with its calls unanswered, and this server hears no cancellation.
    for call in ["call-agent", "call-turn"] {
        let gone = ended(&mut client, &format!("echo {call}"), 20 * SECOND);
        assert_eq!(gone["state"], "cancelled", "{gone}");
        refused_late(&mut client, &gone, "approval.refused.turnEnded");
    }
    thread::sleep(7 * SECOND);
    let background = approval_of(&mut client, "echo call-background").unwrap();
    assert_eq!(background["state"], "pending", "a background task goes on");
    client.ok(
        "approval.decide",
        json!({"approval": background["id"], "decision": "allow", "change": "a22-allow"}),
    );
    assert_eq!(server.answer(2)["behavior"], "allow");
}

/// What LEMON's tool tells the agent when the host does not answer, as Claude Code reports it.
const AWAY: &str =
    "LEMON is not running, so nobody can approve this. Open the LEMON app, or end this session.";

#[test]
fn a27_the_result_of_a_call_expires_the_approval_nobody_answered() {
    let mut rig = rig();
    let call = |id: &str, command: &str| {
        json!({"emit": {"type": "assistant", "session_id": "{{session}}", "parent_tool_use_id": null,
                        "message": {"id": format!("msg-{id}"), "role": "assistant", "content": [
                            {"type": "tool_use", "id": id, "name": "Bash", "input": {"command": command}}]}}})
    };
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            call("call-away", "echo away"),
            call("call-other", "echo other"),
            {"sleep": 5000},
            {"emit": {"type": "user", "session_id": "{{session}}", "parent_tool_use_id": null,
                      "message": {"role": "user", "content": [
                          {"type": "tool_result", "tool_use_id": "call-away", "is_error": true, "content": AWAY}]},
                      "tool_result_meta": [{"id": "call-away", "permission_decision": {"decision": "reject"}}]}},
            {"sleep": 30000},
            {"result": "Done."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = start(&rig, &mut client, "claude-code", "a27-start");
    let mut server = Mcp::of(&rig, Some(session));
    server.hello("claude-code");
    for (id, name) in [(2, "away"), (3, "other")] {
        server.ask(
            id,
            "Bash",
            &json!({"command": format!("echo {name}")}),
            &format!("call-{name}"),
        );
        asked(&mut client, &format!("echo {name}"));
    }
    // The turn still runs, and the server still waits: the result alone ends the request.
    let gone = ended(&mut client, "echo away", 15 * SECOND);
    assert_eq!(gone["state"], "expired", "{gone}");
    assert!(gone["decision"].is_null(), "nobody decided: {gone}");
    refused_late(&mut client, &gone, "approval.refused.callEnded");
    assert!(said(
        &mut client,
        &workspace,
        "approval.event.expired",
        &gone
    ));
    // The timeline says what happened, and nothing the person did not do.
    let refused = wait_for(10 * SECOND, "the call's own event", || {
        client
            .events(&workspace)
            .into_iter()
            .find(|e| e["detail"]["command"] == "echo away" && e["detail"]["declined"] == true)
    });
    assert_eq!(refused["detail"]["unanswered"], true, "{refused}");
    let said = wait_for(10 * SECOND, "the step of the call", || {
        let steps = client.ok(
            "journal.session",
            json!({"workspace": workspace, "id": session}),
        )["steps"]
            .clone();
        steps
            .to_string()
            .contains("Not run: LEMON did not answer (echo away)")
            .then(|| steps.to_string())
    });
    assert!(!said.contains("ou declined"), "{said}");
    let other = approval_of(&mut client, "echo other").unwrap();
    assert_eq!(other["state"], "pending", "the other call still waits");
    client.ok(
        "approval.decide",
        json!({"approval": other["id"], "decision": "allow", "change": "a27-allow"}),
    );
    assert_eq!(server.answer(3)["behavior"], "allow");
}

#[test]
fn a24_a_codex_turn_that_ended_ends_its_own_requests_and_no_other_threads() {
    let mut rig = rig();
    let request = |id: i64, thread: &str, turn: &str, item: &str, command: &str| {
        json!({"emit": {"id": id, "method": COMMAND, "params": {
            "threadId": thread, "turnId": turn, "itemId": item, "command": command,
            "cwd": null, "commandActions": [{"type": "unknown", "command": command}]}}})
    };
    let mut asks = json!({"emit": {"method": "item/started", "params": {
        "threadId": "{{thread}}", "turnId": "{{turn}}", "item": {"type": "mcpToolCall",
        "id": "item-question", "server": "lemonade", "tool": "ask_decision", "status": "inProgress",
        "arguments": {"question": "Which port?"}}}}});
    asks["emit"]["startedAtMs"] = json!(1);
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            request(70, "{{thread}}", "{{turn}}", "item-main", "npm publish"),
            request(71, "thread-subagent", "turn-subagent", "item-sub", "npm version"),
            asks,
            {"sleep": 6000},
            {"result": "Done."},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let (workspace, session) = start(&rig, &mut client, "codex", "a23-start");
    let main = asked(&mut client, "npm publish");
    let subagent = asked(&mut client, "npm version");
    let mut server = Mcp::of(&rig, Some(session));
    server.hello("codex-mcp-client");
    server.question(2, "Which port?");
    let question = questioned(&mut client, "Which port?");
    server.question(3, "Which host?");
    questioned(&mut client, "Which host?");
    let gone = ended(&mut client, "npm publish", 20 * SECOND);
    assert_eq!(gone["state"], "cancelled");
    assert!(said(
        &mut client,
        &workspace,
        "approval.event.withdrawn",
        &main
    ));
    refused_late(&mut client, &main, "approval.refused.turnEnded");
    assert_eq!(
        question_ended(&mut client, "Which port?", 5 * SECOND)["state"],
        "cancelled"
    );
    answer_refused_late(&mut client, &question, "approval.refused.questionTurnEnded");
    assert_eq!(
        question_of(&mut client, "Which host?").unwrap()["state"],
        "pending"
    );
    // The subagent's request is still answered.
    assert_eq!(
        approval_of(&mut client, "npm version").unwrap()["state"],
        "pending"
    );
    client.ok(
        "approval.decide",
        json!({"approval": subagent["id"], "decision": "allow", "change": "a23-allow"}),
    );
    wait_for(10 * SECOND, "the answer at the stand-in", || {
        rig.traffic("in")
            .into_iter()
            .find(|m| m["id"] == json!(71) && m["result"] == json!({"decision": "accept"}))
    });
    assert!(
        !rig.traffic("in")
            .iter()
            .any(|m| m["id"] == json!(70) && m.get("result").is_some()),
        "Codex gets no answer to a request it dropped"
    );
}

#[test]
fn a25_of_a_decision_and_a_cancellation_exactly_one_applies() {
    let local = Arc::new(Local::new());
    let session = local.session("claude-code", None);
    let (mut decided, mut withdrawn) = (0, 0);
    for round in 0..60 {
        let call = format!("race-{round}");
        let asked = local.ask_claude(session, "Bash", json!({"command": "npm publish"}), &call);
        let id = asked["approval"]["id"].as_str().unwrap().to_owned();
        let gate = Arc::new(Barrier::new(2));
        let cancel = {
            let (local, id, gate) = (Arc::clone(&local), id.clone(), Arc::clone(&gate));
            thread::spawn(move || {
                gate.wait();
                if round % 3 == 0 {
                    thread::sleep(Duration::from_micros(400));
                }
                lemonade_host::approval::waits::withdraw(&local.journal, &id, now()).unwrap()
            })
        };
        gate.wait();
        if round % 3 == 1 {
            thread::sleep(Duration::from_micros(400));
        }
        let decision = local.call(
            "approval.decide",
            json!({"approval": id, "decision": "allow", "change": format!("race-{round}")}),
        );
        let cancelled = cancel.join().unwrap();
        let after = local.get(&id);
        match decision {
            Ok(done) => {
                decided += 1;
                assert!(!cancelled, "both applied");
                assert_eq!(done["state"], "approved");
                assert_eq!(after["state"], "approved");
            }
            Err((kind, _)) => {
                withdrawn += 1;
                assert!(cancelled, "neither applied");
                assert_eq!(kind, "stale");
                assert_eq!(after["state"], "cancelled");
                assert!(after["decision"].is_null());
            }
        }
        let ends = local
            .events()
            .iter()
            .filter(|e| e["detail"]["approval"] == json!(id) && e["detail"]["phase"] != "requested")
            .count();
        assert_eq!(ends, 1, "the timeline says one end");
    }
    assert_eq!(decided + withdrawn, 60);
}

#[test]
fn a_codex_request_that_codex_dropped_is_not_reported_as_approved() {
    let local = Local::new();
    let session = local.session(
        "codex",
        Some(process(
            &local.repo,
            json!({"edit": "ask", "bash": "ask", "web": "ask"}),
        )),
    );
    let params = json!({"threadId": "t", "turnId": "turn-1", "itemId": "item-1",
        "command": "npm publish", "cwd": local.repo,
        "commandActions": [{"type": "unknown", "command": "npm publish"}]});
    let asked = local.ask_codex(session, 5, COMMAND, params.clone());
    // Codex dropped the request, and its notification has not been read yet.
    local.driven.gone.store(true, Ordering::SeqCst);
    let (kind, message) = local.refused(
        "approval.decide",
        json!({"approval": asked["id"], "decision": "allowAlways", "change": "gone-1"}),
    );
    assert_eq!(kind, "stale");
    assert_eq!(
        message,
        "The agent withdrew this request before you answered. Nothing was decided."
    );
    let after = local.get(asked["id"].as_str().unwrap());
    assert_eq!(after["state"], "cancelled");
    assert!(after["decision"].is_null());
    let rules = local.ok("approval.rules", json!({"workspace": local.workspace}));
    assert!(
        rules["rules"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["match"].get("commandPrefix").is_none()),
        "no rule of a decision that did not count: {rules}"
    );
    // A turn's end names its requests; the request of another turn stays.
    local.driven.gone.store(false, Ordering::SeqCst);
    let first = local.ask_codex(session, 6, COMMAND, params.clone());
    let second = local.ask_codex(session, 7, COMMAND, params);
    local.bridge.turn_ended(
        session,
        TurnEnd {
            requests: vec![json!(6)],
            ..TurnEnd::default()
        },
    );
    wait_for(5 * SECOND, "the end of the turn's request", || {
        (local.get(first["id"].as_str().unwrap())["state"] == "cancelled").then_some(())
    });
    assert_eq!(
        local.get(second["id"].as_str().unwrap())["state"],
        "pending"
    );
}
