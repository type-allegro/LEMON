//! What Changes and revert read from the journal: the edits of a scope, their versions and the
//! texts the versions hold (docs/extension.md sections 3.1, 13.1 and 13.5). Everything here is
//! a read.
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    app::events::task::is_track,
    coded,
    journal::Journal,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter, types::Value as Sql};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};

/// Files above this are stored as a hash only (section 3.1).
pub const MAX_TEXT: usize = 2 * 1024 * 1024;

/// The SHA-256 of nothing: the content of a deleted file (a deleted file is the empty text as
/// the next version, so that blame knows no line of it).
pub fn empty_hash() -> String {
    crate::domain::digest(b"")
}

pub(crate) fn internal<E>(_: E) -> crate::api::ApiError {
    refuse(
        ErrorKind::Internal,
        coded!("changes.refused.internal", json!({}), crate::api::INTERNAL),
    )
}

/// A change scope (section 13.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    Episode(i64),
    Session(i64),
    Run(String),
    Since {
        since: i64,
        until: Option<i64>,
    },
    Paths(Vec<String>),
    Node(String),
    /// What one task changed in the folder of the project in this time (docs/desktop.md section
    /// 12.7). `task` is the name of its track.
    Task {
        task: String,
        since: i64,
        until: Option<i64>,
    },
}

impl Scope {
    /// Reads `{ episode }`, `{ session }`, `{ run }`, `{ since, until? }`, `{ paths }`,
    /// `{ node }` or `{ task, since, until? }`.
    pub fn parse(value: &Value) -> ApiResult<Scope> {
        let bad = || fail(ErrorKind::Invalid, "The scope is not valid.");
        let map = value.as_object().ok_or_else(bad)?;
        let known = [
            "episode", "session", "run", "since", "until", "paths", "node", "task",
        ];
        if map.is_empty() || map.keys().any(|k| !known.contains(&k.as_str())) {
            return Err(bad());
        }
        let int = |key: &str| map.get(key).and_then(Value::as_i64);
        let kinds = ["episode", "session", "run", "since", "paths", "node"]
            .iter()
            .filter(|k| map.contains_key(**k))
            .count();
        let timed = map.contains_key("until") || map.contains_key("task");
        if kinds != 1 || (timed && !map.contains_key("since")) {
            return Err(bad());
        }
        if map.contains_key("episode") {
            return int("episode").map(Scope::Episode).ok_or_else(bad);
        }
        if map.contains_key("session") {
            return int("session").map(Scope::Session).ok_or_else(bad);
        }
        if let Some(run) = map.get("run") {
            return run
                .as_str()
                .filter(|r| crate::domain::valid_id(r))
                .map(|r| Scope::Run(r.to_owned()))
                .ok_or_else(bad);
        }
        if map.contains_key("since") {
            let since = int("since").ok_or_else(bad)?;
            let until = match map.get("until") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_i64().ok_or_else(bad)?),
            };
            let Some(task) = map.get("task") else {
                return Ok(Scope::Since { since, until });
            };
            return task
                .as_str()
                .filter(|name| is_track(name))
                .map(|name| Scope::Task {
                    task: name.to_owned(),
                    since,
                    until,
                })
                .ok_or_else(bad);
        }
        if let Some(paths) = map.get("paths") {
            let list: Vec<String> = paths
                .as_array()
                .ok_or_else(bad)?
                .iter()
                .map(|p| p.as_str().map(str::to_owned))
                .collect::<Option<_>>()
                .ok_or_else(bad)?;
            if list.is_empty() || list.len() > 500 {
                return Err(bad());
            }
            return Ok(Scope::Paths(list));
        }
        map.get("node")
            .and_then(Value::as_str)
            .filter(|n| !n.is_empty() && n.len() <= 1000)
            .map(|n| Scope::Node(n.to_owned()))
            .ok_or_else(bad)
    }

    /// The scope as `parse` reads it.
    pub fn to_json(&self) -> Value {
        match self {
            Scope::Episode(id) => json!({ "episode": id }),
            Scope::Session(id) => json!({ "session": id }),
            Scope::Run(id) => json!({ "run": id }),
            Scope::Since { since, until: None } => json!({ "since": since }),
            Scope::Since { since, until } => json!({ "since": since, "until": until }),
            Scope::Paths(paths) => json!({ "paths": paths }),
            Scope::Node(node) => json!({ "node": node }),
            Scope::Task { task, since, until } => match until {
                None => json!({ "task": task, "since": since }),
                Some(until) => json!({ "task": task, "since": since, "until": until }),
            },
        }
    }
}

/// A stored file version (section 3.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ver {
    pub id: i64,
    pub tree: String,
    pub path: String,
    pub seq: i64,
    pub event: Option<i64>,
    pub hash: String,
    pub origin: String,
    /// Whether the path held no file then (`versions.missing`); `None` when nobody can say.
    pub missing: Option<bool>,
}

impl Ver {
    /// Whether the path held no file: what the version says, and by its text where it does not say,
    /// as an older LEMON stored a deleted file.
    pub fn gone(&self) -> bool {
        self.missing.unwrap_or_else(|| self.hash == empty_hash())
    }
}

