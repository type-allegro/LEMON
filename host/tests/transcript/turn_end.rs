//! The end of a turn as a transcript tells it (docs/extension.md sections 3.1 and 11.2 to 11.4), in
//! sessions no hook and no daemon tells of: an import that goes on.
use crate::support::*;
use lemonade_host::{journal::SpoolDoc, standin::iso, transcript::Transcripts};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    thread,
};

const CLAUDE: &str = "claude-code";
const CODEX: &str = "codex";
const CURSOR: &str = "cursor";
const TOOLS: [&str; 3] = [CLAUDE, CODEX, CURSOR];
const AGENT: &str = "01a29000-0000-7000-8000-0000000000b1";

/// A session of one tool whose transcript grows. It begins with one turn that ended, imported.
struct Chat {
    rig: Rig,
    tool: &'static str,
    file: PathBuf,
    reader: Transcripts,
    /// The time of the newest line, and how many lines and turns there are.
    at: Cell<i64>,
    lines: Cell<usize>,
    turns: Cell<usize>,
}

impl Chat {
    fn new(tool: &'static str) -> Chat {
        let chat = Chat::unread(tool);
        chat.prompt("Fix the table");
        chat.ends("The table is right.");
        let params = json!({"workspace": chat.rig.workspace, "path": chat.file, "change": "i-1"});
        chat.rig
            .rpc(&chat.reader, "transcript.import", params)
            .unwrap();
        assert_eq!(
            chat.state(),
            ("ended".to_owned(), "done".to_owned()),
            "{tool}"
        );
        chat
    }

    /// The transcript alone, of no turn yet.
    fn unread(tool: &'static str) -> Chat {
        let rig = Rig::new();
        let file = match tool {
            CLAUDE => rig.claude_file(AGENT),
            CODEX => {
                let dir = rig.env.codex_home.join("sessions/2026/12/22");
                fs::create_dir_all(&dir).unwrap();
                dir.join(format!("rollout-2026-12-22T09-00-00-{AGENT}.jsonl"))
            }
            _ => cursor_transcript(&rig, AGENT, Some(String::new())),
        };
        let chat = Chat {
            reader: rig.transcripts(),
            rig,
            tool,
            file,
            at: Cell::new(now() - 600_000),
            lines: Cell::new(0),
            turns: Cell::new(0),
        };
        if tool == CODEX {
            chat.write(json!({"type": "session_meta", "payload": {"id": AGENT,
                "cwd": chat.rig.repo, "originator": "codex-tui", "source": "cli"}}));
        }
        chat
    }

    /// Writes a line a second after the one before. Returns its time.
    fn write(&self, mut line: Value) -> i64 {
        let n = self.lines.get() + 1;
        let at = self.at.get() + 1000;
        self.lines.set(n);
        self.at.set(at);
        if self.tool != CURSOR {
            line["timestamp"] = json!(iso(at));
        }
        if self.tool == CLAUDE {
            line["uuid"] = json!(format!("u{n}"));
            line["sessionId"] = json!(AGENT);
            line["cwd"] = json!(self.rig.repo);
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.file)
            .unwrap();
        writeln!(file, "{line}").unwrap();
        at
    }

    /// An event of the turn that runs, as a rollout holds it.
    fn event(&self, mut payload: Value) -> i64 {
        payload["turn_id"] = json!(format!("turn-{}", self.turns.get()));
        self.write(json!({"type": "event_msg", "payload": payload}))
    }

    fn item(&self, mut item: Value) -> i64 {
        item["id"] = json!(format!("item-{}", self.lines.get()));
        self.event(json!({"type": "item_completed", "thread_id": AGENT, "item": item}))
    }

    /// A message of Claude Code with this content that ended for `stop`.
    fn message(&self, id: &str, stop: &str, content: Value) -> i64 {
        self.write(
            json!({"type": "assistant", "message": {"id": id, "role": "assistant",
            "model": "claude-opus-5-6", "content": content, "stop_reason": stop}}),
        )
    }

    fn prompt(&self, text: &str) {
        self.turns.set(self.turns.get() + 1);
        match self.tool {
            CLAUDE => {
                self.write(json!({"type": "user", "message": {"role": "user", "content": text}}));
            }
            CODEX => {
                self.event(json!({"type": "task_started"}));
                self.item(json!({"type": "UserMessage",
                    "content": [{"type": "text", "text": text}]}));
            }
            _ => {
                let text = format!("<user_query>\n{text}\n</user_query>");
                self.write(json!({"role": "user",
                    "message": {"content": [{"type": "text", "text": text}]}}));
            }
        }
    }

