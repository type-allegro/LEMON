//! The JSON envelope of protocol 1: parse the frame, route the method and map
//! failures to an error kind. All project logic is in `api.rs`.
use crate::{
    api::{Api, ApiError, ApiResult, ErrorKind, NoParams, fail},
    app, approval, changes, coded, coderun,
    domain::{MAX_FRAME, PROTOCOL, valid_id},
    flow,
    journal::{self, Shared},
    mcp, plan, question, revert,
    runtime::{
        Failure, FailureKind, LaunchEvent, LaunchRequest, Launcher, Refusal, RefusalKind, Runtime,
        WorkerExit,
    },
    session, transcript,
    transport::{Links, Peer, Service},
    usage,
    why::Said,
    wire::{Identity, Role, ref_of},
};
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, Mutex, PoisonError},
};
use tokio::sync::{mpsc, watch};

/// The project API and the run ledger. They share one `Store`, and the host
/// takes one lock around both (docs/runtime.md, section 13, decision 5).
struct Core {
    api: Api,
    runtime: Runtime,
}

pub struct Host {
    pub(crate) identity: String,
    pub(crate) stop: watch::Sender<bool>,
    /// Unix milliseconds when this process opened the host. A new value means a restart.
    started: u64,
    /// Which build this is (docs/desktop.md section 3.3). `None` when the host cannot read its file.
    build: Option<String>,
    core: Arc<Mutex<Core>>,
    /// Launchers are called inside this runtime, whichever thread serves the request.
    handle: tokio::runtime::Handle,
    /// What the link layer knows about each paired client. `host.status` reads it.
    links: Links,
    /// The journal of docs/extension.md: its own database, its own lock.
    journal: Arc<Shared>,
    /// The modules of docs/extension.md contract 2, each with its own state.
    sessions: session::Sessions,
    approvals: approval::Approvals,
    questions: question::Questions,
    mcp: mcp::Mcp,
    transcripts: transcript::Transcripts,
    flow: flow::Flow,
    reverts: Arc<revert::Reverts>,
    coderuns: coderun::CodeRuns,
    /// The window and the conversations that called LEMON (docs/desktop.md).
    app: Arc<app::App>,
}

/// The launcher of `Host::open`: it ends every attempt at once, as a spawn
/// failure. The host binary passes a process launcher to `Host::open_with`.
struct Refusing;

impl Launcher for Refusing {
    fn launch(&self, batch: Vec<LaunchRequest>, events: mpsc::UnboundedSender<LaunchEvent>) {
        for request in batch {
            let _ = events.send(LaunchEvent::Ended {
                attempt: request.attempt,
                ended_at: now(),
                exit_code: None,
                exit: WorkerExit::Failed(Failure {
                    kind: FailureKind::SpawnFailed,
                    message: "This host has no worker launcher.".to_owned(),
                }),
            });
        }
    }
}

impl From<Refusal> for ApiError {
    fn from(refusal: Refusal) -> Self {
        let kind = match refusal.kind {
            RefusalKind::Invalid => ErrorKind::Invalid,
            RefusalKind::NotFound => ErrorKind::NotFound,
            RefusalKind::Stale => ErrorKind::Stale,
            RefusalKind::Conflict => ErrorKind::Conflict,
            RefusalKind::Unsupported => ErrorKind::Unsupported,
            RefusalKind::Damaged => ErrorKind::Damaged,
            RefusalKind::Internal => ErrorKind::Internal,
        };
        Self {
            kind,
            message: refusal.message,
            coded: None,
            approval: None,
        }
    }
}

/// The methods of protocol 1 (`docs/protocol.md` and `docs/runtime.md`), sorted. A remote
/// connection gets all of them except `shutdown`.
pub const PROTOCOL1_METHODS: &[&str] = &[
    "context.preview",
    "hello",
    "host.status",
    "project.change",
    "project.confirm",
    "project.create",
    "project.edit",
    "project.export",
    "project.history",
    "project.impact",
    "project.list",
    "project.open",
    "project.propose",
    "project.revert",
    "run.approve",
    "run.artifact",
    "run.assign",
    "run.cancel",
    "run.events",
    "run.list",
    "run.packet",
    "run.pause",
    "run.recheck",
    "run.reject",
    "run.resume",
    "run.retry",
    "run.show",
    "run.start",
    "shutdown",
];

