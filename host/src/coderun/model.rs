//! The Run record (docs/extension.md section 14.2) as the host keeps it: one `coderuns` row, one
//! `coderun_agents` row per agent, every attempt in `coderun_attempts`, and the immutable, gapless
//! `coderun_events` of each Run. A Run is loaded whole, changed in memory, settled and saved in one
//! transaction with its events (`docs/runtime.md` sections 4, 6 and 7).
use super::{
    share::{Share, Shares},
    shells::Interpreter,
    text,
};
use crate::changes::data::Kinds;
use crate::coded::Coded;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Mutex, PoisonError},
};

/// The first attempt and 2 retries (section 14.4).
pub const MAX_ATTEMPTS: i64 = 3;

/// `base { head, commit, dirty, digest }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Base {
    pub head: String,
    pub commit: String,
    pub dirty: bool,
    pub digest: String,
    /// Whether the digest tells of links, of the right to run and of files git was told not to look
    /// at: that of an older host does not.
    #[serde(default)]
    pub kinds: bool,
    /// The branch of the main checkout at start, for the header (`base main at 9c41e2a`).
    #[serde(default)]
    pub branch: Option<String>,
    /// The branch the copies began at (section 14.3), of a Run that did not begin at the folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// Of a Run that goes on with what an approval left out (section 14.5): whose rest it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest: Option<Rest>,
    /// The merged result such a Run takes in the place of a merge (`Run::stands_in`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub whole: Option<Pick>,
}

/// Whose rest a Run is, as a client reads it (`CodeRun.rest`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rest {
    /// The Run whose result was applied in part.
    pub of: String,
    /// The files of the result that were applied, in every part so far.
    pub applied: Vec<String>,
    /// The files that are left.
    pub files: Vec<String>,
}

/// One changed file of an agent's result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    pub path: String,
    pub status: String,
    pub added: i64,
    pub removed: i64,
    /// The object ID of its content, null for a deletion and in a Run an older host stored: it tells
    /// whose version the merged result holds (`Versions::share`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob: Option<String>,
    /// What it is and was besides its content, absent in a Run an older host stored.
    #[serde(flatten)]
    pub kinds: Kinds,
    /// Only its kind changed: the content is the base's.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub same: bool,
}

impl Change {
    pub fn alike(&self, other: &Change) -> bool {
        let (own, its) = (&self.kinds.kind, &other.kinds.kind);
        own == its || own.is_none() || its.is_none()
    }

    /// Whether both leave the same file, or none.
    pub fn leaves(&self, other: &Change) -> bool {
        match (self.status == "deleted", other.status == "deleted") {
            (false, false) => self.blob == other.blob && self.alike(other),
            (gone, too) => gone == too,
        }
    }
}

/// `result { commit, files, added, removed }`, with the changed files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentResult {
    pub commit: String,
    pub files: i64,
    pub added: i64,
    pub removed: i64,
    #[serde(default)]
    pub changes: Vec<Change>,
}

/// `verify { exitCode, passed, failed, output, at }` of a worktree: `passed` and `failed` count
/// tests when the output says so.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentVerify {
    pub exit_code: Option<i32>,
    pub passed: Option<i64>,
    pub failed: Option<i64>,
    pub output: String,
    pub at: i64,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub ok: bool,
    /// The attempt whose work it checked; 0 in the record of an older LEMON.
    #[serde(default)]
    pub attempt: i64,
}

/// Why an attempt exists and what LEMON knows of its turn.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Reason {
    /// `start`, `retry` (a failed check, a new turn), `command` (coderun.retry or assign: a new
    /// session), `message` (the person wrote to the agent), `turn` (it began a turn without a new
    /// message), `merge` (Ask to merge both), `fix` (fix the merged tree), `recheck` (a successor's
    /// cherry-pick).
    pub why: String,
    /// The episode of the instruction that started the attempt.
    #[serde(default)]
    pub episode: Option<i64>,
    /// The newest prompt event of the session LEMON has looked at: a later prompt is a message
    /// of the person (LEMON's own prompts are counted in when it sends them).
    #[serde(default)]
    pub seen: i64,
    /// The newest turn of the agent's program LEMON has looked at. No new message tells of one that the
    /// agent began by itself (section 11.2), or with a message seen before (section 7.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<String>,
    /// When the person last sent the agent a message (the task counts).
    #[serde(default)]
    pub person_at: Option<i64>,
    /// The folder the attempt works in: the agent's worktree or the merge worktree.
    #[serde(default)]
    pub cwd: String,
    /// The conflicting path an agent merges (`merge`).
    #[serde(default)]
    pub path: Option<String>,
    /// The text sent for `retry`, `merge` and `fix`.
    #[serde(default)]
    pub text: Option<String>,
    /// The Tools choice and effort of an isolated session (section 7.4).
    #[serde(default)]
    pub tools: Option<Value>,
    #[serde(default)]
    pub effort: Option<String>,
    /// The Run paused this session (`coderun.pause`), so `coderun.resume` continues it.
    #[serde(default)]
    pub paused_by_run: bool,
    /// When the stop of a cancel was sent.
    #[serde(default)]
    pub stop_at: Option<i64>,
    /// The agent's worktree is still to be made: the background pass makes it before anything of
    /// the attempt runs (section 14.3).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prepare: bool,
    /// What a `recheck` attempt re-applies once its worktree is there; null for an agent that
    /// changed no file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pick: Option<Pick>,
    /// What the agent said of its result (`report_result`, docs/desktop.md section 8.5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<Report>,
}

/// What an agent says of its version, for the comparison with another agent's (docs/desktop.md
/// section 7.14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Report {
    pub says: String,
    pub examples: Vec<Example>,
}

/// One input of the task, and the command that shows what a version gives for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Example {
    pub input: String,
    /// Without the `cd` the agent put in front of it.
    pub command: String,
    /// The folder of the copy it ran in, from the top of the copy; empty for the top.
    #[serde(default)]
    pub folder: String,
    /// The shell the agent ran it in.
    #[serde(default)]
    pub shell: Interpreter,
}

/// What a command of an example gave in one state of the project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Given {
    pub command: String,
    pub folder: String,
    pub commit: String,
    /// `None` when what came out is no line a person could read.
    pub gave: Option<Gave>,
}

/// The first line of an answer. Two answers are the same when all of it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gave {
    /// What the window shows of it.
    pub text: String,
    /// False for a command that ended with an error.
    pub ok: bool,
    /// The digest of the line when `text` is only its beginning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub whole: Option<String>,
}

