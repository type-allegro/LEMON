//! A host root, a workspace, stand-in launchers and a `lemon-host client` for one test. Every host
//! runs with `LEMON_EXTERNAL_PROVIDERS=off`, a temporary HOME and CODEX_HOME, and the stand-ins of
//! docs/extension.md section 7.9 in `LEMON_AGENT_BIN_DIR`.
#![allow(dead_code)]

use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const BIN: &str = env!("CARGO_BIN_EXE_lemon-host");

/// The variables with which a person (or the Claude Code that runs these tests) would send
/// telemetry elsewhere: no host of a test inherits them.
const TELEMETRY_VARIABLES: [&str; 9] = [
    "CLAUDE_CODE_ENABLE_TELEMETRY",
    "OTEL_LOGS_EXPORTER",
    "OTEL_METRICS_EXPORTER",
    "OTEL_EXPORTER_OTLP_PROTOCOL",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
    "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
    "OTEL_LOGS_EXPORT_INTERVAL",
];

/// Writes the launcher of the stand-in `name` (`claude` or `codex`, running as `tool`) into `bin`:
/// an `sh` script on Unix, the `<name>.cmd` shim of an npm install on Windows. With
/// `exit_1_after_protocol` the launcher exits 1 after a protocol run (`-p` or `app-server`), as
/// a CLI does that exits 1 when its stdin closes; it never `exec`s then.
pub fn write_launcher(
    bin: &Path,
    name: &str,
    tool: &str,
    script: &Path,
    log: &Path,
    exit_1_after_protocol: bool,
) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let launcher = if exit_1_after_protocol {
            format!(
                "#!/bin/sh\nLEMON_STANDIN_SCRIPT='{}' LEMON_STANDIN_LOG='{}' '{BIN}' stand-in-agent --tool {tool} \"$@\"\ncase \" $* \" in *\" -p \"*|*app-server*) exit 1;; esac\n",
                script.display(),
                log.display()
            )
        } else {
            format!(
                "#!/bin/sh\nLEMON_STANDIN_SCRIPT='{}' LEMON_STANDIN_LOG='{}' exec '{BIN}' stand-in-agent --tool {tool} \"$@\"\n",
                script.display(),
                log.display()
            )
        };
        let path = bin.join(name);
        fs::write(&path, launcher).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    {
        // `%*` as in the shims npm writes; `%~1` is the first argument without its quotes.
        let after = if exit_1_after_protocol {
            "if \"%~1\"==\"-p\" exit /b 1\r\nif \"%~1\"==\"app-server\" exit /b 1\r\n"
        } else {
            ""
        };
        let launcher = format!(
            "@echo off\r\nset \"LEMON_STANDIN_SCRIPT={}\"\r\nset \"LEMON_STANDIN_LOG={}\"\r\n\"{BIN}\" stand-in-agent --tool {tool} %*\r\n{after}",
            script.display(),
            log.display()
        );
        fs::write(bin.join(format!("{name}.cmd")), launcher).unwrap();
    }
}

/// A canonical path in the form the host answers with: Windows gives `\?\C:\...`, the host
/// `C:\...`.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_string_lossy().strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path,
    }
}

/// Makes a fixture file look like one that was there long before the session: a scan after a
/// command credits the command with every file changed within 2 s before its turn (section 18).
pub fn old(path: &Path) {
    let hour_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(hour_ago)
        .unwrap();
}

pub struct Rig {
    pub dir: tempfile::TempDir,
    pub root: PathBuf,
    pub home: PathBuf,
    pub repo: PathBuf,
    pub bin: PathBuf,
    pub log: PathBuf,
    host: Option<Child>,
    /// Without `LEMON_AGENT_BIN_DIR` (D12).
    pub no_bin_dir: bool,
    /// More variables of the person's environment for the host (and so for its agents).
    pub person: Vec<(&'static str, String)>,
}

impl Rig {
    pub fn new() -> Rig {
        Rig::named("root")
    }

