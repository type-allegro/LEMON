//! The rows of the `steps` table (docs/extension.md sections 9.1 and 22.3): storing a `Draft`
//! once, superseding plans, linking events to steps, and reading steps back as the `Step` of
//! section 22.2. The journal's own row helpers are private to `journal`, so this module writes
//! SQL itself, in the journal's transactions, as `risk` and `mcp` do.
use super::{Draft, PlanItem, Provenance, Target, claude::Thinking, plan};
use crate::{coded::Coded, journal::Kept};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use std::{cmp::Reverse, collections::BTreeSet};

/// The next value of the global sequence (section 3.1).
pub fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Where a step is stored: the session, its workspace and the episode of the instruction the
/// step follows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ctx {
    pub workspace: String,
    pub session: i64,
    pub episode: Option<i64>,
}

/// The place for a step of `session` that happened at `at`: the newest episode of the session
/// that started at or before `at`, else the session's newest episode. `None` when there is no
/// such session.
pub fn ctx(c: &Connection, session: i64, at: i64) -> Result<Option<Ctx>> {
    let workspace: Option<String> = c
        .row(
            "SELECT workspace FROM sessions WHERE id=?1",
            [session],
            |r| r.get(0),
        )
        .optional()?;
    let Some(workspace) = workspace else {
        return Ok(None);
    };
    let episode: Option<i64> = c
        .row(
            "SELECT id FROM episodes WHERE session=?1 AND started<=?2
             ORDER BY started DESC, id DESC LIMIT 1",
            params![session, at],
            |r| r.get(0),
        )
        .optional()?;
    let episode = match episode {
        Some(e) => Some(e),
        None => c
            .row(
                "SELECT id FROM episodes WHERE session=?1 ORDER BY id DESC LIMIT 1",
                [session],
                |r| r.get(0),
            )
            .optional()?,
    };
    Ok(Some(Ctx {
        workspace,
        session,
        episode,
    }))
}

/// What `put` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Put {
    Created(i64),
    /// A step of the same slot was changed in place.
    Updated(i64),
    /// The same step is stored already.
    Existing(i64),
    /// The draft updates a plan item the session's plan does not have.
    Skipped,
}

impl Put {
    pub fn id(self) -> Option<i64> {
        match self {
            Put::Created(id) | Put::Updated(id) | Put::Existing(id) => Some(id),
            Put::Skipped => None,
        }
    }

    /// Whether the table changed.
    pub fn changed(self) -> bool {
        matches!(self, Put::Created(_) | Put::Updated(_))
    }
}

fn json_text(value: &Value) -> String {
    value.to_string()
}

fn items_json(items: &[PlanItem]) -> String {
    json_text(&Value::Array(items.iter().map(PlanItem::json).collect()))
}

/// The JSON text of a step's `events`, as it is stored and compared.
pub fn events_text(events: &[i64]) -> String {
    json_text(&json!(events))
}

/// The JSON text of a step's `items`, as it is stored and compared.
pub fn items_text(items: &[PlanItem]) -> String {
    items_json(items)
}

/// The `text_code` of a draft as stored: its slot is kept in `args.slot`.
fn code_text(draft: &Draft) -> Result<Option<String>> {
    let mut code = draft.text_code.clone();
    if let (Some(slot), Some(coded)) = (&draft.slot, code.as_mut()) {
        coded.args["slot"] = json!(slot);
    }
    Ok(code.as_ref().map(serde_json::to_string).transpose()?)
}

