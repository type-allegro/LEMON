//! Questions agents ask with `ask_decision` (docs/extension.md section 10.3): the `Question`
//! record, `question.answer`, `question.list` and the internal `question.wait` that the MCP
//! server holds open.
//!
//! A question lives in the journal's `questions` table, so a restart of the host keeps it. A
//! blocking call wakes through one process-wide generation counter: whoever changes a question
//! calls `changed()`, and a waiter re-reads the rows (never trusts the wake-up for the answer).
pub(crate) mod aside;

use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    approval::waits,
    domain::{digest, valid_id},
    journal::{DecideParams, Journal, Shared, internal},
    rpc::call,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, PoisonError, Weak},
    time::{Duration, Instant},
};

/// One option of a question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub label: String,
    #[serde(default)]
    pub value: String,
    /// What the agent says of it, where that is not what it gets as the answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
}

/// `Question` of section 22.2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Question {
    pub id: String,
    pub session: i64,
    pub episode: Option<i64>,
    pub question: String,
    pub options: Vec<Choice>,
    #[serde(rename = "default")]
    pub fallback: Option<String>,
    pub why: Option<String>,
    pub key: Option<String>,
    pub state: String,
    pub answer: Option<String>,
    pub option: Option<i64>,
    pub decision: Option<i64>,
    /// When the agent asked it: the person sees how long it waits.
    #[serde(default)]
    pub asked: i64,
    pub seq: i64,
}

/// What `ask_decision` stores.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Ask {
    pub question: String,
    pub options: Vec<Choice>,
    pub fallback: Option<String>,
    pub why: Option<String>,
    pub key: Option<String>,
    /// Codex marked the answer as a secret: it goes to Codex and stands in no timeline.
    pub secret: bool,
}

impl Ask {
    /// The question of validated `ask_decision` arguments.
    pub fn of(arguments: &Value) -> Self {
        let text = |name: &str| {
            arguments
                .get(name)
                .and_then(Value::as_str)
                .map(str::to_owned)
        };
        Self {
            question: text("question").unwrap_or_default(),
            options: arguments
                .get("options")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .map(|o| Choice {
                            label: o["label"].as_str().unwrap_or("").to_owned(),
                            value: o["value"].as_str().unwrap_or("").to_owned(),
                            about: None,
                        })
                        .collect()
                })
                .unwrap_or_default(),
            fallback: text("default"),
            why: text("why").filter(|why| !why.is_empty()),
            key: text("key"),
            secret: false,
        }
    }
}

/// What this module keeps while the host runs: nothing but the journal's rows.
pub struct Questions {}

impl Questions {
    pub fn new(_root: &Path) -> Questions {
        Questions {}
    }
}

static GENERATION: Mutex<u64> = Mutex::new(0);
static WAKE: Condvar = Condvar::new();

/// Wakes every holder of `question.wait`.
pub fn changed() {
    *GENERATION.lock().unwrap_or_else(PoisonError::into_inner) += 1;
    WAKE.notify_all();
}

/// What hears of the questions the person answered or dismissed at once: the approvals module answers
/// the Codex server request they stand for (docs/extension.md sections 7.3 and 10.3).
pub trait Closed: Send + Sync {
    /// The person answers `question` now. It is ended here when nobody waits for it any more, and an
    /// error refuses the answer. Returns how many milliseconds passed until that was known.
    fn asked(&self, question: &str) -> ApiResult<i64>;
    fn closed(&self, questions: &[Question]);
}

/// The listeners of each host root in this process.
static LISTENERS: Mutex<Vec<(PathBuf, Weak<dyn Closed>)>> = Mutex::new(Vec::new());

/// Tells `listener` of every question of the host of `root` that the person answers or
/// dismisses, for as long as the listener lives.
pub fn listen(root: &Path, listener: &Arc<dyn Closed>) {
    let mut all = LISTENERS.lock().unwrap_or_else(PoisonError::into_inner);
    all.retain(|(_, l)| l.strong_count() > 0);
    all.push((root.to_path_buf(), Arc::downgrade(listener)));
}

fn listeners(root: &Path) -> Vec<Arc<dyn Closed>> {
    LISTENERS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .filter(|(r, _)| r == root)
        .filter_map(|(_, l)| l.upgrade())
        .collect()
}

fn tell(root: &Path, questions: &[Question]) {
    for listener in listeners(root) {
        listener.closed(questions);
    }
}

