//! `app.events` (docs/desktop.md sections 9, 12.5 and 14.6): one event for each thing that happened, the
//! step and the prompt it belongs to, and pages that miss nothing while the project goes on.
use crate::support::{Rig, text};
use lemonade_host::{
    api::ErrorKind,
    app::callfile::CallFile,
    journal::{DecideParams, SpoolFile},
    plan,
    session::Fact,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::PathBuf};

/// A project with one called conversation.
pub struct Room {
    pub rig: Rig,
    pub file: CallFile,
    pub main: PathBuf,
    pub project: String,
}

impl Room {
    pub fn new() -> Room {
        let rig = Rig::new();
        let main = rig.repo("shop");
        let file = rig.file("claude-code", "c-1", &main);
        let project = rig.call(&file)["project"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        Room {
            rig,
            file,
            main,
            project,
        }
    }

    /// The session of the conversation `of`.
    pub fn session(&self, of: &CallFile) -> i64 {
        // Codex names a thread after the session began: until then its number is its name.
        if let Some(session) = of.conversation.strip_prefix("session-") {
            return session.parse().unwrap();
        }
        self.rig.number(&format!(
            "SELECT id FROM sessions WHERE agent_session='{}'",
            of.conversation
        ))
    }

    /// Something the conversation did, a second later, as its transcript tells it.
    pub fn did(&self, of: &CallFile, facts: &[Fact]) -> i64 {
        let (session, at) = (self.session(of), self.rig.later(1_000));
        self.rig
            .journal
            .with(|j| j.transcript_facts(session, at, facts))
            .unwrap();
        at
    }

    pub fn prompts(&self, of: &CallFile, text: &str) -> i64 {
        let fact = Fact::Prompt {
            id: None,
            text: text.to_owned(),
        };
        self.did(of, &[fact]);
        self.rig
            .number("SELECT max(id) FROM events WHERE kind='prompt'")
    }

    /// Writes a file with `Write`; no text takes it away.
    pub fn writes(&self, of: &CallFile, path: &str, content: Option<&str>) -> i64 {
        let full = PathBuf::from(&of.cwd).join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        match content {
            Some(content) => fs::write(&full, content).unwrap(),
            None => fs::remove_file(&full).unwrap(),
        }
        let call = format!("edit-{}", self.rig.change());
        let file = SpoolFile {
            path: text(&full),
            text: content.map(str::to_owned),
            hash: content.map(|text| lemonade_host::domain::digest(text.as_bytes())),
            size: content.map(|text| text.len() as u64),
        };
        self.did(
            of,
            &[Fact::Edit {
                call,
                name: if of.agent == "codex" {
                    "apply_patch"
                } else {
                    "Write"
                }
                .to_owned(),
                path: text(&full),
                file: Some(file),
                subagent: None,
            }],
        )
    }

    pub fn runs(&self, of: &CallFile, call: &str, command: &str) -> i64 {
        self.did(
            of,
            &[Fact::Command {
                call: call.to_owned(),
                command: command.to_owned(),
                shell: None,
                subagent: None,
            }],
        )
    }

    pub fn ran(&self, of: &CallFile, call: &str, exit: i64, output: &str) -> i64 {
        self.did(
            of,
            &[Fact::CommandEnd {
                call: call.to_owned(),
                exit: Some(exit),
                failed: exit != 0,
                output: output.to_owned(),
                duration: None,
                declined: false,
            }],
        )
    }

    pub fn plans(&self, of: &CallFile, field: &str, value: Value) {
        let method = if field == "plan" {
            "plan.set"
        } else {
            "plan.report"
        };
        let params = json!({ "agent": of.agent, "conversation": of.conversation, field: value,
                             "change": self.rig.change() });
        let at = self.rig.later(1_000);
        plan::call_method(&self.rig.journal, method, &params, at)
            .unwrap_or_else(|error| panic!("{method}: {error}"));
    }

    /// Any commit of the host, after the test wrote rows itself.
    pub fn commits(&self) {
        let params = json!({ "codexWaitMs": 60_000, "change": self.rig.change() });
        self.rig.ok("app.settings", params);
    }

    pub fn asked(&self, more: Value) -> Value {
        let mut params = json!({ "project": self.project });
        for (name, value) in more.as_object().unwrap() {
            params[name] = value.clone();
        }
        self.rig.ok("app.events", params)
    }

    pub fn events(&self) -> Vec<Value> {
        self.asked(json!({}))["events"].as_array().unwrap().clone()
    }

    /// The events of one kind.
    pub fn of(&self, kind: &str) -> Vec<Value> {
        let mut events = self.events();
        events.retain(|event| event["kind"] == kind);
        events
    }

    pub fn last(&self, kind: &str) -> Value {
        self.of(kind)
            .pop()
            .unwrap_or_else(|| panic!("no event of the kind {kind}"))
    }
}

/// An event in one line: its kind, how it went, its text and its files.
pub fn brief(event: &Value) -> String {
    let ok = match event["ok"].as_bool() {
        Some(true) => " ok",
        Some(false) => " no",
        None => "",
    };
    let mut line = format!(
        "{}{ok}: {}",
        event["kind"].as_str().unwrap(),
        event["text"]["text"].as_str().unwrap()
    );
    for (name, sign) in [("files", ""), ("created", "+"), ("deleted", "-")] {
        for file in event[name].as_array().unwrap() {
            line += &format!(" [{sign}{}]", file.as_str().unwrap());
        }
    }
    line
}

pub fn briefs(events: &[Value]) -> Vec<String> {
    events.iter().map(brief).collect()
}

/// A plan of these steps.
fn steps(names: &[&str]) -> Value {
    let list: Vec<Value> = names
        .iter()
        .map(|name| json!({ "id": name, "name": format!("Step {name}"), "size": 3, "after": [] }))
        .collect();
    json!({ "title": "Export dates", "features": [{ "name": "Dates", "steps": list }] })
}

#[test]
fn each_thing_that_happened_is_one_event() {
    let room = Room::new();
    let file = &room.file;
    let prompt = room.prompts(file, "\n  Export   the dates\nas a CSV file");
    room.did(
        file,
        &[Fact::Read {
            call: "r-1".to_owned(),
            name: "Read".to_owned(),
            path: Some(text(&room.main.join("src/a.ts"))),
            pattern: None,
            subagent: None,
        }],
    );
    room.did(
        file,
        &[Fact::Read {
            call: "r-2".to_owned(),
            name: "Grep".to_owned(),
            path: Some(text(&room.main.join("src"))),
            pattern: Some("toCsv".to_owned()),
            subagent: None,
        }],
    );
    room.writes(file, "src/b.ts", Some("one\ntwo\n"));
    room.writes(file, "src/b.ts", Some("one\n2\n3\n"));
    room.runs(file, "t-1", "npm test");
    let ended = room.ran(file, "t-1", 1, "# tests 5\n# pass 4\n# fail 1\n");
    room.runs(file, "t-2", "git status");
    room.ran(file, "t-2", 0, "");
    room.did(
        file,
        &[Fact::Message {
            id: Some("m-1".to_owned()),
            text: "Four of five pass.\nI look at the last one.".to_owned(),
            phase: None,
            subagent: None,
        }],
    );
    let events = room.events();
    assert_eq!(
        briefs(&events),
        [
            "session: Conversation started",
            "prompt: Export the dates",
            "read ok: src/a.ts [src/a.ts]",
            "read ok: Searched for toCsv in src",
            "edit ok: src/b.ts [src/b.ts] [+src/b.ts]",
            "edit ok: src/b.ts [src/b.ts]",
            "check no: npm test",
            "run ok: git status",
            "message: Four of five pass.",
        ]
    );
    for event in &events {
        assert_eq!(event["call"], "claude-code/c-1");
        assert_eq!(event["actor"], "claude-code");
        assert_eq!(event["step"], Value::Null);
        assert_eq!(event["subagent"], Value::Null);
        assert!(event["id"].as_i64().unwrap() > 0);
    }
    assert_eq!(events[0]["prompt"], Value::Null, "nobody had asked yet");
    assert!(events[1..].iter().all(|event| event["prompt"] == prompt));
    assert_eq!(events[1]["id"], prompt);
    assert_eq!(events[4]["lines"], json!({ "added": 2, "removed": 0 }));
    assert_eq!(events[5]["lines"], json!({ "added": 2, "removed": 1 }));
    assert_eq!(events[6]["lines"], Value::Null);
    assert_eq!(events[6]["tests"], json!({ "passed": 4, "total": 5 }));
    assert_eq!(events[7]["tests"], Value::Null);
    assert_eq!(events[6]["until"], ended);
    assert_eq!(events[6]["at"], ended - 1_000);
    assert_eq!(events[5]["until"], events[5]["at"], "it took no time");
}

#[test]
fn a_command_goes_on_until_its_end_its_turn_or_its_conversation() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Build it");
    room.runs(file, "t-1", "npm test");
    let runs = room.last("check");
    assert_eq!((&runs["until"], &runs["ok"]), (&Value::Null, &Value::Null));
    let told = room.ran(file, "t-1", 0, "");
    let ended = room.last("check");
    assert_eq!(
        (&ended["until"], &ended["ok"]),
        (&json!(told), &json!(true))
    );
    assert_eq!(ended["id"], runs["id"]);

