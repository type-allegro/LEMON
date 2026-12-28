//! The host owns this directory exclusively and validates graph semantics.
//! Each SQLite row is one immutable snapshot. Only its pending bit changes:
//! prepare the intent, install the exact bytes, then make the version visible.
use crate::domain::{Blueprint, FORMAT, History, MAX_FRAME, digest, valid_id};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, TransactionBehavior, params};
use std::{
    collections::HashMap,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const LEDGER: &str = "ledger.sqlite3";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS store_versions (
    seq INTEGER PRIMARY KEY,
    project TEXT NOT NULL,
    name TEXT NOT NULL,
    parent INTEGER REFERENCES store_versions(seq),
    change_id TEXT UNIQUE,
    details BLOB,
    details_hash TEXT,
    snapshot BLOB NOT NULL,
    hash TEXT NOT NULL,
    pending INTEGER NOT NULL CHECK (pending IN (0,1)),
    CHECK ((parent IS NULL) = (change_id IS NULL)),
    CHECK ((parent IS NULL) = (details IS NULL)),
    CHECK ((parent IS NULL) = (details_hash IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS store_roots
    ON store_versions(project COLLATE NOCASE) WHERE parent IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS store_pending
    ON store_versions(project) WHERE pending = 1;
CREATE INDEX IF NOT EXISTS store_committed
    ON store_versions(project, seq DESC) WHERE pending = 0;
";

/// The steps of one write, in order. A failure at `Verify`, `Intent`, `Journal`
/// or `Install` leaves the ledger and the project file as they were. A failure
/// at `Replaced` or `Visible` comes after the new file is in place, so the
/// intent stays and the next access to the project finishes it exactly once.
/// A caller that tells its client that the write failed takes the intent back
/// with `Store::withdraw`, so that the write is not applied later.
#[doc(hidden)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Verify,
    Intent,
    Journal,
    Install,
    Replaced,
    Visible,
}

/// What the last check of a project's whole ledger saw.
struct Checked {
    /// SQLite's `data_version` then. It changes when any other connection,
    /// in this process or another, commits to the ledger.
    version: i64,
    /// The last committed row then, or the row this host has added on top of
    /// it since.
    head: i64,
}

pub struct Store {
    db: Connection,
    projects: PathBuf,
    /// Projects whose whole ledger was checked since this host started. A read
    /// trusts it. A write trusts it only while no other connection has
    /// written to the ledger and the last row is the one it knows; otherwise
    /// it checks the whole ledger again before it starts.
    sound: HashMap<String, Checked>,
    /// How often the whole ledger of a project was read. For tests.
    checks: u64,
    /// Set by tests only: the step that fails.
    fault: Option<Step>,
}

fn reach(fault: Option<Step>, step: Step) -> Result<()> {
    ensure!(fault != Some(step), "Injected failure at {step:?}");
    Ok(())
}

/// An intent row with the snapshot that it replaced, if any.
struct Journaled {
    seq: i64,
    new: Vec<u8>,
    old: Option<Vec<u8>>,
    old_hash: Option<String>,
}

/// The row that one call journaled, and the exact bytes of its snapshot.
struct Intent {
    seq: i64,
    snapshot: Vec<u8>,
}

/// A stored row, the project file or the journal that does not hold. The
/// message never names a path.
#[derive(Debug)]
pub struct Damage(pub String);

impl std::fmt::Display for Damage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Damage {}

/// Whether a failure of the store is damage to what it holds, as opposed to a
/// refusal of the request itself.
pub fn is_damage(error: &anyhow::Error) -> bool {
    error.downcast_ref::<Damage>().is_some()
}

/// For the host of a window: gives a ledger that is damaged another name, so that `Store::open` begins
/// a new one (docs/desktop.md section 16.1). The app keeps nothing in it, and a host that does not
/// start for it shows nothing at all. Without a window the ledger holds the projects, and a host says
/// that it cannot be read.
pub fn put_aside_damaged(root: &Path) -> Result<()> {
    let path = root.join(LEDGER);
    // `Store::open` says what is wrong with a file that is none.
    if !matches!(open_regular(&path), Ok(Some(_))) {
        return Ok(());
    }
    let looked = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .and_then(|db| db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)));
    let reason = match looked {
        Ok(found) if found == "ok" => return Ok(()),
        Ok(_) => "a part of it is damaged".to_owned(),
        Err(error) => {
            let error = error.into();
            if !crate::journal::is_damage(&error) {
                return Ok(());
            }
            error.to_string()
        }
    };
    let kept = kept_name(root)?;
    // What belongs to it goes first: a host that is killed in between finds a damaged ledger again,
    // and never a new one beside the pages of the old.
    for suffix in ["-wal", "-journal", ""] {
        let from = root.join(format!("{LEDGER}{suffix}"));
        match fs::rename(from, root.join(format!("{kept}{suffix}"))) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
    }
    let _ = fs::remove_file(root.join(format!("{LEDGER}-shm")));
    eprintln!("LEMON host: {LEDGER}: {reason}. It is kept as {kept}, and a new one begins.");
    Ok(())
}

/// The name for a ledger that is put aside now. It is newer than each one that is kept already, also
/// after the clock was set back and within one millisecond, so none takes the place of another.
fn kept_name(root: &Path) -> io::Result<String> {
    let mark = format!("{LEDGER}.damaged-");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let names = fs::read_dir(root)?.filter_map(|entry| entry.ok()?.file_name().into_string().ok());
    let newest = names
        .filter_map(|name| {
            // The WAL of one goes first and has a word behind the same name.
            let at = name.strip_prefix(&mark)?.split('-').next()?;
            at.parse::<u128>().ok()
        })
        .max();
    let at = newest.map_or(now, |newest| now.max(newest.saturating_add(1)));
    Ok(format!("{mark}{at}"))
}

impl Store {
    pub fn open(root: &Path) -> Result<Self> {
        let root = std::path::absolute(root)?;
        let projects = root.join("projects");
        check_directory(&projects, true)?;
        sweep(&projects);
        for suffix in ["", "-wal", "-shm", "-journal"] {
            open_regular(&root.join(format!("{LEDGER}{suffix}")))?;
        }
        let db = Connection::open_with_flags(
            root.join(LEDGER),
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
        ensure!(mode == "wal", "SQLite WAL unavailable");
        db.execute_batch("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;")?;
        db.execute_batch(SCHEMA)?;
        let mut store = Self {
            db,
            projects,
            sound: HashMap::new(),
            checks: 0,
            fault: None,
        };
        let pending = store
            .db
            .prepare("SELECT project FROM store_versions WHERE pending=1")?
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for project in pending {
            // Isolate failures. The intent stays pending and access to that
            // project retries recovery, reporting the error to its caller.
            let _ = store.recover(&project);
        }
        Ok(store)
    }

    pub fn db(&self) -> &Connection {
        &self.db
    }

    pub fn db_mut(&mut self) -> &mut Connection {
        &mut self.db
    }

    /// Makes one step of every later write fail, or none. For tests.
    #[doc(hidden)]
    pub fn fail_at(&mut self, step: Option<Step>) {
        self.fault = step;
    }

    fn reach(&self, step: Step) -> Result<()> {
        reach(self.fault, step)
    }

    /// Whether every committed row of the project can be read and the
    /// revisions have no hole. Reads only. It reads every row, so `load` runs
    /// it once per project, and a write runs it again only when another
    /// connection has written to the ledger since (see `prepare`).
    pub fn verify(&mut self, project: &str) -> Result<()> {
        check_id(project)?;
        self.sound.remove(project);
        let version = data_version(&self.db)?;
        self.checks += 1;
        verify_rows(&self.db, project).map_err(|e| Damage(e.to_string()))?;
        if let Some((head, _)) = head(&self.db, project)? {
            self.sound
                .insert(project.to_owned(), Checked { version, head });
        }
        Ok(())
    }

    /// How often the whole ledger of a project was read since this store was
    /// opened. For tests.
    pub fn ledger_checks(&self) -> u64 {
        self.checks
    }

    pub fn project_file(&self, project: &str) -> Result<PathBuf> {
        check_id(project)?;
        let alias: bool = self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM store_versions WHERE parent IS NULL
             AND project=?1 COLLATE NOCASE AND project<>?1)",
            [project],
            |row| row.get(0),
        )?;
        ensure!(!alias, "Project ID differs only in case");
        check_directory(&self.projects, false)?;
        let path = self.projects.join(format!("{project}.json"));
        check_file(&path)?;
        Ok(path)
    }

    pub fn list(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self.db.prepare(
            "SELECT project, name FROM store_versions WHERE seq IN
             (SELECT max(seq) FROM store_versions WHERE pending=0 GROUP BY project)
             ORDER BY project",
        )?;
        let mut rows = stmt.query([])?;
        let mut projects = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            check_id(&id)?;
            let name = row.get_ref(1)?.as_str()?;
            ensure!(name.len() <= MAX_FRAME, "Oversized project name");
            projects.push((id, name.to_owned()));
        }
        Ok(projects)
    }

    pub fn load(&mut self, project: &str) -> Result<Blueprint> {
        self.recover(project)?;
        let path = self.project_file(project)?;
        let (_, hash) = head(&self.db, project)?.context("Unknown project")?;
        let bytes = read_source(&path)?.context("Missing project file")?;
        let b = self.decode(&bytes, &hash, project)?;
        if !self.sound.contains_key(project) {
            self.verify(project)?;
        }
        Ok(b)
    }

    pub fn create(&mut self, b: &Blueprint) -> Result<()> {
        let intent = self.prepare(b, None)?;
        self.finish(&b.id, intent)
    }

    pub fn commit(&mut self, change: &History) -> Result<()> {
        let intent = self.prepare(&change.after, Some(change))?;
        self.finish(&change.after.id, intent)
    }

    /// Makes the intent that this call journaled visible. When that fails
    /// before the new file is in place, the intent is withdrawn, so a refused
    /// write leaves nothing. Once the file is in place the intent stays, and
    /// the next access finishes it exactly once.
    fn finish(&mut self, project: &str, intent: Option<Intent>) -> Result<()> {
        let Err(error) = self.recover(project) else {
            return Ok(());
        };
        if let Some(intent) = intent {
            // When the file cannot be read, assume that it was replaced.
            let installed = self
                .project_file(project)
                .and_then(|path| read_source(&path))
                .map_or(true, |bytes| bytes.as_deref() == Some(&intent.snapshot[..]));
            if !installed {
                let _ = self.db.execute(
                    "DELETE FROM store_versions WHERE seq=?1 AND pending=1",
                    [intent.seq],
                );
            }
        }
        Err(error)
    }

    /// Takes back a write that was refused after its new file was already in
    /// place, so that it is never applied later. `change` is the change ID of a
    /// `commit`, or `None` for a `create`. Without such an intent it does
    /// nothing. With one, it puts the file that the intent replaced back and
    /// deletes the intent, which leaves the project file and the ledger as they
    /// were before the write. A file that is neither the old nor the new one is
    /// never touched: the intent stays and this fails.
    pub fn withdraw(&mut self, project: &str, change: Option<&str>) -> Result<()> {
        check_id(project)?;
        let pending = self
            .db
            .query_row(
                "SELECT v.seq, v.snapshot, p.snapshot, p.hash
                 FROM store_versions v LEFT JOIN store_versions p ON p.seq=v.parent
                 WHERE v.project=?1 AND v.pending=1 AND v.change_id IS ?2",
                params![project, change],
                |row| {
                    Ok(Journaled {
                        seq: row.get(0)?,
                        new: row.get(1)?,
                        old: row.get(2)?,
                        old_hash: row.get(3)?,
                    })
                },
            )
            .optional()?;
        let Some(Journaled {
            seq,
            new,
            old,
            old_hash,
        }) = pending
        else {
            return Ok(());
        };
        if let Some(old) = &old {
            ensure!(
                old_hash.as_deref() == Some(digest(old).as_str()),
                "Damaged journal"
            );
        }
        let path = self.project_file(project)?;
        let actual = read_source(&path)?;
        let old = old.as_deref();
        if actual.as_deref() == Some(&new[..]) {
            match old {
                Some(old) => install(&path, old, Some(&new[..]))?,
                None => fs::remove_file(&path)?,
            }
            sync_directory(&self.projects)?;
        } else {
            ensure!(actual.as_deref() == old, "Unrecognized project contents");
        }
        self.db.execute(
            "DELETE FROM store_versions WHERE seq=?1 AND pending=1",
            [seq],
        )?;
        Ok(())
    }

    fn prepare(&mut self, b: &Blueprint, change: Option<&History>) -> Result<Option<Intent>> {
        check_id(&b.id)?;
        let snapshot = encode(b)?;
        let hash = digest(&snapshot);
        // Never journal a snapshot that we cannot faithfully read back.
        ensure!(
            self.decode(&snapshot, &hash, &b.id)? == *b,
            "Lossy Blueprint"
        );
        let mut details = None;
        let mut expected = None;
        if let Some(c) = change {
            ensure!(valid_id(&c.id), "Invalid change ID");
            check_revision(&c.before, &c.after)?;
            details = Some(encode(&(&c.id, &c.summary, &c.via, c.at))?);
            expected = Some(encode(&c.before)?);
        }
        self.recover(&b.id)?;
        let path = self.project_file(&b.id)?;
        let fault = self.fault;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = head(&tx, &b.id)?;
        let source = read_source(&path)?;
        ensure!(
            source.as_deref().map(digest).as_deref() == current.as_ref().map(|h| h.1.as_str()),
            "Project file does not match the ledger"
        );
        if let Some(c) = change {
            // A retry may arrive after subsequent edits. Compare all persisted
            // inputs byte for byte, without moving the current head backwards.
            let replay: Option<bool> = tx
                .query_row(
                    "SELECT v.project=?2 AND v.details=?3 AND p.snapshot=?4 AND v.snapshot=?5
                            AND v.details_hash=?6 AND p.hash=?7 AND v.hash=?8
                     FROM store_versions v JOIN store_versions p ON p.seq=v.parent
                     WHERE v.change_id=?1 AND v.pending=0",
                    params![
                        c.id,
                        b.id,
                        details,
                        expected,
                        snapshot,
                        details.as_deref().map(digest),
                        expected.as_deref().map(digest),
                        hash
                    ],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(identical) = replay {
                ensure!(identical, "Change ID already used");
                return Ok(None);
            }
        }
        ensure!(
            source == expected,
            "Project already exists or base is stale"
        );
        if change.is_some() {
            // Every row that a later read depends on, before anything is
            // written: an intent on top of a damaged ledger is never started.
            // The rows were all read when the project was first used, and the
            // rows added since were written and read back by this host. So
            // the whole ledger is read again only when that no longer holds:
            // another connection has committed to the ledger (SQLite counts
            // that in data_version), or the last row is not the one this
            // host knows. Otherwise every write would cost the whole history.
            let version = data_version(&tx)?;
            let last = current.as_ref().map(|(seq, _)| *seq);
            let known = self
                .sound
                .remove(&b.id)
                .is_some_and(|c| c.version == version && Some(c.head) == last);
            reach(fault, Step::Verify)?;
            if !known {
                self.checks += 1;
                verify_rows(&tx, &b.id).map_err(|e| Damage(e.to_string()))?;
            }
            if let Some(head) = last {
                self.sound.insert(b.id.clone(), Checked { version, head });
            }
        }
        reach(fault, Step::Intent)?;
        tx.execute(
            "INSERT INTO store_versions
                (project,name,parent,change_id,details,details_hash,snapshot,hash,pending)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1)",
            params![
                b.id,
                b.name,
                current.map(|(seq, _)| seq),
                change.map(|c| &c.id),
                details,
                details.as_deref().map(digest),
                snapshot,
                hash
            ],
        )?;
        let seq = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Some(Intent { seq, snapshot }))
    }

    fn recover(&mut self, project: &str) -> Result<()> {
        check_id(project)?;
        let mut stmt = self.db.prepare(
            "SELECT v.seq,v.parent,v.snapshot,v.hash,v.name,v.change_id,v.details,v.details_hash,p.snapshot
             FROM store_versions v LEFT JOIN store_versions p ON p.seq=v.parent
             WHERE v.project=?1 AND v.pending=1",
        )?;
        let mut rows = stmt.query([project])?;
        let Some(row) = rows.next()? else {
            return Ok(());
        };
        self.reach(Step::Journal)?;
        let seq: i64 = row.get(0)?;
        let parent: Option<i64> = row.get(1)?;
        let bytes = blob(row, 2)?;
        let hash = row.get_ref(3)?.as_str()?;
        let after = self.decode(bytes, hash, project)?;
        ensure!(after.name == row.get_ref(4)?.as_str()?, "Damaged journal");
        let current = head(&self.db, project)?;
        ensure!(current.as_ref().map(|h| h.0) == parent, "Stale journal");
        if let Some((prev, old_hash)) = &current {
            ensure!(*prev < seq && old_hash != hash, "Ambiguous journal");
            let before = self.decode(blob(row, 8)?, old_hash, project)?;
            check_revision(&before, &after)?;
            details(row, 5)?;
        }
        let path = self.project_file(project)?;
        let actual = read_source(&path)?;
        if actual.as_deref() != Some(bytes) {
            let old = current.as_ref().map(|h| h.1.as_str());
            ensure!(
                actual.as_deref().map(digest).as_deref() == old,
                "Unrecognized project contents"
            );
            self.reach(Step::Install)?;
            install(&path, bytes, actual.as_deref())?;
        }
        self.reach(Step::Replaced)?;
        sync_directory(&self.projects)?;
        drop(rows);
        drop(stmt);
        self.reach(Step::Visible)?;
        ensure!(
            self.db.execute(
                "UPDATE store_versions SET pending=0 WHERE seq=?1 AND pending=1",
                [seq]
            )? == 1,
            "Journal changed during recovery"
        );
        // The row that just became the last one was read back above, and it
        // stands on the row that was the last one before. A ledger that was
        // known to be sound up to that row is sound up to this one.
        if let Some(checked) = self.sound.get_mut(project)
            && Some(checked.head) == parent
        {
            checked.head = seq;
        }
        Ok(())
    }

    pub fn history(&mut self, project: &str, limit: usize) -> Result<Vec<History>> {
        self.changes(project, None, None, limit)
    }

    /// The committed changes of `project` that stand lower in its ledger than
    /// the change `before`, newest first. A change that is not a committed
    /// change of this project has nothing lower, so the caller checks it first.
    pub fn history_before(
        &mut self,
        project: &str,
        before: &str,
        limit: usize,
    ) -> Result<Vec<History>> {
        ensure!(valid_id(before), "Invalid change ID");
        self.changes(project, None, Some(before), limit)
    }

    pub fn get_change(&mut self, project: &str, change: &str) -> Result<History> {
        ensure!(valid_id(change), "Invalid change ID");
        self.changes(project, Some(change), None, 1)?
            .pop()
            .context("Change not found")
    }

    fn changes(
        &mut self,
        project: &str,
        id: Option<&str>,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Vec<History>> {
        self.recover(project)?;
        let mut stmt = self.db.prepare(
            "SELECT v.change_id,v.details,v.details_hash,p.snapshot,p.hash,v.snapshot,v.hash
             FROM store_versions v JOIN store_versions p ON p.seq=v.parent
             WHERE v.project=?1 AND v.pending=0 AND (?2 IS NULL OR v.change_id=?2)
               AND (?4 IS NULL OR v.seq < (SELECT b.seq FROM store_versions b
                    WHERE b.project=?1 AND b.pending=0 AND b.change_id=?4))
             ORDER BY v.seq DESC LIMIT ?3",
        )?;
        let mut rows = stmt.query(params![
            project,
            id,
            i64::try_from(limit).unwrap_or(i64::MAX),
            before
        ])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let (id, summary, via, at) = details(row, 0)?;
            let change = History {
                id,
                summary,
                via,
                at,
                before: self.decode(blob(row, 3)?, row.get_ref(4)?.as_str()?, project)?,
                after: self.decode(blob(row, 5)?, row.get_ref(6)?.as_str()?, project)?,
            };
            check_revision(&change.before, &change.after)?;
            result.push(change);
        }
        Ok(result)
    }

    fn decode(&self, bytes: &[u8], hash: &str, project: &str) -> Result<Blueprint> {
        decode_in(&self.db, bytes, hash, project)
    }
}

