//! What an OTLP batch means for the journal (docs/extension.md section 21.3, "Mapping").
//!
//! Resource and record attributes name the session: `session.id` (Claude Code), `conversation.id`
//! (Codex), else `lemon.session` (a LEMON session ID); `service.name` names the tool. Log records
//! `api_request` become `usage` increments of the session's episode, counted once by request ID
//! when there is one and only as far as no other channel told them; `tool_decision` and `tool_result` fill the matching call and are otherwise
//! `telemetry` events; `user_prompt` becomes a prompt when no other channel stored it. Metrics
//! update usage only for a session whose calls no other channel told. Spans become `telemetry`
//! events. Records without a known session go to the day's `other` session labeled by
//! `service.name`.
//!
//! The journal's own row helpers are private to `journal`, so this module writes the rows it needs
//! in SQL, through the journal's connection and in one transaction per batch (as `mcp/store.rs`
//! does).
use super::State;
use crate::{
    api::{ErrorKind, fail},
    flow::live::day_of,
    journal::Shared,
    usage::store::{Extras, Increment, METRIC, Recorded, record, told},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

/// Which endpoint a batch came to.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Signal {
    Logs,
    Metrics,
    Traces,
}

/// The last value of each cumulative metric series, to turn it into increments.
#[derive(Default)]
pub(super) struct MetricMemory {
    last: HashMap<String, f64>,
}

/// Records of one batch that are looked at; the rest is ignored.
const MAX_RECORDS: usize = 5000;
/// Attributes kept on a telemetry event, and the longest value kept.
const MAX_ATTRIBUTES: usize = 40;
const MAX_VALUE: usize = 500;
/// A prompt that another channel stored this recently is the same prompt.
const SAME_PROMPT_MS: i64 = 30_000;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Applies one batch. A failure of the journal drops the batch: the sender has been told 200 only
/// for what was understood, and the journal keeps its own consistency.
pub(super) fn apply(state: &State, signal: Signal, doc: &Value) {
    let shared: &Shared = &state.shared;
    let result = shared.with(|j| {
        j.transact(|c| batch(c, state, signal, doc, now_ms()))
            .map_err(|_| fail(ErrorKind::Internal, "The batch could not be stored"))
    });
    let _ = result;
}

fn batch(c: &Connection, state: &State, signal: Signal, doc: &Value, now: i64) -> Result<()> {
    let mut seen = 0usize;
    match signal {
        Signal::Logs => {
            for resource in list(doc, "resourceLogs") {
                let base = attributes(resource.pointer("/resource/attributes"));
                for scope in list(resource, "scopeLogs") {
                    for record in list(scope, "logRecords") {
                        seen += 1;
                        if seen > MAX_RECORDS {
                            return Ok(());
                        }
                        log_record(c, state, &base, record, now)?;
                    }
                }
            }
        }
        Signal::Traces => {
            for resource in list(doc, "resourceSpans") {
                let base = attributes(resource.pointer("/resource/attributes"));
                for scope in list(resource, "scopeSpans") {
                    for span in list(scope, "spans") {
                        seen += 1;
                        if seen > MAX_RECORDS {
                            return Ok(());
                        }
                        span_record(c, state, &base, span, now)?;
                    }
                }
            }
        }
        Signal::Metrics => {
            let mut groups: Vec<Group> = Vec::new();
            for resource in list(doc, "resourceMetrics") {
                let base = attributes(resource.pointer("/resource/attributes"));
                for scope in list(resource, "scopeMetrics") {
                    for metric in list(scope, "metrics") {
                        seen += 1;
                        if seen > MAX_RECORDS {
                            break;
                        }
                        metric_points(c, state, &base, metric, now, &mut groups)?;
                    }
                }
            }
            for group in groups {
                record_group(c, group)?;
            }
        }
    }
    Ok(())
}

fn list<'a>(value: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    value
        .get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

// ------------------------------------------------------------------ attributes

