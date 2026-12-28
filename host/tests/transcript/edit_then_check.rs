//! The order of an edit and a check that one message asks for (docs/extension.md section 3.3).
//! Claude Code writes every tool call of a message to the transcript before it runs the first, so
//! the line of a command says nothing about its time: it runs once the edits before it are done.
//! Synthetic transcript lines and hook documents.
use super::support::*;
use lemonade_host::{
    journal::{SpoolDoc, SpoolFile},
    standin::iso,
    transcript::Transcripts,
};
use serde_json::{Value, json};
use std::{fs, io::Write, path::PathBuf};

const AGENT: &str = "c1a0de00-0000-4000-8000-000000000036";
const BEFORE: &str = "export const rate = 1;\n";
const AFTER: &str = "export const rate = 2;\n";

/// One turn of an observed session, whose transcript grows line by line.
struct Turn {
    rig: Rig,
    t: Transcripts,
    file: PathBuf,
    base: i64,
}

impl Turn {
    fn new() -> Turn {
        let rig = Rig::new();
        let file = rig.claude_file(AGENT);
        fs::write(&file, "").unwrap();
        fs::write(rig.repo.join("src/rate.js"), BEFORE).unwrap();
        let t = rig.transcripts();
        let turn = Turn {
            rig,
            t,
            file,
            base: (now() / 1000) * 1000 - 600_000,
        };
        turn.hook(0, "SessionStart", json!({"source": "startup"}), vec![]);
        turn.hook(100, "UserPromptSubmit", json!({"prompt": "Go on"}), vec![]);
        turn.line(
            100,
            json!({"type": "user", "message": {"role": "user", "content": "Go on"}}),
        );
        turn.pass();
        turn
    }

    fn path(&self, rel: &str) -> String {
        self.rig.repo.join(rel).to_string_lossy().into_owned()
    }

