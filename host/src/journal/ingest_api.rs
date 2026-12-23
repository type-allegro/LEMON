//! `journal.ingest`, events of an external tool (docs/extension.md section 21.1).
//!
//! `{ workspace, tool, session, events, change }` stores the events as actor `other` with `tool`
//! as the label: one session per `(workspace, tool, session)`, one episode per `prompt` event (a
//! session without a prompt has one episode). `edit` names a file whose current content becomes a
//! version with confidence `exact`; `step` becomes a step with provenance `claim`. The method is
//! local only (the router refuses it on a remote connection) and repeats by `change` (the same ID
//! with the same params returns the stored result and stores nothing; other params are `conflict`).
//!
//! Two kinds are added for the `lemon` command, which has no other method to call:
//! - `usage` carries a `result` line of `cursor-agent -p --output-format stream-json` (`lemon
//!   cursor-stream`) and records its usage into the matching Cursor session through
//!   `usage::cursor::apply` (docs/extension.md section 17.2);
//! - `note` is `lemon note`: `detail { key, value, why?, paths? }` becomes an assumption of the
//!   session, as `lemon-host note` does (section 4.9).
//!
//! `KEYS` is what LEMON reads of the `detail` of each kind. A key it does not read, or a value of
//! another type, refuses the whole call before anything is stored: a caller that says `exit` for
//! `exitCode` hears it, and no result is lost in silence.
use super::{
    Journal, Shared,
    checks::{CheckResult, check_result},
    confidence::{self, Exact},
    internal,
    model::Check,
    paths::{self, Resolved},
    rows::{
        self, Ep, MAX_TEXT, NewEp, NewEvent, add_event, create_ep, next_seq, save_ep, sha256,
        store_version,
    },
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail},
    coded,
    coded::Coded,
    domain::valid_id,
    rpc::call as rpc_call,
    usage::{self, store::Recorded},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{fs, path::Path};

/// Events of one call, at most.
const MAX_EVENTS: usize = 100;
/// The longest tool label and session ID.
const MAX_TOOL: usize = 64;
const MAX_SESSION: usize = 200;
/// The longest text a caller sends for one event, in characters, and its detail in bytes.
const MAX_SUMMARY: usize = 20_000;
const MAX_DETAIL: usize = 256 * 1024;
const MAX_FILES: usize = 100;
const MAX_PATH: usize = 1000;

const KINDS: [&str; 8] = [
    "prompt", "message", "command", "tool", "step", "edit", "usage", "note",
];
/// What a value of a detail must be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Wants {
    Text,
    Whole,
    /// Milliseconds.
    Time,
    Flag,
    /// `final` or `commentary`.
    Phase,
    Texts,
    /// The value as it is.
    Any,
}

impl Wants {
    /// The refusal of a value of another type at `key`.
    fn missed(self, kind: &str, key: &str) -> Coded {
        let args = json!({ "kind": kind, "key": key });
        let must = |be: &str| format!("In the detail of a {kind} event, \"{key}\" must be {be}.");
        match self {
            Wants::Text | Wants::Any => {
                coded!("journal.refused.detailText", args, must("text"))
            }
            Wants::Whole => coded!("journal.refused.detailWhole", args, must("a whole number")),
            Wants::Time => coded!(
                "journal.refused.detailTime",
                args,
                must("a whole number of milliseconds, 0 or more")
            ),
            Wants::Flag => coded!("journal.refused.detailFlag", args, must("true or false")),
            Wants::Phase => coded!(
                "journal.refused.detailPhase",
                args,
                must("\"final\" or \"commentary\"")
            ),
            Wants::Texts => coded!("journal.refused.detailList", args, must("a list of texts")),
        }
    }
}

/// The keys LEMON reads in the detail of each kind, in the order of the table of section 21.1. The
/// help of `lemon log` and the README of the SDK list the same (`tests/ext/cli.test.mjs`).
const KEYS: [(&str, &[(&str, Wants)]); 8] = [
    ("prompt", &[("text", Wants::Text)]),
    ("message", &[("text", Wants::Text), ("phase", Wants::Phase)]),
    (
        "command",
        &[
            ("command", Wants::Text),
            ("exitCode", Wants::Whole),
            ("failed", Wants::Flag),
            ("output", Wants::Text),
            ("durationMs", Wants::Time),
        ],
    ),
    (
        "tool",
        &[
            ("name", Wants::Text),
            ("input", Wants::Any),
            ("failed", Wants::Flag),
        ],
    ),
    ("step", &[("stepKind", Wants::Text)]),
    ("edit", &[]),
    (
        "note",
        &[
            ("key", Wants::Text),
            ("value", Wants::Text),
            ("why", Wants::Text),
            ("paths", Wants::Texts),
        ],
    ),
    ("usage", &[("line", Wants::Any)]),
];

