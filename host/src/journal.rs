//! The journal of docs/extension.md: what coding agents and people did in a workspace,
//! sessions and their episodes, decisions with their source, and the provenance of every
//! recorded line (section 3).
//!
//! `<root>/journal.sqlite` is separate from the project store. `lemon-host record` writes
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
mod episodes;
mod files;
mod ingest;
mod ingest_api;
mod line;
pub mod map;
mod methods;
mod migrate;
mod model;
mod note;
mod now;
mod paths;
mod read;
mod record;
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

pub(crate) use channels::{call_refused, edit_path, refused_early};
pub use checks::{CHECKS, CheckResult, check_result, check_result_of, holds_check, is_check};
pub(crate) use checks::{checked, replaces};
pub(crate) use claude::AGENT_TOOLS;
pub(crate) use control::held;
pub(crate) use covers::uncovered;
pub(crate) use cursor::named_call as cursor_call;
pub use cursor::{Instruction, Turn};
pub use decide::DecideParams;
pub(crate) use episodes::{Channel, is_subagents, known_prompt};
pub(crate) use ingest::other_tree;
pub use ingest_api::UNNAMED;
pub use methods::{METHODS, call_method, call_method_from};
pub use migrate::Migration;
pub use model::*;
pub use note::{
    Note, USAGE as NOTE_USAGE, confirmation as note_confirmation, parse_args as parse_note,
};
pub use paths::{Resolved, resolve};
pub(crate) use paths::{
    canon_lenient, canonicalize, other_tree as tree_holding, tree_path, workspace_id,
};
pub use read::LOCAL_HOST;
pub use record::{record_main, record_run};
pub(crate) use rows::ENDED_AFTER;
pub use rows::{is_title_of, title_line};
pub(crate) use scan::run_of;
pub use schema::VERSION as SCHEMA_VERSION;
pub(crate) use sources::staged_otherwise;
pub use spool::{SpoolDoc, SpoolFile, ingest_spool, spool_counts, trim_payload};
pub(crate) use summary::request_moved;
pub(crate) use text::patch as text_patch;

use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
};
use anyhow::Result;
use rusqlite::Connection;
use serde_json::json;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
    time::Duration,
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
    /// What Git listed in each tree since this host runs, by the tree's folder.
    listed: HashMap<PathBuf, Vec<scan::Listing>>,
    /// The commands the person typed whose end nobody has told yet (section 4.8).
    typed: typed::Starts,
    /// What opening this journal migrated from contract 1 (section 3.4), if anything.
    migration: Option<Migration>,
}

/// Storage failed; none of its text is passed on.
pub(crate) fn internal<E>(_: E) -> ApiError {
    refuse(
        ErrorKind::Internal,
        coded!(
            "journal.refused.internal",
            json!({}),
            "The host could not complete the request."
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
            "The journal is not available. See the host log."
        ),
    )
}

impl Journal {
    pub fn open(root: &Path) -> Result<Self> {
        let path = root.join(FILE);
        for suffix in ["", "-wal", "-shm"] {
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
            listed: HashMap::new(),
            typed: typed::Starts::default(),
            migration,
        };
        journal.derive_pending()?;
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
            listed: HashMap::new(),
            typed: typed::Starts::default(),
            migration: None,
        })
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
        let whole = |c: &Connection| -> Result<R> {
            let out = body(c)?;
            crate::risk::catch_up(c)?;
            // Facts and inferences of the new events, and their steps (section 9.4).
            crate::steps::catch_up(c)?;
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
        let before = rows::current_seq(&tx)?;
        let out = whole(&tx)?;
        rows::tell(&tx, before)?;
        tx.commit()?;
        Ok(out)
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

/// The journal of a running host, with its root. The journal opens on first use, so that a host
/// nobody records into creates no journal file, and a damaged file never keeps the host from
/// starting.
pub struct Shared {
    root: PathBuf,
    line: line::Line,
    journal: Mutex<Option<Journal>>,
}

impl Shared {
    pub fn open(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            line: line::Line::default(),
            journal: Mutex::new(None),
        }
    }

    pub fn with_journal(root: &Path, journal: Journal) -> Self {
        Self {
            root: root.to_path_buf(),
            line: line::Line::default(),
            journal: Mutex::new(Some(journal)),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether the journal is open in this process (`with` opens it on first use).
    pub fn is_open(&self) -> bool {
        self.journal
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }

    /// Opens an existing journal now, so that a contract 1 journal is migrated when the host
    /// starts (docs/extension.md section 22.3). A root without a journal gets none, and a journal
    /// that cannot be opened is tried again on its next use.
    pub fn open_existing(&self) {
        if self.root.join(FILE).exists() {
            let _ = self.with(|_| Ok(()));
        }
    }

    /// Runs `body` on the journal, one caller at a time, in the order in which they came. A caller
    /// that stores much does it in slices (`SLICE`), so nobody waits long. When `body` succeeds,
    /// the waiters of `journal.wait` are woken once the journal is free again: every commit path of
    /// the host runs through here, so each of them wakes the waiters (docs/extension.md section
    /// 5.1).
    pub fn with<R>(&self, body: impl FnOnce(&mut Journal) -> ApiResult<R>) -> ApiResult<R> {
        let result = {
            let _served = self.line.wait();
            let mut guard = self.journal.lock().unwrap_or_else(PoisonError::into_inner);
            if guard.is_none() {
                *guard = Journal::open(&self.root).ok();
            }
            match guard.as_mut() {
                Some(journal) => body(journal),
                None => Err(unavailable()),
            }
        };
        if result.is_ok() {
            wait::wake();
        }
        result
    }
}
