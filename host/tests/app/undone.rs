//! What an agent is told of an undo in the window (docs/desktop.md sections 8.5 and 12.8), with real
//! undos of the engine: once, at the end of the next answer of a plan tool.
use crate::sets::{Day, TEN, ten};
use lemonade_host::{
    app::callfile::CallFile,
    mcp::{self, Mcp},
    plan::{self, NOT_CALLED},
    session::{DrivenSession, ProcessUpdate},
};
use serde_json::{Value, json};

const NO_PLAN: &str = "The project has no plan yet. Make one with set_plan.";
const REOPEN: &str = "send reopen for a step that is not done any more.";

fn heard(files: &str, when: &str) -> String {
    format!("The person took back your changes in {files}{when}: {REOPEN}")
}

impl Day {
    /// What a tool of the conversation `of` answers, a refusal too.
    fn tool(&self, of: &CallFile, tool: &str, arguments: Value) -> String {
        self.sent(of, (tool, arguments), None)
    }

    /// The same for a call with an ID, which the MCP server sends once more when its host stopped.
    fn sent(&self, of: &CallFile, call: (&str, Value), change: Option<&str>) -> String {
        let conversation = json!({ "agent": of.agent, "id": of.conversation });
        self.linked(
            &of.agent,
            json!({ "conversation": conversation }),
            call,
            change,
        )
    }

    /// The same for a link that names the conversation, or the session that LEMON started.
    fn linked(
        &self,
        agent: &str,
        mut link: Value,
        (tool, arguments): (&str, Value),
        change: Option<&str>,
    ) -> String {
        let client = json!({ "name": agent, "version": "1" });
        for (name, value) in [
            ("ancestry", json!([])),
            ("cwd", json!(self.room.main)),
            ("client", client.clone()),
        ] {
            link[name] = value;
        }
        let mut params =
            json!({ "tool": tool, "arguments": arguments, "client": client, "link": link });
        if let Some(change) = change {
            params["change"] = json!(change);
        }
        let (rig, mcp) = (self.rig(), Mcp::new(&self.rig().root));
        let answer = mcp::call_method(&mcp, &rig.journal, "mcp.call", &params, rig.later(1_000));
        let answer = answer.unwrap_or_else(|error| panic!("{tool}: {error}"));
        let text = answer["text"].as_str().or(answer["error"].as_str());
        let text = text.unwrap_or_else(|| panic!("{tool}: {answer}"));
        // What happened has a place of its own in the answer, which the agent reads last.
        assert!(!text.contains("took back"), "{tool}: {answer}");
        mcp::plans::ended(text, &answer)
    }

    fn get(&self, of: &CallFile) -> String {
        self.tool(of, "get_plan", json!({}))
    }

    /// The conversation gets an instruction and changes the first line of these files.
    fn works(&self, of: &CallFile, paths: &[&str]) -> String {
        let task = format!("prompt:{}", self.room.prompts(of, "The first line"));
        for path in paths {
            self.writes(of, path, Some(&ten(&[(1, &of.conversation)])));
        }
        task
    }
}

fn steps(more: Value) -> Value {
    let mut plan = json!({ "title": "Dates", "features": [{ "name": "Dates",
        "steps": [{ "id": "read", "name": "Read dates", "size": 1 }] }] });
    for (name, value) in more.as_object().unwrap() {
        plan[name] = value.clone();
    }
    plan
}

#[test]
fn an_agent_hears_once_that_a_file_was_taken_back() {
    let mut day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let (one, two) = (day.room.file.clone(), day.calls("codex", "c-2"));
    let task = day.works(&one, &["a.ts", "b.ts"]);
    assert_eq!(day.get(&one), NO_PLAN);

    let target = json!({ "kind": "file", "scope": day.scope(&task), "path": "a.ts", "tree": "" });
    day.undo(target);
    assert_eq!(day.get(&two), NO_PLAN, "it changed nothing");
    let told = heard("a.ts", " just now");
    assert_eq!(day.get(&one), format!("{NO_PLAN} {told}"));
    assert_eq!(day.get(&one), NO_PLAN);

    // The next undo is told alone, also by a host that was started after it.
    day.undo(day.some(&task, &["b.ts"]));
    day.room.rig.restart();
    day.rig().later(3 * 60_000);
    let told = heard("b.ts", " 3 min ago");
    assert_eq!(day.get(&one), format!("{NO_PLAN} {told}"));
    day.room.rig.restart();
    assert_eq!(day.get(&one), NO_PLAN);
}

