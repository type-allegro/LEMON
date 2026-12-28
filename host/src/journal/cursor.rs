//! The Cursor mapping of docs/extension.md section 4.6: what a hook document of a Cursor
//! conversation becomes, through Cursor's own hooks (`--source cursor`) or through the Claude Code
//! hooks that Cursor runs too (`--source claude-code` with `cursor_version`, section 4.2), and
//! how the two channels of one conversation become one session.
use super::{
    Journal, channels,
    ingest::{
        self, NATIVE, Outcome, Run, Start, THROUGH_CLAUDE_HOOKS, begin, filled, is_native,
        joined_output, tail, text,
    },
    internal, paths,
    ran::Ran,
    rows::{self, ep_by_session},
    spool::SpoolDoc,
};
use crate::{api::ApiResult, usage};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

/// The tools that change files. Natively `afterFileEdit` has them and `postToolUse` says nothing
/// of them; through the Claude Code hooks, which have no `afterFileEdit`, `postToolUse` has them.
pub(super) const EDIT_TOOLS: &[&str] = &[
    "Write",
    "Edit",
    "StrReplace",
    "MultiEdit",
    "Delete",
    "ApplyPatch",
];
const READ_TOOLS: &[&str] = &["Read", "Grep", "Glob"];
/// The fields of `tool_input` that name a file, in order.
pub(super) const PATH_KEYS: &[&str] = &["file_path", "path", "target_file"];

/// The first file a tool names.
pub(super) fn named_path(input: &Value) -> Option<&str> {
    PATH_KEYS.iter().find_map(|k| filled(input, k))
}

/// The hook channel a document came through.
fn channel(doc: &SpoolDoc) -> &'static str {
    if doc.source == "cursor" {
        NATIVE
    } else {
        THROUGH_CLAUDE_HOOKS
    }
}

/// The hook a document reports, by the name of Cursor's own hooks. Cursor names the event so in
/// the payload of a Claude Code hook too; a payload with the name of Claude Code is translated.
fn hook_of(doc: &SpoolDoc) -> &str {
    let name = if channel(doc) == NATIVE {
        match text(&doc.payload, "hook_event_name") {
            Some(name) => name,
            None if doc.phase == "pre" => "preToolUse",
            None => "",
        }
    } else {
        ingest::hook_name(doc)
    };
    match name {
        "SessionStart" => "sessionStart",
        "UserPromptSubmit" => "beforeSubmitPrompt",
        "PreToolUse" => "preToolUse",
        "PostToolUse" => "postToolUse",
        "PostToolUseFailure" => "postToolUseFailure",
        "Stop" => "stop",
        "SessionEnd" => "sessionEnd",
        other => other,
    }
}

/// The conversation a document of either channel belongs to.
pub(super) fn conversation_of(doc: &SpoolDoc) -> Option<&str> {
    session_of(&doc.payload, hook_of(doc))
}

/// The ID of the tool call a payload reports, the same in both channels. `tool_use_id` alone is not
/// unique in a turn (a `Read` and the `Write` after it can share one, so two commands can too): the
/// tool and its input are part of it. Cursor puts a line break into the ID; a key in `calls` has its
/// own use for one.
fn call_of(p: &Value) -> Option<String> {
    let id = filled(p, "tool_use_id")?.replace('\n', " ");
    let input = p.get("tool_input").unwrap_or(&Value::Null).to_string();
    let input = rows::sha256(input.as_bytes());
    let tool = text(p, "tool_name").unwrap_or("");
    Some(format!("{tool}:{id}:{}", &input[..16]))
}

/// The call a document tells of, and whether it begins or is over (docs/desktop.md section 6.7).
pub(super) fn ran(doc: &SpoolDoc) -> Option<(String, Ran)> {
    let ran = match hook_of(doc) {
        "preToolUse" => Ran::Began,
        "postToolUse" | "postToolUseFailure" => Ran::Ended,
        _ => return None,
    };
    Some((call_of(&doc.payload)?, ran))
}

/// `conversation_id`, and on `sessionStart` `session_id`.
fn session_of<'a>(p: &'a Value, hook: &str) -> Option<&'a str> {
    let (first, second) = if hook == "sessionStart" {
        ("session_id", "conversation_id")
    } else {
        ("conversation_id", "session_id")
    };
    filled(p, first).or_else(|| filled(p, second))
}

/// The workspace folder: `cwd`, else the first of `workspace_roots`, else the document's.
fn cwd_of(doc: &SpoolDoc) -> PathBuf {
    let p = &doc.payload;
    let root = p
        .get("workspace_roots")
        .and_then(Value::as_array)
        .and_then(|roots| {
            roots
                .iter()
                .filter_map(Value::as_str)
                .find(|r| Path::new(r).is_absolute())
        });
    match (filled(p, "cwd"), root) {
        (Some(_), _) | (None, None) => PathBuf::from(&doc.cwd),
        (None, Some(root)) => PathBuf::from(root),
    }
}

pub(super) fn apply(c: &Connection, doc: &SpoolDoc) -> Result<usize> {
    let p = &doc.payload;
    let channel = channel(doc);
    let hook = hook_of(doc).to_owned();
    let Some(session) = session_of(p, &hook) else {
        return Ok(0);
    };
    let mut existing = ep_by_session(c, "cursor", session)?;
    // The native channel records the conversation from its first document on, whatever came first.
    // From then on nothing of the other channel is stored, however late it arrives.
    if let Some(ep) = &existing {
        if channel == NATIVE {
            channels::join(c, ep.id, NATIVE)?;
        } else if is_native(c, ep.id)? {
            return Ok(0);
        }
    }
    let named = text(p, "tool_name").unwrap_or("");
    if named == TOOL_LIST {
        return Ok(0);
    }
    let edits = EDIT_TOOLS.contains(&named);
    if edits
        && hook.contains("ToolUse")
        && let Some(ep) = &mut existing
    {
        ep.counts.failures -= mark_look(c, ep.id, p)?;
    }
    let nothing = match hook.as_str() {
        "postToolUse" => edits && channel == NATIVE,
        "afterAgentResponse" => filled(p, "text").is_none(),
        "sessionStart" | "beforeSubmitPrompt" | "preToolUse" | "afterFileEdit"
        | "postToolUseFailure" | "stop" | "sessionEnd" => false,
        _ => true,
    };
    if nothing {
        return Ok(0);
    }
    let cwd = cwd_of(doc);
    if hook == "preToolUse" {
        let call = call_of(p);
        ingest::risk_before(c, doc, existing.as_ref(), call.as_deref())?;
        ingest::command_starts(c, doc, existing.as_ref(), call.as_deref())?;
        if edits {
            ingest::baseline_of_call(c, doc, &cwd, existing.as_ref(), call.as_deref())?;
        }
        return reopen(c, doc, existing);
    }
    let stored_before = rows::current_seq(c)?;
    let mut run = begin(
        c,
        doc,
        Start {
            actor: "cursor",
            session,
            cwd,
            existing,
            channel: Some(channel),
        },
    )?;
    channels::join(c, run.ep.id, channel)?;
    fill_gaps(&mut run, &hook)?;
    // What the Claude Code hooks stored before the native channel took over is not stored again.
    if channel == NATIVE && take_twin(&run, &hook)?.is_some() {
        match hook.as_str() {
            "stop" => run.ep.touch(doc.at, "idle"),
            "sessionEnd" => run.ep.touch(doc.at, "ended"),
            _ => run.running(),
        }
        return finish(run, &hook);
    }
    if hook.starts_with("postToolUse") {
        run.call = call_of(p);
    }
    let own = run.call.clone();
    // The transcript may have stored this call already (section 3.3): the hook's report joins it.
    let joined = match run.known_call(None)? {
        Some(_) => None,
        None => join_transcript_call(&mut run, &hook)?,
    };
    match hook.as_str() {
        "sessionStart" => {
            let reason = text(run.payload(), "source").map(str::to_owned);
            run.session_start(reason)?;
        }
        "beforeSubmitPrompt" => {
            let body = text(run.payload(), "prompt").unwrap_or("").to_owned();
            if !join_transcript_prompt(&mut run, &body)? {
                run.prompt_text(&body)?;
            }
        }
        "afterFileEdit" => {
            let input = serde_json::json!({ "file_path": text(run.payload(), "file_path") });
            edit(&mut run, &input, false)?;
        }
        "postToolUse" if edits => {
            let deletes = text(run.payload(), "tool_name") == Some("Delete");
            let input = run.payload().get("tool_input").and_then(named_path);
            let input = serde_json::json!({ "file_path": input });
            edit(&mut run, &input, deletes)?;
        }
        "postToolUse" => tool(&mut run, false)?,
        "postToolUseFailure" => match joined.filter(|_| edits) {
            Some(event) => {
                let (edits, failures) = changed_nothing(run.c, event)?;
                run.ep.counts.edits += edits;
                run.ep.counts.failures += failures;
            }
            None => tool(&mut run, true)?,
        },
        "afterAgentResponse" => {
            let body = text(run.payload(), "text").unwrap_or("").to_owned();
            hook_reply(&mut run, &body)?;
            // Cursor starts the two hooks of the end of a turn together. The reply of a turn that
            // has ended does not begin it again.
            match run.ep.state.as_str() {
                "idle" | "ended" => run.ep.updated = run.ep.updated.max(run.doc.at),
                _ => run.running(),
            }
        }
        "stop" => {
            let status = text(run.payload(), "status").map(str::to_owned);
            run.stop(None, status, false)?;
        }
        _ => {
            let reason = text(run.payload(), "reason").map(str::to_owned);
            // The agent had finished. The terminal agent says so nowhere else in `-p` mode.
            if reason.as_deref() == Some("completed") {
                run.turn_done()?;
            }
            run.session_end(reason)?;
        }
    }
    if let Some(event) = joined {
        reported(&run, event)?;
        if edits || hook == "afterFileEdit" {
            channels::confirm_capture(run.c, event, &run.doc.files)?;
        }
        // The native report of the same call finds the event by its own ID.
        if let Some(own) = own {
            let path = (edits && hook == "postToolUse")
                .then(|| edited(&run.place, run.doc))
                .flatten()
                .map(|(path, tree)| channels::edit_path(tree.as_deref(), &path));
            remember(
                run.c,
                run.ep.id,
                &channels::call_key(&own, path.as_deref()),
                event,
            )?;
        }
    }
    if channel == THROUGH_CLAUDE_HOOKS {
        mark_twins(run.c, run.ep.id, doc, stored_before)?;
    }
    if let Some(event) = joined {
        // The hook knows when it ended; the transcript had the time of its file.
        let at = run.doc.at;
        for check in run.ep.checks.iter_mut().filter(|c| c.event == event) {
            check.at = at;
        }
        time_event(run.c, event, at)?;
        time_before(run.c, run.ep.id, event, at)?;
        let session = run.ep.id;
        let stored = run.finish()?;
        settle(c, session)?;
        return Ok(stored);
    }
    finish(run, &hook)
}

