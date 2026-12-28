//! What a driven agent's stream reports, in the order it reports it (docs/extension.md sections
//! 7.2 and 7.3). The parsers of `claude.rs` and `codex.rs` turn lines into facts; the journal
//! stores them with the rules of section 3.3 (`journal/channels.rs`), so that a fact another
//! channel reported too is stored once.
use crate::{coderun::Interpreter, journal::SpoolFile};
use serde_json::Value;

/// One fact of a driven stream.
#[derive(Debug, Clone, PartialEq)]
pub enum Fact {
    /// The agent named its conversation and model (Claude Code `system/init`, Codex
    /// `thread/start` or `thread/resume`).
    Started {
        agent_session: String,
        model: Option<String>,
    },
    /// A user message the agent reports that LEMON may not have sent (a Codex `userMessage`
    /// item). The journal stores it as a prompt unless it is the text LEMON sent. `id` is the
    /// agent's item ID, where it has one, so that two readers of one item tell of one message.
    Prompt { id: Option<String>, text: String },
    /// The agent's reply. `id` is the agent's message or item ID, so that a reply is stored once.
    Message {
        id: Option<String>,
        text: String,
        phase: Option<&'static str>,
        /// The sub-agent that said it: its words are not the session's reply.
        subagent: Option<String>,
    },
    /// The turn's final answer (Claude Code `result`). It becomes the phase of the newest reply
    /// when that reply has the same text, else a reply of its own.
    Final { text: String },
    /// What the agent said last in a turn that ended while a sub-agent works in the background:
    /// the task goes on (docs/extension.md section 9.2). It becomes the phase of that reply.
    Interim { text: String },
    /// A shell command started; its end comes as `CommandEnd`.
    Command {
        call: String,
        command: String,
        /// The shell the agent wrote it for, where the agent names one.
        shell: Option<Interpreter>,
        subagent: Option<String>,
    },
    /// How a command ended. Fields the journal already has are kept (section 3.3).
    CommandEnd {
        call: String,
        exit: Option<i64>,
        failed: bool,
        output: String,
        duration: Option<i64>,
        declined: bool,
    },
    /// A read or a search.
    Read {
        call: String,
        name: String,
        path: Option<String>,
        pattern: Option<String>,
        subagent: Option<String>,
    },
    /// A file an edit tool changed, read from disk when the tool's result arrived. `path` is
    /// absolute; `file` is the capture (`None` when nothing could be read).
    Edit {
        call: String,
        name: String,
        path: String,
        file: Option<SpoolFile>,
        subagent: Option<String>,
    },
    /// The original file text that a successful Claude Code edit returned. This precedes
    /// its Edit fact in the same batch, so the journal can use it as the edit's baseline. Without a
    /// text but with a size (`SpoolFile::unread`), the agent only said that the file was there.
    EditBaseline { call: String, file: SpoolFile },
    /// Any other tool, stored when it is called.
    Tool {
        call: String,
        name: String,
        input: Value,
        subagent: Option<String>,
    },
    /// Who refused a call, as the agent names it (`user_reject` for the person, `config` for its
    /// own settings). It comes before the call's end; an agent that names no source emits none.
    Refused { call: String, source: String },
    /// How another tool ended.
    ToolEnd {
        call: String,
        failed: bool,
        declined: bool,
    },
    /// How long a call that waits really waited, once its end is told (`codex::wait_asked`).
    Waited { call: String, ms: i64 },
    /// The call was refused without the person: LEMON's own tool answered, since nobody did
    /// (section 8.6). Comes before the fact of the call's end.
    Unanswered { call: String },
    /// A subagent started or ended.
    Subagent {
        call: String,
        phase: &'static str,
        agent: String,
        description: String,
        kind: Option<String>,
        /// How it ended when it did not complete, in Claude Code's own word (`failed`, `killed`).
        status: Option<String>,
    },
    /// Claude Code started a turn itself, because background work ended (docs/extension.md section
    /// 9.2): the newest episode goes on, and nobody said anything.
    Continued,
    /// The model changed.
    Model {
        from: Option<String>,
        to: String,
        reason: Option<String>,
    },
    /// The usage of one model call (section 17).
    Usage {
        input: i64,
        output: i64,
        cache_read: i64,
        cache_write: i64,
        reasoning: i64,
        cost_usd: Option<f64>,
        model: Option<String>,
    },
    /// A note on the session, such as a context compaction.
    Note { text: String },
}

impl Fact {
    /// This fact as one of the sub-agent `agent` (section 7.3). Its calls, edits and words carry
    /// it, and its words are never the final reply; what only the session itself has, a prompt of
    /// the person and its model, is none of a sub-agent's.
    pub fn of_subagent(mut self, agent: &str) -> Option<Fact> {
        match &mut self {
            Fact::Message {
                phase, subagent, ..
            } => {
                *phase = Some("commentary");
                *subagent = Some(agent.to_owned());
            }
            Fact::Command { subagent, .. }
            | Fact::Read { subagent, .. }
            | Fact::Edit { subagent, .. }
            | Fact::Tool { subagent, .. } => *subagent = Some(agent.to_owned()),
            Fact::Prompt { .. }
            | Fact::Final { .. }
            | Fact::Interim { .. }
            | Fact::Continued
            | Fact::Model { .. }
            | Fact::Started { .. } => return None,
            _ => {}
        }
        Some(self)
    }

    /// The call ID a fact belongs to, when it has one.
    pub fn call(&self) -> Option<&str> {
        match self {
            Fact::Command { call, .. }
            | Fact::CommandEnd { call, .. }
            | Fact::Read { call, .. }
            | Fact::Edit { call, .. }
            | Fact::EditBaseline { call, .. }
            | Fact::Tool { call, .. }
            | Fact::Refused { call, .. }
            | Fact::ToolEnd { call, .. }
            | Fact::Waited { call, .. }
            | Fact::Unanswered { call }
            | Fact::Subagent { call, .. } => Some(call),
            _ => None,
        }
    }
}
