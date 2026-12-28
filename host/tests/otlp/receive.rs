//! O9 to O13: what the receiver accepts, refuses and stores.
use super::{
    support::*,
    zone::{SEOUL, in_zone},
};
use lemonade_host::otlp::{self, Otlp};
use serde_json::{Value, json};
use std::{fs, io::Write, net::TcpListener, sync::Arc};

fn api_request(at: i64, request: Option<&str>, input: i64, output: i64) -> Value {
    let mut attributes = vec![
        string("model", "claude-opus-5-6"),
        int("input_tokens", input),
        int("output_tokens", output),
        int("cache_read_tokens", 300),
        int("cache_creation_tokens", 20),
        double("cost_usd", 0.0125),
    ];
    if let Some(id) = request {
        attributes.push(string("request_id", id));
    }
    record("claude_code.api_request", at, attributes)
}

fn claude_logs(session: &str, records: Vec<Value>) -> Value {
    logs(
        vec![
            string("service.name", "claude-code"),
            string("session.id", session),
        ],
        records,
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o9_an_api_request_of_a_known_session_becomes_usage_once() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-o9");
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());

    let batch = claude_logs("sess-o9", vec![api_request(T0, Some("req_1"), 1200, 340)]);
    let first = post(port, "logs", &token, &batch);
    assert_eq!(first.status, 200, "{first:?}");
    assert_eq!(first.body, "{}");
    assert_eq!(
        first.header("content-type").as_deref(),
        Some("application/json")
    );

    let usage = rig.show(session);
    assert_eq!(usage["input"], 1200);
    assert_eq!(usage["output"], 340);
    assert_eq!(usage["cacheRead"], 300);
    assert_eq!(usage["cacheWrite"], 20);
    assert_eq!(usage["costUsd"], 0.0125);
    assert_eq!(usage["models"][0]["model"], "claude-opus-5-6");
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM events WHERE session={session} AND kind='usage'"
        )),
        1
    );

    // The same request exported again, and in a batch with another request: counted once each.
    let again = claude_logs(
        "sess-o9",
        vec![
            api_request(T0, Some("req_1"), 1200, 340),
            api_request(T0 + 5_000, Some("req_2"), 10, 20),
        ],
    );
    assert_eq!(post(port, "logs", &token, &again).status, 200);
    let usage = rig.show(session);
    assert_eq!(usage["input"], 1210);
    assert_eq!(usage["output"], 360);

    // Without a request ID the same record is still the same call.
    let plain = claude_logs("sess-o9", vec![api_request(T0 + 9_000, None, 7, 8)]);
    assert_eq!(post(port, "logs", &token, &plain).status, 200);
    assert_eq!(post(port, "logs", &token, &plain).status, 200);
    assert_eq!(rig.show(session)["input"], 1217);

    // The record is in the session's channels and the receiver counted its batches.
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM session_channels WHERE session={session} AND channel='otlp'"
        )),
        1
    );
    assert_eq!(receiver.status()["received"], 4);
    assert_eq!(receiver.status()["rejected"], 0);
    assert_eq!(receiver.status()["port"], port);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o9_a_codex_request_names_its_session_by_conversation_id() {
    let rig = Rig::new();
    let session = rig.session("codex", "thread-1");
    let receiver = rig.receiver();
    let batch = logs(
        vec![
            string("service.name", "codex"),
            string("conversation.id", "thread-1"),
        ],
        vec![record(
            "codex.api_request",
            T0,
            vec![
                string("model", "gpt-5.5"),
                int("input_token_count", 500),
                int("output_token_count", 60),
                int("cached_token_count", 100),
                int("reasoning_token_count", 12),
            ],
        )],
    );
    assert_eq!(
        post(receiver.port(), "logs", receiver.token(), &batch).status,
        200
    );
    let usage = rig.show(session);
    // Codex counts the 100 cached tokens within its input; LEMON keeps the two apart.
    assert_eq!(usage["input"], 400);
    assert_eq!(usage["output"], 60);
    assert_eq!(usage["cacheRead"], 100);
    assert_eq!(usage["reasoning"], 12);
    // A LEMON session ID names a session too.
    let by_lemon = logs(
        vec![
            string("service.name", "x"),
            string("lemon.session", &session.to_string()),
        ],
        vec![record(
            "api_request",
            T0 + 10,
            vec![int("input_tokens", 1), int("output_tokens", 2)],
        )],
    );
    assert_eq!(
        post(receiver.port(), "logs", receiver.token(), &by_lemon).status,
        200
    );
    assert_eq!(rig.show(session)["input"], 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o9_a_request_another_channel_counted_is_not_counted_again() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-merge");
    // The stream counted msg_1 with these counts a moment ago.
    rig.shared
        .with(|j| {
            Ok(lemonade_host::usage::store::record(
                j.db_for_tests(),
                session,
                T0,
                "stream",
                Some("msg_1"),
                &lemonade_host::usage::store::Increment {
                    input: 1200,
                    output: 340,
                    cache_read: 300,
                    cache_write: 20,
                    model: Some("claude-opus-5-6".to_owned()),
                    ..Default::default()
                },
                &lemonade_host::usage::store::Extras::default(),
            )
            .unwrap())
        })
        .unwrap();
    let receiver = rig.receiver();
    let batch = claude_logs("sess-merge", vec![api_request(T0 + 2_000, None, 1200, 340)]);
    assert_eq!(
        post(receiver.port(), "logs", receiver.token(), &batch).status,
        200
    );
    let usage = rig.show(session);
    assert_eq!(usage["input"], 1200);
    assert_eq!(usage["output"], 340);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o10_a_request_without_the_token_or_with_a_wrong_one_gets_401() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-o10");
    let receiver = rig.receiver();
    let port = receiver.port();
    let batch = claude_logs("sess-o10", vec![api_request(T0, Some("req_1"), 5, 6)]);
    let body = batch.to_string();
    let json_type = [("Content-Type", "application/json")];

    let none = request(port, "POST", "/v1/logs", None, &json_type, body.as_bytes());
    assert_eq!(none.status, 401);
    assert_eq!(none.header("www-authenticate").as_deref(), Some("Bearer"));
    assert!(none.json()["error"].as_str().unwrap().contains("token"));
    assert_eq!(receiver.status()["rejected"], 1);

    let wrong = request(
        port,
        "POST",
        "/v1/logs",
        Some("0".repeat(64).as_str()),
        &json_type,
        body.as_bytes(),
    );
    assert_eq!(wrong.status, 401);
    let short = request(
        port,
        "POST",
        "/v1/logs",
        Some("abc"),
        &json_type,
        body.as_bytes(),
    );
    assert_eq!(short.status, 401);
    // The token of another scheme is no token.
    let basic = request(
        port,
        "POST",
        "/v1/logs",
        None,
        &[
            ("Content-Type", "application/json"),
            ("Authorization", &format!("Basic {}", receiver.token())),
        ],
        body.as_bytes(),
    );
    assert_eq!(basic.status, 401);
    assert_eq!(receiver.status()["rejected"], 4);
    assert_eq!(receiver.status()["received"], 0);
    // Nothing was stored.
    assert_eq!(rig.show(session)["input"], 0);

    // The right token works on the same receiver.
    assert_eq!(post(port, "logs", receiver.token(), &batch).status, 200);
    assert_eq!(rig.show(session)["input"], 5);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o10_the_token_is_32_random_bytes_in_a_private_file_that_survives_a_restart() {
    let rig = Rig::new();
    let first = rig.receiver();
    let file = rig.root.join(otlp::TOKEN_FILE);
    let text = fs::read_to_string(&file).unwrap();
    assert_eq!(text.trim(), first.token());
    assert_eq!(first.token().len(), 64);
    assert!(first.token().bytes().all(|b| b.is_ascii_hexdigit()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let token = first.token().to_owned();
    drop(first);
    let second = rig.receiver();
    assert_eq!(second.token(), token);
    // A file that holds no token is replaced.
    drop(second);
    fs::write(&file, "not a token").unwrap();
    let third = rig.receiver();
    assert_ne!(third.token(), token);
    assert_eq!(third.token().len(), 64);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o11_protobuf_and_gzip_bodies_get_415_with_a_json_error() {
    let rig = Rig::new();
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());
    let protobuf = request(
        port,
        "POST",
        "/v1/logs",
        Some(&token),
        &[("Content-Type", "application/x-protobuf")],
        &[0x0a, 0x00],
    );
    assert_eq!(protobuf.status, 415);
    assert!(
        protobuf.json()["error"]
            .as_str()
            .unwrap()
            .contains("application/json")
    );
    let gzip = request(
        port,
        "POST",
        "/v1/logs",
        Some(&token),
        &[
            ("Content-Type", "application/json"),
            ("Content-Encoding", "gzip"),
        ],
        &[0x1f, 0x8b, 0x08, 0x00],
    );
    assert_eq!(gzip.status, 415);
    assert_eq!(
        gzip.header("content-type").as_deref(),
        Some("application/json")
    );
    // A gzip stream behind plain headers is not JSON either.
    let sneaky = request(
        port,
        "POST",
        "/v1/logs",
        Some(&token),
        &[("Content-Type", "application/json")],
        &[0x1f, 0x8b, 0x08, 0x00, 0x00],
    );
    assert_eq!(sneaky.status, 415);
    let no_type = request(port, "POST", "/v1/logs", Some(&token), &[], b"{}");
    assert_eq!(no_type.status, 415);
    assert_eq!(receiver.status()["rejected"], 4);
    assert_eq!(receiver.status()["received"], 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o11_the_server_answers_what_http_asks_of_it() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-http");
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());
    let json_type = [("Content-Type", "application/json; charset=utf-8")];
    // Other paths, other methods, a body that is not JSON.
    assert_eq!(
        request(port, "POST", "/v1/other", Some(&token), &json_type, b"{}").status,
        404
    );
    assert_eq!(
        request(port, "GET", "/v1/logs", Some(&token), &[], b"").status,
        405
    );
    assert_eq!(
        request(port, "POST", "/v1/logs", Some(&token), &json_type, b"{nope").status,
        400
    );
    assert_eq!(
        request(port, "POST", "/v1/logs", Some(&token), &json_type, b"[1]").status,
        400
    );
    // A query string does not change the endpoint.
    assert_eq!(
        request(
            port,
            "POST",
            "/v1/logs?x=1",
            Some(&token),
            &json_type,
            b"{}"
        )
        .status,
        200
    );

    // A body larger than 8 MiB is refused from its head.
    let mut big = connect(port);
    big.write_all(
        format!(
            "POST /v1/logs HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            8 * 1024 * 1024 + 1
        )
        .as_bytes(),
    )
    .unwrap();
    assert_eq!(read_reply(&mut big).status, 413);

    // A chunked body, and two requests on one connection.
    let batch = claude_logs("sess-http", vec![api_request(T0, Some("req_c"), 11, 22)]).to_string();
    let (a, b) = batch.split_at(batch.len() / 2);
    let mut one = connect(port);
    let chunked = format!(
        "POST /v1/logs HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n\
         {:x}\r\n{a}\r\n{:x};ext=1\r\n{b}\r\n0\r\nX-Trailer: 1\r\n\r\n",
        a.len(),
        b.len()
    );
    one.write_all(chunked.as_bytes()).unwrap();
    assert_eq!(read_reply(&mut one).status, 200);
    let second = format!(
        "POST /v1/logs HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{{}}"
    );
    one.write_all(second.as_bytes()).unwrap();
    let again = read_reply(&mut one);
    assert_eq!(again.status, 200);
    assert_eq!(again.header("connection").as_deref(), Some("keep-alive"));
    assert_eq!(rig.show(session)["input"], 11);

    // `Expect: 100-continue` gets its interim answer before the body is read.
    let mut expecting = connect(port);
    expecting
        .write_all(
            format!(
                "POST /v1/logs HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\n\
                 Content-Type: application/json\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\
                 Connection: close\r\n\r\n"
            )
            .as_bytes(),
        )
        .unwrap();
    let mut interim = [0u8; 25];
    std::io::Read::read_exact(&mut expecting, &mut interim).unwrap();
    assert_eq!(&interim, b"HTTP/1.1 100 Continue\r\n\r\n");
    expecting.write_all(b"{}").unwrap();
    assert_eq!(read_reply(&mut expecting).status, 200);
}

/// Reserve four consecutive loopback ports before using them as a test range. Use registered
/// ports outside the usual ephemeral ranges (including the Windows desktop's 1024-15000), so
/// another test asking the OS for a port cannot normally take the one we hand to the receiver.
fn hold_four_ports() -> (u16, Vec<TcpListener>) {
    // Separate candidate ranges also let copies of this test run concurrently.
    for first in (20_000..=29_996).step_by(4) {
        let held = (first..=first + 3)
            .map(|port| TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)))
            .collect::<std::io::Result<Vec<_>>>();
        if let Ok(held) = held {
            return (first, held);
        }
    }
    panic!("Could not reserve four consecutive loopback ports");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o12_a_taken_port_makes_the_receiver_take_the_next_free_one() {
    let rig = Rig::new();
    otlp::load_token(&rig.root).unwrap();
    let (first, mut held) = hold_four_ports();
    // Free exactly the second port for the receiver; the other three stay held.
    drop(held.remove(1));
    let receiver = Otlp::start_on(Arc::clone(&rig.shared), first, first + 3).unwrap();
    assert_eq!(receiver.port(), first + 1);
    // It is the port the status reports, and it answers there.
    assert_eq!(receiver.status()["port"], receiver.port());
    assert_eq!(
        request(
            receiver.port(),
            "POST",
            "/v1/logs",
            Some(receiver.token()),
            &[("Content-Type", "application/json")],
            b"{}"
        )
        .status,
        200
    );
    // With every port taken the receiver does not listen.
    let all_held = Otlp::start_on(Arc::clone(&rig.shared), first, first + 3);
    assert!(all_held.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o12_the_receiver_listens_on_loopback_only() {
    let rig = Rig::new();
    let receiver = rig.receiver();
    assert_eq!(
        receiver.address(),
        std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, receiver.port()))
    );
    // No other address of this machine answers on that port.
    assert!(TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, receiver.port())).is_err());
    let text = lemonade_host::otlp::variables(receiver.port(), receiver.token());
    let endpoint = text
        .iter()
        .find(|(name, _)| name == "OTEL_EXPORTER_OTLP_ENDPOINT")
        .unwrap();
    assert_eq!(endpoint.1, format!("http://127.0.0.1:{}", receiver.port()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_spans_become_telemetry_events_with_name_duration_and_status() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-o13");
    let receiver = rig.receiver();
    let spans = json!({"resourceSpans": [{
    "resource": {"attributes": [string("service.name", "claude-code"), string("session.id", "sess-o13")]},
    "scopeSpans": [{"spans": [
        {"name": "claude_code.tool.Bash", "startTimeUnixNano": (T0 * 1_000_000).to_string(),
         "endTimeUnixNano": ((T0 + 250) * 1_000_000).to_string(), "status": {"code": 1},
         "attributes": [string("tool_name", "Bash")]},
        {"name": "claude_code.tool.Edit", "startTimeUnixNano": ((T0 + 300) * 1_000_000).to_string(),
         "endTimeUnixNano": ((T0 + 340) * 1_000_000).to_string(), "status": {"code": 2}}
    ]}]}]});
    assert_eq!(
        post(receiver.port(), "traces", receiver.token(), &spans).status,
        200
    );
    let rows: Vec<(String, String)> = rig.query(|c| {
        let mut stmt = c
            .prepare("SELECT summary, detail FROM events WHERE session=?1 AND kind='telemetry' ORDER BY id")
            .unwrap();
        stmt.query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    });
    assert_eq!(rows.len(), 2);
    let first: Value = serde_json::from_str(&rows[0].1).unwrap();
    assert_eq!(first["kind"], "telemetry");
    assert_eq!(first["name"], "claude_code.tool.Bash");
    assert_eq!(first["attributes"]["durationMs"], 250);
    assert_eq!(first["attributes"]["status"], "ok");
    assert_eq!(first["attributes"]["tool_name"], "Bash");
    let second: Value = serde_json::from_str(&rows[1].1).unwrap();
    assert_eq!(second["attributes"]["durationMs"], 40);
    assert_eq!(second["attributes"]["status"], "error");
    assert_eq!(rows[0].0, "Telemetry: claude_code.tool.Bash");
}

fn metrics(session: &str, input: i64, output: i64, cost: f64, at: i64, cumulative: bool) -> Value {
    let point = |kind: &str, value: i64| {
        json!({"attributes": [string("type", kind), string("model", "claude-opus-5-6")],
               "timeUnixNano": (at * 1_000_000).to_string(), "asInt": value.to_string()})
    };
    let temporality = if cumulative { 2 } else { 1 };
    json!({"resourceMetrics": [{
    "resource": {"attributes": [string("service.name", "claude-code"), string("session.id", session)]},
    "scopeMetrics": [{"metrics": [
        {"name": "claude_code.token.usage", "sum": {"aggregationTemporality": temporality,
            "dataPoints": [point("input", input), point("output", output)]}},
        {"name": "claude_code.cost.usage", "sum": {"aggregationTemporality": temporality,
            "dataPoints": [{"attributes": [string("model", "claude-opus-5-6")],
                "timeUnixNano": (at * 1_000_000).to_string(), "asDouble": cost}]}},
        {"name": "claude_code.session.count", "sum": {"dataPoints": [{"asInt": "1"}]}}
    ]}]}]})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_metrics_count_without_logs_and_give_way_once_logs_exist() {
    let rig = Rig::new();
    let counted = rig.session("claude-code", "sess-metrics");
    let logged = rig.session("claude-code", "sess-logged");
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());

    // A session with no per-request logs: its metrics are its usage.
    assert_eq!(
        post(
            port,
            "metrics",
            &token,
            &metrics("sess-metrics", 900, 120, 0.05, T0, false)
        )
        .status,
        200
    );
    let usage = rig.show(counted);
    assert_eq!(usage["input"], 900);
    assert_eq!(usage["output"], 120);
    assert_eq!(usage["costUsd"], 0.05);
    // The same data points again are the same increment.
    assert_eq!(
        post(
            port,
            "metrics",
            &token,
            &metrics("sess-metrics", 900, 120, 0.05, T0, false)
        )
        .status,
        200
    );
    assert_eq!(rig.show(counted)["input"], 900);
    // A later delta adds.
    assert_eq!(
        post(
            port,
            "metrics",
            &token,
            &metrics("sess-metrics", 100, 10, 0.01, T0 + 60_000, false)
        )
        .status,
        200
    );
    assert_eq!(rig.show(counted)["input"], 1000);

    // A session whose per-request logs arrived ignores its metrics, before and after them.
    let log = claude_logs("sess-logged", vec![api_request(T0, Some("req_m"), 50, 60)]);
    assert_eq!(post(port, "logs", &token, &log).status, 200);
    assert_eq!(
        post(
            port,
            "metrics",
            &token,
            &metrics("sess-logged", 9_999, 9_999, 9.0, T0, false)
        )
        .status,
        200
    );
    let usage = rig.show(logged);
    assert_eq!(usage["input"], 50);
    assert_eq!(usage["output"], 60);

    // The metrics only stood in: the first call another channel tells takes their place.
    let log = claude_logs("sess-metrics", vec![api_request(T0, Some("req_n"), 40, 30)]);
    assert_eq!(post(port, "logs", &token, &log).status, 200);
    let usage = rig.show(counted);
    assert_eq!(usage["input"], 40);
    assert_eq!(usage["output"], 30);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_a_cumulative_metric_adds_what_grew() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-cumulative");
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());
    for (at, input) in [(T0, 100), (T0 + 10_000, 250), (T0 + 20_000, 250)] {
        let batch = metrics("sess-cumulative", input, 0, 0.0, at, true);
        assert_eq!(post(port, "metrics", &token, &batch).status, 200);
    }
    assert_eq!(rig.show(session)["input"], 250);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_tool_events_fill_their_call_and_other_events_are_telemetry() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-tools");
    // A command event with a call ID, stored by a hook, whose duration nobody knew.
    rig.query(|c| {
        c.execute(
            "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
               summary_code, files, detail, call, confidence, step)
             VALUES (900, 900, ?1, ?2, NULL, ?3, 'claude-code', 'command', 'Ran ls', NULL, '[]',
               ?4, NULL, NULL, NULL)",
            rusqlite::params![
                rig.workspace,
                session,
                T0,
                json!({"kind": "command", "command": "ls", "exitCode": 0, "failed": false,
                       "check": false, "output": "", "durationMs": null, "declined": false})
                .to_string()
            ],
        )
        .unwrap();
        c.execute(
            "INSERT INTO calls(session, call, event) VALUES (?1, 'toolu_1', 900)",
            [session],
        )
        .unwrap();
        c.execute("UPDATE meta SET value=MAX(value, 900) WHERE key='seq'", [])
            .unwrap();
    });
    let receiver = rig.receiver();
    let batch = claude_logs(
        "sess-tools",
        vec![
            record(
                "claude_code.tool_result",
                T0 + 1,
                vec![
                    string("tool_name", "Bash"),
                    string("tool_use_id", "toolu_1"),
                    int("duration_ms", 42),
                ],
            ),
            record(
                "claude_code.tool_decision",
                T0 + 2,
                vec![
                    string("tool_name", "Bash"),
                    string("tool_use_id", "toolu_1"),
                    string("decision", "reject"),
                ],
            ),
            record(
                "claude_code.tool_result",
                T0 + 3,
                vec![
                    string("tool_name", "Read"),
                    string("tool_use_id", "toolu_unknown"),
                ],
            ),
            record(
                "claude_code.api_error",
                T0 + 4,
                vec![string("error", "overloaded")],
            ),
        ],
    );
    assert_eq!(
        post(receiver.port(), "logs", receiver.token(), &batch).status,
        200
    );
    let detail: Value = rig.query(|c| {
        serde_json::from_str(
            &c.query_row("SELECT detail FROM events WHERE id=900", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
        )
        .unwrap()
    });
    assert_eq!(detail["durationMs"], 42);
    assert_eq!(detail["declined"], true);
    assert_eq!(detail["exitCode"], 0);
    // The call that was filled is no telemetry event; the unknown call and the error are.
    let names: Vec<String> = rig.query(|c| {
        let mut stmt = c
            .prepare("SELECT detail FROM events WHERE session=?1 AND kind='telemetry' ORDER BY id")
            .unwrap();
        stmt.query_map([session], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|d| {
                serde_json::from_str::<Value>(&d.unwrap()).unwrap()["name"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    });
    assert_eq!(names, ["claude_code.tool_result", "claude_code.api_error"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_a_prompt_text_becomes_a_prompt_unless_another_channel_stored_it() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-prompt");
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());
    let prompt = |at: i64, text: &str| {
        claude_logs(
            "sess-prompt",
            vec![record(
                "claude_code.user_prompt",
                at,
                vec![
                    string("prompt", text),
                    int("prompt_length", text.len() as i64),
                ],
            )],
        )
    };
    assert_eq!(
        post(port, "logs", &token, &prompt(T0, "Add a kelvin helper")).status,
        200
    );
    // The same prompt a moment later (another channel's copy, or an export retried).
    assert_eq!(
        post(
            port,
            "logs",
            &token,
            &prompt(T0 + 1_000, "Add a kelvin helper")
        )
        .status,
        200
    );
    // A redacted prompt is only a fact.
    assert_eq!(
        post(port, "logs", &token, &prompt(T0 + 90_000, "<REDACTED>")).status,
        200
    );
    let prompts: Vec<(String, i64)> = rig.query(|c| {
        let mut stmt = c
            .prepare("SELECT summary, episode FROM events WHERE session=?1 AND kind='prompt'")
            .unwrap();
        stmt.query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    });
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0].0, "Prompt: Add a kelvin helper");
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM episodes WHERE session={session} AND instruction IS NOT NULL"
        )),
        1
    );
    assert_eq!(
        rig.count(&format!("SELECT prompts FROM sessions WHERE id={session}")),
        1
    );
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM events WHERE session={session} AND kind='telemetry'"
        )),
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_the_prompt_lemon_sent_is_no_second_one_however_late_telemetry_names_it() {
    // The agent got the decisions of the project before the person's text, and needed 77 s to start.
    let rig = Rig::new();
    let session = rig.session("claude-code", "sess-late");
    let told = "Decisions of this project: none.\n\nAdd a kelvin helper";
    rig.shared
        .with(|j| j.driven_prompt(session, "Add a kelvin helper", told, "lemon", T0))
        .unwrap();
    let receiver = rig.receiver();
    let record = record(
        "claude_code.user_prompt",
        T0 + 77_000,
        vec![
            string("prompt", told),
            int("prompt_length", told.len() as i64),
        ],
    );
    assert_eq!(
        post(
            receiver.port(),
            "logs",
            receiver.token(),
            &claude_logs("sess-late", vec![record])
        )
        .status,
        200
    );
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM events WHERE session={session} AND kind='prompt'"
        )),
        1
    );
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM episodes WHERE session={session}"
        )),
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_records_without_a_known_session_go_to_the_days_other_session_of_their_service() {
    let rig = Rig::new();
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());
    let batch = |service: &str, extra: Vec<Value>, input: i64| {
        let mut resource = vec![string("service.name", service)];
        resource.extend(extra);
        logs(
            resource,
            vec![
                record("my.event", T0, vec![string("what", "happened")]),
                record(
                    "api_request",
                    T0 + 1,
                    vec![
                        int("input_tokens", input),
                        int("output_tokens", 6),
                        string("model", "m"),
                    ],
                ),
            ],
        )
    };
    // No session ID, and a session ID nobody reported: both go to the service's session.
    assert_eq!(
        post(port, "logs", &token, &batch("my-agent", vec![], 5)).status,
        200
    );
    // The same batch exported again is the same calls.
    assert_eq!(
        post(port, "logs", &token, &batch("my-agent", vec![], 5)).status,
        200
    );
    assert_eq!(
        post(
            port,
            "logs",
            &token,
            &batch("my-agent", vec![string("session.id", "never-seen")], 7)
        )
        .status,
        200
    );
    assert_eq!(
        post(port, "logs", &token, &batch("other-agent", vec![], 3)).status,
        200
    );
    let sessions: Vec<(String, String, String)> = rig.query(|c| {
        let mut stmt = c
            .prepare("SELECT actor, tool, title FROM sessions ORDER BY id")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    });
    assert_eq!(
        sessions,
        [
            (
                "other".to_owned(),
                "my-agent".to_owned(),
                "Telemetry from my-agent".to_owned()
            ),
            (
                "other".to_owned(),
                "other-agent".to_owned(),
                "Telemetry from other-agent".to_owned()
            ),
        ]
    );
    // One episode each, and the two records of each batch landed in it.
    assert_eq!(rig.count("SELECT COUNT(*) FROM episodes"), 2);
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM events WHERE kind='telemetry' AND episode IS NOT NULL"),
        4
    );
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM usage_events WHERE episode IS NOT NULL"),
        3
    );
    assert_eq!(rig.count("SELECT SUM(input) FROM usage_events"), 15);
}

