//! What `lemonade-host record` prints (docs/extension.md sections 5.6 and 5.7): the decisions of
//! the workspace at a session start, and Cursor's fixed answers. The journal is built through
//! the real ingest and `journal.decide`; the database is a file, as in a running host.
use super::support::*;
use lemonade_host::journal::{
    DecideParams, Journal,
    answer::{self, ALLOW, CONTINUE, Plan},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

const HEADER: &str = "LEMON decisions for this workspace. People made or confirmed these; follow them unless the user says otherwise:";
const ASSUMPTIONS: &str = "Open assumptions, not confirmed by a person:";

struct Built {
    rig: Rig,
    /// The host root: `<root>/journal.sqlite`.
    root: PathBuf,
    ws: String,
}

fn params(ws: &str, change: &str, action: &str) -> DecideParams {
    DecideParams {
        workspace: ws.to_owned(),
        change: change.to_owned(),
        action: action.to_owned(),
        id: None,
        key: None,
        value: None,
        rationale: None,
        paths: None,
    }
}

fn create(j: &mut Journal, ws: &str, n: usize, key: &str, value: &str, why: Option<&str>) -> i64 {
    let mut p = params(ws, &format!("create-{n}"), "create");
    p.key = Some(key.to_owned());
    p.value = Some(value.to_owned());
    p.rationale = why.map(str::to_owned);
    j.decide(&p, T0 + n as i64).unwrap().id
}

/// An assumption an agent wrote (the way `lemonade-host mcp` will in M2).
fn assume(
    j: &Journal,
    ws: &str,
    number: i64,
    key: &str,
    value: &str,
    actor: &str,
    ep: Option<i64>,
) {
    j.db_for_tests()
        .execute(
            "INSERT INTO decisions(number, workspace, key, value, status, actor, session, event,
               rationale, paths, supersedes, replaced_by, created, confirmed, seq)
             VALUES (?1, ?2, ?3, ?4, 'assumption', ?5, ?6, NULL, NULL, '[]', NULL, NULL, 1, NULL, 1)",
            rusqlite::params![number, ws, key, value, actor, ep],
        )
        .unwrap();
}

/// The session of the agent's own ID `agent`.
fn session_id(j: &Journal, ws: &str, agent: &str) -> i64 {
    j.sessions(ws, 50, None, None, T0 + 100)
        .unwrap()
        .iter()
        .find(|s| s.agent_session.as_deref() == Some(agent))
        .unwrap()
        .id
}

/// A workspace with two Claude Code sessions (s1 and s2, numbered #1 and #2), recorded through the
/// ingest.
fn built() -> Built {
    let mut rig = Rig::new();
    let root = rig.main.parent().unwrap().join("lemon-root");
    fs::create_dir_all(&root).unwrap();
    rig.journal = Journal::open(&root).unwrap();
    let main = rig.main.clone();
    post(
        &mut rig.journal,
        T0,
        &main,
        "s1",
        "SessionStart",
        json!({"source": "startup"}),
    );
    post(
        &mut rig.journal,
        T0 + 1,
        &main,
        "s2",
        "SessionStart",
        json!({"source": "startup"}),
    );
    let ws = rig.journal.workspaces().unwrap()[0].id.clone();
    Built { rig, root, ws }
}

/// The decisions of section 5.7's example: two decided, one confirmed, two open assumptions,
/// a replaced and a retired decision.
fn fill(b: &mut Built) {
    let ws = b.ws.clone();
    let j = &mut b.rig.journal;
    create(j, &ws, 1, "storage", "SQLite", Some("local first"));
    create(j, &ws, 2, "naming", "snake_case", None);
    let first = session_id(j, &ws, "s1");
    let second = session_id(j, &ws, "s2");
    assume(j, &ws, 901, "cache", "none", "claude-code", Some(first));
    let cache = j.db_for_tests().last_insert_rowid();
    let mut confirm = params(&ws, "confirm-1", "confirm");
    confirm.id = Some(cache);
    j.decide(&confirm, T0 + 10).unwrap();
    assume(j, &ws, 902, "retries", "3", "claude-code", Some(second));
    assume(j, &ws, 903, "queue", "none", "codex", None);
    let old = create(j, &ws, 3, "old", "x", None);
    let mut replace = params(&ws, "replace-1", "replace");
    replace.id = Some(old);
    replace.value = Some("y".to_owned());
    j.decide(&replace, T0 + 11).unwrap();
    let temporary = create(j, &ws, 4, "tmp", "z", None);
    let mut retire = params(&ws, "retire-1", "retire");
    retire.id = Some(temporary);
    j.decide(&retire, T0 + 12).unwrap();
}

