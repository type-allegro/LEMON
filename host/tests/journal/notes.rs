//! Assumptions agents record (docs/extension.md section 5.9): an agent's successful
//! `lemonade-host note` command becomes an assumption of its episode.
use crate::support::*;
use lemonade_host::journal::{JournalEvent, contract2::Decision};
use serde_json::json;
use std::path::Path;

/// A command of an agent as each tool reports it, succeeded or failed.
#[derive(Clone, Copy, Debug)]
enum Tool {
    Claude,
    Codex,
    Cursor,
}

fn command_doc(
    tool: Tool,
    at: i64,
    cwd: &Path,
    command: &str,
    failed: bool,
) -> lemonade_host::journal::SpoolDoc {
    let input = json!({ "command": command });
    match tool {
        Tool::Claude => {
            let (name, extra) = if failed {
                (
                    "PostToolUseFailure",
                    json!({"tool_name":"Bash","tool_input":input,"error":"Exit code 2\nusage"}),
                )
            } else {
                (
                    "PostToolUse",
                    json!({"tool_name":"Bash","tool_input":input,
                           "tool_response":{"stdout":"Noted","stderr":"","interrupted":false}}),
                )
            };
            doc("post", at, cwd, hook("claude-1", name, cwd, extra), vec![])
        }
        Tool::Codex => {
            let code = if failed { 2 } else { 0 };
            let payload = hook(
                "codex-1",
                "PostToolUse",
                cwd,
                json!({"tool_name":"Bash","tool_input":input,"tool_response":{"exit_code":code,"output":"x"}}),
            );
            let mut d = doc("post", at, cwd, payload, vec![]);
            d.source = "codex".to_owned();
            d
        }
        Tool::Cursor => {
            let (name, extra) = if failed {
                (
                    "postToolUseFailure",
                    json!({"tool_name":"Shell","tool_input":input,"error_message":"bad"}),
                )
            } else {
                (
                    "postToolUse",
                    json!({"tool_name":"Shell","tool_input":input,
                           "tool_output":"{\"exitCode\":0,\"stdout\":\"x\"}"}),
                )
            };
            let mut payload =
                json!({"conversation_id":"cursor-1","hook_event_name":name,"cwd":cwd});
            for (k, v) in extra.as_object().unwrap() {
                payload[k] = v.clone();
            }
            let mut d = doc("post", at, cwd, payload, vec![]);
            d.source = "cursor".to_owned();
            d
        }
    }
}

struct Notes {
    rig: Rig,
    ws: String,
    at: i64,
}

impl Notes {
    fn new() -> Self {
        let mut rig = Rig::new();
        let ws = rig.workspace().id;
        Self { rig, ws, at: T0 }
    }

    /// Runs `command` as `tool` and returns how many events that stored.
    fn run(&mut self, tool: Tool, command: &str, failed: bool) -> usize {
        self.at += 10;
        let cwd = self.rig.main.clone();
        self.rig
            .journal
            .ingest_document(&command_doc(tool, self.at, &cwd, command, failed), None)
            .unwrap()
    }

    /// The decisions as `journal.decisions` returns them (section 22.2).
    fn decisions(&self) -> Vec<Decision> {
        self.rig.journal.decision_records(&self.ws).unwrap()
    }

    fn events(&self) -> Vec<JournalEvent> {
        self.rig
            .journal
            .since(&self.ws, 0, 1000, self.at + 1)
            .unwrap()
            .events
    }
}

fn expect(d: &Decision, key: &str, value: &str) {
    assert_eq!((d.key.as_str(), d.value.as_str()), (key, value));
    assert_eq!(d.status, "assumption");
}

