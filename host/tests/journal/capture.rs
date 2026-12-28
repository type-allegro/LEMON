//! `lemonade-host record` for Codex and Cursor: which files are captured (docs/extension.md
//! sections 5.5 and 5.6), and the trimming of Cursor's edit tools.
use super::support::*;
use lemonade_host::journal::{SpoolDoc, record_run};
use serde_json::{Value, json};
use std::{fs, io::Cursor, path::Path};

fn run(root: &Path, source: &str, phase: &str, payload: &Value, cwd: &Path) -> Value {
    let path = record_run(
        root,
        source,
        phase,
        &mut Cursor::new(payload.to_string().into_bytes()),
        cwd,
        T0,
        4242,
    )
    .unwrap()
    .unwrap();
    let bytes = fs::read(&path).unwrap();
    SpoolDoc::parse(&bytes).unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn captured(doc: &Value) -> Vec<(String, Option<String>)> {
    doc["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap().to_owned(),
                f["text"].as_str().map(str::to_owned),
            )
        })
        .collect()
}

fn codex_payload(hook: &str, cwd: &Path, patch: &str) -> Value {
    json!({
        "session_id": "s", "turn_id": "t", "hook_event_name": hook, "cwd": cwd,
        "tool_name": "apply_patch", "tool_input": {"command": patch},
    })
}

#[test]
fn an_apply_patch_captures_every_path_it_names_in_both_phases() {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("work");
    fs::create_dir_all(work.join("src")).unwrap();
    fs::write(work.join("src/upd.txt"), "before\n").unwrap();
    fs::write(work.join("src/old.txt"), "to move\n").unwrap();
    fs::write(work.join("src/gone.txt"), "to delete\n").unwrap();
    let outside = dir.path().join("abs.txt");
    let patch = format!(
        "*** Begin Patch\n*** Add File: src/new.txt\n+hello\n*** Update File: src/upd.txt\n@@\n-before\n+after\n*** Update File: src/old.txt\n*** Move to: src/moved.txt\n@@\n-to move\n+moved\n*** Delete File: src/gone.txt\n*** Add File: {}\n+abs\n*** Update File: src/upd.txt\n@@\n*** End Patch\n",
        outside.display()
    );
    let root = dir.path().join("root");
    let pre = run(
        &root,
        "codex",
        "pre",
        &codex_payload("PreToolUse", &work, &patch),
        &work,
    );
    // Every path once, in order, relative to cwd; a missing file is captured as missing.
    let names: Vec<String> = captured(&pre)
        .iter()
        .map(|(p, _)| {
            Path::new(p)
                .strip_prefix(&work)
                .map(|rel| {
                    rel.to_string_lossy()
                        .replace(std::path::MAIN_SEPARATOR, "/")
                })
                .unwrap_or_else(|_| p.to_owned())
        })
        .collect();
    assert_eq!(
        names,
        [
            "src/new.txt",
            "src/upd.txt",
            "src/old.txt",
            "src/moved.txt",
            "src/gone.txt",
            outside.to_str().unwrap()
        ]
    );
    let texts: Vec<Option<String>> = captured(&pre).into_iter().map(|(_, t)| t).collect();
    assert_eq!(
        texts,
        [
            None,
            Some("before\n".to_owned()),
            Some("to move\n".to_owned()),
            None,
            Some("to delete\n".to_owned()),
            None
        ]
    );
    assert_eq!(pre["files"][0]["hash"], Value::Null);
    assert_eq!(pre["files"][1]["hash"], sha("before\n"));
    assert_eq!(pre["phase"], "pre");
    assert_eq!(pre["source"], "codex");

    // The patch lands, then PostToolUse captures the same paths again.
    fs::write(work.join("src/new.txt"), "hello\n").unwrap();
    fs::write(work.join("src/upd.txt"), "after\n").unwrap();
    fs::remove_file(work.join("src/old.txt")).unwrap();
    fs::write(work.join("src/moved.txt"), "moved\n").unwrap();
    fs::remove_file(work.join("src/gone.txt")).unwrap();
    fs::write(&outside, "abs\n").unwrap();
    let mut post_payload = codex_payload("PostToolUse", &work, &patch);
    post_payload["tool_response"] = json!("Success");
    let post = run(&root, "codex", "post", &post_payload, &work);
    let texts: Vec<Option<String>> = captured(&post).into_iter().map(|(_, t)| t).collect();
    assert_eq!(
        texts,
        [
            Some("hello\n".to_owned()),
            Some("after\n".to_owned()),
            None,
            Some("moved\n".to_owned()),
            None,
            Some("abs\n".to_owned())
        ]
    );
    assert_eq!(
        post["files"][2]["hash"],
        Value::Null,
        "a deleted file is missing"
    );
    // The patch text stays in the payload of the spool file.
    assert_eq!(post["payload"]["tool_input"]["command"], patch);
}

