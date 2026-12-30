//! Code Runs: agents in parallel worktrees, merged, verified and applied once (docs/extension.md
//! section 14), on the state machines of `docs/runtime.md` (sections 4 to 8).
//!
//! - `model`: the Run record, its settle rules, its gapless events and its view (section 22.2).
//! - `git`: the base commit, the digest, worktrees, commits, merges and the files of a result.
//! - `verify`: the verify command, detected or set, run with the OS shell (RN23).
//! - `engine`: the commands, and the background pass that watches agents, commits their work,
//!   verifies each worktree, retries, merges and verifies the merged tree.
//! - `apply`: preview, approve under the apply claim, exactly once or not at all, and the replay at
//!   host start.
//! - `aside`: the folders that an approval moves out of the way of its files.
//! - `files`: a file of the main checkout read, written in one step and put back.
//! - `folder`: what the person has at the paths a Run writes, where git does not show it too.
//! - `record`: what an applied Run writes to the journal (versions and `edit` events).
//! - `rest`: the Run of the files that an approval left out.
//! - `claims`: who works on what now: a command, a worktree, an approval.
//!
//! A request answers within the 30 s of the host transport however slow git is. Starting git is
//! what takes long, so a request runs a small, fixed number of git processes, and what grows with
//! the agents of a Run (its worktrees, the results a recheck re-applies, the merge, the removal of
//! the worktrees) is work of the background pass, on a thread per piece. The engine lock is held
//! to read, change and save a Run, never while git runs: git works on what was read before, under
//! the claim of its worktree, and its outcome is recorded only on a Run that still wants it.
//!
//! Agents are driven sessions (section 7). The session layer is reached through `Driven`, which
//! the host wires with `CodeRuns::connect`.
mod apply;
mod aside;
mod claims;
mod engine;
mod examples;
pub(crate) mod files;
mod folder;
pub(crate) mod git;
pub(crate) mod held;
mod kept;
mod model;
pub(crate) mod names;
mod record;
mod report;
mod rest;
pub(crate) mod result;
pub(crate) mod runners;
mod share;
mod shells;
pub use shells::Interpreter;
mod text;
mod verify;
pub(crate) mod versions;

use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    coded,
    domain::valid_id,
    journal::Shared,
    rpc::{call, unsupported_method},
};
use claims::Claims;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError, Weak,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::Instant,
};

pub(crate) use engine::{begun_with, can_begin, not_captured};
pub(crate) use examples::{given, of as examples_of};
pub(crate) use model::{
    Agent, Conflict, Gave, Rest, Run, Wait, is_final, line, load as run_of, newest,
};
pub(crate) use report::{Stored, at_top, is_asked, is_over};
pub(crate) use text::ended;
pub use verify::detect as detect_verify;
pub(crate) use verify::of_project as verify_of;
pub(crate) use verify::{LIMIT as CHECK_LIMIT, end_tree, run_while};

/// The session layer as a Run sees it: `session.start`, `session.send`, `session.stop`,
/// `session.pause` and `session.resume` with their params of section 22.1. A `session.stop`
/// the Run makes itself also carries `reason` (`run-applied`, `run-rejected`,
/// `run-cancelled`, `run-superseded`, `run-removed`, `run-replaced`), which the session layer
/// writes into the `stop` event (section 7.1); a stop the person asked for carries none.
pub trait Driven: Send + Sync {
    fn call(&self, journal: &Shared, method: &str, params: &Value) -> ApiResult<Value>;

    /// Stores what the agents of `sessions` have said until now, which the next pass would do.
    fn catch_up(&self, journal: &Shared, sessions: &BTreeSet<i64>);
}

/// What this module keeps while the host runs.
pub struct CodeRuns {
    state: Arc<State>,
}

