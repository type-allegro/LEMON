//! `lemonade-host record`: trimming, file capture, limits and the exit code.
use super::support::*;
use lemonade_host::journal::{SpoolDoc, record_run};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

fn run(root: &Path, phase: &str, input: &[u8]) -> Option<PathBuf> {
    record_run(
        root,
        "claude-code",
        phase,
        &mut Cursor::new(input.to_vec()),
        root,
        T0,
        4242,
    )
    .unwrap()
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[test]
fn writes_one_spool_file_and_captures_the_file_of_an_edit() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    let work = dir.path().join("work");
    fs::create_dir_all(&work).unwrap();
    let target = work.join("a.txt");
    fs::write(&target, "hello\nworld\n").unwrap();
    let payload = json!({
        "session_id": "s", "hook_event_name": "PostToolUse", "cwd": work,
        "tool_name": "Write", "tool_input": {"file_path": target, "content": "hello\nworld\n"},
    });
    let path = run(&root, "post", payload.to_string().as_bytes()).unwrap();
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    assert!(
        name.starts_with(&format!("{:016}-4242-", T0)) && name.ends_with(".json"),
        "{name}"
    );
    assert_eq!(name.len(), 16 + 1 + 4 + 1 + 4 + 5);
    let spool = path.parent().unwrap();
    assert_eq!(
        fs::read_dir(spool).unwrap().count(),
        1,
        "no temporary file stays"
    );
    let doc = read(&path);
    assert_eq!(
        (
            doc["v"].clone(),
            doc["source"].clone(),
            doc["phase"].clone()
        ),
        (json!(1), json!("claude-code"), json!("post"))
    );
    assert_eq!(doc["at"], T0);
    assert_eq!(doc["cwd"], work.to_str().unwrap());
    assert_eq!(doc["pid"], 4242);
    assert!(
        doc["payload"]["tool_input"].get("content").is_none(),
        "Write content is dropped"
    );
    assert_eq!(doc["files"][0]["text"], "hello\nworld\n");
    assert_eq!(doc["files"][0]["hash"], sha("hello\nworld\n"));
    assert_eq!(doc["files"][0]["size"], 12);
    SpoolDoc::parse(&fs::read(&path).unwrap()).unwrap();
}

#[test]
fn a_missing_binary_or_large_file_has_text_null() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    let work = dir.path().to_path_buf();
    let capture = |name: &str, bytes: Option<Vec<u8>>| {
        let target = work.join(name);
        if let Some(bytes) = bytes {
            fs::write(&target, bytes).unwrap();
        }
        let payload = json!({"session_id":"s","hook_event_name":"PreToolUse","cwd":work,
            "tool_name":"Edit","tool_input":{"file_path":target,"old_string":"a","new_string":"b"}});
        let path = run(&root, "pre", payload.to_string().as_bytes()).unwrap();
        let doc = read(&path);
        assert_eq!(
            doc["payload"]["tool_input"],
            json!({"file_path": target}),
            "edit strings are dropped"
        );
        doc["files"][0].clone()
    };
    let missing = capture("missing.txt", None);
    assert_eq!(
        (
            missing["text"].clone(),
            missing["hash"].clone(),
            missing["size"].clone()
        ),
        (Value::Null, Value::Null, Value::Null)
    );
    let binary = capture("b.bin", Some(vec![0xff, 0xfe, 0x00, 0x41]));
    assert_eq!(binary["text"], Value::Null);
    assert_eq!(binary["size"], 4);
    assert_eq!(
        binary["hash"],
        hex::encode(<sha2::Sha256 as sha2::Digest>::digest([
            0xffu8, 0xfe, 0x00, 0x41
        ]))
    );
    let nul = capture("n.txt", Some(b"a\0b".to_vec()));
    assert_eq!(nul["text"], Value::Null);
    let big = capture("big.txt", Some(vec![b'x'; 2 * 1024 * 1024 + 1]));
    assert_eq!(
        (big["text"].clone(), big["size"].clone()),
        (Value::Null, json!(2 * 1024 * 1024 + 1))
    );
    assert!(big["hash"].is_string());
    let edge = capture("edge.txt", Some(vec![b'y'; 2 * 1024 * 1024]));
    assert!(edge["text"].is_string());
    let directory = {
        fs::create_dir_all(work.join("dir")).unwrap();
        capture("dir", None)
    };
    assert_eq!(directory["hash"], Value::Null);
}

