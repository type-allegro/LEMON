//! Transcript readers, importing past sessions and attaching to Codex sessions (docs/extension.md
//! section 11).
//!
//! A transcript is read from its stored byte offset, complete lines only (`tail`); each line is
//! mapped by the reader of its tool (`claude`, `codex`, `cursor`) into the same facts a driven
//! stream reports, and `apply` stores them by the merge rules of section 3.3. `import` lists and
//! imports sessions that ran before Connect (`filling` while it stores one), `attach` connects to
//! the Codex daemon, and `ws` is the WebSocket code it needs. A host with a window reads the
//! conversations that called LEMON and nothing else (`called`, docs/desktop.md chapter 6).
mod apply;
pub mod attach;
mod called;
mod claude;
mod codex;
mod cursor;
mod exec;
mod filling;
mod import;
mod item;
pub(crate) mod limit;
pub(crate) mod output;
mod subagents;
pub mod tail;
pub mod ws;

use crate::{
    api::ApiResult,
    app::App,
    journal::{Journal, Shared, internal},
    rpc::{call, unsupported_method},
    session::{CallError, DrivenSession, Fact},
};
use apply::Context;
use item::Item;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, OnceLock, PoisonError, Weak, mpsc::RecvTimeoutError},
    time::{Duration, Instant},
};
use tail::{Position, Stamp};

pub use apply::Pace;
pub use attach::DaemonState;
pub use import::{Env, claude_slug, cursor_slug, find};

/// How often the transcripts of running or idle sessions are read.
const ACTIVE_EVERY: Duration = Duration::from_millis(500);
/// How long a message to an attached session waits for the name of the turn LEMON just started.
const TURN_NAMED: Duration = Duration::from_secs(2);
/// How often the others, updated in the last 24 hours, are read.
const SLOW_EVERY: Duration = Duration::from_secs(60);
/// How often the file of a sub-agent is read that wrote nothing for `QUIET`. Most of them are done
/// with it; one can be asked to go on.
const QUIET_EVERY: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_secs(60);
/// How long after the line that starts a sub-agent its file can come.
const NEW_FILE: Duration = Duration::from_secs(10);
/// How often the journal is asked for sessions whose transcripts are not registered.
const DISCOVER_EVERY: Duration = Duration::from_secs(5);
/// Sessions updated within this many milliseconds keep their transcripts read.
const RECENT_MS: i64 = 24 * 3600 * 1000;
/// A Codex session has this long to be told by a hook, by LEMON or by the daemon. Then its rollout
/// alone makes it known (section 11.3).
const LEAD_MS: i64 = 10_000;
/// The newest day folders of Codex that are looked through for new rollouts. A rollout lies under the
/// day the person opened Codex, which can be days before the first prompt.
const ROLLOUT_DAYS: usize = 7;
/// The first line of a rollout holds the instructions of the agent, some 20 KB. A longer one than
/// this is no rollout.
const ROLLOUT_HEAD: u64 = 1024 * 1024;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// The reader of a tracked transcript.
pub(crate) enum Reader {
    Claude(Box<claude::Reader>),
    Codex(Box<codex::Reader>),
    Cursor(cursor::Reader),
}

impl Reader {
    fn of(tool: &str) -> Option<Reader> {
        match tool {
            "claude-code" => Some(Reader::Claude(Box::new(claude::Reader::new()))),
            "codex" => Some(Reader::Codex(Box::new(codex::Reader::new()))),
            "cursor" => Some(Reader::Cursor(cursor::Reader::new())),
            _ => None,
        }
    }

    /// The reader of the file at `path`: that of a session or of a Claude Code sub-agent.
    fn of_file(tool: &str, path: &Path) -> Option<Reader> {
        match subagents::agent_of(path) {
            Some(agent) if tool == "claude-code" => {
                Some(Reader::Claude(Box::new(claude::Reader::of_subagent(agent))))
            }
            _ => Reader::of(tool),
        }
    }

    /// The reader of the file at `path` of a conversation that called LEMON.
    fn following(tool: &str, path: &Path) -> Option<Reader> {
        Some(match Reader::of_file(tool, path)? {
            Reader::Claude(r) => Reader::Claude(Box::new(r.follow())),
            Reader::Codex(r) => Reader::Codex(Box::new(r.follow())),
            Reader::Cursor(r) => Reader::Cursor(r),
        })
    }

    /// A reader of the same file from its first line.
    fn again(&self) -> Reader {
        match self {
            Reader::Claude(r) => Reader::Claude(Box::new(r.again())),
            Reader::Codex(r) => Reader::Codex(Box::new(r.again())),
            Reader::Cursor(_) => Reader::Cursor(cursor::Reader::new()),
        }
    }

    pub(crate) fn line(&mut self, value: &Value, number: i64, fallback: i64) -> Vec<Item> {
        match self {
            Reader::Claude(r) => r.line(value, fallback),
            Reader::Codex(r) => r.line(value, fallback),
            Reader::Cursor(r) => r.line(value, number, fallback),
        }
    }

    /// What the transcript holds once it has no more lines (an import reads it to its end).
    pub(crate) fn end(&mut self) -> Vec<Item> {
        match self {
            Reader::Claude(r) => r.end(),
            Reader::Codex(_) | Reader::Cursor(_) => Vec::new(),
        }
    }

    /// What a live pass leaves once it read every complete line (a Claude Code text whose phase
    /// the next line decides, section 11.2).
    pub(crate) fn pause(&mut self) -> Vec<Item> {
        match self {
            Reader::Claude(r) => r.pause(),
            Reader::Codex(_) | Reader::Cursor(_) => Vec::new(),
        }
    }

    /// Whether a call has no end yet that a later line's calls wait for (section 3.3).
    fn waits(&self) -> bool {
        match self {
            Reader::Claude(r) => r.waits(),
            Reader::Codex(_) | Reader::Cursor(_) => false,
        }
    }

    /// Whether the last line said something that the next one says more of, and that is not told
    /// yet: how the turn before it ended, for a text of the agent.
    fn unsaid(&self) -> bool {
        match self {
            Reader::Claude(r) => r.unsaid(),
            Reader::Codex(_) | Reader::Cursor(_) => false,
        }
    }

    /// Whether the last line read is one that the next instruction takes the place of: the file is
    /// read on from before it (section 11.4).
    fn gives_way(&self) -> bool {
        match self {
            Reader::Claude(_) | Reader::Codex(_) => false,
            Reader::Cursor(r) => r.gives_way(),
        }
    }

    /// Whether a line told of a call that did not run, and the next one says whether the person
    /// stopped the turn with it, or that it did run.
    fn holds(&self) -> bool {
        match self {
            Reader::Claude(r) => r.holds(),
            Reader::Codex(r) => r.holds(),
            Reader::Cursor(_) => false,
        }
    }

