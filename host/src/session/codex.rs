//! Codex driven through `codex app-server` over stdio JSON-RPC (docs/extension.md section 7.3):
//! the messages LEMON writes and the parser of what the server sends. The parser has no side
//! effects: it turns each message into facts for the journal and signals for `mod.rs`.
use super::fact::Fact;
use crate::{
    approval::rules,
    mcp::{self, server::Work},
    otlp,
    question::aside::{Asked, Reply, asked_in, replies_in},
};
use serde_json::Value;
use std::{collections::HashMap, fs, path::PathBuf};

/// An object written with its keys in the given order. Values are JSON text already.
pub fn ordered(pairs: &[(&str, String)]) -> String {
    let body: Vec<String> = pairs
        .iter()
        .map(|(k, v)| format!("{}:{v}", Value::String((*k).to_owned())))
        .collect();
    format!("{{{}}}", body.join(","))
}

/// A JSON string.
pub fn string(text: &str) -> String {
    Value::String(text.to_owned()).to_string()
}

/// A request of the client, as the recordings show it: `jsonrpc`, `id`, `method`, `params`.
pub fn request(id: i64, method: &str, params: &str) -> String {
    format!(
        r#"{{"jsonrpc":"2.0","id":{id},"method":{},"params":{params}}}"#,
        string(method)
    )
}

/// A notification of the client.
pub fn notification(method: &str) -> String {
    format!(r#"{{"jsonrpc":"2.0","method":{}}}"#, string(method))
}

/// Whether the answer to an approval also ends the turn (`Deny and stop`, section 8.3).
pub fn cancels(result: &str) -> bool {
    serde_json::from_str::<Value>(result)
        .is_ok_and(|answer| matches!(answer["decision"].as_str(), Some("cancel" | "abort")))
}

/// The answer to a server request.
pub fn response(id: &Value, result: &str) -> String {
    format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{result}}}"#)
}

/// An error answer to a server request.
pub fn error_response(id: &Value, code: i64, message: &str) -> String {
    format!(
        r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":{code},"message":{}}}}}"#,
        string(message)
    )
}

/// `account/read` (section 17.2): the account's auth mode tells subscription from API billing.
pub fn account_read(id: i64) -> String {
    request(
        id,
        "account/read",
        &ordered(&[("refreshToken", "false".to_owned())]),
    )
}

/// `initialize` (section 7.3).
pub fn initialize(id: i64, version: &str) -> String {
    let info = ordered(&[
        ("name", string("lemonade")),
        ("title", string("LEMON")),
        ("version", string(version)),
    ]);
    request(id, "initialize", &ordered(&[("clientInfo", info)]))
}

/// The `config` that adds LEMON's MCP server to a thread (section 7.3), and, while the OTLP
/// receiver listens and the person's own Codex config sets no `otel`, the `otel` exporter of
/// section 21.3 that sends the thread's telemetry to it.
pub fn lemon_config(bin: &str, root: &str, session: i64) -> String {
    lemon_config_in(bin, root, session, None)
}

/// `lemon_config` for a session that is `work` of the app (docs/desktop.md section 8.5).
pub fn lemon_config_in(bin: &str, root: &str, session: i64, work: Option<Work>) -> String {
    let server = mcp::server_args(root, session, work);
    config_of(bin, server, telemetry().as_ref())
}

/// `lemon_config` with the `otel` value given (`None`: none is added).
pub fn config_with(bin: &str, root: &str, session: i64, otel: Option<&Value>) -> String {
    config_of(bin, mcp::server_args(root, session, None), otel)
}

fn config_of(bin: &str, server: Vec<String>, otel: Option<&Value>) -> String {
    let lemon = ordered(&[
        ("command", string(bin)),
        ("args", Value::from(server).to_string()),
        ("tool_timeout_sec", "86400".to_owned()),
    ]);
    let mut pairs = vec![("mcp_servers", ordered(&[("lemonade", lemon)]))];
    if let Some(otel) = otel.and_then(|config| config.get("otel")) {
        pairs.push(("otel", otel.to_string()));
    }
    ordered(&pairs)
}

/// The `otel` config of section 21.3 for the receiver of this process, unless none listens or
/// the person's `$CODEX_HOME/config.toml` sets `otel` already.
fn telemetry() -> Option<Value> {
    otlp::status()?;
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
            Some(PathBuf::from(home).join(".codex"))
        })?;
    let person = fs::read_to_string(home.join("config.toml")).unwrap_or_default();
    otlp::codex_telemetry(&person)
}

