//! O16 and U5: one model call told by the stream, the transcript and telemetry counts once
//! (docs/extension.md section 17.2). The fixture holds the usage of three turns of a real driven
//! Claude Code session: what the stream told of each message, the telemetry of the requests in the
//! order it arrived, the running totals of each result, and what Claude Code itself had counted
//! when it ended.
use super::support::*;
use lemonade_host::{
    otlp::Otlp,
    usage::{
        claude::{self, Stream, message_usage},
        codex::{self, Snapshot},
        store::{Extras, record_call},
    },
};
use serde_json::{Value, json};

const REAL: &str = include_str!("fixtures/claude-code-2.1.354-three-turns.jsonl");

/// The lines of the fixture. The last one holds the agent's own totals.
fn real() -> (Vec<Value>, Value) {
    let mut lines: Vec<Value> = REAL
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let truth = lines.pop().unwrap();
    assert_eq!(truth["channel"], "truth");
    (
        lines,
        truth["line"]["modelUsage"]["claude-sonnet-5-6"].clone(),
    )
}

fn is(line: &Value, channel: &str) -> bool {
    line["channel"] == channel
}

struct Fed {
    rig: Rig,
    receiver: Otlp,
    session: i64,
    stream: Stream,
}

impl Fed {
    fn new(actor: &str) -> Fed {
        let rig = Rig::new();
        let session = rig.session(actor, "session-1");
        let receiver = rig.receiver();
        Fed {
            rig,
            receiver,
            session,
            stream: Stream::new(),
        }
    }

    fn stream(&mut self, line: &Value) {
        let at = T0 + line["ms"].as_i64().unwrap();
        for update in self.stream.line(&line["line"]) {
            self.rig
                .query(|c| claude::apply(c, self.session, at, &update).unwrap());
        }
    }

    /// The assistant message as the transcript holds it: with its whole output.
    fn transcript(&self, line: &Value, output: i64) {
        let mut message = line["line"].clone();
        message["message"]["usage"]["output_tokens"] = json!(output);
        let found = message_usage(&message).unwrap();
        let at = T0 + line["ms"].as_i64().unwrap();
        self.rig.query(|c| {
            record_call(
                c,
                self.session,
                at,
                "transcript",
                &found.id,
                &found.inc,
                &Extras::default(),
            )
            .unwrap()
        });
    }

    fn telemetry(&self, line: &Value) {
        let body = &line["line"];
        let mut attributes: Vec<Value> =
            vec![double("cost_usd", body["cost_usd"].as_f64().unwrap())];
        for key in ["session.id", "request_id", "model"] {
            attributes.push(string(key, body[key].as_str().unwrap()));
        }
        for key in [
            "input_tokens",
            "output_tokens",
            "cache_read_tokens",
            "cache_creation_tokens",
        ] {
            attributes.push(int(key, body[key].as_i64().unwrap()));
        }
        self.logs(vec![record(
            "claude_code.api_request",
            T0 + line["ms"].as_i64().unwrap(),
            attributes,
        )]);
    }

    fn logs(&self, records: Vec<Value>) {
        let batch = logs(vec![string("service.name", "agent")], records);
        let reply = post(self.receiver.port(), "logs", self.receiver.token(), &batch);
        assert_eq!(reply.status, 200);
    }

    /// `[input, output, cacheRead, cacheWrite, reasoning]`.
    fn tokens(&self) -> [i64; 5] {
        let usage = self.rig.show(self.session);
        ["input", "output", "cacheRead", "cacheWrite", "reasoning"]
            .map(|key| usage[key].as_i64().unwrap())
    }

    fn cost(&self) -> f64 {
        self.rig.show(self.session)["costUsd"].as_f64().unwrap()
    }

    fn is_at(&self, model_usage: &Value, case: &str) {
        let told = [
            "inputTokens",
            "outputTokens",
            "cacheReadInputTokens",
            "cacheCreationInputTokens",
            "thinkingTokens",
        ]
        .map(|key| model_usage[key].as_i64().unwrap());
        assert_eq!(self.tokens(), told, "{case}");
        let cost = model_usage["costUSD"].as_f64().unwrap();
        assert!((self.cost() - cost).abs() < 1e-6, "{case}: {}", self.cost());
    }
}

