//! Attaching to Codex sessions in the shared daemon (docs/extension.md section 11.6).
//!
//! The host keeps one connection to the daemon's control socket. After `initialize` it lists the
//! loaded threads and subscribes (`thread/resume` with `excludeTurns`) to those whose folder lies
//! in a known workspace. A thread maps to the session of its thread ID: its `control` becomes
//! `attached`, its events arrive through the daemon stream with the mapping of section 7.3, its
//! approval requests and questions wait for the person (`report` hands them to the approvals
//! module), and Message, Stop this reply, Pause, Continue and the answers go back over the same
//! connection. Attaching starts no model and writes no file.
//!
//! An attached session has a process record too (section 7.4): `pid` null, its state from the
//! daemon's thread status and LEMON's own pause, so pausing and waiting show as for a driven one.
//! When the connection drops, LEMON reconnects and subscribes again: a request the daemon sends
//! again is kept once, a request another client answered meanwhile is cancelled, and a thread that
//! is gone (or a daemon that is gone) ends its session, so its requests expire (section 8.6).
use super::{
    apply::{self, Context},
    import::{Env, inside},
    item::Item,
};
use crate::{
    app::callfile,
    approval::waits,
    domain::digest,
    journal::{Journal, Shared},
    session::{
        CallError, DrivenSession, Fact, Process, ProcessUpdate, ToolsChoice,
        codex::{self as app, Parser, Signal},
        session_state,
    },
    usage::codex::{billing_of_account, from_update},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{Read, Write},
    net::Shutdown,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError, mpsc},
    time::{Duration, Instant},
};

use super::ws::{self, Decoder, Message};

/// How long a daemon whose socket is there but does not answer is left alone (section 11.6). The
/// socket itself is looked for at every pass, which costs one look at a file.
const TRY_AGAIN: Duration = Duration::from_secs(10);
/// How long a turn is over before the host of a window lets its thread go.
const LET_GO: Duration = Duration::from_secs(2);
/// The daemon sends what still waits in a thread as soon as LEMON subscribes to it. What did not come
/// again within this time was answered by another client meanwhile.
const ASKED_AGAIN: Duration = Duration::from_secs(1);
/// The daemon's word that one of its requests waits no more.
const RESOLVED: &str = "serverRequest/resolved";
/// Why an attached session ended: its thread left the daemon, or the daemon is gone (section 7.4).
pub(crate) const UNLOADED: &str = "The Codex thread is no longer loaded in the daemon.";
pub(crate) const DAEMON_GONE: &str = "LEMON lost the connection to the Codex daemon.";

/// Whether the host is connected to the daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DaemonState {
    #[default]
    Absent,
    Connected,
    Failed,
}

impl DaemonState {
    pub fn as_str(self) -> &'static str {
        match self {
            DaemonState::Absent => "absent",
            DaemonState::Connected => "connected",
            DaemonState::Failed => "failed",
        }
    }
}

/// Where a pause of an attached session stands (section 7.1: it pauses the way a driven Codex
/// session does, through the daemon connection).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Pause {
    #[default]
    None,
    /// Waits for the running items to complete before it sends `turn/interrupt`.
    Pending,
    /// `turn/interrupt` was sent: the turn's end pauses the session.
    Interrupting,
    Paused,
}

/// The daemon's status of a thread (`ThreadStatus` of the generated schema).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Status {
    #[default]
    Unknown,
    Idle,
    /// `active`; `waiting` when its flags name an approval or an input it waits on.
    Active {
        waiting: bool,
    },
    /// `notLoaded`: the thread left the daemon.
    NotLoaded,
    SystemError,
}

impl Status {
    fn of(value: Option<&Value>) -> Status {
        let Some(value) = value else {
            return Status::Unknown;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("idle") => Status::Idle,
            Some("active") => Status::Active {
                waiting: value
                    .get("activeFlags")
                    .and_then(Value::as_array)
                    .is_some_and(|flags| {
                        flags.iter().any(|f| {
                            matches!(f.as_str(), Some("waitingOnApproval" | "waitingOnUserInput"))
                        })
                    }),
            },
            Some("notLoaded") => Status::NotLoaded,
            Some("systemError") => Status::SystemError,
            _ => Status::Unknown,
        }
    }

    fn active(self) -> bool {
        matches!(self, Status::Active { .. })
    }

    fn waiting(self) -> bool {
        matches!(self, Status::Active { waiting: true })
    }
}

/// The server requests of the daemon that wait for a person (section 7.3): approvals and
/// questions. Another client answers the rest.
fn waits(method: &str) -> bool {
    matches!(
        method,
        "execCommandApproval"
            | "applyPatchApproval"
            | "item/tool/requestUserInput"
            | "mcpServer/elicitation/request"
    ) || (method.starts_with("item/") && method.ends_with("/requestApproval"))
}

/// What happened to a request of the daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestState {
    Pending,
    Answered,
    /// Another client answered it first (`serverRequest/resolved`): the card closes.
    Cancelled,
}

/// Whether the person's answer to a request of the daemon would reach it now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// The daemon asked on the connection that is open.
    Here,
    /// LEMON is not back at its thread: whether the daemon still asks is not known yet.
    NotYet,
    /// Nobody asks it any more, or it has its answer.
    Over,
}

/// A request of the daemon that waits for the person (approvals and questions, sections 8.3 and
/// 10.3).
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub session: i64,
    /// The ID LEMON knows the request by (the approval's link, the question's answer): its
    /// JSON-RPC ID on the first connection, and that ID with the connection's number after a
    /// reconnect, because each connection numbers the daemon's requests from 0 again.
    pub id: Value,
    pub method: String,
    pub params: Value,
    pub state: RequestState,
    thread: String,
    mark: String,
    /// The JSON-RPC ID on the connection that sent the request last: the answer goes there.
    wire: Value,
    /// The connection that sent the request last.
    link: u64,
    /// The answer LEMON gave, sent again when the daemon sends the request again after a
    /// reconnect.
    result: Option<String>,
}

/// What tells a request from the others of its thread when the daemon sends it again on a new
/// connection: its item, with the callback where Codex asks more than once for one item (a command that
/// failed in the sandbox, tried again outside of it), and all of it for a request of an MCP server, which
/// has no item.
pub(crate) fn mark_of(params: &Value) -> String {
    let named = |name: &str| params.get(name).and_then(Value::as_str);
    let Some(item) = named("itemId").or_else(|| named("callId")) else {
        return digest(params.to_string().as_bytes());
    };
    match named("approvalId") {
        Some(callback) => format!("{item} {callback}"),
        None => item.to_owned(),
    }
}

/// A message of the daemon and when it arrived.
struct Heard {
    message: Value,
    at: Instant,
}

/// What the reader thread hands over.
enum Inbound {
    Message(Heard),
    Closed,
}

/// What ends a connection for its reader thread too, which waits for the next message.
enum End {
    Tcp(std::net::TcpStream),
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixStream),
    /// The child `codex app-server proxy`.
    #[cfg(not(unix))]
    Child(std::process::Child),
}