const VER: &str = "id, tree, path, seq, event, hash, origin, missing";

fn ver_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Ver> {
    Ok(Ver {
        id: r.get(0)?,
        tree: r.get(1)?,
        path: r.get(2)?,
        seq: r.get(3)?,
        event: r.get(4)?,
        hash: r.get(5)?,
        origin: r.get(6)?,
        missing: r.get(7)?,
    })
}

pub fn version(c: &Connection, workspace: &str, id: i64) -> Result<Option<Ver>> {
    Ok(c.prepare_cached(&format!(
        "SELECT {VER} FROM versions WHERE id=?1 AND workspace=?2"
    ))?
    .query_row(params![id, workspace], ver_row)
    .optional()?)
}

/// What a path held right before a change of it.
#[derive(Debug, Clone)]
pub enum Found {
    File(Ver),
    /// It held no file.
    Nothing,
    /// There may have been a file: LEMON has neither its content nor a proof that there was none.
    Unknown,
}

/// What the path of `v` held right before it, where the event `by` wrote it: the version before,
/// or nothing when that one, or the event, says that there was no file. A change of which neither
/// says so may have found a file that LEMON never saw, and a revert that took it for a new one would
/// delete that file (section 13.5). An empty baseline that does not say whether there was a file
/// (`missing` null) stands for one of those.
pub fn found(c: &Connection, workspace: &str, v: &Ver, by: Option<i64>) -> Result<Found> {
    let before = c
        .prepare_cached(&format!(
            "SELECT {VER} FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3 AND id<?4
             ORDER BY id DESC LIMIT 1"
        ))?
        .query_row(params![workspace, v.tree, v.path, v.id], ver_row)
        .optional()?;
    Ok(match before {
        Some(b) if b.missing == Some(true) => Found::Nothing,
        Some(b) if b.origin != "baseline" || b.missing.is_some() || b.hash != empty_hash() => {
            Found::File(b)
        }
        _ if says_new(c, by)? => Found::Nothing,
        _ => Found::Unknown,
    })
}

/// Whether the event of an edit shows that there was no file before it: it says so (`created`,
/// section 3.1), or it is the apply of a Run, which stores what it finds before it writes and says so
/// when it could not (`created` false).
pub fn says_new(c: &Connection, event: Option<i64>) -> Result<bool> {
    let Some(event) = event else {
        return Ok(false);
    };
    Ok(c.prepare_cached(
        "SELECT json_extract(detail, '$.created') IS 1 OR (json_extract(detail, '$.run') IS NOT NULL
           AND json_extract(detail, '$.created') IS NOT 0)
         FROM events WHERE id=?1",
    )?
    .query_row([event], |r| r.get(0))
    .optional()?
    .unwrap_or(false))
}

/// The versions of the same tree and path stored after `v`, oldest first, `limit` at most.
pub fn versions_after(c: &Connection, workspace: &str, v: &Ver, limit: i64) -> Result<Vec<Ver>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {VER} FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3 AND id>?4
         ORDER BY id LIMIT ?5"
    ))?;
    let rows = stmt.query_map(params![workspace, v.tree, v.path, v.id, limit], ver_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// What one edit found, as a revert takes it (section 13.5, `theirs`), and what it left; the first is
/// `None` when there was no file. `None` for both when the edit has no stored version and when nobody
/// can say what it found. An edit whose result equaled a version stored before it (a baseline from
/// HEAD or from Connect, a scan, the version of another event) only names that version, which is then
/// also what the file was before the edit: the file existed.
pub fn change_of(
    c: &Connection,
    workspace: &str,
    edit: &Edit,
) -> Result<Option<(Option<Ver>, Ver)>> {
    change_by(c, workspace, edit.event, edit.version)
}

/// `change_of` for the edit `event` whose detail names `version`.
pub fn change_by(
    c: &Connection,
    workspace: &str,
    event: i64,
    named: Option<i64>,
) -> Result<Option<(Option<Ver>, Ver)>> {
    let Some(id) = named else {
        return Ok(None);
    };
    let Some(after) = version(c, workspace, id)? else {
        return Ok(None);
    };
    if after.event != Some(event) {
        return Ok(Some((Some(after.clone()), after)));
    }
    Ok(match found(c, workspace, &after, Some(event))? {
        Found::File(before) => Some((Some(before), after)),
        Found::Nothing => Some((None, after)),
        Found::Unknown => None,
    })
}

/// An unbroken stretch of a scope's own changes to one file (section 13.5): what the file was
/// before the first of them and what the last one left. A change of anybody else, or one LEMON
/// did not see, ends the stretch, and the scope's next edit starts another.
#[derive(Debug, Clone)]
pub struct Stretch {
    /// `None` when the file did not exist.
    pub before: Option<Ver>,
    pub after: Ver,
}

/// The changes of a scope to one file, oldest first, as its unbroken stretches. A change that left
/// the file as it found it belongs to none, and a stretch whose changes took each other back is
/// left out: neither has anything to revert or to show. An empty file that was not there before
/// is a change, though a missing file and an empty one have the same hash; one that was made and
/// taken away again is none.
pub fn stretches(changes: impl IntoIterator<Item = (Option<Ver>, Ver)>) -> Vec<Stretch> {
    let empty = empty_hash();
    let gone = |v: &Ver| v.missing.unwrap_or(false);
    let same = |before: &Option<Ver>, after: &Ver| {
        before.as_ref().map_or(gone(after), |v| {
            v.hash == after.hash && gone(v) == gone(after)
        })
    };
    // Whether a change found what the one before it left. A version that does not say whether the
    // file was there, as an older LEMON stored an empty one, goes by its text alone.
    let goes_on = |found: &Option<Ver>, left: &Ver| match found {
        None => left.hash == empty && left.missing != Some(false),
        Some(v) => {
            v.hash == left.hash
                && (v.missing == left.missing || v.missing.is_none() || left.missing.is_none())
        }
    };
    let mut out: Vec<Stretch> = Vec::new();
    for (before, after) in changes {
        if same(&before, &after) {
            continue;
        }
        match out.last_mut() {
            Some(last) if goes_on(&before, &last.after) => last.after = after,
            _ => out.push(Stretch { before, after }),
        }
    }
    out.retain(|s| !same(&s.before, &s.after));
    out
}

/// The bytes stored for a content hash. Only text is stored, so a binary file has none.
pub fn blob(c: &Connection, hash: &str) -> Result<Option<Vec<u8>>> {
    Ok(
        c.query_row("SELECT data FROM blobs WHERE hash=?1", [hash], |r| r.get(0))
            .optional()?,
    )
}

/// The text of a version, `None` when only its hash is stored (binary, not UTF-8, above
/// 2 MiB). The empty content of a deleted file is the empty text.
pub fn text_of(c: &Connection, v: &Ver) -> Result<Option<String>> {
    if v.hash == empty_hash() {
        return Ok(Some(String::new()));
    }
    Ok(blob(c, &v.hash)?.and_then(|bytes| String::from_utf8(bytes).ok()))
}

/// What a file is besides its text, where a change says so: `file`, `program` (a file that can be
/// run), `link` or `submodule`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Kinds {
    /// What the change left there, `None` for no file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// What stood there before, only where that was another kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<String>,
}

