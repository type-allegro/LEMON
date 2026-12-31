//! `app-server proxy` of the stand-in Codex (docs/extension.md sections 7.9 and 11.6): the bytes
//! of stdin reach the stand-in daemon and the daemon's bytes reach stdout, unchanged, and the
//! proxy ends when either side closes. On every system the daemon here listens on loopback TCP and
//! names its address at the socket's place; on Unix the proxy also reaches a Unix socket. Synthetic
//! bytes only.
use super::BIN;
use serde_json::{Value, json};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    net::TcpListener,
    path::PathBuf,
    process::{Child, ChildStdout, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

/// Every byte value, then every byte value backwards: what the proxy relays is not text.
fn bytes() -> Vec<u8> {
    (0..=255u8).chain((0..=255u8).rev()).collect()
}

/// A temporary CODEX_HOME with the folder of the daemon's control socket.
struct Home {
    dir: tempfile::TempDir,
    codex_home: PathBuf,
    socket: PathBuf,
    log: PathBuf,
}

impl Home {
    fn new() -> Home {
        Home::at(
            tempfile::Builder::new()
                .prefix("lemon-proxy-")
                .tempdir()
                .unwrap(),
        )
    }

    /// One with a short path. That of a Unix socket has a limit, 104 bytes on a Mac, and the temporary
    /// folder of a Mac takes half of it.
    #[cfg(unix)]
    fn short() -> Home {
        let tmp = fs::canonicalize("/tmp").unwrap();
        Home::at(
            tempfile::Builder::new()
                .prefix("lemon-proxy-")
                .tempdir_in(tmp)
                .unwrap(),
        )
    }

    fn at(dir: tempfile::TempDir) -> Home {
        let codex_home = dir.path().join(".codex");
        let control = codex_home.join("app-server-control");
        fs::create_dir_all(&control).unwrap();
        Home {
            socket: control.join("app-server-control.sock"),
            log: dir.path().join("standin.jsonl"),
            codex_home,
            dir,
        }
    }

    /// A stand-in daemon on loopback TCP, its address at the socket's place.
    fn tcp_daemon(&self) -> TcpListener {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        fs::write(&self.socket, listener.local_addr().unwrap().to_string()).unwrap();
        listener
    }

    /// `lemonade-host stand-in-agent --tool codex app-server proxy`, as the host starts it.
    fn proxy(&self) -> Child {
        Command::new(BIN)
            .args(["stand-in-agent", "--tool", "codex", "app-server", "proxy"])
            .current_dir(self.dir.path())
            .env("CODEX_HOME", &self.codex_home)
            .env("HOME", self.dir.path())
            .env("USERPROFILE", self.dir.path())
            .env("LEMON_STANDIN_LOG", &self.log)
            .env_remove("LEMON_STANDIN_SCRIPT")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap()
    }

    fn log(&self) -> Vec<Value> {
        fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    /// The proxy logged its argv and then its exit code.
    fn logged(&self, code: i32) {
        let log = self.log();
        let kinds: Vec<(&str, &Value)> = log
            .iter()
            .map(|l| (l["kind"].as_str().unwrap_or(""), &l["data"]))
            .collect();
        assert_eq!(
            kinds,
            [
                ("argv", &json!(["app-server", "proxy"])),
                ("exit", &json!(code))
            ],
            "{log:?}"
        );
    }
}

/// What the proxy prints, chunk by chunk, read on a thread; `None` once stdout closed.
fn chunks(mut stdout: ChildStdout) -> Receiver<Option<Vec<u8>>> {
    let (send, chunks) = mpsc::channel();
    thread::spawn(move || {
        let mut buffer = vec![0u8; 4096];
        loop {
            match stdout.read(&mut buffer) {
                Ok(0) | Err(_) => {
                    let _ = send.send(None);
                    return;
                }
                Ok(n) => {
                    if send.send(Some(buffer[..n].to_vec())).is_err() {
                        return;
                    }
                }
            }
        }
    });
    chunks
}

/// The next `n` bytes the proxy prints.
fn printed(chunks: &Receiver<Option<Vec<u8>>>, n: usize) -> Vec<u8> {
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut out = Vec::new();
    while out.len() < n {
        let left = deadline.saturating_duration_since(Instant::now());
        match chunks.recv_timeout(left) {
            Ok(Some(chunk)) => out.extend(chunk),
            Ok(None) => panic!("stdout closed after {} of {n} bytes", out.len()),
            Err(_) => panic!("only {} of {n} bytes were printed", out.len()),
        }
    }
    out
}

/// Whether stdout closes within the time limit, with nothing more printed.
fn closes(chunks: &Receiver<Option<Vec<u8>>>) -> bool {
    matches!(chunks.recv_timeout(Duration::from_secs(10)), Ok(None))
}

fn exit_code(child: &mut Child) -> i32 {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return status.code().unwrap_or(-1);
        }
        assert!(Instant::now() < deadline, "the proxy did not end");
        thread::sleep(Duration::from_millis(20));
    }
}