/// The output of each message at its end, from the telemetry of its request.
fn output_of(lines: &[Value], message: &Value) -> i64 {
    let id = message["line"]["message"]["id"].as_str().unwrap();
    let request = id.replace("msg_", "req_");
    lines
        .iter()
        .find(|l| is(l, "telemetry") && l["line"]["request_id"] == request.as_str())
        .map_or_else(
            || message["line"]["message"]["usage"]["output_tokens"].clone(),
            |l| l["line"]["output_tokens"].clone(),
        )
        .as_i64()
        .unwrap()
}

/// O16. As the host met them: after every result the session holds what the agent counted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o16_a_real_driven_session_comes_to_the_agents_own_totals() {
    let (lines, truth) = real();
    let mut fed = Fed::new("claude-code");
    for line in &lines {
        if is(line, "telemetry") {
            fed.telemetry(line);
        } else {
            fed.stream(line);
        }
        if line["line"]["type"] == "result" {
            let told = &line["line"]["modelUsage"]["claude-sonnet-5-6"];
            fed.is_at(told, line["line"]["uuid"].as_str().unwrap());
        }
    }
    fed.is_at(&truth, "the end");
}

/// During a turn the output of an answered call is its whole output, not the count of its start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o16_telemetry_completes_the_output_while_the_turn_runs() {
    let (lines, _) = real();
    let mut fed = Fed::new("claude-code");
    // msg_01 and msg_02 of the stream, then their requests.
    for line in lines.iter().take(2) {
        fed.stream(line);
    }
    assert_eq!(fed.tokens()[1], 50);
    for line in lines.iter().filter(|l| is(l, "telemetry")).take(2) {
        fed.telemetry(line);
        fed.telemetry(line);
    }
    assert_eq!(
        fed.tokens(),
        [4, 151 + 215, 13_450 + 27_319, 13_869 + 9_048, 0]
    );
    assert!((fed.cost() - 0.099_412_9).abs() < 1e-9, "{}", fed.cost());
}

/// The order in which the channels tell a call does not matter, nor does a channel that is not
/// there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o16_the_order_of_the_channels_does_not_change_the_sum() {
    let (lines, truth) = real();
    let telemetry: Vec<&Value> = lines.iter().filter(|l| is(l, "telemetry")).collect();
    let stream: Vec<&Value> = lines.iter().filter(|l| !is(l, "telemetry")).collect();

    let mut alone = Fed::new("claude-code");
    stream.iter().for_each(|line| alone.stream(line));
    alone.is_at(&truth, "no telemetry");

    let mut late = Fed::new("claude-code");
    stream.iter().for_each(|line| late.stream(line));
    telemetry.iter().for_each(|line| late.telemetry(line));
    late.is_at(&truth, "telemetry after the end");

    let mut early = Fed::new("claude-code");
    // The process begins before its first request.
    early.stream(&json!({"ms": 0, "line": {"type": "system", "subtype": "init"}}));
    telemetry.iter().for_each(|line| early.telemetry(line));
    stream.iter().for_each(|line| early.stream(line));
    early.is_at(&truth, "telemetry before the messages");
}

/// A session seen through hooks: the transcript has each message whole, telemetry the requests.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn u5_the_transcript_and_telemetry_of_a_real_session_count_once() {
    let (lines, truth) = real();
    let messages: Vec<&Value> = lines
        .iter()
        .filter(|l| l["line"]["type"] == "assistant")
        .collect();
    let telemetry: Vec<&Value> = lines.iter().filter(|l| is(l, "telemetry")).collect();
    let whole = |fed: &Fed| {
        for message in &messages {
            fed.transcript(message, output_of(&lines, message));
        }
    };
    // Two requests of the session have no telemetry, so their output is that of their start.
    let output: i64 = messages.iter().map(|m| output_of(&lines, m)).sum();
    let told = [
        truth["inputTokens"].as_i64().unwrap(),
        output,
        truth["cacheReadInputTokens"].as_i64().unwrap(),
        truth["cacheCreationInputTokens"].as_i64().unwrap(),
        0,
    ];

    let after = Fed::new("claude-code");
    whole(&after);
    telemetry.iter().for_each(|line| after.telemetry(line));
    assert_eq!(after.tokens(), told, "telemetry last");

    let before = Fed::new("claude-code");
    telemetry.iter().for_each(|line| before.telemetry(line));
    whole(&before);
    whole(&before);
    assert_eq!(before.tokens(), told, "telemetry first");
}

