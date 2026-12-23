//! A scope with edits in more than one checkout of the repository (docs/extension.md section
//! 13.5): the main folder and a worktree, also with the same path in both.
use super::support::*;
use lemon_host::api::ErrorKind;
use serde_json::{Value, json};
use std::fs;

const FILE: &str = "src/a.txt";
const WT: &str = "../wt";

/// Session `s1` changed `src/a.txt` in the worktree `../wt` first and then in the main folder.
fn two_trees() -> World {
    let w = World::new();
    let wt = w.worktree("wt");
    w.put(FILE, "main 1\nmain 2\n");
    fs::create_dir_all(wt.join("src")).unwrap();
    fs::write(wt.join(FILE), "tree 1\ntree 2\n").unwrap();
    w.prompt("s1", "Change both");
    w.tree_edit(
        "s1",
        WT,
        FILE,
        Some("tree 1\ntree 2\n"),
        Some("tree 1\nAGENT\nAGENT\n"),
    );
    w.tree_edit(
        "s1",
        "",
        FILE,
        Some("main 1\nmain 2\n"),
        Some("AGENT\nmain 2\n"),
    );
    w.stop("s1");
    w
}

fn in_tree(w: &World, rel: &str) -> Option<String> {
    fs::read_to_string(w.main.join(WT).join(rel)).ok()
}

fn rows(preview: &Value) -> Vec<(String, String, String)> {
    let text = |v: &Value| v.as_str().unwrap().to_owned();
    preview["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (text(&f["tree"]), text(&f["path"]), text(&f["action"])))
        .collect()
}

#[test]
fn files_of_two_trees_with_the_same_path_are_reverted_in_one_preview() {
    let w = two_trees();
    let target = json!({
        "kind": "files", "session": w.session_id("s1"),
        "files": [{ "path": FILE, "tree": "" }, { "path": FILE, "tree": WT }],
    });
    let preview = w.preview(target.clone());
    assert_eq!(preview["ok"], true, "{preview}");
    assert_eq!(preview["target"], target);
    assert_eq!(
        rows(&preview),
        [
            (WT.to_owned(), FILE.to_owned(), "restore".to_owned()),
            (String::new(), FILE.to_owned(), "restore".to_owned()),
        ]
    );
    let applied = w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), "main 1\nmain 2\n");
    assert_eq!(in_tree(&w, FILE).unwrap(), "tree 1\ntree 2\n");
    assert_eq!(applied["files"], json!(["../wt/src/a.txt", "src/a.txt"]));
    // The revert is an edit of its own in each tree, and can be reverted too.
    let own = w.list(json!({ "episode": applied["episode"] }));
    let trees: Vec<&str> = own["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["tree"].as_str().unwrap())
        .collect();
    assert_eq!(trees, [WT, ""]);
}

#[test]
fn a_file_of_a_worktree_beside_the_checkout_is_reverted_alone() {
    for (kind, target) in [
        ("file", json!({ "path": FILE, "tree": WT })),
        ("hunks", json!({ "path": FILE, "tree": WT })),
        ("files", json!({ "paths": [FILE], "tree": WT })),
        ("files", json!({ "files": [{ "path": FILE, "tree": WT }] })),
    ] {
        let w = two_trees();
        let mut target = target;
        target["kind"] = json!(kind);
        target["session"] = json!(w.session_id("s1"));
        let preview = w.preview(target);
        assert_eq!(preview["ok"], true, "{kind}: {preview}");
        w.apply(&preview, "c-1").unwrap();
        assert_eq!(in_tree(&w, FILE).unwrap(), "tree 1\ntree 2\n", "{kind}");
        assert_eq!(w.read(FILE).unwrap(), "AGENT\nmain 2\n", "{kind}");
    }
}

#[test]
fn files_of_one_tree_keep_the_form_an_older_client_sends() {
    let w = two_trees();
    let session = w.session_id("s1");
    let preview = w.preview(json!({
        "kind": "files", "session": session, "files": [{ "path": FILE, "tree": WT }],
    }));
    assert_eq!(
        preview["target"],
        json!({ "kind": "files", "session": session, "paths": [FILE], "tree": WT })
    );
}

