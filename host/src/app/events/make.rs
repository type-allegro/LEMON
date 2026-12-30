//! What an `AppEvent` says, from the rows the engine stored (docs/desktop.md sections 9 and 14.6).
//!
//! | Rows                                   | Kind                                                  |
//! | -------------------------------------- | ----------------------------------------------------- |
//! | `events` `prompt`, `message`, `read`   | the same                                              |
//! | `edit`                                 | `edit`; those of a revert are in its `undo`           |
//! | `command`                              | `check` when its command is one, else `run`           |
//! | `tool`                                 | `read` for a search in the web, `plan` for the agent's own plan and to-do list, `wait` for a question nobody but the terminal showed, else `run` |
//! | `commit`, `decision`, `session`        | the same                                              |
//! | `revert`                               | `undo`                                                |
//! | `approvals`, `questions`               | `wait`; a question the agent did not wait for (section 7.4) is a `message`, and so is its answer |
//! | `plan_changes`                         | `plan`                                                |
//! | `coderun_events`                       | `merge`, `check` and `wait` (`runs`)                 |
//!
//! What the engine keeps for itself (the use of tokens, the model, telemetry, risks, the start of a
//! sub-agent, LEMON's own tools) gives none.
use super::{
    AppEvent, Kind, Lines, Tests,
    task::{self, Tasks, Who},
};
use crate::{
    approval::{describe, hooks::question_title, record::tree_folder, waits},
    coded::Coded,
    hook::words,
    journal::{
        CheckResult, SAID, check_named, check_result_of, failed_with_others, is_check, patch_paths,
        tests_in, tests_in_all,
    },
    question::{self, aside},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    rc::Rc,
};

/// A line of the list is no longer than this.
const LINE: usize = 200;
/// A question stands in the terminal, and in the hook that tells of it, at the same moment.
const SAME_QUESTION: i64 = 10_000;
/// The tools that ask the person something.
const QUESTIONS: &[&str] = &["AskUserQuestion", "request_user_input"];

/// An event of the engine, as far as anything is made of it.
struct EventRow {
    id: i64,
    session: i64,
    episode: Option<i64>,
    at: i64,
    kind: String,
    summary: String,
    summary_code: Option<String>,
    files: Vec<String>,
    detail: Value,
    call: Option<String>,
}

fn event_row(row: &Row<'_>) -> rusqlite::Result<EventRow> {
    let (files, detail): (String, String) = (row.get(7)?, row.get(8)?);
    Ok(EventRow {
        id: row.get(0)?,
        session: row.get(1)?,
        episode: row.get(2)?,
        at: row.get(3)?,
        kind: row.get(4)?,
        summary: row.get(5)?,
        summary_code: row.get(6)?,
        files: serde_json::from_str(&files).unwrap_or_default(),
        detail: serde_json::from_str(&detail).unwrap_or(Value::Null),
        call: row.get(9)?,
    })
}

/// What the events of a session take from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Of {
    pub session: i64,
    pub actor: String,
    pub who: Rc<Who>,
    /// It is of the project's list: a conversation of the window, or the work of a person.
    pub shown: bool,
    /// When it ended.
    pub over: Option<i64>,
}

/// An event with what `app_events` keeps beside it.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Made {
    pub session: Option<i64>,
    /// What it says can change with its conversation: nobody told its end, or its beginning.
    pub loose: bool,
    pub event: AppEvent,
}

/// Reads rows of one project and makes their events. It lives for one look, so what it read of a
/// session or an episode is read once.
pub(super) struct Maker<'a> {
    pub c: &'a Connection,
    pub project: &'a str,
    tasks: Tasks<'a>,
    sessions: HashMap<i64, Rc<Of>>,
    turns: HashMap<i64, Option<i64>>,
    subagents: HashMap<(i64, String), String>,
}

/// One line of a text: its first one with words, its blanks as one, cut at `LINE`.
pub(super) fn line(text: &str) -> String {
    let first = text
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    if first.chars().count() <= LINE {
        return first;
    }
    let mut cut: String = first.chars().take(LINE - 1).collect();
    cut.push('…');
    cut
}

/// Words that stand as they are: a command, a path, what somebody wrote.
pub(super) fn plain(text: &str) -> Coded {
    let text = line(text);
    crate::coded!("event.line", json!({ "text": text }), text.clone())
}

/// What an agent or the person wrote: a link to a file says its name, for where the file lies can be
/// longer than the line.
fn written(text: &str) -> Coded {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("](") {
        let (before, after) = (&rest[..at], &rest[at + 2..]);
        let from = before.rfind(['[', ']', '\n']);
        let to = after.find([')', '\n']);
        let link = from.zip(to).and_then(|(from, to)| {
            let name = before[from..].strip_prefix('[')?;
            let rest = after[to..].strip_prefix(')')?;
            Some((from, name, file_at(&after[..to])?, rest))
        });
        let Some((from, name, file, behind)) = link else {
            out.push_str(&rest[..at + 2]);
            rest = after;
            continue;
        };
        out.push_str(&before[..from]);
        out.push_str(name);
        match name {
            "" => out.push_str(file),
            name if !name.contains(file) => out.push_str(&format!(" ({file})")),
            _ => {}
        }
        rest = behind;
    }
    out.push_str(rest);
    plain(&out)
}

/// The name of the file on this computer an address leads to, without the line in it.
fn file_at(address: &str) -> Option<&str> {
    let path = address.trim_start_matches('<').trim_end_matches('>');
    let drive = path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && path
            .get(1..3)
            .is_some_and(|rest| rest == ":/" || rest == ":\\");
    if !drive
        && !["/", "~/", "file:"]
            .iter()
            .any(|from| path.starts_with(from))
    {
        return None;
    }
    let name = path.rsplit(['/', '\\']).next()?;
    let name = name.split_once('#').map_or(name, |(name, _)| name);
    let digits = |c: char| c.is_ascii_digit() || c == ':';
    let name = match name.find(':') {
        Some(at) if name[at..].chars().all(digits) => &name[..at],
        _ => name,
    };
    (!name.is_empty()).then_some(name)
}

/// Whether the code `code` tells what became of a message.
fn is_told(row: &EventRow, code: &str) -> bool {
    let of = row.summary_code.as_deref().unwrap_or("");
    of.contains(&format!("\"{code}\""))
}

/// What of a message to an agent is not confirmed (section 12.10).
fn unsure(row: &EventRow) -> Option<&'static str> {
    if !is_told(row, "summary.prompt.deliveryUnknown") {
        return None;
    }
    let code: Value = serde_json::from_str(row.summary_code.as_deref()?).ok()?;
    Some(if code["args"]["start"] == true {
        "start"
    } else {
        "turn"
    })
}

