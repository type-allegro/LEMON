//! C15: a Cursor turn reported by both its hooks and its transcript is stored once, whichever
//! channel the host reads first (docs/extension.md sections 3.3, 4.6 and 11.4). The two channels
//! share no call ID, so a call is the same call when its tool and input match within the turn;
//! the later report only fills what is still null, and the hook's capture is the edit's version.
//! Synthetic hook documents and transcript lines (person@example.invalid).
use super::support::*;
use lemonade_host::journal::{SpoolDoc, SpoolFile};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, UNIX_EPOCH},
};

const CONVERSATION: &str = "c0ffee00-0000-4000-8000-000000000015";
const BEFORE: &str = "// Money helpers\nexport const round = (n) => Math.round(n * 100) / 100;\n";
const AFTER: &str = "// Rounds amounts to cents and formats them for the report.\n// Money helpers\nexport const round = (n) => Math.round(n * 100) / 100;\n";
const PROMPT: &str = "Call report_step with kind plan. Ask me with ask_decision whether formatAmount should show a currency sign. Then read src/money.js, add a one-line comment at its top and run npm test.";
const FINAL: &str = "I added a one-line comment at the top of src/money.js and ran npm test.";

struct Turn {
    rig: Rig,
    t0: i64,
    transcript: PathBuf,
    money: PathBuf,
    session: Option<i64>,
}

