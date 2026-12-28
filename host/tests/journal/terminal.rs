//! Tests of terminal commands of the person (docs/extension.md sections 4.11 and 4.15: TC4–TC6).
use crate::support::*;
use lemonade_host::journal::{Journal, JournalEvent, Shared, call_method, ingest_spool};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tempfile::TempDir;

fn git(root: &Path, args: &[&str]) {
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.invalid")
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

struct TermRig {
    _host: TempDir,
    _repo: TempDir,
    root: PathBuf,
    shared: Shared,
    ws: String,
}

impl TermRig {
    fn new(files: &[(&str, &str)]) -> Self {
        let host = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let root = canon(repo.path()).join("repo");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        for (name, text) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial"]);
        let mut journal = Journal::memory().unwrap();
        let ws = journal.open_workspace(root.to_str().unwrap()).unwrap().id;
        let shared = Shared::with_journal(host.path(), journal);
        Self {
            _host: host,
            _repo: repo,
            root,
            shared,
            ws,
        }
    }

    fn record_terminal(&self, payload: Value, now: i64) -> usize {
        let result = call_method(
            &self.shared,
            "journal.record",
            &json!({ "source": "terminal", "payload": payload }),
            now,
        )
        .unwrap();
        result["stored"].as_u64().unwrap() as usize
    }

    fn events(&self, now: i64) -> Vec<JournalEvent> {
        self.shared
            .with(|j| j.since(&self.ws, 0, 1000, now))
            .unwrap()
            .events
    }
}

fn payload(
    root: &Path,
    cwd: &Path,
    command: &str,
    exit_code: Option<i64>,
    started_at: i64,
    ended_at: i64,
) -> Value {
    json!({
        "root": root,
        "cwd": cwd,
        "command": command,
        "confidence": "high",
        "exitCode": exit_code,
        "startedAt": started_at,
        "endedAt": ended_at,
        "output": "",
        "terminal": "bash",
    })
}

// TC4: a terminal record of `npm test` failing then passing -> two person command events,
// check true, person verification passed.
#[test]
fn tc4_terminal_check_failing_then_passing_updates_person_verification() {
    let rig = TermRig::new(&[("a.js", "export const x = 1;\n")]);
    let mut fail_payload = payload(&rig.root, &rig.root, "npm test", Some(1), T0, T0 + 1400);
    fail_payload["output"] = json!("FAIL a.test.js\n1 failed");
    assert_eq!(rig.record_terminal(fail_payload, T0 + 1400), 1);

    // After the first failing check, person verification is failed.
    let mid = rig
        .shared
        .with(|j| j.since(&rig.ws, 0, 1000, T0 + 1500))
        .unwrap();
    assert_eq!(mid.sessions.len(), 1);
    assert_eq!(mid.sessions[0].actor, "person");
    assert_eq!(mid.sessions[0].title, "Your edits");
    assert_eq!(mid.sessions[0].verification.state, "failed");

    let mut pass_payload = payload(
        &rig.root,
        &rig.root,
        "npm test",
        Some(0),
        T0 + 5000,
        T0 + 6200,
    );
    pass_payload["output"] = json!("PASS a.test.js\n2 passed");
    assert_eq!(rig.record_terminal(pass_payload, T0 + 6200), 1);

    let since = rig
        .shared
        .with(|j| j.since(&rig.ws, 0, 1000, T0 + 7000))
        .unwrap();
    assert_eq!(since.sessions.len(), 1);
    let session = &since.sessions[0];
    assert_eq!(session.actor, "person");
    assert_eq!(session.counts.commands, 2);
    assert_eq!(session.counts.failures, 1);
    assert_eq!(session.verification.state, "passed");
    assert_eq!(session.verification.checks.len(), 1);
    assert_eq!(session.verification.checks[0].command, "npm test");
    assert_eq!(session.verification.checks[0].exit_code, Some(0));
    assert!(!session.verification.checks[0].failed);

    let cmds: Vec<&JournalEvent> = since
        .events
        .iter()
        .filter(|e| e.kind == "command")
        .collect();
    assert_eq!(cmds.len(), 2);
    assert_eq!(cmds[0].actor, "person");
    assert_eq!(cmds[0].summary, "Ran npm test (exit 1)");
    assert_eq!(
        cmds[0].summary_code.as_ref().unwrap()["code"],
        "summary.command.ran"
    );
    assert_eq!(cmds[0].detail["kind"], "command");
    assert_eq!(cmds[0].detail["command"], "npm test");
    assert_eq!(cmds[0].detail["exitCode"], 1);
    assert_eq!(cmds[0].detail["failed"], true);
    assert_eq!(cmds[0].detail["check"], true);
    assert_eq!(cmds[0].detail["durationMs"], 1400);
    assert_eq!(cmds[0].detail["declined"], false);
    assert_eq!(cmds[0].detail["terminal"], "bash");
    assert_eq!(cmds[0].detail["output"], "FAIL a.test.js\n1 failed");
    assert!(cmds[0].detail.get("uncertain").is_none());

    assert_eq!(cmds[1].actor, "person");
    assert_eq!(cmds[1].summary, "Ran npm test (passed)");
    assert_eq!(cmds[1].detail["exitCode"], 0);
    assert_eq!(cmds[1].detail["failed"], false);
    assert_eq!(cmds[1].detail["check"], true);
    assert_eq!(cmds[1].detail["durationMs"], 1200);
    assert_eq!(cmds[1].detail["terminal"], "bash");

    // Contract 2 journal.session returns the exact section 22.2 shape too.
    let view = rig
        .shared
        .with(|j| j.session(&rig.ws, session.id, None, None, T0 + 7000))
        .unwrap();
    assert_eq!(view.episodes.len(), 1);
    assert_eq!(view.episodes[0].verification.state, "passed");
    assert_eq!(view.events.len(), 2);
    assert_eq!(view.events[0].session, session.id);
    assert_eq!(view.events[0].episode, Some(view.episodes[0].id));
    assert!(view.events[0].call.is_none());
    assert!(view.events[0].confidence.is_none());
    assert!(view.events[0].step.is_none());
}

// TC5: an agent command `npm test` at t and a terminal `npm test` ending at t + 1 s in the same
// tree -> ingest both -> one event (the agent's).
#[test]
fn tc5_terminal_command_matching_agent_command_within_two_seconds_is_deduped() {
    let rig = TermRig::new(&[("a.js", "export const x = 1;\n")]);
    // Cursor agent runs `npm test` at T0.
    let cursor_doc = lemonade_host::journal::SpoolDoc {
        v: 1,
        source: "cursor".to_owned(),
        phase: "post".to_owned(),
        at: T0,
        cwd: rig.root.to_string_lossy().into_owned(),
        pid: 1,
        payload: json!({
            "conversation_id": "cursor-term-1",
            "hook_event_name": "postToolUse",
            "cursor_version": "2.0.0",
            "workspace_roots": [&rig.root],
            "tool_name": "Shell",
            "tool_input": { "command": "npm test" },
            "tool_output": "{\"exitCode\":0,\"output\":\"ok\"}"
        }),
        files: vec![],
    };
    rig.shared
        .with(|j| {
            j.ingest_document(&cursor_doc, None)
                .map_err(|e| panic!("{e}"))
        })
        .unwrap();

    // Terminal reports the same command ending at T0 + 1000 (within 2 s) -> not stored again.
    let same = payload(
        &rig.root,
        &rig.root,
        "npm test",
        Some(0),
        T0 - 500,
        T0 + 1000,
    );
    assert_eq!(rig.record_terminal(same, T0 + 1000), 0);

    let events = rig.events(T0 + 2000);
    let cmds: Vec<&JournalEvent> = events.iter().filter(|e| e.kind == "command").collect();
    assert_eq!(cmds.len(), 1);
    assert_eq!(cmds[0].actor, "cursor");

    // A different command within 2 s IS stored.
    let other_cmd = payload(
        &rig.root,
        &rig.root,
        "npm run lint",
        Some(0),
        T0 + 500,
        T0 + 1200,
    );
    assert_eq!(rig.record_terminal(other_cmd, T0 + 1200), 1);

    // The same command more than 2 s after the agent command IS stored.
    let later = payload(
        &rig.root,
        &rig.root,
        "npm test",
        Some(0),
        T0 + 2500,
        T0 + 3000,
    );
    assert_eq!(rig.record_terminal(later, T0 + 3000), 1);

    let cmds: Vec<(&str, &str)> = rig
        .events(T0 + 5000)
        .into_iter()
        .filter(|e| e.kind == "command")
        .map(|e| {
            let actor = if e.actor == "cursor" {
                "cursor"
            } else {
                "person"
            };
            let cmd = if e.detail["command"] == "npm test" {
                "npm test"
            } else {
                "npm run lint"
            };
            (actor, cmd)
        })
        .collect();
    assert_eq!(
        cmds,
        vec![
            ("cursor", "npm test"),
            ("person", "npm run lint"),
            ("person", "npm test"),
        ]
    );
}

// TC6: a terminal `git checkout -- a.js` that changed a.js -> the scan of section 4.8 ->
// a person edit of a.js with `via`.
#[test]
fn tc6_terminal_git_checkout_credits_changed_file_to_person_with_via() {
    let rig = TermRig::new(&[("a.js", "one\ntwo\n")]);
    let a = rig.root.join("a.js");
    // An agent previously edited a.js so the journal holds its modified version.
    fs::write(&a, "one\ntwo\nthree\n").unwrap();
    rig.shared
        .with(|j| {
            write_tool(
                j,
                T0,
                &rig.root,
                "agent-1",
                &a,
                Some("one\ntwo\n"),
                "one\ntwo\nthree\n",
            );
            Ok(())
        })
        .unwrap();

    // The person runs `git checkout -- a.js` in a VS Code terminal.
    git(&rig.root, &["checkout", "--", "a.js"]);
    assert_eq!(fs::read_to_string(&a).unwrap(), "one\ntwo\n");

    let cmd = "git checkout -- a.js";
    assert_eq!(
        rig.record_terminal(
            payload(&rig.root, &rig.root, cmd, Some(0), T0 + 1000, T0 + 1200),
            T0 + 1200,
        ),
        1
    );

    let queued = rig.shared.with(|j| Ok(j.scans_waiting())).unwrap();
    assert_eq!(queued, 1);
    let scanned = rig
        .shared
        .with(|j| Ok(j.scan_pending_now(T0 + 3000)))
        .unwrap();
    assert_eq!(scanned, 1);

    let events = rig.events(T0 + 5000);
    let term_cmd = events
        .iter()
        .find(|e| e.kind == "command" && e.actor == "person")
        .unwrap();
    let person_edit = events
        .iter()
        .find(|e| e.kind == "edit" && e.actor == "person")
        .unwrap();
    assert_eq!(person_edit.detail["path"], "a.js");
    assert_eq!(person_edit.detail["via"], json!(term_cmd.id));
    assert_eq!(person_edit.files, ["a.js"]);
    assert_eq!(
        person_edit.summary,
        "Changed a.js (+0 \u{2212}1) by git checkout -- a.js"
    );
    assert_eq!(person_edit.confidence.as_ref().unwrap()["level"], "command");
    let version = rig
        .shared
        .with(|j| j.version(&rig.ws, person_edit.detail["version"].as_i64().unwrap()))
        .unwrap();
    assert_eq!(version.text.as_deref(), Some("one\ntwo\n"));
    assert_eq!(version.previous.as_deref(), Some("one\ntwo\nthree\n"));
}

#[test]
fn terminal_scan_runs_through_ingest_spool_when_root_has_no_spool_folder_yet() {
    let rig = TermRig::new(&[("a.js", "one\n")]);
    assert!(
        !rig.shared.root().join("spool").exists(),
        "root starts with no spool directory"
    );

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    // Written while the command ran, whatever the clock says by the time the file is there.
    let file = rig.root.join("a.js");
    fs::write(&file, "one\nchanged-by-terminal\n").unwrap();
    let ran = std::time::UNIX_EPOCH + Duration::from_millis(now as u64 - 25);
    let file = fs::File::options().write(true).open(&file).unwrap();
    file.set_modified(ran).unwrap();
    drop(file);
    let cmd = "echo changed-by-terminal >> a.js";
    let before = std::time::Instant::now();
    assert_eq!(
        rig.record_terminal(
            payload(&rig.root, &rig.root, cmd, Some(0), now - 50, now),
            now,
        ),
        1
    );
    // Still no spool folder on disk.
    assert!(!rig.shared.root().join("spool").exists());
    // Not due yet before the 1.5 s delay, which began after `before`.
    ingest_spool(&rig.shared);
    let passed = before.elapsed();
    let scanned = rig.events(now + 10_000).iter().any(|e| e.kind == "edit");
    assert!(
        !scanned || passed >= Duration::from_millis(1500),
        "scanned before the delay: {passed:?}"
    );
    // After the delay, ingest_spool runs the due scan even with no spool folder.
    std::thread::sleep(Duration::from_millis(1600));
    passes_until_scanned(&rig.shared);
    let events = rig.events(now + 10_000);
    let cmd_ev = events.iter().find(|e| e.kind == "command").unwrap();
    let edit = events
        .iter()
        .find(|e| e.kind == "edit" && e.actor == "person")
        .expect("scan must credit changed file even without a spool folder");
    assert_eq!(edit.detail["path"], "a.js");
    assert_eq!(edit.detail["via"], json!(cmd_ev.id));
    assert_eq!(edit.detail["added"], 1);
}

#[test]
fn low_confidence_output_tail_script_summary_and_validation() {
    let rig = TermRig::new(&[("a.js", "x\n")]);
    let long_out = format!("{}TAIL_END", "a".repeat(5000));
    let low = json!({
        "root": &rig.root,
        "cwd": &rig.root,
        "command": "node -e \"process.exit(3)\"",
        "confidence": "low",
        "exitCode": 3,
        "startedAt": T0,
        "endedAt": T0 + 250,
        "output": long_out,
        "terminal": "pwsh",
    });
    assert_eq!(rig.record_terminal(low, T0 + 250), 1);

    let events = rig.events(T0 + 1000);
    assert_eq!(events.len(), 1);
    let ev = &events[0];
    assert_eq!(
        ev.summary,
        "Ran a Node script (1 line): process.exit(3) (exit 3)"
    );
    assert_eq!(
        ev.summary_code.as_ref().unwrap()["code"],
        "summary.command.scriptFirstOne"
    );
    assert_eq!(ev.detail["uncertain"], true);
    assert_eq!(ev.detail["exitCode"], 3);
    assert_eq!(ev.detail["failed"], true);
    assert_eq!(ev.detail["check"], false);
    assert_eq!(ev.detail["durationMs"], 250);
    assert_eq!(ev.detail["terminal"], "pwsh");
    let out = ev.detail["output"].as_str().unwrap();
    assert_eq!(out.chars().count(), 4000);
    assert!(out.ends_with("TAIL_END"));

    // cwd outside root is refused.
    let outside = rig.root.parent().unwrap().to_path_buf();
    let bad = payload(&rig.root, &outside, "ls", Some(0), T0 + 500, T0 + 600);
    let err = call_method(
        &rig.shared,
        "journal.record",
        &json!({ "source": "terminal", "payload": bad }),
        T0 + 600,
    )
    .unwrap_err();
    assert_eq!(err.kind, lemonade_host::api::ErrorKind::Invalid);

    // Unknown field is refused.
    let mut extra = payload(&rig.root, &rig.root, "ls", Some(0), T0 + 500, T0 + 600);
    extra["unknown"] = json!(1);
    let err = call_method(
        &rig.shared,
        "journal.record",
        &json!({ "source": "terminal", "payload": extra }),
        T0 + 600,
    )
    .unwrap_err();
    assert_eq!(err.kind, lemonade_host::api::ErrorKind::Invalid);
}

// PowerShell tells VS Code whether a command succeeded, not its code: `failed` without a code.
#[test]
fn a_failed_command_without_a_code_is_failed_and_names_no_code() {
    let rig = TermRig::new(&[("a.js", "x\n")]);
    let mut check = payload(&rig.root, &rig.root, "npm test", None, T0, T0 + 900);
    check["failed"] = json!(true);
    assert_eq!(rig.record_terminal(check, T0 + 900), 1);
    let silent = payload(&rig.root, &rig.root, "ls", None, T0 + 2000, T0 + 2100);
    assert_eq!(rig.record_terminal(silent, T0 + 2100), 1);

    let events = rig.events(T0 + 3000);
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].detail["exitCode"], Value::Null);
    assert_eq!(events[0].detail["failed"], true);
    assert!(
        events[0].summary.ends_with("(failed)"),
        "{}",
        events[0].summary
    );
    assert!(!events[0].summary.contains("exit"), "{}", events[0].summary);
    // Without the word of the shell a missing code says nothing.
    assert_eq!(events[1].detail["exitCode"], Value::Null);
    assert_eq!(events[1].detail["failed"], false);
    assert!(!events[1].summary.contains("failed"));

    // The failed check counts as one, as a check with a code does.
    let session = rig
        .shared
        .with(|j| j.since(&rig.ws, 0, 1000, T0 + 3000))
        .unwrap()
        .sessions
        .remove(0);
    let session = serde_json::to_value(&session).unwrap();
    assert_eq!(session["verification"]["state"], "failed");
    assert_eq!(
        session["verification"]["checks"][0]["exitCode"],
        Value::Null
    );
    assert_eq!(session["verification"]["checks"][0]["failed"], true);
}

