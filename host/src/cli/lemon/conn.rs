//! The connection of the `lemonade` command to a host: local IPC for this computer's host, a
//! `lemonade-host client` child for a paired one. It starts `serve` when no local host runs.
use super::Fail;
use lemonade_host::{
    mcp::{live, plans},
    transport,
    wire::LinkError,
};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    fs::File,
    io::{BufRead, BufReader, Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

const NO_HOST: &str = "No LEMON host could be started.";
const NO_ANSWER: &str = "The LEMON host did not answer.";
const HOST_GONE: &str = "The LEMON host went away.";
/// What a paired host answers, without doing anything, to a call over its rate limit
/// (docs/remote.md). The call is made again a moment later.
const TOO_MANY: &str = "Too many requests on this connection.";
const BUSY_WITHIN: Duration = Duration::from_secs(30);
const START_WITHIN: Duration = Duration::from_secs(20);
/// How long a call to a paired host waits for its turn while another process of this computer, such
/// as a LEMON window that waits for the same host, holds the port the host dials.
const TURN_WITHIN: Duration = Duration::from_secs(20);
/// How long a host that another process is starting may still take after our own `serve` ended.
const GONE_WITHIN: Duration = Duration::from_secs(3);

/// The argument that makes the binary named `lemonade` act as `lemonade-host` (set by the `lemonade`
/// command when it starts `serve` or `client`).
pub const AS_HOST: &str = "--as-host";

pub struct Link {
    root: PathBuf,
    host: Option<String>,
    runtime: tokio::runtime::Runtime,
    child: Option<Peer>,
    /// Whether this link may still start a host: only before its first answered call, and once, and
    /// never for the app, whose host runs with its window (docs/desktop.md section 3.2).
    /// A local host that answered and then went away is not replaced: the call fails with exit 5,
    /// so `events --follow` ends when its host goes away instead of running on with a host of its
    /// own.
    may_start: bool,
    next: u64,
}

struct Peer {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Link {
    pub fn new(root: PathBuf, host: Option<String>) -> Result<Link, Fail> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Fail::new("LEMON could not start.", 1))?;
        Ok(Link {
            may_start: !live::of_the_app(&root),
            root,
            host,
            runtime,
            child: None,
            next: 0,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether the host is a paired one (`--host`).
    pub fn is_remote(&self) -> bool {
        self.host.is_some()
    }

    /// The `result` of a request, or the host's sentence.
    pub fn call(&mut self, method: &str, params: &Value) -> Result<Value, Fail> {
        let begun = Instant::now();
        loop {
            match self.call_once(method, params) {
                Err(fail) if fail.sentence == TOO_MANY && begun.elapsed() < BUSY_WITHIN => {
                    sleep(Duration::from_millis(100));
                }
                other => return other,
            }
        }
    }

    fn call_once(&mut self, method: &str, params: &Value) -> Result<Value, Fail> {
        self.next += 1;
        let line = json!({"jsonrpc": "2.0", "protocol": 1, "id": format!("lemonade-{}", self.next),
                          "method": method, "params": params})
        .to_string();
        let reply = match self.exchange(&line) {
            Err(Fail { code: 5, .. }) if self.may_start => {
                self.start_host()?;
                self.exchange(&line)?
            }
            // The host may have gone in the middle of the call (a `journal.wait` of a follower):
            // the connection then drops, and only asking again tells that from a dropped call.
            Err(fail) if !self.may_start && self.host.is_none() => {
                return Err(if fail.code == 5 || self.host_gone() {
                    Fail::new(HOST_GONE, 5)
                } else {
                    fail
                });
            }
            other => other?,
        };
        self.may_start = false;
        let mut reply: Value = serde_json::from_str(&reply).map_err(|_| Fail::new(NO_ANSWER, 1))?;
        if let Some(error) = reply.get("error") {
            let sentence = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or(NO_ANSWER);
            // What the caller gave in `--detail` was wrong: a mistake in the arguments.
            let coded = &error["data"]["coded"]["code"];
            let argument = coded
                .as_str()
                .is_some_and(|code| code.starts_with("journal.refused.detail"));
            return Err(Fail::new(sentence, if argument { 2 } else { 1 }));
        }
        reply
            .get_mut("result")
            .map(Value::take)
            .ok_or_else(|| Fail::new(NO_ANSWER, 1))
    }

    /// Whether no local host runs for the root any more.
    fn host_gone(&mut self) -> bool {
        let hello = json!({"jsonrpc": "2.0", "protocol": 1, "id": "lemonade-gone",
                           "method": "hello", "params": {}})
        .to_string();
        matches!(self.exchange(&hello), Err(Fail { code: 5, .. }))
    }

    fn exchange(&mut self, line: &str) -> Result<String, Fail> {
        if self.host.is_none() {
            let root = self.root.clone();
            let replies = self
                .runtime
                .block_on(transport::local_call(&root, &[line]))
                .map_err(|error| match LinkError::of(&error) {
                    Some(LinkError::NoHost) => Fail::new(NO_HOST, 5),
                    Some(LinkError::Barred) => Fail::new(plans::BARRED, 1),
                    _ => Fail::new(NO_ANSWER, 1),
                })?;
            return replies
                .into_iter()
                .next()
                .ok_or_else(|| Fail::new(NO_ANSWER, 1));
        }
        let begun = Instant::now();
        let taken = LinkError::Taken.to_string();
        loop {
            let reply = self.ask_child(line);
            // A child without the port sent nothing, so asking again never does a thing twice.
            if !matches!(&reply, Err(fail) if fail.sentence == taken) {
                return reply;
            }
            if begun.elapsed() > TURN_WITHIN {
                let host = self.host.as_deref().unwrap_or_default();
                return Err(Fail::new(
                    format!(
                        "Another LEMON window or command on this computer is waiting for {host}. \
                         Try again when it is connected."
                    ),
                    1,
                ));
            }
            sleep(Duration::from_millis(300));
        }
    }

    /// One exchange with the client child, started when none runs: the reply, or why the child
    /// ended without one.
    fn ask_child(&mut self, line: &str) -> Result<String, Fail> {
        if self.child.is_none() {
            self.child = Some(self.spawn_client()?);
        }
        let peer = self.child.as_mut().expect("the client child is running");
        let sent = peer
            .input
            .write_all(line.as_bytes())
            .and_then(|()| peer.input.write_all(b"\n"))
            .and_then(|()| peer.input.flush());
        let mut reply = String::new();
        let read = match sent {
            Ok(()) => peer.output.read_line(&mut reply).unwrap_or(0),
            Err(_) => 0,
        };
        if read > 0 {
            return Ok(reply.trim_end().to_owned());
        }
        Err(self.child_failed())
    }

    /// The child ended before it answered: its exit code and its sentence say why.
    fn child_failed(&mut self) -> Fail {
        let Some(mut peer) = self.child.take() else {
            return Fail::new(NO_ANSWER, 1);
        };
        drop(peer.input);
        let code = peer.child.wait().ok().and_then(|status| status.code());
        let mut said = String::new();
        if let Some(mut stderr) = peer.child.stderr.take() {
            let _ = stderr.read_to_string(&mut said);
        }
        if code == Some(5) {
            return Fail::new(NO_HOST, 5);
        }
        let first = said.lines().next().unwrap_or("").trim();
        Fail::new(if first.is_empty() { NO_ANSWER } else { first }, 1)
    }

    fn spawn_client(&self) -> Result<Peer, Fail> {
        let mut command = host_command(&["client", "--root"]);
        command.arg(&self.root);
        if let Some(host) = &self.host {
            command.arg("--host").arg(host);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|_| Fail::new(NO_HOST, 5))?;
        let input = child.stdin.take().expect("piped");
        let output = BufReader::new(child.stdout.take().expect("piped"));
        Ok(Peer {
            child,
            input,
            output,
        })
    }

    /// Starts `serve` for the root, detached, and waits until it answers. It gives up when the
    /// child is gone for good (its folder is not usable) or after [`START_WITHIN`].
    fn start_host(&mut self) -> Result<(), Fail> {
        self.may_start = false;
        let mut command = host_command(&["serve", "--root"]);
        command
            .arg(&self.root)
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        // What a `serve` that ends says last is why. A file without a name, never a pipe: the host
        // outlives this command, and a line it writes to a pipe nobody reads would fail it.
        let mut said = tempfile::tempfile().ok();
        command.stderr(match said.as_ref().map(File::try_clone) {
            Some(Ok(file)) => Stdio::from(file),
            _ => Stdio::null(),
        });
        detach(&mut command);
        let mut serve = command
            .spawn()
            .map_err(|error| no_host(&self.root, &error.to_string()))?;
        let hello = json!({"jsonrpc": "2.0", "protocol": 1, "id": "lemonade-start",
                           "method": "hello", "params": {}})
        .to_string();
        let begun = Instant::now();
        let mut gone: Option<Instant> = None;
        loop {
            self.child = None;
            if self.exchange(&hello).is_ok() {
                return Ok(());
            }
            // Another `lemonade` may have won the race to start the host: the loser exits at once,
            // and the winner answers a moment later.
            if gone.is_none() && matches!(serve.try_wait(), Ok(Some(_))) {
                gone = Some(Instant::now());
            }
            if begun.elapsed() > START_WITHIN || gone.is_some_and(|at| at.elapsed() > GONE_WITHIN) {
                let reason = said.as_mut().filter(|_| gone.is_some()).map(last_line);
                return Err(no_host(&self.root, &reason.unwrap_or_default()));
            }
            sleep(Duration::from_millis(100));
        }
    }
}

/// Why no host runs for `root`, as the host said it; without a reason, the bare sentence.
fn no_host(root: &Path, reason: &str) -> Fail {
    let reason = reason.strip_prefix("LEMON host: ").unwrap_or(reason);
    let reason = reason.trim().trim_end_matches('.');
    if reason.is_empty() {
        return Fail::new(NO_HOST, 5);
    }
    let root = root.display();
    Fail::new(
        format!("No LEMON host could be started in {root}: {reason}."),
        5,
    )
}

/// The last line of what a process that ended wrote to `file`.
fn last_line(file: &mut File) -> String {
    let mut said = Vec::new();
    let _ = file.rewind().and_then(|()| file.read_to_end(&mut said));
    let said = String::from_utf8_lossy(&said);
    let line = said.lines().rev().find(|line| !line.trim().is_empty());
    line.unwrap_or_default().chars().take(400).collect()
}

/// This binary as `lemonade-host`: the name `lemonade` needs `--as-host` to act as the host.
fn host_command(args: &[&str]) -> Command {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("lemonade-host"));
    let mut command = Command::new(&exe);
    if super::invoked_as_lemon(exe.as_os_str()) {
        command.arg(AS_HOST);
    }
    command.args(args.iter().map(OsString::from));
    command
}

#[cfg(windows)]
fn detach(command: &mut Command) {
    use std::os::windows::{io::AsRawHandle, process::CommandExt};
    use windows_sys::Win32::Foundation::SetHandleInformation;
    // The standard handles of this process are inheritable pipes of whoever started it. A host
    // that inherited them would keep those pipes open for as long as it runs, and the caller of
    // `lemonade` would never see the end of its output.
    let handles = [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ];
    for handle in handles {
        if !handle.is_null() {
            // SAFETY: the handles are this process's own standard handles; HANDLE_FLAG_INHERIT is 1.
            unsafe { SetHandleInformation(handle.cast(), 1, 0) };
        }
    }
    command.creation_flags(crate::launch::DETACH);
}

#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}
