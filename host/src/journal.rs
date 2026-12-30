//! The journal of docs/extension.md: what coding agents and people did in a workspace,
//! sessions and their episodes, decisions with their source, and the provenance of every
//! recorded line (section 3).
//!
//! `<root>/journal.sqlite` is separate from the project store. `lemonade-host record` writes
//! spool files and never opens it; `serve` ingests them (`Shared::ingest_spool`).
pub mod answer;
pub(crate) mod batch;
mod blame;
mod capture;
mod channels;
mod checks;
mod claude;
mod codex;
mod confidence;
mod control;
mod covers;
mod cursor;
mod decide;
pub(crate) mod edits;
mod episodes;
mod files;
mod ingest;
mod ingest_api;
mod kept;
mod line;
pub mod map;
mod methods;
mod migrate;
mod model;
mod note;
mod now;
mod paths;
pub(crate) mod person;
pub(crate) mod ran;
mod read;
mod record;
mod records;
mod relink;
mod rows;
mod scan;
mod schema;
mod sources;
mod spool;
mod summary;
mod terminal;
mod text;
mod typed;
mod wait;

pub(crate) use capture::patch_paths;
pub(crate) use channels::{call_refused, edit_path, refused_early};
#[cfg(test)]
pub(crate) use checks::tell;
pub use checks::{CHECKS, CheckResult, check_result, check_result_of, is_check};
pub(crate) use checks::{
    before_check, check_in, check_named, check_result_by, checked, failed_with_others,
    place_of_change, replaces, tests_in, tests_in_all, tests_of,
};
pub(crate) use claude::{AGENT_TOOLS, excused, may_be_excused};
pub(crate) use control::{answer, held};
pub(crate) use covers::{STORED as COMMAND_STORED, uncovered};
pub(crate) use cursor::named_call as cursor_call;
pub use cursor::{Instruction, Replied, Turn};
pub use decide::DecideParams;
pub(crate) use episodes::{Channel, is_subagents, known_prompt};
pub(crate) use ingest::{SAID, other_tree};
pub use ingest_api::UNNAMED;
pub(crate) use kept::Kept;
pub use methods::{METHODS, call_method, call_method_from};
pub use migrate::Migration;
pub use model::*;
pub use note::{
    Note, USAGE as NOTE_USAGE, confirmation as note_confirmation, parse_args as parse_note,
};
pub use paths::{Resolved, resolve};
pub(crate) use paths::{
    Steady, branch_of, canon_lenient, canonicalize, of_shell, other_tree as tree_holding,
    spellings, tree_path, workspace_id,
};
pub(crate) use ran::Ran;
pub use read::LOCAL_HOST;
#[cfg(all(test, windows))]
pub(crate) use record::hold_for;
pub(crate) use record::{
    InputEnd, read_document, read_retrying, record_read, remove_retrying, rename_retrying,
    while_held,
};
pub use record::{record_main, record_run};
pub(crate) use records::kept_files;
pub(crate) use rows::{ENDED_AFTER, begin_episode};
pub use rows::{is_title_of, title_line};
pub(crate) use scan::MAX_BACK;
pub(crate) use scan::run_of;
pub use schema::VERSION as SCHEMA_VERSION;
pub(crate) use sources::staged_otherwise;
pub use spool::{SpoolDoc, SpoolFile, ingest_spool, spool_counts, trim_payload};
pub(crate) use summary::{Join, Part as CommandPart, request_moved, split as split_command};
pub(crate) use text::patch as text_patch;
pub(crate) use wait::{listen, rung};