/// Reads one stored snapshot. `db` only serves the exact reading of positions.
fn decode_in(db: &Connection, bytes: &[u8], hash: &str, project: &str) -> Result<Blueprint> {
    ensure!(digest(bytes) == hash, "Blueprint checksum mismatch");
    let mut b: Blueprint = serde_json::from_slice(bytes)?;
    ensure!(
        b.id == project && b.schema == FORMAT,
        "Unexpected Blueprint ID or schema"
    );
    // Without serde_json's float_roundtrip feature a position can drift by
    // one ULP. SQLite's -> returns the original JSON number token as text.
    // Parse those tokens with Rust, then require an exact canonical match.
    if !b.nodes.is_empty() && encode(&b)? != bytes {
        let mut stmt = db.prepare_cached(
            "SELECT key, value -> '$.x', value -> '$.y' FROM json_each(?1,'$.nodes')",
        )?;
        let mut rows = stmt.query([std::str::from_utf8(bytes)?])?;
        while let Some(row) = rows.next()? {
            let i = usize::try_from(row.get::<_, i64>(0)?)?;
            let node = b.nodes.get_mut(i).context("Invalid position index")?;
            node.x = row.get_ref(1)?.as_str()?.parse()?;
            node.y = row.get_ref(2)?.as_str()?.parse()?;
        }
        ensure!(encode(&b)? == bytes, "Noncanonical Blueprint");
    }
    Ok(b)
}

