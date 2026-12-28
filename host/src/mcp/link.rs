//! Linking an MCP call to its session (docs/extension.md section 10.5).
//!
//! In order: the `--session` the server was started with, the tool call ID Claude Code sends, the
//! agent process the server runs under, the one running session of the client's actor in the
//! workspace of `cwd`, and last the day's `Unlinked MCP calls` session.
use super::{clients, store};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    journal::{self, Journal, Shared},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};

/// How long a tool call ID may wait for the hook or stream event that names it (rule 2).
pub const CALL_WAIT: Duration = Duration::from_secs(2);
/// A session without events for this long counts as ended (section 3.1).
const ENDED_AFTER: i64 = 6 * 60 * 60 * 1000;

/// A process, as `record` collects it: its ID and its start time, which together stay unique
/// after the ID is reused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proc {
    pub pid: i64,
    pub start: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientInfo {
    pub name: String,
    #[serde(default)]
    pub version: String,
}

/// A conversation by the agent and the agent's own ID of it (docs/desktop.md section 5.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Conversation {
    pub agent: String,
    pub id: String,
}

/// `link` of `mcp.call` (section 10.5). `ancestry` starts with the agent process the server runs
/// under, then its own ancestors.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Link {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<i64>,
    /// The called conversation, from a server of the app: it is known before the call, so no rule
    /// has to find it (docs/desktop.md section 8.6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<Conversation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_use_id: Option<String>,
    #[serde(default)]
    pub ancestry: Vec<Proc>,
    pub cwd: String,
    pub client: ClientInfo,
}

/// Where a call landed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Linked {
    pub workspace: String,
    pub session: i64,
    pub episode: Option<i64>,
    /// `session`, `tool-use-id`, `ancestry`, `only-running` or `unlinked`.
    pub how: &'static str,
    pub actor: String,
}

fn ancestry_table(c: &Connection) -> Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS mcp_ancestry(
           pid INTEGER NOT NULL, start INTEGER NOT NULL, session INTEGER NOT NULL,
           at INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS mcp_ancestry_process ON mcp_ancestry(pid, start, at);",
    )?;
    Ok(())
}

/// Rows older than this are of no use: their agent processes ended long ago.
const ANCESTRY_KEPT: i64 = 7 * 24 * 3_600_000;

/// Remembers the ancestry of a hook spool file of `session` (section 4.1), so that a later MCP
/// call whose agent process is one of those processes links to it (rule 3) after the spool file
/// is gone. The ingest of a hook spool file calls it in the transaction of the file's events, with
/// the file's `ancestry` and time. One row per process and session keeps the newest time, so the
/// newest hook spool file that lists a process names its session.
pub fn note_in(c: &Connection, session: i64, at: i64, ancestry: &[Proc]) -> Result<()> {
    if ancestry.is_empty() {
        return Ok(());
    }
    ancestry_table(c)?;
    let mut added = false;
    for process in ancestry {
        let changed = c.execute(
            "UPDATE mcp_ancestry SET at=MAX(at, ?4) WHERE pid=?1 AND start=?2 AND session=?3",
            params![process.pid, process.start, session, at],
        )?;
        if changed == 0 {
            c.execute(
                "INSERT INTO mcp_ancestry(pid, start, session, at) VALUES (?1, ?2, ?3, ?4)",
                params![process.pid, process.start, session, at],
            )?;
            added = true;
        }
    }
    if added {
        c.execute(
            "DELETE FROM mcp_ancestry WHERE at < ?1",
            [at - ANCESTRY_KEPT],
        )?;
    }
    Ok(())
}

/// `note_in` in a transaction of its own.
pub fn note_ancestry(
    journal: &mut Journal,
    session: i64,
    at: i64,
    ancestry: &[Proc],
) -> ApiResult<()> {
    journal
        .transact(|c| note_in(c, session, at, ancestry))
        .map_err(|_| journal::internal(()))
}

