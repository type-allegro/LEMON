//! Crash and concurrency tests for the store (docs/architecture.md 003,
//! docs/engine.md Persistence). The test binary runs itself as the writer
//! child, so no helper program is needed.
//!
//! Counts: 64 forced kills over fresh stores (about 30 revisions each),
//! 2 x 8 raced commits in threads and 2 x 10 in processes.
mod support;

use lemonade_host::{
    domain::*,
    edit::{self},
    store::Store,
};
use std::{
    collections::BTreeSet,
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use support::chain::{self, LAST, PROJECT};

const CHILD: &str = "LEMON_CRASH_CHILD";
const WHO: &str = "LEMON_CRASH_WHO";
const KILLS: usize = 64;
const RACE_LAST: u64 = 11;

fn sandbox() -> tempfile::TempDir {
    tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

fn ack(line: &str) {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}").unwrap();
    out.flush().unwrap();
}

/// The writer. Under the parent it commits the fixed sequence and prints the
/// revision after each commit returns. Run by hand it does nothing.
#[test]
fn child_writer() {
    let Some(root) = std::env::var_os(CHILD) else {
        return;
    };
    let root = Path::new(&root);
    let all = chain::expected();
    if let Ok(who) = std::env::var(WHO) {
        // Opening can fail while another process is in the middle of a write.
        let opened = (0..200).find_map(|_| {
            Store::open(root).ok().or_else(|| {
                thread::sleep(Duration::from_millis(5));
                None
            })
        });
        ack("READY");
        return match opened {
            Some(mut store) => race(&mut store, &who),
            None => ack("STUCK"),
        };
    }
    let mut store = Store::open(root).unwrap();
    ack("READY");
    let mut revision = match store.load(PROJECT) {
        Ok(b) => b.revision,
        Err(_) => {
            store.create(&all[0]).unwrap();
            ack("ACK 1");
            1
        }
    };
    while revision < LAST {
        revision += 1;
        store.commit(&chain::change(&all, revision)).unwrap();
        ack(&format!("ACK {revision}"));
    }
    ack("DONE");
}

/// Two writers racing for the same revisions. Whoever loses must reload.
fn race(store: &mut Store, who: &str) {
    let (won, stuck) = racing(store, who);
    for revision in won {
        ack(&format!("ACK {revision}"));
    }
    ack(if stuck { "STUCK" } else { "DONE" });
}

/// Commits until the project reaches RACE_LAST and returns the revisions whose
/// commit reported success, and whether the writer gave up. A failed load or
/// commit is only retried: with several Stores on one folder either can fail
/// although the other made progress, and the folder can end up wedged for good
/// (the file no longer matches the ledger), which this reports instead of hanging.
fn racing(store: &mut Store, who: &str) -> (Vec<u64>, bool) {
    let (mut won, mut failures) = (Vec::new(), 0);
    let start = Instant::now();
    while failures < 300 && start.elapsed() < Duration::from_secs(8) {
        let head = match store.load(PROJECT) {
            Ok(head) => head,
            Err(_) => {
                failures += 1;
                continue;
            }
        };
        if head.revision >= RACE_LAST {
            return (won, false);
        }
        let name = format!("{who} writes {}", head.revision + 1);
        let goal = head.goal.clone();
        let after = edit::apply(&head, &Edit::Project { name, goal }, false).unwrap();
        let change = History {
            id: format!("{who}-{}", after.revision),
            summary: "race".into(),
            via: who.into(),
            at: after.revision,
            before: head,
            after,
        };
        match store.commit(&change) {
            Ok(()) => won.push(change.after.revision),
            Err(_) => failures += 1,
        }
    }
    (won, true)
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

struct Writer {
    child: Child,
    reader: thread::JoinHandle<Vec<String>>,
    ready: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
    acks: Arc<AtomicUsize>,
    last: Arc<AtomicU64>,
    stamps: Arc<Mutex<Vec<Instant>>>,
}

fn spawn(root: &Path, who: Option<&str>) -> Writer {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["child_writer", "--exact", "--nocapture", "--test-threads=1"])
        .env(CHILD, root)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    if let Some(who) = who {
        command.env(WHO, who);
    }
    let mut child = command.spawn().unwrap();
    let out = child.stdout.take().unwrap();
    let ready = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));
    let acks = Arc::new(AtomicUsize::new(0));
    let last = Arc::new(AtomicU64::new(0));
    let stamps = Arc::new(Mutex::new(Vec::new()));
    let (r, a, l, s, d) = (
        ready.clone(),
        acks.clone(),
        last.clone(),
        stamps.clone(),
        done.clone(),
    );
    let reader = thread::spawn(move || {
        let mut lines = Vec::new();
        for line in BufReader::new(out).lines() {
            let Ok(line) = line else { break };
            if line.ends_with("READY") {
                r.store(true, Ordering::SeqCst);
            } else if let Some(n) = line
                .strip_prefix("ACK ")
                .and_then(|n| n.parse::<u64>().ok())
            {
                s.lock().unwrap().push(Instant::now());
                l.fetch_max(n, Ordering::SeqCst);
                a.fetch_add(1, Ordering::SeqCst);
            }
            lines.push(line);
        }
        d.store(true, Ordering::SeqCst);
        lines
    });
    Writer {
        child,
        reader,
        ready,
        done,
        acks,
        last,
        stamps,
    }
}

