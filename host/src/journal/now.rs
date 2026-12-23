//! The Now strip of a session (docs/extension.md section 6.4).
use super::{
    episodes::OWN,
    model::contract2::Session,
    rows::{EVENT_COLUMNS, EventRow, event_row},
};
use crate::changes::{data::joined, detail::patch_of};
use crate::steps::plan;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::collections::HashSet;

const RECENT: i64 = 10_000;

macro_rules! coded {
    ($code:expr, $args:expr, $text:expr $(,)?) => {
        json!({ "code": $code, "args": $args, "text": $text })
    };
}

#[derive(Default)]
struct Evidence {
    approval: Option<(String, i64, String, Value)>,
    question: Option<(String, i64)>,
    why: Option<Value>,
    prompt: Option<EventRow>,
    file: Option<EventRow>,
    /// The plan step in progress, when the newest episode set it: its place from 1 and its text.
    step: Option<(usize, String)>,
    /// The newest command of the newest episode whose end nobody reported yet, since when, and
    /// whether a sub-agent runs it.
    command: Option<(String, i64, bool)>,
    /// The events of all such commands, newest first.
    runs: Vec<i64>,
    newest: Option<EventRow>,
    message: Option<EventRow>,
    /// A sub-agent works on in the background after the newest turn ended.
    waits_for_agent: bool,
    /// When the person reverted the session or its newest episode, after its newest event.
    reverted: Option<i64>,
}

fn text<'a>(object: &'a Value, name: &str) -> Option<&'a str> {
    object
        .get(name)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

/// The first step in progress of the session's plan among those a plan step or an item update of
/// `episode`, the newest one, names. The plan is the session's: an agent that told it once and never
/// came back to it leaves a step open, which says nothing of what a later instruction has it do, nor
/// of what it does after its own `done` step. In a plan it has moved nothing in yet, that step
/// speaks only until the agent says something newer.
fn plan_step(
    c: &Connection,
    session: &Session,
    episode: Option<i64>,
) -> rusqlite::Result<Option<(usize, String)>> {
    let open: Vec<(usize, &str)> = session
        .plan
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, item)| item["status"] == "in_progress")
        .filter_map(|(index, item)| Some((index + 1, text(item, "text")?)))
        .collect();
    if session.state != "running" || open.is_empty() {
        return Ok(None);
    }
    let mut stmt = c.prepare_cached(
        "SELECT items, kind FROM steps WHERE session=?1 AND episode IS ?2
           AND (items<>'[]' OR kind='done' OR provenance='claim') ORDER BY at, id",
    )?;
    let mut set: HashSet<String> = HashSet::new();
    let mut left = false;
    // Whether the agent keeps the plan up to date, as the step of an edit reads it (`itemOf` in
    // extension/src/shared/editStep.ts), and whether it said something newer than the plan.
    let moved = |item: &Value| matches!(text(item, "status"), Some("completed" | "blocked"));
    let mut kept = session.plan.as_array().into_iter().flatten().any(moved);
    let mut spoke = false;
    let mut rows = stmt.query(rusqlite::params![session.id, episode])?;
    while let Some(row) = rows.next()? {
        let items = plan::items_of(&row.get::<_, String>(0)?);
        let kind: String = row.get(1)?;
        // As the window's plan panel reads it (`planLeft` in extension/webview/steps/StepList.tsx).
        left = kind == "done" || (left && items.is_empty());
        spoke = items.is_empty();
        kept |= !items.is_empty() && kind != "plan";
        set.extend(items.iter().map(|item| plan::key(&item.text)));
    }
    if left || (spoke && !kept) {
        return Ok(None);
    }
    Ok(open
        .into_iter()
        .find(|(_, text)| set.contains(&plan::key(text)))
        .map(|(step, text)| (step, text.to_owned())))
}

fn read_evidence(c: &Connection, session: &Session) -> rusqlite::Result<Evidence> {
    let id = session.id;
    let approval = c
        .query_row(
            "SELECT id, requested, kind, detail FROM approvals
         WHERE session=?1 AND state='pending' ORDER BY requested, id LIMIT 1",
            [id],
            |row| {
                let detail: String = row.get(3)?;
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    serde_json::from_str(&detail).unwrap_or(Value::Null),
                ))
            },
        )
        .optional()?;
    let question = c.query_row(
        "SELECT question, asked FROM questions WHERE session=?1 AND state='pending' ORDER BY asked, id LIMIT 1",
        [id], |row| Ok((row.get(0)?, row.get(1)?))
    ).optional()?;
    let episode: Option<i64> = c
        .query_row(
            "SELECT id FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    let why = if let Some(episode) = episode {
        c.query_row(
            // That no check ran is no reason, and the timeline says it (section 6.4).
            "SELECT id, text, text_code, provenance FROM steps WHERE episode=?1
             AND kind IN ('plan', 'next', 'decision', 'hypothesis', 'cause')
             AND source<>'rule:unverified'
             ORDER BY at DESC, id DESC LIMIT 1",
            [episode],
            |row| {
                let id: i64 = row.get(0)?;
                let raw: String = row.get(1)?;
                let code: Option<String> = row.get(2)?;
                let coded = code
                    .and_then(|value| serde_json::from_str(&value).ok())
                    .unwrap_or_else(|| json!({ "code": "", "args": {}, "text": raw }));
                let provenance: String = row.get(3)?;
                Ok(json!({ "text": coded, "provenance": provenance, "step": id }))
            },
        )
        .optional()?
    } else {
        None
    };
    let step = plan_step(c, session, episode)?;
    // What a sub-agent says or thinks is nothing the session itself does.
    let newest = latest_event(
        c,
        id,
        &format!("(kind NOT IN ('message', 'telemetry') OR {OWN})"),
    )?;
    let prompt = latest(c, "events_prompts", "session=?1", id, "kind='prompt'")?
        .filter(|e| e.episode == episode);
    // A read that waits for its approval, or was refused, read nothing.
    let file = latest_event(
        c,
        id,
        "(kind='edit' OR kind='read' AND json_extract(detail, '$.notRead') IS NULL)",
    )?;
    let said = format!("kind='message' AND {OWN}");
    let message = match episode {
        Some(episode) => latest(c, "events_placed", "episode=?1", episode, &said)?,
        None => latest_event(c, id, &format!("episode IS NULL AND {said}"))?,
    };
    let running: Vec<(i64, String, i64, bool)> = c
        .prepare_cached(
            "SELECT id, COALESCE(json_extract(detail, '$.command'), ''), at,
               json_extract(detail, '$.subagent') IS NOT NULL FROM events
             WHERE session=?1 AND episode IS ?2 AND kind='command' AND EXISTS(
               SELECT 1 FROM calls WHERE session=?1 AND call='pending'||char(10)||events.id)
             ORDER BY id DESC",
        )?
        .query_map(rusqlite::params![id, episode], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let runs = running.iter().map(|(event, ..)| *event).collect();
    let command = running
        .into_iter()
        .next()
        .map(|(_, command, at, subagent)| (command, at, subagent))
        .filter(|(command, ..)| !command.is_empty());
    let waits_for_agent = super::episodes::waits_for_agent(c, id)?
        && !(session.state == "running" && goes_on(c, session, message.as_ref())?);
    let reverted = reverted_at(c, id, episode, newest.as_ref().map_or(i64::MIN, |e| e.at))?;
    Ok(Evidence {
        approval,
        question,
        why,
        prompt,
        file,
        step,
        command,
        runs,
        newest,
        message,
        waits_for_agent,
        reverted,
    })
}