/// Who may call a method of docs/extension.md section 22.1 (section 15.3) or of docs/desktop.md
/// chapter 9.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// Local and remote connections (R).
    Remote,
    /// Local connections only.
    Local,
    /// Local only, used by `lemonade-host mcp` and `lemonade-host hook` (I).
    Internal,
}

/// Every method of section 22.1 and of docs/desktop.md chapter 9, sorted, with who may call it.
pub const EXTENSION_METHODS: &[(&str, Reach)] = &[
    ("app.attach", Reach::Remote),
    ("app.beat", Reach::Remote),
    ("app.changes", Reach::Remote),
    ("app.checks", Reach::Remote),
    ("app.compare", Reach::Remote),
    ("app.empty", Reach::Local),
    ("app.events", Reach::Remote),
    ("app.joins", Reach::Local),
    ("app.open", Reach::Local),
    ("app.output", Reach::Remote),
    ("app.settings", Reach::Local),
    ("app.state", Reach::Remote),
    ("app.stop", Reach::Local),
    ("app.storage", Reach::Local),
    ("app.words", Reach::Remote),
    ("approval.configure", Reach::Local),
    ("approval.decide", Reach::Remote),
    ("approval.list", Reach::Remote),
    ("approval.removeRule", Reach::Remote),
    ("approval.request", Reach::Internal),
    ("approval.rules", Reach::Remote),
    ("approval.saveRule", Reach::Remote),
    ("approval.wait", Reach::Internal),
    ("branch.apply", Reach::Remote),
    ("branch.at", Reach::Remote),
    ("branch.preview", Reach::Remote),
    ("call.event", Reach::Internal),
    ("call.forget", Reach::Local),
    ("call.list", Reach::Local),
    ("call.open", Reach::Internal),
    ("changes.file", Reach::Remote),
    ("changes.list", Reach::Remote),
    ("check.command", Reach::Remote),
    ("check.failed", Reach::Remote),
    ("check.run", Reach::Remote),
    ("check.stop", Reach::Remote),
    ("coderun.approve", Reach::Remote),
    ("coderun.assign", Reach::Remote),
    ("coderun.cancel", Reach::Remote),
    ("coderun.events", Reach::Remote),
    ("coderun.list", Reach::Remote),
    ("coderun.markDone", Reach::Remote),
    ("coderun.pause", Reach::Remote),
    ("coderun.preview", Reach::Remote),
    ("coderun.ready", Reach::Remote),
    ("coderun.recheck", Reach::Remote),
    ("coderun.reject", Reach::Remote),
    ("coderun.resolve", Reach::Remote),
    ("coderun.resume", Reach::Remote),
    ("coderun.retry", Reach::Remote),
    ("coderun.setVerify", Reach::Remote),
    ("coderun.show", Reach::Remote),
    ("coderun.start", Reach::Remote),
    ("file.write", Reach::Remote),
    ("flow.find", Reach::Remote),
    ("flow.graph", Reach::Remote),
    ("flow.impact", Reach::Remote),
    ("flow.node", Reach::Remote),
    ("flow.refresh", Reach::Remote),
    ("flow.status", Reach::Remote),
    ("flow.uses", Reach::Remote),
    ("git.branches", Reach::Remote),
    ("git.commit", Reach::Remote),
    ("git.fetch", Reach::Remote),
    ("git.init", Reach::Local),
    ("git.look", Reach::Local),
    ("git.pull", Reach::Remote),
    ("git.push", Reach::Remote),
    ("git.status", Reach::Remote),
    ("journal.blame", Reach::Remote),
    ("journal.decide", Reach::Remote),
    ("journal.decisions", Reach::Remote),
    ("journal.episode", Reach::Remote),
    ("journal.episodes", Reach::Remote),
    ("journal.file", Reach::Remote),
    ("journal.ingest", Reach::Local),
    ("journal.map", Reach::Local),
    ("journal.open", Reach::Local),
    ("journal.record", Reach::Local),
    ("journal.session", Reach::Remote),
    ("journal.sessions", Reach::Remote),
    ("journal.since", Reach::Remote),
    ("journal.status", Reach::Remote),
    ("journal.version", Reach::Remote),
    ("journal.wait", Reach::Remote),
    ("journal.workspaces", Reach::Remote),
    ("mcp.call", Reach::Internal),
    ("pair.cancel", Reach::Local),
    ("pair.join", Reach::Local),
    ("pair.list", Reach::Local),
    ("pair.offer", Reach::Local),
    ("pair.reachable", Reach::Local),
    ("pair.remove", Reach::Local),
    ("plan.carried", Reach::Remote),
    ("plan.carry", Reach::Remote),
    ("plan.changes", Reach::Remote),
    ("plan.far", Reach::Remote),
    ("plan.list", Reach::Remote),
    ("plan.report", Reach::Internal),
    ("plan.set", Reach::Internal),
    ("plan.show", Reach::Remote),
    ("plan.yield", Reach::Remote),
    ("question.answer", Reach::Remote),
    ("question.list", Reach::Remote),
    ("question.wait", Reach::Internal),
    ("revert.apply", Reach::Remote),
    ("revert.preview", Reach::Remote),
    ("rule.add", Reach::Local),
    ("session.continue", Reach::Remote),
    ("session.interrupt", Reach::Remote),
    ("session.list", Reach::Remote),
    ("session.pause", Reach::Remote),
    ("session.resume", Reach::Remote),
    ("session.send", Reach::Remote),
    ("session.show", Reach::Remote),
    ("session.start", Reach::Remote),
    ("session.stop", Reach::Remote),
    ("session.tools", Reach::Remote),
    ("transcript.import", Reach::Remote),
    ("transcript.list", Reach::Remote),
    ("transcript.status", Reach::Remote),
    ("usage.show", Reach::Remote),
];