const EXAMPLE: [&str; 8] = [
    HEADER,
    "- old: y",
    "- cache: none",
    "- naming: snake_case",
    "- storage: SQLite (local first)",
    ASSUMPTIONS,
    "- queue: none (Codex)",
    "- retries: 3 (Claude Code #2)",
];

/// The binary the instruction names: the one `record` runs, which these tests start.
fn bin() -> String {
    canon(Path::new(env!("CARGO_BIN_EXE_lemonade-host")))
        .to_string_lossy()
        .into_owned()
}

/// The instruction of section 5.9 as `record` prints it for a source on this machine.
fn instruction(powershell: bool) -> String {
    answer::instruction(&answer::invocation(&bin(), powershell, cfg!(windows)))
}

/// What the in-process readers name as the binary: the running test.
fn here(powershell: bool) -> String {
    let exe = std::env::current_exe().unwrap();
    answer::instruction(&answer::invocation(
        &exe.to_string_lossy(),
        powershell,
        cfg!(windows),
    ))
}

/// The list of a session-start text without its closing instruction; `None` when the text is
/// the instruction alone.
fn list_of(raw: &str) -> Option<String> {
    let tail = here(false);
    if raw == tail {
        return None;
    }
    let list = raw
        .strip_suffix(&format!("\n{tail}"))
        .unwrap_or_else(|| panic!("no instruction at the end: {raw}"));
    Some(list.to_owned())
}

/// The decisions of `cwd` without the instruction line.
fn text(b: &Built, cwd: &Path) -> Option<String> {
    answer::decisions_text(&b.root, cwd).and_then(|raw| list_of(&raw))
}

/// The whole text of a session start, instruction included.
fn whole(b: &Built, cwd: &Path) -> Option<String> {
    answer::decisions_text(&b.root, cwd)
}

