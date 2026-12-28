//! Tests of journal.wait (docs/extension.md section 5.1): E3, E4, E5. Synthetic data only.
//!
//! The tests here measure how long an answer takes, so they run in the timing binary
//! (`host/tests/timing.rs`), one at a time. In the journal binary the other tests of the process
//! run beside a waiter on every processor; a waiter that is ready but not scheduled for 50 ms is the
//! process's own contention and not the host: the commit rings the bell after the journal lock is
//! free, and the waiter answers as soon as it runs.
use super::support::*;
use lemonade_host::journal::{Journal, Shared, call_method_from, ingest_spool};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};

fn put(root: &Path, name: &str, doc: &lemonade_host::journal::SpoolDoc) {
    let spool = root.join("spool");
    fs::create_dir_all(&spool).unwrap();
    fs::write(spool.join(name), serde_json::to_vec(doc).unwrap()).unwrap();
}

fn prompt(cwd: &Path, session: &str, at: i64, text: &str) -> lemonade_host::journal::SpoolDoc {
    doc(
        "post",
        at,
        cwd,
        hook(session, "UserPromptSubmit", cwd, json!({"prompt": text})),
        vec![],
    )
}

fn wait(shared: &Shared, after: i64, timeout_ms: i64, remote: bool) -> Result<Value, String> {
    call_method_from(
        shared,
        "journal.wait",
        &json!({"after": after, "timeoutMs": timeout_ms}),
        T0,
        remote,
    )
    .map_err(|e| format!("{}: {}", e.kind.as_str(), e.message))
}

/// A host root with one ingested prompt; returns the shared journal, the workspace ID and the
/// highest `seq`.
fn started(rig: &Rig) -> (tempfile::TempDir, Arc<Shared>, String, i64) {
    let root = tempfile::tempdir().unwrap();
    let shared = Arc::new(Shared::open(root.path()));
    put(
        root.path(),
        "0000000000000001-1-aaaa.json",
        &prompt(&rig.main, "wait-1", T0, "first"),
    );
    ingest_spool(&shared);
    let (workspace, seq) = shared
        .with(|j| {
            let ws = j.workspaces()?[0].id.clone();
            let seq = j.status(None)?.seq;
            Ok((ws, seq))
        })
        .unwrap();
    (root, shared, workspace, seq)
}

fn ms(since: Instant) -> u128 {
    since.elapsed().as_millis()
}

#[test]
fn e3_a_waiter_is_answered_within_50_ms_of_the_commit_with_the_changed_workspace() {
    let _serial = crate::serial();
    let rig = Rig::new();
    let (root, shared, workspace, seq) = started(&rig);
    let (begun, has_begun) = mpsc::channel();
    let waiter = {
        let shared = shared.clone();
        thread::spawn(move || {
            let began = Instant::now();
            begun.send(()).unwrap();
            let reply = wait(&shared, seq, 5000, false).unwrap();
            (reply, began, Instant::now())
        })
    };
    // The 300 ms count from the moment the waiter began: a thread that a busy machine starts late
    // would otherwise have waited less than that when the commit comes.
    has_begun.recv().unwrap();
    thread::sleep(Duration::from_millis(300));
    put(
        root.path(),
        "0000000000000002-1-bbbb.json",
        &prompt(&rig.main, "wait-1", T0 + 1000, "second"),
    );
    let report = ingest_spool(&shared);
    let committed = Instant::now();
    assert_eq!(report.events, 1);
    let (reply, began, answered) = waiter.join().unwrap();
    let late = answered.saturating_duration_since(committed);
    eprintln!("E3: answered {late:?} after the commit");
    assert!(late.as_millis() <= 50, "answered {late:?} after the commit");
    assert!(
        ms(began) >= 290,
        "the wait blocked until the commit ({} ms)",
        ms(began)
    );
    let now = shared.with(|j| Ok(j.status(None)?.seq)).unwrap();
    assert!(now > seq);
    assert_eq!(reply["seq"], now);
    assert_eq!(reply["changed"], json!([workspace]));
}