/// Whether a session that runs is past `last`, its last words before it waited for a sub-agent:
/// Claude Code started the next turn itself. The row of the sub-agent's end tells that, but one that
/// was sent on after it gets no second one (section 9.2). Then the session did something of its own
/// since, or runs from a time at which nothing is stored.
fn goes_on(c: &Connection, session: &Session, last: Option<&EventRow>) -> rusqlite::Result<bool> {
    let said = last.map_or(i64::MIN, |last| last.at);
    if latest_event(c, session.id, OWN)?.is_some_and(|own| own.at > said) {
        return Ok(true);
    }
    // The row stored last may be of an earlier time.
    Ok(latest_event(c, session.id, "1")?
        .is_some_and(|newest| newest.at.max(said) < session.updated))
}

/// The time of the newest revert, at or after `after`, whose target is the whole session `id` or
/// its newest episode (section 6.3: the row reads `Reverted by you`).
fn reverted_at(
    c: &Connection,
    id: i64,
    episode: Option<i64>,
    after: i64,
) -> rusqlite::Result<Option<i64>> {
    let mut stmt =
        c.prepare_cached("SELECT target, at FROM reverts WHERE at>=?1 ORDER BY at DESC, seq DESC")?;
    let rows = stmt.query_map([after], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (target, at) = row?;
        let target: Value = serde_json::from_str(&target).unwrap_or(Value::Null);
        let hit = match target["kind"].as_str() {
            Some("session") => target["session"].as_i64() == Some(id),
            Some("episode") => episode.is_some() && target["episode"].as_i64() == episode,
            _ => false,
        };
        if hit {
            return Ok(Some(at));
        }
    }
    Ok(None)
}

/// The newest event of session `id` that `filter` lets through.
fn latest_event(c: &Connection, id: i64, filter: &str) -> rusqlite::Result<Option<EventRow>> {
    latest(c, "events_time", "session=?1", id, filter)
}

/// The newest event of `place` by its own time, in the order of `index`. Its `seq` says when it
/// changed last, which a report that comes late does to an old event as well: the phase of the reply
/// before, the end of a command.
fn latest(
    c: &Connection,
    index: &str,
    place: &str,
    id: i64,
    filter: &str,
) -> rusqlite::Result<Option<EventRow>> {
    c.prepare_cached(&format!(
        "SELECT {EVENT_COLUMNS} FROM events INDEXED BY {index} WHERE {place} AND {filter}
         ORDER BY at DESC, id DESC LIMIT 1"
    ))?
    .query_row([id], event_row)
    .optional()
}

fn waiting(approval: &(String, i64, String, Value)) -> Value {
    let (_, _, kind, detail) = approval;
    if kind == "edit"
        && let Some(files) = detail.get("files").and_then(Value::as_array)
    {
        let count = files.len();
        return coded!(
            "now.approvalEdit",
            json!({ "count": count }),
            format!(
                "Waiting for approval to edit {count} {}",
                if count == 1 { "file" } else { "files" }
            ),
        );
    }
    if let Some(command) = text(detail, "command") {
        return coded!(
            "now.approvalRun",
            json!({ "command": command }),
            format!("Waiting for approval to run {command}"),
        );
    }
    coded!("now.approval", json!({}), "Waiting for approval")
}

/// WHERE: the file `event` edited or read, of an edit also the first import it added and the lines
/// it changed (`lines`, for the map). Both come from the diff the session window shows
/// (`changes::detail::patch_of`); an imported edit holds a patch instead, which names no lines.
fn place(c: &Connection, event: &EventRow) -> Option<Value> {
    let path = file_of(event)?;
    // One whose transcript came before the hook with its text has both: the version counts.
    let stored = text(&event.detail, "patch").filter(|_| event.detail["version"].is_null());
    let diff = match stored {
        Some(_) => None,
        // An error here is one the read of the session meets as well: the file alone then.
        None => patch_of(c, &event.workspace, event.id, &event.detail).unwrap_or_default(),
    };
    let patch = stored.or(diff.as_ref().map(|patch| &*patch.text));
    let mut place = json!({ "path": path, "adds": patch.and_then(|p| added_import(event, p)) });
    if let Some(tree) = tree_of(event) {
        place["tree"] = json!(tree);
    }
    if let Some((from, to)) = diff.and_then(|patch| patch.span) {
        place["lines"] = json!([from, to]);
    }
    Some(place)
}