/// Ends the run. The two hooks at the end of an interactive turn tell its tokens (section 17.2).
fn finish(run: Run<'_>, hook: &str) -> Result<usize> {
    let (c, doc, session) = (run.c, run.doc, run.ep.id);
    let stored = run.finish()?;
    if matches!(hook, "stop" | "afterAgentResponse") {
        usage::cursor::apply_hook(c, session, doc.at, &doc.payload)?;
    }
    if matches!(hook, "stop" | "sessionEnd") {
        // A turn or a session that ended without counts has none: `reported` is false from here.
        usage::store::refresh(c, session, &usage::store::Extras::default())?;
    }
    Ok(stored)
}

/// The name an edit of either channel has in a `tool` event, when the file did not change.
const EDIT: &str = "Edit";

/// Cursor reads a file itself before it writes it, and reports that under the ID of the edit. That
/// is no call of the agent's (`look`): the transcript does not name it, none of its calls takes it, and
/// it is no failure that there was no such file yet. Returns how many of the session's failures were
/// such looks.
fn mark_look(c: &Connection, session: i64, p: &Value) -> Result<i64> {
    let Some(id) = filled(p, "tool_use_id") else {
        return Ok(0);
    };
    // As `call_of` begins the key of that read.
    let front = format!("Read:{}:", id.replace('\n', " "));
    let mut stmt = c.prepare_cached(
        "SELECT id, episode, detail FROM events
         WHERE id IN (SELECT event FROM calls
                      WHERE session=?1 AND call>=?2 AND call<?2 || char(0x10FFFF))",
    )?;
    let looks = stmt
        .query_map(params![session, front], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<Vec<(i64, Option<i64>, String)>>>()?;
    let mut failures = 0;
    for (event, episode, detail) in looks {
        let mut detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
        if detail["kind"] != "read" || detail["look"] == true {
            continue;
        }
        let failed = rows::is_failure(&detail);
        detail["look"] = Value::from(true);
        channels::rewrite(c, event, &detail, None)?;
        if failed {
            failures += 1;
            if let Some(episode) = episode {
                rows::recount_episode(c, episode)?;
            }
        }
    }
    if failures > 0 {
        c.execute(
            "UPDATE sessions SET failures=failures-?2, seq=?3 WHERE id=?1",
            params![session, failures, rows::next_seq(c)?],
        )?;
    }
    Ok(failures)
}

/// Turns the event of a call that was to edit a file into an edit that failed: Cursor's own look at
/// the file before it, or the edit that the transcript named. Returns how many edits and failures
/// more its session has now.
fn changed_nothing(c: &Connection, event: i64) -> Result<(i64, i64)> {
    let (kind, detail, episode): (String, String, Option<i64>) = c.query_row(
        "SELECT kind, detail, episode FROM events WHERE id=?1",
        [event],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
    let path = text(&detail, "path")
        .or_else(|| detail["paths"][0].as_str())
        .unwrap_or("");
    let failed = serde_json::json!({
        "kind": "tool", "name": EDIT, "input": { "path": path }, "failed": true, "declined": false,
    });
    let summary = ingest::summary("Edit failed: ", &format!("{path} did not change"));
    let seq = rows::next_seq(c)?;
    c.execute(
        "UPDATE events SET kind='tool', files='[]', detail=?2, summary=?3, summary_code=NULL, seq=?4
         WHERE id=?1",
        params![event, failed.to_string(), summary, seq],
    )?;
    if let Some(episode) = episode {
        rows::recount_episode(c, episode)?;
    }
    Ok((
        -i64::from(kind == "edit"),
        i64::from(!rows::is_failure(&detail)),
    ))
}

/// A tool that starts opens an ended session again: `cursor-agent -p --resume` sends no
/// `sessionStart`, so the first tool of its turn is the first word of it.
fn reopen(c: &Connection, doc: &SpoolDoc, existing: Option<rows::Ep>) -> Result<usize> {
    if let Some(mut ep) = existing
        && ep.ended.is_some_and(|ended| ended < doc.at)
    {
        ep.touch(doc.at, "running");
        rows::save_ep(c, &mut ep)?;
    }
    Ok(0)
}

/// The edit whose file this document captured.
fn edit(run: &mut Run<'_>, input: &Value, deletes: bool) -> Result<()> {
    run.edit_files(EDIT, input, deletes)?;
    run.running();
    Ok(())
}

fn remember(c: &Connection, session: i64, call: &str, event: i64) -> Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, call, event],
    )?;
    Ok(())
}

// --- One turn, two channels (sections 3.3 and 11.4) -----------------------------------------
//
// A transcript's lines carry no time: each comes with the time of the file, which Cursor's app
// writes when the turn ends. A turn is therefore known by its instruction. The line of an
// instruction takes the oldest prompt of the session with the same text that no line took yet,
// however long ago that was, and the calls and texts after the line belong to that prompt's
// episode. The prompt's event carries the line's key (`cursor-<line>`) in the call table.
//
// When no hook reported an instruction, its episode has the file's time until a hook's event shows
// that the turn began earlier (`begin_by`).

/// The keys of what a Cursor transcript named: `cursor-<line>` for an instruction and
/// `cursor-<line>-<block>` for a call.
const TRANSCRIPT_KEY: &str = "cursor-%";

/// The key that marks a prompt `fill_gaps` took from the transcript: its time is the one of the
/// first hook event after it, not the one it was sent at.
fn gap_mark(event: i64) -> String {
    format!("gap\n{event}")
}

/// An instruction a Cursor transcript names: its line, the time its line came with, its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Instruction {
    pub line: i64,
    pub at: i64,
    pub text: String,
}

/// What a hook reported of a text of a Cursor transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Replied {
    /// The text is a message of its own at this time.
    Whole(i64),
    /// The hook told it with others as one text at this time, so it was said before.
    Part(i64),
}

/// A turn of a Cursor transcript: the line of its instruction and the time it has in the journal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Turn {
    pub line: i64,
    pub from: i64,
    /// When the next turn began.
    until: Option<i64>,
}

impl Turn {
    /// The turn of `line`: the last one of `turns` (by line) that began at or before it. A line
    /// before all of them (an older LEMON stored its instruction without the line) keeps its time.
    pub fn of(turns: &[Turn], line: i64) -> Turn {
        let after = turns.partition_point(|t| t.line <= line);
        after.checked_sub(1).map_or(
            Turn {
                line: -1,
                from: i64::MIN,
                until: None,
            },
            |i| turns[i],
        )
    }

    /// The time in this turn nearest to `at`.
    pub fn clamp(self, at: i64) -> i64 {
        let until = self.until.map_or(i64::MAX, |next| next - 1);
        at.min(until).max(self.from)
    }
}

/// An episode of a session with what the two channels know of its instruction.
#[derive(Debug, Clone, Copy)]
struct Told {
    episode: i64,
    prompt: Option<i64>,
    started: i64,
    /// The transcript line that named the instruction.
    line: Option<i64>,
    /// Whether `started` is when the instruction was sent: a hook reported it.
    timed: bool,
}

/// The episodes of a session in the order they started.
fn told(c: &Connection, session: i64) -> Result<Vec<Told>> {
    told_by(
        c,
        "ORDER BY e.started, e.id",
        params![session, TRANSCRIPT_KEY],
    )
}

/// The turn of `at` and the one before it, the newer one first: what `told` has there, without
/// reading the whole session for each call of a transcript.
fn told_at(c: &Connection, session: i64, at: i64) -> Result<Vec<Told>> {
    told_by(
        c,
        "AND e.started<=?3 ORDER BY e.started DESC, e.id DESC LIMIT 2",
        params![session, TRANSCRIPT_KEY, at],
    )
}

