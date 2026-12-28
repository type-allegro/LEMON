//! The OTLP receiver (docs/extension.md section 21.3): `serve` listens for OTLP over HTTP/1.1 on
//! `127.0.0.1:4338`, or on the first free port of 4339 to 4347, and turns the telemetry of coding
//! agents into usage, telemetry events and prompts of the sessions it names.
//!
//! The server is hand-written on tokio (`http.rs`). Every request needs the token of
//! `<root>/otlp.token` (`token.rs`); `map.rs` writes what a batch means into the journal.
mod http;
mod map;
mod token;

use crate::journal::Shared;
use serde_json::{Value, json};
use std::{
    net::{Ipv4Addr, SocketAddr, TcpListener as StdListener},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
};
use tokio::task::JoinHandle;

pub use token::{TOKEN_FILE, load_or_create as load_token};

/// The port OTLP over HTTP uses, and the ports tried after it when it is taken.
pub const FIRST_PORT: u16 = 4338;
pub const LAST_PORT: u16 = 4347;

/// What the receiver shares with its connections.
pub(crate) struct State {
    shared: Arc<Shared>,
    token: String,
    received: AtomicU64,
    rejected: AtomicU64,
    metrics: Mutex<map::MetricMemory>,
}

/// A running receiver. Dropping it closes the listener.
pub struct Otlp {
    port: u16,
    address: SocketAddr,
    state: Arc<State>,
    accept: JoinHandle<()>,
}

/// The receiver of this process, which `journal.status` and the agents' environment read.
static ACTIVE: Mutex<Option<(u16, Arc<State>)>> = Mutex::new(None);

impl Otlp {
    /// Starts the receiver of a host on ports 4338 to 4347; when none of them can be bound (a
    /// computer may reserve them, as Windows does with Hyper-V and WSL), on a loopback port the
    /// system chooses. `None` only when that fails too or the token cannot be made: the host then
    /// does not listen (`journal.status.otlp` is null). Call it inside a Tokio runtime.
    pub fn start(shared: Arc<Shared>) -> Option<Otlp> {
        let (first, last) = test_ports().unwrap_or((FIRST_PORT, LAST_PORT));
        // Once for both: the agents know the port too, and a token that is held is no reason for another.
        let token = token::load_or_create(shared.root()).ok()?;
        let started = match Self::listen(Arc::clone(&shared), token.clone(), (first, last)) {
            Ok(started) => started,
            Err(_) => Self::listen(shared, token, (0, 0)).ok()?,
        };
        *ACTIVE.lock().unwrap_or_else(PoisonError::into_inner) =
            Some((started.port, Arc::clone(&started.state)));
        Some(started)
    }

    /// Starts the receiver on the first free port from `first` to `last`.
    pub fn start_on(shared: Arc<Shared>, first: u16, last: u16) -> anyhow::Result<Otlp> {
        let token = token::load_or_create(shared.root())?;
        Self::listen(shared, token, (first, last))
    }

    fn listen(
        shared: Arc<Shared>,
        token: String,
        (first, last): (u16, u16),
    ) -> anyhow::Result<Otlp> {
        let (listener, port) = bind(first, last)?;
        let address = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let listener = tokio::net::TcpListener::from_std(listener)?;
        let state = Arc::new(State {
            shared,
            token,
            received: AtomicU64::new(0),
            rejected: AtomicU64::new(0),
            metrics: Mutex::new(map::MetricMemory::default()),
        });
        let accept = tokio::spawn(http::accept(listener, Arc::clone(&state)));
        Ok(Otlp {
            port,
            address,
            state,
            accept,
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// The address the receiver listens on: always `127.0.0.1`.
    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// The token the receiver wants as `Authorization: Bearer <token>`.
    pub fn token(&self) -> &str {
        &self.state.token
    }

    /// `{ port, received, rejected }` of `journal.status.otlp`.
    pub fn status(&self) -> Value {
        status_of(self.port, &self.state)
    }
}

impl Drop for Otlp {
    fn drop(&mut self) {
        self.accept.abort();
        let mut active = ACTIVE.lock().unwrap_or_else(PoisonError::into_inner);
        if active
            .as_ref()
            .is_some_and(|(_, state)| Arc::ptr_eq(state, &self.state))
        {
            *active = None;
        }
    }
}

/// A seam for tests, used only while external agents are off (`LEMON_EXTERNAL_PROVIDERS=off`):
/// `LEMON_TEST_OTLP_PORTS=<first>-<last>` replaces 4338 to 4347, so that a test host does not
/// depend on which ports the computer lets a program bind (Windows reserves 4284 to 4383 on some
/// machines) or on the other hosts that run at once. `0-0` asks the system for a free port.
fn test_ports() -> Option<(u16, u16)> {
    if std::env::var_os("LEMON_EXTERNAL_PROVIDERS").is_none_or(|v| v != "off") {
        return None;
    }
    let text = std::env::var("LEMON_TEST_OTLP_PORTS").ok()?;
    let (first, last) = text.split_once('-')?;
    Some((first.trim().parse().ok()?, last.trim().parse().ok()?))
}

fn status_of(port: u16, state: &State) -> Value {
    json!({
        "port": port,
        "received": state.received.load(Ordering::Relaxed),
        "rejected": state.rejected.load(Ordering::Relaxed),
    })
}

/// `journal.status.otlp`: the receiver of this process, or null while none listens.
pub fn status() -> Option<Value> {
    let active = ACTIVE.lock().unwrap_or_else(PoisonError::into_inner);
    active.as_ref().map(|(port, state)| status_of(*port, state))
}

/// The first free loopback port from `first` to `last`. Only loopback is ever bound. Port 0 asks
/// the system for a free one (tests use it).
fn bind(first: u16, last: u16) -> anyhow::Result<(StdListener, u16)> {
    for port in first..=last {
        if let Ok(listener) = StdListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port))) {
            let bound = listener.local_addr()?.port();
            return Ok((listener, bound));
        }
    }
    anyhow::bail!("No port from {first} to {last} is free")
}

