//! Storing what a transcript says (docs/extension.md sections 3.3, 11.1 and 11.5). Facts go
//! through the journal's channel merge (`Journal::transcript_facts`), so a transcript adds nothing a
//! hook or a stream stored already. Usage, titles, modes and edits that carry their text are
//! stored here, each once.
use super::{
    filling,
    item::{Edit, EditKind, End, Item},
};
use crate::{
    api::ApiResult,
    journal::{
        Instruction, Journal, SLICE, Shared, SpoolFile, Turn, edit_path, internal, is_title_of,
        other_tree, title_line,
    },
    session::{Fact, SessionBrief},
    usage::{
        codex,
        store::{Extras, Increment, Later, Recorded, record, record_call, settle},
    },
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// What the caller wants applied around the items.
#[derive(Debug, Clone, Default)]
pub struct Context {
    /// Billing the host knows for the tool (section 17.2), stored with the first usage.
    pub billing: Option<&'static str>,
}

/// What applying items stored.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Applied {
    pub usage: usize,
    pub edits: usize,
}

fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// The key a call has for an edit of `rel`.
fn edit_key(call: &str, rel: &str) -> String {
    format!("{call}\n{rel}")
}

/// Where a session keeps its edits of one file.
struct Spot {
    /// The file's tree, when it is another checkout of the repository than the session's.
    tree: Option<String>,
    /// Its path in its tree.
    rel: String,
    /// The key of the call that edits it.
    key: String,
}

/// The spot of the absolute file of `e` for a session in `cwd`; `None` when the file is in no
/// checkout of the repository.
fn spot(c: &Connection, session: i64, cwd: &Path, e: &Edit) -> Result<Option<Spot>> {
    let (tree, rel) = match relative(cwd, &e.path) {
        Some(rel) => (None, rel),
        None => {
            let (workspace, _) = session_tree(c, session)?;
            match other_tree(c, &workspace, cwd, &e.path)? {
                Some((found, rel)) => (Some(found.tree), rel),
                None => return Ok(None),
            }
        }
    };
    let key = edit_key(&e.call, &edit_path(tree.as_deref(), &rel));
    Ok(Some(Spot { tree, rel, key }))
}

fn call_known(c: &Connection, session: i64, key: &str) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT event FROM calls WHERE session=?1 AND call=?2",
        params![session, key],
        |r| r.get(0),
    )
    .optional()?)
}

/// The tree-relative path of an absolute file, `None` outside the tree.
pub fn relative(tree: &Path, raw: &str) -> Option<String> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return None;
    }
    path.strip_prefix(tree)
        .ok()
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .filter(|rel| !rel.is_empty())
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

/// Stores one event of a session directly. `key` makes it once-only. Returns the event ID, or
/// `None` when the key was stored before.
#[allow(clippy::too_many_arguments)]
fn add_event(
    c: &Connection,
    session: i64,
    at: i64,
    kind: &str,
    summary: &str,
    files: &[String],
    detail: &Value,
    key: Option<&str>,
    confidence: Option<&Value>,
) -> Result<Option<i64>> {
    if let Some(key) = key
        && call_known(c, session, key)?.is_some()
    {
        return Ok(None);
    }
    let (workspace, actor): (String, String) = c.query_row(
        "SELECT workspace, actor FROM sessions WHERE id=?1",
        [session],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let episode = episode_at(c, session, at)?;
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, NULL, ?11, NULL)",
        params![
            seq,
            workspace,
            session,
            episode,
            at,
            actor,
            kind,
            summary,
            serde_json::to_string(files)?,
            detail.to_string(),
            confidence.map(Value::to_string)
        ],
    )?;
    if let Some(key) = key {
        c.execute(
            "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
            params![session, key, seq],
        )?;
        if kind == "edit" {
            c.execute(
                "UPDATE events SET call=?2 WHERE id=?1",
                params![seq, key.split('\n').next()],
            )?;
        }
    }
    let edit = i64::from(kind == "edit");
    if let Some(episode) = episode {
        c.execute(
            "UPDATE episodes SET edits=edits+?2, last_edit=CASE WHEN ?2=1 THEN ?3 ELSE last_edit END,
               seq=?3 WHERE id=?1",
            params![episode, edit, seq],
        )?;
    }
    c.execute(
        "UPDATE sessions SET edits=edits+?2, last_edit=CASE WHEN ?2=1 THEN ?3 ELSE last_edit END,
           updated=MAX(updated, ?4), seq=?3 WHERE id=?1",
        params![session, edit, seq, at],
    )?;
    Ok(Some(seq))
}

/// The lines of `new` that `old` does not hold (each line of `old` matches one line of `new`).
fn inserted_lines<'a>(old: &str, new: &'a str) -> Vec<&'a str> {
    let mut have: HashMap<&str, usize> = HashMap::new();
    for line in old.lines().map(str::trim) {
        *have.entry(line).or_default() += 1;
    }
    new.lines()
        .map(str::trim)
        .filter(|line| match have.get_mut(line) {
            Some(n) if *n > 0 => {
                *n -= 1;
                false
            }
            _ => true,
        })
        .collect()
}