/// The numbers that are compared are of one row (docs/extension.md section 3.1), whatever else is
/// written between the undos.
#[test]
fn every_undo_of_a_conversation_is_told_once() {
    let names = ["a.ts", "b.ts", "c.ts", "d.ts"];
    let day = Day::new(&names.map(|name| (name, TEN)));
    let one = &day.room.file;
    let task = day.works(one, &names);
    day.plan(&["read", "print"], false);
    for (round, name) in names.iter().enumerate() {
        day.undo(day.some(&task, &[name]));
        let said = if round == 1 {
            let start = json!({ "changes": [{ "op": "start", "step": "read" }] });
            day.tool(one, "report_progress", start)
        } else {
            day.get(one)
        };
        assert_eq!(said.matches("took back").count(), 1, "{name}: {said}");
        assert!(said.ends_with(&heard(name, " just now")), "{name}: {said}");
        assert!(!day.get(one).contains("took back"), "{name}");
        assert!(!day.get(one).contains("took back"), "{name}");
    }
}

/// The person's clock was wrong and was set right between two undos.
#[test]
fn an_undo_is_told_although_the_clock_was_set_back() {
    let mut day = Day::new(&[("a.ts", TEN), ("b.ts", TEN), ("c.ts", TEN)]);
    let one = day.room.file.clone();
    let task = day.works(&one, &["a.ts", "b.ts", "c.ts"]);
    day.undo(day.some(&task, &["a.ts"]));
    let told = heard("a.ts", " just now");
    assert_eq!(day.get(&one), format!("{NO_PLAN} {told}"));
    day.rig().later(-3 * 3_600_000);
    day.undo(day.some(&task, &["b.ts"]));
    let told = heard("b.ts", " just now");
    assert_eq!(day.get(&one), format!("{NO_PLAN} {told}"));
    assert_eq!(day.get(&one), NO_PLAN);

    // Set back again before the agent asks: the undo lies in the future of the clock.
    day.undo(day.some(&task, &["c.ts"]));
    day.rig().later(-3_600_000);
    day.room.rig.restart();
    let told = heard("c.ts", " just now");
    assert_eq!(day.get(&one), format!("{NO_PLAN} {told}"));
    assert_eq!(day.get(&one), NO_PLAN);
}

#[test]
fn every_tool_of_the_plan_ends_with_what_was_taken_back() {
    let day = Day::new(&[("a.ts", TEN)]);
    let one = &day.room.file;
    let told = heard("a.ts", " just now");
    let stored = "Stored the plan \"Dates\": 1 feature, 1 step. The plan is at 0%.";
    let report = |id: &str| json!({ "changes": [{ "op": "done", "step": id }] });
    let refused = "Change 1 (done): the plan has no step \"none\".";
    for (tool, arguments, begins) in [
        ("set_plan", steps(json!({})), stored),
        ("report_progress", report("none"), refused),
        ("report_progress", report("read"), "Stored: done read."),
        ("get_plan", json!({}), "Plan \"Dates\" (done)"),
    ] {
        let task = day.works(one, &["a.ts"]);
        day.undo(day.some(&task, &["a.ts"]));
        let said = day.tool(one, tool, arguments);
        assert!(said.starts_with(begins), "{tool}: {said}");
        assert!(said.ends_with(&told), "{tool}: {said}");
        assert_eq!(said.matches(&told).count(), 1, "{tool}: {said}");
        // A page of several lines has it in a line of its own.
        let before = said.trim_end_matches(&told);
        let apart = if before.contains('\n') { '\n' } else { ' ' };
        assert!(before.ends_with(apart), "{tool}: {said}");
    }
    assert!(!day.get(one).contains("took back"));
}

