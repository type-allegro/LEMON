//! The stand-in Codex daemon of the attached-session tests (docs/extension.md section 11.6): a
//! WebSocket server behind the TCP seam file that answers like the recorded daemon of
//! codex-daemon-attach-0.177.4.jsonl, keeps every message the host sent, and pushes the
//! notifications and server requests a test asks for. The approvals, sessions and questions test
//! binaries share it.
//!
//! It takes a new connection after the host's connection dropped (`drop_connection`), as the
//! daemon does when LEMON reconnects: what each connection received is kept apart, and a test can
//! say which threads it lists, how `thread/resume` answers and what it sends again after it.
#![allow(dead_code)]

use crate::support::{Client, Rig, wait_for};
use lemonade_host::transcript::ws;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/journal/fixtures");
/// The recorded thread the daemon lists as loaded.
pub const THREAD: &str = "01a28518-4696-74c0-8346-43ecd7e1232d";
pub const SECOND: Duration = Duration::from_secs(1);

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

/// What the recording holds that the daemon answers with, its folder rewritten to the workspace.
struct Recording {
    initialize: Value,
    loaded: Value,
    resumed: Value,
    /// The approval request the recorded daemon sent for the thread.
    approval: Value,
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
        approval: Value::Null,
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
                if msg["method"] == "item/commandExecution/requestApproval"
                    && msg["params"]["threadId"] == THREAD
                {
                    rec.approval = msg.clone();
                } else if let Some(id) = msg["id"].as_i64()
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
    assert!(!rec.approval.is_null(), "the recorded approval request");
    rec
}

/// What the daemon answers that a test can change.
#[derive(Default)]
struct Script {
    /// The threads `thread/loaded/list` names (the recorded thread when not set).
    loaded: Option<Vec<String>>,
    /// The thread status `thread/resume` answers with (the recorded one when not set).
    status: Option<Value>,
    /// `thread/resume` answers "no rollout found": the thread is gone.
    gone: bool,
    /// What the daemon sends right after it answers `thread/resume`, as it sends again the
    /// requests of the thread that still wait.
    after_resume: Vec<Value>,
    /// `turn/start` is refused: no turn begins.
    refuses_turns: bool,
    /// `thread/resume` names no model.
    hides_model: bool,
    /// The thread that started this one, as `thread/resume` names it.
    parent: Option<String>,
    /// What it does with a message of the host.
    messages: Messages,
}

/// What the daemon does with `turn/start` and `turn/steer`.
#[derive(Default, Clone)]
pub enum Messages {
    /// It says yes, and nothing follows.
    #[default]
    Heard,
    /// It takes the message as codex-cli 0.180.0 does: the turn goes on or begins, and its item comes.
    Taken,
    /// It refuses with these words.
    Refused(&'static str),
    /// It refuses `turn/steer` because the turn is over, and takes `turn/start`.
    TurnOver,
    /// It never answers.
    Silent,
}

/// The stand-in daemon.
pub struct Daemon {
    writer: Arc<Mutex<Option<Writer>>>,
    /// What the host sent, with the number of the connection it came on (from 1).
    received: Arc<Mutex<Vec<(usize, Value)>>>,
    /// The daemon lists its loaded threads once the test opened the workspace.
    gate: Arc<AtomicBool>,
    /// The approval request the recorded daemon sent for the thread.
    pub approval: Value,
    /// The connections the host opened.
    connections: Arc<AtomicUsize>,
    /// The connection open now.
    stream: Arc<Mutex<Option<TcpStream>>>,
    script: Arc<Mutex<Script>>,
    /// The seam file that names the daemon's address.
    seam: PathBuf,
}

impl Daemon {
    /// From now on it answers which threads it has loaded, and the host attaches them.
    pub fn lists(&self) {
        self.gate.store(true, Ordering::SeqCst);
    }

    /// It is slow: the next host does not hear which threads it has loaded before `lists_after`.
    pub fn keeps_its_list(&self) {
        self.gate.store(false, Ordering::SeqCst);
    }

    /// `lists` once `wait` is over, while the test goes on.
    pub fn lists_after(&self, wait: Duration) {
        let gate = Arc::clone(&self.gate);
        thread::spawn(move || {
            thread::sleep(wait);
            gate.store(true, Ordering::SeqCst);
        });
    }

