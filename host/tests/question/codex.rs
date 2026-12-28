//! Codex questions of driven and attached sessions (docs/extension.md sections 7.3, 10.3 and
//! 11.6), and the approval of kind `tool` an MCP tool call of another server than LEMON's asks.
use crate::codex_daemon::{
    SECOND, THREAD, attach, pending_approval, pending_questions, question_in,
};
use crate::support::{Client, Rig, wait_for};
use serde_json::{Value, json};
use std::{thread, time::Duration};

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
        json!([{"label": "SQLite", "value": "SQLite", "about": "A local file"},
               {"label": "Postgres", "value": "Postgres", "about": "A server"}])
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

/// A question that cannot be read still waits: Codex is not told that the person dismissed it.
fn driven_unread() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, emit(95, USER_INPUT, &user_input("{{thread}}", "{{turn}}")),
               {"sleep": 60000}, {"result": "Done."}]),
    );
    let (mut client, _, session) = start_codex(&mut rig, "q7-start");
    let asked = pending_questions(&mut client, session, 2);
    let [db, name] = [
        "Which database should the service use?",
        "What should the service be called?",
    ]
    .map(|text| asked.iter().find(|q| q["question"] == text).expect(text));
    let journal = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    journal.busy_timeout(10 * SECOND).unwrap();
    journal
        .execute_batch(
            "CREATE TRIGGER unread AFTER INSERT ON commands WHEN NEW.method='question.answer'
             BEGIN UPDATE questions SET asked='x' WHERE state='pending'; END;",
        )
        .unwrap();
    answer(&mut client, db, json!({"option": 1}), "q7-db");
    thread::sleep(Duration::from_millis(400));
    assert_eq!(answers_to(&rig, 95), 0, "the other question still waits");
    journal
        .execute_batch(
            "DROP TRIGGER unread; UPDATE questions SET asked=1 WHERE typeof(asked)='text';",
        )
        .unwrap();
    answer(&mut client, name, json!({"answer": "ledger"}), "q7-name");
    assert_eq!(
        answered(&rig, 95)["result"],
        json!({"answers": {"db": {"answers": ["Postgres"]}, "name": {"answers": ["ledger"]}}})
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

#[test]
fn q1_driven_codex_request_user_input_becomes_questions_answered_together() {
    driven_user_input();
}

#[test]
fn q2_driven_codex_elicitation_is_a_question_accepted_with_its_field_or_declined() {
    driven_elicitation();
}

/// Check Q6.
#[test]
fn q6_a_secret_answer_is_in_no_timeline() {
    driven_secret();
}

#[test]
fn q7_a_question_that_cannot_be_read_is_not_taken_for_a_dismissed_one() {
    driven_unread();
}

#[test]
fn q3_driven_codex_tool_call_of_another_server_is_an_approval_of_kind_tool() {
    driven_tool_call();
}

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

/// docs/desktop.md section 7.2: a request of the daemon stays the same one when the host starts again,
/// also a question and a tool call of an MCP server, which have no item. What was answered before stays
/// answered, and what the daemon does not send again was answered in Codex.
#[test]
fn q8_the_next_host_goes_on_with_the_questions_the_daemon_still_asks() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-q8");
    let input = user_input(THREAD, "turn-q8");
    let form = elicitation(THREAD, "turn-q8", "How many pages?");
    let over = elicitation(THREAD, "turn-q8", "How many more?");
    let mut tool = elicitation(THREAD, "turn-q8", "Allow github to run create_issue?");
    tool["_meta"] = json!({"codex_approval_kind": "mcp_tool_call", "tool_name": "create_issue",
                           "tool_params": {"title": "Synthetic"}});
    daemon.request(&json!(0), USER_INPUT, &input);
    daemon.request(&json!(1), ELICITATION, &form);
    daemon.request(&json!(2), ELICITATION, &over);
    daemon.request(&json!(3), ELICITATION, &tool);
    let asked = pending_questions(&mut client, session, 4);
    let of = |question: &str| {
        let found = asked.iter().find(|q| q["question"] == question);
        found.cloned().unwrap_or_else(|| panic!("{asked:?}"))
    };
    let database = of("Which database should the service use?");
    let name = of("What should the service be called?");
    let (pages, more) = (of("How many pages?"), of("How many more?"));
    let approval = pending_approval(&mut client, session);
    assert_eq!(approval["kind"], "tool", "{approval}");
    // One of the two questions of the first request has its answer already.
    answer(&mut client, &database, json!({"option": 1}), "q8-database");
    question_in(&mut client, &database["id"], "answered");
    drop(client);
    rig.stop_host();

    daemon.set_resume_status(json!({"type": "active", "activeFlags": ["waitingOnUserInput"]}));
    daemon.set_after_resume(vec![
        json!({"id": 0, "method": USER_INPUT, "params": input}),
        json!({"id": 1, "method": ELICITATION, "params": form}),
        json!({"id": 2, "method": ELICITATION, "params": tool}),
    ]);
    let mut client = rig.serve();
    question_in(&mut client, &more["id"], "cancelled");
    let mut waiting: Vec<Value> = pending_questions(&mut client, session, 2)
        .iter()
        .map(|q| q["id"].clone())
        .collect();
    waiting.sort_by_key(Value::to_string);
    let mut same = vec![name["id"].clone(), pages["id"].clone()];
    same.sort_by_key(Value::to_string);
    assert_eq!(waiting, same, "no question stands there twice");
    let all = client.ok("approval.list", json!({}))["approvals"].clone();
    assert_eq!(all.as_array().map(Vec::len), Some(1), "{all}");
    assert_eq!(all[0]["id"], approval["id"], "{all}");

    answer(&mut client, &pages, json!({"answer": "3"}), "q8-pages");
    assert_eq!(
        daemon.answer_on(2, &json!(1)),
        json!({"action": "accept", "content": {"pages": 3}})
    );
    answer(&mut client, &name, json!({"answer": "ledger"}), "q8-name");
    assert_eq!(
        daemon.answer_on(2, &json!(0)),
        json!({"answers": {"db": {"answers": ["Postgres"]}, "name": {"answers": ["ledger"]}}})
    );
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "deny", "change": "q8-deny"}),
    );
    assert_eq!(daemon.answer_on(2, &json!(2))["action"], "decline");
}