/// Stores `draft` once. The same step (`same`) stored again changes nothing, so every reader and every
/// rule may run again. A draft with a `slot`
/// updates the step of that slot in place. A newer plan supersedes the session's older plan of the
/// same source; the old step stays addressable.
pub fn put(c: &Connection, ctx: &Ctx, draft: &Draft) -> Result<Put> {
    let mut draft = draft.clone();
    if let Some(Target::Number(n)) = &draft.target {
        let current = plan::of_session(c, ctx.session)?;
        let Some(item) = n.checked_sub(1).and_then(|i| current.get(i)) else {
            return Ok(Put::Skipped);
        };
        let status = draft.status.unwrap_or(item.status);
        let mut item = item.clone();
        item.status = status;
        let mut update = plan::item_update(&item, &draft.source, draft.at);
        update.events = draft.events.clone();
        draft = update;
    }
    let items = items_json(&draft.items);
    let events = events_text(&draft.events);
    if let Some(slot) = &draft.slot {
        let found: Option<(i64, String, String)> = c
            .row(
                "SELECT id, text, events FROM steps
                 WHERE session=?1 AND episode IS ?2 AND source=?3
                   AND json_extract(text_code, '$.args.slot')=?4 ORDER BY id DESC LIMIT 1",
                params![ctx.session, ctx.episode, draft.source, slot],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((id, text, old_events)) = found {
            if text == draft.text && old_events == events {
                return Ok(Put::Existing(id));
            }
            update(c, id, &draft)?;
            own(c, id, &draft.owns)?;
            return Ok(Put::Updated(id));
        }
    }
    if let Some(id) = same(c, ctx, &draft, &items, &events)? {
        return Ok(Put::Existing(id));
    }
    let id = insert(c, ctx, &draft)?;
    own(c, id, &draft.owns)?;
    Ok(Put::Created(id))
}

/// How far apart two channels tell the time of one step, in milliseconds.
const APART: i64 = 2000;

/// The stored step that `draft` tells again: one of its episode with its source, kind, text, items and
/// events. An item can be finished, taken up and finished again. So a step of a list is known only when
/// no step between the two says otherwise, or when the list is what it says already.
fn same(
    c: &Connection,
    ctx: &Ctx,
    draft: &Draft,
    items: &str,
    events: &str,
) -> Result<Option<i64>> {
    let nearest: Option<(i64, i64)> = c
        .row(
            // By its words, which few steps share: a turn can have hundreds of steps.
            "SELECT id, at FROM steps
             WHERE session=?1 AND episode IS ?2 AND source=?3 AND kind=?4
               AND text=?5 AND items=?6 AND events=?7 ORDER BY abs(at-?8), id LIMIT 1",
            params![
                ctx.session,
                ctx.episode,
                draft.source,
                draft.kind,
                draft.text,
                items,
                events,
                draft.at
            ],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, at)) = nearest else {
        return Ok(None);
    };
    let near = !draft.once && (draft.at - at).abs() <= APART;
    let known = !plan::is_of_list(draft)
        || near && !plan::told_otherwise(c, ctx.session, (at, id), draft)?
        || plan::stood(c, ctx.session, draft)?;
    Ok(known.then_some(id))
}

/// Stores `draft` as a new step, without looking for the same step: the caller knows it is new.
/// A plan supersedes the plan of the same source before it (`plan::relink`), and a draft with items
/// refreshes the session's plan.
pub fn insert(c: &Connection, ctx: &Ctx, draft: &Draft) -> Result<i64> {
    let seq = next_seq(c)?;
    c.prepare_cached(
        "INSERT INTO steps(workspace, session, episode, at, kind, text, text_code, provenance,
           source, kind_by, status, items, events, supersedes, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, ?14)",
    )?
    .execute(params![
        ctx.workspace,
        ctx.session,
        ctx.episode,
        draft.at,
        draft.kind,
        draft.text,
        code_text(draft)?,
        draft.provenance.as_str(),
        draft.source,
        draft.kind_by.as_str(),
        draft.status,
        items_json(&draft.items),
        events_text(&draft.events),
        seq
    ])?;
    let id = c.last_insert_rowid();
    if draft.kind == "plan" {
        plan::relink(c, ctx.session)?;
    }
    if plan::is_of_list(draft) {
        plan::refresh(c, ctx.session)?;
    }
    Ok(id)
}

/// Changes the step `id` of a slot in place to `draft`: its time, text and events. Its
/// provenance, source and kind stay.
pub fn update(c: &Connection, id: i64, draft: &Draft) -> Result<()> {
    let seq = next_seq(c)?;
    c.prepare_cached(
        "UPDATE steps SET at=?2, text=?3, text_code=?4, events=?5, seq=?6 WHERE id=?1",
    )?
    .execute(params![
        id,
        draft.at,
        draft.text,
        code_text(draft)?,
        events_text(&draft.events),
        seq
    ])?;
    Ok(())
}