    /// What it held for a next line that did not come.
    fn let_go(&mut self) -> Vec<Item> {
        match self {
            Reader::Claude(r) => r.let_go(),
            Reader::Codex(r) => r.let_go(),
            Reader::Cursor(_) => Vec::new(),
        }
    }

    /// What the reader held for lines that will not come: the session ended.
    fn over(&mut self) -> Vec<Item> {
        match self {
            Reader::Claude(r) => r.over(),
            Reader::Codex(r) => r.let_go(),
            Reader::Cursor(_) => Vec::new(),
        }
    }

    pub(crate) fn take_unknown(&mut self) -> Vec<String> {
        match self {
            Reader::Claude(r) => r.take_unknown(),
            Reader::Codex(r) => r.take_unknown(),
            Reader::Cursor(r) => r.take_unknown(),
        }
    }
}

/// A file and how far it was read.
struct File {
    position: Position,
    /// How many of its lines hold something of the conversation this host does not know.
    hidden: i64,
    /// `position` and `hidden` before the pass whose lines began what the reader waits for, else
    /// as they are: where a host that restarts reads on, since its reader knows no earlier line.
    kept: (Position, i64),
    reader: Reader,
    /// What `stat` said of the file when it was read to its end.
    stamp: Option<Stamp>,
}

/// The transcript of a session, with the files its sub-agents have beside it.
struct Tracker {
    tool: &'static str,
    session: i64,
    file: File,
    subagents: Subagents,
    updated: i64,
    /// Running, idle or paused sessions are read every 500 ms, the others every 60 s.
    active: bool,
    next: Instant,
}

/// The files of a session's sub-agents (section 11.2).
struct Subagents {
    folder: subagents::Folder,
    /// Until when a first one can come, once the session was looked at: one that starts none has
    /// no folder.
    awaited: Option<Instant>,
    /// Each with the time it is read next.
    files: BTreeMap<PathBuf, (File, Instant)>,
}

impl Subagents {
    fn of(main: &Path) -> Subagents {
        Subagents {
            folder: subagents::Folder::new(main),
            awaited: None,
            files: BTreeMap::new(),
        }
    }
}

/// What a file gained in one pass.
struct Gained {
    items: Vec<Item>,
    /// The time of the items whose lines have none.
    given: i64,
    /// It has more lines than one pass takes.
    more: bool,
    stamp: Stamp,
    /// Where the pass began.
    before: (Position, i64),
}

#[derive(Default)]
struct Billing {
    claude: Option<&'static str>,
    codex: Option<&'static str>,
}

#[derive(Default)]
struct State {
    loaded: bool,
    tracked: BTreeMap<PathBuf, Tracker>,
    unknown: BTreeMap<String, u64>,
    next_discover: Option<Instant>,
    /// The journal's sequence number when sessions were last looked at for a transcript.
    seen: i64,
    /// The Codex rollouts of the last days, as the search for new sessions left them.
    rollouts: BTreeMap<PathBuf, Rollout>,
    billing: Arc<Mutex<Billing>>,
    attach: attach::Attach,
    /// The files of each called conversation, for `transcript.status`.
    shown: BTreeMap<i64, Vec<Value>>,
}

/// What the host options turn off.
#[derive(Debug, Clone, Copy)]
pub struct Options {
    /// Ask the `claude` and `codex` programs for the login's billing (section 17.2).
    pub probe_billing: bool,
    /// Look for the Codex daemon and attach (section 11.6).
    pub attach: bool,
}

impl Options {
    /// Everything on, unless `LEMON_EXTERNAL_PROVIDERS=off` keeps this host from starting
    /// agents' programs.
    pub fn from_env() -> Options {
        let off = std::env::var_os("LEMON_EXTERNAL_PROVIDERS").is_some_and(|v| v == "off");
        Options {
            probe_billing: !off,
            attach: true,
        }
    }

    /// Nothing that starts a program: for tests.
    pub fn quiet() -> Options {
        Options {
            probe_billing: false,
            attach: true,
        }
    }
}

pub struct Inner {
    root: PathBuf,
    options: Options,
    env: Env,
    state: Mutex<State>,
    /// The app of a host with a window: only conversations that called LEMON are followed.
    app: OnceLock<Arc<App>>,
    /// Those conversations. It has a lock of its own: a long transcript is read under it, and what
    /// `state` says is asked for meanwhile.
    calls: Mutex<called::Calls>,
    held: Mutex<Held>,
    released: Condvar,
    pace: Mutex<Pace>,
    /// The sessions of the daemon, which one asks for who has the journal.
    joined: attach::Joined,
}

/// Which transcripts are read now. An import and a pass read one in turns: both store it in slices,
/// and the state its lines give the session has to come from one of them. It has a lock of its own:
/// a pass keeps `state` while it reads.
#[derive(Default)]
struct Held {
    /// Those an import or a pass reads now.
    now: HashSet<PathBuf>,
    /// Those an import read since the last pass, which goes on where the import ended.
    imported: Vec<PathBuf>,
}

/// One reader's hold on its transcript.
pub(crate) struct Reading<'a> {
    inner: &'a Inner,
    path: PathBuf,
    import: bool,
}

impl Drop for Reading<'_> {
    fn drop(&mut self) {
        let mut held = self.inner.held();
        held.now.remove(&self.path);
        if self.import {
            held.imported.push(self.path.clone());
        }
        drop(held);
        self.inner.released.notify_all();
    }
}

static REGISTRY: Mutex<Vec<(PathBuf, Weak<Inner>)>> = Mutex::new(Vec::new());

/// What this module keeps while the host runs.
pub struct Transcripts {
    inner: Arc<Inner>,
}

impl Transcripts {
    pub fn new(root: &Path) -> Transcripts {
        Self::with_options(root, Options::from_env())
    }

    pub fn with_options(root: &Path, options: Options) -> Transcripts {
        Self::with_env(root, options, Env::current())
    }

    /// With the folders the tools write under given, not read from the process environment.
    pub fn with_env(root: &Path, options: Options, env: Env) -> Transcripts {
        let state = State::default();
        let inner = Arc::new(Inner {
            root: root.to_path_buf(),
            options,
            env,
            joined: state.attach.joined(),
            state: Mutex::new(state),
            app: OnceLock::new(),
            calls: Mutex::default(),
            held: Mutex::new(Held::default()),
            released: Condvar::new(),
            pace: Mutex::default(),
        });
        let mut registry = REGISTRY.lock().unwrap_or_else(PoisonError::into_inner);
        registry.retain(|(_, weak)| weak.strong_count() > 0);
        registry.push((root.to_path_buf(), Arc::downgrade(&inner)));
        Transcripts { inner }
    }

    /// Which conversations are read, and how often, follows the calls (docs/desktop.md chapter 6)
    /// in the host of a window. Another host reads the sessions of the workspaces it knows.
    pub fn attend(&self, app: &Arc<App>) {
        self.attend_by_hand(app);
        if app.called_only {
            called::start(&self.inner);
        }
    }

