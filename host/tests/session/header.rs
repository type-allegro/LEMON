//! What the session header and the session row read from the host (docs/extension.md sections
//! 4.13, 6.3, 7.2 and 7.3): the process notice `session.lemonToolsUnavailable`, the coded summary
//! of a message delivered at the agent's next tool call, and the Now line `Undone by you`.
use super::support::*;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const SECOND: Duration = Duration::from_secs(1);
const UNAVAILABLE: &str = "session.lemonToolsUnavailable";

fn start(client: &mut Client, workspace: &str, tool: &str, change: &str) -> (i64, i64) {
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Work on it.", "change": change}),
    );
    (
        started["session"].as_i64().unwrap(),
        started["episode"].as_i64().unwrap(),
    )
}

/// The process notice of a session, or null.
fn notice(client: &mut Client, session: i64) -> Value {
    client.show(session)["session"]["process"]
        .get("notice")
        .cloned()
        .unwrap_or(Value::Null)
}

fn wait_notice(client: &mut Client, session: i64, limit: Duration) -> Value {
    wait_for(limit, "the LEMON tools notice", || {
        let shown = notice(client, session);
        (shown["code"] == UNAVAILABLE).then_some(shown)
    })
}

fn wait_no_notice(client: &mut Client, session: i64, limit: Duration) {
    wait_for(limit, "the notice to clear", || {
        notice(client, session).is_null().then_some(())
    });
}

/// A Claude Code `system/init` whose `lemon` MCP server did not connect.
const CLAUDE_INIT_FAILED: &str = r#"{"type":"system","subtype":"init","session_id":"{{session}}","tools":[],"mcp_servers":[{"name":"lemonade","status":"failed","source":"dynamic"}],"permissionMode":"default","apiKeySource":"none"}"#;
/// Codex reports LEMON's MCP server ready, in the shape of the 0.177.4 recording.
const CODEX_LEMON_READY: &str = r#"{"method":"mcpServer/startupStatus/updated","params":{"threadId":"{{thread}}","name":"lemonade","environmentId":null,"status":"ready","durationMs":20,"error":null,"failureReason":null},"emittedAtMs":1797527581200}"#;

#[test]
fn claude_code_records_lemon_tools_unavailable_and_clears_it_when_lemon_connects() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"emit": CLAUDE_INIT_FAILED},
            {"result": "First."},
            {"expect": "user"},
            {"result": "Second."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, "claude-code", "h-claude");
    let shown = wait_notice(&mut client, session, 15 * SECOND);
    assert_eq!(
        shown,
        json!({"code": UNAVAILABLE, "args": {}, "text": "LEMON tools are not available in this conversation"})
    );
    let idle = client.wait_state(session, "idle", 15 * SECOND);
    assert!(idle["session"]["process"]["error"].is_null(), "{idle}");
    assert_eq!(
        idle["session"]["state"], "idle",
        "the notice does not stop the session"
    );
    // The next turn's system/init reports lemon connected.
    client.ok(
        "session.send",
        json!({"session": session, "text": "Go on.", "change": "h-claude-2"}),
    );
    wait_no_notice(&mut client, session, 15 * SECOND);
    client.wait_state(session, "idle", 15 * SECOND);
    assert!(notice(&mut client, session).is_null());
}

#[test]
fn codex_records_a_failed_lemon_server_and_clears_it_when_the_server_is_ready() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"lemonServer": "failed"},
            {"expect": "user"},
            {"sleep": 3000},
            {"emit": CODEX_LEMON_READY},
            {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, "codex", "h-codex-failed");
    // A status other than ready is shown at once (section 7.3).
    let shown = wait_notice(&mut client, session, 3 * SECOND);
    assert_eq!(
        shown["text"],
        "LEMON tools are not available in this conversation"
    );
    wait_no_notice(&mut client, session, 15 * SECOND);
    client.wait_state(session, "idle", 15 * SECOND);
    assert!(notice(&mut client, session).is_null());
}

#[test]
fn codex_whose_lemon_server_is_ready_has_no_notice() {
    let mut rig = Rig::new();
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, "codex", "h-codex-ready");
    let idle = client.wait_state(session, "idle", 15 * SECOND);
    assert!(
        idle["session"]["process"].get("notice").is_none(),
        "{}",
        idle["session"]["process"]
    );
    // The stand-in reported lemon starting, then ready, as Codex does.
    let statuses: Vec<String> = rig
        .traffic("out")
        .iter()
        .filter(|line| {
            line["method"] == "mcpServer/startupStatus/updated"
                && line["params"]["name"] == "lemonade"
        })
        .map(|line| line["params"]["status"].as_str().unwrap_or("").to_owned())
        .collect();
    assert_eq!(statuses, ["starting", "ready"]);
}

#[test]
fn codex_whose_lemon_server_is_not_ready_within_15_s_gets_the_notice_until_it_is() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"lemonServer": "none"},
            {"expect": "user"},
            {"result": "First."},
            {"expect": "user"},
            {"emit": CODEX_LEMON_READY},
            {"result": "Second."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let began = Instant::now();
    let (session, _) = start(&mut client, &workspace, "codex", "h-codex-silent");
    client.wait_state(session, "idle", 12 * SECOND);
    if began.elapsed() < 12 * SECOND {
        assert!(notice(&mut client, session).is_null(), "not before 15 s");
    }
    wait_notice(&mut client, session, 30 * SECOND);
    assert!(
        began.elapsed() >= 15 * SECOND,
        "the notice came after {:?}",
        began.elapsed()
    );
    assert_eq!(client.show(session)["session"]["state"], "idle");
    client.ok(
        "session.send",
        json!({"session": session, "text": "Go on.", "change": "h-codex-silent-2"}),
    );
    wait_no_notice(&mut client, session, 15 * SECOND);
}

