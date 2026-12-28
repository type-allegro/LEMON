//! C26 to C29: the sub-agents of a Claude Code session (docs/extension.md sections 4.2, 11.2, 11.5
//! and 17.2). A real session of Claude Code 2.1.355 with one sub-agent in the background: every
//! hook payload, the session's own transcript and the file the sub-agent has beside it. The
//! recording is told again at a time of today, in every order the channels can have.
use super::support::*;
use lemonade_host::{
    journal::{Shared, SpoolDoc, SpoolFile},
    standin::iso,
    transcript::{Options, Transcripts},
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

const SESSION: &str = "9ca62ee9-f9c6-43ef-98ab-e7fc6dd94587";
const AGENT: &str = "a52820bb3f180e749";
const CALL: &str = "toolu_01YC2EJGDuurMLjyrBZBkJLL";
/// 2026-12-22T11:00:00Z, the hour the session was recorded in.
const HOUR: i64 = 1_797_937_200_000;
/// The recorded moments, from the start of the hour: the person's prompt, the sub-agent's call, the
/// end of the first turn, the end of the sub-agent and that of the session.
const PROMPT: i64 = 2_203_800;
const LAUNCHED: i64 = 2_208_940;
const TURN_OVER: i64 = 2_211_000;
const AGENT_OVER: i64 = 2_232_260;
const OVER: i64 = 2_300_000;

/// The time of a recorded `timestamp`, from the start of the hour.
fn moment(text: &str) -> i64 {
    let clock = text.strip_prefix("2026-12-22T11:").unwrap();
    let (minutes, seconds) = clock.trim_end_matches('Z').split_once(':').unwrap();
    let seconds: f64 = seconds.parse().unwrap();
    minutes.parse::<i64>().unwrap() * 60_000 + (seconds * 1000.0).round() as i64
}

/// The recorded session in a workspace of its own, told up to a moment.
struct Told {
    rig: Rig,
    /// The start of the hour of the recording, as it is told now.
    hour: i64,
    main: PathBuf,
    /// How far each channel has told.
    said: RefCell<[i64; 3]>,
}

impl Told {
    fn new() -> Told {
        let rig = Rig::new();
        let main = rig.claude_file(SESSION);
        let hour = (now() / 1000) * 1000 - 3_600_000;
        Told {
            rig,
            hour,
            main,
            said: RefCell::new([0; 3]),
        }
    }

    fn sub(&self, agent: &str) -> PathBuf {
        let dir = self.main.with_extension("").join("subagents");
        fs::create_dir_all(&dir).unwrap();
        dir.join(format!("agent-{agent}.jsonl"))
    }

    fn fixture(&self, name: &str) -> Vec<Value> {
        let cwd = serde_json::to_string(&self.rig.repo).unwrap();
        fs::read_to_string(format!("{FIXTURES}/claude-code-2.1.355-agent-{name}.jsonl"))
            .unwrap()
            .replace("\"/work/repo\"", &cwd)
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    /// Appends the lines of a transcript the agent wrote until `until`. A line without a time comes
    /// with the one before it.
    fn lines(&self, name: &str, path: &Path, from: i64, until: i64) {
        let mut at = 0;
        let mut text = String::new();
        for mut line in self.fixture(name) {
            if let Some(time) = line["timestamp"].as_str().map(moment) {
                at = time;
                line["timestamp"] = json!(iso(self.hour + time));
            }
            if (from..until).contains(&at) {
                text.push_str(&format!("{line}\n"));
            }
        }
        append(path, &text);
    }

    fn hooks(&self, until: i64) {
        let from = std::mem::replace(&mut self.said.borrow_mut()[0], until);
        for hook in self.fixture("hooks") {
            let at = hook["at"].as_i64().unwrap() - HOUR;
            // Connect writes no hook for these two (section 4.2).
            let event = hook["event"].as_str().unwrap();
            if (from..until).contains(&at) && !event.starts_with("Subagent") {
                self.hook(at, hook["payload"].clone(), vec![]);
            }
        }
    }

    fn hook(&self, at: i64, payload: Value, files: Vec<SpoolFile>) {
        let pre = payload["hook_event_name"] == "PreToolUse";
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: if pre { "pre" } else { "post" }.to_owned(),
            at: self.hour + at,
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

    /// What the session wrote until `until`, in its own file and in that of its sub-agent.
    fn writes(&self, until: i64) {
        self.writes_own(until);
        self.writes_sub(until);
    }

    fn writes_own(&self, until: i64) {
        let from = std::mem::replace(&mut self.said.borrow_mut()[1], until);
        self.lines("session", &self.main, from, until);
    }

    fn writes_sub(&self, until: i64) {
        let from = std::mem::replace(&mut self.said.borrow_mut()[2], until);
        self.lines("sub", &self.sub(AGENT), from, until);
    }

    fn pass(&self, t: &Transcripts) {
        t.pass(&self.rig.shared, true);
    }

    fn rows(&self) -> Vec<String> {
        rows(&self.rig.shared)
    }

    fn usage(&self) -> Value {
        let session = self.rig.count("SELECT MAX(id) FROM sessions");
        lemonade_host::usage::call_method(
            &self.rig.shared,
            "usage.show",
            &json!({"workspace": self.rig.workspace, "session": session}),
            now(),
        )
        .unwrap()["usage"]
            .clone()
    }

    fn import(&self, t: &Transcripts, path: &Path, change: &str) -> Result<Value, String> {
        self.rig.rpc(
            t,
            "transcript.import",
            json!({"workspace": self.rig.workspace, "path": path, "change": change}),
        )
    }
}

fn append(path: &Path, text: &str) {
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

/// A new host process over the rig's root.
pub fn restarted(rig: &Rig) -> (Shared, Transcripts) {
    let options = Options {
        probe_billing: false,
        attach: false,
    };
    (
        Shared::open(&rig.root),
        Transcripts::with_env(&rig.root, options, rig.env.clone()),
    )
}

/// What the journal says of sub-agents and of calls, in the order it happened: the summary, and
/// whose it is. The row of a sub-agent names the agent and its type. Its end and the turn the end
/// begins are told elsewhere (`host/tests/session`).
fn rows(shared: &Shared) -> Vec<String> {
    let sql = "SELECT CASE WHEN json_extract(detail, '$.name')='thinking' THEN 'Thought'
                 ELSE summary END
               || COALESCE(' <' || json_extract(detail, '$.subagent') || '>', '')
               || COALESCE(' = ' || json_extract(detail, '$.agent'), '')
               || COALESCE(' (' || json_extract(detail, '$.type') || ')', '')
               FROM events
               WHERE kind IN ('command', 'read', 'edit', 'tool')
                 OR json_extract(detail, '$.subagent') IS NOT NULL
                 OR json_extract(detail, '$.phase')='start' AND kind='subagent'
               ORDER BY at, id";
    shared
        .with(|j| {
            Ok(j.db_for_tests()
                .prepare(sql)
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap())
        })
        .unwrap()
}

fn owned(list: &[&str]) -> Vec<String> {
    list.iter().map(|row| (*row).to_owned()).collect()
}

const STARTED: &str = "Started a subagent: Run grep for requires in src/index.js = \
                       a52820bb3f180e749 (Explore)";
const RAN: &str = "Ran sleep 20 and 1 more <a52820bb3f180e749>";
const THOUGHT: &str = "Thought <a52820bb3f180e749>";
const SAID: &str = "Sub-agent: src/index.js requires `./ledger`, `./report`, and `./storage` (the \
                    local modules are relative to `src/`). <a52820bb3f180e749>";

#[test]
fn c27_the_hooks_tell_a_subagent_from_its_start_and_mark_its_calls() {
    let told = Told::new();
    told.hooks(LAUNCHED - 40);
    // Before the call had a result: nobody named the agent yet, so the row has the call's ID.
    assert_eq!(
        told.rows(),
        [STARTED.replace(AGENT, CALL)],
        "at the start of the call"
    );
    told.hooks(AGENT_OVER);
    assert_eq!(told.rows(), owned(&[STARTED, RAN]));
    // The result of a sub-agent in the background comes at once and is no end of it.
    assert_eq!(
        told.rig
            .count("SELECT COUNT(*) FROM events WHERE kind='subagent'"),
        1
    );
}

#[test]
fn c27_a_subagent_the_session_waits_for_ends_with_its_result() {
    let told = Told::new();
    let call = |event: &str, extra: Value| {
        let mut payload = json!({"session_id": SESSION, "hook_event_name": event,
            "cwd": told.rig.repo, "tool_name": "Task", "tool_use_id": CALL,
            "tool_input": {"description": "Look around", "subagent_type": "Explore", "prompt": "x"}});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        payload
    };
    told.hook(PROMPT, call("PreToolUse", json!({})), vec![]);
    let result = json!({"tool_response": {"status": "completed", "agentId": AGENT}});
    told.hook(PROMPT + 5000, call("PostToolUse", result), vec![]);
    let rows: Vec<String> = told.rig.query(|c| {
        c.prepare(
            "SELECT summary || ' ' || json_extract(detail, '$.phase') || ' '
             || json_extract(detail, '$.agent') || ' ' || json_extract(detail, '$.type')
             FROM events WHERE kind='subagent' ORDER BY id",
        )
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    });
    assert_eq!(
        rows,
        [
            format!("Started a subagent: Look around start {AGENT} Explore"),
            format!("Finished a subagent: Look around end {AGENT} Explore")
        ]
    );
    assert_eq!(
        told.rig
            .count("SELECT COUNT(*) FROM events WHERE kind='tool'"),
        0
    );
}

#[test]
fn c27_each_channel_and_every_order_of_them_tell_the_same_rows() {
    let everything = owned(&[STARTED, RAN, THOUGHT, SAID]);
    let steps = [
        LAUNCHED - 60,
        LAUNCHED + 100,
        LAUNCHED + 1500,
        TURN_OVER,
        AGENT_OVER,
        OVER,
    ];
    type Order = fn(&Told, &Transcripts, i64);
    let orders: [(&str, Order); 4] = [
        ("the hooks first", |told, t, until| {
            told.hooks(until);
            told.writes(until);
            told.pass(t);
        }),
        ("the transcripts first", |told, t, until| {
            told.writes(until);
            told.pass(t);
            told.hooks(until);
        }),
        ("the sub-agent's file first", |told, t, until| {
            told.writes_sub(until);
            told.pass(t);
            told.writes_own(until);
            told.hooks(until);
            told.pass(t);
        }),
        ("no hook after the prompt", |told, t, until| {
            told.hooks(LAUNCHED - 100);
            told.writes(until);
            told.pass(t);
        }),
    ];
    for (name, tell) in orders {
        let told = Told::new();
        let t = told.rig.transcripts();
        told.hooks(PROMPT + 200);
        for until in steps {
            tell(&told, &t, until);
        }
        assert_eq!(told.rows(), everything, "{name}");
        // The order the sub-agent got is no word of the person, and what it said is no reply.
        assert_eq!(
            told.rig.count(
                "SELECT COUNT(*) FROM events WHERE kind='prompt' AND summary LIKE '%Working dir%'"
            ),
            0,
            "{name}"
        );
        assert_eq!(
            told.rig
                .count("SELECT COUNT(*) FROM steps WHERE text LIKE '%relative to%'"),
            0,
            "{name}"
        );
    }
}

#[test]
fn c28_the_tokens_of_a_subagent_count_once_and_leave_the_context_alone() {
    let told = Told::new();
    let t = told.rig.transcripts();
    told.hooks(OVER);
    told.writes(OVER);
    told.pass(&t);
    told.pass(&t);
    let usage = told.usage();
    // The session's own calls and the two of its sub-agent.
    assert_eq!(usage["output"], 1059 + 295, "{usage}");
    assert_eq!(usage["cacheRead"], 99_457 + 22_334, "{usage}");
    assert_eq!(usage["cacheWrite"], 26_019 + 18_395, "{usage}");
    // What the session's last call had before it.
    assert_eq!(usage["contextUsed"], 4 + 719 + 44_436, "{usage}");
}

/// A sub-agent `agent` that runs `command` and says so.
fn worker(told: &Told, agent: &str, at: i64, command: &str) -> String {
    let line = |at: i64, kind: &str, message: Value| {
        json!({"type": kind, "isSidechain": true, "agentId": agent, "sessionId": SESSION,
            "timestamp": iso(told.hour + at), "cwd": told.rig.repo, "message": message})
    };
    let usage = json!({"input_tokens": 1, "output_tokens": 10, "cache_read_input_tokens": 0,
        "cache_creation_input_tokens": 0});
    let call = format!("toolu_{agent}");
    [
        line(
            at,
            "user",
            json!({"role": "user", "content": "Do your part"}),
        ),
        line(
            at + 10,
            "assistant",
            json!({"id": format!("msg_{agent}"), "role": "assistant", "model": "claude-haiku-5-5",
                "usage": usage, "content": [{"type": "tool_use", "id": call, "name": "Bash",
                "input": {"command": command}}]}),
        ),
        line(
            at + 20,
            "user",
            json!({"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": call, "content": "ok"}]}),
        ),
    ]
    .iter()
    .map(|line| format!("{line}\n"))
    .collect()
}

#[test]
fn c29_files_that_appear_later_and_together_are_followed_and_never_a_session() {
    let told = Told::new();
    let t = told.rig.transcripts();
    told.hooks(LAUNCHED + 100);
    told.writes(LAUNCHED + 100);
    told.pass(&t);
    // Three more at once, one of them with half a line.
    for (n, agent) in ["b1", "b2", "b3"].iter().enumerate() {
        let text = worker(
            &told,
            agent,
            LAUNCHED + 200 + 100 * n as i64,
            &format!("make {agent}"),
        );
        append(&told.sub(agent), &text[..text.len() - 40]);
    }
    fs::write(told.sub("b1").with_file_name("notes.txt"), "no transcript").unwrap();
    told.pass(&t);
    let expected = owned(&[
        STARTED,
        "Ran make b1 <b1>",
        "Ran make b2 <b2>",
        "Ran make b3 <b3>",
    ]);
    assert_eq!(told.rows(), expected);
    // A host that starts again in the middle reads each file on from where it was read to.
    drop(t);
    let (shared, t) = restarted(&told.rig);
    append(
        &told.sub("b4"),
        &worker(&told, "b4", LAUNCHED + 500, "make b4"),
    );
    let more = worker(&told, "b2", LAUNCHED + 600, "make more").replace("_b2", "_b2_more");
    append(&told.sub("b2"), &format!("\n{more}"));
    t.pass(&shared, false);
    let mut expected = expected;
    expected.push("Ran make b4 <b4>".to_owned());
    expected.push("Ran make more <b2>".to_owned());
    assert_eq!(rows(&shared), expected);
    // Each at the time of its own line, not at that of another file's just before it.
    let at = |command: &str| -> i64 {
        told.rig.query(|c| {
            c.query_row(
                "SELECT at FROM events WHERE json_extract(detail, '$.command')=?1",
                [command],
                |r| r.get(0),
            )
            .unwrap()
        })
    };
    assert_eq!(at("make b4"), told.hour + LAUNCHED + 510);
    assert_eq!(at("make more"), told.hour + LAUNCHED + 610);
    let status =
        lemonade_host::transcript::call_method(&t, &shared, "transcript.status", &json!({}), now())
            .unwrap();
    let read: Vec<(String, i64)> = status["transcripts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            let path = PathBuf::from(t["path"].as_str().unwrap());
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            (name, t["lines"].as_i64().unwrap())
        })
        .collect();
    let read = |name: &str| {
        read.iter()
            .find(|(n, _)| n == name)
            .map(|(_, lines)| *lines)
    };
    // The half line that got its end counts once, as one that is no JSON.
    assert_eq!(read("agent-b2"), Some(6), "{status}");
    assert_eq!(read("agent-b4"), Some(3), "{status}");
    assert_eq!(read("agent-b9"), None);
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM sessions"), 1);
}

#[test]
fn c30_an_import_takes_the_files_of_the_subagents_with_the_session() {
    let told = Told::new();
    let t = told.rig.transcripts();
    told.writes(OVER);
    append(
        &told.sub("b1"),
        &worker(&told, "b1", LAUNCHED + 200, "make b1"),
    );
    // Claude Code wrote the file of a sub-agent beside the session's for a time.
    let beside = told.main.with_file_name("agent-c1.jsonl");
    append(&beside, &worker(&told, "c1", LAUNCHED + 200, "make c1"));
    let listed = told
        .rig
        .rpc(
            &t,
            "transcript.list",
            json!({"workspace": told.rig.workspace, "tool": "claude-code"}),
        )
        .unwrap();
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1, "{listed}");
    assert_eq!(listed["sessions"][0]["session"], SESSION);
    assert!(listed.get("unread").is_none(), "{listed}");
    for path in [&beside, &told.sub("b1")] {
        let refused = told.import(&t, path, "alone").unwrap_err();
        assert!(refused.contains("sub-agent"), "{refused}");
    }
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM sessions"), 0);

    let done = told.import(&t, &told.main, "one").unwrap();
    let everything = owned(&[STARTED, "Ran make b1 <b1>", RAN, THOUGHT, SAID]);
    assert_eq!(told.rows(), everything);
    // In the order it happened: an import tells the files together, not one after the other.
    let ids: Vec<i64> = told.rig.query(|c| {
        c.prepare(
            "SELECT at FROM events WHERE kind IN ('command', 'subagent', 'prompt') ORDER BY id",
        )
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    });
    assert!(ids.is_sorted(), "{ids:?}");
    assert_eq!(told.usage()["output"], 1059 + 295 + 10);
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM imports"), 0);
    assert_eq!(
        told.rig
            .count("SELECT COUNT(*) FROM sessions WHERE state='ended' AND origin='import'"),
        1
    );
    let events = done["events"].as_i64().unwrap();
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM events"), events);
    // The reader follows them where the import ended.
    told.pass(&t);
    let again = told.import(&t, &told.main, "two").unwrap();
    assert_eq!(again["events"], events);
    assert_eq!(told.rows(), everything);
}

