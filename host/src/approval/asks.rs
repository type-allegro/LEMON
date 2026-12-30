//! What a permission hook asked (docs/desktop.md chapter 7), beside the approval it became.
//!
//! The approval is the engine's: it holds what is asked, the decision and the place in the timeline.
//! A row here holds what only the app needs: whose question it is, where it is asked now, how it
//! ended in the words of the card, and the key by which the agent's own record finds it again.
use super::{hooks, record, same, waits};
use crate::{
    api::{ApiError, ErrorKind, refuse},
    app::model::{RequestBy, RequestEnd, RequestHow, RequestKind, Where, agent_name},
    coded::Coded,
    mcp::link::Proc,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::path::PathBuf;

/// The rows of this module, created with the journal's own tables (`journal/schema.rs`).
///
/// `n` is the order the requests came in, `key` the same for every form of one call (`same.rs`), and
/// `call` the agent's ID of the call once its record told of it, or the process that was seen to run
/// it. `moved` is when the request went to the terminal, `said` the sentence of its end. `handed` is 0
/// for a plan of `set_plan` until the call that asked got the end of its request, or a later call was
/// told of it (section 8.5). A store from before does not say it, so its requests have 1.
pub(crate) const TABLES: &str = "
CREATE TABLE IF NOT EXISTS asks(
  n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session INTEGER NOT NULL,
  agent TEXT NOT NULL, conversation TEXT NOT NULL, kind TEXT NOT NULL, subagent TEXT, child TEXT,
  plan TEXT, body TEXT NOT NULL, key TEXT NOT NULL, place TEXT NOT NULL, pid INTEGER,
  start INTEGER, at INTEGER NOT NULL, moved INTEGER, call TEXT, answers TEXT,
  ended INTEGER, how TEXT, ended_by TEXT, said TEXT, handed INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS asks_session ON asks(session, key);
CREATE INDEX IF NOT EXISTS asks_terminal ON asks(agent) WHERE ended IS NULL AND place='terminal';
-- The window reads its requests after every change, whatever the journal holds (section 16.2).
CREATE INDEX IF NOT EXISTS approvals_decided ON approvals(decided);
CREATE INDEX IF NOT EXISTS questions_state ON questions(state, asked);
CREATE INDEX IF NOT EXISTS questions_answered ON questions(answered);
-- `at>=0` is true for every event. A statement has to say it too to get this index, so it draws none
-- of the engine's own away from the index of the episode.
CREATE INDEX IF NOT EXISTS events_message ON events(session, at) WHERE kind='message' AND at>=0;
-- What a question has that an agent asked while it goes on working (`question::aside`). `request` is
-- the ID of the first question of its `call`, `over` when the turn that asked ended, `told` when it was
-- answered and `by` where. `given`, `change` and `sent` are the answer of the window, its command and
-- its time, stored before the agent gets it. `sending` is 1 until the agent said whether it took it.
-- `title` is the question as the agent wrote it, where LEMON had to give it other words.
CREATE TABLE IF NOT EXISTS asides(
  id TEXT PRIMARY KEY, request TEXT NOT NULL, session INTEGER NOT NULL, call TEXT NOT NULL,
  place INTEGER NOT NULL, over INTEGER, told INTEGER, by TEXT, given TEXT, change TEXT,
  sent INTEGER, sending INTEGER NOT NULL DEFAULT 0, title TEXT,
  UNIQUE(session, call, place)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS asides_request ON asides(request, place);
-- The permission modes Claude Code suggested with a request, a list in its order, and the one that went
-- with the allow (docs/inside.md section 10). A request without a mode has no row.
CREATE TABLE IF NOT EXISTS ask_modes(
  approval TEXT PRIMARY KEY, modes TEXT NOT NULL, chosen TEXT) WITHOUT ROWID;
";

/// A call as the agent's own record names it.
#[derive(Debug, Clone, Copy)]
pub struct Told<'a> {
    pub session: i64,
    /// The subagent that calls, `None` for the main conversation: they share the session.
    pub child: Option<&'a str>,
    pub call: &'a str,
    pub tool: &'a str,
    pub input: &'a Value,
}

/// What the record told of a call that may have been asked about (section 7.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seen {
    /// It runs: whoever was asked allowed it.
    Started,
    /// It was refused where the agent asked.
    Refused,
    /// The person stopped the turn.
    Stopped,
}

/// A request of a called conversation.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Ask {
    /// The ID of its approval.
    pub id: String,
    pub session: i64,
    pub agent: String,
    pub conversation: String,
    /// `Tool`, `Question` or `Plan`.
    pub kind: RequestKind,
    /// The kind of the subagent that asks, and its ID (section 7.10).
    pub subagent: Option<String>,
    pub child: Option<String>,
    /// The proposed plan this is about.
    pub plan: Option<String>,
    /// The questions as the agent sent them, or the text of the plan.
    pub body: Value,
    /// `same::key` of the call; empty for a plan of `set_plan`, which no record tells of.
    pub key: String,
    pub place: Where,
    /// The agent's own process.
    pub process: Option<Proc>,
    /// When the hook began that asked.
    pub at: i64,
    pub moved: Option<i64>,
    /// The person's answers by the text of their questions.
    pub answers: Option<Value>,
    /// The permission mode that went with the allow.
    pub mode: Option<String>,
    pub ended: Option<RequestEnd>,
}

