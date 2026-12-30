//! The conversations that called LEMON (docs/desktop.md chapter 5 and section 6.6): a call taken in, a
//! conversation that ended or goes on, and what the host does by itself for them.
//!
//! The folder of the call files is the truth (section 5.3). A row of `called` is what the host knows
//! of a file, and it is made again from the file at any time. What a conversation did is the
//! engine's: a call begins its session with the document a hook would have written, and its end is
//! such a document too, so that the engine closes the turn and the requests.
//!
//! A conversation that joined (section 5.2) has a call file as well, and counts as a called one here.
use super::{
    App, callfile,
    callfile::CallFile,
    joins,
    model::{EndedHow, Limit},
    store::{self, Called, Conversation},
    work,
};
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    approval::{record::next_seq, waits},
    coded,
    journal::{Journal, Shared, SpoolDoc, internal},
    mcp::{link::Proc, process::alive},
    transcript::{
        attach::{DAEMON_GONE, UNLOADED},
        limit,
    },
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::Path,
    sync::PoisonError,
    time::{Duration, SystemTime},
};

/// A call file is removed this long after its last use (section 5.3).
const KEPT_MS: i64 = 90 * 24 * 3_600_000;
/// A folder that changed less than this before it was read is read again: two files can come within
/// one step of the clock of the file system.
const SETTLED: Duration = Duration::from_secs(1);
/// An end that the engine tells is weighed against the file of the live process only after this
/// long: the hook that told it writes that file at the same time.
const LIVE_WRITTEN_MS: i64 = 2_000;
/// The words of an agent for an end are short.
const REASON_CHARS: usize = 200;

// ------------------------------------------------------------------------------ the engine

/// The engine's session of a conversation.
struct Session {
    id: i64,
    workspace: String,
    /// When it ended, `None` while it goes on.
    ended: Option<i64>,
    /// LEMON runs its agent, or ran it until a moment ago.
    led: bool,
}

fn session(db: &Connection, agent: &str, conversation: &str) -> Result<Option<Session>> {
    Ok(db
        .prepare_cached(
            "SELECT id, workspace, CASE WHEN state='ended' THEN coalesce(ended, updated) END,
               coalesce(control, '')='driven'
             FROM sessions WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
        )?
        .query_row([agent, conversation], |row| {
            Ok(Session {
                id: row.get(0)?,
                workspace: row.get(1)?,
                ended: row.get(2)?,
                led: row.get(3)?,
            })
        })
        .optional()?)
}

/// The reason in the row of a session's end: the agent's own word, or what LEMON saw from outside.
fn told_reason(db: &Connection, session: i64) -> Result<Option<String>> {
    let detail: Option<String> = db
        .prepare_cached(
            "SELECT detail FROM events WHERE session=?1 AND kind='session'
             ORDER BY id DESC LIMIT 1",
        )?
        .query_row([session], |row| row.get(0))
        .optional()?;
    let detail: Value = detail
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    Ok((detail["phase"] == "end")
        .then(|| detail["reason"].as_str().map(str::to_owned))
        .flatten())
}

/// The usage limit at which the last turn of a session ended (docs/inside.md section 10).
pub fn limit(db: &Connection, session: i64) -> Result<Option<Limit>> {
    let found = limit::of_session(db, session)?;
    Ok(found.map(|(at, text, until)| Limit { at, text, until }))
}

/// Tells the engine that a conversation begins, goes on or ends, as a hook of the agent would.
fn tell(
    j: &mut Journal,
    of: (&str, &str),
    cwd: &str,
    (hook, word): (&str, Option<(&str, &str)>),
    at: i64,
) -> ApiResult<()> {
    let (agent, conversation) = of;
    let hook = if agent == "cursor" {
        let (first, rest) = hook.split_at(1);
        format!("{}{rest}", first.to_lowercase())
    } else {
        hook.to_owned()
    };
    let mut payload = json!({ "session_id": conversation, "hook_event_name": hook, "cwd": cwd });
    if agent == "cursor" {
        payload["conversation_id"] = json!(conversation);
    }
    if let Some((name, word)) = word {
        payload[name] = json!(word);
    }
    let doc = SpoolDoc {
        v: 1,
        source: agent.to_owned(),
        phase: "post".to_owned(),
        at,
        cwd: cwd.to_owned(),
        pid: 0,
        payload,
        files: Vec::new(),
    };
    j.ingest_document(&doc, None).map(|_| ()).map_err(internal)
}

// ------------------------------------------------------------------------------ processes

/// Whether a process that runs is in this conversation now (section 5.3).
fn is_current(root: &Path, agent: &str, conversation: &str, process: Option<Proc>) -> bool {
    process.is_some_and(|process| {
        callfile::live(root, process)
            .is_some_and(|live| live.agent == agent && live.conversation == conversation)
            && alive(process)
    })
}

// ------------------------------------------------------------------------------ taking a call in

