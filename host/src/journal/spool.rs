//! Spool files (docs/extension.md section 5.1): the document, the trimming rules shared by
//! `record` and the ingest, and the ingest of `<root>/spool`.
use super::Shared;
use crate::{api::ErrorKind, mcp::link::Proc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock, PoisonError},
    time::{Duration, Instant, SystemTime},
};

/// The environment variable that names the trace file of the spool.
pub const TRACE_ENV: &str = "LEMON_SPOOL_TRACE";

/// The trace of the spool (docs/extension.md section 4.1). With `LEMON_SPOOL_TRACE=<absolute
/// file>` in its environment, `record` (`who` is `record`) and the ingest of the host (`host`)
/// append one JSON line to that file for each step a spool file takes:
/// `{ "at", "who", "pid", "step", … }`, where `at` is the time in ms and `pid` the process that
/// wrote the line. `detail` adds the fields of the step, and is built only when the trace is on.
///
/// A line holds times, process IDs, spool file names, byte counts and fixed words, never a
/// payload or a path. Every line is one append, so the lines of several processes stay whole.
/// Without the variable nothing is opened or written, and a trace that cannot be written is
/// dropped: tracing never changes what `record` or the host does.
pub(super) fn trace(who: &'static str, step: &'static str, detail: impl FnOnce() -> Value) {
    static FILE: OnceLock<Option<Mutex<fs::File>>> = OnceLock::new();
    let Some(file) = FILE.get_or_init(|| {
        let path = PathBuf::from(std::env::var_os(TRACE_ENV)?);
        if !path.is_absolute() {
            return None;
        }
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .ok()
            .map(Mutex::new)
    }) else {
        return;
    };
    let at = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    let mut line = json!({ "at": at, "who": who, "pid": std::process::id(), "step": step });
    if let (Some(line), Value::Object(detail)) = (line.as_object_mut(), detail()) {
        line.extend(detail);
    }
    let mut bytes = line.to_string().into_bytes();
    bytes.push(b'\n');
    let _ = file
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .write_all(&bytes);
}

/// A file of a spool document, as it was on disk when the hook ran. One that was not there has
/// neither text, hash nor size; one that could not be read has its size only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpoolFile {
    pub path: String,
    pub text: Option<String>,
    pub hash: Option<String>,
    pub size: Option<u64>,
}

impl SpoolFile {
    /// A file that was there, with a content nobody read.
    pub fn unread(path: String) -> Self {
        Self {
            path,
            text: None,
            hash: None,
            size: Some(0),
        }
    }

    /// Whether the path held no file.
    pub fn missing(&self) -> bool {
        self.text.is_none() && self.hash.is_none() && self.size.is_none()
    }
}

/// One spool file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpoolDoc {
    pub v: u32,
    pub source: String,
    pub phase: String,
    pub at: i64,
    pub cwd: String,
    #[serde(default)]
    pub pid: u64,
    pub payload: Value,
    #[serde(default)]
    pub files: Vec<SpoolFile>,
}

