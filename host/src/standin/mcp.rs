//! A local stdio MCP server of a stand-in agent's configuration.
use super::{fill, templates as t};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver, TryRecvError},
    thread,
    time::{Duration, Instant},
};

pub(super) struct Mcp {
    child: Child,
    stdin: ChildStdin,
    answers: Receiver<Value>,
    next: i64,
    pub(super) tool_timeout: Duration,
}

impl Mcp {
    pub(super) fn start(server: &Value, cwd: &Path, claude: bool) -> Result<Self, String> {
        let command = server["command"]
            .as_str()
            .ok_or("No MCP command configured.")?;
        let mut command = Command::new(command);
        if let Some(args) = server["args"].as_array() {
            command.args(args.iter().filter_map(Value::as_str));
        }
        if let Some(env) = server["env"].as_object() {
            command.envs(
                env.iter()
                    .filter_map(|(key, value)| Some((key, value.as_str()?))),
            );
        }
        let mut child = command
            .current_dir(server["cwd"].as_str().map_or(cwd, Path::new))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdin = child.stdin.take().expect("piped MCP stdin");
        let stdout = child.stdout.take().expect("piped MCP stdout");
        let (send, answers) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Ok(value) = serde_json::from_str::<Value>(&line)
                    && send.send(value).is_err()
                {
                    break;
                }
            }
        });
        let mut mcp = Mcp {
            child,
            stdin,
            answers,
            next: 2,
            tool_timeout: Duration::from_secs(
                server["tool_timeout_sec"]
                    .as_u64()
                    .unwrap_or(if claude { 86_400 } else { 60 }),
            ),
        };
        let startup = Duration::from_secs(server["startup_timeout_sec"].as_u64().unwrap_or(10));
        if claude {
            mcp.send(t::M_DISCOVER)?;
            // Older MCP servers, including LEMON, reject discovery and Claude falls back
            // to initialize.
            let _ = mcp.answer(&json!("server-discover-probe-1"), startup);
            mcp.send(t::M_INITIALIZE)?;
        } else {
            mcp.send(
                &json!({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
                    "protocolVersion": "2025-11-25", "capabilities": {},
                    "clientInfo": {"name": "codex", "version": "0.177.4"}
                }})
                .to_string(),
            )?;
        }
        mcp.answer(&json!(0), startup)?;
        mcp.send(t::M_INITIALIZED)?;
        mcp.send(t::M_TOOLS_LIST)?;
        mcp.answer(&json!(1), startup)?;
        Ok(mcp)
    }

    fn send(&mut self, line: &str) -> Result<(), String> {
        writeln!(self.stdin, "{line}")
            .and_then(|()| self.stdin.flush())
            .map_err(|e| e.to_string())
    }

    fn result(message: Value) -> Result<Value, String> {
        if let Some(error) = message.get("error") {
            return Err(error["message"].as_str().unwrap_or("MCP error").to_owned());
        }
        message
            .get("result")
            .cloned()
            .ok_or("Missing MCP result.".to_owned())
    }

    /// The answer with `id`; notifications (progress) are skipped.
    fn answer(&mut self, id: &Value, limit: Duration) -> Result<Value, String> {
        let deadline = Instant::now() + limit;
        loop {
            let message = self
                .answers
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|e| e.to_string())?;
            if message.get("id") == Some(id) && message.get("method").is_none() {
                return Self::result(message);
            }
        }
    }

    /// Sends Claude Code's recorded `tools/call` shape, including its tool-use ID; `poll` has the
    /// answer, so that the stand-in reads its own input while the server waits.
    pub(super) fn claude_call(
        &mut self,
        name: &str,
        arguments: &Value,
        call: &str,
    ) -> Result<i64, String> {
        let id = self.next;
        self.next += 1;
        let line = fill(
            t::M_CALL,
            &[
                ("name", json!(name)),
                ("arguments", arguments.clone()),
                ("call", json!(call)),
                ("progress", json!(id)),
                ("id", json!(id)),
            ],
        );
        self.send(&line)?;
        Ok(id)
    }

    /// Start a Codex tool call, so the app-server can continue handling its own input while
    /// the MCP server waits (for example, for a person's answer to `ask_decision`).
    pub(super) fn call(&mut self, name: &str, arguments: &Value) -> Result<i64, String> {
        let id = self.next;
        self.next += 1;
        self.send(
            &json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {
                "name": name, "arguments": arguments, "_meta": {"progressToken": id}
            }})
            .to_string(),
        )?;
        Ok(id)
    }

    pub(super) fn poll(&mut self, id: i64) -> Option<Result<Value, String>> {
        loop {
            match self.answers.try_recv() {
                Ok(message) if message["id"] == id && message.get("method").is_none() => {
                    return Some(Self::result(message));
                }
                Ok(_) => {}
                Err(TryRecvError::Empty) => return None,
                Err(TryRecvError::Disconnected) => {
                    return Some(Err("MCP server ended.".to_owned()));
                }
            }
        }
    }

    pub(super) fn cancel(&mut self, id: i64) {
        let _ = self.send(&json!({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": id}}).to_string());
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
