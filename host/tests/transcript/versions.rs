//! The versions of files of a called conversation (docs/desktop.md section 6.4). No hook ran for a
//! tool: the reader finds the finished edit in the transcript and keeps the text before and after it.
//! Synthetic transcripts in real git repositories.
use super::support::*;
use lemonade_host::{
    journal::{Journal, SpoolDoc},
    revert::{self, Reverts},
    standin::iso,
    transcript::Transcripts,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, UNIX_EPOCH},
};

const CLAUDE: &str = "claude-code";
const CODEX: &str = "codex";
const REL: &str = "src/money.js";
const HEAD: &str = "// Money helpers\nexport const round = (n) => Math.round(n * 100) / 100;\nexport const sum = (list) => list.reduce((a, b) => a + b, 0);\n";
const ROUND: &str = "Math.round(n * 100) / 100";
const FLOOR: &str = "Math.floor(n * 100) / 100";
const TITLE: &str = "// Money helpers";

/// A called conversation of `agent` and what its transcript says so far.
struct Talk {
    agent: &'static str,
    id: String,
    file: PathBuf,
    lines: Vec<Value>,
}

/// A repository with one file, and the host of a window over it.
struct Live {
    rig: Rig,
    t: Transcripts,
    base: i64,
    /// What Claude Code's result says beside the patch.
    original: bool,
    patch: bool,
}

/// A `structuredPatch` of Claude Code.
fn hunks(before: &str, after: &str) -> Value {
    let diff = similar::TextDiff::from_lines(before, after);
    let hunks: Vec<Value> = diff
        .unified_diff()
        .iter_hunks()
        .map(|hunk| {
            let text = hunk.to_string();
            let (header, body) = text.split_once('\n').unwrap();
            let numbers: Vec<i64> = header
                .split(|c: char| !c.is_ascii_digit() && c != ',')
                .filter(|part| !part.is_empty())
                .flat_map(|part| match part.split_once(',') {
                    Some((start, count)) => [start.parse().unwrap(), count.parse().unwrap()],
                    None => [part.parse().unwrap(), 1],
                })
                .collect();
            json!({"oldStart": numbers[0], "oldLines": numbers[1], "newStart": numbers[2],
                "newLines": numbers[3], "lines": body.lines().collect::<Vec<_>>()})
        })
        .collect();
    json!(hunks)
}

impl Live {
    fn new() -> Live {
        Live::over(HEAD)
    }

    fn over(head: &str) -> Live {
        let rig = Rig::new();
        fs::write(rig.repo.join(REL), head).unwrap();
        rig.commit("Base");
        let live = Live {
            t: rig.window(),
            base: (now() / 1000) * 1000 - 600_000,
            rig,
            original: true,
            patch: true,
        };
        live.put(head, -60_000);
        live
    }

    /// A conversation that calls LEMON at `called`.
    fn talk(&self, agent: &'static str, number: u32, called: i64) -> Talk {
        let id = format!("0a1b2c3d-0000-7000-8000-{number:012}");
        let file = if agent == CLAUDE {
            self.rig.claude_file(&id)
        } else {
            let dir = self.rig.env.codex_home.join("sessions/2026/12/22");
            fs::create_dir_all(&dir).unwrap();
            dir.join(format!("rollout-2026-12-22T09-00-00-{id}.jsonl"))
        };
        let mut talk = Talk {
            agent,
            id,
            file,
            lines: Vec::new(),
        };
        if agent == CODEX {
            talk.lines
                .push(json!({"timestamp": iso(self.base), "type": "session_meta",
                "payload": {"id": talk.id, "cwd": self.rig.repo, "cli_version": "0.180.0"}}));
        }
        self.prompt(&mut talk, 100, "Work on the money helpers");
        self.call_again(&talk, called);
        talk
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
        let file = fs::File::options().write(true).open(&path).unwrap();
        let at = Duration::from_millis((self.base + offset) as u64);
        file.set_modified(UNIX_EPOCH + at).unwrap();
    }

    fn line(&self, talk: &mut Talk, offset: i64, kind: &str, message: Value) {
        let n = talk.lines.len();
        talk.lines.push(
            json!({"type": kind, "uuid": format!("u{n}"), "sessionId": talk.id,
            "timestamp": iso(self.base + offset), "cwd": self.rig.repo, "message": message}),
        );
    }

    fn item(&self, talk: &mut Talk, offset: i64, item: Value) {
        talk.lines.push(
            json!({"timestamp": iso(self.base + offset), "type": "event_msg",
            "payload": {"type": "item_completed", "thread_id": talk.id, "turn_id": "turn-1",
                "item": item, "completed_at_ms": self.base + offset}}),
        );
    }

    fn prompt(&self, talk: &mut Talk, offset: i64, text: &str) {
        if talk.agent == CLAUDE {
            self.line(
                talk,
                offset,
                "user",
                json!({"role": "user", "content": text}),
            );
        } else {
            let id = format!("item-{}", talk.lines.len());
            let content = json!([{"type": "text", "text": text, "text_elements": []}]);
            self.item(
                talk,
                offset,
                json!({"type": "UserMessage", "id": id, "content": content}),
            );
        }
    }

    /// A tool call at `offset` and its result 100 ms later.
    fn call(&self, talk: &mut Talk, offset: i64, name: &str, input: Value, result: Value) {
        let n = talk.lines.len();
        let id = format!("toolu_{n}");
        self.line(
            talk,
            offset,
            "assistant",
            json!({"id": format!("msg_{n}"), "role": "assistant", "model": "claude-opus-5-6",
                "content": [{"type": "tool_use", "id": id, "name": name, "input": input}],
                "usage": {"input_tokens": 1, "output_tokens": 1}}),
        );
        self.line(
            talk,
            offset + 100,
            "user",
            json!({"role": "user", "content": [{"type": "tool_result", "tool_use_id": id,
                "content": "ok"}]}),
        );
        talk.lines.last_mut().unwrap()["toolUseResult"] = result;
    }

    /// A command that ran from `offset` on, for `took` ms.
    fn command(&self, talk: &mut Talk, offset: i64, took: i64, command: &str) {
        if talk.agent == CLAUDE {
            let result = json!({"stdout": "", "stderr": "", "interrupted": false});
            self.call(talk, offset, "Bash", json!({"command": command}), result);
            let end = iso(self.base + offset + took);
            talk.lines.last_mut().unwrap()["timestamp"] = json!(end);
            return;
        }
        let id = format!("item-{}", talk.lines.len());
        let cwd = format!("file://{}", self.rig.repo.to_string_lossy());
        let item = json!({"type": "CommandExecution", "id": id, "status": "completed",
            "command": ["/bin/sh", "-lc", command], "cwd": cwd,
            "parsed_cmd": [{"type": "unknown", "cmd": command}], "aggregated_output": "",
            "exit_code": 0,
            "duration": {"secs": took / 1_000, "nanos": took % 1_000 * 1_000_000}});
        self.item(talk, offset + took, item);
    }