pub(crate) struct State {
    /// The host root: worktrees live in `<root>/worktrees/<run>/<letter>`.
    root: PathBuf,
    journal: OnceLock<Arc<Shared>>,
    driven: OnceLock<Arc<dyn Driven>>,
    /// Held while a command or the pass reads, changes and saves a Run. Never held while git
    /// runs, and taken after any claim, never before one.
    engine: Mutex<()>,
    /// True while the recovery of host start runs: no command and no pass takes `engine` before
    /// it has ended.
    recovering: (Mutex<bool>, Condvar),
    /// The commands, worktrees and checks somebody works on now:
    /// - `command/<id>`: a command being carried out;
    /// - `number/<workspace>`: a new Run between its number and its record;
    /// - `apply`: the apply lock of section 14.5, one approval at a time;
    /// - `<run>/<letter>`, `<run>/merge`: git in that worktree; `<run>/examples`: the examples of its
    ///   agents; `<run>`: the removal of them all;
    /// - `verify/<run>/…`: a verify command; `stale/<run>`: the comparison with the base.
    claims: Arc<Claims>,
    /// A test stops an approval after this many files, as a crash would.
    crash_after: AtomicUsize,
    /// The errors a test stands in for writes, as a full disk gives them.
    faults: held::Faults,
    /// What a test does while an approval waits for the engine lock.
    meanwhile: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    /// The approvals that stopped while the journal could not take it: their command and what the
    /// Run page says, by Run.
    unsaved: Mutex<HashMap<String, (String, Value)>>,
    stopping: AtomicBool,
    bell: (Mutex<u64>, Condvar),
    /// How each Run's folder was when it was last compared with its base.
    checked: Mutex<HashMap<String, Checked>>,
    /// The files the merge commit of a Run changes, by Run (`engine::merged_files`).
    merged: Mutex<HashMap<String, MergedFiles>>,
    /// When the worktrees folder was last swept.
    swept: Mutex<Option<Instant>>,
    /// When what approvals kept was last looked through.
    tidied: Mutex<Option<Instant>>,
}

/// A merge commit and the files it changes against the base.
type MergedFiles = (String, Arc<Vec<git::FileChange>>);

/// The last comparison of a Run's folder with its base.
struct Checked {
    /// When it ended.
    at: Instant,
    /// How the folder stood then (`folder::seen`); `None` when the next one starts afresh.
    look: Option<String>,
    /// The paths that moved, `None` when the folder is as it was.
    moved: Option<Vec<String>>,
}

impl State {
    /// The engine lock, once the recovery of host start has ended.
    fn lock(&self) -> MutexGuard<'_, ()> {
        self.wait_recovered();
        self.engine.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits until the recovery of host start has ended.
    fn wait_recovered(&self) {
        let (recovering, ended) = &self.recovering;
        drop(
            ended
                .wait_while(
                    recovering.lock().unwrap_or_else(PoisonError::into_inner),
                    |r| *r,
                )
                .unwrap_or_else(PoisonError::into_inner),
        );
    }

    /// The engine lock for the recovery itself, which runs while `lock` waits.
    fn lock_to_recover(&self) -> MutexGuard<'_, ()> {
        self.engine.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set_recovering(&self, value: bool) {
        let (recovering, ended) = &self.recovering;
        *recovering.lock().unwrap_or_else(PoisonError::into_inner) = value;
        ended.notify_all();
    }

    fn driven(&self) -> ApiResult<Arc<dyn Driven>> {
        self.driven.get().cloned().ok_or_else(|| {
            refuse(
                ErrorKind::Unsupported,
                coded!(
                    "run.refused.starting",
                    json!({}),
                    "Tasks are not ready yet: LEMON is starting."
                ),
            )
        })
    }

    /// Wakes the background pass at once.
    fn ring(&self) {
        let (count, bell) = &self.bell;
        *count.lock().unwrap_or_else(PoisonError::into_inner) += 1;
        bell.notify_all();
    }

    fn worktrees(&self) -> PathBuf {
        self.root.join("worktrees")
    }

    fn tmp(&self) -> PathBuf {
        self.root.join("tmp").join("coderun")
    }
}

/// The Runs of every host of this process, by root, so that `app.stop` finds them.
static HOSTS: Mutex<Vec<(PathBuf, Weak<State>)>> = Mutex::new(Vec::new());