const STEP_KINDS: [&str; 10] = [
    "plan",
    "hypothesis",
    "cause",
    "decision",
    "verify",
    "next",
    "progress",
    "fixed",
    "blocked",
    "done",
];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Params {
    workspace: String,
    tool: String,
    session: String,
    events: Vec<Incoming>,
    change: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Incoming {
    kind: String,
    #[serde(default)]
    summary: String,
    at: Option<i64>,
    detail: Option<Value>,
    files: Option<Vec<String>>,
}

/// Answers `journal.ingest`. It is local only; the router refuses it on a remote connection.
pub(super) fn call(shared: &Shared, params: &Value, now: i64) -> ApiResult<Value> {
    rpc_call(params, |p: Params| shared.with(|j| j.ingest(&p, now)))
}

fn invalid(message: &str) -> ApiError {
    fail(ErrorKind::Invalid, message)
}

fn chars(text: &str) -> usize {
    text.chars().count()
}

fn plain(text: &str) -> bool {
    !text.trim().is_empty() && !text.chars().any(char::is_control)
}

/// Refuses a detail with a key LEMON does not read for `kind`, or a value of another type than it
/// reads. A key whose value is null was not told.
fn check_detail(kind: &str, detail: &Map<String, Value>) -> ApiResult<()> {
    let keys = KEYS
        .iter()
        .find(|(k, _)| *k == kind)
        .map_or(&[][..], |k| k.1);
    let refuse = |said| Err(crate::api::refuse(ErrorKind::Invalid, said));
    let known = |key: &str| keys.iter().any(|(k, _)| *k == key);
    if let Some(key) = detail.keys().find(|key| !known(key)) {
        let key = super::ingest::cut(key, 60);
        if keys.is_empty() {
            return refuse(coded!(
                "journal.refused.detailNoKeys",
                json!({ "kind": kind, "key": key }),
                format!(
                    "LEMON does not read \"{key}\" in the detail of an {kind} event. It reads no \
                     key there."
                )
            ));
        }
        let list: Vec<&str> = keys.iter().map(|(k, _)| *k).collect();
        let list = list.join(", ");
        return refuse(coded!(
            "journal.refused.detailKey",
            json!({ "kind": kind, "key": key, "keys": list }),
            format!(
                "LEMON does not read \"{key}\" in the detail of a {kind} event. It reads: {list}."
            )
        ));
    }
    for (key, wants) in keys {
        let Some(value) = detail.get(*key).filter(|v| !v.is_null()) else {
            continue;
        };
        let fits = match wants {
            Wants::Any => true,
            Wants::Text => value.is_string(),
            Wants::Whole => value.is_i64(),
            Wants::Time => value.as_i64().is_some_and(|ms| ms >= 0),
            Wants::Flag => value.is_boolean(),
            Wants::Phase => matches!(value.as_str(), Some("final" | "commentary")),
            Wants::Texts => value
                .as_array()
                .is_some_and(|list| list.iter().all(Value::is_string)),
        };
        if !fits {
            return refuse(wants.missed(kind, key));
        }
    }
    Ok(())
}

fn validate(p: &Params) -> ApiResult<()> {
    if !valid_id(&p.change) {
        return Err(invalid("The change ID is not valid."));
    }
    if !plain(&p.tool) || chars(&p.tool) > MAX_TOOL {
        return Err(invalid("The tool is not valid."));
    }
    if !plain(&p.session) || chars(&p.session) > MAX_SESSION {
        return Err(invalid("The session is not valid."));
    }
    if p.events.is_empty() || p.events.len() > MAX_EVENTS {
        return Err(invalid("A call carries 1 to 100 events."));
    }
    if !Path::new(&p.workspace).is_absolute() {
        return Err(invalid("The workspace is not an absolute folder path."));
    }
    let usage = p.events.iter().filter(|e| e.kind == "usage").count();
    if usage != 0 && (usage != p.events.len() || p.tool != "cursor") {
        return Err(invalid("A usage event belongs to a Cursor stream alone."));
    }
    for event in &p.events {
        if !KINDS.contains(&event.kind.as_str()) {
            return Err(invalid("The kind of an event is not valid."));
        }
        if chars(&event.summary) > MAX_SUMMARY {
            return Err(invalid("The summary of an event is too long."));
        }
        let wants_text = matches!(
            event.kind.as_str(),
            "prompt" | "message" | "command" | "tool" | "step"
        );
        if wants_text && event.summary.trim().is_empty() {
            return Err(invalid("An event needs a summary."));
        }
        if event.at.is_some_and(|at| at < 0) {
            return Err(invalid("The time of an event is not valid."));
        }
        match &event.detail {
            None | Some(Value::Null) => {}
            Some(Value::Object(map)) => {
                if Value::Object(map.clone()).to_string().len() > MAX_DETAIL {
                    return Err(invalid("The detail of an event is too large."));
                }
                check_detail(&event.kind, map)?;
            }
            Some(_) => return Err(invalid("The detail of an event is an object.")),
        }
        let files = event.files.as_deref().unwrap_or_default();
        if files.len() > MAX_FILES || files.iter().any(|f| !plain(f) || chars(f) > MAX_PATH) {
            return Err(invalid("The files of an event are not valid."));
        }
        if event.kind == "edit" && files.is_empty() {
            return Err(invalid("An edit names its files."));
        }
        if event.kind == "note" && note_of(event).is_none() {
            return Err(invalid("A note needs a key and a value."));
        }
        if event.kind == "usage"
            && !event
                .detail
                .as_ref()
                .and_then(|d| d.get("line"))
                .is_some_and(Value::is_object)
        {
            return Err(invalid("A usage event carries the result line."));
        }
        if let Some(kind) = event
            .detail
            .as_ref()
            .and_then(|d| d.get("stepKind"))
            .and_then(Value::as_str)
            && !STEP_KINDS.contains(&kind)
        {
            return Err(invalid("The kind of a step is not valid."));
        }
    }
    Ok(())
}

/// The assumption of a `note` event: `detail { key, value, why?, paths? }`.
fn note_of(event: &Incoming) -> Option<super::note::Note> {
    let detail = event.detail.as_ref()?.as_object()?;
    let key = text_of(detail, "key")?.trim();
    let value = text_of(detail, "value")?.trim();
    let why = text_of(detail, "why").map(str::to_owned);
    let paths: Vec<String> = detail
        .get("paths")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let fits = !key.is_empty()
        && chars(key) <= 200
        && !value.is_empty()
        && chars(value) <= 8000
        && why.as_deref().is_none_or(|w| chars(w) <= 8000)
        && paths.len() <= 100
        && paths.iter().all(|p| !p.is_empty() && chars(p) <= 500);
    fits.then(|| super::note::Note {
        key: key.to_owned(),
        value: value.to_owned(),
        why,
        paths,
    })
}

/// What identifies the content of a call, without its `change`.
fn digest(p: &Params) -> String {
    let events: Vec<Value> = p
        .events
        .iter()
        .map(|e| {
            json!({"kind": e.kind, "summary": e.summary, "at": e.at, "detail": e.detail, "files": e.files})
        })
        .collect();
    sha256(
        json!({"workspace": p.workspace, "tool": p.tool, "session": p.session, "events": events})
            .to_string()
            .as_bytes(),
    )
}

/// A file of an `edit` as the host read it before the transaction began.
struct Captured {
    /// The path relative to its tree.
    path: String,
    /// The hash of the content; `None` for a file that does not exist.
    hash: Option<String>,
    /// The text, when it is UTF-8 and within the size limit.
    text: Option<String>,
}

/// Reads the files of every `edit`. A file outside the workspace's tree is refused: the host
/// decides which files it reads, whatever the caller names.
fn capture(place: &Resolved, files: &[String]) -> ApiResult<Vec<Captured>> {
    let mut out = Vec::new();
    for raw in files {
        let given = Path::new(raw);
        let full = if given.is_absolute() {
            given.to_path_buf()
        } else {
            place.tree_abs.join(given)
        };
        let rel = paths::inside(&place.tree_abs, &full)
            .filter(|r| paths::valid_relative(r))
            .ok_or_else(|| invalid("A file of an edit is outside the workspace."))?;
        let real = paths::canon_lenient(&full);
        match fs::metadata(&real) {
            Ok(meta) if meta.is_file() => {
                let bytes =
                    fs::read(&real).map_err(|_| invalid("A file of an edit cannot be read."))?;
                let hash = sha256(&bytes);
                let text = String::from_utf8(bytes)
                    .ok()
                    .filter(|t| t.len() <= MAX_TEXT);
                out.push(Captured {
                    path: rel,
                    hash: Some(hash),
                    text,
                });
            }
            Ok(_) => return Err(invalid("A file of an edit is not a file.")),
            Err(_) => out.push(Captured {
                path: rel,
                hash: None,
                text: None,
            }),
        }
    }
    Ok(out)
}

/// A refusal found inside the transaction: it rolls everything back.
#[derive(Debug)]
struct Refused(ApiError);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0.message)
    }
}