/// The names of the variables of section 21.3 that make Claude Code send its telemetry, in the
/// order the section lists them.
pub const AGENT_VARIABLES: [&str; 7] = [
    "CLAUDE_CODE_ENABLE_TELEMETRY",
    "OTEL_LOGS_EXPORTER",
    "OTEL_METRICS_EXPORTER",
    "OTEL_EXPORTER_OTLP_PROTOCOL",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_LOGS_EXPORT_INTERVAL",
];

/// Those that are only for LEMON's receiver: its token, and the pace of the logs.
const FOR_LEMON: [&str; 2] = ["OTEL_EXPORTER_OTLP_HEADERS", "OTEL_LOGS_EXPORT_INTERVAL"];

/// Endpoint variables that send telemetry somewhere the person chose. While one of them is set,
/// LEMON's token must not travel to it.
const OWN_ENDPOINTS: [&str; 3] = [
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
    "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
];

/// The variables that make an agent send its telemetry to the receiver of this process
/// (docs/extension.md section 21.3, "Who sends"). Empty while none listens. A driven Claude Code
/// session gets each of them that the environment of this process does not set already.
pub fn agent_environment() -> Vec<(&'static str, String)> {
    let active = ACTIVE.lock().unwrap_or_else(PoisonError::into_inner);
    match active.as_ref() {
        Some((port, state)) => {
            environment_for(*port, &state.token, |name| std::env::var_os(name).is_some())
        }
        None => Vec::new(),
    }
}

/// The variables of section 21.3 for a receiver on `port` with `token`, without those that
/// `set` says the person's environment sets already.
pub fn environment_for(
    port: u16,
    token: &str,
    set: impl Fn(&str) -> bool,
) -> Vec<(&'static str, String)> {
    // The person's own collector never gets LEMON's token, nor its pace: with an endpoint of theirs
    // both are left out too, whatever their variables say.
    let own_endpoint = OWN_ENDPOINTS.iter().any(|name| set(name));
    AGENT_VARIABLES
        .into_iter()
        .zip(values(port, token))
        .filter(|(name, _)| !set(name) && !(own_endpoint && FOR_LEMON.contains(name)))
        .collect()
}

/// The variables of section 21.3 for a receiver on `port` with `token`.
pub fn variables(port: u16, token: &str) -> Vec<(String, String)> {
    AGENT_VARIABLES
        .into_iter()
        .zip(values(port, token))
        .map(|(name, value)| (name.to_owned(), value))
        .collect()
}

fn values(port: u16, token: &str) -> [String; 7] {
    [
        "1".to_owned(),
        "otlp".to_owned(),
        "otlp".to_owned(),
        "http/json".to_owned(),
        format!("http://127.0.0.1:{port}"),
        format!("Authorization=Bearer {token}"),
        // Claude Code waits 5 s by default: tokens and cost would stand still that long.
        "1000".to_owned(),
    ]
}

/// The `config` of Codex's `thread/start` for a receiver on `port` with `token`.
pub fn codex_config(port: u16, token: &str) -> Value {
    json!({ "otel": { "exporter": { "otlp-http": {
        "endpoint": format!("http://127.0.0.1:{port}/v1/logs"),
        "protocol": "json",
        "headers": { "Authorization": format!("Bearer {token}") },
    } } } })
}

/// The `otel` config of this process's receiver for a driven Codex session: `None` while none
/// listens, or while `config_toml` (the person's `$CODEX_HOME/config.toml`) sets `otel` itself.
pub fn codex_telemetry(config_toml: &str) -> Option<Value> {
    if codex_sets_otel(config_toml) {
        return None;
    }
    let active = ACTIVE.lock().unwrap_or_else(PoisonError::into_inner);
    let (port, state) = active.as_ref()?;
    Some(codex_config(*port, &state.token))
}

/// Whether a Codex `config.toml` sets `otel`: a table `[otel]`, `[otel.<key>]` or
/// `[[otel...]]`, or, outside any table, a key `otel = ...` or `otel.<key> = ...`.
pub fn codex_sets_otel(config_toml: &str) -> bool {
    let mut in_root = true;
    for line in config_toml.lines() {
        let line = line.trim();
        if let Some(header) = line.strip_prefix('[') {
            in_root = false;
            let name = header.trim_start_matches('[').trim_start();
            if name.strip_prefix("otel").is_some_and(|rest| {
                rest.trim_start()
                    .chars()
                    .next()
                    .is_none_or(|c| matches!(c, '.' | ']'))
            }) {
                return true;
            }
        } else if in_root
            && line
                .strip_prefix("otel")
                .is_some_and(|rest| matches!(rest.trim_start().chars().next(), Some('=' | '.')))
        {
            return true;
        }
    }
    false
}