    /// `attend` without the thread that reads by itself: only `pass` does. For a test that says
    /// when a host reads and where it ends.
    #[doc(hidden)]
    pub fn attend_by_hand(&self, app: &Arc<App>) {
        let _ = self.inner.app.set(Arc::clone(app));
    }

    pub fn root(&self) -> &Path {
        &self.inner.root
    }

    pub(crate) fn pace(&self) -> Pace {
        self.inner.pace()
    }

    /// Has a long transcript stored at another pace from now on. For a test: what it sees would
    /// depend on how fast the computer is.
    pub fn set_pace(&self, pace: Pace) {
        *self
            .inner
            .pace
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = pace;
    }

    /// Holds the transcript at `path` for one import, once nobody else reads it.
    pub(crate) fn importing(&self, path: &Path) -> Reading<'_> {
        let mut held = self.inner.held();
        while held.now.contains(path) {
            held = self
                .inner
                .released
                .wait(held)
                .unwrap_or_else(PoisonError::into_inner);
        }
        held.now.insert(path.to_path_buf());
        Reading {
            inner: &self.inner,
            path: path.to_path_buf(),
            import: true,
        }
    }

    /// One pass: registers transcripts of sessions that have none, reads the ones that are due
    /// and applies the daemon's messages. `force` reads every transcript now.
    pub fn pass(&self, shared: &Shared, force: bool) {
        if self.inner.called_only() {
            called::round(&self.inner, shared, force);
        }
        self.inner.pass(shared, force);
    }

    /// The Codex server requests of attached sessions that wait for the person (section 8.3).
    pub fn pending_requests(&self, session: i64) -> Vec<attach::Request> {
        self.inner.lock().attach.pending(session)
    }

    /// The requests another client answered first, once each (`serverRequest/resolved`).
    pub fn take_cancelled_requests(&self, session: i64) -> Vec<attach::Request> {
        self.inner.lock().attach.take_cancelled(session)
    }

    /// Whether an answer to the request `id` of an attached session would reach the daemon now.
    pub fn reach(&self, session: i64, id: &Value) -> attach::Reach {
        self.inner.lock().attach.reach(session, id)
    }

    /// Answers a pending request of an attached session: `result` is the JSON the daemon expects
    /// (`{"decision":"accept"}`). Returns whether it was pending.
    pub fn answer_request(&self, session: i64, id: &Value, result: &str) -> bool {
        self.inner.lock().attach.answer(session, id, result)
    }

    /// Answers like `answer_request`, but keeps nothing when the daemon cannot be told now.
    pub fn decide_request(&self, session: i64, id: &Value, result: &str) -> attach::Reach {
        self.inner.lock().attach.decide(session, id, result)
    }

    /// Sends a message to an attached session: `turn/steer` during a turn, `turn/start` when
    /// idle (section 11.6). Its prompt is stored first, as for a driven session.
    pub fn send_message(&self, shared: &Shared, session: i64, text: &str) -> Result<(), String> {
        self.inner.lock().attach.message(shared, session, text)
    }

    /// Sends the person's answer to a question of the agent to an attached session (docs/desktop.md
    /// section 7.4) and waits up to `limit` for what the daemon says, unless the wait `gives_way`. A
    /// steer that is refused came after the end of its turn: the answer begins the next one.
    pub(crate) fn reply(
        &self,
        session: i64,
        text: &str,
        limit: Duration,
        gives_way: impl Fn() -> bool,
    ) -> Result<(), CallError> {
        let until = Instant::now() + limit;
        let mut starts = !self.turn_running(session);
        loop {
            let (steered, answer) = self.inner.lock().attach.reply(session, text, starts)?;
            let said = loop {
                match answer.recv_timeout(Duration::from_millis(50)) {
                    Ok(said) => break said,
                    Err(RecvTimeoutError::Disconnected) => break Err(CallError::Gone),
                    Err(RecvTimeoutError::Timeout) if gives_way() => break Err(CallError::GaveWay),
                    Err(RecvTimeoutError::Timeout) if Instant::now() >= until => {
                        break Err(CallError::Silent);
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                }
            };
            match said {
                Err(CallError::Refused { .. }) if steered => starts = true,
                said => return said,
            }
        }
    }

    /// `turn/interrupt` on an attached session.
    pub fn interrupt(&self, session: i64) -> Result<(), String> {
        self.inner.lock().attach.interrupt(session)
    }

    /// Whether a turn of the attached `session` runs. One LEMON just started has no ID until the
    /// daemon names it, and only a named turn can be steered: this waits for the pass that reads
    /// the name (or the refusal of the turn), without the lock, for at most `TURN_NAMED`.
    pub fn turn_running(&self, session: i64) -> bool {
        let until = Instant::now() + TURN_NAMED;
        loop {
            {
                let state = self.inner.lock();
                if state.attach.turn_running(session) {
                    return true;
                }
                if !state.attach.turn_starting(session) || Instant::now() >= until {
                    return false;
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Whether the attached `session` is paused.
    pub fn paused(&self, session: i64) -> bool {
        self.inner.lock().attach.paused(session)
    }

    /// `session.pause` of an attached session (section 7.1): at the pause point through the
    /// daemon; an idle session is paused at once.
    pub fn pause(&self, shared: &Shared, session: i64) -> Result<(), String> {
        // Stored under the lock, so a turn that starts (stored by a pass) cannot come before it.
        // A session that waits for its pause point stays `running` in the journal, as the
        // session of a driven process does, and its process says `pausing` (section 7.4).
        let mut state = self.inner.lock();
        state.attach.pause(session)?;
        attach::settle(&mut state.attach, shared).map_err(|e| e.message)
    }

    /// Whether a pause of the attached `session` waits for its turn to end.
    pub fn pausing(&self, session: i64) -> bool {
        self.inner.lock().attach.pausing(session)
    }

    /// `session.continue` of a paused attached session: `text` as `turn/start`, its episode
    /// `via` `"resume"` (section 7.1), stored at once with the process that runs again.
    pub fn resume_turn(&self, shared: &Shared, session: i64, text: &str) -> Result<(), String> {
        let mut state = self.inner.lock();
        state.attach.resume_turn(shared, session, text)?;
        attach::settle(&mut state.attach, shared).map_err(|e| e.message)
    }

    /// Whether `session` is attached to the daemon.
    pub fn attached(&self, session: i64) -> bool {
        self.inner.joined.has(session)
    }

    pub fn daemon(&self) -> DaemonState {
        self.inner.lock().attach.state()
    }
}

impl Inner {
    /// A pass asks for the journal while it has this, so nobody who has the journal asks for this.
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        debug_assert!(!crate::journal::is_mine(), "the journal comes after this");
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn pace(&self) -> Pace {
        *self.pace.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn calls(&self) -> std::sync::MutexGuard<'_, called::Calls> {
        self.calls.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn called_only(&self) -> bool {
        self.app.get().is_some_and(|app| app.called_only)
    }

    /// How the login of `tool` pays, when the host knows it.
    fn billing(&self, tool: &str) -> Option<&'static str> {
        let billing = Arc::clone(&self.lock().billing);
        let billing = billing.lock().unwrap_or_else(PoisonError::into_inner);
        match tool {
            "claude-code" => billing.claude,
            "codex" => billing.codex,
            _ => None,
        }
    }

    /// What `transcript.status` says of a called conversation from now on.
    fn show(&self, transcript: &called::Transcript, unknown: BTreeMap<String, u64>) {
        let mut state = self.lock();
        state
            .shown
            .insert(transcript.session(), transcript.status());
        for (name, count) in unknown {
            *state.unknown.entry(name).or_default() += count;
        }
    }

    /// Whether an import reads the transcript at `path` now, for the pass between two reads.
    fn is_importing(&self, path: &Path) -> bool {
        self.held().now.contains(path)
    }

    /// Holds the transcript at `path` for a pass, unless an import reads it.
    fn passing(&self, path: &Path) -> Option<Reading<'_>> {
        let free = self.held().now.insert(path.to_path_buf());
        free.then(|| Reading {
            inner: self,
            path: path.to_path_buf(),
            import: false,
        })
    }

    fn pass(&self, shared: &Shared, force: bool) {
        let env = self.env.clone();
        let mut state = self.lock();
        if self.called_only() {
            if self.options.probe_billing {
                probe_billing(&state.billing);
            }
            self.attach(shared, &env, &mut state);
            return;
        }
        // The time of this pass. A transcript that `load` or `discover` registers is due at it,
        // so this pass reads it: a later clock reading would leave a restarted host's cursors
        // and a new transcript to the next pass.
        let now = Instant::now();
        if !state.loaded {
            state.loaded = true;
            let _ = shared.with(|j| {
                load(j, &mut state, now);
                Ok(())
            });
        }
        let imported: Vec<PathBuf> = std::mem::take(&mut self.held().imported);
        if imported.iter().any(|path| state.tracked.contains_key(path)) {
            let _ = shared.with(|j| {
                for path in &imported {
                    if let Some(tracker) = state.tracked.get_mut(path) {
                        tracker.go_on(path, stored(j.db(), path, tracker.session));
                    }
                }
                Ok(())
            });
        }
        if state.next_discover.is_none_or(|at| at <= now) {
            state.next_discover = Some(now + DISCOVER_EVERY);
            new_rollouts(shared, &self.root, &env, &mut state.rollouts, now_ms());
            let _ = shared.with(|j| {
                self.discover(j, &env, &mut state, now, None);
                Ok(())
            });
            if self.options.probe_billing {
                probe_billing(&state.billing);
            }
        } else {
            // A session that got an event and has no transcript yet: its file may be there now
            // (Cursor's app writes it when the turn ends).
            let _ = shared.with(|j| {
                let seen = state.seen;
                self.discover(j, &env, &mut state, now, Some(seen));
                Ok(())
            });
        }
        let billing = state.billing.clone();
        let paths: Vec<PathBuf> = state
            .tracked
            .iter()
            .filter(|(_, t)| force || t.next <= now)
            .map(|(p, _)| p.clone())
            .collect();
        let mut scanned = tail::stamps(&paths);
        for path in paths {
            let State {
                tracked, unknown, ..
            } = &mut *state;
            let Some(tracker) = tracked.get_mut(&path) else {
                continue;
            };
            let Some(_reading) = self.passing(&path) else {
                continue;
            };
            let every = if tracker.active {
                ACTIVE_EVERY
            } else {
                SLOW_EVERY
            };
            tracker.next = now + every;
            let ctx = Context {
                billing: match tracker.tool {
                    "claude-code" => {
                        billing
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner)
                            .claude
                    }
                    "codex" => billing.lock().unwrap_or_else(PoisonError::into_inner).codex,
                    _ => None,
                },
                since: 0,
            };
            let stamp = scanned.remove(&path).unwrap_or_else(|| tail::stamp(&path));
            read_one(shared, &path, tracker, unknown, &ctx, stamp, (now, force));
        }
        self.attach(shared, &env, &mut state);
    }

    fn attach(&self, shared: &Shared, env: &Env, state: &mut State) {
        if !self.options.attach {
            return;
        }
        let calls = self.called_only().then_some(self.root.as_path());
        attach::pass(&mut state.attach, shared, env, calls);
        // Approvals and questions of attached sessions go to the approvals module of this
        // host, like a driven session's (sections 8.3 and 11.6).
        let bridge = crate::session::bridge_of(&self.root);
        attach::report(&mut state.attach, bridge.as_ref());
    }
}

/// The transcript module of the host of `root` in this process, when one runs: the session layer
/// reaches attached sessions through it (section 11.6).
pub fn of_root(root: &Path) -> Option<Transcripts> {
    REGISTRY
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .rev()
        .find(|(r, _)| r == root)
        .and_then(|(_, inner)| inner.upgrade())
        .map(|inner| Transcripts { inner })
}

/// The tools whose transcripts are read, by the name the journal has for them.
fn tool_of(actor: &str) -> &'static str {
    match actor {
        "claude-code" => "claude-code",
        "codex" => "codex",
        _ => "cursor",
    }
}

/// How far the transcript at `path` was read for `session`, with how many of its lines hold
/// something this host does not know.
fn stored(c: &rusqlite::Connection, path: &Path, session: i64) -> Option<(Position, i64)> {
    c.prepare_cached(
        "SELECT offset, head, lines, skipped, hidden FROM transcripts
             WHERE path=?1 AND session=?2",
    )
    .and_then(|mut stmt| {
        stmt.query_row(params![path.to_string_lossy(), session], |r| {
            Ok((
                Position {
                    offset: r.get::<_, i64>(0)?.max(0) as u64,
                    head: r.get(1)?,
                    lines: r.get(2)?,
                    skipped: r.get(3)?,
                },
                r.get(4)?,
            ))
        })
        .optional()
    })
    .ok()
    .flatten()
}

impl File {
    fn new(reader: Reader, (position, hidden): (Position, i64)) -> File {
        File {
            position: position.clone(),
            hidden,
            kept: (position, hidden),
            reader,
            stamp: None,
        }
    }

    /// Reads what the file gained since the last pass. In a session that `ended` the reader gives
    /// what it held for lines that will not come.
    fn read(
        &mut self,
        path: &Path,
        stamp: Stamp,
        ended: bool,
        unknown: &mut BTreeMap<String, u64>,
    ) -> Option<Gained> {
        // A session that ended while a command waited for an edit gets no line that says more.
        let over = ended && self.reader.waits();
        if self.stamp == Some(stamp) && !over {
            return None;
        }
        let before = self.kept.clone();
        let begun = self.position.clone();
        let pass = tail::read(path, &mut self.position).ok()?;
        if pass.rewound {
            self.reader = self.reader.again();
            self.hidden = 0;
            self.kept = (Position::default(), 0);
        }
        let fallback = stamp
            .modified
            .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or_else(now_ms, |d| d.as_millis() as i64);
        let (mut items, hidden) = map_lines(&mut self.reader, &pass.lines, fallback, unknown);
        self.hidden += hidden;
        if over && !pass.more {
            items.extend(self.reader.over());
        }
        items.extend(self.reader.pause());
        if self.reader.gives_way() {
            self.position = pass.before_last(path, &begun).ok()?;
        }
        if !self.reader.waits() {
            self.kept = (self.position.clone(), self.hidden);
        }
        Some(Gained {
            items,
            given: fallback,
            more: pass.more,
            stamp,
            before,
        })
    }

    /// Nothing is lost when a pass could not be stored: its lines are read again next time, and
    /// the merge rules skip what was stored.
    fn back(&mut self, before: (Position, i64)) {
        (self.position, self.hidden) = before.clone();
        self.kept = before;
        self.stamp = None;
    }
}

/// How far a file was read, for the next host (section 11.1). Returns whether another number of
/// its lines was not read than `before`.
fn keep(
    c: &rusqlite::Connection,
    path: &Path,
    of: (i64, &str),
    file: &File,
    before: &(Position, i64),
) -> anyhow::Result<bool> {
    let (position, hidden) = &file.kept;
    place(c, path, of, position, *hidden)?;
    Ok((position.skipped, *hidden) != (before.0.skipped, before.1))
}

fn place(
    c: &rusqlite::Connection,
    path: &Path,
    (session, tool): (i64, &str),
    position: &Position,
    hidden: i64,
) -> anyhow::Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO transcripts(path, session, tool, offset, head, lines, updated,
           skipped, hidden)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            path.to_string_lossy(),
            session,
            tool,
            position.offset as i64,
            position.head,
            position.lines,
            now_ms(),
            position.skipped,
            hidden
        ],
    )?;
    Ok(())
}