impl std::error::Error for Refused {}

fn refuse(kind: ErrorKind, message: &str) -> anyhow::Error {
    anyhow::Error::new(Refused(fail(kind, message)))
}

/// The words for what an event did, when it is the first of its session.
fn first_deed(event: &Incoming, files: &[Captured]) -> String {
    let given = event.summary.trim();
    match event.kind.as_str() {
        _ if !given.is_empty() => given.to_owned(),
        "edit" => files
            .first()
            .map_or(String::new(), |file| format!("Edited {}", file.path)),
        "note" => note_of(event).map_or(String::new(), |note| {
            format!("Noted assumption: {} = {}", note.key, note.value)
        }),
        _ => String::new(),
    }
}

/// How the session begins that `lemon log`, `step` and `note` record to when the call names none:
/// `cli-<day>`.
pub const UNNAMED: &str = "cli-";

/// A session's ID as a title says it: whole, and of a UUID, which says nothing, the first 8 letters.
fn short(agent: &str) -> &str {
    match uuid::Uuid::parse_str(agent) {
        Ok(_) => agent.get(..8).unwrap_or(agent),
        Err(_) => agent,
    }
}

/// The name of a session that has no title of its own (an instruction gives it one): the tool, the
/// name the tool chose for the session, and what it did first; without either, its ID. The ID also
/// follows a name that another session of the tool has already, so no two of them look the same.
/// `actor` and `label` are what the session is of: an external tool has its label in both places.
fn name_of(
    c: &Connection,
    workspace: &str,
    (actor, tool, label): (&str, &str, &str),
    agent: &str,
    deed: &str,
) -> Result<String> {
    let id = short(agent);
    let chosen = id == agent && !agent.starts_with(UNNAMED);
    let who = if chosen || deed.is_empty() {
        format!("{label} {id}")
    } else {
        label.to_owned()
    };
    let name = rows::title_line(&if deed.is_empty() {
        who
    } else {
        format!("{who}: {deed}")
    });
    let taken = |title: &str| -> Result<bool> {
        Ok(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE workspace=?1 AND actor=?2 AND tool=?3
               AND title=?4)",
            params![workspace, actor, tool, title],
            |r| r.get(0),
        )?)
    };
    if !taken(&name)? {
        return Ok(name);
    }
    // Two UUIDs of the same minute can begin with the same letters: then the whole one tells.
    if deed.is_empty() {
        return Ok(format!("{label} {agent}"));
    }
    let numbered = format!("{name} ({id})");
    Ok(if id != agent && taken(&numbered)? {
        format!("{name} ({agent})")
    } else {
        numbered
    })
}