#[test]
fn failed_beside_an_exit_code_is_refused() {
    let rig = TermRig::new(&[("a.js", "x\n")]);
    for (code, failed) in [(3, true), (0, true), (1, false)] {
        let mut both = payload(&rig.root, &rig.root, "ls", Some(code), T0, T0 + 100);
        both["failed"] = json!(failed);
        let err = call_method(
            &rig.shared,
            "journal.record",
            &json!({ "source": "terminal", "payload": both }),
            T0 + 100,
        )
        .unwrap_err();
        assert_eq!(err.kind, lemonade_host::api::ErrorKind::Invalid);
    }
    assert!(rig.events(T0 + 200).is_empty());
}

// Section 4.3: a window that got no answer tells its record once more.
#[test]
fn a_command_told_twice_is_stored_once() {
    let rig = TermRig::new(&[("a.js", "export const x = 1;\n")]);
    let told = |command: &str, ended: i64, terminal: &str| {
        let mut p = payload(&rig.root, &rig.root, command, Some(0), T0, ended);
        p["terminal"] = json!(terminal);
        rig.record_terminal(p, T0 + 60_000)
    };
    assert_eq!(told("npm test", T0 + 1000, "bash"), 1);
    assert_eq!(told("npm test", T0 + 1000, "bash"), 0);
    // The same words again a moment later, in another terminal, or other words are others.
    assert_eq!(told("npm test", T0 + 1001, "bash"), 1);
    assert_eq!(told("npm test", T0 + 1000, "zsh"), 1);
    assert_eq!(told("npm run lint", T0 + 1000, "bash"), 1);
    let session = &rig
        .shared
        .with(|j| j.since(&rig.ws, 0, 1000, T0 + 61_000))
        .unwrap()
        .sessions[0];
    assert_eq!(session.counts.commands, 4);
}

