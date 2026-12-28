//! Worker processes, docs/runtime.md sections 9 and 11 (T1, T12, T15, T20). The
//! stand-in is the real `lemonade-host` binary. Failure mapping uses a compiled fake
//! worker (it picks its behavior from the first stdin line, which the launcher
//! passes through untouched) and a compiled provider CLI mock (`claude`, `codex`).
use lemonade_host::{
    context::{self, Options},
    domain::{
        Blueprint, Kind, MAX_FRAME, NodeKind, Observation, Packet, Provider, Role, digest,
        proposal_for,
    },
    runtime::{
        Failure, FailureKind, LaunchEvent, LaunchRequest, Launcher, WorkerExit, WorkerReply,
    },
    samples,
    worker::{DEADLINE, ProcessLauncher, stand_in_reply},
};
use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::OnceLock,
    time::{Duration, Instant},
};
use tempfile::{TempDir, tempdir_in};
use tokio::{
    io::AsyncWriteExt,
    sync::{mpsc, watch},
    time::{sleep, timeout},
};

const HOST: &str = env!("CARGO_BIN_EXE_lemonade-host");

// ---------------------------------------------------------------- helpers

fn temp() -> TempDir {
    tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

fn packet_with(provider: Provider, body: String) -> Packet {
    Packet {
        role: Role::Implementation,
        provider,
        focus: String::new(),
        fingerprint: String::new(),
        included: vec![],
        excluded: Default::default(),
        sha256: digest(body.as_bytes()),
        bytes: body.len(),
        body,
    }
}

/// A stand-in packet built by the host's own context builder.
fn stand_in_packet(
    template: usize,
    role: Role,
    with_proposal: bool,
    extra: &[Observation],
) -> Packet {
    let b = blueprint(template);
    context::build(&b, &options(&b, role, with_proposal), extra).unwrap()
}

fn blueprint(template: usize) -> Blueprint {
    match template {
        0 => samples::blank("blank", "Nothing yet"),
        1 => samples::frame_lab(),
        _ => samples::inventory(),
    }
}

fn options(b: &Blueprint, role: Role, with_proposal: bool) -> Options {
    let focus = b
        .nodes
        .iter()
        .find(|node| node.kind == NodeKind::Resolver)
        .map(|node| node.id.clone())
        .unwrap_or_default();
    Options {
        proposal: (with_proposal && !focus.is_empty()).then(|| proposal_for(b, &focus).unwrap()),
        focus,
        role,
        provider: Provider::Local,
        excluded: vec![],
        budget: 8 * 1024 * 1024,
        progress: vec![],
    }
}

fn request(
    root: &Path,
    attempt: &str,
    provider: Provider,
    model: Option<&str>,
    packet: Packet,
) -> (LaunchRequest, watch::Sender<bool>) {
    let (cancel_tx, cancel) = watch::channel(false);
    let request = LaunchRequest {
        attempt: attempt.into(),
        provider,
        model: model.map(Into::into),
        packet,
        workdir: root.join("runs").join("run-test").join(attempt),
        cancel,
    };
    (request, cancel_tx)
}

fn fake_request(root: &Path, attempt: &str, mode: &str) -> (LaunchRequest, watch::Sender<bool>) {
    request(
        root,
        attempt,
        Provider::Local,
        None,
        packet_with(Provider::Local, mode.into()),
    )
}

fn launcher(exe: &str, hold_ms: u32, deadline: Duration) -> ProcessLauncher {
    ProcessLauncher {
        hold_ms,
        deadline,
        ..ProcessLauncher::new(exe.into())
    }
}

type Events = mpsc::UnboundedReceiver<LaunchEvent>;

/// Receives events until `ended` attempts have ended. Fails after 60 s.
async fn collect(rx: &mut Events, ended: usize) -> Vec<LaunchEvent> {
    let mut events = Vec::new();
    let mut count = 0;
    while count < ended {
        let event = timeout(Duration::from_secs(60), rx.recv())
            .await
            .expect("no event within 60 s")
            .expect("the launcher closed the channel before every attempt ended");
        count += usize::from(matches!(event, LaunchEvent::Ended { .. }));
        events.push(event);
    }
    events
}

/// After the last `Ended` nothing else arrives and the launcher lets go of the channel.
async fn assert_finished(rx: &mut Events) {
    let next = timeout(Duration::from_secs(10), rx.recv())
        .await
        .expect("the launcher kept the channel open");
    assert_eq!(next, None);
}

fn started(events: &[LaunchEvent], attempt: &str) -> Option<(Option<u32>, u64)> {
    events.iter().find_map(|event| match event {
        LaunchEvent::Started {
            attempt: a,
            pid,
            started_at,
        } if a == attempt => Some((*pid, *started_at)),
        _ => None,
    })
}

struct End {
    ended_at: u64,
    exit_code: Option<i32>,
    exit: WorkerExit,
}

fn ended(events: &[LaunchEvent], attempt: &str) -> End {
    let mut all = events.iter().filter_map(|event| match event {
        LaunchEvent::Ended {
            attempt: a,
            ended_at,
            exit_code,
            exit,
        } if a == attempt => Some(End {
            ended_at: *ended_at,
            exit_code: *exit_code,
            exit: exit.clone(),
        }),
        _ => None,
    });
    let end = all.next().expect("the attempt did not end");
    assert!(all.next().is_none(), "the attempt ended twice");
    end
}

fn failed(end: &End) -> &Failure {
    match &end.exit {
        WorkerExit::Failed(failure) => failure,
        other => panic!("expected a failure, got {other:?}"),
    }
}

fn position(
    events: &[LaunchEvent],
    started_attempt: Option<&str>,
    end_attempt: Option<&str>,
) -> usize {
    events
        .iter()
        .position(|event| match (event, started_attempt, end_attempt) {
            (LaunchEvent::Started { attempt, .. }, Some(a), _) => attempt == a,
            (LaunchEvent::Ended { attempt, .. }, _, Some(a)) => attempt == a,
            _ => false,
        })
        .unwrap()
}

fn process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only checks that the process exists.
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::CloseHandle,
            System::Threading::{
                GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        };
        const STILL_ACTIVE: u32 = 259;
        // SAFETY: a plain query on a handle that is closed again.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            ok != 0 && code == STILL_ACTIVE
        }
    }
}

