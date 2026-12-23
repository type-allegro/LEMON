//! What still waits for the person, and how it ends when nobody waits any more
//! (docs/extension.md sections 8.6 and 10.3).
//!
//! An approval and a question are each asked by a call an agent holds open. That call can end
//! without an answer: the agent cancels it, its MCP server ends, its turn ends, or the process of
//! its session does. The request then reaches nobody, so it leaves the card, the counts and the
//! notification, and a decision that comes later is refused with what happened.
//!
//! A call that is held is told from one that is over by what is certain:
//! - the MCP server cancels its own calls in the host (`withdraw`), at a cancellation and when its
//!   input ends;
//! - a server that was killed is a process that is gone: `request_calls` keeps its ID and start
//!   time from the call, and `sweep` looks once a second;
//! - the end of a turn names the calls that ended with it (`end_calls`). For the others of the
//!   session it only asks: a request whose server still holds `approval.wait` or `question.wait`
//!   belongs to a subagent or a background task and stays; one nobody has waited on for `GRACE`
//!   is left over (`turn_ended`).
//!
//! Every end is one `UPDATE … WHERE state='pending'` under the journal's lock, the same as a
//! decision's, so of a decision and a cancellation exactly one applies.
use super::{Approval, record};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    journal::{Shared, internal},
    mcp::{link::Proc, process},
    steps::rules::Reply,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

/// A request without a waiting call for this long is not held: a server asks again within
/// milliseconds of each answer, also while the machine is busy.
pub const GRACE: Duration = Duration::from_secs(5);
/// Two start times this close are the same process: Linux derives a start time from the boot
/// time, which moves with the clock.
const SAME_START_MS: i64 = 5000;
/// A session without events for this long counts as ended (section 3.1).
const ENDED_AFTER_MS: i64 = 6 * 3_600_000;

/// Why a request ended without an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// The agent cancelled the call, or its MCP server is gone.
    Withdrawn,
    /// The turn that asked it ended.
    Turn,
    /// Another client of the agent answered it.
    Elsewhere,
    /// The session, or its process, ended.
    Session,
    /// The call that asked has a result, and nobody answered.
    Call,
}

impl Why {
    fn as_str(self) -> &'static str {
        match self {
            Why::Withdrawn => "withdrawn",
            Why::Turn => "turn",
            Why::Elsewhere => "elsewhere",
            Why::Session => "session",
            Why::Call => "call",
        }
    }

    /// The state the request gets: `expired` with its session or with the result of its call,
    /// else `cancelled`.
    pub fn state(self) -> &'static str {
        if matches!(self, Why::Session | Why::Call) {
            "expired"
        } else {
            "cancelled"
        }
    }
}

/// What asked: the tool call of the agent, and the MCP server that holds it.
#[derive(Debug, Clone, Default)]
pub struct Caller<'a> {
    pub call: Option<&'a str>,
    pub server: Option<Proc>,
    /// Whether the session is only a guess: no clue named it (rules 4 and 5 of section 10.5).
    pub guessed: bool,
}

