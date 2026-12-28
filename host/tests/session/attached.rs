//! Messages and stops of attached Codex sessions (docs/extension.md sections 11.6 and 7.4): the
//! host, started with a stand-in daemon that speaks WebSocket and replays the recorded attach
//! messages of codex-daemon-attach-0.177.4.jsonl (the stand-in of host/tests/transcript/attach.rs),
//! answers session.send, session.interrupt and session.stop of an attached session through the
//! daemon connection: turn/steer during a turn, turn/start when idle, turn/interrupt.
use super::support::*;
use lemonade_host::transcript::ws;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/journal/fixtures");
const THREAD: &str = "01a28518-4696-74c0-8346-43ecd7e1232d";
const SECOND: Duration = Duration::from_secs(1);

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

/// What the recording holds that the daemon answers with, its folder rewritten to the workspace.
struct Recording {
    initialize: Value,
    loaded: Value,
    resumed: Value,
}

fn recording(rig: &Rig) -> Recording {
    let text = fs::read_to_string(format!("{FIXTURES}/codex-daemon-attach-0.177.4.jsonl")).unwrap();
    let quoted = serde_json::to_string(&rig.repo.to_string_lossy()).unwrap();
    let text = text.replace("/work/repo", &quoted[1..quoted.len() - 1]);
    let lines: Vec<Value> = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let mut requests: Vec<(i64, String, Option<String>)> = Vec::new();
    let mut rec = Recording {
        initialize: Value::Null,
        loaded: Value::Null,
        resumed: Value::Null,
    };
    for line in &lines {
        let msg = &line["msg"];
        match line["dir"].as_str() {
            Some("out") => {
                if let (Some(id), Some(method)) = (msg["id"].as_i64(), msg["method"].as_str()) {
                    requests.push((
                        id,
                        method.to_owned(),
                        msg["params"]["threadId"].as_str().map(str::to_owned),
                    ));
                }
            }
            Some("in") => {
                if let Some(id) = msg["id"].as_i64()
                    && msg.get("method").is_none()
                    && let Some((_, method, thread)) = requests.iter().find(|(n, ..)| *n == id)
                {
                    match (method.as_str(), thread) {
                        ("initialize", _) => rec.initialize = msg.clone(),
                        ("thread/loaded/list", _) => rec.loaded = msg.clone(),
                        ("thread/resume", Some(t)) if t == THREAD => rec.resumed = msg.clone(),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    assert!(!rec.initialize.is_null() && !rec.loaded.is_null() && !rec.resumed.is_null());
    rec
}

/// The stand-in daemon: answers like the recorded one, keeps what the host sent, and pushes the
/// notifications a test asks for.
struct Daemon {
    writer: Arc<Mutex<Option<Writer>>>,
    received: Arc<Mutex<Vec<Value>>>,
    /// The daemon lists its loaded threads once the test opened the workspace.
    gate: Arc<AtomicBool>,
}

impl Daemon {
    fn push(&self, value: &Value) {
        let writer = wait_for(10 * SECOND, "the host's connection", || {
            self.writer.lock().unwrap().clone()
        });
        let frame = ws::encode(ws::TEXT, value.to_string().as_bytes(), None);
        let mut w = writer.lock().unwrap();
        w.write_all(&frame).unwrap();
        w.flush().unwrap();
    }

    fn received(&self, method: &str) -> Vec<Value> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .filter(|m| m["method"] == method)
            .cloned()
            .collect()
    }

    /// A turn of the thread starts or ends, and its status follows.
    fn turn_started(&self, turn: &str) {
        self.push(
            &json!({"method": "turn/started", "params": {"threadId": THREAD,
            "turn": {"id": turn, "status": "inProgress", "items": []}}}),
        );
    }

    fn turn_completed(&self, turn: &str, status: &str) {
        self.push(
            &json!({"method": "turn/completed", "params": {"threadId": THREAD,
            "turn": {"id": turn, "status": status, "items": []}}}),
        );
        self.push(
            &json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
            "status": {"type": "idle"}}}),
        );
    }
}

fn serve(rig: &Rig) -> Daemon {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let dir = rig.home.join(".codex").join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("app-server-control.tcp"), address.to_string()).unwrap();
    let rec = recording(rig);
    let daemon = Daemon {
        writer: Arc::new(Mutex::new(None)),
        received: Arc::new(Mutex::new(Vec::new())),
        gate: Arc::new(AtomicBool::new(false)),
    };
    let (shared_writer, received, gate) = (
        Arc::clone(&daemon.writer),
        Arc::clone(&daemon.received),
        Arc::clone(&daemon.gate),
    );
    thread::spawn(move || {
        let Ok((stream, _)) = listener.accept() else {
            return;
        };
        let mut reader: Box<dyn Read + Send> = Box::new(stream.try_clone().unwrap());
        let writer: Writer = Arc::new(Mutex::new(Box::new(stream)));
        let mut rest = Vec::new();
        let head = ws::read_head(&mut reader, &mut rest).unwrap();
        let key = ws::key_of_request(&head).expect("a Sec-WebSocket-Key");
        {
            let mut w = writer.lock().unwrap();
            w.write_all(ws::response(&key).as_bytes()).unwrap();
            w.flush().unwrap();
        }
        *shared_writer.lock().unwrap() = Some(Arc::clone(&writer));
        let send = |value: Value| {
            let frame = ws::encode(ws::TEXT, value.to_string().as_bytes(), None);
            let mut w = writer.lock().unwrap();
            let _ = w.write_all(&frame).and_then(|()| w.flush());
        };
        let mut decoder = ws::Decoder::new();
        let mut buffer = vec![0u8; 16 * 1024];
        loop {
            while let Ok(Some(message)) = decoder.read_message() {
                let ws::Message::Text(text) = message else {
                    continue;
                };
                let value: Value = serde_json::from_str(&text).unwrap();
                received.lock().unwrap().push(value.clone());
                let Some(id) = value.get("id").filter(|_| value.get("method").is_some()) else {
                    continue;
                };
                let answer = |result: &Value| {
                    let mut out = result.clone();
                    out["id"] = id.clone();
                    out
                };
                match value["method"].as_str().unwrap_or("") {
                    "initialize" => send(answer(&rec.initialize)),
                    "thread/loaded/list" => {
                        while !gate.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(10));
                        }
                        let mut loaded = rec.loaded.clone();
                        loaded["result"]["data"] = json!([THREAD]);
                        send(answer(&loaded));
                    }
                    "account/read" => send(
                        json!({"id": id, "result": {"account": {"type": "chatgpt", "planType": "plus"}, "requiresOpenaiAuth": false}}),
                    ),
                    "thread/resume" => send(answer(&rec.resumed)),
                    "turn/start" => send(
                        json!({"id": id, "result": {"turn": {"id": "turn-started", "status": "inProgress", "items": []}}}),
                    ),
                    _ => send(json!({"id": id, "result": {}})),
                }
            }
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => return,
                Ok(n) => decoder.feed(&buffer[..n]),
            }
        }
    });
    daemon
}