use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
    why::Unwritable,
};
use anyhow::Result;
use rusqlite::Connection;
use serde_json::json;
use std::{
    any::Any,
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, PoisonError, Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

/// File name of the journal below the host root.
pub const FILE: &str = "journal.sqlite";

/// How long one caller keeps the journal at a stretch (section 5.1). Who has more to store gives it
/// back after this time and asks again, behind those who came meanwhile.
pub(crate) const SLICE: Duration = Duration::from_millis(50);

/// An open journal. All access goes through one `&mut`, so `seq` follows commit order.
pub struct Journal {
    db: Connection,
    /// Scans of changes made by commands that wait for their delay (section 4.8).
    pending: Vec<scan::Pending>,
    /// Looks at the trees where a turn began, due at once (section 4.8).
    looks: Vec<scan::Look>,
    /// Scans and looks whose `git status` outlasted the pass that started it.
    looking: Vec<scan::Looking>,
    /// The trees of the scans that the pass going on has taken out of `pending` and `looking`.
    scanning: Vec<PathBuf>,
    /// Scans that left something to a call of Codex, until it has ended (section 4.8).
    beside: Vec<scan::Beside>,
    /// What Git listed in each tree since this host runs, by the tree's folder.
    listed: HashMap<PathBuf, Vec<scan::Listing>>,
    /// The commands the person typed whose end nobody has told yet (section 4.8).
    typed: typed::Starts,
    /// Inside of `together`: its end does what each transaction does at its own.
    whole: bool,
    /// What ended before this time is not looked for in the files: a transcript tells it long after
    /// it happened (docs/desktop.md section 6.4). 0 for what is told as it happens.
    scans_from: i64,
    /// What opening this journal migrated from contract 1 (section 3.4), if anything.
    migration: Option<Migration>,
    /// The number the waiters were told when nothing could be stored (`records`), else 0.
    told: i64,
    /// Why the last transaction that failed could not be written. Its error reaches `with` without it.
    refused: Option<Unwritable>,
}

/// Storage failed; none of its text is passed on.
pub(crate) fn internal<E: 'static>(error: E) -> ApiError {
    log_cause(&error);
    refuse(
        ErrorKind::Internal,
        coded!(
            "journal.refused.internal",
            json!({}),
            "LEMON's background program could not do this."
        ),
    )
}

/// The journal's file could not be opened.
fn unavailable() -> ApiError {
    refuse(
        ErrorKind::Internal,
        coded!(
            "journal.refused.unavailable",
            json!({}),
            "LEMON cannot open its records. Details are in host.log."
        ),
    )
}

/// Whether `error` says that the file is no store any more, and not that it could not be reached: a
/// folder without the right to write, a full disk or a newer LEMON leaves a store that is whole.
pub(crate) fn is_damage(error: &anyhow::Error) -> bool {
    use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase};
    matches!(
        error.downcast_ref::<rusqlite::Error>(),
        Some(rusqlite::Error::SqliteFailure(e, _)) if matches!(e.code, DatabaseCorrupt | NotADatabase)
    )
}

/// Says in `host.log` what SQLite or the system said of a request that failed: the sentence on screen
/// has none of it (docs/desktop.md section 16.4). Any other error can name what was to be stored.
fn log_cause(error: &dyn Any) {
    let said = match error.downcast_ref::<anyhow::Error>() {
        Some(error) => error.chain().find_map(cause),
        None => (error
            .downcast_ref::<rusqlite::Error>()
            .and_then(|e| cause(e)))
        .or_else(|| {
            error
                .downcast_ref::<std::io::Error>()
                .and_then(|e| cause(e))
        }),
    };
    if let Some(said) = said {
        eprintln!("LEMON host: the journal: {said}");
    }
}

fn cause(error: &(dyn std::error::Error + 'static)) -> Option<String> {
    let of_sqlite = matches!(
        error.downcast_ref(),
        Some(rusqlite::Error::SqliteFailure(..))
    );
    let of_system = error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|error| error.raw_os_error().is_some());
    (of_sqlite || of_system).then(|| error.to_string())
}

/// The same for a journal that cannot be opened. Its reasons are sentences of this program; only a
/// value that cannot be read would be named with what it holds.
fn log_not_open(error: &anyhow::Error) {
    if error.chain().any(|cause| cause.is::<serde_json::Error>()) {
        eprintln!("LEMON host: the journal cannot be opened: a stored value cannot be read");
    } else {
        eprintln!("LEMON host: the journal cannot be opened: {error:#}");
    }
}