    /// The agent runs a command that takes no time.
    fn command(&self, command: &str) {
        match self.tool {
            CLAUDE => {
                let call = format!("toolu_{}", self.lines.get());
                self.message(
                    &format!("msg_{call}"),
                    "tool_use",
                    json!([{"type": "tool_use", "id": call, "name": "Bash",
                        "input": {"command": command}}]),
                );
                self.write(
                    json!({"type": "user", "message": {"role": "user", "content": [
                        {"type": "tool_result", "tool_use_id": call, "content": "ok"}]},
                    "toolUseResult": {"stdout": "ok", "stderr": "", "interrupted": false}}),
                );
            }
            CODEX => {
                self.item(json!({"type": "CommandExecution", "status": "completed",
                    "command": ["/bin/sh", "-lc", command], "cwd": self.rig.repo,
                    "aggregated_output": "ok\n", "exit_code": 0,
                    "duration": {"secs": 0, "nanos": 1_000_000}}));
            }
            _ => {
                self.write(json!({"role": "assistant", "message": {"content": [
                    {"type": "tool_use", "name": "Shell", "input": {"command": command}}]}}));
            }
        }
    }

    /// The agent says its last words, and the turn ends. Returns the time of its end.
    fn ends(&self, text: &str) -> i64 {
        match self.tool {
            CLAUDE => {
                let id = format!("msg_{}", self.lines.get());
                self.message(&id, "end_turn", json!([{"type": "text", "text": text}]))
            }
            CODEX => {
                self.item(json!({"type": "AgentMessage", "phase": "final_answer",
                    "content": [{"type": "Text", "text": text}]}));
                self.event(json!({"type": "task_complete", "last_agent_message": text}))
            }
            _ => {
                self.write(json!({"role": "assistant",
                    "message": {"content": [{"type": "text", "text": text}]}}));
                self.write(json!({"type": "turn_ended", "status": "success"}))
            }
        }
    }

    /// The person stops the turn in the agent.
    fn stopped(&self) -> i64 {
        match self.tool {
            CLAUDE => self.write(json!({"type": "user", "message": {"role": "user",
                "content": [{"type": "text", "text": "[Request interrupted by user]"}]}})),
            CODEX => self.event(json!({"type": "turn_aborted", "reason": "interrupted"})),
            _ => self.write(json!({"type": "turn_ended", "status": "aborted"})),
        }
    }

    /// An error ends the turn: a limit is reached, or the account does not have the model.
    fn fails(&self) -> i64 {
        let says = "You have reached your limit.";
        match self.tool {
            CLAUDE => self.write(json!({"type": "assistant", "isApiErrorMessage": true,
                "message": {"id": format!("msg_{}", self.lines.get()), "role": "assistant",
                    "model": "<synthetic>", "stop_reason": "stop_sequence",
                    "content": [{"type": "text", "text": says}]}})),
            CODEX => self.event(json!({"type": "task_complete", "last_agent_message": null,
                "error": {"message": says, "codex_error_info": "usage_limit_exceeded"}})),
            _ => self.write(json!({"type": "turn_ended", "status": "error"})),
        }
    }

    /// Claude Code starts a sub-agent that works in the background. Returns its call.
    fn launches(&self, agent: &str) -> String {
        let call = format!("toolu_{agent}");
        self.message(
            &format!("msg_{call}"),
            "tool_use",
            json!([{"type": "tool_use", "id": call, "name": "Agent", "input": {
                "description": "Find requires", "subagent_type": "Explore", "prompt": "Find them"}}]),
        );
        self.write(
            json!({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": call, "content": "Async agent launched"}]},
            "toolUseResult": {"isAsync": true, "status": "async_launched", "agentId": agent}}),
        );
        call
    }

    /// The hooks of the same call.
    fn hooks_of_launch(&self, agent: &str) {
        let input = json!({"description": "Find requires", "subagent_type": "Explore",
            "prompt": "Find them"});
        let call = json!({"tool_name": "Agent", "tool_use_id": format!("toolu_{agent}"),
            "tool_input": input});
        let mut result = call.clone();
        self.hook("PreToolUse", call);
        result["tool_response"] =
            json!({"isAsync": true, "status": "async_launched", "agentId": agent});
        self.hook("PostToolUse", result);
    }

    /// The sub-agent reports, and Claude Code starts the next turn itself.
    fn reports(&self, agent: &str) {
        self.write(
            json!({"type": "user", "message": {"role": "user", "content": format!(
                "<task-notification>\n<task-id>{agent}</task-id>\n\
                 <tool-use-id>toolu_{agent}</tool-use-id>\n<status>completed</status>\n\
                 <summary>Agent \"Find requires\" finished</summary>\n</task-notification>"
            )}}),
        );
    }

    /// The sub-agent runs a command.
    fn works(&self, agent: &str, command: &str) {
        let call = format!("toolu_{agent}_{}", self.lines.get());
        let own = |mut line: Value| {
            line["isSidechain"] = json!(true);
            line["agentId"] = json!(agent);
            self.write(line);
        };
        own(
            json!({"type": "assistant", "message": {"id": format!("msg_{call}"),
            "role": "assistant", "model": "claude-haiku-5-5", "stop_reason": "tool_use",
            "content": [{"type": "tool_use", "id": call, "name": "Bash",
                "input": {"command": command}}]}}),
        );
        own(
            json!({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": call, "content": "ok"}]},
            "toolUseResult": {"stdout": "ok", "stderr": "", "interrupted": false}}),
        );
    }