impl Kinds {
    /// Whether the change made a file of another kind of one that was there.
    pub fn turned(&self) -> bool {
        self.kind.is_some() && self.was.is_some()
    }

    /// What stood there before the change, `None` where nothing says it.
    pub fn before(&self) -> Option<&str> {
        self.was.as_deref().or(self.kind.as_deref())
    }

    /// Whether the text of the file is the target of a link, before the change or after it.
    pub fn link(&self) -> bool {
        [&self.kind, &self.was]
            .into_iter()
            .any(|kind| kind.as_deref() == Some("link"))
    }

    /// The kinds of several changes of one file, oldest first.
    pub fn over<'a>(all: impl Iterator<Item = &'a Kinds>) -> Kinds {
        let mut known = all.filter(|k| **k != Kinds::default());
        let Some(first) = known.next() else {
            return Kinds::default();
        };
        let kind = known.last().unwrap_or(first).kind.clone();
        let was = first
            .before()
            .map(str::to_owned)
            .filter(|was| Some(was) != kind.as_ref());
        Kinds { kind, was }
    }
}

/// An edit event of the journal with the facts Changes and revert need.
#[derive(Debug, Clone)]
pub struct Edit {
    pub kinds: Kinds,
    pub event: i64,
    pub at: i64,
    pub actor: String,
    pub session: i64,
    pub episode: Option<i64>,
    pub tree: String,
    pub path: String,
    pub added: i64,
    pub removed: i64,
    pub version: Option<i64>,
    pub via: Option<i64>,
    /// Its text before is that of HEAD, by an assumption: nobody looked at the file before the
    /// command (section 4.8).
    pub assumed_head: bool,
    pub confidence: Option<Value>,
    pub step: Option<i64>,
}

impl Edit {
    /// The file this edit changed, as `(tree, path)`.
    pub fn key(&self) -> (String, String) {
        (self.tree.clone(), self.path.clone())
    }
}

const EDIT_SELECT: &str = "SELECT e.id, e.at, e.actor, e.session, e.episode, e.files, e.detail,
       e.confidence, e.step, v.tree, v.path, s.tree
     FROM events e JOIN sessions s ON s.id=e.session
     LEFT JOIN versions v ON v.id=CAST(json_extract(e.detail, '$.version') AS INTEGER)";

