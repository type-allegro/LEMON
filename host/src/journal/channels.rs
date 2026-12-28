//! The channels that report a session and the merge of what they report (docs/extension.md
//! section 3.3): one session per conversation, one event per tool call, whichever of hooks, the
//! driven stream, transcripts or MCP reports it first. A driven session (section 7) is created
//! here before its agent can run any hook, and the facts of its stream are stored here.
use super::{
    Journal,
    checks::check_result_of,
    episodes::Channel,
    ingest::{self, Outcome, Place, Run, Start, summary},
    internal,
    kept::Kept,
    model::{Check, contract2},
    paths,
    read::session_record,
    rows::{
        self, EPISODE_COLUMNS, Ep, episode_row, is_failure, load_ep, next_seq, save_ep,
        store_version,
    },
    spool::{SpoolDoc, SpoolFile},
};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    session::{DrivenSession, Fact, ProcessUpdate, SessionBrief},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The event kinds that belong to a tool call.
pub(super) const CALL_KINDS: &[&str] = &["command", "read", "edit", "tool", "subagent"];

/// The path an edit's call is kept under: a file of another tree than the session's names it.
pub(crate) fn edit_path(tree: Option<&str>, rel: &str) -> String {
    match tree {
        Some(tree) => format!("{tree}\n{rel}"),
        None => rel.to_owned(),
    }
}

/// The key of a call in the `calls` table: the call ID, and for an edit the file too, because one
/// call can change several files (a Codex `fileChange`, an `apply_patch`).
pub(super) fn call_key(call: &str, path: Option<&str>) -> String {
    match path {
        Some(path) => format!("{call}\n{path}"),
        None => call.to_owned(),
    }
}

/// Maps a call to the event that stores it and gives the event its call ID.
pub(super) fn link_call(
    c: &Connection,
    session: i64,
    call: &str,
    path: Option<&str>,
    event: i64,
) -> Result<()> {
    c.run(
        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, call_key(call, path), event],
    )?;
    c.run(
        "UPDATE events SET call=?2 WHERE id=?1",
        params![event, call],
    )?;
    Ok(())
}

/// The event of a call, when a channel stored it already.
pub(super) fn call_event(
    c: &Connection,
    session: i64,
    call: &str,
    path: Option<&str>,
) -> Result<Option<i64>> {
    Ok(c.row(
        "SELECT event FROM calls WHERE session=?1 AND call=?2",
        params![session, call_key(call, path)],
        |r| r.get(0),
    )
    .optional()?)
}

/// The key that marks the event of a call (a command, another tool or a read) whose end no channel
/// has reported yet.
fn pending_key(event: i64) -> String {
    format!(
        "pending
{event}"
    )
}

/// Whether the event of a call still waits for its end.
pub(super) fn is_pending(c: &Connection, session: i64, event: i64) -> Result<bool> {
    Ok(c.row(
        "SELECT EXISTS(SELECT 1 FROM calls WHERE session=?1 AND call=?2)",
        params![session, pending_key(event)],
        |r| r.get(0),
    )?)
}

/// The agent named the call of `event`: its end is still to come.
fn begin_call(c: &Connection, session: i64, event: i64) -> Result<()> {
    c.run(
        "INSERT OR REPLACE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, pending_key(event), event],
    )?;
    Ok(())
}

/// A channel reported the end of the call of `event`. Returns whether it is the first to do so.
fn end_call(c: &Connection, session: i64, event: i64) -> Result<bool> {
    let ended = c.run(
        "DELETE FROM calls WHERE session=?1 AND call=?2",
        params![session, pending_key(event)],
    )?;
    Ok(ended > 0)
}

/// The key of a refusal of `call` that came before the call itself: the `telemetry` event that
/// told it.
fn refused_key(call: &str) -> String {
    format!("refused\n{call}")
}

/// Telemetry said that `call` was refused, and no channel told LEMON of the call yet: `event` is
/// what it said, and `refused_before` finds it when the call comes.
pub(crate) fn refused_early(c: &Connection, session: i64, call: &str, event: i64) -> Result<()> {
    c.run(
        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, refused_key(call), event],
    )?;
    Ok(())
}

/// The call of `event`, stored a moment ago, was refused before LEMON knew of it.
fn refused_before(run: &mut Run<'_>, call: &str, event: i64) -> Result<()> {
    let by: Option<Option<String>> = run
        .c
        .row(
            "SELECT json_extract(e.detail, '$.attributes.source') FROM calls k
             JOIN events e ON e.id=k.event WHERE k.session=?1 AND k.call=?2",
            params![run.ep.id, refused_key(call)],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(by) = by {
        decline(run.c, &mut run.ep, event, by.as_deref())?;
    }
    Ok(())
}

/// Turns the stored call of `event` into one that nobody allowed, the one way every channel does
/// it (section 4.12). It never ran: its sentence and its code say so, it is no failure of its
/// session and episode, and no result of a check, so an earlier result of the same check stands
/// again. `by` is who refused it, as the agent names it; what the first report said stays.
/// Returns whether anything changed; the caller stores what `ep` holds of the session.
pub(super) fn decline(
    c: &Connection,
    ep: &mut rows::Ep,
    event: i64,
    by: Option<&str>,
) -> Result<bool> {
    let Some((kind, mut detail)) = detail_of(c, event)? else {
        return Ok(false);
    };
    if !["command", "tool", "read"].contains(&kind.as_str()) {
        return Ok(false);
    }
    let was = detail.clone();
    detail["declined"] = json!(true);
    if kind != "read" {
        detail["failed"] = json!(true);
    }
    if kind == "command" {
        detail["check"] = json!(false);
        super::checks::tell(&mut detail);
    }
    if let Some(by) = by.filter(|_| detail.get("declinedBy").is_none()) {
        detail["declinedBy"] = json!(ingest::cut(by, 40));
    }
    if detail == was {
        return Ok(false);
    }
    let seq = rewrite(c, event, &detail, None)?;
    super::summary::settle(c, event)?;
    let episode: Option<i64> = c.row("SELECT episode FROM events WHERE id=?1", [event], |r| {
        r.get(0)
    })?;
    if is_failure(&was) {
        ep.counts.failures -= 1;
        c.run(
            "UPDATE episodes SET failures=failures-1, seq=?2 WHERE id=?1",
            params![episode, seq],
        )?;
    }
    if was["check"] == true {
        let command = detail["command"].as_str().unwrap_or("");
        let mut checks = std::mem::take(&mut ep.checks);
        withdraw_check(c, ("session", ep.id), event, command, &mut checks)?;
        ep.checks = checks;
        if let Some(episode) = episode {
            change_checks(c, episode, seq, |checks| {
                withdraw_check(c, ("episode", episode), event, command, checks)
            })?;
        }
    }
    Ok(true)
}

/// Changes the results of the checks an episode keeps.
fn change_checks(
    c: &Connection,
    episode: i64,
    seq: i64,
    change: impl FnOnce(&mut Vec<Check>) -> Result<()>,
) -> Result<()> {
    let stored: String = c.row("SELECT checks FROM episodes WHERE id=?1", [episode], |r| {
        r.get(0)
    })?;
    let mut list: Vec<Check> = serde_json::from_str(&stored).unwrap_or_default();
    change(&mut list)?;
    c.run(
        "UPDATE episodes SET checks=?2, seq=?3 WHERE id=?1",
        params![episode, serde_json::to_string(&list)?, seq],
    )?;
    Ok(())
}

/// Takes the result of `event`, a run of `command`, out of `checks`: the results of the same check
/// before it, in the same session or episode (`within`: the column and its ID), stand as if it had
/// not run.
fn withdraw_check(
    c: &Connection,
    within: (&str, i64),
    event: i64,
    command: &str,
    checks: &mut Vec<Check>,
) -> Result<()> {
    let count = checks.len();
    checks.retain(|check| check.event != event);
    if checks.len() == count {
        return Ok(());
    }
    let (column, id) = within;
    let mut stmt = c.prepare_cached(&format!(
        "SELECT id, at, detail FROM events WHERE {column}=?1 AND kind='command' AND id<?2
           AND json_extract(detail, '$.check')=1 ORDER BY id"
    ))?;
    let mut runs = stmt.query(params![id, event])?;
    while let Some(r) = runs.next()? {
        let detail: Value = serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or(Value::Null);
        let earlier = Check::of(&detail, r.get(1)?, r.get(0)?);
        if super::checked(&earlier.command) == super::checked(super::check_in(command.trim())) {
            rows::keep_check(checks, earlier);
        }
    }
    Ok(())
}

/// Telemetry said that `call` was refused, `by` whom: its event, and what its session counts.
/// Returns the event when LEMON knows the call.
pub(crate) fn call_refused(
    c: &Connection,
    session: i64,
    call: &str,
    by: Option<&str>,
) -> Result<Option<i64>> {
    let Some(event) = call_event(c, session, call, None)? else {
        return Ok(None);
    };
    if let Some(mut ep) = rows::load_ep(c, session)?
        && decline(c, &mut ep, event, by)?
    {
        c.run(
            "UPDATE sessions SET failures=?2, checks=?3, seq=?4 WHERE id=?1",
            params![session, ep.counts.failures, ep.checks.text()?, next_seq(c)?],
        )?;
    }
    Ok(Some(event))
}

/// Records that a channel reported a session.
pub(super) fn join(c: &Connection, session: i64, channel: &str) -> Result<()> {
    c.run(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq) VALUES (?1, ?2, ?3)",
        params![session, channel, rows::current_seq(c)?],
    )?;
    Ok(())
}