    /// A rig whose host root folder is called `root_name`.
    pub fn named(root_name: &str) -> Rig {
        // Outside this repository: a folder inside a git checkout would resolve to that checkout.
        let dir = tempfile::Builder::new()
            .prefix("lemon-session-")
            .tempdir()
            .unwrap();
        let base = plain(fs::canonicalize(dir.path()).unwrap());
        let home = base.join("home");
        // On Windows LEMON data must lie inside the profile folder, which is `home` here.
        #[cfg(windows)]
        let root = home.join(root_name);
        #[cfg(not(windows))]
        let root = base.join(root_name);
        let repo = base.join("repo");
        let bin = base.join("bin");
        for d in [&root, &home, &repo, &bin, &home.join(".codex")] {
            fs::create_dir_all(d).unwrap();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        fs::write(repo.join("README.md"), "synthetic\n").unwrap();
        old(&repo.join("README.md"));
        // Its own repository, so that the workspace root is this folder whatever holds it.
        let status = Command::new("git")
            .args(["init", "-q", "-b", "main"])
            .current_dir(&repo)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .status()
            .unwrap();
        assert!(status.success());
        let log = base.join("standin.log");
        for (name, tool) in [("claude", "claude-code"), ("codex", "codex")] {
            let script = base.join(format!("{name}.json"));
            write_launcher(&bin, name, tool, &script, &log, false);
            fs::write(&script, "[]").unwrap();
        }
        Rig {
            dir,
            root,
            home,
            repo,
            bin,
            log,
            host: None,
            no_bin_dir: false,
            person: Vec::new(),
        }
    }

    /// Makes `claude` or `codex` wait `seconds` before it runs with `first` as its first argument
    /// (`login`, `auth`, `app-server` or `-p`), as an agent does that starts slowly.
    pub fn slow(&self, name: &str, first: &str, seconds: u32) {
        let tool = if name == "codex" {
            "codex"
        } else {
            "claude-code"
        };
        let script = self.log.with_file_name(format!("{name}.json"));
        write_launcher(&self.bin, name, tool, &script, &self.log, false);
        #[cfg(unix)]
        let path = self.bin.join(name);
        #[cfg(windows)]
        let path = self.bin.join(format!("{name}.cmd"));
        let launcher = fs::read_to_string(&path).unwrap();
        #[cfg(unix)]
        let (after, wait) = (
            "#!/bin/sh\n",
            format!("if [ \"$1\" = '{first}' ]; then sleep {seconds}; fi\n"),
        );
        #[cfg(windows)]
        let (after, wait) = (
            "@echo off\r\n",
            format!(
                "if \"%~1\"==\"{first}\" ping -n {} 127.0.0.1 >nul\r\n",
                seconds + 1
            ),
        );
        let slow = launcher.replacen(after, &format!("{after}{wait}"), 1);
        assert_ne!(slow, launcher);
        fs::write(path, slow).unwrap();
    }

    /// Runs `lemon-host stop` and returns its exit code and whether `serve` ended within `limit`
    /// of asking, with the time it took.
    pub fn stop_command(&mut self, limit: Duration) -> (i32, Option<Duration>) {
        let mut host = self.host.take().unwrap();
        let asked = Instant::now();
        let mut stop = Command::new(BIN)
            .args(["stop", "--root"])
            .arg(&self.root)
            .envs(self.env())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut ended = None;
        while ended.is_none() && asked.elapsed() < limit {
            thread::sleep(Duration::from_millis(20));
            ended = host.try_wait().unwrap().map(|_| asked.elapsed());
        }
        let code = stop.wait().unwrap().code().unwrap_or(-1);
        // Neither does anything to a host that has ended.
        let _ = host.kill();
        let _ = host.wait();
        (code, ended)
    }

    /// Writes the scenario of `claude` or `codex`.
    pub fn scenario(&self, name: &str, scenario: Value) {
        let path = self.dir.path().join(format!("{name}.json"));
        fs::write(path, scenario.to_string()).unwrap();
    }

    pub fn env(&self) -> Vec<(&'static str, String)> {
        let mut env = vec![
            ("HOME", self.home.display().to_string()),
            ("USERPROFILE", self.home.display().to_string()),
            ("CODEX_HOME", self.home.join(".codex").display().to_string()),
            // A terminal of the person's can set it: the host would read their own transcripts.
            (
                "CLAUDE_CONFIG_DIR",
                self.home.join(".claude").display().to_string(),
            ),
            ("LEMON_EXTERNAL_PROVIDERS", "off".to_owned()),
            ("LEMON_TEST_CODEX_DAEMON_TCP", "1".to_owned()),
            ("LEMON_STANDIN_LOG", self.log.display().to_string()),
            // Each host's receiver takes a port the system gives it (see `otlp::Otlp::start`).
            ("LEMON_TEST_OTLP_PORTS", "0-0".to_owned()),
        ];
        if !self.no_bin_dir {
            env.push(("LEMON_AGENT_BIN_DIR", self.bin.display().to_string()));
        }
        env.extend(self.person.iter().cloned());
        env
    }

    /// Starts `lemon-host serve` and returns a client once it answers `hello`.
    pub fn serve(&mut self) -> Client {
        let mut command = Command::new(BIN);
        command
            .args(["serve", "--root"])
            .arg(&self.root)
            .env_remove("LEMON_AGENT_BIN_DIR")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(
                fs::File::create(self.dir.path().join("host.err"))
                    .map_or_else(|_| Stdio::null(), Stdio::from),
            );
        for name in TELEMETRY_VARIABLES {
            command.env_remove(name);
        }
        for (key, value) in self.env() {
            command.env(key, value);
        }
        self.host = Some(command.spawn().unwrap());
        let started = Instant::now();
        loop {
            let mut client = self.client();
            if client
                .try_rpc("hello", json!({}), Duration::from_secs(2))
                .is_some_and(|r| r.is_ok())
            {
                return client;
            }
            drop(client);
            assert!(
                started.elapsed() < Duration::from_secs(20),
                "the host did not start: {}",
                fs::read_to_string(self.dir.path().join("host.err")).unwrap_or_default()
            );
            thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn client(&self) -> Client {
        Client::start(&self.root, &self.env())
    }

    pub fn host_pid(&self) -> u32 {
        self.host.as_ref().unwrap().id()
    }

    /// Starts the host with the ports of its receiver taken: its only port is held by the
    /// returned listener, which the test keeps until it ends.
    pub fn serve_with_busy_ports(&mut self) -> (Client, TcpListener) {
        let held = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = held.local_addr().unwrap().port();
        self.person
            .push(("LEMON_TEST_OTLP_PORTS", format!("{port}-{port}")));
        (self.serve(), held)
    }

    /// Kills the host with SIGKILL (D11).
    pub fn kill_host(&mut self) {
        if let Some(mut host) = self.host.take() {
            let _ = host.kill();
            let _ = host.wait();
        }
    }

    /// Stops the host the way the extension does.
    pub fn stop_host(&mut self) {
        if let Some(mut host) = self.host.take() {
            let mut client = self.client();
            let _ = client.try_rpc("shutdown", json!({}), Duration::from_secs(5));
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if host.try_wait().ok().flatten().is_some() {
                    return;
                }
                thread::sleep(Duration::from_millis(50));
            }
            let _ = host.kill();
            let _ = host.wait();
        }
    }

    /// The token of this host's OTLP receiver (`<root>/otlp.token`).
    pub fn otlp_token(&self) -> String {
        fs::read_to_string(self.root.join("otlp.token"))
            .unwrap()
            .trim()
            .to_owned()
    }

    /// Opens the workspace of `repo` and returns its ID. Refuses to go on when the workspace is
    /// any other folder, so that no agent ever works outside the test's folder.
    pub fn workspace(&self, client: &mut Client) -> String {
        let workspace = client.ok("journal.open", json!({"root": self.repo}));
        let root = workspace["root"].as_str().unwrap_or("");
        assert_eq!(
            Path::new(root),
            self.repo,
            "the workspace is not the test folder: {workspace}"
        );
        workspace["id"].as_str().unwrap().to_owned()
    }

    /// Runs `lemon-host record` the way a hook does; returns its exit code and stdout.
    pub fn record(&self, source: &str, phase: &str, payload: &Value) -> (i32, String) {
        let mut command = Command::new(BIN);
        command
            .args(["record", "--root"])
            .arg(&self.root)
            .args(["--source", source, "--phase", phase])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in self.env() {
            command.env(key, value);
        }
        let mut child = command.spawn().unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(payload.to_string().as_bytes())
            .unwrap();
        let out = child.wait_with_output().unwrap();
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
        )
    }

    /// The lines of the stand-in log.
    pub fn log_lines(&self) -> Vec<Value> {
        fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    /// The pids of stand-in processes that ran a protocol (not a login check).
    pub fn agent_pids(&self) -> Vec<u32> {
        let mut pids: Vec<u32> = self
            .log_lines()
            .iter()
            .filter(|l| l["kind"] == "argv")
            .filter(|l| {
                let argv = l["data"].as_array().cloned().unwrap_or_default();
                argv.iter().any(|a| a == "-p" || a == "app-server")
            })
            .filter_map(|l| l["pid"].as_u64())
            .map(|p| u32::try_from(p).unwrap())
            .collect();
        pids.dedup();
        pids
    }

    /// The argv of each stand-in process that ran a protocol.
    pub fn agent_argvs(&self) -> Vec<Vec<String>> {
        self.log_lines()
            .iter()
            .filter(|l| l["kind"] == "argv")
            .map(|l| {
                l["data"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|a| a.as_str().map(str::to_owned))
                    .collect::<Vec<_>>()
            })
            .filter(|a| a.iter().any(|x| x == "-p" || x == "app-server"))
            .collect()
    }

    /// The index in the log of the first line of `kind` ("in" or "out") that matches.
    pub fn position(&self, kind: &str, matches: impl Fn(&Value) -> bool) -> Option<usize> {
        self.log_lines().iter().position(|l| {
            l["kind"] == kind
                && l["data"]
                    .as_str()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .is_some_and(|m| matches(&m))
        })
    }

    /// What the stand-ins read (`kind` "in") and printed ("out"), parsed.
    pub fn traffic(&self, kind: &str) -> Vec<Value> {
        self.log_lines()
            .iter()
            .filter(|l| l["kind"] == kind)
            .filter_map(|l| {
                l["data"]
                    .as_str()
                    .and_then(|s| serde_json::from_str(s).ok())
            })
            .collect()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        if std::thread::panicking() {
            let err = fs::read_to_string(self.dir.path().join("host.err")).unwrap_or_default();
            eprintln!("host stderr of the failed test:\n{err}");
            for (at, line) in self.log_lines().iter().enumerate() {
                let data: String = line["data"].to_string().chars().take(200).collect();
                eprintln!(
                    "stand-in log {at}: pid {} {} {data}",
                    line["pid"], line["kind"]
                );
            }
        }
        self.stop_host();
        // A stand-in left by a failed test goes too: only the processes this test started.
        for pid in self.agent_pids() {
            if alive(pid) {
                kill(pid);
            }
        }
    }
}

/// Whether a process with this pid still runs.
pub fn alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = i32::try_from(pid) else {
            return false;
        };
        // A zombie still answers signal 0; read its state.
        if let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) {
            let state = stat
                .rsplit(')')
                .next()
                .unwrap_or("")
                .trim_start()
                .chars()
                .next();
            return state != Some('Z');
        }
        false
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, STILL_ACTIVE},
            System::Threading::{
                GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        };
        // SAFETY: the handle is opened and closed here; the exit code is a local.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code = 0;
            let ok = GetExitCodeProcess(handle, &raw mut code) != 0;
            CloseHandle(handle);
            ok && code == STILL_ACTIVE as u32
        }
    }
}

