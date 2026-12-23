//! Builders shared by the code-flow tests: a synthetic workspace in a temporary folder, a file
//! journal that knows it, a `Flow` on the same host root, and journal events made the way the
//! capture makes them.
#![allow(dead_code)]
use lemon_host::{
    api::ApiResult,
    flow::{Flow, call_method, files, index::Index, store::Store},
    journal::{Shared, SpoolDoc, SpoolFile},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tempfile::TempDir;

pub const T0: i64 = 1_800_000_000_000;
pub const MIN: i64 = 60_000;

/// The native absolute path that the extension would send, without Windows' verbatim prefix.
pub fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

/// The folder of the committed fixtures.
pub fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/flow/fixtures")
}

/// A fixture's hand-written `expected.json`.
pub fn expected(name: &str) -> Value {
    let text = fs::read_to_string(fixtures().join(name).join("expected.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn copy_tree(from: &Path, to: &Path) {
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            fs::create_dir_all(&target).unwrap();
            copy_tree(&entry.path(), &target);
        } else if entry.file_name() != "expected.json" {
            fs::copy(entry.path(), &target).unwrap();
        }
    }
}

/// A workspace, its journal and its code-flow index.
pub struct Rig {
    pub dir: TempDir,
    pub root: PathBuf,
    pub state: PathBuf,
    pub journal: Shared,
    pub flow: Flow,
    pub ws: String,
}

/// The same `git ls-files` as the host's, waited for until it has answered: a test of the map says
/// nothing about how long a busy computer takes to list a folder. The host's own limit is that of
/// `Rig::as_shipped` and of the tests in `slow_git.rs`.
const UNTIL_IT_ANSWERS: Duration = Duration::MAX;

/// `index` with a list of git that is waited for.
pub fn listed(mut index: Index) -> Index {
    index.lists = files::Lists::new(Arc::new(files::git_files), UNTIL_IT_ANSWERS);
    index
}

/// A `Flow` with a list of git that is waited for.
pub fn listed_flow(state: &Path) -> Flow {
    let flow = Flow::new(state);
    flow.list_with(Arc::new(files::git_files), UNTIL_IT_ANSWERS);
    flow
}

impl Rig {
    /// An empty workspace folder; write its files before the first call.
    pub fn empty() -> Rig {
        Rig::hosted(listed_flow)
    }

    /// An empty workspace whose host lists it as the product does, with its own limit for git.
    pub fn as_shipped() -> Rig {
        Rig::hosted(Flow::new)
    }