    // The agent never tells the end of the next one: the turn ends it.
    room.runs(file, "t-2", "sleep 100");
    room.rig.later(1_000);
    room.rig.hook(file, "Stop", json!({}));
    let turn = room.rig.now.get();
    let left = room.last("run");
    assert_eq!((&left["until"], &left["ok"]), (&json!(turn), &Value::Null));

    room.prompts(file, "Once more");
    room.runs(file, "t-3", "sleep 200");
    assert_eq!(room.last("run")["until"], Value::Null);
    room.rig.later(1_000);
    room.rig
        .event(file, "end", json!({ "reason": "logout" }))
        .unwrap();
    assert_eq!(room.last("run")["until"], room.rig.now.get());
    assert_eq!(brief(&room.last("session")), "session: Conversation ended");
}

/// An agent writes the tests and runs them in one command: the tests ran, and it is no other check than
/// the one that failed before.
#[test]
fn a_script_that_ends_with_the_tests_is_told_as_the_tests() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Show who owes whom");
    room.runs(file, "t-1", "npm test");
    room.ran(file, "t-1", 1, "ℹ tests 2\nℹ pass 1\nℹ fail 1\n");
    // Longer than what the journal keeps of a check.
    let body = "test('x', () => {});\n".repeat(60);
    let script = format!("cat >> test/cost.test.js <<'EOF'\n{body}EOF\nnpm test");
    room.runs(file, "t-2", &script);
    assert_eq!(brief(&room.last("check")), "check: npm test");
    room.ran(file, "t-2", 0, "ℹ tests 2\nℹ pass 2\nℹ fail 0\n");
    let last = room.last("check");
    assert_eq!(brief(&last), "check ok: npm test");
    assert_eq!(last["tests"], json!({ "passed": 2, "total": 2 }));
    let failed = "SELECT count(*) FROM episodes, json_each(checks) WHERE value ->> '$.failed'";
    let kept =
        "SELECT count(*) FROM episodes, json_each(checks) WHERE value ->> '$.command'='npm test'";
    assert_eq!((room.rig.number(kept), room.rig.number(failed)), (1, 0));
}

