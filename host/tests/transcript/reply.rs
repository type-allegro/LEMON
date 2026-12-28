//! A Claude Code reply that both the `Stop` hook and the transcript report is one `message`
//! event, and the turn's last reply is its final message whichever channel comes first
//! (docs/extension.md sections 3.3, 4.2, 9.2 and 11.2). The hook documents and transcript lines
//! are synthetic, shaped like the committed fixtures (tests/fixtures/steps/claude-transcript.jsonl
//! and the hook payloads of Claude Code), with `/work/repo` standing for the workspace.
use super::support::*;
use lemonade_host::{journal::SpoolDoc, session::Fact, transcript::Transcripts};
use serde_json::{Value, json};
use std::{fs, io::Write, path::PathBuf};

const AGENT: &str = "3c0d9f52-7a41-4e2b-8f63-1d2e4a5b6c7d";

/// RFC 3339 in UTC with milliseconds, as Claude Code writes `timestamp`.
fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rest = ms.rem_euclid(86_400_000);
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1000 % 60,
        rest % 1000
    )
}

#[test]
fn iso_writes_the_times_claude_code_writes() {
    assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
    assert_eq!(iso(1_797_511_720_064), "2026-12-17T12:48:40.064Z");
}

/// One instruction and what the agent did for it.
struct Turn {
    prompt: &'static str,
    /// Text the agent wrote before its tool call (commentary), when it wrote one.
    commentary: Option<&'static str>,
    file: &'static str,
    /// The turn's last reply: the `Stop` hook's `last_assistant_message`.
    reply: &'static str,
    /// The first sentence of the reply: the turn's `done` step (section 9.2).
    done: &'static str,
}

const FIRST: Turn = Turn {
    prompt: "Read notes.md and tell person@example.invalid what it says.",
    commentary: Some("I will read notes.md first, then summarize it."),
    file: "notes.md",
    reply: "The notes say hi. Nothing else is in them.",
    done: "The notes say hi.",
};

const SECOND: Turn = Turn {
    prompt: "Now read todo.md.",
    commentary: Some("Reading todo.md next, as you asked."),
    file: "todo.md",
    reply: "The todo list is empty. There is nothing left to do.",
    done: "The todo list is empty.",
};

const PLAIN: Turn = Turn {
    prompt: "Read notes.md.",
    commentary: None,
    file: "notes.md",
    reply: "The notes say hi. Nothing else is in them.",
    done: "The notes say hi.",
};

/// A workspace, its Claude Code session reported by hooks and its transcript.
struct Case {
    rig: Rig,
    t: Option<Transcripts>,
    file: PathBuf,
    base: i64,
}

impl Case {
    fn new() -> Case {
        let rig = Rig::new();
        let file = rig.claude_file(AGENT);
        fs::write(&file, "").unwrap();
        // Recent enough that the transcript reader keeps the session's transcript read.
        let base = (now() / 1000) * 1000 - 600_000;
        Case {
            rig,
            t: None,
            file,
            base,
        }
    }

    /// The start of turn `n` (0-based).
    fn at(&self, n: i64) -> i64 {
        self.base + 1000 + n * 60_000
    }

    fn hook(&self, at: i64, name: &str, extra: Value) {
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
            phase: "post".to_owned(),
            at,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: vec![],
        };
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn session_start(&self) {
        self.hook(
            self.base,
            "SessionStart",
            json!({"source": "startup", "model": "claude-opus-5-6"}),
        );
    }

    /// The hooks of a turn before its end: the prompt and the read.
    fn hooks(&self, n: i64, turn: &Turn) {
        let at = self.at(n);
        self.hook(at, "UserPromptSubmit", json!({ "prompt": turn.prompt }));
        self.hook(
            at + 3000,
            "PostToolUse",
            json!({"tool_name": "Read", "tool_use_id": format!("toolu_r{n}"),
                   "tool_input": {"file_path": self.rig.repo.join(turn.file)},
                   "tool_response": {}}),
        );
    }

    fn stop(&self, n: i64, turn: &Turn) {
        self.hook(
            self.at(n) + 6000,
            "Stop",
            json!({"stop_hook_active": false, "last_assistant_message": turn.reply}),
        );
    }

    fn line(&self, at: i64, uuid: String, kind: &str, extra: Value) -> Value {
        let mut line = json!({
            "isSidechain": false, "sessionId": AGENT, "cwd": "/work/repo",
            "timestamp": iso(at), "version": "2.1.349", "gitBranch": "main",
            "type": kind, "uuid": uuid,
        });
        for (k, v) in extra.as_object().unwrap() {
            line[k] = v.clone();
        }
        line
    }

