//! Who a call without a hook is for (docs/desktop.md section 5.10).
use super::event;
use crate::{
    app::callfile::AGENTS,
    journal::resolve,
    mcp::{link::Proc, process},
    transcript::{Env, find, now_ms},
};
use std::path::{Path, PathBuf};

/// The agent of a conversation and the file it keeps of it, looked for where each agent keeps
/// them. `agent` names the only one to look at.
pub fn find_conversation(
    agent: Option<&str>,
    conversation: &str,
    cwd: &Path,
) -> Option<(&'static str, PathBuf)> {
    let env = Env::current();
    let folder = resolve(cwd);
    AGENTS
        .into_iter()
        .filter(|known| agent.is_none_or(|agent| agent == *known))
        .find_map(|known| {
            let file = find(&env, known, conversation, cwd, &folder.root, now_ms())?;
            Some((known, file))
        })
}

/// The nearest process above this one that is the agent, by its name. `None` for a command that
/// a person runs in a terminal of their own.
pub fn agent_above(agent: &str) -> Option<Proc> {
    let name = if agent == event::CLAUDE {
        "claude"
    } else {
        agent
    };
    process::ancestors(process::own())
        .into_iter()
        .find(|above| {
            u32::try_from(above.pid)
                .ok()
                .and_then(process::info)
                .is_some_and(|(_, _, program)| program.to_lowercase().starts_with(name))
        })
}