/// An OTLP `AnyValue` as plain JSON.
fn any_value(value: &Value) -> Value {
    if let Some(text) = value.get("stringValue").and_then(Value::as_str) {
        return Value::String(text.to_owned());
    }
    if let Some(int) = value.get("intValue") {
        let parsed = int
            .as_i64()
            .or_else(|| int.as_str().and_then(|t| t.parse().ok()));
        return parsed.map_or(Value::Null, Value::from);
    }
    if let Some(double) = value.get("doubleValue") {
        let parsed = double
            .as_f64()
            .or_else(|| double.as_str().and_then(|t| t.parse().ok()));
        return parsed.map_or(Value::Null, Value::from);
    }
    if let Some(flag) = value.get("boolValue").and_then(Value::as_bool) {
        return Value::Bool(flag);
    }
    if let Some(items) = value
        .pointer("/arrayValue/values")
        .and_then(Value::as_array)
    {
        return Value::Array(items.iter().map(any_value).collect());
    }
    if let Some(pairs) = value.pointer("/kvlistValue/values") {
        return Value::Object(attributes(Some(pairs)));
    }
    Value::Null
}

/// `[{ key, value }]` as an object. Later keys win.
fn attributes(list: Option<&Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for pair in list.and_then(Value::as_array).into_iter().flatten() {
        if let Some(key) = pair.get("key").and_then(Value::as_str) {
            out.insert(
                key.to_owned(),
                pair.get("value").map_or(Value::Null, any_value),
            );
        }
    }
    out
}

fn merged(base: &Map<String, Value>, record: &Value) -> Map<String, Value> {
    let mut all = base.clone();
    all.extend(attributes(record.get("attributes")));
    all
}

fn text<'a>(attrs: &'a Map<String, Value>, names: &[&str]) -> Option<&'a str> {
    names
        .iter()
        .find_map(|name| attrs.get(*name).and_then(Value::as_str))
        .filter(|t| !t.is_empty())
}

/// A count under any of `names`: a number, or a number written as text.
fn count(attrs: &Map<String, Value>, names: &[&str]) -> i64 {
    names
        .iter()
        .find_map(|name| match attrs.get(*name)? {
            Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
            Value::String(t) => t.trim().parse::<f64>().ok().map(|f| f as i64),
            _ => None,
        })
        .unwrap_or(0)
}

fn decimal(attrs: &Map<String, Value>, names: &[&str]) -> Option<f64> {
    names.iter().find_map(|name| match attrs.get(*name)? {
        Value::Number(n) => n.as_f64(),
        Value::String(t) => t.trim().parse().ok(),
        _ => None,
    })
}

/// A time as Unix nanoseconds (a string or a number) in milliseconds.
fn millis(value: Option<&Value>) -> Option<i64> {
    let nanos = match value? {
        Value::String(t) => t.trim().parse::<u128>().ok()?,
        Value::Number(n) => u128::from(n.as_u64()?),
        _ => return None,
    };
    (nanos > 0).then(|| i64::try_from(nanos / 1_000_000).unwrap_or(i64::MAX))
}

fn cut(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn line(text: &str, max: usize) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        flat
    } else {
        let mut short: String = flat.chars().take(max.saturating_sub(1)).collect();
        short.push('…');
        short
    }
}

/// The attributes a telemetry event keeps: at most 40, the values cut.
fn kept(attrs: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    for (key, value) in attrs.iter().take(MAX_ATTRIBUTES) {
        let value = match value {
            Value::String(t) => Value::String(cut(t, MAX_VALUE)),
            Value::Array(_) | Value::Object(_) => Value::String(cut(&value.to_string(), MAX_VALUE)),
            other => other.clone(),
        };
        out.insert(cut(key, 100), value);
    }
    Value::Object(out)
}

fn hash_hex(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    hex::encode(&hash.finalize()[..12])
}

// ------------------------------------------------------------------ sessions

/// Where a record belongs.
#[derive(Clone)]
struct Target {
    session: i64,
    actor: String,
    /// The record named no session the journal knows.
    unnamed: bool,
}

fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

fn episode_at(c: &Connection, session: i64, at: i64) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM episodes WHERE session=?1 AND started<=?2
         ORDER BY started DESC, id DESC LIMIT 1",
        params![session, at],
        |r| r.get(0),
    )
    .optional()?)
}

