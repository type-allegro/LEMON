//! What a `session.*` command refuses and a person can meet (docs/extension.md sections 6.13 and
//! 22.1): each sentence has a code with a text in both languages. A request that only a program
//! can send wrong (an unknown param, a malformed change ID) stays with `fail`.
use super::driver::Tool;
use crate::{
    api::{ApiError, ErrorKind, fail, refuse},
    coded,
    coded::Coded,
};
use serde_json::json;
use std::path::Path;

/// A request that only a program can send wrong.
pub fn invalid(message: impl AsRef<str>) -> ApiError {
    fail(ErrorKind::Invalid, message)
}

fn no(said: Coded) -> ApiError {
    refuse(ErrorKind::Invalid, said)
}

/// The error a process ended with, as the answer of the command that waited for it.
pub fn ended_with(error: Coded) -> ApiError {
    no(error)
}

/// `LEMON_EXTERNAL_PROVIDERS=off` (section 2.3).
pub fn off() -> ApiError {
    refuse(
        ErrorKind::Unsupported,
        coded!("session.refused.off", json!({}), super::process::OFF),
    )
}

pub fn host_stopping() -> ApiError {
    refuse(
        ErrorKind::Unsupported,
        coded!(
            "session.refused.hostStopping",
            json!({}),
            "LEMON's background program is stopping."
        ),
    )
}

pub fn unknown() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "session.refused.unknown",
            json!({}),
            "This conversation is not in the records."
        ),
    )
}

pub fn not_installed(label: &str) -> ApiError {
    no(coded!(
        "session.refused.notInstalled",
        json!({ "tool": label }),
        format!("{label} is not installed on this computer, or not in PATH.")
    ))
}

pub fn signed_out(tool: Tool) -> ApiError {
    no(match tool {
        Tool::Claude => coded!(
            "session.refused.claudeSignedOut",
            json!({}),
            "Claude Code is not signed in. Run claude in a terminal and sign in, then start again."
        ),
        Tool::Codex => coded!(
            "session.refused.codexSignedOut",
            json!({}),
            "Codex is not signed in. Run codex login in a terminal, then start again."
        ),
    })
}

/// The login check ran out of its 15 s, or could not run.
pub fn no_login_answer(tool: Tool) -> ApiError {
    no(coded!(
        "session.refused.loginUnknown",
        json!({ "tool": tool.label() }),
        format!(
            "{} did not say whether it is signed in. Try again.",
            tool.label()
        )
    ))
}

pub fn limit() -> ApiError {
    const { assert!(super::MAX_RUNNING == 8) };
    no(coded!(
        "session.refused.limit",
        json!({}),
        "8 agents are running on this computer. Stop one first."
    ))
}

pub fn prompt_length() -> ApiError {
    no(coded!(
        "session.refused.prompt",
        json!({}),
        "The prompt must be 1 to 20000 characters."
    ))
}

pub fn message_length() -> ApiError {
    no(coded!(
        "session.refused.message",
        json!({}),
        "The message must be 1 to 20000 characters."
    ))
}

/// A folder that is no tree of the workspace.
pub fn other_folder(folder: &Path) -> ApiError {
    let folder = folder.display().to_string();
    no(coded!(
        "session.refused.folder",
        json!({ "folder": folder }),
        format!("The folder {folder} does not belong to this project.")
    ))
}

pub fn no_folder(folder: &Path) -> ApiError {
    let folder = folder.display().to_string();
    no(coded!(
        "session.refused.noFolder",
        json!({ "folder": folder }),
        format!("The folder {folder} is not there.")
    ))
}

pub fn model() -> ApiError {
    no(coded!(
        "session.refused.model",
        json!({}),
        "The model name is not valid."
    ))
}

pub fn effort() -> ApiError {
    no(coded!(
        "session.refused.effort",
        json!({}),
        "The effort is not valid."
    ))
}

/// A stop that came while the command waited ended the session.
pub fn stopped() -> ApiError {
    no(coded!(
        "session.refused.stopped",
        json!({}),
        "The agent was stopped before this was done."
    ))
}

pub fn stopping() -> ApiError {
    no(coded!(
        "session.refused.stopping",
        json!({}),
        "The agent is being stopped."
    ))
}