/// An agent's result in the Run a recheck replaced, or a result of the Run that was applied in part.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pick {
    /// The number of that Run, its base commit and the commit of the result.
    pub run: i64,
    pub base: String,
    pub commit: String,
    /// The files of the result that are left of it, `None` for all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
}

/// One attempt of an agent (`docs/runtime.md` section 4, Attempt).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attempt {
    pub number: i64,
    /// `queued`, `running`, `paused`, `verifying`, `stopping`, `succeeded`, `failed`,
    /// `cancelled`, `lost`.
    pub state: String,
    pub session: Option<i64>,
    pub pid: Option<i64>,
    pub started: Option<i64>,
    pub ended: Option<i64>,
    /// How it ended: `{ error, code, verify }`.
    pub exit: Value,
    pub reason: Reason,
}

impl Attempt {
    pub fn new(number: i64, reason: Reason) -> Attempt {
        Attempt {
            number,
            state: "queued".to_owned(),
            session: None,
            pid: None,
            started: None,
            ended: None,
            exit: Value::Null,
            reason,
        }
    }

    pub fn is_active(&self) -> bool {
        matches!(
            self.state.as_str(),
            "running" | "verifying" | "stopping" | "paused"
        )
    }

    /// Whether the attempt waits for the background pass to make its worktree.
    pub fn to_prepare(&self) -> bool {
        self.state == "queued" && self.reason.prepare
    }

    /// Whether the attempt re-applies a result instead of running the agent.
    pub fn is_pick(&self) -> bool {
        self.reason.why == "recheck"
    }

    /// Whether the attempt works on the merge and not on the agent's own task.
    pub fn is_of_merge(&self) -> bool {
        matches!(self.reason.why.as_str(), "merge" | "fix")
    }
}

/// One agent of a Run.
#[derive(Debug, Clone, PartialEq)]
pub struct Agent {
    pub id: String,
    pub letter: String,
    pub tool: String,
    pub model: Option<String>,
    pub extra: Option<String>,
    pub worktree: String,
    pub branch: String,
    /// `queued`, `running`, `verifying`, `merging`, `fixing`, `done`, `failed`, `cancelled`,
    /// `lost`.
    pub state: String,
    pub session: Option<i64>,
    pub result: Option<AgentResult>,
    pub verify: Option<AgentVerify>,
    /// The current attempt, and the ones before it (oldest first).
    pub attempt: Attempt,
    pub history: Vec<Attempt>,
}

impl Agent {
    /// Whether the agent's own work is finished and its worktree passed the verify command.
    pub fn passed(&self) -> bool {
        self.state == "done" && self.verify.as_ref().is_some_and(|v| v.ok)
    }

    pub fn tool_label(&self) -> &'static str {
        text::tool_label(&self.tool)
    }

    /// Whether the agent works in the merge worktree now, on a conflict or on the merged result.
    pub fn in_merge(&self) -> bool {
        matches!(self.state.as_str(), "merging" | "fixing")
    }

    /// Every attempt, oldest first.
    pub fn attempts(&self) -> impl DoubleEndedIterator<Item = &Attempt> {
        self.history.iter().chain(std::iter::once(&self.attempt))
    }

    /// The attempts at the task itself, not those that merged or repaired the result.
    pub fn own_attempts(&self) -> impl DoubleEndedIterator<Item = &Attempt> {
        self.attempts().filter(|a| !a.is_of_merge())
    }

    /// What the agent said of its result last.
    pub fn report(&self) -> Option<&Report> {
        self.own_attempts()
            .rev()
            .find_map(|a| a.reason.report.as_ref())
    }

    /// Starts the next attempt; the current one goes to the history.
    pub fn next_attempt(&mut self, reason: Reason) {
        let number = self.attempt.number + 1;
        let old = std::mem::replace(&mut self.attempt, Attempt::new(number, reason));
        self.history.push(old);
    }
}

/// One place of a conflicting file: its lines in the merge worktree, markers included, and the
/// lines of each side.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub lines: [i64; 2],
    pub sides: Vec<Value>,
}

/// One conflicting path of a merge.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Conflict {
    pub path: String,
    /// From the first conflict marker of the file to its last one.
    pub lines: [i64; 2],
    pub agents: Vec<String>,
    /// `null`, `{ agent }`, `"agent-merge"` or `"editor"`.
    pub choice: Value,
    /// The agent that merges for `agent-merge`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// Each side's lines at the first place, `{ agent, agents, kind, target, lines, more }`: `agents` are those
    /// whose work the side holds, `kind` is what the file is there (`Kinds::kind`), `more` counts the
    /// lines left out.
    #[serde(default)]
    pub sides: Vec<Value>,
    /// Every place of the file that a choice settles.
    #[serde(default)]
    pub places: Vec<Place>,
    /// How many lines of `=======` the file has as its own text: only more than these are left of a
    /// conflict.
    #[serde(default)]
    pub rules: usize,
    /// The agent whose branch was being merged when the conflict appeared.
    #[serde(default)]
    pub step: String,
    /// The file is resolved and staged in the merge worktree.
    #[serde(default)]
    pub resolved: bool,
    /// When its request came to the person, one file after the other, and when it was decided
    /// (docs/desktop.md section 7.14).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decided: Option<i64>,
    /// The commits that have the two versions: the agents merged so far, then the one that came to
    /// them. Empty in a Run an older host stored.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commits: Vec<String>,
    /// The function that has every place of the conflict, by its name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
    /// What `by` is told once it has merged the file before this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued: Option<String>,
}

impl Conflict {
    /// Whether git left lines of both sides between markers: only then a merge editor has something to
    /// show, and a file without a marker is one that was settled.
    pub fn has_lines(&self) -> bool {
        self.lines[1] > 0
    }

    /// Nobody carried the choice out, so the person is asked again.
    pub fn reopen(&mut self) {
        self.choice = Value::Null;
        self.by = None;
        self.queued = None;
    }
}