/// Tests that failed in a statement before another check are told with it: the numbers are theirs. So is an
/// earlier check whose exit code the command prints. What passed before it is not.
#[test]
fn a_check_is_told_with_what_failed_before_it() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Show who owes whom");
    let passes = "ℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\n";
    let fails = "ℹ tests 2\nℹ pass 1\nℹ fail 1\nℹ cancelled 0\n";
    let both = "npm test; npm run lint";
    // All nine lines that node ends with.
    let ended = "✔ says who owes whom (1ms)\nℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\n\
                 ℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 81.4\n";
    for (call, command, exit, output, said, tests) in [
        (
            "t-1",
            both,
            0,
            fails,
            format!("check no: {both}"),
            Some((1, 2)),
        ),
        // The tests passed, and the end is the one of the other check.
        (
            "t-2",
            both,
            0,
            passes,
            "check ok: npm run lint".to_owned(),
            None,
        ),
        (
            "t-3",
            both,
            1,
            passes,
            "check no: npm run lint".to_owned(),
            None,
        ),
        // Without their summary only the end of the last one is known.
        (
            "t-4",
            both,
            0,
            "",
            "check ok: npm run lint".to_owned(),
            None,
        ),
        (
            "t-5",
            "npm test 2>&1 | tail -4\nnpx tsc --noEmit | head -5",
            0,
            fails,
            "check no: npm test 2>&1 | tail -4".to_owned(),
            Some((1, 2)),
        ),
        // The last numbers are not those of the tests that failed.
        (
            "t-6",
            "npm test -- a; npm test -- b | tail -4",
            0,
            &format!("{fails}{passes}"),
            "check no: npm test -- a; npm test -- b".to_owned(),
            None,
        ),
        // One of two suites says that it passed: only the end of the command tells of the other.
        (
            "t-7",
            "cargo test -p a; cargo test -p b",
            0,
            "error: could not compile `a` (lib) due to 1 previous error\n\
             test result: ok. 5 passed; 0 failed; 0 ignored\n",
            "check ok: cargo test -p b".to_owned(),
            None,
        ),
        (
            "t-8",
            "npm test -- a; npm test -- b 2>&1 | tail -1",
            0,
            &format!("{passes}ℹ duration_ms 81.4\nℹ duration_ms 95.2\n"),
            "check: npm test -- b".to_owned(),
            None,
        ),
        (
            "t-9",
            "npm test -- a; npm test -- b 2>&1 | tail -9",
            0,
            &ended.repeat(2),
            "check ok: npm test -- b".to_owned(),
            Some((2, 2)),
        ),
        // Both suites say how they ended: the numbers are their sum.
        (
            "t-10",
            "npm test && npx playwright test",
            1,
            &format!("{passes}\n  1 failed\n    a.spec.ts:3:1 › two\n  4 passed (1.1s)\n"),
            "check no: npm test && npx playwright test".to_owned(),
            Some((6, 7)),
        ),
        (
            "t-11",
            "pytest -q a; pytest -q b | tail -3",
            0,
            "1 failed, 3 passed in 0.12s\n7 passed in 0.10s\n",
            "check no: pytest -q a; pytest -q b".to_owned(),
            None,
        ),
        // A file has what an earlier run printed, and one that this command wrote has what it printed.
        (
            "t-12",
            "pytest -q > now.log; tail -1 before.log",
            0,
            "7 passed in 0.10s\n",
            "check: pytest -q > now.log".to_owned(),
            None,
        ),
        (
            "t-13",
            "pytest -q > now.log; tail -5 now.log",
            0,
            "7 passed in 0.10s\n",
            "check ok: pytest -q > now.log".to_owned(),
            Some((7, 7)),
        ),
        // The line above the last one can say that the coverage was too low.
        (
            "t-15",
            "pytest -q > now.log; tail -1 now.log",
            0,
            "7 passed in 0.10s\n",
            "check: pytest -q > now.log".to_owned(),
            Some((7, 7)),
        ),
        // A runner has no step behind its tests, as a script can have one: the last line is the next part's.
        (
            "t-19",
            "node --test; echo done",
            0,
            &format!("{passes}done\n"),
            "check ok: node --test".to_owned(),
            Some((2, 2)),
        ),
        // The command says itself how each of its checks ended.
        (
            "t-16",
            "npm test --silent; echo \"exit $?\"; npx tsc --noEmit",
            0,
            "exit 1\n",
            "check no: npm test --silent; echo \"exit $?\"; npx tsc --noEmit".to_owned(),
            None,
        ),
        // git ended the statement, and the tests did not run.
        (
            "t-20",
            "git pull && npm test; echo \"exit $?\"; npx tsc --noEmit",
            0,
            "fatal: Not possible to fast-forward, aborting.\nexit 128\n",
            "check: npm test; echo \"exit $?\"; npx tsc --noEmit".to_owned(),
            None,
        ),
        (
            "t-17",
            "npm test > a.log 2>&1; echo \"test $?\"; npm run lint > b.log 2>&1; echo \"lint $?\"",
            0,
            "test 0\nlint 1\n",
            "check no: npm run lint > b.log".to_owned(),
            None,
        ),
        (
            "t-18",
            "npm test > a.log 2>&1; echo \"test $?\"; npm run lint > b.log 2>&1; echo \"lint $?\"",
            0,
            "test 0\nlint 0\n",
            "check ok: npm run lint > b.log".to_owned(),
            None,
        ),
        (
            "t-14",
            "npm run lint 2>&1 | tail -3",
            0,
            "\n> x@1.0.0 lint\n> eslint .\n\nsh: 1: eslint: not found\n",
            "check: npm run lint".to_owned(),
            None,
        ),
    ] {
        room.runs(file, call, command);
        room.ran(file, call, exit, output);
        let last = room.last("check");
        assert_eq!(brief(&last), said, "{command}: {exit}");
        let tests = tests.map(|(passed, total)| json!({ "passed": passed, "total": total }));
        assert_eq!(last["tests"], tests.unwrap_or(Value::Null), "{command}");
    }
}

/// An agent runs the tests and more in one command, whose end can be the one of the other part.
#[test]
fn a_check_in_a_longer_command_ends_as_its_own_output_says() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Show who owes whom");
    let commit =
        "npm test && git add -A && git commit -m 'Show who owes whom' && git status --short";
    let passes = "ℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\n";
    let fails = "ℹ tests 2\nℹ pass 1\nℹ fail 1\nℹ cancelled 0\n";
    // The sandbox of Codex keeps git from its folder.
    let refused = "fatal: Unable to create '/w/.git/index.lock': Read-only file system\n";
    for (call, command, exit, output, said, tests) in [
        (
            "t-1",
            commit,
            128,
            format!("{passes}{refused}"),
            "check ok: npm test",
            (1, 1),
        ),
        (
            "t-2",
            commit,
            1,
            format!("{fails}npm error Test failed.\n"),
            "check no: npm test",
            (1, 2),
        ),
        (
            "t-3",
            "npm test 2>&1 | tail -8",
            0,
            fails.to_owned(),
            "check no: npm test",
            (1, 2),
        ),
        // Another step of the script can have said this line, and have failed.
        (
            "t-4",
            "npm test; echo done",
            0,
            format!("{passes}done\n"),
            "check: npm test",
            (1, 1),
        ),
        // The command says it itself.
        (
            "t-6",
            "npm test 2>&1; echo \"exit $?\"",
            0,
            format!("{passes}exit 0\n"),
            "check ok: npm test",
            (1, 1),
        ),
    ] {
        room.runs(file, call, command);
        room.ran(file, call, exit, &output);
        let last = room.last("check");
        assert_eq!(brief(&last), said, "{command}: {exit}");
        assert_eq!(
            last["tests"],
            json!({ "passed": tests.0, "total": tests.1 })
        );
    }
    // Neither its end nor its output says it.
    room.runs(file, "t-5", "npm run lint; echo done");
    room.ran(file, "t-5", 0, "done\n");
    assert_eq!(brief(&room.last("check")), "check: npm run lint");
    // The verification has the newest result of each check under its own name, and no untold one.
    let kept = "SELECT group_concat(value ->> '$.command' || ' ' || (value ->> '$.failed') || ' '
                  || ifnull(value ->> '$.exitCode', 'no code'), '; ') FROM episodes, json_each(checks)";
    let kept: String = room.rig.sql(|db| db.query_row(kept, [], |row| row.get(0)));
    assert_eq!(kept, "npm test 0 0");
}