    /// The turn ends with an answer.
    fn end(&self, talk: &mut Talk, offset: i64) {
        if talk.agent == CODEX {
            talk.lines.push(
                json!({"timestamp": iso(self.base + offset), "type": "event_msg",
                "payload": {"type": "task_complete", "last_agent_message": "Done."}}),
            );
            return;
        }
        let id = format!("msg_{}", talk.lines.len());
        let content = json!([{"type": "text", "text": "Done."}]);
        let message = json!({"id": id, "role": "assistant", "model": "claude-opus-5-6",
            "stop_reason": "end_turn", "content": content,
            "usage": {"input_tokens": 1, "output_tokens": 1}});
        self.line(talk, offset, "assistant", message);
    }

    /// The agent replaces `old` by `new` in the file and its transcript tells it.
    fn edit(&self, talk: &mut Talk, offset: i64, old: &str, new: &str) {
        let before = self.disk();
        assert_eq!(
            before.matches(old).count(),
            1,
            "{old:?} is in the file once"
        );
        self.put(&before.replace(old, new), offset);
        self.tell(talk, offset, old, new, &before);
    }

    /// The transcript tells an edit of a file that held `before`.
    fn tell(&self, talk: &mut Talk, offset: i64, old: &str, new: &str, before: &str) {
        let after = before.replace(old, new);
        if talk.agent == CODEX {
            let id = format!("item-{}", talk.lines.len());
            let diff = similar::TextDiff::from_lines(before, &after)
                .unified_diff()
                .to_string();
            let change = json!({"type": "update", "unified_diff": diff, "move_path": null});
            let item = json!({"type": "FileChange", "id": id, "status": "completed",
                "changes": {self.path(): change}});
            return self.item(talk, offset, item);
        }
        let mut result = json!({"filePath": self.path(), "oldString": old, "newString": new,
            "replaceAll": false, "userModified": false});
        // Claude Code reports texts with plain line breaks.
        let plain = |text: &str| text.replace("\r\n", "\n");
        if self.original {
            result["originalFile"] = json!(plain(before));
        }
        if self.patch {
            result["structuredPatch"] = hunks(&plain(before), &plain(&after));
        }
        let input = json!({"file_path": self.path(), "old_string": old, "new_string": new});
        self.call(talk, offset, "Edit", input, result);
    }

    /// Codex calls its tool with `script`: the last call has the time `offset` as its name.
    fn calls(&self, talk: &mut Talk, offset: i64, script: &str) {
        let call = json!({"type": "custom_tool_call", "call_id": format!("call-{offset}"),
            "name": "exec", "input": script});
        talk.lines.push(
            json!({"timestamp": iso(self.base + offset), "type": "response_item", "payload": call}),
        );
    }

    /// The last call of Codex without an output gets one.
    fn answers(&self, talk: &mut Talk, offset: i64, output: &str) {
        let mut calls = talk.lines.iter().rev().map(|line| &line["payload"]);
        let call = calls
            .find(|call| call["type"] == "custom_tool_call")
            .unwrap();
        let output = json!({"type": "custom_tool_call_output", "call_id": call["call_id"], "output": output});
        talk.lines.push(
            json!({"timestamp": iso(self.base + offset), "type": "response_item", "payload": output}),
        );
    }

    /// The scans that wait look at the folder. Answers how many edits they stored.
    fn look(&self) -> usize {
        self.rig
            .shared
            .with(|j| Ok(j.scan_pending_now(now())))
            .unwrap()
    }

