//! The detail of a file (docs/extension.md section 13.1, `changes.file`): each edit with its own
//! diff, the checks that passed after its last edit, and the same path in two checkouts.
use super::support::*;
use serde_json::{Value, json};
use std::fs;

fn detail(w: &World, scope: Value, path: &str) -> Value {
    w.call(
        "changes.file",
        json!({ "workspace": w.ws, "scope": scope, "path": path }),
    )
    .unwrap()
}

/// `-2 two` for each changed line of an edit's diff, `=` for the lines around it.
fn lines(edit: &Value) -> Vec<String> {
    edit["diff"]["hunks"]
        .as_array()
        .unwrap_or_else(|| panic!("no diff: {edit}"))
        .iter()
        .flat_map(|h| h["lines"].as_array().unwrap())
        .map(|l| {
            let sign = match l["type"].as_str().unwrap() {
                "add" => '+',
                "del" => '-',
                _ => '=',
            };
            format!("{sign}{} {}", l["line"], l["text"].as_str().unwrap())
        })
        .collect()
}

#[test]
fn each_edit_has_its_own_diff_and_the_list_has_none() {
    let w = World::new();
    let base = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
    w.put("a.txt", base);
    w.prompt("s1", "Two edits");
    let first = "1\n2\n3\nFOUR\n5\n6\n7\n8\n9\n";
    w.agent_edit("s1", "a.txt", Some(base), first);
    // The person's line in between is in neither edit's diff.
    let saved = "0\n1\n2\n3\nFOUR\n5\n6\n7\n8\n9\n";
    w.person_save("a.txt", saved);
    let second = "0\n1\n2\n3\nfour\n5\n6\n7\n8\n9\nend\n";
    w.agent_edit("s1", "a.txt", Some(saved), second);
    w.stop("s1");
    let scope = json!({ "episode": w.episode_id("s1", 1) });
    let file = detail(&w, scope.clone(), "a.txt");
    let edits = file["edits"].as_array().unwrap();
    assert_eq!(edits.len(), 2);
    assert_eq!(
        lines(&edits[0]),
        ["=2 2", "=3 3", "-4 4", "+4 FOUR", "=5 5", "=6 6"]
    );
    assert_eq!(edits[0]["diff"]["hunks"][0]["start"], 2);
    assert_eq!(edits[0]["diff"]["hunks"][0]["end"], 6);
    assert_eq!(edits[0]["diff"]["more"], 0);
    assert_eq!(
        lines(&edits[1]),
        [
            "=3 2", "=4 3", "-5 FOUR", "+5 four", "=6 5", "=7 6", // the first hunk
            "=9 8", "=10 9", "+11 end"
        ]
    );
    assert_eq!(edits[1]["diff"]["hunks"].as_array().unwrap().len(), 2);
    let list = w.list(scope);
    assert!(list["files"][0]["edits"][0].get("diff").is_none());
    assert!(list["files"][0].get("checks").is_none());
}

#[test]
fn an_edit_with_no_stored_text_has_no_diff_and_a_large_one_is_cut() {
    let w = World::new();
    w.prompt("s1", "A large file");
    let big: String = (0..5000).map(|i| format!("line {i}\n")).collect();
    w.agent_edit("s1", "big.txt", None, &big);
    let huge = "x".repeat(3 * 1024 * 1024);
    w.agent_edit("s1", "huge.txt", None, &huge);
    let scope = json!({ "episode": w.episode_id("s1", 1) });
    let edit = detail(&w, scope.clone(), "big.txt")["edits"][0].clone();
    let shown = lines(&edit).len() as u64;
    assert!((500..5000).contains(&shown), "{shown}");
    assert_eq!(edit["diff"]["more"], 5000 - shown);
    let edit = detail(&w, scope, "huge.txt")["edits"][0].clone();
    assert_eq!(edit["diff"], Value::Null);
}

#[test]
fn many_large_edits_keep_the_answer_small_and_the_newest_whole() {
    let w = World::new();
    w.prompt("s1", "Rewrite it again and again");
    let text = |n: usize| -> String {
        (0..900)
            .map(|i| format!("{n} {i} {}\n", "y".repeat(900)))
            .collect()
    };
    let mut before = None;
    for n in 0..12 {
        let now = text(n);
        w.agent_edit("s1", "a.txt", before.as_deref(), &now);
        before = Some(now);
    }
    let file = detail(&w, json!({ "episode": w.episode_id("s1", 1) }), "a.txt");
    assert!(file.to_string().len() < 12 * 1024 * 1024);
    let edits = file["edits"].as_array().unwrap();
    assert_eq!(edits.len(), 12);
    assert!(lines(&edits[11]).len() > 100);
    assert!(edits[0]["diff"]["more"].as_u64().unwrap() > 0);
}

#[test]
fn the_checks_that_passed_after_the_last_edit_are_named_with_their_counts() {
    let w = World::new();
    w.prompt("s1", "Edit and test");
    w.agent_edit("s1", "a.txt", None, "one\n");
    let passes = " Test Files  4 passed (4)\n      Tests  43 passed (43)\n";
    w.agent_check("s1", "npm test", 0, passes);
    w.agent_check("s1", "npm run lint", 0, "");
    let scope = json!({ "session": w.session_id("s1") });
    let file = detail(&w, scope.clone(), "a.txt");
    assert_eq!(file["verification"]["now"], "passed");
    assert_eq!(
        file["checks"],
        json!([
            { "command": "npm test", "passed": 43, "total": 43 },
            { "command": "npm run lint", "passed": null, "total": null },
        ])
    );
    // An edit since: nothing passed after it.
    w.agent_edit("s1", "a.txt", Some("one\n"), "two\n");
    let file = detail(&w, scope.clone(), "a.txt");
    assert_eq!(file["verification"]["now"], "stale");
    assert_eq!(file["checks"], json!([]));
    // A check that failed is not named here; the page shows it under the diff.
    w.agent_check("s1", "npm test", 1, "  Tests  1 failed | 42 passed (43)\n");
    assert_eq!(detail(&w, scope, "a.txt")["checks"], json!([]));
}

#[test]
fn the_same_path_in_two_trees_is_two_files_and_each_is_found_by_its_own_name() {
    let w = World::new();
    let wt = w.worktree("wt");
    w.put("a.txt", "main\n");
    fs::write(wt.join("a.txt"), "tree\n").unwrap();
    w.prompt("s1", "Both");
    // The worktree's file comes first in the list.
    w.tree_edit("s1", "../wt", "a.txt", Some("tree\n"), Some("TREE\n"));
    w.tree_edit("s1", "", "a.txt", Some("main\n"), Some("MAIN\n"));
    let scope = json!({ "session": w.session_id("s1") });
    let list = w.list(scope.clone());
    let of: Vec<(&str, &str)> = list["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f["tree"].as_str().unwrap(), f["path"].as_str().unwrap()))
        .collect();
    assert_eq!(of, [("../wt", "a.txt"), ("", "a.txt")]);
    assert_eq!(list["groups"][0]["files"], json!(["../wt/a.txt", "a.txt"]));
    assert_eq!(detail(&w, scope.clone(), "a.txt")["headText"], "MAIN\n");
    assert_eq!(detail(&w, scope, "../wt/a.txt")["headText"], "TREE\n");
}