async fn wait_for_file(path: &Path) -> String {
    timeout(Duration::from_secs(30), async {
        loop {
            if let Ok(text) = fs::read_to_string(path)
                && !text.is_empty()
            {
                return text;
            }
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the helper process did not report")
}

// ---------------------------------------------------------- compiled helpers

fn compile(name: &str, source: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("{name}-{}", &digest(source.as_bytes())[..12]));
    let exe = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    if exe.is_file() {
        return exe;
    }
    fs::create_dir_all(&dir).unwrap();
    let partial = dir.join(format!(
        "partial-{}{}",
        std::process::id(),
        std::env::consts::EXE_SUFFIX
    ));
    let mut rustc = std::process::Command::new("rustc")
        .args(["--edition=2024", "--crate-name", "lemon_helper", "-", "-o"])
        .arg(&partial)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    rustc
        .stdin
        .take()
        .unwrap()
        .write_all(source.as_bytes())
        .unwrap();
    assert!(rustc.wait().unwrap().success());
    fs::rename(&partial, &exe).unwrap();
    exe
}

/// Behaves as `<exe> stand-in [--hold-ms n]`, chosen by the first stdin line.
const FAKE: &str = r#"
use std::io::{BufRead, Write};
use std::process::{Command, Stdio};
use std::time::Duration;
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("descendant") {
        std::thread::sleep(Duration::from_secs(60));
        return;
    }
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line).unwrap();
    let line = line.trim_end().to_owned();
    let (mode, rest) = line.split_once(' ').unwrap_or((line.as_str(), ""));
    let out = std::io::stdout();
    match mode {
        "reply" => println!("hello"),
        "exit7" => std::process::exit(7),
        "silent" => {}
        "blank" => println!(),
        "two" => {
            println!("a");
            println!("b");
        }
        "binary" => out.lock().write_all(&[0xff, b'\n']).unwrap(),
        "huge" => {
            let chunk = vec![b'x'; 65536];
            let mut out = out.lock();
            for _ in 0..80 {
                if out.write_all(&chunk).is_err() {
                    return;
                }
            }
            let _ = out.write_all(b"\n");
        }
        "hang" => std::thread::sleep(Duration::from_secs(60)),
        "tree" => {
            let child = Command::new(std::env::current_exe().unwrap())
                .arg("descendant")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            std::fs::write(rest, format!("{} {}", std::process::id(), child.id())).unwrap();
            std::thread::sleep(Duration::from_secs(60));
        }
        "env" => {
            let mut keys: Vec<String> = std::env::vars().map(|(k, _)| k.to_ascii_uppercase()).collect();
            keys.sort();
            let cwd = std::env::current_dir().unwrap();
            println!("{}|{}|{}", cwd.file_name().unwrap().to_string_lossy(), keys.join(","), args.join(" "));
        }
        _ => std::process::exit(99),
    }
}
"#;

