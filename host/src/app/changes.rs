//! What each task changed in the folder of a project (docs/desktop.md section 12.7): `app.changes`,
//! and the files of a result that other work changed too (section 12.8). The edits themselves are read
//! by `crate::changes`, which the lines and the undo of a set go by too.
use super::{App, storage, store};
use crate::{
    api::ApiResult,
    changes::{
        data::{self, Asked, Time, internal},
        sets, uncommitted,
    },
    journal::Shared,
    revert::back::Backs,
    rpc::call,
};
use anyhow::{Result, anyhow};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// `ChangedPath` of `shared/app.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChangedPath {
    pub path: String,
    pub status: &'static str,
    pub added: i64,
    pub removed: i64,
}

/// `ChangeSet` of `shared/app.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChangeSet {
    /// The name of its track in the timeline (`events::task::Tracks`).
    pub task: String,
    /// The Run whose result it is.
    pub run: Option<String>,
    /// When it changed something last.
    pub at: i64,
    /// In the order they came; empty for the person.
    pub agents: Vec<String>,
    pub files: Vec<ChangedPath>,
    /// All of it was taken back.
    pub reverted: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Asking {
    project: String,
    since: i64,
    #[serde(default)]
    until: Option<i64>,
}

#[derive(Debug, Serialize)]
struct Changes {
    sets: Vec<ChangeSet>,
    files: Vec<ChangedPath>,
}

/// `app.changes`. The journal is held for its rows alone: git is asked and texts are compared after it.
pub fn answer(_app: &App, journal: &Shared, params: &Value, _now: i64) -> ApiResult<Value> {
    call(params, |p: Asking| {
        let time = Time::of(p.since, p.until);
        let (day, open) = journal.with(|j| {
            let c = j.db();
            let root: Option<String> = c
                .prepare_cached("SELECT root FROM workspaces WHERE id=?1")
                .map_err(internal)?
                .query_row([&p.project], |r| r.get(0))
                .optional()
                .map_err(internal)?;
            let root = root.ok_or_else(storage::unknown_project)?;
            let edits = sets::in_folder(c, &p.project, time, Asked::All).map_err(internal)?;
            Ok((
                sets::read(c, &p.project, time, &edits)?,
                uncommitted::read(c, &p.project, &root, time, &edits).map_err(internal)?,
            ))
        })?;
        Ok(Changes {
            sets: day.sets(),
            files: open.files(journal)?,
        })
    })
}

/// Those of `files`, the result of a Run, that other work in progress changed too since the copies were
/// made (section 12.8): a called conversation or work of the app that has not ended, in the folder of
/// the project or in a copy of its own. What was taken back is no change. `None` for a Run nobody knows.
pub fn shared(db: &Connection, run: &str, files: &[String]) -> Result<Option<Vec<String>>> {
    let known: Option<(String, i64)> = db
        .prepare_cached("SELECT workspace, created_at FROM coderuns WHERE id=?1")?
        .query_row([run], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((workspace, since)) = known else {
        return Ok(None);
    };
    let sessions: Vec<i64> = db
        .prepare_cached(
            "SELECT DISTINCT e.session FROM events e INDEXED BY events_kind
             JOIN sessions s ON s.id=e.session
             WHERE e.workspace=?1 AND e.kind='edit' AND e.at>=?2 AND s.run IS NOT ?3",
        )?
        .query_map(params![workspace, since, run], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut others = HashMap::new();
    for session in sessions {
        others.insert(session, in_progress(db, session)?);
    }
    if !others.values().any(|works| *works) {
        return Ok(Some(Vec::new()));
    }
    let of: HashSet<&str> = files.iter().map(String::as_str).collect();
    let mut edits = data::edits_in(db, &workspace, Time::of(since, None), Asked::All)?;
    edits.retain(|e| {
        others.get(&e.session).is_some_and(|works| *works) && of.contains(e.path.as_str())
    });
    let backs = Backs::read(db, &workspace, &edits).map_err(|e| anyhow!("{e:?}"))?;
    let touched: HashSet<&str> = edits
        .iter()
        .filter(|e| backs.of(e.event).is_none())
        .map(|e| e.path.as_str())
        .collect();
    Ok(Some(
        files
            .iter()
            .filter(|path| touched.contains(path.as_str()))
            .cloned()
            .collect(),
    ))
}

/// Whether a session belongs to work that has not ended: a called conversation, an agent that was
/// started in the app, or a Run that was not decided yet.
fn in_progress(db: &Connection, session: i64) -> Result<bool> {
    let Some(of) = store::conversation_of(db, session)? else {
        return Ok(false);
    };
    if let Some(called) = store::called(db, &of.agent, &of.conversation)? {
        return Ok(called.ended.is_none());
    }
    Ok(db
        .prepare_cached(
            "SELECT CASE WHEN s.run IS NULL THEN s.state<>'ended'
               ELSE EXISTS(SELECT 1 FROM coderuns r WHERE r.id=s.run
                 AND r.state NOT IN ('approved', 'rejected', 'cancelled', 'superseded')) END
             FROM sessions s WHERE s.id=?1",
        )?
        .query_row([session], |r| r.get(0))?)
}
