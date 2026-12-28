//! `<root>/flow.sqlite` (docs/extension.md section 12.5): WAL, its own lock, separate from the
//! journal. It keeps every file's scan so a host start re-reads only files that changed.
use super::{
    resolve::Source,
    scan::{Cmd, Def, Flags, Kind, Lang, Name, Ref, Scan, Spec},
};
use anyhow::Result;
use rusqlite::{Connection, OpenFlags, params};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

pub const FILE: &str = "flow.sqlite";

/// The store's schema version: a store of another version is a cache of an older host and is
/// dropped and built again.
const VERSION: i64 = 4;

/// Every table is keyed by workspace and folder (section 12.5): the workspace root and each of its
/// git worktrees has an index of its own. `folder` is the folder relative to the workspace root as
/// the journal names trees, empty for the root.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS files(
  workspace TEXT NOT NULL, folder TEXT NOT NULL, path TEXT NOT NULL, language TEXT NOT NULL,
  size INTEGER NOT NULL, mtime INTEGER NOT NULL, hash TEXT NOT NULL, scanned INTEGER NOT NULL,
  lines INTEGER NOT NULL, flags TEXT NOT NULL, PRIMARY KEY(workspace, folder, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS specs(
  workspace TEXT NOT NULL, folder TEXT NOT NULL, path TEXT NOT NULL, seq INTEGER NOT NULL,
  spec TEXT NOT NULL, kind TEXT NOT NULL, line INTEGER NOT NULL, typeOnly INTEGER NOT NULL,
  cfg INTEGER NOT NULL, unresolved INTEGER NOT NULL, public INTEGER NOT NULL, scope TEXT NOT NULL,
  extra TEXT NOT NULL, names TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS specs_path ON specs(workspace, folder, path, seq);
CREATE TABLE IF NOT EXISTS defs(
  workspace TEXT NOT NULL, folder TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL, line INTEGER NOT NULL, end INTEGER NOT NULL, local TEXT);
CREATE INDEX IF NOT EXISTS defs_path ON defs(workspace, folder, path);
CREATE TABLE IF NOT EXISTS refs(
  workspace TEXT NOT NULL, folder TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL,
  line INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS refs_path ON refs(workspace, folder, path);
CREATE TABLE IF NOT EXISTS commands(
  workspace TEXT NOT NULL, folder TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL,
  line INTEGER NOT NULL, framework TEXT NOT NULL, handler TEXT, ranges TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS commands_path ON commands(workspace, folder, path);
CREATE TABLE IF NOT EXISTS meta(
  workspace TEXT NOT NULL, folder TEXT NOT NULL, revision INTEGER NOT NULL, files INTEGER NOT NULL,
  generated INTEGER NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace, folder)) WITHOUT ROWID;
";

/// What `meta` keeps for a workspace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Meta {
    pub revision: i64,
    pub files: i64,
    pub generated: i64,
    pub digest: u64,
}

/// The flow store of a host. It opens on first use; a store that cannot open leaves the index in
/// memory only.
pub struct Store {
    path: Option<PathBuf>,
    db: Mutex<Option<Connection>>,
}

impl Store {
    pub fn open(root: &Path) -> Store {
        Store {
            path: Some(root.join(FILE)),
            db: Mutex::new(None),
        }
    }

    /// A store that keeps nothing.
    pub fn none() -> Store {
        Store {
            path: None,
            db: Mutex::new(None),
        }
    }

    fn with<R>(&self, body: impl FnOnce(&mut Connection) -> Result<R>) -> Option<R> {
        let path = self.path.as_ref()?;
        let mut guard = self.db.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.is_none() {
            *guard = connect(path).ok();
        }
        body(guard.as_mut()?).ok()
    }

    pub fn load(&self, workspace: &str, folder: &str) -> Option<(Meta, BTreeMap<String, Source>)> {
        self.with(|db| load(db, workspace, folder)).flatten()
    }

    /// Writes the files that were scanned again, drops removed ones and stores `meta`, in one
    /// transaction.
    #[allow(clippy::too_many_arguments)]
    pub fn save(
        &self,
        workspace: &str,
        folder: &str,
        changed: &[(&str, &Source)],
        removed: &[String],
        meta: Meta,
    ) {
        let _ = self.with(|db| save(db, workspace, folder, changed, removed, meta));
    }
}

fn connect(path: &Path) -> Result<Connection> {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        anyhow::ensure!(
            meta.file_type().is_file(),
            "The flow store is not a regular file"
        );
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    // Before the first statement: setting the journal mode needs a lock too, and another
    // connection to the same store is waited for instead of failing with "database is locked".
    db.busy_timeout(std::time::Duration::from_millis(5000))?;
    let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    anyhow::ensure!(mode == "wal", "SQLite WAL unavailable");
    db.execute_batch("PRAGMA synchronous=NORMAL;")?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version != VERSION {
        db.execute_batch(
            "DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS specs; DROP TABLE IF EXISTS defs;
             DROP TABLE IF EXISTS refs; DROP TABLE IF EXISTS commands; DROP TABLE IF EXISTS meta;",
        )?;
    }
    db.execute_batch(SCHEMA)?;
    db.execute_batch(&format!("PRAGMA user_version={VERSION}"))?;
    Ok(db)
}

fn load(
    db: &mut Connection,
    workspace: &str,
    folder: &str,
) -> Result<Option<(Meta, BTreeMap<String, Source>)>> {
    let meta: Option<(i64, i64, i64, String)> = db
        .query_row(
            "SELECT revision, files, generated, digest FROM meta WHERE workspace=?1 AND folder=?2",
            params![workspace, folder],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();
    let Some((revision, files, generated, digest)) = meta else {
        return Ok(None);
    };
    let mut out: BTreeMap<String, Source> = BTreeMap::new();
    {
        let mut stmt = db.prepare(
            "SELECT path, language, size, mtime, hash, scanned, lines, flags FROM files
             WHERE workspace=?1 AND folder=?2",
        )?;
        let mut rows = stmt.query(params![workspace, folder])?;
        while let Some(r) = rows.next()? {
            let path: String = r.get(0)?;
            let Some(lang) = Lang::parse(&r.get::<_, String>(1)?) else {
                continue;
            };
            let flags: Flags = serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default();
            out.insert(
                path,
                Source {
                    lang,
                    size: r.get::<_, i64>(2)? as u64,
                    mtime: r.get(3)?,
                    hash: r.get(4)?,
                    scanned: r.get(5)?,
                    scan: Scan {
                        flags,
                        lines: r.get::<_, i64>(6)? as u32,
                        ..Scan::default()
                    },
                },
            );
        }
    }
    {
        let mut stmt = db.prepare(
            "SELECT path, spec, kind, line, typeOnly, cfg, unresolved, public, scope, extra, names
             FROM specs WHERE workspace=?1 AND folder=?2 ORDER BY path, seq",
        )?;
        let mut rows = stmt.query(params![workspace, folder])?;
        while let Some(r) = rows.next()? {
            let path: String = r.get(0)?;
            let Some(source) = out.get_mut(&path) else {
                continue;
            };
            let Some(kind) = Kind::parse(&r.get::<_, String>(2)?) else {
                continue;
            };
            let names: Vec<Name> =
                serde_json::from_str(&r.get::<_, String>(10)?).unwrap_or_default();
            source.scan.specs.push(Spec {
                spec: r.get(1)?,
                kind,
                line: r.get::<_, i64>(3)? as u32,
                type_only: r.get::<_, i64>(4)? != 0,
                cfg: r.get::<_, i64>(5)? != 0,
                unresolved: r.get::<_, i64>(6)? != 0,
                public: r.get::<_, i64>(7)? != 0,
                scope: r.get(8)?,
                extra: r.get(9)?,
                names,
            });
        }
    }
    {
        let mut stmt = db.prepare(
            "SELECT path, name, kind, line, end, local FROM defs WHERE workspace=?1 AND folder=?2
             ORDER BY rowid",
        )?;
        let mut rows = stmt.query(params![workspace, folder])?;
        while let Some(r) = rows.next()? {
            let path: String = r.get(0)?;
            if let Some(source) = out.get_mut(&path) {
                source.scan.defs.push(Def {
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    line: r.get::<_, i64>(3)? as u32,
                    end: r.get::<_, i64>(4)? as u32,
                    local: r.get(5)?,
                });
            }
        }
    }
    {
        let mut stmt = db.prepare(
            "SELECT path, name, line FROM refs WHERE workspace=?1 AND folder=?2 ORDER BY rowid",
        )?;
        let mut rows = stmt.query(params![workspace, folder])?;
        while let Some(r) = rows.next()? {
            let path: String = r.get(0)?;
            if let Some(source) = out.get_mut(&path) {
                source.scan.refs.push(Ref {
                    name: r.get(1)?,
                    line: r.get::<_, i64>(2)? as u32,
                });
            }
        }
    }
    {
        let mut stmt = db.prepare(
            "SELECT path, name, line, framework, handler, ranges FROM commands
             WHERE workspace=?1 AND folder=?2 ORDER BY rowid",
        )?;
        let mut rows = stmt.query(params![workspace, folder])?;
        while let Some(r) = rows.next()? {
            let path: String = r.get(0)?;
            if let Some(source) = out.get_mut(&path) {
                let ranges: Vec<(u32, u32)> =
                    serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default();
                source.scan.commands.push(Cmd {
                    name: r.get(1)?,
                    line: r.get::<_, i64>(2)? as u32,
                    framework: r.get(3)?,
                    handler: r.get(4)?,
                    ranges,
                });
            }
        }
    }
    Ok(Some((
        Meta {
            revision,
            files,
            generated,
            digest: u64::from_str_radix(&digest, 16).unwrap_or(0),
        },
        out,
    )))
}

fn save(
    db: &mut Connection,
    workspace: &str,
    folder: &str,
    changed: &[(&str, &Source)],
    removed: &[String],
    meta: Meta,
) -> Result<()> {
    let tx = db.transaction()?;
    {
        let mut drop_rows: Vec<rusqlite::Statement<'_>> = [
            "DELETE FROM files WHERE workspace=?1 AND folder=?2 AND path=?3",
            "DELETE FROM specs WHERE workspace=?1 AND folder=?2 AND path=?3",
            "DELETE FROM defs WHERE workspace=?1 AND folder=?2 AND path=?3",
            "DELETE FROM refs WHERE workspace=?1 AND folder=?2 AND path=?3",
            "DELETE FROM commands WHERE workspace=?1 AND folder=?2 AND path=?3",
        ]
        .iter()
        .map(|sql| tx.prepare(sql))
        .collect::<rusqlite::Result<_>>()?;
        let mut file = tx.prepare(
            "INSERT INTO files(workspace, folder, path, language, size, mtime, hash, scanned, lines,
               flags)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;
        let mut spec = tx.prepare(
            "INSERT INTO specs(workspace, folder, path, seq, spec, kind, line, typeOnly, cfg,
               unresolved, public, scope, extra, names)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        )?;
        let mut def = tx.prepare(
            "INSERT INTO defs(workspace, folder, path, name, kind, line, end, local)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        let mut reference = tx.prepare(
            "INSERT INTO refs(workspace, folder, path, name, line) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        let mut command = tx.prepare(
            "INSERT INTO commands(workspace, folder, path, name, line, framework, handler, ranges)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        for path in removed {
            for stmt in &mut drop_rows {
                stmt.execute(params![workspace, folder, path])?;
            }
        }
        for (path, source) in changed {
            for stmt in &mut drop_rows {
                stmt.execute(params![workspace, folder, path])?;
            }
            let s = &source.scan;
            file.execute(params![
                workspace,
                folder,
                path,
                source.lang.as_str(),
                source.size as i64,
                source.mtime,
                source.hash,
                source.scanned,
                s.lines,
                serde_json::to_string(&s.flags)?,
            ])?;
            for (i, x) in s.specs.iter().enumerate() {
                spec.execute(params![
                    workspace,
                    folder,
                    path,
                    i as i64,
                    x.spec,
                    x.kind.as_str(),
                    x.line,
                    x.type_only,
                    x.cfg,
                    x.unresolved,
                    x.public,
                    x.scope,
                    x.extra,
                    serde_json::to_string(&x.names)?,
                ])?;
            }
            for d in &s.defs {
                def.execute(params![
                    workspace, folder, path, d.name, d.kind, d.line, d.end, d.local
                ])?;
            }
            for r in &s.refs {
                reference.execute(params![workspace, folder, path, r.name, r.line])?;
            }
            for c in &s.commands {
                command.execute(params![
                    workspace,
                    folder,
                    path,
                    c.name,
                    c.line,
                    c.framework,
                    c.handler,
                    serde_json::to_string(&c.ranges)?,
                ])?;
            }
        }
        tx.execute(
            "INSERT INTO meta(workspace, folder, revision, files, generated, digest)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(workspace, folder) DO UPDATE SET revision=excluded.revision,
               files=excluded.files, generated=excluded.generated, digest=excluded.digest",
            params![
                workspace,
                folder,
                meta.revision,
                meta.files,
                meta.generated,
                format!("{:016x}", meta.digest)
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scan_survives_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path());
        let mut source = Source::new(
            "src/a.rs",
            Lang::Rust,
            b"#[cfg(test)]\nmod tests { use super::x; }\n#[path = \"p.rs\"]\nmod p;\npub use crate::b::C;\nfn x() {}\n",
        );
        source.size = 10;
        source.mtime = 99;
        source.hash = "abc".into();
        let meta = Meta {
            revision: 3,
            files: 1,
            generated: 7,
            digest: 0xfeed,
        };
        store.save("w", "", &[("src/a.rs", &source)], &[], meta);
        // Another folder of the same workspace keeps an index of its own.
        assert!(Store::open(dir.path()).load("w", "../wt").is_none());
        let (got_meta, files) = Store::open(dir.path()).load("w", "").unwrap();
        assert_eq!(got_meta, meta);
        let mut loaded = files["src/a.rs"].clone();
        let mut want = source.clone();
        loaded.scan.refs.sort();
        want.scan.refs.sort();
        assert_eq!(loaded, want);
        store.save("w", "../wt", &[("src/b.rs", &source)], &[], meta);
        store.save("w", "", &[], &["src/a.rs".to_owned()], meta);
        assert!(Store::open(dir.path()).load("w", "").unwrap().1.is_empty());
        let (_, other) = Store::open(dir.path()).load("w", "../wt").unwrap();
        assert_eq!(other.keys().collect::<Vec<_>>(), ["src/b.rs"]);
        assert!(Store::none().load("w", "").is_none());
    }
}