/// A check of the person that ended before it was done: they stopped it, its time was up, or LEMON
/// closed (section 12.2).
fn stopped(command: String, by: &str) -> Coded {
    match by {
        "time" => crate::coded!(
            "event.check.late",
            json!({ "command": command }),
            format!("Stopped after 10 minutes: {command}")
        ),
        "host" => crate::coded!(
            "event.check.closed",
            json!({ "command": command }),
            format!("Stopped when LEMON closed: {command}")
        ),
        _ => crate::coded!(
            "event.check.stopped",
            json!({ "command": command }),
            format!("Stopped: {command}")
        ),
    }
}

/// The files of an event in one line.
pub(super) fn named(files: &[String]) -> Coded {
    match files {
        [] => crate::coded!("event.files", json!({ "count": 0 }), "No files"),
        [file] => plain(file),
        [file, rest @ ..] => {
            let count = rest.len();
            crate::coded!(
                "event.filesMore",
                json!({ "path": file, "count": count }),
                format!("{file} and {count} more")
            )
        }
    }
}

/// Whether a path of the engine lies in the folder of the project, or of the copy it was made in.
fn is_inside(path: &str) -> bool {
    let bytes = path.as_bytes();
    let drive = bytes.len() > 1 && bytes[1] == b':';
    !path.is_empty()
        && !drive
        && !path.starts_with(['/', '\\', '~'])
        && !path.split(['/', '\\']).any(|part| part == "..")
}

fn inside(paths: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|path| is_inside(path) && seen.insert(path.clone()))
        .collect()
}

fn text_of<'v>(detail: &'v Value, name: &str) -> &'v str {
    detail[name].as_str().unwrap_or("")
}

/// An instruction or a message of the project as it was written, without the call an instruction
/// begins or ends with; the end of one that was too long to be kept whole is a `…`. `None` for every
/// other event and for an instruction that only calls.
pub(super) fn words(c: &Connection, project: &str, id: i64) -> Result<Option<String>> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = c
        .prepare_cached(
            "SELECT a.source, s.actor, e.detail FROM app_events a
             LEFT JOIN events e ON a.source IS NULL AND e.id=a.id
             LEFT JOIN sessions s ON s.id=a.session
             WHERE a.id=?1 AND a.workspace=?2 AND a.shown=1 AND a.kind IN ('prompt','message')",
        )?
        .query_row(params![id, project], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()?;
    let Some((source, actor, detail)) = row else {
        return Ok(None);
    };
    // A question the agent did not wait for, and its answer (section 7.4).
    if let Some((of, id)) = source.as_deref().and_then(|source| source.split_once(':')) {
        let Some(question) = question::load(c, id)? else {
            return Ok(None);
        };
        // What was answered to a secret question is written down nowhere.
        let answer = question.answer.filter(|_| of == "answer");
        return Ok(Some(match answer.as_deref().map(str::trim) {
            Some(answer) if !answer.is_empty() => format!("{}\n{answer}", question.question),
            _ => question.question,
        }));
    }
    let detail: Value = serde_json::from_str(detail.as_deref().unwrap_or("null"))?;
    let text = text_of(&detail, "text");
    let more = if text.chars().count() < SAID {
        ""
    } else {
        "…"
    };
    let text = text.trim();
    let text = if detail["kind"] == "prompt" {
        words::beside(text, actor.as_deref().unwrap_or(""))
    } else {
        Some(text).filter(|text| !text.is_empty())
    };
    Ok(text.map(|text| format!("{text}{more}")))
}

/// What became of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Became {
    Made,
    Gone,
    Other,
}

impl<'a> Maker<'a> {
    pub fn new(c: &'a Connection, project: &'a str) -> Self {
        Maker {
            c,
            project,
            tasks: Tasks::new(c),
            sessions: HashMap::new(),
            turns: HashMap::new(),
            subagents: HashMap::new(),
        }
    }

