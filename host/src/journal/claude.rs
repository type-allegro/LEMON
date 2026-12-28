//! The Claude Code mapping of docs/extension.md section 4.2. A payload with `cursor_version` is
//! Cursor's agent running the same hooks: `cursor.rs` maps it.
use super::{
    channels,
    ingest::{self, Outcome, Run, Start, begin, filled, tail, text},
    rows::ep_by_session,
    spool::SpoolDoc,
};
use crate::{
    coderun::Interpreter,
    session::{Fact, background},
};
use anyhow::Result;
use rusqlite::Connection;
use serde_json::Value;
use std::path::PathBuf;

pub(super) use super::ingest::{line, summary};

pub(super) const EDIT_TOOLS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit"];
const COMMAND_TOOLS: &[&str] = &["Bash", "PowerShell"];
/// The tool that starts a sub-agent: `Agent`, and `Task` in the versions before.
pub(crate) const AGENT_TOOLS: &[&str] = &["Agent", "Task"];

pub(super) fn apply(c: &Connection, doc: &SpoolDoc) -> Result<usize> {
    let p = &doc.payload;
    if doc.source != "claude-code" {
        return Ok(0);
    }
    let Some(session) = text(p, "session_id").filter(|s| !s.is_empty()) else {
        return Ok(0);
    };
    let hook = ingest::hook_name(doc).to_owned();
    let existing = ep_by_session(c, "claude-code", session)?;
    let cwd = PathBuf::from(&doc.cwd);
    if hook == "PreToolUse" {
        ingest::risk_before(c, doc, existing.as_ref(), filled(p, "tool_use_id"))?;
        ingest::command_starts(c, doc, existing.as_ref(), filled(p, "tool_use_id"))?;
        let tool = text(p, "tool_name").unwrap_or("");
        if EDIT_TOOLS.contains(&tool) {
            return ingest::baseline(c, doc, &cwd, existing.as_ref());
        }
        // A sub-agent is told from its start; every other call once it is over.
        if !AGENT_TOOLS.contains(&tool) {
            return Ok(0);
        }
    }
    let known = matches!(
        hook.as_str(),
        "SessionStart"
            | "PreToolUse"
            | "UserPromptSubmit"
            | "PostToolUse"
            | "PostToolUseFailure"
            | "Stop"
            | "SessionEnd"
    );
    if !known {
        return Ok(0);
    }
    let mut run = begin(
        c,
        doc,
        Start {
            actor: "claude-code",
            session,
            cwd,
            existing,
            channel: None,
        },
    )?;
    channels::join(c, run.ep.id, ingest::NATIVE)?;
    run.call = filled(run.payload(), "tool_use_id").map(str::to_owned);
    match hook.as_str() {
        "SessionStart" => {
            let reason = text(run.payload(), "source").map(str::to_owned);
            run.session_start(reason)?;
        }
        "UserPromptSubmit" => {
            let body = text(run.payload(), "prompt").unwrap_or("").to_owned();
            if background::is_notification(&body) {
                super::channels::notified(&mut run, &body)?;
            } else {
                run.prompt_text(&body)?;
            }
        }
        "PreToolUse" | "PostToolUse" | "PostToolUseFailure" => {
            // A sub-agent's call: the session itself may wait for the person meanwhile.
            let agent = filled(run.payload(), "agent_id").map(str::to_owned);
            run.by_subagent = agent.is_some();
            let call = run.call.clone();
            match hook.as_str() {
                "PreToolUse" => subagent(&mut run, None)?,
                post => tool(&mut run, post == "PostToolUseFailure")?,
            }
            if let (Some(agent), Some(call)) = (agent, call) {
                channels::mark_call(c, run.ep.id, &call, &agent)?;
            }
        }
        "Stop" => {
            let body = text(run.payload(), "last_assistant_message")
                .filter(|m| !m.trim().is_empty())
                .or_else(|| text(run.payload(), "lemon_message"))
                .map(str::to_owned);
            let interim = background::at_stop(run.payload());
            run.stop(body.as_deref(), None, interim)?;
        }
        _ => {
            let reason = text(run.payload(), "reason").map(str::to_owned);
            run.session_end(reason)?;
        }
    }
    run.finish()
}

fn tool(run: &mut Run<'_>, failure: bool) -> Result<()> {
    let name = text(run.payload(), "tool_name").unwrap_or("").to_owned();
    let input = run
        .payload()
        .get("tool_input")
        .cloned()
        .unwrap_or(Value::Null);
    if COMMAND_TOOLS.contains(&name.as_str()) {
        command(run, &name, &input, failure)?;
    } else if AGENT_TOOLS.contains(&name.as_str()) && run.call.is_some() {
        subagent(run, Some(failure))?;
    } else if ["Read", "Glob", "Grep"].contains(&name.as_str()) {
        let raw = if name == "Read" {
            text(&input, "file_path")
        } else {
            text(&input, "path")
        };
        let (verb, pattern) = super::ingest::search(&name, &input);
        run.read(verb, raw, pattern, failure)?;
    } else if failure {
        let error = text(run.payload(), "error").unwrap_or("");
        let shown = format!("{name} failed: ");
        run.tool_event(&name, input, true, summary(&shown, error))?;
    } else if EDIT_TOOLS.contains(&name.as_str()) {
        run.edit_files(&name, &input, false)?;
    } else {
        run.used(&name, input)?;
    }
    run.running();
    Ok(())
}