fn edit_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Option<Edit>> {
    let files: String = r.get(5)?;
    let detail: String = r.get(6)?;
    let confidence: Option<String> = r.get(7)?;
    let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
    let kinds = detail.get("file").cloned();
    let files: Vec<String> = serde_json::from_str(&files).unwrap_or_default();
    let vtree: Option<String> = r.get(9)?;
    let vpath: Option<String> = r.get(10)?;
    let stree: String = r.get(11)?;
    let path = vpath
        .or_else(|| {
            detail
                .get("path")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .or_else(|| files.first().cloned());
    let Some(path) = path else { return Ok(None) };
    Ok(Some(Edit {
        kinds: kinds
            .and_then(|kinds| serde_json::from_value(kinds).ok())
            .unwrap_or_default(),
        event: r.get(0)?,
        at: r.get(1)?,
        actor: r.get(2)?,
        session: r.get(3)?,
        episode: r.get(4)?,
        tree: vtree.unwrap_or(stree),
        path,
        added: detail.get("added").and_then(Value::as_i64).unwrap_or(0),
        removed: detail.get("removed").and_then(Value::as_i64).unwrap_or(0),
        version: detail.get("version").and_then(Value::as_i64),
        via: detail.get("via").and_then(Value::as_i64),
        assumed_head: detail.get("assumedHead").and_then(Value::as_bool) == Some(true),
        confidence: confidence.and_then(|t| serde_json::from_str(&t).ok()),
        step: r.get(8)?,
    }))
}

/// The edit events of a workspace selected by `filter`, a SQL condition on `e`, `s` and `v`,
/// oldest first.
fn edits_where(c: &Connection, workspace: &str, filter: &str, args: Vec<Sql>) -> Result<Vec<Edit>> {
    let mut all: Vec<Sql> = vec![Sql::Text(workspace.to_owned())];
    all.extend(args);
    let sql =
        format!("{EDIT_SELECT} WHERE e.workspace=?1 AND e.kind='edit' AND {filter} ORDER BY e.id");
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(all), edit_row)?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(edit) = row? {
            out.push(edit);
        }
    }
    Ok(out)
}

/// Which files of a scope somebody asks for. The others are neither read nor built, so that a
/// question about a few files costs by these and not by all the scope changed.
#[derive(Debug, Clone, Copy)]
pub enum Asked<'a> {
    All,
    /// Files of one tree, by their paths in it.
    In {
        tree: &'a str,
        paths: &'a BTreeSet<&'a str>,
    },
    /// The file of this name below the workspace root. Its tree is in the name, so every file whose
    /// path ends the name can be the one.
    Named(&'a str),
}

impl Asked<'_> {
    pub fn covers(&self, tree: &str, path: &str) -> bool {
        match self {
            Asked::All => true,
            Asked::In { tree: of, paths } => *of == tree && paths.contains(path),
            Asked::Named(name) => name
                .strip_suffix(path)
                .is_some_and(|rest| rest.is_empty() || rest.ends_with('/')),
        }
    }

    /// The texts to look for in the edits (`looking_for`), `None` for too many.
    fn texts(&self) -> Option<Vec<String>> {
        match self {
            Asked::All => None,
            Asked::In { paths, .. } if paths.len() > LOOKED_FOR => {
                // Those of one folder have that in common.
                let (first, last) = (paths.first()?, paths.last()?);
                let same = (first.split('/').zip(last.split('/')))
                    .take_while(|(a, b)| a == b)
                    .map(|(a, _)| a.len() + 1)
                    .sum::<usize>();
                let folder = first.get(..same).filter(|folder| !folder.is_empty())?;
                Some(vec![within_text(folder)])
            }
            Asked::In { paths, .. } => Some(paths.iter().map(|p| ends_text(p)).collect()),
            Asked::Named(name) => Some(vec![ends_text(name.rsplit('/').next().unwrap_or(name))]),
        }
    }
}

/// How many texts a query looks for.
const LOOKED_FOR: usize = 50;

/// How the end of a path stands in the JSON of an event.
fn ends_text(end: &str) -> String {
    Value::from(end).to_string()[1..].to_owned()
}

/// How a part of a path that is not its end stands there.
fn within_text(part: &str) -> String {
    let text = Value::from(part).to_string();
    text[1..text.len() - 1].to_owned()
}

/// A SQL condition on `e` for the edits with one of `texts` in what they store of their file, its
/// parameters from `?<from>` on. Every edit names its file in `detail` or `files`, so this leaves
/// out none of a file whose path has the text; it lets others through, and the caller looks at the
/// path of each. SQLite passes over the rest without a row of them being read here.
fn looking_for(texts: Option<Vec<String>>, from: usize) -> (String, Vec<Sql>) {
    let Some(texts) = texts else {
        return ("1=1".to_owned(), Vec::new());
    };
    if texts.is_empty() {
        return ("1=0".to_owned(), Vec::new());
    }
    let any: Vec<String> = (from..from + texts.len())
        .map(|n| format!("instr(e.detail, ?{n})>0 OR instr(e.files, ?{n})>0"))
        .collect();
    (
        format!("({})", any.join(" OR ")),
        texts.into_iter().map(Sql::Text).collect(),
    )
}

/// Every edit of the `files`, each `(tree, path)`, oldest first.
pub fn edits_of(
    c: &Connection,
    workspace: &str,
    files: &HashSet<(String, String)>,
) -> Result<Vec<Edit>> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let texts = (files.len() <= LOOKED_FOR)
        .then(|| files.iter().map(|(_, path)| ends_text(path)).collect());
    let (filter, args) = looking_for(texts, 2);
    let mut all = edits_where(c, workspace, &filter, args)?;
    all.retain(|e| files.contains(&e.key()));
    Ok(all)
}

/// A stretch of time, both ends included.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Time {
    pub since: i64,
    /// `i64::MAX` for now.
    pub until: i64,
}

impl Time {
    pub(crate) fn of(since: i64, until: Option<i64>) -> Time {
        Time {
            since,
            until: until.unwrap_or(i64::MAX),
        }
    }
}