    pub fn of(&mut self, session: i64) -> Result<Rc<Of>> {
        if let Some(known) = self.sessions.get(&session) {
            return Ok(Rc::clone(known));
        }
        let (actor, origin, over): (String, String, Option<i64>) = self
            .c
            .prepare_cached(
                "SELECT actor, origin, CASE WHEN state='ended' THEN coalesce(ended, updated) END
                 FROM sessions WHERE id=?1",
            )?
            .query_row([session], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        let who = self.tasks.who(session)?;
        let shown = who.conversation.is_some()
            || matches!(actor.as_str(), "person" | "git")
            || origin == "run";
        let of = Rc::new(Of {
            session,
            actor,
            who,
            shown,
            over,
        });
        self.sessions.insert(session, Rc::clone(&of));
        Ok(of)
    }

    /// When the turn of an episode ended, or its conversation; `None` while both go on.
    fn end_of(&mut self, of: &Of, episode: Option<i64>) -> Result<Option<i64>> {
        let turn = match episode {
            None => None,
            Some(id) => match self.turns.get(&id) {
                Some(known) => *known,
                None => {
                    let ended = self
                        .c
                        .prepare_cached(
                            "SELECT CASE WHEN state<>'running' THEN ended END FROM episodes WHERE id=?1",
                        )?
                        .query_row([id], |row| row.get(0))
                        .optional()?
                        .flatten();
                    self.turns.insert(id, ended);
                    ended
                }
            },
        };
        Ok(turn.or(of.over))
    }

    /// The kind of a sub-agent by the name its events have.
    fn subagent(&mut self, session: i64, detail: &Value) -> Result<Option<String>> {
        let Some(agent) = detail["subagent"]
            .as_str()
            .filter(|agent| !agent.is_empty())
        else {
            return Ok(None);
        };
        let key = (session, agent.to_owned());
        if let Some(known) = self.subagents.get(&key) {
            return Ok(Some(known.clone()));
        }
        let kind: Option<Option<String>> = self
            .c
            .prepare_cached(
                "SELECT json_extract(detail, '$.type') FROM events INDEXED BY events_subagent
                 WHERE session=?1 AND kind='subagent' AND json_extract(detail, '$.agent')=?2
                 ORDER BY json_extract(detail, '$.type') IS NULL LIMIT 1",
            )?
            .query_row(params![session, agent], |row| row.get(0))
            .optional()?;
        let kind = kind
            .flatten()
            .filter(|kind| !kind.is_empty())
            .unwrap_or_else(|| "subagent".to_owned());
        self.subagents.insert(key, kind.clone());
        Ok(Some(kind))
    }

    /// An event of a session, without what its kind says.
    fn blank(&mut self, of: &Of, episode: Option<i64>, at: i64, kind: Kind) -> Result<AppEvent> {
        let task = self.tasks.of(of.session, episode, at)?;
        Ok(AppEvent {
            call: of.who.conversation.clone(),
            actor: of.actor.clone(),
            step: task.step,
            prompt: task.prompt,
            ..of_person(at, kind)
        })
    }

    /// The event of the engine with this `id`, `None` when it gives none.
    pub fn event(&mut self, id: i64) -> Result<Option<Made>> {
        let row = self
            .c
            .prepare_cached(
                "SELECT id, session, episode, at, kind, summary, summary_code, files, detail, call
                 FROM events WHERE id=?1",
            )?
            .query_row([id], event_row)
            .optional()?;
        let Some(row) = row else {
            return Ok(None);
        };
        let of = self.of(row.session)?;
        if !of.shown {
            return Ok(None);
        }
        let made = match row.kind.as_str() {
            "prompt" => self.prompt(&of, &row)?,
            "message" => self.message(&of, &row)?,
            "read" => self.read(&of, &row)?,
            "edit" => self.edit(&of, &row)?,
            "command" => Some(self.command(&of, &row)?),
            "tool" => self.tool(&of, &row)?,
            "session" => self.session(&of, &row)?,
            "decision" => Some(self.decision(&of, &row)?),
            "commit" => Some(self.commit(&of, &row)?),
            "revert" => Some(self.undo(&of, &row)?),
            _ => None,
        };
        Ok(made.map(|mut made| {
            made.event.id = row.id;
            made
        }))
    }

    /// An instruction of the person. In a Run LEMON hands the task to each agent, asks again and
    /// tells one to merge: of these only the first is the person's own, and what the person writes to
    /// an agent later.
    fn prompt(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        if row.detail["by"] == "lemon" {
            return Ok(None);
        }
        let mut event = self.blank(of, row.episode, row.at, Kind::Prompt)?;
        if of.who.run.is_some() && of.who.first != Some(row.id) {
            let handed: Option<i64> = self
                .c
                .prepare_cached("SELECT min(id) FROM events WHERE session=?1 AND kind='prompt'")?
                .query_row([row.session], |row| row.get(0))?;
            if handed == Some(row.id) {
                return Ok(None);
            }
        }
        if of.who.run.is_none() {
            event.prompt = Some(row.id);
        }
        let asked = text_of(&row.detail, "text");
        event.text = match words::beside(asked, &of.actor) {
            None if !asked.trim().is_empty() => {
                crate::coded!("event.called", json!({}), "Called LEMON")
            }
            text => written(text.unwrap_or("")),
        };
        event.unsure = unsure(row);
        // What nobody got is nobody's work: it stays as the person left it.
        if let Some(run) = &of.who.run {
            let turns = task::Turns::of(self.c, run)?;
            let work = turns.at(row.id);
            let is_lost = work.conversations.is_empty();
            event.stopped = if is_lost { Some(row.at) } else { work.cut };
            event.calls = Some(work.conversations);
            event.whole = (of.who.first == Some(row.id)).then(|| turns.cut());
        } else if self.is_lost(row)? {
            event.stopped = Some(row.at);
            event.calls = Some(Vec::new());
        } else {
            // A message that did not arrive leaves the work at this one in an episode more.
            event.stopped = self
                .c
                .prepare_cached(
                    "SELECT CASE state WHEN 'interrupted' THEN ended END FROM episodes
                     WHERE session=?1 AND id>=?2 AND instruction=?3 ORDER BY id DESC LIMIT 1",
                )?
                .query_row(params![row.session, row.episode, row.id], |row| row.get(0))
                .optional()?
                .flatten();
        }
        // The person's words, whoever they went to.
        Ok(Some(self.told(row, event)))
    }

    /// Whether a message to an agent did not arrive. The words a conversation was begun with are no
    /// message: they are what its work is.
    fn is_lost(&self, row: &EventRow) -> Result<bool> {
        if !is_told(row, "summary.prompt.notDelivered") {
            return Ok(false);
        }
        let first: Option<i64> = self
            .c
            .prepare_cached("SELECT min(id) FROM events WHERE session=?1 AND kind='prompt'")?
            .query_row([row.session], |row| row.get(0))?;
        Ok(first != Some(row.id))
    }

    fn told(&self, row: &EventRow, event: AppEvent) -> Made {
        Made {
            session: Some(row.session),
            loose: false,
            event,
        }
    }

    fn message(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        let text = written(text_of(&row.detail, "text"));
        if text.text.is_empty() {
            return Ok(None);
        }
        let mut event = self.blank(of, row.episode, row.at, Kind::Message)?;
        event.subagent = self.subagent(row.session, &row.detail)?;
        event.text = text;
        Ok(Some(self.told(row, event)))
    }

    fn read(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        let detail = &row.detail;
        if of.actor == "cursor" && !self.is_in_transcript(row)? {
            return Ok(None);
        }
        let mut event = self.blank(of, row.episode, row.at, Kind::Read)?;
        event.subagent = self.subagent(row.session, detail)?;
        let paths: Vec<String> = detail["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|path| path.as_str().map(str::to_owned))
            .collect();
        event.text = match (text_of(detail, "pattern"), paths.as_slice()) {
            ("", paths) => named(paths),
            (pattern, []) => {
                let pattern = line(pattern);
                crate::coded!(
                    "session.event.search",
                    json!({ "pattern": pattern }),
                    format!("Searched for {pattern}")
                )
            }
            (pattern, [path, ..]) => {
                let pattern = line(pattern);
                crate::coded!(
                    "session.event.searchIn",
                    json!({ "pattern": pattern, "path": path }),
                    format!("Searched for {pattern} in {path}")
                )
            }
        };
        event.denied = refused(detail);
        event.ok = if event.denied || detail["failed"] == true {
            Some(false)
        } else if detail["notRead"] == true {
            None
        } else {
            Some(true)
        };
        // A search names the folder it looks through, which is no file it read.
        if event.ok == Some(true) && text_of(detail, "pattern").is_empty() {
            event.files = inside(paths);
        }
        Ok(Some(self.told(row, event)))
    }

    /// Whether the transcript of Cursor names the call of an event. Cursor also reads files by itself,
    /// as before each edit, and only its hooks tell that: the transcript has what the agent did.
    fn is_in_transcript(&self, row: &EventRow) -> Result<bool> {
        Ok(self
            .c
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM calls INDEXED BY calls_event
                   WHERE session=?1 AND event=?2 AND call LIKE 'cursor-%')",
            )?
            .query_row(params![row.session, row.id], |row| row.get(0))?)
    }

