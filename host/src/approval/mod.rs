//! Tool approvals and LEMON rules (docs/extension.md section 8).
//!
//! An approval is a row of the journal's `approvals` table, so a restart of the host keeps it and
//! the agent keeps waiting with no window open (section 8.6). It comes from two places:
//!
//! - Claude Code's permission prompt tool: the MCP server of section 10 calls `approval.request`
//!   and holds the MCP call open with `approval.wait` (section 8.2).
//! - Codex server requests of a driven or attached session: the session layer and the attached
//!   sessions of the transcript module hand each request to the [`Bridge`], and this module
//!   answers it through [`Driven`] (sections 8.3 and 11.6). A request that is a question becomes
//!   a `Question` of the question module, answered when the person answers it (section 10.3).
//!
//! - The permission hooks of called conversations: `lemonade-host hook` calls `approval.request` with
//!   what its agent handed it, and `approval.wait` second by second (docs/desktop.md chapter 7,
//!   `hooks`). What such a request needs beside its approval is in `asks`.
//!
//! A request that a LEMON rule matches is approved at once (`decidedBy: "rule"`); every other one
//! waits for `approval.decide`. Blocking calls wake through one generation counter per host:
//! whoever changes an approval calls `changed()`, and a waiter re-reads the rows. A request that
//! nobody waits for any more ends without a decision (`waits`).
//!
//! What other modules call (the host wires them, `host/src/rpc.rs`):
//! - `Approvals::connect(journal, driven) -> Bridge`: the session layer keeps the bridge and
//!   implements `Driven` (answer a Codex request, interrupt, steer).
//! - `Bridge::request`, `Bridge::resolved`, `Bridge::item`: what a driven Codex session reports.
//! - `Bridge::turn_ended`, `Bridge::session_ended`: a driven session's turn or process ended, and
//!   with it the requests it left; `waits::turn_ended` and `waits::end_session` are the same for
//!   the hooks of the others.
//! - `Bridge::next_turn_text`: the first line of the next turn after a denial with a reason.
//! - `changed_since`, `of_session`, `questions_changed_since`, `questions_of_session`: the
//!   approvals and questions of `journal.since` and `journal.session`.
//! - `tools::set`: the work of `session.tools`, which the session module answers (section 7.4).
pub mod asks;
mod bridge;
pub(crate) mod card;
pub mod describe;
pub(crate) mod hooks;
pub mod questions;
pub(crate) mod reads;
pub(crate) mod reasons;
pub mod record;
pub mod rules;
mod same;
pub mod settings;
pub(crate) mod title;
pub mod tools;
pub mod waits;

pub use bridge::{Bridge, Driven, TurnEnd};
#[cfg(test)]
pub(crate) use hooks::tests as hook_tests;
pub use record::Approval;
pub(crate) use record::tree_folder;
pub use rules::{Rule, RuleMatch};
pub(crate) use waits::{LetThrough, let_through};

use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    domain::{digest, valid_id},
    journal::{Shared, internal},
    mcp::link::{Link, Proc},
    rpc::call,
    transcript::attach::Reach,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

/// The host clock in Unix milliseconds.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0))
}

/// What this module keeps while the host runs.
pub struct Approvals {
    inner: Arc<Inner>,
}

/// The state the methods and the bridge share.
pub(crate) struct Inner {
    root: PathBuf,
    /// Who waits for the requests of this host, and what wakes them.
    waits: Arc<waits::Waits>,
    driven: Mutex<Option<Arc<dyn Driven>>>,
    /// Approvals whose decision `approval.wait` handed out (a `denyStop` interrupts after it).
    delivered: Mutex<VecDeque<String>>,
    /// Held while a decision reaches a Codex request and is recorded, and while the end of such a
    /// request is recorded: exactly one of them applies. Taken before the journal.
    codex: Mutex<()>,
    /// The `fileChange` items that started, by session and item ID (their diff, section 8.1).
    items: Mutex<VecDeque<(i64, String, Value)>>,
    /// `approval.configure` changes already applied: change → params digest.
    configured: Mutex<HashMap<String, String>>,
    /// The questions that stand for a Codex server request, by question ID (section 10.3).
    codex_questions: Mutex<HashMap<String, questions::Link>>,
    /// Those that an earlier host kept are among them.
    questions_kept: OnceLock<()>,
    /// Hears of the questions the person answers (kept alive here, held weakly by the question
    /// module).
    question_listener: Mutex<Option<Arc<dyn crate::question::Closed>>>,
    /// The permission hooks that wait, each with its connection.
    hooks: Mutex<Vec<hooks::Hook>>,
    /// The requests of hooks that ended before they got an answer.
    left: Mutex<Vec<hooks::Left>>,
    /// The host ends, and its connections with it.
    closing: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Inner {
    /// Wakes every holder of `approval.wait`.
    fn changed(&self) {
        self.waits.changed();
    }

    fn driven(&self) -> Option<Arc<dyn Driven>> {
        lock(&self.driven).clone()
    }

    fn mark_delivered(&self, id: &str) {
        let mut delivered = lock(&self.delivered);
        if !delivered.iter().any(|d| d == id) {
            delivered.push_back(id.to_owned());
        }
        while delivered.len() > 256 {
            delivered.pop_front();
        }
        drop(delivered);
        self.changed();
    }

    fn was_delivered(&self, id: &str) -> bool {
        lock(&self.delivered).iter().any(|d| d == id)
    }
}

impl Approvals {
    pub fn new(root: &Path) -> Approvals {
        Approvals {
            inner: Arc::new(Inner {
                root: root.to_path_buf(),
                waits: waits::of(root),
                driven: Mutex::new(None),
                delivered: Mutex::new(VecDeque::new()),
                codex: Mutex::new(()),
                items: Mutex::new(VecDeque::new()),
                configured: Mutex::new(HashMap::new()),
                codex_questions: Mutex::new(HashMap::new()),
                questions_kept: OnceLock::new(),
                question_listener: Mutex::new(None),
                hooks: Mutex::new(Vec::new()),
                left: Mutex::new(Vec::new()),
                closing: AtomicBool::new(false),
            }),
        }
    }

