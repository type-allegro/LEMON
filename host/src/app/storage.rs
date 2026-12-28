//! How much the records take, and deleting those of one project (docs/desktop.md sections 9 and
//! 14.4).
//!
//! Which rows belong to a project is read from the tables themselves: a table names the workspace,
//! or a record that does (its session, its event, its run). So a new table is counted and emptied
//! without a word here, and `host/tests/app` fails for one that names neither.
use super::{App, calls, once};
use crate::{
    api::{ApiResult, ErrorKind, refuse},
    approval::{record::next_seq, waits},
    coded,
    journal::{Journal, Shared, internal, kept_files},
    session::control::control_path,
};
use anyhow::Result;
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path, time::Duration};

/// `AppStorage` of `shared/app.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppStorage {
    pub bytes: u64,
    pub projects: Vec<ProjectBytes>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProjectBytes {
    pub id: String,
    pub bytes: u64,
}

const JOURNAL: &str = "journal.sqlite";
/// The databases of records below the data folder, each with the files SQLite keeps beside it.
const DATABASES: [&str; 2] = [JOURNAL, crate::flow::store::FILE];
/// The folders of records below the data folder. The programs, the window's own files, the keys,
/// what Connect keeps and the copies of running work are none.
const FOLDERS: [&str; 4] = ["calls", "spool", "control", "logs"];

// ------------------------------------------------------------------------------ whose a row is

/// How the rows of a table name their project.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Owner {
    /// By this column.
    Column(&'static str),
    /// By this column, which holds the `id` of a row of the other table.
    Record(&'static str, &'static str),
    /// A stored text. It belongs to every project with a version of it.
    Blob,
    /// The stored answer of a command, which names the project or a session of it.
    Answer,
    /// The stored answer of a decision.
    Decision,
    /// The host's own: no row is about a project.
    Host,
}

/// The records a row can belong to, the nearest first.
const RECORDS: [(&str, &str); 8] = [
    ("session", "sessions"),
    ("run", "coderuns"),
    ("plan", "plans"),
    ("version", "versions"),
    ("event", "events"),
    ("approval", "approvals"),
    ("question", "questions"),
    ("episode", "episodes"),
];

/// Whose the rows of `table` are, `None` when neither its name nor a column says so.
pub fn owner(table: &str, columns: &[String]) -> Option<Owner> {
    let has = |name: &str| columns.iter().any(|column| column == name);
    match table {
        "workspaces" => return Some(Owner::Column("id")),
        "blobs" => return Some(Owner::Blob),
        "commands" => return Some(Owner::Answer),
        "decision_changes" => return Some(Owner::Decision),
        "meta" | "app_settings" | "spool_files" => return Some(Owner::Host),
        _ => {}
    }
    if has("workspace") {
        return Some(Owner::Column("workspace"));
    }
    RECORDS
        .iter()
        .find(|(column, _)| has(column))
        .map(|(column, table)| Owner::Record(column, table))
}

/// Every table of the store with its columns.
pub fn tables(db: &Connection) -> Result<Vec<(String, Vec<String>)>> {
    let mut stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND substr(name, 1, 7)<>'sqlite_'
         ORDER BY name",
    )?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    names
        .into_iter()
        .map(|name| {
            let mut stmt = db.prepare("SELECT name FROM pragma_table_info(?1) ORDER BY cid")?;
            let columns = stmt
                .query_map([&name], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<String>>>()?;
            Ok((name, columns))
        })
        .collect()
}

// ------------------------------------------------------------------------------ how much

/// `app.storage`. The rows are read on a connection of their own, so that nobody waits for the
/// journal meanwhile.
pub fn storage(root: &Path) -> ApiResult<AppStorage> {
    Ok(AppStorage {
        bytes: record_bytes(root),
        projects: project_bytes(root).map_err(internal)?,
    })
}

/// What the files of records below `root` take.
fn record_bytes(root: &Path) -> u64 {
    let databases = DATABASES
        .iter()
        .flat_map(|name| ["", "-wal", "-shm"].map(|ending| root.join(format!("{name}{ending}"))));
    let folders = FOLDERS.iter().map(|name| root.join(name));
    let kept = kept_files(root).into_iter();
    databases
        .chain(folders)
        .chain(kept)
        .map(|path| size_of(&path))
        .sum()
}

fn size_of(path: &Path) -> u64 {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::read_dir(path)
            .map(|entries| entries.flatten().map(|entry| size_of(&entry.path())).sum())
            .unwrap_or(0),
        Ok(meta) if meta.is_file() => meta.len(),
        _ => 0,
    }
}