    /// The calls whose times are known: when each ended, and whether its command went on without it.
    fn times(&self) -> Vec<(String, Option<i64>, bool)> {
        let sql = "SELECT call, ended, behind>0 FROM call_times WHERE behind>0 ORDER BY began";
        self.rig.query(|c| {
            let mut stmt = c.prepare(sql).unwrap();
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)));
            rows.unwrap().map(Result::unwrap).collect()
        })
    }

    /// The edits in words.
    fn told(&self) -> Vec<String> {
        self.edits().into_iter().map(|edit| edit.1).collect()
    }

    /// The person calls LEMON from there at `offset`.
    fn call_again(&self, talk: &Talk, offset: i64) {
        let at = self.base + offset;
        self.rig.call_at(talk.agent, &talk.id, Some(&talk.file), at);
    }

    /// The hook of a start or an end of the conversation.
    fn hook(&self, talk: &Talk, offset: i64, name: &str, source: &str) {
        let doc = SpoolDoc {
            v: 1,
            source: talk.agent.to_owned(),
            phase: "post".to_owned(),
            at: self.base + offset,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload: json!({"session_id": talk.id, "hook_event_name": name, "source": source,
                "reason": "other", "cwd": self.rig.repo, "transcript_path": talk.file}),
            files: Vec::new(),
        };
        let stored = |j: &mut Journal| Ok(j.ingest_document(&doc, None).unwrap());
        self.rig.shared.with(stored).unwrap();
    }

    /// Claude Code starts `command` in the background. Answers the call.
    fn background(&self, talk: &mut Talk, offset: i64, command: &str) -> String {
        let call = format!("toolu_{}", talk.lines.len());
        let input = json!({"command": command, "run_in_background": true});
        let result =
            json!({"stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1"});
        self.call(talk, offset, "Bash", input, result);
        call
    }

    /// Claude Code hears that the command of `call` ended. Answers what it says of it.
    fn ended(
        &self,
        talk: &mut Talk,
        offset: i64,
        call: &str,
        (status, how): (&str, &str),
    ) -> String {
        let told = format!(
            "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>{call}</tool-use-id>\n\
             <output-file>/tmp/b1.output</output-file>\n<status>{status}</status>\n\
             <summary>Background command \"Say \"hello\"\" {how}</summary>\n</task-notification>"
        );
        talk.lines.push(
            json!({"type": "queue-operation", "operation": "enqueue", "sessionId": talk.id,
            "timestamp": iso(self.base + offset), "content": told}),
        );
        told
    }

    /// Lets the host read what the conversation wrote.
    fn read(&self, talk: &Talk) {
        self.write(talk);
        self.t.pass(&self.rig.shared, true);
    }

    /// The agent writes its transcript, and nobody reads it.
    fn write(&self, talk: &Talk) {
        let text: String = talk.lines.iter().map(|l| format!("{l}\n")).collect();
        fs::write(&talk.file, text).unwrap();
    }

    /// `(id, summary, level, code of the reason)` of the edits, in the order they were made.
    fn edits(&self) -> Vec<(i64, String, String, String)> {
        self.rig.query(|c| {
            c.prepare(
                "SELECT id, summary, coalesce(json_extract(confidence, '$.level'), ''),
                        coalesce(json_extract(confidence, '$.reason.code'), '')
                 FROM events WHERE kind='edit' ORDER BY at, id",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    fn how(&self) -> Vec<(String, String)> {
        self.edits().into_iter().map(|e| (e.2, e.3)).collect()
    }

    /// The stored history of the file: the text of each version and the edit that wrote it.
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

    fn revert(&self, target: Value) -> Value {
        let reverts = Reverts::new(&self.rig.root);
        let call = |method: &str, params: Value| {
            revert::call_method(&reverts, &self.rig.shared, method, &params, now()).unwrap()
        };
        let ask = json!({"workspace": self.rig.workspace, "target": target});
        let preview = call("revert.preview", ask);
        assert_eq!(preview["ok"], true, "{preview}");
        call(
            "revert.apply",
            json!({"workspace": self.rig.workspace, "preview": preview["id"],
                "digest": preview["digest"], "retire": [], "change": "undo-1"}),
        )
    }

    /// The lines of the file that blame says `edit` wrote.
    fn lines_of(&self, edit: i64) -> Vec<usize> {
        let blame = self
            .rig
            .shared
            .with(|j| j.blame(&self.rig.workspace, "", REL, &self.disk()))
            .unwrap();
        let ranges = blame.ranges.iter().filter(|range| range.event == edit);
        ranges.flat_map(|range| range.start..=range.end).collect()
    }
}

fn exact() -> (String, String) {
    ("exact".to_owned(), "confidence.exact.driven".to_owned())
}

fn rebuilt() -> (String, String) {
    ("likely".to_owned(), "confidence.likely.rebuilt".to_owned())
}

#[test]
fn an_edit_read_while_the_file_holds_it_has_the_text_before_and_after() {
    for agent in [CLAUDE, CODEX] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 0);
        live.edit(&mut talk, 2_000, ROUND, FLOOR);
        live.read(&talk);
        let edits = live.edits();
        assert_eq!(edits[0].1, "Edited src/money.js (+1 -1)", "{agent}");
        assert_eq!(live.how(), [exact()], "{agent}");
        assert_eq!(
            live.history(),
            [
                (sha256(HEAD), None),
                (sha256(&live.disk()), Some(edits[0].0))
            ],
            "{agent}"
        );
        assert_eq!(live.lines_of(edits[0].0), [2], "{agent}");
    }
}

/// The engine's undo (docs/extension.md chapter 13) of an edit no hook captured.
#[test]
fn the_first_of_two_edits_is_undone_and_the_second_one_stays() {
    for agent in [CLAUDE, CODEX] {
        for at_once in [false, true] {
            let when = format!("{agent}, both read at once: {at_once}");
            let live = Live::new();
            let mut talk = live.talk(agent, 1, 0);
            live.edit(&mut talk, 2_000, TITLE, "// Helpers for money");
            if !at_once {
                live.read(&talk);
            }
            live.prompt(&mut talk, 9_000, "Now the sum");
            live.edit(&mut talk, 10_000, "a + b, 0)", "a + b)");
            live.end(&mut talk, 12_000);
            live.read(&talk);
            let episode = live
                .rig
                .count("SELECT id FROM episodes ORDER BY number LIMIT 1");
            live.revert(json!({"kind": "episode", "episode": episode}));
            assert_eq!(live.disk(), HEAD.replace("a + b, 0)", "a + b)"), "{when}");
        }
    }
}

#[test]
fn a_file_that_changed_again_gets_the_version_the_agent_reported() {
    for agent in [CLAUDE, CODEX] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 0);
        live.edit(&mut talk, 2_000, ROUND, FLOOR);
        let left = live.disk();
        // The same line, so the edit cannot be taken back from what the file holds now.
        live.put(&left.replace(FLOOR, "n"), 4_000);
        live.read(&talk);
        let edit = live.edits()[0].0;
        assert_eq!(live.how(), [rebuilt()], "{agent}");
        assert_eq!(
            live.history(),
            [(sha256(HEAD), None), (sha256(&left), Some(edit))],
            "{agent}"
        );
    }
}

#[test]
fn an_edit_the_file_still_has_beside_a_later_change_is_told_apart_from_it() {
    for agent in [CLAUDE, CODEX] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 0);
        live.edit(&mut talk, 2_000, ROUND, FLOOR);
        let left = live.disk();
        live.put(&(left.clone() + "// The person's line\n"), 4_000);
        live.read(&talk);
        let edit = live.edits()[0].0;
        assert_eq!(live.history()[1], (sha256(&left), Some(edit)), "{agent}");
        assert_eq!(live.lines_of(edit), [2], "{agent}");
    }
}

/// Without `originalFile` the text before is the newest version, or the change taken back.
#[test]
fn a_result_without_the_original_file_is_enough() {
    let mut live = Live::new();
    live.original = false;
    let mut talk = live.talk(CLAUDE, 1, 0);
    live.edit(&mut talk, 2_000, ROUND, FLOOR);
    let first = live.disk();
    live.edit(&mut talk, 3_000, TITLE, "// Helpers for money");
    live.read(&talk);
    let edits = live.edits();
    assert_eq!(live.how(), [rebuilt(), exact()]);
    assert_eq!(
        live.history(),
        [
            (sha256(HEAD), None),
            (sha256(&first), Some(edits[0].0)),
            (sha256(&live.disk()), Some(edits[1].0)),
        ]
    );

    // Uncommitted work of the person was in the file: `HEAD` is not what the edit was made to.
    let mut live = Live::new();
    live.original = false;
    let dirty = HEAD.to_owned() + "// Not committed\n";
    live.put(&dirty, -5_000);
    let mut talk = live.talk(CLAUDE, 1, 0);
    live.edit(&mut talk, 2_000, ROUND, FLOOR);
    live.read(&talk);
    let edit = live.edits()[0].0;
    assert_eq!(live.how(), [exact()]);
    assert_eq!(live.history().last().unwrap().1, Some(edit));
    let history = live.history();
    assert_eq!(history[history.len() - 2].0, sha256(&dirty));
    assert_eq!(live.lines_of(edit), [2]);
}

