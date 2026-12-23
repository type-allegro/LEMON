//! A message that did not reach the agent says so where it stands (docs/extension.md section 7.1):
//! its prompt event carries the code, and what may have arrived is never sent twice.
use super::support::*;
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);
const NOT_DELIVERED: &str = "summary.prompt.notDelivered";
const UNKNOWN: &str = "summary.prompt.deliveryUnknown";

fn started(client: &mut Client, workspace: &str, tool: &str) -> i64 {
    client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go on", "change": "v-start"}),
    )["session"]
        .as_i64()
        .unwrap()
}

/// The code of the prompt event with `text`, once it has one. A page that begins after the event
/// changed names it again: its last row is what it is now.
fn code_of(client: &mut Client, workspace: &str, text: &str) -> Option<String> {
    let events = client.events(workspace);
    let found: Vec<&Value> = events
        .iter()
        .filter(|e| e["kind"] == "prompt" && e["detail"]["text"] == text)
        .collect();
    let event = found
        .last()
        .unwrap_or_else(|| panic!("no {text}: {events:?}"));
    assert!(
        found.iter().all(|e| e["id"] == event["id"]),
        "one event of {text}: {events:?}"
    );
    event["summaryCode"]["code"].as_str().map(str::to_owned)
}

fn refused_with(error: &Value) -> &str {
    error["data"]["coded"]["code"].as_str().unwrap_or("")
}

/// How often the agent got `text`; the first message has the decisions of the project before it.
fn received(rig: &Rig, text: &str) -> usize {
    rig.traffic("in")
        .iter()
        .filter(|m| {
            [&m["params"]["input"][0]["text"], &m["message"]["content"]]
                .iter()
                .any(|sent| sent.as_str().is_some_and(|sent| sent.ends_with(text)))
        })
        .count()
}

#[test]
fn a_codex_steer_without_an_answer_is_not_sent_again_and_says_that_its_delivery_is_unknown() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"silent": "turn/steer"}, {"expect": "user"}, {"sleep": 25_000}, {"result": "Done."}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "running", 10 * SECOND);
    let send = json!({"session": session, "text": "Use tabs.", "change": "v-steer"});
    let error = client.error("session.send", send.clone());
    assert_eq!(
        refused_with(&error),
        "session.refused.unanswered",
        "{error}"
    );
    assert_eq!(received(&rig, "Use tabs."), 1, "one steer, no turn");
    assert_eq!(
        code_of(&mut client, &workspace, "Use tabs.").as_deref(),
        Some(UNKNOWN)
    );
    // The same change again is answered from what is stored: nothing goes to the agent.
    assert_eq!(client.error("session.send", send), error);
    assert_eq!(received(&rig, "Use tabs."), 1);
    assert_eq!(client.process_state(session), "running", "its turn goes on");
}

#[test]
fn a_late_answer_to_a_steer_ends_the_doubt() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"silent": "turn/steer", "ms": 17_000},
            {"expect": "user"}, {"sleep": 40_000}, {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "running", 10 * SECOND);
    client.error(
        "session.send",
        json!({"session": session, "text": "Use tabs.", "change": "v-late"}),
    );
    assert_eq!(
        code_of(&mut client, &workspace, "Use tabs.").as_deref(),
        Some(UNKNOWN)
    );
    wait_for(10 * SECOND, "the late answer", || {
        code_of(&mut client, &workspace, "Use tabs.")
            .is_none()
            .then_some(())
    });
}

/// Codex ends without an answer to the message: it says so, and the session takes it again.
#[test]
fn a_codex_that_ends_before_it_answers_leaves_its_message_undelivered() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"silent": "turn/steer"}, {"expect": "user"}, {"sleep": 2500}, {"exit": 1}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "running", 10 * SECOND);
    let error = client.error(
        "session.send",
        json!({"session": session, "text": "Use tabs.", "change": "v-gone"}),
    );
    assert_eq!(
        refused_with(&error),
        "session.refused.undelivered",
        "{error}"
    );
    client.wait_state(session, "failed", 5 * SECOND);
    assert_eq!(
        code_of(&mut client, &workspace, "Use tabs.").as_deref(),
        Some(NOT_DELIVERED)
    );
    // Sent again, it resumes the session with these words.
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    let again = client.ok(
        "session.send",
        json!({"session": session, "text": "Use tabs, please.", "change": "v-again"}),
    );
    assert_eq!(again["delivered"], "resumed", "{again}");
    client.wait_state(session, "idle", 10 * SECOND);
    assert_eq!(code_of(&mut client, &workspace, "Use tabs, please."), None);
}

/// Claude Code reads the message only when its turn begins: a process that ends before that never
/// had it.
#[test]
fn a_claude_code_that_ends_before_its_turn_leaves_its_message_undelivered() {
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"exit": 3}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.rpc(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Go on", "change": "v-claude"}),
    );
    if let Ok(started) = started {
        client.wait_state(started["session"].as_i64().unwrap(), "failed", 10 * SECOND);
    }
    wait_for(5 * SECOND, "the message that did not arrive", || {
        (code_of(&mut client, &workspace, "Go on").as_deref() == Some(NOT_DELIVERED)).then_some(())
    });
}

/// A message that was taken carries no such code, whatever happens to the process later.
#[test]
fn a_message_the_agent_took_stays_delivered_when_its_process_ends() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"text": "Working."}, {"exit": 1}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    client.wait_state(session, "failed", 10 * SECOND);
    assert_eq!(code_of(&mut client, &workspace, "Go on"), None);
}

/// The first turn that Codex never confirms: LEMON ends it, and its message was not taken.
#[test]
fn a_start_whose_first_turn_gets_no_answer_fails_with_its_message_undelivered() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"silent": "turn/start"}, {"expect": "user"}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    client.error(
        "session.start",
        json!({"workspace": workspace, "tool": "codex", "mode": "direct", "prompt": "Go on", "change": "v-first"}),
    );
    let list = client.ok("session.list", json!({"workspace": workspace}));
    let session = &list["sessions"][0];
    assert_eq!(session["process"]["state"], "failed", "{session}");
    assert_eq!(
        session["process"]["error"]["code"],
        "session.error.protocol"
    );
    assert_eq!(
        code_of(&mut client, &workspace, "Go on").as_deref(),
        Some(NOT_DELIVERED)
    );
    assert_eq!(received(&rig, "Go on"), 1);
}
