//! The stand-in agents of docs/extension.md section 7.9: their lines have the shapes of the
//! recordings in `host/tests/journal/fixtures/` (every key in the recorded order, values aside),
//! the recorded control and MCP messages byte for byte, and a denied approval skips its action.
//! Synthetic data only; the scenarios are in `host/tests/standin/scenarios/`.
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

mod proxy;

const BIN: &str = env!("CARGO_BIN_EXE_lemonade-host");
const FAKE_MCP: &str = "LEMON_FAKE_MCP_LOG";

fn fixture(name: &str) -> Vec<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/journal/fixtures")
        .join(name);
    fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect()
}

/// The `msg` of a recorded line as it was written.
fn msg(line: &str) -> String {
    let at = line.find("\"msg\":").unwrap() + 6;
    line[at..line.len() - 1].to_owned()
}

/// The first recorded message that contains every needle.
fn recorded(lines: &[String], needles: &[&str]) -> String {
    let line = lines
        .iter()
        .find(|l| needles.iter().all(|n| l.contains(n)))
        .unwrap_or_else(|| panic!("no recorded line with {needles:?}"));
    msg(line)
}

/// A JSON text with every scalar value replaced by `V`: the keys, their order and the nesting
/// stay.
fn skeleton(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'"' => {
                let start = i;
                i += 1;
                while b[i] != b'"' {
                    if b[i] == b'\\' {
                        i += 1;
                    }
                    i += 1;
                }
                i += 1;
                let mut j = i;
                while j < b.len() && b[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < b.len() && b[j] == b':' {
                    // A key that is a call ID (`wire_tool_inputs`) varies like a value.
                    if text[start..i].starts_with("\"toolu_") {
                        out.push_str("\"ID\"");
                    } else {
                        out.push_str(&text[start..i]);
                    }
                } else {
                    out.push('V');
                }
            }
            b'-' | b'0'..=b'9' => {
                while i < b.len() && matches!(b[i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
                {
                    i += 1;
                }
                out.push('V');
            }
            b't' if text[i..].starts_with("true") => {
                i += 4;
                out.push('V');
            }
            b'f' if text[i..].starts_with("false") => {
                i += 5;
                out.push('V');
            }
            b'n' if text[i..].starts_with("null") => {
                i += 4;
                out.push('V');
            }
            c => {
                out.push(c as char);
                i += 1;
            }
        }
    }
    out
}

fn same_shape(mine: &str, recorded: &str, what: &str) {
    assert_eq!(
        skeleton(mine),
        skeleton(recorded),
        "{what}\nmine:     {mine}\nrecorded: {recorded}"
    );
}

struct Agent {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    seen: Vec<String>,
    dir: tempfile::TempDir,
}

impl Agent {
    fn start(tool: &str, scenario: &str, args: &[&str], env: &[(&str, String)]) -> Agent {
        let dir = tempfile::Builder::new()
            .prefix("lemon-standin-")
            .tempdir()
            .unwrap();
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/standin/scenarios")
            .join(scenario);
        let mut command = Command::new(BIN);
        command
            .args(["stand-in-agent", "--tool", tool, "--script"])
            .arg(&script)
            .args(args)
            .current_dir(dir.path())
            .env("LEMON_STANDIN_LOG", dir.path().join("log.jsonl"))
            .env("HOME", dir.path())
            .env("CODEX_HOME", dir.path().join(".codex"))
            .env("CLAUDE_CONFIG_DIR", dir.path().join(".claude"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in env {
            command.env(key, value);
        }
        let mut child = command.spawn().unwrap();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (send, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        Agent {
            child,
            stdin,
            lines,
            seen: Vec::new(),
            dir,
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        fs::canonicalize(self.dir.path()).unwrap().join(name)
    }

    fn send(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
    }

    /// Reads lines until one matches; returns its text.
    fn until(&mut self, what: &str, matches: impl Fn(&Value) -> bool) -> String {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let line = self
                .lines
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("no {what}; saw:\n{}", self.seen.join("\n")));
            self.seen.push(line.clone());
            if serde_json::from_str::<Value>(&line).is_ok_and(|v| matches(&v)) {
                return line;
            }
        }
    }

    /// Closes stdin and waits for the exit code.
    fn close(mut self) -> i32 {
        self.stdin.take();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status.code().unwrap_or(-1);
            }
            assert!(
                Instant::now() < deadline,
                "the stand-in did not exit after stdin closed"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn user(text: &str) -> String {
    json!({"type": "user", "message": {"role": "user", "content": text}}).to_string()
}

fn kind(v: &Value, t: &str) -> bool {
    v["type"] == t
}

fn block(v: &Value) -> &str {
    v["message"]["content"][0]["type"].as_str().unwrap_or("")
}

/// The fake MCP server: this test binary run again with `LEMON_FAKE_MCP_LOG`. It logs every line
/// it reads and answers `request_approval` with a denial for Bash, else an allowance.
#[test]
fn fake_mcp_server() {
    let Some(log) = std::env::var_os(FAKE_MCP) else {
        return;
    };
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log)
            .unwrap();
        writeln!(file, "{line}").unwrap();
        let message: Value = serde_json::from_str(&line).unwrap();
        let Some(id) = message.get("id").cloned() else {
            continue;
        };
        let result = match message["method"].as_str().unwrap_or("") {
            "server/discover" => json!({"protocolVersion": "2026-07-28"}),
            "initialize" => {
                json!({"protocolVersion": "2025-11-25", "capabilities": {"tools": {}}, "serverInfo": {"name": "lemonade", "version": "0"}})
            }
            "tools/list" => {
                json!({"tools": [{"name": "request_approval"}, {"name": "report_step"}]})
            }
            "tools/call" => {
                let arguments = &message["params"]["arguments"];
                // The person has not answered: the agent waits.
                if arguments["input"]["command"] == "touch unanswered.txt" {
                    continue;
                }
                let text = if message["params"]["name"] == "request_approval" {
                    if arguments["tool_name"] == "Bash" {
                        json!({"behavior": "deny", "message": "LEMON: the person declined this command."}).to_string()
                    } else {
                        json!({"behavior": "allow", "updatedInput": arguments["input"]}).to_string()
                    }
                } else {
                    format!(
                        "Noted for LEMON: {}",
                        arguments["kind"].as_str().unwrap_or("")
                    )
                };
                json!({"content": [{"type": "text", "text": text}]})
            }
            _ => json!({}),
        };
        writeln!(
            out,
            "{}",
            json!({"jsonrpc": "2.0", "id": id, "result": result})
        )
        .unwrap();
        out.flush().unwrap();
    }
}

fn claude_args(mcp: &str) -> Vec<String> {
    vec![
        "-p".into(),
        "--input-format".into(),
        "stream-json".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--verbose".into(),
        "--session-id".into(),
        "ba9fd997-3ce8-4ea8-9493-e4f842f47b4e".into(),
        "--permission-prompt-tool".into(),
        "mcp__lemonade__request_approval".into(),
        "--mcp-config".into(),
        mcp.into(),
    ]
}

#[test]
fn claude_code_lines_have_the_recorded_shapes_and_a_denied_command_does_not_run() {
    let stream = fixture("claude-code-2.1.349-stream-json.jsonl");
    let interrupt = fixture("claude-code-2.1.349-interrupt.jsonl");
    let dir = tempfile::tempdir().unwrap();
    let mcp_log = dir.path().join("mcp.jsonl");
    let me = std::env::current_exe().unwrap();
    let config = json!({"mcpServers": {"lemonade": {"type": "stdio", "command": me, "args": ["--exact", "fake_mcp_server", "--nocapture", "--test-threads=1", "-q"]}}}).to_string();
    let args = claude_args(&config);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut agent = Agent::start(
        "claude-code",
        "claude-turns.json",
        &args,
        &[(FAKE_MCP, mcp_log.display().to_string())],
    );

    agent.send(&user("Create hello.txt"));
    let init = agent.until("system/init", |v| v["subtype"] == "init");
    same_shape(
        &init,
        &recorded(&stream, &["\"subtype\":\"init\""]),
        "system/init",
    );
    let text = agent.until("text", |v| kind(v, "assistant") && block(v) == "text");
    same_shape(&text, &msg(&stream[22]), "assistant text");
    let tool = agent.until("Write", |v| kind(v, "assistant") && block(v) == "tool_use");
    same_shape(&tool, &msg(&stream[23]), "assistant tool_use");
    let written = agent.until("Write result", |v| {
        kind(v, "user") && block(v) == "tool_result"
    });
    same_shape(&written, &msg(&stream[24]), "Write tool_result");
    assert_eq!(
        fs::read_to_string(agent.path("hello.txt")).unwrap(),
        "hi\nsecond line\n"
    );
    agent.until("Bash", |v| kind(v, "assistant") && block(v) == "tool_use");
    let denied = agent.until("denied result", |v| {
        kind(v, "user") && block(v) == "tool_result"
    });
    same_shape(&denied, &msg(&stream[18]), "denied tool_result");
    let result = agent.until("result", |v| kind(v, "result"));
    same_shape(&result, &msg(&stream[28]), "result success");
    assert!(
        !agent.path("denied.txt").exists(),
        "a denied command does not run"
    );

    // The MCP messages of the approval are the recorded ones.
    let sent = fs::read_to_string(&mcp_log).unwrap();
    let sent: Vec<&str> = sent.lines().collect();
    let probe = fixture("lemon-mcp-probe-server.jsonl");
    for (at, line) in probe.iter().take(4).enumerate() {
        assert_eq!(sent[at], msg(line), "MCP message {at}");
    }
    same_shape(sent[4], &msg(&probe[8]), "request_approval tools/call");
    let call: Value = serde_json::from_str(sent[4]).unwrap();
    assert_eq!(call["params"]["arguments"]["tool_name"], "Bash");
    assert_eq!(
        call["params"]["arguments"]["input"]["command"],
        "touch denied.txt"
    );

    // A turn interrupted during a command: the recorded control response and lines.
    agent.send(&user("Run something long"));
    agent.until("init", |v| v["subtype"] == "init");
    agent.until("Bash", |v| kind(v, "assistant") && block(v) == "tool_use");
    agent.send(
        r#"{"type":"control_request","request_id":"int-1","request":{"subtype":"interrupt"}}"#,
    );
    let response = agent.until("control_response", |v| kind(v, "control_response"));
    assert_eq!(response, msg(&interrupt[94]));
    let rejected = agent.until("rejected tool_result", |v| kind(v, "user"));
    same_shape(&rejected, &msg(&interrupt[95]), "interrupted tool_result");
    let note = agent.until("interrupted note", |v| kind(v, "user"));
    same_shape(&note, &msg(&interrupt[96]), "interrupted user line");
    assert!(note.contains("[Request interrupted by user for tool use]"));
    let error = agent.until("error result", |v| kind(v, "result"));
    same_shape(&error, &msg(&interrupt[97]), "error_during_execution");
    // The next message continues the same session.
    agent.send(&user("Still there?"));
    let init = agent.until("init", |v| v["subtype"] == "init");
    assert!(init.contains("ba9fd997-3ce8-4ea8-9493-e4f842f47b4e"));
    let done = agent.until("result", |v| kind(v, "result"));
    assert!(done.contains("\"result\":\"Still here.\""), "{done}");
    assert_eq!(agent.close(), 0);
}

/// An interrupt while the request of a call waits, as Claude Code 2.1.349 answers it: the control
/// response at once, then the words of a refusal without a `tool_result_meta`, the note of the
/// interrupt and the turn's end. The words are the recorded ones of a call that was stopped while it
/// ran, without the correction that says so.
#[test]
fn claude_code_stopped_while_its_request_waits_answers_with_the_words_of_a_refusal() {
    let interrupt = fixture("claude-code-2.1.349-interrupt.jsonl");
    let dir = tempfile::tempdir().unwrap();
    let mcp_log = dir.path().join("mcp.jsonl");
    let me = std::env::current_exe().unwrap();
    let config = json!({"mcpServers": {"lemonade": {"type": "stdio", "command": me, "args": ["--exact", "fake_mcp_server", "--nocapture", "--test-threads=1", "-q"]}}}).to_string();
    let args = claude_args(&config);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut agent = Agent::start(
        "claude-code",
        "claude-waiting.json",
        &args,
        &[(FAKE_MCP, mcp_log.display().to_string())],
    );
    agent.send(&user("Wait for me"));
    agent.until("Bash", |v| kind(v, "assistant") && block(v) == "tool_use");
    let asked = || fs::read_to_string(&mcp_log).unwrap_or_default();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !asked().contains("unanswered.txt") {
        assert!(Instant::now() < deadline, "no request reached the server");
        thread::sleep(Duration::from_millis(20));
    }
    agent.send(
        r#"{"type":"control_request","request_id":"int-1","request":{"subtype":"interrupt"}}"#,
    );
    let response = agent.until("control_response", |v| kind(v, "control_response"));
    assert_eq!(response, msg(&interrupt[94]));
    let refused = agent.until("refused tool_result", |v| kind(v, "user"));
    let refused: Value = serde_json::from_str(&refused).unwrap();
    let block = &refused["message"]["content"][0];
    assert_eq!(block["type"], "tool_result");
    assert_eq!(block["is_error"], true);
    let ran: Value = serde_json::from_str(&msg(&interrupt[95])).unwrap();
    let ran = ran["message"]["content"][0]["content"].as_str().unwrap();
    let words = ran.split(" Correction to the text above").next().unwrap();
    assert_eq!(block["content"], words);
    assert!(refused.get("tool_result_meta").is_none(), "{refused}");
    let note = agent.until("interrupted note", |v| kind(v, "user"));
    same_shape(&note, &msg(&interrupt[96]), "interrupted user line");
    let error = agent.until("error result", |v| kind(v, "result"));
    same_shape(&error, &msg(&interrupt[97]), "error_during_execution");
    assert!(!agent.path("unanswered.txt").exists());
    // The server heard that nobody waits for the answer any more.
    let cancelled = Instant::now() + Duration::from_secs(5);
    while !asked().contains("notifications/cancelled") {
        assert!(Instant::now() < cancelled, "the request was not cancelled");
        thread::sleep(Duration::from_millis(20));
    }
    agent.send(&user("Still there?"));
    let done = agent.until("result", |v| kind(v, "result"));
    assert!(done.contains("\"result\":\"Still here.\""), "{done}");
}

fn request(id: i64, method: &str, params: Value) -> String {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()
}

#[test]
fn codex_forwards_configured_mcp_calls_and_keeps_unconfigured_canned_results() {
    let dir = tempfile::tempdir().unwrap();
    let mcp_log = dir.path().join("mcp.jsonl");
    let me = std::env::current_exe().unwrap();
    let mut agent = Agent::start(
        "codex",
        "codex-mcp.json",
        &["app-server"],
        &[(FAKE_MCP, mcp_log.display().to_string())],
    );
    let cwd = agent.path("");
    agent.send(&request(
        1,
        "initialize",
        json!({"clientInfo": {"name": "lemonade", "version": "0"}}),
    ));
    agent.until("initialize", |v| v["id"] == 1);
    agent.send(&request(2, "thread/start", json!({"cwd": cwd, "config": {"mcp_servers": {"lemonade": {"command": me, "args": ["--exact", "fake_mcp_server", "--nocapture", "--test-threads=1", "-q"]}}}})));
    let thread: Value =
        serde_json::from_str(&agent.until("thread/start", |v| v["id"] == 2)).unwrap();
    agent.until("MCP starting", |v| {
        v["method"] == "mcpServer/startupStatus/updated" && v["params"]["status"] == "starting"
    });
    agent.until("MCP ready", |v| {
        v["method"] == "mcpServer/startupStatus/updated" && v["params"]["status"] == "ready"
    });
    agent.send(&request(3, "turn/start", json!({"threadId": thread["result"]["thread"]["id"], "input": [{"type": "text", "text": "Make a plan"}]})));
    for (server, text) in [
        ("lemonade", "Noted for LEMON: plan"),
        ("example", "canned answer"),
    ] {
        let ask: Value = serde_json::from_str(&agent.until("MCP elicitation", |v| {
            v["method"] == "mcpServer/elicitation/request"
        }))
        .unwrap();
        assert_eq!(ask["params"]["serverName"], server);
        agent.send(&json!({"jsonrpc": "2.0", "id": ask["id"], "result": {"action": "accept", "content": {}}}).to_string());
        let call: Value = serde_json::from_str(&agent.until("MCP completion", |v| {
            v["method"] == "item/completed" && v["params"]["item"]["type"] == "mcpToolCall"
        }))
        .unwrap();
        assert_eq!(call["params"]["item"]["status"], "completed", "{call}");
        assert_eq!(
            call["params"]["item"]["result"]["content"][0]["text"], text,
            "{call}"
        );
        if server == "example" {
            assert_eq!(
                call["params"]["item"]["result"]["structuredContent"]["value"],
                42
            );
        }
    }
    agent.until("turn completed", |v| v["method"] == "turn/completed");
    assert_eq!(agent.close(), 0);
    let messages: Vec<Value> = fs::read_to_string(mcp_log)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let methods: Vec<&str> = messages
        .iter()
        .filter_map(|m| m["method"].as_str())
        .collect();
    assert_eq!(
        methods,
        [
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/call"
        ]
    );
    assert_eq!(messages[3]["params"]["name"], "report_step");
    assert_eq!(
        messages[3]["params"]["arguments"],
        json!({"kind": "plan", "text": "Synthetic plan"})
    );
}

#[test]
fn codex_lines_have_the_recorded_shapes_and_a_declined_command_does_not_run() {
    let main = fixture("codex-app-server-0.177.4.jsonl");
    let patch = fixture("codex-app-server-0.177.4-patch.jsonl");
    let mut agent = Agent::start("codex", "codex-turns.json", &["app-server"], &[]);
    let cwd = agent.path("");
    agent.send(&request(
        1,
        "initialize",
        json!({"clientInfo": {"name": "lemonade", "title": "LEMON", "version": "0"}}),
    ));
    let init = agent.until("initialize", |v| v["id"] == 1);
    same_shape(&init, &msg(&main[1]), "initialize result");
    agent.send(r#"{"jsonrpc":"2.0","method":"initialized"}"#);
    agent.send(&request(
        2,
        "thread/start",
        json!({"cwd": cwd, "approvalPolicy": "untrusted", "sandbox": "workspace-write"}),
    ));
    let thread = agent.until("thread/start", |v| v["id"] == 2);
    same_shape(&thread, &msg(&main[4]), "thread/start result");
    let started = agent.until("thread/started", |v| v["method"] == "thread/started");
    same_shape(&started, &msg(&main[5]), "thread/started");
    let thread_id = serde_json::from_str::<Value>(&thread).unwrap()["result"]["thread"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    agent.send(&request(
        3,
        "turn/start",
        json!({"threadId": thread_id, "input": [{"type": "text", "text": "Make notes.txt"}]}),
    ));
    let turn = agent.until("turn/start", |v| v["id"] == 3);
    same_shape(&turn, &msg(&main[11]), "turn/start result");
    let turn_id = serde_json::from_str::<Value>(&turn).unwrap()["result"]["turn"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn_started = agent.until("turn/started", |v| v["method"] == "turn/started");
    same_shape(&turn_started, &msg(&main[17]), "turn/started");
    let user_item = agent.until("userMessage", |v| {
        v["method"] == "item/completed" && v["params"]["item"]["type"] == "userMessage"
    });
    same_shape(&user_item, &msg(&main[27]), "userMessage item/completed");
    let commentary = agent.until("commentary", |v| {
        v["params"]["item"]["type"] == "agentMessage"
    });
    same_shape(
        &commentary,
        &recorded(&main, &["item/completed", "agentMessage", "commentary"]),
        "agentMessage",
    );

    // A steer for another turn is refused; for the running one it is taken.
    agent.send(&request(4, "turn/steer", json!({"threadId": thread_id, "expectedTurnId": "other", "input": [{"type": "text", "text": "x"}]})));
    let refused = agent.until("steer error", |v| v["id"] == 4);
    assert!(refused.contains("\"error\""), "{refused}");
    agent.send(&request(5, "turn/steer", json!({"threadId": thread_id, "expectedTurnId": turn_id, "input": [{"type": "text", "text": "Also world."}]})));
    let steer = agent.until("steer", |v| v["id"] == 5);
    same_shape(&steer, &msg(&main[29]), "turn/steer result");

    // A file change asks first.
    let file_started = agent.until("fileChange started", |v| {
        v["method"] == "item/started" && v["params"]["item"]["type"] == "fileChange"
    });
    same_shape(
        &file_started,
        &recorded(&patch, &["item/started", "fileChange"]),
        "fileChange item/started",
    );
    let ask = agent.until("file approval", |v| {
        v["method"] == "item/fileChange/requestApproval"
    });
    same_shape(
        &ask,
        &recorded(&patch, &["item/fileChange/requestApproval"]),
        "fileChange approval",
    );
    let ask_id = serde_json::from_str::<Value>(&ask).unwrap()["id"].clone();
    agent.send(
        &json!({"jsonrpc": "2.0", "id": ask_id, "result": {"decision": "accept"}}).to_string(),
    );
    let file_done = agent.until("fileChange completed", |v| {
        v["method"] == "item/completed" && v["params"]["item"]["type"] == "fileChange"
    });
    same_shape(
        &file_done,
        &recorded(&patch, &["item/completed", "fileChange"]),
        "fileChange item/completed",
    );
    assert_eq!(
        fs::read_to_string(agent.path("notes.txt")).unwrap(),
        "hello\nworld\n"
    );

    // An accepted command runs, a declined one does not.
    let command_started = agent.until("command started", |v| {
        v["method"] == "item/started" && v["params"]["item"]["type"] == "commandExecution"
    });
    same_shape(
        &command_started,
        &msg(&main[80]),
        "commandExecution item/started",
    );
    let waiting = agent.until("waiting", |v| v["method"] == "thread/status/changed");
    same_shape(&waiting, &msg(&main[81]), "waitingOnApproval");
    let ask = agent.until("command approval", |v| {
        v["method"] == "item/commandExecution/requestApproval"
    });
    same_shape(&ask, &msg(&main[82]), "commandExecution approval");
    let ask_id = serde_json::from_str::<Value>(&ask).unwrap()["id"].clone();
    agent.send(
        &json!({"jsonrpc": "2.0", "id": ask_id, "result": {"decision": "accept"}}).to_string(),
    );
    let resolved = agent.until("resolved", |v| v["method"] == "serverRequest/resolved");
    same_shape(&resolved, &msg(&main[84]), "serverRequest/resolved");
    let ran = agent.until("command completed", |v| {
        v["method"] == "item/completed" && v["params"]["item"]["type"] == "commandExecution"
    });
    let recorded_ran =
        msg(&main[86]).replace("\"aggregatedOutput\":null", "\"aggregatedOutput\":\"\"");
    same_shape(&ran, &recorded_ran, "commandExecution item/completed");
    assert!(agent.path("made.txt").exists(), "an accepted command runs");
    let ask = agent.until("second approval", |v| {
        v["method"] == "item/commandExecution/requestApproval"
    });
    let ask_id = serde_json::from_str::<Value>(&ask).unwrap()["id"].clone();
    agent.send(
        &json!({"jsonrpc": "2.0", "id": ask_id, "result": {"decision": "decline"}}).to_string(),
    );
    let declined = agent.until("declined", |v| v["params"]["item"]["status"] == "declined");
    same_shape(&declined, &msg(&main[100]), "declined commandExecution");
    assert!(
        !agent.path("listing.txt").exists(),
        "a declined command does not run"
    );

    // The elicitation of a tool call of LEMON's server, answered as section 7.3 says.
    let elicitation = agent.until("elicitation", |v| {
        v["method"] == "mcpServer/elicitation/request"
    });
    let parsed: Value = serde_json::from_str(&elicitation).unwrap();
    assert_eq!(
        parsed["params"]["_meta"]["codex_approval_kind"],
        "mcp_tool_call"
    );
    assert_eq!(parsed["params"]["serverName"], "lemonade");
    agent.send(&json!({"jsonrpc": "2.0", "id": parsed["id"], "result": {"action": "accept", "content": {}, "_meta": {"persist": "session"}}}).to_string());
    let call = agent.until("mcpToolCall", |v| {
        v["method"] == "item/completed" && v["params"]["item"]["type"] == "mcpToolCall"
    });
    assert!(call.contains("\"status\":\"completed\""), "{call}");
    let completed = agent.until("turn/completed", |v| v["method"] == "turn/completed");
    same_shape(&completed, &msg(&main[158]), "turn/completed");

    // An interrupted turn: the recorded answer and status.
    agent.send(&request(
        6,
        "turn/start",
        json!({"threadId": thread_id, "input": [{"type": "text", "text": "Wait"}]}),
    ));
    let second = agent.until("turn/start", |v| v["id"] == 6);
    let second_id = serde_json::from_str::<Value>(&second).unwrap()["result"]["turn"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    agent.until("turn/started", |v| v["method"] == "turn/started");
    agent.send(&request(
        7,
        "turn/interrupt",
        json!({"threadId": thread_id, "turnId": second_id}),
    ));
    let answer = agent.until("interrupt answer", |v| v["id"] == 7);
    assert_eq!(
        answer,
        recorded(&main, &["\"id\":6,\"result\":{}"]).replace("\"id\":6", "\"id\":7")
    );
    let interrupted = agent.until("interrupted", |v| v["method"] == "turn/completed");
    same_shape(
        &interrupted,
        &recorded(&main, &["turn/completed", "interrupted"]),
        "interrupted turn/completed",
    );
    assert!(interrupted.contains("\"status\":\"interrupted\""));
    assert_eq!(agent.close(), 0);
}

#[test]
fn login_checks_answer_as_the_scenario_says() {
    let dir = tempfile::tempdir().unwrap();
    let out_script = dir.path().join("out.json");
    fs::write(&out_script, r#"{"login": false, "steps": []}"#).unwrap();
    let in_script = dir.path().join("in.json");
    fs::write(&in_script, "[]").unwrap();
    let run = |tool: &str, script: &Path, args: &[&str]| {
        Command::new(BIN)
            .args(["stand-in-agent", "--tool", tool, "--script"])
            .arg(script)
            .args(args)
            .output()
            .unwrap()
    };
    let yes = run("claude-code", &in_script, &["auth", "status", "--json"]);
    let answer: Value = serde_json::from_slice(&yes.stdout).unwrap();
    assert_eq!(answer["loggedIn"], true);
    let no = run("claude-code", &out_script, &["auth", "status", "--json"]);
    let answer: Value = serde_json::from_slice(&no.stdout).unwrap();
    assert_eq!(answer["loggedIn"], false);
    assert!(
        run("codex", &in_script, &["login", "status"])
            .status
            .success()
    );
    assert!(
        !run("codex", &out_script, &["login", "status"])
            .status
            .success()
    );
    // LEMON_STANDIN_SCRIPT names the scenario when --script is absent.
    let by_env = Command::new(BIN)
        .args(["stand-in-agent", "--tool", "codex", "login", "status"])
        .env("LEMON_STANDIN_SCRIPT", &out_script)
        .output()
        .unwrap();
    assert!(!by_env.status.success());
    let bad = Command::new(BIN)
        .args(["stand-in-agent", "--tool", "other"])
        .output()
        .unwrap();
    assert_eq!(bad.status.code(), Some(2));
}

#[test]
fn a_stand_in_exits_when_its_stdin_closes_even_in_a_long_step() {
    let mut agent = Agent::start("codex", "codex-turns.json", &["app-server"], &[]);
    agent.send(&request(
        1,
        "initialize",
        json!({"clientInfo": {"name": "lemonade"}}),
    ));
    agent.until("initialize", |v| v["id"] == 1);
    let started = Instant::now();
    assert_eq!(agent.close(), 0);
    assert!(started.elapsed() < Duration::from_secs(5));
}
