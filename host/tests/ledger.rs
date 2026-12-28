//! A write that is refused leaves nothing, and damage to any row of the ledger
//! is damage (docs/architecture.md 003, docs/protocol.md Rules).
use lemonade_host::{
    api::{Api, ChangeParams, EditParams, ErrorKind, HistoryParams, OpenParams, RevertParams},
    domain::*,
    edit::{self},
    samples,
    store::{self, Step, Store},
};
use rusqlite::Connection;
use std::{fs, path::Path, time::Instant};

fn sandbox() -> tempfile::TempDir {
    tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

/// A project with `revisions` committed revisions, written straight into the
/// ledger so that a thousand of them cost nothing. Each row is exactly what
/// `Store::commit` would have stored.
fn long_project(root: &Path, revisions: u64) -> Blueprint {
    let mut store = Store::open(root).unwrap();
    let mut now = samples::frame_lab();
    store.create(&now).unwrap();
    let mut parent: i64 = store
        .db()
        .query_row("SELECT max(seq) FROM store_versions", [], |r| r.get(0))
        .unwrap();
    while now.revision < revisions {
        let positions = vec![Position {
            id: "pair".into(),
            x: now.revision as f64,
            y: 1.0,
        }];
        let after = edit::apply(&now, &Edit::Move { positions }, false).unwrap();
        let id = format!("c{}", after.revision);
        let details = serde_json::to_vec(&(&id, "Moved", "direct", after.revision)).unwrap();
        let snapshot = serde_json::to_vec(&after).unwrap();
        store
            .db()
            .execute(
                "INSERT INTO store_versions
                    (project,name,parent,change_id,details,details_hash,snapshot,hash,pending)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,0)",
                rusqlite::params![
                    after.id,
                    after.name,
                    parent,
                    id,
                    details,
                    digest(&details),
                    snapshot,
                    digest(&snapshot)
                ],
            )
            .unwrap();
        parent = store.db().last_insert_rowid();
        now = after;
    }
    fs::write(
        store.project_file(&now.id).unwrap(),
        serde_json::to_vec(&now).unwrap(),
    )
    .unwrap();
    now
}

// ------------------------------------------------------------------ helpers

fn root_of(project: &Path) -> std::path::PathBuf {
    project.to_path_buf()
}

fn ledger(root: &Path) -> Connection {
    let db = Connection::open(root.join("ledger.sqlite3")).unwrap();
    db.execute_batch("PRAGMA foreign_keys=OFF").unwrap();
    db
}

/// Every row of the ledger as one text each, with the blobs in hex.
fn rows(root: &Path) -> Vec<String> {
    let db = ledger(root);
    let mut stmt = db
        .prepare(
            "SELECT seq,project,name,parent,change_id,details,details_hash,snapshot,hash,pending
             FROM store_versions ORDER BY seq",
        )
        .unwrap();
    stmt.query_map([], |row| {
        let mut parts = Vec::new();
        for i in 0..10 {
            parts.push(match row.get_ref(i).unwrap() {
                rusqlite::types::ValueRef::Null => "null".to_owned(),
                rusqlite::types::ValueRef::Integer(n) => n.to_string(),
                rusqlite::types::ValueRef::Real(n) => n.to_string(),
                rusqlite::types::ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
                rusqlite::types::ValueRef::Blob(b) => hex::encode(b),
            });
        }
        Ok(parts.join("|"))
    })
    .unwrap()
    .collect::<Result<_, _>>()
    .unwrap()
}

fn pending(root: &Path) -> i64 {
    ledger(root)
        .query_row(
            "SELECT count(*) FROM store_versions WHERE pending=1",
            [],
            |r| r.get(0),
        )
        .unwrap()
}

fn file_of(root: &Path, project: &str) -> Option<Vec<u8>> {
    fs::read(root.join("projects").join(format!("{project}.json"))).ok()
}

fn moved(from: &Blueprint, id: &str, x: f64) -> History {
    let positions = vec![Position {
        id: "pair".into(),
        x,
        y: 2.0,
    }];
    let after = edit::apply(from, &Edit::Move { positions }, false).unwrap();
    History {
        id: id.into(),
        summary: "Moved".into(),
        via: "direct".into(),
        at: u64::from(after.revision as u32),
        before: from.clone(),
        after,
    }
}