#[test]
fn a_request_lasts_from_its_asking_to_its_answer() {
    let room = Room::new();
    let file = &room.file;
    let prompt = room.prompts(file, "Install it");
    let answer = |id: &str, state: &str, by: Option<&str>| {
        let at = room.rig.later(1_000);
        room.rig.sql(|db| {
            db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
            db.execute(
                "UPDATE approvals SET state=?2, decided=?3, decided_by=?4,
                   seq=(SELECT value FROM meta WHERE key='seq') WHERE id=?1",
                rusqlite::params![id, state, at, by],
            )
        });
        room.commits();
        at
    };
    let ask = |id: &str| {
        room.rig.later(1_000);
        room.rig
            .sql(|db| db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'"));
        room.rig.approval(id, file);
        room.rig.sql(|db| {
            db.execute(
                "UPDATE approvals SET seq=(SELECT value FROM meta WHERE key='seq'),
                   episode=(SELECT max(id) FROM episodes) WHERE id=?1",
                [id],
            )
        });
        room.commits();
        room.rig.now.get()
    };
    let asked = ask("a-1");
    let waits = room.last("wait");
    assert_eq!(
        (&waits["at"], &waits["until"]),
        (&json!(asked), &Value::Null)
    );
    assert_eq!(waits["text"]["code"], "approval.title.command");
    assert_eq!(waits["prompt"], prompt);
    let decided = answer("a-1", "approved", Some("person"));
    let done = room.last("wait");
    assert_eq!(
        (&done["until"], &done["ok"]),
        (&json!(decided), &json!(true))
    );
    assert_eq!(done["id"], waits["id"]);
    ask("a-2");
    answer("a-2", "denied", Some("person"));
    assert_eq!(room.last("wait")["ok"], false);
    ask("a-3");
    answer("a-3", "cancelled", None);
    let nobody = room.last("wait");
    assert_eq!(nobody["ok"], Value::Null);
    assert_eq!(nobody["until"], room.rig.now.get());
    assert_eq!(room.of("wait").len(), 3);
    // A rule answered at once: nobody was asked.
    ask("a-4");
    room.rig.sql(|db| {
        db.execute_batch(
            "UPDATE meta SET value=value+1 WHERE key='seq';
             UPDATE approvals SET state='approved', decided=requested, decided_by='rule',
               seq=(SELECT value FROM meta WHERE key='seq') WHERE id='a-4'",
        )
    });
    room.commits();
    assert_eq!(room.of("wait").len(), 3);
}

/// The word of its kind stands in front of it, so a command that waits looks as it does when it runs.
#[test]
fn a_wait_for_a_command_shows_the_command_alone() {
    let room = Room::new();
    room.prompts(&room.file, "Install it");
    let asks = |id: &str, title: Value, detail: Value| {
        room.rig.later(1_000);
        room.rig.approval(id, &room.file);
        room.rig.sql(|db| {
            db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
            db.execute(
                "UPDATE approvals SET title=?2, detail=?3,
                   seq=(SELECT value FROM meta WHERE key='seq') WHERE id=?1",
                rusqlite::params![id, title.to_string(), detail.to_string()],
            )
        });
        room.commits();
        room.last("wait")["text"].clone()
    };
    let runs = json!({ "code": "approval.title.run", "args": { "command": "npm ci…" },
                       "text": "Run npm ci…" });
    let whole = "npm ci --ignore-scripts";
    assert_eq!(
        asks("a-1", runs, json!({ "command": whole })),
        json!({ "code": "event.line", "args": { "text": whole }, "text": whole })
    );
    let edits = json!({ "code": "approval.title.edit",
                        "args": { "path": "src/a.ts", "added": 8, "removed": 0 },
                        "text": "Edit src/a.ts (+8 −0)" });
    assert_eq!(asks("a-2", edits.clone(), json!({})), edits);
}

/// A call that did not run stands in the record as the agent wrote it, with the whole path.
#[test]
fn a_file_the_person_refused_is_named_as_the_project_names_it() {
    let room = Room::new();
    room.prompts(&room.file, "Write it");
    let inside = text(&room.main.join("src/cents.ts"));
    let patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-1\n+2\n*** Add File: src/b.ts\n+3\n*** End Patch";
    for (call, name, input, shown) in [
        ("w-1", "Write", json!({"file_path": inside}), "src/cents.ts"),
        (
            "w-2",
            "NotebookEdit",
            json!({"notebook_path": "/other/a.ipynb"}),
            "/other/a.ipynb",
        ),
        (
            "w-3",
            "apply_patch",
            json!({ "command": patch }),
            "src/a.ts and 1 more",
        ),
        (
            "w-4",
            "apply_patch",
            json!({ "paths": [inside] }),
            "src/cents.ts",
        ),
    ] {
        let tool = Fact::Tool {
            call: call.to_owned(),
            name: name.to_owned(),
            input,
            subagent: None,
        };
        let end = Fact::ToolEnd {
            call: call.to_owned(),
            failed: true,
            declined: true,
        };
        room.did(&room.file, &[tool, end]);
        assert_eq!(brief(&room.last("edit")), format!("edit no: {shown}"));
    }
}

/// A call that failed and one that nobody let through brought nothing, and each says which it was: a
/// look at a file as much as an edit or a command.
#[test]
fn what_failed_and_what_was_not_let_through_say_so() {
    let room = Room::new();
    room.prompts(&room.file, "Look and write");
    let inside = text(&room.main.join("src/cents.ts"));
    let started = |call: &str| {
        let call = || call.to_owned();
        let read = |name: &str, pattern: Option<&str>| Fact::Read {
            call: call(),
            name: name.to_owned(),
            path: Some(inside.clone()),
            pattern: pattern.map(str::to_owned),
            subagent: None,
        };
        let write = Fact::Tool {
            call: call(),
            name: "Write".to_owned(),
            input: json!({ "file_path": inside }),
            subagent: None,
        };
        let command = Fact::Command {
            call: call(),
            command: "npm run cents".to_owned(),
            shell: None,
            subagent: None,
        };
        [
            read("Read", None),
            read("Grep", Some("round")),
            write,
            command,
        ]
    };
    let (yes, no) = (json!(true), json!(false));
    for (way, failed, declined, ok, denied) in [
        ("done", false, false, &yes, &Value::Null),
        ("failed", true, false, &no, &Value::Null),
        ("denied", true, true, &no, &yes),
    ] {
        for (n, kind) in ["read", "read", "edit", "run"].into_iter().enumerate() {
            let id = format!("{way}-{n}");
            let start = started(&id)[n].clone();
            let end = match start {
                Fact::Command { .. } => Fact::CommandEnd {
                    call: id,
                    exit: (!declined).then_some(i64::from(failed)),
                    failed,
                    output: String::new(),
                    duration: None,
                    declined,
                },
                _ => Fact::ToolEnd {
                    call: id,
                    failed,
                    declined,
                },
            };
            room.did(&room.file, &[start, end]);
            let event = room.last(kind);
            let said = (&event["ok"], &event["denied"]);
            assert_eq!(said, (ok, denied), "{kind} {n} {way}: {event}");
        }
    }
    // Of the calls that ran, four failed.
    assert_eq!(room.rig.number("SELECT max(failures) FROM sessions"), 4);
    assert_eq!(room.rig.number("SELECT max(failures) FROM episodes"), 4);
}

/// Its settings can lie elsewhere than in `~/.claude` (`CLAUDE_CONFIG_DIR`).
#[test]
fn the_plan_an_agent_writes_for_itself_is_known_by_the_folder_of_its_settings() {
    let room = Room::new();
    let mut own = room.rig.file("claude-code", "c-2", &room.main);
    // On Windows an absolute path has a drive.
    let drive = if cfg!(windows) { "C:" } else { "" };
    own.config = Some(format!("{drive}/profiles/one"));
    room.rig.call(&own);
    for (of, path, shown) in [
        (&own, "/profiles/one/plans/a.md", "plan ok: Wrote its plan"),
        (
            &own,
            "/profiles/one/a.md",
            "edit ok: {drive}/profiles/one/a.md",
        ),
        (
            &room.file,
            "/profiles/one/plans/a.md",
            "edit ok: {drive}/profiles/one/plans/a.md",
        ),
        (
            &room.file,
            "/home/p/.claude/plans/a.md",
            "plan ok: Wrote its plan",
        ),
    ] {
        let (path, shown) = (format!("{drive}{path}"), shown.replace("{drive}", drive));
        let call = room.rig.change();
        let tool = Fact::Tool {
            call: call.clone(),
            name: "Write".to_owned(),
            input: json!({ "file_path": path }),
            subagent: None,
        };
        let end = Fact::ToolEnd {
            call,
            failed: false,
            declined: false,
        };
        room.did(of, &[tool, end]);
        let events = room.events();
        assert_eq!(brief(events.last().unwrap()), shown, "{path}");
    }
}

#[test]
fn an_event_has_the_step_of_its_moment() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Export the dates");
    room.writes(file, "a.ts", Some("1\n"));
    room.plans(file, "plan", steps(&["read", "write", "test"]));
    room.writes(file, "b.ts", Some("1\n"));
    room.plans(file, "changes", json!([{ "op": "start", "step": "read" }]));
    room.writes(file, "c.ts", Some("1\n"));
    room.plans(
        file,
        "changes",
        json!([{ "op": "done", "step": "read" }, { "op": "start", "step": "write" }]),
    );
    room.writes(file, "d.ts", Some("1\n"));
    room.plans(file, "changes", json!([{ "op": "done", "step": "write" }]));
    room.writes(file, "e.ts", Some("1\n"));
    let step_of = |events: &[Value]| -> Vec<(String, Value)> {
        events
            .iter()
            .filter(|event| event["kind"] == "edit")
            .map(|event| {
                let path = event["files"][0].as_str().unwrap().to_owned();
                (path, event["step"].clone())
            })
            .collect()
    };
    let expected: Vec<(String, Value)> = [
        ("a.ts", Value::Null),
        ("b.ts", Value::Null),
        ("c.ts", json!("read")),
        ("d.ts", json!("write")),
        ("e.ts", Value::Null),
    ]
    .map(|(path, step)| (path.to_owned(), step))
    .to_vec();
    let events = room.events();
    assert_eq!(step_of(&events), expected);
    let changes: Vec<(String, Value)> = room
        .of("plan")
        .iter()
        .map(|event| (brief(event), event["step"].clone()))
        .collect();
    assert_eq!(
        changes,
        [
            ("plan: Plan: Export dates", Value::Null),
            ("plan: Started: Step read", json!("read")),
            ("plan: Done: Step read", json!("read")),
            ("plan: Started: Step write", json!("write")),
            ("plan: Done: Step write", json!("write")),
        ]
        .map(|(text, step)| (text.to_owned(), step))
    );
    // A new plan changes nothing of what was done under the old one.
    room.plans(file, "plan", {
        let mut plan = steps(&["other"]);
        plan["replace"] = json!("The person asked for something else");
        plan
    });
    assert_eq!(step_of(&room.events()), expected);
}