/// The day of a service's records is the host's own, and a session stored by the UTC day keeps its
/// start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn o13_a_services_day_starts_at_midnight_on_the_hosts_clock() {
    if !in_zone(
        SEOUL,
        "receive::o13_a_services_day_starts_at_midnight_on_the_hosts_clock",
    ) {
        return;
    }
    const HOUR: i64 = 3_600_000;
    // 2026-12-22 00:00 in Seoul, 15:00 UTC of the day before.
    const MIDNIGHT: i64 = 1_797_865_200_000;
    let rig = Rig::new();
    let receiver = rig.receiver();
    let (port, token) = (receiver.port(), receiver.token().to_owned());
    let at = |time: i64| {
        let batch = logs(
            vec![string("service.name", "my-agent")],
            vec![record("my.event", time, vec![string("what", "happened")])],
        );
        assert_eq!(post(port, "logs", &token, &batch).status, 200);
        rig.count(&format!(
            "SELECT session FROM events WHERE kind='telemetry' AND at={time}"
        ))
    };
    let old = at(MIDNIGHT - 13 * HOUR);
    let first = at(MIDNIGHT + HOUR);
    assert_ne!(first, old, "one UTC day, two days here");
    assert_eq!(at(MIDNIGHT + 8 * HOUR), first);
    assert_eq!(at(MIDNIGHT + 10 * HOUR), first, "past midnight UTC");
    assert_ne!(at(MIDNIGHT + 24 * HOUR), first);
    assert_eq!(at(MIDNIGHT - 2 * HOUR), old, "a record that came late");
    let started = |id: i64| rig.count(&format!("SELECT started FROM sessions WHERE id={id}"));
    assert_eq!(started(old), MIDNIGHT - 13 * HOUR);
    assert_eq!(started(first), MIDNIGHT + HOUR);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_receiver_names_what_an_agent_needs_to_send() {
    let rig = Rig::new();
    let receiver = rig.receiver();
    let variables = otlp::variables(receiver.port(), receiver.token());
    let names: Vec<&str> = variables.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(
        names,
        [
            "CLAUDE_CODE_ENABLE_TELEMETRY",
            "OTEL_LOGS_EXPORTER",
            "OTEL_METRICS_EXPORTER",
            "OTEL_EXPORTER_OTLP_PROTOCOL",
            "OTEL_EXPORTER_OTLP_ENDPOINT",
            "OTEL_EXPORTER_OTLP_HEADERS",
            "OTEL_LOGS_EXPORT_INTERVAL"
        ]
    );
    assert_eq!(variables[3].1, "http/json");
    assert_eq!(
        variables[5].1,
        format!("Authorization=Bearer {}", receiver.token())
    );
    let config = otlp::codex_config(receiver.port(), receiver.token());
    assert_eq!(
        config["otel"]["exporter"]["otlp-http"]["endpoint"],
        format!("http://127.0.0.1:{}/v1/logs", receiver.port())
    );
    assert_eq!(config["otel"]["exporter"]["otlp-http"]["protocol"], "json");
    // The process-wide view is empty until `start` ran in this process.
    assert!(otlp::status().is_none());
    assert!(otlp::agent_environment().is_empty());
}

