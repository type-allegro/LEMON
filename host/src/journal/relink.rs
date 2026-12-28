//! The agent session a commit belongs to (docs/extension.md sections 4.3 and 4.10).
//!
//! The extension tells a commit some 3 s after it was made, with the time it was made, and the
//! commit joins the session whose command ran at that time (`maker`): at once when the journal
//! knows the command by then, else it waits in the day's `git` session. A hook may have yet to
//! report the command, so when a `command` event of an agent session is stored or ends, the host
//! re-links (once its scan is due, so that the commands that ran at the same time are stored too):
//!
//! - **Candidates.** `commit` events of the same tree in a `git` session made while the command ran.
//! - **Rule.** `maker`. A commit that has one moves to its session, into the episode of the command:
//!   the event keeps its ID and gets `detail.relinked: true`, a new `seq`, and both sessions are
//!   stored again. When commands of two or more sessions can have made it, the commit stays in the
//!   `git` session and its event gets `detail.candidates` with their session IDs.
//! - **Fact or inference.** A command that runs git to commit made the commit. Any other only ran
//!   when it was made: the event names it in `detail.during`, and nothing says more than that.
//! - **What goes on.** Of some commands an agent's transcript tells only at their end (`ran::GoingOn`):
//!   before it, that a call of Codex runs or that a command went on without its call. That counts as a
//!   command of its session, and nobody else gets a commit made meanwhile unless their command held it
//!   and runs git to commit. The host re-links again once it has ended.
//! - **Never twice.** A commit already in an agent session is never moved.
use super::{
    ingest::{line, summary},
    ran,
    rows::{joined, next_seq},
    scan::{ANNOUNCED, Ran, going_on, ran_command, ran_commands},
};
use crate::{risk::makes_commit, steps::rules::normalize_check};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::Path;

/// git keeps the time of a commit in whole seconds: it can lie this much before the command that
/// made it began. A clock that runs behind gives as much at the end.
const SECOND: i64 = 1_000;
/// A hook can report a command this much late, start and end. A command that runs git to commit takes
/// a commit so far from its run too; of any other, nothing says that it commits.
const LATE: i64 = 3_000;
/// A command that started longer before a commit is not looked at.
const LOOK_BACK: i64 = 6 * 60 * 60 * 1000;

/// Whose a commit is.
#[derive(Debug)]
pub(super) enum Maker {
    /// No agent's: no command of one ran then, or one the person typed ran git to commit.
    Nobody,
    /// The session whose command runs git to commit, and that command.
    Session(i64, Ran),
    /// The only agent session with a command that ran then, and that command, which does not say that
    /// it commits: a script can, and so can the person meanwhile. One that only its hook announced has
    /// no event yet, so no episode either: the commit waits for its end.
    Alone(i64, Option<Ran>),
    /// Commands of these sessions ran then, and none runs git to commit.
    Several(Vec<i64>),
}

/// The command that ran while a commit was made, as the words about the commit name it.
pub(super) fn during(ran: &Ran) -> String {
    line(&normalize_check(&ran.command), 60)
}

/// What the event of a commit says: that it was made, and by whom only when that is known.
pub(super) fn words(sha: &str, subject: &str, during: Option<&str>) -> String {
    let short: String = sha.chars().take(7).collect();
    let made = during.map_or_else(
        || format!("Committed {short}: "),
        |command| format!("Commit {short} while {command} ran: "),
    );
    summary(&made, subject)
}

/// How far the run of a command lies from the second in which git says that a commit was made.
fn away(ran: &Ran, at: i64) -> i64 {
    let before = ran.end.map_or(0, |end| at - end);
    let after = ran.start - (at + SECOND - 1);
    before.max(after).max(0)
}

