//! The to-do list of an agent that reports no plan (docs/desktop.md section 8.7).
use crate::rig::{Rig, row};
use lemonade_host::{
    plan::store,
    steps::{self, ClaudeReader, Draft, PlanItem, plan},
};
use rusqlite::params;
use serde_json::{Value, json};

impl Rig {
    /// A text of the agent with a list in it, as the engine stores one of `source`.
    fn text(&self, session: i64, source: &str, lines: &[&str]) {
        let db = self.db();
        let items: Vec<Value> = lines
            .iter()
            .map(|line| json!({"text": line, "status": "pending", "source": source}))
            .collect();
        db.execute(
            "INSERT INTO steps(workspace, session, at, kind, text, provenance, source, kind_by,
               items, seq)
             SELECT workspace, id, ?2, 'plan', 'The plan', 'claim', ?3, 'agent', ?4, seq+1
             FROM sessions WHERE id=?1",
            params![session, NOW + 60_000, source, json!(items).to_string()],
        )
        .unwrap();
        plan::refresh(&db, session).unwrap();
    }

    /// A prompt of a Claude Code conversation, as its hook tells it. Returns the session.
    fn prompt(&self, conversation: &str, text: &str, at: i64) -> i64 {
        self.prompt_to("claude-code", conversation, text, at)
    }

    fn prompt_to(&self, agent: &str, conversation: &str, text: &str, at: i64) -> i64 {
        let cwd = self.main.to_string_lossy();
        let payload = match agent {
            "cursor" => json!({"conversation_id": conversation, "workspace_roots": [cwd],
                               "hook_event_name": "beforeSubmitPrompt", "prompt": text}),
            _ => json!({"session_id": conversation, "hook_event_name": "UserPromptSubmit",
                        "cwd": cwd, "prompt": text}),
        };
        let doc = json!({"v": 1, "source": agent, "phase": "post", "at": at, "cwd": cwd,
                         "pid": 1, "payload": payload, "files": []});
        self.ok("journal.record", json!({"source": agent, "payload": doc}));
        self.db()
            .query_row(
                "SELECT id FROM sessions WHERE agent_session=?1",
                [conversation],
                |r| r.get(0),
            )
            .unwrap()
    }

    /// A list of the agent's own, or (`kind` done) a new state of its items.
    fn list(&self, session: i64, kind: &str, items: &[(&str, &str)]) {
        let items: Vec<Value> = items
            .iter()
            .map(|(text, status)| json!({"text": text, "status": status}))
            .collect();
        let client = json!({"name": "claude-code", "version": "2"});
        self.ok(
            "mcp.call",
            json!({"tool": "report_step", "client": client,
                   "arguments": {"kind": kind, "text": "The list", "items": items},
                   "link": {"session": session, "ancestry": [], "cwd": self.main, "client": client}}),
        );
    }
}

const NOW: i64 = 1_800_000_000_000;

/// A Claude Code conversation whose agent keeps a list with the task tools.
struct Chat {
    rig: Rig,
    session: i64,
    reader: ClaudeReader,
    at: i64,
    /// How long after the one before each line of the transcript comes, in milliseconds.
    pace: i64,
}

impl Chat {
    fn new() -> Self {
        let rig = Rig::new();
        let session = rig.prompt("a", "Fill the calendar", NOW);
        Self {
            rig,
            session,
            reader: ClaudeReader::new(),
            at: NOW,
            pace: 1000,
        }
    }

    fn lines(&mut self, lines: &[Value]) {
        let db = self.rig.db();
        for line in lines {
            self.at += self.pace;
            let said = self.reader.line(line, self.at);
            steps::record_parsed(&db, self.session, &said).unwrap();
        }
    }