    fn hosted(host: fn(&Path) -> Flow) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let root = base.join("ws");
        let state = base.join("state");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&state).unwrap();
        // A checkout of its own, so that the workspace is this folder and not a checkout above
        // the temporary folder.
        let status = Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["init", "-q", "-b", "main"])
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git init");
        let journal = Shared::open(&state);
        let workspace = journal
            .with(|j| j.open_workspace(root.to_str().unwrap()))
            .unwrap();
        assert_eq!(
            Path::new(&workspace.root),
            root,
            "the workspace is the rig's folder"
        );
        let ws = workspace.id;
        let flow = host(&state);
        Rig {
            dir,
            root,
            state,
            journal,
            flow,
            ws,
        }
    }

    /// A workspace with these files.
    pub fn new(files: &[(&str, &str)]) -> Rig {
        Rig::empty().with(files)
    }

    /// This workspace with these files too.
    pub fn with(self, files: &[(&str, &str)]) -> Rig {
        for (path, text) in files {
            self.put(path, text);
        }
        self
    }

    /// The workspace's folder as an index of its own, not read yet.
    pub fn index(&self) -> Index {
        listed(Index::new(&self.ws, &self.root))
    }

    /// The same, read.
    pub fn indexed(&self) -> Index {
        let mut index = self.index();
        index.refresh(&Store::none(), T0, None);
        index
    }

    /// A copy of a committed fixture, without its `expected.json`.
    pub fn fixture(name: &str) -> Rig {
        let rig = Rig::empty();
        copy_tree(&fixtures().join(name), &rig.root);
        rig
    }

    pub fn put(&self, path: &str, text: &str) {
        put_in(&self.root, path, text);
    }

    /// `git` in `dir` with no global or system configuration.
    pub fn git(&self, dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.invalid")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    /// Commits every file of the workspace.
    pub fn commit(&self, message: &str) {
        self.git(&self.root, &["add", "-A"]);
        self.git(&self.root, &["commit", "-q", "-m", message]);
    }

    /// A git worktree of the workspace's repository beside the workspace folder, on a new branch.
    pub fn worktree(&self, name: &str, branch: &str) -> PathBuf {
        let path = self.root.parent().unwrap().join(name);
        self.git(
            &self.root,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                branch,
                path.to_str().unwrap(),
            ],
        );
        canon(&path)
    }

    /// Runs a statement on the journal, for the rows of slices that are not in this one.
    pub fn sql(&self, sql: &str, params: impl rusqlite::Params) {
        self.journal
            .with(|j| Ok(j.db_for_tests().execute(sql, params).unwrap()))
            .unwrap();
    }

    /// One integer the journal answers.
    pub fn number(&self, sql: &str, params: impl rusqlite::Params) -> i64 {
        self.journal
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row(sql, params, |r| r.get(0))
                    .unwrap())
            })
            .unwrap()
    }

    pub fn remove(&self, path: &str) {
        fs::remove_file(self.root.join(path)).unwrap();
    }

    /// One `flow.*` method with the workspace filled in.
    pub fn try_call(&self, method: &str, mut params: Value, now: i64) -> ApiResult<Value> {
        params["workspace"] = json!(self.ws);
        call_method(&self.flow, &self.journal, method, &params, now)
    }

    pub fn call(&self, method: &str, params: Value, now: i64) -> Value {
        match self.try_call(method, params.clone(), now) {
            Ok(v) => v,
            Err(e) => panic!("{method} {params}: {e:?}"),
        }
    }

    /// One `flow.*` method on another folder of the workspace.
    pub fn try_call_in(
        &self,
        folder: &Path,
        method: &str,
        mut params: Value,
        now: i64,
    ) -> ApiResult<Value> {
        params["folder"] = json!(folder);
        self.try_call(method, params, now)
    }

    pub fn call_in(&self, folder: &Path, method: &str, params: Value, now: i64) -> Value {
        match self.try_call_in(folder, method, params.clone(), now) {
            Ok(v) => v,
            Err(e) => panic!("{method} {params} in {}: {e:?}", folder.display()),
        }
    }

    pub fn refresh(&self, now: i64) -> Value {
        self.call("flow.refresh", json!({}), now)
    }

    /// `flow.graph` after a refresh, so that the index is warm.
    pub fn graph(&self, params: Value, now: i64) -> Value {
        self.refresh(now);
        self.call("flow.graph", params, now)
    }

    pub fn impact(&self, params: Value, now: i64) -> Value {
        self.call("flow.impact", params, now)
    }

    /// The journal's `seq`.
    pub fn seq(&self) -> i64 {
        self.journal
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row("SELECT value FROM meta WHERE key='seq'", [], |r| {
                        r.get::<_, i64>(0)
                    })
                    .unwrap_or(0))
            })
            .unwrap()
    }

    fn ingest(&self, phase: &str, at: i64, payload: Value, files: Vec<SpoolFile>) {
        let cwd = payload["cwd"]
            .as_str()
            .map_or_else(|| self.root.to_string_lossy().into_owned(), str::to_owned);
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: phase.to_owned(),
            at,
            cwd,
            pid: 1,
            payload,
            files,
        };
        self.journal
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn hook(&self, session: &str, name: &str, extra: Value) -> Value {
        self.hook_in(&self.root, session, name, extra)
    }

    fn hook_in(&self, cwd: &Path, session: &str, name: &str, extra: Value) -> Value {
        let mut payload = json!({"session_id": session, "hook_event_name": name, "cwd": cwd});
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        payload
    }

    /// A Claude Code session starts.
    pub fn start(&self, session: &str, at: i64) {
        self.start_in(&self.root, session, at);
    }

    /// The person sends a prompt to a session: an episode starts (contract 2 section 3.1).
    pub fn prompt(&self, session: &str, at: i64, text: &str) {
        let hook = self.hook(session, "UserPromptSubmit", json!({"prompt": text}));
        self.ingest("post", at, hook, vec![]);
    }

    /// A Claude Code session starts in another folder.
    pub fn start_in(&self, cwd: &Path, session: &str, at: i64) {
        let hook = self.hook_in(cwd, session, "SessionStart", json!({"source": "startup"}));
        self.ingest("post", at, hook, vec![]);
    }

    /// A `Write` of `path` by an agent session, recorded as an `edit` event; the file on disk
    /// changes too.
    pub fn edit(&self, session: &str, at: i64, path: &str, after: &str) {
        self.edit_in(&self.root, session, at, path, after);
    }

    /// A `Write` of `path`, relative to `cwd`, by a session working in `cwd`.
    pub fn edit_in(&self, cwd: &Path, session: &str, at: i64, path: &str, after: &str) {
        let full = cwd.join(path);
        let before = fs::read_to_string(&full).ok();
        let input = json!({"file_path": full, "content": "dropped"});
        let spool = |text: Option<&str>| SpoolFile {
            path: full.to_string_lossy().into_owned(),
            text: text.map(str::to_owned),
            hash: text.map(|t| hex::encode(Sha256::digest(t.as_bytes()))),
            size: text.map(|t| t.len() as u64),
        };
        let pre = self.hook_in(
            cwd,
            session,
            "PreToolUse",
            json!({"tool_name": "Write", "tool_input": input}),
        );
        self.ingest("pre", at, pre, vec![spool(before.as_deref())]);
        put_in(cwd, path, after);
        let post = self.hook_in(
            cwd,
            session,
            "PostToolUse",
            json!({"tool_name": "Write", "tool_input": input, "tool_response": {"type": "update"}}),
        );
        self.ingest("post", at + 1, post, vec![spool(Some(after))]);
    }

    /// A `Bash` command of a Codex session whose exit code nobody told.
    pub fn untold(&self, session: &str, at: i64, command: &str, output: &str) {
        let payload = self.hook(
            session,
            "PostToolUse",
            json!({"tool_name": "Bash", "tool_input": {"command": command},
                   "tool_response": output}),
        );
        let doc = SpoolDoc {
            v: 1,
            source: "codex".to_owned(),
            phase: "post".to_owned(),
            at,
            cwd: self.root.to_string_lossy().into_owned(),
            pid: 1,
            payload,
            files: vec![],
        };
        self.journal
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    /// The agent of a session is about to run a `Bash` command, as the tool call `call`.
    pub fn before_command(&self, session: &str, at: i64, command: &str, call: &str) {
        let hook = self.hook(
            session,
            "PreToolUse",
            json!({"tool_name": "Bash", "tool_input": {"command": command}, "tool_use_id": call}),
        );
        self.ingest("pre", at, hook, vec![]);
    }

    /// A command the person typed in a terminal of `folder`, which ended at `at` with `exit`.
    pub fn typed(&self, folder: &Path, at: i64, command: &str, exit: i64) {
        self.typed_from(folder, (at - 1000, at), command, exit, "");
    }

    /// The same with the time it began and what it wrote.
    pub fn typed_from(
        &self,
        folder: &Path,
        (began, at): (i64, i64),
        command: &str,
        exit: i64,
        output: &str,
    ) {
        let payload = json!({
            "source": "terminal",
            "payload": {
                "root": folder, "cwd": folder, "command": command, "confidence": "high",
                "exitCode": exit, "startedAt": began, "endedAt": at, "output": output,
                "terminal": "bash",
            },
        });
        let stored =
            lemon_host::journal::call_method(&self.journal, "journal.record", &payload, at)
                .unwrap();
        assert_eq!(stored["stored"], 1, "{stored}");
    }

    /// A `Bash` command of an agent session; `failed` gives it exit code 1.
    pub fn command(&self, session: &str, at: i64, command: &str, failed: bool, output: &str) {
        self.command_with(session, at, command, failed, output, json!({}));
    }

    /// The same with more fields of the hook that reported its end: `duration_ms`, `tool_use_id`.
    pub fn command_with(
        &self,
        session: &str,
        at: i64,
        command: &str,
        failed: bool,
        output: &str,
        more: Value,
    ) {
        let mut hook = if failed {
            self.hook(
                session,
                "PostToolUseFailure",
                json!({"tool_name": "Bash", "tool_input": {"command": command},
                       "error": format!("Exit code 1\n{output}")}),
            )
        } else {
            self.hook(
                session,
                "PostToolUse",
                json!({"tool_name": "Bash", "tool_input": {"command": command},
                       "tool_response": {"stdout": output, "stderr": "", "interrupted": false}}),
            )
        };
        for (k, v) in more.as_object().unwrap() {
            hook[k] = v.clone();
        }
        self.ingest("post", at, hook, vec![]);
    }
}

