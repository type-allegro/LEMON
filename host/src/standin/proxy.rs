//! `app-server proxy` of the stand-in Codex (docs/extension.md sections 7.9 and 11.6). Like
//! `codex app-server proxy`, it relays the bytes of stdin to the daemon's control socket
//! `$CODEX_HOME/app-server-control/app-server-control.sock` and the socket's bytes to stdout,
//! unchanged, until either side closes. The host on Windows reaches the daemon through it.
//!
//! The daemon is a test's stand-in. On Unix it listens on that socket. Rust has no Unix sockets
//! on Windows, so there a stand-in daemon listens on loopback TCP and its address is the content
//! of a regular file at the socket's place: this stand-in connects to that address.
use super::write_log;
use serde_json::json;
use std::{
    fs,
    io::{self, Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
};

/// The daemon's control socket, found as Codex finds it: under `CODEX_HOME`, else `~/.codex`.
fn socket() -> PathBuf {
    let var = |name: &str| {
        std::env::var_os(name)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let codex_home = var("CODEX_HOME").unwrap_or_else(|| {
        var("HOME")
            .or_else(|| var("USERPROFILE"))
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".codex")
    });
    codex_home
        .join("app-server-control")
        .join("app-server-control.sock")
}

type Halves = (Box<dyn Read + Send>, Box<dyn Write + Send>);

/// Connects to the stand-in daemon at `socket`: a regular file there names its loopback TCP
/// address; on Unix anything else is the Unix socket itself.
fn connect(socket: &Path) -> io::Result<Halves> {
    if fs::metadata(socket)?.is_file() {
        let text = fs::read_to_string(socket)?;
        let address = text.trim();
        if !address.starts_with("127.0.0.1:") {
            return Err(io::Error::other("the file names no loopback address"));
        }
        let stream = TcpStream::connect(address)?;
        return Ok((Box::new(stream.try_clone()?), Box::new(stream)));
    }
    #[cfg(unix)]
    {
        let stream = std::os::unix::net::UnixStream::connect(socket)?;
        Ok((Box::new(stream.try_clone()?), Box::new(stream)))
    }
    #[cfg(not(unix))]
    Err(io::Error::other("no stand-in daemon"))
}

/// Copies `from` to `to` as the bytes arrive, until `from` ends or either side fails.
fn pump(from: &mut dyn Read, to: &mut dyn Write) {
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        match from.read(&mut buffer) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                if to
                    .write_all(&buffer[..n])
                    .and_then(|()| to.flush())
                    .is_err()
                {
                    return;
                }
            }
        }
    }
}

/// Relays until stdin ends (the host closed its end) or the daemon closes the connection; the
/// process exit then closes the other side. Exits 1 when there is no daemon to connect to.
pub fn run(log: Option<&Path>) -> i32 {
    let socket = socket();
    let (mut reader, mut writer) = match connect(&socket) {
        Ok(halves) => halves,
        Err(error) => {
            eprintln!("stand-in codex: no daemon at {}: {error}", socket.display());
            write_log(log, "codex", "exit", &json!(1));
            return 1;
        }
    };
    let (ended, done) = mpsc::channel::<()>();
    let stdin_ended = ended.clone();
    thread::spawn(move || {
        pump(&mut io::stdin().lock(), &mut writer);
        let _ = stdin_ended.send(());
    });
    thread::spawn(move || {
        pump(&mut reader, &mut io::stdout().lock());
        let _ = ended.send(());
    });
    let _ = done.recv();
    write_log(log, "codex", "exit", &json!(0));
    0
}
