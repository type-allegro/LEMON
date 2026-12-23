//! Codex questions of driven and attached sessions (docs/extension.md sections 7.3, 10.3 and
//! 11.6), and the approval of kind `tool` an MCP tool call of another server than LEMON's asks.
use crate::codex_daemon::{
    SECOND, THREAD, attach, pending_approval, pending_questions, question_in,
};
use crate::support::{Client, Rig, wait_for};
use serde_json::{Value, json};

// LEMON's answers checked against Codex's generated schema (sections 7.3, 8.3 and 10.3).
#[path = "codex_schema.rs"]
mod codex_schema;

const USER_INPUT: &str = "item/tool/requestUserInput";
const ELICITATION: &str = "mcpServer/elicitation/request";

/// Two questions of one `requestUserInput`: the first with options, the second free text.
fn user_input(thread: &str, turn: &str) -> Value {
    json!({"threadId": thread, "turnId": turn, "itemId": "call-input-1", "questions": [
        {"id": "db", "header": "Database", "question": "Which database should the service use?",
         "isOther": false, "isSecret": false,
         "options": [{"label": "SQLite", "description": "A local file"},
                     {"label": "Postgres", "description": "A server"}]},
        {"id": "name", "header": "Name", "question": "What should the service be called?",
         "isOther": false, "isSecret": false, "options": null}]})
}

/// An elicitation of an MCP server that asks for a form of one number.
fn elicitation(thread: &str, turn: &str, message: &str) -> Value {
    json!({"threadId": thread, "turnId": turn, "serverName": "docs", "mode": "form",
           "message": message,
           "requestedSchema": {"type": "object",
                               "properties": {"pages": {"type": "integer", "title": "Pages"}},
                               "required": ["pages"]}})
}

fn answer(client: &mut Client, question: &Value, body: Value, change: &str) -> Value {
    let mut params = body;
    params["question"] = question["id"].clone();
    params["change"] = json!(change);
    client.ok("question.answer", params)
}

/// The stand-in's stdin: the host's answer to the server request `id`, once it came.
fn answered(rig: &Rig, id: i64) -> Value {
    wait_for(10 * SECOND, "the answer at the stand-in", || {
        rig.traffic("in")
            .into_iter()
            .find(|m| m["id"] == json!(id) && m.get("method").is_none())
    })
}

fn answers_to(rig: &Rig, id: i64) -> usize {
    rig.traffic("in")
        .iter()
        .filter(|m| m["id"] == json!(id) && m.get("method").is_none())
        .count()
}

fn start_codex(rig: &mut Rig, change: &str) -> (Client, String, i64) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "codex", "mode": "direct", "prompt": "Ask me",
               "tools": {"edit": "ask", "bash": "ask", "web": "ask"}, "change": change}),
    );
    let session = started["session"].as_i64().unwrap();
    (client, workspace, session)
}

fn emit(id: i64, method: &str, params: &Value) -> Value {
    json!({"emit": {"id": id, "method": method, "params": params}})
}

// ---------------------------------------------------------------------------- driven Codex

fn driven_user_input() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, emit(90, USER_INPUT, &user_input("{{thread}}", "{{turn}}")),
               {"sleep": 60000}, {"result": "Done."}]),
    );
    let (mut client, workspace, session) = start_codex(&mut rig, "q1-start");
    let asked = pending_questions(&mut client, session, 2);
    let db = asked
        .iter()
        .find(|q| q["question"] == "Which database should the service use?")
        .expect("the database question");
    let name = asked
        .iter()
        .find(|q| q["question"] == "What should the service be called?")
        .expect("the name question");
    assert_eq!(
        db["options"],
        json!([{"label": "SQLite", "value": "SQLite"}, {"label": "Postgres", "value": "Postgres"}])
    );
    assert_eq!(name["options"], json!([]));
    answer(&mut client, db, json!({"option": 1}), "q1-db");
    question_in(&mut client, &db["id"], "answered");
    assert_eq!(
        answers_to(&rig, 90),
        0,
        "the request is answered once every question of it is"
    );
    answer(&mut client, name, json!({"answer": "ledger"}), "q1-name");
    let sent = answered(&rig, 90);
    assert_eq!(
        sent["result"],
        json!({"answers": {"db": {"answers": ["Postgres"]}, "name": {"answers": ["ledger"]}}}),
        "{sent}"
    );
    // The same change answers nothing twice.
    answer(&mut client, name, json!({"answer": "ledger"}), "q1-name");
    assert_eq!(answers_to(&rig, 90), 1);
    // The timeline says both answers, each once (section 9.4).
    let shown = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    let said: Vec<&Value> = shown["steps"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|step| step["textCode"]["code"] == "steps.fact.answered")
        .map(|step| &step["text"])
        .collect();
    assert_eq!(
        said,
        [
            "You answered \"Which database should the service use?\": Postgres",
            "You answered \"What should the service be called?\": ledger",
        ],
        "{:#}",
        shown["steps"]
    );
}

