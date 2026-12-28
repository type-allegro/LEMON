//! Rows of the journal database and the few writes every channel shares (docs/extension.md
//! section 3): sessions, their episodes, events, decisions and versions.
use super::{
    checks::CheckResult,
    covers::uncovered,
    kept::Kept,
    model::{Check, Counts, Decision, Episode, Verification, Version, Workspace, contract2},
    paths,
    text::{self, Run},
};
use anyhow::{Result, anyhow};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    cell::OnceCell,
    collections::BTreeSet,
    ops::{Deref, DerefMut},
    path::Path,
};

/// Files above this are stored as a hash only.
pub const MAX_TEXT: usize = 2 * 1024 * 1024;
/// A session without events for this long is computed as ended when it is read.
pub const ENDED_AFTER: i64 = 6 * 60 * 60 * 1000;

pub fn sha256(bytes: &[u8]) -> String {
    crate::domain::digest(bytes)
}

/// The next value of the global sequence.
pub fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

pub fn current_seq(c: &Connection) -> Result<i64> {
    Ok(c.row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))?)
}

fn workspace_row(r: &Row<'_>) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: r.get(0)?,
        root: r.get(1)?,
        name: r.get(2)?,
        seq: r.get(3)?,
    })
}

pub fn workspace(c: &Connection, id: &str) -> Result<Option<Workspace>> {
    Ok(c.row(
        "SELECT id, root, name, seq FROM workspaces WHERE id=?1",
        [id],
        workspace_row,
    )
    .optional()?)
}

/// The workspace of a canonical root, registered when it is new.
pub fn ensure_workspace(c: &Connection, root: &Path) -> Result<Workspace> {
    let id = paths::workspace_id(root);
    if let Some(found) = workspace(c, &id)? {
        return Ok(found);
    }
    let seq = next_seq(c)?;
    let name = paths::name_of(root);
    let text = root.to_string_lossy().into_owned();
    c.run(
        "INSERT INTO workspaces(id, root, name, seq) VALUES (?1, ?2, ?3, ?4)",
        params![id, text, name, seq],
    )?;
    Ok(Workspace {
        id,
        root: text,
        name,
        seq,
    })
}

pub fn ensure_tree(
    c: &Connection,
    workspace: &str,
    tree: &str,
    gitdir: Option<&Path>,
    branch: Option<&str>,
) -> Result<()> {
    c.run(
        "INSERT INTO trees(workspace, path, gitdir, branch) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(workspace, path) DO UPDATE SET gitdir=excluded.gitdir, branch=excluded.branch",
        params![
            workspace,
            tree,
            gitdir.map(|p| p.to_string_lossy().into_owned()),
            branch
        ],
    )?;
    Ok(())
}

/// A session as stored (docs/extension.md section 3.1), in the form the recording channels
/// change it. Contract 1 called this record an episode; the name stays until the channels move
/// to sessions (slice S3). `number` is the number of the session's first episode and `session`
/// is the agent's own ID (empty for person and git sessions).
#[derive(Debug, Clone)]
pub struct Ep {
    pub id: i64,
    pub workspace: String,
    pub number: i64,
    pub actor: String,
    pub session: String,
    pub title: String,
    pub title_set: bool,
    pub model: Option<String>,
    pub tree: String,
    pub branch: Option<String>,
    /// What the agent does, as its hooks and its transcript tell it; `state_at` is what a reader sees.
    pub state: String,
    pub started: i64,
    pub updated: i64,
    pub ended: Option<i64>,
    pub counts: Counts,
    pub checks: Checks,
    pub last_edit: i64,
    pub seq: i64,
    /// The person holds the session at its hooks (section 4.13).
    pub held: bool,
}

/// The checks of a session as its row keeps them, read when somebody asks: most of what changes a
/// session is no check, and every line of a transcript loads and saves it.
#[derive(Debug, Clone, Default)]
pub struct Checks {
    /// Empty once they were changed.
    stored: String,
    read: OnceCell<Vec<Check>>,
}

impl Checks {
    pub(super) fn text(&self) -> Result<Cow<'_, str>> {
        if self.stored.is_empty() {
            return Ok(Cow::Owned(serde_json::to_string(&**self)?));
        }
        Ok(Cow::Borrowed(&self.stored))
    }
}

impl Deref for Checks {
    type Target = Vec<Check>;

    fn deref(&self) -> &Vec<Check> {
        self.read
            .get_or_init(|| serde_json::from_str(&self.stored).unwrap_or_default())
    }
}

impl DerefMut for Checks {
    fn deref_mut(&mut self) -> &mut Vec<Check> {
        let stored = std::mem::take(&mut self.stored);
        self.read
            .get_or_init(|| serde_json::from_str(&stored).unwrap_or_default());
        self.read.get_mut().expect("read a line above")
    }
}

const EP_COLUMNS: &str = "id, workspace, number, actor, COALESCE(agent_session, ''), title, \
    title_set, model, tree, branch, state, started, updated, ended, prompts, edits, commands, \
    failures, checks, last_edit, seq";

/// `SELECT` of what `ep_row` reads.
fn select_ep() -> String {
    format!(
        "SELECT {EP_COLUMNS}, {} FROM sessions",
        super::control::held("sessions.id")
    )
}

fn ep_row(r: &Row<'_>) -> rusqlite::Result<Ep> {
    Ok(Ep {
        id: r.get(0)?,
        workspace: r.get(1)?,
        number: r.get(2)?,
        actor: r.get(3)?,
        session: r.get(4)?,
        title: r.get(5)?,
        title_set: r.get::<_, i64>(6)? != 0,
        model: r.get(7)?,
        tree: r.get(8)?,
        branch: r.get(9)?,
        state: r.get(10)?,
        started: r.get(11)?,
        updated: r.get(12)?,
        ended: r.get(13)?,
        counts: Counts {
            prompts: r.get(14)?,
            edits: r.get(15)?,
            commands: r.get(16)?,
            failures: r.get(17)?,
        },
        checks: Checks {
            stored: r.get(18)?,
            read: OnceCell::new(),
        },
        last_edit: r.get(19)?,
        seq: r.get(20)?,
        held: r.get(21)?,
    })
}

pub fn load_ep(c: &Connection, id: i64) -> Result<Option<Ep>> {
    Ok(c.row(&format!("{} WHERE id=?1", select_ep()), [id], ep_row)
        .optional()?)
}

