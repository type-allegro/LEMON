//! C18: a Cursor turn is one episode however long it took and however late its transcript comes
//! (docs/extension.md sections 3.3 and 11.4). Cursor's app writes the whole transcript when the
//! turn ends, its lines carry no time, and the reader gives every line the time of the file; the
//! hooks report the same turn as it runs. An instruction of the transcript is the oldest prompt of
//! the session with the same text that no transcript line took yet, and the calls and texts after
//! it belong to the episode of that prompt. Synthetic documents and lines (person@example.invalid).
use super::support::*;
use lemon_host::{
    journal::{SpoolDoc, SpoolFile},
    transcript::Transcripts,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, UNIX_EPOCH},
};

const CONVERSATION: &str = "c0ffee00-0000-4000-8000-000000000017";
const PROMPT: &str = "Add a one-line comment at the top of src/money.js and run npm test.";
const FINAL: &str = "I added the comment and ran npm test.";
const BEFORE: &str = "export const round = (n) => n;\n";
const AFTER: &str = "// Rounds.\nexport const round = (n) => n;\n";
const TWICE: &str = "// Rounds.\n// Twice.\nexport const round = (n) => n;\n";

struct Chat {
    rig: Rig,
    t: Transcripts,
    t0: i64,
    transcript: PathBuf,
    money: PathBuf,
    lines: Vec<Value>,
    named: usize,
}