    fn edit(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        // The files a revert or an applied Run wrote are in the one event of that.
        if of.who.conversation.is_none() {
            if of.who.run.is_some() {
                return Ok(None);
            }
            let undone: bool = self
                .c
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM reverts WHERE episode=?1)")?
                .query_row([row.episode], |row| row.get(0))?;
            if undone {
                return Ok(None);
            }
        }
        let mut event = self.blank(of, row.episode, row.at, Kind::Edit)?;
        event.subagent = self.subagent(row.session, &row.detail)?;
        let path = text_of(&row.detail, "path").to_owned();
        event.ok = Some(true);
        if self.is_plan(row.session, &path)? {
            event.kind = Kind::Plan;
            event.text = wrote_plan();
            return Ok(Some(self.told(row, event)));
        }
        event.text = plain(&path);
        event.lines = lines(&row.detail);
        if is_inside(&path) {
            match self.became(&row.detail)? {
                Became::Made => event.created = vec![path.clone()],
                Became::Gone => event.deleted = vec![path.clone()],
                Became::Other => {}
            }
            event.files = vec![path];
        }
        Ok(Some(self.told(row, event)))
    }

    /// What an edit made of its file, by the version it stored and the one before.
    pub fn became(&self, detail: &Value) -> Result<Became> {
        let missing = |sql: &str, version: i64| -> Result<Option<i64>> {
            Ok(self
                .c
                .prepare_cached(sql)?
                .query_row([version], |row| row.get::<_, Option<i64>>(0))
                .optional()?
                .flatten())
        };
        let version = detail["version"].as_i64();
        if let Some(version) = version
            && missing("SELECT missing FROM versions WHERE id=?1", version)? == Some(1)
        {
            return Ok(Became::Gone);
        }
        let made =
            match (detail["created"].as_bool(), version) {
                (Some(created), _) => created,
                (None, None) => false,
                (None, Some(version)) => missing(
                    "SELECT b.missing FROM versions v JOIN versions b ON b.workspace=v.workspace
                       AND b.tree=v.tree AND b.path=v.path AND b.id<v.id
                     WHERE v.id=?1 ORDER BY b.id DESC LIMIT 1",
                    version,
                )? == Some(1),
            };
        Ok(if made { Became::Made } else { Became::Other })
    }

    fn command(&mut self, of: &Of, row: &EventRow) -> Result<Made> {
        let detail = &row.detail;
        let command = text_of(detail, "command");
        let check = detail["check"] == true || is_check(command);
        let kind = if check { Kind::Check } else { Kind::Run };
        // The end is there when the command was told at its start, null while it runs. One that was
        // told at its end says how long it took.
        let end: Option<Option<i64>> = self
            .c
            .prepare_cached("SELECT at FROM command_ends WHERE event=?1")?
            .query_row([row.id], |row| row.get(0))
            .optional()?;
        let took = match end {
            None => detail["durationMs"].as_i64().unwrap_or(0).max(0),
            Some(_) => 0,
        };
        let mut event = self.blank(of, row.episode, row.at - took, kind)?;
        event.subagent = self.subagent(row.session, detail)?;
        // A command that does more than its check is told as that check: the files it wrote and the
        // commit it made are events of their own.
        let by_output = detail["result"].is_string();
        // What else the command ran is told with it when some of that failed.
        let (result, output) = (check_result_of(detail), text_of(detail, "output"));
        let with_others = check.then(|| failed_with_others(command, output)).flatten();
        let shown = match (check, with_others) {
            (true, Some((all, _))) => all,
            (true, None) => check_named(command, by_output),
            (false, _) => command,
        };
        let broke = with_others.map(|(_, is_known)| is_known);
        event.text = match detail["stopped"].as_str() {
            Some(by) => stopped(line(shown), by),
            None => plain(shown),
        };
        let refused = refused(detail);
        event.denied = refused;
        let loose = end == Some(None) && !refused;
        event.until = match end {
            Some(Some(at)) => Some(at.max(row.at)),
            // The person's own check (section 12.2) ends with its end, not with a conversation.
            Some(None) if of.actor == "person" => None,
            Some(None) if loose => self.end_of(of, row.episode)?.map(|at| at.max(row.at)),
            _ => Some(row.at),
        };
        event.ok = match result {
            _ if refused || detail["stopped"].is_string() => Some(false),
            _ if loose => None,
            _ if broke == Some(true) => Some(false),
            _ if broke.is_some() => None,
            CheckResult::Passed => Some(true),
            CheckResult::Failed => Some(false),
            CheckResult::Untold => None,
        };
        if check && !refused && !loose {
            let counts = match with_others {
                Some(_) => tests_in_all(command, output),
                None => tests_in(command, output),
            }
            .unzip();
            // They can be those of other tests, which passed.
            event.tests = tests(counts).filter(|all| broke.is_none() || all.passed < all.total);
        }
        // A file that it deleted is a version of its own event; one that it wrote has an edit.
        event.deleted = inside(
            self.c
                .prepare_cached(
                    "SELECT path FROM versions INDEXED BY versions_gone
                     WHERE event=?1 AND missing=1 ORDER BY id",
                )?
                .query_map([row.id], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<String>>>()?,
        );
        event.files = inside(row.files.iter().chain(&event.deleted).cloned());
        Ok(Made {
            session: Some(row.session),
            loose,
            event,
        })
    }

    fn tool(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        let detail = &row.detail;
        let name = text_of(detail, "name");
        let input = &detail["input"];
        if is_own(name) {
            return Ok(None);
        }
        if QUESTIONS.contains(&name) {
            return self.question_there(of, row);
        }
        let (kind, text) = match name {
            "WebSearch" | "web_search" => (Kind::Read, plain(text_of(input, "query"))),
            "WebFetch" => (Kind::Read, plain(text_of(input, "url"))),
            "ExitPlanMode" => (
                Kind::Plan,
                crate::coded!("event.plan.proposed", json!({}), "Proposed a plan"),
            ),
            "EnterPlanMode" => (
                Kind::Plan,
                crate::coded!("event.plan.began", json!({}), "Started planning"),
            ),
            "TodoWrite" | "TaskCreate" | "TaskUpdate" | "update_plan" => (
                Kind::Plan,
                crate::coded!("event.plan.list", json!({}), "Updated the to-do list"),
            ),
            // Files outside the project, or ones the person did not let the agent write.
            "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "apply_patch" | "ApplyPatch"
            | "StrReplace" | "Delete" => {
                let mut files = given(input);
                match files.as_mut_slice() {
                    [] => (Kind::Edit, plain("")),
                    [path] if self.is_plan(row.session, path)? => (Kind::Plan, wrote_plan()),
                    files => {
                        for path in files.iter_mut() {
                            *path = self.in_project(row.session, path)?;
                        }
                        (Kind::Edit, named(files))
                    }
                }
            }
            _ => (Kind::Run, plain("")),
        };
        let mut event = self.blank(of, row.episode, row.at, kind)?;
        event.subagent = self.subagent(row.session, detail)?;
        event.text = if text.text.is_empty() {
            used(name)
        } else {
            text
        };
        event.denied = refused(detail);
        event.ok = Some(!event.denied && detail["failed"] != true);
        Ok(Some(self.told(row, event)))
    }

    /// Whether a file is the plan an agent writes for itself, beside its settings.
    fn is_plan(&self, session: i64, path: &str) -> Result<bool> {
        if is_inside(path) {
            return Ok(false);
        }
        if path.contains("/.claude/plans/") || path.contains("\\.claude\\plans\\") {
            return Ok(true);
        }
        let config: Option<String> = self
            .c
            .prepare_cached(
                "SELECT c.config FROM sessions s
                 JOIN called c ON c.agent=s.actor AND c.conversation=s.agent_session
                 WHERE s.id=?1 AND c.config IS NOT NULL",
            )?
            .query_row([session], |row| row.get(0))
            .optional()?;
        // Windows compares without regard to case, and the agent writes `/` where the folder has `\`.
        let relative = |folder: String| describe::relative(&Path::new(&folder).join("plans"), path);
        Ok(config.is_some_and(|folder| is_inside(&relative(folder))))
    }

    /// `path` as the project names it, when it lies in the folder the session works in.
    fn in_project(&self, session: i64, path: &str) -> Result<String> {
        let (root, tree): (String, String) = self
            .c
            .prepare_cached(
                "SELECT w.root, s.tree FROM sessions s JOIN workspaces w ON w.id=s.workspace
                 WHERE s.id=?1",
            )?
            .query_row([session], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(describe::relative(&tree_folder(&root, &tree), path))
    }

    /// A question the agent asked in the terminal. With a request in the window the request tells of
    /// it (`approval`, `question`). The record of the agent has no time for the answer: it is there
    /// with the next thing the agent does.
    fn question_there(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        let asked: bool = self
            .c
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM asks WHERE session=?1 AND call=?2)
                   OR EXISTS(SELECT 1 FROM approvals WHERE session=?1
                     AND tool_name IN ('AskUserQuestion', 'request_user_input')
                     AND abs(requested-?3)<=?4)
                   OR EXISTS(SELECT 1 FROM questions q WHERE session=?1 AND abs(asked-?3)<=?4
                     AND NOT EXISTS(SELECT 1 FROM asides WHERE id=q.id))",
            )?
            .query_row(
                params![row.session, row.call, row.at, SAME_QUESTION],
                |row| row.get(0),
            )?;
        if asked {
            return Ok(None);
        }
        let mut event = self.blank(of, row.episode, row.at, Kind::Wait)?;
        event.subagent = self.subagent(row.session, &row.detail)?;
        event.text = asked_for(&row.detail["input"]["questions"]);
        let next: Option<i64> = self
            .c
            .prepare_cached(
                "SELECT at FROM events WHERE session=?1 AND at>=?2 AND id>?3
                   AND kind IN ('prompt', 'message', 'read', 'edit', 'command', 'tool', 'session')
                   AND json_extract(detail, '$.subagent') IS NULL ORDER BY at, id LIMIT 1",
            )?
            .query_row(params![row.session, row.at, row.id], |row| row.get(0))
            .optional()?;
        let refused = refused(&row.detail) || row.detail["failed"] == true;
        event.until = match next {
            Some(next) => Some(next),
            None if refused => Some(row.at),
            None => self.end_of(of, row.episode)?.map(|at| at.max(row.at)),
        };
        event.ok = match (refused, next) {
            (true, _) => Some(false),
            (false, Some(_)) => Some(true),
            (false, None) => None,
        };
        Ok(Some(Made {
            session: Some(row.session),
            loose: next.is_none() && !refused,
            event,
        }))
    }

    fn session(&mut self, of: &Of, row: &EventRow) -> Result<Option<Made>> {
        let reason = text_of(&row.detail, "reason");
        let text = match (text_of(&row.detail, "phase"), reason) {
            ("start", "resume") => {
                crate::coded!("event.session.again", json!({}), "Conversation reopened")
            }
            ("start", _) => crate::coded!("event.session.start", json!({}), "Conversation started"),
            // The program of an agent that LEMON leads failed: its error is how the conversation ended.
            ("end", _) => match serde_json::from_value(row.detail["error"].clone()) {
                Ok(error) => error,
                Err(_) => crate::coded!("event.session.end", json!({}), "Conversation ended"),
            },
            ("interrupted", _) => {
                crate::coded!(
                    "event.session.interrupted",
                    json!({}),
                    "Conversation interrupted"
                )
            }
            ("paused", _) => crate::coded!("event.session.paused", json!({}), "Paused"),
            ("resumed", _) => crate::coded!("event.session.resumed", json!({}), "Resumed"),
            // The agent ended its turn with an error. LEMON's own stop is followed by the end.
            ("stop", reason) if row.summary.starts_with("Agent stopped: ") => {
                let reason = line(reason);
                crate::coded!(
                    "event.session.failed",
                    json!({ "reason": reason }),
                    format!("The agent stopped: {reason}")
                )
            }
            _ => return Ok(None),
        };
        let failed = text.code == "event.session.failed" || !row.detail["error"].is_null();
        // Nobody heard the start of a conversation that was called later: LEMON's session begins with
        // the call. It started before the first thing its transcript tells, which is read after it.
        let unheard = text.code == "event.session.start" && reason.is_empty();
        let first: Option<i64> = match unheard {
            true => self
                .c
                .prepare_cached("SELECT min(at) FROM events WHERE session=?1")?
                .query_row([row.session], |row| row.get(0))?,
            false => None,
        };
        let at = first.map_or(row.at, |first| first.min(row.at));
        let mut event = self.blank(of, row.episode, at, Kind::Session)?;
        event.text = text;
        event.ok = failed.then_some(false);
        Ok(Some(Made {
            loose: unheard,
            ..self.told(row, event)
        }))
    }

    /// What was decided, in its own words. The engine stores `Assumed: <key>`, and a key is a name for
    /// the agents. What became of it is told by a code of the window's.
    fn decision(&mut self, of: &Of, row: &EventRow) -> Result<Made> {
        let mut event = self.blank(of, row.episode, row.at, Kind::Decision)?;
        let value: Option<String> = self
            .c
            .prepare_cached("SELECT value FROM decisions WHERE id=?1")?
            .query_row([row.detail["decision"].as_i64()], |row| row.get(0))
            .optional()?;
        let value = value.map(|value| {
            let value = line(&value);
            // A row of a list has no last full stop.
            match value.strip_suffix('.') {
                Some(rest) if !rest.ends_with('.') => rest.to_owned(),
                _ => value,
            }
        });
        // Without its row only the key is left of a decision.
        let (became, key) = row.summary.split_once(": ").unwrap_or(("", &row.summary));
        let value = value.unwrap_or_else(|| line(key));
        event.text = match became {
            "Assumed" => plain(&value),
            "Confirmed" => crate::coded!(
                "event.decision.confirmed",
                json!({ "value": value }),
                format!("Confirmed: {value}")
            ),
            "Replaced" => crate::coded!(
                "event.decision.replaced",
                json!({ "value": value }),
                format!("Changed to: {value}")
            ),
            "Retired" => crate::coded!(
                "event.decision.retired",
                json!({ "value": value }),
                format!("Retired: {value}")
            ),
            _ => crate::coded!("event.decision.made", json!({ "value": value }), value),
        };
        Ok(self.told(row, event))
    }

    /// A commit is git's word. It is of the conversation whose command made it, else of the person.
    fn commit(&mut self, of: &Of, row: &EventRow) -> Result<Made> {
        let mut event = self.blank(of, row.episode, row.at, Kind::Commit)?;
        if of.who.conversation.is_none() {
            event.actor = "person".to_owned();
        }
        let sha: String = text_of(&row.detail, "sha").chars().take(7).collect();
        let subject = line(text_of(&row.detail, "subject"));
        event.text = crate::coded!(
            "event.commit",
            json!({ "sha": sha, "subject": subject }),
            format!("{sha} {subject}")
        );
        event.files = inside(row.files.clone());
        Ok(self.told(row, event))
    }

    /// What was taken back in one step of the person, with all its files.
    fn undo(&mut self, of: &Of, row: &EventRow) -> Result<Made> {
        let mut event = self.blank(of, None, row.at, Kind::Undo)?;
        event.actor = "person".to_owned();
        self.files_of(&mut event, row.episode)?;
        if event.files.is_empty() {
            event.files = inside(row.files.clone());
        }
        event.text = match event.files.as_slice() {
            [] => said(row),
            [path] => crate::coded!(
                "event.undo.file",
                json!({ "path": path }),
                format!("Undid {path}")
            ),
            all => crate::coded!(
                "event.undo.files",
                json!({ "count": all.len() }),
                format!("Undid {} files", all.len())
            ),
        };
        let target = &row.detail["target"];
        let number = |name: &str| target[name].as_i64();
        event.prompt = match (target["run"].as_str(), number("episode"), number("event")) {
            (Some(run), ..) => task::first_of_run(self.c, run)?,
            (None, Some(episode), _) => self.instruction_of(episode)?,
            (None, None, Some(event)) => {
                let episode: Option<Option<i64>> = self
                    .c
                    .prepare_cached("SELECT episode FROM events WHERE id=?1")?
                    .query_row([event], |row| row.get(0))
                    .optional()?;
                match episode.flatten() {
                    Some(episode) => self.instruction_of(episode)?,
                    None => None,
                }
            }
            _ => None,
        };
        if let Some(task) = task::undone(self.c, self.project, target)? {
            (event.step, event.prompt) = (task.step, task.prompt);
        }
        Ok(self.told(row, event))
    }

    fn instruction_of(&mut self, episode: i64) -> Result<Option<i64>> {
        let session: Option<i64> = self
            .c
            .prepare_cached("SELECT session FROM episodes WHERE id=?1")?
            .query_row([episode], |row| row.get(0))
            .optional()?;
        let of = match session {
            Some(session) => self.of(session)?,
            None => return Ok(None),
        };
        match of.who.first {
            Some(first) => Ok(Some(first)),
            None => self.tasks.instruction(Some(episode)),
        }
    }

    /// Gives `event` the files of all edits of an episode, with what became of them.
    pub fn files_of(&self, event: &mut AppEvent, episode: Option<i64>) -> Result<()> {
        let edits = self
            .c
            .prepare_cached(
                "SELECT detail FROM events WHERE episode=?1 AND kind='edit' ORDER BY id",
            )?
            .query_map([episode], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for detail in edits {
            let detail: Value = serde_json::from_str(&detail)?;
            let path = text_of(&detail, "path").to_owned();
            if !is_inside(&path) || event.files.contains(&path) {
                continue;
            }
            match self.became(&detail)? {
                Became::Made => event.created.push(path.clone()),
                Became::Gone => event.deleted.push(path.clone()),
                Became::Other => {}
            }
            event.files.push(path);
        }
        Ok(())
    }

    // -------------------------------------------------------------------------- what waited

    /// A request, from the moment it was asked to its answer. One that a rule answered as it came
    /// asked nobody.
    pub fn approval(&mut self, id: &str) -> Result<Option<Made>> {
        type Asked = (
            (i64, Option<i64>, String, i64),
            (Option<i64>, Option<String>, String),
            (Option<String>, Option<String>, Option<String>),
        );
        let row: Option<Asked> = self
            .c
            .prepare_cached(
                "SELECT a.session, a.episode, a.title, a.requested, a.decided, a.decided_by, a.state,
                   k.subagent, k.how, json_extract(a.detail, '$.command')
                 FROM approvals a LEFT JOIN asks k ON k.id=a.id WHERE a.id=?1",
            )?
            .query_row([id], |row| {
                Ok((
                    (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?),
                    (row.get(4)?, row.get(5)?, row.get(6)?),
                    (row.get(7)?, row.get(8)?, row.get(9)?),
                ))
            })
            .optional()?;
        let Some(((session, episode, title, at), (decided, by, state), (subagent, how, command))) =
            row
        else {
            return Ok(None);
        };
        if by.as_deref() == Some("rule") && decided == Some(at) {
            return Ok(None);
        }
        let ok = match (state.as_str(), how.as_deref()) {
            (_, Some("allowed" | "answered")) | ("approved", None) => Some(true),
            (_, Some("denied")) | ("denied", None) => Some(false),
            _ => None,
        };
        let title: Coded = serde_json::from_str(&title).unwrap_or_else(|_| plain(&title));
        // The kind says that it waits: a command stands there as it does when it runs.
        let title = match command {
            Some(command) if title.code == "approval.title.run" => plain(&command),
            _ => title,
        };
        let until = (state != "pending").then(|| decided.unwrap_or(at).max(at));
        self.waited((session, episode), (at, until), ok, title, subagent)
    }

    /// A question of `ask_decision`, or one the agent did not wait for.
    pub fn question(&mut self, id: &str) -> Result<Option<Made>> {
        type Asked = (i64, Option<i64>, String, String, i64, Option<i64>);
        let row: Option<Asked> = self
            .c
            .prepare_cached(
                "SELECT session, episode, question, state, asked, answered FROM questions WHERE id=?1",
            )?
            .query_row([id], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .optional()?;
        let Some((session, episode, question, state, at, answered)) = row else {
            return Ok(None);
        };
        if aside::of(self.c, id)?.is_some() {
            return self.beside((session, episode, at), at, plain(&question));
        }
        // Codex waits once for all that it asks in one request.
        let title = match waits::of_codex(self.c, id)? {
            None => plain(&question),
            Some((first, _)) if first != id => return Ok(None),
            Some((first, _)) => {
                let mut asked = Vec::new();
                for id in waits::asked_with(self.c, &first)? {
                    asked.extend(question::load(self.c, &id)?);
                }
                question_title(
                    &asked
                        .iter()
                        .map(|question| json!({ "question": question.question }))
                        .collect(),
                )
            }
        };
        let ok = match state.as_str() {
            "answered" => Some(true),
            "dismissed" => Some(false),
            _ => None,
        };
        let until = (state != "pending").then(|| answered.unwrap_or(at).max(at));
        self.waited((session, episode), (at, until), ok, title, None)
    }

    /// The person's answer to a question the agent did not wait for. It is no instruction: it stands
    /// on the track of the question, whenever it came (section 7.4).
    pub fn answer(&mut self, id: &str) -> Result<Option<Made>> {
        let Some(told) = aside::of(self.c, id)?.and_then(|aside| aside.told) else {
            return Ok(None);
        };
        let Some(question) = question::load(self.c, id)? else {
            return Ok(None);
        };
        let text = aside::said(&question.question, question.answer.as_deref().unwrap_or(""));
        let asked = (question.session, question.episode, question.asked);
        let made = self.beside(asked, told, plain(&text))?;
        Ok(made.map(|mut made| {
            "person".clone_into(&mut made.event.actor);
            made
        }))
    }

    /// Something said at `at` beside the work that went on when the question was `asked`.
    fn beside(
        &mut self,
        (session, episode, asked): (i64, Option<i64>, i64),
        at: i64,
        text: Coded,
    ) -> Result<Option<Made>> {
        let of = self.of(session)?;
        if !of.shown {
            return Ok(None);
        }
        let mut event = self.blank(&of, episode, asked, Kind::Message)?;
        event.at = at;
        event.until = Some(at);
        event.text = text;
        Ok(Some(Made {
            session: Some(session),
            loose: false,
            event,
        }))
    }

    fn waited(
        &mut self,
        (session, episode): (i64, Option<i64>),
        (at, until): (i64, Option<i64>),
        ok: Option<bool>,
        text: Coded,
        subagent: Option<String>,
    ) -> Result<Option<Made>> {
        let of = self.of(session)?;
        if !of.shown {
            return Ok(None);
        }
        let mut event = self.blank(&of, episode, at, Kind::Wait)?;
        let end = match until {
            Some(until) => Some(until),
            None => of.over.map(|over| over.max(at)),
        };
        event.until = end;
        event.ok = ok;
        event.text = text;
        event.subagent = subagent;
        Ok(Some(Made {
            session: Some(session),
            loose: until.is_none(),
            event,
        }))
    }

    // -------------------------------------------------------------------------- the plan

    /// A change of a reported plan. It belongs to the step it is about when that is worked on, else
    /// to the one its conversation worked on.
    pub fn plan_change(&mut self, id: i64) -> Result<Option<Made>> {
        type Change = (
            i64,
            Option<String>,
            String,
            Option<String>,
            String,
            Option<String>,
            Option<String>,
        );
        let row: Option<Change> = self
            .c
            .prepare_cached(
                "SELECT c.at, c.conversation, c.op, c.step, p.title,
                   (SELECT name FROM plan_steps s WHERE s.plan=c.plan AND s.id=c.step), c.task
                 FROM plan_changes c JOIN plans p ON p.id=c.plan WHERE c.id=?1 AND p.workspace=?2",
            )?
            .query_row(params![id, self.project], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            })
            .optional()?;
        let Some((at, conversation, op, step, title, name, task)) = row else {
            return Ok(None);
        };
        let Some(conversation) = conversation else {
            // The person undid the work of the step: no conversation did that (section 8.3).
            let name = name.or_else(|| step.clone()).unwrap_or_default();
            return Ok(Some(Made {
                session: None,
                loose: false,
                event: AppEvent {
                    text: changed(&op, &title, &name, None),
                    step,
                    ..of_person(at, Kind::Plan)
                },
            }));
        };
        let Some(session) = self.session_of(&conversation)? else {
            return Ok(None);
        };
        let of = self.of(session)?;
        if !of.shown {
            return Ok(None);
        }
        let episode: Option<i64> = self
            .c
            .prepare_cached(
                "SELECT id FROM episodes WHERE session=?1 AND started<=?2
                 ORDER BY started DESC, id DESC LIMIT 1",
            )?
            .query_row([session, at], |row| row.get(0))
            .optional()?;
        let mut event = self.blank(&of, episode, at, Kind::Plan)?;
        let works = matches!(
            op.as_str(),
            "start" | "now" | "task_done" | "done" | "reopen"
        );
        if works && step.is_some() {
            event.step.clone_from(&step);
        }
        let name = name.or(step).unwrap_or_default();
        event.text = changed(&op, &title, &name, task.as_deref());
        Ok(Some(Made {
            session: Some(session),
            loose: false,
            event,
        }))
    }

    /// The session of a conversation in this project.
    pub fn session_of(&self, conversation: &str) -> Result<Option<i64>> {
        Ok(self
            .c
            .prepare_cached(
                "SELECT session FROM app_sessions WHERE workspace=?1 AND conversation=?2
                 ORDER BY session LIMIT 1",
            )?
            .query_row([self.project, conversation], |row| row.get(0))
            .optional()?)
    }
}