/// Gives a damaged store another name, with what its WAL holds, so that a new one can begin in its
/// place (docs/desktop.md section 16.1). The WAL goes first: a host that is killed between the two
/// finds a damaged store again, and never a new one beside the WAL of the old. While another program
/// holds the store both stay: the next try would give them two names.
fn set_aside(root: &Path) -> std::io::Result<()> {
    let kept = records::kept_name(root);
    let rename = |from: String, to: String| match rename_retrying(&root.join(from), &root.join(to))
    {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    };
    let (wal, kept_wal) = (format!("{FILE}-wal"), format!("{kept}-wal"));
    rename(wal.clone(), kept_wal.clone())?;
    if let Err(error) = rename(FILE.to_owned(), kept) {
        let _ = rename(kept_wal, wal);
        return Err(error);
    }
    // It only says where the pages of that WAL are, and SQLite makes it anew.
    let _ = std::fs::remove_file(root.join(format!("{FILE}-shm")));
    Ok(())
}

/// Whether a newer LEMON wrote the records of `root` (docs/desktop.md section 3.3).
pub(crate) fn is_newer(root: &Path) -> bool {
    schema::is_newer(&root.join(FILE))
}

/// Opens the journal of `root`, a new one when the file there is damaged. What cannot be opened now
/// is tried again on its next use.
fn open_or_begin(root: &Path) -> Result<Journal> {
    match Journal::open(root) {
        Err(error) if is_damage(&error) => {
            log_not_open(&error);
            set_aside(root)?;
            Journal::open(root)
        }
        opened => opened,
    }
}

/// The files of the store: SQLite keeps two more beside it.
const STORE: [&str; 3] = ["", "-wal", "-shm"];

/// How long after its beginning an opening of the store is tried once more. For a file that it may not
/// make SQLite tries longer than this by itself.
const OPEN_AGAIN: Duration = Duration::from_secs(1);

/// Whether `error` is what SQLite says of a file that another program holds: it could not open it, or
/// only for reading.
fn may_be_held(error: &anyhow::Error) -> bool {
    use rusqlite::ErrorCode::{CannotOpen, ReadOnly};
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<rusqlite::Error>())
        .any(|error| matches!(error.sqlite_error_code(), Some(CannotOpen | ReadOnly)))
}

/// Waits for a moment until no other program holds a file of the store in `root`. Not for one that may
/// not be written at all.
fn is_let_go(root: &Path) -> bool {
    use std::io::ErrorKind::{NotFound, PermissionDenied};
    STORE.iter().all(|suffix| {
        let path = root.join(format!("{FILE}{suffix}"));
        let may_write = while_held(6, || {
            match std::fs::File::options().write(true).open(&path) {
                Err(error) if error.kind() == PermissionDenied => Ok(false),
                Err(error) if error.kind() != NotFound => Err(error),
                _ => Ok(true),
            }
        });
        may_write.unwrap_or(false)
    })
}

impl Journal {
    /// Opens the journal of `root`, a new one when there is none. On Windows SQLite opens a store that
    /// another program holds at that moment only for reading and tells nobody: the first write fails.
    /// So it is opened again when its files can be written (docs/desktop.md section 16.1).
    pub fn open(root: &Path) -> Result<Self> {
        let began = Instant::now();
        let is_soon = || cfg!(windows) && began.elapsed() < OPEN_AGAIN;
        for _ in 0..2 {
            match Self::open_now(root) {
                Err(error) if is_soon() && may_be_held(&error) && is_let_go(root) => {}
                opened => return opened,
            }
        }
        Self::open_now(root)
    }

    fn open_now(root: &Path) -> Result<Self> {
        let path = root.join(FILE);
        for suffix in STORE {
            let name = root.join(format!("{FILE}{suffix}"));
            if let Ok(meta) = std::fs::symlink_metadata(&name) {
                anyhow::ensure!(
                    meta.file_type().is_file(),
                    "The journal file is not a regular file"
                );
            }
        }
        let (db, migration) = schema::open(&path)?;
        let mut journal = Self {
            db,
            pending: Vec::new(),
            looks: Vec::new(),
            looking: Vec::new(),
            scanning: Vec::new(),
            beside: Vec::new(),
            listed: HashMap::new(),
            typed: typed::Starts::default(),
            whole: false,
            scans_from: 0,
            migration,
            told: 0,
            refused: None,
        };
        journal.derive_pending()?;
        journal.resume_scans()?;
        schema::leave_wal(&journal.db, false)?;
        Ok(journal)
    }