    pub fn push(&self, value: &Value) {
        let writer = wait_for(10 * SECOND, "the host's connection", || {
            self.writer.lock().unwrap().clone()
        });
        let frame = ws::encode(ws::TEXT, value.to_string().as_bytes(), None);
        let mut w = writer.lock().unwrap();
        w.write_all(&frame).unwrap();
        w.flush().unwrap();
    }

    /// The requests and notifications of `method` the host sent.
    pub fn received(&self, method: &str) -> Vec<Value> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, m)| m["method"] == method)
            .map(|(_, m)| m.clone())
            .collect()
    }

    /// The requests and notifications of `method` the host sent on connection `connection`.
    pub fn received_on(&self, connection: usize, method: &str) -> Vec<Value> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .filter(|(n, m)| *n == connection && m["method"] == method)
            .map(|(_, m)| m.clone())
            .collect()
    }

    /// The host's answers to the server request `id`.
    pub fn answers(&self, id: &Value) -> Vec<Value> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, m)| m.get("method").is_none() && &m["id"] == id)
            .map(|(_, m)| m.clone())
            .collect()
    }

    /// The host's answers to the server request `id` of connection `connection`: each
    /// connection numbers the daemon's requests anew.
    pub fn answers_on(&self, connection: usize, id: &Value) -> Vec<Value> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .filter(|(n, m)| *n == connection && m.get("method").is_none() && &m["id"] == id)
            .map(|(_, m)| m.clone())
            .collect()
    }

    /// The host's one answer to the server request `id` of connection `connection`, once it came.
    pub fn answer_on(&self, connection: usize, id: &Value) -> Value {
        let answers = wait_for(10 * SECOND, "the host's answer", || {
            let all = self.answers_on(connection, id);
            (!all.is_empty()).then_some(all)
        });
        assert_eq!(answers.len(), 1, "one answer: {answers:?}");
        answers[0]["result"].clone()
    }

    /// The connections the host opened so far.
    pub fn connections(&self) -> usize {
        self.connections.load(Ordering::SeqCst)
    }

    /// Closes the host's connection, as a daemon whose socket drops does. What the test pushes
    /// next goes to the host's next connection.
    pub fn drop_connection(&self) {
        *self.writer.lock().unwrap() = None;
        if let Some(stream) = self.stream.lock().unwrap().take() {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }

    /// The daemon is gone: its socket is not there any more, and the connection drops.
    pub fn vanish(&self) {
        let _ = fs::remove_file(&self.seam);
        self.drop_connection();
    }

    /// Waits until the host connected `count` times and subscribed to the thread on the last
    /// connection (its `thread/resume` was answered).
    pub fn wait_resubscribed(&self, count: usize) {
        wait_for(10 * SECOND, "the host to subscribe again", || {
            (self.connections() >= count && !self.received_on(count, "thread/resume").is_empty())
                .then_some(())
        });
    }

    /// The threads `thread/loaded/list` names from now on.
    pub fn set_loaded(&self, threads: &[&str]) {
        self.script.lock().unwrap().loaded =
            Some(threads.iter().map(|t| (*t).to_owned()).collect());
    }

    /// The thread status `thread/resume` answers with from now on.
    pub fn set_resume_status(&self, status: Value) {
        self.script.lock().unwrap().status = Some(status);
    }

    /// `turn/start` is refused from now on, as by a Codex that is not logged in.
    pub fn set_refuses_turns(&self) {
        self.script.lock().unwrap().refuses_turns = true;
    }

    /// What it does with the messages of the host from now on.
    pub fn set_messages(&self, messages: Messages) {
        self.script.lock().unwrap().messages = messages;
    }

    /// Codex asks `questions` with the call `call` and goes on with the turn.
    pub fn asks_aside(&self, turn: &str, call: &str, text: &str, questions: &Value) {
        for method in ["item/started", "item/completed"] {
            self.push(
                &json!({"method": method, "params": {"threadId": THREAD, "turnId": turn,
                "item": {"type": "agentMessage", "id": call, "text": text,
                "phase": "final_answer", "memoryCitation": null, "delivery": "async",
                "questions": questions}}}),
            );
        }
    }

    /// A message of the person that another client sent into `turn`.
    pub fn person_says(&self, turn: &str, item: &str, text: &str) {
        for message in user_message(turn, item, text) {
            self.push(&message);
        }
    }

    /// Whether `thread/resume` names the thread's model from now on, as the recorded one does.
    pub fn set_names_model(&self, names: bool) {
        self.script.lock().unwrap().hides_model = !names;
    }

    /// `thread/resume` names the thread as one that `parent` started, a sub-agent's.
    pub fn set_parent(&self, parent: &str) {
        self.script.lock().unwrap().parent = Some(parent.to_owned());
    }

    /// `thread/resume` answers "no rollout found" from now on.
    pub fn set_gone(&self) {
        self.script.lock().unwrap().gone = true;
    }

    /// What the daemon sends right after it answers `thread/resume` from now on.
    pub fn set_after_resume(&self, messages: Vec<Value>) {
        self.script.lock().unwrap().after_resume = messages;
    }

    /// Waits for the host's answer to the server request `id` and returns its `result`.
    pub fn answer(&self, id: &Value) -> Value {
        let answers = wait_for(10 * SECOND, "the host's answer", || {
            let all = self.answers(id);
            (!all.is_empty()).then_some(all)
        });
        assert_eq!(answers.len(), 1, "one answer: {answers:?}");
        answers[0]["result"].clone()
    }

    /// Waits for the requests of `method` until there are `count`.
    pub fn wait_received(&self, method: &str, count: usize) -> Vec<Value> {
        wait_for(10 * SECOND, method, || {
            let all = self.received(method);
            (all.len() >= count).then_some(all)
        })
    }

    /// A server request of the daemon for the thread.
    pub fn request(&self, id: &Value, method: &str, params: &Value) {
        self.push(&json!({"method": method, "id": id, "params": params}));
    }

    /// Another client (the TUI) answered the server request `id`.
    pub fn resolved(&self, id: &Value) {
        self.push(
            &json!({"method": "serverRequest/resolved", "params": {"threadId": THREAD,
            "requestId": id}}),
        );
    }

    /// A turn of the thread starts or ends, and its status follows.
    pub fn turn_started(&self, turn: &str) {
        self.push(
            &json!({"method": "turn/started", "params": {"threadId": THREAD,
            "turn": {"id": turn, "status": "inProgress", "items": []}}}),
        );
    }

    pub fn turn_completed(&self, turn: &str, status: &str) {
        self.push(
            &json!({"method": "turn/completed", "params": {"threadId": THREAD,
            "turn": {"id": turn, "status": status, "items": []}}}),
        );
        self.push(
            &json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
            "status": {"type": "idle"}}}),
        );
    }

    /// A command item of the turn starts or completes.
    pub fn command_started(&self, turn: &str, item: &str, command: &str) {
        self.push(
            &json!({"method": "item/started", "params": {"threadId": THREAD,
            "turnId": turn, "item": {"type": "commandExecution", "id": item,
            "command": command, "cwd": "/", "processId": null, "status": "inProgress",
            "commandActions": [], "aggregatedOutput": null, "exitCode": null,
            "durationMs": null}}}),
        );
    }

    pub fn command_completed(&self, turn: &str, item: &str, command: &str) {
        self.push(
            &json!({"method": "item/completed", "params": {"threadId": THREAD,
            "turnId": turn, "item": {"type": "commandExecution", "id": item,
            "command": command, "cwd": "/", "processId": null, "status": "completed",
            "commandActions": [], "aggregatedOutput": "", "exitCode": 0,
            "durationMs": 5}}}),
        );
    }
}