/// The session of `(workspace, tool, session)`, created when it is new; `deed` is then what it did
/// first.
fn session_of(
    c: &Connection,
    workspace: &str,
    tool: &str,
    agent: &str,
    place: &super::ingest::Place,
    at: i64,
    deed: &str,
) -> Result<(Ep, bool)> {
    let found: Option<i64> = c
        .query_row(
            "SELECT id FROM sessions WHERE actor='other' AND tool=?1 AND agent_session=?2
               AND workspace=?3 ORDER BY id LIMIT 1",
            params![tool, agent, workspace],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = found
        && let Some(ep) = rows::load_ep(c, id)?
    {
        return Ok((ep, false));
    }
    let ep = create_ep(
        c,
        NewEp {
            workspace,
            actor: "other",
            session: agent,
            title: name_of(c, workspace, ("other", tool, tool), agent, deed)?,
            model: None,
            tree: &place.tree,
            branch: place.branch.clone(),
            at,
        },
    )?;
    c.execute(
        "UPDATE sessions SET tool=?2, origin='ingest', control=NULL WHERE id=?1",
        params![ep.id, tool],
    )?;
    c.execute(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq) VALUES (?1, 'ingest', ?2)",
        params![ep.id, ep.seq],
    )?;
    let ep = rows::load_ep(c, ep.id)?.ok_or_else(|| anyhow::anyhow!("session vanished"))?;
    Ok((ep, true))
}

