//! Instructions and messages reported by several channels (docs/extension.md section 3.3): a
//! prompt LEMON sent starts its episode when it is sent, and the same prompt reported again by a
//! hook or by the agent's stream starts no second one; a message is stored once, and a Claude Code
//! reply that the `Stop` hook and the transcript both report is one message, final. An instruction
//! that is read after what followed it (section 3.1) takes that into its episode (`joins`).
use super::{
    Journal,
    kept::Kept,
    rows::{next_seq, recount_episode, sha256},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;

/// The second report of a prompt LEMON sent, by another channel, comes within this time of the
/// first one or of the sending. The first report has no such limit: a message sent while a turn
/// runs is reported when the agent takes it up, minutes later in a long turn. A message the agent
/// had in its queue when a turn ended is taken up within this time of that end.
pub(super) const LEMON_WINDOW: i64 = 30_000;
/// Two prompts from channels without a call ID are one when their texts are equal and their
/// times this close.
const SAME_WINDOW: i64 = 2_000;

/// What reports a prompt. Each of them reports one once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Channel {
    Hook,
    Stream,
    Transcript,
    Telemetry,
}

impl Channel {
    fn as_str(self) -> &'static str {
        match self {
            Channel::Hook => "hook",
            Channel::Stream => "stream",
            Channel::Transcript => "transcript",
            Channel::Telemetry => "telemetry",
        }
    }
}

