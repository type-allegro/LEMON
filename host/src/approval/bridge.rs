//! Codex server requests of driven and attached sessions, and what a decision does to their
//! session (docs/extension.md sections 8.2, 8.3, 10.3 and 11.6).
//!
//! The session layer hands each request of a Codex process, and the transcript module each
//! request of a Codex session attached to the shared daemon, to [`Bridge::request`] after it
//! keeps the request pending; a worker thread stores it (and lets a rule answer an approval), so
//! neither reader waits for the journal. An approval becomes an `Approval`, a question a
//! `Question` of the question module. [`Driven`] is how this module reaches back: it answers the
//! JSON-RPC request, interrupts a turn and steers a running turn, through the agent's process or
//! through the daemon.
use super::{
    Approval, Incoming, Inner, describe, lock, now_ms, questions, reasons, record, store,
    waits::{self, Why},
};
use crate::{
    api::{ErrorKind, fail},
    journal::{Shared, internal},
    session::PendingRequest,
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::Path,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

/// What this module needs of the driven sessions. The session layer implements it.
pub trait Driven: Send + Sync {
    /// Answers the pending Codex server request `id` of `session` with `result` (JSON text).
    /// Returns false when it was no longer pending.
    fn answer(&self, session: i64, id: &Value, result: &str) -> bool;
    /// Interrupts the running turn of `session` (`session.interrupt`).
    fn interrupt(&self, session: i64) -> Result<(), String>;
    /// Sends `text` as a steer of the running turn of `session` (`turn/steer`), which starts an
    /// episode like any steer. `Ok(false)` when no turn runs: nothing was sent.
    fn steer(&self, session: i64, text: &str) -> Result<bool, String>;
    /// Whether `session` is a Codex session attached to the shared daemon (section 11.6): its
    /// TUI owns the process, so a deny-and-stop interrupts the turn with `turn/interrupt`.
    fn attached(&self, _session: i64) -> bool {
        false
    }
    /// `sessions` wait for the person now, and no other session does (section 7.1).
    fn waiting(&self, _sessions: &HashSet<i64>) {}
}

/// The Codex server requests that are approvals (section 8.3). An `mcpServer/elicitation/request`
/// that asks before a tool call of another server than LEMON's is one too (section 7.3).
pub const CODEX_METHODS: &[&str] = &[
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "execCommandApproval",
    "applyPatchApproval",
];

pub(crate) enum Job {
    Request {
        session: i64,
        request: PendingRequest,
    },
    Resolved {
        session: i64,
        id: Value,
    },
    /// A turn of a driven session ended.
    Turn {
        session: i64,
        end: TurnEnd,
    },
    /// The process of a driven session ended.
    Session {
        session: i64,
    },
    /// The tool call `call` of a driven session has its result; `stopped` when the person stopped
    /// its turn.
    Call {
        session: i64,
        call: String,
        stopped: bool,
    },
    /// The person answered or dismissed the question `id`.
    Question {
        id: String,
    },
    /// A request was stored, answered or ended.
    Changed,
}

/// What a turn of a driven session left unanswered when it ended (section 8.6). Only what is
/// certain to have ended is named: a background task's own calls go on.
#[derive(Debug, Clone, Default)]
pub struct TurnEnd {
    /// The JSON-RPC IDs of the Codex server requests of the turn.
    pub requests: Vec<Value>,
    /// The tool calls that got no result.
    pub calls: Vec<String>,
    /// The questions of the `ask_decision` calls that got no result, for an agent whose MCP calls
    /// carry no call ID (Codex).
    pub questions: Vec<String>,
}

/// What a driven session reports to this module. Cheap to clone; never blocks, except
/// `next_turn_text`, which reads the journal.
#[derive(Clone)]
pub struct Bridge {
    inner: Arc<Inner>,
    journal: Arc<Shared>,
    jobs: mpsc::Sender<Job>,
}

/// How often the worker looks for requests that nobody waits for any more.
const SWEEP: Duration = Duration::from_secs(1);

pub(crate) fn start(inner: &Arc<Inner>, journal: Arc<Shared>) -> Bridge {
    let (jobs, queue) = mpsc::channel::<Job>();
    let worker = Arc::clone(inner);
    let kept = Arc::clone(&journal);
    let heard = Mutex::new(jobs.clone());
    inner.waits.on_change(move || {
        let _ = lock(&heard).send(Job::Changed);
    });
    let started = thread::Builder::new()
        .name("lemon-approvals".to_owned())
        .spawn(move || {
            let mut swept = Instant::now();
            let mut failed = false;
            loop {
                match queue.recv_timeout(SWEEP.saturating_sub(swept.elapsed())) {
                    Ok(job) => run(&worker, &journal, job),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
                if swept.elapsed() >= SWEEP {
                    // A host that has recorded nothing makes no journal for this.
                    let done = if journal.root().join("journal.sqlite").exists() {
                        worker.reconcile(&journal, now_ms())
                    } else {
                        Ok(())
                    };
                    // Said once: the next look comes in a second.
                    if let Err(error) = &done
                        && !failed
                    {
                        eprintln!(
                            "LEMON host: the waiting requests were not checked: {}",
                            error.message
                        );
                    }
                    failed = done.is_err();
                    swept = Instant::now();
                }
                tell_waiting(&worker, &journal);
            }
        });
    if let Err(error) = started {
        eprintln!("LEMON host: the approval worker did not start: {error}");
    }
    Bridge {
        inner: Arc::clone(inner),
        journal: kept,
        jobs,
    }
}

/// Tells the driven sessions which of them wait for the person (`waits::waiting`). It follows every
/// change of a request, whoever made it, and the look of each second, so none is missed.
fn tell_waiting(inner: &Inner, journal: &Shared) {
    let Some(driven) = inner.driven() else {
        return;
    };
    if !journal.root().join("journal.sqlite").exists() {
        return;
    }
    // A journal that cannot be read is said by the look for what nobody waits for.
    if let Ok(sessions) = journal.with(|j| waits::waiting(j.db()).map_err(internal)) {
        driven.waiting(&sessions);
    }
}

fn run(inner: &Arc<Inner>, journal: &Shared, job: Job) {
    match job {
        Job::Request { session, request } => on_request(inner, journal, session, &request),
        Job::Resolved { session, id } => {
            // The one client of a driven session is LEMON: Codex dropped the request itself. An
            // attached session has its TUI, which answered it first or ended the turn.
            let attached = inner.driven().is_some_and(|d| d.attached(session));
            let why = if attached {
                Why::Elsewhere
            } else {
                Why::Withdrawn
            };
            on_ended(inner, journal, session, &[id], why);
        }
        Job::Turn { session, end } => on_turn_end(inner, journal, session, &end),
        Job::Session { session } => on_session_end(inner, journal, session),
        Job::Call {
            session,
            call,
            stopped,
        } => end(inner, journal, |c| {
            if stopped {
                // The person stopped the turn: what waited in it is withdrawn, whether the call or
                // the turn is told first (section 8.6).
                waits::end_calls(c, session, &[call], &[], now_ms())
            } else {
                waits::call_ended(c, session, &call, now_ms())
            }
        }),
        Job::Changed => {}
        Job::Question { id } => on_question(inner, journal, &id),
    }
}

/// Sends the questions the person answers to the worker, which answers their Codex requests.
struct QuestionJobs {
    jobs: Mutex<mpsc::Sender<Job>>,
}

impl crate::question::Closed for QuestionJobs {
    fn closed(&self, question: &crate::question::Question) {
        let _ = lock(&self.jobs).send(Job::Question {
            id: question.id.clone(),
        });
    }
}

/// Listens to the questions of the host of `root` for as long as `inner` lives.
pub(crate) fn listen_questions(inner: &Arc<Inner>, bridge: &Bridge, root: &Path) {
    let listener: Arc<dyn crate::question::Closed> = Arc::new(QuestionJobs {
        jobs: Mutex::new(bridge.jobs.clone()),
    });
    crate::question::listen(root, &listener);
    *lock(&inner.question_listener) = Some(listener);
}

impl Bridge {
    /// Is this Codex server request one this module answers: an approval (section 8.3) or a
    /// question (section 10.3)? An elicitation of LEMON's own server is answered before it gets
    /// here (section 7.3).
    pub fn handles(method: &str) -> bool {
        CODEX_METHODS.contains(&method)
            || method == questions::USER_INPUT
            || method == questions::ELICITATION
    }

    /// A Codex approval request that the session keeps pending until `Driven::answer`.
    pub fn request(&self, session: i64, request: &PendingRequest) {
        let _ = self.jobs.send(Job::Request {
            session,
            request: request.clone(),
        });
    }

    /// `serverRequest/resolved`: the request needs no answer any more (section 8.3).
    pub fn resolved(&self, session: i64, id: &Value) {
        let _ = self.jobs.send(Job::Resolved {
            session,
            id: id.clone(),
        });
    }

    /// A turn of the driven session ended: what it left waiting is withdrawn (section 8.6).
    pub fn turn_ended(&self, session: i64, end: TurnEnd) {
        let _ = self.jobs.send(Job::Turn { session, end });
    }

    /// A tool call of the driven session has its result: an approval it still waits for ends.
    /// `stopped` says that the person stopped the turn of the call.
    pub fn call_ended(&self, session: i64, call: String, stopped: bool) {
        let _ = self.jobs.send(Job::Call {
            session,
            call,
            stopped,
        });
    }

    /// The process of the driven session ended, and with it every request of the session.
    pub fn session_ended(&self, session: i64) {
        let _ = self.jobs.send(Job::Session { session });
    }

    /// An `item/started` item: a `fileChange` item gives the diff of the request that follows.
    pub fn item(&self, session: i64, item: &Value) {
        if item["type"].as_str() != Some("fileChange") {
            return;
        }
        let Some(id) = item["id"].as_str() else {
            return;
        };
        let mut items = lock(&self.inner.items);
        items.retain(|(s, i, _)| !(*s == session && i == id));
        items.push_back((session, id.to_owned(), item.clone()));
        while items.len() > 200 {
            items.pop_front();
        }
    }

    /// The text of the next turn the person starts or continues: the reasons of denials made
    /// after the turn had ended go first, one line each (section 8.3).
    pub fn next_turn_text(&self, session: i64, text: &str) -> String {
        let kept = self
            .journal
            .with(|j| j.transact(|c| reasons::take(c, session)).map_err(internal));
        match kept {
            Ok(lines) if !lines.is_empty() => format!("{}\n{text}", lines.join("\n")),
            Ok(_) => text.to_owned(),
            Err(error) => {
                eprintln!(
                    "LEMON host: the reasons kept for the next turn were not read: {}",
                    error.message
                );
                text.to_owned()
            }
        }
    }
}

/// The rejection of a legacy request denied without a reason (section 8.3).
pub const DECLINED: &str = "The person declined this in LEMON.";

/// The answer to a Codex request for a decision, in the shape of its response in the generated
/// schema (section 8.3): `accept`, `decline` or `cancel`; for a permissions request the
/// permissions granted, exactly those `asked` or none; for the legacy requests a
/// `ReviewDecision`: `approved`, `denied` with the person's `reason` as its rejection, or
/// `abort`. LEMON never answers `acceptForSession`.
pub fn codex_answer(
    method: &str,
    decision: &str,
    asked: Option<&Value>,
    reason: Option<&str>,
) -> String {
    let allow = decision.starts_with("allow");
    let answer = match method {
        // An MCP tool call of another server (section 7.3).
        questions::ELICITATION if allow => {
            return crate::session::codex::ACCEPT_SESSION.to_owned();
        }
        questions::ELICITATION => json!({ "action": "decline" }),
        "item/permissions/requestApproval" if allow => json!({
            "permissions": asked.filter(|p| p.is_object()).cloned().unwrap_or_else(|| json!({})),
            "scope": "turn",
        }),
        "item/permissions/requestApproval" => json!({ "permissions": {} }),
        "execCommandApproval" | "applyPatchApproval" => {
            let rejection = reason.map(str::trim).filter(|r| !r.is_empty());
            json!({ "decision": match (allow, decision) {
                (true, _) => json!("approved"),
                (false, "denyStop") => json!("abort"),
                (false, _) => json!({ "denied": { "rejection": rejection.unwrap_or(DECLINED) } }),
            }})
        }
        _ => json!({ "decision": match (allow, decision) {
            (true, _) => "accept",
            (false, "denyStop") => "cancel",
            (false, _) => "decline",
        }}),
    };
    answer.to_string()
}

fn on_request(inner: &Arc<Inner>, journal: &Shared, session: i64, request: &PendingRequest) {
    if !Bridge::handles(&request.method) {
        return;
    }
    if questions::is_question(&request.method, &request.params) {
        on_question_request(inner, journal, session, request);
        return;
    }
    let now = now_ms();
    let item = request.params["itemId"].as_str().and_then(|id| {
        lock(&inner.items)
            .iter()
            .find(|(s, i, _)| *s == session && i == id)
            .map(|(_, _, item)| item.clone())
    });
    let stored = journal.with(|j| {
        let (workspace, tree, _) = record::session_place(j.db(), session)
            .map_err(internal)?
            .ok_or_else(|| fail(ErrorKind::NotFound, "Unknown session."))?;
        let described = describe::codex(
            &inner.root,
            &request.method,
            &request.params,
            item.as_ref(),
            &tree,
        );
        let link = json!({ "codex": {
            "id": request.id,
            "method": request.method,
            "thread": request.params["threadId"],
            "turn": request.params["turnId"],
            "permissions": request.params["permissions"],
        }});
        let episode = record::current_episode(j.db(), session).map_err(internal)?;
        let root = inner.root.clone();
        j.transact(|c| {
            store(
                c,
                &root,
                Incoming {
                    workspace: &workspace,
                    session,
                    episode,
                    tool: "codex",
                    described,
                    link,
                },
                now,
            )
        })
        .map_err(internal)
    });
    let driven = inner.driven();
    match stored {
        Ok((_, rule)) => {
            inner.changed();
            if rule.is_some()
                && let Some(driven) = driven
            {
                driven.answer(
                    session,
                    &request.id,
                    &codex_answer(
                        &request.method,
                        "allow",
                        request.params.get("permissions"),
                        None,
                    ),
                );
            }
        }
        Err(error) => {
            // A request LEMON cannot keep would wait forever: it is declined.
            eprintln!(
                "LEMON host: a Codex approval request was not stored: {}",
                error.message
            );
            if let Some(driven) = driven {
                driven.answer(
                    session,
                    &request.id,
                    &codex_answer(&request.method, "deny", None, None),
                );
            }
        }
    }
}

/// A Codex question (section 10.3): one `Question` per question it asks, answered together.
fn on_question_request(
    inner: &Arc<Inner>,
    journal: &Shared,
    session: i64,
    request: &PendingRequest,
) {
    let now = now_ms();
    let asked = questions::asks(&request.method, &request.params);
    let stored = journal.with(|j| {
        let (workspace, _, _) = record::session_place(j.db(), session)
            .map_err(internal)?
            .ok_or_else(|| fail(ErrorKind::NotFound, "Unknown session."))?;
        let episode = record::current_episode(j.db(), session).map_err(internal)?;
        j.transact(|c| {
            let mut made = Vec::new();
            for (part, ask) in &asked {
                let question = crate::question::insert(c, &workspace, session, episode, ask, now)?;
                waits::asked_by_codex(c, &question.id, session, ask.secret)?;
                made.push((part.clone(), question.id));
            }
            Ok(made)
        })
        .map_err(internal)
    });
    let driven = inner.driven();
    match stored {
        Ok(made) if made.is_empty() => {
            // A `requestUserInput` without questions: nothing to ask, the empty answer.
            if let Some(driven) = driven {
                let result = json!({ "answers": {} }).to_string();
                driven.answer(session, &request.id, &result);
            }
        }
        Ok(made) => {
            let group: Vec<String> = made.iter().map(|(_, id)| id.clone()).collect();
            let mut links = lock(&inner.codex_questions);
            for (part, id) in made {
                links.insert(
                    id,
                    questions::Link {
                        session,
                        id: request.id.clone(),
                        method: request.method.clone(),
                        part,
                        group: group.clone(),
                        schema: request.params["requestedSchema"].clone(),
                    },
                );
            }
            drop(links);
            crate::question::changed();
        }
        Err(error) => {
            // A question LEMON cannot keep would wait forever: it is declined.
            eprintln!(
                "LEMON host: a Codex question was not stored: {}",
                error.message
            );
            if let Some(driven) = driven {
                let result = if request.method == questions::USER_INPUT {
                    json!({ "answers": {} }).to_string()
                } else {
                    json!({ "action": "decline" }).to_string()
                };
                driven.answer(session, &request.id, &result);
            }
        }
    }
}

/// The person answered or dismissed a question: once every question of its Codex request is
/// closed, the request gets its answer (section 10.3).
fn on_question(inner: &Inner, journal: &Shared, id: &str) {
    let Some(link) = lock(&inner.codex_questions).get(id).cloned() else {
        return;
    };
    let links: Vec<(String, questions::Link)> = {
        let all = lock(&inner.codex_questions);
        link.group
            .iter()
            .filter_map(|q| all.get(q).map(|l| (q.clone(), l.clone())))
            .collect()
    };
    let closed = journal.with(|j| {
        let mut out = Vec::new();
        for (q, l) in &links {
            if let Some(question) = crate::question::load(j.db(), q).map_err(internal)? {
                out.push((l.clone(), question));
            }
        }
        Ok(out)
    });
    let closed = match closed {
        Ok(closed) => closed,
        Err(error) => {
            eprintln!(
                "LEMON host: a Codex question was not read: {}",
                error.message
            );
            return;
        }
    };
    if closed.iter().any(|(_, q)| q.state == "pending") {
        return;
    }
    {
        let mut all = lock(&inner.codex_questions);
        for (q, _) in &links {
            all.remove(q);
        }
    }
    if let Some(result) = questions::result(&closed)
        && let Some(driven) = inner.driven()
    {
        driven.answer(link.session, &link.id, &result);
    }
}

/// The questions that stand for the Codex requests `ids` of `session`.
fn questions_for(inner: &Inner, session: i64, ids: &[Value]) -> Vec<String> {
    lock(&inner.codex_questions)
        .iter()
        .filter(|(_, l)| l.session == session && ids.contains(&l.id))
        .map(|(question, _)| question.clone())
        .collect()
}

/// Ends the approvals and questions of the Codex requests `ids` of `session`.
fn end_codex(
    c: &rusqlite::Connection,
    session: i64,
    ids: &[Value],
    questions: &[String],
    why: Why,
    at: i64,
) -> anyhow::Result<Vec<String>> {
    let mut ended = Vec::new();
    for question in questions {
        if waits::end_question(c, question, why, at)? {
            ended.push(question.clone());
        }
    }
    for approval in record::pending_of(c, session)? {
        let link = record::link_of(c, &approval.id)?;
        let asked = link.as_ref().and_then(|l| l.pointer("/codex/id"));
        if asked.is_some_and(|id| ids.contains(id))
            && waits::end_approval(c, &approval.id, why, at)?
        {
            ended.push(approval.id);
        }
    }
    Ok(ended)
}

/// Records an end in one transaction, and wakes who waits for the requests that ended.
fn end(
    inner: &Inner,
    journal: &Shared,
    body: impl FnOnce(&rusqlite::Connection) -> anyhow::Result<Vec<String>>,
) {
    let claim = lock(&inner.codex);
    let ended = journal.with(|j| j.transact(body).map_err(internal));
    drop(claim);
    match ended {
        Ok(ended) => {
            waits::settled(journal.root(), &ended);
            inner.forget_questions(&ended);
        }
        Err(error) => eprintln!(
            "LEMON host: the end of a request was not stored: {}",
            error.message
        ),
    }
}

fn on_ended(inner: &Inner, journal: &Shared, session: i64, ids: &[Value], why: Why) {
    let questions = questions_for(inner, session, ids);
    end(inner, journal, |c| {
        end_codex(c, session, ids, &questions, why, now_ms())
    });
}

fn on_turn_end(inner: &Inner, journal: &Shared, session: i64, turn: &TurnEnd) {
    let questions = questions_for(inner, session, &turn.requests);
    end(inner, journal, |c| {
        let now = now_ms();
        let mut ended = end_codex(c, session, &turn.requests, &questions, Why::Turn, now)?;
        ended.extend(waits::end_calls(
            c,
            session,
            &turn.calls,
            &turn.questions,
            now,
        )?);
        waits::turn_ended(c, session, false, now)?;
        Ok(ended)
    });
}

fn on_session_end(inner: &Inner, journal: &Shared, session: i64) {
    end(inner, journal, |c| waits::end_session(c, session, now_ms()));
}

/// Answers the Codex request of `approval`. Returns whether Codex still waited for it.
pub(crate) fn answer_codex(
    inner: &Inner,
    approval: &Approval,
    codex: &Value,
    decision: &str,
    reason: Option<&str>,
) -> bool {
    let answer = codex_answer(
        codex["method"].as_str().unwrap_or(""),
        decision,
        codex.get("permissions"),
        reason,
    );
    inner
        .driven()
        .is_none_or(|driven| driven.answer(approval.session, &codex["id"], &answer))
}

/// What a person's decision does beyond the journal and the answer: the reason as a steer (section
/// 8.3), and the interrupt of `denyStop` (section 8.2).
pub(crate) fn after_decision(
    inner: &Arc<Inner>,
    journal: &Shared,
    approval: &Approval,
    link: Option<&Value>,
) {
    let Some(decision) = approval.decision.as_deref() else {
        return;
    };
    let Some(driven) = inner.driven() else {
        return;
    };
    let session = approval.session;
    if let Some(codex) = link.and_then(|l| l.get("codex")) {
        let method = codex["method"].as_str().unwrap_or("");
        // Deny-and-stop ends the turn: `cancel` does it for a command or a change of a driven
        // session; a request whose answer cannot cancel, and every request of an attached session,
        // whose TUI owns the process, get `turn/interrupt` as well (sections 8.2, 8.3, 11.6).
        let cannot_cancel = matches!(
            method,
            "item/permissions/requestApproval" | questions::ELICITATION
        );
        if decision == "denyStop" && (cannot_cancel || driven.attached(session)) {
            let _ = driven.interrupt(session);
        }
        if decision.starts_with("deny")
            && let Some(reason) = approval.reason.as_deref().filter(|r| !r.is_empty())
        {
            let text = reasons::told(&approval.title.text, reason);
            if driven.steer(session, &text) != Ok(true) {
                let kept = journal.with(|j| {
                    j.transact(|c| reasons::keep(c, session, &text, now_ms()))
                        .map_err(internal)
                });
                if let Err(error) = kept {
                    eprintln!(
                        "LEMON host: the reason of a denial was not kept for the next turn: {}",
                        error.message
                    );
                }
            }
        }
        return;
    }
    if decision != "denyStop" {
        return;
    }
    // Claude Code: deny, then interrupt once the MCP call has the denial.
    let inner = Arc::clone(inner);
    let id = approval.id.clone();
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !inner.was_delivered(&id) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            inner.waits.wait_change(
                inner.waits.generation(),
                left.min(Duration::from_millis(100)),
            );
        }
        // The MCP server writes the denial as soon as its wait returns; let it go first.
        thread::sleep(Duration::from_millis(300));
        let _ = driven.interrupt(session);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(method: &str, decision: &str, asked: Option<&Value>, reason: Option<&str>) -> Value {
        serde_json::from_str(&codex_answer(method, decision, asked, reason)).unwrap()
    }

    #[test]
    fn decisions_map_to_the_codex_answers_of_section_8_3() {
        for m in [
            "item/commandExecution/requestApproval",
            "item/fileChange/requestApproval",
        ] {
            for allow in ["allow", "allowAlways", "allowSession"] {
                assert_eq!(answer(m, allow, None, None), json!({"decision": "accept"}));
            }
            assert_eq!(
                answer(m, "deny", None, Some("no")),
                json!({"decision": "decline"})
            );
            assert_eq!(
                answer(m, "denyStop", None, None),
                json!({"decision": "cancel"})
            );
        }
        assert_eq!(
            answer("execCommandApproval", "allow", None, None),
            json!({"decision": "approved"})
        );
        assert_eq!(
            answer("applyPatchApproval", "denyStop", None, None),
            json!({"decision": "abort"})
        );
    }

    #[test]
    fn a_legacy_denial_carries_the_reason_as_its_rejection() {
        assert_eq!(
            answer(
                "applyPatchApproval",
                "deny",
                None,
                Some("keep the old parser")
            ),
            json!({"decision": {"denied": {"rejection": "keep the old parser"}}})
        );
        assert_eq!(
            answer("execCommandApproval", "deny", None, None),
            json!({"decision": {"denied": {"rejection": DECLINED}}})
        );
        assert_eq!(
            answer("execCommandApproval", "deny", None, Some("  ")),
            json!({"decision": {"denied": {"rejection": DECLINED}}})
        );
    }

    #[test]
    fn a_permissions_request_is_granted_exactly_what_it_asked_or_nothing() {
        let p = "item/permissions/requestApproval";
        let asked = json!({"network": {"enabled": true}});
        assert_eq!(
            answer(p, "allow", Some(&asked), None),
            json!({"permissions": {"network": {"enabled": true}}, "scope": "turn"})
        );
        assert_eq!(
            answer(p, "allowAlways", None, None),
            json!({"permissions": {}, "scope": "turn"})
        );
        for deny in ["deny", "denyStop"] {
            assert_eq!(
                answer(p, deny, Some(&asked), Some("no network")),
                json!({"permissions": {}})
            );
        }
    }
}