fn sha256(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn user(prompt: &str) -> Value {
    json!({"role": "user", "message": {"content": [{"type": "text",
        "text": format!("<timestamp>Monday, Dec 21, 2026</timestamp>\n<user_query>\n{prompt}\n</user_query>")}]}})
}

fn said(body: &str) -> Value {
    json!({"role": "assistant", "message": {"content": [{"type": "text", "text": body}]}})
}

fn call(name: &str, input: Value) -> Value {
    json!({"role": "assistant", "message": {"content": [
        {"type": "tool_use", "name": name, "input": input}]}})
}

fn ended() -> Value {
    json!({"type": "turn_ended", "status": "success"})
}

impl Chat {
    fn new() -> Chat {
        let rig = Rig::new();
        let money = rig.repo.join("src").join("money.js");
        fs::write(&money, BEFORE).unwrap();
        let transcript = cursor_transcript(&rig, CONVERSATION, Some(String::new()));
        Chat {
            t0: now() - 600_000,
            t: rig.transcripts(),
            rig,
            transcript,
            money,
            lines: Vec::new(),
            named: 0,
        }
    }

    fn path(&self) -> String {
        self.money.to_string_lossy().into_owned()
    }

    fn edit_line(&self, old: &str, new: &str) -> Value {
        call(
            "StrReplace",
            json!({"path": self.path(), "old_string": old, "new_string": new}),
        )
    }

    /// The lines of the one turn of most tests.
    fn turn(&self) -> Vec<Value> {
        vec![
            user(PROMPT),
            call("Read", json!({"path": self.path()})),
            said("The file rounds amounts. I'll add the comment."),
            self.edit_line("export const round", "// Rounds.\nexport const round"),
            call("Shell", json!({"command": "npm test"})),
            said(FINAL),
            ended(),
        ]
    }

    /// Adds lines to the transcript, last modified at `offset`, and reads it.
    fn write(&mut self, lines: &[Value], offset: i64) {
        self.lines.extend_from_slice(lines);
        let text: String = self.lines.iter().map(|l| format!("{l}\n")).collect();
        fs::write(&self.transcript, text).unwrap();
        fs::File::options()
            .write(true)
            .open(&self.transcript)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis((self.t0 + offset) as u64))
            .unwrap();
    }

    fn read(&self) {
        self.t.pass(&self.rig.shared, true);
    }

    fn hook(&mut self, offset: i64, name: &str, extra: Value, files: Vec<SpoolFile>) {
        let mut payload = json!({
            "conversation_id": CONVERSATION, "session_id": CONVERSATION, "model": "composer-test",
            "hook_event_name": name, "workspace_roots": [self.rig.repo],
            "user_email": "person@example.invalid", "transcript_path": self.transcript,
        });
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "cursor".to_owned(),
            phase: if name == "preToolUse" { "pre" } else { "post" }.to_owned(),
            at: self.t0 + offset,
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

    fn capture(&self, text: &str) -> SpoolFile {
        SpoolFile {
            path: self.path(),
            text: Some(text.to_owned()),
            hash: Some(sha256(text)),
            size: Some(text.len() as u64),
        }
    }

    fn start(&mut self, offset: i64) {
        self.hook(offset, "sessionStart", json!({"source": "startup"}), vec![]);
    }

    fn prompt(&mut self, offset: i64, text: &str) {
        self.hook(
            offset,
            "beforeSubmitPrompt",
            json!({"prompt": text}),
            vec![],
        );
    }

    fn read_hook(&mut self, offset: i64) {
        let input = json!({"file_path": self.path()});
        self.hook(
            offset,
            "postToolUse",
            json!({"tool_name": "Read", "tool_input": input, "tool_output": "{}"}),
            vec![],
        );
    }

    fn edit_pre(&mut self, offset: i64, before: &str) {
        let input = json!({"file_path": self.path()});
        let file = self.capture(before);
        self.hook(
            offset,
            "preToolUse",
            json!({"tool_name": "StrReplace", "tool_input": input}),
            vec![file],
        );
    }

    fn edit_post(&mut self, offset: i64, after: &str) {
        fs::write(&self.money, after).unwrap();
        let (path, file) = (self.path(), self.capture(after));
        self.hook(
            offset,
            "afterFileEdit",
            json!({"file_path": path, "edits": []}),
            vec![file],
        );
    }

    fn test_hook(&mut self, offset: i64) {
        self.hook(
            offset,
            "postToolUse",
            json!({"tool_name": "Shell", "tool_input": {"command": "npm test"},
                   "tool_output": "{\"output\":\"ok\",\"exitCode\":0}", "duration": 1200}),
            vec![],
        );
    }

    /// Every hook of the turn after its instruction, spread over 100 s.
    fn work(&mut self, from: i64) {
        self.read_hook(from + 10_000);
        self.edit_pre(from + 29_900, BEFORE);
        self.edit_post(from + 30_000, AFTER);
        self.test_hook(from + 90_000);
    }

    fn done(&mut self, offset: i64) {
        self.hook(offset, "afterAgentResponse", json!({"text": FINAL}), vec![]);
        self.hook(offset + 100, "stop", json!({"status": "completed"}), vec![]);
    }

    /// `(kind, summary, episode, at - t0)` of the session's events of `kinds`, by time.
    fn events(&self, kinds: &str) -> Vec<(String, String, Option<i64>, i64)> {
        self.rig.query(|c| {
            c.prepare(&format!(
                "SELECT kind, summary, episode, at FROM events WHERE kind IN ({kinds}) ORDER BY at, id"
            ))
            .unwrap()
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? - self.t0))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
        })
    }

    /// The kind and summary of every prompt, call and reply, in the order of the timeline.
    fn timeline(&self) -> Vec<(String, String)> {
        self.events("'prompt','read','edit','command','tool','message'")
            .into_iter()
            .map(|(kind, summary, _, _)| (kind, summary))
            .collect()
    }

    /// The newest number of the journal: where a client that read everything reads on.
    fn seq(&self) -> i64 {
        self.rig.count("SELECT value FROM meta WHERE key='seq'")
    }

    /// The summaries of the events `journal.since` returns to that client, in its order.
    fn changed_since(&self, seq: i64) -> Vec<String> {
        let workspace: String = self.rig.query(|c| {
            c.query_row(
                "SELECT workspace FROM sessions WHERE actor='cursor'",
                [],
                |r| r.get(0),
            )
            .unwrap()
        });
        let since = self
            .rig
            .shared
            .with(|j| j.since(&workspace, seq, 1000, now()))
            .unwrap();
        let since = serde_json::to_value(since).unwrap();
        since["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["summary"].as_str().unwrap().to_owned())
            .collect()
    }

    /// `(prompts, edits, commands)` of the session and of each episode, by its start.
    fn counts(&self) -> ((i64, i64, i64), Vec<(i64, i64)>) {
        self.rig.query(|c| {
            let session = c
                .query_row(
                    "SELECT prompts, edits, commands FROM sessions WHERE actor='cursor'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            let episodes = c
                .prepare("SELECT edits, commands FROM episodes ORDER BY started, id")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            (session, episodes)
        })
    }

    /// The one turn is stored once: one episode, each action in it, in its order.
    fn assert_one_turn(&self) {
        assert_eq!(
            self.counts(),
            ((1, 1, 1), vec![(1, 1)]),
            "{:#?}",
            self.timeline()
        );
        assert_eq!(
            self.timeline(),
            [
                ("prompt", format!("Prompt: {PROMPT}")),
                ("read", "Read src/money.js".to_owned()),
                (
                    "message",
                    "Replied: The file rounds amounts. I'll add the comment.".to_owned()
                ),
                ("edit", "Edited src/money.js (+1 -0)".to_owned()),
                ("command", "Ran npm test (passed)".to_owned()),
                ("message", format!("Replied: {FINAL}")),
            ]
            .map(|(kind, summary)| (kind.to_owned(), summary))
        );
        let episodes: std::collections::BTreeSet<_> = self
            .events("'prompt','read','edit','command','message'")
            .into_iter()
            .map(|(_, _, episode, _)| episode)
            .collect();
        assert_eq!(episodes.len(), 1);
        assert!(!episodes.contains(&None), "every action is in the episode");
        // The check ran after the edit, and nothing newer is unchecked.
        let view = self.view();
        assert_eq!(
            view["session"]["verification"]["state"], "passed",
            "{view:#}"
        );
        assert_eq!(view["episodes"][0]["verification"]["state"], "passed");
        assert_eq!(view["session"]["state"], "idle");
    }

    fn view(&self) -> Value {
        let id = self
            .rig
            .count("SELECT id FROM sessions WHERE actor='cursor'");
        let workspace: String = self.rig.query(|c| {
            c.query_row("SELECT workspace FROM sessions WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .unwrap()
        });
        let view = self
            .rig
            .shared
            .with(|j| j.session(&workspace, id, None, None, now()))
            .unwrap();
        serde_json::to_value(view).unwrap()
    }

    /// The file is rewritten shorter, then whole again: every line is read a second time.
    fn reread(&mut self, offset: i64) {
        let lines = std::mem::take(&mut self.lines);
        self.write(&lines[..1], offset);
        self.read();
        self.lines.clear();
        self.write(&lines, offset + 1);
        self.read();
    }
}

#[test]
fn c18_a_turn_of_100_seconds_whose_transcript_comes_at_its_end_is_stored_once() {
    let mut chat = Chat::new();
    chat.start(0);
    chat.prompt(100, PROMPT);
    chat.work(100);
    chat.done(100_000);
    let turn = chat.turn();
    chat.write(&turn, 102_000);
    chat.read();
    chat.assert_one_turn();
    chat.reread(103_000);
    chat.assert_one_turn();
}

#[test]
fn c18_the_whole_transcript_first_and_the_hooks_of_the_turn_after_it_store_it_once() {
    // The host was not running during the turn: it reads the transcript of a session it knows
    // before the spool files of the turn.
    let mut chat = Chat::new();
    chat.start(0);
    let turn = chat.turn();
    chat.write(&turn, 102_000);
    chat.read();
    chat.prompt(100, PROMPT);
    chat.work(100);
    chat.done(100_000);
    chat.assert_one_turn();
    assert_eq!(
        chat.events("'prompt'")[0].3,
        100,
        "the hook knows when it was sent"
    );
    assert_eq!(chat.events("'command'")[0].3, 90_100);
    chat.reread(103_000);
    chat.assert_one_turn();
}

#[test]
fn c18_a_transcript_that_grows_with_the_turn_stores_it_once() {
    // cursor-agent: no beforeSubmitPrompt and no reply hook, a line as each thing happens.
    let mut chat = Chat::new();
    chat.start(0);
    let turn = chat.turn();
    chat.write(&turn[..1], 200);
    chat.read();
    chat.read_hook(10_100);
    chat.write(&turn[1..3], 10_300);
    chat.read();
    chat.edit_pre(29_900, BEFORE);
    chat.write(&turn[3..4], 30_000);
    chat.read();
    chat.edit_post(30_100, AFTER);
    chat.test_hook(90_100);
    chat.write(&turn[4..], 95_000);
    chat.read();
    chat.assert_one_turn();
    chat.reread(103_000);
    chat.assert_one_turn();
}

#[test]
fn c18_what_only_the_transcript_reports_stays_once() {
    // The hooks of the read and of the command are missing.
    let mut chat = Chat::new();
    chat.start(0);
    chat.prompt(100, PROMPT);
    chat.edit_pre(29_900, BEFORE);
    chat.edit_post(30_000, AFTER);
    chat.done(100_000);
    let turn = chat.turn();
    chat.write(&turn, 102_000);
    chat.read();
    assert_eq!(chat.counts(), ((1, 1, 1), vec![(1, 1)]));
    let kinds: Vec<String> = chat.timeline().into_iter().map(|(kind, _)| kind).collect();
    assert_eq!(
        kinds,
        ["prompt", "read", "message", "edit", "command", "message"]
    );
    chat.reread(103_000);
    assert_eq!(chat.counts(), ((1, 1, 1), vec![(1, 1)]));
}

/// Only `afterFileEdit` was loaded (G8-INSTEV-1, fault 4): the edit has no turn until the
/// transcript names it.
#[test]
fn c18_an_edit_hook_without_a_turn_and_the_transcript_are_one_edit_in_both_orders() {
    for hook_first in [true, false] {
        let mut chat = Chat::new();
        chat.start(0);
        let turn = chat.turn();
        if hook_first {
            chat.edit_post(30_000, AFTER);
            chat.write(&turn, 102_000);
            chat.read();
        } else {
            chat.write(&turn, 102_000);
            chat.read();
            chat.edit_post(30_000, AFTER);
        }
        assert_eq!(
            chat.counts(),
            ((1, 1, 1), vec![(1, 1)]),
            "hook first: {hook_first}: {:#?}",
            chat.events("'prompt','edit','command'")
        );
        let events = chat.events("'prompt','edit','command'");
        let kinds: Vec<&str> = events.iter().map(|e| e.0.as_str()).collect();
        assert_eq!(
            kinds,
            ["prompt", "edit", "command"],
            "hook first: {hook_first}"
        );
        assert!(events.iter().all(|e| e.2 == events[0].2 && e.2.is_some()));
        assert_eq!(events[1].3, 30_000);
        chat.reread(103_000);
        assert_eq!(chat.counts().0, (1, 1, 1));
    }
}

/// Two events the hooks stored before the transcript named their turn move to it together, each
/// with a number of its own: a client that reads on gets both, once and in the order it knew.
#[test]
fn c18_every_event_the_hooks_stored_without_a_turn_moves_to_the_turn_of_the_transcript() {
    let mut chat = Chat::new();
    chat.start(0);
    chat.edit_post(1_000, AFTER);
    chat.edit_post(51_000, TWICE);
    let seq = chat.seq();
    let lines = [
        user(PROMPT),
        chat.edit_line("export", "// Rounds.\nexport"),
        chat.edit_line("export", "// Twice.\nexport"),
        ended(),
    ];
    chat.write(&lines, 60_000);
    chat.read();
    let events = chat.events("'prompt','edit'");
    assert_eq!(chat.counts(), ((1, 2, 0), vec![(2, 0)]), "{events:#?}");
    let times: Vec<(&str, i64)> = events.iter().map(|e| (e.0.as_str(), e.3)).collect();
    assert_eq!(times, [("prompt", 999), ("edit", 1_000), ("edit", 51_000)]);
    assert!(events.iter().all(|e| e.2 == events[0].2 && e.2.is_some()));
    let changed = chat.changed_since(seq);
    let edits: Vec<&String> = changed.iter().filter(|s| s.starts_with("Edited")).collect();
    assert_eq!(edits, [&events[1].1, &events[2].1], "{changed:#?}");
}

/// The transcript named two turns at the time of the file, and then a hook says that the second one
/// began earlier: the first makes room with everything it holds, however many events those are.
#[test]
fn c18_a_turn_makes_room_for_the_next_one_with_all_its_events() {
    let mut chat = Chat::new();
    chat.start(0);
    let lines = [
        user("Read the file and run npm test."),
        call("Read", json!({"path": chat.path()})),
        call("Shell", json!({"command": "npm test"})),
        user(PROMPT),
        chat.edit_line("export", "// Rounds.\nexport"),
        ended(),
    ];
    chat.write(&lines, 60_000);
    chat.read();
    let seq = chat.seq();
    chat.edit_post(40_000, AFTER);
    let events = chat.events("'prompt','read','command','edit'");
    let times: Vec<(&str, i64)> = events.iter().map(|e| (e.0.as_str(), e.3)).collect();
    assert_eq!(
        times,
        [
            ("prompt", 39_998),
            ("read", 39_998),
            ("command", 39_998),
            ("prompt", 39_999),
            ("edit", 40_000),
        ],
        "{events:#?}"
    );
    assert_eq!(chat.counts(), ((2, 1, 1), vec![(0, 1), (1, 0)]));
    let changed = chat.changed_since(seq);
    let moved: Vec<&String> = changed
        .iter()
        .filter(|s| s.starts_with("Read") || s.starts_with("Ran"))
        .collect();
    assert_eq!(moved, [&events[1].1, &events[2].1], "{changed:#?}");
}

#[test]
fn c18_two_real_edits_of_one_file_stay_two() {
    // Both reported by both channels.
    let mut chat = Chat::new();
    chat.start(0);
    chat.prompt(100, PROMPT);
    chat.edit_pre(900, BEFORE);
    chat.edit_post(1_000, AFTER);
    chat.edit_pre(50_900, AFTER);
    chat.edit_post(51_000, TWICE);
    let lines = [
        user(PROMPT),
        chat.edit_line("export", "// Rounds.\nexport"),
        chat.edit_line("export", "// Twice.\nexport"),
        ended(),
    ];
    chat.write(&lines, 60_000);
    chat.read();
    assert_eq!(chat.counts(), ((1, 2, 0), vec![(2, 0)]));
    // One of them reported by the transcript alone, with no turn for the other's hook.
    let mut chat = Chat::new();
    chat.start(0);
    chat.edit_post(1_000, AFTER);
    let lines = [
        user(PROMPT),
        chat.edit_line("export", "// Rounds.\nexport"),
        chat.edit_line("export", "// Twice.\nexport"),
        ended(),
    ];
    chat.write(&lines, 60_000);
    chat.read();
    assert_eq!(chat.counts(), ((1, 2, 0), vec![(2, 0)]));
}

#[test]
fn c18_the_same_text_sent_twice_is_two_episodes_each_with_its_own_calls() {
    let shell = |word: &str| call("Shell", json!({"command": format!("echo {word}")}));
    let first = [user("Go on."), shell("one"), said("One."), ended()];
    let second = [user("Go on."), shell("two"), said("Two."), ended()];
    let hooks = |chat: &mut Chat, from: i64, word: &str| {
        chat.prompt(from, "Go on.");
        chat.hook(
            from + 20_000,
            "postToolUse",
            json!({"tool_name": "Shell", "tool_input": {"command": format!("echo {word}")},
                   "tool_output": "{\"output\":\"\",\"exitCode\":0}"}),
            vec![],
        );
        chat.hook(
            from + 30_000,
            "stop",
            json!({"status": "completed"}),
            vec![],
        );
    };
    let check = |chat: &Chat, order: &str| {
        assert_eq!(chat.counts(), ((2, 0, 2), vec![(0, 1), (0, 1)]), "{order}");
        let events = chat.events("'prompt','command','message'");
        let shown: Vec<(&str, bool)> = events
            .iter()
            .map(|e| (e.1.as_str(), e.2 == events[0].2))
            .collect();
        assert_eq!(
            shown,
            [
                ("Prompt: Go on.", true),
                ("Ran echo one", true),
                ("Replied: One.", true),
                ("Prompt: Go on.", false),
                ("Ran echo two", false),
                ("Replied: Two.", false),
            ],
            "{order}"
        );
    };
    // The transcript of each turn comes at its end.
    let mut chat = Chat::new();
    chat.start(0);
    hooks(&mut chat, 100, "one");
    chat.write(&first, 31_000);
    chat.read();
    hooks(&mut chat, 100_100, "two");
    chat.write(&second, 131_000);
    chat.read();
    check(&chat, "turn by turn");
    // Both turns are over when the host reads the transcript for the first time.
    let mut chat = Chat::new();
    chat.start(0);
    hooks(&mut chat, 100, "one");
    hooks(&mut chat, 100_100, "two");
    chat.write(&first, 31_000);
    chat.write(&second, 131_000);
    chat.read();
    check(&chat, "both at once");
    // The second instruction is sent before the lines of the first turn are read.
    let mut chat = Chat::new();
    chat.start(0);
    hooks(&mut chat, 100, "one");
    chat.prompt(31_500, "Go on.");
    chat.write(&first, 31_000);
    chat.read();
    assert_eq!(chat.counts(), ((2, 0, 1), vec![(0, 1), (0, 0)]));
    let state = chat.view()["session"]["state"].clone();
    assert_eq!(
        state, "running",
        "the end of the first turn does not end the second"
    );
    // And no hook at all: the transcript alone.
    let mut chat = Chat::new();
    chat.start(0);
    chat.write(&first, 31_000);
    chat.write(&second, 131_000);
    chat.read();
    check(&chat, "the transcript alone");
}

#[test]
fn c18_turns_from_before_connect_come_before_the_first_recorded_one() {
    // LEMON's hooks were connected in the middle of a chat: the transcript holds two older turns,
    // one with the same text as the recorded one.
    let mut chat = Chat::new();
    chat.prompt(100, "Go on.");
    chat.hook(
        20_000,
        "postToolUse",
        json!({"tool_name": "Shell", "tool_input": {"command": "echo three"},
               "tool_output": "{\"output\":\"\",\"exitCode\":0}"}),
        vec![],
    );
    let shell = |word: &str| call("Shell", json!({"command": format!("echo {word}")}));
    chat.write(
        &[
            user("Start."),
            shell("one"),
            ended(),
            user("Go on."),
            shell("two"),
            ended(),
            user("Go on."),
            shell("three"),
            ended(),
        ],
        31_000,
    );
    chat.read();
    let shown: Vec<String> = chat.timeline().into_iter().map(|(_, s)| s).collect();
    assert_eq!(
        shown,
        [
            "Prompt: Start.",
            "Ran echo one",
            "Prompt: Go on.",
            "Ran echo two",
            "Prompt: Go on.",
            "Ran echo three",
        ]
    );
    assert_eq!(chat.counts(), ((3, 0, 3), vec![(0, 1), (0, 1), (0, 1)]));
}

#[test]
fn c18_the_transcript_of_a_session_is_found_at_once_after_a_hook_event() {
    // The app writes the file when the turn ends: nothing is there when the host looks first.
    let mut chat = Chat::new();
    fs::remove_file(&chat.transcript).unwrap();
    chat.start(0);
    chat.prompt(100, PROMPT);
    chat.t.pass(&chat.rig.shared, false);
    let turn = chat.turn();
    chat.write(&turn, 102_000);
    chat.done(100_000);
    // Not forced: the next look for new transcripts is 5 s away.
    chat.t.pass(&chat.rig.shared, false);
    assert_eq!(
        chat.rig
            .count("SELECT COUNT(*) FROM events WHERE kind='edit'"),
        1,
        "the transcript was not read"
    );
}

/// The transcript names an MCP call `CallDynamicTool`, the hook names it `MCP:<tool>`.
#[test]
fn c18_an_mcp_call_is_one_event_under_both_of_its_names_in_both_orders() {
    let dynamic = |tool: &str, arguments: Value| {
        call(
            "CallDynamicTool",
            json!({"namespace": "lemon", "toolName": tool, "arguments": arguments}),
        )
    };
    let lines = [
        user(PROMPT),
        call("GetDynamicTools", json!({"namespace": "lemon"})),
        dynamic("why_line", json!({"path": "src/money.js", "line": 1})),
        dynamic("get_decisions", json!({})),
        dynamic("why_line", json!({"path": "src/money.js", "line": 2})),
        ended(),
    ];
    let hooks = |chat: &mut Chat| {
        chat.prompt(100, PROMPT);
        for (at, name, input) in [
            (1_000, "GetDynamicTools", json!({"namespace": "lemon"})),
            (
                2_000,
                "MCP:why_line",
                json!({"path": "src/money.js", "line": 1}),
            ),
            (3_000, "MCP:get_decisions", json!({})),
            (
                4_000,
                "MCP:why_line",
                json!({"path": "src/money.js", "line": 2}),
            ),
        ] {
            chat.hook(
                at,
                "postToolUse",
                json!({"tool_name": name, "tool_input": input, "tool_output": "{}"}),
                vec![],
            );
        }
    };
    for hooks_first in [true, false] {
        let mut chat = Chat::new();
        chat.start(0);
        if hooks_first {
            hooks(&mut chat);
        }
        chat.write(&lines, 9_000);
        chat.read();
        if !hooks_first {
            hooks(&mut chat);
        }
        let tools: Vec<(String, String, i64)> = chat.rig.query(|c| {
            c.prepare("SELECT detail, summary, at FROM events WHERE kind='tool' ORDER BY at, id")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        });
        let shown: Vec<(String, Value, i64)> = tools
            .iter()
            .map(|(detail, _, at)| {
                let detail: Value = serde_json::from_str(detail).unwrap();
                (
                    detail["name"].as_str().unwrap().to_owned(),
                    detail["input"].clone(),
                    at - chat.t0,
                )
            })
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "MCP:why_line".to_owned(),
                    json!({"path": "src/money.js", "line": 1}),
                    2_000
                ),
                ("MCP:get_decisions".to_owned(), json!({}), 3_000),
                (
                    "MCP:why_line".to_owned(),
                    json!({"path": "src/money.js", "line": 2}),
                    4_000
                ),
            ],
            "hooks first: {hooks_first}"
        );
    }
}

/// Two calls that read one file are two events in every order the two channels can tell them in.
#[test]
fn c18_two_plain_reads_of_one_file_stay_two_whichever_channel_comes_first() {
    // `h` is the next hook, `t` the next line of the transcript with a pass of the reader.
    for order in ["hhtt", "tthh", "htht", "thth", "htth", "thht"] {
        let mut chat = Chat::new();
        chat.start(0);
        chat.prompt(100, PROMPT);
        chat.write(&[user(PROMPT)], 200);
        chat.read();
        let input = json!({"path": chat.path()});
        for (i, by) in order.chars().enumerate() {
            let at = 1_000 * (i64::try_from(i).unwrap() + 1);
            if by == 'h' {
                chat.hook(
                    at,
                    "postToolUse",
                    json!({"tool_name": "Read", "tool_input": input, "tool_output": "{}"}),
                    vec![],
                );
            } else {
                chat.write(&[call("Read", input.clone())], at);
                chat.read();
            }
        }
        // The whole file read once more, as after a restart of the host, adds none.
        chat.reread(9_000);
        let reads = chat.events("'read'");
        assert_eq!(reads.len(), 2, "{order}: {reads:#?}");
    }
}
