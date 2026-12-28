//! Claude Code driven through `claude -p` with stream-json on stdin and stdout
//! (docs/extension.md section 7.2): the argv, the lines LEMON writes, and the parser of the lines
//! Claude Code prints. The parser has no side effects: it turns each line into facts for the
//! journal and signals for the process state of `mod.rs`.
use super::fact::Fact;
use crate::{
    coderun::Interpreter,
    journal::SpoolFile,
    mcp::{self, server::Work},
};
use serde_json::{Value, json};
use std::collections::HashMap;

/// The longest line Claude Code may print.
pub const MAX_LINE: usize = 16 * 1024 * 1024;

/// Those of an agent of work that was started in the app beside them (docs/desktop.md section 8.5).
const ALLOWED_IN_WORK: &str =
    ",mcp__lemonade__get_plan,mcp__lemonade__set_plan,mcp__lemonade__report_progress";
const ALLOWED_WITH_OTHERS: &str = ",mcp__lemonade__report_result";

/// LEMON's own MCP tools that a driven session may call without asking (section 7.2).
pub const ALLOWED_TOOLS: &str = "mcp__lemonade__report_step,mcp__lemonade__note_assumption,mcp__lemonade__ask_decision,mcp__lemonade__get_decisions,mcp__lemonade__get_code_flow,mcp__lemonade__why_line,mcp__lemonade__recent_changes,mcp__lemonade__impact_of";

const EDIT_TOOLS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit"];

/// What the argv of one Claude Code process needs.
pub struct Launch<'a> {
    /// The UUID LEMON chose for a new session, or the agent session to resume.
    pub agent_session: &'a str,
    pub resume: bool,
    /// The program the MCP server and the hooks run: `<root>/bin/lemonade-host`.
    pub bin: &'a str,
    pub root: &'a str,
    pub session: i64,
    /// What the session is in the app, `None` in a host without a window.
    pub work: Option<Work>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
}

/// The hooks of section 4.2 in exec form, for `--settings`.
pub fn hooks(bin: &str, root: &str) -> Value {
    let entry = |phase: &str| json!({"type":"command","command":bin,"args":["record","--root",root,"--source","claude-code","--phase",phase],"timeout":10});
    let plain = |phase: &str, asynchronous: bool| {
        let mut hook = entry(phase);
        if asynchronous {
            hook["async"] = Value::Bool(true);
        }
        json!([{"hooks":[hook]}])
    };
    let matched = |phase: &str, asynchronous: bool| {
        let mut hook = entry(phase);
        if asynchronous {
            hook["async"] = Value::Bool(true);
        }
        json!([{"matcher":"*","hooks":[hook]}])
    };
    json!({
        "SessionStart": plain("post", false),
        "UserPromptSubmit": plain("post", true),
        "PreToolUse": matched("pre", false),
        "PostToolUse": matched("post", true),
        "PostToolUseFailure": matched("post", true),
        "Stop": plain("post", true),
        "SessionEnd": plain("post", true),
    })
}

/// The argv after `claude` (section 7.2).
pub fn argv(launch: &Launch<'_>) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
    ]
    .iter()
    .map(|s| (*s).to_owned())
    .collect();
    if launch.resume {
        args.push("--resume".to_owned());
    } else {
        args.push("--session-id".to_owned());
    }
    args.push(launch.agent_session.to_owned());
    let server = mcp::server_args(launch.root, launch.session, launch.work);
    let mcp =
        json!({"mcpServers":{"lemonade":{"type":"stdio","command":launch.bin,"args":server}}});
    let mut allowed = ALLOWED_TOOLS.to_owned();
    if let Some(work) = launch.work {
        allowed.push_str(ALLOWED_IN_WORK);
        if work == Work::Several {
            allowed.push_str(ALLOWED_WITH_OTHERS);
        }
    }
    let settings = json!({ "hooks": hooks(launch.bin, launch.root) });
    for (flag, value) in [
        ("--permission-mode", "default".to_owned()),
        (
            "--permission-prompt-tool",
            "mcp__lemonade__request_approval".to_owned(),
        ),
        ("--mcp-config", mcp.to_string()),
        ("--allowedTools", allowed),
        ("--settings", settings.to_string()),
    ] {
        args.push(flag.to_owned());
        args.push(value);
    }
    if let Some(model) = launch.model {
        args.push("--model".to_owned());
        args.push(model.to_owned());
    }
    if let Some(effort) = launch.effort {
        args.push("--effort".to_owned());
        args.push(effort.to_owned());
    }
    args
}

/// One person message (section 7.2).
pub fn user_line(text: &str) -> String {
    format!(
        r#"{{"type":"user","message":{{"role":"user","content":{}}}}}"#,
        Value::String(text.to_owned())
    )
}

/// The interrupt control request (section 7.2).
pub fn interrupt_line(request: &str) -> String {
    format!(
        r#"{{"type":"control_request","request_id":{},"request":{{"subtype":"interrupt"}}}}"#,
        Value::String(request.to_owned())
    )
}

/// What a line means for the process state.
#[derive(Debug, Clone, PartialEq)]
pub enum Signal {
    /// `system/init`: the turn runs. `mcp` is the status of LEMON's MCP server.
    Init {
        session_id: String,
        model: Option<String>,
        billing: Option<String>,
        mcp: Option<String>,
    },
    /// A tool call started (a `tool_use` block).
    ToolUse { id: String },
    /// A tool call ended (its `tool_result`).
    ToolResult { id: String },
    /// `result`: the turn ended. `subtype` is `success` or `error_during_execution` (an
    /// interrupt) or another error. `error` is what Claude Code said when one ended the turn.
    Result {
        subtype: String,
        error: Option<String>,
    },
    /// The answer to a control request.
    ControlResponse { request_id: String },
    /// The agent is thinking.
    Thinking,
    /// The agent writes text: its next piece.
    Writing(String),
    /// The agent could not get an answer (an API error): what it says about it.
    Problem(String),
    /// A line of a type this parser does not know, by its type name (logged once per name).
    Unknown(String),
}

/// The parse of one line.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Parsed {
    pub facts: Vec<Fact>,
    pub signals: Vec<Signal>,
}

/// A tool call while it runs.
#[derive(Debug, Clone)]
struct Call {
    name: String,
    input: Value,
    subagent: Option<String>,
    /// The call that started that sub-agent.
    parent: Option<String>,
    /// The message that asked for it (its `id`), or null for one without an ID.
    message: Option<String>,
    /// Its turn ended before its result came.
    over: bool,
}

/// A command that has not begun: Claude Code runs the calls of a message one after the other, and
/// an edit before this one has no result yet (docs/extension.md section 3.3).
#[derive(Debug, Clone)]
struct Held {
    call: String,
    command: Fact,
    /// The calls of those edits.
    edits: Vec<String>,
}

/// The parser of one Claude Code stream.
#[derive(Debug, Default)]
pub struct Parser {
    calls: HashMap<String, Call>,
    /// The commands that wait for an edit of their message, in the order they were asked for.
    held: Vec<Held>,
    model: Option<String>,
    background: super::background::Background,
    /// Background work ended since the newest turn began.
    told: bool,
}

/// The tool that starts a sub-agent; `Task` before Claude Code 2.1.355.
const AGENT: &str = "Agent";

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

