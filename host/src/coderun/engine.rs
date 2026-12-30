//! The commands of a Run and the background pass (docs/extension.md sections 14.3 and 14.4,
//! `docs/runtime.md` sections 4, 5 and 8).
//!
//! The pass runs every 250 ms and whenever a command rings: for each Run that is not final it
//! looks at each agent's session and decides, under the engine lock, what is due: the worktrees of
//! new agents, the commit of a finished turn, the verify command of a worktree, a retry, the merge
//! when every agent passed, the next step of a resolved conflict, the check of the merged tree.
//! What needs git or a check runs in a job of its own without the lock (`in_background`), and its
//! outcome is recorded when the Run still wants it. Every change is one saved transaction of the
//! Run with its events; nothing restarts after a host restart without a command.
use super::{
    AgentSpec, AssignParams, Checked, Driven, IsolatedParams, ResolveParams, StartParams, State,
    examples,
    files::{self, Content},
    folder,
    git::{self, Merged, NoSnapshot, Refs, Snapshot},
    held::SHORT,
    in_background, kept,
    model::{
        self, Agent, AgentResult, AgentVerify, Attempt, Base, Change, Conflict, Merge, Pick, Place,
        Reason, Run, Verification, said,
    },
    rest,
    share::{self, Shares},
    shells::Interpreter,
    text, unknown_run, verify, versions,
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    app::git::commit_of,
    coded,
    coded::Coded,
    journal::{Shared, internal},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, PoisonError, Weak, atomic::Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// How long the person must stay quiet before an idle agent counts as done (section 14.4).
pub const QUIET_MS: i64 = 10_000;
/// How long the end of a turn waits for the scans of its last commands (section 14.4).
const SCANS_WITHIN: Duration = Duration::from_secs(10);
const TICK: Duration = Duration::from_millis(250);
const STALE_EVERY: Duration = Duration::from_secs(2);
const SWEEP_EVERY: Duration = Duration::from_secs(2);
/// What approvals kept is looked through at the start of a host, when a Run ends, and this often.
const TIDY_EVERY: Duration = Duration::from_secs(600);
const MAX_TASK: usize = 20_000;
const LETTERS: [&str; 6] = ["a", "b", "c", "d", "e", "f"];
/// The lines of one side of a conflict that a Run keeps for its page.
const MOST_LINES: usize = 200;
const NO_WORKTREE: &str = "LEMON could not create a copy for the task. Details are in host.log.";
const NO_RESULT: &str = "LEMON could not read an agent's result. Details are in host.log.";

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// A request only a program can send wrong.
fn invalid(message: impl AsRef<str>) -> ApiError {
    fail(ErrorKind::Invalid, message)
}

/// A refusal the person reads, in their language (section 22.1).
fn refused(said: Coded) -> ApiError {
    refuse(ErrorKind::Invalid, said)
}

fn log(what: &str) {
    eprintln!("LEMON host: Runs: {what}");
}

pub(super) fn load(journal: &Shared, id: &str) -> ApiResult<Run> {
    let mut run = journal.with(|j| {
        model::load(j.db(), id)
            .map_err(internal)?
            .ok_or_else(unknown_run)
    })?;
    run.window = journal.called_only();
    Ok(run)
}

pub(super) fn save(journal: &Shared, run: &mut Run, now: i64) -> ApiResult<()> {
    journal.with(|j| j.transact(|c| model::save(c, run, now)).map_err(internal))
}

pub(super) fn repo_of(journal: &Shared, run: &Run) -> ApiResult<PathBuf> {
    journal.with(|j| j.workspace_root(&run.workspace))
}

fn final_refusal(run: &Run) -> ApiResult<()> {
    if run.applying {
        return Err(refused(text::being_applied()));
    }
    if model::is_final(&run.state) {
        return Err(refused(text::ended()));
    }
    Ok(())
}

fn agent_index(run: &Run, agent: &str) -> ApiResult<usize> {
    run.agents
        .iter()
        .position(|a| a.id == agent)
        .ok_or_else(|| fail(ErrorKind::NotFound, "Unknown agent of this Run."))
}

fn valid_tool(tool: &str) -> ApiResult<()> {
    if matches!(tool, "claude-code" | "codex") {
        Ok(())
    } else {
        Err(invalid("tool must be claude-code or codex."))
    }
}

fn valid_text(value: Option<&str>, name: &str, max: usize) -> ApiResult<()> {
    if value.is_some_and(|v| v.trim().is_empty() || v.chars().count() > max) {
        return Err(invalid(format!("{name} is not valid.")));
    }
    if value.is_some_and(|v| v.chars().any(|c| c.is_control() && c != '\n' && c != '\t')) {
        return Err(invalid(format!("{name} is not valid.")));
    }
    Ok(())
}

fn merge_dir(state: &State, run: &Run) -> PathBuf {
    state.worktrees().join(&run.id).join("merge")
}

fn slashes(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// The title of a Run: the person's, else the first line of the task.
fn title_of(title: Option<&str>, task: &str) -> String {
    let source = title
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| task.lines().find(|l| !l.trim().is_empty()).unwrap_or(task));
    text::clipped(source, 80)
}

/// What a new Run is made of.
pub(super) struct Spec {
    pub workspace: String,
    pub title: Option<String>,
    pub task: String,
    pub agents: Vec<AgentSpec>,
    pub verify: Option<String>,
    pub hold: bool,
    pub tools: Option<Value>,
    pub effort: Option<String>,
}

fn verify_refusal() -> Coded {
    coded!(
        "run.refused.verifyCommand",
        json!({}),
        "Give a verify command on one line, at most 2000 characters."
    )
}

fn check_spec(spec: &Spec) -> ApiResult<()> {
    if spec.task.trim().is_empty() || spec.task.chars().count() > MAX_TASK {
        return Err(refused(coded!(
            "run.refused.task",
            json!({}),
            "Give the task, at most 20000 characters."
        )));
    }
    valid_text(spec.title.as_deref(), "title", 200)?;
    if spec.agents.is_empty() || spec.agents.len() > LETTERS.len() {
        return Err(invalid("A Run has 1 to 6 agents."));
    }
    for agent in &spec.agents {
        valid_tool(&agent.tool)?;
        valid_text(agent.model.as_deref(), "model", 200)?;
        valid_text(agent.extra.as_deref(), "extra", 4000)?;
    }
    if spec
        .verify
        .as_deref()
        .is_some_and(|v| v.chars().count() > 2000 || v.contains('\n'))
    {
        return Err(refused(verify_refusal()));
    }
    Ok(())
}

/// Why a folder gives no base for a Run, as the person reads it.
fn no_base(e: NoSnapshot) -> Coded {
    match e {
        NoSnapshot::NotARepository => coded!(
            "run.refused.notARepository",
            json!({}),
            "This folder is not a git repository: a task needs git."
        ),
        NoSnapshot::NoCommit => coded!(
            "run.refused.noCommit",
            json!({}),
            "This repository has no commit yet: commit once, then start the task."
        ),
        NoSnapshot::Capture(e) => {
            log(&e);
            coded!(
                "run.refused.notCaptured",
                json!({}),
                "LEMON could not capture the folder's state with git. Details are in host.log."
            )
        }
        NoSnapshot::Digest(e) => {
            log(&e);
            text::folder_unread()
        }
    }
}

/// What the refs of a folder say that a Run could begin in, or why none could: no repository, no commit.
pub(crate) fn can_begin(repo: &Path) -> ApiResult<Refs> {
    git::refs(repo).map_err(|e| refused(no_base(e)))
}

/// git could not capture a folder; `e` says why, for the log.
pub(crate) fn not_captured(e: String) -> ApiError {
    refused(no_base(NoSnapshot::Capture(e)))
}

/// The main checkout as a new Run finds it, with the files `also` git ignores there, read without the
/// engine lock.
fn read_folder(state: &State, repo: &Path, also: &[String]) -> ApiResult<Snapshot> {
    git::snapshot(repo, &state.tmp(), also).map_err(|e| refused(no_base(e)))
}

/// The files the merged result of a Run changes, none while it has no merge commit. It is kept: the
/// two commits stay what they are.
fn merged_files(
    state: &State,
    repo: &Path,
    run: &Run,
) -> Result<Arc<Vec<git::FileChange>>, String> {
    let Some(commit) = &run.merge.commit else {
        return Ok(Arc::default());
    };
    let lock = || state.merged.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((of, files)) = lock().get(&run.id)
        && of == commit
    {
        return Ok(files.clone());
    }
    let files = Arc::new(git::diff_files(repo, &run.base.commit, commit)?);
    let mut kept = lock();
    // The Runs somebody looks at now: a look at one more makes them again.
    if kept.len() >= 16 {
        kept.clear();
    }
    kept.insert(run.id.clone(), (commit.clone(), files.clone()));
    Ok(files)
}

/// The base of a new Run (section 14.3): the commit of the folder as `seen` has it.
fn base_of(repo: &Path, number: i64, seen: &Snapshot) -> Result<Base, Coded> {
    let message = format!("LEMON Run {number} base");
    let commit = git::commit_tree(repo, &seen.tree, &seen.refs.head, &message)
        .map_err(|e| no_base(NoSnapshot::Capture(e)))?;
    Ok(Base {
        head: seen.refs.head.clone(),
        commit,
        dirty: seen.dirty,
        digest: seen.digest.clone(),
        kinds: true,
        branch: seen.refs.branch.clone(),
        ..Base::default()
    })
}

/// A new Run on the commit `refs` names, not stored yet (section 14.3): its number, and its agents,
/// each queued with the worktree and branch it is to get. Its base has no commit yet: the caller
/// makes it (`base_of`), or the background pass does. The caller holds the claim of the workspace's
/// next number until the Run is stored.
pub(super) fn draft(
    state: &State,
    journal: &Shared,
    spec: &Spec,
    repo: &Path,
    refs: &Refs,
    now: i64,
) -> ApiResult<Run> {
    let number: i64 = journal.with(|j| {
        j.db()
            .query_row(
                "SELECT next_run FROM workspaces WHERE id=?1",
                [&spec.workspace],
                |r| r.get(0),
            )
            .map_err(internal)
    })?;
    let id = format!("cr-{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);
    let verify = match &spec.verify {
        Some(v) => Some(v.trim().to_owned()).filter(|v| !v.is_empty()),
        None => verify::of_project(journal, &spec.workspace, repo)?,
    };
    let task = spec.task.clone();
    let title = title_of(spec.title.as_deref(), &task);
    let words = text::branch_words(&title).unwrap_or_else(|| format!("run-{number}"));
    let held = held_branches(state, journal, &spec.workspace)?;
    let agents = spec
        .agents
        .iter()
        .zip(LETTERS)
        .map(|(agent, letter)| {
            let worktree = slashes(&state.worktrees().join(&id).join(letter));
            let wanted = branch_of(&words, &spec.agents, agent, letter);
            // Every other branch keeps its name: one of another LEMON root on the same repository, of
            // another Run with this title, or of the person.
            let is_taken = |name: &String| refs.taken.contains(name) || held.contains(name);
            let numbered = (2..).map(|number| format!("{wanted}-{number}"));
            let branch = std::iter::once(wanted.clone())
                .chain(numbered)
                .find(|name| !is_taken(name))
                .unwrap_or_default();
            Agent {
                id: letter.to_owned(),
                letter: letter.to_owned(),
                tool: agent.tool.clone(),
                model: agent.model.clone().filter(|m| !m.trim().is_empty()),
                extra: agent.extra.clone().filter(|e| !e.trim().is_empty()),
                worktree: worktree.clone(),
                branch,
                state: "queued".to_owned(),
                session: None,
                result: None,
                verify: None,
                attempt: Attempt::new(
                    1,
                    Reason {
                        why: "start".to_owned(),
                        cwd: worktree,
                        tools: spec.tools.clone(),
                        effort: spec.effort.clone(),
                        prepare: true,
                        ..Reason::default()
                    },
                ),
                history: Vec::new(),
            }
        })
        .collect();
    Ok(Run {
        id,
        number,
        workspace: spec.workspace.clone(),
        title,
        task_sha256: git::sha256_hex(task.as_bytes()),
        task,
        base: Base {
            head: refs.head.clone(),
            branch: refs.branch.clone(),
            ..Base::default()
        },
        verify,
        state: "running".to_owned(),
        stage: "work".to_owned(),
        block: None,
        hold: spec.hold,
        interrupted: false,
        merge: Merge::default(),
        verification: None,
        disposition: None,
        applied: None,
        successor: None,
        created_at: now,
        updated_at: now,
        last_event: 0,
        seq: 0,
        agents,
        cancel_at: None,
        applying: false,
        pending: Vec::new(),
        notice: None,
        next_notice: None,
        confirmed_at: None,
        unconfirmed: false,
        window: journal.called_only(),
    })
}

/// The branch of an agent's copy as people read it: the words of the title and the agent, with its
/// letter when the Run has that agent more than once.
fn branch_of(words: &str, agents: &[AgentSpec], agent: &AgentSpec, letter: &str) -> String {
    let name = agent.tool.trim_end_matches("-code");
    if agents.iter().filter(|a| a.tool == agent.tool).count() > 1 {
        format!("lemonade/{words}-{name}-{letter}")
    } else {
        format!("lemonade/{words}-{name}")
    }
}

/// The branches that the Runs of the project have or are still to get. A Run that is over has them
/// until the sweep has removed its worktrees. git does not list one that is not made yet, and a Run
/// that ends deletes its branches by their names.
fn held_branches(state: &State, journal: &Shared, workspace: &str) -> ApiResult<HashSet<String>> {
    let all = journal.with(|j| model::branches(j.db(), workspace).map_err(internal))?;
    let held = all.into_iter().filter(|(run, state_of, _)| {
        !model::is_final(state_of) || state.worktrees().join(run).exists()
    });
    Ok(held.map(|(_, _, branch)| branch).collect())
}

/// What tells the branches of this Run from others of the same name.
fn suffix_of(id: &str) -> &str {
    id.get(3..11).unwrap_or(id)
}

/// Stores a drafted Run, together with the Run it replaces if there is one.
fn store_new(
    journal: &Shared,
    run: &mut Run,
    replaced: Option<&mut Run>,
    now: i64,
) -> ApiResult<()> {
    journal.with(|j| {
        j.transact(|c| {
            insert_new(c, run, now)?;
            if let Some(old) = replaced {
                model::save(c, old, now)?;
            }
            Ok(())
        })
        .map_err(internal)
    })
}

/// Writes a drafted Run with its first events, in `c`'s transaction.
pub(super) fn insert_new(c: &Connection, run: &mut Run, now: i64) -> anyhow::Result<()> {
    let mut base = json!({
        "head": run.base.head, "commit": run.base.commit, "dirty": run.base.dirty,
    });
    if let Some(from) = &run.base.from {
        base["from"] = json!(from);
    }
    run.push(
        "run.created",
        json!({
            "number": run.number, "title": run.title, "task": run.task, "base": base,
            "verify": run.verify, "hold": run.hold, "agents": run.agents.len(),
        }),
    );
    for agent in &run.agents {
        run.pending.push((
            "agent.assigned".to_owned(),
            json!({ "agent": agent.id, "letter": agent.letter, "tool": agent.tool,
                    "model": agent.model, "worktree": agent.worktree, "branch": agent.branch }),
        ));
    }
    for agent in &run.agents {
        run.pending.push((
            "attempt.queued".to_owned(),
            json!({ "agent": agent.id, "number": 1 }),
        ));
    }
    c.execute(
        "UPDATE workspaces SET next_run=next_run+1 WHERE id=?1",
        [&run.workspace],
    )?;
    model::insert(c, run)?;
    model::save(c, run, now)
}

/// The result of a worktree: its branch head and the files it changes against the base.
fn result_of(dir: &Path, base: &str) -> Result<AgentResult, String> {
    let (commit, files) = git::head_and_changes(dir, base)?;
    Ok(AgentResult {
        commit,
        files: i64::try_from(files.len()).unwrap_or(0),
        added: files.iter().map(|f| f.added).sum(),
        removed: files.iter().map(|f| f.removed).sum(),
        changes: files.into_iter().map(change_of).collect(),
    })
}

fn change_of(file: git::FileChange) -> Change {
    Change {
        kinds: file.kinds(),
        same: file.is_same(),
        path: file.path,
        status: file.status.to_owned(),
        added: file.added,
        removed: file.removed,
        blob: file.to.map(|b| b.id),
    }
}

/// `coderun.ready` (section 14.6): whether a Run can start in the folder of a workspace, or why
/// not. It is the check `start` begins with, so the two never differ. It changes nothing.
pub fn ready(journal: &Shared, workspace: &str) -> ApiResult<Value> {
    let folder = journal.with(|j| j.workspace_root(workspace))?;
    Ok(match git::refs(&folder) {
        Ok(_) => json!({ "ready": true }),
        Err(e) => json!({ "ready": false, "refused": no_base(e) }),
    })
}

/// The checkout a new Run works on. A folder inside a checkout gives the checkout: the worktrees
/// of the agents are of the whole repository, and so are the sessions in them and the result.
fn checkout(journal: &Shared, spec: &mut Spec) -> ApiResult<PathBuf> {
    let found = journal.with(|j| j.checkout_of(&spec.workspace))?;
    spec.workspace = found.id;
    Ok(PathBuf::from(found.root))
}

/// `coderun.start` (section 14.6).
pub fn start(state: &State, journal: &Shared, p: StartParams, now: i64) -> ApiResult<Value> {
    let mut spec = Spec {
        workspace: p.workspace,
        title: p.title,
        task: p.task,
        agents: p.agents,
        verify: p.verify,
        hold: p.hold.unwrap_or(false),
        tools: None,
        effort: None,
    };
    // Nothing is created without the session layer that runs the agents.
    state.driven()?;
    check_spec(&spec)?;
    let repo = checkout(journal, &mut spec)?;
    // One git process says what can be refused at once: no repository, no commit. The Run is stored
    // and the agents are queued when this returns. The background pass captures the folder as the
    // base (`capture_base`), makes the worktrees side by side and starts the agents, all in the
    // same pass (section 14.3). A request through `lemonade-host client` must answer within 30 s, and
    // reading a large folder with git takes longer than that on a busy machine.
    let refs = can_begin(&repo)?;
    // A branch is a commit already: there is no folder to capture.
    let from = match p.base {
        Some(name) => Some((commit_of(&repo, &name)?, name)),
        None => None,
    };
    let _number = state.claims.take(&format!("number/{}", spec.workspace));
    let mut run = draft(state, journal, &spec, &repo, &refs, now)?;
    if let Some((commit, name)) = from {
        run.base = Base {
            digest: git::digest_at(&commit),
            head: commit.clone(),
            commit,
            kinds: true,
            from: Some(name),
            ..run.base
        };
    }
    store_new(journal, &mut run, None, now)?;
    Ok(model::view(&run))
}

/// `session.start` with `mode: "isolated"`: a Run of one agent (section 14.6).
pub fn start_isolated(
    state: &State,
    journal: &Shared,
    p: IsolatedParams,
    now: i64,
) -> ApiResult<Value> {
    valid_tool(&p.tool)?;
    let mut spec = Spec {
        workspace: p.workspace,
        title: None,
        task: p.prompt,
        agents: vec![AgentSpec {
            tool: p.tool,
            model: p.model,
            extra: None,
        }],
        verify: None,
        hold: false,
        tools: p.tools,
        effort: p.effort,
    };
    let driven = state.driven()?;
    check_spec(&spec)?;
    let repo = checkout(journal, &mut spec)?;
    let seen = read_folder(state, &repo, &[])?;
    let number = state.claims.take(&format!("number/{}", spec.workspace));
    let mut run = draft(state, journal, &spec, &repo, &seen.refs, now)?;
    run.base = base_of(&repo, run.number, &seen).map_err(refused)?;
    // The answer names the session, so this one worktree is made and its agent started here: one
    // git process more than `coderun.start`, whatever the folder holds. The claim keeps the sweep
    // away from a folder whose Run is not stored yet.
    let _worktree = state.claims.take(&turn_claim(&run, 0));
    let agent = &run.agents[0];
    let made = git::add_worktree(
        &repo,
        Path::new(&agent.worktree),
        &run.base.commit,
        &agent.branch,
        suffix_of(&run.id),
    );
    let branch = made.map_err(|e| {
        log(&e);
        let _ = std::fs::remove_dir_all(state.worktrees().join(&run.id));
        refused(coded!("run.refused.noWorktree", json!({}), NO_WORKTREE))
    })?;
    run.agents[0].branch = branch;
    run.agents[0].attempt.reason.prepare = false;
    // Stored and started in one hold of the lock, so that the pass does not start it as well.
    let guard = state.lock();
    if let Err(e) = store_new(journal, &mut run, None, now) {
        drop(guard);
        let agent = &run.agents[0];
        git::remove_worktrees(&repo, &[Path::new(&agent.worktree)], &[&agent.branch], None);
        let _ = std::fs::remove_dir_all(state.worktrees().join(&run.id));
        return Err(e);
    }
    drop(number);
    launch(journal, &*driven, &mut run, now);
    save(journal, &mut run, now)?;
    drop(guard);
    let agent = &run.agents[0];
    Ok(json!({
        "session": agent.attempt.session,
        "episode": agent.attempt.reason.episode,
        "run": run.id,
    }))
}

/// The newest `limit` Runs of a workspace. However old they are, the ones that have not ended and
/// `run` are there too, and with each Run those whose results it has and the one it goes on in
/// (section 14.6).
pub fn list(
    c: &rusqlite::Connection,
    workspace: &str,
    limit: i64,
    run: Option<&str>,
) -> anyhow::Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(
        "SELECT id FROM coderuns WHERE workspace=?1 AND (
           id=?3 OR state NOT IN ('approved', 'rejected', 'cancelled', 'superseded')
           OR id IN (SELECT id FROM coderuns WHERE workspace=?1
                     ORDER BY created_at DESC, number DESC LIMIT ?2))",
    )?;
    let found = stmt
        .query_map(params![workspace, limit, run], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut ids = BTreeSet::new();
    for id in found {
        if !ids.contains(&id) {
            ids.extend(model::line(c, &model::newest(c, &id)?)?);
        }
    }
    let mut runs = Vec::new();
    for id in ids {
        runs.extend(model::load(c, &id)?);
    }
    runs.sort_by_key(|run| std::cmp::Reverse((run.created_at, run.number)));
    Ok(runs.iter().map(run_view).collect())
}

/// Whether a message began no turn, or none yet: the agent did not take it, or has not confirmed the turn
/// that was to begin with it. `i` is the prompt event.
const BEGAN_NOTHING: &str =
    "(json_extract(i.summary_code, '$.code') IS 'summary.prompt.notDelivered'
    OR json_extract(i.summary_code, '$.args.start') IS 1)";