impl Tracker {
    /// Goes on from where another reader of the transcript ended: an import, which reads the files
    /// of the sub-agents too.
    fn go_on(&mut self, path: &Path, from: Option<(Position, i64)>) {
        let Some(from) = from else {
            return;
        };
        self.file = File::new(self.file.reader.again(), from);
        self.subagents = Subagents::of(path);
    }

    /// Follows the files of the sub-agents that came since the last look.
    fn look(&mut self, shared: &Shared, path: &Path, now: Instant) {
        let Reader::Claude(reader) = &mut self.file.reader else {
            return;
        };
        let new = &mut self.subagents;
        if reader.starts_subagent() {
            new.awaited = Some(now + NEW_FILE);
        }
        if !new.folder.exists() && *new.awaited.get_or_insert(now) < now {
            return;
        }
        let mut found = new.folder.news(now).unwrap_or_default();
        found.retain(|path| !new.files.contains_key(path));
        if found.is_empty() {
            return;
        }
        let from = shared.with(|j| {
            Ok(found
                .iter()
                .map(|path| stored(j.db(), path, self.session).unwrap_or_default())
                .collect::<Vec<_>>())
        });
        match from {
            Ok(from) => {
                for (path, from) in found.into_iter().zip(from) {
                    if let Some(reader) = Reader::of_file(self.tool, &path) {
                        new.files.insert(path, (File::new(reader, from), now));
                    }
                }
            }
            // The journal did not answer: the next look finds them again.
            Err(_) => new.folder = subagents::Folder::new(path),
        }
    }
}