const COLUMNS: &str =
    "id, session, agent, conversation, kind, subagent, child, plan, body, key, place,
  pid, start, at, moved, ended, how, ended_by, said, answers,
  (SELECT chosen FROM ask_modes WHERE approval=asks.id)";

/// The word a value of the wire has, as a column keeps it.
fn word(value: &impl serde::Serialize) -> Result<String> {
    Ok(serde_json::to_value(value)?
        .as_str()
        .unwrap_or_default()
        .to_owned())
}

fn read<T: DeserializeOwned>(word: Option<String>) -> Option<T> {
    serde_json::from_value(Value::String(word?)).ok()
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<Ask> {
    let kind: String = r.get(4)?;
    let body: String = r.get(8)?;
    let ended = match r.get::<_, Option<i64>>(15)? {
        Some(at) => Some(RequestEnd {
            at,
            how: read(r.get(16)?).unwrap_or(RequestHow::Gone),
            by: read(r.get(17)?).unwrap_or(RequestBy::Agent),
            text: r
                .get::<_, Option<String>>(18)?
                .and_then(|said| serde_json::from_str(&said).ok())
                .unwrap_or_else(ended_session),
        }),
        None => None,
    };
    Ok(Ask {
        id: r.get(0)?,
        session: r.get(1)?,
        agent: r.get(2)?,
        conversation: r.get(3)?,
        kind: match kind.as_str() {
            "question" => RequestKind::Question,
            "plan" => RequestKind::Plan,
            _ => RequestKind::Tool,
        },
        subagent: r.get(5)?,
        child: r.get(6)?,
        plan: r.get(7)?,
        body: serde_json::from_str(&body).unwrap_or(Value::Null),
        key: r.get(9)?,
        place: read(r.get(10)?).unwrap_or(Where::Terminal),
        process: r
            .get::<_, Option<i64>>(11)?
            .zip(r.get::<_, Option<i64>>(12)?)
            .map(|(pid, start)| Proc { pid, start }),
        at: r.get(13)?,
        moved: r.get(14)?,
        answers: r
            .get::<_, Option<String>>(19)?
            .and_then(|answers| serde_json::from_str(&answers).ok()),
        mode: r.get(20)?,
        ended,
    })
}

/// The request beside the approval `id`, `None` for one that no called conversation asked.
pub(crate) fn of(c: &Connection, id: &str) -> Result<Option<Ask>> {
    Ok(
        c.prepare_cached(&format!("SELECT {COLUMNS} FROM asks WHERE id=?1"))?
            .query_row([id], from_row)
            .optional()?,
    )
}

pub(super) fn insert(c: &Connection, ask: &Ask) -> Result<()> {
    c.prepare_cached(
        "INSERT INTO asks(id, session, agent, conversation, kind, subagent, child, plan, body, key,
           place, pid, start, at, handed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?10<>'')",
    )?
    .execute(params![
        ask.id,
        ask.session,
        ask.agent,
        ask.conversation,
        word(&ask.kind)?,
        ask.subagent,
        ask.child,
        ask.plan,
        ask.body.to_string(),
        ask.key,
        word(&ask.place)?,
        ask.process.map(|p| p.pid),
        ask.process.map(|p| p.start),
        ask.at,
    ])?;
    Ok(())
}

/// Keeps what the person answered, for the hook that waits.
pub(super) fn answered(c: &Connection, id: &str, answers: &Value) -> Result<()> {
    c.prepare_cached("UPDATE asks SET answers=?2 WHERE id=?1")?
        .execute(params![id, answers.to_string()])?;
    Ok(())
}

/// The permission modes that Claude Code suggested with the request `id`, in its order.
pub(crate) fn modes(c: &Connection, id: &str) -> Result<Vec<String>> {
    let modes: Option<String> = c
        .prepare_cached("SELECT modes FROM ask_modes WHERE approval=?1")?
        .query_row([id], |r| r.get(0))
        .optional()?;
    Ok(modes.map_or_else(Vec::new, |modes| {
        serde_json::from_str(&modes).unwrap_or_default()
    }))
}