/// Whether the file holds something the row does not: a call, or the process of an agent that
/// opened the conversation again while no host ran.
fn is_newer(row: &Called, call: &CallFile) -> bool {
    call.called > row.called
        || call.times > row.times
        || call.called == row.called
            && (call.process.is_some() && call.process != row.process
                || call.transcript.is_some() && row.transcript.is_none())
}

/// Refuses the content of a call file that no hook of LEMON writes.
pub fn check(call: &CallFile) -> ApiResult<()> {
    let absolute = |path: &str| Path::new(path).is_absolute();
    let wrong = if call.v != callfile::VERSION {
        "v must be 1."
    } else if !callfile::AGENTS.contains(&call.agent.as_str()) {
        "agent must be claude-code, codex or cursor."
    } else if !callfile::valid_conversation(&call.conversation) {
        "conversation must be 1 to 128 letters, digits, hyphens, underscores or dots."
    } else if !absolute(&call.cwd) {
        "cwd must be an absolute path."
    } else if !call.transcript.as_deref().is_none_or(absolute) {
        "transcript must be an absolute path or null."
    } else if !call.config.as_deref().is_none_or(absolute) {
        "config must be an absolute path or null."
    } else if call.process.is_some_and(|p| p.pid <= 0 || p.start <= 0) {
        "process must have a pid and a start time."
    } else if call.called <= 0 {
        "called must be positive."
    } else if (call.times == 0) != call.joined.is_some() {
        "times must be positive, and 0 for a conversation that joined."
    } else {
        return Ok(());
    };
    Err(fail(ErrorKind::Invalid, wrong))
}

/// Stores a checked call. One that the host has already changes nothing.
///
/// A conversation keeps the project of its first call. As long as the engine has its session, that
/// is the project of the session, also after the conversation was forgotten (section 6.1).
fn take(j: &mut Journal, root: &Path, call: &CallFile, now: i64) -> ApiResult<Called> {
    let of = (call.agent.as_str(), call.conversation.as_str());
    let row = store::called(j.db(), of.0, of.1).map_err(internal)?;
    if let Some(row) = &row
        && !is_newer(row, call)
    {
        return Ok(row.clone());
    }
    if row.is_none() && call.joined.is_some() && !joins::takes(j.db(), call).map_err(internal)? {
        callfile::remove(root, of.0, of.1);
        return Err(not_called());
    }
    take_back(j, root, of, (now, true))?;
    let row = store::called(j.db(), of.0, of.1).map_err(internal)?;
    let known = session(j.db(), of.0, of.1).map_err(internal)?;
    let mut over = None;
    match &known {
        None => tell(j, of, &call.cwd, ("SessionStart", None), call.called)?,
        Some(Session {
            id,
            ended: Some(at),
            ..
        }) => {
            let another = row.as_ref().is_some_and(|row| row.process != call.process);
            if call.called > *at {
                tell(j, of, &call.cwd, ("SessionStart", None), call.called)?;
            } else if another && call.process.is_some_and(alive)
                || is_current(root, of.0, of.1, call.process)
            {
                let word = Some(("source", "resume"));
                tell(j, of, &call.cwd, ("SessionStart", word), now)?;
            } else {
                let reason = told_reason(j.db(), *id).map_err(internal)?;
                let told = (*at, how_of(reason.as_deref(), None));
                over = row.as_ref().and_then(|row| row.ended).or(Some(told));
            }
        }
        Some(_) => {}
    }
    let workspace = match (row, known) {
        (Some(row), _) => row.workspace,
        (None, Some(session)) => session.workspace,
        (None, None) => {
            session(j.db(), of.0, of.1)
                .map_err(internal)?
                .ok_or_else(|| internal(()))?
                .workspace
        }
    };
    j.transact(|c| {
        let seq = next_seq(c)?;
        store::put(c, &workspace, call, seq)?;
        if let Some((at, how)) = over {
            store::end(c, of.0, of.1, at, how, seq)?;
        }
        store::called(c, of.0, of.1)
    })
    .map_err(internal)?
    .ok_or_else(|| internal(()))
}

/// `call.open`: stores the call.
pub fn open(journal: &Shared, call: &CallFile, now: i64) -> ApiResult<Called> {
    check(call)?;
    let root = journal.root();
    journal.with(|j| j.batch(|j| take(j, root, call, now)))
}

/// The called conversation as the host knows it, after its file was taken in when it holds
/// something new.
pub fn known(
    journal: &Shared,
    agent: &str,
    conversation: &str,
    now: i64,
) -> ApiResult<Option<Called>> {
    let root = journal.root();
    let call = callfile::read(root, agent, conversation).filter(|call| check(call).is_ok());
    journal.with(|j| {
        let row = store::called(j.db(), agent, conversation).map_err(internal)?;
        match call {
            Some(call)
                if row.as_ref().is_none_or(|row| is_newer(row, &call))
                    && callfile::is_called(root, agent, conversation) =>
            {
                j.batch(|j| take(j, root, &call, now)).map(Some)
            }
            _ => Ok(row),
        }
    })
}

