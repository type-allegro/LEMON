//! What the journal says about one folder of a workspace now (docs/extension.md section 12.7):
//! edits and reads of running sessions, checks, current decisions and assumptions and pending
//! approvals. Read only, except `bump`, which moves the journal `seq` when the flow revision
//! changed.
//!
//! The journal is contract 2 (section 22.2). A session row carries its tool, its tree (the folder
//! relative to the workspace root, empty for the root) and the Run it belongs to; an event carries
//! its stable `id`, its session, its episode (null between episodes) and the step it belongs to;
//! files are relative to the session's tree. Every read here keeps the sessions of one tree, the
//! folder the index draws (section 12.5). Steps, confidence, Runs and approvals are read from their
//! tables whatever slice fills them.
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    coded,
    journal::{CheckResult, Shared, check_in, check_result_of},
    steps::store::reason_of,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;

/// "now" in the overlays: the last 10 seconds.
pub const NOW_MS: i64 = 10_000;
/// A running session not updated for this long has ended (the journal's `rows::ENDED_AFTER`).
const ENDED_AFTER: i64 = 6 * 60 * 60 * 1000;
/// A command whose start nothing told began this long before its end at the most (section 4.8, the
/// journal's `scan::MAX_BACK`).
const MAX_BACK: i64 = 30 * 60 * 1000;

const DAY: i64 = 86_400_000;
/// The results of the checks are those of the last 7 days, whatever window the map shows: the map,
/// the side panel and Impact say the same of a file.
const RESULTS: i64 = 7 * DAY;

/// Looks again which time zone this computer is in: the C library reads the zone once, and a host runs
/// on while its laptop travels. It reads no file while the zone's own file stays the same.
fn look_at_the_zone() {
    unsafe extern "C" {
        #[cfg_attr(windows, link_name = "_tzset")]
        fn tzset();
    }
    // SAFETY: it takes the lock of the C library, and a host never changes its environment.
    unsafe { tzset() }
}

/// The start of the day `at` is in, on the clock of this computer: its midnight, or the first
/// moment of a day the clocks change on at midnight. SQLite reads the zone of the operating
/// system; a time its calendar does not hold (before year 0, after 9999) keeps the UTC day.
pub fn day_start(c: &Connection, at: i64) -> i64 {
    look_at_the_zone();
    // How far this computer's clock is ahead of UTC at `seconds`.
    let ahead = |seconds: i64| -> i64 {
        c.prepare_cached(
            "SELECT CAST(strftime('%s', ?1, 'unixepoch', 'localtime') AS INTEGER) - ?1",
        )
        .and_then(|mut stmt| stmt.query_row([seconds], |r| r.get::<_, Option<i64>>(0)))
        .ok()
        .flatten()
        .unwrap_or(0)
    };
    let seconds = at.div_euclid(1000);
    let now = ahead(seconds);
    let midnight = (seconds + now).div_euclid(86_400) * 86_400;
    // The clocks may have changed since midnight: that moment has the difference of its own time.
    let then = ahead(midnight - now);
    (midnight - then) * 1000
}

/// The day `at` is in, on the clock of this computer, as its start and the start of the next: what
/// one of the journal's sessions of a day holds. A session is of the day it started in, so one
/// stored by another rule keeps its place.
pub fn day_of(c: &Connection, at: i64) -> (i64, i64) {
    let start = day_start(c, at);
    // A day has 23, 24 or 25 hours.
    (start, day_start(c, start.saturating_add(26 * 3_600_000)))
}

/// The activity windows of the map toolbar. `today` starts where the client says the person's day
/// did, held within the last two days, else at this computer's midnight.
pub fn window(
    journal: &Shared,
    name: Option<&str>,
    now: i64,
    today: Option<i64>,
) -> ApiResult<i64> {
    Ok(match name.unwrap_or("hour") {
        "hour" => now - 3_600_000,
        "today" => match today {
            Some(start) => start.clamp(now - 2 * DAY, now),
            None => journal.with(|j| Ok(day_start(j.db(), now)))?,
        },
        "day" => now - DAY,
        "week" => now - 7 * DAY,
        _ => {
            return Err(fail(
                ErrorKind::Invalid,
                "activity must be hour, today, day or week.",
            ));
        }
    })
}

/// One file an `edit` or `read` event touched.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Touch {
    /// The event's stable ID.
    pub event: i64,
    pub path: String,
    pub session: i64,
    pub episode: Option<i64>,
    /// The session's tool (`sessions.tool`).
    pub tool: String,
    /// The number of the Run the session belongs to.
    pub run: Option<i64>,
    pub at: i64,
    pub seq: i64,
}

/// One file an `edit` event changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edit {
    pub event: i64,
    pub at: i64,
    pub session: i64,
    pub subagent: Option<String>,
    /// The command that made it, when a scan found it (section 4.8).
    pub via: Option<i64>,
    pub path: String,
}

/// A check command that ran (section 5.4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    pub event: i64,
    pub session: i64,
    pub episode: Option<i64>,
    pub subagent: Option<String>,
    /// The time of its event: its start or its end (section 4.8).
    pub at: i64,
    /// When it began: what changed after that, it did not check.
    pub began: i64,
    /// When it ended, for one that was told at its start and is over.
    pub end: Option<i64>,
    /// The person ran it: it tries the files as they are, whoever edited them (section 13.1).
    pub person: bool,
    pub told: CheckResult,
    pub command: String,
    pub output: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    pub id: i64,
    pub number: i64,
    pub key: String,
    pub value: String,
    /// `decided`, `confirmed` or `assumption`.
    pub status: String,
    pub actor: String,
    pub session: Option<i64>,
    /// The session's tool (`sessions.tool`).
    pub tool: Option<String>,
    /// The number of its episode, the one of its event when it names none (section 3.4).
    pub episode: Option<i64>,
    pub paths: Vec<String>,
}

/// A pending approval of a session of the tree (section 8).
#[derive(Debug, Clone, PartialEq)]
pub struct Approval {
    pub session: i64,
    pub episode: Option<i64>,
    pub tool: String,
    /// The approval's `title` (a Coded sentence).
    pub title: Value,
    /// `detail.files[].path`.
    pub files: Vec<String>,
    /// `detail.command`.
    pub command: String,
    pub requested: i64,
}

#[derive(Debug, Clone, Default)]
pub struct Live {
    /// Edits of running sessions in the last 10 s.
    pub editing: Vec<Touch>,
    /// Reads of running sessions in the last 10 s.
    pub reading: Vec<Touch>,
    /// The edits of the last 7 days, oldest first: by their time, for an event that changes later
    /// gets a newer `seq`, and what it says is as old as before.
    pub edits: Vec<Edit>,
    /// The checks of the last 7 days, newest first.
    pub checks: Vec<Check>,
    /// The journal's `seq` before all this was read.
    pub seq: i64,
    pub decisions: Vec<Decision>,
    /// Pending approvals, newest first.
    pub approvals: Vec<Approval>,
}

fn internal<E>(_: E) -> crate::api::ApiError {
    refuse(
        ErrorKind::Internal,
        coded!(
            "flow.refused.internal",
            json!({}),
            "LEMON's background program could not do this."
        ),
    )
}

/// The tree of an event `e` of a session `s`: the session's own, or the other worktree of the
/// repository that an edit names (section 3.3) or a command was typed in: the person's session goes
/// over all of them.
const TREE_OF: &str = "(CASE e.kind WHEN 'read' THEN s.tree
    ELSE COALESCE(json_extract(e.detail, '$.tree'), s.tree) END)";

fn list(text: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(text).unwrap_or_default()
}

/// When a check began (section 4.8): at the time of its event when a channel told its start, which
/// then has a row in `command_ends`; else when its pre-tool hook said so, else its duration before
/// its end, else as soon as the session's previous event was over. One that asked for an approval
/// began after the decision.
struct Began {
    at: i64,
    /// The row in `command_ends`: the end, null while the command runs.
    told_start: bool,
    end: Option<i64>,
    announced: Option<i64>,
    duration: Option<i64>,
    previous: Option<i64>,
    decided: Option<i64>,
}

impl Began {
    fn time(&self) -> i64 {
        let at = self.at;
        let (start, end) = match (self.announced, self.duration) {
            _ if self.told_start => (at, self.end),
            (Some(start), _) => (start.min(at), Some(at)),
            (None, Some(ran)) if ran >= 0 => (at - ran, Some(at)),
            _ => {
                let previous = self.previous.unwrap_or(at);
                (previous.max(at - MAX_BACK).min(at), Some(at))
            }
        };
        let decided = self.decided.map(|d| end.map_or(d, |end| end.min(d)));
        decided.map_or(start, |decided| start.max(decided))
    }
}

