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

/// How each turn of `session` stands, the first one first.
fn turns(client: &mut Client, session: i64) -> Vec<String> {
    let shown = client.show(session);
    let all = shown["episodes"].as_array().unwrap().iter();
    all.map(|e| e["state"].as_str().unwrap().to_owned())
        .collect()
}

/// What each episode of `session` is work for, by the words of its instruction, and how it stands.
fn work(client: &mut Client, workspace: &str, session: i64) -> Vec<(String, String)> {
    let events = client.events(workspace);
    let words = |id: &Value| {
        let event = events.iter().find(|e| &e["id"] == id).unwrap();
        event["detail"]["text"].as_str().unwrap().to_owned()
    };
    let shown = client.show(session);
    let all = shown["episodes"].as_array().unwrap().iter();
    all.map(|e| {
        (
            words(&e["instruction"]),
            e["state"].as_str().unwrap().to_owned(),
        )
    })
    .collect()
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

/// Codex begins with a message only after LEMON has stopped waiting for that. The message is in doubt until
/// then, and its turn ends like any other.
#[test]
fn a_turn_that_begins_after_its_limit_is_the_work_of_its_message() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"}, {"result": "Done."},
            {"expect": "user"}, {"sleep": 2_000}, {"result": "Done again."},
            // The first request of this method is `Go on`.
            {"silent": "turn/start", "after": 1, "ms": 17_000}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "idle", 10 * SECOND);
    let error = client.error(
        "session.send",
        json!({"session": session, "text": "Use tabs.", "change": "v-late"}),
    );
    assert_eq!(
        refused_with(&error),
        "session.refused.unanswered",
        "{error}"
    );
    let of = |words: &str, state: &str| (words.to_owned(), state.to_owned());
    let first = of("Go on", "done");
    let doubt = code_of(&mut client, &workspace, "Use tabs.");
    assert_eq!(doubt.as_deref(), Some(UNKNOWN));
    assert_eq!(
        work(&mut client, &workspace, session),
        [first.clone(), of("Use tabs.", "interrupted")]
    );
    client.wait_state(session, "running", 10 * SECOND);
    assert_eq!(code_of(&mut client, &workspace, "Use tabs."), None);
    assert_eq!(
        work(&mut client, &workspace, session),
        [first.clone(), of("Use tabs.", "running")]
    );
    client.wait_state(session, "idle", 10 * SECOND);
    assert_eq!(
        work(&mut client, &workspace, session),
        [first, of("Use tabs.", "done")]
    );
}

/// The person writes again to a Codex that has not begun with their message. Another process goes on with
/// the conversation and has the new message alone: nothing is done twice.
#[test]
fn a_message_after_one_in_doubt_goes_to_a_new_process() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"}, {"result": "Done."},
            {"expect": "user"}, {"result": "Never."},
            {"silent": "turn/start", "after": 1}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "idle", 10 * SECOND);
    let first = client.show(session)["session"]["process"]["pid"].clone();
    client.error(
        "session.send",
        json!({"session": session, "text": "Use tabs.", "change": "v-doubt"}),
    );
    assert_eq!(
        code_of(&mut client, &workspace, "Use tabs.").as_deref(),
        Some(UNKNOWN)
    );
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"result": "Done again."}]),
    );
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Use spaces.", "change": "v-again"}),
    );
    assert_eq!(sent["delivered"], "resumed", "{sent}");
    client.wait_state(session, "idle", 10 * SECOND);
    assert_ne!(client.show(session)["session"]["process"]["pid"], first);
    let of = |words: &str, state: &str| (words.to_owned(), state.to_owned());
    assert_eq!(
        work(&mut client, &workspace, session),
        [
            of("Go on", "done"),
            of("Use tabs.", "interrupted"),
            of("Use spaces.", "done")
        ]
    );
    assert_eq!(
        code_of(&mut client, &workspace, "Use tabs.").as_deref(),
        Some(NOT_DELIVERED)
    );
    assert_eq!(code_of(&mut client, &workspace, "Use spaces."), None);
    assert_eq!(received(&rig, "Use spaces."), 1);
}

/// Codex refuses a message after LEMON has stopped waiting for its answer. The turn it was written into
/// ends after `works` ms. How the work of the session stands then.
fn refused_late(works: u64) -> Vec<(String, String)> {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"refuse": "turn/steer", "ms": 17_000},
            {"expect": "user"}, {"sleep": works}, {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "running", 10 * SECOND);
    client.error(
        "session.send",
        json!({"session": session, "text": "Use tabs.", "change": "v-refused"}),
    );
    wait_for(10 * SECOND, "the late refusal", || {
        (code_of(&mut client, &workspace, "Use tabs.").as_deref() == Some(NOT_DELIVERED))
            .then_some(())
    });
    work(&mut client, &workspace, session)
}