pub fn ended() -> ApiError {
    no(coded!(
        "session.refused.ended",
        json!({}),
        "The conversation has ended."
    ))
}

pub fn pausing() -> ApiError {
    no(coded!(
        "session.refused.pausing",
        json!({}),
        "The conversation is pausing. Send this when it is paused."
    ))
}

pub fn not_paused() -> ApiError {
    no(coded!(
        "session.refused.notPaused",
        json!({}),
        "The conversation is not paused."
    ))
}

pub fn no_turn() -> ApiError {
    no(coded!(
        "session.refused.noTurn",
        json!({}),
        "The agent is not at work now."
    ))
}

pub fn no_turn_here() -> ApiError {
    no(coded!(
        "session.refused.noTurnHere",
        json!({}),
        "The agent is not at work on this in LEMON now."
    ))
}

/// Its Run is over: its copy goes, and nobody would apply what the agent did there now.
pub fn work_over() -> ApiError {
    no(crate::coderun::ended())
}

pub fn not_ended() -> ApiError {
    no(coded!(
        "session.refused.notEnded",
        json!({}),
        "Only a conversation that has ended can be resumed."
    ))
}

pub fn codex_tui() -> ApiError {
    no(coded!(
        "session.refused.codexTui",
        json!({}),
        "This conversation runs in Codex itself, so send it a message instead of resuming it."
    ))
}

pub fn own_window() -> ApiError {
    no(coded!(
        "session.refused.ownWindow",
        json!({}),
        "Claude Code is at work in its own window. Send this when its reply has ended."
    ))
}

pub fn cursor() -> ApiError {
    no(coded!(
        "session.refused.cursor",
        json!({}),
        "Cursor takes messages in its own chat."
    ))
}

pub fn no_messages() -> ApiError {
    no(coded!(
        "session.refused.noMessages",
        json!({}),
        "This conversation takes no messages."
    ))
}

pub fn other_agent() -> ApiError {
    no(coded!(
        "session.refused.otherAgent",
        json!({}),
        "Only conversations with Claude Code and Codex can go on in LEMON."
    ))
}

pub fn no_agent_session() -> ApiError {
    no(coded!(
        "session.refused.noAgentSession",
        json!({}),
        "LEMON does not know the ID that this conversation has in the agent."
    ))
}

/// No hook of LEMON has run in the session, and nothing else would tell the agent (section 4.13).
/// `untrusted`: Codex has LEMON's hooks and waits for the person to trust them (section 19.4).
pub fn no_hooks(untrusted: bool) -> ApiError {
    no(if untrusted {
        coded!(
            "session.refused.hooksMissing",
            json!({}),
            "LEMON's hooks have not run in this conversation with Codex. Type /hooks in Codex and trust them."
        )
    } else {
        coded!(
            "session.refused.noHooks",
            json!({}),
            "LEMON's hooks have not run in this conversation."
        )
    })
}

pub fn control_file() -> ApiError {
    refuse(
        ErrorKind::Internal,
        coded!(
            "session.refused.controlFile",
            json!({}),
            "LEMON could not write the control file of this conversation."
        ),
    )
}

/// The message did not reach the agent: it stays in the timeline and says so.
pub fn undelivered(tool: Tool) -> ApiError {
    no(coded!(
        "session.refused.undelivered",
        json!({ "tool": tool.label() }),
        format!("{} did not take the message.", tool.label())
    ))
}

/// The agent answered the message with an error.
pub fn turned_down(tool: Tool, message: &str) -> ApiError {
    no(coded!(
        "session.refused.turnedDown",
        json!({ "tool": tool.label(), "message": message }),
        format!("{} did not take the message: {message}", tool.label())
    ))
}

/// The agent got the message and gave no answer: whether it took it is not known.
pub fn unanswered(tool: Tool) -> ApiError {
    no(coded!(
        "session.refused.unanswered",
        json!({ "tool": tool.label() }),
        format!(
            "{} did not confirm the message, so it may or may not have it.",
            tool.label()
        )
    ))
}

/// The Tools choice of a session that LEMON does not drive (section 7.4).
pub fn no_tools_choice() -> ApiError {
    no(coded!(
        "session.refused.noToolsChoice",
        json!({}),
        crate::approval::tools::NOT_DRIVEN
    ))
}

