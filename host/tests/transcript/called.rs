//! What the host of a window reads (docs/desktop.md chapter 6): the transcripts of the conversations
//! that called LEMON, from their first line, and what is stored after every line and every kill.
//! `tests/app/transcripts` holds what the agents really wrote.
use super::support::*;
use lemonade_host::{
    app::App,
    journal::{self, Shared},
    transcript::{Env, Options, Transcripts},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

const REAL: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/app/transcripts");
const NAMES: [&str; 12] = [
    "claude-allowed-in-terminal",
    "claude-edit-search-mcp",
    "claude-parallel-and-esc",
    "claude-plan-and-edit",
    "claude-question",
    "codex-daemon-questions",
    "codex-esc-and-tool",
    "codex-hook-allow-and-deny",
    "codex-question-after-turn",
    "codex-question-answered-twice",
    "codex-question-by-daemon",
    "codex-question-in-terminal",
];

/// 2026-12-24T19:20:00Z, an hour before the first line of the first of them.
const CALLED: i64 = 1_798_140_000_000;

/// A real conversation whose folder is the repository of a rig.
struct Real {
    agent: &'static str,
    id: String,
    path: PathBuf,
    lines: Vec<String>,
}

impl Real {
    /// The recorded conversation `name`; `path` holds nothing of it yet.
    fn of(rig: &Rig, name: &str) -> Real {
        let text = fs::read_to_string(format!("{REAL}/{name}.jsonl")).unwrap();
        let text = text.replace("/work/cli", &json_inner(&rig.repo));
        let lines: Vec<String> = text.lines().map(|line| format!("{line}\n")).collect();
        let said = |key: &str| {
            lines.iter().find_map(|line| {
                let line: Value = serde_json::from_str(line).unwrap();
                let of = line.pointer(key).and_then(Value::as_str);
                of.map(str::to_owned)
            })
        };
        if name.starts_with("codex") {
            let id = said("/payload/id").unwrap();
            let dir = rig.env.codex_home.join("sessions/2026/12/24");
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("rollout-2026-12-24T20-40-00-{id}.jsonl"));
            return Real {
                agent: "codex",
                id,
                path,
                lines,
            };
        }
        let id = said("/sessionId").unwrap();
        Real {
            agent: "claude-code",
            path: rig.claude_file(&id),
            id,
            lines,
        }
    }

    /// Has the agent written its first `count` lines.
    fn write(&self, count: usize) {
        fs::write(&self.path, self.lines[..count].concat()).unwrap();
    }

    /// Calls LEMON before its first line.
    fn call(&self, rig: &Rig) {
        rig.call_at(self.agent, &self.id, Some(&self.path), CALLED);
    }
}

fn read(t: &Transcripts, shared: &Shared) {
    // The second pass is the next look at a file that did not change.
    t.pass(shared, true);
    t.pass(shared, true);
}

/// A detail without the numbers of rows, which say in how many parts it was stored.
fn plain(mut detail: Value) -> Value {
    if let Some(detail) = detail.as_object_mut() {
        for key in ["version", "via", "others", "before", "approval"] {
            if detail.get(key).is_some_and(|v| !v.is_null()) {
                detail.insert(key.to_owned(), json!("stored"));
            }
        }
        if let Some(signal) = detail.get_mut("signal").and_then(Value::as_object_mut) {
            signal.remove("event");
            signal.remove("id");
        }
    }
    detail
}