#[test]
fn the_changes_of_one_report_stand_in_its_order() {
    let room = Room::new();
    let file = &room.file;
    let names: Vec<String> = (1..=12).map(|n| n.to_string()).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    room.plans(file, "plan", steps(&names));
    let report: Vec<Value> = names
        .iter()
        .flat_map(|step| ["start", "done"].map(|op| json!({ "op": op, "step": step })))
        .collect();
    room.plans(file, "changes", json!(report));
    let expected: Vec<String> = names
        .iter()
        .flat_map(|step| ["Started", "Done"].map(|did| format!("plan: {did}: Step {step}")))
        .collect();
    assert_eq!(briefs(&room.of("plan"))[1..], expected);
}

#[test]
fn a_finished_task_is_told_by_its_name_also_in_a_store_that_never_had_one() {
    let mut room = Room::new();
    let file = room.file.clone();
    let mut plan = steps(&["read", "write"]);
    plan["features"][0]["steps"][0]["tasks"] = json!(["Parse ISO dates", "Parse zones"]);
    room.plans(&file, "plan", plan);
    // As a store of an earlier version is: the column is not there, and neither is what it holds.
    room.rig
        .sql(|db| db.execute_batch("ALTER TABLE plan_changes DROP COLUMN task"));
    room.rig.restart();
    let done = |task: &str| json!([{ "op": "task_done", "step": "read", "task": task }]);
    room.plans(&file, "changes", done(" parse iso dates"));
    let told = room.last("plan");
    assert_eq!(brief(&told), "plan: Task done: Parse ISO dates");
    let coded = json!({ "task": "Parse ISO dates", "step": "Step read" });
    assert_eq!(told["text"]["code"], "event.plan.task");
    assert_eq!(told["text"]["args"], coded);
    assert_eq!(told["step"], "read", "it stands on the track of its step");

    // The events an earlier version made are made again, and a change it kept has its step alone.
    room.plans(&file, "changes", done("Parse zones"));
    let (id, name) = (told["id"].clone(), "Task done: Step read");
    room.rig.sql(|db| {
        db.execute("UPDATE app_marks SET rules=4", [])?;
        db.execute(
            "UPDATE plan_changes SET task=NULL WHERE task='Parse zones'",
            [],
        )?;
        db.execute(
            "UPDATE app_events SET body=json_set(body, '$.text.text', ?1) WHERE id=?2",
            rusqlite::params![name, id.as_i64()],
        )
    });
    room.rig.restart();
    let after = room.of("plan");
    let told: Vec<String> = briefs(&after[after.len() - 2..]);
    assert_eq!(
        told,
        [
            "plan: Task done: Parse ISO dates",
            "plan: Task done: Step read"
        ]
    );
}