/// The session of an agent's own ID (section 3.3).
pub fn ep_by_session(c: &Connection, actor: &str, session: &str) -> Result<Option<Ep>> {
    Ok(c.row(
        &format!(
            "{} WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
            select_ep()
        ),
        params![actor, session],
        ep_row,
    )
    .optional()?)
}

/// Sessions selected by `sql_tail`, which names columns of the `sessions` table.
pub fn eps(c: &Connection, sql_tail: &str, args: impl rusqlite::Params) -> Result<Vec<Ep>> {
    let mut stmt = c.prepare_cached(&format!("{} {sql_tail}", select_ep()))?;
    let rows = stmt.query_map(args, ep_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub struct NewEp<'a> {
    pub workspace: &'a str,
    pub actor: &'a str,
    pub session: &'a str,
    pub title: String,
    pub model: Option<String>,
    pub tree: &'a str,
    pub branch: Option<String>,
    pub at: i64,
}

/// Person and git sessions are not agent conversations: each has one episode for its span.
pub fn is_agent(actor: &str) -> bool {
    !matches!(actor, "person" | "git")
}

/// The next episode number of a workspace.
fn next_number(c: &Connection, workspace: &str) -> Result<i64> {
    Ok(c.row(
        "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
        [workspace],
        |r| r.get(0),
    )?)
}

/// Creates a session. It takes the next episode number of the workspace for its first episode.
/// A person or git session gets that episode at once, so every edit has an episode; an agent
/// session gets it with its first instruction (`add_event`).
pub fn create_ep(c: &Connection, new: NewEp<'_>) -> Result<Ep> {
    let number = next_number(c, new.workspace)?;
    let seq = next_seq(c)?;
    let agent = is_agent(new.actor);
    let (origin, control) = if agent {
        ("hook", Some("observed"))
    } else {
        ("person", None)
    };
    c.run(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, day, seq)
         VALUES (?1, ?2, ?2, NULLIF(?3, ''), ?4, ?5, 0, ?6, ?7, ?8, 'running', ?9, ?9, NULL,
           0, 0, 0, 0, '[]', 0, ?10, ?11, ?12, ?13)",
        params![
            new.workspace,
            new.actor,
            new.session,
            number,
            new.title,
            new.model,
            new.tree,
            new.branch,
            new.at,
            origin,
            control,
            new.at.div_euclid(86_400_000),
            seq
        ],
    )?;
    let id = c.last_insert_rowid();
    if !agent {
        insert_episode(
            c,
            &NewEpisode {
                number,
                workspace: new.workspace,
                session: id,
                actor: new.actor,
                title: &new.title,
                instruction: None,
                via: None,
                state: "done",
                started: new.at,
                ended: Some(new.at),
                seq,
            },
        )?;
    }
    load_ep(c, id)?.ok_or_else(|| anyhow!("session vanished"))
}

/// Writes the session and gives it the next `seq`. A session whose turn ended (idle or ended)
/// ends its running episode; a person or git session's episode follows its title.
pub fn save_ep(c: &Connection, ep: &mut Ep) -> Result<()> {
    // Told now for the first time: the calls stored before get it as well (section 17.2).
    if let Some(model) = &ep.model
        && c.row(
            "SELECT model IS NULL FROM sessions WHERE id=?1",
            [ep.id],
            |r| r.get(0),
        )?
    {
        crate::usage::store::name_calls(c, ep.id, model)?;
    }
    ep.seq = next_seq(c)?;
    c.run(
        "UPDATE sessions SET title=?2, title_set=?3, model=?4, branch=?5, state=?6, updated=?7,
           ended=?8, prompts=?9, edits=?10, commands=?11, failures=?12, checks=?13,
           last_edit=?14, seq=?15 WHERE id=?1",
        params![
            ep.id,
            ep.title,
            i64::from(ep.title_set),
            ep.model,
            ep.branch,
            ep.state,
            ep.updated,
            ep.ended,
            ep.counts.prompts,
            ep.counts.edits,
            ep.counts.commands,
            ep.counts.failures,
            ep.checks.text()?,
            ep.last_edit,
            ep.seq
        ],
    )?;
    if is_agent(&ep.actor) {
        // An idle session whose sub-agent works on in the background is still at the same work.
        if ep.state == "ended" || ep.state == "idle" && !super::episodes::waits_for_agent(c, ep.id)?
        {
            // A turn that still ran when its conversation ended was not finished, as long as no line
            // that is read later says how it ended (`cut`).
            let cut = (ep.state == "ended").then_some(ep.updated);
            let end = if cut.is_some() { "interrupted" } else { "done" };
            c.run(
                "UPDATE episodes SET state=?4, ended=?2, cut=?5, seq=?3
                 WHERE session=?1 AND state='running'",
                params![ep.id, ep.updated, ep.seq, end, cut],
            )?;
        }
    } else {
        // A revert in the session is an episode of its own, with a title of its own (section 13.5).
        c.run(
            &format!(
                "UPDATE episodes SET title=?2, ended=MAX(COALESCE(ended, 0), ?3), seq=?4
                 WHERE id=(SELECT id FROM episodes WHERE session=?1
                           ORDER BY started DESC, id DESC LIMIT 1) AND NOT {OF_REVERT}"
            ),
            params![ep.id, ep.title, ep.updated, ep.seq],
        )?;
    }
    Ok(())
}

impl Ep {
    /// Moves the session to `state` at `at`.
    pub fn touch(&mut self, at: i64, state: &str) {
        self.updated = self.updated.max(at);
        self.state = state.to_owned();
        self.ended = (state == "ended").then_some(at);
    }

    /// Records the result of a check command (`keep_check`).
    pub fn record_check(&mut self, check: Check) {
        keep_check(&mut self.checks, check);
    }

    pub fn verification(&self) -> Verification {
        verification_of(&self.checks, self.last_edit)
    }

    /// The state a reader sees: a session without events for 6 hours reads as ended, and one the
    /// person holds as paused, whatever its agent does underneath and however long.
    pub fn state_at(&self, now: i64) -> (&'static str, Option<i64>) {
        let state = match self.state.as_str() {
            "ended" => "ended",
            _ if self.held => "paused",
            _ if now.saturating_sub(self.updated) >= ENDED_AFTER => "ended",
            "idle" => "idle",
            "paused" => "paused",
            _ => "running",
        };
        let ended = (state == "ended").then(|| self.ended.unwrap_or(self.updated));
        (state, ended)
    }

