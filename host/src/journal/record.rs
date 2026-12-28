//! `lemonade-host record` (docs/extension.md section 5.1): one spool file per call. It never opens
//! the database for writing, prints only what `answer` says, and its caller sees exit code 0
//! whatever happens.
use super::{
    answer::{self, Plan},
    spool::{SpoolDoc, SpoolFile, trace, trim_payload},
};
use crate::coderun::held::held;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

/// The most `record` reads from stdin.
pub const MAX_STDIN: u64 = 8 * 1024 * 1024;
/// Files above this have no text in a spool document.
const MAX_CAPTURE: u64 = 2 * 1024 * 1024;
const TRANSCRIPT_TAIL: u64 = 256 * 1024;
/// How long `record_main` waits for its work.
pub const BUDGET: Duration = Duration::from_secs(2);
/// What `record` keeps of [`BUDGET`] to publish the spool file once the decisions of a session
/// start are read: the waits of `rename_retrying` (635 ms at most) and the rename itself.
const PUBLISH: Duration = Duration::from_millis(700);

/// What `record` is doing, for its trace (`spool::trace`): the line of a `record` whose time ran
/// out says what it was still doing.
static DOING: AtomicUsize = AtomicUsize::new(0);
const DOING_WORDS: [&str; 6] = [
    "starting",
    "reading stdin",
    "preparing the document",
    "writing the temporary file",
    "reading the decisions",
    "renaming the file",
];
const READING_STDIN: usize = 1;
const PREPARING: usize = 2;
const WRITING: usize = 3;
const READING_DECISIONS: usize = 4;
const RENAMING: usize = 5;

fn doing(what: usize) {
    DOING.store(what, Ordering::Relaxed);
}

/// The fields of a trace line for a failed file operation: fixed words and a number, no path.
fn failure(error: &io::Error) -> Value {
    json!({ "error": format!("{:?}", error.kind()), "os": error.raw_os_error() })
}

/// Where the JSON document of a byte stream ends, fed chunk by chunk: at the bracket that closes
/// the object or array the stream starts with. A stream that starts with anything else (a bare
/// string or number, or no JSON at all) ends only where the stream does: `record` keeps nothing
/// of it anyway.
#[derive(Debug, Default)]
struct DocumentEnd {
    /// A byte that is not white space was seen, and it was `{` or `[`.
    begun: bool,
    bracketed: bool,
    /// The objects and arrays that are open.
    depth: usize,
    in_string: bool,
    escaped: bool,
    ended: bool,
}

impl DocumentEnd {
    /// Takes the next bytes of the stream. True once the document is whole.
    fn feed(&mut self, bytes: &[u8]) -> bool {
        for &byte in bytes {
            if self.ended {
                break;
            }
            if !self.begun {
                if matches!(byte, b' ' | b'\t' | b'\n' | b'\r') {
                    continue;
                }
                self.begun = true;
                self.bracketed = matches!(byte, b'{' | b'[');
            }
            if !self.bracketed {
                break;
            }
            if self.in_string {
                // The bytes of a character beyond ASCII are never a quote or a backslash.
                match byte {
                    _ if self.escaped => self.escaped = false,
                    b'\\' => self.escaped = true,
                    b'"' => self.in_string = false,
                    _ => {}
                }
                continue;
            }
            match byte {
                b'"' => self.in_string = true,
                b'{' | b'[' => self.depth += 1,
                b'}' | b']' => {
                    self.depth = self.depth.saturating_sub(1);
                    self.ended = self.depth == 0;
                }
                _ => {}
            }
        }
        self.ended
    }
}

/// Why `read_document` stopped reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InputEnd {
    /// The document is whole.
    Document,
    /// The stream ended.
    EndOfInput,
    /// More than [`MAX_STDIN`] arrived.
    TooLarge,
    Failed,
}

impl InputEnd {
    fn words(self) -> &'static str {
        match self {
            Self::Document => "document complete",
            Self::EndOfInput => "end of input",
            Self::TooLarge => "too large",
            Self::Failed => "read error",
        }
    }
}