/// The Runs of the host of `journal`, for the modules that have no `CodeRuns` at hand.
fn of_host(journal: &Shared) -> Option<Arc<State>> {
    HOSTS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .rev()
        .find(|(root, _)| root == journal.root())
        .and_then(|(_, state)| state.upgrade())
}

/// What the agent of `session` says of its version (`report_result`, docs/desktop.md section 8.5).
pub(crate) fn report(
    journal: &Shared,
    session: i64,
    says: &str,
    examples: &[Value],
) -> ApiResult<Stored> {
    let state = of_host(journal).ok_or_else(unknown_run)?;
    report::store(&state, journal, session, says, examples)
}

/// Stops the agents of a Run and keeps their copies (`app.stop`, docs/desktop.md section 12.10).
pub(crate) fn interrupt(journal: &Shared, run: &str, now: i64) -> ApiResult<()> {
    match of_host(journal) {
        Some(state) => engine::interrupt(&state, journal, run, now),
        // Without its module nothing of a Run works.
        None => Ok(()),
    }
}

/// Runs `job` on a thread of its own under the claim `name`, unless somebody has that claim: then
/// the next pass asks again. `job` records its outcome itself; the pass is woken when it ends.
fn in_background(
    state: &Arc<State>,
    name: &str,
    job: impl FnOnce(&Arc<State>, &Shared) -> ApiResult<()> + Send + 'static,
) {
    let Some(claim) = state.claims.try_take(name) else {
        return;
    };
    let weak = Arc::downgrade(state);
    let started = thread::Builder::new()
        .name("lemon-coderun-git".to_owned())
        .spawn(move || {
            let Some(state) = weak.upgrade() else {
                return;
            };
            if let Some(journal) = state.journal.get()
                && let Err(e) = job(&state, journal)
            {
                eprintln!("LEMON host: Runs: {}", e.message);
            }
            drop(claim);
            state.ring();
        });
    if started.is_err() {
        eprintln!("LEMON host: Runs: a background job could not start");
    }
}

impl CodeRuns {
    pub fn new(root: &Path) -> CodeRuns {
        CodeRuns {
            state: Arc::new(State {
                root: root.to_path_buf(),
                journal: OnceLock::new(),
                driven: OnceLock::new(),
                engine: Mutex::new(()),
                recovering: (Mutex::new(false), Condvar::new()),
                claims: Arc::default(),
                crash_after: AtomicUsize::new(usize::MAX),
                faults: held::Faults::default(),
                meanwhile: Mutex::default(),
                unsaved: Mutex::default(),
                stopping: AtomicBool::new(false),
                bell: (Mutex::new(0), Condvar::new()),
                checked: Mutex::new(HashMap::new()),
                merged: Mutex::new(HashMap::new()),
                swept: Mutex::new(None),
                tidied: Mutex::new(None),
            }),
        }
    }

    /// Wires the session layer and starts the background pass. Its first work is the recovery of
    /// `docs/runtime.md` section 8: running attempts become `lost`, their Runs `interrupted`, a
    /// cancelling Run `cancelled`, and a pending approval is replayed (section 14.5). Returns at
    /// once: the host answers while the replay runs git and writes, which takes as long as the
    /// machine makes it, and every command and pass waits until the recovery has ended.
    pub fn connect(&self, journal: Arc<Shared>, driven: Arc<dyn Driven>) {
        if self.state.journal.set(journal).is_err() {
            return;
        }
        let _ = self.state.driven.set(driven);
        let mut hosts = HOSTS.lock().unwrap_or_else(PoisonError::into_inner);
        hosts.retain(|(_, state)| state.strong_count() > 0);
        hosts.push((self.state.root.clone(), Arc::downgrade(&self.state)));
        drop(hosts);
        self.state.set_recovering(true);
        engine::spawn(Arc::downgrade(&self.state));
    }

    /// For tests of the crash recovery (RN10, RN11): an approval stops after writing `files`
    /// files, as if the host died there.
    #[doc(hidden)]
    pub fn crash_after_files(&self, files: usize) {
        self.state.crash_after.store(files, Ordering::SeqCst);
    }

