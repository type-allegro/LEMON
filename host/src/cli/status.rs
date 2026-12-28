//! `lemonade-host status` and `lemonade-host stop` (docs/remote.md, section 3).
//!
//! Both talk to the local host of the root over local IPC only
//! (`transport::local_call`). Nothing here reads a key or opens a network
//! port. Without a running host both exit 5 with one sentence.
//!
//! Output follows the `pair` commands: text on stdout, or one JSON line with
//! `--json`. A refusal is the sentence on stderr, or `{"error": sentence}` on
//! stdout with `--json`.
use super::{
    args::{Parsed, Spec, parse},
    root,
};
use lemonade_host::{
    mcp::plans::BARRED,
    transport,
    wire::{self, LinkError},
};
use serde_json::{Value, json};
use std::{
    cmp::Reverse,
    ffi::OsString,
    io::{self, Write},
    path::Path,
    time::{Duration, Instant},
};

const NOT_RUNNING: &str = "The LEMON host is not running.";
const NO_ANSWER: &str = "The LEMON host did not answer.";
const CANNOT_ASK: &str = "LEMON could not ask the host.";
const STOP_TIMEOUT: &str = "The LEMON host did not stop within 10 seconds.";
const STOPPED_WATCH: &str = "The LEMON host stopped.";

/// The runs a status shows, over all projects.
const MAX_RUNS: usize = 20;
/// Run states that end a run: such a run is not shown.
const FINAL: [&str; 4] = ["approved", "rejected", "cancelled", "superseded"];
/// `run.list` takes at most this many runs of one project.
const LIST_LIMIT: u32 = 500;

const WATCH_EVERY: Duration = Duration::from_secs(2);
const STOP_WITHIN: Duration = Duration::from_secs(10);
const STOP_POLL: Duration = Duration::from_millis(50);

const STATUS: Spec = Spec {
    values: &["--root"],
    switches: &["--json", "--watch"],
    required: &[],
};
const STOP: Spec = Spec {
    values: &["--root"],
    switches: &[],
    required: &[],
};

/// A refusal: the sentence and the process exit code.
struct Fail {
    sentence: String,
    code: i32,
}

impl Fail {
    fn new(sentence: &str, code: i32) -> Self {
        Self {
            sentence: sentence.to_owned(),
            code,
        }
    }
    fn setup(sentence: String) -> Self {
        Self { sentence, code: 1 }
    }
}

/// How a failed `local_call` ends a command.
fn asking(error: &anyhow::Error) -> Fail {
    match LinkError::of(error) {
        Some(LinkError::NoHost) => Fail::new(NOT_RUNNING, LinkError::NoHost.exit_code()),
        // The host can run, so this is not the end of a watched one either.
        Some(LinkError::Barred) => Fail::new(BARRED, 1),
        Some(other) => Fail::new(NO_ANSWER, other.exit_code()),
        None => Fail::new(CANNOT_ASK, 1),
    }
}

fn request(id: &str, method: &str, params: &Value) -> String {
    json!({"jsonrpc": "2.0", "protocol": 1, "id": id, "method": method, "params": params})
        .to_string()
}

/// The `result` of one reply line, or a failure for an error or a damaged reply.
fn result(reply: &str) -> Result<Value, Fail> {
    let mut reply: Value = serde_json::from_str(reply)
        .map_err(|_| Fail::new(NO_ANSWER, LinkError::Dropped.exit_code()))?;
    match reply.get_mut("result") {
        Some(result) => Ok(result.take()),
        None => Err(Fail::new(CANNOT_ASK, 1)),
    }
}

/// One run of the host, as `status` lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Run {
    project: String,
    id: String,
    state: String,
    seq: u64,
    created: u64,
}

struct Snapshot {
    fingerprint: String,
    protocol: u64,
    version: String,
    started: u64,
    /// `host.status.links`, in the order the host gave them.
    clients: Vec<Value>,
    runs: Vec<Run>,
}