/// Reads the JSON document on `input` and stops at the bracket that closes it (what arrived in
/// the same read is kept, so that anything but white space after the document still makes the
/// input not JSON, as before).
///
/// `record` must not wait for its caller to close stdin. The whole document is in the pipe the
/// moment the caller wrote it, but the pipe closes only when the caller gets to close it, and a
/// caller that is busy, or that closes it only once its hook has ended, does not for seconds:
/// `record` then waited out its 2 s and exited 0 with nothing written, and the event was lost.
/// (That is how the kill run of docs/extension.md section 25 lost one hook event of 100: its
/// harness started a hook and then listed the machine's processes for more than 2 s without
/// running its event loop, which is what closes the pipe.)
pub(crate) fn read_document(input: &mut dyn Read) -> (Vec<u8>, InputEnd) {
    let mut bytes = Vec::new();
    let mut end = DocumentEnd::default();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        match input.read(&mut chunk) {
            Ok(0) => return (bytes, InputEnd::EndOfInput),
            Ok(n) => {
                bytes.extend_from_slice(&chunk[..n]);
                if bytes.len() as u64 > MAX_STDIN {
                    return (bytes, InputEnd::TooLarge);
                }
                if end.feed(&chunk[..n]) {
                    return (bytes, InputEnd::Document);
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return (bytes, InputEnd::Failed),
        }
    }
}

/// The whole command: reads the document on stdin, writes the spool file and then prints the
/// answer of section 5.6 or 5.7, within 2 s. Returns when done or when the time is up, whichever
/// comes first. The caller then exits with code 0.
///
/// What is written by then is kept. A spool file that is whole but still under its temporary
/// name (the rename was refused for longer than `record` may wait, or the time ran out between
/// the write and the rename) stays where it is, and the host takes it over
/// (`spool::ingest_files`). Nothing is kept only when no whole document arrived in time or the
/// spool folder could not be written.
pub fn record_main(root: PathBuf, source: String, phase: String) {
    let started = Instant::now();
    trace("record", "start", || json!({}));
    // The decisions of a session start may be read until then: what is left is the publish.
    let deadline = started + BUDGET - PUBLISH;
    // What to print. A fixed answer is known as soon as the payload is, and is printed whatever
    // else fails; the decisions of a session start are printed only when they were read in time.
    let plan = Arc::new(Mutex::new(answer::initial_plan(&source, &phase)));
    // The answer of a control file (section 4.13), which replaces any other pre-tool answer.
    let control: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let (done, wait) = mpsc::channel();
    let worker = (
        Arc::clone(&plan),
        Arc::clone(&control),
        root.clone(),
        source,
        phase,
    );
    std::thread::spawn(move || {
        let (plan, control, root, source, phase) = worker;
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0));
        doing(READING_STDIN);
        let reading = Instant::now();
        let (input, end) = read_document(&mut io::stdin().lock());
        trace("record", "input", || {
            json!({
                "bytes": input.len(),
                "ms": u64::try_from(reading.elapsed().as_millis()).unwrap_or(u64::MAX),
                "end": end.words(),
            })
        });
        if end == InputEnd::Failed {
            let _ = done.send(None);
            return;
        }
        doing(PREPARING);
        let planned = answer::plan(&source, &phase, &input, &cwd);
        *plan.lock().unwrap_or_else(PoisonError::into_inner) = planned.clone();
        let (controlled, extra) = controlled(&root, &source, &phase, &input);
        if controlled.is_some() {
            *control.lock().unwrap_or_else(PoisonError::into_inner) = controlled;
        }
        let read = answer_and_spool(
            &root,
            &source,
            &phase,
            &input,
            &cwd,
            now,
            std::process::id(),
            &planned,
            &extra,
            deadline,
            Box::new(|| {}),
            &|| {},
        );
        drop(input);
        let _ = done.send(read);
    });
    let waited = wait.recv_timeout(BUDGET.saturating_sub(started.elapsed()));
    let ms = || u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    match waited {
        Ok(_) => trace("record", "end", || json!({ "ms": ms() })),
        // Its time ran out (or its thread ended without a word): what it was still doing.
        Err(_) => trace("record", "gave-up", || {
            let doing = DOING_WORDS.get(DOING.load(Ordering::Relaxed));
            json!({ "ms": ms(), "while": doing.copied().unwrap_or("?") })
        }),
    }
    let read = waited.ok().flatten();
    let planned = plan.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let controlled = control
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let out = match (controlled, planned) {
        (Some(text), _) => Some(text),
        (None, planned @ Plan::Fixed(_)) => answer::render(&planned, &root),
        _ => read,
    };
    if let Some(text) = out {
        let mut stdout = io::stdout().lock();
        let _ = stdout.write_all(text.as_bytes());
        let _ = stdout.flush();
    }
}

/// The answer of the control file to a document (section 4.13), newline included, and what `record`
/// adds to its spool file.
fn controlled(root: &Path, source: &str, phase: &str, input: &[u8]) -> (Option<String>, Extra) {
    let mut extra = Extra {
        ancestry: ancestry(std::process::id()),
        delivered: None,
    };
    let mut answer = None;
    if phase == "pre"
        && let Ok(payload) = serde_json::from_slice::<Value>(input)
        && let Some((text, delivered)) = super::control::answer(root, source, &payload)
    {
        answer = Some(format!("{text}\n"));
        extra.delivered = delivered;
    }
    // First of all: Claude Code does not wait for the hook of an instruction (section 4.2), whose
    // turn a stop of the last one must not catch.
    if phase == "post" && super::control::any(root) {
        let payload = serde_json::from_slice::<Value>(input).unwrap_or(Value::Null);
        super::control::turned(root, source, &payload);
    }
    (answer, extra)
}

/// `record` for a document its caller has read already, as the hook of the app has it
/// (docs/desktop.md sections 4.6 and 5.9): writes the spool file and returns what to print, newline
/// included. The decisions of a session start are left out, because the hook opens no database.
pub(crate) fn record_read(root: &Path, source: &str, phase: &str, input: &[u8]) -> Option<String> {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0));
    let (controlled, extra) = controlled(root, source, phase, input);
    let mut document = input;
    let pid = std::process::id();
    if let Ok(Some(file)) =
        write_unpublished(root, source, phase, &mut document, &cwd, now, pid, &extra)
    {
        let _ = file.publish();
    }
    controlled.or_else(|| match answer::plan(source, phase, input, &cwd) {
        planned @ Plan::Fixed(_) => answer::render(&planned, root),
        _ => None,
    })
}

/// `record` after it read its input: the spool file, and the decisions a session start prints
/// when they are read by `deadline` (`None` for any other plan). `before_read` runs on the
/// reader's thread before it reads, and `spooled` once the file is published (seams for tests).
///
/// The answer is the journal as it was before the session start's own spool file. A running
/// host ingests a spool file within its 250 ms pass, on a busy machine before a read that came
/// after the write: the session start of a workspace the journal did not know would make it
/// known and be answered as a known one. So the read starts first, the file is written meanwhile
/// under its temporary name, which the host does not ingest, and gets its own name only once the
/// read ended or `deadline` passed.
///
/// The read has the time `record` has, not a budget of its own. On a loaded machine a read of a
/// few milliseconds waits hundreds of them for the processor and for the program's pages, and
/// its answer is as true as a fast one: a 300 ms budget of its own made `record` drop answers
/// that arrived while it was still writing its spool file (`tests/ext/answer.test.mjs`).
#[allow(clippy::too_many_arguments)]
fn answer_and_spool(
    root: &Path,
    source: &str,
    phase: &str,
    input: &[u8],
    cwd: &Path,
    now: i64,
    pid: u32,
    planned: &Plan,
    extra: &Extra,
    deadline: Instant,
    before_read: Box<dyn FnOnce() + Send>,
    spooled: &dyn Fn(),
) -> Option<String> {
    let reading = answer::start_render(planned, root, before_read);
    let mut reader = input;
    let written = write_unpublished(root, source, phase, &mut reader, cwd, now, pid, extra);
    match &written {
        Ok(Some(_)) => {}
        Ok(None) => trace("record", "nothing-to-keep", || json!({})),
        Err(error) => trace("record", "not-written", || failure(error)),
    }
    doing(READING_DECISIONS);
    let read = reading.and_then(|r| r.answer_by(deadline));
    if let Ok(Some(file)) = written {
        let _ = file.publish();
    }
    spooled();
    read
}