fn rows(c: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = c.prepare(sql).unwrap();
    let columns = stmt.column_count();
    stmt.query_map([], |r| {
        let values: Vec<String> = (0..columns)
            .map(|i| match r.get::<_, rusqlite::types::Value>(i).unwrap() {
                rusqlite::types::Value::Text(text) => match serde_json::from_str::<Value>(&text) {
                    Ok(value @ Value::Object(_)) => plain(value).to_string(),
                    _ => text,
                },
                other => format!("{other:?}"),
            })
            .collect();
        Ok(values.join(" | "))
    })
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

/// What the journal holds of its conversations, however many parts it was stored in.
fn held(c: &Connection) -> Vec<String> {
    [
        "SELECT 'session', actor, title, state, prompts, edits, commands, failures, origin, control
         FROM sessions ORDER BY id",
        "SELECT 'episode', number, title, state, started, ended, edits, commands, failures
         FROM episodes ORDER BY number",
        "SELECT 'event', e.at, e.kind, e.summary, e.detail, e.call, e.confidence, p.number
         FROM events e LEFT JOIN episodes p ON p.id=e.episode ORDER BY e.at, e.kind, e.summary, e.call",
        "SELECT 'step', at, kind, text, source FROM steps ORDER BY at, kind, text",
        "SELECT 'usage', at, model, input, output, cache_read, cache_write FROM usage_events
         ORDER BY at, input, output",
        "SELECT 'version', path, origin, hash, missing FROM versions ORDER BY path, id",
        "SELECT 'question', a.call, a.place, q.question, q.options, q.state, q.asked, q.answered, q.answer,
                a.over, a.told, a.by, p.number
         FROM asides a JOIN questions q ON q.id=a.id LEFT JOIN episodes p ON p.id=q.episode
         ORDER BY a.call, a.place",
        "SELECT 'read', offset, lines, skipped, hidden FROM transcripts ORDER BY path",
    ]
    .iter()
    .flat_map(|sql| rows(c, sql))
    .collect()
}

fn held_in(shared: &Shared) -> Vec<String> {
    shared.with(|j| Ok(held(j.db_for_tests()))).unwrap()
}

/// `held_in` without the name of the folder.
fn plainly(rig: &Rig, shared: &Shared) -> Vec<String> {
    let repo = rig.repo.to_string_lossy().into_owned();
    // In the JSON of a detail each `\` of a folder of Windows stands twice.
    let all = held_in(shared).join("\n");
    let all = all.replace(&json_inner(&rig.repo), "").replace(&repo, "");
    all.lines().map(str::to_owned).collect()
}

/// What the journal holds of the conversation `name` when its transcript is read at once.
fn whole(name: &str) -> Vec<String> {
    let rig = Rig::new();
    let real = Real::of(&rig, name);
    real.write(real.lines.len());
    real.call(&rig);
    read(&rig.window(), &rig.shared);
    plainly(&rig, &rig.shared)
}

/// Another host of the same data folder, as after a kill: nothing is left in memory.
fn next_host(root: &Path, env: &Env) -> (Shared, Transcripts) {
    let shared = Shared::open(root);
    shared.open_existing();
    let t = Transcripts::with_env(
        root,
        Options {
            probe_billing: false,
            attach: false,
        },
        env.clone(),
    );
    t.attend_by_hand(&Arc::new(App::new(true)));
    (shared, t)
}

fn assert_same(whole: &[String], other: &[String], when: &str) {
    for line in whole {
        assert!(other.contains(line), "{when}: lost\n{line}\nof\n{other:#?}");
    }
    for line in other {
        assert!(
            whole.contains(line),
            "{when}: too much\n{line}\nnot in\n{whole:#?}"
        );
    }
    assert_eq!(whole.len(), other.len(), "{when}: something is there twice");
}

/// What the journal tells of its conversation: the events a person reads, how the turns ended and
/// the versions of files with their text.
fn story(c: &Connection) -> Vec<String> {
    [
        "SELECT kind || ': ' || summary FROM events WHERE kind NOT IN ('usage', 'telemetry', 'risk')
         ORDER BY at, id",
        "SELECT 'turn ' || number || ' ' || state FROM episodes ORDER BY number",
        "SELECT 'blocked: ' || text FROM steps WHERE kind='blocked' ORDER BY at",
        "SELECT path || ' ' || origin || CASE missing WHEN 1 THEN ' missing' ELSE ' ' || hash END
         FROM versions ORDER BY path, id",
    ]
    .iter()
    .flat_map(|sql| rows(c, sql))
    .collect()
}

fn told_of(name: &str) -> Vec<String> {
    let rig = Rig::new();
    let real = Real::of(&rig, name);
    real.write(real.lines.len());
    real.call(&rig);
    let t = rig.window();
    read(&t, &rig.shared);
    let status = rig.rpc(&t, "transcript.status", json!({})).unwrap();
    let of = &status["transcripts"][0];
    assert_eq!(of["lines"], json!(real.lines.len()), "{name}");
    assert_eq!(
        of["skipped"],
        json!(0),
        "{name}: a line that cannot be read"
    );
    assert_eq!(
        status["unknown"],
        json!({}),
        "{name}: content LEMON does not know"
    );
    let repo = rig.repo.to_string_lossy().into_owned();
    let story = rig.query(story);
    story
        .into_iter()
        .map(|line| line.replace(&repo, ""))
        .collect()
}

/// The lines of `story` that start with one of `kinds`.
fn only<'a>(story: &'a [String], kinds: &[&str]) -> Vec<&'a str> {
    story
        .iter()
        .map(String::as_str)
        .filter(|line| kinds.iter().any(|kind| line.starts_with(kind)))
        .collect()
}