// Section 4.3: a save no host took then has the time it was made at, not that of its telling.
#[test]
fn a_save_told_late_keeps_its_own_time() {
    let rig = TermRig::new(&[("a.js", "export const x = 1;\n")]);
    let save = |text: &str, at: Option<i64>, now: i64| {
        let mut payload = json!({ "root": rig.root, "path": "a.js", "text": text });
        if let Some(at) = at {
            payload["at"] = json!(at);
        }
        call_method(
            &rig.shared,
            "journal.record",
            &json!({ "source": "vscode", "payload": payload }),
            now,
        )
    };
    let stored = |r: lemonade_host::api::ApiResult<Value>| r.unwrap()["stored"].as_u64().unwrap();
    assert_eq!(stored(save("two\n", Some(T0 + 500), T0 + 90_000)), 1);
    // Told once more after an answer that was lost: the text is there already.
    assert_eq!(stored(save("two\n", Some(T0 + 500), T0 + 91_000)), 0);
    assert_eq!(stored(save("three\n", None, T0 + 92_000)), 1);
    // A clock that is ahead does not put it into the future.
    assert_eq!(stored(save("four\n", Some(T0 + 500_000), T0 + 93_000)), 1);
    assert!(save("five\n", Some(-1), T0 + 94_000).is_err());
    let at: Vec<i64> = rig
        .events(T0 + 95_000)
        .iter()
        .filter(|e| e.kind == "edit")
        .map(|e| e.at)
        .collect();
    assert_eq!(at, [T0 + 500, T0 + 92_000, T0 + 93_000]);
}
