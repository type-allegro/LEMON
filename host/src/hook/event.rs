//! What an agent hands its hook on standard input. The form is each agent's own; tests/app/payloads
//! holds what they really send.
use super::{
    skill,
    words::{self, Word},
};
use serde::Deserialize;
use serde_json::Value;

pub const CLAUDE: &str = "claude-code";
pub const CODEX: &str = "codex";
pub const CURSOR: &str = "cursor";

pub struct Event {
    /// When the hook began, in milliseconds. Cursor starts the next hook before the last one is
    /// over, so the host orders what it hears by this time (section 5.9).
    pub at: i64,
    pub agent: &'static str,
    name: String,
    /// The agent's own ID of the conversation.
    pub conversation: String,
    /// The document as it came.
    pub input: Vec<u8>,
}

/// What is read before the `stat` of the call file. Everything else is skipped unread.
#[derive(Deserialize)]
struct Head {
    hook_event_name: String,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    conversation_id: Option<String>,
}

/// What a hook does with an event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The person sent a prompt, which can be a call.
    Prompt,
    /// The agent asks for a permission.
    Request,
    /// Claude Code is about to use a tool.
    Tool,
    Start,
    End,
    /// Cursor only: an event for the engine, with its phase (docs/extension.md section 4.6).
    Report(&'static str),
    Other,
}

impl Event {
    pub fn read(agent: &'static str, input: Vec<u8>, at: i64) -> Option<Event> {
        let head: Head = serde_json::from_slice(&input).ok()?;
        let conversation = if agent == CURSOR {
            head.conversation_id.or(head.session_id)
        } else {
            head.session_id
        }?;
        Some(Event {
            at,
            agent,
            name: head.hook_event_name,
            conversation,
            input,
        })
    }

    pub fn kind(&self) -> Kind {
        match (self.agent, self.name.as_str()) {
            (CLAUDE, "UserPromptExpansion")
            | (CODEX, "UserPromptSubmit")
            | (CURSOR, "beforeSubmitPrompt") => Kind::Prompt,
            (CLAUDE | CODEX, "PermissionRequest")
            | (CURSOR, "beforeShellExecution" | "beforeMCPExecution") => Kind::Request,
            (CLAUDE, "PreToolUse") => Kind::Tool,
            (CLAUDE | CODEX, "SessionStart") | (CURSOR, "sessionStart") => Kind::Start,
            (CLAUDE | CODEX, "SessionEnd") | (CURSOR, "sessionEnd") => Kind::End,
            (CURSOR, "preToolUse") => Kind::Report("pre"),
            (
                CURSOR,
                "afterFileEdit" | "postToolUse" | "postToolUseFailure" | "afterAgentResponse"
                | "stop",
            ) => Kind::Report("post"),
            _ => Kind::Other,
        }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// The whole document.
    pub fn payload(&self) -> Option<Value> {
        serde_json::from_slice(&self.input).ok()
    }

    /// Whether the prompt calls LEMON (section 5.1). The word alone does only where the skill
    /// file is a text of the app: beside the extension's text it belongs to the extension.
    pub fn calls(&self) -> bool {
        let Some(payload) = self.payload() else {
            return false;
        };
        let word = match self.agent {
            CLAUDE if payload["command_name"] != words::NAME => return false,
            CLAUDE => words::first(payload["command_args"].as_str().unwrap_or("")),
            _ => {
                let prompt = payload["prompt"].as_str().unwrap_or("");
                words::typed(prompt, words::sign_of(self.agent))
            }
        };
        match word {
            Word::App => true,
            Word::Alone => skill::is_ours(self.agent),
            Word::Other => false,
        }
    }
}