    fn call(&mut self, name: &str, input: Value, told: Value) {
        let id = format!("toolu_{}", self.at);
        self.lines(&[
            json!({"type": "assistant", "message": {"id": id, "content": [
                {"type": "tool_use", "id": id, "name": name, "input": input}]}}),
            json!({"type": "user", "toolUseResult": told, "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": id, "content": "Done"}]}}),
        ]);
    }

    fn create(&mut self, id: u32, subject: &str) {
        let task = json!({"id": id.to_string(), "subject": subject});
        self.call(
            "TaskCreate",
            json!({"subject": subject}),
            json!({"task": task}),
        );
    }

    /// The task is in this state now. Gives what the map shows.
    fn update(&mut self, id: u32, status: &str) -> (i64, Vec<(String, String)>) {
        let id = id.to_string();
        let input = json!({"taskId": id, "status": status});
        self.call("TaskUpdate", input, json!({"success": true, "taskId": id}));
        self.shows()
    }

    fn todos(&mut self, items: &[(&str, &str)]) {
        let todos: Vec<Value> = items
            .iter()
            .map(|(text, status)| json!({"content": text, "status": status}))
            .collect();
        self.call("TodoWrite", json!({"todos": todos}), Value::Null);
    }

    fn prompt(&mut self, text: &str) {
        self.at += 1000;
        self.rig.prompt("a", text, self.at);
        self.lines(&[json!({"type": "user", "message": {"role": "user", "content": text}})]);
    }

    /// The percentage and each step with its state.
    fn shows(&self) -> (i64, Vec<(String, String)>) {
        let plan = self.rig.show();
        let steps = plan["steps"].as_array().cloned().unwrap_or_default();
        let text = |step: &Value, field: &str| step[field].as_str().unwrap().to_owned();
        (
            plan["percent"]["value"].as_i64().unwrap_or(-1),
            (steps.iter())
                .map(|step| (text(step, "name"), text(step, "state")))
                .collect(),
        )
    }
}

fn shown(percent: i64, steps: &[(&str, &str)]) -> (i64, Vec<(String, String)>) {
    let own = |(name, state): &(&str, &str)| ((*name).to_owned(), (*state).to_owned());
    (percent, steps.iter().map(own).collect())
}

#[test]
fn every_instruction_brings_the_list_its_agent_keeps_for_it() {
    let mut chat = Chat::new();
    for (id, subject) in [
        (1, "Add Wednesday"),
        (2, "Add Thursday"),
        (3, "Read it again"),
    ] {
        chat.create(id, subject);
    }
    assert_eq!(chat.update(1, "in_progress").0, 0);
    assert_eq!(chat.update(1, "completed").0, 33);
    assert_eq!(chat.update(2, "completed").0, 67);
    let whole = [
        ("Add Wednesday", "done"),
        ("Add Thursday", "done"),
        ("Read it again", "done"),
    ];
    assert_eq!(chat.update(3, "completed"), shown(100, &whole));

    chat.prompt("Now the weekend");
    assert_eq!(
        chat.shows(),
        shown(100, &whole),
        "until the agent has another list"
    );
    // Claude Code numbers the tasks through the whole conversation.
    for (id, subject) in [(4, "Add Friday"), (5, "Add Saturday"), (6, "Read it again")] {
        chat.create(id, subject);
    }
    let next = [
        ("Add Friday", "todo"),
        ("Add Saturday", "todo"),
        ("Read it again", "todo"),
    ];
    assert_eq!(chat.shows(), shown(0, &next));
    assert_eq!(chat.update(4, "completed").0, 33);
    // What the agent takes off its list leaves the map.
    let without = [("Add Friday", "done"), ("Add Saturday", "todo")];
    assert_eq!(chat.update(6, "deleted"), shown(50, &without));
    let done = [("Add Friday", "done"), ("Add Saturday", "done")];
    assert_eq!(chat.update(5, "completed"), shown(100, &done));
}

