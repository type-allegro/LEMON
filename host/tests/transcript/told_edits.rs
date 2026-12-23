//! An edit that only a transcript told, then a command (docs/extension.md section 4.8). Without
//! hooks (loaded late, not trusted in Codex) an `Edit` or an `apply_patch` is stored with its patch
//! and no version, so the scan after the next command finds the file changed. When the edits of the
//! turn are the whole difference the scan gives them the file and stores no change of the command.
//! Synthetic transcripts of a session whose only hook is its start, in real git repositories.
use super::support::*;
use lemon_host::{journal::SpoolDoc, standin::iso};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    time::{Duration, UNIX_EPOCH},
};

const CLAUDE: &str = "claude-code";
const CODEX: &str = "codex";
const AGENT: &str = "01a28553-0000-7000-8000-0000000048ed";
const REL: &str = "src/money.js";
const HEAD: &str = "// Money helpers\nexport const round = (n) => Math.round(n * 100) / 100;\nexport const sum = (list) => list.reduce((a, b) => a + b, 0);\n";

fn sha256(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// One session of `tool` and what its transcript says so far.
struct Told {
    rig: Rig,
    tool: &'static str,
    file: PathBuf,
    base: i64,
    lines: Vec<Value>,
}

impl Told {
    fn new(tool: &'static str) -> Told {
        Told::over(tool, HEAD)
    }

    fn over(tool: &'static str, head: &str) -> Told {
        let rig = Rig::new();
        fs::write(rig.repo.join(REL), head).unwrap();
        for args in [
            &["init", "-q"][..],
            &["config", "core.autocrlf", "false"],
            &["add", "-A"],
            &["commit", "-q", "-m", "Base"],
        ] {
            let status = Command::new("git")
                .arg("-C")
                .arg(&rig.repo)
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_SYSTEM", "/dev/null")
                .env("GIT_AUTHOR_NAME", "Person")
                .env("GIT_AUTHOR_EMAIL", "person@example.invalid")
                .env("GIT_COMMITTER_NAME", "Person")
                .env("GIT_COMMITTER_EMAIL", "person@example.invalid")
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        }
        let file = if tool == CLAUDE {
            rig.claude_file(AGENT)
        } else {
            let dir = rig.env.codex_home.join("sessions/2026/12/22");
            fs::create_dir_all(&dir).unwrap();
            dir.join(format!("rollout-2026-12-22T09-00-00-{AGENT}.jsonl"))
        };
        fs::write(&file, "").unwrap();
        let base = (now() / 1000) * 1000 - 600_000;
        let mut told = Told {
            rig,
            tool,
            file,
            base,
            lines: Vec::new(),
        };
        // The start is the one hook that ran.
        let doc = SpoolDoc {
            v: 1,
            source: tool.to_owned(),
            phase: "post".to_owned(),
            at: base,
            cwd: told.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload: json!({"session_id": AGENT, "hook_event_name": "SessionStart",
                "source": "startup", "cwd": told.rig.repo, "transcript_path": told.file}),
            files: vec![],
        };
        told.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
        if tool == CODEX {
            told.lines.push(
                json!({"timestamp": iso(base), "type": "session_meta", "payload": {
                "id": AGENT, "cwd": told.rig.repo, "cli_version": "0.177.4"}}),
            );
        }
        told
    }

    fn path(&self) -> String {
        self.rig.repo.join(REL).to_string_lossy().into_owned()
    }

    fn disk(&self) -> String {
        fs::read_to_string(self.rig.repo.join(REL)).unwrap()
    }

    /// The file as something wrote it at `offset`.
    fn put(&self, text: &str, offset: i64) {
        let path = self.rig.repo.join(REL);
        fs::write(&path, text).unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis((self.base + offset) as u64))
            .unwrap();
    }

    fn item(&mut self, offset: i64, item: Value) {
        self.lines.push(
            json!({"timestamp": iso(self.base + offset), "type": "event_msg",
            "payload": {"type": "item_completed", "thread_id": AGENT, "turn_id": "turn-1",
                "item": item, "completed_at_ms": self.base + offset}}),
        );
    }

    fn line(&mut self, offset: i64, kind: &str, message: Value) {
        let n = self.lines.len();
        self.lines.push(
            json!({"type": kind, "uuid": format!("u{n}"), "sessionId": AGENT,
            "timestamp": iso(self.base + offset), "cwd": self.rig.repo, "message": message}),
        );
    }

    fn call(&mut self, offset: i64, name: &str, input: Value, result: Value) {
        let n = self.lines.len();
        self.line(
            offset,
            "assistant",
            json!({"id": format!("msg_{n}"), "role": "assistant", "model": "claude-opus-5-6",
                "content": [{"type": "tool_use", "id": format!("toolu_{n}"), "name": name,
                    "input": input}],
                "usage": {"input_tokens": 1, "output_tokens": 1}}),
        );
        self.line(
            offset + 100,
            "user",
            json!({"role": "user", "content": [{"type": "tool_result",
                "tool_use_id": format!("toolu_{n}"), "content": result}]}),
        );
    }

    fn prompt(&mut self, offset: i64, text: &str) {
        if self.tool == CLAUDE {
            self.line(offset, "user", json!({"role": "user", "content": text}));
        } else {
            let n = self.lines.len();
            self.item(
                offset,
                json!({"type": "UserMessage", "id": format!("item-{n}"),
                    "content": [{"type": "text", "text": text, "text_elements": []}]}),
            );
        }
    }

    /// The agent replaces `old` by `new`: Claude Code's `Edit` names the two texts, a Codex
    /// `apply_patch` the unified diff.
    fn edit(&mut self, offset: i64, old: &str, new: &str) {
        let before = self.disk();
        assert_eq!(
            before.matches(old).count(),
            1,
            "{old:?} is in the file once"
        );
        let after = before.replace(old, new);
        self.put(&after, offset);
        self.tell_edit(offset, old, new, &before, &after);
    }

    fn tell_edit(&mut self, offset: i64, old: &str, new: &str, before: &str, after: &str) {
        let path = self.path();
        if self.tool == CLAUDE {
            self.call(
                offset,
                "Edit",
                json!({"file_path": path, "old_string": old, "new_string": new}),
                json!("ok"),
            );
        } else {
            let n = self.lines.len();
            let diff = similar::TextDiff::from_lines(before, after)
                .unified_diff()
                .to_string();
            self.item(
                offset,
                json!({"type": "FileChange", "id": format!("item-{n}"), "status": "completed",
                    "changes": {path: {"type": "update", "unified_diff": diff,
                        "move_path": null}}}),
            );
        }
    }

    /// A command that ran for a tenth of a second.
    fn command(&mut self, offset: i64, command: &str) {
        if self.tool == CLAUDE {
            self.call(offset, "Bash", json!({"command": command}), json!("done"));
        } else {
            let n = self.lines.len();
            let cwd = format!("file://{}", self.rig.repo.to_string_lossy());
            self.item(
                offset + 100,
                json!({"type": "CommandExecution", "id": format!("item-{n}"),
                    "command": ["/bin/sh", "-lc", command], "cwd": cwd,
                    "parsed_cmd": [{"type": "unknown", "cmd": command}],
                    "status": "completed", "aggregated_output": "done\n", "exit_code": 0,
                    "duration": {"secs": 0, "nanos": 100_000_000}}),
            );
        }
    }

    /// Reads the transcript, then runs the scans of its commands.
    fn scan(&self) -> usize {
        let text: String = self.lines.iter().map(|l| format!("{l}\n")).collect();
        fs::write(&self.file, text).unwrap();
        self.rig.transcripts().pass(&self.rig.shared, true);
        self.rig
            .shared
            .with(|j| Ok(j.scan_pending_now(now())))
            .unwrap()
    }

    /// `(id, summary, version)` of the edits.
    fn edits(&self) -> Vec<(i64, String, Option<i64>)> {
        self.rig.query(|c| {
            c.prepare(
                "SELECT id, summary, json_extract(detail, '$.version') FROM events
                 WHERE kind='edit' ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    fn said(&self) -> Vec<String> {
        self.edits().into_iter().map(|e| e.1).collect()
    }

    /// The stored history of the file: each version's hash and the edit that wrote it.
    fn history(&self) -> Vec<(String, Option<i64>)> {
        self.rig.query(|c| {
            c.prepare("SELECT hash, event FROM versions WHERE path=?1 ORDER BY id")
                .unwrap()
                .query_map([REL], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        })
    }

    /// The lines of the file that blame says `edit` wrote.
    fn lines_of(&self, edit: i64) -> Vec<usize> {
        let blame = self
            .rig
            .shared
            .with(|j| j.blame(&self.rig.workspace, "", REL, &self.disk()))
            .unwrap();
        blame
            .ranges
            .iter()
            .filter(|range| range.event == edit)
            .flat_map(|range| range.start..=range.end)
            .collect()
    }
}

const ROUND: &str = "Math.round(n * 100) / 100";
const FLOOR: &str = "Math.floor(n * 100) / 100";

#[test]
fn an_edit_then_a_command_that_writes_nothing_is_one_edit_with_its_version() {
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Round down");
        // The replaced text starts in the middle of a line.
        told.edit(2000, ROUND, FLOOR);
        told.command(5000, "npm test");
        assert_eq!(told.scan(), 0, "{tool}: the command changed nothing");
        let edits = told.edits();
        assert_eq!(told.said(), ["Edited src/money.js (+1 -1)"], "{tool}");
        assert_eq!(
            told.history(),
            [
                (sha256(HEAD), None),
                (sha256(&told.disk()), Some(edits[0].0))
            ],
            "{tool}: the edit's Diff and Revert have the text before and after it"
        );
        assert!(edits[0].2.is_some(), "{tool}");
        assert_eq!(told.lines_of(edits[0].0), [2], "{tool}");
        let session = told
            .rig
            .count("SELECT edits FROM sessions WHERE agent_session IS NOT NULL");
        assert_eq!(session, 1, "{tool}");
        // Another command finds nothing left to look at.
        told.command(8000, "npm run lint");
        assert_eq!(told.scan(), 0, "{tool}");
        assert_eq!(told.edits(), edits, "{tool}");
    }
}

#[test]
fn an_edit_then_a_command_that_writes_the_same_file_is_the_commands_change() {
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Round down and format");
        told.edit(2000, ROUND, FLOOR);
        told.command(5000, "npm run format");
        told.put(&(told.disk() + "// formatted by the tool\n"), 5050);
        assert_eq!(told.scan(), 1, "{tool}");
        let edits = told.edits();
        assert_eq!(
            told.said(),
            [
                "Edited src/money.js (+1 -1)",
                "Changed src/money.js (+2 \u{2212}1) by npm run format"
            ],
            "{tool}"
        );
        assert_eq!((edits[0].2, edits[1].2.is_some()), (None, true), "{tool}");
        assert_eq!(told.lines_of(edits[1].0), [2, 4], "{tool}");
    }
}

#[test]
fn a_command_that_only_moves_the_lines_an_edit_wrote_keeps_its_change() {
    // The lines are the same ones, so a count of them would not see the difference.
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Add a note, then sort");
        told.edit(2000, "// Money helpers\n", "// Money helpers\n// A note\n");
        told.command(5000, "sort -o src/money.js src/money.js");
        let mut lines: Vec<String> = told.disk().lines().map(str::to_owned).collect();
        lines.reverse();
        told.put(&(lines.join("\n") + "\n"), 5050);
        assert_eq!(told.scan(), 1, "{tool}");
        assert_eq!(told.edits()[0].2, None, "{tool}");
    }
}

#[test]
fn several_edits_that_are_the_whole_difference_each_get_their_own_version() {
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Round down, then rename");
        told.edit(2000, ROUND, FLOOR);
        let middle = told.disk();
        // The second one changes the line the first one wrote.
        told.edit(3000, "round = (n)", "floor = (n)");
        told.edit(4000, "0);\n", "0);\nexport default sum;\n");
        told.command(5000, "npm test");
        assert_eq!(told.scan(), 0, "{tool}");
        let edits = told.edits();
        assert_eq!(
            told.said(),
            [
                "Edited src/money.js (+1 -1)",
                "Edited src/money.js (+1 -1)",
                "Edited src/money.js (+1 -0)"
            ],
            "{tool}"
        );
        let history = told.history();
        assert_eq!(history.len(), 4, "{tool}: {history:?}");
        assert_eq!(history[1], (sha256(&middle), Some(edits[0].0)), "{tool}");
        assert_eq!(
            history[3],
            (sha256(&told.disk()), Some(edits[2].0)),
            "{tool}"
        );
        assert_eq!(told.lines_of(edits[1].0), [2], "{tool}");
        assert_eq!(told.lines_of(edits[2].0), [4], "{tool}");
    }
}

#[test]
fn an_edit_of_a_turn_that_ended_without_a_command_gets_its_version_in_the_next_turn() {
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Round down");
        told.edit(2000, ROUND, FLOOR);
        told.prompt(60_000, "Now test it");
        told.command(65_000, "npm test");
        assert_eq!(told.scan(), 0, "{tool}");
        let edits = told.edits();
        assert_eq!(told.said(), ["Edited src/money.js (+1 -1)"], "{tool}");
        assert_eq!(told.lines_of(edits[0].0), [2], "{tool}");
    }
}