fn observed_codex(rig: &Rig, client: &mut Client, workspace: &str, agent: &str) -> i64 {
    let payload = json!({"session_id": agent, "hook_event_name": "SessionStart", "cwd": rig.repo, "source": "startup", "model": "synthetic-model"});
    let (code, _) = rig.record("codex", "post", &payload);
    assert_eq!(code, 0);
    wait_for(10 * SECOND, "the observed session", || {
        let list = client.ok("session.list", json!({"workspace": workspace}));
        list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["agentSession"] == agent)
            .and_then(|s| s["id"].as_i64())
    })
}

fn prompts(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    client
        .events(workspace)
        .into_iter()
        .filter(|e| e["session"] == json!(session) && e["kind"] == "prompt")
        .collect()
}

#[test]
fn a_message_delivered_at_the_next_tool_call_carries_its_coded_summary() {
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = observed_codex(&rig, &mut client, &workspace, "thread-header-1");
    // A prompt typed in Codex has no such code.
    let typed = json!({"session_id": "thread-header-1", "hook_event_name": "UserPromptSubmit", "cwd": rig.repo, "prompt": "Typed in Codex."});
    assert_eq!(rig.record("codex", "post", &typed).0, 0);
    let first = wait_for(10 * SECOND, "the typed prompt", || {
        prompts(&mut client, &workspace, session).into_iter().next()
    });
    assert!(first["summaryCode"].is_null(), "{first}");
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Please also update the docs.", "change": "h-deliver"}),
    );
    assert_eq!(sent["delivered"], "control", "{sent}");
    let pre = json!({"session_id": "thread-header-1", "hook_event_name": "PreToolUse", "cwd": rig.repo, "tool_name": "Bash", "tool_input": {"command": "ls"}, "tool_use_id": "call_1"});
    let (code, printed) = rig.record("codex", "pre", &pre);
    assert_eq!(code, 0);
    assert!(printed.contains("additionalContext"), "{printed}");
    let delivered = wait_for(10 * SECOND, "the delivered message", || {
        prompts(&mut client, &workspace, session)
            .into_iter()
            .find(|e| e["detail"]["text"] == "Please also update the docs.")
    });
    assert_eq!(delivered["detail"]["via"], "lemon");
    assert_eq!(delivered["summary"], "Prompt: Please also update the docs.");
    assert_eq!(
        delivered["summaryCode"],
        json!({
            "code": "summary.prompt.delivered",
            "args": {"text": "Please also update the docs."},
            "text": "Prompt: Please also update the docs."
        })
    );
}

#[test]
fn reverting_the_newest_episode_reads_reverted_by_you_until_a_newer_event() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"write": {"path": "notes.txt", "text": "one\n"}},
            {"result": "Wrote notes."},
            {"expect": "user"},
            {"result": "Looked again."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, episode) = start(&mut client, &workspace, "claude-code", "h-revert");
    let idle = client.wait_state(session, "idle", 15 * SECOND);
    assert_eq!(idle["session"]["now"]["text"]["code"], "now.done", "{idle}");
    let last = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 1000}),
    );
    let mut after = last["last"].as_i64().unwrap();
    loop {
        let page = client.ok(
            "journal.since",
            json!({"workspace": workspace, "after": after, "limit": 1000}),
        );
        let next = page["last"].as_i64().unwrap_or(after);
        if next == after {
            break;
        }
        after = next;
    }
    let preview = client.ok(
        "revert.preview",
        json!({"workspace": workspace, "target": {"kind": "episode", "episode": episode}}),
    );
    assert_eq!(preview["ok"], true, "{preview}");
    client.ok(
        "revert.apply",
        json!({"workspace": workspace, "preview": preview["id"], "digest": preview["digest"], "retire": [], "change": "h-revert-apply"}),
    );
    let shown = client.show(session);
    assert_eq!(
        shown["session"]["now"]["text"],
        json!({"code": "now.reverted", "args": {}, "text": "Undone by you"}),
        "{shown}"
    );
    // The agent session's row comes again through journal.since with that Now line.
    let page = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": after, "limit": 1000}),
    );
    let row = page["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == json!(session))
        .cloned()
        .unwrap_or_else(|| panic!("the reverted session is not in journal.since: {page}"));
    assert_eq!(row["now"]["text"]["code"], "now.reverted");
    // A newer event of the session ends it.
    client.ok(
        "session.send",
        json!({"session": session, "text": "Look again.", "change": "h-revert-2"}),
    );
    client.wait_state(session, "idle", 15 * SECOND);
    let shown = wait_for(10 * SECOND, "the newer Now line", || {
        let shown = client.show(session);
        (shown["session"]["now"]["text"]["code"] != "now.reverted").then_some(shown)
    });
    assert_eq!(
        shown["session"]["now"]["text"]["code"], "now.done",
        "{shown}"
    );
}