/// What LEMON reads of a driven session.
struct Facts {
    process: String,
    error: Option<Value>,
    exit: Option<i64>,
    pid: Option<i64>,
    /// Approvals and questions waiting for the person.
    pending: i64,
    /// A turn is still open: an episode of the session runs (a prompt was sent and its turn has
    /// not ended yet, even when the process has not said it started).
    turn_open: bool,
    /// The newest turn of its program, which a message began or the agent itself (section 11.2).
    turn: Option<String>,
    /// What the agent said when an error ended its last turn.
    failed: Option<String>,
    /// Prompt events after the one LEMON last looked at: `(event, at)`. One that began nothing is
    /// none: nobody works at it.
    prompts: Vec<(i64, i64)>,
    /// The newest prompt event, while it is not known whether its turn begins.
    unsure: Option<i64>,
}

fn facts(journal: &Shared, session: i64, seen: i64) -> ApiResult<Option<Facts>> {
    journal.with(|j| {
        let c = j.db();
        let process: Option<Option<String>> = c
            .query_row("SELECT process FROM sessions WHERE id=?1", [session], |r| {
                r.get(0)
            })
            .optional()
            .map_err(internal)?;
        let Some(process) = process else {
            return Ok(None);
        };
        let process: Value = process
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or(Value::Null);
        let pending: i64 = c
            .query_row(
                "SELECT (SELECT COUNT(*) FROM approvals WHERE session=?1 AND state='pending')
                      + (SELECT COUNT(*) FROM questions WHERE session=?1 AND state='pending')",
                [session],
                |r| r.get(0),
            )
            .map_err(internal)?;
        let turn_open: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM episodes WHERE session=?1 AND state='running')",
                [session],
                |r| r.get(0),
            )
            .map_err(internal)?;
        // From what the turn left in the records: another notice can take the place of its error, and
        // the process can be over by now. A message that began no turn after it changes nothing of that.
        // An error before its end is one that the agent went on after by itself.
        let failed: Option<String> = c
            .query_row(
                &format!(
                    "SELECT json_extract(e.detail, '$.reason')
                     FROM episodes p JOIN events e INDEXED BY events_time
                       ON e.session=p.session AND e.at>=p.started
                     WHERE p.id=(SELECT t.id FROM episodes t LEFT JOIN events i ON i.id=t.instruction
                                 WHERE t.session=?1 AND NOT {BEGAN_NOTHING}
                                 ORDER BY t.started DESC, t.id DESC LIMIT 1)
                       AND p.state='interrupted' AND e.at>=p.ended AND e.kind='session'
                       AND e.summary GLOB 'Agent stopped: *'
                     ORDER BY e.id DESC LIMIT 1"
                ),
                [session],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(internal)?
            .flatten();
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT i.id, i.at FROM events i
                 WHERE i.session=?1 AND i.kind='prompt' AND i.id>?2 AND NOT {BEGAN_NOTHING}
                 ORDER BY i.id"
            ))
            .map_err(internal)?;
        let prompts = stmt
            .query_map(params![session, seen], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(internal)?
            .collect::<rusqlite::Result<Vec<(i64, i64)>>>()
            .map_err(internal)?;
        let unsure = c
            .prepare_cached(
                "SELECT id FROM events
                 WHERE id=(SELECT max(id) FROM events WHERE session=?1 AND kind='prompt')
                   AND json_extract(summary_code, '$.args.start') IS 1",
            )
            .map_err(internal)?
            .query_row([session], |r| r.get(0))
            .optional()
            .map_err(internal)?;
        Ok(Some(Facts {
            process: process
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned(),
            error: process.get("error").filter(|e| !e.is_null()).cloned(),
            exit: process.get("exit").and_then(Value::as_i64),
            pid: process.get("pid").and_then(Value::as_i64),
            pending,
            turn_open,
            turn: process.get("turn").and_then(Value::as_str).map(str::to_owned),
            failed,
            prompts,
            unsure,
        }))
    })
}

impl Facts {
    /// Why the attempt has no result: its session failed, or an error ended its last turn, as when a
    /// limit is reached. Its process can have ended well since.
    fn failure(&self, tool: &str, number: i64) -> Option<Value> {
        match self.process.as_str() {
            "failed" | "interrupted" => {}
            "ended" if self.exit.unwrap_or(0) != 0 || self.error.is_some() => {}
            "idle" | "ended" if !self.turn_open => {
                let words = self.failed.as_deref()?;
                let label = text::tool_label(tool);
                return Some(said(crate::session::reported(label, words)));
            }
            _ => return None,
        }
        let error = self.error.clone();
        Some(error.unwrap_or_else(|| said(text::session_failed(tool, number))))
    }
}

/// The newest conversation of a Run.
fn last_session(journal: &Shared, run: &str) -> Option<i64> {
    let newest = journal.with(|j| {
        let of = "SELECT max(id) FROM sessions WHERE run=?1";
        j.db().query_row(of, [run], |r| r.get(0)).map_err(internal)
    });
    newest.unwrap_or_default()
}

fn last_prompt(journal: &Shared, session: i64) -> i64 {
    journal
        .with(|j| {
            j.db()
                .query_row(
                    "SELECT COALESCE(MAX(id), 0) FROM events WHERE session=?1 AND kind='prompt'",
                    [session],
                    |r| r.get(0),
                )
                .map_err(internal)
        })
        .unwrap_or(0)
}

fn alive(process: &str) -> bool {
    matches!(
        process,
        "starting" | "running" | "waiting" | "pausing" | "paused" | "idle" | "stopping"
    )
}

fn end_attempt(run: &mut Run, i: usize, state: &str, exit: Value, now: i64) {
    let agent = &mut run.agents[i];
    agent.attempt.state = state.to_owned();
    agent.attempt.ended = Some(now);
    agent.attempt.exit = exit;
    let data = json!({
        "agent": agent.id, "number": agent.attempt.number, "state": state,
        "exit": agent.attempt.exit,
    });
    run.push("attempt.ended", data);
}

/// What the conversation of `attempt` is begun with: the task, a merge or a fix, and what the agent is
/// told after it and never shown as the person's words.
fn first_words(
    c: &Connection,
    run: &Run,
    agent: &Agent,
    attempt: &Attempt,
) -> anyhow::Result<(String, Option<String>)> {
    let own = attempt.reason.text.as_deref();
    let task = text::task_prompt(&run.task, agent.extra.as_deref());
    let prompt = match attempt.reason.why.as_str() {
        "merge" | "fix" => own.unwrap_or_default().to_owned(),
        // The result was checked again and did not pass: no conversation of this Run knows the task
        // yet. In the window's work what failed comes after it (below).
        "retry" if !run.window => format!("{task}\n\n{}", own.unwrap_or_default()),
        _ => task,
    };
    if !run.window || attempt.is_of_merge() {
        return Ok((prompt, None));
    }
    let wrote = model::written_to(c, &run.id, &agent.id)?;
    let after = text::after_task(run.agents.len() > 1, &wrote, own);
    Ok((prompt, after))
}

/// What the conversation `session` was begun with, when it is one of an agent of a Run.
pub(crate) fn begun_with(journal: &Shared, session: i64) -> ApiResult<Option<String>> {
    let run = journal.with(|j| {
        let id: Option<Option<String>> = j
            .db()
            .query_row("SELECT run FROM sessions WHERE id=?1", [session], |r| {
                r.get(0)
            })
            .optional()
            .map_err(internal)?;
        let run = id.flatten().map(|id| model::load(j.db(), &id));
        run.transpose().map(Option::flatten).map_err(internal)
    })?;
    let Some(mut run) = run else {
        return Ok(None);
    };
    run.window = journal.called_only();
    let first = run.agents.iter().find_map(|agent| {
        let mut attempts = agent.attempts();
        let attempt = attempts.find(|a| a.session == Some(session))?;
        Some((agent, attempt))
    });
    let Some((agent, attempt)) = first else {
        return Ok(None);
    };
    let (prompt, after) =
        journal.with(|j| first_words(j.db(), &run, agent, attempt).map_err(internal))?;
    let parts: Vec<String> = [prompt].into_iter().chain(after).collect();
    Ok(Some(parts.join("\n\n")))
}

/// Begins a conversation for the queued attempt of `agent`: with the task, a merge or a fix.
fn begin(
    journal: &Shared,
    driven: &dyn Driven,
    run: &Run,
    agent: &Agent,
    change: &str,
) -> ApiResult<Value> {
    let Reason {
        cwd, effort, tools, ..
    } = &agent.attempt.reason;
    let (prompt, after) =
        journal.with(|j| first_words(j.db(), run, agent, &agent.attempt).map_err(internal))?;
    let mut p = json!({
        "workspace": run.workspace, "tool": agent.tool, "mode": "direct",
        "prompt": prompt, "cwd": cwd, "change": change,
        // The session is of the Run from its first row: a window reads it at once.
        "run": run.id,
    });
    if run.window && !agent.attempt.is_of_merge() {
        p["several"] = json!(run.agents.len() > 1);
        p["after"] = json!(after);
    }
    if let Some(model) = &agent.model {
        p["model"] = json!(model);
    }
    if let Some(effort) = effort {
        p["effort"] = json!(effort);
    }
    if let Some(tools) = tools {
        p["tools"] = tools.clone();
    }
    driven.call(journal, "session.start", &p)
}

/// Whether a conversation that is over is still there in the copy of `agent`, or at the result without one:
/// what comes next in that folder waits until it has ended. A program can begin a turn by itself, with a
/// message it had not begun with or when a command of it is over.
fn is_held(journal: &Shared, driven: &dyn Driven, run: &Run, agent: Option<&Agent>) -> bool {
    let agents = run.agents.iter();
    let sessions: BTreeSet<i64> = agents
        .filter(|a| agent.is_none_or(|agent| a.id == agent.id))
        .flat_map(Agent::attempts)
        // One agent can merge a file while another one merges the next.
        .filter(|a| a.is_of_merge() == agent.is_none() && !a.is_active())
        .filter_map(|a| a.session)
        .collect();
    let ends = |session: &i64| {
        let found = facts(journal, *session, i64::MAX).ok().flatten();
        let Some(f) = found.filter(|f| alive(&f.process)) else {
            return false;
        };
        if f.process == "stopping" {
            return true;
        }
        // Once for each time that a message brought it back since.
        let last = last_prompt(journal, *session);
        let change = format!("{}-over-{session}-{last}", run.id);
        let params = json!({ "session": session, "change": change, "reason": "run-replaced" });
        driven.call(journal, "session.stop", &params).is_ok()
    };
    // Each of them, not only the first one that is there.
    sessions.iter().filter(|session| ends(session)).count() > 0
}