fn told_by(c: &Connection, which: &str, args: impl rusqlite::Params) -> Result<Vec<Told>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT e.id, e.instruction, e.started,
           (SELECT MIN(CAST(substr(k.call, 8) AS INTEGER)) FROM calls k
            WHERE k.session=?1 AND k.event=e.instruction AND k.call LIKE ?2),
           EXISTS(SELECT 1 FROM calls k WHERE k.session=?1
                  AND k.call='hook' || char(10) || e.instruction),
           EXISTS(SELECT 1 FROM calls k WHERE k.session=?1
                  AND k.call='gap' || char(10) || e.instruction)
         FROM episodes e WHERE e.session=?1 {which}"
    ))?;
    let rows = stmt.query_map(args, |r| {
        let line: Option<i64> = r.get(3)?;
        let (hook, gap): (bool, bool) = (r.get(4)?, r.get(5)?);
        Ok(Told {
            episode: r.get(0)?,
            prompt: r.get(1)?,
            started: r.get(2)?,
            line,
            timed: hook || (line.is_none() && !gap),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Gives an event the time a hook reported.
fn time_event(c: &Connection, event: i64, at: i64) -> Result<()> {
    let seq = rows::next_seq(c)?;
    c.execute(
        "UPDATE events SET at=?2, seq=?3 WHERE id=?1 AND at<>?2",
        params![event, at, seq],
    )?;
    Ok(())
}

/// The events `which` names, in the order of their `seq`. A change of several of them gives each a
/// number of its own (`events.seq` is unique) in this order, so that a client that reads by it gets
/// them as it knew them.
fn by_seq(c: &Connection, which: &str, args: impl rusqlite::Params) -> Result<Vec<i64>> {
    let mut stmt =
        c.prepare_cached(&format!("SELECT id FROM events WHERE {which} ORDER BY seq"))?;
    let ids = stmt.query_map(args, |r| r.get(0))?;
    Ok(ids.collect::<rusqlite::Result<_>>()?)
}

/// The file a document captured: its path in its checkout of the repository, and that checkout when
/// it is not the session's own.
fn edited(place: &ingest::Place, doc: &SpoolDoc) -> Option<(String, Option<String>)> {
    doc.files.iter().find_map(|file| {
        if let Some(path) = ingest::relative(place, &file.path) {
            return paths::valid_relative(&path).then_some((path, None));
        }
        let path = Path::new(&file.path);
        let (found, path) = path
            .is_absolute()
            .then(|| paths::other_tree(&place.tree_abs, path))
            .flatten()?;
        Some((path, Some(found.tree)))
    })
}

// --- One conversation, two hook channels (section 4.6) ---------------------------------------
//
// Cursor runs the Claude Code hooks of the folder beside its own, and which of the two reports a
// fact first is a race. The native channel takes the conversation over with its first document.
// Every event the other channel stored until then carries a mark; the native report of the same
// fact takes the mark away and stores nothing. A tool call needs none: both channels name it by the
// same ID (`call_of`), and the call table finds its event. The rest is the same fact when its kind,
// its text and its prompt (`generation_id`) are the same and the two reports are close in time:
// `cursor-agent -p` gives all its turns one `generation_id`.

/// How far apart the two reports of one fact can be. Cursor starts both hooks at the same moment; a
/// busy computer runs one of them later.
const TWIN_WINDOW: i64 = 30_000;
/// The first line of a mark in `calls`: this word, the event, the `generation_id`.
const TWIN: &str = "twin\n";

fn generation(p: &Value) -> &str {
    text(p, "generation_id").unwrap_or("")
}

/// Marks what a document of the Claude Code hooks stored: the events after `before`.
fn mark_twins(c: &Connection, session: i64, doc: &SpoolDoc, before: i64) -> Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO calls(session, call, event)
         SELECT session, ?2 || id || char(10) || ?3, id FROM events WHERE session=?1 AND id>?4",
        params![session, TWIN, generation(&doc.payload), before],
    )?;
    Ok(())
}

/// Marks an event a transcript had stored that a document of the Claude Code hooks reports.
fn mark_twin(c: &Connection, session: i64, doc: &SpoolDoc, event: i64) -> Result<()> {
    let mark = format!("{TWIN}{event}\n{}", generation(&doc.payload));
    remember(c, session, &mark, event)
}

/// The event the Claude Code hooks stored for the fact that the native `hook` of this run reports,
/// when there is one that no native report took yet: the oldest first.
fn take_twin(run: &Run<'_>, hook: &str) -> Result<Option<i64>> {
    let phase = match hook {
        "sessionStart" => "start",
        "stop" => "stop",
        "sessionEnd" => "end",
        _ => "",
    };
    let prompt = text(run.payload(), "prompt").map(str::trim);
    let same = |kind: &str, summary: &str, detail: &Value| -> Result<bool> {
        Ok(match hook {
            "sessionStart" | "stop" | "sessionEnd" => {
                kind == "session" && text(detail, "phase") == Some(phase)
            }
            "beforeSubmitPrompt" => {
                kind == "prompt" && text(detail, "text").map(str::trim) == prompt
            }
            "afterFileEdit" => same_edit(run, kind, summary, detail)?,
            _ => false,
        })
    };
    twin(run, Some(generation(run.payload())), &same)
}

/// Whether an event is the edit whose file this run captured: the same file with the same text, or
/// the same words for a file that did not change or is outside the tree.
fn same_edit(run: &Run<'_>, kind: &str, summary: &str, detail: &Value) -> Result<bool> {
    let Some(file) = run.doc.files.first() else {
        return Ok(false);
    };
    let Some((path, tree)) = edited(&run.place, run.doc) else {
        let shown = ingest::shown(&run.place, &file.path);
        return Ok(kind == "tool" && summary == format!("Edited {shown}"));
    };
    if kind == "tool" {
        return Ok(summary == ingest::unchanged(EDIT, &path));
    }
    let version = detail.get("version").and_then(Value::as_i64);
    let (Some(version), Some((hash, _))) = (version, ingest::content_or_none(file)) else {
        return Ok(false);
    };
    Ok(kind == "edit"
        && text(detail, "path") == Some(path.as_str())
        && text(detail, "tree") == tree.as_deref()
        && rows::version_by_id(run.c, version)?.is_some_and(|v| v.is(&hash, file.missing())))
}

/// Takes the mark from the first marked event of `generation` (of any when `None`) that is the
/// `same` fact.
fn twin(
    run: &Run<'_>,
    generation: Option<&str>,
    same: &dyn Fn(&str, &str, &Value) -> Result<bool>,
) -> Result<Option<i64>> {
    let mut stmt = run.c.prepare_cached(
        "SELECT e.id, e.kind, e.summary, e.detail, k.call FROM calls k JOIN events e ON e.id=k.event
         WHERE k.session=?1 AND k.call>=?2 AND k.call<?2 || char(0x10FFFF)
           AND ABS(e.at-?3)<=?4
         ORDER BY e.id",
    )?;
    let mut rows = stmt.query(params![run.ep.id, TWIN, run.doc.at, TWIN_WINDOW])?;
    while let Some(row) = rows.next()? {
        let mark: String = row.get(4)?;
        let told = mark.splitn(3, '\n').nth(2).unwrap_or("");
        if generation.is_some_and(|g| g != told) {
            continue;
        }
        let event: i64 = row.get(0)?;
        let detail: Value = serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or(Value::Null);
        if same(
            &row.get::<_, String>(1)?,
            &row.get::<_, String>(2)?,
            &detail,
        )? {
            run.c.execute(
                "DELETE FROM calls WHERE session=?1 AND call=?2",
                params![run.ep.id, mark],
            )?;
            return Ok(Some(event));
        }
    }
    Ok(None)
}

/// The line and block of a transcript key, of a call or of a text.
fn block_of(call: &str) -> Option<(i64, i64)> {
    let key = call.strip_prefix("message\n").unwrap_or(call);
    let (line, block) = key.strip_prefix("cursor-")?.split_once('-')?;
    let block = block.split('\n').next()?;
    Some((line.parse().ok()?, block.parse().ok()?))
}

/// A hook gave `event` of a transcript the time `at`: what the transcript says came before it in
/// the turn, and what no hook gave a time, came before that time.
fn time_before(c: &Connection, session: i64, event: i64, at: i64) -> Result<()> {
    let mut stmt = c.prepare_cached(
        "SELECT e.id, k.call, EXISTS(SELECT 1 FROM calls h WHERE h.session=?1
                                     AND h.call='hook' || char(10) || e.id)
         FROM events e JOIN calls k ON k.session=?1 AND k.event=e.id
         WHERE e.episode=(SELECT episode FROM events WHERE id=?2) AND (e.at>=?3 OR e.id=?2)
           AND (k.call LIKE ?4 OR k.call LIKE ?5)",
    )?;
    let keys: Vec<(i64, (i64, i64), bool)> = stmt
        .query_map(
            params![session, event, at, TRANSCRIPT_KEY, TRANSCRIPT_TEXT],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get(2)?)),
        )?
        .collect::<rusqlite::Result<Vec<(i64, String, bool)>>>()?
        .into_iter()
        .filter_map(|(id, call, hook)| Some((id, block_of(&call)?, hook)))
        .collect();
    let Some(place) = keys.iter().find(|k| k.0 == event).map(|k| k.1) else {
        return Ok(());
    };
    let start: i64 = c.query_row(
        "SELECT started FROM episodes WHERE id=(SELECT episode FROM events WHERE id=?1)",
        [event],
        |r| r.get(0),
    )?;
    for (id, block, hook) in keys {
        if block < place && !hook {
            time_event(c, id, (at - 1).max(start))?;
        }
    }
    Ok(())
}