fn number(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

/// The text of a `tool_result` content: a string, or its text blocks joined.
fn result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(body)) => body.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|b| text(b, "text"))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn tail(text: &str, count: usize) -> String {
    let total = text.chars().count();
    text.chars().skip(total.saturating_sub(count)).collect()
}

/// The model Claude Code names on the assistant lines it writes itself.
const SYNTHETIC: &str = "<synthetic>";

/// Whether the result of a call says that it never ran because nobody allowed it. Claude Code gives
/// a call it stopped while its request waited these words and no decision; one it stopped while it
/// ran has the same words and a correction after them.
fn never_allowed(body: &str) -> bool {
    body.starts_with(
        "The user doesn't want to proceed with this tool use. The tool use was rejected",
    ) && !body.contains("this call was stopped while running")
}

/// Whether an `assistant` line reports an error of the API. The transcript and the stream spell
/// the mark differently.
fn is_error(line: &Value) -> bool {
    ["isApiErrorMessage", "is_api_error_message"]
        .iter()
        .any(|mark| line.get(mark) == Some(&Value::Bool(true)))
        || line.get("error").is_some_and(|error| !error.is_null())
}

/// Whether Claude Code wrote this `assistant` line itself: no words of the model, and no model of
/// the session.
pub fn own_words(line: &Value) -> bool {
    text(line, "type") == Some("assistant")
        && (is_error(line) || line.get("message").and_then(|m| text(m, "model")) == Some(SYNTHETIC))
}

fn commands(held: Vec<Held>) -> Vec<Fact> {
    held.into_iter().map(|held| held.command).collect()
}

fn blocks_text(message: &Value) -> String {
    let blocks = message.get("content").and_then(Value::as_array);
    let texts: Vec<&str> = blocks
        .into_iter()
        .flatten()
        .filter_map(|block| text(block, "text"))
        .collect();
    texts.join("\n")
}

/// What Claude Code says of the error that ended a turn. An interrupt ends it with `is_error` too, and
/// its `errors` are notes in brackets that Claude Code writes for itself.
fn error_of(line: &Value, subtype: &str) -> Option<String> {
    if line.get("is_error") != Some(&Value::Bool(true)) {
        return None;
    }
    let errors = line.get("errors").and_then(Value::as_array);
    let listed = errors
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .find(|said| !said.trim_start().starts_with('['));
    text(line, "result")
        .and_then(super::refusal::first_line)
        .or_else(|| listed.and_then(super::refusal::first_line))
        .or_else(|| (subtype != "error_during_execution").then(|| subtype.to_owned()))
}

fn problem(said: &str) -> Option<Signal> {
    super::refusal::first_line(said).map(Signal::Problem)
}

impl Parser {
    pub fn new() -> Self {
        Self::default()
    }

    /// The model of the session as the stream last named it.
    pub fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    /// Whether an edit of a turn that runs has no result yet: a command may be held for it.
    pub fn editing(&self) -> bool {
        self.calls
            .values()
            .any(|call| !call.over && EDIT_TOOLS.contains(&call.name.as_str()))
    }

    /// The turn ended: the commands that were still held for its edits, so that none is lost.
    /// Those of a background task go on waiting.
    pub fn turn_over(&mut self) -> Vec<Fact> {
        let ended = self
            .calls
            .keys()
            .filter(|id| self.of_turn(id))
            .cloned()
            .collect();
        self.end_calls(ended)
    }

    /// The stream has no more lines: every command that was still held.
    pub fn over(&mut self) -> Vec<Fact> {
        let ended = self.calls.keys().cloned().collect();
        self.end_calls(ended)
    }

