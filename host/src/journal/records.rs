//! What the host says of its records (docs/desktop.md section 16.1): it cannot write them now, or a
//! store that could not be read is kept under another name.
use super::{
    FILE, Held, Journal, Shared, internal, is_damage, rows, schema, set_aside, unavailable, wait,
};
use crate::{
    api::{ApiError, ErrorKind, refuse},
    approval::record::next_seq,
    coded,
    coded::Coded,
    why::Unwritable,
};
use anyhow::Result;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{PoisonError, atomic::Ordering},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// How many bytes must fit before the records count as writable again.
const ROOM: usize = 4 << 20;

/// Between the name of the store and the time at which it was set aside.
const MARK: &str = ".damaged-";

/// The name for a store that is set aside now: later than those that are kept already, also when the
/// clock was set back meanwhile. The newest is the one the window speaks of.
pub(super) fn kept_name(root: &Path) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0));
    let newest = kept(root).first().map_or(0, |(at, _)| *at);
    format!("{FILE}{MARK}{}", now.max(newest.saturating_add(1)))
}

/// The stores of `root` that could not be read, each with the time in its name, the newest first.
fn kept(root: &Path) -> Vec<(i64, PathBuf)> {
    let prefix = format!("{FILE}{MARK}");
    let mut found: Vec<(i64, PathBuf)> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let at = entry.file_name().to_str()?.strip_prefix(&prefix)?.parse();
            Some((at.ok()?, entry.path()))
        })
        .collect();
    found.sort_by(|a, b| b.cmp(a));
    found
}

/// The files of the stores that could not be read, each with its WAL.
pub(crate) fn kept_files(root: &Path) -> Vec<PathBuf> {
    kept(root)
        .into_iter()
        .flat_map(|(_, path)| {
            let mut wal = path.clone().into_os_string();
            wal.push("-wal");
            [path, wal.into()]
        })
        .collect()
}

/// After a file did not fit or could not be made, nobody tries another one for this long: that a quota is
/// used up shows in no free space.
const NOT_AGAIN: Duration = Duration::from_secs(5);

/// What is known of the room in the data folder, looked at once a second while it is full.
#[derive(Debug, Default)]
pub(super) struct Room {
    /// When a file did not fit last.
    full: Option<Instant>,
}

impl Room {
    /// Whether there is room again. `free`: how many bytes the system says this person can still write.
    /// `write` writes a file: whether it fits, `None` when it could not even begin.
    fn is_there(&mut self, free: Option<u64>, write: impl FnOnce() -> Option<bool>) -> bool {
        if free.is_some_and(|free| free < ROOM as u64)
            || self.full.is_some_and(|at| at.elapsed() < NOT_AGAIN)
        {
            return false;
        }
        let fits = write();
        self.full = (fits != Some(true)).then(Instant::now);
        fits == Some(true)
    }
}

/// How many bytes this person can still write in `root`, as the system counts them.
#[cfg(unix)]
fn free(root: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(root.as_os_str().as_bytes()).ok()?;
    let mut found = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // Sound: the path ends with a zero, and the struct is only read when the call has filled it.
    let found = unsafe {
        if libc::statvfs(path.as_ptr(), found.as_mut_ptr()) != 0 {
            return None;
        }
        found.assume_init()
    };
    #[allow(
        clippy::unnecessary_cast,
        reason = "the types differ between the systems"
    )]
    Some((found.f_bavail as u64).saturating_mul(found.f_frsize as u64))
}

/// How many bytes this person can still write in `root`, as the system counts them.
#[cfg(windows)]
fn free(root: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<u16> = root.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // Sound: the path ends with a zero, and the call only writes the one number.
    let found = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &raw mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (found != 0).then_some(free)
}

/// Whether a file of the size of a large transaction can be written in `root`, `None` when no file can
/// be made there. It has no name any more when it is written, so nothing of it stays, however this ends.
fn fits(root: &Path) -> Option<bool> {
    let path = root.join("room.tmp");
    let mut file = fs::File::create(&path).ok()?;
    let is_nameless = fs::remove_file(&path).is_ok();
    let piece = [0u8; 64 * 1024];
    let fits = (0..ROOM / piece.len()).all(|_| file.write_all(&piece).is_ok());
    drop(file);
    // On Windows a program that looks at the new file for a moment can keep its name there.
    if !is_nameless {
        let _ = fs::remove_file(&path);
    }
    Some(fits)
}

fn unwritable(kind: Unwritable) -> Coded {
    match kind {
        Unwritable::Full => coded!(
            "records.full",
            json!({}),
            "The disk is full. LEMON cannot keep what happens now."
        ),
        Unwritable::ReadOnly => coded!(
            "records.readOnly",
            json!({}),
            "LEMON may not write in its data folder. It cannot keep what happens now."
        ),
        Unwritable::Other => coded!(
            "records.unwritable",
            json!({}),
            "LEMON cannot write its records. It cannot keep what happens now."
        ),
    }
}

