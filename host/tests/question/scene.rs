//! A conversation that called LEMON and that the shared daemon has (the stand-in daemon), as the open
//! window of the app shows it.
use crate::codex_daemon::{Daemon, Messages, SECOND, THREAD, attached_session, serve};
use crate::support::{BIN, Client, Rig, wait_for};
use lemonade_host::{standin::iso, transcript::now_ms};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

pub const CALL: &str = "call_e56e75ee41ff435ea25b";
pub const TEXT: &str = "Which color?\n- Red\n- Blue\n\nWhich name?";
/// What Codex wraps the questions and their answers in, which nobody should ever read.
const INNER: [&str; 2] = [
    "send_user_message_question_reply",
    "request_user_input_async",
];

pub fn both() -> Value {
    json!([{"title": "Which color?", "options": ["Red", "Blue"]},
           {"title": "Which name?", "options": null}])
}

/// The host of a window that is open, until this is dropped.
pub struct Window {
    host: Child,
    ends: Arc<AtomicBool>,
    beats: Option<JoinHandle<()>>,
}

impl Window {
    pub fn open(rig: &Rig) -> Window {
        let mut command = Command::new(BIN);
        command
            .args(["serve", "--window", "on", "--root"])
            .arg(&rig.root)
            .envs(rig.env())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let host = command.spawn().unwrap();
        let mut client = wait_for(20 * SECOND, "the host of the window", || {
            let mut client = rig.client();
            let hello = client.try_rpc("hello", json!({}), 2 * SECOND);
            hello.is_some_and(|said| said.is_ok()).then_some(client)
        });
        let me = json!({"pid": std::process::id(), "version": "0.0.0", "visible": true});
        client.ok("app.attach", me);
        let ends = Arc::new(AtomicBool::new(false));
        let over = Arc::clone(&ends);
        let beats = thread::spawn(move || {
            let state = json!({"visible": true, "focused": false, "project": null});
            while !over.load(Ordering::Relaxed) {
                let _ = client.try_rpc("app.beat", state.clone(), SECOND);
                thread::sleep(Duration::from_millis(300));
            }
        });
        Window {
            host,
            ends,
            beats: Some(beats),
        }
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        self.ends.store(true, Ordering::Relaxed);
        let _ = self.host.kill();
        let _ = self.host.wait();
        if let Some(beats) = self.beats.take() {
            let _ = beats.join();
        }
    }
}

/// What the window shows of the only conversation.
pub struct Shown {
    pub call: Value,
    pub open: Vec<Value>,
    pub ended: Vec<Value>,
    pub events: Vec<Value>,
    pub episodes: Vec<Value>,
}

impl Shown {
    pub fn told(&self, kind: &str) -> Vec<String> {
        let of_kind = self.events.iter().filter(|event| event["kind"] == kind);
        of_kind
            .map(|event| {
                let actor = event["actor"].as_str().unwrap();
                format!("{actor}: {}", event["text"]["text"].as_str().unwrap())
            })
            .collect()
    }

    /// The question of both parts, open, as `place` has it.
    #[track_caller]
    pub fn asks(&self, place: &str) -> String {
        assert_eq!(self.open.len(), 1, "{:?}", self.open);
        let request = &self.open[0];
        let can = if place == "terminal" {
            json!([])
        } else {
            json!(["answer"])
        };
        assert_eq!(request["where"], place);
        assert_eq!(request["can"], can);
        assert_eq!(request["goesOn"], true);
        assert_eq!(request["via"], "question");
        assert_eq!(request["detail"]["why"], Value::Null);
        request["id"].as_str().unwrap().to_owned()
    }

    /// Nothing waits for the question, and no instruction came of it or of its answers.
    #[track_caller]
    pub fn goes_on(&self, state: &str) {
        assert_eq!(self.call["state"], state);
        assert_eq!(self.told("wait"), Vec::<String>::new());
        assert_eq!(self.told("prompt").len(), 1, "{:?}", self.told("prompt"));
        assert_eq!(self.episodes.len(), 1);
        let prompt = self.events.iter().find(|event| event["kind"] == "prompt");
        let track = &prompt.unwrap()["id"];
        for event in self.events.iter().filter(|e| e["kind"] == "message") {
            assert_eq!(&event["prompt"], track, "{event}");
        }
    }
}

/// A conversation that called LEMON and that the daemon has, in a turn that asked nothing yet.
pub struct Scene {
    pub client: Client,
    pub window: Option<Window>,
    pub daemon: Daemon,
    pub project: String,
    pub session: i64,
    pub rollout: PathBuf,
    pub rig: Rig,
}

pub const TURN: &str = "turn-1";
pub const PROMPT: &str = "Paint the wall";

