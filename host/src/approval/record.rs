//! The `approvals` table (docs/extension.md section 8.1) and the `approval` events of the
//! timeline (section 22.2, `EventDetail` kind `approval`).
use crate::{coded::Coded, journal::LOCAL_HOST, steps::rules::Reply};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Component, PathBuf};

/// `Approval` of section 22.2.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub session: i64,
    pub episode: Option<i64>,
    pub workspace: String,
    pub host: String,
    pub tool: String,
    pub kind: String,
    pub tool_name: String,
    pub title: Coded,
    pub detail: Value,
    pub risk: Value,
    pub state: String,
    pub decision: Option<String>,
    pub reason: Option<String>,
    pub rule: Option<String>,
    pub requested: i64,
    pub decided: Option<i64>,
    pub decided_by: Option<String>,
    pub seq: i64,
}

pub const STATES: [&str; 5] = ["pending", "approved", "denied", "expired", "cancelled"];
pub const DECISIONS: [&str; 5] = ["allow", "allowSession", "allowAlways", "deny", "denyStop"];

pub const COLUMNS: &str = "id, session, episode, workspace, tool, kind, tool_name, title, detail, \
                           risk, state, decision, reason, rule, requested, decided, decided_by, seq";

pub fn approval_row(r: &Row<'_>) -> rusqlite::Result<Approval> {
    let title: String = r.get(7)?;
    let detail: String = r.get(8)?;
    let risk: String = r.get(9)?;
    Ok(Approval {
        id: r.get(0)?,
        session: r.get(1)?,
        episode: r.get(2)?,
        workspace: r.get(3)?,
        host: LOCAL_HOST.to_owned(),
        tool: r.get(4)?,
        kind: r.get(5)?,
        tool_name: r.get(6)?,
        title: serde_json::from_str(&title)
            .unwrap_or_else(|_| Coded::new("approval.title.unknown", json!({}), "A request")),
        detail: serde_json::from_str(&detail).unwrap_or_else(|_| json!({})),
        risk: serde_json::from_str(&risk).unwrap_or_else(|_| json!([])),
        state: r.get(10)?,
        decision: r.get(11)?,
        reason: r.get(12)?,
        rule: r.get(13)?,
        requested: r.get(14)?,
        decided: r.get(15)?,
        decided_by: r.get(16)?,
        seq: r.get(17)?,
    })
}

pub fn load(c: &Connection, id: &str) -> Result<Option<Approval>> {
    Ok(c.query_row(
        &format!("SELECT {COLUMNS} FROM approvals WHERE id=?1"),
        [id],
        approval_row,
    )
    .optional()?)
}

/// The internal link of an approval: the MCP link of a Claude Code call, or the JSON-RPC request
/// of a Codex server request (`{ "codex": { id, method, thread, turn } }`).
pub fn link_of(c: &Connection, id: &str) -> Result<Option<Value>> {
    let link: Option<Option<String>> = c
        .query_row("SELECT link FROM approvals WHERE id=?1", [id], |r| r.get(0))
        .optional()?;
    Ok(link
        .flatten()
        .and_then(|text| serde_json::from_str(&text).ok()))
}

/// What a new approval stores.
pub struct New<'a> {
    pub workspace: &'a str,
    pub session: i64,
    pub episode: Option<i64>,
    pub tool: &'a str,
    pub kind: &'a str,
    pub tool_name: &'a str,
    pub call: Option<&'a str>,
    pub link: &'a Value,
    pub title: &'a Coded,
    pub detail: &'a Value,
    pub at: i64,
}

pub fn new_id() -> String {
    format!("a-{}", &uuid::Uuid::new_v4().simple().to_string()[..16])
}

/// The next value of the journal's global sequence.
pub(crate) fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Gives the session of the approval `id` a new `seq`: a client that has the session open reads it
/// again when that grows, and shows or takes away the card.
fn session_moved(c: &Connection, id: &str) -> Result<()> {
    let session: Option<i64> =
        c.query_row("SELECT session FROM approvals WHERE id=?1", [id], |r| {
            r.get(0)
        })?;
    if let Some(session) = session {
        c.execute(
            "UPDATE sessions SET seq=?2 WHERE id=?1",
            params![session, next_seq(c)?],
        )?;
    }
    Ok(())
}

/// Something about the approval `id` changed that is not in its row: whoever reads what is new since
/// a `seq` reads it again.
pub(super) fn moved(c: &Connection, id: &str) -> Result<()> {
    c.execute(
        "UPDATE approvals SET seq=?2 WHERE id=?1",
        params![id, next_seq(c)?],
    )?;
    session_moved(c, id)
}