/// Who may call a method of section 22.1, `None` for any other name.
pub fn reach(method: &str) -> Option<Reach> {
    EXTENSION_METHODS
        .binary_search_by(|(name, _)| name.cmp(&method))
        .ok()
        .map(|i| EXTENSION_METHODS[i].1)
}

/// The methods a connection may call, sorted, as `hello.methods` lists them: every method on a
/// local connection; on a remote one the protocol 1 methods without `shutdown` and the methods
/// of section 22.1 marked R (docs/extension.md sections 15.3 and 22.1).
pub fn methods_for(remote: bool) -> Vec<&'static str> {
    let mut names: Vec<&'static str> = PROTOCOL1_METHODS
        .iter()
        .copied()
        .filter(|name| !(remote && *name == "shutdown"))
        .chain(
            EXTENSION_METHODS
                .iter()
                .filter(|(_, reach)| !remote || *reach == Reach::Remote)
                .map(|(name, _)| *name),
        )
        .collect();
    names.sort_unstable();
    names
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn now_signed() -> i64 {
    i64::try_from(now()).unwrap_or(i64::MAX)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    jsonrpc: String,
    protocol: u32,
    id: String,
    method: String,
    #[serde(default)]
    params: Value,
}

/// The answer of a method whose slice has not landed yet (docs/extension.md section 28). Its
/// params are checked by name, as every method refuses unknown ones (section 22), then it answers
/// `unsupported` with the method's name. `names` are the params section 22.1 gives the method.
pub fn unsupported_method(method: &str, params: &Value, names: &[&str]) -> ApiResult<Value> {
    if let Some(unknown) = params
        .as_object()
        .and_then(|map| map.keys().find(|key| !names.contains(&key.as_str())))
    {
        // The words serde uses for an unknown field, so that every refusal reads the same.
        let expected = match names {
            [] => "there are no fields".to_owned(),
            [one] => format!("expected `{one}`"),
            many => {
                let quoted: Vec<String> = many.iter().map(|n| format!("`{n}`")).collect();
                format!("expected one of {}", quoted.join(", "))
            }
        };
        let detail: String = format!("unknown field `{unknown}`, {expected}")
            .chars()
            .take(200)
            .collect();
        return Err(fail(
            ErrorKind::Invalid,
            format!("The parameters are not valid: {detail}"),
        ));
    }
    Err(fail(
        ErrorKind::Unsupported,
        format!("This host does not support {method}."),
    ))
}

/// Parse named parameters, then run one method and encode its result.
pub(crate) fn call<P, R>(params: &Value, run: impl FnOnce(P) -> ApiResult<R>) -> ApiResult<Value>
where
    P: DeserializeOwned,
    R: Serialize,
{
    let params = if params.is_null() {
        json!({})
    } else {
        params.clone()
    };
    let parsed = serde_json::from_value(params).map_err(|e| {
        let detail: String = e.to_string().chars().take(200).collect();
        fail(
            ErrorKind::Invalid,
            format!("The parameters are not valid: {detail}"),
        )
    })?;
    let result = run(parsed)?;
    serde_json::to_value(result).map_err(|_| fail(ErrorKind::Internal, crate::api::INTERNAL))
}

