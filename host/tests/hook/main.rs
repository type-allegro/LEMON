//! The hook program with the engine's own transport on the other side (docs/desktop.md chapters 5
//! and 7). What agents send and get is in tests/app; here the real handshake, the frames and the
//! host of a window answer. Synthetic data only.
use lemonade_host::{
    app::callfile::{self, By, Joined, Joining},
    hook::{Caller, call},
    transport::{Peer, Service, serve},
};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

const PROGRAM: &str = env!("CARGO_BIN_EXE_lemonade-host");
type Answer = fn(&str, &Value) -> Value;

/// A service behind the engine's transport. It notes what it heard and which connections ended.
struct Script {
    answer: Answer,
    heard: Mutex<Vec<(u64, String, Value)>>,
    ended: Mutex<Vec<u64>>,
}

impl Service for Script {
    fn request(&self, _: &[u8], _: bool) -> Vec<u8> {
        unreachable!("every connection has a number")
    }
    fn request_from(&self, frame: &[u8], from: Peer) -> Vec<u8> {
        let request: Value = serde_json::from_slice(frame).unwrap();
        let method = request["method"].as_str().unwrap().to_owned();
        let result = (self.answer)(&method, &request["params"]);
        let params = request["params"].clone();
        self.heard.lock().unwrap().push((from.conn, method, params));
        json!({"jsonrpc": "2.0", "id": request["id"], "result": result})
            .to_string()
            .into_bytes()
    }
    fn closed(&self, conn: u64) {
        self.ended.lock().unwrap().push(conn);
    }
}

struct Desk {
    _dir: tempfile::TempDir,
    root: PathBuf,
    home: PathBuf,
}

impl Desk {
    fn new() -> Desk {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        // On Windows the host takes only a data folder inside the profile of the person.
        let home = base.join("home");
        let root = home.join("data 데이터");
        std::fs::create_dir(&home).unwrap();
        lemonade_host::wire::private_dir(&root).unwrap();
        Desk {
            _dir: dir,
            root,
            home,
        }
    }

    /// A host on the root for as long as the test runs, once it can be reached.
    fn host(&self, answer: Answer) -> Arc<Script> {
        let script = Arc::new(Script {
            answer,
            heard: Mutex::default(),
            ended: Mutex::default(),
        });
        let (root, service) = (self.root.clone(), script.clone());
        thread::spawn(move || {
            tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(serve(&root, None, service))
                .unwrap();
        });
        self.reach();
        script.heard.lock().unwrap().clear();
        script.ended.lock().unwrap().clear();
        script
    }

    fn reach(&self) {
        let hello = [
            json!({"jsonrpc": "2.0", "protocol": 1, "id": "t", "method": "hello", "params": {}})
                .to_string(),
        ];
        let runtime = tokio::runtime::Runtime::new().unwrap();
        until("the host", || {
            runtime
                .block_on(lemonade_host::transport::local_call(&self.root, &hello))
                .is_ok()
        });
        // The connection of this question ends before the test begins.
        thread::sleep(Duration::from_millis(100));
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(PROGRAM);
        command
            .args(args)
            .env("LEMONADE_ROOT", &self.root)
            .env("HOME", &self.home)
            .env("USERPROFILE", &self.home)
            .env("LEMON_EXTERNAL_PROVIDERS", "off")
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }

    fn start(&self, agent: &str, payload: &Value) -> Child {
        let mut child = self.command(&["hook", agent]).spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        input.write_all(payload.to_string().as_bytes()).unwrap();
        child
    }

    fn run(&self, agent: &str, payload: &Value) -> (Output, Duration) {
        let started = Instant::now();
        let output = self.start(agent, payload).wait_with_output().unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        (output, started.elapsed())
    }
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(10));
    }
}

fn payload(agent: &str, event: &str) -> Value {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/app/payloads")
        .join(format!("{agent}.json"));
    let samples: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
    let sample = samples.as_array().unwrap().iter();
    let mut found = sample.filter(|sample| sample["event"] == event);
    found.next().unwrap()["payload"].clone()
}

fn printed(output: &Output) -> Value {
    serde_json::from_slice(&output.stdout).unwrap()
}

fn answers(method: &str, _: &Value) -> Value {
    match method {
        "hello" => json!({"protocol": 1, "app": 1}),
        "call.open" => json!({"project": {"id": "p-1"}, "window": true, "plan": null}),
        "approval.request" => json!({"approval": {"id": "a-1"}, "decided": null}),
        "approval.wait" => json!({"decided": [
            {"approval": "a-1", "decision": "allow", "message": null},
        ], "leave": []}),
        _ => panic!("{method}"),
    }
}