impl SpoolDoc {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.v != 1 {
            return Err("Unknown spool version.");
        }
        if !["claude-code", "codex", "cursor"].contains(&self.source.as_str()) {
            return Err("Unknown source.");
        }
        if !["pre", "post"].contains(&self.phase.as_str()) {
            return Err("Unknown phase.");
        }
        if self.at < 0 {
            return Err("Invalid time.");
        }
        if !Path::new(&self.cwd).is_absolute() {
            return Err("The working folder must be absolute.");
        }
        if !self.payload.is_object() {
            return Err("The payload must be an object.");
        }
        Ok(())
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        Self::parse_spooled(bytes).map(|(doc, _)| doc)
    }

    /// A spool file and the `ancestry` `record` wrote into it (section 4.1): the processes above
    /// the hook, nearest first. An entry that is not a `{ pid, start }` pair is left out, so a
    /// file with a damaged ancestry is still ingested.
    pub fn parse_spooled(bytes: &[u8]) -> Result<(Self, Vec<Proc>), &'static str> {
        let file: Spooled = serde_json::from_slice(bytes).map_err(|_| "Not a spool document.")?;
        let ancestry = file
            .ancestry
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|p| {
                        Some(Proc {
                            pid: p.get("pid")?.as_i64()?,
                            start: p.get("start")?.as_i64()?,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let doc = Self {
            v: file.v,
            source: file.source,
            phase: file.phase,
            at: file.at,
            cwd: file.cwd,
            pid: file.pid,
            payload: file.payload,
            files: file.files,
        };
        doc.validate()?;
        Ok((doc, ancestry))
    }
}

/// A spool file as `record` writes it: the document and its `ancestry`, read in one pass.
#[derive(Deserialize)]
struct Spooled {
    v: u32,
    source: String,
    phase: String,
    at: i64,
    cwd: String,
    #[serde(default)]
    pid: u64,
    payload: Value,
    #[serde(default)]
    files: Vec<SpoolFile>,
    #[serde(default)]
    ancestry: Value,
}

const READ_TOOLS: &[&str] = &["Read", "Glob", "Grep", "WebFetch", "WebSearch"];
const EDIT_TOOLS: &[&str] = &["Edit", "MultiEdit", "NotebookEdit", "StrReplace"];

/// Keeps the first 4000 and the last 2000 characters of a string above 8000 characters.
fn trim_string(text: &str) -> Option<String> {
    if text.len() <= 8000 || text.chars().count() <= 8000 {
        return None;
    }
    let head: String = text.chars().take(4000).collect();
    let mut tail: Vec<char> = text.chars().rev().take(2000).collect();
    tail.reverse();
    Some(format!(
        "{head}\n…\n{}",
        tail.into_iter().collect::<String>()
    ))
}

/// What `trim_payload` leaves of the edit strings of `afterFileEdit`: `true` when one replaced a text.
pub(super) const REPLACED: &str = "lemon_replaced";

fn trim_strings(value: &mut Value) {
    match value {
        Value::String(text) => {
            if let Some(short) = trim_string(text) {
                *text = short;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(trim_strings),
        Value::Object(map) => map.values_mut().for_each(trim_strings),
        _ => {}
    }
}

/// The trimming rules of docs/extension.md section 5.1 (and the same rules for the edit tools of
/// Cursor, section 5.6). Running it twice changes nothing more.
pub fn trim_payload(payload: &mut Value) {
    let Some(map) = payload.as_object_mut() else {
        return;
    };
    let tool = map
        .get("tool_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if READ_TOOLS.contains(&tool.as_str()) {
        map.remove("tool_response");
    }
    if let Some(input) = map.get_mut("tool_input").and_then(Value::as_object_mut) {
        if tool == "Write" {
            // Cursor's `Write` names the text `contents`.
            input.remove("content");
            input.remove("contents");
        }
        if EDIT_TOOLS.contains(&tool.as_str()) {
            for key in ["old_string", "new_string", "edits"] {
                input.remove(key);
            }
        }
    }
    // Cursor's `afterFileEdit` repeats the edit strings that the file carries. That one of them
    // replaced a text stays: the file was there before the edit.
    if map.get("hook_event_name").and_then(Value::as_str) == Some("afterFileEdit")
        && let Some(edits) = map.remove("edits")
        && edits.as_array().is_some_and(|edits| {
            edits
                .iter()
                .any(|e| e["old_string"].as_str().is_some_and(|old| !old.is_empty()))
        })
    {
        map.insert(REPLACED.to_owned(), Value::Bool(true));
    }
    let prompt = map.remove("prompt");
    for value in map.values_mut() {
        trim_strings(value);
    }
    if let Some(prompt) = prompt {
        let cut = match prompt {
            Value::String(text) if text.len() > 20000 && text.chars().count() > 20000 => {
                Value::String(text.chars().take(20000).collect())
            }
            other => other,
        };
        map.insert("prompt".to_owned(), cut);
    }
}

fn is_json(name: &str) -> bool {
    name.ends_with(".json")
}

/// Files waiting in the spool and files that moved to `spool/bad`.
pub fn spool_counts(root: &Path) -> (usize, usize) {
    let count = |dir: PathBuf, keep: fn(&str) -> bool| {
        fs::read_dir(dir).map_or(0, |entries| {
            entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .filter(|e| keep(&e.file_name().to_string_lossy()))
                .count()
        })
    };
    let spool = root.join("spool");
    (
        count(spool.clone(), is_json),
        count(spool.join("bad"), |_| true),
    )
}

fn move_bad(spool: &Path, name: &str) {
    let bad = spool.join("bad");
    if fs::create_dir_all(&bad).is_err() {
        return;
    }
    let from = spool.join(name);
    let mut target = bad.join(name);
    let mut n = 1;
    while target.exists() {
        target = bad.join(format!("{name}.{n}"));
        n += 1;
    }
    if fs::rename(&from, &target).is_err() {
        let _ = fs::remove_file(&from);
    }
}

const MAX_FILE: u64 = 64 * 1024 * 1024;
const STALE_TMP: Duration = Duration::from_secs(600);
/// A file that cannot be read for this long is given up as bad.
const UNREADABLE: Duration = Duration::from_secs(60);
/// A spool file still under its temporary name that was not modified for this long has no
/// writer any more: `record` ends 2 s after it started, whatever it was doing.
pub const ADOPT_AFTER: Duration = Duration::from_secs(5);

/// The name a temporary spool file gets once it is published: `<name>.json.tmp` is `<name>.json`
/// as `record` (and the MCP server) wrote it before the rename.
fn unpublished(name: &str) -> Option<&str> {
    name.strip_suffix(".tmp").filter(|own| is_json(own))
}

/// Takes over the spool file `temporary`, which its writer left under its temporary name, once
/// it is [`ADOPT_AFTER`] old. Returns the name to ingest when the host renamed it.
///
/// `record` writes the whole document under the temporary name and then renames it. It ends
/// 2 s after it started, so it can end between the two (its time ran out, or another program
/// held the new file for longer than `record` may wait). The file is then whole and nobody is
/// left to rename it: the host does, and ingests it in this pass, in name order. A rename by the
/// writer after all finds no file and changes nothing.
///
/// A file that holds no whole document belongs to a writer that ended while it wrote. There is
/// nothing to ingest: after a minute it moves to `spool/bad` and is counted, so that the lost
/// event is seen (before, every temporary file was deleted after ten minutes, unseen).
fn adopt(spool: &Path, temporary: &str, name: &str, report: &mut Ingested) -> Option<String> {
    let path = spool.join(temporary);
    if !older_than(&path, ADOPT_AFTER) {
        return None;
    }
    let whole = fs::metadata(&path).is_ok_and(|meta| meta.len() <= MAX_FILE)
        && fs::read(&path)
            .is_ok_and(|bytes| serde_json::from_slice::<serde::de::IgnoredAny>(&bytes).is_ok());
    if !whole {
        // Not a document, or held by another program for a moment: the next passes look again,
        // for a minute.
        if older_than(&path, UNREADABLE) {
            move_bad(spool, temporary);
            report.bad += 1;
            trace("host", "bad", || json!({ "name": temporary }));
        }
        return None;
    }
    let adopted = fs::rename(&path, spool.join(name)).is_ok();
    trace(
        "host",
        if adopted { "adopted" } else { "not-adopted" },
        || json!({ "name": name }),
    );
    adopted.then(|| name.to_owned())
}

fn older_than(path: &Path, limit: Duration) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|age| age > limit)
}

/// What one pass over the spool did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Ingested {
    pub files: usize,
    pub events: usize,
    pub bad: usize,
}