#[test]
fn a_tree_that_git_does_not_name_is_never_written_to() {
    // A folder whose `.git` file points at the worktree's record, which names another folder:
    // `git worktree list` does not have it.
    let w = two_trees();
    let copy = w.main.parent().unwrap().join("copy");
    fs::create_dir_all(copy.join("src")).unwrap();
    fs::copy(w.main.join("../wt/.git"), copy.join(".git")).unwrap();
    // A folder that is no checkout at all.
    let plain = w.main.parent().unwrap().join("plain");
    fs::create_dir_all(plain.join("src")).unwrap();
    for (tree, dir) in [("../copy", &copy), ("../plain", &plain)] {
        fs::write(dir.join(FILE), "one\n").unwrap();
        w.tree_edit("s1", tree, FILE, Some("one\n"), Some("AGENT\n"));
        let session = w.session_id("s1");
        for target in [
            json!({ "kind": "file", "session": session, "path": FILE, "tree": tree }),
            json!({ "kind": "session", "session": session }),
        ] {
            let preview = w.preview(target);
            assert_eq!(preview["ok"], false, "{tree}: {preview}");
            let row = preview["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["tree"] == tree)
                .unwrap();
            assert_eq!(row["action"], "refused");
            assert_eq!(row["why"]["code"], "revert.why.noTree");
            assert_eq!(
                w.apply(&preview, "c-1").unwrap_err().kind,
                ErrorKind::Invalid
            );
        }
        assert_eq!(fs::read_to_string(dir.join(FILE)).unwrap(), "AGENT\n");
    }
    // Text that is no tree of this repository is not a target.
    for tree in [
        "..",
        "../..",
        "../wt/..",
        "a/../../wt",
        "..\\wt",
        "/wt",
        "C:/wt",
        "../../../etc",
    ] {
        let error = w
            .call(
                "revert.preview",
                json!({ "workspace": w.ws, "target": {
                    "kind": "file", "session": w.session_id("s1"), "path": FILE, "tree": tree,
                } }),
            )
            .unwrap_err();
        assert!(
            matches!(error.kind, ErrorKind::Invalid | ErrorKind::NotFound),
            "{tree}: {}",
            error.message
        );
    }
}

#[test]
fn a_removed_worktree_is_refused_by_name_and_the_other_tree_can_go_on() {
    let w = two_trees();
    fs::remove_dir_all(w.main.join(WT)).unwrap();
    fs::remove_dir_all(w.main.join(".git/worktrees/wt")).unwrap();
    let preview = w.preview(json!({ "kind": "session", "session": w.session_id("s1") }));
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["refusal"]["code"], "revert.refused.noTree");
    assert_eq!(
        preview["refusal"]["text"],
        "Refused: ../wt/src/a.txt was in the folder ../wt, which is not a worktree of this repository any more. Nothing was changed."
    );
    let way = &preview["ways"][0];
    assert_eq!(way["effect"]["text"], "keeps ../wt/src/a.txt as it is now");
    let others = w.preview(way["target"].clone());
    assert_eq!(others["ok"], true, "{others}");
    w.apply(&others, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), "main 1\nmain 2\n");
    assert!(!w.main.join(WT).exists());
}

#[test]
fn a_worktree_removed_after_the_preview_is_not_written_again() {
    let w = World::new();
    let wt = w.worktree("wt");
    fs::write(wt.join("gone.txt"), "one\n").unwrap();
    w.prompt("s1", "Delete it");
    w.tree_edit("s1", WT, "gone.txt", Some("one\n"), None);
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "session", "session": w.session_id("s1") }));
    assert_eq!(rows(&preview)[0].2, "recreate");
    fs::remove_dir_all(&wt).unwrap();
    fs::remove_dir_all(w.main.join(".git/worktrees/wt")).unwrap();
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale, "{}", error.message);
    assert!(!wt.exists(), "the revert made the removed worktree again");
}

#[test]
fn the_other_files_of_a_refused_revert_keep_their_trees_and_names() {
    let w = two_trees();
    w.tree_edit("s1", WT, "src/b.txt", None, Some("new\n"));
    w.tree_edit("s1", "", "src/c.txt", None, Some("new\n"));
    // The person changed the agent's line of the main folder's file since.
    w.person_save(FILE, "PERSON\nmain 2\n");
    let session = w.session_id("s1");
    let preview = w.preview(json!({ "kind": "session", "session": session }));
    assert_eq!(preview["ok"], false, "{preview}");
    let way = &preview["ways"][0];
    assert_eq!(way["label"]["code"], "revert.way.others", "{preview}");
    assert_eq!(
        way["target"]["files"],
        json!([
            { "path": FILE, "tree": WT },
            { "path": "src/b.txt", "tree": WT },
            { "path": "src/c.txt", "tree": "" },
        ])
    );
    let others = w.preview(way["target"].clone());
    assert_eq!(others["ok"], true, "{others}");
    w.apply(&others, "c-1").unwrap();
    assert_eq!(in_tree(&w, FILE).unwrap(), "tree 1\ntree 2\n");
    assert_eq!(in_tree(&w, "src/b.txt"), None);
    assert_eq!(w.read("src/c.txt"), None);
    assert_eq!(w.read(FILE).unwrap(), "PERSON\nmain 2\n");
    // A refused file of the worktree is named with its tree in every way forward.
    fs::write(w.main.join(WT).join(FILE), "tree 1\ntree 2\n").unwrap();
    let w = two_trees();
    fs::write(w.main.join(WT).join(FILE), "tree 1\nPERSON\nPERSON\n").unwrap();
    let preview = w.preview(json!({ "kind": "session", "session": w.session_id("s1") }));
    for way in preview["ways"].as_array().unwrap() {
        let text = format!("{} {}", way["label"]["text"], way["effect"]["text"]);
        assert!(
            text.contains("Preview again") || text.contains("the other") || text.contains("../wt/"),
            "{text}"
        );
        assert!(!text.contains(" src/a.txt"), "{text}");
    }
}