    /// The phases of the session's messages with this text.
    fn phases(&self, text: &str) -> Vec<String> {
        self.rig.query(|c| {
            c.prepare(
                "SELECT json_extract(detail, '$.phase') FROM events
                 WHERE kind='message' AND json_extract(detail, '$.text')=?1 ORDER BY id",
            )
            .unwrap()
            .query_map([text], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
        })
    }

    /// The texts of the DONE steps, without the one of the imported turn.
    fn done(&self) -> Vec<String> {
        self.rig.query(|c| {
            c.prepare("SELECT text FROM steps WHERE kind='done' ORDER BY id")
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .skip(1)
                .collect::<Result<_, _>>()
                .unwrap()
        })
    }

    /// The line with the turn's duration, which counts the sub-agents that work on.
    fn duration(&self, works: Option<i64>) {
        let mut line = json!({"type": "system", "subtype": "turn_duration", "durationMs": 6338});
        if let Some(works) = works {
            line["pendingBackgroundAgentCount"] = json!(works);
        }
        self.write(line);
    }

    /// The code of what the session says it does.
    fn says(&self) -> String {
        let session = self.rig.count("SELECT id FROM sessions");
        let shown = self
            .rig
            .shared
            .with(|j| Ok(j.session_show(session, now()).unwrap()))
            .unwrap();
        let code = &shown["session"]["now"]["text"]["code"];
        code.as_str().unwrap().to_owned()
    }

    /// Reads what the transcript gained and returns the state of the session and of its newest
    /// episode.
    fn read(&self) -> (String, String) {
        self.reader.pass(&self.rig.shared, true);
        self.state()
    }

    fn state(&self) -> (String, String) {
        self.rig.query(|c| {
            c.query_row(
                "SELECT s.state, e.state FROM sessions s JOIN episodes e ON e.session=s.id
                 ORDER BY e.started DESC, e.id DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        })
    }

    /// The conversation calls the app.
    fn calls(&self) {
        let (cwd, at) = (self.rig.repo.to_string_lossy(), self.at.get());
        self.rig.query(|c| {
            c.execute(
                "INSERT INTO called(agent, conversation, workspace, cwd, called, times, seq)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1, 1)",
                rusqlite::params![self.tool, AGENT, self.rig.workspace, cwd, at],
            )
            .unwrap()
        });
    }

    /// A hook of the tool in this session.
    fn hook(&self, name: &str, extra: Value) {
        let mut payload = json!({"session_id": AGENT, "hook_event_name": name,
            "cwd": self.rig.repo, "transcript_path": self.file});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let doc = SpoolDoc {
            v: 1,
            source: self.tool.to_owned(),
            phase: "post".to_owned(),
            at: self.at.get(),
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
}

fn is(session: &str, episode: &str) -> (String, String) {
    (session.to_owned(), episode.to_owned())
}

#[test]
fn a_turn_ends_with_the_line_that_ends_it_and_says_whether_it_was_stopped() {
    for tool in TOOLS {
        let chat = Chat::new(tool);
        chat.prompt("Now the total");
        chat.command("npm test");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        let end = chat.ends("The total is right.");
        assert_eq!(chat.read(), is("idle", "done"), "{tool}");
        if tool != CURSOR {
            let ended = "SELECT MAX(ended) FROM episodes";
            assert_eq!(chat.rig.count(ended), end, "{tool}");
        }

        chat.prompt("And the header");
        chat.command("npm test");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        chat.stopped();
        assert_eq!(chat.read(), is("idle", "interrupted"), "{tool}");
        let done = "SELECT COUNT(*) FROM episodes WHERE state='done'";
        assert_eq!(
            chat.rig.count(done),
            2,
            "{tool}: the turns before are as they were"
        );

        // A stop and the next instruction in one read.
        chat.prompt("Only the header");
        chat.stopped();
        chat.prompt("Leave the header");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        let stopped = "SELECT COUNT(*) FROM episodes WHERE state='interrupted'";
        assert_eq!(chat.rig.count(stopped), 2, "{tool}");
    }
}

/// What the agent did not finish is not done, whoever ended it, and the next instruction does not
/// make it so.
#[test]
fn a_turn_that_an_error_ended_is_not_done() {
    let cut = "SELECT COUNT(*) FROM episodes WHERE state='interrupted'";
    for tool in TOOLS {
        let chat = Chat::new(tool);
        chat.prompt("Now the total");
        chat.command("npm test");
        chat.fails();
        assert_eq!(chat.read(), is("idle", "interrupted"), "{tool}");

        // An error and the next instruction in one read.
        chat.prompt("Only the header");
        chat.fails();
        chat.prompt("Leave the header");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        assert_eq!(chat.rig.count(cut), 2, "{tool}");
        chat.ends("It is as it was.");
        assert_eq!(chat.read(), is("idle", "done"), "{tool}");
        assert_eq!(chat.rig.count(cut), 2, "{tool}");
    }
}

/// The end of the conversation is heard before the last lines of its turn are read, as after a time
/// without a host. How that turn ended is what they say, also when the conversation is open again.
#[test]
fn a_line_read_after_the_end_of_the_conversation_says_how_its_turn_ended() {
    type Then = fn(&Chat);
    let opened: Then = |chat| chat.hook("SessionStart", json!({"source": "resume"}));
    let asked: Then = |chat| {
        chat.hook("SessionStart", json!({"source": "resume"}));
        chat.prompt("Go on");
        chat.hook("UserPromptSubmit", json!({"prompt": "Go on"}));
    };
    let second = |chat: &Chat| -> String {
        chat.rig.query(|c| {
            c.query_row(
                "SELECT state FROM episodes ORDER BY started, id LIMIT 1 OFFSET 1",
                [],
                |r| r.get(0),
            )
            .unwrap()
        })
    };
    let lines: [(&str, Then); 8] = [
        ("done", |chat| {
            chat.ends("The total is right.");
        }),
        ("interrupted", |chat| {
            chat.stopped();
        }),
        ("interrupted", |chat| {
            chat.fails();
        }),
        // Nobody ended it: the terminal was closed.
        ("interrupted", |chat| chat.command("npm test")),
        // A `Stop` hook of the person's own sent the agent on, and then they stopped it.
        ("interrupted", |chat| {
            chat.ends("The total is right.");
            chat.command("npm test");
            chat.stopped();
        }),
        // It left a sub-agent at work and said its last words. Whether that still works stands in the
        // line of the duration.
        ("done", |chat| {
            chat.launches("a1");
            chat.ends("The total is right.");
            chat.duration(None);
        }),
        ("interrupted", |chat| {
            chat.launches("a1");
            chat.ends("The total is right.");
            chat.duration(Some(1));
        }),
        // A turn that was stopped has a duration too.
        ("interrupted", |chat| {
            chat.stopped();
            chat.duration(None);
        }),
    ];
    // Where it called the app its lines tell each end of a turn, else the hooks do.
    for (tool, called) in [
        (CLAUDE, true),
        (CLAUDE, false),
        (CODEX, true),
        (CODEX, false),
    ] {
        for (i, (state, last)) in lines.iter().enumerate() {
            // The rollout tells no second end of a turn, and no duration.
            if tool == CODEX && i >= 4 {
                continue;
            }
            for (then, goes_on) in [
                (None, "ended"),
                (Some(opened), "idle"),
                (Some(asked), "running"),
            ] {
                let at = format!("{tool}, called {called}, line {i}, {goes_on}");
                let chat = Chat::new(tool);
                if called {
                    chat.calls();
                }
                chat.prompt("Now the total");
                chat.command("npm run build");
                assert_eq!(chat.read(), is("running", "running"), "{at}");
                last(&chat);
                chat.at.set(chat.at.get() + 1_000);
                chat.hook("SessionEnd", json!({"reason": "other"}));
                assert_eq!(chat.state(), is("ended", "interrupted"), "{at}");
                chat.at.set(chat.at.get() + 5_000);
                if let Some(then) = &then {
                    then(&chat);
                }
                let (session, newest) = chat.read();
                assert_eq!(second(&chat), *state, "{at}");
                // The conversation stands as the person left it, also beside such a line.
                if then.is_none() {
                    assert_eq!(session, "ended", "{at}");
                }
                let is_new = goes_on == "running";
                assert_eq!(newest, if is_new { "running" } else { state }, "{at}");
            }
        }
    }
}

/// The agent's process was killed: no line tells the end of that turn. The person opens the session
/// in the agent again, and the end of the next turn counts.
#[test]
fn a_killed_agent_leaves_its_turn_open_until_the_session_goes_on() {
    for tool in TOOLS {
        let chat = Chat::new(tool);
        chat.prompt("Now the total");
        chat.command("npm test");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        chat.prompt("Go on");
        chat.ends("The total is right.");
        assert_eq!(chat.read(), is("idle", "done"), "{tool}");
        let open = "SELECT COUNT(*) FROM episodes WHERE state='running'";
        assert_eq!(chat.rig.count(open), 0, "{tool}");
    }
}

/// A `Stop` hook of the person's own can send Claude Code on after `end_turn`: the next line of the
/// agent has no instruction before it.
#[test]
fn a_turn_a_stop_hook_sends_on_runs_again() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("Now the total");
    chat.ends("The total is right.");
    assert_eq!(chat.read(), is("idle", "done"));
    chat.write(
        json!({"type": "user", "isMeta": true, "message": {"role": "user",
        "content": "Stop hook feedback:\nThe tests did not run."}}),
    );
    assert_eq!(chat.read(), is("idle", "done"), "nothing of the agent yet");
    let thinking = json!([{"type": "thinking", "thinking": "", "signature": "s"}]);
    chat.message("msg_on", "tool_use", thinking.clone());
    assert_eq!(chat.read(), is("running", "running"));
    assert_eq!(chat.rig.count("SELECT COUNT(*) FROM episodes"), 2);
    chat.command("npm test");
    let end = chat.ends("The tests passed.");
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.rig.count("SELECT MAX(ended) FROM episodes"), end);

    // Two lines of one message are one end, and a turn that goes on in the same read ends once.
    chat.prompt("And the header");
    chat.message("msg_two", "end_turn", thinking);
    chat.message(
        "msg_two",
        "end_turn",
        json!([{"type": "text", "text": "The header is right."}]),
    );
    assert_eq!(chat.read(), is("idle", "done"));
    chat.message(
        "msg_three",
        "tool_use",
        json!([{"type": "text", "text": "One more look."}]),
    );
    assert_eq!(chat.read(), is("running", "running"));
}

/// Section 9.2: the session waits, and its episode stays open until the turn Claude Code starts
/// itself once the sub-agent reported.
#[test]
fn a_turn_whose_sub_agent_works_on_leaves_its_episode_open() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("Who requires the ledger?");
    chat.launches("a1");
    chat.ends("I'll give you its answer when it is back.");
    assert_eq!(chat.read(), is("idle", "running"));
    assert_eq!(chat.says(), "now.background");
    chat.duration(Some(1));
    assert_eq!(chat.read(), is("idle", "running"));
    assert_eq!(chat.says(), "now.background");
    chat.reports("a1");
    assert_eq!(chat.read(), is("running", "running"));
    let end = chat.ends("Two files do.");
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.done");
    assert_eq!(chat.rig.count("SELECT MAX(ended) FROM episodes"), end);
    assert_eq!(chat.rig.count("SELECT COUNT(*) FROM episodes"), 2);
}

/// The duration line of a turn has the last word: no count, and the turn is over, whatever the
/// journal knows of a sub-agent that never ended. It was stopped, and nothing else says so.
#[test]
fn a_duration_line_without_a_count_ends_the_episode() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("And the header");
    chat.launches("a2");
    chat.ends("The header is right.");
    assert_eq!(chat.read(), is("idle", "running"));
    chat.duration(None);
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.done");
    let open = "SELECT COUNT(*) FROM episodes WHERE state='running'";
    assert_eq!(chat.rig.count(open), 0);
    assert_eq!(chat.phases("The header is right."), ["final"]);
    let marked =
        "SELECT COUNT(*) FROM events WHERE json_extract(detail, '$.background') IS NOT NULL";
    assert_eq!(chat.rig.count(marked), 0);
}

