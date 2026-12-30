//! A host with a project and conversations that called LEMON.
use lemonade_host::{
    app::{
        callfile::{self, CallFile},
        store::put,
    },
    rpc::Host,
    runtime::{LaunchEvent, LaunchRequest, Launcher},
    transport::Service,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, Instant},
};

pub struct Rig {
    _dir: tempfile::TempDir,
    pub root: PathBuf,
    pub main: PathBuf,
    pub workspace: String,
    host: Arc<Host>,
    writes: AtomicU32,
    window: bool,
    stop: tokio::sync::watch::Sender<bool>,
    runtime: tokio::runtime::Runtime,
}

fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

/// Launches no workers: the plan needs none.
struct Never;

impl Launcher for Never {
    fn launch(&self, _: Vec<LaunchRequest>, _: tokio::sync::mpsc::UnboundedSender<LaunchEvent>) {}
}

impl Rig {
    /// A host and the Claude Code conversations `a` and `b` and the Codex conversation `x`, which
    /// called LEMON in the same project.
    pub fn new() -> Self {
        Self::with_window(false)
    }

    /// `new`, with the host of a window: agents that it starts have the tools of these conversations.
    pub fn with_window(window: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let (root, main) = (base.join("root"), base.join("main"));
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (stop, _) = tokio::sync::watch::channel(false);
        let host = {
            let _inside = runtime.enter();
            Arc::new(Host::open_for(&root, stop.clone(), Arc::new(Never), window).unwrap())
        };
        let mut rig = Self {
            _dir: dir,
            root,
            main,
            workspace: String::new(),
            host,
            writes: AtomicU32::new(0),
            window,
            stop,
            runtime,
        };
        let opened = rig.ok("journal.open", json!({ "root": rig.main }));
        rig.workspace = opened["id"].as_str().unwrap().to_owned();
        for (agent, conversation) in [("claude-code", "a"), ("claude-code", "b"), ("codex", "x")] {
            rig.called(agent, conversation);
        }
        rig
    }

    /// The host ends, `meanwhile` happens to its store, and the next one opens it.
    pub fn restart(&mut self, meanwhile: impl FnOnce(&Connection)) {
        let _ = self.stop.send(true);
        meanwhile(&self.db());
        let _inside = self.runtime.enter();
        let (stop, _) = tokio::sync::watch::channel(false);
        let next = Host::open_for(&self.root, stop.clone(), Arc::new(Never), self.window);
        self.host = Arc::new(next.unwrap());
        self.stop = stop;
    }

    /// The conversation calls LEMON.
    pub fn called(&self, agent: &str, conversation: &str) {
        let call = CallFile {
            v: callfile::VERSION,
            agent: agent.to_owned(),
            conversation: conversation.to_owned(),
            cwd: self.main.to_string_lossy().into_owned(),
            transcript: None,
            config: None,
            process: None,
            called: 1_800_000_000_000,
            times: 1,
            by: lemonade_host::app::callfile::By::Hook,
            joined: None,
        };
        callfile::write(&self.root, &call).unwrap();
        put(&self.db(), &self.workspace, &call, 1).unwrap();
    }

    pub fn db(&self) -> Connection {
        let db = Connection::open(self.root.join("journal.sqlite")).unwrap();
        db.busy_timeout(Duration::from_secs(10)).unwrap();
        db
    }

    pub fn rpc(&self, method: &str, params: Value) -> Value {
        self.timed(method, params).0
    }

    /// The answer, and how long the host took for it.
    pub fn timed(&self, method: &str, params: Value) -> (Value, Duration) {
        let frame = json!({"jsonrpc":"2.0","protocol":1,"id":"t","method":method,"params":params});
        let frame = frame.to_string();
        let started = Instant::now();
        let reply = self.host.request(frame.as_bytes(), false);
        let took = started.elapsed();
        (serde_json::from_slice(&reply).unwrap(), took)
    }

    pub fn ok(&self, method: &str, params: Value) -> Value {
        let mut reply = self.rpc(method, params);
        assert!(reply.get("error").is_none(), "{method}: {reply}");
        reply["result"].take()
    }

    /// The parameters of a write of the conversation `<agent>/<id>`, with a change ID of its own.
    pub fn write(&self, who: &str, field: &str, value: Value) -> Value {
        let (agent, conversation) = who.split_once('/').unwrap();
        let change = self.writes.fetch_add(1, Ordering::SeqCst);
        json!({"agent": agent, "conversation": conversation, field: value,
               "change": format!("change-{change}")})
    }

    pub fn set(&self, who: &str, plan: Value) -> Value {
        self.ok("plan.set", self.write(who, "plan", plan))
    }

    pub fn report(&self, who: &str, changes: Value) -> Value {
        self.ok("plan.report", self.write(who, "changes", changes))
    }

    /// The sentence and the kind of the refusal of a plan or a report.
    pub fn refused(&self, who: &str, field: &str, value: Value) -> (String, String) {
        let method = if field == "plan" {
            "plan.set"
        } else {
            "plan.report"
        };
        let reply = self.rpc(method, self.write(who, field, value));
        let error = &reply["error"];
        assert!(error.is_object(), "{method} was not refused: {reply}");
        (
            error["message"].as_str().unwrap().to_owned(),
            error["data"]["kind"].as_str().unwrap().to_owned(),
        )
    }

    pub fn show(&self) -> Value {
        self.ok("plan.show", json!({ "workspace": self.workspace }))
    }

    pub fn changes(&self, plan: &Value) -> Vec<Value> {
        let answer = self.ok("plan.changes", json!({ "plan": plan["id"] }));
        answer["changes"].as_array().unwrap().clone()
    }

    /// Every row of the plans, to see that nothing was stored.
    pub fn rows(&self) -> String {
        let db = self.db();
        let mut all = String::new();
        for table in [
            "plans",
            "plan_features",
            "plan_steps",
            "plan_tasks",
            "plan_changes",
        ] {
            let mut stmt = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
            let columns = stmt.column_count();
            let mut rows = stmt.query([]).unwrap();
            while let Some(row) = rows.next().unwrap() {
                for i in 0..columns {
                    all += &format!("{:?}|", row.get_ref(i).unwrap());
                }
                all += "\n";
            }
        }
        all
    }
}

/// The step `id` of a plan.
pub fn step<'a>(plan: &'a Value, id: &str) -> &'a Value {
    let steps = plan["steps"].as_array().unwrap();
    let found = steps.iter().find(|step| step["id"] == id);
    found.unwrap_or_else(|| panic!("no step {id} in {plan}"))
}

pub fn ids(plan: &Value) -> Vec<&str> {
    let steps = plan["steps"].as_array().unwrap();
    steps.iter().map(|s| s["id"].as_str().unwrap()).collect()
}

/// A plan of one feature with these steps: ID and size, each after the one before.
pub fn row(steps: &[(&str, u32)]) -> Value {
    let list: Vec<Value> = steps
        .iter()
        .enumerate()
        .map(|(i, (id, size))| {
            let after: Vec<&str> = steps[..i].last().map(|(id, _)| *id).into_iter().collect();
            json!({"id": id, "name": format!("Step {id}"), "size": size, "after": after})
        })
        .collect();
    json!({"title": "Export dates", "features": [{"name": "Dates", "steps": list}]})
}