#[test]
fn a_transcript_that_is_read_late_finds_the_step_of_its_time() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Export the dates");
    room.plans(file, "plan", steps(&["read", "write"]));
    room.plans(file, "changes", json!([{ "op": "start", "step": "read" }]));
    let between = room.rig.now.get() + 1;
    room.plans(
        file,
        "changes",
        json!([{ "op": "done", "step": "read" }, { "op": "start", "step": "write" }]),
    );
    let session = room.session(file);
    room.rig
        .journal
        .with(|j| {
            let fact = Fact::Read {
                call: "late".to_owned(),
                name: "Read".to_owned(),
                path: Some(text(&room.main.join("a.ts"))),
                pattern: None,
                subagent: None,
            };
            j.transcript_facts(session, between, &[fact])
        })
        .unwrap();
    assert_eq!(room.last("read")["step"], "read");
}

#[test]
fn a_file_is_made_renamed_and_deleted() {
    let room = Room::new();
    let file = &room.rig.file("codex", "c-2", &room.main);
    room.rig.call(file);
    room.prompts(file, "Move it");
    room.writes(file, "old.ts", Some("1\n"));
    // A rename is told as two files.
    room.writes(file, "new.ts", Some("1\n"));
    room.writes(file, "old.ts", None);
    room.writes(file, "new.ts", None);
    room.writes(file, "new.ts", Some("again\n"));
    room.writes(file, "../beside.ts", Some("1\n"));
    let edits = room.of("edit");
    let beside = &edits[5];
    assert_eq!(beside["files"], json!([]), "no file of the project");
    assert_eq!(
        briefs(&edits[..5]),
        [
            "edit ok: old.ts [old.ts] [+old.ts]",
            "edit ok: new.ts [new.ts] [+new.ts]",
            "edit ok: old.ts [old.ts] [-old.ts]",
            "edit ok: new.ts [new.ts] [-new.ts]",
            "edit ok: new.ts [new.ts] [+new.ts]",
        ]
    );
}

#[test]
fn the_work_in_a_copy_has_the_paths_of_the_project() {
    let room = Room::new();
    let copy = room.rig.worktree(&room.main, "copy");
    let file = room.rig.file("codex", "c-2", &copy);
    let of = room.rig.call(&file)["project"]["id"].clone();
    assert_eq!(of, room.project.as_str());
    room.prompts(&file, "Try it in a copy");
    room.writes(&file, "src/a.ts", Some("1\n"));
    let edit = room.last("edit");
    assert_eq!(edit["files"], json!(["src/a.ts"]));
    assert_eq!(edit["call"], "codex/c-2");
}

#[test]
fn a_decision_says_what_was_decided_and_what_became_of_it() {
    let room = Room::new();
    room.prompts(&room.file, "Something");
    let decides = |action: &str, id: Option<i64>, key: Option<&str>, value: Option<&str>| {
        let asked = DecideParams {
            workspace: room.project.clone(),
            change: room.rig.change(),
            action: action.to_owned(),
            id,
            key: key.map(str::to_owned),
            value: value.map(str::to_owned),
            rationale: None,
            paths: None,
        };
        let now = room.rig.later(1_000);
        room.rig
            .journal
            .with(|j| Ok(j.decide(&asked, now).unwrap().id))
            .unwrap()
    };
    let month = decides("create", None, Some("month: start"), Some("The 1st."));
    let month = decides("replace", Some(month), None, Some("The 2nd..."));
    decides("retire", Some(month), None, None);
    let assumed = decides("create", None, Some("order"), Some("Months first"));
    room.rig.sql(|db| {
        let sql = "UPDATE decisions SET status='assumption' WHERE id=?1";
        db.execute(sql, [assumed])
    });
    decides("confirm", Some(assumed), None, None);
    let said: Vec<(Value, Value)> = room
        .of("decision")
        .iter()
        .map(|event| {
            let text = &event["text"];
            (text["code"].clone(), text["args"].clone())
        })
        .collect();
    let of = |became: &str, value: &str| {
        let code = format!("event.decision.{became}");
        (json!(code), json!({ "value": value }))
    };
    assert_eq!(
        said,
        [
            of("made", "The 1st"),
            of("replaced", "The 2nd..."),
            of("retired", "The 2nd..."),
            of("made", "Months first"),
            of("confirmed", "Months first"),
        ]
    );
}

#[test]
fn a_decision_that_is_not_kept_any_more_still_says_what_became_of_it() {
    let room = Room::new();
    room.prompts(&room.file, "Something");
    let asked = DecideParams {
        workspace: room.project.clone(),
        change: room.rig.change(),
        action: "create".to_owned(),
        id: None,
        key: Some("month: start".to_owned()),
        value: Some("The 1st".to_owned()),
        rationale: None,
        paths: None,
    };
    let now = room.rig.later(1_000);
    let decided = room
        .rig
        .journal
        .with(|j| Ok(j.decide(&asked, now).unwrap()));
    decided.unwrap();
    room.rig.sql(|db| db.execute("DELETE FROM decisions", []));
    let text = room.last("decision")["text"].clone();
    assert_eq!(text["code"], "event.decision.made");
    assert_eq!(text["args"], json!({ "value": "month: start" }));
}

#[test]
fn what_the_person_and_git_do_belongs_to_no_conversation() {
    let room = Room::new();
    room.prompts(&room.file, "Something");
    let root = text(&room.main);
    fs::write(room.main.join("notes.md"), "a\nb\n").unwrap();
    let at = room.rig.later(1_000);
    room.rig
        .journal
        .with(|j| j.record_vscode(&root, "notes.md", "a\nb\n", at))
        .unwrap();
    room.rig
        .journal
        .with(|j| {
            let files = ["notes.md".to_owned()];
            j.record_git(
                &root,
                "0123456789abcdef",
                "Add notes",
                "HEAD -> main",
                &files,
                at + 1,
            )
        })
        .unwrap();
    for (kind, said) in [
        ("edit", "edit ok: notes.md [notes.md] [+notes.md]"),
        ("commit", "commit: 0123456 Add notes [notes.md]"),
    ] {
        let event = room.last(kind);
        assert_eq!(brief(&event), said);
        assert_eq!(event["actor"], "person");
        for nothing in ["call", "step", "prompt"] {
            assert_eq!(event[nothing], Value::Null, "{kind} {nothing}");
        }
    }
}

