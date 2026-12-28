//! The exit status of a Codex `Bash` command (docs/extension.md section 5.5): Codex's
//! `tool_response` is only the output, so `record` reads the exit code from the session transcript.
//! The payloads and transcript lines are recorded from codex-cli 0.177.4 (`fixtures/README.md`).
use crate::support::*;
use lemonade_host::journal::SpoolDoc;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
};

#[path = "../support/codex_record.rs"]
mod codex_record;
use codex_record::*;

// How often `record` looks for the line, and for how long, is counted in `record.rs` on a clock of
// the test's own: how long this computer takes to start a process is not LEMON's.

#[test]
fn a_failing_command_and_a_passing_one_take_their_exit_code_from_the_transcript() {
    let mut s = Setup::new();
    let lines: Vec<&str> = TRANSCRIPT.lines().collect();
    write_lines(&s.transcript, &lines);
    // Failing `npm test`: exit 1 after 150.96 ms.
    let doc = s.record(&s.payload(0));
    assert_eq!(
        doc.payload["lemon_exit"],
        json!({"exitCode": 1, "durationMs": 151})
    );
    let (command, episode) = s.ingest(&doc);
    assert_eq!(command.summary, "Ran npm test (exit 1)");
    assert_eq!(command.detail["exitCode"], 1);
    assert_eq!(command.detail["failed"], true);
    assert_eq!(command.detail["durationMs"], 151);
    assert_eq!(command.detail["check"], true);
    assert_eq!(episode.counts.failures, 1);
    assert_eq!(episode.verification.state, "failed");
    // Passing `node --version`: exit 0 in 4391 ns.
    let doc = s.record(&s.payload(1));
    assert_eq!(
        doc.payload["lemon_exit"],
        json!({"exitCode": 0, "durationMs": 0})
    );
    let (second, _) = s.ingest(&doc);
    assert_eq!(second.summary, "Ran node --version");
    assert_eq!(second.detail["exitCode"], 0);
    assert_eq!(second.detail["failed"], false);
    // A later passing check clears the failure.
    let ws = s.rig.workspace().id;
    let mut again = s.payload(0);
    again["tool_use_id"] = json!("exec-later");
    again["tool_response"] = json!("ok\n");
    let line = TRANSCRIPT
        .lines()
        .nth(1)
        .unwrap()
        .replace("exec-f4e6b127-663f-4711-8582-4f43003d7192", "exec-later");
    write_lines(&s.transcript, &[lines[0], lines[1], &line]);
    let doc = s.record(&again);
    assert_eq!(doc.payload["lemon_exit"]["exitCode"], 0);
    s.rig.journal.ingest_document(&doc, None).unwrap();
    let after = s
        .rig
        .journal
        .sessions(&ws, 5, None, None, doc.at + 1)
        .unwrap();
    assert_eq!(after[0].verification.state, "passed");
}

#[test]
fn without_the_line_the_exit_code_is_null_and_the_command_is_not_failed() {
    let mut s = Setup::new();
    let lines: Vec<&str> = TRANSCRIPT.lines().collect();
    // The transcript has no line for this command; record gives up (`record.rs` counts its looks).
    write_lines(&s.transcript, &[lines[1]]);
    let doc = s.record(&s.payload(0));
    assert!(doc.payload.get("lemon_exit").is_none());
    let (command, episode) = s.ingest(&doc);
    assert_eq!(command.detail["exitCode"], Value::Null);
    assert_eq!(command.detail["failed"], false);
    // Nobody told how it came out: it is neither a pass nor a failure (section 3.3).
    assert_eq!(command.summary, "Ran npm test (result not told)");
    assert_eq!(episode.verification.state, "none");
    assert_eq!(episode.counts.failures, 0);
    // No transcript at all, or none named: the same, and record still exits 0.
    fs::remove_file(&s.transcript).unwrap();
    let doc = s.record(&s.payload(0));
    assert!(doc.payload.get("lemon_exit").is_none());
    let mut bare = s.payload(1);
    bare.as_object_mut().unwrap().remove("transcript_path");
    let doc = s.record(&bare);
    assert!(doc.payload.get("lemon_exit").is_none());
}

#[test]
fn only_a_bash_post_tool_use_of_codex_reads_the_transcript() {
    let s = Setup::new();
    write_lines(&s.transcript, &TRANSCRIPT.lines().collect::<Vec<_>>());
    let mut other_tool = s.payload(0);
    other_tool["tool_name"] = json!("apply_patch");
    let doc = s.record(&other_tool);
    assert!(doc.payload.get("lemon_exit").is_none());
    let mut stop = s.payload(0);
    stop["hook_event_name"] = json!("Stop");
    let doc = s.record(&stop);
    assert!(doc.payload.get("lemon_exit").is_none());
    // The same payload from another source is left alone.
    let out = Command::new(env!("CARGO_BIN_EXE_lemonade-host"))
        .args(["record", "--root"])
        .arg(&s.root)
        .args(["--source", "claude-code", "--phase", "post"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map(|mut c| {
            c.stdin
                .take()
                .unwrap()
                .write_all(s.payload(0).to_string().as_bytes())
                .unwrap();
            c.wait_with_output().unwrap()
        })
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert!(s.last_doc().payload.get("lemon_exit").is_none());
}

#[test]
fn a_tool_response_rule_still_applies_without_lemon_exit() {
    // The existing rules: an object response with an exit code, or "Exit code: N".
    let mut s = Setup::new();
    let mut payload = s.payload(0);
    payload["tool_response"] = json!("Exit code: 3\nWall time: 1 seconds\nOutput:\nboom");
    let doc = doc_from(&s, &payload);
    let (command, _) = s.ingest(&doc);
    assert_eq!(command.detail["exitCode"], 3);
    assert_eq!(command.detail["failed"], true);
}

/// A hook can name the shell as well, as a line or as its words (section 7.3).
#[test]
fn a_hook_that_names_the_shell_tells_the_command_inside_it() {
    let chain = "npm test && npm run lint";
    for named in [
        json!(chain),
        json!(format!("/usr/bin/zsh -lc '{chain}'")),
        json!(["bash", "-lc", chain]),
    ] {
        let mut s = Setup::new();
        let mut payload = s.payload(0);
        payload["tool_input"]["command"] = named.clone();
        let doc = doc_from(&s, &payload);
        let (command, _) = s.ingest(&doc);
        assert_eq!(command.detail["command"], chain, "{named}");
        assert_eq!(command.detail["check"], true, "{named}");
    }
}

fn doc_from(s: &Setup, payload: &Value) -> SpoolDoc {
    let mut d = doc("post", T0, &s.rig.main, payload.clone(), vec![]);
    d.source = "codex".to_owned();
    d
}