/// Takes in the call files that are new or newer than their row, so that a call no running host
/// heard is not lost. While no folder changed this asks for the times of three folders. A file that
/// cannot be read or is not valid stays where it is and is skipped; one that another program holds
/// is read in the next pass.
pub fn take_in(app: &App, journal: &Shared, now: i64) {
    let root = journal.root();
    let mut seen = app.folders.lock().unwrap_or_else(PoisonError::into_inner);
    let times = callfile::folder_times(root);
    if times.iter().flatten().next().is_none() || *seen == times {
        return;
    }
    let (calls, all) = callfile::all(root);
    let stored = journal.with(|j| {
        let mut whole = all;
        for call in calls.iter().filter(|call| check(call).is_ok()) {
            let row = store::called(j.db(), &call.agent, &call.conversation).map_err(internal)?;
            // A file that was removed since it was read is no call any more.
            if row.as_ref().is_none_or(|row| is_newer(row, call))
                && callfile::is_called(root, &call.agent, &call.conversation)
            {
                // One that cannot be stored holds up no other, and is tried again.
                whole &= j.batch(|j| take(j, root, call, now)).is_ok();
            }
        }
        Ok(whole)
    });
    if stored == Ok(true) {
        let settled = |time: &SystemTime| time.elapsed().is_ok_and(|past| past > SETTLED);
        *seen = times.map(|time| time.filter(settled));
    }
}

// ------------------------------------------------------------------------------ ending, going on

/// How a conversation ended, by the agent's word for it (section 5.9).
fn how_of(reason: Option<&str>, next: Option<&str>) -> EndedHow {
    match (reason, next) {
        (Some("clear"), _) => EndedHow::Cleared,
        (Some("resume"), _) => EndedHow::Switched,
        (_, Some(_)) => EndedHow::Cleared,
        _ => EndedHow::Closed,
    }
}

/// Ends a conversation. That its process is gone is a guess at what happened, so the agent's own
/// word takes its place when it comes later.
fn finish(
    j: &mut Journal,
    row: &Called,
    (how, reason): (EndedHow, Option<&str>),
    at: i64,
) -> ApiResult<bool> {
    let told = match row.ended {
        None => true,
        Some((_, was)) => was == EndedHow::Gone && how != EndedHow::Gone,
    };
    if !told {
        return Ok(false);
    }
    let of = (row.agent.as_str(), row.conversation.as_str());
    let word = reason.map(|reason| ("reason", reason));
    tell(j, of, &row.cwd, ("SessionEnd", word), at)?;
    let at = row.ended.map_or(at, |(at, _)| at);
    j.transact(|c| store::end(c, of.0, of.1, at, how, next_seq(c)?))
        .map_err(internal)
}

/// A conversation that is open in `process` goes on without another call.
fn go_on(j: &mut Journal, row: &Called, process: Option<Proc>, now: i64) -> ApiResult<()> {
    let of = (row.agent.as_str(), row.conversation.as_str());
    let word = Some(("source", "resume"));
    tell(j, of, &row.cwd, ("SessionStart", word), now)?;
    j.transact(|c| store::go_on(c, of.0, of.1, process, next_seq(c)?))
        .map_err(internal)
}

/// `call.event` `start`: a called conversation that ended, or that another process opened, goes on.
/// `at` is when the hook began that told it, and counts instead of the order in which the hooks are
/// heard (section 5.9).
pub fn started(
    journal: &Shared,
    agent: &str,
    conversation: &str,
    reason: Option<&str>,
    (at, now): (i64, i64),
) -> ApiResult<Called> {
    let root = journal.root();
    known(journal, agent, conversation, now)?.ok_or_else(not_called)?;
    let file = callfile::read(root, agent, conversation);
    journal.with(|j| {
        j.batch(|j| {
            take_back(j, root, (agent, conversation), (now, true))?;
            let row = store::called(j.db(), agent, conversation)
                .map_err(internal)?
                .ok_or_else(not_called)?;
            let session = session(j.db(), agent, conversation).map_err(internal)?;
            let process = file.and_then(|file| file.process).or(row.process);
            let same = row.process == process;
            // Its end is known already. When the process was gone, the host only saw that later.
            let is_over = same
                && matches!(row.ended, Some((end, how))
                    if how != EndedHow::Gone && at < end && end <= now);
            // The agent shortened its context: the same conversation in the same process. While LEMON
            // runs an agent in it, that one is what goes on.
            let nothing_new = reason == Some("compact")
                || same && row.ended.is_none()
                || is_over
                || session.is_some_and(|session| session.led);
            j.transact(|c| store::told_start(c, agent, conversation, at, now))
                .map_err(internal)?;
            if nothing_new {
                return Ok(row);
            }
            go_on(j, &row, process, at)?;
            store::called(j.db(), agent, conversation)
                .map_err(internal)?
                .ok_or_else(not_called)
        })
    })
}