/// The event of the call that asked says whether it ran: nothing did before its request let it
/// through (section 4.12).
pub(super) fn call_moved(c: &Connection, id: &str) -> Result<()> {
    let of: Option<(Option<i64>, Option<String>)> = c
        .query_row(
            "SELECT session, call FROM approvals WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((Some(session), Some(call))) = of {
        crate::journal::request_moved(c, session, &call)?;
    }
    Ok(())
}

/// Stores a pending approval with the ID `id` and an empty risk list.
pub fn insert(c: &Connection, id: &str, new: &New<'_>) -> Result<()> {
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO approvals(id, workspace, session, episode, tool, kind, tool_name, call, link,
           title, detail, risk, state, decision, reason, rule, requested, decided, decided_by, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, '[]', 'pending', NULL, NULL, NULL,
           ?12, NULL, NULL, ?13)",
        params![
            id,
            new.workspace,
            new.session,
            new.episode,
            new.tool,
            new.kind,
            new.tool_name,
            new.call,
            new.link.to_string(),
            serde_json::to_string(new.title)?,
            new.detail.to_string(),
            new.at,
            seq
        ],
    )?;
    call_moved(c, id)?;
    session_moved(c, id)
}

pub fn set_risk(c: &Connection, id: &str, risk: &Value) -> Result<()> {
    c.execute(
        "UPDATE approvals SET risk=?2 WHERE id=?1",
        params![id, risk.to_string()],
    )?;
    Ok(())
}

/// The risk list of an approval, as the detectors made it.
pub(crate) fn signals_of(approval: &Approval) -> Vec<crate::risk::RiskSignal> {
    serde_json::from_value(approval.risk.clone()).unwrap_or_default()
}

/// A decision of a person or a rule.
pub struct Verdict<'a> {
    /// `approved` or `denied`.
    pub state: &'a str,
    pub decision: &'a str,
    pub reason: Option<&'a str>,
    pub rule: Option<&'a str>,
    /// `person` or `rule`.
    pub by: &'a str,
}

/// Decides a pending approval. Returns false when it was no longer pending.
pub fn decide(c: &Connection, id: &str, verdict: &Verdict<'_>, at: i64) -> Result<bool> {
    let seq = next_seq(c)?;
    let n = c.execute(
        "UPDATE approvals SET state=?2, decision=?3, reason=?4, rule=?5, decided=?6, decided_by=?7,
           seq=?8 WHERE id=?1 AND state='pending'",
        params![
            id,
            verdict.state,
            verdict.decision,
            verdict.reason,
            verdict.rule,
            at,
            verdict.by,
            seq
        ],
    )?;
    if n == 1 {
        call_moved(c, id)?;
        session_moved(c, id)?;
    }
    Ok(n == 1)
}

/// Ends a pending approval without a decision (`expired` or `cancelled`).
pub fn end(c: &Connection, id: &str, state: &str, at: i64) -> Result<bool> {
    let seq = next_seq(c)?;
    let n = c.execute(
        "UPDATE approvals SET state=?2, decided=?3, seq=?4 WHERE id=?1 AND state='pending'",
        params![id, state, at, seq],
    )?;
    if n == 1 {
        session_moved(c, id)?;
    }
    Ok(n == 1)
}

