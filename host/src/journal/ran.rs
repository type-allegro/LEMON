//! When the tool calls of the called conversations ran (docs/desktop.md section 6.7): a file that
//! changed while none did was changed by the person, and a command that waited for an answer changed
//! nothing meanwhile.
use super::Kept;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};

/// What a line of a transcript says of the time a call ran.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ran {
    /// It is told of in a transcript that says when its calls start: until its own line it waits for an
    /// answer.
    Asked,
    /// It runs from here on, whatever a line before said of its start.
    Began,
    /// It has a result, and its command goes on without it: the end comes when that has ended.
    Behind,
    Ended,
    /// Nobody let it run.
    Never,
}

/// The rows of calls that ended this long before a new one go: what is asked about a file is asked
/// within seconds, and about a command within the longest time one is taken to run.
const KEPT: i64 = 60 * 60 * 1000;

/// A command that goes on without its call holds a change of a file or a commit back for so long: it writes
/// most of its files right before its end, which says that they are its. One that goes on is a server, say.
pub(super) const OUTLIVED: i64 = 10_000;

/// The exit codes of a command that ended by itself. One that was stopped has none, or that of a signal: a
/// server ends so, and what the person wrote right before is not its.
pub(super) const OWN_ENDS: std::ops::Range<i64> = 0..128;

/// Keeps what a line of `at` says of the call `call`.
pub(crate) fn note(c: &Connection, session: i64, call: &str, at: i64, ran: Ran) -> Result<()> {
    // Whatever else a line says of a call, it waits no more.
    if ran != Ran::Asked {
        c.run(
            "DELETE FROM call_waits WHERE session=?1 AND call=?2",
            params![session, call],
        )?;
    }
    match ran {
        Ran::Asked => {
            c.run(
                "INSERT OR IGNORE INTO call_waits(session, call) VALUES (?1, ?2)",
                params![session, call],
            )?;
        }
        Ran::Began => {
            c.run(
                "DELETE FROM call_times WHERE session=?1 AND ended<?2",
                params![session, at - KEPT],
            )?;
            c.run(
                "INSERT INTO call_times(session, call, began) VALUES (?1, ?2, ?3)
                 ON CONFLICT(session, call) DO UPDATE SET began=excluded.began",
                params![session, call, at],
            )?;
        }
        // The start of one from before the call to LEMON was not kept.
        Ran::Behind => {
            c.run(
                "INSERT INTO call_times(session, call, began, behind) VALUES (?1, ?2, ?3, ?3)
                 ON CONFLICT(session, call) DO UPDATE SET behind=excluded.behind
                 WHERE ended IS NULL",
                params![session, call, at],
            )?;
        }
        // Several lines can tell the end of one that went on. At the first of them its files are looked at
        // once more, also when no exit code comes with it.
        Ran::Ended => {
            let event: Option<i64> = c
                .row(
                    "SELECT e.id FROM call_times t
                     JOIN calls k ON k.session=t.session AND k.call=t.call
                     JOIN events e ON e.id=k.event AND e.kind='command'
                     WHERE t.session=?1 AND t.call=?2 AND t.behind>0 AND t.ended IS NULL",
                    params![session, call],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(event) = event {
                let seq = super::rows::next_seq(c)?;
                c.run("UPDATE events SET seq=?2 WHERE id=?1", params![event, seq])?;
            }
            c.run(
                "UPDATE call_times SET ended=MAX(began, ?3)
                 WHERE session=?1 AND call=?2 AND (behind=0 OR ended IS NULL)",
                params![session, call, at],
            )?;
        }
        Ran::Never => {
            c.run(
                "DELETE FROM call_times WHERE session=?1 AND call=?2",
                params![session, call],
            )?;
        }
    }
    Ok(())
}

/// The turn of the session is over at `at`, and with it every call that has no end of its own. A
/// command that goes on without its call does so after the turn too.
pub(crate) fn turn_over(c: &Connection, session: i64, at: i64) -> Result<()> {
    c.run(
        "UPDATE call_times SET ended=MAX(began, ?2)
         WHERE session=?1 AND ended IS NULL AND behind=0",
        params![session, at],
    )?;
    Ok(())
}

/// The session goes on at `at` after its end. What its agent had left running ended with that one, and no
/// line tells it.
pub(super) fn came_back(c: &Connection, session: i64, at: i64) -> Result<()> {
    c.run(
        "UPDATE call_times SET ended=MAX(began, ?2)
         WHERE session=?1 AND ended IS NULL AND behind>0",
        params![session, at],
    )?;
    Ok(())
}

/// What goes on and is told only at its end: since when, the first of each.
#[derive(Debug, Default, Clone, Copy)]
pub(super) struct GoingOn {
    /// A call of Codex. Its transcript tells of a command only once that has ended, and before it only
    /// that a call runs.
    pub call: Option<i64>,
    /// A command that outlived its call (`Ran::Behind`).
    pub behind: Option<i64>,
}

impl GoingOn {
    /// Whether a call went on at `at`; with `behind` a command without its call counts too.
    pub fn is_at(&self, at: i64, behind: bool) -> bool {
        let began = |since: Option<i64>| since.is_some_and(|began| began <= at);
        began(self.call) || behind && began(self.behind)
    }
}

const GOING_ON: &str = "
SELECT MIN(CASE WHEN t.behind=0 AND s.actor='codex' AND s.state<>'idle' THEN t.began END),
       MIN(CASE WHEN t.behind>0 THEN t.began END)
FROM call_times t JOIN sessions s ON s.id=t.session
WHERE t.ended IS NULL AND s.state<>'ended'";

/// What goes on in the conversation `session`.
pub(super) fn going_on(c: &Connection, session: i64) -> Result<GoingOn> {
    let sql = format!("{GOING_ON} AND t.session=?1");
    Ok(c.prepare_cached(&sql)?.query_row([session], of_row)?)
}

/// What goes on in the tree `tree`.
pub(super) fn going_on_in(c: &Connection, workspace: &str, tree: &str) -> Result<GoingOn> {
    let sql = format!("{GOING_ON} AND s.workspace=?1 AND s.tree=?2");
    Ok(c.prepare_cached(&sql)?
        .query_row([workspace, tree], of_row)?)
}

fn of_row(r: &Row) -> rusqlite::Result<GoingOn> {
    Ok(GoingOn {
        call: r.get(0)?,
        behind: r.get(1)?,
    })
}

/// What the agents of a project did at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Work {
    None,
    /// Only a command that goes on without its call.
    Behind,
    /// A call that has no end yet: it may have waited for an answer then.
    Open,
    Ran,
}