/// The rule whose steps are each about the edits of one module.
pub const EDITING: &str = "rule:editing-module";

/// Gives `events` the step `step` they belong to (a declined call belongs to the step of its
/// approval's denial, section 9.4). An event whose step changes takes a new `seq`.
pub fn own(c: &Connection, step: i64, events: &[i64]) -> Result<()> {
    for event in events {
        let mine: bool = c
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM events WHERE id=?1 AND step IS NOT ?2)")?
            .query_row(params![event, step], |r| r.get(0))?;
        if mine {
            let seq = next_seq(c)?;
            c.prepare_cached("UPDATE events SET step=?2, seq=?3 WHERE id=?1")?
                .execute(params![event, step, seq])?;
        }
    }
    Ok(())
}

/// A stored step of the rules (source `event` or `rule:...`) as the rules compare it.
#[derive(Debug, Clone)]
pub struct Stored {
    pub id: i64,
    pub source: String,
    pub kind: String,
    pub text: String,
    pub items: String,
    pub events: String,
    pub slot: Option<String>,
}

/// The stored steps of the rules in one episode of `session`, oldest first.
pub fn stored_of(c: &Connection, session: i64, episode: Option<i64>) -> Result<Vec<Stored>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, source, kind, text, items, events, json_extract(text_code, '$.args.slot')
         FROM steps WHERE session=?1 AND episode IS ?2
           AND (source='event' OR source LIKE 'rule:%') ORDER BY id",
    )?;
    let rows = stmt.query_map(params![session, episode], |r| {
        Ok(Stored {
            id: r.get(0)?,
            source: r.get(1)?,
            kind: r.get(2)?,
            text: r.get(3)?,
            items: r.get(4)?,
            events: r.get(5)?,
            slot: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Whether the episode of `ctx` has a step of the rule `source` (`rule:<name>`) stored.
pub fn has_rule_step(c: &Connection, ctx: &Ctx, source: &str) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM steps
         WHERE session=?1 AND episode IS ?2 AND source=?3)",
    )?
    .query_row(params![ctx.session, ctx.episode, source], |r| r.get(0))?)
}

/// Stores what a reader of a driven stream or of a transcript found, for `session` at `at`
/// (the time of the newest line read). Returns what `put` did with each draft. A session that
/// does not exist stores nothing.
pub fn record(c: &Connection, session: i64, at: i64, drafts: &[Draft]) -> Result<Vec<Put>> {
    let Some(place) = ctx(c, session, at)? else {
        return Ok(Vec::new());
    };
    drafts.iter().map(|d| put(c, &place, d)).collect()
}

/// Stores what a reader of a driven stream, a transcript, a rollout or the daemon found
/// (WIRING.md item 3), in the caller's transaction: each step in the episode of its own time, and
/// each thinking fact as a `thinking` event once per message (`Thinking::key`), so that the
/// stream and the transcript of one session store it once. A reader's facts are left out: the
/// rules state the facts of section 9.4 from the stored events, worded by the approval or check
/// they belong to. Returns how many steps and thinking facts were stored or changed.
pub fn record_parsed(c: &Connection, session: i64, parsed: &super::Parsed) -> Result<usize> {
    let mut stored = 0;
    for draft in parsed
        .steps
        .iter()
        .filter(|d| d.provenance != Provenance::Fact)
    {
        let Some(place) = ctx(c, session, draft.at)? else {
            return Ok(stored);
        };
        stored += usize::from(put(c, &place, draft)?.changed());
    }
    for t in &parsed.thinking {
        let key = t.key.as_ref().map(|k| format!("thinking\n{k}"));
        if let Some(key) = &key {
            let known: bool = c
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM calls WHERE session=?1 AND call=?2)")?
                .query_row(params![session, key], |r| r.get(0))?;
            if known {
                continue;
            }
        }
        let Some(event) = thinking_event(c, session, t)? else {
            continue;
        };
        if let Some(key) = &key {
            c.prepare_cached(
                "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
            )?
            .execute(params![session, key, event])?;
        }
        stored += 1;
    }
    Ok(stored)
}