/// The file or package of the first import the edit `event` added, by its `patch`.
fn added_import(event: &EventRow, patch: &str) -> Option<String> {
    // A line that only moved was in the file before.
    let gone: HashSet<&str> = patch
        .lines()
        .filter_map(|line| line.strip_prefix('-').map(str::trim))
        .collect();
    patch
        .lines()
        .filter_map(|line| line.strip_prefix('+'))
        .filter(|line| !gone.contains(line.trim()))
        .find_map(|line| {
            let line = line.trim_start();
            let specifier = if let Some((_, value)) = line.rsplit_once(" from ") {
                value
            } else if let Some(value) = line.strip_prefix("import ") {
                value
            } else if let Some((_, value)) = line.split_once("require(") {
                value
            } else {
                return None;
            };
            let quote = specifier.chars().next()?;
            if quote != '\'' && quote != '"' {
                return None;
            }
            let path = specifier[1..].split(quote).next()?;
            if !path.starts_with('.') {
                return Some(path.to_owned());
            }
            let file = text(&event.detail, "path")?;
            let parent = file.rsplit_once('/').map_or("", |(parent, _)| parent);
            let mut parts: Vec<&str> = parent.split('/').filter(|part| !part.is_empty()).collect();
            for part in path.split('/') {
                match part {
                    "" | "." => {}
                    ".." => {
                        parts.pop()?;
                    }
                    name => parts.push(name),
                }
            }
            Some(parts.join("/"))
        })
}

fn file_of(event: &EventRow) -> Option<&str> {
    text(&event.detail, "path").or_else(|| event.files.first().map(String::as_str))
}

/// The tree of an edit's file when it is not the session's own (section 3.3), "" for the main
/// checkout.
fn tree_of(event: &EventRow) -> Option<&str> {
    event.detail.get("tree").and_then(Value::as_str)
}

/// What the session does now, or a sub-agent of it: then the line says so, as its row does.
fn does(subagent: bool, [own, subagents]: [&str; 2], args: &Value, words: String) -> Value {
    if subagent {
        coded!(subagents, args, format!("Sub-agent: {words}"))
    } else {
        coded!(own, args, words)
    }
}

/// The turn ended while a sub-agent works on in the background (section 9.2).
fn background() -> Value {
    coded!(
        "now.background",
        json!({}),
        "Waiting for a sub-agent in the background",
    )
}

fn activity(session: &Session, evidence: &Evidence, now: i64) -> (&'static str, i64, Value) {
    if let Some(approval) = &evidence.approval {
        return ("approval", approval.1, waiting(approval));
    }
    if let Some((question, at)) = &evidence.question {
        return (
            "question",
            *at,
            coded!(
                "now.question",
                json!({ "text": question }),
                format!("Waiting for your answer: {question}"),
            ),
        );
    }
    let updated = session.updated;
    let saved = session.now.as_ref();
    let saved_activity = saved.and_then(|value| text(value, "activity"));
    let since = saved
        .and_then(|value| value["since"].as_i64())
        .unwrap_or(updated);
    if session.state == "running" {
        if let Some((step, label)) = &evidence.step {
            let total = session.plan.as_array().map_or(0, Vec::len);
            return (
                "step",
                updated,
                coded!(
                    "now.step",
                    json!({ "step": step, "total": total, "text": label }),
                    format!("Step {step} of {total}: {label}"),
                ),
            );
        }
        if let Some((command, since, subagent)) = &evidence.command {
            let seconds = (now.saturating_sub(*since) / 1000).max(0);
            let doing = does(
                *subagent,
                ["now.command", "now.subagentCommand"],
                &json!({ "command": command, "seconds": seconds }),
                format!("Running {command} for {seconds} s"),
            );
            return ("command", *since, doing);
        }
        if let Some(event) = &evidence.file
            && now.saturating_sub(event.at) <= RECENT
            && let Some(path) = file_of(event)
        {
            let subagent = text(&event.detail, "subagent").is_some();
            return if event.kind == "edit" {
                let path = joined(tree_of(event).unwrap_or_default(), path);
                let doing = does(
                    subagent,
                    ["now.edit", "now.subagentEdit"],
                    &json!({ "path": path }),
                    format!("Editing {path}"),
                );
                ("edit", event.at, doing)
            } else {
                let doing = does(
                    subagent,
                    ["now.read", "now.subagentRead"],
                    &json!({ "path": path }),
                    format!("Reading {path}"),
                );
                ("read", event.at, doing)
            };
        }
        if let Some(value) = saved.filter(|_| saved_activity == Some("writing"))
            && let Some(written) = value["text"]["args"]["text"].as_str()
        {
            let tail = written
                .chars()
                .rev()
                .take(120)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<String>();
            return (
                "writing",
                since,
                coded!(
                    "now.writing",
                    json!({ "text": tail }),
                    format!("Writing: {tail}"),
                ),
            );
        }
        // Nobody told that the turn ended, or its sub-agent did something since.
        if evidence.waits_for_agent {
            return ("idle", updated, background());
        }
        return (
            "thinking",
            evidence.newest.as_ref().map_or(updated, |event| event.at),
            coded!("now.thinking", json!({}), "Thinking"),
        );
    }
    if let Some(at) = evidence.reverted
        && matches!(session.state, "idle" | "ended")
    {
        let kind = if session.state == "idle" {
            "idle"
        } else {
            "ended"
        };
        return (
            kind,
            at,
            coded!("now.reverted", json!({}), "Reverted by you"),
        );
    }
    match session.state {
        "idle" if evidence.waits_for_agent => ("idle", updated, background()),
        "idle" => {
            let final_text = evidence
                .message
                .as_ref()
                .filter(|event| event.detail["phase"] != "commentary")
                .and_then(|event| text(&event.detail, "text"))
                .and_then(crate::steps::classify::first_line);
            if let Some(final_text) = final_text {
                (
                    "idle",
                    updated,
                    coded!(
                        "now.done",
                        json!({ "text": final_text }),
                        format!("Done: {final_text}"),
                    ),
                )
            } else {
                ("idle", updated, coded!("now.idle", json!({}), "Idle"))
            }
        }
        "paused" => (
            "paused",
            updated,
            coded!("now.paused", json!({}), "Paused by you"),
        ),
        _ => (
            "ended",
            session.ended.unwrap_or(updated),
            coded!("now.ended", json!({}), "Ended"),
        ),
    }
}