/// `merge { state, commit, conflicts }` and how far the merge got.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Merge {
    /// `pending`, `merged`, `conflict`, `resolving`.
    pub state: String,
    pub commit: Option<String>,
    pub conflicts: Vec<Conflict>,
    /// Letters of the agents merged so far.
    #[serde(default)]
    pub merged: Vec<String>,
    /// The agent whose branch is being merged when a conflict stopped the merge.
    #[serde(default)]
    pub current: Option<String>,
    /// Files changed by all agents together, for `3 of 4 files merged cleanly`.
    #[serde(default)]
    pub files: i64,
    /// Why the merge could not run, until something changes.
    #[serde(default)]
    pub error: Option<String>,
    /// The files of the merged tree against the base, once merged (`4 files, +65 −13`).
    #[serde(default)]
    pub changes: Vec<Change>,
    /// How much of each agent's change is in the files whose texts alone tell (`share::measure`).
    #[serde(default, skip_serializing_if = "Shares::is_empty")]
    pub shares: Shares,
    /// What the examples of the agents gave so far (`examples`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub given: Vec<Given>,
    /// The times in which files waited for the person, oldest first (docs/desktop.md section 12.5).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waits: Vec<Wait>,
}

/// The time in which at least one file waited for a choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wait {
    pub from: i64,
    /// `None` while one waits.
    pub until: Option<i64>,
}

impl Default for Merge {
    fn default() -> Merge {
        Merge {
            state: "pending".to_owned(),
            commit: None,
            conflicts: Vec::new(),
            merged: Vec::new(),
            current: None,
            files: 0,
            error: None,
            changes: Vec::new(),
            shares: Shares::new(),
            given: Vec::new(),
            waits: Vec::new(),
        }
    }
}

impl Merge {
    /// Whether the merge stopped at files that do not fit.
    pub fn is_stopped(&self) -> bool {
        matches!(self.state.as_str(), "conflict" | "resolving")
    }

    /// The conflicts of the branch that is being merged now.
    pub fn at_hand(&self) -> impl Iterator<Item = &Conflict> {
        let step = self.current.as_deref().unwrap_or_default();
        self.conflicts.iter().filter(move |c| c.step == step)
    }

    /// Puts the files that wait for a choice before the person one after the other, in the order of
    /// their paths (docs/desktop.md section 7.14).
    fn ask_in_turn(&mut self, now: i64) {
        if !self.is_stopped() {
            return;
        }
        let step = self.current.clone().unwrap_or_default();
        let mut at_hand: Vec<&mut Conflict> = self
            .conflicts
            .iter_mut()
            .filter(|c| c.step == step)
            .collect();
        for conflict in &mut at_hand {
            if !conflict.choice.is_null() {
                conflict.decided.get_or_insert(now);
            } else if conflict.decided.take().is_some() {
                conflict.asked = None;
            }
        }
        let mut open: Vec<&mut Conflict> =
            at_hand.into_iter().filter(|c| c.choice.is_null()).collect();
        if open.iter().all(|c| c.asked.is_none())
            && let Some(first) = open.first_mut()
        {
            first.asked = Some(now);
        }
    }

    /// Whether a file of this merge waits for a choice.
    fn asks(&self) -> bool {
        self.is_stopped() && self.at_hand().any(|c| c.choice.is_null())
    }

    /// Notes from when to when the person was waited for.
    fn note_wait(&mut self, asks: bool, now: i64) {
        match self.waits.last_mut().filter(|wait| wait.until.is_none()) {
            None if asks => self.waits.push(Wait {
                from: now,
                until: None,
            }),
            Some(open) if !asks => open.until = Some(now),
            _ => {}
        }
    }
}

/// `verification { passed, command, exitCode, output, at }` of the merged tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    pub passed: bool,
    pub command: String,
    pub exit_code: Option<i32>,
    pub output: String,
    pub at: i64,
    #[serde(default)]
    pub tests_passed: Option<i64>,
    #[serde(default)]
    pub tests_failed: Option<i64>,
    /// The merge commit it verified.
    #[serde(default)]
    pub commit: String,
}

/// A Run, loaded whole.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    pub id: String,
    pub number: i64,
    pub workspace: String,
    pub title: String,
    pub task: String,
    pub task_sha256: String,
    pub base: Base,
    pub verify: Option<String>,
    pub state: String,
    pub stage: String,
    pub block: Option<String>,
    pub hold: bool,
    pub interrupted: bool,
    pub merge: Merge,
    pub verification: Option<Verification>,
    pub disposition: Option<String>,
    pub applied: Option<Value>,
    pub successor: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_event: i64,
    pub seq: i64,
    pub agents: Vec<Agent>,
    /// When a cancel of the whole Run was requested.
    pub cancel_at: Option<i64>,
    /// Whether an approval row is pending.
    pub applying: bool,
    /// The events of the change being made, saved with it.
    pub pending: Vec<(String, Value)>,
    /// What the Run page says about the last state change (a replay that stopped).
    pub notice: Option<Value>,
    /// The notice the next state change carries.
    pub next_notice: Option<Value>,
    /// When the cancel was confirmed: every process ended (null after a host restart).
    pub confirmed_at: Option<i64>,
    /// A cancel that a host restart ended: `confirmedAt` stays null.
    pub unconfirmed: bool,
    /// Its host serves the window of the app (docs/desktop.md section 3.1): what the engine does
    /// otherwise there is said at each place. Not stored: a host has the Runs of its own folder.
    pub window: bool,
}

/// What each agent's result and the merged one have of every file, by path.
pub struct Versions<'a> {
    pub merged: HashMap<&'a str, &'a Change>,
    pub agents: Vec<(&'a Agent, HashMap<&'a str, &'a Change>)>,
    merge: &'a Merge,
}

impl<'a> Versions<'a> {
    /// The agents that changed `path`, each with what it left there.
    fn of(&self, path: &str) -> impl Iterator<Item = (&'a Agent, &'a Change)> {
        self.agents
            .iter()
            .filter_map(move |(agent, changes)| Some((*agent, *changes.get(path)?)))
    }

    /// How much of the change `agent` made to `path` the merged result holds. Changes, the author of
    /// an applied file and a revert's words all go by this.
    pub fn share(&self, agent: &Agent, path: &str) -> Share {
        let known = |c: &Change| c.status == "deleted" || c.blob.is_some();
        let merged = self.merged.get(path).filter(|c| known(c));
        let merged = merged.filter(|_| self.of(path).all(|(_, c)| known(c)));
        let is_result = |a: &Agent| {
            let own = self.of(path).find(|(one, _)| one.id == a.id);
            match (own, merged) {
                (Some((_, own)), Some(merged)) => own.leaves(merged),
                // What an older host stored does not say: the version of the only agent.
                _ => self.of(path).count() == 1,
            }
        };
        if is_result(agent) {
            return Share::Whole;
        }
        let read = self.merge.shares.get(path);
        if let Some(share) = read.and_then(|of| of.get(&agent.letter)) {
            return *share;
        }
        // Without its texts, as in a Run an older host merged: by the choices alone.
        let lost = self.merge.conflicts.iter().any(|c| {
            let won = c.choice.get("agent").and_then(Value::as_str);
            c.path == path && won.is_some_and(|won| won != agent.id) && c.agents.contains(&agent.id)
        });
        if !lost {
            Share::Merged
        } else if self.of(path).any(|(other, _)| is_result(other)) {
            Share::None
        } else {
            Share::Part
        }
    }