impl Host {
    /// A host whose launcher ends every attempt at once with `spawnFailed`.
    pub fn open(root: &Path, stop: watch::Sender<bool>) -> Result<Self> {
        Self::open_with(root, stop, Arc::new(Refusing))
    }

    /// Opens the host on `root`, recovers the run ledger and starts the task
    /// that applies launcher events under the host's lock. Call it inside a
    /// Tokio runtime.
    pub fn open_with(
        root: &Path,
        stop: watch::Sender<bool>,
        launcher: Arc<dyn Launcher>,
    ) -> Result<Self> {
        Self::open_for(root, stop, launcher, false)
    }

    /// What a host stands on. Without it there is none: everything after it can fail and be tried
    /// again while the host runs.
    fn ground(
        root: &Path,
        launcher: Arc<dyn Launcher>,
        window: bool,
    ) -> Result<(String, Api, Runtime, mpsc::UnboundedReceiver<LaunchEvent>)> {
        if journal::is_newer(root) {
            let folder = root.to_string_lossy();
            bail!(Said(coded!(
                "start.failed.newer",
                json!({ "folder": folder }),
                format!(
                    "The records in {folder} belong to a newer LEMON. Install that version or a \
                     newer one."
                )
            )));
        }
        // Not before: a newer LEMON's ledger is not touched either.
        if window {
            crate::store::put_aside_damaged(&root.join("store"))?;
        }
        let identity = hex::encode(Identity::open(root)?.public);
        let mut api = Api::open(root)?;
        let (runtime, events) = Runtime::open(api.store(), root, launcher)?;
        Ok((identity, api, runtime, events))
    }

    /// Goes through the start of a host of `root` until it would serve. For `why`: the caller holds
    /// the lock of the folder and runs inside a Tokio runtime.
    pub async fn try_to_start(root: &Path) -> Result<()> {
        Self::ground(root, Arc::new(Refusing), false)?;
        crate::transport::try_to_serve(root).await
    }