/// The attached session of the thread, once the host attached it.
fn attached_session(client: &mut Client, workspace: &str) -> i64 {
    wait_for(10 * SECOND, "the thread to be attached", || {
        let listed = client.ok("session.list", json!({"workspace": workspace}));
        listed["sessions"]
            .as_array()?
            .iter()
            .find(|s| s["agentSession"] == THREAD && s["control"] == "attached")
            .and_then(|s| s["id"].as_i64())
    })
}

fn state_of(client: &mut Client, session: i64) -> String {
    client.show(session)["session"]["state"]
        .as_str()
        .unwrap_or("")
        .to_owned()
}

fn wait_state_of(client: &mut Client, session: i64, state: &str) {
    wait_for(10 * SECOND, "the session state", || {
        (state_of(client, session) == state).then_some(())
    });
}

/// Starts the host with the daemon behind it and returns the attached session.
fn attach(rig: &mut Rig) -> (Client, Daemon, String, i64) {
    let daemon = serve(rig);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    daemon.gate.store(true, Ordering::SeqCst);
    let session = attached_session(&mut client, &workspace);
    // The thread is idle until a test starts a turn.
    daemon.push(
        &json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
        "status": {"type": "idle"}}}),
    );
    wait_state_of(&mut client, session, "idle");
    (client, daemon, workspace, session)
}