/// Hash and size of a file, and its text when it is small, valid UTF-8 and has no NUL byte.
/// A missing file, or one that is not a regular file, has all three null.
pub(super) fn capture(path: &Path) -> SpoolFile {
    let spelling = super::paths::clean(path.to_path_buf())
        .to_string_lossy()
        .into_owned();
    let missing = || SpoolFile {
        path: spelling.clone(),
        text: None,
        hash: None,
        size: None,
    };
    // A file that is there but cannot be read (it is locked, or not the person's) is not a missing
    // one: an edit of it created nothing.
    let unreadable = |size: u64| SpoolFile {
        size: Some(size),
        ..missing()
    };
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            return missing();
        }
        Err(_) => return unreadable(0),
    };
    if !meta.is_file() {
        return missing();
    }
    let Ok(mut file) = fs::File::open(path) else {
        return unreadable(meta.len());
    };
    let mut hasher = Sha256::new();
    let mut kept: Vec<u8> = Vec::new();
    let mut size: u64 = 0;
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => {
                hasher.update(&buffer[..n]);
                size += n as u64;
                if size <= MAX_CAPTURE {
                    kept.extend_from_slice(&buffer[..n]);
                }
            }
            Err(_) => return unreadable(meta.len()),
        }
    }
    let text = (size <= MAX_CAPTURE)
        .then(|| String::from_utf8(kept).ok())
        .flatten()
        .filter(|t| !t.contains('\0'));
    SpoolFile {
        path: spelling,
        text,
        hash: Some(hex::encode(hasher.finalize())),
        size: Some(size),
    }
}

/// The text of the last assistant message in the tail of a transcript (JSON lines).
fn last_assistant_text(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TRANSCRIPT_TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(TRANSCRIPT_TAIL).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut body: &str = &text;
    if start > 0 {
        // The first line is probably cut in half.
        body = body.split_once('\n').map_or("", |(_, rest)| rest);
    }
    for line in body.lines().rev() {
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let message = entry.get("message").unwrap_or(&entry);
        let assistant = entry.get("type").and_then(Value::as_str) == Some("assistant")
            || message.get("role").and_then(Value::as_str) == Some("assistant");
        if !assistant {
            continue;
        }
        let found = match message.get("content") {
            Some(Value::String(t)) => t.clone(),
            Some(Value::Array(blocks)) => blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        };
        if !found.trim().is_empty() {
            return Some(found);
        }
    }
    None
}

/// Does `act`, and again up to `times` while another program holds the file: 5 ms later, then after
/// twice as long each time. On Windows a virus scanner or an indexer has a file for some milliseconds
/// that it has just seen, and that says nothing of the file. Every other error is the answer at once.
pub(crate) fn while_held<T>(times: u32, mut act: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let mut delay = Duration::from_millis(5);
    for _ in 0..times {
        match act() {
            Err(error) if cfg!(windows) && held(&error) => {
                std::thread::sleep(delay);
                delay *= 2;
            }
            other => return other,
        }
    }
    act()
}

/// `fs::rename`, tried again for up to 635 ms. Well inside `BUDGET`.
pub(crate) fn rename_retrying(from: &Path, to: &Path) -> io::Result<()> {
    while_held(7, || fs::rename(from, to))
}

/// Reads a file of the data folder, tried again for up to 315 ms.
pub(crate) fn read_retrying(path: &Path) -> io::Result<Vec<u8>> {
    while_held(6, || fs::read(path))
}

/// Reads files as `read_retrying` does. After one that stayed held each is tried once: many of them
/// must not take 315 ms each.
#[derive(Default)]
pub(super) struct Reads {
    stayed: bool,
}

impl Reads {
    pub(super) fn read(&mut self, path: &Path) -> io::Result<Vec<u8>> {
        let read = while_held(if self.stayed { 0 } else { 6 }, || fs::read(path));
        self.stayed |= read.as_ref().is_err_and(held);
        read
    }
}

/// Removes a file of the data folder, tried again for up to 315 ms. One that is not there is removed.
pub(crate) fn remove_retrying(path: &Path) -> io::Result<()> {
    match while_held(6, || fs::remove_file(path)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Another program that holds a file for so many ms, and lets nobody else have it.
#[cfg(all(test, windows))]
pub(crate) fn hold_for(path: &Path, ms: u64) -> std::thread::JoinHandle<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let held = fs::File::options().read(true).share_mode(0).open(path);
    let held = held.unwrap();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        drop(held);
    })
}

/// How much of a Codex transcript `record` reads to find a command's exit code.
const CODEX_TAIL: u64 = 512 * 1024;
/// How long, and how often, it looks again for a line that is not written yet.
const CODEX_WAIT: Duration = Duration::from_millis(500);
const CODEX_STEP: Duration = Duration::from_millis(50);

/// The last `max` bytes of a file as text, without the line that the cut may have split.
fn tail_lines(path: &Path, max: u64) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(max);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if start > 0 {
        return Some(
            text.split_once('\n')
                .map_or(String::new(), |(_, r)| r.to_owned()),
        );
    }
    Some(text)
}

/// `{ exitCode, durationMs }` of the `CommandExecution` line of a Codex transcript whose
/// `payload.item.id` is `id` (the last such line), docs/extension.md section 5.5.
fn command_execution(path: &Path, id: &str) -> Option<Value> {
    let text = tail_lines(path, CODEX_TAIL)?;
    text.lines()
        .rev()
        .filter(|l| l.contains(id))
        .find_map(|line| {
            let entry: Value = serde_json::from_str(line).ok()?;
            let item = entry.get("payload")?.get("item")?;
            if item.get("type")?.as_str()? != "CommandExecution" || item.get("id")?.as_str()? != id
            {
                return None;
            }
            let duration = item.get("duration").and_then(|d| {
                let secs = d.get("secs")?.as_f64()?;
                let nanos = d.get("nanos").and_then(Value::as_f64).unwrap_or(0.0);
                Some((secs * 1000.0 + nanos / 1e6).round() as i64)
            });
            Some(json!({
                "exitCode": item.get("exit_code").and_then(Value::as_i64),
                "durationMs": duration,
            }))
        })
}