/// The Cursor session of a stream: the one the hooks reported, else a new one that the native
/// hook channel joins when its hooks arrive (docs/extension.md section 4.6).
fn cursor_session(
    c: &Connection,
    workspace: &str,
    agent: &str,
    place: &super::ingest::Place,
    at: i64,
) -> Result<Ep> {
    if let Some(ep) = rows::ep_by_session(c, "cursor", agent)? {
        return Ok(ep);
    }
    let ep = create_ep(
        c,
        NewEp {
            workspace,
            actor: "cursor",
            session: agent,
            // Its usage is all that is known until a hook tells the instruction.
            title: name_of(c, workspace, ("cursor", "cursor", "Cursor"), agent, "")?,
            model: None,
            tree: &place.tree,
            branch: place.branch.clone(),
            at,
        },
    )?;
    c.execute(
        "UPDATE sessions SET origin='ingest' WHERE id=?1",
        params![ep.id],
    )?;
    c.execute(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq) VALUES (?1, 'hook', ?2)",
        params![ep.id, ep.seq],
    )?;
    rows::load_ep(c, ep.id)?.ok_or_else(|| anyhow::anyhow!("session vanished"))
}

/// The one episode of a session that has no instruction yet: the events of a session without a
/// prompt belong to it (section 21.1).
fn default_episode(c: &Connection, ep: &Ep, at: i64) -> Result<()> {
    let any: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM episodes WHERE session=?1)",
        [ep.id],
        |r| r.get(0),
    )?;
    if any {
        return Ok(());
    }
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (?1, ?2, ?3, 'other', ?4, NULL, NULL, 'running', ?5, NULL, 0, 0, 0, '[]', 0, ?6)",
        params![
            ep.number,
            ep.workspace,
            ep.id,
            ep.title,
            ep.started.min(at),
            seq
        ],
    )?;
    Ok(())
}

fn text_of<'a>(detail: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    detail
        .get(key)
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())
}

fn flag(detail: &Map<String, Value>, key: &str) -> Option<bool> {
    detail.get(key).and_then(Value::as_bool)
}

/// The step of a `step` event: provenance `claim`, source `report_step`, `kindBy` `agent` when the
/// sender named the kind and `lemon` when the words did (section 9.1 and 9.3).
fn add_step(
    c: &Connection,
    ep: &Ep,
    episode: Option<i64>,
    at: i64,
    event: &Incoming,
) -> Result<i64> {
    let named = event
        .detail
        .as_ref()
        .and_then(|d| d.get("stepKind"))
        .and_then(Value::as_str);
    let kind = named.unwrap_or_else(|| crate::steps::classify::kind_of(&event.summary));
    let text = super::ingest::cut(event.summary.trim(), 280);
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO steps(workspace, session, episode, at, kind, text, text_code, provenance,
           source, kind_by, status, items, events, supersedes, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, 'claim', 'report_step', ?7, NULL, '[]', '[]', NULL, ?8)",
        params![
            ep.workspace,
            ep.id,
            episode,
            at,
            kind,
            text,
            if named.is_some() { "agent" } else { "lemon" },
            seq
        ],
    )?;
    Ok(c.last_insert_rowid())
}

/// The newest episode of `session` that started at or before `at`.
fn episode_at(c: &Connection, session: i64, at: i64) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM episodes WHERE session=?1 AND started<=?2 ORDER BY started DESC, id DESC LIMIT 1",
        params![session, at],
        |r| r.get(0),
    )
    .optional()?)
}

/// What one call stored.
struct Stored {
    session: i64,
    episode: Option<i64>,
    stored: usize,
}

