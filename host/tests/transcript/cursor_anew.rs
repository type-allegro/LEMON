//! The transcript of Cursor's terminal agent (docs/extension.md section 11.4). It grows while a turn
//! runs and its last line says how the turn ended. At the next instruction the whole file is written
//! again, and the instruction stands in the place of that line. The lines have the shapes and the order
//! that cursor-agent 2026.12.15 wrote, its hooks the texts that they sent.
use super::support::*;
use lemonade_host::{
    journal::{SpoolDoc, SpoolFile},
    steps::plan,
    transcript::Transcripts,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

const CONVERSATION: &str = "c0ffee00-0000-4000-8000-000000000031";
const FIRST: &str = "Add Wednesday and Thursday to days.txt.";
const BEGIN: &str = "I will add the two days.";
const ADDED: &str = "Both days are in the file.\n\nThe last line is:\n\n**Thu: boat trip**";
const SECOND: &str = "Now the weekend, without Sunday.";
const DONE: &str = "Done. Sunday is off the list.";

fn user(prompt: &str) -> Value {
    json!({"role": "user", "message": {"content": [{"type": "text", "text": format!(
        "<timestamp>Sunday, Dec 27, 2026, 12:41 PM (UTC+9)</timestamp>\n<user_query>\n{prompt}\n</user_query>")}]}})
}

fn text(body: &str) -> Value {
    json!({"type": "text", "text": body})
}

fn tool(name: &str, input: Value) -> Value {
    json!({"type": "tool_use", "name": name, "input": input})
}

/// The items named in one call of the to-do tool: the ID, the words and the state of each.
fn todos(items: &[(u8, &str, &str)]) -> Value {
    let items: Vec<Value> = items
        .iter()
        .map(|(id, text, state)| json!({"id": id.to_string(), "content": text, "status": state}))
        .collect();
    tool(
        "CallDynamicTool",
        json!({"namespace": "cursor", "toolName": "TodoWrite", "arguments": {"todos": items}}),
    )
}

fn agent(blocks: &[Value]) -> Value {
    json!({"role": "assistant", "message": {"content": blocks}})
}

/// Who reads the file: the host of a window, whose conversation called it, or the other one. Nobody
/// reads it before it is called or imported.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Host {
    Window,
    Plain,
    Nobody,
}

/// What comes first at the end of a turn: the line of its last text, or one of the two hooks that
/// Cursor starts together there. The hook of the reply can come after that of the stop, when all
/// lines are read.
#[derive(Clone, Copy, Debug, PartialEq)]
enum First {
    Line,
    Reply,
    Stop,
}

/// How a conversation reaches the host.
#[derive(Clone, Copy, Debug)]
struct How {
    host: Host,
    hooks: bool,
    first: First,
    /// A look comes while the file is empty.
    emptied: bool,
    /// The line that ends the first turn stands there long enough for a look.
    end_seen: bool,
    /// Another host goes on in the middle of each turn, and one more before its last line.
    replaced: bool,
}

const USUAL: How = How {
    host: Host::Window,
    hooks: true,
    first: First::Line,
    emptied: false,
    end_seen: true,
    replaced: false,
};

struct Chat {
    rig: Rig,
    t: Transcripts,
    t0: i64,
    /// Seconds since `t0`.
    clock: i64,
    path: PathBuf,
    lines: Vec<Value>,
    how: How,
    named: usize,
    /// How many calls the agent made.
    calls: usize,
    days: String,
}

impl Chat {
    fn new(how: How) -> Chat {
        let rig = Rig::new();
        let t0 = now() - 600_000;
        let path = cursor_transcript(&rig, CONVERSATION, Some(String::new()));
        match how.host {
            Host::Window => rig.call_at("cursor", CONVERSATION, Some(&path), t0),
            Host::Plain | Host::Nobody => {}
        }
        let mut chat = Chat {
            t: Chat::reads(&rig, how.host),
            rig,
            t0,
            clock: 0,
            path,
            lines: Vec::new(),
            // The session of a host without a window begins with its first hook.
            how: How {
                hooks: how.host != Host::Nobody,
                ..how
            },
            named: 0,
            calls: 0,
            days: "Mon: rest\n".to_owned(),
        };
        fs::write(chat.file(), &chat.days).unwrap();
        chat.rig.commit("Days");
        chat.hook("sessionStart", json!({"source": "startup"}), vec![]);
        chat.how = how;
        chat
    }