/// For a Codex `Bash` `PostToolUse`: the exit code and duration from the session transcript,
/// looking again every 50 ms for up to 500 ms when the line is not there yet.
fn codex_exit(payload: &Value) -> Option<Value> {
    let get = |k: &str| {
        payload
            .get(k)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
    };
    if get("hook_event_name") != Some("PostToolUse") || get("tool_name") != Some("Bash") {
        return None;
    }
    let (path, id) = (get("transcript_path")?, get("tool_use_id")?);
    let started = Instant::now();
    look_again(
        || command_execution(Path::new(path), id),
        || started.elapsed(),
        std::thread::sleep,
    )
}

/// What `look` finds, now or at one of the looks every `CODEX_STEP` until `CODEX_WAIT` has passed.
/// `elapsed` is the time since the first look and `rest` waits, so that the tests can count the
/// looks on a clock of their own.
fn look_again<T>(
    mut look: impl FnMut() -> Option<T>,
    elapsed: impl Fn() -> Duration,
    rest: impl Fn(Duration),
) -> Option<T> {
    loop {
        if let Some(found) = look() {
            return Some(found);
        }
        if elapsed() + CODEX_STEP > CODEX_WAIT {
            return None;
        }
        rest(CODEX_STEP);
    }
}

/// What `record` adds to a spool file besides the hook's own document.
#[derive(Debug, Clone, Default)]
pub(super) struct Extra {
    /// Up to 8 ancestors of the `record` process, nearest first (section 4.1).
    pub ancestry: Vec<Value>,
    /// The message of the person this pre-tool hook delivered (section 4.13).
    pub delivered: Option<String>,
}

/// The start time of a process in ms since the epoch, and its parent (Linux `/proc`).
#[cfg(target_os = "linux")]
fn process_info(pid: u32, boot_ms: i64, tick: i64) -> Option<(i64, u32)> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The command name can hold spaces and parentheses: the fields start after the last ')'.
    let rest = &stat[stat.rfind(')')? + 1..];
    let fields: Vec<&str> = rest.split_whitespace().collect();
    // fields[0] is field 3 (state), so field 4 (ppid) is fields[1] and field 22 is fields[19].
    let parent = fields.get(1)?.parse::<u32>().ok()?;
    let ticks = fields.get(19)?.parse::<i64>().ok()?;
    Some((boot_ms + ticks * 1000 / tick.max(1), parent))
}

/// Up to 8 ancestors of `pid` as `{ pid, start }`, nearest first (section 4.1).
#[cfg(target_os = "linux")]
fn ancestry(pid: u32) -> Vec<Value> {
    let boot_ms = fs::read_to_string("/proc/stat")
        .ok()
        .and_then(|stat| {
            stat.lines()
                .find_map(|l| l.strip_prefix("btime ")?.trim().parse::<i64>().ok())
        })
        .map_or(0, |secs| secs * 1000);
    // SAFETY: sysconf only reads a configuration value; it has no preconditions.
    let tick = i64::from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) } as i32);
    let mut found = Vec::new();
    let Some((_, mut parent)) = process_info(pid, boot_ms, tick) else {
        return found;
    };
    while parent > 1 && found.len() < 8 {
        let Some((start, next)) = process_info(parent, boot_ms, tick) else {
            break;
        };
        found.push(json!({ "pid": parent, "start": start }));
        parent = next;
    }
    found
}

/// The same as `lemonade-host mcp` reports its own (section 10.5, rule 3), so that both name the
/// agent process alike.
#[cfg(not(target_os = "linux"))]
fn ancestry(pid: u32) -> Vec<Value> {
    crate::mcp::process::ancestors(pid)
        .into_iter()
        .map(|process| json!({ "pid": process.pid, "start": process.start }))
        .collect()
}

/// Reads one document from `input` and writes one spool file below `root`. Returns the path of
/// the file, or `None` when there was nothing to keep (not JSON, too large, not an object).
pub fn record_run(
    root: &Path,
    source: &str,
    phase: &str,
    input: &mut dyn Read,
    cwd: &Path,
    now: i64,
    pid: u32,
) -> io::Result<Option<PathBuf>> {
    record_run_with(root, source, phase, input, cwd, now, pid, &Extra::default())
}

/// `record_run` with what `record` adds: the ancestry and a delivered message.
#[allow(clippy::too_many_arguments)]
pub(super) fn record_run_with(
    root: &Path,
    source: &str,
    phase: &str,
    input: &mut dyn Read,
    cwd: &Path,
    now: i64,
    pid: u32,
    extra: &Extra,
) -> io::Result<Option<PathBuf>> {
    match write_unpublished(root, source, phase, input, cwd, now, pid, extra)? {
        Some(file) => file.publish().map(Some),
        None => Ok(None),
    }
}

/// A spool file written under its temporary name, which the host does not ingest.
struct Unpublished {
    /// Still open: Windows can give it its name without opening it once more.
    file: fs::File,
    temporary: PathBuf,
    target: PathBuf,
}

impl Unpublished {
    /// Gives the file its own name, so that the host ingests it in its next pass. Returns that
    /// path.
    ///
    /// A file that cannot be renamed stays under its temporary name. It is whole, and the host
    /// takes over a temporary file whose `record` is gone (`spool::ingest_files`), so the event
    /// arrives a few seconds later instead of never: removing the file here, as `record` once
    /// did, dropped an event it had already written.
    fn publish(self) -> io::Result<PathBuf> {
        doing(RENAMING);
        let name = || json!({ "name": self.target.file_name().map(|n| n.to_string_lossy()) });
        let named = named_by_handle(&self.file, &self.target);
        drop(self.file);
        if !named && let Err(error) = rename_retrying(&self.temporary, &self.target) {
            trace("record", "not-published", || {
                let mut line = name();
                line["left"] = json!(true);
                if let (Some(line), Value::Object(why)) = (line.as_object_mut(), failure(&error)) {
                    line.extend(why);
                }
                line
            });
            return Err(error);
        }
        trace("record", "published", name);
        Ok(self.target)
    }
}