/// Whether LEMON's MCP server reported `session` (section 3.3): its `report_step` calls are
/// stored already, so a transcript's copies of them are left out
/// (`ClaudeReader::without_report_step`).
pub fn mcp_ran(c: &Connection, session: i64) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM session_channels WHERE session=?1 AND channel='mcp')",
    )?
    .query_row([session], |r| r.get(0))?)
}

/// The episode of `session` before `episode`, if any.
pub fn previous_episode(c: &Connection, session: i64, episode: i64) -> Result<Option<i64>> {
    Ok(c.prepare_cached(
        "SELECT id FROM episodes WHERE session=?1 AND id<?2 ORDER BY id DESC LIMIT 1",
    )?
    .query_row(params![session, episode], |r| r.get(0))
    .optional()?)
}

/// The episode after `episode` in its session: its ID, its start, and whether the turn of `episode`
/// goes on in it: it began with a message LEMON sent into the running turn. An instruction told in
/// any other way ends the one before it (section 3.1).
pub fn next_episode(
    c: &Connection,
    session: i64,
    episode: i64,
) -> Result<Option<(i64, i64, bool)>> {
    Ok(c.prepare_cached(
        "SELECT id, started, COALESCE(via, '')='steer' FROM episodes
         WHERE session=?1 AND id>?2 ORDER BY id LIMIT 1",
    )?
    .query_row(params![session, episode], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    })
    .optional()?)
}

/// The episodes that go on with the turn of `episode`, in their order.
pub fn rest_of_turn(c: &Connection, session: i64, episode: i64) -> Result<Vec<i64>> {
    let mut rest = Vec::new();
    let mut last = episode;
    while let Some((next, _, true)) = next_episode(c, session, last)? {
        rest.push(next);
        last = next;
    }
    Ok(rest)
}

/// The episode in which the turn of `episode` began: itself, or the newest one before it that began
/// with no message into a running turn.
pub fn first_of_turn(c: &Connection, session: i64, episode: i64) -> Result<i64> {
    Ok(c.prepare_cached(
        "SELECT id FROM episodes WHERE session=?1 AND id<=?2 AND COALESCE(via, '')<>'steer'
         ORDER BY id DESC LIMIT 1",
    )?
    .query_row(params![session, episode], |r| r.get(0))
    .optional()?
    .unwrap_or(episode))
}