#[test]
fn trimming_follows_the_rules_of_the_contract() {
    let dir = tempfile::tempdir().unwrap();
    let long = format!("{}{}", "a".repeat(5000), "z".repeat(5000));
    let payload = json!({
        "session_id":"s","hook_event_name":"UserPromptSubmit","cwd":dir.path(),
        "prompt": "p".repeat(30000), "other": long, "short": "ok",
        "tool_name":"Read","tool_response":{"file":{"content": long}},
    });
    let path = run(
        &dir.path().join("r"),
        "post",
        payload.to_string().as_bytes(),
    )
    .unwrap();
    let p = &read(&path)["payload"];
    assert_eq!(p["prompt"].as_str().unwrap().chars().count(), 20000);
    let other = p["other"].as_str().unwrap();
    assert_eq!(other.chars().count(), 6003);
    assert!(other.starts_with(&"a".repeat(4000)) && other.ends_with(&"z".repeat(2000)));
    assert!(other.contains("\n…\n"));
    assert_eq!(p["short"], "ok");
    assert!(p.get("tool_response").is_none(), "Read results are dropped");
    // Other tools keep their response, trimmed.
    let bash = json!({"session_id":"s","hook_event_name":"PostToolUse","cwd":dir.path(),
        "tool_name":"Bash","tool_input":{"command":"x"},"tool_response":{"stdout": long}});
    let path = run(&dir.path().join("r"), "post", bash.to_string().as_bytes()).unwrap();
    assert_eq!(
        read(&path)["payload"]["tool_response"]["stdout"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        6003
    );
}

#[test]
fn the_stop_message_comes_from_the_payload_or_the_tail_of_the_transcript() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("r");
    let direct = json!({"session_id":"s","hook_event_name":"Stop","cwd":dir.path(),"last_assistant_message":"All done."});
    let doc = read(&run(&root, "post", direct.to_string().as_bytes()).unwrap());
    assert_eq!(doc["payload"]["last_assistant_message"], "All done.");
    assert!(doc["payload"].get("lemon_message").is_none());

    let transcript = dir.path().join("t.jsonl");
    let mut text = String::new();
    // More than 256 KiB before the end, so the first line of the tail is cut.
    for i in 0..60 {
        text.push_str(&json!({"type":"user","message":{"role":"user","content":format!("{i} {}", "q".repeat(6000))}}).to_string());
        text.push('\n');
    }
    text.push_str(&json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Earlier answer"}]}}).to_string());
    text.push('\n');
    text.push_str(&json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"The final answer."},{"type":"tool_use","name":"X"}]}}).to_string());
    text.push('\n');
    text.push_str(&json!({"type":"user","message":{"role":"user","content":"thanks"}}).to_string());
    text.push('\n');
    fs::write(&transcript, text).unwrap();
    let stop = json!({"session_id":"s","hook_event_name":"Stop","cwd":dir.path(),"transcript_path":transcript});
    let doc = read(&run(&root, "post", stop.to_string().as_bytes()).unwrap());
    assert_eq!(doc["payload"]["lemon_message"], "The final answer.");
    // A missing transcript gives no message and no failure.
    let gone = json!({"session_id":"s","hook_event_name":"Stop","cwd":dir.path(),"transcript_path":dir.path().join("none")});
    let doc = read(&run(&root, "post", gone.to_string().as_bytes()).unwrap());
    assert!(doc["payload"].get("lemon_message").is_none());
}

#[test]
fn the_working_folder_defaults_to_the_process_folder() {
    let dir = tempfile::tempdir().unwrap();
    let path = run(
        dir.path(),
        "post",
        br#"{"session_id":"s","hook_event_name":"Stop"}"#,
    )
    .unwrap();
    assert_eq!(read(&path)["cwd"], dir.path().to_str().unwrap());
}

