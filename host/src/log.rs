//! `<root>/logs/host.log`: what the host of a window says when something went wrong
//! (docs/desktop.md section 16.4).
//!
//! That host runs without streams (section 3.1). `open` puts a pipe in the place of its standard
//! error, and what comes out of it is written with the time by a thread of its own. So a line of any
//! module gets there by `eprintln!`, and so do the last words of the runtime; nobody who says
//! something waits for the disk, and none of them fails when the disk is full. The programs the host
//! starts have streams of their own.
//!
//! All lines that wait are one write at the end of the file, which is opened for it: on Windows with a
//! program that looks at every written file an opening takes 10 ms and more, and one for each line lost
//! most of what a host said right before its end. A second start, the host that takes the place of this
//! one and an emptied folder (section 14.4) need nothing else: none of them can break a line, and none is
//! left with a file that has another name by now.
use crate::{
    transport::log::{now_ms, utc},
    wire,
};
use anyhow::{Result, ensure};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex, OnceLock, PoisonError, TryLockError,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

/// A file above this size becomes the old one.
pub const LIMIT: u64 = 1024 * 1024;
pub const NAME: &str = "host.log";
pub const OLD: &str = "host.old.log";
/// The files of the window's program (desktop/life/log.ts).
const OF_THE_WINDOW: [&str; 2] = ["window.log", "window.old.log"];
/// For how long a sentence that comes again is only counted.
const AGAIN: Duration = Duration::from_secs(60);
/// The longest sentence, in characters.
const LONGEST: usize = 1_000;
/// How many sentences are remembered at a time.
const MOST: usize = 200;
/// How many lines wait for the disk. What comes on top of them is dropped.
const QUEUE: usize = 1_000;
/// The most that is written at once, in bytes. It is above the longest line.
const BATCH: usize = 64 * 1024;
/// How long a write waits for another program that writes, and the end of the host for its log.
const PATIENCE: Duration = Duration::from_millis(500);
/// The line that says that everything before it is to be written now. Nothing else says a NUL.
const FLUSH: &str = "\0";

/// A sentence that was written, and how often it came again since.
struct Said {
    at: Instant,
    again: u32,
}

/// The log below a data folder.
pub struct Log {
    root: PathBuf,
    limit: u64,
    said: HashMap<String, Said>,
    /// Whole lines that are written next.
    waiting: String,
}

impl Log {
    pub fn new(root: &Path) -> Self {
        Self::with_limit(root, LIMIT)
    }

    pub fn with_limit(root: &Path, limit: u64) -> Self {
        Self {
            root: root.to_owned(),
            limit,
            said: HashMap::new(),
            waiting: String::new(),
        }
    }

    /// Writes a sentence with the time, or counts it when it stands there since less than a minute.
    /// Never fails: what cannot be written is dropped.
    pub fn say(&mut self, text: &str, now: Instant) {
        self.take(text, now);
        self.put();
    }

    /// `say` without the write, which `put` does for all that was taken.
    fn take(&mut self, text: &str, now: Instant) {
        self.count_over(now);
        let Some(text) = sentence(text) else { return };
        if let Some(said) = self.said.get_mut(&text) {
            said.again += 1;
            return;
        }
        if self.said.len() >= MOST {
            self.count_all();
        }
        self.add(&text);
        let at = now;
        self.said.insert(text, Said { at, again: 0 });
    }

    /// Writes how often each sentence came again whose minute is over.
    pub fn settle(&mut self, now: Instant) {
        self.count_over(now);
        self.put();
    }

    fn count_over(&mut self, now: Instant) {
        let over: Vec<String> = self
            .said
            .iter()
            .filter(|(_, said)| now.saturating_duration_since(said.at) >= AGAIN)
            .map(|(text, _)| text.clone())
            .collect();
        for text in over {
            let again = self.said.remove(&text).map_or(0, |said| said.again);
            if again > 0 {
                self.add(&counted(&text, again));
                // One that goes on has a line for each minute.
                self.said.insert(text, Said { at: now, again: 0 });
            }
        }
    }