impl End {
    fn now(&mut self) {
        match self {
            End::Tcp(stream) => drop(stream.shutdown(Shutdown::Both)),
            #[cfg(unix)]
            End::Unix(stream) => drop(stream.shutdown(Shutdown::Both)),
            #[cfg(not(unix))]
            End::Child(child) => {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

struct Link {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    inbox: Arc<Mutex<Vec<Inbound>>>,
    end: Option<End>,
}

impl Drop for Link {
    fn drop(&mut self) {
        // Closing the proxy's stdin ends it, also when a `.cmd` shim started it: killing reaches
        // only the shim's `cmd.exe`. The reader thread holds the writer too, so the pipe is closed
        // here, not when the last holder lets go.
        *self.writer.lock().unwrap_or_else(PoisonError::into_inner) = Box::new(std::io::sink());
        if let Some(end) = &mut self.end {
            end.now();
        }
    }
}

impl Link {
    fn inbox(&self) -> std::sync::MutexGuard<'_, Vec<Inbound>> {
        self.inbox.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the connection has ended, which the next pass takes in.
    fn is_over(&self) -> bool {
        (self.inbox().iter()).any(|item| matches!(item, Inbound::Closed))
    }

    /// Whether the daemon has said that `request` waits no more, which the next pass takes in.
    fn has_closed(&self, request: &Request) -> bool {
        self.inbox().iter().any(|item| {
            matches!(item, Inbound::Message(Heard { message, .. }) if message["method"] == RESOLVED
                && message["params"]["requestId"] == request.wire
                && message["params"]["threadId"] == *request.thread)
        })
    }

    /// Sends `text`. A connection that takes nothing any more has ended, and the next pass opens
    /// another one.
    fn send(&self, text: &str) -> Result<(), String> {
        let frame = ws::encode(ws::TEXT, text.as_bytes(), Some(ws::new_mask()));
        let mut writer = self.writer.lock().unwrap_or_else(PoisonError::into_inner);
        let sent = writer.write_all(&frame).and_then(|()| writer.flush());
        drop(writer);
        sent.map_err(|e| {
            self.inbox().push(Inbound::Closed);
            e.to_string()
        })
    }
}

/// What a request of ours waits for.
#[derive(Debug)]
enum Await {
    Initialize,
    Loaded,
    Resume(String),
    /// `thread/unsubscribe` of the thread.
    Leave(String),
    Account,
    /// `turn/start` of the thread: its turn has not begun yet.
    Start(String),
    Turn,
    /// The person's answer to a question, sent to the thread with `turn/start` when it `starts` a
    /// turn. Whoever sent it hears what the daemon said.
    Reply {
        thread: String,
        starts: bool,
        heard: mpsc::Sender<Result<(), CallError>>,
    },
}

#[derive(Default)]
struct Thread {
    session: Option<i64>,
    attached: bool,
    /// `thread/resume` was sent and the answer is not stored yet: what arrives meanwhile waits.
    resuming: bool,
    backlog: Vec<Heard>,
    /// Items whose `item/started` the parser has seen.
    started: std::collections::HashSet<String>,
    /// The running turn, for `turn/steer` and `turn/interrupt`.
    turn: Option<String>,
    /// LEMON sent `turn/start` and the turn has not begun yet: the session runs.
    starting: bool,
    /// The items that run (a command, a file change or an MCP call): a pause waits for them.
    running: HashSet<String>,
    pause: Pause,
    parser: Parser,
    /// The daemon's status of the thread.
    status: Status,
    /// The thread's working folder and model, from `thread/resume` (section 7.4).
    cwd: String,
    model: Option<String>,
    /// Another thread started it, as `thread/resume` says.
    subagent: bool,
    /// When LEMON attached the thread (`Process.started`).
    since: i64,
    /// How the episode of the turn that ended last ends, for the next stored state.
    ended_turn: Option<&'static str>,
    /// The person asked for the end of the running turn (`Stop this reply`, or `Deny and stop`).
    stopping: bool,
    /// The turn that ended last ended because the person stopped it, for the next stored state.
    stopped: bool,
    /// The process record last stored for the session.
    stored: Option<Value>,
    /// The plans, commentary, final message and reasoning of the thread (section 9.2).
    steps: crate::steps::CodexReader,
    /// Since when no turn runs in it and nothing in it waits.
    quiet: Option<Instant>,
    /// LEMON let it go until its next turn (`follow`).
    left: bool,
    /// When LEMON subscribed to it on this connection.
    joined: Option<Instant>,
}

pub(crate) const NOT_CONNECTED: &str = "LEMON is not connected to the Codex daemon.";

/// The attached sessions, under a lock of their own that nobody keeps while asking for another one. A
/// pass has the lock of `Attach` and asks for the journal; who has the journal asks whether a session
/// is attached (`hooks::must_go`). With one lock for both, each would wait for the other for ever.
#[derive(Debug, Clone, Default)]
pub(crate) struct Joined(Arc<Mutex<HashSet<i64>>>);

impl Joined {
    fn all(&self) -> std::sync::MutexGuard<'_, HashSet<i64>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn has(&self, session: i64) -> bool {
        self.all().contains(&session)
    }
}

/// The daemon connection and what it knows.
#[derive(Default)]
pub struct Attach {
    link: Option<Link>,
    state: DaemonState,
    /// Not before then is a daemon tried again that did not answer.
    next_try: Option<Instant>,
    next_id: i64,
    awaiting: HashMap<i64, Await>,
    threads: BTreeMap<String, Thread>,
    by_session: HashMap<i64, String>,
    /// The sessions of `by_session`, for everybody else.
    joined: Joined,
    requests: Vec<Request>,
    /// The requests already handed to the approvals module: session and request ID.
    reported: HashSet<(i64, String)>,
    /// The `fileChange` items that started, by session: their diff goes with the request that
    /// follows (section 8.1).
    items: Vec<(i64, Value)>,
    /// The account's billing, once `account/read` answered (section 17.2).
    pub billing: Option<&'static str>,
    /// The number of the connection: each connection numbers the daemon's requests anew.
    generation: u64,
    /// The sessions an earlier host left attached were taken over.
    adopted: bool,
    /// The host root whose call files name the threads that are resumed, in the host of a window
    /// (docs/desktop.md section 6.8). Another host resumes every thread.
    calls: Option<PathBuf>,
    /// The threads of the daemon that no call file names. They are left alone until their
    /// conversation calls LEMON.
    others: HashSet<String>,
    /// The daemon does not know `thread/unsubscribe`: LEMON lets no thread go.
    stays: bool,
}

impl Attach {
    pub fn state(&self) -> DaemonState {
        self.state
    }

    pub(crate) fn joined(&self) -> Joined {
        self.joined.clone()
    }

    fn join(&mut self, session: i64, thread: String) {
        self.by_session.insert(session, thread);
        self.joined.all().insert(session);
    }

    /// The requests of `session` that wait for the person.
    pub fn pending(&self, session: i64) -> Vec<Request> {
        self.requests
            .iter()
            .filter(|r| r.session == session && r.state == RequestState::Pending)
            .cloned()
            .collect()
    }

    /// The requests another client answered first, once each.
    pub fn take_cancelled(&mut self, session: i64) -> Vec<Request> {
        let (gone, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.requests)
            .into_iter()
            .partition(|r| r.session == session && r.state == RequestState::Cancelled);
        self.requests = kept;
        gone
    }

    fn takes(&self, thread: &str) -> bool {
        let root = self.calls.as_deref();
        root.is_none_or(|root| callfile::is_called(root, "codex", thread))
    }

    /// Resumes a thread the daemon named, or leaves it alone.
    fn meet(&mut self, thread: String) {
        if self.takes(&thread) {
            resume(self, &thread);
        } else {
            self.others.insert(thread);
        }
    }

    fn id(&mut self) -> i64 {
        self.next_id += 1;
        self.next_id
    }

    fn write(&self, text: &str) -> Result<(), String> {
        match &self.link {
            Some(link) => link.send(text),
            None => Err(NOT_CONNECTED.to_owned()),
        }
    }

    /// How it stands with the request `id` of `session`. The daemon sends what still waits as soon as
    /// LEMON is back at the thread, after a start of the host as after a connection that dropped, and
    /// what does not come then was answered by another client meanwhile (`answered_meanwhile`).
    pub fn reach(&self, session: i64, id: &Value) -> Reach {
        if !self.adopted {
            return Reach::NotYet;
        }
        let asked = self
            .requests
            .iter()
            .find(|r| r.session == session && &r.id == id && r.state == RequestState::Pending);
        let Some(asked) = asked else {
            return Reach::Over;
        };
        match &self.link {
            Some(link) if asked.link == self.generation => {
                if link.has_closed(asked) {
                    Reach::Over
                } else if link.is_over() {
                    Reach::NotYet
                } else {
                    Reach::Here
                }
            }
            _ => Reach::NotYet,
        }
    }

    /// Answers a pending request with `result` (JSON text), on the connection that sent it last.
    /// A request of a connection that dropped is answered when the daemon sends it again after
    /// the reconnect; the answer is kept for that. Returns whether it was pending.
    pub fn answer(&mut self, session: i64, id: &Value, result: &str) -> bool {
        match self.decide(session, id, result) {
            Reach::Here => true,
            Reach::Over => false,
            Reach::NotYet => self.has_answer(session, id, result),
        }
    }

    /// Answers like `answer` for a decision that is written down only when the daemon has it: one that
    /// could not be sent is not kept, and its request stays pending.
    pub fn decide(&mut self, session: i64, id: &Value, result: &str) -> Reach {
        let reach = self.reach(session, id);
        if reach != Reach::Here {
            return reach;
        }
        let asked = (self.requests.iter())
            .find(|r| r.session == session && &r.id == id && r.state == RequestState::Pending);
        let line = asked.map(|r| app::response(&r.wire, result));
        if line.is_none_or(|line| self.write(&line).is_err()) {
            return Reach::NotYet;
        }
        self.has_answer(session, id, result);
        self.may_stop(session, result);
        Reach::Here
    }

    /// The pending request `id` of `session` has its answer now. Returns whether there was one.
    fn has_answer(&mut self, session: i64, id: &Value, result: &str) -> bool {
        let asked = (self.requests.iter_mut())
            .find(|r| r.session == session && &r.id == id && r.state == RequestState::Pending);
        let Some(request) = asked else {
            return false;
        };
        request.state = RequestState::Answered;
        request.result = Some(result.to_owned());
        true
    }

    /// `Deny and stop` ends the turn with its answer.
    fn may_stop(&mut self, session: i64, result: &str) {
        if app::cancels(result)
            && let Some(thread) = self.by_session.get(&session)
            && let Some(entry) = self.threads.get_mut(thread)
        {
            entry.stopping = true;
        }
    }

    /// Keeps a request of the daemon that waits for the person, once: the same message again is
    /// nothing new, and a request sent again after a reconnect is the one LEMON already has
    /// (answered again at once when the person already answered it). What arrives after
    /// `ASKED_AGAIN` is another request, whatever it says.
    fn keep(
        &mut self,
        thread: &str,
        session: i64,
        wire: Value,
        method: String,
        params: Value,
        at: Instant,
    ) {
        let link = self.generation;
        if self
            .requests
            .iter()
            .any(|r| r.link == link && r.wire == wire)
        {
            return;
        }
        let mark = mark_of(&params);
        let joined = self.threads.get(thread).and_then(|t| t.joined);
        let is_again =
            joined.is_none_or(|joined| at.saturating_duration_since(joined) < ASKED_AGAIN);
        // Of two that say the same the one that waits for the person is the one that the daemon still
        // asks: it had the answer of the other one, or it sends that one again too.
        let older = |state| {
            self.requests.iter().position(|r| {
                r.link < link
                    && r.state == state
                    && (r.thread == thread && r.method == method && r.mark == mark)
            })
        };
        let old = older(RequestState::Pending).or_else(|| older(RequestState::Answered));
        if let Some(old) = old.filter(|_| is_again) {
            let old = &mut self.requests[old];
            old.wire = wire;
            old.link = link;
            old.params = params;
            if old.state == RequestState::Answered
                && let Some(result) = old.result.clone()
            {
                let line = app::response(&old.wire, &result);
                if self.write(&line).is_ok() {
                    self.may_stop(session, &result);
                }
            }
            return;
        }
        let id = if link <= 1 {
            wire.clone()
        } else {
            Value::String(format!("{link}:{wire}"))
        };
        self.requests.push(Request {
            session,
            id,
            method,
            params,
            state: RequestState::Pending,
            thread: thread.to_owned(),
            mark,
            wire,
            link,
            result: None,
        });
    }

    /// The thread waits on nothing (its status says so, or its turn ended): a request it sent
    /// before the reconnect and did not send again was answered by another client meanwhile and
    /// is cancelled, and the answers kept to send again are not needed any more.
    fn settled(&mut self, thread: &str) {
        let generation = self.generation;
        let reported = &mut self.reported;
        self.requests.retain_mut(|r| {
            if r.thread != thread {
                return true;
            }
            match r.state {
                RequestState::Pending if r.link < generation => {
                    r.state = RequestState::Cancelled;
                    true
                }
                RequestState::Answered => {
                    reported.remove(&(r.session, r.id.to_string()));
                    false
                }
                _ => true,
            }
        });
    }

    /// What the daemon asked an earlier host waits on: it is the same request when the daemon sends it
    /// again (`keep`). Each connection numbers the requests anew, so this host's first one gets a
    /// number that none of theirs has.
    fn take_over(&mut self, j: &Journal, session: i64, thread: &str) {
        for kept in waits::kept_for(j.db(), session).unwrap_or_default() {
            // The questions of one request stand for it together.
            if !self.reported.insert((session, kept.id.to_string())) {
                continue;
            }
            let number = kept.id.as_str().and_then(|id| id.split_once(':'));
            let connection = number.and_then(|(n, _)| n.parse().ok()).unwrap_or(1);
            self.generation = self.generation.max(connection);
            self.requests.push(Request {
                session,
                id: kept.id,
                method: kept.method,
                params: Value::Null,
                state: RequestState::Pending,
                thread: thread.to_owned(),
                mark: kept.mark,
                wire: Value::Null,
                link: 0,
                result: None,
            });
        }
    }

    /// Ends the requests of an earlier connection that the daemon did not send again. An answer that was
    /// kept for one of them goes with it, or a later request that is the same would get it.
    fn answered_meanwhile(&mut self, now: Instant) {
        let (threads, generation) = (&self.threads, self.generation);
        let over: HashSet<&String> = (threads.iter())
            .filter(|(_, t)| (t.joined).is_some_and(|at| now.duration_since(at) >= ASKED_AGAIN))
            .map(|(thread, _)| thread)
            .collect();
        let reported = &mut self.reported;
        self.requests.retain_mut(|r| {
            if r.link >= generation || !over.contains(&r.thread) {
                return true;
            }
            match r.state {
                RequestState::Pending => r.state = RequestState::Cancelled,
                RequestState::Answered => {
                    reported.remove(&(r.session, r.id.to_string()));
                    return false;
                }
                RequestState::Cancelled => {}
            }
            true
        });
    }

    /// Forgets a thread that left the daemon, with its requests.
    fn forget(&mut self, thread: &str) -> Option<Thread> {
        let entry = self.threads.remove(thread)?;
        if let Some(session) = entry.session {
            self.by_session.remove(&session);
            self.joined.all().remove(&session);
            let reported = &mut self.reported;
            self.requests.retain(|r| {
                let keep = r.session != session;
                if !keep {
                    reported.remove(&(r.session, r.id.to_string()));
                }
                keep
            });
        }
        Some(entry)
    }

    fn thread_of(&self, session: i64) -> Result<String, String> {
        self.by_session
            .get(&session)
            .cloned()
            .ok_or_else(|| "This conversation is not connected to the Codex daemon.".to_owned())
    }

    /// Subscribes again to a thread that LEMON let go, before anything is sent to it.
    fn back(&mut self, thread: &str) {
        let left = self.threads.get_mut(thread).map(|t| &mut t.left);
        if left.is_some_and(std::mem::take) {
            resume(self, thread);
        }
    }

    /// `turn/steer` during a turn, `turn/start` when idle (section 11.6).
    pub fn message(&mut self, shared: &Shared, session: i64, text: &str) -> Result<(), String> {
        let thread = self.thread_of(session)?;
        let turn = self.threads.get(&thread).and_then(|t| t.turn.clone());
        let via = if turn.is_some() { "steer" } else { "lemon" };
        self.told(shared, session, text, via)?;
        self.back(&thread);
        let id = self.id();
        let line = match &turn {
            Some(turn) => app::turn_steer(id, &thread, turn, text),
            None => app::turn_start(id, &thread, text, None, None),
        };
        self.write(&line)?;
        if turn.is_some() {
            self.awaiting.insert(id, Await::Turn);
        } else {
            self.awaiting.insert(id, Await::Start(thread.clone()));
            if let Some(entry) = self.threads.get_mut(&thread) {
                entry.starting = true;
            }
        }
        Ok(())
    }

    /// Sends the person's answer to a question of the agent (docs/desktop.md section 7.4), into the
    /// running turn unless it `starts` one. It is no prompt, so nothing is stored here. Returns
    /// whether it steered the turn, and what the daemon will say; that ends without a word when the
    /// connection does.
    pub fn reply(
        &mut self,
        session: i64,
        text: &str,
        starts: bool,
    ) -> Result<(bool, mpsc::Receiver<Result<(), CallError>>), CallError> {
        let thread = self.thread_of(session).map_err(|_| CallError::Gone)?;
        let entry = self.threads.get(&thread);
        let turn = entry.and_then(|t| t.turn.clone()).filter(|_| !starts);
        self.back(&thread);
        let id = self.id();
        let line = match &turn {
            Some(turn) => app::turn_steer(id, &thread, turn, text),
            None => app::turn_start(id, &thread, text, None, None),
        };
        self.write(&line).map_err(|_| CallError::Gone)?;
        let starts = turn.is_none();
        if let Some(entry) = self.threads.get_mut(&thread).filter(|_| starts) {
            entry.starting = true;
            entry.pause = Pause::None;
        }
        let (heard, answer) = mpsc::channel();
        let wait = Await::Reply {
            thread,
            starts,
            heard,
        };
        self.awaiting.insert(id, wait);
        Ok((!starts, answer))
    }

    /// The daemon refused a `turn/start`: no turn begins, and the episode a prompt began is over.
    fn not_begun(&mut self, thread: &str) {
        if let Some(entry) = self.threads.get_mut(thread) {
            entry.starting = false;
            entry.ended_turn = Some("done");
            if entry.pause == Pause::Pending {
                entry.pause = Pause::Paused;
            }
        }
    }

    /// Stores a message the person sends through LEMON as a prompt (section 3.1) before the daemon
    /// gets it: the daemon and Codex's hooks report it too, and a report finds the prompt whenever
    /// it comes (section 3.3). Without a connection nothing is sent, and nothing is stored.
    fn told(&self, shared: &Shared, session: i64, text: &str, via: &str) -> Result<(), String> {
        if self.link.is_none() {
            return Err(NOT_CONNECTED.to_owned());
        }
        shared
            .with(|j| j.driven_prompt(session, text, text, via, super::now_ms()))
            .map(|_| ())
            .map_err(|e| e.message)
    }

    /// `turn/interrupt` on the running turn. An interrupt replaces a pause that waits (section
    /// 7.1): the turn's end leaves the session idle.
    pub fn interrupt(&mut self, session: i64) -> Result<(), String> {
        let thread = self.thread_of(session)?;
        let entry = self
            .threads
            .get_mut(&thread)
            .ok_or_else(|| "This conversation is not connected to the Codex daemon.".to_owned())?;
        let turn = entry
            .turn
            .clone()
            .ok_or_else(|| "The agent is not at work now.".to_owned())?;
        entry.pause = Pause::None;
        self.send_interrupt(&thread, &turn)?;
        if let Some(entry) = self.threads.get_mut(&thread) {
            entry.stopping = true;
        }
        Ok(())
    }

    fn send_interrupt(&mut self, thread: &str, turn: &str) -> Result<(), String> {
        let id = self.id();
        self.write(&app::turn_interrupt(id, thread, turn))?;
        self.awaiting.insert(id, Await::Turn);
        Ok(())
    }

    /// Whether a turn of the attached `session` runs.
    pub fn turn_running(&self, session: i64) -> bool {
        self.by_session
            .get(&session)
            .and_then(|thread| self.threads.get(thread))
            .is_some_and(|t| t.turn.is_some())
    }

    /// Whether LEMON asked the daemon for a turn of `session` that it has not named yet.
    pub fn turn_starting(&self, session: i64) -> bool {
        self.by_session
            .get(&session)
            .and_then(|thread| self.threads.get(thread))
            .is_some_and(|t| t.turn.is_none() && t.starting)
    }

    /// Whether the attached `session` is paused.
    pub fn paused(&self, session: i64) -> bool {
        self.by_session
            .get(&session)
            .and_then(|thread| self.threads.get(thread))
            .is_some_and(|t| t.pause == Pause::Paused)
    }

    /// Whether a pause of the attached `session` waits for its turn to end.
    pub fn pausing(&self, session: i64) -> bool {
        self.by_session
            .get(&session)
            .and_then(|thread| self.threads.get(thread))
            .is_some_and(|t| matches!(t.pause, Pause::Pending | Pause::Interrupting))
    }

    /// `session.pause` (section 7.1): during a turn, `turn/interrupt` once the running items
    /// have completed (at once when none runs); the turn's end pauses the session. A turn LEMON asked
    /// for that the daemon has not named yet is interrupted as it starts. Returns the state the
    /// session takes now: `paused` when no turn runs, `pausing` during a turn, nothing when a pause
    /// was already asked.
    pub fn pause(&mut self, session: i64) -> Result<Option<&'static str>, String> {
        let thread = self.thread_of(session)?;
        let entry = self
            .threads
            .get_mut(&thread)
            .ok_or_else(|| "This conversation is not connected to the Codex daemon.".to_owned())?;
        if entry.pause != Pause::None {
            return Ok(None);
        }
        let Some(turn) = entry.turn.clone() else {
            entry.pause = if entry.starting {
                Pause::Pending
            } else {
                Pause::Paused
            };
            return Ok(Some(if entry.starting { "pausing" } else { "paused" }));
        };
        entry.stopping = false;
        if !entry.running.is_empty() {
            entry.pause = Pause::Pending;
            return Ok(Some("pausing"));
        }
        entry.pause = Pause::Interrupting;
        if let Err(error) = self.send_interrupt(&thread, &turn) {
            if let Some(entry) = self.threads.get_mut(&thread) {
                entry.pause = Pause::None;
            }
            return Err(error);
        }
        Ok(Some("pausing"))
    }

    /// `session.continue` of a paused session (section 7.1): `text` as `turn/start`, stored as
    /// a prompt with `via` `"resume"`.
    pub fn resume_turn(&mut self, shared: &Shared, session: i64, text: &str) -> Result<(), String> {
        let thread = self.thread_of(session)?;
        if self.turn_running(session) {
            return Err("The conversation is not paused.".to_owned());
        }
        self.told(shared, session, text, "resume")?;
        self.back(&thread);
        let id = self.id();
        self.write(&app::turn_start(id, &thread, text, None, None))?;
        self.awaiting.insert(id, Await::Start(thread.clone()));
        if let Some(entry) = self.threads.get_mut(&thread) {
            entry.pause = Pause::None;
            entry.starting = true;
        }
        Ok(())
    }
}

/// Hands what the daemon asked to the approvals module (sections 8.3, 10.3 and 11.6): the
/// `fileChange` items whose diff a request shows, each new pending request once, and the requests
/// another client answered first. Without the approvals module the requests stay here, and the
/// answered ones wait for `take_cancelled`.
pub fn report(attach: &mut Attach, bridge: Option<&crate::approval::Bridge>) {
    let items = std::mem::take(&mut attach.items);
    let Some(bridge) = bridge else {
        return;
    };
    for (session, item) in &items {
        bridge.item(*session, item);
    }
    let Attach {
        requests, reported, ..
    } = &mut *attach;
    for request in requests.iter().filter(|r| r.state == RequestState::Pending) {
        if reported.insert((request.session, request.id.to_string())) {
            bridge.request(
                request.session,
                &crate::session::PendingRequest {
                    id: request.id.clone(),
                    method: request.method.clone(),
                    params: request.params.clone(),
                },
            );
        }
    }
    let sessions: HashSet<i64> = attach
        .requests
        .iter()
        .filter(|r| r.state == RequestState::Cancelled)
        .map(|r| r.session)
        .collect();
    for session in sessions {
        for request in attach.take_cancelled(session) {
            bridge.resolved(session, &request.id);
        }
    }
}

/// The socket the daemon listens on (section 11.6).
pub fn socket_path(env: &Env) -> PathBuf {
    env.codex_home
        .join("app-server-control")
        .join("app-server-control.sock")
}

/// The switch of the test seam (docs/extension.md section 27.1): only a test sets it, to `1`, on a
/// host whose external agents are off. The shipped host never reads `app-server-control.tcp`.
const TCP_SEAM: &str = "LEMON_TEST_CODEX_DAEMON_TCP";

/// Whether `LEMON_EXTERNAL_PROVIDERS=off` turned external agents off for this host.
fn providers_off() -> bool {
    std::env::var_os("LEMON_EXTERNAL_PROVIDERS").is_some_and(|v| v == "off")
}

/// A seam for tests, on when `TCP_SEAM` is `1` and external agents are off: a file next to the
/// socket that names a loopback address the stand-in daemon listens on.
fn tcp_seam(env: &Env) -> Option<String> {
    if !(providers_off() && std::env::var_os(TCP_SEAM).is_some_and(|v| v == "1")) {
        return None;
    }
    let text = std::fs::read_to_string(
        env.codex_home
            .join("app-server-control")
            .join("app-server-control.tcp"),
    )
    .ok()?;
    let address = text.trim();
    address
        .starts_with("127.0.0.1:")
        .then(|| address.to_owned())
}

type Streams = (Box<dyn Read + Send>, Box<dyn Write + Send>, End);

fn open(env: &Env) -> Option<Streams> {
    if let Some(address) = tcp_seam(env) {
        let stream = std::net::TcpStream::connect(address).ok()?;
        let (reader, end) = (stream.try_clone().ok()?, stream.try_clone().ok()?);
        return Some((Box::new(reader), Box::new(stream), End::Tcp(end)));
    }
    let socket = socket_path(env);
    if std::fs::symlink_metadata(&socket).is_err() {
        return None;
    }
    #[cfg(unix)]
    {
        // The path is a link whose target is short, and it can be longer itself than the system
        // lets the path of a socket be (docs/desktop.md section 3.1).
        let socket = std::fs::canonicalize(&socket).ok()?;
        let stream = std::os::unix::net::UnixStream::connect(&socket).ok()?;
        let (reader, end) = (stream.try_clone().ok()?, stream.try_clone().ok()?);
        Some((Box::new(reader), Box::new(stream), End::Unix(end)))
    }
    #[cfg(not(unix))]
    {
        // Windows reaches the socket through a child `codex app-server proxy` whose stdin and
        // stdout carry the same bytes; it looks for the daemon under the CODEX_HOME whose
        // socket was found here.
        // The proxy, or the `cmd.exe` of a `.cmd` shim.
        let mut command = crate::background::asked(proxy_program()?);
        command
            .args(["app-server", "proxy"])
            .env("CODEX_HOME", &env.codex_home)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        let mut child = command.spawn().ok()?;
        let writer = child.stdin.take()?;
        let reader = child.stdout.take()?;
        Some((Box::new(reader), Box::new(writer), End::Child(child)))
    }
}

/// The `codex` whose `app-server proxy` the host starts on Windows: `codex` from PATH, or, on a
/// host whose external agents are off, only the stand-in `codex.exe` or `codex.cmd` in
/// `LEMON_AGENT_BIN_DIR` (section 27.1), and none without that folder.
#[cfg(not(unix))]
fn proxy_program() -> Option<PathBuf> {
    if !providers_off() {
        return Some(PathBuf::from("codex"));
    }
    let dir = PathBuf::from(std::env::var_os("LEMON_AGENT_BIN_DIR")?);
    if !dir.is_absolute() {
        return None;
    }
    ["codex.exe", "codex.cmd"]
        .iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
}

fn reader_thread(
    mut reader: Box<dyn Read + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    inbox: Arc<Mutex<Vec<Inbound>>>,
    leftover: Vec<u8>,
) {
    std::thread::spawn(move || {
        let mut decoder = Decoder::new();
        decoder.feed(&leftover);
        let mut buffer = vec![0u8; 64 * 1024];
        let push = |item: Inbound| {
            inbox
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(item);
        };
        loop {
            loop {
                match decoder.read_message() {
                    Ok(Some(Message::Text(text))) => {
                        if let Ok(message) = serde_json::from_str::<Value>(&text) {
                            let at = Instant::now();
                            push(Inbound::Message(Heard { message, at }));
                        }
                    }
                    Ok(Some(Message::Ping(payload))) => {
                        let frame = ws::encode(ws::PONG, &payload, Some(ws::new_mask()));
                        let mut w = writer.lock().unwrap_or_else(PoisonError::into_inner);
                        let _ = w.write_all(&frame).and_then(|()| w.flush());
                    }
                    Ok(Some(Message::Pong(_))) => {}
                    Ok(Some(Message::Close)) | Err(_) => {
                        push(Inbound::Closed);
                        return;
                    }
                    Ok(None) => break,
                }
            }
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => {
                    push(Inbound::Closed);
                    return;
                }
                Ok(n) => decoder.feed(&buffer[..n]),
            }
        }
    });
}

fn connect(attach: &mut Attach, env: &Env) -> bool {
    let Some((mut reader, mut writer, mut end)) = open(env) else {
        return false;
    };
    // The handshake runs on its own thread: a daemon that never answers must not hold the
    // host's tick. After five seconds the attempt is given up, and the thread ends with the stream.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let done = ws::connect(&mut reader, &mut writer, "localhost").is_ok();
        let _ = tx.send(done.then_some((reader, writer)));
    });
    let Some((reader, writer)) = rx.recv_timeout(Duration::from_secs(5)).ok().flatten() else {
        end.now();
        return false;
    };
    let writer = Arc::new(Mutex::new(writer));
    let inbox = Arc::new(Mutex::new(Vec::new()));
    reader_thread(reader, Arc::clone(&writer), Arc::clone(&inbox), Vec::new());
    attach.link = Some(Link {
        writer,
        inbox,
        end: Some(end),
    });
    // A new connection numbers its requests anew. The threads, their sessions and the requests
    // that wait are kept: the daemon sends again what still waits once LEMON subscribes again.
    attach.generation += 1;
    attach.next_id = 0;
    attach.awaiting.clear();
    attach.threads.retain(|_, t| t.session.is_some());
    for thread in attach.threads.values_mut() {
        thread.attached = false;
        thread.resuming = false;
        thread.starting = false;
        thread.backlog.clear();
        thread.left = false;
        thread.joined = None;
    }
    let id = attach.id();
    let info = app::ordered(&[
        ("name", app::string("lemonade")),
        ("version", app::string(env!("CARGO_PKG_VERSION"))),
    ]);
    let line = app::request(id, "initialize", &app::ordered(&[("clientInfo", info)]));
    if attach.write(&line).is_err() {
        attach.link = None;
        return false;
    }
    attach.awaiting.insert(id, Await::Initialize);
    true
}