const MODEL: &str = "claude-sonnet-5-6";

/// `[input, output, cache read, cache write]` of a message as the stream or a transcript tells it.
fn message(ms: i64, id: &str, counts: [i64; 4]) -> Value {
    json!({"ms": ms, "line": {"type": "assistant", "session_id": "session-1",
        "message": {"id": id, "model": MODEL, "usage": {
            "input_tokens": counts[0], "output_tokens": counts[1],
            "cache_read_input_tokens": counts[2], "cache_creation_input_tokens": counts[3]}}}})
}

fn request(ms: i64, id: &str, model: &str, counts: [i64; 4], cost: f64) -> Value {
    json!({"ms": ms, "line": {"session.id": "session-1", "request_id": id, "model": model,
        "input_tokens": counts[0], "output_tokens": counts[1], "cache_read_tokens": counts[2],
        "cache_creation_tokens": counts[3], "cost_usd": cost}})
}

fn model_usage(counts: [i64; 5], cost: f64) -> Value {
    json!({"inputTokens": counts[0], "outputTokens": counts[1], "cacheReadInputTokens": counts[2],
        "cacheCreationInputTokens": counts[3], "thinkingTokens": counts[4], "costUSD": cost})
}

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

/// The transcript tells the whole output and no cost; the request of the same call brings it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn u5_a_message_told_whole_gets_its_cost_from_the_request() {
    let mut told = message(0, "msg_1", [2, 300, 1000, 200]);
    // Only the message says how long its cache write is kept.
    told["line"]["message"]["usage"]["cache_creation"] =
        json!({"ephemeral_5m_input_tokens": 0, "ephemeral_1h_input_tokens": 200});
    let asked = request(900, "req_1", MODEL, [2, 300, 1000, 200], 0.0125);
    for early in [false, true] {
        let fed = Fed::new("claude-code");
        if early {
            fed.telemetry(&asked);
        }
        fed.transcript(&told, 300);
        fed.telemetry(&asked);
        assert_eq!(fed.tokens(), [2, 300, 1000, 200, 0], "early: {early}");
        assert!(near(fed.cost(), 0.0125), "early: {early}: {}", fed.cost());
        // One call is one row, and its event says what the row holds.
        let rows = fed.rig.count("SELECT COUNT(*) FROM usage_events");
        assert_eq!(rows, 1, "early: {early}");
        let detail: String = fed.rig.query(|c| {
            c.query_row("SELECT detail FROM events WHERE kind='usage'", [], |r| {
                r.get(0)
            })
            .unwrap()
        });
        let detail: Value = serde_json::from_str(&detail).unwrap();
        assert_eq!(detail["output"], 300);
        assert_eq!(detail["costUsd"], 0.0125);
        assert_eq!(detail["cacheWrite1h"], 200, "early: {early}");
        let usage = fed.rig.show(fed.session);
        assert_eq!(usage["cacheWrite1h"], 200, "early: {early}");
        assert_eq!(usage["cacheWrite5m"], 0, "early: {early}");
    }
}