    /// The same for all of them, before the host ends.
    pub fn settle_all(&mut self) {
        self.count_all();
        self.put();
    }

    fn count_all(&mut self) {
        for (text, said) in std::mem::take(&mut self.said) {
            if said.again > 0 {
                self.add(&counted(&text, said.again));
            }
        }
    }

    /// A line with the time of now. What has no room beside it is written first.
    fn add(&mut self, text: &str) {
        let line = format!("{} {text}\n", utc(now_ms()));
        let most = usize::try_from(self.limit).map_or(BATCH, |limit| limit.min(BATCH));
        if self.waiting.len() + line.len() > most {
            self.put();
            // Another program has the file for so long that there is no room for more.
            self.waiting.clear();
        }
        self.waiting += &line;
    }

    /// Writes the lines that wait. They stay only when another program has the file: then the next write
    /// has them too.
    fn put(&mut self) {
        if !self.waiting.is_empty() && self.append(&self.waiting).unwrap_or(true) {
            self.waiting.clear();
        }
    }

    /// False when nothing was written because another program has the file.
    fn append(&self, lines: &str) -> Result<bool> {
        // A folder that was removed while the host still runs does not come back for this.
        ensure!(self.root.is_dir(), "The data folder is gone");
        let folder = self.root.join("logs");
        wire::private_dir(&folder)?;
        let path = folder.join(NAME);
        if self.is_full(&path, lines) {
            let file = open(&path)?;
            // Only who has the file for itself gives it the other name, and only while it is the full
            // one: another program can have done so a moment ago.
            if locked(&file) && self.is_full(&path, lines) {
                // A file that keeps its name becomes larger, and no line is lost for it.
                let _ = fs::rename(&path, folder.join(OLD));
            }
        }
        let mut file = open(&path)?;
        locked(&file);
        match write_at_end(&mut file, lines) {
            Err(error) if is_held(&error) => Ok(false),
            written => Ok(written.map(|()| true)?),
        }
    }

    fn is_full(&self, path: &Path, lines: &str) -> bool {
        fs::metadata(path)
            .is_ok_and(|meta| meta.len() > 0 && meta.len() + lines.len() as u64 > self.limit)
    }
}

fn write_at_end(file: &mut fs::File, lines: &str) -> io::Result<()> {
    // A full disk can have kept a half of the line before this one.
    let half = file.seek(SeekFrom::End(-1)).is_ok() && {
        let mut last = [0];
        file.read_exact(&mut last)?;
        last != *b"\n"
    };
    let start = if half { "\n" } else { "" };
    file.write_all(format!("{start}{lines}").as_bytes())
}

/// Windows lets nobody read or write what another program has locked (`ERROR_LOCK_VIOLATION`).
fn is_held(error: &io::Error) -> bool {
    cfg!(windows) && error.raw_os_error() == Some(33)
}

fn counted(text: &str, again: u32) -> String {
    let times = if again == 1 { "time" } else { "times" };
    format!("{text} ({again} more {times})")
}

/// One line without the characters that move a cursor, and without the name of the host, which the
/// file has. `None` for an empty one.
fn sentence(text: &str) -> Option<String> {
    let text = text.trim();
    let text = text
        .strip_prefix("LEMON host:")
        .unwrap_or(text)
        .trim_start();
    let plain = |c: char| if c.is_control() { ' ' } else { c };
    let mut line: String = text.chars().take(LONGEST).map(plain).collect();
    if text.chars().nth(LONGEST).is_some() {
        line.push('…');
    }
    (!line.is_empty()).then_some(line)
}

fn open(path: &Path) -> Result<fs::File> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        ensure!(meta.is_file(), "The log is no file");
    }
    let mut options = fs::File::options();
    // Windows locks no file that can only be appended to.
    options.create(true).read(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok(options.open(path)?)
}