fn latest_text(c: &Connection, workspace: &str, tree: &str, rel: &str) -> Result<Option<String>> {
    let hash: Option<String> = c
        .query_row(
            "SELECT hash FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3
             ORDER BY id DESC LIMIT 1",
            params![workspace, tree, rel],
            |r| r.get(0),
        )
        .optional()?;
    let Some(hash) = hash else {
        return Ok(None);
    };
    let data: Option<Vec<u8>> = c
        .query_row("SELECT data FROM blobs WHERE hash=?1", [&hash], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(data.and_then(|d| String::from_utf8(d).ok()))
}

fn session_tree(c: &Connection, session: i64) -> Result<(String, String)> {
    Ok(c.query_row(
        "SELECT workspace, tree FROM sessions WHERE id=?1",
        [session],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

/// A line the content lookup may match: four characters once trimmed and one letter or digit.
fn matchable(trimmed: &str) -> bool {
    trimmed.chars().count() >= 4 && trimmed.chars().any(char::is_alphanumeric)
}

/// The patch of an edit: the one the transcript holds, else its old and its new text as one, with
/// the lines around the ones that differ (the scan of section 4.8 finds its place by them).
fn patch_text(old: Option<&str>, new: Option<&str>, diff: Option<&str>) -> String {
    match diff {
        Some(diff) => diff.to_owned(),
        None => crate::journal::text_patch(old.unwrap_or(""), new.unwrap_or("")),
    }
}

/// The lines a diff inserts. A `unified` one has file headers, which are no lines of it.
fn diff_inserted(diff: &str, unified: bool) -> Vec<&str> {
    diff.lines()
        .filter(|l| l.starts_with('+') && !(unified && l.starts_with("+++")))
        .map(|l| &l[1..])
        .collect()
}

fn diff_counts(diff: &str, unified: bool) -> (usize, usize) {
    let mut added = 0;
    let mut removed = 0;
    for line in diff.lines() {
        if line.starts_with('+') && !(unified && line.starts_with("+++")) {
            added += 1;
        } else if line.starts_with('-') && !(unified && line.starts_with("---")) {
            removed += 1;
        }
    }
    (added, removed)
}

impl Context {
    fn extras(&self) -> Extras {
        Extras {
            billing: self.billing,
            ..Extras::default()
        }
    }
}

/// An edit that holds only a patch: an `edit` event with no version, its inserted lines indexed
/// for the content lookup of section 13.8, and its confidence by section 18.
fn apply_patch(j: &mut Journal, session: i64, e: &Edit, cwd: &Path) -> ApiResult<bool> {
    let EditKind::Patch { old, new, diff } = &e.kind else {
        return Ok(false);
    };
    j.transact(|c| {
        let (tree, shown, key) = match spot(c, session, cwd, e)? {
            Some(spot) => (spot.tree, spot.rel, spot.key),
            None => (None, e.path.clone(), edit_key(&e.call, &e.path)),
        };
        if call_known(c, session, &key)?.is_some() || call_known(c, session, &e.call)?.is_some() {
            return Ok(false);
        }
        let patch = patch_text(old.as_deref(), new.as_deref(), diff.as_deref());
        let inserted = diff_inserted(&patch, diff.is_some());
        let (added, removed) = diff_counts(&patch, diff.is_some());
        // The lines around the change are in the file already: the agent claims none of them.
        let claims: String = match diff {
            Some(diff) => diff.clone(),
            None => inserted.join("\n"),
        };
        let claimed = Journal::claimed_lines(&claims)
            .into_iter()
            .filter(|l| !l.starts_with('-'))
            .collect::<Vec<_>>();
        let claimed: Vec<&str> = claimed
            .iter()
            .map(|l| l.strip_prefix('+').unwrap_or(l).trim())
            .filter(|l| !l.is_empty())
            .collect();
        let inserted_trim: Vec<&str> = inserted.iter().map(|l| l.trim()).collect();
        let confidence = Journal::likely_confidence(&claimed, &inserted_trim, Some(e.at), e.at);
        let mut detail = json!({
            "kind": "edit", "path": shown, "added": added, "removed": removed,
            "version": null, "patch": patch,
        });
        if e.before.as_ref().is_some_and(SpoolFile::missing) {
            detail["created"] = json!(true);
        }
        if let Some(tree) = tree {
            detail["tree"] = json!(tree);
        }
        if let Some(agent) = &e.subagent {
            detail["subagent"] = json!(agent);
        }
        let summary = format!("Edited {shown} (+{added} -{removed})");
        let id = add_event(
            c,
            session,
            e.at,
            "edit",
            &summary,
            std::slice::from_ref(&shown),
            &detail,
            Some(&key),
            Some(&confidence),
        )?;
        let Some(id) = id else {
            return Ok(false);
        };
        let (workspace, _) = session_tree(c, session)?;
        let mut seen = std::collections::HashSet::new();
        for line in inserted_trim {
            if matchable(line) && seen.insert(line) {
                c.execute(
                    "INSERT INTO line_events(workspace, path, text, event) VALUES (?1, ?2, ?3, ?4)",
                    params![workspace, shown, line, id],
                )?;
            }
        }
        Ok(true)
    })
    .map_err(internal)
}

/// An edit with the whole new text: the journal stores the version from it, and the edit is
/// Likely by section 18 (the text is the tool call's own, not a captured file).
fn apply_full(j: &mut Journal, session: i64, e: &Edit, body: &str, cwd: &Path) -> ApiResult<bool> {
    let (known, spot, workspace, own) = j
        .transact(|c| {
            let spot = spot(c, session, cwd, e)?;
            let mut known = call_known(c, session, &e.call)?.is_some();
            if let Some(spot) = &spot {
                known |= call_known(c, session, &spot.key)?.is_some();
            }
            let (workspace, own) = session_tree(c, session)?;
            Ok((known, spot, workspace, own))
        })
        .map_err(internal)?;
    if known {
        return Ok(false);
    }
    let told = e
        .before
        .as_ref()
        .filter(|file| file.text.is_some() || file.missing())
        .map(|file| file.text.clone().unwrap_or_default());
    let before = match (&spot, told) {
        (_, Some(text)) => text,
        (Some(spot), None) => j
            .transact(|c| {
                let tree = spot.tree.as_ref().unwrap_or(&own);
                latest_text(c, &workspace, tree, &spot.rel)
            })
            .map_err(internal)?
            .unwrap_or_default(),
        (None, None) => String::new(),
    };
    let file = SpoolFile {
        path: e.path.clone(),
        text: Some(body.to_owned()),
        hash: None,
        size: Some(body.len() as u64),
    };
    let mut facts = Vec::new();
    if let Some(file) = &e.before {
        facts.push(Fact::EditBaseline {
            call: e.call.clone(),
            file: file.clone(),
        });
    }
    facts.push(Fact::Edit {
        call: e.call.clone(),
        name: e.name.clone(),
        path: e.path.clone(),
        file: Some(file),
        subagent: e.subagent.clone(),
    });
    j.transcript_facts(session, e.at, &facts)?;
    if let Some(spot) = spot {
        let claimed = Journal::claimed_lines(body);
        let inserted = inserted_lines(&before, body);
        let confidence = Journal::likely_confidence(&claimed, &inserted, Some(e.at), e.at);
        j.transact(|c| {
            if let Some(event) = call_known(c, session, &spot.key)? {
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE events SET confidence=?2, seq=?3 WHERE id=?1",
                    params![event, confidence.to_string(), seq],
                )?;
            }
            Ok(())
        })
        .map_err(internal)?;
    }
    Ok(true)
}

fn apply_edit(j: &mut Journal, session: i64, e: &Edit, cwd: &Path) -> ApiResult<bool> {
    match &e.kind {
        EditKind::Full(body) => apply_full(j, session, e, body, cwd),
        EditKind::Delete => {
            let known = j
                .transact(|c| Ok(call_known(c, session, &e.call)?.is_some()))
                .map_err(internal)?;
            if known {
                return Ok(false);
            }
            j.transcript_facts(
                session,
                e.at,
                &[Fact::Edit {
                    call: e.call.clone(),
                    name: e.name.clone(),
                    path: e.path.clone(),
                    file: Some(SpoolFile {
                        path: e.path.clone(),
                        text: None,
                        hash: None,
                        size: None,
                    }),
                    subagent: e.subagent.clone(),
                }],
            )?;
            Ok(true)
        }
        EditKind::Patch { .. } => apply_patch(j, session, e, cwd),
    }
}

fn set_title(c: &Connection, session: i64, at: i64, text: &str) -> Result<()> {
    let title: String = c.query_row("SELECT title FROM sessions WHERE id=?1", [session], |r| {
        r.get(0)
    })?;
    let clean = title_line(text);
    if clean.is_empty() || is_title_of(&title, text) {
        return Ok(());
    }
    let first_prompt: Option<String> = c
        .query_row(
            "SELECT detail FROM events WHERE session=?1 AND kind='prompt' ORDER BY id LIMIT 1",
            [session],
            |r| r.get(0),
        )
        .optional()?;
    let from_prompt = first_prompt
        .and_then(|d| serde_json::from_str::<Value>(&d).ok())
        .is_some_and(|d| {
            d.get("text")
                .and_then(Value::as_str)
                .is_some_and(|text| is_title_of(&title, text))
        });
    let from_transcript = call_known(c, session, &format!("title\n{title}"))?.is_some();
    let overridable = title.is_empty() || from_prompt || from_transcript;
    if !overridable {
        return Ok(());
    }
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE sessions SET title=?2, title_set=1, updated=MAX(updated, ?3), seq=?4 WHERE id=?1",
        params![session, clean, at, seq],
    )?;
    // The marker needs an event ID: the session's newest event stands in for it.
    let anchor: Option<i64> = c
        .query_row(
            "SELECT MAX(id) FROM events WHERE session=?1",
            [session],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    c.execute(
        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, format!("title\n{clean}"), anchor.unwrap_or(0)],
    )?;
    Ok(())
}

/// Whether a line of `at` is of an older turn: an instruction of the session came after it, or its
/// agent went on while an import reads the lines from before.
fn is_older(c: &Connection, session: i64, at: i64) -> Result<bool> {
    let newest: Option<i64> = c
        .prepare_cached("SELECT MAX(started) FROM episodes WHERE session=?1")?
        .query_row([session], |r| r.get(0))?;
    Ok(newest.is_some_and(|newest| newest > at) || filling::outlived(c, session)?)
}

/// A line ended the turn it is of: the agent waits, and the episode ended the way the line says. One
/// whose sub-agent works on in the background goes on (section 9.2). The newest turn ends so only
/// where the lines tell (`tells`).
fn idle(c: &Connection, session: i64, at: i64, end: End, tells: bool) -> Result<()> {
    let end = match end {
        End::Done | End::Failed => Some("done"),
        End::Interrupted => Some("interrupted"),
        End::Interim => None,
    };
    // A turn that ended after the next one began in the journal: that one goes on. The instruction
    // of the next one made this one `done`, which a stopped turn is not.
    if is_older(c, session, at)? {
        if let Some(end) = end
            && let Some(episode) = episode_at(c, session, at)?
        {
            // One stored after the next one began has the start of that one as its end.
            let seq = next_seq(c)?;
            c.execute(
                "UPDATE episodes
                 SET state=CASE WHEN state='running' OR ?2='interrupted' THEN ?2 ELSE state END,
                   ended=?3, seq=?4
                 WHERE id=?1 AND (state='running' OR ended>?3
                   OR state='done' AND ?2='interrupted')",
                params![episode, end, at, seq],
            )?;
        }
        return Ok(());
    }
    if !tells {
        return Ok(());
    }
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE sessions SET state='idle', updated=MAX(updated, ?2), seq=?3
         WHERE id=?1 AND state='running'",
        params![session, at, seq],
    )?;
    let waits: bool = c
        .prepare_cached("SELECT state='idle' FROM sessions WHERE id=?1")?
        .query_row([session], |r| r.get(0))?;
    if let Some(end) = end
        && waits
    {
        // The session can wait already, while its episode runs on for a sub-agent.
        c.execute(
            "UPDATE episodes SET state=?2, ended=?3, seq=?4 WHERE session=?1 AND state='running'",
            params![session, end, at, seq],
        )?;
        if end == "interrupted" {
            // A `Stop` hook ended the turn, another one sent the agent on, and then the person
            // stopped it.
            c.execute(
                "UPDATE episodes SET state='interrupted', ended=?2, seq=?3
                 WHERE id=(SELECT id FROM episodes WHERE session=?1
                           ORDER BY started DESC, id DESC LIMIT 1)
                   AND state='done' AND ended<?2",
                params![session, at, seq],
            )?;
        }
    }
    Ok(())
}

/// The newest turn is over, and its duration line says whether a sub-agent works on: its episode
/// is open only then, whoever ended the turn. A session that still runs hears it from the `Stop`
/// hook, or began another turn.
fn recount(c: &Connection, session: i64, at: i64, waits: bool) -> Result<()> {
    if is_older(c, session, at)? {
        return Ok(());
    }
    let seq = next_seq(c)?;
    let changed = if waits {
        c.execute(
            "UPDATE episodes SET state='running', ended=NULL, seq=?2
             WHERE id=(SELECT id FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1)
               AND state='done' AND EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND state='idle')",
            params![session, seq],
        )?
    } else {
        c.execute(
            "UPDATE episodes SET state='done', ended=?3, seq=?2 WHERE session=?1 AND state='running'
               AND EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND state='idle')",
            params![session, seq, at],
        )?
    };
    if changed > 0 {
        c.execute(
            "UPDATE sessions SET seq=?2 WHERE id=?1",
            params![session, seq],
        )?;
    }
    Ok(())
}