/// Whether LEMON drives a session.
pub(super) fn is_driven(c: &Connection, session: i64) -> Result<bool> {
    let control: Option<Option<String>> = c
        .row("SELECT control FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(control.flatten().as_deref() == Some("driven"))
}

/// The detail of a stored event.
fn detail_of(c: &Connection, event: i64) -> Result<Option<(String, Value)>> {
    let row: Option<(String, String)> = c
        .row(
            "SELECT kind, detail FROM events WHERE id=?1",
            [event],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(kind, detail)| (kind, serde_json::from_str(&detail).unwrap_or(Value::Null))))
}

/// Writes a changed event: its detail, its summary when given, and a new `seq` (its `id`
/// stays, section 3.1).
pub(super) fn rewrite(
    c: &Connection,
    event: i64,
    detail: &Value,
    summary: Option<&str>,
) -> Result<i64> {
    let seq = next_seq(c)?;
    match summary {
        Some(summary) => c.run(
            "UPDATE events SET detail=?2, summary=?3, seq=?4 WHERE id=?1",
            params![event, serde_json::to_string(detail)?, summary, seq],
        )?,
        None => c.run(
            "UPDATE events SET detail=?2, seq=?3 WHERE id=?1",
            params![event, serde_json::to_string(detail)?, seq],
        )?,
    };
    Ok(seq)
}

/// `Ran <command>` and how it ended, as `ingest.rs` words a command; a command that is only a
/// `lemonade-host note` says the note.
fn command_line(command: &str, exit: Option<i64>, failed: bool, check: bool) -> String {
    match super::note::from_command(command) {
        Some(note) if super::note::from_chain(command, "", failed).len() == 1 => {
            super::note::event_summary(&note)
        }
        _ => ingest::command_summary(command, exit, failed, check),
    }
}

/// Fills a stored `command` event with what a later report knows (section 3.3): fields that
/// are still null get their value, and a command that ran and turns out failed counts as a failure
/// of its session and episode. A check lands in their verification once its result is told; one
/// that nobody let through is `decline`d.
pub(super) fn complete_command(
    run: &mut Run<'_>,
    event: i64,
    outcome: &Outcome,
    declined: bool,
    by: Option<&str>,
) -> Result<()> {
    let Some((kind, mut detail)) = detail_of(run.c, event)? else {
        return Ok(());
    };
    if kind != "command" {
        return Ok(());
    }
    let counted = is_failure(&detail);
    let was = check_result_of(&detail);
    let was_failed = detail.get("failed").and_then(Value::as_bool) == Some(true);
    let known_exit = detail.get("exitCode").and_then(Value::as_i64);
    let pending = is_pending(run.c, run.ep.id, event)?;
    let mut changed = false;
    if known_exit.is_none() && outcome.exit.is_some() {
        detail["exitCode"] = json!(outcome.exit);
        changed = true;
    }
    if detail.get("durationMs").is_none_or(Value::is_null) && outcome.duration.is_some() {
        detail["durationMs"] = json!(outcome.duration);
        changed = true;
    }
    let output = detail.get("output").and_then(Value::as_str).unwrap_or("");
    if output.is_empty() && !outcome.output.is_empty() {
        detail["output"] = json!(outcome.output);
        changed = true;
    }
    let failed = was_failed
        || outcome.failed
        || detail
            .get("exitCode")
            .and_then(Value::as_i64)
            .is_some_and(|code| code != 0);
    let refused = declined || detail["declined"] == true;
    if failed != was_failed && !refused {
        detail["failed"] = json!(failed);
        changed = true;
    }
    if pending {
        // The first report of how it ended: the command is complete now, and it ran until this
        // report (section 4.8).
        end_call(run.c, run.ep.id, event)?;
        run.c.run(
            "INSERT OR REPLACE INTO command_ends(event, at) VALUES (?1, ?2)",
            params![event, run.doc.at],
        )?;
        changed = true;
    }
    if refused {
        if changed {
            rewrite(run.c, event, &detail, None)?;
        }
        decline(run.c, &mut run.ep, event, by)?;
        return Ok(());
    }
    if !changed {
        return Ok(());
    }
    let command = detail
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let check = super::checks::is_check(&command);
    detail["check"] = json!(check);
    super::checks::tell(&mut detail);
    let exit = detail.get("exitCode").and_then(Value::as_i64);
    let episode: Option<i64> =
        run.c
            .row("SELECT episode FROM events WHERE id=?1", [event], |r| {
                r.get(0)
            })?;
    count_failure(run, episode, counted, is_failure(&detail))?;
    let line = command_line(&command, exit, failed, check);
    let seq = rewrite(run.c, event, &detail, Some(&line))?;
    // A result that is told after the end, by another channel, is one from then on.
    if check && (pending || check_result_of(&detail) != was) {
        let found = Check::of(&detail, run.doc.at, event);
        run.ep.record_check(found.clone());
        if let Some(episode) = episode {
            change_checks(run.c, episode, seq, |checks| {
                rows::keep_check(checks, found);
                Ok(())
            })?;
        }
    }
    if pending {
        // A `lemonade-host note` in the command counts once its output is known (section 4.9).
        let output = detail.get("output").and_then(Value::as_str).unwrap_or("");
        let mut noted: Vec<super::note::Note> = Vec::new();
        for note in super::note::from_chain(&command, output, failed) {
            if !noted.contains(&note)
                && !super::note::is_duplicate(run.c, &run.ep.workspace, &note)?
            {
                noted.push(note);
            }
        }
        for note in &noted {
            super::note::record(run, note, event)?;
        }
    }
    Ok(())
}

/// Who refused `call`, when the fact before its end said so.
fn refusal(run: &mut Run<'_>, call: &str) -> Option<String> {
    let (_, by) = run.refused.take().filter(|(of, _)| of == call)?;
    Some(ingest::cut(&by, 40))
}

/// Counts a stored call for its session and `episode` as what a later report made of it: one that
/// turned out failed is a failure now, and one that turned out refused is none any more.
fn count_failure(
    run: &mut Run<'_>,
    episode: Option<i64>,
    counted: bool,
    failure: bool,
) -> Result<()> {
    let more = i64::from(failure) - i64::from(counted);
    if more == 0 {
        return Ok(());
    }
    run.ep.counts.failures += more;
    run.c.run(
        "UPDATE episodes SET failures=failures+?2 WHERE id=?1",
        params![episode, more],
    )?;
    Ok(())
}

