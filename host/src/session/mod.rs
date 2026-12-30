//! Driven sessions (docs/extension.md section 7): LEMON starts, steers, pauses, interrupts,
//! stops and resumes Claude Code and Codex, and pauses, stops and messages the sessions it only
//! observes through their control file (section 4.13).
//!
//! Each agent process has a `Driver` whose reader thread turns its output into facts and process
//! updates. They wait in a queue that the journal applies (`drain`): at the start of every session
//! method and on every spool pass of the host (250 ms), so the journal keeps one writer.
pub mod background;
pub mod claude;
pub mod codex;
pub mod control;
mod delivery;
mod driver;
mod fact;
mod lanes;
mod process;
pub(crate) mod refusal;
mod waiting;
mod writing;

pub(crate) use driver::CallError;
pub use driver::{PendingRequest, Process, Tool, session_state};
pub use fact::Fact;
pub(crate) use refusal::reported;
pub use waiting::go_on_with_messages;

use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    app::callfile,
    coded::Coded,
    domain::{digest, valid_id},
    hook::text::{self, To, Tools, Why},
    journal::{
        ENDED_AFTER, Journal, SLICE, Shared,
        answer::{decisions_text_with, instruction, invocation},
        internal,
    },
    mcp::server::Work,
    question::aside,
    rpc::{call, unsupported_method},
    transcript::attach::Reach,
};
use control::{ControlFile, read_control, write_control};
use delivery::Fate;
use driver::{ANSWER_LIMIT, Driver, Turn, now_ms};
use lanes::Lanes;
use refusal::invalid;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError, Weak},
    thread,
    time::{Duration, Instant},
};

/// At most this many driven sessions run at once (section 7.8).
pub const MAX_RUNNING: usize = 8;
/// How long a stop lets the command before it finish by itself, then how long that command may take
/// to give way.
const GIVE_WAY: Duration = Duration::from_millis(200);
/// When the host ends: after this long the agents that still run are ended with their group.
const AGENTS_WITHIN: Duration = Duration::from_secs(5);
/// What Continue sends without a text (section 7.1).
pub const CONTINUE: &str = "Continue.";

/// `Process.tools` (section 7.4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolsChoice {
    pub edit: String,
    pub bash: String,
    pub web: String,
}

impl Default for ToolsChoice {
    fn default() -> Self {
        Self {
            edit: "allow".to_owned(),
            bash: "ask".to_owned(),
            web: "ask".to_owned(),
        }
    }
}

impl ToolsChoice {
    fn valid(&self) -> bool {
        [&self.edit, &self.bash, &self.web]
            .iter()
            .all(|v| *v == "allow" || *v == "ask")
    }
}

/// A change of a driven session's process for the journal (section 7.1).
#[derive(Debug, Clone, PartialEq)]
pub struct ProcessUpdate {
    pub at: i64,
    /// The `Process` record.
    pub process: Value,
    /// The session state it implies.
    pub state: &'static str,
    /// The `session` event to append: its phase and reason.
    pub phase: Option<(&'static str, Option<String>)>,
    /// The agent's session ID once it is known (a Codex thread).
    pub agent_session: Option<String>,
    pub model: Option<String>,
    /// The turn ended: the running episode becomes `done` or `interrupted`.
    pub episode_end: Option<&'static str>,
}

/// A driven session to create (section 7.7).
#[derive(Debug, Clone)]
pub struct DrivenSession<'a> {
    pub cwd: &'a Path,
    pub actor: &'a str,
    /// The agent's own ID when LEMON chose it (Claude Code); `None` until a Codex thread answers.
    pub agent_session: Option<&'a str>,
    pub title: String,
    pub model: Option<String>,
    pub process: Value,
    pub run: Option<String>,
    pub at: i64,
}

/// What the session methods need to know about a stored session.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionBrief {
    pub id: i64,
    pub workspace: String,
    pub root: PathBuf,
    /// The folder of the session's tree.
    pub cwd: PathBuf,
    pub actor: String,
    pub agent_session: Option<String>,
    pub control: Option<String>,
    pub process: Option<Value>,
    pub state: String,
    /// When its last event came.
    pub updated: i64,
    /// A hook of LEMON has run in the session.
    pub hooked: bool,
    /// Its hooks wait for the person's trust in Codex (docs/extension.md section 19.4).
    pub hooks_missing: bool,
    /// The `pause` or `stop` that holds at its hooks now (docs/extension.md section 4.13).
    pub hold: Option<String>,
}

impl SessionBrief {
    /// Whether nothing LEMON has could pause, stop or tell the agent: it does not lead the session,
    /// and no pre-tool hook of it reads the control file (docs/extension.md section 4.13).
    pub fn out_of_reach(&self) -> bool {
        !self.hooked && !self.led()
    }

    /// Whether LEMON leads the session: by its stream, or through the daemon.
    pub fn led(&self) -> bool {
        matches!(self.control.as_deref(), Some("driven" | "attached"))
    }

    /// Whether the person holds the session at its hooks: it reads as paused, and `state` is what
    /// its agent does underneath.
    fn held(&self) -> bool {
        self.hold.as_deref() == Some("pause")
    }

    /// Whether nothing was heard of the session for so long that it reads as ended (section 3.1).
    fn silent(&self, now: i64) -> bool {
        now.saturating_sub(self.updated) >= ENDED_AFTER
    }

    /// Whether no turn of its agent runs, so that LEMON can go on with the session (section 4.13).
    pub(crate) fn turn_over(&self, now: i64) -> bool {
        matches!(self.state.as_str(), "idle" | "ended") || self.silent(now)
    }
}

/// What is known of a session. In the host of a window a conversation that was only opened again is at
/// rest (docs/desktop.md section 6.6).
pub(crate) fn brief(j: &Journal, session: i64, called_only: bool) -> ApiResult<SessionBrief> {
    let mut brief = j.session_brief(session)?;
    if called_only
        && !brief.led()
        && brief.state == "running"
        && only_opened(j.db(), session).map_err(internal)?
    {
        brief.state = "idle".to_owned();
    }
    Ok(brief)
}

/// Whether the last thing that a session did was to be opened again: its last turn is over, and no new
/// one began.
pub(crate) fn only_opened(db: &Connection, session: i64) -> anyhow::Result<bool> {
    let last: Option<Option<String>> = db
        .prepare_cached(
            "SELECT CASE WHEN kind='session' THEN detail END FROM events WHERE session=?1
             ORDER BY at DESC, id DESC LIMIT 1",
        )?
        .query_row([session], |row| row.get(0))
        .optional()?;
    Ok(last.flatten().is_some_and(|detail| {
        serde_json::from_str::<Value>(&detail)
            .is_ok_and(|detail| detail["phase"] == "start" && detail["reason"] == "resume")
    }))
}

/// Whether a hook of LEMON runs before each tool call of a session LEMON does not lead, so that a pause
/// and a stop hold there. In the host of a window its call says so (docs/inside.md section 3).
pub(crate) fn holds(journal: &Shared, brief: &SessionBrief) -> bool {
    let called = || {
        brief
            .agent_session
            .as_deref()
            .is_some_and(|conversation| callfile::holds(journal.root(), &brief.actor, conversation))
    };
    brief.hooked || journal.called_only() && called()
}

/// What a driven stream reported about usage (docs/extension.md section 17.1 and 17.2).
#[derive(Debug)]
pub enum UsageUpdate {
    /// One `Update` of the `usage::claude::Stream` of a Claude Code session: a message's usage,
    /// the turn's result, or the billing of `system/init`.
    Claude(crate::usage::claude::Update),
    /// `thread/tokenUsage/updated` of a Codex thread, with the session's model. `subagent` is the
    /// thread when it is not the session's own.
    Codex {
        snapshot: crate::usage::codex::Snapshot,
        model: Option<String>,
        subagent: Option<String>,
    },
    /// The account's billing: `account/read` or `account/updated`.
    Billing(&'static str),
}

/// Work for the journal from the reader threads.
#[derive(Debug)]
pub enum Op {
    /// What the steps reader found in a line (docs/extension.md section 9.2), queued before the
    /// facts of the same line so that the events the line stores belong to its steps.
    Steps {
        session: i64,
        parsed: crate::steps::Parsed,
    },
    Facts {
        session: i64,
        at: i64,
        facts: Vec<Fact>,
    },
    Process {
        session: i64,
        update: ProcessUpdate,
    },
    /// The agent asked the person something and goes on working (docs/desktop.md section 7.4).
    Aside {
        session: i64,
        at: i64,
        asked: aside::Asked,
    },
    /// The person's message `text` is their answer to such questions.
    Replied {
        session: i64,
        at: i64,
        id: String,
        text: String,
        replies: Vec<aside::Reply>,
    },
    /// A turn of Codex is over: from now on another message of the person closes what it asked so.
    TurnOver {
        session: i64,
        at: i64,
    },
    /// Tokens, cost, context or billing (section 17), stored in one transaction with
    /// `usage::claude::apply` and `usage::codex::apply`.
    Usage {
        session: i64,
        at: i64,
        update: UsageUpdate,
    },
    /// The text the agent writes now, or `None` when it writes nothing (section 6.4).
    Writing {
        session: i64,
        now: Option<Value>,
    },
    /// What became of the message of the prompt event `event` (section 7.1).
    Delivery {
        tool: Tool,
        event: i64,
        fate: Fate,
    },
    /// The message of the prompt event `event` came after the turn it was written into, and begins the
    /// next one.
    NextTurn {
        event: i64,
        at: i64,
    },
}

/// Stores what the steps reader of a driven stream found, in one transaction.
fn store_steps(j: &mut Journal, session: i64, parsed: &crate::steps::Parsed) -> ApiResult<()> {
    j.transact(|c| crate::steps::record_parsed(c, session, parsed).map(|_| ()))
        .map_err(crate::journal::internal)
}

/// Stores the facts of a driven stream. A message of the person closes the questions an agent asked in
/// a turn that is over (docs/desktop.md section 7.4).
fn store_facts(j: &mut Journal, session: i64, at: i64, facts: &[Fact]) -> ApiResult<()> {
    if facts.iter().any(|fact| matches!(fact, Fact::Prompt { .. })) {
        j.transact(|c| aside::wrote(c, session, at))
            .map_err(internal)?;
    }
    j.driven_facts(session, at, facts)
}

/// Stores one usage report of a driven stream.
fn store_usage(j: &mut Journal, session: i64, at: i64, update: &UsageUpdate) -> ApiResult<()> {
    use crate::usage::{
        claude, codex,
        store::{Extras, refresh},
    };
    j.transact(|c| match update {
        UsageUpdate::Claude(update) => claude::apply(c, session, at, update),
        UsageUpdate::Codex {
            snapshot,
            model,
            subagent,
        } => {
            let model = model.as_deref();
            match subagent {
                None => codex::apply(c, session, at, "stream", snapshot, model, None),
                Some(thread) => {
                    codex::apply_subagent(c, session, at, "stream", thread, snapshot, model)
                }
            }
            .map(|_| ())
        }
        UsageUpdate::Billing(kind) => refresh(
            c,
            session,
            &Extras {
                billing: Some(kind),
                ..Extras::default()
            },
        ),
    })
    .map_err(crate::journal::internal)
}

/// What the transcript module does for the Codex sessions attached to the shared daemon
/// (docs/extension.md section 11.6): the sessions this module does not drive but can still
/// message, interrupt, pause and continue.
pub trait Attached {
    /// Whether `session` is attached to the daemon now.
    fn attached(&self, session: i64) -> bool;
    /// `turn/steer` during a turn, `turn/start` when idle; its prompt is stored before it is sent.
    fn send_message(&self, journal: &Shared, session: i64, text: &str) -> Result<(), String>;
    /// `turn/interrupt` of the running turn.
    fn interrupt(&self, session: i64) -> Result<(), String>;
    /// Whether a turn runs (a message steers it).
    fn turn_running(&self, session: i64) -> bool;
    /// `session.pause` at the pause point of section 7.1, through the daemon.
    fn pause(&self, journal: &Shared, session: i64) -> Result<(), String>;
    /// Whether the session is paused.
    fn paused(&self, session: i64) -> bool;
    /// Whether a pause waits for the turn to end.
    fn pausing(&self, session: i64) -> bool;
    /// `session.continue`: `text` as `turn/start`, its episode `via` `"resume"`.
    fn resume_turn(&self, journal: &Shared, session: i64, text: &str) -> Result<(), String>;
}

impl Attached for crate::transcript::Transcripts {
    fn attached(&self, session: i64) -> bool {
        crate::transcript::Transcripts::attached(self, session)
    }

