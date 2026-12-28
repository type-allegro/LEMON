//! The recorded events of a project (docs/desktop.md sections 9, 12.5 and 14.6): `app.events`.
//!
//! One `AppEvent` for each thing that happened, made from the rows the engine stores (`make`,
//! `runs`) and kept as it is answered (`keep`). Once a page asked for them they are written in the
//! commit that stores those rows, so `journal.wait` wakes the page once for both, and an answer is one
//! read of an index however long the project is.
//!
//! What other modules call:
//! - `task::of`: the step and the prompt an edit, or anything else of a session, belongs to;
//! - `keep::keep`: called by the journal before each commit.
pub mod keep;
mod make;
pub(super) use make::only_looks;
mod runs;
pub mod task;

use crate::{
    api::{ApiResult, ErrorKind, fail},
    coded::Coded,
    journal::{Shared, internal},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{Mutex, PoisonError};

/// The most events of one answer.
pub const MOST: usize = 5_000;

/// - `app_events`: the events. `body` is the `AppEvent` as it is answered, `seq` its newest change.
///   One that is made of another row than an event of the engine has the name of that row in
///   `source`. `placed` is the time it was stored with first: the pages go by it, so that an event
///   whose time is corrected later moves none of the others to a page that was read already. An event
///   that is `loose` is made again when its session changes: it has an end nobody told, which is the
///   end of its turn or its conversation, or a beginning nobody told.
/// - `app_sessions`: what the events of a session take from its conversation.
/// - `app_steps`: the step a conversation worked on from `at` on, null for none.
/// - `app_marks`: up to where the rows of a project were looked at, and by which rules its events
///   were made.
pub(crate) const TABLES: &str = "
CREATE TABLE IF NOT EXISTS app_events(
  id INTEGER PRIMARY KEY, seq INTEGER NOT NULL, workspace TEXT NOT NULL, session INTEGER,
  source TEXT, kind TEXT NOT NULL, placed INTEGER NOT NULL, at INTEGER NOT NULL,
  loose INTEGER NOT NULL, shown INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS app_events_placed ON app_events(workspace, placed, id, kind) WHERE shown=1;
CREATE INDEX IF NOT EXISTS app_events_seq ON app_events(workspace, seq) WHERE shown=1;
CREATE UNIQUE INDEX IF NOT EXISTS app_events_source ON app_events(source) WHERE source IS NOT NULL;
CREATE INDEX IF NOT EXISTS app_events_session ON app_events(session, at);
CREATE INDEX IF NOT EXISTS app_events_loose ON app_events(session) WHERE loose=1;
CREATE TABLE IF NOT EXISTS app_sessions(
  session INTEGER PRIMARY KEY, workspace TEXT NOT NULL, conversation TEXT, run TEXT,
  first INTEGER, shown INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS app_sessions_conversation ON app_sessions(workspace, conversation);
CREATE TABLE IF NOT EXISTS app_steps(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, conversation TEXT NOT NULL,
  at INTEGER NOT NULL, step TEXT);
CREATE INDEX IF NOT EXISTS app_steps_time ON app_steps(workspace, conversation, at, id);
CREATE TABLE IF NOT EXISTS app_marks(
  workspace TEXT PRIMARY KEY, seq INTEGER NOT NULL, change INTEGER NOT NULL,
  rules INTEGER NOT NULL) WITHOUT ROWID;
";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Prompt,
    Message,
    Read,
    Plan,
    Edit,
    Check,
    Run,
    Merge,
    Wait,
    Commit,
    Decision,
    Undo,
    Session,
}

impl Kind {
    fn word(self) -> &'static str {
        match self {
            Kind::Prompt => "prompt",
            Kind::Message => "message",
            Kind::Read => "read",
            Kind::Plan => "plan",
            Kind::Edit => "edit",
            Kind::Check => "check",
            Kind::Run => "run",
            Kind::Merge => "merge",
            Kind::Wait => "wait",
            Kind::Commit => "commit",
            Kind::Decision => "decision",
            Kind::Undo => "undo",
            Kind::Session => "session",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Lines {
    pub added: i64,
    pub removed: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Tests {
    pub passed: i64,
    pub total: i64,
}

/// `AppEvent` of `shared/app.ts`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AppEvent {
    /// Unique in the project over all kinds, and the same in every answer.
    pub id: i64,
    pub at: i64,
    /// When it ended; `at` for one that took no time, `None` while it goes on.
    pub until: Option<i64>,
    /// `None` for the person's own work and for what LEMON does in a Run.
    pub call: Option<String>,
    pub actor: String,
    /// The kind of the sub-agent that did it.
    pub subagent: Option<String>,
    pub kind: Kind,
    /// `None` for what cannot fail and for what goes on.
    pub ok: Option<bool>,
    /// It was not let through, so nothing of it happened: `ok` is false then.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub denied: bool,
    /// Of a prompt that the agent did not finish: when the person stopped the turn, an error did, or
    /// the conversation ended in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped: Option<i64>,
    /// Of a prompt that its agent has not confirmed in time, so it may or may not have it: `start` where
    /// it was to begin a turn, `turn` where it was written into the one that ran.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsure: Option<&'static str>,
    /// Of the first prompt of a Run, on whose track the whole work stands: when that was cut. The
    /// inner `None` says that it was not, or goes on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub whole: Option<Option<i64>>,
    /// Of a prompt of a Run: the conversations that worked at it, those that LEMON told as well.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calls: Option<Vec<String>>,
    pub text: Coded,
    /// Relative to the folder of the project, also for work in a copy of it.
    pub files: Vec<String>,
    pub created: Vec<String>,
    pub deleted: Vec<String>,
    pub lines: Option<Lines>,
    pub tests: Option<Tests>,
    pub step: Option<String>,
    pub prompt: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Asked {
    pub project: String,
    #[serde(default)]
    pub before: Option<i64>,
    #[serde(default)]
    pub after: Option<i64>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub kinds: Option<Vec<Kind>>,
}

/// `app.events`. Each answer has the oldest event first.
///
/// Without `after` it holds the newest events, or the newest of those before `before`, `more` says
/// that there are older ones, and `seq` is the journal's now. With `after` it holds what was stored
/// or changed since, the oldest change first. When that is more than `limit`, `seq` is the change up
/// to which the answer is whole, and the page asks again with it.
pub fn answer(making: &Mutex<()>, journal: &Shared, asked: &Asked) -> ApiResult<Value> {
    let limit = asked.limit.unwrap_or(MOST);
    if !(1..=MOST).contains(&limit) {
        return Err(fail(ErrorKind::Invalid, "limit must be 1 to 5000."));
    }
    if asked.before.is_some() && asked.after.is_some() {
        return Err(fail(ErrorKind::Invalid, "Give either before or after."));
    }
    if asked.after.is_some_and(|after| after < 0) {
        return Err(fail(ErrorKind::Invalid, "after must not be negative."));
    }
    {
        // Two pages that ask at once make the events once.
        let _making = making.lock().unwrap_or_else(PoisonError::into_inner);
        keep::complete(journal, &asked.project)?;
    }
    journal.with(|j| {
        // One transaction: the events and the number they are whole to are of one moment, whoever
        // writes beside this host.
        let db = j.db().unchecked_transaction().map_err(internal)?;
        let place = match asked.before {
            None => Some((i64::MAX, i64::MAX)),
            Some(id) => place_of(&db, &asked.project, id).map_err(internal)?,
        };
        let Some(place) = place else {
            return Err(fail(
                ErrorKind::Invalid,
                "before must be the id of an event of this project.",
            ));
        };
        read(&db, asked, place, limit).map_err(internal)
    })
}

/// The most events whose words are asked for at once.
const WORDS: usize = 100;

/// Whose words `app.words` is asked for.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Named {
    pub project: String,
    pub events: Vec<i64>,
}

/// `app.words` (section 14.7): instructions and messages as they were written, where an event has one
/// line of them. What is neither, or of another project, is left out.
pub fn words(journal: &Shared, named: &Named) -> ApiResult<Value> {
    if !(1..=WORDS).contains(&named.events.len()) {
        return Err(fail(
            ErrorKind::Invalid,
            "events must name 1 to 100 events.",
        ));
    }
    journal.with(|j| {
        let mut words = Vec::with_capacity(named.events.len());
        for event in &named.events {
            if let Some(text) = make::words(j.db(), &named.project, *event).map_err(internal)? {
                words.push(json!({ "event": event, "text": text }));
            }
        }
        Ok(json!({ "words": words }))
    })
}

/// The place of the event `id` among the pages. One of a project whose records were emptied has
/// nothing before it.
fn place_of(db: &Connection, project: &str, id: i64) -> Result<Option<(i64, i64)>> {
    let place = db
        .prepare_cached("SELECT placed, id FROM app_events WHERE id=?1 AND workspace=?2")?
        .query_row(params![id, project], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let empty = || -> rusqlite::Result<bool> {
        db.prepare_cached(
            "SELECT NOT EXISTS(SELECT 1 FROM app_events INDEXED BY app_events_placed
                               WHERE workspace=?1 AND shown=1)",
        )?
        .query_row([project], |row| row.get(0))
    };
    Ok(match place {
        None if empty()? => Some((i64::MIN, i64::MIN)),
        place => place,
    })
}

/// An event as it is stored: its newest change, its place in time and its text.
type Found = (i64, (i64, i64), String);

fn found(row: &Row<'_>) -> rusqlite::Result<Found> {
    Ok((row.get(0)?, (row.get(1)?, row.get(2)?), row.get(3)?))
}

fn read(db: &Connection, asked: &Asked, place: (i64, i64), limit: usize) -> Result<Value> {
    let project = &asked.project;
    let kinds = asked.kinds.as_ref().map(|kinds| {
        let words: Vec<&str> = kinds.iter().map(|kind| kind.word()).collect();
        format!(",{},", words.join(","))
    });
    // One more than asked for says whether there are more.
    let most = i64::try_from(limit)? + 1;
    let mut events: Vec<Found> = match asked.after {
        Some(after) => db
            .prepare_cached(
                "SELECT seq, at, id, body FROM app_events INDEXED BY app_events_seq
                 WHERE workspace=?1 AND shown=1 AND seq>?2
                   AND (?3 IS NULL OR instr(?3, ','||kind||',')>0)
                 ORDER BY seq LIMIT ?4",
            )?
            .query_map(params![project, after, kinds, most], found)?
            .collect::<rusqlite::Result<_>>()?,
        None => db
            .prepare_cached(
                "SELECT seq, at, id, body FROM app_events INDEXED BY app_events_placed
                 WHERE workspace=?1 AND shown=1 AND (placed, id)<(?2, ?3)
                   AND (?4 IS NULL OR instr(?4, ','||kind||',')>0)
                 ORDER BY placed DESC, id DESC LIMIT ?5",
            )?
            .query_map(params![project, place.0, place.1, kinds, most], found)?
            .collect::<rusqlite::Result<_>>()?,
    };
    let more = events.len() > limit;
    events.truncate(limit);
    let seq = match events.last() {
        Some((seq, ..)) if more && asked.after.is_some() => *seq,
        _ => super::calls::seq(db)?,
    };
    events.sort_unstable_by_key(|(_, place, _)| *place);
    let events = events
        .iter()
        .map(|(.., body)| serde_json::from_str(body))
        .collect::<serde_json::Result<Vec<Value>>>()?;
    // Moved into the answer: `json!` would copy all of them.
    let mut answer = json!({ "seq": seq, "more": more });
    answer["events"] = Value::Array(events);
    Ok(answer)
}