    fn end_calls(&mut self, ended: Vec<String>) -> Vec<Fact> {
        let (over, held) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|held: &Held| ended.contains(&held.call));
        self.held = held;
        for id in ended {
            if let Some(call) = self.calls.get_mut(&id) {
                call.over = true;
            }
        }
        commands(over)
    }

    /// Whether a call ends with the turn. A call of a subagent whose own call has a result is one
    /// of a background task, which goes on after the turn (section 8.6).
    fn of_turn(&self, id: &str) -> bool {
        let mut call = self.calls.get(id);
        for _ in 0..self.calls.len() {
            match call.map(|call| call.parent.as_deref()) {
                Some(Some(parent)) => call = self.calls.get(parent),
                Some(None) => return true,
                None => return false,
            }
        }
        true
    }

    /// An edit has its result: the commands that waited for it alone begin now.
    fn edit_ended(&mut self, id: &str, out: &mut Parsed) {
        for held in &mut self.held {
            held.edits.retain(|edit| edit != id);
        }
        let (free, held) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|held: &Held| held.edits.is_empty());
        self.held = held;
        out.facts.extend(commands(free));
    }

    /// Parses one line that was valid JSON.
    pub fn line(&mut self, line: &Value) -> Parsed {
        let mut out = Parsed::default();
        self.background.line(line);
        let kind = text(line, "type").unwrap_or("");
        match kind {
            "system" => self.system(line, &mut out),
            "stream_event" => {
                let event = line.get("event").unwrap_or(&Value::Null);
                // What a subagent writes is not what the session does.
                if text(event, "type") == Some("content_block_delta")
                    && text(line, "parent_tool_use_id").is_none()
                    && let Some(delta) = event.get("delta")
                    && text(delta, "type") == Some("text_delta")
                    && let Some(piece) = text(delta, "text")
                {
                    out.signals.push(Signal::Writing(piece.to_owned()));
                }
            }
            "assistant" => self.assistant(line, &mut out),
            "user" => self.user(line, &mut out),
            "result" => self.result(line, &mut out),
            "control_response" => {
                let id = line
                    .get("response")
                    .and_then(|r| text(r, "request_id"))
                    .unwrap_or("")
                    .to_owned();
                out.signals.push(Signal::ControlResponse { request_id: id });
            }
            other => out.signals.push(Signal::Unknown(other.to_owned())),
        }
        out
    }

    fn system(&mut self, line: &Value, out: &mut Parsed) {
        match text(line, "subtype").unwrap_or("") {
            "init" => {
                let model = text(line, "model").map(str::to_owned);
                let session_id = text(line, "session_id").unwrap_or("").to_owned();
                let mcp = line
                    .get("mcp_servers")
                    .and_then(Value::as_array)
                    .and_then(|list| list.iter().find(|s| text(s, "name") == Some("lemonade")))
                    .and_then(|s| text(s, "status"))
                    .map(str::to_owned);
                let billing = text(line, "apiKeySource").map(|source| {
                    if source == "none" {
                        "subscription".to_owned()
                    } else {
                        "api".to_owned()
                    }
                });
                if let Some(to) = &model
                    && self.model.as_ref().is_some_and(|m| m != to)
                {
                    out.facts.push(Fact::Model {
                        from: self.model.clone(),
                        to: to.clone(),
                        reason: None,
                    });
                }
                if model.is_some() {
                    self.model.clone_from(&model);
                }
                // Background work ended before this turn: Claude Code starts it itself.
                if std::mem::take(&mut self.told) {
                    out.facts.push(Fact::Continued);
                }
                out.facts.push(Fact::Started {
                    agent_session: session_id.clone(),
                    model: model.clone(),
                });
                out.signals.push(Signal::Init {
                    session_id,
                    model,
                    billing,
                    mcp,
                });
            }
            "thinking_tokens" => out.signals.push(Signal::Thinking),
            // Which sub-agents work in the background (`background`).
            "background_tasks_changed" | "task_started" | "task_updated" | "task_progress" => {}
            "task_notification" => {
                out.facts.extend(self.background.reported(line));
                self.told = true;
            }
            "hook_started" | "hook_response" | "status" => {}
            other => out.signals.push(Signal::Unknown(format!("system/{other}"))),
        }
    }

    fn assistant(&mut self, line: &Value, out: &mut Parsed) {
        let message = line.get("message").unwrap_or(&Value::Null);
        if own_words(line) {
            // Claude Code's own line, no reply of the model. One about an error says what went
            // wrong; `No response requested.` after a resume says nothing.
            if is_error(line) {
                out.signals.extend(problem(&blocks_text(message)));
            }
            return;
        }
        let parent = text(line, "parent_tool_use_id");
        // The sub-agent's own ID where the line names it, else that of its call (section 4.2).
        let subagent = parent.map(|call| text(line, "agent_id").unwrap_or(call).to_owned());
        if let Some(model) = text(message, "model")
            && subagent.is_none()
        {
            if let Some(from) = &self.model
                && from != model
            {
                out.facts.push(Fact::Model {
                    from: Some(from.clone()),
                    to: model.to_owned(),
                    reason: None,
                });
            }
            self.model = Some(model.to_owned());
        }
        let id = text(message, "id").map(str::to_owned);
        let blocks = message
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for (index, block) in blocks.iter().enumerate() {
            match text(block, "type").unwrap_or("") {
                "text" => {
                    let body = text(block, "text").unwrap_or("");
                    if !body.trim().is_empty() {
                        // A message with several text blocks keeps one ID per block.
                        let id = id.as_ref().map(|id| {
                            if index == 0 {
                                id.clone()
                            } else {
                                format!("{id}#{index}")
                            }
                        });
                        out.facts.push(Fact::Message {
                            id,
                            text: body.to_owned(),
                            phase: Some("commentary"),
                            subagent: subagent.clone(),
                        });
                    }
                }
                "thinking" if subagent.is_none() => out.signals.push(Signal::Thinking),
                "tool_use" => {
                    self.tool_use(block, id.as_deref(), subagent.clone(), parent, out);
                }
                _ => {}
            }
        }
        if let Some(usage) = message.get("usage")
            && usage.is_object()
        {
            out.facts.push(Fact::Usage {
                input: number(usage, "input_tokens"),
                output: number(usage, "output_tokens"),
                cache_read: number(usage, "cache_read_input_tokens"),
                cache_write: number(usage, "cache_creation_input_tokens"),
                reasoning: 0,
                cost_usd: None,
                model: text(message, "model").map(str::to_owned),
            });
        }
    }

    fn tool_use(
        &mut self,
        block: &Value,
        message: Option<&str>,
        subagent: Option<String>,
        parent: Option<&str>,
        out: &mut Parsed,
    ) {
        let Some(id) = text(block, "id").map(str::to_owned) else {
            return;
        };
        let name = text(block, "name").unwrap_or("").to_owned();
        let input = block.get("input").cloned().unwrap_or(Value::Null);
        out.signals.push(Signal::ToolUse { id: id.clone() });
        let call = id.clone();
        match name.as_str() {
            "Bash" | "PowerShell" => {
                let command = Fact::Command {
                    call: call.clone(),
                    command: text(&input, "command").unwrap_or("").to_owned(),
                    shell: Interpreter::of_tool(&name),
                    subagent: subagent.clone(),
                };
                let edits: Vec<String> = self
                    .calls
                    .iter()
                    .filter(|(_, c)| message.is_some() && c.message.as_deref() == message)
                    .filter(|(_, c)| EDIT_TOOLS.contains(&c.name.as_str()))
                    .map(|(id, _)| id.clone())
                    .collect();
                // A line can come twice: after an error of the journal it is read again.
                self.held.retain(|held| held.call != call);
                if edits.is_empty() {
                    out.facts.push(command);
                } else {
                    self.held.push(Held {
                        call,
                        command,
                        edits,
                    });
                }
            }
            "Read" => out.facts.push(Fact::Read {
                call,
                name: name.clone(),
                path: text(&input, "file_path").map(str::to_owned),
                pattern: None,
                subagent: subagent.clone(),
            }),
            "Glob" | "Grep" => out.facts.push(Fact::Read {
                call,
                name: name.clone(),
                path: text(&input, "path").map(str::to_owned),
                pattern: text(&input, "pattern")
                    .filter(|p| !p.is_empty())
                    .or_else(|| text(&input, "glob"))
                    .map(str::to_owned),
                subagent: subagent.clone(),
            }),
            AGENT | "Task" => out.facts.push(Fact::Subagent {
                call,
                phase: "start",
                agent: id.clone(),
                description: text(&input, "description").unwrap_or("").to_owned(),
                kind: text(&input, "subagent_type").map(str::to_owned),
                status: None,
            }),
            _ if EDIT_TOOLS.contains(&name.as_str()) => {}
            _ if name.starts_with("mcp__lemonade__") => {}
            _ => out.facts.push(Fact::Tool {
                call,
                name: name.clone(),
                input: input.clone(),
                subagent: subagent.clone(),
            }),
        }
        self.calls.insert(
            id,
            Call {
                name,
                input,
                subagent,
                parent: parent.map(str::to_owned),
                message: message.map(str::to_owned),
                over: false,
            },
        );
    }

    fn user(&mut self, line: &Value, out: &mut Parsed) {
        let content = line
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let meta = line
            .get("tool_result_meta")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for block in &content {
            if text(block, "type") != Some("tool_result") {
                continue;
            }
            let Some(id) = text(block, "tool_use_id").map(str::to_owned) else {
                continue;
            };
            out.signals.push(Signal::ToolResult { id: id.clone() });
            let is_error = block.get("is_error").and_then(Value::as_bool) == Some(true);
            // The stream names the decision of each result in `tool_result_meta`; a transcript
            // line holds one result and names its decision as `permissionDecision`.
            let decision = meta
                .iter()
                .find(|m| text(m, "id") == Some(id.as_str()))
                .and_then(|m| m.get("permission_decision"))
                .or_else(|| line.get("permissionDecision"));
            let body = result_text(block.get("content"));
            let declined = is_error
                && (decision.and_then(|d| text(d, "decision")) == Some("reject")
                    || never_allowed(&body));
            let Some(call) = self.calls.remove(&id) else {
                continue;
            };
            // A command with a result of its own waits for nothing any more, whatever came of the
            // edits before it.
            if let Some(at) = self.held.iter().position(|held| held.call == id) {
                out.facts.push(self.held.remove(at).command);
            }
            if declined && let Some(source) = decision.and_then(|d| text(d, "source")) {
                out.facts.push(Fact::Refused {
                    call: id.clone(),
                    source: source.to_owned(),
                });
            }
            let unanswered = (declined && crate::mcp::server::not_answered(&body))
                .then(|| Fact::Unanswered { call: id.clone() });
            match call.name.as_str() {
                "Bash" | "PowerShell" => {
                    let result = line
                        .get("tool_use_result")
                        .or_else(|| line.get("toolUseResult"));
                    let (exit, output) = if !is_error && super::background::goes_on(result) {
                        (None, String::new())
                    } else if is_error {
                        let (first, rest) = body.split_once('\n').unwrap_or((&body, ""));
                        match first.trim().strip_prefix("Exit code ") {
                            Some(code) => (code.trim().parse::<i64>().ok(), rest.to_owned()),
                            None => (None, body.clone()),
                        }
                    } else {
                        (Some(0), body.clone())
                    };
                    let output = tail(&output, 4000);
                    let command = text(&call.input, "command").unwrap_or("");
                    let excused = match result {
                        None if call.subagent.is_some() => {
                            crate::journal::may_be_excused(command, &output)
                        }
                        _ => crate::journal::excused(command, result, &output),
                    };
                    let (exit, failed) = match excused {
                        Some(failed) if exit == Some(0) => (None, failed),
                        _ => (exit, is_error),
                    };
                    out.facts.extend(unanswered);
                    out.facts.push(Fact::CommandEnd {
                        call: id,
                        exit: if declined { None } else { exit },
                        failed,
                        output,
                        duration: None,
                        declined,
                    });
                }
                name if EDIT_TOOLS.contains(&name) => {
                    let ended = id.clone();
                    let path = text(&call.input, "file_path")
                        .or_else(|| text(&call.input, "notebook_path"))
                        .unwrap_or("")
                        .to_owned();
                    if is_error || path.is_empty() {
                        out.facts.push(Fact::Tool {
                            call: id.clone(),
                            name: call.name.clone(),
                            input: strip_edit_input(&call.input),
                            subagent: call.subagent.clone(),
                        });
                        out.facts.extend(unanswered);
                        out.facts.push(Fact::ToolEnd {
                            call: id,
                            failed: true,
                            declined,
                        });
                    } else {
                        // For Write updates and Edit, Claude Code returns the complete original
                        // file alongside its structured patch. The hook baseline can still be
                        // in the spool when the stream's result reaches the journal. An original
                        // text means the file existed, whatever `type` says: only a result
                        // without one (`null` for a real creation) leaves the file new.
                        let result = line
                            .get("tool_use_result")
                            .or_else(|| line.get("toolUseResult"));
                        if let Some(result) = result
                            && text(result, "filePath") == Some(path.as_str())
                            && let Some(original) = text(result, "originalFile")
                            && !original.contains('\0')
                        {
                            out.facts.push(Fact::EditBaseline {
                                call: id.clone(),
                                file: SpoolFile {
                                    path: path.clone(),
                                    text: Some(original.to_owned()),
                                    hash: None,
                                    size: Some(original.len() as u64),
                                },
                            });
                        } else if found_file(&call.name, &call.input, result) {
                            out.facts.push(Fact::EditBaseline {
                                call: id.clone(),
                                file: SpoolFile::unread(path.clone()),
                            });
                        }
                        out.facts.push(Fact::Edit {
                            call: id,
                            name: call.name.clone(),
                            path,
                            file: None,
                            subagent: call.subagent.clone(),
                        });
                    }
                    self.edit_ended(&ended, out);
                }
                AGENT | "Task" => {
                    let result = line
                        .get("tool_use_result")
                        .or_else(|| line.get("toolUseResult"));
                    let said = |key: &str| result.and_then(|result| text(result, key));
                    // One that works in the background only started: its notification is its end.
                    // Either result names the sub-agent.
                    let started = said("status") == Some("async_launched");
                    out.facts.push(Fact::Subagent {
                        call: id.clone(),
                        phase: if started { "start" } else { "end" },
                        agent: said("agentId").map_or(id, str::to_owned),
                        description: text(&call.input, "description").unwrap_or("").to_owned(),
                        kind: text(&call.input, "subagent_type").map(str::to_owned),
                        status: is_error.then(|| "failed".to_owned()),
                    });
                }
                name if name.starts_with("mcp__lemonade__") => {}
                _ => {
                    out.facts.extend(unanswered);
                    out.facts.push(Fact::ToolEnd {
                        call: id,
                        failed: is_error,
                        declined,
                    });
                }
            }
        }
    }

    fn result(&mut self, line: &Value, out: &mut Parsed) {
        let subtype = text(line, "subtype").unwrap_or("").to_owned();
        // Calls that never got a result (an interrupt) end here, before the turn's last words.
        let held = self.turn_over();
        out.facts.extend(held);
        self.calls.retain(|_, call| !call.over);
        let interim = self
            .background
            .at_result(text(line, "result").unwrap_or(""));
        if let Some(body) = text(line, "result")
            && !body.trim().is_empty()
        {
            // The result of a turn that failed is the error, not a reply.
            if line.get("is_error") == Some(&Value::Bool(true)) {
                out.signals.extend(problem(body));
            } else {
                let text = body.to_owned();
                out.facts.push(if interim {
                    Fact::Interim { text }
                } else {
                    Fact::Final { text }
                });
            }
        }
        let error = error_of(line, &subtype);
        out.signals.push(Signal::Result { subtype, error });
    }
}