    fn line(&self, offset: i64, mut value: Value) {
        value["timestamp"] = json!(iso(self.base + offset));
        value["sessionId"] = json!(AGENT);
        value["cwd"] = json!(self.rig.repo);
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&self.file)
            .unwrap();
        writeln!(file, "{value}").unwrap();
    }

    /// A tool call of the message `id`: one line for each, as Claude Code writes them.
    fn call(&self, offset: i64, id: &str, call: &str, name: &str, input: &Value) {
        self.line(
            offset,
            json!({"type": "assistant", "message": {"id": id, "role": "assistant",
                "model": "claude-sonnet-5-6",
                "content": [{"type": "tool_use", "id": call, "name": name, "input": input}]}}),
        );
    }

    fn edit(&self, offset: i64, id: &str, call: &str) {
        self.call(offset, id, call, "Edit", &self.edit_input());
    }

    fn bash(&self, offset: i64, id: &str, call: &str, command: &str) {
        self.call(offset, id, call, "Bash", &json!({"command": command}));
    }

    fn result(&self, offset: i64, call: &str, content: &str, error: bool) {
        self.line(
            offset,
            json!({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": call, "content": content, "is_error": error}]}}),
        );
    }

    fn edit_input(&self) -> Value {
        json!({"file_path": self.path("src/rate.js"), "old_string": "= 1", "new_string": "= 2"})
    }

    fn hook(&self, offset: i64, name: &str, extra: Value, files: Vec<SpoolFile>) {
        let mut payload = json!({
            "session_id": AGENT, "hook_event_name": name, "cwd": self.rig.repo,
            "transcript_path": self.file, "permission_mode": "default",
        });
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: if name == "PreToolUse" { "pre" } else { "post" }.to_owned(),
            at: self.base + offset,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files,
        };
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn pass(&self) {
        self.t.pass(&self.rig.shared, true);
    }

    /// The edits and commands in the order the rules read them, each with its offset.
    fn order(&self) -> Vec<(String, i64)> {
        self.rig.query(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT kind, COALESCE(json_extract(detail, '$.command'), files), at FROM events
                     WHERE kind IN ('edit', 'command', 'tool') ORDER BY id",
                )
                .unwrap();
            stmt.query_map([], |r| {
                let (kind, what, at): (String, String, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
                let what = if kind == "command" { what } else { kind };
                Ok((what, at - self.base))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
        })
    }

    /// What the session's record says: its checks and the command it runs now.
    fn session(&self) -> (String, Value) {
        let shown = self
            .rig
            .shared
            .with(|j| {
                let id = j
                    .db_for_tests()
                    .query_row("SELECT id FROM sessions", [], |r| r.get::<_, i64>(0))
                    .unwrap();
                j.session_show(id, now())
            })
            .unwrap();
        let session = &shown["session"];
        (
            session["verification"]["state"]
                .as_str()
                .unwrap()
                .to_owned(),
            session["now"]["command"].clone(),
        )
    }

    fn state(&self) -> String {
        self.rig.query(|c| {
            c.query_row("SELECT state FROM sessions", [], |r| r.get(0))
                .unwrap()
        })
    }

    fn texts(&self) -> Vec<String> {
        self.rig.query(|c| {
            let mut stmt = c.prepare("SELECT text FROM steps ORDER BY id").unwrap();
            stmt.query_map([], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        })
    }

    fn ends(&self) {
        self.line(
            6000,
            json!({"type": "assistant", "message": {"id": "msg_end", "role": "assistant",
                "model": "claude-sonnet-5-6",
                "content": [{"type": "text", "text": "The rate is 2 and the tests pass."}]}}),
        );
        self.hook(
            6100,
            "Stop",
            json!({"last_assistant_message": "The rate is 2 and the tests pass."}),
            vec![],
        );
        self.pass();
    }
}

fn owned(list: &[(&str, i64)]) -> Vec<(String, i64)> {
    list.iter()
        .map(|(what, at)| ((*what).to_owned(), *at))
        .collect()
}

#[test]
fn a_check_of_the_same_message_comes_after_the_edit_and_verifies_it() {
    let turn = Turn::new();
    turn.edit(1000, "msg_1", "toolu_e");
    turn.bash(1300, "msg_1", "toolu_b", "node --test");
    turn.pass();
    // The edit runs, or waits for the person: the command has not begun.
    assert_eq!(turn.order(), []);
    assert_eq!(turn.session().1, Value::Null);

    turn.result(1600, "toolu_e", "ok", false);
    turn.pass();
    assert_eq!(
        turn.order(),
        owned(&[("edit", 1600), ("node --test", 1600)])
    );
    assert_eq!(turn.session().1, "node --test");

    turn.result(2800, "toolu_b", "pass 2", false);
    turn.pass();
    turn.ends();
    assert_eq!(
        turn.order(),
        owned(&[("edit", 1600), ("node --test", 1600)])
    );
    assert_eq!(turn.session(), ("passed".to_owned(), Value::Null));
    let texts = turn.texts();
    assert!(texts.iter().any(|t| t == "node --test passed"), "{texts:?}");
    assert!(
        !texts.iter().any(|t| t.contains("Not verified")),
        "{texts:?}"
    );
}

#[test]
fn every_edit_before_the_command_counts_and_none_after_it() {
    let turn = Turn::new();
    turn.bash(1000, "msg_1", "toolu_1", "npm test");
    turn.edit(1100, "msg_1", "toolu_2");
    turn.edit(1200, "msg_1", "toolu_3");
    turn.bash(1300, "msg_1", "toolu_4", "node --test");
    turn.pass();
    assert_eq!(turn.order(), owned(&[("npm test", 1000)]));
    turn.result(2000, "toolu_1", "pass", false);
    turn.result(2100, "toolu_2", "ok", false);
    turn.pass();
    assert_eq!(turn.order(), owned(&[("npm test", 1000), ("edit", 2100)]));
    turn.result(2200, "toolu_3", "ok", false);
    turn.pass();
    assert_eq!(
        turn.order(),
        owned(&[
            ("npm test", 1000),
            ("edit", 2100),
            ("edit", 2200),
            ("node --test", 2200)
        ])
    );
}

#[test]
fn a_command_runs_after_an_edit_that_was_refused_or_failed() {
    for content in [
        "String to replace not found in file.",
        "The user doesn't want to proceed.",
    ] {
        let turn = Turn::new();
        turn.edit(1000, "msg_1", "toolu_e");
        turn.bash(1300, "msg_1", "toolu_b", "node --test");
        turn.pass();
        turn.result(1600, "toolu_e", content, true);
        turn.pass();
        assert_eq!(
            turn.order(),
            owned(&[("tool", 1600), ("node --test", 1600)]),
            "{content}"
        );
    }
}

#[test]
fn hooks_that_came_first_keep_their_events_and_order() {
    let turn = Turn::new();
    let edit =
        json!({"tool_name": "Edit", "tool_input": turn.edit_input(), "tool_use_id": "toolu_e"});
    let capture = |text: &str| SpoolFile {
        path: turn.path("src/rate.js"),
        text: Some(text.to_owned()),
        hash: None,
        size: Some(text.len() as u64),
    };
    turn.hook(1100, "PreToolUse", edit.clone(), vec![capture(BEFORE)]);
    let mut post = edit;
    post["tool_response"] = json!({"filePath": turn.path("src/rate.js")});
    turn.hook(1590, "PostToolUse", post, vec![capture(AFTER)]);
    let bash = json!({"tool_name": "Bash", "tool_input": {"command": "node --test"}, "tool_use_id": "toolu_b"});
    turn.hook(1700, "PreToolUse", bash.clone(), vec![]);
    let mut post = bash;
    post["tool_response"] = json!({"stdout": "pass 2", "stderr": "", "interrupted": false});
    turn.hook(2790, "PostToolUse", post, vec![]);
    turn.edit(1000, "msg_1", "toolu_e");
    turn.bash(1300, "msg_1", "toolu_b", "node --test");
    turn.result(1600, "toolu_e", "ok", false);
    turn.result(2800, "toolu_b", "pass 2", false);
    turn.pass();
    turn.ends();
    assert_eq!(
        turn.order(),
        owned(&[("edit", 1590), ("node --test", 2790)])
    );
    assert_eq!(turn.session().0, "passed");
}

#[test]
fn an_interrupted_turn_loses_no_command() {
    // Claude Code answers every call of an interrupted turn: the command ends with its own result.
    let turn = Turn::new();
    turn.edit(1000, "msg_1", "toolu_e");
    turn.bash(1300, "msg_1", "toolu_b", "node --test");
    turn.pass();
    turn.result(
        1600,
        "toolu_b",
        "The user doesn't want to take this action right now.",
        true,
    );
    turn.pass();
    assert_eq!(turn.order(), owned(&[("node --test", 1600)]));

    // A turn whose calls have no result: the next prompt ends it, and the command is of that turn.
    let turn = Turn::new();
    turn.edit(1000, "msg_1", "toolu_e");
    turn.bash(1300, "msg_1", "toolu_b", "node --test");
    turn.pass();
    turn.hook(
        5000,
        "UserPromptSubmit",
        json!({"prompt": "Try again"}),
        vec![],
    );
    turn.line(
        5010,
        json!({"type": "user", "message": {"role": "user", "content": "Try again"}}),
    );
    turn.pass();
    assert_eq!(turn.order(), owned(&[("node --test", 1300)]));
    let episode: i64 = turn.rig.count(
        "SELECT e.number FROM events v JOIN episodes e ON e.id=v.episode WHERE v.kind='command'",
    );
    assert_eq!(episode, 1);
}

#[test]
fn a_session_that_ends_keeps_the_command_it_never_reached() {
    let turn = Turn::new();
    turn.edit(1000, "msg_1", "toolu_e");
    turn.bash(1300, "msg_1", "toolu_b", "node --test");
    turn.pass();
    assert_eq!(turn.order(), []);
    // The terminal closes while the edit waits for the person. The transcript gains no line.
    turn.hook(9000, "SessionEnd", json!({"reason": "other"}), vec![]);
    // A new `Transcripts` looks at the sessions at once, where a running one does every 5 s.
    let t = turn.rig.transcripts();
    t.pass(&turn.rig.shared, true);
    t.pass(&turn.rig.shared, true);
    assert_eq!(turn.order(), owned(&[("node --test", 1300)]));
    assert_eq!(turn.state(), "ended");
}

#[test]
fn a_host_that_restarts_reads_the_held_calls_again() {
    let mut turn = Turn::new();
    turn.edit(1000, "msg_1", "toolu_e");
    turn.pass();
    turn.bash(1300, "msg_1", "toolu_b", "node --test");
    turn.pass();
    assert_eq!(turn.order(), []);
    turn.t = turn.rig.transcripts();
    turn.pass();
    assert_eq!(turn.order(), []);
    turn.result(1600, "toolu_e", "ok", false);
    turn.result(2800, "toolu_b", "pass 2", false);
    turn.pass();
    turn.ends();
    assert_eq!(
        turn.order(),
        owned(&[("edit", 1600), ("node --test", 1600)])
    );
    assert_eq!(turn.session().0, "passed");
}

/// The journal cannot be written for a while: the lines since the edit was asked for are read
/// again, by a reader that has read them. `events` fails before anything of a pass is stored,
/// `transcripts` once everything is.
#[test]
fn lines_read_again_after_an_error_of_the_journal_tell_each_call_once() {
    for table in ["events", "transcripts"] {
        let turn = Turn::new();
        let refuse = |on: bool| {
            let sql = if on {
                format!(
                    "CREATE TRIGGER full BEFORE INSERT ON {table}
                     BEGIN SELECT RAISE(ABORT, 'disk full'); END"
                )
            } else {
                "DROP TRIGGER full".to_owned()
            };
            turn.rig.query(|c| c.execute_batch(&sql).unwrap());
        };
        turn.edit(1000, "msg_1", "toolu_e");
        turn.pass();
        refuse(true);
        turn.bash(1300, "msg_1", "toolu_b", "node --test");
        turn.pass();
        turn.result(1600, "toolu_e", "ok", false);
        turn.pass();
        turn.pass();
        refuse(false);
        turn.pass();
        let once = owned(&[("edit", 1600), ("node --test", 1600)]);
        assert_eq!(turn.order(), once, "{table}");
        turn.result(2800, "toolu_b", "pass 2", false);
        turn.pass();
        turn.ends();
        assert_eq!(turn.order(), once, "{table}");
        assert_eq!(turn.session().0, "passed", "{table}");
    }
}

#[test]
fn a_subagents_message_holds_only_its_own_command() {
    let turn = Turn::new();
    let side = |offset: i64, id: &str, call: &str, name: &str, input: &Value| {
        turn.line(
            offset,
            json!({"type": "assistant", "isSidechain": true, "agentId": "a7",
                "message": {"id": id, "role": "assistant", "model": "claude-haiku-5-5",
                "content": [{"type": "tool_use", "id": call, "name": name, "input": input}]}}),
        );
    };
    side(1000, "msg_s", "toolu_se", "Edit", &turn.edit_input());
    side(
        1100,
        "msg_s",
        "toolu_sb",
        "Bash",
        &json!({"command": "npm test"}),
    );
    turn.bash(1200, "msg_1", "toolu_b", "node --test");
    turn.pass();
    assert_eq!(turn.order(), owned(&[("node --test", 1200)]));
    turn.result(1600, "toolu_se", "ok", false);
    turn.pass();
    assert_eq!(
        turn.order(),
        owned(&[("node --test", 1200), ("edit", 1600), ("npm test", 1600)])
    );
}

#[test]
fn an_import_reads_the_same_order_and_keeps_a_command_without_a_result() {
    let rig = Rig::new();
    let file = rig.claude_file(AGENT);
    let edit = json!({"file_path": rig.repo.join("src/rate.js"), "old_string": "= 1", "new_string": "= 2"});
    let used = |n: i64, id: &str, call: &str, name: &str, input: Value| {
        json!({"type": "assistant", "timestamp": ts(n), "message": {"id": id, "role": "assistant",
            "model": "claude-sonnet-5-6",
            "content": [{"type": "tool_use", "id": call, "name": name, "input": input}]}})
    };
    let lines = [
        json!({"type": "user", "timestamp": ts(0), "sessionId": AGENT, "cwd": rig.repo,
               "message": {"role": "user", "content": "Go on"}}),
        used(1, "msg_1", "toolu_e", "Edit", edit.clone()),
        used(
            2,
            "msg_1",
            "toolu_b",
            "Bash",
            json!({"command": "node --test"}),
        ),
        json!({"type": "user", "timestamp": ts(4), "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_e", "content": "ok"}]}}),
        json!({"type": "user", "timestamp": ts(6), "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_b", "content": "pass 2"}]}}),
        used(8, "msg_2", "toolu_e2", "Edit", edit),
        used(
            9,
            "msg_2",
            "toolu_b2",
            "Bash",
            json!({"command": "npm test"}),
        ),
    ];
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    fs::write(&file, text).unwrap();
    let t = rig.transcripts();
    rig.rpc(
        &t,
        "transcript.import",
        json!({"workspace": rig.workspace, "path": file.to_string_lossy(), "change": "i-1"}),
    )
    .unwrap();
    let order: Vec<String> = rig.query(|c| {
        let mut stmt = c
            .prepare(
                "SELECT COALESCE(json_extract(detail, '$.command'), kind) FROM events
                 WHERE kind IN ('edit', 'command') ORDER BY id",
            )
            .unwrap();
        stmt.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    });
    assert_eq!(order, ["edit", "node --test", "npm test"]);
}

