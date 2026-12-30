//! A data folder with a store, folders that call LEMON, and what the host does with them.
use lemonade_host::{
    api::{ApiError, ApiResult},
    app::{
        self, App,
        callfile::{self, CallFile},
    },
    journal::{Shared, SpoolDoc},
    mcp::{link::Proc, process},
    transcript::now_ms,
};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
};

pub struct Rig {
    _dir: tempfile::TempDir,
    pub base: PathBuf,
    pub root: PathBuf,
    pub journal: Shared,
    pub app: App,
    pub now: Cell<i64>,
    changes: Cell<u32>,
}

pub fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

impl Rig {
    pub fn new() -> Rig {
        let dir = tempfile::Builder::new()
            .prefix("lemonade-app-")
            .tempdir()
            .unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        #[cfg(windows)]
        let base = PathBuf::from(text(&base).trim_start_matches(r"\\?\"));
        let root = base.join("root");
        fs::create_dir(&root).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let journal = Shared::open(&root);
        journal.take_called_only();
        Rig {
            _dir: dir,
            base,
            root,
            journal,
            app: App::new(true),
            now: Cell::new(now_ms()),
            changes: Cell::new(0),
        }
    }

    /// Another host on the same data folder: what the first one had in memory is gone.
    pub fn restart(&mut self) {
        self.journal = Shared::open(&self.root);
        self.journal.take_called_only();
        self.journal.open_existing();
        self.app = App::new(true);
    }

    pub fn later(&self, ms: i64) -> i64 {
        self.now.set(self.now.get() + ms);
        self.now.get()
    }

    pub fn rpc(&self, method: &str, params: Value) -> ApiResult<Value> {
        app::call_method(&self.app, &self.journal, 1, method, &params, self.now.get())
    }

    pub fn ok(&self, method: &str, params: Value) -> Value {
        self.rpc(method, params)
            .unwrap_or_else(|error| panic!("{method}: {error}"))
    }

    pub fn refused(&self, method: &str, params: Value) -> ApiError {
        self.rpc(method, params).expect_err(method)
    }

    pub fn change(&self) -> String {
        self.changes.set(self.changes.get() + 1);
        format!("change-{}", self.changes.get())
    }

    /// One look of the host, a second later.
    pub fn look(&self) {
        app::look(&self.app, &self.journal, self.later(1_000));
    }

    /// As many looks as it takes until the processes were asked.
    pub fn looks(&self) {
        for _ in 0..5 {
            self.look();
        }
    }

    pub fn folder(&self, name: &str) -> PathBuf {
        let path = self.base.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    /// A checkout on the branch `main`, as git writes it.
    pub fn repo(&self, name: &str) -> PathBuf {
        let path = self.folder(name);
        fs::create_dir_all(path.join(".git")).unwrap();
        fs::write(path.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        path
    }

    /// A linked worktree of `repo` on a branch of its own.
    pub fn worktree(&self, repo: &Path, name: &str) -> PathBuf {
        let path = self.folder(name);
        let own = repo.join(".git/worktrees").join(name);
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("HEAD"), format!("ref: refs/heads/{name}\n")).unwrap();
        fs::write(own.join("commondir"), "../..\n").unwrap();
        fs::write(
            own.join("gitdir"),
            format!("{}\n", text(&path.join(".git"))),
        )
        .unwrap();
        fs::write(path.join(".git"), format!("gitdir: {}\n", text(&own))).unwrap();
        path
    }

    pub fn file(&self, agent: &str, conversation: &str, cwd: &Path) -> CallFile {
        CallFile {
            v: callfile::VERSION,
            agent: agent.to_owned(),
            conversation: conversation.to_owned(),
            cwd: text(cwd),
            transcript: None,
            config: None,
            process: None,
            called: self.now.get(),
            times: 1,
            by: callfile::By::Hook,
            joined: None,
        }
    }

    /// The hook of a call: it writes the file, then tells the host.
    pub fn call(&self, file: &CallFile) -> Value {
        callfile::write(&self.root, file).unwrap();
        self.ok("call.open", json!({ "call": file }))
    }

    pub fn event(&self, of: &CallFile, event: &str, more: Value) -> ApiResult<Value> {
        let mut params =
            json!({ "agent": of.agent, "conversation": of.conversation, "event": event });
        for (name, value) in more.as_object().unwrap() {
            params[name] = value.clone();
        }
        self.rpc("call.event", params)
    }

    /// A document of a hook, as the engine takes it in.
    pub fn hook(&self, of: &CallFile, name: &str, more: Value) {
        let mut payload =
            json!({ "session_id": of.conversation, "hook_event_name": name, "cwd": of.cwd });
        for (name, value) in more.as_object().unwrap() {
            payload[name] = value.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: of.agent.clone(),
            phase: "post".to_owned(),
            at: self.now.get(),
            cwd: of.cwd.clone(),
            pid: 0,
            payload,
            files: Vec::new(),
        };
        self.journal
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    pub fn calls(&self) -> Vec<Value> {
        self.ok("call.list", json!({}))["calls"]
            .as_array()
            .unwrap()
            .clone()
    }

    /// The call of a conversation in the list.
    pub fn listed(&self, conversation: &str) -> Value {
        self.calls()
            .into_iter()
            .find(|call| call["conversation"] == conversation)
            .unwrap_or_else(|| panic!("{conversation} is not listed"))
    }

    pub fn projects(&self) -> Vec<Value> {
        self.ok("app.state", json!({}))["projects"]
            .as_array()
            .unwrap()
            .clone()
    }

    pub fn sql<R>(&self, body: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<R>) -> R {
        self.journal
            .with(|j| Ok(body(j.db_for_tests()).unwrap()))
            .unwrap()
    }

    pub fn number(&self, sql: &str) -> i64 {
        self.sql(|db| db.query_row(sql, [], |row| row.get(0)))
    }

    /// A permission that waits in the session of a conversation.
    pub fn approval(&self, id: &str, of: &CallFile) {
        self.sql(|db| {
            db.execute(
                "INSERT INTO approvals(id, workspace, session, tool, kind, tool_name, title, detail,
                   state, requested, seq)
                 SELECT ?1, workspace, id, actor, 'command', 'Bash',
                   '{\"text\":\"Run\",\"code\":\"approval.title.command\",\"args\":{}}', '{}',
                   'pending', ?2, seq FROM sessions WHERE agent_session=?3",
                rusqlite::params![id, self.now.get(), of.conversation],
            )
        });
    }
}

/// The process of this test, which runs.
pub fn running() -> Proc {
    let pid = process::own();
    let (_, start, _) = process::info(pid).unwrap();
    Proc {
        pid: i64::from(pid),
        start,
    }
}

/// A process that had the ID of this one an hour ago: it is gone.
pub fn gone() -> Proc {
    let own = running();
    Proc {
        start: own.start - 3_600_000,
        ..own
    }
}
