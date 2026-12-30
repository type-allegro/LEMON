//! The permission hooks of Claude Code, Codex and Cursor (docs/desktop.md chapter 7).
//!
//! A hook asks `approval.request` with what its agent handed it, and then `approval.wait` second by
//! second on the same connection. It is never the reason an agent waits: whatever the window cannot
//! answer is let go (`leave`), and the agent asks by itself as if LEMON were not there.
//!
//! - `request` says at once whether anybody is asked. What nobody has to be asked about, the tools
//!   and the command of LEMON itself and what a rule of the person covers, is allowed.
//! - `go_on` takes back the hook of a request that an earlier host kept.
//! - `must_go` says while a hook waits when it has to go.
//! - `check` says which answers a request takes, and `told` what the agent hears of one.
//! - `closed` is the end of a hook, `look` the look for a Codex command that the terminal allowed.
use super::{
    Approvals, Covers, Incoming, Inner, RuleRequest, asks, asks::Ask, bad, card, describe, lock,
    record, same, store, waits,
};
use crate::{
    api::{ApiResult, ErrorKind, refuse},
    app::{
        self,
        model::{RequestBy, RequestHow, RequestKind, Where},
        settings::{LONGEST, UNTIL_ANSWERED},
        store::Called,
    },
    hook::own,
    journal::{Journal, Shared, internal},
    mcp::link::Proc,
    session::DrivenSession,
};
use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

/// How many hooks can wait at a time (section 7.2).
const MOST: usize = 64;
/// For how long the hooks of Codex and Cursor wait when the settings say nothing (section 7.6).
const WAIT_MS: i64 = 60_000;
/// The longest text the person can send back with a plan, and the longest answer.
const LONGEST_TEXT: usize = 8_000;
/// The longest plan a card keeps.
const LONGEST_PLAN: usize = 256 * 1024;
/// The longest set of questions a card keeps, as JSON. The answers are found by the whole text of each
/// question, so none is cut: a longer set stays in the terminal.
const LONGEST_QUESTIONS: usize = 256 * 1024;
/// A hook of Codex that ended after this long was ended by its limit of 600 s: it was written before
/// `Until I answer` was chosen, or Codex takes no longer one.
const CODEX_LIMIT: Duration = Duration::from_secs(590);
/// For how long the note of an update holds (section 18.6).
const UPDATE_MS: i64 = 5 * 60_000;

/// `approval.request` of a hook.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Params {
    agent: String,
    conversation: String,
    /// What the agent handed to the hook, as it is.
    payload: Value,
    /// The agent's own process.
    process: Option<Proc>,
    /// When the hook began. One of an older LEMON does not say it.
    at: Option<i64>,
    /// The request it waited for at a host that went away (docs/inside.md section 10).
    again: Option<Again>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Again {
    approval: String,
    /// For how long the hook has waited, in milliseconds.
    waited: u64,
}

/// A hook that waits.
#[derive(Debug)]
pub(super) struct Hook {
    conn: u64,
    number: u64,
    /// Since when. The clock of the computer can be set meanwhile, and goes on while the computer
    /// sleeps.
    since: Instant,
    /// Its request, `None` until that is stored.
    id: Option<String>,
}

/// The request of a hook that ended before it got an answer, and for how long it had waited.
pub(super) type Left = (String, Duration);

static NEXT_HOOK: AtomicU64 = AtomicU64::new(0);

/// The place of a hook among those that wait. It is free again when the hook has nothing to wait
/// for.
struct Seat<'a> {
    inner: &'a Inner,
    number: u64,
}

impl Seat<'_> {
    /// The hook waits for the request `id`.
    fn keep(self, id: &str) {
        let mut hooks = lock(&self.inner.hooks);
        if let Some(hook) = hooks.iter_mut().find(|hook| hook.number == self.number) {
            hook.id = Some(id.to_owned());
        }
    }
}

impl Drop for Seat<'_> {
    fn drop(&mut self) {
        lock(&self.inner.hooks).retain(|hook| hook.number != self.number || hook.id.is_some());
    }
}

/// What a payload asks about.
struct Asked {
    tool: String,
    input: Value,
    cwd: Option<String>,
    call: Option<String>,
    subagent: Option<String>,
    child: Option<String>,
}

