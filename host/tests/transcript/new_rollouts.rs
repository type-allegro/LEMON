//! Codex sessions that only their rollouts tell (docs/extension.md sections 11.3 and 19.4): Codex
//! runs LEMON's hooks once the person trusts them, and a session started with `--no-daemon` is not in
//! the daemon either. Synthetic rollouts in temporary folders; the first line has the length of a
//! real one, whose instructions are 18,802 characters.
use super::support::*;
use lemonade_host::{journal::SpoolDoc, standin::iso, transcript::Transcripts};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const THREAD: &str = "01a29000-0000-7000-8000-000000000001";
const MINUTE: i64 = 60_000;

/// What Connect Codex leaves in the host root: the record of the hooks file, written at `at`.
fn connect(rig: &Rig, at: i64) -> PathBuf {
    let dir = rig.root.join("connect/codex");
    fs::create_dir_all(&dir).unwrap();
    fs::create_dir_all(&rig.env.codex_home).unwrap();
    let path = dir.join("0123456789abcdef.json");
    let record = json!({"path": rig.env.codex_home.join("hooks.json"), "existed": false,
        "before": "", "beforeSha256": "", "afterSha256": "", "members": []});
    fs::write(&path, record.to_string()).unwrap();
    set_time(&path, at);
    path
}

fn set_time(path: &Path, at: i64) {
    let time: SystemTime = UNIX_EPOCH + Duration::from_millis(at as u64);
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

struct Line {
    thread: &'static str,
    cwd: PathBuf,
    /// When Codex was opened, and when it wrote the first line with the first prompt.
    opened: i64,
    begun: i64,
    /// Fields of `session_meta` that a case changes.
    meta: Value,
    prompt: bool,
}

impl Line {
    fn new(rig: &Rig) -> Line {
        Line {
            thread: THREAD,
            cwd: rig.repo.clone(),
            opened: now() - 3 * MINUTE,
            begun: now() - 2 * MINUTE,
            meta: json!({}),
            prompt: true,
        }
    }

    fn meta_line(&self) -> Value {
        let mut payload = json!({"session_id": self.thread, "id": self.thread,
            "timestamp": iso(self.opened), "cwd": self.cwd, "originator": "codex-tui",
            "cli_version": "0.177.4", "source": "cli", "model_provider": "openai",
            "base_instructions": {"text": "x".repeat(18_802)}, "history_mode": "paginated"});
        for (key, value) in self.meta.as_object().unwrap() {
            payload[key] = value.clone();
        }
        json!({"timestamp": iso(self.begun), "ordinal": 0, "type": "session_meta", "payload": payload})
    }

    fn prompt_line(&self) -> Value {
        json!({"timestamp": iso(self.begun + 1000), "ordinal": 1, "type": "event_msg", "payload": {
            "type": "item_completed", "thread_id": self.thread, "turn_id": "turn-1",
            "item": {"type": "UserMessage", "id": "item-1",
                     "content": [{"type": "text", "text": "Fix the table"}]}}})
    }

    /// Writes the rollout where Codex keeps it, in the folder of `day`.
    fn write(&self, rig: &Rig, day: &str) -> PathBuf {
        let dir = rig.env.codex_home.join("sessions").join(day);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("rollout-2026-12-22T09-00-00-{}.jsonl", self.thread));
        let mut text = format!("{}\n", self.meta_line());
        if self.prompt {
            text += &format!("{}\n", self.prompt_line());
        }
        fs::write(&path, text).unwrap();
        path
    }
}

const TODAY: &str = "2026/12/22";

fn sessions(rig: &Rig) -> i64 {
    rig.count("SELECT COUNT(*) FROM sessions")
}

/// A new reader's first pass: what a host sees the next time it looks.
fn look(rig: &Rig) -> Transcripts {
    let t = rig.transcripts();
    t.pass(&rig.shared, true);
    t
}

fn hook(rig: &Rig, thread: &str, at: i64) {
    let doc = SpoolDoc {
        v: 1,
        source: "codex".to_owned(),
        phase: "post".to_owned(),
        at,
        cwd: rig.repo.to_string_lossy().into_owned(),
        pid: 4242,
        payload: json!({"session_id": thread, "hook_event_name": "UserPromptSubmit",
            "prompt": "Now document it", "cwd": rig.repo}),
        files: vec![],
    };
    rig.shared
        .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
        .unwrap();
}