/// The commit wakes the waiter itself: the answer does not wait for the 20 ms re-check, so the
/// median over twenty rounds stays far below it.
#[test]
fn a_commit_wakes_the_waiter_at_once() {
    let _serial = crate::serial();
    let rig = Rig::new();
    let (root, shared, _workspace, mut seq) = started(&rig);
    let mut late = Vec::new();
    for round in 0..20 {
        let waiter = {
            let shared = shared.clone();
            thread::spawn(move || {
                let reply = wait(&shared, seq, 5000, false).unwrap();
                (reply, Instant::now())
            })
        };
        // Long enough for the waiter to be blocked, and not a multiple of the re-check.
        thread::sleep(Duration::from_millis(37));
        put(
            root.path(),
            &format!("{:016}-1-wake.json", round + 2),
            &prompt(&rig.main, "wait-1", T0 + 2000 + round, "next"),
        );
        ingest_spool(&shared);
        let committed = Instant::now();
        let (reply, answered) = waiter.join().unwrap();
        late.push(answered.saturating_duration_since(committed));
        assert!(reply["seq"].as_i64().unwrap() > seq);
        seq = reply["seq"].as_i64().unwrap();
    }
    late.sort();
    eprintln!("wake: median {:?}, slowest {:?}", late[10], late[19]);
    assert!(
        late[10] < Duration::from_millis(10),
        "median {:?} after the commit",
        late[10]
    );
}

#[test]
fn a_wait_below_the_stored_seq_answers_at_once_and_a_wait_at_it_blocks_until_its_timeout() {
    let _serial = crate::serial();
    let rig = Rig::new();
    let (_root, shared, workspace, seq) = started(&rig);
    let began = Instant::now();
    let reply = wait(&shared, 0, 20_000, false).unwrap();
    assert!(ms(began) < 50, "answered after {} ms", ms(began));
    assert_eq!(reply, json!({"seq": seq, "changed": [workspace]}));

    let began = Instant::now();
    let reply = wait(&shared, seq, 400, false).unwrap();
    assert!(
        (390..900).contains(&ms(began)),
        "answered after {} ms",
        ms(began)
    );
    assert_eq!(reply, json!({"seq": seq, "changed": []}));

    let began = Instant::now();
    assert_eq!(wait(&shared, seq, 0, false).unwrap()["changed"], json!([]));
    assert!(ms(began) < 50);
}

#[test]
fn a_root_without_a_journal_has_seq_0_and_makes_none() {
    let _serial = crate::serial();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let began = Instant::now();
    assert_eq!(
        wait(&shared, 0, 150, false).unwrap(),
        json!({"seq": 0, "changed": []})
    );
    assert!(ms(began) >= 140);
    assert!(!root.path().join("journal.sqlite").exists());
}

/// Journals in memory with `count` workspaces, one folder each.
fn workspaces(count: usize) -> (tempfile::TempDir, Shared, Vec<String>) {
    let dir = tempfile::tempdir().unwrap();
    let base = canon(dir.path());
    let mut journal = Journal::memory().unwrap();
    let mut ids = Vec::new();
    for n in 0..count {
        let main = base.join(format!("w{n:02}"));
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        ids.push(journal.open_workspace(main.to_str().unwrap()).unwrap().id);
    }
    let shared = Shared::with_journal(dir.path(), journal);
    (dir, shared, ids)
}

#[test]
fn changed_is_sorted_and_becomes_a_star_above_64_workspaces() {
    let _serial = crate::serial();
    let (_dir, shared, mut ids) = workspaces(64);
    ids.sort();
    let reply = wait(&shared, 0, 0, false).unwrap();
    assert_eq!(
        reply["changed"],
        json!(ids),
        "64 workspaces are listed, sorted"
    );
    let (_dir, shared, _ids) = workspaces(65);
    assert_eq!(wait(&shared, 0, 0, false).unwrap()["changed"], json!(["*"]));
}