/// An instruction that the agent did not finish says when its turn was cut: the person stopped it, an
/// error did, or the conversation ended in it.
#[test]
fn an_instruction_says_that_the_agent_did_not_finish_it() {
    let room = Room::new();
    let file = &room.rig.file("cursor", "c-2", &room.main);
    room.rig.call(file);
    let asks = |text: &str| {
        room.rig.later(1_000);
        room.rig
            .hook(file, "beforeSubmitPrompt", json!({ "prompt": text }));
    };
    let ends = |status: &str| -> Value {
        let at = room.rig.later(1_000);
        room.rig.hook(file, "stop", json!({ "status": status }));
        json!(at)
    };
    let stopped = |times: &[&Value]| {
        let events = room.of("prompt");
        let told: Vec<&Value> = events.iter().map(|one| &one["stopped"]).collect();
        assert_eq!(told, times);
    };
    let no = Value::Null;
    asks("Export the dates");
    ends("completed");
    asks("As a CSV file");
    let before = room.last("prompt");
    assert!(before.get("stopped").is_none(), "it goes on: {before}");
    stopped(&[&no, &no]);
    let seq = room.asked(json!({}))["seq"].clone();
    let by_hand = &ends("aborted");
    stopped(&[&no, by_hand]);
    // The window asks for what changed: that one event, which is the same one.
    let news = room.asked(json!({ "after": seq, "kinds": ["prompt"] }));
    let news = news["events"].as_array().unwrap();
    assert_eq!(news.len(), 1, "{news:?}");
    assert_eq!(
        (&news[0]["id"], &news[0]["stopped"]),
        (&before["id"], by_hand)
    );

    asks("With a header");
    stopped(&[&no, by_hand, &no]);
    let by_error = &ends("error");
    stopped(&[&no, by_hand, by_error]);
    asks("With a total");
    room.runs(file, "t-1", "npm test");
    stopped(&[&no, by_hand, by_error, &no]);
    let left = &json!(room.rig.later(1_000));
    room.rig
        .event(file, "end", json!({ "reason": "logout" }))
        .unwrap();
    stopped(&[&no, by_hand, by_error, left]);
}

#[test]
fn an_instruction_is_told_without_the_call() {
    let room = Room::new();
    let file = &room.file;
    let sign = if file.agent == "codex" { '$' } else { '/' };
    room.prompts(file, &format!("{sign}lemon app"));
    room.prompts(
        file,
        &format!("{sign}lemon app Export the dates\nas a CSV file"),
    );
    room.prompts(file, "Say what lemon app does");
    let events = room.of("prompt");
    assert_eq!(
        briefs(&events),
        [
            "prompt: Called LEMON",
            "prompt: Export the dates",
            "prompt: Say what lemon app does",
        ]
    );
    assert_eq!(events[0]["text"]["code"], "event.called");
}

#[test]
fn what_was_written_can_be_read_whole() {
    let room = Room::new();
    let file = &room.file;
    let report = "Two files changed.\n\n- src/dates.ts\n- src/export.ts\n";
    // The engine keeps the first 20,000 letters.
    let long = "word ".repeat(4_001);
    let says = |text: &str| Fact::Message {
        id: None,
        text: text.to_owned(),
        phase: None,
        subagent: None,
    };
    room.prompts(file, "/lemon app Export the dates\nas a CSV file");
    room.did(file, &[says(report), says(&long)]);
    room.prompts(file, "/lemon app");
    room.runs(file, "t-1", "npm test");
    let kinds = json!({ "kinds": ["prompt", "message", "check"] });
    let events = room.asked(kinds)["events"].as_array().unwrap().clone();
    let ids: Vec<i64> = events
        .iter()
        .filter_map(|event| event["id"].as_i64())
        .collect();
    assert_eq!(
        briefs(&events)[..2],
        ["prompt: Export the dates", "message: Two files changed."]
    );
    let ask = |project: &str, events: &[i64]| json!({ "project": project, "events": events });
    // Neither the call alone nor the command has words of its own.
    let mut whole = room.rig.ok("app.words", ask(&room.project, &ids));
    let cut = whole["words"].as_array_mut().unwrap().pop().unwrap();
    assert_eq!(
        whole,
        json!({ "words": [
            { "event": ids[0], "text": "Export the dates\nas a CSV file" },
            { "event": ids[1], "text": report.trim() },
        ] })
    );
    // The reader sees that there was more of it.
    assert_eq!(cut["event"], json!(ids[2]));
    let cut = cut["text"].as_str().unwrap();
    assert_eq!(
        (cut.chars().count(), &cut[cut.len() - 7..]),
        (20_000, "word…")
    );
    let nothing = json!({ "words": [] });
    assert_eq!(room.rig.ok("app.words", ask("w-other", &ids)), nothing);
    assert_eq!(
        room.rig.ok("app.words", ask(&room.project, &[987_654])),
        nothing
    );
    for events in [vec![], vec![1; 101]] {
        let error = room.rig.refused("app.words", ask(&room.project, &events));
        assert_eq!(error.kind, ErrorKind::Invalid);
    }
}

#[test]
fn only_conversations_of_the_window_have_events() {
    let room = Room::new();
    let other = room.rig.file("claude-code", "elsewhere", &room.main);
    room.prompts(&room.file, "Mine");
    room.rig.later(1_000);
    room.rig.hook(
        &other,
        "UserPromptSubmit",
        json!({ "prompt": "Not called" }),
    );
    assert_eq!(briefs(&room.of("prompt")), ["prompt: Mine"]);
    // What it did before is there from its call on.
    let seq = room.asked(json!({}))["seq"].clone();
    room.rig.later(1_000);
    room.rig.call(&other);
    let new = room.asked(json!({ "after": seq }));
    assert_eq!(
        briefs(new["events"].as_array().unwrap()),
        ["prompt: Not called"]
    );
    let before = room.events();
    // Forgotten, it is gone, and its events are the same when it calls again.
    let forget = json!({ "call": "claude-code/elsewhere", "change": room.rig.change() });
    room.rig.ok("call.forget", forget);
    assert_eq!(briefs(&room.of("prompt")), ["prompt: Mine"]);
    room.rig.later(1_000);
    room.rig.call(&other);
    let again = room.events();
    assert_eq!(again[..before.len()], before[..]);

    let empty = json!({ "project": room.project, "change": room.rig.change() });
    room.rig.ok("app.empty", empty);
    assert_eq!(room.events(), [Value::Null; 0]);
    for table in ["app_events", "app_sessions", "app_steps", "app_marks"] {
        assert_eq!(room.rig.number(&format!("SELECT count(*) FROM {table}")), 0);
    }
}

