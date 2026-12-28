//! What a file was before an edit (docs/extension.md sections 4.2, 4.3 and 22.2): a version knows
//! whether there was a file at all, so that an edit that made one says so, also for an empty file.
use crate::support::*;
use lemonade_host::journal::{JournalEvent, SpoolFile};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const SESSION: &str = "sess-created";

struct One {
    rig: Rig,
    ws: String,
    path: PathBuf,
    calls: i64,
}

impl One {
    fn new(name: &str) -> One {
        let mut rig = Rig::new();
        let ws = rig.workspace().id;
        let path = rig.main.join("src").join(name);
        let main = rig.main.clone();
        let extra = json!({"prompt": "Go"});
        post(
            &mut rig.journal,
            T0,
            &main,
            SESSION,
            "UserPromptSubmit",
            extra,
        );
        One {
            rig,
            ws,
            path,
            calls: 0,
        }
    }

    fn report(&mut self, phase: &str, call: i64, at: i64, captured: SpoolFile) {
        let main = self.rig.main.clone();
        let name = if phase == "pre" {
            "PreToolUse"
        } else {
            "PostToolUse"
        };
        let extra = json!({"tool_name": "Write", "tool_use_id": format!("toolu_{call}"),
            "tool_input": {"file_path": self.path, "content": "dropped"}, "tool_response": {}});
        let payload = hook(SESSION, name, &main, extra);
        let doc = doc(phase, T0 + at, &main, payload, vec![captured]);
        self.rig.journal.ingest_document(&doc, None).unwrap();
    }

    /// A `Write` that found `before` and left `after`.
    fn write(&mut self, before: Option<&str>, after: &str) {
        self.calls += 1;
        let (call, path) = (self.calls, self.path.clone());
        self.report("pre", call, call * 100, file(&path, before));
        self.report("post", call, call * 100 + 50, file(&path, Some(after)));
    }

    fn edits(&self) -> Vec<JournalEvent> {
        let since = self.rig.journal.since(&self.ws, 0, 1000, T0 + 100_000);
        let events = since.unwrap().events;
        events.into_iter().filter(|e| e.kind == "edit").collect()
    }

    fn created(&self) -> Vec<Value> {
        let said = |e: &JournalEvent| e.detail.get("created").cloned().unwrap_or(Value::Null);
        self.edits().iter().map(said).collect()
    }
}

#[test]
fn an_edit_that_made_the_file_says_so_and_one_that_changed_it_does_not() {
    let mut one = One::new("new.js");
    one.write(None, "one\n");
    one.write(Some("one\n"), "one\ntwo\n");
    assert_eq!(one.created(), [json!(true), Value::Null]);
}

/// Git for Windows sets `core.autocrlf`: the commit has LF, the folder CR LF. The report of the edit is
/// the first LEMON hears of the file. The setting itself plays no part here, so it is the same everywhere.
#[test]
fn an_edit_in_a_checkout_with_crlf_counts_its_own_lines() {
    let mut one = One::new("lines.js");
    let main = one.rig.main.clone();
    std::fs::create_dir_all(one.path.parent().unwrap()).unwrap();
    std::fs::write(&one.path, "one\ntwo\nthree\n").unwrap();
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["config", "core.autocrlf", "false"],
        &["add", "src/lines.js"],
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-q",
            "-m",
            "lines",
        ],
    ] {
        let git = std::process::Command::new("git")
            .arg("-C")
            .arg(&main)
            .args(args)
            .status();
        assert!(git.unwrap().success(), "{args:?}");
    }
    let left = "one\r\n2\r\nthree\r\n";
    std::fs::write(&one.path, left).unwrap();
    let path = one.path.clone();
    one.report("post", 1, 100, file(&path, Some(left)));
    let edits = one.edits();
    assert_eq!(edits.len(), 1, "{edits:#?}");
    assert_eq!(
        (&edits[0].detail["added"], &edits[0].detail["removed"]),
        (&json!(1), &json!(1))
    );
}

#[test]
fn an_empty_file_that_was_made_is_an_edit() {
    let mut one = One::new("__init__.py");
    one.write(None, "");
    let edits = one.edits();
    assert_eq!(edits.len(), 1, "{edits:#?}");
    assert_eq!(edits[0].detail["created"], true);
    assert_eq!(
        (&edits[0].detail["added"], &edits[0].detail["removed"]),
        (&json!(0), &json!(0))
    );
}

#[test]
fn a_file_that_was_emptied_was_there() {
    let mut one = One::new("kept.js");
    one.write(Some("one\n"), "");
    one.write(Some(""), "two\n");
    assert_eq!(one.created(), [Value::Null, Value::Null]);
}

#[test]
fn a_file_made_again_after_it_was_gone_is_created_again() {
    let mut one = One::new("again.js");
    one.write(None, "one\n");
    one.write(None, "one\n");
    assert_eq!(one.created(), [json!(true), json!(true)]);
}

#[test]
fn a_file_that_could_not_be_read_was_there() {
    let mut one = One::new("locked.bin");
    let path = one.path.clone();
    let unread = SpoolFile {
        path: path.to_string_lossy().into_owned(),
        text: None,
        hash: None,
        size: Some(12),
    };
    one.report("pre", 1, 100, unread);
    one.report("post", 1, 150, file(&path, Some("one\n")));
    assert!(
        one.created().iter().all(|c| *c != json!(true)),
        "{:#?}",
        one.edits()
    );
}

#[test]
fn a_capture_that_comes_late_corrects_what_the_edit_says() {
    // The post hook is stored first, the pre hook of the same call after it.
    for (before, expected) in [(None, json!(true)), (Some("old\n"), Value::Null)] {
        let mut one = One::new("late.js");
        let path: &Path = &one.path.clone();
        one.report("post", 1, 150, file(path, Some("one\n")));
        one.report("pre", 1, 100, file(path, before));
        assert_eq!(one.created(), [expected], "{before:?}");
    }
}