/// The cursors the journal kept (section 11.1), each due at `due`.
fn load(j: &Journal, state: &mut State, due: Instant) {
    let Ok(mut stmt) = j.db().prepare(
        "SELECT path, session, tool, offset, head, lines, updated, skipped, hidden FROM transcripts
         WHERE session IS NOT NULL",
    ) else {
        return;
    };
    type Row = (String, i64, String, i64, Option<String>, i64, i64, i64, i64);
    let rows: Vec<Row> = stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        })
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default();
    for (path, session, tool, offset, head, lines, updated, skipped, hidden) in rows {
        let path = PathBuf::from(path);
        // The file of a sub-agent is read with its session's, which finds it and its row.
        if tool == "claude-code" && subagents::agent_of(&path).is_some() {
            continue;
        }
        let Some(reader) = Reader::of(&tool) else {
            continue;
        };
        let position = Position {
            offset: offset.max(0) as u64,
            head,
            lines,
            skipped,
        };
        let subagents = Subagents::of(&path);
        state.tracked.insert(
            path,
            Tracker {
                tool: tool_of(&tool),
                session,
                file: File::new(reader, (position, hidden)),
                subagents,
                updated,
                active: true,
                next: due,
            },
        );
    }
}

/// A rollout, as its first line and the journal say.
enum Rollout {
    /// It makes no session: a subagent's, LEMON's own, one from before Connect, or one of a session
    /// the journal knows.
    Passed,
    /// A conversation of the person that the journal does not know.
    Unknown {
        thread: String,
        cwd: PathBuf,
        /// The root of the workspace the folder is in.
        root: PathBuf,
        /// When the person opened Codex.
        opened: i64,
        /// When Codex wrote the first line: with the first prompt, which can be much later.
        begun: i64,
    },
}

/// When Connect Codex wrote LEMON's hooks into this Codex home (Unix ms). `None` while Codex is not
/// connected.
fn codex_connected(root: &Path, env: &Env) -> Option<i64> {
    let real = |dir: &Path| dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let home = real(&env.codex_home);
    Journal::codex_connected(root)
        .iter()
        .filter(|(hooks, _)| hooks.parent().is_some_and(|dir| real(dir) == home))
        .map(|(_, at)| *at)
        .max()
}

fn unix_ms(time: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    let since = time.ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis()).ok()
}

/// The rollouts in the newest day folders, with the time each was written last.
fn recent_rollouts(sessions: &Path) -> Vec<(PathBuf, i64)> {
    let newest_first = |dir: &Path| -> Vec<PathBuf> {
        let mut found: Vec<PathBuf> = fs::read_dir(dir)
            .map(|entries| entries.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        found.sort();
        found.reverse();
        found
    };
    newest_first(sessions)
        .iter()
        .flat_map(|year| newest_first(year))
        .flat_map(|month| newest_first(&month))
        .take(ROLLOUT_DAYS)
        .filter_map(|day| fs::read_dir(day).ok())
        .flat_map(|entries| entries.flatten())
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with("rollout-") && name.ends_with(".jsonl")
        })
        .filter_map(|entry| {
            let written = unix_ms(entry.metadata().ok()?.modified())?;
            Some((entry.path(), written))
        })
        .collect()
}