/// Waits a moment until no other program has the file. False when one still has it: elsewhere than on
/// Windows the lines are written anyway, for one write at the end of a file is whole.
fn locked(file: &fs::File) -> bool {
    let until = Instant::now() + PATIENCE;
    loop {
        match file.try_lock() {
            Ok(()) => return true,
            Err(fs::TryLockError::WouldBlock) if Instant::now() < until => {
                thread::sleep(Duration::from_millis(5));
            }
            Err(_) => return false,
        }
    }
}

/// The log of this process, and what tells that everything said before `FLUSH` was written.
struct Open {
    log: Mutex<Log>,
    flushed: Mutex<mpsc::Receiver<()>>,
}

static OPEN: OnceLock<Open> = OnceLock::new();

/// Whether everything before the last `FLUSH` was written, for the one who may not wait for a
/// channel: a handler of a signal.
static WRITTEN: AtomicBool = AtomicBool::new(false);

/// From now on what this process says on its standard error stands in `host.log` of `root`, and a
/// crash with its place in the code. Without a pipe or a thread everything goes on as before.
pub fn open_for(root: &Path) {
    let Ok((out, end)) = io::pipe() else { return };
    let (flushed, wait) = mpsc::channel();
    let open = Open {
        log: Mutex::new(Log::new(root)),
        flushed: Mutex::new(wait),
    };
    if OPEN.set(open).is_err() {
        return;
    }
    let (send, lines) = mpsc::sync_channel(QUEUE);
    let (begins, begun) = mpsc::channel::<()>();
    let begins_too = begins.clone();
    let reads = thread::Builder::new()
        .name("log-in".to_owned())
        .spawn(move || {
            drop(begins);
            read(out, &send);
        });
    let writes = thread::Builder::new()
        .name("log-out".to_owned())
        .spawn(move || {
            drop(begins_too);
            write(&lines, &flushed);
        });
    // Nothing comes: this ends once both have begun. A thread that has not begun when another one
    // runs out of stack does not begin any more, and what the host said last would be lost.
    let _ = begun.recv();
    if reads.is_ok() && writes.is_ok() && stream::take(end) {
        std::panic::set_hook(Box::new(crashed));
    }
}

/// Hands over line after line and never waits: a pipe that is full would stop who says something.
fn read(mut out: io::PipeReader, lines: &mpsc::SyncSender<String>) {
    let mut line = Vec::new();
    let mut piece = [0; 4096];
    loop {
        let read = match out.read(&mut piece) {
            Ok(0) => return,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        };
        for byte in &piece[..read] {
            if *byte == b'\n' {
                let _ = lines.try_send(String::from_utf8_lossy(&line).into_owned());
                line.clear();
            } else if line.len() < 4 * LONGEST + 4 {
                line.push(*byte);
            }
        }
    }
}

fn write(lines: &mpsc::Receiver<String>, flushed: &mpsc::Sender<()>) {
    let Some(open) = OPEN.get() else { return };
    loop {
        let line = lines.recv_timeout(Duration::from_secs(1));
        let mut log = open.log.lock().unwrap_or_else(PoisonError::into_inner);
        let first = match line {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                log.settle(Instant::now());
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        // No more than can wait, so that a crash gets its turn while somebody says more and more.
        for line in std::iter::once(first).chain(lines.try_iter().take(QUEUE)) {
            if line == FLUSH {
                log.settle_all();
                WRITTEN.store(true, Ordering::Release);
                let _ = flushed.send(());
            } else {
                log.take(&line, Instant::now());
            }
        }
        log.put();
    }
}

/// Before the process ends: what was said is written. Does nothing without an open log.
pub fn close() {
    let Some(open) = OPEN.get() else { return };
    eprintln!("{FLUSH}");
    let flushed = open.flushed.lock().unwrap_or_else(PoisonError::into_inner);
    let _ = flushed.recv_timeout(PATIENCE);
}

/// Whether `open_for` was called.
pub fn is_open() -> bool {
    OPEN.get().is_some()
}

/// Writes the place of a crash at once: the process may be gone before a thread gets to it. The text
/// of a crash can hold what the code worked on, such as the words that were cut at a wrong place. Only
/// one that stands in the code as it is is said too.
fn crashed(crash: &std::panic::PanicHookInfo<'_>) {
    let place = crash.location().map_or_else(
        || "an unknown place".to_owned(),
        |at| format!("{}:{}:{}", at.file(), at.line(), at.column()),
    );
    let text = match crash.payload().downcast_ref::<&'static str>() {
        Some(text) => format!("A part of the host crashed at {place}: {text}"),
        None => format!("A part of the host crashed at {place}"),
    };
    let Some(open) = OPEN.get() else { return };
    let until = Instant::now() + PATIENCE;
    // The crash can be one of the log itself.
    while Instant::now() < until {
        let mut log = match open.log.try_lock() {
            Ok(log) => log,
            Err(TryLockError::Poisoned(log)) => log.into_inner(),
            Err(TryLockError::WouldBlock) => {
                thread::sleep(Duration::from_millis(5));
                continue;
            }
        };
        return log.say(&text, Instant::now());
    }
}