/// Starts the queued attempts: a new driven session (the task, a merge or a fix), or a new turn
/// of the agent's session (a retry). Each records its pid and start time (section 14.3). Agents
/// start together: none does while another that waits to start has no worktree yet.
pub(super) fn launch(journal: &Shared, driven: &dyn Driven, run: &mut Run, now: i64) {
    let mut waiting = run.agents.iter().map(|a| &a.attempt);
    if waiting.any(|a| a.to_prepare() && !a.is_pick()) {
        return;
    }
    for i in 0..run.agents.len() {
        let attempt = &run.agents[i].attempt;
        // A recheck applies a result and runs no agent.
        if attempt.state != "queued" || attempt.is_pick() || run.agents[i].state == "cancelled" {
            continue;
        }
        let agent = &run.agents[i];
        let why = agent.attempt.reason.why.clone();
        let goes_on = why == "retry" && agent.session.is_some();
        let copy = (!agent.attempt.is_of_merge()).then_some(agent);
        if !goes_on && is_held(journal, driven, run, copy) {
            continue;
        }
        let change = format!("{}-{}-{}", run.id, agent.letter, agent.attempt.number);
        let before = last_session(journal, &run.id);
        let called = if goes_on {
            // `retry` marks the message as LEMON's own (`LEMON asked again: …`, section 9.4);
            // the session layer takes it out of the params, so no client can send it.
            driven.call(
                journal,
                "session.send",
                &json!({
                    "session": agent.session,
                    "text": agent.attempt.reason.text.clone().unwrap_or_default(),
                    "change": change,
                    "retry": true,
                }),
            )
        } else {
            begin(journal, driven, run, agent, &change)
        };
        match called {
            Ok(result) => {
                let session = result
                    .get("session")
                    .and_then(Value::as_i64)
                    .or(run.agents[i].session);
                let episode = result.get("episode").and_then(Value::as_i64);
                let seen = session.map_or(0, |s| last_prompt(journal, s));
                let pid = session
                    .and_then(|s| facts(journal, s, i64::MAX).ok().flatten())
                    .and_then(|f| f.pid);
                let agent = &mut run.agents[i];
                agent.attempt.state = "running".to_owned();
                agent.attempt.session = session;
                agent.attempt.pid = pid;
                agent.attempt.started = Some(now);
                agent.attempt.reason.episode = episode;
                agent.attempt.reason.seen = agent.attempt.reason.seen.max(seen);
                match why.as_str() {
                    "merge" => agent.state = "merging".to_owned(),
                    "fix" => agent.state = "fixing".to_owned(),
                    _ => {
                        agent.state = "running".to_owned();
                        agent.session = session;
                        if matches!(why.as_str(), "start" | "command") {
                            agent.attempt.reason.person_at = Some(now);
                        }
                    }
                }
                let data = json!({
                    "agent": agent.id, "number": agent.attempt.number, "pid": pid,
                    "startedAt": now, "session": session, "why": why,
                });
                run.push("attempt.started", data);
            }
            Err(e) => {
                let tool = run.agents[i].tool.clone();
                // Its program can end when the conversation is there already: the window shows it, and
                // what the person writes to it is work of this agent.
                let made = last_session(journal, &run.id).filter(|made| Some(*made) > before);
                if let Some(session) = made {
                    let seen = last_prompt(journal, session);
                    let agent = &mut run.agents[i];
                    agent.attempt.session = made;
                    agent.attempt.reason.seen = agent.attempt.reason.seen.max(seen);
                    if !agent.attempt.is_of_merge() {
                        agent.session = made;
                    }
                }
                end_attempt(
                    run,
                    i,
                    "failed",
                    json!({ "error": said(text::start_failed(&tool, &e)) }),
                    now,
                );
                after_failure(run, i, &why);
            }
        }
    }
}

/// The agent after an attempt failed: a merge or fix attempt leaves its own work done.
fn after_failure(run: &mut Run, i: usize, why: &str) {
    match why {
        "merge" => {
            let path = run.agents[i].attempt.reason.path.clone();
            run.agents[i].state = "done".to_owned();
            if let Some(conflict) = run
                .merge
                .conflicts
                .iter_mut()
                .find(|c| Some(&c.path) == path.as_ref() && !c.resolved)
            {
                conflict.reopen();
            }
            update_merge_state(run);
        }
        "fix" => run.agents[i].state = "done".to_owned(),
        _ => run.agents[i].state = "failed".to_owned(),
    }
}

/// The agent after its attempt was stopped. In the app its own work stays done when it only merged
/// or repaired the result, and the person is asked about the file again (docs/desktop.md section
/// 7.14).
fn after_stop(run: &mut Run, i: usize) {
    let attempt = &run.agents[i].attempt;
    if run.window && attempt.is_of_merge() {
        let why = attempt.reason.why.clone();
        after_failure(run, i, &why);
    } else {
        run.agents[i].state = "cancelled".to_owned();
    }
}

/// The background pass, on its own thread, until the host stops. It starts with the recovery of
/// host start when `connect` asked for one.
pub fn spawn(weak: Weak<State>) {
    let first = weak.clone();
    let started = thread::Builder::new()
        .name("lemon-coderun".to_owned())
        .spawn(move || {
            if let Some(state) = weak.upgrade() {
                recover_at_start(&state);
            }
            loop {
                let Some(state) = weak.upgrade() else {
                    break;
                };
                if state.stopping.load(Ordering::SeqCst) {
                    break;
                }
                let (count, bell) = &state.bell;
                let seen = *count.lock().unwrap_or_else(PoisonError::into_inner);
                tick(&state);
                let guard = count.lock().unwrap_or_else(PoisonError::into_inner);
                drop(
                    bell.wait_timeout_while(guard, TICK, |c| *c == seen)
                        .unwrap_or_else(PoisonError::into_inner),
                );
            }
        });
    if started.is_err() {
        log("the background pass could not start");
        if let Some(state) = first.upgrade() {
            recover_at_start(&state);
        }
    }
}

/// The recovery of host start, after which commands and passes take the engine lock. The lock
/// opens even when the recovery panics.
fn recover_at_start(state: &Arc<State>) {
    struct Ended<'a>(&'a State);
    impl Drop for Ended<'_> {
        fn drop(&mut self) {
            self.0.set_recovering(false);
        }
    }
    let _ended = Ended(state);
    if let Some(journal) = state.journal.get() {
        recover(state, journal);
    }
}

fn tick(state: &Arc<State>) {
    let Some(journal) = state.journal.get() else {
        return;
    };
    let ids = journal
        .with(|j| model::open_runs(j.db()).map_err(internal))
        .unwrap_or_default();
    for id in ids {
        if state.stopping.load(Ordering::SeqCst) {
            return;
        }
        let _guard = state.lock();
        if let Err(e) = advance(state, journal, &id) {
            log(&e.message);
        }
    }
    sweep(state, journal);
}

/// One step of one Run, under the engine lock: no git runs here.
fn advance(state: &Arc<State>, journal: &Shared, id: &str) -> ApiResult<()> {
    let now = now_ms();
    let mut run = load(journal, id)?;
    if run.applying {
        super::apply::stop_again(state, journal, id, now);
        return Ok(());
    }
    if model::is_final(&run.state) {
        return Ok(());
    }
    let before = run.clone();
    for i in 0..run.agents.len() {
        observe(state, journal, &mut run, i, now)?;
    }
    if !run.hold && run.cancel_at.is_none() && run.disposition.is_none() && !run.interrupted {
        begin_queued(state, &mut run);
    }
    if run.cancel_at.is_none() && run.disposition.is_none() {
        // In an interrupted Run only a retry queues an attempt: host start lost the others.
        if run.base.commit.is_empty() {
            start_base_job(state, &run);
        } else {
            start_worktree_jobs(state, &run);
        }
        if !run.hold && run.agents.iter().any(|a| a.attempt.state == "queued") {
            let driven = state.driven()?;
            launch(journal, &*driven, &mut run, now);
        }
    }
    let free =
        !run.hold && run.cancel_at.is_none() && run.disposition.is_none() && !run.interrupted;
    if free {
        start_agent_jobs(state, &run);
        let is_due = merge_due(&run) || merge_check_due(&run);
        let driven = state.driven.get().filter(|_| is_due);
        if !driven.is_some_and(|driven| is_held(journal, &**driven, &run, None)) {
            start_merge_work(state, &run);
            start_merge_check(state, &run);
        }
        examples::start(state, &run);
    }
    start_stale_check(state, &run);
    run.settle(now);
    if run != before {
        save(journal, &mut run, now)?;
    }
    if model::is_final(&run.state) {
        finish(state, journal, &run);
    }
    Ok(())
}

/// Captures the base of a Run that has none yet, once an agent waits for its worktree.
fn start_base_job(state: &Arc<State>, run: &Run) {
    if !run.agents.iter().any(|a| a.attempt.to_prepare()) {
        return;
    }
    let run_id = run.id.clone();
    in_background(state, &format!("{}/base", run.id), move |state, journal| {
        capture_base(state, journal, &run_id)
    });
}

/// The base of a Run that was stored without one: the folder as it is now. A folder that git cannot
/// capture ends a new Run with the reason on its page: no agent has started. What an approval left out
/// is a result, so it stays and says the reason: a retry captures the folder again.
fn capture_base(state: &State, journal: &Shared, run_id: &str) -> ApiResult<()> {
    let run = load(journal, run_id)?;
    if model::is_final(&run.state) || !run.base.commit.is_empty() {
        return Ok(());
    }
    let repo = repo_of(journal, &run)?;
    // As for a recheck: what stands where the files of a rest go, whatever git thinks of it.
    let of_rest = run.base.rest.iter();
    let paths = of_rest.flat_map(|rest| rest.applied.iter().chain(&rest.files));
    let paths: BTreeSet<&str> = paths.map(String::as_str).collect();
    let base = git::snapshot(&repo, &state.tmp(), &folder::standing(&repo, &paths))
        .map_err(no_base)
        .and_then(|seen| base_of(&repo, run.number, &seen));
    let now = now_ms();
    let _guard = state.lock();
    let mut run = load(journal, run_id)?;
    if model::is_final(&run.state) || run.cancel_at.is_some() || !run.base.commit.is_empty() {
        return Ok(());
    }
    match base {
        Ok(base) => {
            run.push(
                "run.base",
                json!({ "head": base.head, "commit": base.commit, "dirty": base.dirty }),
            );
            run.base = Base {
                rest: run.base.rest.take(),
                whole: run.base.whole.take(),
                ..base
            };
        }
        Err(reason) if run.base.rest.is_some() => {
            let why = refused(reason);
            for i in 0..run.agents.len() {
                let error = said(text::start_failed(&run.agents[i].tool, &why));
                end_attempt(&mut run, i, "failed", json!({ "error": error }), now);
                run.agents[i].state = "failed".to_owned();
            }
        }
        Err(reason) => {
            for i in 0..run.agents.len() {
                end_attempt(&mut run, i, "cancelled", Value::Null, now);
                run.agents[i].state = "cancelled".to_owned();
            }
            run.cancel_at = Some(now);
            run.next_notice = Some(said(reason.clone()));
            run.push("run.baseFailed", json!({ "text": said(reason) }));
        }
    }
    save(journal, &mut run, now)
}

/// Makes the worktrees of the agents that have none yet, side by side: one git process each, and
/// for a recheck the pick of the agent's result (sections 14.3 and 14.5).
fn start_worktree_jobs(state: &Arc<State>, run: &Run) {
    for (i, agent) in run.agents.iter().enumerate() {
        if !agent.attempt.to_prepare() {
            continue;
        }
        let (run_id, agent_id) = (run.id.clone(), agent.id.clone());
        in_background(state, &turn_claim(run, i), move |state, journal| {
            prepare(state, journal, &run_id, &agent_id)
        });
    }
}