fn apply(
    c: &Connection,
    p: &Params,
    cwd: &Path,
    captured: &[Vec<Captured>],
    now: i64,
) -> Result<Stored> {
    let first_at = p.events.iter().filter_map(|e| e.at).min().unwrap_or(now);
    let place = super::ingest::place(c, cwd, None)?;
    if p.events.first().is_some_and(|e| e.kind == "usage") {
        return apply_usage(c, p, &place, first_at);
    }
    let deed = match (p.events.first(), captured.first()) {
        (Some(event), files) => first_deed(event, files.map_or(&[][..], Vec::as_slice)),
        _ => String::new(),
    };
    let (mut ep, _) = session_of(
        c,
        &place.workspace,
        &p.tool,
        &p.session,
        &place,
        first_at,
        &deed,
    )?;
    let mut stored = 0;
    let mut last_episode = None;
    for (index, event) in p.events.iter().enumerate() {
        let at = event.at.unwrap_or(now);
        let empty = Map::new();
        let detail = event
            .detail
            .as_ref()
            .and_then(Value::as_object)
            .unwrap_or(&empty);
        if event.kind != "prompt" {
            default_episode(c, &ep, at)?;
        }
        match event.kind.as_str() {
            "step" => {
                let episode = episode_at(c, ep.id, at)?;
                add_step(c, &ep, episode, at, event)?;
                last_episode = episode.or(last_episode);
                stored += 1;
            }
            "edit" => {
                for file in &captured[index] {
                    stored += edit(c, &mut ep, &place, file, at)?;
                }
            }
            "note" => {
                if let Some(note) = note_of(event) {
                    stored += assume(c, &ep, &note, at)?;
                    last_episode = episode_at(c, ep.id, at)?.or(last_episode);
                }
            }
            kind => {
                let (summary, body) = shown(kind, event, detail);
                let seq = next_seq(c)?;
                match kind {
                    "prompt" => {
                        ep.counts.prompts += 1;
                        if !ep.title_set {
                            let title = super::rows::title_line(&body);
                            if !title.is_empty() {
                                ep.title = title;
                                ep.title_set = true;
                            }
                        }
                    }
                    "command" => {
                        let (exit, failed) = told(detail);
                        ep.counts.commands += 1;
                        if failed {
                            ep.counts.failures += 1;
                        }
                        if super::checks::is_check(&body) {
                            ep.record_check(Check {
                                command: super::ingest::cut(body.trim(), 500),
                                exit_code: exit,
                                failed,
                                at,
                                event: seq,
                            });
                        }
                    }
                    "tool" if flag(detail, "failed") == Some(true) => ep.counts.failures += 1,
                    _ => {}
                }
                add_event(
                    c,
                    &NewEvent {
                        seq,
                        workspace: &ep.workspace,
                        episode: ep.id,
                        at,
                        actor: "other",
                        kind,
                        summary,
                        files: event
                            .files
                            .iter()
                            .flatten()
                            .map(|raw| super::ingest::shown(&place, raw))
                            .collect(),
                        detail: body_detail(kind, &body, detail, &p.tool),
                    },
                )?;
                stored += 1;
            }
        }
        ep.touch(at, "running");
        last_episode = episode_at(c, ep.id, at)?.or(last_episode);
    }
    save_ep(c, &mut ep)?;
    Ok(Stored {
        session: ep.id,
        episode: last_episode,
        stored,
    })
}

/// The summary line and the text of an event.
fn shown(kind: &str, event: &Incoming, detail: &Map<String, Value>) -> (String, String) {
    let given = event.summary.trim();
    let body = match kind {
        "prompt" | "message" => text_of(detail, "text").unwrap_or(given),
        "command" => text_of(detail, "command").unwrap_or(given),
        _ => given,
    };
    let body = super::ingest::cut(body, MAX_SUMMARY);
    let summary = match kind {
        "prompt" => super::ingest::summary("Prompt: ", &body),
        "message" if event.summary.trim().is_empty() => super::ingest::summary("Replied: ", &body),
        _ => super::ingest::summary("", given),
    };
    (summary, body)
}