fn project_bytes(root: &Path) -> Result<Vec<ProjectBytes>> {
    let path = root.join(JOURNAL);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let mut db = Connection::open_with_flags(&path, flags)?;
    db.busy_timeout(Duration::from_secs(1))?;
    // One transaction: every table as it is at one moment.
    let db = db.transaction()?;
    let mut bytes: BTreeMap<String, u64> = db
        .prepare("SELECT id FROM workspaces")?
        .query_map([], |row| Ok((row.get(0)?, 0)))?
        .collect::<rusqlite::Result<_>>()?;
    for (table, columns) in tables(&db)? {
        let row = columns
            .iter()
            .map(|column| format!("coalesce(octet_length(t.\"{column}\"),0)"))
            .collect::<Vec<_>>()
            .join("+");
        let sums = match owner(&table, &columns) {
            Some(Owner::Column(column)) => {
                format!("SELECT t.\"{column}\", sum({row}) FROM \"{table}\" t GROUP BY 1")
            }
            Some(Owner::Record(column, record)) => format!(
                "SELECT o.workspace, sum({row}) FROM \"{table}\" t
                 JOIN \"{record}\" o ON o.id=t.\"{column}\" GROUP BY 1"
            ),
            Some(Owner::Blob) => format!(
                "SELECT v.workspace, sum({row}) FROM (SELECT DISTINCT workspace, hash FROM versions) v
                 JOIN \"{table}\" t ON t.hash=v.hash GROUP BY 1"
            ),
            Some(Owner::Answer | Owner::Decision | Owner::Host) | None => continue,
        };
        let mut stmt = db.prepare(&sums)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if let Some(project) = row.get::<_, Option<String>>(0)?
                && let Some(sum) = bytes.get_mut(&project)
            {
                *sum += u64::try_from(row.get::<_, i64>(1)?).unwrap_or(0);
            }
        }
    }
    Ok(bytes
        .into_iter()
        .map(|(id, bytes)| ProjectBytes { id, bytes })
        .collect())
}

// ------------------------------------------------------------------------------ work of the app

/// Whether a project has work of the app that is not over (docs/extension.md chapters 7 and 14): an
/// agent whose process runs, also one without a turn, and a Run that was neither applied nor
/// discarded: its copies stand beside the project, and without its rows nobody would remove them.
fn is_unfinished(db: &Connection, project: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE control='driven' AND workspace=?1
             AND json_extract(process, '$.state') NOT IN ('ended','failed','interrupted'))
           OR EXISTS(SELECT 1 FROM coderuns WHERE workspace=?1
             AND state NOT IN ('approved','rejected','cancelled','superseded'))",
        [project],
        |row| row.get(0),
    )?)
}

// ------------------------------------------------------------------------------ emptying

/// `app.empty`: deletes every record of a project, and answers what is left.
///
/// The rows go in one transaction with the change ID, so a host that is killed has deleted all or
/// nothing. What follows can be repeated: the answer is stored when it is done, and a repeated change
/// finds its place empty until then.
pub fn empty(
    app: &App,
    journal: &Shared,
    project: &str,
    change: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    // A call whose file nobody took in yet would bring the project back.
    calls::take_in(app, journal, now);
    let root = journal.root();
    wipe_deleted(journal, true)?;
    let answer = once(journal, "app.empty", change, params, now, |j| {
        delete(app, j, root, project, now)?;
        Ok(Value::Null)
    });
    wipe_deleted(journal, false)?;
    let answer = answer?;
    if !answer.is_null() {
        return Ok(answer);
    }
    waits::of(root).changed();
    forget_index(root, project).map_err(internal)?;
    give_back(journal);
    let mut left = storage(root)?;
    // A store that could not be read holds records of every project, so it goes with the last one. The
    // logs name the paths of all of them (section 16.4).
    if left.projects.is_empty() {
        for path in kept_files(root) {
            let _ = fs::remove_file(path);
        }
        crate::log::empty(root);
        left = storage(root)?;
    }
    let answer = serde_json::to_value(left).map_err(internal)?;
    journal.with(|j| {
        j.transact(|c| {
            // The window reads what is said of the records again.
            next_seq(c)?;
            Ok(c.execute(
                "UPDATE commands SET result=?2 WHERE change=?1",
                params![change, answer.to_string()],
            )?)
        })
        .map_err(internal)
    })?;
    Ok(answer)
}