/// Makes the turn of `episode` begin at `at` at the latest, because something of it happened
/// then. Turns before it that only the transcript named make room; what the hooks reported since
/// `at` and no transcript line took is of this turn and not of the one before it. Returns false,
/// and changes nothing, when a hook reported the instruction of this turn, or of one that would
/// have to make room, later than that.
fn begin_by(c: &Connection, session: i64, episode: i64, at: i64) -> Result<bool> {
    let turns = told(c, session)?;
    let Some(index) = turns.iter().position(|t| t.episode == episode) else {
        return Ok(false);
    };
    if turns[index].started <= at {
        return Ok(true);
    }
    let mut moves: Vec<(Told, i64, Option<i64>)> = Vec::new();
    let (mut start, mut until) = (at, None);
    for turn in turns[..=index].iter().rev() {
        if until.is_some() && turn.started <= start {
            break;
        }
        if turn.timed {
            return Ok(false);
        }
        moves.push((*turn, start, until));
        until = Some(start);
        start -= 1;
    }
    for (turn, start, until) in moves {
        let seq = rows::next_seq(c)?;
        c.execute(
            "UPDATE episodes SET started=?2, seq=?3, ended=CASE WHEN ended>?4 THEN ?4 ELSE ended END
             WHERE id=?1",
            params![turn.episode, start, seq, until.unwrap_or(i64::MAX)],
        )?;
        if let Some(prompt) = turn.prompt {
            time_event(c, prompt, start)?;
        }
        if until.is_some() {
            for event in by_seq(c, "episode=?1 AND at>?2", params![turn.episode, start])? {
                time_event(c, event, start)?;
            }
        }
    }
    let before = index.checked_sub(1).map(|i| turns[i].episode);
    let moved = by_seq(
        c,
        "session=?1 AND episode IS ?2 AND at>=?3 AND kind NOT IN ('prompt','session')
           AND NOT EXISTS (SELECT 1 FROM calls k WHERE k.session=?1 AND k.event=events.id
                           AND (k.call LIKE ?4 OR k.call LIKE ?5))",
        params![session, before, at, TRANSCRIPT_KEY, TRANSCRIPT_TEXT],
    )?;
    for event in &moved {
        c.prepare_cached("UPDATE events SET episode=?2, seq=?3 WHERE id=?1")?
            .execute(params![event, episode, rows::next_seq(c)?])?;
    }
    let seq = rows::next_seq(c)?;
    if !moved.is_empty() {
        c.execute(
            "UPDATE steps SET episode=?2, seq=?5 WHERE session=?1 AND episode IS ?3 AND at>=?4",
            params![session, episode, before, at, seq],
        )?;
        c.execute(
            "UPDATE decisions SET episode=?2, seq=?3
             WHERE session=?1 AND event IN (SELECT id FROM events WHERE episode=?2)
               AND episode IS NOT ?2",
            params![session, episode, seq],
        )?;
        rows::recount_episode(c, episode)?;
        crate::steps::forget(c, episode)?;
        if let Some(before) = before {
            rows::recount_episode(c, before)?;
            crate::steps::forget(c, before)?;
        }
    }
    if let Some(before) = before {
        c.execute(
            "UPDATE episodes SET ended=?2, seq=?3 WHERE id=?1 AND ended>?2",
            params![before, at, seq],
        )?;
    }
    Ok(true)
}

/// Where the transcript may have stored what a hook reports at `at`: the turn of that time, then
/// the turns after it that have the time of the transcript only, up to one a hook reported.
fn hook_turns(c: &Connection, session: i64, at: i64) -> Result<Vec<i64>> {
    let turns = told(c, session)?;
    let after = turns.partition_point(|t| t.started <= at);
    let mut found: Vec<i64> = after
        .checked_sub(1)
        .map(|i| turns[i].episode)
        .into_iter()
        .collect();
    found.extend(
        turns[after..]
            .iter()
            .take_while(|t| !t.timed)
            .map(|t| t.episode),
    );
    Ok(found)
}

/// Where the hooks may have stored what the transcript names in the turn of `at`: that turn, and
/// when no hook reported its instruction, what came before it, which has the turn before it or
/// none (`None`).
fn transcript_turns(
    c: &Connection,
    session: i64,
    at: i64,
) -> Result<Option<(i64, Vec<Option<i64>>)>> {
    let turns = told_at(c, session, at)?;
    let Some(turn) = turns.first() else {
        return Ok(None);
    };
    let mut found = vec![Some(turn.episode)];
    if !turn.timed {
        found.push(turns.get(1).map(|before| before.episode));
    }
    Ok(Some((turn.episode, found)))
}

/// The prompts of a session that no transcript line took yet (`taken` false), or that a line
/// stored and no hook reported yet (`taken` true), with `text`, by time: `(event, episode, at)`.
fn prompts_with(
    c: &Connection,
    session: i64,
    text: &str,
    taken: bool,
) -> Result<Vec<(i64, i64, i64)>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, episode, at, detail FROM events
         WHERE session=?1 AND kind='prompt' AND episode IS NOT NULL
           AND ?3 = EXISTS(SELECT 1 FROM calls k
                           WHERE k.session=?1 AND k.event=events.id AND k.call LIKE ?2)
           AND NOT (?3 AND EXISTS(SELECT 1 FROM calls k
                                  WHERE k.session=?1 AND k.call='hook' || char(10) || events.id))
         ORDER BY at, id",
    )?;
    let rows = stmt
        .query_map(params![session, TRANSCRIPT_KEY, taken], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?))
        })?
        .collect::<rusqlite::Result<Vec<(i64, i64, i64, String)>>>()?;
    let wanted = ingest::cut(text, ingest::SAID);
    Ok(rows
        .into_iter()
        .filter(|(_, _, _, detail)| {
            serde_json::from_str::<Value>(detail).is_ok_and(|d| {
                d.get("text").and_then(Value::as_str).map(str::trim) == Some(wanted.trim())
            })
        })
        .map(|(event, episode, at, _)| (event, episode, at))
        .collect())
}

/// How far the time of a transcript's file may be before the time of a hook's report of the same
/// instruction: both are written as it is sent.
const SAME_INSTRUCTION: i64 = 2_000;

/// An instruction a hook reports that the transcript named already: its event takes the hook's
/// time. Returns whether there was one.
fn join_transcript_prompt(run: &mut Run<'_>, body: &str) -> Result<bool> {
    let (c, session, at) = (run.c, run.ep.id, run.doc.at);
    for (event, episode, stored) in prompts_with(c, session, body, true)? {
        if stored < at - SAME_INSTRUCTION || !begin_by(c, session, episode, at)? {
            continue;
        }
        reported(run, event)?;
        return Ok(true);
    }
    Ok(false)
}

/// Puts the last edit of a session and of its episodes before the checks that ran after it and
/// after the ones that ran before it, by their times. The checks are compared with it by event ID
/// (section 6.9), and an event the transcript named late has a newer ID than what came after it.
fn settle(c: &Connection, session: i64) -> Result<()> {
    let settle_one = |table: &str, column: &str, id: i64| -> Result<()> {
        let (checks, last): (String, i64) = c.query_row(
            &format!("SELECT checks, last_edit FROM {table} WHERE id=?1"),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let checks: Vec<super::model::Check> = serde_json::from_str(&checks).unwrap_or_default();
        if checks.is_empty() || last == 0 {
            return Ok(());
        }
        let edit = c
            .query_row(
                &format!(
                    "SELECT e.at, e.id, v.id, COALESCE(json_extract(v.detail, '$.command'), '')
                     FROM events e LEFT JOIN events v ON v.kind='command'
                       AND v.id=CAST(json_extract(e.detail, '$.via') AS INTEGER)
                     WHERE e.{column}=?1 AND e.kind='edit' ORDER BY e.at DESC, e.id DESC LIMIT 1"
                ),
                [id],
                |r| {
                    let at: (i64, i64) = (r.get(0)?, r.get(1)?);
                    let by: (Option<i64>, String) = (r.get(2)?, r.get(3)?);
                    Ok((at, by))
                },
            )
            .optional()?;
        let Some(((at, edit), (via, command))) = edit else {
            return Ok(());
        };
        // The check at the end of the command that made the change came after it.
        let own = via.filter(|via| super::checks::place_of_change(*via, &command) < *via);
        let later = |k: &super::model::Check| Some(k.event) == own || (k.at, k.event) > (at, edit);
        let before = (checks.iter().filter(|k| !later(k))).map(|k| k.event).max();
        let after = (checks.iter().filter(|k| later(k))).map(|k| k.event).min();
        // A check is new when its ID is above `last_edit`. Where one number cannot say both, no
        // check of before the edit may count as one of after it.
        let place = last
            .min(after.map_or(i64::MAX, |id| id - 1))
            .max(before.unwrap_or(0));
        if place != last {
            let seq = rows::next_seq(c)?;
            c.execute(
                &format!("UPDATE {table} SET last_edit=?2, seq=?3 WHERE id=?1"),
                params![id, place, seq],
            )?;
        }
        Ok(())
    };
    settle_one("sessions", "session", session)?;
    for turn in told(c, session)? {
        settle_one("episodes", "episode", turn.episode)?;
    }
    Ok(())
}

// --- One call, two channels (sections 3.3 and 11.4) -----------------------------------------
//
// Cursor's hooks and its transcript share no call ID. A call is the same call when its tool and
// input match within the same turn, whichever channel the host reads first: a transcript call
// whose hook came first maps its key (`cursor-<line>-<block>`) to the hook's event, and a hook
// whose call the transcript stored first gives its run that event's call ID, so the hook's report
// fills what the event still lacks (exit code, output, duration, the edit's version). Each event
// pairs with one call of each channel, the oldest first, so two equal calls of a turn pair with
// their own reports in order.

/// The key that marks an event a hook reported after the transcript stored it.
fn hook_mark(event: i64) -> String {
    format!("hook\n{event}")
}

/// The hook of this run reports `event`, which a transcript stored first. The native report of the
/// same fact may still come after one of the Claude Code hooks.
fn reported(run: &Run<'_>, event: i64) -> Result<()> {
    remember(run.c, run.ep.id, &hook_mark(event), event)?;
    if channel(run.doc) == THROUGH_CLAUDE_HOOKS {
        mark_twin(run.c, run.ep.id, run.doc, event)?;
    }
    Ok(())
}

// --- One reply, two channels (sections 3.3 and 11.4) ----------------------------------------
//
// A hook reports the reply of a turn (`afterAgentResponse`, or the reply `sessionEnd` takes from
// the transcript for the terminal agent) with no message ID, and the transcript reader stores each
// assistant text under its own key (`message\ncursor-<line>-<block>`). A text and a reply of the
// same turn with the same text are one reply, whichever channel the host reads first; each pairs
// with one of the other channel, the oldest first, and the reply is `final` either way: the
// transcript marks every text `commentary` until its `turn_ended` line, and the hook says which
// text was the reply.
//
// The terminal agent's hook tells everything the agent said in the turn as one text, a line for each.
// What the transcript stored of it is taken off its front, and what the hook stored loses each text at
// its front that the transcript names later, so that every text is one message at its own time.

/// The texts a Cursor transcript stored: their message keys.
const TRANSCRIPT_TEXT: &str = "message\ncursor-%";

/// What is left of `body` behind `front`, when it begins with that text and ends there or goes on in
/// another line. White space counts for nothing: Cursor tidies it in its transcript and not for its
/// hooks.
fn behind<'a>(body: &'a str, front: &str) -> Option<&'a str> {
    let mut words = body.char_indices().filter(|(_, c)| !c.is_whitespace());
    let mut end = 0;
    for wanted in front.chars().filter(|c| !c.is_whitespace()) {
        let (at, _) = words.next().filter(|(_, c)| *c == wanted)?;
        end = at + wanted.len_utf8();
    }
    let rest = body[end..].trim();
    let ends = rest.is_empty()
        || body[end..]
            .trim_start_matches([' ', '\t', '\r'])
            .starts_with('\n');
    (end > 0 && ends).then_some(rest)
}