#[test]
fn an_edit_beside_a_watcher_the_person_typed_is_not_the_watchers() {
    for tool in [CLAUDE, CODEX] {
        for rewritten in [false, true] {
            let mut told = Told::new(tool);
            told.prompt(1000, "Round down");
            told.edit(2000, ROUND, FLOOR);
            assert_eq!(told.scan(), 0, "{tool}");
            if rewritten {
                // The watcher formats the file a while after the edit.
                told.put(&(told.disk() + "// formatted\n"), 6000);
            }
            let payload = json!({"source": "terminal", "payload": {
                "root": told.rig.repo, "cwd": told.rig.repo, "command": "npm run dev",
                "confidence": "high", "exitCode": 0, "startedAt": told.base + 500,
                "endedAt": told.base + 9000, "output": "", "terminal": "zsh"}});
            lemon_host::journal::call_method(&told.rig.shared, "journal.record", &payload, now())
                .unwrap();
            assert_eq!(told.scan(), usize::from(rewritten), "{tool}");
            let edited = "Edited src/money.js (+1 -1)";
            if rewritten {
                let by = "Changed src/money.js (+2 \u{2212}1) by npm run dev";
                assert_eq!(told.said(), [edited, by], "{tool}");
                continue;
            }
            assert_eq!(told.said(), [edited], "{tool}");
            assert_eq!(told.edits()[0].2, None, "{tool}");
            // The next scan of the agent's session gives it the version.
            told.command(12_000, "npm test");
            assert_eq!(told.scan(), 0, "{tool}");
            assert_eq!(told.said(), [edited], "{tool}");
            assert!(told.edits()[0].2.is_some(), "{tool}");
        }
    }
}