#[test]
fn a1_a_message_to_an_attached_session_is_turn_start_when_idle_and_turn_steer_during_a_turn() {
    let mut rig = Rig::new();
    let (mut client, daemon, _, session) = attach(&mut rig);

    // Idle: turn/start with the text, no process of LEMON involved.
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Start this", "change": "a-turn"}),
    );
    assert_eq!(sent["session"], session, "{sent}");
    assert_eq!(sent["delivered"], "turn", "{sent}");
    assert_eq!(sent["episode"], Value::Null, "{sent}");
    let starts = wait_for(10 * SECOND, "turn/start at the daemon", || {
        let all = daemon.received("turn/start");
        (!all.is_empty()).then_some(all)
    });
    assert_eq!(starts.len(), 1, "{starts:?}");
    assert_eq!(starts[0]["params"]["threadId"], THREAD);
    assert_eq!(starts[0]["params"]["input"][0]["text"], "Start this");
    assert!(
        rig.agent_pids().is_empty(),
        "no agent process of LEMON for an attached session"
    );

    // During a turn: turn/steer of the running turn.
    daemon.turn_started("turn-7");
    wait_state_of(&mut client, session, "running");
    let steered = client.ok(
        "session.send",
        json!({"session": session, "text": "Change course", "change": "a-steer"}),
    );
    assert_eq!(steered["delivered"], "steer", "{steered}");
    assert_eq!(steered["episode"], Value::Null, "{steered}");
    let steers = wait_for(10 * SECOND, "turn/steer at the daemon", || {
        let all = daemon.received("turn/steer");
        (!all.is_empty()).then_some(all)
    });
    assert_eq!(steers.len(), 1, "{steers:?}");
    assert_eq!(steers[0]["params"]["threadId"], THREAD);
    assert_eq!(steers[0]["params"]["expectedTurnId"], "turn-7");
    assert_eq!(steers[0]["params"]["input"][0]["text"], "Change course");

    // The same change ID sends nothing twice.
    let again = client.ok(
        "session.send",
        json!({"session": session, "text": "Change course", "change": "a-steer"}),
    );
    assert_eq!(again, steered);
    thread::sleep(Duration::from_millis(400));
    assert_eq!(daemon.received("turn/steer").len(), 1);
    assert!(
        lemonade_host::session::control::read_control(&rig.root, "codex", THREAD)
            .unwrap()
            .is_none(),
        "no control file for an attached session"
    );
}

#[test]
fn a2_interrupt_and_stop_of_an_attached_session_are_turn_interrupt_of_the_running_turn() {
    let mut rig = Rig::new();
    let (mut client, daemon, _, session) = attach(&mut rig);

    // No turn runs: an interrupt is refused, a stop returns the session as it is.
    let (kind, message) = client.refused(
        "session.interrupt",
        json!({"session": session, "change": "a-none"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        ("invalid", "The agent is not at work now.")
    );
    let stopped = client.ok(
        "session.stop",
        json!({"session": session, "change": "a-stop-idle"}),
    );
    assert_eq!(stopped["control"], "attached", "{stopped}");
    assert_eq!(stopped["state"], "idle", "{stopped}");
    assert!(daemon.received("turn/interrupt").is_empty());

    // A turn runs: the interrupt names it; the session is the result.
    daemon.turn_started("turn-3");
    wait_state_of(&mut client, session, "running");
    let interrupted = client.ok(
        "session.interrupt",
        json!({"session": session, "change": "a-interrupt"}),
    );
    assert_eq!(interrupted["id"], session, "{interrupted}");
    assert_eq!(interrupted["control"], "attached", "{interrupted}");
    let first = wait_for(10 * SECOND, "turn/interrupt at the daemon", || {
        let all = daemon.received("turn/interrupt");
        (!all.is_empty()).then_some(all)
    });
    assert_eq!(first.len(), 1, "{first:?}");
    assert_eq!(first[0]["params"]["threadId"], THREAD);
    assert_eq!(first[0]["params"]["turnId"], "turn-3");
    daemon.turn_completed("turn-3", "interrupted");
    wait_state_of(&mut client, session, "idle");

    // A stop during the next turn interrupts it too: the TUI owns the process.
    daemon.turn_started("turn-4");
    wait_state_of(&mut client, session, "running");
    let stopped = client.ok(
        "session.stop",
        json!({"session": session, "change": "a-stop"}),
    );
    assert_eq!(stopped["control"], "attached", "{stopped}");
    let both = wait_for(10 * SECOND, "the second turn/interrupt", || {
        let all = daemon.received("turn/interrupt");
        (all.len() == 2).then_some(all)
    });
    assert_eq!(both[1]["params"]["turnId"], "turn-4", "{both:?}");
    // The control file of an observed session is not written for an attached one.
    assert!(
        lemonade_host::session::control::read_control(&rig.root, "codex", THREAD)
            .unwrap()
            .is_none(),
        "no control file for an attached session"
    );
}