pub(super) fn keep_modes(c: &Connection, id: &str, modes: &[&str]) -> Result<()> {
    if !modes.is_empty() {
        c.prepare_cached("INSERT INTO ask_modes(approval, modes) VALUES (?1, ?2)")?
            .execute(params![id, serde_json::to_string(modes)?])?;
    }
    Ok(())
}

/// Nobody in the window can answer it from now on: the agent asks where it always does, and the
/// request stays in the list without buttons (section 7.6). False when it was there already or has
/// ended.
pub(super) fn to_terminal(c: &Connection, id: &str, at: i64) -> Result<bool> {
    let moved = c
        .prepare_cached(
            "UPDATE asks SET place='terminal', moved=?2
             WHERE id=?1 AND ended IS NULL AND place<>'terminal'",
        )?
        .execute(params![id, at])?
        > 0;
    if moved {
        record::moved(c, id)?;
    }
    Ok(moved)
}

/// The hook of `ask`, whose host went away, waits at this one: the window can answer it again.
pub(super) fn to_window(c: &Connection, ask: &Ask) -> Result<()> {
    c.prepare_cached("UPDATE asks SET place=?2, moved=NULL WHERE id=?1 AND ended IS NULL")?
        .execute(params![ask.id, word(&place_of(&ask.agent))?])?;
    record::moved(c, &ask.id)
}

/// Where a hook of `agent` asks while it waits. Codex asks in its terminal only after it.
pub(super) fn place_of(agent: &str) -> Where {
    match agent {
        "codex" => Where::Window,
        _ => Where::Both,
    }
}

/// Whether the request is of a hook that went to the terminal without an answer.
pub(super) fn is_away(c: &Connection, id: &str) -> Result<bool> {
    Ok(
        c.prepare_cached("SELECT 1 FROM asks WHERE id=?1 AND ended IS NULL AND place='terminal'")?
            .exists([id])?,
    )
}

