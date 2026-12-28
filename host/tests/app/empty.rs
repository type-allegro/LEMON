//! `app.empty` and `app.storage` (sections 9 and 14.4).
use crate::support::{Rig, running};
use lemonade_host::{
    api::ErrorKind,
    app::{
        callfile::{self, CallFile},
        storage,
    },
};
use rusqlite::{Connection, TransactionBehavior, types::Value as Cell};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
    sync::mpsc,
    thread,
    time::Duration,
};

/// The records other rows name, with the column that does.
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
/// The tables whose rows are about no project.
const HOST: [&str; 3] = ["meta", "app_settings", "spool_files"];
/// The sources of the other databases of the host: the store of protocol 1 and its runs, and the index
/// of the files, which `app.empty` empties on its own.
const ELSEWHERE: [&str; 4] = ["store.rs", "api.rs", "runtime", "flow"];

/// The statements of `host/src` that create a table. Some tables are made at their first use, and the
/// walk below has to see them too.
fn statements(folder: &Path, found: &mut BTreeMap<String, String>) {
    for entry in fs::read_dir(folder).unwrap().flatten() {
        let path = entry.path();
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        if ELSEWHERE.iter().any(|name| path == source.join(name)) {
            continue;
        }
        if path.is_dir() {
            statements(&path, found);
        } else if path.extension().is_some_and(|ending| ending == "rs") {
            let source = fs::read_to_string(&path).unwrap();
            const START: &str = "CREATE TABLE IF NOT EXISTS ";
            for (at, _) in source.match_indices(START) {
                let statement = &source[at..];
                let Some(end) = statement.find(';') else {
                    continue;
                };
                let name = statement[START.len()..]
                    .split(['(', ' ', '\n'])
                    .next()
                    .unwrap();
                found.insert(name.to_owned(), statement[..end].to_owned());
            }
        }
    }
}

fn tables(db: &Connection) -> Vec<String> {
    let mut stmt = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite%'")
        .unwrap();
    let names = stmt.query_map([], |row| row.get(0)).unwrap();
    names.map(Result::unwrap).collect()
}

/// Puts a row of the project `mark` into every table: each column that names a record names one of
/// this project, every other text carries the mark.
fn fill(db: &Connection, mark: &str, number: i64) {
    let id_of = |table: &str, number_type: bool| {
        if number_type {
            Cell::Integer(number)
        } else {
            Cell::Text(format!("{mark}-{table}"))
        }
    };
    for table in tables(db) {
        if HOST.contains(&table.as_str()) {
            continue;
        }
        let mut stmt = db
            .prepare(&format!(
                "SELECT name, type FROM pragma_table_info('{table}')"
            ))
            .unwrap();
        let columns: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let values: Vec<Cell> = columns
            .iter()
            .map(|(name, kind)| {
                let is_number = kind == "INTEGER" || kind == "REAL";
                let record = RECORDS.iter().find(|(column, _)| column == name);
                match (table.as_str(), name.as_str()) {
                    (_, "workspace") | ("workspaces", "id") => Cell::Text(mark.to_owned()),
                    ("commands", "result") => {
                        Cell::Text(json!({ "request": { "workspace": mark } }).to_string())
                    }
                    ("decision_changes", "result") => {
                        Cell::Text(json!({ "id": number }).to_string())
                    }
                    ("versions" | "blobs", "hash") => Cell::Text(format!("{mark}-hash")),
                    (_, "id") => id_of(&table, is_number),
                    _ if record.is_some() => id_of(record.unwrap().1, is_number),
                    _ if is_number => Cell::Integer(number),
                    _ if kind == "BLOB" => Cell::Blob(format!("{mark} text").into_bytes()),
                    _ => Cell::Text(format!("{mark}-{table}-{name}")),
                }
            })
            .collect();
        let places = vec!["?"; values.len()].join(",");
        db.execute(
            &format!("INSERT INTO \"{table}\" VALUES ({places})"),
            rusqlite::params_from_iter(values),
        )
        .unwrap_or_else(|error| panic!("{table}: {error}"));
    }
}

