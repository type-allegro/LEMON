//! The telemetry that driven sessions send to LEMON (docs/extension.md section 21.3, "Who sends",
//! and section 7.3): a driven Claude Code session gets the variables of the receiver, a driven
//! Codex session gets `otel` in the `config` of `thread/start`, each unless the person set their
//! own; the receiver falls back to a port the system gives when its ports are taken. The stand-in agents of section 7.9
//! show what they were given: a `run` step prints the environment of the Claude Code stand-in, and
//! the log holds the `thread/start` the Codex stand-in read.
use super::support::*;
use serde_json::{Value, json};
use std::{collections::HashMap, fs, time::Duration};

const SECOND: Duration = Duration::from_secs(1);

const ENV_FILE: &str = "seen-env.txt";

fn start(client: &mut Client, workspace: &str, tool: &str, change: &str) -> i64 {
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Begin", "change": change}),
    );
    started["session"].as_i64().unwrap()
}

/// A Claude Code stand-in whose Bash step writes its own environment next to the repository.
fn print_environment(rig: &Rig) {
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"run": format!("env > {ENV_FILE}")},
            {"result": "Done."}
        ]),
    );
}

/// The environment the Claude Code stand-in printed, by name.
fn seen(rig: &Rig) -> HashMap<String, String> {
    fs::read_to_string(rig.repo.join(ENV_FILE))
        .unwrap()
        .lines()
        .filter_map(|line| line.split_once('='))
        .map(|(name, value)| (name.to_owned(), value.trim_end_matches('\r').to_owned()))
        .collect()
}

/// The variables of section 21.3 among the environment a stand-in saw.
fn telemetry(environment: &HashMap<String, String>) -> Vec<(&'static str, String)> {
    lemonade_host::otlp::AGENT_VARIABLES
        .into_iter()
        .filter_map(|name| environment.get(name).map(|value| (name, value.clone())))
        .collect()
}

/// The `config` of the `thread/start` the Codex stand-in read.
fn thread_start_config(rig: &Rig) -> Value {
    rig.traffic("in")
        .into_iter()
        .find(|m| m["method"] == "thread/start")
        .expect("the stand-in read a thread/start")["params"]["config"]
        .clone()
}

/// Runs a Codex stand-in session to its first idle and returns the config of its `thread/start`.
fn codex_config(rig: &Rig, client: &mut Client, workspace: &str, change: &str) -> Value {
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    let session = start(client, workspace, "codex", change);
    client.wait_state(session, "idle", 20 * SECOND);
    thread_start_config(rig)
}

/// The receiver of the host: its port and token, with the receiver known to listen.
fn receiver(rig: &Rig, client: &mut Client) -> (u16, String) {
    let status = client.otlp();
    assert!(
        status.is_object(),
        "the host has no receiver (journal.status.otlp is {status}): the host did not start a receiver"
    );
    (
        u16::try_from(status["port"].as_u64().unwrap()).unwrap(),
        rig.otlp_token(),
    )
}

/// T1. Before: the stand-in's environment holds none of the variables. After: it holds exactly
/// those of section 21.3, with the receiver's port and token.
#[test]
fn t1_a_driven_claude_code_session_gets_the_variables_of_the_receiver() {
    let mut rig = Rig::new();
    print_environment(&rig);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (port, token) = receiver(&rig, &mut client);
    let session = start(&mut client, &workspace, "claude-code", "t1-start");
    client.wait_state(session, "idle", 20 * SECOND);
    let got = telemetry(&seen(&rig));
    let expected: Vec<(&str, String)> = vec![
        ("CLAUDE_CODE_ENABLE_TELEMETRY", "1".to_owned()),
        ("OTEL_LOGS_EXPORTER", "otlp".to_owned()),
        ("OTEL_METRICS_EXPORTER", "otlp".to_owned()),
        ("OTEL_EXPORTER_OTLP_PROTOCOL", "http/json".to_owned()),
        (
            "OTEL_EXPORTER_OTLP_ENDPOINT",
            format!("http://127.0.0.1:{port}"),
        ),
        (
            "OTEL_EXPORTER_OTLP_HEADERS",
            format!("Authorization=Bearer {token}"),
        ),
        ("OTEL_LOGS_EXPORT_INTERVAL", "1000".to_owned()),
    ];
    assert_eq!(got, expected);
}