/// The host that held these hooks is gone, and every one of them with it (section 7.11). The MCP
/// server that asked about a plan stays, and asks the next host. `began` is when this host started:
/// what it stored since then is its own, also when the hook began before, and so is a request whose
/// hook has found this host already.
pub(super) fn left_by_host(c: &Connection, began: i64, at: i64) -> Result<()> {
    let ids: Vec<String> = c
        .prepare(
            "SELECT k.id FROM asks k JOIN approvals a ON a.id=k.id
             WHERE k.ended IS NULL AND k.place<>'terminal' AND k.key<>'' AND a.requested<?1",
        )?
        .query_map([began], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let waits = waits::of_db(c);
    for id in ids {
        if !waits.as_ref().is_some_and(|waits| waits.came_back(&id)) {
            to_terminal(c, &id, at)?;
        }
    }
    Ok(())
}

/// Codex commands that are asked about in the terminal, the oldest first (section 7.8).
pub(super) fn in_terminal_of_codex(c: &Connection) -> Result<Vec<Ask>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM asks
         WHERE ended IS NULL AND place='terminal' AND agent='codex' ORDER BY n"
    ))?;
    let rows = stmt.query_map([], from_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Whether the call of a request was found already, by its ID or its process.
pub(super) fn is_told(c: &Connection, session: i64, call: &str) -> Result<bool> {
    Ok(
        c.prepare_cached("SELECT 1 FROM asks WHERE session=?1 AND call=?2")?
            .exists(params![session, call])?,
    )
}

// ---------------------------------------------------------------------------- how it ended

fn ended_session() -> Coded {
    crate::coded!("ask.ended.session", json!({}), "The conversation ended")
}

/// How a request ended, as its closed card says it (section 7.8).
pub(crate) fn said(kind: RequestKind, agent: &str, how: RequestHow, by: RequestBy) -> Coded {
    let there = agent_name(agent);
    match (how, by) {
        (RequestHow::Allowed, RequestBy::Rule) => {
            crate::coded!("ask.ended.rule", json!({}), "Allowed by a rule")
        }
        (RequestHow::Allowed, RequestBy::Terminal) => crate::coded!(
            "ask.ended.allowedThere",
            json!({ "agent": there }),
            format!("Allowed in {there}")
        ),
        (RequestHow::Allowed, _) if kind == RequestKind::Plan => {
            crate::coded!("ask.ended.started", json!({}), "Started")
        }
        (RequestHow::Allowed, _) if kind == RequestKind::Apply => {
            crate::coded!("ask.ended.applied", json!({}), "Applied")
        }
        (RequestHow::Allowed, _) => crate::coded!("ask.ended.allowed", json!({}), "Allowed"),
        (RequestHow::Denied, RequestBy::Terminal) => crate::coded!(
            "ask.ended.deniedThere",
            json!({ "agent": there }),
            format!("Denied in {there}")
        ),
        (RequestHow::Denied, _) if kind == RequestKind::Plan => {
            crate::coded!("ask.ended.sentBack", json!({}), "Changes asked for")
        }
        (RequestHow::Denied, _) if kind == RequestKind::Apply => {
            crate::coded!("ask.ended.discarded", json!({}), "Not applied")
        }
        (RequestHow::Denied, _) => crate::coded!("ask.ended.denied", json!({}), "Denied"),
        (RequestHow::Answered, RequestBy::Terminal) => crate::coded!(
            "ask.ended.answeredThere",
            json!({ "agent": there }),
            format!("Answered in {there}")
        ),
        (RequestHow::Answered, _) => crate::coded!("ask.ended.answered", json!({}), "Answered"),
        (RequestHow::Stopped, _) => crate::coded!("ask.ended.stopped", json!({}), "Stopped"),
        (RequestHow::Gone, _) => ended_session(),
    }
}

/// How a request ended for which the engine knows no more than `why`.
pub(crate) fn said_of(why: waits::Why) -> (RequestHow, RequestBy, Option<Coded>) {
    match why {
        waits::Why::Withdrawn => (RequestHow::Stopped, RequestBy::Agent, None),
        waits::Why::Turn => (
            RequestHow::Stopped,
            RequestBy::Agent,
            Some(crate::coded!(
                "ask.ended.turn",
                json!({}),
                "The agent finished first"
            )),
        ),
        waits::Why::Elsewhere => (RequestHow::Answered, RequestBy::Terminal, None),
        waits::Why::Session | waits::Why::Call => (RequestHow::Gone, RequestBy::Agent, None),
    }
}

/// Writes down how `ask` ended. The approval is ended by the caller.
pub(super) fn close(
    c: &Connection,
    ask: &Ask,
    how: RequestHow,
    by: RequestBy,
    text: Option<Coded>,
    at: i64,
) -> Result<()> {
    let text = text.unwrap_or_else(|| said(ask.kind, &ask.agent, how, by));
    c.prepare_cached(
        "UPDATE asks SET ended=?2, how=?3, ended_by=?4, said=?5 WHERE id=?1 AND ended IS NULL",
    )?
    .execute(params![
        ask.id,
        at,
        word(&how)?,
        word(&by)?,
        serde_json::to_string(&text)?
    ])?;
    if let Some(plan) = &ask.plan
        && matches!(how, RequestHow::Allowed | RequestHow::Denied)
    {
        crate::plan::store::answered(c, plan, how == RequestHow::Allowed, at)?;
    }
    Ok(())
}

/// The person answered `ask` in the window, with a permission `mode` or without one. Returns what the
/// timeline says of a question, of a plan and of an allow with a mode; the engine says it of a tool.
pub(super) fn decided(
    c: &Connection,
    ask: &Ask,
    denied: bool,
    answers: Option<&Value>,
    mode: Option<&str>,
    approval: &record::Approval,
    at: i64,
) -> Result<Option<Coded>> {
    let how = match (denied, ask.kind) {
        (true, _) => RequestHow::Denied,
        (false, RequestKind::Question) => RequestHow::Answered,
        (false, _) => RequestHow::Allowed,
    };
    if let Some(answers) = answers {
        answered(c, &ask.id, answers)?;
    }
    let mut text = said(ask.kind, &ask.agent, how, RequestBy::Window);
    if let Some(mode) = mode {
        c.prepare_cached("UPDATE ask_modes SET chosen=?2 WHERE approval=?1")?
            .execute([&ask.id, mode])?;
        text = with_mode(&text, mode);
    }
    let of_mode = mode.map(|_| text.clone());
    close(c, ask, how, RequestBy::Window, of_mode, at)?;
    if ask.kind == RequestKind::Tool && mode.is_none() {
        return Ok(None);
    }
    Ok(Some(event_of(&text, &approval.title)))
}

fn with_mode(how: &Coded, mode: &str) -> Coded {
    crate::coded!(
        "ask.ended.withMode",
        json!({ "how": how, "mode": mode }),
        format!("{}, permission mode {mode}", how.text)
    )
}

fn event_of(how: &Coded, title: &Coded) -> Coded {
    crate::coded!(
        "ask.event.ended",
        json!({ "how": how, "title": title }),
        format!("{}: {}", how.text, title.text)
    )
}

/// The engine ended the approval `id` without an answer (`waits::end_approval`).
pub(super) fn ended_unanswered(c: &Connection, id: &str, why: waits::Why, at: i64) -> Result<()> {
    if let Some(ask) = of(c, id)?.filter(|ask| ask.ended.is_none()) {
        let (how, by, text) = said_of(why);
        close(c, &ask, how, by, text, at)?;
    }
    Ok(())
}

/// How the request of a plan ends that changed before the person answered.
const PLAN_CHANGED: &str = "ask.ended.planChanged";

/// The plan `plan` of `set_plan` is not any more what a request asked about (section 8.2): the request
/// ends, and the call that waits for it hears why (`plan_changed`). `ExitPlanMode` asks about the
/// text of its own plan, so its request stays.
pub(crate) fn plan_moved(c: &Connection, plan: &str, at: i64) -> Result<()> {
    let open: Vec<Ask> = c
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM asks WHERE plan=?1 AND key='' AND ended IS NULL ORDER BY n"
        ))?
        .query_map([plan], from_row)?
        .collect::<rusqlite::Result<_>>()?;
    for ask in &open {
        let text = crate::coded!("ask.ended.planChanged", json!({}), "The plan changed");
        close(c, ask, RequestHow::Gone, RequestBy::Agent, Some(text), at)?;
        waits::end_approval(c, &ask.id, waits::Why::Withdrawn, at)?;
    }
    if let Some(waits) = waits::of_db(c).filter(|_| !open.is_empty()) {
        waits.changed();
    }
    Ok(())
}