/// Whether two texts say the same, but for their white space and what a stored one lacks of a long one.
fn same_words(stored: &str, body: &str) -> bool {
    behind(&ingest::cut(body, ingest::SAID), stored) == Some("")
}

/// Whether `body` is one of the texts that a hook told as one: it stands on lines of its own there.
fn holds(told: &str, body: &str) -> bool {
    let mut lines = told.match_indices('\n').map(|(at, _)| at + 1);
    behind(told, body).is_some() || lines.any(|at| behind(&told[at..], body).is_some())
}

/// Which of `said`, texts of one turn in their order, make up what a hook told of it, and what is left
/// of that: the one that is all of it, else each that stands at the front once those before it are off.
fn parts(mut said: Vec<(i64, Value)>, body: &str) -> (Vec<(i64, Value)>, String) {
    let words = |detail: &Value| text(detail, "text").unwrap_or("").to_owned();
    if let Some(whole) = said.iter().position(|(_, of)| same_words(&words(of), body)) {
        return (vec![said.swap_remove(whole)], String::new());
    }
    let mut rest = body.trim();
    said.retain(|(_, of)| match behind(rest, &words(of)) {
        Some(left) => {
            rest = left;
            true
        }
        None => false,
    });
    (said, rest.to_owned())
}

/// A reply a hook reports: the transcript texts of the same turn that it holds and that no hook reply
/// took yet are these messages, the last of them `final` when nothing is left; else what is left is
/// stored.
fn hook_reply(run: &mut Run<'_>, body: &str) -> Result<()> {
    // The Claude Code hooks have no reply but the one their `sessionEnd` took from the transcript.
    let same = |kind: &str, _: &str, detail: &Value| {
        Ok(kind == "message" && text(detail, "text").map(str::trim) == Some(body.trim()))
    };
    if channel(run.doc) == NATIVE && twin(run, None, &same)?.is_some() {
        return Ok(());
    }
    let (c, session, at) = (run.c, run.ep.id, run.doc.at);
    for turn in hook_turns(c, session, at)? {
        let said = messages(
            c,
            "SELECT id, detail FROM events e
             WHERE session=?1 AND episode=?2 AND kind='message'
               AND EXISTS (SELECT 1 FROM calls k
                           WHERE k.session=?1 AND k.event=e.id AND k.call LIKE ?3)
               AND NOT EXISTS (SELECT 1 FROM calls k
                               WHERE k.session=?1 AND k.call='hook' || char(10) || e.id)
             ORDER BY id",
            params![session, turn, TRANSCRIPT_TEXT],
        )?;
        let (mut said, rest) = parts(said, body);
        let Some((last, detail)) = said.pop() else {
            continue;
        };
        if !begin_by(c, session, turn, at)? {
            continue;
        }
        if rest.is_empty() {
            time_event(c, last, at)?;
        } else if at_of(c, last)? >= at {
            time_event(c, last, at - 1)?;
        }
        time_before(c, session, last, at)?;
        for (event, _) in said {
            remember(c, session, &hook_mark(event), event)?;
        }
        reported(run, last)?;
        if !rest.is_empty() {
            // The transcript is not that far yet.
            return run.message(&rest);
        }
        if text(&detail, "phase") != Some("final") {
            let mut detail = detail;
            detail["phase"] = Value::from("final");
            super::channels::rewrite(c, last, &detail, None)?;
        }
        return Ok(());
    }
    run.message(body)
}

/// A text of a Cursor transcript (its message key `key`, at `at`) that a hook of the same turn
/// reported as the reply already: the oldest such message that no transcript text took yet takes
/// the key and is `final`. One that only begins with the text loses it. Returns whether the text is
/// stored; when it is not, the caller stores it.
pub(super) fn join_hook_reply(
    c: &Connection,
    session: i64,
    at: i64,
    key: &str,
    body: &str,
) -> Result<bool> {
    let body = &ingest::cut(body, ingest::SAID);
    let Some((turn, places)) = transcript_turns(c, session, at)? else {
        return Ok(false);
    };
    let mut found = None;
    for place in places {
        let told = messages(
            c,
            "SELECT id, detail FROM events e
             WHERE session=?1 AND episode IS ?2 AND kind='message'
               AND NOT EXISTS (SELECT 1 FROM calls k
                               WHERE k.session=?1 AND k.event=e.id AND k.call LIKE ?3)
             ORDER BY id",
            params![session, place, "message\n%"],
        )?;
        found = told.into_iter().find_map(|(event, detail)| {
            let rest = behind(detail.get("text")?.as_str()?, body)?.to_owned();
            Some((event, detail, rest))
        });
        if let Some((event, ..)) = &found
            && (place == Some(turn) || begin_by(c, session, turn, at_of(c, *event)? - 1)?)
        {
            break;
        }
        found = None;
    }
    let Some((event, mut detail, rest)) = found else {
        return Ok(false);
    };
    if !rest.is_empty() {
        let line = ingest::summary("Replied: ", &rest);
        detail["text"] = Value::from(rest);
        super::channels::rewrite(c, event, &detail, Some(&line))?;
        return Ok(false);
    }
    // The event is now the reply of both channels: the transcript's key, and the hook's mark so
    // that a second hook reply with the same text pairs with a text of its own.
    for call in [key.to_owned(), hook_mark(event)] {
        c.execute(
            "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
            params![session, call, event],
        )?;
    }
    super::episodes::fill_phase(c, event, &detail, "final")?;
    Ok(true)
}

/// The newest message of the turn of `at` with this text (`episodes::turn_message_with` looks in
/// the newest turn, and a transcript may name the reply of an older one).
pub(super) fn turn_message(
    c: &Connection,
    session: i64,
    at: i64,
    text: &str,
) -> Result<Option<(i64, Value)>> {
    let turn = turn_at(c, session, at)?;
    let said = messages(
        c,
        "SELECT id, detail FROM events
         WHERE session=?1 AND episode IS ?2 AND kind='message' ORDER BY id DESC",
        params![session, turn],
    )?;
    Ok(said
        .into_iter()
        .find(|(_, of)| same_words(of["text"].as_str().unwrap_or(""), text)))
}

fn at_of(c: &Connection, event: i64) -> Result<i64> {
    Ok(c.query_row("SELECT at FROM events WHERE id=?1", [event], |r| r.get(0))?)
}

/// The messages `sql` names (`id, detail`).
fn messages(c: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<(i64, Value)>> {
    let mut stmt = c.prepare_cached(sql)?;
    let rows = stmt.query_map(args, |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))?;
    let rows = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|(id, detail)| (id, serde_json::from_str(&detail).unwrap_or(Value::Null)))
        .collect())
}

/// Cursor's own look at the tools of its MCP servers: nothing the agent does.
const TOOL_LIST: &str = "GetDynamicTools";

/// The `namespace` of the tools that are Cursor's own and no MCP server's.
const OWN_TOOLS: &str = "cursor";

/// A tool call as LEMON names it. A hook names an MCP tool `MCP:<tool>` and gives its arguments as
/// the input; a transcript names the same call `CallDynamicTool` with `{ namespace, toolName,
/// arguments }`, and so it does some tools of Cursor's own, which keep their name. None for a call
/// that is no work of the agent (`TOOL_LIST`).
pub(crate) fn named_call(name: &str, input: &Value) -> Option<(String, Value)> {
    if name == TOOL_LIST {
        return None;
    }
    if name == "CallDynamicTool"
        && let Some(tool) = filled(input, "toolName")
    {
        let arguments = input.get("arguments").cloned().unwrap_or(Value::Null);
        let name = match text(input, "namespace") {
            Some(OWN_TOOLS) => tool.to_owned(),
            _ => format!("MCP:{tool}"),
        };
        return Some((name, arguments));
    }
    Some((name.to_owned(), input.clone()))
}

/// What identifies a Cursor tool call within its turn.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Shape {
    /// `Shell`: the command line.
    Command(String),
    /// `Read`: the file, as an event shows it.
    Read(String),
    /// `Grep` or `Glob`: what it looked for.
    Search(String),
    /// An edit tool or `afterFileEdit`: the file, as an event shows it, and its tree when that is
    /// another one than the session's.
    Edit(String, Option<String>),
    /// Any other tool: its name.
    Tool(String),
}

impl Shape {
    /// A tool call by its name and input: a file it names stands in `base` when it is relative, and
    /// is shown as events of the session of `tree` show it.
    fn of(name: &str, input: &Value, base: &Path, tree: &Path) -> Option<Self> {
        let shown = |raw: &str| paths::shown(tree, base.join(raw));
        if name == "Shell" {
            let command = text(input, "command")?.trim();
            return (!command.is_empty()).then(|| Self::Command(command.to_owned()));
        }
        if EDIT_TOOLS.contains(&name) {
            return named_path(input).map(|p| Self::edit(p, base, tree));
        }
        if READ_TOOLS.contains(&name) {
            return match ingest::search(name, input) {
                ("Read", _) => named_path(input).map(|p| Self::Read(shown(p))),
                (_, pattern) => pattern.map(|p| Self::Search(p.to_owned())),
            };
        }
        Some(Self::Tool(name.to_owned()))
    }

