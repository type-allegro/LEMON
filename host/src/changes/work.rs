//! What Changes costs, counted in the steps SQLite takes for it and not in time: a list costs by
//! the files it answers, and a question about a few files does not build the others
//! (docs/extension.md section 13.1, check RV27).
use super::{
    Filters,
    data::{self, Asked, Scope},
};
use crate::{domain::digest, journal::Journal};
use rusqlite::{Connection, ffi, params};
use serde_json::json;
use std::{
    collections::BTreeSet,
    ffi::{c_int, c_void},
};

/// The workspace of a `project`.
pub const WS: &str = "ws";
pub const T0: i64 = 1_800_000_000_000;

/// The steps SQLite's machine takes in `body`.
pub fn steps<R>(c: &Connection, body: impl FnOnce() -> R) -> (R, i64) {
    unsafe extern "C" fn tick(count: *mut c_void) -> c_int {
        // SAFETY: the pointer is the counter below, which outlives the handler.
        unsafe { *count.cast::<i64>() += 1 };
        0
    }
    let mut count = 0i64;
    let counter = (&raw mut count).cast::<c_void>();
    // SAFETY: the connection is open, and the handler is taken away before the counter goes.
    unsafe { ffi::sqlite3_progress_handler(c.handle(), 1, Some(tick), counter) };
    let out = body();
    // SAFETY: as above.
    unsafe { ffi::sqlite3_progress_handler(c.handle(), 0, None, std::ptr::null_mut()) };
    (out, count)
}

/// A journal in which one session changed `files` files, `src/d<n>/f<n>.ts` with ten to a folder,
/// each once, and somebody else as many `out/o<n>.ts` that no event names.
pub fn project(files: i64) -> (tempfile::TempDir, Journal) {
    let dir = tempfile::tempdir().unwrap();
    let journal = Journal::open(dir.path()).unwrap();
    let c = journal.db();
    let root = dir.path().join("w");
    std::fs::create_dir(&root).unwrap();
    c.execute_batch("BEGIN").unwrap();
    c.execute(
        "INSERT INTO workspaces(id, root, name, seq) VALUES (?1, ?2, 'w', 1)",
        params![WS, root.to_string_lossy()],
    )
    .unwrap();
    c.execute(
        "INSERT INTO sessions(id, workspace, actor, tool, number, title, title_set, tree, state,
           started, updated, prompts, edits, commands, failures, checks, last_edit, origin, day, seq)
         VALUES (1, ?1, 'codex', 'codex', 1, 't', 0, '', 'idle', ?2, ?2, 1, 0, 0, 0, '[]', 0, 'hook',
           0, 1)",
        params![WS, T0],
    )
    .unwrap();
    c.execute(
        "INSERT INTO episodes(id, number, workspace, session, actor, title, state, started, edits,
           commands, failures, checks, last_edit, seq)
         VALUES (1, 1, ?1, 1, 'codex', 't', 'done', ?2, 0, 0, 0, '[]', 0, 1)",
        params![WS, T0],
    )
    .unwrap();
    for n in 0..files {
        let seq = 10 + n * 4;
        edited(c, "", &format!("src/d{}/f{n}.ts", n / 10), seq);
        outside(c, "", &format!("out/o{n}.ts"), seq + 2);
    }
    c.execute_batch("COMMIT").unwrap();
    (dir, journal)
}

fn version(c: &Connection, at: (&str, &str), text: &str, seq: i64, origin: &str) -> i64 {
    let hash = digest(text.as_bytes());
    c.execute(
        "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
        params![hash, text.as_bytes()],
    )
    .unwrap();
    c.execute(
        "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin, missing)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)",
        params![
            WS,
            at.0,
            at.1,
            seq,
            (origin == "event").then_some(seq),
            hash,
            origin
        ],
    )
    .unwrap();
    c.last_insert_rowid()
}

/// The session's edit of a file, whose event is `seq + 1`.
fn edited(c: &Connection, tree: &str, path: &str, seq: i64) {
    version(c, (tree, path), "one\n", seq, "baseline");
    let version = version(c, (tree, path), &format!("{seq}\n"), seq + 1, "event");
    let detail = json!({ "kind": "edit", "path": path, "added": 1, "removed": 1,
        "version": version });
    c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           files, detail)
         VALUES (?1, ?1, ?2, 1, 1, ?3, 'codex', 'edit', 'Edited', ?4, ?5)",
        params![
            seq + 1,
            WS,
            T0 + seq,
            json!([path]).to_string(),
            detail.to_string()
        ],
    )
    .unwrap();
}

/// A change of a file that no event names.
fn outside(c: &Connection, tree: &str, path: &str, seq: i64) {
    version(c, (tree, path), "one\n", seq, "baseline");
    version(c, (tree, path), &format!("{seq}\n"), seq + 1, "outside");
}

const SINCE: Scope = Scope::Since {
    since: T0,
    until: None,
};

fn list(journal: &Journal, scope: &Scope) -> (usize, i64) {
    let (list, steps) = steps(journal.db(), || {
        journal
            .change_list(WS, scope, &Filters::default(), T0)
            .unwrap()
    });
    (list.files.len(), steps)
}