#[test]
fn a_call_and_its_requests_pass_the_engines_transport() {
    let desk = Desk::new();
    let host = desk.host(answers);
    let (output, _) = desk.run("codex", &payload("codex", "UserPromptSubmit"));
    let text = printed(&output)["hookSpecificOutput"]["additionalContext"].clone();
    assert!(text.as_str().unwrap().contains("`get_plan` comes first"));

    // More than one frame of the transport in both directions.
    let mut request = payload("claude-code", "PermissionRequest");
    request["session_id"] = "big".into();
    request["tool_name"] = "ExitPlanMode".into();
    request["tool_input"] = json!({"plan": "가 \"\\\n".repeat(60_000)});
    let file = callfile::CallFile {
        v: callfile::VERSION,
        agent: "claude-code".to_owned(),
        conversation: "big".to_owned(),
        cwd: "/work".to_owned(),
        transcript: None,
        config: None,
        process: None,
        called: 1,
        times: 1,
        by: By::Hook,
        joined: None,
    };
    callfile::write(&desk.root, &file).unwrap();
    let (output, _) = desk.run("claude-code", &request);
    let decision = &printed(&output)["hookSpecificOutput"]["decision"];
    assert_eq!(decision["behavior"], "allow");
    assert_eq!(decision["updatedInput"], request["tool_input"]);

    let heard = host.heard.lock().unwrap();
    let methods: Vec<&str> = heard.iter().map(|(_, method, _)| method.as_str()).collect();
    assert_eq!(
        methods,
        [
            "hello",
            "call.open",
            "hello",
            "approval.request",
            "approval.wait"
        ]
    );
    assert_eq!(heard[3].2["payload"], request);
    assert_eq!(heard[2].0, heard[4].0, "one connection for one request");
    drop(heard);
    until("both ends", || host.ended.lock().unwrap().len() == 2);
}

/// The hook ends its own process right after its last write. What it wrote waits in the pipe for an
/// agent that reads it only when the hook is gone.
#[test]
fn an_answer_is_whole_for_an_agent_that_reads_it_after_the_end() {
    let desk = Desk::new();
    let _host = desk.host(answers);
    let call = payload("codex", "UserPromptSubmit");
    let (at_once, _) = desk.run("codex", &call);
    let text = printed(&at_once)["hookSpecificOutput"]["additionalContext"].clone();
    assert!(text.as_str().unwrap().contains("`get_plan` comes first"));
    for _ in 0..10 {
        let mut child = desk.start("codex", &call);
        let mut ended = None;
        until("the end of the hook", || {
            ended = child.try_wait().unwrap();
            ended.is_some()
        });
        assert_eq!(ended.unwrap().code(), Some(0));
        thread::sleep(Duration::from_millis(50));
        let late = child.wait_with_output().unwrap();
        assert_eq!(printed(&late), printed(&at_once));
        assert!(late.stderr.is_empty());
    }
    let wrong = desk.command(&["hook", "nobody"]).output().unwrap();
    assert_eq!((wrong.status.code(), wrong.stdout.len()), (Some(0), 0));
}

#[test]
fn the_end_of_a_hook_that_is_killed_is_the_end_of_its_connection() {
    let desk = Desk::new();
    let host = desk.host(|method, params| match method {
        "approval.wait" => {
            thread::sleep(Duration::from_millis(500));
            json!({"decided": [], "leave": []})
        }
        _ => answers(method, params),
    });
    desk.run("codex", &payload("codex", "UserPromptSubmit"));
    let mut hook = desk.start("codex", &payload("codex", "PermissionRequest"));
    let waits = || {
        let heard = host.heard.lock().unwrap();
        let wait = heard
            .iter()
            .find(|(_, method, _)| method == "approval.wait");
        wait.map(|(conn, ..)| *conn)
    };
    until("the hook to wait", || waits().is_some());
    let conn = waits().unwrap();
    assert!(!host.ended.lock().unwrap().contains(&conn));
    hook.kill().unwrap();
    hook.wait().unwrap();
    until("the end", || host.ended.lock().unwrap().contains(&conn));
}

#[test]
fn a_call_answers_what_the_host_said_of_the_project() {
    let desk = Desk::new();
    let caller = || Caller {
        agent: "codex",
        conversation: "c-1",
        cwd: "/work".to_owned(),
        transcript: None,
        process: None,
        by: By::Command,
    };
    // No host and no program: the one line, and the conversation is a called one all the same.
    let called = call(&desk.root, &caller(), Instant::now());
    assert!(!called.window && called.project.is_none());
    assert!(
        called
            .text
            .starts_with("The LEMON app is not installed any more")
    );
    let host = desk.host(answers);
    let called = call(&desk.root, &caller(), Instant::now());
    assert!(called.window);
    assert_eq!(called.project, Some(json!({"id": "p-1"})));
    let file = callfile::read(&desk.root, "codex", "c-1").unwrap();
    assert_eq!((file.times, file.by, file.process), (2, By::Command, None));
    let heard = host.heard.lock().unwrap();
    assert_eq!(heard[1].2, json!({ "call": file }));
}