/// `call.event` `end` of a hook that began at `at`. One that is older than the last thing the
/// conversation did counts for nothing (section 5.9), and so does the end of its own program while LEMON
/// runs an agent in it.
pub fn ended(
    journal: &Shared,
    agent: &str,
    conversation: &str,
    (reason, next): (Option<&str>, Option<&str>),
    (at, now): (i64, i64),
) -> ApiResult<()> {
    let row = known(journal, agent, conversation, now)?.ok_or_else(not_called)?;
    let how = how_of(reason, next);
    let reason = reason.map(|reason| reason.chars().take(REASON_CHARS).collect::<String>());
    journal.with(|j| {
        let session = session(j.db(), agent, conversation).map_err(internal)?;
        if session.as_ref().is_some_and(|session| session.led) {
            return Ok(false);
        }
        let last = store::last_deed(j.db(), &row, session.map(|s| s.id), now).map_err(internal)?;
        if at < last {
            return Ok(false);
        }
        j.batch(|j| finish(j, &row, (how, reason.as_deref()), at))
    })?;
    released(journal);
    Ok(())
}

fn not_called() -> crate::api::ApiError {
    fail(ErrorKind::NotFound, "This conversation did not call LEMON.")
}

/// Requests ended with their conversation: the hooks that wait for them look again.
fn released(journal: &Shared) {
    waits::of(journal.root()).changed();
}

/// The first look of a host: what happened to the called conversations while no host ran. A row
/// whose file is gone was forgotten, by a host that was killed before it was done, and a conversation
/// that a live process is in goes on. What fails for one of them holds up no other.
pub fn catch_up(journal: &Shared, now: i64) {
    let root = journal.root();
    if !journal.is_open() {
        return;
    }
    let _ = journal.with(|j| {
        for row in store::all_called(j.db(), None).map_err(internal)? {
            if callfile::is_missing(root, &row.agent, &row.conversation) {
                let _ = joins::leave(j, root, &[conversation(&row)]).and_then(|()| {
                    j.transact(|c| store::forget(c, &row.agent, &row.conversation, next_seq(c)?))
                        .map_err(internal)
                });
            } else if row.ended.is_some()
                && !is_led(j.db(), &row)?
                && is_current(root, &row.agent, &row.conversation, row.process)
            {
                let _ = j.batch(|j| go_on(j, &row, row.process, now));
            }
        }
        Ok(())
    });
}

/// What `follow_ends` keeps from one look to the next.
#[derive(Default)]
pub(super) struct Followed {
    /// The journal's sequence number up to which the engine's ends were followed.
    seq: Option<i64>,
    /// The sessions whose end has a time ahead of the clock, which was set back, with the time at
    /// which the host met that end.
    ahead: HashMap<i64, i64>,
}

/// Takes over the ends the engine learned without `call.event`: a hook that found no host leaves
/// the end in the spool (section 5.9). Asked only after something in the store changed.
pub fn follow_ends(app: &App, journal: &Shared, now: i64) {
    if !journal.is_open() {
        return;
    }
    let root = journal.root();
    let mut kept = app.followed.lock().unwrap_or_else(PoisonError::into_inner);
    let Followed { seq: last, ahead } = &mut *kept;
    let followed = journal.with(|j| {
        let seq = seq(j.db()).map_err(internal)?;
        if *last == Some(seq) {
            return Ok(Some(seq));
        }
        let mut whole = true;
        let ends = told_ends(j.db()).map_err(internal)?;
        ahead.retain(|session, _| ends.iter().any(|(_, ended, _)| ended == session));
        for (row, session, at) in ends {
            let at = if at > now {
                let met = ahead.entry(session).or_insert(now);
                *met = now.min(*met);
                *met
            } else {
                at
            };
            let reason = told_reason(j.db(), session).map_err(internal)?;
            let last = store::last_deed(j.db(), &row, Some(session), now).map_err(internal)?;
            if row.ended.is_some() {
                // The process was gone already. A word of the agent says more.
                if reason.is_none() || at < last {
                    continue;
                }
            } else if reason.as_deref() == Some(DAEMON_GONE) || reason.as_deref() == Some(UNLOADED)
            {
                // LEMON lost sight of it. The agent itself may go on.
                if row.process.is_some_and(alive) {
                    continue;
                }
            } else if at < last {
                // The hook of the end was heard after what came later.
                whole &= j.batch(|j| go_on(j, &row, row.process, last)).is_ok();
                continue;
            } else if is_current(root, &row.agent, &row.conversation, row.process) {
                if now.saturating_sub(at) < LIVE_WRITTEN_MS {
                    whole = false;
                } else {
                    whole &= j.batch(|j| go_on(j, &row, row.process, now)).is_ok();
                }
                continue;
            }
            let how = how_of(reason.as_deref(), None);
            let ended = j.transact(|c| {
                let at = row.ended.map_or(at, |(at, _)| at);
                store::end(c, &row.agent, &row.conversation, at, how, next_seq(c)?)
            });
            whole &= ended.is_ok();
        }
        Ok(whole.then_some(seq))
    });
    if let Ok(seq) = followed {
        kept.seq = seq;
    }
}