fn asked(agent: &str, payload: &Value) -> Option<Asked> {
    let text = |key: &str| {
        payload[key]
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let (tool, input) = if agent == "cursor" {
        // Only a command is asked about: `beforeMCPExecution` has none (section 7.7).
        ("Bash".to_owned(), json!({ "command": text("command")? }))
    } else {
        (text("tool_name")?, payload["tool_input"].clone())
    };
    // Codex can hand a command over as an argv.
    let input = match same::command(&tool, &input) {
        Some(line) if input["command"].is_array() => {
            let mut input = input;
            input["command"] = json!(line);
            input
        }
        _ => input,
    };
    Some(Asked {
        tool,
        input,
        cwd: text("cwd"),
        call: text("tool_use_id"),
        // Without its kind the window still says that a subagent asks.
        subagent: text("agent_id").map(|_| text("agent_type").unwrap_or_default()),
        child: text("agent_id"),
    })
}

/// The questions of `AskUserQuestion` as the card needs them, however many. `None` when the window
/// could not show them all: one has no text, or the set is longer than a card keeps (section 7.4).
fn questions(input: &Value) -> Option<Value> {
    let list = input["questions"].as_array()?;
    let whole = !list.is_empty()
        && list
            .iter()
            .all(|q| q["question"].as_str().is_some_and(|t| !t.trim().is_empty()));
    let questions = whole.then(|| {
        Value::Array(
            list.iter()
                .map(|q| {
                    json!({
                        "question": q["question"],
                        "header": q["header"],
                        "options": q["options"],
                        "multiSelect": q["multiSelect"] == json!(true),
                    })
                })
                .collect(),
        )
    })?;
    (questions.to_string().len() <= LONGEST_QUESTIONS).then_some(questions)
}

/// What Claude Code suggests with a request that sets a permission mode: the name of the mode and the
/// entry as it came, in its order (docs/inside.md section 10). No other agent suggests one.
pub(crate) fn suggested_modes<'a>(agent: &str, payload: &'a Value) -> Vec<(&'a str, &'a Value)> {
    let mut modes: Vec<(&str, &Value)> = Vec::new();
    let entries = payload["permission_suggestions"].as_array();
    for entry in entries
        .filter(|_| agent == "claude-code")
        .into_iter()
        .flatten()
    {
        if entry["type"] == "setMode"
            && let Some(mode) = entry["mode"].as_str().filter(|mode| !mode.is_empty())
            && modes.iter().all(|(known, _)| *known != mode)
        {
            modes.push((mode, entry));
        }
    }
    modes
}

pub(crate) fn question_title(questions: &Value) -> crate::coded::Coded {
    let first = questions[0]["question"].as_str().unwrap_or("").trim();
    let first: String = first.chars().take(200).collect();
    match questions.as_array().map_or(0, Vec::len) {
        0 | 1 => crate::coded!("ask.title.question", json!({ "question": first }), first),
        many => {
            let count = many - 1;
            crate::coded!(
                "ask.title.questions",
                json!({ "question": first, "count": count }),
                format!("{first} and {count} more")
            )
        }
    }
}

/// The engine's session of a called conversation. The first request can come before a line of the
/// conversation was read: the session is made the way the reader of its transcript would make it,
/// which then goes on with this one.
fn session_of(j: &mut Journal, called: &Called, at: i64) -> ApiResult<i64> {
    let found = known_session(j.db(), called).map_err(internal)?;
    if let Some((id, state)) = found {
        if state == "ended" {
            // A conversation that was over goes on (`claude --resume`).
            j.transact(|c| {
                c.execute(
                    "UPDATE sessions SET state='idle', ended=NULL, seq=?2 WHERE id=?1",
                    params![id, record::next_seq(c)?],
                )?;
                Ok(())
            })
            .map_err(internal)?;
        }
        return Ok(id);
    }
    let id = j.driven_create(&DrivenSession {
        cwd: Path::new(&called.cwd),
        actor: &called.agent,
        agent_session: Some(&called.conversation),
        title: String::new(),
        model: None,
        process: Value::Null,
        run: None,
        at,
    })?;
    j.transact(|c| {
        c.execute(
            "UPDATE sessions SET workspace=?2, origin='import', control='observed', process=NULL,
               state='idle' WHERE id=?1",
            params![id, called.workspace],
        )?;
        c.execute(
            "DELETE FROM session_channels WHERE session=?1 AND channel='driven'",
            [id],
        )?;
        Ok(())
    })
    .map_err(internal)?;
    Ok(id)
}