impl Writer {
    /// SIGKILL on Unix, TerminateProcess on Windows. No chance to clean up.
    fn kill(mut self) -> (bool, u64, Vec<Instant>) {
        let alive = self.child.try_wait().unwrap().is_none();
        let _ = self.child.kill();
        self.child.wait().unwrap();
        let lines = self.reader.join().unwrap();
        let last = lines
            .iter()
            .filter_map(|l| l.strip_prefix("ACK ")?.parse::<u64>().ok())
            .max()
            .unwrap_or(0);
        assert_eq!(last, self.last.load(Ordering::SeqCst));
        let stamps = self.stamps.lock().unwrap().clone();
        (alive, last, stamps)
    }
}

fn wait_for(limit: Duration, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < limit, "writer made no progress");
        thread::yield_now();
    }
}

fn spin(micros: u64) {
    let start = Instant::now();
    while start.elapsed() < Duration::from_micros(micros) {
        std::hint::spin_loop();
    }
}

fn count(store: &Store, sql: &str) -> i64 {
    store.db().query_row(sql, [], |r| r.get(0)).unwrap()
}

/// What a fresh Store must show after any kill. Returns the revision (0 when
/// the project does not exist), after checking everything about it.
fn check_state(root: &Path, all: &[Blueprint], acked: u64) -> u64 {
    let mut store = Store::open(root).expect("a store a writer was killed in must open");
    assert_eq!(
        store
            .db()
            .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM store_versions WHERE pending=1"
        ),
        0
    );
    let revision = match store.load(PROJECT) {
        Ok(b) => b.revision,
        Err(error) => {
            assert_eq!(acked, 0, "acknowledged revision {acked} is gone: {error:#}");
            assert!(store.list().unwrap().is_empty());
            return 0;
        }
    };
    assert!(
        revision == acked || revision == acked + 1,
        "acknowledged {acked}, found {revision}"
    );
    let expected = &all[revision as usize - 1];
    assert_eq!(
        &store.load(PROJECT).unwrap(),
        expected,
        "state at revision {revision}"
    );
    assert_eq!(
        fs::read(store.project_file(PROJECT).unwrap()).unwrap(),
        serde_json::to_vec(expected).unwrap(),
        "bytes at revision {revision}"
    );
    assert_eq!(
        store.list().unwrap(),
        [(PROJECT.to_string(), expected.name.clone())]
    );
    let history = store.history(PROJECT, usize::MAX).unwrap();
    assert_eq!(history.len() as u64, revision - 1, "history length");
    for (at, change) in (2..=revision).rev().zip(&history) {
        assert_eq!(change, &chain::change(all, at));
        assert_eq!(&store.get_change(PROJECT, &change.id).unwrap(), change);
    }
    revision
}

