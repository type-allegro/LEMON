//! What LEMON sees of a command once it has run (docs/extension.md section 16.1): a path outside the
//! repository that the command names, and that was changed, made or deleted while the command ran.
//! One `stat` of each named path, a few at most: no folder is walked and no file is read.
use super::{paths::Scope, rules};
use crate::filetime::FileTime;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::{
    fs::{self, Metadata},
    io::ErrorKind,
    path::Path,
};

/// What happened to a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Change {
    Changed,
    Made,
    Deleted,
}

/// A path that was written while a command ran, and when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub path: String,
    pub change: Change,
    pub at: i64,
}

/// On a file system that keeps whole seconds (`FileTime::whole`) the write can be up to a second
/// later than its time says.
const WHOLE_SECOND: i64 = 1000;
/// The clock of file times runs a tick behind.
const TICK: i64 = 20;

/// Looks at the paths a command names just before it runs, as its pre-tool hook reports it: only so
/// can a path that is gone afterwards be called deleted. Kept for this connection only.
pub(super) fn before(
    c: &Connection,
    session: i64,
    call: &str,
    at: i64,
    paths: &[String],
) -> Result<()> {
    c.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS risk_looks(
           session INTEGER NOT NULL, call TEXT NOT NULL, path TEXT NOT NULL, there INTEGER NOT NULL,
           at INTEGER NOT NULL, PRIMARY KEY(session, call, path)) WITHOUT ROWID",
    )?;
    c.execute(
        "DELETE FROM risk_looks WHERE at<?1",
        [at - 24 * 60 * 60 * 1000],
    )?;
    for path in paths {
        c.prepare_cached(
            "INSERT OR IGNORE INTO risk_looks(session, call, path, there, at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?
        .execute(params![
            session,
            call,
            path,
            fs::symlink_metadata(path).is_ok(),
            at
        ])?;
    }
    Ok(())
}

/// The paths the hook of `call` looked at, with whether each was there.
fn looked(c: &Connection, session: i64, call: &str) -> Result<Vec<(String, Option<bool>)>> {
    let kept: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM temp.sqlite_master WHERE name='risk_looks')",
        [],
        |r| r.get(0),
    )?;
    if !kept {
        return Ok(Vec::new());
    }
    let mut stmt =
        c.prepare_cached("SELECT path, there FROM risk_looks WHERE session=?1 AND call=?2")?;
    let rows = stmt.query_map(params![session, call], |r| {
        Ok((r.get(0)?, Some(r.get::<_, bool>(1)?)))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// When the command of the event `id` at `at` ran, when a report says both its start and its end.
fn run(
    c: &Connection,
    session: i64,
    (id, at): (i64, i64),
    call: Option<&str>,
) -> Result<Option<(i64, i64)>> {
    let announced: Option<i64> = match call {
        Some(call) => c
            .prepare_cached("SELECT at FROM command_starts WHERE session=?1 AND call=?2")?
            .query_row(params![session, call], |r| r.get(0))
            .optional()?,
        None => None,
    };
    let told: bool = c
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM command_ends WHERE event=?1)
               OR COALESCE((SELECT json_extract(detail, '$.durationMs') FROM events WHERE id=?1), 0)>0",
        )?
        .query_row([id], |r| r.get(0))?;
    // Without a start, the time since the event before it is no time the command ran.
    if announced.is_none() && !told {
        return Ok(None);
    }
    Ok(match crate::journal::run_of(c, session, (id, at), None)? {
        Some((start, Some(end))) => Some((announced.map_or(start, |a| a.max(start)), end)),
        _ => None,
    })
}

/// What the command of an event did outside the repository, as far as one look at each path it
/// names says it. `None` while it runs.
pub(super) fn after(
    c: &Connection,
    scope: &Scope,
    session: i64,
    event: (i64, i64),
    call: Option<&str>,
    command: &str,
) -> Result<Option<Seen>> {
    let mut paths = match call {
        Some(call) => looked(c, session, call)?,
        None => Vec::new(),
    };
    if paths.is_empty() {
        let named = rules::named_outside(scope, command);
        paths.extend(named.into_iter().map(|path| (path, None)));
    }
    if paths.is_empty() {
        return Ok(None);
    }
    let Some(ran) = run(c, session, event, call)? else {
        return Ok(None);
    };
    Ok(paths
        .iter()
        .find_map(|(path, there)| look(scope, path, *there, ran)))
}

/// When a path was last changed: on Unix its status too (a new mode, a copy that keeps the time).
fn changed(meta: &Metadata) -> Option<FileTime> {
    FileTime::changed(meta).or_else(|| meta.modified().ok().map(FileTime::of))
}

/// Whether a write at the file time `t` was one of the time from `start` to `end`.
fn during(t: FileTime, (start, end): (i64, i64)) -> bool {
    let late = if t.whole { WHOLE_SECOND } else { TICK };
    t.at + late >= start && t.at <= end
}

fn look(scope: &Scope, path: &str, there: Option<bool>, ran: (i64, i64)) -> Option<Seen> {
    let during = |t: &FileTime| during(*t, ran);
    let seen = |path: &str, change: Change, at: i64| {
        Some(Seen {
            path: path.to_owned(),
            change,
            at: at.clamp(ran.0, ran.1),
        })
    };
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            // Everybody writes into the home folder and the temporary one.
            if meta.is_dir() && scope.is_shared(path) {
                return None;
            }
            let born = meta.created().ok().map(FileTime::of).filter(during);
            if let Some(t) = born.filter(|_| there != Some(true)) {
                return seen(path, Change::Made, t.at);
            }
            let t = born.or_else(|| changed(&meta)).filter(during)?;
            seen(path, Change::Changed, t.at)
        }
        Err(e) if e.kind() == ErrorKind::NotFound && there == Some(true) => {
            let folder = Path::new(path).parent()?;
            let at = fs::symlink_metadata(folder)
                .ok()
                .and_then(|meta| changed(&meta))
                .filter(during)
                .map(|t| t.at);
            // It was there when the command began: the folder can have changed again since.
            seen(path, Change::Deleted, at.unwrap_or(ran.1))
        }
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_write_before_the_command_is_not_its_own_because_its_milliseconds_are_zero() {
        let at = |at: i64, whole: bool| FileTime { at, whole };
        // The command ran from 5.4 s to 6 s.
        let ran = (5_400, 6_000);
        // A write at 5.0001 s, on a disk that says so, was before it.
        assert!(!during(at(5_000, false), ran));
        // On a disk that keeps whole seconds it can have been at 5.5 s.
        assert!(during(at(5_000, true), ran));
        assert!(!during(at(4_000, true), ran));
        // The clock of file times runs a tick behind, and a write after the end is not the command's.
        assert!(during(at(5_390, false), ran));
        assert!(!during(at(5_370, false), ran));
        assert!(during(at(6_000, false), ran));
        assert!(!during(at(6_001, false), ran));
    }
}