/// A project with `n` committed changes, written by `Store::commit`.
fn committed(root: &Path, n: u64) -> (Store, Vec<History>) {
    let mut store = Store::open(root).unwrap();
    let mut now = samples::frame_lab();
    store.create(&now).unwrap();
    let mut changes = Vec::new();
    for i in 0..n {
        let change = moved(&now, &format!("c{}", i + 1), i as f64 + 5.0);
        store.commit(&change).unwrap();
        now = change.after.clone();
        changes.push(change);
    }
    (store, changes)
}

const PROJECT: &str = "frame-lab";

// ------------------------------------------------------------------ a refused write leaves nothing

#[test]
fn a_write_that_fails_before_the_new_file_is_in_place_leaves_nothing() {
    for step in [Step::Verify, Step::Intent, Step::Journal, Step::Install] {
        let temp = sandbox();
        let root = root_of(temp.path());
        let (mut store, changes) = committed(&root, 2);
        let next = moved(&changes[1].after, "c3", 99.0);
        let (rows_before, file_before) = (rows(&root), file_of(&root, PROJECT));
        store.fail_at(Some(step));
        assert!(store.commit(&next).is_err(), "{step:?}");
        store.fail_at(None);
        assert_eq!(rows(&root), rows_before, "{step:?}: the rows");
        assert_eq!(file_of(&root, PROJECT), file_before, "{step:?}: the file");
        assert_eq!(pending(&root), 0, "{step:?}");
        // Nothing is left to recover, and the same write goes through afterwards.
        drop(store);
        let mut store = Store::open(&root).unwrap();
        assert_eq!(rows(&root), rows_before, "{step:?}: after a restart");
        assert_eq!(store.load(PROJECT).unwrap(), changes[1].after);
        store.commit(&next).unwrap();
        assert_eq!(store.load(PROJECT).unwrap(), next.after);
        assert_eq!(rows(&root).len(), rows_before.len() + 1);
    }
}

#[test]
fn a_project_that_fails_to_be_created_leaves_nothing() {
    for step in [Step::Intent, Step::Journal, Step::Install] {
        let temp = sandbox();
        let root = root_of(temp.path());
        let mut store = Store::open(&root).unwrap();
        store.fail_at(Some(step));
        assert!(store.create(&samples::frame_lab()).is_err(), "{step:?}");
        store.fail_at(None);
        assert!(rows(&root).is_empty(), "{step:?}");
        assert_eq!(file_of(&root, PROJECT), None, "{step:?}");
        store.create(&samples::frame_lab()).unwrap();
        assert_eq!(rows(&root).len(), 1);
    }
}

#[test]
fn a_write_that_fails_after_the_new_file_is_in_place_is_finished_once() {
    for step in [Step::Replaced, Step::Visible] {
        let temp = sandbox();
        let root = root_of(temp.path());
        let (mut store, changes) = committed(&root, 2);
        let next = moved(&changes[1].after, "c3", 99.0);
        let rows_before = rows(&root);
        store.fail_at(Some(step));
        assert!(store.commit(&next).is_err(), "{step:?}");
        store.fail_at(None);
        // The new file is there, so the intent stays. Nothing else changed.
        assert_eq!(pending(&root), 1, "{step:?}");
        assert_eq!(
            rows(&root)[..rows_before.len()],
            rows_before[..],
            "{step:?}"
        );
        assert_eq!(
            file_of(&root, PROJECT).unwrap(),
            serde_json::to_vec(&next.after).unwrap(),
            "{step:?}"
        );
        // The next access finishes it, and repeating the write adds nothing.
        assert_eq!(store.load(PROJECT).unwrap(), next.after, "{step:?}");
        assert_eq!(pending(&root), 0, "{step:?}");
        let finished = rows(&root);
        assert_eq!(finished.len(), rows_before.len() + 1, "{step:?}");
        store.commit(&next).unwrap();
        assert_eq!(rows(&root), finished, "{step:?}: a repeat adds nothing");
        assert_eq!(store.history(PROJECT, 10).unwrap().len(), 3, "{step:?}");
    }
}