/// Every row of every table as text.
fn dump(db: &Connection) -> BTreeMap<String, BTreeSet<String>> {
    tables(db)
        .into_iter()
        .map(|table| {
            let mut stmt = db.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
            let width = stmt.column_count();
            let rows = stmt
                .query_map([], |row| {
                    let cells: Vec<Cell> = (0..width).map(|at| row.get(at).unwrap()).collect();
                    Ok(format!("{cells:?}"))
                })
                .unwrap()
                .map(Result::unwrap)
                .collect();
            (table, rows)
        })
        .collect()
}

#[test]
fn every_row_of_the_project_goes_and_every_row_of_another_one_stays() {
    let rig = Rig::new();
    let mut made = BTreeMap::new();
    statements(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut made,
    );
    let over = "UPDATE sessions SET control=NULL, process=NULL;
                UPDATE coderuns SET state='approved';";
    rig.sql(|db| {
        let there = tables(db);
        for (name, statement) in &made {
            if !there.contains(name) {
                db.execute_batch(statement)
                    .unwrap_or_else(|error| panic!("{name}: {error}"));
            }
        }
        fill(db, "kept-project", 700);
        // A text both have a version of, and an answer that names only a session.
        db.execute_batch(
            "INSERT INTO blobs VALUES ('shared', x'00');
             INSERT INTO versions(workspace, tree, path, seq, hash) VALUES
               ('kept-project', '', 'same.txt', 1, 'shared');
             INSERT INTO commands VALUES ('k', 'm', 'd', '{\"session\":700}', 1);",
        )?;
        // The engine read all of it: it draws no conclusion from these rows any more.
        db.execute_batch(
            "INSERT OR REPLACE INTO meta(key, value) VALUES
               ('seq', 1000), ('risk_mark', 1000), ('steps_mark', 1000);",
        )?;
        db.execute_batch(over)
    });
    let kept = rig.sql(|db| Ok(dump(db)));
    rig.sql(|db| {
        fill(db, "gone-project", 900);
        db.execute_batch(
            "INSERT INTO versions(workspace, tree, path, seq, hash) VALUES
               ('gone-project', '', 'same.txt', 1, 'shared');
             INSERT INTO commands VALUES ('g', 'm', 'd', '{\"session\":900}', 1);",
        )?;
        db.execute_batch(over)
    });
    assert!(kept.len() > 40, "{} tables", kept.len());
    rig.ok(
        "app.empty",
        json!({ "project": "gone-project", "change": "empty" }),
    );
    let left = rig.sql(|db| Ok(dump(db)));
    for (table, rows) in left {
        if HOST.contains(&table.as_str()) {
            continue;
        }
        let rows: BTreeSet<_> = rows
            .into_iter()
            .filter(|row| table != "commands" || !row.contains("app.empty"))
            .collect();
        assert_eq!(rows, kept[&table], "{table}");
    }
}

#[test]
fn an_emptied_project_leaves_the_list_and_a_call_begins_with_nothing() {
    let rig = Rig::new();
    let (repo, other) = (rig.repo("shop"), rig.repo("other"));
    let file = CallFile {
        process: Some(running()),
        ..rig.file("claude-code", "c-1", &repo)
    };
    let project = rig.call(&file)["project"]["id"].clone();
    let secret = "a word nobody else writes";
    rig.hook(&file, "UserPromptSubmit", json!({ "prompt": secret }));
    let stays = rig.file("codex", "c-2", &other);
    rig.call(&stays);
    rig.hook(&stays, "UserPromptSubmit", json!({ "prompt": "Stay" }));
    // A call that no host took in yet does not bring it back.
    callfile::write(&rig.root, &rig.file("codex", "unheard", &repo)).unwrap();

    let empty = json!({ "project": project, "change": rig.change() });
    let answer = rig.ok("app.empty", empty.clone());
    assert_eq!(answer["projects"].as_array().unwrap().len(), 1);
    assert_eq!(rig.ok("app.empty", empty), answer, "asked again");
    rig.look();
    let names: Vec<_> = rig.projects().iter().map(|p| p["name"].clone()).collect();
    assert_eq!(names, ["other"]);
    assert_eq!(rig.listed("c-2")["title"], "Stay");
    assert!(!callfile::is_called(&rig.root, "claude-code", "c-1"));
    assert!(!callfile::is_called(&rig.root, "codex", "unheard"));
    assert!(callfile::is_called(&rig.root, "codex", "c-2"));
    for name in ["journal.sqlite", "journal.sqlite-wal"] {
        let bytes = fs::read(rig.root.join(name)).unwrap_or_default();
        let found = bytes
            .windows(secret.len())
            .any(|part| part == secret.as_bytes());
        assert!(!found, "{name} holds the text still");
    }

    let anew = rig.call(&file);
    assert_eq!(anew["project"]["name"], "shop");
    assert_eq!(rig.listed("c-1")["title"], "Claude Code");
    let again = json!({ "project": "0000000000000000", "change": rig.change() });
    let refused = rig.refused("app.empty", again);
    assert_eq!(refused.kind, ErrorKind::NotFound);
    assert_eq!(refused.coded.unwrap().code, "app.refused.unknownProject");
}