/// `words`, with a number when another question of the same request has them already: the answer goes
/// by the words of its question (docs/desktop.md section 7.4). `known` has those of the ones before it.
pub(crate) fn own_words(known: &mut HashSet<String>, words: &str) -> String {
    let mut own = words.to_owned();
    let mut number = 1;
    while !known.insert(own.clone()) {
        number += 1;
        own = format!("{words} ({number})");
    }
    own
}

const COLUMNS: &str = "id, session, episode, question, options, default_value, why, key, state, \
                       answer, option, decision, asked, seq";

fn question_row(r: &Row<'_>) -> rusqlite::Result<Question> {
    let options: String = r.get(4)?;
    Ok(Question {
        id: r.get(0)?,
        session: r.get(1)?,
        episode: r.get(2)?,
        question: r.get(3)?,
        options: serde_json::from_str(&options).unwrap_or_default(),
        fallback: r.get(5)?,
        why: r.get(6)?,
        key: r.get(7)?,
        state: r.get(8)?,
        answer: r.get(9)?,
        option: r.get(10)?,
        decision: r.get(11)?,
        asked: r.get(12)?,
        seq: r.get(13)?,
    })
}

/// The question of an ID.
pub fn load(c: &Connection, id: &str) -> Result<Option<Question>> {
    Ok(c.query_row(
        &format!("SELECT {COLUMNS} FROM questions WHERE id=?1"),
        [id],
        question_row,
    )
    .optional()?)
}

fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Stores a pending question of `session` (section 10.3).
pub fn insert(
    c: &Connection,
    workspace: &str,
    session: i64,
    episode: Option<i64>,
    ask: &Ask,
    at: i64,
) -> Result<Question> {
    let seq = next_seq(c)?;
    let id = format!("q-{seq}");
    c.execute(
        "INSERT INTO questions(id, workspace, session, episode, question, options, default_value,
           why, key, state, answer, option, decision, asked, answered, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', NULL, NULL, NULL, ?10, NULL, ?11)",
        params![
            id,
            workspace,
            session,
            episode,
            ask.question,
            serde_json::to_string(&ask.options)?,
            ask.fallback,
            ask.why,
            ask.key,
            at,
            seq
        ],
    )?;
    c.execute(
        "UPDATE sessions SET seq=?2 WHERE id=?1",
        params![session, next_seq(c)?],
    )?;
    load(c, &id)?.ok_or_else(|| anyhow::anyhow!("question vanished"))
}