/// The duration line counts a sub-agent the journal has no row of: nobody could say what the session
/// waits for, nor when that is over. The turn is over, and what it said last is no outcome.
#[test]
fn a_session_does_not_wait_for_a_sub_agent_nobody_can_name() {
    let chat = Chat::new(CLAUDE);
    let interim = "I'll give you its answer when it is back.";
    chat.prompt("Who requires the ledger?");
    chat.ends(interim);
    assert_eq!(chat.read(), is("idle", "done"));
    chat.duration(Some(1));
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.idle");
    assert_eq!(chat.phases(interim), ["commentary"]);
    assert_eq!(chat.done(), [""; 0]);

    // It reports after all: the session goes on, for the same instruction.
    chat.reports("a1");
    assert_eq!(chat.read(), is("running", "running"));
    let end = chat.ends("Two files do.");
    chat.duration(None);
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.done");
    assert_eq!(chat.rig.count("SELECT COUNT(*) FROM episodes"), 2);
    assert!(chat.rig.count("SELECT MAX(ended) FROM episodes") >= end);
    assert_eq!(chat.phases(interim), ["commentary"]);
    assert_eq!(chat.phases("Two files do."), ["final"]);
    assert_eq!(chat.done(), ["Two files do."]);
}

/// The start of a sub-agent is in the journal: the session waits for it in a later instruction too,
/// also by a reader that began after it, and when one read has the start and the count.
#[test]
fn a_count_waits_for_a_sub_agent_whose_start_is_known() {
    for restarted in [false, true] {
        let mut chat = Chat::new(CLAUDE);
        chat.prompt("Who requires the ledger?");
        chat.launches("a1");
        chat.ends("I'll give you its answer when it is back.");
        chat.duration(Some(1));
        assert_eq!(chat.read(), is("idle", "running"), "in one read");
        assert_eq!(chat.says(), "now.background");
        if restarted {
            chat.reader = chat.rig.transcripts();
        }
        chat.prompt("And the header");
        assert_eq!(chat.read(), is("running", "running"));
        chat.ends("The header is right.");
        chat.duration(Some(1));
        let told = format!("restarted: {restarted}");
        assert_eq!(chat.read(), is("idle", "running"), "{told}");
        assert_eq!(chat.says(), "now.background", "{told}");
        assert_eq!(chat.phases("The header is right."), ["commentary"]);
        chat.reports("a1");
        chat.ends("Two files do.");
        chat.duration(None);
        assert_eq!(chat.read(), is("idle", "done"), "{told}");
        assert_eq!(chat.says(), "now.done", "{told}");
        assert_eq!(chat.done(), ["Two files do."], "{told}");
    }
}

