//! What the window shows (docs/desktop.md section 9.1): `app.state` and the calls in it.
//!
//! Each answer is read whole from the store and compared with the last one, part by part. So a part
//! that changed is never left out, whichever row, folder or file changed it, and one that did not is.
use super::{
    App, callfile, calls,
    model::{
        AppRequest, AppState, Call, CallEnd, CallState, EndedHow, Origin, Project, ReachBy,
        RequestState, agent_name, call_id,
    },
    projects, reach, requests,
    store::{self, Called},
    work,
};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    approval::record::next_seq,
    coded::Coded,
    coderun,
    hook::words,
    journal::{ENDED_AFTER, Journal, Shared, internal, is_title_of, title_line},
    plan::{self, Plan},
    session::{self, SessionBrief},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row};
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::PoisonError,
    time::Duration,
};

// ------------------------------------------------------------------------------ the calls

/// How far the first lines of a transcript were read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Read {
    /// Up to here they are the first lines: the size of the file when the host saw it first.
    Until(u64),
    /// They were read once. What comes later is no part of them.
    Whole,
}

/// The conversations whose first lines are read, or were, by the name of the call.
#[derive(Default)]
pub struct Reading(HashMap<String, Read>);

impl Reading {
    /// The part of the first lines that was read, `None` when all were. It never goes back to a
    /// number (docs/desktop.md section 6.2).
    fn share(&mut self, call: &str, transcript: Option<&Transcript>) -> Option<f64> {
        let known = self.0.get(call).copied();
        if known == Some(Read::Whole) {
            return None;
        }
        let read = transcript.map_or(0, |of| of.read);
        let until = match known {
            Some(Read::Until(until)) => until,
            _ => transcript
                .and_then(|of| std::fs::metadata(&of.path).ok())
                .map_or(0, |meta| meta.len()),
        };
        if read >= until {
            self.0.insert(call.to_owned(), Read::Whole);
            return None;
        }
        self.0.insert(call.to_owned(), Read::Until(until));
        #[allow(clippy::cast_precision_loss)]
        Some(read as f64 / until as f64)
    }

    fn is_whole(&self, call: &str) -> bool {
        self.0.get(call) == Some(&Read::Whole)
    }

    /// Keeps nothing of a call that is not called any more.
    fn retain(&mut self, calls: &[Call]) {
        if self.0.len() > calls.len() {
            let called: BTreeSet<&str> = calls.iter().map(|call| call.id.as_str()).collect();
            self.0.retain(|call, _| called.contains(call.as_str()));
        }
    }
}

struct Transcript {
    path: PathBuf,
    /// The place it was read to.
    read: u64,
}

/// A call with what the files beside the store have to say yet.
struct Found {
    call: Call,
    transcript: Option<Transcript>,
    session: Option<SessionBrief>,
}

/// The engine's session of a conversation, as far as a call shows it.
struct Engine {
    id: i64,
    /// Its title, `None` until it has one.
    title: Option<String>,
    state: String,
    updated: i64,
    /// When it ended, as far as it did.
    ended: i64,
    /// It was started in the app.
    started: bool,
    run: Option<String>,
    /// The state of its process, for one that LEMON leads.
    led: Option<String>,
}

const ENGINE: &str = "SELECT id, CASE WHEN title_set<>0 THEN title END, state, updated,
  coalesce(ended, updated), origin='driven', run,
  CASE WHEN control='driven' THEN json_extract(process, '$.state') END FROM sessions";

impl Engine {
    fn read(row: &Row<'_>) -> rusqlite::Result<Engine> {
        Ok(Engine {
            id: row.get(0)?,
            title: row.get(1)?,
            state: row.get(2)?,
            updated: row.get(3)?,
            ended: row.get(4)?,
            started: row.get(5)?,
            run: row.get(6)?,
            led: row.get(7)?,
        })
    }

    /// The Run it works for now.
    fn newest(&self, db: &Connection) -> Result<Option<String>> {
        let run = self.run.as_deref();
        run.map(|run| coderun::newest(db, run)).transpose()
    }