/// How re-applying an agent's result on the new base went.
enum Picked {
    Applied(AgentResult),
    /// It conflicts with what the folder has now.
    Conflict,
    /// git failed: a retry picks again.
    Failed(&'static str),
}

/// Makes one agent's worktree and, for a recheck, re-applies its result there. What an earlier
/// try left is made anew, so a try that was interrupted or dropped changes nothing.
fn prepare(state: &State, journal: &Shared, run_id: &str, agent_id: &str) -> ApiResult<()> {
    let run = load(journal, run_id)?;
    let i = agent_index(&run, agent_id)?;
    let agent = &run.agents[i];
    if model::is_final(&run.state) || !agent.attempt.to_prepare() {
        return Ok(());
    }
    let repo = repo_of(journal, &run)?;
    let dir = PathBuf::from(&agent.worktree);
    let made = git::add_worktree(
        &repo,
        &dir,
        &run.base.commit,
        &agent.branch,
        suffix_of(&run.id),
    );
    let picked = (made.is_ok() && agent.attempt.is_pick())
        .then(|| pick(state, &dir, &run, agent, agent.attempt.reason.pick.as_ref()));
    let now = now_ms();
    let _guard = state.lock();
    let mut run = load(journal, run_id)?;
    let agent = &mut run.agents[i];
    // Stopped, given to another tool or cancelled meanwhile: the next attempt makes it again.
    if model::is_final(&run.state)
        || !agent.attempt.to_prepare()
        || (made.is_ok() && agent.attempt.is_pick() != picked.is_some())
    {
        return Ok(());
    }
    let failed = match (made, picked) {
        (Err(e), _) => {
            log(&e);
            let why = refused(coded!("run.refused.noWorktree", json!({}), NO_WORKTREE));
            Some(text::start_failed(&agent.tool, &why))
        }
        (Ok(_), Some(Picked::Failed(reason))) => {
            let why = refused(coded!("run.refused.noResult", json!({}), reason));
            Some(text::start_failed(&agent.tool, &why))
        }
        (Ok(branch), picked) => {
            agent.branch = branch;
            agent.attempt.reason.prepare = false;
            match picked {
                None => None,
                Some(picked) => {
                    agent.attempt.started = Some(now);
                    let letter = agent.letter.clone();
                    run.push(
                        "attempt.started",
                        json!({ "agent": agent_id, "number": run.agents[i].attempt.number,
                                "pid": null, "startedAt": now, "session": null, "recheck": true }),
                    );
                    match picked {
                        Picked::Applied(result) => {
                            record_result(&mut run, i, result, now);
                            None
                        }
                        _ => Some(text::pick_failed(&letter)),
                    }
                }
            }
        }
    };
    if let Some(error) = failed {
        end_attempt(&mut run, i, "failed", json!({ "error": said(error) }), now);
        run.agents[i].state = "failed".to_owned();
    }
    save(journal, &mut run, now)
}

/// Re-applies a result, one commit against the old base, onto the new one: `false` when it conflicts
/// with what the folder has now. Of a result that was applied in part, only the files that are left.
/// Those that were applied are in the new base, and git must not take one of them for the new name of a
/// file that is left.
fn re_apply(state: &State, dir: &Path, pick: &Pick, message: &str) -> Result<bool, String> {
    let tree = match &pick.files {
        None => format!("{}^{{tree}}", pick.commit),
        Some(files) => {
            let left: HashSet<&str> = files.iter().map(String::as_str).collect();
            let mut changes = git::diff_files(dir, &pick.base, &pick.commit)?;
            changes.retain(|change| left.contains(change.path.as_str()));
            git::tree_with(dir, &state.tmp(), &pick.base, &changes)?
        }
    };
    let commit = git::commit_tree(dir, &tree, &pick.base, message)?;
    git::cherry_pick(dir, &commit, pick.files.is_none())
}

/// Re-applies an agent's result in its new copy.
fn pick(state: &State, dir: &Path, run: &Run, agent: &Agent, pick: Option<&Pick>) -> Picked {
    let applied = pick.map_or(Ok(true), |p| {
        let message = format!("LEMON Run #{} agent {}: {}", p.run, agent.letter, run.title);
        re_apply(state, dir, p, &message)
    });
    let result = match applied {
        Ok(false) => return Picked::Conflict,
        Ok(true) => result_of(dir, &run.base.commit),
        Err(e) => Err(e),
    };
    result.map_or_else(
        |e| {
            log(&e);
            Picked::Failed(NO_RESULT)
        },
        Picked::Applied,
    )
}

/// Looks at one agent: the session of its running attempt, or the session of a done or failed
/// agent for a message of the person.
fn observe(
    state: &Arc<State>,
    journal: &Shared,
    run: &mut Run,
    i: usize,
    now: i64,
) -> ApiResult<()> {
    match run.agents[i].attempt.state.as_str() {
        "running" | "paused" | "stopping" => watch(state, journal, run, i, now),
        _ => reopen(journal, run, i, now),
    }
}

/// Looks once more whether an agent of a finished Run works on, before its result is applied or goes into
/// the next Run: the passes may not have stored or seen yet what it has said.
pub(super) fn look_again(
    state: &State,
    journal: &Shared,
    run: &mut Run,
    now: i64,
) -> ApiResult<()> {
    if model::is_final(&run.state) || run.applying {
        return Ok(());
    }
    if let Some(driven) = state.driven.get() {
        let attempts = run.agents.iter().flat_map(Agent::attempts);
        driven.catch_up(journal, &attempts.filter_map(|a| a.session).collect());
    }
    let before = run.clone();
    for i in 0..run.agents.len() {
        reopen(journal, run, i, now)?;
    }
    if *run != before {
        run.settle(now);
        save(journal, run, now)?;
    }
    Ok(())
}

fn watch(state: &Arc<State>, journal: &Shared, run: &mut Run, i: usize, now: i64) -> ApiResult<()> {
    let Some(session) = run.agents[i].attempt.session else {
        return Ok(());
    };
    let seen = run.agents[i].attempt.reason.seen;
    let Some(f) = facts(journal, session, seen)? else {
        return Ok(());
    };
    {
        let reason = &mut run.agents[i].attempt.reason;
        for (event, at) in &f.prompts {
            reason.seen = reason.seen.max(*event);
            reason.person_at = Some(reason.person_at.map_or(*at, |p| p.max(*at)));
        }
        // Should its turn begin yet, it is a message to look at.
        if let Some(event) = f.unsure {
            reason.seen = reason.seen.min(event - 1);
        }
        if f.turn.is_some() {
            reason.turn.clone_from(&f.turn);
        }
    }
    if run.agents[i].attempt.state == "stopping" {
        if !alive(&f.process) {
            end_attempt(run, i, "cancelled", Value::Null, now);
            after_stop(run, i);
        }
        return Ok(());
    }
    let agent = &run.agents[i];
    if let Some(error) = f.failure(&agent.tool, agent.attempt.number) {
        let why = run.agents[i].attempt.reason.why.clone();
        end_attempt(run, i, "failed", json!({ "error": error }), now);
        after_failure(run, i, &why);
        return Ok(());
    }
    let mut finished = false;
    match f.process.as_str() {
        "ended" => finished = true,
        "idle" => finished = !f.turn_open,
        "paused" => {
            if run.hold {
                run.agents[i].attempt.state = "paused".to_owned();
            } else if run.agents[i].attempt.reason.paused_by_run {
                // The Run was resumed before this pause was reached.
                go_on(journal, state.driven()?.as_ref(), run, i, now);
            }
        }
        _ => {
            if run.agents[i].attempt.state == "paused" {
                run.agents[i].attempt.state = "running".to_owned();
            }
        }
    }
    let quiet = run.agents[i]
        .attempt
        .reason
        .person_at
        .is_none_or(|t| now - t >= QUIET_MS);
    if finished && !run.hold && f.pending == 0 && quiet {
        // Its git work runs without the lock; until it is recorded the attempt is still running.
        let (run_id, agent_id) = (run.id.clone(), run.agents[i].id.clone());
        let attempt = &run.agents[i].attempt;
        let (number, seen) = (attempt.number, attempt.reason.seen);
        in_background(state, &turn_claim(run, i), move |state, journal| {
            finish_turn(state, journal, &run_id, &agent_id, number, Some(seen)).map(drop)
        });
    }
    Ok(())
}

/// The newest prompt LEMON has looked at in the agent's own session, over its attempts.
fn own_seen(agent: &Agent) -> i64 {
    agent
        .history
        .iter()
        .chain(std::iter::once(&agent.attempt))
        .filter(|a| a.session.is_some() && a.session == agent.session)
        .map(|a| a.reason.seen)
        .max()
        .unwrap_or(0)
}

/// The newest turn LEMON has looked at in the agent's own session.
fn own_turn(agent: &Agent) -> Option<&str> {
    let own = |a: &&Attempt| a.session.is_some() && a.session == agent.session;
    agent
        .attempts()
        .rev()
        .filter(own)
        .find_map(|a| a.reason.turn.as_deref())
}

/// A done or failed agent works again when the person wrote to it, and when it began a turn that LEMON has
/// not looked at: by itself, or with a message that was sent into the turn before. That is a new attempt
/// (section 14.4). A message discards a merge already made, such a turn only when it changes the result
/// (`record_result`).
fn reopen(journal: &Shared, run: &mut Run, i: usize, now: i64) -> ApiResult<()> {
    let agent = &run.agents[i];
    let is_over = matches!(agent.attempt.state.as_str(), "succeeded" | "failed")
        && matches!(agent.state.as_str(), "done" | "failed");
    if !is_over || run.cancel_at.is_some() || run.disposition.is_some() {
        return Ok(());
    }
    let Some(session) = agent.session else {
        return Ok(());
    };
    let seen = own_seen(agent);
    let Some(f) = facts(journal, session, seen)? else {
        return Ok(());
    };
    let agent = &mut run.agents[i];
    let looked_at = own_turn(agent).map(str::to_owned);
    let carried = agent.attempt.reason.clone();
    let (why, event, person_at, at) = match f.prompts.last() {
        Some(&(event, at)) => ("message", event, Some(at), at),
        // `Mark done` can come before LEMON has looked at the turn that it is about.
        None if looked_at.is_none() => {
            agent.attempt.reason.turn = f.turn;
            return Ok(());
        }
        None if f.turn.is_some() && f.turn != looked_at => ("turn", seen, carried.person_at, now),
        None => return Ok(()),
    };
    let worktree = agent.worktree.clone();
    agent.next_attempt(Reason {
        why: why.to_owned(),
        seen: event,
        turn: f.turn,
        person_at,
        cwd: worktree,
        tools: carried.tools,
        effort: carried.effort,
        ..Reason::default()
    });
    agent.attempt.state = "running".to_owned();
    agent.attempt.session = Some(session);
    agent.attempt.pid = f.pid;
    agent.attempt.started = Some(at);
    agent.state = "running".to_owned();
    if why == "message" {
        agent.verify = None;
    }
    let (id, number) = (agent.id.clone(), agent.attempt.number);
    run.push(
        "attempt.queued",
        json!({ "agent": id, "number": number, "why": why }),
    );
    run.push(
        "attempt.started",
        json!({ "agent": id, "number": number, "pid": f.pid, "startedAt": at,
                "session": session, "why": why }),
    );
    if why == "message" {
        discard_merge(run, why);
    }
    Ok(())
}

/// Throws away the merge and the merged tree's check (`merge.state` back to `pending`). The next
/// merge makes its worktree anew, in place of the one left here.
fn discard_merge(run: &mut Run, why: &str) {
    let had = run.merge.state != "pending"
        || run.merge.commit.is_some()
        || !run.merge.conflicts.is_empty()
        || run.merge.error.is_some()
        || run.verification.is_some();
    run.merge = Merge {
        waits: std::mem::take(&mut run.merge.waits),
        ..Merge::default()
    };
    run.verification = None;
    if had {
        run.push(
            "merge.recorded",
            json!({ "state": "pending", "discarded": true, "why": why }),
        );
    }
}

/// The claim of the worktree agent `i` works in: its own, or the merge worktree.
fn turn_claim(run: &Run, i: usize) -> String {
    let agent = &run.agents[i];
    if agent.attempt.is_of_merge() {
        merge_claim(run)
    } else {
        format!("{}/{}", run.id, agent.letter)
    }
}

fn merge_claim(run: &Run) -> String {
    format!("{}/merge", run.id)
}

/// What git did at the end of a turn.
enum TurnWork {
    /// The worktree is committed.
    Committed(AgentResult),
    /// The fix of the merged tree is committed: the commit and the files of the result now.
    Fixed(String, Vec<Change>, Shares),
    /// The merged file is staged, or still has conflict markers.
    Merged(bool),
    /// A merge attempt without a file to look at.
    Nothing,
    /// git could not commit.
    Failed,
}

/// The attempt of a turn that ended, when the Run still has it: nobody stopped or finished it, the
/// person sent nothing after the event `seen`, and the agent has begun no other turn.
fn in_turn(
    journal: &Shared,
    run: &Run,
    agent: &str,
    number: i64,
    seen: Option<i64>,
) -> ApiResult<Option<usize>> {
    let i = agent_index(run, agent)?;
    let attempt = &run.agents[i].attempt;
    if model::is_final(&run.state)
        || run.applying
        || attempt.number != number
        || !matches!(attempt.state.as_str(), "running" | "paused")
    {
        return Ok(None);
    }
    if let (Some(seen), Some(session)) = (seen, attempt.session)
        && facts(journal, session, seen)?
            .is_some_and(|f| !f.prompts.is_empty() || (f.turn_open && alive(&f.process)))
    {
        return Ok(None);
    }
    Ok(Some(i))
}

/// A finished turn: commits the worktree so that it is verified next, or ends a merge or fix
/// attempt. The caller holds the claim of the worktree and not the engine lock. Returns the Run
/// saved, or `None` when the turn is no longer the agent's: then the next end of a turn commits
/// what is there.
fn finish_turn(
    state: &State,
    journal: &Shared,
    run_id: &str,
    agent: &str,
    number: i64,
    seen: Option<i64>,
) -> ApiResult<Option<Run>> {
    let run = load(journal, run_id)?;
    let Some(i) = in_turn(journal, &run, agent, number, seen)? else {
        return Ok(None);
    };
    wait_for_scans(journal, &folder_of(state, &run, i));
    // Meanwhile the person can have written to the agent, or ended the Run.
    let run = load(journal, run_id)?;
    let Some(i) = in_turn(journal, &run, agent, number, seen)? else {
        return Ok(None);
    };
    let work = end_turn(state, &run, i);
    let now = now_ms();
    let _guard = state.lock();
    let mut run = load(journal, run_id)?;
    let Some(i) = in_turn(journal, &run, agent, number, seen)? else {
        return Ok(None);
    };
    record_turn(&mut run, i, work, now);
    save(journal, &mut run, now)?;
    Ok(Some(run))
}

/// The folder that an agent works in: its copy, or the merge that it settles or repairs.
fn folder_of(state: &State, run: &Run, i: usize) -> PathBuf {
    match run.agents[i].attempt.reason.why.as_str() {
        "merge" | "fix" => merge_dir(state, run),
        _ => PathBuf::from(&run.agents[i].worktree),
    }
}

/// Waits until `folder` was looked at after the last commands of a turn (section 4.8). The commit of the
/// turn comes after it: what is committed is no change of the folder any more, and nobody would know
/// whose it was.
fn wait_for_scans(journal: &Shared, folder: &Path) {
    let until = Instant::now() + SCANS_WITHIN;
    let is_to_scan = || journal.with(|j| Ok(j.is_to_scan(folder))).unwrap_or(false);
    while is_to_scan() && Instant::now() < until {
        thread::sleep(Duration::from_millis(50));
    }
}

/// The git work of a finished turn.
fn end_turn(state: &State, run: &Run, i: usize) -> TurnWork {
    let agent = &run.agents[i];
    let done = match agent.attempt.reason.why.as_str() {
        "merge" => {
            let Some(path) = &agent.attempt.reason.path else {
                return TurnWork::Nothing;
            };
            let dir = merge_dir(state, run);
            let open = |c: &&Conflict| &c.path == path && !c.resolved;
            let rules = run.merge.conflicts.iter().find(open).map_or(0, |c| c.rules);
            let staged = markers_left(&dir, path, rules).is_ok_and(|left| !left)
                && git::add_path(&dir, path).map_err(|e| log(&e)).is_ok();
            Ok(TurnWork::Merged(staged))
        }
        "fix" => {
            let message = format!(
                "LEMON Run #{} agent {}: fix the merged tree",
                run.number, agent.letter
            );
            let dir = merge_dir(state, run);
            git::commit_all(&dir, &message)
                .and_then(|()| git::head_and_changes(&dir, &run.base.commit))
                .map(|(head, files)| {
                    let changes: Vec<Change> = files.into_iter().map(change_of).collect();
                    let shares = share::measure(&dir, run, &changes);
                    TurnWork::Fixed(head, changes, shares)
                })
        }
        _ => {
            let dir = Path::new(&agent.worktree);
            let message = format!(
                "LEMON Run #{} agent {}: {}",
                run.number, agent.letter, run.title
            );
            git::commit_all(dir, &message)
                .and_then(|()| result_of(dir, &run.base.commit))
                .map(TurnWork::Committed)
        }
    };
    done.unwrap_or_else(|e| {
        log(&e);
        TurnWork::Failed
    })
}

/// The agent has a result: its worktree is verified next, or the agent is done when the Run has no
/// verify command or the copy is no whole project (`Run::has_part`).
fn record_result(run: &mut Run, i: usize, result: AgentResult, now: i64) {
    let agent = &run.agents[i];
    let old = agent.result.as_ref();
    if old.is_none_or(|old| old.commit != result.commit) {
        // What was merged is of another commit.
        let why = agent.attempt.reason.why.clone();
        if run.merge.state != "pending" || run.merge.error.is_some() {
            discard_merge(run, &why);
        }
    } else if agent.attempt.reason.why == "turn"
        && (run.verify.is_none() || agent.verify.as_ref().is_some_and(|v| v.ok))
    {
        // What came of the result stands as well, with what the person chose in the merge.
        end_attempt(run, i, "succeeded", Value::Null, now);
        run.agents[i].state = "done".to_owned();
        return;
    }
    let id = run.agents[i].id.clone();
    run.push(
        "agent.result",
        json!({ "agent": id, "commit": result.commit, "files": result.files,
                "added": result.added, "removed": result.removed }),
    );
    let is_checked = run.verify.is_some() && !run.has_part(&run.agents[i]);
    let agent = &mut run.agents[i];
    agent.result = Some(result);
    agent.verify = None;
    if is_checked {
        agent.attempt.state = "verifying".to_owned();
        agent.state = "verifying".to_owned();
    } else {
        end_attempt(run, i, "succeeded", Value::Null, now);
        run.agents[i].state = "done".to_owned();
    }
}

/// Records what `end_turn` did.
fn record_turn(run: &mut Run, i: usize, work: TurnWork, now: i64) {
    match work {
        TurnWork::Committed(result) => record_result(run, i, result, now),
        TurnWork::Fixed(head, changes, shares) => {
            // A merge discarded meanwhile is made anew without this fix.
            if run.merge.state == "merged" {
                run.merge.commit = Some(head.clone());
                run.merge.files = i64::try_from(changes.len()).unwrap_or(0);
                run.merge.changes = changes;
                run.merge.shares = shares;
                run.verification = None;
                let letter = run.agents[i].letter.clone();
                run.push(
                    "merge.recorded",
                    json!({ "state": "merged", "commit": head, "fixedBy": letter }),
                );
            }
            end_attempt(run, i, "succeeded", Value::Null, now);
            run.agents[i].state = "done".to_owned();
        }
        TurnWork::Merged(staged) => record_merge_attempt(run, i, staged, now),
        TurnWork::Nothing => {
            end_attempt(run, i, "succeeded", Value::Null, now);
            run.agents[i].state = "done".to_owned();
        }
        TurnWork::Failed => {
            let error = said(text::commit_failed(&run.agents[i].letter));
            let why = run.agents[i].attempt.reason.why.clone();
            end_attempt(run, i, "failed", json!({ "error": error }), now);
            after_failure(run, i, &why);
        }
    }
}

fn record_merge_attempt(run: &mut Run, i: usize, staged: bool, now: i64) {
    let path = run.agents[i]
        .attempt
        .reason
        .path
        .clone()
        .unwrap_or_default();
    if staged {
        let label = run.agents[i].tool_label().to_owned();
        if let Some(conflict) = run
            .merge
            .conflicts
            .iter_mut()
            .find(|c| c.path == path && !c.resolved)
        {
            conflict.resolved = true;
        }
        let agent = run.agents[i].id.clone();
        run.push(
            "conflict.resolved",
            json!({ "path": path, "choice": "agent-merge", "agent": agent,
                    "text": said(text::agent_merged(&path, &label)) }),
        );
        end_attempt(run, i, "succeeded", Value::Null, now);
        run.agents[i].state = "done".to_owned();
    } else {
        end_attempt(
            run,
            i,
            "failed",
            json!({ "error": said(text::markers_left(&path)) }),
            now,
        );
        after_failure(run, i, "merge");
    }
    update_merge_state(run);
}

/// `conflict` while a conflict of the current step has no choice, `resolving` while a choice is
/// still being carried out.
fn update_merge_state(run: &mut Run) {
    if !matches!(run.merge.state.as_str(), "conflict" | "resolving") {
        return;
    }
    let step = run.merge.current.clone().unwrap_or_default();
    let open: Vec<&Conflict> = run
        .merge
        .conflicts
        .iter()
        .filter(|c| c.step == step && !c.resolved)
        .collect();
    if open.iter().any(|c| c.choice.is_null()) {
        run.merge.state = "conflict".to_owned();
    } else {
        run.merge.state = "resolving".to_owned();
    }
}

/// Runs a verify command in a job and records its outcome with `record`, unless one with the same
/// claim runs already.
fn verify_in_background(
    state: &Arc<State>,
    name: &str,
    command: String,
    dir: PathBuf,
    record: impl FnOnce(&Shared, &str, &verify::Outcome) -> ApiResult<()> + Send + 'static,
) {
    let Some(claim) = state.claims.try_take(name) else {
        return;
    };
    let weak = Arc::downgrade(state);
    // The command may run for minutes: the state is held only to record how it ended.
    let job = move || {
        let outcome = verify::run(Interpreter::System, &command, &dir, verify::LIMIT);
        if let Some(state) = weak.upgrade() {
            let guard = state.lock();
            if let Some(journal) = state.journal.get()
                && let Err(e) = record(journal, &command, &outcome)
            {
                log(&e.message);
            }
            drop(claim);
            drop(guard);
            state.ring();
        }
    };
    if thread::Builder::new().spawn(job).is_err() {
        log("a verify command could not start");
    }
}

/// Starts the verify command of each worktree whose agent finished its turn.
fn start_agent_jobs(state: &Arc<State>, run: &Run) {
    let Some(command) = &run.verify else {
        return;
    };
    for agent in &run.agents {
        if agent.attempt.state != "verifying" {
            continue;
        }
        let (run_id, agent_id, number) = (run.id.clone(), agent.id.clone(), agent.attempt.number);
        verify_in_background(
            state,
            &format!("verify/{run_id}/{agent_id}/{number}"),
            command.clone(),
            PathBuf::from(&agent.worktree),
            move |journal, command, outcome| {
                agent_verified(journal, &run_id, &agent_id, number, command, outcome)
            },
        );
    }
}

/// How many automatic retries in a row led to the current attempt. A turn that the agent began by itself
/// between them starts no new row.
fn retries_in_a_row(agent: &Agent) -> usize {
    agent
        .attempts()
        .rev()
        .take_while(|a| matches!(a.reason.why.as_str(), "retry" | "turn"))
        .filter(|a| a.reason.why == "retry")
        .count()
}

/// The verify command of a worktree finished (section 14.4): done, a retry, or the end of
/// retrying.
fn agent_verified(
    journal: &Shared,
    run_id: &str,
    agent_id: &str,
    number: i64,
    command: &str,
    outcome: &verify::Outcome,
) -> ApiResult<()> {
    let now = now_ms();
    let mut run = load(journal, run_id)?;
    if model::is_final(&run.state) || run.applying {
        return Ok(());
    }
    let i = agent_index(&run, agent_id)?;
    if run.agents[i].attempt.number != number || run.agents[i].attempt.state != "verifying" {
        return Ok(());
    }
    let code = outcome.exit_code.map(i64::from);
    run.push(
        "agent.verified",
        json!({ "agent": agent_id, "number": number, "command": command,
                "exitCode": outcome.exit_code, "passed": outcome.tests_passed,
                "failed": outcome.tests_failed, "ok": outcome.passed }),
    );
    run.agents[i].verify = Some(AgentVerify {
        exit_code: outcome.exit_code,
        passed: outcome.tests_passed,
        failed: outcome.tests_failed,
        output: outcome.output.clone(),
        at: now,
        command: command.to_owned(),
        ok: outcome.passed,
        attempt: number,
    });
    if outcome.passed {
        end_attempt(&mut run, i, "succeeded", Value::Null, now);
        run.agents[i].state = "done".to_owned();
    } else {
        let exit = json!({ "verify": { "command": command, "exitCode": code,
                                       "output": outcome.output } });
        let retries = retries_in_a_row(&run.agents[i]);
        end_attempt(&mut run, i, "failed", exit, now);
        if retries < usize::try_from(model::MAX_ATTEMPTS - 1).unwrap_or(2) {
            let agent = &mut run.agents[i];
            let carried = agent.attempt.reason.clone();
            agent.next_attempt(Reason {
                why: "retry".to_owned(),
                text: Some(text::retry_prompt(command, code, &outcome.output)),
                cwd: agent.worktree.clone(),
                seen: carried.seen,
                tools: carried.tools,
                effort: carried.effort,
                ..Reason::default()
            });
            agent.state = "running".to_owned();
            let (id, next) = (agent.id.clone(), agent.attempt.number);
            run.push(
                "attempt.retry",
                json!({ "agent": id, "number": next, "reason": "verify", "command": command,
                        "exitCode": code }),
            );
            run.push("attempt.queued", json!({ "agent": id, "number": next }));
        } else {
            run.agents[i].state = "failed".to_owned();
        }
    }
    save(journal, &mut run, now)
}

/// The git work the merge of section 14.4 is due for, one job at a time: staging the files the
/// person resolved in the merge editor, the merge once every agent passed, or its next step once
/// every conflict is resolved.
fn start_merge_work(state: &Arc<State>, run: &Run) {
    let edited = edited_paths(state, run);
    let run_id = run.id.clone();
    if !edited.is_empty() {
        in_background(state, &merge_claim(run), move |state, journal| {
            stage_edited(state, journal, &run_id, &edited)
        });
    } else if merge_due(run) {
        in_background(state, &merge_claim(run), move |state, journal| {
            continue_merge(state, journal, &run_id)
        });
    }
}

/// The conflicts left to the merge editor whose file has no conflict markers any more.
fn edited_paths(state: &State, run: &Run) -> Vec<String> {
    if !matches!(run.merge.state.as_str(), "conflict" | "resolving") || run.merge.error.is_some() {
        return Vec::new();
    }
    let dir = merge_dir(state, run);
    run.merge
        .conflicts
        .iter()
        .filter(|c| !c.resolved && c.choice == json!("editor") && c.has_lines())
        .filter(|c| markers_left(&dir, &c.path, c.rules).is_ok_and(|left| !left))
        .map(|c| c.path.clone())
        .collect()
}

/// Whether the file at `path` still has conflict markers, `own` lines of its text looking like one. A
/// link has none, whatever it leads to.
fn markers_left(dir: &Path, path: &str, own: usize) -> std::io::Result<bool> {
    let there = files::read_held(&dir.join(path), SHORT)?;
    let Content::File { bytes, .. } = there else {
        return Ok(false);
    };
    Ok(git::has_markers(&String::from_utf8_lossy(&bytes), own))
}

/// Stages the files resolved in the merge editor.
fn stage_edited(state: &State, journal: &Shared, run_id: &str, paths: &[String]) -> ApiResult<()> {
    let run = load(journal, run_id)?;
    let list: Vec<&str> = paths.iter().map(String::as_str).collect();
    let staged = git::add_paths(&merge_dir(state, &run), &list);
    let _guard = state.lock();
    let mut run = load(journal, run_id)?;
    if model::is_final(&run.state) || !matches!(run.merge.state.as_str(), "conflict" | "resolving")
    {
        return Ok(());
    }
    match staged {
        Ok(()) => {
            for path in paths {
                let Some(conflict) = run
                    .merge
                    .conflicts
                    .iter_mut()
                    .find(|c| &c.path == path && !c.resolved && c.choice == json!("editor"))
                else {
                    continue;
                };
                conflict.resolved = true;
                run.push(
                    "conflict.resolved",
                    json!({ "path": path, "choice": "editor",
                            "text": said(text::chose_editor(path)) }),
                );
            }
            update_merge_state(&mut run);
        }
        Err(e) => {
            log(&e);
            run.merge.error = Some("commit".to_owned());
        }
    }
    save(journal, &mut run, now_ms())
}

/// Whether the merge can go on: it starts when every agent passed, and continues when every
/// conflict of its step is resolved.
fn merge_due(run: &Run) -> bool {
    if (run.verify.is_none() && !run.window) || run.merge.error.is_some() {
        return false;
    }
    match run.merge.state.as_str() {
        "pending" => run.all_passed(),
        "conflict" | "resolving" => {
            let step = run.merge.current.clone().unwrap_or_default();
            run.merge
                .conflicts
                .iter()
                .filter(|c| c.step == step)
                .all(|c| c.resolved)
        }
        _ => false,
    }
}

/// Carries the merge on in its worktree and records how far it got, unless the merge was thrown
/// away or an agent went back to work meanwhile.
fn continue_merge(state: &State, journal: &Shared, run_id: &str) -> ApiResult<()> {
    let run = load(journal, run_id)?;
    if model::is_final(&run.state) || run.applying || !merge_due(&run) {
        return Ok(());
    }
    let repo = repo_of(journal, &run)?;
    let mut merged = run.clone();
    merged.pending.clear();
    carry_merge(state, &mut merged, &repo);
    let results = |run: &Run| -> Vec<Option<String>> {
        let commit = |a: &Agent| a.result.as_ref().map(|r| r.commit.clone());
        run.agents.iter().map(commit).collect()
    };
    // What the examples gave meanwhile is no other merge.
    let as_it_was = |run: &Run| Merge {
        given: Vec::new(),
        ..run.merge.clone()
    };
    let _guard = state.lock();
    let mut now_run = load(journal, run_id)?;
    if model::is_final(&now_run.state)
        || now_run.applying
        || !merge_due(&now_run)
        || as_it_was(&now_run) != as_it_was(&run)
        || now_run.verify != run.verify
        || results(&now_run) != results(&run)
    {
        return Ok(());
    }
    now_run.merge = Merge {
        given: std::mem::take(&mut now_run.merge.given),
        ..merged.merge
    };
    now_run.pending = merged.pending;
    save(journal, &mut now_run, now_ms())
}

/// The merge of section 14.4: a scratch worktree at the base, each agent's branch in letter order,
/// stopping at a conflict; continued once every conflict of the step is resolved. A rest takes the
/// merged result it is of instead, unless that does not fit the folder as one. The worktree may
/// be further than the Run says, when the host ended before the last step was recorded: a merge in
/// progress there names the agent it is at.
fn carry_merge(state: &State, run: &mut Run, repo: &Path) {
    let dir = merge_dir(state, run);
    if run.merge.state == "pending" {
        if let Err(e) = git::add_detached(repo, &dir, &run.base.commit) {
            log(&e);
            run.merge.error = Some("worktree".to_owned());
            return;
        }
        run.merge = Merge {
            waits: std::mem::take(&mut run.merge.waits),
            ..Merge::default()
        };
        if let Some(whole) = run.stands_in() {
            let message = format!("LEMON Run #{}: {}", whole.run, run.title);
            match re_apply(state, &dir, whole, &message) {
                Ok(true) => {
                    run.merge.merged = run.agents.iter().map(|a| a.letter.clone()).collect();
                    record_merged(run, &dir);
                    return;
                }
                Ok(false) => {}
                Err(e) => {
                    log(&e);
                    run.merge.error = Some("merge".to_owned());
                    return;
                }
            }
        }
        merge_next(run, &dir, None);
        return;
    }
    let step = run.merge.current.clone().unwrap_or_default();
    let at = |letter: &str, commit: &str| {
        run.agents
            .iter()
            .any(|a| a.letter == letter && a.result.as_ref().is_some_and(|r| r.commit == commit))
    };
    let in_progress = git::merging(&dir);
    let later = in_progress.clone().filter(|commit| {
        !at(&step, commit)
            && run
                .agents
                .iter()
                .any(|a| !run.merge.merged.contains(&a.letter) && at(&a.letter, commit))
    });
    if in_progress.is_some() && later.is_none() {
        let left = match git::conflicts(&dir) {
            Ok(left) => left,
            Err(e) => {
                log(&e);
                run.merge.error = Some("commit".to_owned());
                return;
            }
        };
        if !left.is_empty() {
            // Said to be resolved, and git still has them in conflict: the person chooses again.
            for conflict in &mut run.merge.conflicts {
                if conflict.step == step && left.contains(&conflict.path) {
                    conflict.resolved = false;
                    conflict.reopen();
                }
            }
            update_merge_state(run);
            if merge_due(run) {
                run.merge.error = Some("commit".to_owned());
            }
            return;
        }
        if let Err(e) = git::conclude_merge(&dir) {
            log(&e);
            run.merge.error = Some("commit".to_owned());
            return;
        }
    }
    run.merge.merged.push(step);
    run.merge.current = None;
    run.merge.state = "pending".to_owned();
    merge_next(run, &dir, later);
}

/// Merges the next agents' branches until a conflict or the end. `in_progress` is the commit of a
/// merge the worktree is in the middle of: the agents before that one are merged already.
fn merge_next(run: &mut Run, dir: &Path, mut in_progress: Option<String>) {
    for i in 0..run.agents.len() {
        let letter = run.agents[i].letter.clone();
        if run.merge.merged.contains(&letter) {
            continue;
        }
        let result = run.agents[i].result.as_ref().filter(|r| r.files > 0);
        let Some(commit) = result.map(|r| r.commit.clone()) else {
            run.merge.merged.push(letter);
            continue;
        };
        let merged = match &in_progress {
            Some(at) if *at == commit => {
                in_progress = None;
                git::conflicts(dir).and_then(|left| match left.is_empty() {
                    true => git::conclude_merge(dir).map(|_| Merged::Clean),
                    false => Ok(Merged::Conflict(left)),
                })
            }
            Some(_) => Ok(Merged::Clean),
            None => git::merge_branch(dir, &run.agents[i].branch),
        };
        match merged {
            Ok(Merged::Clean) => run.merge.merged.push(letter),
            Ok(Merged::Conflict(paths)) => {
                let so_far = git::head(dir).unwrap_or_default();
                for path in paths {
                    let conflict = conflict_of(run, dir, &path, i, &so_far);
                    let names: Vec<String> = conflict
                        .agents
                        .iter()
                        .filter_map(|a| run.agent(a).map(|a| run.name_of(a)))
                        .collect();
                    let sentence = text::conflict(&conflict.path, &names);
                    run.push(
                        "merge.recorded",
                        json!({ "state": "conflict", "path": conflict.path,
                                "agents": conflict.agents, "lines": conflict.lines,
                                "text": said(sentence) }),
                    );
                    run.merge.conflicts.push(conflict);
                }
                run.merge.state = "conflict".to_owned();
                run.merge.current = Some(letter);
                return;
            }
            Err(e) => {
                log(&e);
                run.merge.error = Some("merge".to_owned());
                return;
            }
        }
    }
    record_merged(run, dir);
}

/// The merge worktree holds the merged result: its commit and its files.
fn record_merged(run: &mut Run, dir: &Path) {
    let (head, changes) = match git::head_and_changes(dir, &run.base.commit) {
        Ok(end) => end,
        Err(e) => {
            log(&e);
            run.merge.error = Some("merge".to_owned());
            return;
        }
    };
    let files = i64::try_from(changes.len()).unwrap_or(0);
    let changes: Vec<Change> = changes.into_iter().map(change_of).collect();
    run.merge.shares = share::measure(dir, run, &changes);
    run.merge.state = "merged".to_owned();
    run.merge.commit = Some(head.clone());
    run.merge.files = files;
    run.merge.changes = changes;
    run.merge.current = None;
    run.push(
        "merge.recorded",
        json!({ "state": "merged", "commit": head, "files": files,
                "text": said(text::merged(files)) }),
    );
}

/// The conflict of one path: its lines in the merge worktree, the agents that changed it and the
/// lines of each side. `so_far` is the commit of the agents merged before.
fn conflict_of(run: &Run, dir: &Path, path: &str, current: usize, so_far: &str) -> Conflict {
    // A link has no lines, and what it leads to is another file.
    let there = files::read(&dir.join(path)).unwrap_or(Content::Missing);
    let bytes = match there {
        Content::File { bytes, .. } => bytes,
        _ => Vec::new(),
    };
    let content = String::from_utf8_lossy(&bytes).into_owned();
    let current_id = run.agents[current].id.clone();
    // The agents whose work the tree merged so far holds of this file: together they are one side.
    let merged: Vec<String> = run
        .agents
        .iter()
        .filter(|a| {
            a.id != current_id
                && run.merge.merged.contains(&a.letter)
                && a.result
                    .as_ref()
                    .is_some_and(|r| r.changes.iter().any(|c| c.path == path))
        })
        .map(|a| a.id.clone())
        .collect();
    // What the file is on a side: the agent that made it another kind tells, else any of them.
    let kind = |agents: &[String]| {
        let of = agents
            .iter()
            .filter_map(|id| run.agent(id)?.result.as_ref());
        let own = |r: &'_ AgentResult| r.changes.iter().find(|c| c.path == path).cloned();
        let changes: Vec<Change> = of.filter_map(own).collect();
        let turned = |c: &&Change| c.status != "modified" || c.kinds.was.is_some();
        let told = changes.iter().find(turned).or(changes.first());
        told.and_then(|c| c.kinds.kind.clone())
    };
    let theirs = std::slice::from_ref(&current_id);
    let link = |agents: &[String]| kind(agents).as_deref() == Some("link");
    let targets = if link(&merged) || link(theirs) {
        git::link_targets(dir, path).unwrap_or_else(|e| {
            log(&e);
            [None, None]
        })
    } else {
        [None, None]
    };
    let side = |agents: &[String], lines: &[String], target: &Option<String>| {
        let mut side = json!({ "agent": agents.first(), "agents": agents, "kind": kind(agents),
                "lines": lines.iter().take(MOST_LINES).collect::<Vec<_>>(),
                "more": lines.len().saturating_sub(MOST_LINES) });
        if let Some(target) = target {
            side["target"] = json!(target);
        }
        side
    };
    let sides = |hunk: &git::Hunk| {
        let mut sides = Vec::new();
        if !merged.is_empty() {
            sides.push(side(&merged, &hunk.ours, &targets[0]));
        }
        sides.push(side(theirs, &hunk.theirs, &targets[1]));
        sides
    };
    let hunks = git::hunks(&content);
    let (first, last) = match (hunks.first(), hunks.last()) {
        (Some(first), Some(last)) => (first.lines[0], last.lines[1]),
        _ => (0, 0),
    };
    let places: Vec<Place> = hunks
        .iter()
        .map(|hunk| Place {
            lines: hunk.lines,
            sides: sides(hunk),
        })
        .collect();
    let result = |id: &String| Some(run.agent(id)?.result.as_ref()?.commit.clone());
    // The version of one agent is its own copy, that of several what is merged of them.
    let ours = match merged.as_slice() {
        [one] => result(one),
        _ => None,
    };
    let commits = vec![
        ours.unwrap_or_else(|| so_far.to_owned()),
        result(&current_id).unwrap_or_default(),
    ];
    let mut agents = merged.clone();
    agents.push(current_id.clone());
    Conflict {
        path: path.to_owned(),
        lines: [first, last],
        agents,
        choice: Value::Null,
        by: None,
        // A file one side deleted has no place: its sides are named without lines.
        sides: places
            .first()
            .map_or_else(|| sides(&git::Hunk::default()), |p| p.sides.clone()),
        rules: git::rules(&content).saturating_sub(places.len()),
        places,
        step: run.agents[current].letter.clone(),
        resolved: false,
        asked: None,
        decided: None,
        symbol: versions::function_of(dir, &run.base.commit, &commits, path),
        commits,
        queued: None,
    }
}

/// Whether the merged tree is there and was not verified yet.
fn merge_check_due(run: &Run) -> bool {
    run.verify.is_some()
        && run.merge.commit.is_some()
        && run.merge.state == "merged"
        && run.verification.is_none()
        && !run.agents.iter().any(Agent::in_merge)
}

/// Verifies the merged tree once it is merged (section 14.4).
fn start_merge_check(state: &Arc<State>, run: &Run) {
    let (Some(command), Some(commit)) = (run.verify.clone(), run.merge.commit.clone()) else {
        return;
    };
    if !merge_check_due(run) {
        return;
    }
    let run_id = run.id.clone();
    verify_in_background(
        state,
        &format!("verify/{run_id}/merge/{commit}"),
        command,
        merge_dir(state, run),
        move |journal, command, outcome| {
            merged_verified(journal, &run_id, &commit, command, outcome)
        },
    );
}

fn merged_verified(
    journal: &Shared,
    run_id: &str,
    commit: &str,
    command: &str,
    outcome: &verify::Outcome,
) -> ApiResult<()> {
    let now = now_ms();
    let mut run = load(journal, run_id)?;
    if model::is_final(&run.state)
        || run.applying
        || run.merge.commit.as_deref() != Some(commit)
        || run.verification.is_some()
        || run.verify.as_deref() != Some(command)
    {
        return Ok(());
    }
    let sentence = text::merged_verify(
        command,
        outcome.passed,
        outcome.exit_code.map(i64::from),
        (outcome.tests_passed, outcome.tests_failed),
    );
    run.push(
        "verification.recorded",
        json!({ "passed": outcome.passed, "command": command, "exitCode": outcome.exit_code,
                "testsPassed": outcome.tests_passed, "testsFailed": outcome.tests_failed,
                "commit": commit, "text": said(sentence) }),
    );
    run.verification = Some(Verification {
        passed: outcome.passed,
        command: command.to_owned(),
        exit_code: outcome.exit_code,
        output: outcome.output.clone(),
        at: now,
        tests_passed: outcome.tests_passed,
        tests_failed: outcome.tests_failed,
        commit: commit.to_owned(),
    });
    save(journal, &mut run, now)
}

/// Looks whether the folder moved since the base (section 14.5), 2 s after the last look ended.
fn start_stale_check(state: &Arc<State>, run: &Run) {
    if run.base.commit.is_empty() {
        return;
    }
    let due = state
        .checked
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&run.id)
        .is_none_or(|c| c.at.elapsed() >= STALE_EVERY);
    if due {
        let run_id = run.id.clone();
        in_background(
            state,
            &format!("stale/{}", run.id),
            move |state, journal| check_stale(state, journal, &run_id),
        );
    }
}