    /// For tests of the last look at the folder (RN34): `act` runs once, when an approval has looked at
    /// it and asks for the engine lock.
    #[doc(hidden)]
    pub fn while_it_waits(&self, act: impl FnOnce() + Send + 'static) {
        let meanwhile = &self.state.meanwhile;
        *meanwhile.lock().unwrap_or_else(PoisonError::into_inner) = Some(Box::new(act));
    }

    /// For tests of a write that fails (RN28): each try to write `path` in an approval, or with
    /// `back` to put it back, ends with an error of `kind`, as a full disk gives it. A folder that is
    /// moved aside (RN41) has a slash at its end.
    #[doc(hidden)]
    pub fn fail_write(&self, path: &str, kind: std::io::ErrorKind, back: bool) {
        self.fail_tries(path, kind, back, usize::MAX);
    }

    /// The same for the first `times` tries, as a program that holds the file for a moment gives it.
    #[doc(hidden)]
    pub fn fail_tries(&self, path: &str, kind: std::io::ErrorKind, back: bool, times: usize) {
        self.state.faults.add(path, kind, back, times);
    }
}

impl Drop for CodeRuns {
    fn drop(&mut self) {
        self.state.stopping.store(true, Ordering::SeqCst);
        self.state.ring();
    }
}

/// The Runs of a workspace whose `seq` is in `(after, ceiling]`, for `journal.since`.
pub fn changed_since(
    c: &Connection,
    workspace: &str,
    after: i64,
    ceiling: i64,
) -> anyhow::Result<Vec<Value>> {
    model::changed_since(c, workspace, after, ceiling)
}

/// Whether a `session.start` asks for an isolated session, which is a Run of one agent (section
/// 14.6).
pub fn isolated(params: &Value) -> bool {
    params.get("mode").and_then(Value::as_str) == Some("isolated")
}

/// `session.start` with `mode: "isolated"`: `coderun.start` with one agent, whose session is
/// started in its worktree. Returns `{ session, episode, run }`.
pub fn start_isolated(
    coderuns: &CodeRuns,
    journal: &Shared,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    call(params, |p: IsolatedParams| {
        let change = p.change.clone();
        once(
            &coderuns.state,
            journal,
            "session.start",
            params,
            &change,
            now,
            |state| engine::start_isolated(state, journal, p, now),
        )
    })
}

