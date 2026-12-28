//! A1, A2 and the Claude Code half of A5 (docs/extension.md sections 8.2 and 8.8): the permission
//! prompt tool's round trip. In this process (every platform), through `lemonade-host mcp` and a
//! served host (every platform), and with the stand-in Claude Code (Unix).
use super::local::{Local, now, wait_for};
use super::support::{BIN, Client, Rig};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

const SECOND: Duration = Duration::from_secs(1);

#[test]
fn a1_a_denied_claude_request_tells_the_agent_who_declined_and_why() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let asked = local.ask_claude(
        session,
        "Bash",
        json!({"command": "touch denied.txt"}),
        "toolu_a1",
    );
    assert!(asked["decided"].is_null(), "{asked}");
    let approval = &asked["approval"];
    assert_eq!(approval["state"], "pending");
    assert_eq!(approval["kind"], "command");
    assert_eq!(approval["tool"], "claude-code");
    assert_eq!(approval["toolName"], "Bash");
    assert_eq!(approval["title"]["text"], "Run touch denied.txt");
    assert_eq!(approval["title"]["code"], "approval.title.run");
    assert_eq!(approval["detail"]["command"], "touch denied.txt");
    assert!(approval["id"].as_str().unwrap().starts_with("a-"));
    assert_eq!(approval["id"].as_str().unwrap().len(), 18);
    let id = approval["id"].as_str().unwrap();
    assert!(local.wait(id, 0).is_empty(), "nothing decided yet");
    let denied = local.decide(id, "deny", None, "a1-deny");
    assert_eq!(denied["state"], "denied");
    assert_eq!(denied["decidedBy"], "person");
    let decided = local.wait(id, 1000);
    assert_eq!(decided.len(), 1);
    assert_eq!(decided[0]["decision"], "deny");
    assert_eq!(
        decided[0]["message"],
        "The person declined this Bash in LEMON."
    );
    // With a reason, the second sentence carries it.
    let again = local.ask_claude(
        session,
        "Bash",
        json!({"command": "rm -rf build"}),
        "toolu_a1b",
    );
    let id = again["approval"]["id"].as_str().unwrap();
    local.decide(id, "deny", Some("keep the build"), "a1-deny-reason");
    assert_eq!(
        local.wait(id, 1000)[0]["message"],
        "The person declined this Bash in LEMON. Their reason: keep the build"
    );
    // The timeline has the request and the decision.
    let events = local.events();
    let phases: Vec<&str> = events
        .iter()
        .filter(|e| e["kind"] == "approval")
        .filter_map(|e| e["detail"]["phase"].as_str())
        .collect();
    assert_eq!(phases, ["requested", "decided", "requested", "decided"]);
    let denied_event = events
        .iter()
        .find(|e| e["kind"] == "approval" && e["detail"]["decision"] == "deny")
        .unwrap();
    assert_eq!(denied_event["summary"], "Denied: Run touch denied.txt");
}

#[test]
fn a2_an_approved_claude_edit_shows_its_diff_and_lets_the_call_run() {
    let local = Local::new();
    std::fs::write(local.repo.join("src/parser.ts"), "one\ntwo\nthree\n").unwrap();
    let session = local.session("claude-code", None);
    let path = local.repo.join("src/parser.ts");
    let input = json!({"file_path": path, "old_string": "two\n", "new_string": "2\n"});
    let asked = local.ask_claude(session, "Edit", input, "toolu_a2");
    let approval = &asked["approval"];
    assert_eq!(approval["kind"], "edit");
    assert_eq!(
        approval["title"]["text"],
        "Edit src/parser.ts (+1 \u{2212}1)"
    );
    assert_eq!(
        approval["detail"]["files"],
        json!([{"path": "src/parser.ts", "added": 1, "removed": 1}])
    );
    let diff = approval["detail"]["diff"].as_str().unwrap();
    assert!(diff.contains("-two\n+2\n"), "{diff}");
    let id = approval["id"].as_str().unwrap();
    let approved = local.decide(id, "allow", None, "a2-allow");
    assert_eq!(approved["state"], "approved");
    assert_eq!(approved["decision"], "allow");
    let decided = local.wait(id, 1000);
    assert_eq!(decided[0]["decision"], "allow");
    assert_eq!(decided[0]["message"], "");
    // The file on disk is the agent's to change: the approval changed nothing.
    assert_eq!(
        std::fs::read_to_string(local.repo.join("src/parser.ts")).unwrap(),
        "one\ntwo\nthree\n"
    );
}