    /// `open_with`; `window` makes it the host of a window (`app::App::called_only`).
    pub fn open_for(
        root: &Path,
        stop: watch::Sender<bool>,
        launcher: Arc<dyn Launcher>,
        window: bool,
    ) -> Result<Self> {
        let (identity, api, runtime, mut events) = Self::ground(root, launcher, window)?;
        let core = Arc::new(Mutex::new(Core { api, runtime }));
        let handle = tokio::runtime::Handle::current();
        let weak = Arc::downgrade(&core);
        handle.spawn(async move {
            while let Some(event) = events.recv().await {
                let Some(core) = weak.upgrade() else {
                    break;
                };
                let mut guard = core.lock().unwrap_or_else(PoisonError::into_inner);
                let Core { api, runtime } = &mut *guard;
                // A ledger failure here has no caller. The attempt stays as it was.
                let _ = runtime.apply(api.store(), event);
            }
        });
        let journal = Arc::new(Shared::open(root));
        if window {
            journal.take_called_only();
        }
        journal.open_existing();
        app::checks::recover(&journal, now_signed());
        // Section 13.5: finish the revert intents an earlier host left behind, and pause a
        // running session before an apply writes (the session layer owns the pause point).
        let reverts = Arc::new(revert::Reverts::new(root));
        reverts.recover(&journal, now_signed());
        let sessions = session::Sessions::new(root);
        session::wire_revert_pauser(&sessions, Arc::clone(&journal), &reverts);
        let flow = flow::Flow::with_journal(root, &journal);
        // Section 8.3: Codex approval requests of driven sessions go to the approvals module,
        // which answers, interrupts and steers through the session layer.
        let approvals = approval::Approvals::new(root);
        session::wire_approvals(&sessions, Arc::clone(&journal), &approvals);
        // Section 14: code Runs drive their agents through the session layer.
        let coderuns = coderun::CodeRuns::new(root);
        session::wire_coderuns(&sessions, Arc::clone(&journal), &coderuns);
        // docs/desktop.md: whether a window is there decides whether a hook waits, and which
        // conversations called LEMON decides which transcripts are read.
        let transcripts = transcript::Transcripts::new(root);
        let app = Arc::new(app::App::new(window));
        let _ = app.flow.set(flow.clone());
        let _ = app.reverts.set(Arc::clone(&reverts));
        approvals.attend(&app);
        transcripts.attend(&app);
        // The spool is ingested every 250 ms for as long as the host lives. One transaction
        // per file under the journal's own lock, so requests are never held for long.
        let weak = Arc::downgrade(&journal);
        let end = stop.clone();
        handle.spawn(async move {
            let mut tick = tokio::time::interval(std::time::Duration::from_millis(250));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                let Some(journal) = weak.upgrade() else {
                    break;
                };
                // The next host knows only the new store (docs/desktop.md section 16.1).
                if journal.is_set_aside() {
                    let _ = end.send(true);
                    break;
                }
                let _ = tokio::task::spawn_blocking(move || journal::ingest_spool(&journal)).await;
            }
        });
        app::start(&app, &journal, &handle);
        Ok(Self {
            identity,
            stop,
            started: now(),
            build: crate::place::build(),
            core,
            handle,
            links: Links::new(),
            journal,
            sessions,
            approvals,
            questions: question::Questions::new(root),
            mcp: mcp::Mcp::new(root),
            transcripts,
            flow,
            reverts,
            coderuns,
            app,
        })
    }

    /// The registry to pass to `transport::serve_with`, so that `host.status`
    /// shows the paired clients.
    pub fn links(&self) -> Links {
        self.links.clone()
    }

    /// Ends the driven sessions before the host ends, while it still answers them
    /// (docs/extension.md section 2.3).
    pub fn close(&self) {
        self.approvals.close();
        app::checks::close(&self.app, &self.journal);
        self.sessions.close(&self.journal);
    }

    /// Returns when a host that serves a window has nothing left to do: no window was attached for
    /// 10 s, no work that was started in the app runs (docs/desktop.md section 3.2), and the person does
    /// not want this computer to stay reachable (docs/remote.md section 11).
    pub async fn unattended(&self) {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let now = std::time::Instant::now();
            self.app.lease.look(now);
            if self.app.lease.alone(now) < app::lease::ALONE {
                continue;
            }
            let journal = Arc::clone(&self.journal);
            let busy = tokio::task::spawn_blocking(move || {
                app::pair::is_reachable(&journal) || app::busy(&journal)
            })
            .await;
            if !busy.unwrap_or(true) {
                return;
            }
        }
    }

    /// Starts the OTLP receiver of section 21.3 on this host's journal. Call it inside the
    /// runtime of `serve`; the receiver stops when the value is dropped.
    pub fn start_otlp(&self) -> Option<crate::otlp::Otlp> {
        crate::otlp::Otlp::start(Arc::clone(&self.journal))
    }

    fn dispatch(&self, req: &Request, from: Peer) -> ApiResult<Value> {
        let remote = from.remote;
        if req.jsonrpc != "2.0" || req.protocol != PROTOCOL {
            return Err(fail(ErrorKind::Unsupported, "Incompatible LEMON protocol"));
        }
        if !valid_id(&req.id) {
            return Err(fail(ErrorKind::Invalid, "Invalid request ID"));
        }
        if !(req.params.is_object() || req.params.is_null()) {
            return Err(fail(ErrorKind::Invalid, "Expected named parameters"));
        }
        // Like every other method, these two read their params first. A refused
        // `shutdown` does not stop the host.
        match req.method.as_str() {
            "hello" => {
                return call(&req.params, |_: NoParams| {
                    let methods = methods_for(remote);
                    Ok(
                        json!({"protocol":PROTOCOL,"host":self.identity,"remote":remote,"os":std::env::consts::OS,"version":env!("CARGO_PKG_VERSION"),"time":now(),"started":self.started,"build":self.build,"app":app::CONTRACT,"methods":methods}),
                    )
                });
            }
            "shutdown" if !remote => {
                return call(&req.params, |_: NoParams| {
                    self.stop
                        .send(true)
                        .map_err(|_| fail(ErrorKind::Internal, crate::api::INTERNAL))?;
                    Ok(json!({"stopping":true}))
                });
            }
            _ => {}
        }
        if let Some(reach) = reach(&req.method) {
            // A remote connection reaches only the methods marked R (section 15.3).
            if remote && reach != Reach::Remote {
                return Err(fail(
                    ErrorKind::Unsupported,
                    format!("{} is not available on this connection.", req.method),
                ));
            }
            return self.route(&req.method, &req.params, from);
        }
        let p = &req.params;
        // A run method on a project whose stored rows cannot all be read is
        // `damaged`, whatever it would do, and it writes nothing. The params
        // are parsed first, so a malformed request is still `invalid`.
        let project = p.get("project").and_then(Value::as_str);
        // A panic in one request must not lock every later request out.
        let mut core = self.core.lock().unwrap_or_else(PoisonError::into_inner);
        let Core { api, runtime } = &mut *core;
        let _enter = self.handle.enter();
        macro_rules! run {
            ($method:ident) => {
                call(p, |q| {
                    if let Some(project) = project {
                        api.guard(project)?;
                    }
                    Ok(runtime.$method(api.store(), q)?)
                })
            };
        }
        match req.method.as_str() {
            "host.status" => call(p, |_: NoParams| {
                let active = runtime.active_runs(api.store().db())?;
                let mut status = api.status(active);
                // A remote connection never learns who else is paired.
                if !remote {
                    status.links = self
                        .links
                        .snapshot()
                        .iter()
                        .filter_map(|link| serde_json::to_value(link).ok())
                        .collect();
                }
                Ok(status)
            }),
            "project.list" => call(p, |_: NoParams| api.list()),
            "project.create" => call(p, |q| api.create(q)),
            "project.open" => call(p, |q| api.open_project(q)),
            "project.edit" => call(p, |q| api.edit(q)),
            "project.propose" => call(p, |q| api.propose(q)),
            "project.impact" => call(p, |q| api.impact(q)),
            "project.confirm" => call(p, |q| api.confirm(q)),
            "project.revert" => call(p, |q| api.revert(q)),
            "project.history" => call(p, |q| api.history(q)),
            "project.change" => call(p, |q| api.change(q)),
            "project.export" => call(p, |q| api.export(q)),
            "context.preview" => call(p, |q| api.preview(q)),
            "run.list" => run!(list),
            "run.show" => run!(show),
            "run.events" => run!(events),
            "run.packet" => run!(packet),
            "run.artifact" => run!(artifact),
            "run.start" => run!(start),
            "run.pause" => run!(pause),
            "run.resume" => run!(resume),
            "run.cancel" => run!(cancel),
            "run.retry" => run!(retry),
            "run.assign" => run!(assign),
            "run.approve" => run!(approve),
            "run.reject" => run!(reject),
            "run.recheck" => run!(recheck),
            _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
        }
    }
}