/// Empties the logs of the host and of the window (section 14.4).
pub fn empty(root: &Path) {
    let mut log = OPEN
        .get()
        .map(|open| open.log.lock().unwrap_or_else(PoisonError::into_inner));
    if let Some(log) = &mut log {
        log.said.clear();
        log.waiting.clear();
    }
    for name in [NAME, OLD].into_iter().chain(OF_THE_WINDOW) {
        let _ = fs::remove_file(root.join("logs").join(name));
    }
}

#[cfg(unix)]
mod stream {
    use std::{io::PipeWriter, os::fd::AsRawFd, sync::atomic::Ordering};

    /// Puts `end` in the place of the standard error of this process.
    pub fn take(end: PipeWriter) -> bool {
        // SAFETY: both numbers are open streams of this process, and the second stays one. The
        // function that is set does nothing but wait.
        unsafe {
            if libc::dup2(end.as_raw_fd(), libc::STDERR_FILENO) < 0 {
                return false;
            }
            let wait: extern "C" fn(libc::c_int) = wait;
            libc::signal(libc::SIGABRT, wait as libc::sighandler_t);
        }
        true
    }

    /// The runtime ends a process that has no stack or no memory left right after it said so. This
    /// thread waits until those of the log wrote it down, half a second at most; then the process
    /// ends as it would have.
    extern "C" fn wait(_: libc::c_int) {
        const LINE: &[u8] = b"\0\n";
        let pause = libc::timespec {
            tv_sec: 0,
            tv_nsec: 5_000_000,
        };
        super::WRITTEN.store(false, Ordering::Release);
        // SAFETY: write and nanosleep may be called in a signal handler, and nothing is asked of
        // their answers.
        unsafe { libc::write(libc::STDERR_FILENO, LINE.as_ptr().cast(), LINE.len()) };
        for _ in 0..100 {
            if super::WRITTEN.load(Ordering::Acquire) {
                return;
            }
            // SAFETY: as above.
            unsafe { libc::nanosleep(&raw const pause, std::ptr::null_mut()) };
        }
    }
}

#[cfg(windows)]
mod stream {
    use std::{io::PipeWriter, os::windows::io::IntoRawHandle};
    use windows_sys::Win32::Foundation::HANDLE;

    const STD_ERROR_HANDLE: u32 = -12i32 as u32;