fn text_of(value: &Value, name: &str) -> String {
    value
        .get(name)
        .and_then(Value::as_str)
        .unwrap_or("?")
        .to_owned()
}

fn number_of(value: &Value, name: &str) -> u64 {
    value.get(name).and_then(Value::as_u64).unwrap_or(0)
}

/// The runs that are not over, newest first, at most [`MAX_RUNS`].
fn open_runs(mut runs: Vec<Run>) -> Vec<Run> {
    runs.retain(|run| !FINAL.contains(&run.state.as_str()));
    runs.sort_by(|a, b| (Reverse(a.created), &a.id).cmp(&(Reverse(b.created), &b.id)));
    runs.truncate(MAX_RUNS);
    runs
}

async fn snapshot(root: &Path) -> Result<Snapshot, Fail> {
    let first = transport::local_call(
        root,
        &[
            request("status-hello", "hello", &json!({})),
            request("status-host", "host.status", &json!({})),
            request("status-projects", "project.list", &json!({})),
        ],
    )
    .await
    .map_err(|error| asking(&error))?;
    let [hello, status, projects] = first.as_slice() else {
        return Err(Fail::new(NO_ANSWER, LinkError::Dropped.exit_code()));
    };
    let (hello, status, projects) = (result(hello)?, result(status)?, result(projects)?);
    let key: [u8; 32] = hello
        .get("host")
        .and_then(Value::as_str)
        .and_then(|text| hex::decode(text).ok())
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| Fail::new(CANNOT_ASK, 1))?;
    // A project that failed validation has no runs to list.
    let names: Vec<String> = projects
        .get("projects")
        .and_then(Value::as_array)
        .map(|all| {
            all.iter()
                .filter(|project| project.get("problem").is_none_or(Value::is_null))
                .map(|project| text_of(project, "id"))
                .collect()
        })
        .unwrap_or_default();
    let mut runs = Vec::new();
    if !names.is_empty() {
        let lists: Vec<String> = names
            .iter()
            .enumerate()
            .map(|(n, project)| {
                request(
                    &format!("status-runs-{n}"),
                    "run.list",
                    &json!({"project": project, "limit": LIST_LIMIT}),
                )
            })
            .collect();
        let replies = transport::local_call(root, &lists)
            .await
            .map_err(|error| asking(&error))?;
        for (project, reply) in names.iter().zip(&replies) {
            // A project that vanished since the list has no runs left to show.
            let Ok(list) = result(reply) else { continue };
            for run in list
                .get("runs")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                runs.push(Run {
                    project: project.clone(),
                    id: text_of(run, "id"),
                    state: text_of(run, "state"),
                    seq: number_of(run, "lastSeq"),
                    created: number_of(run, "createdAt"),
                });
            }
        }
    }
    Ok(Snapshot {
        fingerprint: wire::fingerprint(&key),
        protocol: number_of(&hello, "protocol"),
        version: text_of(&hello, "version"),
        started: number_of(&hello, "started"),
        clients: status
            .get("links")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        runs: open_runs(runs),
    })
}

/// Unix milliseconds as `2026-12-16T13:58:02Z`.
fn utc(ms: u64) -> String {
    let seconds = ms / 1000;
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Days since 1970-01-01 to a civil date (proleptic Gregorian calendar).
    let shifted = i64::try_from(days).unwrap_or(0) + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

/// The three line forms of docs/remote.md, section 3.
fn text(snapshot: &Snapshot) -> String {
    let mut lines = vec![format!(
        "host {} protocol {} version {} started {}",
        snapshot.fingerprint,
        snapshot.protocol,
        snapshot.version,
        utc(snapshot.started)
    )];
    for client in &snapshot.clients {
        lines.push(format!(
            "client {} {} {} since {}",
            text_of(client, "label"),
            text_of(client, "peer"),
            text_of(client, "state"),
            utc(number_of(client, "since"))
        ));
    }
    for run in &snapshot.runs {
        lines.push(format!("run {} {} seq {}", run.id, run.state, run.seq));
    }
    lines.join("\n")
}

fn json_line(snapshot: &Snapshot) -> Value {
    json!({
        "host": {
            "fingerprint": snapshot.fingerprint,
            "protocol": snapshot.protocol,
            "version": snapshot.version,
            "started": snapshot.started,
        },
        "clients": snapshot.clients,
        "runs": snapshot.runs.iter().map(|run| json!({
            "project": run.project,
            "run": run.id,
            "state": run.state,
            "seq": run.seq,
        })).collect::<Vec<_>>(),
    })
}

fn runtime() -> Result<tokio::runtime::Runtime, Fail> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| Fail::new(CANNOT_ASK, 1))
}

