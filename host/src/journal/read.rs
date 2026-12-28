//! The read methods of docs/extension.md section 22.1, and `journal.open`. Every result is a
//! record of section 22.2.
use super::{
    Journal,
    blame::AttributedBlame,
    internal,
    model::{
        Decision, EpisodeView, JournalEvent, Opened, Since, Version, VersionView, Workspace,
        contract2,
    },
    paths,
    rows::{
        self, DECISION_COLUMNS, DECISION_EPISODE_COLUMNS, EPISODE_COLUMNS, EVENT_COLUMNS, Ep,
        EpisodeRow, EventRow, VERSION_COLUMNS, blob_text, decision_record_row, decision_row,
        episode_row, event_row, verification_of, version_row,
    },
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    changes::{data, detail},
    coded,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};

/// The host a session belongs to, as this host names itself (section 22.2, `Session.host`).
pub const LOCAL_HOST: &str = "local";

/// The `process`, `usage`, `plan` and `now` of a session as stored, JSON text.
struct Extra {
    /// The stored tool: the actor of an agent session, the label of an other session (section 21).
    tool: Option<String>,
    origin: String,
    control: Option<String>,
    process: Option<Value>,
    run: Option<String>,
    usage: Option<Value>,
    plan: Value,
    now: Option<Value>,
    risk: i64,
    hooks_missing: bool,
    unread: Option<contract2::Unread>,
}

fn json(text: Option<String>) -> Option<Value> {
    text.and_then(|t| serde_json::from_str(&t).ok())
}

fn extra(c: &Connection, id: i64) -> rusqlite::Result<Extra> {
    c.query_row(
        "SELECT origin, control, process, run, usage, plan, now, risk, hooks_missing, tool, link,
           (SELECT SUM(skipped) FROM transcripts WHERE session=?1),
           (SELECT SUM(hidden) FROM transcripts WHERE session=?1)
         FROM sessions WHERE id=?1",
        [id],
        |r| {
            let count = |index: usize| -> rusqlite::Result<Option<i64>> {
                Ok(r.get::<_, Option<i64>>(index)?.filter(|n| *n > 0))
            };
            let unread = contract2::Unread {
                long: count(11)?,
                unknown: count(12)?,
                link: json(r.get(10)?).and_then(|v| serde_json::from_value(v).ok()),
            };
            Ok(Extra {
                unread: (unread != contract2::Unread::default()).then_some(unread),
                tool: r.get(9)?,
                origin: r.get(0)?,
                control: r.get(1)?,
                process: json(r.get(2)?),
                run: r.get(3)?,
                usage: json(r.get(4)?),
                plan: json(r.get(5)?).unwrap_or_else(|| Value::Array(Vec::new())),
                now: json(r.get(6)?),
                risk: r.get(7)?,
                hooks_missing: r.get::<_, i64>(8)? != 0,
            })
        },
    )
}

/// The IDs of a session's episodes, oldest first, and the number of the newest.
fn episode_ids(c: &Connection, session: i64) -> rusqlite::Result<(Vec<i64>, Option<i64>)> {
    let mut stmt =
        c.prepare_cached("SELECT id, number FROM episodes WHERE session=?1 ORDER BY started, id")?;
    let mut rows = stmt.query([session])?;
    let (mut ids, mut newest) = (Vec::new(), None);
    while let Some(row) = rows.next()? {
        ids.push(row.get(0)?);
        newest = Some(row.get(1)?);
    }
    Ok((ids, newest))
}

