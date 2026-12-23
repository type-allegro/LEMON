//! Usage of driven sessions (docs/extension.md sections 17.1 and 17.2): the tokens, cost, context
//! and billing that the stream of a driven Claude Code or Codex session reports reach the journal
//! once, whatever repeats (a message line printed twice, a thread's totals reported again, a
//! session resumed in a new process).
use super::support::*;
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);

fn start(client: &mut Client, workspace: &str, tool: &str) -> i64 {
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Begin", "change": "u-start"}),
    );
    started["session"].as_i64().unwrap()
}

/// The Usage of a session as usage.show answers it.
fn usage_of(client: &mut Client, workspace: &str, session: i64) -> Value {
    client.ok(
        "usage.show",
        json!({"workspace": workspace, "session": session}),
    )["usage"]
        .clone()
}

fn assert_tokens(usage: &Value, tokens: [i64; 5]) {
    let [input, output, cache_read, cache_write, reasoning] = tokens;
    assert_eq!(usage["input"], input, "{usage}");
    assert_eq!(usage["output"], output, "{usage}");
    assert_eq!(usage["cacheRead"], cache_read, "{usage}");
    assert_eq!(usage["cacheWrite"], cache_write, "{usage}");
    assert_eq!(usage["reasoning"], reasoning, "{usage}");
    assert_eq!(
        usage["total"],
        input + output + cache_read + cache_write,
        "{usage}"
    );
}

fn assert_cost(usage: &Value, usd: f64) {
    let cost = usage["costUsd"].as_f64().expect("a reported cost");
    assert!((cost - usd).abs() < 1e-9, "{usage}");
}

/// An assistant line of a message that is printed twice, with a usage the turn's result does not
/// cover (more output than the result reports), so that a second count would show.
fn repeated_message() -> Value {
    json!({
        "type": "assistant",
        "message": {
            "id": "msg_repeated", "type": "message", "role": "assistant",
            "model": "claude-haiku-5-5",
            "content": [{"type": "text", "text": "Noted."}],
            "usage": {"input_tokens": 3, "output_tokens": 5000, "cache_read_input_tokens": 100,
                      "cache_creation_input_tokens": 0}
        },
        "session_id": "{{session}}"
    })
}

#[test]
fn u1_claude_code_counts_every_message_and_turn_once_across_a_repeat_and_a_resume() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"}, {"text": "Working."}, {"result": "First done."},
            {"expect": "user"}, {"emit": repeated_message()}, {"emit": repeated_message()},
            {"result": "Second done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "claude-code");
    client.wait_state(session, "idle", 10 * SECOND);

    // One turn: the totals of its result, the recorded 12 / 1207 / 150154 / 14702 tokens.
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [12, 1207, 150_154, 14_702, 472]);
    assert_cost(&usage, 0.00504664);
    assert_eq!(usage["billing"], "subscription", "{usage}");
    assert_eq!(usage["reported"], true, "{usage}");
    assert_eq!(usage["contextWindow"], 1_000_000, "{usage}");
    // The last message's context: input and both caches.
    assert_eq!(usage["contextUsed"], 2 + 27_389 + 219, "{usage}");
    let models = usage["models"].as_array().unwrap();
    assert_eq!(models.len(), 1, "{usage}");
    assert_eq!(models[0]["model"], "claude-haiku-5-5", "{usage}");
    assert_eq!(models[0]["input"], 12, "{usage}");

    // A second turn whose message line is printed twice: its usage counts once, and the
    // result adds only what the messages did not carry.
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Next", "change": "u-send"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [24, 1207 + 5006, 300_308, 29_404, 944]);
    assert_cost(&usage, 0.010_093_28);

    // A resumed session is a new process with a new stream: its turn adds its own totals.
    client.ok(
        "session.stop",
        json!({"session": session, "change": "u-stop"}),
    );
    client.wait_state(session, "ended", 12 * SECOND);
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"result": "Third done."}]),
    );
    client.ok(
        "session.resume",
        json!({"session": session, "change": "u-resume"}),
    );
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [36, 1207 + 5006 + 1207, 450_462, 44_106, 1416]);
    assert_cost(&usage, 0.015_139_92);
    assert_eq!(usage["billing"], "subscription", "{usage}");
    assert_eq!(usage["models"].as_array().unwrap().len(), 1, "{usage}");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "u-stop2"}),
    );
}

#[test]
fn u2_claude_code_billing_follows_the_api_key_source_of_the_init_line() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"billing": "api"}, {"expect": "user"}, {"result": "Done."}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "claude-code");
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    assert_eq!(usage["billing"], "api", "{usage}");
    assert_tokens(&usage, [12, 1207, 150_154, 14_702, 472]);
    client.ok(
        "session.stop",
        json!({"session": session, "change": "u-stop"}),
    );
}