/// Compares the folder with the base. A folder that git says is as it was at the last comparison
/// gives the answer of that one: a Run that goes on for hours over a folder nobody touches costs two
/// small processes a look, `git status` and `git ls-files -v`. An answer is kept for a look only when
/// the folder looks the same after the comparison as before it.
fn check_stale(state: &State, journal: &Shared, run_id: &str) -> ApiResult<()> {
    let run = load(journal, run_id)?;
    let repo = repo_of(journal, &run)?;
    let checked = || state.checked.lock().unwrap_or_else(PoisonError::into_inner);
    let files = merged_files(state, &repo, &run);
    let written = files.iter().flat_map(|files| files.iter());
    let names = folder::names_of(&repo, written.map(|file| file.path.as_str()));
    // Before the comparison, and once more after it: what is saved while that is made is in the
    // answer and in no look before it.
    let look = files
        .as_ref()
        .ok()
        .and_then(|files| folder::seen(&names, files).ok());
    let known = checked()
        .get(run_id)
        .filter(|c| look.is_some() && c.look == look)
        .map(|c| c.moved.clone());
    let compared = files.and_then(|files| {
        if let Some(moved) = known {
            return Ok((moved, true));
        }
        let now = folder::now_at(&names, &files);
        let there = folder::in_the_way(&repo, &files, &now)?;
        let moved = folder::moved(&repo, &run, &there)?;
        // A folder that was changed meanwhile and looks as before again later would have this answer
        // for ever.
        let stood = folder::seen(&names, &files).ok() == look;
        let lasts = stood && folder::lasts(&now, moved.as_ref());
        Ok((moved, lasts))
    });
    // After a failure the next pass compares again.
    let (found, lasts) = match compared {
        Ok((moved, lasts)) => (Some(moved), lasts),
        Err(_) => (None, false),
    };
    checked().insert(
        run_id.to_owned(),
        Checked {
            at: Instant::now(),
            look: look.filter(|_| lasts),
            moved: found.clone().flatten(),
        },
    );
    let Some(found) = found else {
        return Ok(());
    };
    let _guard = state.lock();
    let mut run = load(journal, run_id)?;
    // The files an approval writes are the Run's own.
    if model::is_final(&run.state) || run.applying {
        return Ok(());
    }
    if model::set_stale(run_id, found) {
        // What the Run page shows changed.
        save(journal, &mut run, now_ms())?;
    }
    Ok(())
}

