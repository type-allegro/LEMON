//! `journal.wait`, the long poll of docs/extension.md section 5.1.
//!
//! A waiter blocks a blocking-pool thread until the highest stored `seq` is above `after` or its
//! timeout passes. `wake` rings every waiter at once; each waiter also looks again every
//! `RECHECK`, so a commit path that does not ring the bell is still seen within that time.
//! Waiters read the sequence through the journal's own lock and never through `Shared::with`, so
//! a ring raised by `with` cannot be answered by another ring.
use super::{FILE, Journal, Shared};
use crate::api::{ApiResult, ErrorKind, fail};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Condvar, Mutex, OnceLock, PoisonError},
    time::{Duration, Instant},
};

/// Waits one host holds at once; a further wait answers at once.
pub const MAX_WAITERS: usize = 16;
/// Longest `timeoutMs` a wait takes.
pub const MAX_TIMEOUT_MS: i64 = 20_000;
/// `timeoutMs` on a remote connection (`docs/remote.md` section 3: one request at a time).
pub const REMOTE_TIMEOUT_MS: i64 = 1000;
/// `changed` names at most this many workspaces; more is `["*"]`.
pub const MAX_CHANGED: usize = 64;
/// How often a waiter looks again when nothing rang the bell.
const RECHECK: Duration = Duration::from_millis(20);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wait {
    after: i64,
    #[serde(rename = "timeoutMs")]
    timeout_ms: i64,
}

/// The bell commit paths ring.
struct Bell {
    rung: Mutex<u64>,
    sound: Condvar,
}

fn bell() -> &'static Bell {
    static BELL: OnceLock<Bell> = OnceLock::new();
    BELL.get_or_init(|| Bell {
        rung: Mutex::new(0),
        sound: Condvar::new(),
    })
}

impl Bell {
    fn count(&self) -> u64 {
        *self.rung.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Blocks until the bell rings after `seen` or `limit` passes.
    fn listen(&self, seen: u64, limit: Duration) {
        let guard = self.rung.lock().unwrap_or_else(PoisonError::into_inner);
        drop(
            self.sound
                .wait_timeout_while(guard, limit, |count| *count == seen)
                .unwrap_or_else(PoisonError::into_inner),
        );
    }
}

/// Wakes every waiter of `journal.wait`: a commit may have raised the `seq`. Cheap, and safe to
/// call after any commit or none; `Shared::with` calls it after each body that succeeds.
pub(crate) fn wake() {
    let bell = bell();
    *bell.rung.lock().unwrap_or_else(PoisonError::into_inner) += 1;
    bell.sound.notify_all();
}

/// How often the bell rang, for `listen`.
pub(crate) fn rung() -> u64 {
    bell().count()
}

/// Blocks a thread that looks by itself until a commit rings after `seen` or `limit` passes.
/// Returns whether it rang.
pub(crate) fn listen(seen: u64, limit: Duration) -> bool {
    bell().listen(seen, limit);
    rung() != seen
}

/// One of the sixteen places a host holds, given back on drop.
struct Slot(PathBuf);

fn held() -> &'static Mutex<HashMap<PathBuf, usize>> {
    static HELD: OnceLock<Mutex<HashMap<PathBuf, usize>>> = OnceLock::new();
    HELD.get_or_init(|| Mutex::new(HashMap::new()))
}

impl Slot {
    /// A place for a wait of the host with this root, or `None` when sixteen are held.
    fn take(root: &Path) -> Option<Self> {
        let mut held = held().lock().unwrap_or_else(PoisonError::into_inner);
        let count = held.entry(root.to_path_buf()).or_insert(0);
        if *count >= MAX_WAITERS {
            return None;
        }
        *count += 1;
        Some(Self(root.to_path_buf()))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut held = held().lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = held.get_mut(&self.0) {
            *count -= 1;
            if *count == 0 {
                held.remove(&self.0);
            }
        }
    }
}

impl Shared {
    /// The number of places held by the waits of this host.
    #[doc(hidden)]
    pub fn waiters(&self) -> usize {
        let held = held().lock().unwrap_or_else(PoisonError::into_inner);
        held.get(self.root()).copied().unwrap_or(0)
    }
}

/// Every table whose records carry the `seq` of their last change, with the workspace they
/// belong to (a control belongs to the workspace of its session). The tables that grow with the work
/// are asked for each workspace, by their index of both: a window waits again after every change.
const CHANGED: &str = "
SELECT w.id FROM workspaces w WHERE w.seq>?1
  OR EXISTS(SELECT 1 FROM events t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM episodes t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM decisions t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM steps t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM approvals t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM questions t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM usage_events t WHERE t.workspace=w.id AND t.seq>?1)
  OR EXISTS(SELECT 1 FROM risks t WHERE t.workspace=w.id AND t.seq>?1)