/// The params of each method (docs/extension.md section 22.1).
fn params_of(method: &str) -> &'static [&'static str] {
    match method {
        "coderun.approve" => &["run", "digest", "files", "aside", "command"],
        "coderun.assign" => &["run", "agent", "tool", "model", "command"],
        "coderun.cancel" => &["run", "agent", "command"],
        "coderun.events" => &["run", "after", "limit"],
        "coderun.list" => &["workspace", "limit"],
        "coderun.markDone" => &["run", "agent", "command"],
        "coderun.pause" => &["run", "command"],
        "coderun.preview" => &["run", "files"],
        "coderun.ready" => &["workspace"],
        "coderun.recheck" => &["run", "command"],
        "coderun.reject" => &["run", "reason", "command"],
        "coderun.resolve" => &["run", "path", "choice", "words", "agent", "command"],
        "coderun.resume" => &["run", "command"],
        "coderun.retry" => &["run", "agent", "command"],
        "coderun.setVerify" => &["run", "verify", "command"],
        "coderun.show" => &["run"],
        "coderun.start" => &[
            "workspace",
            "title",
            "task",
            "agents",
            "verify",
            "hold",
            "base",
            "command",
        ],
        _ => &[],
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct AgentSpec {
    pub tool: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub extra: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StartParams {
    pub workspace: String,
    #[serde(default)]
    pub title: Option<String>,
    pub task: String,
    pub agents: Vec<AgentSpec>,
    #[serde(default)]
    pub verify: Option<String>,
    #[serde(default)]
    pub hold: Option<bool>,
    /// The branch the copies begin at, in the place of the folder.
    #[serde(default)]
    pub base: Option<String>,
    pub command: String,
}

/// The params of `session.start` (section 22.1), for an isolated session.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct IsolatedParams {
    pub workspace: String,
    pub tool: String,
    #[allow(dead_code)]
    pub mode: String,
    pub prompt: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub tools: Option<Value>,
    pub change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadyParams {
    workspace: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListParams {
    workspace: String,
    #[serde(default)]
    limit: Option<i64>,
    #[serde(default)]
    run: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ShowParams {
    run: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EventsParams {
    run: String,
    after: i64,
    #[serde(default)]
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreviewParams {
    pub run: String,
    #[serde(default)]
    pub files: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RunCommand {
    pub run: String,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CancelParams {
    pub run: String,
    #[serde(default)]
    pub agent: Option<String>,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AgentCommand {
    pub run: String,
    pub agent: String,
    pub command: String,
}

/// `agent` can be left out: the one that failed goes on, and the merged result is repaired by the
/// one that began first (docs/desktop.md section 12.10).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RetryParams {
    run: String,
    #[serde(default)]
    agent: Option<String>,
    command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssignParams {
    pub run: String,
    pub agent: String,
    pub tool: String,
    #[serde(default)]
    pub model: Option<String>,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ResolveParams {
    pub run: String,
    pub path: String,
    pub choice: Value,
    /// The person's own words for the agent that merges.
    #[serde(default)]
    pub words: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SetVerifyParams {
    pub run: String,
    pub verify: String,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RejectParams {
    pub run: String,
    #[serde(default)]
    pub reason: Option<String>,
    pub command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ApproveParams {
    pub run: String,
    pub digest: String,
    #[serde(default)]
    pub files: Option<Vec<String>>,
    /// Whether a folder in the place of a file is moved to a free name beside it.
    #[serde(default)]
    pub aside: bool,
    pub command: String,
}

/// The digest of a command's params without its `command` ID (`docs/runtime.md` section 5).
fn params_digest(method: &str, params: &Value) -> String {
    let mut copy = params.clone();
    if let Some(map) = copy.as_object_mut() {
        map.remove("command");
        map.remove("change");
    }
    crate::domain::digest(format!("{method}\n{copy}").as_bytes())
}

/// Runs a command once per `command` ID (`docs/runtime.md` section 5): the same ID with the same
/// method and params returns the stored result, with other params `conflict`; a refused command
/// stores nothing. The same ID sent again while the first is carried out waits for its result. The
/// body takes the engine lock itself where it changes a Run.
fn once(
    state: &State,
    journal: &Shared,
    method: &str,
    params: &Value,
    command: &str,
    now: i64,
    body: impl FnOnce(&State) -> ApiResult<Value>,
) -> ApiResult<Value> {
    if !valid_id(command) {
        return Err(fail(
            ErrorKind::Invalid,
            "command must be 1 to 80 letters, digits, hyphens or underscores.",
        ));
    }
    let digest = params_digest(method, params);
    let _mine = state.claims.take(&format!("command/{command}"));
    state.wait_recovered();
    let stored: Option<(String, String, String)> = journal.with(|j| {
        j.db()
            .query_row(
                "SELECT method, digest, result FROM coderun_commands WHERE command=?1",
                [command],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(crate::journal::internal)
    })?;
    if let Some((stored_method, stored_digest, result)) = stored {
        if stored_method == method && stored_digest == digest {
            return serde_json::from_str(&result).map_err(crate::journal::internal);
        }
        return Err(fail(
            ErrorKind::Conflict,
            "This command ID was already used for a different request.",
        ));
    }
    let result = body(state)?;
    let run = result
        .get("id")
        .or_else(|| result.get("run").and_then(|r| r.get("id")))
        .or_else(|| result.get("run"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    journal.with(|j| {
        j.db()
            .execute(
                "INSERT INTO coderun_commands(command, run, method, digest, result, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    command,
                    run,
                    method,
                    digest,
                    serde_json::to_string(&result).map_err(crate::journal::internal)?,
                    now
                ],
            )
            .map_err(crate::journal::internal)
    })?;
    state.ring();
    Ok(result)
}

/// Answers one method of this module.
pub fn call_method(
    coderuns: &CodeRuns,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    let state = &coderuns.state;
    match method {
        "coderun.start" => call(params, |p: StartParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::start(s, journal, p, now)
            })
        }),
        "coderun.ready" => call(params, |p: ReadyParams| {
            engine::ready(journal, &p.workspace)
        }),
        "coderun.list" => call(params, |p: ListParams| {
            let limit = p.limit.unwrap_or(50);
            if !(1..=200).contains(&limit) {
                return Err(fail(ErrorKind::Invalid, "limit must be 1 to 200."));
            }
            journal.with(|j| j.workspace_root(&p.workspace))?;
            let runs = journal.with(|j| {
                engine::list(j.db(), &p.workspace, limit, p.run.as_deref())
                    .map_err(crate::journal::internal)
            })?;
            Ok(json!({ "runs": runs }))
        }),
        "coderun.show" => call(params, |p: ShowParams| {
            journal.with(|j| {
                model::view_of(j.db(), &p.run)
                    .map_err(crate::journal::internal)?
                    .ok_or_else(unknown_run)
            })
        }),
        "coderun.events" => call(params, |p: EventsParams| {
            let limit = p.limit.unwrap_or(200);
            if !(1..=1000).contains(&limit) {
                return Err(fail(ErrorKind::Invalid, "limit must be 1 to 1000."));
            }
            if p.after < 0 {
                return Err(fail(ErrorKind::Invalid, "after must not be negative."));
            }
            journal.with(|j| {
                let known = model::load(j.db(), &p.run)
                    .map_err(crate::journal::internal)?
                    .is_some();
                if !known {
                    return Err(unknown_run());
                }
                let (events, last, more) = model::events(j.db(), &p.run, p.after, limit)
                    .map_err(crate::journal::internal)?;
                Ok(json!({ "events": events, "last": last, "more": more }))
            })
        }),
        "coderun.preview" => call(params, |p: PreviewParams| {
            apply::preview(state, journal, &p.run, p.files.as_deref())
        }),
        "coderun.approve" => call(params, |p: ApproveParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                apply::approve(s, journal, &p, now)
            })
        }),
        "coderun.pause" | "coderun.resume" | "coderun.recheck" => call(params, |p: RunCommand| {
            let command = p.command.clone();
            once(
                state,
                journal,
                method,
                params,
                &command,
                now,
                |s| match method {
                    "coderun.pause" => engine::pause(s, journal, &p.run, now),
                    "coderun.resume" => engine::resume(s, journal, &p.run, now),
                    _ => engine::recheck(s, journal, &p.run, now),
                },
            )
        }),
        "coderun.cancel" => call(params, |p: CancelParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::cancel(s, journal, &p.run, p.agent.as_deref(), now)
            })
        }),
        "coderun.retry" => call(params, |p: RetryParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::retry(s, journal, &p.run, p.agent.as_deref(), now)
            })
        }),
        "coderun.markDone" => call(params, |p: AgentCommand| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::mark_done(s, journal, &p.run, &p.agent)
            })
        }),
        "coderun.assign" => call(params, |p: AssignParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::assign(s, journal, &p, now)
            })
        }),
        "coderun.resolve" => call(params, |p: ResolveParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::resolve(s, journal, &p, now)
            })
        }),
        "coderun.setVerify" => call(params, |p: SetVerifyParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::set_verify(s, journal, &p.run, &p.verify, now)
            })
        }),
        "coderun.reject" => call(params, |p: RejectParams| {
            let command = p.command.clone();
            once(state, journal, method, params, &command, now, |s| {
                engine::reject(s, journal, &p.run, p.reason.as_deref(), now)
            })
        }),
        _ => unsupported_method(method, params, params_of(method)),
    }
}

fn unknown_run() -> crate::api::ApiError {
    fail(ErrorKind::NotFound, "This task is not in the records.")
}