fn fake() -> &'static Path {
    static EXE: OnceLock<PathBuf> = OnceLock::new();
    EXE.get_or_init(|| compile("fakeworker", FAKE))
}

/// A `claude` or `codex` CLI: login check, then a run whose answer depends on the packet body.
const PROVIDER: &str = r##"
use std::io::Read;
use std::time::Duration;
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let exe = std::env::current_exe().unwrap();
    let claude = exe.file_stem().unwrap().to_string_lossy() == "claude";
    match args[0].as_str() {
        "auth" => {
            print!("{}", r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}"#);
            return;
        }
        "login" => {
            eprintln!("Logged in using ChatGPT");
            return;
        }
        _ => {}
    }
    let mut body = String::new();
    std::io::stdin().read_to_string(&mut body).unwrap();
    let model = args.iter().find(|a| a.starts_with("--model=")).cloned().unwrap_or("none".into());
    let text = match body.as_str() {
        "reply" => format!("pid={} {}", std::process::id(), model),
        "fail" => std::process::exit(17),
        "hang" => {
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        _ => std::process::exit(98),
    };
    if claude {
        println!(r#"{{"type":"system","subtype":"init","session_id":"run-1","tools":[],"mcp_servers":[],"permissionMode":"dontAsk","apiKeySource":"none"}}"#);
        println!(r#"{{"type":"result","subtype":"success","is_error":false,"result":"{text}","session_id":"run-1","permission_denials":[],"usage":{{"input_tokens":1,"output_tokens":1}}}}"#);
    } else {
        println!(r#"{{"type":"thread.started","thread_id":"run-1"}}"#);
        println!(r#"{{"type":"turn.started"}}"#);
        println!(r#"{{"type":"item.completed","item":{{"type":"agent_message","phase":"final_answer","text":"{text}"}}}}"#);
        println!(r#"{{"type":"turn.completed","usage":{{"input_tokens":1,"output_tokens":1}}}}"#);
    }
}
"##;

/// A folder holding the provider mock as `claude` and as `codex`, to be used as PATH.
fn provider_bin() -> &'static Path {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let exe = compile("providermock", PROVIDER);
        let bin = exe.parent().unwrap().join("bin");
        fs::create_dir_all(&bin).unwrap();
        for name in ["claude", "codex"] {
            let to = bin.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
            if !to.is_file() {
                let partial = bin.join(format!("{name}-{}.partial", std::process::id()));
                fs::copy(&exe, &partial).unwrap();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&partial, fs::Permissions::from_mode(0o700)).unwrap();
                }
                fs::rename(&partial, &to).unwrap();
            }
        }
        bin
    })
}

// -------------------------------------------------------------------- T1

#[tokio::test]
async fn stand_in_batch_overlaps() {
    let root = temp();
    let launcher = launcher(HOST, 200, DEADLINE);
    let mut batch = Vec::new();
    let mut bodies = Vec::new();
    let mut cancels = Vec::new();
    for (name, role) in [("att-a", Role::Implementation), ("att-b", Role::Regression)] {
        let packet = stand_in_packet(2, role, true, &[]);
        bodies.push(packet.body.clone());
        let (request, cancel) = request(root.path(), name, Provider::Local, None, packet);
        batch.push(request);
        cancels.push(cancel);
    }
    let (tx, mut rx) = mpsc::unbounded_channel();
    launcher.launch(batch, tx);
    // The test runtime has one thread: nothing can have happened yet, so launch did not wait.
    assert!(rx.try_recv().is_err());
    let events = collect(&mut rx, 2).await;
    assert_finished(&mut rx).await;

    // Every Started precedes every Ended. With a 200 ms hold, an Ended can only follow a
    // packet write that happened after the batch was spawned and reported.
    assert!(matches!(events[0], LaunchEvent::Started { .. }));
    assert!(matches!(events[1], LaunchEvent::Started { .. }));
    let (pid_a, start_a) = started(&events, "att-a").unwrap();
    let (pid_b, start_b) = started(&events, "att-b").unwrap();
    let (end_a, end_b) = (ended(&events, "att-a"), ended(&events, "att-b"));
    let (pid_a, pid_b) = (pid_a.unwrap(), pid_b.unwrap());
    assert_ne!(pid_a, pid_b);
    assert_ne!(pid_a, std::process::id());
    assert_ne!(pid_b, std::process::id());
    assert!(
        start_a.max(start_b) < end_a.ended_at.min(end_b.ended_at),
        "the attempts did not overlap"
    );
    for (end, body) in [(end_a, &bodies[0]), (end_b, &bodies[1])] {
        assert_eq!(end.exit_code, Some(0));
        assert_eq!(end.exit, WorkerExit::Replied(stand_in_reply(body).unwrap()));
    }
    for name in ["att-a", "att-b"] {
        assert!(!root.path().join("runs/run-test").join(name).exists());
    }
}

#[tokio::test]
async fn batch_reports_every_start_before_any_end() {
    // No hold, so a worker answers as soon as it has its packet. Any Ended before the last
    // Started would show a packet written before the batch was fully reported.
    for round in 0..5 {
        let root = temp();
        let launcher = launcher(fake().to_str().unwrap(), 0, DEADLINE);
        let batch: Vec<_> = (0..4)
            .map(|n| fake_request(root.path(), &format!("att-{round}-{n}"), "reply").0)
            .collect();
        let (tx, mut rx) = mpsc::unbounded_channel();
        launcher.launch(batch, tx);
        let events = collect(&mut rx, 4).await;
        assert_finished(&mut rx).await;
        assert!(
            events[..4]
                .iter()
                .all(|e| matches!(e, LaunchEvent::Started { .. }))
        );
        assert!(
            events[4..]
                .iter()
                .all(|e| matches!(e, LaunchEvent::Ended { .. }))
        );
    }
}

// ------------------------------------------------------------------- T12

#[tokio::test]
async fn cancel_kills_stand_in() {
    let root = temp();
    let launcher = launcher(HOST, 30_000, DEADLINE);
    let packet = stand_in_packet(2, Role::Implementation, true, &[]);
    let (request, cancel) = request(root.path(), "att-hold", Provider::Local, None, packet);
    let workdir = request.workdir.clone();
    let (tx, mut rx) = mpsc::unbounded_channel();
    launcher.launch(vec![request], tx);
    let mut events = collect_started(&mut rx).await;
    let (pid, _) = started(&events, "att-hold").unwrap();
    let pid = pid.unwrap();
    assert!(process_alive(pid));
    assert!(workdir.is_dir());
    sleep(Duration::from_millis(200)).await;
    let signalled = Instant::now();
    cancel.send(true).unwrap();
    events.extend(collect(&mut rx, 1).await);
    let took = signalled.elapsed();
    assert!(took < Duration::from_secs(5), "stop took {took:?}");
    let end = ended(&events, "att-hold");
    assert_eq!(end.exit, WorkerExit::Stopped);
    assert_eq!(end.exit_code, None);
    assert!(!process_alive(pid), "the process is still running");
    assert!(!workdir.exists());
    assert_finished(&mut rx).await;
}

async fn collect_started(rx: &mut Events) -> Vec<LaunchEvent> {
    let event = timeout(Duration::from_secs(60), rx.recv())
        .await
        .expect("no Started within 60 s")
        .unwrap();
    assert!(matches!(event, LaunchEvent::Started { .. }), "{event:?}");
    vec![event]
}

#[tokio::test]
async fn cancel_kills_the_whole_process_tree() {
    let root = temp();
    let report = root.path().join("pids");
    let launcher = launcher(fake().to_str().unwrap(), 0, DEADLINE);
    let (request, cancel) = fake_request(
        root.path(),
        "att-tree",
        &format!("tree {}", report.display()),
    );
    let (tx, mut rx) = mpsc::unbounded_channel();
    launcher.launch(vec![request], tx);
    let mut events = collect_started(&mut rx).await;
    let pids = wait_for_file(&report).await;
    let pids: Vec<u32> = pids.split(' ').map(|p| p.parse().unwrap()).collect();
    assert!(pids.iter().all(|&pid| process_alive(pid)));
    cancel.send(true).unwrap();
    events.extend(collect(&mut rx, 1).await);
    assert_eq!(ended(&events, "att-tree").exit, WorkerExit::Stopped);
    for pid in pids {
        // The descendant is killed with its parent. Allow the system a moment to retire it.
        let gone = timeout(Duration::from_secs(5), async {
            while process_alive(pid) {
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(gone.is_ok(), "process {pid} survived the cancel");
    }
}

// ------------------------------------------------------------------- T15

#[tokio::test]
async fn stand_in_exits_when_host_is_gone() {
    let packet = stand_in_packet(2, Role::Implementation, true, &[]);
    let mut child = tokio::process::Command::new(HOST)
        .args(["stand-in", "--hold-ms", "30000"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(packet.body.as_bytes()).await.unwrap();
    stdin.write_all(b"\n").await.unwrap();
    stdin.flush().await.unwrap();
    // It has read its packet and is holding.
    sleep(Duration::from_millis(300)).await;
    assert!(child.try_wait().unwrap().is_none(), "it did not hold");
    let closed = Instant::now();
    drop(stdin);
    let status = timeout(Duration::from_secs(2), child.wait())
        .await
        .expect("the stand-in did not exit within 2 s of the host closing stdin")
        .unwrap();
    assert_eq!(status.code(), Some(3));
    assert!(closed.elapsed() < Duration::from_secs(2));
    let output = child.wait_with_output().await.unwrap();
    assert!(output.stdout.is_empty());
    assert!(output.stderr.is_empty());
}

// ------------------------------------------------------------------- T20

struct Run {
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

/// `keep_open`: hold stdin open until the child is done, as the launcher does.
fn run_stand_in(args: &[&str], stdin: Vec<u8>, keep_open: bool) -> Run {
    use std::io::Read;
    let mut child = std::process::Command::new(HOST)
        .arg("stand-in")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut pipe = child.stdin.take().unwrap();
    let (mut out, mut err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    // The child may exit before it has read everything. A kept pipe is dropped last.
    let writer = std::thread::spawn(move || {
        let _ = pipe.write_all(&stdin);
        keep_open.then_some(pipe)
    });
    let stdout = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = out.read_to_end(&mut bytes);
        bytes
    });
    let stderr = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = err.read_to_end(&mut bytes);
        bytes
    });
    let status = child.wait().unwrap();
    drop(writer.join().unwrap());
    Run {
        code: status.code(),
        stdout: stdout.join().unwrap(),
        stderr: stderr.join().unwrap(),
    }
}

fn line(body: &str) -> Vec<u8> {
    format!("{body}\n").into_bytes()
}

fn observation(id: &str, case: Option<&str>, fingerprint: &str) -> Observation {
    Observation {
        id: id.into(),
        node: "any".into(),
        author: "checker".into(),
        message: "A case failed.".into(),
        fingerprint: fingerprint.into(),
        case_id: case.map(Into::into),
        expected: None,
        observed: None,
    }
}

#[test]
fn stand_in_reply_is_deterministic() {
    for template in 0..3 {
        for role in [Role::Implementation, Role::Regression] {
            for with_proposal in [false, true] {
                let b = blueprint(template);
                let opts = options(&b, role, with_proposal);
                let ids: Vec<String> = b.cases.iter().map(|case| case.id.clone()).collect();
                let (first, second) = (
                    ids.first().cloned().unwrap_or("X1".into()),
                    ids.get(1).cloned().unwrap_or("X2".into()),
                );
                let fingerprint = b.fingerprint();
                let observations = [
                    observation("o1", Some(&first), "an-older-fingerprint"),
                    observation("o2", Some(&second), &fingerprint),
                    observation("o3", None, &fingerprint),
                    observation("o4", Some(&second), &fingerprint),
                    observation("o5", Some(&first), "another-older-one"),
                ];
                let packet = context::build(&b, &opts, &observations).unwrap();

                let reply = stand_in_reply(&packet.body).unwrap();
                assert_eq!(reply, stand_in_reply(&packet.body).unwrap());

                // Derived from the packet alone: current observations first, then historical.
                let replaced: Vec<_> = b
                    .records
                    .iter()
                    .filter_map(|r| r.supersedes.clone())
                    .collect();
                let current = |kind: Kind| -> Vec<String> {
                    b.records
                        .iter()
                        .filter(|r| r.kind == kind && !replaced.contains(&r.id))
                        .map(|r| r.id.clone())
                        .collect()
                };
                let expected = WorkerReply {
                    value: opts
                        .proposal
                        .as_ref()
                        .map(|p| p.value.clone())
                        .unwrap_or_default(),
                    decisions: current(Kind::Decision),
                    assumptions: current(Kind::Assumption),
                    guards: current(Kind::Guard),
                    cases: ids,
                    failures: vec![second, first],
                };
                assert_eq!(reply, serde_json::to_string(&expected).unwrap());
                assert!(reply.starts_with(r#"{"value":"#), "{reply}");
                assert!(!reply.contains('\n') && !reply.contains(": "));

                // The process gives the same reply, as one line, and nothing on stderr.
                let run = run_stand_in(&[], line(&packet.body), true);
                assert_eq!(run.code, Some(0));
                assert_eq!(run.stdout, line(&reply));
                assert!(run.stderr.is_empty());
            }
        }
    }
}

#[test]
fn stand_in_refuses_what_is_not_a_worker_packet() {
    let packet = stand_in_packet(2, Role::Implementation, true, &[]);
    let wrong_schema = packet
        .body
        .replacen("lemon.context.v1", "lemon.context.v2", 1);
    assert!(stand_in_reply(&wrong_schema).is_err());
    let review = stand_in_packet(2, Role::Review, true, &[]);
    assert!(stand_in_reply(&review.body).is_err());
    assert!(stand_in_reply("not json").is_err());

    let mut oversize = vec![b'x'; MAX_FRAME + 2];
    oversize[MAX_FRAME + 1] = b'\n';
    let cases: Vec<(&str, Vec<&str>, Vec<u8>)> = vec![
        ("wrong schema", vec![], line(&wrong_schema)),
        ("review role", vec![], line(&review.body)),
        ("not JSON", vec![], line("not json")),
        ("no newline", vec![], packet.body.clone().into_bytes()),
        ("nothing", vec![], vec![]),
        ("a line over the frame limit", vec![], oversize),
        ("unknown argument", vec!["--bogus"], line(&packet.body)),
        ("not a number", vec!["--hold-ms", "abc"], line(&packet.body)),
        (
            "too long a hold",
            vec!["--hold-ms", "600001"],
            line(&packet.body),
        ),
        ("missing value", vec!["--hold-ms"], line(&packet.body)),
    ];
    for (name, args, stdin) in cases {
        let run = run_stand_in(&args, stdin, false);
        assert_eq!(run.code, Some(2), "{name}");
        assert!(run.stdout.is_empty(), "{name}");
        assert!(run.stderr.is_empty(), "{name}");
    }
}

#[test]
fn stand_in_holds_for_the_requested_time() {
    let packet = stand_in_packet(1, Role::Regression, true, &[]);
    let start = Instant::now();
    let run = run_stand_in(&["--hold-ms", "300"], line(&packet.body), true);
    assert!(start.elapsed() >= Duration::from_millis(300));
    assert_eq!(run.code, Some(0));
    assert_eq!(run.stdout, line(&stand_in_reply(&packet.body).unwrap()));
}

// ----------------------------------------------- launcher: failure mapping

async fn run_one(
    launcher: &ProcessLauncher,
    root: &Path,
    attempt: &str,
    mode: &str,
) -> (Vec<LaunchEvent>, PathBuf) {
    let (request, _cancel) = fake_request(root, attempt, mode);
    let workdir = request.workdir.clone();
    let (tx, mut rx) = mpsc::unbounded_channel();
    launcher.launch(vec![request], tx);
    let events = collect(&mut rx, 1).await;
    assert_finished(&mut rx).await;
    (events, workdir)
}

#[tokio::test]
async fn child_results_map_to_the_stated_failure_kinds() {
    let root = temp();
    let launcher = launcher(fake().to_str().unwrap(), 0, Duration::from_secs(60));
    let root_text = root.path().to_string_lossy().into_owned();
    type Table<'a> = [(&'a str, Option<FailureKind>, Option<i32>); 8];
    let table: Table = [
        ("reply", None, Some(0)),
        ("exit7", Some(FailureKind::ExitStatus), Some(7)),
        ("silent", Some(FailureKind::NoReply), Some(0)),
        ("blank", Some(FailureKind::NoReply), Some(0)),
        ("two", Some(FailureKind::NoReply), Some(0)),
        ("binary", Some(FailureKind::NoReply), Some(0)),
        ("huge", Some(FailureKind::NoReply), None),
        ("nonsense", Some(FailureKind::ExitStatus), Some(99)),
    ];
    for (mode, kind, code) in table {
        let attempt = format!("att-{mode}");
        let (events, workdir) = run_one(&launcher, root.path(), &attempt, mode).await;
        let (pid, started_at) = started(&events, &attempt).unwrap();
        assert!(pid.is_some());
        assert!(matches!(events[0], LaunchEvent::Started { .. }));
        let end = ended(&events, &attempt);
        assert!(end.ended_at >= started_at, "{mode}");
        assert_eq!(end.exit_code, code, "{mode}");
        match kind {
            None => assert_eq!(end.exit, WorkerExit::Replied("hello".into())),
            Some(kind) => {
                let failure = failed(&end);
                assert_eq!(failure.kind, kind, "{mode}");
                assert!(!failure.message.contains(&root_text), "{mode}");
                assert!(!failure.message.is_empty());
            }
        }
        if mode == "huge" {
            assert!(
                !process_alive(pid.unwrap()),
                "the over-limit process was left running"
            );
        }
        assert!(!workdir.exists(), "{mode}");
    }
}

#[tokio::test]
async fn the_deadline_gives_timed_out() {
    let root = temp();
    let launcher = launcher(fake().to_str().unwrap(), 0, Duration::from_millis(600));
    let (events, workdir) = run_one(&launcher, root.path(), "att-late", "hang").await;
    let (pid, started_at) = started(&events, "att-late").unwrap();
    let end = ended(&events, "att-late");
    assert_eq!(failed(&end).kind, FailureKind::TimedOut);
    assert_eq!(end.exit_code, None);
    assert!(
        end.ended_at >= started_at + 600,
        "it ended before the deadline"
    );
    assert!(!process_alive(pid.unwrap()));
    assert!(!workdir.exists());
}

#[tokio::test]
async fn spawn_failure_sends_only_ended_failed() {
    let root = temp();
    let missing = root.path().join("no-such-host");
    let launcher = launcher(missing.to_str().unwrap(), 0, DEADLINE);
    let (request, _cancel) = fake_request(root.path(), "att-none", "reply");
    let workdir = request.workdir.clone();
    let (tx, mut rx) = mpsc::unbounded_channel();
    launcher.launch(vec![request], tx);
    let events = collect(&mut rx, 1).await;
    assert_finished(&mut rx).await;
    assert_eq!(events.len(), 1);
    let end = ended(&events, "att-none");
    let failure = failed(&end);
    assert_eq!(failure.kind, FailureKind::SpawnFailed);
    assert!(!failure.message.contains(&*root.path().to_string_lossy()));
    assert_eq!(end.exit_code, None);
    assert!(!workdir.exists());
}

#[tokio::test]
async fn a_work_directory_that_exists_is_not_reused_and_does_not_stop_the_batch() {
    let root = temp();
    let launcher = launcher(fake().to_str().unwrap(), 0, DEADLINE);
    let (blocked, _c1) = fake_request(root.path(), "att-blocked", "reply");
    fs::create_dir_all(&blocked.workdir).unwrap();
    fs::write(blocked.workdir.join("keep"), "evidence").unwrap();
    let blocked_dir = blocked.workdir.clone();
    let (fine, _c2) = fake_request(root.path(), "att-fine", "reply");
    let (tx, mut rx) = mpsc::unbounded_channel();
    launcher.launch(vec![blocked, fine], tx);
    let events = collect(&mut rx, 2).await;
    assert_finished(&mut rx).await;
    assert!(started(&events, "att-blocked").is_none());
    assert_eq!(
        failed(&ended(&events, "att-blocked")).kind,
        FailureKind::SpawnFailed
    );
    assert_eq!(
        ended(&events, "att-fine").exit,
        WorkerExit::Replied("hello".into())
    );
    assert!(position(&events, Some("att-fine"), None) < position(&events, None, Some("att-fine")));
    // The launcher removes only directories it created.
    assert_eq!(
        fs::read_to_string(blocked_dir.join("keep")).unwrap(),
        "evidence"
    );
}

#[tokio::test]
async fn the_stand_in_gets_a_clean_environment_and_its_work_directory() {
    let root = temp();
    for (hold, args) in [
        (0, "stand-in"),
        (123, "stand-in --hold-ms 123"),
        (700_000, "stand-in --hold-ms 600000"),
    ] {
        let launcher = launcher(fake().to_str().unwrap(), hold, DEADLINE);
        let attempt = format!("att-env-{hold}");
        // `hold` makes the fake wait on its stdin line only, so no delay here.
        let (events, _) = run_one(&launcher, root.path(), &attempt, "env").await;
        let WorkerExit::Replied(text) = ended(&events, &attempt).exit else {
            panic!("no reply");
        };
        let parts: Vec<_> = text.split('|').collect();
        assert_eq!(parts[0], attempt);
        let allowed = if cfg!(windows) { "SYSTEMROOT" } else { "" };
        assert_eq!(parts[1], allowed);
        assert_eq!(parts[2], args);
    }
}

// ------------------------------------------------- launcher: provider adapters

async fn provider_run(
    provider: Provider,
    model: Option<&str>,
    mode: &str,
    deadline: Duration,
    bin: &Path,
) -> (PathBuf, PathBuf, watch::Sender<bool>, Events) {
    let root = temp().keep();
    let (request, cancel) = request(
        &root,
        "att-p",
        provider,
        model,
        packet_with(provider, mode.into()),
    );
    let workdir = request.workdir.clone();
    let launcher = launcher(HOST, 0, deadline);
    let (tx, rx) = mpsc::unbounded_channel();
    launcher.launch_with_path(vec![request], tx, OsString::from(bin));
    (root, workdir, cancel, rx)
}

#[tokio::test]
async fn provider_ok_reports_the_run_process_and_its_reply() {
    for provider in [Provider::Claude, Provider::Codex] {
        let (root, workdir, _cancel, mut rx) = provider_run(
            provider,
            Some("model-x.1"),
            "reply",
            DEADLINE,
            provider_bin(),
        )
        .await;
        let events = collect(&mut rx, 1).await;
        assert_finished(&mut rx).await;
        assert!(matches!(events[0], LaunchEvent::Started { .. }));
        let (pid, started_at) = started(&events, "att-p").unwrap();
        let end = ended(&events, "att-p");
        assert!(end.ended_at >= started_at);
        assert_eq!(end.exit_code, None);
        // The mock names its own process ID in the answer: Started carries the run process,
        // never the login check that ran before it.
        let WorkerExit::Replied(text) = end.exit else {
            panic!("{provider:?}: {:?}", end.exit);
        };
        assert_eq!(text, format!("pid={} --model=model-x.1", pid.unwrap()));
        assert!(!workdir.exists());
        let _ = fs::remove_dir_all(root);
    }
}

#[tokio::test]
async fn provider_cancel_maps_to_stopped() {
    let (root, workdir, cancel, mut rx) =
        provider_run(Provider::Claude, None, "hang", DEADLINE, provider_bin()).await;
    let mut events = collect_started(&mut rx).await;
    let pid = started(&events, "att-p").unwrap().0.unwrap();
    sleep(Duration::from_millis(200)).await;
    cancel.send(true).unwrap();
    events.extend(collect(&mut rx, 1).await);
    assert_finished(&mut rx).await;
    let end = ended(&events, "att-p");
    assert_eq!(end.exit, WorkerExit::Stopped);
    assert!(!process_alive(pid));
    assert!(!workdir.exists());
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn provider_timeout_maps_to_timed_out() {
    // The adapter clamps its limit to at least 5 s.
    let (root, workdir, _cancel, mut rx) = provider_run(
        Provider::Codex,
        None,
        "hang",
        Duration::from_secs(5),
        provider_bin(),
    )
    .await;
    let events = collect(&mut rx, 1).await;
    assert_finished(&mut rx).await;
    let pid = started(&events, "att-p").unwrap().0.unwrap();
    let end = ended(&events, "att-p");
    let failure = failed(&end);
    assert_eq!(failure.kind, FailureKind::TimedOut);
    assert_eq!(failure.message, "Provider timed out");
    assert!(!process_alive(pid));
    assert!(!workdir.exists());
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn provider_errors_map_to_provider_failed_without_paths() {
    // The CLI exits nonzero: it was started, so Started precedes Ended.
    let (root, _, _cancel, mut rx) =
        provider_run(Provider::Claude, None, "fail", DEADLINE, provider_bin()).await;
    let events = collect(&mut rx, 1).await;
    assert_finished(&mut rx).await;
    assert!(started(&events, "att-p").is_some());
    let end = ended(&events, "att-p");
    let failure = failed(&end);
    assert_eq!(failure.kind, FailureKind::ProviderFailed);
    assert!(!failure.message.contains(&*root.to_string_lossy()));
    let _ = fs::remove_dir_all(&root);

    // No CLI at all, and a model the adapter refuses: no process, so only Ended.
    let empty = temp();
    for (model, bin, message) in [
        (None, empty.path(), "No safe claude executable on PATH"),
        (
            Some("not a model"),
            provider_bin(),
            "Invalid provider model",
        ),
    ] {
        let (root, workdir, _cancel, mut rx) =
            provider_run(Provider::Claude, model, "reply", DEADLINE, bin).await;
        let events = collect(&mut rx, 1).await;
        assert_finished(&mut rx).await;
        assert_eq!(events.len(), 1, "{message}");
        let end = ended(&events, "att-p");
        let failure = failed(&end);
        assert_eq!(failure.kind, FailureKind::ProviderFailed);
        assert_eq!(failure.message, message);
        assert!(!workdir.exists());
        let _ = fs::remove_dir_all(root);
    }
}