const WORK: &[&str] = &[
    "command: ",
    "edit: ",
    "tool: ",
    "read: ",
    "turn ",
    "blocked: ",
];

#[test]
fn claude_codes_conversations_of_today_are_told_as_they_went() {
    let story = told_of("claude-allowed-in-terminal");
    assert_eq!(
        only(&story, WORK),
        ["command: Ran sleep 20 and 1 more", "turn 1 done"]
    );

    // LEMON's own tool is a report: `report_plan` leaves no row.
    let story = told_of("claude-edit-search-mcp");
    assert_eq!(
        only(&story, WORK),
        [
            "edit: Edited one.txt (+1 -0)",
            "edit: Edited one.txt (+1 -1)",
            "command: Ran rm -r old",
            "tool: Used ToolSearch",
            "tool: Used ToolSearch",
            "tool: Used WebSearch",
            "turn 1 done",
        ]
    );
    assert_eq!(
        only(&story, &["one.txt"]),
        [
            "one.txt baseline missing".to_owned(),
            format!("one.txt event {}", sha256("one")),
            format!("one.txt event {}", sha256("two")),
        ]
    );

    let story = told_of("claude-parallel-and-esc");
    assert_eq!(
        only(&story, WORK),
        [
            "command: Ran touch one.txt",
            "command: Ran touch two.txt",
            "command: Ran sleep 9 and 1 more",
            "command: Did not run touch four.txt (not allowed)",
            "turn 1 done",
            "turn 2 done",
            "turn 3 interrupted",
            "turn 4 done",
            "blocked: It was not allowed to run touch four.txt",
        ]
    );

    let story = told_of("claude-plan-and-edit");
    // The line of the command is the prompt as the person typed it, and the skill's text is none.
    let prompts = only(&story, &["prompt: "]);
    assert_eq!(prompts.len(), 1, "{prompts:#?}");
    assert!(prompts[0].starts_with("prompt: Prompt: /lemon app Make a very short plan"));
    let work = only(
        &story,
        &["edit: Edited hello", "edit: Edited bye", "tool: ", "read: "],
    );
    assert_eq!(
        work.into_iter()
            .filter(|line| !line.replace('\\', "/").contains("/.claude/"))
            .collect::<Vec<_>>(),
        [
            "tool: Used ToolSearch",
            "tool: Did not use ExitPlanMode (not allowed)",
            "tool: Used ExitPlanMode",
            "edit: Edited hello.txt (+1 -0)",
            "edit: Edited bye.txt (+1 -0)",
            "read: Read hello.txt",
            "read: Read bye.txt",
        ]
    );
    assert_eq!(
        only(&story, &["hello.txt", "bye.txt"]),
        [
            "bye.txt baseline missing".to_owned(),
            format!("bye.txt event {}", sha256("bye")),
            "hello.txt baseline missing".to_owned(),
            format!("hello.txt event {}", sha256("hi")),
        ]
    );
}