/// What the first line of a rollout says, or `None` while Codex has not written all of it.
fn rollout_of(path: &Path, connected: i64) -> Option<Rollout> {
    let mut line = Vec::new();
    let file = fs::File::open(path).ok()?;
    BufReader::new(file.take(ROLLOUT_HEAD))
        .read_until(b'\n', &mut line)
        .ok()?;
    if line.last() != Some(&b'\n') {
        return (line.len() as u64 >= ROLLOUT_HEAD).then_some(Rollout::Passed);
    }
    let unknown = || -> Option<Rollout> {
        let first: Value = serde_json::from_slice(&line).ok()?;
        let meta = first.get("payload")?;
        let text = |key: &str| meta.get(key).and_then(Value::as_str);
        let thread = text("id")?;
        let cwd = PathBuf::from(text("cwd")?);
        let begun = item::line_time(&first)?;
        let opened = text("timestamp").and_then(item::parse_time);
        // A subagent belongs to the conversation that started it. A thread LEMON drives is known
        // from its start.
        let subagent = crate::session::codex::is_subagent(meta);
        let named = path
            .file_stem()
            .is_some_and(|name| name.to_string_lossy().ends_with(&format!("-{thread}")));
        (first.get("type").and_then(Value::as_str) == Some("session_meta")
            && named
            && !subagent
            && text("originator") != Some("lemonade")
            && begun >= connected
            && cwd.is_absolute())
        .then(|| Rollout::Unknown {
            thread: thread.to_owned(),
            root: crate::journal::resolve(&cwd).root,
            cwd,
            opened: opened.unwrap_or(begun).min(begun),
            begun,
        })
    };
    Some(unknown().unwrap_or(Rollout::Passed))
}

/// Whether the person has written something in a rollout.
fn has_prompt(path: &Path) -> bool {
    let Ok(pass) = tail::read(path, &mut Position::default()) else {
        return false;
    };
    let mut reader = Reader::Codex(Box::new(codex::Reader::new()));
    let (items, _) = map_lines(&mut reader, &pass.lines, 0, &mut BTreeMap::new());
    items.iter().any(|item| {
        matches!(item, Item::Facts { facts, .. }
            if facts.iter().any(|fact| matches!(fact, Fact::Prompt { .. })))
    })
}

/// Finds the Codex sessions that only their rollouts tell (section 11.3): the hooks are not trusted
/// and the session is not in the daemon. While Codex is connected, a rollout that began after Connect
/// in the folder of a workspace the journal knows becomes a session LEMON observes, once it holds the
/// person's first prompt. The files are read without the journal.
fn new_rollouts(
    shared: &Shared,
    root: &Path,
    env: &Env,
    rollouts: &mut BTreeMap<PathBuf, Rollout>,
    now: i64,
) {
    let Some(connected) = codex_connected(root, env) else {
        rollouts.clear();
        return;
    };
    let from = connected.max(now - RECENT_MS);
    let files = recent_rollouts(&env.codex_home.join("sessions"));
    let listed: HashSet<&PathBuf> = files.iter().map(|(path, _)| path).collect();
    rollouts.retain(|path, _| listed.contains(path));
    for (path, written) in &files {
        // What was written last before Connect did not begin after it.
        if *written >= from
            && !rollouts.contains_key(path)
            && let Some(rollout) = rollout_of(path, connected)
        {
            rollouts.insert(path.clone(), rollout);
        }
    }
    let ready = |rollout: &Rollout| matches!(rollout, Rollout::Unknown { begun, .. } if begun + LEAD_MS <= now);
    if !rollouts.values().any(ready) {
        return;
    }
    let mut found = Vec::new();
    let _ = shared.with(|j| {
        let Ok(roots) = roots(j) else { return Ok(()) };
        for (path, rollout) in rollouts.iter_mut().filter(|(_, r)| ready(r)) {
            let Rollout::Unknown { thread, root, .. } = rollout else {
                continue;
            };
            match knows_thread(j, thread) {
                Ok(true) => *rollout = Rollout::Passed,
                // Its workspace may be opened later.
                Ok(false) if roots.contains(root) => found.push(path.clone()),
                _ => {}
            }
        }
        Ok(())
    });
    found.retain(|path| has_prompt(path));
    if found.is_empty() {
        return;
    }
    let _ = shared.with(|j| {
        for path in &found {
            if let Some(Rollout::Unknown {
                thread,
                cwd,
                opened,
                begun,
                ..
            }) = rollouts.get(path)
                && matches!(knows_thread(j, thread), Ok(false))
                && observe(j, ("codex", thread), cwd, (*opened, *begun)).is_ok()
            {
                rollouts.insert(path.clone(), Rollout::Passed);
            }
        }
        Ok(())
    });
}

/// The roots of the workspaces the journal knows.
fn roots(j: &Journal) -> rusqlite::Result<HashSet<PathBuf>> {
    let mut stmt = j.db().prepare("SELECT root FROM workspaces")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|root| root.map(PathBuf::from)).collect()
}

/// Whether a channel told the journal of a Codex thread.
fn knows_thread(j: &Journal, thread: &str) -> rusqlite::Result<bool> {
    j.db().query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE actor='codex' AND agent_session=?1)",
        [thread],
        |r| r.get(0),
    )
}

/// Opens the session of a transcript: LEMON reads it and neither drives it nor is attached to it. It
/// started when the agent was `opened`, and it is as new as its first line (`begun`).
fn observe(
    j: &mut Journal,
    (actor, agent): (&str, &str),
    cwd: &Path,
    (opened, begun): (i64, i64),
) -> ApiResult<i64> {
    let id = j.driven_create(&DrivenSession {
        cwd,
        actor,
        agent_session: Some(agent),
        title: String::new(),
        model: None,
        process: Value::Null,
        run: None,
        at: opened,
    })?;
    j.transact(|c| {
        c.execute(
            "UPDATE sessions SET origin='transcript', control='observed', process=NULL,
               updated=MAX(updated, ?2) WHERE id=?1",
            params![id, begun],
        )?;
        c.execute(
            "UPDATE session_channels SET channel='transcript' WHERE session=?1 AND channel='driven'",
            [id],
        )?;
        Ok(id)
    })
    .map_err(internal)
}

/// Reads the transcript of `session` at `path` from now on, from where it was read to.
fn follow(j: &mut Journal, state: &mut State, path: PathBuf, new: Followed<'_>, due: Instant) {
    let Some(reader) = Reader::of(new.actor) else {
        return;
    };
    let tool = tool_of(new.actor);
    let _ = j.transact(|c| {
        c.execute(
            "INSERT OR IGNORE INTO transcripts(path, session, tool, offset, head, lines, updated)
             VALUES (?1, ?2, ?3, 0, NULL, 0, ?4)",
            params![path.to_string_lossy(), new.session, tool, now_ms()],
        )?;
        Ok(())
    });
    let from = stored(j.db(), &path, new.session).unwrap_or_default();
    let subagents = Subagents::of(&path);
    state.tracked.insert(
        path,
        Tracker {
            tool,
            session: new.session,
            file: File::new(reader, from),
            subagents,
            updated: new.updated,
            active: new.active,
            next: due,
        },
    );
}