#[test]
fn an_edit_that_a_save_stored_already_is_left_out() {
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Round down");
        told.edit(2000, ROUND, FLOOR);
        // The person saves the open file before the host read the transcript.
        let saved = told.disk();
        let payload = json!({"source": "vscode", "payload": {
            "root": told.rig.repo, "path": REL, "text": saved}});
        lemon_host::journal::call_method(&told.rig.shared, "journal.record", &payload, now())
            .unwrap();
        told.edit(3000, "// Money helpers", "// Helpers for money");
        told.command(5000, "npm test");
        assert_eq!(told.scan(), 0, "{tool}");
        let history = told.history();
        assert_eq!(history[1].0, sha256(&saved), "{tool}");
        assert_eq!(history.len(), 3, "{tool}");
        assert_eq!(history[2].0, sha256(&told.disk()), "{tool}");
        let last = told.edits().pop().unwrap();
        assert_eq!(last.1, "Edited src/money.js (+1 -1)", "{tool}");
        assert_eq!(history[2].1, Some(last.0), "{tool}");
        assert_eq!(told.lines_of(last.0), [1], "{tool}");
    }
}

#[test]
fn line_ends_and_a_last_line_without_one_are_kept() {
    for head in [
        "one\r\ntwo\r\nthree\r\n",
        "one\ntwo\nthree",
        "one\r\ntwo\r\nthree",
    ] {
        for tool in [CLAUDE, CODEX] {
            let mut told = Told::over(tool, head);
            told.prompt(1000, "Edit the list");
            let newline = if head.contains("\r\n") { "\r\n" } else { "\n" };
            let before = told.disk();
            let after = before.replace(
                &format!("two{newline}three"),
                &["2", "2b", "three", "four"].join(newline),
            );
            told.put(&after, 2000);
            // Claude Code names the texts with plain line breaks, whatever the file has.
            told.tell_edit(2000, "two\nthree", "2\n2b\nthree\nfour", &before, &after);
            told.command(5000, "npm test");
            assert_eq!(told.scan(), 0, "{tool} {head:?}");
            assert_eq!(told.edits().len(), 1, "{tool} {head:?}");
            assert_eq!(told.history().last().unwrap().0, sha256(&after));
        }
    }
}