/// Prints a failure as the `pair` commands do, and returns its exit code.
fn refuse(fail: &Fail, json: bool) -> i32 {
    if json {
        let _ = writeln!(io::stdout(), "{}", json!({ "error": fail.sentence }));
    } else {
        let _ = writeln!(io::stderr(), "{}", fail.sentence);
    }
    fail.code
}

/// Runs `status [--watch] [--json]` and returns the process exit code.
pub fn status(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    let json = args.iter().any(|arg| arg == "--json");
    let run = || -> Result<i32, Fail> {
        let parsed = parse(&args, &STATUS).map_err(Fail::setup)?;
        let root = root(&parsed).map_err(Fail::setup)?;
        watch(&root, &parsed, &runtime()?)
    };
    run().unwrap_or_else(|fail| refuse(&fail, json))
}

fn watch(root: &Path, parsed: &Parsed, runtime: &tokio::runtime::Runtime) -> Result<i32, Fail> {
    let json = parsed.has("--json");
    let mut first = true;
    loop {
        let snapshot = match runtime.block_on(snapshot(root)) {
            Ok(snapshot) => snapshot,
            // A host that stops while it is watched ends the watch.
            Err(fail) if !first && fail.code == LinkError::NoHost.exit_code() => {
                if !json {
                    let _ = writeln!(io::stderr(), "{STOPPED_WATCH}");
                }
                return Ok(0);
            }
            Err(fail) => return Err(fail),
        };
        let mut out = io::stdout().lock();
        if json {
            let _ = writeln!(out, "{}", json_line(&snapshot));
        } else {
            if !first {
                let _ = writeln!(out);
            }
            let _ = writeln!(out, "{}", text(&snapshot));
        }
        let _ = out.flush();
        drop(out);
        if !parsed.has("--watch") {
            return Ok(0);
        }
        first = false;
        std::thread::sleep(WATCH_EVERY);
    }
}

/// Runs `stop`: asks the host to shut down and waits until it has released its
/// lock. Returns the process exit code.
pub fn stop(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    let run = || -> Result<(), Fail> {
        let parsed = parse(&args, &STOP).map_err(Fail::setup)?;
        let root = root(&parsed).map_err(Fail::setup)?;
        let runtime = runtime()?;
        let asked = runtime.block_on(transport::local_call(
            &root,
            &[request("stop-1", "shutdown", &json!({}))],
        ));
        match asked {
            Ok(replies) => {
                let [reply] = replies.as_slice() else {
                    return Err(Fail::new(NO_ANSWER, LinkError::Dropped.exit_code()));
                };
                result(reply)?;
            }
            // The host may close the connection as it stops: the lock tells.
            Err(error) if LinkError::of(&error) == Some(LinkError::Dropped) => {}
            Err(error) => return Err(asking(&error)),
        }
        released(&root)
    };
    match run() {
        Ok(()) => {
            let _ = writeln!(io::stdout(), "stopped");
            0
        }
        Err(fail) => refuse(&fail, false),
    }
}