#[test]
fn c30_the_next_host_reads_the_rest_of_every_file_of_an_import() {
    let told = Told::new();
    told.writes(OVER);
    append(
        &told.sub("b1"),
        &worker(&told, "b1", LAUNCHED + 200, "make b1"),
    );
    let t = told.rig.transcripts();
    told.import(&t, &told.main, "one").unwrap();
    let whole = told.rows();
    drop(t);
    // As a host leaves it that ended before the last slice: what the sub-agents did is missing, no
    // file has a position, and the import has its row.
    told.rig.query(|c| {
        c.execute_batch(&format!(
            "DELETE FROM events WHERE json_extract(detail, '$.subagent') IS NOT NULL;
             DELETE FROM calls WHERE event NOT IN (SELECT id FROM events) AND event<>0;
             DELETE FROM transcripts;
             INSERT INTO imports(session, path, last)
               SELECT id, '{}', updated FROM sessions;",
            told.main.to_string_lossy().replace('\'', "''")
        ))
        .unwrap();
    });
    let (shared, t) = restarted(&told.rig);
    t.pass(&shared, false);
    assert_eq!(rows(&shared), whole);
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM imports"), 0);
    assert_eq!(
        told.rig
            .count("SELECT COUNT(*) FROM sessions WHERE state='ended'"),
        1
    );
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM transcripts"), 3);
}