#[test]
fn each_variable_the_person_set_is_skipped_and_the_token_never_goes_to_their_endpoint() {
    let names = |set: &[&str]| -> Vec<&'static str> {
        otlp::environment_for(4321, "tok", |name| set.contains(&name))
            .into_iter()
            .map(|(name, _)| name)
            .collect()
    };
    assert_eq!(names(&[]), otlp::AGENT_VARIABLES);
    for (at, one) in otlp::AGENT_VARIABLES.into_iter().enumerate() {
        let mut expected = otlp::AGENT_VARIABLES.to_vec();
        if one == "OTEL_EXPORTER_OTLP_ENDPOINT" {
            // Their endpoint: LEMON's token stays home as well, and the logs keep their pace.
            expected.retain(|name| {
                !["OTEL_EXPORTER_OTLP_HEADERS", "OTEL_LOGS_EXPORT_INTERVAL"].contains(name)
            });
        }
        expected.retain(|name| *name != one);
        assert_eq!(names(&[one]), expected, "variable {at}: {one}");
    }
    assert!(names(&otlp::AGENT_VARIABLES).is_empty());
    let signal = names(&["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"]);
    assert!(
        !signal.contains(&"OTEL_EXPORTER_OTLP_HEADERS"),
        "{signal:?}"
    );
    let values = otlp::environment_for(4321, "tok", |_| false);
    assert_eq!(values[4].1, "http://127.0.0.1:4321");
    assert_eq!(values[5].1, "Authorization=Bearer tok");
}