/// The exit code and the `failed` flag of a command, as far as the sender told them (section 3.3).
/// `failed: false` alone tells a success, which is an exit code of 0; a detail with neither leaves
/// the result untold.
fn told(detail: &Map<String, Value>) -> (Option<i64>, bool) {
    let failed = flag(detail, "failed");
    let exit = detail.get("exitCode").and_then(Value::as_i64);
    let exit = exit.or((failed == Some(false)).then_some(0));
    let failed = check_result(exit, failed == Some(true)) == CheckResult::Failed;
    (exit, failed)
}

/// The `detail` of an event of `kind` (section 3.1), from what the sender put in its own.
fn body_detail(kind: &str, body: &str, detail: &Map<String, Value>, tool: &str) -> Value {
    match kind {
        "prompt" => {
            json!({"kind": "prompt", "text": super::ingest::cut(body, 20_000), "via": "agent-ui"})
        }
        "message" => json!({
            "kind": "message", "text": super::ingest::cut(body, 8000),
            "phase": text_of(detail, "phase").filter(|p| ["final", "commentary"].contains(p)),
        }),
        "command" => {
            let (exit, failed) = told(detail);
            json!({
                "kind": "command", "command": super::ingest::cut(body, 500), "exitCode": exit,
                "failed": failed, "check": super::checks::is_check(body),
                "output": super::ingest::tail(text_of(detail, "output").unwrap_or(""), 4000),
                "durationMs": detail.get("durationMs").and_then(Value::as_i64), "declined": false,
            })
        }
        _ => json!({
            "kind": "tool", "name": text_of(detail, "name").unwrap_or(tool),
            "input": detail.get("input").cloned().unwrap_or(Value::Null),
            "failed": flag(detail, "failed").unwrap_or(false), "declined": false,
        }),
    }
}

/// The assumption of a `note` event and its `decision` event (section 4.9); a key and value that
/// are a current decision or assumption already store nothing.
fn assume(c: &Connection, ep: &Ep, note: &super::note::Note, at: i64) -> Result<usize> {
    if super::note::is_duplicate(c, &ep.workspace, note)? {
        return Ok(0);
    }
    let number: i64 = c.query_row(
        "UPDATE workspaces SET next_decision=next_decision+1 WHERE id=?1 RETURNING next_decision-1",
        [&ep.workspace],
        |r| r.get(0),
    )?;
    let episode = episode_at(c, ep.id, at)?;
    let decision_seq = next_seq(c)?;
    c.execute(
        "INSERT INTO decisions(number, workspace, key, value, status, actor, session, episode,
           event, rationale, paths, supersedes, replaced_by, created, confirmed, seq)
         VALUES (?1, ?2, ?3, ?4, 'assumption', 'other', ?5, ?6, NULL, ?7, ?8, NULL, NULL, ?9,
           NULL, ?10)",
        params![
            number,
            ep.workspace,
            note.key,
            note.value,
            ep.id,
            episode,
            note.why,
            serde_json::to_string(&note.paths)?,
            at,
            decision_seq
        ],
    )?;
    let decision = c.last_insert_rowid();
    let event = next_seq(c)?;
    add_event(
        c,
        &NewEvent {
            seq: event,
            workspace: &ep.workspace,
            episode: ep.id,
            at,
            actor: "other",
            kind: "decision",
            summary: super::ingest::summary("Assumed: ", &note.key),
            files: note.paths.clone(),
            detail: json!({"kind": "decision", "decision": decision, "action": "created"}),
        },
    )?;
    c.execute(
        "UPDATE decisions SET event=?2 WHERE id=?1",
        params![decision, event],
    )?;
    Ok(1)
}