/// Every committed row of a project, read the way the host reads it later: the
/// snapshot of each row and the details of each change match their hashes and
/// parse, each row points to the one before it, and the revisions count up
/// without a hole. A missing row shows as a row whose parent is not the one
/// before it, so the first row must have no parent.
fn verify_rows(db: &Connection, project: &str) -> Result<()> {
    let mut stmt = db.prepare_cached(
        "SELECT seq,parent,change_id,details,details_hash,snapshot,hash
         FROM store_versions WHERE project=?1 AND pending=0 ORDER BY seq",
    )?;
    let mut rows = stmt.query([project])?;
    let mut before: Option<(i64, u64)> = None;
    while let Some(row) = rows.next()? {
        let seq: i64 = row.get(0)?;
        let parent: Option<i64> = row.get(1)?;
        let b = decode_in(db, blob(row, 5)?, row.get_ref(6)?.as_str()?, project)?;
        match before {
            None => ensure!(parent.is_none(), "The first row of the project is missing"),
            Some((previous, revision)) => {
                ensure!(parent == Some(previous), "A row of the project is missing");
                details(row, 2)?;
                ensure!(
                    revision.checked_add(1) == Some(b.revision),
                    "The revisions of the project have a hole"
                );
            }
        }
        before = Some((seq, b.revision));
    }
    ensure!(before.is_some(), "Unknown project");
    Ok(())
}

