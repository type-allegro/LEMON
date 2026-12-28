//! The MCP server `lemonade-host mcp` and its calls into the host (docs/extension.md section 10).
//!
//! `server` is the stdio server an agent starts; `tools` holds the nine tools of the engine and their
//! schemas, `called` those of a conversation that called the app (docs/desktop.md section 8.5) and
//! `plans` the three of the plan; `live` says which called conversation Claude Code is in; `clients`
//! the client names and their waiting limits; `link` the rules that tie a call to its session;
//! `roots` the folders the client has open. The host side is `mcp.call` (this file): it validates a
//! call again, links it, and writes what the tool records. The server never writes the journal
//! itself (section 10.4).
pub mod called;
pub mod clients;
pub mod link;
pub mod live;
pub mod plans;
pub mod process;
mod roots;
pub mod server;
mod store;
pub mod tools;

use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    app::{model::call_id, store::name_of},
    approval::waits,
    journal::{self, Journal, Shared},
    question::{self, Ask},
    rpc::call,
};
use link::{Conversation, Link, Linked, Proc};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

/// What this module keeps while the host runs: nothing but the journal's rows.
pub struct Mcp {}

impl Mcp {
    pub fn new(_root: &Path) -> Mcp {
        Mcp {}
    }
}

/// The arguments with which an agent that LEMON starts runs the server for its `session`.
pub fn server_args(root: &str, session: i64, work: Option<server::Work>) -> Vec<String> {
    let session = session.to_string();
    let mut args = vec!["mcp", "--root", root, "--session", &session];
    if let Some(work) = work {
        args.extend(["--work", work.word()]);
    }
    args.into_iter().map(str::to_owned).collect()
}