/// Whose commit one made in `tree` at `at` is: that of the command that runs git to commit and ran
/// then, an agent's or the person's in a terminal. Of several it is the one whose run holds the second
/// of the commit, else the nearest to it, and of equal ones the last to start. Without one it is that
/// of the only agent session with a command that ran then. A command that goes on without its call counts
/// only with `behind`.
pub(super) fn maker(
    c: &Connection,
    workspace: &str,
    tree: &str,
    at: i64,
    behind: bool,
) -> Result<Maker> {
    // A person's session goes over the trees of a workspace.
    let mut stmt = c.prepare_cached(
        "SELECT id, ended, actor='person' FROM sessions
         WHERE workspace=?1 AND updated>=?3
           AND (actor='person' OR tree=?2 AND actor IN ('claude-code', 'codex', 'cursor'))",
    )?;
    let sessions = stmt
        .query_map(params![workspace, tree, at - LOOK_BACK], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<Vec<(i64, Option<i64>, bool)>>>()?;
    let mut says: Vec<(i64, bool, Ran)> = Vec::new();
    let mut others: Vec<(i64, Ran)> = Vec::new();
    let mut going: Vec<(i64, Ran)> = Vec::new();
    for (session, ended, person) in sessions {
        if ended.is_none() && !person {
            let runs = going_on(c, session, behind)?.into_iter();
            let runs = runs.filter(|ran| ran.start - SECOND <= at);
            going.extend(runs.map(|ran| (session, ran)));
        }
        for ran in ran_commands(c, session, at - LOOK_BACK, ended)? {
            let commits = !ran.failed && makes_commit(&ran.command);
            let late = if commits { LATE } else { SECOND };
            if ran.start - late > at
                || ran.end.is_some_and(|end| end + late < at)
                || !ran.is_near(at, commits)
            {
                continue;
            }
            if commits {
                says.push((session, person, ran));
            } else if !person {
                others.push((session, ran));
            }
        }
    }
    let nearest = |(_, _, ran): &(i64, bool, Ran)| (-away(ran, at), ran.start, ran.id);
    if let Some((session, person, ran)) = says.into_iter().max_by_key(nearest) {
        // One that ran a moment before the commit made it only when no other can have.
        let is_sure = away(&ran, at) == 0 || going.iter().all(|(of, _)| *of == session);
        if is_sure && person {
            return Ok(Maker::Nobody);
        } else if is_sure {
            return Ok(Maker::Session(session, ran));
        } else if !person {
            others.push((session, ran));
        }
    }
    others.append(&mut going);
    let mut sessions: Vec<i64> = others.iter().map(|(session, _)| *session).collect();
    sessions.sort_unstable();
    sessions.dedup();
    Ok(match sessions.as_slice() {
        [] => Maker::Nobody,
        [only] => Maker::Alone(
            *only,
            others
                .into_iter()
                .map(|(_, ran)| ran)
                .filter(|ran| ran.id != ANNOUNCED)
                .max_by_key(|ran| (ran.start, ran.id)),
        ),
        _ => Maker::Several(sessions),
    })
}

/// Whether a command of an agent made the commit of `at` in the tree at `root`, or a call of Codex that
/// goes on can have.
pub(super) fn is_of_an_agent(
    c: &Connection,
    workspace: &str,
    root: &Path,
    at: i64,
) -> Result<bool> {
    let tree = super::paths::resolve(root).tree;
    let made = maker(c, workspace, &tree, at, false)?;
    let known = matches!(made, Maker::Session(..) | Maker::Alone(_, Some(_)));
    Ok(known || ran::going_on_in(c, workspace, &tree)?.is_at(at + SECOND, false))
}

/// What re-linking did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Relinked {
    /// The commits it moved.
    pub moved: usize,
    /// A commit waits for the end of what went on at this time: re-link again then.
    pub waits: Option<i64>,
}