/// The transcript of a driven session can be read later, by an import for one: what the running
/// totals hold counts once, whatever the stream showed of it. What the person did with the session
/// in a terminal, before the process or after its totals, is not in them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn u5_a_transcript_adds_no_call_the_running_totals_hold() {
    let mut fed = Fed::new("claude-code");
    let shown = message(10_000, "msg_1", [2, 3, 1000, 200]);
    fed.stream(&shown);
    // A subagent's call is in the totals, and the stream did not show it.
    let totals = json!({MODEL: model_usage([52, 420, 3000, 500, 0], 0.02)});
    fed.stream(
        &json!({"ms": 20_000, "line": {"type": "result", "session_id": "session-1",
        "uuid": "r1", "total_cost_usd": 0.02, "modelUsage": totals}}),
    );
    let held = [52, 420, 3000, 500, 0];
    assert_eq!(fed.tokens(), held);
    fed.transcript(&shown, 300);
    fed.transcript(&message(15_000, "msg_2", [50, 3, 2000, 300]), 120);
    assert_eq!(fed.tokens(), held);
    assert!(near(fed.cost(), 0.02), "{}", fed.cost());

    fed.transcript(&message(1_000, "msg_0", [5, 3, 100, 10]), 20);
    fed.telemetry(&request(1_100, "req_0", MODEL, [5, 20, 100, 10], 0.001));
    fed.transcript(&message(90_000, "msg_3", [6, 3, 4000, 40]), 30);
    assert_eq!(fed.tokens(), [63, 470, 7100, 550, 0]);
    assert!(near(fed.cost(), 0.021), "{}", fed.cost());
}

/// Two calls can have the same input and caches: one message stands for one request.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn u5_two_calls_with_the_same_counts_are_two_calls() {
    let messages = [
        message(0, "msg_1", [2, 3, 1000, 200]),
        message(40_000, "msg_2", [2, 3, 1000, 200]),
    ];
    let requests = [
        request(39_000, "req_1", MODEL, [2, 300, 1000, 200], 0.0125),
        request(41_000, "req_2", MODEL, [2, 20, 1000, 200], 0.004),
    ];
    // 0 and 1 are the messages, 2 and 3 the requests.
    for order in [
        [0, 1, 2, 3],
        [2, 3, 0, 1],
        [0, 2, 1, 3],
        [2, 0, 3, 1],
        [1, 3, 2, 0],
    ] {
        for whole in [false, true] {
            let mut fed = Fed::new("claude-code");
            for n in order {
                match n {
                    0 | 1 if whole => fed.transcript(&messages[n], [300, 20][n]),
                    0 | 1 => fed.stream(&messages[n]),
                    _ => fed.telemetry(&requests[n - 2]),
                }
            }
            for request in &requests {
                fed.telemetry(request);
            }
            let case = format!("{order:?}, whole: {whole}");
            assert_eq!(fed.tokens(), [4, 320, 2000, 400, 0], "{case}");
            assert!(near(fed.cost(), 0.0165), "{case}: {}", fed.cost());
        }
    }
}

/// The agent's clock and the host's are read apart: a request of a turn can be dated after the
/// result that holds it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o16_a_request_dated_after_the_totals_that_hold_it_adds_nothing() {
    let helper = "claude-haiku-5-5";
    let mut fed = Fed::new("claude-code");
    fed.stream(&message(1_000, "msg_1", [2, 3, 1000, 200]));
    let first = json!({MODEL: model_usage([2, 300, 1000, 200, 40], 0.0125),
        // Two calls of a helper that the stream does not show.
        helper: model_usage([900, 60, 0, 0, 0], 0.001)});
    fed.stream(
        &json!({"ms": 5_000, "line": {"type": "result", "session_id": "session-1",
        "uuid": "r1", "total_cost_usd": 0.0135, "modelUsage": first}}),
    );
    let held = [902, 360, 1000, 200, 40];
    assert_eq!(fed.tokens(), held);
    fed.telemetry(&request(5_010, "req_1", MODEL, [2, 300, 1000, 200], 0.0125));
    fed.telemetry(&request(5_011, "req_2", helper, [500, 40, 0, 0], 0.0006));
    fed.telemetry(&request(5_012, "req_3", helper, [400, 20, 0, 0], 0.0004));
    assert_eq!(fed.tokens(), held);
    assert!(near(fed.cost(), 0.0135), "{}", fed.cost());

    // The next turn counts again, and its result ends at the agent's own totals.
    fed.stream(&message(8_000, "msg_2", [2, 2, 1200, 30]));
    fed.telemetry(&request(9_000, "req_4", MODEL, [2, 160, 1200, 30], 0.006));
    fed.telemetry(&request(9_100, "req_5", helper, [100, 5, 0, 0], 0.0002));
    assert_eq!(fed.tokens(), [1004, 525, 2200, 230, 40]);
    assert!(near(fed.cost(), 0.0197), "{}", fed.cost());
    let second = json!({MODEL: model_usage([4, 460, 2200, 230, 60], 0.0185),
        helper: model_usage([1000, 65, 0, 0, 0], 0.0012)});
    fed.stream(
        &json!({"ms": 9_500, "line": {"type": "result", "session_id": "session-1",
        "uuid": "r2", "total_cost_usd": 0.0197, "modelUsage": second}}),
    );
    assert_eq!(fed.tokens(), [1004, 525, 2200, 230, 60]);
    assert!(near(fed.cost(), 0.0197), "{}", fed.cost());
    // What a result adds without tokens belongs to a call: no row says that nothing was used.
    let empty = "SELECT COUNT(*) FROM usage_events WHERE input+output+cache_read+cache_write=0";
    assert_eq!(fed.rig.count(empty), 0);
}