/// Reads what the map's overlays and the results of the checks need for the sessions of one tree.
pub fn read(journal: &Shared, workspace: &str, tree: &str, now: i64) -> ApiResult<Live> {
    journal.with(|j| {
        let c = j.db();
        let mut live = Live {
            seq: c
                .query_row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))
                .map_err(internal)?,
            ..Live::default()
        };
        // The running sessions, with the number of their Run: of any tree, for one can edit a file
        // of this tree from another. One that the person holds edits and reads nothing now
        // (section 12.7).
        let running: HashMap<i64, Option<i64>> = {
            let mut stmt = c
                .prepare_cached(&format!(
                    "SELECT s.id, (SELECT r.number FROM coderuns r WHERE r.id = s.run)
                     FROM sessions s
                     WHERE s.workspace=?1 AND s.state='running' AND s.updated>=?2
                       AND NOT {}",
                    crate::journal::held("s.id")
                ))
                .map_err(internal)?;
            stmt.query_map(params![workspace, now - ENDED_AFTER], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))
            })
            .map_err(internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)?
        };
        let recent = now - NOW_MS;
        // One statement for all: the edits, the checks that were let through with what is known of
        // their start, and the reads of now. A read that waits for its approval, or was refused,
        // read nothing, and a declined call ran nothing, so it is no result of a check.
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT e.id, e.seq, e.session, e.episode, e.at, e.kind, e.files, s.tool,
                   json_extract(e.detail, '$.subagent'),
                   CASE e.kind WHEN 'edit' THEN json_extract(e.detail, '$.via') END,
                   CASE e.kind WHEN 'command' THEN e.detail END,
                   k.event IS NOT NULL, k.at,
                   CASE e.kind WHEN 'command' THEN
                     (SELECT MAX(b.at) FROM calls x
                      JOIN command_starts b ON b.session=x.session AND b.call=x.call
                      WHERE x.session=e.session AND x.event=e.id) END,
                   CASE WHEN e.kind='command' AND k.event IS NULL
                       AND json_extract(e.detail, '$.durationMs') IS NULL THEN
                     (SELECT p.at FROM events p WHERE p.session=e.session AND p.id<e.id
                      ORDER BY p.id DESC LIMIT 1) END,
                   CASE e.kind WHEN 'command' THEN
                     (SELECT MAX(a.decided) FROM calls x
                      JOIN approvals a ON a.session=x.session AND a.call=x.call
                      WHERE x.session=e.session AND x.event=e.id AND a.state='approved') END,
                   s.actor='person'
                 FROM events e JOIN sessions s ON s.id = e.session
                 LEFT JOIN command_ends k ON k.event = e.id
                 WHERE e.workspace=?1 AND e.kind IN ('edit', 'read', 'command') AND e.at>=?2
                   AND {TREE_OF}=?3
                   AND CASE e.kind
                     WHEN 'read' THEN e.at>=?4 AND json_type(e.detail, '$.notRead') IS NULL
                     WHEN 'command' THEN json_extract(e.detail, '$.check')
                       AND NOT COALESCE(json_extract(e.detail, '$.declined'), 0)
                     ELSE 1 END
                 ORDER BY e.at, e.id"
            ))
            .map_err(internal)?;
        let low = recent.min(now - RESULTS);
        let mut rows = stmt
            .query(params![workspace, low, tree, recent])
            .map_err(internal)?;
        while let Some(r) = rows.next().map_err(internal)? {
            let event: i64 = r.get(0).map_err(internal)?;
            let session: i64 = r.get(2).map_err(internal)?;
            let episode: Option<i64> = r.get(3).map_err(internal)?;
            let at: i64 = r.get(4).map_err(internal)?;
            let kind: String = r.get(5).map_err(internal)?;
            let subagent: Option<String> = r.get(8).map_err(internal)?;
            if kind == "command" {
                let detail: String = r.get(10).map_err(internal)?;
                let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
                let text = |k: &str| detail.get(k).and_then(Value::as_str).unwrap_or("");
                let began = Began {
                    at,
                    told_start: r.get(11).map_err(internal)?,
                    end: r.get(12).map_err(internal)?,
                    announced: r.get(13).map_err(internal)?,
                    duration: detail.get("durationMs").and_then(Value::as_i64),
                    previous: r.get(14).map_err(internal)?,
                    decided: r.get(15).map_err(internal)?,
                };
                live.checks.push(Check {
                    event,
                    session,
                    episode,
                    subagent,
                    at,
                    began: began.time(),
                    end: if began.told_start {
                        began.end
                    } else {
                        Some(at)
                    },
                    person: r.get(16).map_err(internal)?,
                    told: check_result_of(&detail),
                    // The files a script writes before its check are not the ones it was given.
                    command: check_in(text("command")).to_owned(),
                    output: text("output").to_owned(),
                });
                continue;
            }
            let files = list(&r.get::<_, String>(6).map_err(internal)?);
            if at >= recent
                && let Some(run) = running.get(&session)
            {
                let tool: String = r.get(7).map_err(internal)?;
                let seq: i64 = r.get(1).map_err(internal)?;
                let touches = files.iter().map(|path| Touch {
                    event,
                    path: path.clone(),
                    session,
                    episode,
                    tool: tool.clone(),
                    run: *run,
                    at,
                    seq,
                });
                if kind == "edit" {
                    live.editing.extend(touches);
                } else {
                    live.reading.extend(touches);
                }
            }
            if kind == "edit" {
                let via: Option<i64> = r.get(9).map_err(internal)?;
                live.edits.extend(files.into_iter().map(|path| Edit {
                    event,
                    at,
                    session,
                    subagent: subagent.clone(),
                    via,
                    path,
                }));
            }
        }
        drop(rows);
        live.checks.reverse();
        let mut stmt = c
            .prepare_cached(
                "SELECT d.id, d.number, d.key, d.value, d.status, d.actor, d.session,
                   (SELECT s.tool FROM sessions s WHERE s.id = d.session),
                   (SELECT p.number FROM episodes p WHERE p.id = COALESCE(d.episode,
                     (SELECT e.episode FROM events e WHERE e.id = d.event))),
                   d.paths
                 FROM decisions d
                 WHERE d.workspace=?1 AND d.status IN ('decided', 'confirmed', 'assumption')
                 ORDER BY d.id",
            )
            .map_err(internal)?;
        live.decisions = stmt
            .query_map([workspace], |r| {
                Ok(Decision {
                    id: r.get(0)?,
                    number: r.get(1)?,
                    key: r.get(2)?,
                    value: r.get(3)?,
                    status: r.get(4)?,
                    actor: r.get(5)?,
                    session: r.get(6)?,
                    tool: r.get(7)?,
                    episode: r.get(8)?,
                    paths: list(&r.get::<_, String>(9)?),
                })
            })
            .map_err(internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)?;
        let mut stmt = c
            .prepare_cached(
                "SELECT a.session, a.episode, a.tool, a.title, a.detail, a.requested
                 FROM approvals a JOIN sessions s ON s.id = a.session
                 WHERE a.workspace=?1 AND a.state='pending' AND s.tree=?2
                 ORDER BY a.requested DESC, a.seq DESC",
            )
            .map_err(internal)?;
        live.approvals = stmt
            .query_map(params![workspace, tree], |r| {
                let title: String = r.get(3)?;
                let detail: Value =
                    serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or(Value::Null);
                Ok(Approval {
                    session: r.get(0)?,
                    episode: r.get(1)?,
                    tool: r.get(2)?,
                    title: serde_json::from_str(&title).unwrap_or(Value::String(title)),
                    files: detail
                        .get("files")
                        .and_then(Value::as_array)
                        .map(|fs| {
                            fs.iter()
                                .filter_map(|f| f.get("path").and_then(Value::as_str))
                                .map(str::to_owned)
                                .collect()
                        })
                        .unwrap_or_default(),
                    command: detail
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned(),
                    requested: r.get(5)?,
                })
            })
            .map_err(internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)?;
        Ok(live)
    })
}

/// What created or changed files: the episodes and the steps of their edits, newest first by the
/// time of the edit: one that changes later (its lines counted late) is as old as before.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct History {
    pub episodes: Vec<i64>,
    pub steps: Vec<i64>,
    /// An edit touched them, also one of a session nobody has asked for anything yet, which has
    /// no episode.
    pub edited: bool,
}

/// At most this many episodes and steps in `History`.
const HISTORY: usize = 10;

/// The episodes and steps whose edits in the tree touched `paths`, newest first.
pub fn history(
    journal: &Shared,
    workspace: &str,
    tree: &str,
    paths: &[String],
) -> ApiResult<History> {
    journal.with(|j| {
        let c = j.db();
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT e.episode, e.step, e.files, e.id FROM events e JOIN sessions s ON s.id = e.session
                 WHERE e.workspace=?1 AND e.kind='edit' AND {TREE_OF}=?2
                 ORDER BY e.at DESC, e.id DESC LIMIT 5000"
            ))
            .map_err(internal)?;
        let mut rows = stmt.query(params![workspace, tree]).map_err(internal)?;
        let mut out = History::default();
        while let Some(r) = rows.next().map_err(internal)? {
            let files = list(&r.get::<_, String>(2).map_err(internal)?);
            if !files.iter().any(|f| paths.contains(f)) {
                continue;
            }
            out.edited = true;
            let episode: Option<i64> = r.get(0).map_err(internal)?;
            // A step that is in the list already needs no second look.
            let step: Option<i64> = r.get(1).map_err(internal)?;
            let step = if step.is_some_and(|id| out.steps.contains(&id)) {
                None
            } else {
                reason_of(c, r.get(3).map_err(internal)?).map_err(internal)?
            };
            for (id, into) in [(episode, &mut out.episodes), (step, &mut out.steps)] {
                if let Some(id) = id
                    && into.len() < HISTORY
                    && !into.contains(&id)
                {
                    into.push(id);
                }
            }
            if out.episodes.len() >= HISTORY && out.steps.len() >= HISTORY {
                break;
            }
        }
        Ok(out)
    })
}