    /// Whose version of `path` the merged result holds. A change that several made is the Run's.
    pub fn author(&self, path: &str) -> Author<'a> {
        let mut held = self.of(path).filter_map(|(agent, _)| {
            let share = self.share(agent, path);
            (share != Share::None).then_some((agent, share))
        });
        match (held.next(), held.next()) {
            (Some((agent, Share::Whole)), None) => Author::Agent(agent),
            _ => Author::Run,
        }
    }
}

/// Whose version of a file the merged result holds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Author<'a> {
    /// One agent's, as it is, and nothing of another's.
    Agent(&'a Agent),
    /// The Run's: several agents have a part in it, or it was changed in the merge or after it.
    Run,
}

pub fn is_final(state: &str) -> bool {
    matches!(state, "approved" | "rejected" | "cancelled" | "superseded")
}

impl Run {
    pub fn push(&mut self, kind: &str, data: Value) {
        self.pending.push((kind.to_owned(), data));
    }

    pub fn agent(&self, id: &str) -> Option<&Agent> {
        self.agents.iter().find(|a| a.id == id)
    }

    /// How a sentence names an agent: by its tool, with its worktree's letter when another agent of
    /// the Run has the same tool.
    pub fn name_of(&self, agent: &Agent) -> String {
        let label = agent.tool_label();
        if self.agents.iter().filter(|a| a.tool == agent.tool).count() > 1 {
            format!("{label} {}", agent.letter)
        } else {
            label.to_owned()
        }
    }

    pub fn versions(&self) -> Versions<'_> {
        fn by_path(changes: &[Change]) -> HashMap<&str, &Change> {
            changes.iter().map(|c| (c.path.as_str(), c)).collect()
        }
        Versions {
            merge: &self.merge,
            merged: by_path(&self.merge.changes),
            agents: self
                .agents
                .iter()
                .filter_map(|a| Some((a, by_path(&a.result.as_ref()?.changes))))
                .collect(),
        }
    }

    pub fn any_active(&self) -> bool {
        self.agents.iter().any(|a| a.attempt.is_active())
    }

    /// Whether the Run goes on without a command for its checks (docs/desktop.md section 12.10): in
    /// the app nobody has to name one.
    pub fn unchecked(&self) -> bool {
        self.window && self.verify.is_none()
    }

    /// Whether the copy of `agent` only has its part of what an approval left out. That is no whole
    /// project, so it is not checked by itself (section 14.5).
    pub fn has_part(&self, agent: &Agent) -> bool {
        let last = agent.own_attempts().next_back();
        self.base.whole.is_some() && last.is_some_and(Attempt::is_pick)
    }

    /// The merged result that a rest takes in the place of a merge, as long as no agent has worked at the
    /// task again: what the person chose and what was repaired in it stays.
    pub fn stands_in(&self) -> Option<&Pick> {
        let whole = self.base.whole.as_ref();
        whole.filter(|_| self.agents.iter().all(|a| self.has_part(a)))
    }

    /// Whose rest the Run is, with the files its result has by now.
    pub fn rest(&self) -> Option<Rest> {
        let mut rest = self.base.rest.clone()?;
        if self.merge.commit.is_some() {
            let files = self.merge.changes.iter().map(|c| c.path.clone());
            rest.files = files.collect();
        }
        Some(rest)
    }

    /// Whether the Run still takes something from the copies of the Runs it goes on for.
    pub fn takes(&self) -> bool {
        let picks = |a: &Agent| a.attempt.reason.prepare && a.attempt.is_pick();
        let whole = self.base.whole.is_some() && self.merge.commit.is_none();
        !is_final(&self.state) && (whole || self.agents.iter().any(picks))
    }

    /// Whether the work of `agent` can be merged.
    pub fn passed(&self, agent: &Agent) -> bool {
        let unchecked = self.unchecked() || self.has_part(agent);
        agent.passed() || (unchecked && agent.state == "done")
    }

    /// Whether every agent's work can be merged.
    pub fn all_passed(&self) -> bool {
        !self.agents.is_empty() && self.agents.iter().all(|a| self.passed(a))
    }

    /// Whether the merged result can be applied, as far as its checks say: no agent has begun again since
    /// it was made, or was cut in that.
    pub fn result_stands(&self) -> bool {
        self.merge.state == "merged"
            && self.all_passed()
            && self
                .verification
                .as_ref()
                .map_or(self.unchecked(), |v| v.passed)
    }

    /// Whether any attempt runs an agent turn (not a verify command).
    pub fn any_agent_running(&self) -> bool {
        self.agents
            .iter()
            .any(|a| matches!(a.attempt.state.as_str(), "running" | "stopping"))
    }

    /// Whether every agent failed, was stopped or was lost with the host at its first attempt, before it
    /// began. A result that is checked again is work of the Run before it: its conversations are there,
    /// and its copies hold what they made, also when an agent that repairs it cannot begin.
    fn cannot_begin(&self) -> bool {
        let gave_up = |a: &Agent| {
            matches!(a.state.as_str(), "failed" | "lost" | "cancelled")
                && a.session.is_none()
                && a.attempt.reason.why == "start"
        };
        let is_open = self.cancel_at.is_none() && self.disposition.is_none();
        is_open && !self.agents.is_empty() && self.agents.iter().all(gave_up)
    }

    /// The window shows a Run by the conversations of its agents (docs/desktop.md section 12.10). One that
    /// has none and cannot get one would be shown nowhere, and its copies would stay: it ends with the
    /// reason.
    fn end_unbegun(&mut self, now: i64) {
        let reason = |a: &Agent| a.attempt.exit.get("error").cloned();
        self.cancel_at = Some(now);
        self.next_notice = self.agents.iter().find_map(reason);
    }

    /// The settled state, stage and block kind (`docs/runtime.md` section 4, with the merge and
    /// verification of section 14.4).
    pub fn settle(&mut self, now: i64) {
        self.merge.ask_in_turn(now);
        let (state, block) = self.settled();
        let asks = self.merge.asks() && !is_final(&state);
        self.merge.note_wait(asks, now);
        let stage = self.stage_now(&state);
        if state != self.state || block != self.block {
            let from = std::mem::replace(&mut self.state, state.clone());
            self.block.clone_from(&block);
            let mut data = json!({ "from": from, "to": state, "block": block });
            if state == "cancelled" {
                let confirmed = (!self.unconfirmed).then_some(now);
                data["confirmedAt"] = json!(confirmed);
                self.confirmed_at = confirmed;
            }
            self.notice = self.next_notice.take();
            if let Some(notice) = &self.notice {
                data["notice"] = notice.clone();
            }
            self.push("run.state", data);
        }
        self.stage = stage;
    }

    fn settled(&self) -> (String, Option<String>) {
        if let Some(disposition) = &self.disposition {
            return (disposition.clone(), None);
        }
        if self.applying {
            return ("applying".to_owned(), None);
        }
        if self.cancel_at.is_some() {
            if self.any_active() {
                return ("cancelling".to_owned(), None);
            }
            return ("cancelled".to_owned(), None);
        }
        if self.interrupted {
            return ("interrupted".to_owned(), None);
        }
        if self.result_stands() {
            return ("verified".to_owned(), None);
        }
        if let Some(block) = self.block_kind() {
            return ("blocked".to_owned(), Some(block));
        }
        if self.hold {
            if self.any_agent_running() {
                return ("pausing".to_owned(), None);
            }
            return ("paused".to_owned(), None);
        }
        ("running".to_owned(), None)
    }

    fn block_kind(&self) -> Option<String> {
        let failed: Vec<&Agent> = self
            .agents
            .iter()
            .filter(|a| matches!(a.state.as_str(), "failed" | "lost" | "cancelled"))
            .collect();
        if let Some(agent) = failed.first() {
            // A worktree that failed its check three times (section 14.4).
            if agent.attempt.exit.get("verify").is_some() && agent.state == "failed" {
                return Some("taskFailed".to_owned());
            }
            let others_fine = self
                .agents
                .iter()
                .any(|a| !matches!(a.state.as_str(), "failed" | "lost" | "cancelled"));
            if agent.state == "cancelled" && others_fine {
                return Some("missingCounterpart".to_owned());
            }
            return Some(
                if others_fine {
                    "partialFailure"
                } else {
                    "taskFailed"
                }
                .to_owned(),
            );
        }
        // What an agent changes in its copy now can take the place of what was merged: nothing of that
        // waits for the person.
        let is_in_copy = |a: &Agent| matches!(a.state.as_str(), "queued" | "running" | "verifying");
        if self.agents.iter().any(is_in_copy) {
            return None;
        }
        // An agent that merges one file works, while the person is asked about the next one: the host
        // of a window goes by this (docs/desktop.md section 3.2).
        let works = self.window && self.agents.iter().any(Agent::in_merge);
        if (self.merge.state == "conflict" && !works)
            || self.merge.error.is_some()
            || (self.merge.state == "resolving"
                && self
                    .merge
                    .conflicts
                    .iter()
                    .any(|c| c.choice == json!("editor") && !c.resolved))
        {
            return Some("mergeConflict".to_owned());
        }
        if self
            .verification
            .as_ref()
            .is_some_and(|v| !v.passed && self.merge.state == "merged")
            && !self.agents.iter().any(|a| a.state == "fixing")
        {
            return Some("verifyFailed".to_owned());
        }
        // Every agent is done and nothing says how to test the result: the Run waits for the person
        // to set a verify command (section 14.4).
        if self.verify.is_none()
            && !self.window
            && self.merge.state == "pending"
            && !self.agents.is_empty()
            && self.agents.iter().all(|a| a.state == "done")
        {
            return Some("needsVerify".to_owned());
        }
        None
    }

    fn stage_now(&self, state: &str) -> String {
        let stage = if self.disposition.as_deref() == Some("approved") || state == "applying" {
            "apply"
        } else if state == "verified" {
            "approve"
        } else if self.merge.state == "merged" {
            "verify"
        } else if self.all_passed() {
            "merge"
        } else {
            "work"
        };
        stage.to_owned()
    }
}