    fn reads(rig: &Rig, host: Host) -> Transcripts {
        match host {
            Host::Window => rig.window(),
            Host::Plain | Host::Nobody => rig.transcripts(),
        }
    }

    /// The turn is not over: another host may go on.
    fn half(&mut self) {
        if self.how.replaced {
            self.t = Chat::reads(&self.rig, self.how.host);
        }
    }

    fn file(&self) -> PathBuf {
        self.rig.repo.join("days.txt")
    }

    /// Writes `text` to the transcript now and has the host look at it.
    fn put(&self, text: &str) {
        fs::write(&self.path, text).unwrap();
        let at = UNIX_EPOCH + Duration::from_millis((self.t0 + self.clock * 1000) as u64);
        let file = fs::File::options().write(true).open(&self.path).unwrap();
        file.set_modified(at).unwrap();
        if self.how.host != Host::Nobody {
            self.t.pass(&self.rig.shared, true);
        }
    }

    fn whole(&self) -> String {
        self.lines.iter().map(|line| format!("{line}\n")).collect()
    }

    /// The agent wrote another line.
    fn line(&mut self, line: Value) {
        self.clock += 1;
        self.lines.push(line);
        self.put(&self.whole());
    }

    /// The person says something: the hook tells it, and the file is written anew without the line that
    /// ended the turn before.
    fn says(&mut self, prompt: &str) {
        self.clock += 10;
        self.hook("beforeSubmitPrompt", json!({"prompt": prompt}), vec![]);
        if self
            .lines
            .last()
            .is_some_and(|line| line["type"] == "turn_ended")
        {
            self.lines.pop();
        }
        if self.how.emptied {
            self.put("");
        }
        self.line(user(prompt));
    }