/// What the agents in `workspace` did from `from` to `until`. A call without an end is open for as
/// long as its session runs. A command that went on without its call did something while that ran and,
/// when it ended by itself, right before its end (`scan::Ran::is_near`). The calls of a session LEMON
/// drives have no times: its turns count.
pub(super) fn at(c: &Connection, workspace: &str, from: i64, until: i64) -> Result<Work> {
    let found: Option<i64> = c.row(
        "SELECT max(ran) FROM (
           SELECT CASE
               WHEN t.behind>=?2 THEN 2
               WHEN t.ended IS NULL THEN t.behind=0
               WHEN t.behind=0 THEN 2
               WHEN t.ended-?4<=?3 AND EXISTS (
                 SELECT 1 FROM calls k JOIN events e ON e.id=k.event
                 WHERE k.session=t.session AND k.call=t.call AND e.kind='command'
                   AND json_extract(e.detail, '$.exitCode')>=?5
                   AND json_extract(e.detail, '$.exitCode')<?6) THEN 2
             END AS ran
           FROM call_times t JOIN sessions s ON s.id=t.session
           WHERE s.workspace=?1 AND t.began<=?3
             AND (t.ended>=?2 OR t.ended IS NULL
                  AND (s.state='running' OR t.behind>0 AND s.state<>'ended'))
           UNION ALL
           SELECT 2 FROM episodes p JOIN sessions s ON s.id=p.session
           WHERE s.workspace=?1 AND s.control='driven' AND p.started<=?3
             AND (p.ended>=?2 OR p.ended IS NULL AND s.state='running'))",
        params![
            workspace,
            from,
            until,
            OUTLIVED,
            OWN_ENDS.start,
            OWN_ENDS.end
        ],
        |r| r.get(0),
    )?;
    Ok(match found {
        None => Work::None,
        Some(0) => Work::Behind,
        Some(1) => Work::Open,
        Some(_) => Work::Ran,
    })
}