fn session_row(c: &Connection, id: i64) -> Result<Option<(String, String)>> {
    Ok(c.query_row(
        "SELECT workspace, actor FROM sessions WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

fn found(c: &Connection, session: i64, how: &'static str, at: i64) -> Result<Option<Linked>> {
    let Some((workspace, actor)) = session_row(c, session)? else {
        return Ok(None);
    };
    let episode = store::episode_at(c, session, at)?;
    Ok(Some(Linked {
        workspace,
        session,
        episode,
        how,
        actor,
    }))
}

/// Rule 3 on the spool files that are not ingested yet: a hook spool file whose `ancestry` holds
/// the agent process links to the session its payload names.
fn from_pending_spool(c: &Connection, root: &Path, process: Proc) -> Result<Option<i64>> {
    let Ok(entries) = fs::read_dir(root.join("spool")) else {
        return Ok(None);
    };
    let mut names: Vec<_> = entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
        .collect();
    // Newest first: the names start with the time.
    names.sort_by_key(|e| std::cmp::Reverse(e.file_name()));
    for entry in names.into_iter().take(200) {
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        let Ok(doc) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        let holds = doc["ancestry"].as_array().is_some_and(|list| {
            list.iter().any(|p| {
                p["pid"].as_i64() == Some(process.pid) && p["start"].as_i64() == Some(process.start)
            })
        });
        if !holds {
            continue;
        }
        let payload = &doc["payload"];
        let agent = payload["session_id"]
            .as_str()
            .or_else(|| payload["conversation_id"].as_str());
        let actor = if payload.get("cursor_version").is_some() {
            "cursor"
        } else {
            match doc["source"].as_str() {
                Some("codex") => "codex",
                Some("cursor") => "cursor",
                _ => "claude-code",
            }
        };
        if let Some(agent) = agent
            && let Some(id) = c
                .query_row(
                    "SELECT id FROM sessions WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
                    params![actor, agent],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?
        {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

/// Rules 1 and 3 and 4, and 5 last. `by_call` is rule 2, which the caller tries (and waits for)
/// before it calls this.
fn resolve_rest(j: &mut Journal, root: &Path, link: &Link, at: i64) -> ApiResult<Linked> {
    let fail_internal = |_: anyhow::Error| journal::internal(());
    if let Some(session) = link.session
        && let Some(linked) = found(j.db(), session, "session", at).map_err(fail_internal)?
    {
        return Ok(linked);
    }
    // Rule 3: the agent process is the first of `ancestry`.
    if let Some(&agent) = link.ancestry.first() {
        let session: Option<i64> = {
            let c = j.db();
            let known: Option<i64> = c
                .query_row(
                    "SELECT session FROM mcp_ancestry WHERE pid=?1 AND start=?2
                     ORDER BY at DESC, rowid DESC LIMIT 1",
                    params![agent.pid, agent.start],
                    |r| r.get(0),
                )
                .optional()
                .unwrap_or(None);
            match known {
                Some(id) => Some(id),
                None => from_pending_spool(c, root, agent).map_err(fail_internal)?,
            }
        };
        if let Some(session) = session
            && let Some(linked) = found(j.db(), session, "ancestry", at).map_err(fail_internal)?
        {
            return Ok(linked);
        }
    }
    // Rules 4 and 5 guess. In the host of a window they would give what a conversation that did not
    // call LEMON says to another one, or to a session of its own (docs/desktop.md section 6.8).
    if Shared::of_root(root).is_some_and(|shared| shared.called_only()) {
        return Err(fail(ErrorKind::Invalid, crate::plan::NOT_CALLED));
    }
    // They need the workspace of `cwd`.
    let workspace = j.open_workspace(&link.cwd)?;
    let (actor, _) = clients::identify(&link.client.name);
    let tree = journal::resolve(Path::new(&link.cwd)).tree;
    if let Some(only) = only_running(j.db(), &workspace.id, actor, at)?
        && let Some(linked) = found(j.db(), only, "only-running", at).map_err(fail_internal)?
    {
        return Ok(linked);
    }
    let session = j
        .transact(|c| store::unlinked_session(c, &workspace.id, &tree, at))
        .map_err(fail_internal)?;
    Ok(Linked {
        workspace: workspace.id,
        session,
        episode: None,
        how: "unlinked",
        actor: "other".to_owned(),
    })
}

/// The session of a called conversation. It is made when no hook of the conversation has told of it
/// yet. `None` for a conversation that did not call LEMON.
fn of_conversation(j: &mut Journal, named: &Conversation, at: i64) -> ApiResult<Option<Linked>> {
    j.transact(|c| {
        let session = match store::session_of(c, &named.agent, &named.id)? {
            Some(session) => session,
            None => match crate::app::store::called(c, &named.agent, &named.id)? {
                Some(called) => {
                    let tree = journal::resolve(Path::new(&called.cwd)).tree;
                    store::conversation_session(c, &called, &tree, at)?
                }
                None => return Ok(None),
            },
        };
        found(c, session, "session", at)
    })
    .map_err(journal::internal)
}

/// Rule 4: the session of `actor` that runs in the workspace, when it is the only one.
pub(super) fn only_running(
    c: &Connection,
    workspace: &str,
    actor: &str,
    at: i64,
) -> ApiResult<Option<i64>> {
    if actor == "other" {
        return Ok(None);
    }
    let mut stmt = c
        .prepare(
            "SELECT id FROM sessions WHERE workspace=?1 AND actor=?2
               AND state='running' AND updated>?3 ORDER BY id LIMIT 2",
        )
        .map_err(journal::internal)?;
    let running = stmt
        .query_map(params![workspace, actor, at - ENDED_AFTER], |r| r.get(0))
        .and_then(Iterator::collect::<rusqlite::Result<Vec<i64>>>)
        .map_err(journal::internal)?;
    Ok(match running[..] {
        [only] => Some(only),
        _ => None,
    })
}

fn by_call(j: &Journal, call: &str, at: i64) -> Option<Linked> {
    let session: Option<i64> = j
        .db()
        .query_row(
            "SELECT session FROM calls WHERE call=?1 ORDER BY event DESC LIMIT 1",
            [call],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    session.and_then(|id| found(j.db(), id, "tool-use-id", at).ok().flatten())
}

/// Links a call. Rule 2 waits up to `CALL_WAIT` for the hook or stream event that names the call
/// when `wait` is true. Nothing here holds the journal while it waits.
///
/// Rule 3 also sees the hook spool files that are on disk and not ingested yet (the host ingests
/// the spool every 250 ms, section 4.1): an agent's MCP server can call a few milliseconds after
/// the agent's first hooks wrote their files. The spool is ingested here first, in name order and
/// once per file as the tick does, so the session those files open exists and remembers their
/// ancestry before rules 3 to 5 look. Nothing waits: a call with no hook spool file falls to rule
/// 4 or 5 at once.
pub fn resolve(shared: &Shared, link: &Link, at: i64, wait: bool) -> ApiResult<Linked> {
    if let Some(session) = link.session
        && let Some(linked) =
            shared.with(|j| Ok(found(j.db(), session, "session", at).ok().flatten()))?
    {
        return Ok(linked);
    }
    if let Some(named) = &link.conversation {
        // The hooks of the conversation may have written their files a moment ago.
        shared.ingest_spool_files();
        let linked = shared.with(|j| of_conversation(j, named, at))?;
        return linked.ok_or_else(|| fail(ErrorKind::NotFound, crate::plan::NOT_CALLED));
    }
    if let Some(call) = link.tool_use_id.as_deref() {
        let started = Instant::now();
        loop {
            if let Some(linked) = shared.with(|j| Ok(by_call(j, call, at)))? {
                return Ok(linked);
            }
            if !wait || started.elapsed() >= CALL_WAIT {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    shared.ingest_spool_files();
    let root = shared.root().to_path_buf();
    shared.with(|j| resolve_rest(j, &root, link, at))
}

/// The same without waiting, for a journal already in hand (a spool document that was written
/// while no host ran). The spool pass that ingests it has ingested the files before it already.
pub fn resolve_now(j: &mut Journal, root: &Path, link: &Link, at: i64) -> ApiResult<Linked> {
    if let Some(named) = &link.conversation
        && let Some(linked) = of_conversation(j, named, at)?
    {
        return Ok(linked);
    }
    if let Some(call) = link.tool_use_id.as_deref()
        && let Some(linked) = by_call(j, call, at)
    {
        return Ok(linked);
    }
    resolve_rest(j, root, link, at)
}

/// The workspace of a working folder, registered when it is new.
pub fn workspace_of(shared: &Shared, cwd: &str) -> ApiResult<String> {
    if cwd.is_empty() || !Path::new(cwd).is_absolute() {
        return Err(fail(
            ErrorKind::Invalid,
            "The working folder must be absolute.",
        ));
    }
    shared.with(|j| j.open_workspace(cwd)).map(|w| w.id)
}