impl Ingested {
    /// Both together.
    fn and(self, more: Option<Ingested>) -> Ingested {
        let more = more.unwrap_or_default();
        Ingested {
            files: self.files + more.files,
            events: self.events + more.events,
            bad: self.bad + more.bad,
        }
    }
}

/// Ingests every `*.json` file of `<root>/spool` in name order, one transaction each, then
/// deletes it, and takes over the temporary files their writers left (`adopt`). A file that does
/// not parse moves to `spool/bad`. A database failure stops the pass and leaves the file for the
/// next one.
pub fn ingest_spool(shared: &Shared) -> Ingested {
    let started = Instant::now();
    let ms = |from: Instant| u64::try_from(from.elapsed().as_millis()).unwrap_or(u64::MAX);
    // How long the host did no pass at all (for the trace): a pass is due every 250 ms.
    let idle = LAST_PASS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .map(|ended| started.saturating_duration_since(ended));
    if let Some(idle) = idle.filter(|idle| *idle >= PASS * 3) {
        trace(
            "host",
            "late-pass",
            || json!({ "idleMs": u64::try_from(idle.as_millis()).unwrap_or(u64::MAX) }),
        );
    }
    let mut parts = Parts::default();
    pulse(shared, &mut parts);
    // A run of scans that outlasts the pass runs the rest of the pass meanwhile, and so does a
    // scan before it stores what it found.
    let between_parts = std::cell::RefCell::new(Parts::default());
    let between_files = std::cell::Cell::new(Ingested::default());
    let kept = std::cell::RefCell::new(Vec::new());
    let between = || {
        pulse(shared, &mut between_parts.borrow_mut());
        between_files.set(
            between_files
                .get()
                .and(ingest_files(shared, &mut kept.borrow_mut())),
        );
    };
    let filing = Instant::now();
    let files = ingest_files(shared, &mut kept.borrow_mut());
    let filed = ms(filing);
    let scanning = Instant::now();
    // After the files present now: the edit hooks of the same moment come first (section 5.8).
    // Pending scans live in an open journal only: never open (or create) one just to look.
    if files.is_some() || shared.is_open() {
        super::scan::run_due(shared, &between);
    }
    let report = between_files.get().and(files);
    // A pass that outlasts its period: which part of it took the time (for the trace).
    if started.elapsed() >= PASS {
        trace("host", "slow-pass", || {
            let between = between_parts.borrow();
            json!({
                "ms": ms(started), "sessions": parts.sessions, "transcripts": parts.transcripts,
                "spoolFiles": filed, "scans": ms(scanning), "files": report.files,
                "sessionsBetweenScans": between.sessions,
                "transcriptsBetweenScans": between.transcripts,
            })
        });
    }
    *LAST_PASS.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
    report
}