#[test]
fn a5_deny_and_stop_on_claude_code_denies_then_interrupts_the_turn() {
    let local = Local::new();
    let session = local.session(
        "claude-code",
        Some(super::local::process(
            &local.repo,
            json!({"edit": "ask", "bash": "ask", "web": "ask"}),
        )),
    );
    let asked = local.ask_claude(
        session,
        "Bash",
        json!({"command": "npm publish"}),
        "toolu_a5",
    );
    let id = asked["approval"]["id"].as_str().unwrap();
    local.decide(id, "denyStop", None, "a5-stop");
    let decided = local.wait(id, 1000);
    assert_eq!(decided[0]["decision"], "denyStop");
    assert_eq!(
        decided[0]["message"],
        "The person declined this Bash in LEMON."
    );
    wait_for(5 * SECOND, "the interrupt", || {
        local.driven.interrupts().contains(&session).then_some(())
    });
    assert!(
        local.driven.answers().is_empty(),
        "no Codex answer for a Claude Code request"
    );
}

#[test]
fn lemon_tools_are_allowed_without_a_record_and_bad_params_are_refused() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let asked = local.ask_claude(
        session,
        "mcp__lemonade__report_step",
        json!({"kind": "plan"}),
        "t1",
    );
    assert_eq!(
        asked["decided"],
        json!({"decision": "allow", "message": ""})
    );
    assert!(asked["approval"].is_null());
    assert!(local.approval_ids().is_empty());
    let question = local.ask_claude(session, "mcp__lemonade__ask_decision", json!({}), "t2");
    assert!(
        question["decided"].is_null(),
        "ask_decision asks the person"
    );
    let (kind, message) = local.refused(
        "approval.request",
        json!({"link": {"ancestry": [], "cwd": local.repo, "client": {"name": "x", "version": "1"}},
               "tool": "cursor", "request": {"toolName": "Bash", "input": {}}}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        ("invalid", "tool must be claude-code or codex.")
    );
    let (kind, message) = local.refused("approval.list", json!({"nothing": 1}));
    assert_eq!(kind, "invalid");
    assert!(message.contains("unknown field `nothing`"), "{message}");
    let (kind, _) = local.refused(
        "approval.decide",
        json!({"approval": "a-0", "decision": "allow", "change": "c1"}),
    );
    assert_eq!(kind, "not_found");
    let (kind, _) = local.refused(
        "approval.decide",
        json!({"approval": "a-0", "decision": "maybe", "change": "c2"}),
    );
    assert_eq!(kind, "invalid");
    let long = "x".repeat(501);
    let (kind, message) = local.refused(
        "approval.decide",
        json!({"approval": "a-0", "decision": "deny", "reason": long, "change": "c3"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        ("invalid", "The reason must be at most 500 characters.")
    );
    let (kind, _) = local.refused("approval.wait", json!({"ids": ["a-0"], "timeoutMs": 20001}));
    assert_eq!(kind, "invalid");
}

// ---------------------------------------------------------------------------- lemonade-host mcp

/// `lemonade-host mcp` as Claude Code starts it, over stdio.
pub(super) struct Mcp {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Value>,
}

impl Mcp {
    pub(super) fn start(rig: &Rig) -> Mcp {
        Mcp::of(rig, None)
    }

    /// The server of a driven session (`--session`), or of one the rules of section 10.5 find.
    pub(super) fn of(rig: &Rig, session: Option<i64>) -> Mcp {
        let mut command = Command::new(BIN);
        command.args(["mcp", "--root"]).arg(&rig.root);
        if let Some(session) = session {
            command.args(["--session", &session.to_string()]);
        }
        command
            .current_dir(&rig.repo)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in rig.env() {
            command.env(key, value);
        }
        let mut child = command.spawn().unwrap();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (send, lines) = mpsc::channel();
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
        Mcp {
            child,
            stdin,
            lines,
        }
    }

    pub(super) fn send(&mut self, message: Value) {
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{message}").unwrap();
        stdin.flush().unwrap();
    }

    /// The answer to request `id` (notifications in between are skipped).
    pub(super) fn reply(&self, id: i64, limit: Duration) -> Value {
        let deadline = Instant::now() + limit;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let message = self
                .lines
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("no answer to MCP request {id}"));
            if message["id"] == json!(id) {
                return message;
            }
        }
    }

    pub(super) fn ask(&mut self, id: i64, tool_name: &str, input: &Value, call: &str) {
        self.send(
            json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {
            "name": "request_approval",
            "arguments": {"tool_name": tool_name, "input": input, "tool_use_id": call},
            "_meta": {"claudecode/toolUseId": call, "progressToken": id}}}),
        );
    }

    /// The JSON text the tool answered.
    pub(super) fn answer(&self, id: i64) -> Value {
        let reply = self.reply(id, 30 * SECOND);
        let text = reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_else(|| panic!("no text: {reply}"));
        serde_json::from_str(text).unwrap()
    }
}