/// A pending intent left in the ledger by a kill, seen before anything recovers it.
fn pending_intents(root: &Path) -> i64 {
    let ledger = root.join("ledger.sqlite3");
    if !ledger.exists() {
        return 0;
    }
    let db = rusqlite::Connection::open(ledger).unwrap();
    db.query_row(
        "SELECT count(*) FROM store_versions WHERE pending=1",
        [],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

#[test]
fn killing_the_writer_at_random_points_loses_nothing_acknowledged() {
    let all = chain::expected();
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let (mut kills, mut rounds, mut interrupted) = (0, 0, 0);
    let mut spread = BTreeSet::new();
    let mut typical = 8_000.0_f64;
    while kills < KILLS {
        rounds += 1;
        let dir = sandbox();
        let root = dir.path().join("store");
        let mut acked = 0;
        while acked < LAST && kills < KILLS {
            let writer = spawn(&root, None);
            let target = (rng.next() % 4) as usize;
            let (ready, acks, done) = (
                writer.ready.clone(),
                writer.acks.clone(),
                writer.done.clone(),
            );
            // A writer near the end of the sequence may finish before the target.
            wait_for(Duration::from_secs(60), || {
                done.load(Ordering::SeqCst)
                    || (ready.load(Ordering::SeqCst) && acks.load(Ordering::SeqCst) >= target)
            });
            spin(rng.next() % (typical * 1.5) as u64);
            let (alive, seen, stamps) = writer.kill();
            if alive {
                kills += 1;
                spread.insert(seen);
            }
            if let [.., a, b] = stamps.as_slice() {
                let gap = (*b - *a).as_micros() as f64;
                typical = 0.7 * typical + 0.3 * gap.clamp(500.0, 100_000.0);
            }
            interrupted += i64::from(pending_intents(&root) > 0);
            // Nothing the writer printed may be lost, and the parent's own
            // view of its last acknowledgement is the floor.
            acked = acked.max(seen);
            let revision = check_state(&root, &all, acked);
            // The store must take the next commit after the crash.
            let mut store = Store::open(&root).unwrap();
            match revision {
                0 => store.create(&all[0]).unwrap(),
                r if r < LAST => store.commit(&chain::change(&all, r + 1)).unwrap(),
                _ => {}
            }
            drop(store);
            acked = revision.max(1) + u64::from((1..LAST).contains(&revision));
            assert_eq!(check_state(&root, &all, acked), acked);
            let leftovers = fs::read_dir(root.join("projects"))
                .map(|d| d.filter_map(Result::ok).count())
                .unwrap_or(0);
            let names: Vec<_> = fs::read_dir(root.join("projects"))
                .unwrap()
                .filter_map(Result::ok)
                .map(|e| (e.file_name(), e.metadata().unwrap().len()))
                .collect();
            assert_eq!(
                leftovers, 1,
                "an interrupted replacement left files in projects/: {names:?}"
            );
        }
    }
    assert!(
        kills >= 60 && spread.len() >= 8,
        "kills {kills} landed on {spread:?}"
    );
    eprintln!(
        "{kills} kills in {rounds} stores at {} different acknowledged revisions; {interrupted} left an unfinished intent",
        spread.len()
    );
}

fn two_revisions(all: &[Blueprint], store: &mut Store) {
    store.create(&all[0]).unwrap();
    store.commit(&chain::change(all, 2)).unwrap();
}

#[test]
fn a_stale_base_is_refused_and_stores_nothing() {
    let all = chain::expected();
    let dir = sandbox();
    let mut store = Store::open(dir.path()).unwrap();
    two_revisions(&all, &mut store);
    let file = store.project_file(PROJECT).unwrap();
    let bytes = fs::read(&file).unwrap();
    let rows = count(&store, "SELECT count(*) FROM store_versions");
    // Builds on revision 1 although revision 2 is current.
    let mut stale = chain::change(&all, 3);
    stale.before = all[0].clone();
    stale.after.revision = 2;
    assert!(store.commit(&stale).is_err());
    // Right base content but a skipped revision number.
    let mut skipped = chain::change(&all, 3);
    skipped.after.revision = 4;
    assert!(store.commit(&skipped).is_err());
    // Right revision numbers but a base that is not what was stored.
    let mut forged = chain::change(&all, 3);
    forged.before.goal = "someone else's goal".into();
    assert!(store.commit(&forged).is_err());
    for refused in [&stale, &skipped, &forged] {
        assert!(store.get_change(PROJECT, &refused.id).is_err() || refused.id == "c3");
    }
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    assert_eq!(store.load(PROJECT).unwrap(), all[1]);
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(count(&store, "SELECT count(*) FROM store_versions"), rows);
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM store_versions WHERE pending=1"
        ),
        0
    );
    assert_eq!(
        store.history(PROJECT, 10).unwrap(),
        [chain::change(&all, 2)]
    );
    // The refusals did not burn the change ID or the revision.
    store.commit(&chain::change(&all, 3)).unwrap();
    assert_eq!(store.load(PROJECT).unwrap(), all[2]);
}

