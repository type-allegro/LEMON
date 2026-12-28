//! Sessions an import still fills (docs/extension.md section 11.5). A long transcript is stored in
//! slices, and others read the journal between two of them. The session it tells of is over, so it
//! is an ended one from its first slice on: after a slice the state its lines gave it is put aside
//! in `imports` and the session ends, and the next slice goes on from the state put aside. A session
//! the journal knew before, or one another channel reports meanwhile, has a state of its own, and
//! only the row is kept for it. A host that stops leaves the row, and the reader of the next host
//! reads the rest.
use crate::{
    api::ApiResult,
    journal::{Journal, internal},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::path::PathBuf;

/// The `last` of a session the journal knew before the import.
const KNOWN: i64 = 0;

/// An import adds what the transcript at `path` holds to `session`, which the journal knows. Where
/// an import of it was left half way, this one goes on with it.
pub fn begin_known(c: &Connection, session: i64, path: &str) -> Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO imports(session, path, last) VALUES (?1, ?2, ?3)",
        params![session, path, KNOWN],
    )?;
    Ok(())
}

/// An import fills `session` from the transcript at `path`, whose last line is of `last`.
pub fn begin(c: &Connection, session: i64, path: &str, last: i64) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO imports(session, path, last) VALUES (?1, ?2, ?3)",
        params![session, path, last],
    )?;
    Ok(())
}

/// Every line of its transcript is stored. Returns whether an import filled the session until now.
pub fn done(c: &Connection, session: i64) -> Result<bool> {
    let Some(aside) = aside(c, session)? else {
        return Ok(false);
    };
    let alone = is_alone(c, session, &aside)?;
    c.execute("DELETE FROM imports WHERE session=?1", [session])?;
    if !alone {
        came_back(c, session)?;
    }
    if !alone && aside.last != KNOWN {
        // The last turn of the transcript ended with it, not with what the agent did next.
        c.execute(
            "UPDATE episodes SET state=CASE state WHEN 'running' THEN 'done' ELSE state END,
               ended=?2, seq=?3
             WHERE id=(SELECT id FROM episodes WHERE session=?1 AND started<=?2
                       ORDER BY started DESC, id DESC LIMIT 1)
               AND (ended>?2 OR (state='running' AND EXISTS(
                 SELECT 1 FROM events WHERE session=?1 AND kind='session' AND at>?2)))",
            params![session, aside.last, next_seq(c)?],
        )?;
    }
    Ok(alone)
}

/// The agent that came back during the import did so in the turn stored last by then, or in none before the
/// first slice: its start goes to the last turn before it, now that every turn is there. A turn that began in the same
/// millisecond and was stored after it is what the person sent next.
fn came_back(c: &Connection, session: i64) -> Result<()> {
    let moved: Vec<(i64, i64)> = c
        .prepare_cached(
            "SELECT id, turn FROM (SELECT e.id, e.episode,
               (SELECT p.id FROM episodes p WHERE p.session=e.session AND p.started<=e.at
                  AND (p.started<e.at OR p.id<=e.episode)
                ORDER BY p.started DESC, p.id DESC LIMIT 1) AS turn
             FROM events e WHERE e.session=?1 AND e.kind='session'
               AND json_extract(e.detail, '$.phase')='start')
             WHERE turn IS NOT NULL AND turn IS NOT episode",
        )?
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (event, turn) in moved {
        c.execute(
            "UPDATE events SET episode=?2, seq=?3 WHERE id=?1",
            params![event, turn, next_seq(c)?],
        )?;
    }
    Ok(())
}

/// A session whose import has not ended.
pub struct Open {
    pub session: i64,
    pub actor: String,
    pub path: PathBuf,
}

pub fn open(c: &Connection) -> Result<Vec<Open>> {
    Ok(c.prepare_cached(
        "SELECT i.session, s.actor, i.path FROM imports i JOIN sessions s ON s.id=i.session
         ORDER BY i.session",
    )?
    .query_map([], |r| {
        Ok(Open {
            session: r.get(0)?,
            actor: r.get(1)?,
            path: PathBuf::from(r.get::<_, String>(2)?),
        })
    })?
    .collect::<rusqlite::Result<_>>()?)
}