fn known_session(c: &Connection, called: &Called) -> Result<Option<(i64, String)>> {
    Ok(c.prepare_cached(
        "SELECT id, state FROM sessions WHERE actor=?1 AND agent_session=?2 AND workspace=?3
         ORDER BY id LIMIT 1",
    )?
    .query_row(
        [&called.agent, &called.conversation, &called.workspace],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

/// Whether the shared daemon of Codex brings the requests of this conversation (section 7.6).
fn attached(inner: &Inner, journal: &Shared, called: &Called) -> ApiResult<bool> {
    let Some(transcripts) = crate::transcript::of_root(&inner.root) else {
        return Ok(false);
    };
    let session = journal.with(|j| known_session(j.db(), called).map_err(internal))?;
    Ok(session.is_some_and(|(id, _)| transcripts.attached(id)))
}

/// The files of a patch, in the form Codex gives to the changes of a `fileChange`.
fn changes_of(patch: &str) -> Vec<Value> {
    let mut changes: Vec<(&str, &str, String)> = Vec::new();
    for line in patch.lines() {
        if let Some((kind, path)) = same::file_line(line) {
            changes.push((kind, path, String::new()));
        } else if !line.starts_with("*** ")
            && let Some((_, _, diff)) = changes.last_mut()
        {
            diff.push_str(line);
            diff.push('\n');
        }
    }
    changes
        .into_iter()
        .map(|(kind, path, diff)| json!({ "path": path, "kind": { "type": kind }, "diff": diff }))
        .collect()
}

fn described(inner: &Inner, asked: &Asked, tree: &Path, cwd: Option<&str>) -> describe::Described {
    let patch = asked.input["command"]
        .as_str()
        .or_else(|| asked.input["input"].as_str())
        .filter(|_| asked.tool == "apply_patch");
    let mut described = match patch {
        Some(patch) => {
            let item = json!({ "changes": changes_of(patch) });
            describe::codex(
                &inner.root,
                "item/fileChange/requestApproval",
                &json!({ "reason": asked.input["description"] }),
                Some(&item),
                tree,
            )
        }
        None => describe::claude(&inner.root, &asked.tool, &asked.input, tree, cwd),
    };
    described.call.clone_from(&asked.call);
    described
}

pub(super) fn request(
    inner: &Inner,
    journal: &Shared,
    conn: u64,
    p: &Params,
    now: i64,
) -> ApiResult<Value> {
    if !["claude-code", "codex", "cursor"].contains(&p.agent.as_str()) {
        return Err(bad("agent must be claude-code, codex or cursor."));
    }
    if p.conversation.is_empty() || p.conversation.chars().count() > 200 {
        return Err(bad("conversation must be 1 to 200 characters."));
    }
    if !p.payload.is_object() {
        return Err(bad("payload must be an object."));
    }
    let leave = || Ok(json!({ "leave": true }));
    let Some(called) = app::known(journal, &p.agent, &p.conversation, now)? else {
        return leave();
    };
    let Some(window) = inner.waits.window() else {
        // The window comes a moment after its host.
        return if p.again.is_some() && inner.waits.can_ask() {
            Ok(json!({ "leave": true, "soon": true }))
        } else {
            leave()
        };
    };
    let Some(asked) = asked(&p.agent, &p.payload) else {
        return leave();
    };
    if let Some(again) = &p.again
        && let Some(ask) = asked_before(journal, p, &asked, &called, again)?
    {
        return go_on(inner, journal, conn, &ask, again, now);
    }
    // Codex and Cursor hold the call back while a hook waits, so nobody may have to look for it.
    if !window.visible
        && journal
            .with(|j| longest_wait(j.db(), &p.agent).map_err(internal))?
            .is_some()
    {
        return leave();
    }
    let only_there = is_only_there(p, &asked);
    // Taken before anything is stored: two hooks cannot both be the last that fits. A hook that does
    // not wait takes none.
    let seat = if only_there {
        None
    } else {
        inner.seat(conn, Duration::ZERO)
    };
    if seat.is_none() && !only_there {
        return leave();
    }
    // The daemon, or LEMON's own connection to the agent it runs, tells the same request.
    if p.agent == "codex" && attached(inner, journal, &called)? || app::leads(journal, &called)? {
        return leave();
    }
    if own::is_ours(&inner.root, &p.agent, &p.conversation, &p.payload) {
        return if p.agent == "cursor" {
            leave()
        } else {
            Ok(json!({ "approval": null, "decided": { "decision": "allow", "message": null } }))
        };
    }
    let (kind, body) = match (p.agent.as_str(), asked.tool.as_str()) {
        ("claude-code", "ExitPlanMode") => {
            let plan = asked.input["plan"].as_str().unwrap_or("");
            let end = plan.floor_char_boundary(LONGEST_PLAN);
            (RequestKind::Plan, json!(plan[..end]))
        }
        ("claude-code", "AskUserQuestion") => match questions(&asked.input) {
            Some(questions) => (RequestKind::Question, questions),
            None => return leave(),
        },
        _ => (RequestKind::Tool, Value::Null),
    };
    // The answer can stand in the record before the host hears of the request, so the lines count from
    // when the hook began (section 7.8). A time that no hook can have is from a clock that was set.
    let at = p.at.unwrap_or(now).clamp(now - asks::STORED_WITHIN, now);
    let mut passes = false;
    let mut passed_by = None;
    let stored = journal.with(|j| {
        j.batch(|j| {
            let session = session_of(j, &called, now)?;
            let place = record::session_place(j.db(), session).map_err(internal)?;
            let tree = place.map_or_else(|| PathBuf::from(&called.cwd), |(_, tree, _)| tree);
            let cwd = asked.cwd.as_deref().unwrap_or(&called.cwd);
            let mut described = described(inner, &asked, &tree, Some(cwd));
            j.transact(|c| {
                let plan = match kind {
                    RequestKind::Plan => asks::proposed(c, &called.workspace)?,
                    _ => None,
                };
                match kind {
                    RequestKind::Plan => {
                        described.title = asks::plan_title(
                            plan.as_ref().map(|plan| plan.title.as_str()),
                            body.as_str(),
                        );
                        described.detail = json!({});
                    }
                    RequestKind::Question => {
                        described.title = question_title(&body);
                        described.detail = json!({});
                    }
                    _ => {}
                }
                let link = json!({ "hook": p.agent });
                let (approval, rule) = store(
                    c,
                    &inner.root,
                    Incoming {
                        workspace: &called.workspace,
                        session,
                        episode: record::current_episode(c, session)?,
                        tool: &p.agent,
                        described,
                        link,
                    },
                    match kind {
                        RequestKind::Tool if !only_there => Covers::Person,
                        _ => Covers::Nothing,
                    },
                    now,
                )?;
                // Every other command of Cursor passes at once (section 7.7).
                passes = p.agent == "cursor"
                    && (rule.is_some() || approval.risk.as_array().is_none_or(Vec::is_empty));
                if passes {
                    // Without a risk it passes by itself, whatever the rules say.
                    let asks = approval
                        .risk
                        .as_array()
                        .is_some_and(|risk| !risk.is_empty());
                    passed_by = rule.filter(|_| asks).map(|rule| rule.id);
                    anyhow::bail!("nothing is asked");
                }
                let ask = Ask {
                    id: approval.id.clone(),
                    session,
                    agent: p.agent.clone(),
                    conversation: p.conversation.clone(),
                    kind,
                    subagent: asked.subagent.clone(),
                    child: asked.child.clone(),
                    plan: plan.map(|plan| plan.id),
                    body: body.clone(),
                    key: same::key(&asked.tool, &asked.input, Path::new(cwd)),
                    place: asks::place_of(&p.agent),
                    process: p.process.or(called.process),
                    at,
                    moved: None,
                    answers: None,
                    mode: None,
                    ended: None,
                };
                asks::insert(c, &ask)?;
                if only_there {
                    asks::to_terminal(c, &ask.id, now)?;
                } else {
                    let modes = suggested_modes(&p.agent, &p.payload);
                    let modes: Vec<&str> = modes.into_iter().map(|(mode, _)| mode).collect();
                    asks::keep_modes(c, &ask.id, &modes)?;
                }
                if rule.is_some() {
                    asks::close(c, &ask, RequestHow::Allowed, RequestBy::Rule, None, now)?;
                } else {
                    asks::told_before(c, &ask)?;
                }
                Ok((approval, rule.is_some()))
            })
            .map_err(internal)
        })
    });
    let (approval, by_rule) = match stored {
        Err(_) if passes => {
            // Nothing is kept of the command, but its rule was used.
            if let Some(rule) = passed_by {
                journal.with(|j| {
                    j.transact(|c| super::rules::count_use(c, &rule, now))
                        .map_err(internal)
                })?;
            }
            return leave();
        }
        stored => stored?,
    };
    if let Some(seat) = seat.filter(|_| !by_rule) {
        seat.keep(&approval.id);
    }
    inner.changed();
    if only_there {
        return leave();
    }
    let decided = by_rule.then(|| json!({ "decision": "allow", "message": null }));
    Ok(json!({ "approval": approval, "decided": decided }))
}

/// The request that the hook asked an earlier host, when it is the same call of the same conversation.
fn asked_before(
    journal: &Shared,
    p: &Params,
    asked: &Asked,
    called: &Called,
    again: &Again,
) -> ApiResult<Option<Ask>> {
    let cwd = asked.cwd.as_deref().unwrap_or(&called.cwd);
    let key = same::key(&asked.tool, &asked.input, Path::new(cwd));
    let ask = journal.with(|j| asks::of(j.db(), &again.approval).map_err(internal))?;
    Ok(ask
        .filter(|ask| ask.agent == p.agent && ask.conversation == p.conversation && ask.key == key))
}

/// The hook of `ask`, whose host went away, waits on at this one (docs/inside.md section 10). An answer
/// that the earlier host stored and did not hand out is the first one, and counts. The time it waited
/// before counts as well.
fn go_on(
    inner: &Inner,
    journal: &Shared,
    conn: u64,
    ask: &Ask,
    again: &Again,
    now: i64,
) -> ApiResult<Value> {
    let seat = inner.seat(conn, Duration::from_millis(again.waited));
    let (approval, decided) = journal.with(|j| {
        j.transact(|c| {
            let approval = record::load(c, &ask.id)?.context("The request is lost")?;
            let ask = asks::of(c, &ask.id)?.context("The request is lost")?;
            if approval.state != "pending" {
                let decided = told(&approval, &ask);
                return Ok((approval, decided));
            }
            if seat.is_some() {
                asks::to_window(c, &ask)?;
                inner.waits.comes_back(&ask.id);
            } else {
                asks::to_terminal(c, &ask.id, now)?;
            }
            Ok((approval, None))
        })
        .map_err(internal)
    })?;
    if approval.state != "pending" {
        return Ok(match decided {
            Some(decided) => json!({ "approval": approval, "decided": decided }),
            None => json!({ "leave": true }),
        });
    }
    let is_kept = seat.is_some();
    if let Some(seat) = seat {
        seat.keep(&ask.id);
    }
    inner.changed();
    if !is_kept {
        return Ok(json!({ "leave": true }));
    }
    Ok(json!({ "approval": approval, "decided": null }))
}

/// Whether only Claude Code itself can allow this: a tool that its MCP server marks as one that needs
/// the person there. An allow from a hook does nothing for it, and Claude Code offers no rule for it
/// either (section 7.3).
fn is_only_there(p: &Params, asked: &Asked) -> bool {
    p.agent == "claude-code"
        && asked.tool.starts_with("mcp__")
        && p.payload["permission_suggestions"] == json!([])
}

/// Whether the agent does nothing while its hook waits. Claude Code asks in the terminal meanwhile.
fn holds_back(agent: &str) -> bool {
    agent != "claude-code"
}

// ---------------------------------------------------------------------------- waiting

/// After how long the hook that waits for `ask` has to go, `None` when it has to now.
pub(super) fn must_go(inner: &Inner, c: &Connection, ask: &Ask) -> Result<Option<Duration>> {
    if ask.place == Where::Terminal {
        return Ok(None);
    }
    // What `set_plan` asks is the agent's own call: it waits as long as the agent does.
    if ask.key.is_empty() {
        return Ok(inner.waits.can_ask().then_some(Duration::MAX));
    }
    let window = inner.waits.window();
    if window.is_none() && !inner.closing.load(Ordering::SeqCst) && !is_replaced(&inner.root) {
        return Ok(None);
    }
    let by_daemon = ask.agent == "codex"
        && crate::transcript::of_root(&inner.root).is_some_and(|t| t.attached(ask.session));
    if by_daemon {
        return Ok(None);
    }
    let Some(wait) = longest_wait(c, &ask.agent)? else {
        return Ok(Some(Duration::MAX));
    };
    if window.is_some_and(|window| !window.visible) {
        return Ok(None);
    }
    Ok(inner
        .waited(&ask.id)
        .and_then(|waited| wait.checked_sub(waited))
        .filter(|left| !left.is_zero()))
}

/// For how long a hook of `agent` can wait, `None` for as long as the person takes. Such a request
/// needs no window that is in sight either: Claude Code asks in its terminal too, and for Codex the
/// person chose it (section 7.6).
fn longest_wait(c: &Connection, agent: &str) -> Result<Option<Duration>> {
    if !holds_back(agent) {
        return Ok(None);
    }
    let wait = match app::store::setting::<i64>(c, "codexWaitMs")?.unwrap_or(WAIT_MS) {
        UNTIL_ANSWERED if agent == "codex" => return Ok(None),
        // The hook of Cursor ends after 600 s, whatever is chosen for Codex.
        UNTIL_ANSWERED => LONGEST,
        wait => wait,
    };
    Ok(Some(Duration::from_millis(
        u64::try_from(wait).unwrap_or(0),
    )))
}

/// Whether the window is gone because LEMON puts a newer version in its place (section 18.6): that one
/// starts by itself, and its host is the next one of the hooks that wait here.
fn is_replaced(root: &Path) -> bool {
    let note = std::fs::read(root.join("app").join("update").join("note.json"));
    note.ok()
        .and_then(|text| serde_json::from_slice::<Value>(&text).ok())
        .and_then(|note| note["at"].as_i64())
        .is_some_and(|at| (0..UPDATE_MS).contains(&(super::now_ms() - at)))
}

/// Lets the hook of `ask` go without an answer: the agent asks by itself. For a plan of `set_plan`
/// nobody asks anywhere else, so its request is over.
pub(super) fn let_go(c: &Connection, ask: &Ask, now: i64) -> Result<()> {
    if ask.key.is_empty() {
        let text = crate::coded!("ask.ended.noWindow", json!({}), "The window was closed");
        asks::close(c, ask, RequestHow::Gone, RequestBy::Window, Some(text), now)?;
        waits::end_approval(c, &ask.id, waits::Why::Withdrawn, now)?;
    } else {
        asks::to_terminal(c, &ask.id, now)?;
    }
    Ok(())
}

impl Inner {
    /// The place of a hook that has `waited` already. `None` when as many hooks wait as can.
    fn seat(&self, conn: u64, waited: Duration) -> Option<Seat<'_>> {
        let mut hooks = lock(&self.hooks);
        (hooks.len() < MOST).then(|| {
            let number = NEXT_HOOK.fetch_add(1, Ordering::Relaxed);
            hooks.push(Hook {
                conn,
                number,
                since: Instant::now()
                    .checked_sub(waited)
                    .unwrap_or_else(Instant::now),
                id: None,
            });
            Seat {
                inner: self,
                number,
            }
        })
    }

    /// For how long the hook that asked `id` waits, `None` when it is gone.
    fn waited(&self, id: &str) -> Option<Duration> {
        let hooks = lock(&self.hooks);
        let hook = hooks.iter().find(|hook| hook.id.as_deref() == Some(id))?;
        Some(hook.since.elapsed())
    }

    /// The hooks of `ids` have what they waited for.
    pub(super) fn hooks_done(&self, ids: &[String]) {
        lock(&self.hooks).retain(|hook| hook.id.as_ref().is_none_or(|id| !ids.contains(id)));
    }

    /// Ends what the hooks that are gone still waited for (section 7.8).
    pub(super) fn end_left(&self, journal: &Shared, at: i64) -> ApiResult<()> {
        let left = std::mem::take(&mut *lock(&self.left));
        if left.is_empty() {
            return Ok(());
        }
        let ended = journal.with(|j| {
            j.transact(|c| {
                let mut ended = Vec::new();
                for (id, waited) in &left {
                    let Some(ask) = asks::of(c, id)?.filter(|ask| ask.place != Where::Terminal)
                    else {
                        continue;
                    };
                    if ask.agent == "codex" && *waited >= CODEX_LIMIT {
                        // Codex ended the hook and asks in its terminal now.
                        asks::to_terminal(c, id, at)?;
                    } else if waits::end_approval(c, id, waits::Why::Withdrawn, at)? {
                        ended.push(id.clone());
                    }
                }
                Ok(ended)
            })
            .map_err(internal)
        })?;
        waits::settled(journal.root(), &ended);
        Ok(())
    }
}

impl Approvals {
    /// A connection is over: the requests its hook waited for end with it (docs/desktop.md section
    /// 7.8). This runs where connections are served, so the journal is left to the module's worker.
    pub(crate) fn closed(&self, journal: &Shared, conn: u64) {
        let inner = &self.inner;
        if inner.closing.load(Ordering::SeqCst) {
            return;
        }
        let mut gone = Vec::new();
        lock(&inner.hooks).retain(|hook| {
            if hook.conn == conn {
                gone.extend(hook.id.clone().map(|id| (id, hook.since.elapsed())));
            }
            hook.conn != conn
        });
        if gone.is_empty() {
            return;
        }
        lock(&inner.left).extend(gone);
        if inner.driven().is_some() {
            inner.changed();
        } else if let Err(error) = inner.end_left(journal, super::now_ms()) {
            eprintln!(
                "LEMON host: the requests of a hook that ended stay open: {}",
                error.message
            );
        }
    }
}

// ---------------------------------------------------------------------------- the answer

/// Whether `decision` is an answer the agent of `ask` can use, and the answers to its questions as
/// the agent gets them.
pub(super) fn check(
    ask: &Ask,
    decision: &str,
    reason: Option<&str>,
    answers: Option<&Map<String, Value>>,
) -> ApiResult<Option<Value>> {
    let refused = |said| Err(refuse(ErrorKind::Invalid, said));
    let allows = decision.starts_with("allow");
    if !matches!(decision, "allow" | "allowAlways" | "deny" | "terminal") {
        return Err(bad(
            "A request of a called conversation takes allow, allowAlways, deny or terminal.",
        ));
    }
    if decision == "terminal" && !(holds_back(&ask.agent) && !ask.key.is_empty()) {
        return Err(bad("Only a hook of Codex or Cursor gives a request back."));
    }
    // A plan of `set_plan` is LEMON's own question (section 7.5).
    if ask.agent == "cursor" && allows && ask.kind != RequestKind::Plan {
        return refused(crate::coded!(
            "ask.refused.cursorAllow",
            json!({}),
            "Cursor asks for permission itself. LEMON can only deny this command."
        ));
    }
    if answers.is_some() && ask.kind != RequestKind::Question {
        return if ask.agent == "codex" {
            refused(crate::coded!(
                "ask.refused.codexWords",
                json!({}),
                "Codex takes only allow or deny for this request."
            ))
        } else {
            Err(bad("Only a question takes answers."))
        };
    }
    match ask.kind {
        RequestKind::Question if allows => {
            if decision != "allow" {
                return Err(bad("No rule answers a question."));
            }
            answers_of(&ask.body, answers).map(Some)
        }
        RequestKind::Plan if decision == "allowAlways" => Err(bad("No rule starts a plan.")),
        RequestKind::Plan if decision == "deny" && reason.is_none() => refused(crate::coded!(
            "ask.refused.planWords",
            json!({}),
            "Write what should change in the plan."
        )),
        _ => Ok(None),
    }
}

/// A permission mode goes with an allow of the person alone, and only one that Claude Code suggested with
/// the request `id` (docs/inside.md section 10).
pub(super) fn check_mode(c: &Connection, id: &str, decision: &str, mode: &str) -> ApiResult<()> {
    if decision != "allow" {
        return Err(bad("A permission mode goes with allow."));
    }
    let modes = asks::modes(c, id).map_err(internal)?;
    if modes.iter().any(|known| known == mode) {
        Ok(())
    } else {
        Err(bad("mode must be one of the modes of the request."))
    }
}

/// The rule behind `Always` is one of those the card offers. Where it counts is the person's choice
/// (docs/inside.md section 6).
pub(super) fn check_rule(approval: &record::Approval, sent: Option<&RuleRequest>) -> ApiResult<()> {
    let signals = record::signals_of(approval);
    let offers = card::offers(approval, &signals);
    if offers.is_empty() {
        return Err(refuse(
            ErrorKind::Invalid,
            crate::coded!(
                "approval.refused.noRule",
                json!({}),
                "No rule covers this command, so it cannot be always allowed. Approve it once."
            ),
        ));
    }
    let mut sent = serde_json::to_value(sent).map_err(internal)?;
    if let Some(rule) = sent.as_object_mut() {
        rule.remove("everywhere");
    }
    if offers.iter().any(|offer| offer.rule == sent) {
        Ok(())
    } else {
        Err(bad("rule must be one of the offers of the request."))
    }
}

/// The answers by the text of their questions, as `updatedInput.answers` takes them (section 7.4).
fn answers_of(questions: &Value, answers: Option<&Map<String, Value>>) -> ApiResult<Value> {
    let nothing = Map::new();
    let answers = answers.unwrap_or(&nothing);
    let asked: Vec<&str> = questions
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|q| q["question"].as_str())
        .collect();
    if answers.keys().any(|text| !asked.contains(&text.as_str())) {
        return Err(bad("answers must name the questions of the request."));
    }
    let mut out = Map::new();
    for text in asked {
        let given = match answers.get(text) {
            Some(Value::String(words)) => words.clone(),
            Some(Value::Array(labels)) if labels.iter().all(Value::is_string) => labels
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", "),
            None => String::new(),
            Some(_) => return Err(bad("An answer is a text or a list of labels.")),
        };
        if given.trim().is_empty() {
            return Err(refuse(
                ErrorKind::Invalid,
                crate::coded!(
                    "ask.refused.unanswered",
                    json!({}),
                    "Answer every question first."
                ),
            ));
        }
        if given.chars().count() > LONGEST_TEXT {
            return Err(refuse(
                ErrorKind::Invalid,
                crate::coded!(
                    "approval.refused.answerLong",
                    json!({ "max": LONGEST_TEXT }),
                    format!("The answer must be at most {LONGEST_TEXT} characters.")
                ),
            ));
        }
        out.insert(text.to_owned(), Value::String(given));
    }
    Ok(Value::Object(out))
}