/// The sub-agent `b1` changes a file: what it asks for and the answer it gets.
fn an_edit(told: &Told) -> (Value, Value) {
    let path = told.rig.repo.join("src/rate.js");
    let input = json!({"file_path": path, "old_string": "rate = 1", "new_string": "rate = 2"});
    let answer = json!({"filePath": path, "originalFile": "const rate = 1;\n"});
    (input, answer)
}

#[test]
fn c27_an_edit_of_a_subagent_keeps_its_version_and_has_its_mark() {
    for hooks_first in [true, false] {
        let told = Told::new();
        let t = told.rig.transcripts();
        let path = told.rig.repo.join("src/rate.js");
        told.hooks(LAUNCHED + 100);
        told.writes(LAUNCHED + 100);
        let (input, answer) = an_edit(&told);
        let capture = |text: &str| SpoolFile {
            path: path.to_string_lossy().into_owned(),
            text: Some(text.to_owned()),
            hash: Some(digest(text)),
            size: Some(text.len() as u64),
        };
        let hook = |at: i64, event: &str, text: &str| {
            let payload = json!({"session_id": SESSION, "hook_event_name": event,
                "cwd": told.rig.repo, "agent_id": "b1", "agent_type": "general-purpose",
                "tool_name": "Edit", "tool_input": input, "tool_use_id": "toolu_edit"});
            told.hook(at, payload, vec![capture(text)]);
        };
        let line = |at: i64, kind: &str, message: Value, result: Value| {
            let line = json!({"type": kind, "isSidechain": true, "agentId": "b1",
                "sessionId": SESSION, "timestamp": iso(told.hour + at), "cwd": told.rig.repo,
                "message": message, "toolUseResult": result});
            append(&told.sub("b1"), &format!("{line}\n"));
        };
        fs::write(&path, "const rate = 2;\n").unwrap();
        let by_hooks = || {
            hook(LAUNCHED + 300, "PreToolUse", "const rate = 1;\n");
            hook(LAUNCHED + 400, "PostToolUse", "const rate = 2;\n");
        };
        if hooks_first {
            by_hooks();
        }
        line(
            LAUNCHED + 300,
            "assistant",
            json!({"id": "msg_e", "role": "assistant", "model": "claude-haiku-5-5", "content": [
                {"type": "tool_use", "id": "toolu_edit", "name": "Edit", "input": input}]}),
            Value::Null,
        );
        line(
            LAUNCHED + 400,
            "user",
            json!({"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_edit", "content": "ok"}]}),
            answer.clone(),
        );
        told.pass(&t);
        if !hooks_first {
            assert_eq!(
                told.rows(),
                owned(&[STARTED, "Edited src/rate.js (+1 -1) <b1>"]),
                "by the transcript alone"
            );
            by_hooks();
        }
        assert_eq!(
            told.rows(),
            owned(&[STARTED, "Edited src/rate.js (+1 -1) <b1>"]),
            "{hooks_first}"
        );
        assert_eq!(
            told.rig.count(
                "SELECT COUNT(*) FROM events WHERE kind='edit'
                 AND json_extract(detail, '$.version') IS NOT NULL"
            ),
            1,
            "{hooks_first}"
        );
    }
}