    fn assistant(&self, at: i64, uuid: String, id: String, block: Value, stop: Value) -> Value {
        self.line(
            at,
            uuid,
            "assistant",
            json!({"message": {"model": "claude-opus-5-6", "id": id, "type": "message",
                "role": "assistant", "content": [block], "stop_reason": stop,
                "usage": {"input_tokens": 2, "cache_creation_input_tokens": 120,
                          "cache_read_input_tokens": 900, "output_tokens": 40}}}),
        )
    }

    /// The transcript lines of a turn up to its last reply.
    fn head(&self, n: i64, turn: &Turn) -> Vec<Value> {
        let at = self.at(n);
        let mut lines = vec![self.line(
            at,
            format!("u-{n}"),
            "user",
            json!({"promptId": format!("p-{n}"), "permissionMode": "default",
                   "message": {"role": "user", "content": turn.prompt}}),
        )];
        if let Some(text) = turn.commentary {
            lines.push(self.assistant(
                at + 2000,
                format!("a-{n}-1"),
                format!("msg_{n}1"),
                json!({"type": "text", "text": text}),
                Value::Null,
            ));
        }
        lines.push(self.assistant(
            at + 2000,
            format!("a-{n}-2"),
            format!("msg_{n}1"),
            json!({"type": "tool_use", "id": format!("toolu_r{n}"), "name": "Read",
                   "input": {"file_path": format!("/work/repo/{}", turn.file)}}),
            json!("tool_use"),
        ));
        lines.push(self.line(
            at + 3000,
            format!("r-{n}"),
            "user",
            json!({"promptId": format!("p-{n}"),
                   "message": {"role": "user", "content": [{"tool_use_id": format!("toolu_r{n}"),
                       "type": "tool_result", "content": "hi", "is_error": false}]},
                   "toolUseResult": {"type": "text", "file": {"filePath": format!("/work/repo/{}", turn.file)}}}),
        ));
        lines.push(self.assistant(
            at + 5000,
            format!("a-{n}-3"),
            format!("msg_{n}2"),
            json!({"type": "text", "text": turn.reply}),
            Value::Null,
        ));
        lines
    }

    /// The lines Claude Code writes when the turn ended: the summary of the `Stop` hooks and
    /// the turn's duration.
    fn tail(&self, n: i64) -> Vec<Value> {
        let at = self.at(n) + 6500;
        vec![
            self.line(
                at,
                format!("s-{n}"),
                "system",
                json!({"subtype": "stop_hook_summary", "hookCount": 1,
                       "hookInfos": [{"command": "lemonade-host", "durationMs": 4}], "hookErrors": [],
                       "preventedContinuation": false, "stopReason": "", "hasOutput": false,
                       "level": "suggestion"}),
            ),
            self.line(
                at,
                format!("d-{n}"),
                "system",
                json!({"subtype": "turn_duration", "durationMs": 6500, "isMeta": false}),
            ),
        ]
    }

    /// Appends lines to the transcript and reads it.
    fn write(&mut self, lines: Vec<Value>) {
        let repo = serde_json::to_string(&self.rig.repo.to_string_lossy()).unwrap();
        let repo = &repo[1..repo.len() - 1];
        let text: String = lines
            .iter()
            .map(|l| format!("{}\n", l.to_string().replace("/work/repo", repo)))
            .collect();
        fs::OpenOptions::new()
            .append(true)
            .open(&self.file)
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
        let t = self.t.get_or_insert_with(|| self.rig.transcripts());
        t.pass(&self.rig.shared, true);
    }