#[test]
fn a_successful_note_becomes_an_assumption_of_the_episode_of_each_tool() {
    let mut n = Notes::new();
    let bin = "/home/me/.local/share/lemonade/bin/lemonade-host";
    let note = format!(
        r#""{bin}" note --key "page size" --value "50 rows" --why "the API default is unknown" --paths src/list.ts,src/api.ts"#
    );
    for (tool, actor, session) in [
        (Tool::Claude, "claude-code", "claude-1"),
        (Tool::Codex, "codex", "codex-1"),
        (Tool::Cursor, "cursor", "cursor-1"),
    ] {
        // Each tool notes a value of its own, so none is a duplicate.
        let text = note.replace("50 rows", &format!("50 rows ({actor})"));
        assert_eq!(
            n.run(tool, &text, false),
            2,
            "{tool:?}: command and decision"
        );
        let found = n.decisions();
        let d = &found[0];
        expect(d, "page size", &format!("50 rows ({actor})"));
        assert_eq!(d.actor, actor);
        assert_eq!(d.rationale.as_deref(), Some("the API default is unknown"));
        assert_eq!(d.paths, ["src/list.ts", "src/api.ts"]);
        assert_eq!(d.supersedes, None);
        assert_eq!(d.confirmed, None);
        let events = n.events();
        let command = events.iter().rev().find(|e| e.kind == "command").unwrap();
        assert_eq!(
            command.summary,
            format!("Noted assumption: page size = 50 rows ({actor})")
        );
        assert_eq!(d.event, Some(command.seq));
        // The command came before any instruction: the assumption is of its session, and of
        // the command's episode, which is none (section 3.1).
        assert_eq!(command.episode, None);
        assert_eq!(
            (d.session, d.episode),
            (Some(command.session), command.episode)
        );
        let found = n
            .rig
            .journal
            .session(&n.ws, command.session, None, None, n.at + 1)
            .unwrap();
        assert_eq!(found.session.actor, actor);
        assert_eq!(found.session.agent_session.as_deref(), Some(session));
        assert_eq!(found.decisions.len(), 1);
        let created = events.iter().rev().find(|e| e.kind == "decision").unwrap();
        assert_eq!(created.actor, actor);
        assert_eq!(created.episode, command.episode);
        assert_eq!(created.detail["action"], "created");
        assert_eq!(created.detail["decision"], json!(d.id));
        assert!(created.seq > command.seq);
        assert_eq!(created.files, ["src/list.ts", "src/api.ts"]);
    }
    assert_eq!(n.decisions().len(), 3);
}