    /// Lets the hooks of called conversations wait for as long as `app` has a window.
    pub(crate) fn attend(&self, app: &Arc<crate::app::App>) {
        self.inner.waits.attend(app);
    }

    /// The host ends: from now on the end of a connection says nothing of its hook, which waits on at
    /// the next host (docs/inside.md section 10).
    pub fn close(&self) {
        self.inner.closing.store(true, Ordering::SeqCst);
    }

    /// Connects the driven sessions: `driven` answers Codex requests, interrupts and steers; the
    /// returned bridge takes what driven Codex sessions report. The host calls it once where it
    /// builds both.
    pub fn connect(&self, journal: Arc<Shared>, driven: Arc<dyn Driven>) -> Bridge {
        *lock(&self.inner.driven) = Some(driven);
        let root = journal.root().to_path_buf();
        let bridge = bridge::start(&self.inner, journal);
        bridge::listen_questions(&self.inner, &bridge, &root);
        bridge
    }
}

// ---------------------------------------------------------------------------- params

/// Every param of `approval.request`. A hook and the MCP server of a driven session give different
/// ones, and the refusal of an unknown one names them all.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
struct AnyRequest {
    session: Option<Value>,
    link: Option<Value>,
    tool: Option<Value>,
    request: Option<Value>,
    server: Option<Value>,
    agent: Option<Value>,
    conversation: Option<Value>,
    payload: Option<Value>,
    process: Option<Value>,
    at: Option<Value>,
    again: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestParams {
    session: Option<i64>,
    link: Link,
    tool: String,
    request: ToolRequest,
    /// The process of the MCP server that holds the call.
    server: Option<Proc>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolRequest {
    tool_name: String,
    #[serde(default)]
    input: Value,
    tool_use_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WaitParams {
    ids: Vec<String>,
    timeout_ms: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DecideParams {
    approval: String,
    decision: String,
    reason: Option<String>,
    rule: Option<RuleRequest>,
    /// The answers to the questions of a hook's request, by the text of each.
    answers: Option<Map<String, Value>>,
    /// The permission mode that goes with an `allow`, one of those the request names.
    mode: Option<String>,
    change: String,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct RuleRequest {
    #[serde(rename = "match")]
    matcher: Value,
    agent: String,
    session: Option<i64>,
    #[serde(default)]
    risk: Vec<String>,
    /// The rule counts in all projects (docs/inside.md section 6).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    everywhere: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListParams {
    workspace: Option<String>,
    state: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RulesParams {
    workspace: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveRuleParams {
    rule: RuleInput,
    change: String,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RuleInput {
    id: Option<String>,
    workspace: String,
    agent: String,
    tool_name: String,
    #[serde(rename = "match")]
    matcher: Value,
    session: Option<i64>,
    #[serde(default)]
    risk: Vec<String>,
    /// Sent back by a client that edits a listed rule; ignored.
    #[serde(default, rename = "created", skip_serializing)]
    _created: Option<Value>,
    #[serde(default, rename = "seq", skip_serializing)]
    _seq: Option<Value>,
    #[serde(default, rename = "used", skip_serializing)]
    _used: Option<Value>,
    #[serde(default, rename = "last", skip_serializing)]
    _last: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RemoveRuleParams {
    rule: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ConfigureParams {
    always_ask: bool,
    change: String,
}

fn bad(message: &str) -> ApiError {
    fail(ErrorKind::Invalid, message)
}

fn check_change(change: &str) -> ApiResult<()> {
    if valid_id(change) {
        Ok(())
    } else {
        Err(bad(
            "change must be 1 to 80 letters, digits, hyphens or underscores.",
        ))
    }
}

const AGENTS: [&str; 3] = ["claude-code", "codex", "*"];

fn risk_kinds(list: &[String]) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for kind in list {
        if !crate::risk::Kind::ALL.iter().any(|k| k.as_str() == kind) {
            return Err(bad(
                "risk must list kinds of section 16: outside-write, mass-delete, network, secret, force, dependencies.",
            ));
        }
        if !out.contains(kind) {
            out.push(kind.clone());
        }
    }
    Ok(out)
}

/// The stored result of a command with this change ID (`docs/protocol.md`): the same params give
/// it back, other params are a conflict.
fn stored(
    c: &Connection,
    change: &str,
    method: &str,
    fingerprint: &str,
) -> ApiResult<Option<Value>> {
    let row: Option<(String, String, String)> = c
        .query_row(
            "SELECT method, digest, result FROM commands WHERE change=?1",
            [change],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(internal)?;
    match row {
        None => Ok(None),
        Some((m, d, result)) if m == method && d == fingerprint => {
            Ok(Some(serde_json::from_str(&result).map_err(internal)?))
        }
        Some(_) => Err(fail(
            ErrorKind::Conflict,
            "The change ID was used with different content.",
        )),
    }
}

fn store_command(
    c: &Connection,
    change: &str,
    method: &str,
    fingerprint: &str,
    result: &Value,
    at: i64,
) -> Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO commands(change, method, digest, result, at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![change, method, fingerprint, result.to_string(), at],
    )?;
    Ok(())
}

fn workspace_exists(c: &Connection, workspace: &str) -> ApiResult<()> {
    let found: Option<i64> = c
        .query_row("SELECT 1 FROM workspaces WHERE id=?1", [workspace], |r| {
            r.get(0)
        })
        .optional()
        .map_err(internal)?;
    found
        .map(|_| ())
        .ok_or_else(|| fail(ErrorKind::NotFound, "This project is not in the records."))
}

// ---------------------------------------------------------------------------- storing a request

/// A request on its way into the table.
pub(crate) struct Incoming<'a> {
    pub workspace: &'a str,
    pub session: i64,
    pub episode: Option<i64>,
    /// `claude-code`, `codex` or, of a hook, `cursor`.
    pub tool: &'a str,
    pub described: describe::Described,
    pub link: Value,
}

/// Which rules may answer a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Covers {
    /// Work that was started in the app: every rule of the project and of all projects.
    All,
    /// A conversation in a terminal: those of them the person made. The rules every project begins with
    /// are for commands such an agent does not ask about (docs/desktop.md section 7.9).
    Person,
    /// A question or a plan: only the person.
    Nothing,
}

/// Stores a request: pending, or approved by the first rule that matches and may approve it
/// (section 8.4). Returns the approval and the rule that decided it.
pub(crate) fn store(
    c: &Connection,
    root: &Path,
    incoming: Incoming<'_>,
    covers: Covers,
    at: i64,
) -> Result<(Approval, Option<Rule>)> {
    let Incoming {
        workspace,
        session,
        episode,
        tool,
        described: d,
        link,
    } = incoming;
    if covers == Covers::All {
        rules::ensure_defaults(c, workspace, at)?;
        rules::ensure_tools(c, session, at)?;
    }
    let id = record::new_id();
    let call = crate::risk::Call {
        name: &d.tool_name,
        input: &d.risk_input,
        cwd: d.risk_cwd.as_deref(),
        id: d.call.as_deref(),
        kind: Some(d.kind),
        files: &d.risk_files,
    };
    let mut detail = d.detail.clone();
    if let Some(does) = crate::risk::approval_does(c, session, &call, d.request.read_only)? {
        detail["does"] = serde_json::to_value(does)?;
    }
    record::insert(
        c,
        &id,
        &record::New {
            workspace,
            session,
            episode,
            tool,
            kind: d.kind,
            tool_name: &d.tool_name,
            call: d.call.as_deref(),
            link: &link,
            title: &d.title,
            detail: &detail,
            at,
        },
    )?;
    let signals = crate::risk::approval_signals(c, session, &id, &call, at)?;
    record::set_risk(c, &id, &serde_json::to_value(&signals)?)?;
    let mut request = d.request.clone();
    request.agent = tool.to_owned();
    request.session = session;
    let rule = if covers == Covers::Nothing || record::session_paused(c, session)? {
        None
    } else {
        let always_ask = settings::always_ask(root);
        rules::of_workspace(c, workspace)?.into_iter().find(|rule| {
            (covers == Covers::All || rules::is_persons(rule))
                && rules::matches(rule, &request)
                && crate::risk::rule_allows(&signals, &rule.risk, always_ask)
        })
    };
    let mut approval = record::load(c, &id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
    match &rule {
        Some(rule) => {
            let verdict = record::Verdict {
                state: "approved",
                decision: "allow",
                reason: None,
                rule: Some(&rule.id),
                by: "rule",
            };
            record::decide(c, &id, &verdict, at)?;
            rules::count_use(c, &rule.id, at)?;
            approval = record::load(c, &id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
            crate::risk::approval_decided(c, &id)?;
            let (label, said) = rule.matcher.said(&rule.tool_name);
            let summary = if rule.matcher == RuleMatch::LemonNotes {
                crate::coded!(
                    "approval.event.lemonNotes",
                    json!({}),
                    "Allowed by rule: LEMON notes"
                )
            } else {
                crate::coded!(
                    "approval.event.rule",
                    json!({ "match": said }),
                    format!("Allowed by rule: {label}")
                )
            };
            record::event(
                c,
                &approval,
                "decided",
                &summary,
                tool,
                d.call.as_deref(),
                at,
            )?;
        }
        None => {
            record::event(
                c,
                &approval,
                "requested",
                &approval.title.clone(),
                tool,
                d.call.as_deref(),
                at,
            )?;
        }
    }
    Ok((approval, rule))
}

impl Inner {
    /// Ends what nobody waits for any more (`waits::sweep`).
    fn reconcile(&self, journal: &Shared, at: i64) -> ApiResult<()> {
        self.end_left(journal, at)?;
        let ended = waits::sweep(journal, at)?;
        self.forget_questions(&ended);
        Ok(())
    }

    /// Drops the Codex requests of questions that ended: nothing answers them any more.
    fn forget_questions(&self, ended: &[String]) {
        if ended.is_empty() {
            return;
        }
        let mut kept = lock(&self.codex_questions);
        let gone: Vec<(i64, Value)> = ended
            .iter()
            .filter_map(|id| kept.get(id).map(|l| (l.session, l.id.clone())))
            .collect();
        kept.retain(|_, l| !gone.iter().any(|(s, id)| *s == l.session && *id == l.id));
    }
}

// ---------------------------------------------------------------------------- the methods

/// LEMON's own tools need no approval (section 8.2), except the question.
fn lemon_tool(name: &str) -> bool {
    name.starts_with("mcp__lemonade__") && name != "mcp__lemonade__ask_decision"
}

fn request(inner: &Inner, journal: &Shared, p: RequestParams, now: i64) -> ApiResult<Value> {
    if p.tool != "claude-code" && p.tool != "codex" {
        return Err(bad("tool must be claude-code or codex."));
    }
    let name = p.request.tool_name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(bad("request.toolName must be 1 to 200 characters."));
    }
    if lemon_tool(name) {
        return Ok(json!({
            "approval": null,
            "decided": { "decision": "allow", "message": "" },
        }));
    }
    let mut link = p.link;
    if link.session.is_none() {
        link.session = p.session;
    }
    if link.tool_use_id.is_none() {
        link.tool_use_id = p.request.tool_use_id.clone();
    }
    let linked = crate::mcp::linked(journal, &link, now)?;
    let link_json = serde_json::to_value(&link).map_err(internal)?;
    let (approval, rule) = journal.with(|j| {
        let place = record::session_place(j.db(), linked.session).map_err(internal)?;
        let tree = place
            .as_ref()
            .map_or_else(|| PathBuf::from(&link.cwd), |(_, tree, _)| tree.clone());
        let cwd = if link.cwd.is_empty() {
            place.and_then(|(_, _, cwd)| cwd)
        } else {
            Some(link.cwd.clone())
        };
        let mut described =
            describe::claude(&inner.root, name, &p.request.input, &tree, cwd.as_deref());
        described.call = link.tool_use_id.clone();
        let root = inner.root.clone();
        j.transact(|c| {
            let stored = store(
                c,
                &root,
                Incoming {
                    workspace: &linked.workspace,
                    session: linked.session,
                    episode: linked.episode,
                    tool: &p.tool,
                    described,
                    link: link_json,
                },
                Covers::All,
                now,
            )?;
            let caller = waits::Caller::new(
                link.tool_use_id.as_deref(),
                p.server.or_else(|| link.ancestry.first().copied()),
                linked.how,
            );
            waits::asked(c, &root, &stored.0.id, linked.session, &caller)?;
            Ok(stored)
        })
        .map_err(internal)
    })?;
    inner.changed();
    let decided = rule.map(|_| json!({ "decision": "allow", "message": "" }));
    Ok(json!({ "approval": approval, "decided": decided }))
}

/// What the agent is told of a decision (section 8.2): `decision` and the message of a denial.
fn outcome(approval: &Approval) -> Value {
    let (decision, message) = match approval.state.as_str() {
        "approved" => (
            approval
                .decision
                .clone()
                .unwrap_or_else(|| "allow".to_owned()),
            String::new(),
        ),
        "denied" => {
            let mut message = format!("The person declined this {} in LEMON.", approval.tool_name);
            if let Some(reason) = approval.reason.as_deref().filter(|r| !r.is_empty()) {
                message.push_str(&format!(" Their reason: {reason}"));
            }
            (
                approval
                    .decision
                    .clone()
                    .unwrap_or_else(|| "deny".to_owned()),
                message,
            )
        }
        "expired" => ("deny".to_owned(), "The session ended.".to_owned()),
        _ => ("deny".to_owned(), "The request was cancelled.".to_owned()),
    };
    json!({ "approval": approval, "decision": decision, "message": message })
}

/// The longest one `approval.wait` holds a request: a client times a request out after 30 s.
const LONGEST_WAIT_MS: u64 = 20_000;

fn wait(inner: &Inner, journal: &Shared, p: &WaitParams) -> ApiResult<Value> {
    if p.ids.is_empty() || p.ids.len() > 64 {
        return Err(bad("Give 1 to 64 approval IDs."));
    }
    if p.timeout_ms > LONGEST_WAIT_MS {
        return Err(bad("timeoutMs must be 0 to 20000."));
    }
    let deadline = Instant::now() + Duration::from_millis(p.timeout_ms);
    let _held = inner.waits.hold(&p.ids);
    loop {
        let seen = inner.waits.generation();
        let now = now_ms();
        inner.reconcile(journal, now)?;
        let mut found = Found::default();
        journal.with(|j| {
            for id in &p.ids {
                found.read(inner, j, id, now)?;
            }
            Ok(())
        })?;
        let left = deadline.saturating_duration_since(Instant::now());
        if !found.is_empty() || left.is_zero() {
            for (id, _) in &found.decided {
                inner.mark_delivered(id);
            }
            let mut done = found.leave.clone();
            done.extend(found.decided.iter().map(|(id, _)| id.clone()));
            inner.hooks_done(&done);
            if !found.leave.is_empty() {
                inner.changed();
            }
            // A request nobody knows is no reason to answer early: its caller would ask again at
            // once.
            found.leave.extend(found.unknown);
            let decided: Vec<Value> = found.decided.into_iter().map(|(_, out)| out).collect();
            return Ok(json!({ "decided": decided, "leave": found.leave }));
        }
        let next = left.min(Duration::from_secs(1)).min(found.next);
        inner.waits.wait_change(seen, next);
    }
}

/// What `approval.wait` finds out about its requests.
struct Found {
    /// The decided ones, each with what its caller is told.
    decided: Vec<(String, Value)>,
    /// Requests whose hook ends without an answer (docs/desktop.md sections 3.2 and 7.6).
    leave: Vec<String>,
    unknown: Vec<String>,
    /// After how long a hook has to go though nothing changes.
    next: Duration,
}

impl Default for Found {
    fn default() -> Found {
        Found {
            decided: Vec::new(),
            leave: Vec::new(),
            unknown: Vec::new(),
            next: Duration::MAX,
        }
    }
}

impl Found {
    fn is_empty(&self) -> bool {
        self.decided.is_empty() && self.leave.is_empty()
    }

    fn read(
        &mut self,
        inner: &Inner,
        j: &mut crate::journal::Journal,
        id: &str,
        now: i64,
    ) -> ApiResult<()> {
        let Some(approval) = record::load(j.db(), id).map_err(internal)? else {
            self.unknown.push(id.to_owned());
            return Ok(());
        };
        let ask = asks::of(j.db(), id).map_err(internal)?;
        let waits = approval.state == "pending";
        match ask {
            None if waits => {}
            None => self.decided.push((id.to_owned(), outcome(&approval))),
            Some(ask) if waits => match hooks::must_go(inner, j.db(), &ask).map_err(internal)? {
                Some(left) => self.next = self.next.min(left),
                None => {
                    j.transact(|c| hooks::let_go(c, &ask, now))
                        .map_err(internal)?;
                    self.leave.push(id.to_owned());
                }
            },
            Some(ask) => match hooks::told(&approval, &ask) {
                Some(out) => {
                    // With the answer itself: a plan's answer that no call got is told by a later one
                    // (docs/desktop.md section 8.5).
                    if ask.key.is_empty() {
                        j.transact(|c| asks::handed_over(c, id)).map_err(internal)?;
                    }
                    self.decided.push((id.to_owned(), out));
                }
                None => self.leave.push(id.to_owned()),
            },
        }
        Ok(())
    }
}

/// The rule a person's `allowAlways` or `allowSession` makes: the one sent, or the prefill of
/// section 8.4.
fn rule_for(
    c: &Connection,
    approval: &Approval,
    decision: &str,
    sent: Option<&RuleRequest>,
    at: i64,
) -> ApiResult<Rule> {
    let (matcher, agent, session, risk) = match sent {
        Some(sent) => {
            let matcher = RuleMatch::parse(&sent.matcher)?;
            if !AGENTS.contains(&sent.agent.as_str()) {
                return Err(bad("agent must be claude-code, codex or *."));
            }
            if let Some(session) = sent.session {
                let workspace: Option<String> = c
                    .query_row(
                        "SELECT workspace FROM sessions WHERE id=?1",
                        [session],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(internal)?;
                if workspace.as_deref() != Some(approval.workspace.as_str()) {
                    return Err(bad(
                        "The rule's session is not a session of this workspace.",
                    ));
                }
            }
            (
                matcher,
                sent.agent.clone(),
                sent.session,
                risk_kinds(&sent.risk)?,
            )
        }
        None => {
            let request = request_of(approval);
            let kinds: Vec<String> = approval
                .risk
                .as_array()
                .map(|list| {
                    let mut out: Vec<String> = Vec::new();
                    for kind in list.iter().filter_map(|s| s["kind"].as_str()) {
                        if !out.iter().any(|k| k == kind) {
                            out.push(kind.to_owned());
                        }
                    }
                    out
                })
                .unwrap_or_default();
            let session = (decision == "allowSession").then_some(approval.session);
            // The words the card names, or the prefill of another tool.
            let words: Option<Vec<String>> =
                serde_json::from_value(approval.detail["words"].clone()).unwrap_or_default();
            let matcher = match words {
                Some(words) if !words.is_empty() => Some(RuleMatch::CommandPrefix(words)),
                _ if approval.kind == "command" => {
                    rules::rule_words(&request).map(RuleMatch::CommandPrefix)
                }
                _ => rules::prefill(&request),
            };
            let Some(matcher) = matcher else {
                return Err(refuse(
                    ErrorKind::Invalid,
                    crate::coded!(
                        "approval.refused.noRule",
                        json!({}),
                        "No rule covers this command, so it cannot be always allowed. Approve it once."
                    ),
                ));
            };
            (matcher, approval.tool.clone(), session, kinds)
        }
    };
    let session = if decision == "allowSession" {
        Some(session.unwrap_or(approval.session))
    } else {
        session
    };
    let everywhere = sent.is_some_and(|sent| sent.everywhere);
    Ok(Rule {
        id: rules::new_id(),
        workspace: if everywhere {
            rules::EVERYWHERE.to_owned()
        } else {
            approval.workspace.clone()
        },
        agent,
        tool_name: approval.tool_name.clone(),
        matcher,
        session,
        risk,
        created: at,
        seq: 0,
        used: 0,
        last: None,
    })
}

/// What the rules see of a stored approval, for the prefill.
fn request_of(approval: &Approval) -> rules::Request {
    let command = approval.detail["command"].as_str().unwrap_or("");
    rules::Request {
        agent: approval.tool.clone(),
        tool_name: approval.tool_name.clone(),
        kind: approval.kind.clone(),
        session: approval.session,
        argv: (approval.kind == "command")
            .then(|| rules::command_words(command))
            .flatten(),
        files: approval.detail["files"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|f| f["path"].as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
        read_only: false,
        note_only: false,
        writes: approval.detail["writes"] == json!(true),
    }
}

fn unknown_approval() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        crate::coded!(
            "approval.refused.unknown",
            json!({}),
            "LEMON does not know this request any more."
        ),
    )
}

fn unknown_rule() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        crate::coded!(
            "approval.refused.unknownRule",
            json!({}),
            "This rule was already removed."
        ),
    )
}

/// The decision of a request a hook waits for that is no answer: the hook ends, and the agent asks
/// by itself (docs/desktop.md sections 7.6 and 7.7).
const TERMINAL: &str = "terminal";

fn decide(inner: &Arc<Inner>, journal: &Shared, p: &DecideParams, now: i64) -> ApiResult<Value> {
    check_change(&p.change)?;
    let decision = p.decision.as_str();
    if !record::DECISIONS.contains(&decision) && decision != TERMINAL {
        return Err(bad(
            "decision must be allow, allowSession, allowAlways, deny, denyStop or terminal.",
        ));
    }
    let ask = journal.with(|j| asks::of(j.db(), &p.approval).map_err(internal))?;
    let reason = p
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(str::to_owned);
    let longest = hooks::longest_reason(ask.as_ref());
    if reason.as_ref().is_some_and(|r| r.chars().count() > longest) {
        return Err(refuse(
            ErrorKind::Invalid,
            crate::coded!(
                "approval.refused.reasonLong",
                json!({ "max": longest }),
                format!("The reason must be at most {longest} characters.")
            ),
        ));
    }
    if p.rule.is_some() && decision != "allowAlways" && decision != "allowSession" {
        return Err(bad("A rule goes with allowAlways or allowSession."));
    }
    let everywhere = p.rule.as_ref().is_some_and(|rule| rule.everywhere);
    if everywhere && decision != "allowAlways" {
        return Err(bad("A rule for all projects goes with allowAlways."));
    }
    let denies = decision.starts_with("deny");
    let reason = if denies { reason } else { None };
    let answers = match &ask {
        Some(ask) => hooks::check(ask, decision, reason.as_deref(), p.answers.as_ref())?,
        None if decision == TERMINAL => {
            return Err(bad("Only a hook of Codex or Cursor gives a request back."));
        }
        None if p.answers.is_some() => return Err(bad("Only a question takes answers.")),
        None => None,
    };
    let mode = p.mode.as_deref();
    if let Some(mode) = mode {
        journal.with(|j| hooks::check_mode(j.db(), &p.approval, decision, mode))?;
    }
    let mut content = vec![
        json!(p.approval),
        json!(decision),
        json!(reason),
        json!(p.rule),
    ];
    content.extend(answers.clone());
    content.extend(mode.map(|mode| json!({ "mode": mode })));
    let content = Value::Array(content);
    let fingerprint = digest(content.to_string().as_bytes());
    let asked = journal.with(|j| bridge::open_request(j.db(), &p.approval).map_err(internal))?;
    let now = match &asked {
        Some((session, id)) => now + bridge::still_asked(inner, *session, id)?.after,
        None => now,
    };
    inner.reconcile(journal, now)?;
    let claim = lock(&inner.codex);
    let checked = journal.with(|j| {
        if let Some(result) = stored(j.db(), &p.change, "approval.decide", &fingerprint)? {
            return Ok(Err(result));
        }
        let approval = record::load(j.db(), &p.approval)
            .map_err(internal)?
            .ok_or_else(unknown_approval)?;
        if approval.state != "pending" || asks::is_away(j.db(), &approval.id).map_err(internal)? {
            return Err(waits::too_late(j.db(), &approval));
        }
        let rule = match decision {
            "allowAlways" | "allowSession" => {
                if ask.is_some() || everywhere {
                    hooks::check_rule(&approval, p.rule.as_ref())?;
                }
                Some(rule_for(j.db(), &approval, decision, p.rule.as_ref(), now)?)
            }
            _ => None,
        };
        let link = record::link_of(j.db(), &approval.id).map_err(internal)?;
        Ok(Ok((approval, rule, link)))
    })?;
    let (approval, rule, link) = match checked {
        Err(stored) => return Ok(stored),
        Ok(found) => found,
    };
    // A Codex request is answered first: when Codex no longer waits for it, nothing is decided.
    let codex = link.as_ref().and_then(|l| l.get("codex"));
    let has_it = codex.map_or(Reach::Here, |codex| {
        bridge::answer_codex(inner, &approval, codex, decision, reason.as_deref())
    });
    match has_it {
        Reach::Here => {}
        // The connection dropped at this moment: nothing is decided, and the request waits on.
        Reach::NotYet => return Err(crate::session::no_daemon()),
        Reach::Over => {
            let why = bridge::why_over(inner, approval.session);
            let refusal = journal.with(|j| {
                j.transact(|c| waits::end_approval(c, &approval.id, why, now))
                    .map_err(internal)?;
                let ended = record::load(j.db(), &approval.id)
                    .map_err(internal)?
                    .ok_or_else(unknown_approval)?;
                Ok(waits::too_late(j.db(), &ended))
            })?;
            inner.changed();
            return Err(refusal);
        }
    }
    let state = if denies { "denied" } else { "approved" };
    let approval = journal.with(|j| {
        let call = record::call_of(j.db(), &approval.id).map_err(internal)?;
        let done = j
            .transact(|c| {
                // Its hook went since the request was read: nobody would hear the decision.
                if asks::is_away(c, &approval.id)? {
                    return Ok(None);
                }
                if decision == TERMINAL {
                    asks::to_terminal(c, &approval.id, now)?;
                    let given = record::load(c, &approval.id)?;
                    let given = given.ok_or_else(|| anyhow::anyhow!("lost"))?;
                    let result = serde_json::to_value(&given)?;
                    store_command(c, &p.change, "approval.decide", &fingerprint, &result, now)?;
                    return Ok(Some(given));
                }
                let verdict = record::Verdict {
                    state,
                    decision,
                    reason: reason.as_deref(),
                    rule: None,
                    by: "person",
                };
                // The agent gave the request up since it was read: the decision changes nothing.
                if !record::decide(c, &approval.id, &verdict, now)? {
                    return Ok(None);
                }
                if let Some(rule) = &rule {
                    rules::insert(c, rule)?;
                }
                crate::risk::approval_decided(c, &approval.id)?;
                let done = record::load(c, &approval.id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
                let title = done.title.text.clone();
                let of_card = match &ask {
                    Some(ask) => asks::decided(c, ask, denies, answers.as_ref(), mode, &done, now)?,
                    None => None,
                };
                let summary = if let Some(summary) = of_card {
                    summary
                } else if denies {
                    crate::coded!(
                        "approval.event.denied",
                        json!({ "title": title }),
                        format!("Denied: {title}")
                    )
                } else {
                    crate::coded!(
                        "approval.event.approved",
                        json!({ "title": title }),
                        format!("Approved: {title}")
                    )
                };
                record::event(
                    c,
                    &done,
                    "decided",
                    &summary,
                    "person",
                    call.as_deref(),
                    now,
                )?;
                store_command(
                    c,
                    &p.change,
                    "approval.decide",
                    &fingerprint,
                    &serde_json::to_value(&done)?,
                    now,
                )?;
                Ok(Some(done))
            })
            .map_err(internal)?;
        match done {
            Some(done) => Ok(done),
            None => {
                let ended = record::load(j.db(), &approval.id)
                    .map_err(internal)?
                    .ok_or_else(unknown_approval)?;
                Err(waits::too_late(j.db(), &ended))
            }
        }
    })?;
    drop(claim);
    inner.changed();
    if ask.is_none() {
        bridge::after_decision(inner, journal, &approval, link.as_ref());
    }
    serde_json::to_value(&approval).map_err(internal)
}

fn list(inner: &Inner, journal: &Shared, p: &ListParams, now: i64) -> ApiResult<Value> {
    if let Some(state) = p.state.as_deref()
        && !record::STATES.contains(&state)
    {
        return Err(bad("Unknown state."));
    }
    inner.reconcile(journal, now)?;
    journal.with(|j| {
        let approvals =
            record::list(j.db(), p.workspace.as_deref(), p.state.as_deref()).map_err(internal)?;
        Ok(json!({ "approvals": approvals }))
    })
}

/// The driven sessions of a workspace that have not ended.
fn driven_sessions(c: &Connection, workspace: &str) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT id FROM sessions WHERE workspace=?1 AND control='driven' AND state!='ended'
         ORDER BY id DESC LIMIT 200",
    )?;
    let rows = stmt.query_map([workspace], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn rules_of(journal: &Shared, p: &RulesParams, now: i64) -> ApiResult<Value> {
    journal.with(|j| {
        if p.workspace == rules::EVERYWHERE {
            let rules = rules::of_workspace(j.db(), &p.workspace).map_err(internal)?;
            return Ok(json!({ "rules": rules }));
        }
        workspace_exists(j.db(), &p.workspace)?;
        let rules = j
            .transact(|c| {
                rules::ensure_defaults(c, &p.workspace, now)?;
                for session in driven_sessions(c, &p.workspace)? {
                    rules::ensure_tools(c, session, now)?;
                }
                rules::of_workspace(c, &p.workspace)
            })
            .map_err(internal)?;
        Ok(json!({ "rules": rules }))
    })
}

fn save_rule(inner: &Inner, journal: &Shared, p: &SaveRuleParams, now: i64) -> ApiResult<Value> {
    check_change(&p.change)?;
    let input = &p.rule;
    if !AGENTS.contains(&input.agent.as_str()) {
        return Err(bad("agent must be claude-code, codex or *."));
    }
    let tool_name = input.tool_name.trim();
    if tool_name.is_empty() || tool_name.chars().count() > 200 {
        return Err(bad("toolName must be 1 to 200 characters."));
    }
    let matcher = RuleMatch::parse(&input.matcher)?;
    let risk = risk_kinds(&input.risk)?;
    let fingerprint = digest(serde_json::to_string(input).map_err(internal)?.as_bytes());
    let rule = journal.with(|j| {
        if let Some(result) = stored(j.db(), &p.change, "approval.saveRule", &fingerprint)? {
            return Ok(result);
        }
        // A removed rule of all projects comes back this way. No session is one of all projects.
        if input.workspace != rules::EVERYWHERE {
            workspace_exists(j.db(), &input.workspace)?;
        }
        if let Some(session) = input.session {
            let workspace: Option<String> = j
                .db()
                .query_row(
                    "SELECT workspace FROM sessions WHERE id=?1",
                    [session],
                    |r| r.get(0),
                )
                .optional()
                .map_err(internal)?;
            if workspace.as_deref() != Some(input.workspace.as_str()) {
                return Err(bad(
                    "The rule's session is not a session of this workspace.",
                ));
            }
        }
        let existing = match &input.id {
            Some(id) => {
                let found = rules::load(j.db(), id).map_err(internal)?;
                match found {
                    Some((rule, false)) if rule.workspace == input.workspace => Some(rule),
                    Some((_, false)) => {
                        return Err(bad("The rule belongs to another workspace."));
                    }
                    _ => return Err(unknown_rule()),
                }
            }
            None => None,
        };
        let rule = Rule {
            id: existing
                .as_ref()
                .map_or_else(rules::new_id, |r| r.id.clone()),
            workspace: input.workspace.clone(),
            agent: input.agent.clone(),
            tool_name: tool_name.to_owned(),
            matcher: matcher.clone(),
            session: input.session,
            risk: risk.clone(),
            created: existing.as_ref().map_or(now, |r| r.created),
            seq: 0,
            used: 0,
            last: None,
        };
        j.transact(|c| {
            if existing.is_some() {
                rules::update(c, &rule)?;
            } else {
                rules::insert(c, &rule)?;
            }
            let (saved, _) = rules::load(c, &rule.id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
            let result = serde_json::to_value(&saved)?;
            store_command(
                c,
                &p.change,
                "approval.saveRule",
                &fingerprint,
                &result,
                now,
            )?;
            Ok(result)
        })
        .map_err(internal)
    })?;
    inner.changed();
    Ok(rule)
}

fn remove_rule(
    inner: &Inner,
    journal: &Shared,
    p: &RemoveRuleParams,
    now: i64,
) -> ApiResult<Value> {
    check_change(&p.change)?;
    let fingerprint = digest(p.rule.as_bytes());
    let result = journal.with(|j| {
        if let Some(result) = stored(j.db(), &p.change, "approval.removeRule", &fingerprint)? {
            return Ok(result);
        }
        let Some((rule, _)) = rules::load(j.db(), &p.rule).map_err(internal)? else {
            return Err(unknown_rule());
        };
        j.transact(|c| {
            rules::remove(c, &p.rule, now)?;
            // A rule of the Tools choice: that choice becomes `ask` (section 7.4).
            tools::rule_removed(c, &rule)?;
            let result = json!({ "removed": true });
            store_command(
                c,
                &p.change,
                "approval.removeRule",
                &fingerprint,
                &result,
                now,
            )?;
            Ok(result)
        })
        .map_err(internal)
    })?;
    inner.changed();
    Ok(result)
}

fn configure(inner: &Inner, p: &ConfigureParams) -> ApiResult<Value> {
    check_change(&p.change)?;
    let fingerprint = if p.always_ask { "on" } else { "off" };
    let mut configured = lock(&inner.configured);
    match configured.get(&p.change) {
        Some(found) if found == fingerprint => {
            return Ok(json!({ "alwaysAsk": p.always_ask }));
        }
        Some(_) => {
            return Err(fail(
                ErrorKind::Conflict,
                "The change ID was used with different content.",
            ));
        }
        None => {}
    }
    settings::store_always_ask(&inner.root, p.always_ask).map_err(|error| {
        eprintln!("LEMON host: the setting of what is always asked was not saved: {error}");
        refuse(
            ErrorKind::Internal,
            crate::coded!(
                "approval.refused.settingNotSaved",
                json!({}),
                "LEMON could not save the setting. Details are in host.log."
            ),
        )
    })?;
    if configured.len() > 1000 {
        configured.clear();
    }
    configured.insert(p.change.clone(), fingerprint.to_owned());
    Ok(json!({ "alwaysAsk": p.always_ask }))
}

/// The methods of this module (docs/extension.md section 22.1).
pub const METHODS: &[&str] = &[
    "approval.configure",
    "approval.decide",
    "approval.list",
    "approval.removeRule",
    "approval.request",
    "approval.rules",
    "approval.saveRule",
    "approval.wait",
];

/// Answers one method of this module on no connection. `now` is the host clock in Unix milliseconds.
pub fn call_method(
    approval: &Approvals,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    call_method_of(approval, journal, 0, method, params, now)
}

/// `call_method` for the connection `conn`: a hook's request lives as long as the connection it came
/// on.
pub(crate) fn call_method_of(
    approval: &Approvals,
    journal: &Shared,
    conn: u64,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    let inner = &approval.inner;
    match method {
        "approval.request" => call(params, |p: AnyRequest| {
            let of_hook = p.agent.is_some()
                || p.conversation.is_some()
                || p.payload.is_some()
                || p.process.is_some();
            if of_hook {
                call(params, |p: hooks::Params| {
                    hooks::request(inner, journal, conn, &p, now)
                })
            } else {
                call(params, |p: RequestParams| request(inner, journal, p, now))
            }
        }),
        "approval.wait" => call(params, |p: WaitParams| wait(inner, journal, &p)),
        "approval.decide" => call(params, |p: DecideParams| decide(inner, journal, &p, now)),
        "approval.list" => call(params, |p: ListParams| list(inner, journal, &p, now)),
        "approval.rules" => call(params, |p: RulesParams| rules_of(journal, &p, now)),
        "approval.saveRule" => call(params, |p: SaveRuleParams| {
            save_rule(inner, journal, &p, now)
        }),
        "approval.removeRule" => call(params, |p: RemoveRuleParams| {
            remove_rule(inner, journal, &p, now)
        }),
        "approval.configure" => call(params, |p: ConfigureParams| configure(inner, &p)),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}

// ---------------------------------------------------------------------------- journal reads

/// The approvals of a workspace whose `seq` is in `(after, ceiling]`, oldest change first, for
/// `journal.since`.
pub fn changed_since(
    c: &Connection,
    workspace: &str,
    after: i64,
    ceiling: i64,
) -> Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {} FROM approvals WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq LIMIT 1000",
        record::COLUMNS
    ))?;
    let rows = stmt.query_map(params![workspace, after, ceiling], record::approval_row)?;
    rows.map(|r| Ok(serde_json::to_value(r?)?)).collect()
}

/// The approvals of a session, oldest first, for `journal.session`.
pub fn of_session(c: &Connection, session: i64) -> Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {} FROM approvals WHERE session=?1 ORDER BY requested, seq LIMIT 1000",
        record::COLUMNS
    ))?;
    let rows = stmt.query_map([session], record::approval_row)?;
    rows.map(|r| Ok(serde_json::to_value(r?)?)).collect()
}

fn questions_by(c: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(sql)?;
    let ids: Vec<String> = stmt
        .query_map(args, |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::new();
    for id in ids {
        if let Some(question) = crate::question::load(c, &id)? {
            out.push(serde_json::to_value(question)?);
        }
    }
    Ok(out)
}

/// The questions of a workspace whose `seq` is in `(after, ceiling]`, for `journal.since`.
pub fn questions_changed_since(
    c: &Connection,
    workspace: &str,
    after: i64,
    ceiling: i64,
) -> Result<Vec<Value>> {
    questions_by(
        c,
        "SELECT id FROM questions WHERE workspace=?1 AND seq>?2 AND seq<=?3 ORDER BY seq LIMIT 1000",
        params![workspace, after, ceiling],
    )
}

/// The questions of a session, oldest first, for `journal.session`.
pub fn questions_of_session(c: &Connection, session: i64) -> Result<Vec<Value>> {
    questions_by(
        c,
        "SELECT id FROM questions WHERE session=?1 ORDER BY asked, seq LIMIT 1000",
        [session],
    )
}