/// T2. Before: none of the variables arrives, so not even those the person left unset. After: what
/// the person set stays as it was, the others come from LEMON, and LEMON's token does not go to the
/// endpoint the person named.
#[test]
fn t2_a_driven_claude_code_session_keeps_the_variables_the_person_set() {
    let mut rig = Rig::new();
    rig.person = vec![
        (
            "OTEL_EXPORTER_OTLP_ENDPOINT",
            "http://collector.example.invalid:4318".to_owned(),
        ),
        ("CLAUDE_CODE_ENABLE_TELEMETRY", "0".to_owned()),
    ];
    print_environment(&rig);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    receiver(&rig, &mut client);
    let session = start(&mut client, &workspace, "claude-code", "t2-start");
    client.wait_state(session, "idle", 20 * SECOND);
    let got: HashMap<&str, String> = telemetry(&seen(&rig)).into_iter().collect();
    assert_eq!(
        got.get("OTEL_EXPORTER_OTLP_ENDPOINT").map(String::as_str),
        Some("http://collector.example.invalid:4318")
    );
    assert_eq!(
        got.get("CLAUDE_CODE_ENABLE_TELEMETRY").map(String::as_str),
        Some("0")
    );
    assert_eq!(
        got.get("OTEL_LOGS_EXPORTER").map(String::as_str),
        Some("otlp")
    );
    assert_eq!(
        got.get("OTEL_METRICS_EXPORTER").map(String::as_str),
        Some("otlp")
    );
    assert_eq!(
        got.get("OTEL_EXPORTER_OTLP_PROTOCOL").map(String::as_str),
        Some("http/json")
    );
    assert!(
        !got.contains_key("OTEL_EXPORTER_OTLP_HEADERS"),
        "the token goes only to LEMON's receiver: {got:?}"
    );
    assert!(!got.contains_key("OTEL_LOGS_EXPORT_INTERVAL"), "{got:?}");
}

/// T3. Before: `thread/start` carries `mcp_servers` only. After: its `config.otel` is what section
/// 21.3 writes, with the receiver's port and token, next to LEMON's MCP server.
#[test]
fn t3_a_driven_codex_session_starts_its_thread_with_the_otel_config() {
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (port, token) = receiver(&rig, &mut client);
    let config = codex_config(&rig, &mut client, &workspace, "t3-start");
    assert_eq!(
        config["otel"],
        lemonade_host::otlp::codex_config(port, &token)["otel"]
    );
    assert_eq!(
        config["otel"]["exporter"]["otlp-http"]["endpoint"],
        format!("http://127.0.0.1:{port}/v1/logs")
    );
    assert_eq!(
        config["otel"]["exporter"]["otlp-http"]["headers"]["Authorization"],
        format!("Bearer {token}")
    );
    assert!(config["mcp_servers"]["lemonade"]["command"].is_string());
}

/// T4 (guard; passes before and after). A Codex config of the person that sets `otel` leaves
/// `thread/start` without LEMON's, so that wiring the receiver in does not override the person.
#[test]
fn t4_a_driven_codex_session_keeps_the_otel_config_of_the_person() {
    let mut rig = Rig::new();
    fs::write(
        rig.home.join(".codex/config.toml"),
        "model = \"gpt-5\"\n\n[otel]\nenvironment = \"dev\"\nexporter = \"none\"\n",
    )
    .unwrap();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    receiver(&rig, &mut client);
    let config = codex_config(&rig, &mut client, &workspace, "t4-start");
    assert!(config.get("otel").is_none(), "{config}");
    assert!(config["mcp_servers"]["lemonade"].is_object(), "{config}");
}

/// T5. Before: a host whose ports 4338 to 4347 cannot be bound has no receiver, so its sessions
/// get nothing. After: it listens on a loopback port the system chose, `journal.status.otlp`
/// names it, and both agents are given that port.
#[test]
fn t5_a_host_whose_receiver_ports_are_taken_listens_on_a_port_the_system_gave() {
    let mut rig = Rig::new();
    print_environment(&rig);
    let (mut client, held) = rig.serve_with_busy_ports();
    let taken = held.local_addr().unwrap().port();
    let (port, token) = receiver(&rig, &mut client);
    assert_ne!(port, taken);
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "claude-code", "t5-claude");
    client.wait_state(session, "idle", 20 * SECOND);
    let got: HashMap<&str, String> = telemetry(&seen(&rig)).into_iter().collect();
    assert_eq!(
        got["OTEL_EXPORTER_OTLP_ENDPOINT"],
        format!("http://127.0.0.1:{port}")
    );
    assert_eq!(
        got["OTEL_EXPORTER_OTLP_HEADERS"],
        format!("Authorization=Bearer {token}")
    );
    let config = codex_config(&rig, &mut client, &workspace, "t5-codex");
    assert_eq!(
        config["otel"]["exporter"]["otlp-http"]["endpoint"],
        format!("http://127.0.0.1:{port}/v1/logs")
    );
}