/// A message that is refused began no turn: the one it was written into goes on.
#[test]
fn a_turn_goes_on_after_a_message_that_is_refused_late() {
    let of = |state: &str| ("Go on".to_owned(), state.to_owned());
    assert_eq!(refused_late(60_000), [of("done"), of("running")]);
}

#[test]
fn a_message_that_is_refused_after_the_turn_takes_nothing_from_its_end() {
    let of = |state: &str| ("Go on".to_owned(), state.to_owned());
    assert_eq!(refused_late(16_000), [of("done"), of("done")]);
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
    // The turn it was written into was cut there: the message did not end it well.
    assert_eq!(turns(&mut client, session), ["interrupted", "interrupted"]);
    let all = work(&mut client, &workspace, session);
    assert!(all.iter().all(|(words, _)| words == "Go on"), "{all:?}");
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

/// A conversation that never began is told what it was begun for, and then the message that starts it.
/// What did not arrive in between is with the person: the same words are told once, others not at all.
#[test]
fn the_first_message_that_arrives_comes_after_what_the_session_was_begun_for() {
    for (then, rest) in [
        ("Use tabs.", "\n\nUse tabs."),
        ("Use spaces.", "\n\nUse spaces."),
        ("Go on", ""),
    ] {
        let told = told_after_a_lost_message(then);
        let [told] = &told[..] else {
            panic!("{told:?}");
        };
        let told = told.as_str().unwrap();
        // What LEMON says itself comes first, as at the start of every conversation.
        let (known, after) = told.split_once("\n\nGo on").expect(told);
        assert!(known.starts_with("When you assume something"), "{told}");
        assert_eq!(after, rest, "{told}");
    }
}

/// What Claude Code gets when it could not begin, neither with `Go on` nor with `Use tabs.`, and the
/// person writes `then`.
fn told_after_a_lost_message(then: &str) -> Vec<Value> {
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"exit": 3}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let _ = client.rpc(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Go on", "change": "v-0"}),
    );
    let list = client.ok("session.list", json!({"workspace": workspace}));
    let session = list["sessions"][0]["id"].as_i64().unwrap();
    client.wait_state(session, "failed", 10 * SECOND);
    let _ = client.rpc(
        "session.send",
        json!({"session": session, "text": "Use tabs.", "change": "v-1"}),
    );
    client.wait_state(session, "failed", 10 * SECOND);
    rig.scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
    let before = rig.traffic("in").len();
    client.ok(
        "session.send",
        json!({"session": session, "text": then, "change": "v-2"}),
    );
    client.wait_state(session, "idle", 10 * SECOND);
    (rig.traffic("in").into_iter().skip(before))
        .map(|m| m["message"]["content"].clone())
        .filter(Value::is_string)
        .collect()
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

/// The end of a session says what its program failed with, and nothing of a stop.
#[test]
fn the_end_says_with_what_its_program_failed() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"text": "Working."}, {"exit": 3}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    client.wait_state(session, "failed", 10 * SECOND);
    let end = |client: &mut Client, session: i64| {
        let events = client.events(&workspace);
        let is_end = |e: &&Value| {
            e["session"] == session && e["kind"] == "session" && e["detail"]["phase"] == "end"
        };
        let all: Vec<&Value> = events.iter().filter(is_end).collect();
        assert_eq!(all.len(), 1, "one end: {events:?}");
        all[0]["detail"].clone()
    };
    let error = end(&mut client, session)["error"].clone();
    assert_eq!(error["code"], "session.error.exited", "{error}");
    assert_eq!(error["args"]["code"], "3", "{error}");

    rig.scenario("claude", json!([{"expect": "user"}, {"sleep": 60_000}]));
    let waiting = |client: &mut Client, change: &str| {
        let session = client.ok(
            "session.start",
            json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Wait", "change": change}),
        )["session"]
            .as_i64()
            .unwrap();
        client.wait_state(session, "running", 10 * SECOND);
        session
    };
    #[cfg(unix)]
    {
        let killed = waiting(&mut client, "v-killed");
        let pid = &client.show(killed)["session"]["process"]["pid"];
        let kill = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status();
        assert!(kill.unwrap().success());
        client.wait_state(killed, "failed", 10 * SECOND);
        let error = end(&mut client, killed)["error"].clone();
        assert_eq!(error["code"], "session.error.killed", "{error}");
        assert_eq!(error["text"], "Claude Code ended unexpectedly.", "{error}");
    }
    let stopped = waiting(&mut client, "v-other");
    client.ok(
        "session.stop",
        json!({"session": stopped, "change": "v-stop"}),
    );
    client.wait_state(stopped, "ended", 15 * SECOND);
    let detail = end(&mut client, stopped);
    assert!(detail.get("error").is_none(), "{detail}");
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
