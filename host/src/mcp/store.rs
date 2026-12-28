//! What an MCP call writes into the journal, in SQL: the journal's own row helpers are private to
//! `journal`, so this module writes the rows of docs/extension.md sections 3.1, 9.1 and 10 itself,
//! through the journal's connection and in the journal's transactions.
use crate::{app::store::Called, flow::live::day_of, journal::Journal};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

/// The title of the session that holds the calls no session could be found for (section 10.5).
pub const UNLINKED_TITLE: &str = "Unlinked MCP calls";

/// The next value of the global sequence (section 3.1).
pub fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// The newest episode of `session` that started at or before `at`.
pub fn episode_at(c: &Connection, session: i64, at: i64) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM episodes WHERE session=?1 AND started<=?2 ORDER BY started DESC, id DESC LIMIT 1",
        params![session, at],
        |r| r.get(0),
    )
    .optional()?)
}

/// The day's `other` session titled `Unlinked MCP calls` of a tree, created when it is missing.
pub fn unlinked_session(c: &Connection, workspace: &str, tree: &str, at: i64) -> Result<i64> {
    let (from, to) = day_of(c, at);
    let found: Option<i64> = c
        .query_row(
            "SELECT id FROM sessions WHERE workspace=?1 AND actor='other' AND title=?2
               AND started>=?3 AND started<?4 AND tree=?5 ORDER BY id DESC LIMIT 1",
            params![workspace, UNLINKED_TITLE, from, to, tree],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = found {
        return Ok(id);
    }
    let number: i64 = c.query_row(
        "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
        [workspace],
        |r| r.get(0),
    )?;
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, day, seq)
         VALUES (?1, 'other', 'mcp', NULL, ?2, ?3, 1, NULL, ?4, NULL, 'running', ?5, ?5, NULL,
           0, 0, 0, 0, '[]', 0, 'ingest', NULL, ?6, ?7)",
        params![
            workspace,
            number,
            UNLINKED_TITLE,
            tree,
            at,
            at.div_euclid(86_400_000),
            seq
        ],
    )?;
    let id = c.last_insert_rowid();
    channel(c, id, seq)?;
    Ok(id)
}

/// The session of an agent's own conversation (section 3.3).
pub fn session_of(c: &Connection, agent: &str, conversation: &str) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM sessions WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
        [agent, conversation],
        |r| r.get(0),
    )
    .optional()?)
}

/// The session of a called conversation that no hook has told of yet, as its first hook would make
/// it: that one finds it by the agent's ID and goes on with it.
pub fn conversation_session(c: &Connection, called: &Called, tree: &str, at: i64) -> Result<i64> {
    let number: i64 = c.query_row(
        "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
        [&called.workspace],
        |r| r.get(0),
    )?;
    let seq = next_seq(c)?;
    let title: String = called.conversation.chars().take(8).collect();
    c.execute(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, day, seq)
         VALUES (?1, ?2, ?2, ?3, ?4, ?5, 0, NULL, ?6, NULL, 'running', ?7, ?7, NULL,
           0, 0, 0, 0, '[]', 0, 'hook', 'observed', ?8, ?9)",
        params![
            called.workspace,
            called.agent,
            called.conversation,
            number,
            format!("Session {title}"),
            tree,
            at,
            at.div_euclid(86_400_000),
            seq
        ],
    )?;
    let id = c.last_insert_rowid();
    channel(c, id, seq)?;
    Ok(id)
}

/// Notes that the MCP channel reported a session (section 3.3).
pub fn channel(c: &Connection, session: i64, seq: i64) -> Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq) VALUES (?1, 'mcp', ?2)",
        params![session, seq],
    )?;
    Ok(())
}

/// Gives a session the `seq` of this change, so that clients reading by `seq` see it.
pub fn touch(c: &Connection, session: i64, at: i64) -> Result<i64> {
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE sessions SET updated=MAX(updated, ?2), seq=?3 WHERE id=?1",
        params![session, at, seq],
    )?;
    Ok(seq)
}