#[test]
fn rv27_a_list_of_twice_the_files_costs_twice_as_much() {
    let (_a, once) = project(150);
    let (_b, twice) = project(300);
    for scope in [
        Scope::Episode(1),
        Scope::Session(1),
        SINCE,
        Scope::Node("d:src".to_owned()),
    ] {
        let ((few, small), (many, large)) = (list(&once, &scope), list(&twice, &scope));
        // What changed after the last event of a session is not in its list: one file here.
        assert!(many.abs_diff(few * 2) <= 1, "{scope:?}: {few}, then {many}");
        assert!(
            large < small * 5 / 2,
            "{scope:?}: {small} steps, then {large}"
        );
    }
}

/// A file nobody asked for is passed over: SQLite looks at its rows, which is a small part of what a
/// built file takes.
#[test]
fn rv27_the_detail_and_a_list_of_paths_do_not_build_the_other_files() {
    const FEW: i64 = 30;
    const MANY: i64 = 300;
    let path = "src/d1/f11.ts";
    let of = |files: i64| {
        let (_dir, journal) = project(files);
        let (whole, all) = list(&journal, &SINCE);
        assert_eq!(whole as i64, files * 2);
        let (found, detail) = steps(journal.db(), || {
            journal
                .change_file(WS, &SINCE, &Filters::default(), path)
                .unwrap()
        });
        assert_eq!(found.file.path, path);
        let (one, paths) = list(&journal, &Scope::Paths(vec![path.to_owned()]));
        assert_eq!(one, 1);
        (all, detail, paths)
    };
    let (few, many) = (of(FEW), of(MANY));
    let each = |few: i64, many: i64| (many - few) / (MANY - FEW);
    let built = each(few.0, many.0);
    let (detail, paths) = (each(few.1, many.1), each(few.2, many.2));
    println!("a file more: built {built}, detail {detail}, paths {paths} steps");
    assert!(detail * 4 < built, "the detail: {detail} of {built} steps");
    assert!(
        paths * 4 < built,
        "a list of paths: {paths} of {built} steps"
    );
}

/// Asking for some files answers what the whole list says of them, whatever their names and trees.
#[test]
fn rv27_the_files_asked_for_are_those_of_the_whole_list() {
    let (_dir, journal) = project(20);
    let c = journal.db();
    let names = [
        ("", "f1.ts"),
        ("", "src/d1/f1.ts"),
        ("", "a \"b\"/\u{d55c}\u{ae00} \\ %_'.ts"),
        ("wt", "f1.ts"),
        ("wt", "src/d0/f1.ts"),
        ("src/wt", "x/f1.ts"),
    ];
    for (n, (tree, path)) in (0..).zip(names) {
        edited(c, tree, path, 1000 + n * 10);
        outside(c, tree, &format!("{path}.txt"), 1004 + n * 10);
    }
    let said = |f: &super::ChangeFile| serde_json::to_value(f).unwrap();
    let whole = journal
        .change_list(WS, &SINCE, &Filters::default(), T0)
        .unwrap()
        .files;
    assert_eq!(whole.len(), 40 + 2 * names.len());
    // More names than a query looks for are found by what they have in common, or by reading all.
    let all: BTreeSet<&str> = (whole.iter().filter(|f| f.tree.is_empty()))
        .map(|f| f.path.as_str())
        .collect();
    let many: Vec<String> = (0..60).map(|n| format!("src/d1/f{n}.ts")).collect();
    let many: BTreeSet<&str> = many.iter().map(String::as_str).collect();
    let mut asked: Vec<(&str, BTreeSet<&str>)> =
        vec![("", all), ("", many), ("wt", BTreeSet::new())];
    asked.extend(
        whole
            .iter()
            .map(|f| (f.tree.as_str(), BTreeSet::from([f.path.as_str()]))),
    );
    for (tree, paths) in &asked {
        let found = journal
            .changed_files(WS, &SINCE, Asked::In { tree, paths })
            .unwrap();
        let of: Vec<_> = (whole.iter())
            .filter(|f| f.tree == *tree && paths.contains(f.path.as_str()))
            .map(said)
            .collect();
        assert_eq!(
            found.iter().map(said).collect::<Vec<_>>(),
            of,
            "{tree}: {paths:?}"
        );
    }
    for file in &whole {
        let full = data::joined(&file.tree, &file.path);
        let detail = journal
            .change_file(WS, &SINCE, &Filters::default(), &full)
            .unwrap();
        // Only the detail has the lines of each edit.
        let mut detail = said(&detail.file);
        for edit in detail["edits"].as_array_mut().unwrap() {
            edit.as_object_mut().unwrap().remove("diff");
        }
        assert_eq!(detail, said(file), "{full}");
    }
    // A folder that has a tree in it, one that is a tree, and one of neither kind.
    for (folder, count) in [("src", 22), ("wt", 2), ("src/d1", 11), ("src/wt", 1)] {
        let (files, _) = list(&journal, &Scope::Node(format!("d:{folder}")));
        assert_eq!(files, count, "{folder}");
    }
}