/// What Codex marks as a secret goes to Codex: no event and no step of the timeline has it.
fn driven_secret() {
    const TOKEN: &str = "synthetic-token-4711";
    let mut rig = Rig::new();
    let asks = json!({"threadId": "{{thread}}", "turnId": "{{turn}}", "itemId": "call-input-2",
        "questions": [{"id": "token", "header": "Token", "question": "What is the registry token?",
                       "isOther": false, "isSecret": true, "options": null},
                      {"id": "name", "header": "Name", "question": "What is its name?",
                       "isOther": false, "isSecret": false, "options": null}]});
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, emit(94, USER_INPUT, &asks), {"sleep": 60000},
               {"result": "Done."}]),
    );
    let (mut client, workspace, session) = start_codex(&mut rig, "q6-start");
    for question in pending_questions(&mut client, session, 2) {
        let (given, change) = if question["question"] == "What is its name?" {
            ("ledger", "q6-name")
        } else {
            (TOKEN, "q6-token")
        };
        answer(&mut client, &question, json!({"answer": given}), change);
    }
    assert_eq!(
        answered(&rig, 94)["result"],
        json!({"answers": {"token": {"answers": [TOKEN]}, "name": {"answers": ["ledger"]}}})
    );
    let shown = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    let mut said: Vec<&str> = shown["steps"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|step| step["text"].as_str())
        .filter(|text| text.starts_with("You answered"))
        .collect();
    said.sort_unstable();
    assert_eq!(
        said,
        [
            "You answered \"What is its name?\": ledger",
            "You answered \"What is the registry token?\" (secret)",
        ],
        "{:#}",
        shown["steps"]
    );
    for part in ["events", "steps", "episodes", "session"] {
        assert!(
            !shown[part].to_string().contains(TOKEN),
            "{:#}",
            shown[part]
        );
    }
}

fn driven_elicitation() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"},
               emit(91, ELICITATION, &elicitation("{{thread}}", "{{turn}}", "How many pages?")),
               emit(92, ELICITATION, &elicitation("{{thread}}", "{{turn}}", "How many more?")),
               {"sleep": 60000}, {"result": "Done."}]),
    );
    let (mut client, _workspace, session) = start_codex(&mut rig, "q2-start");
    let asked = pending_questions(&mut client, session, 2);
    let first = asked
        .iter()
        .find(|q| q["question"] == "How many pages?")
        .expect("the first elicitation");
    let second = asked
        .iter()
        .find(|q| q["question"] == "How many more?")
        .expect("the second elicitation");
    answer(&mut client, first, json!({"answer": "12"}), "q2-first");
    assert_eq!(
        answered(&rig, 91)["result"],
        json!({"action": "accept", "content": {"pages": 12}})
    );
    answer(&mut client, second, json!({"dismiss": true}), "q2-second");
    assert_eq!(answered(&rig, 92)["result"], json!({"action": "decline"}));
    assert!(
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .unwrap()
            .is_empty(),
        "a question is no approval"
    );
}

