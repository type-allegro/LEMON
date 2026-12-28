//! One agent process of a driven session (docs/extension.md section 7): its stdout reader, the
//! process state machine of section 7.1, the pause point, interrupt, stop, and the server requests
//! of Codex. The reader turns lines into facts and process updates and queues them for the journal
//! (`mod.rs` applies the queue).
use super::{
    Inner, Op, ProcessUpdate, ToolsChoice, UsageUpdate, claude, codex,
    delivery::Fate,
    fact::Fact,
    process::{self, Ring, Spawned},
    refusal,
    writing::Writing,
};
use crate::{api::ApiResult, coded::Coded};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    io::{self, BufRead, BufReader, Write},
    process::{Child, ChildStdin, ChildStdout},
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError, TryLockError, Weak,
        atomic::{AtomicI64, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

/// How long an interrupt may go unconfirmed before the process is ended (section 7.1).
pub const INTERRUPT_LIMIT: Duration = Duration::from_secs(10);
/// How long the host waits for a Codex answer.
pub const ANSWER_LIMIT: Duration = Duration::from_secs(15);
/// How long the notice of a turn's end may take when Codex has refused a message because of it.
const END_LIMIT: Duration = Duration::from_secs(1);
/// How long a Claude Code `result` waits for the `system/init` of a turn that was queued behind
/// it (section 3.1: a turn's own result ends only its own episode).
pub const QUEUE_SETTLE: Duration = Duration::from_millis(1500);
/// How long LEMON's MCP server of a new Codex thread may take to report `ready` before the
/// header says that LEMON's tools are not available (section 7.3, EX5).
pub const LEMON_SERVER_LIMIT: Duration = Duration::from_secs(15);
/// How long an agent whose first turn has not begun may take to end once its stdin is closed: it
/// has nothing to finish.
const UNBEGUN_EXIT: Duration = Duration::from_secs(1);
/// The code of the process notice while LEMON's MCP server is not available (sections 7.2, 7.3).
pub const LEMON_TOOLS_UNAVAILABLE: &str = "session.lemonToolsUnavailable";

/// The agent tools a session can drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    Claude,
    Codex,
}

impl Tool {
    pub fn parse(tool: &str) -> Option<Tool> {
        match tool {
            "claude-code" => Some(Tool::Claude),
            "codex" => Some(Tool::Codex),
            _ => None,
        }
    }

    pub fn actor(self) -> &'static str {
        match self {
            Tool::Claude => "claude-code",
            Tool::Codex => "codex",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Tool::Claude => "Claude Code",
            Tool::Codex => "Codex",
        }
    }

    pub fn program(self) -> &'static str {
        match self {
            Tool::Claude => "claude",
            Tool::Codex => "codex",
        }
    }
}

/// `Process` of section 22.2, in its field order.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Process {
    pub mode: String,
    pub cwd: String,
    pub state: &'static str,
    pub turn: Option<String>,
    pub pid: Option<u32>,
    pub paused: bool,
    pub tools: ToolsChoice,
    pub model: Option<String>,
    pub started: i64,
    pub ended: Option<i64>,
    pub exit: Option<i32>,
    pub error: Option<Coded>,
    /// A header notice that does not stop the session (`session.lemonToolsUnavailable`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<Coded>,
}

/// The session state a process state implies (section 3.1).
pub fn session_state(process: &str) -> &'static str {
    match process {
        "idle" => "idle",
        "paused" => "paused",
        "ended" | "failed" | "interrupted" => "ended",
        _ => "running",
    }
}

/// What an interrupt LEMON sent is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Halt {
    Pause,
    Interrupt,
    Stop,
}

/// How a turn ended: by itself, by an interrupt, or by an error (a limit is reached, the account does
/// not have the model), with the agent's words for it.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Over {
    Done,
    Interrupted,
    Failed(String),
}

/// How long the parts of a stop may take (sections 7.2 and 2.3): the running turn to end after its
/// interrupt, then the process to exit after its stdin is closed. Its group is ended after that.
#[derive(Debug, Clone, Copy)]
pub struct StopLimits {
    pub turn: Duration,
    pub exit: Duration,
}

/// `session.stop`.
pub const STOP: StopLimits = StopLimits {
    turn: Duration::from_secs(5),
    exit: Duration::from_secs(5),
};
/// The host ends: every agent is gone well inside the 10 s that `lemonade-host stop` waits.
pub const HOST_STOP: StopLimits = StopLimits {
    turn: Duration::from_secs(3),
    exit: Duration::from_millis(1500),
};
/// The reason of the `stop` event when the host ends (section 7.1).
pub const HOST_STOPPED: &str = "host-stopped";
/// That of a process that has not begun with the last message, when the work goes on without it.
const NOT_BEGUN: &str = "not-begun";

/// Why a request to the agent has no result.
#[derive(Debug, Clone, PartialEq)]
pub enum CallError {
    /// The agent answered with this error.
    Refused { code: Option<i64>, message: String },
    /// The process ended, or its stdin is closed.
    Gone,
    /// No answer within the limit; the process goes on.
    Silent,
    /// A stop of the session waits, or the host ends: the wait gave way.
    GaveWay,
}

impl CallError {
    /// The error in the agent's answer `message`, when it is one.
    pub fn of(message: &Value) -> Option<CallError> {
        let error = message.get("error").filter(|error| !error.is_null())?;
        Some(CallError::Refused {
            code: error.get("code").and_then(Value::as_i64),
            message: error
                .get("message")
                .and_then(Value::as_str)
                .map_or_else(|| error.to_string(), str::to_owned),
        })
    }
}

/// A message without an answer yet: a late one still tells what became of it.
#[derive(Debug, Clone, Copy)]
struct Late {
    /// The prompt event of the message.
    event: i64,
    /// Sent as `turn/start`: the start of a turn answers it too.
    turn: bool,
}

/// How a message starts a turn.
#[derive(Debug, Clone, Copy, Default)]
pub struct Turn<'a> {
    /// The prompt event of the message.
    pub event: i64,
    pub effort: Option<&'a str>,
    pub model: Option<&'a str>,
}

/// A server request of Codex that waits for the person (an approval or a question; slices S4
/// and S5 answer them).
#[derive(Debug, Clone, PartialEq)]
pub struct PendingRequest {
    pub id: Value,
    pub method: String,
    pub params: Value,
}