/// Has what is stored next come after the number `told` that the waiters heard while nothing could be
/// stored (`Held::say`).
pub(super) fn go_past(c: &Connection, told: i64) -> rusqlite::Result<()> {
    if told > 0 {
        c.execute(
            "UPDATE meta SET value=?1 WHERE key='seq' AND value<?1",
            [told],
        )?;
    }
    Ok(())
}

impl Journal {
    /// The highest number a waiter was or is told.
    pub(crate) fn newest(&self) -> Result<i64> {
        Ok(rows::current_seq(&self.db)?.max(self.told))
    }

    /// Writes a row that nobody reads: what keeps the store from being written shows here too. The
    /// value is another one each time, as SQLite does not write a row that stays the same.
    fn try_write(&mut self) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO meta(key, value) VALUES ('tried', 1)
             ON CONFLICT(key) DO UPDATE SET value=value+1",
            [],
        )?;
        Ok(tx.commit()?)
    }

    /// Keeps why a transaction could not be written, for `Held::explain`: on a disk that is almost full
    /// a small one can still be written after it.
    pub(super) fn keep_reason(&mut self, error: &anyhow::Error) {
        self.refused = self.unwritable(error);
    }

    /// Why `error` came, `None` when it is no matter of the disk or the folder.
    fn unwritable(&self, error: &anyhow::Error) -> Option<Unwritable> {
        let kind = Unwritable::of(error)?;
        // SQLite knows a full disk only by ENOSPC. A quota or a limit for files is one to the person.
        #[cfg(unix)]
        if kind == Unwritable::Other {
            // Sound: the handle is the open one of this journal, and the call only reads a number.
            let refused = unsafe { rusqlite::ffi::sqlite3_system_errno(self.db.handle()) };
            if matches!(refused, libc::EDQUOT | libc::EFBIG) {
                return Some(Unwritable::Full);
            }
        }
        Some(kind)
    }
}

impl Held {
    fn has_room(&self) -> bool {
        let mut room = self.room.lock().unwrap_or_else(PoisonError::into_inner);
        room.is_there(free(&self.root), || fits(&self.root))
    }

    fn known(&self) -> Option<Unwritable> {
        *self
            .unwritable
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn set_unwritable(&self, now: Option<Unwritable>) -> bool {
        let mut known = self
            .unwritable
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        std::mem::replace(&mut *known, now) != now
    }

    /// The journal cannot be written. The window hears of it although no row can say so.
    fn say(&self, kind: Unwritable, journal: Option<&mut Journal>) -> ApiError {
        if self.set_unwritable(Some(kind)) {
            if let Some(journal) = journal
                && let Ok(newest) = journal.newest()
            {
                journal.told = newest + 1;
            }
            wait::wake();
        }
        refuse(ErrorKind::Internal, unwritable(kind))
    }

    /// The refusal of a request when the journal did not open.
    pub(super) fn not_open(&self, error: &anyhow::Error) -> ApiError {
        match Unwritable::of(error) {
            Some(kind) => self.say(kind, None),
            None => unavailable(),
        }
    }

    /// Why a request failed inside: it says so when nothing can be written, and a store with damage
    /// is set aside. Opening reads a few pages of the store, so damage in another one shows only when
    /// a request reads it.
    pub(super) fn explain(&self, open: &mut Option<Journal>, error: ApiError) -> ApiError {
        let Some(journal) = open else { return error };
        if let Some(kind) = journal.refused.take() {
            return self.say(kind, Some(journal));
        }
        let damaged = match journal.try_write() {
            Ok(()) => self.may_check() && journal.is_damaged(),
            Err(tried) if is_damage(&tried) => true,
            Err(tried) => {
                return match journal.unwritable(&tried) {
                    Some(kind) => self.say(kind, Some(journal)),
                    None => error,
                };
            }
        };
        if damaged {
            let _ = schema::leave_wal(&journal.db, true);
            *open = None;
            if set_aside(&self.root).is_ok() {
                // What this process remembers is about the old store: its sessions, its numbers. The
                // host ends, and the window starts one that knows only the new store (section 16.2).
                self.set_aside.store(true, Ordering::SeqCst);
            }
        }
        error
    }
}

impl Shared {
    /// What the window says of the records, `None` when there is nothing to say.
    pub(crate) fn records(&self) -> Option<Coded> {
        if let Some(kind) = self.held.known() {
            return Some(unwritable(kind));
        }
        let (at, path) = kept(self.root()).into_iter().next()?;
        let path = path.to_string_lossy();
        Some(coded!(
            "records.kept",
            json!({ "path": path, "at": at }),
            "LEMON could not read its records and began new ones."
        ))
    }

    /// Whether the records can be written again. Looks only when they could not.
    pub(crate) fn write_again(&self) {
        if self.held.known().is_none() || !self.held.has_room() {
            return;
        }
        let _ = self.with(|j| {
            // The number moves, so the window asks and finds that there is nothing to say any more.
            j.transact(next_seq).map_err(internal)?;
            self.held.set_unwritable(None);
            Ok(())
        });
    }