/// The row that a sub-agent started, and once its call is over (`failed` says how) the one that it
/// ended: not by the result of one in the background, which comes at once (section 4.2). The result
/// names the agent.
fn subagent(run: &mut Run<'_>, failed: Option<bool>) -> Result<()> {
    let Some(call) = run.call.clone() else {
        return Ok(());
    };
    let payload = run.payload();
    let input = payload.get("tool_input").unwrap_or(&Value::Null);
    let description = text(input, "description").unwrap_or("").to_owned();
    let kind = filled(input, "subagent_type").map(str::to_owned);
    let result = payload.get("tool_response").unwrap_or(&Value::Null);
    let agent = filled(result, "agentId").unwrap_or(&call).to_owned();
    let launched = text(result, "status") == Some("async_launched");
    let state = run.by_subagent;
    for phase in ["start", "end"] {
        if phase == "start" || failed.is_some() && !launched {
            let fact = Fact::Subagent {
                call: call.clone(),
                phase,
                agent: agent.clone(),
                description: description.clone(),
                kind: kind.clone(),
                status: (phase == "end" && failed == Some(true)).then(|| "failed".to_owned()),
            };
            channels::apply_fact(run, &fact)?;
        }
    }
    run.by_subagent = state;
    Ok(())
}

/// Whether a command failed that ended with another code than 0 and is no error to Claude Code, because
/// its last program says something with that code: `grep` found nothing, `git diff` a difference. `None`
/// for every other command. What stands before that program can have ended the command as well
/// (`npm test && git diff --stat`), so it failed when its tests say so, and else nobody knows.
pub(crate) fn excused(command: &str, response: Option<&Value>, output: &str) -> Option<bool> {
    let meaning = text(response?, "returnCodeInterpretation")?;
    (!meaning.is_empty()).then(|| super::checks::says_failed(command, output))
}

/// The same for a result of the stream that may lack that answer: those of a sub-agent have none. `None`
/// where the last program of the command is none that Claude Code excuses.
pub(crate) fn may_be_excused(command: &str, output: &str) -> Option<bool> {
    let last = super::split_command(command, true).pop()?;
    let says = match last.text.split_whitespace().next()? {
        "grep" | "egrep" | "fgrep" | "rg" | "find" | "diff" | "test" | "[" => true,
        "git" => matches!(command_of_git(&last.text), Some("diff" | "grep")),
        _ => false,
    };
    says.then(|| super::checks::says_failed(command, output))
}

/// What git is asked to do, behind its own options: `diff` of `git -C "my app" --no-pager diff`.
pub(super) fn command_of_git(command: &str) -> Option<&str> {
    const WITH_A_VALUE: &[&str] = &["-C", "-c", "--git-dir", "--work-tree", "--namespace"];
    let mut rest = super::checks::word(command).trim_start();
    loop {
        let name = rest.split_whitespace().next()?;
        if !name.starts_with('-') {
            return Some(name);
        }
        rest = super::checks::word(rest).trim_start();
        if WITH_A_VALUE.contains(&name) {
            rest = super::checks::word(rest).trim_start();
        }
    }
}

fn command(run: &mut Run<'_>, tool: &str, input: &Value, failure: bool) -> Result<()> {
    let p = run.doc.payload.clone();
    let command = text(input, "command").unwrap_or("").to_owned();
    let duration = p
        .get("duration_ms")
        .and_then(Value::as_f64)
        .map(|d| d.max(0.0) as i64);
    let (exit, failed, output) = if failure {
        let error = text(&p, "error").unwrap_or("");
        let (first, rest) = error.split_once('\n').unwrap_or((error, ""));
        let code = first
            .trim()
            .strip_prefix("Exit code ")
            .and_then(|n| n.trim().parse::<i64>().ok());
        let output = if code.is_some() { rest } else { error };
        (code, true, tail(output, 4000))
    } else {
        let response = p.get("tool_response");
        let interrupted = response
            .and_then(|r| r.get("interrupted"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let explicit = response.and_then(|r| {
            ["exit_code", "exitCode", "code"]
                .iter()
                .find_map(|k| r.get(*k)?.as_i64())
        });
        let output = match response {
            Some(Value::String(body)) => body.clone(),
            Some(map) => {
                let out = text(map, "stdout").unwrap_or("");
                let err = text(map, "stderr").unwrap_or("");
                match (out.is_empty(), err.is_empty()) {
                    (false, false) => format!("{out}\n{err}"),
                    (true, _) => err.to_owned(),
                    _ => out.to_owned(),
                }
            }
            None => String::new(),
        };
        let output = tail(&output, 4000);
        let excused = excused(&command, response, &output).filter(|_| explicit.is_none());
        let (exit, failed) = if interrupted {
            (explicit, true)
        } else if explicit.is_none() && background::goes_on(response) {
            (None, false)
        } else if let Some(failed) = excused {
            (None, failed)
        } else {
            let code = explicit.unwrap_or(0);
            (Some(code), code != 0)
        };
        (exit, failed, output)
    };
    let failed = failed
        || p.get("is_interrupt")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    run.command_of(
        &command,
        Interpreter::of_tool(tool),
        Outcome {
            exit,
            failed,
            output,
            duration,
        },
        false,
    )
}