/// Codex and Cursor do not have this order to mend: a rollout names a call when it ended, and a
/// Cursor transcript has no results, so its reader stores an edit where the line names it.
#[test]
fn codex_and_cursor_tell_an_edit_and_its_check_in_order() {
    let order = |rig: &Rig| -> Vec<String> {
        rig.query(|c| {
            let mut stmt = c
                .prepare("SELECT kind FROM events WHERE kind IN ('edit', 'command') ORDER BY id")
                .unwrap();
            stmt.query_map([], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        })
    };
    // The recorded rollout: a command, an edit of two files, and three commands after them.
    let rig = Rig::new();
    let (path, thread) = codex_rollout(&rig);
    let text = fs::read_to_string(&path).unwrap();
    let ended: Vec<&str> = text
        .lines()
        .filter(|l| l.contains("item_completed"))
        .filter_map(|l| {
            if l.contains("\"FileChange\"") {
                Some("edit")
            } else {
                l.contains("\"CommandExecution\"").then_some("command")
            }
        })
        .collect();
    assert_eq!(ended[..3], ["command", "edit", "command"]);
    rig.session("codex", &thread);
    rig.transcripts().pass(&rig.shared, true);
    let stored = order(&rig);
    assert_eq!(stored[..4], ["command", "edit", "edit", "command"]);

    // One Cursor message with both calls.
    let rig = Rig::new();
    let chat = "c0ffee00-0000-4000-8000-000000000036";
    fs::write(rig.repo.join("src/rate.js"), AFTER).unwrap();
    let both = json!({"role": "assistant", "message": {"content": [
        {"type": "tool_use", "name": "StrReplace", "input": {"path": rig.repo.join("src/rate.js"),
            "old_string": "= 1", "new_string": "= 2"}},
        {"type": "tool_use", "name": "Shell", "input": {"command": "node --test"}}]}});
    let asked = json!({"role": "user", "message": {"content": [
        {"type": "text", "text": "<user_query>\nGo on\n</user_query>"}]}});
    cursor_transcript(&rig, chat, Some(format!("{asked}\n{both}\n")));
    rig.session("cursor", chat);
    rig.transcripts().pass(&rig.shared, true);
    assert_eq!(order(&rig), ["edit", "command"]);
}
