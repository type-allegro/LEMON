//! C9 and C10: a stand-in daemon speaks WebSocket and replays the recorded attach messages of
//! `codex-daemon-attach-0.177.4.jsonl` (docs/extension.md section 11.6). Over a loopback socket on
//! every platform, through the host's test seam (with `LEMON_TEST_CODEX_DAEMON_TCP=1` the host
//! reads the address from `app-server-control.tcp` next to the Unix socket's place); on Unix over
//! the Unix socket itself; on Windows through the stand-in `codex app-server proxy` that the host
//! finds in `LEMON_AGENT_BIN_DIR`, the way it reaches the real daemon there.
use super::support::*;
use lemonade_host::{
    app::App,
    standin::iso,
    transcript::{Transcripts, ws},
};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    fs,
    io::{Read, Write},
    net::{Shutdown, TcpListener},
    path::Path,
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// The switch of the host's test seam (section 27.1).
const TCP_SEAM: &str = "LEMON_TEST_CODEX_DAEMON_TCP";
/// The stand-in daemon does not know `thread/unsubscribe`.
static KEEPS: AtomicBool = AtomicBool::new(false);
/// Names the one test that a child of this test binary runs (`in_child`).
const CHILD: &str = "LEMON_TEST_ATTACH_CHILD";

/// Runs the test `test` of this binary (its path, such as `attach::c9_…`) again, in a child of
/// this test binary whose environment has from its start what the host reads from its process:
/// `LEMON_EXTERNAL_PROVIDERS=off`, a temporary HOME, USERPROFILE, CODEX_HOME, CLAUDE_CONFIG_DIR
/// and XDG folders, and the variables `prepare` returns (it writes what they name into the
/// temporary folder it is given). Setting them in this running test process instead would race
/// the other tests' threads. Returns true in the child, where the test goes on; here it checks
/// that the child ran that one test and passed it, and returns false.
pub(super) fn in_child(
    test: &str,
    prepare: impl FnOnce(&Path) -> Vec<(&'static str, OsString)>,
) -> bool {
    if std::env::var_os(CHILD).is_some_and(|v| v == test) {
        return true;
    }
    let dir = tempfile::Builder::new()
        .prefix("lemon-attach-")
        .tempdir()
        .unwrap();
    let base = canon(dir.path());
    let home = base.join("home");
    fs::create_dir_all(&home).unwrap();
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([test, "--exact", "--test-threads=1"])
        .env(CHILD, test)
        .env("LEMON_EXTERNAL_PROVIDERS", "off")
        .env("HOME", &home)
        .env("USERPROFILE", &home)
        // On Windows the data of LEMON lies inside the profile, and a rig makes its folder here.
        .envs(
            cfg!(windows)
                .then_some([("TEMP", &home), ("TMP", &home)])
                .into_iter()
                .flatten(),
        )
        .env("CODEX_HOME", home.join(".codex"))
        .env("CLAUDE_CONFIG_DIR", home.join(".claude"))
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env("XDG_DATA_HOME", home.join(".local").join("share"))
        .env_remove(TCP_SEAM)
        .env_remove("LEMON_AGENT_BIN_DIR")
        .env_remove("LEMON_STANDIN_LOG");
    for (key, value) in prepare(&base) {
        command.env(key, value);
    }
    let output = command.output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("test result: ok. 1 passed"),
        "the child that ran {test} did not pass it:\n{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    false
}

/// The environment of a test whose host reaches the stand-in daemon through the seam.
pub(super) fn seam(_: &Path) -> Vec<(&'static str, OsString)> {
    vec![(TCP_SEAM, OsString::from("1"))]
}

const THREAD_A: &str = "01a28517-1831-7562-bb0a-719b2150a81f";
const THREAD_B: &str = "01a28518-4696-74c0-8346-43ecd7e1232d";
const THREAD_GONE: &str = "01a28518-49e4-7e11-94ed-70a56c81f945";

/// What the recording holds, with `/work/repo` replaced by the workspace.
struct Recording {
    initialize: Value,
    loaded: Value,
    /// thread → the answer to its `thread/resume` (result or error).
    resumed: Vec<(String, Value)>,
    /// Notifications after each resume, by thread.
    notifications: Vec<(String, Value)>,
    approval: Value,
    resolved: Value,
}

fn recording(rig: &Rig) -> Recording {
    let text = fs::read_to_string(format!("{FIXTURES}/codex-daemon-attach-0.177.4.jsonl")).unwrap();
    let quoted = serde_json::to_string(&rig.repo.to_string_lossy()).unwrap();
    let text = text.replace("/work/repo", &quoted[1..quoted.len() - 1]);
    let lines: Vec<Value> = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let mut rec = Recording {
        initialize: Value::Null,
        loaded: Value::Null,
        resumed: Vec::new(),
        notifications: Vec::new(),
        approval: Value::Null,
        resolved: Value::Null,
    };
    let mut requests: Vec<(i64, String, Option<String>)> = Vec::new();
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
                {
                    let Some((_, method, thread)) = requests.iter().find(|(n, ..)| *n == id) else {
                        continue;
                    };
                    match (method.as_str(), thread) {
                        ("initialize", _) => rec.initialize = msg.clone(),
                        ("thread/loaded/list", _) => rec.loaded = msg.clone(),
                        ("thread/resume", Some(t)) => rec.resumed.push((t.clone(), msg.clone())),
                        _ => {}
                    }
                } else if let Some(method) = msg["method"].as_str() {
                    let thread = msg["params"]["threadId"].as_str().map(str::to_owned);
                    match (method, thread) {
                        ("item/commandExecution/requestApproval", Some(t))
                            if t == THREAD_A && rec.approval.is_null() =>
                        {
                            rec.approval = msg.clone()
                        }
                        ("item/commandExecution/requestApproval", _) => {}
                        ("serverRequest/resolved", _) => rec.resolved = msg.clone(),
                        ("deprecationNotice", _) => {}
                        (_, Some(t)) => rec.notifications.push((t, msg.clone())),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    assert!(!rec.initialize.is_null() && !rec.loaded.is_null() && !rec.approval.is_null());
    rec
}

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

/// The stand-in daemon: answers like the recorded one and pushes what the recording pushed.
struct Daemon {
    writer: Writer,
    received: Arc<Mutex<Vec<(String, Value)>>>,
    shutdown: Box<dyn Fn() + Send>,
}

impl Daemon {
    fn push(&self, value: &Value) {
        let frame = ws::encode(ws::TEXT, value.to_string().as_bytes(), None);
        let mut w = self.writer.lock().unwrap();
        w.write_all(&frame).unwrap();
        w.flush().unwrap();
    }

    fn received(&self) -> Vec<Value> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .map(|(_, v)| v.clone())
            .collect()
    }

    fn raw(&self) -> Vec<String> {
        self.received
            .lock()
            .unwrap()
            .iter()
            .map(|(t, _)| t.clone())
            .collect()
    }
}

fn serve(
    mut reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    shutdown: Box<dyn Fn() + Send>,
    rec: Recording,
) -> Daemon {
    let writer: Writer = Arc::new(Mutex::new(writer));
    let received = Arc::new(Mutex::new(Vec::new()));
    let daemon = Daemon {
        writer: Arc::clone(&writer),
        received: Arc::clone(&received),
        shutdown,
    };
    thread::spawn(move || {
        let mut rest = Vec::new();
        let head = ws::read_head(&mut reader, &mut rest).unwrap();
        let key = ws::key_of_request(&head).expect("a Sec-WebSocket-Key");
        {
            let mut w = writer.lock().unwrap();
            w.write_all(ws::response(&key).as_bytes()).unwrap();
            w.flush().unwrap();
        }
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
                received.lock().unwrap().push((text, value.clone()));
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
                    "thread/loaded/list" => send(answer(&rec.loaded)),
                    "account/read" => send(
                        json!({"id": id, "result": {"account": {"type": "chatgpt", "planType": "plus"}, "requiresOpenaiAuth": false}}),
                    ),
                    "thread/resume" => {
                        let thread = value["params"]["threadId"]
                            .as_str()
                            .unwrap_or("")
                            .to_owned();
                        if let Some((_, result)) = rec.resumed.iter().find(|(t, _)| *t == thread) {
                            send(answer(result));
                            for (t, note) in &rec.notifications {
                                if *t == thread {
                                    send(note.clone());
                                }
                            }
                            if thread == THREAD_A {
                                send(rec.approval.clone());
                            }
                        } else {
                            send(
                                json!({"error": {"code": -32600, "message": format!("no rollout found for thread id {thread}")}, "id": id}),
                            );
                        }
                    }
                    "thread/unsubscribe" if KEEPS.load(Ordering::Relaxed) => {
                        send(json!({"id": id, "error": {"code": -32601, "message": "unknown"}}));
                    }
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

fn wait<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(20));
    }
}

fn session_of(rig: &Rig, thread: &str) -> Option<i64> {
    rig.query(|c| {
        c.query_row(
            "SELECT id FROM sessions WHERE actor='codex' AND agent_session=?1",
            [thread],
            |r| r.get(0),
        )
        .ok()
    })
}

/// The stand-in daemon on loopback TCP, its address in the seam's file.
fn start(rig: &Rig) -> (Transcripts, Daemon) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("app-server-control.tcp"), address.to_string()).unwrap();
    connect_on(rig, listener)
}