/// The called conversations whose session the engine has as ended while their row does not say so,
/// or says only that the process was gone; with the session and the time of its end.
fn told_ends(db: &Connection) -> Result<Vec<(Called, i64, i64)>> {
    let of: Vec<(String, String, i64, i64)> = db
        .prepare_cached(
            "SELECT c.agent, c.conversation, s.id, coalesce(s.ended, s.updated)
             FROM called c JOIN sessions s ON s.id=(SELECT id FROM sessions
               WHERE actor=c.agent AND agent_session=c.conversation ORDER BY id LIMIT 1)
             WHERE s.state='ended' AND (c.ended IS NULL OR c.how='gone')
               AND coalesce(s.control, '')<>'driven'",
        )?
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut found = Vec::new();
    for (agent, conversation, session, at) in of {
        if let Some(row) = store::called(db, &agent, &conversation)? {
            found.push((row, session, at));
        }
    }
    Ok(found)
}

pub(super) fn seq(db: &Connection) -> Result<i64> {
    Ok(db
        .prepare_cached("SELECT value FROM meta WHERE key='seq'")?
        .query_row([], |row| row.get(0))?)
}

/// Ends the conversations whose process is gone (section 5.9). One without a process is never ended
/// so. The processes are asked without the journal's lock.
pub fn end_gone(app: &App, journal: &Shared, now: i64) {
    if !journal.is_open() {
        return;
    }
    let Ok(rows) = journal.with(|j| store::all_called(j.db(), None).map_err(internal)) else {
        return;
    };
    let gone = rows.into_iter().filter_map(|row| {
        let process = row.process.filter(|_| row.ended.is_none())?;
        (!alive(process)).then_some((row, process))
    });
    let gone: Vec<_> = gone.collect();
    if gone.is_empty() {
        return;
    }
    // The hook of an end is done before its agent is: what it left in the spool is there by now.
    journal.ingest_spool_files();
    follow_ends(app, journal, now);
    for (row, process) in gone {
        let ended = journal.with(|j| {
            // It may have ended, or gone on in another process, since it was read.
            let now_row = store::called(j.db(), &row.agent, &row.conversation).map_err(internal)?;
            match now_row.filter(|now| now.process == Some(process)) {
                Some(row) if is_led(j.db(), &row)? => Ok(false),
                Some(row) => j.batch(|j| finish(j, &row, (EndedHow::Gone, None), now)),
                None => Ok(false),
            }
        });
        if ended == Ok(true) {
            callfile::clear_live(journal.root(), process);
            released(journal);
        }
    }
}

// ------------------------------------------------------------------------------ in LEMON

/// For how long the turns of an agent that LEMON ran still say who changed a file (`journal::ran`): what
/// its last command left behind is looked for after its end.
const LED_MS: i64 = 2_000;

/// The agent that LEMON runs in a conversation, or ran there last.
struct Led {
    session: i64,
    /// When it ended, `None` while it goes on.
    over: Option<(i64, EndedHow)>,
    /// It works in the copy of a Run, which no program of its own has.
    of_run: bool,
}

fn led(db: &Connection, (agent, conversation): (&str, &str)) -> Result<Option<Led>> {
    Ok(db
        .prepare_cached(
            "SELECT id, coalesce(json_extract(process, '$.state'), ''), coalesce(ended, updated),
               run IS NOT NULL
             FROM sessions WHERE control='driven' AND id=(SELECT id FROM sessions
               WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1)",
        )?
        .query_row([agent, conversation], |row| {
            let state: String = row.get(1)?;
            let at = row.get(2)?;
            Ok(Led {
                session: row.get(0)?,
                over: EndedHow::of_process(&state).map(|how| (at, how)),
                of_run: row.get(3)?,
            })
        })
        .optional()?)
}

fn is_led(db: &Connection, row: &Called) -> ApiResult<bool> {
    let session = session(db, &row.agent, &row.conversation).map_err(internal)?;
    Ok(session.is_some_and(|session| session.led))
}

/// Whether an agent that LEMON runs is in the called conversation now. What that one asks, LEMON's own
/// connection to it tells.
pub(super) fn leads(journal: &Shared, called: &Called) -> ApiResult<bool> {
    let led =
        journal.with(|j| led(j.db(), (&called.agent, &called.conversation)).map_err(internal))?;
    Ok(led.is_some_and(|led| led.over.is_none()))
}