fn totals(input: i64, cached: i64, output: i64, reasoning: i64) -> Value {
    json!({"inputTokens": input, "cachedInputTokens": cached, "outputTokens": output,
           "reasoningOutputTokens": reasoning})
}

/// The totals of a sub-agent's thread, whose window is a smaller one.
fn helpers_tokens(total: Value, last: Value) -> Value {
    let whole = |mut tokens: Value| {
        tokens["cacheWriteInputTokens"] = json!(0);
        tokens["totalTokens"] = json!(
            tokens["inputTokens"].as_i64().unwrap() + tokens["outputTokens"].as_i64().unwrap()
        );
        tokens
    };
    json!({"emit": {"method": "thread/tokenUsage/updated", "params": {
        "threadId": "thread-helper", "turnId": "turn-helper", "tokenUsage": {
            "total": whole(total), "last": whole(last), "modelContextWindow": 128_000}}}})
}

/// Each thread counts its own total: those of a sub-agent and of the session interleave.
#[test]
fn u3_codex_counts_every_thread_with_its_own_total_and_shows_the_sessions_context() {
    let mut rig = Rig::new();
    let own = |total: Value| json!({"usage": {"total": total, "last": totals(1000, 400, 50, 10)}});
    let helper = |total: Value| helpers_tokens(total, totals(7000, 100, 5, 0));
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"}, {"text": "Working."},
            own(totals(1000, 400, 50, 10)),
            helper(totals(5000, 4000, 200, 5)),
            own(totals(2000, 800, 100, 20)),
            helper(totals(9000, 8000, 300, 5)),
            helper(totals(9000, 8000, 300, 5)),
            own(totals(3000, 1200, 150, 30)),
            {"result": "Done."},
            {"expect": "user"},
            own(totals(3000, 1200, 150, 30)),
            helper(totals(9500, 8000, 310, 5)),
            {"result": "Again."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "codex");
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    // 1800, 150, 1200 and 30 of the session's thread; 1000, 300, 8000 and 5 of the helper's.
    assert_tokens(&usage, [2800, 450, 9200, 0, 35]);
    assert_eq!(usage["contextWindow"], 258_400, "{usage}");
    assert_eq!(usage["contextUsed"], 1000, "{usage}");
    // The helper's thread goes on where it was. The last thing told is of it.
    client.ok(
        "session.send",
        json!({"session": session, "text": "Next", "change": "u-send"}),
    );
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [3300, 460, 9200, 0, 35]);
    assert_eq!(usage["contextUsed"], 1000, "{usage}");
}

#[test]
fn u3_codex_counts_the_threads_totals_once_across_a_repeat_and_a_resume() {
    let mut rig = Rig::new();
    let second = totals(2000, 800, 100, 20);
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"}, {"text": "Working."}, {"result": "First done."},
            {"expect": "user"}, {"text": "Again."},
            {"usage": {"total": second, "last": totals(1000, 400, 50, 10)}},
            {"usage": {"total": second, "last": totals(1000, 400, 50, 10)}},
            {"emit": {"method": "account/updated", "params": {"authMode": "apikey"}}},
            {"result": "Second done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "codex");
    client.wait_state(session, "idle", 10 * SECOND);

    // One turn: input is without the cached input, and account/read says a ChatGPT login.
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [600, 50, 400, 0, 10]);
    assert_eq!(usage["billing"], "subscription", "{usage}");
    assert_eq!(usage["reported"], true, "{usage}");
    assert_eq!(usage["contextWindow"], 258_400, "{usage}");
    assert_eq!(usage["contextUsed"], 1000, "{usage}");
    assert_eq!(usage["costUsd"], Value::Null, "{usage}");
    let models = usage["models"].as_array().unwrap();
    assert_eq!(models.len(), 1, "{usage}");
    assert_eq!(models[0]["model"], "gpt-6.3-astra", "{usage}");

    // The second turn reports the same totals twice: they count once. The account changed to an
    // API key meanwhile.
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Next", "change": "u-send"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [1200, 100, 800, 0, 20]);
    assert_eq!(usage["billing"], "api", "{usage}");

    // A resumed thread continues its totals in a new process: only the difference counts.
    client.ok(
        "session.stop",
        json!({"session": session, "change": "u-stop"}),
    );
    client.wait_state(session, "ended", 12 * SECOND);
    rig.scenario(
        "codex",
        json!([
            {"account": "apiKey"},
            {"expect": "user"},
            {"usage": {"total": totals(3000, 1200, 150, 30), "last": totals(1000, 400, 50, 10)}},
            {"result": "Third done."}
        ]),
    );
    client.ok(
        "session.resume",
        json!({"session": session, "change": "u-resume"}),
    );
    client.wait_state(session, "idle", 10 * SECOND);
    let usage = usage_of(&mut client, &workspace, session);
    assert_tokens(&usage, [1800, 150, 1200, 0, 30]);
    assert_eq!(usage["billing"], "api", "{usage}");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "u-stop2"}),
    );
}