/// Whether any process of the process group `pgid` still runs (not counting zombies). On Windows
/// the agent is the `cmd.exe` of its `.cmd` launcher, and what it started is the stand-ins the
/// log names: the group runs while the launcher or one of them does.
pub fn group_alive(rig: &Rig, pgid: u32) -> bool {
    #[cfg(unix)]
    {
        let _ = rig;
        let Ok(entries) = fs::read_dir("/proc") else {
            return false;
        };
        entries.flatten().any(|e| {
            let name = e.file_name();
            let Some(pid) = name.to_str().and_then(|n| n.parse::<u32>().ok()) else {
                return false;
            };
            let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) else {
                return false;
            };
            let rest: Vec<&str> = stat
                .rsplit(')')
                .next()
                .unwrap_or("")
                .split_whitespace()
                .collect();
            // Fields after the name: state, ppid, pgrp.
            rest.first() != Some(&"Z")
                && rest.get(2).and_then(|g| g.parse::<u32>().ok()) == Some(pgid)
        })
    }
    #[cfg(windows)]
    {
        alive(pgid) || rig.agent_pids().into_iter().any(alive)
    }
}

fn kill(pid: u32) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill").arg("-9").arg(pid.to_string()).status();
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::CloseHandle,
            System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess},
        };
        // SAFETY: the handle is opened and closed here.
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !handle.is_null() {
                TerminateProcess(handle, 1);
                CloseHandle(handle);
            }
        }
    }
}