UNION SELECT workspace FROM sessions WHERE seq>?1
UNION SELECT workspace FROM approval_rules WHERE seq>?1
UNION SELECT workspace FROM reverts WHERE seq>?1
UNION SELECT workspace FROM coderuns WHERE seq>?1
UNION SELECT workspace FROM flow_changes WHERE seq>?1
UNION SELECT workspace FROM called WHERE seq>?1
UNION SELECT workspace FROM app_projects WHERE seq>?1
UNION SELECT workspace FROM plans WHERE seq>?1
UNION SELECT s.workspace FROM controls c JOIN sessions s ON s.id=c.session WHERE c.seq>?1
ORDER BY 1 LIMIT 65";

/// The highest stored `seq`, and the workspaces with a record above `after` (sorted; `["*"]`
/// above `MAX_CHANGED`).
fn state_of(journal: &Journal, after: i64) -> anyhow::Result<(i64, Vec<String>)> {
    let seq = journal.newest()?;
    if seq <= after {
        return Ok((seq, Vec::new()));
    }
    let mut stmt = journal.db().prepare_cached(CHANGED)?;
    let mut changed = stmt
        .query_map([after], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if changed.len() > MAX_CHANGED {
        changed = vec!["*".to_owned()];
    }
    Ok((seq, changed))
}

/// Reads the journal under its own lock. A root without a journal file has `seq` 0.
fn peek(shared: &Shared, after: i64) -> ApiResult<(i64, Vec<String>)> {
    let mut guard = shared
        .held
        .journal
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if guard.is_none() {
        if shared.is_set_aside() || !shared.root().join(FILE).exists() {
            return Ok((0, Vec::new()));
        }
        *guard = Journal::open(shared.root()).ok();
    }
    match guard.as_ref() {
        Some(journal) => state_of(journal, after).map_err(super::internal),
        None => Err(super::unavailable()),
    }
}

fn answer(seq: i64, changed: Vec<String>) -> Value {
    json!({ "seq": seq, "changed": changed })
}

/// Answers `journal.wait`. `remote` is true on a remote connection, where `timeoutMs` is
/// reduced to 1000.
pub(super) fn call(shared: &Shared, params: &Value, _now: i64, remote: bool) -> ApiResult<Value> {
    crate::rpc::call(params, |q: Wait| {
        if q.after < 0 {
            return Err(fail(ErrorKind::Invalid, "after must not be negative."));
        }
        if !(0..=MAX_TIMEOUT_MS).contains(&q.timeout_ms) {
            return Err(fail(ErrorKind::Invalid, "timeoutMs must be 0 to 20000."));
        }
        let limit = if remote {
            q.timeout_ms.min(REMOTE_TIMEOUT_MS)
        } else {
            q.timeout_ms
        };
        let bell = bell();
        // Without a place the wait is a plain read: the answer is the current state.
        let slot = Slot::take(shared.root());
        let deadline = Instant::now() + Duration::from_millis(limit as u64);
        loop {
            // Counted before the look, so a ring between the look and the listen is not lost.
            let seen = bell.count();
            let (seq, changed) = peek(shared, q.after)?;
            let left = deadline.saturating_duration_since(Instant::now());
            if seq > q.after || slot.is_none() || left.is_zero() {
                return Ok(answer(seq, changed));
            }
            bell.listen(seen, left.min(RECHECK));
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::StatementStatus;

    /// The window waits again after every change, so what a wait reads must not grow with the store.
    #[test]
    fn a_wait_reads_no_more_when_the_store_has_grown() {
        let journal = Journal::memory().unwrap();
        let c = journal.db();
        c.execute_batch(
            "INSERT INTO workspaces(id, root, name, seq) VALUES ('a', '/a', 'a', 1), ('b', '/b', 'b', 2);",
        )
        .unwrap();
        let steps = |after: i64| {
            let mut stmt = c.prepare_cached(CHANGED).unwrap();
            stmt.reset_status(StatementStatus::VmStep);
            let changed = stmt
                .query_map([after], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            (changed, stmt.get_status(StatementStatus::VmStep))
        };
        let grows = |from: i64, to: i64| {
            for sql in [
                "INSERT INTO events(seq, workspace, session, at, actor, kind, summary, files, detail)
                 VALUES (?1, 'a', 1, 1, 'codex', 'command', '', '[]', '{}')",
                "INSERT INTO usage_events(seq, workspace, session, at, source)
                 VALUES (?1, 'a', 1, 1, 'x')",
                "INSERT INTO risks(id, seq, workspace, kind, severity, text, at)
                 VALUES (?1, ?1, 'a', 'x', 'low', '', 1)",
            ] {
                let mut stmt = c.prepare(sql).unwrap();
                for seq in from..to {
                    stmt.execute([seq]).unwrap();
                }
            }
        };
        grows(10, 20);
        let (changed, few) = steps(18);
        assert_eq!(changed, ["a"]);
        grows(20, 2_000);
        let (changed, many) = steps(1_998);
        assert_eq!(changed, ["a"]);
        assert!(
            many <= few + 20,
            "{few} steps with 10 rows, {many} with 2,000"
        );
        assert_eq!(steps(1).0, ["a", "b"]);
        assert_eq!(steps(1_999).0, [""; 0]);
    }
}