fn driven_tool_call() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"mcp": {"tool": "report_step"}},
               {"mcp": {"server": "github", "tool": "create_issue",
                        "arguments": {"title": "Synthetic"}}},
               {"result": "Done."}]),
    );
    let (mut client, _workspace, session) = start_codex(&mut rig, "q3-start");
    let approval = pending_approval(&mut client, session);
    assert_eq!(approval["kind"], "tool", "{approval}");
    assert_eq!(approval["tool"], "codex", "{approval}");
    assert_eq!(approval["toolName"], "github/create_issue", "{approval}");
    assert_eq!(
        approval["title"]["text"], "Use github/create_issue",
        "{approval}"
    );
    let all = client.ok("approval.list", json!({}))["approvals"]
        .as_array()
        .cloned()
        .unwrap();
    assert_eq!(all.len(), 1, "LEMON's own tool asks nobody: {all:?}");
    let first = rig
        .traffic("in")
        .into_iter()
        .find(|m| m.get("method").is_none() && m["result"]["action"] == "accept")
        .expect("LEMON's own tool was allowed at once");
    assert_eq!(first["result"]["_meta"]["persist"], "session");
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "q3-allow"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    let accepted: Vec<Value> = rig
        .traffic("in")
        .into_iter()
        .filter(|m| m.get("method").is_none() && m["result"]["action"] == "accept")
        .collect();
    assert_eq!(accepted.len(), 2, "{accepted:?}");
    assert_eq!(
        accepted[1]["result"],
        json!({"action": "accept", "content": {}, "_meta": {"persist": "session"}})
    );
}

#[cfg(unix)]
#[test]
fn q1_driven_codex_request_user_input_becomes_questions_answered_together() {
    driven_user_input();
}

#[cfg(unix)]
#[test]
fn q2_driven_codex_elicitation_is_a_question_accepted_with_its_field_or_declined() {
    driven_elicitation();
}

/// Check Q6.
#[test]
fn q6_a_secret_answer_is_in_no_timeline() {
    driven_secret();
}

#[cfg(unix)]
#[test]
fn q3_driven_codex_tool_call_of_another_server_is_an_approval_of_kind_tool() {
    driven_tool_call();
}

/// Keeps the Unix-only bodies compiled on every platform.
#[allow(dead_code)]
const STANDIN: [fn(); 3] = [driven_user_input, driven_elicitation, driven_tool_call];

// ---------------------------------------------------------------------------- attached Codex

#[test]
fn q4_attached_codex_request_user_input_is_answered_through_the_daemon() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-q4");
    daemon.request(&json!(40), USER_INPUT, &user_input(THREAD, "turn-q4"));
    let asked = pending_questions(&mut client, session, 2);
    let listed = client.ok(
        "question.list",
        json!({"workspace": workspace, "state": "pending"}),
    );
    assert_eq!(listed["questions"].as_array().unwrap().len(), 2, "{listed}");
    for q in &asked {
        let body = if q["options"].as_array().is_some_and(|o| !o.is_empty()) {
            json!({"option": 0})
        } else {
            json!({"dismiss": true})
        };
        answer(
            &mut client,
            q,
            body,
            &format!("q4-{}", q["id"].as_str().unwrap()),
        );
    }
    assert_eq!(
        daemon.answer(&json!(40)),
        json!({"answers": {"db": {"answers": ["SQLite"]}}}),
        "a dismissed question has no answer"
    );
}

#[test]
fn q5_attached_codex_elicitation_is_answered_or_cancelled_when_the_tui_answers_first() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-q5");
    daemon.request(
        &json!(41),
        ELICITATION,
        &elicitation(THREAD, "turn-q5", "How many pages?"),
    );
    let asked = pending_questions(&mut client, session, 1);
    answer(&mut client, &asked[0], json!({"answer": "3"}), "q5-answer");
    assert_eq!(
        daemon.answer(&json!(41)),
        json!({"action": "accept", "content": {"pages": 3}})
    );
    // The TUI answers the next one first: the question is cancelled and LEMON sends nothing.
    daemon.request(
        &json!(42),
        ELICITATION,
        &elicitation(THREAD, "turn-q5", "How many more?"),
    );
    let next = wait_for(10 * SECOND, "the second question", || {
        pending_questions(&mut client, session, 1)
            .into_iter()
            .find(|q| q["question"] == "How many more?")
    });
    daemon.resolved(&json!(42));
    question_in(&mut client, &next["id"], "cancelled");
    let (kind, _) = client.refused(
        "question.answer",
        json!({"question": next["id"], "answer": "4", "change": "q5-late"}),
    );
    assert_eq!(kind, "stale");
    assert!(
        daemon.answers(&json!(42)).is_empty(),
        "nothing is sent for it"
    );
}