#[test]
fn a_session_with_untrusted_hooks_and_no_daemon_is_observed_and_says_that_its_hooks_are_missing() {
    let rig = Rig::new();
    connect(&rig, now() - 10 * MINUTE);
    let line = Line::new(&rig);
    line.write(&rig, TODAY);
    let t = look(&rig);

    assert_eq!(sessions(&rig), 1);
    let row: (String, String, String, String, i64, i64) = rig.query(|c| {
        c.query_row(
            "SELECT agent_session, origin, control, title, started, prompts FROM sessions",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .unwrap()
    });
    assert_eq!(
        row,
        (
            THREAD.to_owned(),
            "transcript".to_owned(),
            "observed".to_owned(),
            "Fix the table".to_owned(),
            line.opened,
            1
        ),
        "the pass that finds the rollout reads it too"
    );
    let channels = "SELECT COUNT(*) FROM session_channels WHERE channel='transcript'";
    assert_eq!(rig.count(channels), 1);
    assert_eq!(rig.count("SELECT COUNT(*) FROM session_channels"), 1);

    // It is over a minute old and no hook of it came: the header says so.
    let missing = "SELECT hooks_missing FROM sessions";
    rig.shared
        .with(|j| {
            Ok(j.check_hooks_missing(now(), Some(line.opened - MINUTE))
                .unwrap())
        })
        .unwrap();
    assert_eq!(rig.count(missing), 1);

    // The person trusts the hooks: the same session goes on through both channels.
    hook(&rig, THREAD, now());
    t.pass(&rig.shared, true);
    look(&rig);
    assert_eq!(sessions(&rig), 1);
    assert_eq!(rig.count(missing), 0);
    assert_eq!(rig.count("SELECT prompts FROM sessions"), 2);
}

#[test]
fn a_rollout_of_another_folder_is_never_taken() {
    let rig = Rig::new();
    connect(&rig, now() - 10 * MINUTE);
    let base = rig.repo.parent().unwrap().to_path_buf();
    // A neighbor whose name begins the same, a repository inside the workspace, and the folder
    // above it.
    let nested = rig.repo.join("vendor/other");
    for dir in [base.join("repo-two"), nested.clone()] {
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(dir.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    }
    let threads = [
        "01a29000-0000-7000-8000-0000000000a1",
        "01a29000-0000-7000-8000-0000000000a2",
        "01a29000-0000-7000-8000-0000000000a3",
        "01a29000-0000-7000-8000-0000000000a4",
    ];
    let places = [base.join("repo-two"), nested, base, PathBuf::from("/")];
    for (thread, cwd) in threads.into_iter().zip(places) {
        let mut line = Line::new(&rig);
        (line.thread, line.cwd) = (thread, cwd);
        line.write(&rig, TODAY);
    }
    look(&rig);
    assert_eq!(sessions(&rig), 0);
    assert_eq!(rig.count("SELECT COUNT(*) FROM workspaces"), 1);

    // A folder below the root of the workspace is in it.
    let mut line = Line::new(&rig);
    line.cwd = rig.repo.join("src");
    line.write(&rig, TODAY);
    look(&rig);
    assert_eq!(sessions(&rig), 1);
}

#[test]
fn a_rollout_waits_until_its_folder_is_opened() {
    let rig = Rig::new();
    connect(&rig, now() - 10 * MINUTE);
    let other = rig.repo.parent().unwrap().join("later");
    fs::create_dir_all(&other).unwrap();
    let mut line = Line::new(&rig);
    line.cwd.clone_from(&other);
    line.write(&rig, TODAY);
    look(&rig);
    assert_eq!(sessions(&rig), 0);
    rig.shared
        .with(|j| j.open_workspace(other.to_str().unwrap()))
        .unwrap();
    look(&rig);
    assert_eq!(sessions(&rig), 1);
}

#[test]
fn only_a_new_conversation_of_the_person_is_taken() {
    let rig = Rig::new();
    let record = connect(&rig, now() - 10 * MINUTE);
    type Change = fn(&mut Line);
    let cases: [(&str, Change); 6] = [
        ("from before Connect: Import a Session shows it", |l| {
            (l.opened, l.begun) = (now() - 12 * MINUTE, now() - 11 * MINUTE);
        }),
        ("younger than what a hook needs", |l| l.begun = now() - 1000),
        ("without a prompt", |l| l.prompt = false),
        ("a subagent's", |l| {
            l.meta = json!({"source": {"subagent": {"thread_spawn": {"parent_thread_id": "p", "depth": 1}}}});
        }),
        ("a subagent's by its thread", |l| {
            l.meta = json!({"thread_source": "subagent"})
        }),
        ("LEMON's own", |l| {
            l.meta = json!({"originator": "lemonade", "source": "vscode"})
        }),
    ];
    for (what, change) in cases {
        let mut line = Line::new(&rig);
        change(&mut line);
        let path = line.write(&rig, TODAY);
        look(&rig);
        assert_eq!(sessions(&rig), 0, "{what}");
        fs::remove_file(path).unwrap();
    }
    // Codex is not connected (any more).
    Line::new(&rig).write(&rig, TODAY);
    let text = fs::read_to_string(&record).unwrap();
    fs::remove_file(&record).unwrap();
    look(&rig);
    assert_eq!(sessions(&rig), 0, "not connected");
    // Another Codex home is.
    let elsewhere = text.replace(".codex", ".codex-two");
    assert_ne!(elsewhere, text);
    fs::write(&record, elsewhere).unwrap();
    set_time(&record, now() - 10 * MINUTE);
    look(&rig);
    assert_eq!(sessions(&rig), 0, "another Codex home");
    // Nothing else kept it back.
    connect(&rig, now() - 10 * MINUTE);
    look(&rig);
    assert_eq!(sessions(&rig), 1);
}

#[test]
fn a_rollout_becomes_a_session_with_its_first_prompt() {
    let rig = Rig::new();
    connect(&rig, now() - 10 * MINUTE);
    let mut line = Line::new(&rig);
    line.prompt = false;
    let path = line.write(&rig, TODAY);
    // The first line is still being written, then it is whole, then the person writes.
    let whole = fs::read_to_string(&path).unwrap();
    fs::write(&path, &whole[..whole.len() / 2]).unwrap();
    let t = look(&rig);
    assert_eq!(sessions(&rig), 0);
    fs::write(&path, format!("{whole}{}\n", line.prompt_line())).unwrap();
    // The same reader looks again after its five seconds.
    std::thread::sleep(Duration::from_millis(5_100));
    t.pass(&rig.shared, true);
    assert_eq!(sessions(&rig), 1);
}

#[test]
fn a_session_another_channel_told_stays_one_session() {
    let rig = Rig::new();
    connect(&rig, now() - 10 * MINUTE);
    hook(&rig, THREAD, now() - MINUTE);
    Line::new(&rig).write(&rig, TODAY);
    look(&rig);
    look(&rig);
    assert_eq!(sessions(&rig), 1);
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM sessions WHERE origin='hook'"),
        1
    );
}

/// A hook tells a sub-agent's thread like any other; the first line of its rollout says whose it is.
#[test]
fn a_session_whose_rollout_names_a_parent_is_a_sub_agents() {
    for (meta, subagent) in [
        (json!({}), 0),
        (
            json!({"source": {"subagent": {"thread_spawn": {"parent_thread_id": "p", "depth": 1}}}}),
            1,
        ),
        (json!({"parent_thread_id": "p"}), 1),
        (json!({"thread_source": "subagent"}), 1),
        // The rollout of a fork begins with the head of the thread it came from.
        (json!({"id": "another", "parent_thread_id": "p"}), 0),
    ] {
        let rig = Rig::new();
        connect(&rig, now() - 10 * MINUTE);
        hook(&rig, THREAD, now() - MINUTE);
        let mut line = Line::new(&rig);
        line.meta = meta.clone();
        line.write(&rig, TODAY);
        look(&rig);
        assert_eq!(sessions(&rig), 1, "{meta}");
        let told = rig.count("SELECT COUNT(*) FROM transcripts");
        assert_eq!(told, 1, "{meta}: the rollout was read");
        assert_eq!(
            rig.count("SELECT SUM(subagent) FROM sessions"),
            subagent,
            "{meta}"
        );
    }
}

#[test]
fn a_codex_opened_before_connect_is_observed_and_misses_no_hooks() {
    // Its first prompt came after Connect, so it is a new session; but Codex read its hooks when
    // the person opened it, and /hooks lists none of LEMON's there.
    let rig = Rig::new();
    let connected = now() - 10 * MINUTE;
    connect(&rig, connected);
    let mut line = Line::new(&rig);
    line.opened = now() - 48 * 60 * MINUTE;
    line.write(&rig, "2026/12/20");
    look(&rig);
    assert_eq!(rig.count("SELECT prompts FROM sessions"), 1, "it is read");
    rig.shared
        .with(|j| Ok(j.check_hooks_missing(now(), Some(connected)).unwrap()))
        .unwrap();
    assert_eq!(rig.count("SELECT hooks_missing FROM sessions"), 0);
}

#[test]
fn only_the_newest_days_are_looked_through() {
    let rig = Rig::new();
    connect(&rig, now() - 10 * MINUTE);
    Line::new(&rig).write(&rig, "2026/11/30");
    let days = [
        ("2026/12/16", "01a29000-0000-7000-8000-0000000000b1"),
        ("2026/12/17", "01a29000-0000-7000-8000-0000000000b2"),
        ("2026/12/18", "01a29000-0000-7000-8000-0000000000b3"),
        ("2026/12/20", "01a29000-0000-7000-8000-0000000000b4"),
        ("2026/12/21", "01a29000-0000-7000-8000-0000000000b5"),
        ("2026/12/22", "01a29000-0000-7000-8000-0000000000b6"),
        ("2027/01/01", "01a29000-0000-7000-8000-0000000000b7"),
    ];
    for (day, thread) in days {
        let mut line = Line::new(&rig);
        line.thread = thread;
        line.write(&rig, day);
    }
    look(&rig);
    assert_eq!(sessions(&rig), 7);
    let old = format!("SELECT COUNT(*) FROM sessions WHERE agent_session='{THREAD}'");
    assert_eq!(rig.count(&old), 0);
}