/// Follows the agents that LEMON runs in called conversations (section 5.9).
pub fn follow_lemon(journal: &Shared, now: i64) {
    if !journal.is_open() {
        return;
    }
    let root = journal.root();
    let _ = journal.with(|j| {
        for (agent, conversation) in store::led(j.db()).map_err(internal)? {
            // What fails for one of them holds up no other.
            let _ = j.batch(|j| take_back(j, root, (&agent, &conversation), (now, false)));
        }
        Ok(())
    });
}

/// The process of the conversation's own program that has it open. The call file names another one after
/// the hooks of an agent that LEMON ran.
fn own_process(root: &Path, row: &Called) -> Option<Proc> {
    let (agent, conversation) = (&row.agent, &row.conversation);
    row.process
        .filter(|process| is_current(root, agent, conversation, Some(*process)))
        .or_else(|| {
            let all = callfile::processes(root, agent, conversation);
            all.into_iter().find(|process| alive(*process))
        })
}

/// A conversation is open while LEMON runs an agent in it, whatever its own program does. After that
/// agent it is its own program's again: at rest where that one has it open, else ended. The records of
/// what its own program does then count again; `at_once` when it did something already.
fn take_back(
    j: &mut Journal,
    root: &Path,
    of: (&str, &str),
    (now, at_once): (i64, bool),
) -> ApiResult<()> {
    let Some(led) = led(j.db(), of).map_err(internal)? else {
        return Ok(());
    };
    let row = store::called(j.db(), of.0, of.1).map_err(internal)?;
    let process = match (&row, led.over) {
        (Some(row), Some(_)) => own_process(root, row),
        _ => None,
    };
    let ended = led.over.filter(|_| process.is_none());
    if row.as_ref().is_some_and(|row| row.ended != ended) {
        j.transact(|c| store::follow(c, of.0, of.1, ended, next_seq(c)?))
            .map_err(internal)?;
    }
    let settled = |at: i64| at_once || now.saturating_sub(at) >= LED_MS;
    let Some((at, _)) = led.over.filter(|(at, _)| !led.of_run && settled(*at)) else {
        return Ok(());
    };
    j.transact(|c| {
        c.execute(
            "UPDATE sessions SET control='observed', seq=?2 WHERE id=?1",
            [led.session, next_seq(c)?],
        )?;
        Ok(())
    })
    .map_err(internal)?;
    let (Some(row), Some(process)) = (row, process) else {
        return Ok(());
    };
    if let Some(file) =
        callfile::read(root, of.0, of.1).filter(|file| file.process != Some(process))
    {
        let process = Some(process);
        let _ = callfile::write(root, &CallFile { process, ..file });
    }
    go_on(j, &row, Some(process), now.max(at + 1))
}

// ------------------------------------------------------------------------------ forgetting

/// Removes the mark of a call and what the host knows of it; the records stay. LEMON answers no
/// request of a conversation that is not called (section 6.8), so those that wait end here. The file
/// goes first: a host that is killed in between finds a row without a file and drops it.
fn forget(j: &mut Journal, root: &Path, row: &Called, now: i64) -> ApiResult<()> {
    let of = (row.agent.as_str(), row.conversation.as_str());
    callfile::remove(root, of.0, of.1);
    if !callfile::is_missing(root, of.0, of.1) {
        return Err(fail(
            ErrorKind::Internal,
            "The file of the call could not be removed",
        ));
    }
    if let Some(process) = row.process
        && callfile::live(root, process).is_none()
    {
        callfile::clear_live(root, process);
    }
    let known = session(j.db(), of.0, of.1).map_err(internal)?;
    j.transact(|c| {
        if let Some(session) = known {
            waits::end_session(c, session.id, now)?;
        }
        store::forget(c, of.0, of.1, next_seq(c)?)
    })
    .map(drop)
    .map_err(internal)
}

fn conversation(row: &Called) -> Conversation {
    Conversation {
        agent: row.agent.clone(),
        conversation: row.conversation.clone(),
        workspace: row.workspace.clone(),
    }
}

/// `call.forget` of one conversation, named `<agent>/<conversation>`. It does not join again.
pub fn forget_call(j: &mut Journal, root: &Path, call: &str, now: i64) -> ApiResult<()> {
    let (row, started) = match call.split_once('/') {
        Some((agent, conversation)) => (
            store::called(j.db(), agent, conversation).map_err(internal)?,
            store::started(j.db(), agent, conversation).map_err(internal)?,
        ),
        None => (None, None),
    };
    if row.is_none() && started.is_none() {
        return Err(refuse(
            ErrorKind::NotFound,
            coded!(
                "call.refused.unknown",
                json!({}),
                "This conversation is not in LEMON any more."
            ),
        ));
    }
    if let Some(session) = started
        && work::goes_on(j.db(), session).map_err(internal)?
    {
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "call.refused.works",
                json!({}),
                "This conversation was started in LEMON and is still running. Stop it first."
            ),
        ));
    }
    let of = match (&row, started) {
        (Some(row), _) => Some(conversation(row)),
        (None, Some(session)) => store::conversation_of(j.db(), session).map_err(internal)?,
        (None, None) => None,
    };
    joins::leave(j, root, of.as_slice())?;
    if let Some(row) = row {
        let of = session(j.db(), &row.agent, &row.conversation).map_err(internal)?;
        if let Some(of) = of
            && work::goes_on(j.db(), of.id).map_err(internal)?
        {
            return Err(refuse(
                ErrorKind::Conflict,
                coded!(
                    "call.refused.goesOn",
                    json!({}),
                    "LEMON is running this conversation. Stop it first."
                ),
            ));
        }
        forget(j, root, &row, now)?;
    }
    if let Some(session) = started {
        forget_started(j, session)?;
    }
    Ok(())
}

