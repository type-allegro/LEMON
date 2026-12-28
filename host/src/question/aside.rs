//! The questions an agent asks while it goes on working (docs/desktop.md section 7.4): the tool
//! `request_user_input_async` of Codex.
//!
//! Codex writes them as a message of the agent and takes the answers as a message of the person, so
//! this module knows both forms. The parser of its stream (`session::codex`) reads them, for the
//! rollout and the daemon as well, in the host of a window only.
//!
//! Each question is a row of `questions` whose call is over (`waits::asked_aside`), so that its session
//! waits for nobody. `asides` (`approval::asks::TABLES`) has what only they need: the call that asked, by
//! which a question that two channels tell is stored once, and the way of the answer. The questions of
//! one call are one request with the ID of the first one, also after that one was answered.
use super::{Answer, Ask, Choice, Question, bad, changed, insert, load, next_seq, own_words};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    app::model::agent_name,
    approval::{
        asks, record,
        waits::{self, Why},
    },
    coded::Coded,
    journal::{Journal, Shared, internal},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    thread,
    time::{Duration, Instant},
};

const TOOL: &str = "request_user_input_async";
const OPENS: &str = "<send_user_message_question_reply>";
const CLOSES: &str = "</send_user_message_question_reply>";

/// How long the same command waits for the answer of the one that runs: longer than an agent has to
/// take a message.
const LONGEST: Duration = Duration::from_secs(40);

// ------------------------------------------------------------------------------ how Codex writes it

/// The questions of one call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asked {
    pub call: String,
    /// All of them as the one text Codex shows.
    pub text: String,
    pub questions: Vec<Asks>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asks {
    pub text: String,
    /// Empty where the person writes the answer.
    pub options: Vec<String>,
}

/// The answer to one question in a message of the person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub call: String,
    pub place: i64,
    pub answer: String,
}