/// Gives the open `file` the name `target`, as a rename would. That one opens the file again, and a
/// virus scanner looks at it in between: an agent waits for this (docs/desktop.md section 17.1).
/// Whether it was done; a file system or a filter that cannot do it leaves the file as it was.
#[cfg(windows)]
fn named_by_handle(file: &fs::File, target: &Path) -> bool {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_RENAME_INFO, FileRenameInfo, SetFileInformationByHandle,
    };
    let name: Vec<u16> = target.as_os_str().encode_wide().collect();
    let at = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let size = at + size_of_val(name.as_slice()) + size_of::<u16>();
    let mut buffer = vec![
        0u64;
        size.div_ceil(size_of::<u64>())
            .max(size_of::<FILE_RENAME_INFO>())
    ];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // SAFETY: the buffer is aligned for the structure and has room for it, the name and a zero behind
    // it, and the handle is open.
    unsafe {
        // A file with the name is replaced, as `fs::rename` does.
        (*info).Anonymous.ReplaceIfExists = true;
        (*info).FileNameLength = size_of_val(name.as_slice()) as u32;
        let place = info.cast::<u8>().add(at).cast::<u16>();
        std::ptr::copy_nonoverlapping(name.as_ptr(), place, name.len());
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            size as u32,
        ) != 0
    }
}

#[cfg(not(windows))]
fn named_by_handle(_file: &fs::File, _target: &Path) -> bool {
    false
}

