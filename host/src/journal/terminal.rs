//! Terminal commands of the person, `journal.record` with source `terminal` (docs/extension.md
//! section 4.11).
use super::{
    Journal, Shared, checks, ingest, internal, paths,
    rows::{self, Ep, NewEp, NewEvent, add_event, create_ep, eps, next_seq, save_ep},
    summary,
    typed::Start,
};
use crate::api::{ApiResult, ErrorKind, fail};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// A person session groups saves and terminal commands until this long passes without one.
const PERSON_GAP: i64 = 30 * 60 * 1000;
/// A terminal command whose text equals an agent command of the same tree within this window
/// of the terminal command's end is not stored again (section 4.11).
const AGENT_DEDUP_WINDOW: i64 = 2_000;
/// Maximum stored length of a terminal command line.
const MAX_COMMAND: usize = 20_000;
/// Maximum stored length of terminal output (tail kept).
const MAX_OUTPUT: usize = 4_000;
/// Maximum stored length of the terminal's name.
const MAX_TERMINAL_NAME: usize = 200;
/// Title of a person session created for edits or terminal commands (section 3.1).
const TITLE_EDITS: &str = "Your edits";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Confidence {
    Low,
    Medium,
    High,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Payload {
    root: String,
    cwd: String,
    command: String,
    confidence: Confidence,
    exit_code: Option<i64>,
    /// The command failed and its shell told no code; refused beside a code.
    #[serde(default)]
    failed: Option<bool>,
    started_at: i64,
    ended_at: i64,
    #[serde(default)]
    output: String,
    terminal: String,
}

/// A command the person started, `journal.record` with source `terminalStart`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Started {
    root: String,
    cwd: String,
    command: String,
    started_at: i64,
    terminal: String,
}

fn require_dir(root: &str) -> ApiResult<PathBuf> {
    let path = PathBuf::from(root);
    if root.is_empty() || !path.is_absolute() {
        return Err(fail(ErrorKind::Invalid, "Give an absolute folder path."));
    }
    if !path.is_dir() {
        return Err(fail(ErrorKind::NotFound, "That folder does not exist."));
    }
    Ok(path)
}

/// The person's latest session in `workspace` within 30 minutes of `at`, else a new one titled
/// `Your edits`.
fn person_session(
    c: &Connection,
    workspace: &str,
    tree: &str,
    branch: Option<&str>,
    at: i64,
) -> Result<Ep> {
    let found = eps(
        c,
        "WHERE workspace=?1 AND actor='person' AND updated>?2 ORDER BY updated DESC, id DESC LIMIT 1",
        params![workspace, at - PERSON_GAP],
    )?;
    if let Some(ep) = found.into_iter().next() {
        return Ok(ep);
    }
    let mut ep = create_ep(
        c,
        NewEp {
            workspace,
            actor: "person",
            session: "",
            title: TITLE_EDITS.to_owned(),
            model: None,
            tree,
            branch: branch.map(str::to_owned),
            at,
        },
    )?;
    c.execute("UPDATE sessions SET state='idle' WHERE id=?1", [ep.id])?;
    ep.state = "idle".to_owned();
    Ok(ep)
}

/// Whether an agent `command` event of the same workspace and tree with the same command text
/// lies within 2 s of `at` (section 4.11: Cursor's agent and the person can share VS Code
/// terminals).
fn matches_agent_command(
    c: &Connection,
    workspace: &str,
    tree: &str,
    command: &str,
    at: i64,
) -> Result<bool> {
    let mut stmt = c.prepare_cached(
        "SELECT e.detail
         FROM events e JOIN sessions p ON p.id=e.session
         WHERE e.workspace=?1 AND e.kind='command' AND p.tree=?2
           AND p.actor IN ('claude-code', 'codex', 'cursor')
           AND e.at BETWEEN ?3 AND ?4",
    )?;
    let wanted = command.trim();
    let rows = stmt.query_map(
        params![
            workspace,
            tree,
            at - AGENT_DEDUP_WINDOW,
            at + AGENT_DEDUP_WINDOW
        ],
        |r| r.get::<_, String>(0),
    )?;
    for row in rows {
        let raw = row?;
        let same = serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|d| d.get("command")?.as_str().map(|s| s.trim() == wanted))
            .unwrap_or(false);
        if same {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether this very command is stored already: a window that got no answer tells it once more.
fn is_stored(
    c: &Connection,
    workspace: &str,
    terminal: &str,
    command: &str,
    at: i64,
) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM events e JOIN sessions p ON p.id=e.session
           WHERE e.workspace=?1 AND p.actor='person' AND e.kind='command' AND e.at=?2
             AND json_extract(e.detail, '$.terminal')=?3
             AND json_extract(e.detail, '$.command')=?4)",
    )?
    .query_row(params![workspace, at, terminal, command], |r| r.get(0))?)
}

/// Records one terminal command. Returns the number of events stored.
pub(super) fn record(shared: &Shared, payload: &Value, now: i64) -> ApiResult<usize> {
    let q: Payload = serde_json::from_value(payload.clone()).map_err(|_| {
        fail(
            ErrorKind::Invalid,
            "The payload is not valid for source terminal.",
        )
    })?;
    // An agent command that shares the terminal may still be sitting in the spool.
    super::ingest_spool(shared);
    shared.with(|j| j.record_terminal(&q, now))
}

