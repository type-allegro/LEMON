//! What an applied Run writes to the journal (docs/extension.md section 14.5, step 5): a session
//! `Run #<n>` of actor `other` with one episode `Run #<n> applied` (`via` the Run), and per file a
//! version with one `edit` event of the agent that changed it (or `other` for a file merged from
//! several agents), with exact confidence. A file whose content before the apply the journal does
//! not hold gets a baseline version first, so that reverting the Run (section 13.5) restores it.
//!
//! The rows follow `journal/rows.rs` and `revert/record.rs` (the same tables and the same
//! provenance), written here because those functions are private to their modules.
use super::files::Content;
use crate::{
    changes::data::{Kinds, empty_hash},
    coded,
    domain::digest,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

/// Text above this size is kept by its hash only (section 3.1).
const MAX_TEXT: usize = 2 * 1024 * 1024;

fn next_seq(c: &Connection) -> Result<i64> {
    super::model::next_seq(c)
}

fn next_number(c: &Connection, workspace: &str) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
        [workspace],
        |r| r.get(0),
    )?)
}

fn lines(text: &str) -> Vec<&str> {
    let mut parts: Vec<&str> = text.split('\n').collect();
    if parts.last().is_some_and(|last| last.is_empty()) {
        parts.pop();
    }
    parts
}

type Runs = Vec<(u32, Option<i64>, bool)>;

fn compress(events: &[Option<i64>]) -> Runs {
    let mut runs: Runs = Vec::new();
    for event in events {
        match runs.last_mut() {
            Some(run) if run.1 == *event => run.0 += 1,
            _ => runs.push((1, *event, event.is_some())),
        }
    }
    runs
}

fn expand(runs: &Runs) -> Vec<Option<i64>> {
    let mut events = Vec::new();
    for run in runs {
        events.extend(std::iter::repeat_n(run.1, run.0 as usize));
    }
    events
}

fn matchable(trimmed: &str) -> bool {
    trimmed.chars().count() >= 4 && trimmed.chars().any(char::is_alphanumeric)
}

/// The text of a file's bytes, when it is UTF-8 and small enough to keep.
fn text_of(bytes: &[u8]) -> Option<&str> {
    if bytes.len() > MAX_TEXT {
        return None;
    }
    std::str::from_utf8(bytes).ok()
}

struct Stored {
    version: i64,
    added: usize,
    removed: usize,
}

/// The latest version of a path: its ID, its hash, and whether the path held no file then (by its
/// text where an older LEMON did not say).
fn latest(c: &Connection, workspace: &str, path: &str) -> Result<Option<(i64, String, bool)>> {
    Ok(c.query_row(
        "SELECT id, hash, COALESCE(missing, hash=?3) FROM versions
         WHERE workspace=?1 AND tree='' AND path=?2 ORDER BY id DESC LIMIT 1",
        params![workspace, path, empty_hash()],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?)
}

/// A version of the content the file had before the apply, when the journal's latest version
/// of it is another one.
fn baseline(c: &Connection, workspace: &str, path: &str, stood: &Stood) -> Result<()> {
    let (before, hash) = match stood {
        Stood::Nothing => (None, empty_hash()),
        Stood::Bytes(bytes) => (Some(bytes.as_slice()), digest(bytes)),
        // An empty baseline that does not say whether there was a file (`changes::data::found`).
        Stood::Lost(known) => (None, known.clone().unwrap_or_else(empty_hash)),
    };
    let lost = matches!(stood, Stood::Lost(_));
    let missing = matches!(stood, Stood::Nothing);
    let last = latest(c, workspace, path)?;
    let needed = match &last {
        // An empty file that stood there is not the same as none.
        Some((_, h, gone)) => *h != hash || *gone != missing,
        // A file the Run creates: no version before it means "created".
        None => !missing,
    };
    if !needed {
        return Ok(());
    }
    let (hash, missing) = if lost {
        (empty_hash(), None)
    } else {
        (hash, Some(missing))
    };
    if let Some(text) = before.and_then(text_of) {
        c.execute(
            "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
            params![hash, text.as_bytes()],
        )?;
    }
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin, missing)
         VALUES (?1, '', ?2, ?3, NULL, ?4, 'baseline', ?5)",
        params![workspace, path, seq, hash, missing],
    )?;
    Ok(())
}

