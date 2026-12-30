//! The tools of a called conversation through `mcp.call`, as the MCP server and `lemonade plan` ask it
//! (docs/desktop.md sections 8.5 and 8.6).
use crate::rig::{Rig, row};
use lemonade_host::plan::NOT_CALLED;
use serde_json::{Value, json};

const NOW: i64 = 1_800_000_000_000;

impl Rig {
    /// `mcp.call` with a link that names the conversation `<agent>/<id>`.
    pub fn tool(&self, who: &str, tool: &str, arguments: Value) -> Value {
        let (agent, id) = who.split_once('/').unwrap();
        self.call(agent, json!({"agent": agent, "id": id}), tool, arguments)
    }

    fn call(&self, client: &str, conversation: Value, tool: &str, arguments: Value) -> Value {
        let client = json!({"name": client, "version": "1"});
        let mut link = json!({"ancestry": [], "cwd": self.main, "client": client});
        if !conversation.is_null() {
            link["conversation"] = conversation;
        }
        self.ok(
            "mcp.call",
            json!({"tool": tool, "arguments": arguments, "client": client, "link": link}),
        )
    }

    fn said(&self, who: &str, tool: &str, arguments: Value) -> String {
        let answer = self.tool(who, tool, arguments);
        let text = answer["text"].as_str();
        text.unwrap_or_else(|| panic!("{tool}: {answer}"))
            .to_owned()
    }

    fn count(&self, sql: &str) -> i64 {
        self.db().query_row(sql, [], |row| row.get(0)).unwrap()
    }

    /// A prompt in Cursor, as its hook tells it.
    fn cursor(&self, conversation: &str) {
        let cwd = self.main.to_string_lossy();
        let payload = json!({"conversation_id": conversation, "generation_id": conversation,
            "hook_event_name": "beforeSubmitPrompt", "cursor_version": "2026.12.15",
            "workspace_roots": [cwd], "prompt": "Hello"});
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis();
        let doc = json!({"v": 1, "source": "cursor", "phase": "post", "at": at as i64,
            "cwd": cwd, "pid": 1, "payload": payload, "files": []});
        self.ok(
            "journal.record",
            json!({"source": "cursor", "payload": doc}),
        );
    }
}

#[test]
fn an_agent_makes_a_plan_and_reports_on_it_in_one_line_each() {
    let rig = Rig::new();
    let a = "claude-code/a";
    assert_eq!(
        rig.said(a, "get_plan", json!({})),
        "The project has no plan yet. Make one with set_plan."
    );
    let plan = row(&[("read", 1), ("write", 3)]);
    assert_eq!(
        rig.said(a, "set_plan", plan),
        "Stored the plan \"Export dates\": 1 feature, 2 steps. The plan is at 0%."
    );
    let changes = json!({"changes": [{"op": "done", "step": "read"},
                                     {"op": "start", "step": "write", "now": "Writing the rows"}]});
    assert_eq!(
        rig.said(a, "report_progress", changes),
        "Stored: done read, start write. The plan is at 25%."
    );
    // Another agent that is called later gets the same plan.
    let shown = rig.said("codex/x", "get_plan", json!({}));
    assert!(
        shown.contains(
            "write [3] doing by claude-code/a, after read: Step write (now: Writing the rows)"
        ),
        "{shown}"
    );
    let plan = rig.tool("codex/x", "get_plan", json!({"feature": "dates"}));
    assert_eq!(plan["plan"], rig.show());
    assert!(plan["text"].as_str().unwrap().contains("Dates: 25%"));
}