/// The session of section 22.2.
pub(super) fn session_record(
    c: &Connection,
    ep: &Ep,
    now: i64,
) -> rusqlite::Result<contract2::Session> {
    let x = extra(c, ep.id)?;
    let (episodes, number) = episode_ids(c, ep.id)?;
    let (state, ended) = ep.state_at(now);
    // Section 3.1: the tool of an agent session is its actor; an other session keeps the label
    // it was sent with (section 21), which is what `sessions.tool` holds for it.
    let tool = match x.tool.as_deref() {
        Some(label) if ep.actor == "other" && !label.is_empty() => label.to_owned(),
        _ => ep.actor.clone(),
    };
    let mut session = contract2::Session {
        id: ep.id,
        number,
        workspace: ep.workspace.clone(),
        actor: ep.actor.clone(),
        tool,
        agent_session: (!ep.session.is_empty()).then(|| ep.session.clone()),
        title: ep.title.clone(),
        model: ep.model.clone(),
        tree: ep.tree.clone(),
        branch: ep.branch.clone(),
        state,
        started: ep.started,
        updated: ep.updated,
        ended,
        counts: contract2::SessionCounts {
            episodes: episodes.len() as i64,
            prompts: ep.counts.prompts,
            edits: ep.counts.edits,
            commands: ep.counts.commands,
            failures: ep.counts.failures,
        },
        verification: ep.verification(),
        origin: x.origin,
        control: x.control,
        process: x.process,
        run: x.run,
        usage: x.usage,
        plan: x.plan,
        now: x.now,
        risk: x.risk,
        risks: crate::risk::counts(c, ep.id)?,
        hooks_missing: x.hooks_missing,
        hooked: super::checks::hooked(c, ep.id)?,
        unread: x.unread,
        episodes,
        host: LOCAL_HOST.to_owned(),
        seq: ep.seq,
    };
    session.now = Some(super::now::for_session(c, &session, now)?);
    Ok(session)
}

/// The episode of section 22.2. A running episode of a session that reads as ended (6 hours
/// without events) reads as done.
fn episode_record(row: EpisodeRow, session_ended: Option<i64>) -> contract2::Episode {
    let verification = verification_of(&row.checks, row.last_edit);
    let (state, ended) = match (row.state.as_str(), session_ended) {
        ("running", Some(at)) => ("done".to_owned(), Some(at)),
        _ => (row.state, row.ended),
    };
    contract2::Episode {
        id: row.id,
        number: row.number,
        workspace: row.workspace,
        session: row.session,
        actor: row.actor,
        title: row.title,
        instruction: row.instruction,
        via: row.via,
        state,
        started: row.started,
        ended,
        counts: contract2::EpisodeCounts {
            edits: row.edits,
            commands: row.commands,
            failures: row.failures,
        },
        verification,
        subagent: row.subagent,
        seq: row.seq,
    }
}

fn collect<T>(
    rows: rusqlite::Result<impl Iterator<Item = rusqlite::Result<T>>>,
) -> ApiResult<Vec<T>> {
    rows.map_err(internal)?
        .collect::<rusqlite::Result<_>>()
        .map_err(internal)
}

fn unknown_episode() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "changes.refused.unknownEpisode",
            json!({}),
            "This work is not in the records."
        ),
    )
}

