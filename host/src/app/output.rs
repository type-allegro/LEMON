//! `app.output`: the output of a command, read from the record of its conversation at the request
//! (docs/inside.md section 10). Nothing runs for it and nothing is stored. A check that the person ran
//! has no conversation: LEMON told its end, and that is what is answered.
use super::storage::unknown_project;
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
    journal::{Journal, Shared, internal},
    transcript::output::{Output, Unread, files, read},
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

/// A request ends within 5 s, with what the journal takes before and after the record is read.
const WITHIN: Duration = Duration::from_millis(4_000);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Asked {
    pub project: String,
    pub event: i64,
}

/// Where the output of a command is looked for.
struct Record {
    tool: String,
    files: Vec<PathBuf>,
    /// The names of its call.
    calls: Vec<String>,
    command: Option<String>,
    /// Nobody told its end.
    runs: bool,
}

/// An event of the window, with the engine's event it was made of.
struct Row {
    kind: String,
    /// It was made of a row that is no event of a conversation.
    is_own: bool,
    engine: Option<String>,
    session: Option<i64>,
    actor: Option<String>,
    detail: Option<String>,
    call: Option<String>,
    runs: bool,
}

enum Place {
    Kept(Output),
    Record(Record),
}

pub fn answer(journal: &Shared, asked: &Asked) -> ApiResult<Output> {
    let until = Instant::now() + WITHIN;
    let record = match journal.with(|j| place(j, asked))? {
        Place::Kept(output) => return Ok(output),
        Place::Record(record) => record,
    };
    let mut is_there = false;
    for path in &record.files {
        match read(path, &record.tool, &record.calls, until) {
            Ok(Some(output)) => return Ok(output),
            Ok(None) => is_there = true,
            Err(Unread::Gone) => {}
            Err(Unread::Late) => return Err(slow()),
            Err(Unread::System) => return Err(unreadable()),
        }
    }
    if !is_there {
        return Err(gone());
    }
    // Codex writes a command into its record when it is over.
    if record.runs {
        return Ok(Output {
            command: record.command,
            ..Output::default()
        });
    }
    Err(missing())
}

/// The command of an event of the project, as the journal has it.
fn place(j: &Journal, asked: &Asked) -> ApiResult<Place> {
    let db = j.db();
    let known: bool = db
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)")
        .and_then(|mut read| read.query_row([&asked.project], |row| row.get(0)))
        .map_err(internal)?;
    if !known {
        return Err(unknown_project());
    }
    let row = db
        .prepare_cached(
            "SELECT a.kind, a.source IS NOT NULL, e.kind, e.session, e.actor, e.detail, e.call,
               EXISTS(SELECT 1 FROM command_ends k WHERE k.event=e.id AND k.at IS NULL)
             FROM app_events a LEFT JOIN events e ON e.id=a.id AND a.source IS NULL
             WHERE a.id=?1 AND a.workspace=?2 AND a.shown=1",
        )
        .and_then(|mut read| {
            read.query_row(params![asked.event, asked.project], |row| {
                Ok(Row {
                    kind: row.get(0)?,
                    is_own: row.get(1)?,
                    engine: row.get(2)?,
                    session: row.get(3)?,
                    actor: row.get(4)?,
                    detail: row.get(5)?,
                    call: row.get(6)?,
                    runs: row.get(7)?,
                })
            })
            .optional()
        })
        .map_err(internal)?;
    let row = row.ok_or_else(unknown)?;
    if row.kind != "run" && row.kind != "check" {
        return Err(no_command());
    }
    // The checks of work in a copy are LEMON's own, and no conversation has them.
    if row.is_own {
        return Err(no_record());
    }
    // Another tool of the agent is told as a `run` too.
    let (Some("command"), Some(session), Some(tool)) =
        (row.engine.as_deref(), row.session, row.actor)
    else {
        return Err(no_command());
    };
    let detail: Value = row
        .detail
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if tool == "person" {
        return Ok(Place::Kept(kept(&detail, row.runs)));
    }
    let mut read = db
        .prepare_cached(
            "SELECT call FROM calls WHERE session=?1 AND event=?2 AND instr(call, char(10))=0",
        )
        .map_err(internal)?;
    let calls = read.query_map([session, asked.event], |row| row.get(0));
    let mut calls: Vec<String> = calls.and_then(Iterator::collect).map_err(internal)?;
    let own = row
        .call
        .filter(|call| !call.is_empty() && !calls.contains(call));
    calls.extend(own);
    Ok(Place::Record(Record {
        tool,
        files: files(j, session)?,
        calls,
        command: detail["command"].as_str().map(str::to_owned),
        runs: row.runs,
    }))
}

/// A check of the person, as LEMON told its end.
fn kept(detail: &Value, runs: bool) -> Output {
    let mut output = Output {
        command: detail["command"].as_str().map(str::to_owned),
        exit: detail["exitCode"].as_i64(),
        took: detail["durationMs"].as_i64(),
        ..Output::default()
    };
    if let Some(all) = detail["output"].as_str().filter(|_| !runs) {
        output.wrote(all);
    }
    output
}

fn unknown() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "output.refused.unknown",
            json!({}),
            "This event is not in the project any more."
        ),
    )
}

fn no_command() -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "output.refused.noCommand",
            json!({}),
            "Only a command has an output."
        ),
    )
}

fn no_record() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "output.refused.noRecord",
            json!({}),
            "LEMON ran this check itself. No conversation has its output."
        ),
    )
}

fn gone() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "output.refused.gone",
            json!({}),
            "The record of this conversation is not on this computer any more."
        ),
    )
}

fn missing() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "output.refused.missing",
            json!({}),
            "The record of this conversation does not have this command."
        ),
    )
}

fn slow() -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "output.refused.slow",
            json!({}),
            "The record of this conversation could not be read within 5 seconds."
        ),
    )
}

fn unreadable() -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "output.refused.unreadable",
            json!({}),
            "LEMON cannot read the record of this conversation."
        ),
    )
}