/// The edits made in a time in the files `asked` for, oldest first.
pub(crate) fn edits_in(
    c: &Connection,
    workspace: &str,
    time: Time,
    asked: Asked<'_>,
) -> Result<Vec<Edit>> {
    let (filter, texts) = looking_for(asked.texts(), 4);
    let mut args = vec![Sql::Integer(time.since), Sql::Integer(time.until)];
    args.extend(texts);
    let filter = format!("e.at>=?2 AND e.at<=?3 AND {filter}");
    let mut edits = edits_where(c, workspace, &filter, args)?;
    edits.retain(|e| asked.covers(&e.tree, &e.path));
    Ok(edits)
}

pub fn edit(c: &Connection, workspace: &str, event: i64) -> Result<Option<Edit>> {
    Ok(
        edits_where(c, workspace, "e.id=?2", vec![Sql::Integer(event)])?
            .into_iter()
            .next(),
    )
}

pub fn episode_edits(c: &Connection, workspace: &str, episode: i64) -> Result<Vec<Edit>> {
    edits_where(c, workspace, "e.episode=?2", vec![Sql::Integer(episode)])
}

pub fn session_edits(c: &Connection, workspace: &str, session: i64) -> Result<Vec<Edit>> {
    edits_where(c, workspace, "e.session=?2", vec![Sql::Integer(session)])
}

/// A code Run as the journal stores it (section 14.2), as far as Changes needs it.
#[derive(Debug, Clone)]
pub struct RunRow {
    pub id: String,
    pub number: i64,
    pub title: String,
    pub merge: Value,
    pub verification: Option<Value>,
    pub applied: Option<Value>,
}

pub fn run_row(c: &Connection, workspace: &str, id: &str) -> Result<Option<RunRow>> {
    let found = c
        .query_row(
            "SELECT id, number, title, merge, verification, applied FROM coderuns
             WHERE id=?1 AND workspace=?2",
            params![id, workspace],
            |r| {
                let json = |i: usize| -> rusqlite::Result<Option<Value>> {
                    let text: Option<String> = r.get(i)?;
                    Ok(text
                        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                        .filter(|v| !v.is_null()))
                };
                Ok(RunRow {
                    id: r.get(0)?,
                    number: r.get(1)?,
                    title: r.get(2)?,
                    merge: json(3)?.unwrap_or(Value::Null),
                    verification: json(4)?,
                    applied: json(5)?,
                })
            },
        )
        .optional()?;
    Ok(found)
}

/// The edits of a Run: the files its agents changed in their worktrees, and once the Run is
/// applied, the edits of the episode that applied them (section 14.5).
pub fn run_edits(c: &Connection, workspace: &str, run: &RunRow) -> Result<Vec<Edit>> {
    if let Some(applied) = &run.applied {
        let episode = applied.get("episode").and_then(Value::as_i64);
        let files: Vec<String> = applied
            .get("files")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|f| f.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        if let Some(episode) = episode {
            let edits = episode_edits(c, workspace, episode)?;
            return Ok(edits
                .into_iter()
                .filter(|e| files.is_empty() || files.contains(&e.path))
                .collect());
        }
    }
    edits_where(c, workspace, "s.run=?2", vec![Sql::Text(run.id.clone())])
}

/// The path of a file below the workspace root: the tree and the tree-relative path.
pub fn joined(tree: &str, path: &str) -> String {
    if tree.is_empty() {
        path.to_owned()
    } else {
        format!("{tree}/{path}")
    }
}

/// Whether a flow node ID (`f:`, `m:`, `d:`, `c:`, `t:`, `o:`, section 12.2) covers a file.
pub fn node_covers(node: &str, full_path: &str) -> bool {
    let Some((kind, rest)) = node.split_once(':') else {
        return false;
    };
    match kind {
        "f" => rest == full_path,
        "m" | "d" | "c" | "t" | "o" => {
            let folder = rest.trim_end_matches('/');
            folder.is_empty() || full_path.starts_with(&format!("{folder}/"))
        }
        _ => false,
    }
}

/// What the edits a node covers say of their file (`looking_for`): its name, or the folder. A tree
/// at or below the folder is not in the paths of its edits, so `None` then.
fn node_text(c: &Connection, workspace: &str, node: &str) -> Result<Option<String>> {
    let (kind, rest) = node.split_once(':').unwrap_or(("", node));
    let folder = rest.trim_end_matches('/');
    let last = folder.rsplit('/').next().unwrap_or(folder);
    if last.is_empty() {
        return Ok(None);
    }
    if kind == "f" {
        return Ok(Some(ends_text(last)));
    }
    // The character after `/` ends the range of the names below the folder.
    let of = "workspace=?1 AND (tree=?2 OR (tree>?2||'/' AND tree<?2||'0'))";
    let has_tree: bool = c.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM versions WHERE {of})
                 OR EXISTS(SELECT 1 FROM sessions WHERE {of})"
        ),
        params![workspace, folder],
        |r| r.get(0),
    )?;
    Ok((!has_tree).then(|| within_text(&format!("{last}/"))))
}

