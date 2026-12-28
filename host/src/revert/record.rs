//! What an applied revert writes to the journal (docs/extension.md section 13.5, step 6): one
//! version and one `edit` event per file written, all in the person session of the workspace in a
//! new episode titled `Revert #14`, the `revert` event, and the retired assumptions.
//!
//! The rows follow `journal/rows.rs` (`store_version`, `add_event`, `create_ep`): the same tables
//! and the same provenance, written here because those functions are private to the journal.
use crate::{changes::data::Kinds, coded, coded::Coded};
use anyhow::{Result, anyhow};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

/// A person session groups saves, and reverts, until this long passes without one (section 3.1).
const PERSON_GAP: i64 = 30 * 60 * 1000;

fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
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

/// What storing a version did.
pub struct Stored {
    pub version: i64,
    pub added: usize,
    pub removed: usize,
}

/// Stores `text` as the next version of a path, with its provenance computed from the previous
/// version. `text` is `None` for a hash-only version.
fn store_version(c: &Connection, workspace: &str, file: &Written, event: i64) -> Result<Stored> {
    let (tree, path, hash) = (&file.tree, &file.path, &file.hash);
    let text = file.text.as_deref();
    let previous: Option<(i64, String)> = c
        .query_row(
            "SELECT id, hash FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3
             ORDER BY id DESC LIMIT 1",
            params![workspace, tree, path],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (mut added, mut removed) = (0, 0);
    let mut stored_runs: Option<Runs> = None;
    let mut inserted: Vec<usize> = Vec::new();
    if let Some(body) = text {
        let old_text: Option<String> = match &previous {
            Some((_, old_hash)) => {
                if *old_hash == crate::domain::digest(b"") {
                    Some(String::new())
                } else {
                    let data: Option<Vec<u8>> = c
                        .query_row("SELECT data FROM blobs WHERE hash=?1", [old_hash], |r| {
                            r.get(0)
                        })
                        .optional()?;
                    data.and_then(|b| String::from_utf8(b).ok())
                }
            }
            None => None,
        };
        let old_lines = old_text.as_deref().map(lines).unwrap_or_default();
        let old_events: Vec<Option<i64>> = match (&previous, &old_text) {
            (Some((id, _)), Some(_)) => {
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
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'event', ?7)",
        params![workspace, tree, path, event, event, hash, file.missing],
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

/// One file the revert wrote.
pub struct Written {
    pub tree: String,
    pub path: String,
    /// The text now in the file, `None` when it is only known by its hash.
    pub text: Option<String>,
    pub hash: String,
    /// The revert took the file away: an empty one it left has the same text and hash.
    pub missing: bool,
    /// What it is now and what it was besides its text, where the revert had to know it.
    pub kinds: Kinds,
}

/// Everything step 6 needs.
pub struct Record<'a> {
    pub workspace: &'a str,
    pub revert: &'a str,
    pub change: &'a str,
    pub target: &'a Value,
    pub target_text: &'a str,
    pub episode_title: String,
    pub files: Vec<Written>,
    pub partial: Vec<String>,
    /// The files that git holds staged with other content than the revert leaves.
    pub staged: Vec<String>,
    pub retire: Vec<i64>,
    /// The edits an undo of a task was made of; empty for any other.
    pub edits: &'a [i64],
    pub digest: &'a str,
    pub now: i64,
}

fn person_session(
    c: &Connection,
    workspace: &str,
    now: i64,
    number: Option<i64>,
) -> Result<(i64, i64)> {
    let found: Option<i64> = c
        .query_row(
            "SELECT id FROM sessions WHERE workspace=?1 AND actor='person' AND updated>?2
             ORDER BY updated DESC, id DESC LIMIT 1",
            params![workspace, now - PERSON_GAP],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = found {
        return Ok((id, next_number(c, workspace)?));
    }
    let number = match number {
        Some(n) => n,
        None => next_number(c, workspace)?,
    };
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, day, seq)
         VALUES (?1, 'person', 'person', NULL, ?2, 'Your edits', 0, NULL, '', NULL, 'idle', ?3, ?3,
           NULL, 0, 0, 0, 0, '[]', 0, 'person', NULL, ?4, ?5)",
        params![workspace, number, now, now.div_euclid(86_400_000), seq],
    )?;
    Ok((c.last_insert_rowid(), number))
}

fn confidence_exact() -> Value {
    json!({
        "level": "exact",
        "percent": null,
        "reason": coded!("changes.confidence.exactRevert", json!({}), "Made by an undo in LEMON."),
    })
}

#[allow(clippy::too_many_arguments)]
fn insert_event(
    c: &Connection,
    seq: i64,
    workspace: &str,
    session: i64,
    episode: i64,
    at: i64,
    kind: &str,
    summary: &str,
    summary_code: Option<&Coded>,
    files: &[String],
    detail: &Value,
    confidence: Option<&Value>,
) -> Result<()> {
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, 'person', ?6, ?7, ?8, ?9, ?10, NULL, ?11, NULL)",
        params![
            seq,
            workspace,
            session,
            episode,
            at,
            kind,
            summary,
            summary_code.map(serde_json::to_string).transpose()?,
            serde_json::to_string(files)?,
            serde_json::to_string(detail)?,
            confidence.map(serde_json::to_string).transpose()?,
        ],
    )?;
    Ok(())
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

/// A revert of a whole agent session, or of its newest episode, changes what its row reads
/// (`Undone by you`, section 6.3): the session takes a new `seq`, so that `journal.since` sends
/// it again with its Now line.
fn reverted_session(c: &Connection, workspace: &str, target: &Value) -> Result<()> {
    let session = match target["kind"].as_str() {
        Some("session") => target["session"].as_i64(),
        Some("episode") => match target["episode"].as_i64() {
            Some(episode) => c
                .query_row(
                    "SELECT session FROM episodes e WHERE id=?1 AND workspace=?2 AND NOT EXISTS
                       (SELECT 1 FROM episodes n WHERE n.session=e.session
                          AND (n.started>e.started OR (n.started=e.started AND n.id>e.id)))",
                    params![episode, workspace],
                    |r| r.get(0),
                )
                .optional()?,
            None => None,
        },
        _ => None,
    };
    if let Some(session) = session {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE sessions SET seq=?3 WHERE id=?1 AND workspace=?2 AND actor<>'person'",
            params![session, workspace, seq],
        )?;
    }
    Ok(())
}

