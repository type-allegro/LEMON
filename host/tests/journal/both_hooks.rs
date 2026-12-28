//! A Cursor conversation that reaches LEMON through two hook channels at once (docs/extension.md
//! sections 4.2 and 4.6): Cursor runs the Claude Code hooks of `.claude/settings.local.json` beside
//! its own `hooks.json`. The payloads are those of two real cursor-agent sessions, each document
//! as `record` writes it with the file on disk at that moment; the tests change only the order in
//! which the documents arrive.
use super::support::*;
use lemonade_host::journal::{Journal, SpoolDoc, record_run};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::Cursor, path::Path};

const INTERACTIVE: &str = include_str!("fixtures/cursor-agent-both-hooks.jsonl");
const PRINT: &str = include_str!("fixtures/cursor-agent-both-hooks-print.jsonl");
const GREET: &str = "export function greet(name) {\n  return \"Hello, \" + name;\n}\n";
const CONVERSATION: &str = "00000000-0000-4000-8000-000000000001";

#[derive(Clone)]
struct Line {
    native: bool,
    /// What both channels report the same way: the hook, the tool call and the prompt.
    fact: String,
    doc: SpoolDoc,
}

fn replace_in(value: &mut Value, from: &str, to: &str) {
    match value {
        Value::String(text) => *text = text.replace(from, to),
        Value::Array(items) => items.iter_mut().for_each(|v| replace_in(v, from, to)),
        Value::Object(map) => map.values_mut().for_each(|v| replace_in(v, from, to)),
        _ => {}
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/// The documents `record` writes for a capture in the checkout of `rig`, in the order the hooks
/// ran. The process runs in another folder: only the payload names the workspace.
fn recorded(rig: &Rig, capture: &str) -> Vec<Line> {
    let main = rig.main.to_string_lossy().into_owned();
    let elsewhere = rig.dir.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    fs::write(rig.main.join("src/greet.js"), GREET).unwrap();
    let _ = fs::remove_file(rig.main.join("NOTES.md"));
    let root = rig.dir.path().join("root");
    let mut texts: HashMap<String, String> = HashMap::new();
    capture
        .lines()
        .map(|line| {
            let line: Value = serde_json::from_str(line).unwrap();
            let mut payload = line["payload"].clone();
            replace_in(&mut payload, "/repo", &main);
            replace_in(&mut payload, "/home/dev", &format!("{main}/no-home"));
            let hook = text(&payload, "hook_event_name").to_owned();
            let input = payload["tool_input"].clone();
            if hook == "preToolUse" && text(&payload, "tool_name") == "Write" {
                texts.insert(
                    text(&input, "file_path").to_owned(),
                    text(&input, "content").to_owned(),
                );
            }
            // The tool wrote its file before any hook after it ran.
            let written = match hook.as_str() {
                "afterFileEdit" => text(&payload, "file_path"),
                "postToolUse" => text(&input, "file_path"),
                _ => "",
            };
            if let Some(body) = texts.get(written)
                && (hook == "afterFileEdit" || text(&payload, "tool_name") == "Write")
            {
                fs::write(written, body).unwrap();
            }
            let native = line["channel"] == "native";
            let path = record_run(
                &root,
                if native { "cursor" } else { "claude-code" },
                if hook == "preToolUse" { "pre" } else { "post" },
                &mut Cursor::new(payload.to_string().into_bytes()),
                &elsewhere,
                line["at"].as_i64().unwrap(),
                4242,
            )
            .unwrap()
            .unwrap();
            let doc = SpoolDoc::parse(&fs::read(path).unwrap()).unwrap();
            let fact = format!(
                "{hook} {} {} {}",
                text(&payload, "tool_name"),
                text(&payload, "tool_use_id"),
                text(&payload, "generation_id"),
            );
            Line { native, fact, doc }
        })
        .collect()
}

/// A capture, recorded once in a checkout of its own.
struct Capture {
    rig: Rig,
    lines: Vec<Line>,
}

fn capture(source: &str) -> Capture {
    let rig = Rig::new();
    let lines = recorded(&rig, source);
    Capture { rig, lines }
}

impl Capture {
    fn channel(&self, native: bool) -> Vec<&Line> {
        self.lines.iter().filter(|l| l.native == native).collect()
    }

    /// The two reports of a fact change places; what one channel alone reports stays.
    fn swapped(&self) -> Vec<&Line> {
        let mut order: Vec<&Line> = self.lines.iter().collect();
        let mut taken = vec![false; order.len()];
        for a in 0..self.lines.len() {
            if taken[a] {
                continue;
            }
            let other = (a + 1..self.lines.len()).find(|&b| {
                !taken[b]
                    && self.lines[b].native != self.lines[a].native
                    && self.lines[b].fact == self.lines[a].fact
            });
            if let Some(b) = other {
                taken[a] = true;
                taken[b] = true;
                order.swap(a, b);
            }
        }
        order
    }

    /// One document of each channel in turn, `first` beginning.
    fn interleaved(&self, first: bool) -> Vec<&Line> {
        let mut channels = [self.channel(first), self.channel(!first)].map(Vec::into_iter);
        let mut order = Vec::new();
        loop {
            let [a, b] = &mut channels;
            let pair = [a.next(), b.next()];
            if pair.iter().all(Option::is_none) {
                return order;
            }
            order.extend(pair.into_iter().flatten());
        }
    }

    /// The channels merged at random, each in its own order.
    fn merged(&self, seed: u64) -> Vec<&Line> {
        let mut channels = [self.channel(true), self.channel(false)].map(Vec::into_iter);
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut order = Vec::new();
        while channels.iter().any(|c| c.len() > 0) {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let left: Vec<usize> = channels.iter().map(ExactSizeIterator::len).collect();
            let pick = usize::from(state % (left[0] + left[1]) as u64 >= left[0] as u64);
            order.extend(channels[pick].next());
        }
        order
    }

    /// The session LEMON stores when the documents arrive in this order.
    fn stored(&self, order: &[&Line]) -> Value {
        let mut journal = Journal::memory().unwrap();
        for (n, line) in order.iter().enumerate() {
            journal
                .ingest_document(&line.doc, Some(&format!("{n}.json")))
                .unwrap();
        }
        session_of(&mut journal, &self.rig.main)
    }
}

/// What the person sees of the one session: its state, its turns, and each fact once.
fn session_of(journal: &mut Journal, main: &Path) -> Value {
    let ws = journal.open_workspace(main.to_str().unwrap()).unwrap().id;
    let now = 1_797_907_100_000;
    let all = journal.since(&ws, 0, 1000, now).unwrap();
    assert_eq!(all.sessions.len(), 1, "one session per conversation");
    let session = &all.sessions[0];
    assert_eq!(session.actor, "cursor");
    assert_eq!(session.agent_session.as_deref(), Some(CONVERSATION));
    assert!(all.events.iter().all(|e| e.actor == "cursor"));
    let db = journal.db_for_tests();
    let version = |id: i64| -> Value {
        let mut texts = db
            .prepare(
                "SELECT CAST(b.data AS TEXT) FROM versions v
                 JOIN versions own ON own.path=v.path AND own.id=?1
                 JOIN blobs b ON b.hash=v.hash WHERE v.id<=own.id ORDER BY v.id DESC LIMIT 2",
            )
            .unwrap();
        let texts: Vec<String> = texts
            .query_map([id], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        json!({ "after": texts.first(), "before": texts.get(1) })
    };
    let mut facts: Vec<Value> = all
        .events
        .iter()
        .map(|e| {
            let d = &e.detail;
            match e.kind.as_str() {
                "edit" => json!({
                    "edit": d["path"], "added": d["added"], "removed": d["removed"],
                    "text": version(d["version"].as_i64().unwrap()),
                }),
                "command" => json!({
                    "command": d["command"], "exitCode": d["exitCode"], "failed": d["failed"],
                    "declined": d["declined"], "check": d["check"], "durationMs": d["durationMs"],
                    "output": d["output"],
                }),
                "session" => json!({ "session": d["phase"], "reason": d["reason"] }),
                "prompt" => json!({ "prompt": d["text"] }),
                "message" => json!({ "message": d["text"] }),
                "usage" => {
                    json!({ "usage": [d["input"], d["output"], d["cacheRead"], d["cacheWrite"]],
                    "model": d["model"], "turn": e.episode.is_some() })
                }
                _ => json!({ "summary": e.summary, "failed": d["failed"] }),
            }
        })
        .collect();
    facts.sort_by_key(Value::to_string);
    let versions: Vec<(String, i64)> = db
        .prepare("SELECT path, COUNT(*) FROM versions GROUP BY path ORDER BY path")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    json!({
        "state": session.state,
        "title": session.title,
        "turns": all.episodes.len(),
        "counts": session.counts,
        "verification": session.verification.state,
        "checks": session.verification.checks.iter()
            .map(|c| json!([c.command, c.exit_code, c.failed])).collect::<Vec<_>>(),
        "versions": versions,
        "tokens": serde_json::to_value(&session.usage).unwrap(),
        "facts": facts,
    })
}

fn has(session: &Value, key: &str) -> Vec<Value> {
    session["facts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f.get(key).is_some())
        .cloned()
        .collect()
}

/// The session without what the native channel alone reports.
fn without_replies(session: &Value) -> Value {
    let mut session = session.clone();
    session["facts"]
        .as_array_mut()
        .unwrap()
        .retain(|f| f.get("message").is_none());
    session
}

fn assert_edits_and_commands(session: &Value, notes: &str) {
    assert_eq!(
        has(session, "edit"),
        [
            json!({ "edit": "NOTES.md", "added": 1, "removed": 0,
                "text": { "after": notes, "before": "" } }),
            json!({ "edit": "src/greet.js", "added": 1, "removed": 1,
                "text": { "after": GREET.replace("Hello", "Hi"), "before": GREET } }),
        ]
    );
    assert_eq!(
        session["versions"],
        json!([["NOTES.md", 2], ["src/greet.js", 2]])
    );
    let commands = has(session, "command");
    let of = |command: &str| {
        commands
            .iter()
            .filter(|c| c["command"] == command)
            .collect::<Vec<_>>()
    };
    let check = of("node --test")[0];
    assert_eq!(
        (&check["exitCode"], &check["failed"], &check["check"]),
        (&json!(0), &json!(false), &json!(true))
    );
    assert!(check["output"].as_str().unwrap().contains("pass 1"));
    let missing = of("node missing.js");
    assert_eq!(missing.len(), 1);
    assert_eq!(
        (&missing[0]["exitCode"], &missing[0]["failed"]),
        (&Value::Null, &json!(true))
    );
    assert_eq!(session["checks"], json!([["node --test", 0, false]]));
    assert_eq!(session["verification"], "passed");
    let used: Vec<&Value> = session["facts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| {
            f["summary"]
                .as_str()
                .is_some_and(|s| s.starts_with("Used "))
        })
        .collect();
    assert!(used.is_empty(), "{used:?}");
}

/// Every order gives the session that the native channel alone gives.
fn assert_every_order(capture: &Capture, alone: &Value) {
    let orders = [
        ("recorded", capture.lines.iter().collect::<Vec<_>>()),
        ("swapped", capture.swapped()),
        ("interleaved, native first", capture.interleaved(true)),
        ("interleaved, Claude Code first", capture.interleaved(false)),
        (
            "all of the native channel, then the other",
            [capture.channel(true), capture.channel(false)].concat(),
        ),
        (
            "all of the Claude Code channel, then the native one",
            [capture.channel(false), capture.channel(true)].concat(),
        ),
    ];
    for (name, order) in orders {
        assert_eq!(order.len(), capture.lines.len(), "{name}");
        let stored = capture.stored(&order);
        assert_eq!(
            serde_json::to_string_pretty(&stored).unwrap(),
            serde_json::to_string_pretty(alone).unwrap(),
            "{name}"
        );
    }
    for seed in 1..=60 {
        let stored = capture.stored(&capture.merged(seed));
        assert_eq!(
            serde_json::to_string_pretty(&stored).unwrap(),
            serde_json::to_string_pretty(alone).unwrap(),
            "merged at random, seed {seed}"
        );
    }
}

const NOTES: &str = "Changed the greeting in src/greet.js from Hello to Hi.\n";
const PRINT_NOTES: &str = "Changed the greeting in src/greet.js from \"Hello\" to \"Hi\".\n";

#[test]
fn an_interactive_cursor_session_is_the_same_through_either_channel_and_through_both() {
    let capture = capture(INTERACTIVE);
    let alone = capture.stored(&capture.channel(true));
    assert_eq!(alone["state"], "ended");
    assert_eq!(alone["turns"], 1);
    assert_eq!(
        alone["counts"],
        json!({ "prompts": 1, "episodes": 1, "edits": 2, "commands": 2, "failures": 1 }),
        "only the command failed: the read of a file before it is made is a look of Cursor's own"
    );
    assert_eq!(
        has(&alone, "session"),
        [
            json!({ "session": "end", "reason": "completed" }),
            json!({ "session": "stop", "reason": "completed" }),
            json!({ "session": "start", "reason": null }),
        ]
    );
    assert_eq!(has(&alone, "prompt").len(), 1);
    assert_eq!(has(&alone, "message").len(), 1);
    // `stop` and `afterAgentResponse` tell the tokens of the turn, each channel its own `stop`: one
    // row. The 94,923 input tokens of the payload hold the 87,040 cached ones.
    assert_eq!(
        has(&alone, "usage"),
        [json!({ "usage": [7883, 514, 87_040, 0], "model": "grok-4.7-medium", "turn": true })]
    );
    let tokens = &alone["tokens"];
    assert_eq!(tokens["total"], 94_923 + 514);
    assert_eq!(tokens["reported"], true);
    assert_eq!(tokens["billing"], "subscription");
    assert_edits_and_commands(&alone, NOTES);

    // Through the Claude Code hooks alone, the same but for the reply, which they do not send.
    let through_claude = capture.stored(&capture.channel(false));
    assert_eq!(
        serde_json::to_string_pretty(&through_claude).unwrap(),
        serde_json::to_string_pretty(&without_replies(&alone)).unwrap()
    );
    assert_every_order(&capture, &alone);
}

#[test]
fn a_print_session_of_two_turns_is_the_same_through_either_channel_and_through_both() {
    let capture = capture(PRINT);
    let alone = capture.stored(&capture.channel(true));
    assert_eq!(alone["state"], "ended", "the second turn ended it again");
    assert_eq!(
        alone["counts"],
        json!({ "prompts": 0, "episodes": 0, "edits": 2, "commands": 3, "failures": 1 }),
        "only the command failed: the read of a file before it is made is a look of Cursor's own"
    );
    let ends = has(&alone, "session");
    assert_eq!(
        ends,
        [
            json!({ "session": "end", "reason": "completed" }),
            json!({ "session": "end", "reason": "completed" }),
            json!({ "session": "start", "reason": null }),
        ]
    );
    assert_edits_and_commands(&alone, PRINT_NOTES);
    // `-p` runs neither `stop` nor `afterAgentResponse`: Cursor reports no tokens.
    assert_eq!(has(&alone, "usage"), [] as [Value; 0]);
    assert_eq!(alone["tokens"]["reported"], false);
    let through_claude = capture.stored(&capture.channel(false));
    assert_eq!(
        serde_json::to_string_pretty(&through_claude).unwrap(),
        serde_json::to_string_pretty(&alone).unwrap()
    );
    assert_every_order(&capture, &alone);
}

#[test]
fn a_tool_event_opens_an_ended_session_again() {
    let capture = capture(PRINT);
    for native in [true, false] {
        let lines = capture.channel(native);
        let ends: Vec<usize> = (0..lines.len())
            .filter(|&n| lines[n].fact.starts_with("sessionEnd"))
            .collect();
        assert_eq!(ends.len(), 2);
        assert_eq!(capture.stored(&lines[..=ends[0]])["state"], "ended");
        assert_eq!(capture.stored(&lines[..ends[1]])["state"], "running");
        assert_eq!(capture.stored(&lines)["state"], "ended");
    }
}

/// Cursor gives calls of one step the same `tool_use_id` (in the capture a `Read` and the `Write`
/// after it): two commands with one ID are two commands, each told once by each channel.
#[test]
fn two_commands_that_share_a_call_id_are_two_commands() {
    let capture = capture(INTERACTIVE);
    let shared = |line: &Line| {
        let mut line = line.clone();
        if line.doc.payload["tool_name"] == "Shell" {
            line.doc.payload["tool_use_id"] = json!("call-shared");
        }
        line
    };
    let shared = Capture {
        lines: capture.lines.iter().map(shared).collect(),
        rig: capture.rig,
    };
    let alone = shared.stored(&shared.channel(true));
    assert_eq!(has(&alone, "command").len(), 2);
    assert_edits_and_commands(&alone, NOTES);
    assert_eq!(
        has(&shared.stored(&shared.channel(false)), "command"),
        has(&alone, "command")
    );
    for order in [
        shared.lines.iter().collect(),
        shared.interleaved(false),
        shared.interleaved(true),
        [shared.channel(false), shared.channel(true)].concat(),
        [shared.channel(true), shared.channel(false)].concat(),
    ] {
        assert_eq!(
            serde_json::to_string_pretty(&shared.stored(&order)).unwrap(),
            serde_json::to_string_pretty(&alone).unwrap()
        );
    }
}

/// A call that a pause refused comes back as a failure from both hooks: one event of a call that
/// never ran, which is none of the failures.
#[test]
fn a_call_that_both_hooks_refused_is_one_call_that_never_ran() {
    let capture = capture(INTERACTIVE);
    let before = capture.stored(&capture.channel(true));
    let refuse = |line: &Line| {
        let mut line = line.clone();
        if line.fact.starts_with("postToolUse Shell") {
            line.doc.payload["hook_event_name"] = json!("postToolUseFailure");
            line.doc.payload["failure_type"] = json!("permission_denied");
            line.doc.payload["error_message"] = json!("Paused in LEMON.");
            line.doc.payload["tool_output"] = Value::Null;
        }
        line
    };
    let refused = Capture {
        lines: capture.lines.iter().map(refuse).collect(),
        rig: capture.rig,
    };
    for order in [
        refused.interleaved(false),
        refused.interleaved(true),
        [refused.channel(false), refused.channel(true)].concat(),
    ] {
        let session = refused.stored(&order);
        let commands = has(&session, "command");
        assert_eq!(commands.len(), 2, "{commands:?}");
        assert!(commands.iter().all(|c| c["failed"] == true));
        let refused: Vec<&Value> = commands.iter().filter(|c| c["declined"] == true).collect();
        assert_eq!(refused.len(), 1, "{commands:?}");
        assert_eq!(refused[0]["command"], "node --test");
        assert_eq!(session["checks"], json!([]));
        assert_eq!(
            session["counts"]["failures"], before["counts"]["failures"],
            "{session}"
        );
        assert_eq!(session["state"], "ended");
    }
}