/// The turn that had ended goes on: the agent works again, for the same instruction. Where the hooks
/// run (`tells` is false) the end that `Stop` told counts, unless this line came after it: another
/// `Stop` hook sent the agent on, and no hook says that until its next tool call.
fn went_on(c: &Connection, session: i64, at: i64, tells: bool) -> Result<()> {
    if is_older(c, session, at)? {
        return Ok(());
    }
    if !tells {
        let ended: Option<i64> = c
            .prepare_cached("SELECT MAX(ended) FROM episodes WHERE session=?1")?
            .query_row([session], |r| r.get(0))?;
        if ended.is_none_or(|ended| ended >= at) {
            return Ok(());
        }
    }
    let seq = next_seq(c)?;
    let changed = c.execute(
        "UPDATE sessions SET state='running', updated=MAX(updated, ?2), seq=?3
         WHERE id=?1 AND state='idle'",
        params![session, at, seq],
    )?;
    if changed > 0
        && let Some(episode) = episode_at(c, session, at)?
    {
        c.execute(
            "UPDATE episodes SET state='running', ended=NULL, seq=?2 WHERE id=?1",
            params![episode, seq],
        )?;
    }
    Ok(())
}

/// Whether the lines of a session LEMON does not lead say how its newest turn ends, or that it goes
/// on. In a session whose hooks run, the hooks do: a line only adds the end no `Stop` hook follows,
/// and that the agent went on after `Stop` (`went_on`). Cursor's line and hook say the same.
fn tells_turns(brief: &SessionBrief, end: Option<End>) -> bool {
    !brief.hooked
        || brief.actor == "cursor"
        || !matches!(end, None | Some(End::Done | End::Interim))
}