/// The pending approvals of one session.
pub fn pending_of(c: &Connection, session: i64) -> Result<Vec<Approval>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM approvals WHERE session=?1 AND state='pending' ORDER BY requested"
    ))?;
    let rows = stmt.query_map([session], approval_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Is the session paused (section 8.4: a paused session always asks)?
pub fn session_paused(c: &Connection, session: i64) -> Result<bool> {
    let row: Option<(String, Option<String>, bool)> = c
        .query_row(
            &format!(
                "SELECT state, process, {} FROM sessions WHERE id=?1",
                crate::journal::held("sessions.id")
            ),
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((state, process, held)) = row else {
        return Ok(false);
    };
    let process: Value = process
        .and_then(|p| serde_json::from_str(&p).ok())
        .unwrap_or(Value::Null);
    Ok(held
        || state == "paused"
        || process["paused"].as_bool() == Some(true)
        || matches!(process["state"].as_str(), Some("pausing" | "paused")))
}

/// The actor of a session.
pub fn session_actor(c: &Connection, session: i64) -> Result<Option<String>> {
    Ok(
        c.query_row("SELECT actor FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })
        .optional()?,
    )
}

/// The folder of a tree of the workspace `root`. The journal names a tree relative to the root
/// (`""` the root itself, `../wt` a worktree beside it, section 3.2).
pub(crate) fn tree_folder(root: &str, tree: &str) -> PathBuf {
    let root = PathBuf::from(root);
    if tree.is_empty() {
        return root;
    }
    let folder = root.join(tree);
    crate::journal::canonicalize(&folder).unwrap_or_else(|_| {
        // The folder is gone, a removed worktree: the same without a look at the disk.
        let mut plain = PathBuf::new();
        for part in folder.components() {
            match part {
                Component::ParentDir => {
                    plain.pop();
                }
                Component::CurDir => {}
                other => plain.push(other),
            }
        }
        plain
    })
}

/// The workspace, the folder of the tree and the working folder of a session: where its paths are
/// relative to.
pub fn session_place(
    c: &Connection,
    session: i64,
) -> Result<Option<(String, PathBuf, Option<String>)>> {
    Ok(c.query_row(
        "SELECT s.workspace, w.root, s.tree, s.process
         FROM sessions s JOIN workspaces w ON w.id=s.workspace WHERE s.id=?1",
        [session],
        |r| {
            let process: Option<String> = r.get(3)?;
            let cwd = process
                .and_then(|p| serde_json::from_str::<Value>(&p).ok())
                .and_then(|p| p["cwd"].as_str().map(str::to_owned));
            let (root, tree): (String, String) = (r.get(1)?, r.get(2)?);
            Ok((r.get(0)?, tree_folder(&root, &tree), cwd))
        },
    )
    .optional()?)
}

/// The newest episode of a session, if it has one.
pub fn current_episode(c: &Connection, session: i64) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1",
        [session],
        |r| r.get(0),
    )
    .optional()?)
}

/// What an `approval` event is about: an approval, or a question that ended without an answer.
pub struct Subject<'a> {
    pub workspace: &'a str,
    pub session: i64,
    pub episode: Option<i64>,
    pub id: &'a str,
    pub decision: Option<&'a str>,
    /// A question the person answered, and what they answered.
    pub reply: Option<(&'a str, Reply<'a>)>,
}

/// Adds an `approval` event of `approval` to the session's timeline.
pub fn event(
    c: &Connection,
    approval: &Approval,
    phase: &str,
    summary: &Coded,
    actor: &str,
    call: Option<&str>,
    at: i64,
) -> Result<i64> {
    let subject = Subject {
        workspace: &approval.workspace,
        session: approval.session,
        episode: approval.episode,
        id: &approval.id,
        decision: approval.decision.as_deref(),
        reply: None,
    };
    event_of(c, &subject, phase, summary, actor, call, at)
}

/// Adds an `approval` event to the timeline of the subject's session.
pub fn event_of(
    c: &Connection,
    subject: &Subject<'_>,
    phase: &str,
    summary: &Coded,
    actor: &str,
    call: Option<&str>,
    at: i64,
) -> Result<i64> {
    let seq = next_seq(c)?;
    let mut detail = json!({
        "kind": "approval",
        "approval": subject.id,
        "phase": phase,
        "decision": subject.decision,
    });
    if let Some((question, reply)) = &subject.reply {
        detail["question"] = json!(question);
        detail["answer"] = json!(reply.words());
        if matches!(reply, Reply::Secret) {
            detail["secret"] = json!(true);
        }
    }
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'approval', ?7, ?8, '[]', ?9, ?10, NULL, NULL)",
        params![
            seq,
            subject.workspace,
            subject.session,
            subject.episode,
            at,
            actor,
            summary.text.chars().take(200).collect::<String>(),
            serde_json::to_string(summary)?,
            detail.to_string(),
            call,
        ],
    )?;
    Ok(seq)
}

/// The call ID an approval was stored with.
pub fn call_of(c: &Connection, id: &str) -> Result<Option<String>> {
    Ok(
        c.query_row("SELECT call FROM approvals WHERE id=?1", [id], |r| r.get(0))
            .optional()?
            .flatten(),
    )
}

/// Approvals of a workspace, newest first, at most 500.
pub fn list(c: &Connection, workspace: Option<&str>, state: Option<&str>) -> Result<Vec<Approval>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM approvals
         WHERE (?1 IS NULL OR workspace=?1) AND (?2 IS NULL OR state=?2)
         ORDER BY requested DESC, seq DESC LIMIT 500"
    ))?;
    let rows = stmt.query_map(params![workspace, state], approval_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