/// The most letters of the words that go with a denial: a text about a plan can be long.
pub(super) fn longest_reason(ask: Option<&Ask>) -> usize {
    match ask {
        Some(ask) if ask.kind == RequestKind::Plan => LONGEST_TEXT,
        _ => 500,
    }
}

/// What the hook prints of the answer to `ask`, and what the agent is told (sections 7.3 to 7.5).
/// `None` when nobody answered in the window: the hook ends without an answer.
pub(super) fn told(approval: &record::Approval, ask: &Ask) -> Option<Value> {
    // Nobody decided: the plan changed that the agent's own call asked about (section 8.2).
    if let Some(message) = asks::plan_changed(ask) {
        return Some(json!({ "approval": approval.id, "decision": "changed", "message": message }));
    }
    let end = ask.ended.as_ref()?;
    if !matches!(end.by, RequestBy::Window | RequestBy::Rule) {
        return None;
    }
    let (decision, message) = match end.how {
        RequestHow::Allowed | RequestHow::Answered => ("allow", None),
        RequestHow::Denied => {
            let words = approval.reason.as_deref().filter(|words| !words.is_empty());
            let message = match (words, ask.kind) {
                (Some(words), RequestKind::Plan) => format!(
                    "The person did not approve this plan yet and answered in the LEMON window: \"{words}\""
                ),
                (Some(words), _) => {
                    format!("The person denied this and wrote in the LEMON window: \"{words}\"")
                }
                (None, _) => "The person denied this in the LEMON window.".to_owned(),
            };
            ("deny", Some(message))
        }
        RequestHow::Stopped | RequestHow::Gone => return None,
    };
    let mut out = json!({ "approval": approval.id, "decision": decision, "message": message });
    if let Some(answers) = &ask.answers {
        out["answers"] = answers.clone();
    }
    if let Some(mode) = &ask.mode {
        out["mode"] = json!(mode);
    }
    Some(out)
}