#[test]
fn shell_quoting_prefixes_and_the_powershell_form_are_read() {
    let mut n = Notes::new();
    let posix = "/opt/lemon/bin/lemonade-host";
    let cases: Vec<(String, &str, &str)> = vec![
        (
            format!(r#""{posix}" note --key "k1" --value "double ""quoted"" and \"escaped\"""#),
            "k1",
            "double quoted and \"escaped\"",
        ),
        (
            format!(r#"{posix} note --key k2 --value 'single "quoted" \ kept'"#),
            "k2",
            r#"single "quoted" \ kept"#,
        ),
        (
            format!(r"{posix} note --key k3 --value spaced\ out\ value"),
            "k3",
            "spaced out value",
        ),
        (
            format!(r#"cd /work/repo && "{posix}" note --key k4 --value v4"#),
            "k4",
            "v4",
        ),
        (
            format!(r#"LEMON_X=1 NAME='a b' "{posix}" note --key k5 --value v5"#),
            "k5",
            "v5",
        ),
        (
            format!(r#"cd "my repo" && cd sub && FOO=bar {posix} note --key k6 --value v6 2>&1"#),
            "k6",
            "v6",
        ),
        (
            r#"& "C:/Users/me/AppData/Local/lemonade/bin/lemonade-host.exe" note --key k7 --value v7"#.to_owned(),
            "k7",
            "v7",
        ),
        (
            r#"& 'C:\Users\me\lemonade-host.exe' note --key k8 --value 'it is v8'"#.to_owned(),
            "k8",
            "it is v8",
        ),
        (
            format!(r#""{posix}" note --key k9 --value "line one
line two""#),
            "k9",
            "line one\nline two",
        ),
        (
            format!(r#""{posix}" note --key k10 --value v10 && echo done"#),
            "k10",
            "v10",
        ),
    ];
    for (command, key, value) in &cases {
        n.run(Tool::Claude, command, false);
        let found = n.decisions();
        expect(&found[0], key, value);
    }
    assert_eq!(n.decisions().len(), cases.len());
}

#[test]
fn the_same_key_and_value_creates_nothing_but_a_new_value_does() {
    let mut n = Notes::new();
    let note = |value: &str| format!(r#""/x/lemonade-host" note --key "limit" --value "{value}""#);
    assert_eq!(n.run(Tool::Claude, &note("10"), false), 2);
    // Same key and value again, by the same or another agent: the command is stored, nothing else.
    assert_eq!(n.run(Tool::Claude, &note("10"), false), 1);
    assert_eq!(n.run(Tool::Codex, &note("10"), false), 1);
    assert_eq!(n.decisions().len(), 1);
    let command = n
        .events()
        .into_iter()
        .rfind(|e| e.kind == "command")
        .unwrap();
    // A command that is only a note says so, also when the same assumption was noted before.
    assert_eq!(command.summary, "Noted assumption: limit = 10");
    // Another value of the same key is a new assumption.
    n.run(Tool::Claude, &note("20"), false);
    assert_eq!(n.decisions().len(), 2);
    // A person's decision with the same key and value counts as current, too.
    let ws = n.ws.clone();
    let mut p = lemonade_host::journal::DecideParams {
        workspace: ws,
        change: "c1".into(),
        action: "create".into(),
        id: None,
        key: Some("naming".into()),
        value: Some("snake_case".into()),
        rationale: None,
        paths: None,
    };
    let decided = n.rig.journal.decide(&p, n.at).unwrap();
    n.run(
        Tool::Claude,
        r#"/x/lemonade-host note --key naming --value snake_case"#,
        false,
    );
    assert_eq!(n.decisions().len(), 3);
    // Once it is retired, noting it again creates an assumption.
    p.change = "c2".into();
    p.action = "retire".into();
    p.id = Some(decided.id);
    p.key = None;
    p.value = None;
    n.rig.journal.decide(&p, n.at).unwrap();
    n.run(
        Tool::Claude,
        r#"/x/lemonade-host note --key naming --value snake_case"#,
        false,
    );
    assert_eq!(n.decisions().len(), 4);
    expect(&n.decisions()[0], "naming", "snake_case");
}

#[test]
fn invalid_arguments_and_failed_or_other_commands_create_nothing() {
    let mut n = Notes::new();
    let long_key = "k".repeat(201);
    let long_value = "v".repeat(2001);
    let long_why = "w".repeat(4001);
    let many = (0..21)
        .map(|i| format!("p{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let invalid = [
        r#""/x/lemonade-host" note --key k"#.to_owned(),
        r#""/x/lemonade-host" note --value v"#.to_owned(),
        r#""/x/lemonade-host" note --key "" --value v"#.to_owned(),
        r#""/x/lemonade-host" note --key k --value ''"#.to_owned(),
        r#""/x/lemonade-host" note --key k --value v --extra x"#.to_owned(),
        r#""/x/lemonade-host" note --key k --key j --value v"#.to_owned(),
        r#""/x/lemonade-host" note k v"#.to_owned(),
        r#""/x/lemonade-host" notes --key k --value v"#.to_owned(),
        r#""/x/lemonade-host" --key k --value v"#.to_owned(),
        r#""/x/not-lemonade-host" note --key k --value v"#.to_owned(),
        r#"echo "/x/lemonade-host" note --key k --value v"#.to_owned(),
        format!(r#""/x/lemonade-host" note --key {long_key} --value v"#),
        format!(r#""/x/lemonade-host" note --key k --value {long_value}"#),
        format!(r#""/x/lemonade-host" note --key k --value v --why {long_why}"#),
        format!(r#""/x/lemonade-host" note --key k --value v --paths {many}"#),
    ];
    for command in &invalid {
        n.run(Tool::Claude, command, false);
    }
    assert!(n.decisions().is_empty());
    // A command that failed creates nothing, whichever way the tool reports it.
    let good = r#""/x/lemonade-host" note --key k --value v"#;
    for tool in [Tool::Claude, Tool::Codex, Tool::Cursor] {
        n.run(tool, good, true);
    }
    assert!(n.decisions().is_empty());
    assert!(n.events().iter().all(|e| e.kind != "decision"));
    // Limits are inclusive.
    let edge = format!(
        r#""/x/lemonade-host" note --key {} --value {} --why {}"#,
        "k".repeat(200),
        "v".repeat(2000),
        "w".repeat(4000)
    );
    n.run(Tool::Claude, &edge, false);
    assert_eq!(n.decisions().len(), 1);
    // The summary of a command that created nothing is the usual one.
    let first = n
        .events()
        .into_iter()
        .find(|e| e.kind == "command")
        .unwrap();
    assert!(first.summary.starts_with("Ran "));
}

#[test]
fn a_note_does_not_change_edits_or_the_verification_of_the_episode() {
    let mut n = Notes::new();
    n.run(
        Tool::Claude,
        r#""/x/lemonade-host" note --key k --value v"#,
        false,
    );
    let since = n.rig.journal.since(&n.ws, 0, 1000, n.at + 1).unwrap();
    let ep = &since.sessions[0];
    assert_eq!(ep.counts.commands, 1);
    assert_eq!(ep.counts.edits, 0);
    assert_eq!(ep.counts.failures, 0);
    assert_eq!(since.decisions.len(), 1);
}

fn note_cli(args: &[&str]) -> (Option<i32>, String, String, bool) {
    let dir = tempfile::tempdir().unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_lemonade-host"))
        .arg("note")
        .args(args)
        .current_dir(dir.path())
        .env("HOME", dir.path())
        .env("LEMON_EXTERNAL_PROVIDERS", "off")
        .output()
        .unwrap();
    // It writes nothing: the folder it ran in is still empty.
    let empty = std::fs::read_dir(dir.path()).unwrap().count() == 0;
    (
        out.status.code(),
        String::from_utf8(out.stdout).unwrap(),
        String::from_utf8(out.stderr).unwrap(),
        empty,
    )
}

#[test]
fn the_note_command_checks_its_arguments_prints_and_writes_nothing() {
    let (code, out, err, empty) = note_cli(&[
        "--key",
        "page size",
        "--value",
        "50 rows",
        "--why",
        "unknown default",
        "--paths",
        "a.ts,b.ts",
    ]);
    assert_eq!(
        (code, out.as_str(), err.as_str()),
        (Some(0), "Noted for LEMON: page size = 50 rows\n", "")
    );
    assert!(empty);
    let (code, out, _, _) = note_cli(&["--value", "v", "--key", "k"]);
    assert_eq!((code, out.as_str()), (Some(0), "Noted for LEMON: k = v\n"));
    let long = "k".repeat(201);
    let long_value = "v".repeat(2001);
    let long_why = "w".repeat(4001);
    let many = (0..21)
        .map(|i| format!("p{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let bad: Vec<Vec<&str>> = vec![
        vec![],
        vec!["--key", "k"],
        vec!["--value", "v"],
        vec!["--key", "", "--value", "v"],
        vec!["--key", "k", "--value", ""],
        vec!["--key", &long, "--value", "v"],
        vec!["--key", "k", "--value", &long_value],
        vec!["--key", "k", "--value", "v", "--why", &long_why],
        vec!["--key", "k", "--value", "v", "--paths", &many],
        vec!["--key", "k", "--value", "v", "--other", "x"],
        vec!["--key", "k", "--key", "j", "--value", "v"],
        vec!["--key", "k", "--value"],
        vec!["--key", "--value", "v"],
        vec!["k", "v"],
    ];
    for args in &bad {
        let (code, out, err, empty) = note_cli(args);
        assert_eq!(code, Some(2), "{args:?}");
        assert_eq!(out, "", "{args:?}");
        assert!(err.starts_with("Usage: lemonade-host note --key"), "{err}");
        assert_eq!(err.lines().count(), 1, "one line: {err}");
        assert!(empty);
    }
    // At the limits, and 20 paths.
    let key = "k".repeat(200);
    let value = "v".repeat(2000);
    let why = "w".repeat(4000);
    let twenty = (0..20)
        .map(|i| format!("p{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let (code, out, _, _) = note_cli(&[
        "--key", &key, "--value", &value, "--why", &why, "--paths", &twenty,
    ]);
    assert_eq!(code, Some(0));
    assert_eq!(out, format!("Noted for LEMON: {key} = {value}\n"));
}

// --- A note that is one part of a chained command (section 5.9) ------------------------------

const AGENT_HOOKS: &str = include_str!("fixtures/cursor-agent-2026.12.15-hooks.jsonl");

impl Notes {
    /// A command of a Cursor conversation that did not fail, with the output it printed.
    fn chained(&mut self, command: &str, output: &str) -> usize {
        self.chained_as(command, output, false)
    }

    fn chained_as(&mut self, command: &str, output: &str, failed: bool) -> usize {
        self.at += 10;
        let cwd = self.rig.main.clone();
        let mut payload = json!({
            "conversation_id": "cursor-chain", "hook_event_name": "postToolUse",
            "cwd": cwd, "tool_name": "Shell", "tool_input": {"command": command},
            "tool_output": json!({"output": output, "exitCode": i32::from(failed)}).to_string(),
        });
        if failed {
            payload["hook_event_name"] = json!("postToolUseFailure");
            payload["error_message"] = json!(output);
        }
        let mut d = doc("post", self.at, &cwd, payload, vec![]);
        d.source = "cursor".to_owned();
        self.rig.journal.ingest_document(&d, None).unwrap()
    }

    fn commands(&self) -> Vec<JournalEvent> {
        self.events()
            .into_iter()
            .filter(|e| e.kind == "command")
            .collect()
    }
}

#[test]
fn the_recorded_chained_command_of_cursor_agent_creates_the_assumption() {
    let mut n = Notes::new();
    let main = n.rig.main.to_string_lossy().into_owned();
    let line = AGENT_HOOKS.lines().nth(2).unwrap();
    let mut payload: serde_json::Value = serde_json::from_str(line).unwrap();
    let command = payload["tool_input"]["command"].as_str().unwrap();
    assert!(command.starts_with("printf ") && command.contains(" && \""));
    payload["tool_input"]["command"] = json!(command.replace("/work/units", &main));
    payload["workspace_roots"] = json!([main]);
    payload["transcript_path"] = json!(null);
    let mut d = doc("post", T0 + 10, &n.rig.main, payload, vec![]);
    d.source = "cursor".to_owned();
    assert_eq!(n.rig.journal.ingest_document(&d, None).unwrap(), 2);

    let found = n.decisions();
    assert_eq!(found.len(), 1);
    let d = &found[0];
    expect(d, "below-absolute-zero", "clamp toKelvin to 0 K");
    assert_eq!(d.actor, "cursor");
    assert_eq!(
        d.rationale.as_deref(),
        Some("no spec; unphysical negative K avoided")
    );
    let commands = n.commands();
    assert_eq!(commands.len(), 1);
    let command = &commands[0];
    // The event says what the work was and which assumption it noted (section 4.12, rule 2);
    // the decision event follows it.
    assert!(
        command.summary.starts_with("Wrote ")
            && command.summary.ends_with(" · noted below-absolute-zero"),
        "{}",
        command.summary
    );
    assert_eq!(d.event, Some(command.seq));
    assert_eq!(command.episode, None);
    assert_eq!(
        (d.session, d.episode),
        (Some(command.session), command.episode)
    );
    let events = n.events();
    let created = events.iter().find(|e| e.kind == "decision").unwrap();
    let at = events.iter().position(|e| e.seq == command.seq).unwrap();
    assert_eq!(
        events[at + 1].seq,
        created.seq,
        "the decision event follows the command"
    );
    assert_eq!(
        (created.actor.as_str(), created.episode),
        ("cursor", command.episode)
    );
    assert_eq!(created.detail["action"], "created");
    let found = n
        .rig
        .journal
        .session(&n.ws, command.session, None, None, n.at + 1)
        .unwrap();
    assert_eq!(found.session.actor, "cursor");
    assert_eq!(
        found.session.agent_session.as_deref(),
        Some("0a0141a1-ced8-40a6-a747-7af3496a3bac")
    );
    assert_eq!(found.decisions.len(), 1);
}

#[test]
fn a_chained_note_counts_only_when_the_output_holds_its_line() {
    let mut n = Notes::new();
    let note = r#""/x/lemonade-host" note --key k --value "v 1" --why because"#;
    // The step before it failed and the shell never ran it: no line, no assumption.
    assert_eq!(n.chained(&format!("test -f missing && {note}"), ""), 1);
    assert_eq!(
        n.chained(&format!("npm test || {note}"), "not ok 1 - something\n"),
        1
    );
    assert_eq!(
        n.chained(&format!("true; {note}"), "Noted for LEMON: k = other\n"),
        1
    );
    assert_eq!(
        n.chained(&format!("true; {note}"), "x Noted for LEMON: k = v 1"),
        1
    );
    assert!(n.decisions().is_empty());
    assert!(n.commands().iter().all(|c| c.summary.starts_with("Ran ")));
    // With its line, the same command counts, after any separator.
    for (i, separator) in ["&&", "||", ";", "|", "\n"].into_iter().enumerate() {
        let command = format!(
            "echo step {separator} {}",
            note.replace("v 1", &format!("v {i}"))
        );
        let output = format!("step\nNoted for LEMON: k = v {i}\n");
        assert_eq!(n.chained(&command, &output), 2, "{separator:?}");
    }
    assert_eq!(n.decisions().len(), 5);
    // A command that failed creates nothing, whatever its output says.
    let before = n.decisions().len();
    assert_eq!(
        n.chained_as(
            &format!("echo x && {note} && false"),
            "Noted for LEMON: k = v 1\n",
            true
        ),
        1
    );
    assert_eq!(n.decisions().len(), before);
}

#[test]
fn two_notes_in_one_command_create_two_assumptions() {
    let mut n = Notes::new();
    let one = r#""/x/lemonade-host" note --key first --value 1"#;
    let two = r#"'/x/lemonade-host' note --key second --value 2 --paths a.ts"#;
    let command = format!("printf x > a.ts && {one} && {two}");
    let output = "Noted for LEMON: first = 1\nNoted for LEMON: second = 2\n";
    // The command, and two decision events.
    assert_eq!(n.chained(&command, output), 3);
    let found = n.decisions();
    assert_eq!(found.len(), 2);
    expect(&found[1], "first", "1");
    expect(&found[0], "second", "2");
    let command_event = n.commands().remove(0);
    assert_eq!(command_event.summary, "Wrote a.ts · noted 2 assumptions");
    for d in &found {
        assert_eq!(d.event, Some(command_event.seq));
        assert_eq!(d.actor, "cursor");
        assert_eq!(
            (d.session, d.episode),
            (Some(command_event.session), command_event.episode)
        );
    }
    let decision_events: Vec<_> = n
        .events()
        .into_iter()
        .filter(|e| e.kind == "decision")
        .collect();
    assert_eq!(decision_events.len(), 2);
    assert!(decision_events.iter().all(|e| e.seq > command_event.seq));
    // Only the second one printed its line: one assumption more, the first is not new again.
    let later = format!("true && {one} && {}", two.replace("second", "third"));
    assert_eq!(n.chained(&later, "Noted for LEMON: third = 2\n"), 2);
    let found = n.decisions();
    assert_eq!(found.len(), 3);
    expect(&found[0], "third", "2");
    // One note that starts the command and one chained after it: the first counts as ever.
    let mixed = format!(r#""/x/lemonade-host" note --key head --value h && {one}"#);
    assert_eq!(n.chained(&mixed, "Noted for LEMON: first = 1\n"), 2);
    assert_eq!(n.decisions().len(), 4);
    expect(&n.decisions()[0], "head", "h");
    // The same note twice in one command is one assumption.
    let twice = r#"echo x && "/x/lemonade-host" note --key dup --value 1 && "/x/lemonade-host" note --key dup --value 1"#;
    assert_eq!(
        n.chained(
            twice,
            "Noted for LEMON: dup = 1\nNoted for LEMON: dup = 1\n"
        ),
        2
    );
    assert_eq!(n.decisions().len(), 5);
}

#[test]
fn a_separator_inside_quotes_does_not_split_a_command() {
    let mut n = Notes::new();
    // Inside the arguments of a note: the whole value is read, with or without a step before.
    let value = "a && b; c || d | e";
    let command = format!(
        r#"echo go && "/x/lemonade-host" note --key quoted --value "{value}" --why 'x; y'"#
    );
    assert_eq!(
        n.chained(&command, &format!("Noted for LEMON: quoted = {value}\n")),
        2
    );
    let d = n.decisions().remove(0);
    expect(&d, "quoted", value);
    assert_eq!(d.rationale.as_deref(), Some("x; y"));
    // A quoted note inside another command's argument is no note, even with its line printed.
    for command in [
        r#"echo "step && /x/lemonade-host note --key fake --value 1""#,
        r#"echo 'x; /x/lemonade-host note --key fake --value 1'"#,
        r#"git commit -m "docs || /x/lemonade-host note --key fake --value 1""#,
        r#"echo x \&\& /x/lemonade-host note --key fake --value 1"#,
        r#"echo go && echo "a" && echo /x/lemonade-host note --key fake --value 1"#,
    ] {
        assert_eq!(
            n.chained(command, "Noted for LEMON: fake = 1\n"),
            1,
            "{command}"
        );
    }
    assert_eq!(n.decisions().len(), 1);
    // An escaped quote does not end the quoted text that holds a separator.
    let escaped = r#"echo "say \" && /x/lemonade-host note --key fake --value 1 \"" && "/x/lemonade-host" note --key real --value 2"#;
    assert_eq!(
        n.chained(
            escaped,
            "Noted for LEMON: real = 2\nNoted for LEMON: fake = 1\n"
        ),
        2
    );
    let found = n.decisions();
    assert_eq!(found.len(), 2);
    expect(&found[0], "real", "2");
}