    /// The contract 1 view of the session, which only `journal.map` still returns (kept for the
    /// frozen contract 1 tests, docs/extension.md section 6.11).
    pub fn view(&self, now: i64) -> Episode {
        let (state, ended) = self.state_at(now);
        let state = if state == "paused" { "running" } else { state };
        Episode {
            id: self.id,
            number: self.number,
            workspace: self.workspace.clone(),
            actor: self.actor.clone(),
            session: self.session.clone(),
            title: self.title.clone(),
            model: self.model.clone(),
            tree: self.tree.clone(),
            branch: self.branch.clone(),
            state,
            started: self.started,
            updated: self.updated,
            ended,
            counts: self.counts,
            verification: self.verification(),
            seq: self.seq,
        }
    }
}

/// Whether the result of `new`, the later one, takes the place of `old` (section 3.1).
fn replaced(new: &Check, old: &Check) -> bool {
    super::replaces((&new.command, new.failed), (&old.command, old.failed))
}

/// Puts the result of a check among `checks`, the latest per distinct check (`replaced`). A run
/// whose result nobody told gives none, so the one before it stands; and a result told late takes
/// the place of older runs only.
pub fn keep_check(checks: &mut Vec<Check>, check: Check) {
    let newer = |c: &Check| c.event > check.event;
    if check.result() == CheckResult::Untold
        || checks.iter().any(|c| newer(c) && replaced(c, &check))
    {
        return;
    }
    checks.retain(|c| newer(c) || !replaced(&check, c));
    checks.push(check);
}

/// The verification of section 3.1: the newest result of each distinct check since the last
/// edit, without the failures a later pass covers; `stale` when an edit came after the newest check.
/// An earlier host kept untold runs among the checks: they are no results here either.
pub fn verification_of(checks: &[Check], last_edit: i64) -> Verification {
    let mut checks = checks.to_vec();
    checks.retain(|c| c.result() != CheckResult::Untold);
    let failed = |c: &Check| c.result() == CheckResult::Failed;
    if checks.is_empty() {
        return Verification {
            state: "none",
            checks: Vec::new(),
        };
    }
    let fresh: Vec<Check> = checks
        .iter()
        .filter(|c| c.event > last_edit)
        .cloned()
        .collect();
    let fresh = uncovered(fresh, |c| (c.event, &c.command, failed(c)));
    if fresh.is_empty() {
        return Verification {
            state: "stale",
            checks,
        };
    }
    let state = if fresh.iter().any(failed) {
        "failed"
    } else {
        "passed"
    };
    Verification {
        state,
        checks: fresh,
    }
}
/// How many characters a title of a session or of an episode has at most.
const TITLE: usize = 80;

/// The title a text gives: its first line that is not empty. A longer one ends with "…", after a
/// whole word where a space lets it.
pub fn title_line(text: &str) -> String {
    let line = first_line(text, usize::MAX);
    if line.chars().count() <= TITLE {
        return line;
    }
    let kept: String = line.chars().take(TITLE - 1).collect();
    let next_is_space = line.chars().nth(TITLE - 1).is_some_and(char::is_whitespace);
    let whole = if next_is_space {
        kept.as_str()
    } else {
        // A word so long that half of the title would go is cut itself.
        kept.rfind(char::is_whitespace)
            .map(|at| &kept[..at])
            .filter(|words| words.chars().count() >= TITLE / 2)
            .unwrap_or(&kept)
    };
    format!("{}…", whole.trim_end().trim_end_matches([',', ';', ':']))
}

/// Whether `title` is the one `text` gives, as `title_line` cuts it or as an older LEMON did: at
/// 80 characters, without a sign.
pub fn is_title_of(title: &str, text: &str) -> bool {
    title == title_line(text) || title == first_line(text, TITLE)
}

/// The first non-empty line of a text, at most `max` characters.
pub fn first_line(text: &str, max: usize) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(max)
        .collect()
}

/// An episode as stored (section 3.1).
#[derive(Debug, Clone)]
pub struct EpisodeRow {
    pub id: i64,
    pub number: i64,
    pub workspace: String,
    pub session: i64,
    pub actor: String,
    pub title: String,
    pub instruction: Option<i64>,
    pub via: Option<String>,
    pub state: String,
    pub started: i64,
    pub ended: Option<i64>,
    pub edits: i64,
    pub commands: i64,
    pub failures: i64,
    pub checks: Vec<Check>,
    pub last_edit: i64,
    pub seq: i64,
    /// Whether its session is a sub-agent's (section 3.1).
    pub subagent: bool,
}

/// Of a statement that reads `FROM episodes`.
pub const EPISODE_COLUMNS: &str = "id, number, workspace, session, actor, title, instruction, \
    via, state, started, ended, edits, commands, failures, checks, last_edit, seq, \
    (SELECT s.subagent FROM sessions s WHERE s.id=episodes.session)";

pub fn episode_row(r: &Row<'_>) -> rusqlite::Result<EpisodeRow> {
    let checks: String = r.get(14)?;
    Ok(EpisodeRow {
        id: r.get(0)?,
        number: r.get(1)?,
        workspace: r.get(2)?,
        session: r.get(3)?,
        actor: r.get(4)?,
        title: r.get(5)?,
        instruction: r.get(6)?,
        via: r.get(7)?,
        state: r.get(8)?,
        started: r.get(9)?,
        ended: r.get(10)?,
        edits: r.get(11)?,
        commands: r.get(12)?,
        failures: r.get(13)?,
        checks: serde_json::from_str(&checks).unwrap_or_default(),
        last_edit: r.get(15)?,
        seq: r.get(16)?,
        subagent: r.get::<_, Option<bool>>(17)?.unwrap_or_default(),
    })
}

struct NewEpisode<'a> {
    number: i64,
    workspace: &'a str,
    session: i64,
    actor: &'a str,
    title: &'a str,
    instruction: Option<i64>,
    via: Option<&'a str>,
    state: &'a str,
    started: i64,
    ended: Option<i64>,
    seq: i64,
}

fn insert_episode(c: &Connection, e: &NewEpisode<'_>) -> Result<i64> {
    c.run(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 0, 0, '[]', 0, ?11)",
        params![
            e.number,
            e.workspace,
            e.session,
            e.actor,
            e.title,
            e.instruction,
            e.via,
            e.state,
            e.started,
            e.ended,
            e.seq
        ],
    )?;
    Ok(c.last_insert_rowid())
}