/// The files a tool was given: the engine's name for one, or the agent's when the call did not run. A
/// patch of Codex says itself which files it changes.
fn given(input: &Value) -> Vec<String> {
    let one = ["path", "file_path", "notebook_path", "target_file"]
        .into_iter()
        .map(|name| text_of(input, name))
        .find(|path| !path.is_empty());
    match (one, input["paths"].as_array()) {
        (Some(path), _) => vec![path.to_owned()],
        (None, Some(paths)) => {
            let named = paths.iter().filter_map(Value::as_str);
            named.map(str::to_owned).collect()
        }
        (None, None) => patch_paths(text_of(input, "command")),
    }
}

fn wrote_plan() -> Coded {
    crate::coded!("event.plan.file", json!({}), "Wrote its plan")
}

/// The questions of a call as the title of a request says them.
fn asked_for(questions: &Value) -> Coded {
    let first = line(text_of(&questions[0], "question"));
    match questions.as_array().map_or(0, Vec::len) {
        _ if first.is_empty() => crate::coded!("event.asked", json!({}), "Asked a question"),
        many if many > 1 => {
            let count = many - 1;
            crate::coded!(
                "ask.title.questions",
                json!({ "question": first, "count": count }),
                format!("{first} and {count} more")
            )
        }
        _ => plain(&first),
    }
}