fn delete(app: &App, j: &mut Journal, root: &Path, project: &str, now: i64) -> ApiResult<()> {
    let known: bool = j
        .db()
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)",
            [project],
            |row| row.get(0),
        )
        .map_err(internal)?;
    if !known {
        return Err(unknown_project());
    }
    if is_unfinished(j.db(), project).map_err(internal)? {
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "app.refused.workRuns",
                json!({}),
                "Work that was started in LEMON is not finished in this project. Stop it, or apply or discard its changes first."
            ),
        ));
    }
    super::checks::stop_in(app, project);
    calls::forget_all(j, root, project, now)?;
    for (agent, conversation) in sessions_of(j.db(), project).map_err(internal)? {
        let _ = fs::remove_file(control_path(root, &agent, &conversation));
    }
    j.transact(|c| delete_rows(c, project)).map_err(internal)
}

/// Has SQLite write zeros where a deleted row stood, or no longer.
fn wipe_deleted(journal: &Shared, wipe: bool) -> ApiResult<()> {
    journal.with(|j| {
        j.db()
            .query_row(
                &format!("PRAGMA secure_delete={}", i32::from(wipe)),
                [],
                |_| Ok(()),
            )
            .map_err(internal)
    })
}

pub fn unknown_project() -> crate::api::ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "app.refused.unknownProject",
            json!({}),
            "This project is not in LEMON any more."
        ),
    )
}

fn sessions_of(db: &Connection, project: &str) -> Result<Vec<(String, String)>> {
    Ok(db
        .prepare(
            "SELECT actor, agent_session FROM sessions
             WHERE workspace=?1 AND agent_session IS NOT NULL",
        )?
        .query_map([project], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// Deletes the rows of a project from every table. Those that name it through another record go
/// before that record, and a stored text goes when no other project has a version of it.
fn delete_rows(c: &Connection, project: &str) -> Result<()> {
    let mut own = Vec::new();
    for (table, columns) in tables(c)? {
        let rows = match owner(&table, &columns) {
            Some(Owner::Column(column)) => {
                own.push((table, column));
                continue;
            }
            Some(Owner::Record(column, record)) => {
                format!("\"{column}\" IN (SELECT id FROM \"{record}\" WHERE workspace=?1)")
            }
            Some(Owner::Blob) => "hash IN (SELECT hash FROM versions WHERE workspace=?1)
                 AND hash NOT IN (SELECT hash FROM versions WHERE workspace<>?1)"
                .to_owned(),
            Some(Owner::Answer) => "instr(result, ?1)>0 OR CASE WHEN json_valid(result)
                 THEN json_extract(result, '$.session') IN
                   (SELECT id FROM sessions WHERE workspace=?1) END"
                .to_owned(),
            Some(Owner::Decision) => "CASE WHEN json_valid(result)
                 THEN json_extract(result, '$.id') IN
                   (SELECT id FROM decisions WHERE workspace=?1) END"
                .to_owned(),
            Some(Owner::Host) | None => continue,
        };
        c.execute(&format!("DELETE FROM \"{table}\" WHERE {rows}"), [project])?;
    }
    for (table, column) in own {
        c.execute(
            &format!("DELETE FROM \"{table}\" WHERE \"{column}\"=?1"),
            [project],
        )?;
    }
    Ok(())
}

/// Deletes the index of the project's files, which is a database of its own.
fn forget_index(root: &Path, project: &str) -> Result<()> {
    let path = root.join(crate::flow::store::FILE);
    if !path.exists() {
        return Ok(());
    }
    let mut db = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::from_secs(5))?;
    // It reads before it writes: a transaction that began to read is refused when LEMON wrote another
    // project into the index in between.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for (table, columns) in tables(&tx)? {
        if columns.iter().any(|column| column == "workspace") {
            tx.execute(
                &format!("DELETE FROM \"{table}\" WHERE workspace=?1"),
                [project],
            )?;
        }
    }
    tx.commit()?;
    shrink(&db);
    Ok(())
}

/// Gives the disk back what the deleted rows took.
fn give_back(journal: &Shared) {
    let _ = journal.with(|j| {
        shrink(j.db());
        Ok(())
    });
}

/// Writes the database anew when a quarter of it or more is empty. A smaller part is used again by
/// the next records, and is not worth the time a large store would be held. Nothing is lost when it
/// fails: the file only stays as large as it was.
fn shrink(db: &Connection) {
    let count = |of: &str| -> i64 {
        db.query_row(&format!("PRAGMA {of}"), [], |row| row.get(0))
            .unwrap_or(0)
    };
    if count("freelist_count") * 4 >= count("page_count") {
        let _ = db.execute_batch("VACUUM");
    }
    let _ = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
}