/// The MCP server of the extension is LEMON's own too: a conversation can have both.
#[test]
fn calls_of_the_extensions_server_are_no_work_either() {
    for (name, own, extensions) in [
        ("claude-edit-search-mcp", "mcp__lemonade__", "mcp__lemon__"),
        (
            "codex-esc-and-tool",
            r#""server":"lemonade""#,
            r#""server":"lemon""#,
        ),
    ] {
        let rig = Rig::new();
        let mut real = Real::of(&rig, name);
        let before = real.lines.concat();
        for line in &mut real.lines {
            *line = line.replace(own, extensions);
        }
        assert_ne!(before, real.lines.concat(), "{name} has such a call");
        real.write(real.lines.len());
        real.call(&rig);
        read(&rig.window(), &rig.shared);
        let story = rig.query(story);
        assert_eq!(only(&story, WORK), only(&told_of(name), WORK), "{name}");
    }
}

#[test]
fn the_answers_of_the_person_stand_beside_the_questions() {
    let rig = Rig::new();
    let real = Real::of(&rig, "claude-question");
    real.write(real.lines.len());
    real.call(&rig);
    read(&rig.window(), &rig.shared);
    let input = rig.query(|c| {
        let sql = "SELECT detail FROM events WHERE kind='tool'";
        let detail: String = c.query_row(sql, [], |r| r.get(0)).unwrap();
        serde_json::from_str::<Value>(&detail).unwrap()["input"].take()
    });
    assert_eq!(input["questions"].as_array().unwrap().len(), 3);
    assert_eq!(
        input["answers"],
        json!({
            "Which color?": "neither, take teal",
            "Which size?": "Large",
            "Which extras?": "Lid, Handle",
        })
    );
}

#[test]
fn codexs_conversations_of_today_are_told_as_they_went() {
    assert_eq!(
        only(&told_of("codex-hook-allow-and-deny"), WORK),
        [
            "command: Ran touch /var/tmp/lemonade-one.txt",
            // Denied by a hook: only the output of the call says so.
            "command: Did not run touch /var/tmp/lemonade-two.txt (not allowed)",
            "turn 1 done",
            "blocked: It was not allowed to run touch /var/tmp/lemonade-two.txt",
        ]
    );
    assert_eq!(
        only(&told_of("codex-daemon-questions"), WORK),
        [
            "command: Ran touch /var/tmp/lemonade-one.txt",
            "command: Ran touch /var/tmp/lemonade-two.txt",
            "command: Did not run touch /var/tmp/lemonade-four.txt (not allowed)",
            "turn 1 done",
            "blocked: It was not allowed to run touch /var/tmp/lemonade-four.txt",
        ]
    );
    // `report_plan` of the first turn is LEMON's own. Esc ended the two others.
    assert_eq!(
        only(&told_of("codex-esc-and-tool"), WORK),
        [
            "command: Did not run touch /var/tmp/lemonade-one.txt (not allowed)",
            "command: Did not run touch /var/tmp/lemonade-two.txt (not allowed)",
            "turn 1 done",
            "turn 2 interrupted",
            "turn 3 interrupted",
            "blocked: It was not allowed to run touch /var/tmp/lemonade-one.txt",
            "blocked: It was not allowed to run touch /var/tmp/lemonade-two.txt",
        ]
    );
}

/// A host that is killed after any line loses nothing and stores nothing twice (section 16.1).
#[test]
fn a_real_conversation_cut_at_every_line_is_read_on_as_if_no_host_had_ended() {
    for name in NAMES {
        let whole = whole(name);
        let count = Real::of(&Rig::new(), name).lines.len();
        for cut in 1..count {
            let rig = Rig::new();
            let real = Real::of(&rig, name);
            real.write(cut);
            real.call(&rig);
            read(&rig.window(), &rig.shared);
            real.write(count);
            let (shared, t) = next_host(&rig.root, &rig.env);
            read(&t, &shared);
            assert_same(
                &whole,
                &plainly(&rig, &shared),
                &format!("{name}, killed after line {cut}"),
            );
        }
    }
}