/// Why LEMON ends the sessions of a final Run itself: the `reason` of their `stop` events
/// (docs/extension.md section 7.1), so that no `Stopped by you` fact is told of them.
fn ended_reason(run: &Run) -> &'static str {
    match (run.state.as_str(), run.disposition.as_deref()) {
        ("approved", _) | (_, Some("approved")) => "run-applied",
        ("rejected", _) | (_, Some("rejected")) => "run-rejected",
        ("cancelled" | "cancelling", _) | (_, Some("cancelled")) => "run-cancelled",
        ("superseded", _) | (_, Some("superseded")) => "run-superseded",
        _ => "run-removed",
    }
}

/// A final Run: its agents' sessions are stopped, and the next pass removes its worktrees and
/// branches (`sweep`).
pub(super) fn finish(state: &State, journal: &Shared, run: &Run) {
    if let Some(driven) = state.driven.get() {
        let mut sessions: Vec<i64> = Vec::new();
        for agent in &run.agents {
            for attempt in agent.history.iter().chain(std::iter::once(&agent.attempt)) {
                if let Some(s) = attempt.session
                    && !sessions.contains(&s)
                {
                    sessions.push(s);
                }
            }
        }
        for session in sessions {
            let running = facts(journal, session, i64::MAX)
                .ok()
                .flatten()
                .is_some_and(|f| alive(&f.process) && f.process != "stopping");
            if running {
                let _ = driven.call(
                    journal,
                    "session.stop",
                    &json!({ "session": session, "change": format!("{}-end-{session}", run.id),
                             "reason": ended_reason(run) }),
                );
            }
        }
    }
    *state.swept.lock().unwrap_or_else(PoisonError::into_inner) = None;
    *state.tidied.lock().unwrap_or_else(PoisonError::into_inner) = None;
    state.ring();
}

/// Every 2 s, and at once after a Run ended: removes the worktrees and branches of final Runs that
/// are still there, each Run in a job of its own.
fn sweep(state: &Arc<State>, journal: &Shared) {
    {
        let mut swept = state.swept.lock().unwrap_or_else(PoisonError::into_inner);
        if swept.is_some_and(|at| at.elapsed() < SWEEP_EVERY) {
            return;
        }
        *swept = Some(Instant::now());
    }
    tidy_approvals(state);
    let Ok(entries) = std::fs::read_dir(state.worktrees()) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("cr-") && removable(journal, &name).is_ok_and(|r| r.is_some()) {
            // The claim of the whole Run: no git works in one of its worktrees now, and none of
            // them is being made for a Run that is stored next.
            in_background(state, &name.clone(), move |state, journal| {
                if let Some(run) = removable(journal, &name)? {
                    remove_worktrees(state, journal, &name, run.as_ref());
                }
                Ok(())
            });
        }
    }
}

/// The Runs whose approvals left something in LEMON's temporary folder (`kept`).
fn approvals_left(state: &State) -> BTreeSet<String> {
    let entries = std::fs::read_dir(state.tmp()).into_iter().flatten();
    entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let run = name.strip_prefix("apply-")?.split('.').next()?;
            Some(run.to_owned())
        })
        .collect()
}

/// Removes what ended approvals kept (section 14.5): the copies nobody needs, and of those in
/// `apply-<run>.left/`, once the Run is over or gone, the ones that the folder or its last commit has.
/// The claim of the approvals: none begins or ends meanwhile.
fn tidy_approvals(state: &Arc<State>) {
    let last = *state.tidied.lock().unwrap_or_else(PoisonError::into_inner);
    if last.is_some_and(|at| at.elapsed() < TIDY_EVERY) || approvals_left(state).is_empty() {
        return;
    }
    in_background(state, "apply", |state, journal| {
        *state.tidied.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
        for id in approvals_left(state) {
            let run = journal.with(|j| model::load(j.db(), &id).map_err(internal))?;
            if run.as_ref().is_some_and(|run| run.applying) {
                continue;
            }
            let dir = super::apply::kept_dir(state, &id);
            let repo = run.as_ref().and_then(|run| repo_of(journal, run).ok());
            let repo = repo.or_else(|| kept::repo_of(&dir));
            let has = |name: &str, bytes: &[u8]| {
                repo.as_deref().is_some_and(|repo| {
                    files::read_held(&repo.join(name), SHORT)
                        .is_ok_and(|now| now.bytes() == Some(bytes))
                        || git::last_committed(repo, name).as_deref() == Some(bytes)
                })
            };
            match &run {
                Some(_) => kept::forget(&dir, SHORT),
                None => kept::rescue(&dir, SHORT, has),
            }
            if run.is_none_or(|run| model::is_final(&run.state)) {
                kept::tidy(&dir, has);
            }
        }
        Ok(())
    });
}

/// Whether the worktrees of `id` can go: `Some` with the Run when it is final and with `None` when
/// there is no such Run. One that a newer Run goes on for keeps them until that has its results.
#[allow(clippy::option_option)]
fn removable(journal: &Shared, id: &str) -> ApiResult<Option<Option<Run>>> {
    journal.with(|j| {
        let Some(run) = model::load(j.db(), id).map_err(internal)? else {
            return Ok(Some(None));
        };
        if !model::is_final(&run.state) {
            return Ok(None);
        }
        // The rest of a result can be checked again before it was made: the first Run still has it then.
        let next = model::newest(j.db(), id).map_err(internal)?;
        let next = model::load(j.db(), &next).map_err(internal)?;
        let is_needed = next.is_some_and(|next| next.takes());
        Ok((!is_needed).then_some(Some(run)))
    })
}

fn remove_worktrees(state: &State, journal: &Shared, id: &str, run: Option<&Run>) {
    let folder = state.worktrees().join(id);
    if let Some(run) = run
        && let Ok(repo) = repo_of(journal, run)
    {
        let merge = merge_dir(state, run);
        let dirs: Vec<&Path> = run.agents.iter().map(|a| Path::new(&a.worktree)).collect();
        let branches: Vec<&str> = run.agents.iter().map(|a| a.branch.as_str()).collect();
        git::remove_worktrees(&repo, &dirs, &branches, Some(&merge));
    }
    let _ = std::fs::remove_dir_all(&folder);
}

/// Host start (`docs/runtime.md` section 8): running attempts become `lost` and their Run
/// `interrupted`; a cancelling Run becomes `cancelled` with `confirmedAt` null; nothing restarts
/// without a command; a pending approval is replayed (section 14.5). An attempt whose worktree was
/// still being made, or whose result was being re-applied, was queued and is lost as well: its
/// retry does that again. What an approval left out is made by git alone, and that goes on; only its
/// checks wait for a command. The worktrees of final Runs are left to the sweep.
pub fn recover(state: &State, journal: &Shared) {
    let _guard = state.lock_to_recover();
    let now = now_ms();
    let ids = journal
        .with(|j| model::open_runs(j.db()).map_err(internal))
        .unwrap_or_default();
    let mut ids = VecDeque::from(ids);
    while let Some(id) = ids.pop_front() {
        let Ok(mut run) = load(journal, &id) else {
            continue;
        };
        if run.applying {
            super::apply::replay(state, journal, &mut run, now);
            // The Run of what the approval left out was made with it.
            ids.extend(run.successor);
            continue;
        }
        let mut lost = Vec::new();
        for i in 0..run.agents.len() {
            let attempt_state = run.agents[i].attempt.state.clone();
            let queued_lost =
                attempt_state == "queued" && !run.hold && !run.has_part(&run.agents[i]);
            if attempt_state == "stopping" {
                end_attempt(&mut run, i, "cancelled", Value::Null, now);
                after_stop(&mut run, i);
            } else if matches!(attempt_state.as_str(), "running" | "paused" | "verifying")
                || queued_lost
            {
                let number = run.agents[i].attempt.number;
                let agent_id = run.agents[i].id.clone();
                let agent = &mut run.agents[i];
                agent.attempt.state = "lost".to_owned();
                agent.attempt.ended = Some(now);
                agent.attempt.exit = json!({ "error": said(text::attempt_lost(number)) });
                let of_merge = agent.attempt.is_of_merge();
                if of_merge {
                    let why = agent.attempt.reason.why.clone();
                    after_failure(&mut run, i, &why);
                } else {
                    agent.state = "lost".to_owned();
                }
                run.push(
                    "attempt.lost",
                    json!({ "agent": agent_id, "number": number }),
                );
                // In the app the request about the file is there again, or what the repair was to
                // solve: an answer or `Try again` goes on from there.
                if !(run.window && of_merge) {
                    lost.push(agent_id);
                }
            }
        }
        // No agent starts by itself after a host start, not even at what it was asked before.
        reopen_queued(&mut run, None);
        let is_made = |a: &Agent| matches!(a.state.as_str(), "queued" | "done");
        let makes_rest = run.stands_in().is_some() && run.agents.iter().all(is_made);
        let is_to_check = (run.merge.state == "merged" || makes_rest)
            && run.verification.is_none()
            && !run.unchecked();
        if run.cancel_at.is_some() {
            run.unconfirmed = true;
        } else if !lost.is_empty() || is_to_check {
            run.interrupted = true;
            run.push("run.interrupted", json!({ "lost": lost }));
        }
        if let Err(e) = save(journal, &mut run, now) {
            log(&e.message);
        }
    }
}

fn run_view(run: &Run) -> Value {
    model::view(run)
}

/// `coderun.pause`: `hold`; running agents are paused and the Run settles `pausing`, then
/// `paused`.
pub fn pause(state: &State, journal: &Shared, id: &str, now: i64) -> ApiResult<Value> {
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    final_refusal(&run)?;
    if !run.hold {
        let driven = state.driven()?;
        run.hold = true;
        run.push("run.hold", json!({ "hold": true }));
        let mark = run.last_event + 1;
        for agent in run.agents.iter_mut() {
            if agent.attempt.state != "running" {
                continue;
            }
            let Some(session) = agent.attempt.session else {
                continue;
            };
            let change = format!(
                "{}-{}-{}-p{mark}",
                run.id, agent.letter, agent.attempt.number
            );
            if driven
                .call(
                    journal,
                    "session.pause",
                    &json!({ "session": session, "change": change }),
                )
                .is_ok()
            {
                agent.attempt.reason.paused_by_run = true;
            }
        }
        save(journal, &mut run, now)?;
    }
    Ok(run_view(&run))
}

/// Continues agent `i`'s session, which `coderun.pause` paused: `session.continue`, or
/// `session.resume` for one that ended meanwhile (section 7.1). One that is still on its way to
/// the pause continues once it is there (`watch`). An agent that cannot go on fails and says why.
fn go_on(journal: &Shared, driven: &dyn Driven, run: &mut Run, i: usize, now: i64) {
    let mark = run.last_event + 1;
    let agent = &mut run.agents[i];
    agent.attempt.reason.paused_by_run = false;
    let Some(session) = agent.attempt.session else {
        return;
    };
    let call = |method: &str, step: &str| {
        let change = format!(
            "{}-{}-{}-{step}{mark}",
            run.id, agent.letter, agent.attempt.number
        );
        let params = json!({ "session": session, "change": change });
        driven.call(journal, method, &params)
    };
    let Err(mut refused) = call("session.continue", "r") else {
        return;
    };
    let state = facts(journal, session, i64::MAX)
        .ok()
        .flatten()
        .map_or_else(String::new, |f| f.process);
    if state == "pausing" {
        agent.attempt.reason.paused_by_run = true;
        return;
    }
    if !alive(&state) {
        match call("session.resume", "s") {
            Ok(_) => return,
            Err(e) => refused = e,
        }
    } else if state != "paused" {
        // The person continued it already.
        return;
    }
    let error = said(text::continue_failed(&agent.tool, &refused));
    let why = agent.attempt.reason.why.clone();
    end_attempt(run, i, "failed", json!({ "error": error }), now);
    after_failure(run, i, &why);
}

/// `coderun.resume`: ends the hold and continues what the Run paused; an interrupted Run is no
/// longer interrupted (its lost agents still need `coderun.retry`).
pub fn resume(state: &State, journal: &Shared, id: &str, now: i64) -> ApiResult<Value> {
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    final_refusal(&run)?;
    let driven = state.driven()?;
    if run.interrupted {
        run.interrupted = false;
        run.push("run.interrupted", json!({ "interrupted": false }));
    }
    if run.hold {
        run.hold = false;
        run.push("run.hold", json!({ "hold": false }));
    }
    for i in 0..run.agents.len() {
        if run.agents[i].attempt.reason.paused_by_run {
            go_on(journal, driven.as_ref(), &mut run, i, now);
        }
        if run.agents[i].attempt.state == "paused" {
            run.agents[i].attempt.state = "running".to_owned();
        }
    }
    // A held Run's queued agents start in the background pass, as at `coderun.start`.
    save(journal, &mut run, now)?;
    Ok(run_view(&run))
}