/// An edit's scope, resolved.
pub struct Resolved {
    pub edits: Vec<Edit>,
    /// The sessions the scope is about, for the summary and the pause of a revert.
    pub sessions: Vec<i64>,
    /// A Run, when the scope is one.
    pub run: Option<RunRow>,
    /// The time window `(first seq, last seq)` of the scope, for changes nobody reported.
    pub window: Option<(i64, Option<i64>)>,
    /// For the changes of a task: the moment they are looked at, `i64::MAX` for now. A revert that
    /// came later took nothing back then.
    pub then: Option<i64>,
}

/// The person asked for something the journal no longer has, for example from a tab that was
/// opened before.
fn not_found(what: &str) -> crate::api::ApiError {
    refuse(
        ErrorKind::NotFound,
        match what {
            "episode" => coded!(
                "changes.refused.unknownEpisode",
                json!({}),
                "This work is not in the records."
            ),
            "session" => coded!(
                "changes.refused.unknownSession",
                json!({}),
                "This conversation is not in the records."
            ),
            _ => coded!(
                "changes.refused.unknownRun",
                json!({}),
                "This task is not in the records."
            ),
        },
    )
}

impl Journal {
    /// The edits of a scope, oldest first.
    pub(crate) fn resolve_scope(&self, workspace: &str, scope: &Scope) -> ApiResult<Resolved> {
        self.resolve_asked(workspace, scope, Asked::All)
    }

    /// The edits of a scope in the files `asked` for, oldest first.
    pub(crate) fn resolve_asked(
        &self,
        workspace: &str,
        scope: &Scope,
        asked: Asked<'_>,
    ) -> ApiResult<Resolved> {
        let c = self.db();
        let mut sessions: Vec<i64> = Vec::new();
        let mut run = None;
        let mut window: Option<(i64, Option<i64>)> = None;
        let mut then = None;
        let mut edits = match scope {
            Scope::Episode(id) => {
                let found: Option<(i64, i64)> = c
                    .query_row(
                        "SELECT session, seq FROM episodes WHERE id=?1 AND workspace=?2",
                        params![id, workspace],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(internal)?;
                let (session, _) = found.ok_or_else(|| not_found("episode"))?;
                sessions.push(session);
                episode_edits(c, workspace, *id).map_err(internal)?
            }
            Scope::Session(id) => {
                let exists: bool = c
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND workspace=?2)",
                        params![id, workspace],
                        |r| r.get(0),
                    )
                    .map_err(internal)?;
                if !exists {
                    return Err(not_found("session"));
                }
                sessions.push(*id);
                let range: (Option<i64>, Option<i64>) = c
                    .query_row(
                        "SELECT MIN(seq), MAX(seq) FROM events WHERE session=?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(internal)?;
                if let Some(first) = range.0 {
                    window = Some((first, range.1));
                }
                session_edits(c, workspace, *id).map_err(internal)?
            }
            Scope::Run(id) => {
                let row = run_row(c, workspace, id)
                    .map_err(internal)?
                    .ok_or_else(|| not_found("Run"))?;
                let mut stmt = c
                    .prepare("SELECT id FROM sessions WHERE run=?1 AND workspace=?2 ORDER BY id")
                    .map_err(internal)?;
                sessions = stmt
                    .query_map(params![id, workspace], |r| r.get(0))
                    .map_err(internal)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(internal)?;
                let edits = run_edits(c, workspace, &row).map_err(internal)?;
                run = Some(row);
                edits
            }
            Scope::Since { since, until } => {
                let mut stmt = c
                    .prepare(
                        "SELECT DISTINCT session FROM events
                         WHERE workspace=?1 AND kind='edit' AND at>=?2 AND at<=?3",
                    )
                    .map_err(internal)?;
                sessions = stmt
                    .query_map(params![workspace, since, until.unwrap_or(i64::MAX)], |r| {
                        r.get(0)
                    })
                    .map_err(internal)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(internal)?;
                let first: Option<i64> = c
                    .query_row(
                        "SELECT MIN(seq) FROM events WHERE workspace=?1 AND at>=?2",
                        params![workspace, since],
                        |r| r.get(0),
                    )
                    .map_err(internal)?;
                let last: Option<i64> = match until {
                    Some(until) => c
                        .query_row(
                            "SELECT MAX(seq) FROM events WHERE workspace=?1 AND at<=?2",
                            params![workspace, until],
                            |r| r.get(0),
                        )
                        .map_err(internal)?,
                    None => None,
                };
                if let Some(first) = first {
                    window = Some((first, last));
                }
                let time = Time::of(*since, *until);
                edits_in(c, workspace, time, asked).map_err(internal)?
            }
            Scope::Task { task, since, until } => {
                let time = Time::of(*since, *until);
                then = Some(time.until);
                super::sets::of_task(c, workspace, task, time, asked)?
            }
            Scope::Paths(paths) => {
                // A path can have its tree in it: the name of the file is what every edit says.
                let names = (paths.len() <= LOOKED_FOR).then(|| {
                    let name = |p: &String| ends_text(p.rsplit('/').next().unwrap_or(p));
                    paths.iter().map(name).collect()
                });
                let (filter, args) = looking_for(names, 2);
                let all = edits_where(c, workspace, &filter, args).map_err(internal)?;
                all.into_iter()
                    .filter(|e| {
                        paths.contains(&joined(&e.tree, &e.path)) || paths.contains(&e.path)
                    })
                    .collect()
            }
            Scope::Node(node) => {
                let texts = node_text(c, workspace, node).map_err(internal)?;
                let (filter, args) = looking_for(texts.map(|text| vec![text]), 2);
                let all = edits_where(c, workspace, &filter, args).map_err(internal)?;
                all.into_iter()
                    .filter(|e| node_covers(node, &joined(&e.tree, &e.path)))
                    .collect()
            }
        };
        edits.retain(|e| asked.covers(&e.tree, &e.path));
        for edit in &edits {
            if !sessions.contains(&edit.session) {
                sessions.push(edit.session);
            }
        }
        Ok(Resolved {
            edits,
            sessions,
            run,
            window,
            then,
        })
    }