/// One file of an `edit`: its current content becomes the next version, confidence `exact`.
/// Returns the number of events stored.
fn edit(
    c: &Connection,
    ep: &mut Ep,
    place: &super::ingest::Place,
    file: &Captured,
    at: i64,
) -> Result<usize> {
    let (ws, tree) = (ep.workspace.clone(), ep.tree.clone());
    if file.hash.is_some() && ws == place.workspace && tree == place.tree {
        let turn = super::ingest::turn_start(c, ep, at)?;
        super::ingest::first_baseline(c, ep.id, place, &file.path, turn, None)?;
    }
    let latest = rows::latest_version(c, &ws, &tree, &file.path)?;
    let (hash, body) = match &file.hash {
        Some(hash) => (hash.clone(), file.text.clone()),
        // The file is gone: the empty text is its next version, as a deletion by a hook is.
        None => match &latest {
            Some(_) => (sha256(b""), Some(String::new())),
            None => {
                return Err(refuse(
                    ErrorKind::NotFound,
                    "A file of an edit does not exist.",
                ));
            }
        },
    };
    let missing = file.hash.is_none();
    if latest.as_ref().is_some_and(|v| v.is(&hash, missing)) {
        let seq = next_seq(c)?;
        add_event(
            c,
            &NewEvent {
                seq,
                workspace: &ws,
                episode: ep.id,
                at,
                actor: "other",
                kind: "tool",
                summary: super::ingest::summary("", &format!("Edited {} (no change)", file.path)),
                files: vec![file.path.clone()],
                detail: json!({"kind": "tool", "name": "edit", "input": {"path": file.path},
                               "failed": false, "declined": false}),
            },
        )?;
        return Ok(1);
    }
    let seq = next_seq(c)?;
    let version = store_version(
        c,
        &ws,
        &tree,
        &file.path,
        body.as_deref(),
        &hash,
        Some(missing),
        Some(seq),
    )?;
    ep.counts.edits += 1;
    ep.last_edit = seq;
    let verb = if file.hash.is_some() {
        format!(
            "Edited {} (+{} -{})",
            file.path, version.added, version.removed
        )
    } else {
        format!("Deleted {} (-{})", file.path, version.removed)
    };
    add_event(
        c,
        &NewEvent {
            seq,
            workspace: &ws,
            episode: ep.id,
            at,
            actor: "other",
            kind: "edit",
            summary: super::ingest::summary("", &verb),
            files: vec![file.path.clone()],
            detail: version.edit(&file.path),
        },
    )?;
    confidence::set(c, seq, &confidence::exact(Exact::Hook))?;
    Ok(1)
}

/// The `result` lines of a Cursor stream: each is counted once per run in the Cursor session.
fn apply_usage(
    c: &Connection,
    p: &Params,
    place: &super::ingest::Place,
    first_at: i64,
) -> Result<Stored> {
    let ep = cursor_session(c, &place.workspace, &p.session, place, first_at)?;
    let mut stored = 0;
    for event in &p.events {
        let at = event.at.unwrap_or(first_at);
        let line = event
            .detail
            .as_ref()
            .and_then(|d| d.get("line"))
            .cloned()
            .unwrap_or(Value::Null);
        if let Recorded::Added(_) = usage::cursor::apply(c, ep.id, at, &line)? {
            stored += 1;
        }
    }
    let episode = episode_at(c, ep.id, i64::MAX)?;
    Ok(Stored {
        session: ep.id,
        episode,
        stored,
    })
}

impl Journal {
    /// Stores the events of an external tool once per `change`.
    fn ingest(&mut self, p: &Params, now: i64) -> ApiResult<Value> {
        validate(p)?;
        let digest = digest(p);
        let found: Option<(String, String, String)> = self
            .db()
            .query_row(
                "SELECT method, digest, result FROM commands WHERE change=?1",
                [&p.change],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(internal)?;
        if let Some((method, stored, result)) = found {
            if method != "journal.ingest" || stored != digest {
                return Err(fail(
                    ErrorKind::Conflict,
                    "The change ID was used with different content.",
                ));
            }
            return serde_json::from_str(&result).map_err(internal);
        }
        let cwd = Path::new(&p.workspace);
        if !cwd.is_dir() {
            return Err(fail(
                ErrorKind::NotFound,
                "The workspace folder does not exist.",
            ));
        }
        let place: Resolved = paths::resolve(cwd);
        let mut captured = Vec::with_capacity(p.events.len());
        for event in &p.events {
            captured.push(if event.kind == "edit" {
                capture(&place, event.files.as_deref().unwrap_or_default())?
            } else {
                Vec::new()
            });
        }
        let outcome = self.transact(|c| {
            let stored = apply(c, p, cwd, &captured, now)?;
            let result = json!({
                "session": stored.session, "episode": stored.episode, "stored": stored.stored,
            });
            c.execute(
                "INSERT INTO commands(change, method, digest, result, at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![p.change, "journal.ingest", digest, result.to_string(), now],
            )?;
            Ok(result)
        });
        match outcome {
            Ok(result) => Ok(result),
            Err(error) => match error.downcast::<Refused>() {
                Ok(Refused(refusal)) => Err(refusal),
                Err(_) => Err(internal(())),
            },
        }
    }
}