fn forget_started(j: &mut Journal, session: i64) -> ApiResult<()> {
    j.transact(|c| store::forget_started(c, session, next_seq(c)?))
        .map_err(internal)
}

/// Forgets every conversation of a project. None of them joins again.
pub fn forget_all(j: &mut Journal, root: &Path, project: &str, now: i64) -> ApiResult<()> {
    if work::goes_on_in(j.db(), project).map_err(internal)? {
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "call.refused.projectWorks",
                json!({}),
                "Work that was started in LEMON is still running in this project. Stop it first."
            ),
        ));
    }
    let all = store::conversations(j.db(), project).map_err(internal)?;
    joins::leave(j, root, &all)?;
    for row in store::all_called(j.db(), Some(project)).map_err(internal)? {
        forget(j, root, &row, now)?;
    }
    for session in store::all_started(j.db(), Some(project)).map_err(internal)? {
        forget_started(j, session)?;
    }
    Ok(())
}

/// Forgets the conversations that were not used for 90 days: neither called, nor did their session
/// do anything.
pub fn forget_old(journal: &Shared, now: i64) {
    if !journal.is_open() {
        return;
    }
    let root = journal.root();
    let _ = journal.with(|j| {
        for row in store::all_called(j.db(), None).map_err(internal)? {
            let used: Option<i64> = j
                .db()
                .prepare_cached(
                    "SELECT max(updated) FROM sessions WHERE actor=?1 AND agent_session=?2",
                )
                .and_then(|mut stmt| {
                    stmt.query_row([&row.agent, &row.conversation], |row| row.get(0))
                })
                .map_err(internal)?;
            if now.saturating_sub(used.unwrap_or(0).max(row.called)) > KEPT_MS {
                // One whose file cannot be removed now is tried again in an hour.
                let _ = forget(j, root, &row, now);
            }
        }
        for session in store::all_started(j.db(), None).map_err(internal)? {
            let used: i64 = j
                .db()
                .prepare_cached("SELECT updated FROM sessions WHERE id=?1")
                .and_then(|mut stmt| stmt.query_row([session], |row| row.get(0)))
                .map_err(internal)?;
            if now.saturating_sub(used) > KEPT_MS
                && !work::goes_on(j.db(), session).map_err(internal)?
            {
                forget_started(j, session)?;
            }
        }
        Ok(())
    });
}

// ------------------------------------------------------------------------------ going on by hand

/// The shell a command is written for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shell {
    Posix,
    PowerShell,
}

impl Shell {
    pub const OWN: Shell = if cfg!(windows) {
        Shell::PowerShell
    } else {
        Shell::Posix
    };

    /// `command` with `name` set for it. Nothing in the quotes has a meaning for the shell.
    fn with_folder(self, name: &str, folder: &str, command: &str) -> String {
        match self {
            Shell::Posix => format!("{name}='{}' {command}", folder.replace('\'', r"'\''")),
            Shell::PowerShell => format!("$env:{name}='{}'; {command}", folder.replace('\'', "''")),
        }
    }
}

/// The command that goes on with a conversation in a terminal (section 5.9), `None` for Cursor. It
/// names the settings folder when that is not the agent's own in `home`.
pub fn resume(
    shell: Shell,
    home: Option<&Path>,
    agent: &str,
    conversation: &str,
    config: Option<&str>,
) -> Option<String> {
    let (command, name, folder) = match agent {
        "claude-code" => (
            format!("claude --resume {conversation}"),
            "CLAUDE_CONFIG_DIR",
            ".claude",
        ),
        "codex" => (
            format!("codex resume {conversation}"),
            "CODEX_HOME",
            ".codex",
        ),
        _ => return None,
    };
    let own = |config: &&str| home.is_some_and(|home| same_folder(&home.join(folder), config));
    Some(match config.filter(|config| !own(config)) {
        Some(config) => shell.with_folder(name, config, &command),
        None => command,
    })
}

fn same_folder(own: &Path, config: &str) -> bool {
    let config = Path::new(config);
    own == config
        || own
            .canonicalize()
            .ok()
            .zip(config.canonicalize().ok())
            .is_some_and(|(own, config)| own == config)
}