impl Host {
    /// Runs a method of `EXTENSION_METHODS` in the module that owns it.
    fn route(&self, method: &str, params: &Value, from: Peer) -> ApiResult<Value> {
        let journal = &*self.journal;
        let now = now_signed();
        let (module, _) = method.split_once('.').unwrap_or((method, ""));
        match module {
            "journal" => {
                let mut value =
                    journal::call_method_from(journal, method, params, now, from.remote)?;
                if method == "journal.status" {
                    // The Codex daemon link is the transcript module's (section 11.6).
                    value["daemon"] = Value::from(self.transcripts.daemon().as_str());
                }
                Ok(value)
            }
            // Section 14.6: an isolated session is a Run of one agent.
            "session" if method == "session.start" && coderun::isolated(params) => {
                coderun::start_isolated(&self.coderuns, journal, params, now)
            }
            "session" => session::call_method_with(
                &self.sessions,
                Some(&self.transcripts),
                journal,
                method,
                params,
                now,
            ),
            "approval" => {
                approval::call_method_of(&self.approvals, journal, from.conn, method, params, now)
            }
            "question" => question::call_method(&self.questions, journal, method, params, now),
            "mcp" => mcp::call_method(&self.mcp, journal, method, params, now),
            "transcript" => {
                transcript::call_method(&self.transcripts, journal, method, params, now)
            }
            "flow" => flow::call_method(&self.flow, journal, method, params, now),
            "changes" => changes::call_method(journal, method, params, now),
            "revert" => revert::call_method(&self.reverts, journal, method, params, now),
            "usage" => usage::call_method(journal, method, params, now),
            "coderun" => coderun::call_method(&self.coderuns, journal, method, params, now),
            "app" if method == "app.attach" && from.remote => {
                app::attach_far(&self.app, from.conn, params)
            }
            "app" | "branch" | "call" | "check" | "file" | "git" | "pair" | "rule" => {
                app::call_method(&self.app, journal, from.conn, method, params, now)
            }
            "plan" if plan::far::METHODS.contains(&method) => {
                // A remote request without a key names no computer, so it can give no plan away.
                let asker = from.remote.then(|| {
                    from.key
                        .map_or_else(String::new, |key| ref_of(Role::Host, &key))
                });
                plan::far::call_method(journal, method, params, now, asker.as_deref())
            }
            "plan" => plan::call_method(journal, method, params, now),
            _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
        }
    }
}