/// The time of the last line, and what the lines stored so far say of the session.
struct Aside {
    last: i64,
    state: Option<String>,
    updated: Option<i64>,
    ended: Option<i64>,
    episode: Option<i64>,
}

fn aside(c: &Connection, session: i64) -> Result<Option<Aside>> {
    Ok(c.prepare_cached(
        "SELECT last, state, updated, ended, episode FROM imports WHERE session=?1",
    )?
    .query_row([session], |r| {
        Ok(Aside {
            last: r.get(0)?,
            state: r.get(1)?,
            updated: r.get(2)?,
            ended: r.get(3)?,
            episode: r.get(4)?,
        })
    })
    .optional()?)
}

/// Whether only the import tells of the session. Once its agent runs again and reports it on
/// another channel, the word of that one on its state counts.
fn is_alone(c: &Connection, session: i64, aside: &Aside) -> Result<bool> {
    if aside.last == KNOWN {
        return Ok(false);
    }
    Ok(c.prepare_cached(
        "SELECT NOT EXISTS(SELECT 1 FROM session_channels WHERE session=?1 AND channel<>'import')",
    )?
    .query_row([session], |r| r.get(0))?)
}

/// Whether the agent went on with the session an import still fills, as another channel tells: every
/// line the import reads is older than that.
pub fn outlived(c: &Connection, session: i64) -> Result<bool> {
    Ok(match aside(c, session)? {
        Some(aside) => aside.last != KNOWN && !is_alone(c, session, &aside)?,
        None => false,
    })
}

/// Puts back what `show_ended` put aside. Returns whether an import fills the session.
pub fn go_on(j: &Journal, session: i64) -> ApiResult<bool> {
    take_up(j.db(), session).map_err(internal)
}

fn take_up(c: &Connection, session: i64) -> Result<bool> {
    let Some(aside) = aside(c, session)? else {
        return Ok(false);
    };
    if !is_alone(c, session, &aside)? {
        if let Some(episode) = aside.episode {
            // The turn that was put aside goes on until the next older one, or the last line.
            c.execute(
                "UPDATE episodes SET ended=?2, seq=?3 WHERE id=?1",
                params![episode, aside.last, next_seq(c)?],
            )?;
            c.execute(
                "UPDATE imports SET episode=NULL WHERE session=?1",
                [session],
            )?;
        }
        return Ok(false);
    }
    if aside.state.is_some() {
        c.execute(
            "UPDATE sessions SET state=?2, updated=?3, ended=?4 WHERE id=?1",
            params![session, aside.state, aside.updated, aside.ended],
        )?;
    }
    if let Some(episode) = aside.episode {
        c.execute(
            "UPDATE episodes SET state='running', ended=NULL WHERE id=?1",
            [episode],
        )?;
    }
    Ok(true)
}

fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Puts the state of the session aside and ends it: at the time of its last line, and the turn
/// that still runs at the time of the last thing stored of it. `whole` when that was the last.
pub fn show_ended(j: &Journal, session: i64, whole: bool) -> ApiResult<()> {
    put_aside(j.db(), session, whole).map_err(internal)
}

fn put_aside(c: &Connection, session: i64, whole: bool) -> Result<()> {
    c.execute(
        "UPDATE imports SET (state, updated, ended, episode) =
           (SELECT s.state, s.updated, s.ended,
              (SELECT MAX(e.id) FROM episodes e WHERE e.session=s.id AND e.state='running')
            FROM sessions s WHERE s.id=?1)
         WHERE session=?1",
        [session],
    )?;
    let seq = next_seq(c)?;
    let (stored, end): (i64, i64) = c.query_row(
        "SELECT s.updated, MAX(s.updated, i.last) FROM sessions s JOIN imports i ON i.session=s.id
         WHERE s.id=?1",
        [session],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    c.execute(
        "UPDATE episodes SET state='done', ended=COALESCE(ended, ?2), seq=?3
         WHERE session=?1 AND state='running'",
        params![session, if whole { end } else { stored }, seq],
    )?;
    c.execute(
        "UPDATE sessions SET state='ended', updated=?2, ended=?2, seq=?3 WHERE id=?1",
        params![session, end, seq],
    )?;
    Ok(())
}