#[test]
fn input_that_is_too_large_or_not_json_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("r");
    assert!(run(&root, "post", b"not json at all").is_none());
    assert!(run(&root, "post", b"[1,2,3]").is_none());
    assert!(run(&root, "post", b"").is_none());
    assert!(!root.join("spool").exists() || fs::read_dir(root.join("spool")).unwrap().count() == 0);
    let limit = 8 * 1024 * 1024;
    let make = |total: usize| {
        let head = br#"{"session_id":"s","hook_event_name":"PostToolUse","cwd":"/","tool_name":"X","pad":""#;
        let tail = br#""}"#;
        let mut bytes = head.to_vec();
        bytes.resize(total - tail.len(), b'p');
        bytes.extend_from_slice(tail);
        bytes
    };
    assert!(
        run(&root, "post", &make(limit)).is_some(),
        "exactly 8 MiB is read"
    );
    assert!(
        run(&root, "post", &make(limit + 1)).is_none(),
        "above 8 MiB is dropped"
    );
    assert!(run(&root, "sideways", b"{}").is_none());
}

/// The hook event the kill run lost (docs/extension.md section 25, N5). The caller wrote the
/// whole document and then did not close stdin: there a harness whose event loop did not run for
/// more than 2 s while it listed the machine's processes, elsewhere a caller that closes the pipe
/// only once its hook has ended. `record` waited for the end of input, its 2 s ran out and it
/// exited 0 with nothing written. The document is whole when its last bracket arrived.
#[test]
fn an_event_whose_caller_keeps_stdin_open_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    let mut child = Command::new(env!("CARGO_BIN_EXE_lemonade-host"))
        .args(["record", "--root", root.to_str().unwrap()])
        .args(["--source", "claude-code", "--phase", "post"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin
        .write_all(br#"{"session_id":"held","hook_event_name":"Stop","cwd":"/"}"#)
        .unwrap();
    stdin.flush().unwrap();
    // Stdin stays open until `record` has ended.
    let status = child.wait().unwrap();
    drop(stdin);
    assert_eq!(status.code(), Some(0));
    let spooled: Vec<_> = fs::read_dir(root.join("spool"))
        .map(|entries| entries.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    assert_eq!(spooled.len(), 1, "the event is in the spool: {spooled:?}");
    assert_eq!(
        spooled[0].extension().and_then(|e| e.to_str()),
        Some("json")
    );
    assert_eq!(read(&spooled[0])["payload"]["session_id"], "held");
}

#[test]
fn the_command_exits_zero_prints_nothing_and_does_not_touch_the_database() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    let exe = env!("CARGO_BIN_EXE_lemonade-host");
    let feed = |args: &[&str], input: &[u8]| {
        let mut child = Command::new(exe)
            .arg("record")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // record may finish (and close its stdin) before the whole input is written, for example
        // when it refuses its arguments: a broken pipe here is its normal behavior, not a failure.
        let _ = child.stdin.take().unwrap().write_all(input);
        child.wait_with_output().unwrap()
    };
    let root_arg = root.to_str().unwrap();
    let out = feed(
        &["--root", root_arg, "--source", "claude-code"],
        b"definitely not JSON",
    );
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty());
    let ok = feed(
        &[
            "--root",
            root_arg,
            "--source",
            "claude-code",
            "--phase",
            "pre",
        ],
        br#"{"session_id":"s","hook_event_name":"Stop","cwd":"/"}"#,
    );
    assert_eq!(ok.status.code(), Some(0));
    assert!(ok.stdout.is_empty());
    assert_eq!(fs::read_dir(root.join("spool")).unwrap().count(), 1);
    assert!(
        !root.join("journal.sqlite").exists(),
        "record never opens the database"
    );
    // Bad arguments still exit 0.
    let bad = feed(&["--nonsense"], b"{}");
    assert_eq!(bad.status.code(), Some(0));
    assert!(bad.stdout.is_empty());
}