impl<'a> Caller<'a> {
    pub fn new(call: Option<&'a str>, server: Option<Proc>, how: &str) -> Caller<'a> {
        Caller {
            call,
            server,
            guessed: ["only-running", "unlinked"].contains(&how),
        }
    }
}

pub(crate) fn table(c: &Connection) -> Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS request_calls(
           id TEXT PRIMARY KEY, session INTEGER NOT NULL, call TEXT, pid INTEGER, start INTEGER,
           open INTEGER NOT NULL DEFAULT 0, over INTEGER, stopped INTEGER NOT NULL DEFAULT 0,
           codex INTEGER NOT NULL DEFAULT 0, guessed INTEGER NOT NULL DEFAULT 0, why TEXT) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS questions_pending ON questions(session) WHERE state='pending';",
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------- held calls

#[derive(Debug, Clone, Copy)]
struct Activity {
    waiting: usize,
    last: Instant,
}

/// The waiting calls of one host, and the counter that wakes them: whoever changes an approval
/// calls `changed`, and a waiter reads the rows again.
pub struct Waits {
    started: Instant,
    calls: Mutex<HashMap<String, Activity>>,
    generation: Mutex<u64>,
    wake: Condvar,
    /// Whether `request_calls` is known to exist.
    ready: AtomicBool,
    /// Hears of every change as well (`on_change`).
    listener: Mutex<Option<Box<dyn Fn() + Send>>>,
}

/// The hosts of this process by root: tests run several.
static HOSTS: Mutex<Vec<(PathBuf, Arc<Waits>)>> = Mutex::new(Vec::new());

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The waiting calls of the host of `root`.
pub fn of(root: &Path) -> Arc<Waits> {
    let mut hosts = lock(&HOSTS);
    if let Some((_, found)) = hosts.iter().find(|(r, _)| r == root) {
        return Arc::clone(found);
    }
    let waits = Arc::new(Waits {
        started: Instant::now(),
        calls: Mutex::new(HashMap::new()),
        generation: Mutex::new(0),
        wake: Condvar::new(),
        ready: AtomicBool::new(false),
        listener: Mutex::new(None),
    });
    hosts.push((root.to_path_buf(), Arc::clone(&waits)));
    waits
}

/// A call that waits for `ids`, until it is dropped.
pub struct Held {
    waits: Arc<Waits>,
    ids: Vec<String>,
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut calls = lock(&self.waits.calls);
        for id in &self.ids {
            if let Some(activity) = calls.get_mut(id) {
                activity.waiting = activity.waiting.saturating_sub(1);
                activity.last = Instant::now();
            }
        }
    }
}

/// Is a request held by a call?
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Holding {
    Yes,
    /// Not now, and too short a time ago to say.
    Unsure,
    No,
}

impl Waits {
    /// Wakes every holder of `approval.wait`: a request was stored, answered or ended.
    pub fn changed(&self) {
        *lock(&self.generation) += 1;
        self.wake.notify_all();
        if let Some(heard) = lock(&self.listener).as_ref() {
            heard();
        }
    }

    /// Calls `heard` at every `changed`, whoever holds the journal then: it must not wait.
    pub(super) fn on_change(&self, heard: impl Fn() + Send + 'static) {
        *lock(&self.listener) = Some(Box::new(heard));
    }

    /// The generation to give to `wait_change`, read before the rows.
    pub fn generation(&self) -> u64 {
        *lock(&self.generation)
    }

    /// Waits until something changed since `seen`, at most `limit`.
    pub fn wait_change(&self, seen: u64, limit: Duration) {
        let guard = lock(&self.generation);
        let _ = self
            .wake
            .wait_timeout_while(guard, limit, |g| *g == seen)
            .unwrap_or_else(PoisonError::into_inner);
    }

    /// Holds `ids` for one waiting call.
    pub fn hold(self: &Arc<Self>, ids: &[String]) -> Held {
        let mut calls = lock(&self.calls);
        for id in ids {
            calls
                .entry(id.clone())
                .or_insert(Activity {
                    waiting: 0,
                    last: Instant::now(),
                })
                .waiting += 1;
        }
        Held {
            waits: Arc::clone(self),
            ids: ids.to_vec(),
        }
    }

    /// A request was stored: its call waits a moment later.
    fn asked(&self, id: &str) {
        lock(&self.calls).entry(id.to_owned()).or_insert(Activity {
            waiting: 0,
            last: Instant::now(),
        });
    }

    /// Drops the calls that ended long enough ago to say nothing more: `holding` answers the
    /// same for an ID it does not know.
    fn prune(&self) {
        if self.started.elapsed() > GRACE {
            lock(&self.calls).retain(|_, call| call.waiting > 0 || call.last.elapsed() < GRACE);
        }
    }

    fn holding(&self, id: &str) -> Holding {
        let silent = match lock(&self.calls).get(id) {
            Some(activity) if activity.waiting > 0 => return Holding::Yes,
            Some(activity) => activity.last.elapsed(),
            // Asked before this host started: its server waits again soon after the start.
            None => self.started.elapsed(),
        };
        if silent < GRACE {
            Holding::Unsure
        } else {
            Holding::No
        }
    }
}

// ---------------------------------------------------------------------------- the record

/// Remembers who asked `id`. A server the host cannot see (another namespace, no permission) is
/// left out: its absence would say nothing.
pub fn asked(
    c: &Connection,
    root: &Path,
    id: &str,
    session: i64,
    caller: &Caller<'_>,
) -> Result<()> {
    table(c)?;
    let server = caller.server.filter(|server| alive(*server));
    c.execute(
        "INSERT OR REPLACE INTO request_calls(id, session, call, pid, start, guessed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            session,
            caller.call,
            server.map(|s| s.pid),
            server.map(|s| s.start),
            caller.guessed
        ],
    )?;
    of(root).asked(id);
    Ok(())
}