fn actor_of(c: &Connection, session: i64) -> Result<Option<String>> {
    Ok(
        c.query_row("SELECT actor FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })
        .optional()?,
    )
}

/// The session the attributes name: `session.id` (Claude Code), `conversation.id` (Codex) or
/// `lemon.session` (a LEMON session ID); the agent's own ID finds an agent session whichever
/// tool reported it first (section 3.3).
fn known_session(c: &Connection, attrs: &Map<String, Value>) -> Result<Option<Target>> {
    let found = |id: i64, actor: String| Target {
        session: id,
        actor,
        unnamed: false,
    };
    for (key, preferred) in [("session.id", "claude-code"), ("conversation.id", "codex")] {
        let Some(id) = text(attrs, &[key]) else {
            continue;
        };
        let row: Option<(i64, String)> = c
            .query_row(
                "SELECT id, actor FROM sessions
                 WHERE agent_session=?1 AND actor IN ('claude-code', 'codex', 'cursor')
                 ORDER BY (actor=?2) DESC, id LIMIT 1",
                params![id, preferred],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, actor)) = row {
            return Ok(Some(found(id, actor)));
        }
    }
    let lemon = attrs.get("lemon.session").and_then(|v| match v {
        Value::Number(n) => n.as_i64(),
        Value::String(t) => t.trim().parse().ok(),
        _ => None,
    });
    if let Some(id) = lemon
        && let Some(actor) = actor_of(c, id)?
    {
        return Ok(Some(found(id, actor)));
    }
    Ok(None)
}

/// The day's `other` session labeled `service`, in the workspace that changed last. `None` when
/// the journal has no workspace yet: there is nowhere to put the record.
fn day_session(c: &Connection, service: &str, at: i64) -> Result<Option<Target>> {
    let workspace: Option<String> = c
        .query_row(
            "SELECT id FROM workspaces ORDER BY seq DESC, rowid DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let Some(workspace) = workspace else {
        return Ok(None);
    };
    let (from, to) = day_of(c, at);
    let found: Option<i64> = c
        .query_row(
            "SELECT id FROM sessions WHERE workspace=?1 AND actor='other' AND tool=?2
               AND started>=?3 AND started<?4 AND origin='ingest' AND agent_session IS NULL
             ORDER BY id DESC LIMIT 1",
            params![workspace, service, from, to],
            |r| r.get(0),
        )
        .optional()?;
    let target = |session: i64| Target {
        session,
        actor: "other".to_owned(),
        unnamed: true,
    };
    if let Some(id) = found {
        return Ok(Some(target(id)));
    }
    let number: i64 = c.query_row(
        "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
        [&workspace],
        |r| r.get(0),
    )?;
    let seq = next_seq(c)?;
    let title = format!("Telemetry from {}", line(service, 60));
    c.execute(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, day, seq)
         VALUES (?1, 'other', ?2, NULL, ?3, ?4, 1, NULL, '', NULL, 'running', ?5, ?5, NULL,
           0, 0, 0, 0, '[]', 0, 'ingest', NULL, ?6, ?7)",
        params![
            workspace,
            service,
            number,
            title,
            at,
            at.div_euclid(86_400_000),
            seq
        ],
    )?;
    let id = c.last_insert_rowid();
    c.execute(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (?1, ?2, ?3, 'other', ?4, NULL, NULL, 'running', ?5, NULL, 0, 0, 0, '[]', 0, ?6)",
        params![number, workspace, id, title, at, seq],
    )?;
    channel(c, id)?;
    Ok(Some(target(id)))
}

/// Notes that the telemetry channel reported a session (section 3.3).
fn channel(c: &Connection, session: i64) -> Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq)
         VALUES (?1, 'otlp', (SELECT value FROM meta WHERE key='seq'))",
        params![session],
    )?;
    Ok(())
}

/// The session a record is for: the one it names, else the day's `other` session of its service.
fn target_of(
    c: &Connection,
    state: &State,
    attrs: &Map<String, Value>,
    at: i64,
) -> Result<Option<Target>> {
    if let Some(found) = known_session(c, attrs)? {
        channel(c, found.session)?;
        return Ok(Some(found));
    }
    // The host of a window keeps nothing of a conversation that did not call LEMON
    // (docs/desktop.md section 6.8), and one it knows would have been found.
    if state.shared.called_only() {
        return Ok(None);
    }
    let service = text(attrs, &["service.name"]).unwrap_or("telemetry");
    let mut target = day_session(c, service, at)?;
    // A record with a session ID that nobody has reported yet is told apart in its attributes.
    if let Some(target) = target.as_mut() {
        target.unnamed = true;
    }
    Ok(target)
}