/// An event of the person at `at`, without what its kind says.
fn of_person(at: i64, kind: Kind) -> AppEvent {
    AppEvent {
        id: 0,
        at,
        until: Some(at),
        call: None,
        actor: "person".to_owned(),
        subagent: None,
        kind,
        ok: None,
        denied: false,
        stopped: None,
        unsure: None,
        whole: None,
        calls: None,
        text: plain(""),
        files: Vec::new(),
        created: Vec::new(),
        deleted: Vec::new(),
        lines: None,
        tests: None,
        step: None,
        prompt: None,
    }
}

/// What a change made of the plan.
fn changed(op: &str, title: &str, step: &str, task: Option<&str>) -> Coded {
    let args = json!({ "step": step });
    match op {
        "set" => crate::coded!(
            "event.plan.set",
            json!({ "title": title }),
            format!("Plan: {title}")
        ),
        "start" => crate::coded!("event.plan.start", args, format!("Started: {step}")),
        "now" => crate::coded!("event.plan.now", args, format!("Working on: {step}")),
        "task_done" => {
            // A change of an older LEMON has only its step.
            let task = task.unwrap_or(step);
            crate::coded!(
                "event.plan.task",
                json!({ "task": task, "step": step }),
                format!("Task done: {task}")
            )
        }
        "done" => crate::coded!("event.plan.done", args, format!("Done: {step}")),
        "reopen" => crate::coded!("event.plan.reopen", args, format!("Reopened: {step}")),
        "undo" => crate::coded!(
            "event.plan.undo",
            args,
            format!("Undone, to do again: {step}")
        ),
        "add" => crate::coded!("event.plan.add", args, format!("Added: {step}")),
        "split" => crate::coded!("event.plan.split", args, format!("Split: {step}")),
        "drop" => crate::coded!("event.plan.drop", args, format!("Dropped: {step}")),
        "resize" => crate::coded!("event.plan.resize", args, format!("Size changed: {step}")),
        "rename" => crate::coded!("event.plan.rename", args, format!("Renamed: {step}")),
        _ => crate::coded!("event.plan.move", args, format!("Moved: {step}")),
    }
}