    /// Brings the derived records (risk signals of section 16, steps of section 9.4) of events
    /// stored before this open, such as a migrated contract 1 journal or one written by an older
    /// host, up to date before the journal serves anyone. Without it the first write of the
    /// host, whichever it is, derives them, so what a reader sees right after a start depends on
    /// timing. A settled journal reads a few rows per catch-up and writes nothing.
    fn derive_pending(&mut self) -> Result<()> {
        let seq = |c: &Connection| -> Result<i64> {
            Ok(c.query_row(
                "SELECT COALESCE((SELECT value FROM meta WHERE key='seq'), 0)",
                [],
                |r| r.get(0),
            )?)
        };
        // Each catch-up looks at a bounded batch of 1000 events, so a journal of n events needs
        // about n / 1000 passes. A catch-up that kept moving the seq would be a bug: stop with an
        // error instead of hanging the open.
        let events: i64 = self
            .db
            .query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))?;
        for _ in 0..=events / 1000 + 10 {
            let before = seq(&self.db)?;
            self.transact(|_| Ok(()))?;
            if seq(&self.db)? == before {
                return Ok(());
            }
        }
        anyhow::bail!("deriving the steps and risk signals of stored events did not settle")
    }

    /// A journal in memory, for tests.
    pub fn memory() -> Result<Self> {
        Ok(Self {
            db: schema::memory()?,
            pending: Vec::new(),
            looks: Vec::new(),
            looking: Vec::new(),
            scanning: Vec::new(),
            beside: Vec::new(),
            listed: HashMap::new(),
            typed: typed::Starts::default(),
            whole: false,
            scans_from: 0,
            migration: None,
            told: 0,
            refused: None,
        })
    }

    /// Whether SQLite finds a part of the store that is none.
    fn is_damaged(&self) -> bool {
        match self
            .db
            .query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))
        {
            Ok(found) => found != "ok",
            Err(error) => is_damage(&error.into()),
        }
    }

    /// What opening this journal migrated from a contract 1 journal: `None` when it already
    /// had schema 2 or was new.
    pub fn migration(&self) -> Option<Migration> {
        self.migration
    }

    pub(crate) fn db(&self) -> &Connection {
        &self.db
    }

    /// The connection, for tests that plant rows no method writes yet.
    #[doc(hidden)]
    pub fn db_for_tests(&self) -> &Connection {
        &self.db
    }

    /// Runs `body` in one transaction, or as one whole part of the transaction of a `batch`.
    pub(crate) fn transact<R>(&mut self, body: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
        let out = self.store(body);
        if let Err(error) = &out {
            self.keep_reason(error);
        }
        out
    }

    fn store<R>(&mut self, body: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
        if self.whole {
            return body(&self.db);
        }
        let whole = |c: &Connection| -> Result<R> {
            let out = body(c)?;
            derive(c)?;
            Ok(out)
        };
        if !self.db.is_autocommit() {
            let part = self.db.savepoint()?;
            let out = whole(&part)?;
            part.commit()?;
            return Ok(out);
        }
        // IMMEDIATE takes the write lock at BEGIN, so a second connection (the flow index has its
        // own) waits for busy_timeout instead of failing with "database is locked" on upgrade.
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        records::go_past(&tx, self.told)?;
        let before = rows::current_seq(&tx)?;
        let out = whole(&tx)?;
        rows::tell(&tx, before)?;
        tx.commit()?;
        Ok(out)
    }

    /// Runs `body` with all its transactions as one part of a `batch`, which is stored whole or not
    /// at all. The records of its events are derived once, at its end: one line of a transcript
    /// makes several transactions, and a long transcript has a hundred thousand lines. What ended
    /// before `since` is not looked for in the files.
    pub(crate) fn together<R>(
        &mut self,
        since: i64,
        body: impl FnOnce(&mut Journal) -> ApiResult<R>,
    ) -> ApiResult<R> {
        debug_assert!(!self.db.is_autocommit() && !self.whole, "a part of a batch");
        self.db.run("SAVEPOINT part", []).map_err(internal)?;
        self.whole = true;
        self.scans_from = since;
        let out = body(self);
        self.whole = false;
        self.scans_from = 0;
        let out = out.and_then(|out| derive(&self.db).map(|()| out).map_err(internal));
        if out.is_err() {
            self.db.run("ROLLBACK TO part", []).map_err(internal)?;
            self.forget_unstored();
        }
        self.db.run("RELEASE part", []).map_err(internal)?;
        out
    }

    pub fn status(&self, root: Option<&Path>) -> ApiResult<Status> {
        let (spool_pending, spool_bad) = root.map_or((0, 0), spool_counts);
        let count = |table: &str| -> ApiResult<usize> {
            self.db
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| {
                    r.get::<_, i64>(0)
                })
                .map(|n| n as usize)
                .map_err(internal)
        };
        Ok(Status {
            seq: rows::current_seq(&self.db).map_err(internal)?,
            spool_pending,
            spool_bad,
            workspaces: count("workspaces")?,
            transcripts: count("transcripts")?,
            // Host::route fills in the Codex daemon link (section 11.6) from the transcript module;
            // the OTLP receiver (section 21.3) reports its own status.
            daemon: "absent",
            otlp: crate::otlp::status(),
            hooks: ingest::hooks_heard(&self.db).map_err(internal)?,
            schema: schema::VERSION,
        })
    }
}