fn digest(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[test]
fn c27_a_subagent_of_a_subagent_is_a_row_of_the_one_that_started_it() {
    let told = Told::new();
    let t = told.rig.transcripts();
    told.hooks(PROMPT + 200);
    told.writes_own(PROMPT + 200);
    let uses = json!({"type": "assistant", "isSidechain": true, "agentId": "b1",
        "sessionId": SESSION, "timestamp": iso(told.hour + LAUNCHED),
        "message": {"id": "msg_n", "role": "assistant", "model": "claude-haiku-5-5", "content": [
            {"type": "tool_use", "id": "toolu_n", "name": "Agent", "input": {
                "description": "Look deeper", "subagent_type": "Explore", "prompt": "x"}}]}});
    append(&told.sub("b1"), &format!("{uses}\n"));
    told.pass(&t);
    assert_eq!(
        told.rows(),
        owned(&["Started a subagent: Look deeper <b1> = toolu_n (Explore)"])
    );
    let result = json!({"type": "user", "isSidechain": true, "agentId": "b1",
        "sessionId": SESSION, "timestamp": iso(told.hour + LAUNCHED + 10),
        "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_n", "content": "started"}]},
        "toolUseResult": {"isAsync": true, "status": "async_launched", "agentId": "b2"}});
    append(&told.sub("b1"), &format!("{result}\n"));
    told.pass(&t);
    assert_eq!(
        told.rows(),
        owned(&["Started a subagent: Look deeper <b1> = b2 (Explore)"])
    );
}