/// Fills a stored `tool` or `read` event: a failure or a denial a later report knows.
pub(super) fn complete_tool(
    run: &mut Run<'_>,
    event: i64,
    failed: bool,
    declined: bool,
    by: Option<&str>,
) -> Result<()> {
    let Some((kind, mut detail)) = detail_of(run.c, event)? else {
        return Ok(());
    };
    if !["read", "tool"].contains(&kind.as_str()) {
        return Ok(());
    }
    // From here on the call's own end says whether it ran, not its request: what the event said of
    // the request is settled again (`summary::refresh`).
    let waited = end_call(run.c, run.ep.id, event)? && has_code(run.c, event)?;
    if declined || detail["declined"] == true {
        // Its sentence says so whatever the request had said of it.
        decline(run.c, &mut run.ep, event, by)?;
        return Ok(());
    }
    let was_failed = detail.get("failed").and_then(Value::as_bool) == Some(true);
    if (failed == was_failed || kind == "read" && !failed) && !waited {
        return Ok(());
    }
    let counted = is_failure(&detail);
    if failed {
        detail["failed"] = json!(true);
    }
    let episode = run
        .c
        .row("SELECT episode FROM events WHERE id=?1", [event], |r| {
            r.get(0)
        })?;
    count_failure(run, episode, counted, is_failure(&detail))?;
    rewrite(run.c, event, &detail, None)?;
    Ok(())
}

/// The event is one of the sub-agent `agent` (section 4.2). A mark it has stays: each channel gives
/// the same one, and a version of Claude Code whose lines name no agent gives the ID of its call.
fn mark_subagent(c: &Connection, event: i64, agent: &str) -> Result<()> {
    if let Some((_, mut detail)) = detail_of(c, event)?
        && detail.get("subagent").is_none_or(Value::is_null)
    {
        detail["subagent"] = json!(agent);
        rewrite(c, event, &detail, None)?;
    }
    Ok(())
}