    /// An edit of the file `raw`.
    fn edit(raw: &str, base: &Path, tree: &Path) -> Self {
        let full = base.join(raw);
        match paths::other_tree(tree, &full) {
            Some((found, rel)) => Self::Edit(rel, Some(found.tree)),
            None => Self::Edit(paths::shown(tree, full), None),
        }
    }

    /// Whether a stored event records a call of this shape.
    fn matches(&self, kind: &str, summary: &str, files: &[String], detail: &Value) -> bool {
        let names = |path: &String| files.contains(path) || text(detail, "path") == Some(path);
        match self {
            Self::Command(command) => {
                kind == "command" && text(detail, "command").map(str::trim) == Some(command)
            }
            Self::Read(path) => kind == "read" && text(detail, "tool").is_none() && names(path),
            Self::Search(pattern) => kind == "read" && summary.contains(pattern.as_str()),
            Self::Edit(path, tree) => {
                kind == "edit" && names(path) && text(detail, "tree") == tree.as_deref()
            }
            Self::Tool(name) => kind == "tool" && text(detail, "name") == Some(name),
        }
    }
}

/// The turn a report of `session` at `at` belongs to: the newest episode that started at or
/// before it, as `rows::add_event` places events.
fn turn_at(c: &Connection, session: i64, at: i64) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM episodes WHERE session=?1 AND started<=?2
         ORDER BY started DESC, id DESC LIMIT 1",
        params![session, at],
        |r| r.get(0),
    )
    .optional()?)
}

/// The first of `candidates` (`id, kind, summary, files, detail, call`, oldest first) that
/// records a call of `shape`.
fn first_match(
    c: &Connection,
    sql: &str,
    args: impl rusqlite::Params,
    shape: &Shape,
) -> Result<Option<(i64, Option<String>)>> {
    let mut stmt = c.prepare_cached(sql)?;
    let mut rows = stmt.query(args)?;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(1)?;
        let summary: String = row.get(2)?;
        let files: Vec<String> =
            serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or_default();
        let detail: Value = serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or(Value::Null);
        if shape.matches(&kind, &summary, &files, &detail) {
            return Ok(Some((row.get(0)?, row.get(5)?)));
        }
    }
    Ok(None)
}

/// The calls that hooks told in a turn and that no call of the transcript took yet, the oldest first.
/// What Cursor read by itself before an edit is none of them (`mark_look`).
const OPEN_CALLS: &str = "SELECT id, kind, summary, files, detail, call FROM events
     WHERE session=?1 AND episode IS ?2 AND kind IN ('command','read','edit','tool')
       AND json_extract(detail, '$.look') IS NULL
       AND NOT EXISTS (SELECT 1 FROM calls k
                       WHERE k.session=?1 AND k.event=events.id AND k.call LIKE 'cursor-%')
     ORDER BY id";

/// What the hooks told of an edit that a transcript names.
enum Found {
    Call(i64),
    /// Only Cursor's own look at the file before it.
    Look(i64),
}