    fn session(&self) -> i64 {
        self.rig.query(|c| {
            c.query_row(
                "SELECT id FROM sessions WHERE agent_session=?1",
                [AGENT],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    /// The session's replies in the order the agent wrote them: text, phase and the title of the
    /// episode they belong to.
    fn replies(&self) -> Vec<(String, Option<String>, String)> {
        let session = self.session();
        self.rig.query(|c| {
            c.prepare(
                "SELECT e.detail, COALESCE(p.title, '') FROM events e
                 LEFT JOIN episodes p ON p.id=e.episode
                 WHERE e.session=?1 AND e.kind='message' ORDER BY e.at, e.id",
            )
            .unwrap()
            .query_map([session], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .unwrap()
            .map(|row| {
                let (detail, title) = row.unwrap();
                let detail: Value = serde_json::from_str(&detail).unwrap();
                (
                    detail["text"].as_str().unwrap().to_owned(),
                    detail["phase"].as_str().map(str::to_owned),
                    title,
                )
            })
            .collect()
        })
    }

    /// The `done` steps of the session: source and text.
    fn done(&self) -> Vec<(String, String)> {
        let session = self.session();
        self.rig.query(|c| {
            c.prepare(
                "SELECT source, text FROM steps WHERE session=?1 AND kind='done' ORDER BY at, id",
            )
            .unwrap()
            .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    /// Each turn's reply is stored once, final, in its own episode; the text before its tool call
    /// is stored once, commentary; and nothing else is a message.
    fn assert_turns(&self, turns: &[&Turn]) {
        let replies = self.replies();
        let mut expected = Vec::new();
        for turn in turns {
            let title = turn.prompt.to_owned();
            if let Some(text) = turn.commentary {
                expected.push((
                    text.to_owned(),
                    Some("commentary".to_owned()),
                    title.clone(),
                ));
            }
            expected.push((turn.reply.to_owned(), Some("final".to_owned()), title));
        }
        assert_eq!(replies, expected);
    }

    /// One `done` step per turn, from the turn's final reply (section 9.2).
    fn assert_done(&self, turns: &[&Turn]) {
        let expected: Vec<(String, String)> = turns
            .iter()
            .map(|t| ("final".to_owned(), t.done.to_owned()))
            .collect();
        assert_eq!(self.done(), expected);
    }
}

/// The real run's order: the `Stop` hook stores the reply, then the transcript reports it.
fn stop_then_transcript(turns: &[&Turn]) -> Case {
    let mut case = Case::new();
    case.session_start();
    for (n, turn) in turns.iter().enumerate() {
        let n = n as i64;
        case.hooks(n, turn);
        case.stop(n, turn);
        let mut lines = case.head(n, turn);
        lines.extend(case.tail(n));
        case.write(lines);
    }
    case
}

/// The transcript reports the turn, its end included, before the `Stop` hook arrives.
fn transcript_then_stop(turns: &[&Turn]) -> Case {
    let mut case = Case::new();
    case.session_start();
    for (n, turn) in turns.iter().enumerate() {
        let n = n as i64;
        case.hooks(n, turn);
        let mut lines = case.head(n, turn);
        lines.extend(case.tail(n));
        case.write(lines);
        case.stop(n, turn);
    }
    case
}

/// The transcript holds the reply but not yet the turn's end when the `Stop` hook arrives.
fn reply_then_stop_then_end(turns: &[&Turn]) -> Case {
    let mut case = Case::new();
    case.session_start();
    for (n, turn) in turns.iter().enumerate() {
        let n = n as i64;
        case.hooks(n, turn);
        case.write(case.head(n, turn));
        case.stop(n, turn);
        case.write(case.tail(n));
    }
    case
}

#[test]
fn a_reply_the_stop_hook_stored_first_is_not_stored_again_by_the_transcript() {
    let case = stop_then_transcript(&[&PLAIN]);
    case.assert_turns(&[&PLAIN]);
    case.assert_done(&[&PLAIN]);
}

#[test]
fn a_reply_the_transcript_stored_first_is_the_turns_final_message() {
    let case = transcript_then_stop(&[&PLAIN]);
    case.assert_turns(&[&PLAIN]);
    case.assert_done(&[&PLAIN]);
}

#[test]
fn a_reply_read_before_the_turn_ended_becomes_final_when_the_stop_hook_names_it() {
    let case = reply_then_stop_then_end(&[&PLAIN]);
    case.assert_turns(&[&PLAIN]);
    case.assert_done(&[&PLAIN]);
}

#[test]
fn earlier_commentary_of_the_turn_stays_commentary_in_both_orders() {
    for case in [
        stop_then_transcript(&[&FIRST]),
        transcript_then_stop(&[&FIRST]),
        reply_then_stop_then_end(&[&FIRST]),
    ] {
        case.assert_turns(&[&FIRST]);
        case.assert_done(&[&FIRST]);
    }
}

#[test]
fn two_turns_give_one_final_reply_each_in_both_orders() {
    for case in [
        stop_then_transcript(&[&FIRST, &SECOND]),
        transcript_then_stop(&[&FIRST, &SECOND]),
        reply_then_stop_then_end(&[&FIRST, &SECOND]),
    ] {
        case.assert_turns(&[&FIRST, &SECOND]);
        case.assert_done(&[&FIRST, &SECOND]);
    }
}

#[test]
fn two_turns_of_hooks_then_the_whole_transcript_store_each_reply_once() {
    let mut case = Case::new();
    case.session_start();
    for (n, turn) in [&FIRST, &SECOND].iter().enumerate() {
        case.hooks(n as i64, turn);
        case.stop(n as i64, turn);
    }
    let mut lines = Vec::new();
    for (n, turn) in [&FIRST, &SECOND].iter().enumerate() {
        lines.extend(case.head(n as i64, turn));
        lines.extend(case.tail(n as i64));
    }
    case.write(lines);
    case.assert_turns(&[&FIRST, &SECOND]);
    case.assert_done(&[&FIRST, &SECOND]);
}

#[test]
fn the_whole_transcript_then_two_turns_of_hooks_store_each_reply_once() {
    let mut case = Case::new();
    case.session_start();
    let mut lines = Vec::new();
    for (n, turn) in [&FIRST, &SECOND].iter().enumerate() {
        lines.extend(case.head(n as i64, turn));
        lines.extend(case.tail(n as i64));
    }
    case.write(lines);
    for (n, turn) in [&FIRST, &SECOND].iter().enumerate() {
        case.hooks(n as i64, turn);
        case.stop(n as i64, turn);
    }
    case.assert_turns(&[&FIRST, &SECOND]);
    case.assert_done(&[&FIRST, &SECOND]);
}

/// Section 9.2: each turn's final message gives one `done` step with its first sentence, a claim
/// of the agent, whichever channel stored the reply first.
#[test]
fn the_done_step_of_each_turn_appears_in_both_orders() {
    for case in [
        stop_then_transcript(&[&FIRST, &SECOND]),
        transcript_then_stop(&[&FIRST, &SECOND]),
        reply_then_stop_then_end(&[&FIRST, &SECOND]),
    ] {
        case.assert_done(&[&FIRST, &SECOND]);
        let session = case.session();
        let claims = case.rig.count(&format!(
            "SELECT COUNT(*) FROM steps WHERE session={session} AND kind='done'
             AND provenance='claim' AND source='final'"
        ));
        assert_eq!(claims, 2);
    }
}

#[test]
fn reading_the_transcript_again_stores_nothing_twice() {
    let mut case = transcript_then_stop(&[&FIRST, &SECOND]);
    let before = case.rig.count("SELECT COUNT(*) FROM events");
    // A rewritten file is read from its start again (section 11.1); a new reader has no memory.
    let text = fs::read_to_string(&case.file).unwrap();
    fs::write(&case.file, "").unwrap();
    case.t = None;
    case.write(Vec::new());
    fs::write(&case.file, text).unwrap();
    case.t = None;
    case.write(Vec::new());
    assert_eq!(case.rig.count("SELECT COUNT(*) FROM events"), before);
    case.assert_turns(&[&FIRST, &SECOND]);
}

/// A driven session (section 7.2): the stream stores the reply as commentary and its `result`
/// makes it final; the `Stop` hook LEMON passes to the process and the transcript add nothing.
#[test]
fn a_driven_session_keeps_one_final_reply_from_its_stream() {
    for stop_first in [false, true] {
        let mut case = Case::new();
        let session = case.rig.session("claude-code", AGENT);
        let at = case.at(0);
        let turn = &FIRST;
        let stream = |facts: Vec<Fact>, at: i64| {
            case.rig
                .shared
                .with(|j| j.driven_facts(session, at, &facts))
                .unwrap();
        };
        stream(
            vec![
                Fact::Prompt {
                    id: None,
                    text: turn.prompt.to_owned(),
                },
                Fact::Message {
                    id: Some("msg_01".to_owned()),
                    text: turn.commentary.unwrap().to_owned(),
                    phase: Some("commentary"),
                    subagent: None,
                },
                Fact::Read {
                    call: "toolu_r0".to_owned(),
                    name: "Read".to_owned(),
                    path: Some(case.rig.repo.join(turn.file).to_string_lossy().into_owned()),
                    pattern: None,
                    subagent: None,
                },
                Fact::Message {
                    id: Some("msg_02".to_owned()),
                    text: turn.reply.to_owned(),
                    phase: Some("commentary"),
                    subagent: None,
                },
            ],
            at + 5000,
        );
        if stop_first {
            case.stop(0, turn);
        }
        stream(
            vec![Fact::Final {
                text: turn.reply.to_owned(),
            }],
            at + 5500,
        );
        if !stop_first {
            case.stop(0, turn);
        }
        case.assert_turns(&[&FIRST]);
        // Its transcript names the same messages by their IDs (msg_01 and msg_02).
        let mut lines = case.head(0, turn);
        lines.extend(case.tail(0));
        case.write(lines);
        case.assert_turns(&[&FIRST]);
    }
}

/// Codex keeps its own final from the item phase: its `Stop` hook changes no stored message.
#[test]
fn a_codex_session_keeps_its_messages_and_phases() {
    let rig = Rig::new();
    let (_, thread) = codex_rollout(&rig);
    let codex_doc = |at: i64, name: &str, extra: Value| {
        let mut payload = json!({"session_id": thread, "hook_event_name": name, "cwd": rig.repo});
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        SpoolDoc {
            v: 1,
            source: "codex".to_owned(),
            phase: "post".to_owned(),
            at,
            cwd: rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: vec![],
        }
    };
    let ingest = |doc: SpoolDoc| {
        rig.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    };
    let start = now() - 60_000;
    ingest(codex_doc(
        start,
        "SessionStart",
        json!({"source": "startup"}),
    ));
    let t = rig.transcripts();
    t.pass(&rig.shared, true);
    let messages = || -> Vec<(String, Option<String>)> {
        rig.query(|c| {
            c.prepare("SELECT detail FROM events WHERE kind='message' ORDER BY id")
                .unwrap()
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .map(|d| {
                    let d: Value = serde_json::from_str(&d.unwrap()).unwrap();
                    (
                        d["text"].as_str().unwrap().to_owned(),
                        d["phase"].as_str().map(str::to_owned),
                    )
                })
                .collect()
        })
    };
    let before = messages();
    let phases: Vec<Option<&str>> = before.iter().map(|(_, p)| p.as_deref()).collect();
    assert_eq!(
        phases,
        [
            Some("commentary"),
            Some("final"),
            Some("commentary"),
            Some("final"),
            Some("commentary")
        ],
        "{before:#?}"
    );
    // The hook reports the newest message of the session, whatever its phase: nothing changes.
    let (newest, _) = before.last().unwrap();
    ingest(codex_doc(
        start + 1000,
        "Stop",
        json!({ "last_assistant_message": newest }),
    ));
    assert_eq!(messages(), before);
}

/// What Claude Code 2.1.355 wrote of a turn that ended while its sub-agent worked in the
/// background, and of the turn it started itself when the result came (section 9.2).
const BACKGROUND: &str =
    include_str!("../journal/fixtures/claude-code-2.1.355-background-transcript.jsonl");
const INTERIM: &str = "The Explore agent is still running the `grep -n require src/index.js` search in the background. I'll give you its one-line answer when the completion notification arrives. I haven't changed anything in the repo.";
const ANSWER: &str = "`src/index.js` requires `./ledger`, `./report`, and `./storage`.";

impl Case {
    /// The lines of the recording, moved to this session and its folder, the first at `base`.
    fn background(&self) -> Vec<Value> {
        let lines: Vec<Value> = BACKGROUND
            .lines()
            .map(|l| serde_json::from_str(&l.replace("/work/shop", "/work/repo")).unwrap())
            .collect();
        lines
            .into_iter()
            .enumerate()
            .map(|(n, mut line)| {
                line["sessionId"] = json!(AGENT);
                line["timestamp"] = json!(iso(self.base + 1000 + n as i64 * 1000));
                line
            })
            .collect()
    }

    /// The `turn_duration` line of an interactive session, which says how many sub-agents still
    /// work; it leaves the count out when none does.
    fn duration(&self, at: i64, pending: Option<i64>) -> Value {
        let mut line = self.line(
            at,
            format!("d-{at}"),
            "system",
            json!({"subtype": "turn_duration", "durationMs": 6338, "isMeta": false}),
        );
        if let Some(pending) = pending {
            line["pendingBackgroundAgentCount"] = json!(pending);
        }
        line
    }

    fn told(&self) -> Vec<(String, Option<String>)> {
        let replies = self.replies().into_iter();
        replies.map(|(text, phase, _)| (text, phase)).collect()
    }

    fn count(&self, kind: &str) -> i64 {
        let session = self.session();
        self.rig.query(|c| {
            c.query_row(
                "SELECT count(*) FROM events WHERE session=?1 AND kind=?2",
                rusqlite::params![session, kind],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    /// The code of the session's words, as `session.show` gives them.
    fn says(&self) -> String {
        let session = self.session();
        self.rig
            .shared
            .with(|j| Ok(j.session_show(session, now()).unwrap()))
            .unwrap()["session"]["now"]["text"]["code"]
            .as_str()
            .unwrap()
            .to_owned()
    }
}

fn progress(text: &str) -> (String, Option<String>) {
    (text.to_owned(), Some("commentary".to_owned()))
}

fn last(text: &str) -> (String, Option<String>) {
    (text.to_owned(), Some("final".to_owned()))
}

/// Before: the interim reply was the final message with a `done` step, the session said `Done: The
/// Explore agent is still running …`, and the notification was a prompt of the person.
#[test]
fn a_turn_that_ends_while_a_sub_agent_works_in_the_background_is_not_done() {
    for hook in [false, true] {
        let mut case = Case::new();
        case.session_start();
        let mut lines = case.background();
        let rest = lines.split_off(5);
        let ended = case.base + 5000;
        if hook {
            // The `Stop` hook reports the reply before the transcript is read, and calls it the
            // turn's last.
            let prompt = lines[0]["message"]["content"].clone();
            case.hook(
                case.base + 1000,
                "UserPromptSubmit",
                json!({ "prompt": prompt }),
            );
            case.hook(ended, "Stop", json!({ "last_assistant_message": INTERIM }));
        }
        case.write(lines);
        assert_eq!(case.told(), [progress(INTERIM)], "hook: {hook}");
        assert!(case.done().is_empty(), "hook: {hook}: {:?}", case.done());
        assert_eq!(case.says(), "now.background", "hook: {hook}");
        case.write(rest);
        assert_eq!(
            case.told(),
            [progress(INTERIM), last(ANSWER)],
            "hook: {hook}"
        );
        assert_eq!(case.done().len(), 1, "hook: {hook}: {:?}", case.done());
        // Claude Code started the second turn itself: nobody asked for it.
        assert_eq!(case.count("prompt"), 1, "hook: {hook}");
    }
}

/// The `turn_duration` line of an interactive session has the last word: it counts the sub-agents
/// that work, also when the reader did not see them start, and has no count when none does.
#[test]
fn the_count_of_the_turn_s_duration_line_decides() {
    let mut case = Case::new();
    case.session_start();
    let mut lines = case.head(0, &PLAIN);
    lines.push(case.duration(case.at(0) + 6500, Some(1)));
    case.write(lines);
    assert_eq!(case.told(), [progress(PLAIN.reply)]);
    assert!(case.done().is_empty(), "{:?}", case.done());

    // A sub-agent that was stopped sends no notification; the turn after it is over all the same.
    let mut case = Case::new();
    case.session_start();
    let mut lines = case.background();
    lines.truncate(5);
    lines.push(case.duration(case.base + 5100, Some(1)));
    case.write(lines);
    assert_eq!(case.told(), [progress(INTERIM)]);
    let mut lines = case.head(1, &SECOND);
    lines.extend(case.tail(1));
    case.write(lines);
    assert_eq!(
        case.told()[1..],
        [progress(SECOND.commentary.unwrap()), last(SECOND.reply)]
    );
    assert_eq!(case.done().len(), 1, "{:?}", case.done());
}

/// The result of a sub-agent that comes while a turn runs is an attachment of that turn: the
/// reply after it is the last one.
#[test]
fn a_sub_agent_that_reported_while_the_turn_ran_holds_nothing_back() {
    let mut case = Case::new();
    case.session_start();
    let mut lines = case.background();
    let (answer, summary) = (lines[9].clone(), lines[10].clone());
    let told = lines[8]["message"]["content"].clone();
    let at = case.base + 4500;
    lines.truncate(4);
    lines.push(case.line(
        at,
        "q-1".to_owned(),
        "attachment",
        json!({"attachment": {"type": "queued_command", "commandMode": "task-notification",
            "origin": {"kind": "task-notification", "producer": "session-task"}, "prompt": told}}),
    ));
    lines.extend([answer, summary]);
    case.write(lines);
    assert_eq!(case.told(), [progress(INTERIM), last(ANSWER)]);
    assert_eq!(case.done().len(), 1, "{:?}", case.done());
}

/// The interactive run of the same: every hook Claude Code ran, and the lines of its transcript.
const HOOKS: &str = include_str!("../journal/fixtures/claude-code-2.1.355-background-hooks.jsonl");
const INTERACTIVE: &str =
    include_str!("../journal/fixtures/claude-code-2.1.355-background-interactive.jsonl");
/// When its transcript begins.
const RUN: i64 = 1_797_939_403_886;

/// One thing the interactive run told, at its time.
enum Told {
    Hook(Value),
    Line(Value),
}

impl Case {
    fn hooks_of_run(&self) -> Vec<(i64, Told)> {
        let hooks = HOOKS.lines().map(|line| {
            let mut hook: Value = serde_json::from_str(line).unwrap();
            let at = self.base + 1000 + hook["at"].as_i64().unwrap() - RUN;
            let mut payload = hook["payload"].take();
            for own in ["cwd", "session_id"] {
                payload.as_object_mut().unwrap().remove(own);
            }
            (at, Told::Hook(payload))
        });
        // Those LEMON asks for after the call (section 4.2).
        let asked = ["UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"];
        hooks
            .filter(|(_, told)| {
                matches!(told, Told::Hook(hook)
                    if asked.contains(&hook["hook_event_name"].as_str().unwrap()))
            })
            .collect()
    }

    fn lines_of_run(&self) -> Vec<(i64, Told)> {
        let lines = INTERACTIVE.lines().map(|line| {
            let mut line: Value =
                serde_json::from_str(&line.replace("/work/shop", "/work/repo")).unwrap();
            let time = line["timestamp"].as_str().unwrap();
            let ms: i64 = time[11..23]
                .split([':', '.'])
                .zip([3_600_000, 60_000, 1000, 1])
                .map(|(part, unit)| part.parse::<i64>().unwrap() * unit)
                .sum();
            let first = ((11 * 60 + 36) * 60 + 43) * 1000 + 886;
            let at = self.base + 1000 + ms - first;
            line["timestamp"] = json!(iso(at));
            line["sessionId"] = json!(AGENT);
            (at, Told::Line(line))
        });
        lines.collect()
    }

    fn tell_all(&mut self, run: Vec<(i64, Told)>) {
        for (at, told) in run {
            match told {
                Told::Hook(hook) => {
                    let name = hook["hook_event_name"].as_str().unwrap().to_owned();
                    self.hook(at, &name, hook);
                }
                Told::Line(line) => self.write(vec![line]),
            }
        }
    }

    /// The rows of the sub-agents that ended: the sentence, the description and the status.
    fn ended(&self) -> Vec<(String, String, Option<String>)> {
        let session = self.session();
        self.rig.query(|c| {
            c.prepare(
                "SELECT summary, json_extract(detail, '$.description'),
                        json_extract(detail, '$.status')
                 FROM events WHERE session=?1 AND kind='subagent'
                   AND json_extract(detail, '$.phase')='end' ORDER BY id",
            )
            .unwrap()
            .query_map([session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    fn show(&self) -> Value {
        let session = self.session();
        self.rig
            .shared
            .with(|j| Ok(j.session_show(session, now()).unwrap()))
            .unwrap()
    }
}

const SAID_ON: &str = "The Explore agent is running `sleep 20 && grep -n require src/index.js` in the background. I'll give you the list of required files in one line when it reports back.";
const SAID_LAST: &str = "src/index.js requires `./ledger`, `./report`, and `./storage`.";

fn finished() -> Vec<(String, String, Option<String>)> {
    let description = "Run grep for requires in src/index.js";
    vec![(
        format!("Finished a subagent: {description}"),
        description.to_owned(),
        None,
    )]
}

/// Before: the interim reply was final and `Done`, and the text Claude Code sent itself opened an
/// episode with the prompt `<task-notification> ...`, which the person never typed.
#[test]
fn the_hooks_alone_tell_a_turn_that_goes_on_after_its_sub_agent() {
    let mut case = Case::new();
    case.session_start();
    let mut run = case.hooks_of_run();
    let rest = run.split_off(3);
    case.tell_all(run);
    // The interim `Stop`: the work goes on, and the session says for what it waits.
    assert_eq!(case.told(), [progress(SAID_ON)]);
    assert_eq!(case.says(), "now.background");
    let shown = case.show();
    assert_eq!(shown["session"]["state"], "idle");
    assert_eq!(shown["episodes"][0]["state"], "running");
    assert!(case.ended().is_empty());
    case.tell_all(rest);
    assert_eq!(case.told(), [progress(SAID_ON), last(SAID_LAST)]);
    assert_eq!(case.count("prompt"), 1);
    assert_eq!(case.ended(), finished());
    let shown = case.show();
    assert_eq!(shown["episodes"].as_array().unwrap().len(), 1, "{shown}");
    assert_eq!(shown["episodes"][0]["state"], "done");
    let title = shown["session"]["title"].as_str().unwrap();
    assert!(title.starts_with("Use your subagent tool once"), "{title}");
    let why = shown["session"]["now"]["why"]["text"]["text"].as_str();
    assert!(!why.unwrap().contains("task-notification"), "{why:?}");
}

/// The hooks and the transcript tell the same run, whichever comes first.
#[test]
fn hooks_and_transcript_tell_the_turn_of_a_sub_agent_once() {
    for order in ["as it happened", "hooks first", "transcript first"] {
        let mut case = Case::new();
        case.session_start();
        let (mut run, lines) = (case.hooks_of_run(), case.lines_of_run());
        run.extend(lines);
        // The sort keeps the order of what it finds equal.
        run.sort_by_key(|(at, told)| match (order, told) {
            ("as it happened", _) => *at,
            ("hooks first", Told::Hook(_)) | ("transcript first", Told::Line(_)) => 0,
            _ => 1,
        });
        // The session's end comes last, as nothing of it is told after that.
        let end = run
            .iter()
            .position(|(_, told)| {
                matches!(told, Told::Hook(hook) if hook["hook_event_name"] == "SessionEnd")
            })
            .unwrap();
        let end = run.remove(end);
        case.tell_all(run);
        assert_eq!(case.told(), [progress(SAID_ON), last(SAID_LAST)], "{order}");
        assert_eq!(case.count("prompt"), 1, "{order}");
        assert_eq!(case.ended(), finished(), "{order}");
        assert_eq!(case.done().len(), 1, "{order}: {:?}", case.done());
        assert_eq!(case.says(), "now.done", "{order}");
        case.tell_all(vec![end]);
        let shown = case.show();
        assert_eq!(
            shown["episodes"].as_array().unwrap().len(),
            1,
            "{order}: {shown}"
        );
        assert_eq!(shown["episodes"][0]["state"], "done", "{order}");
    }
}

/// A sub-agent that failed or was stopped is told as that, and a command in the background opens no
/// episode either.
#[test]
fn a_notification_is_never_a_prompt_and_says_how_the_sub_agent_ended() {
    for channel in ["hook", "transcript"] {
        let mut case = Case::new();
        case.session_start();
        let turn = |case: &mut Case, n: i64, text: String| {
            let at = case.at(1) + n * 1000;
            if channel == "hook" {
                case.hook(at, "UserPromptSubmit", json!({ "prompt": text }));
            } else {
                let line = json!({"message": {"role": "user", "content": text},
                    "origin": {"kind": "task-notification"}, "promptSource": "system"});
                let line = case.line(at, format!("n-{n}"), "user", line);
                case.write(vec![line]);
            }
        };
        let told = |call: &str, status: &str, summary: &str| {
            format!(
                "<task-notification>\n<task-id>{call}</task-id>\n<tool-use-id>{call}</tool-use-id>\n\
                 <status>{status}</status>\n<summary>{summary}</summary>\n</task-notification>"
            )
        };
        case.hooks(0, &PLAIN);
        case.stop(0, &PLAIN);
        turn(
            &mut case,
            0,
            told(
                "toolu_a",
                "failed",
                "Agent \"Run the tests\" failed: \"no shell\"",
            ),
        );
        turn(
            &mut case,
            1,
            told("toolu_b", "killed", "Agent \"Look around\" was stopped"),
        );
        turn(
            &mut case,
            2,
            told(
                "toolu_c",
                "completed",
                "Background command \"npm run build\" completed (exit code 0)",
            ),
        );
        assert_eq!(case.count("prompt"), 1, "{channel}");
        let row = |said: &str, name: &str, status: &str| {
            (
                format!("{said}: {name}"),
                name.to_owned(),
                Some(status.to_owned()),
            )
        };
        assert_eq!(
            case.ended(),
            [
                row("A subagent failed", "Run the tests", "failed"),
                row("A subagent was stopped", "Look around", "killed"),
            ],
            "{channel}"
        );
        let shown = case.show();
        assert_eq!(shown["episodes"].as_array().unwrap().len(), 1, "{channel}");
        // Claude Code works on in the episode it had ended.
        assert_eq!(shown["episodes"][0]["state"], "running", "{channel}");
    }
}