/// Marks what the journal has of the call `call`: its command, read or tool, its edits, or the rows
/// of the sub-agent it started.
pub(super) fn mark_call(c: &Connection, session: i64, call: &str, agent: &str) -> Result<()> {
    // The keys of a call: the call itself, the start and the end of a sub-agent, and one per file it
    // edited (`call_key`), from the line break to the character after it.
    let events: Vec<i64> = c
        .prepare_cached(
            "SELECT event FROM calls WHERE session=?1 AND call IN (?2, ?2||'#start', ?2||'#end')
             UNION ALL
             SELECT event FROM calls WHERE session=?1 AND call>?2||char(10) AND call<?2||char(11)",
        )?
        .query_map(params![session, call], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for event in events {
        mark_subagent(c, event, agent)?;
    }
    Ok(())
}

/// The sub-agent whose call or words a fact tells.
fn subagent_of(fact: &Fact) -> Option<&str> {
    match fact {
        Fact::Message { subagent, .. }
        | Fact::Command { subagent, .. }
        | Fact::Read { subagent, .. }
        | Fact::Edit { subagent, .. }
        | Fact::Tool { subagent, .. } => subagent.as_deref(),
        _ => None,
    }
}

/// The ID of the sub-agent that `call` started (section 4.2). The result of the call names it: the
/// row of its start says so then, in place of the call's ID it was stored with. The notification
/// of its end names only the call: that row has the ID the start knows.
fn name_subagent(c: &Connection, session: i64, call: &str, agent: &str) -> Result<String> {
    if let Some(event) = call_event(c, session, &format!("{call}#start"), None)?
        && let Some((_, mut detail)) = detail_of(c, event)?
        && let Some(known) = detail["agent"].as_str().map(str::to_owned)
        && known != agent
    {
        if agent == call {
            return Ok(known);
        }
        detail["agent"] = json!(agent);
        rewrite(c, event, &detail, None)?;
    }
    Ok(agent.to_owned())
}

/// Whether an event has a summary with a code, as one that says what its request let happen.
fn has_code(c: &Connection, event: i64) -> Result<bool> {
    Ok(c.row(
        "SELECT summary_code IS NOT NULL FROM events WHERE id=?1",
        [event],
        |r| r.get(0),
    )?)
}

/// The call of a stored event was refused without the person: nobody answered (section 8.6).
fn mark_unanswered(run: &mut Run<'_>, event: i64) -> Result<()> {
    let Some((kind, mut detail)) = detail_of(run.c, event)? else {
        return Ok(());
    };
    if !["command", "tool", "read"].contains(&kind.as_str()) || detail["unanswered"] == true {
        return Ok(());
    }
    detail["unanswered"] = json!(true);
    rewrite(run.c, event, &detail, None)?;
    Ok(())
}

/// A hook's captured file as the version of an edit event that has none yet (section 3.3).
pub(super) fn fill_version(
    run: &mut Run<'_>,
    event: i64,
    rel: &str,
    file: &SpoolFile,
) -> Result<()> {
    let Some((kind, mut detail)) = detail_of(run.c, event)? else {
        return Ok(());
    };
    if kind != "edit" || detail.get("version").is_some_and(|v| !v.is_null()) {
        return Ok(());
    }
    let Some((hash, body)) = ingest::content(file) else {
        return Ok(());
    };
    let (ws, tree) = (run.place.workspace.clone(), run.place.tree.clone());
    let stored = store_version(
        run.c,
        &ws,
        &tree,
        rel,
        body.as_deref(),
        &hash,
        Some(false),
        Some(event),
    )?;
    detail["version"] = json!(stored.version);
    detail["added"] = json!(stored.added);
    detail["removed"] = json!(stored.removed);
    stored.say_created(&mut detail);
    rewrite(run.c, event, &detail, None)?;
    Ok(())
}

/// A hook captured the file of an edit that another channel (a transcript, the stream) stored
/// first (sections 3.3 and 10.5): when one of `captures` is the edit's version (the hook filled
/// it, or the other channel's text was the same), the edit is exact like one the hook stored first
/// (section 18, `promote`), and its summary counts the lines of that version. The event stays the
/// one event of the call.
pub(super) fn confirm_capture(c: &Connection, event: i64, captures: &[SpoolFile]) -> Result<()> {
    let row: Option<(String, String)> = c
        .row(
            "SELECT summary, detail FROM events WHERE id=?1 AND kind='edit'",
            [event],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((shown, detail)) = row else {
        return Ok(());
    };
    let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
    let Some(version) = detail.get("version").and_then(Value::as_i64) else {
        return Ok(());
    };
    let hash: Option<String> = c
        .row("SELECT hash FROM versions WHERE id=?1", [version], |r| {
            r.get(0)
        })
        .optional()?;
    let captured = captures
        .iter()
        .filter_map(ingest::content)
        .any(|(captured, _)| hash.as_deref() == Some(captured.as_str()));
    if !captured {
        return Ok(());
    }
    super::confidence::promote(c, event, super::confidence::Exact::Hook)?;
    if shown.starts_with("Edited ") {
        let path = detail.get("path").and_then(Value::as_str).unwrap_or("");
        let count = |key: &str| detail.get(key).and_then(Value::as_i64).unwrap_or(0);
        let counted = summary(
            "",
            &format!("Edited {path} (+{} -{})", count("added"), count("removed")),
        );
        if counted != shown {
            let seq = next_seq(c)?;
            c.run(
                "UPDATE events SET summary=?2, seq=?3 WHERE id=?1",
                params![event, counted, seq],
            )?;
        }
    }
    Ok(())
}

/// A pre-tool capture that arrives after its call's edit is stored: the transcript or the stream
/// was read before the spool (section 3.3). A hook's capture is exact, so it is what the file was
/// before that edit, whatever the tool's answer said: it becomes the version right before the
/// edit's version, never the head of the history. An edit stored as a creation, or over the text
/// HEAD has, is then an update of what the hook saw; a capture of a missing file is the empty
/// text, which makes the edit a creation.
pub(super) fn late_baseline(
    c: &Connection,
    place: &Place,
    event: i64,
    rel: &str,
    file: &SpoolFile,
) -> Result<()> {
    let missing = file.missing();
    let Some((hash, body)) = ingest::content_or_none(file) else {
        return Ok(());
    };
    let Some((kind, detail)) = detail_of(c, event)? else {
        return Ok(());
    };
    if kind != "edit" {
        return Ok(());
    }
    let Some(id) = detail.get("version").and_then(Value::as_i64) else {
        // The edit has no version yet (a transcript patch): the call's own capture stores it
        // later, on top of what is stored now. The text before the edit goes first, unless
        // something stored after the call heads the history already.
        let latest = rows::latest_version(c, &place.workspace, &place.tree, rel)?;
        if latest.is_none_or(|v| v.seq < event && !v.is(&hash, missing)) {
            store_version(
                c,
                &place.workspace,
                &place.tree,
                rel,
                body.as_deref(),
                &hash,
                Some(missing),
                None,
            )?;
        }
        return Ok(());
    };
    let Some(version) = rows::version_by_id(c, id)? else {
        return Ok(());
    };
    if version.workspace != place.workspace || version.tree != place.tree || version.path != rel {
        return Ok(());
    }
    if rows::version_before(c, &version)?.is_some_and(|before| before.is(&hash, missing)) {
        return Ok(());
    }
    // An edit that only named a stored version (its result equaled it) wrote that version.
    let owner = (version.event != Some(event)).then_some(event);
    rows::insert_before(c, &version, body.as_deref(), &hash, missing, owner)
}

/// When a file the edit made was there at the latest: a transcript can be read days after its edits,
/// and a file made since then (a checkout, a program that replaces it) is not the one they made.
fn told_by(run: &Run<'_>) -> Option<i64> {
    (run.channel == Channel::Transcript).then_some(run.doc.at)
}

/// One edit of one file with its call (sections 3.3 and 7.2): the file as it is now becomes the
/// version, unless the call already has an event for this file. A file with no stored version
/// that HEAD holds existed before the edit: HEAD's text is stored first as its baseline.
pub(super) fn edit_file(
    run: &mut Run<'_>,
    call: &str,
    name: &str,
    file: &SpoolFile,
    subagent: Option<&str>,
) -> Result<()> {
    let rel = ingest::relative(&run.place, &file.path).filter(|p| paths::valid_relative(p));
    if let Some(rel) = &rel
        && let Some(event) = call_event(run.c, run.ep.id, call, Some(&run.key_of(rel)))?
    {
        if ingest::content(file).is_some() {
            let turn = ingest::turn_start(run.c, &run.ep, run.doc.at)?;
            let (left, times) = (file.text.as_deref(), (turn, told_by(run)));
            ingest::first_baseline(run.c, run.ep.id, &run.place, rel, left, times)?;
        }
        return fill_version(run, event, rel, file);
    }
    let missing = file.missing();
    // Only these tools delete a file: one that another tool wrote and that is gone again was
    // taken away by something else.
    if missing
        && ["fileChange", "Delete", super::codex::PATCH_TOOL].contains(&name)
        && let Some(rel) = &rel
    {
        run.call = Some(call.to_owned());
        return run.deleted(name, &json!({"path": file.path}), rel, subagent);
    }
    let (Some(rel), Some((hash, body))) = (rel.clone(), ingest::content(file)) else {
        let shown = ingest::shown(&run.place, &file.path);
        let verb = if missing { "Deleted" } else { "Edited" };
        run.call = Some(call.to_owned());
        run.tool_event(
            name,
            json!({"path": file.path}),
            false,
            format!("{verb} {shown}"),
        )?;
        return Ok(());
    };
    // No capture of this call said what the file was before it (yet): HEAD's text, when git
    // has the file. A pre-tool capture that arrives later replaces it (`late_baseline`).
    let turn = ingest::turn_start(run.c, &run.ep, run.doc.at)?;
    let times = (turn, told_by(run));
    ingest::first_baseline(run.c, run.ep.id, &run.place, &rel, body.as_deref(), times)?;
    let (ws, tree) = (run.place.workspace.clone(), run.place.tree.clone());
    let latest = rows::latest_version(run.c, &ws, &tree, &rel)?;
    if latest.as_ref().is_some_and(|v| v.is(&hash, false)) {
        // The version is stored already, without an event of this call (a baseline that equals
        // the result, or a scan): the edit event names it.
        let version = latest.map(|v| v.id);
        let seq = next_seq(run.c)?;
        run.call = Some(call.to_owned());
        let mut detail = json!({"kind":"edit","path":rel,"added":0,"removed":0,"version":version});
        if let Some(agent) = subagent {
            detail["subagent"] = json!(agent);
        }
        run.ep.counts.edits += 1;
        run.ep.last_edit = seq;
        return run.emit_at(
            seq,
            "edit",
            summary("", &format!("Edited {rel} (+0 -0)")),
            vec![rel.clone()],
            detail,
        );
    }
    let seq = next_seq(run.c)?;
    let stored = store_version(
        run.c,
        &ws,
        &tree,
        &rel,
        body.as_deref(),
        &hash,
        Some(false),
        Some(seq),
    )?;
    run.ep.counts.edits += 1;
    run.ep.last_edit = seq;
    run.call = Some(call.to_owned());
    let mut detail = stored.edit(&rel);
    if let Some(agent) = subagent {
        detail["subagent"] = json!(agent);
    }
    run.emit_at(
        seq,
        "edit",
        summary(
            "",
            &format!("Edited {rel} (+{} -{})", stored.added, stored.removed),
        ),
        vec![rel],
        detail,
    )
}

/// A synthetic spool document for a fact of a driven stream: the place, time and source the
/// shared ingest needs. Its payload is empty; the facts carry their data.
pub(super) fn driven_doc(source: &str, at: i64, cwd: &Path) -> SpoolDoc {
    SpoolDoc {
        v: 1,
        source: source.to_owned(),
        phase: "post".to_owned(),
        at,
        cwd: cwd.to_string_lossy().into_owned(),
        pid: 0,
        payload: json!({}),
        files: Vec::new(),
    }
}

fn source_of(actor: &str) -> &'static str {
    match actor {
        "codex" => "codex",
        "cursor" => "cursor",
        _ => "claude-code",
    }
}

fn actor_static(actor: &str) -> &'static str {
    match actor {
        "codex" => "codex",
        "cursor" => "cursor",
        _ => "claude-code",
    }
}

/// The working folder of a driven session: its process `cwd`, else its tree.
pub(super) fn cwd_of(c: &Connection, ep: &Ep) -> Result<PathBuf> {
    let process: Option<String> =
        c.row("SELECT process FROM sessions WHERE id=?1", [ep.id], |r| {
            r.get(0)
        })?;
    if let Some(cwd) = process
        .and_then(|p| serde_json::from_str::<Value>(&p).ok())
        .and_then(|p| p.get("cwd").and_then(Value::as_str).map(PathBuf::from))
    {
        return Ok(cwd);
    }
    let root: String = c.row(
        "SELECT root FROM workspaces WHERE id=?1",
        [&ep.workspace],
        |r| r.get(0),
    )?;
    Ok(paths::tree_path(Path::new(&root), &ep.tree))
}

/// Opens a run of the shared ingest on a driven session at `at`. The session exists, so its
/// agent ID is not needed to create it.
pub(super) fn driven_run<'a>(c: &'a Connection, doc: &'a SpoolDoc, ep: Ep) -> Result<Run<'a>> {
    let actor = actor_static(&ep.actor);
    let run = ingest::begin(
        c,
        doc,
        Start {
            actor,
            session: "",
            cwd: PathBuf::from(&doc.cwd),
            existing: Some(ep),
            channel: None,
        },
    )?;
    Ok(Run {
        channel: Channel::Stream,
        ..run
    })
}

