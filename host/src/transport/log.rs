//! `logs/link.log`: one line per link state change (docs/remote.md, section 6).
//!
//! `<UTC time> <ref> <event> [<reason>]`. A ref is the only name of a device
//! that appears. Keys, addresses, ports, paths, labels, request contents and
//! raw operating system errors are never written: the arguments of
//! [`Log::record`] cannot carry them, because the event and the reason are
//! fixed words and the ref is checked.
//!
//! The file is at most [`LIMIT`] bytes. Before a line would pass the bound,
//! `link.log` becomes `link.1.log` (the older rotated file is deleted), so the
//! two files together stay under twice the bound. Writing never fails the
//! caller: every error is dropped, and the next line tries again.
use crate::wire;
use std::{
    fmt, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub const LIMIT: u64 = 1024 * 1024;
const NAME: &str = "link.log";
const ROTATED: &str = "link.1.log";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    Added,
    Removed,
    Damaged,
    Connected,
    Closed,
    Superseded,
    Refused,
}

impl Event {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Added => "added",
            Self::Removed => "removed",
            Self::Damaged => "damaged",
            Self::Connected => "connected",
            Self::Closed => "closed",
            Self::Superseded => "superseded",
            Self::Refused => "refused",
        }
    }
}

impl fmt::Display for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The only reasons a line carries.
pub mod reason {
    /// The peer ended the channel, or the connection failed.
    pub const ENDED: &str = "ended";
    /// Nothing arrived for 45 s.
    pub const SILENT: &str = "silent";
    /// The handshake did not prove the pinned key.
    pub const KEY: &str = "key";
}

pub struct Log {
    state: Mutex<State>,
}

struct State {
    dir: PathBuf,
    limit: u64,
    file: Option<fs::File>,
    len: u64,
}

impl Log {
    /// The log of a host root: `<root>/logs/link.log`. Nothing is created until the first line.
    pub fn new(root: &Path) -> Self {
        Self::with_limit(&root.join("logs"), LIMIT)
    }

    pub fn with_limit(dir: &Path, limit: u64) -> Self {
        Self {
            state: Mutex::new(State {
                dir: dir.to_owned(),
                limit,
                file: None,
                len: 0,
            }),
        }
    }

    /// Appends one line at the current time. Never fails and never panics.
    pub fn record(&self, peer: &str, event: Event, reason: Option<&str>) {
        self.record_at(now_ms(), peer, event, reason);
    }

    pub fn record_at(&self, at_ms: u64, peer: &str, event: Event, reason: Option<&str>) {
        let line = line(at_ms, peer, event, reason);
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.append(line.as_bytes()).is_err() {
            // The next line starts again from a fresh open.
            state.file = None;
        }
    }
}

fn line(at_ms: u64, peer: &str, event: Event, reason: Option<&str>) -> String {
    let peer = if is_ref(peer) { peer } else { "-" };
    let word = |text: &str| text.bytes().all(|b| b.is_ascii_lowercase());
    match reason.filter(|r| !r.is_empty() && word(r)) {
        Some(reason) => format!("{} {peer} {event} {reason}\n", utc(at_ms)),
        None => format!("{} {peer} {event}\n", utc(at_ms)),
    }
}