#[test]
fn an_answer_names_the_steps_that_were_left_in_progress() {
    let rig = Rig::new();
    let a = "claude-code/a";
    let mut plan = row(&[("read", 1), ("write", 1), ("tests", 1)]);
    plan["features"][0]["steps"][1]["tasks"] = json!(["Rows", "Head"]);
    rig.said(a, "set_plan", plan);
    let said = |by: &str, changes: Value| {
        let text = rig.said(by, "report_progress", json!({ "changes": changes }));
        let open = text
            .split_once(" Still in progress: ")
            .map(|(_, open)| open);
        open.map(|open| open.replace(" Send done for what works and was checked.", ""))
    };
    let task = |name: &str| json!({"op": "task_done", "step": "write", "task": name});
    let of = |op: &str, step: &str| json!({ "op": op, "step": step });
    assert_eq!(said(a, json!([of("start", "read")])), None);
    // What it goes on with it names itself.
    assert_eq!(said(a, json!([of("start", "write"), task("Rows")])), None);
    let whole = "write (all its tasks are done).".to_owned();
    assert_eq!(said(a, json!([task("Head")])), Some(whole.clone()));
    assert_eq!(said(a, json!([task("Head"), of("start", "tests")])), None);
    // Another conversation is not told of the work of this one.
    assert_eq!(said("codex/x", json!([of("done", "tests")])), None);
    let both = "read and write (all its tasks are done).".to_owned();
    assert_eq!(said(a, json!([of("done", "tests")])), Some(both));
    assert_eq!(said(a, json!([of("done", "read")])), Some(whole));
    assert_eq!(said(a, json!([of("done", "write")])), None);
}

#[test]
fn a_step_that_another_conversation_took_over_is_not_asked_of_the_first() {
    let rig = Rig::new();
    let (a, b) = ("claude-code/a", "codex/x");
    rig.said(
        a,
        "set_plan",
        row(&[("read", 1), ("write", 1), ("tests", 1)]),
    );
    let said = |by: &str, changes: Value| {
        let text = rig.said(by, "report_progress", json!({ "changes": changes }));
        text.split_once(" Still in progress: ")
            .is_some_and(|(_, open)| open.contains("read"))
    };
    let of = |op: &str, step: &str| json!({ "op": op, "step": step });
    let start = json!([
        of("start", "read"),
        of("start", "write"),
        of("start", "tests")
    ]);
    assert!(!said(a, start));
    // A name is no work.
    let name = json!([{"op": "rename", "step": "read", "name": "Read the dates"}]);
    assert!(!said(b, name));
    assert!(said(a, json!([of("done", "write")])));
    let now = json!([{"op": "now", "step": "read", "text": "Half dates"}]);
    assert!(!said(b, now));
    assert!(!said(a, json!([of("done", "tests")])));
    // It took it up again.
    assert!(!said(
        a,
        json!([{"op": "now", "step": "read", "text": "All dates"}])
    ));
    assert!(said(a, json!([of("done", "tests")])));
}

#[test]
fn a_refused_call_says_what_to_send_instead_and_stores_nothing() {
    let rig = Rig::new();
    let a = "claude-code/a";
    rig.said(a, "set_plan", row(&[("read", 1)]));
    let before = rig.rows();
    for (tool, arguments, said) in [
        (
            "report_progress",
            json!({"changes": [{"op": "start", "step": "red"}]}),
            "Change 1 (start): ",
        ),
        ("report_progress", json!({}), "changes is no list. "),
        (
            "report_progress",
            json!({"changes": [], "step": "read"}),
            "\"step\" is not known here. Send only changes, such as {\"changes\": [{\"op\": \"start\", \"step\": \"read-dates\"}]}.",
        ),
        ("get_plan", json!({"feature": 3}), "feature is no text. "),
        (
            "get_plan",
            json!({"feature": "Times"}),
            "The plan has no feature \"Times\". Its features are Dates.",
        ),
        (
            "set_plan",
            json!({"title": "x"}),
            "The plan: features is missing. ",
        ),
    ] {
        let answer = rig.tool(a, tool, arguments);
        let error = answer["error"].as_str().unwrap_or("");
        assert!(error.starts_with(said), "{tool}: {answer}");
    }
    // Another conversation cannot put its plan in the place of one that has begun.
    rig.said(
        a,
        "report_progress",
        json!({"changes": [{"op": "start", "step": "read"}]}),
    );
    let answer = rig.tool("codex/x", "set_plan", row(&[("other", 1)]));
    let error = answer["error"].as_str().unwrap();
    assert!(
        error.contains("report_progress") && error.contains("replace"),
        "{error}"
    );
    assert_eq!(rig.show()["steps"][0]["id"], "read");
    assert_ne!(rig.rows(), before);
}