/// Zeros would say that it used nothing.
#[test]
fn a_conversation_that_told_no_usage_has_none_for_the_next_host_either() {
    let rig = Rig::new();
    let mut real = Real::of(&rig, "codex-hook-allow-and-deny");
    real.lines.retain(|line| !line.contains("token_count"));
    real.call(&rig);
    real.write(real.lines.len() / 2);
    read(&rig.window(), &rig.shared);
    let (shared, t) = next_host(&rig.root, &rig.env);
    real.write(real.lines.len());
    read(&t, &shared);
    let usage = "SELECT COUNT(*), COUNT(usage) FROM sessions";
    let usage = shared.with(|j| Ok(rows(j.db_for_tests(), usage)));
    assert_eq!(usage.unwrap(), ["Integer(1) | Integer(0)"]);
}

/// The agent writes on while the thread of the host reads, line by line.
#[test]
fn lines_that_arrive_one_by_one_are_read_as_they_come() {
    for name in [
        "claude-plan-and-edit",
        "claude-parallel-and-esc",
        "codex-esc-and-tool",
    ] {
        let whole = whole(name);
        let rig = Rig::new();
        let real = Real::of(&rig, name);
        real.write(1);
        real.call(&rig);
        let t = rig.transcripts();
        t.attend(&Arc::new(App::new(true)));
        for count in 2..=real.lines.len() {
            // Half a line first: a host never takes it for a whole one.
            let line = &real.lines[count - 1];
            let half = line.len() / 2;
            let mut file = fs::File::options().append(true).open(&real.path).unwrap();
            file.write_all(&line.as_bytes()[..half]).unwrap();
            std::thread::sleep(Duration::from_millis(if count % 7 == 0 { 230 } else { 5 }));
            file.write_all(&line.as_bytes()[half..]).unwrap();
        }
        let until = Instant::now() + Duration::from_secs(20);
        let mut now = Vec::new();
        while now != whole && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(100));
            now = plainly(&rig, &rig.shared);
        }
        assert_same(&whole, &now, name);
    }
}

/// The path a call names is empty at first, moves, and is replaced by a shorter file.
#[test]
fn a_transcript_that_moved_or_was_replaced_is_found_and_read_again() {
    let name = "claude-parallel-and-esc";
    let rig = Rig::new();
    let mut real = Real::of(&rig, name);
    real.write(30);
    real.call(&rig);
    let t = rig.window();
    read(&t, &rig.shared);
    let read_first = plainly(&rig, &rig.shared);
    // Claude Code keeps it under the folder it was started in.
    let there = rig.env.claude_dir.join("projects/-elsewhere");
    fs::create_dir_all(&there).unwrap();
    let there = there.join(real.path.file_name().unwrap());
    fs::rename(&real.path, &there).unwrap();
    read(&t, &rig.shared);
    assert_same(&read_first, &plainly(&rig, &rig.shared), "moved");
    real.path = there;
    real.write(real.lines.len());
    read(&t, &rig.shared);
    assert_same(&whole(name), &plainly(&rig, &rig.shared), "read on");
    // A shorter one in its place, as after a compaction.
    let shorter = [real.lines[..12].concat(), real.lines[48..].concat()].concat();
    fs::write(&real.path, shorter).unwrap();
    read(&t, &rig.shared);
    let after = plainly(&rig, &rig.shared);
    let kept = |all: &[String]| -> Vec<String> {
        let all = all.iter().filter(|line| !line.starts_with("read |"));
        all.cloned().collect()
    };
    assert_same(&kept(&whole(name)), &kept(&after), "replaced");
}

/// The next call names another file of the same conversation.
#[test]
fn a_call_from_another_file_is_read_there() {
    let name = "claude-allowed-in-terminal";
    let rig = Rig::new();
    let mut real = Real::of(&rig, name);
    real.write(17);
    real.call(&rig);
    let t = rig.window();
    read(&t, &rig.shared);
    let there = rig.env.claude_dir.join("projects/-elsewhere");
    fs::create_dir_all(&there).unwrap();
    real.path = there.join(real.path.file_name().unwrap());
    real.write(real.lines.len());
    real.call(&rig);
    read(&t, &rig.shared);
    let kept: Vec<String> = plainly(&rig, &rig.shared);
    let kept = kept.into_iter().filter(|line| !line.starts_with("read |"));
    let whole = whole(name)
        .into_iter()
        .filter(|line| !line.starts_with("read |"));
    assert_same(
        &whole.collect::<Vec<_>>(),
        &kept.collect::<Vec<_>>(),
        "both",
    );
}