/// The session of a transcript `follow` takes up.
struct Followed<'a> {
    session: i64,
    actor: &'a str,
    updated: i64,
    active: bool,
}

impl Inner {
    /// Registers the transcripts of agent sessions that have none, each due at `due`, and refreshes
    /// which sessions are active (sections 11.1 and 11.2 to 11.4: the place of each tool's file);
    /// with `since` only for the sessions that changed after that sequence number. A transcript an
    /// import reads now is left to it, and one a host left in the middle of its import is read on.
    fn discover(
        &self,
        j: &mut Journal,
        env: &Env,
        state: &mut State,
        due: Instant,
        since: Option<i64>,
    ) {
        let now = now_ms();
        let Ok(current) = j
            .db()
            .query_row("SELECT value FROM meta WHERE key='seq'", [], |r| {
                r.get::<_, i64>(0)
            })
        else {
            return;
        };
        if since == Some(current) {
            return;
        }
        state.seen = current;
        // An emptied project takes its sessions with it (docs/desktop.md section 14.4): the file of one
        // is read again from its first line for the session that comes after it.
        state.tracked.retain(|_, tracker| {
            j.db()
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1)")
                .and_then(|mut stmt| stmt.query_row([tracker.session], |r| r.get(0)))
                .unwrap_or(true)
        });
        for left in filling::open(j.db()).unwrap_or_default() {
            if self.is_importing(&left.path) || state.tracked.contains_key(&left.path) {
                continue;
            }
            if !left.path.is_file() {
                let _ = j.transact(|c| filling::done(c, left.session));
                continue;
            }
            let new = Followed {
                session: left.session,
                actor: &left.actor,
                updated: now,
                active: true,
            };
            follow(j, state, left.path, new, due);
        }
        let rows: Vec<(i64, String, String, String, i64)> = {
            let Ok(mut stmt) = j.db().prepare(
                "SELECT id, actor, agent_session, state, updated FROM sessions
                 WHERE actor IN ('claude-code','codex','cursor') AND agent_session IS NOT NULL
                   AND updated > ?1 AND seq > ?2 ORDER BY updated DESC LIMIT 500",
            ) else {
                return;
            };
            stmt.query_map([now - RECENT_MS, since.unwrap_or(-1)], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default()
        };
        let tracked_sessions: HashSet<i64> = state.tracked.values().map(|t| t.session).collect();
        for (session, actor, agent, session_state, updated) in rows {
            let active = matches!(session_state.as_str(), "running" | "idle" | "paused");
            if tracked_sessions.contains(&session) {
                for tracker in state.tracked.values_mut().filter(|t| t.session == session) {
                    // An ended session that goes on is read now, not at the end of its slow turn.
                    if active && !tracker.active {
                        tracker.next = due;
                    }
                    tracker.active = active;
                    tracker.updated = updated;
                }
                continue;
            }
            let Ok(brief) = j.session_brief(session) else {
                continue;
            };
            let Some(path) = import::find(env, &actor, &agent, &brief.cwd, &brief.root, updated)
            else {
                continue;
            };
            if state.tracked.contains_key(&path) || self.is_importing(&path) {
                continue;
            }
            let new = Followed {
                session,
                actor: &actor,
                updated,
                active,
            };
            follow(j, state, path, new, due);
        }
    }
}

/// Reads and stores what one session gained: the lines of its transcript, then those of its
/// sub-agents, told together in the order they were written.
fn read_one(
    shared: &Shared,
    path: &Path,
    t: &mut Tracker,
    unknown: &mut BTreeMap<String, u64>,
    ctx: &Context,
    stamp: Option<Stamp>,
    (now, force): (Instant, bool),
) {
    let Some(stamp) = stamp else {
        return;
    };
    let mut gained: Vec<(Option<PathBuf>, Gained)> = Vec::new();
    match t.file.read(path, stamp, !t.active, unknown) {
        Some(own) => gained.push((None, own)),
        None if t.file.stamp != Some(stamp) => return,
        None => {}
    }
    // What a sub-agent did belongs to a turn that the session's own lines begin: they come first,
    // to the end of the file. The files of all sub-agents together share the limit of one pass
    // (section 11.1).
    let mut left = tail::MAX_PASS;
    let mut whole = gained.iter().all(|(_, own)| !own.more);
    if whole {
        t.look(shared, path, now);
    }
    if whole && !t.subagents.files.is_empty() {
        let due: Vec<PathBuf> = t
            .subagents
            .files
            .iter()
            .filter(|(_, (_, next))| force || *next <= now)
            .map(|(path, _)| path.clone())
            .collect();
        let mut stamps = tail::stamps(&due);
        for sub in due {
            let stamp = stamps.remove(&sub).unwrap_or_else(|| tail::stamp(&sub));
            let Some(stamp) = stamp else {
                // It was taken away: the session waits for no line of it.
                t.subagents.files.remove(&sub);
                continue;
            };
            if left == 0 {
                break;
            }
            let Some((file, next)) = t.subagents.files.get_mut(&sub) else {
                continue;
            };
            let quiet = stamp
                .modified
                .and_then(|at| at.elapsed().ok())
                .is_some_and(|since| since > QUIET);
            *next = now + if quiet { QUIET_EVERY } else { Duration::ZERO };
            let from = file.position.offset;
            if let Some(more) = file.read(&sub, stamp, !t.active, unknown) {
                left = left.saturating_sub(file.position.offset.saturating_sub(from));
                if more.more {
                    *next = now;
                }
                gained.push((Some(sub), more));
            }
        }
    }
    if gained.is_empty() {
        return;
    }
    let read =
        |path: &Option<PathBuf>| gained.iter().any(|(of, gained)| of == path && !gained.more);
    whole &= t
        .subagents
        .files
        .iter()
        .all(|(path, (file, _))| file.stamp.is_some() || read(&Some(path.clone())));
    let items = subagents::in_order(
        gained
            .iter_mut()
            .map(|(_, gained)| (std::mem::take(&mut gained.items), gained.given))
            .collect(),
    );
    let session = t.session;
    let of = (session, t.tool);
    let stored = apply::store(shared, session, items, ctx, |j| {
        j.transact(|c| {
            let mut unread = false;
            for (sub, gained) in &gained {
                let (path, file) = match sub {
                    None => (path, &t.file),
                    Some(sub) => (sub.as_path(), &t.subagents.files[sub].0),
                };
                unread |= keep(c, path, of, file, &gained.before)?;
            }
            if unread {
                // The session's record says how many lines were not read (section 22.2).
                touch_session(c, session)?;
            }
            // The rest of an import that ended with its host.
            Ok(whole && filling::done(c, session)?)
        })
        .map_err(internal)
    });
    for (sub, gained) in gained {
        let file = match &sub {
            None => &mut t.file,
            Some(sub) => match t.subagents.files.get_mut(sub) {
                Some((file, _)) => file,
                None => continue,
            },
        };
        match &stored {
            // More complete lines wait: the next pass takes them without a new stat.
            Ok(_) => file.stamp = (!gained.more).then_some(gained.stamp),
            Err(_) => file.back(gained.before),
        }
    }
    if let Ok(imported) = stored {
        t.active &= !imported;
    }
}