#[test]
fn a_codex_config_that_sets_otel_is_recognised_and_one_that_does_not_is_not() {
    for sets in [
        "[otel]\nenvironment = \"dev\"\n",
        "model = \"x\"\n[otel.exporter.otlp-http]\nendpoint = \"http://example.invalid\"\n",
        "  [ otel ]\n",
        "[[otel.extra]]\n",
        "otel = { exporter = \"none\" }\n",
        "model = \"x\"\notel.environment = \"dev\"\n",
        "otel.exporter = \"none\"\n",
    ] {
        assert!(otlp::codex_sets_otel(sets), "{sets:?}");
    }
    for plain in [
        "",
        "model = \"x\"\n",
        "# [otel]\n",
        "[projects.\"/work/otel\"]\ntrust_level = \"trusted\"\n",
        "[mcp_servers.otel]\ncommand = \"x\"\n",
        "[projects.\"/work\"]\notel.environment = \"dev\"\n",
        "[otel_other]\nx = 1\n",
        "otel_level = 3\n",
    ] {
        assert!(!otlp::codex_sets_otel(plain), "{plain:?}");
    }
}

#[test]
fn the_codex_thread_config_adds_otel_only_when_it_is_given() {
    let mcp = lemonade_host::session::codex::config_with("/b", "/r", 5, None);
    let mcp: Value = serde_json::from_str(&mcp).unwrap();
    assert!(mcp.get("otel").is_none(), "{mcp}");
    assert_eq!(mcp["mcp_servers"]["lemonade"]["args"][4], "5");
    let otel = otlp::codex_config(4321, "tok");
    let both = lemonade_host::session::codex::config_with("/b", "/r", 5, Some(&otel));
    let both: Value = serde_json::from_str(&both).unwrap();
    assert_eq!(both["otel"], otel["otel"]);
    assert_eq!(both["mcp_servers"], mcp["mcp_servers"]);
    // No receiver listens in this process: the config LEMON would send has no otel.
    let plain: Value =
        serde_json::from_str(&lemonade_host::session::codex::lemon_config("/b", "/r", 5)).unwrap();
    assert!(plain.get("otel").is_none(), "{plain}");
    assert!(otlp::codex_telemetry("").is_none());
}