// ---------------------------------------------------------------------------- the terminal of Codex

/// Ends the requests of Codex commands that run: the terminal allowed them. Codex writes nothing of
/// a command before it ended, so the processes are looked at (section 7.8). This costs nothing
/// while no request of Codex is in the terminal.
pub(super) fn look(journal: &Shared, now: i64) -> ApiResult<()> {
    let waiting = journal.with(|j| asks::in_terminal_of_codex(j.db()).map_err(internal))?;
    if waiting.is_empty() {
        return Ok(());
    }
    let mut started = processes::running(now);
    if started.is_empty() {
        return Ok(());
    }
    let mut allowed: Vec<(Ask, String)> = Vec::new();
    for ask in waiting {
        let (Some(agent), Some(moved)) = (ask.process, ask.moved) else {
            continue;
        };
        let found = started.iter().position(|process| {
            process.began >= moved
                && same::key("Bash", &json!({ "command": process.argv }), Path::new("")) == ask.key
                && processes::is_below(process.pid, agent)
        });
        if let Some(at) = found {
            let process = started.remove(at);
            allowed.push((ask, format!("pid:{}:{}", process.pid, process.ticks)));
        }
    }
    if allowed.is_empty() {
        return Ok(());
    }
    let ended = journal.with(|j| {
        j.transact(|c| {
            let mut ended = Vec::new();
            for (ask, process) in &allowed {
                // The process of a request before this one, which runs still.
                if !asks::is_told(c, ask.session, process)? {
                    asks::answered_there(c, ask, true, now)?;
                    asks::told_by(c, &ask.id, process)?;
                    ended.push(ask.id.clone());
                }
            }
            Ok(ended)
        })
        .map_err(internal)
    })?;
    waits::settled(journal.root(), &ended);
    Ok(())
}