/// Gives a session a new sequence number, so that a client reads its record again.
pub(crate) fn touch_session(c: &rusqlite::Connection, session: i64) -> anyhow::Result<()> {
    let seq: i64 = c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?;
    c.execute(
        "UPDATE sessions SET seq=?2 WHERE id=?1",
        params![session, seq],
    )?;
    Ok(())
}

/// Whether an unknown line of this name holds something of the conversation: a line that is not
/// JSON, a message of a role or with a part this host does not know. The other kinds are the
/// tools' own bookkeeping.
fn hides(name: &str) -> bool {
    name == "invalid" || name.starts_with("content/") || name.starts_with("role/")
}

/// Maps the lines of a pass; lines that are not JSON are counted as `invalid`. Also returns how
/// many lines hold something of the conversation that was not read (`hides`).
pub(crate) fn map_lines(
    reader: &mut Reader,
    lines: &[(i64, String)],
    fallback: i64,
    unknown: &mut BTreeMap<String, u64>,
) -> (Vec<Item>, i64) {
    let mut items = Vec::new();
    let mut hidden = 0;
    for (number, text) in lines {
        let value = serde_json::from_str::<Value>(text).ok();
        let line = (*number, value.as_ref());
        hidden += i64::from(map_line(reader, line, fallback, &mut items, unknown));
    }
    (items, hidden)
}

/// Adds what one line says to `items`; `None` is a line that is not JSON. Returns whether it holds
/// something of the conversation that was not read.
fn map_line(
    reader: &mut Reader,
    (number, line): (i64, Option<&Value>),
    fallback: i64,
    items: &mut Vec<Item>,
    unknown: &mut BTreeMap<String, u64>,
) -> bool {
    let mut names = Vec::new();
    match line {
        Some(line) => items.extend(reader.line(line, number, fallback)),
        None => names.push("invalid".to_owned()),
    }
    names.extend(reader.take_unknown());
    let hidden = names.iter().any(|name| hides(name));
    for name in names {
        *unknown.entry(name).or_default() += 1;
    }
    hidden
}

/// The login's billing from the tools' own commands (section 17.2), read at most every six hours
/// on a thread of its own: neither command calls a model.
fn probe_billing(billing: &Arc<Mutex<Billing>>) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    {
        let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
        if last.is_some_and(|at| at.elapsed() < Duration::from_secs(6 * 3600)) {
            return;
        }
        *last = Some(Instant::now());
    }
    let billing = Arc::clone(billing);
    std::thread::spawn(move || {
        let run = |program: &str, args: &[&str]| -> Option<String> {
            let mut child = crate::background::asked(program)
                .args(args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .ok()?;
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                match child.try_wait().ok()? {
                    Some(_) => break,
                    None if Instant::now() > deadline => {
                        let _ = child.kill();
                        return None;
                    }
                    None => std::thread::sleep(Duration::from_millis(50)),
                }
            }
            let out = child.wait_with_output().ok()?;
            Some(format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            ))
        };
        let claude = run("claude", &["auth", "status", "--json"])
            .and_then(|t| crate::usage::claude::billing_of_auth_status(&t));
        let codex = run("codex", &["login", "status"])
            .and_then(|t| crate::usage::codex::billing_of_login_status(&t));
        let mut stored = billing.lock().unwrap_or_else(PoisonError::into_inner);
        stored.claude = claude.or(stored.claude);
        stored.codex = codex.or(stored.codex);
    });
}

/// Whether the host of `root` takes anything of this conversation (docs/desktop.md section 6.8): that
/// of a window only one that called LEMON.
pub(crate) fn follows(root: &Path, agent: &str, conversation: &str) -> bool {
    of_root(root).is_none_or(|of| {
        let app = of.inner.app.get();
        app.is_none_or(|app| app.follows(root, agent, conversation))
    })
}

/// The host's own tick: called by the spool pass every 250 ms (docs/extension.md section 11.1).
pub fn tick(shared: &Shared) {
    let found = {
        let mut registry = REGISTRY.lock().unwrap_or_else(PoisonError::into_inner);
        registry.retain(|(_, weak)| weak.strong_count() > 0);
        registry
            .iter()
            .rev()
            .find(|(root, _)| root == shared.root())
            .and_then(|(_, inner)| inner.upgrade())
    };
    if let Some(inner) = found {
        inner.pass(shared, false);
    }
}

/// Reads what the called conversations gained, once each, before a scan says whose a change is: a
/// host that stood still finds its scans due and has not read what the agents did meanwhile. False
/// when their own thread reads them at this moment, or when a long one has more.
pub(crate) fn read_called(shared: &Shared) -> bool {
    let inner = {
        let registry = REGISTRY.lock().unwrap_or_else(PoisonError::into_inner);
        let mut all = registry.iter().rev();
        all.find(|(root, _)| root == shared.root())
            .and_then(|(_, inner)| inner.upgrade())
    };
    inner.is_none_or(|inner| !inner.called_only() || called::read_once(&inner, shared))
}

/// The params of each method (docs/extension.md section 22.1).
fn params_of(method: &str) -> &'static [&'static str] {
    match method {
        "transcript.import" => &["workspace", "path", "change"],
        "transcript.list" => &["workspace", "tool"],
        "transcript.status" => &[],
        _ => &[],
    }
}

/// Answers one method of this module.
pub fn call_method(
    transcript: &Transcripts,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    match method {
        "transcript.status" => call(params, |_: crate::api::NoParams| {
            Ok(status(transcript, journal))
        }),
        "transcript.list" => call(params, |p: import::ListParams| {
            import::list(journal, &transcript.inner.env, &p)
        }),
        "transcript.import" => call(params, |p: import::ImportParams| {
            import::import(transcript, journal, &transcript.inner.env, &p, now)
        }),
        _ => unsupported_method(method, params, params_of(method)),
    }
}

fn status(transcript: &Transcripts, journal: &Shared) -> Value {
    let state = transcript.inner.lock();
    let list: Vec<Value> = state
        .tracked
        .iter()
        .flat_map(|(path, t)| {
            let subagents = t.subagents.files.iter();
            std::iter::once((path, &t.file))
                .chain(subagents.map(|(path, (file, _))| (path, file)))
                .map(|(path, file)| {
                    json!({
                        "path": path.to_string_lossy(), "session": t.session, "tool": t.tool,
                        "lines": file.position.lines, "updated": t.updated,
                        "skipped": file.position.skipped, "hidden": file.hidden,
                    })
                })
                .collect::<Vec<_>>()
        })
        .chain(state.shown.values().flatten().cloned())
        .collect();
    let _ = journal;
    json!({
        "transcripts": list,
        "unknown": state.unknown,
        "daemon": state.attach.state().as_str(),
    })
}