/// A request of a paired computer that is in service, until this is dropped, also when it fails or panics.
/// Its channel serves nothing else meanwhile (docs/remote.md section 3), so the window there can neither
/// beat nor ask for the calls that wait here (docs/inside.md section 9.3).
struct InService<'a> {
    host: &'a Host,
    conn: u64,
    /// The `ref` of the computer. A request without a key names none.
    computer: Option<String>,
}

impl<'a> InService<'a> {
    fn new(host: &'a Host, from: Peer) -> Self {
        let computer = from.key.map(|key| ref_of(Role::Host, &key));
        (host.app.lease).serves(from.conn, std::time::Instant::now());
        if let Some(computer) = &computer {
            plan::far::serves(host.journal.root(), computer);
        }
        Self {
            host,
            conn: from.conn,
            computer,
        }
    }
}

impl Drop for InService<'_> {
    fn drop(&mut self) {
        (self.host.app.lease).served(self.conn, std::time::Instant::now());
        if let Some(computer) = &self.computer {
            plan::far::served(self.host.journal.root(), computer);
        }
    }
}

impl Service for Host {
    fn request(&self, frame: &[u8], remote: bool) -> Vec<u8> {
        self.request_from(
            frame,
            Peer {
                conn: 0,
                remote,
                key: None,
            },
        )
    }

    fn closed(&self, conn: u64) {
        self.app.lease.closed(conn, std::time::Instant::now());
        self.approvals.closed(&self.journal, conn);
    }