/// How many of the files a revert left alone its line in the timeline names.
const NAMED: usize = 3;

/// The line of the `revert` event: what was reverted, and what was left as it was.
fn summary_of(r: &Record<'_>) -> (String, Coded) {
    let done = format!(
        "Undid {} ({} {})",
        r.target_text,
        r.files.len(),
        if r.files.len() == 1 { "file" } else { "files" }
    );
    let mut args =
        json!({ "target": r.target_text, "files": r.files.len(), "count": r.files.len() });
    if r.partial.is_empty() {
        let text = line(&done, 140);
        return (text.clone(), coded!("revert.summary", args, text));
    }
    let named = r.partial[..r.partial.len().min(NAMED)].join(", ");
    let more = r.partial.len().saturating_sub(NAMED);
    args["paths"] = json!(named);
    if more == 0 {
        let text = line(&format!("{done}. Left as they were: {named}"), 200);
        return (text.clone(), coded!("revert.summaryPartial", args, text));
    }
    args["more"] = json!(more);
    let text = line(
        &format!("{done}. Left as they were: {named} and {more} more"),
        200,
    );
    (
        text.clone(),
        coded!("revert.summaryPartialMore", args, text),
    )
}

/// Writes step 6 of the apply and returns the result of the revert, which is stored with it.
pub fn record(c: &Connection, r: &Record<'_>) -> Result<Value> {
    let (session, number) = person_session(c, r.workspace, r.now, None)?;
    // The revert's own episode: `Revert #14`, done at once (section 13.5).
    let episode_seq = next_seq(c)?;
    c.execute(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (?1, ?2, ?3, 'person', ?4, NULL, NULL, 'done', ?5, ?5, 0, 0, 0, '[]', 0, ?6)",
        params![
            number,
            r.workspace,
            session,
            r.episode_title,
            r.now,
            episode_seq
        ],
    )?;
    let episode = c.last_insert_rowid();
    let paths: Vec<String> = r
        .files
        .iter()
        .map(|f| super::joined(&f.tree, &f.path))
        .collect();
    let revert_seq = next_seq(c)?;
    let mut detail = json!({
        "kind": "revert", "revert": r.revert, "target": r.target, "files": paths,
    });
    if !r.partial.is_empty() {
        detail["partial"] = json!(r.partial);
    }
    if !r.edits.is_empty() {
        detail["edits"] = json!(r.edits);
    }
    let (summary, code) = summary_of(r);
    insert_event(
        c,
        revert_seq,
        r.workspace,
        session,
        episode,
        r.now,
        "revert",
        &summary,
        Some(&code),
        &paths,
        &detail,
        None,
    )?;
    let mut last_edit = 0;
    for file in &r.files {
        let seq = next_seq(c)?;
        let stored = store_version(c, r.workspace, file, seq)?;
        let mut detail = json!({
            "kind": "edit", "path": file.path, "added": stored.added,
            "removed": stored.removed, "version": stored.version, "via": revert_seq,
        });
        if file.kinds != Kinds::default() {
            detail["file"] = json!(file.kinds);
        }
        insert_event(
            c,
            seq,
            r.workspace,
            session,
            episode,
            r.now,
            "edit",
            &line(
                &format!(
                    "Undid {} (+{} -{})",
                    super::joined(&file.tree, &file.path),
                    stored.added,
                    stored.removed
                ),
                140,
            ),
            None,
            std::slice::from_ref(&file.path),
            &detail,
            Some(&confidence_exact()),
        )?;
        last_edit = seq;
    }
    let edits = i64::try_from(r.files.len()).unwrap_or(0);
    for id in &r.retire {
        let current: Option<(String, String)> = c
            .query_row(
                "SELECT status, key FROM decisions WHERE id=?1 AND workspace=?2",
                params![id, r.workspace],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        // A person's confirmation is never undone by a revert: only an assumption is retired.
        let Some((status, key)) = current else {
            continue;
        };
        if status != "assumption" {
            continue;
        }
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE decisions SET status='retired', seq=?2 WHERE id=?1",
            params![id, seq],
        )?;
        let event = next_seq(c)?;
        insert_event(
            c,
            event,
            r.workspace,
            session,
            episode,
            r.now,
            "decision",
            &line(&format!("Retired: {key}"), 140),
            None,
            &[],
            &json!({ "kind": "decision", "decision": id, "action": "retired" }),
            None,
        )?;
    }
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE episodes SET edits=?2, last_edit=?3, seq=?4 WHERE id=?1",
        params![episode, edits, last_edit, seq],
    )?;
    c.execute(
        "UPDATE sessions SET edits=edits+?2, last_edit=MAX(last_edit, ?3), updated=MAX(updated, ?4),
           state='idle', ended=NULL, title=CASE WHEN edits=0 THEN 'Your edits' ELSE title END,
           seq=?5 WHERE id=?1",
        params![session, edits, last_edit, r.now, seq],
    )?;
    let mut result = json!({
        "revert": r.revert, "files": paths, "session": session, "episode": episode,
        "number": number,
    });
    if !r.partial.is_empty() {
        result["partial"] = json!(r.partial);
    }
    if !r.staged.is_empty() {
        result["staged"] = json!(r.staged);
    }
    c.execute(
        "INSERT INTO reverts(id, workspace, change, target, digest, files, session, episode,
           result, at, seq) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            r.revert,
            r.workspace,
            r.change,
            serde_json::to_string(r.target)?,
            r.digest,
            serde_json::to_string(&paths)?,
            session,
            episode,
            serde_json::to_string(&result)?,
            r.now,
            seq
        ],
    )?;
    if edits == 0 && r.partial.is_empty() {
        return Err(anyhow!("a revert with no file"));
    }
    reverted_session(c, r.workspace, r.target)?;
    Ok(result)
}