/// The sentence the engine stored for an event, with its code where it has one.
fn said(row: &EventRow) -> Coded {
    row.summary_code
        .as_deref()
        .and_then(|code| serde_json::from_str(code).ok())
        .unwrap_or_else(|| plain(&row.summary))
}

/// The call was not let through.
fn refused(detail: &Value) -> bool {
    detail["declined"] == true || detail["unanswered"] == true
}

/// LEMON's own tools, and the one an agent finds its tools with. Cursor names a tool of an MCP server
/// without its server.
fn is_own(name: &str) -> bool {
    use crate::mcp::called::{REPORT, SIX};
    name == "ToolSearch"
        || name.starts_with("mcp__lemonade__")
        || name
            .strip_prefix("MCP:")
            .is_some_and(|tool| tool == REPORT || SIX.contains(&tool))
}

/// Whether an agent only looks for something with a tool, or keeps a list of its own.
pub fn only_looks(name: &str) -> bool {
    is_own(name)
        || matches!(
            name,
            "WebFetch"
                | "WebSearch"
                | "web_search"
                | "webSearch"
                | "TodoWrite"
                | "TaskCreate"
                | "TaskUpdate"
                | "update_plan"
        )
}

/// A tool of another program: `mcp__<server>__<tool>` as `server: tool`.
fn used(name: &str) -> Coded {
    match name
        .strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"))
    {
        Some((server, tool)) => plain(&format!("{server}: {tool}")),
        None => plain(name),
    }
}