#[test]
fn an_edit_from_before_the_call_keeps_its_patch_only() {
    for agent in [CLAUDE, CODEX] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 60_000);
        live.edit(&mut talk, 2_000, ROUND, FLOOR);
        if agent == CLAUDE {
            let path = live
                .rig
                .repo
                .join("src/new.js")
                .to_string_lossy()
                .into_owned();
            let input = json!({"file_path": path, "content": "one\ntwo\n"});
            live.call(&mut talk, 3_000, "Write", input, json!({"type": "create"}));
        }
        live.read(&talk);
        let edits = live.edits();
        assert_eq!(edits[0].1, "Edited src/money.js (+1 -1)", "{agent}");
        if agent == CLAUDE {
            assert_eq!(edits[1].1, "Edited src/new.js (+2 -0)");
        }
        assert_eq!(
            live.rig.count("SELECT count(*) FROM versions"),
            0,
            "{agent}"
        );
        assert_eq!(
            live.rig.count(
                "SELECT count(*) FROM events WHERE kind='edit'
                 AND json_extract(detail, '$.patch') IS NOT NULL"
            ),
            edits.len() as i64,
            "{agent}"
        );
        // The next edit is one after the call.
        live.edit(&mut talk, 70_000, TITLE, "// Helpers for money");
        live.read(&talk);
        assert_eq!(live.how().last(), Some(&exact()), "{agent}");
    }
}

/// The transcripts of two agents are read one after the other, in whatever order.
#[test]
fn two_agents_that_edit_one_file_each_have_their_own_change() {
    for pair in [
        [CLAUDE, CLAUDE],
        [CLAUDE, CODEX],
        [CODEX, CLAUDE],
        [CODEX, CODEX],
    ] {
        for late in [false, true] {
            let when = format!("{pair:?}, the first one read last: {late}");
            let live = Live::new();
            let mut first = live.talk(pair[0], 1, 0);
            let mut second = live.talk(pair[1], 2, 0);
            live.edit(&mut first, 2_000, TITLE, "// Helpers for money");
            let middle = live.disk();
            live.edit(&mut second, 2_300, ROUND, FLOOR);
            let order = if late {
                [&second, &first]
            } else {
                [&first, &second]
            };
            for talk in order {
                live.read(talk);
            }
            let edits = live.edits();
            assert_eq!(edits.len(), 2, "{when}");
            assert_eq!(
                live.history(),
                [
                    (sha256(HEAD), None),
                    (sha256(&middle), Some(edits[0].0)),
                    (sha256(&live.disk()), Some(edits[1].0)),
                ],
                "{when}"
            );
            assert_eq!(live.lines_of(edits[0].0), [1], "{when}");
            assert_eq!(live.lines_of(edits[1].0), [2], "{when}");
            // One that got its version later had its lines from the patch.
            let twice = "SELECT count(*) - count(DISTINCT event || text) FROM line_events";
            let twice: i64 = live
                .rig
                .query(|c| c.query_row(twice, [], |r| r.get(0)).unwrap());
            assert_eq!(twice, 0, "{when}");
        }
    }
}

#[test]
fn a_change_of_the_person_between_two_edits_is_not_the_agents() {
    for agent in [CLAUDE, CODEX] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 0);
        live.edit(&mut talk, 2_000, TITLE, "// Helpers for money");
        live.read(&talk);
        live.put(&(live.disk() + "// The person's line\n"), 20_000);
        live.edit(&mut talk, 40_000, ROUND, FLOOR);
        live.read(&talk);
        let edits = live.edits();
        assert_eq!(edits.last().unwrap().1, "Edited src/money.js (+1 -1)");
        assert_eq!(live.lines_of(edits[0].0), [1], "{agent}");
        assert_eq!(live.lines_of(edits.last().unwrap().0), [2], "{agent}");
        assert_eq!(live.how(), [exact(), exact()], "{agent}");
    }
}

/// The look at the project after a command (docs/extension.md section 4.8), which the end of the
/// command in the transcript starts.
#[test]
fn the_files_a_command_changed_are_its_own_and_the_persons_beside_it_are_not() {
    for agent in [CLAUDE, CODEX] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 0);
        live.edit(&mut talk, 2_000, TITLE, "// Helpers for money");
        live.read(&talk);
        live.command(&mut talk, 5_000, 900, "npm run format");
        live.put(&live.disk().replace(ROUND, FLOOR), 5_500);
        live.end(&mut talk, 7_000);
        live.read(&talk);
        let stored = live.rig.shared.with(|j| Ok(j.scan_pending_now(now())));
        assert_eq!(stored.unwrap(), 1, "{agent}");
        let edits = live.edits();
        assert_eq!(
            edits[1].1, "Changed src/money.js (+1 \u{2212}1) by npm run format",
            "{agent}"
        );
        assert_eq!(live.lines_of(edits[0].0), [1], "{agent}");
        assert_eq!(live.lines_of(edits[1].0), [2], "{agent}");
        // Undone, the file has the edit of before.
        live.revert(json!({"kind": "edit", "event": edits[1].0}));
        assert_eq!(
            live.disk(),
            HEAD.replace(TITLE, "// Helpers for money"),
            "{agent}"
        );
    }
}

/// What the person saves while a command waits for their answer is no work of the command.
#[test]
fn a_command_that_waited_for_an_answer_changed_nothing_meanwhile() {
    let live = Live::new();
    let mut talk = live.talk(CLAUDE, 1, 0);
    live.edit(&mut talk, 2_000, TITLE, "// Helpers for money");
    live.read(&talk);
    live.command(&mut talk, 5_000, 9_000, "npm run check");
    let id = talk.lines[talk.lines.len() - 2]["message"]["content"][0]["id"].clone();
    let result = talk.lines.pop().unwrap();
    live.put(&live.disk().replace(ROUND, FLOOR), 8_000);
    talk.lines.push(
        json!({"type": "call-started", "uuid": "started", "sessionId": talk.id,
        "timestamp": iso(live.base + 13_000), "toolUseId": id, "name": "Bash", "input": {}}),
    );
    talk.lines.push(result);
    live.end(&mut talk, 15_000);
    live.read(&talk);
    live.rig
        .shared
        .with(|j| Ok(j.scan_pending_now(now())))
        .unwrap();
    let of_command: Vec<String> = live.edits().into_iter().skip(1).map(|e| e.1).collect();
    assert_eq!(of_command, Vec::<String>::new());
}