/// Gives the session the `seq` of this change, so that clients reading by `seq` see it.
fn touch(c: &Connection, session: i64, at: i64) -> Result<()> {
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE sessions SET updated=MAX(updated, ?2), seq=?3 WHERE id=?1",
        params![session, at, seq],
    )?;
    Ok(())
}

/// Stores an event of `session`. Returns its ID.
fn add_event(
    c: &Connection,
    target: &Target,
    at: i64,
    kind: &str,
    summary: &str,
    detail: &Value,
) -> Result<i64> {
    let workspace: String = c.query_row(
        "SELECT workspace FROM sessions WHERE id=?1",
        [target.session],
        |r| r.get(0),
    )?;
    let episode = episode_at(c, target.session, at)?;
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, '[]', ?9, NULL, NULL, NULL)",
        params![
            seq,
            workspace,
            target.session,
            episode,
            at,
            target.actor,
            kind,
            line(summary, 140),
            detail.to_string()
        ],
    )?;
    touch(c, target.session, at)?;
    Ok(seq)
}

fn telemetry(c: &Connection, target: &Target, at: i64, name: &str, attrs: Value) -> Result<()> {
    telemetry_event(c, target, at, name, attrs).map(drop)
}

fn telemetry_event(
    c: &Connection,
    target: &Target,
    at: i64,
    name: &str,
    attrs: Value,
) -> Result<i64> {
    add_event(
        c,
        target,
        at,
        "telemetry",
        &format!("Telemetry: {name}"),
        &json!({"kind": "telemetry", "name": name, "attributes": attrs}),
    )
}

// ------------------------------------------------------------------ logs

/// `claude_code.api_request` and `codex.api_request` are both `api_request`.
fn base_name(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or(name)
}

fn log_record(
    c: &Connection,
    state: &State,
    base: &Map<String, Value>,
    record: &Value,
    now: i64,
) -> Result<()> {
    let mut attrs = merged(base, record);
    let name = record
        .get("eventName")
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty())
        .or_else(|| text(&attrs, &["event.name"]))
        .or_else(|| {
            record
                .pointer("/body/stringValue")
                .and_then(Value::as_str)
                .filter(|b| !b.contains(' ') && b.len() < 100)
        })
        .unwrap_or("log")
        .to_owned();
    let at = millis(record.get("timeUnixNano"))
        .or_else(|| millis(record.get("observedTimeUnixNano")))
        .unwrap_or(now);
    if let Some(body) = record.pointer("/body/stringValue").and_then(Value::as_str) {
        attrs
            .entry("body".to_owned())
            .or_insert_with(|| Value::String(cut(body, MAX_VALUE)));
    }
    let Some(target) = target_of(c, state, &attrs, at)? else {
        return Ok(());
    };
    match base_name(&name) {
        "api_request" => usage_of(c, &target, &attrs, record, at, &name),
        "sse_event" if text(&attrs, &["event.kind"]) == Some("response.completed") => {
            usage_of(c, &target, &attrs, record, at, &name)
        }
        "tool_decision" | "tool_result" => tool_call(c, &target, &attrs, at, &name),
        "user_prompt" => user_prompt(c, &target, &attrs, at, &name),
        _ => telemetry(c, &target, at, &name, kept(&attrs)),
    }
}

/// The names under which agents put the counts of a request.
const INPUT: &[&str] = &[
    "input_tokens",
    "input_token_count",
    "gen_ai.usage.input_tokens",
];
const OUTPUT: &[&str] = &[
    "output_tokens",
    "output_token_count",
    "gen_ai.usage.output_tokens",
];
const CACHE_READ: &[&str] = &[
    "cache_read_tokens",
    "cache_read_input_tokens",
    "cached_token_count",
    "cached_input_tokens",
];
const CACHE_WRITE: &[&str] = &[
    "cache_creation_tokens",
    "cache_creation_input_tokens",
    "cache_write_tokens",
];
const REASONING: &[&str] = &["reasoning_tokens", "reasoning_token_count"];

/// The request IDs agents attach to an `api_request`.
const REQUEST_ID: &[&str] = &[
    "message.id",
    "message_id",
    "request_id",
    "request.id",
    "x-request-id",
    "response.id",
];