/// A sub-agent that ended can be sent on. No second start tells it, but what it does then does.
#[test]
fn a_count_waits_for_a_sub_agent_that_went_on_after_its_end() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("Who requires the ledger?");
    chat.launches("a1");
    chat.works("a1", "grep -rn ledger src");
    chat.ends("I'll give you its answer when it is back.");
    chat.reports("a1");
    chat.ends("Two files do.");
    chat.duration(None);
    assert_eq!(chat.read(), is("idle", "done"));

    // One the count names, but nothing of the one that ended says it is this one.
    chat.prompt("And who requires the report?");
    chat.ends("I asked it again.");
    chat.duration(Some(1));
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.idle");
    chat.prompt("Is it at it?");
    chat.works("a1", "grep -rn report src");
    chat.ends("It is.");
    chat.duration(Some(1));
    assert_eq!(chat.read(), is("idle", "running"));
    assert_eq!(chat.says(), "now.background");
    chat.reports("a1");
    assert_eq!(chat.read(), is("running", "running"));
    assert_eq!(chat.says(), "now.thinking", "its second end has no row");
    chat.command("npm test");
    assert_eq!(chat.read(), is("running", "running"));
    assert_ne!(chat.says(), "now.background");
    chat.ends("Only the index does.");
    chat.duration(None);
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.done");
}