/// `c-` or `h-` and 16 lowercase hex digits.
fn is_ref(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 18
        && matches!(bytes[0], b'c' | b'h')
        && bytes[1] == b'-'
        && bytes[2..]
            .iter()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl State {
    fn append(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.file.is_none() {
            self.open()?;
        }
        let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
        if self.len > 0 && self.len.saturating_add(size) > self.limit {
            self.rotate()?;
        }
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| io::Error::other("log closed"))?;
        file.write_all(bytes)?;
        self.len += size;
        Ok(())
    }

    fn open(&mut self) -> io::Result<()> {
        wire::private_dir(&self.dir).map_err(io::Error::other)?;
        let path = self.dir.join(NAME);
        if let Ok(meta) = fs::symlink_metadata(&path)
            && !meta.file_type().is_file()
        {
            return Err(io::Error::other("log path is not a file"));
        }
        // A new log gets its list while it is still a temporary file; an old one
        // gets it here, before the next line is written.
        #[cfg(windows)]
        {
            if !path.exists() {
                let temp = tempfile::Builder::new()
                    .prefix(".link-")
                    .suffix(".tmp")
                    .tempfile_in(&self.dir)?;
                wire::acl::protect(temp.path()).map_err(io::Error::other)?;
                match temp.persist_noclobber(&path) {
                    Err(e) if e.error.kind() != io::ErrorKind::AlreadyExists => return Err(e.error),
                    _ => {}
                }
            }
            wire::acl::protect(&path).map_err(io::Error::other)?;
        }
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&path)?;
        self.len = file.metadata()?.len();
        self.file = Some(file);
        Ok(())
    }

    fn rotate(&mut self) -> io::Result<()> {
        // The handle must be closed before the rename on Windows.
        self.file = None;
        let rotated = self.dir.join(ROTATED);
        match fs::remove_file(&rotated) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        fs::rename(self.dir.join(NAME), &rotated)?;
        self.open()
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// `2026-12-16T13:58:02Z`, from Unix milliseconds.
pub fn utc(ms: u64) -> String {
    let seconds = ms / 1000;
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Days since 1970-01-01 to a civil date (proleptic Gregorian).
    let z = i64::try_from(days).unwrap_or(0) + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const PEER: &str = "c-1a2b3c4d5e6f7a8b";

    #[test]
    fn utc_is_iso_and_exact() {
        assert_eq!(utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc(1_800_000_000_000), "2027-01-15T08:00:00Z");
        // 2024-02-29 is a leap day; 2100-03-01 is not preceded by one.
        assert_eq!(utc(1_709_210_096_000), "2024-02-29T12:34:56Z");
        assert_eq!(utc(4_107_542_400_000), "2100-03-01T00:00:00Z");
        assert_eq!(utc(999), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn a_line_has_time_ref_event_and_an_optional_reason() {
        assert_eq!(
            line(1_800_000_000_000, PEER, Event::Closed, Some(reason::SILENT)),
            format!("2027-01-15T08:00:00Z {PEER} closed silent\n")
        );
        assert_eq!(
            line(0, PEER, Event::Added, None),
            format!("1970-01-01T00:00:00Z {PEER} added\n")
        );
        // Anything that is not a ref or a lowercase word is dropped, not written.
        let hostile = line(0, "C:\\Users\\me\\key", Event::Added, Some("a b\nc"));
        assert_eq!(hostile, "1970-01-01T00:00:00Z - added\n");
        assert_eq!(hostile.lines().count(), 1);
    }

    #[test]
    fn the_bound_is_one_mebibyte() {
        assert_eq!(LIMIT, 1_048_576);
    }

    #[test]
    fn it_rotates_at_the_bound_and_keeps_two_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        let log = Log::with_limit(&dir, 400);
        for n in 0..200u64 {
            log.record_at(n * 1000, PEER, Event::Connected, None);
        }
        let current = fs::metadata(dir.join(NAME)).unwrap().len();
        let rotated = fs::metadata(dir.join(ROTATED)).unwrap().len();
        assert!(current > 0 && current <= 400, "link.log is {current}");
        assert!(rotated > 0 && rotated <= 400, "link.1.log is {rotated}");
        let mut names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, [ROTATED, NAME]);
        // Every line in both files is whole, and the newest line is in link.log.
        for name in [NAME, ROTATED] {
            let text = fs::read_to_string(dir.join(name)).unwrap();
            assert!(text.ends_with('\n'));
            assert!(
                text.lines()
                    .all(|l| l.ends_with(&format!("{PEER} connected")))
            );
        }
        let last = fs::read_to_string(dir.join(NAME)).unwrap();
        assert!(
            last.lines()
                .last()
                .unwrap()
                .starts_with("1970-01-01T00:03:19Z")
        );
    }

    #[test]
    fn an_existing_log_continues_and_counts_its_size() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        Log::with_limit(&dir, 150).record_at(0, PEER, Event::Added, None);
        // A new process opens the same file and rotates by what is already in it.
        let again = Log::with_limit(&dir, 150);
        for _ in 0..5 {
            again.record_at(0, PEER, Event::Removed, None);
        }
        assert!(fs::metadata(dir.join(ROTATED)).is_ok());
        assert!(fs::metadata(dir.join(NAME)).unwrap().len() <= 150);
    }

    #[test]
    fn writing_never_fails_the_caller() {
        let tmp = tempfile::tempdir().unwrap();
        // A file where the folder should be: the log cannot open, and says nothing.
        let blocked = tmp.path().join("logs");
        fs::write(&blocked, b"not a folder").unwrap();
        let log = Log::with_limit(&blocked, LIMIT);
        log.record(PEER, Event::Added, None);
        log.record(PEER, Event::Closed, Some(reason::ENDED));
        // Once the obstacle is gone, the next line is written.
        fs::remove_file(&blocked).unwrap();
        log.record(PEER, Event::Connected, None);
        let text = fs::read_to_string(blocked.join(NAME)).unwrap();
        assert!(text.contains("connected") && text.lines().count() == 1);
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        Log::with_limit(&dir, LIMIT).record(PEER, Event::Added, None);
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join(NAME)), 0o600);
    }

    #[cfg(windows)]
    #[test]
    fn the_file_has_a_protected_list_new_and_old() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        Log::with_limit(&dir, LIMIT).record(PEER, Event::Added, None);
        wire::acl::seen::assert_private(&dir.join(NAME));
        // A log that an older build made, with the rules of its folder, is repaired at the next line.
        let output = std::process::Command::new("icacls.exe")
            .arg(dir.join(NAME))
            .arg("/reset")
            .output()
            .unwrap();
        assert!(output.status.success());
        Log::with_limit(&dir, LIMIT).record(PEER, Event::Closed, None);
        wire::acl::seen::assert_private(&dir.join(NAME));
        // A rotated log keeps it, and so does the new one.
        let small = Log::with_limit(&dir, 100);
        for _ in 0..4 {
            small.record(PEER, Event::Connected, None);
        }
        wire::acl::seen::assert_private(&dir.join(NAME));
        wire::acl::seen::assert_private(&dir.join(ROTATED));
    }
}