/// Who made each of `episodes` and the step of its newest edit of `paths` in `tree`, in the order
/// of `episodes`; an episode the journal no longer has is left out.
pub fn changed_by(
    journal: &Shared,
    workspace: &str,
    tree: &str,
    paths: &[String],
    episodes: &[i64],
) -> ApiResult<Vec<super::wire::ChangedBy>> {
    if paths.is_empty() || episodes.is_empty() {
        return Ok(Vec::new());
    }
    journal.with(|j| {
        let c = j.db();
        let mut episode = c
            .prepare_cached(
                "SELECT e.number, e.actor, s.tool FROM episodes e JOIN sessions s ON s.id = e.session
                 WHERE e.workspace=?1 AND e.id=?2",
            )
            .map_err(internal)?;
        let mut edits = c
            .prepare_cached(&format!(
                "SELECT e.at, e.id, e.files FROM events e JOIN sessions s ON s.id = e.session
                 WHERE e.workspace=?1 AND e.episode=?2 AND e.kind='edit' AND {TREE_OF}=?3
                 ORDER BY e.at DESC, e.id DESC"
            ))
            .map_err(internal)?;
        let mut step = c
            .prepare_cached(
                "SELECT kind, text, text_code, provenance FROM steps WHERE workspace=?1 AND id=?2",
            )
            .map_err(internal)?;
        let json = |text: Option<String>| {
            text.and_then(|t| serde_json::from_str::<Value>(&t).ok())
        };
        let mut out = Vec::new();
        for id in episodes {
            let Some((number, actor, tool)) = episode
                .query_row(params![workspace, id], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                })
                .optional()
                .map_err(internal)?
            else {
                continue;
            };
            let mut rows = edits.query(params![workspace, id, tree]).map_err(internal)?;
            let mut newest: Option<(i64, i64)> = None;
            while let Some(r) = rows.next().map_err(internal)? {
                let files = list(&r.get::<_, String>(2).map_err(internal)?);
                if files.iter().any(|f| paths.contains(f)) {
                    newest = Some((r.get(0).map_err(internal)?, r.get(1).map_err(internal)?));
                    break;
                }
            }
            drop(rows);
            let Some((at, event)) = newest else { continue };
            let step = match reason_of(c, event).map_err(internal)? {
                Some(step_id) => step
                    .query_row(params![workspace, step_id], |r| {
                        Ok(super::wire::ChangedStep {
                            kind: r.get(0)?,
                            text: r.get(1)?,
                            text_code: json(r.get(2)?),
                            // One of the words of section 9.1 (`claim`), not JSON as the others.
                            provenance: Value::String(r.get(3)?),
                        })
                    })
                    .optional()
                    .map_err(internal)?,
                None => None,
            };
            out.push(super::wire::ChangedBy {
                episode: *id,
                number,
                actor,
                tool,
                at,
                step,
            });
        }
        Ok(out)
    })
}

/// The steps of section 22.2 (`Step`) with these IDs, in the order given.
pub fn steps(journal: &Shared, workspace: &str, ids: &[i64]) -> ApiResult<Vec<Value>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    journal.with(|j| {
        let mut stmt = j
            .db()
            .prepare_cached(
                "SELECT id, session, episode, at, kind, text, text_code, provenance, source, kind_by,
                   status, items, events, supersedes, seq
                 FROM steps WHERE workspace=?1 AND id=?2",
            )
            .map_err(internal)?;
        let json = |text: Option<String>, empty: Value| {
            text.and_then(|t| serde_json::from_str::<Value>(&t).ok())
                .unwrap_or(empty)
        };
        let mut out = Vec::new();
        for id in ids {
            let step = stmt
                .query_row(params![workspace, id], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "session": r.get::<_, i64>(1)?,
                        "episode": r.get::<_, Option<i64>>(2)?,
                        "at": r.get::<_, i64>(3)?,
                        "kind": r.get::<_, String>(4)?,
                        "text": r.get::<_, String>(5)?,
                        "textCode": json(r.get(6)?, Value::Null),
                        "provenance": r.get::<_, String>(7)?,
                        "source": r.get::<_, String>(8)?,
                        "kindBy": r.get::<_, String>(9)?,
                        "status": r.get::<_, Option<String>>(10)?,
                        "items": json(r.get(11)?, Value::Array(Vec::new())),
                        "events": json(r.get(12)?, Value::Array(Vec::new())),
                        "supersedes": r.get::<_, Option<i64>>(13)?,
                        "seq": r.get::<_, i64>(14)?,
                    }))
                })
                .optional()
                .map_err(internal)?;
            out.extend(step);
        }
        Ok(out)
    })
}

/// The episode of section 3.1 of each decision: its own, else the episode of its event.
pub fn decision_episodes(journal: &Shared, events: &[i64]) -> ApiResult<HashMap<i64, Option<i64>>> {
    journal.with(|j| {
        let mut stmt = j
            .db()
            .prepare_cached("SELECT episode FROM events WHERE id=?1")
            .map_err(internal)?;
        let mut out = HashMap::new();
        for event in events {
            let episode: Option<i64> = stmt
                .query_row([event], |r| r.get(0))
                .optional()
                .map_err(internal)?
                .flatten();
            out.insert(*event, episode);
        }
        Ok(out)
    })
}

/// The journal's global `seq`: nothing was recorded while it stays the same.
pub fn journal_seq(journal: &Shared) -> ApiResult<i64> {
    journal.with(|j| {
        j.db()
            .query_row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))
            .map_err(internal)
    })
}

/// The newest `seq` of an edit or command event of the tree's sessions, or of an edit that another
/// checkout's session made in the tree: a refresh is due when it moved.
pub fn activity_seq(journal: &Shared, workspace: &str, tree: &str) -> ApiResult<i64> {
    journal.with(|j| {
        j.db()
            .query_row(
                "SELECT COALESCE(MAX(e.seq), 0) FROM events e JOIN sessions s ON s.id = e.session
                 WHERE e.workspace=?1 AND e.kind IN ('edit', 'command') AND (s.tree=?2
                   OR (e.kind='edit' AND json_extract(e.detail, '$.tree')=?2))",
                params![workspace, tree],
                |r| r.get(0),
            )
            .map_err(internal)
    })
}

/// The root folder of a workspace ID.
pub fn root_of(journal: &Shared, workspace: &str) -> ApiResult<String> {
    journal.with(|j| {
        j.db()
            .query_row(
                "SELECT root FROM workspaces WHERE id=?1",
                [workspace],
                |r| r.get::<_, String>(0),
            )
            .map_err(|_| {
                refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "flow.refused.unknownWorkspace",
                        json!({}),
                        "This project is not in the records."
                    ),
                )
            })
    })
}

/// Moves the journal `seq` so `journal.wait` wakes the windows: the flow index of a workspace
/// changed. Returns the new `seq`.
pub fn bump(journal: &Shared, workspace: &str, revision: i64) -> ApiResult<i64> {
    journal.with(|j| {
        j.transact(|c| {
            let seq: i64 = c.query_row(
                "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                [],
                |r| r.get(0),
            )?;
            c.execute(
                "INSERT INTO flow_changes(workspace, revision, seq) VALUES (?1, ?2, ?3)
                 ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision, seq=excluded.seq",
                params![workspace, revision, seq],
            )?;
            Ok(seq)
        })
        .map_err(internal)
    })
}

/// What the boxes of the map, the side panel of a node and Impact say about checks (section 12.7):
/// one decision for all of them, from the files and their imports.
pub mod checks {
    use super::{
        super::{
            codes::{self, Coded},
            files::{dir_of, is_test, name_of},
            model::{Dest, Graph},
            scan::Lang,
            wire::{CheckBox, CheckMark, CheckedFile, FlowChecks, FlowEdge, FlowNode},
        },
        Check, Edit, Live,
    };
    use crate::{
        journal::{CHECKS, CheckResult as Told},
        risk::shell,
    };
    use std::{
        cell::RefCell,
        cmp::Reverse,
        collections::{BTreeMap, BTreeSet, HashMap, HashSet},
        rc::Rc,
    };

    /// Whether the runner of the tests writes this file, and no person: what a test is compared with.
    fn is_snapshot(path: &str) -> bool {
        path.split('/')
            .any(|part| matches!(part, "__snapshots__" | "__image_snapshots__" | "snapshots"))
            || [".snap", ".snapshot", ".ambr"]
                .iter()
                .any(|end| path.ends_with(end))
    }