/// `thread/start` (section 7.3).
pub fn thread_start(id: i64, cwd: &str, model: Option<&str>, config: &str) -> String {
    let mut pairs = vec![
        ("cwd", string(cwd)),
        ("approvalPolicy", string("untrusted")),
        ("sandbox", string("workspace-write")),
        ("approvalsReviewer", string("user")),
    ];
    if let Some(model) = model {
        pairs.push(("model", string(model)));
    }
    pairs.push(("config", config.to_owned()));
    request(id, "thread/start", &ordered(&pairs))
}

/// `thread/resume` (section 7.3), with the `config` a new thread gets: Codex keeps no MCP server of
/// an earlier process, so without it the resumed thread has none of LEMON's tools.
pub fn thread_resume(id: i64, thread: &str, cwd: &str, config: &str) -> String {
    let params = ordered(&[
        ("threadId", string(thread)),
        ("cwd", string(cwd)),
        ("approvalPolicy", string("untrusted")),
        ("sandbox", string("workspace-write")),
        ("approvalsReviewer", string("user")),
        ("excludeTurns", "true".to_owned()),
        ("config", config.to_owned()),
    ]);
    request(id, "thread/resume", &params)
}

fn input(text: &str) -> String {
    format!(
        "[{}]",
        ordered(&[("type", string("text")), ("text", string(text))])
    )
}

/// `turn/start` (section 7.3).
pub fn turn_start(
    id: i64,
    thread: &str,
    text: &str,
    effort: Option<&str>,
    model: Option<&str>,
) -> String {
    let mut pairs = vec![
        ("threadId", string(thread)),
        ("input", input(text)),
        ("summary", string("detailed")),
    ];
    if let Some(effort) = effort {
        pairs.push(("effort", string(effort)));
    }
    if let Some(model) = model {
        pairs.push(("model", string(model)));
    }
    request(id, "turn/start", &ordered(&pairs))
}

/// `turn/steer` (section 7.3).
pub fn turn_steer(id: i64, thread: &str, turn: &str, text: &str) -> String {
    let params = ordered(&[
        ("threadId", string(thread)),
        ("expectedTurnId", string(turn)),
        ("input", input(text)),
    ]);
    request(id, "turn/steer", &params)
}

/// `turn/interrupt` (section 7.3).
pub fn turn_interrupt(id: i64, thread: &str, turn: &str) -> String {
    let params = ordered(&[("threadId", string(thread)), ("turnId", string(turn))]);
    request(id, "turn/interrupt", &params)
}

/// The answer to an elicitation for a tool call of LEMON's own server (section 7.3).
pub const ACCEPT_SESSION: &str =
    r#"{"action":"accept","content":{},"_meta":{"persist":"session"}}"#;

/// The server and tool of an `mcpServer/elicitation/request` that asks before an MCP tool call
/// (`_meta.codex_approval_kind` `mcp_tool_call`, section 7.3); `None` for any other elicitation.
pub fn tool_call(params: &Value) -> Option<(String, String)> {
    let meta = params
        .get("_meta")
        .or_else(|| params.get("request").and_then(|r| r.get("_meta")))?;
    if meta.get("codex_approval_kind").and_then(Value::as_str) != Some("mcp_tool_call") {
        return None;
    }
    let server = ["serverName", "server_name", "server"]
        .iter()
        .find_map(|k| params.get(*k).and_then(Value::as_str))
        .unwrap_or("");
    let tool = meta.get("tool_name").and_then(Value::as_str).unwrap_or("");
    Some((server.to_owned(), tool.to_owned()))
}

/// Whether an elicitation asks before a tool call of LEMON's own server, which LEMON allows at
/// once (section 7.3).
pub fn lemon_tool_call(params: &Value) -> bool {
    tool_call(params).is_some_and(|(server, _)| server == "lemonade")
}