    fn send_message(&self, journal: &Shared, session: i64, text: &str) -> Result<(), String> {
        crate::transcript::Transcripts::send_message(self, journal, session, text)
    }

    fn interrupt(&self, session: i64) -> Result<(), String> {
        crate::transcript::Transcripts::interrupt(self, session)
    }

    fn turn_running(&self, session: i64) -> bool {
        crate::transcript::Transcripts::turn_running(self, session)
    }

    fn pause(&self, journal: &Shared, session: i64) -> Result<(), String> {
        crate::transcript::Transcripts::pause(self, journal, session)
    }

    fn paused(&self, session: i64) -> bool {
        crate::transcript::Transcripts::paused(self, session)
    }

    fn pausing(&self, session: i64) -> bool {
        crate::transcript::Transcripts::pausing(self, session)
    }

    fn resume_turn(&self, journal: &Shared, session: i64, text: &str) -> Result<(), String> {
        crate::transcript::Transcripts::resume_turn(self, journal, session, text)
    }
}

/// Waits until the daemon has ended the turn of an attached session that a pause asked it to
/// interrupt (section 7.1). An error when it has not `within` that time, when the session left the
/// daemon meanwhile, or when the wait `gives_way` to a stop.
fn wait_paused(
    attached: &dyn Attached,
    session: i64,
    within: Duration,
    gives_way: impl Fn() -> bool,
) -> ApiResult<()> {
    let until = Instant::now() + within;
    while !attached.paused(session) {
        if !attached.attached(session) || gives_way() || Instant::now() >= until {
            return Err(no_safe_point("attached"));
        }
        thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

/// Only the Revert engine asks for the pause point, and says in its own words that it was not reached.
fn no_safe_point(state: &str) -> ApiError {
    invalid(format!(
        "The session did not reach a safe point to pause (state {state})."
    ))
}

/// The attached session a command is for: an attached one is never driven, so a driven session
/// is not asked.
fn attached_for<'a>(
    attached: Option<&'a dyn Attached>,
    brief: &SessionBrief,
) -> Option<&'a dyn Attached> {
    attached.filter(|a| brief.control.as_deref() != Some("driven") && a.attached(brief.id))
}

/// Whether an attached session is paused: by a pause of this host, or as the journal says when no
/// turn runs (a pause that a restarted host still shows).
fn attached_paused(attached: &dyn Attached, brief: &SessionBrief) -> bool {
    attached.paused(brief.id) || (brief.state == "paused" && !attached.turn_running(brief.id))
}

/// What the module keeps for one host root.
pub struct Inner {
    root: PathBuf,
    queue: Mutex<Vec<Op>>,
    agents: Mutex<Agents>,
    recovered: Mutex<bool>,
    /// The commands with one change ID, one after the other: the first runs, the others take its
    /// answer.
    changes: Lanes<String>,
    /// The commands of one session, in the order they came; those of other sessions never wait.
    lanes: Lanes<i64>,
    /// One applier of the queue at a time: a batch is taken and stored under it, so that two
    /// threads (the spool pass and a command) never store their batches out of order.
    applying: Mutex<()>,
    /// Where Codex approval requests go (docs/extension.md section 8.3), once the host wired it.
    approvals: Mutex<Option<crate::approval::Bridge>>,
    /// The journal of the host, once the host wired it: for what a pass begins and does not wait for.
    journal: Mutex<Weak<Shared>>,
    /// The sessions LEMON goes on with now because of a message that waited (`waiting`).
    going_on: Mutex<HashSet<i64>>,
}

/// The agent processes of a host.
#[derive(Default)]
struct Agents {
    running: HashMap<i64, Arc<Driver>>,
    /// Starts and resumes that have no process yet: they count for `MAX_RUNNING`.
    starting: usize,
    /// The host ends: nothing starts any more.
    closing: bool,
}

/// The place of one agent among `MAX_RUNNING`, held from before its login check until its process
/// is there. A start that fails gives it back.
struct Slot {
    inner: Arc<Inner>,
}

impl Slot {
    /// The process is there: `driver` holds the place from now on.
    fn fill(self, driver: &Arc<Driver>) {
        self.inner
            .agents()
            .running
            .insert(driver.session(), Arc::clone(driver));
        // A process that ended before it was listed had nothing to forget then.
        if driver.lock().exited {
            self.inner.forget(driver);
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.inner.agents().starting -= 1;
    }
}

impl Inner {
    fn new(root: &Path) -> Inner {
        Inner {
            root: root.to_path_buf(),
            queue: Mutex::new(Vec::new()),
            agents: Mutex::new(Agents::default()),
            recovered: Mutex::new(false),
            changes: Lanes::new(),
            lanes: Lanes::new(),
            applying: Mutex::new(()),
            approvals: Mutex::new(None),
            journal: Mutex::new(Weak::new()),
            going_on: Mutex::new(HashSet::new()),
        }
    }

    fn agents(&self) -> MutexGuard<'_, Agents> {
        self.agents.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the host ends.
    fn closing(&self) -> bool {
        self.agents().closing
    }

    /// Whether what waits for the agent of `session` gives way: a stop of the session stands
    /// behind it, or the host ends.
    fn gives_way(&self, session: i64) -> bool {
        self.closing() || self.lanes.stop_waits(&session)
    }

    /// The refusal of a command that gave way.
    fn gave_way(&self) -> ApiError {
        if self.closing() {
            refusal::host_stopping()
        } else {
            refusal::stopped()
        }
    }

    fn push(&self, op: Op) {
        let mut queue = self.queue.lock().unwrap_or_else(PoisonError::into_inner);
        // Only the newest text that is being written matters: an older one still waits here when
        // the journal is busy.
        if let (Op::Writing { session, .. }, Some(Op::Writing { session: last, .. })) =
            (&op, queue.last())
            && session == last
        {
            queue.pop();
        }
        queue.push(op);
    }

    /// Forgets a driver whose process has ended.
    fn forget(&self, driver: &Arc<Driver>) {
        let running = &mut self.agents().running;
        let session = driver.session();
        if running
            .get(&session)
            .is_some_and(|d| Arc::ptr_eq(d, driver))
        {
            running.remove(&session);
        }
    }

    fn approvals(&self) -> Option<crate::approval::Bridge> {
        self.approvals
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn driver(&self, session: i64) -> Option<Arc<Driver>> {
        self.agents().running.get(&session).cloned()
    }

    /// Whether this is the host of a window (docs/desktop.md section 6.8).
    fn of_window(&self) -> bool {
        self.journal
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .upgrade()
            .is_some_and(|journal| journal.called_only())
    }

    /// Applies the queue to the journal. The first call of a host recovers the sessions an
    /// earlier host left (section 7.8).
    fn apply(&self, shared: &Shared) {
        self.apply_between(shared, &|| {});
    }

    /// `apply`, calling `between` after each batch is taken from the queue and before it is
    /// stored (a seam for the test of the order).
    fn apply_between(&self, shared: &Shared, between: &dyn Fn()) {
        let _applying = self.applying.lock().unwrap_or_else(PoisonError::into_inner);
        {
            let mut recovered = self
                .recovered
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if !*recovered {
                *recovered = true;
                if shared.root().join("journal.sqlite").exists() {
                    // Their processes are gone, and so is who asked what they left waiting.
                    let recovered = crate::approval::waits::end_left_by_host(shared, now_ms())
                        .and_then(|()| {
                            shared.with(|j| {
                                writing::forget(j)?;
                                j.recover_driven(now_ms())
                            })
                        });
                    if let Err(error) = recovered {
                        eprintln!(
                            "LEMON host: driven sessions were not recovered: {}",
                            error.message
                        );
                    }
                }
            }
        }
        loop {
            let mut ops: Vec<Op> =
                std::mem::take(&mut *self.queue.lock().unwrap_or_else(PoisonError::into_inner));
            if ops.is_empty() {
                return;
            }
            between();
            // A slice at a time, each with one commit: an agent that writes hundreds of files in a
            // row keeps nobody else from the journal (section 5.1).
            while !ops.is_empty() {
                let applied = shared.with(|j| j.batch(|j| Ok(store_slice(j, &ops))));
                match applied {
                    Ok(stored) => drop(ops.drain(..stored)),
                    Err(error) => {
                        eprintln!("LEMON host: driven session events wait: {}", error.message);
                        // Keep them for the next pass.
                        let mut queue = self.queue.lock().unwrap_or_else(PoisonError::into_inner);
                        let later = std::mem::take(&mut *queue);
                        *queue = ops;
                        queue.extend(later);
                        return;
                    }
                }
            }
        }
    }
}

/// Stores the first of `ops`, for about `SLICE` and at least one. Returns how many they were.
fn store_slice(j: &mut Journal, ops: &[Op]) -> usize {
    let until = Instant::now() + SLICE;
    for (n, op) in ops.iter().enumerate() {
        let done = match op {
            Op::Steps { session, parsed } => store_steps(j, *session, parsed),
            Op::Facts { session, at, facts } => store_facts(j, *session, *at, facts),
            Op::Aside { session, at, asked } => j
                .transact(|c| aside::ask(c, *session, *at, asked))
                .map_err(internal),
            Op::Replied {
                session,
                at,
                id,
                text,
                replies,
            } => j
                .transact(|c| aside::reply(c, *session, *at, replies))
                .map_err(internal)
                .and_then(|ours| {
                    if ours {
                        return Ok(());
                    }
                    let (id, text) = (Some(id.clone()), text.clone());
                    store_facts(j, *session, *at, &[Fact::Prompt { id, text }])
                }),
            Op::TurnOver { session, at } => j
                .transact(|c| aside::turn_over(c, *session, *at))
                .map_err(internal),
            Op::Process { session, update } => j.driven_process(*session, update),
            Op::Usage {
                session,
                at,
                update,
            } => store_usage(j, *session, *at, update),
            Op::Writing { session, now } => writing::store(j, *session, now.as_ref()),
            Op::Delivery { tool, event, fate } => delivery::mark(j, *tool, *event, *fate),
            Op::NextTurn { event, at } => delivery::begins_next(j, *event, *at),
        };
        if let Err(error) = done {
            eprintln!(
                "LEMON host: a driven session event was not stored: {}",
                error.message
            );
        }
        if Instant::now() >= until {
            return n + 1;
        }
    }
    ops.len()
}

/// The modules of every host of this process, by root, so that the spool pass finds the queue.
static REGISTRY: Mutex<Vec<(PathBuf, Weak<Inner>)>> = Mutex::new(Vec::new());

/// Wires `revert.apply` to this module's pause (docs/extension.md section 13.5).
/// The host calls it where it builds both, in `Host::open_with` (`host/src/rpc.rs`):
/// apply pauses a running session and waits for the pause point before it writes.
struct RevertPauser {
    sessions: Sessions,
    journal: Arc<Shared>,
}

impl crate::revert::Pauser for RevertPauser {
    fn pause(&self, session: i64, change: &str, within: Duration) -> Result<(), String> {
        self.sessions
            .pause_until(&self.journal, session, change, within)
    }
}

pub fn wire_revert_pauser(
    sessions: &Sessions,
    journal: Arc<Shared>,
    reverts: &crate::revert::Reverts,
) {
    reverts.set_pauser(Arc::new(RevertPauser {
        sessions: sessions.handle(),
        journal,
    }));
}

/// What the approvals module asks of the driven and attached sessions (docs/extension.md sections
/// 8.2, 8.3 and 11.6). It holds the sessions weakly: the bridge it feeds lives in the sessions' own
/// state. An attached session is reached through the transcript module of the same host.
struct ApprovalSessions {
    inner: Weak<Inner>,
    journal: Arc<Shared>,
}

impl ApprovalSessions {
    fn sessions(&self) -> Option<Sessions> {
        self.inner.upgrade().map(|inner| Sessions {
            inner,
            owns_processes: false,
        })
    }
}

impl crate::approval::Driven for ApprovalSessions {
    fn answer(&self, session: i64, id: &Value, result: &str) -> bool {
        self.sessions()
            .is_some_and(|s| s.answer_request(session, id, result))
    }