// A process killed while installing a snapshot leaves its temporary file
// behind. Project IDs never start with a dot, so nothing else matches. The
// host owns this directory, so no other writer is using such a file.
fn sweep(projects: &Path) {
    let Ok(entries) = fs::read_dir(projects) else {
        return;
    };
    for entry in entries.flatten() {
        let stale = entry
            .file_name()
            .to_str()
            .is_some_and(|n| n.starts_with(".tmp"))
            && entry.file_type().is_ok_and(|t| t.is_file());
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// SQLite's counter of commits that other connections made to this database.
fn data_version(db: &Connection) -> Result<i64> {
    Ok(db.query_row("PRAGMA data_version", [], |row| row.get(0))?)
}

fn head(db: &Connection, project: &str) -> Result<Option<(i64, String)>> {
    Ok(db.query_row(
        "SELECT seq,hash FROM store_versions WHERE project=?1 AND pending=0 ORDER BY seq DESC LIMIT 1",
        [project], |r| Ok((r.get(0)?, r.get(1)?)),
    ).optional()?)
}

fn check_revision(before: &Blueprint, after: &Blueprint) -> Result<()> {
    ensure!(
        before.id == after.id && before.revision.checked_add(1) == Some(after.revision),
        "Change requires the next revision of the same project"
    );
    Ok(())
}

fn blob<'a>(row: &'a Row<'_>, col: usize) -> Result<&'a [u8]> {
    let bytes = row.get_ref(col)?.as_blob()?;
    ensure!(bytes.len() <= MAX_FRAME, "Oversized ledger entry");
    Ok(bytes)
}

fn details(row: &Row<'_>, col: usize) -> Result<(String, String, String, u64)> {
    let bytes = blob(row, col + 1)?;
    ensure!(
        digest(bytes) == row.get_ref(col + 2)?.as_str()?,
        "Damaged change metadata"
    );
    let values: (String, String, String, u64) = serde_json::from_slice(bytes)?;
    ensure!(
        valid_id(&values.0) && values.0 == row.get_ref(col)?.as_str()?,
        "Damaged change ID"
    );
    Ok(values)
}

fn encode(value: &impl serde::Serialize) -> Result<Vec<u8>> {
    #[derive(Default)]
    struct Limited(Vec<u8>);
    impl Write for Limited {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if buf.len() > MAX_FRAME - self.0.len() {
                return Err(io::Error::other("Persisted input too large"));
            }
            self.0.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut bytes = Limited::default();
    serde_json::to_writer(&mut bytes, value)?;
    Ok(bytes.0)
}

fn check_id(id: &str) -> Result<()> {
    ensure!(valid_id(id), "Invalid project ID");
    // Portable even when moved from a case-sensitive volume to Windows.
    let upper = id.to_ascii_uppercase();
    let device = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit());
    ensure!(!device, "Reserved project ID");
    Ok(())
}

fn check_link(m: &Metadata) -> Result<()> {
    ensure!(!m.file_type().is_symlink(), "Refusing symbolic link");
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        ensure!(
            m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Refusing reparse point"
        );
    }
    Ok(())
}

fn metadata(path: &Path) -> Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) => {
            check_link(&m)?;
            Ok(Some(m))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn check_directory(path: &Path, create: bool) -> Result<()> {
    for dir in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        match metadata(dir)? {
            Some(m) => ensure!(m.is_dir(), "Expected a data directory"),
            None if create => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::DirBuilderExt;
                    fs::DirBuilder::new().mode(0o700).create(dir)?;
                }
                #[cfg(windows)]
                fs::create_dir(dir)?;
                sync_directory(dir.parent().context("Missing root directory")?)?;
            }
            None => bail!("Missing data directory"),
        }
    }
    Ok(())
}