/// The instruction goes on with the turn that Claude Code starts itself, also when an error had ended the
/// last one. When the person had stopped it, Claude Code takes note of what is over and leaves it there.
#[test]
fn a_turn_claude_code_starts_itself_goes_on_after_an_error_and_not_after_a_stop() {
    for (is_error, during, over) in [
        (true, "running", "done"),
        (false, "interrupted", "interrupted"),
    ] {
        let chat = Chat::new(CLAUDE);
        chat.prompt("Fix the header");
        match is_error {
            true => chat.fails(),
            false => chat.stopped(),
        };
        assert_eq!(chat.read(), is("idle", "interrupted"), "{is_error}");
        chat.reports("b1");
        assert_eq!(chat.read(), is("running", during), "{is_error}");
        chat.ends("The checks are over.");
        chat.duration(None);
        assert_eq!(chat.read(), is("idle", over), "{is_error}");
    }
}

/// The `Stop` hook tells the end of the turn, and names a sub-agent the journal has no row of.
#[test]
fn a_stop_hook_waits_only_for_a_sub_agent_the_journal_knows() {
    for known in [false, true] {
        let chat = Chat::new(CLAUDE);
        let later = || chat.at.set(chat.at.get() + 1000);
        later();
        chat.hook("UserPromptSubmit", json!({"prompt": "Who requires it?"}));
        if known {
            chat.hooks_of_launch("a1");
        }
        later();
        chat.hook(
            "Stop",
            json!({"last_assistant_message": "I'll give you its answer when it is back.",
                "background_tasks": [{"id": "a1", "type": "subagent"}]}),
        );
        let (episode, code) = if known {
            ("running", "now.background")
        } else {
            ("done", "now.idle")
        };
        assert_eq!(chat.state(), is("idle", episode), "known: {known}");
        assert_eq!(chat.says(), code, "known: {known}");
    }
}

/// Where the hooks run, `Stop` ends the turn. It may come between the last words and their count.
#[test]
fn the_duration_line_of_a_session_whose_hooks_run_has_the_last_word_too() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("And the header");
    chat.hook("UserPromptSubmit", json!({"prompt": "And the header"}));
    chat.launches("a2");
    chat.ends("The header is right.");
    assert_eq!(chat.read(), is("running", "running"));
    chat.hook(
        "Stop",
        json!({"last_assistant_message": "The header is right.", "background_tasks": []}),
    );
    chat.duration(None);
    assert_eq!(chat.read(), is("idle", "done"));
    assert_eq!(chat.says(), "now.done");
}

#[test]
fn an_error_of_the_api_ends_the_turn() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("Now the total");
    assert_eq!(chat.read(), is("running", "running"));
    chat.write(
        json!({"type": "assistant", "isApiErrorMessage": true, "message": {
        "id": "e1", "role": "assistant", "model": "<synthetic>", "stop_reason": "stop_sequence",
        "content": [{"type": "text", "text": "API Error: 529 Overloaded"}]}}),
    );
    assert_eq!(chat.read(), is("idle", "interrupted"));
}

/// Recorded: codex-cli writes the command an interrupt cut after `turn_aborted`.
#[test]
fn the_command_an_interrupt_cut_does_not_run_the_codex_session_again() {
    let chat = Chat::new(CODEX);
    chat.prompt("Now the total");
    chat.stopped();
    chat.command("sleep 10");
    assert_eq!(chat.read(), is("idle", "interrupted"));
    let commands = "SELECT COUNT(*) FROM events WHERE kind='command'";
    assert_eq!(chat.rig.count(commands), 1);
    chat.prompt("Go on");
    chat.command("npm test");
    assert_eq!(chat.read(), is("running", "running"));
}

/// Where the hooks run they tell when a turn ends: `Stop` may send the agent on. No `Stop` hook
/// follows a turn the person stopped or an error cut.
#[test]
fn in_a_session_whose_hooks_run_a_line_ends_only_what_no_stop_hook_does() {
    for tool in [CLAUDE, CODEX] {
        let chat = Chat::new(tool);
        chat.prompt("Now the total");
        chat.hook("UserPromptSubmit", json!({"prompt": "Now the total"}));
        chat.ends("The total is right.");
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        chat.hook(
            "Stop",
            json!({"last_assistant_message": "The total is right."}),
        );
        assert_eq!(chat.read(), is("idle", "done"), "{tool}");

        chat.prompt("And the header");
        chat.hook("UserPromptSubmit", json!({"prompt": "And the header"}));
        assert_eq!(chat.read(), is("running", "running"), "{tool}");
        chat.stopped();
        assert_eq!(chat.read(), is("idle", "interrupted"), "{tool}");
    }
}

