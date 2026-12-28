//! The journal methods of docs/extension.md section 22.1, behind the envelope of `rpc.rs`.
//! `rpc.rs` decides which of them a remote connection may call (section 15.3). Every method
//! answers the records of section 22.2, except `journal.map`, which keeps its contract 1 result
//! for the contract 1 tests and which the app never calls (section 6.11).
use super::{
    Shared,
    decide::DecideParams,
    files::{self, FileParams},
    ingest_spool,
    map::MapParams,
    spool::SpoolDoc,
};
use crate::{
    api::{ApiResult, ErrorKind, NoParams, fail},
    rpc::call,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    root: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Since {
    workspace: String,
    after: i64,
    limit: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Episodes {
    workspace: String,
    limit: i64,
    before: Option<i64>,
    session: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sessions {
    workspace: String,
    limit: i64,
    before: Option<i64>,
    host: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OneSession {
    workspace: String,
    id: i64,
    before: Option<i64>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ById {
    workspace: String,
    id: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Blame {
    workspace: String,
    tree: String,
    path: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Workspace {
    workspace: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    source: String,
    payload: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Vscode {
    root: String,
    path: String,
    text: String,
    /// When it was saved: a window tells it later when no host answered then.
    at: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Git {
    root: String,
    sha: String,
    subject: String,
    #[serde(default)]
    refs: String,
    #[serde(default)]
    files: Vec<String>,
    /// When it was made.
    at: Option<i64>,
}

fn record(shared: &Shared, p: Record, now: i64) -> ApiResult<Value> {
    let bad = |m: &str| fail(ErrorKind::Invalid, m);
    let stored = match p.source.as_str() {
        "vscode" => {
            let q: Vscode = serde_json::from_value(p.payload)
                .map_err(|_| bad("The payload is not valid for source vscode."))?;
            let at = q.at.unwrap_or(now).min(now);
            if at < 0 {
                return Err(bad("Invalid time."));
            }
            if q.at.is_some() {
                // The hooks of an edit made before the save may still wait in the spool.
                ingest_spool(shared);
            }
            shared.with(|j| j.record_vscode(&q.root, &q.path, &q.text, at))?
        }
        "git" => {
            let q: Git = serde_json::from_value(p.payload)
                .map_err(|_| bad("The payload is not valid for source git."))?;
            let at = q.at.unwrap_or(now).min(now);
            if at < 0 {
                return Err(bad("Invalid time."));
            }
            // A commit may belong to a command whose spool file is still waiting.
            ingest_spool(shared);
            shared.with(|j| j.record_git(&q.root, &q.sha, &q.subject, &q.refs, &q.files, at))?
        }
        "claude-code" | "codex" | "cursor" => {
            let doc: SpoolDoc = serde_json::from_value(p.payload)
                .map_err(|_| bad("The payload is not a spool document."))?;
            doc.validate().map_err(bad)?;
            if doc.source != p.source {
                return Err(bad("The source does not match the spool document."));
            }
            if !super::ingest::is_followed(shared.root(), &doc) {
                return Ok(serde_json::json!({ "stored": 0 }));
            }
            shared.with(|j| j.ingest_document(&doc, None).map_err(super::internal))?
        }
        "terminal" => super::terminal::record(shared, &p.payload, now)?,
        "terminalStart" => super::terminal::started(shared, &p.payload, now)?,
        "mcp" => crate::mcp::record(shared, &p.payload, now)?,
        _ => return Err(bad("Unknown source.")),
    };
    Ok(serde_json::json!({ "stored": stored }))
}

/// Runs one `journal.*` method on a local connection. `now` is the host clock in Unix
/// milliseconds.
pub fn call_method(shared: &Shared, method: &str, params: &Value, now: i64) -> ApiResult<Value> {
    call_method_from(shared, method, params, now, false)
}

/// Runs one `journal.*` method; `remote` is true on a remote connection.
pub fn call_method_from(
    shared: &Shared,
    method: &str,
    params: &Value,
    now: i64,
    remote: bool,
) -> ApiResult<Value> {
    let root = shared.root().to_path_buf();
    match method {
        "journal.status" => call(params, |_: NoParams| shared.with(|j| j.status(Some(&root)))),
        "journal.workspaces" => call(params, |_: NoParams| {
            shared.with(|j| Ok(serde_json::json!({ "workspaces": j.workspaces()? })))
        }),
        "journal.open" => call(params, |q: Open| shared.with(|j| j.open_folder(&q.root))),
        "journal.since" => call(params, |q: Since| {
            shared.with(|j| j.since(&q.workspace, q.after, q.limit, now))
        }),
        "journal.wait" => super::wait::call(shared, params, now, remote),
        "journal.sessions" => call(params, |q: Sessions| {
            shared.with(|j| {
                let sessions =
                    j.sessions(&q.workspace, q.limit, q.before, q.host.as_deref(), now)?;
                Ok(serde_json::json!({ "sessions": sessions }))
            })
        }),
        "journal.session" => call(params, |q: OneSession| {
            shared.with(|j| j.session(&q.workspace, q.id, q.before, q.limit, now))
        }),
        "journal.episodes" => call(params, |q: Episodes| {
            shared.with(|j| {
                let episodes = j.episodes(&q.workspace, q.limit, q.before, q.session, now)?;
                Ok(serde_json::json!({ "episodes": episodes }))
            })
        }),
        "journal.episode" => call(params, |q: ById| {
            shared.with(|j| j.episode(&q.workspace, q.id, now))
        }),
        "journal.blame" => call(params, |q: Blame| {
            shared.with(|j| j.blame_record(&q.workspace, &q.tree, &q.path, &q.text))
        }),
        "journal.version" => call(params, |q: ById| {
            shared.with(|j| j.version(&q.workspace, q.id))
        }),
        "journal.file" => call(params, |q: FileParams| files::file(shared, &q)),
        "journal.decisions" => call(params, |q: Workspace| {
            shared.with(|j| {
                let decisions = j.decision_records(&q.workspace)?;
                Ok(serde_json::json!({ "decisions": decisions }))
            })
        }),
        "journal.map" => call(params, |q: MapParams| {
            shared.with(|j| j.map(&q.workspace, q.window_ms, now))
        }),
        "journal.decide" => call(params, |q: DecideParams| {
            shared.with(|j| {
                let decided = j.decide(&q, now)?;
                Ok(serde_json::json!({ "decision": j.decision_record(&decided)? }))
            })
        }),
        "journal.record" => call(params, |q: Record| record(shared, q, now)),
        "journal.ingest" => super::ingest_api::call(shared, params, now),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}

/// Every method of the journal (section 22.1), sorted.
pub const METHODS: &[&str] = &[
    "journal.blame",
    "journal.decide",
    "journal.decisions",
    "journal.episode",
    "journal.episodes",
    "journal.file",
    "journal.ingest",
    "journal.map",
    "journal.open",
    "journal.record",
    "journal.session",
    "journal.sessions",
    "journal.since",
    "journal.status",
    "journal.version",
    "journal.wait",
    "journal.workspaces",
];
