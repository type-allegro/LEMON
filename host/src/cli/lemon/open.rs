//! `lemonade open`: a call without a hook (docs/desktop.md section 5.10).
use super::{
    Done, Fail,
    args::{Spec, parse},
    folder_of, out, root_of,
};
use lemonade_host::{
    app::callfile::{AGENTS, By, valid_conversation},
    hook::{Caller, agent_above, call, find_conversation, open_window},
};
use serde_json::{Value, json};
use std::time::Instant;

pub const SPEC: Spec = Spec {
    values: &["--root", "--session", "--agent", "--cwd", "--transcript"],
    repeated: &[],
    switches: &["--json"],
    words: 0,
};

pub const HELP: &str = "Usage: lemonade open [--session <id>] [options]

Opens the LEMON window. With --session it connects a conversation, as /lemon app does, and prints the
text for the agent.

  --session <id>       the agent's own ID of the conversation
  --agent <agent>      claude-code, codex or cursor (default: found by the conversation's file)
  --cwd <dir>          the folder of the conversation (default: the current folder)
  --transcript <file>  the conversation's file (default: found in the agent's folder)
  --json               print one line of JSON
  --root <dir>         the LEMON data folder

Example: lemonade open --session 01234567-89ab-cdef-0123-456789abcdef --agent codex";

pub fn run(args: &[String]) -> Done {
    let started = Instant::now();
    let given = parse(args, &SPEC).map_err(Fail::usage)?;
    let root = root_of(given.value("--root"))?;
    let json = given.has("--json");
    let Some(session) = given.value("--session") else {
        if ["--agent", "--cwd", "--transcript"]
            .iter()
            .any(|name| given.value(name).is_some())
        {
            return Err(Fail::usage("Give --session with the conversation."));
        }
        open_window(&root).map_err(|why| Fail::new(why.line(), 1))?;
        return print(json, true, None, "The LEMON window opens.");
    };
    if !valid_conversation(session) {
        return Err(Fail::usage(
            "Give --session as the agent's own ID of the conversation.",
        ));
    }
    let cwd = folder_of(given.value("--cwd"), false)?;
    let named = match given.value("--agent") {
        Some(name) => Some(
            AGENTS
                .into_iter()
                .find(|agent| *agent == name)
                .ok_or_else(|| Fail::usage("Give --agent as claude-code, codex or cursor."))?,
        ),
        None => None,
    };
    let transcript = given.value("--transcript").map(str::to_owned);
    let (agent, transcript) = match (named, transcript) {
        (Some(agent), Some(file)) => (agent, Some(file)),
        (named, file) => match (find_conversation(named, session, &cwd), named) {
            (Some((agent, found)), _) => (
                agent,
                file.or_else(|| Some(found.to_string_lossy().into_owned())),
            ),
            (None, Some(agent)) => (agent, None),
            (None, None) => {
                return Err(Fail::new(
                    "LEMON found no file of this conversation. Name its agent with --agent.",
                    1,
                ));
            }
        },
    };
    let called = call(
        &root,
        &Caller {
            agent,
            conversation: session,
            cwd: cwd.to_string_lossy().into_owned(),
            transcript,
            process: agent_above(agent),
            by: By::Command,
        },
        started,
    );
    print(json, called.window, called.project, &called.text)
}

fn print(json: bool, window: bool, project: Option<Value>, text: &str) -> Done {
    if json {
        out(&json!({ "window": window, "project": project, "text": text }).to_string())
    } else {
        out(text)
    }
}