/// The state of a driver, under its lock.
#[derive(Debug)]
pub struct State {
    pub process: Process,
    /// The agent's session: the UUID LEMON chose (Claude Code) or the thread (Codex).
    pub agent_session: Option<String>,
    /// The calls (Claude Code) or items (Codex) that run: a pause waits for them.
    pub running: HashSet<String>,
    /// The subagent's call each running call belongs to, for the calls of a subagent.
    pub parents: HashMap<String, String>,
    /// Codex: the running items of other threads, sub-agents', with the thread of each.
    pub elsewhere: HashMap<String, String>,
    /// The `ask_decision` calls Codex runs: the thread, the item and the question.
    pub asking: Vec<(String, String, String)>,
    pub turn_running: bool,
    pub pause_pending: bool,
    pub interrupt: Option<Halt>,
    interrupt_gen: u64,
    turns: u64,
    /// Claude Code: the results still to come, one per turn that runs or waits behind it. A
    /// line written while no turn runs, or before the turn's `system/init`, is a turn of its own.
    awaited: u32,
    /// Claude Code: lines written during a turn (after its `system/init`). Each is taken into
    /// that turn or waits as the next turn; only a `system/init` after the `result` tells.
    steered: u32,
    /// Claude Code: between a turn's `system/init` and its `result`.
    in_turn: bool,
    /// Claude Code: the generation of the wait for a queued turn's `system/init`.
    settle: u64,
    /// Claude Code: when the `result` came that the settle wait holds back, and what it says.
    result_at: i64,
    result_over: Over,
    /// Claude Code: a `result` is held back by the settle wait (its turn's end is not applied
    /// yet). A command, a new turn or the end of the wait ends the holding.
    held: bool,
    /// Codex: the ID of the `account/read` request whose answer tells the billing.
    account_request: Option<i64>,
    pub exited: bool,
    /// Why the host ended the process, when it did.
    failure: Option<Coded>,
    pub requests: Vec<PendingRequest>,
    /// An approval or a question of the session is pending in the journal (`Driver::asked`).
    asked: bool,
    /// Codex says that its thread waits for an approval (`thread/status/changed`).
    flagged: bool,
    logged: HashSet<String>,
    /// Codex: LEMON's MCP server reported `ready` (section 7.3).
    lemon_ready: bool,
    /// The effort the session was started with: a resume keeps it.
    effort: Option<String>,
    /// The agent of a code Run (section 14.3).
    pub of_run: bool,
    /// Nothing of the process is stored any more: the host ends, and the next one finds the Run's
    /// agent as it was and says that it was interrupted.
    quiet: bool,
    /// Claude Code: the prompt events of lines written for a turn that has not begun.
    unread: VecDeque<i64>,
    /// Claude Code: those of lines written during the running turn, or queued behind it.
    steers: Vec<i64>,
    /// Codex: the messages that ran out of their limit, by the ID of their request.
    late: HashMap<i64, Late>,
    /// Another process goes on with the session: how this one exits says nothing about the work.
    replaced: bool,
    /// Threads that end this process now (`stop`).
    enders: u32,
    /// The text the agent writes now (section 6.4).
    writing: Writing,
    /// Codex: the person denied a request and stopped the turn with the same answer (`cancel`).
    cancelled: bool,
}

impl State {
    /// The one rule for `waiting` (section 7.1): something of the session waits for the person. The
    /// journal says so for every tool; a Codex request does before it is stored.
    fn waits(&self) -> bool {
        self.asked || self.flagged || !self.requests.is_empty()
    }

    /// The Codex thread a message names when it is not the session's own: a sub-agent the
    /// session's agent started. Its turn is not the person's (section 7.3).
    fn elsewhere_of<'a>(&self, params: &'a Value) -> Option<&'a str> {
        let own = self.agent_session.as_deref()?;
        params["threadId"]
            .as_str()
            .filter(|thread| !thread.is_empty() && *thread != own)
    }
}

/// Whether a fact completes what the session's own agent was writing.
fn is_own_words(fact: &Fact) -> bool {
    matches!(
        fact,
        Fact::Message { subagent: None, .. } | Fact::Final { .. }
    )
}

/// The `Process` record of section 22.2: `effort` is absent when none was chosen.
pub fn record(process: &Process, effort: Option<&str>) -> Value {
    let mut record = serde_json::to_value(process).unwrap_or(Value::Null);
    if let (Some(effort), Some(fields)) = (effort, record.as_object_mut()) {
        fields.insert("effort".to_owned(), json!(effort));
    }
    record
}

/// One agent process.
pub struct Driver {
    pub tool: Tool,
    session: i64,
    inner: Weak<Inner>,
    st: Mutex<State>,
    cv: Condvar,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pub pid: u32,
    stderr: Arc<Mutex<Ring>>,
    responses: Mutex<HashMap<i64, mpsc::Sender<Value>>>,
    next_id: AtomicI64,
}

/// Sets the process notice of section 7.2 and 7.3 while LEMON's MCP server is not available, and
/// clears it once it is (another notice stays). Returns whether the notice changed.
pub fn lemon_tools(st: &mut State, available: bool) -> bool {
    let shown = st
        .process
        .notice
        .as_ref()
        .is_some_and(|notice| notice.code == LEMON_TOOLS_UNAVAILABLE);
    match (available, shown) {
        (true, true) => st.process.notice = None,
        (false, false) => {
            st.process.notice = Some(crate::coded!(
                "session.lemonToolsUnavailable",
                json!({}),
                "LEMON tools are not available in this conversation"
            ));
        }
        _ => return false,
    }
    true
}

/// A turn begins: what the agent reported in the last one is told no more.
fn forget_reported(process: &mut Process) {
    if process
        .notice
        .as_ref()
        .is_some_and(|notice| notice.code == refusal::REPORTED)
    {
        process.notice = None;
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0))
}

/// One line of the agent's stdout.
enum Line {
    Text(Vec<u8>),
    TooLong,
    End,
}

fn read_line(reader: &mut BufReader<ChildStdout>, max: usize) -> Line {
    let mut line = Vec::new();
    loop {
        let (done, used) = match reader.fill_buf() {
            Ok([]) => {
                return if line.is_empty() {
                    Line::End
                } else {
                    Line::Text(line)
                };
            }
            Ok(buffer) => match buffer.iter().position(|&b| b == b'\n') {
                Some(at) => {
                    line.extend_from_slice(&buffer[..at]);
                    (true, at + 1)
                }
                None => {
                    line.extend_from_slice(buffer);
                    (false, buffer.len())
                }
            },
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return Line::End,
        };
        reader.consume(used);
        if line.len() > max {
            return Line::TooLong;
        }
        if done {
            return Line::Text(line);
        }
    }
}

impl Driver {
    /// A driver for a started process; its reader starts at once.
    pub fn start(
        tool: Tool,
        inner: Weak<Inner>,
        spawned: Spawned,
        process: Process,
        agent_session: Option<String>,
        effort: Option<String>,
        session: i64,
    ) -> Arc<Driver> {
        let Spawned {
            child,
            stdin,
            stdout,
            stderr,
            pid,
        } = spawned;
        let mut process = process;
        process.pid = Some(pid);
        let driver = Arc::new(Driver {
            tool,
            session,
            inner,
            st: Mutex::new(State {
                process,
                agent_session,
                running: HashSet::new(),
                parents: HashMap::new(),
                elsewhere: HashMap::new(),
                asking: Vec::new(),
                turn_running: false,
                pause_pending: false,
                interrupt: None,
                interrupt_gen: 0,
                turns: 0,
                awaited: 0,
                steered: 0,
                in_turn: false,
                settle: 0,
                result_at: 0,
                result_over: Over::Done,
                held: false,
                account_request: None,
                exited: false,
                failure: None,
                requests: Vec::new(),
                asked: false,
                flagged: false,
                logged: HashSet::new(),
                lemon_ready: false,
                effort,
                of_run: false,
                quiet: false,
                unread: VecDeque::new(),
                steers: Vec::new(),
                late: HashMap::new(),
                replaced: false,
                enders: 0,
                writing: Writing::default(),
                cancelled: false,
            }),
            cv: Condvar::new(),
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            pid,
            stderr,
            responses: Mutex::new(HashMap::new()),
            next_id: AtomicI64::new(1),
        });
        let reader = Arc::clone(&driver);
        thread::spawn(move || reader.read(stdout));
        driver
    }

    pub fn session(&self) -> i64 {
        self.session
    }

    pub fn lock(&self) -> MutexGuard<'_, State> {
        self.st.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn push(&self, op: Op) {
        if let Some(inner) = self.inner.upgrade() {
            inner.push(op);
        }
    }

    /// Queues what the steps reader found in a line, before the line's facts.
    fn steps(&self, parsed: crate::steps::Parsed) {
        let session = self.session;
        if !parsed.steps.is_empty() || !parsed.thinking.is_empty() {
            self.push(Op::Steps { session, parsed });
        }
    }

    fn facts(&self, at: i64, facts: Vec<Fact>) {
        let session = self.session;
        if !facts.is_empty() {
            self.push(Op::Facts { session, at, facts });
        }
    }