/// The instruction of `at` has just opened `episode`: what the session stored before it with a time
/// at or after `at` joins the episode (docs/extension.md section 3.1). The hook of an instruction
/// waits in the spool for a moment, and a step the agent reports itself, or a line of its stream, is
/// stored meanwhile. The start of the session stays of no episode, and so does what came before the
/// instruction.
///
/// Only rows without an episode move, so an instruction a transcript names late takes nothing of a
/// later one. A session has such rows from before its earliest instruction only: any other
/// instruction looks at nothing, however long the session is.
pub(super) fn joins(c: &Connection, session: i64, episode: i64, at: i64) -> Result<()> {
    let earlier: bool = c
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM episodes WHERE session=?1 AND started<=?2 AND id<>?3)",
        )?
        .query_row(params![session, at, episode], |r| r.get(0))?;
    if earlier {
        return Ok(());
    }
    let until: i64 = c
        .prepare_cached("SELECT MIN(started) FROM episodes WHERE session=?1 AND started>?2")?
        .query_row(params![session, at], |r| r.get::<_, Option<i64>>(0))?
        .unwrap_or(i64::MAX);
    let ids = |sql: &str| -> Result<Vec<i64>> {
        Ok(c.prepare_cached(sql)?
            .query_map(params![session, at, until], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    };
    // Each is found by the index of its session.
    let events = ids(
        "SELECT id FROM events WHERE session=?1 AND +episode IS NULL AND at>=?2 AND at<?3
           AND kind<>'prompt' AND NOT (kind='session' AND json_extract(detail, '$.phase')='start')
         ORDER BY id",
    )?;
    let steps = ids(
        "SELECT id FROM steps WHERE session=?1 AND +episode IS NULL AND at>=?2 AND at<?3
         ORDER BY id",
    )?;
    for id in &steps {
        c.prepare_cached("UPDATE steps SET episode=?2 WHERE id=?1")?
            .execute(params![id, episode])?;
    }
    for id in &events {
        c.prepare_cached("UPDATE events SET episode=?2 WHERE id=?1")?
            .execute(params![id, episode])?;
        // Before the steps get a new `seq`: it says which of them were stored before the event.
        crate::steps::store::link_event(c, *id, session, episode)?;
    }
    for (table, rows) in [("steps", &steps), ("events", &events)] {
        for id in rows {
            let seq = next_seq(c)?;
            c.prepare_cached(&format!("UPDATE {table} SET seq=?2 WHERE id=?1"))?
                .execute(params![id, seq])?;
        }
    }
    for (table, time) in [
        ("approvals", "requested"),
        ("questions", "asked"),
        ("usage_events", "at"),
        ("decisions", "created"),
    ] {
        let seq = next_seq(c)?;
        c.run(
            &format!(
                "UPDATE {table} SET episode=?4, seq=?5
                 WHERE session=?1 AND +episode IS NULL AND {time}>=?2 AND {time}<?3"
            ),
            params![session, at, until, episode, seq],
        )?;
    }
    if !events.is_empty() {
        recount_episode(c, episode)?;
    }
    Ok(())
}

/// The key of a sent text in `sent_texts`.
fn text_key(text: &str) -> String {
    sha256(text.trim().as_bytes())
}

/// Remembers the texts of a prompt LEMON sent: the person's text, and the text the agent got
/// (with the decisions before the first message, section 4.7). No channel has reported it yet.
pub(super) fn sent(c: &Connection, session: i64, texts: &[&str], event: i64) -> Result<()> {
    for text in texts {
        c.run(
            "INSERT OR REPLACE INTO sent_texts(session, text, event) VALUES (?1, ?2, ?3)",
            params![session, text_key(text), event],
        )?;
    }
    Ok(())
}

/// The agent ended its turn at `at`, or the session ended: the words of a prompt LEMON sent before,
/// told after that, are a prompt of their own. The one exception (`sent_event`) is a prompt nobody has
/// reported, which may still wait in the queue of the agent; for that one the newest end counts. An
/// agent takes its queue in order: a prompt sent before one that was reported waits no longer.
pub(super) fn answered(c: &Connection, session: i64, at: i64) -> Result<()> {
    c.run(
        "UPDATE sent_texts SET closed=?2 WHERE session=?1
           AND (closed IS NULL OR event > COALESCE(
             (SELECT MAX(s.event) FROM sent_texts s JOIN prompt_reports r ON r.event=s.event
              WHERE s.session=?1), 0))",
        params![session, at],
    )?;
    Ok(())
}

/// The event of the prompt LEMON sent that `channel` reports at `at`, if it is one, and remembers the
/// report. Of several with the same text it is the oldest this channel did not report yet: one
/// nobody reported, whatever the time since, because the agent may take long to start or to take a
/// message up; or one another channel reported within `LEMON_WINDOW`. A hook can report one prompt
/// more than once: a session LEMON drives has its own hooks and those of Connect, and each copy
/// reports within that window.
///
/// Once the turn ended, the same words are the person's again. Only a prompt nobody has reported may
/// still be taken up within `LEMON_WINDOW` of that end: the agent had it in its queue while the turn
/// ran. The turn it starts then closes it.
fn sent_event(
    c: &Connection,
    session: i64,
    text: &str,
    at: i64,
    channel: Channel,
) -> Result<Option<i64>> {
    let sent: Vec<(i64, i64, Option<i64>)> = c
        .prepare_cached(
            "SELECT p.event, e.at, p.closed FROM sent_texts p JOIN events e ON e.id=p.event
             WHERE p.session=?1 AND p.text=?2 ORDER BY p.event",
        )?
        .query_map(params![session, text_key(text)], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let near = |other: i64| (at - other).abs() <= LEMON_WINDOW;
    for (event, sent, closed) in sent {
        let reports: Vec<(String, i64)> = c
            .prepare_cached("SELECT channel, at FROM prompt_reports WHERE event=?1")?
            .query_map([event], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let over = closed.filter(|end| at > *end);
        if let Some((_, reported)) = reports.iter().find(|(by, _)| by == channel.as_str()) {
            if channel == Channel::Hook && over.is_none() && near(*reported) {
                return Ok(Some(event));
            }
            continue;
        }
        let same = match over {
            Some(end) => reports.is_empty() && at <= end + LEMON_WINDOW,
            None => {
                (reports.is_empty() && at > sent)
                    || near(sent)
                    || reports.iter().any(|(_, reported)| near(*reported))
            }
        };
        if same {
            c.run(
                "INSERT INTO prompt_reports(event, channel, at) VALUES (?1, ?2, ?3)",
                params![event, channel.as_str(), at],
            )?;
            if over.is_some() {
                c.run(
                    "UPDATE sent_texts SET closed=NULL WHERE session=?1 AND event=?2",
                    params![session, event],
                )?;
            }
            return Ok(Some(event));
        }
    }
    Ok(None)
}

/// The event of a prompt `channel` reports at `at`, when the session has it already: a prompt LEMON
/// sent with the same text (`sent_event`), or a prompt of the same text within 2 s.
pub(crate) fn known_prompt(
    c: &Connection,
    session: i64,
    text: &str,
    at: i64,
    channel: Channel,
) -> Result<Option<i64>> {
    if let Some(event) = sent_event(c, session, text, at, channel)? {
        return Ok(Some(event));
    }
    // The same words after the person stopped the turn of the first ones are an instruction of their own.
    let mut stmt = c.prepare_cached(
        "SELECT v.id, v.detail FROM events v LEFT JOIN episodes e ON e.id=v.episode
         WHERE v.session=?1 AND v.kind='prompt' AND v.at BETWEEN ?2 AND ?3
           AND NOT coalesce(e.cut<?4 OR (e.state='interrupted' AND e.ended<?4), 0)",
    )?;
    let near = stmt
        .query_map(
            params![session, at - SAME_WINDOW, at + SAME_WINDOW, at],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(near.into_iter().find_map(|(event, detail)| {
        let detail: Value = serde_json::from_str(&detail).ok()?;
        same_text(&detail, text).then_some(event)
    }))
}

/// The session `session` is a sub-agent's (section 3.1): the windows read it and its episodes again.
pub(crate) fn is_subagents(c: &Connection, session: i64) -> Result<()> {
    let seq = next_seq(c)?;
    let changed = c.run(
        "UPDATE sessions SET subagent=1, seq=?2 WHERE id=?1 AND subagent=0",
        params![session, seq],
    )?;
    if changed > 0 {
        c.run(
            "UPDATE episodes SET seq=?2 WHERE session=?1",
            params![session, seq],
        )?;
    }
    Ok(())
}

/// The messages that are the session's own: what a sub-agent said is a row of the raw events and
/// never the reply of the session (sections 7.2 and 7.3).
pub(super) const OWN: &str = "json_extract(detail, '$.subagent') IS NULL";

/// The newest `message` of the session's current turn (after its newest prompt), with its
/// detail.
pub(super) fn newest_message(c: &Connection, session: i64) -> Result<Option<(i64, Value)>> {
    let found: Option<(i64, String)> = c
        .row(
            &format!(
                "SELECT id, detail FROM events WHERE session=?1 AND kind='message' AND {OWN}
                   AND id > COALESCE((SELECT MAX(id) FROM events WHERE session=?1 AND kind='prompt'), 0)
                 ORDER BY id DESC LIMIT 1"
            ),
            [session],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(found.map(|(id, detail)| (id, serde_json::from_str(&detail).unwrap_or(Value::Null))))
}

/// Whether a message's detail holds this text.
fn same_text(detail: &Value, text: &str) -> bool {
    let said = detail.get("sent").or_else(|| detail.get("text"));
    said.and_then(Value::as_str).map(str::trim) == Some(text.trim())
}

/// The newest `message` of the session's current turn with this text: the reply a transcript's
/// end of turn names. A reply a hook reported is older than the texts the transcript stored after
/// it joined them (section 3.3), so the newest message of the turn need not be the reply.
pub(super) fn turn_message_with(
    c: &Connection,
    session: i64,
    text: &str,
) -> Result<Option<(i64, Value)>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT id, detail FROM events WHERE session=?1 AND kind='message' AND {OWN}
           AND id > COALESCE((SELECT MAX(id) FROM events WHERE session=?1 AND kind='prompt'), 0)
         ORDER BY id DESC"
    ))?;
    let rows = stmt
        .query_map([session], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().find_map(|(id, detail)| {
        let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
        same_text(&detail, text).then_some((id, detail))
    }))
}

/// Whether the newest message of the turn has this text.
pub(super) fn newest_message_is(c: &Connection, session: i64, text: &str) -> Result<bool> {
    Ok(newest_message(c, session)?.is_some_and(|(_, detail)| same_text(&detail, text)))
}

/// The episode a report of the session at `at` belongs to: the newest that started at or before
/// it, as `rows::add_event` places events.
const EPISODE_AT: &str = "(SELECT id FROM episodes WHERE session=?1 AND started<=?2
                            ORDER BY started DESC, id DESC LIMIT 1)";

/// The newest `message` of the turn a report at `at` belongs to, when it has this text: the
/// reply a Claude Code `Stop` hook names, stored already by the transcript or the stream. The turn
/// is found by the report's time, so a hook that arrives after the transcript reported the next
/// instruction still finds its own turn.
pub(super) fn reply_of_turn(
    c: &Connection,
    session: i64,
    at: i64,
    text: &str,
) -> Result<Option<(i64, Value)>> {
    let found: Option<(i64, String)> = c
        .row(
            &format!(
                "SELECT id, detail FROM events WHERE session=?1 AND kind='message' AND {OWN}
                   AND episode IS {EPISODE_AT}
                 ORDER BY id DESC LIMIT 1"
            ),
            params![session, at],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(found
        .map(|(id, detail)| (id, serde_json::from_str(&detail).unwrap_or(Value::Null)))
        .filter(|(_, detail)| same_text(detail, text)))
}

/// Gives a stored message the phase a later report knows, when it has none: section 3.3 lets a
/// later report fill only fields that are still null, and the event keeps its `id` and gets a new
/// `seq`. A phase that is set already stays. Returns whether the event changed.
pub(super) fn fill_phase(c: &Connection, event: i64, detail: &Value, phase: &str) -> Result<bool> {
    if !detail.get("phase").is_none_or(Value::is_null) {
        return Ok(false);
    }
    let mut detail = detail.clone();
    detail["phase"] = json!(phase);
    let seq = next_seq(c)?;
    c.run(
        "UPDATE events SET detail=?2, seq=?3 WHERE id=?1",
        params![event, detail.to_string(), seq],
    )?;
    Ok(true)
}

/// Gives a stored message what the end of its turn tells: its phase and, with `background`, that a
/// sub-agent works on (section 9.2). It is worth more than what the `Stop` hook said, which
/// calls every reply final. Nothing is written when the message says so already.
pub(super) fn turn_ended_with(
    c: &Connection,
    event: i64,
    mut detail: Value,
    phase: &str,
    background: bool,
) -> Result<()> {
    let marked = detail["background"] == true;
    if detail["phase"] == phase && marked == background {
        return Ok(());
    }
    detail["phase"] = json!(phase);
    if background {
        detail["background"] = json!(true);
    } else if let Some(map) = detail.as_object_mut() {
        map.remove("background");
    }
    c.run(
        "UPDATE events SET detail=?2, seq=?3 WHERE id=?1",
        params![event, detail.to_string(), next_seq(c)?],
    )?;
    Ok(())
}

/// Whether the session waits for a sub-agent (section 9.2): its newest turn ended while one worked
/// in the background, none reported since, and the journal can name one that works. Of one it has no
/// row of, nobody could say when it is over. An import asks this at the end of a turn: only the newest
/// episode is read, and the rows of the sub-agents when it ended so.
pub(crate) fn waits_for_agent(c: &Connection, session: i64) -> rusqlite::Result<bool> {
    let episode: Option<i64> = c
        .prepare_cached(
            "SELECT id FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1",
        )?
        .query_row([session], |r| r.get(0))
        .optional()?;
    // The `+` has SQLite look through the events of the episode, not through all of the session. A
    // session without an instruction has no episode.
    let of = |event: &str| match episode {
        Some(_) => format!("+{event}.session=?1 AND {event}.episode=?2"),
        None => format!("{event}.session=?1 AND +{event}.episode IS ?2"),
    };
    let ended = c
        .prepare_cached(&format!(
            "SELECT m.seq, json_extract(m.detail, '$.background') IS NOT NULL
                AND NOT EXISTS(SELECT 1 FROM events e WHERE {} AND (e.at, e.id)>(m.at, m.id)
                    AND (e.kind='prompt'
                      OR e.kind='subagent' AND json_extract(e.detail, '$.phase')='end'))
             FROM events m WHERE {} AND m.kind='message'
               AND json_extract(m.detail, '$.subagent') IS NULL
             ORDER BY m.at DESC, m.id DESC LIMIT 1",
            of("e"),
            of("m")
        ))?
        .query_row(params![session, episode], |r| {
            Ok(r.get::<_, bool>(1)?.then_some(r.get::<_, i64>(0)?))
        })
        .optional()?
        .flatten();
    let Some(mut since) = ended else {
        return Ok(false);
    };
    // The end of each sub-agent. One that started and has none works.
    let mut ends: HashMap<String, i64> = HashMap::new();
    let mut stmt = c.prepare_cached(
        "SELECT json_extract(detail, '$.phase'), json_extract(detail, '$.agent'), at, seq
         FROM events WHERE workspace=(SELECT workspace FROM sessions WHERE id=?1)
           AND kind='subagent' AND session=?1 ORDER BY at DESC, id DESC",
    )?;
    let mut rows = stmt.query([session])?;
    while let Some(row) = rows.next()? {
        let (Some(phase), Some(agent)) = (
            row.get::<_, Option<String>>(0)?,
            row.get::<_, Option<String>>(1)?,
        ) else {
            continue;
        };
        if phase == "end" {
            ends.entry(agent).or_insert(row.get(2)?);
            since = since.min(row.get(3)?);
        } else if phase == "start" && !ends.contains_key(&agent) {
            return Ok(true);
        }
    }
    // One that was sent on after its end has no second start, but does something.
    let mut stmt = c.prepare_cached(
        "SELECT json_extract(detail, '$.subagent'), at FROM events
         WHERE session=?1 AND seq>?2 AND json_extract(detail, '$.subagent') IS NOT NULL
         ORDER BY seq DESC",
    )?;
    let mut rows = stmt.query([session, since])?;
    while let Some(row) = rows.next()? {
        let (agent, at): (String, i64) = (row.get(0)?, row.get(1)?);
        if ends.get(&agent).is_none_or(|end| at > *end) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether the turn a report at `at` belongs to has this text as what the agent said last while a
/// sub-agent worked on. The turn Claude Code started itself may have been told by then.
pub(super) fn is_interim(c: &Connection, session: i64, at: i64, text: &str) -> Result<bool> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT detail FROM events WHERE session=?1 AND kind='message' AND {OWN}
           AND episode IS {EPISODE_AT} AND json_extract(detail, '$.background') IS NOT NULL"
    ))?;
    let told = stmt
        .query_map(params![session, at], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(told.iter().any(|detail| {
        serde_json::from_str(detail).is_ok_and(|detail: Value| same_text(&detail, text))
    }))
}

/// The key of a message ID in the `calls` table: a message is stored once per ID (section 3.3).
fn message_key(id: &str) -> String {
    format!("message\n{id}")
}

/// The reply the `Stop` hook stored for the turn a transcript line at `at` belongs to: a final
/// message of that turn with this text that no message ID maps to yet (a hook names none).
fn stopped_reply(
    c: &Connection,
    session: i64,
    at: i64,
    text: &str,
) -> Result<Option<(i64, Value)>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT e.id, e.detail FROM events e
         WHERE e.session=?1 AND e.kind='message' AND e.episode IS {EPISODE_AT}
           AND NOT EXISTS (SELECT 1 FROM calls k
                           WHERE k.session=?1 AND k.event=e.id AND k.call LIKE ?3)
         ORDER BY e.id DESC"
    ))?;
    let rows = stmt
        .query_map(params![session, at, message_key("%")], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().find_map(|(id, detail)| {
        let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
        let ended = detail["phase"] == "final" || detail["background"] == true;
        (ended && same_text(&detail, text)).then_some((id, detail))
    }))
}