    /// The agent says its last words, and the turn is over.
    fn ends(&mut self, texts: &[&str]) {
        enum Told {
            Line(Value),
            Hook(&'static str, Value),
        }
        let last = Told::Line(agent(&[text(texts.last().unwrap())]));
        let end = Told::Line(json!({"type": "turn_ended", "status": "success"}));
        // The hook joins all that the agent said in the turn.
        let reply = Told::Hook("afterAgentResponse", json!({"text": texts.join("\n")}));
        let stop = Told::Hook("stop", json!({"status": "completed"}));
        let told = match self.how.first {
            First::Line => [last, reply, end, stop],
            First::Reply => [reply, last, stop, end],
            First::Stop => [last, end, stop, reply],
        };
        for one in told {
            match one {
                Told::Hook(name, extra) => self.hook(name, extra, vec![]),
                Told::Line(line) if line["type"] == "turn_ended" && !self.how.end_seen => {
                    self.lines.push(line);
                }
                Told::Line(line) => {
                    self.half();
                    self.line(line);
                }
            }
        }
    }

    fn hook(&mut self, name: &str, extra: Value, files: Vec<SpoolFile>) {
        if !self.how.hooks {
            return;
        }
        let mut payload = json!({
            "conversation_id": CONVERSATION, "session_id": CONVERSATION, "model": "composer-test",
            "hook_event_name": name, "workspace_roots": [self.rig.repo],
            "user_email": "person@example.invalid", "transcript_path": self.path,
        });
        for (key, value) in extra.as_object().unwrap() {
            payload[key] = value.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "cursor".to_owned(),
            phase: "post".to_owned(),
            at: self.t0 + self.clock * 1000 + 300,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files,
        };
        self.named += 1;
        let name = format!("{:016}-4242-{:04}.json", doc.at, self.named);
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, Some(&name)).unwrap()))
            .unwrap();
    }

    /// The ID of another call, with the line break that Cursor puts into it.
    fn id(&mut self) -> String {
        self.calls += 1;
        format!("call-{0}-composer_call_{0}\nfc_{0}_0", self.calls)
    }

    /// The hooks of one call: before it, and how it ended.
    fn uses(&mut self, id: &str, name: &str, input: &Value, error: Option<&str>) {
        let call = json!({"tool_name": name, "tool_input": input, "tool_use_id": id});
        self.hook("preToolUse", call.clone(), vec![]);
        let (hook, mut ended) = match error {
            None => ("postToolUse", call),
            Some(_) => ("postToolUseFailure", call),
        };
        match error {
            None => ended["tool_output"] = json!("{}"),
            Some(error) => {
                ended["error_message"] = json!(error);
                ended["failure_type"] = json!("error");
            }
        }
        self.hook(hook, ended, vec![]);
    }

    /// Cursor looks at the file, for the agent or by itself before an edit.
    fn looks_at(&mut self, id: &str, path: &Path) {
        let error = format!("File not found: {}", path.display());
        let error = (!path.exists()).then_some(error.as_str());
        self.uses(id, "Read", &json!({"file_path": path}), error);
    }

    fn read(&mut self, name: &str) -> Value {
        let path = self.rig.repo.join(name);
        let id = self.id();
        self.looks_at(&id, &path);
        tool("Read", json!({"path": path}))
    }

    /// The file has this text now: Cursor looked at it and wrote it, all under one ID.
    fn writes(&mut self, path: &Path, body: &str) {
        let id = self.id();
        self.looks_at(&id, path);
        fs::write(path, body).unwrap();
        let input = json!({"file_path": path, "content": body});
        let call = json!({"tool_name": "Write", "tool_input": input, "tool_use_id": id});
        self.hook("preToolUse", call.clone(), vec![]);
        let after = SpoolFile {
            path: path.to_string_lossy().into_owned(),
            text: Some(body.to_owned()),
            hash: Some(sha256(body)),
            size: Some(body.len() as u64),
        };
        let edit = json!({"file_path": path, "edits": []});
        self.hook("afterFileEdit", edit, vec![after]);
        self.hook("postToolUse", call, vec![]);
    }

    /// The agent adds a line to the file: the hooks tell it at once, the transcript later.
    fn add(&mut self, day: &str) -> Value {
        let last = self.days.lines().last().unwrap().to_owned();
        self.days.push_str(day);
        self.days.push('\n');
        let (path, body) = (self.file(), self.days.clone());
        self.writes(&path, &body);
        let input =
            json!({"path": path, "old_string": last, "new_string": format!("{last}\n{day}")});
        tool("StrReplace", input)
    }

    fn first_turn(&mut self) {
        self.says(FIRST);
        let (wed, thu, read) = ("Add Wednesday", "Add Thursday", "Read the file");
        self.line(agent(&[
            text(BEGIN),
            todos(&[
                (1, wed, "in_progress"),
                (2, thu, "pending"),
                (3, read, "pending"),
            ]),
        ]));
        let edit = self.add("Wed: market");
        let list = todos(&[
            (1, wed, "completed"),
            (2, thu, "in_progress"),
            (3, read, "pending"),
        ]);
        self.line(agent(&[edit, list]));
        self.half();
        let edit = self.add("Thu: boat trip");
        let list = todos(&[(2, thu, "completed"), (3, read, "in_progress")]);
        self.line(agent(&[edit, list]));
        let looked = self.read("days.txt");
        self.line(agent(&[looked, todos(&[(3, read, "completed")])]));
        self.ends(&[BEGIN, ADDED]);
    }

    fn second_turn(&mut self) {
        self.says(SECOND);
        let (fri, sat, sun) = ("Add Friday", "Add Saturday", "Add Sunday");
        // The tool gives the same IDs to other items.
        self.line(agent(&[todos(&[
            (1, fri, "in_progress"),
            (2, sat, "pending"),
            (3, sun, "pending"),
        ])]));
        let edit = self.add("Fri: rest day");
        self.line(agent(&[
            edit,
            todos(&[(1, fri, "completed"), (2, sat, "in_progress")]),
        ]));
        self.half();
        let edit = self.add("Sat: hike");
        self.line(agent(&[
            edit,
            todos(&[(2, sat, "completed"), (3, sun, "cancelled")]),
        ]));
        self.ends(&[DONE]);
        // Nothing follows, so a look comes in any case.
        self.put(&self.whole());
    }

    fn session(&self) -> i64 {
        self.rig
            .count("SELECT id FROM sessions WHERE actor='cursor'")
    }

    fn state(&self) -> String {
        self.rig.query(|c| {
            c.query_row("SELECT state FROM sessions WHERE actor='cursor'", [], |r| {
                r.get(0)
            })
            .unwrap()
        })
    }

    /// What the agent did: the turn, the kind and the words of each event, by time. What Cursor read
    /// by itself before an edit is not among it.
    fn told(&self) -> Vec<(i64, String, String)> {
        self.rig.query(|c| {
            c.prepare(
                "SELECT p.number, e.kind, e.summary FROM events e JOIN episodes p ON p.id=e.episode
                 WHERE e.kind IN ('prompt','read','edit','command','tool','message')
                   AND (e.kind<>'read' OR EXISTS(SELECT 1 FROM calls k WHERE k.session=e.session
                                                 AND k.event=e.id AND k.call LIKE 'cursor-%'))
                 ORDER BY e.at, e.id",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
        })
    }

    /// The items of the agent's list with their state.
    fn list(&self) -> Vec<(String, &'static str)> {
        let session = self.session();
        let items = self.rig.query(|c| plan::of_session(c, session).unwrap());
        items.into_iter().map(|i| (i.text, i.status)).collect()
    }

    /// The claims of the agent, by time: the kind and the words of each, and how many edits it follows.
    fn claims(&self) -> Vec<(String, String, i64)> {
        self.rig.query(|c| {
            c.prepare(
                "SELECT s.kind, s.text,
                   (SELECT count(*) FROM events e WHERE e.kind='edit' AND e.at<=s.at)
                 FROM steps s WHERE s.provenance='claim' AND s.items='[]' ORDER BY s.at, s.id",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
        })
    }
}

fn row(turn: i64, kind: &str, said: &str) -> (i64, String, String) {
    (turn, kind.to_owned(), said.to_owned())
}

/// What the agent claims in the two turns (`Chat::claims`): the words before a call say what comes
/// next, and the last ones of a turn what was done.
fn claims() -> [(String, String, i64); 3] {
    [
        ("next", BEGIN, 0),
        ("done", "Both days are in the file.", 2),
        ("done", "Done.", 4),
    ]
    .map(|(kind, text, edits)| (kind.to_owned(), text.to_owned(), edits))
}

#[test]
fn c31_a_transcript_that_is_written_anew_tells_everything_once() {
    let line = |body: &str| format!("Replied: {}", body.lines().next().unwrap());
    let silent = How {
        hooks: false,
        ..USUAL
    };
    let ways = [
        USUAL,
        How {
            first: First::Reply,
            ..USUAL
        },
        How {
            first: First::Stop,
            emptied: true,
            ..USUAL
        },
        How {
            end_seen: false,
            ..USUAL
        },
        How {
            replaced: true,
            ..USUAL
        },
        silent,
        How {
            emptied: true,
            ..silent
        },
        How {
            end_seen: false,
            ..silent
        },
        How {
            replaced: true,
            ..silent
        },
    ];
    // A host without a window goes on where the one before stopped and does not look at the lines
    // before that: it does not know the items of a list which it did not see begin.
    let plain = ways.into_iter().filter(|how| !how.replaced).map(|how| How {
        host: Host::Plain,
        ..how
    });
    for how in ways.into_iter().chain(plain) {
        let mut chat = Chat::new(how);
        chat.first_turn();
        let first = [
            row(1, "prompt", &format!("Prompt: {FIRST}")),
            row(1, "message", &line(BEGIN)),
            row(1, "tool", "Used TodoWrite"),
            row(1, "edit", "Edited days.txt (+1 -0)"),
            row(1, "tool", "Used TodoWrite"),
            row(1, "edit", "Edited days.txt (+1 -0)"),
            row(1, "tool", "Used TodoWrite"),
            row(1, "read", "Read days.txt"),
            row(1, "tool", "Used TodoWrite"),
            row(1, "message", &line(ADDED)),
        ];
        assert_eq!(chat.told(), first, "{how:?}");
        let done = |text: &str| (text.to_owned(), "completed");
        let days = [
            done("Add Wednesday"),
            done("Add Thursday"),
            done("Read the file"),
        ];
        assert_eq!(chat.list(), days, "{how:?}");

        chat.second_turn();
        let second = [
            row(2, "prompt", &format!("Prompt: {SECOND}")),
            row(2, "tool", "Used TodoWrite"),
            row(2, "edit", "Edited days.txt (+1 -0)"),
            row(2, "tool", "Used TodoWrite"),
            row(2, "edit", "Edited days.txt (+1 -0)"),
            row(2, "tool", "Used TodoWrite"),
            row(2, "message", &line(DONE)),
        ];
        assert_eq!(chat.told(), [&first[..], &second].concat(), "{how:?}");
        let days = [done("Add Friday"), done("Add Saturday")];
        assert_eq!(chat.list(), days, "{how:?}");
        assert_eq!(chat.claims(), claims(), "{how:?}");
        assert_eq!(chat.state(), "idle", "{how:?}");
    }
}

/// All calls of one look at the file have its time. Each of them is told once all the same.
#[test]
fn c31_an_item_is_finished_twice_in_one_look_at_the_file() {
    for host in [Host::Window, Host::Plain] {
        let mut chat = Chat::new(How { host, ..USUAL });
        chat.says(FIRST);
        let item = |state| todos(&[(1, "Add Wednesday", state)]);
        chat.line(agent(&[
            item("pending"),
            item("completed"),
            item("in_progress"),
            item("completed"),
        ]));
        let list = [("Add Wednesday".to_owned(), "completed")];
        assert_eq!(chat.list(), list, "{host:?}");
        chat.line(agent(&[item("in_progress"), item("completed")]));
        assert_eq!(chat.list(), list, "{host:?}");
        // The file is written anew with the next instruction.
        let steps = "SELECT count(*) FROM steps WHERE source='todo'";
        let told = chat.rig.count(steps);
        chat.ends(&["It is in the file."]);
        chat.says(SECOND);
        assert_eq!(chat.list(), list, "{host:?}");
        assert_eq!((told, chat.rig.count(steps)), (6, 6), "{host:?}");
    }
}

/// An import takes the whole file. The next instruction takes the place of its last line, and the
/// conversation goes on there.
#[test]
fn c33_an_imported_conversation_goes_on_with_its_next_instruction() {
    let kinds = |told: &[(i64, String, String)]| -> Vec<String> {
        told.iter().map(|(_, kind, _)| kind.clone()).collect()
    };
    for hooks in [true, false] {
        let mut chat = Chat::new(How {
            host: Host::Nobody,
            hooks: false,
            ..USUAL
        });
        chat.first_turn();
        let import = json!({
            "workspace": chat.rig.workspace, "path": chat.path.to_string_lossy(), "change": "i-1",
        });
        let imported = chat.rig.rpc(&chat.t, "transcript.import", import);
        assert_eq!(imported.unwrap()["episodes"], 1);
        // Read again from the line that ends the turn, and not from the first one.
        let read = chat.rig.count("SELECT lines FROM transcripts");
        assert_eq!(read, chat.lines.len() as i64 - 1);
        let first = chat.told();
        let expected = [
            "prompt", "message", "tool", "edit", "tool", "edit", "tool", "read", "tool", "message",
        ];
        assert_eq!(kinds(&first), expected);

        let at = chat.t0 + chat.clock * 1000;
        chat.rig
            .call_at("cursor", CONVERSATION, Some(&chat.path), at);
        chat.t = chat.rig.window();
        chat.how = How { hooks, ..USUAL };
        chat.second_turn();
        let told = chat.told();
        assert_eq!(told[..first.len()], first, "hooks {hooks}");
        let expected = ["prompt", "tool", "edit", "tool", "edit", "tool", "message"];
        assert_eq!(kinds(&told[first.len()..]), expected, "hooks {hooks}");
        // An import has one time for all, that of the file.
        let words = |(kind, text, _): (String, String, i64)| (kind, text);
        let said: Vec<_> = chat.claims().into_iter().map(words).collect();
        assert_eq!(said, claims().map(words), "hooks {hooks}");
        let done = |text: &str| (text.to_owned(), "completed");
        let days = [done("Add Friday"), done("Add Saturday")];
        assert_eq!(chat.list(), days, "hooks {hooks}");
    }
}

/// A row of the window: its kind, how it went, its text and its files.
fn brief(event: &Value) -> String {
    let went = match (event["denied"] == true, event["ok"].as_bool()) {
        (true, _) => " denied",
        (false, Some(true)) => " ok",
        (false, Some(false)) => " no",
        (false, None) => "",
    };
    let mut line = format!(
        "{}{went}: {}",
        event["kind"].as_str().unwrap(),
        event["text"]["text"].as_str().unwrap()
    );
    for (name, sign) in [("files", ""), ("created", "+")] {
        for file in event[name].as_array().unwrap() {
            line += &format!(" [{sign}{}]", file.as_str().unwrap());
        }
    }
    line
}

/// The calls of cursor-agent 2026.12.15 that failed, as its hooks and its transcript told them on
/// 2026-12-27. No hook tells an edit that found no text to replace, only the look at the file before
/// it; the look before a new file fails; and the transcript never says how a call ended.
#[test]
fn c32_a_call_of_cursor_that_failed_is_one_row_and_says_so() {
    let mut chat = Chat::new(How {
        first: First::Stop,
        ..USUAL
    });
    let repo = chat.rig.repo.clone();
    let call = |name: &str, namespace: &str, arguments: Value| {
        let input = json!({"namespace": namespace, "toolName": name, "arguments": arguments});
        tool("CallDynamicTool", input)
    };
    chat.says("Try these.");

    let missing = chat.read("missing.txt");
    chat.line(agent(&[text("I will try them."), missing]));

    // Two calls for one file: the first finds nothing to replace.
    let (id, path) = (chat.id(), chat.file());
    chat.looks_at(&id, &path);
    let none = json!({"path": path, "old_string": "Sun: never", "new_string": "Sun: rest"});
    chat.line(agent(&[tool("StrReplace", none)]));
    let edit = chat.add("Wed: market");
    chat.line(agent(&[edit]));

    let new = repo.join("new.txt");
    chat.writes(&new, "One\n");
    let made = tool("Write", json!({"path": new, "contents": "One\n"}));
    // Cursor read the file by itself before it wrote it, and now the agent reads it.
    let read = chat.read("new.txt");
    chat.line(agent(&[made, read]));

    let (id, command) = (chat.id(), json!({"command": "ls nothing-here"}));
    let error = "ls: cannot access 'nothing-here': No such file or directory";
    chat.uses(&id, "Shell", &command, Some(error));
    let (id, old) = (chat.id(), repo.join("days.txt"));
    let deletes = json!({"file_path": old});
    chat.uses(&id, "Delete", &deletes, Some("Delete rejected"));
    chat.line(agent(&[
        tool("Shell", command),
        call("Delete", "cursor", json!({"path": old})),
    ]));

    // LEMON's own tools are no work of the agent, whether they work or not.
    let id = chat.id();
    chat.uses(&id, "MCP:get_plan", &json!({}), None);
    let (id, plan) = (chat.id(), json!({"title": "Days"}));
    chat.uses(&id, "MCP:set_plan", &plan, Some("The plan has no steps."));
    chat.line(agent(&[
        call("get_plan", "lemonade", json!({})),
        call("set_plan", "lemonade", plan),
    ]));
    chat.ends(&["I will try them.", "One worked."]);

    let called = chat.rig.call_file("cursor", CONVERSATION, Some(&chat.path));
    let shown: Vec<String> = chat.rig.shown(&called).iter().map(brief).collect();
    assert_eq!(
        shown,
        [
            "prompt: Try these.",
            "message: I will try them.",
            "read no: missing.txt",
            "edit no: days.txt",
            "edit ok: days.txt [days.txt]",
            "edit ok: new.txt [new.txt] [+new.txt]",
            "read ok: new.txt [new.txt]",
            "run no: ls nothing-here",
            "edit denied: days.txt",
            "message: One worked.",
        ]
    );
    // The read, the edit, the command and the tool of LEMON. That Cursor found no `new.txt` before it
    // made one is none, nor is the deletion that the person refused.
    let failures = |table: &str| chat.rig.count(&format!("SELECT failures FROM {table}"));
    assert_eq!((failures("sessions"), failures("episodes")), (4, 4));
}

/// Cursor's look at a file belongs to the turn it was made in, also when the transcript names an edit of
/// that file which no hook told in the turn after it.
#[test]
fn c32_a_look_of_another_turn_is_not_the_edit_that_failed() {
    let mut chat = Chat::new(USUAL);
    chat.clock += 10;
    // At the time of the instruction, so that the next turn cannot have begun before it.
    chat.hook("beforeSubmitPrompt", json!({"prompt": FIRST}), vec![]);
    let (id, path) = (chat.id(), chat.file());
    chat.looks_at(&id, &path);
    chat.line(user(FIRST));
    chat.line(agent(&[text(BEGIN)]));
    chat.how.hooks = false;
    chat.says(SECOND);
    let none = json!({"path": path, "old_string": "Sun: never", "new_string": "Sun: rest"});
    chat.line(agent(&[tool("StrReplace", none)]));
    let count = |kind: &str| {
        chat.rig
            .count(&format!("SELECT count(*) FROM events WHERE kind='{kind}'"))
    };
    assert_eq!((count("read"), count("edit"), count("tool")), (1, 1, 0));
    assert_eq!(chat.rig.count("SELECT failures FROM sessions"), 0);
}