#[test]
fn c29_a_subagent_that_works_on_ends_no_turn_and_opens_none() {
    // The person's session is idle or over; the lines of its sub-agent come after that.
    let told = Told::new();
    let t = told.rig.transcripts();
    told.hooks(OVER);
    told.writes_own(OVER);
    told.pass(&t);
    let state = || -> String {
        told.rig.query(|c| {
            c.query_row("SELECT state FROM sessions", [], |r| r.get(0))
                .unwrap()
        })
    };
    assert_eq!(state(), "ended");
    let episodes = told.rig.count("SELECT COUNT(*) FROM episodes");
    told.writes_sub(OVER);
    told.pass(&t);
    assert_eq!(told.rows(), owned(&[STARTED, RAN, THOUGHT, SAID]));
    assert_eq!(state(), "ended");
    assert_eq!(told.rig.count("SELECT COUNT(*) FROM episodes"), episodes);
    // Each in the turn of its time: the sub-agent ran in the first one.
    assert_eq!(
        told.rig.count(
            "SELECT COUNT(DISTINCT episode) FROM events
             WHERE json_extract(detail, '$.subagent') IS NOT NULL
               AND episode<>(SELECT MIN(id) FROM episodes)"
        ),
        0
    );
}

/// A file nobody wrote to for a minute is looked at every 5 s, but not while lines of it wait: a
/// host that starts reads what is left of an old one pass after pass.
#[test]
fn c29_a_long_file_of_long_ago_is_read_without_a_pause() {
    let told = Told::new();
    told.hooks(TURN_OVER);
    told.writes_own(TURN_OVER);
    let path = told.sub("old");
    let line = |n: usize| {
        json!({"type": "assistant", "isSidechain": true, "agentId": "old", "sessionId": SESSION,
            "cwd": told.rig.repo, "uuid": format!("o{n}"), "timestamp": iso(told.hour + PROMPT),
            "message": {"id": format!("msg_old_{n}"), "role": "assistant",
                "content": [{"type": "text", "text": format!("{n} {}", "x".repeat(1024 * 1024))}]}})
    };
    let text: String = (0..13).map(|n| format!("{}\n", line(n))).collect();
    fs::write(&path, text).unwrap();
    let hour = std::time::Duration::from_secs(3600);
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(std::time::SystemTime::now() - hour)
        .unwrap();
    drop(file);
    let t = told.rig.transcripts();
    let read = || {
        told.rig.count(
            "SELECT COUNT(*) FROM events
             WHERE kind='message' AND json_extract(detail, '$.subagent')='old'",
        )
    };
    let started = std::time::Instant::now();
    while read() < 13 {
        // Three pauses of 5 s would be more.
        assert!(started.elapsed().as_secs() < 14, "{} of 13 lines", read());
        t.pass(&told.rig.shared, false);
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// Between the end of a turn and the word of a sub-agent in the background only the sub-agent works.
#[test]
fn c29_the_calls_of_a_subagent_leave_the_state_of_its_session() {
    for hooks in [true, false] {
        let told = Told::new();
        let t = told.rig.transcripts();
        let state = || -> String {
            told.rig.query(|c| {
                c.query_row("SELECT state FROM sessions", [], |r| r.get(0))
                    .unwrap()
            })
        };
        told.hooks(TURN_OVER);
        told.writes_own(TURN_OVER);
        told.pass(&t);
        assert_eq!(state(), "idle");
        // The end of its command by the hook, or all it did by its file.
        if hooks {
            told.hooks(AGENT_OVER);
        } else {
            told.writes_sub(AGENT_OVER);
            told.pass(&t);
        }
        assert!(told.rows().contains(&RAN.to_owned()), "{:?}", told.rows());
        assert_eq!(state(), "idle", "by the hooks: {hooks}");
    }
}

/// The session waits for its sub-agent from the end of the turn to the notification, whatever the
/// sub-agent does meanwhile, and the row of the end names the agent that the row of the start names.
#[test]
fn c27_the_session_waits_for_its_subagent_whose_end_has_its_id() {
    // By the hooks, by the files, by both in either order.
    for told_by in ["h", "f", "hf", "fh"] {
        let told = Told::new();
        let t = told.rig.transcripts();
        let tell = |until: i64| {
            for channel in told_by.chars() {
                if channel == 'h' {
                    told.hooks(until);
                } else {
                    told.writes(until);
                    told.pass(&t);
                }
            }
        };
        let doing = || -> String {
            let id = told
                .rig
                .count("SELECT id FROM sessions WHERE actor='claude-code'");
            let shown = lemonade_host::journal::call_method(
                &told.rig.shared,
                "journal.session",
                &json!({"workspace": told.rig.workspace, "id": id}),
                now(),
            )
            .unwrap();
            shown["session"]["now"]["text"]["text"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        // A session without hooks is one that was imported, with a turn that ended, and goes on.
        if told_by == "f" {
            let line = |at: i64, kind: &str, message: Value| {
                json!({"type": kind, "sessionId": SESSION, "timestamp": iso(told.hour + at),
                    "cwd": told.rig.repo, "message": message})
            };
            let asked = json!({"role": "user", "content": "What does src/index.js do?"});
            let said = json!({"id": "msg_0", "role": "assistant", "model": "claude-haiku-5-5",
                "content": [{"type": "text", "text": "It starts the program."}],
                "stop_reason": "end_turn"});
            let lines = [
                line(PROMPT - 60_000, "user", asked),
                line(PROMPT - 50_000, "assistant", said),
            ];
            append(&told.main, &format!("{}\n{}\n", lines[0], lines[1]));
            told.import(&t, &told.main, "i-1").unwrap();
        }
        tell(TURN_OVER);
        assert_eq!(
            doing(),
            "Waiting for a sub-agent in the background",
            "{told_by}"
        );
        tell(AGENT_OVER);
        assert!(told.rows().contains(&RAN.to_owned()), "{told_by}");
        assert_eq!(
            doing(),
            "Waiting for a sub-agent in the background",
            "{told_by}"
        );
        tell(OVER);
        let ends: Vec<(String, String, Option<String>)> = told.rig.query(|c| {
            c.prepare(
                "SELECT summary, json_extract(detail, '$.agent'), json_extract(detail, '$.status')
                 FROM events WHERE kind='subagent' AND json_extract(detail, '$.phase')='end'",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
        });
        let end = "Finished a subagent: Run grep for requires in src/index.js";
        assert_eq!(
            ends,
            [(end.to_owned(), AGENT.to_owned(), None)],
            "{told_by}"
        );
    }
}

/// The calls of a session LEMON drove, recorded with Claude Code 2.1.355: its ID, whether the
/// sub-agent made it, the output the stream told while it was written and the whole one, then what
/// it read from the cache and wrote into it.
const CALLS: [(&str, bool, i64, i64, i64, i64); 5] = [
    ("msg_1", false, 17, 254, 11_903, 13_424),
    ("msg_2", true, 6, 100, 0, 16_006),
    ("msg_3", false, 3, 174, 25_327, 7_076),
    ("msg_4", true, 8, 67, 16_006, 5_080),
    ("msg_5", false, 3, 94, 32_403, 2_220),
];

#[test]
fn c28_the_totals_of_a_driven_session_hold_its_subagents_already() {
    use lemonade_host::usage::claude::{Stream, apply};
    let base = now() - 60_000;
    let message = |(id, sub, told, whole, read, written): &(&str, bool, i64, i64, i64, i64),
                   n: usize,
                   stream: bool| {
        let mut line = json!({"type": "assistant", "timestamp": iso(base + 1000 * n as i64),
            "message": {"id": id, "role": "assistant", "model": "claude-haiku-5-5",
                "content": [{"type": "thinking", "thinking": ""}],
                "usage": {"input_tokens": 2, "output_tokens": if stream { told } else { whole },
                    "cache_read_input_tokens": read, "cache_creation_input_tokens": written}}});
        if *sub && stream {
            line["parent_tool_use_id"] = json!("toolu_a");
            line["agent_id"] = json!("b1");
        } else if *sub {
            line["isSidechain"] = json!(true);
            line["agentId"] = json!("b1");
        }
        line
    };
    let totals = json!({"claude-haiku-5-5": {"inputTokens": 10, "outputTokens": 689,
        "cacheReadInputTokens": 85_639, "cacheCreationInputTokens": 43_806,
        "costUSD": 0.00838164, "contextWindow": 1_000_000}});
    let result = |n: usize, since: &Value| {
        json!({"type": "result", "subtype": "success", "session_id": "driven",
            "uuid": format!("r{n}"), "modelUsage": totals, "model_usage_since_last_result": since,
            "usage": {"input_tokens": 4, "output_tokens": 428}})
    };
    // Where the transcripts are read: after the stream, before its totals, between its messages.
    for read_at in [CALLS.len() + 2, CALLS.len(), 3] {
        let rig = Rig::new();
        let session = rig.session("claude-code", "driven");
        let main = rig.claude_file("driven");
        let folder = main.with_extension("").join("subagents");
        fs::create_dir_all(&folder).unwrap();
        let sub = folder.join("agent-b1.jsonl");
        fs::write(&main, "").unwrap();
        let t = rig.transcripts();
        let mut stream = Stream::new();
        for n in 0..=CALLS.len() + 2 {
            if n == read_at || n == CALLS.len() + 2 {
                t.pass(&rig.shared, true);
            }
            let line = match CALLS.get(n) {
                Some(call) => {
                    let to = if call.1 { &sub } else { &main };
                    append(to, &format!("{}\n", message(call, n, false)));
                    message(call, n, true)
                }
                None if n == CALLS.len() => result(n, &totals),
                None if n == CALLS.len() + 1 => result(n, &json!({})),
                None => break,
            };
            for update in stream.line(&line) {
                rig.shared
                    .with(|j| {
                        let at = base + 1000 * n as i64;
                        apply(j.db_for_tests(), session, at, &update).unwrap();
                        Ok(())
                    })
                    .unwrap();
            }
        }
        let usage = lemonade_host::usage::call_method(
            &rig.shared,
            "usage.show",
            &json!({"workspace": rig.workspace, "session": session}),
            now(),
        )
        .unwrap()["usage"]
            .clone();
        assert_eq!(
            [
                &usage["input"],
                &usage["output"],
                &usage["cacheRead"],
                &usage["cacheWrite"]
            ],
            [&json!(10), &json!(689), &json!(85_639), &json!(43_806)],
            "{read_at}: {usage}"
        );
        // The session's own last call, never the sub-agent's.
        assert_eq!(
            usage["contextUsed"],
            2 + 32_403 + 2_220,
            "{read_at}: {usage}"
        );
    }
}