/// docs/desktop.md section 6.8: neither the hooks nor the transcripts of a conversation that did not
/// call LEMON leave anything, in the project of one that did.
#[test]
fn a_conversation_that_did_not_call_leaves_no_trace_beside_one_that_did() {
    let rig = Rig::new();
    let called = Real::of(&rig, "claude-parallel-and-esc");
    called.write(called.lines.len());
    called.call(&rig);
    let others = [
        Real::of(&rig, "claude-question"),
        Real::of(&rig, "codex-hook-allow-and-deny"),
    ];
    for other in &others {
        other.write(other.lines.len());
    }
    let t = rig.window();
    read(&t, &rig.shared);
    let before = plainly(&rig, &rig.shared);
    assert_same(&whole("claude-parallel-and-esc"), &before, "called");
    let hook = |real: &Real, event: &str| {
        json!({"v": 1, "source": real.agent, "phase": "post", "at": now(), "pid": 1,
            "cwd": rig.repo, "files": [], "payload": {"session_id": real.id,
                "hook_event_name": event, "cwd": rig.repo, "source": "startup",
                "prompt": "A prompt of nobody's business", "transcript_path": real.path}})
    };
    let spool = rig.root.join("spool");
    fs::create_dir_all(&spool).unwrap();
    for (n, other) in others.iter().enumerate() {
        for event in ["SessionStart", "UserPromptSubmit"] {
            let doc = hook(other, event);
            fs::write(spool.join(format!("{n}-{event}.json")), doc.to_string()).unwrap();
            let record = json!({"source": other.agent, "payload": doc});
            let told = journal::call_method(&rig.shared, "journal.record", &record, now());
            assert_eq!(told.unwrap(), json!({"stored": 0}));
        }
    }
    journal::ingest_spool(&rig.shared);
    assert_eq!(
        fs::read_dir(&spool).unwrap().count(),
        0,
        "the documents are gone"
    );
    read(&t, &rig.shared);
    assert_same(&before, &plainly(&rig, &rig.shared), "beside others");
    assert_eq!(rig.count("SELECT COUNT(*) FROM spool_files"), 0);
    // What the called one's hooks say is taken.
    let doc = hook(&called, "UserPromptSubmit");
    fs::write(spool.join("9.json"), doc.to_string()).unwrap();
    assert_eq!(journal::ingest_spool(&rig.shared).files, 1);
}

/// A called Codex conversation whose hook told no path is found by its ID, in the folder of its own
/// settings too.
#[test]
fn a_codex_conversation_without_a_path_is_found_by_its_id() {
    for config in [None, Some("other-codex")] {
        let mut rig = Rig::new();
        if let Some(config) = config {
            rig.env.codex_home = rig.env.home.join(config);
        }
        let real = Real::of(&rig, "codex-hook-allow-and-deny");
        real.write(real.lines.len());
        // The rollout of an older conversation, on a newer day.
        let newer = rig.env.codex_home.join("sessions/2026/12/25");
        fs::create_dir_all(&newer).unwrap();
        fs::write(
            newer.join("rollout-2026-12-25T09-00-00-another.jsonl"),
            "{}\n",
        )
        .unwrap();
        let home = rig.env.codex_home.clone();
        rig.env.codex_home = rig.env.home.join(".codex");
        rig.call_from(real.agent, &real.id, config.map(|_| home.as_path()), CALLED);
        read(&rig.window(), &rig.shared);
        assert_eq!(
            rig.count("SELECT COUNT(*) FROM events WHERE kind='command'"),
            2
        );
        assert_eq!(rig.count("SELECT COUNT(*) FROM sessions"), 1);
    }
}