/// The answer to a secret is kept nowhere: when the host that had it is gone, the request is asked anew.
#[test]
fn q9_the_questions_beside_an_answered_secret_are_asked_anew_at_the_next_host() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-q9");
    let mut input = user_input(THREAD, "turn-q9");
    input["questions"][1]["isSecret"] = json!(true);
    daemon.request(&json!(0), USER_INPUT, &input);
    let asked = pending_questions(&mut client, session, 2);
    let (secret, other): (Vec<&Value>, Vec<&Value>) =
        (asked.iter()).partition(|q| q["question"] == "What should the service be called?");
    answer(
        &mut client,
        secret[0],
        json!({"answer": "ledger"}),
        "q9-secret",
    );
    question_in(&mut client, &secret[0]["id"], "answered");
    drop(client);
    rig.stop_host();

    daemon.set_after_resume(vec![
        json!({"id": 0, "method": USER_INPUT, "params": input}),
    ]);
    let mut client = rig.serve();
    question_in(&mut client, &other[0]["id"], "cancelled");
    let anew = pending_questions(&mut client, session, 2);
    for (n, q) in anew.iter().enumerate() {
        let body = if q["question"] == "What should the service be called?" {
            json!({"answer": "ledger"})
        } else {
            json!({"option": 0})
        };
        answer(&mut client, q, body, &format!("q9-again-{n}"));
    }
    assert_eq!(
        daemon.answer_on(2, &json!(0)),
        json!({"answers": {"db": {"answers": ["SQLite"]}, "name": {"answers": ["ledger"]}}})
    );
}

/// docs/desktop.md section 7.2: the person can answer before the daemon has asked the next host again.
/// What Codex still asks gets that answer, and what was answered there meanwhile takes none.
#[test]
fn q10_an_answer_waits_until_the_daemon_has_asked_the_next_host_again() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-q10");
    let form = elicitation(THREAD, "turn-q10", "How many pages?");
    let over = elicitation(THREAD, "turn-q10", "How many more?");
    daemon.request(&json!(0), ELICITATION, &form);
    daemon.request(&json!(1), ELICITATION, &over);
    let asked = pending_questions(&mut client, session, 2);
    let (pages, more): (Vec<&Value>, Vec<&Value>) =
        (asked.iter()).partition(|q| q["question"] == "How many pages?");
    drop(client);
    rig.stop_host();

    daemon.set_resume_status(json!({"type": "active", "activeFlags": ["waitingOnUserInput"]}));
    daemon.set_after_resume(vec![
        json!({"id": 0, "method": ELICITATION, "params": form}),
    ]);
    daemon.keeps_its_list();
    let mut client = rig.serve();
    daemon.lists_after(SECOND / 2);
    answer(&mut client, pages[0], json!({"answer": "3"}), "q10-pages");
    assert_eq!(
        daemon.answer_on(2, &json!(0)),
        json!({"action": "accept", "content": {"pages": 3}})
    );
    let (kind, _) = client.refused(
        "question.answer",
        json!({"question": more[0]["id"], "answer": "4", "change": "q10-late"}),
    );
    assert_eq!(kind, "stale");
    let ended = question_in(&mut client, &more[0]["id"], "cancelled");
    assert!(ended["answer"].is_null(), "{ended}");
}

/// docs/desktop.md section 7.2: an answer belongs to the request it was given to. The daemon had it
/// although the connection dropped before it said so, and what a server asks later is asked anew.
#[test]
fn q11_an_answer_goes_to_no_later_request_with_the_same_words() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-q11");
    let form = elicitation(THREAD, "turn-q11", "How many pages?");
    let other = elicitation(THREAD, "turn-q11", "How many more?");
    daemon.request(&json!(0), ELICITATION, &form);
    daemon.request(&json!(1), ELICITATION, &other);
    let asked = pending_questions(&mut client, session, 2);
    let is_pages = |question: &&Value| question["question"] == "How many pages?";
    let pages = asked.iter().find(is_pages).unwrap();
    answer(&mut client, pages, json!({"answer": "3"}), "q11-pages");
    daemon.answer_on(1, &json!(0));

    daemon.set_resume_status(json!({"type": "active", "activeFlags": ["waitingOnUserInput"]}));
    daemon.set_after_resume(vec![
        json!({"id": 0, "method": ELICITATION, "params": other}),
    ]);
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    thread::sleep(3 * SECOND / 2);
    daemon.request(&json!(1), ELICITATION, &form);
    let anew = pending_questions(&mut client, session, 2);
    let later = anew.iter().find(is_pages).unwrap();
    assert_ne!(later["id"], pages["id"]);
    assert!(daemon.answers_on(2, &json!(1)).is_empty());
}