/// Calls `f` until it returns `Some`, or panics after `limit`.
pub fn wait_for<T>(limit: Duration, what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let started = Instant::now();
    loop {
        if let Some(value) = f() {
            return value;
        }
        assert!(started.elapsed() < limit, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(40));
    }
}

/// `lemon-host client --root`: one JSON request per line.
pub struct Client {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Value>,
    next: u64,
}

impl Client {
    fn start(root: &Path, env: &[(&'static str, String)]) -> Client {
        let mut command = Command::new(BIN);
        command
            .args(["client", "--root"])
            .arg(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in env {
            command.env(key, value);
        }
        let mut child = command.spawn().unwrap();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (send, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Ok(value) = serde_json::from_str::<Value>(&line)
                    && send.send(value).is_err()
                {
                    break;
                }
            }
        });
        Client {
            child,
            stdin,
            lines,
            next: 1,
        }
    }

    /// The answer of one call: `Ok(result)` or `Err(error)`; `None` when none came in time.
    pub fn try_rpc(
        &mut self,
        method: &str,
        params: Value,
        limit: Duration,
    ) -> Option<Result<Value, Value>> {
        let id = format!("t{}", self.next);
        self.next += 1;
        let frame =
            json!({"jsonrpc": "2.0", "protocol": 1, "id": id, "method": method, "params": params});
        let stdin = self.stdin.as_mut()?;
        writeln!(stdin, "{frame}").ok()?;
        stdin.flush().ok()?;
        let deadline = Instant::now() + limit;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let message = self.lines.recv_timeout(left).ok()?;
            if message["id"] != json!(id) {
                continue;
            }
            return Some(match message.get("error") {
                Some(error) => Err(error.clone()),
                None => Ok(message["result"].clone()),
            });
        }
    }