fn sha256(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

impl Turn {
    fn new() -> Turn {
        let rig = Rig::new();
        let money = rig.repo.join("src").join("money.js");
        fs::write(&money, BEFORE).unwrap();
        let transcript = cursor_transcript(&rig, CONVERSATION, Some(String::new()));
        Turn {
            t0: now() - 60_000,
            rig,
            transcript,
            money,
            session: None,
        }
    }

    fn money(&self) -> String {
        self.money.to_string_lossy().into_owned()
    }

    fn report_input() -> Value {
        json!({"kind": "plan", "text": "Comment src/money.js",
               "items": [{"text": "Ask about the currency sign", "status": "in_progress"},
                         {"text": "Run npm test", "status": "pending"}]})
    }

    fn ask_input() -> Value {
        json!({"question": "Should formatAmount show a currency sign?", "key": "currency sign",
               "default": "none",
               "options": [{"label": "No sign", "value": "none"},
                           {"label": "Show the sign", "value": "sign"}]})
    }

    /// The transcript's lines, in the order cursor-agent writes them.
    fn lines(&self) -> Vec<Value> {
        let tool = |name: &str, input: Value| {
            json!({"role": "assistant", "message": {"content": [
                {"type": "tool_use", "name": name, "input": input}]}})
        };
        let text = |body: &str| json!({"role": "assistant", "message": {"content": [{"type": "text", "text": body}]}});
        vec![
            json!({"role": "user", "message": {"content": [{"type": "text",
                "text": format!("<timestamp>Monday, Dec 21, 2026</timestamp>\n<user_query>\n{PROMPT}\n</user_query>")}]}}),
            tool("MCP:report_step", Self::report_input()),
            tool("MCP:ask_decision", Self::ask_input()),
            tool("Read", json!({"path": self.money()})),
            text("src/money.js rounds and formats amounts. I'll add the comment."),
            tool(
                "StrReplace",
                json!({"path": self.money(), "old_string": "// Money helpers",
                       "new_string": "// Rounds amounts to cents and formats them for the report.\n// Money helpers"}),
            ),
            tool(
                "Shell",
                json!({"command": "npm test", "description": "Run the tests"}),
            ),
            text(FINAL),
            json!({"type": "turn_ended", "status": "success"}),
        ]
    }

    /// Writes the first `count` lines of the transcript, last modified at `at` (Cursor's lines
    /// carry no time: the reader takes the file's).
    fn transcript_upto(&self, count: usize, at: i64) {
        let text: String = self.lines()[..count]
            .iter()
            .map(|l| format!("{l}\n"))
            .collect();
        fs::write(&self.transcript, text).unwrap();
        fs::File::options()
            .write(true)
            .open(&self.transcript)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(at as u64))
            .unwrap();
    }

    fn read_transcript(&mut self, t: &lemonade_host::transcript::Transcripts) {
        t.pass(&self.rig.shared, true);
    }

    /// The file is rewritten shorter, then whole again: the reader starts over from the first
    /// line and every line is read a second time.
    fn reread(&mut self, t: &lemonade_host::transcript::Transcripts) {
        self.transcript_upto(2, self.t0 + 40);
        self.read_transcript(t);
        self.transcript_upto(9, self.t0 + 1000);
        self.read_transcript(t);
    }

    fn hook(&mut self, offset: i64, name: &str, extra: Value, files: Vec<SpoolFile>) {
        let mut payload = json!({
            "conversation_id": CONVERSATION, "generation_id": CONVERSATION, "session_id": CONVERSATION,
            "model": "composer-test", "hook_event_name": name, "cursor_version": "2026.12.15-test",
            "workspace_roots": [self.rig.repo], "user_email": "person@example.invalid",
            "transcript_path": self.transcript,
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
        let name = format!("{:016}-4242-{name}.json", doc.at);
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, Some(&name)).unwrap()))
            .unwrap();
        if self.session.is_none() {
            self.session = Some(self.rig.count(&format!(
                "SELECT id FROM sessions WHERE actor='cursor' AND agent_session='{CONVERSATION}'"
            )));
        }
    }

    fn capture(&self, text: &str) -> SpoolFile {
        SpoolFile {
            path: self.money(),
            text: Some(text.to_owned()),
            hash: Some(sha256(text)),
            size: Some(text.len() as u64),
        }
    }

    fn start(&mut self) {
        self.hook(
            0,
            "sessionStart",
            json!({"is_background_agent": false}),
            vec![],
        );
    }

    /// The first tool hook of the turn: the prompt comes from the transcript before it.
    fn report_step_hook(&mut self) {
        self.hook(
            30,
            "postToolUse",
            json!({"tool_name": "MCP:report_step", "tool_input": Self::report_input(),
                   "tool_output": "{\"recorded\":true}", "tool_use_id": "tool-1", "duration": 4}),
            vec![],
        );
    }

    /// The hooks of the actions after the plan: the question, the read, the edit and the test.
    fn action_hooks(&mut self) {
        self.hook(
            50,
            "postToolUse",
            json!({"tool_name": "MCP:ask_decision", "tool_input": Self::ask_input(),
                   "tool_output": "{\"answered\":true,\"answer\":\"none\"}",
                   "tool_use_id": "tool-2", "duration": 900}),
            vec![],
        );
        let money = self.money();
        self.hook(
            60,
            "postToolUse",
            json!({"tool_name": "Read", "tool_input": {"path": money},
                   "tool_output": format!("{{\"file_path\":\"{money}\",\"content_length\":72}}"),
                   "tool_use_id": "tool-3", "duration": 2}),
            vec![],
        );
        let edit_input = json!({"path": money, "old_string": "// Money helpers",
                                "new_string": "// Rounds amounts to cents and formats them for the report.\n// Money helpers"});
        let before = self.capture(BEFORE);
        self.hook(
            65,
            "preToolUse",
            json!({"tool_name": "StrReplace", "tool_input": edit_input, "tool_use_id": "tool-4"}),
            vec![before],
        );
        fs::write(&self.money, AFTER).unwrap();
        let after = self.capture(AFTER);
        self.hook(
            70,
            "afterFileEdit",
            json!({"file_path": money,
                   "edits": [{"old_string": "// Money helpers", "new_string": "x"}]}),
            vec![after],
        );
        self.hook(
            71,
            "postToolUse",
            json!({"tool_name": "StrReplace", "tool_input": edit_input,
                   "tool_output": "{}", "tool_use_id": "tool-4", "duration": 3}),
            vec![],
        );
        self.hook(
            400,
            "postToolUse",
            json!({"tool_name": "Shell", "tool_input": {"command": "npm test", "cwd": "", "timeout": 30000},
                   "tool_output": "{\"output\":\"> money@1.0.0 test\\n✖ 1 failing\\n\",\"exitCode\":1}",
                   "tool_use_id": "tool-5", "duration": 356}),
            vec![],
        );
    }

    fn end(&mut self) {
        self.hook(
            2500,
            "sessionEnd",
            json!({"reason": "completed", "final_status": "completed"}),
            vec![],
        );
    }

    fn rows(&self, kind: &str) -> Vec<(i64, String, Value, Option<Value>)> {
        let session = self.session.unwrap();
        self.rig.query(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT id, summary, detail, confidence FROM events
                     WHERE session=?1 AND kind=?2 ORDER BY id",
                )
                .unwrap();
            stmt.query_map(rusqlite::params![session, kind], |r| {
                let detail: String = r.get(2)?;
                let confidence: Option<String> = r.get(3)?;
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    serde_json::from_str(&detail).unwrap(),
                    confidence.map(|t| serde_json::from_str(&t).unwrap()),
                ))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    /// What both orders must leave: one event per action, the edit's version from the hook's
    /// capture, and the command's end from the hook.
    fn assert_once(&self) {
        let prompts = self.rows("prompt");
        assert_eq!(prompts.len(), 1, "{prompts:?}");
        assert_eq!(prompts[0].2["text"], PROMPT);
        let tools = self.rows("tool");
        let names: Vec<&str> = tools
            .iter()
            .map(|t| t.2["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["MCP:report_step", "MCP:ask_decision"], "{tools:?}");
        let reads = self.rows("read");
        assert_eq!(reads.len(), 1, "{reads:?}");
        assert_eq!(reads[0].1, "Read src/money.js");

        let edits = self.rows("edit");
        assert_eq!(edits.len(), 1, "{edits:?}");
        let (event, summary, detail, confidence) = &edits[0];
        assert_eq!(summary, "Edited src/money.js (+1 -0)", "{detail}");
        assert_eq!(
            (detail["added"].clone(), detail["removed"].clone()),
            (json!(1), json!(0))
        );
        let version = detail["version"]
            .as_i64()
            .expect("the hook's capture is the version");
        let (hash, owner): (String, Option<i64>) = self.rig.query(|c| {
            c.query_row(
                "SELECT hash, event FROM versions WHERE id=?1",
                [version],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        });
        assert_eq!(hash, sha256(AFTER));
        assert_eq!(owner, Some(*event));
        let confidence = confidence.as_ref().expect("an edit has a confidence");
        assert_eq!(confidence["level"], "exact", "{confidence}");
        assert_eq!(confidence["reason"]["code"], "confidence.exact.hook");
        // The file's history: what the hook saw before the edit, then the edit.
        let hashes: Vec<String> = self.rig.query(|c| {
            let mut stmt = c
                .prepare("SELECT hash FROM versions WHERE path='src/money.js' ORDER BY id")
                .unwrap();
            stmt.query_map([], |r| r.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        });
        assert_eq!(hashes, [sha256(BEFORE), sha256(AFTER)]);

        let commands = self.rows("command");
        assert_eq!(commands.len(), 1, "{commands:?}");
        let (_, summary, detail, _) = &commands[0];
        assert_eq!(detail["command"], "npm test");
        assert_eq!(detail["exitCode"], 1, "{detail}");
        assert_eq!(detail["failed"], true);
        assert_eq!(detail["check"], true);
        assert_eq!(detail["durationMs"], 356);
        assert!(
            detail["output"].as_str().unwrap().contains("1 failing"),
            "{detail}"
        );
        assert_eq!(summary, "Ran npm test (exit 1)");

        let messages = self.rows("message");
        let texts: Vec<&str> = messages
            .iter()
            .map(|m| m.2["text"].as_str().unwrap())
            .collect();
        assert_eq!(
            texts,
            [
                "src/money.js rounds and formats amounts. I'll add the comment.",
                FINAL
            ],
            "{messages:?}"
        );
        // One instruction; its counts are those of one edit and one command.
        let session = self.session.unwrap();
        let (episodes, edits, commands, failures): (i64, i64, i64, i64) = self.rig.query(|c| {
            c.query_row(
                "SELECT COUNT(*), SUM(edits), SUM(commands), SUM(failures) FROM episodes WHERE session=?1",
                [session],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap()
        });
        assert_eq!((episodes, edits, commands, failures), (1, 1, 1, 1));
        let checks: String = self.rig.query(|c| {
            c.query_row(
                "SELECT checks FROM episodes WHERE session=?1",
                [session],
                |r| r.get(0),
            )
            .unwrap()
        });
        let checks: Value = serde_json::from_str(&checks).unwrap();
        assert_eq!(checks.as_array().map(Vec::len), Some(1), "{checks}");
        assert_eq!(checks[0]["failed"], true, "{checks}");
    }
}

#[test]
fn c15_hooks_first_then_the_transcript_store_each_action_once() {
    let mut turn = Turn::new();
    let t = turn.rig.transcripts();
    turn.start();
    // The prompt and the plan are read right after the first hooks.
    turn.transcript_upto(2, turn.t0 + 40);
    turn.report_step_hook();
    turn.read_transcript(&t);
    turn.action_hooks();
    turn.transcript_upto(9, turn.t0 + 1000);
    turn.read_transcript(&t);
    turn.end();
    turn.assert_once();
    // Reading the whole transcript again adds nothing.
    turn.reread(&t);
    turn.assert_once();
}

#[test]
fn c15_the_transcript_first_then_the_hooks_store_each_action_once() {
    // The order of the evidence run: the transcript's read, message, edit (with no version) and
    // command are stored before the hooks of the same actions are ingested.
    let mut turn = Turn::new();
    let t = turn.rig.transcripts();
    turn.start();
    turn.transcript_upto(2, turn.t0 + 40);
    turn.report_step_hook();
    turn.read_transcript(&t);
    turn.transcript_upto(9, turn.t0 + 1000);
    turn.read_transcript(&t);
    let early = turn.rows("edit");
    assert_eq!(early.len(), 1);
    assert!(
        early[0].2["version"].is_null(),
        "the transcript names no version"
    );
    turn.action_hooks();
    turn.end();
    turn.assert_once();
    // Reading the whole transcript again adds nothing.
    turn.reread(&t);
    turn.assert_once();
}

#[test]
fn c15_two_equal_commands_of_a_turn_pair_with_their_own_hooks_in_order() {
    let mut turn = Turn::new();
    let t = turn.rig.transcripts();
    turn.start();
    turn.transcript_upto(2, turn.t0 + 40);
    turn.report_step_hook();
    turn.read_transcript(&t);
    // The transcript names `npm test` twice; the hooks of both come after it.
    let mut lines = turn.lines();
    lines.truncate(2);
    for _ in 0..2 {
        lines.push(json!({"role": "assistant", "message": {"content": [
            {"type": "tool_use", "name": "Shell", "input": {"command": "npm test"}}]}}));
    }
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    fs::write(&turn.transcript, text).unwrap();
    fs::File::options()
        .write(true)
        .open(&turn.transcript)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_millis((turn.t0 + 1000) as u64))
        .unwrap();
    turn.read_transcript(&t);
    assert_eq!(turn.rows("command").len(), 2);
    for (offset, (exit, output)) in [(100, (1, "1 failing")), (200, (0, "all pass"))] {
        turn.hook(
            offset,
            "postToolUse",
            json!({"tool_name": "Shell", "tool_input": {"command": "npm test"},
                   "tool_output": json!({"output": output, "exitCode": exit}).to_string(),
                   "tool_use_id": format!("tool-{offset}")}),
            vec![],
        );
    }
    let commands = turn.rows("command");
    assert_eq!(commands.len(), 2, "{commands:?}");
    assert_eq!(commands[0].2["exitCode"], 1);
    assert_eq!(commands[1].2["exitCode"], 0);
    assert_eq!(commands[1].2["output"], "all pass");
}

/// The lines a transcript has of a turn: what was asked, and each tool call.
fn turn_lines(asked: &str, calls: &[(&str, Value)]) -> Vec<Value> {
    let mut lines = vec![
        json!({"role": "user", "message": {"content": [{"type": "text",
        "text": format!("<user_query>\n{asked}\n</user_query>")}]}}),
    ];
    lines.extend(calls.iter().map(|(name, input)| {
        json!({"role": "assistant", "message": {"content": [
            {"type": "tool_use", "name": name, "input": input}]}})
    }));
    lines.push(json!({"type": "turn_ended", "status": "success"}));
    lines
}

impl Turn {
    fn write_lines(&self, lines: &[Value], offset: i64) {
        let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
        fs::write(&self.transcript, text).unwrap();
        fs::File::options()
            .write(true)
            .open(&self.transcript)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis((self.t0 + offset) as u64))
            .unwrap();
    }

    /// Writes a file of the checkout as if at `offset`: the scan compares its time with the commands'.
    fn put(&self, path: &std::path::Path, text: &str, offset: i64) {
        fs::write(path, text).unwrap();
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis((self.t0 + offset) as u64))
            .unwrap();
    }

    fn shell(&mut self, offset: i64, command: &str, id: &str) {
        self.hook(
            offset,
            "postToolUse",
            json!({"tool_name": "Shell", "tool_input": {"command": command, "cwd": ""},
                   "tool_output": "{\"output\":\"ok\\n\",\"exitCode\":0}", "tool_use_id": id,
                   "duration": 10}),
            vec![],
        );
    }

    /// The summaries of the events of `kind`.
    fn said(&self, kind: &str) -> Vec<String> {
        self.rows(kind).into_iter().map(|row| row.1).collect()
    }

    /// The lines of src/money.js, as it is on disk, that blame says `edit` wrote.
    fn lines_of(&self, edit: i64) -> Vec<usize> {
        let text = fs::read_to_string(&self.money).unwrap();
        let blame = self
            .rig
            .shared
            .with(|j| j.blame(&self.rig.workspace, "", "src/money.js", &text))
            .unwrap();
        blame
            .ranges
            .iter()
            .filter(|range| range.event == edit)
            .flat_map(|range| range.start..=range.end)
            .collect()
    }
}

/// Commits what `repo` holds, so that HEAD has it.
fn git_commit(repo: &std::path::Path) {
    for args in [
        &["init", "-q"][..],
        &["add", "-A"],
        &["commit", "-q", "-m", "Base"],
    ] {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(repo)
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
}

const TOP: &str = "// Rounds amounts to cents and formats them for the report.\n";

/// Fault 4 of the first real Cursor chat: hooks that Cursor loaded late report the edit before
/// anything says what was asked, so its event has no episode.
#[test]
fn c15_an_edit_reported_before_the_prompt_is_the_transcript_s_edit() {
    let mut turn = Turn::new();
    git_commit(&turn.rig.repo);
    let t = turn.rig.transcripts();
    fs::write(&turn.money, AFTER).unwrap();
    let (money, after) = (turn.money(), turn.capture(AFTER));
    turn.hook(
        70,
        "afterFileEdit",
        json!({"file_path": money}),
        vec![after],
    );
    assert_eq!(turn.said("edit"), ["Edited src/money.js (+1 -0)"]);
    turn.write_lines(
        &turn_lines(
            PROMPT,
            &[(
                "StrReplace",
                json!({"path": money, "old_string": "// Money helpers",
                       "new_string": format!("{TOP}// Money helpers")}),
            )],
        ),
        1000,
    );
    turn.read_transcript(&t);
    assert_eq!(turn.said("prompt").len(), 1);
    assert_eq!(turn.said("edit"), ["Edited src/money.js (+1 -0)"]);
}

/// `cursor-agent -p` sends no prompt: what was asked comes from the transcript, which the host
/// reads after the hooks of a short turn, also of a turn with `--resume`.
#[test]
fn c15_a_print_session_of_two_turns_is_stored_once_when_the_transcript_is_read_after_each() {
    let mut turn = Turn::new();
    let t = turn.rig.transcripts();
    let money = turn.money();
    turn.start();
    let (before, after) = (turn.capture(BEFORE), turn.capture(AFTER));
    let input = json!({"file_path": money});
    turn.hook(
        10,
        "preToolUse",
        json!({"tool_name": "Write", "tool_input": input, "tool_use_id": "call-1"}),
        vec![before],
    );
    fs::write(&turn.money, AFTER).unwrap();
    turn.hook(
        20,
        "afterFileEdit",
        json!({"file_path": money}),
        vec![after],
    );
    turn.shell(100, "npm test", "call-2");
    turn.end();
    let mut lines = turn_lines(
        "Comment src/money.js",
        &[
            ("Write", json!({"path": money, "contents": AFTER})),
            ("Shell", json!({"command": "npm test"})),
        ],
    );
    turn.write_lines(&lines, 2600);
    turn.read_transcript(&t);
    assert_eq!(turn.said("edit"), ["Edited src/money.js (+1 -0)"]);
    assert_eq!(turn.said("command").len(), 1);

    turn.shell(10_000, "npm test", "call-3");
    turn.shell(10_100, "npm run lint", "call-4");
    turn.hook(10_200, "sessionEnd", json!({"reason": "completed"}), vec![]);
    lines.extend(turn_lines(
        "Test it again",
        &[
            ("Shell", json!({"command": "npm test"})),
            ("Shell", json!({"command": "npm run lint"})),
        ],
    ));
    turn.write_lines(&lines, 10_400);
    turn.read_transcript(&t);
    assert_eq!(turn.said("prompt").len(), 2);
    assert_eq!(turn.said("edit"), ["Edited src/money.js (+1 -0)"]);
    assert_eq!(
        turn.said("command"),
        [
            "Ran npm test (passed)",
            "Ran npm test (passed)",
            "Ran npm run lint (passed)"
        ]
    );
}

/// Fault 33: an agent replaces a text of eight lines to add one, and the timeline counted all of
/// them. A hook's edit, the transcript's report of it and the scan after a command are one edit.
#[test]
fn c15_an_edit_counts_the_lines_that_differ_and_the_scan_after_a_command_adds_none() {
    // The transcript alone: the lines around the change are no part of it.
    let mut alone = Turn::new();
    let t = alone.rig.transcripts();
    alone.start();
    let money = alone.money();
    let replace = json!({"path": money, "old_string": BEFORE, "new_string": AFTER});
    alone.write_lines(&turn_lines(PROMPT, &[("StrReplace", replace.clone())]), 100);
    alone.read_transcript(&t);
    let edits = alone.rows("edit");
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0].1, "Edited src/money.js (+1 -0)");
    // The patch marks the new line; the lines around it are there with a space.
    let around: String = BEFORE.lines().map(|line| format!(" {line}\n")).collect();
    assert_eq!(edits[0].2["patch"], format!("+{TOP}{around}"));
    let indexed = alone.rig.count("SELECT COUNT(*) FROM line_events");
    assert_eq!(indexed, 1, "only the new line is the agent's");

    // The hooks, the transcript and the scan together.
    for hooks_first in [true, false] {
        let mut turn = Turn::new();
        // The scan reads `git status`; the file the command writes shows that it looked.
        git_commit(&turn.rig.repo);
        let t = turn.rig.transcripts();
        turn.start();
        let money = turn.money();
        let (before, after) = (turn.capture(BEFORE), turn.capture(AFTER));
        let replace = json!({"path": money, "old_string": BEFORE, "new_string": AFTER});
        let lines = turn_lines(
            PROMPT,
            &[
                ("StrReplace", replace),
                ("Shell", json!({"command": "lemon report"})),
            ],
        );
        if !hooks_first {
            turn.write_lines(&lines, 5);
            turn.read_transcript(&t);
        }
        let input = json!({"file_path": money});
        turn.hook(
            10,
            "preToolUse",
            json!({"tool_name": "StrReplace", "tool_input": input, "tool_use_id": "call-1"}),
            vec![before],
        );
        fs::write(&turn.money, AFTER).unwrap();
        turn.hook(
            20,
            "afterFileEdit",
            json!({"file_path": money}),
            vec![after],
        );
        turn.put(&turn.money, AFTER, 15);
        turn.put(&turn.rig.repo.join("report.txt"), "all pass\n", 95);
        turn.shell(100, "lemon report", "call-2");
        if hooks_first {
            turn.write_lines(&lines, 200);
            turn.read_transcript(&t);
        }
        let scanned = turn
            .rig
            .shared
            .with(|j| Ok(j.scan_pending_now(now())))
            .unwrap();
        assert_eq!(scanned, 1, "hooks first: {hooks_first}");
        let edits = turn.rows("edit");
        assert_eq!(
            turn.said("edit"),
            [
                "Edited src/money.js (+1 -0)",
                "Changed report.txt (+1 \u{2212}0) by lemon report"
            ],
            "hooks first: {hooks_first}"
        );
        assert_eq!(turn.said("command").len(), 1);
        assert_eq!(turn.lines_of(edits[0].0), [1], "hooks first: {hooks_first}");
    }
}

/// A `Write` that only the transcript reports, over a version the journal knows.
#[test]
fn c15_a_write_of_the_whole_file_counts_and_marks_the_lines_that_differ() {
    let mut turn = Turn::new();
    let t = turn.rig.transcripts();
    turn.start();
    let money = turn.money();
    let before = turn.capture(BEFORE);
    // The file as another session's hook captured it before.
    turn.hook(
        10,
        "preToolUse",
        json!({"tool_name": "Write", "tool_input": {"file_path": money}, "tool_use_id": "call-1"}),
        vec![before],
    );
    fs::write(&turn.money, AFTER).unwrap();
    turn.write_lines(
        &turn_lines(
            PROMPT,
            &[("Write", json!({"path": money, "contents": AFTER}))],
        ),
        100,
    );
    turn.read_transcript(&t);
    let edits = turn.rows("edit");
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0].1, "Edited src/money.js (+1 -0)");
    assert_eq!(turn.lines_of(edits[0].0), [1]);
    assert_eq!(turn.rig.count("SELECT COUNT(*) FROM line_events"), 1);
}
