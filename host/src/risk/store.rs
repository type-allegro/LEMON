//! Where risk signals are kept (docs/extension.md section 16.2): a `risk` event in the session
//! and episode of the event that raised it, a row of `risks` (what the same signal for the same
//! call is stored once by) and the session's `risk` count.
use super::{
    Kind, RiskSignal, Severity, does,
    paths::Scope,
    rules::{self, Finding, Why},
    seen,
    text::coded_text,
};
use crate::{coded::Coded, domain::digest, journal::Kept};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    rc::Rc,
    time::{Duration, Instant},
};

/// Events looked at by one `catch_up`; the rest wait for the next transaction.
const BATCH: i64 = 1000;
/// The key of `meta` that is 1 while the last `catch_up` stopped at its limit: events may be left
/// that no rule has seen.
pub(super) const BEHIND: &str = "risk_behind";
/// A signal found before a tool ran is matched with the event of that tool within this time.
const ADOPT_WINDOW: i64 = 10 * 60 * 1000;

fn is_agent(actor: &str) -> bool {
    !matches!(actor, "person" | "git")
}

fn short_line(text: &str, max: usize) -> String {
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if first.chars().count() <= max {
        first.to_owned()
    } else {
        let mut cut: String = first.chars().take(max.saturating_sub(1)).collect();
        cut.push('…');
        cut
    }
}

/// A tool call as a pre-tool hook or an approval request describes it.
#[derive(Debug, Clone, Copy)]
pub struct Call<'a> {
    /// The agent's tool name: `Bash`, `Write`, `WebFetch`, Codex `command`, `fileChange`.
    pub name: &'a str,
    pub input: &'a Value,
    /// The working directory of a command, when the request gives one.
    pub cwd: Option<&'a str>,
    /// The agent's ID of the call (`tool_use_id`, Codex `itemId`): the same call reported twice
    /// is one signal.
    pub id: Option<&'a str>,
    /// The approval kind of section 8.1 (`command`, `edit`, `tool`, `permissions`, `network`).
    pub kind: Option<&'a str>,
    /// Files a request names apart from its input (a Codex `fileChange`).
    pub files: &'a [String],
}

impl<'a> Call<'a> {
    pub fn new(name: &'a str, input: &'a Value) -> Call<'a> {
        Call {
            name,
            input,
            cwd: None,
            id: None,
            kind: None,
            files: &[],
        }
    }
}

struct Place {
    workspace: String,
    actor: String,
    scope: Scope,
    tree_abs: PathBuf,
}

/// How long a scope is reused: resolving the trees touches the file system, and an ingest of
/// thousands of events asks for the same one each time.
const SCOPE_TTL: Duration = Duration::from_secs(30);
const SCOPE_CAPACITY: usize = 64;

thread_local! {
    static SCOPES: RefCell<HashMap<String, (Instant, Rc<Place>)>> = RefCell::new(HashMap::new());
}

fn make_place(
    workspace: String,
    actor: String,
    tree: String,
    root: String,
    listed: &str,
) -> Rc<Place> {
    let key = format!("{workspace}\u{1}{actor}\u{1}{tree}\u{1}{root}\u{1}{listed}");
    SCOPES.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some((at, place)) = cache.get(&key)
            && at.elapsed() < SCOPE_TTL
        {
            return Rc::clone(place);
        }
        if cache.len() >= SCOPE_CAPACITY {
            cache.clear();
        }
        let root = PathBuf::from(root);
        let join = |t: &str| {
            if t.is_empty() {
                root.clone()
            } else {
                root.join(t)
            }
        };
        let mut trees = vec![join(&tree)];
        let others: Vec<String> = serde_json::from_str(listed).unwrap_or_default();
        trees.extend(others.iter().map(|path| join(path)));
        trees.push(root.clone());
        let tree_abs = join(&tree);
        let scope = Scope::from_environment(&trees, &tree_abs);
        let place = Rc::new(Place {
            workspace,
            actor,
            scope,
            tree_abs,
        });
        cache.insert(key, (Instant::now(), Rc::clone(&place)));
        place
    })
}

const PLACE_SESSION_SQL: &str = "SELECT workspace, actor, tree FROM sessions WHERE id=?1";
const PLACE_WORKSPACE_SQL: &str = "SELECT root,
       (SELECT json_group_array(path) FROM trees WHERE workspace=?1)
     FROM workspaces WHERE id=?1";