/// `start` for the host of a window (docs/desktop.md section 6.8).
fn start_for_window(rig: &Rig) -> (Transcripts, Daemon) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("app-server-control.tcp"), address.to_string()).unwrap();
    let t = rig.attaching();
    t.attend_by_hand(&Arc::new(App::new(true)));
    connect_to(rig, t, listener)
}

/// Accepts the host's connection on a thread so that its first pass does not block.
fn connect_on(rig: &Rig, listener: TcpListener) -> (Transcripts, Daemon) {
    connect_to(rig, rig.attaching(), listener)
}

fn connect_to(rig: &Rig, t: Transcripts, listener: TcpListener) -> (Transcripts, Daemon) {
    let rec = recording(rig);
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let reader = stream.try_clone().unwrap();
        let closer = stream.try_clone().unwrap();
        let daemon = serve(
            Box::new(reader),
            Box::new(stream),
            Box::new(move || {
                let _ = closer.shutdown(Shutdown::Both);
            }),
            rec,
        );
        let _ = tx.send(daemon);
    });
    // The first pass connects: the socket is there.
    t.pass(&rig.shared, false);
    let daemon = rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the host did not connect");
    (t, daemon)
}

fn attached(rig: &Rig, t: &Transcripts, thread: &str) -> i64 {
    wait("the thread to be attached", || {
        t.pass(&rig.shared, false);
        let id = session_of(rig, thread)?;
        let control: Option<String> = rig.query(|c| {
            c.query_row("SELECT control FROM sessions WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .ok()
            .flatten()
        });
        (control.as_deref() == Some("attached")).then_some(id)
    })
}

#[test]
fn c9_the_host_attaches_to_loaded_threads_and_receives_their_events() {
    if !in_child(
        "attach::c9_the_host_attaches_to_loaded_threads_and_receives_their_events",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let (t, daemon) = start(&rig);
    let a = attached(&rig, &t, THREAD_A);
    let b = attached(&rig, &t, THREAD_B);
    assert_ne!(a, b);
    assert!(t.attached(a) && t.attached(b));
    assert_eq!(t.daemon().as_str(), "connected");
    // The thread that is not loaded any more has no session.
    assert_eq!(session_of(&rig, THREAD_GONE), None);

    // Each session began when Codex created its thread, not when LEMON saw it.
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM sessions WHERE id IN ({a},{b})
               AND started IN (1797529212000, 1797529290000) AND updated>started"
        )),
        2
    );

    // The handshake, in the recorded order and shape.
    let received = daemon.received();
    assert_eq!(received[0]["method"], "initialize");
    assert_eq!(received[0]["params"]["clientInfo"]["name"], "lemonade");
    assert_eq!(received[0]["jsonrpc"], "2.0");
    assert_eq!(received[1]["method"], "initialized");
    assert!(received.iter().any(|m| m["method"] == "thread/loaded/list"));
    let resumed: Vec<&str> = received
        .iter()
        .filter(|m| m["method"] == "thread/resume")
        .filter_map(|m| m["params"]["threadId"].as_str())
        .collect();
    assert_eq!(resumed, [THREAD_A, THREAD_B, THREAD_GONE]);
    for m in received.iter().filter(|m| m["method"] == "thread/resume") {
        assert_eq!(m["params"]["excludeTurns"], true);
    }
    // Every client message is a text frame the way the recording shows them.
    assert!(daemon.raw()[0].starts_with(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"lemonade""#
    ));

    // Live events: the command of the recording and the token updates.
    wait("the command and the usage", || {
        t.pass(&rig.shared, false);
        let commands = rig.count(&format!(
            "SELECT COUNT(*) FROM events WHERE session={a} AND kind='command'"
        ));
        let usage = rig.count(&format!(
            "SELECT COUNT(*) FROM usage_events WHERE session={a}"
        ));
        (commands >= 1 && usage >= 1).then_some(())
    });
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM sessions WHERE id IN ({a},{b}) AND control='attached'"
        )),
        2
    );
    // The Codex totals arrive as a delta against what the session holds: the second update with
    // the same totals adds nothing.
    let usage_a = rig.count(&format!(
        "SELECT SUM(input) FROM usage_events WHERE session={a}"
    ));
    for _ in 0..5 {
        t.pass(&rig.shared, false);
    }
    assert_eq!(
        rig.count(&format!(
            "SELECT SUM(input) FROM usage_events WHERE session={a}"
        )),
        usage_a
    );

    // The daemon goes away: the sessions are observed again and the host says so.
    (daemon.shutdown)();
    wait("the detach", || {
        t.pass(&rig.shared, false);
        (rig.count(&format!(
            "SELECT COUNT(*) FROM sessions WHERE id IN ({a},{b}) AND control='attached'"
        )) == 0)
            .then_some(())
    });
    assert_eq!(t.daemon().as_str(), "failed");
    assert!(!t.attached(a));
    // Each of them says why, for the note in its header.
    let link: String = rig.query(|c| {
        c.query_row("SELECT link FROM sessions WHERE id=?1", [a], |r| r.get(0))
            .unwrap()
    });
    assert!(link.contains("session.unread.daemonGone"), "{link}");
}