fn usage_of(
    c: &Connection,
    target: &Target,
    attrs: &Map<String, Value>,
    record: &Value,
    at: i64,
    name: &str,
) -> Result<()> {
    let mut increment = Increment {
        input: count(attrs, INPUT),
        output: count(attrs, OUTPUT),
        cache_read: count(attrs, CACHE_READ),
        cache_write: count(attrs, CACHE_WRITE),
        reasoning: count(attrs, REASONING),
        cost_usd: decimal(attrs, &["cost_usd", "cost"]),
        model: text(
            attrs,
            &["model", "gen_ai.request.model", "gen_ai.response.model"],
        )
        .map(|m| cut(m, 200)),
        ..Increment::default()
    };
    // Codex counts the cached input within the input (section 17.1).
    if name.starts_with("codex.") || target.actor == "codex" {
        increment.input = (increment.input - increment.cache_read).max(0);
    }
    // A model call is counted once: by its request ID when it has one, else by what it says.
    let key = match text(attrs, REQUEST_ID) {
        Some(id) => format!("telemetry\n{id}"),
        None => hash_hex(&[
            "telemetry",
            &record
                .get("timeUnixNano")
                .map(Value::to_string)
                .unwrap_or_default(),
            increment.model.as_deref().unwrap_or(""),
            &increment.input.to_string(),
            &increment.output.to_string(),
            &increment.cache_read.to_string(),
            &increment.cache_write.to_string(),
        ]),
    };
    if increment.is_empty() {
        // A request without counts is only a fact.
        return telemetry(c, target, at, name, kept(attrs));
    }
    if increment.cost_usd.is_some_and(|cost| cost < 0.0) {
        increment.cost_usd = None;
    }
    // The agent's own channels come first: a call they told gets what they lack from telemetry.
    if told(c, target.session, &key, &increment, at)? {
        return Ok(());
    }
    match record_for(c, target, at, "otlp", &key, &increment)? {
        Recorded::Added(_) | Recorded::Duplicate | Recorded::NoSession => {}
    }
    Ok(())
}

fn record_for(
    c: &Connection,
    target: &Target,
    at: i64,
    source: &str,
    key: &str,
    increment: &Increment,
) -> Result<Recorded> {
    record(
        c,
        target.session,
        at,
        source,
        Some(key),
        increment,
        &Extras::default(),
    )
}

/// `tool_decision` and `tool_result`: they fill the call they name (by `tool_use_id` or call ID),
/// and are a `telemetry` event when no call matches. A call that a decision says nobody allowed is
/// declined as every channel declines one (`journal::call_refused`), also when it comes later.
fn tool_call(
    c: &Connection,
    target: &Target,
    attrs: &Map<String, Value>,
    at: i64,
    name: &str,
) -> Result<()> {
    let call = text(
        attrs,
        &["tool_use_id", "call_id", "tool.call_id", "call.id"],
    );
    let event: Option<(i64, String)> = match call {
        Some(call) => c
            .query_row(
                "SELECT e.id, e.detail FROM calls k JOIN events e ON e.id=k.event
                 WHERE k.session=?1 AND k.call=?2",
                params![target.session, call],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?,
        None => None,
    };
    let rejected = base_name(name) == "tool_decision"
        && text(attrs, &["decision"]).is_some_and(|d| matches!(d, "reject" | "denied"));
    let Some((id, stored)) = event else {
        let told = telemetry_event(c, target, at, name, kept(attrs))?;
        if let Some(call) = call.filter(|_| rejected) {
            crate::journal::refused_early(c, target.session, call, told)?;
        }
        return Ok(());
    };
    let mut detail: Value = serde_json::from_str(&stored).unwrap_or(Value::Null);
    let mut changed = false;
    // A field of the event that is still null (section 3.3) is filled; nothing is overwritten.
    if let Some(ms) = decimal(attrs, &["duration_ms", "duration"])
        && detail.get("durationMs").is_some_and(Value::is_null)
    {
        detail["durationMs"] = Value::from(ms as i64);
        changed = true;
    }
    if changed {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE events SET detail=?2, seq=?3 WHERE id=?1",
            params![id, detail.to_string(), seq],
        )?;
        touch(c, target.session, at)?;
    }
    if let Some(call) = call.filter(|_| rejected) {
        crate::journal::call_refused(c, target.session, call, text(attrs, &["source"]))?;
    }
    Ok(())
}