/// The period of the spool pass (`rpc.rs` runs one every 250 ms).
const PASS: Duration = Duration::from_millis(250);
/// When the last pass of this process ended.
static LAST_PASS: Mutex<Option<Instant>> = Mutex::new(None);

/// The milliseconds a pass spent on driven sessions and on transcripts (for the trace).
#[derive(Default)]
struct Parts {
    sessions: u64,
    transcripts: u64,
}

/// What the pass does besides the spool files and the scans: what driven sessions reported since
/// the last pass (docs/extension.md section 7), then the transcripts of sessions the journal
/// knows and the Codex daemon (section 11). Only an open journal has sessions, so the transcript
/// tick never opens one. Last the pauses and stops which what came in meanwhile ended, and the
/// messages it left without a turn (section 4.13).
fn pulse(shared: &Shared, parts: &mut Parts) {
    let ms = |from: Instant| u64::try_from(from.elapsed().as_millis()).unwrap_or(u64::MAX);
    let started = Instant::now();
    crate::session::drain(shared);
    parts.sessions += ms(started);
    if shared.is_open() {
        let started = Instant::now();
        crate::transcript::tick(shared);
        parts.transcripts += ms(started);
        super::control::settle(shared);
        crate::session::go_on_with_messages(shared);
    }
}

impl Shared {
    /// Ingests the spool files that are on disk now, as the 250 ms pass does, without the rest of
    /// that pass: an MCP call links by the hook spool files its agent wrote a moment before
    /// (section 10.5 rule 3). Two passes at once ingest each file once and in name order: a file
    /// is stored under its name in the transaction of its events, and the second pass finds the
    /// name or no file.
    pub fn ingest_spool_files(&self) -> Ingested {
        ingest_files(self, &mut Vec::new()).unwrap_or_default()
    }
}