#[test]
fn a_patch_captures_at_most_fifty_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut patch = String::from("*** Begin Patch\n");
    for n in 0..60 {
        patch.push_str(&format!("*** Add File: f{n:02}.txt\n+x\n"));
    }
    patch.push_str("*** End Patch\n");
    let doc = run(
        &dir.path().join("r"),
        "codex",
        "post",
        &codex_payload("PostToolUse", dir.path(), &patch),
        dir.path(),
    );
    let files = captured(&doc);
    assert_eq!(files.len(), 50);
    assert!(files[0].0.ends_with("f00.txt") && files[49].0.ends_with("f49.txt"));
}

#[test]
fn other_codex_tools_hooks_and_lines_of_a_patch_capture_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("r");
    fs::write(dir.path().join("x.txt"), "x").unwrap();
    let bash = json!({"session_id":"s","hook_event_name":"PostToolUse","cwd":dir.path(),
        "tool_name":"Bash","tool_input":{"command":"*** Add File: x.txt"}});
    assert!(captured(&run(&root, "codex", "post", &bash, dir.path())).is_empty());
    let stop = json!({"session_id":"s","hook_event_name":"Stop","cwd":dir.path()});
    assert!(captured(&run(&root, "codex", "post", &stop, dir.path())).is_empty());
    // A line inside the text of a patch that only looks like a header is not at a line start.
    let patch =
        "*** Begin Patch\n*** Update File: a.txt\n@@\n+  *** Add File: x.txt\n*** End Patch\n";
    let doc = run(
        &root,
        "codex",
        "post",
        &codex_payload("PostToolUse", dir.path(), patch),
        dir.path(),
    );
    assert_eq!(captured(&doc).len(), 1);
    // A patch of another source is not read.
    let claude = run(
        &root,
        "claude-code",
        "post",
        &codex_payload("PostToolUse", dir.path(), patch),
        dir.path(),
    );
    assert!(captured(&claude).is_empty());
    // No patch text, no files.
    let none = json!({"session_id":"s","hook_event_name":"PreToolUse","cwd":dir.path(),
        "tool_name":"apply_patch","tool_input":{}});
    assert!(captured(&run(&root, "codex", "pre", &none, dir.path())).is_empty());
}

#[test]
fn cursor_captures_the_file_of_pre_tool_use_and_after_file_edit() {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("work");
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join("a.txt"), "a text\n").unwrap();
    fs::write(work.join("b.txt"), "b text\n").unwrap();
    fs::write(work.join("c.txt"), "c text\n").unwrap();
    let root = dir.path().join("root");
    let pre = |tool: &str, input: Value| {
        let payload = json!({"conversation_id":"c","hook_event_name":"preToolUse","cwd":work,
            "cursor_version":"2","tool_name":tool,"tool_input":input});
        captured(&run(&root, "cursor", "pre", &payload, &work))
    };
    let name = |files: Vec<(String, Option<String>)>| -> Vec<(String, Option<String>)> {
        files
            .into_iter()
            .map(|(p, t)| {
                (
                    Path::new(&p)
                        .file_name()
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .to_owned(),
                    t,
                )
            })
            .collect()
    };
    let one = |n: &str, t: &str| vec![(n.to_owned(), Some(t.to_owned()))];
    assert_eq!(
        name(pre("Write", json!({"file_path": work.join("a.txt")}))),
        one("a.txt", "a text\n")
    );
    // `path` and `target_file` name files too, and a relative one belongs to the working folder.
    assert_eq!(
        name(pre("Edit", json!({"path": "b.txt"}))),
        one("b.txt", "b text\n")
    );
    assert_eq!(
        name(pre(
            "StrReplace",
            json!({"target_file": work.join("c.txt")})
        )),
        one("c.txt", "c text\n")
    );
    // `file_path` wins over the others. A file that does not exist yet is captured as missing.
    assert_eq!(
        name(pre(
            "Write",
            json!({"file_path": work.join("new.txt"), "path": "a.txt"})
        )),
        vec![("new.txt".to_owned(), None)]
    );
    // Tools that read, run or have no file capture nothing.
    assert!(pre("Read", json!({"file_path": work.join("a.txt")})).is_empty());
    assert!(pre("Shell", json!({"command": "ls"})).is_empty());
    assert!(pre("Write", json!({})).is_empty());

    let after = json!({"conversation_id":"c","hook_event_name":"afterFileEdit","cwd":work,
        "cursor_version":"2","file_path":work.join("b.txt"),
        "edits":[{"old_string":"b","new_string":"B"}]});
    let doc = run(&root, "cursor", "post", &after, &work);
    assert_eq!(name(captured(&doc)), one("b.txt", "b text\n"));
    assert!(
        doc["payload"].get("edits").is_none(),
        "the file carries the edit"
    );
    // postToolUse of an edit tool and the other hooks capture nothing.
    for hook in ["postToolUse", "beforeSubmitPrompt", "stop", "sessionStart"] {
        let payload = json!({"conversation_id":"c","hook_event_name":hook,"cwd":work,
            "tool_name":"Write","tool_input":{"file_path": work.join("a.txt")},"file_path": work.join("a.txt")});
        assert!(
            captured(&run(&root, "cursor", "post", &payload, &work)).is_empty(),
            "{hook}"
        );
    }
}