    pub fn rpc(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        self.try_rpc(method, params, Duration::from_secs(40))
            .unwrap_or_else(|| panic!("no answer to {method}"))
    }

    pub fn ok(&mut self, method: &str, params: Value) -> Value {
        match self.rpc(method, params.clone()) {
            Ok(result) => result,
            Err(error) => panic!("{method} {params} failed: {error}"),
        }
    }

    /// The error kind and message of a refused call.
    pub fn refused(&mut self, method: &str, params: Value) -> (String, String) {
        match self.rpc(method, params) {
            Ok(result) => panic!("{method} succeeded: {result}"),
            Err(error) => (
                error["data"]["kind"].as_str().unwrap_or("").to_owned(),
                error["message"].as_str().unwrap_or("").to_owned(),
            ),
        }
    }

    /// The whole error of a refused call.
    pub fn error(&mut self, method: &str, params: Value) -> Value {
        match self.rpc(method, params) {
            Ok(result) => panic!("{method} succeeded: {result}"),
            Err(error) => error,
        }
    }

    /// `journal.status.otlp`: `{ port, received, rejected }`, or null while no receiver listens.
    pub fn otlp(&mut self) -> Value {
        self.ok("journal.status", json!({}))["otlp"].clone()
    }

    /// The session as `session.show` returns it.
    pub fn show(&mut self, session: i64) -> Value {
        self.ok("session.show", json!({"session": session}))
    }