/// The ID of the project of a folder without git.
fn project_of(folder: &Path) -> String {
    let text = folder.to_str().unwrap();
    #[cfg(windows)]
    let text = &text
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
        .to_lowercase();
    lemonade_host::domain::digest(text.as_bytes())[..16].to_owned()
}

/// The files of the host decide it (docs/desktop.md section 5.2): there is no host here, and none is
/// started.
#[test]
fn the_first_hook_of_a_project_that_joins_leaves_a_call_file_for_the_next_host() {
    let desk = Desk::new();
    let (shop, blog) = (desk.home.join("shop"), desk.home.join("blog"));
    let own = |agent: &str, event: &str, conversation: &str, folder: &Path| {
        let mut own = payload(agent, event);
        own["session_id"] = conversation.into();
        own["transcript_path"] = Value::Null;
        if agent == "cursor" {
            own["conversation_id"] = conversation.into();
            own["workspace_roots"] = json!([folder]);
        } else {
            own["cwd"] = json!(folder);
        }
        own
    };
    for folder in [&shop, &blog] {
        std::fs::create_dir(folder).unwrap();
    }
    let joins = Joining {
        project: project_of(&shop),
        left: vec!["codex/removed".to_owned()],
    };
    let file = |agent: &str, conversation: &str| callfile::read(&desk.root, agent, conversation);
    desk.run("codex", &own("codex", "SessionStart", "early", &shop));
    assert_eq!(file("codex", "early"), None, "no project joins");

    callfile::set_joins(&desk.root, vec![joins]).unwrap();
    for (agent, event) in [
        ("claude-code", "SessionStart"),
        ("claude-code", "PermissionRequest"),
        ("claude-code", "SessionEnd"),
        ("codex", "SessionStart"),
        ("codex", "UserPromptSubmit"),
        ("codex", "PostToolUse"),
        ("cursor", "sessionStart"),
        ("cursor", "beforeSubmitPrompt"),
        ("cursor", "afterShellExecution"),
    ] {
        let conversation = format!("by-{event}");
        let mut event_of = own(agent, event, &conversation, &shop);
        if event_of["prompt"].is_string() {
            event_of["prompt"] = "Add a test".into();
        }
        let (output, _) = desk.run(agent, &event_of);
        let call = file(agent, &conversation).unwrap_or_else(|| panic!("{agent} {event}"));
        let gives_text = agent != "cursor" && matches!(event, "SessionStart" | "UserPromptSubmit");
        let told = if gives_text {
            Joined::Told
        } else {
            Joined::Untold
        };
        assert_eq!(call.joined, Some(told), "{agent} {event}");
        assert_eq!((call.times, call.by), (0, By::Hook));
        assert_eq!(Path::new(&call.cwd), shop);
        let text = String::from_utf8(output.stdout).unwrap();
        assert_eq!(
            text.contains("This conversation joined LEMON by itself"),
            gives_text,
            "{agent} {event}: {text}"
        );
    }

    desk.run("codex", &own("codex", "SessionStart", "elsewhere", &blog));
    assert_eq!(file("codex", "elsewhere"), None);
    desk.run("codex", &own("codex", "SessionStart", "removed", &shop));
    assert_eq!(file("codex", "removed"), None);
    let mut started_by_lemon = desk.command(&["hook", "codex"]);
    let mut child = started_by_lemon
        .env("LEMONADE_SESSION", "7")
        .spawn()
        .unwrap();
    let start = own("codex", "SessionStart", "work", &shop).to_string();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(start.as_bytes())
        .unwrap();
    assert!(child.wait_with_output().unwrap().stdout.is_empty());
    assert_eq!(file("codex", "work"), None);
}

#[test]
fn the_host_of_a_window_without_a_window_holds_no_hook_up() {
    let desk = Desk::new();
    let root = desk.root.to_str().unwrap();
    let mut host = desk
        .command(&["serve", "--root", root, "--window", "on"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    desk.reach();
    let (output, took) = desk.run("codex", &payload("codex", "UserPromptSubmit"));
    let text = printed(&output)["hookSpecificOutput"]["additionalContext"].clone();
    assert!(
        text.as_str()
            .unwrap()
            .starts_with("The LEMON app is not installed")
    );
    assert!(took < Duration::from_millis(1500), "{took:?}");
    let (output, took) = desk.run("codex", &payload("codex", "PermissionRequest"));
    assert!(output.stdout.is_empty(), "nobody could decide");
    assert!(took < Duration::from_millis(1500), "{took:?}");
    host.kill().unwrap();
    host.wait().unwrap();
}