/// The event of the edit of `shape` that a transcript names with `input`, among what the hooks told
/// in the turn `place`: the first edit of that file whose text is the one of this call, or the call
/// that failed. An edit that finds no text to replace is told by no hook but the one of Cursor's own
/// look at the file. So when no edit has the text of the call and there is a look that no edit
/// followed, that look was for this call. The caller makes it the edit that failed (`fails_at`).
fn told_edit(
    c: &Connection,
    session: i64,
    place: Option<i64>,
    shape: &Shape,
    input: &Value,
    tree: &Path,
) -> Result<Option<Found>> {
    let Shape::Edit(path, _) = shape else {
        return Ok(None);
    };
    let (mut failed, mut look, mut other) = (None, None, None);
    let mut stmt = c.prepare_cached(OPEN_CALLS)?;
    let mut rows = stmt.query(params![session, place])?;
    while let Some(row) = rows.next()? {
        let (event, kind, summary): (i64, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
        let files: Vec<String> =
            serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or_default();
        let detail: Value = serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or(Value::Null);
        let names = |raw: &str| paths::shown(tree, tree.join(raw)) == *path;
        if shape.matches(&kind, &summary, &files, &detail) {
            if wrote(c, &detail, input)? != Some(false) {
                return Ok(Some(Found::Call(event)));
            }
            other.get_or_insert(event);
        } else if kind == "tool"
            && text(&detail, "name").is_some_and(|name| EDIT_TOOLS.contains(&name))
            && named_path(&detail["input"]).is_some_and(names)
        {
            // Of a file outside the project, or one that it left as it was, there is no more.
            if detail["failed"] != true {
                return Ok(Some(Found::Call(event)));
            }
            failed.get_or_insert(event);
        } else if Shape::Read(path.clone()).matches(&kind, &summary, &files, &detail) {
            look.get_or_insert(event);
        }
    }
    let look = look.map(Found::Look);
    Ok(failed.map(Found::Call).or(look).or(other.map(Found::Call)))
}

/// The look at the file is all that is told of an edit: it is the edit that failed.
fn fails_at(c: &Connection, session: i64, look: i64) -> Result<()> {
    let (edits, failures) = changed_nothing(c, look)?;
    c.execute(
        "UPDATE sessions SET edits=edits+?2, failures=failures+?3, seq=?4 WHERE id=?1",
        params![session, edits, failures, rows::next_seq(c)?],
    )?;
    Ok(())
}

/// Whether an edit that a hook told is what a call of the transcript wrote: its file has the new text
/// and had the old one. `None` when nobody knows the text of the file.
fn wrote(c: &Connection, detail: &Value, input: &Value) -> Result<Option<bool>> {
    let text_of = |version: Option<super::Version>| -> Result<Option<String>> {
        match version {
            Some(version) => rows::blob_text(c, &version.hash),
            None => Ok(None),
        }
    };
    let Some(version) = detail["version"].as_i64() else {
        return Ok(None);
    };
    let Some(version) = rows::version_by_id(c, version)? else {
        return Ok(None);
    };
    let before = text_of(rows::version_before(c, &version)?)?;
    let Some(after) = text_of(Some(version))? else {
        return Ok(None);
    };
    if let Some(whole) = text(input, "contents").or_else(|| text(input, "content")) {
        return Ok(Some(after == whole));
    }
    let (Some(old), Some(new)) = (text(input, "old_string"), text(input, "new_string")) else {
        return Ok(None);
    };
    Ok(Some(
        after.contains(new) && before.is_none_or(|before| before.contains(old)),
    ))
}

/// The event a transcript tool call stored for the call this hook reports, when there is one:
/// the run takes its call ID, so the hook's report joins it instead of storing a second event.
fn join_transcript_call(run: &mut Run<'_>, hook: &str) -> Result<Option<i64>> {
    let p = run.payload();
    let shape = match hook {
        "afterFileEdit" => filled(p, "file_path")
            .map(|path| Shape::edit(path, &run.place.cwd, &run.place.tree_abs)),
        "postToolUse" | "postToolUseFailure" => {
            let input = p.get("tool_input").unwrap_or(&Value::Null);
            named_call(text(p, "tool_name").unwrap_or(""), input).and_then(|(name, input)| {
                Shape::of(&name, &input, &run.place.cwd, &run.place.tree_abs)
            })
        }
        _ => None,
    };
    let Some(shape) = shape else {
        return Ok(None);
    };
    let (c, session, at) = (run.c, run.ep.id, run.doc.at);
    for turn in hook_turns(c, session, at)? {
        // Events a transcript call created carry its key as their call; a hook reported none of
        // them yet.
        let found = first_match(
            c,
            "SELECT id, kind, summary, files, detail, call FROM events
             WHERE session=?1 AND episode=?2 AND kind IN ('command','read','edit','tool')
               AND call LIKE 'cursor-%'
               AND NOT EXISTS (SELECT 1 FROM calls k
                               WHERE k.session=?1 AND k.call='hook' || char(10) || events.id)
             ORDER BY id",
            params![session, turn],
            &shape,
        )?;
        if let Some((event, Some(call))) = found
            && (turn_at(c, session, at)? == Some(turn) || begin_by(c, session, turn, at - 1)?)
        {
            run.call = Some(call);
            return Ok(Some(event));
        }
    }
    Ok(None)
}

impl Journal {
    /// The instructions the lines of a Cursor transcript name, in their order. Each takes the
    /// oldest prompt of the session with its text that no line took yet, whatever the time between
    /// them; an instruction no hook reported is stored, before the next one the session has and
    /// after the one before it.
    pub fn cursor_instructions(&mut self, session: i64, named: &[Instruction]) -> ApiResult<()> {
        self.transact(|c| {
            let turns = told(c, session)?;
            let known = |line: i64| turns.iter().any(|t| t.line == Some(line));
            let new: Vec<&Instruction> = named.iter().filter(|i| !known(i.line)).collect();
            let Some(first) = new.first() else {
                return Ok(());
            };
            // The turn before the first new one.
            let mut last = turns
                .iter()
                .filter(|t| t.line.is_some_and(|line| line < first.line))
                .map(|t| t.started)
                .max();
            // Lines of this file were read by a LEMON that kept no line of an instruction: the
            // prompts they named are stored, so the new lines name the newest ones.
            let older = first.line > 0 && turns.iter().all(|t| t.line.is_none());
            // Which prompt each instruction takes. With more lines than prompts of a text, the
            // first lines are of before LEMON was connected.
            let mut pairs: Vec<Option<(i64, i64)>> = Vec::with_capacity(new.len());
            let mut taken: Vec<i64> = Vec::new();
            for (index, i) in new.iter().enumerate() {
                let open: Vec<(i64, i64, i64)> = prompts_with(c, session, &i.text, false)?
                    .into_iter()
                    .filter(|(event, _, at)| {
                        !taken.contains(event) && last.is_none_or(|last| *at > last)
                    })
                    .collect();
                let left = new[index..]
                    .iter()
                    .filter(|other| other.text.trim() == i.text.trim())
                    .count();
                let skip = if older {
                    open.len().saturating_sub(left)
                } else {
                    0
                };
                let found = (left <= open.len()).then(|| open[skip]);
                if let Some((event, _, at)) = found {
                    taken.push(event);
                    last = Some(at);
                }
                pairs.push(found.map(|(event, _, at)| (event, at)));
            }
            // The times of the instructions no hook reported, from the last one back.
            let mut times: Vec<i64> = Vec::with_capacity(new.len());
            let mut next = i64::MAX;
            for (i, pair) in new.iter().zip(&pairs).rev() {
                next = pair.map_or(i.at.min(next - 1), |(_, at)| at);
                times.push(next);
            }
            times.reverse();
            let mut last = turns
                .iter()
                .filter(|t| t.line.is_some_and(|line| line < first.line))
                .map(|t| t.started)
                .max();
            for ((i, pair), at) in new.iter().zip(pairs).zip(times) {
                let event = match pair {
                    Some((event, at)) => {
                        let gap: bool = c.query_row(
                            "SELECT EXISTS(SELECT 1 FROM calls WHERE session=?1 AND call=?2)",
                            params![session, gap_mark(event)],
                            |r| r.get(0),
                        )?;
                        if !gap {
                            c.execute(
                                "INSERT OR IGNORE INTO calls(session, call, event)
                                 VALUES (?1, ?2, ?3)",
                                params![session, hook_mark(event), event],
                            )?;
                        }
                        last = Some(at);
                        event
                    }
                    None => {
                        let at = last.map_or(at, |last| at.max(last + 1));
                        last = Some(at);
                        let Some(event) = tell(c, session, at, &i.text)? else {
                            continue;
                        };
                        event
                    }
                };
                c.execute(
                    "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                    params![session, format!("cursor-{}", i.line), event],
                )?;
            }
            Ok(())
        })
        .map_err(internal)
    }

    /// The turns of a session whose instruction a transcript line named, by line.
    pub fn cursor_turns(&self, session: i64) -> ApiResult<Vec<Turn>> {
        let told = told(self.db(), session).map_err(internal)?;
        let mut turns: Vec<Turn> = told
            .iter()
            .enumerate()
            .filter_map(|(i, t)| {
                Some(Turn {
                    line: t.line?,
                    from: t.started,
                    until: told[i + 1..]
                        .iter()
                        .map(|next| next.started)
                        .find(|next| *next > t.started),
                })
            })
            .collect();
        turns.sort_by_key(|t| t.line);
        Ok(turns)
    }

    /// What a hook reported in the turn of `at` of a text that a transcript has there.
    pub fn cursor_reply_at(&self, session: i64, at: i64, body: &str) -> ApiResult<Option<Replied>> {
        let c = self.db();
        let find = || -> Result<Option<Replied>> {
            let told = messages(
                c,
                "SELECT id, detail FROM events e
                 WHERE session=?1 AND episode IS ?2 AND kind='message'
                   AND (EXISTS (SELECT 1 FROM calls k
                                WHERE k.session=?1 AND k.call='hook' || char(10) || e.id)
                        OR NOT EXISTS (SELECT 1 FROM calls k
                                       WHERE k.session=?1 AND k.event=e.id AND k.call LIKE ?3))
                 ORDER BY id",
                params![session, turn_at(c, session, at)?, TRANSCRIPT_TEXT],
            )?;
            let words = |of: &Value| of["text"].as_str().unwrap_or("").to_owned();
            if let Some((event, _)) = told.iter().find(|(_, of)| same_words(&words(of), body)) {
                return Ok(Some(Replied::Whole(at_of(c, *event)?)));
            }
            match told.iter().find(|(_, of)| holds(&words(of), body)) {
                Some((event, _)) => Ok(Some(Replied::Part(at_of(c, *event)?))),
                None => Ok(None),
            }
        };
        find().map_err(internal)
    }

    /// `settle` after the lines of a transcript were stored.
    pub fn cursor_settle(&mut self, session: i64) -> ApiResult<()> {
        self.transact(|c| settle(c, session)).map_err(internal)
    }

    /// The time of the call a Cursor transcript names as `call` (`cursor-<line>-<block>`) when an
    /// earlier read of the line stored it, or found it stored.
    pub fn cursor_stored_call(&self, session: i64, call: &str) -> ApiResult<Option<i64>> {
        // The key of an edit adds the file after a line break.
        let sql = "SELECT e.at FROM calls k JOIN events e ON e.id=k.event
             WHERE k.session=?1 AND k.call >= ?2 AND k.call < ?2 || char(11)
               AND (k.call=?2 OR k.call >= ?2 || char(10)) LIMIT 1";
        self.db()
            .prepare_cached(sql)
            .and_then(|mut stmt| {
                stmt.query_row(params![session, call], |r| r.get(0))
                    .optional()
            })
            .map_err(internal)
    }

    /// The time of the call a Cursor transcript names as `call` for the first time, in the turn of
    /// `at`, when a hook reported a call of the same tool and input in that turn that no transcript
    /// call has taken yet (section 11.4). That hook's event then takes `call` in the call table, so
    /// a later read of the line finds it at once. For a turn no hook reported the instruction of,
    /// the hooks' events since the turn before it count too. `tree` is the folder of the
    /// session's tree.
    pub fn cursor_transcript_call(
        &mut self,
        session: i64,
        at: i64,
        call: &str,
        name: &str,
        input: &Value,
        tree: &Path,
    ) -> ApiResult<Option<i64>> {
        self.transact(|c| {
            let Some(shape) = Shape::of(name, input, tree, tree) else {
                return Ok(None);
            };
            let Some((turn, places)) = transcript_turns(c, session, at)? else {
                return Ok(None);
            };
            for place in places {
                let found = match &shape {
                    Shape::Edit(..) => told_edit(c, session, place, &shape, input, tree)?,
                    _ => first_match(c, OPEN_CALLS, params![session, place], &shape)?
                        .map(|(event, _)| Found::Call(event)),
                };
                let Some(Found::Call(event) | Found::Look(event)) = found else {
                    continue;
                };
                let at = at_of(c, event)?;
                if place != Some(turn) && !begin_by(c, session, turn, at - 1)? {
                    continue;
                }
                // Not before: what stays with another turn stays the look it is.
                if let Some(Found::Look(look)) = found {
                    fails_at(c, session, look)?;
                }
                remember(c, session, call, event)?;
                if matches!(shape, Shape::Read(_) | Shape::Search(_)) {
                    // Now it is a read of the agent's, which the window shows (docs/desktop.md
                    // section 6.5).
                    c.execute(
                        "UPDATE events SET seq=?2 WHERE id=?1",
                        params![event, rows::next_seq(c)?],
                    )?;
                }
                return Ok(Some(at));
            }
            Ok(None)
        })
        .map_err(internal)
    }
}

/// Stores an instruction only the transcript names, at `at`. Returns its event.
fn tell(c: &Connection, session: i64, at: i64, body: &str) -> Result<Option<i64>> {
    let Some(ep) = rows::load_ep(c, session)? else {
        return Ok(None);
    };
    let cwd = super::channels::cwd_of(c, &ep)?;
    let doc = super::channels::driven_doc("cursor", at, &cwd);
    let newer: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM episodes WHERE session=?1 AND started>?2)",
        params![session, at],
        |r| r.get(0),
    )?;
    let mut run = super::channels::driven_run(c, &doc, ep)?;
    let state = run.ep.state.clone();
    // No window of time: the line is known to be new.
    run.prompt_by(body, Some("agent-ui"), None)?;
    if newer {
        // A turn of before the one the session is in.
        run.ep.state = state;
    }
    let event = run.last;
    run.finish()?;
    Ok(event)
}

/// How much of a transcript the ingest reads (section 5.6).
const TRANSCRIPT_TAIL: u64 = 512 * 1024;

/// The terminal agent sends no `beforeSubmitPrompt`, `afterAgentResponse` or `stop` (section
/// 5.6): the prompt and the reply of the episode come from the transcript, in these two cases
/// only.
fn fill_gaps(run: &mut Run<'_>, hook: &str) -> Result<()> {
    let Some(path) = filled(run.payload(), "transcript_path").map(PathBuf::from) else {
        return Ok(());
    };
    match hook {
        // Events that are not `prompt` or `session` events.
        "beforeSubmitPrompt" | "sessionStart" | "stop" => {}
        "sessionEnd" => {
            let (c, episode) = (run.c, run.ep.id);
            let prompt = latest_prompt(c, episode)?;
            if let Some(prompt) = prompt
                && !has_message_after(c, episode, prompt)?
                && let Some(reply) = transcript_reply(&path)
            {
                hook_reply(run, &reply)?;
            }
        }
        _ => {
            if latest_prompt(run.c, run.ep.id)?.is_none()
                && let Some(prompt) = transcript_prompt(&path)
            {
                run.prompt_text(&prompt)?;
                if let Some(event) = run.last {
                    run.c.execute(
                        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                        params![run.ep.id, gap_mark(event), event],
                    )?;
                }
            }
        }
    }
    Ok(())
}

/// The sequence number of the latest `prompt` event of an episode.
fn latest_prompt(c: &Connection, episode: i64) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT MAX(id) FROM events WHERE session=?1 AND kind='prompt'",
        [episode],
        |r| r.get(0),
    )?)
}

