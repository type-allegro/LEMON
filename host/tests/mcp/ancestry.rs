//! What a hook records of the processes above it (docs/extension.md section 4.1), on every system:
//! rule 3 of section 10.5 finds the session of an MCP call by it.
use serde_json::Value;
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
};

#[test]
fn m22_record_stores_the_ancestry_of_a_process_started_two_levels_deep() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    // On Windows LEMON data must lie inside the profile folder, which is `home` here.
    let root = home.join("lemon");
    let repo = dir.path().join("repo");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(repo.join(".git")).unwrap();
    // This test starts a shell, and the shell starts `record`, as an agent runs its hooks.
    let host = env!("CARGO_BIN_EXE_lemonade-host");
    let mut shell = if cfg!(windows) {
        let mut shell = Command::new("cmd.exe");
        shell.args(["/D", "/C", host]);
        shell
    } else {
        let mut shell = Command::new("sh");
        // The second command keeps the shell from becoming `record` itself.
        shell.args(["-c", "\"$0\" \"$@\"; exit $?", host]);
        shell
    };
    let mut child = shell
        .args(["record", "--root"])
        .arg(&root)
        .args(["--source", "cursor", "--phase", "post"])
        .current_dir(&repo)
        .env("HOME", &home)
        .env("USERPROFILE", &home)
        .env("LEMON_EXTERNAL_PROVIDERS", "off")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let shell_started = lemonade_host::mcp::process::info(child.id()).unwrap().1;
    let payload = serde_json::json!({"hook_event_name": "sessionStart", "session_id": "deep",
        "conversation_id": "deep", "cursor_version": "3.35.4", "workspace_roots": [repo]});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(payload.to_string().as_bytes())
        .unwrap();
    let shell = i64::from(child.id());
    assert!(child.wait().unwrap().success());
    let written: Vec<_> = fs::read_dir(root.join("spool"))
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".json"))
        .collect();
    assert_eq!(written.len(), 1);
    let document: Value = serde_json::from_slice(&fs::read(written[0].path()).unwrap()).unwrap();
    let ancestry = document["ancestry"].as_array().unwrap();
    assert!(
        (2..=8).contains(&ancestry.len()),
        "the shell and this test at least: {document}"
    );
    assert_eq!(ancestry[0]["pid"], shell);
    assert_eq!(ancestry[0]["start"], shell_started);
    let own = std::process::id();
    assert_eq!(ancestry[1]["pid"], i64::from(own));
    assert_eq!(
        ancestry[1]["start"],
        lemonade_host::mcp::process::info(own).unwrap().1
    );
}