    /// The versions of origin `outside` of the files `asked` for, stored inside a window of `seq`
    /// values, newest last: a change nobody reported (section 18).
    pub(crate) fn outside_versions(
        &self,
        workspace: &str,
        window: (i64, Option<i64>),
        asked: Asked<'_>,
    ) -> Result<Vec<Ver>> {
        let mut args = vec![
            Sql::Text(workspace.to_owned()),
            Sql::Integer(window.0),
            Sql::Integer(window.1.unwrap_or(i64::MAX)),
        ];
        // The index on the path finds the files one by one.
        const FOUND_BY_PATH: usize = 1000;
        let mut of = String::new();
        if let Asked::In { tree, paths } = asked
            && paths.len() <= FOUND_BY_PATH
        {
            args.push(Sql::Text(tree.to_owned()));
            args.extend(paths.iter().map(|p| Sql::Text((*p).to_owned())));
            let names = vec!["?"; paths.len()].join(", ");
            of = format!(" AND tree=? AND path IN ({names})");
        }
        let mut stmt = self.db().prepare(&format!(
            "SELECT {VER} FROM versions WHERE workspace=?1 AND origin='outside'
               AND seq>=?2 AND seq<=?3{of} ORDER BY id"
        ))?;
        let rows = stmt.query_map(params_from_iter(args), ver_row)?;
        let mut found: Vec<Ver> = rows.collect::<rusqlite::Result<_>>()?;
        found.retain(|v| asked.covers(&v.tree, &v.path));
        Ok(found)
    }
}