/// The records of new events: their risk signals, and the facts, inferences and steps they lead to
/// (section 9.4).
fn derive(c: &Connection) -> Result<()> {
    crate::risk::catch_up(c)?;
    crate::steps::catch_up(c)?;
    Ok(())
}

/// The journal of a running host, with its root. The journal opens on first use, so that a host
/// nobody records into creates no journal file, and a damaged file never keeps the host from
/// starting.
pub struct Shared {
    held: Arc<Held>,
}

struct Held {
    root: PathBuf,
    line: line::Line,
    journal: Mutex<Option<Journal>>,
    /// The projects a window showed (docs/desktop.md section 6.7).
    person: person::Looks,
    /// It is the journal of a window's host (docs/desktop.md section 6.8).
    called_only: AtomicBool,
    /// When the store was last read through because a request failed.
    checked: Mutex<Option<Instant>>,
    /// Why nothing can be stored now, as far as a request met it.
    unwritable: Mutex<Option<Unwritable>>,
    /// The store was set aside while this host ran.
    set_aside: AtomicBool,
    /// Whether there is room to store something again.
    room: Mutex<records::Room>,
}

/// How often a store is read through at most: a large one takes seconds, and a full disk fails every
/// request without damage.
const CHECK_EVERY: Duration = Duration::from_secs(60);

impl Held {
    fn may_check(&self) -> bool {
        let mut checked = self.checked.lock().unwrap_or_else(PoisonError::into_inner);
        let due = checked.is_none_or(|at| at.elapsed() >= CHECK_EVERY);
        if due {
            *checked = Some(Instant::now());
        }
        due
    }
}

/// The journals this process holds, so that a thread of a module finds the one of its host.
static HELD: Mutex<Vec<Weak<Held>>> = Mutex::new(Vec::new());

/// Whether this thread has a journal now. Who keeps a lock while asking for the journal holds this
/// against whoever wants that lock: the two would wait for each other for ever.
pub(crate) fn is_mine() -> bool {
    line::is_mine()
}

impl Shared {
    pub fn open(root: &Path) -> Self {
        Self::hold(root, None)
    }

    pub fn with_journal(root: &Path, journal: Journal) -> Self {
        Self::hold(root, Some(journal))
    }