/// Whether a Run is stale and the paths that moved, as the engine last found (section 14.5).
static STALE: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);

pub fn set_stale(run: &str, paths: Option<Vec<String>>) -> bool {
    let mut guard = STALE.lock().unwrap_or_else(PoisonError::into_inner);
    let map = guard.get_or_insert_with(HashMap::new);
    let before = map.get(run).cloned();
    match &paths {
        Some(paths) => {
            map.insert(run.to_owned(), paths.clone());
        }
        None => {
            map.remove(run);
        }
    }
    before != paths
}

pub fn stale_of(run: &str) -> Option<Vec<String>> {
    STALE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .and_then(|m| m.get(run).cloned())
}

fn json_col<T: for<'de> Deserialize<'de>>(text: Option<String>) -> Option<T> {
    text.and_then(|t| serde_json::from_str::<T>(&t).ok())
}

const RUN_COLUMNS: &str = "id, number, workspace, title, task, task_sha256, base, verify, state,
  stage, block, hold, interrupted, merge, verification, disposition, applied, successor,
  created_at, updated_at, last_event, seq";

fn run_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Run> {
    Ok(Run {
        id: r.get(0)?,
        number: r.get(1)?,
        workspace: r.get(2)?,
        title: r.get(3)?,
        task: r.get(4)?,
        task_sha256: r.get(5)?,
        base: json_col(r.get(6)?).unwrap_or_default(),
        verify: r.get(7)?,
        state: r.get(8)?,
        stage: r.get(9)?,
        block: r.get(10)?,
        hold: r.get::<_, i64>(11)? != 0,
        interrupted: r.get::<_, i64>(12)? != 0,
        merge: json_col(r.get(13)?).unwrap_or_default(),
        verification: json_col(r.get(14)?),
        disposition: r.get(15)?,
        applied: json_col::<Value>(r.get(16)?).filter(|v| !v.is_null()),
        successor: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
        last_event: r.get(20)?,
        seq: r.get(21)?,
        agents: Vec::new(),
        cancel_at: None,
        applying: false,
        pending: Vec::new(),
        notice: None,
        next_notice: None,
        confirmed_at: None,
        unconfirmed: false,
        window: false,
    })
}