    fn decide(&self, session: i64, id: &Value, result: &str) -> Reach {
        let attached = self.sessions().and_then(|s| s.attached_of(session));
        match attached {
            Some(daemon) => daemon.decide_request(session, id, result),
            None if self.answer(session, id, result) => Reach::Here,
            None => Reach::Over,
        }
    }

    fn reach(&self, session: i64, id: &Value) -> Reach {
        // The process of a driven session asks on the one pipe it has.
        let Some(sessions) = (self.sessions()).filter(|s| s.inner.driver(session).is_none()) else {
            return Reach::Here;
        };
        crate::transcript::of_root(&sessions.inner.root)
            .map_or(Reach::Here, |daemon| daemon.reach(session, id))
    }

    fn interrupt(&self, session: i64) -> Result<(), String> {
        let sessions = self.sessions().ok_or("The host is stopping.")?;
        if let Some(attached) = sessions.attached_of(session) {
            // The TUI owns the process: the turn ends, the session goes on (section 11.6).
            return attached.interrupt(session);
        }
        sessions
            .interrupt(&self.journal, None, session)
            .map_err(|e| e.message)
    }

    fn steer(&self, session: i64, text: &str) -> Result<bool, String> {
        let sessions = self.sessions().ok_or("The host is stopping.")?;
        if let Some(attached) = sessions.attached_of(session) {
            if !attached.turn_running(session) {
                return Ok(false);
            }
            attached.send_message(&self.journal, session, text)?;
            return Ok(true);
        }
        sessions.steer_running(&self.journal, session, text)
    }

    fn attached(&self, session: i64) -> bool {
        self.sessions()
            .is_some_and(|s| s.attached_of(session).is_some())
    }

    fn waiting(&self, waiting: &HashSet<i64>) {
        let Some(sessions) = self.sessions() else {
            return;
        };
        let drivers: Vec<Arc<Driver>> = sessions.inner.agents().running.values().cloned().collect();
        for driver in drivers {
            driver.asked(waiting.contains(&driver.session()));
        }
    }
}

/// Wires the approvals module to this module (docs/extension.md section 8.3), which gets the journal
/// of the host with it. The host calls it where it builds both, in `Host::open_with`
/// (`host/src/rpc.rs`).
pub fn wire_approvals(
    sessions: &Sessions,
    journal: Arc<Shared>,
    approvals: &crate::approval::Approvals,
) {
    let driven = Arc::new(ApprovalSessions {
        inner: Arc::downgrade(&sessions.inner),
        journal: Arc::clone(&journal),
    });
    *sessions
        .inner
        .journal
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Arc::downgrade(&journal);
    let bridge = approvals.connect(journal, driven);
    *sessions
        .inner
        .approvals
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(bridge);
}

/// The approvals bridge of the host of `root` in this process: the Codex sessions attached to the
/// shared daemon hand their requests to it, like driven ones (docs/extension.md section 11.6).
pub fn bridge_of(root: &Path) -> Option<crate::approval::Bridge> {
    inner_of(root)?.approvals()
}

/// This module's state in the host of `root` in this process.
fn inner_of(root: &Path) -> Option<Arc<Inner>> {
    REGISTRY
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .rev()
        .find(|(r, _)| r == root)
        .and_then(|(_, inner)| inner.upgrade())
}

/// Hands the agent of `session` the person's answer to a question it did not wait for (docs/desktop.md
/// section 7.4), into the running turn, else as the start of one. The answer is no prompt: the caller
/// stored it, and nothing of it is stored here.
pub(crate) fn reply(journal: &Shared, session: i64, text: &str) -> ApiResult<()> {
    let sessions = Sessions {
        inner: inner_of(journal.root()).ok_or_else(refusal::host_stopping)?,
        owns_processes: false,
    };
    sessions.inner.apply(journal);
    let place = sessions.inner.lanes.enter(session, false);
    place.wait();
    let sent = sessions.reply(journal, session, text);
    sessions.inner.apply(journal);
    sent
}

/// The refusal of a message the agent got and did not confirm.
pub(crate) fn unconfirmed() -> ApiError {
    refusal::unanswered(Tool::Codex)
}

/// The refusal of an answer that cannot reach the shared daemon of Codex.
pub(crate) fn no_daemon() -> ApiError {
    refusal::attached(crate::transcript::attach::NOT_CONNECTED.to_owned())
}

/// Stops a session that was started in the app, as `session.stop` does (`app.stop`, docs/desktop.md
/// section 12.10).
pub(crate) fn stop_started(journal: &Shared, session: i64, change: &str) -> ApiResult<()> {
    let Some(inner) = inner_of(journal.root()) else {
        // Without its module no agent of LEMON runs.
        return Ok(());
    };
    let sessions = Sessions {
        inner,
        owns_processes: false,
    };
    let params = json!({ "session": session, "change": change });
    call_method(&sessions, journal, "session.stop", &params, now_ms()).map(drop)
}

/// The session layer as code Runs reach it (docs/extension.md section 14.3): their agents are
/// driven sessions started, sent to, paused, resumed and stopped through `call_method`.
struct RunSessions {
    inner: Weak<Inner>,
}

impl crate::coderun::Driven for RunSessions {
    /// A Run that ends its agents' sessions itself passes `reason` with `session.stop`
    /// (section 7.1), `retry: true` with the `session.send` of its own retry (section 14.3), so
    /// that the prompt reads as LEMON's (`LEMON asked again: …`, section 9.4), and its ID as `run`
    /// with `session.start`, there also `several` when others have the task and `after`, what
    /// LEMON tells the agent after it (docs/desktop.md section 7.14). All are taken out here, so the methods' params stay as section 22.1
    /// states them and a client can never send one: a message from the composer is always the
    /// person's.
    fn call(&self, journal: &Shared, method: &str, params: &Value) -> ApiResult<Value> {
        let inner = self
            .inner
            .upgrade()
            .ok_or_else(|| fail(ErrorKind::Unsupported, "The host is stopping."))?;
        let sessions = Sessions {
            inner,
            owns_processes: false,
        };
        let mut params = params.clone();
        let mut own = |of: &str, name: &str| {
            let params = params.as_object_mut().filter(|_| method == of)?;
            params.remove(name)
        };
        let text = |v: Value| v.as_str().map(str::to_owned);
        let internal = Internal {
            reason: own("session.stop", "reason").and_then(text),
            by: (own("session.send", "retry") == Some(Value::Bool(true))).then_some("lemon"),
            of_run: true,
            run: own("session.start", "run").and_then(text),
            several: own("session.start", "several") == Some(Value::Bool(true)),
            after: own("session.start", "after").and_then(text),
        };
        let answer = dispatch(
            &sessions,
            None,
            journal,
            method,
            &params,
            internal,
            now_ms(),
        );
        if answer.is_err() && sessions.inner.closing() {
            // The host ends, which is no failure of the Run: it hears nothing, so the next host
            // finds it as it is and says that it was interrupted (section 14.5).
            thread::sleep(Duration::from_secs(30));
        }
        answer
    }