/// What the call that waits for `ask` hears when the plan changed before the person answered, `None`
/// for every other end.
pub(super) fn plan_changed(ask: &Ask) -> Option<&'static str> {
    let end = ask.ended.as_ref()?;
    (end.text.code == PLAN_CHANGED).then_some(crate::plan::tell::CHANGED)
}

/// The person's answer to a plan of `set_plan` that no call got: its client gives a call up sooner
/// than a person may answer, or the call ended in the moment of the answer (section 8.5).
pub(crate) struct Late {
    pub id: String,
    /// The place of the request among all of them.
    pub n: i64,
    pub plan: String,
    /// The number of the answer in the store's one row of numbers (docs/extension.md section 3.1): what
    /// has a higher one came later, whatever the clock said.
    pub seq: i64,
    pub at: i64,
    pub started: bool,
    /// Whether this plan was asked about once more since.
    pub again: bool,
    /// What the call would have heard, and the person's own words in it.
    pub message: String,
    pub words: String,
}

/// These answers in `session`, the oldest first. One whose call waits in this moment goes to that call.
pub(crate) fn not_handed_over(c: &Connection, session: i64) -> Result<Vec<Late>> {
    let answered: Vec<(Ask, i64)> = c
        .prepare_cached(&format!(
            "SELECT {COLUMNS}, n FROM asks
             WHERE session=?1 AND key='' AND handed=0 AND ended_by='window' ORDER BY n"
        ))?
        .query_map([session], |r| Ok((from_row(r)?, r.get(21)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let waits = waits::of_db(c);
    let mut late = Vec::new();
    for (ask, n) in answered {
        let (Some(plan), Some(end)) = (&ask.plan, &ask.ended) else {
            continue;
        };
        if waits.as_ref().is_some_and(|waits| waits.is_held(&ask.id)) {
            continue;
        }
        let Some(approval) = record::load(c, &ask.id)? else {
            continue;
        };
        let told = hooks::told(&approval, &ask).unwrap_or_default();
        let again = c
            .prepare_cached("SELECT 1 FROM asks WHERE plan=?1 AND key='' AND n>?2")?
            .exists(params![plan, n])?;
        late.push(Late {
            id: ask.id.clone(),
            n,
            plan: plan.clone(),
            seq: approval.seq,
            at: end.at,
            started: end.how == RequestHow::Allowed,
            again,
            message: told["message"].as_str().unwrap_or_default().to_owned(),
            words: approval.reason.unwrap_or_default(),
        });
    }
    Ok(late)
}

/// The agent got how the request `id` ended: nothing tells it again.
pub(crate) fn handed_over(c: &Connection, id: &str) -> Result<()> {
    c.prepare_cached("UPDATE asks SET handed=1 WHERE id=?1")?
        .execute([id])?;
    Ok(())
}

/// The person stopped the turn where the agent runs. The approval is ended by the caller.
pub(super) fn stopped_there(c: &Connection, ask: &Ask, at: i64) -> Result<()> {
    close(c, ask, RequestHow::Stopped, RequestBy::Terminal, None, at)
}

/// The request was answered where the agent asks by itself.
pub(super) fn answered_there(c: &Connection, ask: &Ask, allowed: bool, at: i64) -> Result<()> {
    let verdict = record::Verdict {
        state: if allowed { "approved" } else { "denied" },
        decision: if allowed { "allow" } else { "deny" },
        reason: None,
        rule: None,
        by: "person",
    };
    if !record::decide(c, &ask.id, &verdict, at)? {
        return Ok(());
    }
    crate::risk::approval_decided(c, &ask.id)?;
    let how = match (allowed, ask.kind) {
        (true, RequestKind::Question) => RequestHow::Answered,
        (true, _) => RequestHow::Allowed,
        (false, _) => RequestHow::Denied,
    };
    close(c, ask, how, RequestBy::Terminal, None, at)?;
    let Some(approval) = record::load(c, &ask.id)? else {
        return Ok(());
    };
    let how = said(ask.kind, &ask.agent, how, RequestBy::Terminal);
    let summary = event_of(&how, &approval.title);
    let call = record::call_of(c, &ask.id)?;
    record::event(
        c,
        &approval,
        "decided",
        &summary,
        "person",
        call.as_deref(),
        at,
    )?;
    Ok(())
}

/// How long an answered request waits for the record of its call. The record follows the answer
/// within moments; after this another call of the same words is another call.
const TOLD_WITHIN: i64 = 60_000;

/// The transcript reader met a line about a call: the request that waits for it ends. `at` is the
/// time of the line, so that an old line, read when a conversation is followed from its start, ends
/// no request that came after it.
///
/// A call that was answered in the window or by a rule is told of here too. It takes its line, so
/// that the line does not end another request of the same words that still waits.
pub fn seen(db: &Connection, told: &Told<'_>, seen: Seen, at: i64) -> Result<()> {
    let is_new = at >= super::now_ms() - STORED_WITHIN;
    let asked = || {
        db.prepare_cached("SELECT 1 FROM asks WHERE session=?1")?
            .exists([told.session])
    };
    if !(is_new || asked()?) || is_told(db, told.session, told.call)? {
        return Ok(());
    }
    let base = record::session_place(db, told.session)?
        .map_or_else(PathBuf::new, |(_, tree, cwd)| {
            cwd.map_or(tree, PathBuf::from)
        });
    let key = same::key(told.tool, told.input, &base);
    let waiting: Vec<Ask> = db
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM asks
             WHERE session=?1 AND child IS ?4 AND key=?2 AND at<=?3
               AND (call IS NULL OR call LIKE 'pid:%')
               AND (ended IS NULL OR ended>?3-{TOLD_WITHIN})
             ORDER BY n"
        ))?
        .query_map(params![told.session, key, at, told.child], from_row)?
        .collect::<rusqlite::Result<_>>()?;
    // The one whose answer this line follows, the oldest that waits, or one whose hook ended before
    // the line could say why.
    let follows = |ask: &&Ask| {
        ask.ended.as_ref().is_some_and(|end| match seen {
            Seen::Started => matches!(end.how, RequestHow::Allowed | RequestHow::Answered),
            Seen::Refused => end.how == RequestHow::Denied,
            Seen::Stopped => false,
        })
    };
    let stopped = |ask: &&Ask| {
        ask.ended
            .as_ref()
            .is_some_and(|end| end.how == RequestHow::Stopped)
    };
    // The answer of the window did not reach the agent: the host ended before the hook heard it, or
    // the terminal was a moment earlier. When it was asked once more the line is of a later call.
    let newest = db
        .prepare_cached(
            "SELECT id FROM asks WHERE session=?1 AND child IS ?3 AND key=?2
             ORDER BY n DESC LIMIT 1",
        )?
        .query_row(params![told.session, key, told.child], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    let missed = |ask: &&Ask| {
        seen != Seen::Stopped
            && newest.as_ref() == Some(&ask.id)
            && (ask.ended.as_ref()).is_some_and(|end| end.by == RequestBy::Window)
    };
    let Some(ask) = waiting
        .iter()
        .find(follows)
        .or_else(|| waiting.iter().find(|ask| ask.ended.is_none()))
        .or_else(|| waiting.iter().find(stopped))
        .or_else(|| waiting.iter().find(missed))
    else {
        if is_new && let Some(waits) = waits::of_db(db) {
            waits.keep(Line {
                session: told.session,
                child: told.child.map(str::to_owned),
                key,
                call: told.call.to_owned(),
                seen,
                at,
            });
        }
        return Ok(());
    };
    follow(db, ask, seen, at)?;
    told_by(db, &ask.id, told.call)?;
    if let Some(waits) = waits::of_db(db) {
        waits.changed();
    }
    Ok(())
}

/// Ends `ask` as the line of its call says.
fn follow(db: &Connection, ask: &Ask, seen: Seen, at: i64) -> Result<()> {
    // The card says for some seconds how it ended, from when the host knows it.
    let now = at.max(super::now_ms());
    match (&ask.ended, seen) {
        (None, Seen::Started) => answered_there(db, ask, true, now)?,
        (None, Seen::Refused) => answered_there(db, ask, false, now)?,
        (None, Seen::Stopped) => {
            stopped_there(db, ask, now)?;
            waits::end_approval(db, &ask.id, waits::Why::Withdrawn, now)?;
        }
        (Some(end), Seen::Started | Seen::Refused) => {
            let how = match (seen, ask.kind) {
                (Seen::Refused, _) => RequestHow::Denied,
                (_, RequestKind::Question) => RequestHow::Answered,
                _ => RequestHow::Allowed,
            };
            if end.how == how {
                return Ok(());
            }
            db.execute("UPDATE asks SET ended=NULL WHERE id=?1", [&ask.id])?;
            close(db, ask, how, RequestBy::Terminal, None, end.at)?;
            record::moved(db, &ask.id)?;
        }
        (Some(_), Seen::Stopped) => {}
    }
    Ok(())
}

/// A request is stored this long at most after its hook began: the payload has 1 s to arrive, the host
/// 500 ms for its first sign and 2.5 s for its answer (section 7.2).
pub(super) const STORED_WITHIN: i64 = 4_000;

/// A line about a call that no request waited for when it was read.
#[derive(Debug)]
pub(super) struct Line {
    session: i64,
    child: Option<String>,
    key: String,
    call: String,
    seen: Seen,
    at: i64,
}

impl Line {
    pub(super) fn is_over(&self) -> bool {
        self.at < super::now_ms() - STORED_WITHIN
    }
}

/// The request `ask` is stored. While it waited for the journal, the reader can have met the line of
/// its answer in the terminal, which is written once: it ends the request now.
pub(super) fn told_before(c: &Connection, ask: &Ask) -> Result<()> {
    let Some(waits) = waits::of_db(c) else {
        return Ok(());
    };
    let line = waits.kept(|line| {
        line.session == ask.session
            && line.child == ask.child
            && line.key == ask.key
            && line.at >= ask.at
    });
    let Some(line) = line else { return Ok(()) };
    follow(c, ask, line.seen, line.at)?;
    told_by(c, &ask.id, &line.call)
}

/// The call of the request `id` was found: no other line and no other process is of it.
pub(super) fn told_by(c: &Connection, id: &str, call: &str) -> Result<()> {
    c.prepare_cached("UPDATE asks SET call=?2 WHERE id=?1")?
        .execute(params![id, call])?;
    Ok(())
}

/// Why a decision about a request of a called conversation comes too late, `None` for any other
/// request.
pub(super) fn too_late(c: &Connection, approval: &record::Approval) -> Result<Option<Coded>> {
    let Some(ask) = of(c, &approval.id)? else {
        return Ok(None);
    };
    if plan_changed(&ask).is_some() {
        return Ok(Some(crate::coded!(
            "ask.refused.planChanged",
            json!({}),
            "The plan changed before you answered. Nothing was started."
        )));
    }
    let there = agent_name(&ask.agent);
    let Some(end) = ask.ended else {
        return Ok((ask.place == Where::Terminal).then(|| is_asked_there(there)));
    };
    Ok(match (end.how, end.by) {
        (RequestHow::Answered, RequestBy::Terminal) => Some(was_answered_there(there)),
        (RequestHow::Answered, _) => Some(crate::coded!(
            "approval.refused.answered",
            json!({}),
            "This question was already answered."
        )),
        (RequestHow::Allowed, RequestBy::Terminal) => Some(crate::coded!(
            "ask.refused.allowedThere",
            json!({ "agent": there }),
            format!("This request was already allowed in {there}.")
        )),
        (RequestHow::Denied, RequestBy::Terminal) => Some(crate::coded!(
            "ask.refused.deniedThere",
            json!({ "agent": there }),
            format!("This request was already denied in {there}.")
        )),
        (RequestHow::Stopped, RequestBy::Terminal) => Some(crate::coded!(
            "ask.refused.stopped",
            json!({}),
            "The agent was stopped before you answered. Nothing was allowed or denied."
        )),
        _ => None,
    })
}

/// The refusal of an answer to a request that waits where the agent `there` (its name) runs.
pub(crate) fn is_asked_there(there: &str) -> Coded {
    crate::coded!(
        "ask.refused.there",
        json!({ "agent": there }),
        format!("This request is in {there} now. Answer it there.")
    )
}

/// The refusal of an answer to a question that was answered where the agent `there` (its name) runs.
pub(crate) fn was_answered_there(there: &str) -> Coded {
    crate::coded!(
        "ask.refused.answeredThere",
        json!({ "agent": there }),
        format!("This question was already answered in {there}.")
    )
}

/// The refusal of a decision that nobody waits for in the window.
pub(super) fn stale(approval: &record::Approval, said: Coded) -> ApiError {
    ApiError {
        approval: serde_json::to_value(approval).ok().map(Box::new),
        ..refuse(ErrorKind::Stale, said)
    }
}

// ---------------------------------------------------------------------------- a plan

/// What a title says without a `Plan:` of its own, which the title of the request says already.
fn unlabelled(title: &str) -> &str {
    let named = ["Plan", "계획"]
        .iter()
        .find_map(|word| title.strip_prefix(word));
    match named {
        None => title,
        Some("") => "",
        Some(rest) => [":", " - ", " – ", " — "]
            .iter()
            .find_map(|mark| rest.strip_prefix(mark))
            .map_or(title, str::trim_start),
    }
}

/// The title of the request of a plan: the proposed plan's, else the first heading of its text.
pub(super) fn plan_title(title: Option<&str>, text: Option<&str>) -> Coded {
    let heading = || {
        text?
            .lines()
            .find_map(|line| line.trim_start().strip_prefix('#'))
            .map(|line| line.trim_start_matches('#').trim())
    };
    let title = title.or_else(heading).map(unlabelled);
    match title.filter(|title| !title.is_empty()) {
        Some(title) => {
            let title: String = title.chars().take(160).collect();
            crate::coded!(
                "ask.title.plan",
                json!({ "title": title }),
                format!("Plan: {title}")
            )
        }
        None => crate::coded!("ask.title.planOnly", json!({}), "A plan"),
    }
}

/// The proposed plan of a project.
pub(super) fn proposed(c: &Connection, workspace: &str) -> Result<Option<crate::plan::Plan>> {
    Ok(crate::plan::store::current(c, workspace)?
        .filter(|plan| plan.state == crate::plan::PlanState::Proposed))
}

/// Makes the request of a plan that `set_plan` proposed with `ask` (section 7.5) and returns the ID
/// of its approval, for `approval.wait`. The answer goes to `plan::store::answered`. `None` when no
/// window is there or comes: nobody would see the request.
pub fn ask_plan(
    db: &Connection,
    workspace: &str,
    session: i64,
    plan: &str,
    at: i64,
) -> Result<Option<String>> {
    let Some(waits) = waits::of_db(db).filter(|waits| waits.can_ask()) else {
        return Ok(None);
    };
    let Some((agent, conversation)) = db
        .prepare_cached("SELECT actor, agent_session FROM sessions WHERE id=?1")?
        .query_row([session], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .optional()?
    else {
        return Ok(None);
    };
    // At most one request asks about a plan (section 8.2), also when it was sent again as it was.
    plan_moved(db, plan, at)?;
    let found = proposed(db, workspace)?.filter(|found| found.id == plan);
    let title = plan_title(found.as_ref().map(|found| found.title.as_str()), None);
    let id = record::new_id();
    record::insert(
        db,
        &id,
        &record::New {
            workspace,
            session,
            episode: record::current_episode(db, session)?,
            tool: &agent,
            kind: "tool",
            tool_name: "mcp__lemonade__set_plan",
            call: None,
            link: &Value::Null,
            title: &title,
            detail: &json!({}),
            at,
        },
    )?;
    insert(
        db,
        &Ask {
            id: id.clone(),
            session,
            agent: agent.clone(),
            conversation: conversation.unwrap_or_default(),
            kind: RequestKind::Plan,
            subagent: None,
            child: None,
            plan: Some(plan.to_owned()),
            body: Value::Null,
            key: String::new(),
            // The agent has no question of its own for this call.
            place: Where::Window,
            process: None,
            at,
            moved: None,
            answers: None,
            mode: None,
            ended: None,
        },
    )?;
    if let Some(approval) = record::load(db, &id)? {
        record::event(db, &approval, "requested", &title, &agent, None, at)?;
    }
    waits.changed();
    Ok(Some(id))
}