/// Waits until no host holds the owner lock of the root.
fn released(root: &Path) -> Result<(), Fail> {
    let until = Instant::now() + STOP_WITHIN;
    loop {
        // The host holds the lock until its process ends. Taking it proves it is gone.
        match transport::claim(root) {
            Ok(lock) => {
                drop(lock);
                return Ok(());
            }
            Err(error) if transport::is_taken(&error) => {}
            Err(_) => return Err(Fail::new(CANNOT_ASK, 1)),
        }
        if Instant::now() >= until {
            return Err(Fail::new(STOP_TIMEOUT, 1));
        }
        std::thread::sleep(STOP_POLL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(id: &str, state: &str, created: u64) -> Run {
        Run {
            project: "p".into(),
            id: id.into(),
            state: state.into(),
            seq: 1,
            created,
        }
    }

    #[test]
    fn times_are_utc_to_the_second() {
        assert_eq!(utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc(1_797_429_482_000), "2026-12-16T13:58:02Z");
        assert_eq!(utc(1_797_429_482_999), "2026-12-16T13:58:02Z");
        // A leap day, and the day after the end of February in a common year.
        assert_eq!(utc(1_709_164_800_000), "2024-02-29T00:00:00Z");
        assert_eq!(utc(1_740_787_200_000), "2025-03-01T00:00:00Z");
        assert_eq!(utc(951_782_400_000), "2000-02-29T00:00:00Z");
        assert_eq!(utc(4_102_444_799_000), "2099-12-31T23:59:59Z");
    }

    #[test]
    fn only_open_runs_are_shown_newest_first_and_at_most_twenty() {
        let mut all = vec![
            run("r-a", "approved", 90),
            run("r-b", "running", 10),
            run("r-c", "rejected", 80),
            run("r-d", "verified", 30),
            run("r-e", "cancelled", 70),
            run("r-f", "superseded", 60),
            run("r-g", "blocked", 30),
            run("r-h", "interrupted", 5),
        ];
        let ids = |runs: Vec<Run>| runs.into_iter().map(|r| r.id).collect::<Vec<_>>();
        assert_eq!(
            ids(open_runs(all.clone())),
            ["r-d", "r-g", "r-b", "r-h"],
            "equal times fall back to the ID"
        );
        all.extend((0..40).map(|n| run(&format!("r-x{n:02}"), "running", 1000 + n)));
        let shown = open_runs(all);
        assert_eq!(shown.len(), MAX_RUNS);
        assert_eq!(shown[0].id, "r-x39");
        assert_eq!(shown[19].id, "r-x20");
    }

    #[test]
    fn the_three_line_forms() {
        let snapshot = Snapshot {
            fingerprint: "3F2A-9C11-77D0-1B4E".into(),
            protocol: 1,
            version: "0.1.0-alpha.1".into(),
            started: 1_797_429_482_000,
            clients: vec![json!({
                "peer": "c-1a2b3c4d5e6f7a8b", "label": "laptop", "fingerprint": "AAAA-BBBB-CCCC-DDDD",
                "state": "away", "since": 1_797_429_731_000u64, "lastConnected": null
            })],
            runs: vec![Run {
                project: "p-1".into(),
                id: "r-5d0c".into(),
                state: "running".into(),
                seq: 42,
                created: 5,
            }],
        };
        assert_eq!(
            text(&snapshot),
            "host 3F2A-9C11-77D0-1B4E protocol 1 version 0.1.0-alpha.1 started 2026-12-16T13:58:02Z\n\
             client laptop c-1a2b3c4d5e6f7a8b away since 2026-12-16T14:02:11Z\n\
             run r-5d0c running seq 42"
        );
        let line = json_line(&snapshot);
        assert_eq!(line["host"]["started"], 1_797_429_482_000u64);
        assert_eq!(line["clients"][0]["peer"], "c-1a2b3c4d5e6f7a8b");
        assert_eq!(
            line["runs"][0],
            json!({"project": "p-1", "run": "r-5d0c", "state": "running", "seq": 42})
        );
    }
}