#[test]
fn the_same_change_is_not_applied_twice_across_a_reopen() {
    let all = chain::expected();
    let dir = sandbox();
    let mut store = Store::open(dir.path()).unwrap();
    two_revisions(&all, &mut store);
    store.commit(&chain::change(&all, 3)).unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    let rows = count(&store, "SELECT count(*) FROM store_versions");
    let bytes = fs::read(store.project_file(PROJECT).unwrap()).unwrap();
    // Replaying either known change is idempotent, even after later ones exist.
    store.commit(&chain::change(&all, 3)).unwrap();
    store.commit(&chain::change(&all, 2)).unwrap();
    assert_eq!(count(&store, "SELECT count(*) FROM store_versions"), rows);
    assert_eq!(store.load(PROJECT).unwrap(), all[2]);
    assert_eq!(
        fs::read(store.project_file(PROJECT).unwrap()).unwrap(),
        bytes
    );
    assert_eq!(store.history(PROJECT, 10).unwrap().len(), 2);
    // The same ID with different content is a conflict, not a replay.
    for tweak in [
        |c: &mut History| c.summary.push('!'),
        |c: &mut History| c.via.push('!'),
        |c: &mut History| c.at += 1,
        |c: &mut History| c.after.goal.push('!'),
        |c: &mut History| c.before.goal.push('!'),
    ] {
        let mut other = chain::change(&all, 3);
        tweak(&mut other);
        assert!(store.commit(&other).is_err());
    }
    // An old ID cannot be reused for a new revision either.
    let mut reused = chain::change(&all, 4);
    reused.id = "c2".into();
    assert!(store.commit(&reused).is_err());
    assert_eq!(count(&store, "SELECT count(*) FROM store_versions"), rows);
    store.commit(&chain::change(&all, 4)).unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    store.commit(&chain::change(&all, 4)).unwrap();
    assert_eq!(store.load(PROJECT).unwrap(), all[3]);
    assert_eq!(store.history(PROJECT, 10).unwrap().len(), 3);
}

#[test]
fn a_damaged_project_file_is_an_error_and_is_left_alone() {
    let all = chain::expected();
    let healthy = {
        let mut b = all[0].clone();
        b.id = "other-project".into();
        b
    };
    let good = serde_json::to_vec(&all[1]).unwrap();
    let damages: Vec<(&str, Vec<u8>)> = vec![
        ("truncated", good[..good.len() / 2].to_vec()),
        ("truncated to one byte", good[..1].to_vec()),
        ("empty", Vec::new()),
        ("not json", b"{ nope".to_vec()),
        ("binary", (0..=255u8).collect()),
        ("valid json, wrong shape", b"{}".to_vec()),
        ("trailing bytes", [good.as_slice(), b"\n"].concat()),
        ("bit flip", {
            let mut v = good.clone();
            v[good.len() / 3] ^= 0x01;
            v
        }),
        ("an older revision", serde_json::to_vec(&all[0]).unwrap()),
    ];
    for (label, damaged) in damages {
        let dir = sandbox();
        let mut store = Store::open(dir.path()).unwrap();
        two_revisions(&all, &mut store);
        store.create(&healthy).unwrap();
        let file = store.project_file(PROJECT).unwrap();
        let mut current = healthy.clone();
        drop(store);
        fs::write(&file, &damaged).unwrap();
        for attempt in 0..2 {
            let mut store =
                Store::open(dir.path()).unwrap_or_else(|e| panic!("{label}: open failed: {e:#}"));
            assert!(
                store.load(PROJECT).is_err(),
                "{label}: a damaged file loaded"
            );
            assert_eq!(
                fs::read(&file).unwrap(),
                damaged,
                "{label}: bytes changed on load"
            );
            assert!(
                store.commit(&chain::change(&all, 3)).is_err(),
                "{label}: committed over damage"
            );
            assert_eq!(
                fs::read(&file).unwrap(),
                damaged,
                "{label}: bytes changed on commit"
            );
            let unrelated = store
                .load(&healthy.id)
                .unwrap_or_else(|e| panic!("{label}: other project: {e:#}"));
            assert_eq!(unrelated, current);
            let ids: Vec<_> = store
                .list()
                .map(|l| l.into_iter().map(|p| p.0).collect())
                .unwrap_or_default();
            assert!(
                ids.contains(&healthy.id),
                "{label}: list lost the healthy project"
            );
            if attempt == 0 {
                let mut next = edit::apply(
                    &healthy,
                    &Edit::Project {
                        name: "still works".into(),
                        goal: String::new(),
                    },
                    false,
                )
                .unwrap();
                next.revision = healthy.revision + 1;
                let change = History {
                    id: "other-1".into(),
                    summary: "x".into(),
                    via: "t".into(),
                    at: 1,
                    before: healthy.clone(),
                    after: next.clone(),
                };
                store
                    .commit(&change)
                    .unwrap_or_else(|e| panic!("{label}: other commit: {e:#}"));
                assert_eq!(store.load(&healthy.id).unwrap(), next);
                current = next;
            }
        }
        // Putting the original bytes back heals it without any special step.
        fs::write(&file, &good).unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        assert_eq!(
            store.load(PROJECT).unwrap(),
            all[1],
            "{label}: not healed by the original bytes"
        );
    }
}

