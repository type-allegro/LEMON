//! `lemon-host start` on Windows (docs/extension.md section 2.3): it starts `serve` with no handle
//! of its caller and ends at once, and the host it started answers within the bound the extension
//! and the desktop app give a start. Its own binary, so that no other test competes for the
//! processor while it measures. The host runs with `LEMON_EXTERNAL_PROVIDERS=off` and its HOME,
//! profile, temporary and configuration folders in a temporary folder.
#![cfg(windows)]

use std::{
    io::{BufRead, BufReader, Read as _, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
        TerminateProcess, WaitForSingleObject,
    },
};

const BIN: &str = env!("CARGO_BIN_EXE_lemon-host");
/// What `extension/src/serve.ts` and `desktop/host.cts` give a start: the starter's end, and then
/// the host's first answer.
const START_TIMEOUT: Duration = Duration::from_secs(10);

/// A path without the `\\?\` prefix of `canonicalize`, as a person would type it.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_string_lossy().strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path,
    }
}

/// The folders of one host, all in one temporary folder.
struct Place {
    _dir: tempfile::TempDir,
    base: PathBuf,
    home: PathBuf,
    root: PathBuf,
}

impl Place {
    fn new() -> Place {
        let dir = tempfile::Builder::new()
            .prefix("lemon-start-")
            .tempdir()
            .unwrap();
        let base = plain(std::fs::canonicalize(dir.path()).unwrap());
        let home = base.join("home");
        // Inside the profile folder, as LEMON data must be on Windows; a space and a letter
        // outside ASCII reach `serve` through the command line as they are.
        let root = home.join("LEMON root Ö");
        for folder in [
            &root,
            &base.join("tmp"),
            &home.join(".codex"),
            &home.join("AppData").join("Roaming"),
            &home.join("AppData").join("Local"),
        ] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::write(base.join("gitconfig"), "").unwrap();
        Place {
            _dir: dir,
            base,
            home,
            root,
        }
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(BIN);
        command
            .args(args)
            .arg("--root")
            .arg(&self.root)
            .env("HOME", &self.home)
            .env("USERPROFILE", &self.home)
            .env("CODEX_HOME", self.home.join(".codex"))
            .env("CLAUDE_CONFIG_DIR", self.home.join(".claude"))
            .env("APPDATA", self.home.join("AppData").join("Roaming"))
            .env("LOCALAPPDATA", self.home.join("AppData").join("Local"))
            .env("TEMP", self.base.join("tmp"))
            .env("TMP", self.base.join("tmp"))
            .env("GIT_CONFIG_GLOBAL", self.base.join("gitconfig"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("LEMON_EXTERNAL_PROVIDERS", "off")
            .env_remove("LEMON_AGENT_BIN_DIR")
            .env_remove("LEMON_ROOT")
            .env_remove("LEMON_DATA_DIR");
        command
    }

    /// Whether a host answers `hello` on the root now.
    fn answers(&self) -> bool {
        let Ok(mut client) = self
            .command(&["client"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let hello =
            r#"{"jsonrpc":"2.0","protocol":1,"id":"start-test","method":"hello","params":{}}"#;
        let mut line = String::new();
        if let (Some(mut input), Some(output)) = (client.stdin.take(), client.stdout.take()) {
            let _ = writeln!(input, "{hello}");
            drop(input);
            let _ = BufReader::new(output).read_line(&mut line);
        }
        let _ = client.wait();
        line.contains(r#""id":"start-test""#) && line.contains(r#""result""#)
    }
}

/// The process `serve` runs in, ended when the test ends however it ends.
struct Started(HANDLE);

impl Started {
    fn open(pid: u32) -> Started {
        // SAFETY: plain call; a null handle is checked below.
        let handle = unsafe {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            )
        };
        assert!(!handle.is_null(), "no process {pid}");
        Started(handle)
    }

    /// Whether the process has ended within `limit`.
    fn ended_within(&self, limit: Duration) -> bool {
        let ms = u32::try_from(limit.as_millis()).unwrap();
        // SAFETY: the handle is open for the life of `self`.
        match unsafe { WaitForSingleObject(self.0, ms) } {
            WAIT_OBJECT_0 => true,
            WAIT_TIMEOUT => false,
            other => panic!("waiting for the host failed: {other}"),
        }
    }
}

impl Drop for Started {
    fn drop(&mut self) {
        // SAFETY: the handle is open and closed once here.
        unsafe {
            if WaitForSingleObject(self.0, 0) != WAIT_OBJECT_0 {
                TerminateProcess(self.0, 1);
                WaitForSingleObject(self.0, 5000);
            }
            CloseHandle(self.0);
        }
    }
}

/// What `start` wrote, read in a thread: its first line, then the end of its output. A process
/// that holds the write end of the pipe keeps the end from coming.
enum Read {
    Line(String),
    End,
}

fn reader(stdout: std::process::ChildStdout) -> mpsc::Receiver<Read> {
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut stdout = BufReader::new(stdout);
        let mut line = String::new();
        if stdout.read_line(&mut line).is_err() {
            return;
        }
        let _ = send.send(Read::Line(line));
        let mut rest = Vec::new();
        if stdout.read_to_end(&mut rest).is_ok() {
            let _ = send.send(Read::End);
        }
    });
    receive
}

#[test]
fn start_ends_at_once_and_its_host_holds_no_handle_of_the_caller_and_answers_in_time() {
    let place = Place::new();
    assert!(!place.answers(), "no host runs on a new root");
    let began = Instant::now();
    // The caller's pipe is inheritable in `start`, as Node's pipes are in a host started from
    // VS Code. Its sentences go to a file, which a host may hold without keeping anyone waiting.
    let said = place.base.join("start.err");
    let mut child = place
        .command(&["start"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(std::fs::File::create(&said).unwrap())
        .spawn()
        .unwrap();
    let output = reader(child.stdout.take().unwrap());
    let Ok(Read::Line(line)) = output.recv_timeout(START_TIMEOUT) else {
        panic!(
            "start printed nothing within {START_TIMEOUT:?}: {}",
            std::fs::read_to_string(&said).unwrap_or_default()
        )
    };
    let pid: u32 = line.trim().parse().expect("start prints the process ID");
    let host = Started::open(pid);
    let ended = matches!(output.recv_timeout(START_TIMEOUT), Ok(Read::End));
    assert!(
        ended,
        "the output of start did not end within {START_TIMEOUT:?}: the host holds the pipe"
    );
    let status = child.wait().unwrap();
    let took = began.elapsed();
    assert!(status.success(), "start: {status}");
    // The pipe ended while `serve` runs: it holds no handle of the pipe.
    assert!(
        !host.ended_within(Duration::ZERO),
        "serve ended right after it started"
    );
    let deadline = Instant::now() + START_TIMEOUT;
    while !place.answers() {
        assert!(
            Instant::now() < deadline,
            "the host did not answer within {START_TIMEOUT:?}"
        );
        assert!(
            !host.ended_within(Duration::from_millis(100)),
            "serve ended"
        );
    }
    eprintln!(
        "start ended after {took:?}; the host answered after {:?}",
        began.elapsed()
    );
    let stop = place
        .command(&["stop"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(stop.success(), "stop: {stop}");
    assert!(
        host.ended_within(START_TIMEOUT),
        "the host did not end after stop"
    );
}