/// `user_prompt`: the prompt of the person, when its text was exported and no other channel stored
/// it (a prompt of the same text a moment ago is the same instruction, section 3.3).
fn user_prompt(
    c: &Connection,
    target: &Target,
    attrs: &Map<String, Value>,
    at: i64,
    name: &str,
) -> Result<()> {
    let body = text(attrs, &["prompt", "prompt.text"]).filter(|t| *t != "<REDACTED>");
    let Some(body) = body.filter(|_| !target.unnamed && target.actor != "other") else {
        return telemetry(c, target, at, name, kept(attrs));
    };
    let telemetry = crate::journal::Channel::Telemetry;
    let known = crate::journal::known_prompt(c, target.session, body, at, telemetry)?.is_some()
        || c.query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE session=?1 AND kind='prompt'
           AND ABS(at-?2)<=?3 AND COALESCE(json_extract(detail, '$.sent'), json_extract(detail, '$.text'))=?4)",
            params![target.session, at, SAME_PROMPT_MS, body],
            |r| r.get(0),
        )?;
    if known {
        return Ok(());
    }
    let (workspace, number, titled, any): (String, i64, bool, bool) = c.query_row(
        "SELECT workspace, number, title_set, EXISTS(SELECT 1 FROM episodes WHERE session=?1)
         FROM sessions WHERE id=?1",
        [target.session],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let number = if any {
        c.query_row(
            "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
            [&workspace],
            |r| r.get(0),
        )?
    } else {
        number
    };
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE episodes SET state='done', ended=?2, seq=?3 WHERE session=?1 AND state='running'",
        params![target.session, at, seq],
    )?;
    let title = line(body.lines().next().unwrap_or(""), 80);
    c.execute(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'agent-ui', 'running', ?7, NULL, 0, 0, 0, '[]', 0, ?6)",
        params![
            number,
            workspace,
            target.session,
            target.actor,
            title,
            seq,
            at
        ],
    )?;
    let episode = c.last_insert_rowid();
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'prompt', ?7, NULL, '[]', ?8, NULL, NULL, NULL)",
        params![
            seq,
            workspace,
            target.session,
            episode,
            at,
            target.actor,
            line(&format!("Prompt: {}", line(body, 120)), 140),
            json!({"kind": "prompt", "text": cut(body, 20_000), "via": "agent-ui"}).to_string()
        ],
    )?;
    let new_title = (!titled && !title.is_empty()).then_some(title);
    let next = next_seq(c)?;
    c.execute(
        "UPDATE sessions SET prompts=prompts+1, updated=MAX(updated, ?2), seq=?3,
           title=COALESCE(?4, title), title_set=CASE WHEN ?4 IS NULL THEN title_set ELSE 1 END
         WHERE id=?1",
        params![target.session, at, next, new_title],
    )?;
    Ok(())
}

// ------------------------------------------------------------------ spans

fn span_record(
    c: &Connection,
    state: &State,
    base: &Map<String, Value>,
    span: &Value,
    now: i64,
) -> Result<()> {
    let mut attrs = merged(base, span);
    let start = millis(span.get("startTimeUnixNano"));
    let end = millis(span.get("endTimeUnixNano"));
    let at = start.or(end).unwrap_or(now);
    let name = span
        .get("name")
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty())
        .unwrap_or("span")
        .to_owned();
    let status = match span.pointer("/status/code") {
        Some(Value::Number(n)) => match n.as_i64() {
            Some(1) => "ok",
            Some(2) => "error",
            _ => "unset",
        },
        Some(Value::String(t)) if t.contains("OK") => "ok",
        Some(Value::String(t)) if t.contains("ERROR") => "error",
        _ => "unset",
    };
    attrs.insert(
        "durationMs".to_owned(),
        match (start, end) {
            (Some(s), Some(e)) if e >= s => Value::from(e - s),
            _ => Value::Null,
        },
    );
    attrs.insert("status".to_owned(), Value::String(status.to_owned()));
    let Some(target) = target_of(c, state, &attrs, at)? else {
        return Ok(());
    };
    telemetry(c, &target, at, &name, kept(&attrs))
}