#[test]
fn a_write_that_is_answered_as_failed_can_be_taken_back_at_every_step() {
    for step in [
        Step::Verify,
        Step::Intent,
        Step::Journal,
        Step::Install,
        Step::Replaced,
        Step::Visible,
    ] {
        let temp = sandbox();
        let root = root_of(temp.path());
        let (mut store, changes) = committed(&root, 2);
        let next = moved(&changes[1].after, "c3", 99.0);
        let (rows_before, file_before) = (rows(&root), file_of(&root, PROJECT));
        store.fail_at(Some(step));
        assert!(store.commit(&next).is_err(), "{step:?}");
        store.fail_at(None);
        // Taking it back is the same whether or not the new file got in place,
        // and doing it again is harmless.
        store.withdraw(PROJECT, Some("c3")).unwrap();
        store.withdraw(PROJECT, Some("c3")).unwrap();
        assert_eq!(rows(&root), rows_before, "{step:?}: the rows");
        assert_eq!(file_of(&root, PROJECT), file_before, "{step:?}: the file");
        drop(store);
        let mut store = Store::open(&root).unwrap();
        assert_eq!(rows(&root), rows_before, "{step:?}: after a restart");
        assert_eq!(store.load(PROJECT).unwrap(), changes[1].after, "{step:?}");
        store.commit(&next).unwrap();
        assert_eq!(rows(&root).len(), rows_before.len() + 1, "{step:?}");
    }
}

#[test]
fn a_project_whose_creation_was_answered_as_failed_is_taken_back_with_its_file() {
    for step in [Step::Replaced, Step::Visible] {
        let temp = sandbox();
        let root = root_of(temp.path());
        let mut store = Store::open(&root).unwrap();
        store.fail_at(Some(step));
        assert!(store.create(&samples::frame_lab()).is_err(), "{step:?}");
        store.fail_at(None);
        assert!(
            file_of(&root, PROJECT).is_some(),
            "{step:?}: the file landed"
        );
        store.withdraw(PROJECT, None).unwrap();
        assert!(rows(&root).is_empty(), "{step:?}");
        assert_eq!(file_of(&root, PROJECT), None, "{step:?}");
        store.create(&samples::frame_lab()).unwrap();
        assert_eq!(rows(&root).len(), 1, "{step:?}");
    }
}

#[test]
fn taking_a_write_back_never_touches_a_file_it_does_not_know() {
    let temp = sandbox();
    let root = root_of(temp.path());
    let (mut store, changes) = committed(&root, 2);
    let next = moved(&changes[1].after, "c3", 99.0);
    store.fail_at(Some(Step::Visible));
    assert!(store.commit(&next).is_err());
    store.fail_at(None);
    // Someone else wrote the file after the new one landed.
    let path = root.join("projects").join(format!("{PROJECT}.json"));
    fs::write(&path, b"{not ours").unwrap();
    let rows_before = rows(&root);
    assert!(store.withdraw(PROJECT, Some("c3")).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"{not ours");
    assert_eq!(rows(&root), rows_before, "the intent stays");
    // Nothing to take back for another change ID or another project.
    store.withdraw(PROJECT, Some("other")).unwrap();
    assert_eq!(rows(&root), rows_before);
}

#[test]
fn a_failure_of_the_database_leaves_nothing_either() {
    let temp = sandbox();
    let root = root_of(temp.path());
    let (mut store, changes) = committed(&root, 2);
    let next = moved(&changes[1].after, "c3", 99.0);
    let before = rows(&root);
    // The intent row is refused by the database itself.
    store
        .db()
        .execute_batch(
            "CREATE TEMP TRIGGER refuse BEFORE INSERT ON store_versions
             BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
        )
        .unwrap();
    assert!(store.commit(&next).is_err());
    store.db().execute_batch("DROP TRIGGER refuse").unwrap();
    assert_eq!(rows(&root), before);
    // A journal row that is damaged the moment it is written is taken back.
    store
        .db()
        .execute_batch(
            "CREATE TEMP TRIGGER spoil AFTER INSERT ON store_versions
             BEGIN UPDATE store_versions SET hash='broken' WHERE seq=NEW.seq; END;",
        )
        .unwrap();
    assert!(store.commit(&next).is_err());
    store.db().execute_batch("DROP TRIGGER spoil").unwrap();
    assert_eq!(rows(&root), before);
    store.commit(&next).unwrap();
}

// ------------------------------------------------------------------ damage to a row is damage

