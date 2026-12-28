//! Lines of a transcript that are read after a newer report of their session (docs/extension.md
//! sections 3.3 and 11.1): LEMON was connected in the middle of a session, or a hook was faster than
//! the reader. They stand in their own turns with the times of those, and what the session is now
//! stays what the newest report said. Synthetic lines and documents of the three tools.
use super::support::*;
use lemonade_host::{journal::SpoolDoc, transcript::Transcripts};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, UNIX_EPOCH},
};

const TOOLS: [&str; 3] = ["claude-code", "codex", "cursor"];

struct Chat {
    rig: Rig,
    t: Transcripts,
    tool: &'static str,
    agent: String,
    path: PathBuf,
    /// The time every offset below counts from: some minutes ago.
    t0: i64,
    calls: usize,
}

fn time(at: i64) -> String {
    let of_day = at.rem_euclid(86_400_000);
    let (minutes, millis) = (of_day / 60_000, of_day % 60_000);
    let days = at.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year}-{month:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        doy - (153 * mp + 2) / 5 + 1,
        minutes / 60,
        minutes % 60,
        millis / 1000,
        millis % 1000
    )
}

impl Chat {
    fn new(tool: &'static str) -> Chat {
        let rig = Rig::new();
        let (path, agent) = match tool {
            "claude-code" => {
                let path = rig.claude_file("late");
                fs::write(&path, "").unwrap();
                (path, "late".to_owned())
            }
            "codex" => {
                let (path, thread) = codex_rollout(&rig);
                let text = fs::read_to_string(&path).unwrap();
                fs::write(&path, format!("{}\n", text.lines().next().unwrap())).unwrap();
                (path, thread)
            }
            _ => {
                let path = cursor_transcript(&rig, "late", Some(String::new()));
                (path, "late".to_owned())
            }
        };
        Chat {
            t: rig.transcripts(),
            rig,
            tool,
            agent,
            path,
            t0: now() - 600_000,
            calls: 0,
        }
    }

    /// Adds a line; for Cursor, whose lines have no time, the file is of that time.
    fn line(&self, at: i64, mut line: Value) {
        if self.tool != "cursor" {
            line["timestamp"] = json!(time(self.t0 + at));
        }
        let mut text = fs::read_to_string(&self.path).unwrap();
        text.push_str(&format!("{line}\n"));
        fs::write(&self.path, text).unwrap();
        fs::File::options()
            .write(true)
            .open(&self.path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis((self.t0 + at) as u64))
            .unwrap();
    }

    fn prompt(&self, at: i64, text: &str) {
        let line = match self.tool {
            "claude-code" => json!({"type": "user", "uuid": format!("u{at}"),
                "sessionId": self.agent, "cwd": self.rig.repo,
                "message": {"role": "user", "content": text}}),
            "codex" => json!({"type": "event_msg", "payload": {"type": "item_completed",
                "thread_id": self.agent, "turn_id": format!("turn-{at}"),
                "item": {"type": "UserMessage", "id": format!("user-{at}"),
                    "content": [{"type": "text", "text": text, "text_elements": []}]}}}),
            _ => json!({"role": "user", "message": {"content": [{"type": "text",
                "text": format!("<user_query>\n{text}\n</user_query>")}]}}),
        };
        self.line(at, line);
    }

    /// A command the agent ran.
    fn command(&mut self, at: i64) {
        self.calls += 1;
        let (id, command) = (format!("call-{}", self.calls), format!("ls {}", self.calls));
        match self.tool {
            "claude-code" => {
                self.line(
                    at,
                    json!({"type": "assistant", "uuid": format!("a{id}"), "message": {
                        "id": format!("msg-{id}"), "role": "assistant", "model": "claude-sonnet-5-6",
                        "content": [{"type": "tool_use", "id": id, "name": "Bash",
                            "input": {"command": command}}]}}),
                );
                self.line(
                    at,
                    json!({"type": "user", "uuid": format!("r{id}"),
                        "toolUseResult": {"stdout": "a", "stderr": "", "interrupted": false},
                        "message": {"role": "user", "content": [{"type": "tool_result",
                            "tool_use_id": id, "content": "a"}]}}),
                );
            }
            "codex" => self.line(
                at,
                json!({"type": "event_msg", "payload": {"type": "item_completed",
                    "thread_id": self.agent, "turn_id": "turn",
                    "item": {"type": "CommandExecution", "id": id, "command": ["ls", id],
                        "cwd": self.rig.repo, "status": "completed", "exit_code": 0,
                        "aggregated_output": "a", "duration": {"secs": 0, "nanos": 1000}}}}),
            ),
            _ => self.line(
                at,
                json!({"role": "assistant", "message": {"content": [{"type": "tool_use",
                    "name": "Shell", "input": {"command": command}}]}}),
            ),
        }
    }