/// Writes a file below `dir`.
pub fn put_in(dir: &Path, path: &str, text: &str) {
    let full = dir.join(path);
    fs::create_dir_all(full.parent().unwrap()).unwrap();
    fs::write(full, text).unwrap();
}

/// Writes the files of a large tree: every folder is made once, and threads share the files. To
/// make its folder again for each file, one after another, took longer than all that the tests of
/// such a tree look at.
pub fn put_all(dir: &Path, files: &[(String, String)]) {
    let folders: BTreeSet<&str> = files
        .iter()
        .filter_map(|(path, _)| Some(path.rsplit_once('/')?.0))
        .collect();
    for folder in folders {
        fs::create_dir_all(dir.join(folder)).unwrap();
    }
    std::thread::scope(|scope| {
        for part in files.chunks(files.len().div_ceil(8).max(1)) {
            scope.spawn(move || {
                for (path, text) in part {
                    fs::write(dir.join(path), text).unwrap();
                }
            });
        }
    });
}

/// The IDs of a graph's nodes, sorted.
pub fn node_ids(graph: &Value) -> Vec<String> {
    let mut out: Vec<String> = graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap().to_owned())
        .collect();
    out.sort();
    out
}

/// A graph's node by ID.
pub fn node<'a>(graph: &'a Value, id: &str) -> &'a Value {
    graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == id)
        .unwrap_or_else(|| panic!("no node {id} in {:?}", node_ids(graph)))
}

/// A graph's edges as `(from, to, kinds)`, sorted.
pub fn edges(graph: &Value) -> Vec<(String, String, Vec<String>)> {
    let mut out: Vec<(String, String, Vec<String>)> = graph["edges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            let kinds = e["kinds"]
                .as_array()
                .unwrap()
                .iter()
                .map(|k| k.as_str().unwrap().to_owned())
                .collect();
            (
                e["from"].as_str().unwrap().to_owned(),
                e["to"].as_str().unwrap().to_owned(),
                kinds,
            )
        })
        .collect();
    out.sort();
    out
}

/// The strings of a JSON array, sorted.
pub fn strings(value: &Value) -> Vec<String> {
    let mut out: Vec<String> = value
        .as_array()
        .unwrap_or_else(|| panic!("not an array: {value}"))
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    out.sort();
    out
}