#[test]
fn the_logs_go_with_the_last_project() {
    let rig = Rig::new();
    let logs = rig.root.join("logs");
    let files = ["host.log", "host.old.log", "window.log", "window.old.log"];
    let project = |conversation: &str, name: &str| {
        let file = rig.file("codex", conversation, &rig.repo(name));
        rig.call(&file)["project"]["id"].clone()
    };
    let (one, two) = (project("c-1", "shop"), project("c-2", "other"));
    fs::create_dir_all(&logs).unwrap();
    for name in files {
        fs::write(logs.join(name), "2027-01-15T08:00:00Z shop/a.ts\n").unwrap();
    }
    let empty = |project: &Value| {
        let params = json!({ "project": project, "change": rig.change() });
        rig.ok("app.empty", params);
        files.map(|name| logs.join(name).exists())
    };
    assert_eq!(empty(&one), [true; 4], "the other project is there still");
    assert_eq!(empty(&two), [false; 4]);
}

#[test]
fn a_project_with_work_of_the_app_is_not_emptied() {
    let rig = Rig::new();
    let file = rig.file("claude-code", "c-1", &rig.repo("shop"));
    let project = rig.call(&file)["project"]["id"].clone();
    let other = rig.call(&rig.file("codex", "c-2", &rig.repo("other")))["project"]["id"].clone();
    let try_it = |project: &Value| {
        rig.rpc(
            "app.empty",
            json!({ "project": project, "change": rig.change() }),
        )
    };
    let set = |process: Value| {
        rig.sql(|db| {
            db.execute(
                "UPDATE sessions SET control='driven', process=?1 WHERE agent_session='c-1'",
                [process.to_string()],
            )
        })
    };
    set(json!({ "state": "idle" }));
    let refused = try_it(&project).unwrap_err();
    assert_eq!(refused.kind, ErrorKind::Conflict);
    assert_eq!(refused.coded.unwrap().code, "app.refused.workRuns");
    assert_eq!(rig.calls().len(), 2, "nothing was deleted");
    assert!(callfile::is_called(&rig.root, "claude-code", "c-1"));
    try_it(&other).unwrap();
    set(json!({ "state": "ended" }));
    let run = |state: &str| {
        rig.sql(|db| {
            db.execute(
                "INSERT OR REPLACE INTO coderuns(id, number, workspace, title, task, task_sha256,
                   base, state, stage, hold, interrupted, merge, created_at, updated_at, last_event,
                   seq) VALUES ('r', 1, ?1, 't', 't', 'x', '{}', ?2, 'work', 0, 0, '{}', 1, 1, 1, 1)",
                [project.as_str().unwrap(), state],
            )
        })
    };
    for state in ["running", "verified", "interrupted"] {
        run(state);
        assert!(try_it(&project).is_err(), "{state}");
    }
    run("rejected");
    try_it(&project).unwrap();
}