fn cursor_facts(line: i64, index: usize, name: &str, input: &Value) -> Vec<Fact> {
    let call = format!("cursor-{line}-{index}");
    let text = |k: &str| input.get(k).and_then(Value::as_str).map(str::to_owned);
    match name {
        "Shell" => vec![Fact::Command {
            call,
            command: text("command").unwrap_or_default(),
            subagent: None,
        }],
        "Read" => vec![Fact::Read {
            call,
            name: "Read".to_owned(),
            path: text("path"),
            pattern: None,
            subagent: None,
        }],
        "Grep" | "Glob" => vec![Fact::Read {
            call,
            name: name.to_owned(),
            path: text("path").or_else(|| text("target_directory")),
            pattern: text("pattern").or_else(|| text("glob_pattern")),
            subagent: None,
        }],
        _ => vec![Fact::Tool {
            call,
            name: name.to_owned(),
            input: input.clone(),
            subagent: None,
        }],
    }
}

/// The edit a Cursor transcript tool call stands for, when it is one.
fn cursor_edit(at: i64, line: i64, index: usize, name: &str, input: &Value) -> Option<Edit> {
    let path = input
        .get("path")
        .or_else(|| input.get("file_path"))
        .and_then(Value::as_str)?
        .to_owned();
    let text = |k: &str| input.get(k).and_then(Value::as_str).map(str::to_owned);
    let kind = match name {
        "Write" => EditKind::Full(
            text("contents")
                .or_else(|| text("content"))
                .unwrap_or_default(),
        ),
        "StrReplace" => EditKind::Patch {
            old: text("old_string"),
            new: text("new_string"),
            diff: None,
        },
        "Delete" => EditKind::Delete,
        _ => return None,
    };
    Some(Edit {
        at,
        call: format!("cursor-{line}-{index}"),
        name: name.to_owned(),
        path,
        kind,
        before: None,
        subagent: None,
    })
}