/// Keeps the start of a terminal command until its end is told (section 4.8): it is no event.
pub(super) fn started(shared: &Shared, payload: &Value, now: i64) -> ApiResult<usize> {
    let q: Started = serde_json::from_value(payload.clone()).map_err(|_| {
        fail(
            ErrorKind::Invalid,
            "The payload is not valid for source terminalStart.",
        )
    })?;
    let (root, cwd) = folders(&q.root, &q.cwd)?;
    if q.started_at < 0 {
        return Err(fail(ErrorKind::Invalid, "Invalid time."));
    }
    if q.command.trim().is_empty() {
        return Ok(0);
    }
    let found = place(&root, &cwd);
    let start = Start {
        tree: paths::tree_path(&found.root, &found.tree),
        root: found.root,
        terminal: terminal_name(&q.terminal),
        command: ingest::cut(&q.command, MAX_COMMAND),
        at: q.started_at,
    };
    shared.with(|j| {
        let waiting = j.typed.told(start, now);
        j.pending.extend(waiting);
        Ok(0)
    })
}

/// The workspace folder of a terminal command and the folder it was typed in, which lies there.
fn folders(root: &str, cwd: &str) -> ApiResult<(PathBuf, PathBuf)> {
    let root_dir = require_dir(root)?;
    let cwd_path = PathBuf::from(cwd);
    if cwd.is_empty() || !cwd_path.is_absolute() {
        return Err(fail(
            ErrorKind::Invalid,
            "The working folder must be absolute.",
        ));
    }
    let root = paths::canon_lenient(&root_dir);
    let cwd = paths::canon_lenient(&cwd_path);
    if cwd != root && paths::inside(&root, &cwd).is_none() {
        return Err(fail(
            ErrorKind::Invalid,
            "The working folder is outside the workspace.",
        ));
    }
    Ok((root, cwd))
}

/// The git checkout of `cwd` when it sits in a repository (including a worktree); otherwise that of
/// the workspace folder, so that subfolders without `.git` share one ID.
fn place(root: &Path, cwd: &Path) -> paths::Resolved {
    if cwd.is_dir() {
        let resolved = paths::resolve(cwd);
        if resolved.gitdir.is_some() {
            return resolved;
        }
    }
    paths::resolve(root)
}

fn terminal_name(told: &str) -> String {
    ingest::cut(told.trim(), MAX_TERMINAL_NAME)
}

impl Journal {
    fn record_terminal(&mut self, q: &Payload, now: i64) -> ApiResult<usize> {
        let (root_canon, cwd_canon) = folders(&q.root, &q.cwd)?;
        if q.started_at < 0 || q.ended_at < 0 {
            return Err(fail(ErrorKind::Invalid, "Invalid time."));
        }
        if q.failed.is_some() && q.exit_code.is_some() {
            return Err(fail(
                ErrorKind::Invalid,
                "Give failed only for a command without an exit code.",
            ));
        }
        if q.command.trim().is_empty() {
            return Ok(0);
        }
        let command = ingest::cut(&q.command, MAX_COMMAND);
        let output = ingest::tail(&q.output, MAX_OUTPUT);
        let terminal = terminal_name(&q.terminal);
        let at = if q.ended_at > 0 { q.ended_at } else { now };
        let duration_ms = (q.ended_at >= q.started_at).then_some(q.ended_at - q.started_at);
        // A shell that tells neither leaves the result untold (`checks::check_result`): the event is
        // stored so, and it is no pass.
        let failed = q.exit_code.map_or(q.failed == Some(true), |code| code != 0);
        let check = checks::is_check(&command);
        let uncertain = q.confidence == Confidence::Low;

        let found = place(&root_canon, &cwd_canon);
        let branch = found.gitdir.as_deref().and_then(paths::branch_of);
        let coded = summary::command_summary(&command, q.exit_code, failed, check, &[]);
        let mut detail = json!({
            "kind": "command",
            "command": command,
            "exitCode": q.exit_code,
            "failed": failed,
            "check": check,
            "output": output,
            "durationMs": duration_ms,
            "declined": false,
            "terminal": terminal,
        });
        if uncertain {
            detail["uncertain"] = json!(true);
        }

        let before = rows::current_seq(self.db()).map_err(internal)?;
        let stored = self
            .transact(|c| {
                let ws = rows::ensure_workspace(c, &found.root)?;
                rows::ensure_tree(
                    c,
                    &ws.id,
                    &found.tree,
                    found.gitdir.as_deref(),
                    branch.as_deref(),
                )?;
                if matches_agent_command(c, &ws.id, &found.tree, &command, at)?
                    || is_stored(c, &ws.id, &terminal, &command, at)?
                {
                    return Ok(0);
                }
                let mut ep = person_session(c, &ws.id, &found.tree, branch.as_deref(), at)?;
                if ep.tree != found.tree {
                    // The session goes over the trees of its workspace: what the command changed
                    // is looked for where it ran.
                    detail["tree"] = json!(found.tree);
                }
                let seq = next_seq(c)?;
                add_event(
                    c,
                    &NewEvent {
                        seq,
                        workspace: &ws.id,
                        episode: ep.id,
                        at,
                        actor: "person",
                        kind: "command",
                        summary: coded.text.clone(),
                        files: vec![],
                        detail,
                    },
                )?;
                ep.counts.commands += 1;
                if failed {
                    ep.counts.failures += 1;
                }
                if check {
                    ep.record_check(super::model::Check {
                        command: ingest::cut(command.trim(), 500),
                        exit_code: q.exit_code,
                        failed,
                        at,
                        event: seq,
                    });
                }
                ep.touch(at, "idle");
                save_ep(c, &mut ep)?;
                Ok(1)
            })
            .map_err(internal)?;

        // One run from here on, the one of its event.
        let waiting = self.typed.ended(&found.root, &terminal, q.started_at);
        if stored > 0 {
            // The scan of the command finds what the others left for it.
            self.queue_scans(before).map_err(internal)?;
        } else {
            self.pending.extend(waiting);
        }
        Ok(stored)
    }
}