    fn catch_up(&self, journal: &Shared, sessions: &BTreeSet<i64>) {
        let Some(inner) = self.inner.upgrade() else {
            return;
        };
        let driver = |session: &i64| inner.agents().running.get(session).cloned();
        let drivers: Vec<Arc<Driver>> = sessions.iter().filter_map(driver).collect();
        // What a line says is in the queue once its reader has let go of the driver.
        drivers.iter().for_each(|driver| drop(driver.lock()));
        inner.apply(journal);
    }
}

/// Wires code Runs to this module. The host calls it where it builds both, in `Host::open_with`
/// (`host/src/rpc.rs`).
pub fn wire_coderuns(
    sessions: &Sessions,
    journal: Arc<Shared>,
    coderuns: &crate::coderun::CodeRuns,
) {
    coderuns.connect(
        journal,
        Arc::new(RunSessions {
            inner: Arc::downgrade(&sessions.inner),
        }),
    );
}

/// Applies what the driven sessions of `shared`'s root reported (called by the spool pass).
pub fn drain(shared: &Shared) {
    let found = {
        let mut registry = REGISTRY.lock().unwrap_or_else(PoisonError::into_inner);
        registry.retain(|(_, inner)| inner.strong_count() > 0);
        registry
            .iter()
            .rev()
            .find(|(root, _)| root == shared.root())
            .and_then(|(_, inner)| inner.upgrade())
    };
    if let Some(inner) = found {
        inner.apply(shared);
    }
}

/// What this module keeps while the host runs.
pub struct Sessions {
    inner: Arc<Inner>,
    /// The value the host owns ends its agents on drop. A copy held by the revert pauser does not.
    owns_processes: bool,
}

impl Drop for Sessions {
    fn drop(&mut self) {
        if !self.owns_processes {
            return;
        }
        // The host goes: its agents go with it (their stdin closes too).
        let drivers: Vec<Arc<Driver>> = self.inner.agents().running.values().cloned().collect();
        for driver in drivers {
            driver.end_group();
            driver.close_stdin();
        }
    }
}

/// The params of each method (docs/extension.md section 22.1).
fn params_of(method: &str) -> &'static [&'static str] {
    match method {
        "session.continue" => &["session", "text", "change"],
        "session.interrupt" => &["session", "change"],
        "session.list" => &["workspace", "host"],
        "session.pause" => &["session", "change"],
        "session.resume" => &["session", "change"],
        "session.send" => &["session", "text", "change"],
        "session.show" => &["session"],
        "session.start" => &[
            "workspace",
            "tool",
            "mode",
            "prompt",
            "cwd",
            "model",
            "effort",
            "tools",
            "change",
        ],
        "session.stop" => &["session", "change"],
        "session.tools" => &["session", "tools", "change"],
        _ => &[],
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartParams {
    workspace: String,
    tool: String,
    mode: String,
    prompt: String,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    #[serde(default)]
    tools: Option<ToolsChoice>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendParams {
    session: i64,
    text: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionParams {
    session: i64,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContinueParams {
    session: i64,
    #[serde(default)]
    text: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListParams {
    #[serde(default)]
    workspace: Option<String>,
    #[serde(default)]
    host: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ShowParams {
    session: i64,
}

/// What an agent of work that was started in the app knows before the person's words: the text of
/// docs/desktop.md section 5.4 with the plan of the project. `None` in a host without a window.
fn opened(journal: &Shared, workspace: &str, tool: Tool) -> ApiResult<Option<String>> {
    if !journal.called_only() {
        return Ok(None);
    }
    let plan = journal.with(|j| {
        let plan = crate::plan::store::current(j.db(), workspace).map_err(internal)?;
        plan.map(serde_json::to_value).transpose().map_err(internal)
    })?;
    // It has LEMON's tools, so the text names no command and needs no conversation for it.
    let to = To {
        root: journal.root(),
        agent: tool.actor(),
        conversation: "",
    };
    Ok(Some(text::opened(
        &to,
        Why::Started,
        Tools::On,
        plan.as_ref(),
    )))
}

/// What an agent knows before the first words to it: LEMON itself, and the decisions of the project.
fn before_all(journal: &Shared, workspace: &str, tool: Tool, cwd: &Path) -> ApiResult<Vec<String>> {
    let bin = lemon_bin(journal.root());
    let decisions = decisions_text_with(
        journal.root(),
        cwd,
        &instruction(&invocation(&slashes(&bin), false, cfg!(windows))),
    );
    let opened = opened(journal, workspace, tool)?;
    Ok(opened.into_iter().chain(decisions).collect())
}

/// The first words to a conversation that never began: what the session was begun with, once more, and
/// the message that begins it now. What did not arrive in between is with the person again, who may
/// have written it anew.
fn begins_again(
    journal: &Shared,
    brief: &SessionBrief,
    tool: Tool,
    cwd: &Path,
    written: Option<String>,
) -> ApiResult<String> {
    let mut parts = before_all(journal, &brief.workspace, tool, cwd)?;
    let first = journal.with(|j| delivery::first(j.db(), brief.id))?;
    let begun = crate::coderun::begun_with(journal, brief.id)?;
    // The person can send the first words again themselves.
    let written = written.filter(|text| text.trim() != first.trim());
    parts.push(begun.unwrap_or(first));
    parts.extend(written);
    Ok(parts.join("\n\n"))
}

/// Whether a message has 1 to 20000 characters.
fn fits(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= 20_000
}

fn check_message(text: &str) -> ApiResult<()> {
    if fits(text) {
        Ok(())
    } else {
        Err(refusal::message_length())
    }
}

/// The program the agent's MCP server and hooks run: `<root>/bin/lemonade-host`, else this one.
fn lemon_bin(root: &Path) -> PathBuf {
    let installed = root
        .join("bin")
        .join(format!("lemonade-host{}", std::env::consts::EXE_SUFFIX));
    if installed.is_file() {
        return installed;
    }
    std::env::current_exe().unwrap_or(installed)
}

fn slashes(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// The first line of a message, as a title.
fn title_of(text: &str) -> String {
    let title = crate::journal::title_line(text);
    if title.is_empty() {
        "Session".to_owned()
    } else {
        title
    }
}

/// How a driven process is started.
struct Launch<'a> {
    tool: Tool,
    /// The session it runs, `None` for a new one.
    session: Option<i64>,
    cwd: &'a Path,
    program: &'a Path,
    /// The agent's own session.
    agent_session: Option<String>,
    /// The agent has that session already and resumes it.
    resume: bool,
    model: Option<String>,
    effort: Option<String>,
    tools: ToolsChoice,
    mode: String,
    /// The agent of a code Run.
    of_run: bool,
    /// The Run of a new session.
    run: Option<&'a str>,
    /// What the session is in the app, `None` in a host without a window.
    work: Option<Work>,
}

/// How an agent's MCP server and hooks find the host: the program and the root, with `/`.
struct Lemon {
    bin: String,
    root: String,
}

/// The message a process starts with.
struct First<'a> {
    /// The person's words.
    text: &'a str,
    /// What the agent gets.
    sent: &'a str,
    via: &'static str,
    by: Option<&'static str>,
}

/// Why a start did not get its agent to work.
enum Unstarted {
    /// The process answered with something else, or not at all: it is ended with this error.
    Failed(Coded),
    /// Its process ended by itself, with its own error.
    Ended,
    /// A stop waits, or the host ends: who asked for that ends the process.
    GaveWay,
}

impl Unstarted {
    fn of(tool: Tool, error: CallError) -> Unstarted {
        match error {
            CallError::Refused {
                code: Some(-32601), ..
            } => Unstarted::Failed(refusal::too_old(tool)),
            CallError::Refused { message, .. } => {
                Unstarted::Failed(refusal::protocol_error(tool, &message))
            }
            CallError::Silent => Unstarted::Failed(refusal::protocol_error(
                tool,
                &format!("{} did not answer.", tool.label()),
            )),
            CallError::Gone => Unstarted::Ended,
            CallError::GaveWay => Unstarted::GaveWay,
        }
    }
}

impl Sessions {
    pub fn new(root: &Path) -> Sessions {
        let inner = Arc::new(Inner::new(root));
        REGISTRY
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push((root.to_path_buf(), Arc::downgrade(&inner)));
        Sessions {
            inner,
            owns_processes: true,
        }
    }

    /// A copy that shares the drivers and does not end them when dropped.
    fn handle(&self) -> Sessions {
        Sessions {
            inner: Arc::clone(&self.inner),
            owns_processes: false,
        }
    }

    /// Ends the driven sessions because the host ends, as `session.stop` ends them with shorter
    /// limits (sections 2.3 and 7.2), while the host still answers them: an agent that finds no
    /// host starts one (section 10.4). A start that waits gives way and nothing starts any more.
    /// Returns when every agent is gone and what they said is stored.
    pub fn close(&self, journal: &Shared) {
        let until = Instant::now() + AGENTS_WITHIN;
        let mut agents: Vec<Arc<Driver>> = Vec::new();
        loop {
            let starting = {
                let mut now = self.inner.agents();
                now.closing = true;
                for driver in now.running.values() {
                    if !agents.iter().any(|d| Arc::ptr_eq(d, driver)) {
                        agents.push(Arc::clone(driver));
                    }
                }
                now.starting
            };
            for driver in &agents {
                driver.release();
                driver.stop_with_host();
            }
            if starting == 0 && agents.iter().all(|d| d.gone()) {
                break;
            }
            if Instant::now() >= until {
                for driver in agents.iter().filter(|d| !d.gone()) {
                    driver.kill();
                    driver.wait_until(Duration::from_millis(500), |st| st.exited);
                }
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        self.inner.apply(journal);
    }

    /// `session.pause`, then waits until the process state is `paused` (section 7.1 and 13.5): that of
    /// a driven session, or of one attached to the Codex daemon, whose turn has to end first.
    /// The same `change` returns without pausing again. `Err` is the reason it could not.
    fn pause_until(
        &self,
        journal: &Shared,
        session: i64,
        change: &str,
        within: Duration,
    ) -> Result<(), String> {
        let params = json!({ "session": session, "change": change });
        self.once(journal, "session.pause", &params, change, now_ms(), || {
            let place = self.inner.lanes.enter(session, false);
            place.wait();
            let attached = self.attached_of(session);
            let attached = attached.as_ref().map(|t| t as &dyn Attached);
            self.pause(journal, attached, session)?;
            if let Some(attached) = attached {
                wait_paused(attached, session, within, || self.inner.gives_way(session))?;
            } else if let Some(driver) = self.inner.driver(session) {
                driver.wait_until(within, |st| {
                    matches!(
                        st.process.state,
                        "paused" | "ended" | "failed" | "interrupted"
                    ) || st.exited
                        || self.inner.gives_way(session)
                });
                let state = driver.lock().process.state;
                if state != "paused" {
                    return Err(no_safe_point(state));
                }
            }
            self.view(journal, session, now_ms())
        })
        .map(|_| ())
        .map_err(|e| e.message)
    }

    /// The host root this module belongs to.
    pub fn root(&self) -> &Path {
        &self.inner.root
    }

    /// The Codex server requests of a driven or attached session that wait for the person
    /// (sections 8.3, 10.3 and 11.6).
    pub fn pending_requests(&self, session: i64) -> Vec<PendingRequest> {
        if let Some(driver) = self.inner.driver(session) {
            return driver.lock().requests.clone();
        }
        self.attached_of(session)
            .map(|attached| {
                attached
                    .pending_requests(session)
                    .into_iter()
                    .map(|r| PendingRequest {
                        id: r.id,
                        method: r.method,
                        params: r.params,
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Answers a pending Codex server request of a driven or attached session with `result`
    /// (JSON text). Returns whether it was pending.
    pub fn answer_request(&self, session: i64, id: &Value, result: &str) -> bool {
        if let Some(driver) = self.inner.driver(session) {
            return driver.answer(id, result);
        }
        self.attached_of(session)
            .is_some_and(|attached| attached.answer_request(session, id, result))
    }

    /// The transcript module of this host when `session` is a Codex session attached to the
    /// shared daemon (section 11.6); a driven session never is.
    fn attached_of(&self, session: i64) -> Option<crate::transcript::Transcripts> {
        if self.inner.driver(session).is_some() {
            return None;
        }
        crate::transcript::of_root(&self.inner.root).filter(|t| t.attached(session))
    }

    /// Steers the running turn of a driven session with `text` (a denial's reason, section 8.3):
    /// a steer that starts an episode. `Ok(false)` when no turn runs, and nothing was sent.
    fn steer_running(&self, journal: &Shared, session: i64, text: &str) -> Result<bool, String> {
        let Some(driver) = self.inner.driver(session) else {
            return Ok(false);
        };
        let running = {
            let st = driver.lock();
            st.turn_running
                && !st.exited
                && matches!(st.process.state, "starting" | "running" | "waiting")
        };
        if !running {
            return Ok(false);
        }
        let (_, event) = journal
            .with(|j| j.driven_prompt(session, text, text, "steer", now_ms()))
            .map_err(|e| e.message)?;
        let steered = driver.steer(text, event);
        self.inner.apply(journal);
        steered
            .map(|_| true)
            .map_err(|error| self.not_taken(driver.tool, error).message)
    }

    /// Sends the person's answer to a question (`reply` of this module).
    fn reply(&self, journal: &Shared, session: i64, text: &str) -> ApiResult<()> {
        let brief = self.brief(journal, session)?;
        if let Some(attached) = self.attached_of(session) {
            if attached.pausing(session) {
                return Err(refusal::pausing());
            }
            self.goes_on_attached(journal, &brief, now_ms())?;
            return attached
                .reply(session, text, ANSWER_LIMIT, || {
                    self.inner.gives_way(session)
                })
                .map_err(|error| self.not_taken(Tool::Codex, error));
        }
        // No prompt event tells what became of the message.
        let turn = Turn::default();
        let sent = match self.state_of(&brief) {
            (Some(driver), state) => match state.as_str() {
                "starting" | "running" | "waiting" => driver.steer(text, turn.event).map(drop),
                // Its turn would answer for the message before it (`next_turn`).
                "idle" | "paused" if driver.in_doubt() => Err(CallError::Gone),
                "idle" | "paused" => driver.send_turn(text, turn),
                "pausing" => return Err(refusal::pausing()),
                _ => return Err(refusal::stopping()),
            },
            (None, _) => Err(CallError::Gone),
        };
        sent.map_err(|error| self.not_taken(Tool::Codex, error))
    }

    /// The refusal of a message that the agent did not take.
    fn not_taken(&self, tool: Tool, error: CallError) -> ApiError {
        match error {
            CallError::Refused { message, .. } => refusal::turned_down(tool, &message),
            CallError::Gone => refusal::undelivered(tool),
            CallError::Silent => refusal::unanswered(tool),
            CallError::GaveWay => self.inner.gave_way(),
        }
    }

    /// `text` with the reasons of denials made after the last turn ended in front (section 8.3).
    fn next_turn_text(&self, session: i64, text: &str) -> String {
        match self.inner.approvals() {
            Some(bridge) => bridge.next_turn_text(session, text),
            None => text.to_owned(),
        }
    }

    /// The number of driven processes that run.
    pub fn running(&self) -> usize {
        self.inner.agents().running.len()
    }

    /// Runs a command once per change ID (`docs/protocol.md`): the same ID with identical params
    /// returns the stored result, with other params `conflict`. While the first one runs, the same
    /// ID waits for it. A message whose delivery is unknown counts as done: its refusal is stored,
    /// so the same ID never sends it twice.
    fn once(
        &self,
        journal: &Shared,
        method: &str,
        params: &Value,
        change: &str,
        now: i64,
        run: impl FnOnce() -> ApiResult<Value>,
    ) -> ApiResult<Value> {
        if !valid_id(change) {
            return Err(invalid(
                "change must be 1 to 80 letters, digits, hyphens or underscores.",
            ));
        }
        let place = self.inner.changes.enter(change.to_owned(), false);
        place.wait();
        let hash = digest(format!("{method}\n{params}").as_bytes());
        if let Some((stored, stored_hash, result)) = journal.with(|j| j.command_result(change))? {
            if stored == method && stored_hash == hash {
                return match serde_json::from_value::<Coded>(result["refused"].clone()) {
                    Ok(said) => Err(refuse(ErrorKind::Invalid, said)),
                    Err(_) => Ok(result),
                };
            }
            return Err(fail(
                ErrorKind::Conflict,
                "This change ID was already used for a different request.",
            ));
        }
        let answer = run();
        let stored = match &answer {
            Ok(result) => result.clone(),
            Err(ApiError {
                coded: Some(said), ..
            }) if said.code == "session.refused.unanswered" => json!({ "refused": said }),
            Err(_) => return answer,
        };
        journal.with(|j| j.command_store(change, method, &hash, &stored, now))?;
        answer
    }

    /// The session as section 22.2 returns it, after the queue is applied.
    fn view(&self, journal: &Shared, session: i64, now: i64) -> ApiResult<Value> {
        self.inner.apply(journal);
        let record = journal.with(|j| j.session_view(session, now))?;
        serde_json::to_value(record).map_err(crate::journal::internal)
    }

    /// Takes the place of one more agent (section 7.8). Agents that still start count.
    fn slot(&self) -> ApiResult<Slot> {
        let mut agents = self.inner.agents();
        if agents.closing {
            return Err(refusal::host_stopping());
        }
        if agents.running.len() + agents.starting >= MAX_RUNNING {
            return Err(refusal::limit());
        }
        agents.starting += 1;
        Ok(Slot {
            inner: Arc::clone(&self.inner),
        })
    }

    /// The login check of section 7.6. That of a resume gives way to a stop of its `session`.
    fn signed_in(
        &self,
        tool: Tool,
        program: &Path,
        cwd: &Path,
        session: Option<i64>,
    ) -> ApiResult<()> {
        let gives_way = || match session {
            Some(session) => self.inner.gives_way(session),
            None => self.inner.closing(),
        };
        match process::login(program, tool == Tool::Codex, cwd, &gives_way) {
            process::Login::In => Ok(()),
            process::Login::Out => Err(refusal::signed_out(tool)),
            process::Login::Unknown if gives_way() => Err(self.inner.gave_way()),
            process::Login::Unknown => Err(refusal::no_login_answer(tool)),
        }
    }

    /// Starts the process of a session and sends `first` as its first turn (sections 7.2 and
    /// 7.3). The session and its message are stored first, so a window shows the session while its
    /// agent starts, a stop finds it, and a start that fails says so in its row. Returns the
    /// session and the episode.
    fn launch(
        &self,
        journal: &Shared,
        slot: Slot,
        launch: Launch<'_>,
        first: First<'_>,
    ) -> ApiResult<(i64, i64)> {
        let tool = launch.tool;
        let now = now_ms();
        let agent = match (tool, launch.agent_session.clone()) {
            (Tool::Claude, None) => Some(uuid::Uuid::new_v4().to_string()),
            (_, known) => known,
        };
        let process = Process {
            mode: launch.mode.clone(),
            cwd: launch.cwd.to_string_lossy().into_owned(),
            state: "starting",
            turn: None,
            pid: None,
            paused: false,
            tools: launch.tools.clone(),
            model: launch.model.clone(),
            started: now,
            ended: None,
            exit: None,
            error: None,
            notice: None,
        };
        let update = |process: &Process| ProcessUpdate {
            at: now,
            process: driver::record(process, launch.effort.as_deref()),
            state: driver::session_state(process.state),
            phase: None,
            agent_session: agent.clone(),
            model: launch.model.clone(),
            episode_end: None,
        };
        // The lane of a new session, from the moment others can name it to the end of its start.
        let mut place = None;
        let (session, episode, event, of_run) = journal.with(|j| {
            let session = match launch.session {
                Some(session) => session,
                None => {
                    let session = j.driven_create(&DrivenSession {
                        cwd: launch.cwd,
                        actor: tool.actor(),
                        agent_session: agent.as_deref(),
                        title: title_of(first.text),
                        model: launch.model.clone(),
                        process: driver::record(&process, launch.effort.as_deref()),
                        run: launch.run.map(str::to_owned),
                        at: now,
                    })?;
                    place = Some(self.inner.lanes.enter(session, false));
                    session
                }
            };
            if launch.session.is_some() && !launch.resume {
                // The agent never had a conversation of this session: it gets a new one.
                j.transact(|c| {
                    c.execute(
                        "UPDATE sessions SET agent_session=NULL WHERE id=?1",
                        [session],
                    )?;
                    Ok(())
                })
                .map_err(internal)?;
            }
            let phase = if launch.session.is_none() {
                "start"
            } else {
                "resumed"
            };
            j.driven_process(
                session,
                &ProcessUpdate {
                    phase: Some((phase, None)),
                    ..update(&process)
                },
            )?;
            let (episode, event) =
                j.driven_prompt_by(session, first.text, first.sent, first.via, first.by, now)?;
            let of_run: bool = j
                .db()
                .query_row(
                    "SELECT run IS NOT NULL FROM sessions WHERE id=?1",
                    [session],
                    |r| r.get(0),
                )
                .map_err(internal)?;
            Ok((session, episode, event, of_run || launch.of_run))
        })?;
        let _place = place;
        let root = journal.root().to_path_buf();
        let lemon = Lemon {
            bin: slashes(&lemon_bin(&root)),
            root: slashes(&root),
        };
        let (args, envs) = match tool {
            Tool::Claude => {
                let args = claude::argv(&claude::Launch {
                    agent_session: agent.as_deref().unwrap_or_default(),
                    resume: launch.resume,
                    bin: &lemon.bin,
                    root: &lemon.root,
                    session,
                    work: launch.work,
                    model: launch.model.as_deref(),
                    effort: launch.effort.as_deref(),
                });
                let mut envs = vec![
                    ("LEMONADE_ROOT", root.to_string_lossy().into_owned()),
                    ("LEMONADE_SESSION", session.to_string()),
                    ("MCP_TOOL_TIMEOUT", "86400000".to_owned()),
                ];
                envs.extend(crate::otlp::agent_environment());
                (args, envs)
            }
            Tool::Codex => (
                vec!["app-server".to_owned()],
                vec![
                    ("LEMONADE_ROOT", root.to_string_lossy().into_owned()),
                    ("LEMONADE_SESSION", session.to_string()),
                ],
            ),
        };
        let Ok(spawned) = process::spawn(launch.program, &args, launch.cwd, &envs) else {
            let error = refusal::spawn_error(tool);
            let failed = Process {
                state: "failed",
                ended: Some(now_ms()),
                error: Some(error.clone()),
                ..process
            };
            journal.with(|j| {
                delivery::mark(j, tool, event, Fate::NotTaken)?;
                j.driven_process(
                    session,
                    &ProcessUpdate {
                        at: now_ms(),
                        phase: Some(("end", None)),
                        episode_end: Some("interrupted"),
                        ..update(&failed)
                    },
                )
            })?;
            return Err(refusal::ended_with(error));
        };
        let driver = Driver::start(
            tool,
            Arc::downgrade(&self.inner),
            spawned,
            process,
            agent,
            launch.effort.clone(),
            session,
        );
        {
            let mut st = driver.lock();
            st.of_run = of_run;
            st.turn_running = !st.exited;
            // The pid is known now.
            let state = st.process.state;
            driver.update(&mut st, state, None, None);
        }
        slot.fill(&driver);
        let begun = match tool {
            Tool::Claude => driver
                .user_line(first.sent, event)
                .map_err(|error| Unstarted::of(tool, error)),
            Tool::Codex => self.begin_codex(journal, &driver, &launch, &lemon, first.sent, event),
        };
        let Err(unstarted) = begun else {
            return Ok((session, episode));
        };
        let error = match unstarted {
            // Who asked for the end of the session ends its process.
            Unstarted::GaveWay => {
                driver.not_taken(event);
                self.inner.apply(journal);
                return Err(self.inner.gave_way());
            }
            Unstarted::Failed(error) => {
                let mut st = driver.lock();
                driver.fail(&mut st, error.clone());
                error
            }
            Unstarted::Ended => refusal::spawn_error(tool),
        };
        driver.wait_until(Duration::from_secs(3), |st| st.exited);
        driver.not_taken(event);
        self.inner.apply(journal);
        let ended = driver.lock().process.error.clone();
        Err(refusal::ended_with(ended.unwrap_or(error)))
    }

    /// The handshake of a Codex process, its thread and its first turn (section 7.3).
    fn begin_codex(
        &self,
        journal: &Shared,
        driver: &Arc<Driver>,
        launch: &Launch<'_>,
        lemon: &Lemon,
        text: &str,
        event: i64,
    ) -> Result<(), Unstarted> {
        let tool = launch.tool;
        let (model, effort) = (launch.model.as_deref(), launch.effort.as_deref());
        let unstarted = |error: CallError| {
            if let CallError::Refused { message, .. } = &error
                && let Some(choice) = refusal::choice_error(tool, message, model, effort)
            {
                return Unstarted::Failed(choice);
            }
            Unstarted::of(tool, error)
        };
        driver
            .call(
                |id| codex::initialize(id, env!("CARGO_PKG_VERSION")),
                ANSWER_LIMIT,
            )
            .map_err(unstarted)?;
        let _ = driver.write_line(&codex::notification("initialized"));
        // The account's billing (section 17.2); its answer is read like any message.
        driver.ask_account();
        let cwd = launch.cwd.to_string_lossy().into_owned();
        // LEMON's MCP server names this session; a resumed thread needs it as a new one does.
        let config = codex::lemon_config_in(&lemon.bin, &lemon.root, driver.session(), launch.work);
        driver.expect_lemon_server(driver::LEMON_SERVER_LIMIT);
        let result = match launch.agent_session.as_deref().filter(|_| launch.resume) {
            Some(thread) => driver.call(
                |id| codex::thread_resume(id, thread, &cwd, &config),
                ANSWER_LIMIT,
            ),
            None => driver.call(
                |id| codex::thread_start(id, &cwd, model, &config),
                ANSWER_LIMIT,
            ),
        }
        .map_err(unstarted)?;
        let thread = result.get("thread");
        let Some(id) = thread.and_then(|t| t.get("id")).and_then(Value::as_str) else {
            return Err(Unstarted::Failed(refusal::protocol_error(
                tool,
                "no thread",
            )));
        };
        let answered = thread
            .and_then(|t| t.get("model"))
            .or_else(|| result.get("model"))
            .and_then(Value::as_str);
        {
            let mut st = driver.lock();
            st.agent_session = Some(id.to_owned());
            if let Some(answered) = answered {
                st.process.model = Some(answered.to_owned());
            }
            let state = st.process.state;
            driver.update(&mut st, state, None, None);
        }
        // Stored before the first turn: no hook runs before that, and one of the turn finds the
        // session by its thread (section 7.7).
        self.inner.apply(journal);
        if launch.work.is_some() {
            // What it said of the plan before is said again under this name when a call finds it so.
            let _ = crate::mcp::named(journal, driver.session());
        }
        driver
            .send_turn(
                text,
                Turn {
                    event,
                    effort,
                    model,
                },
            )
            .map_err(unstarted)
    }

    fn start(&self, journal: &Shared, p: StartParams, internal: &Internal) -> ApiResult<Value> {
        let tool =
            Tool::parse(&p.tool).ok_or_else(|| invalid("tool must be claude-code or codex."))?;
        // The host starts an isolated session as a Run of one agent, whose own session is direct
        // (section 14.6); it never reaches this function.
        if p.mode != "direct" {
            return Err(invalid("mode must be direct or isolated."));
        }
        if !fits(&p.prompt) {
            return Err(refusal::prompt_length());
        }
        let tools = p.tools.clone().unwrap_or_default();
        if !tools.valid() {
            return Err(invalid("Each tool choice must be allow or ask."));
        }
        let malformed = |value: &Option<String>| {
            value
                .as_ref()
                .is_some_and(|v| v.is_empty() || v.len() > 200 || v.chars().any(char::is_control))
        };
        if malformed(&p.model) {
            return Err(refusal::model());
        }
        if malformed(&p.effort) {
            return Err(refusal::effort());
        }
        let root = journal.with(|j| j.workspace_root(&p.workspace))?;
        let cwd = p.cwd.as_ref().map_or_else(|| root.clone(), PathBuf::from);
        if !cwd.is_absolute() {
            return Err(refusal::other_folder(&cwd));
        }
        if !cwd.is_dir() {
            return Err(refusal::no_folder(&cwd));
        }
        if p.cwd.is_some() && !Journal::tree_of(&root, &cwd) {
            return Err(refusal::other_folder(&cwd));
        }
        let program = process::resolve(tool.program(), tool.label(), &cwd)?;
        let slot = self.slot()?;
        self.signed_in(tool, &program, &cwd, None)?;
        let known = before_all(journal, &p.workspace, tool, &cwd)?;
        let sent = known
            .into_iter()
            .chain([p.prompt.clone()])
            .chain(internal.after.clone())
            .collect::<Vec<_>>()
            .join("\n\n");
        let (session, episode) = self.launch(
            journal,
            slot,
            Launch {
                tool,
                session: None,
                cwd: &cwd,
                program: &program,
                agent_session: None,
                resume: false,
                model: p.model.clone(),
                effort: p.effort.clone(),
                tools,
                mode: p.mode.clone(),
                of_run: internal.of_run,
                run: internal.run.as_deref(),
                work: journal.called_only().then_some(if internal.several {
                    Work::Several
                } else {
                    Work::One
                }),
            },
            First {
                text: &p.prompt,
                sent: &sent,
                via: "lemon",
                by: None,
            },
        )?;
        self.inner.apply(journal);
        Ok(json!({ "session": session, "episode": episode, "run": null }))
    }

    /// Resumes an ended driven session, or an observed one that becomes driven, with `text` as
    /// its first turn (section 7.1). A message that still waits for a tool call of the observed one
    /// comes before it; without either the turn is `CONTINUE`. The session keeps the model, the
    /// effort, the mode and the Tools choice it had.
    fn resume_with(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        text: Option<&str>,
        internal: &Internal,
    ) -> ApiResult<i64> {
        let tool = Tool::parse(&brief.actor).ok_or_else(refusal::other_agent)?;
        if self.inner.gives_way(brief.id) {
            return Err(self.inner.gave_way());
        }
        let driven = brief.control.as_deref() == Some("driven");
        // An agent that took no message has no conversation to resume.
        let began = !driven || !journal.with(|j| delivery::never_began(j.db(), brief.id))?;
        let agent = brief.agent_session.clone().filter(|id| !id.is_empty());
        if agent.is_none() && began {
            return Err(refusal::no_agent_session());
        }
        let process = brief.process.clone().unwrap_or(Value::Null);
        let kept = |name: &str| process.get(name).and_then(Value::as_str).map(str::to_owned);
        let cwd = kept("cwd").map_or_else(|| brief.cwd.clone(), PathBuf::from);
        if !cwd.is_dir() {
            return Err(refusal::no_folder(&cwd));
        }
        let tools = process
            .get("tools")
            .cloned()
            .and_then(|t| serde_json::from_value::<ToolsChoice>(t).ok())
            .unwrap_or_default();
        let program = process::resolve(tool.program(), tool.label(), &cwd)?;
        let slot = self.slot()?;
        self.signed_in(tool, &program, &cwd, Some(brief.id))?;
        let waited = if driven {
            None
        } else {
            self.take_over(journal, brief)?
        };
        let written = waiting::joined(waited, text);
        let text = written.clone().unwrap_or_else(|| CONTINUE.to_owned());
        let sent = if began {
            text.clone()
        } else {
            begins_again(journal, brief, tool, &cwd, written)?
        };
        let work = if journal.called_only() {
            let several = journal
                .with(|j| crate::coderun::is_asked(j.db(), brief.id).map_err(self::internal))?;
            Some(if several { Work::Several } else { Work::One })
        } else {
            None
        };
        let (_, episode) = self.launch(
            journal,
            slot,
            Launch {
                tool,
                session: Some(brief.id),
                cwd: &cwd,
                program: &program,
                agent_session: agent.filter(|_| began),
                resume: began,
                model: kept("model"),
                effort: kept("effort"),
                tools,
                mode: kept("mode").unwrap_or_else(|| "direct".to_owned()),
                of_run: internal.of_run,
                run: None,
                work,
            },
            First {
                text: &text,
                sent: &sent,
                via: "resume",
                by: internal.by,
            },
        )?;
        Ok(episode)
    }

    /// The process state of a driven session: its driver's, else the stored one.
    fn state_of(&self, brief: &SessionBrief) -> (Option<Arc<Driver>>, String) {
        let driver = self.inner.driver(brief.id);
        let state = match &driver {
            Some(driver) => driver.lock().process.state.to_owned(),
            None => {
                let stored = brief
                    .process
                    .as_ref()
                    .and_then(|p| p.get("state"))
                    .and_then(Value::as_str)
                    .unwrap_or("ended");
                // A process that this host does not run has ended.
                if matches!(stored, "failed" | "interrupted") {
                    stored
                } else {
                    "ended"
                }
                .to_owned()
            }
        };
        (driver, state)
    }

    /// The session `session`, with what a command needs to know about it.
    fn brief(&self, journal: &Shared, session: i64) -> ApiResult<SessionBrief> {
        journal
            .with(|j| brief(j, session, journal.called_only()))
            .map_err(refusal::said)
    }

    /// Stores `text` as the prompt of a turn and starts it. Returns the episode.
    fn send_turn(
        &self,
        journal: &Shared,
        driver: &Arc<Driver>,
        text: &str,
        via: &str,
        by: Option<&str>,
    ) -> ApiResult<i64> {
        let session = driver.session();
        let (episode, event) =
            journal.with(|j| j.driven_prompt_by(session, text, text, via, by, now_ms()))?;
        let turn = Turn {
            event,
            ..Turn::default()
        };
        driver.send_turn(text, turn).map_err(|error| {
            self.inner.apply(journal);
            self.not_taken(driver.tool, error)
        })?;
        Ok(episode)
    }

    /// Starts a turn with `text` in an agent that is idle or paused. One that has not confirmed the
    /// start of an earlier turn makes room for a new process: with both in one, nobody could tell
    /// which message a turn belongs to. Returns the episode, and whether the session was resumed.
    fn next_turn(
        &self,
        journal: &Shared,
        driver: &Arc<Driver>,
        text: &str,
        via: &str,
        internal: &Internal,
    ) -> ApiResult<(i64, bool)> {
        let session = driver.session();
        if !driver.in_doubt() {
            let text = self.next_turn_text(session, text);
            let episode = self.send_turn(journal, driver, &text, via, internal.by)?;
            return Ok((episode, false));
        }
        driver.make_room();
        let until = Instant::now() + AGENTS_WITHIN;
        while !driver.gone() || self.inner.driver(session).is_some() {
            if Instant::now() >= until {
                return Err(refusal::stopping());
            }
            thread::sleep(Duration::from_millis(20));
        }
        self.inner.apply(journal);
        let brief = self.brief(journal, session)?;
        let text = self.next_turn_text(session, text);
        let episode = self.resume_with(journal, &brief, Some(&text), internal)?;
        Ok((episode, true))
    }

    /// An agent whose Run has ended works no more (docs/extension.md section 14.5).
    fn still_open(&self, journal: &Shared, session: i64) -> ApiResult<()> {
        let over = journal.with(|j| crate::coderun::is_over(j.db(), session).map_err(internal))?;
        if over {
            return Err(refusal::work_over());
        }
        Ok(())
    }

    /// `internal.by` is `Some("lemon")` for a code Run's own retry, else the person sent it.
    fn send(
        &self,
        journal: &Shared,
        attached: Option<&dyn Attached>,
        p: &SendParams,
        internal: &Internal,
    ) -> ApiResult<Value> {
        check_message(&p.text)?;
        let by = internal.by;
        let brief = self.brief(journal, p.session)?;
        self.still_open(journal, p.session)?;
        let now = now_ms();
        if let Some(attached) = attached_for(attached, &brief) {
            // A session attached to the Codex daemon (section 11.6): the daemon takes the
            // message as `turn/steer` during a turn and as `turn/start` when idle, and a paused
            // session continues with it (section 7.1). The prompt comes back through the daemon's
            // stream, which starts its episode, so none is named here.
            if attached.pausing(p.session) {
                return Err(refusal::pausing());
            }
            self.goes_on_attached(journal, &brief, now)?;
            let delivered = if attached_paused(attached, &brief) {
                let text = self.next_turn_text(p.session, &p.text);
                attached
                    .resume_turn(journal, p.session, &text)
                    .map_err(refusal::attached)?;
                "continued"
            } else if attached.turn_running(p.session) {
                attached
                    .send_message(journal, p.session, &p.text)
                    .map_err(refusal::attached)?;
                "steer"
            } else {
                let text = self.next_turn_text(p.session, &p.text);
                attached
                    .send_message(journal, p.session, &text)
                    .map_err(refusal::attached)?;
                "turn"
            };
            return Ok(json!({ "session": p.session, "episode": null, "delivered": delivered }));
        }
        let (episode, delivered) = if brief.control.as_deref() == Some("driven") {
            let (driver, state) = self.state_of(&brief);
            match (driver, state.as_str()) {
                (Some(driver), "idle") => {
                    let (episode, resumed) =
                        self.next_turn(journal, &driver, &p.text, "lemon", internal)?;
                    (Some(episode), if resumed { "resumed" } else { "turn" })
                }
                (Some(driver), "starting" | "running" | "waiting") => {
                    let (episode, event) = journal.with(|j| {
                        j.driven_prompt_by(p.session, &p.text, &p.text, "steer", by, now)
                    })?;
                    let steered = driver.steer(&p.text, event).map_err(|error| {
                        self.inner.apply(journal);
                        self.not_taken(driver.tool, error)
                    })?;
                    if steered {
                        (Some(episode), "steer")
                    } else {
                        // The turn was over: the message has one of its own, and an episode for it.
                        self.inner.apply(journal);
                        let own = journal.with(|j| delivery::episode(j.db(), event))?;
                        (own.or(Some(episode)), "turn")
                    }
                }
                (Some(driver), "paused") => {
                    let (episode, resumed) =
                        self.next_turn(journal, &driver, &p.text, "resume", internal)?;
                    (Some(episode), if resumed { "resumed" } else { "continued" })
                }
                (Some(_), "pausing") => return Err(refusal::pausing()),
                (Some(_), _) => return Err(refusal::stopping()),
                (None, _) => {
                    let text = self.next_turn_text(p.session, &p.text);
                    (
                        Some(self.resume_with(journal, &brief, Some(&text), internal)?),
                        "resumed",
                    )
                }
            }
        } else {
            match brief.actor.as_str() {
                "claude-code" | "codex" if brief.turn_over(now) => (
                    Some(self.resume_with(journal, &brief, Some(&p.text), internal)?),
                    "resumed",
                ),
                actor @ ("claude-code" | "codex") if actor == "codex" || journal.called_only() => {
                    // A turn runs: its next tool call takes the message (section 4.13). In the host of a
                    // window the message waits until the turn has ended (docs/inside.md section 3).
                    if !journal.called_only() {
                        self.needs_hooks(journal, &brief)?;
                    }
                    if brief.held() {
                        // The message of a paused session continues it (section 6.5).
                        self.goes_on(journal, &brief, Some(Some(&p.text)), now)?;
                        (None, "continued")
                    } else {
                        self.control_message(journal, &brief, &p.text, now)?;
                        (None, "control")
                    }
                }
                "claude-code" => return Err(refusal::own_window()),
                "cursor" => return Err(refusal::cursor()),
                _ => return Err(refusal::no_messages()),
            }
        };
        self.inner.apply(journal);
        Ok(json!({ "session": p.session, "episode": episode, "delivered": delivered }))
    }

    /// Writes the control file of an observed session (section 4.13).
    fn control_file(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        state: Option<Option<&str>>,
        message: Option<Option<&str>>,
    ) -> ApiResult<()> {
        let agent = brief
            .agent_session
            .as_deref()
            .ok_or_else(refusal::no_agent_session)?;
        let root = journal.root();
        let file = read_control(root, &brief.actor, agent).map_err(|_| refusal::control_file())?;
        let mut file = file.unwrap_or(ControlFile {
            v: 1,
            state: None,
            message: None,
            since: now_ms(),
        });
        if let Some(state) = state {
            file.state = state.map(str::to_owned);
            file.since = now_ms();
        }
        if let Some(message) = message {
            file.message = message.map(str::to_owned);
        }
        write_control(root, &brief.actor, agent, &file).map_err(|_| refusal::control_file())
    }

    /// LEMON reaches an observed session at its pre-tool hook alone (section 4.13): where none has
    /// run, the command is refused and nothing is written. What a control file from before holds goes, so
    /// that an old pause does not hold the agent on the day its hooks run. A message in the host of a
    /// window waits for no hook, and stays.
    fn needs_hooks(&self, journal: &Shared, brief: &SessionBrief) -> ApiResult<()> {
        if holds(journal, brief) {
            return Ok(());
        }
        let message = (!journal.called_only()).then_some(None);
        let _ = self.control_file(journal, brief, Some(None), message);
        journal.with(|j| j.control_release(brief.id))?;
        Err(refusal::no_hooks(brief.hooks_missing))
    }

    /// Holds a session at its hooks: `action` `pause` or `stop`. The file, the row and the event are
    /// written while the journal is locked, so that the host's own pass (`journal::control`) never
    /// sees one without the other.
    fn hold(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        action: &str,
        reason: Option<String>,
        now: i64,
    ) -> ApiResult<()> {
        let (state, phase) = match action {
            "pause" => ("paused", "paused"),
            _ => ("stopped", "stop"),
        };
        journal.with(|j| {
            self.control_file(journal, brief, Some(Some(state)), None)?;
            j.control_record(brief.id, action, None, now)?;
            j.session_event(brief.id, phase, reason, now)
        })
    }

    /// Ends what holds a session at its hooks, the file and the row, without a word in its timeline.
    fn let_go(&self, journal: &Shared, brief: &SessionBrief) -> ApiResult<()> {
        journal.with(|j| {
            self.control_file(journal, brief, Some(None), None)?;
            j.control_release(brief.id)
        })
    }

    /// Continue of a session held at its hooks; a text in `message` is delivered at its next tool
    /// call (section 4.13), after the one that waits there, and `Some(None)` takes that one away.
    fn goes_on(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        message: Option<Option<&str>>,
        now: i64,
    ) -> ApiResult<()> {
        journal.with(|j| {
            let file = match message {
                Some(Some(text)) => {
                    let waits = self.waiting(journal, brief)?;
                    Some(waiting::joined(waits, Some(text)))
                }
                Some(None) => Some(None),
                None => None,
            };
            let file = file.as_ref().map(Option::as_deref);
            self.control_file(journal, brief, Some(None), file)?;
            j.control_record(brief.id, "continue", None, now)?;
            if let Some(Some(text)) = message {
                j.control_record(brief.id, "message", Some(text), now)?;
            }
            j.session_event(brief.id, "resumed", None, now)
        })
    }

    /// A session that was held at its hooks before the Codex daemon had it goes on there too: its
    /// hooks still read the control file. Returns whether it was held.
    fn goes_on_attached(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        now: i64,
    ) -> ApiResult<bool> {
        if brief.held() {
            self.goes_on(journal, brief, None, now)?;
        }
        Ok(brief.held())
    }

    /// The state in the control file of an observed session.
    fn control_state(&self, journal: &Shared, brief: &SessionBrief) -> Option<String> {
        let agent = brief.agent_session.as_deref()?;
        read_control(journal.root(), &brief.actor, agent)
            .ok()??
            .state
    }

    /// Leaves `text` for the next tool call of the turn that runs, after what waits there already.
    fn control_message(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        text: &str,
        now: i64,
    ) -> ApiResult<()> {
        journal.with(|j| {
            let message = waiting::joined(self.waiting(journal, brief)?, Some(text));
            self.control_file(journal, brief, None, Some(message.as_deref()))?;
            j.control_record(brief.id, "message", Some(text), now)?;
            Ok(())
        })
    }

    fn pause(
        &self,
        journal: &Shared,
        attached: Option<&dyn Attached>,
        session: i64,
    ) -> ApiResult<()> {
        let brief = self.brief(journal, session)?;
        if let Some(attached) = attached_for(attached, &brief) {
            // The pause point through the daemon connection (section 7.1).
            if brief.held() || (brief.state == "paused" && !attached.turn_running(session)) {
                return Ok(());
            }
            return attached.pause(journal, session).map_err(refusal::attached);
        }
        if brief.control.as_deref() == Some("driven") {
            let (driver, _) = self.state_of(&brief);
            return driver.ok_or_else(refusal::ended)?.pause();
        }
        if brief.state == "ended" {
            return Err(refusal::ended());
        }
        self.needs_hooks(journal, &brief)?;
        if brief.held() {
            return Ok(());
        }
        self.hold(journal, &brief, "pause", None, now_ms())
    }

    fn continue_(
        &self,
        journal: &Shared,
        attached: Option<&dyn Attached>,
        session: i64,
        text: Option<&str>,
    ) -> ApiResult<()> {
        if let Some(text) = text {
            check_message(text)?;
        }
        let brief = self.brief(journal, session)?;
        let now = now_ms();
        if let Some(attached) = attached_for(attached, &brief) {
            // `turn/start` with the text or `Continue.`, its episode `via` `resume` (section 7.1).
            let held = self.goes_on_attached(journal, &brief, now)?;
            if !attached_paused(attached, &brief) {
                return match text {
                    Some(text) if held => attached
                        .send_message(journal, session, text)
                        .map_err(refusal::attached),
                    _ if held => Ok(()),
                    _ => Err(refusal::not_paused()),
                };
            }
            let text = self.next_turn_text(session, text.unwrap_or(CONTINUE));
            return attached
                .resume_turn(journal, session, &text)
                .map_err(refusal::attached);
        }
        if brief.control.as_deref() == Some("driven") {
            let (driver, state) = self.state_of(&brief);
            let driver = driver
                .filter(|_| state == "paused")
                .ok_or_else(refusal::not_paused)?;
            let text = text.unwrap_or(CONTINUE);
            self.next_turn(journal, &driver, text, "resume", &Internal::default())?;
            return Ok(());
        }
        // Without a turn LEMON goes on with the session, as `session.send` does.
        let over = Tool::parse(&brief.actor).is_some() && brief.turn_over(now);
        if text.is_some() && !over {
            if journal.called_only() && brief.actor == "cursor" {
                return Err(refusal::cursor());
            }
            self.needs_hooks(journal, &brief)?;
        }
        if !brief.held() && self.control_state(journal, &brief).as_deref() != Some("paused") {
            return Err(refusal::not_paused());
        }
        if text.is_some() && over {
            self.resume_with(journal, &brief, text, &Internal::default())?;
            self.inner.apply(journal);
            return Ok(());
        }
        let message = match (brief.actor.as_str(), text) {
            ("codex", Some(text)) => Some(Some(text)),
            ("claude-code", Some(text)) if journal.called_only() => Some(Some(text)),
            // A message from before the rule of `needs_hooks` goes with the pause.
            _ if !brief.hooked && !journal.called_only() => Some(None),
            _ => None,
        };
        self.goes_on(journal, &brief, message, now)
    }

    fn interrupt(
        &self,
        journal: &Shared,
        attached: Option<&dyn Attached>,
        session: i64,
    ) -> ApiResult<()> {
        let brief = self.brief(journal, session)?;
        if let Some(attached) = attached_for(attached, &brief) {
            return attached.interrupt(session).map_err(refusal::attached);
        }
        if brief.control.as_deref() != Some("driven") {
            if Tool::parse(&brief.actor).is_none() && brief.actor != "cursor" {
                return Err(refusal::no_turn_here());
            }
            if brief.state == "ended" || (brief.state == "idle" && !brief.held()) {
                return Err(refusal::no_turn());
            }
            return self.stop_observed(journal, &brief, None);
        }
        let (driver, _) = self.state_of(&brief);
        driver.ok_or_else(refusal::no_turn)?.interrupt()
    }

    /// Brings a stop to the front of its session's lane: a command before it that waits for the
    /// agent (a start, a message without an answer) gives way, and one that waits for an agent
    /// that does not read ends with the process.
    fn lead(&self, place: &lanes::Place<'_, i64>, session: i64, reason: Option<&str>) {
        if place.wait_for(GIVE_WAY) {
            return;
        }
        let driver = self.inner.driver(session);
        if let Some(driver) = &driver {
            driver.release();
        }
        if place.wait_for(GIVE_WAY) {
            return;
        }
        if let Some(driver) = &driver {
            driver.stop(reason.map(str::to_owned));
        }
        place.wait();
    }

    /// `reason` is null for a stop the person asked for, else why LEMON ends the session
    /// (section 7.1); it goes into the `stop` event.
    fn stop(
        &self,
        journal: &Shared,
        attached: Option<&dyn Attached>,
        session: i64,
        reason: Option<String>,
    ) -> ApiResult<()> {
        let brief = self.brief(journal, session)?;
        if let Some(attached) = attached_for(attached, &brief) {
            // The TUI owns the process (section 7.4): stopping ends the running turn, and an
            // idle session has nothing to stop.
            if brief.hold.is_some() {
                self.let_go(journal, &brief)?;
            }
            let _ = attached.interrupt(session);
            return Ok(());
        }
        if brief.control.as_deref() == Some("driven") {
            if let (Some(driver), _) = self.state_of(&brief) {
                driver.stop(reason);
            }
            return Ok(());
        }
        if brief.state == "ended" {
            return Ok(());
        }
        self.stop_observed(journal, &brief, reason)
    }

    /// Stops the turn of an agent in the person's own terminal at its next tool call (section 4.13).
    fn stop_observed(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
        reason: Option<String>,
    ) -> ApiResult<()> {
        self.needs_hooks(journal, brief)?;
        if brief.state == "idle" {
            // No turn runs: a stop would catch the next one. Only a pause ends.
            if brief.held() {
                self.let_go(journal, brief)?;
                journal.with(|j| j.session_event(brief.id, "stop", reason, now_ms()))?;
            }
            return Ok(());
        }
        let stopped = self.control_state(journal, brief).as_deref() == Some("stopped");
        if stopped && brief.hold.as_deref() == Some("stop") {
            return Ok(());
        }
        self.hold(journal, brief, "stop", reason, now_ms())
    }

    fn resume(
        &self,
        journal: &Shared,
        attached: Option<&dyn Attached>,
        session: i64,
        internal: &Internal,
    ) -> ApiResult<()> {
        let brief = self.brief(journal, session)?;
        self.still_open(journal, session)?;
        if attached_for(attached, &brief).is_some() {
            // Its process is the Codex TUI's, not LEMON's (section 11.6).
            return Err(refusal::codex_tui());
        }
        let resumable = if brief.control.as_deref() == Some("driven") {
            let (driver, state) = self.state_of(&brief);
            driver.is_none() && matches!(state.as_str(), "ended" | "failed" | "interrupted")
        } else {
            matches!(brief.actor.as_str(), "claude-code" | "codex") && brief.turn_over(now_ms())
        };
        if !resumable {
            return Err(refusal::not_ended());
        }
        self.resume_with(journal, &brief, None, internal)
            .map(|_| ())
    }
}

/// Answers one method of this module (docs/extension.md section 22.1) for sessions that are
/// driven or observed.
pub fn call_method(
    sessions: &Sessions,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    call_method_with(sessions, None, journal, method, params, now)
}

/// `call_method` with the sessions attached to the Codex daemon: `session.send`,
/// `session.interrupt`, `session.stop`, `session.pause` and `session.continue` of such a
/// session go to the daemon, and `session.resume` is refused (sections 7.1 and 11.6).
pub fn call_method_with(
    sessions: &Sessions,
    attached: Option<&dyn Attached>,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    dispatch(
        sessions,
        attached,
        journal,
        method,
        params,
        Internal::default(),
        now,
    )
}

/// What a code Run passes with its own calls and a client never can (`RunSessions::call`).
#[derive(Default)]
struct Internal {
    /// The reason of a Run's own `session.stop`.
    reason: Option<String>,
    /// Who wrote the message of a `session.send` when the person did not: `lemon` for a Run's
    /// retry. Stored as `by` on the prompt event's detail.
    by: Option<&'static str>,
    /// The session is the agent of a Run.
    of_run: bool,
    /// The Run a new session belongs to.
    run: Option<String>,
    /// Other agents of the Run have the same task.
    several: bool,
    /// What LEMON tells the agent after the prompt. It is no part of the person's words.
    after: Option<String>,
}

/// `call_method_with`, with what a Run passes with its own calls.
fn dispatch(
    sessions: &Sessions,
    attached: Option<&dyn Attached>,
    journal: &Shared,
    method: &str,
    params: &Value,
    internal: Internal,
    now: i64,
) -> ApiResult<Value> {
    let inner = &sessions.inner;
    inner.apply(journal);
    // The commands of one session act in the order they came.
    let turn = |session: i64| {
        let place = inner.lanes.enter(session, false);
        place.wait();
        place
    };
    match method {
        // A start waits for nobody: what must not run twice is its change ID, its place among the
        // running sessions and the creation of its row (`launch`, which takes the row's lane).
        "session.start" => call(params, |p: StartParams| {
            let change = p.change.clone();
            sessions.once(journal, method, params, &change, now, || {
                sessions.start(journal, p, &internal)
            })
        }),
        "session.send" => call(params, |p: SendParams| {
            sessions.once(journal, method, params, &p.change, now, || {
                let _place = turn(p.session);
                sessions.send(journal, attached, &p, &internal)
            })
        }),
        "session.stop" => call(params, |p: SessionParams| {
            sessions.once(journal, method, params, &p.change, now, || {
                let place = inner.lanes.enter(p.session, true);
                sessions.lead(&place, p.session, internal.reason.as_deref());
                sessions.stop(journal, attached, p.session, internal.reason.clone())?;
                sessions.view(journal, p.session, now_ms())
            })
        }),
        "session.pause" | "session.interrupt" | "session.resume" => {
            call(params, |p: SessionParams| {
                sessions.once(journal, method, params, &p.change, now, || {
                    let _place = turn(p.session);
                    match method {
                        "session.pause" => sessions.pause(journal, attached, p.session)?,
                        "session.interrupt" => sessions.interrupt(journal, attached, p.session)?,
                        _ => sessions.resume(journal, attached, p.session, &internal)?,
                    }
                    sessions.view(journal, p.session, now_ms())
                })
            })
        }
        "session.continue" => call(params, |p: ContinueParams| {
            sessions.once(journal, method, params, &p.change, now, || {
                let _place = turn(p.session);
                sessions.continue_(journal, attached, p.session, p.text.as_deref())?;
                sessions.view(journal, p.session, now_ms())
            })
        }),
        // The Tools choice (section 7.4): the approval module stores it and makes the rules agree
        // in one transaction, so it waits for no command of the session.
        "session.tools" => call(params, |p: crate::approval::tools::Params| {
            sessions.once(journal, method, params, &p.change, now, || {
                crate::approval::tools::set(journal, &p, now_ms()).map_err(refusal::said)?;
                sessions.view(journal, p.session, now_ms())
            })
        }),
        "session.list" => call(params, |p: ListParams| {
            if p.host.as_deref().is_some_and(|h| h != "local") {
                return Ok(json!({ "sessions": [] }));
            }
            let list = journal.with(|j| j.session_list(p.workspace.as_deref(), now))?;
            Ok(json!({ "sessions": list }))
        }),
        "session.show" => call(params, |p: ShowParams| {
            journal.with(|j| j.session_show(p.session, now))
        }),
        _ => unsupported_method(method, params, params_of(method)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::Arc, thread, time::Duration};

    /// A host root with one Codex session, and the queue of its agents.
    fn rig() -> (tempfile::TempDir, Arc<Shared>, Arc<Inner>, i64) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let repo = dir.path().join("repo");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let shared = Arc::new(Shared::open(&root));
        shared
            .with(|j| j.open_workspace(repo.to_str().unwrap()))
            .unwrap();
        let session = shared
            .with(|j| {
                j.driven_create(&DrivenSession {
                    cwd: &repo,
                    actor: "codex",
                    agent_session: Some("thread"),
                    title: String::new(),
                    model: None,
                    process: Value::Null,
                    run: None,
                    at: 1,
                })
            })
            .unwrap();
        let inner = Arc::new(Inner {
            recovered: Mutex::new(true),
            ..Inner::new(&root)
        });
        (dir, shared, inner, session)
    }

    /// The queue is stored in the order the reader threads filled it, whichever threads apply it:
    /// the spool pass and every session command call `apply`, and a batch that was taken first
    /// must not be stored after the batch that was taken later (the session would stay
    /// `running` after its turn ended).
    #[test]
    fn batches_of_the_queue_are_stored_in_order_whichever_thread_applies_them() {
        let (_dir, shared, inner, session) = rig();
        let process = |state: &'static str| Op::Process {
            session,
            update: ProcessUpdate {
                at: 2,
                process: json!({ "state": state }),
                state,
                phase: None,
                agent_session: None,
                model: None,
                episode_end: None,
            },
        };
        inner.push(process("running"));
        // The first applier takes "running" and is slow to store it; meanwhile the turn ends
        // and a second applier takes "idle".
        let first = {
            let (inner, shared) = (Arc::clone(&inner), Arc::clone(&shared));
            thread::spawn(move || {
                inner.apply_between(&shared, &|| thread::sleep(Duration::from_millis(400)));
            })
        };
        thread::sleep(Duration::from_millis(100));
        inner.push(process("idle"));
        inner.apply(&shared);
        first.join().unwrap();
        let state: String = shared
            .with(|j| {
                Ok(j.db()
                    .query_row("SELECT state FROM sessions WHERE id=?1", [session], |r| {
                        r.get(0)
                    })
                    .unwrap())
            })
            .unwrap();
        assert_eq!(state, "idle");
    }

    /// What an agent said is not lost when the journal cannot store it now: it waits, in its order,
    /// before what came later.
    #[test]
    fn a_batch_the_journal_could_not_store_waits_for_the_next_pass() {
        let (_dir, shared, inner, session) = rig();
        let said = |text: &str, at: i64| Op::Facts {
            session,
            at,
            facts: vec![Fact::Message {
                id: Some(text.to_owned()),
                text: text.to_owned(),
                phase: None,
                subagent: None,
            }],
        };
        let stored = || -> Vec<String> {
            shared
                .with(|j| {
                    let sql = "SELECT json_extract(detail, '$.text') FROM events
                               WHERE kind='message' ORDER BY id";
                    let mut stmt = j.db().prepare(sql).unwrap();
                    let rows = stmt.query_map([], |r| r.get(0)).unwrap();
                    Ok(rows.map(Result::unwrap).collect())
                })
                .unwrap()
        };
        shared
            .with(|j| {
                crate::journal::batch::fail_commits(j.db(), 1);
                Ok(())
            })
            .unwrap();
        inner.push(said("one", 2));
        inner.push(said("two", 3));
        inner.apply(&shared);
        assert_eq!(stored(), Vec::<String>::new());
        inner.push(said("three", 4));
        inner.apply(&shared);
        assert_eq!(stored(), ["one", "two", "three"]);
    }

    /// A daemon that takes every request and never ends the turn.
    struct Silent;

    impl Attached for Silent {
        fn attached(&self, _: i64) -> bool {
            true
        }
        fn send_message(&self, _: &Shared, _: i64, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn interrupt(&self, _: i64) -> Result<(), String> {
            Ok(())
        }
        fn turn_running(&self, _: i64) -> bool {
            true
        }
        fn pause(&self, _: &Shared, _: i64) -> Result<(), String> {
            Ok(())
        }
        fn paused(&self, _: i64) -> bool {
            false
        }
        fn pausing(&self, _: i64) -> bool {
            true
        }
        fn resume_turn(&self, _: &Shared, _: i64, _: &str) -> Result<(), String> {
            Ok(())
        }
    }

    /// The daemon answers and the turn goes on: the revert gives up when its time is over.
    #[test]
    fn the_wait_for_an_attached_session_ends_with_its_time() {
        let within = Duration::from_millis(80);
        let begun = Instant::now();
        wait_paused(&Silent, 1, within, || false).unwrap_err();
        assert!(begun.elapsed() >= within);
        // A stop of the person does not wait for it.
        let begun = Instant::now();
        wait_paused(&Silent, 1, Duration::from_secs(60), || true).unwrap_err();
        assert!(begun.elapsed() < Duration::from_secs(10));
    }
}