    fn request_from(&self, frame: &[u8], from: Peer) -> Vec<u8> {
        let _in_service = from.remote.then(|| InService::new(self, from));
        let req = serde_json::from_slice::<Request>(frame);
        let id = req
            .as_ref()
            .ok()
            .filter(|r| valid_id(&r.id))
            .map(|r| r.id.as_str());
        let err = |code: i32, kind: ErrorKind, message: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message,"data":{"kind":kind.as_str()}}});
        let refused = |e: ApiError| {
            let mut reply = err(-32000, e.kind, &e.message);
            if let Some(coded) = e.coded {
                reply["error"]["data"]["coded"] = json!(coded);
            }
            if let Some(approval) = e.approval {
                reply["error"]["data"]["approval"] = *approval;
            }
            reply
        };
        let reply = match &req {
            Err(_) => err(-32600, ErrorKind::Invalid, "Invalid request."),
            Ok(request) => match self.dispatch(request, from) {
                Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
                Err(e) => refused(e),
            },
        };
        let mut bytes = serde_json::to_vec(&reply).expect("valid JSON");
        if bytes.len() > MAX_FRAME {
            bytes = err(
                -32000,
                ErrorKind::Invalid,
                "The reply exceeds the size limit. Narrow the selection.",
            )
            .to_string()
            .into_bytes();
        }
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_method_tables_are_sorted_and_the_remote_list_is_that_of_section_15_3() {
        assert!(PROTOCOL1_METHODS.windows(2).all(|w| w[0] < w[1]));
        assert!(EXTENSION_METHODS.windows(2).all(|w| w[0].0 < w[1].0));
        let local = methods_for(false);
        assert!(
            local.windows(2).all(|w| w[0] < w[1]),
            "sorted, no duplicate"
        );
        assert_eq!(
            local.len(),
            PROTOCOL1_METHODS.len() + EXTENSION_METHODS.len()
        );
        let remote = methods_for(true);
        let extension: Vec<&str> = remote
            .iter()
            .copied()
            .filter(|m| !PROTOCOL1_METHODS.contains(m))
            .collect();
        let never = [
            "app.empty",
            "app.joins",
            "app.open",
            "app.settings",
            "app.stop",
            "app.storage",
            "approval.configure",
            "approval.request",
            "approval.wait",
            "call.event",
            "call.forget",
            "call.list",
            "call.open",
            "git.init",
            "git.look",
            "journal.ingest",
            "journal.map",
            "journal.open",
            "journal.record",
            "mcp.call",
            "pair.cancel",
            "pair.join",
            "pair.list",
            "pair.offer",
            "pair.reachable",
            "pair.remove",
            "plan.report",
            "plan.set",
            "question.wait",
            "rule.add",
        ];
        let expected: Vec<&str> = EXTENSION_METHODS
            .iter()
            .map(|(name, _)| *name)
            .filter(|name| !never.contains(name))
            .collect();
        assert_eq!(extension, expected);
        assert!(!remote.contains(&"shutdown"));
        assert!(remote.contains(&"hello") && remote.contains(&"host.status"));
        for name in never {
            assert!(reach(name).is_some_and(|r| r != Reach::Remote), "{name}");
        }
        assert_eq!(reach("journal.nothing"), None);
    }

    /// Every method of section 22.1 reaches the module that owns it: a method whose slice has not
    /// landed names itself, and a remote connection reaches exactly the methods marked R.
    #[tokio::test(flavor = "multi_thread")]
    async fn every_method_of_section_22_1_is_routed_and_remote_calls_follow_section_15_3() {
        let dir = tempfile::tempdir().unwrap();
        let (stop, _stopping) = tokio::sync::watch::channel(false);
        let host = Host::open(dir.path(), stop).unwrap();
        let ask = |method: &str, remote: bool| {
            let req = Request {
                jsonrpc: "2.0".to_owned(),
                protocol: PROTOCOL,
                id: "t-1".to_owned(),
                method: method.to_owned(),
                params: json!({}),
            };
            host.dispatch(
                &req,
                Peer {
                    conn: 0,
                    remote,
                    key: None,
                },
            )
        };
        // Every method is routed: it either answers (a result or a refusal of its
        // own) or, while its slice has not landed, its stub names it. No method may
        // fall through to an unknown-method answer. Slices never edit this test.
        for &(method, reach) in EXTENSION_METHODS {
            let local = ask(method, false);
            if let Err(e) = &local
                && e.kind == ErrorKind::Unsupported
            {
                assert_eq!(
                    e,
                    &fail(
                        ErrorKind::Unsupported,
                        format!("This host does not support {method}.")
                    ),
                    "{method}"
                );
            }
            let remote = ask(method, true);
            if reach == Reach::Remote {
                assert_eq!(remote, ask(method, false), "{method}");
            } else {
                assert_eq!(
                    remote.unwrap_err(),
                    fail(
                        ErrorKind::Unsupported,
                        format!("{method} is not available on this connection.")
                    ),
                    "{method}"
                );
            }
        }
    }

    /// A refusal the person reads carries its code beside the English sentence (section 22.1);
    /// one that only a program can cause carries its kind alone.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_refusal_the_person_reads_carries_its_code_in_the_reply() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let (stop, _stopping) = tokio::sync::watch::channel(false);
        let host = Host::open(dir.path(), stop).unwrap();
        let ask = |method: &str, params: Value| -> Value {
            let frame = json!({"jsonrpc": "2.0", "protocol": PROTOCOL, "id": "t-1", "method": method, "params": params});
            serde_json::from_slice(&host.request(frame.to_string().as_bytes(), false)).unwrap()
        };
        let opened = ask("journal.open", json!({ "root": project.path() }));
        let workspace = opened["result"]["id"].as_str().unwrap();
        let read = |path: &str| {
            ask(
                "journal.file",
                json!({ "workspace": workspace, "path": path }),
            )
        };
        assert_eq!(
            read("none.txt")["error"],
            json!({
                "code": -32000,
                "message": "There is no file at none.txt.",
                "data": {
                    "kind": "not_found",
                    "coded": {
                        "code": "file.refused.none",
                        "args": { "path": "none.txt" },
                        "text": "There is no file at none.txt.",
                    },
                },
            })
        );
        assert_eq!(read("../a")["error"]["data"], json!({ "kind": "invalid" }));
    }

    #[test]
    fn a_method_whose_slice_has_not_landed_refuses_unknown_params_then_names_itself() {
        let names = ["session", "change"];
        let bad = unsupported_method("session.stop", &json!({"zzz": 1}), &names).unwrap_err();
        assert_eq!(bad.kind, ErrorKind::Invalid);
        assert_eq!(
            bad.message,
            "The parameters are not valid: unknown field `zzz`, expected one of `session`, `change`."
        );
        let none = unsupported_method("transcript.status", &json!({"x": 1}), &[]).unwrap_err();
        assert!(
            none.message.ends_with("there are no fields."),
            "{}",
            none.message
        );
        let one = unsupported_method("flow.status", &json!({"x": 1}), &["workspace"]).unwrap_err();
        assert!(
            one.message.ends_with("expected `workspace`."),
            "{}",
            one.message
        );
        for params in [json!({"session": 1}), Value::Null] {
            let later = unsupported_method("session.stop", &params, &names).unwrap_err();
            assert_eq!(later.kind, ErrorKind::Unsupported);
            assert_eq!(later.message, "This host does not support session.stop.");
        }
    }
}