fn lines(detail: &Value) -> Option<Lines> {
    let count = |name: &str| detail[name].as_i64();
    count("added")
        .zip(count("removed"))
        .map(|(added, removed)| Lines { added, removed })
}

/// How many tests passed of those that ran, when the output says both. A project without a test has a
/// check that passed, and not 0 of 0.
pub(super) fn tests((passed, failed): (Option<i64>, Option<i64>)) -> Option<Tests> {
    let (passed, failed) = passed.zip(failed)?;
    let total = passed + failed;
    (total > 0).then_some(Tests { passed, total })
}

#[cfg(test)]
mod tests_of_lines {
    use super::*;

    #[test]
    fn a_text_is_one_line() {
        assert_eq!(line("\n  Fix   the\tdates\nand more"), "Fix the dates");
        assert_eq!(line(" \n"), "");
        let long = line(&"ä".repeat(300));
        assert_eq!((long.chars().count(), long.ends_with('…')), (200, true));
    }

    #[test]
    fn a_link_to_a_file_says_its_name() {
        for (text, said) in [
            (
                "Added [src/more.txt](/w/copies/cr-1/a/src/more.txt).",
                "Added src/more.txt.",
            ),
            (
                "See [the list](/w/src/list.txt#L12).",
                "See the list (list.txt).",
            ),
            ("[](file:///w/a%20b.txt)", "a%20b.txt"),
            (
                r"[a.ts](C:\w\src\a.ts:3:1) and [b](<C:/w/b c.ts>)",
                "a.ts and b (b c.ts)",
            ),
            (
                "[docs](https://example.com/a/b.txt) stay",
                "[docs](https://example.com/a/b.txt) stay",
            ),
            ("[one](src/one.txt)", "[one](src/one.txt)"),
            ("a[0](/w/x) f](/w/y) [z](/w/z", "a0 (x) f](/w/y) [z](/w/z"),
            (
                "날짜 [목록](/w/목록.txt)을 봐요",
                "날짜 목록 (목록.txt)을 봐요",
            ),
        ] {
            assert_eq!(written(text).text, said, "{text}");
        }
    }

    #[test]
    fn a_path_outside_the_project_is_no_file_of_it() {
        for outside in [
            "",
            "../x",
            "a/../../x",
            "/etc/hosts",
            "~/x",
            r"C:\x",
            r"..\x",
        ] {
            assert!(!is_inside(outside), "{outside}");
        }
        for path in ["x", "src/a b.ts", ".github/x", "src/..x"] {
            assert!(is_inside(path), "{path}");
        }
    }

    #[test]
    fn a_check_says_how_many_tests_passed_when_its_output_says_both() {
        assert_eq!(
            tests((Some(3), Some(1))),
            Some(Tests {
                passed: 3,
                total: 4
            })
        );
        assert_eq!(tests((None, Some(1))), None);
        assert_eq!(tests((None, None)), None);
        assert_eq!(tests((Some(0), Some(0))), None);
    }
}