#[test]
fn a_running_session_is_paused_for_the_files_it_changed_in_another_tree() {
    let w = World::new();
    let wt = w.worktree("wt");
    fs::write(wt.join("b.txt"), "one\n").unwrap();
    w.prompt("s1", "Change the worktree");
    w.tree_edit("s1", WT, "b.txt", Some("one\n"), Some("AGENT\n"));
    let session = w.session_id("s1");
    let preview = w.preview(json!({
        "kind": "file", "session": session, "path": "b.txt", "tree": WT,
    }));
    assert_eq!(preview["ok"], true);
    assert_eq!(
        preview["pause"],
        json!({ "session": session, "sessions": [session] })
    );
}

#[test]
fn a_preview_names_no_branch_for_files_of_two_trees() {
    let w = two_trees();
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute("UPDATE sessions SET branch='main'", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
    let session = w.session_id("s1");
    let both = w.preview(json!({ "kind": "session", "session": session }));
    assert_eq!(both["about"]["branch"], Value::Null);
    let main = w.preview(json!({
        "kind": "file", "session": session, "path": FILE, "tree": "",
    }));
    assert_eq!(main["about"]["branch"], "main");
}

#[test]
fn a_whole_session_or_episode_of_two_trees_is_undone_in_both() {
    for kind in ["session", "episode"] {
        let w = two_trees();
        let id = match kind {
            "session" => w.session_id("s1"),
            _ => {
                w.list(json!({ "session": w.session_id("s1") }))["files"][0]["edits"][0]["episode"]
                    .as_i64()
                    .unwrap()
            }
        };
        let preview = w.preview(json!({ "kind": kind, kind: id }));
        assert_eq!(preview["ok"], true, "{kind}: {preview}");
        assert_eq!(rows(&preview).len(), 2, "{kind}");
        assert!(rest(&preview).is_none(), "{kind}: nothing is left");
        w.apply(&preview, "c-1").unwrap();
        assert_eq!(w.read(FILE).unwrap(), "main 1\nmain 2\n", "{kind}");
        assert_eq!(in_tree(&w, FILE).unwrap(), "tree 1\ntree 2\n", "{kind}");
    }
}

/// The note of a preview about files it was asked for and does not touch.
fn rest(preview: &Value) -> Option<&Value> {
    let mut texts = preview["also"].as_array()?.iter().map(|a| &a["text"]);
    texts.find(|t| t["code"].as_str().unwrap().starts_with("revert.also.rest"))
}

#[test]
fn a_chosen_file_the_scope_did_not_change_there_is_never_left_in_silence() {
    // What a client that knows one tree for all files sends: b.txt was changed in the worktree.
    let w = two_trees();
    w.put("b.txt", "main b\n");
    let own = fs::read_to_string(w.main.join(WT).join(FILE)).unwrap();
    let session = w.session_id("s1");
    let ask =
        |paths: &[&str]| json!({ "kind": "files", "session": session, "paths": paths, "tree": "" });
    let preview = w.preview(ask(&[FILE, "b.txt"]));
    assert_eq!(rows(&preview).len(), 1);
    let note = rest(&preview).expect("the preview names b.txt");
    assert_eq!(note["code"], "revert.also.rest");
    assert_eq!(note["args"], json!({ "count": 1, "paths": "b.txt" }));
    assert!(
        note["text"]
            .as_str()
            .unwrap()
            .contains("b.txt stays as it is")
    );
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read("b.txt").unwrap(), "main b\n");
    assert_eq!(in_tree(&w, FILE).unwrap(), own);

    let w = two_trees();
    let session = w.session_id("s1");
    let many = w.preview(json!({ "kind": "files", "session": session, "files": [
        { "path": FILE, "tree": "" }, { "path": "1", "tree": WT }, { "path": "2", "tree": "" },
        { "path": "3", "tree": "" }, { "path": "4", "tree": "" }, { "path": "5", "tree": "" },
    ]}));
    let note = rest(&many).unwrap();
    assert_eq!(note["code"], "revert.also.restMore");
    assert_eq!(
        note["args"],
        json!({ "count": 5, "paths": "../wt/1, 2, 3", "more": 2 })
    );
}

#[test]
fn six_hundred_files_are_reverted_at_once() {
    let w = World::new();
    w.prompt("s1", "Make many files");
    let mut files = Vec::new();
    for i in 0..600 {
        let path = format!("gen/f{i:03}.txt");
        w.tree_edit("s1", "", &path, None, Some("new\n"));
        files.push(json!({ "path": path, "tree": "" }));
    }
    w.stop("s1");
    let preview = w.preview(json!({
        "kind": "files", "session": w.session_id("s1"), "files": files,
    }));
    assert_eq!(preview["ok"], true);
    assert_eq!(preview["files"].as_array().unwrap().len(), 600);
    w.apply(&preview, "c-1").unwrap();
    assert!(!w.path("gen/f000.txt").exists() && !w.path("gen/f599.txt").exists());
}