impl Journal {
    /// Creates a driven session before its agent can run a hook (section 7.7): origin and
    /// control `driven`, its process record, and the channel `driven`.
    pub fn driven_create(&mut self, new: &DrivenSession<'_>) -> ApiResult<i64> {
        self.transact(|c| {
            let place: Place = ingest::place(c, new.cwd, None)?;
            let ep = rows::create_ep(
                c,
                rows::NewEp {
                    workspace: &place.workspace,
                    actor: new.actor,
                    session: new.agent_session.unwrap_or(""),
                    title: new.title.clone(),
                    model: new.model.clone(),
                    tree: &place.tree,
                    branch: place.branch.clone(),
                    at: new.at,
                },
            )?;
            c.run(
                "UPDATE sessions SET origin='driven', control='driven', process=?2, run=?3,
                   state='running' WHERE id=?1",
                params![ep.id, serde_json::to_string(&new.process)?, new.run],
            )?;
            join(c, ep.id, "driven")?;
            Ok(ep.id)
        })
        .map_err(internal)
    }

    /// Stores a message LEMON sends to a session as the prompt that starts an episode (sections
    /// 3.1 and 7.1): `text` is the person's, `sent` what the agent gets. Returns the episode and
    /// the prompt event.
    pub fn driven_prompt(
        &mut self,
        session: i64,
        text: &str,
        sent: &str,
        via: &str,
        at: i64,
    ) -> ApiResult<(i64, i64)> {
        self.driven_prompt_by(session, text, sent, via, None, at)
    }

    /// `driven_prompt`, where `by` names who wrote the message when the person did not: `lemon`
    /// for a code Run's own retry (section 9.4), stored on the prompt event's detail.
    pub fn driven_prompt_by(
        &mut self,
        session: i64,
        text: &str,
        sent: &str,
        via: &str,
        by: Option<&str>,
        at: i64,
    ) -> ApiResult<(i64, i64)> {
        let before = rows::current_seq(self.db()).map_err(internal)?;
        let stored = self.transact(|c| {
            let ep = load_ep(c, session)?.ok_or_else(|| anyhow::anyhow!("no session"))?;
            let cwd = cwd_of(c, &ep)?;
            let doc = driven_doc(source_of(&ep.actor), at, &cwd);
            let mut run = driven_run(c, &doc, ep)?;
            run.prompt_by(text, Some(via), by)?;
            // A turn starts with the prompt: the session runs from now, so that saving it does not
            // end the episode the prompt just started (an idle session ends its running episode,
            // section 3.1). The process update of the turn follows and says the same.
            run.ep.touch(at, "running");
            let event = run.last.unwrap_or(0);
            run.finish()?;
            super::episodes::sent(c, session, &[text, sent], event)?;
            let episode: i64 = c.row("SELECT episode FROM events WHERE id=?1", [event], |r| {
                r.get(0)
            })?;
            Ok((episode, event))
        });
        let stored = stored.map_err(internal)?;
        // The tree is looked at before the agent's commands change it (section 4.8).
        self.queue_settled(before).map_err(internal)?;
        Ok(stored)
    }

    /// Stores words of the person that no agent got, in an episode of their own. Nothing happened in
    /// the session, so it keeps its state and its place in the list. Returns the prompt event, whose
    /// fate the session layer marks.
    pub(crate) fn undelivered_prompt(
        &mut self,
        session: i64,
        text: &str,
        at: i64,
    ) -> ApiResult<i64> {
        self.transact(|c| {
            let ep = load_ep(c, session)?.ok_or_else(|| anyhow::anyhow!("no session"))?;
            let before = (ep.state.clone(), ep.updated, ep.ended);
            let cwd = cwd_of(c, &ep)?;
            let doc = driven_doc(source_of(&ep.actor), at, &cwd);
            let mut run = driven_run(c, &doc, ep)?;
            run.prompt_by(text, Some("lemon"), None)?;
            let event = run.last.unwrap_or(0);
            (run.ep.state, run.ep.updated, run.ep.ended) = before;
            c.run(
                "UPDATE episodes SET state='interrupted', ended=?2
                 WHERE id=(SELECT episode FROM events WHERE id=?1)",
                params![event, at],
            )?;
            run.finish()?;
            Ok(event)
        })
        .map_err(internal)
    }

    /// Stores the facts of a driven stream (sections 3.3, 7.2 and 7.3).
    pub fn driven_facts(&mut self, session: i64, at: i64, facts: &[Fact]) -> ApiResult<()> {
        self.facts_of(session, &[(at, facts)], Channel::Stream)
    }

    /// Stores the facts of a transcript (section 11.1).
    pub fn transcript_facts(&mut self, session: i64, at: i64, facts: &[Fact]) -> ApiResult<()> {
        self.facts_of(session, &[(at, facts)], Channel::Transcript)
    }

    /// `transcript_facts` of several moments in one transaction, each at its own time: a message a
    /// moment after the prompt is of the turn the prompt starts, which a hook may have reported a few
    /// milliseconds later than the transcript.
    pub fn transcript_moments(
        &mut self,
        session: i64,
        moments: &[(i64, Vec<Fact>)],
    ) -> ApiResult<()> {
        let moments: Vec<(i64, &[Fact])> = moments
            .iter()
            .map(|(at, facts)| (*at, facts.as_slice()))
            .collect();
        self.facts_of(session, &moments, Channel::Transcript)
    }

    fn facts_of(
        &mut self,
        session: i64,
        moments: &[(i64, &[Fact])],
        channel: Channel,
    ) -> ApiResult<()> {
        if moments.iter().all(|(_, facts)| facts.is_empty()) {
            return Ok(());
        }
        let before = rows::current_seq(self.db()).map_err(internal)?;
        self.transact(|c| {
            for (at, facts) in moments {
                let Some(ep) = load_ep(c, session)? else {
                    return Ok(());
                };
                let cwd = cwd_of(c, &ep)?;
                let doc = driven_doc(source_of(&ep.actor), *at, &cwd);
                let mut run = driven_run(c, &doc, ep)?;
                run.channel = channel;
                for fact in *facts {
                    apply_fact(&mut run, fact)?;
                }
                run.finish()?;
            }
            Ok(())
        })
        .map_err(internal)?;
        // A command may have changed files without an edit report (section 4.8).
        self.queue_scans(before).map_err(internal)?;
        Ok(())
    }

