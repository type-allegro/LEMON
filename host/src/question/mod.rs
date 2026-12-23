//! Questions agents ask with `ask_decision` (docs/extension.md section 10.3): the `Question`
//! record, `question.answer`, `question.list` and the internal `question.wait` that the MCP
//! server holds open.
//!
//! A question lives in the journal's `questions` table, so a restart of the host keeps it. A
//! blocking call wakes through one process-wide generation counter: whoever changes a question
//! calls `changed()`, and a waiter re-reads the rows (never trusts the wake-up for the answer).
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    approval::waits,
    domain::{digest, valid_id},
    journal::{DecideParams, Shared, internal},
    rpc::call,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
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

/// What hears of a question the person answered or dismissed: the approvals module answers the
/// Codex server request a question stands for (docs/extension.md sections 7.3 and 10.3).
pub trait Closed: Send + Sync {
    fn closed(&self, question: &Question);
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

fn tell(root: &Path, question: &Question) {
    let found: Vec<Arc<dyn Closed>> = LISTENERS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .filter(|(r, _)| r == root)
        .filter_map(|(_, l)| l.upgrade())
        .collect();
    for listener in found {
        listener.closed(question);
    }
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
    let given =
        usize::from(p.answer.is_some()) + usize::from(p.option.is_some()) + usize::from(p.dismiss);
    if given != 1 {
        return Err(bad("Give an answer, an option, or dismiss the question."));
    }
    if p.answer
        .as_deref()
        .is_some_and(|a| a.chars().count() > 8000)
    {
        return Err(refuse(
            ErrorKind::Invalid,
            crate::coded!(
                "approval.refused.answerLong",
                json!({ "max": 8000 }),
                "The answer must be at most 8000 characters."
            ),
        ));
    }
    let fingerprint = digest(
        json!([p.question, p.answer, p.option, p.dismiss])
            .to_string()
            .as_bytes(),
    );
    let result = journal.with(|j| {
        let stored: Option<(String, String)> = j
            .db()
            .query_row(
                "SELECT digest, result FROM commands WHERE change=?1",
                [&p.change],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(internal)?;
        if let Some((found, result)) = stored {
            if found != fingerprint {
                return Err(fail(
                    ErrorKind::Conflict,
                    "The change ID was used with different content.",
                ));
            }
            return serde_json::from_str::<Question>(&result)
                .map(|q| (q, false))
                .map_err(internal);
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
        let done = j
            .transact(|c| {
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE questions SET state=?2, answer=?3, option=?4, decision=?5,
                       answered=?6, seq=?7 WHERE id=?1",
                    params![question.id, state, text, option, decision, now, seq],
                )?;
                c.execute(
                    "UPDATE sessions SET seq=?2 WHERE id=?1",
                    params![question.session, next_seq(c)?],
                )?;
                let done = load(c, &question.id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
                waits::question_answered(c, &workspace, &done, now)?;
                c.execute(
                    "INSERT INTO commands(change, method, digest, result, at)
                     VALUES (?1, 'question.answer', ?2, ?3, ?4)",
                    params![p.change, fingerprint, serde_json::to_string(&done)?, now],
                )?;
                Ok(done)
            })
            .map_err(internal)?;
        Ok((done, true))
    })?;
    changed();
    let (question, fresh) = result;
    if fresh {
        tell(journal.root(), &question);
    }
    Ok(question)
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

fn wait(journal: &Shared, p: &Wait) -> ApiResult<Value> {
    if p.ids.is_empty() || p.ids.len() > 64 {
        return Err(bad("Give 1 to 64 question IDs."));
    }
    if p.timeout_ms > LONGEST_WAIT_MS {
        return Err(bad("timeoutMs must be 0 to 20000."));
    }
    let deadline = Instant::now() + Duration::from_millis(p.timeout_ms);
    let _held = waits::of(journal.root()).hold(&p.ids);
    loop {
        let seen = *GENERATION.lock().unwrap_or_else(PoisonError::into_inner);
        let answered = journal.with(|j| {
            let mut out = Vec::new();
            for id in &p.ids {
                let found = load(j.db(), id).map_err(internal)?;
                if let Some(question) = found
                    && question.state != "pending"
                {
                    out.push(question);
                }
            }
            Ok(out)
        })?;
        let left = deadline.saturating_duration_since(Instant::now());
        if !answered.is_empty() || left.is_zero() {
            return Ok(json!({ "answered": answered }));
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