/// Starts the stand-in daemon behind the seam file of `rig`'s CODEX_HOME.
pub fn serve(rig: &Rig) -> Daemon {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let dir = rig.home.join(".codex").join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    let seam = dir.join("app-server-control.tcp");
    fs::write(&seam, address.to_string()).unwrap();
    let rec = Arc::new(recording(rig));
    let daemon = Daemon {
        writer: Arc::new(Mutex::new(None)),
        received: Arc::new(Mutex::new(Vec::new())),
        gate: Arc::new(AtomicBool::new(false)),
        approval: rec.approval.clone(),
        connections: Arc::new(AtomicUsize::new(0)),
        stream: Arc::new(Mutex::new(None)),
        script: Arc::new(Mutex::new(Script::default())),
        seam,
    };
    let (shared_writer, received, gate, connections, current, script) = (
        Arc::clone(&daemon.writer),
        Arc::clone(&daemon.received),
        Arc::clone(&daemon.gate),
        Arc::clone(&daemon.connections),
        Arc::clone(&daemon.stream),
        Arc::clone(&daemon.script),
    );
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else {
                return;
            };
            let number = connections.fetch_add(1, Ordering::SeqCst) + 1;
            *current.lock().unwrap() = stream.try_clone().ok();
            let (shared_writer, received, gate, script, rec) = (
                Arc::clone(&shared_writer),
                Arc::clone(&received),
                Arc::clone(&gate),
                Arc::clone(&script),
                Arc::clone(&rec),
            );
            thread::spawn(move || {
                connection(
                    number,
                    stream,
                    &rec,
                    &shared_writer,
                    &received,
                    &gate,
                    &script,
                );
            });
        }
    });
    daemon
}