#[test]
fn a_set_is_told_with_three_names_and_the_number_of_the_others() {
    let names = ["a.ts", "b.ts", "c.ts", "d.ts", "src/e.ts"];
    let day = Day::new(&names.map(|name| (name, TEN)));
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let (task, other) = (day.works(one, &names[..4]), day.works(&two, &names[4..]));
    day.undo(day.some(&task, &names[..4]));
    day.undo(day.some(&other, &names[4..]));
    day.rig().later(2 * 3_600_000);
    let told = heard("a.ts, b.ts, c.ts and 1 more file", " 2 h ago");
    assert_eq!(day.get(one), format!("{NO_PLAN} {told}"));
    let told = heard("src/e.ts", " 2 h ago");
    assert_eq!(day.get(&two), format!("{NO_PLAN} {told}"));

    // Several undos are one sentence, the newest first.
    let task = day.works(one, &names);
    day.undo(day.some(&task, &["a.ts", "b.ts", "c.ts", "d.ts"]));
    day.rig().later(3 * 24 * 3_600_000);
    day.undo(day.some(&task, &["src/e.ts"]));
    day.rig().later(5 * 60_000);
    let told = heard(
        "src/e.ts, a.ts, b.ts and 2 more files",
        ", the last of them 5 min ago",
    );
    assert_eq!(day.get(one), format!("{NO_PLAN} {told}"));
}

#[test]
fn an_undo_that_took_nothing_back_is_not_told() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let one = &day.room.file;
    let task = day.works(one, &["a.ts", "b.ts"]);
    // Taken back and given back before the agent asked: its work is there.
    let undone = day.undo(day.some(&task, &["a.ts"]));
    day.undo(json!({ "kind": "episode", "episode": undone["episode"] }));
    assert_eq!(day.get(one), NO_PLAN);
    // What the person wrote themselves and took back is nobody's work.
    day.undo(day.some(&task, &["b.ts"]));
    let told = heard("b.ts", " just now");
    assert_eq!(day.get(one), format!("{NO_PLAN} {told}"));
}