/// Re-links the commits that the command event `id` explains.
///
/// The host runs it when the command's scan is due (section 4.8), after the spool files present
/// at that moment were ingested, so that every command that ran at the same time is stored by
/// then. A command reported at its start has a scan then and another at its end. Without `behind` no
/// commit waits any longer for the end of a command that goes on without its call.
pub fn relink_command(c: &Connection, id: i64, behind: bool) -> Result<Relinked> {
    let row: Option<(String, i64, i64, String, Option<i64>)> = c
        .query_row(
            "SELECT e.workspace, e.session, e.at, p.tree, p.ended
             FROM events e JOIN sessions p ON p.id=e.session
             WHERE e.id=?1 AND e.kind='command'
               AND p.actor IN ('claude-code', 'codex', 'cursor')",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let mut done = Relinked::default();
    let Some((workspace, session, at, tree, ended)) = row else {
        return Ok(done);
    };
    let Some(ran) = ran_command(c, session, (id, at), ended)? else {
        return Ok(done);
    };
    let mut stmt = c.prepare_cached(
        "SELECT e.id, e.session, e.episode, e.at, e.detail, e.summary
         FROM events e JOIN sessions p ON p.id=e.session
         WHERE e.workspace=?1 AND e.kind='commit' AND p.actor='git'
           AND COALESCE(json_extract(e.detail, '$.tree'), p.tree)=?2
           AND e.at>=?3 AND e.at<=?4 ORDER BY e.id",
    )?;
    let until = ran.end.map_or(i64::MAX, |end| end.saturating_add(LATE));
    let commits = stmt
        .query_map(params![workspace, tree, ran.start - LATE, until], |r| {
            Ok(Commit {
                event: r.get(0)?,
                session: r.get(1)?,
                episode: r.get(2)?,
                at: r.get(3)?,
                detail: r.get(4)?,
                summary: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for mut commit in commits {
        let mut detail: Value = serde_json::from_str(&commit.detail).unwrap_or(Value::Null);
        if !detail.is_object() {
            detail = json!({});
        }
        let made = maker(c, &workspace, &tree, commit.at, behind)?;
        if matches!(made, Maker::Several(_) | Maker::Alone(_, None)) {
            let until = commit.at + SECOND;
            let going = ran::going_on_in(c, &workspace, &tree)?;
            done.waits = done
                .waits
                .max(Some(until).filter(|at| going.is_at(*at, behind)));
        }
        let (session, ran, during) = match made {
            Maker::Session(session, ran) => (session, ran, None),
            Maker::Alone(session, Some(ran)) => {
                let command = during(&ran);
                (session, ran, Some(command))
            }
            Maker::Several(sessions) if detail.get("candidates") != Some(&json!(sessions)) => {
                detail["candidates"] = json!(sessions);
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE events SET detail=?2, seq=?3 WHERE id=?1",
                    params![commit.event, serde_json::to_string(&detail)?, seq],
                )?;
                joined(c, commit.session, commit.episode, commit.at)?;
                continue;
            }
            Maker::Several(_) | Maker::Alone(_, None) | Maker::Nobody => continue,
        };
        detail["relinked"] = json!(true);
        if let Some(map) = detail.as_object_mut() {
            map.remove("candidates");
            map.remove("tree");
        }
        if let Some(command) = &during {
            detail["during"] = json!(command);
            let said = |key: &str| detail[key].as_str().unwrap_or_default();
            commit.summary = words(said("sha"), said("subject"), Some(command));
        }
        commit.at = commit.at.max(ran.start);
        move_commit(c, &commit, (session, ran.id), &detail)?;
        done.moved += 1;
    }
    Ok(done)
}

/// A commit in a `git` session.
struct Commit {
    event: i64,
    session: i64,
    episode: Option<i64>,
    at: i64,
    summary: String,
    detail: String,
}

/// Moves a commit to `session`, into the episode of its command event `command`, and stores both
/// sessions again.
fn move_commit(
    c: &Connection,
    commit: &Commit,
    (session, command): (i64, i64),
    detail: &Value,
) -> Result<()> {
    let (actor, episode): (String, Option<i64>) = c.query_row(
        "SELECT p.actor, e.episode FROM events e JOIN sessions p ON p.id=e.session
         WHERE p.id=?1 AND e.id=?2",
        [session, command],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE events SET session=?2, episode=?3, actor=?4, detail=?5, seq=?6, at=?7, summary=?8
         WHERE id=?1",
        params![
            commit.event,
            session,
            episode,
            actor,
            serde_json::to_string(detail)?,
            seq,
            commit.at,
            commit.summary
        ],
    )?;
    joined(c, commit.session, commit.episode, 0)?;
    joined(c, session, episode, commit.at)
}