/// Two agents work in one folder, and Claude Code asks in its terminal whether a command may run. Its
/// transcript says of every call when it started: the one that waits has not, and what a command of
/// Codex writes meanwhile is not its work.
#[test]
fn a_command_that_waits_for_an_answer_takes_no_change_from_the_other_agent() {
    let live = Live::new();
    let mut claude = live.talk(CLAUDE, 1, 0);
    let mut codex = live.talk(CODEX, 2, 0);
    live.command(&mut claude, 2_000, 300, "npm run check");
    let id = claude.lines[claude.lines.len() - 2]["message"]["content"][0]["id"].clone();
    let result = claude.lines.pop().unwrap();
    claude.lines.push(
        json!({"type": "call-started", "uuid": "started", "sessionId": claude.id,
        "timestamp": iso(live.base + 2_050), "toolUseId": id, "name": "Bash", "input": {}}),
    );
    claude.lines.push(result);
    // The next one is asked about, and nobody has answered.
    live.command(&mut claude, 5_000, 4_000, "npm run build");
    claude.lines.pop().unwrap();
    live.read(&claude);
    live.calls(
        &mut codex,
        5_600,
        "text(await tools.exec_command({\"cmd\": \"npm run format\"}));",
    );
    live.put(&live.disk().replace(ROUND, FLOOR), 6_000);
    live.read(&codex);
    assert_eq!(live.look(), 0);
    assert_eq!(live.edits(), []);
    live.command(&mut codex, 5_700, 900, "npm run format");
    live.answers(
        &mut codex,
        6_700,
        "Script completed\nWall time 1.0 seconds\nOutput:\n",
    );
    live.end(&mut codex, 7_000);
    live.read(&codex);
    live.look();
    assert_eq!(
        live.told(),
        ["Changed src/money.js (+1 \u{2212}1) by npm run format"]
    );
}

/// Two agents work in one folder. The transcript of Codex tells of a command only once that has ended,
/// and before it only that a call runs: what the command writes meanwhile is not the other agent's,
/// whose last command had ended by then.
#[test]
fn what_a_command_of_codex_writes_while_it_runs_is_not_the_other_agents() {
    let live = Live::new();
    let mut claude = live.talk(CLAUDE, 1, 0);
    let mut codex = live.talk(CODEX, 2, 0);
    live.command(&mut claude, 5_000, 300, "npm run check");
    live.calls(
        &mut codex,
        5_600,
        "text(await tools.exec_command({\"cmd\": \"npm run format\"}));",
    );
    live.put(&live.disk().replace(ROUND, FLOOR), 6_000);
    live.read(&codex);
    live.read(&claude);
    assert_eq!(live.look(), 0);
    assert_eq!(live.edits(), []);
    live.command(&mut codex, 5_700, 900, "npm run format");
    live.answers(
        &mut codex,
        6_700,
        "Script completed\nWall time 1.0 seconds\nOutput:\n",
    );
    live.end(&mut codex, 7_000);
    live.read(&codex);
    live.look();
    assert_eq!(
        live.told(),
        ["Changed src/money.js (+1 \u{2212}1) by npm run format"]
    );
}

/// A call that ran no command takes nothing from the command that left something running: once the call
/// has ended, the scan of that command runs again.
#[test]
fn a_call_of_codex_without_a_command_takes_no_change_from_the_other_agent() {
    let live = Live::new();
    let mut claude = live.talk(CLAUDE, 1, 0);
    let mut codex = live.talk(CODEX, 2, 0);
    live.command(&mut claude, 5_000, 300, "npm run format");
    live.calls(
        &mut codex,
        5_600,
        "text(await tools.update_plan({\"plan\": []}));",
    );
    live.put(&live.disk().replace(ROUND, FLOOR), 6_000);
    live.read(&codex);
    live.read(&claude);
    for _ in 0..3 {
        assert_eq!(
            live.look(),
            0,
            "while the call goes on, whose it is nobody knows"
        );
    }
    live.answers(
        &mut codex,
        9_000,
        "Script completed\nWall time 3.4 seconds\nOutput:\n",
    );
    live.read(&codex);
    assert_eq!(live.look(), 1);
    assert_eq!(
        live.told(),
        ["Changed src/money.js (+1 \u{2212}1) by npm run format"]
    );
}

/// A commit that a script of Codex makes while a command of the other agent runs waits for the end of
/// that script: whose it is, only its commands say.
#[test]
fn a_commit_of_a_call_of_codex_that_runs_is_not_the_other_agents() {
    const SHA: &str = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
    // What the call of Codex turns out to have run, and whose the commit is then.
    for (command, whose) in [("git commit -qam Work", CODEX), ("npm run check", "git")] {
        let live = Live::new();
        let mut claude = live.talk(CLAUDE, 1, 0);
        let mut codex = live.talk(CODEX, 2, 0);
        let commit = || -> (String, Value) {
            let sql = "SELECT s.actor, e.detail FROM events e JOIN sessions s ON s.id=e.session
                       WHERE e.kind='commit'";
            let (actor, detail): (String, String) = live.rig.query(|c| {
                let row = c.query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?)));
                row.unwrap()
            });
            (actor, serde_json::from_str(&detail).unwrap())
        };
        live.calls(
            &mut codex,
            5_000,
            "text(await tools.exec_command({\"cmd\": \"./x\"}));",
        );
        live.command(&mut claude, 6_000, 3_000, "node import.mjs");
        live.read(&codex);
        let root = live.rig.repo.to_string_lossy().into_owned();
        live.rig
            .shared
            .with(|j| j.record_git(&root, SHA, "Work", "HEAD -> main", &[], live.base + 7_000))
            .unwrap();
        live.read(&claude);
        live.look();
        live.look();
        assert_eq!(commit().0, "git", "{command}: while the call goes on");
        live.command(&mut codex, 5_500, 2_500, command);
        live.answers(
            &mut codex,
            8_100,
            "Script completed\nWall time 3.1 seconds\nOutput:\n",
        );
        live.end(&mut codex, 8_500);
        live.read(&codex);
        live.look();
        let (actor, detail) = commit();
        assert_eq!(actor, whose, "{command}: {detail}");
        // Commands of both ran then, and neither says that it commits.
        let candidates = detail["candidates"].as_array().map_or(0, Vec::len);
        assert_eq!(candidates, if whose == "git" { 2 } else { 0 }, "{detail}");
    }
}