#[test]
fn an_answer_is_a_page_of_the_kinds_asked_for() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Go");
    for n in 0..6 {
        room.writes(file, &format!("f{n}.ts"), Some("1\n"));
        room.runs(file, &format!("t-{n}"), "git status");
    }
    let all = room.of("edit");
    let page = |more: Value| {
        let mut params = more;
        params["kinds"] = json!(["edit"]);
        params["limit"] = json!(4);
        let answer = room.asked(params);
        (
            answer["events"].as_array().unwrap().clone(),
            answer["more"].clone(),
        )
    };
    let (newest, more) = page(json!({}));
    assert_eq!((&newest[..], more), (&all[2..], json!(true)));
    let (older, more) = page(json!({ "before": newest[0]["id"] }));
    assert_eq!((&older[..], more), (&all[..2], json!(false)));
    let (none, more) = page(json!({ "before": older[0]["id"] }));
    assert_eq!((none.len(), more), (0, json!(false)));

    // With `after` the oldest change comes first, and `seq` says how far the answer goes.
    let first = room.asked(json!({ "after": 0, "limit": 5 }));
    assert_eq!(first["more"], true);
    assert_eq!(first["events"].as_array().unwrap().len(), 5);
    let rest = room.asked(json!({ "after": first["seq"] }));
    assert_eq!(rest["more"], false);
    assert_eq!(
        rest["events"].as_array().unwrap().len(),
        room.events().len() - 5
    );
    let nothing = room.asked(json!({ "after": rest["seq"] }));
    assert_eq!(nothing["events"], json!([]));

    for wrong in [
        json!({ "limit": 0 }),
        json!({ "limit": 5_001 }),
        json!({ "before": 999_999 }),
        json!({ "before": all[0]["id"], "after": 1 }),
        json!({ "after": -1 }),
        json!({ "kinds": ["edits"] }),
        json!({ "other": 1 }),
    ] {
        let mut params = wrong.clone();
        params["project"] = json!(room.project);
        assert_eq!(
            room.rig.refused("app.events", params).kind,
            ErrorKind::Invalid,
            "{wrong}"
        );
    }
    let unknown = room.rig.ok("app.events", json!({ "project": "nobody" }));
    assert_eq!(
        (&unknown["events"], &unknown["more"]),
        (&json!([]), &json!(false))
    );
}

/// A page asks for older events until there are none and for the changes in between: it has every
/// event once and in its last state.
#[test]
fn pages_and_changes_at_once_give_every_event_once_and_in_its_last_state() {
    let room = Room::new();
    let file = &room.file;
    room.prompts(file, "Go");
    room.plans(file, "plan", steps(&["read", "write"]));
    for n in 0..12 {
        room.runs(file, &format!("t-{n}"), "npm test");
        room.writes(file, &format!("f{n}.ts"), Some("1\n"));
    }
    let mut seen: BTreeMap<i64, Value> = BTreeMap::new();
    let mut take = |answer: &Value| {
        let events = answer["events"].as_array().unwrap();
        for event in events {
            seen.insert(event["id"].as_i64().unwrap(), event.clone());
        }
        events.first().map(|event| event["id"].clone())
    };
    let newest = room.asked(json!({ "limit": 3 }));
    let mut seq = newest["seq"].clone();
    let mut oldest = take(&newest);
    let mut more = true;
    let mut round = 0;
    while more {
        // A command that a page has, or will have, ends; a step begins; a late line of the
        // transcript is of a time that was read already; new things happen.
        room.ran(file, &format!("t-{round}"), i64::from(round % 2), "");
        if round == 2 {
            room.plans(file, "changes", json!([{ "op": "start", "step": "read" }]));
        }
        let session = room.session(file);
        let early = room.rig.now.get() - 20_000;
        room.rig
            .journal
            .with(|j| {
                let fact = Fact::Read {
                    call: format!("late-{round}"),
                    name: "Read".to_owned(),
                    path: Some(text(&room.main.join("a.ts"))),
                    pattern: None,
                    subagent: None,
                };
                j.transcript_facts(session, early, &[fact])
            })
            .unwrap();
        room.writes(file, &format!("n{round}.ts"), Some("1\n"));
        let page = room.asked(json!({ "limit": 3, "before": oldest }));
        oldest = take(&page).or(oldest);
        more = page["more"] == true;
        round += 1;
        loop {
            let changes = room.asked(json!({ "limit": 2, "after": seq }));
            take(&changes);
            seq = changes["seq"].clone();
            if changes["more"] == false {
                break;
            }
        }
    }
    assert!(round > 5);
    let all: BTreeMap<i64, Value> = room
        .events()
        .into_iter()
        .map(|event| (event["id"].as_i64().unwrap(), event))
        .collect();
    assert_eq!(seen, all);
}

#[test]
fn another_host_answers_the_same_and_an_older_store_is_taken_in_once() {
    let mut room = Room::new();
    let file = room.file.clone();
    room.prompts(&file, "Go");
    room.plans(&file, "plan", steps(&["read", "write"]));
    room.plans(&file, "changes", json!([{ "op": "start", "step": "read" }]));
    room.writes(&file, "a.ts", Some("1\n"));
    room.runs(&file, "t-1", "npm test");
    let before = room.asked(json!({}));
    room.rig.restart();
    assert_eq!(room.asked(json!({})), before);
    // As a store of an earlier version is: the engine's rows are there, and none of these.
    room.rig.sql(|db| {
        db.execute_batch(
            "DELETE FROM app_events; DELETE FROM app_sessions; DELETE FROM app_steps;
             DELETE FROM app_marks;",
        )
    });
    room.rig.restart();
    let after = room.events();
    let was = before["events"].as_array().unwrap();
    assert_eq!(briefs(&after), briefs(was));
    for (now, was) in after.iter().zip(was) {
        assert_eq!(now["step"], was["step"], "{now}");
        assert_eq!(now["prompt"], was["prompt"], "{now}");
        if was["kind"] != "plan" {
            assert_eq!(now["id"], was["id"], "{now}");
        }
    }
    // Taking it in again changes nothing.
    let seq = room.asked(json!({}))["seq"].clone();
    room.rig.look();
    assert_eq!(room.asked(json!({ "after": seq }))["events"], json!([]));
}