impl Scene {
    pub fn new() -> Scene {
        let rig = Rig::new();
        let daemon = serve(&rig);
        daemon.set_messages(Messages::Taken);
        let rollout = rig.home.join(format!("rollout-{THREAD}.jsonl"));
        let window = Window::open(&rig);
        let mut client = rig.client();
        let call = json!({"v": 1, "agent": "codex", "conversation": THREAD, "cwd": rig.repo,
            "transcript": rollout, "config": null, "process": null, "called": now_ms(), "times": 1});
        let folder = rig.root.join("calls").join("codex");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(format!("{THREAD}.json")), call.to_string()).unwrap();
        let opened = client.ok("call.open", json!({"call": call}));
        let project = opened["project"]["id"].as_str().unwrap().to_owned();
        daemon.lists();
        let session = attached_session(&mut client, &project);
        daemon.turn_started(TURN);
        daemon.person_says(TURN, "user-1", PROMPT);
        let mut scene = Scene {
            client,
            window: Some(window),
            daemon,
            project,
            session,
            rollout,
            rig,
        };
        scene.until("the instruction", |shown| shown.told("prompt").len() == 1);
        scene
    }

    /// The same, after the question of both parts came.
    pub fn asked() -> (Scene, String) {
        let mut scene = Scene::new();
        scene.daemon.asks_aside(TURN, CALL, TEXT, &both());
        let shown = scene.until("the question", |shown| !shown.open.is_empty());
        let id = shown.asks("both");
        shown.goes_on("working");
        (scene, id)
    }

    pub fn shown(&mut self) -> Shown {
        shown(&mut self.client, &self.project, self.session)
    }

    #[track_caller]
    pub fn until(&mut self, label: &str, fits: impl Fn(&Shown) -> bool) -> Shown {
        wait_for(10 * SECOND, label, || {
            Some(self.shown()).filter(|shown| fits(shown))
        })
    }

    /// The end of the turn, as the daemon tells of it.
    pub fn turn_ends(&mut self, turn: &str) -> Shown {
        self.daemon.turn_completed(turn, "completed");
        self.until("the end of the turn", |shown| shown.call["state"] == "idle")
    }

    /// The person's answer in the window: what the host says to it.
    pub fn answers(
        &mut self,
        question: &str,
        answers: Value,
        change: &str,
    ) -> Result<Value, String> {
        answers_in(&mut self.client, question, answers, change)
    }

    /// The texts the host sent with `method`.
    pub fn sent(&self, method: &str) -> Vec<String> {
        let all = self.daemon.received(method).into_iter();
        all.map(|m| m["params"]["input"][0]["text"].as_str().unwrap().to_owned())
            .collect()
    }

    /// Codex writes `payload` in its rollout.
    pub fn writes(&self, kind: &str, payload: Value) {
        let line = json!({"timestamp": iso(now_ms()), "type": kind, "payload": payload});
        let mut file = fs::File::options()
            .create(true)
            .append(true)
            .open(&self.rollout)
            .unwrap();
        writeln!(file, "{line}").unwrap();
    }

    pub fn writes_item(&self, turn: &str, item: Value) {
        let payload = json!({"type": "item_completed", "thread_id": THREAD, "turn_id": turn,
            "item": item});
        self.writes("event_msg", payload);
    }
}

pub fn shown(client: &mut Client, project: &str, session: i64) -> Shown {
    let mut state = client.ok("app.state", json!({"project": project}));
    // The state, the events and the session are three answers: they belong together when nothing
    // changed while they came.
    let (events, of) = loop {
        let events = client.ok("app.events", json!({"project": project}));
        let of = client.ok("session.show", json!({"session": session}));
        let after = client.ok("app.state", json!({"project": project}));
        let is_same = ["requests", "calls"]
            .iter()
            .all(|key| state[key] == after[key]);
        state = after;
        if is_same {
            break (events, of);
        }
    };
    for answer in [&state, &events, &of] {
        let text = answer.to_string();
        assert!(!INNER.iter().any(|inner| text.contains(inner)), "{text}");
    }
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let (open, ended) = list(&state["requests"])
        .into_iter()
        .partition(|request| request["state"] == "open");
    Shown {
        call: state["calls"][0].clone(),
        open,
        ended,
        events: list(&events["events"]),
        episodes: list(&of["episodes"]),
    }
}

pub fn answers_in(
    client: &mut Client,
    question: &str,
    answers: Value,
    change: &str,
) -> Result<Value, String> {
    let params = json!({"question": question, "answers": answers, "change": change});
    client
        .try_rpc("question.answer", params, 60 * SECOND)
        .expect("an answer of the host")
        .map_err(|error| error.to_string())
}