/// One plan item as a step and `sessions.plan` keep it.
fn plan_items(arguments: &Value) -> Vec<Value> {
    arguments
        .get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    json!({
                        "text": item["text"],
                        "status": item.get("status").cloned().unwrap_or_else(|| json!("pending")),
                        "source": "report_step"
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// What a `report_step` call stored.
pub struct Reported {
    /// The step's ID.
    pub step: i64,
    /// Set when the call named items the plan does not hold: their texts, and those of the items
    /// it holds, so that the agent can name them as the plan does.
    pub missed: Option<Missed>,
}

/// The items a status update named that match no item of the session's plan.
#[derive(Debug, PartialEq, Eq)]
pub struct Missed {
    pub not_found: Vec<String>,
    pub plan: Vec<String>,
}

fn texts(items: &[Value]) -> Vec<String> {
    items
        .iter()
        .filter_map(|item| item["text"].as_str().map(str::to_owned))
        .collect()
}

/// How long before its report a transcript can have told of a call: the agent may have asked for an
/// approval first.
const TOLD_BEFORE: i64 = 10 * 60_000;

/// The step a transcript told of this very call. The hook of the session's first `report_step` has
/// the transcript read before the call reaches this server, and only from its first report on are
/// the transcript's copies left out (`steps::store::mcp_ran`).
fn told_by_transcript(
    c: &Connection,
    session: i64,
    at: i64,
    (kind, text, items): (&str, &str, &[Value]),
) -> Result<Option<i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT s.id, s.items FROM steps s
         JOIN session_channels k ON k.session=s.session AND k.channel='mcp'
         WHERE s.session=?1 AND s.source='report_step' AND s.kind=?2 AND s.text=?3
           AND s.seq<k.first_seq AND s.at BETWEEN ?4 AND ?5 ORDER BY s.id",
    )?;
    let mut rows = stmt.query(params![session, kind, text, at - TOLD_BEFORE, at])?;
    while let Some(row) = rows.next()? {
        let told: Vec<Value> = serde_json::from_str(&row.get::<_, String>(1)?)?;
        if told == items {
            return Ok(Some(row.get(0)?));
        }
    }
    Ok(None)
}

/// Stores the step of a `report_step` call: provenance `claim`, source `report_step`, `kindBy`
/// `agent` (section 9.1). A newer plan supersedes the session's older `report_step` plan, and the
/// session's `plan` follows (the items of the newest plan, with status updates applied in time
/// order).
pub fn add_step(
    c: &Connection,
    workspace: &str,
    session: i64,
    episode: Option<i64>,
    at: i64,
    arguments: &Value,
) -> Result<Reported> {
    let kind = arguments["kind"].as_str().unwrap_or("progress");
    let text = arguments["text"].as_str().unwrap_or("");
    let items = plan_items(arguments);
    let status = arguments.get("status").and_then(Value::as_str);
    let id = match told_by_transcript(c, session, at, (kind, text, &items))? {
        Some(told) => told,
        None => insert_step(
            c,
            (workspace, session, episode),
            at,
            (kind, text, status),
            &items,
        )?,
    };
    let mut missed = None;
    if !items.is_empty() {
        let plan: String =
            c.query_row("SELECT plan FROM sessions WHERE id=?1", [session], |r| {
                r.get(0)
            })?;
        let mut current: Vec<Value> = serde_json::from_str(&plan).unwrap_or_default();
        if kind == "plan" {
            current = items;
        } else {
            // A status update names an item by its text, compared as the session's plan does.
            let key = |item: &Value| crate::steps::plan::key(item["text"].as_str().unwrap_or(""));
            let mut unknown = Vec::new();
            for item in items {
                match current.iter_mut().find(|old| key(old) == key(&item)) {
                    Some(old) => old["status"] = item["status"].clone(),
                    None => unknown.push(item),
                }
            }
            if !unknown.is_empty() {
                missed = Some(Missed {
                    not_found: texts(&unknown),
                    plan: texts(&current),
                });
            }
        }
        c.execute(
            "UPDATE sessions SET plan=?2 WHERE id=?1",
            params![session, serde_json::to_string(&current)?],
        )?;
    }
    touch(c, session, at)?;
    Ok(Reported { step: id, missed })
}

/// Stores the call as a new step. Returns its ID.
fn insert_step(
    c: &Connection,
    (workspace, session, episode): (&str, i64, Option<i64>),
    at: i64,
    (kind, text, status): (&str, &str, Option<&str>),
    items: &[Value],
) -> Result<i64> {
    let supersedes: Option<i64> = if kind == "plan" {
        c.query_row(
            "SELECT id FROM steps WHERE session=?1 AND kind='plan' AND source='report_step'
             ORDER BY id DESC LIMIT 1",
            [session],
            |r| r.get(0),
        )
        .optional()?
    } else {
        None
    };
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO steps(workspace, session, episode, at, kind, text, text_code, provenance,
           source, kind_by, status, items, events, supersedes, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, 'claim', 'report_step', 'agent', ?7, ?8, '[]', ?9, ?10)",
        params![
            workspace,
            session,
            episode,
            at,
            kind,
            text,
            status,
            serde_json::to_string(items)?,
            supersedes,
            seq
        ],
    )?;
    Ok(c.last_insert_rowid())
}