/// The questions in an `agentMessage`, `None` for every other message of the agent and for a set that
/// cannot be shown whole.
pub fn asked_in(item: &Value) -> Option<Asked> {
    if item["delivery"] != "async" {
        return None;
    }
    let questions = item["questions"]
        .as_array()?
        .iter()
        .map(|question| {
            let text = question["title"].as_str()?;
            let options = match &question["options"] {
                Value::Null => Vec::new(),
                options => options
                    .as_array()?
                    .iter()
                    .map(|option| option.as_str().map(str::to_owned))
                    .collect::<Option<_>>()?,
            };
            (!text.trim().is_empty()).then(|| Asks {
                text: text.to_owned(),
                options,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    (!questions.is_empty()).then_some(Asked {
        call: item["id"].as_str()?.to_owned(),
        text: item["text"].as_str().unwrap_or("").to_owned(),
        questions,
    })
}

/// An answer as it stands in the message, its names in the order of the terminal.
#[derive(Serialize, Deserialize)]
struct Line {
    answer: String,
    question: String,
    #[serde(rename = "questionItemId")]
    item: String,
}

/// The answers in a message of the person, `None` when it is an ordinary one.
pub fn replies_in(text: &str) -> Option<Vec<Reply>> {
    let list = text.trim().strip_prefix(OPENS)?.strip_suffix(CLOSES)?;
    let lines: Vec<Line> = serde_json::from_str(list).ok()?;
    let replies = lines
        .into_iter()
        .map(|line| {
            let (tool, call, place): (String, String, u32) =
                serde_json::from_str(&line.item).ok()?;
            (tool == TOOL).then_some(Reply {
                call,
                place: i64::from(place),
                answer: line.answer,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    (!replies.is_empty()).then_some(replies)
}

/// The message that hands the agent the answers, as the terminal writes it.
fn message_of(answers: &[(&Row, String)]) -> Result<String> {
    let lines = answers
        .iter()
        .map(|(row, answer)| {
            Ok(Line {
                answer: answer.clone(),
                question: row.title.as_ref().unwrap_or(&row.question.question).clone(),
                item: serde_json::to_string(&(TOOL, &row.call, row.place))?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(format!(
        "{OPENS}\n{}\n{CLOSES}",
        serde_json::to_string(&lines)?
    ))
}

/// A question and its answer, as they read wherever the answer is shown.
pub(crate) fn said(question: &str, answer: &str) -> String {
    let line = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    format!("{} {}", line(question), line(answer))
}

// ------------------------------------------------------------------------------ the rows

/// Where a question was answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum By {
    Window,
    Terminal,
}

impl By {
    fn word(self) -> &'static str {
        match self {
            By::Window => "window",
            By::Terminal => "terminal",
        }
    }
}

/// A question of a request.
struct Row {
    question: Question,
    call: String,
    place: i64,
    /// The words of the agent, where the question has others.
    title: Option<String>,
    change: Option<String>,
    sending: bool,
}

/// What the request and the events of such a question need.
pub(crate) struct Aside {
    pub request: String,
    pub by: By,
    /// When it was answered.
    pub told: Option<i64>,
}

fn by_of(word: Option<String>) -> By {
    match word.as_deref() {
        Some("terminal") => By::Terminal,
        _ => By::Window,
    }
}

/// `None` for a question the agent waits for.
pub(crate) fn of(c: &Connection, id: &str) -> Result<Option<Aside>> {
    Ok(
        c.prepare_cached("SELECT request, by, told FROM asides WHERE id=?1")?
            .query_row([id], |r| {
                Ok(Aside {
                    request: r.get(0)?,
                    by: by_of(r.get(1)?),
                    told: r.get(2)?,
                })
            })
            .optional()?,
    )
}

/// The questions of a request in their order.
fn rows(c: &Connection, request: &str) -> Result<Vec<Row>> {
    type Kept = (String, String, i64, Option<String>, Option<String>, bool);
    let kept: Vec<Kept> = c
        .prepare_cached(
            "SELECT id, call, place, title, change, sending FROM asides
             WHERE request=?1 ORDER BY place",
        )?
        .query_map([request], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut rows = Vec::with_capacity(kept.len());
    for (id, call, place, title, change, sending) in kept {
        if let Some(question) = load(c, &id)? {
            rows.push(Row {
                question,
                call,
                place,
                title,
                change,
                sending,
            });
        }
    }
    Ok(rows)
}

/// The questions the request `id` shows: those that are open, else those that ended last, with when
/// that was.
pub(crate) fn shown(c: &Connection, id: &str) -> Result<(Vec<Question>, Option<i64>)> {
    let mut open = Vec::new();
    let mut over: Vec<(i64, Question)> = Vec::new();
    for question in rows(c, id)?.into_iter().map(|row| row.question) {
        if question.state == "pending" {
            open.push(question);
            continue;
        }
        let ended: Option<i64> = c
            .prepare_cached("SELECT answered FROM questions WHERE id=?1")?
            .query_row([&question.id], |r| r.get(0))?;
        over.push((ended.unwrap_or(question.asked), question));
    }
    if !open.is_empty() {
        return Ok((open, None));
    }
    let last = over.iter().map(|(at, _)| *at).max();
    let ended = over.into_iter().filter(|(at, _)| Some(*at) == last);
    Ok((ended.map(|(_, question)| question).collect(), last))
}

/// Stores the questions of a call that `session` told of at `at`, once whichever channel told first. The
/// rollout has the moment itself, the daemon's is when LEMON heard of it.
pub(crate) fn ask(c: &Connection, session: i64, at: i64, asked: &Asked) -> Result<()> {
    let known = c
        .prepare_cached("SELECT 1 FROM asides WHERE session=?1 AND call=?2")?
        .exists(params![session, asked.call])?;
    if known {
        c.prepare_cached(
            "UPDATE questions SET asked=?3, seq=?4 WHERE asked>?3
               AND id IN (SELECT id FROM asides WHERE session=?1 AND call=?2)",
        )?
        .execute(params![session, asked.call, at, next_seq(c)?])?;
        return Ok(());
    }
    let workspace: String = c
        .prepare_cached("SELECT workspace FROM sessions WHERE id=?1")?
        .query_row([session], |r| r.get(0))?;
    let episode: Option<i64> = c
        .prepare_cached(
            "SELECT id FROM episodes WHERE session=?1 AND started<=?2
             ORDER BY started DESC, id DESC LIMIT 1",
        )?
        .query_row([session, at], |r| r.get(0))
        .optional()?;
    let mut request: Option<String> = None;
    let mut known = HashSet::new();
    for (place, asks) in (0_i64..).zip(&asked.questions) {
        let question = own_words(&mut known, &asks.text);
        let title = (question != asks.text).then_some(&asks.text);
        let ask = Ask {
            question,
            options: asks
                .options
                .iter()
                .map(|label| Choice {
                    label: label.clone(),
                    value: String::new(),
                    about: None,
                })
                .collect(),
            ..Ask::default()
        };
        let id = insert(c, &workspace, session, episode, &ask, at)?.id;
        waits::asked_aside(c, &id, session, &asked.call)?;
        let request: &String = request.get_or_insert_with(|| id.clone());
        c.prepare_cached(
            "INSERT INTO asides(id, request, session, call, place, title)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?
        .execute(params![id, request, session, asked.call, place, title])?;
    }
    Ok(())
}

/// The person's answers in a message of `session` at `at` close the questions they name. False when none
/// of them is one of the session: the message is an ordinary one then.
pub(crate) fn reply(c: &Connection, session: i64, at: i64, replies: &[Reply]) -> Result<bool> {
    let mut ours = false;
    for reply in replies {
        type Found = (String, Option<String>, Option<i64>);
        let found: Option<Found> = c
            .prepare_cached(
                "SELECT id, given, sent FROM asides WHERE session=?1 AND call=?2 AND place=?3",
            )?
            .query_row(params![session, reply.call, reply.place], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        let Some((id, given, sent)) = found else {
            continue;
        };
        ours = true;
        // The agent repeats what the window sent it. The answer was given before that, and before
        // anything the agent says to it.
        let (by, told) = if given.as_deref() == Some(&reply.answer) {
            (By::Window, sent.map_or(at, |sent| sent.min(at)))
        } else {
            (By::Terminal, at)
        };
        answered(c, &id, &reply.answer, by, told, told)?;
    }
    if ours {
        go_on(c, session, at)?;
    }
    Ok(ours)
}

/// An answer that came after the turn begins one: the agent works again, for the instruction it had.
fn go_on(c: &Connection, session: i64, at: i64) -> Result<()> {
    let last: Option<(i64, i64, Option<i64>)> = c
        .prepare_cached(
            "SELECT id, started, CASE WHEN state<>'running' THEN COALESCE(ended, started) END
             FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1",
        )?
        .query_row([session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((episode, started, Some(ended))) = last else {
        return Ok(());
    };
    if at < started.max(ended) {
        return Ok(());
    }
    let seq = next_seq(c)?;
    c.prepare_cached(
        "UPDATE episodes SET state='running', ended=NULL, cut=NULL, seq=?2 WHERE id=?1",
    )?
    .execute([episode, seq])?;
    c.prepare_cached(
        "UPDATE sessions SET state=CASE WHEN state='idle' THEN 'running' ELSE state END,
           updated=MAX(updated, ?2), seq=?3 WHERE id=?1",
    )?
    .execute([session, at, seq])?;
    Ok(())
}

/// The question `id` has its answer, given at `at` and known since `known`: its card is on screen for a
/// moment from then on. One that ended without an answer takes a late one too: Codex hands it to the
/// agent all the same. A second answer changes nothing.
fn answered(c: &Connection, id: &str, answer: &str, by: By, at: i64, known: i64) -> Result<()> {
    let Some(question) = load(c, id)?.filter(|question| question.state != "answered") else {
        return Ok(());
    };
    let option = question
        .options
        .iter()
        .position(|option| option.label == answer)
        .and_then(|place| i64::try_from(place).ok());
    c.prepare_cached(
        "UPDATE questions SET state='answered', answer=?2, option=?3, seq=?5,
           answered=CASE WHEN state='pending' THEN ?4 ELSE answered END WHERE id=?1",
    )?
    .execute(params![id, answer, option, known, next_seq(c)?])?;
    c.prepare_cached("UPDATE asides SET by=?2, told=?3 WHERE id=?1")?
        .execute(params![id, by.word(), at])?;
    c.prepare_cached("UPDATE sessions SET seq=?2 WHERE id=?1")?
        .execute(params![question.session, next_seq(c)?])?;
    let workspace: String = c
        .prepare_cached("SELECT workspace FROM questions WHERE id=?1")?
        .query_row([id], |r| r.get(0))?;
    let words = said(&question.question, answer);
    let summary = crate::coded!("event.line", json!({ "text": words }), words.clone());
    let subject = record::Subject {
        workspace: &workspace,
        session: question.session,
        episode: question.episode,
        id,
        decision: None,
        reply: None,
    };
    record::event_of(c, &subject, "decided", &summary, "person", None, at)?;
    Ok(())
}

// ------------------------------------------------------------------------------ how they end

/// Ends the open questions of `session` whose turn was over at `at`.
fn end_those_of_a_turn(c: &Connection, session: i64, at: i64) -> Result<()> {
    let ids: Vec<String> = c
        .prepare_cached(
            "SELECT a.id FROM asides a JOIN questions q ON q.id=a.id
             WHERE a.session=?1 AND a.over<=?2 AND q.state='pending' ORDER BY a.request, a.place",
        )?
        .query_map([session, at], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in ids {
        waits::end_question(c, &id, Why::Turn, at)?;
    }
    Ok(())
}

/// A turn of `session` ended at `at`. Outside the daemon the terminal takes its questions away with it;
/// LEMON can still hand the answer to an agent it reaches.
pub(crate) fn turn_over(c: &Connection, session: i64, at: i64) -> Result<()> {
    c.prepare_cached(
        "UPDATE asides SET over=MIN(COALESCE(over, ?2), ?2) WHERE session=?1
           AND EXISTS(SELECT 1 FROM questions q WHERE q.id=asides.id AND q.asked<=?2)",
    )?
    .execute([session, at])?;
    if reached(c, session)? {
        return Ok(());
    }
    end_those_of_a_turn(c, session, at)
}

/// The person wrote the agent something else at `at`. After the turn that asked they have gone on
/// without an answer.
pub(crate) fn wrote(c: &Connection, session: i64, at: i64) -> Result<()> {
    end_those_of_a_turn(c, session, at)
}

/// Whether LEMON can hand the agent of `session` a message.
fn reached(c: &Connection, session: i64) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT COALESCE(control, '') IN ('driven', 'attached') FROM sessions WHERE id=?1",
    )?
    .query_row([session], |r| r.get(0))
    .optional()?
    .unwrap_or(false))
}

/// The open questions of conversations that ended, by the rule of the window's list (`app::state`). That
/// the daemon is gone, or the host that led the session, ends no conversation by itself.
pub(crate) fn of_ended(c: &Connection) -> Result<Vec<String>> {
    Ok(c.prepare_cached(
        "SELECT a.id FROM questions q JOIN asides a ON a.id=q.id JOIN sessions s ON s.id=a.session
         LEFT JOIN called k ON k.agent=s.actor AND k.conversation=s.agent_session
         WHERE q.state='pending' AND CASE
           WHEN k.agent IS NOT NULL THEN k.ended IS NOT NULL
           WHEN s.control='driven' AND json_extract(s.process, '$.state') IS NOT NULL
             THEN json_extract(s.process, '$.state') IN ('ended', 'failed', 'interrupted')
           ELSE s.state='ended' END",
    )?
    .query_map([], |r| r.get(0))?
    .collect::<rusqlite::Result<_>>()?)
}

/// No answer is on its way any more that an earlier host sent. Whether the agent took it is told by
/// its record.
pub(crate) fn left_by_host(c: &Connection) -> Result<()> {
    c.execute("UPDATE asides SET sending=0 WHERE sending=1", [])?;
    Ok(())
}

/// Why an answer comes too late, where the engine does not know it.
pub(crate) fn too_late(c: &Connection, id: &str) -> Result<Option<Coded>> {
    Ok(of(c, id)?
        .filter(|aside| aside.told.is_some() && aside.by == By::Terminal)
        .map(|_| asks::was_answered_there(agent_name("codex"))))
}

// ------------------------------------------------------------------------------ the answer

/// A message on its way to the agent.
struct Sending {
    session: i64,
    /// The questions it answers, each with its answer.
    answers: Vec<(String, String)>,
    text: String,
}

enum Begun {
    /// This command was done before.
    Done(Box<Question>),
    /// It runs now.
    Runs,
    Send(Sending),
}

/// `question.answer` for the request `request`: the answers go to the agent in one message. They are
/// stored first, and the questions close when the agent took them.
pub(super) fn answer(
    journal: &Shared,
    p: &Answer,
    fingerprint: &str,
    request: &str,
    now: i64,
) -> ApiResult<Question> {
    let until = Instant::now() + LONGEST;
    let sending = loop {
        match journal.with(|j| begin(j, p, fingerprint, request, now))? {
            Begun::Done(question) => return Ok(*question),
            Begun::Send(sending) => break sending,
            Begun::Runs if Instant::now() >= until => {
                return Err(crate::session::unconfirmed());
            }
            Begun::Runs => thread::sleep(Duration::from_millis(20)),
        }
    };
    let begun = Instant::now();
    let sent = crate::session::reply(journal, sending.session, &sending.text);
    let took = i64::try_from(begun.elapsed().as_millis()).unwrap_or(0);
    let error = sent.as_ref().err();
    let question = journal.with(|j| {
        j.transact(|c| settle(c, p, fingerprint, &sending, error, (now, now + took)))
            .map_err(internal)
    })?;
    changed();
    waits::of(journal.root()).changed();
    sent.map(|()| question)
}

fn begin(
    j: &mut Journal,
    p: &Answer,
    fingerprint: &str,
    request: &str,
    now: i64,
) -> ApiResult<Begun> {
    if let Some((_, stored, result)) = j.command_result(&p.change)? {
        if stored != fingerprint {
            return Err(fail(
                ErrorKind::Conflict,
                "The change ID was used with different content.",
            ));
        }
        if let Ok(said) = serde_json::from_value::<Coded>(result["refused"].clone()) {
            return Err(refuse(ErrorKind::Invalid, said));
        }
        return serde_json::from_value(result)
            .map(|question| Begun::Done(Box::new(question)))
            .map_err(internal);
    }
    let all = rows(j.db(), request).map_err(internal)?;
    let late = |row: &Row| waits::question_too_late(j.db(), &row.question.id, &row.question.state);
    if let Some(row) = all
        .iter()
        .find(|row| row.change.as_ref() == Some(&p.change))
    {
        return match row.question.state.as_str() {
            _ if row.sending => Ok(Begun::Runs),
            "answered" => Ok(Begun::Done(Box::new(row.question.clone()))),
            // The host that sent it ended before the agent said whether it took it.
            "pending" => Err(crate::session::unconfirmed()),
            _ => Err(late(row)),
        };
    }
    let answers = answers_of(&all, p, late)?;
    let session = answers[0].0.question.session;
    if !reached(j.db(), session).map_err(internal)? {
        return Err(refuse(
            ErrorKind::Stale,
            asks::is_asked_there(agent_name("codex")),
        ));
    }
    if answers.iter().any(|(row, _)| row.sending) {
        return Err(refuse(
            ErrorKind::Stale,
            crate::coded!(
                "approval.refused.answered",
                json!({}),
                "This question was already answered."
            ),
        ));
    }
    let text = message_of(&answers).map_err(internal)?;
    let answers: Vec<(String, String)> = answers
        .into_iter()
        .map(|(row, words)| (row.question.id.clone(), words))
        .collect();
    j.transact(|c| {
        for (id, words) in &answers {
            c.prepare_cached(
                "UPDATE asides SET given=?2, change=?3, sent=?4, sending=1 WHERE id=?1",
            )?
            .execute(params![id, words, p.change, now])?;
        }
        Ok(())
    })
    .map_err(internal)?;
    Ok(Begun::Send(Sending {
        session,
        answers,
        text,
    }))
}

/// The open questions `p` answers, each with the words for the agent. When one of them is over, none is
/// answered: the person sees what became of it first.
fn answers_of<'a>(
    all: &'a [Row],
    p: &Answer,
    late: impl Fn(&Row) -> ApiError,
) -> ApiResult<Vec<(&'a Row, String)>> {
    let is_open = |row: &&Row| row.question.state == "pending";
    let mut answers = Vec::new();
    if let Some(given) = &p.answers {
        for (text, words) in given {
            let asked = || all.iter().filter(|row| row.question.question == *text);
            if !asked().any(|row| is_open(&row)) {
                return Err(match asked().next() {
                    Some(row) => late(row),
                    None => bad("That question does not exist."),
                });
            }
            answers.extend(asked().filter(is_open).map(|row| (row, words.clone())));
        }
        answers.sort_by_key(|(row, _)| row.place);
    } else {
        let mut open = all.iter().filter(is_open);
        let row = match (open.next(), open.next()) {
            (Some(row), None) => row,
            (Some(_), Some(_)) => return Err(bad("Give the answers to all questions.")),
            (None, _) => {
                let last = all.iter().max_by_key(|row| row.question.seq);
                return Err(last.map_or_else(|| bad("That question does not exist."), late));
            }
        };
        let words = match p.option {
            Some(option) => usize::try_from(option)
                .ok()
                .and_then(|option| row.question.options.get(option))
                .map(|option| option.label.clone())
                .ok_or_else(|| bad("That option does not exist."))?,
            None => p.answer.clone().unwrap_or_default(),
        };
        answers.push((row, words));
    }
    if answers.is_empty() || answers.iter().any(|(_, words)| words.trim().is_empty()) {
        return Err(bad("An answer needs words."));
    }
    Ok(answers)
}

/// What became of the message that was sent at `now`, which is `known` since: taken, or refused with
/// `error`. Whether the agent took one it did not confirm is not known: the questions stay open until
/// its record tells, and the same command never sends it again.
fn settle(
    c: &Connection,
    p: &Answer,
    fingerprint: &str,
    sending: &Sending,
    error: Option<&ApiError>,
    (now, known): (i64, i64),
) -> Result<Question> {
    let unconfirmed = error
        .and_then(|error| error.coded.as_ref())
        .filter(|said| said.code == "session.refused.unanswered");
    let refused = error.is_some() && unconfirmed.is_none();
    for (id, words) in &sending.answers {
        if error.is_none() {
            answered(c, id, words, By::Window, now, known)?;
        }
        c.prepare_cached(
            "UPDATE asides SET sending=0, given=CASE WHEN ?2 THEN NULL ELSE given END,
               change=CASE WHEN ?2 THEN NULL ELSE change END WHERE id=?1",
        )?
        .execute(params![id, refused])?;
    }
    let first = &sending.answers[0].0;
    let question = load(c, first)?.ok_or_else(|| anyhow::anyhow!("question vanished"))?;
    if !refused {
        let result = match unconfirmed {
            Some(said) => json!({ "refused": said }),
            None => serde_json::to_value(&question)?,
        };
        c.execute(
            "INSERT INTO commands(change, method, digest, result, at)
             VALUES (?1, 'question.answer', ?2, ?3, ?4)",
            params![p.change, fingerprint, result.to_string(), now],
        )?;
    }
    Ok(question)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALL: &str = "call_1";

    fn item(questions: &Value) -> Value {
        json!({"type": "agentMessage", "id": CALL, "text": "Which color?\n- Red\n- Blue",
            "phase": "final_answer", "delivery": "async", "questions": questions})
    }

    #[test]
    fn an_agent_message_with_questions_is_no_message() {
        let asked = asked_in(&item(&json!([
            {"title": "Which color?", "options": ["Red", "Blue"]},
            {"title": "Which name?", "options": null},
            {"title": "Which place?"},
        ])))
        .unwrap();
        assert_eq!(asked.call, CALL);
        let read: Vec<(&str, usize)> = asked
            .questions
            .iter()
            .map(|asks| (asks.text.as_str(), asks.options.len()))
            .collect();
        assert_eq!(
            read,
            [("Which color?", 2), ("Which name?", 0), ("Which place?", 0)]
        );
    }

    #[test]
    fn what_cannot_be_shown_whole_stays_a_message() {
        for questions in [
            json!(null),
            json!([]),
            json!([{"title": " "}]),
            json!([{"options": ["Red"]}]),
            json!([{"title": "Which color?", "options": "Red"}]),
            json!([{"title": "Which color?", "options": [{"id": 1}]}]),
        ] {
            assert_eq!(asked_in(&item(&questions)), None, "{questions}");
        }
        let mut other = item(&json!([{"title": "Which color?"}]));
        other["delivery"] = Value::Null;
        assert_eq!(asked_in(&other), None);
    }

    #[test]
    fn a_reply_reads_with_and_without_blanks() {
        let id = r#"[\"request_user_input_async\",\"call_1\",1]"#;
        let expected = [Reply {
            call: CALL.to_owned(),
            place: 1,
            answer: "Blue".to_owned(),
        }];
        for list in [
            format!(r#"[{{"answer":"Blue","question":"Which color?","questionItemId":"{id}"}}]"#),
            format!(
                r#"[ {{"question": "Which color?", "answer": "Blue", "questionItemId": "{id}"}} ]"#
            ),
        ] {
            let text = format!("{OPENS}\n{list}\n{CLOSES}");
            assert_eq!(replies_in(&text).as_deref(), Some(&expected[..]), "{text}");
        }
    }

    #[test]
    fn a_text_that_only_looks_like_a_reply_is_an_ordinary_one() {
        let line = |id: &str| {
            json!([{"answer": "Blue", "question": "Which color?", "questionItemId": id}])
                .to_string()
        };
        let ours = line(r#"["request_user_input_async","call_1",0]"#);
        assert!(replies_in(&format!("{OPENS}\n{ours}\n{CLOSES}")).is_some());
        for text in [
            format!("{OPENS}\n{ours}\n"),
            format!("{ours}\n{CLOSES}"),
            format!("Look: {OPENS}\n{ours}\n{CLOSES}"),
            format!("{OPENS}\nBlue\n{CLOSES}"),
            format!("{OPENS}\n[]\n{CLOSES}"),
            format!("{OPENS}\n{}\n{CLOSES}", line("call_1")),
            format!(
                "{OPENS}\n{}\n{CLOSES}",
                line(r#"["other_tool","call_1",0]"#)
            ),
            format!(
                "{OPENS}\n{}\n{CLOSES}",
                line(r#"["request_user_input_async","call_1",-1]"#)
            ),
        ] {
            assert_eq!(replies_in(&text), None, "{text}");
        }
    }

    #[test]
    fn the_message_is_the_one_of_the_terminal() {
        let row = |place: i64, question: &str| Row {
            question: Question {
                id: format!("q-{place}"),
                session: 1,
                episode: None,
                question: question.to_owned(),
                options: Vec::new(),
                fallback: None,
                why: None,
                key: None,
                state: "pending".to_owned(),
                answer: None,
                option: None,
                decision: None,
                asked: 1,
                seq: 1,
            },
            call: CALL.to_owned(),
            place,
            title: None,
            change: None,
            sending: false,
        };
        let (color, name) = (row(0, "Which color?"), row(1, "Which name?"));
        let answers = [
            (&color, "Blue".to_owned()),
            (&name, "a \"lemon\"".to_owned()),
        ];
        let text = message_of(&answers).unwrap();
        assert_eq!(
            text,
            concat!(
                "<send_user_message_question_reply>\n",
                r#"[{"answer":"Blue","question":"Which color?","#,
                r#""questionItemId":"[\"request_user_input_async\",\"call_1\",0]"},"#,
                r#"{"answer":"a \"lemon\"","question":"Which name?","#,
                r#""questionItemId":"[\"request_user_input_async\",\"call_1\",1]"}]"#,
                "\n</send_user_message_question_reply>"
            )
        );
        let read = replies_in(&text).unwrap();
        assert_eq!((read[1].place, read[1].answer.as_str()), (1, "a \"lemon\""));
        assert_eq!(said("Which\n color?", "Blue "), "Which color? Blue");
    }
}
