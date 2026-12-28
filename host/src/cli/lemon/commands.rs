//! The commands of `lemonade` that talk to a host (docs/extension.md section 21.1).
use super::{
    Ctx, Done, Fail,
    args::{Parsed, Spec, parse},
    out, text,
};
use lemonade_host::{flow::files::MAX_SOURCE, journal::UNNAMED};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashSet},
    io::{self, IsTerminal},
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant},
};

pub const STATUS: Spec = Spec {
    values: &["--root", "--host"],
    repeated: &[],
    switches: &["--json"],
    words: 0,
};
pub const SESSIONS: Spec = Spec {
    values: &["--root", "--host", "--workspace"],
    repeated: &[],
    switches: &["--json"],
    words: 2,
};
pub const EVENTS: Spec = Spec {
    values: &["--root", "--host", "--workspace", "--after"],
    repeated: &[],
    switches: &["--json", "--follow", "--check"],
    words: 0,
};
pub const LOG: Spec = Spec {
    values: &[
        "--root",
        "--host",
        "--workspace",
        "--kind",
        "--summary",
        "--tool",
        "--session",
        "--detail",
    ],
    repeated: &["--file"],
    switches: &["--json"],
    words: 0,
};
pub const STEP: Spec = Spec {
    values: &[
        "--root",
        "--host",
        "--workspace",
        "--kind",
        "--text",
        "--tool",
        "--session",
    ],
    repeated: &[],
    switches: &["--json"],
    words: 0,
};
pub const NOTE: Spec = Spec {
    values: &[
        "--root",
        "--host",
        "--workspace",
        "--key",
        "--value",
        "--why",
        "--paths",
        "--tool",
        "--session",
    ],
    repeated: &[],
    switches: &["--json"],
    words: 0,
};
pub const WHY: Spec = Spec {
    values: &["--root", "--host", "--workspace"],
    repeated: &[],
    switches: &["--json"],
    words: 1,
};
pub const DECISIONS: Spec = Spec {
    values: &["--root", "--host", "--workspace"],
    repeated: &[],
    switches: &["--json"],
    words: 0,
};
pub const FLOW: Spec = Spec {
    values: &["--root", "--host", "--workspace", "--level", "--wait"],
    repeated: &[],
    switches: &["--json"],
    words: 1,
};
pub const OTLP_ENV: Spec = Spec {
    values: &["--root", "--host"],
    repeated: &[],
    switches: &["--json"],
    words: 0,
};

/// The tool and the session an event of the command line is recorded for, when none is given.
const DEFAULT_TOOL: &str = "lemonade-cli";
/// Events one `journal.since` page holds.
const PAGE: i64 = 1000;
/// How long one `journal.wait` waits. The host answers sooner when anything changes.
const WAIT_MS: i64 = 5000;
/// Sessions one `journal.sessions` page holds, at most.
const SESSIONS_PAGE: usize = 500;
/// Events of a session one `journal.session` answer is asked for.
const SESSION_PAGE: usize = 1000;
/// What the host answers instead of a reply that does not fit in a frame.
const TOO_LARGE: &str = "The reply exceeds the size limit. Narrow the selection.";
/// The exit code of `lemonade events --check` when something could not be compared.
const NOT_COMPARED: i32 = 4;
/// The exit code of `lemonade flow` when the host still reads the folder after `--wait`.
const STILL_READING: i32 = 3;
/// How long `lemonade flow` waits for the first read of a folder unless `--wait` says otherwise.
const WAIT_SECONDS: u64 = 60;
const MAX_WAIT_SECONDS: u64 = 3600;
const ASK_EVERY: Duration = Duration::from_millis(200);
/// The kinds of `lemonade log`.
const LOG_KINDS: [&str; 6] = ["message", "command", "tool", "step", "prompt", "edit"];

fn args_of(rest: &[String], spec: &Spec) -> Done<Parsed> {
    parse(rest, spec).map_err(Fail::usage)
}

fn needed<'a>(parsed: &'a Parsed, name: &str) -> Done<&'a str> {
    parsed
        .value(name)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| Fail::usage(format!("Give {name}.")))
}

/// `1 file`, `3 files`: a count in English takes the singular noun for one only. This binary
/// does not carry the host's `coded` module, so it has its own copy of `coded::counted`.
fn counted(count: i64, one: &str, other: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { other })
}

fn number_of(value: &Value, name: &str) -> i64 {
    value.get(name).and_then(Value::as_i64).unwrap_or(0)
}

fn str_of<'a>(value: &'a Value, name: &str) -> &'a str {
    value.get(name).and_then(Value::as_str).unwrap_or("")
}

// ---------------------------------------------------------------------------------- status