/// Ends a pending question with `state` (`cancelled` or `expired`), the row alone: `waits` adds
/// the reason and the timeline event. Returns whether it was pending.
pub(crate) fn close(c: &Connection, id: &str, state: &str, at: i64) -> Result<bool> {
    let seq = next_seq(c)?;
    let n = c.execute(
        "UPDATE questions SET state=?2, answered=?3, seq=?4 WHERE id=?1 AND state='pending'",
        params![id, state, at, seq],
    )?;
    Ok(n == 1)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    question: String,
    answer: Option<String>,
    option: Option<i64>,
    /// The answers to all questions of one request, by the text of the question.
    #[serde(default)]
    answers: Option<BTreeMap<String, String>>,
    #[serde(default)]
    dismiss: bool,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    workspace: Option<String>,
    state: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Wait {
    ids: Vec<String>,
    timeout_ms: u64,
}

const STATES: [&str; 5] = ["pending", "answered", "dismissed", "cancelled", "expired"];

fn bad(message: &str) -> crate::api::ApiError {
    fail(ErrorKind::Invalid, message)
}

/// `question.answer`: the person's answer, an option or a dismissal. Repeating a `change` with the
/// same params returns the stored result; with other params it is a conflict.
fn answer(journal: &Shared, p: &Answer, now: i64) -> ApiResult<Question> {
    if !valid_id(&p.change) {
        return Err(bad("The change ID is not valid."));
    }
    let given = usize::from(p.answer.is_some())
        + usize::from(p.option.is_some())
        + usize::from(p.answers.is_some())
        + usize::from(p.dismiss);
    if given != 1 {
        return Err(bad("Give an answer, an option, or dismiss the question."));
    }
    let mut words = p
        .answer
        .iter()
        .chain(p.answers.iter().flatten().map(|(_, words)| words));
    if words.any(|words| words.chars().count() > 8000) {
        return Err(refuse(
            ErrorKind::Invalid,
            crate::coded!(
                "approval.refused.answerLong",
                json!({ "max": 8000 }),
                "The answer must be at most 8000 characters."
            ),
        ));
    }
    let mut now = now;
    for listener in listeners(journal.root()) {
        now += listener.asked(&p.question)?;
    }
    let mut asked = vec![
        json!(p.question),
        json!(p.answer),
        json!(p.option),
        json!(p.dismiss),
    ];
    asked.extend(p.answers.as_ref().map(|answers| json!(answers)));
    // Of an answer to a secret nothing is written down, not even what a guess could be held against
    // (docs/desktop.md section 7.4). The same change is the same answer there.
    let secret = journal.with(|j| waits::wants_a_secret(j.db(), &p.question).map_err(internal))?;
    if secret {
        asked = vec![json!(p.question), json!("secret"), json!(p.dismiss)];
    }
    let fingerprint = digest(Value::Array(asked).to_string().as_bytes());
    let aside = journal.with(|j| aside::of(j.db(), &p.question).map_err(internal))?;
    if let Some(aside) = aside {
        return aside::answer(journal, p, &fingerprint, &aside.request, now);
    }
    let asked = journal.with(|j| of_one_request(j.db(), &p.question).map_err(internal))?;
    // The window of the app has one card for all of them, which ends with the first answer. Without
    // the app each question is a card of its own (docs/extension.md section 10.3).
    if p.answers.is_some() || (journal.called_only() && asked.len() > 1) {
        return answer_together(journal, p, &asked, &fingerprint, now);
    }
    let (question, told) = journal.with(|j| {
        if let Some(before) = answered_before(j, &p.change, &fingerprint)? {
            return Ok((before, None));
        }
        let question = load(j.db(), &p.question)
            .map_err(internal)?
            .ok_or_else(|| {
                refuse(
                    ErrorKind::NotFound,
                    crate::coded!(
                        "approval.refused.unknownQuestion",
                        json!({}),
                        "LEMON does not know this question any more."
                    ),
                )
            })?;
        if question.state != "pending" {
            return Err(waits::question_too_late(
                j.db(),
                &question.id,
                &question.state,
            ));
        }
        let workspace: String = j
            .db()
            .query_row(
                "SELECT workspace FROM questions WHERE id=?1",
                [&question.id],
                |r| r.get(0),
            )
            .map_err(internal)?;
        // What the person chose, as the agent gets it.
        let (state, text, option) = if p.dismiss {
            ("dismissed", None, None)
        } else if let Some(index) = p.option {
            let choice = usize::try_from(index)
                .ok()
                .and_then(|i| question.options.get(i))
                .ok_or_else(|| bad("That option does not exist."))?;
            let value = if choice.value.is_empty() {
                choice.label.clone()
            } else {
                choice.value.clone()
            };
            ("answered", Some(value), Some(index))
        } else {
            ("answered", p.answer.clone(), None)
        };
        // An answer to a question with a key is a decision of the person (section 10.3).
        let decision = match (&question.key, &text) {
            (Some(key), Some(text)) if state == "answered" && !text.trim().is_empty() => {
                let rationale: String = format!("Answered {}", question.question)
                    .chars()
                    .take(8000)
                    .collect();
                let made = j.decide(
                    &DecideParams {
                        workspace: workspace.clone(),
                        change: format!("answer-{}", question.id),
                        action: "create".to_owned(),
                        id: None,
                        key: Some(key.clone()),
                        value: Some(text.clone()),
                        rationale: Some(rationale),
                        paths: None,
                    },
                    now,
                )?;
                Some(made.id)
            }
            _ => None,
        };
        let given = Given {
            state,
            text,
            option,
            decision,
        };
        let done = j
            .transact(|c| {
                let done = settle(c, &workspace, &question, &given, now)?;
                keep_answer(c, &p.change, &fingerprint, &done, now)?;
                Ok(done)
            })
            .map_err(internal)?;
        let told = given.of(&done);
        Ok((done, Some(told)))
    })?;
    changed();
    if let Some(told) = told {
        tell(journal.root(), &[told]);
    }
    Ok(question)
}

/// The answer that this change got before.
fn answered_before(j: &Journal, change: &str, fingerprint: &str) -> ApiResult<Option<Question>> {
    match j.command_result(change)? {
        None => Ok(None),
        Some((_, found, _)) if found != fingerprint => Err(fail(
            ErrorKind::Conflict,
            "The change ID was used with different content.",
        )),
        Some((.., result)) => serde_json::from_value(result).map(Some).map_err(internal),
    }
}

fn keep_answer(
    c: &Connection,
    change: &str,
    fingerprint: &str,
    done: &Question,
    now: i64,
) -> Result<()> {
    c.execute(
        "INSERT INTO commands(change, method, digest, result, at)
         VALUES (?1, 'question.answer', ?2, ?3, ?4)",
        params![change, fingerprint, serde_json::to_string(done)?, now],
    )?;
    Ok(())
}

/// What the person did with a question.
struct Given {
    state: &'static str,
    text: Option<String>,
    option: Option<i64>,
    decision: Option<i64>,
}

impl Given {
    /// The question `done` with this as its answer, which the journal does not have of a secret.
    fn of(&self, done: &Question) -> Question {
        Question {
            answer: self.text.clone(),
            ..done.clone()
        }
    }
}

/// Writes down what the person did with the open `question`, and tells the timeline. The answer to a
/// question that Codex marked as a secret goes to Codex and is written down nowhere
/// (docs/desktop.md section 7.4).
fn settle(
    c: &Connection,
    workspace: &str,
    question: &Question,
    given: &Given,
    now: i64,
) -> Result<Question> {
    let is_secret = waits::of_codex(c, &question.id)?.is_some_and(|(_, secret)| secret);
    c.execute(
        "UPDATE questions SET state=?2, answer=?3, option=?4, decision=?5, answered=?6, seq=?7
         WHERE id=?1",
        params![
            question.id,
            given.state,
            given.text.as_deref().filter(|_| !is_secret),
            given.option.filter(|_| !is_secret),
            given.decision,
            now,
            next_seq(c)?
        ],
    )?;
    c.execute(
        "UPDATE sessions SET seq=?2 WHERE id=?1",
        params![question.session, next_seq(c)?],
    )?;
    let done = load(c, &question.id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
    waits::question_answered(c, workspace, &done, now)?;
    Ok(done)
}

/// The questions of the request of Codex that `id` is one of, in their order; none for a question
/// that was asked another way.
fn of_one_request(c: &Connection, id: &str) -> Result<Vec<Question>> {
    let Some((first, _)) = waits::of_codex(c, id)? else {
        return Ok(Vec::new());
    };
    let mut asked = Vec::new();
    for id in waits::asked_with(c, &first)? {
        asked.extend(load(c, &id)?);
    }
    Ok(asked)
}

/// `question.answer` for the questions `asked` in one request of Codex, which waits for them all
/// (docs/desktop.md section 7.4): every one is answered or dismissed, or none.
fn answer_together(
    journal: &Shared,
    p: &Answer,
    asked: &[Question],
    fingerprint: &str,
    now: i64,
) -> ApiResult<Question> {
    let (question, told) = journal.with(|j| {
        if let Some(before) = answered_before(j, &p.change, fingerprint)? {
            return Ok((before, None));
        }
        if asked.is_empty() {
            return Err(bad("Give the answer of this question."));
        }
        for question in asked {
            let state = load(j.db(), &question.id).map_err(internal)?;
            let state = state.map_or_else(|| "expired".to_owned(), |now| now.state);
            if state != "pending" {
                return Err(waits::question_too_late(j.db(), &question.id, &state));
            }
        }
        let is_known = |text: &String| asked.iter().any(|question| question.question == *text);
        let given: Option<Vec<Given>> =
            asked.iter().map(|question| given_to(question, p)).collect();
        let given = given
            .filter(|_| p.answers.iter().flat_map(BTreeMap::keys).all(is_known))
            .ok_or_else(|| bad("Give the answers to all questions."))?;
        let done = j
            .transact(|c| {
                let workspace: String = c.query_row(
                    "SELECT workspace FROM questions WHERE id=?1",
                    [&asked[0].id],
                    |r| r.get(0),
                )?;
                let mut done = Vec::with_capacity(asked.len());
                for (question, given) in asked.iter().zip(&given) {
                    done.push(settle(c, &workspace, question, given, now)?);
                }
                keep_answer(c, &p.change, fingerprint, &done[0], now)?;
                Ok(done)
            })
            .map_err(internal)?;
        let told = given.iter().zip(&done).map(|(given, done)| given.of(done));
        Ok((done[0].clone(), Some(told.collect::<Vec<_>>())))
    })?;
    changed();
    if let Some(told) = told {
        tell(journal.root(), &told);
    }
    Ok(question)
}

/// What `p` says to one of several questions; `None` when it says nothing to it.
fn given_to(question: &Question, p: &Answer) -> Option<Given> {
    let words = match &p.answers {
        Some(answers) => Some(
            answers
                .get(&question.question)
                .filter(|words| !words.trim().is_empty())?,
        ),
        None if p.dismiss => None,
        None => return None,
    };
    let place = words.and_then(|words| question.options.iter().position(|o| o.label == *words));
    Some(Given {
        state: if words.is_some() {
            "answered"
        } else {
            "dismissed"
        },
        text: words.cloned(),
        option: place.and_then(|place| i64::try_from(place).ok()),
        decision: None,
    })
}

fn list(journal: &Shared, p: &List) -> ApiResult<Value> {
    if let Some(state) = p.state.as_deref()
        && !STATES.contains(&state)
    {
        return Err(bad("Unknown state."));
    }
    journal.with(|j| {
        let mut stmt = j
            .db()
            .prepare(&format!(
                "SELECT {COLUMNS} FROM questions
                 WHERE (?1 IS NULL OR workspace=?1) AND (?2 IS NULL OR state=?2)
                 ORDER BY seq DESC LIMIT 500"
            ))
            .map_err(internal)?;
        let rows = stmt
            .query_map(params![p.workspace, p.state], question_row)
            .map_err(internal)?;
        let questions = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(internal)?;
        Ok(json!({ "questions": questions }))
    })
}

/// The longest one `question.wait` holds a request: a client times a request out after 30 s.
const LONGEST_WAIT_MS: u64 = 20_000;

/// Whether the conversation was started in the app: its host stays for it without a window, and the
/// next window has its questions.
fn is_of_the_app(c: &Connection, session: i64) -> Result<bool> {
    Ok(
        c.prepare_cached("SELECT 1 FROM sessions WHERE id=?1 AND origin='driven'")?
            .exists([session])?,
    )
}

/// `question.wait`: the questions of `ids` that are over, and in `leave` those nobody can answer any
/// more because the window was closed (docs/desktop.md section 8.5).
fn wait(journal: &Shared, p: &Wait) -> ApiResult<Value> {
    if p.ids.is_empty() || p.ids.len() > 64 {
        return Err(bad("Give 1 to 64 question IDs."));
    }
    if p.timeout_ms > LONGEST_WAIT_MS {
        return Err(bad("timeoutMs must be 0 to 20000."));
    }
    let deadline = Instant::now() + Duration::from_millis(p.timeout_ms);
    let waits = waits::of(journal.root());
    let _held = waits.hold(&p.ids);
    loop {
        let seen = *GENERATION.lock().unwrap_or_else(PoisonError::into_inner);
        // The host of the app outlives its window by some seconds, and by the work that was started
        // in it. Without the app nobody says whether somebody looks.
        let is_left = journal.called_only() && !waits.can_ask();
        let (answered, leave) = journal.with(|j| {
            let (mut answered, mut leave) = (Vec::new(), Vec::new());
            for id in &p.ids {
                let Some(question) = load(j.db(), id).map_err(internal)? else {
                    continue;
                };
                if question.state != "pending" {
                    answered.push(question);
                } else if is_left && !is_of_the_app(j.db(), question.session).map_err(internal)? {
                    leave.push(question.id);
                }
            }
            Ok((answered, leave))
        })?;
        let left = deadline.saturating_duration_since(Instant::now());
        if !answered.is_empty() || !leave.is_empty() || left.is_zero() {
            return Ok(json!({ "answered": answered, "leave": leave }));
        }
        let guard = GENERATION.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = WAKE
            .wait_timeout_while(guard, left.min(Duration::from_secs(1)), |g| *g == seen)
            .unwrap_or_else(PoisonError::into_inner);
    }
}

/// The params of each method (docs/extension.md section 22.1).
pub const METHODS: &[&str] = &["question.answer", "question.list", "question.wait"];

/// Answers one method of this module. `now` is the host clock in Unix milliseconds.
pub fn call_method(
    _question: &Questions,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    match method {
        "question.answer" => call(params, |p: Answer| answer(journal, &p, now)),
        "question.list" => call(params, |p: List| list(journal, &p)),
        "question.wait" => call(params, |p: Wait| wait(journal, &p)),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}