#[test]
fn an_item_is_finished_as_often_as_its_agent_says_so() {
    // A quick agent does all of it within the two seconds that two channels can be apart.
    for pace in [1000, 50] {
        let mut chat = Chat::new();
        chat.pace = pace;
        chat.create(1, "Write it");
        chat.create(2, "Run the tests");
        chat.update(1, "completed");
        assert_eq!(chat.update(2, "completed").0, 100, "{pace} ms");
        assert_eq!(chat.update(2, "in_progress").0, 50, "{pace} ms");
        assert_eq!(chat.update(2, "completed").0, 100, "{pace} ms");
        // The list is told whole: the same words are there twice.
        for (last, percent) in [("pending", 67), ("completed", 100), ("pending", 67)] {
            chat.todos(&[
                ("Write it", "completed"),
                ("Run the tests", "completed"),
                ("Run the tests", last),
            ]);
            assert_eq!(chat.shows().0, percent, "{pace} ms");
        }
    }
}

/// The stream of a session and its transcript tell the same calls, each with a time of its own.
#[test]
fn a_list_that_two_channels_tell_has_each_step_once() {
    let call = |n: i64, name: &str, input: Value, told: Value| {
        let id = format!("toolu_{n}");
        let use_ = json!({"type": "tool_use", "id": id, "name": name, "input": input});
        let result = json!({"type": "tool_result", "tool_use_id": id, "content": "Done"});
        [
            json!({"type": "assistant", "message": {"id": id, "content": [use_]}}),
            json!({"type": "user", "toolUseResult": told,
                   "message": {"role": "user", "content": [result]}}),
        ]
    };
    let mut lines: Vec<Value> = Vec::new();
    for (n, subject) in [(1, "Read"), (2, "Write"), (3, "Run the tests")] {
        let task = json!({"task": {"id": n.to_string(), "subject": subject}});
        lines.extend(call(n, "TaskCreate", json!({"subject": subject}), task));
    }
    let states = [
        (1, "in_progress"),
        (1, "completed"),
        (1, "in_progress"),
        (1, "completed"),
        (2, "completed"),
        (3, "deleted"),
    ];
    for (n, (id, status)) in (4..).zip(states) {
        let input = json!({"taskId": id.to_string(), "status": status});
        lines.extend(call(n, "TaskUpdate", input, json!({"success": true})));
    }
    // One line is told 20 ms after the other. The second channel is `late` by so many milliseconds,
    // and it comes up to `behind` lines after the first.
    let told = |late: Option<i64>, behind: usize| {
        let rig = Rig::new();
        let session = rig.prompt("a", "Fill the calendar", NOW);
        let db = rig.db();
        let mut channels = [ClaudeReader::new(), ClaudeReader::new()];
        let mut tell = |channel: usize, place: usize| {
            let Some(line) = lines.get(place) else {
                return;
            };
            let at = NOW + 1_000 + place as i64 * 20 + late.unwrap_or(0) * channel as i64;
            let said = channels[channel].line(line, at);
            steps::record_parsed(&db, session, &said).unwrap();
        };
        for place in 0..lines.len() + behind {
            tell(0, place);
            if late.is_some()
                && let Some(place) = place.checked_sub(behind)
            {
                tell(1, place);
            }
        }
        let texts: Vec<String> = db
            .prepare("SELECT text FROM steps WHERE source='todo' ORDER BY at, id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        (texts, rig.show()["percent"]["value"].clone())
    };
    let once = told(None, 0);
    assert_eq!((once.0.len(), &once.1), (9, &json!(100)), "{:?}", once.0);
    for late in [-35, -5, 0, 5, 35] {
        for behind in [0, 1, 2, 5, lines.len()] {
            let twice = told(Some(late), behind);
            assert_eq!(twice, once, "{late} ms, {behind} lines behind");
        }
    }
}

#[test]
fn a_step_of_the_list_is_known_again_beside_the_plan_of_a_plan_mode() {
    let rig = Rig::new();
    let session = rig.prompt("a", "Fill the calendar", NOW);
    let is_new = |draft: Draft| {
        let stored = steps::record(&rig.db(), session, draft.at, &[draft]).unwrap();
        stored[0].changed()
    };
    let item = |status, source| PlanItem::new("Read", status, source);
    let list = |at| plan::draft("", vec![item("pending", "todo")], "todo", at);
    let done = |at| plan::item_update(&item("completed", "todo"), "todo", at);
    let text = |at| plan::draft("", vec![item("pending", "exit-plan")], "exit-plan", at);
    assert!(is_new(list(NOW + 1_000)));
    assert!(is_new(done(NOW + 2_000)));
    assert!(is_new(text(NOW + 10_000)));
    // Later than the time that two channels can be apart: only the list itself says that it is known.
    assert!(!is_new(done(NOW + 20_000)));
    assert!(!is_new(text(NOW + 30_000)));
}

#[test]
fn a_list_is_named_as_its_conversation_is() {
    for (agent, sign) in [("claude-code", '/'), ("codex", '$'), ("cursor", '/')] {
        let rig = Rig::new();
        rig.called(agent, "t");
        let said = format!("{sign}lemon app Fill the calendar with the days of the trip");
        let session = rig.prompt_to(agent, "t", &said, NOW);
        rig.list(session, "plan", &[("Read", "pending")]);
        let names = || {
            let plan = rig.show();
            let state = rig.ok("app.state", json!({}));
            let calls = state["calls"].as_array().unwrap();
            let call = calls.iter().find(|call| call["conversation"] == "t");
            let feature = plan["features"][0]["name"].clone();
            (
                plan["title"].clone(),
                call.unwrap()["title"].clone(),
                feature,
            )
        };
        let asked = json!("Fill the calendar with the days of the trip");
        let short = json!("Fill the calendar with the days of the…");
        assert_eq!(names(), (asked.clone(), asked, short), "{agent}");
        // The agent names its conversation.
        let named = "UPDATE sessions SET title='Trip calendar', title_set=1 WHERE id=?1";
        rig.db().execute(named, [session]).unwrap();
        let title = json!("Trip calendar");
        assert_eq!(names(), (title.clone(), title.clone(), title), "{agent}");
    }
}

#[test]
fn a_list_that_is_given_up_leaves_the_map_and_a_finished_one_stays() {
    let mut chat = Chat::new();
    let list = [("Read", "completed"), ("Write", "in_progress")];
    chat.todos(&list);
    assert_eq!(chat.shows().0, 50);
    chat.todos(&[]);
    assert_eq!(chat.rig.show(), Value::Null);
    // Another conversation of the project has its list still.
    let other = chat.rig.prompt("b", "Import dates", NOW);
    chat.rig.list(other, "plan", &[("Older", "pending")]);
    chat.todos(&list);
    chat.todos(&[]);
    assert_eq!(chat.shows(), shown(0, &[("Older", "todo")]));
    chat.todos(&[("Read", "completed"), ("Write", "completed")]);
    chat.todos(&[]);
    assert_eq!(
        chat.shows(),
        shown(100, &[("Read", "done"), ("Write", "done")])
    );
}

#[test]
fn a_command_belongs_to_the_item_its_agent_worked_on_and_to_none_of_a_later_list() {
    let mut chat = Chat::new();
    let run = |chat: &mut Chat, command: &str| {
        chat.at += 1000;
        let cwd = chat.rig.main.to_string_lossy().into_owned();
        let payload = json!({"session_id": "a", "hook_event_name": "PostToolUse", "cwd": cwd,
            "tool_name": "Bash", "tool_use_id": format!("toolu_{command}"),
            "tool_input": {"command": command}, "tool_response": {"stdout": "", "stderr": ""}});
        let doc = json!({"v": 1, "source": "claude-code", "phase": "post", "at": chat.at,
                         "cwd": cwd, "pid": 1, "payload": payload, "files": []});
        let doc = json!({"source": "claude-code", "payload": doc});
        chat.rig.ok("journal.record", doc);
    };
    // The step of each command, the oldest first.
    let steps = |chat: &Chat| -> Vec<Value> {
        let asked = json!({"project": chat.rig.workspace, "limit": 100});
        let told = chat.rig.ok("app.events", asked);
        let events = told["events"].as_array().unwrap().iter();
        let commands = events.filter(|e| e["kind"] == "check" || e["kind"] == "run");
        commands.map(|event| event["step"].clone()).collect()
    };
    chat.create(1, "Write it");
    chat.create(2, "Run the tests");
    chat.create(3, "Run the tests");
    chat.update(1, "completed");
    // Two items with the same words.
    for (id, command) in [(2, "npm test"), (3, "npm run e2e")] {
        chat.update(id, "in_progress");
        run(&mut chat, command);
        chat.update(id, "completed");
    }
    assert_eq!(steps(&chat), ["item-2", "item-3"]);
    chat.prompt("Now the other one");
    run(&mut chat, "ls");
    assert_eq!(
        steps(&chat),
        [json!("item-2"), json!("item-3"), Value::Null]
    );
    chat.create(4, "Run the tests");
    chat.update(4, "in_progress");
    run(&mut chat, "npm run lint");
    let now = [Value::Null, Value::Null, Value::Null, json!("item-1")];
    assert_eq!(steps(&chat), now);
}

#[test]
fn the_newest_to_do_list_is_drawn_as_one_feature_and_never_stored() {
    let rig = Rig::new();
    let session = rig.prompt(
        "a",
        "Export the dates of the calendar as a CSV file, please",
        NOW,
    );
    assert_eq!(rig.show(), Value::Null, "LEMON makes up no steps");
    let long = "Write the rows with every column the person asked for";
    rig.list(
        session,
        "plan",
        &[
            ("Read", "completed"),
            ("Parse", "in_progress"),
            (long, "pending"),
        ],
    );
    let shown = rig.show();
    assert_eq!(
        (&shown["from"], &shown["state"]),
        (&json!("todo"), &json!("active"))
    );
    assert_eq!(
        shown["title"],
        "Export the dates of the calendar as a CSV file, please"
    );
    assert_eq!(shown["features"].as_array().unwrap().len(), 1);
    // Named by the title, in the 40 characters a name has.
    assert_eq!(
        shown["features"][0]["name"],
        "Export the dates of the calendar as a C…"
    );
    assert_eq!(shown["features"][0]["percent"], 33);
    // One of three.
    assert_eq!(
        shown["percent"],
        json!({"value": 33, "done": 3.0, "total": 9, "estimate": true, "was": null})
    );
    let steps = shown["steps"].as_array().unwrap();
    let said: Vec<(&str, &str, u64)> = steps
        .iter()
        .map(|s| {
            let text = |field: &str| s[field].as_str().unwrap();
            (text("name"), text("state"), s["order"].as_u64().unwrap())
        })
        .collect();
    assert_eq!(
        said,
        [
            ("Read", "done", 0),
            ("Parse", "doing", 1),
            ("Write the rows with every column the pe…", "todo", 2)
        ]
    );
    for step in steps {
        assert_eq!((&step["size"], &step["after"]), (&json!(3), &json!([])));
        assert_eq!(step["by"]["kind"], "inference");
        assert_eq!(step["by"]["conversation"], "claude-code/a");
    }
    assert_eq!(rig.rows(), "", "nothing is stored");
    let db = rig.db();
    let of = |who: &str| store::step_of(&db, &rig.workspace, who).unwrap();
    assert_eq!(of("claude-code/a").as_deref(), Some("item-2"));
    assert_eq!(of("claude-code/b"), None);

    rig.list(
        session,
        "done",
        &[("Parse", "completed"), (long, "completed")],
    );
    let later = rig.show();
    assert_eq!(later["id"], shown["id"]);
    assert!(
        later["seq"].as_i64() > shown["seq"].as_i64(),
        "a window notices the change"
    );
    assert_eq!(
        (&later["state"], &later["percent"]["value"]),
        (&json!("done"), &json!(100))
    );
    assert_eq!(rig.ok("plan.show", json!({ "plan": later["id"] })), later);
    assert_eq!(rig.changes(&later).len(), 0);
    let list = rig.ok("plan.list", json!({ "workspace": rig.workspace }));
    assert_eq!(list["plans"], json!([]));
}

#[test]
fn a_list_in_a_text_is_no_to_do_list() {
    let rig = Rig::new();
    let session = rig.prompt("a", "Plan the export", NOW);
    let lines = ["File: src/export.mjs", "No tests are needed"];
    let texts = ["exit-plan", "codex-text", "commentary"];
    // The plan of a plan mode, or a list in what the agent says: nobody tells how far a line is.
    for source in texts {
        rig.text(session, source, &lines);
        assert_eq!(rig.show(), Value::Null, "{source}");
    }
    // The list that the agent keeps stands also when a text comes after it.
    let names = || {
        rig.show()["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["name"].clone())
            .collect::<Vec<_>>()
    };
    rig.list(session, "plan", &[("Read", "in_progress")]);
    assert_eq!(names(), ["Read"]);
    for source in texts {
        rig.text(session, source, &lines);
        assert_eq!(names(), ["Read"], "{source}");
    }
}

#[test]
fn a_list_of_an_uncalled_conversation_is_not_shown_and_a_reported_plan_takes_over() {
    let rig = Rig::new();
    let uncalled = rig.prompt("nobody", "Something else", NOW);
    rig.list(uncalled, "plan", &[("Theirs", "pending")]);
    assert_eq!(rig.show(), Value::Null);
    let session = rig.prompt("a", "Export dates", NOW + 1);
    rig.list(session, "plan", &[("Mine", "pending")]);
    let other = rig.prompt("b", "Import dates", NOW + 2);
    rig.list(other, "plan", &[("Newer", "pending")]);
    let shown = rig.show();
    assert_eq!(shown["steps"][0]["name"], "Newer", "the newest list");

    // An agent that names a step of a list gets told that there is no plan yet.
    let (said, kind) = rig.refused(
        "claude-code/a",
        "changes",
        json!([{"op": "start", "step": "item-1"}]),
    );
    assert_eq!(kind, "not_found");
    assert_eq!(
        said,
        "The project has no plan yet. Make one with set_plan, with the steps you have finished as done."
    );
    let set = rig.set("claude-code/a", row(&[("read", 1)]));
    assert_eq!(
        (&set["number"], &set["from"]),
        (&json!(1), &json!("reported"))
    );
    rig.list(session, "plan", &[("Again", "pending")]);
    assert_eq!(
        rig.show(),
        set,
        "a list that comes later does not come back"
    );
}

#[test]
fn the_list_of_an_agent_that_was_started_in_the_app_is_shown_like_a_called_ones() {
    let rig = Rig::new();
    let session = rig.prompt("own", "Export dates", NOW);
    rig.list(session, "plan", &[("Read", "in_progress")]);
    assert_eq!(rig.show(), Value::Null);
    rig.db()
        .execute("UPDATE sessions SET origin='driven' WHERE id=?1", [session])
        .unwrap();
    let shown = rig.show();
    assert_eq!(shown["steps"][0]["name"], "Read");
    assert_eq!(shown["steps"][0]["by"]["conversation"], "claude-code/own");
    assert_eq!(rig.ok("plan.show", json!({ "plan": shown["id"] })), shown);
}

#[test]
fn the_list_of_a_codex_session_without_a_name_is_shown() {
    let rig = Rig::new();
    let codex = rig.start("codex", None);
    // Another session of the project, whose ID the name must not be mistaken for.
    rig.prompt("own", "Import dates", NOW);
    rig.list(
        codex,
        "plan",
        &[("Read", "in_progress"), ("Write", "pending")],
    );
    let shown = rig.show();
    assert_eq!(shown["id"], format!("todo-{codex}"));
    assert_eq!(shown["steps"][0]["name"], "Read");
    let who = format!("codex/session-{codex}");
    assert_eq!(shown["steps"][0]["owners"], json!([who]));
    let db = rig.db();
    let step = store::step_of(&db, &rig.workspace, &who).unwrap();
    assert_eq!(step.as_deref(), Some("item-1"));
}