pub fn status(rest: &[String]) -> Done {
    let parsed = args_of(rest, &STATUS)?;
    let mut ctx = Ctx::new(&parsed)?;
    let host = ctx.link.call("host.status", &json!({}))?;
    let journal = ctx.link.call("journal.status", &json!({}))?;
    let both = json!({ "host": host, "journal": journal });
    ctx.show(&both, || {
        let otlp = match journal.get("otlp").filter(|v| v.is_object()) {
            Some(o) => format!(
                "port {} ({} received, {} rejected)",
                number_of(o, "port"),
                number_of(o, "received"),
                number_of(o, "rejected")
            ),
            None => "not listening".to_owned(),
        };
        let runs = host
            .get("activeRuns")
            .or_else(|| host.get("active_runs"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let links = host
            .get("links")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        [
            "LEMON host is running.".to_owned(),
            format!(
                "Journal: schema {}, {}, event {}",
                number_of(&journal, "schema"),
                counted(number_of(&journal, "workspaces"), "workspace", "workspaces"),
                number_of(&journal, "seq")
            ),
            format!(
                "Spool: {} waiting, {} bad. Transcripts: {}.",
                number_of(&journal, "spoolPending"),
                number_of(&journal, "spoolBad"),
                number_of(&journal, "transcripts")
            ),
            format!("OTLP: {otlp}"),
            format!("Runs: {runs}. Linked clients: {links}."),
        ]
        .join("\n")
    })
}

// -------------------------------------------------------------------------------- sessions

pub fn sessions(rest: &[String]) -> Done {
    let parsed = args_of(rest, &SESSIONS)?;
    let export = match parsed.words.as_slice() {
        [] => None,
        [word, id] if word == "export" => Some(
            id.parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .ok_or_else(|| Fail::usage("The session is its number."))?,
        ),
        [word] if word == "export" => return Err(Fail::usage("Give the session to export.")),
        _ => return Err(Fail::usage("Unexpected argument.")),
    };
    let mut ctx = Ctx::new(&parsed)?;
    let workspace = ctx.workspace()?;
    if let Some(id) = export {
        let mut session = ctx.link.call(
            "journal.session",
            &json!({"workspace": workspace, "id": id, "limit": 5000}),
        )?;
        let usage = ctx
            .link
            .call(
                "usage.show",
                &json!({"workspace": workspace, "session": id}),
            )
            .map(|shown| shown["usage"].clone())
            .unwrap_or(Value::Null);
        session["usage"] = usage;
        return out(&session.to_string());
    }
    let listed = ctx.link.call(
        "journal.sessions",
        &json!({"workspace": workspace, "limit": 50}),
    )?;
    ctx.show(&listed, || {
        let rows: Vec<String> = listed["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|s| {
                format!(
                    "{:>5}  {:<9} {:<18} {}",
                    number_of(s, "id"),
                    str_of(s, "state"),
                    format!("{}/{}", str_of(s, "actor"), str_of(s, "tool")),
                    text::one_line(str_of(s, "title"), 80)
                )
            })
            .collect();
        if rows.is_empty() {
            "No sessions yet.".to_owned()
        } else {
            rows.join("\n")
        }
    })
}

// ---------------------------------------------------------------------------------- events

fn event_line(event: &Value) -> String {
    format!(
        "{:>7}  {}  {:<12} {:<9} {}",
        number_of(event, "seq"),
        text::clock(number_of(event, "at")),
        text::one_line(str_of(event, "actor"), 12),
        str_of(event, "kind"),
        text::one_line(str_of(event, "summary"), 160)
    )
}

/// Reads `journal.since` pages from `after` to the end, giving each event to `each`.
fn pages(
    ctx: &mut Ctx,
    workspace: &str,
    after: &mut i64,
    mut each: impl FnMut(&Value) -> Done,
) -> Done {
    loop {
        let page = ctx.link.call(
            "journal.since",
            &json!({"workspace": workspace, "after": *after, "limit": PAGE}),
        )?;
        let events = page["events"].as_array().map_or(&[][..], Vec::as_slice);
        for event in events {
            each(event)?;
        }
        *after = (*after).max(number_of(&page, "last"));
        if (events.len() as i64) < PAGE {
            return Ok(());
        }
    }
}

pub fn events(rest: &[String]) -> Done {
    let parsed = args_of(rest, &EVENTS)?;
    let follow = parsed.has("--follow");
    let check = parsed.has("--check");
    if follow && check {
        return Err(Fail::usage("--check cannot be used with --follow."));
    }
    let mut after = match parsed.value("--after") {
        None => 0,
        Some(text) => text
            .parse::<i64>()
            .ok()
            .filter(|n| *n >= 0)
            .ok_or_else(|| Fail::usage("--after is a whole number of 0 or more."))?,
    };
    let start = after;
    let mut ctx = Ctx::new(&parsed)?;
    let workspace = ctx.workspace()?;
    if check {
        return check_events(&mut ctx, &workspace, start);
    }
    // What happens while the first pages are read is found by the first wait.
    let mut heard = if follow {
        number_of(&ctx.link.call("journal.status", &json!({}))?, "seq")
    } else {
        0
    };
    let json = ctx.json;
    let show = |event: &Value| {
        out(&if json {
            event.to_string()
        } else {
            event_line(event)
        })
    };
    pages(&mut ctx, &workspace, &mut after, show)?;
    if !follow {
        return Ok(());
    }
    // Follows until the host goes away or the reader of stdout closes the pipe.
    loop {
        let waited = ctx.link.call(
            "journal.wait",
            &json!({"after": heard, "timeoutMs": WAIT_MS}),
        )?;
        let seq = number_of(&waited, "seq");
        if seq > heard {
            heard = seq;
            pages(&mut ctx, &workspace, &mut after, show)?;
        }
    }
}

/// `--check`: reads every event from `start` on, then asks the host for the events of each
/// session and counts the ones that never arrived (gaps) and the ones that arrived twice. Every
/// session and every event of each is compared; what could not be is said, with exit 4.
fn check_events(ctx: &mut Ctx, workspace: &str, start: i64) -> Done {
    let mut seen: HashSet<i64> = HashSet::new();
    let mut sessions: BTreeSet<i64> = BTreeSet::new();
    let (mut events, mut duplicates) = (0, 0);
    let mut after = start;
    pages(ctx, workspace, &mut after, |event| {
        if seen.insert(number_of(event, "id")) {
            events += 1;
        } else {
            duplicates += 1;
        }
        sessions.extend(event.get("session").and_then(Value::as_i64));
        Ok(())
    })?;
    let mut call = |method: &str, params: &Value| ctx.link.call(method, params);
    let mut not_compared: Vec<String> = Vec::new();
    if !list_sessions(&mut call, workspace, &mut sessions)? {
        not_compared.push(format!(
            "sessions beyond {SESSIONS_PAGE} that were last changed in the same millisecond"
        ));
    }
    let mut gaps = 0;
    for session in sessions {
        let whole = session_events(&mut call, workspace, session, |event| {
            let seq = number_of(event, "seq");
            if seq > start && seq <= after && !seen.contains(&number_of(event, "id")) {
                gaps += 1;
            }
        })?;
        if !whole {
            not_compared.push(format!(
                "the events of session {session} (a reply of the host would be too large)"
            ));
        }
    }
    if ctx.json {
        let mut answer = json!({"events": events, "gaps": gaps, "duplicates": duplicates});
        if !not_compared.is_empty() {
            answer["notCompared"] = json!(not_compared);
        }
        out(&answer.to_string())?;
    } else {
        out(&format!(
            "EVENTS {events} GAPS {gaps} DUPLICATES {duplicates}"
        ))?;
        for what in &not_compared {
            out(&format!("Not compared: {what}."))?;
        }
    }
    if not_compared.is_empty() {
        Ok(())
    } else {
        Err(Fail::new("", NOT_COMPARED))
    }
}

/// Adds the ID of every session of the workspace to `sessions`, page by page from the newest
/// `updated` down. False when the host cannot list them all: `before` is a time, so more than
/// a page of sessions of one millisecond cannot be passed one by one.
fn list_sessions(
    call: &mut impl FnMut(&str, &Value) -> Done<Value>,
    workspace: &str,
    sessions: &mut BTreeSet<i64>,
) -> Done<bool> {
    let mut before: Option<i64> = None;
    let mut all = true;
    loop {
        let mut params = json!({"workspace": workspace, "limit": SESSIONS_PAGE});
        if let Some(before) = before {
            params["before"] = json!(before);
        }
        let listed = call("journal.sessions", &params)?;
        let page = listed["sessions"].as_array().map_or(&[][..], Vec::as_slice);
        sessions.extend(page.iter().map(|session| number_of(session, "id")));
        let Some(oldest) = page.last().map(|session| number_of(session, "updated")) else {
            return Ok(all);
        };
        if page.len() < SESSIONS_PAGE {
            return Ok(all);
        }
        // The next page starts with the sessions of the oldest time again, so none of them is
        // missed. A page of that time alone cannot be passed that way.
        before = if before == Some(oldest + 1) {
            all = false;
            Some(oldest)
        } else {
            Some(oldest + 1)
        };
    }
}

/// Gives every event of a session to `each`, newest page first. False when the host could not
/// send them all.
fn session_events(
    call: &mut impl FnMut(&str, &Value) -> Done<Value>,
    workspace: &str,
    session: i64,
    mut each: impl FnMut(&Value),
) -> Done<bool> {
    let mut before: Option<i64> = None;
    let mut limit = SESSION_PAGE;
    loop {
        let mut params = json!({"workspace": workspace, "id": session, "limit": limit});
        if let Some(before) = before {
            params["before"] = json!(before);
        }
        let shown = match call("journal.session", &params) {
            Ok(shown) => shown,
            Err(fail) if fail.sentence == TOO_LARGE => {
                if limit == 1 {
                    return Ok(false);
                }
                limit /= 2;
                continue;
            }
            Err(fail) => return Err(fail),
        };
        let page = shown["events"].as_array().map_or(&[][..], Vec::as_slice);
        page.iter().for_each(&mut each);
        match page.first() {
            Some(oldest) if page.len() >= limit => before = Some(number_of(oldest, "id")),
            _ => return Ok(true),
        }
    }
}

// ------------------------------------------------------------------------ log, step, note

fn change_id() -> String {
    format!("cli-{}", uuid::Uuid::new_v4().simple())
}

/// Records `events` of the tool's session through `journal.ingest`.
fn ingest(ctx: &mut Ctx, parsed: &Parsed, events: Value) -> Done<Value> {
    let tool = parsed.value("--tool").unwrap_or(DEFAULT_TOOL);
    let session = match parsed.value("--session") {
        Some(session) => session.to_owned(),
        None => format!("{UNNAMED}{}", text::day(text::now_ms())),
    };
    if tool.trim().is_empty() || session.trim().is_empty() {
        return Err(Fail::usage("--tool and --session are not empty."));
    }
    let folder = text::slashed(&ctx.folder);
    ctx.link.call(
        "journal.ingest",
        &json!({"workspace": folder, "tool": tool, "session": session,
                "events": events, "change": change_id()}),
    )
}

fn recorded(ctx: &Ctx, result: &Value) -> Done {
    ctx.show(result, || {
        let stored = number_of(result, "stored");
        format!(
            "Recorded {} in session {}.",
            counted(stored, "event", "events"),
            number_of(result, "session")
        )
    })
}

pub fn log(rest: &[String]) -> Done {
    let parsed = args_of(rest, &LOG)?;
    let kind = needed(&parsed, "--kind")?;
    if !LOG_KINDS.contains(&kind) {
        return Err(Fail::usage(
            "--kind is message, command, tool, step, prompt or edit.",
        ));
    }
    let summary = parsed.value("--summary").unwrap_or("");
    if summary.trim().is_empty() && kind != "edit" {
        return Err(Fail::usage("Give --summary."));
    }
    let detail = match parsed.value("--detail") {
        None => None,
        Some(text) => match serde_json::from_str::<Value>(text) {
            Ok(value) if value.is_object() => Some(value),
            _ => return Err(Fail::usage("--detail is a JSON object.")),
        },
    };
    let cwd = std::env::current_dir()
        .map_err(|_| Fail::new("LEMON could not read the current folder.", 1))?;
    let files: Vec<String> = parsed
        .all("--file")
        .iter()
        .map(|file| {
            let path = PathBuf::from(file);
            text::slashed(&if path.is_absolute() {
                path
            } else {
                cwd.join(path)
            })
        })
        .collect();
    if kind == "edit" && files.is_empty() {
        return Err(Fail::usage("An edit needs a --file."));
    }
    let mut event = json!({"kind": kind, "summary": summary, "at": text::now_ms()});
    if let Some(detail) = detail {
        event["detail"] = detail;
    }
    if !files.is_empty() {
        event["files"] = json!(files);
    }
    let mut ctx = Ctx::new(&parsed)?;
    let result = ingest(&mut ctx, &parsed, json!([event]))?;
    recorded(&ctx, &result)
}

pub fn step(rest: &[String]) -> Done {
    let parsed = args_of(rest, &STEP)?;
    let kind = needed(&parsed, "--kind")?;
    let words = needed(&parsed, "--text")?;
    let event = json!({"kind": "step", "summary": words, "at": text::now_ms(),
                       "detail": {"stepKind": kind}});
    let mut ctx = Ctx::new(&parsed)?;
    let result = ingest(&mut ctx, &parsed, json!([event]))?;
    recorded(&ctx, &result)
}

pub fn note(rest: &[String]) -> Done {
    let parsed = args_of(rest, &NOTE)?;
    let key = needed(&parsed, "--key")?;
    let value = needed(&parsed, "--value")?;
    let paths: Vec<&str> = parsed
        .value("--paths")
        .map(|list| {
            list.split(',')
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let mut detail = json!({"key": key, "value": value, "paths": paths});
    if let Some(why) = parsed.value("--why") {
        detail["why"] = json!(why);
    }
    let event = json!({"kind": "note", "at": text::now_ms(), "detail": detail});
    let mut ctx = Ctx::new(&parsed)?;
    let result = ingest(&mut ctx, &parsed, json!([event]))?;
    ctx.show(&result, || {
        if number_of(&result, "stored") == 0 {
            format!("Already noted: {key}.")
        } else {
            format!("Noted: {key} = {value}")
        }
    })
}

// ------------------------------------------------------------------------ why, decisions

pub fn why(rest: &[String]) -> Done {
    let parsed = args_of(rest, &WHY)?;
    let place = parsed
        .words
        .first()
        .ok_or_else(|| Fail::usage("Give the position as <path>:<line>."))?;
    let (path, line) = place
        .rsplit_once(':')
        .and_then(|(path, line)| Some((path, line.parse::<u64>().ok().filter(|n| *n >= 1)?)))
        .filter(|(path, _)| !path.is_empty())
        .ok_or_else(|| Fail::usage("Give the position as <path>:<line>."))?;
    let mut ctx = Ctx::new(&parsed)?;
    let client = json!({"name": "lemonade", "version": env!("CARGO_PKG_VERSION")});
    let answer = ctx.link.call(
        "mcp.call",
        &json!({"tool": "why_line", "arguments": {"path": path, "line": line},
                "client": client,
                "link": {"cwd": text::slashed(&ctx.folder), "client": client, "ancestry": []}}),
    )?;
    if let Some(problem) = answer.get("error").and_then(Value::as_str) {
        return Err(Fail::new(problem, 1));
    }
    ctx.show(&answer, || why_text(place, &answer))
}

fn why_text(place: &str, answer: &Value) -> String {
    if answer["known"] == json!(false) {
        return format!("LEMON has no record of {place}.");
    }
    if answer["unattributed"] == json!(true) || answer["actor"].is_null() {
        return format!("No recorded piece of work wrote {place}.");
    }
    let mut lines = vec![format!(
        "{place} was written by {}{}{}.",
        str_of(answer, "actor"),
        match answer.get("episode").filter(|e| e.is_object()) {
            Some(e) => format!(
                " in piece of work {} \"{}\"",
                number_of(e, "number"),
                str_of(e, "title")
            ),
            None => String::new(),
        },
        match answer["at"].as_i64() {
            Some(at) => format!(" at {} UTC", text::clock(at)),
            None => String::new(),
        }
    )];
    if let Some(prompt) = answer["prompt"].as_str() {
        lines.push(format!("Instruction: {}", text::one_line(prompt, 400)));
    }
    if let Some(message) = answer["message"].as_str() {
        lines.push(format!("Agent said: {}", text::one_line(message, 400)));
    }
    for step in answer["steps"].as_array().into_iter().flatten() {
        lines.push(format!(
            "Step ({}, {}): {}",
            str_of(step, "kind"),
            str_of(step, "provenance"),
            text::one_line(str_of(step, "text"), 300)
        ));
    }
    for decision in answer["decisions"].as_array().into_iter().flatten() {
        lines.push(format!(
            "Decision ({}): {} = {}",
            str_of(decision, "status"),
            str_of(decision, "key"),
            text::one_line(str_of(decision, "value"), 300)
        ));
    }
    lines.join("\n")
}

pub fn decisions(rest: &[String]) -> Done {
    let parsed = args_of(rest, &DECISIONS)?;
    let mut ctx = Ctx::new(&parsed)?;
    let workspace = ctx.workspace()?;
    let ledger = ctx
        .link
        .call("journal.decisions", &json!({ "workspace": workspace }))?;
    ctx.show(&ledger, || {
        let rows: Vec<String> = ledger["decisions"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|d| {
                format!(
                    "#{:<4} {:<10} {} = {}",
                    number_of(d, "number"),
                    str_of(d, "status"),
                    str_of(d, "key"),
                    text::one_line(str_of(d, "value"), 160)
                )
            })
            .collect();
        if rows.is_empty() {
            "No decisions yet.".to_owned()
        } else {
            rows.join("\n")
        }
    })
}

// ------------------------------------------------------------------------------- flow, otlp

pub fn flow(rest: &[String]) -> Done {
    let parsed = args_of(rest, &FLOW)?;
    let level = parsed.value("--level").unwrap_or("folder");
    if !["folder", "module", "file"].contains(&level) {
        return Err(Fail::usage("--level is folder, module or file."));
    }
    let limit = match parsed.value("--wait") {
        None => WAIT_SECONDS,
        Some(text) => text
            .parse::<u64>()
            .ok()
            .filter(|seconds| *seconds <= MAX_WAIT_SECONDS)
            .ok_or_else(|| Fail::usage("--wait is a whole number of seconds, 3600 at most."))?,
    };
    let mut ctx = Ctx::new(&parsed)?;
    let workspace = ctx.workspace()?;
    let folder = text::slashed(&ctx.folder);
    // The first read of a folder runs in the host's background: until it ends the graph is empty,
    // and a search would hold the call for as long as it takes.
    let params = json!({"workspace": workspace, "folder": folder, "level": level});
    let graph = graph_once_read(
        || ctx.link.call("flow.graph", &params),
        Duration::from_secs(limit),
        || {
            if io::stderr().is_terminal() {
                eprintln!(
                    "LEMON is reading this folder for the first time. Waiting up to {limit} s."
                );
            }
        },
    )?;
    if let Some(wanted) = parsed.words.first() {
        let wanted = wanted.replace('\\', "/");
        let found = ctx.link.call(
            "flow.find",
            &json!({"workspace": workspace, "folder": folder, "query": wanted, "limit": 20}),
        )?;
        let matches = found["matches"].as_array().map_or(&[][..], Vec::as_slice);
        let wanted = wanted.trim_start_matches("./");
        let there = !ctx.link.is_remote() && file_in(&ctx.folder, wanted);
        let node = part_of(&graph, matches, wanted, there)?.to_owned();
        let shown = ctx.link.call(
            "flow.node",
            &json!({"workspace": workspace, "folder": folder, "node": node}),
        )?;
        return ctx.show(&shown, || node_text(&shown));
    }
    ctx.show(&graph, || graph_text(&graph))
}

/// `flow.graph`, asked again while the host reads the folder for the first time (it answers then
/// with no node and no time of reading), for at most `limit`. `waiting` is called once, before
/// the first wait.
fn graph_once_read(
    mut ask: impl FnMut() -> Done<Value>,
    limit: Duration,
    waiting: impl FnOnce(),
) -> Done<Value> {
    let begun = Instant::now();
    let mut waiting = Some(waiting);
    loop {
        let graph = ask()?;
        if !graph["indexing"].is_object() || number_of(&graph, "read") != 0 {
            return Ok(graph);
        }
        let left = limit.saturating_sub(begun.elapsed());
        if left.is_zero() {
            let total = number_of(&graph["indexing"], "total");
            let how_far = if total > 0 {
                format!(
                    " ({} of {})",
                    number_of(&graph["indexing"], "done"),
                    counted(total, "file", "files")
                )
            } else {
                String::new()
            };
            return Err(Fail::new(
                format!(
                    "LEMON is still reading this folder after {} s{how_far}. Run lemonade flow again \
                     in a moment, or wait longer with --wait.",
                    limit.as_secs()
                ),
                STILL_READING,
            ));
        }
        if let Some(say) = waiting.take() {
            say();
        }
        sleep(ASK_EVERY.min(left));
    }
}

/// Whether `path` names a file of the repository `folder` is in: the map has its paths from the top.
fn file_in(folder: &Path, path: &str) -> bool {
    for above in folder.ancestors() {
        if above.join(path).is_file() {
            return true;
        }
        if above.join(".git").exists() {
            break;
        }
    }
    false
}

/// The node among `matches` that `wanted` means. `there` is whether it names a file on the disk:
/// one that LEMON did not read (`files::MAX_SOURCE`) is not on the map, and no other file is shown
/// in its place.
fn part_of<'a>(graph: &Value, matches: &'a [Value], wanted: &str, there: bool) -> Done<&'a str> {
    let cut = cut_line(graph);
    if let Some(exact) = matches.iter().find(|m| str_of(m, "path") == wanted) {
        return Ok(str_of(exact, "node"));
    }
    match (cut, matches.first()) {
        (Some(cut), _) if there => Err(Fail::new(format!("LEMON did not read {wanted}. {cut}"), 1)),
        (_, Some(like)) => Ok(str_of(like, "node")),
        (cut, None) => {
            let none = "No part of the code flow matches that path.";
            let said = cut.map_or(none.to_owned(), |cut| format!("{none} {cut}"));
            Err(Fail::new(said, 1))
        }
    }
}

/// What the map and Impact say of a folder with more source files than LEMON reads
/// (`map.truncated.50000`), from the `totalSources` of an answer of the flow.
fn cut_line(answer: &Value) -> Option<String> {
    let total = answer["totalSources"].as_u64()?;
    Some(format!(
        "This workspace has {} source files; the map shows {}.",
        text::grouped(total),
        text::grouped(MAX_SOURCE as u64)
    ))
}

fn graph_text(graph: &Value) -> String {
    let nodes = graph["nodes"].as_array().map_or(&[][..], Vec::as_slice);
    let edges = graph["edges"].as_array().map_or(&[][..], Vec::as_slice);
    let mut lines = vec![format!(
        "Code flow, revision {}, level {}: {}, {}.",
        number_of(graph, "revision"),
        str_of(graph, "level"),
        counted(nodes.len() as i64, "node", "nodes"),
        counted(edges.len() as i64, "edge", "edges")
    )];
    lines.extend(cut_line(graph));
    for node in nodes {
        lines.push(format!(
            "  {:<8} {}  ({}, {})",
            str_of(node, "level"),
            str_of(node, "path"),
            counted(number_of(node, "files"), "file", "files"),
            counted(number_of(node, "lines"), "line", "lines")
        ));
    }
    for edge in edges {
        lines.push(format!(
            "  {} -> {} ({})",
            str_of(edge, "from"),
            str_of(edge, "to"),
            number_of(edge, "count")
        ));
    }
    for missing in list(graph, "unplacedEntries") {
        let what = if missing["exists"] == json!(true) {
            ", which is in no language the map draws"
        } else {
            "; its source was not found"
        };
        lines.push(format!(
            "  {} names {}{what}",
            str_of(missing, "manifest"),
            str_of(missing, "file")
        ));
    }
    lines.join("\n")
}

/// A map ID as a person reads it: the path of a file or module, or an outside package.
fn id_text(id: &str) -> String {
    match id.split_once(':') {
        Some(("x", name)) => format!("{name} (outside this folder)"),
        Some((_, "")) => ".".to_owned(),
        Some((_, path)) => path.to_owned(),
        None => id.to_owned(),
    }
}

/// The items of an array of `value`, none when it is not one.
fn list<'a>(value: &'a Value, name: &str) -> &'a [Value] {
    value[name].as_array().map_or(&[][..], Vec::as_slice)
}