/// Stores the next version of a path, with its provenance computed from the previous version.
fn store_version(
    c: &Connection,
    workspace: &str,
    path: &str,
    text: Option<&str>,
    hash: &str,
    missing: bool,
    event: i64,
) -> Result<Stored> {
    let previous = latest(c, workspace, path)?;
    let (mut added, mut removed) = (0, 0);
    let mut stored_runs: Option<Runs> = None;
    let mut inserted: Vec<usize> = Vec::new();
    if let Some(body) = text {
        let old_text: Option<String> = match &previous {
            Some((_, old_hash, _)) if *old_hash == empty_hash() => Some(String::new()),
            Some((_, old_hash, _)) => {
                let data: Option<Vec<u8>> = c
                    .query_row("SELECT data FROM blobs WHERE hash=?1", [old_hash], |r| {
                        r.get(0)
                    })
                    .optional()?;
                data.and_then(|b| String::from_utf8(b).ok())
            }
            None => None,
        };
        let old_lines = old_text.as_deref().map(lines).unwrap_or_default();
        let old_events: Vec<Option<i64>> = match (&previous, &old_text) {
            (Some((id, _, _)), Some(_)) => {
                let stored: Option<String> = c
                    .query_row("SELECT runs FROM provenance WHERE version=?1", [id], |r| {
                        r.get(0)
                    })
                    .optional()?;
                match stored.and_then(|t| serde_json::from_str::<Runs>(&t).ok()) {
                    Some(runs) => expand(&runs),
                    None => vec![None; old_lines.len()],
                }
            }
            _ => Vec::new(),
        };
        let new_lines = lines(body);
        let deadline = Instant::now() + Duration::from_millis(150);
        let ops =
            capture_diff_slices_deadline(Algorithm::Myers, &old_lines, &new_lines, Some(deadline));
        let mut events = vec![Some(event); new_lines.len()];
        for op in &ops {
            match *op {
                DiffOp::Equal {
                    old_index,
                    new_index,
                    len,
                } => {
                    for k in 0..len {
                        events[new_index + k] = old_events.get(old_index + k).copied().flatten();
                    }
                }
                DiffOp::Delete { old_len, .. } => removed += old_len,
                DiffOp::Insert {
                    new_index, new_len, ..
                } => {
                    added += new_len;
                    inserted.extend(new_index..new_index + new_len);
                }
                DiffOp::Replace {
                    old_len,
                    new_index,
                    new_len,
                    ..
                } => {
                    removed += old_len;
                    added += new_len;
                    inserted.extend(new_index..new_index + new_len);
                }
            }
        }
        stored_runs = Some(compress(&events));
        c.execute(
            "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
            params![hash, body.as_bytes()],
        )?;
    }
    c.execute(
        "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin, missing)
         VALUES (?1, '', ?2, ?3, ?4, ?5, 'event', ?6)",
        params![workspace, path, event, event, hash, missing],
    )?;
    let version = c.last_insert_rowid();
    if let Some(runs) = stored_runs {
        c.execute(
            "INSERT INTO provenance(version, runs) VALUES (?1, ?2)",
            params![version, serde_json::to_string(&runs)?],
        )?;
    }
    if let Some(body) = text {
        let new_lines = lines(body);
        let mut seen = HashSet::new();
        let mut stmt = c.prepare_cached(
            "INSERT INTO line_events(workspace, path, text, event) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for index in inserted {
            let trimmed = new_lines[index].trim();
            if matchable(trimmed) && seen.insert(trimmed) {
                stmt.execute(params![workspace, path, trimmed, event])?;
            }
        }
    }
    Ok(Stored {
        version,
        added,
        removed,
    })
}

/// What stood at a path before the apply.
pub enum Stood {
    /// No file.
    Nothing,
    Bytes(Vec<u8>),
    /// A file of which only the SHA-256 is known, or not even that: it is no new one, and a revert
    /// that took it for one would delete it.
    Lost(Option<String>),
}

impl Stood {
    pub fn of(content: &Content) -> Stood {
        let bytes = content.bytes().map(<[u8]>::to_vec);
        bytes.map_or(Stood::Nothing, Stood::Bytes)
    }
}