    /// How the work of an agent that LEMON started ended, `None` while it goes on.
    fn over(&self) -> Option<CallEnd> {
        let how = match (self.led.as_deref(), self.state.as_str()) {
            (Some(process), _) => EndedHow::of_process(process)?,
            (None, "ended") => EndedHow::Closed,
            _ => return None,
        };
        Some(CallEnd {
            at: self.ended,
            how,
        })
    }
}

/// What is known of a conversation: that it called LEMON, its session, or both.
struct Known {
    agent: String,
    conversation: String,
    project: String,
    /// When it called last, or was started in the app.
    at: i64,
    called: Option<Called>,
    engine: Option<Engine>,
}

/// The conversations of a project, or of all, the last call first: those that called LEMON and those
/// that were started in it. One that did both is there once.
fn known(db: &Connection, project: Option<&str>) -> Result<Vec<Known>> {
    let mut all = Vec::new();
    let mut seen = BTreeSet::new();
    let sql = format!("{ENGINE} WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1");
    for row in store::all_called(db, project)? {
        let engine = db
            .prepare_cached(&sql)?
            .query_row([&row.agent, &row.conversation], Engine::read)
            .optional()?;
        seen.extend(engine.as_ref().map(|engine| engine.id));
        all.push(Known {
            agent: row.agent.clone(),
            conversation: row.conversation.clone(),
            project: row.workspace.clone(),
            at: row.called,
            called: Some(row),
            engine,
        });
    }
    for session in store::all_started(db, project)? {
        if seen.contains(&session) {
            continue;
        }
        let (agent, name, project, at): (String, Option<String>, String, i64) = db
            .prepare_cached(
                "SELECT actor, agent_session, workspace, started FROM sessions WHERE id=?1",
            )?
            .query_row([session], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?;
        all.push(Known {
            agent,
            conversation: store::name_of(session, name),
            project,
            at,
            called: None,
            engine: Some(
                db.prepare_cached(&format!("{ENGINE} WHERE id=?1"))?
                    .query_row([session], Engine::read)?,
            ),
        });
    }
    all.sort_by(|a, b| (b.at, &a.agent, &a.conversation).cmp(&(a.at, &b.agent, &b.conversation)));
    Ok(all)
}

/// The calls of a project, or all, the last call first. `requests` says which of them wait, and
/// `reading` whose transcript is still of interest.
fn find_calls(
    j: &Journal,
    called_only: bool,
    project: Option<&str>,
    requests: &[AppRequest],
    reading: &Reading,
    now: i64,
) -> Result<Vec<Found>> {
    let db = j.db();
    let home = calls::home();
    known(db, project)?
        .into_iter()
        .map(|known| {
            let id = call_id(&known.agent, &known.conversation);
            let engine = known.engine.as_ref();
            let waits = requests.iter().any(|request| {
                request.state == RequestState::Open
                    && !request.goes_on
                    && (request.call.as_deref() == Some(&id)
                        || request.session.is_some()
                            && request.session == engine.map(|engine| engine.id))
            });
            let ended = match &known.called {
                // LEMON went on with it, and its agent runs.
                Some(_) if engine.is_some_and(|e| e.led.is_some() && e.over().is_none()) => None,
                Some(row) => row.ended.map(|(at, how)| CallEnd { at, how }),
                None => engine.and_then(Engine::over),
            };
            let state = match engine {
                _ if ended.is_some() => CallState::Ended,
                _ if waits => CallState::Waiting,
                Some(engine) if works(db, engine, now)? => CallState::Working,
                _ => CallState::Idle,
            };
            let transcript = match &known.called {
                Some(row) if !reading.is_whole(&id) => transcript(db, row, engine)?,
                _ => None,
            };
            let run = engine
                .map(|engine| engine.newest(db))
                .transpose()?
                .flatten();
            // A copy is removed with its Run, and a conversation has a name for the agent's own
            // program only when the agent gave it one.
            let resume = if run.is_some() || known.conversation.starts_with(store::UNNAMED) {
                None
            } else {
                calls::resume(
                    calls::Shell::OWN,
                    home.as_deref(),
                    &known.agent,
                    &known.conversation,
                    known.called.as_ref().and_then(|row| row.config.as_deref()),
                )
            };
            let origin = if engine.is_some_and(|engine| engine.started) {
                Origin::App
            } else {
                Origin::Called
            };
            let session = engine
                .map(|engine| session::brief(j, engine.id, called_only))
                .transpose()
                .map_err(|error| anyhow::anyhow!(error.message))?;
            let is_over = match engine {
                Some(engine) if engine.run.is_some() => coderun::is_over(db, engine.id)?,
                _ => false,
            };
            let call = Call {
                title: title(db, &known.agent, engine, run.as_deref())?,
                session: engine.map(|engine| engine.id),
                state,
                called: known.at,
                ended,
                limit: engine
                    .map(|engine| calls::limit(db, engine.id))
                    .transpose()?
                    .flatten(),
                resume,
                reading: None,
                reach: reach::reach(session.as_ref(), is_over, now),
                origin,
                run,
                project: known.project,
                agent: known.agent,
                conversation: known.conversation,
                id,
            };
            Ok(Found {
                call,
                transcript,
                session,
            })
        })
        .collect()
}

/// Whether the agent has a turn (section 6.6): of one that LEMON leads, its process says it. A
/// session that did nothing for hours is not at work,
/// and neither is one that was only opened again: its last turn is over and no new one began.
fn works(db: &Connection, session: &Engine, now: i64) -> Result<bool> {
    if let Some(led) = &session.led {
        return Ok(matches!(
            led.as_str(),
            "starting" | "running" | "waiting" | "pausing" | "stopping"
        ));
    }
    if session.state != "running" || now.saturating_sub(session.updated) >= ENDED_AFTER {
        return Ok(false);
    }
    Ok(!session::only_opened(db, session.id)?)
}

/// How many prompts are looked at for a title: a person can call more than once before they ask.
const PROMPTS: i64 = 5;

/// The title of the conversation that a session belongs to (docs/desktop.md section 9.1).
pub fn title_of(db: &Connection, session: i64) -> Result<String> {
    let agent: String = db
        .prepare_cached("SELECT actor FROM sessions WHERE id=?1")?
        .query_row([session], |row| row.get(0))?;
    let engine = db
        .prepare_cached(&format!("{ENGINE} WHERE id=?1"))?
        .query_row([session], Engine::read)?;
    title(db, &agent, Some(&engine), engine.newest(db)?.as_deref())
}

/// What the person called the work it was started for, else the title the agent gave, else the first
/// words of the first instruction, else the agent's name. `run` is the Run it works for.
fn title(
    db: &Connection,
    agent: &str,
    engine: Option<&Engine>,
    run: Option<&str>,
) -> Result<String> {
    if let Some(run) = run
        && let Some(title) = work::title_of(db, run)?
    {
        return Ok(title);
    }
    if let Some(engine) = engine {
        let mut prompts = db.prepare_cached(
            "SELECT detail FROM events WHERE session=?1 AND kind='prompt' ORDER BY at, id LIMIT ?2",
        )?;
        let prompts: Vec<String> = prompts
            .query_map([engine.id, PROMPTS], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        let prompts: Vec<String> = prompts
            .iter()
            .filter_map(|detail| serde_json::from_str::<Value>(detail).ok())
            .filter_map(|detail| detail["text"].as_str().map(str::to_owned))
            .collect();
        // Until the agent names its conversation, the engine names it after the first prompt.
        let title = engine.title.as_ref().filter(|title| {
            !title.trim().is_empty() && !prompts.iter().any(|text| is_title_of(title, text))
        });
        let asked = || prompts.iter().find_map(|text| words::beside(text, agent));
        if let Some(title) = title.cloned().or_else(|| asked().map(title_line)) {
            return Ok(title);
        }
    }
    Ok(agent_name(agent).to_owned())
}

/// The transcript of the conversation itself, not one of its subagents: the file the call names,
/// or the one of the engine's that carries the conversation's name.
fn transcript(
    db: &Connection,
    row: &Called,
    engine: Option<&Engine>,
) -> Result<Option<Transcript>> {
    let mut own = None;
    if let Some(engine) = engine {
        let mut stmt = db.prepare_cached(
            "SELECT path, offset FROM transcripts WHERE session=?1 ORDER BY path",
        )?;
        let files = stmt.query_map([engine.id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        for file in files {
            let (path, read) = file?;
            let named = Path::new(&path)
                .file_stem()
                .is_some_and(|stem| stem.to_string_lossy().ends_with(&row.conversation));
            if named || row.transcript.as_deref() == Some(&path) {
                own = Some(Transcript {
                    path: PathBuf::from(path),
                    read: u64::try_from(read).unwrap_or(0),
                });
            }
        }
    }
    Ok(own.or_else(|| {
        row.transcript.as_ref().map(|path| Transcript {
            path: PathBuf::from(path),
            read: 0,
        })
    }))
}

fn finish_calls(journal: &Shared, found: Vec<Found>, reading: &mut Reading) -> Vec<Call> {
    let finish = |found: Found| Call {
        reading: reading.share(&found.call.id, found.transcript.as_ref()),
        reach: match &found.session {
            Some(brief) => reach::beside(found.call.reach, brief, session::holds(journal, brief)),
            None => found.call.reach,
        },
        ..found.call
    };
    found.into_iter().map(finish).collect()
}

/// `call.list`.
pub fn list(app: &App, journal: &Shared, project: Option<&str>, now: i64) -> ApiResult<Vec<Call>> {
    let mut memo = app.memo.lock().unwrap_or_else(PoisonError::into_inner);
    let found = journal.with(|j| {
        requests::list(j.db(), now)
            .and_then(|requests| {
                let called_only = journal.called_only();
                find_calls(j, called_only, project, &requests, &memo.reading, now)
            })
            .map_err(internal)
    })?;
    Ok(finish_calls(journal, found, &mut memo.reading))
}

/// One project as the window shows it.
pub fn project(journal: &Shared, id: &str, now: i64) -> ApiResult<Option<Project>> {
    let listed = journal.with(|j| {
        requests::list(j.db(), now)
            .and_then(|requests| projects::listed(j.db(), &requests))
            .map_err(internal)
    })?;
    Ok(listed
        .into_iter()
        .find(|project| project.id == id)
        .map(|mut project| {
            projects::look_at_folders(std::slice::from_mut(&mut project));
            project
        }))
}

// ------------------------------------------------------------------------------ the answer

/// A part as it was answered last.
struct Part<T> {
    value: T,
    /// The journal's sequence number at which it was seen to be so first.
    since: i64,
    /// It changed while that number stood still: who asked at it may have seen the one before.
    beside: bool,
}

impl<T> Part<T> {
    /// Whether it was seen first at `seq` by the second one who asked there.
    fn is_beside(part: &Option<Self>, seq: i64) -> bool {
        part.as_ref()
            .is_some_and(|part| part.beside && part.since == seq)
    }

    /// Whether who asked at `after` may not have it.
    fn is_news(&self, after: Option<i64>) -> bool {
        after.is_none_or(|after| self.since > after || self.beside && self.since == after)
    }
}

/// Keeps `value` and says whether it changed after `after`.
fn changed<T: PartialEq>(
    part: &mut Option<Part<T>>,
    value: T,
    seq: i64,
    last: i64,
    after: Option<i64>,
) -> bool {
    match part {
        Some(part) if part.value == value => part.is_news(after),
        _ => {
            *part = Some(Part {
                value,
                since: seq,
                beside: part.is_some() && seq == last,
            });
            true
        }
    }
}

/// The plan of a project as it was answered last.
#[derive(Default)]
struct Drawn {
    /// The journal's sequence number when it was read last. Answers about other projects come between.
    read: i64,
    part: Option<Part<Option<Plan>>>,
}

/// What the window was told last.
#[derive(Default)]
pub struct Memo {
    seq: i64,
    projects: Option<Part<Vec<Project>>>,
    calls: Option<Part<Vec<Call>>>,
    requests: Option<Part<Vec<AppRequest>>>,
    /// By project.
    plans: HashMap<String, Drawn>,
    running: Option<Part<u32>>,
    runs: Option<Part<i64>>,
    records: Option<Part<Option<Coded>>>,
    reading: Reading,
    /// `watch` said that something changed, and the window did not ask since.
    told: bool,
}

/// `app.state`.
pub fn state(
    app: &App,
    journal: &Shared,
    project: Option<&str>,
    after: Option<i64>,
    now: i64,
) -> ApiResult<AppState> {
    if after.is_some_and(|after| after < 0) {
        return Err(fail(ErrorKind::Invalid, "after must not be negative."));
    }
    work::take_in(app, journal);
    calls::follow_lemon(journal, now);
    // Held to the end, so that two answers are not compared in the wrong order.
    let mut memo = app.memo.lock().unwrap_or_else(PoisonError::into_inner);
    let memo = &mut *memo;
    let (seq, mut projects, found, requests, plan, (running, runs)) = journal.with(|j| {
        let db = j.db();
        (|| -> Result<_> {
            // First, so that no part is older than the number it is answered with.
            let seq = j.newest()?;
            let requests = requests::list(db, now)?;
            let plan = match project {
                Some(project)
                    if memo
                        .plans
                        .get(project)
                        .is_none_or(|drawn| drawn.read != seq) =>
                {
                    Some(plan::store::current(db, project)?)
                }
                // A plan of hundreds of steps is not read again while nothing was stored.
                _ => None,
            };
            Ok((
                seq,
                projects::listed(db, &requests)?,
                find_calls(
                    j,
                    journal.called_only(),
                    None,
                    &requests,
                    &memo.reading,
                    now,
                )?,
                requests,
                plan,
                (work::running(db)?, work::newest_change(db)?),
            ))
        })()
        .map_err(internal)
    })?;
    projects::look_at_folders(&mut projects);
    let calls = finish_calls(journal, found, &mut memo.reading);
    memo.reading.retain(&calls);
    let last = std::mem::replace(&mut memo.seq, seq);
    memo.told = false;
    let mut answer = AppState {
        seq,
        ..AppState::default()
    };
    if changed(&mut memo.projects, projects, seq, last, after) {
        answer.projects = memo.projects.as_ref().map(|part| part.value.clone());
    }
    if changed(&mut memo.calls, calls, seq, last, after) {
        answer.calls = memo.calls.as_ref().map(|part| part.value.clone());
    }
    if changed(&mut memo.requests, requests, seq, last, after) {
        answer.requests = memo.requests.as_ref().map(|part| part.value.clone());
    }
    if let Some(project) = project {
        let Drawn { read, part } = memo.plans.entry(project.to_owned()).or_default();
        // Compared with its own last answer: the one before may have been about another project.
        let last = std::mem::replace(read, seq);
        let is_news = match (&part, plan) {
            (_, Some(plan)) => changed(part, plan, seq, last, after),
            (Some(part), None) => part.is_news(after),
            (None, None) => false,
        };
        if is_news {
            answer.plan = part.as_ref().map(|part| part.value.clone());
        }
    }
    if changed(&mut memo.running, running, seq, last, after) {
        answer.running = memo.running.as_ref().map(|part| part.value);
    }
    if changed(&mut memo.runs, runs, seq, last, after) {
        answer.runs = memo.runs.as_ref().map(|part| part.value);
    }
    if changed(&mut memo.records, journal.records(), seq, last, after) {
        answer.records = memo.records.as_ref().map(|part| part.value.clone());
    }
    Ok(answer)
}

/// Wakes the window for what changes without a row that says so: a request that ended leaves the
/// list after a while (section 7.8), the first lines of a transcript were read, a pause holds from now
/// on (docs/inside.md section 3), a folder has another branch or git said which repository it is of.
/// `all` looks at the folder of each project, else only at the one on screen.
pub fn watch(app: &App, journal: &Shared, shown: Option<&str>, all: bool, now: i64) {
    let mut memo = app.memo.lock().unwrap_or_else(PoisonError::into_inner);
    let memo = &mut *memo;
    let (Some(projects), Some(calls), Some(requests)) =
        (&memo.projects, &memo.calls, &memo.requests)
    else {
        return;
    };
    if memo.told {
        return;
    }
    // The program of the window asks as well as its page. What one of them saw first is no news for
    // this look, and the other one has the answer from before.
    let seen = Part::is_beside(&memo.projects, memo.seq)
        || Part::is_beside(&memo.calls, memo.seq)
        || Part::is_beside(&memo.requests, memo.seq);
    let first = projects.value.first().filter(|_| seen);
    let mut moved: BTreeSet<String> = projects
        .value
        .iter()
        .filter(|project| all || shown == Some(&project.id))
        .filter(|project| {
            projects::folder(&project.root) != (project.git, project.branch.clone())
                || projects::repo(&project.root, Duration::ZERO) != project.repo
        })
        .chain(first)
        .map(|project| project.id.clone())
        .collect();
    if requests
        .value
        .iter()
        .any(|request| request.state == RequestState::Ended)
    {
        let Ok(left) = journal.with(|j| requests::list(j.db(), now).map_err(internal)) else {
            return;
        };
        let gone = |request: &&AppRequest| !left.contains(request);
        moved.extend(
            requests
                .value
                .iter()
                .filter(gone)
                .map(|request| request.project.clone()),
        );
    }
    if calls.value.iter().any(|call| call.reading.is_some()) {
        let Ok(found) = journal.with(|j| {
            let called_only = journal.called_only();
            find_calls(j, called_only, None, &requests.value, &memo.reading, now).map_err(internal)
        }) else {
            return;
        };
        for call in finish_calls(journal, found, &mut memo.reading) {
            let before = calls.value.iter().find(|before| before.id == call.id);
            if before.is_some_and(|before| before.reading != call.reading) {
                moved.insert(call.project);
            }
        }
    }
    // The hook before the first tool call of a conversation says only in a file that it ran.
    moved.extend(
        calls
            .value
            .iter()
            .filter(|call| {
                call.reach.by == ReachBy::None
                    && callfile::holds(journal.root(), &call.agent, &call.conversation)
            })
            .map(|call| call.project.clone()),
    );
    if moved.is_empty() {
        return;
    }
    let told = journal.with(|j| {
        j.transact(|c| {
            let seq = next_seq(c)?;
            for project in &moved {
                store::touch_project(c, project, seq)?;
            }
            Ok(())
        })
        .map_err(internal)
    });
    memo.told = told.is_ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_is_left_out_only_when_it_did_not_change_since() {
        let mut part = None;
        assert!(changed(&mut part, 1, 10, 0, None));
        assert!(!changed(&mut part, 1, 10, 10, Some(10)));
        assert!(changed(&mut part, 1, 12, 10, Some(9)), "asked before it");
        assert!(changed(&mut part, 2, 12, 12, Some(12)), "it just changed");
        assert!(
            changed(&mut part, 2, 12, 12, Some(12)),
            "another one who asked at 12 may have the old value"
        );
        assert!(!changed(&mut part, 2, 13, 12, Some(13)));
        assert!(changed(&mut part, 3, 14, 13, Some(13)));
        assert!(!changed(&mut part, 3, 14, 14, Some(14)));
        assert!(changed(&mut part, 3, 14, 14, None));
    }

    #[test]
    fn the_first_lines_are_read_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("c-1.jsonl");
        std::fs::write(&path, "0123456789").unwrap();
        let at = |read| Transcript {
            path: path.clone(),
            read,
        };
        let mut reading = Reading::default();
        assert_eq!(reading.share("a", Some(&at(0))), Some(0.0));
        assert_eq!(reading.share("a", Some(&at(4))), Some(0.4));
        // The agent writes on. What comes now is no part of the first lines.
        std::fs::write(&path, "0123456789 and more").unwrap();
        assert_eq!(reading.share("a", Some(&at(5))), Some(0.5));
        assert_eq!(reading.share("a", Some(&at(10))), None);
        assert_eq!(reading.share("a", Some(&at(0))), None, "it never goes back");
        assert_eq!(reading.share("b", None), None, "nobody knows a transcript");
    }
}