#[test]
fn a_missing_project_file_is_an_error_and_is_not_recreated() {
    let all = chain::expected();
    let dir = sandbox();
    let mut store = Store::open(dir.path()).unwrap();
    two_revisions(&all, &mut store);
    let file = store.project_file(PROJECT).unwrap();
    drop(store);
    fs::remove_file(&file).unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    assert!(store.load(PROJECT).is_err());
    assert!(store.commit(&chain::change(&all, 3)).is_err());
    assert!(!file.exists(), "the store invented a project file");
}

#[test]
fn two_stores_on_one_folder_race_but_cannot_both_win_a_revision() {
    // What the code guarantees. Store takes no lock of its own, so any number
    // of Stores and processes can open one folder, and they can all write.
    // Each commit is a compare-and-swap: an IMMEDIATE transaction checks the
    // exact bytes of the previous revision and the ledger allows one open
    // intent per project. So the ledger stays one unbroken chain and no two
    // writers are ever told success for the same revision.
    // What it does not guarantee: a commit can return an error although it was
    // applied (the other Store finished the intent first), a load can fail
    // while the other Store works, and a late installer can put an older
    // snapshot over a newer project file, after which that project refuses
    // loads and commits until repaired. docs/engine.md leaves exclusive
    // ownership of the folder to the host (transport::claim), not to Store.
    let all = chain::expected();
    let dir = sandbox();
    let mut first = Store::open(dir.path()).unwrap();
    let mut second = Store::open(dir.path()).unwrap();
    first.create(&all[0]).unwrap();
    assert_eq!(second.load(PROJECT).unwrap(), all[0]);
    let mut loser = chain::change(&all, 2);
    first.commit(&loser).unwrap();
    loser.id = "other-writer".into();
    loser.after.name = "the other writer".into();
    assert!(second.commit(&loser).is_err(), "a stale second store wrote");
    assert_eq!(second.load(PROJECT).unwrap(), all[1]);
    assert_eq!(first.load(PROJECT).unwrap(), all[1]);

    let root = Arc::new(dir.path().to_path_buf());
    let handles: Vec<_> = ["a", "b"]
        .into_iter()
        .map(|who| {
            let root = root.clone();
            thread::spawn(move || racing(&mut Store::open(&root).unwrap(), who))
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let stuck = results.iter().filter(|r| r.1).count();
    let won: Vec<Vec<u64>> = results.into_iter().map(|r| r.0).collect();
    assert_ledger_sound(dir.path(), ["a", "b"], &won, stuck);
}

/// What holds however the writers interleave, read straight from the ledger:
/// committed revisions form one unbroken chain, at most one intent is open,
/// and a writer told "success" owns that revision. Nothing is asserted about
/// the project file or about liveness: see the comment on the test above.
fn assert_ledger_sound(root: &Path, who: [&str; 2], won: &[Vec<u64>], stuck: usize) {
    let db = rusqlite::Connection::open(root.join("ledger.sqlite3")).unwrap();
    let mut rows = db
        .prepare(
            "SELECT seq, parent, change_id, json_extract(CAST(snapshot AS TEXT), '$.revision')
             FROM store_versions WHERE project=?1 AND pending=0 ORDER BY seq",
        )
        .unwrap();
    let rows: Vec<(i64, Option<i64>, Option<String>, u64)> = rows
        .query_map([PROJECT], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? as u64))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for (at, row) in rows.iter().enumerate() {
        assert_eq!(
            row.3,
            at as u64 + 1,
            "revisions are not consecutive: {rows:?}"
        );
        assert_eq!(
            row.1,
            at.checked_sub(1).map(|p| rows[p].0),
            "a revision has two children: {rows:?}"
        );
    }
    let open: i64 = db
        .query_row(
            "SELECT count(*) FROM store_versions WHERE pending=1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(open <= 1);
    let mut told = BTreeSet::new();
    for (name, revisions) in who.iter().zip(won) {
        for &r in revisions {
            assert!(told.insert(r), "revision {r} was reported as won twice");
            assert_eq!(
                rows[r as usize - 1].2.as_deref(),
                Some(format!("{name}-{r}").as_str()),
                "revision {r} belongs to someone else"
            );
        }
    }
    let applied = (rows.len() as u64).saturating_sub(1);
    eprintln!(
        "raced commits: ledger holds {} revisions, {} reported success, {} applied although the writer saw an error, {stuck} of 2 writers gave up",
        rows.len(),
        told.len(),
        (applied as usize).saturating_sub(told.len() + 1),
    );
}

#[test]
fn two_processes_on_one_folder_race_but_cannot_both_win_a_revision() {
    let all = chain::expected();
    let dir = sandbox();
    let root = dir.path().join("store");
    let mut store = Store::open(&root).unwrap();
    store.create(&all[0]).unwrap();
    drop(store);
    let writers: Vec<_> = ["p", "q"]
        .into_iter()
        .map(|who| spawn(&root, Some(who)))
        .collect();
    let (mut won, mut stuck) = (Vec::new(), 0);
    for mut writer in writers {
        assert!(
            writer.child.wait().unwrap().success(),
            "a racing writer crashed"
        );
        let lines = writer.reader.join().unwrap();
        stuck += usize::from(lines.iter().any(|l| l.ends_with("STUCK")));
        won.push(
            lines
                .iter()
                .filter_map(|l| l.strip_prefix("ACK ")?.parse::<u64>().ok())
                .collect::<Vec<_>>(),
        );
    }
    assert_ledger_sound(&root, ["p", "q"], &won, stuck);
}

#[test]
fn positions_survive_the_store_bit_for_bit() {
    let all = chain::expected();
    let dir = sandbox();
    let mut store = Store::open(dir.path()).unwrap();
    store.create(&all[0]).unwrap();
    let mut live = all[0].clone();
    for (n, x) in [
        0.1 + 0.2,
        -0.0,
        5e-324,
        f64::MAX,
        f64::MIN,
        f64::MIN_POSITIVE,
        1e21,
        1e-7,
        123_456_789.123_456_79,
        2f64.powi(53) + 2.0,
        1.0 / 3.0,
        -2.5e-300,
    ]
    .into_iter()
    .enumerate()
    {
        let positions = vec![Position {
            id: "src".into(),
            x,
            y: -x,
        }];
        let next = edit::apply(&live, &Edit::Move { positions }, false).unwrap();
        let change = History {
            id: format!("move-{n}"),
            summary: "move".into(),
            via: "t".into(),
            at: n as u64,
            before: live.clone(),
            after: next.clone(),
        };
        store.commit(&change).unwrap();
        let loaded = store.load(PROJECT).unwrap();
        let node = loaded.node("src").unwrap();
        assert_eq!(
            (node.x.to_bits(), node.y.to_bits()),
            (x.to_bits(), (-x).to_bits())
        );
        assert_eq!(
            serde_json::to_vec(&loaded).unwrap(),
            serde_json::to_vec(&next).unwrap()
        );
        assert_eq!(store.get_change(PROJECT, &change.id).unwrap(), change);
        live = next;
    }
}

#[test]
fn files_left_by_an_interrupted_replacement_are_swept_and_nothing_else_is() {
    let all = chain::expected();
    let dir = sandbox();
    let mut store = Store::open(dir.path()).unwrap();
    two_revisions(&all, &mut store);
    let projects = store
        .project_file(PROJECT)
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf();
    drop(store);
    fs::write(projects.join(".tmpAbC123"), b"half a snapshot").unwrap();
    fs::write(projects.join("notes.txt"), b"mine").unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    assert!(!projects.join(".tmpAbC123").exists());
    assert_eq!(fs::read(projects.join("notes.txt")).unwrap(), b"mine");
    assert_eq!(store.load(PROJECT).unwrap(), all[1]);
}