/// The time of a stored version: the time of the newest event at or before its `seq`.
pub fn version_time(c: &Connection, workspace: &str, seq: i64) -> Result<i64> {
    let at: Option<i64> = c
        .query_row(
            "SELECT at FROM events WHERE workspace=?1 AND seq<=?2 ORDER BY seq DESC LIMIT 1",
            params![workspace, seq],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(at) = at {
        return Ok(at);
    }
    Ok(c.query_row(
        "SELECT at FROM events WHERE workspace=?1 ORDER BY seq LIMIT 1",
        [workspace],
        |r| r.get(0),
    )
    .optional()?
    .unwrap_or(0))
}

/// Facts about an episode and its session that rows show.
#[derive(Debug, Clone)]
pub struct EpisodeInfo {
    pub id: i64,
    pub number: i64,
    pub session: i64,
    pub title: String,
    pub started: i64,
    pub ended: Option<i64>,
    pub instruction: Option<String>,
    /// When the instruction was given.
    pub asked: Option<i64>,
    pub actor: String,
}

/// Facts about a session that rows show.
#[derive(Debug, Clone)]
pub struct SessionInfo {
    pub id: i64,
    pub actor: String,
    pub tool: String,
    pub title: String,
    pub tree: String,
    pub branch: Option<String>,
    pub state: String,
    pub updated: i64,
    pub started: i64,
    pub ended: Option<i64>,
    pub run: Option<String>,
    pub origin: String,
    pub control: Option<String>,
    /// The person holds the session at its hooks (section 4.13).
    pub held: bool,
}

/// Looks up episodes, sessions, steps and the prompts that started them, once each.
#[derive(Default)]
pub struct Lookup {
    episodes: HashMap<i64, Option<EpisodeInfo>>,
    sessions: HashMap<i64, Option<SessionInfo>>,
}

impl Lookup {
    pub fn episode(&mut self, c: &Connection, id: i64) -> Result<Option<EpisodeInfo>> {
        if let Some(found) = self.episodes.get(&id) {
            return Ok(found.clone());
        }
        let found = c
            .query_row(
                "SELECT e.id, e.number, e.session, e.title, e.started, e.ended, e.actor,
                   (SELECT json_extract(p.detail, '$.text') FROM events p WHERE p.id=e.instruction),
                   (SELECT p.at FROM events p WHERE p.id=e.instruction)
                 FROM episodes e WHERE e.id=?1",
                [id],
                |r| {
                    let text: Option<String> = r.get(7)?;
                    Ok(EpisodeInfo {
                        id: r.get(0)?,
                        number: r.get(1)?,
                        session: r.get(2)?,
                        title: r.get(3)?,
                        started: r.get(4)?,
                        ended: r.get(5)?,
                        actor: r.get(6)?,
                        instruction: text.map(|t| t.chars().take(200).collect()),
                        asked: r.get(8)?,
                    })
                },
            )
            .optional()?;
        self.episodes.insert(id, found.clone());
        Ok(found)
    }

    pub fn session(&mut self, c: &Connection, id: i64) -> Result<Option<SessionInfo>> {
        if let Some(found) = self.sessions.get(&id) {
            return Ok(found.clone());
        }
        let found = c
            .query_row(
                &format!(
                    "SELECT id, actor, tool, title, tree, branch, state, updated, started, ended,
                       run, origin, control, {} FROM sessions WHERE id=?1",
                    crate::journal::held("sessions.id")
                ),
                [id],
                |r| {
                    Ok(SessionInfo {
                        id: r.get(0)?,
                        actor: r.get(1)?,
                        tool: r.get(2)?,
                        title: r.get(3)?,
                        tree: r.get(4)?,
                        branch: r.get(5)?,
                        state: r.get(6)?,
                        updated: r.get(7)?,
                        started: r.get(8)?,
                        ended: r.get(9)?,
                        run: r.get(10)?,
                        origin: r.get(11)?,
                        control: r.get(12)?,
                        held: r.get(13)?,
                    })
                },
            )
            .optional()?;
        self.sessions.insert(id, found.clone());
        Ok(found)
    }
}

/// The state a reader sees of a session (section 3.1): running unless it is idle, paused or
/// ended, and ended after 6 hours without an event unless the person holds it.
pub fn session_state(info: &SessionInfo, now: i64) -> &'static str {
    const ENDED_AFTER: i64 = 6 * 60 * 60 * 1000;
    match info.state.as_str() {
        "ended" => "ended",
        _ if info.held => "paused",
        _ if now.saturating_sub(info.updated) >= ENDED_AFTER => "ended",
        "idle" => "idle",
        "paused" => "paused",
        _ => "running",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn version(id: i64, text: &str, missing: Option<bool>) -> Ver {
        Ver {
            id,
            tree: String::new(),
            path: "src/__init__.py".to_owned(),
            seq: id,
            event: Some(id),
            hash: hex::encode(Sha256::digest(text.as_bytes())),
            origin: "event".to_owned(),
            missing,
        }
    }

    #[test]
    fn an_empty_file_that_was_made_is_a_change_and_so_is_its_deletion() {
        let gone = version(1, "", Some(true));
        let empty = version(2, "", Some(false));
        let made = stretches([(Some(gone.clone()), empty.clone())]);
        assert_eq!(made.len(), 1);
        let deleted = stretches([(Some(empty.clone()), version(3, "", Some(true)))]);
        assert_eq!(deleted.len(), 1);
        // Made and deleted again: nothing is left to show.
        let both = [
            (Some(gone), empty.clone()),
            (Some(empty), version(3, "", Some(true))),
        ];
        assert!(stretches(both).is_empty());
    }

    #[test]
    fn a_file_emptied_and_one_deleted_are_not_the_same() {
        let text = version(1, "one\n", Some(false));
        let emptied = version(2, "", Some(false));
        let deleted = version(3, "", Some(true));
        let emptied_first = [
            (Some(text.clone()), emptied.clone()),
            (Some(emptied), deleted.clone()),
        ];
        let found = stretches(emptied_first);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].after.missing, Some(true));
        // A version of an older LEMON says neither: it counts as a file that was there.
        let old = version(4, "", None);
        assert!(stretches([(Some(old.clone()), version(5, "", Some(false)))]).is_empty());
        assert_eq!(stretches([(Some(old), deleted)]).len(), 1);
    }

    #[test]
    fn an_empty_file_somebody_made_or_deleted_in_between_ends_the_stretch() {
        let text = version(1, "one\n", Some(false));
        let deleted = version(2, "", Some(true));
        let empty = version(3, "", Some(false));
        let written = version(4, "two\n", Some(false));
        let lens = |changes: Vec<(Option<Ver>, Ver)>| stretches(changes).len();
        // Deleted by the scope, made empty by somebody else, written by the scope.
        let theirs = vec![
            (Some(text.clone()), deleted.clone()),
            (Some(empty.clone()), written.clone()),
        ];
        assert_eq!(lens(theirs), 2);
        // Made empty by the scope, deleted by somebody else, made again by the scope.
        let again = vec![(None, empty.clone()), (None, written.clone())];
        assert_eq!(lens(again), 2);
        let found_none = vec![(None, empty), (Some(deleted.clone()), written.clone())];
        assert_eq!(lens(found_none), 2);
        // Nobody came between: a file deleted and written again.
        for found in [None, Some(deleted.clone())] {
            let own = vec![
                (Some(text.clone()), deleted.clone()),
                (found, written.clone()),
            ];
            assert_eq!(lens(own), 1);
        }
        // An older LEMON did not say whether the file was there: its text goes on.
        let unsaid = version(5, "", None);
        for found in [None, Some(deleted), Some(unsaid.clone())] {
            let own = vec![
                (Some(text.clone()), unsaid.clone()),
                (found, written.clone()),
            ];
            assert_eq!(lens(own), 1);
        }
    }
}