/// One file the apply wrote.
pub struct Written {
    pub path: String,
    /// What it is now and what it was besides its text.
    pub kinds: Kinds,
    pub before: Stood,
    /// The bytes written, `None` for a deletion.
    pub after: Option<Vec<u8>>,
    /// `claude-code`, `codex`, or `other` for a file merged from several agents.
    pub actor: String,
}

pub struct Record<'a> {
    pub workspace: &'a str,
    pub run: &'a str,
    pub number: i64,
    pub files: &'a [Written],
    pub now: i64,
}

pub struct Recorded {
    pub session: i64,
    pub episode: i64,
}

fn confidence() -> Value {
    json!({
        "level": "exact",
        "percent": null,
        "reason": coded!("confidence.exact.apply", json!({}), "LEMON wrote this when a Run was applied."),
    })
}

fn line(text: &str, max: usize) -> String {
    let one: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= max {
        one
    } else {
        let head: String = one.chars().take(max - 1).collect();
        format!("{head}…")
    }
}

/// Writes step 5's journal rows in `c`'s transaction.
pub fn record(c: &Connection, r: &Record<'_>) -> Result<Recorded> {
    let session_number = next_number(c, r.workspace)?;
    let session_seq = next_seq(c)?;
    let title = format!("Run #{}", r.number);
    c.execute(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, run, day, seq)
         VALUES (?1, 'other', 'LEMON Run', NULL, ?2, ?3, 1, NULL, '', NULL, 'ended', ?4, ?4, ?4,
           0, 0, 0, 0, '[]', 0, 'run', NULL, ?5, ?6, ?7)",
        params![
            r.workspace,
            session_number,
            title,
            r.now,
            r.run,
            r.now.div_euclid(86_400_000),
            session_seq
        ],
    )?;
    let session = c.last_insert_rowid();
    let episode_number = next_number(c, r.workspace)?;
    let episode_seq = next_seq(c)?;
    c.execute(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (?1, ?2, ?3, 'other', ?4, NULL, ?5, 'done', ?6, ?6, 0, 0, 0, '[]', 0, ?7)",
        params![
            episode_number,
            r.workspace,
            session,
            format!("Run #{} applied", r.number),
            r.run,
            r.now,
            episode_seq
        ],
    )?;
    let episode = c.last_insert_rowid();
    let mut last_edit = 0;
    for file in r.files {
        baseline(c, r.workspace, &file.path, &file.before)?;
        let (text, hash) = match &file.after {
            Some(bytes) => (text_of(bytes).map(str::to_owned), digest(bytes)),
            None => (Some(String::new()), empty_hash()),
        };
        let seq = next_seq(c)?;
        let missing = file.after.is_none();
        let text = text.as_deref();
        let stored = store_version(c, r.workspace, &file.path, text, &hash, missing, seq)?;
        let summary = line(
            &format!(
                "Run #{} applied {} (+{} -{})",
                r.number, file.path, stored.added, stored.removed
            ),
            140,
        );
        let mut detail = json!({
            "kind": "edit", "path": file.path, "added": stored.added, "removed": stored.removed,
            "version": stored.version, "run": r.run,
        });
        if matches!(file.before, Stood::Lost(_)) {
            detail["created"] = json!(false);
        }
        if file.kinds != Kinds::default() {
            detail["file"] = json!(file.kinds);
        }
        c.execute(
            "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
               summary_code, files, detail, call, confidence, step)
             VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'edit', ?7, NULL, ?8, ?9, NULL, ?10, NULL)",
            params![
                seq,
                r.workspace,
                session,
                episode,
                r.now,
                file.actor,
                summary,
                serde_json::to_string(&[&file.path])?,
                serde_json::to_string(&detail)?,
                serde_json::to_string(&confidence())?,
            ],
        )?;
        last_edit = seq;
    }
    let edits = i64::try_from(r.files.len()).unwrap_or(0);
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE episodes SET edits=?2, last_edit=?3, seq=?4 WHERE id=?1",
        params![episode, edits, last_edit, seq],
    )?;
    c.execute(
        "UPDATE sessions SET edits=?2, last_edit=?3, seq=?4 WHERE id=?1",
        params![session, edits, last_edit, seq],
    )?;
    Ok(Recorded { session, episode })
}