/// What the daemon tells of a message of the person.
fn user_message(turn: &str, item: &str, text: &str) -> [Value; 2] {
    ["item/started", "item/completed"].map(|method| {
        json!({"method": method, "params": {"threadId": THREAD, "turnId": turn,
            "item": {"type": "userMessage", "id": item, "clientId": null,
            "content": [{"type": "text", "text": text, "text_elements": []}]}}})
    })
}

/// What the daemon sends after a message of the host that it takes.
fn taken(id: &Value, request: &Value) -> Vec<Value> {
    let params = &request["params"];
    let text = params["input"][0]["text"].as_str().unwrap_or_default();
    let item = format!("user-{id}");
    if let Some(turn) = params["expectedTurnId"].as_str() {
        let mut sent = vec![json!({"id": id, "result": {"turnId": turn}})];
        sent.extend(user_message(turn, &item, text));
        return sent;
    }
    let turn = format!("turn-{id}");
    let begun = json!({"id": turn, "status": "inProgress", "items": []});
    let mut sent = vec![
        json!({"id": id, "result": {"turn": begun}}),
        json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
            "status": {"type": "active", "activeFlags": []}}}),
        json!({"method": "turn/started", "params": {"threadId": THREAD, "turn": begun}}),
    ];
    sent.extend(user_message(&turn, &item, text));
    sent
}