#[test]
fn the_text_lists_current_decisions_then_open_assumptions_newest_first() {
    let mut b = built();
    fill(&mut b);
    let main = b.rig.main.clone();
    assert_eq!(text(&b, &main).unwrap(), EXAMPLE.join("\n"));
    // The replaced `old: x` and the retired `tmp: z` are in no list, and nothing else changed
    // while the journal was read.
    let json = answer::wrap(&EXAMPLE.join("\n"), false);
    assert_eq!(
        serde_json::from_str::<Value>(&json).unwrap(),
        json!({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": EXAMPLE.join("\n")}})
    );
    let cursor = answer::wrap(&EXAMPLE.join("\n"), true);
    assert_eq!(
        serde_json::from_str::<Value>(&cursor).unwrap(),
        json!({"additional_context": EXAMPLE.join("\n")})
    );
}

#[test]
fn the_database_is_read_after_the_host_closed_it_too() {
    let mut b = built();
    fill(&mut b);
    let main = b.rig.main.clone();
    let root = b.root.clone();
    drop(std::mem::replace(
        &mut b.rig.journal,
        Journal::memory().unwrap(),
    ));
    let found = answer::decisions_text(&root, &main).unwrap();
    assert_eq!(found, format!("{}\n{}", EXAMPLE.join("\n"), here(false)));
}

#[test]
fn a_worktree_resolves_to_its_main_workspace() {
    let mut b = built();
    fill(&mut b);
    let wt = b.rig.worktree();
    assert_eq!(text(&b, &wt).unwrap(), EXAMPLE.join("\n"));
    fs::create_dir_all(wt.join("src/deep")).unwrap();
    assert_eq!(text(&b, &wt.join("src/deep")).unwrap(), EXAMPLE.join("\n"));
    assert_eq!(
        text(&b, &b.rig.main.join("src")).unwrap(),
        EXAMPLE.join("\n")
    );
}

#[test]
fn only_assumptions_or_only_decisions_print_their_part() {
    let mut b = built();
    let ws = b.ws.clone();
    let main = b.rig.main.clone();
    assert_eq!(text(&b, &main), None, "nothing is current");
    // The instruction stands alone, without the decisions header.
    assert_eq!(whole(&b, &main).unwrap(), here(false));
    assume(&b.rig.journal, &ws, 901, "cache", "none", "cursor", None);
    assert_eq!(
        text(&b, &main).unwrap(),
        format!("{HEADER}\n{ASSUMPTIONS}\n- cache: none (Cursor)")
    );
    create(
        &mut b.rig.journal,
        &ws,
        1,
        "storage",
        "SQLite",
        Some("local first"),
    );
    let both = text(&b, &main).unwrap();
    assert!(
        both.contains("- storage: SQLite (local first)\nOpen assumptions"),
        "{both}"
    );
}

#[test]
fn a_line_break_in_a_value_stays_one_line_and_a_blank_rationale_is_none() {
    let mut b = built();
    let ws = b.ws.clone();
    create(
        &mut b.rig.journal,
        &ws,
        1,
        "style",
        "tabs\r\nnot spaces\nnever",
        Some("  "),
    );
    let main = b.rig.main.clone();
    assert_eq!(
        text(&b, &main).unwrap(),
        format!("{HEADER}\n- style: tabs not spaces never")
    );
}

#[test]
fn an_unknown_workspace_a_missing_journal_and_a_damaged_one_print_nothing() {
    let mut b = built();
    fill(&mut b);
    // A folder that is no registered workspace.
    let stranger = b.rig.dir.path().join("stranger");
    fs::create_dir_all(stranger.join(".git")).unwrap();
    assert_eq!(text(&b, &stranger), None);
    // A folder that does not exist.
    assert_eq!(text(&b, &b.rig.dir.path().join("missing/never")), None);
    // An empty workspace: registered, with no decision.
    let other = b.rig.dir.path().join("other");
    fs::create_dir_all(other.join(".git")).unwrap();
    b.rig
        .journal
        .open_workspace(other.to_str().unwrap())
        .unwrap();
    assert_eq!(text(&b, &other), None);
    assert_eq!(whole(&b, &other).unwrap(), here(false));
    // No journal at all: nothing is created.
    let empty = b.rig.dir.path().join("no-journal");
    fs::create_dir_all(&empty).unwrap();
    assert_eq!(answer::decisions_text(&empty, &b.rig.main), None);
    assert_eq!(fs::read_dir(&empty).unwrap().count(), 0);
    // A file that is not a database.
    let broken = b.rig.dir.path().join("broken");
    fs::create_dir_all(&broken).unwrap();
    fs::write(broken.join("journal.sqlite"), vec![7u8; 4096]).unwrap();
    assert_eq!(answer::decisions_text(&broken, &b.rig.main), None);
}

#[test]
fn a_long_list_is_cut_at_whole_lines_with_the_number_left() {
    let mut b = built();
    let ws = b.ws.clone();
    for n in 0..300 {
        create(
            &mut b.rig.journal,
            &ws,
            n,
            &format!("decision-{n:03}"),
            "a value that takes up some room on its line",
            Some("because"),
        );
    }
    let main = b.rig.main.clone();
    let shown = whole(&b, &main).unwrap();
    assert!(shown.chars().count() <= 4000, "{}", shown.chars().count());
    let mut lines: Vec<&str> = shown.lines().collect();
    // The instruction closes the text and takes its room from the list.
    assert_eq!(lines.pop().unwrap(), here(false));
    let shown = lines.join("\n");
    let reserve = 1 + here(false).chars().count();
    let (more, kept) = lines.split_last().unwrap();
    assert_eq!(kept[0], HEADER);
    let items = &kept[1..];
    assert!(items.iter().all(|l| l.starts_with("- decision-")));
    assert_eq!(
        items[0],
        "- decision-299: a value that takes up some room on its line (because)"
    );
    assert_eq!(*more, format!("…and {} more in LEMON.", 300 - items.len()));
    // One more line would not have fitted.
    let next = format!(
        "- decision-{:03}: a value that takes up some room on its line (because)",
        299 - items.len()
    );
    let extra = format!("…and {} more in LEMON.", 300 - items.len() - 1);
    assert!(
        shown.chars().count() - more.chars().count()
            + next.chars().count()
            + 1
            + extra.chars().count()
            + reserve
            > 4000
    );
}

fn line(length: usize) -> String {
    format!("- k: {}", "v".repeat(length - 5))
}

#[test]
fn the_limit_is_4000_characters_counted_with_the_more_line() {
    let header = HEADER.chars().count();
    // Header plus one line of exactly the room that is left: 4000 characters, nothing cut.
    let fits = line(4000 - header - 1);
    let whole = answer::compose(std::slice::from_ref(&fits), &[]).unwrap();
    assert_eq!(whole.chars().count(), 4000);
    assert_eq!(whole, format!("{HEADER}\n{fits}"));
    // One character more and the line stays out.
    let over = line(4000 - header);
    assert_eq!(
        answer::compose(std::slice::from_ref(&over), &[]).unwrap(),
        format!("{HEADER}\n…and 1 more in LEMON.")
    );
    // The "more" line counts: two lines fit together (3987 characters) but not with it.
    let a = line(1937);
    let two = answer::compose(&[a.clone(), a.clone()], &[]).unwrap();
    assert_eq!(two.chars().count(), 3987);
    let three = answer::compose(&[a.clone(), a.clone(), a.clone()], &[]).unwrap();
    assert_eq!(three, format!("{HEADER}\n{a}\n…and 2 more in LEMON."));
    // Characters, not bytes.
    let wide = format!("- é: {}", "é".repeat(1900));
    let kept = answer::compose(&[wide.clone(), wide.clone()], &[]).unwrap();
    assert!(kept.chars().count() <= 4000 && kept.len() > 4000);
    assert_eq!(kept.matches("- é").count(), 2);
    // The assumptions header comes only before a kept assumption, and counts in the cut.
    let many: Vec<String> = (0..200)
        .map(|n| format!("- a{n}: {}", "x".repeat(40)))
        .collect();
    let cut = answer::compose(&[line(100)], &many).unwrap();
    assert!(cut.chars().count() <= 4000);
    assert!(cut.contains(ASSUMPTIONS));
    assert!(cut.lines().last().unwrap().starts_with("…and "));
    let huge = line(3990);
    let only_header = answer::compose(&[huge], &[line(20)]).unwrap();
    assert_eq!(only_header, format!("{HEADER}\n…and 2 more in LEMON."));
    assert_eq!(answer::compose(&[], &[]), None);
}

/// A second connection that holds the database exclusively, as a writer in the middle of a
/// transaction would.
fn lock(root: &Path) -> Connection {
    let db = Connection::open(root.join("journal.sqlite")).unwrap();
    db.busy_timeout(Duration::ZERO).unwrap();
    db.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; UPDATE meta SET value=value+1 WHERE key='seq'")
        .unwrap();
    db
}

#[test]
fn a_database_locked_by_a_writer_prints_nothing_and_does_not_wait() {
    let mut b = built();
    fill(&mut b);
    let main = b.rig.main.clone();
    let root = b.root.clone();
    drop(std::mem::replace(
        &mut b.rig.journal,
        Journal::memory().unwrap(),
    ));
    let held = lock(&root);
    // The lock really excludes readers.
    let probe = Connection::open_with_flags(
        root.join("journal.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    probe.busy_timeout(Duration::ZERO).unwrap();
    assert!(
        probe
            .query_row("SELECT COUNT(*) FROM decisions", [], |r| r.get::<_, i64>(0))
            .is_err()
    );
    drop(probe);
    // It gives up at once: its connection has no time to wait (`a_locked_journal_is_never_waited_for`
    // in `answer.rs`), so no clock is needed here.
    assert_eq!(answer::decisions_text(&root, &main), None);
    // Through the command: the spool file is written, nothing is printed, exit code 0.
    let session = json!({"session_id": "s9", "hook_event_name": "SessionStart", "cwd": main});
    let out = run(&root, "claude-code", "post", &session);
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty());
    assert_eq!(fs::read_dir(root.join("spool")).unwrap().count(), 1);
    drop(held);
    assert_eq!(
        list_of(&answer::decisions_text(&root, &main).unwrap()).unwrap(),
        EXAMPLE.join("\n")
    );
}

fn run(root: &Path, source: &str, phase: &str, payload: &Value) -> std::process::Output {
    feed(root, source, phase, payload.to_string().as_bytes())
}

fn feed(root: &Path, source: &str, phase: &str, input: &[u8]) -> std::process::Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_lemonade-host"))
        .args(["record", "--root"])
        .arg(root)
        .args(["--source", source, "--phase", phase])
        .env("LEMON_EXTERNAL_PROVIDERS", "off")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

fn stdout(out: &std::process::Output) -> String {
    assert_eq!(out.status.code(), Some(0));
    String::from_utf8(out.stdout.clone()).unwrap()
}

#[test]
fn a_session_start_of_each_source_prints_its_format_after_the_spool_file_is_written() {
    let mut b = built();
    fill(&mut b);
    let main = b.rig.main.clone();
    let root = b.root.clone();
    // The instruction names the binary, in the form of the shell of each source.
    let text = |powershell: bool| format!("{}\n{}", EXAMPLE.join("\n"), instruction(powershell));
    let claude = |powershell: bool| json!({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": text(powershell)}});
    let sessions = [
        (
            "claude-code",
            json!({"session_id": "a", "hook_event_name": "SessionStart", "cwd": main}),
            claude(false),
        ),
        (
            "codex",
            json!({"session_id": "b", "hook_event_name": "SessionStart", "cwd": main, "source": "startup"}),
            claude(true),
        ),
        (
            "cursor",
            json!({"session_id": "c", "hook_event_name": "sessionStart", "cwd": main}),
            json!({"additional_context": text(true)}),
        ),
        // Cursor names the folder in workspace_roots when it has no cwd.
        (
            "cursor",
            json!({"session_id": "d", "hook_event_name": "sessionStart", "workspace_roots": [main]}),
            json!({"additional_context": text(true)}),
        ),
    ];
    for (n, (source, payload, expected)) in sessions.iter().enumerate() {
        let out = run(&root, source, "post", payload);
        let printed = stdout(&out);
        assert!(
            printed.ends_with('\n') && printed.matches('\n').count() == 1,
            "one line: {printed:?}"
        );
        assert_eq!(
            serde_json::from_str::<Value>(&printed).unwrap(),
            *expected,
            "{source}"
        );
        assert_eq!(fs::read_dir(root.join("spool")).unwrap().count(), n + 1);
    }
    // Other hooks of the same sources print nothing, and a record into an unknown folder too.
    for (source, name) in [
        ("claude-code", "UserPromptSubmit"),
        ("claude-code", "PostToolUse"),
        ("codex", "Stop"),
        ("cursor", "afterFileEdit"),
        ("cursor", "stop"),
        ("cursor", "sessionEnd"),
    ] {
        let payload = json!({"session_id": "x", "hook_event_name": name, "cwd": main, "prompt": "SessionStart"});
        assert!(
            run(&root, source, "post", &payload).stdout.is_empty(),
            "{source} {name}"
        );
    }
    let stranger = b.rig.dir.path().join("stranger");
    fs::create_dir_all(&stranger).unwrap();
    let unknown = json!({"session_id": "e", "hook_event_name": "SessionStart", "cwd": stranger});
    assert!(
        run(&root, "claude-code", "post", &unknown)
            .stdout
            .is_empty()
    );
    // The journal was only read.
    let again = answer::decisions_text(&root, &main).unwrap();
    assert_eq!(list_of(&again).unwrap(), EXAMPLE.join("\n"));
}

#[test]
fn a_session_start_without_a_cwd_uses_the_working_folder_of_the_process() {
    let mut b = built();
    fill(&mut b);
    let root = b.root.clone();
    let mut child = Command::new(env!("CARGO_BIN_EXE_lemonade-host"))
        .args(["record", "--root"])
        .arg(&root)
        .args(["--source", "claude-code", "--phase", "post"])
        .current_dir(b.rig.main.join("src"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(br#"{"session_id":"f","hook_event_name":"SessionStart"}"#)
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(stdout(&out).contains("- storage: SQLite (local first)"));
}

#[test]
fn cursor_answers_before_submit_prompt_and_pre_tool_use_with_fixed_json() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    let prompt = json!({"conversation_id": "c", "hook_event_name": "beforeSubmitPrompt", "prompt": "hi", "cwd": dir.path()});
    let tool = json!({"conversation_id": "c", "hook_event_name": "preToolUse", "tool_name": "Write", "cwd": dir.path()});
    let out = run(&root, "cursor", "post", &prompt);
    assert_eq!(stdout(&out), format!("{CONTINUE}\n"));
    assert_eq!(
        serde_json::from_str::<Value>(CONTINUE).unwrap(),
        json!({"continue": true})
    );
    let out = run(&root, "cursor", "pre", &tool);
    assert_eq!(stdout(&out), format!("{ALLOW}\n"));
    assert_eq!(
        serde_json::from_str::<Value>(ALLOW).unwrap(),
        json!({"permission": "allow"})
    );
    assert_eq!(fs::read_dir(root.join("spool")).unwrap().count(), 2);
    // The same answers when record fails: unwritable root, unparseable input, empty input.
    let blocked = dir.path().join("blocked");
    fs::write(&blocked, "a file, not a folder").unwrap();
    assert_eq!(
        stdout(&run(&blocked, "cursor", "post", &prompt)),
        format!("{CONTINUE}\n")
    );
    assert_eq!(
        stdout(&run(&blocked, "cursor", "pre", &tool)),
        format!("{ALLOW}\n")
    );
    // A payload that cannot be read: only the phase tells, and only `pre` is a single hook.
    assert_eq!(
        stdout(&feed(&root, "cursor", "pre", b"not json")),
        format!("{ALLOW}\n")
    );
    assert_eq!(
        stdout(&feed(&root, "cursor", "pre", b"")),
        format!("{ALLOW}\n")
    );
    assert_eq!(stdout(&feed(&root, "cursor", "post", b"not json")), "");
    // No other hook of Cursor prints anything, nor does another source's prompt hook.
    for name in [
        "afterFileEdit",
        "postToolUse",
        "postToolUseFailure",
        "afterAgentResponse",
        "stop",
        "sessionEnd",
    ] {
        let payload = json!({"conversation_id": "c", "hook_event_name": name, "cwd": dir.path()});
        assert_eq!(
            stdout(&run(&root, "cursor", "post", &payload)),
            "",
            "{name}"
        );
    }
    let claude_prompt =
        json!({"session_id": "c", "hook_event_name": "beforeSubmitPrompt", "cwd": dir.path()});
    assert_eq!(
        stdout(&run(&root, "claude-code", "post", &claude_prompt)),
        ""
    );
    assert_eq!(stdout(&run(&root, "claude-code", "pre", &tool)), "");
}

#[test]
fn a_session_start_with_nothing_to_say_prints_nothing_and_never_creates_the_journal() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    for (source, name) in [
        ("claude-code", "SessionStart"),
        ("codex", "SessionStart"),
        ("cursor", "sessionStart"),
    ] {
        let payload = json!({"session_id": "s", "hook_event_name": name, "cwd": dir.path()});
        assert_eq!(
            stdout(&run(&root, source, "post", &payload)),
            "",
            "{source}"
        );
    }
    assert!(!root.join("journal.sqlite").exists());
    assert_eq!(fs::read_dir(root.join("spool")).unwrap().count(), 3);
}

#[test]
fn the_plan_parses_only_what_can_print() {
    let cwd = Path::new("/work");
    let start = |cwd: &str, cursor, powershell| Plan::Decisions {
        cwd: PathBuf::from(cwd),
        cursor,
        powershell,
    };
    let plan = |source, phase, input: &str| answer::plan(source, phase, input.as_bytes(), cwd);
    assert_eq!(
        plan(
            "claude-code",
            "post",
            r#"{"hook_event_name":"SessionStart","cwd":"/a"}"#
        ),
        start("/a", false, false)
    );
    assert_eq!(
        plan("codex", "post", r#"{"hook_event_name":"SessionStart"}"#),
        start("/work", false, true)
    );
    assert_eq!(
        plan(
            "cursor",
            "post",
            r#"{"hook_event_name":"sessionStart","cwd":""}"#
        ),
        start("/work", true, true)
    );
    // Cursor's agent through Claude Code hooks has the PowerShell of Cursor on Windows.
    assert_eq!(
        plan(
            "claude-code",
            "post",
            r#"{"hook_event_name":"SessionStart","cwd":"/a","cursor_version":"1"}"#
        ),
        start("/a", false, true)
    );
    assert_eq!(
        plan(
            "cursor",
            "post",
            r#"{"hook_event_name":"beforeSubmitPrompt"}"#
        ),
        Plan::Fixed(CONTINUE)
    );
    assert_eq!(
        plan("cursor", "pre", r#"{"hook_event_name":"preToolUse"}"#),
        Plan::Fixed(ALLOW)
    );
    assert_eq!(plan("cursor", "pre", r#"{}"#), Plan::Fixed(ALLOW));
    assert_eq!(
        plan("cursor", "pre", r#"{"hook_event_name":"other"}"#),
        Plan::Nothing
    );
    assert_eq!(
        plan("claude-code", "post", r#"{"hook_event_name":"Stop"}"#),
        Plan::Nothing
    );
    assert_eq!(
        plan(
            "claude-code",
            "post",
            r#"{"hook_event_name":"sessionStart"}"#
        ),
        Plan::Nothing
    );
    assert_eq!(
        plan("claude-code", "post", "[\"SessionStart\"]"),
        Plan::Nothing
    );
    assert_eq!(
        plan("other", "post", r#"{"hook_event_name":"SessionStart"}"#),
        Plan::Nothing
    );
    assert_eq!(
        plan("codex", "sideways", r#"{"hook_event_name":"SessionStart"}"#),
        Plan::Nothing
    );
    assert_eq!(answer::initial_plan("cursor", "pre"), Plan::Fixed(ALLOW));
    assert_eq!(answer::initial_plan("cursor", "post"), Plan::Nothing);
    assert_eq!(answer::initial_plan("codex", "pre"), Plan::Nothing);
}

#[test]
fn the_instruction_names_the_binary_with_slashes_and_the_shell_of_the_source() {
    let line = |bin: &str, powershell, windows| {
        answer::instruction(&answer::invocation(bin, powershell, windows))
    };
    let tail = r#"note --key "<short name>" --value "<what you assumed>" --why "<reason>""#;
    let head = "When you assume something the user did not say (a default, a limit, a naming or data choice), record it once by running: ";
    let unix = "/home/me/.local/share/lemonade/bin/lemonade-host";
    assert_eq!(line(unix, false, false), format!("{head}\"{unix}\" {tail}"));
    // PowerShell's call operator only on Windows, and only for Codex and Cursor.
    assert_eq!(line(unix, true, false), format!("{head}\"{unix}\" {tail}"));
    let win = r"C:\Users\me\AppData\Local\lemonade\bin\lemonade-host.exe";
    let slashed = "C:/Users/me/AppData/Local/lemonade/bin/lemonade-host.exe";
    assert_eq!(
        line(win, false, true),
        format!("{head}\"{slashed}\" {tail}")
    );
    assert_eq!(
        line(win, true, true),
        format!("{head}& \"{slashed}\" {tail}")
    );
}

#[test]
fn the_instruction_counts_in_the_limit_and_is_never_cut() {
    let instruction = instruction(false);
    let room = 4000 - 1 - instruction.chars().count();
    let header = HEADER.chars().count();
    // Header and one line fill the room left by the instruction exactly.
    let fits = line(room - header - 1);
    let text = answer::compose_with(std::slice::from_ref(&fits), &[], Some(&instruction)).unwrap();
    assert_eq!(text.chars().count(), 4000);
    assert_eq!(text, format!("{HEADER}\n{fits}\n{instruction}"));
    // One character more and the line gives way; the count of what is left comes before the
    // instruction.
    let over = line(room - header);
    let text = answer::compose_with(std::slice::from_ref(&over), &[], Some(&instruction)).unwrap();
    assert_eq!(
        text,
        format!("{HEADER}\n…and 1 more in LEMON.\n{instruction}")
    );
    // A list that cannot keep even its header leaves the instruction alone, whole.
    let narrow = answer::compose_with(&[line(300)], &[], Some(&"x".repeat(3900))).unwrap();
    assert_eq!(narrow, "x".repeat(3900));
    // Never cut, even when it alone is longer than the limit.
    let long = "y".repeat(5000);
    assert_eq!(
        answer::compose_with(&[line(30)], &[line(30)], Some(&long)).unwrap(),
        long
    );
    assert_eq!(answer::compose_with(&[], &[], Some(&long)).unwrap(), long);
    // No decision and no assumption: the instruction without the header.
    assert_eq!(
        answer::compose_with(&[], &[], Some("go")).unwrap(),
        "go".to_owned()
    );
    assert_eq!(answer::compose_with(&[], &[], None), None);
    // Assumptions only keep the header, as section 5.7 says.
    assert_eq!(
        answer::compose_with(&[], &[line(20)], Some("go")).unwrap(),
        format!("{HEADER}\n{ASSUMPTIONS}\n{}\ngo", line(20))
    );
}