fn send_request(attach: &mut Attach, method: &str, params: &str, wait: Await) {
    let id = attach.id();
    if attach.write(&app::request(id, method, params)).is_ok() {
        attach.awaiting.insert(id, wait);
    }
}

fn resume(attach: &mut Attach, thread: &str) {
    attach
        .threads
        .entry(thread.to_owned())
        .or_default()
        .resuming = true;
    let params = app::ordered(&[
        ("threadId", app::string(thread)),
        ("excludeTurns", "true".to_owned()),
    ]);
    send_request(
        attach,
        "thread/resume",
        &params,
        Await::Resume(thread.to_owned()),
    );
}

/// Lets the threads go whose turn is over, and comes back to those whose next turn began. In the host
/// of a window only (docs/desktop.md section 5.9): a thread that LEMON stays subscribed to never
/// leaves the daemon after its terminal did, and Codex would never tell the end of the conversation.
/// The status of a thread reaches every client, so its next turn is known at once.
fn follow(attach: &mut Attach, now: Instant) {
    if attach.calls.is_none() || attach.stays {
        return;
    }
    let requests = &attach.requests;
    let mut leaves = Vec::new();
    let mut returns = Vec::new();
    for (id, thread) in attach.threads.iter_mut().filter(|(_, t)| t.attached) {
        let runs = thread.turn.is_some() || thread.starting || thread.status.active();
        let waits = thread.pause != Pause::None
            || (requests.iter()).any(|r| r.thread == *id && r.state == RequestState::Pending);
        if runs || waits {
            thread.quiet = None;
            if thread.left {
                returns.push(id.clone());
            }
        } else if !thread.left && now.duration_since(*thread.quiet.get_or_insert(now)) >= LET_GO {
            thread.left = true;
            leaves.push(id.clone());
        }
    }
    for thread in returns {
        attach.back(&thread);
    }
    for thread in leaves {
        let params = app::ordered(&[("threadId", app::string(&thread))]);
        send_request(attach, "thread/unsubscribe", &params, Await::Leave(thread));
    }
}

