//! The app's rows in the engine's store (docs/desktop.md section 9.2): the conversations that called
//! LEMON, the projects they belong to and the settings the host needs.
//!
//! The call file (`callfile.rs`) is the mark of a call. A row here is what the host knows of it, and
//! it can be made again from the file.
use super::{
    callfile::CallFile,
    model::{EndedHow, call_id},
};
use crate::mcp::link::Proc;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;

/// `seq` is the journal's, so `journal.wait` wakes the window for these rows too. `begun` of a call is
/// when its agent last told that the conversation begins or goes on, `since` when it was first called.
pub(crate) const TABLES: &str = "
CREATE TABLE IF NOT EXISTS called(
  agent TEXT NOT NULL, conversation TEXT NOT NULL, workspace TEXT NOT NULL, cwd TEXT NOT NULL,
  transcript TEXT, config TEXT, pid INTEGER, start INTEGER, called INTEGER NOT NULL,
  times INTEGER NOT NULL, ended INTEGER, how TEXT, seq INTEGER NOT NULL, begun INTEGER, since INTEGER,
  PRIMARY KEY(agent, conversation)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS called_workspace ON called(workspace, called);
CREATE INDEX IF NOT EXISTS called_seq ON called(seq);
-- The projects of the menu (section 5.8). `listed` is 0 after `Remove from this list`.
CREATE TABLE IF NOT EXISTS app_projects(
  workspace TEXT PRIMARY KEY, called INTEGER NOT NULL, opened INTEGER,
  listed INTEGER NOT NULL DEFAULT 1, seq INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS app_projects_seq ON app_projects(seq);
-- The check command the person set for a project (section 12.2). Without a row it is the one LEMON finds.
CREATE TABLE IF NOT EXISTS app_checks(
  workspace TEXT PRIMARY KEY, command TEXT NOT NULL) WITHOUT ROWID;
-- Whether the later conversations of a project join by themselves (section 5.2), from its first call on.
-- The row stays when the project leaves the menu, and the last line is for a store from before.
CREATE TABLE IF NOT EXISTS app_joins(
  workspace TEXT PRIMARY KEY, joins INTEGER NOT NULL) WITHOUT ROWID;
INSERT OR IGNORE INTO app_joins SELECT DISTINCT workspace, 1 FROM called WHERE times>0;
-- The conversations that the person removed from the window: they do not join again.
CREATE TABLE IF NOT EXISTS app_left(
  agent TEXT NOT NULL, conversation TEXT NOT NULL, workspace TEXT NOT NULL,
  PRIMARY KEY(agent, conversation)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS app_left_workspace ON app_left(workspace);
CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
-- The conversations that were started in the app (section 12.10) and forgotten again. Their sessions
-- are the engine's rows, so no other row says that the window does not show them.
CREATE TABLE IF NOT EXISTS app_forgotten(
  session INTEGER PRIMARY KEY, workspace TEXT NOT NULL, seq INTEGER NOT NULL);
-- What an agent was told that happened while none of its calls waited (section 8.5), by the call that
-- was told it, up to which undo LEMON had looked then, and up to which request of a plan. `said` is
-- NULL when none of it was about its work.
CREATE TABLE IF NOT EXISTS app_told(
  session INTEGER NOT NULL, change TEXT NOT NULL, upto INTEGER NOT NULL, asked INTEGER NOT NULL,
  said TEXT, PRIMARY KEY(session, change)) WITHOUT ROWID;
-- The newest move of `HEAD` that was read in a project (section 6.7), and when a host last looked:
-- the next host goes on from there. `move` is null for a repository without a commit.
CREATE TABLE IF NOT EXISTS app_heads(
  workspace TEXT PRIMARY KEY, move TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sessions_app ON sessions(workspace, started) WHERE origin='driven';
CREATE INDEX IF NOT EXISTS sessions_led ON sessions(workspace) WHERE control='driven';
CREATE INDEX IF NOT EXISTS sessions_run ON sessions(run) WHERE run IS NOT NULL;
CREATE INDEX IF NOT EXISTS coderuns_successor ON coderuns(successor) WHERE successor IS NOT NULL;
";

/// A called conversation as it is stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Called {
    pub agent: String,
    pub conversation: String,
    pub workspace: String,
    pub cwd: String,
    pub transcript: Option<String>,
    pub config: Option<String>,
    pub process: Option<Proc>,
    pub called: i64,
    /// When it called for the first time: what it did before is history.
    pub since: i64,
    pub times: u32,
    pub ended: Option<(i64, EndedHow)>,
    pub seq: i64,
}

/// A conversation of the window: one that called LEMON, or one that was started in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Conversation {
    pub agent: String,
    /// The agent's name for it.
    pub conversation: String,
    pub workspace: String,
}

impl Conversation {
    /// Its name in the window (`CallId`).
    pub fn id(&self) -> String {
        call_id(&self.agent, &self.conversation)
    }
}

/// The name of a session that was started in the app. Codex names a conversation only after it
/// began, and until then the session stands for the name.
pub fn name_of(session: i64, given: Option<String>) -> String {
    given.unwrap_or_else(|| format!("{UNNAMED}{session}"))
}

/// What the name of a conversation begins with that its agent did not name yet.
pub const UNNAMED: &str = "session-";

const COLUMNS: &str = "agent, conversation, workspace, cwd, transcript, config, pid, start, called,
  times, ended, how, seq, COALESCE(since, called)";

fn from_row(row: &Row<'_>) -> rusqlite::Result<Called> {
    let process = row
        .get::<_, Option<i64>>(6)?
        .zip(row.get::<_, Option<i64>>(7)?)
        .map(|(pid, start)| Proc { pid, start });
    let ended = row.get::<_, Option<i64>>(10)?.map(|at| {
        let how = row
            .get::<_, Option<String>>(11)
            .ok()
            .flatten()
            .and_then(|how| serde_json::from_value(Value::String(how)).ok())
            .unwrap_or(EndedHow::Gone);
        (at, how)
    });
    Ok(Called {
        agent: row.get(0)?,
        conversation: row.get(1)?,
        workspace: row.get(2)?,
        cwd: row.get(3)?,
        transcript: row.get(4)?,
        config: row.get(5)?,
        process,
        called: row.get(8)?,
        times: row.get(9)?,
        ended,
        seq: row.get(12)?,
        since: row.get(13)?,
    })
}

/// Stores a call of a conversation of `workspace`, or that it joined. A conversation that ended goes on.
pub fn put(db: &Connection, workspace: &str, call: &CallFile, seq: i64) -> Result<()> {
    db.prepare_cached(
        "INSERT INTO called(agent, conversation, workspace, cwd, transcript, config, pid, start,
           called, times, seq, since)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?9)
         ON CONFLICT(agent, conversation) DO UPDATE SET workspace=excluded.workspace,
           since=coalesce(since, called),
           cwd=excluded.cwd, transcript=coalesce(excluded.transcript, transcript),
           config=coalesce(excluded.config, config), pid=excluded.pid, start=excluded.start,
           called=max(called, excluded.called), times=max(times, excluded.times), ended=NULL,
           how=NULL, seq=excluded.seq",
    )?
    .execute(params![
        call.agent,
        call.conversation,
        workspace,
        call.cwd,
        call.transcript,
        call.config,
        call.process.map(|p| p.pid),
        call.process.map(|p| p.start),
        call.called,
        call.times,
        seq
    ])?;
    if call.joined.is_some() {
        // Nobody called, so the project keeps its place in the menu.
        return touch_project(db, workspace, seq);
    }
    db.prepare_cached(
        "DELETE FROM app_forgotten WHERE session IN
           (SELECT id FROM sessions WHERE actor=?1 AND agent_session=?2)",
    )?
    .execute([&call.agent, &call.conversation])?;
    db.prepare_cached("DELETE FROM app_left WHERE agent=?1 AND conversation=?2")?
        .execute([&call.agent, &call.conversation])?;
    db.prepare_cached("INSERT OR IGNORE INTO app_joins(workspace, joins) VALUES (?1, 1)")?
        .execute([workspace])?;
    begun(db, workspace, call.called, seq)
}