/// The Run and the ones it goes on for, the newest first: a recheck makes a new Run of the results of
/// another, and no agent works in it before it has to.
pub fn line(c: &Connection, id: &str) -> Result<Vec<String>> {
    let mut before = c.prepare_cached("SELECT id FROM coderuns WHERE successor=?1")?;
    let mut line = vec![id.to_owned()];
    while let Some(id) = before
        .query_row([line.last()], |r| r.get::<_, String>(0))
        .optional()?
        .filter(|id| !line.contains(id))
    {
        line.push(id);
    }
    Ok(line)
}

/// What the person wrote to an agent of a Run after its task, the first message first, also in the Runs
/// this one goes on for. A conversation that begins in the place of another one knows none of it. A
/// message that did not arrive is still with the person, and so is one its agent has not begun with.
pub fn written_to(c: &Connection, run: &str, agent: &str) -> Result<Vec<String>> {
    let mut of = c.prepare_cached(
        "SELECT json_extract(e.detail, '$.text') FROM events e
         WHERE e.session IN (SELECT session FROM coderun_attempts WHERE run=?1 AND agent=?2)
           AND e.kind='prompt' AND json_extract(e.detail, '$.by') IS NOT 'lemon'
           AND json_extract(e.summary_code, '$.code') IS NOT 'summary.prompt.notDelivered'
           AND json_extract(e.summary_code, '$.args.start') IS NOT 1
           AND e.id<>(SELECT min(id) FROM events WHERE session=e.session AND kind='prompt')
         ORDER BY e.id",
    )?;
    let mut all = Vec::new();
    for run in line(c, run)?.iter().rev() {
        for text in of.query_map([run.as_str(), agent], |row| row.get::<_, Option<String>>(0))? {
            all.extend(text?);
        }
    }
    Ok(all)
}

/// The Run a piece of work stands in: the last one that was made of the results of this one.
pub fn newest(c: &Connection, id: &str) -> Result<String> {
    let mut after = c.prepare_cached("SELECT successor FROM coderuns WHERE id=?1")?;
    let mut line = vec![id.to_owned()];
    while let Some(id) = after
        .query_row([line.last()], |r| r.get::<_, Option<String>>(0))
        .optional()?
        .flatten()
        .filter(|id| !line.contains(id))
    {
        line.push(id);
    }
    Ok(line.pop().unwrap_or_default())
}

/// Loads a Run with its agents and attempts.
pub fn load(c: &Connection, id: &str) -> Result<Option<Run>> {
    let found = c
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM coderuns WHERE id=?1"),
            [id],
            run_row,
        )
        .optional()?;
    let Some(mut run) = found else {
        return Ok(None);
    };
    fill(c, &mut run)?;
    Ok(Some(run))
}

fn fill(c: &Connection, run: &mut Run) -> Result<()> {
    let mut attempts: HashMap<String, Vec<Attempt>> = HashMap::new();
    {
        let mut stmt = c.prepare_cached(
            "SELECT agent, number, state, session, pid, started, ended, exit, reason
             FROM coderun_attempts WHERE run=?1 ORDER BY agent, number",
        )?;
        let rows = stmt.query_map([&run.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                Attempt {
                    number: r.get(1)?,
                    state: r.get(2)?,
                    session: r.get(3)?,
                    pid: r.get(4)?,
                    started: r.get(5)?,
                    ended: r.get(6)?,
                    exit: json_col::<Value>(r.get(7)?).unwrap_or(Value::Null),
                    reason: json_col::<Reason>(r.get(8)?).unwrap_or_default(),
                },
            ))
        })?;
        for row in rows {
            let (agent, attempt) = row?;
            attempts.entry(agent).or_default().push(attempt);
        }
    }
    let mut stmt = c.prepare_cached(
        "SELECT id, letter, tool, model, extra, worktree, branch, state, session, result, verify
         FROM coderun_agents WHERE run=?1 ORDER BY letter",
    )?;
    let rows = stmt.query_map([&run.id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, Option<i64>>(8)?,
            r.get::<_, Option<String>>(9)?,
            r.get::<_, Option<String>>(10)?,
        ))
    })?;
    for row in rows {
        let (id, letter, tool, model, extra, worktree, branch, state, session, result, verify) =
            row?;
        let mut list = attempts.remove(&id).unwrap_or_default();
        let attempt = list
            .pop()
            .unwrap_or_else(|| Attempt::new(1, Reason::default()));
        run.agents.push(Agent {
            id,
            letter,
            tool,
            model,
            extra,
            worktree,
            branch,
            state,
            session,
            result: json_col(result),
            verify: json_col(verify),
            attempt,
            history: list,
        });
    }
    run.cancel_at = c
        .query_row(
            "SELECT at FROM coderun_events WHERE run=?1 AND kind='run.cancelRequested'
             AND json_extract(data, '$.agent') IS NULL ORDER BY seq LIMIT 1",
            [&run.id],
            |r| r.get(0),
        )
        .optional()?;
    let last_state: Option<String> = c
        .query_row(
            "SELECT data FROM coderun_events WHERE run=?1 AND kind='run.state'
             ORDER BY seq DESC LIMIT 1",
            [&run.id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(data) = last_state.and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
        run.notice = data.get("notice").filter(|n| !n.is_null()).cloned();
        if data.get("to").and_then(Value::as_str) == Some("cancelled") {
            run.confirmed_at = data.get("confirmedAt").and_then(Value::as_i64);
        }
    }
    run.applying = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM coderun_approvals WHERE run=?1 AND state='pending')",
        [&run.id],
        |r| r.get(0),
    )?;
    Ok(())
}

/// The IDs of the Runs that are not final, oldest first.
pub fn open_runs(c: &Connection) -> Result<Vec<String>> {
    let mut stmt = c.prepare_cached(
        "SELECT id FROM coderuns WHERE state NOT IN ('approved','rejected','cancelled','superseded')
         ORDER BY created_at, id",
    )?;
    let ids = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(ids)
}