    /// Writes the process of a driven session and the session state it implies, with the
    /// session event of its phase (section 7.1).
    pub fn driven_process(&mut self, session: i64, update: &ProcessUpdate) -> ApiResult<()> {
        self.transact(|c| {
            let Some(mut ep) = load_ep(c, session)? else {
                return Ok(());
            };
            if let Some(agent) = &update.agent_session
                && ep.session.is_empty()
            {
                c.run(
                    "UPDATE sessions SET agent_session=?2 WHERE id=?1",
                    params![session, agent],
                )?;
                ep.session.clone_from(agent);
            }
            if let Some(model) = &update.model {
                ep.model = Some(model.clone());
            }
            // The stored Tools choice stays: session.tools and approval.removeRule change it there,
            // and a driver writes the choice it started with (section 7.4).
            let stored: Option<String> =
                c.row("SELECT process FROM sessions WHERE id=?1", [session], |r| {
                    r.get(0)
                })?;
            let mut process = update.process.clone();
            if let Some(old) = stored.and_then(|text| serde_json::from_str::<Value>(&text).ok())
                && old["tools"].is_object()
                && process.is_object()
            {
                process["tools"] = old["tools"].clone();
            }
            c.run(
                "UPDATE sessions SET process=?2 WHERE id=?1",
                params![session, serde_json::to_string(&process)?],
            )?;
            // A turn that ended while a sub-agent works on leaves its episode open.
            let waits =
                update.episode_end == Some("done") && super::episodes::waits_for_agent(c, session)?;
            if let Some(state) = update.episode_end.filter(|_| !waits) {
                // The turn ended: its running episode is done, or interrupted. A thread that left
                // the daemon in its turn can go on elsewhere, and its rollout says how that ended.
                let cut = (state == "interrupted" && update.state == "ended").then_some(update.at);
                let seq = next_seq(c)?;
                c.run(
                    "UPDATE episodes SET state=?2, ended=?3, cut=?5, seq=?4
                     WHERE session=?1 AND state='running'",
                    params![session, state, update.at, seq, cut],
                )?;
            }
            // An interrupted turn may not have taken its prompt yet, and still reports it.
            if update.episode_end == Some("done") || update.state == "ended" {
                super::episodes::answered(c, session, update.at)?;
            }
            if let Some((phase, reason)) = &update.phase {
                let cwd = cwd_of(c, &ep)?;
                let doc = driven_doc(source_of(&ep.actor), update.at, &cwd);
                let mut run = driven_run(c, &doc, ep)?;
                let said = reason.as_deref().unwrap_or("");
                let text = match *phase {
                    "start" => Some("Session started".to_owned()),
                    "paused" => Some("Session paused".to_owned()),
                    "stop" => Some("Session stopping".to_owned()),
                    "interrupted" => Some("Session interrupted".to_owned()),
                    // As the transcript of a called conversation tells it (`agent_error`).
                    "failed" => Some(summary("Agent stopped: ", said)),
                    "end" => None,
                    _ => Some("Session resumed".to_owned()),
                };
                let phase = if *phase == "failed" { "stop" } else { phase };
                match text {
                    Some(text) => run
                        .emit(
                            "session",
                            text,
                            vec![],
                            json!({"kind":"session","phase":phase,"reason":reason}),
                        )
                        .map(|_| ())?,
                    None => {
                        let error = &process["error"];
                        let failed = process["state"] == "failed" && !error.is_null();
                        run.ended(reason.clone(), failed.then_some(error))?;
                    }
                }
                ep = run.ep.clone();
                drop(run);
            }
            ep.updated = ep.updated.max(update.at);
            ep.state = update.state.to_owned();
            ep.ended = (update.state == "ended").then_some(update.at);
            save_ep(c, &mut ep)?;
            Ok(())
        })
        .map_err(internal)
    }

    /// A session as section 22.2 returns it.
    pub fn session_view(&self, session: i64, now: i64) -> ApiResult<contract2::Session> {
        let ep = load_ep(self.db(), session)
            .map_err(internal)?
            .ok_or_else(|| {
                fail(
                    ErrorKind::NotFound,
                    "This conversation is not in the records.",
                )
            })?;
        session_record(self.db(), &ep, now).map_err(internal)
    }

    /// `session.show`: the session and its episodes, oldest first.
    pub fn session_show(&self, session: i64, now: i64) -> ApiResult<Value> {
        let record = self.session_view(session, now)?;
        let mut stmt = self
            .db()
            .prepare(&format!(
                "SELECT {EPISODE_COLUMNS} FROM episodes WHERE session=?1 ORDER BY started, id"
            ))
            .map_err(internal)?;
        let rows = stmt
            .query_map([session], episode_row)
            .map_err(internal)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(internal)?;
        let episodes: Vec<Value> = rows
            .into_iter()
            .map(|row| {
                let verification = rows::verification_of(&row.checks, row.last_edit);
                let mut episode = json!({
                    "id": row.id, "number": row.number, "workspace": row.workspace,
                    "session": row.session, "actor": row.actor, "title": row.title,
                    "instruction": row.instruction, "via": row.via, "state": row.state,
                    "started": row.started, "ended": row.ended,
                    "counts": {"edits": row.edits, "commands": row.commands, "failures": row.failures},
                    "verification": verification, "seq": row.seq,
                });
                if row.subagent {
                    episode["subagent"] = json!(true);
                }
                episode
            })
            .collect();
        Ok(json!({ "session": record, "episodes": episodes }))
    }

    /// `session.list`: newest first, at most 200.
    pub fn session_list(
        &self,
        workspace: Option<&str>,
        now: i64,
    ) -> ApiResult<Vec<contract2::Session>> {
        let eps = match workspace {
            Some(workspace) => rows::eps(
                self.db(),
                "WHERE workspace=?1 ORDER BY updated DESC, id DESC LIMIT 200",
                [workspace],
            ),
            None => rows::eps(self.db(), "ORDER BY updated DESC, id DESC LIMIT 200", []),
        }
        .map_err(internal)?;
        eps.iter()
            .map(|ep| session_record(self.db(), ep, now).map_err(internal))
            .collect()
    }

    /// What the session methods need to know about a session.
    pub fn session_brief(&self, session: i64) -> ApiResult<SessionBrief> {
        self.db()
            .row(
                "SELECT s.id, s.workspace, w.root, s.actor, s.agent_session, s.control, s.process,
                   s.state, s.tree, s.hooks_missing, s.updated,
                   (SELECT c.action FROM controls c WHERE c.session=s.id AND c.state='active'
                      AND c.action IN ('pause', 'stop') ORDER BY c.id DESC LIMIT 1)
                 FROM sessions s JOIN workspaces w ON w.id=s.workspace WHERE s.id=?1",
                [session],
                |r| {
                    let process: Option<String> = r.get(6)?;
                    let root = PathBuf::from(r.get::<_, String>(2)?);
                    let tree: String = r.get(8)?;
                    Ok(SessionBrief {
                        id: r.get(0)?,
                        workspace: r.get(1)?,
                        cwd: paths::tree_path(&root, &tree),
                        root,
                        actor: r.get(3)?,
                        agent_session: r.get(4)?,
                        control: r.get(5)?,
                        process: process.and_then(|p| serde_json::from_str(&p).ok()),
                        state: r.get(7)?,
                        hooked: super::checks::hooked(self.db(), session)?,
                        hooks_missing: r.get(9)?,
                        updated: r.get(10)?,
                        hold: r.get(11)?,
                    })
                },
            )
            .optional()
            .map_err(internal)?
            .ok_or_else(|| {
                fail(
                    ErrorKind::NotFound,
                    "This conversation is not in the records.",
                )
            })
    }

    /// Whether `cwd` is the folder of the workspace `root` or of one of its trees.
    pub fn tree_of(root: &Path, cwd: &Path) -> bool {
        let found = paths::resolve(cwd);
        let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
        canon(&found.root) == canon(root) && canon(&found.tree_abs) == canon(cwd)
    }

    /// A session LEMON observed becomes driven (Continue in LEMON, section 4.13).
    pub fn make_driven(&mut self, session: i64) -> ApiResult<()> {
        self.transact(|c| {
            c.run(
                "UPDATE sessions SET control='driven' WHERE id=?1",
                [session],
            )?;
            join(c, session, "driven")?;
            Ok(())
        })
        .map_err(internal)
    }

    /// A transcript says that the sub-agent `agent` made the call `call` (section 11.2).
    pub fn call_of_subagent(&mut self, session: i64, call: &str, agent: &str) -> ApiResult<()> {
        self.transact(|c| mark_call(c, session, call, agent))
            .map_err(internal)
    }

    /// Appends a `session` event without changing what the agent does (a control of an observed
    /// session, section 7.1). It is an event: the six hours of section 3.1 count from it.
    pub fn session_event(
        &mut self,
        session: i64,
        phase: &str,
        reason: Option<String>,
        at: i64,
    ) -> ApiResult<()> {
        self.transact(|c| {
            let Some(ep) = load_ep(c, session)? else {
                return Ok(());
            };
            let cwd = cwd_of(c, &ep)?;
            let doc = driven_doc(source_of(&ep.actor), at, &cwd);
            let mut run = driven_run(c, &doc, ep)?;
            run.ep.updated = run.ep.updated.max(at);
            let text = match phase {
                "paused" => "Session paused in LEMON",
                "stop" => "Session stopped in LEMON",
                _ => "Session resumed in LEMON",
            };
            run.emit(
                "session",
                text.to_owned(),
                vec![],
                json!({"kind":"session","phase":phase,"reason":reason}),
            )?;
            run.finish()?;
            Ok(())
        })
        .map_err(internal)
    }