#[test]
fn a_diff_that_was_cut_gives_no_version() {
    let mut told = Told::new(CODEX);
    told.prompt(1000, "Round down");
    let before = told.disk();
    let after = before.replace(ROUND, FLOOR);
    told.put(&after, 2000);
    told.tell_edit(2000, ROUND, FLOOR, &before, &after);
    // The last line of the diff, one around the change, is gone: what is left still gives the file.
    let path = told.path();
    let change = &mut told.lines.last_mut().unwrap()["payload"]["item"]["changes"][&path];
    let diff = change["unified_diff"].as_str().unwrap().trim_end();
    let cut = diff[..=diff.rfind('\n').unwrap()].to_owned();
    assert!(cut.contains(FLOOR) && diff[cut.len()..].starts_with(" export"));
    change["unified_diff"] = json!(cut);
    told.command(5000, "npm test");
    assert_eq!(told.scan(), 0);
    let edits = told.edits();
    assert_eq!((edits.len(), edits[0].2), (1, None));
    assert_eq!(told.history(), []);
}

#[test]
fn a_text_that_stands_at_several_places_gives_no_version() {
    let mut told = Told::over(CLAUDE, "one\nfoo\ntwo\nfoo\n");
    told.prompt(1000, "Rename foo");
    let before = told.disk();
    let after = before.replace("foo", "bar");
    told.put(&after, 2000);
    told.tell_edit(2000, "foo", "bar", &before, &after);
    told.command(5000, "npm test");
    assert_eq!(told.scan(), 0);
    let edits = told.edits();
    assert_eq!((edits.len(), edits[0].2), (1, None));
    assert_eq!(told.history(), []);
}