/// The branches of a project's Runs, each with the Run and its state.
pub fn branches(c: &Connection, workspace: &str) -> Result<Vec<(String, String, String)>> {
    let mut stmt = c.prepare_cached(
        "SELECT r.id, r.state, a.branch FROM coderuns r JOIN coderun_agents a ON a.run=r.id
         WHERE r.workspace=?1",
    )?;
    let found = stmt
        .query_map([workspace], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Inserts a new Run row (its agents and attempts are saved by `save`).
pub fn insert(c: &Connection, run: &Run) -> Result<()> {
    c.execute(
        "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base, verify, state,
           stage, block, hold, interrupted, merge, verification, disposition, applied, successor,
           created_at, updated_at, last_event, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11, 0, ?12, NULL, NULL, NULL,
           NULL, ?13, ?13, 0, 0)",
        params![
            run.id,
            run.number,
            run.workspace,
            run.title,
            run.task,
            run.task_sha256,
            serde_json::to_string(&run.base)?,
            run.verify,
            run.state,
            run.stage,
            i64::from(run.hold),
            serde_json::to_string(&run.merge)?,
            run.created_at,
        ],
    )?;
    Ok(())
}

/// Whether a conversation of the Run is recorded, also one whose agent ended at once.
fn has_session(c: &Connection, run: &str) -> Result<bool> {
    let mut query = c.prepare_cached("SELECT EXISTS(SELECT 1 FROM sessions WHERE run=?1)")?;
    Ok(query.query_row([run], |row| row.get(0))?)
}

/// Settles the Run and writes it with its agents, attempts and pending events, in `c`'s
/// transaction. Every save gives the Run the next journal `seq`, so `journal.wait` wakes.
pub fn save(c: &Connection, run: &mut Run, now: i64) -> Result<()> {
    if run.window && run.cannot_begin() && !has_session(c, &run.id)? {
        run.end_unbegun(now);
    }
    run.settle(now);
    let events = std::mem::take(&mut run.pending);
    for (kind, data) in &events {
        run.last_event += 1;
        c.execute(
            "INSERT INTO coderun_events(run, seq, at, kind, data) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                run.id,
                run.last_event,
                now,
                kind,
                serde_json::to_string(data)?
            ],
        )?;
    }
    run.updated_at = now;
    run.seq = next_seq(c)?;
    c.execute(
        "UPDATE coderuns SET title=?2, verify=?3, state=?4, stage=?5, block=?6, hold=?7,
           interrupted=?8, merge=?9, verification=?10, disposition=?11, applied=?12,
           successor=?13, updated_at=?14, last_event=?15, seq=?16, base=?17
         WHERE id=?1",
        params![
            run.id,
            run.title,
            run.verify,
            run.state,
            run.stage,
            run.block,
            i64::from(run.hold),
            i64::from(run.interrupted),
            serde_json::to_string(&run.merge)?,
            run.verification
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            run.disposition,
            run.applied
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            run.successor,
            run.updated_at,
            run.last_event,
            run.seq,
            serde_json::to_string(&run.base)?,
        ],
    )?;
    for agent in &run.agents {
        c.execute(
            "INSERT INTO coderun_agents(run, id, letter, tool, model, extra, worktree, branch,
               state, attempts, session, result, verify)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(run, id) DO UPDATE SET tool=excluded.tool, model=excluded.model,
               extra=excluded.extra, worktree=excluded.worktree, branch=excluded.branch,
               state=excluded.state, attempts=excluded.attempts, session=excluded.session,
               result=excluded.result, verify=excluded.verify",
            params![
                run.id,
                agent.id,
                agent.letter,
                agent.tool,
                agent.model,
                agent.extra,
                agent.worktree,
                agent.branch,
                agent.state,
                agent.attempt.number,
                agent.session,
                agent
                    .result
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                agent
                    .verify
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
            ],
        )?;
        for attempt in agent.history.iter().chain(std::iter::once(&agent.attempt)) {
            c.execute(
                "INSERT INTO coderun_attempts(run, agent, number, state, session, pid, started,
                   ended, exit, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(run, agent, number) DO UPDATE SET state=excluded.state,
                   session=excluded.session, pid=excluded.pid, started=excluded.started,
                   ended=excluded.ended, exit=excluded.exit, reason=excluded.reason",
                params![
                    run.id,
                    agent.id,
                    attempt.number,
                    attempt.state,
                    attempt.session,
                    attempt.pid,
                    attempt.started,
                    attempt.ended,
                    serde_json::to_string(&attempt.exit)?,
                    serde_json::to_string(&attempt.reason)?,
                ],
            )?;
        }
    }
    Ok(())
}

/// The `CodeRun` of section 22.2.
pub fn view(run: &Run) -> Value {
    let stale = stale_of(&run.id);
    let agents: Vec<Value> = run
        .agents
        .iter()
        .map(|a| {
            json!({
                "id": a.id,
                "letter": a.letter,
                "tool": a.tool,
                "model": a.model,
                "extra": a.extra,
                "worktree": a.worktree,
                "branch": a.branch,
                "state": a.state,
                "attempt": a.attempt.number,
                "attempts": a.attempt.number,
                "session": a.session,
                "result": a.result.as_ref().map(|r| json!({
                    "commit": r.commit, "files": r.files, "added": r.added, "removed": r.removed,
                    "changes": r.changes,
                })),
                "verify": a.verify.as_ref().map(|v| json!({
                    "exitCode": v.exit_code, "passed": v.passed, "failed": v.failed,
                    "output": v.output, "at": v.at,
                    "attempt": (v.attempt > 0).then_some(v.attempt),
                })),
                "failure": failure_of(a),
            })
        })
        .collect();
    let conflicts: Vec<Value> = run
        .merge
        .conflicts
        .iter()
        .map(|c| {
            json!({
                "path": c.path, "lines": c.lines, "agents": c.agents, "choice": c.choice,
                "sides": c.sides, "places": c.places, "resolved": c.resolved, "by": c.by,
            })
        })
        .collect();
    let mut view = json!({
        "id": run.id,
        "number": run.number,
        "workspace": run.workspace,
        "title": run.title,
        "task": run.task,
        "base": {
            "head": run.base.head, "commit": run.base.commit, "dirty": run.base.dirty,
            "digest": run.base.digest, "branch": run.base.branch,
        },
        "agents": agents,
        "verify": run.verify,
        "state": run.state,
        "stage": run.stage,
        "block": run.block,
        "hold": run.hold,
        "interrupted": run.interrupted,
        "merge": {
            "state": run.merge.state, "commit": run.merge.commit, "conflicts": conflicts,
            "files": run.merge.files, "merged": run.merge.merged, "error": run.merge.error,
            "changes": run.merge.changes,
        },
        "verification": run.verification.as_ref().map(|v| json!({
            "passed": v.passed, "command": v.command, "exitCode": v.exit_code,
            "output": v.output, "at": v.at, "testsPassed": v.tests_passed,
            "testsFailed": v.tests_failed,
        })),
        "disposition": run.disposition,
        "applied": run.applied,
        "successor": run.successor,
        "notice": run.notice,
        "confirmedAt": run.confirmed_at,
        "stale": stale.is_some(),
        "stalePaths": stale.unwrap_or_default(),
        "createdAt": run.created_at,
        "updatedAt": run.updated_at,
        "seq": run.seq,
        "lastEvent": run.last_event,
    });
    if let Some(from) = &run.base.from {
        view["base"]["from"] = json!(from);
    }
    if let Some(rest) = run.rest() {
        view["rest"] = json!(rest);
    }
    view
}