/// T6 (O9 end to end). The stand-in cannot send HTTP itself, so the test is the exporter: it takes
/// the endpoint and header from the environment the stand-in printed, and sends an `api_request`
/// log record named by the session's agent session to them. Before: the environment holds neither,
/// so there is nothing to send to. After: the batch is answered 200 and the session's usage grows
/// by that request (over what the stand-in's own stream reported), once, even when the batch is
/// sent again.
#[test]
fn t6_an_api_request_sent_to_the_given_endpoint_and_token_is_one_usage_increment() {
    let mut rig = Rig::new();
    print_environment(&rig);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "claude-code", "t6-start");
    client.wait_state(session, "idle", 20 * SECOND);
    let environment = seen(&rig);
    let endpoint = environment
        .get("OTEL_EXPORTER_OTLP_ENDPOINT")
        .expect("an endpoint in the environment of the stand-in");
    let header = environment
        .get("OTEL_EXPORTER_OTLP_HEADERS")
        .expect("a header in the environment of the stand-in");
    let port: u16 = endpoint
        .strip_prefix("http://127.0.0.1:")
        .and_then(|port| port.parse().ok())
        .expect("a loopback endpoint");
    let token = header
        .strip_prefix("Authorization=Bearer ")
        .expect("a bearer token");
    let agent = client.show(session)["session"]["agentSession"]
        .as_str()
        .unwrap()
        .to_owned();
    let before = client.ok(
        "usage.show",
        json!({"workspace": workspace, "session": session}),
    )["usage"]
        .clone();

    let attribute = |key: &str, value: Value| json!({"key": key, "value": value});
    let batch = json!({"resourceLogs": [{
        "resource": {"attributes": [
            attribute("service.name", json!({"stringValue": "claude-code"})),
            attribute("session.id", json!({"stringValue": agent})),
        ]},
        "scopeLogs": [{"scope": {"name": "test"}, "logRecords": [{
            "timeUnixNano": "1800000000000000000",
            "severityText": "INFO",
            "body": {"stringValue": "claude_code.api_request"},
            "attributes": [
                attribute("event.name", json!({"stringValue": "claude_code.api_request"})),
                attribute("model", json!({"stringValue": "claude-opus-5-6"})),
                attribute("input_tokens", json!({"intValue": "1200"})),
                attribute("output_tokens", json!({"intValue": "340"})),
                attribute("cache_read_tokens", json!({"intValue": "300"})),
                attribute("cache_creation_tokens", json!({"intValue": "20"})),
                attribute("cost_usd", json!({"doubleValue": 0.0125})),
                attribute("request_id", json!({"stringValue": "req_t6"})),
            ],
        }]}],
    }]});
    assert_eq!(post_json(port, "/v1/logs", token, &batch), 200);
    assert_eq!(post_json(port, "/v1/logs", token, &batch), 200);
    let usage = client.ok(
        "usage.show",
        json!({"workspace": workspace, "session": session}),
    )["usage"]
        .clone();
    let grew = |field: &str| usage[field].as_i64().unwrap() - before[field].as_i64().unwrap();
    assert_eq!(grew("input"), 1200, "{before} {usage}");
    assert_eq!(grew("output"), 340, "{before} {usage}");
    assert_eq!(grew("cacheRead"), 300, "{before} {usage}");
    assert_eq!(grew("cacheWrite"), 20, "{before} {usage}");
    let models = usage["models"].as_array().unwrap();
    assert!(
        models
            .iter()
            .any(|m| m["model"] == "claude-opus-5-6" && m["input"] == 1200),
        "{usage}"
    );
    assert_eq!(client.otlp()["received"], 2, "{}", client.otlp());
}