#[test]
fn lines_that_were_taken_back_are_told_too() {
    let day = Day::new(&[("a.ts", TEN)]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let task = format!("prompt:{}", day.room.prompts(one, "Two lines"));
    day.writes(one, "a.ts", Some(&ten(&[(1, "x"), (10, "x")])));
    day.room.prompts(&two, "The same line");
    day.writes(&two, "a.ts", Some(&ten(&[(1, "y"), (10, "x")])));
    // Only the lines nobody else changed go: the first one is the other conversation's now.
    let hunks = json!({ "kind": "hunks", "scope": day.scope(&task), "path": "a.ts", "tree": "" });
    let partly = day.undo(hunks);
    assert_eq!(day.get(&two), NO_PLAN);
    let told = heard("a.ts", " just now");
    assert_eq!(day.get(one), format!("{NO_PLAN} {told}"));
    assert_eq!(day.get(one), NO_PLAN);
    day.undo(json!({ "kind": "episode", "episode": partly["episode"] }));
    assert_eq!(day.get(one), NO_PLAN);
}

#[test]
fn a_conversation_that_is_not_called_hears_nothing() {
    let day = Day::new(&[("a.ts", TEN)]);
    let one = &day.room.file;
    let task = day.works(one, &["a.ts"]);
    day.undo(day.some(&task, &["a.ts"]));
    let stranger = day.rig().file("claude-code", "stranger", &day.room.main);
    assert_eq!(day.get(&stranger), NOT_CALLED);
    let told = heard("a.ts", " just now");
    assert_eq!(day.get(one), format!("{NO_PLAN} {told}"));
}

#[test]
fn a_call_that_is_sent_again_says_the_same() {
    let mut day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let one = day.room.file.clone();
    let task = day.works(&one, &["a.ts", "b.ts"]);
    let get = |day: &Day, change: &str| day.sent(&one, ("get_plan", json!({})), Some(change));
    assert_eq!(get(&day, "before"), NO_PLAN);
    day.undo(day.some(&task, &["a.ts"]));
    let first = format!("{NO_PLAN} {}", heard("a.ts", " just now"));
    assert_eq!(get(&day, "first"), first);
    assert_eq!(get(&day, "second"), NO_PLAN);
    // The answer was lost: hours later, after another undo and at the next host, it is the same.
    day.undo(day.some(&task, &["b.ts"]));
    day.rig().later(2 * 3_600_000);
    day.room.rig.restart();
    assert_eq!(get(&day, "first"), first);
    let third = format!("{NO_PLAN} {}", heard("b.ts", " 2 h ago"));
    assert_eq!(get(&day, "third"), third);
    assert_eq!(get(&day, "first"), first);
}

#[test]
fn a_report_that_is_sent_twice_counts_once_also_at_the_next_host() {
    let mut day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let one = day.room.file.clone();
    let task = day.works(&one, &["a.ts", "b.ts"]);
    day.plan(&["read", "print"], false);
    let report = |day: &Day, change: &str, changes: Value| {
        let call = ("report_progress", json!({ "changes": changes }));
        day.sent(&one, call, Some(change))
    };
    // The plan as it is stored, and how many changes it kept.
    let shown = |day: &Day| {
        let ask = |method: &str, params: Value| {
            let (journal, now) = (&day.rig().journal, day.rig().now.get());
            plan::call_method(journal, method, &params, now).unwrap()
        };
        let plan = ask("plan.show", json!({ "workspace": day.room.project }));
        let changes = ask("plan.changes", json!({ "plan": plan["id"] }));
        let count = changes["changes"].as_array().unwrap().len();
        (plan, count)
    };
    // Under another ID the second one would be refused: the plan has the step then.
    let grows = json!([{ "op": "done", "step": "read" },
        { "op": "add", "step": "test", "name": "Test dates", "size": 1, "feature": "Dates",
          "reason": "The person asked for tests" }]);
    let first = report(&day, "one", grows.clone());
    assert!(first.starts_with("Stored: done read, add test."), "{first}");
    let stored = shown(&day);
    assert_eq!(report(&day, "one", grows.clone()), first);
    // What was taken back after the report is told by the next call, and by none that comes again.
    day.undo(day.some(&task, &["a.ts"]));
    day.room.rig.restart();
    assert_eq!(report(&day, "one", grows.clone()), first);
    assert_eq!(shown(&day), stored);
    let again = report(&day, "two", grows);
    assert!(
        again.starts_with("Change 2 (add): \"test\" is the ID of"),
        "{again}"
    );
    assert!(again.ends_with(&heard("a.ts", " just now")), "{again}");
    assert_eq!(shown(&day), stored);
    // A report that was told of an undo says it again, and counts once too.
    day.undo(day.some(&task, &["b.ts"]));
    let start = json!([{ "op": "start", "step": "print" }]);
    let told = report(&day, "three", start.clone());
    assert!(told.starts_with("Stored: start print."), "{told}");
    assert!(told.ends_with(&heard("b.ts", " just now")), "{told}");
    let stored = shown(&day);
    day.room.rig.restart();
    assert_eq!(report(&day, "three", start), told);
    assert_eq!(shown(&day), stored);
    assert!(!day.get(&one).contains("took back"));
}

#[test]
fn a_codex_thread_does_not_hear_again_what_it_heard_without_a_name() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let rig = day.rig();
    let started = DrivenSession {
        cwd: &day.room.main,
        actor: "codex",
        agent_session: None,
        title: String::new(),
        model: None,
        process: json!({ "state": "running", "cwd": day.room.main }),
        run: None,
        at: rig.now.get(),
    };
    let session = rig.journal.with(|j| j.driven_create(&started)).unwrap();
    let unnamed = rig.file("codex", &format!("session-{session}"), &day.room.main);
    let task = day.works(&unnamed, &["a.ts", "b.ts"]);
    let get = || {
        day.linked(
            "codex",
            json!({ "session": session }),
            ("get_plan", json!({})),
            None,
        )
    };
    day.undo(day.some(&task, &["a.ts"]));
    let told = heard("a.ts", " just now");
    assert_eq!(get(), format!("{NO_PLAN} {told}"));

    let update = ProcessUpdate {
        at: rig.now.get(),
        process: json!({ "state": "running" }),
        state: "running",
        phase: None,
        agent_session: Some("thread-1".to_owned()),
        model: None,
        episode_end: None,
    };
    let named = rig.journal.with(|j| j.driven_process(session, &update));
    named.unwrap();
    assert_eq!(get(), NO_PLAN);
    day.undo(day.some(&task, &["b.ts"]));
    let told = heard("b.ts", " just now");
    assert_eq!(get(), format!("{NO_PLAN} {told}"));
}