    /// Puts `end` in the place of the standard error of this process.
    pub fn take(end: PipeWriter) -> bool {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn SetStdHandle(which: u32, handle: HANDLE) -> i32;
        }
        // SAFETY: the handle is open, and stays so for as long as the process lives.
        unsafe { SetStdHandle(STD_ERROR_HANDLE, end.into_raw_handle()) != 0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: &str = "0000-00-00T00:00:00Z ";

    fn read_log(root: &Path, name: &str) -> String {
        fs::read_to_string(root.join("logs").join(name)).unwrap_or_default()
    }

    /// The sentences of a file. Fails for a line without a time.
    fn sentences(root: &Path, name: &str) -> Vec<String> {
        let text = read_log(root, name);
        assert!(text.is_empty() || text.ends_with('\n'), "{text:?}");
        text.lines()
            .map(|line| {
                let (time, said) = line.split_at(DAY.len());
                let form: String = time
                    .chars()
                    .map(|c| if c.is_ascii_digit() { '0' } else { c })
                    .collect();
                assert_eq!(form, DAY, "{line}");
                said.to_owned()
            })
            .collect()
    }

    #[test]
    fn a_line_is_the_time_and_the_sentence() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::new(dir.path());
        let now = Instant::now();
        log.say("LEMON host: The disk\tis full.\r", now);
        log.say("   ", now);
        log.say(&"ä".repeat(LONGEST + 5), now);
        let said = sentences(dir.path(), NAME);
        assert_eq!(said[0], "The disk is full.");
        assert_eq!(said[1], format!("{}…", "ä".repeat(LONGEST)));
        assert_eq!(said.len(), 2);
    }