/// Stops agent `i`'s running attempt. `reason` is null when the person stopped this agent
/// (`coderun.cancel { agent }`, the card's `Stop`), else why LEMON ends its session (section
/// 7.1).
fn stop_attempt(
    journal: &Shared,
    driven: &dyn Driven,
    run: &mut Run,
    i: usize,
    now: i64,
    reason: Option<&str>,
) {
    match run.agents[i].attempt.state.as_str() {
        "queued" | "verifying" => {
            end_attempt(run, i, "cancelled", Value::Null, now);
            after_stop(run, i);
        }
        "running" | "paused" => {
            let agent = &run.agents[i];
            let stopped = agent.attempt.session.map(|session| {
                let mut params = json!({ "session": session, "change": format!("{}-{}-{}-stop",
                                         run.id, agent.letter, agent.attempt.number) });
                if let Some(reason) = reason {
                    params["reason"] = json!(reason);
                }
                driven.call(journal, "session.stop", &params)
            });
            match stopped {
                Some(Ok(_)) => {
                    let agent = &mut run.agents[i];
                    agent.attempt.state = "stopping".to_owned();
                    agent.attempt.reason.stop_at = Some(now);
                }
                _ => {
                    end_attempt(run, i, "cancelled", Value::Null, now);
                    after_stop(run, i);
                }
            }
        }
        _ => {}
    }
}

/// `coderun.cancel { agent? }` (`docs/runtime.md` sections 4 and 5): `cancelling` while a process
/// runs, then `cancelled` with `confirmedAt`; one agent's cancel blocks the Run with
/// `missingCounterpart`.
pub fn cancel(
    state: &State,
    journal: &Shared,
    id: &str,
    agent: Option<&str>,
    now: i64,
) -> ApiResult<Value> {
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    if run.cancel_at.is_some() {
        return Ok(run_view(&run));
    }
    final_refusal(&run)?;
    let driven = state.driven()?;
    match agent {
        None => {
            run.cancel_at = Some(now);
            run.push(
                "run.cancelRequested",
                json!({ "agent": null, "text": said(text::cancelled()) }),
            );
            for i in 0..run.agents.len() {
                stop_attempt(journal, &*driven, &mut run, i, now, Some("run-cancelled"));
            }
        }
        Some(agent) => {
            let i = agent_index(&run, agent)?;
            if run.agents[i].state != "cancelled" {
                // In the app only the merge or the repair stops, and what the agent was to merge next.
                let in_merge = run.window && run.agents[i].in_merge();
                run.push("run.cancelRequested", json!({ "agent": agent }));
                if in_merge {
                    reopen_queued(&mut run, Some(agent));
                }
                stop_attempt(journal, &*driven, &mut run, i, now, None);
                if !run.agents[i].attempt.is_active() && !in_merge {
                    run.agents[i].state = "cancelled".to_owned();
                }
            }
        }
    }
    save(journal, &mut run, now)?;
    if model::is_final(&run.state) {
        finish(state, journal, &run);
    }
    Ok(run_view(&run))
}

/// Stops a Run that works and keeps what its agents did, for `app.stop` (docs/desktop.md section
/// 12.10). It is interrupted as after a host start: nothing goes on without a command
/// (`coderun.resume`, `coderun.retry`), and the copies stay until the person discards the Run. One
/// that is being applied or cancelled ends by itself, and one that waits to be applied has nothing
/// to stop. No agent works while git makes what an approval left out: only its checks stop.
pub fn interrupt(state: &State, journal: &Shared, id: &str, now: i64) -> ApiResult<()> {
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    let works = matches!(
        run.state.as_str(),
        "running" | "pausing" | "paused" | "blocked"
    );
    let makes_rest = run.stands_in().is_some() && run.unchecked();
    if !works || run.applying || run.cancel_at.is_some() || makes_rest {
        return Ok(());
    }
    let driven = state.driven()?;
    reopen_queued(&mut run, None);
    for i in 0..run.agents.len() {
        let agent = &run.agents[i];
        if !(agent.attempt.to_prepare() && run.has_part(agent)) {
            stop_attempt(journal, &*driven, &mut run, i, now, None);
        }
    }
    run.interrupted = true;
    run.push("run.interrupted", json!({ "lost": [] }));
    save(journal, &mut run, now)
}

/// The agent that goes on when a retry names none: the first whose own work is not done, else for
/// the merged result the one that began first (docs/desktop.md section 12.10).
fn to_retry(run: &Run) -> Option<usize> {
    let failed = |a: &Agent| matches!(a.state.as_str(), "failed" | "lost" | "cancelled");
    run.agents.iter().position(failed).or_else(|| {
        let first = first_to_begin(run)?;
        run.agents.iter().position(|a| a.id == first.id)
    })
}

/// `coderun.retry { agent }`: a new attempt of a failed, lost or stopped agent in its worktree,
/// which is made first when it never was (and a recheck's result re-applied, not the agent run);
/// on a Run whose merge git failed, the merge is made again;
/// on a Run blocked `verifyFailed`, the agent fixes the merged tree (section 14.4).
pub fn retry(
    state: &State,
    journal: &Shared,
    id: &str,
    agent: Option<&str>,
    now: i64,
) -> ApiResult<Value> {
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    final_refusal(&run)?;
    if run.cancel_at.is_some() {
        return Err(refused(coded!(
            "run.refused.cancelling",
            json!({}),
            "This task is being cancelled."
        )));
    }
    let driven = state.driven()?;
    let i = match agent {
        Some(agent) => agent_index(&run, agent)?,
        None => to_retry(&run).ok_or_else(|| invalid("Say which agent goes on."))?,
    };
    let done = run.agents[i].state == "done" && !run.agents[i].attempt.is_active();
    let verify_failed =
        run.merge.state == "merged" && run.verification.as_ref().is_some_and(|v| !v.passed) && done;
    if done && run.merge.error.is_some() {
        // Nothing is wrong with the agent's work: the merge is made again.
        discard_merge(&mut run, "retry");
    } else if verify_failed {
        let verification = run.verification.clone().unwrap_or_else(|| Verification {
            passed: false,
            command: String::new(),
            exit_code: None,
            output: String::new(),
            at: now,
            tests_passed: None,
            tests_failed: None,
            commit: String::new(),
        });
        let dir = merge_dir(state, &run);
        let agent = &mut run.agents[i];
        let carried = agent.attempt.reason.clone();
        agent.next_attempt(Reason {
            why: "fix".to_owned(),
            cwd: slashes(&dir),
            text: Some(text::fix_prompt(
                &verification.command,
                verification.exit_code.map(i64::from),
                &verification.output,
            )),
            tools: carried.tools,
            effort: carried.effort,
            ..Reason::default()
        });
        agent.state = "fixing".to_owned();
        let (aid, number) = (agent.id.clone(), agent.attempt.number);
        run.push(
            "attempt.retry",
            json!({ "agent": aid, "number": number, "reason": "fix" }),
        );
        run.push("attempt.queued", json!({ "agent": aid, "number": number }));
    } else if matches!(
        run.agents[i].state.as_str(),
        "failed" | "lost" | "cancelled"
    ) && !run.agents[i].attempt.is_active()
    {
        // The new conversation knows nothing of the attempts before it: it is told what failed.
        let failed = run.agents[i]
            .attempt
            .exit
            .get("verify")
            .filter(|_| run.window);
        let failed = failed.map(|verify| {
            text::retry_prompt(
                verify["command"].as_str().unwrap_or(""),
                verify["exitCode"].as_i64(),
                verify["output"].as_str().unwrap_or(""),
            )
        });
        let agent = &mut run.agents[i];
        let carried = agent.attempt.reason.clone();
        let seen = own_seen(agent);
        let again = carried.prepare && carried.why == "recheck";
        agent.next_attempt(Reason {
            why: if again { "recheck" } else { "command" }.to_owned(),
            text: failed,
            cwd: agent.worktree.clone(),
            seen,
            tools: carried.tools,
            effort: carried.effort,
            prepare: carried.prepare,
            pick: carried.pick.filter(|_| again),
            ..Reason::default()
        });
        if !again && carried.why == "recheck" {
            // The result did not fit and is made anew: what was said of it is not said of the next.
            for attempt in &mut agent.history {
                attempt.reason.report = None;
            }
        }
        agent.state = "queued".to_owned();
        let (aid, number) = (agent.id.clone(), agent.attempt.number);
        run.push(
            "attempt.retry",
            json!({ "agent": aid, "number": number, "reason": "command" }),
        );
        run.push("attempt.queued", json!({ "agent": aid, "number": number }));
        if run.interrupted && !run.agents.iter().any(|a| a.state == "lost") {
            run.interrupted = false;
            run.push("run.interrupted", json!({ "interrupted": false }));
        }
    } else {
        return Err(refused(coded!(
            "run.refused.notRetryable",
            json!({}),
            "Only a failed, lost or stopped agent can be retried. Message a working or done agent instead."
        )));
    }
    if !run.hold {
        launch(journal, &*driven, &mut run, now);
    }
    save(journal, &mut run, now)?;
    Ok(run_view(&run))
}

/// `coderun.markDone { agent }`: the person says the agent's turn is done (section 14.4).
pub fn mark_done(state: &State, journal: &Shared, id: &str, agent: &str) -> ApiResult<Value> {
    let run = load(journal, id)?;
    final_refusal(&run)?;
    let i = agent_index(&run, agent)?;
    if !matches!(run.agents[i].attempt.state.as_str(), "running" | "paused") {
        return Err(refused(not_working()));
    }
    let number = run.agents[i].attempt.number;
    // Waits for the pass when it ends this turn right now.
    let _worktree = state.claims.take(&turn_claim(&run, i));
    if let Some(run) = finish_turn(state, journal, id, agent, number, None)? {
        return Ok(run_view(&run));
    }
    let run = load(journal, id)?;
    final_refusal(&run)?;
    let attempt = &run.agents[agent_index(&run, agent)?].attempt;
    if attempt.number == number && matches!(attempt.state.as_str(), "verifying" | "succeeded") {
        return Ok(run_view(&run));
    }
    Err(refused(not_working()))
}

/// `coderun.assign { agent, tool, model? }`: another tool or model for an agent that is not
/// working; it starts again in its worktree.
pub fn assign(state: &State, journal: &Shared, p: &AssignParams, now: i64) -> ApiResult<Value> {
    valid_tool(&p.tool)?;
    valid_text(p.model.as_deref(), "model", 200)?;
    let _guard = state.lock();
    let mut run = load(journal, &p.run)?;
    final_refusal(&run)?;
    let driven = state.driven()?;
    let i = agent_index(&run, &p.agent)?;
    if run.agents[i].attempt.is_active() {
        return Err(refused(coded!(
            "run.refused.stopFirst",
            json!({}),
            "Stop the agent before you give its work to another tool."
        )));
    }
    {
        let agent = &mut run.agents[i];
        agent.tool.clone_from(&p.tool);
        agent.model = p.model.clone().filter(|m| !m.trim().is_empty());
    }
    let data = json!({ "agent": p.agent, "tool": p.tool, "model": run.agents[i].model });
    run.push("agent.assigned", data);
    if run.agents[i].attempt.state != "queued" {
        let agent = &mut run.agents[i];
        let carried = agent.attempt.reason.clone();
        agent.next_attempt(Reason {
            why: "command".to_owned(),
            cwd: agent.worktree.clone(),
            tools: carried.tools,
            effort: carried.effort,
            prepare: carried.prepare,
            ..Reason::default()
        });
        // What another tool said of its version is not said of this one's.
        for attempt in &mut agent.history {
            attempt.reason.report = None;
        }
        agent.session = None;
        agent.state = "queued".to_owned();
        let (aid, number) = (agent.id.clone(), agent.attempt.number);
        run.push("attempt.queued", json!({ "agent": aid, "number": number }));
        discard_merge(&mut run, "assign");
    }
    if !run.hold && run.cancel_at.is_none() {
        launch(journal, &*driven, &mut run, now);
    }
    save(journal, &mut run, now)?;
    Ok(run_view(&run))
}

/// The open conflict of `path` in the merge's current step.
fn open_conflict(run: &Run, path: &str) -> ApiResult<usize> {
    final_refusal(run)?;
    if !matches!(run.merge.state.as_str(), "conflict" | "resolving") {
        return Err(refused(coded!(
            "run.refused.noConflict",
            json!({}),
            "This task has no conflict to resolve."
        )));
    }
    let step = run.merge.current.clone().unwrap_or_default();
    run.merge
        .conflicts
        .iter()
        .position(|c| c.path == path && c.step == step && !c.resolved)
        .ok_or_else(|| {
            refused(coded!(
                "run.refused.noOpenConflict",
                json!({ "path": path }),
                format!("{path} has no open conflict in this task.")
            ))
        })
}

fn not_working() -> Coded {
    coded!(
        "run.refused.notWorking",
        json!({}),
        "That agent is not working now."
    )
}

/// `coderun.resolve { path, choice, agent? }` (section 14.4). The choice itself is carried out
/// here; the merge goes on in the background pass once every conflict is resolved.
pub fn resolve(state: &State, journal: &Shared, p: &ResolveParams, now: i64) -> ApiResult<Value> {
    // What cannot be done is refused before anything waits.
    let run = load(journal, &p.run)?;
    let index = open_conflict(&run, &p.path)?;
    valid_text(p.words.as_deref(), "words", MAX_TASK)?;
    if p.words.is_some() && p.choice != json!("agent-merge") {
        return Err(invalid("Only an agent that merges takes words."));
    }
    match &p.choice {
        Value::Object(map) => {
            let chosen = map
                .get("agent")
                .and_then(Value::as_str)
                .filter(|_| map.len() == 1)
                .ok_or_else(|| {
                    invalid("choice must be { agent }, \"editor\" or \"agent-merge\".")
                })?;
            if !run.merge.conflicts[index]
                .agents
                .iter()
                .any(|a| a == chosen)
            {
                return Err(invalid("That agent did not change this file."));
            }
            choose_side(state, journal, p, chosen, now)
        }
        Value::String(choice) if choice == "editor" => {
            if !run.merge.conflicts[index].has_lines() {
                return Err(refused(coded!(
                    "run.refused.nothingToEdit",
                    json!({ "path": p.path }),
                    format!(
                        "{} has no conflicting line to edit: use one of the versions, or let an agent merge them.",
                        p.path
                    )
                )));
            }
            let _guard = state.lock();
            let mut run = load(journal, &p.run)?;
            let index = open_conflict(&run, &p.path)?;
            run.merge.conflicts[index].choice = json!("editor");
            run.merge.conflicts[index].by = None;
            // A new choice tries again what failed.
            run.merge.error = None;
            goes_on(&mut run);
            update_merge_state(&mut run);
            save(journal, &mut run, now)?;
            Ok(run_view(&run))
        }
        Value::String(choice) if choice == "agent-merge" => {
            let by = match &p.agent {
                Some(agent) => agent.clone(),
                None => first_to_begin(&run)
                    .map(|agent| agent.id.clone())
                    .ok_or_else(|| invalid("Say which agent merges both versions."))?,
            };
            ask_to_merge(state, journal, p, &run, index, &by, now)
        }
        _ => Err(invalid(
            "choice must be { agent }, \"editor\" or \"agent-merge\".",
        )),
    }
}

/// The agent that began first (docs/desktop.md section 7.14): the first letter of those that began
/// at one moment.
fn first_to_begin(run: &Run) -> Option<&Agent> {
    let began = |agent: &&Agent| agent.attempts().find_map(|a| a.started).unwrap_or(i64::MAX);
    run.agents.iter().min_by_key(began)
}

/// In the app a choice goes on with a Run that was interrupted while it waited for the choice: every
/// agent's work is done, so there is nothing else to say for it.
fn goes_on(run: &mut Run) {
    if run.window && run.interrupted && run.all_passed() {
        run.interrupted = false;
        run.push("run.interrupted", json!({ "interrupted": false }));
    }
}

/// `choice: { agent }`: one agent's side of the conflict, staged in the merge worktree.
fn choose_side(
    state: &State,
    journal: &Shared,
    p: &ResolveParams,
    chosen: &str,
    now: i64,
) -> ApiResult<Value> {
    let run = load(journal, &p.run)?;
    let _worktree = state.claims.take(&merge_claim(&run));
    let run = load(journal, &p.run)?;
    open_conflict(&run, &p.path)?;
    let step = run.merge.current.clone();
    let theirs = run
        .agents
        .iter()
        .any(|a| a.id == chosen && Some(&a.letter) == step.as_ref());
    git::resolve_side(&merge_dir(state, &run), &state.tmp(), &p.path, !theirs).map_err(|e| {
        log(&e);
        refused(coded!(
            "run.refused.sideUnread",
            json!({ "path": p.path }),
            format!(
                "LEMON could not take that version of {}. Details are in host.log.",
                p.path
            )
        ))
    })?;
    let _guard = state.lock();
    let mut run = load(journal, &p.run)?;
    let index = open_conflict(&run, &p.path)?;
    let label = run
        .agent(chosen)
        .map(Agent::tool_label)
        .unwrap_or("the agent");
    let sentence = text::chose(&p.path, label);
    let conflict = &mut run.merge.conflicts[index];
    conflict.choice = json!({ "agent": chosen });
    conflict.resolved = true;
    run.merge.error = None;
    goes_on(&mut run);
    run.push(
        "conflict.resolved",
        json!({ "path": p.path, "choice": { "agent": chosen }, "text": said(sentence) }),
    );
    update_merge_state(&mut run);
    save(journal, &mut run, now)?;
    Ok(run_view(&run))
}