/// How a declined call stands: its summary and code, the detail the channels share, and the
/// failures and checks of its session and episode.
fn declined_call(rig: &Rig, session: i64) -> Value {
    rig.query(|c| {
        let event: (String, Option<String>, String) = c
            .query_row(
                "SELECT summary, json_extract(summary_code, '$.code'), detail FROM events
                 WHERE session=?1 AND kind IN ('command', 'tool')",
                [session],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let of = |table: &str, key: &str| -> (i64, String) {
            c.query_row(
                &format!("SELECT failures, checks FROM {table} WHERE {key}=?1"),
                [session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };
        let detail: Value = serde_json::from_str(&event.2).unwrap();
        json!({
            "summary": event.0, "code": event.1, "failed": detail["failed"],
            "check": detail["check"], "declined": detail["declined"],
            "declinedBy": detail["declinedBy"], "exitCode": detail["exitCode"],
            "session": of("sessions", "id"), "episode": of("episodes", "session"),
        })
    })
}

const REFUSED: &str = "The user doesn't want to proceed with this tool use. The tool use was \
    rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what \
    you are doing and wait for the user to tell you how to proceed.";

/// A call that nobody allowed is told by the stream, by the transcript and by telemetry, in any
/// order (section 4.12): whichever comes first, the call ends in the same state.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_declined_call_has_one_state_in_whichever_order_its_channels_tell_it() {
    use lemonade_host::session::{Fact, claude::Parser};
    for (tool, input, summary, code) in [
        (
            "Bash",
            json!({"command": "npm test"}),
            "Did not run npm test (not allowed)",
            "summary.command.notRun",
        ),
        (
            "WebFetch",
            json!({"url": "https://a.example"}),
            "Did not use WebFetch (not allowed)",
            "summary.tool.notUsed",
        ),
    ] {
        let mut states: Vec<(&str, Value)> = Vec::new();
        for order in [
            "stream, telemetry",
            "telemetry, stream",
            "telemetry between",
            "transcript, telemetry",
            "telemetry, transcript",
            "bare failure, telemetry",
        ] {
            let rig = Rig::new();
            let session = rig.session("claude-code", "sess-declined");
            let receiver = rig.receiver();
            let telemetry = || {
                let decision = record(
                    "claude_code.tool_decision",
                    T0 + 3000,
                    vec![
                        string("tool_name", tool),
                        string("tool_use_id", "toolu_1"),
                        string("decision", "reject"),
                        string("source", "user_abort"),
                    ],
                );
                let batch = claude_logs("sess-declined", vec![decision]);
                let reply = post(receiver.port(), "logs", receiver.token(), &batch);
                assert_eq!(reply.status, 200);
            };
            let transcript = order.contains("transcript");
            let store = |at: i64, facts: &[Fact]| {
                let done = rig.shared.with(|j| {
                    if transcript {
                        j.transcript_facts(session, at, facts)
                    } else {
                        j.driven_facts(session, at, facts)
                    }
                });
                done.unwrap();
            };
            store(
                T0,
                &[Fact::Prompt {
                    id: None,
                    text: "Run it".to_owned(),
                }],
            );
            let mut parser = Parser::new();
            let used = json!({"type": "assistant", "message": {"id": "msg_1", "role": "assistant",
                "content": [{"type": "tool_use", "id": "toolu_1", "name": tool, "input": input}]}});
            let text = if order.starts_with("bare") {
                "It did not run."
            } else {
                REFUSED
            };
            let ended = json!({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_1", "is_error": true,
                 "content": text}]}});
            if order.starts_with("telemetry,") {
                telemetry();
            }
            store(T0 + 1000, &parser.line(&used).facts);
            if order == "telemetry between" {
                telemetry();
            }
            store(T0 + 2000, &parser.line(&ended).facts);
            if order.ends_with(", telemetry") {
                telemetry();
            }
            states.push((order, declined_call(&rig, session)));
        }
        for (order, state) in &states {
            let what = format!("{tool}, {order}: {state}");
            assert_eq!(state["summary"], summary, "{what}");
            assert_eq!(state["code"], code, "{what}");
            assert_eq!(state["declined"], true, "{what}");
            assert_eq!(state["declinedBy"], "user_abort", "{what}");
            assert_eq!(state["session"], json!([0, "[]"]), "{what}");
            assert_eq!(state["episode"], json!([0, "[]"]), "{what}");
            assert_eq!(state, &states[0].1, "{what}");
        }
    }
}