#[test]
fn changes_shows_a_told_edit_once_with_its_version() {
    for tool in [CLAUDE, CODEX] {
        let mut told = Told::new(tool);
        told.prompt(1000, "Round down");
        told.edit(2000, ROUND, FLOOR);
        told.command(5000, "npm test");
        assert_eq!(told.scan(), 0, "{tool}");
        let edit = told.edits().pop().unwrap();
        let session = told
            .rig
            .count("SELECT id FROM sessions WHERE agent_session IS NOT NULL");
        let ask = json!({"workspace": told.rig.workspace, "scope": {"session": session},
            "path": REL});
        let file = lemon_host::changes::call_method(&told.rig.shared, "changes.file", &ask, now())
            .unwrap();
        assert_eq!(file["baseText"], HEAD, "{tool}");
        assert_eq!(file["headText"], told.disk(), "{tool}");
        assert_eq!(
            (&file["added"], &file["removed"]),
            (&json!(1), &json!(1)),
            "{tool}"
        );
        let edits = file["edits"].as_array().unwrap();
        assert_eq!(edits.len(), 1, "{tool}: {edits:#?}");
        assert_eq!(edits[0]["event"], edit.0, "{tool}");
        assert_eq!(edits[0]["version"], json!(edit.2.unwrap()), "{tool}");
        assert_eq!(edits[0]["via"], Value::Null, "{tool}");
        assert!(edits[0]["diff"].is_object(), "{tool}: {edits:#?}");
        assert_eq!(edits[0]["revertable"], true, "{tool}");
    }
}