fn place(
    c: &Connection,
    session: i64,
    cache: &mut HashMap<i64, Option<Rc<Place>>>,
) -> Result<bool> {
    if cache.contains_key(&session) {
        return Ok(cache[&session].is_some());
    }
    // Two lookups by key: SQLite answers them several times faster than one join of the tables.
    let session_row: Option<(String, String, String)> = c
        .prepare_cached(PLACE_SESSION_SQL)?
        .query_row([session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let found = match session_row {
        Some((workspace, actor, tree)) => c
            .prepare_cached(PLACE_WORKSPACE_SQL)?
            .query_row([&workspace], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()?
            .map(|(root, listed)| make_place(workspace, actor, tree, root, &listed)),
        None => None,
    };
    cache.insert(session, found);
    Ok(cache[&session].is_some())
}

fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

fn signal_id(session: i64, identity: &str, kind: Kind) -> String {
    let h = digest(format!("{session}\n{identity}\n{}", kind.as_str()).as_bytes());
    format!("r-{}", &h[..16])
}

fn signal(
    session: i64,
    identity: &str,
    f: &Finding,
    event: Option<i64>,
    approval: Option<&str>,
    at: i64,
) -> RiskSignal {
    RiskSignal {
        id: signal_id(session, identity, f.kind()),
        kind: f.kind(),
        severity: f.severity,
        text: coded_text(&f.why),
        event,
        approval: approval.map(str::to_owned),
        path: f.path.clone(),
        command: f.command.clone(),
        at,
    }
}

/// The episode an event of `session` at `at` belongs to.
fn episode_at(c: &Connection, session: i64, at: i64) -> Result<Option<i64>> {
    Ok(c.row(
        "SELECT id FROM episodes WHERE session=?1 AND started<=?2
         ORDER BY started DESC, id DESC LIMIT 1",
        params![session, at],
        |r| r.get(0),
    )
    .optional()?)
}

struct Origin<'a> {
    session: i64,
    episode: Option<i64>,
    call: Option<&'a str>,
}

/// Stores `signal` unless it is stored already. A signal that is stored but did not know its
/// event or its approval learns it. Returns whether a new signal was stored.
fn store(
    c: &Connection,
    place: &Place,
    origin: &Origin<'_>,
    signal: &RiskSignal,
    adopt_by_content: bool,
) -> Result<bool> {
    let known: Option<String> = c
        .row("SELECT id FROM risks WHERE id=?1", [&signal.id], |r| {
            r.get(0)
        })
        .optional()?;
    if known.is_some() {
        link(c, &signal.id, signal.event, signal.approval.as_deref())?;
        return Ok(false);
    }
    // A request without a call ID: its hook's signal learned the approval when it was made.
    if let Some(approval) = &signal.approval {
        let by_approval: Option<String> = c
            .row(
                "SELECT id FROM risks WHERE approval=?1 AND kind=?2 LIMIT 1",
                params![approval, signal.kind.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = by_approval {
            link(c, &id, signal.event, None)?;
            return Ok(false);
        }
    }
    if let Some(event) = signal.event {
        let by_event: Option<String> = c
            .row(
                "SELECT id FROM risks WHERE event=?1 AND kind=?2 LIMIT 1",
                params![event, signal.kind.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = by_event {
            link(c, &id, signal.event, signal.approval.as_deref())?;
            return Ok(false);
        }
    }
    if let Some(call) = origin.call {
        // `CROSS` has SQLite begin with the events of the call: from the risks it would go over all of
        // the session, for each command of a long one.
        let by_call: Option<String> = c
            .row(
                "SELECT r.id FROM events e CROSS JOIN risks r ON r.event=e.id
                 WHERE r.session=?1 AND r.kind=?2 AND e.call=?3 LIMIT 1",
                params![origin.session, signal.kind.as_str(), call],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = by_call {
            link(c, &id, signal.event, signal.approval.as_deref())?;
            return Ok(false);
        }
    }
    if adopt_by_content && signal.event.is_some() {
        let found: Option<String> = c
            .row(
                "SELECT id FROM risks WHERE session=?1 AND kind=?2 AND event IS NULL
                   AND COALESCE(path, '')=COALESCE(?3, '') AND COALESCE(command, '')=COALESCE(?4, '')
                   AND at<=?5+60000 AND at>=?5-?6
                 ORDER BY at DESC LIMIT 1",
                params![
                    origin.session,
                    signal.kind.as_str(),
                    signal.path,
                    signal.command,
                    signal.at,
                    ADOPT_WINDOW
                ],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = found {
            link(c, &id, signal.event, signal.approval.as_deref())?;
            return Ok(false);
        }
    }
    let seq = next_seq(c)?;
    c.run(
        "INSERT INTO risks(id, workspace, session, kind, severity, text, event, approval, path,
           command, at, seq) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            signal.id,
            place.workspace,
            origin.session,
            signal.kind.as_str(),
            signal.severity.as_str(),
            serde_json::to_string(&signal.text)?,
            signal.event,
            signal.approval,
            signal.path,
            signal.command,
            signal.at,
            seq
        ],
    )?;
    c.run(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'risk', ?7, ?8, '[]', ?9, ?10, NULL, NULL)",
        params![
            seq,
            place.workspace,
            origin.session,
            origin.episode,
            signal.at,
            place.actor,
            short_line(&signal.text.text, 140),
            serde_json::to_string(&signal.text)?,
            serde_json::to_string(&json!({ "kind": "risk", "signal": signal }))?,
            origin.call
        ],
    )?;
    let session_seq = next_seq(c)?;
    c.run(
        "UPDATE sessions SET risk=risk+1, seq=?2 WHERE id=?1",
        params![origin.session, session_seq],
    )?;
    Ok(true)
}

/// Tells a stored signal the event or the approval it belongs to.
fn link(c: &Connection, id: &str, event: Option<i64>, approval: Option<&str>) -> Result<()> {
    let (old_event, old_approval, session): (Option<i64>, Option<String>, i64) = c.row(
        "SELECT event, approval, session FROM risks WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let new_event = old_event.or(event);
    let new_approval = old_approval.clone().or_else(|| approval.map(str::to_owned));
    if new_event == old_event && new_approval == old_approval {
        return Ok(());
    }
    let seq = next_seq(c)?;
    c.run(
        "UPDATE risks SET event=?2, approval=?3, seq=?4 WHERE id=?1",
        params![id, new_event, new_approval, seq],
    )?;
    // The `risk` event carries the signal: rewrite it, so that its `seq` says it changed.
    let stored: Option<(i64, String)> = c
        .row(
            "SELECT id, detail FROM events WHERE session=?1 AND kind='risk'
               AND json_extract(detail, '$.signal.id')=?2",
            params![session, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((event_id, detail)) = stored {
        let mut detail: Value = serde_json::from_str(&detail)?;
        detail["signal"]["event"] = json!(new_event);
        detail["signal"]["approval"] = json!(new_approval);
        let seq = next_seq(c)?;
        c.run(
            "UPDATE events SET detail=?2, seq=?3 WHERE id=?1",
            params![event_id, serde_json::to_string(&detail)?, seq],
        )?;
    }
    Ok(())
}

fn call_findings(scope: &Scope, call: &Call<'_>) -> Vec<Finding> {
    let scope = match call.cwd {
        Some(dir) => scope.with_cwd(dir),
        None => scope.clone(),
    };
    let mut found = rules::classify_tool(&scope, call.name, call.input);
    for file in call.files {
        found.extend(rules::classify_write(&scope, file));
    }
    let network = match call.kind {
        Some("network") => true,
        Some("permissions") => call
            .input
            .pointer("/permissions/network")
            .is_some_and(|v| !v.is_null() && v != &json!(false)),
        _ => false,
    };
    if network {
        let host = ["host", "hostname", "domain"]
            .iter()
            .find_map(|k| call.input.get(*k).and_then(Value::as_str))
            .or_else(|| {
                call.input
                    .pointer("/permissions/network/host")
                    .and_then(Value::as_str)
            })
            .unwrap_or("")
            .to_owned();
        found.push(Finding {
            why: Why::NetPermission { host },
            severity: Severity::Warn,
            path: None,
            command: None,
        });
    }
    rules::merge(found)
}

/// The paths outside the repository that the command of a call names.
fn call_names(scope: &Scope, call: &Call<'_>) -> Vec<String> {
    rules::command_of(call.name, call.input).map_or_else(Vec::new, |(command, cwd)| {
        match cwd.as_deref().or(call.cwd) {
            Some(dir) => rules::named_outside(&scope.with_cwd(dir), &command),
            None => rules::named_outside(scope, &command),
        }
    })
}

/// The request a call waits for, or was decided by.
fn asked_for(c: &Connection, session: i64, call: &str) -> Result<Option<String>> {
    Ok(c.prepare_cached(
        "SELECT id FROM approvals WHERE session=?1 AND call=?2 AND state IN ('pending', 'approved')
         ORDER BY requested DESC LIMIT 1",
    )?
    .query_row(params![session, call], |r| r.get(0))
    .optional()?)
}

/// The request that waits and lists the signal `id`: the agent asked for the call before its event
/// was read.
fn waits_with(c: &Connection, session: i64, id: &str) -> Result<Option<String>> {
    Ok(c.prepare_cached(
        "SELECT a.id FROM approvals a, json_each(a.risk) listed
         WHERE a.session=?1 AND a.state='pending' AND json_extract(listed.value, '$.id')=?2
         ORDER BY a.requested DESC LIMIT 1",
    )?
    .query_row(params![session, id], |r| r.get(0))
    .optional()?)
}

fn pre_identity(call: &Call<'_>) -> String {
    match call.id {
        Some(id) => id.to_owned(),
        None => format!(
            "pre:{}",
            digest(format!("{}\n{}", call.name, call.input).as_bytes())
        ),
    }
}

/// Detects the risk of a tool about to run, from its input (a pre-tool hook), and stores each
/// new signal as a `risk` event of the session. Returns the number of new signals.
pub fn before_tool(c: &Connection, session: i64, call: &Call<'_>, at: i64) -> Result<usize> {
    let mut cache = HashMap::new();
    if !place(c, session, &mut cache)? {
        return Ok(0);
    }
    let Some(place) = cache.get(&session).and_then(Option::as_ref) else {
        return Ok(0);
    };
    let identity = pre_identity(call);
    let episode = episode_at(c, session, at)?;
    let found = call_findings(&place.scope, call);
    if let Some(id) = call.id
        && !found.iter().any(|f| f.kind() == Kind::OutsideWrite)
    {
        seen::before(c, session, id, at, &call_names(&place.scope, call))?;
    }
    // The agent asked for this call before its hook was read: the request names the risk.
    let asked = match call.id {
        Some(id) => asked_for(c, session, id)?,
        None => None,
    };
    let mut stored = 0;
    for f in found {
        let s = signal(session, &identity, &f, None, asked.as_deref(), at);
        let origin = Origin {
            session,
            episode,
            call: call.id,
        };
        stored += usize::from(store(c, place, &origin, &s, false)?);
    }
    Ok(stored)
}

/// The risk list of an approval request: what the request would do, found from its input before
/// it runs. The approval keeps the list and `approval_decided` stores it. The signals the pre-tool
/// hook of the same call stored learn the approval here: one event is one notification, and the
/// approval's names the risk (section 16.3).
pub fn approval_signals(
    c: &Connection,
    session: i64,
    approval: &str,
    call: &Call<'_>,
    at: i64,
) -> Result<Vec<RiskSignal>> {
    let mut cache = HashMap::new();
    if !place(c, session, &mut cache)? {
        return Ok(Vec::new());
    }
    let Some(place) = cache.get(&session).and_then(Option::as_ref) else {
        return Ok(Vec::new());
    };
    let identity = call
        .id
        .map_or_else(|| format!("approval:{approval}"), str::to_owned);
    let signals: Vec<RiskSignal> = call_findings(&place.scope, call)
        .iter()
        .map(|f| signal(session, &identity, f, None, Some(approval), at))
        .collect();
    for s in &signals {
        if let Some(id) = announced(c, session, s)? {
            link(c, &id, None, Some(approval))?;
        }
    }
    Ok(signals)
}

/// What the command of an approval request does to files inside the repository, in plain words
/// (`Approval.detail.does`); `None` when the request is no command. `reads` says that every part of
/// the command only reads.
pub fn approval_does(
    c: &Connection,
    session: i64,
    call: &Call<'_>,
    reads: bool,
) -> Result<Option<Vec<Coded>>> {
    let Some((command, cwd)) = rules::command_of(call.name, call.input) else {
        return Ok(None);
    };
    let mut cache = HashMap::new();
    if !place(c, session, &mut cache)? {
        return Ok(None);
    }
    let Some(place) = cache.get(&session).and_then(Option::as_ref) else {
        return Ok(None);
    };
    let scope = match cwd.as_deref().or(call.cwd) {
        Some(dir) => place.scope.with_cwd(dir),
        None => place.scope.clone(),
    };
    Ok(Some(does::sentences(&scope, &command, reads)))
}

/// The signal the pre-tool hook of a request stored: the one of the same call or, when the agent
/// gave the request no call ID, the newest of the same words that no tool and no request has yet.
fn announced(c: &Connection, session: i64, s: &RiskSignal) -> Result<Option<String>> {
    Ok(c.prepare_cached(
        "SELECT id FROM risks WHERE id=?1
           OR (session=?2 AND kind=?3 AND event IS NULL AND approval IS NULL
               AND COALESCE(path, '')=COALESCE(?4, '') AND COALESCE(command, '')=COALESCE(?5, '')
               AND at BETWEEN ?6-60000 AND ?6+60000)
         ORDER BY id<>?1, at DESC LIMIT 1",
    )?
    .query_row(
        params![s.id, session, s.kind.as_str(), s.path, s.command, s.at],
        |r| r.get(0),
    )
    .optional()?)
}

/// An approval was decided: its signals become `risk` events of its session (the ones already
/// stored from an event or a hook learn their approval). Returns the number stored.
pub fn approval_decided(c: &Connection, approval: &str) -> Result<usize> {
    let row: Option<(i64, Option<String>, String)> = c
        .row(
            "SELECT session, call, risk FROM approvals WHERE id=?1",
            [approval],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((session, call, risk)) = row else {
        return Ok(0);
    };
    let signals: Vec<RiskSignal> = serde_json::from_str(&risk).unwrap_or_default();
    let mut cache = HashMap::new();
    if signals.is_empty() || !place(c, session, &mut cache)? {
        return Ok(0);
    }
    let Some(place) = cache.get(&session).and_then(Option::as_ref) else {
        return Ok(0);
    };
    let mut stored = 0;
    for mut s in signals {
        s.approval = Some(approval.to_owned());
        let origin = Origin {
            session,
            episode: episode_at(c, session, s.at)?,
            call: call.as_deref(),
        };
        stored += usize::from(store(c, place, &origin, &s, call.is_none())?);
    }
    Ok(stored)
}

fn text_of(detail: &Value, key: &str) -> Option<String> {
    detail.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// The files the events of an episode deleted and that are still gone: those whose version says
/// that the path held no file after it (`versions.missing`), of an edit or, past the limit of the
/// scan, of the command itself (section 4.8). Where a version does not know, an edit that only
/// took lines away counts.
fn deleted_paths(c: &Connection, session: i64, episode: i64, tree: &Path) -> Result<Vec<String>> {
    let mut stmt = c.prepare_cached(
        "SELECT v.path FROM events e JOIN versions v ON v.event=e.id
         WHERE e.session=?1 AND e.episode=?2 AND e.kind IN ('edit', 'command') AND v.missing=1
         UNION
         SELECT json_extract(e.detail, '$.path') FROM events e
           LEFT JOIN versions v ON v.id=CAST(json_extract(e.detail, '$.version') AS INTEGER)
         WHERE e.session=?1 AND e.episode=?2 AND e.kind='edit' AND v.missing IS NULL
           AND json_extract(e.detail, '$.added')=0 AND json_extract(e.detail, '$.removed')>0",
    )?;
    let mut out = Vec::new();
    for path in stmt.query_map(params![session, episode], |r| r.get::<_, Option<String>>(0))? {
        if let Some(path) = path?
            && std::fs::symlink_metadata(tree.join(&path)).is_err()
        {
            out.push(path);
        }
    }
    Ok(out)
}

/// An event that deleted files: its session, episode, ID, the command it came from and its time.
type Deleting = (i64, i64, i64, Option<i64>, i64);

/// The newest event of each episode that wrote a version without a file with a `seq` after
/// `mark`, up to `last`. A scan that stored more deletions than edits shows them only here.
fn deletions(c: &Connection, mark: i64, last: i64) -> Result<Vec<Deleting>> {
    let mut stmt = c.prepare_cached(
        "SELECT e.session, e.episode, MAX(e.id),
           CASE WHEN e.kind='command' THEN e.id
             ELSE CAST(json_extract(e.detail, '$.via') AS INTEGER) END, e.at
         FROM versions v JOIN events e ON e.id=v.event JOIN sessions s ON s.id=e.session
         WHERE v.missing=1 AND v.seq>?1 AND v.seq<=?2 AND e.episode IS NOT NULL
           AND s.actor NOT IN ('person', 'git')
         GROUP BY e.session, e.episode",
    )?;
    let rows = stmt.query_map(params![mark, last], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

thread_local! {
    static RUNS: Cell<u64> = const { Cell::new(0) };
    static TIME: Cell<Duration> = const { Cell::new(Duration::ZERO) };
}

/// How many times `catch_up` ran on this thread, for tests.
#[doc(hidden)]
pub fn catch_up_runs() -> u64 {
    RUNS.with(Cell::get)
}

/// How long `catch_up` ran on this thread altogether, for tests.
#[doc(hidden)]
pub fn catch_up_time() -> Duration {
    TIME.with(Cell::get)
}

/// Detects risk in the events stored since the last call, in the same transaction that stored
/// them. When no event was stored since, it reads three rows and writes nothing. At most 1000 events
/// are looked at per call; the next call carries on. Returns the number of new signals.
pub fn catch_up(c: &Connection) -> Result<usize> {
    let start = Instant::now();
    let found = detect(c);
    RUNS.with(|runs| runs.set(runs.get() + 1));
    TIME.with(|time| time.set(time.get() + start.elapsed()));
    found
}

fn detect(c: &Connection) -> Result<usize> {
    struct Row {
        id: i64,
        seq: i64,
        session: i64,
        episode: Option<i64>,
        at: i64,
        kind: String,
        detail: Value,
        /// The text of a `command` event, read by SQLite so that most rows are not parsed here.
        actor: String,
        command: Option<String>,
        declined: bool,
        call: Option<String>,
    }
    // Whether files were deleted since is asked with the rest: a statement of its own costs as much
    // as all four of these.
    let (current, mark, behind, deleted): (i64, i64, bool, bool) = c
        .prepare_cached(
            "SELECT (SELECT value FROM meta WHERE key='seq'), mark,
                    COALESCE((SELECT value FROM meta WHERE key=?1), 0),
                    EXISTS(SELECT 1 FROM versions WHERE missing=1 AND seq>mark)
             FROM (SELECT COALESCE((SELECT value FROM meta WHERE key='risk_mark'), 0) AS mark)",
        )?
        .query_row([BEHIND], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
    if mark >= current {
        return Ok(0);
    }
    let mut cache: HashMap<i64, Option<Rc<Place>>> = HashMap::new();
    let rows: Vec<Row> = {
        // The limit is written into the statement: as a parameter SQLite plans it slowly.
        let mut stmt = c.prepare_cached(&format!(
            "SELECT e.id, e.seq, e.session, e.episode, e.at, e.kind,
               CASE WHEN e.kind='command' THEN NULL ELSE e.detail END, e.call,
               s.actor,
               CASE WHEN e.kind='command' THEN json_extract(e.detail, '$.command') END,
               COALESCE(json_extract(e.detail, '$.declined'), 0)
             FROM events e JOIN sessions s ON s.id=e.session
             WHERE e.seq>?1
               AND (e.kind='command' OR e.kind='edit' OR e.kind='read' OR e.kind='tool')
             ORDER BY e.seq LIMIT {BATCH}"
        ))?;
        let mut out = Vec::new();
        let mut query = stmt.query([mark])?;
        while let Some(r) = query.next()? {
            let session: i64 = r.get(2)?;
            let detail: Option<String> = r.get(6)?;
            out.push(Row {
                id: r.get(0)?,
                seq: r.get(1)?,
                session,
                episode: r.get(3)?,
                at: r.get(4)?,
                kind: r.get(5)?,
                detail: detail
                    .and_then(|d| serde_json::from_str(&d).ok())
                    .unwrap_or(Value::Null),
                actor: r.get(8)?,
                command: r.get(9)?,
                declined: r.get::<_, Option<bool>>(10)?.unwrap_or(false),
                call: r.get(7)?,
            });
        }
        out
    };
    let full = i64::try_from(rows.len()).unwrap_or(0) >= BATCH;
    let new_mark = if full {
        rows.last().map_or(mark, |r| r.seq)
    } else {
        current
    };
    let (mut stored, mut wrote) = (0, false);
    let mut deleting: Vec<Deleting> = Vec::new();
    for row in &rows {
        if !is_agent(&row.actor) || row.declined {
            continue;
        }
        // A command with nothing in it that any rule looks for needs no place.
        let names = row.command.as_deref().is_some_and(rules::may_name);
        if row.kind == "command" && !names && row.command.as_deref().is_none_or(rules::is_quiet) {
            continue;
        }
        if !place(c, row.session, &mut cache)? {
            continue;
        }
        let Some(place) = cache.get(&row.session).and_then(Option::as_ref) else {
            continue;
        };
        let found: Vec<Finding> = match row.kind.as_str() {
            "command" => {
                let command = row.command.as_deref().unwrap_or("");
                let mut found = rules::classify_command(&place.scope, command);
                if names && !found.iter().any(|f| f.kind() == Kind::OutsideWrite) {
                    let event = (row.id, row.at);
                    let call = row.call.as_deref();
                    let seen = seen::after(c, &place.scope, row.session, event, call, command)?;
                    found.extend(seen.map(|seen| Finding::seen(seen, command)));
                }
                found
            }
            "edit" => {
                if row.detail.get("added").and_then(Value::as_i64) == Some(0)
                    && row
                        .detail
                        .get("removed")
                        .and_then(Value::as_i64)
                        .unwrap_or(0)
                        > 0
                    && let Some(episode) = row.episode
                {
                    deleting.push((
                        row.session,
                        episode,
                        row.id,
                        row.detail.get("via").and_then(Value::as_i64),
                        row.at,
                    ));
                }
                let mut found: Vec<Finding> = text_of(&row.detail, "path")
                    .map(|path| rules::classify_write(&place.scope, &path))
                    .unwrap_or_default();
                // A manifest a command changed (the scan of section 4.8) is the signal that
                // command raised before it ran, when it raised one: the same call, stored once.
                if let Some(via) = row.detail.get("via").and_then(Value::as_i64)
                    && found.iter().any(|f| f.kind() == Kind::Dependencies)
                    && command_changes_dependencies(c, &place.scope, via)?
                {
                    found.retain(|f| f.kind() != Kind::Dependencies);
                }
                found
            }
            "read" => row
                .detail
                .get("paths")
                .and_then(Value::as_array)
                .map(|paths| {
                    paths
                        .iter()
                        .filter_map(Value::as_str)
                        .flat_map(|p| rules::classify_read(&place.scope, p))
                        .collect()
                })
                .unwrap_or_default(),
            "tool" => match (text_of(&row.detail, "name"), row.detail.get("input")) {
                (Some(name), Some(input)) => {
                    let mut found = rules::classify_tool(&place.scope, &name, input);
                    // A write that failed wrote nothing; the call was judged before it ran.
                    if row.detail.get("failed").and_then(Value::as_bool) == Some(true) {
                        found.retain(|f| {
                            f.kind() != Kind::OutsideWrite && f.kind() != Kind::Dependencies
                        });
                    }
                    found
                }
                _ => Vec::new(),
            },
            _ => Vec::new(),
        };
        let identity = row
            .call
            .clone()
            .unwrap_or_else(|| format!("event:{}", row.id));
        // The manifests one command changed are one signal of that command, however many files.
        let via = (row.kind == "edit")
            .then(|| row.detail.get("via").and_then(Value::as_i64))
            .flatten();
        for f in rules::merge(found) {
            let identity = match via {
                Some(via) if f.kind() == Kind::Dependencies => format!("via:{via}"),
                _ => identity.clone(),
            };
            let at = match &f.why {
                Why::Seen(seen) => seen.at,
                _ => row.at,
            };
            let mut s = signal(row.session, &identity, &f, Some(row.id), None, at);
            // The request of the call may have been read before its event: it names the risk.
            if row.call.is_some() {
                s.approval = waits_with(c, row.session, &s.id)?;
            }
            let origin = Origin {
                session: row.session,
                episode: row.episode,
                call: row.call.as_deref(),
            };
            stored += usize::from(store(c, place, &origin, &s, true)?);
            wrote = true;
        }
    }
    // Twenty files deleted within one turn, found from the deletions the command scan stored.
    if deleted {
        for found in deletions(c, mark, new_mark)? {
            place(c, found.0, &mut cache)?;
            deleting.push(found);
        }
    }
    let mut seen: Vec<(i64, i64)> = Vec::new();
    for (session, episode, event, via, at) in deleting.into_iter().rev() {
        if seen.contains(&(session, episode)) {
            continue;
        }
        seen.push((session, episode));
        let Some(place) = cache.get(&session).and_then(Option::as_ref) else {
            continue;
        };
        let started: i64 = c
            .row("SELECT started FROM episodes WHERE id=?1", [episode], |r| {
                r.get(0)
            })
            .optional()?
            .unwrap_or(0);
        let raised: bool = c.row(
            "SELECT EXISTS(SELECT 1 FROM risks WHERE session=?1 AND kind='mass-delete' AND at>=?2)",
            params![session, started],
            |r| r.get(0),
        )?;
        if raised {
            continue;
        }
        let paths = deleted_paths(c, session, episode, &place.tree_abs)?;
        if paths.len() < rules::MASS_DELETE {
            continue;
        }
        let command: Option<String> = match via {
            Some(via) => c
                .row("SELECT detail FROM events WHERE id=?1", [via], |r| {
                    r.get::<_, String>(0)
                })
                .optional()?
                .and_then(|d| serde_json::from_str::<Value>(&d).ok())
                .and_then(|d| text_of(&d, "command"))
                .map(|t| t.chars().take(500).collect()),
            None => None,
        };
        let finding = Finding {
            why: Why::Delete { count: paths.len() },
            severity: Severity::Danger,
            path: None,
            command,
        };
        let s = signal(
            session,
            &format!("turn:{episode}"),
            &finding,
            Some(via.unwrap_or(event)),
            None,
            at,
        );
        let origin = Origin {
            session,
            episode: Some(episode),
            call: None,
        };
        stored += usize::from(store(c, place, &origin, &s, false)?);
        wrote = true;
    }
    // A client that read these sessions while events of them were left was told that their counts are
    // not known (section 16.3): it is sent their records again.
    if behind {
        let told: BTreeSet<i64> = rows.iter().map(|row| row.session).collect();
        for session in told {
            let seq = next_seq(c)?;
            c.prepare_cached("UPDATE sessions SET seq=?2 WHERE id=?1")?
                .execute(params![session, seq])?;
        }
    }
    // Only a signal and a session told again moved the journal since it was read.
    let end = if full || (!wrote && !behind) {
        new_mark
    } else {
        next_mark(c, new_mark)?
    };
    if full != behind {
        c.run(
            "INSERT INTO meta(key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![BEHIND, i64::from(full)],
        )?;
    }
    if end != mark {
        let changed = c
            .prepare_cached("UPDATE meta SET value=?1 WHERE key='risk_mark'")?
            .execute([end])?;
        if changed == 0 {
            c.run(
                "INSERT INTO meta(key, value) VALUES ('risk_mark', ?1)",
                [end],
            )?;
        }
    }
    Ok(stored)
}

/// Whether the command of event `via` changes dependency manifests by the rules of section 16.1,
/// so that it raised `dependencies` itself before it ran.
fn command_changes_dependencies(c: &Connection, scope: &Scope, via: i64) -> Result<bool> {
    let command: Option<String> = c
        .prepare_cached(
            "SELECT json_extract(detail, '$.command') FROM events WHERE id=?1 AND kind='command'",
        )?
        .query_row([via], |r| r.get(0))
        .optional()?
        .flatten();
    Ok(command.is_some_and(|command| {
        rules::classify_command(scope, &command)
            .iter()
            .any(|f| f.kind() == Kind::Dependencies)
    }))
}

/// The mark after this batch: everything stored so far, the risk events just written included.
fn next_mark(c: &Connection, floor: i64) -> Result<i64> {
    let current: i64 = c
        .prepare_cached("SELECT value FROM meta WHERE key='seq'")?
        .query_row([], |r| r.get(0))?;
    Ok(current.max(floor))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        journal::Journal,
        usage::store::tests::{session, steps},
    };

    /// The signal of a request learns its command when the person answered. Neither that nor the
    /// question whether it is stored looks at the other signals and events of the session. The steps of
    /// SQLite are counted and not the time, which other work on the computer changes.
    #[test]
    fn a_signal_is_found_and_changed_as_quickly_in_a_long_conversation() {
        let cost = |others: i64| {
            let mut journal = Journal::memory().unwrap();
            let id = session(&mut journal);
            let c = journal.db();
            let mut places = HashMap::new();
            assert!(place(c, id, &mut places).unwrap());
            let place = places[&id].as_ref().unwrap();
            let store = |n: i64, event: Option<i64>| {
                let call = format!("call-{n}");
                let origin = Origin {
                    session: id,
                    episode: None,
                    call: Some(&call),
                };
                let signal = RiskSignal {
                    id: format!("signal-{n}-{}", event.is_some()),
                    kind: Kind::Force,
                    severity: Severity::Danger,
                    text: coded_text(&Why::ForcePush),
                    event,
                    approval: event.is_none().then(|| format!("approval-{n}")),
                    path: None,
                    command: Some("git push --force".to_owned()),
                    at: n * 1000,
                };
                store(c, place, &origin, &signal, false).unwrap()
            };
            for n in 0..others {
                assert!(store(n, Some(1_000_000 + n)));
            }
            assert!(store(others, None));
            steps(c);
            let id = format!("signal-{others}-false");
            link(c, &id, Some(1_000_000 + others), None).unwrap();
            let told: i64 = c
                .query_row(
                    "SELECT json_extract(detail, '$.signal.event') FROM events
                     WHERE kind='risk' ORDER BY id DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(told, 1_000_000 + others, "its event says it too");
            assert!(!store(others, Some(1_000_000 + others)), "stored already");
            steps(c)
        };
        let (few, many) = (cost(5), cost(1_000));
        assert!(
            many <= few + few / 5,
            "{few} steps after 5 signals, {many} after 1,000"
        );
    }
}