/// Whether an edit without its original text says that the file was there: it replaced a text in it,
/// or its result is an `update`.
fn found_file(tool: &str, input: &Value, result: Option<&Value>) -> bool {
    let replaced = match tool {
        "NotebookEdit" | "MultiEdit" => true,
        "Edit" => text(input, "old_string").is_some_and(|old| !old.is_empty()),
        _ => false,
    };
    replaced || result.is_some_and(|r| text(r, "type") == Some("update"))
}

/// The input of an edit tool without the text it writes (the file carries it, section 4.1).
fn strip_edit_input(input: &Value) -> Value {
    let mut input = input.clone();
    if let Some(map) = input.as_object_mut() {
        for key in ["content", "old_string", "new_string", "edits", "new_source"] {
            map.remove(key);
        }
    }
    input
}

/// The cost and the token totals of a `result` line (section 17), for the session's usage.
pub fn result_cost(line: &Value) -> Option<f64> {
    line.get("total_cost_usd").and_then(Value::as_f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    const STREAM: &str =
        include_str!("../../tests/journal/fixtures/claude-code-2.1.349-stream-json.jsonl");
    const INTERRUPT: &str =
        include_str!("../../tests/journal/fixtures/claude-code-2.1.349-interrupt.jsonl");

    /// Each line of a recording: `(dir, msg)`.
    fn recording(text: &str) -> Vec<(String, Value)> {
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter_map(|v| {
                let dir = v["dir"].as_str()?.to_owned();
                Some((dir, v.get("msg")?.clone()))
            })
            .collect()
    }

    /// The parse of a whole recording, and what LEMON wrote with how it was delivered: a line
    /// written while a turn ran is a steer (section 7.2).
    fn replay(text: &str) -> (Vec<Fact>, Vec<Signal>, Vec<(String, &'static str)>) {
        let mut parser = Parser::new();
        let (mut facts, mut signals, mut sent) = (Vec::new(), Vec::new(), Vec::new());
        let mut running = false;
        for (dir, msg) in recording(text) {
            if dir == "out" {
                if msg["type"] == "user" {
                    let body = msg["message"]["content"].as_str().unwrap().to_owned();
                    sent.push((body, if running { "steer" } else { "lemon" }));
                    running = true;
                }
                continue;
            }
            if dir != "in" {
                continue;
            }
            let parsed = parser.line(&msg);
            for signal in &parsed.signals {
                if matches!(signal, Signal::Result { .. }) {
                    running = false;
                }
            }
            facts.extend(parsed.facts);
            signals.extend(parsed.signals);
        }
        (facts, signals, sent)
    }

    #[test]
    fn d1_the_recorded_stream_becomes_the_expected_events() {
        let (facts, signals, sent) = replay(STREAM);
        let session = "ba9fd997-3ce8-4ea8-9493-e4f842f47b4e";
        // The steer: the second line was written while the turn ran.
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0].1, "lemon");
        assert_eq!(
            sent[1],
            (
                "Also add a second line there to hello.txt.".to_owned(),
                "steer"
            )
        );
        let shown: Vec<Fact> = facts
            .iter()
            .filter(|f| !matches!(f, Fact::Usage { .. }))
            .cloned()
            .collect();
        let expected = vec![
            Fact::Started {
                agent_session: session.to_owned(),
                model: Some("claude-haiku-5-5".to_owned()),
            },
            Fact::Tool {
                call: "toolu_01W9BYeKZ8mfDYLc1wTtRpVG".to_owned(),
                name: "ToolSearch".to_owned(),
                input: json!({"query":"select:mcp__lemonade__report_step,TodoWrite"}),
                subagent: None,
            },
            Fact::ToolEnd {
                call: "toolu_01W9BYeKZ8mfDYLc1wTtRpVG".to_owned(),
                failed: false,
                declined: false,
            },
            Fact::Command {
                call: "toolu_012B9zosdAd8ACAf6JKfm51R".to_owned(),
                command: "printf 'hi\\nsecond line\\n' > hello.txt && cat hello.txt && touch denied.txt && ls -l hello.txt denied.txt".to_owned(),
                shell: Some(Interpreter::Bash),
                subagent: None,
            },
            Fact::Refused {
                call: "toolu_012B9zosdAd8ACAf6JKfm51R".to_owned(),
                source: "user_reject".to_owned(),
            },
            Fact::CommandEnd {
                call: "toolu_012B9zosdAd8ACAf6JKfm51R".to_owned(),
                exit: None,
                failed: true,
                output: "LEMON: the person declined this command.".to_owned(),
                duration: None,
                declined: true,
            },
            Fact::Message {
                id: Some("msg_011Ci7g3D2TMmTrBwXTKWKah".to_owned()),
                text: "The shell command was declined, so I won't retry it. I'll create hello.txt with the file tool instead.".to_owned(),
                phase: Some("commentary"),
                subagent: None,
            },
            Fact::Edit {
                call: "toolu_01GMieTqU1pq41tdMTvEp2iL".to_owned(),
                name: "Write".to_owned(),
                path: "/work/repo/hello.txt".to_owned(),
                file: None,
                subagent: None,
            },
            Fact::Message {
                id: Some("msg_011Ci7g3VKz9dTeAr8BUa8Jc".to_owned()),
                text: "I created hello.txt with \"hi\" and a second line (\"second line\", since you didn't specify the text), but I didn't create denied.txt because you declined the shell command. TodoWrite isn't available in this session, so I couldn't keep the 3-item todo list.".to_owned(),
                phase: Some("commentary"),
                subagent: None,
            },
            Fact::Final {
                text: "I created hello.txt with \"hi\" and a second line (\"second line\", since you didn't specify the text), but I didn't create denied.txt because you declined the shell command. TodoWrite isn't available in this session, so I couldn't keep the 3-item todo list.".to_owned(),
            },
        ];
        assert_eq!(shown, expected);
        // LEMON's own MCP calls record themselves: no event here.
        assert!(
            !facts.iter().any(
                |f| matches!(f, Fact::Tool { name, .. } if name.starts_with("mcp__lemonade__"))
            )
        );
        // Usage: one increment per assistant line; the recording has ten.
        let usage: Vec<&Fact> = facts
            .iter()
            .filter(|f| matches!(f, Fact::Usage { .. }))
            .collect();
        assert_eq!(usage.len(), 10);
        assert_eq!(
            usage[0],
            &Fact::Usage {
                input: 2,
                output: 2,
                cache_read: 13509,
                cache_write: 13058,
                reasoning: 0,
                cost_usd: None,
                model: Some("claude-haiku-5-5".to_owned()),
            }
        );
        assert!(signals.contains(&Signal::Init {
            session_id: session.to_owned(),
            model: Some("claude-haiku-5-5".to_owned()),
            billing: Some("subscription".to_owned()),
            mcp: Some("connected".to_owned()),
        }));
        assert_eq!(
            signals
                .iter()
                .filter(|s| matches!(s, Signal::Result { .. }))
                .count(),
            1
        );
        assert_eq!(
            signals.last(),
            Some(&Signal::Result {
                subtype: "success".to_owned(),
                error: None,
            })
        );
    }

    #[test]
    fn d2_an_interrupt_ends_the_turn_and_the_next_turn_continues() {
        let (facts, signals, sent) = replay(INTERRUPT);
        let call = "toolu_012Vrfv1RQZQ6gJfpED6TFUT";
        // The interrupted Bash call failed with the rejection text; it was not declined.
        let end = facts
            .iter()
            .find(|f| matches!(f, Fact::CommandEnd { call: c, .. } if c == call))
            .expect("the interrupted call ends");
        let Fact::CommandEnd {
            failed,
            declined,
            exit,
            output,
            ..
        } = end
        else {
            unreachable!()
        };
        assert!(*failed && !*declined && exit.is_none());
        assert!(output.starts_with("The user doesn't want to proceed with this tool use."));
        // The control response, then the turn's end as error_during_execution, then a new turn of
        // the same session that ends in success.
        let order: Vec<&Signal> = signals
            .iter()
            .filter(|s| {
                matches!(
                    s,
                    Signal::Init { .. } | Signal::Result { .. } | Signal::ControlResponse { .. }
                )
            })
            .collect();
        let session = "8ddc5ce4-ea4e-4de2-8cea-2a9bc10d1810";
        let init =
            |s: &Signal| matches!(s, Signal::Init { session_id, .. } if session_id == session);
        assert_eq!(order.len(), 5);
        assert!(init(order[0]));
        assert_eq!(
            order[1],
            &Signal::ControlResponse {
                request_id: "int-1".to_owned()
            }
        );
        assert_eq!(
            order[2],
            &Signal::Result {
                subtype: "error_during_execution".to_owned(),
                error: None,
            }
        );
        assert!(init(order[3]));
        assert_eq!(
            order[4],
            &Signal::Result {
                subtype: "success".to_owned(),
                error: None,
            }
        );
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[1].1, "lemon");
        assert!(
            signals
                .iter()
                .any(|s| matches!(s, Signal::Writing(piece) if !piece.is_empty()))
        );
        // The interrupted turn has no final message; the next one has.
        let finals: Vec<&Fact> = facts
            .iter()
            .filter(|f| matches!(f, Fact::Final { .. }))
            .collect();
        assert_eq!(finals.len(), 1);
    }

    /// A line of the message `id` that asks for one call, of the subagent of `parent` if any.
    fn asks(id: &str, parent: Option<&str>, call: &str, name: &str, input: Value) -> Value {
        json!({"type": "assistant", "parent_tool_use_id": parent, "message": {"id": id,
            "content": [{"type": "tool_use", "id": call, "name": name, "input": input}]}})
    }

    fn ends(call: &str, failed: bool) -> Value {
        json!({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": call, "content": "said", "is_error": failed}]}})
    }

    /// The calls and ends in the order the parser gives them, line by line.
    fn told(parser: &mut Parser, line: &Value) -> Vec<String> {
        names(&parser.line(line).facts)
    }

    fn names(facts: &[Fact]) -> Vec<String> {
        facts
            .iter()
            .filter_map(|fact| {
                let kind = match fact {
                    Fact::Command { .. } => "runs",
                    Fact::CommandEnd { .. } => "ran",
                    Fact::Edit { .. } => "edited",
                    Fact::ToolEnd { .. } => "failed",
                    Fact::Final { .. } => return Some("final".to_owned()),
                    _ => return None,
                };
                Some(format!("{kind} {}", fact.call().unwrap()))
            })
            .collect()
    }

    fn edit() -> Value {
        json!({"file_path": "/r/a.js", "old_string": "1", "new_string": "2"})
    }

    fn bash() -> Value {
        json!({"command": "npm test"})
    }

    #[test]
    fn a_command_begins_when_every_edit_before_it_in_its_message_has_a_result() {
        let mut p = Parser::new();
        assert_eq!(
            told(&mut p, &asks("m1", None, "b0", "Bash", bash())),
            ["runs b0"]
        );
        for line in [
            asks("m1", None, "e1", "Edit", edit()),
            asks("m1", None, "b1", "Bash", bash()),
            asks("m1", None, "e2", "Write", edit()),
            asks("m1", None, "b2", "Bash", bash()),
        ] {
            let parsed = p.line(&line);
            assert_eq!(names(&parsed.facts), [""; 0]);
            // The call was asked for all the same: a pause waits for it.
            assert!(matches!(parsed.signals[..], [Signal::ToolUse { .. }]));
        }
        assert!(p.editing());
        assert_eq!(told(&mut p, &ends("b0", false)), ["ran b0"]);
        // An edit that failed or was refused is over as well.
        assert_eq!(told(&mut p, &ends("e1", true)), ["failed e1", "runs b1"]);
        assert_eq!(told(&mut p, &ends("b1", false)), ["ran b1"]);
        assert_eq!(told(&mut p, &ends("e2", false)), ["edited e2", "runs b2"]);
        assert_eq!(told(&mut p, &ends("b2", false)), ["ran b2"]);
        assert!(!p.editing());
        // An edit of an earlier message holds nothing.
        p.line(&asks("m2", None, "e3", "Edit", edit()));
        assert_eq!(
            told(&mut p, &asks("m3", None, "b3", "Bash", bash())),
            ["runs b3"]
        );
    }

    #[test]
    fn one_line_can_hold_every_call_and_every_result() {
        let mut p = Parser::new();
        let used = |call: &str, name: &str, input: Value| json!({"type": "tool_use", "id": call, "name": name, "input": input});
        let line = json!({"type": "assistant", "message": {"id": "m1", "content": [
            used("e1", "Edit", edit()), used("e2", "Edit", edit()), used("b1", "Bash", bash())]}});
        assert_eq!(told(&mut p, &line), [""; 0]);
        let done =
            |call: &str| json!({"type": "tool_result", "tool_use_id": call, "content": "ok"});
        let line = json!({"type": "user", "message": {"role": "user", "content": [
            done("e1"), done("e2"), done("b1")]}});
        assert_eq!(
            told(&mut p, &line),
            ["edited e1", "edited e2", "runs b1", "ran b1"]
        );
    }

    #[test]
    fn a_held_command_is_never_lost_and_never_told_twice() {
        // Its own result comes first: the turn was interrupted at the edit.
        let mut p = Parser::new();
        p.line(&asks("m1", None, "e1", "Edit", edit()));
        p.line(&asks("m1", None, "b1", "Bash", bash()));
        assert_eq!(told(&mut p, &ends("b1", true)), ["runs b1", "ran b1"]);
        assert_eq!(told(&mut p, &ends("e1", true)), ["failed e1"]);
        // The turn ends without results.
        p.line(&asks("m2", None, "e2", "Edit", edit()));
        p.line(&asks("m2", None, "b2", "Bash", bash()));
        let result = json!({"type": "result", "subtype": "success", "result": "Stopped."});
        assert_eq!(told(&mut p, &result), ["runs b2", "final"]);
        assert_eq!(told(&mut p, &ends("e2", false)), [""; 0]);
        // The process ends. A line that is read again holds its command once.
        p.line(&asks("m3", None, "e3", "Edit", edit()));
        p.line(&asks("m3", None, "b3", "Bash", bash()));
        p.line(&asks("m3", None, "b3", "Bash", bash()));
        assert_eq!(names(&p.over()), ["runs b3"]);
        assert_eq!(names(&p.over()), [""; 0]);
        assert!(!p.editing());
    }

    #[test]
    fn a_background_task_holds_its_command_past_the_end_of_the_turn() {
        let mut p = Parser::new();
        let task = json!({"description": "Look", "subagent_type": "Explore"});
        for (call, message) in [("t1", "s1"), ("t2", "s2")] {
            p.line(&asks("m1", None, call, "Task", task.clone()));
            p.line(&asks(
                message,
                Some(call),
                &format!("e-{call}"),
                "Edit",
                edit(),
            ));
            p.line(&asks(
                message,
                Some(call),
                &format!("b-{call}"),
                "Bash",
                bash(),
            ));
        }
        // The first goes on in the background, the second stops with the turn.
        p.line(&ends("t1", false));
        let result = json!({"type": "result", "subtype": "error_during_execution"});
        assert_eq!(told(&mut p, &result), ["runs b-t2"]);
        assert_eq!(
            told(&mut p, &ends("e-t1", false)),
            ["edited e-t1", "runs b-t1"]
        );
        assert_eq!(told(&mut p, &ends("b-t1", false)), ["ran b-t1"]);
    }

    #[test]
    fn the_lines_lemon_writes_are_those_of_the_recordings() {
        let lines: Vec<String> = INTERRUPT
            .lines()
            .filter_map(|l| {
                let v: Value = serde_json::from_str(l).ok()?;
                (v["dir"] == "out").then(|| v["msg"].to_string())
            })
            .collect();
        // serde_json sorts keys, so compare as values and as LEMON's own text.
        let first: Value = serde_json::from_str(&user_line("x")).unwrap();
        assert_eq!(first["message"]["content"], "x");
        let interrupt = interrupt_line("int-1");
        assert_eq!(
            interrupt,
            r#"{"type":"control_request","request_id":"int-1","request":{"subtype":"interrupt"}}"#
        );
        let recorded = INTERRUPT
            .lines()
            .find(|l| l.contains("control_request"))
            .unwrap();
        assert!(recorded.contains(&interrupt));
        assert!(lines.len() >= 2);
        let raw = STREAM.lines().next().unwrap();
        let text = serde_json::from_str::<Value>(raw).unwrap()["msg"]["message"]["content"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(raw.contains(&user_line(&text)));
    }

    #[test]
    fn the_argv_is_that_of_section_7_2() {
        let launch = Launch {
            work: None,
            agent_session: "u-1",
            resume: false,
            bin: "/r/bin/lemonade-host",
            root: "/r",
            session: 7,
            model: Some("m"),
            effort: None,
        };
        let args = argv(&launch);
        assert_eq!(
            &args[..7],
            &[
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages"
            ]
        );
        assert_eq!(&args[7..9], &["--session-id", "u-1"]);
        let at = |flag: &str| args[args.iter().position(|a| a == flag).unwrap() + 1].clone();
        assert_eq!(at("--permission-mode"), "default");
        assert_eq!(
            at("--permission-prompt-tool"),
            "mcp__lemonade__request_approval"
        );
        let mcp: Value = serde_json::from_str(&at("--mcp-config")).unwrap();
        assert_eq!(
            mcp,
            json!({"mcpServers":{"lemonade":{"type":"stdio","command":"/r/bin/lemonade-host","args":["mcp","--root","/r","--session","7"]}}})
        );
        assert_eq!(at("--allowedTools"), ALLOWED_TOOLS);
        let settings: Value = serde_json::from_str(&at("--settings")).unwrap();
        assert_eq!(settings["hooks"]["PreToolUse"][0]["matcher"], "*");
        assert_eq!(at("--model"), "m");
        assert!(!args.contains(&"--strict-mcp-config".to_owned()));
        let resumed = argv(&Launch {
            resume: true,
            ..launch
        });
        assert_eq!(&resumed[7..9], &["--resume", "u-1"]);
        assert!(!resumed.contains(&"--session-id".to_owned()));
    }

    #[test]
    fn a_transcript_line_that_names_the_rejection_of_its_result_declines_the_call() {
        use serde_json::json;
        let mut parser = Parser::new();
        parser.line(
            &json!({"type": "assistant", "message": {"id": "msg_1", "role": "assistant",
            "content": [{"type": "tool_use", "id": "toolu_rm", "name": "Bash",
                         "input": {"command": "rm README.md"}}]}}),
        );
        let parsed = parser.line(
            &json!({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_rm", "is_error": true,
             "content": "The person declined this Bash in LEMON. Their reason: Keep the README."}]},
            "permissionDecision": {"decision": "reject", "source": "user_reject"}}),
        );
        assert!(
            parsed.facts.iter().any(|f| matches!(
                f,
                Fact::CommandEnd {
                    declined: true,
                    exit: None,
                    failed: true,
                    ..
                }
            )),
            "{:?}",
            parsed.facts
        );
    }

    /// The tests before the last program of a line can have ended it as well.
    #[test]
    fn a_line_that_ended_with_1_and_is_no_error_to_claude_code_tells_no_end() {
        use serde_json::json;
        let fail = "\u{2139} tests 2\n\u{2139} pass 1\n\u{2139} fail 1";
        for (command, output, broke) in [
            ("npm test && git diff --stat", fail, true),
            ("npm run lint && git diff --stat", "", false),
            ("grep -rn total src", "", false),
        ] {
            // The stream and the transcript name the answer in two ways.
            for answer in ["tool_use_result", "toolUseResult"] {
                let mut parser = Parser::new();
                parser.line(
                    &json!({"type": "assistant", "message": {"id": "msg_1", "role": "assistant",
                    "content": [{"type": "tool_use", "id": "toolu_a", "name": "Bash",
                                 "input": {"command": command}}]}}),
                );
                let parsed = parser.line(
                    &json!({"type": "user", "message": {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "toolu_a", "is_error": false,
                     "content": output}]},
                    answer: {"stdout": output, "stderr": "", "interrupted": false,
                             "returnCodeInterpretation": "Files differ"}}),
                );
                assert!(
                    matches!(&parsed.facts[..], [Fact::CommandEnd { exit: None, failed, output: kept, .. }]
                        if *failed == broke && kept == output),
                    "{command}: {:?}",
                    parsed.facts
                );
            }
        }
    }

    /// The stream has the answer of a sub-agent's tool as text only: its hook says the end of a line that
    /// can have ended with 1 and be no error.
    #[test]
    fn a_sub_agents_line_that_may_have_ended_with_1_tells_no_end() {
        use serde_json::json;
        let fail = "\u{2139} tests 2\n\u{2139} pass 1\n\u{2139} fail 1";
        for (command, output, end, broke) in [
            ("npm run lint && git diff --stat", "", None, false),
            ("npm test && git diff --stat", fail, None, true),
            ("cat a.txt | grep -c x", "0", None, false),
            (
                "npm run lint && git --no-pager diff --stat",
                "",
                None,
                false,
            ),
            (
                "npm run lint && git -C 'my app' -c a=b grep x",
                "",
                None,
                false,
            ),
            ("npm run lint && git -C diff log", "", Some(0), false),
            ("npm run lint", "", Some(0), false),
            ("git diff && npm run lint", "", Some(0), false),
        ] {
            let mut parser = Parser::new();
            parser.line(
                &json!({"type": "assistant", "parent_tool_use_id": "toolu_agent",
                "message": {"id": "msg_1", "role": "assistant",
                "content": [{"type": "tool_use", "id": "toolu_a", "name": "Bash",
                             "input": {"command": command}}]}}),
            );
            let parsed = parser.line(&json!({"type": "user", "parent_tool_use_id": "toolu_agent",
                "message": {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "toolu_a", "is_error": false,
                     "content": output}]}}));
            assert!(
                matches!(&parsed.facts[..], [Fact::CommandEnd { exit, failed, .. }]
                    if *exit == end && *failed == broke),
                "{command}: {:?}",
                parsed.facts
            );
        }
    }

    #[test]
    fn a_command_keeps_the_shell_of_the_tool_that_ran_it() {
        use serde_json::json;
        for (name, expected) in [
            ("Bash", Interpreter::Bash),
            ("PowerShell", Interpreter::PowerShell),
        ] {
            let parsed = Parser::new().line(
                &json!({"type": "assistant", "message": {"id": "msg_1", "role": "assistant",
                "content": [{"type": "tool_use", "id": "toolu_a", "name": name,
                             "input": {"command": "echo a"}}]}}),
            );
            assert!(
                matches!(&parsed.facts[..], [Fact::Command { shell, .. }] if *shell == Some(expected)),
                "{name}: {:?}",
                parsed.facts
            );
        }
    }

    /// `Stop this reply` while a request waits: the call's result has the words of a refusal and no
    /// decision, in the stream and in the transcript. A call stopped while it ran has a correction
    /// after the same words, and is a failed one.
    #[test]
    fn a_call_stopped_while_its_request_waited_was_never_allowed() {
        use serde_json::json;
        let words = "The user doesn't want to proceed with this tool use. The tool use was \
            rejected (eg. if it was a file edit, the new_string was NOT written to the file). \
            STOP what you are doing and wait for the user to tell you how to proceed.";
        let ran = format!(
            "{words} Correction to the text above: this call was stopped while running, not \
             refused before it ran."
        );
        let quoted = format!("Exit code 1\n{words}");
        let calls = [
            ("Bash", json!({"command": "npm test"})),
            ("Write", json!({"file_path": "/w/a.ts", "content": "a"})),
            ("WebFetch", json!({"url": "https://a.example"})),
        ];
        for (name, input) in &calls {
            for (said, is_error, expected) in [
                (words, true, true),
                (ran.as_str(), true, false),
                (quoted.as_str(), true, false),
                (words, false, false),
            ] {
                let mut parser = Parser::new();
                parser.line(
                    &json!({"type": "assistant", "message": {"id": "msg_1", "role": "assistant",
                    "content": [{"type": "tool_use", "id": "toolu_a", "name": name, "input": input}]}}),
                );
                let parsed = parser.line(
                    &json!({"type": "user", "message": {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "toolu_a", "is_error": is_error,
                     "content": said}]}}),
                );
                let declined = parsed.facts.iter().any(|f| {
                    matches!(
                        f,
                        Fact::CommandEnd { declined: true, .. }
                            | Fact::ToolEnd { declined: true, .. }
                    )
                });
                assert_eq!(declined, expected, "{name} {is_error}: {said}");
            }
        }
    }

    #[test]
    fn a_call_lemon_refused_for_want_of_an_answer_says_so_before_its_end() {
        use serde_json::json;
        let away = "LEMON is not running, so nobody can approve this. Open the LEMON app, or end this session.";
        for (name, input, text, unanswered) in [
            ("Bash", json!({"command": "echo a"}), away, true),
            (
                "Write",
                json!({"file_path": "/w/a.ts", "content": "a"}),
                away,
                true,
            ),
            ("WebFetch", json!({"url": "https://a.example"}), away, true),
            (
                "Bash",
                json!({"command": "echo a"}),
                "The session ended.",
                true,
            ),
            (
                "Bash",
                json!({"command": "echo a"}),
                "LEMON could not ask the person: x.",
                true,
            ),
            (
                "Bash",
                json!({"command": "echo a"}),
                "The person declined this Bash in LEMON. Their reason: LEMON is not running",
                false,
            ),
        ] {
            let mut parser = Parser::new();
            parser.line(
                &json!({"type": "assistant", "message": {"id": "msg_1", "role": "assistant",
                "content": [{"type": "tool_use", "id": "toolu_a", "name": name, "input": input}]}}),
            );
            let facts = parser
                .line(
                    &json!({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_a", "is_error": true, "content": text}]},
                "tool_result_meta": [{"id": "toolu_a", "permission_decision": {"decision": "reject"}}]}),
                )
                .facts;
            let said = facts
                .iter()
                .position(|f| matches!(f, Fact::Unanswered { call } if call == "toolu_a"));
            let end = facts.iter().position(|f| {
                matches!(
                    f,
                    Fact::CommandEnd { declined: true, .. } | Fact::ToolEnd { declined: true, .. }
                )
            });
            assert_eq!(said.is_some(), unanswered, "{name}: {text}");
            assert!(end.is_some() && said < end, "{name}: {facts:?}");
        }
    }

    /// The assistant line of a `Write` and the user line of its result as the stream gives them.
    fn write_result(kind: &str, original: Value) -> (Value, Value) {
        let call = "toolu_01Money";
        let path = "/work/src/money.js";
        let used = json!({"type":"assistant","session_id":"s","message":{"id":"msg_01",
            "role":"assistant","content":[{"type":"tool_use","id":call,"name":"Write",
            "input":{"file_path":path,"content":"new\n"}}]}});
        let result = json!({"type":"user","session_id":"s","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":call,"content":"ok"}]},
            "tool_use_result":{"type":kind,"filePath":path,"content":"new\n",
              "structuredPatch":[],"originalFile":original}});
        (used, result)
    }

    fn baselines(kind: &str, original: Value) -> Vec<Option<String>> {
        let (used, result) = write_result(kind, original);
        let mut parser = Parser::new();
        let mut facts = parser.line(&used).facts;
        facts.extend(parser.line(&result).facts);
        assert!(
            facts.iter().any(|f| matches!(f, Fact::Edit { .. })),
            "{facts:?}"
        );
        facts
            .into_iter()
            .filter_map(|f| match f {
                Fact::EditBaseline { file, .. } => Some(file.text),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn an_original_file_is_the_baseline_even_when_the_result_says_create() {
        // A stand-in answered "create" for a file that existed: its original text still is what
        // the file was before the edit.
        assert_eq!(
            baselines("create", json!("old\n")),
            [Some("old\n".to_owned())]
        );
        assert_eq!(
            baselines("update", json!("old\n")),
            [Some("old\n".to_owned())]
        );
        // A real creation has no original text, so the file stays new.
        assert!(baselines("create", Value::Null).is_empty());
    }

    /// What Claude Code writes itself under the model `<synthetic>` is no reply and no change of
    /// the model; an API error is said as an error.
    #[test]
    fn lines_claude_code_writes_itself_are_no_reply_of_the_agent() {
        let mut parser = Parser::new();
        parser.line(
            &json!({"type":"system","subtype":"init","session_id":"s","model":"claude-haiku-5-5"}),
        );
        let own = |text: &str, more: Value| {
            let mut line = json!({"type":"assistant","message":{"id":"m","model":"<synthetic>","role":"assistant","content":[{"type":"text","text":text}],"usage":{"input_tokens":0,"output_tokens":0}},"parent_tool_use_id":null,"session_id":"s"});
            for (key, value) in more.as_object().unwrap() {
                line[key] = value.clone();
            }
            line
        };
        assert_eq!(
            parser.line(&own("No response requested.", json!({}))),
            Parsed::default()
        );
        let said = "API Error: 529 Overloaded";
        for more in [
            json!({"isApiErrorMessage": true}),
            json!({"is_api_error_message": true}),
            json!({"error": "server_error"}),
        ] {
            let parsed = parser.line(&own(said, more));
            assert_eq!(parsed.facts, []);
            assert_eq!(parsed.signals, [Signal::Problem(said.to_owned())]);
        }
        assert_eq!(parser.model(), Some("claude-haiku-5-5"));
        // The result of that turn repeats the error.
        let parsed = parser
            .line(&json!({"type":"result","subtype":"success","is_error":true,"result":said}));
        assert_eq!(parsed.facts, []);
        let over = Signal::Result {
            subtype: "success".to_owned(),
            error: Some(said.to_owned()),
        };
        assert_eq!(parsed.signals, [Signal::Problem(said.to_owned()), over]);
        // Every other way to end with an error, and the end after an interrupt.
        for (line, error) in [
            (
                json!({"subtype": "error_max_turns"}),
                Some("error_max_turns"),
            ),
            (
                json!({"subtype": "error_during_execution", "errors": [said]}),
                Some(said),
            ),
            (
                json!({"subtype": "error_during_execution", "errors": ["[ede_diagnostic] x"]}),
                None,
            ),
            (json!({"subtype": "error_during_execution"}), None),
        ] {
            let subtype = line["subtype"].as_str().unwrap().to_owned();
            let mut result = json!({"type": "result", "is_error": true});
            for (key, value) in line.as_object().unwrap() {
                result[key] = value.clone();
            }
            let over = Signal::Result {
                subtype,
                error: error.map(str::to_owned),
            };
            assert_eq!(parser.line(&result).signals, [over]);
        }
        // A reply of the model is one as before.
        let parsed = parser.line(&json!({"type":"assistant","message":{"id":"n","model":"claude-haiku-5-5","content":[{"type":"text","text":"No response requested."}]}}));
        assert_eq!(parsed.facts.len(), 1);
    }
}