/// Cuts a line to `max` characters with an ellipsis, the way event summaries are cut.
pub fn line(text: &str, max: usize) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        flat
    } else {
        let mut cut: String = flat.chars().take(max.saturating_sub(1)).collect();
        cut.push('…');
        cut
    }
}

/// Whether a decision or assumption of the workspace that is still current has this key and value
/// (section 4.9). Returns its ID.
pub fn duplicate(c: &Connection, workspace: &str, key: &str, value: &str) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM decisions WHERE workspace=?1 AND key=?2 AND value=?3
           AND status IN ('assumption', 'confirmed', 'decided') ORDER BY id DESC LIMIT 1",
        params![workspace, key, value],
        |r| r.get(0),
    )
    .optional()?)
}

/// Stores an assumption of an agent and its `decision` event (section 4.9): the decision has
/// status `assumption`, the session's actor, its session and episode.
#[allow(clippy::too_many_arguments)]
pub fn add_assumption(
    c: &Connection,
    workspace: &str,
    session: i64,
    episode: Option<i64>,
    actor: &str,
    at: i64,
    arguments: &Value,
    how: &str,
) -> Result<i64> {
    let key = arguments["key"].as_str().unwrap_or("");
    let value = arguments["value"].as_str().unwrap_or("");
    let why = arguments
        .get("why")
        .and_then(Value::as_str)
        .filter(|why| !why.is_empty());
    let paths = arguments.get("paths").cloned().unwrap_or_else(|| json!([]));
    let number: i64 = c.query_row(
        "UPDATE workspaces SET next_decision=next_decision+1 WHERE id=?1 RETURNING next_decision-1",
        [workspace],
        |r| r.get(0),
    )?;
    let decision_seq = next_seq(c)?;
    c.execute(
        "INSERT INTO decisions(number, workspace, key, value, status, actor, session, episode,
           event, rationale, paths, supersedes, replaced_by, created, confirmed, seq)
         VALUES (?1, ?2, ?3, ?4, 'assumption', ?5, ?6, ?7, NULL, ?8, ?9, NULL, NULL, ?10, NULL, ?11)",
        params![
            number,
            workspace,
            key,
            value,
            actor,
            session,
            episode,
            why,
            serde_json::to_string(&paths)?,
            at,
            decision_seq
        ],
    )?;
    let decision = c.last_insert_rowid();
    let event = next_seq(c)?;
    let mut detail = json!({"kind": "decision", "decision": decision, "action": "created"});
    if how == "only-running" {
        detail["linked"] = json!("only-running");
    }
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'decision', ?7, NULL, ?8, ?9, NULL, NULL, NULL)",
        params![
            event,
            workspace,
            session,
            episode,
            at,
            actor,
            line(&format!("Assumed: {key}"), 140),
            serde_json::to_string(&paths)?,
            serde_json::to_string(&detail)?
        ],
    )?;
    c.execute(
        "UPDATE decisions SET event=?2 WHERE id=?1",
        params![decision, event],
    )?;
    touch(c, session, at)?;
    Ok(decision)
}

/// Runs `body` on the journal in one transaction.
pub fn write<R>(j: &mut Journal, body: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
    j.transact(body)
}