/// Stores `items` in `session`, in order. Facts that follow each other within a second and hold
/// no second prompt are stored together.
/// What the lines of a Cursor transcript say, less what the session has already, each thing at a
/// time of its own turn (section 11.4). The lines have no time and come with the file's, which for
/// Cursor's app is the end of the turn:
///
/// - an instruction is the prompt a hook reported, else a new one, and is stored here;
/// - a call a hook reported is joined to that hook's event and leaves the list;
/// - what is left takes the file's time, but never one outside its turn, nor one after the next
///   call of the turn that a hook timed.
fn cursor_items(
    j: &mut Journal,
    session: i64,
    items: Vec<Item>,
    cwd: &Path,
) -> ApiResult<Vec<Item>> {
    let mut lines: Vec<(i64, Item)> = Vec::with_capacity(items.len());
    let mut number = 0;
    for item in items {
        match item {
            Item::Line { line } => number = line,
            other => lines.push((number, other)),
        }
    }
    let prompts: Vec<Instruction> = lines
        .iter()
        .filter_map(|(line, item)| {
            let Item::Facts { at, facts } = item else {
                return None;
            };
            facts.iter().find_map(|fact| match fact {
                Fact::Prompt { text, .. } => Some(Instruction {
                    line: *line,
                    at: *at,
                    text: text.clone(),
                }),
                _ => None,
            })
        })
        .collect();
    j.cursor_instructions(session, &prompts)?;
    let mut turns = j.cursor_turns(session)?;
    // Each item left with its line, its time and whether the journal knew that time.
    let mut placed: Vec<(i64, i64, bool, Option<Item>)> = Vec::with_capacity(lines.len());
    for (line, mut item) in lines {
        if let Item::Facts { facts, .. } = &mut item {
            facts.retain(|f| !matches!(f, Fact::Prompt { .. }));
            if facts.is_empty() {
                continue;
            }
        }
        let turn = Turn::of(&turns, line);
        let at = turn.clamp(item.at().unwrap_or(turn.from));
        let joined = match &item {
            Item::Call {
                line,
                index,
                name,
                input,
                ..
            } => {
                // No call ID (section 11.4): the hooks may have reported it, by tool and input
                // within the turn.
                let call = format!("cursor-{line}-{index}");
                j.cursor_transcript_call(session, at, &call, name, input, cwd)?
            }
            _ => None,
        };
        // A reply a hook reported is stored under the line's key later, at the hook's time.
        let replied = match &item {
            Item::Facts { facts, .. } => match facts.as_slice() {
                [Fact::Message { text, .. }] => j.cursor_reply_at(session, at, text)?,
                _ => None,
            },
            _ => None,
        };
        if joined.is_some_and(|at| at < turn.from) {
            // The call showed that its turn began earlier.
            turns = j.cursor_turns(session)?;
        }
        placed.push((
            line,
            joined.or(replied).unwrap_or(at),
            joined.or(replied).is_some(),
            joined.is_none().then_some(item),
        ));
    }
    // What came before a call of known time came before that time.
    let mut next: Option<(i64, i64)> = None;
    for (line, at, known, _) in placed.iter_mut().rev() {
        let turn = Turn::of(&turns, *line).line;
        if *known {
            next = Some((turn, *at));
        } else if let Some((of, next)) = next
            && of == turn
        {
            *at = (*at).min(next - 1);
        }
    }
    let mut last: Option<(i64, i64)> = None;
    let mut out = Vec::with_capacity(placed.len());
    for (line, at, known, item) in placed {
        let turn = Turn::of(&turns, line);
        let at = match last {
            Some((of, last)) if of == turn.line => at.max(last),
            _ => at,
        };
        if known {
            last = Some((turn.line, at));
        }
        if let Some(mut item) = item {
            item.set_at(turn.clamp(at));
            out.push(item);
        }
    }
    Ok(out)
}

