//! A host root with a journal, a checkout, sessions of the agents, a receiver on a free
//! loopback port and a small HTTP client.
#![allow(dead_code)]
use lemonade_host::{journal::Shared, otlp::Otlp, session::DrivenSession, usage};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

pub const T0: i64 = 1_800_000_000_000;

pub fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

pub struct Rig {
    pub dir: tempfile::TempDir,
    pub root: PathBuf,
    pub repo: PathBuf,
    pub shared: Arc<Shared>,
    pub workspace: String,
}

impl Rig {
    pub fn new() -> Rig {
        let dir = tempfile::Builder::new()
            .prefix("lemon-otlp-")
            .tempdir()
            .unwrap();
        let base = canon(dir.path());
        let root = base.join("root");
        let repo = base.join("repo");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let shared = Arc::new(Shared::open(&root));
        let workspace = shared
            .with(|j| j.open_workspace(repo.to_str().unwrap()))
            .unwrap()
            .id;
        Rig {
            dir,
            root,
            repo,
            shared,
            workspace,
        }
    }

    /// A session of an agent, as a driven or hook channel would have created it.
    pub fn session(&self, actor: &str, agent: &str) -> i64 {
        self.shared
            .with(|j| {
                j.driven_create(&DrivenSession {
                    cwd: &self.repo,
                    actor,
                    agent_session: Some(agent),
                    title: String::new(),
                    model: None,
                    process: Value::Null,
                    run: None,
                    at: T0,
                })
            })
            .unwrap()
    }

    /// A receiver on a port the system gave it.
    pub fn receiver(&self) -> Otlp {
        Otlp::start_on(Arc::clone(&self.shared), 0, 0).unwrap()
    }

    pub fn query<T>(&self, f: impl FnOnce(&rusqlite::Connection) -> T) -> T {
        self.shared.with(|j| Ok(f(j.db_for_tests()))).unwrap()
    }

    pub fn count(&self, sql: &str) -> i64 {
        self.query(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    pub fn show(&self, session: i64) -> Value {
        usage::call_method(
            &self.shared,
            "usage.show",
            &json!({"workspace": self.workspace, "session": session}),
            now(),
        )
        .unwrap()["usage"]
            .clone()
    }
}

/// What the server answered.
#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub head: String,
    pub body: String,
}

impl Reply {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }

    pub fn header(&self, name: &str) -> Option<String> {
        self.head.lines().skip(1).find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case(name)
                .then(|| value.trim().to_owned())
        })
    }
}

pub fn connect(port: u16) -> TcpStream {
    let stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream
}

/// Reads one response off a connection: its head, then `Content-Length` bytes.
pub fn read_reply(stream: &mut TcpStream) -> Reply {
    let mut raw: Vec<u8> = Vec::new();
    let end = loop {
        if let Some(at) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        let mut chunk = [0u8; 1024];
        let n = stream.read(&mut chunk).unwrap();
        assert!(n > 0, "the server closed before it answered");
        raw.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8(raw[..end].to_vec()).unwrap();
    let status: u16 = head.split(' ').nth(1).unwrap().parse().unwrap();
    let length: usize = head
        .lines()
        .skip(1)
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse().unwrap())
        })
        .unwrap_or(0);
    let mut body: Vec<u8> = raw[end + 4..].to_vec();
    while body.len() < length {
        let mut chunk = [0u8; 1024];
        let n = stream.read(&mut chunk).unwrap();
        assert!(n > 0, "the server closed inside a body");
        body.extend_from_slice(&chunk[..n]);
    }
    Reply {
        status,
        head,
        body: String::from_utf8(body).unwrap(),
    }
}

/// A request: `extra` are header lines, `body` the bytes after the head.
pub fn request(
    port: u16,
    method: &str,
    path: &str,
    token: Option<&str>,
    extra: &[(&str, &str)],
    body: &[u8],
) -> Reply {
    let mut stream = connect(port);
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n");
    if let Some(token) = token {
        head.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    for (name, value) in extra {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    ));
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body).unwrap();
    read_reply(&mut stream)
}

/// A JSON batch to an endpoint of the receiver.
pub fn post(port: u16, endpoint: &str, token: &str, document: &Value) -> Reply {
    request(
        port,
        "POST",
        &format!("/v1/{endpoint}"),
        Some(token),
        &[("Content-Type", "application/json")],
        document.to_string().as_bytes(),
    )
}

// ------------------------------------------------------------------ OTLP JSON

pub fn string(key: &str, value: &str) -> Value {
    json!({"key": key, "value": {"stringValue": value}})
}

pub fn int(key: &str, value: i64) -> Value {
    json!({"key": key, "value": {"intValue": value.to_string()}})
}

pub fn double(key: &str, value: f64) -> Value {
    json!({"key": key, "value": {"doubleValue": value}})
}

/// `resourceLogs` with the given resource attributes and records.
pub fn logs(resource: Vec<Value>, records: Vec<Value>) -> Value {
    json!({"resourceLogs": [{"resource": {"attributes": resource},
        "scopeLogs": [{"scope": {"name": "test"}, "logRecords": records}]}]})
}

pub fn record(name: &str, at: i64, attributes: Vec<Value>) -> Value {
    let mut all = vec![string("event.name", name)];
    all.extend(attributes);
    json!({"timeUnixNano": (at * 1_000_000).to_string(), "severityText": "INFO",
           "body": {"stringValue": name}, "attributes": all})
}