/// `request_calls.codex` of a question whose answer Codex marked as a secret; any other question of
/// Codex has 1.
const CODEX_SECRET: i64 = 2;

/// Remembers that the question `id` stands for a Codex server request, and whether its answer is a
/// `secret`.
pub(crate) fn asked_by_codex(c: &Connection, id: &str, session: i64, secret: bool) -> Result<()> {
    table(c)?;
    c.execute(
        "INSERT OR REPLACE INTO request_calls(id, session, codex) VALUES (?1, ?2, ?3)",
        params![id, session, if secret { CODEX_SECRET } else { 1 }],
    )?;
    Ok(())
}

/// The call of a question was answered `timeout`: nothing waits for the question any more. It
/// stays open on purpose, because `get_decisions` hands its answer over (section 10.3), unless
/// the person stopped the turn that asked it. Returns whether it stays open.
pub fn leave_open(journal: &Shared, id: &str, at: i64) -> ApiResult<bool> {
    let (open, ended) = journal.with(|j| {
        j.transact(|c| {
            table(c)?;
            let stopped: Option<bool> = c
                .query_row(
                    "SELECT r.stopped FROM request_calls r JOIN questions q ON q.id=r.id
                     WHERE r.id=?1 AND q.state='pending'",
                    [id],
                    |r| r.get(0),
                )
                .optional()?;
            match stopped {
                None => Ok((false, false)),
                Some(true) => Ok((false, end_question(c, id, Why::Turn, at)?)),
                Some(false) => {
                    c.execute("UPDATE request_calls SET open=1 WHERE id=?1", [id])?;
                    Ok((true, false))
                }
            }
        })
        .map_err(internal)
    })?;
    if ended {
        settled(journal.root(), &[id.to_owned()]);
    } else if open {
        // The agent works on: its session waits no more (`waiting`).
        of(journal.root()).changed();
    }
    Ok(open)
}

/// Whether the process still runs. A process that ended stays visible while a handle or its
/// parent holds it, so its exit is asked, not only its presence.
fn alive(server: Proc) -> bool {
    let Ok(pid) = u32::try_from(server.pid) else {
        return false;
    };
    process::info(pid).is_some_and(|(_, start, _)| (start - server.start).abs() <= SAME_START_MS)
        && !exited(pid)
}

#[cfg(windows)]
fn exited(pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, STILL_ACTIVE},
        System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    // SAFETY: the handle is checked before it is used and closed once; `code` outlives the call.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return true;
        }
        let mut code = 0u32;
        let read = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        read != 0 && code != STILL_ACTIVE as u32
    }
}

#[cfg(target_os = "linux")]
fn exited(pid: u32) -> bool {
    // The state follows the name, which sits in parentheses and may hold any character.
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
        stat.rfind(')')
            .and_then(|at| stat[at + 1..].split_whitespace().next())
            .is_some_and(|state| matches!(state, "Z" | "X"))
    })
}

#[cfg(not(any(windows, target_os = "linux")))]
fn exited(_pid: u32) -> bool {
    false
}

// ---------------------------------------------------------------------------- ending

/// The session's record moves with its question, so that every window reads its card again.
fn touch(c: &Connection, session: i64) -> Result<()> {
    let seq = record::next_seq(c)?;
    c.execute(
        "UPDATE sessions SET seq=?2 WHERE id=?1",
        params![session, seq],
    )?;
    Ok(())
}

fn keep_why(c: &Connection, id: &str, session: i64, why: Why) -> Result<()> {
    table(c)?;
    c.execute(
        "INSERT INTO request_calls(id, session, why) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET why=excluded.why",
        params![id, session, why.as_str()],
    )?;
    Ok(())
}