    /// Lines from one number to others, all in two lists.
    struct Lines {
        starts: Vec<u32>,
        ends: Vec<u32>,
    }

    impl Lines {
        fn new(size: usize, pairs: &[(u32, u32)], back: bool) -> Lines {
            let ends = |pair: &(u32, u32)| if back { (pair.1, pair.0) } else { *pair };
            let mut starts = vec![0u32; size + 1];
            for pair in pairs {
                starts[ends(pair).0 as usize + 1] += 1;
            }
            for i in 0..size {
                starts[i + 1] += starts[i];
            }
            let mut next = starts.clone();
            let mut list = vec![0u32; pairs.len()];
            for pair in pairs {
                let (from, to) = ends(pair);
                let at = &mut next[from as usize];
                list[*at as usize] = to;
                *at += 1;
            }
            Lines { starts, ends: list }
        }

        fn of(&self, from: u32) -> &[u32] {
            let from = from as usize;
            &self.ends[self.starts[from] as usize..self.starts[from + 1] as usize]
        }
    }

    const NONE: u32 = u32::MAX;

    /// Walks from `sources` along the lines; everything reached gets the value of the first source
    /// that reaches it, so the sources go in the order that counts.
    fn spread(sources: impl Iterator<Item = (u32, u32)>, lines: &Lines) -> Vec<u32> {
        let mut reached = vec![NONE; lines.starts.len() - 1];
        let mut open: Vec<u32> = Vec::new();
        for (source, value) in sources {
            if reached[source as usize] != NONE {
                continue;
            }
            reached[source as usize] = value;
            open.push(source);
            while let Some(at) = open.pop() {
                for to in lines.of(at) {
                    let slot = &mut reached[*to as usize];
                    if *slot == NONE {
                        *slot = value;
                        open.push(*to);
                    }
                }
            }
        }
        reached
    }