fn check_file(path: &Path) -> Result<bool> {
    let Some(m) = metadata(path)? else {
        return Ok(false);
    };
    ensure!(m.is_file(), "Expected a regular file");
    Ok(true)
}

// SQLite writes in place. A hard link to another ledger would allow those
// writes to escape the private directory even without following symlinks.
fn open_regular(path: &Path) -> Result<Option<File>> {
    if !check_file(path)? {
        return Ok(None);
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let m = file.metadata()?;
    check_link(&m)?;
    ensure!(m.is_file(), "Expected a regular file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(m.nlink() == 1, "Refusing hard link");
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file owns a live handle and info is a writable output buffer.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
        ensure!(info.nNumberOfLinks == 1, "Refusing hard link");
    }
    Ok(Some(file))
}

fn read_source(path: &Path) -> Result<Option<Vec<u8>>> {
    let Some(file) = open_regular(path)? else {
        return Ok(None);
    };
    ensure!(
        file.metadata()?.len() <= MAX_FRAME as u64,
        "Oversized project file"
    );
    let mut bytes = Vec::new();
    file.take(MAX_FRAME as u64 + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= MAX_FRAME, "Oversized project file");
    Ok(Some(bytes))
}

fn install(path: &Path, bytes: &[u8], expected: Option<&[u8]>) -> Result<()> {
    let dir = path.parent().context("Missing project directory")?;
    #[cfg(windows)]
    let mut temp = tempfile::Builder::new().make_in(dir, |p| File::create_new(p))?;
    #[cfg(not(windows))]
    let mut temp = NamedTempFile::new_in(dir)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    // Recheck after writing the temporary file. The host is the sole writer.
    check_directory(dir, false)?;
    ensure!(
        read_source(path)?.as_deref() == expected,
        "Project changed during replacement"
    );
    replace(temp, path, expected.is_some())
}

#[cfg(unix)]
fn replace(temp: NamedTempFile, path: &Path, overwrite: bool) -> Result<()> {
    if overwrite {
        temp.persist(path)?;
    } else {
        temp.persist_noclobber(path)?;
    }
    Ok(())
}

#[cfg(windows)]
fn replace(temp: NamedTempFile, path: &Path, overwrite: bool) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain([0]).collect()
    }
    let temp = temp.into_temp_path();
    let src = wide(&temp);
    let dst = wide(path);
    let mut flags = MOVEFILE_WRITE_THROUGH;
    if overwrite {
        flags |= MOVEFILE_REPLACE_EXISTING;
    }
    // SAFETY: both paths are NUL-terminated UTF-16 and live through this call.
    if unsafe { MoveFileExW(src.as_ptr(), dst.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

fn sync_directory(_dir: &Path) -> Result<()> {
    // On Windows the rename itself uses MOVEFILE_WRITE_THROUGH.
    #[cfg(unix)]
    File::open(_dir)?.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{blank, frame_lab, inventory};
    use tempfile::TempDir;

    fn sandbox() -> Result<TempDir> {
        Ok(tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR"))?)
    }

    fn edit(b: &Blueprint, id: &str) -> History {
        let mut after = b.clone();
        after.revision += 1;
        after.name = format!("edited {id}");
        History {
            id: id.into(),
            summary: "Changed name".into(),
            via: "direct".into(),
            at: u64::MAX,
            before: b.clone(),
            after,
        }
    }

    fn pending(store: &Store) -> Result<i64> {
        Ok(store.db().query_row(
            "SELECT count(*) FROM store_versions WHERE pending=1",
            [],
            |r| r.get(0),
        )?)
    }

    /// The clock was set back by an hour since the first one was put aside, and the others follow each
    /// other faster than it goes on.
    #[test]
    fn no_damaged_ledger_takes_the_place_or_the_time_of_another() -> Result<()> {
        let temp = sandbox()?;
        let root = temp.path();
        let ahead = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis()
            + 3_600_000;
        // A host was killed after the WAL of the newest one had its name.
        fs::write(root.join(format!("{LEDGER}.damaged-{ahead}")), "first")?;
        fs::write(root.join(format!("{LEDGER}.damaged-{}-wal", ahead + 1)), "")?;
        for text in ["second", "third", "fourth"] {
            fs::write(root.join(LEDGER), text.repeat(1_000))?;
            put_aside_damaged(root)?;
            assert!(!root.join(LEDGER).exists(), "{text}");
        }
        let kept = |at: u128| fs::read_to_string(root.join(format!("{LEDGER}.damaged-{at}")));
        assert_eq!(kept(ahead)?, "first");
        for (n, text) in [(2, "second"), (3, "third"), (4, "fourth")] {
            assert!(kept(ahead + n)?.starts_with(text), "{text}");
        }
        assert_eq!(fs::read_dir(root)?.count(), 5);
        Ok(())
    }

    #[test]
    fn snapshots_and_external_run_table_survive_reopen() -> Result<()> {
        let temp = sandbox()?;
        let root = temp.path().join("new").join("root");
        let mut store = Store::open(&root)?;
        assert!(store.list()?.is_empty());
        let b = frame_lab();
        let other = blank("../a display name", "goal");
        store.create(&b)?;
        store.create(&other)?;
        assert_eq!(store.load(&other.id)?, other);
        assert_eq!(
            store.project_file(&other.id)?.file_stem().unwrap(),
            other.id.as_str()
        );
        let tx = store.db_mut().transaction()?;
        tx.execute_batch(
            "CREATE TABLE runs(id TEXT PRIMARY KEY); INSERT INTO runs VALUES('one');",
        )?;
        tx.commit()?;
        let first = edit(&b, "c1");
        let mut second = edit(&first.after, "c2");
        second.after.nodes[0].x = -15.25;
        store.commit(&first)?;
        store.commit(&second)?;
        drop(store);

        let mut store = Store::open(&root)?;
        assert_eq!(
            store
                .db()
                .query_row("SELECT id FROM runs", [], |r| r.get::<_, String>(0))?,
            "one"
        );
        assert_eq!(
            store
                .db()
                .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))?,
            "wal"
        );
        assert_eq!(store.load(&b.id)?, second.after);
        assert_eq!(
            fs::read(store.project_file(&b.id)?)?,
            serde_json::to_vec(&second.after)?
        );
        let list = store.list()?;
        assert_eq!(list.len(), 2);
        assert!(list.contains(&(b.id.clone(), second.after.name.clone())));
        assert!(list.contains(&(other.id.clone(), other.name.clone())));
        assert_eq!(store.get_change(&b.id, &first.id)?, first);
        assert!(store.get_change(&other.id, &first.id).is_err());
        assert!(store.history(&b.id, 0)?.is_empty());
        assert_eq!(store.history(&b.id, 1)?, [second.clone()]);
        assert_eq!(store.history(&b.id, usize::MAX)?, [second, first]);
        Ok(())
    }

    #[test]
    fn exact_base_and_replay_include_layout_and_metadata() -> Result<()> {
        let temp = sandbox()?;
        let mut store = Store::open(temp.path())?;
        let b = frame_lab();
        store.create(&b)?;
        assert!(store.create(&b).is_err());
        let first = edit(&b, "c1");
        let mut mismatched = first.clone();
        mismatched.before.nodes[0].folded = true;
        assert_eq!(mismatched.before.fingerprint(), b.fingerprint());
        assert!(store.commit(&mismatched).is_err());
        for revision in [0, b.revision, b.revision + 2] {
            let mut invalid = first.clone();
            invalid.after.revision = revision;
            assert!(store.commit(&invalid).is_err());
        }
        let mut wrong_project = first.clone();
        wrong_project.after.id = "wrong".into();
        assert!(store.commit(&wrong_project).is_err());
        assert!(store.history(&b.id, 10)?.is_empty());
        store.commit(&first)?;
        store.commit(&first)?;
        assert!(store.commit(&edit(&b, "stale")).is_err());
        let mut conflict = first.clone();
        conflict.at -= 1;
        assert!(store.commit(&conflict).is_err());
        conflict = first.clone();
        conflict.after.nodes[0].x = -0.0;
        assert!(store.commit(&conflict).is_err());
        let other = inventory();
        store.create(&other)?;
        assert!(store.commit(&edit(&other, "c1")).is_err());
        assert!(store.commit(&edit(&first.after, "c1")).is_err());
        let second = edit(&first.after, "c2");
        store.commit(&second)?;
        store.commit(&first)?;
        assert_eq!(store.load(&b.id)?, second.after);
        assert_eq!(store.history(&b.id, 10)?, [second, first]);
        assert_eq!(store.load(&other.id)?, other);
        assert_eq!(pending(&store)?, 0);
        Ok(())
    }

    #[test]
    fn reopen_after_prepare_or_replacement_finishes_exactly_once() -> Result<()> {
        for replaced in [false, true] {
            let temp = sandbox()?;
            let root = temp.path();
            let mut store = Store::open(root)?;
            let b = frame_lab();
            let path = store.project_file(&b.id)?;
            store.prepare(&b, None)?;
            assert_eq!(pending(&store)?, 1);
            assert!(!path.exists());
            drop(store);
            let mut store = Store::open(root)?;
            assert_eq!(pending(&store)?, 0);
            assert_eq!(store.load(&b.id)?, b);
            let c = edit(&b, "c1");
            if replaced {
                // Lose the final UPDATE, leaving a durable new file and intent.
                // The TEMP trigger disappears with this SQLite connection.
                store.db().execute_batch(
                    "CREATE TEMP TRIGGER interrupt BEFORE UPDATE OF pending ON store_versions
                     BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END;",
                )?;
                assert!(store.commit(&c).is_err());
                assert_eq!(fs::read(&path)?, encode(&c.after)?);
            } else {
                store.prepare(&c.after, Some(&c))?;
                assert_eq!(fs::read(&path)?, encode(&b)?);
            }
            assert_eq!(pending(&store)?, 1);
            assert_eq!(store.list()?, [(b.id.clone(), b.name.clone())]);
            drop(store);
            let mut store = Store::open(root)?;
            assert_eq!(pending(&store)?, 0);
            assert_eq!(store.load(&b.id)?, c.after);
            store.commit(&c)?;
            drop(store);
            let mut store = Store::open(root)?;
            assert_eq!(store.history(&b.id, 10)?, [c]);
        }
        Ok(())
    }

    #[test]
    fn unknown_or_missing_source_blocks_only_its_own_pending_edit() -> Result<()> {
        let temp = sandbox()?;
        let mut store = Store::open(temp.path())?;
        let b = frame_lab();
        let other = inventory();
        store.create(&b)?;
        store.create(&other)?;
        let c = edit(&b, "c1");
        let path = store.project_file(&b.id)?;
        store.prepare(&c.after, Some(&c))?;
        let mut unknown = encode(&b)?;
        unknown.push(b'\n');
        fs::write(&path, &unknown)?;
        drop(store);
        let mut store = Store::open(temp.path())?;
        assert_eq!(pending(&store)?, 1);
        assert!(store.load(&b.id).is_err());
        assert!(store.commit(&c).is_err());
        assert!(store.get_change(&b.id, &c.id).is_err());
        assert_eq!(fs::read(&path)?, unknown);
        assert_eq!(store.load(&other.id)?, other);
        let independent = edit(&other, "c2");
        store.commit(&independent)?;
        fs::remove_file(&path)?;
        drop(store);
        let mut store = Store::open(temp.path())?;
        assert!(store.load(&b.id).is_err());
        assert!(!path.exists());
        assert_eq!(pending(&store)?, 1);
        assert_eq!(store.load(&other.id)?, independent.after);
        fs::write(&path, encode(&b)?)?;
        assert_eq!(store.load(&b.id)?, c.after);
        assert_eq!(store.history(&b.id, 2)?, [c]);
        Ok(())
    }

    #[test]
    fn corrupt_or_untracked_original_is_never_overwritten() -> Result<()> {
        let temp = sandbox()?;
        let mut store = Store::open(temp.path())?;
        let b = frame_lab();
        let other = inventory();
        store.create(&b)?;
        let path = store.project_file(&b.id)?;
        let untracked = store.project_file(&other.id)?;
        let damaged = b"{truncated";
        fs::write(&path, damaged)?;
        fs::write(&untracked, damaged)?;
        drop(store);
        let mut store = Store::open(temp.path())?;
        assert!(store.load(&b.id).is_err());
        assert!(store.create(&b).is_err());
        assert!(store.create(&other).is_err());
        assert!(store.commit(&edit(&b, "bad")).is_err());
        assert_eq!(fs::read(&path)?, damaged);
        assert_eq!(fs::read(&untracked)?, damaged);
        assert_eq!(pending(&store)?, 0);
        assert!(store.history(&b.id, 10)?.is_empty());
        Ok(())
    }

    #[test]
    fn reject_traversal_windows_devices_and_case_aliases() -> Result<()> {
        let temp = sandbox()?;
        let mut store = Store::open(temp.path())?;
        let mut b = blank("not a path", "");
        for invalid in [
            "",
            ".",
            "..",
            "../x",
            r"..\x",
            "a/b",
            r"C:\foo",
            r"\\share\x",
            "a:stream",
            "x.json",
            "x.",
            "x ",
            "Nul",
            "aUx",
            "PRN",
            "con",
            "lpt1",
            "CoM9",
            "COM0",
            "conin$",
            "PROJEC~1",
            &"x".repeat(81),
        ] {
            b.id = invalid.into();
            assert!(store.project_file(invalid).is_err(), "{invalid}");
            assert!(store.create(&b).is_err(), "{invalid}");
            assert!(store.load(invalid).is_err(), "{invalid}");
        }
        b.id = "Test".into();
        store.create(&b)?;
        let mut alias = b.clone();
        alias.id = "TEST".into();
        assert!(store.project_file(&alias.id).is_err());
        assert!(store.create(&alias).is_err());
        assert!(store.load(&alias.id).is_err());
        assert_eq!(store.load(&b.id)?, b);
        assert_eq!(pending(&store)?, 0);
        Ok(())
    }

    #[test]
    fn invalid_prepared_rows_never_authorize_a_write() -> Result<()> {
        for damage in [
            "UPDATE store_versions SET hash='broken' WHERE pending=1",
            "UPDATE store_versions SET change_id='other' WHERE pending=1",
            "UPDATE store_versions SET details=x'00' WHERE pending=1",
            "UPDATE store_versions SET hash=(SELECT hash FROM store_versions WHERE pending=1) WHERE pending=0",
        ] {
            let temp = sandbox()?;
            let mut store = Store::open(temp.path())?;
            let b = frame_lab();
            store.create(&b)?;
            let path = store.project_file(&b.id)?;
            let c = edit(&b, "c1");
            store.prepare(&c.after, Some(&c))?;
            store.db().execute(damage, [])?;
            drop(store);
            let mut store = Store::open(temp.path())?;
            assert!(store.load(&b.id).is_err());
            assert_eq!(pending(&store)?, 1);
            assert_eq!(fs::read(path)?, encode(&b)?);
            let other = inventory();
            store.create(&other)?;
            assert_eq!(store.load(&other.id)?, other);
        }
        Ok(())
    }

    #[test]
    fn reject_hard_linked_ledger_and_sidecars_before_sqlite_opens() -> Result<()> {
        let temp = sandbox()?;
        let outside = temp.path().join("original");
        File::create_new(&outside)?;
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let root = temp.path().join(format!("data{suffix}"));
            fs::create_dir(&root)?;
            fs::hard_link(&outside, root.join(format!("ledger.sqlite3{suffix}")))?;
            assert!(Store::open(&root).is_err());
            assert_eq!(fs::metadata(&outside)?.len(), 0);
        }
        Ok(())
    }

    #[test]
    fn reject_links_in_data_directories_project_files_and_ledger() -> Result<()> {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};

        let temp = sandbox()?;
        let root = temp.path().join("root");
        let outside = temp.path().join("outside");
        fs::create_dir(&outside)?;
        fs::create_dir(&root)?;
        let link = root.join("projects");
        let result = symlink_dir(&outside, &link);
        #[cfg(windows)]
        if result
            .as_ref()
            .is_err_and(|err| err.raw_os_error() == Some(1314))
        {
            // Windows without Developer Mode or SeCreateSymbolicLinkPrivilege.
            eprintln!("Symlink creation not permitted on this Windows host");
            return Ok(());
        }
        result?;
        assert!(Store::open(&root).is_err());
        assert!(Store::open(&link.join("nested")).is_err());
        assert!(!outside.join("nested").exists());
        #[cfg(unix)]
        fs::remove_file(&link)?;
        #[cfg(windows)]
        fs::remove_dir(&link)?;
        let target = outside.join("original");
        let b = frame_lab();
        fs::write(&target, encode(&b)?)?;
        let ledger = root.join("ledger.sqlite3");
        symlink_file(&target, &ledger)?;
        assert!(Store::open(&root).is_err());
        fs::remove_file(&ledger)?;
        let mut store = Store::open(&root)?;
        store.create(&b)?;
        let path = store.project_file(&b.id)?;
        fs::remove_file(&path)?;
        symlink_file(&target, &path)?;
        assert!(store.load(&b.id).is_err());
        assert!(store.commit(&edit(&b, "c1")).is_err());
        assert_eq!(fs::read(&target)?, encode(&b)?);
        Ok(())
    }

    #[test]
    fn preserve_fractional_positions() -> Result<()> {
        let temp = sandbox()?;
        let mut store = Store::open(temp.path())?;
        let mut b = frame_lab();
        for (idx, n) in b.nodes.iter_mut().enumerate() {
            n.x = 100.0 * (idx as f64 + 0.1) / 3.7;
            n.y = -0.5 * n.x;
        }
        store.create(&b)?;
        drop(store);
        let mut store = Store::open(temp.path())?;
        let loaded = store.load(&b.id)?;
        assert_eq!(loaded, b);
        let c = edit(&loaded, "c1");
        store.commit(&c)?;
        store.commit(&c)?;
        assert_eq!(store.get_change(&b.id, "c1")?, c);
        Ok(())
    }

    #[test]
    fn reject_oversized_inputs_and_files_before_installation() -> Result<()> {
        let temp = sandbox()?;
        let mut store = Store::open(temp.path())?;
        let mut b = blank("test", "");
        b.goal = "a".repeat(MAX_FRAME);
        assert!(store.create(&b).is_err());
        let huge = std::mem::take(&mut b.goal);
        store.create(&b)?;
        let mut c = edit(&b, "c1");
        c.summary = huge;
        assert!(store.commit(&c).is_err());
        c.after.goal = std::mem::take(&mut c.summary);
        assert!(store.commit(&c).is_err());
        assert_eq!(pending(&store)?, 0);
        assert_eq!(store.load(&b.id)?, b);
        let path = store.project_file(&b.id)?;
        File::create(&path)?.set_len(MAX_FRAME as u64 + 1)?;
        assert!(store.load(&b.id).is_err());
        assert!(store.commit(&edit(&b, "c2")).is_err());
        assert_eq!(fs::metadata(&path)?.len(), MAX_FRAME as u64 + 1);
        Ok(())
    }
}