/// The person's home folder.
pub fn home() -> Option<std::path::PathBuf> {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(std::path::PathBuf::from)
        .find(|home| home.is_absolute())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_call_whose_file_is_held_is_taken_in_later() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        let app = App::new(true);
        let journal = Shared::open(root);
        let mut file = json!({
            "v": 1, "agent": "codex", "conversation": "c-1", "cwd": dir.path(), "transcript": null,
            "config": null, "process": null, "called": 10, "times": 1, "by": "hook",
        });
        callfile::write(root, &serde_json::from_value(file.clone()).unwrap()).unwrap();
        file["conversation"] = "c-2".into();
        callfile::write(root, &serde_json::from_value(file).unwrap()).unwrap();
        // The folders are old enough for one look at them to do.
        std::thread::sleep(SETTLED + Duration::from_millis(100));
        let is_in = |conversation: &str| {
            let row =
                journal.with(|j| store::called(j.db(), "codex", conversation).map_err(internal));
            row.unwrap().is_some()
        };
        let held = callfile::path(root, "codex", "c-1").unwrap();
        let holder = crate::journal::hold_for(&held, 1500);
        take_in(&app, &journal, 20);
        assert_eq!((is_in("c-1"), is_in("c-2")), (false, true));
        holder.join().unwrap();
        take_in(&app, &journal, 30);
        assert!(is_in("c-1"));
    }

    #[test]
    fn the_command_that_goes_on_names_a_settings_folder_of_its_own() {
        let home = Some(Path::new("/home/p"));
        let of = |shell, agent, config| resume(shell, home, agent, "c-1", config);
        let own = Shell::Posix;
        assert_eq!(of(own, "claude-code", None).unwrap(), "claude --resume c-1");
        assert_eq!(
            of(own, "claude-code", Some("/home/p/.claude")).unwrap(),
            "claude --resume c-1"
        );
        assert_eq!(
            of(own, "claude-code", Some("/home/p/.claude/")).unwrap(),
            "claude --resume c-1"
        );
        assert_eq!(
            of(own, "claude-code", Some("/home/p/it's $HOME")).unwrap(),
            r"CLAUDE_CONFIG_DIR='/home/p/it'\''s $HOME' claude --resume c-1"
        );
        assert_eq!(
            of(own, "codex", Some("/home/p/.claude")).unwrap(),
            "CODEX_HOME='/home/p/.claude' codex resume c-1"
        );
        assert_eq!(
            of(Shell::PowerShell, "codex", Some("/home/p/it's")).unwrap(),
            "$env:CODEX_HOME='/home/p/it''s'; codex resume c-1"
        );
        assert_eq!(of(own, "cursor", Some("/home/p/x")), None);
    }

    #[test]
    fn the_word_of_the_agent_says_how_a_conversation_ended() {
        use EndedHow::{Cleared, Closed, Switched};
        for (reason, next, how) in [
            (Some("clear"), None, Cleared),
            (Some("clear"), Some("c-2"), Cleared),
            (Some("resume"), None, Switched),
            (Some("resume"), Some("c-2"), Switched),
            (Some("prompt_input_exit"), None, Closed),
            (Some("logout"), None, Closed),
            (Some("other"), Some("c-2"), Cleared),
            (None, Some("c-2"), Cleared),
            (None, None, Closed),
        ] {
            assert_eq!(how_of(reason, next), how, "{reason:?} {next:?}");
        }
    }

    #[test]
    fn a_file_is_newer_with_a_call_or_another_process() {
        let call = CallFile {
            v: 1,
            agent: "codex".to_owned(),
            conversation: "c-1".to_owned(),
            cwd: "/work".to_owned(),
            transcript: None,
            config: None,
            process: Some(Proc { pid: 5, start: 6 }),
            called: 10,
            times: 2,
            by: callfile::By::Hook,
            joined: None,
        };
        let row = Called {
            agent: call.agent.clone(),
            conversation: call.conversation.clone(),
            workspace: "w".to_owned(),
            cwd: call.cwd.clone(),
            transcript: None,
            config: None,
            process: call.process,
            called: 10,
            since: 10,
            times: 2,
            ended: None,
            seq: 1,
        };
        assert!(!is_newer(&row, &call));
        let newer = |change: fn(&mut CallFile)| {
            let mut call = call.clone();
            change(&mut call);
            is_newer(&row, &call)
        };
        assert!(newer(|call| call.called = 11));
        assert!(newer(|call| call.times = 3));
        assert!(newer(|call| call.process = Some(Proc { pid: 7, start: 6 })));
        assert!(newer(|call| call.transcript = Some("/t".to_owned())));
        assert!(!newer(|call| call.process = None));
        assert!(!newer(|call| {
            call.called = 9;
            call.process = Some(Proc { pid: 7, start: 6 });
        }));
    }
}