/// The threads of what the host asked with `method`, in this order.
fn asked(daemon: &Daemon, method: &str) -> Vec<String> {
    let received = daemon.received();
    let of_method = received.iter().filter(|m| m["method"] == method);
    let threads = of_method.filter_map(|m| m["params"]["threadId"].as_str());
    threads.map(str::to_owned).collect()
}

fn resumed(daemon: &Daemon) -> Vec<String> {
    asked(daemon, "thread/resume")
}

/// What the daemon tells every client of `THREAD_B`.
fn status(daemon: &Daemon, status: &Value) {
    daemon.push(&json!({"method": "thread/status/changed",
        "params": {"threadId": THREAD_B, "status": status}}));
}

/// docs/desktop.md section 6.8: a thread that no call file names is not resumed, not stored and not
/// asked about, until its conversation calls LEMON.
#[test]
fn the_host_of_a_window_resumes_only_the_threads_of_called_conversations() {
    if !in_child(
        "attach::the_host_of_a_window_resumes_only_the_threads_of_called_conversations",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    rig.call("codex", THREAD_A, None);
    let (t, daemon) = start_for_window(&rig);
    let a = attached(&rig, &t, THREAD_A);
    // Codex makes the title of a conversation in a short thread of its own.
    let title = "01a28518-0000-7000-8000-00000000071e";
    daemon.push(&json!({"method": "thread/status/changed",
        "params": {"threadId": title, "status": {"type": "active", "activeFlags": []}}}));
    wait("the approval request", || {
        t.pass(&rig.shared, false);
        t.pending_requests(a).into_iter().next()
    });
    for _ in 0..10 {
        thread::sleep(Duration::from_millis(20));
        t.pass(&rig.shared, false);
    }
    assert_eq!(resumed(&daemon), [THREAD_A]);
    assert_eq!(rig.count("SELECT COUNT(*) FROM sessions"), 1);
    let named = format!("SELECT COUNT(*) FROM events WHERE session<>{a}");
    assert_eq!(rig.count(&named), 0);
    // The other conversation calls LEMON later.
    rig.call("codex", THREAD_B, None);
    let b = attached(&rig, &t, THREAD_B);
    assert_ne!(a, b);
    assert_eq!(resumed(&daemon), [THREAD_A, THREAD_B]);
    (daemon.shutdown)();
}

/// docs/desktop.md section 5.9: a thread that LEMON stays subscribed to never leaves the daemon, so the
/// host of a window lets it go when its turn is over, and is back for the next one.
#[test]
fn the_host_of_a_window_lets_a_thread_go_between_its_turns() {
    if !in_child(
        "attach::the_host_of_a_window_lets_a_thread_go_between_its_turns",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    rig.call("codex", THREAD_A, None);
    rig.call("codex", THREAD_B, None);
    let (t, daemon) = start_for_window(&rig);
    let a = attached(&rig, &t, THREAD_A);
    let b = attached(&rig, &t, THREAD_B);
    let left = |times: usize| {
        wait("the thread to be let go", || {
            t.pass(&rig.shared, false);
            let left = asked(&daemon, "thread/unsubscribe");
            (left.len() >= times).then_some(left)
        })
    };
    let state = |session: i64| -> String {
        rig.query(|c| {
            let sql = "SELECT state FROM sessions WHERE id=?1";
            c.query_row(sql, [session], |r| r.get(0)).unwrap()
        })
    };
    // Nothing runs in the one. The other waits for the person.
    assert_eq!(left(1), [THREAD_B]);
    assert_eq!(t.pending_requests(a).len(), 1);
    assert_eq!(resumed(&daemon), [THREAD_A, THREAD_B]);
    // The person goes on in the terminal.
    status(&daemon, &json!({"type": "active", "activeFlags": []}));
    wait("the host to be back", || {
        t.pass(&rig.shared, false);
        (resumed(&daemon) == [THREAD_A, THREAD_B, THREAD_B]).then_some(())
    });
    assert_eq!(left(2), [THREAD_B, THREAD_B]);
    assert_ne!(state(b), "ended");
    // The terminal is gone, and the daemon drops the thread.
    status(&daemon, &json!({"type": "notLoaded"}));
    wait("the end of the conversation", || {
        t.pass(&rig.shared, false);
        (state(b) == "ended").then_some(())
    });
    assert_ne!(state(a), "ended");
    (daemon.shutdown)();
}

/// docs/desktop.md section 6.6: the daemon tells the end of a turn only to who is there. One that went by
/// while LEMON was closed, or before it was back in the thread, ends with its rollout.
#[test]
fn a_turn_the_daemon_did_not_tell_ends_with_its_rollout() {
    if !in_child(
        "attach::a_turn_the_daemon_did_not_tell_ends_with_its_rollout",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let folder = rig.env.codex_home.join("sessions/2026/12/17");
    fs::create_dir_all(&folder).unwrap();
    let rollout = folder.join(format!("rollout-2026-12-17T17-41-30-{THREAD_B}.jsonl"));
    let write = |payloads: &[Value]| {
        let mut file = (fs::OpenOptions::new().create(true).append(true))
            .open(&rollout)
            .unwrap();
        for (n, payload) in payloads.iter().enumerate() {
            let kind = match n {
                0 if payload.get("cwd").is_some() => "session_meta",
                _ => "event_msg",
            };
            let line = json!({"timestamp": iso(now()), "type": kind, "payload": payload});
            writeln!(file, "{line}").unwrap();
        }
    };
    write(&[json!({"id": THREAD_B, "cwd": rig.repo, "originator": "codex-tui", "source": "cli"})]);
    rig.call("codex", THREAD_B, Some(&rollout));
    let (t, daemon) = start_for_window(&rig);
    let b = attached(&rig, &t, THREAD_B);
    wait("the thread to be let go", || {
        t.pass(&rig.shared, false);
        (!asked(&daemon, "thread/unsubscribe").is_empty()).then_some(())
    });
    let item = |id: &str, mut item: Value| {
        item["id"] = json!(id);
        json!({"type": "item_completed", "thread_id": THREAD_B, "turn_id": "turn-9", "item": item})
    };
    write(&[
        json!({"type": "task_started", "turn_id": "turn-9"}),
        item(
            "item-9",
            json!({"type": "UserMessage", "content": [{"type": "text", "text": "Say it"}]}),
        ),
        item(
            "item-10",
            json!({"type": "AgentMessage", "phase": "final_answer",
                "content": [{"type": "Text", "text": "Said"}]}),
        ),
        json!({"type": "task_complete", "turn_id": "turn-9", "last_agent_message": "Said"}),
    ]);
    let (state, episode) = wait("the turn to be read", || {
        t.pass(&rig.shared, true);
        rig.query(|c| {
            let sql = "SELECT s.state, e.state FROM episodes e JOIN sessions s ON s.id=e.session
                 WHERE s.id=?1 AND e.title='Say it'
                   AND EXISTS(SELECT 1 FROM events WHERE session=?1 AND summary LIKE '%Said%')";
            c.query_row(sql, [b], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .ok()
        })
    });
    assert_eq!((state.as_str(), episode.as_str()), ("idle", "done"));
    (daemon.shutdown)();
}

/// Such a daemon is asked once, and its threads are followed all the time.
#[test]
fn a_daemon_that_lets_no_client_go_keeps_the_host_of_a_window() {
    if !in_child(
        "attach::a_daemon_that_lets_no_client_go_keeps_the_host_of_a_window",
        seam,
    ) {
        return;
    }
    KEEPS.store(true, Ordering::Relaxed);
    let rig = Rig::new();
    rig.call("codex", THREAD_B, None);
    let (t, daemon) = start_for_window(&rig);
    attached(&rig, &t, THREAD_B);
    let passes = |time: Duration| {
        let end = Instant::now() + time;
        while Instant::now() < end {
            t.pass(&rig.shared, false);
            thread::sleep(Duration::from_millis(20));
        }
    };
    passes(Duration::from_secs(5));
    assert_eq!(asked(&daemon, "thread/unsubscribe"), [THREAD_B]);
    status(&daemon, &json!({"type": "active", "activeFlags": []}));
    passes(Duration::from_millis(300));
    assert_eq!(resumed(&daemon), [THREAD_B]);
    (daemon.shutdown)();
}

#[test]
fn c10_an_approval_is_answered_in_lemon_and_one_answered_elsewhere_is_cancelled() {
    if !in_child(
        "attach::c10_an_approval_is_answered_in_lemon_and_one_answered_elsewhere_is_cancelled",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let (t, daemon) = start(&rig);
    let a = attached(&rig, &t, THREAD_A);
    let rec = recording(&rig);
    let request = wait("the approval request", || {
        t.pass(&rig.shared, false);
        t.pending_requests(a).into_iter().next()
    });
    assert_eq!(request.id, json!(0));
    assert_eq!(request.method, "item/commandExecution/requestApproval");
    assert!(
        request.params["command"]
            .as_str()
            .unwrap()
            .contains("touch /var/tmp/lemon-b10-outside.txt")
    );

    // LEMON answers; the stand-in receives exactly the recorded answer.
    assert!(t.answer_request(a, &json!(0), r#"{"decision":"accept"}"#));
    assert!(
        !t.answer_request(a, &json!(0), r#"{"decision":"accept"}"#),
        "answered once"
    );
    wait("the answer at the daemon", || {
        daemon
            .raw()
            .iter()
            .any(|raw| raw == r#"{"jsonrpc":"2.0","id":0,"result":{"decision":"accept"}}"#)
            .then_some(())
    });
    assert!(t.pending_requests(a).is_empty());
    // The daemon's own `serverRequest/resolved` for it changes nothing now.
    daemon.push(&rec.resolved);

    // A second request, answered by the TUI first: `serverRequest/resolved` closes it.
    let mut second = rec.approval.clone();
    second["id"] = json!(7);
    second["params"]["itemId"] = json!("exec-second");
    daemon.push(&second);
    wait("the second request", || {
        t.pass(&rig.shared, false);
        t.pending_requests(a).into_iter().find(|r| r.id == json!(7))
    });
    daemon.push(
        &json!({"method":"serverRequest/resolved","params":{"threadId":THREAD_A,"requestId":7}}),
    );
    let cancelled = wait("the request to be cancelled", || {
        t.pass(&rig.shared, false);
        let gone = t.take_cancelled_requests(a);
        (!gone.is_empty()).then_some(gone)
    });
    assert_eq!(cancelled.len(), 1);
    assert_eq!(cancelled[0].id, json!(7));
    assert!(t.pending_requests(a).is_empty());
    // Answering it now is refused: nothing is sent.
    let before = daemon.received().len();
    assert!(!t.answer_request(a, &json!(7), r#"{"decision":"accept"}"#));
    thread::sleep(Duration::from_millis(50));
    assert_eq!(daemon.received().len(), before);

    // Control: a message steers during a turn and interrupts go to the daemon.
    t.send_message(&rig.shared, a, "Please also run the tests")
        .unwrap();
    let steer = wait("the message at the daemon", || {
        daemon
            .received()
            .into_iter()
            .find(|m| m["method"] == "turn/steer" || m["method"] == "turn/start")
    });
    assert_eq!(steer["params"]["threadId"], THREAD_A);
    assert_eq!(
        steer["params"]["input"][0]["text"],
        "Please also run the tests"
    );
    (daemon.shutdown)();
}

/// The prompts of a session with this text: how each was sent.
fn prompts(rig: &Rig, session: i64, text: &str) -> Vec<Value> {
    rig.query(|c| {
        let sql = "SELECT detail FROM events WHERE session=?1 AND kind='prompt' ORDER BY id";
        let mut stmt = c.prepare(sql).unwrap();
        stmt.query_map([session], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|d| serde_json::from_str::<Value>(&d.unwrap()).unwrap())
            .filter(|d| d["text"] == text)
            .map(|d| d["via"].clone())
            .collect()
    })
}

/// Codex's own hook reports the message the daemon was given.
fn prompt_hook(rig: &Rig, thread: &str, text: &str) {
    let doc = json!({"v": 1, "source": "codex", "phase": "post", "at": now(), "pid": 1,
        "cwd": rig.repo, "files": [],
        "payload": {"session_id": thread, "cwd": rig.repo, "prompt": text,
            "hook_event_name": "UserPromptSubmit"}});
    let doc = serde_json::from_value(doc).unwrap();
    let stored = rig.shared.with(|j| Ok(j.ingest_document(&doc, None)));
    stored.unwrap().unwrap();
}

/// A message to an attached session is one prompt, whether Codex reports it before LEMON's next
/// pass or after it, for a message that steers a turn and for one that starts a turn.
#[test]
fn c10_a_message_to_an_attached_session_is_stored_once_in_both_orders() {
    if !in_child(
        "attach::c10_a_message_to_an_attached_session_is_stored_once_in_both_orders",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let (t, daemon) = start(&rig);
    let a = attached(&rig, &t, THREAD_A);
    let echo = |text: &str| {
        daemon.push(
            &json!({"method": "item/completed", "params": {"threadId": THREAD_A,
            "turnId": "turn-9", "item": {"type": "userMessage", "id": format!("item-{text}"),
                "content": [{"type": "text", "text": text}]}}}),
        );
    };
    let send = |text: &str, via: &str, report_first: bool| {
        let episodes = rig.count("SELECT COUNT(*) FROM episodes");
        t.send_message(&rig.shared, a, text).unwrap();
        // It is stored when the daemon gets it, not at the next pass.
        assert_eq!(prompts(&rig, a, text), [json!(via)]);
        echo(text);
        if report_first {
            prompt_hook(&rig, THREAD_A, text);
        }
        wait("the message at the daemon", || {
            let sent = daemon.received().into_iter().find(|m| {
                m["params"]["input"][0]["text"] == text
                    && (m["method"] == "turn/steer") == (via == "steer")
            });
            t.pass(&rig.shared, false);
            sent
        });
        t.pass(&rig.shared, false);
        if !report_first {
            prompt_hook(&rig, THREAD_A, text);
        }
        t.pass(&rig.shared, false);
        assert_eq!(prompts(&rig, a, text), [json!(via)], "{text}");
        assert_eq!(rig.count("SELECT COUNT(*) FROM episodes"), episodes + 1);
    };
    daemon.push(
        &json!({"method": "turn/started", "params": {"threadId": THREAD_A,
        "turn": {"id": "turn-9", "items": [], "status": "inProgress"}}}),
    );
    wait("the turn", || {
        t.pass(&rig.shared, false);
        t.turn_running(a).then_some(())
    });
    send("Steer, reported first", "steer", true);
    send("Steer, reported late", "steer", false);
    daemon.push(
        &json!({"method": "turn/completed", "params": {"threadId": THREAD_A,
        "turn": {"id": "turn-9", "items": [], "status": "completed"}}}),
    );
    wait("the turn's end", || {
        t.pass(&rig.shared, false);
        (!t.turn_running(a)).then_some(())
    });
    send("Start, reported first", "lemon", true);
    send("Start, reported late", "lemon", false);

    // Without a connection nothing is sent and nothing is stored.
    (daemon.shutdown)();
    let refused = wait("the connection to be gone", || {
        t.pass(&rig.shared, false);
        (t.daemon().as_str() != "connected").then(|| t.send_message(&rig.shared, a, "Never sent"))
    });
    assert_eq!(
        refused.unwrap_err(),
        "LEMON is not connected to the Codex daemon."
    );
    assert!(prompts(&rig, a, "Never sent").is_empty());
}

/// The seam is for tests only: without its switch the host neither reads `app-server-control.tcp`
/// nor connects to the address there.
#[test]
fn c9_a_daemon_that_starts_later_is_found_at_the_next_pass() {
    if !in_child(
        "attach::c9_a_daemon_that_starts_later_is_found_at_the_next_pass",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let dir = rig.env.codex_home.join("app-server-control");
    let t = rig.attaching();
    // The person starts Codex while LEMON runs: its first events are not ten seconds late.
    t.pass(&rig.shared, false);
    t.pass(&rig.shared, false);
    assert_eq!(t.daemon().as_str(), "absent");
    fs::create_dir_all(&dir).unwrap();
    let seam_file = dir.join("app-server-control.tcp");
    let address = listener.local_addr().unwrap().to_string();
    fs::write(&seam_file, &address).unwrap();
    t.pass(&rig.shared, false);
    assert!(listener.accept().is_ok(), "the host did not look again");
}

#[test]
fn c9_a_daemon_that_does_not_answer_is_left_alone_for_a_while() {
    if !in_child(
        "attach::c9_a_daemon_that_does_not_answer_is_left_alone_for_a_while",
        seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = closed.local_addr().unwrap();
    drop(closed);
    let seam_file = dir.join("app-server-control.tcp");
    fs::write(&seam_file, address.to_string()).unwrap();
    let t = rig.attaching();
    t.pass(&rig.shared, false);
    assert_eq!(t.daemon().as_str(), "failed");
    // It listens now, and the passes that follow at once do not try it again.
    let Ok(listener) = TcpListener::bind(address) else {
        return; // Another program took the port meanwhile.
    };
    listener.set_nonblocking(true).unwrap();
    t.pass(&rig.shared, false);
    assert_eq!(t.daemon().as_str(), "failed");
    assert!(listener.accept().is_err());
    // Once its socket is gone, a new one is found at once again.
    fs::remove_file(&seam_file).unwrap();
    t.pass(&rig.shared, false);
    assert_eq!(t.daemon().as_str(), "absent");
    fs::write(&seam_file, address.to_string()).unwrap();
    t.pass(&rig.shared, false);
    assert!(listener.accept().is_ok(), "the host did not look again");
}

#[test]
fn c9_without_its_switch_the_host_ignores_the_seam_file() {
    if !in_child(
        "attach::c9_without_its_switch_the_host_ignores_the_seam_file",
        |_| Vec::new(),
    ) {
        return;
    }
    let rig = Rig::new();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("app-server-control.tcp"),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let t = rig.attaching();
    t.pass(&rig.shared, false);
    assert_eq!(t.daemon().as_str(), "absent");
    // A connection, had the host made one, would be waiting to be accepted by now.
    let accepted = listener.accept();
    assert!(
        accepted
            .as_ref()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::WouldBlock),
        "the host connected to the seam's address: {accepted:?}"
    );
}

/// On Windows the host reaches the daemon through a child `codex app-server proxy`: here the
/// stand-in `codex` of `LEMON_AGENT_BIN_DIR` (the `.cmd` shim an npm install writes), whose proxy
/// relays to the stand-in daemon. The same assertions as `c9_unix_`, and the proxy was used.
#[cfg(windows)]
#[test]
fn c9_windows_the_host_attaches_through_a_codex_app_server_proxy() {
    const BIN: &str = env!("CARGO_BIN_EXE_lemonade-host");
    let launcher = |base: &Path| {
        let bin = base.join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(
            bin.join("codex.cmd"),
            format!("@echo off\r\n\"{BIN}\" stand-in-agent --tool codex %*\r\n"),
        )
        .unwrap();
        vec![
            ("LEMON_AGENT_BIN_DIR", bin.into_os_string()),
            (
                "LEMON_STANDIN_LOG",
                base.join("standin.jsonl").into_os_string(),
            ),
        ]
    };
    if !in_child(
        "attach::c9_windows_the_host_attaches_through_a_codex_app_server_proxy",
        launcher,
    ) {
        return;
    }
    let log = std::path::PathBuf::from(std::env::var_os("LEMON_STANDIN_LOG").unwrap());
    let lines = || -> Vec<Value> {
        fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    };
    let rig = Rig::new();
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    // Rust has no Unix sockets on Windows: the stand-in daemon listens on loopback TCP and names
    // its address at the socket's place, where the stand-in proxy looks.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    fs::write(
        dir.join("app-server-control.sock"),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let (t, daemon) = connect_on(&rig, listener);
    let a = attached(&rig, &t, THREAD_A);
    assert!(t.attached(a));
    assert!(
        lines()
            .iter()
            .any(|l| l["kind"] == "argv" && l["data"] == json!(["app-server", "proxy"])),
        "the host did not start the stand-in proxy: {:?}",
        lines()
    );

    // The daemon goes away: the proxy ends with its connection, and the session is observed
    // again. Every proxy the host started has ended.
    (daemon.shutdown)();
    wait("the detach", || {
        t.pass(&rig.shared, false);
        (rig.count(&format!(
            "SELECT COUNT(*) FROM sessions WHERE id={a} AND control='attached'"
        )) == 0)
            .then_some(())
    });
    wait("every proxy to end", || {
        let lines = lines();
        let count = |kind: &str| lines.iter().filter(|l| l["kind"] == kind).count();
        (count("argv") >= 1 && count("argv") == count("exit")).then_some(())
    });
}

/// The stand-in daemon on the Unix socket `socket`. Rust has none on Windows, and there the host goes
/// through the program of Codex, as the tests above do.
#[cfg(unix)]
fn on_unix(rig: &Rig, socket: &Path) -> (Transcripts, Daemon) {
    use std::os::unix::net::UnixListener;
    let listener = UnixListener::bind(socket).unwrap();
    let rec = recording(rig);
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let reader = stream.try_clone().unwrap();
        let closer = stream.try_clone().unwrap();
        let daemon = serve(
            Box::new(reader),
            Box::new(stream),
            Box::new(move || {
                let _ = closer.shutdown(Shutdown::Both);
            }),
            rec,
        );
        let _ = tx.send(daemon);
    });
    let t = rig.attaching();
    t.pass(&rig.shared, false);
    let daemon = rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the host did not connect");
    (t, daemon)
}

#[cfg(unix)]
#[test]
fn c9_unix_the_host_connects_to_the_unix_socket_of_the_daemon() {
    let mut rig = Rig::new();
    // The path of a Unix socket has a limit, 104 bytes on a Mac, and the temporary folder of a Mac
    // takes half of it: the folder of Codex is one with a short path.
    let short = tempfile::tempdir_in(fs::canonicalize("/tmp").unwrap()).unwrap();
    rig.env.codex_home = short.path().join(".codex");
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    let (t, daemon) = on_unix(&rig, &dir.join("app-server-control.sock"));
    let a = attached(&rig, &t, THREAD_A);
    assert!(t.attached(a));
    (daemon.shutdown)();
}

/// docs/desktop.md section 3.1: Codex makes the socket in a short folder and a link to it, whose own
/// path can be longer than the 107 bytes the system takes.
#[cfg(unix)]
#[test]
fn the_link_to_the_daemons_socket_is_resolved_before_the_host_connects() {
    let mut rig = Rig::new();
    rig.env.codex_home = rig.env.home.join("a-long-folder-name-".repeat(8));
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    let link = dir.join("app-server-control.sock");
    assert!(link.as_os_str().len() > 107);
    let short = tempfile::tempdir().unwrap();
    let socket = short.path().join("d.sock");
    std::os::unix::fs::symlink(&socket, &link).unwrap();
    let (t, daemon) = on_unix(&rig, &socket);
    let a = attached(&rig, &t, THREAD_A);
    assert!(t.attached(a));
    (daemon.shutdown)();
}