/// A `Stop` hook of the person's own sends the agent on, and it writes for a while before a tool call
/// tells a hook of it. The person stops it then: no `Stop` hook follows.
#[test]
fn a_turn_sent_on_after_the_stop_hook_runs_again_and_can_be_stopped() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("Now the total");
    chat.hook("UserPromptSubmit", json!({"prompt": "Now the total"}));
    chat.ends("The total is right.");
    let stop = json!({"last_assistant_message": "The total is right."});
    chat.hook("Stop", stop.clone());
    // The line that ended the turn is read after its hook, and is no older news than it.
    assert_eq!(chat.read(), is("idle", "done"));
    chat.write(
        json!({"type": "user", "isMeta": true, "message": {"role": "user",
        "content": "Stop hook feedback:\nThe tests did not run."}}),
    );
    let thinking = json!([{"type": "thinking", "thinking": "", "signature": "s"}]);
    chat.message("msg_on", "tool_use", thinking.clone());
    assert_eq!(chat.read(), is("running", "running"));
    assert_eq!(chat.rig.count("SELECT COUNT(*) FROM episodes"), 2);
    chat.ends("The tests passed.");
    assert_eq!(chat.read(), is("running", "running"), "`Stop` ends it");
    chat.hook(
        "Stop",
        json!({"last_assistant_message": "The tests passed."}),
    );
    assert_eq!(chat.read(), is("idle", "done"));

    // Sent on and stopped in one read.
    chat.message("msg_more", "tool_use", thinking);
    let end = chat.stopped();
    assert_eq!(chat.read(), is("idle", "interrupted"));
    assert_eq!(chat.rig.count("SELECT MAX(ended) FROM episodes"), end);

    // A line from before the hook tells no news of the turn that hook ended.
    chat.prompt("And the header");
    chat.hook("UserPromptSubmit", json!({"prompt": "And the header"}));
    chat.ends("One look at it.");
    let more = json!([{"type": "text", "text": "The header is right."}]);
    chat.message("msg_last", "end_turn", more);
    chat.hook("Stop", stop);
    assert_eq!(chat.read(), is("idle", "done"));
}

/// The hook tells of a call at once, the transcript of the words before it when it is read. The call
/// and the message are of the step those words are, not of the one before.
#[test]
fn the_words_before_a_call_take_it_when_they_are_read_after_its_hook() {
    let chat = Chat::new(CLAUDE);
    chat.prompt("Fix the limit");
    chat.hook("UserPromptSubmit", json!({"prompt": "Fix the limit"}));
    let words = ["Next, I'll read the ledger.", "Next, I'll run the checks."];
    for (n, said) in words.iter().enumerate() {
        let (call, id) = (format!("toolu_w{n}"), format!("msg_w{n}"));
        let input = json!({"command": format!("sed -n {n}p ledger.js")});
        chat.message(&id, "tool_use", json!([{"type": "text", "text": said}]));
        chat.message(
            &id,
            "tool_use",
            json!([{"type": "tool_use", "id": call, "name": "Bash", "input": input}]),
        );
        chat.hook(
            "PostToolUse",
            json!({"tool_name": "Bash", "tool_use_id": call, "tool_input": input,
                "tool_response": {"stdout": "ok", "stderr": "", "interrupted": false}}),
        );
        chat.read();
    }
    let told: Vec<(String, String, i64)> = chat.rig.query(|c| {
        c.prepare(
            "SELECT e.kind, s.text, e.at-s.at FROM events e LEFT JOIN steps s ON s.id=e.step
             WHERE e.kind IN ('command', 'message') AND e.episode=(SELECT MAX(id) FROM episodes)
             ORDER BY e.at, e.id",
        )
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    });
    let of = |kind: &str, said: &str, after: i64| (kind.to_owned(), said.to_owned(), after);
    assert_eq!(
        told,
        [
            of("message", words[0], 0),
            of("command", words[0], 1000),
            of("message", words[1], 0),
            of("command", words[1], 1000),
        ]
    );
}