/// A heading and one line per item; nothing without items.
fn section(lines: &mut Vec<String>, heading: &str, items: impl IntoIterator<Item = String>) {
    let mut items = items.into_iter().peekable();
    if items.peek().is_some() {
        lines.push(format!("{heading}:"));
        lines.extend(items.map(|item| format!("  {item}")));
    }
}

/// The text of `lemonade flow <path>`: what `flow.node` says of one part of the map (section 21.1).
fn node_text(shown: &Value) -> String {
    let node = &shown["node"];
    let level = str_of(node, "level");
    let path = match str_of(node, "path") {
        "" => ".",
        path => path,
    };
    let mut about = vec![level.to_owned()];
    about.extend(node["language"].as_str().map(str::to_owned));
    if level != "file" {
        about.push(counted(number_of(node, "files"), "file", "files"));
    }
    about.push(counted(number_of(node, "lines"), "line", "lines"));
    let mut lines = vec![format!("{path}  ({})", about.join(", "))];
    if let Some(reason) = node["entry"].as_str() {
        lines.push(format!("Entry point: {reason}"));
    }
    let ids = |name: &str| -> Vec<String> {
        list(shown, name)
            .iter()
            .filter_map(Value::as_str)
            .map(id_text)
            .collect()
    };
    section(&mut lines, "Uses", ids("imports"));
    section(&mut lines, "Used by", ids("importers"));
    if level != "file" {
        section(
            &mut lines,
            "Files",
            list(shown, "files")
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned),
        );
    }
    section(
        &mut lines,
        "Now",
        list(shown, "overlays")
            .iter()
            .map(|o| str_of(&o["text"], "text").to_owned()),
    );
    section(
        &mut lines,
        "Changed in the last 7 days",
        list(shown, "changes").iter().map(|c| {
            format!(
                "{}  {}, +{} -{}",
                str_of(c, "path"),
                str_of(c, "status"),
                number_of(c, "added"),
                number_of(c, "removed")
            )
        }),
    );
    let why = &shown["why"];
    section(
        &mut lines,
        "Written by",
        list(why, "episodes").iter().map(|e| {
            format!(
                "piece of work {} \"{}\" ({})",
                number_of(e, "number"),
                text::one_line(str_of(e, "title"), 160),
                str_of(e, "actor")
            )
        }),
    );
    section(
        &mut lines,
        "Steps",
        list(why, "steps").iter().map(|step| {
            format!(
                "({}, {}) {}",
                str_of(step, "kind"),
                str_of(step, "provenance"),
                text::one_line(str_of(step, "text"), 300)
            )
        }),
    );
    section(
        &mut lines,
        "Decisions",
        list(why, "decisions").iter().map(|d| {
            format!(
                "({}) {} = {}",
                str_of(d, "status"),
                str_of(d, "key"),
                text::one_line(str_of(d, "value"), 300)
            )
        }),
    );
    let impact = &shown["impact"];
    let strings = |name: &str| {
        list(impact, name)
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
    };
    section(
        &mut lines,
        "A change here reaches",
        list(impact, "files")
            .iter()
            .map(|f| str_of(f, "path").to_owned()),
    );
    section(&mut lines, "Entry points reached", strings("entries"));
    section(
        &mut lines,
        "Commands reached",
        list(impact, "commands")
            .iter()
            .map(|c| format!("{}  ({})", str_of(c, "name"), str_of(c, "entry"))),
    );
    section(
        &mut lines,
        "Related tests",
        list(impact, "tests").iter().map(|t| {
            format!(
                "{}  {} ({})",
                str_of(t, "path"),
                str_of(&t["result"], "text"),
                str_of(&t["covers"], "text")
            )
        }),
    );
    section(&mut lines, "To run them", strings("run"));
    for inference in list(impact, "inferences") {
        lines.push(format!("LEMON inference: {}", str_of(inference, "text")));
    }
    // What uses it may lie in a file that was not read.
    lines.extend(cut_line(shown));
    lines.join("\n")
}