/// What each case does to the rows of a project of four revisions: the
/// head, the middle and the first row, in snapshot, details and position.
const DAMAGE: &[(&str, &str)] = &[
    (
        "the snapshot of the head row",
        "UPDATE store_versions SET snapshot=randomblob(300) WHERE seq=(SELECT max(seq) FROM store_versions)",
    ),
    (
        "the snapshot of a middle row",
        "UPDATE store_versions SET snapshot=randomblob(300) WHERE seq=(SELECT min(seq)+2 FROM store_versions)",
    ),
    (
        "the snapshot of the first row",
        "UPDATE store_versions SET snapshot=randomblob(300) WHERE parent IS NULL",
    ),
    (
        "the details of the head row",
        "UPDATE store_versions SET details=randomblob(40) WHERE seq=(SELECT max(seq) FROM store_versions)",
    ),
    (
        "the details of a middle row",
        "UPDATE store_versions SET details=randomblob(40) WHERE seq=(SELECT min(seq)+2 FROM store_versions)",
    ),
    (
        "the hash of the details of a middle row",
        "UPDATE store_versions SET details_hash='broken' WHERE seq=(SELECT min(seq)+1 FROM store_versions)",
    ),
    (
        "the change ID of a middle row",
        "UPDATE store_versions SET change_id='other' WHERE seq=(SELECT min(seq)+1 FROM store_versions)",
    ),
    (
        "the hash of a middle row",
        "UPDATE store_versions SET hash='broken' WHERE seq=(SELECT min(seq)+1 FROM store_versions)",
    ),
    (
        "the first row is missing",
        "DELETE FROM store_versions WHERE parent IS NULL",
    ),
    (
        "a middle row is missing",
        "DELETE FROM store_versions WHERE seq=(SELECT min(seq)+2 FROM store_versions)",
    ),
    (
        "the head row is missing",
        "DELETE FROM store_versions WHERE seq=(SELECT max(seq) FROM store_versions)",
    ),
];

#[test]
fn damage_to_any_row_makes_the_project_unreadable_and_unwritable() {
    for (what, statement) in DAMAGE {
        let temp = sandbox();
        let root = root_of(temp.path());
        let (store, changes) = committed(&root, 3);
        drop(store);
        ledger(&root).execute_batch(statement).unwrap();
        let damaged = rows(&root);
        let file = file_of(&root, PROJECT);
        let mut store = Store::open(&root).unwrap();
        let error = store.load(PROJECT).expect_err(what);
        assert!(
            store::is_damage(&error) || file.is_some(),
            "{what}: {error}"
        );
        assert!(
            store.commit(&moved(&changes[2].after, "c4", 7.0)).is_err(),
            "{what}"
        );
        assert_eq!(rows(&root), damaged, "{what}: the rows are as they were");
        assert_eq!(file_of(&root, PROJECT), file, "{what}: the file");
    }
}

#[test]
fn damage_by_another_connection_while_the_host_runs_is_found_by_the_next_write() {
    let temp = sandbox();
    let root = root_of(temp.path());
    let (mut store, changes) = committed(&root, 3);
    assert_eq!(store.load(PROJECT).unwrap(), changes[2].after);
    // Damage that arrives while the host runs is found by the next write,
    // which stops before it journals anything.
    ledger(&root)
        .execute_batch("UPDATE store_versions SET snapshot=randomblob(300) WHERE parent IS NULL")
        .unwrap();
    let damaged = rows(&root);
    assert_eq!(store.load(PROJECT).unwrap(), changes[2].after);
    let error = store
        .commit(&moved(&changes[2].after, "c4", 7.0))
        .expect_err("a write on a damaged ledger");
    assert!(store::is_damage(&error), "{error}");
    assert_eq!(rows(&root), damaged);
    // From then on nothing trusts it, until the host starts again and finds
    // the same damage.
    assert!(store.load(PROJECT).is_err());
    drop(store);
    assert!(Store::open(&root).unwrap().load(PROJECT).is_err());
}