/// Gives an event its step: the newest step of its episode made before it (section 9.1), for an
/// edit without the steps about another module's edits (`editing-module`). A change the command
/// scan stored (section 4.8: an `edit` whose `detail.via` names a command of its episode) takes
/// the step of that command instead, the one it had when it ran: the scan stores the change at
/// the command's time but after it, often after newer steps and the final reply. An event that
/// has a step keeps it, until a claim that came before the event is stored (`take_later`). Returns
/// whether the event got one. The steps are read newest first, so the step is found among the
/// newest few.
pub fn link_event(c: &Connection, event: i64, session: i64, episode: i64) -> Result<bool> {
    let path: Option<String> = c
        .prepare_cached(
            "SELECT COALESCE(json_extract(detail, '$.path'), json_extract(detail, '$.paths[0]'))
             FROM events WHERE id=?1 AND kind='edit'",
        )?
        .query_row([event], |r| r.get(0))
        .optional()?
        .flatten();
    let slot = path.map(|path| super::rules::editing_slot(&super::rules::module_of(&path)));
    let slot = slot.as_deref();
    let via: Option<(i64, Option<i64>)> = c
        .prepare_cached(
            "SELECT v.id, v.step FROM events e JOIN events v ON v.id=json_extract(e.detail, '$.via')
             WHERE e.id=?1 AND e.kind='edit' AND v.kind='command' AND v.session=?2
               AND v.episode=?3",
        )?
        .query_row(params![event, session, episode], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    let step = match via {
        Some((_, Some(step))) if fits(c, step, slot)? => Some(step),
        // A command with no step yet: the step it would have had, as of the command.
        Some((command, _)) => newest_before(c, session, episode, command, slot, any)?,
        None => newest_before(c, session, episode, event, slot, any)?,
    };
    let Some(step) = step else {
        return Ok(false);
    };
    let changed = c
        .prepare_cached("UPDATE events SET step=?2 WHERE id=?1 AND step IS NULL")?
        .execute(params![event, step])?;
    Ok(changed > 0)
}

/// The step that says why the edit `event` was made, for every reader that gives a reason (a
/// heading of Changes, a revert's preview, Impact, the history of a node). `Event.step` is the
/// edit's place in the timeline, and what stands there may be no step of work (`is_work`): then it
/// is the newest one of the episode before the edit, or before the command that made it. An edit
/// with no such step has the one of its module that lists it. `None` leaves the command of the
/// edit and the prompt.
pub fn reason_of(c: &Connection, event: i64) -> Result<Option<i64>> {
    type Edit = (i64, i64, Option<i64>, Option<String>, Option<i64>);
    let edit: Option<Edit> = c
        .prepare_cached(
            "SELECT e.session, e.episode, e.step,
               COALESCE(json_extract(e.detail, '$.path'), json_extract(e.detail, '$.paths[0]')),
               (SELECT v.id FROM events v WHERE v.id=json_extract(e.detail, '$.via')
                  AND v.kind='command' AND v.session=e.session AND v.episode=e.episode)
             FROM events e WHERE e.id=?1 AND e.kind='edit' AND e.episode IS NOT NULL",
        )?
        .query_row([event], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .optional()?;
    let Some((session, episode, step, path, via)) = edit else {
        return Ok(None);
    };
    let slot = path
        .as_deref()
        .map(|path| super::rules::editing_slot(&super::rules::module_of(path)));
    let slot = slot.as_deref();
    if let Some(step) = step
        && works(c, step)?
        && fits(c, step, slot)?
    {
        return Ok(Some(step));
    }
    let before = via.unwrap_or(event);
    let found = newest_before(c, session, episode, before, slot, is_work)?;
    match (found, path) {
        (None, Some(path)) => listing(c, session, episode, event, &path),
        (found, _) => Ok(found),
    }
}

/// What `newest_before` asks of a step: its kind, its source and the code of its text.
type Wanted = fn(&str, &str, Option<&str>) -> bool;

fn any(_: &str, _: &str, _: Option<&str>) -> bool {
    true
}

/// Whether a step is one of work, which can say why a line changed (section 6.9; `isWork` of
/// `shared/editStep.ts` is the same rule): not how the work was checked, not that it
/// is done, not that the agent looked through files before, and not what became of a request or of a
/// refused call.
fn is_work(kind: &str, source: &str, code: Option<&str>) -> bool {
    !matches!(kind, "verify" | "done")
        && !matches!(source, "rule:unverified" | "rule:investigating")
        && code.is_none_or(|code| !super::rules::ANSWERS.contains(&code))
}

/// `is_work` of a stored step.
fn works(c: &Connection, step: i64) -> Result<bool> {
    let found: Option<(String, String, Option<String>)> = c
        .prepare_cached(
            "SELECT kind, source, json_extract(text_code, '$.code') FROM steps WHERE id=?1",
        )?
        .query_row([step], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    Ok(found.is_some_and(|(kind, source, code)| is_work(&kind, &source, code.as_deref())))
}

/// The step of its module that lists the edit `event` of `path`, for one that has no step: the
/// step is stored with the module's second edit, after this one, and an edit that is stored keeps
/// what it has.
fn listing(
    c: &Connection,
    session: i64,
    episode: i64,
    event: i64,
    path: &str,
) -> Result<Option<i64>> {
    let slot = super::rules::editing_slot(&super::rules::module_of(path));
    Ok(c.prepare_cached(
        "SELECT id FROM steps s WHERE session=?1 AND episode=?2 AND source=?3
           AND json_extract(text_code, '$.args.slot')=?4
           AND EXISTS(SELECT 1 FROM json_each(s.events) WHERE value=?5)
         ORDER BY id DESC LIMIT 1",
    )?
    .query_row(params![session, episode, EDITING, slot, event], |r| {
        r.get(0)
    })
    .optional()?)
}

/// Whether an edit whose module has the step slot `slot` can be of `step`: not of one about the
/// edits of another module. Without a slot (an event that is no edit) every step fits.
fn fits(c: &Connection, step: i64, slot: Option<&str>) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT ?2 IS NULL OR source<>?3
           OR COALESCE(json_extract(text_code, '$.args.slot'), ?2)=?2 FROM steps WHERE id=?1",
    )?
    .query_row(params![step, slot, EDITING], |r| r.get(0))
    .optional()?
    .unwrap_or(false))
}