    /// `Process.state` of a driven session.
    pub fn process_state(&mut self, session: i64) -> String {
        let shown = self.show(session);
        shown["session"]["process"]["state"]
            .as_str()
            .unwrap_or("")
            .to_owned()
    }

    /// Waits until `Process.state` is `state`.
    pub fn wait_state(&mut self, session: i64, state: &str, limit: Duration) -> Value {
        let started = Instant::now();
        loop {
            let shown = self.show(session);
            let last = shown["session"]["process"]["state"]
                .as_str()
                .unwrap_or("")
                .to_owned();
            if last == state {
                return shown;
            }
            assert!(
                started.elapsed() < limit,
                "session {session} stayed {last}, not {state}: {}",
                shown["session"]["process"]
            );
            thread::sleep(Duration::from_millis(30));
        }
    }

    /// Waits until the state of a session, driven or not, is `state`.
    pub fn wait_for_state(&mut self, session: i64, state: &str, limit: Duration) {
        wait_for(limit, state, || {
            (self.show(session)["session"]["state"] == state).then_some(())
        });
    }

    /// Every event of a workspace through `journal.since`, each once, as it is now: one that changed
    /// while the pages were read comes again with a newer `seq`, and replaces the first.
    pub fn events(&mut self, workspace: &str) -> Vec<Value> {
        let mut events: Vec<Value> = Vec::new();
        let mut after = 0;
        loop {
            let page = self.ok(
                "journal.since",
                json!({"workspace": workspace, "after": after, "limit": 1000}),
            );
            let batch = page["events"].as_array().cloned().unwrap_or_default();
            let last = page["last"].as_i64().unwrap_or(after);
            let done = batch.is_empty() || last == after;
            for event in batch {
                events.retain(|earlier| earlier["id"] != event["id"]);
                events.push(event);
            }
            if done {
                return events;
            }
            after = last;
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.stdin.take();
        let deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < deadline {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// POSTs `body` as JSON to `http://127.0.0.1:<port><path>` with a bearer token, the way an agent's
/// OpenTelemetry exporter does, and returns the status of the answer.
pub fn post_json(port: u16, path: &str, token: &str, body: &Value) -> u16 {
    let mut stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let body = body.to_string();
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body.as_bytes()).unwrap();
    // Read up to the status line: the server may reset the connection after it answered.
    let mut answer = Vec::new();
    while !answer.windows(2).any(|w| w == b"\r\n") {
        let mut chunk = [0u8; 512];
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => answer.extend_from_slice(&chunk[..n]),
        }
    }
    String::from_utf8_lossy(&answer)
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
        .unwrap_or(0)
}

pub fn start_params(workspace: &str, tool: &str, change: &str) -> Value {
    json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go on", "change": change})
}

pub type Answer = Result<Value, Value>;

/// Sends one request on a connection of its own; its answer and the time it took.
pub fn aside(rig: &Rig, method: &'static str, params: Value) -> JoinHandle<(Answer, Duration)> {
    let mut client = rig.client();
    thread::spawn(move || {
        let asked = Instant::now();
        let answer = client.rpc(method, params);
        (answer, asked.elapsed())
    })
}

pub fn timed(client: &mut Client, method: &str, params: Value) -> (Value, Duration) {
    let asked = Instant::now();
    let answer = client.ok(method, params);
    (answer, asked.elapsed())
}

/// The session of `tool` that starts now.
pub fn starting(client: &mut Client, workspace: &str, tool: &str) -> i64 {
    wait_for(Duration::from_secs(5), "the session that starts", || {
        let list = client.ok("session.list", json!({"workspace": workspace}));
        list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["tool"] == tool && s["process"]["state"] == "starting")
            .and_then(|s| s["id"].as_i64())
    })
}

pub fn code(error: &Value) -> &str {
    error["data"]["coded"]["code"].as_str().unwrap_or("")
}