fn has_message_after(c: &Connection, episode: i64, seq: i64) -> Result<bool> {
    Ok(c.query_row(
        "SELECT EXISTS(SELECT 1 FROM events WHERE session=?1 AND kind='message' AND id>?2)",
        rusqlite::params![episode, seq],
        |r| r.get(0),
    )?)
}

/// The lines of the last 512 KiB of a transcript, without the line that the cut may have split.
/// `None` when the file is missing or cannot be read.
fn transcript_lines(path: &Path) -> Option<Vec<Value>> {
    if !path.is_absolute() {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TRANSCRIPT_TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(TRANSCRIPT_TAIL).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut body: &str = &text;
    if start > 0 {
        body = body.split_once('\n').map_or("", |(_, rest)| rest);
    }
    Some(
        body.lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .collect(),
    )
}

/// The `text` parts of a transcript line.
fn text_parts(entry: &Value) -> Vec<&str> {
    entry
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter(|p| p.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect()
        })
        .unwrap_or_default()
}

fn role_is(entry: &Value, role: &str) -> bool {
    entry.get("role").and_then(Value::as_str) == Some(role)
}

/// What the user asked, from the last user line: its first text part without a leading
/// `<timestamp>…</timestamp>` and, when present, only what is inside `<user_query>`.
fn transcript_prompt(path: &Path) -> Option<String> {
    let lines = transcript_lines(path)?;
    let user = lines.iter().rev().find(|e| role_is(e, "user"))?;
    let mut text = text_parts(user).first()?.trim_start();
    if let Some(rest) = text.strip_prefix("<timestamp>")
        && let Some((_, after)) = rest.split_once("</timestamp>")
    {
        text = after;
    }
    if let Some((_, rest)) = text.split_once("<user_query>")
        && let Some((inside, _)) = rest.rsplit_once("</user_query>")
    {
        text = inside;
    }
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// The reply: the text parts of the last assistant line after the last user line, joined with
/// line breaks. A turn that was cut before any answer has none: an earlier turn's answer is not
/// this turn's reply.
fn transcript_reply(path: &Path) -> Option<String> {
    let lines = transcript_lines(path)?;
    let assistant = lines
        .iter()
        .rev()
        .take_while(|e| !role_is(e, "user"))
        .find(|e| role_is(e, "assistant"))?;
    let text = text_parts(assistant).join("\n");
    (!text.trim().is_empty()).then_some(text)
}

fn tool(run: &mut Run<'_>, failure: bool) -> Result<()> {
    let p = run.payload();
    let input = p.get("tool_input").unwrap_or(&Value::Null);
    let Some((name, input)) = named_call(text(p, "tool_name").unwrap_or(""), input) else {
        return Ok(());
    };
    if name == "Shell" {
        command(run, &input, failure)?;
    } else if READ_TOOLS.contains(&name.as_str()) {
        let (verb, pattern) = ingest::search(&name, &input);
        run.read(verb, named_path(&input), pattern, failure)?;
    } else if let Some(error) = error_of(run, &name, failure) {
        let shown = format!("{name} failed: ");
        run.tool_event(&name, input, true, ingest::summary(&shown, &error))?;
    } else {
        run.used(&name, input)?;
    }
    if failure
        && is_refused(run.payload())
        && let Some(event) = run.known_call(None)?.or(run.last)
    {
        channels::decline(run.c, &mut run.ep, event, None)?;
    }
    run.running();
    Ok(())
}

/// Whether a call that came back as a failure was not let through: by a hook, or by the person at
/// Cursor's own question, whose answer reads `Command rejected`, `Delete rejected` and so on when no
/// reason was given.
fn is_refused(p: &Value) -> bool {
    text(p, "failure_type") == Some("permission_denied")
        || text(p, "error_message")
            .and_then(|said| said.strip_suffix(" rejected"))
            .is_some_and(|tool| !tool.is_empty() && tool.chars().all(char::is_alphanumeric))
}

/// The error of a call that failed. `postToolUse` also reports the MCP call that its server
/// answered with an error, with that answer as its output (Cursor 3.35.4, 2026-12-23).
fn error_of(run: &Run<'_>, name: &str, failure: bool) -> Option<String> {
    if failure {
        return Some(
            text(run.payload(), "error_message")
                .unwrap_or("")
                .to_owned(),
        );
    }
    let answer = name.starts_with("MCP:").then(|| tool_output(run))?;
    (answer["isError"] == true)
        .then(|| text(&answer["content"][0], "text").unwrap_or("").to_owned())
}

/// The JSON that Cursor puts in `tool_output` as text, or the text itself as `output`.
fn tool_output(run: &Run<'_>) -> Value {
    match run.payload().get("tool_output") {
        Some(Value::String(body)) => serde_json::from_str::<Value>(body)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| serde_json::json!({ "output": body })),
        Some(map @ Value::Object(_)) => map.clone(),
        _ => Value::Null,
    }
}

fn command(run: &mut Run<'_>, input: &Value, failure: bool) -> Result<()> {
    let command = text(input, "command").unwrap_or("").to_owned();
    let p = run.payload();
    let duration = ["duration", "duration_ms"]
        .iter()
        .find_map(|k| p.get(*k)?.as_f64())
        .map(|d| d.max(0.0) as i64);
    let interrupted = p
        .get("is_interrupt")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let (exit, failed, output) = if failure {
        let error = text(p, "error_message").unwrap_or("");
        (None, true, tail(error, 4000))
    } else {
        let out = tool_output(run);
        let exit = ["exitCode", "exit_code", "code"]
            .iter()
            .find_map(|k| out.get(*k)?.as_i64());
        (
            exit,
            exit.is_some_and(|code| code != 0),
            tail(&joined_output(&out), 4000),
        )
    };
    run.command(
        &command,
        Outcome {
            exit,
            failed: failed || interrupted,
            output,
            duration,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_reply_loses_the_words_that_stand_at_its_front() {
        for (body, front, rest) in [
            ("One.\nTwo.", "One.", Some("Two.")),
            // Cursor keeps one empty line where its hook has three, and no space at the end of a line.
            ("One.  \n\n\nTwo.\n\nThree.", "One.\n\nTwo.", Some("Three.")),
            ("One.", "One.", Some("")),
            ("One. Two.", "One.", None),
            ("Oneness", "One", None),
            ("Two.\nOne.", "One.", None),
            ("One.", "One.\nTwo.", None),
            ("Eins für alle.\n둘", "Eins für alle.", Some("둘")),
            ("One.", " ", None),
        ] {
            assert_eq!(behind(body, front), rest, "{body:?} behind {front:?}");
        }
    }

    #[test]
    fn a_text_is_part_of_a_reply_when_it_has_lines_of_its_own_there() {
        for (told, body, is_part) in [
            ("One.\nTwo.\nThree.", "One.", true),
            ("One.\nTwo.\nThree.", "Two.", true),
            ("One.\nTwo.\nThree.", "Two.\n\nThree.", true),
            ("One.\n\n  Two.  \nThree.", "Two.", true),
            ("Not done yet.\nTwo.", "done", false),
            ("Done with one.\nTwo.", "Done", false),
            ("One.\nTwo.", "Two.\nThree.", false),
            ("하나.\n둘.", "둘.", true),
        ] {
            assert_eq!(holds(told, body), is_part, "{body:?} in {told:?}");
        }
    }

    #[test]
    fn a_reply_is_taken_apart_into_the_texts_of_its_turn() {
        let said = |texts: &[&str]| -> Vec<(i64, Value)> {
            (1..)
                .zip(texts)
                .map(|(id, text)| (id, json!({ "text": text })))
                .collect()
        };
        for (texts, body, took, left) in [
            (&["One.", "Two."][..], "One.\nTwo.", &[1, 2][..], ""),
            (&["One."], "One.\nTwo.", &[1], "Two."),
            // A text that the hook left out changes nothing for the others.
            (&["One.", "Aside.", "Two."], "One.\nTwo.", &[1, 3], ""),
            // The desktop app tells the last text alone.
            (&["One.", "Two."], "Two.", &[2], ""),
            (&["One."], "Another.", &[], "Another."),
            (&[], "One.", &[], "One."),
        ] {
            let (parts, rest) = parts(said(texts), body);
            let ids: Vec<i64> = parts.iter().map(|(id, _)| *id).collect();
            assert_eq!((ids.as_slice(), rest.as_str()), (took, left), "{texts:?}");
        }
    }

    #[test]
    fn a_tool_has_its_own_name_and_one_of_a_server_says_so() {
        let call = |namespace: &str, tool: &str| {
            let input =
                json!({ "namespace": namespace, "toolName": tool, "arguments": { "a": 1 } });
            named_call("CallDynamicTool", &input)
        };
        let named = |name: &str| Some((name.to_owned(), json!({ "a": 1 })));
        assert_eq!(call("cursor", "TodoWrite"), named("TodoWrite"));
        assert_eq!(call("lemonade", "get_plan"), named("MCP:get_plan"));
        assert_eq!(named_call("Shell", &json!({ "a": 1 })), named("Shell"));
        assert_eq!(named_call("GetDynamicTools", &json!({})), None);
    }

    #[test]
    fn a_failure_says_whether_the_call_was_let_through() {
        let failure =
            |kind: &str, error: &str| json!({ "failure_type": kind, "error_message": error });
        for (kind, error, refused) in [
            ("error", "Delete rejected", true),
            ("error", "Command rejected", true),
            ("permission_denied", "Not in this folder.", true),
            ("error", "File not found: /a/b.txt", false),
            ("error", "The server said: request rejected", false),
            ("error", " rejected", false),
            ("timeout", "", false),
        ] {
            assert_eq!(
                is_refused(&failure(kind, error)),
                refused,
                "{kind}: {error}"
            );
        }
        assert!(!is_refused(&json!({})));
    }
}