impl Mcp {
    /// Names the client, as every agent does first.
    pub(super) fn hello(&mut self, client: &str) {
        self.send(
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": client, "version": "2.1.349"}}}),
        );
        self.reply(1, 10 * SECOND);
    }

    /// `ask_decision`.
    pub(super) fn question(&mut self, id: i64, question: &str) {
        self.ask_decision(id, &json!({"question": question}));
    }

    /// The same with every argument the agent gives.
    pub(super) fn ask_decision(&mut self, id: i64, arguments: &Value) {
        self.send(
            json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {
            "name": "ask_decision", "arguments": arguments}}),
        );
    }

    /// The agent gives the call `id` up.
    pub(super) fn cancel(&mut self, id: i64) {
        self.send(
            json!({"jsonrpc": "2.0", "method": "notifications/cancelled",
            "params": {"requestId": id, "reason": "interrupted"}}),
        );
    }

    /// The agent closes the server's stdin; the server ends by itself.
    pub(super) fn close(&mut self) {
        self.stdin.take();
    }

    /// The server is killed with its agent.
    pub(super) fn kill(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        self.stdin.take();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn pending(client: &mut Client, before: &[String]) -> Value {
    wait_for(20 * SECOND, "a pending approval", || {
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| !before.contains(&a["id"].as_str().unwrap_or("").to_owned()))
                    .cloned()
            })
    })
}

#[test]
fn a1_a2_the_request_approval_tool_answers_the_deny_and_allow_json_of_section_8_2() {
    let mut rig = Rig::new();
    if cfg!(windows) {
        // Windows keeps LEMON data inside the user profile, which the rig points at `home`.
        rig.root = rig.home.join("lemon");
        std::fs::create_dir_all(&rig.root).unwrap();
    }
    let mut client = rig.serve();
    let mut mcp = Mcp::start(&rig);
    mcp.send(
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": {"name": "claude-code", "version": "2.1.349"}}}),
    );
    mcp.reply(1, 10 * SECOND);
    mcp.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
    // A1: deny.
    mcp.ask(
        2,
        "Bash",
        &json!({"command": "touch denied.txt"}),
        "toolu_mcp_a1",
    );
    let first = pending(&mut client, &[]);
    assert_eq!(first["title"]["text"], "Run touch denied.txt");
    assert_eq!(first["tool"], "claude-code");
    client.ok(
        "approval.decide",
        json!({"approval": first["id"], "decision": "deny", "change": "mcp-a1"}),
    );
    assert_eq!(
        mcp.answer(2),
        json!({"behavior": "deny", "message": "The person declined this Bash in LEMON."})
    );
    assert!(!rig.repo.join("denied.txt").exists());
    // A2: approve, with the input unchanged.
    let input = json!({"file_path": rig.repo.join("hello.txt"), "content": "hi\n"});
    mcp.ask(3, "Write", &input, "toolu_mcp_a2");
    let second = pending(&mut client, &[first["id"].as_str().unwrap().to_owned()]);
    assert_eq!(
        second["title"]["text"],
        "Write hello.txt (new file, 1 line)"
    );
    client.ok(
        "approval.decide",
        json!({"approval": second["id"], "decision": "allow", "change": "mcp-a2"}),
    );
    assert_eq!(
        mcp.answer(3),
        json!({"behavior": "allow", "updatedInput": input})
    );
    // A reason goes into the second sentence.
    mcp.ask(
        4,
        "Bash",
        &json!({"command": "rm -rf build"}),
        "toolu_mcp_r",
    );
    let third = pending(
        &mut client,
        &[
            first["id"].as_str().unwrap().to_owned(),
            second["id"].as_str().unwrap().to_owned(),
        ],
    );
    client.ok(
        "approval.decide",
        json!({"approval": third["id"], "decision": "deny", "reason": "keep the build",
               "change": "mcp-r"}),
    );
    assert_eq!(
        mcp.answer(4)["message"],
        "The person declined this Bash in LEMON. Their reason: keep the build"
    );
    drop(mcp);
    rig.stop_host();
}