/// The items of a transcript on their way into the journal. They are stored a slice at a time, so
/// that nobody waits for the end of a long transcript (section 5.1).
struct Work {
    session: i64,
    ctx: Context,
    cwd: PathBuf,
    /// A Cursor transcript: after its lines the calls of the hooks are settled.
    cursor: bool,
    items: std::vec::IntoIter<Item>,
    /// Facts of about one second, which are stored in one transaction, each at its own time.
    buffer: Vec<(i64, Vec<Fact>)>,
    applied: Applied,
}

impl Work {
    fn new(j: &mut Journal, session: i64, items: Vec<Item>, ctx: &Context) -> ApiResult<Work> {
        let cwd = j.session_brief(session)?.cwd;
        let cursor = items.iter().any(|i| matches!(i, Item::Line { .. }));
        let items = if cursor {
            cursor_items(j, session, items, &cwd)?
        } else {
            items
        };
        Ok(Work {
            session,
            ctx: ctx.clone(),
            cwd,
            cursor,
            items: items.into_iter(),
            buffer: Vec::new(),
            applied: Applied::default(),
        })
    }

    /// Stores items until `until`, at least one. Returns whether that was the last of them.
    fn step(&mut self, j: &mut Journal, until: Option<Instant>) -> ApiResult<bool> {
        while let Some(item) = self.items.next() {
            self.store(j, item)?;
            if until.is_some_and(|until| Instant::now() >= until) {
                return Ok(false);
            }
        }
        self.flush(j)?;
        if self.cursor {
            j.cursor_settle(self.session)?;
        }
        Ok(true)
    }