    /// Stores an error the agent reported in place of a reply (section 11.2): the session stopped,
    /// for this reason. `key` is the line's own, so that a line read twice is one event. The line of
    /// a turn that LEMON led tells the error it stored then.
    pub fn agent_error(&mut self, session: i64, at: i64, key: &str, text: &str) -> ApiResult<()> {
        /// How far the line can be from the time at which LEMON heard of the error.
        const APART: i64 = 60_000;
        self.transact(|c| {
            let key = format!("error\n{key}");
            let (Some(ep), None) = (load_ep(c, session)?, call_event(c, session, &key, None)?)
            else {
                return Ok(());
            };
            let said = summary("Agent stopped: ", text);
            let known: Option<i64> = c
                .row(
                    "SELECT id FROM events e INDEXED BY events_time
                 WHERE session=?1 AND at BETWEEN ?2-?4 AND ?2+?4 AND kind='session' AND summary=?3
                   AND NOT EXISTS(SELECT 1 FROM calls WHERE session=?1 AND event=e.id)
                 ORDER BY abs(at-?2) LIMIT 1",
                    params![session, at, said, APART],
                    |r| r.get(0),
                )
                .optional()?;
            let cwd = cwd_of(c, &ep)?;
            let doc = driven_doc(source_of(&ep.actor), at, &cwd);
            let mut run = driven_run(c, &doc, ep)?;
            let event = match known {
                Some(event) => event,
                None => run.emit(
                    "session",
                    said,
                    vec![],
                    json!({"kind":"session","phase":"stop","reason":ingest::cut(text, 2000)}),
                )?,
            };
            c.run(
                "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                params![session, key, event],
            )?;
            run.finish()?;
            Ok(())
        })
        .map_err(internal)
    }

    /// The root of a workspace.
    pub fn workspace_root(&self, workspace: &str) -> ApiResult<PathBuf> {
        rows::workspace(self.db(), workspace)
            .map_err(internal)?
            .map(|w| PathBuf::from(w.root))
            .ok_or_else(|| fail(ErrorKind::NotFound, "This project is not in the records."))
    }

    /// At host start, every driven session whose process was alive becomes `interrupted` with a
    /// session event, and its pending approvals expire (section 7.8). Returns the sessions.
    pub fn recover_driven(&mut self, at: i64) -> ApiResult<Vec<i64>> {
        let alive = [
            "starting", "running", "waiting", "pausing", "paused", "idle", "stopping",
        ];
        let rows: Vec<(i64, String)> = {
            let mut stmt = self
                .db()
                .prepare("SELECT id, process FROM sessions WHERE control='driven' AND process IS NOT NULL")
                .map_err(internal)?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(internal)?
                .collect::<rusqlite::Result<_>>()
                .map_err(internal)?
        };
        let mut done = Vec::new();
        for (id, text) in rows {
            let Ok(mut process) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            let state = process.get("state").and_then(Value::as_str).unwrap_or("");
            if !alive.contains(&state) {
                continue;
            }
            process["state"] = json!("interrupted");
            process["ended"] = json!(at);
            process["pid"] = Value::Null;
            self.driven_process(
                id,
                &ProcessUpdate {
                    at,
                    process,
                    state: "ended",
                    phase: Some(("interrupted", Some("LEMON restarted".to_owned()))),
                    agent_session: None,
                    model: None,
                    episode_end: Some("interrupted"),
                },
            )?;
            self.transact(|c| {
                let pending: Vec<(String, Option<String>)> = {
                    let mut stmt = c.prepare_cached(
                        "SELECT id, call FROM approvals WHERE session=?1 AND state='pending'",
                    )?;
                    stmt.query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<rusqlite::Result<_>>()?
                };
                for (approval, call) in pending {
                    let seq = next_seq(c)?;
                    c.run(
                        "UPDATE approvals SET state='expired', decided=?2, seq=?3 WHERE id=?1",
                        params![approval, at, seq],
                    )?;
                    if let Some(call) = call {
                        super::summary::request_moved(c, id, &call)?;
                    }
                    c.run(
                        "UPDATE sessions SET seq=?2 WHERE id=?1",
                        params![id, next_seq(c)?],
                    )?;
                }
                Ok(())
            })
            .map_err(internal)?;
            done.push(id);
        }
        Ok(done)
    }

    /// The stored result of a command with this change ID: its method, params digest and result
    /// (`docs/protocol.md`).
    pub fn command_result(&self, change: &str) -> ApiResult<Option<(String, String, Value)>> {
        self.db()
            .query_row(
                "SELECT method, digest, result FROM commands WHERE change=?1",
                [change],
                |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?)),
            )
            .optional()
            .map_err(internal)
            .map(|row| row.map(|(m, d, r)| (m, d, serde_json::from_str(&r).unwrap_or(Value::Null))))
    }

    /// Stores the result of a command with its change ID.
    pub fn command_store(
        &mut self,
        change: &str,
        method: &str,
        digest: &str,
        result: &Value,
        at: i64,
    ) -> ApiResult<()> {
        self.db()
            .execute(
                "INSERT OR IGNORE INTO commands(change, method, digest, result, at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![change, method, digest, result.to_string(), at],
            )
            .map(|_| ())
            .map_err(internal)
    }
}

/// A turn Claude Code started itself with this text (section 9.2): the episode goes on, with a row
/// for each sub-agent that ended.
pub(super) fn notified(run: &mut Run<'_>, notification: &str) -> Result<()> {
    apply_fact(run, &Fact::Continued)?;
    for fact in crate::session::background::reports(notification) {
        apply_fact(run, &fact)?;
    }
    Ok(())
}