    fn hook(&self, at: i64, name: &str, extra: Value) {
        let mut payload = match self.tool {
            "cursor" => json!({"conversation_id": self.agent, "generation_id": format!("g-{at}"),
                "workspace_roots": [self.rig.repo]}),
            _ => json!({"session_id": self.agent, "cwd": self.rig.repo,
                "transcript_path": self.path, "permission_mode": "default"}),
        };
        payload["hook_event_name"] = json!(name);
        let extra = extra.as_object().unwrap().clone();
        payload.as_object_mut().unwrap().extend(extra);
        let doc = SpoolDoc {
            v: 1,
            source: self.tool.to_owned(),
            phase: "post".to_owned(),
            at: self.t0 + at,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: Vec::new(),
        };
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn prompted(&self, at: i64, text: &str) {
        let name = if self.tool == "cursor" {
            "beforeSubmitPrompt"
        } else {
            "UserPromptSubmit"
        };
        self.hook(at, name, json!({"prompt": text}));
    }

    fn stopped(&self, at: i64) {
        if self.tool == "cursor" {
            self.hook(at, "stop", json!({"status": "completed"}));
        } else {
            self.hook(at, "Stop", json!({}));
        }
    }

    fn read(&self) {
        self.t.pass(&self.rig.shared, true);
    }

    fn state(&self) -> String {
        self.rig.query(|c| {
            c.query_row("SELECT state FROM sessions", [], |r| r.get(0))
                .unwrap()
        })
    }

    /// Each turn: its instruction, its state, when it began and ended, and its commands.
    fn turns(&self) -> Vec<(String, String, i64, Option<i64>, i64)> {
        self.rig.query(|c| {
            c.prepare(
                "SELECT title, state, started, ended, commands FROM episodes ORDER BY started, id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, i64>(2)? - self.t0,
                    r.get::<_, Option<i64>>(3)?.map(|at| at - self.t0),
                    r.get(4)?,
                ))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }
}

fn turn(
    title: &str,
    state: &str,
    started: i64,
    ended: Option<i64>,
    commands: i64,
) -> (String, String, i64, Option<i64>, i64) {
    (title.to_owned(), state.to_owned(), started, ended, commands)
}

/// LEMON is connected in the middle of a session: the hooks tell a new instruction, and the reader
/// then finds the turns from before.
#[test]
fn the_turns_from_before_connect_end_where_the_next_one_began() {
    // Cursor's lines have no time of their own: its older turns have the time of the file.
    for tool in ["claude-code", "codex"] {
        for stop in [false, true] {
            let mut chat = Chat::new(tool);
            for (at, text) in [(0, "First"), (10_000, "Second"), (20_000, "Third")] {
                chat.prompt(at, text);
                chat.command(at + 2_000);
            }
            chat.prompted(300_000, "Now");
            if stop {
                chat.stopped(310_000);
            }
            chat.read();
            let (state, now, ended) = if stop {
                ("idle", "done", Some(310_000))
            } else {
                ("running", "running", None)
            };
            assert_eq!(
                chat.turns(),
                [
                    turn("First", "done", 0, Some(10_000), 1),
                    turn("Second", "done", 10_000, Some(20_000), 1),
                    turn("Third", "done", 20_000, Some(300_000), 1),
                    turn("Now", now, 300_000, ended, 0),
                ],
                "{tool}, answered: {stop}"
            );
            assert_eq!(chat.state(), state, "{tool}");
        }
    }
}

/// Cursor writes the end of a turn into its transcript: a turn from before Connect ends there, not
/// where the next one began.
#[test]
fn a_turn_from_before_connect_ends_where_its_transcript_says() {
    let mut chat = Chat::new("cursor");
    chat.prompt(10_000, "First");
    chat.command(10_000);
    chat.line(10_000, json!({"type": "turn_ended", "status": "success"}));
    chat.prompted(300_000, "Now");
    chat.read();
    let first = turn("First", "done", 10_000, Some(10_000), 1);
    let now = turn("Now", "running", 300_000, None, 0);
    assert_eq!(chat.turns(), [first, now]);
    assert_eq!(chat.state(), "running");
}

/// A turn that ended by its own Stop keeps that end, and one whose end moves is told to a client
/// together with the turn that moved it.
#[test]
fn only_a_later_end_is_pulled_forward() {
    for tool in ["claude-code", "codex"] {
        let chat = Chat::new(tool);
        chat.prompted(0, "First");
        chat.stopped(1_000);
        chat.prompted(100_000, "Last");
        chat.prompt(0, "First");
        chat.prompt(50_000, "Second");
        chat.read();
        assert_eq!(
            chat.turns(),
            [
                turn("First", "done", 0, Some(1_000), 0),
                turn("Second", "done", 50_000, Some(100_000), 0),
                turn("Last", "running", 100_000, None, 0),
            ],
            "{tool}"
        );
        chat.prompt(70_000, "Third");
        chat.read();
        let turns = chat.turns();
        assert_eq!(turns[0], turn("First", "done", 0, Some(1_000), 0), "{tool}");
        assert_eq!(turns[1], turn("Second", "done", 50_000, Some(70_000), 0));
        assert_eq!(turns[2], turn("Third", "done", 70_000, Some(100_000), 0));
        let numbers = chat.rig.query(|c| {
            let one = |title: &str| -> i64 {
                c.query_row("SELECT seq FROM episodes WHERE title=?1", [title], |r| {
                    r.get(0)
                })
                .unwrap()
            };
            (one("Second"), one("Third"))
        });
        assert_eq!(numbers.0, numbers.1, "{tool}: one change for a client");
    }
}

/// The Stop hook is faster than the reader: a line from before it changes nothing of the state,
/// one after it does.
#[test]
fn a_stop_between_two_lines_of_one_block_stands() {
    for tool in TOOLS {
        let mut chat = Chat::new(tool);
        chat.prompted(0, "First");
        chat.prompt(0, "First");
        chat.command(1_000);
        chat.read();
        assert_eq!(chat.state(), "running", "{tool}");
        chat.command(2_000);
        chat.stopped(3_000);
        chat.read();
        assert_eq!(chat.state(), "idle", "{tool}: the agent answered already");
        assert_eq!(
            chat.turns(),
            [turn("First", "done", 0, Some(3_000), 2)],
            "{tool}"
        );
        // Other reports move the session on while the next turn starts.
        chat.rig
            .query(|c| c.execute("UPDATE sessions SET updated=updated+60000", []))
            .unwrap();
        chat.prompt(20_000, "Second");
        chat.read();
        assert_eq!(chat.state(), "running", "{tool}: a new instruction");
    }
}

/// The same for a session that ended, and for one that is resumed where no hook runs.
#[test]
fn an_ended_session_stays_ended_until_a_newer_line() {
    for tool in TOOLS {
        let mut chat = Chat::new(tool);
        chat.prompted(0, "First");
        let end = if tool == "cursor" {
            "sessionEnd"
        } else {
            "SessionEnd"
        };
        chat.hook(5_000, end, json!({"reason": "exit"}));
        chat.prompt(0, "First");
        chat.command(2_000);
        chat.read();
        assert_eq!(chat.state(), "ended", "{tool}");
        // A line of the very millisecond of the end is from before it, the next one is not.
        chat.command(5_000);
        chat.read();
        assert_eq!(chat.state(), "ended", "{tool}");
        chat.prompt(5_001, "Second");
        chat.command(5_001);
        chat.read();
        assert_eq!(chat.state(), "running", "{tool}");
    }
}

/// Only lines tell of the session: each newer one counts, also two of one millisecond.
#[test]
fn a_session_without_hooks_runs_with_its_lines() {
    for tool in TOOLS {
        let mut chat = Chat::new(tool);
        chat.prompt(0, "First");
        chat.command(1_000);
        let params = json!({"workspace": chat.rig.workspace, "path": chat.path, "change": "one"});
        chat.rig.rpc(&chat.t, "transcript.import", params).unwrap();
        assert_eq!(chat.state(), "ended", "{tool}");
        chat.prompt(30_000, "Second");
        chat.command(30_000);
        chat.read();
        assert_eq!(chat.state(), "running", "{tool}");
        chat.command(30_000);
        chat.command(31_000);
        chat.read();
        assert_eq!(chat.state(), "running", "{tool}");
        let turns = chat.turns();
        assert_eq!(turns.len(), 2, "{tool}: {turns:?}");
        assert_eq!((turns[1].1.as_str(), turns[1].4), ("running", 3), "{tool}");
    }
}