/// What one pass stores in the journal.
#[derive(Default)]
struct Work {
    /// Resumed threads to map to sessions: ID, folder, and when Codex created the thread (Unix ms).
    attach: Vec<(String, String, Option<i64>)>,
    items: Vec<(String, Vec<Item>)>,
    /// Threads that left the daemon: their sessions end (section 7.4).
    gone: Vec<(String, &'static str)>,
    detach: bool,
}

fn handle(attach: &mut Attach, heard: Heard, work: &mut Work, now: i64) {
    let message = &heard.message;
    let method = message
        .get("method")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let id = message.get("id").cloned();
    if method.is_some()
        && let Some(thread) = message
            .get("params")
            .and_then(|p| p.get("threadId"))
            .and_then(Value::as_str)
        && let Some(entry) = attach.threads.get_mut(thread)
        && entry.resuming
        && !entry.attached
    {
        entry.backlog.push(heard);
        return;
    }
    match (method, id) {
        (None, Some(id)) => {
            let Some(waiting) = id.as_i64().and_then(|n| attach.awaiting.remove(&n)) else {
                return;
            };
            let result = message.get("result");
            match waiting {
                Await::Initialize => {
                    if result.is_none() {
                        return;
                    }
                    let _ = attach.write(&app::notification("initialized"));
                    send_request(attach, "thread/loaded/list", "{}", Await::Loaded);
                    send_request(attach, "account/read", "{}", Await::Account);
                }
                Await::Loaded => {
                    let ids: Vec<String> = result
                        .and_then(|r| r.get("data"))
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(|v| v.as_str().map(str::to_owned))
                                .collect()
                        })
                        .unwrap_or_default();
                    // A thread LEMON was attached to that the daemon no longer lists is gone.
                    for (thread, entry) in &attach.threads {
                        if entry.session.is_some() && !ids.contains(thread) {
                            work.gone.push((thread.clone(), UNLOADED));
                        }
                    }
                    attach.others.clear();
                    for thread in ids {
                        if !attach.threads.get(&thread).is_some_and(|t| t.attached) {
                            attach.meet(thread);
                        }
                    }
                }
                Await::Resume(thread) => {
                    let Some(result) = result else {
                        // Not loaded any more: "no rollout found for thread id …". A thread LEMON
                        // was attached to is gone.
                        if let Some(entry) = attach.threads.get_mut(&thread) {
                            entry.resuming = false;
                            entry.backlog.clear();
                            if entry.session.is_some() {
                                work.gone.push((thread, UNLOADED));
                            }
                        }
                        return;
                    };
                    let status = Status::of(result.get("thread").and_then(|t| t.get("status")));
                    let model = result
                        .get("model")
                        .or_else(|| result.get("thread").and_then(|t| t.get("model")))
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    let cwd = result
                        .get("thread")
                        .and_then(|t| {
                            t.get("environments")
                                .and_then(|e| e.get(0))
                                .and_then(|e| e.get("cwd"))
                                .or_else(|| t.get("cwd"))
                        })
                        .or_else(|| result.get("cwd"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    let created = result
                        .get("thread")
                        .and_then(|t| t.get("createdAt"))
                        .and_then(Value::as_i64)
                        .and_then(|seconds| seconds.checked_mul(1000));
                    let subagent = result.get("thread").is_some_and(app::is_subagent);
                    if let Some(entry) = attach.threads.get_mut(&thread) {
                        entry.status = status;
                        entry.subagent = subagent;
                        if model.is_some() {
                            entry.model = model;
                        }
                        if !cwd.is_empty() {
                            entry.cwd.clone_from(&cwd);
                        }
                        if !status.active() {
                            entry.turn = None;
                            entry.running.clear();
                            // The turn a pause waited for ended while the connection was away.
                            if matches!(entry.pause, Pause::Pending | Pause::Interrupting) {
                                entry.pause = Pause::Paused;
                            }
                        }
                    }
                    // A request the thread sent before a reconnect waits no more when the thread
                    // waits on nothing now.
                    if !status.waiting() {
                        attach.settled(&thread);
                    }
                    if status == Status::NotLoaded {
                        work.gone.push((thread, UNLOADED));
                    } else if !cwd.is_empty() {
                        work.attach.push((thread, cwd, created));
                    }
                }
                Await::Leave(thread) => {
                    let status = result.and_then(|r| r.get("status")).and_then(Value::as_str);
                    if status == Some("notLoaded") {
                        work.gone.push((thread, UNLOADED));
                    } else if result.is_none() {
                        attach.stays = true;
                        if let Some(entry) = attach.threads.get_mut(&thread) {
                            entry.left = false;
                        }
                    }
                }
                Await::Account => {
                    if let Some(kind) = result.and_then(billing_of_account) {
                        attach.billing = Some(kind);
                    }
                }
                Await::Start(thread) => {
                    // The turn begins with `turn/started`.
                    if message.get("error").is_some() {
                        attach.not_begun(&thread);
                    }
                }
                Await::Turn => {}
                Await::Reply {
                    thread,
                    starts,
                    heard,
                } => {
                    let refused = CallError::of(message);
                    if starts && refused.is_some() {
                        attach.not_begun(&thread);
                    }
                    let _ = heard.send(refused.map_or(Ok(()), Err));
                }
            }
        }
        (Some(method), Some(id)) => {
            // A request of the daemon: approvals and questions wait for the person.
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let Some(thread) = params
                .get("threadId")
                .and_then(Value::as_str)
                .map(str::to_owned)
            else {
                return;
            };
            let Some(session) = attach.threads.get(&thread).and_then(|t| t.session) else {
                return;
            };
            if method == "mcpServer/elicitation/request" && app::lemon_tool_call(&params) {
                // LEMON's own tools are allowed at once, as in a driven session (section 7.3).
                let _ = attach.write(&app::response(&id, app::ACCEPT_SESSION));
                return;
            }
            if !waits(&method) {
                return;
            }
            // A request comes during its turn: when the attach began after the turn started, the
            // request names the running turn (for Stop this reply and a steer).
            if let Some(entry) = attach.threads.get_mut(&thread)
                && entry.turn.is_none()
                && let Some(turn) = params.get("turnId").and_then(Value::as_str)
            {
                entry.turn = Some(turn.to_owned());
            }
            attach.keep(&thread, session, id, method, params, heard.at);
        }
        (Some(method), None) => {
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let Some(thread_id) = params
                .get("threadId")
                .and_then(Value::as_str)
                .map(str::to_owned)
            else {
                if method == "account/updated"
                    && let Some(kind) = billing_of_account(&params)
                {
                    attach.billing = Some(kind);
                }
                return;
            };
            if !attach.threads.get(&thread_id).is_some_and(|t| t.attached) {
                // `thread/status/changed` reaches every client, even before `thread/resume`:
                // it names a thread to look at (section 11.6).
                if method == "thread/status/changed" && !attach.threads.contains_key(&thread_id) {
                    attach.meet(thread_id);
                }
                return;
            }
            let wrapped = json!({"method": method, "params": params});
            if method == RESOLVED
                && let Some(request) = params.get("requestId")
            {
                // The request ID is the one of this connection.
                let generation = attach.generation;
                let reported = &mut attach.reported;
                attach.requests.retain_mut(|r| {
                    if r.link != generation || &r.wire != request || r.thread != thread_id {
                        return true;
                    }
                    // The daemon has LEMON's own answer: it is not needed for another connection.
                    if r.state == RequestState::Answered {
                        reported.remove(&(r.session, r.id.to_string()));
                        return false;
                    }
                    r.state = RequestState::Cancelled;
                    true
                });
            }
            if method == "thread/closed" {
                work.gone.push((thread_id, UNLOADED));
                return;
            }
            let mut items = Vec::new();
            if method == "thread/tokenUsage/updated"
                && let Some(snap) = from_update(&params)
            {
                items.push(Item::Snapshot {
                    at: now,
                    snap,
                    model: None,
                });
            }
            if method == "item/started"
                && params
                    .get("item")
                    .and_then(|i| i.get("type"))
                    .and_then(Value::as_str)
                    == Some("fileChange")
                && let Some(session) = attach.threads.get(&thread_id).and_then(|t| t.session)
            {
                attach.items.push((session, params["item"].clone()));
            }
            let asides = attach.calls.is_some();
            let Some(thread) = attach.threads.get_mut(&thread_id) else {
                return;
            };
            thread.parser.asides = asides;
            let mut parsed = thread.parser.message(&wrapped);
            let is_aside = parsed.is_aside();
            // An attach can begin after an item started: the completed item then stands for both.
            if let Some(item) = params.get("item") {
                let item_id = item
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                if method == "item/started" {
                    thread.started.insert(item_id);
                } else if method == "item/completed"
                    && !thread.started.contains(&item_id)
                    && matches!(
                        item.get("type").and_then(Value::as_str),
                        Some(
                            "commandExecution"
                                | "mcpToolCall"
                                | "dynamicToolCall"
                                | "webSearch"
                                | "collabAgentToolCall"
                        )
                    )
                {
                    // The parser has not seen it start: feed the start first, then the end again.
                    let start = json!({"method": "item/started", "params": params});
                    let mut begun = thread.parser.message(&start);
                    let ended = thread.parser.message(&wrapped);
                    begun.facts.extend(ended.facts);
                    begun.signals.extend(ended.signals);
                    parsed = begun;
                }
            }
            let mut facts = Vec::new();
            for fact in parsed.facts {
                if !matches!(fact, Fact::Usage { .. } | Fact::Started { .. }) {
                    facts.push(fact);
                }
            }
            let mut interrupt = None;
            let mut settled = false;
            for signal in parsed.signals {
                match signal {
                    Signal::TurnStarted { id } => {
                        // A pause that waits, asked before the daemon named the turn, holds.
                        thread.pause = if thread.pause == Pause::Pending {
                            interrupt = Some(id.clone());
                            Pause::Interrupting
                        } else {
                            Pause::None
                        };
                        thread.turn = Some(id);
                        thread.starting = false;
                        thread.ended_turn = None;
                        thread.stopping = false;
                        // A turn that starts is a thread that runs again, whatever it said before.
                        if thread.status == Status::SystemError {
                            thread.status = Status::Active { waiting: false };
                        }
                    }
                    Signal::TurnCompleted { status, .. } => {
                        thread.turn = None;
                        thread.starting = false;
                        // A turn that was over before the interrupt came was not stopped.
                        thread.stopped =
                            std::mem::take(&mut thread.stopping) && status == "interrupted";
                        thread.running.clear();
                        if thread.status.active() {
                            thread.status = Status::Idle;
                        }
                        // Stopped by the person, or by an error.
                        let end = if matches!(status.as_str(), "interrupted" | "failed") {
                            "interrupted"
                        } else {
                            "done"
                        };
                        // A pause that waited for this turn pauses the session (section 7.1).
                        thread.ended_turn = Some(match thread.pause {
                            Pause::Interrupting => "interrupted",
                            _ => end,
                        });
                        if matches!(thread.pause, Pause::Interrupting | Pause::Pending) {
                            thread.pause = Pause::Paused;
                        }
                        settled = true;
                        if asides {
                            items.push(Item::TurnOver { at: now });
                        }
                    }
                    Signal::ItemStarted { id, .. } => {
                        thread.running.insert(id);
                    }
                    Signal::ItemCompleted { id, .. } => {
                        thread.running.remove(&id);
                        // The pause point: the last running item completed (section 7.1).
                        if thread.pause == Pause::Pending
                            && thread.running.is_empty()
                            && let Some(turn) = thread.turn.clone()
                        {
                            thread.pause = Pause::Interrupting;
                            interrupt = Some(turn);
                        }
                    }
                    other => items.extend(Item::of_aside(other, now)),
                }
            }
            // The daemon's status of the thread (a pausing or paused session stays so when its
            // thread goes idle: the pause comes first in its process state).
            if method == "thread/status/changed" {
                thread.status = Status::of(params.get("status"));
                match thread.status {
                    Status::NotLoaded => work.gone.push((thread_id.clone(), UNLOADED)),
                    Status::Active { waiting: true } => {}
                    _ => settled = true,
                }
            }
            if settled {
                attach.settled(&thread_id);
            }
            if let Some(turn) = interrupt
                && attach.send_interrupt(&thread_id, &turn).is_err()
                && let Some(thread) = attach.threads.get_mut(&thread_id)
            {
                thread.pause = Pause::Pending;
            }
            if !facts.is_empty() {
                items.insert(0, Item::Facts { at: now, facts });
            }
            // The steps of the notification come before its events.
            if let Some(thread) = attach.threads.get_mut(&thread_id).filter(|_| !is_aside) {
                let parsed = thread.steps.notification(&method, &params, now);
                if !parsed.steps.is_empty() || !parsed.thinking.is_empty() {
                    items.insert(0, Item::Steps { parsed });
                }
            }
            if !items.is_empty() {
                work.items.push((thread_id, items));
            }
        }
        (None, None) => {}
    }
}

/// The session of a thread: the session of its thread ID (section 3.3), created when no channel
/// reported the thread yet, with control `attached`. It began when Codex `created` the thread, which
/// can be long before LEMON sees it. `model` is the one the daemon named with `thread/resume`: a
/// session that has none gets it, with the tokens it was told of before.
fn session_of(
    j: &mut Journal,
    thread: &str,
    cwd: &str,
    created: Option<i64>,
    model: Option<&str>,
    subagent: bool,
) -> Option<i64> {
    let workspaces: Vec<(String, String)> = {
        let mut stmt = j.db().prepare("SELECT id, root FROM workspaces").ok()?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .ok()?
            .flatten()
            .collect()
    };
    let (workspace, _) = workspaces
        .into_iter()
        .find(|(_, root)| inside(Path::new(root), cwd))?;
    let existing: Option<(i64, Option<String>)> = j
        .db()
        .query_row(
            "SELECT id, control FROM sessions WHERE workspace=?1 AND actor='codex' AND agent_session=?2
             ORDER BY id LIMIT 1",
            params![workspace, thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()?;
    let at = super::now_ms();
    let id = match existing {
        Some((id, control)) => {
            if control.as_deref() == Some("driven") {
                // LEMON's own thread is not in the daemon; nothing to attach.
                return None;
            }
            id
        }
        None => {
            let id = j
                .driven_create(&DrivenSession {
                    cwd: Path::new(cwd),
                    actor: "codex",
                    agent_session: Some(thread),
                    title: String::new(),
                    model: model.map(str::to_owned),
                    process: Value::Null,
                    run: None,
                    at,
                })
                .ok()?;
            j.transact(|c| {
                c.execute(
                    "UPDATE sessions SET origin='transcript', process=NULL,
                       started=MIN(started, COALESCE(?2, started)) WHERE id=?1",
                    params![id, created],
                )?;
                c.execute(
                    "DELETE FROM session_channels WHERE session=?1 AND channel='driven'",
                    [id],
                )?;
                Ok(())
            })
            .ok()?;
            id
        }
    };
    j.transact(|c| {
        let seq: i64 = c.query_row(
            "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
            [],
            |r| r.get(0),
        )?;
        c.execute(
            "UPDATE sessions SET control='attached', model=COALESCE(model, ?3), seq=?2 WHERE id=?1",
            params![id, seq, model],
        )?;
        let known: Option<String> =
            c.query_row("SELECT model FROM sessions WHERE id=?1", [id], |r| r.get(0))?;
        if let Some(model) = known {
            crate::usage::store::name_calls(c, id, &model)?;
        }
        if subagent {
            crate::journal::is_subagents(c, id)?;
        }
        c.execute(
            "INSERT OR IGNORE INTO session_channels(session, channel, first_seq) VALUES (?1, 'daemon', ?2)",
            params![id, seq],
        )?;
        Ok(())
    })
    .ok()?;
    Some(id)
}

/// The process state of an attached thread (section 7.4): LEMON's pause first, then whether a
/// turn runs (by the daemon's stream and status) and whether a request of it waits.
fn process_state(thread: &Thread, pending: bool) -> &'static str {
    match thread.pause {
        Pause::Paused => return "paused",
        Pause::Pending | Pause::Interrupting => return "pausing",
        Pause::None => {}
    }
    // A thread in `systemError` runs nothing (its error is in the process record).
    if thread.status == Status::SystemError
        || (thread.turn.is_none() && !thread.starting && !thread.status.active())
    {
        return "idle";
    }
    if pending || thread.status.waiting() {
        "waiting"
    } else {
        "running"
    }
}

/// The `Process` of an attached thread in `state` (section 7.4): direct, no process of LEMON's,
/// every tool asks (the TUI's own approval policy decides), no exit. A thread whose status is
/// `systemError` has the error of a driven session's: a coded sentence, shown until the daemon
/// reports another status.
fn record(thread: &Thread, state: &'static str, ended: Option<i64>) -> Value {
    let ask = || "ask".to_owned();
    let failing = thread.status == Status::SystemError && state != "ended";
    serde_json::to_value(Process {
        mode: "direct".to_owned(),
        cwd: thread.cwd.clone(),
        state,
        turn: if failing { None } else { thread.turn.clone() },
        pid: None,
        paused: state == "paused",
        tools: ToolsChoice {
            edit: ask(),
            bash: ask(),
            web: ask(),
        },
        model: thread.model.clone(),
        started: thread.since,
        ended,
        exit: None,
        error: failing.then(|| {
            crate::coded!(
                "session.error.systemError",
                json!({ "tool": "Codex" }),
                "Codex reported a system error for this thread."
            )
        }),
        notice: None,
    })
    .unwrap_or(Value::Null)
}

/// The process records of the attached threads that changed since they were last stored, with
/// the session state, the `session` event and the end of the episode each change implies
/// (section 7.1).
fn changes(attach: &mut Attach, at: i64) -> Vec<(i64, ProcessUpdate)> {
    let mut out = Vec::new();
    let Attach {
        threads, requests, ..
    } = attach;
    for thread in threads.values_mut().filter(|t| t.attached) {
        let Some(session) = thread.session else {
            continue;
        };
        let pending = requests
            .iter()
            .any(|r| r.session == session && r.state == RequestState::Pending);
        let state = process_state(thread, pending);
        let process = record(thread, state, None);
        // A turn that began and ended since the last pass left the record as it was, but its
        // prompt made the session and its episode run: both end with the turn.
        let ended = matches!(state, "idle" | "paused") && thread.ended_turn.is_some();
        if thread.stored.as_ref() == Some(&process) && !ended {
            continue;
        }
        let before = thread
            .stored
            .as_ref()
            .and_then(|p| p.get("state"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let stopped = std::mem::take(&mut thread.stopped);
        let phase = match (before.as_str(), state) {
            (from, "paused") if from != "paused" => Some(("paused", None)),
            ("paused", to) if to != "paused" => Some(("resumed", None)),
            // `You stopped this reply`, as in a driven session (sections 7.1 and 9.4).
            _ if stopped => Some(("interrupted", None)),
            _ => None,
        };
        let episode_end = match state {
            "idle" | "paused" => thread.ended_turn.take().or_else(|| {
                (state == "idle" && matches!(before.as_str(), "running" | "waiting" | "pausing"))
                    .then_some("done")
            }),
            _ => None,
        };
        thread.stored = Some(process.clone());
        out.push((
            session,
            ProcessUpdate {
                at,
                process,
                state: session_state(state),
                phase,
                agent_session: None,
                model: None,
                episode_end,
            },
        ));
    }
    out
}

/// Stores the changed process records of attached sessions.
fn store(j: &mut Journal, changed: &[(i64, ProcessUpdate)]) {
    for (session, update) in changed {
        if let Err(error) = j.driven_process(*session, update) {
            eprintln!(
                "LEMON host: the process of an attached session was not stored: {}",
                error.message
            );
        }
    }
}

/// Stores at once what a command of the person changed (a pause, a continue), as a pass would.
pub(crate) fn settle(attach: &mut Attach, shared: &Shared) -> crate::api::ApiResult<()> {
    let at = super::now_ms();
    let changed = changes(attach, at);
    if changed.is_empty() {
        return Ok(());
    }
    shared.with(|j| {
        store(j, &changed);
        Ok(())
    })
}

/// Stores why the connection to an attached session was lost, or that it is there again.
fn set_link(
    j: &mut Journal,
    session: i64,
    lost: Option<&crate::coded::Coded>,
) -> crate::api::ApiResult<()> {
    let text = lost.and_then(|lost| serde_json::to_string(lost).ok());
    let _ = j.transact(|c| {
        let changed = c.execute(
            "UPDATE sessions SET link=?2 WHERE id=?1 AND link IS NOT ?2",
            params![session, text],
        )?;
        if changed > 0 {
            super::touch_session(c, session)?;
        }
        Ok(())
    });
    Ok(())
}

/// The session of a thread that left the daemon, or of a daemon that is gone, ends (section 7.4):
/// its process is `ended`, its running episode interrupted, and it is observed from now on. Its
/// pending approvals and questions expire with it (section 8.6).
fn end_thread(attach: &mut Attach, j: &mut Journal, thread: &str, reason: &'static str, at: i64) {
    let Some(entry) = attach.forget(thread) else {
        return;
    };
    let Some(session) = entry.session else {
        return;
    };
    let update = ProcessUpdate {
        at,
        process: record(&entry, "ended", Some(at)),
        state: "ended",
        phase: Some(("end", Some(reason.to_owned()))),
        agent_session: None,
        model: None,
        episode_end: Some("interrupted"),
    };
    if let Err(error) = j.driven_process(session, &update) {
        eprintln!(
            "LEMON host: an attached session did not end: {}",
            error.message
        );
    }
    if reason == DAEMON_GONE {
        let lost = crate::coded!(
            "session.unread.daemonGone",
            json!({}),
            "LEMON lost the connection to the Codex daemon. It can no longer answer or message this conversation."
        );
        let _ = set_link(j, session, Some(&lost));
    }
    let _ = j.transact(|c| {
        let seq: i64 = c.query_row(
            "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
            [],
            |r| r.get(0),
        )?;
        c.execute(
            "UPDATE sessions SET control='observed', seq=?2 WHERE id=?1 AND control='attached'",
            params![session, seq],
        )?;
        Ok(())
    });
}

/// The sessions an earlier host left attached: this host attaches them again when the daemon
/// still has their threads, and ends them when it does not (section 7.4).
fn adopt(attach: &mut Attach, j: &Journal) {
    let rows: Vec<(i64, String, Option<String>)> = {
        let Ok(mut stmt) = j.db().prepare(
            "SELECT id, agent_session, process FROM sessions
             WHERE actor='codex' AND control='attached' AND agent_session IS NOT NULL
               AND state<>'ended'",
        ) else {
            return;
        };
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default()
    };
    for (session, thread, process) in rows {
        let process: Value = process
            .and_then(|p| serde_json::from_str(&p).ok())
            .unwrap_or(Value::Null);
        let cwd = process
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| {
                j.session_brief(session)
                    .ok()
                    .map(|b| b.cwd.to_string_lossy().into_owned())
            })
            .unwrap_or_default();
        let entry = attach.threads.entry(thread.clone()).or_default();
        entry.session = Some(session);
        entry.cwd = cwd;
        entry.model = process
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_owned);
        entry.since = process
            .get("started")
            .and_then(Value::as_i64)
            .unwrap_or_else(super::now_ms);
        entry.stored = process.is_object().then_some(process);
        attach.take_over(j, session, &thread);
        attach.join(session, thread);
    }
}

/// One pass over the daemon connection: connect when the socket appears, read what arrived,
/// store it.
pub(super) fn pass(attach: &mut Attach, shared: &Shared, env: &Env, calls: Option<&Path>) {
    let now = Instant::now();
    if attach.calls.as_deref() != calls {
        attach.calls = calls.map(Path::to_path_buf);
    }
    if !attach.adopted {
        attach.adopted = true;
        let _ = shared.with(|j| {
            adopt(attach, j);
            Ok(())
        });
    }
    if attach.link.is_none() {
        let present = socket_path(env).exists() || tcp_seam(env).is_some();
        if present && attach.next_try.is_some_and(|at| at > now) {
            return;
        }
        attach.next_try = None;
        attach.state = if !present {
            DaemonState::Absent
        } else if connect(attach, env) {
            DaemonState::Connected
        } else {
            attach.next_try = Some(now + TRY_AGAIN);
            DaemonState::Failed
        };
        if attach.state != DaemonState::Connected && !attach.threads.is_empty() {
            // The daemon is gone, and the threads LEMON was attached to with it.
            let gone: Vec<String> = attach.threads.keys().cloned().collect();
            let at = super::now_ms();
            let _ = shared.with(|j| {
                for thread in &gone {
                    end_thread(attach, j, thread, DAEMON_GONE, at);
                }
                Ok(())
            });
        }
        return;
    }
    let drained: Vec<Inbound> = attach
        .link
        .as_ref()
        .map(|l| std::mem::take(&mut *l.inbox.lock().unwrap_or_else(PoisonError::into_inner)))
        .unwrap_or_default();
    let mut work = Work::default();
    let at = super::now_ms();
    for inbound in drained {
        match inbound {
            Inbound::Message(heard) => handle(attach, heard, &mut work, at),
            Inbound::Closed => work.detach = true,
        }
    }
    let called: Vec<String> = (attach.others.iter())
        .filter(|thread| attach.takes(thread))
        .cloned()
        .collect();
    for thread in called {
        attach.others.remove(&thread);
        resume(attach, &thread);
    }
    let billing = attach.billing;
    let mapped: Vec<(String, Option<i64>)> = {
        let attach_list = std::mem::take(&mut work.attach);
        let mut out = Vec::new();
        for (thread, cwd, created) in attach_list {
            let entry = attach.threads.get(&thread);
            let model = entry.and_then(|t| t.model.clone());
            let subagent = entry.is_some_and(|t| t.subagent);
            let session = shared
                .with(|j| {
                    Ok(session_of(
                        j,
                        &thread,
                        &cwd,
                        created,
                        model.as_deref(),
                        subagent,
                    ))
                })
                .ok()
                .flatten();
            out.push((thread, session));
        }
        out
    };
    for (thread, session) in mapped {
        match session {
            Some(session) => {
                let entry = attach.threads.entry(thread.clone()).or_default();
                entry.session = Some(session);
                entry.attached = true;
                entry.joined.get_or_insert(now);
                let _ = shared.with(|j| set_link(j, session, None));
                if entry.since == 0 {
                    entry.since = at;
                }
                attach.join(session, thread);
            }
            None => {
                // Not in a known workspace, or not attachable: the thread stays as it is.
                let entry = attach.threads.entry(thread).or_default();
                entry.attached = false;
                entry.resuming = false;
                entry.backlog.clear();
            }
        }
    }
    // What arrived before the thread had its session.
    let replay: Vec<Heard> = attach
        .threads
        .values_mut()
        .filter(|t| t.attached)
        .flat_map(|t| std::mem::take(&mut t.backlog))
        .collect();
    for heard in replay {
        handle(attach, heard, &mut work, at);
    }
    let ctx = Context { billing, since: 0 };
    for (thread, items) in std::mem::take(&mut work.items) {
        let Some(session) = attach.threads.get(&thread).and_then(|t| t.session) else {
            continue;
        };
        let _ = apply::store(shared, session, items, &ctx, |_| Ok(()));
    }
    if !work.gone.is_empty() {
        let at = super::now_ms();
        let _ = shared.with(|j| {
            for (thread, reason) in &work.gone {
                end_thread(attach, j, thread, reason, at);
            }
            Ok(())
        });
    }
    attach.answered_meanwhile(now);
    // The process records follow the daemon's stream, and the answers the approvals module gave
    // meanwhile (a request that no longer waits).
    let _ = settle(attach, shared);
    if !work.detach {
        follow(attach, now);
    }
    if work.detach {
        // The connection dropped: LEMON connects again at the next pass and subscribes to the
        // threads again; until then the sessions stay as they were.
        attach.link = None;
        attach.state = DaemonState::Failed;
        attach.next_try = None;
        attach.awaiting.clear();
        attach.threads.retain(|_, t| t.session.is_some());
        for thread in attach.threads.values_mut() {
            thread.attached = false;
            thread.resuming = false;
            thread.starting = false;
            thread.backlog.clear();
            thread.left = false;
            thread.joined = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io;

    /// A connection whose other end is gone, which nobody has noticed yet.
    struct Broken;

    impl Write for Broken {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(io::ErrorKind::BrokenPipe.into())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// A connection whose other end takes everything.
    #[derive(Clone, Default)]
    struct Taken(Arc<Mutex<Vec<u8>>>);

    impl Write for Taken {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    const SESSION: i64 = 7;
    const THREAD: &str = "thread-1";
    const ACCEPT: &str = r#"{"decision":"accept"}"#;

    /// A connection over `writer` begins, after the one before it dropped.
    fn connects(attach: &mut Attach, writer: impl Write + Send + 'static) {
        attach.generation += 1;
        attach.link = Some(Link {
            writer: Arc::new(Mutex::new(Box::new(writer))),
            inbox: Arc::default(),
            end: None,
        });
    }

    /// The daemon asks the one request of these tests, as its number `wire` on this connection.
    fn asks(attach: &mut Attach, wire: impl Into<Value>) {
        asks_at(attach, wire, Instant::now());
    }

    fn asks_at(attach: &mut Attach, wire: impl Into<Value>, at: Instant) {
        let method = "item/commandExecution/requestApproval".to_owned();
        let params = json!({ "itemId": "item-1" });
        attach.keep(THREAD, SESSION, wire.into(), method, params, at);
    }

    /// The bytes of the answer `result` to the request `wire`.
    fn one_answer(wire: i64, result: &str) -> usize {
        let line = app::response(&json!(wire), result);
        ws::encode(ws::TEXT, line.as_bytes(), Some(ws::new_mask())).len()
    }

    /// The daemon has asked the request 0 over `writer`.
    fn asked_over(writer: impl Write + Send + 'static) -> Attach {
        let mut attach = Attach {
            adopted: true,
            ..Attach::default()
        };
        connects(&mut attach, writer);
        attach.join(SESSION, THREAD.to_owned());
        attach.threads.insert(THREAD.to_owned(), Thread::default());
        asks(&mut attach, 0);
        attach
    }

    #[test]
    fn a_decision_that_was_not_sent_leaves_its_request_open() {
        let mut attach = asked_over(Broken);
        assert_eq!(attach.reach(SESSION, &json!(0)), Reach::Here);
        assert_eq!(attach.decide(SESSION, &json!(0), ACCEPT), Reach::NotYet);
        assert_eq!(attach.pending(SESSION).len(), 1);
        // What is written down already goes to the daemon when it asks again.
        assert!(attach.answer(SESSION, &json!(0), ACCEPT));
        assert!(attach.pending(SESSION).is_empty());
        assert_eq!(attach.requests[0].result.as_deref(), Some(ACCEPT));
    }

    /// Codex has its answer from the terminal, and no pass has taken that in yet.
    #[test]
    fn a_request_that_the_daemon_closed_takes_no_decision() {
        let mut attach = asked_over(io::sink());
        let says = |attach: &Attach, thread: &str, wire: i64| {
            let params = json!({ "threadId": thread, "requestId": wire });
            let message = json!({ "method": RESOLVED, "params": params });
            let at = Instant::now();
            let link = attach.link.as_ref().unwrap();
            link.inbox().push(Inbound::Message(Heard { message, at }));
        };
        says(&attach, "thread-2", 0);
        says(&attach, THREAD, 1);
        assert_eq!(attach.reach(SESSION, &json!(0)), Reach::Here);
        says(&attach, THREAD, 0);
        assert_eq!(attach.reach(SESSION, &json!(0)), Reach::Over);
        assert_eq!(attach.decide(SESSION, &json!(0), ACCEPT), Reach::Over);
        assert!(!attach.answer(SESSION, &json!(0), ACCEPT));
        assert!(attach.requests[0].result.is_none());
    }

    #[test]
    fn an_answer_that_could_not_be_sent_goes_out_on_the_next_connection() {
        const CANCEL: &str = r#"{"decision":"cancel"}"#;
        let is_over = |attach: &Attach| attach.link.as_ref().unwrap().is_over();
        let mut attach = asked_over(Broken);
        assert!(attach.answer(SESSION, &json!(0), CANCEL));
        assert!(is_over(&attach), "the next pass opens another one");
        connects(&mut attach, Broken);
        asks(&mut attach, 4);
        assert!(is_over(&attach), "this one took nothing either");
        assert!(!attach.threads[THREAD].stopping, "the turn goes on");
        let taken = Taken::default();
        connects(&mut attach, taken.clone());
        asks(&mut attach, 5);
        asks(&mut attach, 5);
        assert!(attach.threads[THREAD].stopping);
        assert_eq!(taken.0.lock().unwrap().len(), one_answer(5, CANCEL));
    }

    /// The daemon had the answer although the connection dropped before it said so. What it asks later is
    /// another request, also when it asks the same: the time counts at which it arrived, not the pass that
    /// reads it.
    #[test]
    fn a_kept_answer_goes_to_no_later_request() {
        let late = Duration::from_millis(1);
        for (after, passes) in [
            (ASKED_AGAIN - late, false),
            (ASKED_AGAIN + late, false),
            (ASKED_AGAIN + late, true),
        ] {
            let mut attach = asked_over(Broken);
            assert!(attach.answer(SESSION, &json!(0), ACCEPT));
            let taken = Taken::default();
            connects(&mut attach, taken.clone());
            let joined = Instant::now();
            attach.threads.get_mut(THREAD).unwrap().joined = Some(joined);
            if passes {
                attach.answered_meanwhile(joined + ASKED_AGAIN);
                assert!(attach.requests.is_empty());
            }
            asks_at(&mut attach, 3, joined + after);
            let is_again = after < ASKED_AGAIN;
            assert_eq!(attach.pending(SESSION).is_empty(), is_again);
            let sent = if is_again { one_answer(3, ACCEPT) } else { 0 };
            assert_eq!(taken.0.lock().unwrap().len(), sent);
        }
    }

    /// Two requests that say the same: one has its answer, the other one waits for the person.
    #[test]
    fn of_two_equal_requests_the_open_one_stays_open() {
        let mut attach = asked_over(io::sink());
        asks(&mut attach, 1);
        assert!(attach.answer(SESSION, &json!(0), ACCEPT));
        let taken = Taken::default();
        connects(&mut attach, taken.clone());
        let is_open = |attach: &Attach| {
            let open = attach.pending(SESSION);
            open.len() == 1 && open[0].id == json!(1)
        };
        // The daemon had the answer and asks the other one again.
        asks(&mut attach, 0);
        assert!(is_open(&attach) && taken.0.lock().unwrap().is_empty());
        // It had it not: both come again.
        asks(&mut attach, 1);
        assert!(is_open(&attach));
        assert_eq!(taken.0.lock().unwrap().len(), one_answer(1, ACCEPT));
    }

    /// A command that failed in the sandbox: for the same item Codex asks whether it may run outside of it.
    #[test]
    fn a_second_question_for_one_command_is_a_request_of_its_own() {
        let asks_more = |attach: &mut Attach, wire: i64| {
            let method = "item/commandExecution/requestApproval".to_owned();
            let params = json!({ "itemId": "item-1", "approvalId": "more-1" });
            attach.keep(THREAD, SESSION, json!(wire), method, params, Instant::now());
        };
        let open = |attach: &Attach| -> Vec<Value> {
            let open = attach.pending(SESSION);
            open.iter().map(|r| r.id.clone()).collect()
        };
        let mut attach = asked_over(io::sink());
        assert!(attach.answer(SESSION, &json!(0), ACCEPT));
        // The daemon had the answer, and asked more while LEMON was away.
        let taken = Taken::default();
        connects(&mut attach, taken.clone());
        asks_more(&mut attach, 0);
        assert!(taken.0.lock().unwrap().is_empty(), "nobody answered that");
        assert_eq!(open(&attach), [json!("2:0")]);
        // On the next connection it is the same one.
        connects(&mut attach, io::sink());
        asks_more(&mut attach, 5);
        assert_eq!(open(&attach), [json!("2:0")]);
    }

    #[test]
    fn the_number_of_a_request_keeps_its_type() {
        let mut attach = asked_over(io::sink());
        connects(&mut attach, io::sink());
        attach.requests.clear();
        asks(&mut attach, 7);
        asks(&mut attach, "7");
        let ids: Vec<Value> = attach.requests.iter().map(|r| r.id.clone()).collect();
        assert_eq!(ids, [json!("2:7"), json!("2:\"7\"")]);
    }

    /// Its reader waits for the next message, and the daemon keeps a client as long as its socket lives.
    #[test]
    #[cfg(unix)]
    fn a_connection_that_is_given_up_ends_for_both_sides() {
        let (ours, mut theirs) = std::os::unix::net::UnixStream::pair().unwrap();
        let limit = Some(Duration::from_secs(10));
        theirs.set_read_timeout(limit).unwrap();
        let writer: Box<dyn Write + Send> = Box::new(ours.try_clone().unwrap());
        let link = Link {
            writer: Arc::new(Mutex::new(writer)),
            inbox: Arc::default(),
            end: Some(End::Unix(ours.try_clone().unwrap())),
        };
        let inbox = Arc::clone(&link.inbox);
        let reader = Box::new(ours);
        reader_thread(
            reader,
            Arc::clone(&link.writer),
            Arc::clone(&inbox),
            Vec::new(),
        );
        drop(link);
        assert_eq!(theirs.read(&mut [0; 8]).unwrap(), 0);
        let until = Instant::now() + Duration::from_secs(10);
        while Arc::strong_count(&inbox) > 1 {
            assert!(Instant::now() < until, "the reader ends");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_connection_that_ended_takes_no_decision() {
        let mut attach = asked_over(io::sink());
        let link = attach.link.as_ref().unwrap();
        link.inbox().push(Inbound::Closed);
        assert_eq!(attach.reach(SESSION, &json!(0)), Reach::NotYet);
        assert_eq!(attach.decide(SESSION, &json!(0), ACCEPT), Reach::NotYet);
        assert_eq!(attach.pending(SESSION).len(), 1);
    }

    #[test]
    fn a_decision_goes_to_the_daemon_once() {
        let mut attach = asked_over(io::sink());
        assert_eq!(attach.decide(SESSION, &json!(0), ACCEPT), Reach::Here);
        assert_eq!(attach.decide(SESSION, &json!(0), ACCEPT), Reach::Over);
        assert!(!attach.answer(SESSION, &json!(0), ACCEPT));
    }
}