/// What a message means for the process state.
#[derive(Debug, Clone, PartialEq)]
pub enum Signal {
    /// The answer to one of LEMON's requests.
    Response {
        id: i64,
        result: Option<Value>,
        error: Option<Value>,
    },
    /// A request of the server, answered with `{ id, result }`.
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    TurnStarted {
        id: String,
    },
    TurnCompleted {
        id: String,
        status: String,
        /// What Codex said when an error ended the turn.
        error: Option<String>,
    },
    /// An item that runs (a command, a file change or an MCP call) started or completed.
    ItemStarted {
        id: String,
        kind: String,
    },
    ItemCompleted {
        id: String,
        kind: String,
    },
    /// `thread/status/changed`: whether the thread waits on an approval.
    Waiting(bool),
    /// `mcpServer/startupStatus/updated` of LEMON's server.
    LemonServer {
        status: String,
    },
    /// `serverRequest/resolved`.
    Resolved {
        request: Value,
    },
    Thinking,
    /// The agent writes a message: its item and the next piece.
    Writing {
        item: String,
        piece: String,
    },
    /// `error` or `warning`, for the host log.
    Problem {
        method: String,
        message: String,
    },
    /// The agent asked the person something and goes on working (docs/desktop.md section 7.4).
    Asked(Asked),
    /// The person's message is their answer to such questions; `text` is what it was sent as.
    Replied {
        id: String,
        text: String,
        replies: Vec<Reply>,
    },
    /// A notification this parser does not use, by its method (logged once per name).
    Unknown(String),
}

/// The parse of one message.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Parsed {
    pub facts: Vec<Fact>,
    pub signals: Vec<Signal>,
}