/// `exec_command` waits for a command only as long as its script says: the call has its output then, and
/// the command goes on. Its item comes when it has ended (a real `npm install`, 2026-12-26: 70 s after
/// a call of 1.2 s), also when the turn is over by then.
#[test]
fn a_command_of_codex_that_outlives_its_call_keeps_what_it_writes() {
    let script = "const r = await tools.exec_command({cmd:\"npm run build\",yield_time_ms:1000}); text(r.output);";
    for turn_ends in [false, true] {
        let live = Live::new();
        let mut claude = live.talk(CLAUDE, 1, 0);
        let mut codex = live.talk(CODEX, 2, 0);
        live.calls(&mut codex, 5_000, script);
        live.answers(
            &mut codex,
            6_200,
            "Script completed\nWall time 1.1 seconds\nOutput:\n",
        );
        live.command(&mut claude, 6_300, 200, "npm run check");
        live.put(&live.disk().replace(ROUND, FLOOR), 7_000);
        if turn_ends {
            live.end(&mut codex, 7_500);
        }
        live.read(&codex);
        live.read(&claude);
        assert_eq!(live.look(), 0);
        assert_eq!(live.times(), [("call-5000".to_owned(), None, true)]);
        live.command(&mut codex, 5_100, 4_000, "npm run build");
        live.read(&codex);
        live.look();
        assert_eq!(
            live.told(),
            ["Changed src/money.js (+1 \u{2212}1) by npm run build"]
        );
        // The command has times of its own, and its call none any more.
        let times = live.times();
        assert_eq!(times.len(), 1, "{times:?}");
        assert_eq!(times[0].1, Some(live.base + 9_100), "{times:?}");
        assert_ne!(times[0].0, "call-5000");
    }
}

