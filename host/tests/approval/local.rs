//! The approval module in this process: a host root and a git folder in a temporary directory,
//! the journal, `Approvals`, and a `Driven` that records what the module asks of the sessions.
#![allow(dead_code)]

use lemonade_host::{
    approval::{self, Approvals, Bridge, Driven},
    journal::Shared,
    session::PendingRequest,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// What the module asked of the driven sessions.
#[derive(Default)]
pub struct Recorded {
    pub answers: Mutex<Vec<(i64, Value, Value)>>,
    pub interrupts: Mutex<Vec<i64>>,
    pub steers: Mutex<Vec<(i64, String)>>,
    /// Whether a turn runs (a steer is delivered only then).
    pub turn: AtomicBool,
    /// Whether Codex dropped its requests: an answer reaches nobody.
    pub gone: AtomicBool,
}

impl Driven for Recorded {
    fn answer(&self, session: i64, id: &Value, result: &str) -> bool {
        if self.gone.load(Ordering::SeqCst) {
            return false;
        }
        let result = serde_json::from_str(result).unwrap_or(Value::Null);
        self.answers
            .lock()
            .unwrap()
            .push((session, id.clone(), result));
        true
    }

    fn interrupt(&self, session: i64) -> Result<(), String> {
        self.interrupts.lock().unwrap().push(session);
        Ok(())
    }

    fn steer(&self, session: i64, text: &str) -> Result<bool, String> {
        if !self.turn.load(Ordering::SeqCst) {
            return Ok(false);
        }
        self.steers.lock().unwrap().push((session, text.to_owned()));
        Ok(true)
    }
}

impl Recorded {
    pub fn answers(&self) -> Vec<(i64, Value, Value)> {
        self.answers.lock().unwrap().clone()
    }

    pub fn interrupts(&self) -> Vec<i64> {
        self.interrupts.lock().unwrap().clone()
    }

    pub fn steers(&self) -> Vec<(i64, String)> {
        self.steers.lock().unwrap().clone()
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// A path without Windows' verbatim prefix, as the host stores it.
pub fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

pub struct Local {
    pub dir: tempfile::TempDir,
    pub root: PathBuf,
    pub repo: PathBuf,
    pub journal: Arc<Shared>,
    pub approvals: Approvals,
    pub driven: Arc<Recorded>,
    pub bridge: Bridge,
    pub workspace: String,
}

/// The `process` of a driven session (section 7.4).
pub fn process(repo: &Path, tools: Value) -> Value {
    json!({"mode": "direct", "cwd": repo, "state": "running", "turn": "turn-1", "pid": null,
           "paused": false, "tools": tools, "model": null, "started": 0, "ended": null,
           "exit": null, "error": null})
}

impl Local {
    pub fn new() -> Local {
        let dir = tempfile::Builder::new()
            .prefix("lemon-approval-")
            .tempdir()
            .unwrap();
        let base = canon(dir.path());
        let root = base.join("root");
        let repo = base.join("repo");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(repo.join("src")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(repo.join("README.md"), "synthetic\n").unwrap();
        let journal = Arc::new(Shared::open(&root));
        let approvals = Approvals::new(&root);
        let driven = Arc::new(Recorded::default());
        let bridge = approvals.connect(Arc::clone(&journal), driven.clone());
        let workspace = journal
            .with(|j| j.open_workspace(&repo.to_string_lossy()))
            .unwrap()
            .id;
        Local {
            dir,
            root,
            repo,
            journal,
            approvals,
            driven,
            bridge,
            workspace,
        }
    }

    /// One method: the result, or the error kind and message.
    pub fn call(&self, method: &str, params: Value) -> Result<Value, (String, String)> {
        self.tried(method, params)
            .map_err(|e| (e.kind.as_str().to_owned(), e.message))
    }

    pub fn tried(&self, method: &str, params: Value) -> lemonade_host::api::ApiResult<Value> {
        approval::call_method(&self.approvals, &self.journal, method, &params, now())
    }

    pub fn ok(&self, method: &str, params: Value) -> Value {
        match self.call(method, params.clone()) {
            Ok(result) => result,
            Err(error) => panic!("{method} {params} failed: {error:?}"),
        }
    }

    pub fn refused(&self, method: &str, params: Value) -> (String, String) {
        match self.call(method, params) {
            Ok(result) => panic!("{method} succeeded: {result}"),
            Err(error) => error,
        }
    }

    /// Plants a session row of `actor`; a driven one has `process`.
    pub fn session(&self, actor: &str, process: Option<Value>) -> i64 {
        let at = now();
        let tree = self.repo.to_string_lossy().into_owned();
        let workspace = self.workspace.clone();
        self.journal
            .with(|j| {
                let c = j.db_for_tests();
                let seq: i64 = c
                    .query_row(
                        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                let (origin, control) = if process.is_some() {
                    ("driven", Some("driven"))
                } else {
                    ("ingest", None)
                };
                c.execute(
                    "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title,
                       title_set, model, tree, branch, state, started, updated, ended, prompts,
                       edits, commands, failures, checks, last_edit, origin, control, process,
                       day, seq)
                     VALUES (?1, ?2, ?2, NULL, 1, 'Synthetic', 1, NULL, ?3, NULL, 'running', ?4,
                       ?4, NULL, 0, 0, 0, 0, '[]', 0, ?5, ?6, ?7, ?8, ?9)",
                    rusqlite::params![
                        workspace,
                        actor,
                        tree,
                        at,
                        origin,
                        control,
                        process.as_ref().map(Value::to_string),
                        at / 86_400_000,
                        seq
                    ],
                )
                .unwrap();
                Ok(c.last_insert_rowid())
            })
            .unwrap()
    }

    /// Sets a session's state (`paused`, `ended`, …), and `process.paused` for `paused`.
    pub fn set_state(&self, session: i64, state: &str) {
        self.journal
            .with(|j| {
                j.db_for_tests()
                    .execute(
                        "UPDATE sessions SET state=?2,
                           process=CASE WHEN process IS NULL THEN NULL
                             ELSE json_set(process, '$.paused', json(?3)) END
                         WHERE id=?1",
                        rusqlite::params![
                            session,
                            state,
                            if state == "paused" { "true" } else { "false" }
                        ],
                    )
                    .unwrap();
                Ok(())
            })
            .unwrap();
    }

    /// A Claude Code permission check through `approval.request` (section 8.2).
    pub fn ask_claude(&self, session: i64, tool_name: &str, input: Value, call: &str) -> Value {
        self.ok(
            "approval.request",
            json!({
                "link": {"session": session, "toolUseId": call, "ancestry": [],
                         "cwd": self.repo, "client": {"name": "claude-code", "version": "2.1"}},
                "tool": "claude-code",
                "request": {"toolName": tool_name, "input": input, "toolUseId": call},
            }),
        )
    }

    /// A Codex server request through the bridge; returns the approval once it is stored, and,
    /// when a rule decided it, once the agent has its answer too. The bridge stores the decision
    /// before it answers the agent (an answer the journal does not hold would be an allow without
    /// a record, section 8.3), so the stored approval alone does not say the answer was sent.
    pub fn ask_codex(&self, session: i64, id: i64, method: &str, params: Value) -> Value {
        let before: Vec<String> = self.approval_ids();
        self.bridge.request(
            session,
            &PendingRequest {
                id: json!(id),
                method: method.to_owned(),
                params,
            },
        );
        let stored = wait_for(
            Duration::from_secs(10),
            "the Codex request to be stored",
            || {
                self.list(json!({}))
                    .into_iter()
                    .find(|a| !before.contains(&a["id"].as_str().unwrap_or("").to_owned()))
            },
        );
        if stored["state"] != "pending" {
            wait_for(
                Duration::from_secs(10),
                "the answer of the rule's decision",
                || {
                    self.driven
                        .answers()
                        .iter()
                        .any(|(s, answered, _)| *s == session && *answered == json!(id))
                        .then_some(())
                },
            );
        }
        stored
    }

    pub fn list(&self, params: Value) -> Vec<Value> {
        self.ok("approval.list", params)["approvals"]
            .as_array()
            .cloned()
            .unwrap()
    }

    pub fn approval_ids(&self) -> Vec<String> {
        self.list(json!({}))
            .iter()
            .filter_map(|a| a["id"].as_str().map(str::to_owned))
            .collect()
    }

    pub fn get(&self, id: &str) -> Value {
        self.list(json!({}))
            .into_iter()
            .find(|a| a["id"] == id)
            .unwrap_or_else(|| panic!("no approval {id}"))
    }

    pub fn decide(&self, id: &str, decision: &str, reason: Option<&str>, change: &str) -> Value {
        let mut params = json!({"approval": id, "decision": decision, "change": change});
        if let Some(reason) = reason {
            params["reason"] = json!(reason);
        }
        self.ok("approval.decide", params)
    }

    /// `approval.wait` for one approval.
    pub fn wait(&self, id: &str, timeout_ms: u64) -> Vec<Value> {
        self.ok(
            "approval.wait",
            json!({"ids": [id], "timeoutMs": timeout_ms}),
        )["decided"]
            .as_array()
            .cloned()
            .unwrap()
    }

    /// The events of the workspace (`journal.since`).
    pub fn events(&self) -> Vec<Value> {
        let workspace = self.workspace.clone();
        let since = self
            .journal
            .with(|j| j.since(&workspace, 0, 1000, now()))
            .unwrap();
        serde_json::to_value(since).unwrap()["events"]
            .as_array()
            .cloned()
            .unwrap()
    }

    pub fn rules(&self) -> Vec<Value> {
        self.ok("approval.rules", json!({"workspace": self.workspace}))["rules"]
            .as_array()
            .cloned()
            .unwrap()
    }

    pub fn save_rule(&self, rule: Value, change: &str) -> Value {
        let mut rule = rule;
        rule["workspace"] = json!(self.workspace);
        self.ok("approval.saveRule", json!({"rule": rule, "change": change}))
    }
}

/// Calls `f` until it returns `Some`, or panics after `limit`.
pub fn wait_for<T>(limit: Duration, what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let started = Instant::now();
    loop {
        if let Some(value) = f() {
            return value;
        }
        assert!(started.elapsed() < limit, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(20));
    }
}

/// The params of a Codex command request as codex-cli 0.177.4 sent them (recorded fixture shape).
pub fn command_request(
    cwd: &Path,
    item: &str,
    script: &str,
    action: &str,
    reason: Option<&str>,
) -> Value {
    json!({
        "kind": "command", "threadId": "thread-1", "turnId": "turn-1", "itemId": item,
        "startedAtMs": 1, "environmentId": "local",
        "command": format!("/usr/bin/zsh -lc '{script}'"), "cwd": cwd,
        "commandActions": [{"type": action, "command": script}],
        "proposedExecpolicyAmendment": ["/usr/bin/zsh", "-lc", script],
        "availableDecisions": ["accept", "cancel"],
        "reason": reason,
    })
}