/// Whether an episode is that of a revert (section 13.5): it holds the `revert` event.
const OF_REVERT: &str =
    "EXISTS(SELECT 1 FROM events WHERE events.episode=episodes.id AND events.kind='revert')";

/// The episode an event of `session` at `at` belongs to: the newest one whose `started` is at
/// or before `at`. A person or git session has one episode for all its events, but a revert has
/// one of its own: what the person does after it begins the next.
fn episode_at(c: &Connection, session: i64, at: i64, agent: bool) -> Result<Option<i64>> {
    let found: Option<i64> = c
        .row(
            "SELECT id FROM episodes WHERE session=?1 AND started<=?2
             ORDER BY started DESC, id DESC LIMIT 1",
            params![session, at],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(found) = found
        && !agent
        && c.row(
            &format!("SELECT {OF_REVERT} FROM episodes WHERE id=?1"),
            [found],
            |r| r.get(0),
        )?
    {
        return after_revert(c, session, at).map(Some);
    }
    if found.is_some() || agent {
        return Ok(found);
    }
    Ok(c.row(
        "SELECT id FROM episodes WHERE session=?1 ORDER BY id LIMIT 1",
        [session],
        |r| r.get(0),
    )
    .optional()?)
}

/// Starts the episode of what the person does after a revert, in the same session at `at`.
fn after_revert(c: &Connection, session: i64, at: i64) -> Result<i64> {
    let (workspace, title): (String, String) = c.row(
        "SELECT workspace, title FROM sessions WHERE id=?1",
        [session],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let number = next_number(c, &workspace)?;
    let seq = next_seq(c)?;
    insert_episode(
        c,
        &NewEpisode {
            number,
            workspace: &workspace,
            session,
            actor: "person",
            title: &title,
            instruction: None,
            via: None,
            state: "done",
            started: at,
            ended: Some(at),
            seq,
        },
    )
}

/// Starts the episode of an instruction: the running episode of the session ends, and the new
/// one takes the session's number when it is the first, else the next number of the workspace.
fn start_episode(c: &Connection, session: i64, e: &NewEvent<'_>) -> Result<i64> {
    let (number, actor, has_any): (i64, String, bool) = c.row(
        "SELECT number, actor, EXISTS(SELECT 1 FROM episodes WHERE session=?1)
         FROM sessions WHERE id=?1",
        [session],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let number = if has_any {
        next_number(c, e.workspace)?
    } else {
        number
    };
    // An instruction older than the newest one (a transcript names the turns from before Connect):
    // its episode ended when the next one began, and the running one goes on.
    let next: Option<i64> = c.row(
        "SELECT MIN(started) FROM episodes WHERE session=?1 AND started>?2",
        params![session, e.at],
        |r| r.get(0),
    )?;
    // The `+` keeps SQLite from looking through all episodes that began before: one runs.
    c.run(
        "UPDATE episodes SET state='done', ended=?2, seq=?3
         WHERE session=?1 AND state='running' AND +started<=?2",
        params![session, e.at, e.seq],
    )?;
    // The episode before it ended when this one began, at the latest. Where a newer one was known
    // first, it was stored as going on until that one.
    c.run(
        "UPDATE episodes SET ended=?2, seq=?3
         WHERE id=(SELECT id FROM episodes WHERE session=?1 AND started<=?2
                   ORDER BY started DESC, id DESC LIMIT 1) AND ended>?2",
        params![session, e.at, e.seq],
    )?;
    let text = e.detail.get("text").and_then(Value::as_str).unwrap_or("");
    let mut title = title_line(text);
    if title.is_empty() {
        title = title_line(&e.summary);
    }
    let via = match e.detail.get("via").and_then(Value::as_str) {
        Some(via @ ("lemon" | "steer" | "resume")) => via.to_owned(),
        _ => "agent-ui".to_owned(),
    };
    insert_episode(
        c,
        &NewEpisode {
            number,
            workspace: e.workspace,
            session,
            actor: &actor,
            title: &title,
            instruction: Some(e.seq),
            via: Some(&via),
            state: if next.is_some() { "done" } else { "running" },
            started: e.at,
            ended: next,
            seq: e.seq,
        },
    )
}

/// Gives the instruction `event` an episode more, which it is in from then on: its turn begins at `at`.
/// The session runs from then on as well, so that saving it does not end that episode.
pub fn begin_episode(c: &Connection, event: i64, title: &str, at: i64) -> Result<()> {
    let (workspace, session, actor): (String, i64, String) = c.row(
        "SELECT p.workspace, p.session, p.actor FROM events e JOIN episodes p ON p.id=e.episode
         WHERE e.id=?1",
        [event],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let of = NewEpisode {
        number: next_number(c, &workspace)?,
        workspace: &workspace,
        session,
        actor: &actor,
        title,
        instruction: Some(event),
        via: Some("lemon"),
        state: "running",
        started: at,
        ended: None,
        seq: next_seq(c)?,
    };
    c.run(
        "UPDATE events SET episode=?2, seq=?3 WHERE id=?1",
        params![event, insert_episode(c, &of)?, next_seq(c)?],
    )?;
    c.run(
        "UPDATE sessions SET state='running', updated=max(updated, ?2), ended=NULL, seq=?3 WHERE id=?1",
        params![session, at, next_seq(c)?],
    )?;
    Ok(())
}

/// Counts the edits, commands, failures and checks of an episode again from its events, after an
/// event came to it or left it.
pub fn recount_episode(c: &Connection, episode: i64) -> Result<()> {
    c.run(
        "UPDATE episodes SET edits=0, commands=0, failures=0, checks='[]', last_edit=0 WHERE id=?1",
        [episode],
    )?;
    let events = {
        let mut stmt = c.prepare_cached(
            "SELECT id, workspace, session, at, actor, kind, detail FROM events
             WHERE episode=?1 AND (kind IN ('edit','command','tool')
               OR kind='read' AND json_extract(detail, '$.failed')=1) ORDER BY id",
        )?;
        stmt.query_map([episode], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (seq, workspace, session, at, actor, kind, detail) in events {
        count(
            c,
            episode,
            &NewEvent {
                seq,
                workspace: &workspace,
                episode: session,
                at,
                actor: &actor,
                kind: &kind,
                summary: String::new(),
                files: Vec::new(),
                detail: serde_json::from_str(&detail).unwrap_or(Value::Null),
            },
        )?;
    }
    let seq = next_seq(c)?;
    c.run(
        "UPDATE episodes SET seq=?2 WHERE id=?1",
        params![episode, seq],
    )?;
    Ok(())
}

/// Something joined a session and its episode at `at` that no report of the agent brought (a
/// commit, section 4.3): both are as new as it.
pub fn joined(c: &Connection, session: i64, episode: Option<i64>, at: i64) -> Result<()> {
    let seq = next_seq(c)?;
    c.run(
        "UPDATE sessions SET seq=?2, updated=MAX(updated, ?3) WHERE id=?1",
        params![session, seq, at],
    )?;
    if let Some(episode) = episode {
        c.run(
            "UPDATE episodes SET seq=?2 WHERE id=?1",
            params![episode, seq],
        )?;
    }
    Ok(())
}

/// Gives a new `seq` to every session that got an event, a step, an episode, an approval, a question
/// or a decision after `before`, or a new version of one, and has none yet. Whoever shows a session
/// reads it again when its row is newer, so without it they would not show what came until
/// something else happened there. The journal does it before every commit, so that no writer has to
/// think of it: the last step of a turn comes after its last event, a late report changes an edit, a
/// commit joins a session at rest, a turn before the newest one turns out to have been stopped, a
/// request of a session that ended expires, and a revert, an episode of its own, retires an
/// assumption. A row whose `seq` the counter has not reached is no news: it would be at every commit.
pub fn tell(c: &Connection, before: i64) -> Result<()> {
    // The indexes by name, and no UNION: to leave out the doubles, SQLite would read every event of
    // the journal in the order of the sessions, not the few new ones.
    let mut stmt = c.prepare_cached(
        "SELECT e.session FROM workspaces w
         CROSS JOIN events e INDEXED BY events_seq ON e.workspace=w.id
           AND e.seq>?1 AND e.seq<=?2
         CROSS JOIN sessions s ON s.id=e.session
         WHERE s.seq<=?1
         UNION ALL
         SELECT t.session FROM workspaces w
         CROSS JOIN steps t INDEXED BY steps_seq ON t.workspace=w.id
           AND t.seq>?1 AND t.seq<=?2
         CROSS JOIN sessions s ON s.id=t.session
         WHERE s.seq<=?1
         UNION ALL
         SELECT p.session FROM workspaces w
         CROSS JOIN episodes p INDEXED BY episodes_seq ON p.workspace=w.id
           AND p.seq>?1 AND p.seq<=?2
         CROSS JOIN sessions s ON s.id=p.session
         WHERE s.seq<=?1
         UNION ALL
         SELECT a.session FROM workspaces w
         CROSS JOIN approvals a INDEXED BY approvals_seq ON a.workspace=w.id
           AND a.seq>?1 AND a.seq<=?2
         CROSS JOIN sessions s ON s.id=a.session
         WHERE s.seq<=?1
         UNION ALL
         SELECT q.session FROM workspaces w
         CROSS JOIN questions q INDEXED BY questions_seq ON q.workspace=w.id
           AND q.seq>?1 AND q.seq<=?2
         CROSS JOIN sessions s ON s.id=q.session
         WHERE s.seq<=?1
         UNION ALL
         SELECT d.session FROM workspaces w
         CROSS JOIN decisions d INDEXED BY decisions_seq ON d.workspace=w.id
           AND d.seq>?1 AND d.seq<=?2
         CROSS JOIN sessions s ON s.id=d.session
         WHERE s.seq<=?1",
    )?;
    let untold = stmt
        .query_map([before, current_seq(c)?], |r| r.get(0))?
        .collect::<rusqlite::Result<BTreeSet<i64>>>()?;
    for session in untold {
        let seq = next_seq(c)?;
        c.run(
            "UPDATE sessions SET seq=?2 WHERE id=?1",
            params![session, seq],
        )?;
    }
    // Last, for it reads what this commit stored (docs/desktop.md section 9).
    crate::app::events::keep::keep(c)
}

/// Whether a command, tool or read event counts as a failure (section 3.1): the call ran and failed.
/// A call that was not let through is stored with `failed`, for it brought nothing, but it never ran.
/// Cursor's own look at a file before an edit (`look`) is no call of the agent's.
pub fn is_failure(detail: &Value) -> bool {
    let flag = |name: &str| detail.get(name).and_then(Value::as_bool) == Some(true);
    flag("failed") && !flag("declined") && !flag("look")
}

/// Adds what an event counts to its episode: edits, commands, failures and checks.
fn count(c: &Connection, episode: i64, e: &NewEvent<'_>) -> Result<()> {
    let (edit, command, failure) = match e.kind {
        "edit" => (true, false, false),
        "command" => (false, true, is_failure(&e.detail)),
        "tool" => (false, false, is_failure(&e.detail)),
        "read" if is_failure(&e.detail) => (false, false, true),
        _ => return Ok(()),
    };
    let check = command && e.detail.get("check").and_then(Value::as_bool) == Some(true);
    let mut checks: Option<String> = None;
    if check {
        let stored: String = c.row("SELECT checks FROM episodes WHERE id=?1", [episode], |r| {
            r.get(0)
        })?;
        let mut list: Vec<Check> = serde_json::from_str(&stored).unwrap_or_default();
        keep_check(&mut list, Check::of(&e.detail, e.at, e.seq));
        checks = Some(serde_json::to_string(&list)?);
    }
    // A change the command scan stored is in the place of its command (section 4.8): a check
    // that ran after the command ran after the change, though it was stored before it.
    let place = match e.detail.get("via").and_then(Value::as_i64) {
        Some(via) if edit && via < e.seq => c
            .prepare_cached(
                "SELECT COALESCE(json_extract(detail, '$.command'), '') FROM events
                 WHERE id=?1 AND kind='command' AND episode=?2",
            )?
            .query_row(params![via, episode], |r| r.get::<_, String>(0))
            .optional()?
            .map(|command| super::checks::place_of_change(via, &command))
            .unwrap_or(e.seq),
        _ => e.seq,
    };
    c.run(
        "UPDATE episodes SET edits=edits+?2, commands=commands+?3, failures=failures+?4,
           last_edit=CASE WHEN ?2=1 THEN MAX(last_edit, ?7) ELSE last_edit END,
           checks=COALESCE(?6, checks), seq=?5 WHERE id=?1",
        params![
            episode,
            i64::from(edit),
            i64::from(command),
            i64::from(failure),
            e.seq,
            checks,
            place
        ],
    )?;
    Ok(())
}

/// A new event. `episode` names the session the event belongs to (its contract 1 name, until
/// the channels move to sessions in slice S3); the episode is found by `add_event`.
pub struct NewEvent<'a> {
    pub seq: i64,
    pub workspace: &'a str,
    pub episode: i64,
    pub at: i64,
    pub actor: &'a str,
    pub kind: &'a str,
    pub summary: String,
    pub files: Vec<String>,
    pub detail: Value,
}

/// Stores an event with `id` = `seq`. A `prompt` starts a new episode of its session (section
/// 3.1), which what was stored before it and came after it joins; any other event joins the
/// session's episode at its time, and counts toward it.
pub fn add_event(c: &Connection, e: &NewEvent<'_>) -> Result<()> {
    let session = e.episode;
    let agent: bool = c
        .row("SELECT actor FROM sessions WHERE id=?1", [session], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
        .is_none_or(|actor| is_agent(&actor));
    let episode = if e.kind == "prompt" && agent {
        Some(start_episode(c, session, e)?)
    } else {
        episode_at(c, session, e.at, agent)?
    };
    c.run(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, NULL, NULL, NULL)",
        params![
            e.seq,
            e.workspace,
            session,
            episode,
            e.at,
            e.actor,
            e.kind,
            e.summary,
            serde_json::to_string(&e.files)?,
            serde_json::to_string(&e.detail)?
        ],
    )?;
    if let Some(episode) = episode {
        count(c, episode, e)?;
        if e.kind == "prompt" && agent {
            super::episodes::joins(c, session, episode, e.at)?;
        }
    }
    Ok(())
}

/// An event as stored.
#[derive(Debug, Clone)]
pub struct EventRow {
    pub id: i64,
    pub seq: i64,
    pub workspace: String,
    pub session: i64,
    pub episode: Option<i64>,
    pub at: i64,
    pub actor: String,
    pub kind: String,
    pub summary: String,
    pub summary_code: Option<Value>,
    pub files: Vec<String>,
    pub detail: Value,
    pub call: Option<String>,
    pub confidence: Option<Value>,
    pub step: Option<i64>,
}

pub const EVENT_COLUMNS: &str = "id, seq, workspace, session, episode, at, actor, kind, summary, \
    summary_code, files, detail, call, confidence, step";

fn json_column(r: &Row<'_>, index: usize) -> rusqlite::Result<Option<Value>> {
    let text: Option<String> = r.get(index)?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
}

pub fn event_row(r: &Row<'_>) -> rusqlite::Result<EventRow> {
    let files: String = r.get(10)?;
    let detail: String = r.get(11)?;
    Ok(EventRow {
        id: r.get(0)?,
        seq: r.get(1)?,
        workspace: r.get(2)?,
        session: r.get(3)?,
        episode: r.get(4)?,
        at: r.get(5)?,
        actor: r.get(6)?,
        kind: r.get(7)?,
        summary: r.get(8)?,
        summary_code: json_column(r, 9)?,
        files: serde_json::from_str(&files).unwrap_or_default(),
        detail: serde_json::from_str(&detail).unwrap_or(Value::Null),
        call: r.get(12)?,
        confidence: json_column(r, 13)?,
        step: r.get(14)?,
    })
}

impl EventRow {
    /// The event of section 22.2.
    pub fn record(self) -> contract2::JournalEvent {
        contract2::JournalEvent {
            id: self.id,
            seq: self.seq,
            workspace: self.workspace,
            session: self.session,
            episode: self.episode,
            at: self.at,
            actor: self.actor,
            kind: self.kind,
            summary: self.summary,
            summary_code: self.summary_code,
            files: self.files,
            detail: self.detail,
            call: self.call,
            confidence: self.confidence,
            step: self.step,
        }
    }
}

pub const DECISION_COLUMNS: &str = "id, number, workspace, key, value, status, actor, session, \
    event, rationale, paths, supersedes, replaced_by, created, confirmed, seq";

/// `DECISION_COLUMNS` and the episode of the decision (section 3.1): the stored one, else the
/// episode of the decision's event (section 3.4, step 4).
pub const DECISION_EPISODE_COLUMNS: &str = "id, number, workspace, key, value, status, actor, \
    session, event, rationale, paths, supersedes, replaced_by, created, confirmed, seq, \
    COALESCE(episode, (SELECT e.episode FROM events e WHERE e.id = decisions.event))";

/// A decision of `DECISION_EPISODE_COLUMNS` in the form of section 22.2.
pub fn decision_record_row(r: &Row<'_>) -> rusqlite::Result<contract2::Decision> {
    let decision = decision_row(r)?;
    Ok(decision.record(r.get(16)?))
}

/// A decision of `DECISION_COLUMNS` as stored, where `episode` names the session (the form
/// `journal.map` returns; `Decision::record` gives the form of section 22.2).
pub fn decision_row(r: &Row<'_>) -> rusqlite::Result<Decision> {
    let paths: String = r.get(10)?;
    let session: Option<i64> = r.get(7)?;
    Ok(Decision {
        id: r.get(0)?,
        number: r.get(1)?,
        workspace: r.get(2)?,
        key: r.get(3)?,
        value: r.get(4)?,
        status: r.get(5)?,
        actor: r.get(6)?,
        episode: session,
        session,
        event: r.get(8)?,
        rationale: r.get(9)?,
        paths: serde_json::from_str(&paths).unwrap_or_default(),
        supersedes: r.get(11)?,
        replaced_by: r.get(12)?,
        created: r.get(13)?,
        confirmed: r.get(14)?,
        seq: r.get(15)?,
    })
}

pub fn version_row(r: &Row<'_>) -> rusqlite::Result<Version> {
    Ok(Version {
        id: r.get(0)?,
        workspace: r.get(1)?,
        tree: r.get(2)?,
        path: r.get(3)?,
        seq: r.get(4)?,
        event: r.get(5)?,
        hash: r.get(6)?,
        origin: r.get(7)?,
        missing: r.get(8)?,
    })
}

pub const VERSION_COLUMNS: &str = "id, workspace, tree, path, seq, event, hash, origin, missing";

/// The latest stored version of a path of a tree.
pub fn latest_version(
    c: &Connection,
    workspace: &str,
    tree: &str,
    path: &str,
) -> Result<Option<Version>> {
    Ok(c.row(
        &format!(
            "SELECT {VERSION_COLUMNS} FROM versions
             WHERE workspace=?1 AND tree=?2 AND path=?3 ORDER BY id DESC LIMIT 1"
        ),
        params![workspace, tree, path],
        version_row,
    )
    .optional()?)
}

/// A stored version by its ID.
pub fn version_by_id(c: &Connection, id: i64) -> Result<Option<Version>> {
    Ok(c.row(
        &format!("SELECT {VERSION_COLUMNS} FROM versions WHERE id=?1"),
        [id],
        version_row,
    )
    .optional()?)
}

/// The version of the same tree and path right before `v`.
pub fn version_before(c: &Connection, v: &Version) -> Result<Option<Version>> {
    Ok(c.row(
        &format!(
            "SELECT {VERSION_COLUMNS} FROM versions
             WHERE workspace=?1 AND tree=?2 AND path=?3 AND id<?4 ORDER BY id DESC LIMIT 1"
        ),
        params![v.workspace, v.tree, v.path, v.id],
        version_row,
    )
    .optional()?)
}

/// A summary with its line counts replaced: `(+a -r)`, `(+a −r)` or, for a deletion, `(-r)`.
fn recount(summary: &str, old: (i64, i64), new: (usize, usize)) -> String {
    let ((a, r), (na, nr)) = (old, new);
    for (from, to) in [
        (format!("(+{a} -{r})"), format!("(+{na} -{nr})")),
        (
            format!("(+{a} \u{2212}{r})"),
            format!("(+{na} \u{2212}{nr})"),
        ),
        (format!("(-{r})"), format!("(-{nr})")),
    ] {
        if let Some(at) = summary.rfind(&from) {
            return format!("{}{to}{}", &summary[..at], &summary[at + from.len()..]);
        }
    }
    summary.to_owned()
}

/// Takes back the newest version of a path, one that no event wrote.
pub fn remove_newest(c: &Connection, version: &Version) -> Result<()> {
    c.run("DELETE FROM provenance WHERE version=?1", [version.id])?;
    c.run("DELETE FROM baselines WHERE version=?1", [version.id])?;
    c.run("DELETE FROM versions WHERE id=?1", [version.id])?;
    Ok(())
}

/// Puts a content into the history of a tree's path right before version `at`: a pre-tool
/// capture that arrived after its edit was stored is what the file was before that edit
/// (docs/extension.md section 3.3). Versions are ordered by ID, so the versions from `at` on are
/// stored again after the new one, with their provenance computed anew, and what names them moves
/// to their new IDs: the `edit` events, with the counts and summary of the event that wrote each
/// and a new `seq`, and the pre-tool baselines. `owner` makes `at` the version of that event
/// when the event only named it (an edit whose result equaled a version stored before). `missing`
/// says that the capture found no file.
pub fn insert_before(
    c: &Connection,
    at: &Version,
    text: Option<&str>,
    hash: &str,
    missing: bool,
    owner: Option<i64>,
) -> Result<()> {
    let chain: Vec<Version> = {
        let mut stmt = c.prepare_cached(&format!(
            "SELECT {VERSION_COLUMNS} FROM versions
             WHERE workspace=?1 AND tree=?2 AND path=?3 AND id>=?4 ORDER BY id"
        ))?;
        stmt.query_map(params![at.workspace, at.tree, at.path, at.id], version_row)?
            .collect::<rusqlite::Result<_>>()?
    };
    let mut texts = Vec::with_capacity(chain.len());
    for v in &chain {
        texts.push(blob_text(c, &v.hash)?);
        c.run("DELETE FROM provenance WHERE version=?1", [v.id])?;
        c.run("DELETE FROM versions WHERE id=?1", [v.id])?;
        // The owner has its lines from the patch it was stored with.
        let owner = owner.filter(|_| v.id == at.id);
        for event in v.event.into_iter().chain(owner) {
            c.run(
                "DELETE FROM line_events WHERE workspace=?1 AND path=?2 AND event=?3",
                params![at.workspace, at.path, event],
            )?;
        }
    }
    store_version(
        c,
        &at.workspace,
        &at.tree,
        &at.path,
        text,
        hash,
        Some(missing),
        None,
    )?;
    for (v, body) in chain.iter().zip(texts) {
        let event = if v.id == at.id {
            v.event.or(owner)
        } else {
            v.event
        };
        let stored = store_version(
            c,
            &v.workspace,
            &v.tree,
            &v.path,
            body.as_deref(),
            &v.hash,
            v.missing,
            event,
        )?;
        if v.origin == "outside" && event.is_none() {
            super::confidence::mark_outside(c, stored.version)?;
        }
        c.run(
            "UPDATE baselines SET version=?2 WHERE version=?1",
            params![v.id, stored.version],
        )?;
        let named: Vec<(i64, String, String)> = {
            let mut stmt = c.prepare_cached(
                "SELECT id, detail, summary FROM events
                 WHERE workspace=?1 AND kind='edit'
                   AND CAST(json_extract(detail, '$.version') AS INTEGER)=?2",
            )?;
            stmt.query_map(params![v.workspace, v.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?
        };
        for (id, detail, summary) in named {
            let mut detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
            if !detail.is_object() {
                continue;
            }
            detail["version"] = json!(stored.version);
            let mut summary = summary;
            if event == Some(id) {
                let old = (
                    detail["added"].as_i64().unwrap_or(0),
                    detail["removed"].as_i64().unwrap_or(0),
                );
                summary = recount(&summary, old, (stored.added, stored.removed));
                detail["added"] = json!(stored.added);
                detail["removed"] = json!(stored.removed);
                stored.say_created(&mut detail);
            }
            let seq = next_seq(c)?;
            c.run(
                "UPDATE events SET detail=?2, summary=?3, seq=?4 WHERE id=?1",
                params![id, serde_json::to_string(&detail)?, summary, seq],
            )?;
        }
    }
    Ok(())
}

pub fn blob_text(c: &Connection, hash: &str) -> Result<Option<String>> {
    let data: Option<Vec<u8>> = c
        .row("SELECT data FROM blobs WHERE hash=?1", [hash], |r| r.get(0))
        .optional()?;
    Ok(data.and_then(|bytes| String::from_utf8(bytes).ok()))
}

pub fn runs(c: &Connection, version: i64) -> Result<Option<Vec<Run>>> {
    let text: Option<String> = c
        .row(
            "SELECT runs FROM provenance WHERE version=?1",
            [version],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text
        .and_then(|t| serde_json::from_str::<Vec<(u32, Option<i64>, bool)>>(&t).ok())
        .map(|list| {
            list.into_iter()
                .map(|(lines, event, exact)| Run {
                    lines,
                    event,
                    exact,
                })
                .collect()
        }))
}

/// What storing a version did.
pub struct Stored {
    pub version: i64,
    pub added: usize,
    pub removed: usize,
    /// Whether the event that wrote this version created the file: the path held none before it.
    /// `None` when nobody can say, or no event wrote it.
    pub created: Option<bool>,
}

impl Stored {
    /// Says in the detail of the edit that wrote this version whether it created its file:
    /// `created: true`, else no field (docs/extension.md section 3.2). What the detail says
    /// stays where the versions do not know.
    pub fn say_created(&self, detail: &mut Value) {
        match self.created {
            Some(true) => detail["created"] = json!(true),
            Some(false) => {
                if let Some(map) = detail.as_object_mut() {
                    map.remove("created");
                }
            }
            None => {}
        }
    }

    /// The detail of the `edit` event of `path` that wrote this version.
    pub fn edit(&self, path: &str) -> Value {
        let mut detail = json!({
            "kind": "edit", "path": path, "added": self.added, "removed": self.removed,
            "version": self.version,
        });
        self.say_created(&mut detail);
        detail
    }
}

/// Stores a file content as the next version of a path of a tree, with its provenance
/// computed from the previous version (docs/extension.md section 3.1). `text` is `None` for a
/// hash-only version. `event` is the event that wrote the content (origin `event`), `None` for a
/// baseline or an unrecorded change (origin `baseline`). `missing` says whether the path holds no
/// file (its text is then the empty one); `None` where that is not known.
#[allow(clippy::too_many_arguments)]
pub fn store_version(
    c: &Connection,
    workspace: &str,
    tree: &str,
    path: &str,
    text: Option<&str>,
    hash: &str,
    missing: Option<bool>,
    event: Option<i64>,
) -> Result<Stored> {
    let previous = latest_version(c, workspace, tree, path)?;
    let created = match (event, missing) {
        (Some(_), Some(true)) => Some(false),
        (Some(_), Some(false)) => previous.as_ref().and_then(|p| p.missing),
        _ => None,
    };
    let seq = match event {
        Some(seq) => seq,
        None => next_seq(c)?,
    };
    let mut added = 0;
    let mut removed = 0;
    let mut stored_runs: Option<Vec<Run>> = None;
    let mut new_events: Vec<Option<i64>> = Vec::new();
    let mut inserted: Vec<usize> = Vec::new();
    if let Some(body) = text {
        let old_text = match &previous {
            Some(p) => blob_text(c, &p.hash)?,
            None => None,
        };
        let old_lines = old_text.as_deref().map(text::lines).unwrap_or_default();
        let old_events = match (&previous, &old_text) {
            (Some(p), Some(_)) => match runs(c, p.id)? {
                Some(list) => text::expand(&list),
                None => vec![None; old_lines.len()],
            },
            _ => Vec::new(),
        };
        let new_lines = text::lines(body);
        let ops = text::diff(&old_lines, &new_lines);
        (added, removed) = text::counts(&ops);
        new_events = text::derive(&old_events, &ops, new_lines.len(), event);
        stored_runs = Some(text::compress(&new_events));
        inserted = text::inserted(&ops);
        c.run(
            "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
            params![hash, body.as_bytes()],
        )?;
    }
    c.run(
        "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin, missing)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            workspace,
            tree,
            path,
            seq,
            event,
            hash,
            if event.is_some() { "event" } else { "baseline" },
            missing
        ],
    )?;
    let version = c.last_insert_rowid();
    if let Some(list) = stored_runs {
        let compact: Vec<(u32, Option<i64>, bool)> =
            list.iter().map(|r| (r.lines, r.event, r.exact)).collect();
        c.run(
            "INSERT INTO provenance(version, runs) VALUES (?1, ?2)",
            params![version, serde_json::to_string(&compact)?],
        )?;
    }
    if let (Some(event), Some(body)) = (event, text) {
        let new_lines = text::lines(body);
        let mut seen = std::collections::HashSet::new();
        let mut stmt = c.prepare_cached(
            "INSERT INTO line_events(workspace, path, text, event) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for index in inserted {
            let trimmed = new_lines[index].trim();
            if text::matchable(trimmed) && seen.insert(trimmed) {
                stmt.execute(params![workspace, path, trimmed, event])?;
            }
        }
    }
    let _ = new_events;
    Ok(Stored {
        version,
        added,
        removed,
        created,
    })
}

#[cfg(test)]
mod tests {
    use super::{Check, keep_check};

    fn run(command: &str, exit: Option<i64>, event: i64) -> Check {
        Check {
            command: command.to_owned(),
            exit_code: exit,
            failed: exit.is_some_and(|code| code != 0),
            at: event,
            event,
        }
    }

    #[test]
    fn a_result_told_late_takes_the_place_of_older_runs_only() {
        let (whole, piped) = ("npm test", "npm test 2>&1 | tail -5");
        let (pass, fail) = (Some(0), Some(1));
        for (told, stand) in [
            // The newer run of a check stands, in whatever words the older one was written.
            ([(whole, pass, 2), (whole, fail, 1)], vec![(whole, 2)]),
            ([(whole, pass, 2), (piped, fail, 1)], vec![(whole, 2)]),
            ([(piped, fail, 2), (whole, pass, 1)], vec![(piped, 2)]),
            // A pass that only a filter reported covers no failure, told before it or after.
            (
                [(piped, pass, 2), (whole, fail, 1)],
                vec![(piped, 2), (whole, 1)],
            ),
            (
                [(whole, fail, 1), (piped, pass, 2)],
                vec![(whole, 1), (piped, 2)],
            ),
            // A run whose result nobody told leaves what stood.
            ([(whole, fail, 1), (whole, None, 2)], vec![(whole, 1)]),
        ] {
            let mut checks = Vec::new();
            for (command, exit, event) in told {
                keep_check(&mut checks, run(command, exit, event));
            }
            let left: Vec<(&str, i64)> = checks
                .iter()
                .map(|c| (c.command.as_str(), c.event))
                .collect();
            assert_eq!(left, stand, "{told:?}");
        }
    }
}