/// The spool file of `record_run_with`, written under its temporary name.
#[allow(clippy::too_many_arguments)]
fn write_unpublished(
    root: &Path,
    source: &str,
    phase: &str,
    input: &mut dyn Read,
    cwd: &Path,
    now: i64,
    pid: u32,
    extra: &Extra,
) -> io::Result<Option<Unpublished>> {
    if !["claude-code", "codex", "cursor"].contains(&source) || !["pre", "post"].contains(&phase) {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    input.take(MAX_STDIN + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_STDIN {
        return Ok(None);
    }
    let Ok(mut payload) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(None);
    };
    drop(bytes);
    if !payload.is_object() {
        return Ok(None);
    }
    let folder = payload
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
        .or_else(|| super::capture::workspace_root(source, &payload))
        .unwrap_or_else(|| cwd.to_string_lossy().into_owned());
    let hook = payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let files = super::capture::files(source, &payload, &folder);
    if source == "claude-code" && hook == "Stop" {
        let direct = payload
            .get("last_assistant_message")
            .and_then(Value::as_str)
            .is_some_and(|m| !m.trim().is_empty());
        if !direct
            && let Some(path) = payload.get("transcript_path").and_then(Value::as_str)
            && let Some(message) = last_assistant_text(Path::new(path))
        {
            let cut: String = message.chars().take(8000).collect();
            payload["lemon_message"] = Value::String(cut);
        }
    }
    if source == "codex"
        && let Some(exit) = codex_exit(&payload)
    {
        payload["lemon_exit"] = exit;
    }
    if let Some(message) = &extra.delivered {
        payload["lemon_delivered"] = Value::String(message.clone());
    }
    trim_payload(&mut payload);
    let doc = json!({
        "v": 1, "source": source, "phase": phase, "at": now, "cwd": folder, "pid": pid,
        "ancestry": extra.ancestry, "payload": payload, "files": files,
    });
    debug_assert!(serde_json::from_value::<SpoolDoc>(doc.clone()).is_ok());
    let spool = root.join("spool");
    // Only the first event finds none. The agent waits for every one, and on Windows the look at
    // where the root lies takes longer than writing the file.
    if !spool.is_dir() {
        if root.is_absolute() {
            // Creates a missing root as the host wants it: private to its owner.
            let _ = crate::wire::private_dir(root);
        }
        fs::create_dir_all(&spool)?;
    }
    let salt = uuid::Uuid::new_v4().simple().to_string();
    let name = format!("{:016}-{pid}-{}.json", now.max(0), &salt[..4]);
    let temporary = spool.join(format!("{name}.tmp"));
    let target = spool.join(&name);
    let bytes = serde_json::to_vec(&doc).map_err(io::Error::other)?;
    let write = || -> io::Result<fs::File> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::{Foundation::GENERIC_WRITE, Storage::FileSystem::DELETE};
            // The right that a new name needs.
            options.access_mode(GENERIC_WRITE | DELETE);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        file.write_all(&bytes)?;
        file.flush()?;
        Ok(file)
    };
    doing(WRITING);
    let file = match write() {
        Ok(file) => file,
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    };
    trace(
        "record",
        "written",
        || json!({ "name": name, "bytes": bytes.len() }),
    );
    Ok(Some(Unpublished {
        file,
        temporary,
        target,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::Shared;
    use std::cell::Cell;

    const CODEX: &str = include_str!("../../tests/journal/fixtures/codex-0.177.4-transcript.jsonl");

    /// Looks for the exit code of the recorded failing `npm test` while the transcript gets its
    /// line at `written` ms, on a clock that only the waits move, each by `step` ms. Returns what
    /// was found, how often it looked and when it was done.
    fn looked(written: Option<u64>, step: u64) -> (Option<Value>, usize, u64) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rollout.jsonl");
        let lines: Vec<&str> = CODEX.lines().collect();
        let line: Value = serde_json::from_str(lines[0]).unwrap();
        let id = line["payload"]["item"]["id"].as_str().unwrap();
        fs::write(&path, format!("{}\n", lines[1])).unwrap();
        let (clock, looks) = (Cell::new(0), Cell::new(0));
        let write = || {
            if written.is_some_and(|at| at <= clock.get()) {
                fs::write(&path, format!("{}\n{}\n", lines[1], lines[0])).unwrap();
            }
        };
        write();
        let found = look_again(
            || {
                looks.set(looks.get() + 1);
                command_execution(&path, id)
            },
            || Duration::from_millis(clock.get()),
            |wait| {
                assert_eq!(wait, Duration::from_millis(50));
                clock.set(clock.get() + step);
                write();
            },
        );
        (found, looks.get(), clock.get())
    }

    #[test]
    fn the_exit_code_of_codex_is_looked_for_at_once_then_every_50_ms_for_500_ms() {
        let exit = Some(json!({"exitCode": 1, "durationMs": 151}));
        // The line is there: one look and no wait.
        assert_eq!(looked(Some(0), 50), (exit.clone(), 1, 0));
        // Written 200 ms after the hook started, and just before the last look.
        assert_eq!(looked(Some(200), 50), (exit.clone(), 5, 200));
        assert_eq!(looked(Some(500), 50), (exit.clone(), 11, 500));
        // Never written, or written too late: it gives up after 500 ms.
        assert_eq!(looked(None, 50), (None, 11, 500));
        assert_eq!(looked(Some(501), 50), (None, 11, 500));
        // On a busy machine each wait takes longer: fewer looks, and no wait past the 500 ms but
        // the one that was running.
        assert_eq!(looked(Some(200), 180), (exit, 3, 360));
        assert_eq!(looked(None, 180), (None, 4, 540));
    }

    /// What `record_main` prints for `input`, with `spooled` run once the spool file is written.
    fn answer(root: &Path, input: &[u8], cwd: &Path, spooled: &dyn Fn()) -> Option<String> {
        let deadline = Instant::now() + BUDGET - PUBLISH;
        answer_with(root, input, cwd, deadline, Box::new(|| {}), spooled)
    }

    /// `answer` with the deadline of the read and what runs on the reader's thread before it.
    fn answer_with(
        root: &Path,
        input: &[u8],
        cwd: &Path,
        deadline: Instant,
        before_read: Box<dyn FnOnce() + Send>,
        spooled: &dyn Fn(),
    ) -> Option<String> {
        let planned = answer::plan("claude-code", "post", input, cwd);
        let extra = Extra::default();
        answer_and_spool(
            root,
            "claude-code",
            "post",
            input,
            cwd,
            1_800_000_000_000,
            4242,
            &planned,
            &extra,
            deadline,
            before_read,
            spooled,
        )
    }

    /// A journal with no workspace yet and a repository for it: (folder, repository, root).
    fn rig() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let repo = crate::journal::canonicalize(dir.path())
            .unwrap()
            .join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let root = dir.path().join("root");
        fs::create_dir_all(&root).unwrap();
        Shared::open(&root).with(|_| Ok(())).unwrap();
        assert!(root.join(super::super::FILE).exists(), "a journal exists");
        (dir, repo, root)
    }

    fn session_start(repo: &Path, session: &str) -> Vec<u8> {
        let payload = json!({"session_id": session, "hook_event_name": "SessionStart",
                             "cwd": repo, "source": "startup"});
        serde_json::to_vec(&payload).unwrap()
    }

    /// The names in `<root>/spool` that end with `suffix`.
    fn spooled_with(root: &Path, suffix: &str) -> usize {
        fs::read_dir(root.join("spool")).map_or(0, |entries| {
            entries
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().ends_with(suffix))
                .count()
        })
    }

    /// A session start is answered from the journal as it was before its own spool file. A
    /// running host ingests that file within its 250 ms pass, on a busy machine before a read
    /// that came after the write: a workspace unknown when the session started must not become
    /// known to the very session start that made it known (docs/extension.md section 4.7:
    /// nothing is printed for an unknown workspace).
    #[test]
    fn a_session_start_is_answered_from_the_journal_before_its_own_spool_file() {
        let (_dir, repo, root) = rig();
        let host = Shared::open(&root);
        let start = |session: &str| session_start(&repo, session);
        let ingested = Cell::new(0);
        let first = answer(&root, &start("first-session"), &repo, &|| {
            ingested.set(host.ingest_spool_files().files);
        });
        assert_eq!(ingested.get(), 1, "the host ingested the session start");
        assert_eq!(
            first, None,
            "the workspace was unknown when this session started"
        );
        // The host knows the workspace now: the next session start gets the instruction.
        let next = answer(&root, &start("second-session"), &repo, &|| {});
        assert!(next.is_some(), "a known workspace gets the instruction");
    }

    /// The spool file is written while the journal is read, but under its temporary name until
    /// the read ended: a host that ingests the spool in the meantime finds nothing, and the read
    /// still sees the journal as it was before this session start.
    #[test]
    fn the_spool_file_waits_under_its_temporary_name_until_the_read_ended() {
        let (_dir, repo, root) = rig();
        let seen = Arc::new(Mutex::new(None));
        let (before, spool_root) = (Arc::clone(&seen), root.clone());
        let before_read = Box::new(move || {
            // Wait until the file is written, then ingest as a running host's pass would.
            let until = Instant::now() + Duration::from_secs(5);
            while spooled_with(&spool_root, ".json.tmp") == 0 && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            let written = spooled_with(&spool_root, ".json.tmp");
            let ingested = Shared::open(&spool_root).ingest_spool_files().files;
            *before.lock().unwrap() = Some((written, ingested));
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        let first = answer_with(
            &root,
            &session_start(&repo, "first-session"),
            &repo,
            deadline,
            before_read,
            &|| {},
        );
        assert_eq!(
            *seen.lock().unwrap(),
            Some((1, 0)),
            "written before the read, ingested by nobody"
        );
        assert_eq!(first, None, "the workspace was unknown when it started");
        assert_eq!(spooled_with(&root, ".json"), 1, "published after the read");
        assert_eq!(spooled_with(&root, ".tmp"), 0);
    }

    /// Docs/extension.md chapter 16: who sees the name of a spool file sees all of it.
    #[test]
    fn a_spool_file_is_whole_once_it_has_its_name() {
        const FILES: usize = 200;
        let (_dir, repo, root) = rig();
        fs::create_dir_all(root.join("spool")).unwrap();
        let body = json!({ "hook_event_name": "Stop", "cwd": repo, "text": "x".repeat(20_000) });
        let body = body.to_string().into_bytes();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for n in 0..FILES {
                    let mut input = body.as_slice();
                    let done = record_run(&root, "cursor", "post", &mut input, &repo, n as i64, 7);
                    assert!(done.unwrap().is_some());
                }
            });
            let mut seen = std::collections::BTreeSet::new();
            let until = Instant::now() + Duration::from_secs(60);
            while seen.len() < FILES && Instant::now() < until {
                for entry in fs::read_dir(root.join("spool")).unwrap().flatten() {
                    let path = entry.path();
                    if path.extension().is_some_and(|end| end == "json") && !seen.contains(&path) {
                        SpoolDoc::parse(&fs::read(&path).unwrap()).unwrap();
                        seen.insert(path);
                    }
                }
            }
            assert_eq!(seen.len(), FILES);
        });
        assert_eq!(spooled_with(&root, ".tmp"), 0);
    }

    /// A name that is taken is replaced either way, and a handle that may not rename, as on a file
    /// system that knows no such thing, leaves it to the rename.
    #[test]
    fn a_spool_file_gets_its_name_by_its_handle_or_without() {
        use std::io::Write as _;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.json");
        for (n, may) in [true, false, true, false].into_iter().enumerate() {
            let temporary = dir.path().join("a.json.tmp");
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(windows)]
            if may {
                use std::os::windows::fs::OpenOptionsExt;
                options.access_mode(0x4000_0000 | 0x0001_0000);
            }
            let mut file = options.open(&temporary).unwrap();
            write!(file, "{n}").unwrap();
            if cfg!(windows) && !may {
                assert!(!named_by_handle(&file, &target));
            }
            let unpublished = Unpublished {
                file,
                temporary: temporary.clone(),
                target: target.clone(),
            };
            assert_eq!(unpublished.publish().unwrap(), target);
            assert_eq!(fs::read_to_string(&target).unwrap(), n.to_string());
            assert!(!temporary.exists());
        }
    }

    /// The read has the time `record` has. On a loaded machine a read of a few milliseconds
    /// can end after 300 ms; its answer is printed (it was dropped when the read had a budget
    /// of 300 ms of its own, and `record` then printed nothing at all).
    #[test]
    fn a_read_that_ends_after_300_ms_is_printed() {
        let (_dir, repo, root) = rig();
        // The first session start makes the workspace known.
        answer(&root, &session_start(&repo, "first"), &repo, &|| {
            Shared::open(&root).ingest_spool_files();
        });
        let started = Instant::now();
        let slow = answer_with(
            &root,
            &session_start(&repo, "second"),
            &repo,
            started + BUDGET - PUBLISH,
            Box::new(|| std::thread::sleep(Duration::from_millis(500))),
            &|| {},
        );
        let slow = slow.expect("a read that ends within the budget is printed");
        assert!(slow.contains("SessionStart"), "{slow}");
        assert!(
            started.elapsed() >= Duration::from_millis(500),
            "the read was slow"
        );
    }

    /// A read that has not ended by the deadline prints nothing, and the spool file is
    /// published all the same.
    #[test]
    fn a_read_past_the_deadline_prints_nothing_and_the_file_is_published() {
        let (_dir, repo, root) = rig();
        answer(&root, &session_start(&repo, "first"), &repo, &|| {
            Shared::open(&root).ingest_spool_files();
        });
        let started = Instant::now();
        let late = answer_with(
            &root,
            &session_start(&repo, "second"),
            &repo,
            started + Duration::from_millis(100),
            Box::new(|| std::thread::sleep(Duration::from_millis(600))),
            &|| {},
        );
        assert_eq!(late, None);
        assert!(
            started.elapsed() < Duration::from_millis(600),
            "it did not wait for the read"
        );
        assert_eq!(
            spooled_with(&root, ".json"),
            1,
            "the second file is published"
        );
        assert_eq!(spooled_with(&root, ".tmp"), 0);
    }

    /// Stdin whose writer wrote `parts` and then keeps it open: a read after the last part would
    /// wait for the writer, which is what `record` must not do once it has the document.
    struct HeldOpen {
        parts: std::collections::VecDeque<Vec<u8>>,
    }

    impl HeldOpen {
        fn of<const N: usize>(parts: [&[u8]; N]) -> Self {
            Self {
                parts: parts.iter().map(|part| part.to_vec()).collect(),
            }
        }

        /// One byte a read, as a slow writer gives them.
        fn byte_by_byte(bytes: &[u8]) -> Self {
            Self {
                parts: bytes.iter().map(|byte| vec![*byte]).collect(),
            }
        }
    }

    impl Read for HeldOpen {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let part = self
                .parts
                .pop_front()
                .expect("record reads on after the document was whole: it waits for its caller");
            buffer[..part.len()].copy_from_slice(&part);
            Ok(part.len())
        }
    }

    /// The event the kill run lost (docs/extension.md section 25, N5): the caller wrote the whole
    /// document and did not get to close stdin for more than 2 s. `record` waited for the end of
    /// input, gave up and exited 0 with nothing written. It takes the document when it is whole.
    #[test]
    fn the_document_is_taken_when_it_is_whole_not_when_its_writer_closes_stdin() {
        let payload = br#"{"session_id":"s","hook_event_name":"PostToolUse","cwd":"/"}"#;
        let (read, end) = read_document(&mut HeldOpen::of([payload]));
        assert_eq!(end, InputEnd::Document);
        assert_eq!(read, payload);
        // In several writes, with white space before it: whole at the last bracket.
        let mut writes = HeldOpen::of([b" \r\n\t{\"a\":", b"[1,{\"b\":2}", b"]}"]);
        let (read, end) = read_document(&mut writes);
        assert_eq!(end, InputEnd::Document);
        assert_eq!(read, b" \r\n\t{\"a\":[1,{\"b\":2}]}");
        // An array is whole at its bracket too (and `record` then keeps nothing of it).
        let (read, end) = read_document(&mut HeldOpen::of([b"[1,2,3]"]));
        assert_eq!(
            (read.as_slice(), end),
            (&b"[1,2,3]"[..], InputEnd::Document)
        );
    }

    /// Brackets, quotes and backslashes inside strings do not end the document, wherever a read
    /// ends: the same bytes one at a time.
    #[test]
    fn brackets_and_quotes_inside_strings_do_not_end_the_document() {
        let payload = json!({
            "session_id": "s", "hook_event_name": "PostToolUse", "cwd": "C:\\work\\",
            "tool_input": {"command": "echo \"}]\" && echo '{' \\", "text": "caf\u{e9} } \u{4e2d} ] \u{1F34B}"},
            "tool_response": [{"stdout": "}}}\\\""}, [], {}, "]"],
        });
        let bytes = serde_json::to_vec(&payload).unwrap();
        let (read, end) = read_document(&mut HeldOpen::byte_by_byte(&bytes));
        assert_eq!(end, InputEnd::Document);
        assert_eq!(serde_json::from_slice::<Value>(&read).unwrap(), payload);
        // Every prefix is unfinished: the document ends at its last byte and nowhere before.
        for cut in 0..bytes.len() {
            let (read, end) = read_document(&mut io::Cursor::new(&bytes[..cut]));
            assert_eq!(
                (read.len(), end),
                (cut, InputEnd::EndOfInput),
                "cut at {cut}"
            );
        }
    }

    /// What arrived in the read that brought the last bracket is kept, so input that goes on
    /// after its document is still not JSON and nothing of it is kept, as before.
    #[test]
    fn what_follows_the_document_in_the_same_read_is_kept() {
        let (read, end) = read_document(&mut HeldOpen::of([b"{\"a\":1}\n"]));
        assert_eq!(
            (read.as_slice(), end),
            (&b"{\"a\":1}\n"[..], InputEnd::Document)
        );
        let (read, end) = read_document(&mut HeldOpen::of([b"{\"a\":1} and more"]));
        assert_eq!(end, InputEnd::Document);
        assert!(serde_json::from_slice::<Value>(&read).is_err());
        let dir = tempfile::tempdir().unwrap();
        let kept = record_run(
            dir.path(),
            "claude-code",
            "post",
            &mut read.as_slice(),
            dir.path(),
            1_800_000_000_000,
            4242,
        );
        assert!(kept.unwrap().is_none(), "nothing is kept of it");
    }

    /// Input that does not start with an object or an array has no bracket to end at, and an
    /// unfinished document has not reached it: both end where the input does.
    #[test]
    fn anything_but_a_whole_document_is_read_to_the_end_of_input() {
        for input in [
            &b""[..],
            b"   ",
            b"42",
            b"\"a string with a } in it\"",
            b"not JSON at all {}",
            b"{\"a\":[1,2",
            b"{\"a\":\"}",
        ] {
            let (read, end) = read_document(&mut io::Cursor::new(input));
            assert_eq!(
                (read.as_slice(), end),
                (input, InputEnd::EndOfInput),
                "{}",
                String::from_utf8_lossy(input)
            );
        }
    }

    /// More than 8 MiB is not read on: `record` keeps nothing of it.
    #[test]
    fn input_above_the_limit_is_not_read_on() {
        let mut endless = io::repeat(b' ');
        let (read, end) = read_document(&mut endless);
        assert_eq!(end, InputEnd::TooLarge);
        assert!(read.len() as u64 > MAX_STDIN);
        // Exactly the limit is a document.
        let mut bytes = b"{\"pad\":\"".to_vec();
        bytes.resize(usize::try_from(MAX_STDIN).unwrap() - 2, b'p');
        bytes.extend_from_slice(b"\"}");
        let (read, end) = read_document(&mut io::Cursor::new(&bytes));
        assert_eq!((read.len(), end), (bytes.len(), InputEnd::Document));
    }

    /// A spool file that cannot get its own name stays under its temporary name, whole, and the
    /// host takes it over: the event arrives later instead of never. (`record` removed the file
    /// when its rename failed, and exited 0.)
    #[test]
    fn a_file_that_cannot_be_renamed_stays_and_the_host_takes_it_over() {
        let (_dir, repo, root) = rig();
        let input = session_start(&repo, "kept");
        let file = write_unpublished(
            &root,
            "claude-code",
            "post",
            &mut input.as_slice(),
            &repo,
            1_800_000_000_000,
            4242,
            &Extra::default(),
        )
        .unwrap()
        .expect("a session start is kept");
        let (temporary, target) = (file.temporary.clone(), file.target.clone());
        // Something that is not a file has the name: the rename fails however often it is tried.
        fs::create_dir_all(target.join("in the way")).unwrap();
        assert!(file.publish().is_err());
        assert!(temporary.is_file(), "the written file is still there");
        let written: SpoolDoc = serde_json::from_slice(&fs::read(&temporary).unwrap()).unwrap();
        assert_eq!(written.payload["session_id"], "kept");

        let host = Shared::open(&root);
        // Its writer may still be about to rename it: the host leaves a new file alone.
        assert_eq!(host.ingest_spool_files().files, 0);
        assert!(temporary.is_file());
        // Later, with the name free again, the host renames it itself and ingests it.
        fs::remove_dir_all(&target).unwrap();
        let earlier = std::time::SystemTime::now() - super::super::spool::ADOPT_AFTER * 2;
        fs::File::options()
            .write(true)
            .open(&temporary)
            .unwrap()
            .set_modified(earlier)
            .unwrap();
        let report = host.ingest_spool_files();
        assert_eq!((report.files, report.bad), (1, 0));
        assert_eq!(spooled_with(&root, ".tmp"), 0);
        assert_eq!(spooled_with(&root, ".json"), 0);
        // The session start reached the journal: its workspace is known to the next one.
        let next = answer(&root, &session_start(&repo, "next"), &repo, &|| {});
        assert!(next.is_some(), "the journal has the session start");
    }
}