#[test]
fn storage_counts_the_records_and_not_the_programs() {
    let rig = Rig::new();
    let (repo, other) = (rig.repo("shop"), rig.repo("other"));
    let file = rig.file("claude-code", "c-1", &repo);
    let project = rig.call(&file)["project"]["id"].clone();
    let small = rig.call(&rig.file("codex", "c-2", &other))["project"]["id"].clone();
    rig.hook(
        &file,
        "UserPromptSubmit",
        json!({ "prompt": "x".repeat(15_000) }),
    );
    let storage = rig.ok("app.storage", json!({}));
    let of = |id: &Value| {
        let projects = storage["projects"].as_array().unwrap();
        projects.iter().find(|p| p["id"] == *id).unwrap()["bytes"]
            .as_u64()
            .unwrap()
    };
    assert!((15_000..200_000).contains(&of(&project)), "{storage}");
    assert!(of(&small) > 0 && of(&small) < 5_000, "{storage}");
    let bytes = storage["bytes"].as_u64().unwrap();
    assert!(bytes >= fs::metadata(rig.root.join("journal.sqlite")).unwrap().len());
    fs::create_dir_all(rig.root.join("bin")).unwrap();
    fs::write(rig.root.join("bin/lemonade-host"), "x".repeat(1_000_000)).unwrap();
    assert_eq!(rig.ok("app.storage", json!({}))["bytes"], bytes);
}

/// The rows go in one commit, and what follows it is done again until it was done once.
#[test]
fn an_emptying_that_was_cut_off_is_finished_when_it_is_asked_again() {
    let mut rig = Rig::new();
    let file = rig.file("claude-code", "c-1", &rig.repo("shop"));
    let project = rig.call(&file)["project"]["id"].clone();
    let empty = json!({ "project": project, "change": "empty" });
    let answer = rig.ok("app.empty", empty.clone());
    // As a host leaves it that is killed right after the commit.
    let cut = "UPDATE commands SET result='null' WHERE change='empty'";
    rig.sql(|db| db.execute(cut, []));
    rig.restart();
    let again = rig.ok("app.empty", empty);
    assert_eq!(again["projects"], answer["projects"]);
    assert!(again["bytes"].is_u64());
    assert_eq!(
        rig.number("SELECT count(*) FROM commands WHERE result='null'"),
        0
    );
}

/// The index of the files is a database of its own, and LEMON can be reading another project into it.
#[test]
fn a_project_is_emptied_while_the_index_of_another_one_is_written() {
    let rig = Rig::new();
    let one = rig.call(&rig.file("codex", "c-1", &rig.repo("shop")))["project"]["id"].clone();
    rig.call(&rig.file("codex", "c-2", &rig.repo("other")));
    let path = rig.root.join("flow.sqlite");
    let mut writer = Connection::open(&path).unwrap();
    writer
        .execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE read_files(workspace TEXT);")
        .unwrap();
    let row = "INSERT INTO read_files VALUES(?1)";
    writer.execute(row, [one.as_str()]).unwrap();
    let (begun, begins) = mpsc::channel();
    let writes = thread::spawn(move || {
        let row_of = |db: &Connection| db.execute(row, ["other"]).unwrap();
        let writes = writer
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        row_of(&writes);
        begun.send(()).unwrap();
        thread::sleep(Duration::from_millis(600));
        writes.commit().unwrap();
    });
    begins.recv().unwrap();
    let params = json!({ "project": one, "change": rig.change() });
    let answer = rig.ok("app.empty", params);
    assert_eq!(answer["projects"].as_array().unwrap().len(), 1);
    writes.join().unwrap();
    let index = Connection::open(&path).unwrap();
    let mut left = index.prepare("SELECT workspace FROM read_files").unwrap();
    let left: Vec<String> = left
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(left, ["other"]);
}

#[test]
fn storage_is_counted_while_another_caller_holds_the_journal() {
    let rig = Rig::new();
    rig.call(&rig.file("codex", "c-1", &rig.folder("work")));
    let counted = rig.journal.with(|_| storage::storage(&rig.root)).unwrap();
    assert_eq!(counted.projects.len(), 1);
}