/// The transcript writes the prompt a moment before its hook runs, and the agent's first words can be
/// read in the same pass: they are of the turn the prompt starts, at their own time.
#[test]
fn the_first_words_after_a_prompt_are_of_its_turn() {
    for tool in [CLAUDE, CODEX] {
        let chat = Chat::new(tool);
        for turn in ["Now the total", "And the header"] {
            chat.prompt(turn);
            chat.at.set(chat.at.get() + 5);
            chat.hook("UserPromptSubmit", json!({"prompt": turn}));
            chat.at.set(chat.at.get() - 800);
            let said = format!("I'll look at it: {turn}.");
            let at = if tool == CLAUDE {
                let text = json!([{"type": "text", "text": said}]);
                chat.message(&format!("msg_{turn}"), "tool_use", text)
            } else {
                chat.item(json!({"type": "AgentMessage", "phase": "commentary",
                    "content": [{"type": "Text", "text": said}]}))
            };
            chat.command("npm test");
            chat.read();
            let (summary, time): (String, i64) = chat.rig.query(|c| {
                c.query_row(
                    "SELECT p.summary, m.at FROM events m
                     JOIN events p ON p.episode=m.episode AND p.kind='prompt'
                     WHERE m.kind='message' AND m.summary LIKE '%' || ?1 || '%'",
                    [&said],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
            });
            assert!(summary.contains(turn), "{tool}: {summary}");
            assert_eq!(time, at, "{tool}: {turn}");
        }
    }
}

/// The person stops a turn whose sub-agent works on: its episode does not stay open for ever.
#[test]
fn a_stop_ends_the_episode_a_sub_agent_kept_open() {
    for hooks in [false, true] {
        let chat = Chat::new(CLAUDE);
        chat.prompt("Who requires the ledger?");
        if hooks {
            let prompt = json!({"prompt": "Who requires the ledger?"});
            chat.hook("UserPromptSubmit", prompt);
        }
        chat.launches("a1");
        if hooks {
            chat.hooks_of_launch("a1");
        }
        let reply = "I'll give you its answer when it is back.";
        chat.ends(reply);
        if hooks {
            let task = json!({"id": "a1", "type": "subagent", "status": "running",
                "description": "Find requires"});
            let stop = json!({"last_assistant_message": reply, "background_tasks": [task]});
            chat.hook("Stop", stop);
        }
        assert_eq!(chat.read(), is("idle", "running"), "hooks: {hooks}");
        chat.stopped();
        assert_eq!(chat.read(), is("idle", "interrupted"), "hooks: {hooks}");
        assert_ne!(chat.says(), "now.background", "hooks: {hooks}");
    }
}

/// The stream of a session LEMON drives says when its turns end (section 7.1).
#[test]
fn a_line_does_not_end_the_turn_of_a_driven_session() {
    for tool in [CLAUDE, CODEX] {
        let chat = Chat::unread(tool);
        let session = chat.rig.session(tool, AGENT);
        let state = || {
            chat.rig
                .query(|c| {
                    c.query_row("SELECT state FROM sessions WHERE id=?1", [session], |r| {
                        r.get::<_, String>(0)
                    })
                })
                .unwrap()
        };
        let before = state();
        chat.prompt("Fix the table");
        chat.ends("The table is right.");
        let path = json!({"workspace": chat.rig.workspace, "path": chat.file, "change": "i-1"});
        chat.rig
            .rpc(&chat.reader, "transcript.import", path)
            .unwrap();
        chat.prompt("Now the total");
        chat.stopped();
        chat.reader.pass(&chat.rig.shared, true);
        assert_eq!(state(), before, "{tool}");
        assert_eq!(
            chat.rig
                .count("SELECT COUNT(*) FROM events WHERE kind='prompt'"),
            2,
            "{tool}: its lines were read"
        );
    }
}

/// Section 11.5: a session an import fills is over from its first slice on, whatever its lines say
/// of its turns.
#[test]
fn an_import_of_ended_turns_never_shows_a_session_that_waits() {
    for tool in [CLAUDE, CODEX] {
        let chat = Chat::unread(tool);
        for turn in 0..700 {
            chat.prompt(&format!("Part {turn}"));
            chat.command("npm test");
            if turn % 7 == 3 {
                chat.stopped();
            } else {
                chat.ends(&format!("Part {turn} is right."));
            }
        }
        let params = json!({"workspace": chat.rig.workspace, "path": chat.file, "change": "i-1"});
        let shown = || {
            chat.rig.query(|c| {
                c.query_row(
                    "SELECT (SELECT state FROM sessions),
                            (SELECT COUNT(*) FROM episodes WHERE state='running'),
                            (SELECT COUNT(*) FROM episodes)",
                    [],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                        ))
                    },
                )
                .unwrap()
            })
        };
        let mut answers = Vec::new();
        thread::scope(|scope| {
            let import = scope.spawn(|| {
                chat.rig
                    .rpc(&chat.reader, "transcript.import", params)
                    .unwrap()
            });
            while !import.is_finished() {
                let (state, running, turns) = shown();
                answers.extend(state.map(|state| (state, running, turns)));
            }
            assert_eq!(import.join().unwrap()["episodes"], 700, "{tool}");
        });
        let part = answers.iter().filter(|(_, _, turns)| *turns < 700).count();
        assert!(part > 1, "{tool}: {part} answers before the last slice");
        for (state, running, turns) in &answers {
            assert_eq!(
                (state.as_str(), *running),
                ("ended", 0),
                "{tool}, {turns} turns"
            );
        }
        assert_eq!(shown(), (Some("ended".to_owned()), 0, 700), "{tool}");
        let stopped = "SELECT COUNT(*) FROM episodes WHERE state='interrupted'";
        assert_eq!(chat.rig.count(stopped), 100, "{tool}");
        chat.reader.pass(&chat.rig.shared, true);
        assert_eq!(shown().0.as_deref(), Some("ended"), "{tool}: a later read");
    }
}
