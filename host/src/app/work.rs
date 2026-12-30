//! Work that was started in the app (docs/desktop.md section 12.10): an agent in the person's folder
//! (`session.start`, or a message to a conversation that called, with which LEMON goes on: section 5.9)
//! and a Run, whose agents work in copies (`coderun.start`). The engine leads both.
//! Here is what the window needs beside a call: how many of them work (`running`), that their
//! projects are listed, and stopping them all (`app.stop`).
use super::{App, once, store};
use crate::{
    api::ApiResult,
    approval::record::next_seq,
    coderun,
    journal::{Shared, internal},
    session,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::thread;

/// Runs that work: also those that merge, verify or are applied, and one in which an agent works on after
/// another one failed. One that waits for the person does not, whether for a choice, for going on or to be
/// applied, nor does one that was interrupted.
const RUNS: &str = "(state IN ('running', 'pausing', 'applying', 'cancelling')
  OR state='blocked' AND EXISTS(SELECT 1 FROM coderun_attempts a WHERE a.run=coderuns.id
    AND a.state IN ('running', 'verifying', 'stopping')))";

/// An agent in the person's folder that has a turn, also while a request of it is open. The agents of
/// a Run are part of the Run.
const SESSIONS: &str = "s.control='driven' AND s.run IS NULL
  AND json_extract(s.process, '$.state')
    IN ('starting', 'running', 'waiting', 'pausing', 'stopping')";

/// What stopped in the middle until the person says something: it goes on where it was.
const HELD_RUNS: &str = "state IN ('paused', 'blocked')";
const HELD_SESSIONS: &str = "s.control='driven' AND s.run IS NULL
  AND json_extract(s.process, '$.state')='paused'";

/// How many pieces of work that were started in the app work now, over all projects. The host stays
/// alive while there is one (section 3.2).
pub fn running(db: &Connection) -> Result<u32> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT (SELECT count(*) FROM coderuns WHERE {RUNS})
               + (SELECT count(*) FROM sessions s WHERE {SESSIONS})"
        ))?
        .query_row([], |row| row.get(0))?)
}

/// The number of the newest change of a Run, in any project.
pub fn newest_change(db: &Connection) -> Result<i64> {
    Ok(db
        .prepare_cached("SELECT coalesce(max(seq), 0) FROM coderuns")?
        .query_row([], |row| row.get(0))?)
}

/// Whether a conversation that LEMON runs is in the middle of its work: its own turn, or its Run, also
/// while that waits for the person. It cannot be forgotten then.
pub fn goes_on(db: &Connection, session: i64) -> Result<bool> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT EXISTS(SELECT 1 FROM sessions s WHERE s.id=?1 AND ({SESSIONS} OR {HELD_SESSIONS}
               OR s.run IN (SELECT id FROM coderuns WHERE {RUNS} OR {HELD_RUNS})))"
        ))?
        .query_row([session], |row| row.get(0))?)
}

/// Whether anything that was started in the app goes on in a project.
pub fn goes_on_in(db: &Connection, project: &str) -> Result<bool> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT EXISTS(SELECT 1 FROM coderuns WHERE workspace=?1 AND ({RUNS} OR {HELD_RUNS}))
               OR EXISTS(SELECT 1 FROM sessions s WHERE s.workspace=?1
                         AND ({SESSIONS} OR {HELD_SESSIONS}))"
        ))?
        .query_row([project], |row| row.get(0))?)
}

/// Lists the projects in which work was started since they were listed last. A session and a Run are
/// the engine's own rows, so the app looks for them.
pub fn take_in(app: &App, journal: &Shared) {
    if !app.called_only || !journal.is_open() {
        return;
    }
    let _ = journal.with(|j| {
        let begun = begun(j.db()).map_err(internal)?;
        if begun.is_empty() {
            return Ok(());
        }
        j.transact(|c| {
            let seq = next_seq(c)?;
            for (project, at) in &begun {
                store::begun(c, project, *at, seq)?;
            }
            Ok(())
        })
        .map_err(internal)
    });
}

/// The projects with work that is newer than what they are listed for, each with its time. What was
/// forgotten lists none.
fn begun(db: &Connection) -> Result<Vec<(String, i64)>> {
    Ok(db
        .prepare_cached(
            "SELECT n.workspace, max(n.at) FROM (
               SELECT s.workspace, s.started at FROM sessions s INDEXED BY sessions_app
               WHERE s.origin='driven'
                 AND NOT EXISTS(SELECT 1 FROM app_forgotten f WHERE f.session=s.id)
               UNION ALL
               SELECT workspace, created_at FROM coderuns
               WHERE state NOT IN ('approved', 'rejected', 'cancelled', 'superseded')) n
             LEFT JOIN app_projects p ON p.workspace=n.workspace
             WHERE p.workspace IS NULL OR n.at>p.called GROUP BY n.workspace",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// The title of a Run: what the person called it.
pub fn title_of(db: &Connection, run: &str) -> Result<Option<String>> {
    Ok(db
        .prepare_cached("SELECT title FROM coderuns WHERE id=?1")?
        .query_row([run], |row| row.get(0))
        .optional()?)
}

// ------------------------------------------------------------------------------ stopping

/// One piece of work that is to stop.
enum Work {
    Session(i64),
    Run(String),
}

/// `app.stop`: stops what was started in the app and works now, and answers how many that were.
///
/// The number is stored with the change ID before anything stops, so a repeated change answers the
/// same and stops nothing that began later. A Run is interrupted, not cancelled: its copies stay with
/// what the agents did, and the person goes on with it or discards it. One that is being applied or
/// cancelled ends by itself in a moment.
pub fn stop(journal: &Shared, change: &str, params: &Value, now: i64) -> ApiResult<Value> {
    let mut works = Vec::new();
    let answer = once(journal, "app.stop", change, params, now, |j| {
        works = at_work(j.db()).map_err(internal)?;
        Ok(json!({ "stopped": works.len() }))
    })?;
    thread::scope(|scope| {
        for (at, work) in works.iter().enumerate() {
            let change = format!("{}-{at}", crate::domain::digest(change.as_bytes()));
            scope.spawn(move || {
                let stopped = match work {
                    Work::Session(session) => session::stop_started(journal, *session, &change),
                    Work::Run(run) => coderun::interrupt(journal, run, now),
                };
                if let Err(error) = stopped {
                    eprintln!(
                        "LEMON host: work of the app did not stop: {}",
                        error.message
                    );
                }
            });
        }
    });
    Ok(answer)
}

fn at_work(db: &Connection) -> Result<Vec<Work>> {
    let mut works = db
        .prepare(&format!(
            "SELECT s.id FROM sessions s WHERE {SESSIONS} ORDER BY s.id"
        ))?
        .query_map([], |row| Ok(Work::Session(row.get(0)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let runs = db
        .prepare(&format!("SELECT id FROM coderuns WHERE {RUNS} ORDER BY id"))?
        .query_map([], |row| Ok(Work::Run(row.get(0)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    works.extend(runs);
    Ok(works)
}