#[test]
fn cursor_without_a_cwd_uses_the_first_workspace_root_and_trims_edit_strings() {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("work");
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join("a.txt"), "text\n").unwrap();
    let elsewhere = dir.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    let payload = json!({"conversation_id":"c","hook_event_name":"preToolUse","cursor_version":"2",
        "workspace_roots":["relative/ignored", work, elsewhere],
        "tool_name":"StrReplace",
        "tool_input":{"file_path":"a.txt","old_string":"text","new_string":"TEXT"}});
    let doc = run(
        &dir.path().join("root"),
        "cursor",
        "pre",
        &payload,
        &elsewhere,
    );
    assert_eq!(doc["cwd"], work.to_str().unwrap());
    assert_eq!(captured(&doc)[0].1.as_deref(), Some("text\n"));
    assert_eq!(doc["payload"]["tool_input"], json!({"file_path":"a.txt"}));
    // A payload with a `cwd` keeps it; Write's text is dropped under both names.
    for key in ["content", "contents"] {
        let write = json!({"conversation_id":"c","hook_event_name":"preToolUse","cwd":elsewhere,
            "workspace_roots":[work],"tool_name":"Write",
            "tool_input":{"file_path":"w.txt", key:"big text"}});
        let doc = run(&dir.path().join("root"), "cursor", "pre", &write, &work);
        assert_eq!(doc["cwd"], elsewhere.to_str().unwrap());
        assert_eq!(
            doc["payload"]["tool_input"],
            json!({"file_path":"w.txt"}),
            "{key}"
        );
    }
}

/// Cursor runs the Claude Code hooks of `.claude/settings.local.json` too (section 4.2): the
/// payload is Cursor's, so its files and its folder are found as for Cursor's own hooks.
#[test]
fn a_cursor_payload_through_the_claude_code_hooks_is_captured_as_cursors() {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("work");
    let elsewhere = dir.path().join("elsewhere");
    fs::create_dir_all(&work).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    fs::write(work.join("a.txt"), "a text\n").unwrap();
    let root = dir.path().join("root");
    let payload = |hook: &str, tool: &str, input: Value| {
        json!({"conversation_id":"c","session_id":"c","hook_event_name":hook,"cwd":"",
            "cursor_version":"2","workspace_roots":[work],"tool_name":tool,"tool_input":input})
    };
    let text = Some("a text\n".to_owned());
    for (phase, hook) in [
        ("pre", "preToolUse"),
        ("post", "postToolUse"),
        ("pre", "PreToolUse"),
        ("post", "PostToolUse"),
    ] {
        // Every edit tool of Cursor, by each of the names its input has for a file.
        for (tool, input) in [
            (
                "Write",
                json!({"file_path": work.join("a.txt"), "content": "x"}),
            ),
            (
                "StrReplace",
                json!({"path": "a.txt", "old_string": "a", "new_string": "b"}),
            ),
            ("Delete", json!({"target_file": "a.txt"})),
        ] {
            let doc = run(
                &root,
                "claude-code",
                phase,
                &payload(hook, tool, input),
                &elsewhere,
            );
            assert_eq!(doc["cwd"], work.to_str().unwrap(), "{hook} {tool}");
            let files = captured(&doc);
            assert_eq!(files.len(), 1, "{hook} {tool}");
            assert_eq!(files[0].1, text, "{hook} {tool}");
        }
        for (tool, input) in [
            ("Read", json!({"file_path": work.join("a.txt")})),
            ("Shell", json!({"command": "ls", "cwd": ""})),
        ] {
            let doc = run(
                &root,
                "claude-code",
                phase,
                &payload(hook, tool, input),
                &elsewhere,
            );
            assert_eq!(doc["cwd"], work.to_str().unwrap());
            assert!(captured(&doc).is_empty(), "{hook} {tool}");
        }
    }
    // Cursor's own `postToolUse` still captures nothing: `afterFileEdit` has the file there.
    let own = payload(
        "postToolUse",
        "Write",
        json!({"file_path": work.join("a.txt")}),
    );
    assert!(captured(&run(&root, "cursor", "post", &own, &elsewhere)).is_empty());

    // The same fields without `cursor_version` are Claude Code's: its folder is the one the hook
    // ran in, `workspace_roots` means nothing, and only its own event names capture.
    for (hook, count) in [("PreToolUse", 1), ("PostToolUse", 1), ("preToolUse", 0)] {
        let mut plain = payload(hook, "Write", json!({"file_path": work.join("a.txt")}));
        plain.as_object_mut().unwrap().remove("cursor_version");
        let doc = run(&root, "claude-code", "pre", &plain, &elsewhere);
        assert_eq!(doc["cwd"], elsewhere.to_str().unwrap(), "{hook}");
        assert_eq!(captured(&doc).len(), count, "{hook}");
    }
}