impl Journal {
    /// The person asked for something the journal no longer has, for example from a window that
    /// was opened before: each refusal carries its code (section 22.1).
    fn require(&self, workspace: &str) -> ApiResult<Workspace> {
        rows::workspace(self.db(), workspace)
            .map_err(internal)?
            .ok_or_else(|| {
                refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "changes.refused.unknownWorkspace",
                        json!({}),
                        "This project is not in the records."
                    ),
                )
            })
    }

    pub fn workspaces(&self) -> ApiResult<Vec<Workspace>> {
        let mut stmt = self
            .db()
            .prepare("SELECT id, root, name, seq FROM workspaces ORDER BY name, id")
            .map_err(internal)?;
        collect(stmt.query_map([], |r| {
            Ok(Workspace {
                id: r.get(0)?,
                root: r.get(1)?,
                name: r.get(2)?,
                seq: r.get(3)?,
            })
        }))
    }

    /// Registers an existing directory. A path inside a worktree resolves to its main
    /// workspace.
    pub fn open_workspace(&mut self, root: &str) -> ApiResult<Workspace> {
        self.open_folder(root).map(|opened| opened.workspace)
    }

    /// `journal.open`: `open_workspace`, with the tree of the checkout the directory is in.
    pub fn open_folder(&mut self, root: &str) -> ApiResult<Opened> {
        let path = Path::new(root);
        if root.is_empty() || !path.is_absolute() {
            return Err(fail(ErrorKind::Invalid, "Give an absolute folder path."));
        }
        if !path.is_dir() {
            return Err(fail(ErrorKind::NotFound, "That folder does not exist."));
        }
        let found = paths::resolve(path);
        self.transact(|c| {
            let ws = rows::ensure_workspace(c, &found.root)?;
            let branch = found.gitdir.as_deref().and_then(paths::branch_of);
            rows::ensure_tree(
                c,
                &ws.id,
                &found.tree,
                found.gitdir.as_deref(),
                branch.as_deref(),
            )?;
            Ok(Opened {
                workspace: ws,
                tree: found.tree.clone(),
            })
        })
        .map_err(internal)
    }

    /// The workspace of the checkout the folder of `workspace` is in. That is the workspace itself,
    /// unless git came to a folder above it, or made it a linked worktree, after it was registered.
    pub fn checkout_of(&mut self, workspace: &str) -> ApiResult<Workspace> {
        let known = self.require(workspace)?;
        let found = paths::resolve(Path::new(&known.root));
        if found.gitdir.is_none() || found.root == Path::new(&known.root) {
            return Ok(known);
        }
        self.open_workspace(&known.root)
    }

    /// `journal.since`: the events after `after`, and the sessions, episodes, decisions, steps,
    /// approvals, questions, Runs and flow index that changed after it, in `seq` order.
    pub fn since(&self, workspace: &str, after: i64, limit: i64, now: i64) -> ApiResult<Since> {
        self.require(workspace)?;
        if after < 0 {
            return Err(fail(ErrorKind::Invalid, "after must not be negative."));
        }
        if !(1..=1000).contains(&limit) {
            return Err(fail(ErrorKind::Invalid, "limit must be 1 to 1000."));
        }
        let c = self.db();
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {EVENT_COLUMNS} FROM events WHERE workspace=?1 AND seq>?2 ORDER BY seq LIMIT ?3"
            ))
            .map_err(internal)?;
        let mut events: Vec<EventRow> =
            collect(stmt.query_map(params![workspace, after, limit + 1], event_row))?;
        let more = events.len() as i64 > limit;
        events.truncate(limit as usize);
        // With more events to come, nothing above the last event is returned yet.
        let ceiling = if more {
            events.last().map_or(after, |e| e.seq)
        } else {
            i64::MAX
        };
        let changed = rows::eps(
            c,
            "WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq",
            params![workspace, after, ceiling],
        )
        .map_err(internal)?;
        let sessions = changed
            .iter()
            .map(|e| session_record(c, e, now))
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(internal)?;
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {EPISODE_COLUMNS} FROM episodes
                 WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq"
            ))
            .map_err(internal)?;
        let rows = collect(stmt.query_map(params![workspace, after, ceiling], episode_row))?;
        let episodes = self.episode_records_of(rows, now)?;
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {DECISION_EPISODE_COLUMNS} FROM decisions
                 WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq"
            ))
            .map_err(internal)?;
        let decisions: Vec<contract2::Decision> =
            collect(stmt.query_map(params![workspace, after, ceiling], decision_record_row))?;
        let flow: Option<(i64, i64)> = c
            .query_row(
                "SELECT revision, seq FROM flow_changes WHERE workspace=?1 AND seq>?2 AND seq<=?3",
                params![workspace, after, ceiling],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(internal)?;
        let events: Vec<JournalEvent> = events.into_iter().map(EventRow::record).collect();
        // Approvals and questions (sections 8 and 10.3), by the same `seq` window.
        let approvals =
            crate::approval::changed_since(c, workspace, after, ceiling).map_err(internal)?;
        let questions = crate::approval::questions_changed_since(c, workspace, after, ceiling)
            .map_err(internal)?;
        // Steps (section 9), by the same `seq` window.
        let steps = crate::steps::since(c, workspace, after, ceiling).map_err(internal)?;
        // Code Runs (section 14), by the same `seq` window.
        let runs = crate::coderun::changed_since(c, workspace, after, ceiling).map_err(internal)?;
        let last = events
            .iter()
            .map(|e| e.seq)
            .chain(sessions.iter().map(|s| s.seq))
            .chain(episodes.iter().map(|e| e.seq))
            .chain(decisions.iter().map(|d| d.seq))
            .chain(flow.iter().map(|(_, seq)| *seq))
            .chain(approvals.iter().filter_map(|a| a["seq"].as_i64()))
            .chain(questions.iter().filter_map(|q| q["seq"].as_i64()))
            .chain(steps.iter().filter_map(|s| s["seq"].as_i64()))
            .chain(runs.iter().filter_map(|r| r["seq"].as_i64()))
            .fold(after, i64::max);
        Ok(Since {
            events,
            sessions,
            episodes,
            decisions,
            steps,
            approvals,
            questions,
            runs,
            flow: flow.map(|(revision, _)| serde_json::json!({ "revision": revision })),
            last,
        })
    }

    /// The episodes of section 22.2 of stored rows: a running episode of a session that reads as
    /// ended reads as done.
    fn episode_records_of(
        &self,
        rows: Vec<EpisodeRow>,
        now: i64,
    ) -> ApiResult<Vec<contract2::Episode>> {
        let mut ended: HashMap<i64, Option<i64>> = HashMap::new();
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let at = match ended.get(&row.session) {
                Some(at) => *at,
                None => {
                    let at = rows::load_ep(self.db(), row.session)
                        .map_err(internal)?
                        .and_then(|ep| ep.state_at(now).1);
                    ended.insert(row.session, at);
                    at
                }
            };
            out.push(episode_record(row, at));
        }
        Ok(out)
    }

    /// `journal.episodes`: the episodes of section 22.2, newest `started` first. `before` is a
    /// `started` time: only older episodes follow. `session` keeps only that session's episodes.
    pub fn episodes(
        &self,
        workspace: &str,
        limit: i64,
        before: Option<i64>,
        session: Option<i64>,
        now: i64,
    ) -> ApiResult<Vec<contract2::Episode>> {
        self.require(workspace)?;
        if !(1..=500).contains(&limit) {
            return Err(fail(ErrorKind::Invalid, "limit must be 1 to 500."));
        }
        let mut stmt = self
            .db()
            .prepare_cached(&format!(
                "SELECT {EPISODE_COLUMNS} FROM episodes
                 WHERE workspace=?1 AND started<?2 AND (?4 IS NULL OR session=?4)
                 ORDER BY started DESC, id DESC LIMIT ?3"
            ))
            .map_err(internal)?;
        let rows = collect(stmt.query_map(
            params![workspace, before.unwrap_or(i64::MAX), limit, session],
            episode_row,
        ))?;
        self.episode_records_of(rows, now)
    }

    fn session_rows(&self, workspace: &str, limit: i64, before: Option<i64>) -> ApiResult<Vec<Ep>> {
        self.require(workspace)?;
        if !(1..=500).contains(&limit) {
            return Err(fail(ErrorKind::Invalid, "limit must be 1 to 500."));
        }
        rows::eps(
            self.db(),
            "WHERE workspace=?1 AND updated<?2 ORDER BY updated DESC, id DESC LIMIT ?3",
            params![workspace, before.unwrap_or(i64::MAX), limit],
        )
        .map_err(internal)
    }

    fn session_in(&self, workspace: &str, id: i64) -> ApiResult<Ep> {
        self.require(workspace)?;
        rows::load_ep(self.db(), id)
            .map_err(internal)?
            .filter(|e| e.workspace == workspace)
            .ok_or_else(|| {
                refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "session.refused.unknown",
                        json!({}),
                        "This conversation is not in the records."
                    ),
                )
            })
    }

    /// `journal.episode`: an episode of section 22.2 with its session, its events (the newest
    /// 5000, oldest first), the decisions of the episode and its steps.
    pub fn episode(&self, workspace: &str, id: i64, now: i64) -> ApiResult<EpisodeView> {
        self.require(workspace)?;
        let c = self.db();
        let row = c
            .query_row(
                &format!("SELECT {EPISODE_COLUMNS} FROM episodes WHERE id=?1 AND workspace=?2"),
                params![id, workspace],
                episode_row,
            )
            .optional()
            .map_err(internal)?
            .ok_or_else(unknown_episode)?;
        let ep = rows::load_ep(c, row.session)
            .map_err(internal)?
            .ok_or_else(unknown_episode)?;
        let session = session_record(c, &ep, now).map_err(internal)?;
        let episode = episode_record(row, session.ended);
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {EVENT_COLUMNS} FROM events WHERE episode=?1 ORDER BY id DESC LIMIT 5000"
            ))
            .map_err(internal)?;
        let mut events: Vec<JournalEvent> = collect(stmt.query_map([id], event_row))?
            .into_iter()
            .map(EventRow::record)
            .collect();
        events.reverse();
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {DECISION_EPISODE_COLUMNS} FROM decisions
                 WHERE workspace=?1 AND COALESCE(episode,
                   (SELECT e.episode FROM events e WHERE e.id = decisions.event))=?2
                 ORDER BY id"
            ))
            .map_err(internal)?;
        let decisions = collect(stmt.query_map(params![workspace, id], decision_record_row))?;
        let steps = crate::steps::of_episode(c, id).map_err(internal)?;
        Ok(EpisodeView {
            episode,
            session,
            events,
            decisions,
            steps,
        })
    }

    /// `journal.sessions`: newest `updated` first; `before` is an `updated` time. `host` names
    /// the host the sessions run on; this host holds only its own (`local`).
    pub fn sessions(
        &self,
        workspace: &str,
        limit: i64,
        before: Option<i64>,
        host: Option<&str>,
        now: i64,
    ) -> ApiResult<Vec<contract2::Session>> {
        let rows = self.session_rows(workspace, limit, before)?;
        if host.is_some_and(|h| h != LOCAL_HOST) {
            return Ok(Vec::new());
        }
        rows.iter()
            .map(|e| session_record(self.db(), e, now))
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)
    }

    /// `journal.session`: a session, its episodes and decisions, and its newest `limit` events
    /// (default 500, at most 5000) with an `id` below `before`, oldest first.
    pub fn session(
        &self,
        workspace: &str,
        id: i64,
        before: Option<i64>,
        limit: Option<i64>,
        now: i64,
    ) -> ApiResult<contract2::SessionView> {
        let limit = limit.unwrap_or(500);
        if !(1..=5000).contains(&limit) {
            return Err(fail(ErrorKind::Invalid, "limit must be 1 to 5000."));
        }
        let ep = self.session_in(workspace, id)?;
        let c = self.db();
        let session = session_record(c, &ep, now).map_err(internal)?;
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {EPISODE_COLUMNS} FROM episodes WHERE session=?1 ORDER BY started, id"
            ))
            .map_err(internal)?;
        let episodes = collect(stmt.query_map([id], episode_row))?
            .into_iter()
            .map(|row| episode_record(row, session.ended))
            .collect();
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {EVENT_COLUMNS} FROM events WHERE session=?1 AND id<?2
                 ORDER BY id DESC LIMIT ?3"
            ))
            .map_err(internal)?;
        let mut events: Vec<contract2::JournalEvent> =
            collect(stmt.query_map(params![id, before.unwrap_or(i64::MAX), limit], event_row))?
                .into_iter()
                .map(EventRow::record)
                .collect();
        events.reverse();
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {DECISION_EPISODE_COLUMNS} FROM decisions
                 WHERE workspace=?1 AND session=?2 ORDER BY id"
            ))
            .map_err(internal)?;
        let decisions = collect(stmt.query_map(params![workspace, id], decision_record_row))?;
        // A page of earlier events: the caller has the edit from the newest one.
        let editing = match before {
            Some(_) => None,
            None => Some(self.editing(&session)?),
        };
        Ok(contract2::SessionView {
            editing,
            session,
            episodes,
            events,
            decisions,
            steps: crate::steps::of_session(c, id).map_err(internal)?,
            approvals: crate::approval::of_session(c, id).map_err(internal)?,
            questions: crate::approval::questions_of_session(c, id).map_err(internal)?,
            signals: crate::risk::signals(c, id).map_err(internal)?,
        })
    }

    /// The edit the session window shows with its diff (section 6.4): the newest edit of the file
    /// WHERE names, else the newest one of the session. Only this one diff is computed. A person's
    /// saves and the commits of git are no edit an agent works on.
    fn editing(&self, session: &contract2::Session) -> ApiResult<Option<contract2::Editing>> {
        if session.counts.edits == 0 || matches!(session.actor.as_str(), "person" | "git") {
            return Ok(None);
        }
        let c = self.db();
        // A file is its path in its tree: another checkout can have the same path.
        let newest = |path: Option<&str>, tree: Option<&str>| {
            c.prepare_cached(&format!(
                "SELECT {EVENT_COLUMNS} FROM events WHERE session=?1 AND kind='edit'
                   AND (?2 IS NULL OR json_extract(detail, '$.path')=?2
                     AND json_extract(detail, '$.tree') IS ?3)
                 ORDER BY id DESC LIMIT 1"
            ))?
            .query_row(params![session.id, path, tree], event_row)
            .optional()
        };
        let place = session.now.as_ref().map(|now| &now["where"]);
        let mut found = match place.and_then(|place| place["path"].as_str()) {
            Some(path) => {
                let tree = place.and_then(|place| place["tree"].as_str());
                newest(Some(path), tree).map_err(internal)?
            }
            None => None,
        };
        if found.is_none() {
            found = newest(None, None).map_err(internal)?;
        }
        let Some(event) = found else { return Ok(None) };
        let workspace = event.workspace.as_str();
        let Some(edit) = data::edit(c, workspace, event.id).map_err(internal)? else {
            return Ok(None);
        };
        let patch = match edit.version {
            Some(_) => detail::patch_of(c, workspace, event.id, &event.detail).map_err(internal)?,
            None => event.detail["patch"].as_str().map(detail::within),
        };
        let deleted = match edit.version {
            Some(id) => data::version(c, workspace, id)
                .map_err(internal)?
                .is_some_and(|v| v.missing == Some(true)),
            None => false,
        };
        let revertable = self.edit_revertable(workspace, &edit)?;
        // An imported edit has no version to name its tree.
        let tree = event.detail["tree"].as_str().map(str::to_owned);
        Ok(Some(contract2::Editing {
            event: event.id,
            episode: event.episode,
            at: event.at,
            path: edit.path,
            tree: tree.unwrap_or(edit.tree),
            added: edit.added,
            removed: edit.removed,
            version: edit.version,
            more: patch.as_ref().map_or(0, |p| p.more),
            diff: patch.map(|p| p.text.to_string()),
            deleted,
            revertable,
        }))
    }

    /// The episodes of section 22.2 of a workspace, by ID, for tests and the slices that show
    /// them.
    pub fn episode_records(&self, workspace: &str, now: i64) -> ApiResult<Vec<contract2::Episode>> {
        self.require(workspace)?;
        let c = self.db();
        let mut ended: HashMap<i64, Option<i64>> = HashMap::new();
        for ep in rows::eps(c, "WHERE workspace=?1", [workspace]).map_err(internal)? {
            ended.insert(ep.id, ep.state_at(now).1);
        }
        let mut stmt = c
            .prepare_cached(&format!(
                "SELECT {EPISODE_COLUMNS} FROM episodes WHERE workspace=?1 ORDER BY id"
            ))
            .map_err(internal)?;
        Ok(collect(stmt.query_map([workspace], episode_row))?
            .into_iter()
            .map(|row| {
                let at = ended.get(&row.session).copied().flatten();
                episode_record(row, at)
            })
            .collect())
    }

    pub fn version(&self, workspace: &str, id: i64) -> ApiResult<VersionView> {
        self.require(workspace)?;
        let c = self.db();
        let version: Version = c
            .query_row(
                &format!("SELECT {VERSION_COLUMNS} FROM versions WHERE id=?1 AND workspace=?2"),
                params![id, workspace],
                version_row,
            )
            .optional()
            .map_err(internal)?
            .ok_or_else(|| {
                refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "changes.refused.unknownVersion",
                        json!({}),
                        "Unknown version."
                    ),
                )
            })?;
        let text = blob_text(c, &version.hash).map_err(internal)?;
        let before: Option<String> = c
            .query_row(
                "SELECT hash FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3 AND id<?4
                 ORDER BY id DESC LIMIT 1",
                params![workspace, version.tree, version.path, id],
                |r| r.get(0),
            )
            .optional()
            .map_err(internal)?;
        let previous = match before {
            Some(hash) => blob_text(c, &hash).map_err(internal)?,
            None => None,
        };
        let unrecorded = match data::version(c, workspace, id).map_err(internal)? {
            Some(own) => {
                let found = data::found(c, workspace, &own, own.event).map_err(internal)?;
                matches!(found, data::Found::Unknown)
            }
            None => false,
        };
        Ok(VersionView {
            version,
            text,
            previous: previous.filter(|_| !unrecorded),
            unrecorded,
        })
    }

    /// The decisions of a workspace as stored, newest first (`episode` names the session).
    pub fn decisions(&self, workspace: &str) -> ApiResult<Vec<Decision>> {
        self.require(workspace)?;
        let mut stmt = self
            .db()
            .prepare_cached(&format!(
                "SELECT {DECISION_COLUMNS} FROM decisions WHERE workspace=?1 ORDER BY id DESC"
            ))
            .map_err(internal)?;
        collect(stmt.query_map([workspace], decision_row))
    }

    /// `journal.decisions`: the decisions of section 22.2 of a workspace, newest first.
    pub fn decision_records(&self, workspace: &str) -> ApiResult<Vec<contract2::Decision>> {
        self.require(workspace)?;
        let mut stmt = self
            .db()
            .prepare_cached(&format!(
                "SELECT {DECISION_EPISODE_COLUMNS} FROM decisions WHERE workspace=?1 ORDER BY id DESC"
            ))
            .map_err(internal)?;
        collect(stmt.query_map([workspace], decision_record_row))
    }

    /// A stored decision in the form of section 22.2 (`journal.decide` answers it): its episode
    /// is the stored one, else the episode of its event.
    pub fn decision_record(&self, decision: &Decision) -> ApiResult<contract2::Decision> {
        self.db()
            .query_row(
                &format!("SELECT {DECISION_EPISODE_COLUMNS} FROM decisions WHERE id=?1"),
                [decision.id],
                decision_record_row,
            )
            .optional()
            .map_err(internal)?
            .ok_or_else(|| fail(ErrorKind::NotFound, "Unknown decision."))
    }

    /// `journal.blame` (sections 13.8 and 18): the attributed ranges, each naming the session
    /// and the episode of the event that wrote it.
    pub fn blame_record(
        &self,
        workspace: &str,
        tree: &str,
        path: &str,
        text: &str,
    ) -> ApiResult<contract2::Blame> {
        let AttributedBlame { ranges, known } = self.blame_view(workspace, tree, path, text)?;
        let c = self.db();
        let mut stmt = c
            .prepare_cached("SELECT episode FROM events WHERE id=?1")
            .map_err(internal)?;
        let mut episodes: HashMap<i64, Option<i64>> = HashMap::new();
        let mut out = Vec::with_capacity(ranges.len());
        for range in ranges {
            let episode = match range.event {
                None => None,
                Some(event) => match episodes.get(&event) {
                    Some(episode) => *episode,
                    None => {
                        let episode: Option<i64> = stmt
                            .query_row([event], |r| r.get(0))
                            .optional()
                            .map_err(internal)?
                            .flatten();
                        episodes.insert(event, episode);
                        episode
                    }
                },
            };
            out.push(contract2::BlameRange {
                start: range.start,
                end: range.end,
                event: range.event,
                session: range.session,
                episode,
                actor: range.actor,
                at: range.at,
                exact: range.exact,
                confidence: range.confidence,
                unattributed: range.unattributed,
            });
        }
        Ok(contract2::Blame { ranges: out, known })
    }
}