/// Reads exactly `n` bytes from the daemon's side of the connection.
fn received(daemon: &mut impl Read, n: usize) -> Vec<u8> {
    let mut out = vec![0u8; n];
    daemon.read_exact(&mut out).unwrap();
    out
}

/// The daemon's side sees the connection end: no more bytes, and no wait for them.
fn ended(daemon: &mut impl Read) {
    let mut rest = Vec::new();
    match daemon.read_to_end(&mut rest) {
        Ok(_) => assert!(rest.is_empty(), "{} bytes more", rest.len()),
        Err(e) => assert!(
            !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut),
            "the connection stayed open: {e}"
        ),
    }
}

#[test]
fn the_stand_in_proxy_relays_bytes_both_ways_and_ends_with_its_stdin() {
    let home = Home::new();
    let listener = home.tcp_daemon();
    let mut proxy = home.proxy();
    let (mut daemon, _) = listener.accept().unwrap();
    daemon
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut stdin = proxy.stdin.take().unwrap();
    let out = chunks(proxy.stdout.take().unwrap());

    stdin.write_all(&bytes()).unwrap();
    stdin.flush().unwrap();
    assert_eq!(received(&mut daemon, 512), bytes());
    let mut back = bytes();
    back.reverse();
    daemon.write_all(&back).unwrap();
    assert_eq!(printed(&out, 512), back);

    // The host closes its end: the proxy ends, and so does its connection.
    drop(stdin);
    assert_eq!(exit_code(&mut proxy), 0);
    assert!(closes(&out));
    ended(&mut daemon);
    home.logged(0);
}

#[test]
fn the_stand_in_proxy_ends_when_the_daemon_closes() {
    let home = Home::new();
    let listener = home.tcp_daemon();
    let mut proxy = home.proxy();
    let (mut daemon, _) = listener.accept().unwrap();
    let _stdin = proxy.stdin.take().unwrap();
    let out = chunks(proxy.stdout.take().unwrap());
    daemon.write_all(b"\x81\x02{}").unwrap();
    assert_eq!(printed(&out, 4), b"\x81\x02{}");
    drop(daemon);
    assert!(closes(&out));
    assert_eq!(exit_code(&mut proxy), 0);
    home.logged(0);
}

#[test]
fn the_stand_in_proxy_without_a_daemon_ends_with_1() {
    let home = Home::new();
    let mut proxy = home.proxy();
    assert_eq!(exit_code(&mut proxy), 1);
    home.logged(1);
    // A file at the socket's place that names no loopback address is no daemon either.
    fs::write(&home.socket, "192.0.2.1:9").unwrap();
    fs::remove_file(&home.log).unwrap();
    let mut proxy = home.proxy();
    assert_eq!(exit_code(&mut proxy), 1);
    home.logged(1);
}

/// Rust has no such socket on Windows. There the daemon is reached as the test above does it.
#[cfg(unix)]
#[test]
fn the_stand_in_proxy_reaches_a_unix_socket() {
    use std::os::unix::net::UnixListener;
    let home = Home::short();
    let listener = UnixListener::bind(&home.socket).unwrap();
    let mut proxy = home.proxy();
    let (mut daemon, _) = listener.accept().unwrap();
    daemon
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut stdin = proxy.stdin.take().unwrap();
    let out = chunks(proxy.stdout.take().unwrap());
    stdin.write_all(&bytes()).unwrap();
    stdin.flush().unwrap();
    assert_eq!(received(&mut daemon, 512), bytes());
    daemon.write_all(&bytes()).unwrap();
    assert_eq!(printed(&out, 512), bytes());
    drop(stdin);
    assert_eq!(exit_code(&mut proxy), 0);
    ended(&mut daemon);
    home.logged(0);
}