/// A write reads the whole ledger again only when it has to: when another
/// connection has committed to the ledger since the last check. Otherwise the
/// cost of every write would grow with the length of the history.
#[test]
fn the_ledger_is_read_once_per_start_and_again_only_after_another_connection_wrote() {
    let temp = sandbox();
    let root = root_of(temp.path());
    let (store, changes) = committed(&root, 3);
    drop(store);
    let mut store = Store::open(&root).unwrap();
    assert_eq!(store.ledger_checks(), 0);
    let mut now = store.load(PROJECT).unwrap();
    assert_eq!(now, changes[2].after);
    assert_eq!(store.ledger_checks(), 1, "the first use reads every row");
    for i in 0..5 {
        let next = moved(&now, &format!("own-{i}"), 10.0 + f64::from(i));
        store.commit(&next).unwrap();
        now = next.after;
        assert_eq!(store.load(PROJECT).unwrap(), now);
    }
    assert_eq!(
        store.ledger_checks(),
        1,
        "five writes of this host on a ledger it has checked read it once"
    );
    // Another connection commits anything at all, here to a table of its own.
    ledger(&root)
        .execute_batch("CREATE TABLE IF NOT EXISTS elsewhere(id INTEGER PRIMARY KEY); INSERT INTO elsewhere DEFAULT VALUES;")
        .unwrap();
    let next = moved(&now, "after-another-writer", 20.0);
    store.commit(&next).unwrap();
    now = next.after;
    assert_eq!(
        store.ledger_checks(),
        2,
        "the write after another connection wrote reads every row again"
    );
    let next = moved(&now, "and-one-more", 21.0);
    store.commit(&next).unwrap();
    assert_eq!(store.ledger_checks(), 2);
    // What was written is what a new start reads, row for row.
    drop(store);
    let mut again = Store::open(&root).unwrap();
    assert_eq!(again.load(PROJECT).unwrap(), next.after);
    assert_eq!(again.history(PROJECT, 100).unwrap().len(), 10);
}

/// A write that was refused and one that was taken back leave the ledger as
/// trusted as it was: the next write neither skips a check it needs nor fails.
#[test]
fn a_refused_write_and_a_withdrawn_write_do_not_confuse_the_next_one() {
    let temp = sandbox();
    let root = root_of(temp.path());
    let (mut store, changes) = committed(&root, 2);
    let now = changes[1].after.clone();
    // Refused at the check itself: nothing is journaled.
    let before = rows(&root);
    store.fail_at(Some(Step::Verify));
    assert!(store.commit(&moved(&now, "refused", 30.0)).is_err());
    store.fail_at(None);
    assert_eq!(rows(&root), before);
    let first = moved(&now, "kept", 31.0);
    store.commit(&first).unwrap();
    // Taken back after it was journaled and installed.
    let second = moved(&first.after, "taken-back", 32.0);
    store.fail_at(Some(Step::Visible));
    assert!(store.commit(&second).is_err());
    store.fail_at(None);
    store.withdraw(PROJECT, Some("taken-back")).unwrap();
    assert_eq!(store.load(PROJECT).unwrap(), first.after);
    let third = moved(&first.after, "after-all", 33.0);
    store.commit(&third).unwrap();
    assert_eq!(store.load(PROJECT).unwrap(), third.after);
    drop(store);
    let mut again = Store::open(&root).unwrap();
    assert_eq!(again.load(PROJECT).unwrap(), third.after);
    // Damage by another connection is still found by the write after it.
    ledger(&root)
        .execute_batch("UPDATE store_versions SET snapshot=randomblob(300) WHERE parent IS NULL")
        .unwrap();
    let damaged = rows(&root);
    let error = again
        .commit(&moved(&third.after, "on-damage", 34.0))
        .expect_err("a write on a damaged ledger");
    assert!(store::is_damage(&error), "{error}");
    assert_eq!(rows(&root), damaged);
}

// ------------------------------------------------------------------ the same through the API

fn api_with_history(root: &Path) -> (Api, String) {
    let mut api = Api::open(root).unwrap();
    let project = api
        .create(lemonade_host::api::CreateParams {
            template: "frame-lab".into(),
            name: String::new(),
            goal: String::new(),
        })
        .unwrap()
        .blueprint
        .id;
    for i in 0..2 {
        let edit = EditParams {
            project: project.clone(),
            base: 1 + i,
            change: format!("move-{i}"),
            edit: Edit::Move {
                positions: vec![Position {
                    id: "pair".into(),
                    x: i as f64,
                    y: 1.0,
                }],
            },
            instruction: false,
            focus: None,
        };
        api.edit(edit).unwrap();
    }
    (api, project)
}

fn move_params(project: &str, base: u64, change: &str) -> EditParams {
    EditParams {
        project: project.into(),
        base,
        change: change.into(),
        edit: Edit::Move {
            positions: vec![Position {
                id: "pair".into(),
                x: 40.0,
                y: 1.0,
            }],
        },
        instruction: false,
        focus: None,
    }
}