    fn flush(&mut self, j: &mut Journal) -> ApiResult<()> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        let moments = std::mem::take(&mut self.buffer);
        j.transcript_moments(self.session, &moments)
    }

    fn store(&mut self, j: &mut Journal, item: Item) -> ApiResult<()> {
        let session = self.session;
        match item {
            Item::Steps { mut parsed } => {
                // The facts before them are stored first: the steps come after those events.
                self.flush(j)?;
                j.transact(|c| {
                    // Where LEMON's MCP server ran, it stored the `report_step` calls already.
                    if crate::steps::store::mcp_ran(c, session)? {
                        parsed.steps.retain(|d| d.source != "report_step");
                    }
                    crate::steps::record_parsed(c, session, &parsed)
                })
                .map_err(internal)?;
            }
            Item::Error { at, key, text } => {
                self.flush(j)?;
                j.agent_error(session, at, &key, &text)?;
            }
            Item::Facts { at, facts } => {
                // A model change has no call of its own: it is keyed by its time and model, so
                // reading a transcript twice does not repeat it.
                let (models, facts): (Vec<Fact>, Vec<Fact>) = facts
                    .into_iter()
                    .partition(|f| matches!(f, Fact::Model { .. }));
                for fact in models {
                    let Fact::Model { to, .. } = &fact else {
                        continue;
                    };
                    let key = format!(
                        "model
{at}
{to}"
                    );
                    let known: bool = j
                        .db()
                        .query_row(
                            "SELECT 1 FROM calls WHERE session=?1 AND call=?2",
                            params![session, key],
                            |_| Ok(true),
                        )
                        .optional()
                        .map_err(internal)?
                        .unwrap_or(false);
                    if known {
                        continue;
                    }
                    self.flush(j)?;
                    j.transcript_facts(session, at, std::slice::from_ref(&fact))?;
                    j.transact(|c| {
                        c.execute(
                            "INSERT OR IGNORE INTO calls(session, call, event)
                             SELECT ?1, ?2, MAX(id) FROM events WHERE session=?1 AND kind='model'",
                            params![session, key],
                        )?;
                        Ok(())
                    })
                    .map_err(internal)?;
                }
                if facts.is_empty() {
                    return Ok(());
                }
                let has_prompt = facts.iter().any(|f| matches!(f, Fact::Prompt { .. }));
                let from = self.buffer.first().map(|(from, _)| *from);
                if from.is_some_and(|from| has_prompt || (at - from).abs() > 1000) {
                    self.flush(j)?;
                }
                match self.buffer.last_mut() {
                    Some((last, before)) if *last == at => before.extend(facts),
                    _ => self.buffer.push((at, facts)),
                }
            }
            Item::Reply {
                at,
                id,
                text,
                phase,
                background,
            } => {
                // In the order it was written: the facts before it are stored first.
                self.flush(j)?;
                let stored = j
                    .transcript_reply(session, at, &id, &text, phase, background)
                    .map_err(internal)?;
                if !stored {
                    let ended = background.then(|| Fact::Interim { text: text.clone() });
                    let mut facts = vec![Fact::Message {
                        id: Some(id),
                        text,
                        phase,
                        subagent: None,
                    }];
                    facts.extend(ended);
                    j.transcript_facts(session, at, &facts)?;
                }
            }
            Item::Usage {
                at,
                key,
                inc,
                context_used,
                window,
            } => {
                self.flush(j)?;
                let extras = Extras {
                    context_window: window,
                    context_used,
                    ..self.ctx.extras()
                };
                let done = j
                    .transact(|c| record_call(c, session, at, "transcript", &key, &inc, &extras))
                    .map_err(internal)?;
                if matches!(done, Recorded::Added(_)) {
                    self.applied.usage += 1;
                }
            }
            Item::Snapshot { at, snap, model } => {
                self.flush(j)?;
                let done = j
                    .transact(|c| {
                        codex::apply(
                            c,
                            session,
                            at,
                            "rollout",
                            &snap,
                            model.as_deref(),
                            self.ctx.billing,
                        )
                    })
                    .map_err(internal)?;
                if matches!(done, Recorded::Added(_)) {
                    self.applied.usage += 1;
                }
            }
            Item::Edit(e) => {
                self.flush(j)?;
                if apply_edit(j, session, &e, &self.cwd)? {
                    self.applied.edits += 1;
                }
            }
            Item::Title { at, text } => {
                self.flush(j)?;
                j.transact(|c| set_title(c, session, at, &text))
                    .map_err(internal)?;
            }
            Item::Mode { at, mode } => {
                self.flush(j)?;
                j.transact(|c| {
                    add_event(
                        c,
                        session,
                        at,
                        "telemetry",
                        &format!("Mode: {mode}"),
                        &[],
                        &json!({"kind":"telemetry","name":"mode","attributes":{"mode":mode}}),
                        Some(&format!("mode\n{at}\n{mode}")),
                        None,
                    )?;
                    Ok(())
                })
                .map_err(internal)?;
            }
            Item::TurnDuration { at, ms } => {
                self.flush(j)?;
                j.transact(|c| {
                    if let Some(episode) = episode_at(c, session, at - 1)? {
                        let seq = next_seq(c)?;
                        c.execute(
                            "UPDATE episodes SET ended=COALESCE(ended, started + ?2), seq=?3 WHERE id=?1 AND state<>'running'",
                            params![episode, ms, seq],
                        )?;
                    }
                    Ok(())
                })
                .map_err(internal)?;
            }
            Item::Cost { at, usd } => {
                self.flush(j)?;
                j.transact(|c| {
                    // The record holds the calls before this line.
                    settle(c)?;
                    let stored: Option<String> =
                        c.query_row("SELECT usage FROM sessions WHERE id=?1", [session], |r| {
                            r.get(0)
                        })?;
                    let usage: Value = stored
                        .and_then(|t| serde_json::from_str(&t).ok())
                        .unwrap_or(Value::Null);
                    let billing = usage
                        .get("billing")
                        .and_then(Value::as_str)
                        .or(self.ctx.billing);
                    if billing != Some("api") {
                        return Ok(());
                    }
                    let have = usage.get("costUsd").and_then(Value::as_f64).unwrap_or(0.0);
                    if usd > have + 1e-9 {
                        let inc = Increment {
                            cost_usd: Some(usd - have),
                            ..Increment::default()
                        };
                        record(c, session, at, "transcript", None, &inc, &self.ctx.extras())?;
                    }
                    Ok(())
                })
                .map_err(internal)?;
            }
            Item::Call {
                at,
                line,
                index,
                name,
                input,
            } => {
                self.flush(j)?;
                if let Some(edit) = cursor_edit(at, line, index, &name, &input) {
                    if apply_edit(j, session, &edit, &self.cwd)? {
                        self.applied.edits += 1;
                    }
                } else {
                    j.transcript_facts(session, at, &cursor_facts(line, index, &name, &input))?;
                }
            }
            Item::Idle { at, end } => {
                self.flush(j)?;
                let brief = j.session_brief(session)?;
                if !brief.led() {
                    let tells = tells_turns(&brief, Some(end));
                    j.transact(|c| idle(c, session, at, end, tells))
                        .map_err(internal)?;
                }
            }
            Item::Nested { call, subagent } => {
                self.flush(j)?;
                j.call_of_subagent(session, &call, &subagent)?;
            }
            Item::Recount { at, waits } => {
                self.flush(j)?;
                if !j.session_brief(session)?.led() {
                    // Its message is stored by now, and says that one works. The line counts them
                    // and names none: the rows do.
                    let waits = waits && j.waits_for_agent(session).map_err(internal)?;
                    j.transact(|c| recount(c, session, at, waits))
                        .map_err(internal)?;
                }
            }
            Item::WentOn { at } => {
                self.flush(j)?;
                let brief = j.session_brief(session)?;
                if !brief.led() {
                    let tells = tells_turns(&brief, None);
                    j.transact(|c| went_on(c, session, at, tells))
                        .map_err(internal)?;
                }
            }
            // A fork's rollout begins with the head of another thread: only the session's own counts.
            Item::Meta {
                id: Some(id),
                subagent: true,
                ..
            } => j
                .transact(|c| {
                    let own: Option<String> = c.query_row(
                        "SELECT agent_session FROM sessions WHERE id=?1",
                        [session],
                        |r| r.get(0),
                    )?;
                    match own == Some(id) {
                        true => crate::journal::is_subagents(c, session),
                        false => Ok(()),
                    }
                })
                .map_err(internal)?,
            Item::Meta { .. } | Item::Line { .. } => {}
        }
        Ok(())
    }
}