    #[test]
    fn a_sentence_that_comes_again_within_a_minute_is_counted() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::new(dir.path());
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        for second in 0..=59 {
            log.say("No answer.", at(second));
        }
        log.say("Something else.", at(30));
        assert_eq!(
            sentences(dir.path(), NAME),
            ["No answer.", "Something else."]
        );
        // Nobody says anything any more, and the count is written.
        log.settle(at(61));
        let said = sentences(dir.path(), NAME);
        assert_eq!(said[2], "No answer. (59 more times)");
        // It goes on: the next minute has a line of its own, and one more in it is counted too.
        log.say("No answer.", at(62));
        log.settle_all();
        let said = sentences(dir.path(), NAME);
        assert_eq!(said[3..], ["No answer. (1 more time)"]);
        // After a minute without it the sentence is a new one.
        log.say("No answer.", at(200));
        assert_eq!(sentences(dir.path(), NAME)[4], "No answer.");
    }

    #[test]
    fn a_full_file_becomes_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::with_limit(dir.path(), 400);
        let now = Instant::now();
        for n in 0..100 {
            log.say(&format!("Sentence {n}."), now);
        }
        let size = |name: &str| {
            fs::metadata(dir.path().join("logs").join(name))
                .unwrap()
                .len()
        };
        assert!((1..=400).contains(&size(NAME)) && (1..=400).contains(&size(OLD)));
        let mut said = sentences(dir.path(), OLD);
        said.extend(sentences(dir.path(), NAME));
        let last: Vec<String> = (100 - said.len()..100)
            .map(|n| format!("Sentence {n}."))
            .collect();
        assert_eq!(said, last, "the newest stand in both files, in their order");
        let names = fs::read_dir(dir.path().join("logs")).unwrap().count();
        assert_eq!(names, 2);
    }

    #[test]
    fn lines_that_are_written_at_once_turn_the_file_over_as_one() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::with_limit(dir.path(), 400);
        let now = Instant::now();
        for n in 0..8 {
            log.say(&format!("Before {n}."), now);
        }
        assert!(read_log(dir.path(), NAME).len() < 400);
        // Together they cross the limit, though the first of them has room.
        for n in 0..5 {
            log.take(&format!("Together {n}."), now);
        }
        assert_eq!(sentences(dir.path(), NAME).len(), 8, "none is written yet");
        log.put();
        let of = |what: &str, count| -> Vec<String> {
            (0..count).map(|n| format!("{what} {n}.")).collect()
        };
        assert_eq!(sentences(dir.path(), OLD), of("Before", 8));
        assert_eq!(sentences(dir.path(), NAME), of("Together", 5));
        // More than a file may hold: no file gets larger for it, and the newest stand there.
        for n in 0..50 {
            log.take(&format!("Many {n}."), now);
        }
        log.put();
        let mut said = sentences(dir.path(), OLD);
        said.extend(sentences(dir.path(), NAME));
        assert!(
            [OLD, NAME]
                .iter()
                .all(|name| read_log(dir.path(), name).len() <= 400)
        );
        assert_eq!(said, of("Many", 50)[50 - said.len()..]);
    }

    #[test]
    fn a_write_has_an_upper_bound_and_whole_lines() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::new(dir.path());
        let long = "x".repeat(LONGEST - 10);
        let mut most = 0;
        for n in 0..150 {
            log.take(&format!("{n} {long}"), Instant::now());
            most = most.max(log.waiting.len());
        }
        assert!((BATCH - 2 * LONGEST..=BATCH).contains(&most), "{most}");
        let written = sentences(dir.path(), NAME).len();
        assert!((1..150).contains(&written), "{written}");
        log.put();
        assert_eq!(sentences(dir.path(), NAME).len(), 150);
    }

    #[test]
    fn lines_wait_for_a_file_that_another_program_has() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::new(dir.path());
        log.say("One.", Instant::now());
        let held = open(&dir.path().join("logs").join(NAME)).unwrap();
        held.lock().unwrap();
        log.take("Two.", Instant::now());
        log.say("Three.", Instant::now());
        held.unlock().unwrap();
        log.say("Four.", Instant::now());
        assert_eq!(
            sentences(dir.path(), NAME),
            ["One.", "Two.", "Three.", "Four."]
        );
    }

    /// The host that is replaced, a second start and the next one write beside each other.
    #[test]
    fn two_programs_break_no_line_of_each_other_and_lose_none() {
        let dir = tempfile::tempdir().unwrap();
        // Room for all of them in the two files.
        let limit = 40_000;
        thread::scope(|scope| {
            for who in 0..4 {
                let root = dir.path();
                scope.spawn(move || {
                    let mut log = Log::with_limit(root, limit);
                    for n in 0..200 {
                        log.say(
                            &format!("{who} says {n} {}", "x".repeat(40)),
                            Instant::now(),
                        );
                    }
                });
            }
        });
        let mut said = sentences(dir.path(), OLD);
        assert!(!said.is_empty(), "the file was never full");
        said.extend(sentences(dir.path(), NAME));
        for who in 0..4 {
            let own = said
                .iter()
                .filter(|s| s.starts_with(&format!("{who} says")));
            let own: Vec<_> = own
                .map(|s| s.split(' ').nth(2).unwrap().parse::<u32>().unwrap())
                .collect();
            assert_eq!(own, (0..200).collect::<Vec<_>>(), "program {who}");
        }
    }

    #[test]
    fn a_half_line_of_a_full_disk_is_no_part_of_the_next() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::new(dir.path());
        log.say("One.", Instant::now());
        let path = dir.path().join("logs").join(NAME);
        let mut file = fs::File::options().append(true).open(&path).unwrap();
        file.write_all(b"2027-01-15T08:00:00Z Ha").unwrap();
        log.say("Two.", Instant::now());
        assert_eq!(sentences(dir.path(), NAME), ["One.", "Ha", "Two."]);
    }

    #[test]
    fn what_cannot_be_written_stops_nobody() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        fs::write(&logs, "no folder").unwrap();
        let mut log = Log::new(dir.path());
        log.say("One.", Instant::now());
        fs::remove_file(&logs).unwrap();
        log.say("Two.", Instant::now());
        assert_eq!(sentences(dir.path(), NAME), ["Two."]);
        // The data folder was removed: nothing makes it again.
        let gone = dir.path().join("gone");
        Log::new(&gone).say("Three.", Instant::now());
        assert!(!gone.exists());
    }

    #[test]
    fn emptying_takes_the_logs_of_both_programs() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir(&logs).unwrap();
        for name in [NAME, OLD, "window.log", "window.old.log", "link.log"] {
            fs::write(logs.join(name), "x\n").unwrap();
        }
        empty(dir.path());
        let left: Vec<_> = fs::read_dir(&logs)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, ["link.log"], "only the log of the links stays");
    }

    #[cfg(unix)]
    #[test]
    fn nobody_else_may_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        Log::new(dir.path()).say("One.", Instant::now());
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let logs = dir.path().join("logs");
        assert_eq!((mode(&logs), mode(&logs.join(NAME))), (0o700, 0o600));
    }
}