/// The refusal of an attached session (section 11.6): the transcript module says it in a sentence.
pub fn attached(message: String) -> ApiError {
    match message.as_str() {
        "LEMON is not connected to the Codex daemon." => no(coded!(
            "session.refused.noDaemon",
            json!({}),
            "LEMON is not connected to the Codex daemon."
        )),
        "This conversation is not connected to the Codex daemon." => no(coded!(
            "session.refused.notAttached",
            json!({}),
            "This conversation is not connected to the Codex daemon."
        )),
        "The agent is not at work now." => no_turn(),
        "The conversation is not paused." => not_paused(),
        _ => turned_down(Tool::Codex, &message),
    }
}

/// What the journal and the approvals refuse for this module, with its code.
pub fn said(error: ApiError) -> ApiError {
    match error.message.as_str() {
        "This conversation is not in the records." => unknown(),
        crate::approval::tools::NOT_DRIVEN => no_tools_choice(),
        _ => error,
    }
}

// ---------------------------------------------------------- how a process failed

/// The program could not be started.
pub fn spawn_error(tool: Tool) -> Coded {
    coded!(
        "session.error.spawn",
        json!({ "tool": tool.label() }),
        format!("LEMON could not start {}.", tool.label())
    )
}

pub fn protocol_error(tool: Tool, message: &str) -> Coded {
    coded!(
        "session.error.protocol",
        json!({ "tool": tool.label(), "message": message }),
        format!(
            "{} answered in a way LEMON does not understand: {message}",
            tool.label()
        )
    )
}

/// The process ended by itself with an error, and `line` is the last thing it wrote. One that a signal
/// ended has no code.
pub fn exited(tool: Tool, code: Option<i32>, line: &str) -> Coded {
    let label = tool.label();
    let whole = |text: String| format!("{text} {line}").trim().to_owned();
    match code {
        Some(code) => coded!(
            "session.error.exited",
            json!({ "tool": label, "code": code.to_string(), "line": line }),
            whole(format!("{label} exited with code {code}."))
        ),
        None => coded!(
            "session.error.killed",
            json!({ "tool": label, "line": line }),
            whole(format!("{label} ended unexpectedly."))
        ),
    }
}

/// The first line of an error, at most 300 characters.
pub fn first_line(said: &str) -> Option<String> {
    let line = said.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.chars().take(300).collect())
}

/// The code of `reported`.
pub const REPORTED: &str = "session.error.reported";

/// The agent reported an error and its process goes on: a notice in the header.
pub fn reported(tool: &str, message: &str) -> Coded {
    coded!(
        "session.error.reported",
        json!({ "tool": tool, "message": message }),
        format!("{tool} reported an error: {message}")
    )
}

/// The installed agent does not know what LEMON starts it with.
pub fn too_old(tool: Tool) -> Coded {
    coded!(
        "session.error.tooOld",
        json!({ "tool": tool.label() }),
        format!(
            "This version of {} is too old for LEMON. Update it, then start again.",
            tool.label()
        )
    )
}

/// Whether `text` (an agent's stderr) is the refusal of an option or a command it does not know.
pub fn says_too_old(text: &str) -> bool {
    [
        "unrecognized subcommand",
        "unexpected argument",
        "unknown option",
    ]
    .iter()
    .any(|words| text.contains(words))
}

/// Codex took the start but not the model or the effort chosen for it.
pub fn choice_error(
    tool: Tool,
    message: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Option<Coded> {
    let lower = message.to_lowercase();
    if let Some(effort) = effort
        && (lower.contains("effort") || lower.contains(&format!("`{}`", effort.to_lowercase())))
    {
        return Some(coded!(
            "session.error.effort",
            json!({ "tool": tool.label(), "effort": effort }),
            format!("{} does not know the effort {effort}.", tool.label())
        ));
    }
    if let Some(model) = model
        && lower.contains("model")
    {
        return Some(coded!(
            "session.error.model",
            json!({ "tool": tool.label(), "model": model }),
            format!("{} does not know the model {model}.", tool.label())
        ));
    }
    None
}