/// The provenance of the DOING line (sections 6.4 and 9.1): the agent's own words are its claim
/// (the plan step it says it is on, the text it is writing, the first line of its final message);
/// that it is thinking, read from nothing else happening, is LEMON's inference; everything else
/// is what LEMON saw (a request waiting, a command, an edit or read, a turn that ended without a
/// message, a pause, a revert, the end of the session at its time).
fn provenance(kind: &str, doing: &Value) -> &'static str {
    match kind {
        "step" | "writing" => "claim",
        "idle" if doing["code"] == "now.done" => "claim",
        "thinking" => "inference",
        _ => "fact",
    }
}

impl super::Journal {
    /// Whether the session waits for a sub-agent in the background, as DOING says it (section 9.2).
    pub(crate) fn waits_for_agent(&self, session: i64) -> rusqlite::Result<bool> {
        super::episodes::waits_for_agent(self.db(), session)
    }
}

/// Assemble the current projection from the same read transaction as its Session record.
pub(super) fn for_session(c: &Connection, session: &Session, now: i64) -> rusqlite::Result<Value> {
    let evidence = read_evidence(c, session)?;
    let (kind, since, doing) = activity(session, &evidence, now);
    // The agent that started a sub-agent wrote its prompt, not the person (section 3.1).
    let subagent = c
        .query_row(
            "SELECT subagent FROM sessions WHERE id=?1",
            [session.id],
            |r| r.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or_default();
    let why = evidence.why.or_else(|| {
        let prompt = text(&evidence.prompt.as_ref()?.detail, "text")?;
        let args = json!({ "text": prompt });
        let said = if subagent {
            let text = format!("Prompt to the sub-agent: “{prompt}”");
            coded!("now.subagentPrompt", args, text)
        } else {
            coded!("now.prompt", args, format!("Your prompt: “{prompt}”"))
        };
        Some(json!({ "text": said, "provenance": "fact", "step": null }))
    });
    let where_now = evidence.file.as_ref().and_then(|event| place(c, event));
    let command = if kind == "command" {
        evidence.command.as_ref().map(|(command, ..)| command)
    } else {
        None
    };
    Ok(
        json!({ "activity": kind, "provenance": provenance(kind, &doing), "text": doing, "since": since, "path": where_now.as_ref().and_then(|value| text(value, "path")),
        "command": command, "runs": evidence.runs, "approval": evidence.approval.as_ref().map(|value| &value.0), "why": why, "where": where_now }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::{
        model::{Verification, contract2::SessionCounts},
        schema,
    };
    use rusqlite::params;

    fn session() -> Session {
        Session {
            id: 10,
            number: None,
            workspace: "expense-cli".into(),
            actor: "claude-code".into(),
            tool: "claude-code".into(),
            agent_session: None,
            title: "Monthly budget".into(),
            model: None,
            tree: String::new(),
            branch: None,
            state: "running",
            started: 1,
            updated: 5000,
            ended: None,
            counts: SessionCounts {
                episodes: 1,
                prompts: 1,
                edits: 1,
                commands: 1,
                failures: 0,
            },
            verification: Verification {
                state: "none",
                checks: vec![],
            },
            origin: "hook".into(),
            control: None,
            process: None,
            run: None,
            usage: None,
            plan: json!([]),
            now: None,
            risk: 0,
            risks: None,
            hooks_missing: false,
            hooked: true,
            unread: None,
            episodes: vec![],
            host: "local".into(),
            seq: 8,
        }
    }

    /// The row of `session()`, for what looks the workspace of a session up.
    fn stored(c: &Connection) {
        c.execute(
            "INSERT INTO sessions(id,workspace,actor,tool,number,title,title_set,tree,state,started,
               updated,prompts,edits,commands,failures,checks,last_edit,origin,day,seq)
             VALUES (10,'expense-cli','claude-code','claude-code',1,'Monthly budget',0,'','running',1,
               1,0,0,0,0,'[]',0,'hook',1,1)",
            [],
        )
        .unwrap();
    }

    fn event(c: &Connection, id: i64, at: i64, kind: &str, detail: Value) {
        c.execute(
            "INSERT INTO events(id,seq,workspace,session,at,actor,kind,summary,files,detail)
             VALUES (?1,?1,'expense-cli',10,?2,'claude-code',?3,?3,'[]',?4)",
            params![id, at, kind, detail.to_string()],
        )
        .unwrap();
    }

    /// A plan step or an item update of `episode` with these items.
    fn step(c: &Connection, id: i64, episode: Option<i64>, kind: &str, items: &Value) {
        c.execute(
            "INSERT INTO steps(id,workspace,session,episode,at,kind,text,provenance,source,kind_by,
               items,seq) VALUES (?1,'expense-cli',10,?2,?1,?3,'x','claim','report_step','agent',?4,?1)",
            params![id, episode, kind, items.to_string()],
        )
        .unwrap();
    }

    /// A step of the plan speaks for DOING while the newest instruction works on it: an agent that
    /// told its plan once and never came back to it left the step open for the rest of the session.
    #[test]
    fn a_plan_step_of_an_earlier_instruction_does_not_speak_for_the_newest_one() {
        let c = schema::memory().unwrap();
        for id in [1, 2] {
            c.execute(
                "INSERT INTO episodes(id,number,workspace,session,actor,title,state,started,edits,
                   commands,failures,checks,last_edit,seq)
                 VALUES (?1,?1,'expense-cli',10,'claude-code','x','running',?1*1000,0,0,0,'[]',0,?1)",
                [id],
            )
            .unwrap();
        }
        let mut session = session();
        let first = json!([
            { "status": "in_progress", "text": "Run the failing test", "source": "report_step" },
            { "status": "pending", "text": "Fix it", "source": "report_step" },
        ]);
        session.plan = first.clone();
        step(&c, 1, Some(1), "plan", &first);
        event(
            &c,
            20,
            5000,
            "command",
            json!({ "command": "node wait.js" }),
        );
        c.execute("UPDATE events SET episode=2", []).unwrap();
        let said = |session: &Session| {
            let now = for_session(&c, session, 7000).unwrap();
            (
                now["activity"].as_str().unwrap().to_owned(),
                now["text"]["text"].as_str().unwrap().to_owned(),
            )
        };
        // Nothing of the newest instruction runs: it thinks, whatever the old plan says.
        assert_eq!(said(&session), ("thinking".into(), "Thinking".into()));
        c.execute(
            "INSERT INTO calls(session, call, event) VALUES (10, 'pending'||char(10)||20, 20)",
            [],
        )
        .unwrap();
        assert_eq!(
            said(&session),
            ("command".into(), "Running node wait.js for 2 s".into())
        );
        // The newest one finishes the old step: the step it did not touch still says nothing.
        session.plan = json!([
            { "status": "completed", "text": "Run the failing test", "source": "report_step" },
            { "status": "in_progress", "text": "Fix it", "source": "report_step" },
        ]);
        let update = json!([{ "status": "completed", "text": "run the  failing test" }]);
        step(&c, 2, Some(2), "progress", &update);
        assert_eq!(said(&session).0, "command");
        // It takes the next step up: that one is what it does now, before the command it runs.
        let update = json!([{ "status": "in_progress", "text": "fix it" }]);
        step(&c, 3, Some(2), "progress", &update);
        assert_eq!(
            said(&session),
            ("step".into(), "Step 2 of 2: Fix it".into())
        );
        // A plan it states itself speaks as a whole.
        session.plan = first.clone();
        assert_eq!(said(&session).0, "step", "it touched this step as well");
        c.execute("DELETE FROM steps WHERE episode=2", []).unwrap();
        assert_eq!(said(&session).0, "command");
        step(&c, 4, Some(2), "plan", &first);
        assert_eq!(
            said(&session),
            ("step".into(), "Step 1 of 2: Run the failing test".into())
        );
        // It says it is done and marks nothing: the plan panel says so in words, and the open step
        // is not what it does now. An update of the plan after that is.
        step(&c, 5, Some(2), "done", &json!([]));
        assert_eq!(said(&session).0, "command");
        step(&c, 6, Some(2), "progress", &json!([first[0]]));
        assert_eq!(said(&session).0, "step");
        step(&c, 7, Some(2), "done", &json!([first[0]]));
        assert_eq!(said(&session).0, "command");
    }

    /// A plan the agent stated and moved nothing in keeps the step it began with open. Once the agent
    /// says something newer, that is what it does and not the step; a plan it moves speaks on.
    #[test]
    fn a_plan_nobody_moved_speaks_until_the_agent_says_something_newer() {
        let c = schema::memory().unwrap();
        c.execute(
            "INSERT INTO episodes(id,number,workspace,session,actor,title,state,started,edits,
               commands,failures,checks,last_edit,seq)
             VALUES (1,1,'expense-cli',10,'claude-code','x','running',1000,0,0,0,'[]',0,1)",
            [],
        )
        .unwrap();
        let mut session = session();
        let plan = json!([
            { "status": "in_progress", "text": "Round one", "source": "report_step" },
            { "status": "pending", "text": "Round two", "source": "report_step" },
        ]);
        session.plan = plan.clone();
        let doing = |session: &Session| {
            let now = for_session(&c, session, 7000).unwrap();
            now["text"]["text"].as_str().unwrap().to_owned()
        };
        step(&c, 1, Some(1), "plan", &plan);
        assert_eq!(doing(&session), "Step 1 of 2: Round one");
        // "Round one is done": a claim with no item of the plan.
        step(&c, 2, Some(1), "next", &json!([]));
        assert_eq!(doing(&session), "Thinking");
        // The agent takes the second step up, and says something more of it.
        session.plan = json!([
            { "status": "pending", "text": "Round one", "source": "report_step" },
            { "status": "in_progress", "text": "Round two", "source": "report_step" },
        ]);
        let update = json!([{ "status": "in_progress", "text": "Round two" }]);
        step(&c, 3, Some(1), "progress", &update);
        assert_eq!(doing(&session), "Step 2 of 2: Round two");
        step(&c, 4, Some(1), "next", &json!([]));
        assert_eq!(doing(&session), "Step 2 of 2: Round two");
    }

    #[test]
    fn why_is_never_that_nothing_was_checked() {
        let c = schema::memory().unwrap();
        let session = session();
        c.execute(
            "INSERT INTO episodes(id,number,workspace,session,actor,title,instruction,via,state,
               started,ended,edits,commands,failures,checks,last_edit,seq)
             VALUES (3,1,'expense-cli',10,'claude-code','Limits',1,NULL,'done',1000,6000,1,0,0,
               '[]',2,1)",
            [],
        )
        .unwrap();
        event(&c, 1, 1000, "prompt", json!({ "text": "Add limits" }));
        event(&c, 2, 2000, "edit", json!({ "path": "src/limits.ts" }));
        c.execute("UPDATE events SET episode=3", []).unwrap();
        let step = |id: i64, at: i64, kind: &str, source: &str, code: Option<&str>| {
            c.execute(
                "INSERT INTO steps(id,workspace,session,episode,at,kind,text,text_code,provenance,
                   source,kind_by,status,items,events,supersedes,seq)
                 VALUES (?1,'expense-cli',10,3,?2,?3,?3||' text',?4,'inference',?5,'rule',NULL,'[]','[]',NULL,?1)",
                params![id, at, kind, code, source],
            )
            .unwrap();
        };
        let unverified = r#"{"code":"steps.unverified","args":{},"text":"Not verified"}"#;
        step(20, 6000, "next", "rule:unverified", Some(unverified));
        // The prompt, however many events came after it: the page has the newest ones alone.
        let why = for_session(&c, &session, 7000).unwrap()["why"].clone();
        assert_eq!(why["text"]["code"], "now.prompt", "{why}");
        assert_eq!(why["text"]["args"]["text"], "Add limits", "{why}");
        // A reason the agent gave comes first, also when it is older than the rule's step.
        step(21, 3000, "hypothesis", "report_step", None);
        let why = for_session(&c, &session, 7000).unwrap()["why"].clone();
        assert_eq!(why["step"], 21, "{why}");
    }

    /// A report that comes late gives an old event a new `seq`: the phase of the reply of the turn
    /// before, that of a text of this turn, the lines of an old edit. What is newest goes by the time
    /// of the event itself.
    #[test]
    fn a_late_change_of_an_old_event_speaks_for_nothing_that_happens_now() {
        let c = schema::memory().unwrap();
        for id in [1, 2] {
            c.execute(
                "INSERT INTO episodes(id,number,workspace,session,actor,title,state,started,edits,
                   commands,failures,checks,last_edit,seq)
                 VALUES (?1,?1,'expense-cli',10,'claude-code','x','done',?1*1000,0,0,0,'[]',0,?1)",
                [id],
            )
            .unwrap();
        }
        let mut session = session();
        session.state = "idle";
        let placed = |id: i64, episode: i64, at: i64, kind: &str, detail: Value| {
            event(&c, id, at, kind, detail);
            c.execute("UPDATE events SET episode=?2 WHERE id=?1", [id, episode])
                .unwrap();
        };
        let late = |id: i64, seq: i64| {
            c.execute("UPDATE events SET seq=?2 WHERE id=?1", [id, seq])
                .unwrap();
        };
        let reply = |text: &str, phase: &str| json!({ "text": text, "phase": phase });
        placed(11, 1, 1000, "prompt", json!({ "text": "One" }));
        placed(12, 1, 1100, "edit", json!({ "path": "src/one.ts" }));
        placed(13, 1, 1200, "message", reply("The first answer.", "final"));
        placed(14, 2, 2000, "prompt", json!({ "text": "Two" }));
        placed(15, 2, 2300, "edit", json!({ "path": "src/two.ts" }));
        // The hook told the answer; the transcript, read after it, a text from before it.
        placed(16, 2, 2500, "message", reply("The second answer.", "final"));
        placed(17, 2, 2100, "message", reply("I look at it.", "commentary"));
        let said = |session: &Session| {
            let now = for_session(&c, session, 3000).unwrap();
            let of = |value: &Value| value.as_str().unwrap_or("").to_owned();
            [
                of(&now["text"]["text"]),
                of(&now["path"]),
                of(&now["why"]["text"]["args"]["text"]),
            ]
        };
        let right = ["Done: The second answer.", "src/two.ts", "Two"].map(str::to_owned);
        assert_eq!(said(&session), right);
        for (id, seq) in [(17, 20), (13, 21), (12, 22), (11, 23)] {
            late(id, seq);
            assert_eq!(said(&session), right, "after the late change of {id}");
        }
        // The person undid the first turn before the agent went on: that is no news now.
        c.execute(
            "INSERT INTO reverts(id,workspace,change,target,digest,files,result,at,seq)
             VALUES ('r','expense-cli','c',?1,'d','[]','{}',1500,24)",
            [json!({ "kind": "session", "session": 10 }).to_string()],
        )
        .unwrap();
        assert_eq!(said(&session), right);
    }

    #[test]
    fn a_read_that_was_not_let_through_is_nothing_the_agent_reads_now() {
        let c = schema::memory().unwrap();
        let session = session();
        event(&c, 1, 1000, "prompt", json!({ "text": "Look" }));
        event(
            &c,
            2,
            2000,
            "read",
            json!({ "path": "../notes.md", "notRead": true }),
        );
        let now = for_session(&c, &session, 3000).unwrap();
        assert_eq!(now["activity"], "thinking", "{now}");
        assert!(now["where"].is_null(), "{now}");
    }

    /// An import may store an earlier message after a later one, which a hook had told. The newest
    /// is the one said last, not the one stored last.
    #[test]
    fn the_last_words_of_a_session_are_its_newest_by_time() {
        let c = schema::memory().unwrap();
        stored(&c);
        event(&c, 1, 1000, "prompt", json!({ "text": "Look" }));
        let start = json!({ "phase": "start", "agent": "a1" });
        event(&c, 2, 2000, "subagent", start);
        let last = json!({ "phase": "final", "text": "All done." });
        event(&c, 3, 4000, "message", last);
        let interim = json!({ "phase": "commentary", "background": true, "text": "It runs." });
        event(&c, 4, 3000, "message", interim.clone());
        assert!(!super::super::episodes::waits_for_agent(&c, 10).unwrap());
        event(&c, 5, 5000, "message", interim);
        assert!(super::super::episodes::waits_for_agent(&c, 10).unwrap());
    }

    /// What a sub-agent runs, edits or reads is what happens now, and DOING says whose it is.
    #[test]
    fn what_a_subagent_does_is_said_with_it() {
        let c = schema::memory().unwrap();
        let session = session();
        event(&c, 1, 1000, "prompt", json!({ "text": "Look" }));
        let said = |at: i64| {
            let now = for_session(&c, &session, at).unwrap();
            assert_eq!(now["provenance"], "fact", "{now}");
            let code = now["text"]["code"].as_str().unwrap().to_owned();
            let words = now["text"]["text"].as_str().unwrap().to_owned();
            (now["activity"].as_str().unwrap().to_owned(), code, words)
        };
        let is = |activity: &str, code: &str, words: &str| {
            (activity.to_owned(), code.to_owned(), words.to_owned())
        };
        let mut id = 1;
        let mut tell = |kind: &str, detail: Value| {
            id += 1;
            event(&c, id, id * 1000, kind, detail);
            id
        };
        let at = tell("read", json!({ "path": "src/a.ts", "subagent": "a1" })) * 1000;
        let words = "Sub-agent: Reading src/a.ts";
        assert_eq!(said(at), is("read", "now.subagentRead", words));
        let at = tell("edit", json!({ "path": "src/a.ts", "subagent": "a1" })) * 1000;
        let words = "Sub-agent: Editing src/a.ts";
        assert_eq!(said(at), is("edit", "now.subagentEdit", words));
        let at = tell("edit", json!({ "path": "src/b.ts" })) * 1000;
        assert_eq!(said(at), is("edit", "now.edit", "Editing src/b.ts"));
        for (subagent, code, words) in [
            (
                Some("a1"),
                "now.subagentCommand",
                "Sub-agent: Running npm test for 2 s",
            ),
            (None, "now.command", "Running npm test for 2 s"),
        ] {
            let id = tell(
                "command",
                json!({ "command": "npm test", "subagent": subagent }),
            );
            c.execute(
                "INSERT INTO calls(session, call, event) VALUES (10, 'pending'||char(10)||?1, ?1)",
                [id],
            )
            .unwrap();
            assert_eq!(said(id * 1000 + 2000), is("command", code, words));
        }
    }

    #[test]
    fn w7_priority_where_and_the_lifecycle() {
        let c = schema::memory().unwrap();
        let mut session = session();
        event(
            &c,
            1,
            1000,
            "prompt",
            json!({ "text": "Add monthly limits" }),
        );
        let read = |session: &Session| for_session(&c, session, 7000).unwrap();
        let activity = |session: &Session| read(session)["activity"].as_str().unwrap().to_owned();
        // The provenance of DOING: a fact for what LEMON saw, a claim for the agent's words.
        let provenance =
            |session: &Session| read(session)["provenance"].as_str().unwrap().to_owned();
        assert_eq!(activity(&session), "thinking");
        assert_eq!(provenance(&session), "inference");
        assert_eq!(
            read(&session)["why"]["text"]["args"]["text"],
            "Add monthly limits"
        );
        event(
            &c,
            2,
            2000,
            "read",
            json!({ "path": "src/budget/limits.ts" }),
        );
        assert_eq!(activity(&session), "read");
        assert_eq!(provenance(&session), "fact");
        event(
            &c,
            3,
            4000,
            "edit",
            json!({
                "path": "src/commands/add.ts", "patch": "+import { checkLimit } from '../budget/limits.ts';"
            }),
        );
        assert_eq!(activity(&session), "edit");
        assert_eq!(provenance(&session), "fact");
        assert_eq!(read(&session)["where"]["adds"], "src/budget/limits.ts");
        // A command runs from its event until its end is reported (the pending key of `calls`),
        // and it comes before the text that is being written and the edit of the last 10 s.
        session.now = Some(
            json!({ "activity": "writing", "text": { "args": { "text": "x" } }, "since": 6000 }),
        );
        for (id, command) in [(4, "npm ci"), (5, "npm test")] {
            event(&c, id, 5000, "command", json!({ "command": command }));
            c.execute(
                "INSERT INTO calls(session, call, event) VALUES (10, 'pending'||char(10)||?1, ?1)",
                [id],
            )
            .unwrap();
        }
        assert_eq!(activity(&session), "command");
        assert_eq!(provenance(&session), "fact");
        assert_eq!(read(&session)["command"], "npm test");
        assert_eq!(read(&session)["since"], 5000);
        assert_eq!(read(&session)["runs"], json!([5, 4]));
        assert_eq!(read(&session)["text"]["args"]["seconds"], 2);
        // The newest one ended: the other still runs.
        c.execute("DELETE FROM calls WHERE event=5", []).unwrap();
        assert_eq!(read(&session)["command"], "npm ci");
        assert_eq!(read(&session)["runs"], json!([4]));
        session.plan = json!([{ "status": "in_progress", "text": "Check a monthly limit" }]);
        step(&c, 1, None, "plan", &session.plan);
        assert_eq!(activity(&session), "step");
        assert_eq!(provenance(&session), "claim");
        c.execute(
            "INSERT INTO questions(id,workspace,session,question,state,asked,seq)
             VALUES ('q','expense-cli',10,'Use cents?','pending',5500,4)",
            [],
        )
        .unwrap();
        assert_eq!(activity(&session), "question");
        assert_eq!(provenance(&session), "fact");
        c.execute(
            "INSERT INTO approvals(id,workspace,session,tool,kind,tool_name,title,detail,state,requested,seq)
             VALUES ('a','expense-cli',10,'claude-code','edit','Edit','{}','{\"files\":[{}, {}, {}]}','pending',5500,5)", []
        ).unwrap();
        assert_eq!(activity(&session), "approval");
        assert_eq!(provenance(&session), "fact");
        assert_eq!(read(&session)["text"]["args"]["count"], 3);
        c.execute_batch("DELETE FROM approvals; DELETE FROM questions")
            .unwrap();
        session.plan = json!([]);
        c.execute("DELETE FROM calls", []).unwrap();
        session.now = Some(
            json!({ "activity": "writing", "text": { "args": { "text": "가".repeat(130) } }, "since": 6000 }),
        );
        assert_eq!(activity(&session), "edit");
        let writing = for_session(&c, &session, 15_000).unwrap();
        assert_eq!(writing["activity"], "writing");
        assert_eq!(writing["provenance"], "claim");
        assert_eq!(
            writing["text"]["args"]["text"]
                .as_str()
                .unwrap()
                .chars()
                .count(),
            120
        );
        event(
            &c,
            6,
            6000,
            "message",
            json!({ "phase": "final", "text": "Fixed it.\nAll tests pass." }),
        );
        session.state = "idle";
        assert_eq!(activity(&session), "idle");
        assert_eq!(read(&session)["text"]["args"]["text"], "Fixed it.");
        // `Done: <first line>` is the agent's final message: its claim, not a fact.
        assert_eq!(provenance(&session), "claim");
        session.state = "paused";
        assert_eq!(activity(&session), "paused");
        assert_eq!(provenance(&session), "fact");
        session.state = "ended";
        session.ended = Some(6500);
        assert_eq!(activity(&session), "ended");
        assert_eq!(provenance(&session), "fact");
        assert_eq!(read(&session)["since"], 6500);
    }

    #[test]
    fn a_file_of_another_worktree_is_named_with_it() {
        let c = schema::memory().unwrap();
        let session = session();
        event(
            &c,
            1,
            1000,
            "edit",
            json!({ "path": "a.ts", "tree": "../wt" }),
        );
        let now = for_session(&c, &session, 2000).unwrap();
        assert_eq!(
            now["where"],
            json!({ "path": "a.ts", "adds": null, "tree": "../wt" })
        );
        assert_eq!(now["text"]["text"], "Editing ../wt/a.ts");
        // The main folder of a session that works in a worktree has the empty name.
        event(&c, 2, 1500, "edit", json!({ "path": "a.ts", "tree": "" }));
        let now = for_session(&c, &session, 2000).unwrap();
        assert_eq!(now["where"]["tree"], "");
        event(&c, 3, 1600, "edit", json!({ "path": "a.ts" }));
        let now = for_session(&c, &session, 2000).unwrap();
        assert_eq!(now["where"], json!({ "path": "a.ts", "adds": null }));
        assert_eq!(now["text"]["text"], "Editing a.ts");
    }

    #[test]
    fn an_idle_session_without_a_final_message_and_a_reverted_one_are_facts() {
        let c = schema::memory().unwrap();
        stored(&c);
        let mut session = session();
        session.state = "idle";
        event(&c, 1, 1000, "prompt", json!({ "text": "Look" }));
        // A commentary message is no final message: the turn's end is what LEMON saw.
        event(
            &c,
            2,
            2000,
            "message",
            json!({ "phase": "commentary", "text": "I'll look." }),
        );
        let now = for_session(&c, &session, 9000).unwrap();
        assert_eq!(now["text"]["code"], "now.idle");
        assert_eq!(now["provenance"], "fact");
        // The turn ended with these words while a sub-agent works on: the task is not over, once the
        // journal can name the sub-agent.
        event(
            &c,
            3,
            2500,
            "message",
            json!({ "phase": "commentary", "background": true, "text": "The agent runs." }),
        );
        let now = for_session(&c, &session, 9000).unwrap();
        assert_eq!(now["text"]["code"], "now.idle");
        let start = json!({ "phase": "start", "agent": "a1" });
        event(&c, 4, 2400, "subagent", start);
        let now = for_session(&c, &session, 9000).unwrap();
        assert_eq!(now["text"]["code"], "now.background");
        assert_eq!(now["provenance"], "fact");
        // Nobody told yet that the turn ended: these words are the last of the session.
        session.state = "running";
        session.updated = 2500;
        let now = for_session(&c, &session, 90_000).unwrap();
        assert_eq!(now["text"]["code"], "now.background");
        // It runs from a later time: the second report of a sub-agent, which gets no row, sent it on.
        session.updated = 5000;
        let now = for_session(&c, &session, 90_000).unwrap();
        assert_eq!(now["text"]["code"], "now.thinking");
        session.state = "idle";
        c.execute(
            "INSERT INTO reverts(id,workspace,change,target,digest,files,result,at,seq)
             VALUES ('r','expense-cli','c',?1,'d','[]','{}',3000,9)",
            [json!({ "kind": "session", "session": 10 }).to_string()],
        )
        .unwrap();
        let now = for_session(&c, &session, 9000).unwrap();
        assert_eq!(now["text"]["code"], "now.reverted");
        assert_eq!(now["provenance"], "fact");
    }
}