// ---------------------------------------------------------------------------- stand-in Claude Code

fn start_claude(rig: &mut Rig, prompt: &str, change: &str) -> (Client, String, i64) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct",
               "prompt": prompt, "change": change}),
    );
    let session = started["session"].as_i64().unwrap();
    (client, workspace, session)
}

fn pending_of(client: &mut Client, session: i64) -> Value {
    wait_for(20 * SECOND, "the stand-in's approval", || {
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| a["session"] == json!(session))
                    .cloned()
            })
    })
}

fn standin_a1() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"approve": {"tool": "Bash"}}, {"run": "touch denied.txt"},
               {"result": "Done."}]),
    );
    let (mut client, workspace, session) = start_claude(&mut rig, "Touch it", "a1-start");
    let approval = pending_of(&mut client, session);
    assert_eq!(approval["title"]["text"], "Run touch denied.txt");
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "deny", "change": "a1-standin-deny"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(!rig.repo.join("denied.txt").exists());
    assert!(
        rig.log_lines().iter().any(|l| l["kind"] == "note"
            && l["data"]["message"] == "The person declined this Bash in LEMON."),
        "the stand-in got the deny JSON"
    );
    let events = client.events(&workspace);
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "command" && e["detail"]["declined"] == true),
        "the call is declined in the timeline"
    );
}

fn standin_a2() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"approve": {"tool": "Bash"}}, {"run": "touch allowed.txt"},
               {"result": "Done."}]),
    );
    let (mut client, _workspace, session) = start_claude(&mut rig, "Touch it", "a2-start");
    let approval = pending_of(&mut client, session);
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "a2-standin-allow"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(rig.repo.join("allowed.txt").exists());
}

fn standin_a5_claude() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"approve": {"tool": "Bash"}}, {"run": "touch stopped.txt"},
               {"sleep": 10_000}, {"result": "Should not come."}]),
    );
    let (mut client, _workspace, session) = start_claude(&mut rig, "Touch it", "a5-start");
    let approval = pending_of(&mut client, session);
    let asked_at = now();
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "denyStop", "change": "a5-standin-stop"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(!rig.repo.join("stopped.txt").exists());
    let deny = rig
        .log_lines()
        .iter()
        .position(|l| l["kind"] == "note" && l["data"]["denied"] == "Bash")
        .expect("the stand-in got the denial");
    let interrupt = rig
        .position("in", |m| {
            m["type"] == "control_request" && m["request"]["subtype"] == "interrupt"
        })
        .expect("the interrupt control request");
    assert!(deny < interrupt, "deny first, then the interrupt");
    assert!(now() - asked_at < 20_000);
}

#[test]
fn a1_standin_claude_code_denied_does_not_run_and_the_event_is_declined() {
    standin_a1();
}

#[test]
fn a2_standin_claude_code_approved_runs_the_call() {
    standin_a2();
}

#[test]
fn a5_standin_claude_code_deny_and_stop_sends_the_interrupt_after_the_denial() {
    standin_a5_claude();
}