/// A command of Claude Code in the background has a result at once, which says nothing of its end. A line
/// tells that when it comes (recorded with Claude Code 2.1.358 on 2026-12-26).
#[test]
fn a_command_in_the_background_ends_with_its_notification() {
    for (status, how, exit) in [
        ("completed", "completed (exit code 0)", json!(0)),
        ("failed", "failed with exit code 1", json!(1)),
        ("killed", "was stopped", Value::Null),
    ] {
        let live = Live::new();
        let mut claude = live.talk(CLAUDE, 1, 0);
        let command = || -> Value {
            let sql = "SELECT detail FROM events WHERE kind='command' ORDER BY id LIMIT 1";
            let detail: String = live
                .rig
                .query(|c| c.query_row(sql, [], |r| r.get(0)).unwrap());
            serde_json::from_str(&detail).unwrap()
        };
        let call = live.background(&mut claude, 5_000, "npm test");
        live.put(&live.disk().replace(ROUND, FLOOR), 9_350);
        live.command(&mut claude, 10_000, 200, "ls");
        live.read(&claude);
        assert_eq!(live.look(), 0, "{how}");
        assert_eq!(command()["exitCode"], Value::Null, "{how}");
        let told = live.ended(&mut claude, 12_000, &call, (status, how));
        live.read(&claude);
        live.look();
        // Beside a server that is stopped the person may just have changed the file.
        let its = ["Changed src/money.js (+1 \u{2212}1) by npm test"];
        let its = if exit.is_null() { &its[..0] } else { &its };
        assert_eq!(live.told(), its, "{how}");
        assert_eq!(command()["exitCode"], exit, "{how}");
        assert_eq!(live.times()[0], (call, Some(live.base + 12_000), true));
        // The line that begins the next turn tells it again: nothing is looked at a second time.
        let seq = || -> i64 {
            let sql = "SELECT seq FROM events WHERE kind='command' ORDER BY id LIMIT 1";
            live.rig
                .query(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
        };
        let before = seq();
        claude.lines.push(
            json!({"type": "user", "uuid": "told", "sessionId": claude.id, "isSidechain": false,
            "timestamp": iso(live.base + 12_100), "message": {"role": "user", "content": told}}),
        );
        live.read(&claude);
        live.look();
        assert_eq!(seq(), before, "{how}");
    }
}

/// The person called LEMON while a command of the agent still ran in the background: what it wrote right
/// before its end is its, also when the host ended before it could look.
#[test]
fn a_command_in_the_background_from_before_the_call_is_looked_at_when_it_ends() {
    for again in [false, true] {
        let live = Live::new();
        let mut claude = live.talk(CLAUDE, 1, 8_000);
        let call = live.background(&mut claude, 5_000, "npm test");
        // Somebody made a file in the same turn, before the call: its time is not looked at.
        let before = live.rig.repo.join("src/before.js");
        fs::write(&before, "one\n").unwrap();
        let file = fs::File::options().write(true).open(&before).unwrap();
        let at = Duration::from_millis((live.base + 5_350) as u64);
        file.set_modified(UNIX_EPOCH + at).unwrap();
        live.read(&claude);
        live.look();
        live.put(&live.disk().replace(ROUND, FLOOR), 11_350);
        let how = ("completed", "completed (exit code 0)");
        live.ended(&mut claude, 12_000, &call, how);
        live.read(&claude);
        if again {
            let (shared, _) = crate::subagents::restarted(&live.rig);
            shared.with(|j| Ok(j.scan_pending_now(now()))).unwrap();
        } else {
            live.look();
        }
        let its = ["Changed src/money.js (+1 \u{2212}1) by npm test"];
        assert_eq!(live.told(), its, "started again: {again}");
    }
}

/// The person calls again, to have the window in front, while a command runs or right after it: what it wrote is
/// its all the same, also when the host ended before it could look.
#[test]
fn another_call_takes_no_file_from_the_command_before_it() {
    for (called, again) in [(6_000, false), (6_000, true), (8_000, false), (8_000, true)] {
        let live = Live::new();
        let mut codex = live.talk(CODEX, 1, 0);
        live.command(&mut codex, 5_000, 2_000, "npm run format");
        live.put(&live.disk().replace(ROUND, FLOOR), 5_350);
        live.read(&codex);
        live.call_again(&codex, called);
        if again {
            let (shared, _) = crate::subagents::restarted(&live.rig);
            shared.with(|j| Ok(j.scan_pending_now(now()))).unwrap();
        } else {
            live.look();
        }
        let its = ["Changed src/money.js (+1 \u{2212}1) by npm run format"];
        assert_eq!(
            live.told(),
            its,
            "called at {called}, started again: {again}"
        );
    }
}

/// LEMON is closed while the agent goes on, and the person calls again: what it did in between is told like the
/// rest, and not like what it did before it called for the first time.
#[test]
fn what_was_done_while_lemon_was_closed_is_no_history_after_another_call() {
    let live = Live::new();
    let mut codex = live.talk(CODEX, 1, 1_000);
    live.edit(&mut codex, 500, ROUND, FLOOR);
    live.edit(&mut codex, 2_000, FLOOR, ROUND);
    live.read(&codex);
    live.edit(&mut codex, 5_000, ROUND, FLOOR);
    live.write(&codex);
    live.call_again(&codex, 8_000);
    // The reader of the next host.
    live.rig.window().pass(&live.rig.shared, true);
    let levels: Vec<_> = live
        .edits()
        .into_iter()
        .map(|(.., level, _)| level)
        .collect();
    assert_eq!(levels, ["likely", "exact", "exact"]);
}

/// The agent is ended with a server in the background, and goes on later: the server does not run any more,
/// and nothing of the person waits for its end.
#[test]
fn what_a_conversation_left_running_ended_with_it() {
    let live = Live::new();
    let mut claude = live.talk(CLAUDE, 1, 0);
    let call = live.background(&mut claude, 5_000, "npm run dev");
    live.read(&claude);
    // Of the second one nobody tells the end: it was killed.
    for (event, source, offset, ended) in [
        ("SessionStart", "compact", 6_000, None),
        ("SessionEnd", "", 7_000, None),
        ("SessionStart", "startup", 8_000, Some(8_000)),
    ] {
        live.hook(&claude, offset, event, source);
        let ended = ended.map(|offset: i64| live.base + offset);
        assert_eq!(live.times(), [(call.clone(), ended, true)], "{event}");
    }
    let call = live.background(&mut claude, 9_000, "npm run dev");
    live.read(&claude);
    live.hook(&claude, 10_000, "SessionStart", "resume");
    assert_eq!(live.times()[1], (call, Some(live.base + 10_000), true));
}

/// A command that goes on without its call can be a server, beside which the person works for hours: of the
/// commits made meanwhile only one right before its end is its, and one right after its call when its
/// text says that it commits.
#[test]
fn what_the_person_commits_beside_a_server_is_not_the_agents() {
    const COMMITS: &str = "git commit -qam A && npm run dev";
    for (agent, command, stopped, its) in [
        (CLAUDE, "npm run dev", false, [false, false, true]),
        (CLAUDE, "npm run dev", true, [false, false, false]),
        (CODEX, "npm run dev", false, [false, false, true]),
        (CLAUDE, COMMITS, false, [true, false, true]),
        (CLAUDE, COMMITS, true, [true, false, true]),
        (CODEX, COMMITS, false, [true, false, true]),
    ] {
        let live = Live::new();
        let mut talk = live.talk(agent, 1, 0);
        let call = format!("toolu_{}", talk.lines.len());
        if agent == CLAUDE {
            let input = json!({"command": command, "run_in_background": true});
            let result =
                json!({"stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1"});
            live.call(&mut talk, 5_000, "Bash", input, result);
        } else {
            let script = json!({"cmd": command, "yield_time_ms": 1000});
            live.calls(
                &mut talk,
                5_000,
                &format!("text((await tools.exec_command({script})).output);"),
            );
            live.answers(
                &mut talk,
                6_200,
                "Script completed\nWall time 1.1 seconds\nOutput:\n",
            );
        }
        live.read(&talk);
        live.look();
        let root = live.rig.repo.to_string_lossy().into_owned();
        let made = [("a", 9_000), ("b", 100_000), ("c", 295_000)];
        for (name, at) in made {
            let sha = name.repeat(40);
            live.rig
                .shared
                .with(|j| j.record_git(&root, &sha, name, "HEAD -> main", &[], live.base + at))
                .unwrap();
        }
        live.look();
        if agent == CLAUDE {
            let told = format!(
                "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>{call}</tool-use-id>\n\
                 <status>{}</status>\n\
                 <summary>Background command \"Serve\" {}</summary>\n\
                 </task-notification>",
                if stopped { "killed" } else { "completed" },
                if stopped {
                    "was stopped"
                } else {
                    "completed (exit code 0)"
                },
            );
            talk.lines
                .push(json!({"type": "queue-operation", "operation": "enqueue",
                "sessionId": talk.id, "timestamp": iso(live.base + 300_000), "content": told}));
        } else {
            live.command(&mut talk, 5_100, 294_900, command);
        }
        live.read(&talk);
        live.look();
        for ((name, _), its) in made.into_iter().zip(its) {
            let sql = "SELECT s.actor FROM events e JOIN sessions s ON s.id=e.session
                       WHERE e.kind='commit' AND json_extract(e.detail, '$.sha')=?1";
            let sha = name.repeat(40);
            let actor: String = live
                .rig
                .query(|c| c.query_row(sql, [&sha], |r| r.get(0)).unwrap());
            assert_eq!(
                actor,
                if its { agent } else { "git" },
                "{command}, {stopped}: {name}"
            );
        }
    }
}

/// Of a file that was written right after the end of a command, beside a server of the other agent, nobody
/// knows at first whether the server made it. A server never ends: after ten seconds the scan goes by the
/// command.
#[test]
fn a_server_keeps_the_change_of_another_command_for_ten_seconds() {
    let live = Live::new();
    let mut claude = live.talk(CLAUDE, 1, 0);
    let mut codex = live.talk(CODEX, 2, 0);
    let input = json!({"command": "npm run dev", "run_in_background": true});
    let result =
        json!({"stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1"});
    live.call(&mut claude, 1_000, "Bash", input, result);
    live.command(&mut codex, 5_000, 300, "npm run format");
    live.end(&mut codex, 6_000);
    let after = live.disk().replace(ROUND, FLOOR);
    live.put(&after, 5_350);
    live.read(&claude);
    live.read(&codex);
    assert_eq!(looks(&live, &after, 5_350), [0, 0, 1]);
    assert_eq!(
        live.told(),
        ["Changed src/money.js (+1 \u{2212}1) by npm run format"]
    );
}

/// The person saves a file a second after the call of a server ended: after the ten seconds it is not told as
/// the server's, and the look at the person's files takes it.
#[test]
fn what_is_written_right_after_the_call_of_a_server_is_not_the_servers() {
    let live = Live::new();
    let mut claude = live.talk(CLAUDE, 1, 0);
    let input = json!({"command": "npm run dev", "run_in_background": true});
    let result =
        json!({"stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1"});
    live.call(&mut claude, 1_000, "Bash", input, result);
    let after = live.disk().replace(ROUND, FLOOR);
    live.put(&after, 2_100);
    live.read(&claude);
    let sql = "SELECT behind FROM call_times WHERE behind>0";
    let call: i64 = (live.rig).query(|c| c.query_row(sql, [], |r| r.get(0)).unwrap());
    let since = live.base + 2_100 - call;
    assert!((1..2_000).contains(&since), "{since} ms after its call");
    assert_eq!(looks(&live, &after, 2_100), [0, 0, 0]);
    assert!(live.told().is_empty(), "{:?}", live.told());
}

/// What looks find at once, after five seconds and after twelve in a file with this text and time, however long
/// the computer takes. One at another time than now takes the clock of the disk to differ by as much.
fn looks(live: &Live, text: &str, offset: i64) -> [usize; 3] {
    let first = now();
    [0, 5_000, 12_000].map(|after_first| {
        let later = first + after_first - now();
        live.put(text, offset - later);
        let at = now() + later;
        let found = live.rig.shared.with(|j| Ok(j.scan_pending_now(at)));
        found.unwrap()
    })
}

/// Right before the end of a server another command writes a file: it is that command's, whatever scan looks
/// first, and also when the server ended by itself.
#[test]
fn what_another_command_wrote_right_before_a_server_ended_is_not_the_servers() {
    for (status, how) in [
        ("killed", "was stopped"),
        ("completed", "completed (exit code 0)"),
    ] {
        let live = Live::new();
        let mut claude = live.talk(CLAUDE, 1, 0);
        let mut codex = live.talk(CODEX, 2, 0);
        let call = format!("toolu_{}", claude.lines.len());
        let input = json!({"command": "npm run dev", "run_in_background": true});
        let result =
            json!({"stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1"});
        live.call(&mut claude, 1_000, "Bash", input, result);
        live.command(&mut codex, 60_000, 1_000, "npm run format");
        live.put(&live.disk().replace(ROUND, FLOOR), 60_500);
        let told = format!(
            "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>{call}</tool-use-id>\n\
             <status>{status}</status>\n\
             <summary>Background command \"Serve\" {how}</summary>\n</task-notification>"
        );
        claude.lines.push(
            json!({"type": "queue-operation", "operation": "enqueue", "sessionId": claude.id,
            "timestamp": iso(live.base + 60_800), "content": told}),
        );
        live.read(&claude);
        live.read(&codex);
        live.look();
        assert_eq!(
            live.told(),
            ["Changed src/money.js (+1 \u{2212}1) by npm run format"],
            "{how}"
        );
    }
}

/// A formatter that runs with the edit leaves another text than the agent wrote.
#[test]
fn a_file_that_a_formatter_changed_with_the_edit_is_the_edits_text_and_no_exact_one() {
    let live = Live::new();
    let mut talk = live.talk(CLAUDE, 1, 0);
    live.edit(&mut talk, 2_000, ROUND, "Math.floor(n*100)/100");
    let formatted = live.disk().replace("Math.floor(n*100)/100", FLOOR);
    live.put(&formatted, 2_050);
    live.read(&talk);
    let edit = live.edits()[0].0;
    assert_eq!(live.how()[0].0, "likely");
    assert_ne!(live.how()[0].1, "confidence.likely.rebuilt");
    assert_eq!(
        live.history(),
        [(sha256(HEAD), None), (sha256(&formatted), Some(edit))]
    );
}

#[test]
fn a_new_file_a_whole_text_and_a_file_that_went_have_their_versions() {
    let live = Live::new();
    let mut talk = live.talk(CLAUDE, 1, 0);
    let body = "export const zero = 0;\n";
    live.put(body, 2_000);
    let input = json!({"file_path": live.path(), "content": body});
    let result = json!({"type": "update", "filePath": live.path(), "content": body,
        "originalFile": HEAD, "structuredPatch": hunks(HEAD, body)});
    live.call(&mut talk, 2_000, "Write", input, result);
    live.read(&talk);
    // Written again and removed before the host looked: the text stands in the record.
    let again = "export const one = 1;\n";
    fs::remove_file(live.rig.repo.join(REL)).unwrap();
    let input = json!({"file_path": live.path(), "content": again});
    live.call(&mut talk, 5_000, "Write", input, json!({"type": "update"}));
    live.read(&talk);
    let edits = live.edits();
    assert_eq!(live.how()[..2], [exact(), rebuilt()]);
    assert_eq!(
        live.history()[..3],
        [
            (sha256(HEAD), None),
            (sha256(body), Some(edits[0].0)),
            (sha256(again), Some(edits[1].0)),
        ]
    );
}

/// An agent writes a whole file with CR LF and its record tells the text as it wrote it.
#[test]
fn a_whole_text_told_with_line_ends_of_windows_keeps_them_as_they_are() {
    let head = "one\r\ntwo\r\nthree\r\n";
    let left = "one\r\n2\r\nthree\r\n";
    for again in [false, true] {
        let live = Live::over(head);
        let mut talk = live.talk(CLAUDE, 1, 0);
        live.put(left, 2_000);
        let input = json!({"file_path": live.path(), "content": left});
        let result = json!({"type": "update", "filePath": live.path(), "content": left,
            "originalFile": head, "structuredPatch": []});
        live.call(&mut talk, 2_000, "Write", input, result);
        if again {
            live.put(&left.replace('2', "two again"), 4_000);
        }
        live.read(&talk);
        let edits = live.edits();
        let expected = if again { rebuilt() } else { exact() };
        assert_eq!(live.how(), [expected], "again: {again}");
        assert_eq!(
            edits[0].1,
            format!("Edited {REL} (+1 -1)"),
            "again: {again}"
        );
        assert_eq!(
            live.history()[..2],
            [(sha256(head), None), (sha256(left), Some(edits[0].0))],
            "again: {again}"
        );
    }
}

#[test]
fn line_ends_of_windows_and_a_last_line_without_one_are_kept() {
    for head in [
        "one\r\ntwo\r\nthree\r\n",
        "one\ntwo\nthree",
        "one\r\ntwo\r\nthree",
    ] {
        for again in [false, true] {
            let live = Live::over(head);
            let mut talk = live.talk(CLAUDE, 1, 0);
            let newline = if head.contains("\r\n") { "\r\n" } else { "\n" };
            let left = head.replace(&format!("two{newline}"), &format!("2{newline}2b{newline}"));
            live.put(&left, 2_000);
            live.tell(
                &mut talk,
                2_000,
                "two\n",
                "2\n2b\n",
                &head.replace("\r\n", "\n"),
            );
            if again {
                live.put(&left.replace("2b", "2c"), 4_000);
            }
            live.read(&talk);
            let expected = if again { rebuilt() } else { exact() };
            assert_eq!(live.how(), [expected], "{head:?}");
            assert_eq!(live.history()[1].0, sha256(&left), "{head:?}");
            assert_eq!(live.history()[0].0, sha256(head), "{head:?}");
        }
    }
}
