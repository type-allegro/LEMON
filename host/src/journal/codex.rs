//! The Codex mapping of docs/extension.md section 5.5: what a spool document of
//! `--source codex` becomes.
use super::{
    ingest::{self, Outcome, Run, Start, begin, filled, joined_output, tail, text},
    rows::ep_by_session,
    spool::SpoolDoc,
};
use anyhow::Result;
use rusqlite::Connection;
use serde_json::Value;
use std::path::PathBuf;

/// The tool whose patch names the files it changes.
pub(super) const PATCH_TOOL: &str = "apply_patch";

pub(super) fn apply(c: &Connection, doc: &SpoolDoc) -> Result<usize> {
    let p = &doc.payload;
    let Some(session) = filled(p, "session_id") else {
        return Ok(0);
    };
    let hook = ingest::hook_name(doc).to_owned();
    let existing = ep_by_session(c, "codex", session)?;
    let cwd = PathBuf::from(&doc.cwd);
    if hook == "PreToolUse" {
        let mut stored = 0;
        // A message of the person that this hook delivered (section 4.13) starts an episode.
        if let Some(message) = filled(p, "lemon_delivered")
            && let Some(ep) = existing.clone()
        {
            let mut run = begin(
                c,
                doc,
                Start {
                    actor: "codex",
                    session,
                    cwd: cwd.clone(),
                    existing: Some(ep),
                    channel: None,
                },
            )?;
            super::control::delivered(c, run.ep.id, message, doc.at)?;
            run.prompt_via(message, Some("lemon"))?;
            if let Some(event) = run.last {
                super::control::delivered_prompt(c, event)?;
            }
            stored += run.finish()?;
        }
        let existing = ep_by_session(c, "codex", session)?;
        ingest::risk_before(c, doc, existing.as_ref(), filled(p, "tool_use_id"))?;
        ingest::command_starts(c, doc, existing.as_ref(), filled(p, "tool_use_id"))?;
        if text(p, "tool_name") != Some(PATCH_TOOL) {
            return Ok(stored);
        }
        return Ok(stored + ingest::baseline(c, doc, &cwd, existing.as_ref())?);
    }
    if !matches!(
        hook.as_str(),
        "SessionStart" | "UserPromptSubmit" | "PostToolUse" | "Stop" | "SessionEnd"
    ) {
        return Ok(0);
    }
    let mut run = begin(
        c,
        doc,
        Start {
            actor: "codex",
            session,
            cwd,
            existing,
            channel: None,
        },
    )?;
    super::channels::join(c, run.ep.id, ingest::NATIVE)?;
    run.call = filled(run.payload(), "tool_use_id").map(str::to_owned);
    match hook.as_str() {
        "SessionStart" => {
            let reason = text(run.payload(), "source").map(str::to_owned);
            run.session_start(reason)?;
        }
        "UserPromptSubmit" => {
            let body = text(run.payload(), "prompt").unwrap_or("").to_owned();
            run.prompt_text(&body)?;
        }
        "PostToolUse" => tool(&mut run)?,
        "Stop" => {
            let body = text(run.payload(), "last_assistant_message").map(str::to_owned);
            run.stop(body.as_deref(), None, false)?;
        }
        _ => {
            let reason = text(run.payload(), "reason").map(str::to_owned);
            run.session_end(reason)?;
        }
    }
    run.finish()
}

fn tool(run: &mut Run<'_>) -> Result<()> {
    let name = text(run.payload(), "tool_name").unwrap_or("").to_owned();
    let input = run
        .payload()
        .get("tool_input")
        .cloned()
        .unwrap_or(Value::Null);
    match name.as_str() {
        PATCH_TOOL => run.edit_files(&name, &input, true)?,
        "Bash" => command(run, &input)?,
        _ => run.used(&name, input)?,
    }
    run.running();
    Ok(())
}

/// The exit code of a `Bash` response: `exit_code`, `exitCode` or `metadata.exit_code` of an
/// object, or the number after a leading `Exit code: ` of a string.
fn exit_code(response: Option<&Value>) -> Option<i64> {
    match response? {
        Value::Object(map) => ["exit_code", "exitCode"]
            .iter()
            .find_map(|k| map.get(*k)?.as_i64())
            .or_else(|| map.get("metadata")?.get("exit_code")?.as_i64()),
        Value::String(body) => {
            let rest = body.trim_start().strip_prefix("Exit code: ")?;
            let end = rest
                .char_indices()
                .find(|&(i, ch)| !(ch.is_ascii_digit() || (i == 0 && ch == '-')))
                .map_or(rest.len(), |(i, _)| i);
            rest[..end].parse().ok()
        }
        _ => None,
    }
}

fn command(run: &mut Run<'_>, input: &Value) -> Result<()> {
    let command = crate::session::codex::command_of(input);
    let response = run.payload().get("tool_response");
    // The transcript's exit code, read by `record`, comes first (section 5.5).
    let recorded = run.payload().get("lemon_exit");
    let exit = recorded
        .and_then(|r| r.get("exitCode")?.as_i64())
        .or_else(|| exit_code(response));
    let output = match response {
        Some(Value::String(body)) => body.clone(),
        Some(map @ Value::Object(_)) => joined_output(map),
        _ => String::new(),
    };
    let duration = recorded
        .and_then(|r| r.get("durationMs")?.as_i64())
        .or_else(|| {
            run.payload()
                .get("duration_ms")
                .and_then(Value::as_f64)
                .map(|d| d.max(0.0) as i64)
        });
    run.command(
        &command,
        Outcome {
            exit,
            failed: exit.is_some_and(|code| code != 0),
            output: tail(&output, 4000),
            duration,
        },
    )
}