impl Parsed {
    /// Whether it is a question the agent does not wait for, or an answer to one: no words of either
    /// that a step could be made of.
    pub fn is_aside(&self) -> bool {
        let aside = |signal: &Signal| matches!(signal, Signal::Asked(_) | Signal::Replied { .. });
        self.signals.iter().any(aside)
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

fn number(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn tail(text: &str, count: usize) -> String {
    let total = text.chars().count();
    text.chars().skip(total.saturating_sub(count)).collect()
}

/// The command of an item, a request, a rollout item or a hook of Codex, as a person reads it
/// (section 7.3): without the shell Codex runs it in, whose quotes are undone. `command` is the
/// line or the argv of the whole. Without a shell this host knows, the one action Codex found in
/// it says it, else the line itself: an action alone can leave out a part of the line.
pub fn command_of(item: &Value) -> String {
    let argv: Option<Vec<String>> = item.get("command").and_then(Value::as_array).map(|words| {
        words
            .iter()
            .filter_map(|w| w.as_str().map(str::to_owned))
            .collect()
    });
    let line = text(item, "command").unwrap_or("");
    let inside = match &argv {
        Some(argv) => rules::argv_inside(argv),
        None => rules::line_inside(line),
    };
    let only_action = || {
        let actions = ["commandActions", "parsed_cmd"]
            .iter()
            .find_map(|key| item.get(*key)?.as_array())?;
        let [one] = actions.as_slice() else {
            return None;
        };
        text(one, "command")
            .or_else(|| text(one, "cmd"))
            .map(str::to_owned)
    };
    inside.or_else(only_action).unwrap_or_else(|| match &argv {
        Some(argv) => rules::display_argv(argv),
        None => line.trim().to_owned(),
    })
}

/// The text of a `userMessage` item.
fn user_text(item: &Value) -> String {
    item.get("content")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter(|p| text(p, "type") == Some("text"))
                .filter_map(|p| text(p, "text"))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

/// The tool Codex waits with, as an item of the stream and of a rollout names it (`kind`).
const WAIT: &str = "clock.sleep";

/// How long a tool's call asked to wait, in milliseconds; `None` for a tool that is no wait. Codex
/// has one tool for it with three names: the hook calls it `clocksleep`, the item `clock.sleep`,
/// and the `function_call` of the rollout, which its item repeats, `sleep` in the namespace `clock`.
pub fn wait_asked(name: &str, input: &Value) -> Option<i64> {
    let ms = input.get("duration_ms")?.as_i64()?;
    (name == WAIT || name == "clocksleep").then_some(ms)
}

/// Whether a thread is a sub-agent's, by the daemon's record of it or by the first line of its
/// rollout: it names the thread that started it, or a source that is an object with that thread.
pub fn is_subagent(thread: &Value) -> bool {
    let named = |key: &str| thread.get(key).is_some_and(|v| !v.is_null());
    let says = |key: &str| text(thread, key) == Some("subagent");
    thread.get("source").is_some_and(Value::is_object)
        || named("parentThreadId")
        || named("parent_thread_id")
        || says("threadSource")
        || says("thread_source")
}

/// The item types whose run a pause waits for (section 7.1).
pub fn runs(kind: &str) -> bool {
    matches!(kind, "commandExecution" | "fileChange" | "mcpToolCall")
}

/// The parser of one app-server stream.
#[derive(Debug, Default)]
pub struct Parser {
    /// In the host of a window the questions an agent asks while it goes on working, and their
    /// answers, are signals. Another host reads them as the messages they are written as.
    pub asides: bool,
    model: Option<String>,
    /// When the waits that run now began, by their call.
    waits: HashMap<String, i64>,
}

impl Parser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Parses one message that was valid JSON.
    pub fn message(&mut self, message: &Value) -> Parsed {
        let mut out = Parsed::default();
        let method = text(message, "method");
        let id = message.get("id");
        match (method, id) {
            (Some(method), Some(id)) => out.signals.push(Signal::Request {
                id: id.clone(),
                method: method.to_owned(),
                params: message.get("params").cloned().unwrap_or(Value::Null),
            }),
            (None, Some(id)) => out.signals.push(Signal::Response {
                id: id.as_i64().unwrap_or(-1),
                result: message.get("result").cloned(),
                error: message.get("error").cloned(),
            }),
            (Some(method), None) => {
                let params = message.get("params").unwrap_or(&Value::Null);
                self.notification(method, params, &mut out);
            }
            (None, None) => out.signals.push(Signal::Unknown(String::new())),
        }
        out
    }

    /// The model a thread reported (`thread/start` or `thread/resume` result).
    pub fn thread(&mut self, result: &Value) -> Option<Fact> {
        let thread = result.get("thread")?;
        let id = text(thread, "id")?.to_owned();
        let model = text(thread, "model")
            .or_else(|| text(result, "model"))
            .map(str::to_owned);
        self.model.clone_from(&model);
        Some(Fact::Started {
            agent_session: id,
            model,
        })
    }

    fn notification(&mut self, method: &str, params: &Value, out: &mut Parsed) {
        match method {
            "turn/started" => {
                let id = params
                    .get("turn")
                    .and_then(|t| text(t, "id"))
                    .unwrap_or("")
                    .to_owned();
                out.signals.push(Signal::TurnStarted { id });
            }
            "turn/completed" => {
                let turn = params.get("turn").unwrap_or(&Value::Null);
                out.signals.push(Signal::TurnCompleted {
                    id: text(turn, "id").unwrap_or("").to_owned(),
                    status: text(turn, "status").unwrap_or("").to_owned(),
                    error: turn
                        .get("error")
                        .and_then(|error| text(error, "message"))
                        .and_then(super::refusal::first_line),
                });
            }
            "thread/status/changed" => {
                let flags = params
                    .get("status")
                    .and_then(|s| s.get("activeFlags"))
                    .and_then(Value::as_array);
                let waiting = flags.is_some_and(|f| f.iter().any(|x| x == "waitingOnApproval"));
                out.signals.push(Signal::Waiting(waiting));
            }
            "item/started" | "item/completed" => {
                let item = params.get("item").unwrap_or(&Value::Null);
                let completed = method == "item/completed";
                let told = if completed {
                    "completedAtMs"
                } else {
                    "startedAtMs"
                };
                let at = params.get(told).and_then(Value::as_i64);
                self.item(item, completed, at, out);
            }
            "item/agentMessage/delta" => {
                if let Some(piece) = text(params, "delta") {
                    out.signals.push(Signal::Writing {
                        item: text(params, "itemId").unwrap_or("").to_owned(),
                        piece: piece.to_owned(),
                    });
                }
            }
            // The output of a command is no text of the agent.
            "item/commandExecution/outputDelta" => {}
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                out.signals.push(Signal::Thinking)
            }
            "thread/tokenUsage/updated" => {
                if let Some(last) = params.get("tokenUsage").and_then(|u| u.get("last")) {
                    out.facts.push(Fact::Usage {
                        input: number(last, "inputTokens"),
                        output: number(last, "outputTokens"),
                        cache_read: number(last, "cachedInputTokens"),
                        cache_write: number(last, "cacheWriteInputTokens"),
                        reasoning: number(last, "reasoningOutputTokens"),
                        cost_usd: None,
                        model: self.model.clone(),
                    });
                }
            }
            "model/rerouted" => {
                let to = text(params, "toModel")
                    .or_else(|| text(params, "model"))
                    .unwrap_or("")
                    .to_owned();
                if !to.is_empty() {
                    let from = text(params, "fromModel")
                        .map(str::to_owned)
                        .or_else(|| self.model.clone());
                    self.model = Some(to.clone());
                    out.facts.push(Fact::Model {
                        from,
                        to,
                        reason: text(params, "reason").map(str::to_owned),
                    });
                }
            }
            "serverRequest/resolved" => out.signals.push(Signal::Resolved {
                request: params.get("requestId").cloned().unwrap_or(Value::Null),
            }),
            "mcpServer/startupStatus/updated" => {
                if text(params, "name") == Some("lemonade") {
                    out.signals.push(Signal::LemonServer {
                        status: text(params, "status").unwrap_or("").to_owned(),
                    });
                }
            }
            "error" | "warning" => {
                let message = text(params, "message")
                    .map(str::to_owned)
                    .or_else(|| {
                        params
                            .get("error")
                            .and_then(|e| text(e, "message"))
                            .map(str::to_owned)
                    })
                    .unwrap_or_else(|| params.to_string());
                out.signals.push(Signal::Problem {
                    method: method.to_owned(),
                    message,
                });
            }
            other => out.signals.push(Signal::Unknown(other.to_owned())),
        }
    }

    /// `at` is when Codex says the item started or was completed.
    fn item(&mut self, item: &Value, completed: bool, at: Option<i64>, out: &mut Parsed) {
        let kind = text(item, "type").unwrap_or("").to_owned();
        let Some(id) = text(item, "id").map(str::to_owned) else {
            return;
        };
        if runs(&kind) {
            out.signals.push(if completed {
                Signal::ItemCompleted {
                    id: id.clone(),
                    kind: kind.clone(),
                }
            } else {
                Signal::ItemStarted {
                    id: id.clone(),
                    kind: kind.clone(),
                }
            });
        }
        let status = text(item, "status").unwrap_or("");
        if self.asides && completed {
            if kind == "agentMessage"
                && let Some(asked) = asked_in(item)
            {
                out.signals.push(Signal::Asked(asked));
                return;
            }
            if kind == "userMessage" {
                let text = user_text(item);
                if let Some(replies) = replies_in(&text) {
                    out.signals.push(Signal::Replied { id, text, replies });
                    return;
                }
            }
        }
        match (kind.as_str(), completed) {
            ("userMessage", true) => out.facts.push(Fact::Prompt {
                id: Some(id),
                text: user_text(item),
            }),
            ("agentMessage", true) => {
                let body = text(item, "text").unwrap_or("");
                if !body.trim().is_empty() {
                    let phase = match text(item, "phase") {
                        Some("final_answer") => Some("final"),
                        Some("commentary") => Some("commentary"),
                        _ => None,
                    };
                    out.facts.push(Fact::Message {
                        id: Some(id),
                        text: body.to_owned(),
                        phase,
                        subagent: None,
                    });
                }
            }
            ("reasoning", _) => out.signals.push(Signal::Thinking),
            ("commandExecution", false) => out.facts.push(Fact::Command {
                call: id,
                command: command_of(item),
                shell: None,
                subagent: None,
            }),
            ("commandExecution", true) => {
                let exit = item.get("exitCode").and_then(Value::as_i64);
                let declined = status == "declined";
                out.facts.push(Fact::CommandEnd {
                    call: id,
                    exit,
                    failed: declined || status == "failed" || exit.is_some_and(|c| c != 0),
                    output: tail(text(item, "aggregatedOutput").unwrap_or(""), 4000),
                    duration: item.get("durationMs").and_then(Value::as_i64),
                    declined,
                });
            }
            ("fileChange", true) => {
                let changes = item
                    .get("changes")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if status == "completed" {
                    for change in &changes {
                        if let Some(path) = text(change, "path") {
                            // An `update` found the file; the item has its diff, not its text.
                            if text(&change["kind"], "type") == Some("update") {
                                out.facts.push(Fact::EditBaseline {
                                    call: id.clone(),
                                    file: crate::journal::SpoolFile::unread(path.to_owned()),
                                });
                            }
                            out.facts.push(Fact::Edit {
                                call: id.clone(),
                                name: "fileChange".to_owned(),
                                path: path.to_owned(),
                                file: None,
                                subagent: None,
                            });
                        }
                    }
                } else {
                    let paths: Vec<&str> = changes.iter().filter_map(|c| text(c, "path")).collect();
                    out.facts.push(Fact::Tool {
                        call: id.clone(),
                        name: "fileChange".to_owned(),
                        input: serde_json::json!({ "paths": paths }),
                        subagent: None,
                    });
                    out.facts.push(Fact::ToolEnd {
                        call: id,
                        failed: true,
                        declined: status == "declined",
                    });
                }
            }
            ("mcpToolCall", _) if text(item, "server") == Some("lemonade") => {}
            ("mcpToolCall", false) => out.facts.push(Fact::Tool {
                call: id,
                name: format!(
                    "{}/{}",
                    text(item, "server").unwrap_or(""),
                    text(item, "tool").unwrap_or("")
                ),
                input: item.get("arguments").cloned().unwrap_or(Value::Null),
                subagent: None,
            }),
            ("mcpToolCall", true) | ("webSearch", true) => out.facts.push(Fact::ToolEnd {
                call: id,
                failed: matches!(status, "failed" | "error"),
                declined: status == "declined",
            }),
            ("webSearch", false) => out.facts.push(Fact::Tool {
                call: id,
                name: "webSearch".to_owned(),
                input: serde_json::json!({ "query": text(item, "query") }),
                subagent: None,
            }),
            ("extension", false) if text(item, "kind") == Some(WAIT) => {
                if let Some(at) = at {
                    self.waits.insert(id.clone(), at);
                }
                out.facts.push(Fact::Tool {
                    call: id,
                    name: WAIT.to_owned(),
                    input: serde_json::json!({ "duration_ms": item.get("durationMs") }),
                    subagent: None,
                });
            }
            ("extension", true) if text(item, "kind") == Some(WAIT) => {
                let began = self.waits.remove(&id);
                out.facts.push(Fact::ToolEnd {
                    call: id.clone(),
                    failed: matches!(status, "failed" | "error"),
                    declined: status == "declined",
                });
                if let (Some(began), Some(at)) = (began, at)
                    && at >= began
                {
                    out.facts.push(Fact::Waited {
                        call: id,
                        ms: at - began,
                    });
                }
            }
            ("collabAgentToolCall" | "subAgentActivity", _) => out.facts.push(Fact::Subagent {
                call: id.clone(),
                phase: if completed { "end" } else { "start" },
                agent: text(item, "agentId")
                    .or_else(|| text(item, "receiverThreadId"))
                    .unwrap_or(&id)
                    .to_owned(),
                description: text(item, "prompt")
                    .or_else(|| text(item, "description"))
                    .unwrap_or("")
                    .to_owned(),
                kind: text(item, "tool").map(str::to_owned),
                status: None,
            }),
            ("contextCompaction", true) => out.facts.push(Fact::Note {
                text: "Codex compacted the conversation's context.".to_owned(),
            }),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MAIN: &str = include_str!("../../tests/journal/fixtures/codex-app-server-0.177.4.jsonl");
    const PATCH: &str =
        include_str!("../../tests/journal/fixtures/codex-app-server-0.177.4-patch.jsonl");

    struct Replay {
        facts: Vec<Fact>,
        signals: Vec<Signal>,
        out: Vec<Value>,
    }

    fn replay(text: &str) -> Replay {
        let mut parser = Parser::new();
        let mut replay = Replay {
            facts: Vec::new(),
            signals: Vec::new(),
            out: Vec::new(),
        };
        let mut thread_request = None;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let v: Value = serde_json::from_str(line).unwrap();
            let Some(msg) = v.get("msg") else { continue };
            match v["dir"].as_str() {
                Some("out") => {
                    if msg["method"] == "thread/start" {
                        thread_request = msg["id"].as_i64();
                    }
                    replay.out.push(msg.clone());
                }
                Some("in") => {
                    let parsed = parser.message(msg);
                    for signal in &parsed.signals {
                        if let Signal::Response {
                            id,
                            result: Some(result),
                            ..
                        } = signal
                            && Some(*id) == thread_request
                        {
                            replay.facts.extend(parser.thread(result));
                        }
                    }
                    replay.facts.extend(parsed.facts);
                    replay.signals.extend(parsed.signals);
                }
                _ => {}
            }
        }
        replay
    }

    #[test]
    fn d3_the_recorded_app_server_sessions_become_the_expected_events() {
        let main = replay(MAIN);
        let thread = "01a284fe-31ab-7711-ab8f-4f8a44416362";
        assert_eq!(
            main.facts[0],
            Fact::Started {
                agent_session: thread.to_owned(),
                model: Some("gpt-6.3-astra".to_owned()),
            }
        );
        // Four command approvals; two accepted and two declined in the recording.
        let approvals: Vec<&Signal> = main
            .signals
            .iter()
            .filter(|s| matches!(s, Signal::Request { method, .. } if method == "item/commandExecution/requestApproval"))
            .collect();
        assert_eq!(approvals.len(), 4);
        let decisions: Vec<String> = main
            .out
            .iter()
            .filter(|m| m.get("result").is_some())
            .map(|m| m["result"]["decision"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(decisions, ["accept", "decline", "decline", "accept"]);
        // The steer names the running turn.
        let first_turn = main
            .signals
            .iter()
            .find_map(|s| match s {
                Signal::TurnStarted { id } => Some(id.clone()),
                _ => None,
            })
            .unwrap();
        let steer = main
            .out
            .iter()
            .find(|m| m["method"] == "turn/steer")
            .unwrap();
        assert_eq!(steer["params"]["expectedTurnId"], first_turn.as_str());
        // The prompts the server reports: the first turn's, the steer's and the second turn's.
        let prompts: Vec<&str> = main
            .facts
            .iter()
            .filter_map(|f| match f {
                Fact::Prompt { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(prompts.len(), 3);
        assert_eq!(prompts[1], "Also put a second line 'world' in notes.txt.");
        // Commands: started and completed with their exit codes; the declined ones say so.
        let ends: Vec<&Fact> = main
            .facts
            .iter()
            .filter(|f| matches!(f, Fact::CommandEnd { .. }))
            .collect();
        let declined = ends
            .iter()
            .filter(|f| matches!(f, Fact::CommandEnd { declined: true, .. }))
            .count();
        assert_eq!(declined, 2);
        assert!(ends.iter().any(|f| matches!(f, Fact::CommandEnd { call, exit: Some(0), failed: false, .. } if call == "exec-2109c65f-67a0-4b81-acdd-3cc0e011ba5b")));
        assert!(main.facts.iter().any(|f| matches!(f, Fact::Command { call, command, .. } if call == "exec-2109c65f-67a0-4b81-acdd-3cc0e011ba5b" && command == "printf 'hello\\nworld\\n' > notes.txt")));
        // The interrupt: the second turn completed as interrupted after turn/interrupt.
        let interrupt = main
            .out
            .iter()
            .find(|m| m["method"] == "turn/interrupt")
            .unwrap();
        let turn = interrupt["params"]["turnId"].as_str().unwrap();
        assert!(main.signals.contains(&Signal::TurnCompleted {
            id: turn.to_owned(),
            status: "interrupted".to_owned(),
            error: None,
        }));
        assert!(main.signals.contains(&Signal::TurnCompleted {
            id: first_turn.clone(),
            status: "completed".to_owned(),
            error: None,
        }));
        // The final answer of the first turn.
        assert!(main.facts.iter().any(|f| matches!(f, Fact::Message { phase: Some("final"), text, .. } if text.starts_with("I created `notes.txt`"))));
        // Token usage: one increment per update.
        let usage = main
            .facts
            .iter()
            .filter(|f| matches!(f, Fact::Usage { .. }))
            .count();
        let updates = MAIN.matches("thread/tokenUsage/updated").count();
        assert_eq!(usage, updates);
        assert!(main.facts.contains(&Fact::Usage {
            input: 14522,
            output: 1,
            cache_read: 0,
            cache_write: 0,
            reasoning: 0,
            cost_usd: None,
            model: Some("gpt-6.3-astra".to_owned()),
        }));
        // Waiting on approval shows in the thread status.
        assert!(main.signals.contains(&Signal::Waiting(true)));

        let patch = replay(PATCH);
        let edits: Vec<&Fact> = patch
            .facts
            .iter()
            .filter(|f| matches!(f, Fact::Edit { .. }))
            .collect();
        assert_eq!(
            edits,
            vec![&Fact::Edit {
                call: "exec-c0e69646-0ccd-4521-80fa-661a7d3969d6".to_owned(),
                name: "fileChange".to_owned(),
                path: "/work/repo/README.md".to_owned(),
                file: None,
                subagent: None,
            }]
        );
        assert!(patch.signals.iter().any(|s| matches!(s, Signal::Request { method, .. } if method == "item/fileChange/requestApproval")));
        assert!(patch.signals.contains(&Signal::ItemStarted {
            id: "exec-c0e69646-0ccd-4521-80fa-661a7d3969d6".to_owned(),
            kind: "fileChange".to_owned()
        }));
    }

    /// The command the timeline shows for a `commandExecution` item with this line and these actions.
    fn command_shown(line: Value, actions: Value) -> String {
        let parsed = Parser::new().message(&json!({"method": "item/started", "params": {
            "threadId": "t", "turnId": "u",
            "item": {"type": "commandExecution", "id": "i", "status": "inProgress",
                "command": line, "commandActions": actions}}}));
        match parsed.facts.as_slice() {
            [Fact::Command { command, .. }] => command.clone(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_command_reads_without_the_shell_codex_runs_it_in() {
        let none = || json!([]);
        // The line of the rehearsal: two actions, and neither is the whole command.
        assert_eq!(
            command_shown(
                json!(r#"/usr/bin/zsh -lc "sed -n '1,40p' src/report.js && cat package.json""#),
                json!([
                    {"type": "read", "command": "sed -n '1,40p' src/report.js", "name": "report.js"},
                    {"type": "read", "command": "cat package.json", "name": "package.json"}
                ]),
            ),
            "sed -n '1,40p' src/report.js && cat package.json"
        );
        let chain = "npm test && npm run lint";
        for line in [
            format!("/usr/bin/zsh -lc '{chain}'"),
            format!("/bin/bash -c '{chain}'"),
            format!("sh -lc \"{chain}\""),
            format!(
                "'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -Command '{chain}'"
            ),
            format!("'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -NoProfile -Command '{chain}'"),
            format!("cmd.exe /c '{chain}'"),
            // A shell the agent itself put into the shell of Codex.
            format!("/usr/bin/zsh -lc \"bash -lc '{chain}'\""),
            // No wrapper at all.
            chain.to_owned(),
        ] {
            assert_eq!(command_shown(json!(line), none()), chain, "{line}");
        }
        assert!(crate::journal::is_check(chain));
        // Both kinds of quotes, a variable, a substitution and a backslash, as Codex quotes them.
        let script = r#"node -e "console.log('a b', \"$HOME\")" && echo `date` "$(pwd)""#;
        for line in [
            r#"/bin/zsh -lc "node -e \"console.log('a b', \\\"\$HOME\\\")\" && echo \`date\` \"\$(pwd)\"""#,
            r#"/bin/zsh -lc 'node -e "console.log('"'"'a b'"'"', \"$HOME\")" && echo `date` "$(pwd)"'"#,
        ] {
            assert_eq!(command_shown(json!(line), none()), script, "{line}");
        }
        // The words of an argv need no quotes undone.
        assert_eq!(
            command_shown(json!(["/bin/zsh", "-lc", script]), none()),
            script
        );
        // One action can leave out a part of the line; the line has all of it.
        assert_eq!(
            command_shown(
                json!("/bin/zsh -lc 'rg limit src | head -n 5'"),
                json!([{"type": "search", "command": "rg limit src"}]),
            ),
            "rg limit src | head -n 5"
        );
        // A program this host does not know as a shell: the one action says it, else the line.
        let nu = "nu -c 'ls src'";
        let action = json!([{"type": "listFiles", "command": "ls src"}]);
        assert_eq!(command_shown(json!(nu), action), "ls src");
        assert_eq!(command_shown(json!(nu), none()), nu);
        // A shell that runs a file, or has more to say, is the command itself.
        for line in [
            "bash build.sh",
            "bash -lc 'npm test' && ls",
            "bash -x -c 'npm test'",
        ] {
            assert_eq!(command_shown(json!(line), none()), line);
        }
    }

    #[test]
    fn the_requests_lemon_writes_have_the_recorded_shape() {
        // The recorded probe wrote `jsonrpc`, `id`, `method`, `params` in that order.
        let line = request(3, "turn/start", r#"{"threadId":"t"}"#);
        assert_eq!(
            line,
            r#"{"jsonrpc":"2.0","id":3,"method":"turn/start","params":{"threadId":"t"}}"#
        );
        let steer = turn_steer(
            4,
            "01a284fe-31ab-7711-ab8f-4f8a44416362",
            "01a284fe-31d6-7f61-968f-44117747a543",
            "Also put a second line 'world' in notes.txt.",
        );
        assert!(MAIN.contains(&steer));
        let interrupt = turn_interrupt(
            6,
            "01a284fe-31ab-7711-ab8f-4f8a44416362",
            "01a284fe-7310-7763-9849-235edcb166fa",
        );
        assert!(MAIN.contains(&interrupt));
        assert!(MAIN.contains(&notification("initialized")));
        assert!(MAIN.contains(&response(&Value::from(0), r#"{"decision":"accept"}"#)));
        let start = thread_start(2, "/work/repo", None, &lemon_config("/b", "/r", 5));
        let v: Value = serde_json::from_str(&start).unwrap();
        assert_eq!(v["params"]["approvalsReviewer"], "user");
        assert_eq!(
            v["params"]["config"]["mcp_servers"]["lemonade"]["tool_timeout_sec"],
            86400
        );
        assert_eq!(
            v["params"]["config"]["mcp_servers"]["lemonade"]["args"][4],
            "5"
        );
    }
}