/// `tool_result` says how long a call took. Without a `success` attribute nobody told how it came
/// out, and with one the agent's own channels tell it: telemetry makes no pass and no failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tool_result_without_success_is_no_pass() {
    use lemonade_host::session::Fact;
    let rig = Rig::new();
    let session = rig.session("codex", "sess-untold");
    let receiver = rig.receiver();
    let prompt = Fact::Prompt {
        id: None,
        text: "Run it".to_owned(),
    };
    let run = Fact::Command {
        call: "exec-1".to_owned(),
        command: "npm test".to_owned(),
        shell: None,
        subagent: None,
    };
    rig.shared
        .with(|j| j.driven_facts(session, T0, &[prompt, run]))
        .unwrap();
    for (call, extra) in [
        ("exec-1", vec![]),
        ("exec-1", vec![string("success", "true")]),
        ("exec-other", vec![string("success", "true")]),
    ] {
        let mut attributes = vec![
            string("tool_name", "Bash"),
            string("call_id", call),
            int("duration_ms", 42),
        ];
        attributes.extend(extra);
        let batch = logs(
            vec![
                string("service.name", "codex_cli_rs"),
                string("conversation.id", "sess-untold"),
            ],
            vec![record("codex.tool_result", T0 + 1000, attributes)],
        );
        let reply = post(receiver.port(), "logs", receiver.token(), &batch);
        assert_eq!(reply.status, 200);
        let state = declined_call(&rig, session);
        assert_eq!(state["exitCode"], Value::Null, "{state}");
        assert_eq!(state["session"], json!([0, "[]"]), "{state}");
        assert_eq!(state["episode"], json!([0, "[]"]), "{state}");
    }
    let verify = rig.count("SELECT COUNT(*) FROM steps WHERE kind='verify'");
    assert_eq!(verify, 0);
}