    /// Whether the store was set aside since this host started.
    pub(crate) fn is_set_aside(&self) -> bool {
        self.held.set_aside.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_is_looked_for_without_writing_a_file_each_second() {
        let mut room = Room::default();
        let never = || -> Option<bool> { panic!("no file is written") };
        let much = Some(u64::MAX);
        assert!(!room.is_there(Some(ROOM as u64 - 1), never));
        // A quota shows in no number of the system, and can be so full that no file can even be made.
        for full in [None, Some(false)] {
            assert!(!room.is_there(much, || full));
            assert!(!room.is_there(much, never), "{full:?}");
            room.full = Instant::now().checked_sub(NOT_AGAIN);
        }
        assert!(room.is_there(much, || Some(true)));
        assert!(
            room.is_there(None, || Some(true)),
            "a system that says nothing"
        );
    }

    #[test]
    fn what_is_free_is_asked_of_the_system() {
        let dir = tempfile::tempdir().unwrap();
        assert!(free(dir.path()).is_some_and(|free| free > 0));
        assert_eq!(free(&dir.path().join("not there")), None);
        assert_eq!(fits(dir.path()), Some(true));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn a_damaged_store_that_is_held_keeps_its_wal() {
        let dir = tempfile::tempdir().unwrap();
        let wal = format!("{FILE}-wal");
        fs::write(dir.path().join(FILE), "damaged").unwrap();
        fs::write(dir.path().join(&wal), "its WAL").unwrap();
        let other = super::super::hold_for(&dir.path().join(FILE), 2_000);
        assert!(set_aside(dir.path()).is_err());
        other.join().unwrap();
        assert_eq!(fs::read(dir.path().join(&wal)).unwrap(), b"its WAL");
        assert_eq!(kept(dir.path()), []);
        let other = super::super::hold_for(&dir.path().join(FILE), 100);
        set_aside(dir.path()).unwrap();
        other.join().unwrap();
        let files = kept_files(dir.path());
        let texts: Vec<_> = files.iter().map(|path| fs::read(path).unwrap()).collect();
        assert_eq!(texts, [b"damaged".to_vec(), b"its WAL".to_vec()]);
    }

    /// A virus scanner or an indexer has a file of the store in the moment in which a host opens it.
    #[cfg(windows)]
    #[test]
    fn a_store_that_is_held_for_a_moment_is_opened_for_writing() {
        use std::os::windows::fs::OpenOptionsExt;
        let write = |shared: &Shared| shared.with(|j| j.transact(next_seq).map_err(internal));
        let dir = tempfile::tempdir().unwrap();
        for suffix in ["", "-wal", "-shm"] {
            // Others may have nothing of the file, or may read it.
            for share in [0, 1] {
                let mut journal = Journal::open(dir.path()).unwrap();
                journal.transact(next_seq).unwrap();
                // As a host leaves its store that was killed: with the two files beside it.
                schema::leave_wal(&journal.db, true).unwrap();
                drop(journal);
                let path = dir.path().join(format!("{FILE}{suffix}"));
                let other = fs::File::options().read(true).share_mode(share).open(path);
                let other = other.unwrap();
                let holds = std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(150));
                    drop(other);
                });
                let shared = Shared::open(dir.path());
                write(&shared).unwrap_or_else(|e| panic!("{suffix} {share}: {}", e.message));
                holds.join().unwrap();
                assert_eq!(shared.records(), None);
            }
        }
        // One that may only be read is not waited for.
        let store = dir.path().join(FILE);
        let set = |is_only_read: bool| {
            let mut may = fs::metadata(&store).unwrap().permissions();
            may.set_readonly(is_only_read);
            fs::set_permissions(&store, may).unwrap();
        };
        set(true);
        let shared = Shared::open(dir.path());
        let began = Instant::now();
        let refusal = write(&shared).unwrap_err();
        assert!(
            began.elapsed() < Duration::from_millis(300),
            "{:?}",
            began.elapsed()
        );
        assert!(
            refusal.message.contains("may not write"),
            "{}",
            refusal.message
        );
        set(false);
        write(&shared).unwrap();
    }

    #[test]
    fn a_store_that_is_kept_later_has_the_later_name() {
        let dir = tempfile::tempdir().unwrap();
        // It was kept before the clock was set back.
        let ahead = 9_999_999_999_999;
        fs::write(dir.path().join(format!("{FILE}{MARK}{ahead}")), "").unwrap();
        fs::write(dir.path().join(FILE), "damaged").unwrap();
        set_aside(dir.path()).unwrap();
        let times: Vec<i64> = kept(dir.path()).into_iter().map(|(at, _)| at).collect();
        assert_eq!(times, [ahead + 1, ahead]);
    }
}