#[test]
fn a_conversation_that_did_not_call_is_served_by_no_tool() {
    let rig = Rig::new();
    let sessions = rig.count("SELECT count(*) FROM sessions");
    for tool in [
        "get_plan",
        "set_plan",
        "report_progress",
        "note_assumption",
        "report_step",
        "ask_decision",
        "get_decisions",
        "why_line",
    ] {
        let answer = rig.tool("codex/unknown", tool, json!({}));
        assert_eq!(answer, json!({ "error": NOT_CALLED }), "{tool}");
    }
    assert_eq!(rig.count("SELECT count(*) FROM sessions"), sessions);
}

#[test]
fn the_other_tools_land_in_the_session_of_the_conversation() {
    let rig = Rig::new();
    let noted = rig.tool(
        "codex/x",
        "note_assumption",
        json!({"key": "limit", "value": "10"}),
    );
    assert_eq!(noted["status"], "assumption");
    let step = json!({"kind": "cause", "text": "The dates have no time zone"});
    assert_eq!(rig.tool("codex/x", "report_step", step)["recorded"], true);
    let plan = json!({"kind": "plan", "text": "x", "items": [{"text": "a"}]});
    let refused = rig.tool("codex/x", "report_step", plan);
    assert!(refused["error"].as_str().unwrap().contains("report_step"));
    let of_x = "(SELECT id FROM sessions WHERE actor='codex' AND agent_session='x')";
    for table in ["decisions", "steps"] {
        let sql = format!("SELECT count(*) FROM {table} WHERE session={of_x}");
        assert_eq!(rig.count(&sql), 1, "{table}");
    }
    // The session was made for the first call, and the hooks go on with it.
    let cwd = rig.main.to_string_lossy();
    let payload = json!({"session_id": "x", "hook_event_name": "UserPromptSubmit", "cwd": cwd,
                         "turn_id": "t", "prompt": "Hello"});
    let doc = json!({"v": 1, "source": "codex", "phase": "post", "at": NOW, "cwd": cwd, "pid": 1,
                     "payload": payload, "files": []});
    rig.ok("journal.record", json!({"source": "codex", "payload": doc}));
    assert_eq!(
        rig.count("SELECT count(*) FROM sessions WHERE actor='codex'"),
        1
    );
}

#[test]
fn a_report_that_waited_for_a_host_lands_in_the_conversation_it_names() {
    let rig = Rig::new();
    let client = json!({"name": "codex", "version": "1"});
    let link = json!({"conversation": {"agent": "codex", "id": "x"}, "ancestry": [], "cwd": "",
                      "client": client});
    let doc = json!({"v": 1, "source": "mcp", "phase": "post", "at": NOW, "cwd": "", "pid": 1,
        "files": [], "payload": {"tool": "note_assumption", "client": client, "link": link,
                                 "arguments": {"key": "limit", "value": "10"}}});
    let stored = rig.ok("journal.record", json!({"source": "mcp", "payload": doc}));
    assert_eq!(stored["stored"], 1);
    let session = "SELECT count(*) FROM decisions d JOIN sessions s ON s.id=d.session
                   WHERE s.actor='codex' AND s.agent_session='x'";
    assert_eq!(rig.count(session), 1);
}

#[test]
fn cursor_is_known_by_the_only_called_conversation_that_runs_in_the_project() {
    let rig = Rig::new();
    let calling = |rig: &Rig| rig.call("cursor-agent", Value::Null, "conversation", json!({}));
    let nobody = json!({ "conversation": null });
    let rows = "SELECT (SELECT count(*) FROM sessions) + (SELECT count(*) FROM workspaces)";
    let before = rig.count(rows);
    assert_eq!(calling(&rig), nobody);
    assert_eq!(rig.count(rows), before, "looking stores nothing");
    rig.cursor("c-1");
    assert_eq!(calling(&rig), nobody, "it runs, and it did not call");
    rig.called("cursor", "c-1");
    assert_eq!(
        calling(&rig),
        json!({"conversation": {"agent": "cursor", "id": "c-1"}})
    );
    // With two that run, nothing says which one it is.
    rig.cursor("c-2");
    assert_eq!(calling(&rig), nobody);
}