#[test]
fn bad_params_are_refused_and_nothing_waits() {
    let _serial = crate::serial();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let call = |params: Value| call_method_from(&shared, "journal.wait", &params, T0, false);
    for params in [
        json!({}),
        json!({"after": 0}),
        json!({"timeoutMs": 0}),
        json!({"after": -1, "timeoutMs": 0}),
        json!({"after": 0, "timeoutMs": -1}),
        json!({"after": 0, "timeoutMs": 20_001}),
        json!({"after": 0, "timeoutMs": 0, "extra": true}),
        json!({"after": "0", "timeoutMs": 0}),
    ] {
        let began = Instant::now();
        let error = call(params.clone()).unwrap_err();
        assert_eq!(error.kind.as_str(), "invalid", "{params}");
        assert!(ms(began) < 50);
    }
    assert!(call(json!({"after": 0, "timeoutMs": 0})).is_ok());
    assert!(call(json!({"after": 0, "timeoutMs": 20_000, "x": 1})).is_err());
}

#[test]
fn e4_the_17th_waiter_answers_at_once_and_the_sixteen_answer_at_their_timeout() {
    let _serial = crate::serial();
    let rig = Rig::new();
    let (root, shared, workspace, seq) = started(&rig);
    let sixteen = |after: i64, timeout_ms: i64| -> Vec<_> {
        (0..16)
            .map(|_| {
                let shared = shared.clone();
                thread::spawn(move || {
                    let at = Instant::now();
                    let reply = wait(&shared, after, timeout_ms, false).unwrap();
                    (reply, at.elapsed())
                })
            })
            .collect()
    };
    // They wait until something is stored, and all sixteen have their place: a thread that has not
    // had its turn yet would leave its place to the 17th.
    let waiting = sixteen(seq, 20_000);
    while shared.waiters() < 16 {
        assert!(!waiting.iter().any(|w| w.is_finished()), "a wait ended");
        thread::sleep(Duration::from_millis(1));
    }
    // A 17th wait answers at once with the current state computed against `after`.
    let at = Instant::now();
    let reply = wait(&shared, seq, 1500, false).unwrap();
    assert!(ms(at) < 100, "the 17th answered after {} ms", ms(at));
    assert_eq!(reply, json!({"seq": seq, "changed": []}));
    let at = Instant::now();
    let reply = wait(&shared, seq - 1, 1500, false).unwrap();
    assert!(ms(at) < 100);
    assert_eq!(reply, json!({"seq": seq, "changed": [workspace]}));
    assert_eq!(shared.waiters(), 16, "the sixteen still wait");
    put(
        root.path(),
        "0000000000000002-1-bbbb.json",
        &prompt(&rig.main, "wait-1", T0 + 1, "second"),
    );
    ingest_spool(&shared);
    for waiter in waiting {
        let (reply, _) = waiter.join().unwrap();
        assert_eq!(reply["changed"], json!([workspace]));
    }
    // With nothing stored after `after`, sixteen answer at their timeout.
    let seq = shared.with(|j| Ok(j.status(None)?.seq)).unwrap();
    let began = Instant::now();
    for waiter in sixteen(seq, 1500) {
        let (reply, took) = waiter.join().unwrap();
        assert_eq!(reply, json!({"seq": seq, "changed": []}));
        assert!(
            took >= Duration::from_millis(1450) && took < Duration::from_millis(2500),
            "answered after {took:?}"
        );
    }
    assert!(ms(began) < 3000);
    // The places were given back: a new wait blocks again.
    assert_eq!(shared.waiters(), 0);
    let at = Instant::now();
    wait(&shared, seq, 200, false).unwrap();
    assert!(ms(at) >= 190);
}

#[test]
fn e5_a_remote_call_waits_at_most_1000_ms() {
    let _serial = crate::serial();
    let rig = Rig::new();
    let (_root, shared, _workspace, seq) = started(&rig);
    let began = Instant::now();
    let reply = wait(&shared, seq, 20_000, true).unwrap();
    let took = ms(began);
    assert!((990..1500).contains(&took), "answered after {took} ms");
    assert_eq!(reply["changed"], json!([]));
    // A remote wait asking for less keeps it.
    let began = Instant::now();
    wait(&shared, seq, 200, true).unwrap();
    assert!((190..600).contains(&ms(began)));
}