/// Stores the items of a transcript at once, for tests: a host stores them with `store`.
#[cfg(test)]
pub fn apply(j: &mut Journal, session: i64, items: Vec<Item>, ctx: &Context) -> ApiResult<Applied> {
    let mut work = Work::new(j, session, items, ctx)?;
    work.step(j, None)?;
    Ok(work.applied)
}

/// How a long transcript is stored: by the clock, so that nobody waits long for the journal. A test
/// sets both times, or what it sees would depend on how fast the computer is.
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    /// How long one slice takes. It holds one item at least.
    pub slice: Duration,
    /// How often the usage record of the session is written meanwhile.
    pub sum_every: Duration,
}

impl Default for Pace {
    fn default() -> Pace {
        Pace {
            slice: SLICE,
            sum_every: Duration::from_secs(1),
        }
    }
}

/// Stores the items of a transcript in slices, each with one commit, and runs `end` with the last
/// one. The journal answers others between two slices; a session an import fills is an ended one for
/// them (`filling`). After an error what was stored stays: a later read of the same lines skips it.
pub fn store<R>(
    shared: &Shared,
    session: i64,
    items: Vec<Item>,
    ctx: &Context,
    end: impl FnOnce(&mut Journal) -> ApiResult<R>,
) -> ApiResult<R> {
    store_at(Pace::default(), shared, session, items, ctx, end)
}

/// `store` at another pace.
pub fn store_at<R>(
    pace: Pace,
    shared: &Shared,
    session: i64,
    items: Vec<Item>,
    ctx: &Context,
    end: impl FnOnce(&mut Journal) -> ApiResult<R>,
) -> ApiResult<R> {
    let mut items = Some(items);
    let mut work: Option<Work> = None;
    let mut end = Some(end);
    // The usage record sums every call of the session: of a long transcript it is written now and
    // then, not with each slice, and with the last one.
    let _records = Later::begin();
    let mut summed = Instant::now();
    loop {
        let last = shared.with(|j| {
            j.batch(|j| {
                let until = Instant::now() + pace.slice;
                let filling = filling::go_on(j, session)?;
                let done = match &mut work {
                    Some(work) => work.step(j, Some(until)),
                    None => Work::new(j, session, items.take().unwrap_or_default(), ctx)
                        .and_then(|new| work.insert(new).step(j, Some(until))),
                };
                if !matches!(done, Ok(false)) || summed.elapsed() >= pace.sum_every {
                    settle(j.db()).map_err(internal)?;
                    summed = Instant::now();
                }
                if filling {
                    filling::show_ended(j, session, matches!(done, Ok(true)))?;
                }
                match end.take_if(|_| matches!(done, Ok(true))) {
                    Some(end) => end(j).map(Some),
                    None => done.map(|_| None),
                }
            })
        })?;
        if let Some(result) = last {
            return Ok(result);
        }
    }
}