#[test]
fn an_agent_hears_that_the_plan_has_no_step_left_and_what_to_do() {
    let rig = Rig::new();
    let a = "claude-code/a";
    rig.said(a, "set_plan", row(&[("read", 1), ("write", 3)]));
    let drop = |id: &str| json!({"op": "drop", "step": id, "reason": "Not needed"});
    let said = rig.said(
        a,
        "report_progress",
        json!({"changes": [drop("read"), drop("write")]}),
    );
    let empty = "The plan has no step left. Send add for new steps, or set_plan with replace for a \
                 new plan.";
    assert_eq!(said, format!("Stored: drop read, drop write. {empty}"));
    let shown = rig.said("codex/x", "get_plan", json!({}));
    let head = shown.lines().next().unwrap();
    assert_eq!(
        head,
        format!("Plan \"Export dates\" (active): 2 steps dropped. {empty}")
    );
    let add = json!({"op": "add", "step": "new", "name": "New", "size": 1, "feature": "Dates", "reason": "r"});
    assert_eq!(
        rig.said("codex/x", "report_progress", json!({"changes": [add]})),
        "Stored: add new. The plan is at 0%."
    );
}

#[test]
fn an_answer_says_what_was_sent_and_does_not_count() {
    let rig = Rig::new();
    let a = "claude-code/a";
    let tasks = json!([{"name": "One", "done": true}, "Two"]);
    let mut plan = row(&[("read", 1), ("parse", 1), ("write", 1)]);
    for i in 0..3 {
        plan["features"][0]["steps"][i]["tasks"] = tasks.clone();
    }
    plan["features"][0]["steps"][2]["state"] = json!("doing");
    let stored = "Stored the plan \"Export dates\": 1 feature, 3 steps. The plan is at 17%.";
    assert_eq!(
        rig.said(a, "set_plan", plan),
        format!(
            "{stored} Finished tasks of read and parse are stored as not finished: these steps have \
             not begun."
        )
    );
    let share = |step: &str| json!({"op": "now", "step": step, "text": "Rows", "share": 0.9});
    let said = |changes: Value| {
        let said = rig.said(a, "report_progress", json!({ "changes": changes }));
        said.split_once("%. ").map(|(_, more)| more.to_owned())
    };
    assert_eq!(
        said(json!([share("write")])).as_deref(),
        Some("The share of write does not count: its tasks do.")
    );
    assert_eq!(rig.show()["steps"][2]["part"], 0.5);
    let add = json!({"op": "add", "step": "new", "name": "New", "size": 1, "feature": "Dates",
                     "tasks": tasks, "reason": "r"});
    let split = json!({"op": "split", "step": "parse", "reason": "r", "into": [
        {"id": "days", "name": "Days", "size": 1, "tasks": tasks},
        {"id": "zones", "name": "Zones", "size": 1, "tasks": tasks, "state": "done"}]});
    assert_eq!(
        said(json!([add, split, share("read")])).as_deref(),
        Some(
            "Finished tasks of new and days are stored as not finished: these steps have not begun. \
             The share of read does not count: its tasks do."
        )
    );
    // Nothing is said of what counts.
    let add = json!({"op": "add", "step": "plain", "name": "Plain", "size": 1, "feature": "Dates",
                     "tasks": ["One"], "reason": "r"});
    assert_eq!(said(json!([add])), None);
    assert_eq!(
        said(json!([share("plain")])).as_deref(),
        Some("The share of plain does not count: its tasks do.")
    );
    assert_eq!(
        said(json!([{"op": "now", "step": "days", "text": "Days"}])),
        None
    );
}