/// The files of the spool in name order; `None` when there is no spool folder. `kept` names the
/// files this pass stored and could not delete (Windows, while another program holds one): they
/// are done, and the next pass deletes them.
fn ingest_files(shared: &Shared, kept: &mut Vec<String>) -> Option<Ingested> {
    let spool = shared.root().join("spool");
    let mut report = Ingested::default();
    let entries = fs::read_dir(&spool).ok()?;
    let mut names = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !kind.is_file() {
            continue;
        }
        if is_json(&name) {
            names.push(name);
        } else if let Some(own) = unpublished(&name) {
            names.extend(adopt(&spool, &name, own, &mut report));
        } else if name.ends_with(".tmp") && older_than(&entry.path(), STALE_TMP) {
            let _ = fs::remove_file(entry.path());
        }
    }
    names.sort();
    // Listing a folder while a file is renamed into it can show a name twice (Windows).
    names.dedup();
    names.retain(|name| !kept.contains(name));
    for name in names {
        let path = spool.join(&name);
        trace("host", "seen", || json!({ "name": name }));
        let parsed = match fs::metadata(&path) {
            Ok(meta) if meta.len() <= MAX_FILE => match fs::read(&path) {
                Ok(bytes) => match SpoolDoc::parse_spooled(&bytes) {
                    Ok(parsed) => Ok(parsed),
                    // What a tool noted while no host ran (section 10.4) is no document of a hook.
                    Err(_) => {
                        let now = crate::transcript::now_ms();
                        match crate::mcp::take_in(shared, &name, &bytes, now) {
                            Some(Ok(stored)) => {
                                report.files += 1;
                                report.events += stored;
                                if fs::remove_file(&path).is_err() {
                                    kept.push(name);
                                }
                                continue;
                            }
                            // The store could not be written: it waits, and those after it.
                            Some(Err(error))
                                if matches!(
                                    error.kind,
                                    ErrorKind::Internal | ErrorKind::Damaged
                                ) =>
                            {
                                break;
                            }
                            _ => Err(()),
                        }
                    }
                },
                // Gone since the listing: another pass or a person took it.
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    trace("host", "gone", || json!({ "name": name }));
                    continue;
                }
                // Held by another program for a moment (a virus scanner or an indexer on
                // Windows). The file is fine: leave it and everything after it for the next
                // pass, which keeps the order. A file that never opens is bad after a minute.
                Err(_) if !older_than(&path, UNREADABLE) => {
                    trace("host", "held", || json!({ "name": name }));
                    break;
                }
                Err(_) => Err(()),
            },
            Ok(_) => Err(()),
            Err(_) => {
                trace("host", "gone", || json!({ "name": name }));
                continue;
            }
        };
        let Ok((doc, ancestry)) = parsed else {
            move_bad(&spool, &name);
            report.bad += 1;
            trace("host", "bad", || json!({ "name": name }));
            continue;
        };
        if !super::ingest::is_followed(shared.root(), &doc) {
            // Nothing of a conversation that did not call LEMON is kept, not even the name.
            if fs::remove_file(&path).is_err() {
                kept.push(name);
            }
            continue;
        }
        super::ingest::hear_call(shared, &doc);
        match shared.with(|journal| {
            journal
                .ingest_spooled(&doc, Some(&name), &ancestry)
                .map_err(super::internal)
        }) {
            Ok(events) => {
                report.files += 1;
                report.events += events;
                let deleted = fs::remove_file(&path).is_ok();
                trace(
                    "host",
                    "stored",
                    || json!({ "name": name, "events": events, "deleted": deleted }),
                );
                if !deleted {
                    kept.push(name);
                }
            }
            Err(_) => {
                trace("host", "not-stored", || json!({ "name": name }));
                break;
            }
        }
    }
    Some(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trims_by_the_rules_of_the_spool() {
        let long = "x".repeat(9000);
        let mut payload = json!({
            "tool_name": "Write",
            "tool_input": {"file_path": "/a", "content": "data"},
            "tool_response": {"out": long},
            "prompt": "p".repeat(25000),
            "other": long,
        });
        trim_payload(&mut payload);
        assert!(payload["tool_input"].get("content").is_none());
        assert_eq!(payload["prompt"].as_str().unwrap().chars().count(), 20000);
        let other = payload["other"].as_str().unwrap();
        assert_eq!(other.chars().count(), 4000 + 3 + 2000);
        assert!(other.contains("\n…\n"));
        let again = payload.clone();
        trim_payload(&mut payload);
        assert_eq!(payload, again);

        let mut read = json!({"tool_name":"Read","tool_response":{"file":"x"}});
        trim_payload(&mut read);
        assert!(read.get("tool_response").is_none());
        let mut edit = json!({"tool_name":"Edit","tool_input":{"old_string":"a","new_string":"b","file_path":"/a"}});
        trim_payload(&mut edit);
        assert_eq!(edit["tool_input"], json!({"file_path":"/a"}));
    }
}