/// A result line of an old version names no model: the turn's own numbers hold what telemetry told
/// during the turn as well.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o16_a_result_without_models_holds_the_requests_of_its_turn() {
    let mut fed = Fed::new("claude-code");
    for (turn, cost) in [(1, 0.01), (2, 0.016)] {
        let ms = turn * 10_000;
        fed.stream(&message(ms, &format!("msg_{turn}"), [2, 3, 1000, 200]));
        let id = format!("req_{turn}");
        fed.telemetry(&request(ms + 500, &id, MODEL, [2, 30, 1000, 200], 0.005));
        fed.stream(
            &json!({"ms": ms + 900, "line": {"type": "result", "session_id": "session-1",
            "uuid": format!("r{turn}"), "total_cost_usd": cost, "usage": {
                "input_tokens": 2, "output_tokens": 30, "cache_read_input_tokens": 1000,
                "cache_creation_input_tokens": 200,
                "output_tokens_details": {"thinking_tokens": 5}}}}),
        );
        assert_eq!(
            fed.tokens(),
            [2 * turn, 30 * turn, 1000 * turn, 200 * turn, 5 * turn]
        );
        assert!(near(fed.cost(), cost), "{}", fed.cost());
    }
}

fn thread_total(input: i64, output: i64, cached: i64, reasoning: i64) -> Snapshot {
    codex::from_update(&json!({"tokenUsage": {
        "total": {"inputTokens": input, "cachedInputTokens": cached, "outputTokens": output,
                  "reasoningOutputTokens": reasoning},
        "last": {"inputTokens": input}, "modelContextWindow": 258_400}}))
    .unwrap()
}

fn codex_request(at: i64, input: i64, output: i64, cached: i64, reasoning: i64) -> Value {
    record(
        "codex.sse_event",
        at,
        vec![
            string("conversation.id", "session-1"),
            string("event.kind", "response.completed"),
            string("model", "gpt-5.5"),
            int("input_token_count", input),
            int("output_token_count", output),
            int("cached_token_count", cached),
            int("reasoning_token_count", reasoning),
        ],
    )
}

/// A driven Codex session: its running totals hold each request that telemetry reports, whether the
/// report comes before or after them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o16_a_codex_request_is_in_the_totals_of_its_thread() {
    for early in [false, true] {
        let fed = Fed::new("codex");
        let calls = [
            (
                T0 + 1_000,
                codex_request(T0 + 1_000, 500, 60, 100, 12),
                thread_total(500, 60, 100, 12),
            ),
            (
                T0 + 9_000,
                codex_request(T0 + 9_000, 700, 40, 560, 0),
                thread_total(1200, 100, 660, 12),
            ),
        ];
        for (at, request, total) in calls {
            let totals = || {
                fed.rig.query(|c| {
                    codex::apply(
                        c,
                        fed.session,
                        at + 5,
                        "stream",
                        &total,
                        Some("gpt-5.5"),
                        None,
                    )
                    .unwrap()
                });
            };
            if early {
                fed.logs(vec![request]);
                totals();
            } else {
                totals();
                fed.logs(vec![request]);
            }
        }
        assert_eq!(fed.tokens(), [540, 100, 660, 0, 12], "early: {early}");
    }
}
