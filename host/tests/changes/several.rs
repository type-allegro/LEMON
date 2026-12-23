//! Work of several sessions at once, for the tests of the wide scopes in Changes and in Revert
//! (docs/extension.md section 13.5, checks RV22 and RV23).
#![allow(dead_code)]
use super::support::*;
use serde_json::{Value, json};
use std::fs;

pub const FILES: [&str; 5] = [
    "src/a.txt",
    "src/b.txt",
    "src/c.txt",
    "src/d.txt",
    "src/e.txt",
];
pub const BEFORE: &str = "one\ntwo\nthree\nfour\nfive\n";
pub const FIRST: &str = "ONE\ntwo\nthree\nfour\nfive\n";
pub const BOTH: &str = "ONE\ntwo\nthree\nfour\nFIVE\n";
pub const WT: &str = "../wt";

/// The three scopes that show the work of several sessions.
pub fn scopes() -> [Value; 3] {
    [
        json!({ "since": T0 }),
        json!({ "paths": FILES }),
        json!({ "node": "m:src" }),
    ]
}

/// Five files changed in three episodes of two sessions, `src/a.txt` in the first and the last.
pub fn five() -> World {
    let w = World::new();
    for file in FILES {
        w.put(file, BEFORE);
    }
    w.prompt("s1", "The first");
    w.agent_edit("s1", FILES[0], Some(BEFORE), FIRST);
    w.agent_edit("s1", FILES[1], Some(BEFORE), FIRST);
    w.stop("s1");
    w.prompt("s2", "The second");
    w.agent_edit("s2", FILES[2], Some(BEFORE), FIRST);
    w.agent_edit("s2", FILES[3], Some(BEFORE), FIRST);
    w.stop("s2");
    w.prompt("s1", "The third");
    w.agent_edit("s1", FILES[0], Some(FIRST), BOTH);
    w.agent_edit("s1", FILES[4], Some(BEFORE), FIRST);
    w.stop("s1");
    w
}

/// Two lines of `src/a.txt`: Claude Code changed the first, then Codex the last.
pub fn two_authors() -> World {
    let w = World::new();
    w.put(FILES[0], BEFORE);
    w.prompt("s1", "The first line");
    w.agent_edit("s1", FILES[0], Some(BEFORE), FIRST);
    w.stop("s1");
    w.prompt("s2", "The last line");
    w.agent_edit("s2", FILES[0], Some(FIRST), BOTH);
    w.stop("s2");
    let codex = w.session_id("s2");
    w.shared
        .with(|j| {
            for sql in [
                "UPDATE sessions SET actor='codex', tool='codex' WHERE id=?1",
                "UPDATE events SET actor='codex' WHERE session=?1",
            ] {
                j.db_for_tests().execute(sql, [codex]).unwrap();
            }
            Ok(())
        })
        .unwrap();
    w
}

/// Three sessions at work: two in the main folder and one in a worktree of the repository.
pub fn three_running() -> (World, [i64; 3]) {
    let w = World::new();
    let wt = w.worktree("wt");
    w.put("a.txt", BEFORE);
    w.put("b.txt", BEFORE);
    fs::write(wt.join("c.txt"), BEFORE).unwrap();
    w.prompt("s1", "The first task");
    w.agent_edit("s1", "a.txt", Some(BEFORE), FIRST);
    w.prompt("s2", "The second task");
    w.agent_edit("s2", "b.txt", Some(BEFORE), FIRST);
    w.prompt("s3", "The third task");
    w.tree_edit("s3", WT, "c.txt", Some(BEFORE), Some(FIRST));
    let sessions = ["s1", "s2", "s3"].map(|s| w.session_id(s));
    // The third works in the worktree, as its files do.
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute("UPDATE sessions SET tree=?1 WHERE id=?2", (WT, sessions[2]))
                .unwrap();
            Ok(())
        })
        .unwrap();
    (w, sessions)
}

/// The target of these files, each `(tree, path)`, in everything since the start.
pub fn files(named: &[(&str, &str)]) -> Value {
    let files: Vec<Value> = named
        .iter()
        .map(|(tree, path)| json!({ "path": path, "tree": tree }))
        .collect();
    json!({ "kind": "files", "scope": { "since": T0 }, "files": files })
}

/// No hook of LEMON runs in the session, so nothing LEMON has can pause it (section 4.13).
pub fn out_of_reach(w: &World, session: i64) {
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute("UPDATE sessions SET hooks_missing=1 WHERE id=?1", [session])
                .unwrap();
            Ok(())
        })
        .unwrap();
}