    fn usage(&self, at: i64, update: UsageUpdate) {
        self.push(Op::Usage {
            session: self.session,
            at,
            update,
        });
    }

    /// Queues what became of the message of the prompt event `event`.
    fn fate(&self, event: i64, fate: Fate) {
        self.push(Op::Delivery {
            tool: self.tool,
            event,
            fate,
        });
    }

    /// Moves the process to `state` and queues the update: the session state it implies, the
    /// session event of `phase`, and the end of the running episode.
    pub fn update(
        &self,
        st: &mut State,
        state: &'static str,
        phase: Option<(&'static str, Option<String>)>,
        episode_end: Option<&'static str>,
    ) {
        self.update_at(st, now_ms(), state, phase, episode_end);
    }

    /// `update` for a change that happened at `at` (the end of a turn whose result was held
    /// back).
    pub fn update_at(
        &self,
        st: &mut State,
        at: i64,
        state: &'static str,
        phase: Option<(&'static str, Option<String>)>,
        episode_end: Option<&'static str>,
    ) {
        // A turn that runs while something waits for the person is `waiting`, whoever says that it
        // runs.
        let state = match state {
            "running" | "waiting" if st.waits() => "waiting",
            "waiting" => "running",
            other => other,
        };
        st.process.state = state;
        if !st.quiet {
            self.push(Op::Process {
                session: self.session,
                update: ProcessUpdate {
                    at,
                    process: record(&st.process, st.effort.as_deref()),
                    state: session_state(state),
                    phase,
                    agent_session: st.agent_session.clone(),
                    model: st.process.model.clone(),
                    episode_end,
                },
            });
        }
        self.cv.notify_all();
    }

    /// Something of the session began or stopped to wait for the person: a turn that runs says so.
    /// Every change is a new row of the session, which its readers see.
    fn settle_waiting(&self, st: &mut State) {
        let state = st.process.state;
        if (state == "running" && st.waits()) || (state == "waiting" && !st.waits()) {
            self.update(st, "running", None, None);
        }
    }

    /// Whether an approval or a question of the session is pending in the journal.
    pub fn asked(&self, asked: bool) {
        let mut st = self.lock();
        st.asked = asked;
        self.settle_waiting(&mut st);
    }

    pub fn write_line(&self, line: &str) -> io::Result<()> {
        let mut stdin = self.stdin.lock().unwrap_or_else(PoisonError::into_inner);
        let pipe = stdin
            .as_mut()
            .ok_or_else(|| io::Error::from(io::ErrorKind::BrokenPipe))?;
        pipe.write_all(line.as_bytes())?;
        pipe.write_all(b"\n")?;
        pipe.flush()
    }

    /// Writes a person's message to Claude Code and counts the turn it asks for (section 7.2):
    /// a line written while a turn runs may be taken into it or wait as the next turn, so the
    /// turn's `result` is told apart by what follows it (`turn_ended_claude`). `event` is the
    /// prompt event of the message.
    pub fn user_line(&self, text: &str, event: i64) -> Result<(), CallError> {
        {
            let mut st = self.lock();
            if st.exited {
                self.fate(event, Fate::Lost);
                return Err(CallError::Gone);
            }
            st.turn_running = true;
            if st.in_turn {
                st.steered += 1;
                st.steers.push(event);
            } else {
                st.awaited += 1;
                st.unread.push_back(event);
            }
            // A message is a command: it moves the settle generation, so that the wait of a
            // held result ends without ending the turn this message starts (the old timer
            // would mark that turn's episode done and the session idle).
            st.held = false;
            st.settle += 1;
            self.cv.notify_all();
        }
        if self.write_line(&claude::user_line(text)).is_ok() {
            return Ok(());
        }
        // The pipe broke, so the line did not arrive whole and the agent drops it.
        let mut st = self.lock();
        st.unread.retain(|e| *e != event);
        st.steers.retain(|e| *e != event);
        self.fate(event, Fate::Lost);
        Err(if self.gives_way() {
            CallError::GaveWay
        } else {
            CallError::Gone
        })
    }

    pub fn close_stdin(&self) {
        self.stdin
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
    }

    /// `close_stdin`, unless a line is being written: an agent that does not read keeps the writer
    /// waiting, and only the end of its process ends that.
    fn close_stdin_unless_busy(&self) {
        match self.stdin.try_lock() {
            Ok(mut stdin) => drop(stdin.take()),
            Err(TryLockError::Poisoned(stdin)) => drop(stdin.into_inner().take()),
            Err(TryLockError::WouldBlock) => {}
        }
    }

    /// Whether what waits for this agent gives way now: a stop of the session stands behind it,
    /// or the host ends.
    fn gives_way(&self) -> bool {
        self.inner
            .upgrade()
            .is_none_or(|inner| inner.gives_way(self.session))
    }

    /// Ends every wait for an answer of this agent: a stop waits behind it, or the host ends.
    pub fn release(&self) {
        self.responses
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        // A change of the state wakes `wait_until`, whose caller looks whether it gives way.
        let _st = self.lock();
        self.cv.notify_all();
    }

    /// Waits until `done` holds or `limit` passes; returns whether it holds.
    pub fn wait_until(&self, limit: Duration, done: impl Fn(&State) -> bool) -> bool {
        let deadline = Instant::now() + limit;
        let mut st = self.lock();
        loop {
            if done(&st) {
                return true;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            st = self
                .cv
                .wait_timeout(st, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    /// Ends the process group: SIGTERM, then SIGKILL after 2 s.
    pub fn end_group(self: &Arc<Self>) {
        process::signal_group(self.pid, false);
        #[cfg(not(unix))]
        if let Some(child) = self
            .child
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
        {
            let _ = child.kill();
        }
        let me = Arc::clone(self);
        thread::spawn(move || {
            if !me.wait_until(Duration::from_secs(2), |st| st.exited) {
                process::signal_group(me.pid, true);
            }
        });
    }

    /// Ends the process because something went wrong; the session fails with `error`.
    pub fn fail(self: &Arc<Self>, st: &mut State, error: Coded) {
        if st.exited || st.failure.is_some() {
            return;
        }
        eprintln!("LEMON host: session {}: {}", self.session(), error.code);
        st.failure = Some(error);
        self.end_group();
    }

    /// A Codex request whose answer the caller waits for (never under the state lock).
    pub fn call(
        &self,
        build: impl FnOnce(i64) -> String,
        limit: Duration,
    ) -> Result<Value, CallError> {
        self.call_for(None, build, limit)
    }

    /// `call` for the message of `late`: without an answer in time its delivery is unknown, and a
    /// late answer still settles it.
    fn call_for(
        &self,
        late: Option<Late>,
        build: impl FnOnce(i64) -> String,
        limit: Duration,
    ) -> Result<Value, CallError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (send, receive) = mpsc::channel();
        let answers = || {
            self.responses
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
        };
        answers().insert(id, send);
        // Looked at after the entry is there: a stop that came before it had no wait to end.
        if self.gives_way() {
            answers().remove(&id);
            return Err(CallError::GaveWay);
        }
        if self.lock().exited || self.write_line(&build(id)).is_err() {
            answers().remove(&id);
            return Err(if self.gives_way() {
                CallError::GaveWay
            } else {
                CallError::Gone
            });
        }
        let mut answer = receive.recv_timeout(limit);
        if answer == Err(RecvTimeoutError::Timeout) {
            let mut st = self.lock();
            if answers().remove(&id).is_some() {
                if let Some(late) = late {
                    st.late.insert(id, late);
                    let fate = if late.turn {
                        Fate::Unbegun
                    } else {
                        Fate::Unknown
                    };
                    self.fate(late.event, fate);
                }
                return Err(CallError::Silent);
            }
            // The reader took the entry just now, to answer it.
            drop(st);
            answer = receive.recv().map_err(|_| RecvTimeoutError::Disconnected);
        }
        let Ok(message) = answer else {
            return Err(if self.gives_way() {
                CallError::GaveWay
            } else {
                CallError::Gone
            });
        };
        match CallError::of(&message) {
            Some(error) => Err(error),
            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
        }
    }

    /// Asks Codex for the account (`account/read`, once after `initialize`): the reader turns
    /// its answer into the session's billing.
    pub fn ask_account(&self) {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        self.lock().account_request = Some(id);
        let _ = self.write_line(&codex::account_read(id));
    }

    /// The line that interrupts the running turn (Claude Code's control request or Codex
    /// `turn/interrupt`), counted as sent for `why`. `None` without a turn to interrupt.
    fn interrupt_line(&self, st: &mut State, why: Halt) -> Option<String> {
        let line = match self.tool {
            Tool::Claude => claude::interrupt_line(&format!("lemon-int-{}", st.interrupt_gen + 1)),
            Tool::Codex => {
                let id = self.next_id.fetch_add(1, Ordering::SeqCst);
                let thread = st.agent_session.as_deref()?;
                codex::turn_interrupt(id, thread, st.process.turn.as_deref()?)
            }
        };
        st.interrupt = Some(why);
        st.interrupt_gen += 1;
        Some(line)
    }

    /// Writes the interrupt now, for a pause or an interrupt. The turn has its limit to end.
    pub fn interrupt_now(self: &Arc<Self>, st: &mut State, why: Halt) {
        let Some(line) = self.interrupt_line(st, why) else {
            return;
        };
        let _ = self.write_line(&line);
        let generation = st.interrupt_gen;
        let me = Arc::clone(self);
        thread::spawn(move || {
            if me.wait_until(INTERRUPT_LIMIT, |st| {
                st.exited || st.interrupt_gen != generation || st.interrupt.is_none()
            }) {
                return;
            }
            let mut st = me.lock();
            let error = crate::coded!(
                "session.error.interruptTimeout",
                json!({ "tool": me.tool.label() }),
                format!(
                    "{} did not confirm the interrupt within 10 seconds, so LEMON ended it.",
                    me.tool.label()
                )
            );
            me.fail(&mut st, error);
        });
    }

    /// `session.pause` (section 7.1).
    pub fn pause(self: &Arc<Self>) -> ApiResult<()> {
        let mut st = self.lock();
        // A held result is the end of the turn: only the wait for a queued turn is left to
        // settle, so the session is idle and pauses at once, with no interrupt to send.
        self.settle_held(&mut st);
        match st.process.state {
            "starting" | "running" | "waiting" => {
                self.update(&mut st, "pausing", None, None);
                if st.running.is_empty() {
                    self.interrupt_now(&mut st, Halt::Pause);
                } else {
                    st.pause_pending = true;
                }
                Ok(())
            }
            "idle" => {
                st.process.paused = true;
                self.update(&mut st, "paused", Some(("paused", None)), None);
                Ok(())
            }
            "pausing" | "paused" => Ok(()),
            "stopping" => Err(refusal::stopping()),
            _ => Err(refusal::ended()),
        }
    }

    /// `session.interrupt`: interrupts the running turn at once.
    pub fn interrupt(self: &Arc<Self>) -> ApiResult<()> {
        let mut st = self.lock();
        // Nothing runs but the wait after a result: the turn has ended, so settle it at once.
        if self.settle_held(&mut st) {
            return Ok(());
        }
        if !matches!(
            st.process.state,
            "starting" | "running" | "waiting" | "pausing"
        ) {
            return Err(refusal::no_turn());
        }
        st.pause_pending = false;
        self.interrupt_now(&mut st, Halt::Interrupt);
        Ok(())
    }

    /// `session.stop`: interrupt; after the turn ends or 5 s, close stdin; after 5 s more, end
    /// the process group (section 7.2). `reason` goes into the `stop` event: null when the
    /// person's command stopped the session, else why LEMON ended it (`run-applied` and the
    /// others of section 7.1).
    pub fn stop(self: &Arc<Self>, reason: Option<String>) {
        self.stop_within(reason, STOP);
    }

    /// The host ends, and this agent with it (section 2.3).
    pub fn stop_with_host(self: &Arc<Self>) {
        {
            let mut st = self.lock();
            st.quiet = st.of_run;
        }
        self.stop_within(Some(HOST_STOPPED.to_owned()), HOST_STOP);
    }

    fn stop_within(self: &Arc<Self>, reason: Option<String>, limits: StopLimits) {
        let mut st = self.lock();
        if st.exited || st.process.state == "stopping" {
            return;
        }
        // A held result settles first: no turn runs, so no interrupt is written.
        self.settle_held(&mut st);
        st.pause_pending = false;
        // An agent that still starts has no turn to interrupt and nothing to finish.
        let unbegun = st.turn_running && st.process.turn.is_none();
        let interrupt = (st.turn_running && !unbegun)
            .then(|| self.interrupt_line(&mut st, Halt::Stop))
            .flatten();
        self.update(&mut st, "stopping", Some(("stop", reason)), None);
        st.enders += 1;
        drop(st);
        if let Some(line) = interrupt {
            // On its own thread: an agent that does not read its stdin must not hold the stop.
            let me = Arc::clone(self);
            thread::spawn(move || me.write_line(&line));
        }
        let me = Arc::clone(self);
        thread::spawn(move || {
            if !unbegun {
                me.wait_until(limits.turn, |st| !st.turn_running || st.exited);
            }
            me.close_stdin_unless_busy();
            let exit = if unbegun { UNBEGUN_EXIT } else { limits.exit };
            if !me.wait_until(exit, |st| st.exited) {
                me.end_group();
            }
            me.wait_until(Duration::from_secs(3), |st| st.exited);
            // Hooks or tools the agent left behind go with it.
            if process::group_alive(me.pid) {
                thread::sleep(Duration::from_millis(500));
                process::signal_group(me.pid, true);
            }
            let mut st = me.lock();
            st.enders -= 1;
            me.cv.notify_all();
        });
    }

    /// Whether the process has ended and nothing it started is still being ended.
    pub fn gone(&self) -> bool {
        let st = self.lock();
        st.exited && st.enders == 0
    }

    /// Whether it has neither begun nor refused the turn of a message in time.
    pub fn in_doubt(&self) -> bool {
        self.lock().late.values().any(|late| late.turn)
    }

    /// Ends the process for another one that goes on with its session.
    pub fn make_room(self: &Arc<Self>) {
        self.lock().replaced = true;
        self.stop_within(Some(NOT_BEGUN.to_owned()), HOST_STOP);
    }

    /// The message of the prompt event `event` did not reach the agent.
    pub fn not_taken(&self, event: i64) {
        self.fate(event, Fate::NotTaken);
    }

    /// Ends the process group now.
    pub fn kill(&self) {
        process::signal_group(self.pid, true);
    }

    /// Starts a turn with `text` (a new message, Continue, or the first message after a
    /// resume). A message that does not start one leaves the session as it was and says so.
    pub fn send_turn(self: &Arc<Self>, text: &str, turn: Turn<'_>) -> Result<(), CallError> {
        let (was, was_paused, old) = {
            let mut st = self.lock();
            if st.exited || st.process.state == "stopping" {
                self.fate(turn.event, Fate::NotTaken);
                return Err(if st.exited {
                    CallError::Gone
                } else {
                    CallError::GaveWay
                });
            }
            let was = (st.process.state, st.process.paused, st.process.turn.clone());
            st.process.paused = false;
            st.turn_running = true;
            let phase = was.1.then_some(("resumed", None));
            self.update(&mut st, "running", phase, None);
            was
        };
        if self.tool == Tool::Claude {
            return self.user_line(text, turn.event);
        }
        let thread = self.lock().agent_session.clone().unwrap_or_default();
        let late = Late {
            event: turn.event,
            turn: true,
        };
        let answer = self.call_for(
            Some(late),
            |id| codex::turn_start(id, &thread, text, turn.effort, turn.model),
            ANSWER_LIMIT,
        );
        let mut st = self.lock();
        let error = match answer {
            Ok(result) => {
                if let Some(id) = result
                    .get("turn")
                    .and_then(|t| t.get("id"))
                    .and_then(Value::as_str)
                {
                    st.process.turn = Some(id.to_owned());
                    let state = st.process.state;
                    self.update(&mut st, state, None, None);
                }
                return Ok(());
            }
            // The turn began: that is an answer too.
            Err(_) if !st.exited && st.process.turn.is_some() && st.process.turn != old => {
                return Ok(());
            }
            Err(error) => error,
        };
        if error != CallError::Silent {
            self.fate(turn.event, Fate::NotTaken);
        }
        if !st.exited
            && matches!(st.process.state, "running" | "waiting")
            && matches!(was, "idle" | "paused")
        {
            st.turn_running = false;
            st.process.paused = was_paused;
            let phase = was_paused.then_some(("paused", None));
            self.update(&mut st, was, phase, Some("interrupted"));
        }
        Err(error)
    }

    /// A message during a running turn (section 7.2 and 7.3). Returns `true` when it steered the
    /// turn, `false` when Codex had ended the turn and the text started a new one. A steer without
    /// an answer may have arrived, so it is never sent again.
    pub fn steer(self: &Arc<Self>, text: &str, event: i64) -> Result<bool, CallError> {
        if self.tool == Tool::Claude {
            return self.user_line(text, event).map(|()| true);
        }
        let (thread, turn) = {
            let st = self.lock();
            (
                st.agent_session.clone().unwrap_or_default(),
                st.process.turn.clone(),
            )
        };
        if let Some(turn) = turn {
            let late = Late { event, turn: false };
            match self.call_for(
                Some(late),
                |id| codex::turn_steer(id, &thread, &turn, text),
                ANSWER_LIMIT,
            ) {
                Ok(_) => return Ok(true),
                // The turn had ended: the message starts the next one. The notice of that end can come
                // right behind the refusal, and is of the turn before.
                Err(CallError::Refused { .. }) => {
                    self.wait_until(END_LIMIT, |st| !st.turn_running || st.exited);
                }
                Err(CallError::Silent) => return Err(CallError::Silent),
                Err(error) => {
                    self.fate(event, Fate::Lost);
                    return Err(error);
                }
            }
        }
        {
            // A process that has ended meanwhile begins no turn, and how it ended is told already.
            let st = self.lock();
            if !st.exited {
                self.push(Op::NextTurn {
                    event,
                    at: now_ms(),
                });
            }
        }
        let turn = Turn {
            event,
            ..Turn::default()
        };
        self.send_turn(text, turn).map(|()| false)
    }

    /// Answers a pending Codex server request (an approval or a question).
    pub fn answer(&self, id: &Value, result: &str) -> bool {
        let mut st = self.lock();
        let Some(at) = st.requests.iter().position(|r| &r.id == id) else {
            return false;
        };
        let request = st.requests.remove(at);
        let sent = self.write_line(&codex::response(id, result)).is_ok();
        // `Deny and stop` of what a sub-agent asked ends the sub-agent's turn.
        let own = st.elsewhere_of(&request.params).is_none();
        st.cancelled |= sent && own && codex::cancels(result);
        st.flagged &= !st.requests.is_empty();
        self.settle_waiting(&mut st);
        sent
    }

    fn log_once(&self, st: &mut State, name: &str, text: &str) {
        if st.logged.insert(name.to_owned()) {
            eprintln!("LEMON host: session {}: {text}", self.session());
        }
    }

    /// Codex: from `thread/start` on, LEMON's MCP server has `limit` to report `ready`; after
    /// that the process notice says that LEMON's tools are not available (section 7.3).
    pub fn expect_lemon_server(self: &Arc<Self>, limit: Duration) {
        let me = Arc::clone(self);
        thread::spawn(move || {
            if me.wait_until(limit, |st| st.lemon_ready || st.exited) {
                return;
            }
            let mut st = me.lock();
            if !st.lemon_ready && !st.exited && lemon_tools(&mut st, false) {
                me.log_once(
                    &mut st,
                    "lemon-server",
                    "LEMON tools are not available in this conversation",
                );
                let state = st.process.state;
                me.update(&mut st, state, None, None);
            }
        });
    }

    fn read(self: Arc<Self>, stdout: ChildStdout) {
        let mut reader = BufReader::with_capacity(64 * 1024, stdout);
        let mut claude_parser = claude::Parser::new();
        let mut codex_parser = codex::Parser::new();
        codex_parser.asides = (self.inner.upgrade()).is_some_and(|inner| inner.of_window());
        let mut claude_usage = crate::usage::claude::Stream::new();
        // LEMON's MCP server runs in every driven session: it stores the `report_step` calls.
        let mut claude_steps = crate::steps::ClaudeReader::without_report_step();
        let mut codex_steps = crate::steps::CodexReader::new();
        loop {
            match read_line(&mut reader, claude::MAX_LINE) {
                Line::End => break,
                Line::TooLong => {
                    let mut st = self.lock();
                    let error = match self.tool {
                        Tool::Claude => crate::coded!(
                            "session.error.lineTooLong",
                            json!({}),
                            "Claude Code sent a line above 16 MiB."
                        ),
                        Tool::Codex => refusal::protocol_error(self.tool, "a line above 16 MiB"),
                    };
                    self.fail(&mut st, error);
                    break;
                }
                Line::Text(bytes) => {
                    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                        let mut st = self.lock();
                        self.log_once(
                            &mut st,
                            "not-json",
                            "the agent printed a line that is not JSON",
                        );
                        continue;
                    };
                    match self.tool {
                        Tool::Claude => self.on_claude(
                            &mut claude_parser,
                            &mut claude_steps,
                            &mut claude_usage,
                            &value,
                        ),
                        Tool::Codex => self.on_codex(&mut codex_parser, &mut codex_steps, &value),
                    }
                }
            }
        }
        // A command that still waited for an edit when the process ended is not lost.
        self.facts(now_ms(), claude_parser.over());
        self.finish();
    }

    fn on_claude(
        self: &Arc<Self>,
        parser: &mut claude::Parser,
        steps: &mut crate::steps::ClaudeReader,
        usage: &mut crate::usage::claude::Stream,
        line: &Value,
    ) {
        let parsed = parser.line(line);
        let at = now_ms();
        let found = if claude::own_words(line) {
            crate::steps::Parsed::default()
        } else {
            steps.line(line, at)
        };
        let mut st = self.lock();
        for signal in &parsed.signals {
            if let claude::Signal::Init { session_id, .. } = signal
                && st.agent_session.as_deref() != Some(session_id.as_str())
            {
                let error = crate::coded!(
                    "session.error.otherSession",
                    json!({}),
                    "Claude Code started another conversation."
                );
                self.fail(&mut st, error);
                return;
            }
        }
        self.steps(found);
        let complete = parsed.facts.iter().any(is_own_words);
        self.facts(at, parsed.facts);
        if complete {
            self.wrote(&mut st);
        }
        // Usage: each message once per `message.id`, the turn's result, the billing of the init
        // line (the store counts a key once, so a line that comes twice adds nothing).
        for update in usage.line(line) {
            self.usage(at, UsageUpdate::Claude(update));
        }
        for signal in parsed.signals {
            match signal {
                claude::Signal::Init { model, mcp, .. } => {
                    if model.is_some() {
                        st.process.model = model;
                    }
                    if mcp.as_deref() != Some("connected") {
                        self.log_once(
                            &mut st,
                            "mcp",
                            "LEMON tools are not available in this conversation",
                        );
                    }
                    // The update below records it (section 7.2). The error of an earlier turn is over.
                    forget_reported(&mut st.process);
                    lemon_tools(&mut st, mcp.as_deref() == Some("connected"));
                    st.turns += 1;
                    st.process.turn = Some(st.turns.to_string());
                    st.turn_running = true;
                    // A turn starts: the one a held-back result waited for, or one nobody
                    // asked for here.
                    st.in_turn = true;
                    st.awaited = st.awaited.max(1);
                    // It took the first line that waited; the others wait behind it.
                    st.steers.clear();
                    st.unread.pop_front();
                    let behind = std::mem::take(&mut st.unread);
                    st.steers.extend(behind);
                    st.held = false;
                    st.settle += 1;
                    self.cv.notify_all();
                    let state = match st.process.state {
                        "starting" | "idle" => "running",
                        other => other,
                    };
                    self.update(&mut st, state, None, None);
                }
                claude::Signal::ToolUse { id } => {
                    self.wrote(&mut st);
                    if let Some(parent) = line["parent_tool_use_id"].as_str() {
                        st.parents.insert(id.clone(), parent.to_owned());
                    }
                    st.running.insert(id);
                }
                claude::Signal::ToolResult { id } => {
                    st.running.remove(&id);
                    st.parents.remove(&id);
                    self.pause_point(&mut st);
                    if let Some(bridge) = self.approvals() {
                        bridge.call_ended(self.session(), id, st.interrupt.is_some());
                    }
                }
                claude::Signal::Result { subtype, error } => {
                    let over = match error {
                        Some(said) => Over::Failed(said),
                        None if subtype == "error_during_execution" => Over::Interrupted,
                        None => Over::Done,
                    };
                    self.claude_result(&mut st, at, over);
                }
                claude::Signal::Unknown(name) => {
                    let text = format!("Claude Code sent an unknown line type {name}");
                    self.log_once(&mut st, &name, &text);
                }
                claude::Signal::Problem(message) => {
                    let said = refusal::reported(self.tool.label(), &message);
                    if st.process.notice.as_ref() != Some(&said) {
                        st.process.notice = Some(said);
                        let state = st.process.state;
                        self.update(&mut st, state, None, None);
                    }
                }
                claude::Signal::Writing(piece) => self.writes(&mut st, "", &piece),
                claude::Signal::ControlResponse { .. } | claude::Signal::Thinking => {}
            }
        }
    }

    /// The next piece of the text the agent writes: `DOING` shows it at most four times a second,
    /// and the last piece before a pause too.
    fn writes(self: &Arc<Self>, st: &mut State, item: &str, piece: &str) {
        st.writing.push(item, piece, now_ms());
        if st.writing.wait().is_zero() {
            self.show_writing(st);
        } else if !st.writing.timer {
            st.writing.timer = true;
            let me = Arc::clone(self);
            thread::spawn(move || {
                loop {
                    let wait = me.lock().writing.wait();
                    if wait.is_zero() {
                        break;
                    }
                    thread::sleep(wait);
                }
                let mut st = me.lock();
                st.writing.timer = false;
                me.show_writing(&mut st);
            });
        }
    }

    fn show_writing(&self, st: &mut State) {
        if st.quiet || st.exited {
            return;
        }
        if let Some(now) = st.writing.show() {
            self.push(Op::Writing {
                session: self.session,
                now: Some(now),
            });
        }
    }

    /// The message is complete, or something else began: nothing is written any more.
    fn wrote(&self, st: &mut State) {
        if st.writing.end() {
            self.push(Op::Writing {
                session: self.session,
                now: None,
            });
        }
    }

    /// The pause point: the last running call or item has ended, so the interrupt goes now.
    fn pause_point(self: &Arc<Self>, st: &mut State) {
        if st.pause_pending && st.running.is_empty() {
            st.pause_pending = false;
            self.interrupt_now(st, Halt::Pause);
        }
    }

    /// A Claude Code `result`. When lines were written that no turn took in, the next turn may
    /// already wait: this result then ends only its own turn, and the episode of the next one
    /// keeps running until the `result` of that turn (section 3.1). Nothing says whether such a
    /// line was taken into the turn that ended or waits, but a waiting one starts its turn with
    /// a `system/init` at once, so the end is held back until one comes or `QUEUE_SETTLE`
    /// passes (then the end is the time of this result).
    fn claude_result(self: &Arc<Self>, st: &mut State, at: i64, over: Over) {
        st.in_turn = false;
        st.awaited = st.awaited.saturating_sub(1) + std::mem::take(&mut st.steered);
        let plain = over != Over::Interrupted
            && st.interrupt.is_none()
            && !st.pause_pending
            && !matches!(st.process.state, "pausing" | "stopping");
        if st.awaited == 0 || !plain {
            st.awaited = 0;
            self.turn_ended(st, over, at);
            return;
        }
        self.calls_ended(st);
        st.result_at = at;
        st.result_over = over;
        st.held = true;
        st.settle += 1;
        let generation = st.settle;
        let me = Arc::clone(self);
        thread::spawn(move || {
            if me.wait_until(QUEUE_SETTLE, |st| st.exited || st.settle != generation) {
                return;
            }
            let mut st = me.lock();
            if st.exited || st.settle != generation {
                return;
            }
            // No turn followed: the lines were taken into the turn that ended.
            st.held = false;
            st.awaited = 0;
            let (over, at) = (st.result_over.clone(), st.result_at);
            me.turn_ended(&mut st, over, at);
        });
    }

    /// A pause, an interrupt or a stop finds the end of a turn held back by the settle wait:
    /// no turn runs, and the lines that may have queued one are not waited for any more. The
    /// turn ends now, at the time of its `result`, and the wait's timer finds the generation
    /// moved. Returns whether a held result was settled.
    fn settle_held(self: &Arc<Self>, st: &mut State) -> bool {
        if !st.held {
            return false;
        }
        st.held = false;
        st.settle += 1;
        st.awaited = 0;
        let (over, at) = (st.result_over.clone(), st.result_at);
        self.turn_ended(st, over, at);
        self.cv.notify_all();
        true
    }

    /// The turn's calls ended with it, and with them the approvals and questions they asked
    /// (section 8.6). A call of a subagent whose own call has a result is one of a background
    /// task, which goes on after the turn: what it asked stays.
    fn calls_ended(&self, st: &mut State) {
        let of_turn = |id: &String| {
            let mut call = id;
            while let Some(parent) = st.parents.get(call) {
                if !st.running.contains(parent) || parent == call {
                    return false;
                }
                call = parent;
            }
            true
        };
        let calls = st
            .running
            .iter()
            .filter(|id| of_turn(id))
            .cloned()
            .collect();
        st.running.clear();
        st.parents.clear();
        self.left_waiting(crate::approval::TurnEnd {
            calls,
            ..Default::default()
        });
    }

    /// Tells the approvals module what a turn left unanswered.
    fn left_waiting(&self, end: crate::approval::TurnEnd) {
        if let Some(bridge) = self.approvals() {
            bridge.turn_ended(self.session(), end);
        }
    }

    /// A turn of the Codex thread `thread` ended: its server requests and its questions are not
    /// waited for any more. Another thread of the session, a subagent's, keeps its own.
    fn codex_turn_ended(&self, st: &mut State, thread: &str, turn: &str) {
        let (ended, kept) = std::mem::take(&mut st.requests)
            .into_iter()
            .partition::<Vec<_>, _>(|request| {
                let of = |key: &str| request.params[key].as_str().filter(|id| !id.is_empty());
                match (of("turnId"), of("threadId").or(of("conversationId"))) {
                    (Some(asked), _) if !turn.is_empty() => asked == turn,
                    (_, Some(asked)) if !thread.is_empty() => asked == thread,
                    _ => true,
                }
            });
        st.requests = kept;
        let (asked, kept) = std::mem::take(&mut st.asking)
            .into_iter()
            .partition::<Vec<_>, _>(|(of, ..)| thread.is_empty() || of == thread);
        st.asking = kept;
        self.left_waiting(crate::approval::TurnEnd {
            requests: ended.into_iter().map(|request| request.id).collect(),
            questions: asked.into_iter().map(|(.., question)| question).collect(),
            ..Default::default()
        });
    }

    /// The turn ended at `at`: confirmed interrupt, pause, an error, or a normal end (section 7.1).
    fn turn_ended(self: &Arc<Self>, st: &mut State, over: Over, at: i64) {
        self.wrote(st);
        if self.tool == Tool::Claude {
            self.calls_ended(st);
        }
        st.running.clear();
        st.elsewhere.clear();
        st.flagged = false;
        st.turn_running = false;
        st.steers.clear();
        st.unread.clear();
        let why = st.interrupt.take();
        st.interrupt_gen += 1;
        let pausing = st.process.state == "pausing";
        st.pause_pending = false;
        // The person's own words for it: `You stopped this reply` (sections 7.1 and 9.4). A turn
        // that the agent ended itself has none.
        let cancelled = std::mem::take(&mut st.cancelled) && over == Over::Interrupted;
        let stopped = Some(("interrupted", None));
        let episode = if over != Over::Done || why.is_some() {
            "interrupted"
        } else {
            "done"
        };
        match why {
            Some(Halt::Stop) => self.cv.notify_all(),
            Some(Halt::Interrupt) => self.update_at(st, at, "idle", stopped, Some("interrupted")),
            _ if pausing || why == Some(Halt::Pause) => {
                st.process.paused = true;
                self.update_at(st, at, "paused", Some(("paused", None)), Some(episode));
            }
            _ if st.process.state == "stopping" => self.cv.notify_all(),
            _ => {
                let phase = match over {
                    Over::Interrupted if cancelled => stopped,
                    Over::Failed(said) => {
                        let label = self.tool.label();
                        st.process.notice = Some(refusal::reported(label, &said));
                        Some(("failed", Some(said)))
                    }
                    _ => None,
                };
                self.update_at(st, at, "idle", phase, Some(episode));
            }
        }
    }

    fn on_codex(
        self: &Arc<Self>,
        parser: &mut codex::Parser,
        steps: &mut crate::steps::CodexReader,
        message: &Value,
    ) {
        let parsed = parser.message(message);
        for signal in &parsed.signals {
            if let codex::Signal::Response { id, .. } = signal {
                let waiting = self
                    .responses
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(id);
                if let Some(send) = waiting {
                    let _ = send.send(message.clone());
                }
            }
        }
        // A file change's diff comes with its item, before the approval request (section 8.1).
        if message["method"] == "item/started"
            && let Some(bridge) = self.approvals()
        {
            bridge.item(self.session(), &message["params"]["item"]);
        }
        let at = now_ms();
        let mut st = self.lock();
        let params = message.get("params").unwrap_or(&Value::Null);
        // What another thread says, plans or thinks is a sub-agent's, as what a Claude Code line
        // with a `parent_tool_use_id` says (section 7.2).
        let other = st.elsewhere_of(params).map(str::to_owned);
        if let Some(method) = message.get("method").and_then(Value::as_str) {
            self.steps(match &other {
                Some(agent) => steps.of_subagent(agent, method, params, at),
                None if parsed.is_aside() => crate::steps::Parsed::default(),
                None => steps.notification(method, params, at),
            });
        }
        let facts: Vec<Fact> = match &other {
            Some(agent) => parsed
                .facts
                .into_iter()
                .filter_map(|fact| fact.of_subagent(agent))
                .collect(),
            None => parsed.facts,
        };
        let complete = facts.iter().any(is_own_words);
        self.facts(at, facts);
        if complete {
            self.wrote(&mut st);
        }
        match message.get("method").and_then(Value::as_str) {
            Some("thread/tokenUsage/updated") => {
                if let Some(snapshot) = crate::usage::codex::from_update(params) {
                    let model = st.process.model.clone();
                    // Each thread counts its own total, a sub-agent's as well (section 17.2).
                    let subagent = other.clone();
                    self.usage(
                        at,
                        UsageUpdate::Codex {
                            snapshot,
                            model,
                            subagent,
                        },
                    );
                }
            }
            Some("account/updated") => {
                if let Some(kind) = crate::usage::codex::billing_of_account(params) {
                    self.usage(at, UsageUpdate::Billing(kind));
                }
            }
            _ => {}
        }
        let item = &params["item"];
        if item["type"] == "mcpToolCall"
            && item["server"] == "lemonade"
            && item["tool"] == "ask_decision"
            && let Some(id) = item["id"].as_str()
        {
            st.asking.retain(|(_, asked, _)| asked != id);
            if message["method"] == "item/started"
                && let Some(question) = item["arguments"]["question"].as_str()
            {
                let thread = params["threadId"].as_str().unwrap_or("").to_owned();
                st.asking.push((thread, id.to_owned(), question.to_owned()));
            }
        }
        for signal in parsed.signals {
            match signal {
                codex::Signal::TurnStarted { .. } if other.is_some() => {}
                codex::Signal::Response { id, result, .. } => {
                    if let Some(late) = st.late.remove(&id) {
                        let fate = match result {
                            Some(_) if late.turn => Fate::Begun,
                            Some(_) => Fate::Taken,
                            None => Fate::NotTaken,
                        };
                        self.fate(late.event, fate);
                    }
                    if st.account_request == Some(id) {
                        st.account_request = None;
                        if let Some(kind) = result
                            .as_ref()
                            .and_then(crate::usage::codex::billing_of_account)
                        {
                            self.usage(at, UsageUpdate::Billing(kind));
                        }
                    }
                }
                codex::Signal::Request { id, method, params } => {
                    self.on_request(&mut st, id, method, params)
                }
                codex::Signal::TurnStarted { id } => {
                    st.late.retain(|_, late| {
                        if late.turn {
                            self.fate(late.event, Fate::Begun);
                        }
                        !late.turn
                    });
                    forget_reported(&mut st.process);
                    st.process.turn = Some(id);
                    st.turn_running = true;
                    let state = match st.process.state {
                        "starting" | "idle" => "running",
                        other => other,
                    };
                    self.update(&mut st, state, None, None);
                }
                codex::Signal::TurnCompleted { id, status, error } => {
                    let thread = params["threadId"].as_str().unwrap_or("");
                    self.codex_turn_ended(&mut st, thread, &id);
                    if other.is_some() {
                        // What it left running ended with it, and a pause waits for it no more.
                        let State {
                            running, elsewhere, ..
                        } = &mut *st;
                        elsewhere.retain(|item, of| of != thread || !running.remove(item));
                        self.pause_point(&mut st);
                    } else {
                        let over = match status.as_str() {
                            "interrupted" => Over::Interrupted,
                            "failed" => Over::Failed(error.unwrap_or(status)),
                            _ => Over::Done,
                        };
                        self.turn_ended(&mut st, over, at);
                        self.push(Op::TurnOver {
                            session: self.session,
                            at,
                        });
                    }
                }
                codex::Signal::Asked(asked) => match &other {
                    // Nobody can answer a sub-agent here: what it asks stays what it says.
                    Some(agent) => {
                        let said = Fact::Message {
                            id: Some(asked.call),
                            text: asked.text,
                            phase: None,
                            subagent: None,
                        };
                        self.facts(at, said.of_subagent(agent).into_iter().collect());
                    }
                    None => self.push(Op::Aside {
                        session: self.session,
                        at,
                        asked,
                    }),
                },
                codex::Signal::Replied { .. } if other.is_some() => {}
                codex::Signal::Replied { id, text, replies } => self.push(Op::Replied {
                    session: self.session,
                    at,
                    id,
                    text,
                    replies,
                }),
                codex::Signal::ItemStarted { id, .. } => {
                    match &other {
                        Some(thread) => {
                            st.elsewhere.insert(id.clone(), thread.clone());
                        }
                        None => self.wrote(&mut st),
                    }
                    st.running.insert(id);
                }
                codex::Signal::ItemCompleted { id, .. } => {
                    st.running.remove(&id);
                    st.elsewhere.remove(&id);
                    self.pause_point(&mut st);
                }
                codex::Signal::Waiting(waiting) => {
                    st.flagged = waiting;
                    self.settle_waiting(&mut st);
                }
                codex::Signal::Resolved { request } => {
                    if let Some(bridge) = self.approvals() {
                        bridge.resolved(self.session(), &request);
                    }
                    st.requests.retain(|r| r.id != request);
                    st.flagged &= !st.requests.is_empty();
                    self.settle_waiting(&mut st);
                }
                codex::Signal::LemonServer { status } => {
                    if status != "starting" && status != "ready" {
                        self.log_once(
                            &mut st,
                            "lemon-server",
                            "LEMON tools are not available in this conversation",
                        );
                    }
                    // Ready clears the notice; another status than starting sets it (section 7.3).
                    if status == "ready" {
                        st.lemon_ready = true;
                        self.cv.notify_all();
                    }
                    if status != "starting" && lemon_tools(&mut st, status == "ready") {
                        let state = st.process.state;
                        self.update(&mut st, state, None, None);
                    }
                }
                // Its message can hold what somebody said, and the log keeps none of that (section 16.4).
                codex::Signal::Problem { method, .. } => {
                    eprintln!("LEMON host: session {}: Codex {method}", self.session());
                }
                codex::Signal::Unknown(name) => {
                    let text = format!("Codex sent an unused notification {name}");
                    self.log_once(&mut st, &name, &text);
                }
                codex::Signal::Writing { .. } if other.is_some() => {}
                codex::Signal::Writing { item, piece } => self.writes(&mut st, &item, &piece),
                codex::Signal::Thinking => {}
            }
        }
    }

    /// A server request of Codex (section 7.3).
    /// The approvals module's bridge, when the host wired it (docs/extension.md section 8.3).
    fn approvals(&self) -> Option<crate::approval::Bridge> {
        self.inner.upgrade().and_then(|inner| inner.approvals())
    }

    fn on_request(self: &Arc<Self>, st: &mut State, id: Value, method: String, params: Value) {
        // LEMON's own tools are allowed at once (section 7.3).
        if method == "mcpServer/elicitation/request" && codex::lemon_tool_call(&params) {
            let _ = self.write_line(&codex::response(&id, codex::ACCEPT_SESSION));
            return;
        }
        if crate::approval::Bridge::handles(&method)
            && let Some(bridge) = self.approvals()
        {
            // LEMON's approvals answer it, after the LEMON rules and the session rules of the
            // Tools choice (sections 7.4 and 8.4); a question waits for the person (section
            // 10.3).
            let request = PendingRequest { id, method, params };
            st.requests.push(request.clone());
            bridge.request(self.session(), &request);
            self.settle_waiting(st);
            return;
        }
        let tools = st.process.tools.clone();
        let accept = |allowed: bool, legacy: bool| {
            allowed.then(|| {
                if legacy {
                    r#"{"decision":"approved"}"#.to_owned()
                } else {
                    r#"{"decision":"accept"}"#.to_owned()
                }
            })
        };
        let answer = match method.as_str() {
            "item/commandExecution/requestApproval" => accept(tools.bash == "allow", false),
            "execCommandApproval" => accept(tools.bash == "allow", true),
            "item/fileChange/requestApproval" => accept(tools.edit == "allow", false),
            "applyPatchApproval" => accept(tools.edit == "allow", true),
            // Exactly the permissions asked, for the turn (section 8.3).
            "item/permissions/requestApproval" => (tools.web == "allow").then(|| {
                let asked = params
                    .get("permissions")
                    .filter(|p| p.is_object())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                json!({ "permissions": asked, "scope": "turn" }).to_string()
            }),
            "mcpServer/elicitation/request" | "item/tool/requestUserInput" => None,
            _ => {
                let _ = self.write_line(&codex::error_response(
                    &id,
                    -32601,
                    &format!("LEMON does not handle {method}."),
                ));
                return;
            }
        };
        if let Some(result) = answer {
            let _ = self.write_line(&codex::response(&id, &result));
            return;
        }
        // It waits for the person.
        st.requests.push(PendingRequest { id, method, params });
        self.settle_waiting(st);
    }

    /// The last line of the agent's stderr, and whether it says that the agent does not know what
    /// LEMON started it with. After a failure (`wait`) the pipe has a moment to deliver its rest.
    fn last_words(&self, wait: bool) -> (String, bool) {
        let until = Instant::now() + Duration::from_millis(500);
        loop {
            let ring = self.stderr.lock().unwrap_or_else(PoisonError::into_inner);
            if !wait || ring.ended || Instant::now() >= until {
                return (ring.last_line(), refusal::says_too_old(&ring.text()));
            }
            drop(ring);
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// The reader reached the end: wait for the exit and record how the process ended.
    fn finish(self: &Arc<Self>) {
        let child = self
            .child
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        let code = child.and_then(|mut c| c.wait().ok()).and_then(|s| s.code());
        self.close_stdin();
        let (line, too_old) = self.last_words(code != Some(0));
        let mut st = self.lock();
        st.exited = true;
        st.turn_running = false;
        st.process.pid = None;
        st.process.ended = Some(now_ms());
        st.process.exit = if st.replaced { None } else { code };
        // What was written for a turn that never began did not reach the agent; what was written
        // during the turn that failed may have.
        for late in std::mem::take(&mut st.late).into_values() {
            if late.turn {
                self.fate(late.event, Fate::Lost);
            }
        }
        for event in std::mem::take(&mut st.unread) {
            self.fate(event, Fate::Lost);
        }
        let state = if let Some(error) = st.failure.take() {
            st.process.error = Some(error);
            "failed"
        } else if st.process.turn.is_none() && st.process.state != "stopping" && too_old {
            st.process.error = Some(refusal::too_old(self.tool));
            "failed"
        } else if st.process.state == "stopping"
            || (code == Some(0) && matches!(st.process.state, "idle" | "paused"))
        {
            "ended"
        } else {
            st.process.error = Some(refusal::exited(self.tool, code, &line));
            "failed"
        };
        self.wrote(&mut st);
        let steers = std::mem::take(&mut st.steers);
        if state == "failed" {
            for event in steers {
                self.fate(event, Fate::Unknown);
            }
        }
        self.update(&mut st, state, Some(("end", None)), Some("interrupted"));
        // Who waits for an answer finds the process ended.
        self.responses
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        st.requests.clear();
        drop(st);
        // Nothing the process asked can be answered any more (section 8.6).
        if let Some(bridge) = self.approvals() {
            bridge.session_ended(self.session());
        }
        if let Some(inner) = self.inner.upgrade() {
            inner.forget(self);
        }
    }
}
