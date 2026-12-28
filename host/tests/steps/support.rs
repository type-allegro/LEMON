//! A real git repository in a temporary folder, an in-memory journal and builders for the hook
//! payloads of Claude Code. Every builder runs `steps::catch_up` after it, which is what
//! `Journal::transact` does once the journal calls it.
#![allow(dead_code)]
use lemonade_host::{
    journal::{Journal, JournalEvent, SpoolDoc, SpoolFile},
    session::Fact,
    steps,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;

pub const T0: i64 = 1_800_000_000_000;
pub const SESSION: &str = "sess-steps";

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

fn sha(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

pub struct Repo {
    _dir: TempDir,
    pub root: PathBuf,
    pub j: Journal,
    pub ws: String,
    clock: Cell<i64>,
}

impl Repo {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap().join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        fs::write(root.join("src/a.ts"), "export const a = 1;\n").unwrap();
        fs::write(root.join("src/b.ts"), "export const b = 1;\n").unwrap();
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial"]);
        let mut j = Journal::memory().unwrap();
        let ws = j.open_workspace(root.to_str().unwrap()).unwrap().id;
        Self {
            _dir: dir,
            root,
            j,
            ws,
            clock: Cell::new(T0),
        }
    }

    pub fn tick(&self) -> i64 {
        self.clock.set(self.clock.get() + 100);
        self.clock.get()
    }

    pub fn now(&self) -> i64 {
        self.clock.get()
    }

    /// Sets the clock: the next builder's time is `at` plus 100.
    pub fn set_clock(&self, at: i64) {
        self.clock.set(at);
    }

    fn payload(&self, name: &str, extra: Value) -> Value {
        let mut p = json!({"session_id": SESSION, "hook_event_name": name, "cwd": self.root});
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    }

    fn doc(&self, phase: &str, at: i64, payload: Value, files: Vec<SpoolFile>) -> SpoolDoc {
        SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: phase.to_owned(),
            at,
            cwd: self.root.to_string_lossy().into_owned(),
            pid: 1,
            payload,
            files,
        }
    }

    fn ingest(&mut self, doc: SpoolDoc) {
        self.j.ingest_document(&doc, None).unwrap();
        self.catch_up();
    }

    /// What `Journal::transact` does after every write.
    pub fn catch_up(&self) -> usize {
        steps::catch_up(self.j.db_for_tests()).unwrap()
    }

    /// The session begins: its `SessionStart` hook.
    pub fn start(&mut self) -> i64 {
        let at = self.tick();
        let payload = self.payload("SessionStart", json!({ "source": "startup" }));
        self.ingest(self.doc("post", at, payload, vec![]));
        at
    }

    pub fn prompt(&mut self, text: &str) -> i64 {
        let at = self.tick();
        self.prompt_at(text, at);
        at
    }

    /// A message the person sends from LEMON into the running turn (section 7.1).
    pub fn steer(&mut self, text: &str) {
        let (session, at) = (self.session(), self.tick());
        self.j
            .driven_prompt(session, text, text, "steer", at)
            .unwrap();
        self.catch_up();
    }

    /// The hook of an instruction given at `at`, whose file the host reads now.
    pub fn prompt_at(&mut self, text: &str, at: i64) {
        let payload = self.payload("UserPromptSubmit", json!({ "prompt": text }));
        self.ingest(self.doc("post", at, payload, vec![]));
    }

    pub fn stop(&mut self, message: &str) {
        let at = self.tick();
        let payload = self.payload("Stop", json!({ "last_assistant_message": message }));
        self.ingest(self.doc("post", at, payload, vec![]));
    }

    pub fn command(&mut self, command: &str, exit: i64) {
        let doc = self.command_document(command, exit);
        self.ingest(doc);
    }

    /// A command of the session whose exit code nobody told, as an agent's transcript tells it.
    pub fn untold(&mut self, command: &str) {
        let at = self.tick();
        let call = format!("untold-{at}");
        let facts = [
            Fact::Command {
                call: call.clone(),
                command: command.to_owned(),
                shell: None,
                subagent: None,
            },
            Fact::CommandEnd {
                call,
                exit: None,
                failed: false,
                output: "1 failing".to_owned(),
                duration: None,
                declined: false,
            },
        ];
        let session = self.session();
        self.j.transcript_facts(session, at, &facts).unwrap();
    }

    /// A command of the session has begun, as an agent's transcript tells it. Returns its call.
    pub fn begin(&mut self, command: &str) -> String {
        let at = self.tick();
        let call = format!("begun-{at}");
        let fact = Fact::Command {
            call: call.clone(),
            command: command.to_owned(),
            shell: None,
            subagent: None,
        };
        let session = self.session();
        self.j.transcript_facts(session, at, &[fact]).unwrap();
        call
    }

    /// The end of a command that `begin` told, with no `exit` when nobody told its exit code.
    pub fn finish(&mut self, call: &str, exit: Option<i64>) {
        let at = self.tick();
        let fact = Fact::CommandEnd {
            call: call.to_owned(),
            exit,
            failed: false,
            output: String::new(),
            duration: None,
            declined: false,
        };
        let session = self.session();
        self.j.transcript_facts(session, at, &[fact]).unwrap();
    }

    /// The session ends: its `SessionEnd` hook.
    pub fn end(&mut self) {
        let at = self.tick();
        let payload = self.payload("SessionEnd", json!({ "reason": "other" }));
        self.ingest(self.doc("post", at, payload, vec![]));
    }

    /// The spool document of a Bash call that ran `command` and exited with `exit`.
    pub fn command_document(&mut self, command: &str, exit: i64) -> SpoolDoc {
        let at = self.tick();
        let payload = self.payload(
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":command},
                   "tool_response":{"exit_code":exit,"stdout":"","stderr":""}}),
        );
        self.doc("post", at, payload, vec![])
    }

    pub fn read(&mut self, rel: &str) {
        let at = self.tick();
        let payload = self.payload(
            "PostToolUse",
            json!({"tool_name":"Read","tool_input":{"file_path": self.root.join(rel)},
                   "tool_response":{}}),
        );
        self.ingest(self.doc("post", at, payload, vec![]));
    }

    fn captured(&self, rel: &str, text: Option<&str>) -> SpoolFile {
        SpoolFile {
            path: self.root.join(rel).to_string_lossy().into_owned(),
            text: text.map(str::to_owned),
            hash: text.map(sha),
            size: text.map(|t| t.len() as u64),
        }
    }

    /// A `Write` of `rel`: the file on disk becomes `after`.
    pub fn edit(&mut self, rel: &str, after: &str) {
        let before = fs::read_to_string(self.root.join(rel)).ok();
        let input = json!({ "file_path": self.root.join(rel), "content": "dropped" });
        let at = self.tick();
        let pre = self.payload(
            "PreToolUse",
            json!({ "tool_name": "Write", "tool_input": input }),
        );
        let files = vec![self.captured(rel, before.as_deref())];
        self.ingest(self.doc("pre", at, pre, files));
        fs::write(self.root.join(rel), after).unwrap();
        let at = self.tick();
        let post = self.payload(
            "PostToolUse",
            json!({"tool_name":"Write","tool_input":input,"tool_response":{"type":"update"}}),
        );
        let files = vec![self.captured(rel, Some(after))];
        self.ingest(self.doc("post", at, post, files));
    }

    pub fn session(&self) -> i64 {
        self.j
            .db_for_tests()
            .query_row("SELECT id FROM sessions ORDER BY id LIMIT 1", [], |r| {
                r.get(0)
            })
            .unwrap()
    }

    pub fn episodes(&self) -> Vec<i64> {
        let c = self.j.db_for_tests();
        let mut stmt = c
            .prepare("SELECT id FROM episodes WHERE session=?1 ORDER BY id")
            .unwrap();
        stmt.query_map([self.session()], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    pub fn events(&self) -> Vec<JournalEvent> {
        self.j
            .since(&self.ws, 0, 1000, self.now() + 1_000_000)
            .unwrap()
            .events
    }

    /// Every step of the session, as `journal.session` returns them.
    pub fn steps(&self) -> Vec<Value> {
        steps::store::of_session(self.j.db_for_tests(), self.session()).unwrap()
    }

    pub fn plan(&self) -> Value {
        let text: String = self
            .j
            .db_for_tests()
            .query_row(
                "SELECT plan FROM sessions WHERE id=?1",
                [self.session()],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&text).unwrap()
    }

    /// What a reader of the stream found, stored for the session.
    pub fn record(&self, drafts: &[steps::Draft]) -> Vec<steps::Put> {
        let at = self.now();
        steps::record(self.j.db_for_tests(), self.session(), at, drafts).unwrap()
    }
}

/// The texts of steps.
pub fn texts(steps: &[Value]) -> Vec<String> {
    steps
        .iter()
        .map(|s| s["text"].as_str().unwrap().to_owned())
        .collect()
}

pub fn of_kind<'a>(steps: &'a [Value], kind: &str) -> Vec<&'a Value> {
    steps.iter().filter(|s| s["kind"] == kind).collect()
}