#[test]
fn a_refused_edit_on_a_damaged_head_row_answers_damaged_and_writes_nothing() {
    let temp = sandbox();
    let root = temp.path().join("host");
    let (api, project) = api_with_history(&root);
    drop(api);
    let store_dir = root.join(lemonade_host::api::STORE_DIR);
    ledger(&store_dir)
        .execute(
            "UPDATE store_versions SET snapshot=randomblob(300)
             WHERE seq=(SELECT max(seq) FROM store_versions WHERE project=?1)",
            [&project],
        )
        .unwrap();
    let damaged = rows(&store_dir);
    let file = file_of(&store_dir, &project);
    let mut api = Api::open(&root).unwrap();
    let error = api
        .edit(move_params(&project, 3, "after-damage"))
        .expect_err("damaged");
    assert_eq!(error.kind, ErrorKind::Damaged, "{error}");
    assert_eq!(rows(&store_dir), damaged);
    assert_eq!(file_of(&store_dir, &project), file);
}

#[test]
fn every_call_on_a_project_with_a_damaged_row_answers_damaged() {
    for (what, statement) in DAMAGE {
        let temp = sandbox();
        let root = temp.path().join("host");
        let (api, project) = api_with_history(&root);
        drop(api);
        let store_dir = root.join(lemonade_host::api::STORE_DIR);
        // The statements name the first project in the ledger.
        ledger(&store_dir).execute_batch(statement).unwrap();
        let damaged = rows(&store_dir);
        let mut api = Api::open(&root).unwrap();
        let listed = api.list().unwrap().projects;
        let entry = listed.iter().find(|p| p.id == project).unwrap();
        assert!(entry.problem.is_some(), "{what}: listed with a problem");
        let open = || OpenParams {
            project: project.clone(),
            focus: None,
        };
        let kinds = [
            api.open_project(open()).map(drop).map_err(|e| e.kind),
            api.history(HistoryParams {
                project: project.clone(),
                limit: 5,
                before: None,
            })
            .map(drop)
            .map_err(|e| e.kind),
            api.change(ChangeParams {
                project: project.clone(),
                id: "move-0".into(),
            })
            .map(drop)
            .map_err(|e| e.kind),
            api.edit(move_params(&project, 3, "after-damage"))
                .map(drop)
                .map_err(|e| e.kind),
            api.revert(RevertParams {
                project: project.clone(),
                base: 3,
                change: "undo".into(),
                target: "move-1".into(),
                focus: None,
            })
            .map(drop)
            .map_err(|e| e.kind),
            api.guard(&project).map_err(|e| e.kind),
        ];
        for kind in kinds {
            assert_eq!(kind, Err(ErrorKind::Damaged), "{what}");
        }
        assert_eq!(rows(&store_dir), damaged, "{what}: the rows");
    }
}

#[test]
#[ignore = "a measurement, run with --ignored --nocapture"]
fn what_the_check_of_a_thousand_revisions_costs() {
    let temp = sandbox();
    let b = long_project(temp.path(), 1000);
    println!("a row: {} bytes", serde_json::to_vec(&b).unwrap().len());
    let mut store = Store::open(temp.path()).unwrap();
    let t = Instant::now();
    store.verify(&b.id).unwrap();
    println!("the check of every row: {:?}", t.elapsed());
    let mut store = Store::open(temp.path()).unwrap();
    let t = Instant::now();
    let now = store.load(&b.id).unwrap();
    println!("the first load after a start: {:?}", t.elapsed());
    let t = Instant::now();
    store.load(&b.id).unwrap();
    println!("a later load: {:?}", t.elapsed());
    let next = moved(&now, "one-more", 3.0);
    let t = Instant::now();
    store.commit(&next).unwrap();
    println!(
        "a commit on a ledger this host has checked: {:?}",
        t.elapsed()
    );
    ledger(temp.path())
        .execute_batch("CREATE TABLE elsewhere(id INTEGER PRIMARY KEY)")
        .unwrap();
    let again = moved(&next.after, "and-another", 4.0);
    let t = Instant::now();
    store.commit(&again).unwrap();
    println!(
        "a commit after another connection wrote, with the check before it: {:?}",
        t.elapsed()
    );
    assert_eq!(store.ledger_checks(), 2);
}
