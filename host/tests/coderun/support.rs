//! A host root, a git workspace, stand-in launchers and a `lemonade-host client` for one Run test.
//! Every host runs with `LEMON_EXTERNAL_PROVIDERS=off`, a temporary HOME and CODEX_HOME, an empty
//! git configuration, and the stand-ins of docs/extension.md section 7.9 in
//! `LEMON_AGENT_BIN_DIR`. A launcher plays `<tool>-<folder>.json` when its working folder is
//! called `<folder>` (`a`, `b`, `merge`), else `<tool>.json`.
#![allow(dead_code)]

#[path = "../support/standins.rs"]
pub mod standins;

use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub const BIN: &str = env!("CARGO_BIN_EXE_lemonade-host");

/// How long a Run of stand-ins may take to reach a state: the quiet rule alone is 10 s.
pub const RUN_LIMIT: Duration = Duration::from_secs(90);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap())
        .unwrap()
}

fn write_launcher(bin: &Path, base: &Path, name: &str, tool: &str, log: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let base = base.display();
        let launcher = format!(
            "#!/bin/sh\nd=$(basename \"$PWD\")\ns='{base}/{name}.json'\nif [ -f '{base}/{name}-'\"$d\"'.json' ]; then s='{base}/{name}-'\"$d\"'.json'; fi\nLEMON_STANDIN_SCRIPT=\"$s\" LEMON_STANDIN_LOG='{}' exec '{BIN}' stand-in-agent --tool {tool} \"$@\"\n",
            log.display()
        );
        let path = bin.join(name);
        fs::write(&path, launcher).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    {
        let base = base.display();
        let launcher = format!(
            "@echo off\r\nfor %%I in (.) do set \"LEMON_DIR=%%~nxI\"\r\nset \"LEMON_STANDIN_SCRIPT={base}\\{name}.json\"\r\nif exist \"{base}\\{name}-%LEMON_DIR%.json\" set \"LEMON_STANDIN_SCRIPT={base}\\{name}-%LEMON_DIR%.json\"\r\nset \"LEMON_STANDIN_LOG={}\"\r\n\"{BIN}\" stand-in-agent --tool {tool} %*\r\n",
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

/// Makes a fixture file look like one that was there long before the Run.
pub fn old(path: &Path) {
    let hour_ago = SystemTime::now() - Duration::from_secs(3600);
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(hour_ago)
        .unwrap();
}

/// A stand-in scenario: the task arrives, the agent waits `sleep` ms, writes each file and ends
/// its turn. Later messages get short turns (the stand-in's default).
pub fn writes(sleep: u64, files: &[(&str, &str)]) -> Value {
    let mut steps = vec![json!({"expect": "user"})];
    if sleep > 0 {
        steps.push(json!({"sleep": sleep}));
    }
    for (path, text) in files {
        steps.push(json!({"write": {"path": path, "text": text}}));
    }
    steps.push(json!({"result": "Done with the task."}));
    Value::Array(steps)
}

/// The end of a turn of Claude Code that lets its program go on: a `result` step waits for a message.
pub fn turn_is_over() -> Value {
    json!({"emit": {
        "type": "result", "subtype": "success", "is_error": false, "num_turns": 1,
        "result": "Done so far.", "session_id": "{{session}}"
    }})
}

/// A Claude Code that writes `files` and begins a turn by itself `after` ms after the first one, as it does
/// when a command that it left in the background is over. `turn` is what it does then.
pub fn goes_on_by_itself(files: &[(&str, &str)], after: u64, turn: &[Value]) -> Value {
    let line = |line: Value| json!({ "emit": line });
    let write = |(path, text): &(&str, &str)| json!({"write": {"path": path, "text": text}});
    let mut steps = vec![json!({"expect": "user"})];
    steps.extend(files.iter().map(write));
    steps.extend([
        turn_is_over(),
        json!({ "sleep": after }),
        line(json!({
            "type": "system", "subtype": "task_notification", "session_id": "{{session}}",
            "task_id": "b1", "tool_use_id": "toolu_checks", "status": "completed",
            "output_file": "/tmp/b1.output", "summary": "The checks are over"
        })),
        line(json!({
            "type": "system", "subtype": "init", "session_id": "{{session}}",
            "model": "claude-haiku-5-5",
            "mcp_servers": [{"name": "lemonade", "status": "connected"}]
        })),
    ]);
    steps.extend(turn.iter().cloned());
    steps.push(json!({"expect": "user"}));
    Value::Array(steps)
}

/// The checkout that `folder` lies in, when it lies in one: a Run would be made in that one.
fn checkout_above(folder: &Path) -> Option<&Path> {
    folder.ancestors().find(|above| {
        let git = above.join(".git");
        // The one of a worktree is a file. An empty folder of that name is no repository.
        git.is_file() || git.join("HEAD").is_file()
    })
}

pub struct Rig {
    pub dir: tempfile::TempDir,
    pub base: PathBuf,
    pub root: PathBuf,
    pub home: PathBuf,
    pub repo: PathBuf,
    pub bin: PathBuf,
    pub log: PathBuf,
    pub gitconfig: PathBuf,
    /// More environment for the host and its clients (`slow.rs` puts its git on PATH).
    pub more_env: Vec<(&'static str, String)>,
    host: Option<Child>,
}

impl Rig {
    /// A rig whose repository has one commit (`README.md` and `src/lib.txt`).
    pub fn new() -> Rig {
        // Outside this repository: a folder inside a git checkout would resolve to that checkout.
        let dir = tempfile::Builder::new()
            .prefix("lemon-coderun-")
            .tempdir()
            .unwrap();
        if let Some(checkout) = checkout_above(dir.path()) {
            panic!(
                "the temporary folder {} lies in the checkout {}: set TMP (TMPDIR) to a folder outside",
                dir.path().display(),
                checkout.display()
            );
        }
        let base = plain(fs::canonicalize(dir.path()).unwrap());
        let home = base.join("home");
        // On Windows LEMON data must lie inside the profile folder, which is `home` here.
        #[cfg(windows)]
        let root = home.join("root");
        #[cfg(not(windows))]
        let root = base.join("root");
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
        let gitconfig = base.join("gitconfig");
        fs::write(&gitconfig, "").unwrap();
        let log = base.join("standin.log");
        for (name, tool) in [("claude", "claude-code"), ("codex", "codex")] {
            write_launcher(&bin, &base, name, tool, &log);
            fs::write(base.join(format!("{name}.json")), "[]").unwrap();
        }
        let rig = Rig {
            dir,
            base,
            root,
            home,
            repo,
            bin,
            log,
            gitconfig,
            more_env: Vec::new(),
            host: None,
        };
        rig.git(&["init", "-q", "-b", "main"]);
        rig.file("README.md", "synthetic\n");
        rig.file(
            "src/lib.txt",
            "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n",
        );
        rig.commit("first");
        rig
    }

    /// Runs git in the repository with the rig's empty configuration; its stdout. It runs again when it
    /// ended before it began, because the host's git just removed a worktree or replaced `.git/config`.
    pub fn git(&self, args: &[&str]) -> String {
        let run = || {
            Command::new("git")
                .args([
                    "-c",
                    "user.name=Person",
                    "-c",
                    "user.email=person@localhost",
                ])
                .args(args)
                .current_dir(&self.repo)
                .env("GIT_CONFIG_GLOBAL", &self.gitconfig)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env_remove("GIT_DIR")
                .env_remove("GIT_INDEX_FILE")
                .env_remove("GIT_WORK_TREE")
                .output()
                .unwrap()
        };
        let mut out = run();
        for _ in 0..20 {
            let said = String::from_utf8_lossy(&out.stderr);
            let has_met = said.contains("while reading the configuration files")
                || (said.contains("fatal: Invalid path '") && said.contains("/worktrees/"));
            if out.status.success() || !has_met {
                break;
            }
            thread::sleep(Duration::from_millis(20));
            out = run();
        }
        assert!(
            out.status.success(),
            "git {args:?} failed with {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    /// Writes a file of the repository (an old file, as the person's).
    pub fn file(&self, path: &str, text: &str) {
        let target = self.repo.join(path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, text).unwrap();
        old(&target);
    }

    pub fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.repo.join(path)).ok()
    }

    pub fn commit(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", message]);
    }

    /// Writes the scenario of `claude` or `codex`, for every folder or only for `folder`.
    pub fn scenario(&self, name: &str, folder: Option<&str>, scenario: Value) {
        let file = match folder {
            Some(folder) => format!("{name}-{folder}.json"),
            None => format!("{name}.json"),
        };
        fs::write(self.base.join(file), scenario.to_string()).unwrap();
    }

    pub fn env(&self) -> Vec<(&'static str, String)> {
        let mut env = vec![
            ("HOME", self.home.display().to_string()),
            ("USERPROFILE", self.home.display().to_string()),
            ("CODEX_HOME", self.home.join(".codex").display().to_string()),
            (
                "CLAUDE_CONFIG_DIR",
                self.home.join(".claude").display().to_string(),
            ),
            ("LEMON_EXTERNAL_PROVIDERS", "off".to_owned()),
            ("LEMON_STANDIN_LOG", self.log.display().to_string()),
            ("LEMON_AGENT_BIN_DIR", self.bin.display().to_string()),
            ("GIT_CONFIG_GLOBAL", self.gitconfig.display().to_string()),
            ("GIT_CONFIG_NOSYSTEM", "1".to_owned()),
        ];
        env.extend(self.more_env.iter().cloned());
        env
    }

    /// Starts `lemonade-host serve` and returns a client once it answers `hello`.
    pub fn serve(&mut self) -> Client {
        let mut command = Command::new(BIN);
        command
            .args(["serve", "--root"])
            .arg(&self.root)
            .env_remove("LEMON_AGENT_BIN_DIR")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(
                fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(self.base.join("host.err"))
                    .map_or_else(|_| Stdio::null(), Stdio::from),
            );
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
                fs::read_to_string(self.base.join("host.err")).unwrap_or_default()
            );
            thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn client(&self) -> Client {
        Client::start(&self.root, &self.env())
    }

    /// Kills the host at once, as a crash does.
    pub fn kill_host(&mut self) {
        if let Some(mut host) = self.host.take() {
            let _ = host.kill();
            let _ = host.wait();
        }
    }

    /// Stops the host the way the app does.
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

    /// Opens the workspace of `repo` and returns its ID.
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

    /// The lines of the stand-in log.
    pub fn log_lines(&self) -> Vec<Value> {
        fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    /// The pids of stand-in processes that ran a protocol (not a login check), in start order.
    pub fn agent_pids(&self) -> Vec<u32> {
        let mut pids: Vec<u32> = Vec::new();
        for line in self.log_lines() {
            if line["kind"] != "argv" {
                continue;
            }
            let argv = line["data"].as_array().cloned().unwrap_or_default();
            if !argv.iter().any(|a| a == "-p" || a == "app-server") {
                continue;
            }
            if let Some(pid) = line["pid"].as_u64().and_then(|p| u32::try_from(p).ok())
                && !pids.contains(&pid)
            {
                pids.push(pid);
            }
        }
        pids
    }

    /// The worktrees git knows of the repository.
    pub fn worktrees(&self) -> Vec<String> {
        self.git(&["worktree", "list", "--porcelain"])
            .lines()
            .filter_map(|l| l.strip_prefix("worktree "))
            .map(str::to_owned)
            .collect()
    }

    /// The `lemonade/*` branches of the repository.
    pub fn run_branches(&self) -> Vec<String> {
        self.git(&[
            "branch",
            "--list",
            "lemonade/*",
            "--format=%(refname:short)",
        ])
        .lines()
        .map(str::to_owned)
        .collect()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        if std::thread::panicking() {
            let err = fs::read_to_string(self.base.join("host.err")).unwrap_or_default();
            eprintln!("host stderr of the failed test:\n{err}");
            for (at, line) in self.log_lines().iter().enumerate().take(400) {
                let data: String = line["data"].to_string().chars().take(200).collect();
                eprintln!(
                    "stand-in log {at}: pid {} {} {data}",
                    line["pid"], line["kind"]
                );
            }
        }
        self.stop_host();
        // A stand-in left by a failed test goes too: only the processes this test started.
        standins::end(&self.log_lines());
        // Windows removes a folder only after every process that had a file of it open has
        // ended, and releases the files a moment after that: remove the folder here instead of
        // leaving it to TempDir, which ignores a failure.
        for _ in 0..30 {
            match fs::remove_dir_all(self.dir.path()) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    thread::sleep(Duration::from_millis(100));
                }
                _ => return,
            }
        }
        eprintln!("could not remove {}", self.dir.path().display());
    }
}

/// Whether a process with this pid still runs.
pub fn alive(pid: u32) -> bool {
    #[cfg(target_os = "macos")]
    {
        standins::told(pid).is_some_and(|(_, _, runs)| runs)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let Ok(pid) = i32::try_from(pid) else {
            return false;
        };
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

/// Calls `f` until it returns `Some`, or panics after `limit`.
pub fn wait_for<T>(limit: Duration, what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let started = Instant::now();
    loop {
        if let Some(value) = f() {
            return value;
        }
        assert!(started.elapsed() < limit, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(100));
    }
}

/// `lemonade-host client --root`: one JSON request per line.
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
        self.try_rpc(method, params, Duration::from_secs(60))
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

    /// Starts a Run and returns it.
    pub fn start_run(
        &mut self,
        workspace: &str,
        agents: Value,
        verify: &str,
        command: &str,
    ) -> Value {
        self.ok(
            "coderun.start",
            json!({
                "workspace": workspace,
                "task": "Add the files the test asks for.",
                "agents": agents,
                "verify": verify,
                "command": command,
            }),
        )
    }

    pub fn show(&mut self, run: &str) -> Value {
        self.ok("coderun.show", json!({"run": run}))
    }

    /// Waits until the Run satisfies `done`; panics with the Run after `limit`.
    pub fn wait_run(&mut self, run: &str, what: &str, done: impl Fn(&Value) -> bool) -> Value {
        let started = Instant::now();
        loop {
            let shown = self.show(run);
            if done(&shown) {
                return shown;
            }
            assert!(
                started.elapsed() < RUN_LIMIT,
                "the Run did not reach {what}: {shown:#}"
            );
            thread::sleep(Duration::from_millis(150));
        }
    }

    /// Waits until the Run's state is `state`.
    pub fn wait_state(&mut self, run: &str, state: &str) -> Value {
        self.wait_run(run, state, |r| r["state"] == state)
    }

    /// Every event of a Run.
    pub fn run_events(&mut self, run: &str) -> Vec<Value> {
        let mut events = Vec::new();
        let mut after = 0;
        loop {
            let page = self.ok(
                "coderun.events",
                json!({"run": run, "after": after, "limit": 1000}),
            );
            let batch = page["events"].as_array().cloned().unwrap_or_default();
            if let Some(last) = batch.last() {
                after = last["seq"].as_i64().unwrap();
            }
            let more = page["more"].as_bool().unwrap_or(false);
            events.extend(batch);
            if !more {
                return events;
            }
        }
    }

    /// The events of a Run of one kind.
    pub fn kind(&mut self, run: &str, kind: &str) -> Vec<Value> {
        self.run_events(run)
            .into_iter()
            .filter(|e| e["kind"] == kind)
            .collect()
    }

    /// The journal's `seq` now.
    pub fn seq(&mut self) -> i64 {
        self.ok("journal.wait", json!({"after": 0, "timeoutMs": 0}))["seq"]
            .as_i64()
            .unwrap()
    }

    /// Previews the whole Run and approves it with `command`.
    pub fn approve(
        &mut self,
        run: &str,
        files: Option<Value>,
        command: &str,
    ) -> Result<Value, Value> {
        let mut preview = json!({"run": run});
        if let Some(files) = &files {
            preview["files"] = files.clone();
        }
        let shown = self.ok("coderun.preview", preview);
        let mut params = json!({"run": run, "digest": shown["digest"], "command": command});
        if let Some(files) = files {
            params["files"] = files;
        }
        self.rpc("coderun.approve", params)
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

/// The two agents most tests use: Claude Code in worktree a, Codex in worktree b.
pub fn two_agents() -> Value {
    json!([{"tool": "claude-code"}, {"tool": "codex"}])
}

/// Whether a Run is blocked with `block`.
pub fn blocked(run: &Value, block: &str) -> bool {
    run["state"] == "blocked" && run["block"] == block
}

/// When a file was last written, in Unix milliseconds.
pub fn mtime_ms(path: &Path) -> i64 {
    let modified = fs::metadata(path).unwrap().modified().unwrap();
    i64::try_from(modified.duration_since(UNIX_EPOCH).unwrap().as_millis()).unwrap()
}

/// Takes the file from every reader, as long as what it returns lives: by its mode, and on Windows as
/// a program does that has it open and shares it with nobody.
#[must_use]
pub fn unreadable(file: &Path) -> Option<fs::File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(file, fs::Permissions::from_mode(0o000)).unwrap();
        None
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let mut open = fs::OpenOptions::new();
        Some(open.read(true).share_mode(0).open(file).unwrap())
    }
}