/// Ends the pending approval `id` with its timeline event. Returns whether it was pending.
pub(crate) fn end_approval(c: &Connection, id: &str, why: Why, at: i64) -> Result<bool> {
    if !record::end(c, id, why.state(), at)? {
        return Ok(false);
    }
    let Some(approval) = record::load(c, id)? else {
        return Ok(false);
    };
    keep_why(c, id, approval.session, why)?;
    record::call_moved(c, id)?;
    let title = approval.title.text.clone();
    let summary = match why {
        Why::Session | Why::Call => crate::coded!(
            "approval.event.expired",
            json!({ "title": title }),
            format!("Expired: {title}")
        ),
        Why::Elsewhere => crate::coded!(
            "approval.event.cancelled",
            json!({ "title": title }),
            format!("Answered or closed in Codex: {title}")
        ),
        Why::Withdrawn | Why::Turn => crate::coded!(
            "approval.event.withdrawn",
            json!({ "title": title }),
            format!("Withdrawn: {title}")
        ),
    };
    let call = record::call_of(c, id)?;
    record::event(
        c,
        &approval,
        why.state(),
        &summary,
        &approval.tool,
        call.as_deref(),
        at,
    )?;
    Ok(true)
}

/// The timeline event of a question the person answered, or left to the agent (section 10.3): what
/// was asked and what they answered, whole; the rules make the fact of it (section 9.4). An option
/// is said by its label, which is what the person read.
pub(crate) fn question_answered(
    c: &Connection,
    workspace: &str,
    question: &crate::question::Question,
    at: i64,
) -> Result<()> {
    table(c)?;
    let codex: Option<i64> = c
        .query_row(
            "SELECT codex FROM request_calls WHERE id=?1",
            [&question.id],
            |r| r.get(0),
        )
        .optional()?;
    let label = question
        .option
        .and_then(|i| usize::try_from(i).ok())
        .and_then(|i| question.options.get(i))
        .map(|choice| choice.label.as_str());
    let reply = if question.state != "answered" {
        Reply::LeftToAgent
    } else if codex == Some(CODEX_SECRET) {
        Reply::Secret
    } else {
        Reply::Words(label.or(question.answer.as_deref()).unwrap_or(""))
    };
    let subject = record::Subject {
        workspace,
        session: question.session,
        episode: question.episode,
        id: &question.id,
        decision: None,
        reply: Some((&question.question, reply)),
    };
    let summary = reply.said(&question.question);
    record::event_of(c, &subject, "decided", &summary, "person", None, at)?;
    Ok(())
}