/// Applies one fact of a driven stream to its session (sections 3.3, 7.2 and 7.3).
pub(super) fn apply_fact(run: &mut Run<'_>, fact: &Fact) -> Result<()> {
    run.call = fact.call().map(str::to_owned);
    run.by_subagent = subagent_of(fact).is_some();
    if let (Some(call), Some(agent)) = (fact.call(), subagent_of(fact)) {
        // Another channel stored the call before.
        mark_call(run.c, run.ep.id, call, agent)?;
    }
    match fact {
        Fact::Started { model, .. } => {
            if let Some(model) = model {
                run.ep.model = Some(model.clone());
            }
        }
        Fact::Prompt { id, text } => {
            // Two readers of one item tell of one message, however far from its sending.
            let key = id.as_ref().map(|id| format!("prompt\n{id}"));
            if let Some(key) = &key
                && call_event(run.c, run.ep.id, key, None)?.is_some()
            {
                return Ok(());
            }
            let (at, channel) = (run.doc.at, run.channel);
            let known = super::episodes::known_prompt(run.c, run.ep.id, text, at, channel)?;
            if known.is_none() {
                run.call = None;
                run.prompt_via(text, None)?;
                // A prompt the stream reports starts a turn the same way.
                if run.ep.state == "idle" && !run.is_over() {
                    run.ep.touch(run.doc.at, "running");
                }
            }
            if let (Some(key), Some(event)) = (key, known.or(run.last)) {
                run.c.run(
                    "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                    params![run.ep.id, key, event],
                )?;
            }
        }
        Fact::Message {
            id,
            text,
            phase,
            subagent,
        } => {
            let key = id.as_ref().map(|id| format!("message\n{id}"));
            if let Some(key) = &key
                && call_event(run.c, run.ep.id, key, None)?.is_some()
            {
                return Ok(());
            }
            // A Cursor transcript text whose reply a hook of the same turn reported (section
            // 3.3): no message ID is shared, so the text is the key.
            if run.actor == "cursor"
                && let (Some(id), Some(key)) = (id, &key)
                && id.starts_with("cursor-")
                && super::cursor::join_hook_reply(run.c, run.ep.id, run.doc.at, key, text)?
            {
                return Ok(());
            }
            // The `Stop` hook of the turn can be read before the line of the stream: its reply, which
            // names no ID, is this message (section 3.3). A stream calls every text a commentary until
            // its turn is over; in a transcript a tool call follows such a text, so it is no reply.
            if run.actor != "cursor"
                && subagent.is_none()
                && (run.channel == Channel::Stream || *phase != Some("commentary"))
                && let Some(key) = &key
                && super::episodes::take_stopped_reply(run.c, run.ep.id, run.doc.at, key, text)?
            {
                return Ok(());
            }
            run.call = None;
            match subagent {
                Some(agent) => run.subagent_message(text, agent)?,
                None => run.message_phase(text, *phase)?,
            }
            if let (Some(key), Some(event)) = (key, run.last) {
                run.c.run(
                    "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                    params![run.ep.id, key, event],
                )?;
            }
        }
        Fact::Final { text } | Fact::Interim { text } => {
            let interim = matches!(fact, Fact::Interim { .. });
            let phase = if interim { "commentary" } else { "final" };
            run.call = None;
            // The turn's message with this text: a hook's reply that the text joined is older
            // than the texts the transcript stored after it.
            // A Cursor transcript names it when a newer turn may run already.
            let found = if run.actor == "cursor" {
                super::cursor::turn_message(run.c, run.ep.id, run.doc.at, text)?
            } else {
                super::episodes::turn_message_with(run.c, run.ep.id, text)?
            };
            match found {
                Some((event, detail)) => {
                    super::episodes::turn_ended_with(run.c, event, detail, phase, interim)?;
                }
                _ if interim => run.interim_message(text)?,
                _ => run.message_phase(text, Some(phase))?,
            }
        }
        Fact::Command {
            call,
            command,
            shell,
            subagent,
        } => {
            if call_event(run.c, run.ep.id, call, None)?.is_some() {
                return Ok(());
            }
            run.ep.counts.commands += 1;
            let mut detail = json!({"kind":"command","command":command,"exitCode":null,"failed":false,"check":false,"output":"","durationMs":null,"declined":false});
            if let Some(shell) = shell {
                detail["shell"] = json!(shell);
            }
            if let Some(agent) = subagent {
                detail["subagent"] = json!(agent);
            }
            let event = run.emit(
                "command",
                command_line(command, None, false, false),
                vec![],
                detail,
            )?;
            // Its end is still to come: the check and the note wait for it, and the scan of
            // section 4.8 takes it as running from its `at` until then.
            begin_call(run.c, run.ep.id, event)?;
            run.c.run(
                "INSERT OR IGNORE INTO command_ends(event, at) VALUES (?1, NULL)",
                [event],
            )?;
            refused_before(run, call, event)?;
            run.running();
        }
        Fact::CommandEnd {
            call,
            exit,
            failed,
            output,
            duration,
            declined,
        } => {
            let outcome = Outcome {
                exit: *exit,
                failed: *failed,
                output: output.clone(),
                duration: *duration,
            };
            let by = refusal(run, call);
            if let Some(event) = call_event(run.c, run.ep.id, call, None)? {
                complete_command(run, event, &outcome, *declined, by.as_deref())?;
            }
        }
        Fact::Read {
            call,
            name,
            path,
            pattern,
            subagent,
        } => {
            if call_event(run.c, run.ep.id, call, None)?.is_some() {
                return Ok(());
            }
            let (verb, pattern) = match (name.as_str(), pattern) {
                ("Read", _) => ("Read", None),
                (other, p) => (other, p.as_deref()),
            };
            run.read(verb, path.as_deref(), pattern, false)?;
            if let Some(event) = run.last {
                begin_call(run.c, run.ep.id, event)?;
                refused_before(run, call, event)?;
                if let Some(agent) = subagent {
                    mark_subagent(run.c, event, agent)?;
                }
            }
        }
        Fact::EditBaseline { call, file } => {
            // The word of a tool's answer, not a capture: a path LEMON never stored was there when
            // HEAD holds it or its file is older. What the edit then finds, HEAD's text or nothing
            // anybody knows, is for `ingest::first_baseline`.
            if run.channel == Channel::Transcript
                && file.missing()
                && ingest::stood_before(run, &file.path)?
            {
                return Ok(());
            }
            ingest::baseline_file(
                run.c,
                &run.place,
                Some(&run.ep),
                run.doc.at,
                Some(call),
                file,
            )?;
        }
        Fact::Edit {
            call,
            name,
            path,
            file,
            subagent,
        } => {
            let captured = file
                .clone()
                .unwrap_or_else(|| super::record::capture(Path::new(path)));
            run.in_tree_of(&captured.path, |run| {
                edit_file(run, call, name, &captured, subagent.as_deref())
            })?;
            run.running();
        }
        Fact::Tool {
            call,
            name,
            input,
            subagent,
        } => {
            if call_event(run.c, run.ep.id, call, None)?.is_some() {
                return Ok(());
            }
            let mut payload = json!({"tool_name": name, "tool_input": input});
            super::spool::trim_payload(&mut payload);
            let input = payload["tool_input"].take();
            let event = run.tool_event(name, input, false, summary("Used ", name))?;
            begin_call(run.c, run.ep.id, event)?;
            refused_before(run, call, event)?;
            if let Some(agent) = subagent {
                mark_subagent(run.c, event, agent)?;
            }
            run.running();
        }
        Fact::Waited { call, ms } => {
            if let Some(event) = call_event(run.c, run.ep.id, call, None)?
                && let Some((_, mut detail)) = detail_of(run.c, event)?
                && detail.get("waitedMs").is_none()
            {
                detail["waitedMs"] = json!(ms);
                rewrite(run.c, event, &detail, None)?;
            }
        }
        Fact::Unanswered { call } => {
            if let Some(event) = call_event(run.c, run.ep.id, call, None)? {
                mark_unanswered(run, event)?;
            }
        }
        Fact::ToolEnd {
            call,
            failed,
            declined,
        } => {
            let by = refusal(run, call);
            if let Some(event) = call_event(run.c, run.ep.id, call, None)? {
                complete_tool(run, event, *failed, *declined, by.as_deref())?;
            }
        }
        Fact::Refused { call, source } => {
            run.refused = Some((call.clone(), source.clone()));
        }
        Fact::Subagent {
            call,
            phase,
            agent,
            description,
            kind,
            status,
        } => {
            let agent = &name_subagent(run.c, run.ep.id, call, agent)?;
            let key = format!("{call}#{phase}");
            if call_event(run.c, run.ep.id, &key, None)?.is_some() {
                return Ok(());
            }
            // A hook told the call already, as the use of a tool.
            if *phase == "start" && call_event(run.c, run.ep.id, call, None)?.is_some() {
                return Ok(());
            }
            run.call = Some(key);
            let said = match (*phase, status.as_deref()) {
                ("start", _) => "Started a subagent: ".to_owned(),
                (_, None) => "Finished a subagent: ".to_owned(),
                (_, Some("failed")) => "A subagent failed: ".to_owned(),
                (_, Some("killed" | "stopped")) => "A subagent was stopped: ".to_owned(),
                (_, Some(other)) => format!("A subagent ended ({other}): "),
            };
            let mut detail = json!({"kind":"subagent","phase":phase,"agent":agent,"description":description,"type":kind});
            if let Some(status) = status {
                detail["status"] = json!(status);
            }
            run.emit("subagent", summary(&said, description), vec![], detail)?;
        }
        Fact::Model { from, to, reason } => {
            run.call = None;
            // The calls so far are of the model it had.
            if let (None, Some(from)) = (&run.ep.model, from) {
                crate::usage::store::name_calls(run.c, run.ep.id, from)?;
            }
            run.ep.model = Some(to.clone());
            run.emit(
                "model",
                summary("Model: ", to),
                vec![],
                json!({"kind":"model","from":from,"to":to,"reason":reason}),
            )?;
        }
        Fact::Continued => run.goes_on()?,
        // Usage is the business of section 17; a context note has no event kind of its own.
        Fact::Usage { .. } | Fact::Note { .. } => {}
    }
    Ok(())
}