    /// The files of the graph by number, with what each imports. A package is a number of its own:
    /// who imports it takes its files, and a Go file stands on the others of its package, which it
    /// names without an import.
    struct Net<'g> {
        number: HashMap<&'g str, u32>,
        imports: Lines,
        importers: Lines,
    }

    impl<'g> Net<'g> {
        fn new(g: &'g Graph) -> Net<'g> {
            let mut number: HashMap<&str, u32> = HashMap::with_capacity(g.files.len());
            for path in g.files.keys() {
                number.insert(path, number.len() as u32);
            }
            let mut size = g.files.len() as u32;
            let mut pairs: Vec<(u32, u32)> = Vec::with_capacity(g.edges.len());
            let mut packages: HashMap<&str, u32> = HashMap::new();
            let mut takes: Vec<(u32, &str)> = Vec::new();
            for e in &g.edges {
                let Some(from) = number.get(e.from.as_str()).copied() else {
                    continue;
                };
                match &e.to {
                    Dest::File(p) => {
                        if let Some(to) = number.get(p.as_str()) {
                            pairs.push((from, *to));
                        }
                    }
                    Dest::Module(d) => takes.push((from, d)),
                    Dest::Asset(p) => {
                        let to = *number.entry(p).or_insert_with(|| {
                            size += 1;
                            size - 1
                        });
                        pairs.push((from, to));
                    }
                    Dest::External(_) => {}
                }
            }
            for f in g.files.values().filter(|f| f.lang == Lang::Go) {
                takes.push((number[f.path.as_str()], &f.module));
            }
            for (from, dir) in takes {
                let package = *packages.entry(dir).or_insert_with(|| {
                    size += 1;
                    for path in g.modules.get(dir).into_iter().flat_map(|m| &m.files) {
                        pairs.push((size - 1, number[path.as_str()]));
                    }
                    size - 1
                });
                pairs.push((from, package));
            }
            Net {
                imports: Lines::new(size as usize, &pairs, false),
                importers: Lines::new(size as usize, &pairs, true),
                number,
            }
        }
    }

    /// The module that a file belongs to which is no source file, or is gone: the one of its folder,
    /// else the deepest one above it. The top of the checkout has only the files right in it.
    fn module_of<'g>(g: &'g Graph, path: &str) -> Option<&'g super::super::model::ModuleNode> {
        let mut dir = dir_of(path);
        let mut own = true;
        loop {
            if (own || !dir.is_empty())
                && let Some(m) = g.modules.get(dir).filter(|m| !m.files.is_empty())
            {
                return Some(m);
            }
            if dir.is_empty() {
                return None;
            }
            dir = dir_of(dir);
            own = false;
        }
    }

    /// A word of a text that can name a file, and the words between its brackets, for when it does
    /// not: brackets stand around a path (`(src/a.ts`), and in one (`app/[id]/page.tsx`).
    type Word = Vec<String>;

    /// The text without the colors of a terminal (`ESC [ 31 m`), and a file's address as its path.
    fn plain(text: &str) -> String {
        colorless(text).replace("file://", "")
    }

    pub(crate) fn colorless(text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(at) = rest.find("\u{1b}[") {
            let code = &rest[at + 2..];
            let end = code.trim_start_matches(|c: char| c.is_ascii_digit() || c == ';');
            out.push_str(&rest[..at]);
            rest = if end.starts_with(|c: char| c.is_ascii_alphabetic()) {
                &end[1..]
            } else {
                out.push_str("\u{1b}[");
                code
            };
        }
        out.push_str(rest);
        out
    }

    /// A path with `/`, without `./` before it and `/` after it.
    fn normal(path: &str) -> String {
        let mut out = String::with_capacity(path.len());
        let mut before = ' ';
        for c in path.chars() {
            // Windows doubles its separator in a string literal.
            match c {
                '\\' if before == '\\' => {}
                '\\' => out.push('/'),
                _ => out.push(c),
            }
            before = c;
        }
        let out = out.strip_prefix("./").unwrap_or(&out);
        out.trim_end_matches('/').to_owned()
    }

    /// Whether a word ends in a file name with an extension.
    fn has_extension(word: &str) -> bool {
        word.rsplit_once('.').is_some_and(|(before, extension)| {
            !before.is_empty()
                && !before.ends_with('/')
                && extension.starts_with(|c: char| c.is_ascii_alphabetic())
                && extension.chars().all(|c| c.is_ascii_alphanumeric())
        })
    }

    /// The words of a text that can name a file. Blanks, quotes and `:line` stand around a path.
    fn file_words(text: &str) -> Vec<Word> {
        let border = |c: char| c.is_whitespace() || "\"'`:,;|=<>".contains(c);
        let bracket = |c: char| "()[]{}".contains(c);
        let clean = |word: &str| normal(word).trim_end_matches(['.', '!', '?']).to_owned();
        let mut out = Vec::new();
        for raw in text.split(border).filter(|raw| raw.contains('.')) {
            let mut word = vec![clean(raw)];
            word.extend(raw.split(bracket).map(clean).filter(|w| has_extension(w)));
            if word.len() > 1 || has_extension(&word[0]) {
                out.push(word);
            }
        }
        out
    }

    /// The words of a command that can name a file. In quotes a name holds what is a border anywhere
    /// else, and `[[]` is the way to write a `[` to `node --test`, which reads patterns.
    fn command_words(command: &str) -> Vec<Word> {
        let mut out = file_words(command);
        if command.contains(['\'', '"']) {
            for part in shell::split(command) {
                let words = shell::words(&part.text).words.into_iter();
                let odd = words.filter(|w| w.contains(|c: char| !c.is_ascii_alphanumeric()));
                let names = odd.map(|w| normal(&w.replace("[[]", "[")));
                out.extend(names.filter(|w| has_extension(w)).map(|w| vec![w]));
            }
        }
        out
    }

    /// The test files of the part of the tests that a command chooses without naming a file: the
    /// targets of `cargo test` and the packages of `go test`, as `Run its checks` writes them
    /// (docs/desktop.md section 12.2). `None` when it chooses none.
    fn chosen<'g>(command: &str, names: &Names<'g>) -> Option<HashSet<&'g str>> {
        if !command.contains("cargo test") && !command.contains("go test") {
            return None;
        }
        let mut base = String::new();
        for part in shell::split(command) {
            let words = shell::words(&part.text).words;
            let words = words.iter().map(String::as_str);
            let words: Vec<&str> = words.skip_while(|w| shell::is_assignment(w)).collect();
            match words[..] {
                ["cd", to] => base = names.in_checkout(&normal(to)).unwrap_or("").to_owned(),
                ["cargo", "test", ref rest @ ..] => return targets(rest, names),
                ["go", "test", ref rest @ ..] => return packages(&base, rest, names),
                _ => {}
            }
        }
        None
    }

    fn targets<'g>(words: &[&str], names: &Names<'g>) -> Option<HashSet<&'g str>> {
        let mut out = HashSet::new();
        let mut chosen = false;
        let mut words = words.iter().take_while(|word| **word != "--");
        while let Some(word) = words.next() {
            let (option, value) = match word.split_once('=') {
                Some((option, value)) => (option, Some(value)),
                None => (*word, None),
            };
            match option {
                "--test" => {
                    let name = value.or_else(|| words.next().copied()).unwrap_or("");
                    let own = |path: &str| {
                        let (file, folder) = (format!("tests/{name}.rs"), format!("tests/{name}/"));
                        ends(path, &file)
                            || path.starts_with(&folder)
                            || path.contains(&format!("/{folder}"))
                    };
                    out.extend(names.tests().filter(|path| own(path)));
                    chosen = true;
                }
                "-p" | "--package" | "--lib" | "--bins" | "--bin" | "--doc" | "--example"
                | "--examples" => chosen = true,
                _ => {}
            }
        }
        chosen.then_some(out)
    }

    fn packages<'g>(base: &str, words: &[&str], names: &Names<'g>) -> Option<HashSet<&'g str>> {
        let folders = words.iter().filter(|w| **w == "." || w.starts_with("./"));
        let folders: Vec<String> = folders.map(|w| normal(w)).collect();
        if folders.is_empty() || folders.iter().any(|folder| folder.contains("...")) {
            return None;
        }
        let of_go = || names.tests().filter(|path| path.ends_with("_test.go"));
        let mut out = HashSet::new();
        for folder in folders {
            let folder = if folder == "." { "" } else { &folder };
            let whole = [base, folder].join("/");
            let whole = whole.trim_matches('/');
            let mut own: Vec<&str> = of_go().filter(|path| dir_of(path) == whole).collect();
            if own.is_empty() && !folder.is_empty() {
                own = of_go().filter(|path| ends(dir_of(path), folder)).collect();
            }
            out.extend(own);
        }
        Some(out)
    }

    /// Whether a path is `end` or ends with it at the border of a folder.
    fn ends(path: &str, end: &str) -> bool {
        path.strip_suffix(end)
            .is_some_and(|before| before.is_empty() || before.ends_with('/'))
    }

    /// What follows `top` in `word`, by the rule of the disk: Windows knows no case.
    fn below<'w>(word: &'w str, top: &str, windows: bool) -> Option<&'w str> {
        if !windows {
            return word.strip_prefix(top);
        }
        let mut rest = word.chars();
        for expected in top.chars() {
            let c = rest.next()?;
            if c != expected && !c.to_lowercase().eq(expected.to_lowercase()) {
                return None;
            }
        }
        Some(rest.as_str())
    }

    /// The files a text names, as whole words at the borders of a path: a file by its path from the
    /// top of the checkout or of its package, or by its name with the extension.
    struct Names<'g> {
        known: HashSet<&'g str>,
        by_name: HashMap<&'g str, Vec<&'g str>>,
        /// The folder of the checkout, without the letter of its drive: a `:` is a border.
        top: String,
        windows: bool,
        /// The files of each word looked up: the output of one check after the other says the same.
        looked: RefCell<HashMap<String, Rc<Vec<&'g str>>>>,
    }

    impl<'g> Names<'g> {
        fn new(g: &'g Graph, top: &str) -> Names<'g> {
            let mut by_name: HashMap<&str, Vec<&str>> = HashMap::new();
            let mut known: HashSet<&str> = HashSet::new();
            for path in g.files.keys().chain(&g.others) {
                if known.insert(path) {
                    by_name.entry(name_of(path)).or_default().push(path);
                }
            }
            let top = normal(top);
            let top = top.strip_prefix("/?/").unwrap_or(&top);
            let windows = top.as_bytes().get(1) == Some(&b':');
            Names {
                known,
                by_name,
                top: if windows { &top[2..] } else { top }.to_owned(),
                windows,
                looked: RefCell::default(),
            }
        }

        /// The test files of the checkout.
        fn tests(&self) -> impl Iterator<Item = &'g str> + '_ {
            self.known.iter().copied().filter(|path| is_test(path))
        }

        /// The path a word has from the top of the checkout, or as much of it as it says.
        fn in_checkout<'w>(&self, word: &'w str) -> Option<&'w str> {
            let mut path = word;
            if let Some(rooted) = word.strip_prefix('/') {
                let inside = below(word, &self.top, self.windows)
                    .and_then(|rest| rest.strip_prefix('/'))
                    .filter(|_| !self.top.is_empty());
                path = match inside {
                    Some(inside) => inside,
                    // A root of its own that a tool gives the checkout: `/src/a.ts`.
                    None if self.known.contains(rooted) => rooted,
                    None => return None,
                };
            }
            while let Some(up) = path.strip_prefix("../").or_else(|| path.strip_prefix("./")) {
                path = up;
            }
            // Code of others, also where it lies in the checkout.
            let mut folders = path.split('/').rev().skip(1);
            (!folders.any(|part| matches!(part, "node_modules" | "site-packages"))).then_some(path)
        }

        /// The files a word can mean: the one with that path, else those whose path ends with it.
        fn files_of(&self, word: &Word) -> Rc<Vec<&'g str>> {
            let key = word.join(" ");
            if let Some(known) = self.looked.borrow().get(&key) {
                return Rc::clone(known);
            }
            let found = Rc::new(self.look(word));
            self.looked.borrow_mut().insert(key, Rc::clone(&found));
            found
        }

        fn look(&self, word: &Word) -> Vec<&'g str> {
            for said in word {
                let Some(path) = self.in_checkout(said).filter(|p| has_extension(p)) else {
                    continue;
                };
                if let Some(known) = self.known.get(path) {
                    return vec![known];
                }
                let same = self.by_name.get(name_of(path)).into_iter().flatten();
                let ending: Vec<&str> = same
                    .filter(|p| {
                        p.strip_suffix(path)
                            .is_some_and(|before| before.ends_with('/'))
                    })
                    .copied()
                    .collect();
                if !ending.is_empty() {
                    return ending;
                }
            }
            Vec::new()
        }
    }

    /// What the text of a check says.
    struct Said<'g> {
        /// The words of its command and of its output that can name files.
        words: Vec<Word>,
        /// Its command runs tests: a linter, a type check or a build says nothing of a test file.
        tests: bool,
        /// The test files its command names, and its output.
        command: HashSet<&'g str>,
        output: HashSet<&'g str>,
        /// The command names a test file, or a part of the tests: it did not run the suite.
        specific: bool,
        /// The test files the run was given by name: by its command or by the script npm prints.
        given: HashSet<&'g str>,
        /// A failed run whose output names test files, and those it says failed.
        names: bool,
        blames: bool,
        blamed: HashSet<&'g str>,
        /// The command as one run of it compares with another.
        same: String,
    }

    /// Whether a check command (section 5.4) runs tests.
    fn runs_tests(command: &str) -> bool {
        CHECKS
            .iter()
            .filter(|c| {
                ["test", "jest", "verify"]
                    .iter()
                    .any(|word| c.contains(word))
            })
            .any(|c| command.contains(c))
    }

    /// Whether a line of output says that something failed, in other words than the name of a test
    /// file: `error.test.js` may pass.
    fn says_failed(line: &str) -> bool {
        let words = line.split(|c: char| c.is_whitespace() || "\"'()[]:,".contains(c));
        let rest: Vec<&str> = words.filter(|word| !is_test(word)).collect();
        let rest = rest.join(" ").to_lowercase();
        ["fail", "error", "not ok", "✖", "✗"]
            .iter()
            .any(|word| rest.contains(word))
    }

    fn names_test(word: &Word) -> bool {
        word.iter().any(|w| is_test(w) && !w.contains('*'))
    }

    /// The words of a line that name a file and a line in it (`test/a.test.js:6:1`).
    fn places(line: &str) -> Vec<Word> {
        let border = |c: char| c.is_whitespace() || "\"'`,;|=<>()".contains(c);
        line.split(border)
            .filter_map(|raw| raw.trim_end_matches(':').rsplit_once(':'))
            .filter(|(_, line)| !line.is_empty() && line.bytes().all(|b| b.is_ascii_digit()))
            .flat_map(|(file, _)| file_words(file))
            .collect()
    }

    /// The command of a script, as npm and pnpm (`> node --test test/a.test.js`) and yarn
    /// (`$ vitest run`) print it before they run it. `> 12 | expect(…)` is a line of a report.
    fn scripted(line: &str) -> Option<&str> {
        let line = line.trim_start();
        let rest = line
            .strip_prefix("> ")
            .or_else(|| line.strip_prefix("$ "))?;
        (!rest.trim_start().starts_with(|c: char| c.is_ascii_digit())).then_some(rest)
    }

    fn read<'g>(check: &Check, names: &Names<'g>) -> Said<'g> {
        let output = plain(&check.output);
        let (command, printed) = (command_words(&check.command), file_words(&output));
        let tests = runs_tests(&check.command);
        let files = |words: &[Word]| -> HashSet<&'g str> {
            let words = words.iter().filter(|_| tests);
            words
                .flat_map(|w| names.files_of(w).to_vec())
                .filter(|path| is_test(path))
                .collect()
        };
        let mut named = files(&command);
        let chosen = chosen(&check.command, names);
        let specific = chosen.is_some()
            || !named.is_empty()
            || check
                .command
                .split_whitespace()
                .any(|w| is_test(w.trim_matches(['"', '\''])));
        named.extend(chosen.into_iter().flatten());
        let mut said = Said {
            command: named.clone(),
            output: files(&printed),
            tests,
            specific,
            given: named,
            names: false,
            blames: false,
            blamed: HashSet::new(),
            same: same_command(&check.command),
            words: Vec::new(),
        };
        if tests && check.told == Told::Failed {
            let mut placed: HashSet<&'g str> = HashSet::new();
            for line in output.split('\n') {
                let mut words = file_words(line);
                words.retain(names_test);
                if words.is_empty() {
                    continue;
                }
                said.names = true;
                if scripted(line).is_some() {
                    said.given.extend(files(&words));
                }
                if says_failed(line) {
                    said.blames = true;
                    said.blamed.extend(files(&words));
                }
                let mut at = places(line);
                at.retain(names_test);
                placed.extend(files(&at));
            }
            // Some runners name the file on a line of its own, with the place of the failure and
            // no word for it: `test at test/a.test.js:6:1` of Node, `panicked at tests/a.rs:3:5`.
            if !said.blames && !placed.is_empty() {
                said.blames = true;
                said.blamed = placed;
            }
        }
        said.words = command;
        said.words.extend(printed);
        said
    }

    /// The command as one run of it compares with another: without what only passes its output on
    /// (`npm test 2>&1 | tail -20`).
    fn same_command(command: &str) -> String {
        // The pipe after the last `&` or `;`; `a || b` is a command of its own.
        let bytes = command.as_bytes();
        let single = |at: usize| {
            bytes[at] == b'|'
                && bytes.get(at + 1) != Some(&b'|')
                && (at == 0 || bytes[at - 1] != b'|')
        };
        let tail = command.rfind(['&', ';']).map_or(0, |at| at + 1);
        let cut = (tail..bytes.len()).find(|at| single(*at));
        let kept = &command[..cut.unwrap_or(command.len())];
        let mut out: Vec<&str> = Vec::new();
        let mut words = kept.split_whitespace();
        while let Some(word) = words.next() {
            let to = word
                .strip_prefix(|c: char| c.is_ascii_digit())
                .unwrap_or(word);
            match to.strip_prefix('>') {
                // `>log`, `2>&1`; `> log` says where in the next word.
                Some("" | ">") => {
                    words.next();
                }
                Some(_) => {}
                None => out.push(word),
            }
        }
        out.join(" ")
    }

    /// The newest result of a test file.
    #[derive(Debug, Clone, Copy)]
    struct Found {
        run: usize,
        failed: bool,
    }

    /// What Impact says of a test file; the paths and times are of the first change after its run.
    #[derive(Debug, Clone, Copy)]
    pub struct TestAnswer<'g> {
        pub failed: bool,
        /// The time of the run.
        pub at: i64,
        /// Something the test stands on changed.
        pub changed: Option<(i64, &'g str)>,
        /// One of the files asked about changed, which the test does not stand on.
        pub apart: Option<(i64, &'g str)>,
    }

    /// The check mark of one node and the check it is of.
    pub struct Mark<'g> {
        pub node: usize,
        pub state: &'static str,
        pub text: Coded,
        /// The time of the newest check that counts for the node.
        pub at: i64,
        pub check: &'g Check,
    }

    /// The checks of a checkout, read against the graph of its files.
    pub struct Checks<'g> {
        g: &'g Graph,
        live: &'g Live,
        names: Names<'g>,
        net: Net<'g>,
        said: Vec<Said<'g>>,
        /// By check, the newest told run of the same command.
        latest: Vec<usize>,
        found: HashMap<&'g str, Found>,
        /// By edit, the files that changed with it, by number.
        touched: Vec<Rc<Vec<u32>>>,
        /// By check, the first edit after it began of what each file stands on: one walk each.
        after: RefCell<HashMap<usize, Rc<Vec<u32>>>>,
    }

    impl<'g> Checks<'g> {
        /// `top` is the folder of the checkout: a path from the root of the disk names a file only
        /// below it.
        pub fn new(g: &'g Graph, live: &'g Live, top: &str) -> Checks<'g> {
            let names = Names::new(g, top);
            let net = Net::new(g);
            let said: Vec<Said> = live.checks.iter().map(|c| read(c, &names)).collect();
            let mut newest: HashMap<&str, usize> = HashMap::new();
            let latest = said
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    if live.checks[i].told == Told::Untold {
                        i
                    } else {
                        *newest.entry(&s.same).or_insert(i)
                    }
                })
                .collect();
            let mut paths: HashMap<&str, Rc<Vec<u32>>> = HashMap::new();
            let touched = live
                .edits
                .iter()
                .map(|e| {
                    let files = paths.entry(&e.path).or_insert_with(|| {
                        let own = net.number.get(e.path.as_str()).copied();
                        let mut files: Vec<u32> = own.into_iter().collect();
                        // A test file that is gone was not of the code.
                        if !g.files.contains_key(&e.path)
                            && !is_test(&e.path)
                            && let Some(m) = module_of(g, &e.path)
                        {
                            files.extend(m.files.iter().map(|p| net.number[p.as_str()]));
                        }
                        Rc::new(files)
                    });
                    Rc::clone(files)
                })
                .collect();
            let mut out = Checks {
                g,
                live,
                names,
                net,
                said,
                latest,
                found: HashMap::new(),
                touched,
                after: RefCell::default(),
            };
            out.decide();
            out
        }

        /// The newest result of each test file, from the checks that run tests: the newest one that
        /// names it, or a run of the whole suite. A run that failed and blames no file fails the
        /// ones it names, or all of them: the pass of an older run says nothing then. One that was
        /// given files by name fails all of them, unless it blames one of these.
        fn decide(&mut self) {
            let mut open: BTreeSet<&'g str> = self
                .g
                .files
                .values()
                .filter(|f| f.test)
                .map(|f| f.path.as_str())
                .collect();
            for (run, said) in self.said.iter().enumerate() {
                let told = self.live.checks[run].told;
                if !said.tests || told == Told::Untold {
                    continue;
                }
                let failed = told == Told::Failed;
                let own = said.given.iter().any(|path| said.blamed.contains(path));
                for path in said.command.iter().chain(&said.output) {
                    if !open.remove(path) {
                        continue;
                    }
                    let spared = said.blames
                        && !said.blamed.contains(path)
                        && (own || !said.command.contains(path));
                    let failed = failed && !spared;
                    self.found.insert(path, Found { run, failed });
                }
                if !said.specific && !(failed && said.names) {
                    let rest = std::mem::take(&mut open).into_iter();
                    self.found
                        .extend(rest.map(|path| (path, Found { run, failed })));
                    break;
                }
            }
        }

        /// Whether an edit came after a check began. An agent does one thing after the other, so
        /// what the check's own agent changed before the check was reported came before it; and
        /// what the check itself wrote (a snapshot, a generated file) it wrote for its own tests.
        /// The person can go on editing while their check runs, and nobody can tell what they wrote
        /// from what the check did: only a snapshot is taken for the check's.
        fn later(edit: &Edit, check: &Check) -> bool {
            if check.person {
                // What a scan found after a command has the time at which the command began.
                let found = edit.via == Some(check.event);
                let own = found
                    || edit.session == check.session && check.end.is_some_and(|end| edit.at <= end);
                return (found || edit.at > check.began) && !(own && is_snapshot(&edit.path));
            }
            if edit.via == Some(check.event) {
                return false;
            }
            // A check that waited for its approval began after the time of its event.
            if (edit.at, edit.event) > (check.at.max(check.began), check.event) {
                return true;
            }
            let own = edit.session == check.session && edit.subagent == check.subagent;
            !own && edit.at > check.began
        }

        /// By file, the first edit of what it stands on after the check began.
        fn after(&self, run: usize) -> Rc<Vec<u32>> {
            if let Some(known) = self.after.borrow().get(&run) {
                return Rc::clone(known);
            }
            let check = &self.live.checks[run];
            let later = self
                .live
                .edits
                .iter()
                .enumerate()
                .filter(|(_, edit)| Checks::later(edit, check));
            let sources =
                later.flat_map(|(i, _)| self.touched[i].iter().map(move |file| (*file, i as u32)));
            let walked = Rc::new(spread(sources, &self.net.importers));
            self.after.borrow_mut().insert(run, Rc::clone(&walked));
            walked
        }

        /// The first edit after the check of what a test file stands on.
        fn changed(&self, path: &str, run: usize) -> Option<&'g Edit> {
            let number = *self.net.number.get(path)?;
            let edit = self.after(run)[number as usize];
            (edit != NONE).then(|| &self.live.edits[edit as usize])
        }

        /// What Impact of `start` says of a test file; `None` when nothing ran it.
        pub fn test(&self, path: &str, start: &[String]) -> Option<TestAnswer<'g>> {
            let found = self.found.get(path)?;
            let check = &self.live.checks[found.run];
            let said = |edit: &'g Edit| (edit.at, edit.path.as_str());
            let changed = self.changed(path, found.run).map(said);
            let mut edits = self.live.edits.iter();
            let apart = edits.find(|e| start.contains(&e.path) && Checks::later(e, check));
            Some(TestAnswer {
                failed: found.failed,
                at: check.at,
                changed,
                apart: apart.map(said).filter(|_| changed.is_none()),
            })
        }

        /// When a test file last ran without a told result (section 3.3), while nothing it stands on
        /// and none of the files asked about changed since: that it ran is all that is known.
        pub fn untold(&self, path: &str, start: &[String]) -> Option<i64> {
            let run = self.said.iter().enumerate().position(|(run, said)| {
                said.tests
                    && self.live.checks[run].told == Told::Untold
                    && (!said.specific || said.command.contains(path) || said.output.contains(path))
            })?;
            let check = &self.live.checks[run];
            let mut edits = self.live.edits.iter();
            let asked = edits.any(|e| start.contains(&e.path) && Checks::later(e, check));
            (!asked && self.changed(path, run).is_none()).then_some(check.at)
        }

        /// The results of the test files with a run since `from`, as `FlowNode.tests` has them.
        pub fn results(&self, from: i64) -> HashMap<String, &'static str> {
            let since = |found: &Found| self.live.checks[found.run].at >= from;
            self.found
                .iter()
                .filter(|(_, found)| since(found))
                .map(|(path, found)| {
                    let result = if found.failed { "failed" } else { "passed" };
                    ((*path).to_owned(), result)
                })
                .collect()
        }

        /// The files that a session edited before a check of it since `from` that failed, for each
        /// session its newest one, when no newer run of the command passed.
        pub fn failed_at(&self, from: i64) -> BTreeSet<&'g str> {
            let mut seen: HashSet<i64> = HashSet::new();
            let mut files = BTreeSet::new();
            for (run, check) in self.live.checks.iter().enumerate() {
                if check.at < from || check.told == Told::Untold || !seen.insert(check.session) {
                    continue;
                }
                if [run, self.latest[run]].map(|r| self.live.checks[r].told) == [Told::Failed; 2] {
                    let before = self.live.edits.iter().filter(|e| {
                        e.session == check.session
                            && e.at >= from
                            && (e.at, e.event) < (check.at, check.event)
                    });
                    files.extend(before.map(|e| e.path.as_str()));
                }
            }
            files
        }

        /// The answer of the whole graph drawn, with its marks since `from`.
        pub fn answer(&self, nodes: &[FlowNode], edges: &[FlowEdge], from: i64) -> FlowChecks {
            let boxes = Boxes::new(self.g, nodes);
            let tests = self.boxes(nodes);
            FlowChecks {
                seq: self.live.seq,
                nodes: self
                    .marks(&boxes, edges, &tests, from, None)
                    .into_iter()
                    .map(|mark| CheckMark {
                        node: nodes[mark.node].id.clone(),
                        state: mark.state,
                        text: mark.text,
                        at: mark.at,
                        check: mark.check.event,
                    })
                    .collect(),
                tests: tests.into_iter().map(|t| t.said).collect(),
                began: self
                    .live
                    .checks
                    .iter()
                    .filter(|c| c.began != c.at)
                    .map(|c| (c.event, c.began))
                    .collect(),
            }
        }

        fn boxes(&self, nodes: &[FlowNode]) -> Vec<TestBox> {
            let mut out = Vec::new();
            for (node, n) in nodes.iter().enumerate() {
                let Some(tests) = n.tests.as_ref().filter(|t| !n.open && !t.is_empty()) else {
                    continue;
                };
                let paths = tests.iter().map(|t| t.path.as_str());
                out.push(self.tests_of(node, &n.id, paths));
            }
            out
        }

        fn tests_of<'p>(
            &self,
            node: usize,
            id: &str,
            paths: impl Iterator<Item = &'p str>,
        ) -> TestBox {
            let mut since = None;
            let mut runs: Vec<usize> = Vec::new();
            let mut failed: BTreeSet<usize> = BTreeSet::new();
            let files: Vec<CheckedFile> = paths
                .map(|path| {
                    let found = self.found.get(path);
                    let changed = found
                        .filter(|f| !f.failed)
                        .and_then(|f| self.changed(path, f.run));
                    if let Some(edit) = changed {
                        since = Some(since.map_or(edit.at, |at: i64| at.min(edit.at)));
                    }
                    runs.extend(found.map(|f| f.run));
                    failed.extend(found.filter(|f| f.failed).map(|f| f.run));
                    CheckedFile {
                        path: path.to_owned(),
                        result: match found {
                            None => "not-run",
                            Some(f) if f.failed => "failed",
                            Some(_) if changed.is_some() => "stale",
                            Some(_) => "passed",
                        },
                        check: found.map(|f| self.live.checks[f.run].event),
                        began: found.map(|f| self.live.checks[f.run].began),
                    }
                })
                .collect();
            TestBox {
                node,
                passed: files.iter().all(|f| f.result == "passed"),
                failed: failed.len(),
                newest: runs.iter().min().copied(),
                oldest: runs.iter().max().copied(),
                said: CheckBox {
                    node: id.to_owned(),
                    files,
                    since,
                },
            }
        }

        /// The mark of one node of the level it is drawn at, a tests box and a test file as well.
        pub fn mark(
            &self,
            nodes: &[FlowNode],
            edges: &[FlowEdge],
            node: &FlowNode,
        ) -> Option<Mark<'g>> {
            let test_file = node.level == "file" && is_test(&node.path);
            if !test_file && node.level != "tests" {
                let boxes = Boxes::new(self.g, nodes);
                let only = nodes.iter().position(|n| n.id == node.id)?;
                let tests = self.boxes(nodes);
                return self
                    .marks(&boxes, edges, &tests, i64::MIN, Some(only))
                    .pop();
            }
            let listed = node.tests.iter().flatten().map(|t| t.path.as_str());
            let own = test_file.then_some(node.path.as_str());
            let tests = self.tests_of(0, &node.id, listed.chain(own));
            let check = &self.live.checks[tests.newest?];
            let (state, text) = if tests.failed > 0 {
                ("failed", codes::overlay_checks_failed(tests.failed as i64))
            } else if let Some(at) = tests.said.since {
                ("stale", codes::overlay_checks_stale(at))
            } else if tests.passed {
                ("passed", codes::overlay_checks_passed())
            } else {
                return None;
            };
            Some(Mark {
                node: 0,
                state,
                text,
                at: check.at,
                check,
            })
        }

        /// Whether a command names a file of the node, as one of this node alone, or its folder.
        pub fn names(&self, nodes: &[FlowNode], node: &FlowNode, command: &str) -> bool {
            let boxes = Boxes::new(self.g, nodes);
            let own = |at: usize| nodes[at].id == node.id;
            let folder = |w: &str| !node.path.is_empty() && normal(w) == node.path;
            file_words(command)
                .iter()
                .filter_map(|word| self.node_of(&boxes, word))
                .any(own)
                || command
                    .split(|c: char| c.is_whitespace() || "\"'`;|&<>()=".contains(c))
                    .any(folder)
        }

        /// The node of the file a word names, when it can be the file of one node alone.
        fn node_of(&self, boxes: &Boxes, word: &Word) -> Option<usize> {
            let only = |mut found: Vec<Option<usize>>| {
                found.dedup();
                (found.len() == 1).then(|| found[0]).flatten()
            };
            let files = self.names.files_of(word);
            if !files.is_empty() {
                return only(files.iter().map(|path| boxes.of(path)).collect());
            }
            // A file the map does not know: by its folder.
            for said in word {
                let Some(path) = self.names.in_checkout(said) else {
                    continue;
                };
                if !path.contains('/') || !has_extension(path) {
                    continue;
                }
                let folder = dir_of(path);
                if let Some(node) = boxes.modules.get(folder) {
                    return Some(*node);
                }
                if let Some(node) = boxes.container(path) {
                    return Some(node);
                }
                // A path from the top of a package: the one module whose path ends with its folder.
                let ends = |p: &str| p.strip_suffix(folder).is_some_and(|b| b.ends_with('/'));
                let found: Vec<Option<usize>> = boxes
                    .modules
                    .iter()
                    .filter(|(p, _)| ends(p))
                    .map(|(_, node)| Some(*node))
                    .collect();
                if !found.is_empty() {
                    return only(found);
                }
            }
            None
        }

        /// What every node says that a check since `from` counts for, or the node `only`.
        fn marks(
            &self,
            boxes: &Boxes,
            edges: &[FlowEdge],
            tests: &[TestBox],
            from: i64,
            only: Option<usize>,
        ) -> Vec<Mark<'g>> {
            let nodes = boxes.nodes;
            let checks = &self.live.checks;
            // The files of each node, by number.
            let mut files: Vec<Vec<u32>> = vec![Vec::new(); nodes.len()];
            for (path, number) in &self.net.number {
                if let Some(node) = boxes.of(path) {
                    files[node].push(*number);
                }
            }
            // What the tests of a failed box reach, over the arrows drawn or by their imports, and
            // what those of the boxes that passed import; of several boxes the oldest run counts.
            let red = Reach::new(self, boxes, edges, tests);
            let mut fresh: Vec<&TestBox> = tests.iter().filter(|t| t.passed).collect();
            // By time, as the checks are ordered: the newest first.
            fresh.sort_by_key(|t| Reverse(t.oldest));
            let passing = spread(
                fresh
                    .iter()
                    .enumerate()
                    .flat_map(|(i, t)| self.numbers(t).map(move |n| (n, i as u32))),
                &self.net.imports,
            );
            // The checks that count for each node, the newest first.
            let mut first: HashMap<i64, HashMap<usize, (i64, i64)>> = HashMap::new();
            // The first edit of each node by anybody.
            let mut first_of_all: HashMap<usize, i64> = HashMap::new();
            for e in &self.live.edits {
                if let Some(node) = boxes.of(&e.path) {
                    let nodes = first.entry(e.session).or_default();
                    nodes.entry(node).or_insert((e.at, e.event));
                    first_of_all.entry(node).or_insert(e.at);
                }
            }
            let mut counted: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
            let count = |counted: &mut Vec<Vec<usize>>, node: usize, run: usize| {
                if counted[node].last() != Some(&run) {
                    counted[node].push(run);
                }
            };
            let mut looked: HashMap<&Word, Option<usize>> = HashMap::new();
            for (run, check) in checks.iter().enumerate() {
                if check.told == Told::Untold {
                    continue;
                }
                if check.person {
                    for (node, at) in &first_of_all {
                        if *at < check.began {
                            count(&mut counted, *node, run);
                        }
                    }
                } else {
                    for (node, at) in first.get(&check.session).into_iter().flatten() {
                        if *at < (check.at, check.event) {
                            count(&mut counted, *node, run);
                        }
                    }
                }
                for word in &self.said[run].words {
                    let node = *looked
                        .entry(word)
                        .or_insert_with(|| self.node_of(boxes, word));
                    if let Some(node) = node {
                        count(&mut counted, node, run);
                    }
                }
            }
            let mut out = Vec::new();
            for (node, relevant) in counted.iter().enumerate() {
                let n = &nodes[node];
                if matches!(n.level, "tests" | "other" | "external")
                    || only.is_some_and(|only| only != node)
                {
                    continue;
                }
                let Some(at) = relevant.first().map(|run| checks[*run].at) else {
                    continue;
                };
                if at < from {
                    continue;
                }
                let failed = |run: usize| checks[run].told == Told::Failed;
                // The newest one that says something: a command that failed says so until it passes
                // again, and only one that runs tests can say that they pass.
                let first = relevant
                    .iter()
                    .position(|r| (failed(*r) && failed(self.latest[*r])) || self.said[*r].tests);
                let telling = relevant[first.unwrap_or(0)];
                let latest = self.latest[telling];
                // A newer pass of the command that failed counts for the node like the failure did.
                let newest = if failed(telling) && !failed(latest) {
                    latest
                } else {
                    telling
                };
                let failure = [newest, latest].into_iter().find(|run| failed(*run));
                // All tests of a box that reaches the node passed, and nothing they stand on
                // changed since.
                let red = red.reaches(node, &files[node]);
                let least = |of: &[u32]| {
                    files[node]
                        .iter()
                        .map(|f| of[*f as usize])
                        .min()
                        .filter(|value| *value != NONE)
                };
                let pass = least(&passing)
                    .filter(|_| !red)
                    .and_then(|i| fresh[i as usize].oldest);
                // A check is newer than another when its number is lower.
                let pass = pass.filter(|pass| failure.is_none_or(|run| *pass < run));
                let (state, text) = if pass.is_some() {
                    ("passed", codes::overlay_checks_passed())
                } else if let Some(edit) = least(&self.after(newest)) {
                    let at = self.live.edits[edit as usize].at;
                    ("stale", codes::overlay_checks_stale(at))
                } else if failed(newest) {
                    // Each command once, by its newest run, and no failure that something
                    // changed after.
                    let commands: BTreeSet<usize> =
                        relevant.iter().map(|run| self.latest[*run]).collect();
                    let stands =
                        |run: &&usize| failed(**run) && least(&self.after(**run)).is_none();
                    let count = commands.iter().filter(stands).count();
                    ("failed", codes::overlay_checks_failed(count as i64))
                } else if first.is_some() && failure.is_none() && !red {
                    ("passed", codes::overlay_checks_passed())
                } else {
                    continue;
                };
                out.push(Mark {
                    node,
                    state,
                    text,
                    at,
                    check: &checks[pass.unwrap_or(newest)],
                });
            }
            out
        }

        /// The numbers of the test files of a box.
        fn numbers<'t>(&'t self, tests: &'t TestBox) -> impl Iterator<Item = u32> + 't {
            let files = tests.said.files.iter();
            files.filter_map(|f| self.net.number.get(f.path.as_str()).copied())
        }
    }

    /// A tests box with what its files say, and the checks they have it from, by number.
    struct TestBox {
        node: usize,
        passed: bool,
        /// How many checks fail a file of it.
        failed: usize,
        newest: Option<usize>,
        oldest: Option<usize>,
        said: CheckBox,
    }

    /// What the tests of the failed boxes reach.
    struct Reach {
        nodes: Vec<u32>,
        files: Vec<u32>,
    }

    impl Reach {
        fn new(checks: &Checks, boxes: &Boxes, edges: &[FlowEdge], tests: &[TestBox]) -> Reach {
            let red = || tests.iter().filter(|t| t.failed > 0);
            let ids = boxes.nodes.iter().enumerate();
            let ids: HashMap<&str, u32> = ids.map(|(i, n)| (n.id.as_str(), i as u32)).collect();
            let pairs: Vec<(u32, u32)> = edges
                .iter()
                .filter_map(|e| Some((*ids.get(e.from.as_str())?, *ids.get(e.to.as_str())?)))
                .collect();
            Reach {
                nodes: spread(
                    red().map(|t| (t.node as u32, 0)),
                    &Lines::new(boxes.nodes.len(), &pairs, false),
                ),
                files: spread(
                    red().flat_map(|t| checks.numbers(t)).map(|n| (n, 0)),
                    &checks.net.imports,
                ),
            }
        }

        fn reaches(&self, node: usize, files: &[u32]) -> bool {
            self.nodes[node] != NONE || files.iter().any(|f| self.files[*f as usize] != NONE)
        }
    }

    /// The boxes drawn, by what they stand for.
    struct Boxes<'v> {
        g: &'v Graph,
        nodes: &'v [FlowNode],
        files: HashMap<&'v str, usize>,
        tests: HashMap<&'v str, usize>,
        modules: BTreeMap<&'v str, usize>,
        folders: HashMap<&'v str, usize>,
        others: HashMap<&'v str, usize>,
        smaller: Option<usize>,
    }

    impl<'v> Boxes<'v> {
        fn new(g: &'v Graph, nodes: &'v [FlowNode]) -> Boxes<'v> {
            let mut out = Boxes {
                g,
                nodes,
                files: HashMap::new(),
                tests: HashMap::new(),
                modules: BTreeMap::new(),
                folders: HashMap::new(),
                others: HashMap::new(),
                smaller: None,
            };
            for (i, n) in nodes.iter().enumerate().filter(|(_, n)| !n.open) {
                let path = n.path.as_str();
                match n.level {
                    "file" | "asset" => out.files.insert(path, i),
                    "tests" => out.tests.insert(path, i),
                    "module" => out.modules.insert(path, i),
                    "other" => out.others.insert(path, i),
                    _ if n.id == super::super::cluster::SMALLER => out.smaller.replace(i),
                    "folder" | "cluster" => out.folders.insert(path, i),
                    _ => None,
                };
            }
            out
        }

        /// The deepest closed folder or cluster above a path.
        fn container(&self, path: &str) -> Option<usize> {
            super::super::files::ancestors(path)
                .filter(|dir| !dir.is_empty())
                .find_map(|dir| self.folders.get(dir).copied())
        }

        /// The node that draws a file: its own, the tests box or the module of its folder, or the
        /// closed box above them. A file that is no source file is of the module of its folder.
        fn of(&self, path: &str) -> Option<usize> {
            if let Some(own) = self.files.get(path) {
                return Some(*own);
            }
            let (module, folder) = match self.g.files.get(path) {
                Some(f) if f.test => {
                    if let Some(tests) = self.tests.get(f.folder.as_str()) {
                        return Some(*tests);
                    }
                    (None, Some(f.folder.as_str()))
                }
                Some(f) => (Some(f.module.as_str()), Some(f.folder.as_str())),
                None => {
                    let m = module_of(self.g, path);
                    (m.map(|m| m.dir.as_str()), m.map(|m| m.folder.as_str()))
                }
            };
            if let Some(module) = module.and_then(|dir| self.modules.get(dir)) {
                return Some(*module);
            }
            if let Some(folder) = folder.and_then(|dir| self.folders.get(dir)) {
                return Some(*folder);
            }
            let other = || {
                super::super::files::ancestors(path).find_map(|dir| self.others.get(dir).copied())
            };
            let other = || other().filter(|_| !self.g.files.contains_key(path));
            self.container(path).or_else(other).or(self.smaller)
        }
    }
}