/// What a failed attempt's card says (section 14.4), or null.
fn failure_of(agent: &Agent) -> Value {
    let attempt = &agent.attempt;
    if let Some(verify) = attempt.exit.get("verify").filter(|v| !v.is_null())
        && matches!(agent.state.as_str(), "failed")
    {
        let command = verify.get("command").and_then(Value::as_str).unwrap_or("");
        let code = verify.get("exitCode").and_then(Value::as_i64);
        return serde_json::to_value(text::attempt_stopped(attempt.number, command, code))
            .unwrap_or(Value::Null);
    }
    if let Some(error) = attempt.exit.get("error").filter(|e| !e.is_null()) {
        return error.clone();
    }
    // The previous attempt failed its check while this one retries.
    if let Some(previous) = agent.history.last()
        && attempt.reason.why == "retry"
        && let Some(verify) = previous.exit.get("verify").filter(|v| !v.is_null())
    {
        let command = verify.get("command").and_then(Value::as_str).unwrap_or("");
        let code = verify.get("exitCode").and_then(Value::as_i64);
        return serde_json::to_value(text::attempt_retrying(previous.number, command, code))
            .unwrap_or(Value::Null);
    }
    Value::Null
}

/// The view of a Run by ID, from `c`.
pub fn view_of(c: &Connection, id: &str) -> Result<Option<Value>> {
    Ok(load(c, id)?.map(|run| view(&run)))
}

/// The Runs of a workspace whose `seq` is in `(after, ceiling]`, for `journal.since`.
pub fn changed_since(
    c: &Connection,
    workspace: &str,
    after: i64,
    ceiling: i64,
) -> Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(
        "SELECT id FROM coderuns WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq",
    )?;
    let ids = stmt
        .query_map(params![workspace, after, ceiling], |r| {
            r.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for id in ids {
        if let Some(view) = view_of(c, &id)? {
            out.push(view);
        }
    }
    Ok(out)
}

/// One event of a Run as `coderun.events` returns it.
pub fn events(
    c: &Connection,
    run: &str,
    after: i64,
    limit: i64,
) -> Result<(Vec<Value>, i64, bool)> {
    let last: i64 = c.query_row("SELECT last_event FROM coderuns WHERE id=?1", [run], |r| {
        r.get(0)
    })?;
    let mut stmt = c.prepare_cached(
        "SELECT seq, at, kind, data FROM coderun_events WHERE run=?1 AND seq>?2
         ORDER BY seq LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(params![run, after, limit + 1], |r| {
            let data: String = r.get(3)?;
            Ok(json!({
                "seq": r.get::<_, i64>(0)?,
                "at": r.get::<_, i64>(1)?,
                "kind": r.get::<_, String>(2)?,
                "body": serde_json::from_str::<Value>(&data).unwrap_or(Value::Null),
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = i64::try_from(rows.len()).unwrap_or(0) > limit;
    let rows: Vec<Value> = rows
        .into_iter()
        .take(usize::try_from(limit).unwrap_or(0))
        .collect();
    Ok((rows, last, more))
}

/// A sentence for the timeline, kept in an event's data.
pub fn said(text: Coded) -> Value {
    serde_json::to_value(text).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// docs/desktop.md section 12.10.
    #[test]
    fn a_new_conversation_gets_what_the_person_wrote_to_its_own_agent_and_what_arrived() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            r#"CREATE TABLE coderuns(id TEXT, successor TEXT);
            CREATE TABLE coderun_attempts(run TEXT, agent TEXT, number INTEGER, session INTEGER);
            CREATE TABLE events(id INTEGER PRIMARY KEY, session INTEGER, kind TEXT, detail TEXT,
              summary_code TEXT);
            INSERT INTO coderuns VALUES('one', 'two'), ('two', NULL), ('other', NULL);
            INSERT INTO coderun_attempts VALUES('one', 'a', 1, 1), ('one', 'a', 2, 1), ('one', 'b', 1, 2),
              ('two', 'a', 1, NULL), ('two', 'a', 2, 3), ('two', 'b', 1, NULL), ('other', 'a', 1, 4);
            INSERT INTO events(id, session, kind, detail, summary_code) VALUES
              (1, 1, 'prompt', '{"text":"the task"}', NULL),
              (2, 2, 'prompt', '{"text":"the task"}', NULL),
              (3, 2, 'prompt', '{"text":"to the other agent"}', NULL),
              (4, 1, 'message', '{"text":"from the agent"}', NULL),
              (5, 1, 'prompt', '{"text":"first","sent":"More of LEMON, then first"}', NULL),
              (6, 1, 'prompt', '{"text":"from LEMON","by":"lemon"}', NULL),
              (7, 1, 'prompt', '{"text":"refused"}', '{"code":"summary.prompt.notDelivered"}'),
              (8, 1, 'prompt', '{"text":"second"}', '{"code":"summary.prompt.deliveryUnknown"}'),
              (9, 3, 'prompt', '{"text":"the task again","by":"lemon"}', NULL),
              (10, 3, 'prompt', '{"text":"third"}', NULL),
              (11, 4, 'prompt', '{"text":"another task"}', NULL),
              (12, 4, 'prompt', '{"text":"in another Run"}', NULL),
              (13, 3, 'prompt', '{"text":"not begun"}',
                '{"code":"summary.prompt.deliveryUnknown","args":{"start":true}}');"#,
        )
        .unwrap();
        let of = |run: &str, agent: &str| written_to(&c, run, agent).unwrap();
        let first = ["first", "second"];
        assert_eq!(of("one", "a"), first);
        assert_eq!(of("two", "a"), [first[0], first[1], "third"]);
        assert_eq!(of("two", "b"), ["to the other agent"]);
        assert_eq!(of("other", "b"), [""; 0]);
    }
}