/// Ends the pending question `id` with its timeline event. Returns whether it was pending.
pub(crate) fn end_question(c: &Connection, id: &str, why: Why, at: i64) -> Result<bool> {
    if !crate::question::close(c, id, why.state(), at)? {
        return Ok(false);
    }
    let Some(question) = crate::question::load(c, id)? else {
        return Ok(false);
    };
    keep_why(c, id, question.session, why)?;
    let text: String = question
        .question
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect();
    let summary = match why {
        Why::Session | Why::Call => crate::coded!(
            "approval.event.questionExpired",
            json!({ "question": text }),
            format!("Question expired: {text}")
        ),
        Why::Elsewhere => crate::coded!(
            "approval.event.questionElsewhere",
            json!({ "question": text }),
            format!("Question answered or closed in Codex: {text}")
        ),
        Why::Withdrawn | Why::Turn => crate::coded!(
            "approval.event.questionWithdrawn",
            json!({ "question": text }),
            format!("Question withdrawn: {text}")
        ),
    };
    let place: Option<(String, String)> = c
        .query_row(
            "SELECT q.workspace, s.actor FROM questions q JOIN sessions s ON s.id=q.session
             WHERE q.id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((workspace, actor)) = place {
        record::event_of(
            c,
            &record::Subject {
                workspace: &workspace,
                session: question.session,
                episode: question.episode,
                id,
                decision: None,
                reply: None,
            },
            why.state(),
            &summary,
            &actor,
            None,
            at,
        )?;
    }
    touch(c, question.session)?;
    Ok(true)
}

/// Ends an approval or a question by its ID.
pub(crate) fn end_any(c: &Connection, id: &str, why: Why, at: i64) -> Result<bool> {
    if id.starts_with("a-") {
        end_approval(c, id, why, at)
    } else {
        end_question(c, id, why, at)
    }
}

/// The agent gave the request up: its call was cancelled. Returns whether it was pending; a
/// request the person answered first keeps the answer.
pub fn withdraw(journal: &Shared, id: &str, at: i64) -> ApiResult<bool> {
    let ended = journal.with(|j| {
        j.transact(|c| end_any(c, id, Why::Withdrawn, at))
            .map_err(internal)
    })?;
    settled(journal.root(), ended.then(|| id.to_owned()).as_slice());
    Ok(ended)
}

/// The sessions that wait for the person, by the one rule of section 7.1: an approval or a question
/// of theirs is pending. A question whose call is over stays open and holds nobody
/// (`leave_open`).
pub(super) fn waiting(c: &Connection) -> Result<HashSet<i64>> {
    table(c)?;
    let mut stmt = c.prepare_cached(
        "SELECT session FROM approvals WHERE state='pending'
         UNION
         SELECT q.session FROM questions q LEFT JOIN request_calls r ON r.id=q.id
         WHERE q.state='pending' AND COALESCE(r.open, 0)=0",
    )?;
    let sessions = stmt.query_map([], |r| r.get(0))?;
    Ok(sessions.collect::<rusqlite::Result<_>>()?)
}

/// Wakes who waits for the requests `ids`, which ended.
pub(crate) fn settled(root: &Path, ids: &[String]) {
    if !ids.is_empty() {
        of(root).changed();
        crate::question::changed();
    }
}

/// The pending requests of a session that an MCP call asked until `at`, with the tool call of
/// each. A Codex server request is not one: its turn names it (`Bridge::turn_ended`).
fn asked_by_calls(c: &Connection, session: i64, at: i64) -> Result<Vec<(String, Option<String>)>> {
    table(c)?;
    let mut stmt = c.prepare_cached(
        "SELECT a.id, a.call FROM approvals a
         WHERE a.state='pending' AND a.session=?1 AND a.requested<=?2
           AND (a.link IS NULL OR json_extract(a.link, '$.codex') IS NULL)
         UNION ALL
         SELECT q.id, r.call FROM questions q JOIN request_calls r ON r.id=q.id
         WHERE q.state='pending' AND q.session=?1 AND q.asked<=?2 AND r.open=0 AND r.codex=0",
    )?;
    let rows = stmt.query_map([session, at], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The agent says that a turn of `session` ended (its stop hook). A request whose server still
/// waits belongs to a subagent or a background task and stays; one nobody waits for is left over
/// and ends as soon as that is certain (`sweep`). After a turn the person `stopped` in the agent,
/// a request that is still held ends when its call does, and is not left open (`leave_open`).
pub fn turn_ended(c: &Connection, session: i64, stopped: bool, at: i64) -> Result<()> {
    for (id, _) in asked_by_calls(c, session, at)? {
        c.execute(
            "INSERT INTO request_calls(id, session, over, stopped) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET over=excluded.over, stopped=excluded.stopped",
            params![id, session, at, stopped],
        )?;
    }
    Ok(())
}

/// Ends the requests of `session` whose tool calls ended unanswered with their turn: `calls` are
/// the agent's tool call IDs, `questions` the texts of the `ask_decision` calls of an agent that
/// gives them no ID (Codex).
pub(crate) fn end_calls(
    c: &Connection,
    session: i64,
    calls: &[String],
    questions: &[String],
    at: i64,
) -> Result<Vec<String>> {
    let mut ended = Vec::new();
    for (id, call) in asked_by_calls(c, session, at)? {
        let named = call.is_some_and(|call| calls.contains(&call));
        let asked = !named
            && !questions.is_empty()
            && crate::question::load(c, &id)?.is_some_and(|q| questions.contains(&q.question));
        if (named || asked) && end_any(c, &id, Why::Turn, at)? {
            ended.push(id);
        }
    }
    Ok(ended)
}

/// Ends the approval that the tool call `call` of `session` still waits for: the call has its
/// result, so a decision would reach nobody. LEMON was away when it was asked for one, and the
/// agent heard so (section 8.6).
pub(crate) fn call_ended(c: &Connection, session: i64, call: &str, at: i64) -> Result<Vec<String>> {
    let ids: Vec<String> = {
        let mut stmt = c.prepare_cached(
            "SELECT id FROM approvals WHERE state='pending' AND session=?1 AND call=?2",
        )?;
        let rows = stmt.query_map(params![session, call], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut ended = Vec::new();
    for id in ids {
        if end_approval(c, &id, Why::Call, at)? {
            ended.push(id);
        }
    }
    Ok(ended)
}

/// Whether the request `id` is of another agent than the session's: the session was only guessed,
/// and the server that asked still runs. It ends with its own call or its own server.
fn of_another(c: &Connection, id: &str) -> Result<bool> {
    let server = c
        .prepare_cached(
            "SELECT pid, start FROM request_calls WHERE id=?1 AND guessed=1 AND open=0",
        )?
        .query_row([id], |r| {
            let (pid, start): (Option<i64>, Option<i64>) = (r.get(0)?, r.get(1)?);
            Ok(pid.zip(start))
        })
        .optional()?
        .flatten();
    Ok(server.is_some_and(|(pid, start)| alive(Proc { pid, start })))
}

/// Ends every pending request of a session whose process ended.
pub fn end_session(c: &Connection, session: i64, at: i64) -> Result<Vec<String>> {
    table(c)?;
    let ids: Vec<String> = {
        let mut stmt = c.prepare_cached(
            "SELECT id FROM approvals WHERE state='pending' AND session=?1
             UNION ALL SELECT id FROM questions WHERE state='pending' AND session=?1",
        )?;
        let rows = stmt.query_map([session], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut ended = Vec::new();
    for id in ids {
        if !of_another(c, &id)? && end_any(c, &id, Why::Session, at)? {
            ended.push(id);
        }
    }
    Ok(ended)
}

/// Ends what an earlier host left waiting that nothing can answer any more: every request of a
/// driven session, whose process ended with that host, and every Codex server request, which
/// lived on that host's connection. The shared daemon sends its requests again to the next one.
pub fn end_left_by_host(journal: &Shared, at: i64) -> ApiResult<()> {
    let ended = journal.with(|j| {
        j.transact(|c| {
            table(c)?;
            let sessions: Vec<i64> = {
                let mut stmt = c.prepare(
                    "SELECT DISTINCT s.id FROM sessions s
                     WHERE s.control='driven' AND s.process IS NOT NULL
                       AND json_extract(s.process, '$.state') NOT IN ('ended', 'failed', 'interrupted')
                       AND (EXISTS(SELECT 1 FROM approvals WHERE session=s.id AND state='pending')
                         OR EXISTS(SELECT 1 FROM questions WHERE session=s.id AND state='pending'))",
                )?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            let mut ended = Vec::new();
            for session in sessions {
                ended.extend(end_session(c, session, at)?);
            }
            let codex: Vec<String> = {
                let mut stmt = c.prepare(
                    "SELECT id FROM approvals
                     WHERE state='pending' AND json_extract(link, '$.codex') IS NOT NULL
                     UNION ALL
                     SELECT q.id FROM questions q JOIN request_calls r ON r.id=q.id
                     WHERE q.state='pending' AND r.codex<>0",
                )?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            for id in codex {
                if end_any(c, &id, Why::Withdrawn, at)? {
                    ended.push(id);
                }
            }
            Ok(ended)
        })
        .map_err(internal)
    })?;
    settled(journal.root(), &ended);
    Ok(())
}

/// What `sweep` found.
#[derive(Default)]
struct Found {
    end: Vec<(String, Why)>,
    /// Requests of a turn that ended which a call still holds: they are not of that turn.
    held: Vec<String>,
}

fn left_over(c: &Connection, waits: &Waits, at: i64) -> Result<Found> {
    let Found { mut end, mut held } = Found::default();
    {
        // The sessions that ended, by their record.
        let mut stmt = c.prepare_cached(
            "SELECT a.id FROM approvals a JOIN sessions s ON s.id=a.session
             WHERE a.state='pending' AND s.state='ended'
             UNION ALL
             SELECT q.id FROM questions q JOIN sessions s ON s.id=q.session
             WHERE q.state='pending' AND s.state='ended' LIMIT 1000",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for id in rows {
            let id = id?;
            if !of_another(c, &id)? {
                end.push((id, Why::Session));
            }
        }
    }
    struct Row {
        id: String,
        server: Option<Proc>,
        open: bool,
        over: bool,
        stopped: bool,
        updated: Option<i64>,
    }
    let rows: Vec<Row> = {
        let mut stmt = c.prepare_cached(
            "SELECT r.id, r.pid, r.start, r.open, r.over IS NOT NULL, r.stopped, s.updated
             FROM request_calls r JOIN approvals a ON a.id=r.id JOIN sessions s ON s.id=r.session
             WHERE a.state='pending'
             UNION ALL
             SELECT r.id, r.pid, r.start, r.open, r.over IS NOT NULL, r.stopped, s.updated
             FROM questions q JOIN request_calls r ON r.id=q.id JOIN sessions s ON s.id=r.session
             WHERE q.state='pending'",
        )?;
        let rows = stmt.query_map([], |r| {
            let (pid, start): (Option<i64>, Option<i64>) = (r.get(1)?, r.get(2)?);
            Ok(Row {
                id: r.get(0)?,
                server: pid.zip(start).map(|(pid, start)| Proc { pid, start }),
                open: r.get(3)?,
                over: r.get(4)?,
                stopped: r.get(5)?,
                updated: r.get(6)?,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for row in rows {
        if end.iter().any(|(known, _)| known == &row.id) {
            continue;
        }
        if row.open {
            // Nobody waits for it: it goes with its session, which may never say that it ended.
            if row
                .updated
                .is_some_and(|updated| at - updated > ENDED_AFTER_MS)
            {
                end.push((row.id, Why::Session));
            }
        } else if row.server.is_some_and(|server| !alive(server)) {
            end.push((row.id, Why::Withdrawn));
        } else if row.over {
            match waits.holding(&row.id) {
                Holding::Yes if !row.stopped => held.push(row.id),
                Holding::Yes | Holding::Unsure => {}
                Holding::No => end.push((row.id, Why::Turn)),
            }
        }
    }
    Ok(Found { end, held })
}

/// Ends what nobody waits for any more: the requests of ended sessions, of MCP servers that are
/// gone, and what a finished turn left over. Writes only when there is something. Returns the
/// requests it ended.
pub(crate) fn sweep(journal: &Shared, at: i64) -> ApiResult<Vec<String>> {
    let waits = of(journal.root());
    waits.prune();
    let ended = journal.with(|j| {
        if !waits.ready.swap(true, Ordering::SeqCst) {
            j.transact(table).map_err(|e| {
                waits.ready.store(false, Ordering::SeqCst);
                internal(e)
            })?;
        }
        let Found { end, held } = left_over(j.db(), &waits, at).map_err(internal)?;
        if end.is_empty() && held.is_empty() {
            return Ok(Vec::new());
        }
        j.transact(|c| {
            for id in &held {
                c.execute("UPDATE request_calls SET over=NULL WHERE id=?1", [id])?;
            }
            let mut ended = Vec::new();
            for (id, why) in &end {
                if end_any(c, id, *why, at)? {
                    ended.push(id.clone());
                }
            }
            Ok(ended)
        })
        .map_err(internal)
    })?;
    settled(journal.root(), &ended);
    Ok(ended)
}

// ---------------------------------------------------------------------------- the refusal

/// Why the request `id` ended without an answer in LEMON (`Why::as_str`), when that is known.
pub(crate) fn why_of(c: &Connection, id: &str) -> Option<String> {
    c.query_row("SELECT why FROM request_calls WHERE id=?1", [id], |r| {
        r.get(0)
    })
    .optional()
    .ok()
    .flatten()
    .flatten()
}

/// What the request of a call says about a call that reported no end itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LetThrough {
    /// The request waits: nothing ran yet.
    Waits,
    /// It was denied, or it ended with no answer: nothing ran.
    No,
    /// It was approved, or answered where LEMON does not see the answer.
    Yes,
}

/// What the newest request of `call` says, or `None` for a call that asked nothing.
pub(crate) fn let_through(c: &Connection, session: i64, call: &str) -> Result<Option<LetThrough>> {
    let newest: Option<(String, String)> = c
        .prepare_cached(
            "SELECT id, state FROM approvals WHERE session=?1 AND call=?2
             ORDER BY requested DESC, seq DESC LIMIT 1",
        )?
        .query_row(params![session, call], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    Ok(newest.map(|(id, state)| match state.as_str() {
        "pending" => LetThrough::Waits,
        "denied" => LetThrough::No,
        "expired" | "cancelled"
            if !matches!(why_of(c, &id).as_deref(), Some("elsewhere" | "call")) =>
        {
            LetThrough::No
        }
        _ => LetThrough::Yes,
    }))
}

/// Why a decision comes too late: what happened to the request before it.
pub(crate) fn too_late(c: &Connection, approval: &Approval) -> ApiError {
    let why = why_of(c, &approval.id);
    let sentence = match (approval.state.as_str(), why.as_deref()) {
        ("approved", _) => crate::coded!(
            "approval.refused.approved",
            json!({}),
            "This request was already approved."
        ),
        ("denied", _) => crate::coded!(
            "approval.refused.denied",
            json!({}),
            "This request was already denied."
        ),
        ("expired", Some("call")) => crate::coded!(
            "approval.refused.callEnded",
            json!({}),
            "The agent's call ended without an answer from LEMON. Nothing was decided."
        ),
        ("expired", _) => crate::coded!(
            "approval.refused.sessionEnded",
            json!({}),
            "The session ended before this request was answered."
        ),
        (_, Some("elsewhere")) => crate::coded!(
            "approval.refused.elsewhere",
            json!({}),
            "This request was already answered or closed in Codex."
        ),
        (_, Some("turn")) => crate::coded!(
            "approval.refused.turnEnded",
            json!({}),
            "The turn that asked this ended before you answered. Nothing was decided."
        ),
        _ => crate::coded!(
            "approval.refused.withdrawn",
            json!({}),
            "The agent withdrew this request before you answered. Nothing was decided."
        ),
    };
    ApiError {
        approval: serde_json::to_value(approval).ok().map(Box::new),
        ..refuse(ErrorKind::Stale, sentence)
    }
}

/// The same for an answer to a question.
pub(crate) fn question_too_late(c: &Connection, id: &str, state: &str) -> ApiError {
    let why = why_of(c, id);
    let sentence = match (state, why.as_deref()) {
        ("answered", _) => crate::coded!(
            "approval.refused.answered",
            json!({}),
            "This question was already answered."
        ),
        ("dismissed", _) => crate::coded!(
            "approval.refused.dismissed",
            json!({}),
            "This question was already left to the agent."
        ),
        ("expired", _) => crate::coded!(
            "approval.refused.questionSessionEnded",
            json!({}),
            "The session ended before this question was answered."
        ),
        (_, Some("elsewhere")) => crate::coded!(
            "approval.refused.questionElsewhere",
            json!({}),
            "This question was already answered or closed in Codex."
        ),
        (_, Some("turn")) => crate::coded!(
            "approval.refused.questionTurnEnded",
            json!({}),
            "The turn that asked this ended before you answered. Your answer was not sent."
        ),
        _ => crate::coded!(
            "approval.refused.questionWithdrawn",
            json!({}),
            "The agent withdrew this question before you answered. Your answer was not sent."
        ),
    };
    refuse(ErrorKind::Stale, sentence)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_running_process_is_alive_and_one_that_ended_is_not() {
        let own = process::own();
        let (_, start, _) = process::info(own).expect("this process");
        let proc = |pid: u32, start: i64| Proc {
            pid: i64::from(pid),
            start,
        };
        assert!(alive(proc(own, start)));
        assert!(
            alive(proc(own, start + 1500)),
            "the boot time moved with the clock"
        );
        assert!(!alive(proc(own, start - 60_000)), "the ID was used again");
        // A child that ended while this process still holds its handle (and has not waited).
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let started = process::info(pid).map(|(_, start, _)| start);
        let until = Instant::now() + Duration::from_secs(20);
        while !exited(pid) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Some(start) = started {
            assert!(!alive(proc(pid, start)), "it ended");
        }
        child.wait().unwrap();
        assert!(!alive(proc(pid, started.unwrap_or(0))));
    }

    #[test]
    fn a_request_is_held_while_a_call_waits_and_unsure_right_after() {
        let waits = of(Path::new("/lemon-waits-test"));
        let ids = vec!["q-1".to_owned()];
        let first = waits.hold(&ids);
        let second = waits.hold(&ids);
        assert_eq!(waits.holding("q-1"), Holding::Yes);
        drop(first);
        assert_eq!(waits.holding("q-1"), Holding::Yes, "another call waits");
        drop(second);
        assert_eq!(waits.holding("q-1"), Holding::Unsure);
        lock(&waits.calls).get_mut("q-1").unwrap().last =
            Instant::now().checked_sub(GRACE * 2).unwrap();
        assert_eq!(waits.holding("q-1"), Holding::No);
    }
}