/// `lemonade-host mcp --root <root> [--session <id> [--work one|several]]`: the stdio server.
/// Returns the exit code.
pub fn main(args: impl Iterator<Item = OsString>) -> i32 {
    server::main(args)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CallParams {
    tool: String,
    arguments: Value,
    #[serde(rename = "client")]
    _client: link::ClientInfo,
    link: Link,
    /// The process of the MCP server that makes the call. A server of an older version does not
    /// name it, and gets no output its tool list does not know.
    server: Option<Proc>,
    /// The ID of the call. A call that writes is done once for it: a server whose connection was lost
    /// sends the same one to the next host.
    change: Option<String>,
}

/// The tools `mcp.call` answers itself: the three that write, and the two that read the
/// journal alone. The others read modules of other slices, which the server calls by their own
/// methods with the workspace that `workspace` names. `cancel` ends the pending question or
/// approval of a call the client gave up, and `leave` says that nobody waits for a question
/// that stays open. `conversation` names the called conversation of a client that does not name its
/// own. The plan tools are answered by `plans`.
const OWN: [&str; 5] = [
    "report_step",
    "note_assumption",
    "ask_decision",
    "get_decisions",
    "why_line",
];

/// What `mcp.call` answers to a tool it does not know. A host of an older version answers it to
/// `workspace`, `cancel` and `leave`.
const NOT_SERVED: &str = "This tool is not served by mcp.call.";

fn problem(message: impl Into<String>) -> Value {
    json!({ "error": message.into() })
}

fn with_link(mut output: Value, linked: &Linked) -> Value {
    output["link"] = json!({
        "workspace": linked.workspace,
        "session": linked.session,
        "episode": linked.episode,
        "how": linked.how,
    });
    output
}

/// A refusal the caller can fix is part of the answer (`{ error }`); anything else is the host's.
fn answer(result: ApiResult<Value>) -> ApiResult<Value> {
    match result {
        Err(ApiError {
            kind: ErrorKind::Invalid | ErrorKind::NotFound,
            message,
            ..
        }) => Ok(problem(message)),
        other => other,
    }
}

/// The conversation of `session` in the window of the app, when LEMON started it there: its agent
/// has the tools of a called conversation (docs/desktop.md section 8.5). `None` in a host without a
/// window.
fn of_work(shared: &Shared, session: Option<i64>) -> ApiResult<Option<Conversation>> {
    let Some(session) = session.filter(|_| shared.called_only()) else {
        return Ok(None);
    };
    named(shared, session)?;
    let found = shared
        .with(|j| crate::app::store::conversation_of(j.db(), session).map_err(journal::internal))?;
    Ok(found.map(|of| Conversation {
        agent: of.agent,
        id: of.conversation,
    }))
}

/// Codex names a thread after the session began. What the agent reported on the plan before that
/// belongs to the thread (docs/desktop.md section 8.5).
pub(crate) fn named(shared: &Shared, session: i64) -> ApiResult<()> {
    shared.with(|j| {
        let of = crate::app::store::conversation_of(j.db(), session).map_err(journal::internal)?;
        let Some(of) = of.filter(|of| of.agent == "codex") else {
            return Ok(());
        };
        let unnamed = call_id(&of.agent, &name_of(session, None));
        if of.id() == unnamed {
            return Ok(());
        }
        j.transact(|c| crate::plan::store::rename(c, &of.workspace, &unnamed, &of.id()))
            .map(drop)
            .map_err(journal::internal)
    })
}

/// Stores what an agent says of its version, for the comparison with the other agent's
/// (docs/desktop.md section 7.14), and says which examples were not taken.
fn report_result(shared: &Shared, link: &Link, arguments: &Value) -> ApiResult<Value> {
    let wrong = |said: &str| Err(fail(ErrorKind::Invalid, said));
    let known = ["says", "examples"];
    if let Some(other) = arguments
        .as_object()
        .and_then(|map| map.keys().find(|key| !known.contains(&key.as_str())))
    {
        return wrong(&format!(
            "\"{}\" is not known here. Send says and examples.",
            store::line(other, 40)
        ));
    }
    let Some(says) = arguments["says"].as_str() else {
        return wrong("says is missing. Send one line that tells what this version does.");
    };
    let examples = match &arguments["examples"] {
        Value::Null => &[][..],
        Value::Array(list) => list.as_slice(),
        _ => return wrong("examples is no list. Send a list of { input, command }."),
    };
    let Some(session) = link.session else {
        return Err(fail(ErrorKind::NotFound, crate::plan::NOT_CALLED));
    };
    let stored = crate::coderun::report(shared, session, says, examples)?;
    let mut text = format!(
        "Stored: what this version does, and {}.",
        match stored.examples {
            0 => "no example".to_owned(),
            1 => "1 example".to_owned(),
            many => format!("{many} examples"),
        }
    );
    if !stored.refused.is_empty() {
        text.push_str(&format!(" Not stored: {}.", stored.refused.join("; ")));
    }
    Ok(json!({ "text": text }))
}

fn run(shared: &Shared, params: CallParams, now: i64) -> ApiResult<Value> {
    let CallParams {
        tool,
        arguments,
        _client: _,
        mut link,
        server,
        change,
    } = params;
    let change = change.as_deref();
    match tool.as_str() {
        "cancel" => {
            let id = arguments["approval"]
                .as_str()
                .or_else(|| arguments["question"].as_str())
                .unwrap_or("");
            return Ok(json!({ "cancelled": waits::withdraw(shared, id, now)? }));
        }
        "leave" => {
            let id = arguments["question"].as_str().unwrap_or("");
            return Ok(json!({ "open": waits::leave_open(shared, id, now)? }));
        }
        "workspace" => {
            return answer(
                project(shared, &link, now).map(|p| json!({ "workspace": p.workspace })),
            );
        }
        "conversation" => {
            return Ok(json!({ "conversation": calling(shared, &link, now)? }));
        }
        _ => {}
    }
    // What a server says of its conversation is looked up again: only a called one is served. A
    // server that LEMON started for a session of the app names that one.
    match &link.conversation {
        Some(Conversation { agent, id }) => {
            if crate::app::known(shared, agent, id, now)?.is_none() {
                return Ok(problem(crate::plan::NOT_CALLED));
            }
        }
        None => link.conversation = of_work(shared, link.session)?,
    }
    if tool == called::REPORT {
        return answer(report_result(shared, &link, &arguments));
    }
    if plans::TOOLS.contains(&tool.as_str()) {
        return plans::run(shared, &link, server, (&tool, &arguments, change), now);
    }
    let Some(spec) = tool_of(&link, &tool).filter(|t| OWN.contains(&t.name)) else {
        return Ok(problem(NOT_SERVED));
    };
    if let Err(sentence) = validate(&link, &spec, &arguments) {
        return Ok(problem(sentence));
    }
    answer(match spec.name {
        "get_decisions" => project(shared, &link, now)
            .and_then(|p| shared.with(|j| get_decisions(j, &p, server, &arguments))),
        "why_line" => {
            project(shared, &link, now).and_then(|p| shared.with(|j| why_line(j, &p, &arguments)))
        }
        _ => {
            // Rule 2 of section 10.5 may wait up to 2 s: nothing is held while it does.
            let linked = linked(shared, &link, now)?;
            let caller = waits::Caller::new(
                link.tool_use_id.as_deref(),
                server.or_else(|| link.ancestry.first().copied()),
                linked.how,
            );
            let root = shared.root().to_path_buf();
            shared.with(|j| {
                once(j, change, (spec.name, &arguments), now, |j| {
                    write(j, &root, &linked, &caller, spec.name, &arguments, now)
                })
            })
        }
    })
}

/// A tool that writes, done once for the ID of its call.
fn once(
    j: &mut Journal,
    change: Option<&str>,
    (tool, arguments): (&str, &Value),
    now: i64,
    body: impl FnOnce(&mut Journal) -> ApiResult<Value>,
) -> ApiResult<Value> {
    let Some(change) = change else {
        return body(j);
    };
    let sent = json!({ "tool": tool, "arguments": arguments });
    crate::app::once_in(j, "mcp.call", change, &sent, now, body)
}

/// The tool of a name as the conversation of the call has it: `report_step` of a called one takes no
/// plan (docs/desktop.md section 8.5).
fn tool_of(link: &Link, name: &str) -> Option<tools::Tool> {
    match link.conversation {
        Some(_) => called::find(name),
        None => tools::find(name),
    }
}

fn validate(link: &Link, tool: &tools::Tool, arguments: &Value) -> Result<(), String> {
    match link.conversation {
        Some(_) => called::validate(tool, arguments),
        None => tools::validate(tool, arguments),
    }
}

/// The called conversation behind a call of a client that does not name its own, which is Cursor:
/// the one of the agent's process, else the only one of the client's agent that runs in the project
/// (rules 3 and 4 of section 10.5). Nothing is stored for a conversation that did not call.
fn calling(shared: &Shared, link: &Link, now: i64) -> ApiResult<Option<Conversation>> {
    // Without a working folder, `resolve` stops after the rules that name a session.
    let exact = Link {
        cwd: String::new(),
        ..link.clone()
    };
    let session = match link::resolve(shared, &exact, now, false) {
        Ok(linked) => Some(linked.session),
        Err(error) if error.kind == ErrorKind::Invalid => None,
        Err(error) => return Err(error),
    };
    let (actor, _) = clients::identify(&link.client.name);
    let found = shared.with(|j| {
        if session.is_some() {
            return Ok(session);
        }
        let Some(here) = project_root(j, &link.cwd)? else {
            return Ok(None);
        };
        let root = journal::resolve(&here).root;
        let known = j.workspaces()?.into_iter();
        let Some(workspace) = known.into_iter().find(|w| Path::new(&w.root) == root) else {
            return Ok(None);
        };
        link::only_running(j.db(), &workspace.id, actor, now)
    })?;
    let Some(session) = found else {
        return Ok(None);
    };
    let named: Option<(String, Option<String>)> = shared.with(|j| {
        j.db()
            .query_row(
                "SELECT actor, agent_session FROM sessions WHERE id=?1",
                [session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(journal::internal)
    })?;
    let Some((agent, Some(id))) = named else {
        return Ok(None);
    };
    let known = crate::app::known(shared, &agent, &id, now)?;
    Ok(known.map(|_| Conversation { agent, id }))
}

// ---------------------------------------------------------------------------- the project

fn unknown_project() -> ApiError {
    refuse(
        ErrorKind::Invalid,
        crate::coded!(
            "approval.refused.unknownProject",
            json!({}),
            "LEMON does not know which project this conversation works in. Connect this agent in the settings of LEMON, or start it in the project folder, and call the tool again."
        ),
    )
}

/// A path as the journal writes it.
fn real(path: &Path) -> PathBuf {
    journal::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// The person's home folder, by each name the system gives it.
fn homes() -> Vec<PathBuf> {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
        .map(|home| real(&home))
        .collect()
}

/// Is `folder` the home folder, a folder above it, or the root of a drive? None is a project:
/// LEMON would read everything the person has.
fn holds_home(folder: &Path, homes: &[PathBuf]) -> bool {
    folder.parent().is_none() || homes.iter().any(|home| home.starts_with(folder))
}

/// The git checkout the folder `cwd` lies in, unless that is the home folder itself.
fn checkout(cwd: &str) -> Option<PathBuf> {
    let folder = Path::new(cwd);
    if cwd.is_empty() || !folder.is_absolute() || !folder.is_dir() {
        return None;
    }
    let found = journal::resolve(folder);
    (found.gitdir.is_some() && !holds_home(&found.root, &homes())).then_some(found.tree_abs)
}

/// The root of the project the folder `cwd` lies in: a git checkout, else a workspace the host
/// knows. `None` for the home folder and any other folder.
fn project_root(j: &Journal, cwd: &str) -> ApiResult<Option<PathBuf>> {
    if let Some(root) = checkout(cwd) {
        return Ok(Some(root));
    }
    let folder = Path::new(cwd);
    if cwd.is_empty() || !folder.is_absolute() || !folder.is_dir() {
        return Ok(None);
    }
    let homes = homes();
    let folder = real(folder);
    let mut known: Vec<PathBuf> = j
        .workspaces()?
        .into_iter()
        .map(|w| PathBuf::from(w.root))
        .filter(|root| folder.starts_with(root) && !holds_home(root, &homes))
        .collect();
    known.sort_by_key(|root| std::cmp::Reverse(root.components().count()));
    Ok(known.into_iter().next())
}

/// `link` with the working folder it may be linked by: the project it lies in, else none, so
/// that no rule of section 10.5 opens a workspace on a folder that is not a project.
fn in_project(j: &Journal, link: &Link) -> ApiResult<Link> {
    let mut link = link.clone();
    if project_root(j, &link.cwd)?.is_none() {
        link.cwd = String::new();
    }
    Ok(link)
}

/// Links a call by the rules of section 10.5. A call no session can be found for is refused when
/// its working folder is not a project.
pub fn linked(shared: &Shared, link: &Link, now: i64) -> ApiResult<Linked> {
    let link = shared.with(|j| in_project(j, link))?;
    link::resolve(shared, &link, now, true).map_err(|error| {
        if link.cwd.is_empty() && error.kind == ErrorKind::Invalid {
            unknown_project()
        } else {
            error
        }
    })
}

/// Where a tool that reads looks.
struct Project {
    workspace: String,
    /// The tree of the workspace (`""` for the main one) and its folder.
    tree: String,
    folder: PathBuf,
    /// The session that calls, when a rule names it exactly.
    session: Option<i64>,
}

/// The project of a call: the one of the session that calls (rules 1 to 3 of section 10.5), else
/// the one the server was started in. Reading never makes a session, and opens no workspace on a
/// folder that is not a project.
fn project(shared: &Shared, link: &Link, now: i64) -> ApiResult<Project> {
    // Without a working folder, `resolve` stops after the rules that name a session.
    let exact = Link {
        cwd: String::new(),
        ..link.clone()
    };
    let session = match link::resolve(shared, &exact, now, false) {
        Ok(linked) => Some(linked.session),
        Err(error) if error.kind == ErrorKind::Invalid => None,
        Err(error) => return Err(error),
    };
    shared.with(|j| {
        let here = project_root(j, &link.cwd)?;
        let of_session = match session {
            Some(id) => place_of(j, id)?,
            None => None,
        };
        if let Some((workspace, tree, folder)) = of_session {
            let root = j.workspace_root(&workspace)?;
            // The server runs in a tree of the session's own workspace: that tree is meant.
            if let Some(here) = here.map(|here| journal::resolve(&here))
                && here.root == root
            {
                return Ok(Project {
                    workspace,
                    tree: here.tree,
                    folder: here.tree_abs,
                    session,
                });
            }
            return Ok(Project {
                workspace,
                tree,
                folder,
                session,
            });
        }
        let here = here.ok_or_else(unknown_project)?;
        let opened = j.open_workspace(&here.to_string_lossy())?;
        let found = journal::resolve(&here);
        Ok(Project {
            workspace: opened.id,
            tree: found.tree,
            folder: found.tree_abs,
            session,
        })
    })
}

/// The workspace, the tree and its folder of a session, unless the session belongs to a home
/// folder that an older version opened as a workspace.
fn place_of(j: &Journal, session: i64) -> ApiResult<Option<(String, String, PathBuf)>> {
    let (workspace, tree): (String, String) = j
        .db()
        .query_row(
            "SELECT workspace, tree FROM sessions WHERE id=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(journal::internal)?;
    let root = j.workspace_root(&workspace)?;
    if holds_home(&root, &homes()) {
        return Ok(None);
    }
    let folder = crate::approval::tree_folder(&root.to_string_lossy(), &tree);
    Ok(Some((workspace, tree, folder)))
}

/// The tool calls that write: the journal rows they leave, in one transaction.
fn write(
    journal: &mut Journal,
    root: &Path,
    linked: &Linked,
    caller: &waits::Caller<'_>,
    tool: &str,
    arguments: &Value,
    now: i64,
) -> ApiResult<Value> {
    let wrap = |e: anyhow::Error| {
        let _ = e;
        journal::internal(())
    };
    let output = match tool {
        "report_step" => {
            let reported = store::write(journal, |c| {
                store::channel(c, linked.session, store::next_seq(c)?)?;
                store::add_step(
                    c,
                    &linked.workspace,
                    linked.session,
                    linked.episode,
                    now,
                    arguments,
                )
            })
            .map_err(wrap)?;
            let mut output = json!({ "recorded": true, "step": reported.step, "queued": false });
            if let Some(missed) = reported.missed {
                output["notFound"] = json!(missed.not_found);
                output["plan"] = json!(missed.plan);
            }
            output
        }
        "note_assumption" => {
            let key = arguments["key"].as_str().unwrap_or("");
            let value = arguments["value"].as_str().unwrap_or("");
            let stored = store::write(journal, |c| {
                if let Some(existing) = store::duplicate(c, &linked.workspace, key, value)? {
                    return Ok((existing, "duplicate"));
                }
                store::channel(c, linked.session, store::next_seq(c)?)?;
                let id = store::add_assumption(
                    c,
                    &linked.workspace,
                    linked.session,
                    linked.episode,
                    &linked.actor,
                    now,
                    arguments,
                    linked.how,
                )?;
                Ok((id, "assumption"))
            })
            .map_err(wrap)?;
            json!({ "decision": stored.0, "status": stored.1 })
        }
        "ask_decision" => {
            let ask = Ask::of(arguments);
            let asked = store::write(journal, |c| {
                store::channel(c, linked.session, store::next_seq(c)?)?;
                let asked = question::insert(
                    c,
                    &linked.workspace,
                    linked.session,
                    linked.episode,
                    &ask,
                    now,
                )?;
                waits::asked(c, root, &asked.id, linked.session, caller)?;
                Ok(asked)
            })
            .map_err(wrap)?;
            question::changed();
            waits::of(root).changed();
            json!({ "question": asked })
        }
        _ => return Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    };
    Ok(with_link(output, linked))
}

/// The person's answers to the questions of the session that calls, and of this server when no
/// session is known, newest first: what `ask_decision` could not wait for (section 10.3).
fn answers(j: &Journal, session: Option<i64>, server: Proc) -> ApiResult<Vec<Value>> {
    let mut stmt = j
        .db()
        .prepare(
            "SELECT q.question, q.answer, q.answered FROM questions q
             LEFT JOIN request_calls r ON r.id=q.id
             WHERE q.state='answered' AND q.answer IS NOT NULL
               AND (q.session=?1 OR (r.pid=?2 AND r.start=?3))
             ORDER BY q.answered DESC, q.seq DESC LIMIT 50",
        )
        .map_err(journal::internal)?;
    let rows = stmt
        .query_map(rusqlite::params![session, server.pid, server.start], |r| {
            Ok(json!({
                "question": r.get::<_, String>(0)?,
                "answer": r.get::<_, String>(1)?,
                "at": r.get::<_, Option<i64>>(2)?.unwrap_or(0),
            }))
        })
        .map_err(journal::internal)?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(journal::internal)
}

fn get_decisions(
    journal: &mut Journal,
    project: &Project,
    server: Option<Proc>,
    arguments: &Value,
) -> ApiResult<Value> {
    let include = arguments["include"].as_str().unwrap_or("current");
    let paths: Vec<&str> = arguments["paths"]
        .as_array()
        .map(|list| list.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let mut decisions = journal.decisions(&project.workspace)?;
    decisions.retain(|d| match include {
        "assumptions" => d.status == "assumption",
        "all" => true,
        _ => d.status == "decided" || d.status == "confirmed",
    });
    if !paths.is_empty() {
        // A decision that names paths applies where they overlap the ones asked about.
        decisions.retain(|d| {
            d.paths.is_empty()
                || d.paths.iter().any(|own| {
                    paths
                        .iter()
                        .any(|asked| own.starts_with(asked) || asked.starts_with(own.as_str()))
                })
        });
    }
    decisions.sort_by_key(|d| std::cmp::Reverse(d.id));
    decisions.truncate(200);
    let list: Vec<Value> = decisions
        .iter()
        .map(|d| {
            json!({
                "id": d.id,
                "key": d.key,
                "value": d.value,
                "status": d.status,
                "rationale": d.rationale,
                "actor": d.actor,
                "paths": d.paths,
            })
        })
        .collect();
    let mut out = json!({ "decisions": list });
    if let Some(server) = server {
        journal.transact(waits::table).map_err(journal::internal)?;
        out["questions"] = json!(answers(journal, project.session, server)?);
    }
    Ok(out)
}

/// `path` relative to the tree at `folder`.
fn relative_path(folder: &Path, path: &str) -> String {
    match Path::new(path).strip_prefix(folder) {
        Ok(inside) => inside.to_string_lossy().replace('\\', "/"),
        Err(_) => path.replace('\\', "/"),
    }
}

fn why_line(journal: &mut Journal, project: &Project, arguments: &Value) -> ApiResult<Value> {
    let tree_abs = &project.folder;
    let path = relative_path(tree_abs, arguments["path"].as_str().unwrap_or(""));
    let line = arguments["line"].as_u64().unwrap_or(1) as usize;
    let text = match arguments.get("text").and_then(Value::as_str) {
        Some(text) => text.to_owned(),
        None => {
            let file = tree_abs.join(&path);
            match std::fs::metadata(&file) {
                Ok(meta) if meta.len() <= 2 * 1024 * 1024 => std::fs::read_to_string(&file)
                    .map_err(|_| fail(ErrorKind::NotFound, "That file cannot be read."))?,
                _ => return Err(fail(ErrorKind::NotFound, "That file cannot be read.")),
            }
        }
    };
    let blame = journal.blame(&project.workspace, &project.tree, &path, &text)?;
    let empty = json!({
        "known": blame.known, "unattributed": false, "actor": null, "episode": null,
        "at": null, "confidence": null, "prompt": null, "message": null,
        "steps": [], "decisions": []
    });
    let Some(range) = blame
        .ranges
        .iter()
        .find(|r| r.start <= line && line <= r.end)
    else {
        let mut out = empty;
        out["unattributed"] = json!(blame.known);
        return Ok(out);
    };
    let c = journal.db();
    let internal = |_| journal::internal(());
    let (episode, confidence): (Option<i64>, Option<String>) = c
        .query_row(
            "SELECT episode, confidence FROM events WHERE id=?1",
            [range.event],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(internal)?;
    let mut out = empty;
    out["actor"] = json!(range.actor);
    out["at"] = json!(range.at);
    out["confidence"] = confidence
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(Value::is_object)
        .unwrap_or(Value::Null);
    if let Some(episode) = episode {
        let found: Option<(i64, String, Option<i64>)> = c
            .query_row(
                "SELECT number, title, instruction FROM episodes WHERE id=?1",
                [episode],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();
        if let Some((number, title, instruction)) = found {
            out["episode"] = json!({ "number": number, "title": title });
            let detail_text = |sql: &str, id: i64| -> Option<String> {
                let detail: String = c.query_row(sql, [id], |r| r.get(0)).ok()?;
                serde_json::from_str::<Value>(&detail)
                    .ok()?
                    .get("text")?
                    .as_str()
                    .map(str::to_owned)
            };
            if let Some(prompt) = instruction {
                out["prompt"] = json!(detail_text("SELECT detail FROM events WHERE id=?1", prompt));
            }
            out["message"] = json!(detail_text(
                "SELECT detail FROM events WHERE episode=?1 AND kind='message'
                   AND json_extract(detail, '$.subagent') IS NULL
                 ORDER BY id DESC LIMIT 1",
                episode
            ));
        }
        let mut stmt = c
            .prepare(&format!(
                "SELECT kind, text, provenance FROM steps WHERE episode=?1
                 ORDER BY {} LIMIT 200",
                crate::steps::store::IN_TIME
            ))
            .map_err(internal)?;
        let steps: Vec<Value> = stmt
            .query_map([episode], |r| {
                Ok(
                    json!({"kind": r.get::<_, String>(0)?, "text": r.get::<_, String>(1)?,
                          "provenance": r.get::<_, String>(2)?}),
                )
            })
            .map_err(internal)?
            .filter_map(Result::ok)
            .collect();
        out["steps"] = json!(steps);
        let mut stmt = c
            .prepare(
                "SELECT key, value, status FROM decisions
                 WHERE workspace=?2 AND (episode=?1 OR event IN (SELECT id FROM events WHERE episode=?1))
                 ORDER BY id LIMIT 200",
            )
            .map_err(internal)?;
        let decisions: Vec<Value> = stmt
            .query_map(rusqlite::params![episode, project.workspace], |r| {
                Ok(
                    json!({"key": r.get::<_, String>(0)?, "value": r.get::<_, String>(1)?,
                          "status": r.get::<_, String>(2)?}),
                )
            })
            .map_err(internal)?
            .filter_map(Result::ok)
            .collect();
        out["decisions"] = json!(decisions);
    }
    Ok(out)
}

/// The spool document of a call that found no host (section 10.4): it is a document of source
/// `mcp` whose payload names the tool, its arguments and the link the server could build.
/// `call` is the tool, its arguments and the ID of the call.
pub fn spool_document(call: (&str, &Value, &str), link: &Link, at: i64, pid: u32) -> Value {
    let (tool, arguments, change) = call;
    json!({
        "v": 1,
        "source": "mcp",
        "phase": "post",
        "at": at,
        "cwd": link.cwd,
        "pid": pid,
        "payload": { "tool": tool, "arguments": arguments, "client": link.client, "link": link,
                     "change": change },
        "files": [],
    })
}

/// Stores the report of a spool document of source `mcp` (`report_step` or `note_assumption`).
/// Returns how many records it stored: 0 for an assumption that was already known. The ingest of
/// the spool and `journal.record` both call it.
pub fn ingest(journal: &mut Journal, root: &Path, doc: &Value, now: i64) -> ApiResult<usize> {
    let bad = |m: &str| fail(ErrorKind::Invalid, m);
    if doc["v"] != 1 || doc["source"] != "mcp" {
        return Err(bad("The payload is not a spool document of source mcp."));
    }
    let at = doc["at"].as_i64().filter(|at| *at >= 0).unwrap_or(now);
    let payload = &doc["payload"];
    let tool = payload["tool"].as_str().unwrap_or("");
    let arguments = &payload["arguments"];
    let link: Link = serde_json::from_value(payload["link"].clone())
        .map_err(|_| bad("The link of the call is not valid."))?;
    let Some(spec) =
        tool_of(&link, tool).filter(|t| ["report_step", "note_assumption"].contains(&t.name))
    else {
        return Err(bad("Only report_step and note_assumption are spooled."));
    };
    validate(&link, &spec, arguments).map_err(|sentence| bad(&sentence))?;
    let link = in_project(journal, &link)?;
    let linked = link::resolve_now(journal, root, &link, at)?;
    let caller = waits::Caller::default();
    let change = payload["change"].as_str();
    // The host that the call reached first may have done it before its connection was lost.
    if let Some(change) = change
        && journal.command_result(change)?.is_some()
    {
        return Ok(0);
    }
    let output = once(journal, change, (spec.name, arguments), at, |j| {
        write(j, root, &linked, &caller, spec.name, arguments, at)
    })?;
    Ok(usize::from(output["status"] != "duplicate"))
}

/// Takes in the spool file `name` when the MCP server left it, as the call would have been: of a
/// conversation the host of a window does not follow nothing is kept. `None` for any other file.
pub(crate) fn take_in(
    shared: &Shared,
    name: &str,
    bytes: &[u8],
    now: i64,
) -> Option<ApiResult<usize>> {
    let mut doc: Value = serde_json::from_slice(bytes).ok()?;
    if doc["source"] != "mcp" {
        return None;
    }
    // A server of an older version gave its call no ID: the file is one.
    if doc["payload"]["change"].is_null() {
        doc["payload"]["change"] = json!(name.trim_end_matches(".json"));
    }
    Some(
        follow(shared, &mut doc, now).and_then(|followed| match followed {
            true => record(shared, &doc, now),
            false => Ok(0),
        }),
    )
}

/// Whether the call of a spool document is of a conversation this host follows, which it names
/// then.
fn follow(shared: &Shared, doc: &mut Value, now: i64) -> ApiResult<bool> {
    if !shared.called_only() {
        return Ok(true);
    }
    let Ok(link) = serde_json::from_value::<Link>(doc["payload"]["link"].clone()) else {
        return Err(fail(
            ErrorKind::Invalid,
            "The link of the call is not valid.",
        ));
    };
    if let Some(Conversation { agent, id }) = &link.conversation {
        return Ok(crate::app::known(shared, agent, id, now)?.is_some());
    }
    let found = match of_work(shared, link.session)? {
        Some(work) => Some(work),
        None => calling(shared, &link, now)?,
    };
    let Some(found) = found else {
        return Ok(false);
    };
    doc["payload"]["link"]["conversation"] = json!(found);
    Ok(true)
}

/// Records a spool document of source `mcp`, which the server writes when no host answers
/// (`journal.record`, docs/extension.md sections 10.4 and 22.1). Returns the number of records
/// stored.
pub fn record(journal: &Shared, payload: &Value, now: i64) -> ApiResult<usize> {
    let root = journal.root().to_path_buf();
    journal.with(|j| ingest(j, &root, payload, now))
}

/// The params of each method (docs/extension.md section 22.1).
pub const METHODS: &[&str] = &["mcp.call"];

/// Answers one method of this module.
pub fn call_method(
    _mcp: &Mcp,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    match method {
        "mcp.call" => call(params, |p: CallParams| run(journal, p, now)),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}