/// `choice: "agent-merge"`: a new attempt of `by` in the merge worktree, told both versions and the
/// person's words. In the app one that merges another file still takes this one after it: the next
/// file is asked about at once (docs/desktop.md section 7.14).
fn ask_to_merge(
    state: &State,
    journal: &Shared,
    p: &ResolveParams,
    run: &Run,
    index: usize,
    by: &str,
    now: i64,
) -> ApiResult<Value> {
    let free = |run: &Run| -> ApiResult<usize> {
        let i = agent_index(run, by)?;
        let agent = &run.agents[i];
        if agent.attempt.is_active() && !(run.window && agent.state == "merging") {
            return Err(refused(coded!(
                "run.refused.working",
                json!({}),
                "That agent is working now. Choose another agent, or wait until it is done."
            )));
        }
        Ok(i)
    };
    free(run)?;
    let driven = state.driven()?;
    let repo = repo_of(journal, run)?;
    let agents: Vec<(&Agent, &AgentResult)> = run.merge.conflicts[index]
        .agents
        .iter()
        .filter_map(|id| run.agent(id))
        .filter_map(|a| a.result.as_ref().map(|r| (a, r)))
        .collect();
    // One git process per side, at the same time.
    let sides: Vec<(String, String)> = thread::scope(|s| {
        let work: Vec<_> = agents
            .iter()
            .map(|(agent, result)| {
                let (repo, base) = (&repo, &run.base.commit);
                let diff =
                    s.spawn(move || git::diff_text(repo, base, &result.commit, &p.path, 4000));
                let name = format!("{} (worktree {})", agent.tool_label(), agent.letter);
                (name, diff)
            })
            .collect();
        work.into_iter()
            .map(|(name, diff)| (name, diff.join().unwrap_or_default()))
            .collect()
    });
    let mut tests: Vec<String> = Vec::new();
    for change in agents.iter().flat_map(|(_, result)| &result.changes) {
        if change.path.to_ascii_lowercase().contains("test") && !tests.contains(&change.path) {
            tests.push(change.path.clone());
        }
    }
    let lines = run.merge.conflicts[index].has_lines();
    let prompt = text::merge_prompt(&p.path, lines, &sides, &tests, p.words.as_deref());

    let _guard = state.lock();
    let mut run = load(journal, &p.run)?;
    let index = open_conflict(&run, &p.path)?;
    let i = free(&run)?;
    let label = run.agents[i].tool_label().to_owned();
    let conflict = &mut run.merge.conflicts[index];
    conflict.choice = json!("agent-merge");
    conflict.by = Some(by.to_owned());
    conflict.queued = Some(prompt);
    run.merge.error = None;
    goes_on(&mut run);
    begin_queued(state, &mut run);
    run.push(
        "conflict.resolved",
        json!({ "path": p.path, "choice": "agent-merge", "agent": by, "pending": true,
                "text": said(text::asked_merge(&p.path, &label)) }),
    );
    update_merge_state(&mut run);
    launch(journal, &*driven, &mut run, now);
    update_merge_state(&mut run);
    save(journal, &mut run, now)?;
    Ok(run_view(&run))
}

/// Starts the merges that wait for an agent which has nothing else to do now: one after the other.
fn begin_queued(state: &State, run: &mut Run) {
    if !run.merge.is_stopped() {
        return;
    }
    let step = run.merge.current.clone().unwrap_or_default();
    for index in 0..run.merge.conflicts.len() {
        let conflict = &run.merge.conflicts[index];
        if conflict.step != step || conflict.resolved || conflict.queued.is_none() {
            continue;
        }
        let by = |a: &Agent| Some(&a.id) == conflict.by.as_ref();
        let Some(i) = run.agents.iter().position(by) else {
            continue;
        };
        let attempt = &run.agents[i].attempt;
        if attempt.is_active() || attempt.state == "queued" {
            continue;
        }
        let path = conflict.path.clone();
        let text = run.merge.conflicts[index].queued.take();
        let cwd = slashes(&merge_dir(state, run));
        let agent = &mut run.agents[i];
        let carried = agent.attempt.reason.clone();
        agent.next_attempt(Reason {
            why: "merge".to_owned(),
            cwd,
            path: Some(path),
            text,
            tools: carried.tools,
            effort: carried.effort,
            ..Reason::default()
        });
        agent.state = "merging".to_owned();
        let (aid, number) = (agent.id.clone(), agent.attempt.number);
        run.push(
            "attempt.queued",
            json!({ "agent": aid, "number": number, "why": "merge" }),
        );
    }
}

/// Asks again about the files that wait for an agent, those of `by` or all: it will not come to them.
fn reopen_queued(run: &mut Run, by: Option<&str>) {
    for conflict in &mut run.merge.conflicts {
        let its = by.is_none_or(|by| conflict.by.as_deref() == Some(by));
        if conflict.queued.is_some() && !conflict.resolved && its {
            conflict.reopen();
        }
    }
    update_merge_state(run);
}

/// `coderun.setVerify { verify }`: the command for this Run; each done worktree and the merged
/// tree are verified again with it. Of a rest the merged tree alone, which stays as it is.
pub fn set_verify(
    state: &State,
    journal: &Shared,
    id: &str,
    command: &str,
    now: i64,
) -> ApiResult<Value> {
    let command = command.trim();
    if command.is_empty() || command.chars().count() > 2000 || command.contains('\n') {
        return Err(refused(verify_refusal()));
    }
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    final_refusal(&run)?;
    if run.verify.as_deref() != Some(command) {
        run.verify = Some(command.to_owned());
        if run.stands_in().is_some() && run.merge.state == "merged" {
            run.verification = None;
        } else {
            discard_merge(&mut run, "verify");
        }
        for i in 0..run.agents.len() {
            let is_checked = !run.has_part(&run.agents[i]);
            let agent = &mut run.agents[i];
            let is_done = agent.state == "done" && agent.result.is_some();
            if is_checked && is_done && !agent.attempt.is_active() {
                agent.verify = None;
                agent.attempt.state = "verifying".to_owned();
                agent.attempt.ended = None;
                agent.state = "verifying".to_owned();
            }
        }
        save(journal, &mut run, now)?;
    }
    Ok(run_view(&run))
}

/// `coderun.reject { reason? }`: final; running agents are stopped and the worktrees removed.
pub fn reject(
    state: &State,
    journal: &Shared,
    id: &str,
    reason: Option<&str>,
    now: i64,
) -> ApiResult<Value> {
    valid_text(reason, "reason", 2000)?;
    let _guard = state.lock();
    let mut run = load(journal, id)?;
    if run.disposition.as_deref() == Some("rejected") {
        return Ok(run_view(&run));
    }
    final_refusal(&run)?;
    let driven = state.driven.get().cloned();
    for i in 0..run.agents.len() {
        if let Some(driven) = &driven {
            stop_attempt(journal, &**driven, &mut run, i, now, Some("run-rejected"));
        }
        if run.agents[i].attempt.is_active() {
            end_attempt(&mut run, i, "cancelled", Value::Null, now);
            run.agents[i].state = "cancelled".to_owned();
        }
    }
    run.disposition = Some("rejected".to_owned());
    run.push(
        "run.rejected",
        json!({ "reason": reason, "text": said(text::rejected()) }),
    );
    save(journal, &mut run, now)?;
    finish(state, journal, &run);
    Ok(run_view(&run))
}

/// Whether the Run can be rechecked on a folder that `moved` since its base, or did not.
fn recheck_refusal(run: &Run, moved: bool) -> ApiResult<()> {
    final_refusal(run)?;
    if !moved {
        return Err(refused(coded!(
            "run.refused.nothingToRecheck",
            json!({}),
            "Your folder has not changed since this task started: there is nothing to recheck."
        )));
    }
    // What an approval left out did not fit the folder: it is still there, and tried on the next one.
    let has_none =
        |a: &Agent| a.result.is_none() && (a.attempt.state == "queued" || !run.has_part(a));
    if run
        .agents
        .iter()
        .any(|a| has_none(a) || a.attempt.is_active())
    {
        return Err(refused(coded!(
            "run.refused.recheckTooEarly",
            json!({}),
            "Recheck needs every agent's result: wait until the agents are done."
        )));
    }
    Ok(())
}

/// What a Run is made of that goes on with the results of `run`.
pub(super) fn spec_of(run: &Run) -> Spec {
    let first = run.agents.first().map(|a| &a.attempt.reason);
    let agent = |a: &Agent| AgentSpec {
        tool: a.tool.clone(),
        model: a.model.clone(),
        extra: a.extra.clone(),
    };
    Spec {
        workspace: run.workspace.clone(),
        title: Some(run.title.clone()),
        task: run.task.clone(),
        agents: run.agents.iter().map(agent).collect(),
        verify: Some(run.verify.clone().unwrap_or_default()),
        hold: false,
        tools: first.and_then(|r| r.tools.clone()),
        effort: first.and_then(|r| r.effort.clone()),
    }
}

/// `coderun.recheck`: a successor Run on the folder as it is now; the old Run ends `superseded`
/// (section 14.5). Both are stored in one transaction with what each agent's result is; the
/// background pass makes the worktrees and re-applies the results, which grows with the agents.
pub fn recheck(state: &State, journal: &Shared, id: &str, now: i64) -> ApiResult<Value> {
    let run = load(journal, id)?;
    final_refusal(&run)?;
    let repo = repo_of(journal, &run)?;
    // The person's own files where the agents wrote theirs, in the new base whatever git thinks of them.
    let versions = run.versions();
    let agents = versions.agents.iter().flat_map(|(_, of)| of.keys());
    let mut paths: BTreeSet<&str> = versions.merged.keys().chain(agents).copied().collect();
    if let Some(rest) = &run.base.rest {
        paths.extend(rest.applied.iter().chain(&rest.files).map(String::as_str));
    }
    let seen = read_folder(state, &repo, &folder::standing(&repo, &paths))?;
    let is_unmade = run.base.whole.is_some() && run.merge.commit.is_none();
    let moved = seen.digest != run.base.digest || is_unmade || {
        let in_the_way = merged_files(state, &repo, &run).and_then(|files| {
            let names = folder::names_of(&repo, files.iter().map(|f| f.path.as_str()));
            folder::in_the_way(&repo, &files, &folder::now_at(&names, &files))
        });
        let in_the_way = in_the_way.map_err(|e| {
            log(&e);
            refused(text::folder_unread())
        })?;
        !in_the_way.files.is_empty()
    };
    recheck_refusal(&run, moved)?;
    let spec = spec_of(&run);
    check_spec(&spec)?;
    let _number = state.claims.take(&format!("number/{}", spec.workspace));
    let mut successor = draft(state, journal, &spec, &repo, &seen.refs, now)?;
    successor.base = base_of(&repo, successor.number, &seen).map_err(refused)?;
    let _guard = state.lock();
    // The Run as it is now: another recheck, an approval or a message may have come first.
    let mut run = load(journal, id)?;
    look_again(state, journal, &mut run, now)?;
    recheck_refusal(&run, moved)?;
    successor.verify.clone_from(&run.verify);
    for (agent, old) in successor.agents.iter_mut().zip(&run.agents) {
        agent.tool.clone_from(&old.tool);
        agent.model.clone_from(&old.model);
        let reason = &mut agent.attempt.reason;
        reason.why = "recheck".to_owned();
        reason.pick = match &old.result {
            Some(result) => (result.files > 0).then(|| Pick {
                run: run.number,
                base: run.base.commit.clone(),
                commit: result.commit.clone(),
                files: None,
            }),
            None => old.attempt.reason.pick.clone(),
        };
        reason.report = old.report().cloned();
    }
    rest::go_on(&run, &mut successor);
    run.successor = Some(successor.id.clone());
    run.disposition = Some("superseded".to_owned());
    run.push(
        "run.superseded",
        json!({ "successor": successor.id, "number": successor.number,
                "text": said(text::superseded()) }),
    );
    store_new(journal, &mut successor, Some(&mut run), now)?;
    finish(state, journal, &run);
    Ok(run_view(&successor))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RN14: LEMON asks an agent twice to repair its work, also when it goes on by itself in between. What
    /// the person writes begins the count anew.
    #[test]
    fn a_turn_that_the_agent_begins_by_itself_starts_no_new_row_of_retries() {
        let because = |why: &str| Reason {
            why: why.to_owned(),
            ..Reason::default()
        };
        let mut agent = Agent {
            id: "a".to_owned(),
            letter: "a".to_owned(),
            tool: "claude-code".to_owned(),
            model: None,
            extra: None,
            worktree: String::new(),
            branch: String::new(),
            state: "failed".to_owned(),
            session: Some(1),
            result: None,
            verify: None,
            attempt: Attempt::new(1, because("start")),
            history: Vec::new(),
        };
        for (why, retries) in [
            ("retry", 1),
            ("turn", 1),
            ("retry", 2),
            ("turn", 2),
            ("message", 0),
            ("turn", 0),
            ("retry", 1),
        ] {
            agent.next_attempt(because(why));
            assert_eq!(retries_in_a_row(&agent), retries, "{why}");
        }
    }

    /// RN14 (docs/extension.md section 14.4), with what the records hold when LEMON looks at the attempt
    /// only at the end.
    #[test]
    fn a_turn_an_error_ended_is_a_failure_in_each_state_its_session_can_end_in() {
        const LIMIT: &str = "You have reached your limit.";
        let root = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let own = std::fs::Permissions::from_mode(0o700);
            std::fs::set_permissions(root.path(), own).unwrap();
        }
        let journal = Shared::open(root.path());
        // The failure of an attempt whose session is `process` after a turn that ended as `turn`.
        let failure = |process: Value, turn: &str, reason: Option<(i64, &str)>| -> Option<Value> {
            let write = |c: &rusqlite::Connection| -> anyhow::Result<()> {
                c.execute_batch(
                    "DELETE FROM events; DELETE FROM episodes; DELETE FROM sessions;
                     INSERT INTO sessions(id, workspace, actor, tool, number, title, title_set, tree,
                       state, started, updated, prompts, edits, commands, failures, checks, last_edit,
                       origin, day, seq)
                     VALUES(1, 'w', 'codex', 'codex', 1, '', 0, '', 'idle', 10, 30, 1, 0, 0, 0, '{}', 0,
                       'lemon', 0, 1);
                     INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
                       files, detail)
                     VALUES(1, 2, 'w', 1, 1, 10, 'user', 'prompt', 'Go', '[]', '{}');",
                )?;
                c.execute(
                    "UPDATE sessions SET process=?1 WHERE id=1",
                    [process.to_string()],
                )?;
                c.execute(
                    "INSERT INTO episodes(id, number, workspace, session, actor, title, instruction, state,
                       started, ended, edits, commands, failures, checks, last_edit, seq)
                     VALUES(1, 1, 'w', 1, 'codex', 'Go', 1, ?1, 10,
                       CASE WHEN ?1='running' THEN NULL ELSE 20 END, 1, 0, 0, '{}', 15, 3)",
                    [turn],
                )?;
                if let Some((at, reason)) = reason {
                    c.execute(
                        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
                           files, detail)
                         VALUES(2, 4, 'w', 1, 1, ?2, 'codex', 'session', 'Agent stopped: ' || ?1, '[]',
                           json_object('reason', ?1))",
                        params![reason, at],
                    )?;
                }
                Ok(())
            };
            journal
                .with(|j| j.transact(write).map_err(internal))
                .unwrap();
            let facts = facts(&journal, 1, 0).unwrap().unwrap();
            facts.failure("codex", 1)
        };
        let words =
            |failure: Option<Value>| failure.map(|f| f["text"].as_str().unwrap().to_owned());

        let error = json!({"text": format!("Codex reported an error: {LIMIT}")});
        let gone = json!({"text": "Codex could not start the tools of LEMON."});
        for process in [
            json!({"state": "idle", "error": error}),
            json!({"state": "idle", "error": gone}),
            json!({"state": "idle", "error": null}),
            json!({"state": "ended", "exit": 0, "error": null}),
        ] {
            assert_eq!(
                words(failure(process.clone(), "interrupted", Some((20, LIMIT)))).as_deref(),
                Some("Codex reported an error: You have reached your limit."),
                "{process}"
            );
            // The agent went on after it by itself, and that turn was cut.
            assert_eq!(
                failure(process.clone(), "interrupted", Some((15, LIMIT))),
                None,
                "{process}"
            );
            // The person stopped it, it ended well, or it goes on.
            for turn in ["interrupted", "done", "running"] {
                assert_eq!(
                    failure(process.clone(), turn, None),
                    None,
                    "{process} {turn}"
                );
            }
        }
        // What ended with the process is told in the words of its session.
        for process in [
            json!({"state": "failed", "error": gone}),
            json!({"state": "ended", "exit": 0, "error": gone}),
        ] {
            assert_eq!(
                words(failure(process, "interrupted", Some((20, LIMIT)))),
                gone["text"].as_str().map(str::to_owned)
            );
        }
        for process in [
            json!({"state": "interrupted", "error": null}),
            json!({"state": "ended", "exit": 1, "error": null}),
        ] {
            assert_eq!(
                failure(process, "interrupted", None),
                Some(said(text::session_failed("codex", 1)))
            );
        }
    }
}