/// Whether the `Stop` hook stored the reply a stream tells at `at` with a message ID (`key`): the
/// ID maps to it from now on.
pub(super) fn take_stopped_reply(
    c: &Connection,
    session: i64,
    at: i64,
    key: &str,
    text: &str,
) -> Result<bool> {
    let Some((event, _)) = stopped_reply(c, session, at, text)? else {
        return Ok(false);
    };
    c.run(
        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, key, event],
    )?;
    Ok(true)
}

impl Journal {
    /// A reply of a Claude Code transcript that is stored already (docs/extension.md sections 3.3
    /// and 11.2): the message its ID maps to, which gets the phase the transcript now knows when it
    /// has none, or the reply the `Stop` hook stored for the same turn, which takes the ID. Returns
    /// whether the reply is stored; when it is not, the caller stores it.
    pub(crate) fn transcript_reply(
        &mut self,
        session: i64,
        at: i64,
        id: &str,
        text: &str,
        phase: Option<&str>,
        background: bool,
    ) -> Result<bool> {
        self.transact(|c| {
            let key = message_key(id);
            let mapped: Option<(i64, String)> = c
                .row(
                    "SELECT e.id, e.detail FROM calls k JOIN events e ON e.id=k.event
                     WHERE k.session=?1 AND k.call=?2",
                    params![session, key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((event, detail)) = mapped {
                if let Some(phase) = phase {
                    let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
                    // A later line may take back that a sub-agent works on.
                    if background || detail["background"] == true {
                        turn_ended_with(c, event, detail, phase, background)?;
                    } else {
                        fill_phase(c, event, &detail, phase)?;
                    }
                }
                return Ok(true);
            }
            // Text followed by a tool call is never the reply a `Stop` hook names.
            if phase == Some("commentary") && !background {
                return Ok(false);
            }
            let Some((event, detail)) = stopped_reply(c, session, at, text)? else {
                return Ok(false);
            };
            if background {
                turn_ended_with(c, event, detail, "commentary", true)?;
            }
            c.run(
                "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                params![session, key, event],
            )?;
            Ok(true)
        })
    }
}
