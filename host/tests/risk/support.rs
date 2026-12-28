//! A real git repository in a temporary folder, an in-memory journal and builders for the hook
//! payloads of Claude Code.
#![allow(dead_code)]
use lemonade_host::journal::{Journal, JournalEvent, SpoolDoc};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;

pub const T0: i64 = 1_800_000_000_000;
pub const SESSION: &str = "sess-risk";

pub fn git(root: &Path, args: &[&str]) {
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

pub struct Repo {
    _dir: TempDir,
    pub root: PathBuf,
    pub outside: PathBuf,
    pub j: Journal,
    pub ws: String,
}

impl Repo {
    pub fn new(files: &[(String, String)]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        let root = base.join("repo");
        let outside = base.join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        for (name, text) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial", "--allow-empty"]);
        let mut j = Journal::memory().unwrap();
        let ws = j.open_workspace(root.to_str().unwrap()).unwrap().id;
        Self {
            _dir: dir,
            root,
            outside,
            j,
            ws,
        }
    }

    pub fn doc(&self, phase: &str, at: i64, payload: Value) -> SpoolDoc {
        SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: phase.to_owned(),
            at,
            cwd: self.root.to_string_lossy().into_owned(),
            pid: 1,
            payload,
            files: vec![],
        }
    }

    fn payload(&self, name: &str, extra: Value) -> Value {
        let mut p = json!({"session_id": SESSION, "hook_event_name": name, "cwd": self.root});
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    }

    pub fn prompt(&mut self, at: i64, text: &str) {
        let payload = self.payload("UserPromptSubmit", json!({ "prompt": text }));
        let doc = self.doc("post", at, payload);
        self.j.ingest_document(&doc, None).unwrap();
    }

    /// A `Bash` command that succeeded.
    pub fn command(&mut self, at: i64, command: &str) {
        let payload = self.payload(
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":command},
                   "tool_response":{"stdout":"","stderr":"","interrupted":false}}),
        );
        let doc = self.doc("post", at, payload);
        self.j.ingest_document(&doc, None).unwrap();
    }

    /// A tool of Claude Code that left no edit or read event of its own.
    pub fn tool(&mut self, at: i64, name: &str, input: Value) {
        let payload = self.payload(
            "PostToolUse",
            json!({"tool_name": name, "tool_input": input, "tool_response": {}}),
        );
        let doc = self.doc("post", at, payload);
        self.j.ingest_document(&doc, None).unwrap();
    }

    /// A tool of Claude Code whose call failed (`PostToolUseFailure`).
    pub fn failed_tool(&mut self, at: i64, name: &str, input: Value) {
        let payload = self.payload(
            "PostToolUseFailure",
            json!({"tool_name": name, "tool_input": input, "error": "String not found"}),
        );
        let doc = self.doc("post", at, payload);
        self.j.ingest_document(&doc, None).unwrap();
    }

    pub fn events(&self) -> Vec<JournalEvent> {
        self.j
            .since(&self.ws, 0, 1000, T0 + 1_000_000)
            .unwrap()
            .events
    }

    pub fn risks(&self) -> Vec<JournalEvent> {
        self.events()
            .into_iter()
            .filter(|e| e.kind == "risk")
            .collect()
    }

    /// `kind:severity` of the signals of the risk events, in order.
    pub fn signals(&self) -> Vec<String> {
        self.risks()
            .iter()
            .map(|e| {
                format!(
                    "{}:{}",
                    e.detail["signal"]["kind"].as_str().unwrap(),
                    e.detail["signal"]["severity"].as_str().unwrap()
                )
            })
            .collect()
    }

    pub fn session_risk(&self) -> i64 {
        self.j
            .db_for_tests()
            .query_row("SELECT risk FROM sessions ORDER BY id LIMIT 1", [], |r| {
                r.get(0)
            })
            .unwrap()
    }

    pub fn session_id(&self) -> i64 {
        self.j
            .db_for_tests()
            .query_row("SELECT id FROM sessions ORDER BY id LIMIT 1", [], |r| {
                r.get(0)
            })
            .unwrap()
    }
}