/// The newest step of `episode` made before the event `event` that `fits` and is `wanted`, by their
/// times. What the agent said (a claim) counts also when it was stored after the event: a hook tells
/// of a tool call at once, the transcript of the words before it later. What LEMON took from events
/// counts only when it was stored before the event, which is no part of what it states.
fn newest_before(
    c: &Connection,
    session: i64,
    episode: i64,
    event: i64,
    slot: Option<&str>,
    wanted: Wanted,
) -> Result<Option<i64>> {
    let at: Option<i64> = c
        .prepare_cached("SELECT at FROM events WHERE id=?1")?
        .query_row([event], |r| r.get(0))
        .optional()?;
    let mut stmt = c.prepare_cached(
        "SELECT id, kind, source, json_extract(text_code, '$.code') FROM steps
         WHERE episode=?2 AND at<=?6 AND session=?1
           AND (seq<?3 OR provenance='claim' AND at<?6)
           AND (?4 IS NULL OR source<>?5
             OR COALESCE(json_extract(text_code, '$.args.slot'), ?4)=?4)
         ORDER BY at DESC, id DESC",
    )?;
    let mut rows = stmt.query(params![session, episode, event, slot, EDITING, at])?;
    while let Some(r) = rows.next()? {
        let (kind, source, code): (String, String, Option<String>) =
            (r.get(1)?, r.get(2)?, r.get(3)?);
        if wanted(&kind, &source, code.as_deref()) {
            return Ok(Some(r.get(0)?));
        }
    }
    Ok(None)
}

/// The sources of claims taken from a message of the agent, which is an event of its own.
const FROM_MESSAGES: [&str; 2] = ["assistant-text", "commentary"];

/// A claim `take_later` looks at.
struct Said {
    id: i64,
    seq: i64,
    at: i64,
    source: String,
    session: i64,
    episode: i64,
}