    fn hold(root: &Path, journal: Option<Journal>) -> Self {
        let held = Arc::new(Held {
            root: root.to_path_buf(),
            line: line::Line::default(),
            journal: Mutex::new(journal),
            person: person::Looks::default(),
            called_only: AtomicBool::new(false),
            checked: Mutex::new(None),
            unwritable: Mutex::new(None),
            set_aside: AtomicBool::new(false),
            room: Mutex::default(),
        });
        let mut all = HELD.lock().unwrap_or_else(PoisonError::into_inner);
        all.retain(|held| held.strong_count() > 0);
        all.push(Arc::downgrade(&held));
        Self { held }
    }

    /// From now on this is the journal of a window's host: nothing is recorded of a conversation that
    /// did not call LEMON (docs/desktop.md section 6.8), and an undo stops nobody (section 12.8).
    pub fn take_called_only(&self) {
        self.held.called_only.store(true, Ordering::Relaxed);
    }

    pub(crate) fn called_only(&self) -> bool {
        self.held.called_only.load(Ordering::Relaxed)
    }

    /// The journal the host of `root` in this process holds, the newest one of several.
    pub(crate) fn of_root(root: &Path) -> Option<Self> {
        let all = HELD.lock().unwrap_or_else(PoisonError::into_inner);
        let mut held = all.iter().rev().filter_map(Weak::upgrade);
        held.find(|held| held.root == root)
            .map(|held| Self { held })
    }

    pub fn root(&self) -> &Path {
        &self.held.root
    }

    /// Reads an open journal without a turn in the line and without waking anybody: for a thread
    /// that looks by itself whether something is new. `None` while the journal is not open.
    pub(crate) fn look<R>(&self, body: impl FnOnce(&Journal) -> R) -> Option<R> {
        let guard = self
            .held
            .journal
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let _mine = line::Mine::new();
        guard.as_ref().map(body)
    }

    /// Whether somebody waits for the journal while the caller has it.
    pub(crate) fn awaited(&self) -> bool {
        self.held.line.callers() > 1
    }

    /// Whether the journal is open in this process (`with` opens it on first use).
    pub fn is_open(&self) -> bool {
        self.held
            .journal
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }

    /// Opens an existing journal now, so that a contract 1 journal is migrated when the host
    /// starts (docs/extension.md section 22.3). A root without a journal gets none, and a journal
    /// that cannot be opened is tried again on its next use.
    pub fn open_existing(&self) {
        if self.held.root.join(FILE).exists() {
            let _ = self.with(|_| Ok(()));
        }
    }

    /// Runs `body` on the journal, one caller at a time, in the order in which they came. A caller
    /// that stores much does it in slices (`SLICE`), so nobody waits long. `body` asks for no lock
    /// that others keep while they ask for the journal (`is_mine`). When `body` succeeds,
    /// the waiters of `journal.wait` are woken once the journal is free again: every commit path of
    /// the host runs through here, so each of them wakes the waiters (docs/extension.md section
    /// 5.1).
    pub fn with<R>(&self, body: impl FnOnce(&mut Journal) -> ApiResult<R>) -> ApiResult<R> {
        let result = {
            let held = &*self.held;
            let _served = held.line.wait();
            let mut guard = held.journal.lock().unwrap_or_else(PoisonError::into_inner);
            let _mine = line::Mine::new();
            // A host that set its store aside ends: what it remembers is about the old one.
            if guard.is_none() && !self.is_set_aside() {
                match open_or_begin(&held.root) {
                    Ok(journal) => *guard = Some(journal),
                    Err(error) => {
                        log_not_open(&error);
                        return Err(held.not_open(&error));
                    }
                }
            }
            let result = match guard.as_mut() {
                Some(journal) => {
                    journal.refused = None;
                    body(journal)
                }
                None => Err(unavailable()),
            };
            match result {
                Err(error) if error.kind == ErrorKind::Internal => {
                    Err(held.explain(&mut guard, error))
                }
                result => result,
            }
        };
        if result.is_ok() {
            wait::wake();
        }
        result
    }
}