// ------------------------------------------------------------------ metrics

/// The usage of one session, model and moment, gathered from the data points of a batch.
struct Group {
    target: Target,
    at: i64,
    key: String,
    increment: Increment,
}

fn token_kind(kind: &str) -> Option<&'static str> {
    match kind
        .to_ascii_lowercase()
        .replace(['_', '-', ' '], "")
        .as_str()
    {
        "input" => Some("input"),
        "output" => Some("output"),
        "cacheread" | "cachedinput" | "cached" => Some("cacheRead"),
        "cachecreation" | "cachewrite" | "cachecreationinput" => Some("cacheWrite"),
        "reasoning" => Some("reasoning"),
        _ => None,
    }
}

fn metric_points(
    c: &Connection,
    state: &State,
    base: &Map<String, Value>,
    metric: &Value,
    now: i64,
    groups: &mut Vec<Group>,
) -> Result<()> {
    let name = metric.get("name").and_then(Value::as_str).unwrap_or("");
    let lower = name.to_ascii_lowercase();
    let tokens = lower.contains("token") && lower.contains("usage");
    let cost = lower.contains("cost") && lower.contains("usage");
    if !tokens && !cost {
        return Ok(());
    }
    let series = metric.get("sum").or_else(|| metric.get("gauge"));
    let cumulative = series
        .and_then(|s| s.get("aggregationTemporality"))
        .is_some_and(|t| t == 2 || t.as_str().is_some_and(|t| t.ends_with("CUMULATIVE")));
    for point in series.into_iter().flat_map(|s| list(s, "dataPoints")) {
        let attrs = merged(base, point);
        let at = millis(point.get("timeUnixNano")).unwrap_or(now);
        // Only a session the journal knows has calls to prefer: the stream's, the transcript's or
        // the per-request logs.
        let Some(target) = known_session(c, &attrs)? else {
            continue;
        };
        let called: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM usage_events WHERE session=?1 AND source<>?2)",
            params![target.session, METRIC],
            |r| r.get(0),
        )?;
        if called {
            continue;
        }
        let value = point
            .get("asDouble")
            .and_then(Value::as_f64)
            .or_else(|| {
                point.get("asInt").and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_str().and_then(|t| t.parse().ok()))
                })
            })
            .unwrap_or(0.0);
        let model = text(&attrs, &["model"]).map(|m| cut(m, 200));
        let kind = if tokens {
            match text(&attrs, &["type", "token.type"]).and_then(token_kind) {
                Some(kind) => kind,
                None => continue,
            }
        } else {
            "cost"
        };
        let series_key = format!(
            "{}|{}|{}|{}",
            target.session,
            lower,
            kind,
            model.as_deref().unwrap_or("")
        );
        let delta = if cumulative {
            let mut memory = state
                .metrics
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = memory.last.insert(series_key.clone(), value).unwrap_or(0.0);
            if value >= before {
                value - before
            } else {
                value
            }
        } else {
            value
        };
        if delta <= 0.0 {
            continue;
        }
        let group_key = format!(
            "metric\n{}\n{}\n{}",
            target.session,
            model.as_deref().unwrap_or(""),
            at
        );
        let position = match groups.iter().position(|g| g.key == group_key) {
            Some(position) => position,
            None => {
                groups.push(Group {
                    target: target.clone(),
                    at,
                    key: group_key,
                    increment: Increment {
                        model: model.clone(),
                        ..Increment::default()
                    },
                });
                groups.len() - 1
            }
        };
        let inc = &mut groups[position].increment;
        let whole = delta.round() as i64;
        match kind {
            "input" => inc.input += whole,
            "output" => inc.output += whole,
            "cacheRead" => inc.cache_read += whole,
            "cacheWrite" => inc.cache_write += whole,
            "reasoning" => inc.reasoning += whole,
            _ => inc.cost_usd = Some(inc.cost_usd.unwrap_or(0.0) + delta),
        }
    }
    Ok(())
}

fn record_group(c: &Connection, group: Group) -> Result<()> {
    if group.increment.is_empty() {
        return Ok(());
    }
    record_for(
        c,
        &group.target,
        group.at,
        METRIC,
        &group.key,
        &group.increment,
    )?;
    Ok(())
}