/// Gives the claims stored since `mark` the events of their episode that came after them and are
/// stored already, with an older step or none: a hook told of those calls before the transcript told
/// of the words that announced them (section 9.1). A step that is changed in place moves on with its
/// events: when it took an event, its time was that of its last event before. A claim takes the
/// message it was read from as well, and an edit the command scan found follows its command.
/// Returns the episodes of those events, whose `seq` is new.
pub(super) fn take_later(c: &Connection, mark: i64) -> Result<BTreeSet<i64>> {
    let workspaces: Vec<String> = {
        let mut stmt = c.prepare_cached("SELECT id FROM workspaces")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut claims: Vec<Said> = Vec::new();
    for workspace in workspaces {
        let mut stmt = c.prepare_cached(
            "SELECT id, seq, at, source, session, episode FROM steps
             WHERE workspace=?1 AND seq>?2 AND provenance='claim' AND episode IS NOT NULL",
        )?;
        let rows = stmt.query_map(params![workspace, mark], |r| {
            Ok(Said {
                id: r.get(0)?,
                seq: r.get(1)?,
                at: r.get(2)?,
                source: r.get(3)?,
                session: r.get(4)?,
                episode: r.get(5)?,
            })
        })?;
        for said in rows {
            claims.push(said?);
        }
    }
    // The newest first: an event after two of them is of the later one, and each looks only at the
    // time up to the next.
    claims.sort_by_key(|s| (s.episode, Reverse((s.at, s.id))));
    let mut changed = BTreeSet::new();
    let mut next: Option<(i64, i64)> = None;
    for (n, said) in claims.iter().enumerate() {
        let until = next
            .filter(|(episode, _)| *episode == said.episode)
            .map_or(i64::MAX, |(_, at)| at);
        next = Some((said.episode, said.at));
        let events: Vec<i64> = {
            let mut stmt = c.prepare_cached(
                "SELECT e.id FROM events e LEFT JOIN steps t ON t.id=e.step
                 WHERE e.episode=?1 AND e.at BETWEEN ?2 AND ?3 AND e.session=?4
                   AND (e.at>?2 OR e.id>?5 OR ?7 AND e.id=(SELECT MAX(m.id) FROM events m
                     WHERE m.episode=?1 AND m.at=?2 AND m.kind='message' AND m.id<?5))
                   AND (e.step IS NULL OR t.at<?2 OR t.at=?2 AND t.id<?6
                     OR t.at>=e.at AND ?2>=(SELECT MAX(x.at) FROM json_each(t.events) j
                       JOIN events x ON x.id=j.value WHERE x.id<e.id))
                   AND (e.kind<>'edit' OR json_extract(e.detail, '$.via') IS NULL)
                 ORDER BY e.id",
            )?;
            let message = FROM_MESSAGES.contains(&said.source.as_str());
            let rows = stmt.query_map(
                params![
                    said.episode,
                    said.at,
                    until,
                    said.session,
                    said.seq,
                    said.id,
                    message
                ],
                |r| r.get(0),
            )?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        own(c, said.id, &events)?;
        if !events.is_empty() {
            changed.insert(said.episode);
        }
        // After the oldest claim of the episode its commands have their steps.
        if claims.get(n + 1).is_none_or(|s| s.episode != said.episode) {
            follow_commands(c, said.episode, said.at, mark)?;
        }
    }
    Ok(changed)
}

/// Gives the edits the command scan found in `episode` from `at` on the step of their command, when a
/// claim stored since `mark` took it.
fn follow_commands(c: &Connection, episode: i64, at: i64, mark: i64) -> Result<()> {
    let edits: Vec<(i64, i64)> = {
        let mut stmt = c.prepare_cached(
            "SELECT e.id, s.id FROM events e
               JOIN events v ON v.id=json_extract(e.detail, '$.via') AND v.episode=e.episode
               JOIN steps s ON s.id=v.step AND s.provenance='claim' AND s.seq>?3
             WHERE e.episode=?1 AND e.at>=?2 AND e.kind='edit' AND v.kind='command'
               AND e.step IS NOT v.step
             ORDER BY e.id",
        )?;
        let rows = stmt.query_map(params![episode, at, mark], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (edit, step) in edits {
        own(c, step, &[edit])?;
    }
    Ok(())
}

/// A thinking fact of a reader (section 9.2), stored as a `telemetry` event named `thinking` so
/// that it is a fact with its timing and never a step of its own. Returns the event's ID.
pub fn thinking_event(c: &Connection, session: i64, thinking: &Thinking) -> Result<Option<i64>> {
    let at = thinking.at;
    let Some(place) = ctx(c, session, at)? else {
        return Ok(None);
    };
    let actor: String = c.row("SELECT actor FROM sessions WHERE id=?1", [session], |r| {
        r.get(0)
    })?;
    let seq = next_seq(c)?;
    let mut detail = json!({"kind":"telemetry","name":"thinking",
        "attributes":{"ms":thinking.ms,"tokens":thinking.tokens}});
    if let Some(agent) = &thinking.subagent {
        detail["subagent"] = json!(agent);
    }
    c.run(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'telemetry', ?7, NULL, '[]', ?8, NULL, NULL, NULL)",
        params![
            seq,
            place.workspace,
            session,
            place.episode,
            at,
            actor,
            thinking.text(),
            detail.to_string()
        ],
    )?;
    Ok(Some(seq))
}

/// The columns `step_row` reads.
pub const COLUMNS: &str = "id, session, episode, at, kind, text, text_code, provenance, source, \
    kind_by, status, items, events, supersedes, seq";

/// A stored step as the `Step` of section 22.2.
pub fn step_row(r: &Row<'_>) -> rusqlite::Result<Value> {
    let code: Option<String> = r.get(6)?;
    let items: String = r.get(11)?;
    let events: String = r.get(12)?;
    let code: Option<Coded> = code.and_then(|c| serde_json::from_str(&c).ok());
    Ok(json!({
        "id": r.get::<_, i64>(0)?,
        "session": r.get::<_, i64>(1)?,
        "episode": r.get::<_, Option<i64>>(2)?.unwrap_or(0),
        "at": r.get::<_, i64>(3)?,
        "kind": r.get::<_, String>(4)?,
        "text": r.get::<_, String>(5)?,
        "textCode": code,
        "provenance": r.get::<_, String>(7)?,
        "source": r.get::<_, String>(8)?,
        "kindBy": r.get::<_, String>(9)?,
        "status": r.get::<_, Option<String>>(10)?,
        "items": serde_json::from_str::<Value>(&items).unwrap_or_else(|_| json!([])),
        "events": serde_json::from_str::<Value>(&events).unwrap_or_else(|_| json!([])),
        "supersedes": r.get::<_, Option<i64>>(13)?,
        "seq": r.get::<_, i64>(14)?,
    }))
}

fn collect(c: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(sql)?;
    let rows = stmt.query_map(args, step_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The steps of a workspace whose `seq` is above `after` and at most `ceiling`, oldest change
/// first: the `steps` of `journal.since`.
pub fn since(c: &Connection, workspace: &str, after: i64, ceiling: i64) -> Result<Vec<Value>> {
    collect(
        c,
        &format!(
            "SELECT {COLUMNS} FROM steps WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq"
        ),
        &[&workspace, &after, &ceiling],
    )
}

/// The order of a list of steps (docs/extension.md section 6.4): by time, and within one millisecond
/// as they were stored, where what a rule concludes from a check comes right after the fact that
/// states the check's result. The rule is stored first; the slot it has names the check's event. The
/// timeline of the app sorts the same way.
pub(crate) const IN_TIME: &str = "at,
    MAX(id, COALESCE((SELECT f.id FROM steps f
      WHERE steps.source IN ('rule:fixed', 'rule:broke') AND f.session=steps.session
        AND f.at=steps.at AND f.kind='verify' AND f.source='event'
        AND f.events='[' || substr(json_extract(steps.text_code, '$.args.slot'), 7) || ']'), 0)),
    source IN ('rule:fixed', 'rule:broke'), id";

/// Every step of a session in the order of their time: the `steps` of `journal.session`.
pub fn of_session(c: &Connection, session: i64) -> Result<Vec<Value>> {
    collect(
        c,
        &format!("SELECT {COLUMNS} FROM steps WHERE session=?1 ORDER BY {IN_TIME}"),
        &[&session],
    )
}

/// Every step of an episode in the order of their time: the `steps` of `journal.episode`.
pub fn of_episode(c: &Connection, episode: i64) -> Result<Vec<Value>> {
    collect(
        c,
        &format!("SELECT {COLUMNS} FROM steps WHERE episode=?1 ORDER BY {IN_TIME}"),
        &[&episode],
    )
}

/// One step by ID.
pub fn get(c: &Connection, id: i64) -> Result<Option<Value>> {
    Ok(c.row(
        &format!("SELECT {COLUMNS} FROM steps WHERE id=?1"),
        [id],
        step_row,
    )
    .optional()?)
}

/// The provenance of a stored step.
pub fn provenance_of(c: &Connection, id: i64) -> Result<Option<Provenance>> {
    let text: Option<String> = c
        .row("SELECT provenance FROM steps WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(text.and_then(|t| match t.as_str() {
        "claim" => Some(Provenance::Claim),
        "inference" => Some(Provenance::Inference),
        "fact" => Some(Provenance::Fact),
        _ => None,
    }))
}