pub fn otlp_env(rest: &[String]) -> Done {
    let parsed = args_of(rest, &OTLP_ENV)?;
    let mut ctx = Ctx::new(&parsed)?;
    let status = ctx.link.call("journal.status", &json!({}))?;
    let port = status["otlp"]["port"]
        .as_u64()
        .and_then(|port| u16::try_from(port).ok())
        .ok_or_else(|| Fail::new("The LEMON host does not listen for OTLP.", 1))?;
    let token = lemonade_host::otlp::load_token(ctx.link.root())
        .map_err(|_| Fail::new("LEMON could not read the OTLP token.", 1))?;
    let variables = lemonade_host::otlp::variables(port, &token);
    if ctx.json {
        let map: serde_json::Map<String, Value> = variables
            .iter()
            .map(|(name, value)| (name.clone(), json!(value)))
            .collect();
        return out(&json!({ "variables": map }).to_string());
    }
    for (name, value) in &variables {
        out(&format!("{name}={value}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_with_more_source_files_than_lemon_reads_says_so() {
        const SAYS: &str = "This workspace has 61,204 source files; the map shows 50,000.";
        let graph = |total: Value| {
            json!({"revision": 1, "level": "folder", "nodes": [], "edges": [],
                   "totalSources": total})
        };
        let text = graph_text(&graph(json!(61_204)));
        assert_eq!(text.lines().nth(1), Some(SAYS), "{text}");
        assert_eq!(graph_text(&graph(Value::Null)).lines().count(), 1);
        let node = json!({"node": {"level": "file", "path": "a.ts", "lines": 3},
                          "totalSources": 61_204});
        assert_eq!(node_text(&node).lines().last(), Some(SAYS));

        // A file past the limit is not on the map, and nothing that only looks like it is shown.
        let like = [json!({"path": "b/src/late.ts", "node": "f:b/src/late.ts"})];
        let said = |total: Value, matches: &[Value], there: bool| {
            part_of(&graph(total), matches, "src/late.ts", there)
                .map(str::to_owned)
                .map_err(|fail| (fail.code, fail.sentence))
        };
        let late = format!("LEMON did not read src/late.ts. {SAYS}");
        assert_eq!(said(json!(61_204), &[], true), Err((1, late.clone())));
        assert_eq!(said(json!(61_204), &like, true), Err((1, late)));
        assert_eq!(
            said(json!(61_204), &like, false),
            Ok("f:b/src/late.ts".into())
        );
        let none = "No part of the code flow matches that path.";
        assert_eq!(
            said(json!(61_204), &[], false),
            Err((1, format!("{none} {SAYS}")))
        );
        assert_eq!(said(Value::Null, &[], true), Err((1, none.into())));
        assert_eq!(said(Value::Null, &like, true), Ok("f:b/src/late.ts".into()));
    }

    #[test]
    fn why_says_who_wrote_the_line_and_why() {
        let answer = json!({
            "known": true, "unattributed": false, "actor": "claude-code",
            "episode": {"number": 2, "title": "Add a helper"}, "at": 1_800_000_000_000_i64,
            "prompt": "Add a kelvin helper", "message": null,
            "steps": [{"kind": "plan", "text": "Plan: add it", "provenance": "claim"}],
            "decisions": [{"key": "unit", "value": "kelvin", "status": "assumption"}]
        });
        let text = why_text("a.ts:3", &answer);
        assert_eq!(text.lines().count(), 4);
        assert!(text.starts_with(
            "a.ts:3 was written by claude-code in piece of work 2 \"Add a helper\" at 2027-01-15 08:00:00 UTC."
        ));
        assert!(text.contains("Step (plan, claim): Plan: add it"));
        assert!(text.contains("Decision (assumption): unit = kelvin"));
        assert_eq!(
            why_text("a.ts:3", &json!({"known": false})),
            "LEMON has no record of a.ts:3."
        );
        assert_eq!(
            why_text(
                "a.ts:3",
                &json!({"known": true, "unattributed": true, "actor": null})
            ),
            "No recorded piece of work wrote a.ts:3."
        );
    }

    #[test]
    fn f40_a_name_without_a_source_has_a_line_of_its_own() {
        let graph = json!({
            "revision": 3, "level": "module", "nodes": [], "edges": [],
            "unplacedEntries": [
                {"manifest": "package.json", "file": "dist/x.js"},
                {"manifest": "cli/package.json", "file": "bin/tool", "exists": true}
            ]
        });
        assert_eq!(
            graph_text(&graph).lines().skip(1).collect::<Vec<_>>(),
            [
                "  package.json names dist/x.js; its source was not found",
                "  cli/package.json names bin/tool, which is in no language the map draws"
            ]
        );
        let placed = json!({"revision": 3, "level": "module", "nodes": [], "edges": []});
        assert_eq!(graph_text(&placed).lines().count(), 1);
    }

    #[test]
    fn a_folder_still_being_read_is_waited_for_and_never_shown_as_empty() {
        let reading =
            json!({"indexing": {"done": 120, "total": 443}, "read": 0, "nodes": [], "edges": []});
        let read = json!({"indexing": null, "read": 7, "nodes": [{}], "edges": []});
        let mut answers = vec![read.clone(), reading.clone(), reading.clone()];
        let mut said = 0;
        let graph = graph_once_read(
            || Ok(answers.pop().unwrap()),
            Duration::from_secs(30),
            || said += 1,
        )
        .unwrap();
        assert_eq!((graph, said), (read.clone(), 1));
        // A graph that was read before is the answer also while it is read again.
        let again = json!({"indexing": {"done": 1, "total": 9}, "read": 7});
        let mut said = 0;
        let graph = graph_once_read(|| Ok(again.clone()), Duration::ZERO, || said += 1).unwrap();
        assert_eq!((graph, said), (again.clone(), 0));
        // When the limit passes it says so and has its own exit code.
        let fail = graph_once_read(
            || Ok(reading.clone()),
            Duration::ZERO,
            || panic!("nothing is waited for"),
        )
        .unwrap_err();
        assert_eq!(fail.code, STILL_READING);
        assert_eq!(
            fail.sentence,
            "LEMON is still reading this folder after 0 s (120 of 443 files). Run lemonade flow again \
             in a moment, or wait longer with --wait."
        );
    }

    #[test]
    fn a_node_is_text_with_the_source_of_each_value() {
        let text = node_text(&json!({
            "node": {"level": "module", "path": "src", "language": "ts", "files": 2, "lines": 3,
                     "entry": null},
            "imports": ["m:lib/", "x:zod", "m:"], "importers": ["f:bin/cli.ts"],
            "files": ["src/a.ts", "src/b.ts"],
            "overlays": [{"text": {"text": "Codex editing a.ts"}}],
            "changes": [{"path": "src/a.ts", "status": "modified", "added": 3, "removed": 1}],
            "why": {
                "episodes": [{"actor": "codex", "number": 2, "title": "Add a limit"}],
                "steps": [{"kind": "plan", "provenance": "claim", "text": "Plan: add it"}],
                "decisions": [{"status": "assumption", "key": "limit", "value": "50"}]
            },
            "impact": {
                "files": [{"path": "bin/cli.ts", "distance": 1}], "entries": ["bin/cli.ts"],
                "commands": [{"name": "add", "entry": "bin/cli.ts"}],
                "tests": [{"path": "src/a.test.ts", "result": {"text": "Passed"},
                           "covers": {"text": "imports a.ts"}}],
                "run": ["npm test -- a"], "inferences": [{"text": "Only 1 test."}]
            }
        }));
        assert_eq!(
            text,
            "src  (module, ts, 2 files, 3 lines)\n\
             Uses:\n  lib/\n  zod (outside this folder)\n  .\n\
             Used by:\n  bin/cli.ts\n\
             Files:\n  src/a.ts\n  src/b.ts\n\
             Now:\n  Codex editing a.ts\n\
             Changed in the last 7 days:\n  src/a.ts  modified, +3 -1\n\
             Written by:\n  piece of work 2 \"Add a limit\" (codex)\n\
             Steps:\n  (plan, claim) Plan: add it\n\
             Decisions:\n  (assumption) limit = 50\n\
             A change here reaches:\n  bin/cli.ts\n\
             Entry points reached:\n  bin/cli.ts\n\
             Commands reached:\n  add  (bin/cli.ts)\n\
             Related tests:\n  src/a.test.ts  Passed (imports a.ts)\n\
             To run them:\n  npm test -- a\n\
             LEMON inference: Only 1 test."
        );
        // A node with nothing around it is its one line.
        let bare = node_text(&json!({
            "node": {"level": "file", "path": "src/a.ts", "language": "ts", "files": 1,
                     "lines": 1, "entry": "main in package.json"},
            "imports": [], "importers": [], "files": ["src/a.ts"], "overlays": [],
            "changes": [], "why": {"episodes": [], "steps": [], "decisions": []}, "impact": null
        }));
        assert_eq!(
            bare,
            "src/a.ts  (file, ts, 1 line)\nEntry point: main in package.json"
        );
    }

    /// The pages of a fake host: what `journal.sessions` and `journal.session` would answer.
    fn host_of(sessions: Vec<(i64, i64)>) -> impl FnMut(&str, &Value) -> Done<Value> {
        move |_, params| {
            let before = params["before"].as_i64().unwrap_or(i64::MAX);
            let page: Vec<Value> = sessions
                .iter()
                .filter(|(_, updated)| *updated < before)
                .take(params["limit"].as_u64().unwrap() as usize)
                .map(|(id, updated)| json!({"id": id, "updated": updated}))
                .collect();
            Ok(json!({ "sessions": page }))
        }
    }

    #[test]
    fn every_session_is_listed_and_what_cannot_be_is_told() {
        // Newest first, as the host answers. 1200 sessions, some of one millisecond at the
        // end of a page.
        let listed: Vec<(i64, i64)> = (1..=1200).rev().map(|id| (id, id / 3)).collect();
        let mut found = BTreeSet::new();
        assert!(list_sessions(&mut host_of(listed), "w", &mut found).unwrap());
        assert_eq!(found, (1..=1200).collect());
        // More than a page of sessions of one millisecond: the rest of them cannot be asked for,
        // the older ones can.
        let tied: Vec<(i64, i64)> = (1..=601)
            .rev()
            .map(|id| (id, if id == 1 { 1 } else { 5 }))
            .collect();
        let mut found = BTreeSet::new();
        assert!(!list_sessions(&mut host_of(tied), "w", &mut found).unwrap());
        assert!(found.contains(&1));
        assert_eq!(found.len(), 501);
    }

    #[test]
    fn a_session_reply_that_is_too_large_is_asked_for_in_smaller_pages() {
        let fits = |limit: u64, most: u64| {
            let mut asked = Vec::new();
            let mut got = Vec::new();
            let whole = session_events(
                &mut |_, params| {
                    let size = params["limit"].as_u64().unwrap();
                    asked.push(size);
                    if size > most {
                        return Err(Fail::new(TOO_LARGE, 1));
                    }
                    let before = params["before"].as_i64().unwrap_or(limit as i64 + 1);
                    let first = (before - size as i64).max(1);
                    let events: Vec<Value> =
                        (first..before).map(|id| json!({ "id": id })).collect();
                    Ok(json!({ "events": events }))
                },
                "w",
                1,
                |event| got.push(number_of(event, "id")),
            )
            .unwrap();
            got.sort_unstable();
            (whole, got, asked)
        };
        let (whole, got, asked) = fits(2500, 1000);
        assert!(whole);
        assert_eq!(got, (1..=2500).collect::<Vec<i64>>());
        assert_eq!(asked, [1000, 1000, 1000]);
        let (whole, got, _) = fits(700, 300);
        assert!(whole);
        assert_eq!(got, (1..=700).collect::<Vec<i64>>());
        let (whole, got, _) = fits(10, 0);
        assert!(!whole);
        assert!(got.is_empty());
    }

    #[test]
    fn an_event_is_one_aligned_line() {
        let line = event_line(
            &json!({"seq": 7, "at": 0, "actor": "other", "kind": "message",
                                      "summary": "two\nlines"}),
        );
        assert_eq!(
            line,
            "      7  1970-01-01 00:00:00  other        message   two lines"
        );
    }
}