/// The called conversation, `None` for one that did not call LEMON.
pub fn called(db: &Connection, agent: &str, conversation: &str) -> Result<Option<Called>> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM called WHERE agent=?1 AND conversation=?2"
        ))?
        .query_row([agent, conversation], from_row)
        .optional()?)
}

/// Every called conversation, or those of one project, the last call first.
pub fn all_called(db: &Connection, workspace: Option<&str>) -> Result<Vec<Called>> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM called WHERE ?1 IS NULL OR workspace=?1
             ORDER BY called DESC, agent, conversation"
        ))?
        .query_map([workspace], from_row)?
        .collect::<rusqlite::Result<_>>()?)
}

/// The called conversations in which LEMON runs an agent, or ran one until a moment ago.
pub fn led(db: &Connection) -> Result<Vec<(String, String)>> {
    Ok(db
        .prepare_cached(
            "SELECT c.agent, c.conversation FROM called c
             JOIN sessions s ON s.actor=c.agent AND s.agent_session=c.conversation
             WHERE s.control='driven'",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// The sessions that were started in the app and not forgotten, of every project or of one. One that
/// called LEMON itself is among them.
const STARTED: &str = "s.origin='driven'
  AND NOT EXISTS(SELECT 1 FROM app_forgotten f WHERE f.session=s.id)";

/// The session of the engine with this conversation of the app, `None` for one that was not started
/// in it, or was forgotten.
pub fn started(db: &Connection, agent: &str, conversation: &str) -> Result<Option<i64>> {
    let unnamed: Option<i64> = conversation
        .strip_prefix(UNNAMED)
        .and_then(|session| session.parse().ok());
    Ok(db
        .prepare_cached(&format!(
            "SELECT s.id FROM sessions s
             WHERE {STARTED} AND s.actor=?1
               AND (s.agent_session=?2 OR s.id=?3 AND s.agent_session IS NULL)
             ORDER BY s.id LIMIT 1"
        ))?
        .query_row(params![agent, conversation, unnamed], |row| row.get(0))
        .optional()?)
}

/// The sessions that were started in the app, of every project or of one, the last one first.
pub fn all_started(db: &Connection, workspace: Option<&str>) -> Result<Vec<i64>> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT s.id FROM sessions s INDEXED BY sessions_app
             WHERE {STARTED} AND (?1 IS NULL OR s.workspace=?1) ORDER BY s.started DESC, s.id DESC"
        ))?
        .query_map([workspace], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// The conversations of a project the window shows.
pub fn conversations(db: &Connection, workspace: &str) -> Result<Vec<Conversation>> {
    let mut all: Vec<Conversation> = all_called(db, Some(workspace))?
        .into_iter()
        .map(|row| Conversation {
            agent: row.agent,
            conversation: row.conversation,
            workspace: row.workspace,
        })
        .collect();
    for session in all_started(db, Some(workspace))? {
        if let Some(of) = conversation_of(db, session)?
            && !all.contains(&of)
        {
            all.push(of);
        }
    }
    Ok(all)
}

/// The conversation of a session, `None` when it neither called LEMON nor was started in it.
pub fn conversation_of(db: &Connection, session: i64) -> Result<Option<Conversation>> {
    Ok(db
        .prepare_cached(&format!(
            "SELECT s.actor, s.agent_session, coalesce(c.workspace, s.workspace) FROM sessions s
             LEFT JOIN called c ON c.agent=s.actor AND c.conversation=s.agent_session
             WHERE s.id=?1 AND (c.agent IS NOT NULL OR {STARTED})"
        ))?
        .query_row([session], |row| {
            Ok(Conversation {
                agent: row.get(0)?,
                conversation: name_of(session, row.get(1)?),
                workspace: row.get(2)?,
            })
        })
        .optional()?)
}

/// The checkout a session works in, as a path from the root of its project: empty for that root. `None`
/// for one that LEMON leads and whose agent has no turn: the result of a Run waits for the person while
/// nobody works in its copy.
pub fn tree_of(db: &Connection, session: i64) -> Result<Option<String>> {
    Ok(db
        .prepare_cached(
            "SELECT tree FROM sessions WHERE id=?1 AND (control IS NOT 'driven'
               OR json_extract(process, '$.state')
                 IN ('starting', 'running', 'waiting', 'pausing', 'stopping'))",
        )?
        .query_row([session], |row| row.get(0))
        .optional()?)
}

/// The copies of the Runs of a project that are neither applied nor discarded: the folder of each, and
/// its Run.
pub fn copies(db: &Connection, workspace: &str) -> Result<Vec<(String, String)>> {
    Ok(db
        .prepare_cached(
            "SELECT a.worktree, r.id FROM coderuns r JOIN coderun_agents a ON a.run=r.id
             WHERE r.workspace=?1
               AND r.state NOT IN ('approved', 'rejected', 'cancelled', 'superseded')",
        )?
        .query_map([workspace], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// The end of a called conversation. False when it was not called or has ended already. That its
/// process is gone is a guess at what happened: what the agent says of the end takes its place.
pub fn end(
    db: &Connection,
    agent: &str,
    conversation: &str,
    at: i64,
    how: EndedHow,
    seq: i64,
) -> Result<bool> {
    let how = serde_json::to_value(how)?;
    Ok(db
        .prepare_cached(
            "UPDATE called SET ended=?3, how=?4, seq=?5
             WHERE agent=?1 AND conversation=?2
               AND (ended IS NULL OR how='gone' AND ?4<>'gone')",
        )?
        .execute(params![agent, conversation, at, how.as_str(), seq])?
        > 0)
}

/// A conversation that ended goes on in `process`, or one that goes on is in another process now.
pub fn go_on(
    db: &Connection,
    agent: &str,
    conversation: &str,
    process: Option<Proc>,
    seq: i64,
) -> Result<()> {
    db.prepare_cached(
        "UPDATE called SET ended=NULL, how=NULL, pid=?3, start=?4, seq=?5
         WHERE agent=?1 AND conversation=?2",
    )?
    .execute(params![
        agent,
        conversation,
        process.map(|p| p.pid),
        process.map(|p| p.start),
        seq
    ])?;
    Ok(())
}

/// The conversation is open while LEMON runs its agent, and has ended with that one where no program of
/// its own has it (section 5.9).
pub fn follow(
    db: &Connection,
    agent: &str,
    conversation: &str,
    ended: Option<(i64, EndedHow)>,
    seq: i64,
) -> Result<()> {
    let how = ended
        .map(|(_, how)| serde_json::to_value(how))
        .transpose()?;
    db.prepare_cached(
        "UPDATE called SET ended=?3, how=?4, seq=?5 WHERE agent=?1 AND conversation=?2",
    )?
    .execute(params![
        agent,
        conversation,
        ended.map(|(at, _)| at),
        how.as_ref().and_then(Value::as_str),
        seq
    ])?;
    Ok(())
}

/// The agent told at `at` that the conversation begins or goes on. The window shows nothing of it. One
/// that is known already stays when it is newer, except when it is from before the clock was set back.
pub fn told_start(
    db: &Connection,
    agent: &str,
    conversation: &str,
    at: i64,
    now: i64,
) -> Result<()> {
    db.prepare_cached(
        "UPDATE called SET begun=?3
         WHERE agent=?1 AND conversation=?2 AND (begun IS NULL OR begun<?3 OR begun>?4)",
    )?
    .execute(params![agent, conversation, at, now])?;
    Ok(())
}

/// What a conversation wrote for so long after its end began is no sign that it goes on: the last
/// lines of the record are written while the hook of the end starts.
const LAST_LINES_MS: i64 = 2_000;

/// When the conversation of `session` did something the last time before `now`: it began, called LEMON,
/// got a prompt, asked for a permission or worked. A time after `now` is from before the clock was set
/// back, and says nothing (section 5.9).
pub fn last_deed(db: &Connection, row: &Called, session: Option<i64>, now: i64) -> Result<i64> {
    Ok(db
        .prepare_cached(
            "SELECT max(at) FROM (
               SELECT ?1 AS at
               UNION ALL SELECT begun FROM called WHERE agent=?2 AND conversation=?3
               UNION ALL SELECT max(at) FROM events
                 WHERE session=?4 AND kind='prompt' AND at<=?5
               UNION ALL SELECT max(at) FROM asks WHERE session=?4 AND at<=?5
               UNION ALL SELECT * FROM (SELECT at-?6 FROM events
                 WHERE session=?4 AND at<=?5
                   AND kind IN ('message', 'read', 'edit', 'command', 'tool')
                   AND (kind='message' OR call IS NOT NULL)
                 ORDER BY at DESC LIMIT 1))
             WHERE at<=?5",
        )?
        .query_row(
            params![
                row.called,
                row.agent,
                row.conversation,
                session,
                now,
                LAST_LINES_MS
            ],
            |row| row.get::<_, Option<i64>>(0),
        )?
        .unwrap_or(0))
}

/// Something the window shows of the project changed that no other row says.
pub fn touch_project(db: &Connection, workspace: &str, seq: i64) -> Result<()> {
    db.prepare_cached("UPDATE app_projects SET seq=?2 WHERE workspace=?1")?
        .execute(params![workspace, seq])?;
    Ok(())
}

/// The check command the person set for a project.
pub fn check_command(db: &Connection, workspace: &str) -> Result<Option<String>> {
    Ok(db
        .prepare_cached("SELECT command FROM app_checks WHERE workspace=?1")?
        .query_row([workspace], |row| row.get(0))
        .optional()?)
}

/// Sets it, or takes it away.
pub fn set_check_command(
    db: &Connection,
    workspace: &str,
    command: Option<&str>,
    seq: i64,
) -> Result<()> {
    match command {
        Some(command) => db
            .prepare_cached(
                "INSERT INTO app_checks(workspace, command) VALUES (?1, ?2)
                 ON CONFLICT(workspace) DO UPDATE SET command=excluded.command",
            )?
            .execute([workspace, command])?,
        None => db
            .prepare_cached("DELETE FROM app_checks WHERE workspace=?1")?
            .execute([workspace])?,
    };
    touch_project(db, workspace, seq)
}

/// The project was on screen at `at`.
pub fn opened(db: &Connection, workspace: &str, at: i64, seq: i64) -> Result<()> {
    db.prepare_cached("UPDATE app_projects SET opened=?2, seq=?3 WHERE workspace=?1")?
        .execute(params![workspace, at, seq])?;
    Ok(())
}

/// Takes a project from the list. False when it is not there. The next call lists it again (`put`).
pub fn unlist(db: &Connection, workspace: &str, seq: i64) -> Result<bool> {
    Ok(db
        .prepare_cached("UPDATE app_projects SET listed=0, seq=?2 WHERE workspace=?1 AND listed=1")?
        .execute(params![workspace, seq])?
        > 0)
}

/// Forgets a call. The window hears of it by its project.
pub fn forget(db: &Connection, agent: &str, conversation: &str, seq: i64) -> Result<bool> {
    let workspace: Option<String> = db
        .prepare_cached(
            "DELETE FROM called WHERE agent=?1 AND conversation=?2 RETURNING workspace",
        )?
        .query_row([agent, conversation], |row| row.get(0))
        .optional()?;
    if let Some(workspace) = &workspace {
        touch_project(db, workspace, seq)?;
    }
    Ok(workspace.is_some())
}

/// Forgets a conversation that was started in the app.
pub fn forget_started(db: &Connection, session: i64, seq: i64) -> Result<()> {
    let workspace: String = db
        .prepare_cached(
            "INSERT OR REPLACE INTO app_forgotten(session, workspace, seq)
             SELECT id, workspace, ?2 FROM sessions WHERE id=?1 RETURNING workspace",
        )?
        .query_row([session, seq], |row| row.get(0))?;
    touch_project(db, &workspace, seq)
}

/// Lists the project of work that was started in the app, as a call does.
pub fn begun(db: &Connection, workspace: &str, at: i64, seq: i64) -> Result<()> {
    db.prepare_cached(
        "INSERT INTO app_projects(workspace, called, listed, seq) VALUES (?1, ?2, 1, ?3)
         ON CONFLICT(workspace) DO UPDATE SET called=max(called, excluded.called), listed=1,
           seq=excluded.seq",
    )?
    .execute(params![workspace, at, seq])?;
    Ok(())
}

/// A setting, `None` when it was never set or cannot be read as `T`.
pub fn setting<T: DeserializeOwned>(db: &Connection, key: &str) -> Result<Option<T>> {
    let text: Option<String> = db
        .prepare_cached("SELECT value FROM app_settings WHERE key=?1")?
        .query_row([key], |row| row.get(0))
        .optional()?;
    Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
}

pub fn set_setting(db: &Connection, key: &str, value: &impl Serialize) -> Result<()> {
    db.prepare_cached(
        "INSERT INTO app_settings(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )?
    .execute(params![key, serde_json::to_string(value)?])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::callfile;

    fn file(conversation: &str, called: i64, times: u32) -> CallFile {
        CallFile {
            v: callfile::VERSION,
            agent: "claude-code".to_owned(),
            conversation: conversation.to_owned(),
            cwd: "/work/app/sub".to_owned(),
            transcript: Some("/t.jsonl".to_owned()),
            config: None,
            process: Some(Proc { pid: 1, start: 2 }),
            called,
            times,
            by: crate::app::callfile::By::Hook,
            joined: None,
        }
    }

    #[test]
    fn a_call_is_kept_once_and_a_conversation_that_ended_goes_on_with_the_next_call() {
        let journal = crate::journal::Journal::memory().unwrap();
        let db = journal.db();
        put(db, "w-1", &file("c-1", 10, 1), 1).unwrap();
        put(db, "w-1", &file("c-2", 20, 1), 2).unwrap();
        put(db, "w-2", &file("c-3", 15, 1), 3).unwrap();
        let ids = |workspace| -> Vec<String> {
            all_called(db, workspace)
                .unwrap()
                .into_iter()
                .map(|c| c.conversation)
                .collect()
        };
        assert_eq!(ids(None), ["c-2", "c-3", "c-1"]);
        assert_eq!(ids(Some("w-1")), ["c-2", "c-1"]);
        assert!(end(db, "claude-code", "c-1", 30, EndedHow::Cleared, 4).unwrap());
        assert!(!end(db, "claude-code", "c-1", 31, EndedHow::Gone, 5).unwrap());
        let ended = called(db, "claude-code", "c-1").unwrap().unwrap();
        assert_eq!((ended.ended, ended.seq), (Some((30, EndedHow::Cleared)), 4));
        let again = CallFile {
            transcript: None,
            ..file("c-1", 40, 2)
        };
        put(db, "w-1", &again, 6).unwrap();
        let on = called(db, "claude-code", "c-1").unwrap().unwrap();
        assert_eq!((on.ended, on.called, on.times), (None, 40, 2));
        assert_eq!(on.transcript.as_deref(), Some("/t.jsonl"), "still known");
        assert!(forget(db, "claude-code", "c-1", 7).unwrap());
        assert_eq!(called(db, "claude-code", "c-1").unwrap(), None);
        assert_eq!(called(db, "codex", "c-2").unwrap(), None);
    }

    #[test]
    fn a_setting_is_kept_as_json_and_a_strange_one_counts_as_unset() {
        let journal = crate::journal::Journal::memory().unwrap();
        let db = journal.db();
        assert_eq!(setting::<i64>(db, "codexWaitMs").unwrap(), None);
        set_setting(db, "codexWaitMs", &30_000).unwrap();
        set_setting(db, "codexWaitMs", &60_000).unwrap();
        assert_eq!(setting::<i64>(db, "codexWaitMs").unwrap(), Some(60_000));
        set_setting(db, "codexWaitMs", &"soon").unwrap();
        assert_eq!(setting::<i64>(db, "codexWaitMs").unwrap(), None);
    }
}