/// A command that runs.
struct Running {
    pid: u32,
    /// When it began: as the host's clock says it, and as the system counts it, which names it.
    began: i64,
    ticks: u64,
    argv: Vec<String>,
}

/// Whether `agent` started the process, or one above it.
#[cfg(any(target_os = "linux", windows))]
fn is_below(pid: u32, agent: Proc) -> bool {
    use crate::mcp::process::{SAME_START_MS, ancestors};
    ancestors(pid)
        .iter()
        .any(|above| above.pid == agent.pid && (above.start - agent.start).abs() <= SAME_START_MS)
}

#[cfg(target_os = "linux")]
mod processes {
    use super::Running;
    pub(super) use super::is_below;
    use std::fs;

    /// Every process of this person whose command line can be read.
    pub fn running(now: i64) -> Vec<Running> {
        let Ok(folder) = fs::read_dir("/proc") else {
            return Vec::new();
        };
        let Some(up) = fs::read_to_string("/proc/uptime")
            .ok()
            .and_then(|text| text.split_whitespace().next()?.parse::<f64>().ok())
        else {
            return Vec::new();
        };
        // SAFETY: sysconf has no preconditions.
        let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
        folder
            .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse::<u32>().ok())
            .filter_map(|pid| {
                let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
                // The name sits in parentheses and may hold spaces.
                let ticks: u64 = stat[stat.rfind(')')? + 1..]
                    .split_whitespace()
                    .nth(19)?
                    .parse()
                    .ok()?;
                let line = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
                let argv: Vec<String> = line
                    .strip_suffix(b"\0")?
                    .split(|byte| *byte == 0)
                    .map(|word| String::from_utf8_lossy(word).into_owned())
                    .collect();
                // The clock of the kernel counts from its start, so its age says when it began.
                let age = ((up - ticks as f64 / hz) * 1000.0) as i64;
                Some(Running {
                    pid,
                    began: now - age,
                    ticks,
                    argv,
                })
            })
            .collect()
    }
}

#[cfg(windows)]
mod processes {
    use super::Running;
    pub(super) use super::is_below;
    use crate::mcp::process;

    /// Every process whose command line this person may read.
    pub fn running(_now: i64) -> Vec<Running> {
        let read = |pid| {
            let argv = process::arguments(pid)?;
            let began = process::began(pid)?;
            Some(Running {
                pid,
                began,
                ticks: u64::try_from(began).ok()?,
                argv,
            })
        };
        process::all().into_iter().filter_map(read).collect()
    }
}

/// Where no command line can be read, the record of the call closes the card.
#[cfg(not(any(target_os = "linux", windows)))]
mod processes {
    use super::{Proc, Running};

    pub fn running(_now: i64) -> Vec<Running> {
        Vec::new()
    }

    pub fn is_below(_pid: u32, _agent: Proc) -> bool {
        false
    }
}

#[cfg(test)]
pub(crate) mod tests;