/// One connection of the host: the WebSocket handshake, then the answers of the recorded daemon.
fn connection(
    number: usize,
    stream: TcpStream,
    rec: &Recording,
    shared_writer: &Mutex<Option<Writer>>,
    received: &Mutex<Vec<(usize, Value)>>,
    gate: &AtomicBool,
    script: &Mutex<Script>,
) {
    {
        let mut reader: Box<dyn Read + Send> = Box::new(stream.try_clone().unwrap());
        let writer: Writer = Arc::new(Mutex::new(Box::new(stream)));
        let mut rest = Vec::new();
        let Ok(head) = ws::read_head(&mut reader, &mut rest) else {
            return;
        };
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
        decoder.feed(&rest);
        let mut buffer = vec![0u8; 16 * 1024];
        loop {
            while let Ok(Some(message)) = decoder.read_message() {
                let ws::Message::Text(text) = message else {
                    continue;
                };
                let value: Value = serde_json::from_str(&text).unwrap();
                received.lock().unwrap().push((number, value.clone()));
                let Some(id) = value.get("id").filter(|_| value.get("method").is_some()) else {
                    continue;
                };
                let answer = |result: &Value| {
                    let mut out = result.clone();
                    out["id"] = id.clone();
                    out
                };
                let messages = script.lock().unwrap().messages.clone();
                match value["method"].as_str().unwrap_or("") {
                    method @ ("turn/start" | "turn/steer")
                        if !matches!(messages, Messages::Heard) =>
                    {
                        let refusal = match messages {
                            Messages::Silent => continue,
                            Messages::Refused(why) => Some(why),
                            Messages::TurnOver if method == "turn/steer" => {
                                Some("no active turn to steer")
                            }
                            _ => None,
                        };
                        if let Some(why) = refusal {
                            send(json!({"id": id, "error": {"code": -32600, "message": why}}));
                            continue;
                        }
                        for message in taken(id, &value) {
                            send(message);
                        }
                    }
                    "initialize" => send(answer(&rec.initialize)),
                    "thread/loaded/list" => {
                        while !gate.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(10));
                        }
                        let listed = script
                            .lock()
                            .unwrap()
                            .loaded
                            .clone()
                            .unwrap_or_else(|| vec![THREAD.to_owned()]);
                        let mut loaded = rec.loaded.clone();
                        loaded["result"]["data"] = json!(listed);
                        send(answer(&loaded));
                    }
                    "account/read" => send(
                        json!({"id": id, "result": {"account": {"type": "chatgpt", "planType": "plus"}, "requiresOpenaiAuth": false}}),
                    ),
                    "thread/resume" => {
                        let (gone, status, after, hides_model, parent) = {
                            let s = script.lock().unwrap();
                            (
                                s.gone,
                                s.status.clone(),
                                s.after_resume.clone(),
                                s.hides_model,
                                s.parent.clone(),
                            )
                        };
                        if gone {
                            send(json!({"id": id, "error": {"code": -32600,
                                "message": format!("no rollout found for thread id {THREAD}")}}));
                        } else {
                            let mut resumed = answer(&rec.resumed);
                            if let Some(status) = status {
                                resumed["result"]["thread"]["status"] = status;
                            }
                            if hides_model {
                                resumed["result"]["model"] = Value::Null;
                                resumed["result"]["thread"]["model"] = Value::Null;
                            }
                            if let Some(parent) = parent {
                                resumed["result"]["thread"]["parentThreadId"] = json!(parent);
                                resumed["result"]["thread"]["threadSource"] = json!("subagent");
                            }
                            send(resumed);
                            for message in after {
                                send(message);
                            }
                        }
                    }
                    "turn/start" if script.lock().unwrap().refuses_turns => send(
                        json!({"id": id, "error": {"code": -32603, "message": "Not logged in"}}),
                    ),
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
    }
}

/// The attached session of the thread, once the host attached it.
pub fn attached_session(client: &mut Client, workspace: &str) -> i64 {
    wait_for(10 * SECOND, "the thread to be attached", || {
        let listed = client.ok("session.list", json!({"workspace": workspace}));
        listed["sessions"]
            .as_array()?
            .iter()
            .find(|s| s["agentSession"] == THREAD && s["control"] == "attached")
            .and_then(|s| s["id"].as_i64())
    })
}

pub fn state_of(client: &mut Client, session: i64) -> String {
    client.show(session)["session"]["state"]
        .as_str()
        .unwrap_or("")
        .to_owned()
}

pub fn wait_state_of(client: &mut Client, session: i64, state: &str) {
    wait_for(10 * SECOND, &format!("the session state {state}"), || {
        (state_of(client, session) == state).then_some(())
    });
}

/// Starts the host with the daemon behind it and returns the attached session, idle.
pub fn attach(rig: &mut Rig) -> (Client, Daemon, String, i64) {
    let daemon = serve(rig);
    let (client, workspace, session) = attach_to(rig, &daemon);
    (client, daemon, workspace, session)
}

/// `attach` to a daemon that runs already, with what the test told it to answer.
pub fn attach_to(rig: &mut Rig, daemon: &Daemon) -> (Client, String, i64) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    daemon.lists();
    let session = attached_session(&mut client, &workspace);
    daemon.push(
        &json!({"method": "thread/status/changed", "params": {"threadId": THREAD,
        "status": {"type": "idle"}}}),
    );
    wait_state_of(&mut client, session, "idle");
    (client, workspace, session)
}

/// The pending approvals of `session`, once there is one.
pub fn pending_approval(client: &mut Client, session: i64) -> Value {
    wait_for(10 * SECOND, "the pending approval", || {
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| a["session"] == json!(session))
                    .cloned()
            })
    })
}

/// The approval `id`, once it is in `state`.
pub fn approval_in(client: &mut Client, id: &Value, state: &str) -> Value {
    wait_for(10 * SECOND, &format!("the approval {state}"), || {
        client.ok("approval.list", json!({}))["approvals"]
            .as_array()
            .and_then(|list| list.iter().find(|a| &a["id"] == id).cloned())
            .filter(|a| a["state"] == state)
    })
}

/// The pending questions of `session`, once there are `count`.
pub fn pending_questions(client: &mut Client, session: i64, count: usize) -> Vec<Value> {
    wait_for(10 * SECOND, "the pending questions", || {
        let listed = client.ok("question.list", json!({"state": "pending"}));
        let mine: Vec<Value> = listed["questions"]
            .as_array()?
            .iter()
            .filter(|q| q["session"] == json!(session))
            .cloned()
            .collect();
        (mine.len() >= count).then_some(mine)
    })
}

/// The question `id`, once it is in `state`.
pub fn question_in(client: &mut Client, id: &Value, state: &str) -> Value {
    wait_for(10 * SECOND, &format!("the question {state}"), || {
        client.ok("question.list", json!({}))["questions"]
            .as_array()
            .and_then(|list| list.iter().find(|q| &q["id"] == id).cloned())
            .filter(|q| q["state"] == state)
    })
}
