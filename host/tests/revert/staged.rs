//! What a revert says of git's index, which it never touches (docs/extension.md section 13.5, check
//! RV26), in real repositories.
use super::{attrib::git, support::*};
use lemonade_host::revert::Reverts;
use serde_json::{Value, json};
use std::{fs, process::Command};

/// The folder of a `World` as a git repository with these files committed.
fn repository(committed: &[(&str, &str)]) -> World {
    let w = World::new();
    for (path, text) in committed {
        w.put(path, text);
    }
    git(&w.main, &["init", "-q", "-b", "main"]);
    git(&w.main, &["config", "core.autocrlf", "false"]);
    git(&w.main, &["add", "-A"]);
    git(&w.main, &["commit", "-q", "--allow-empty", "-m", "initial"]);
    w.prompt("s1", "Work");
    w
}

fn index(w: &World) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(&w.main)
        .args(["ls-files", "-s"])
        .output()
        .unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout).unwrap()
}

fn target(w: &World) -> Value {
    json!({ "kind": "episode", "episode": w.episode_id("s1", 1) })
}

/// The preview and the result name `files`, and the index is as it was.
fn names(w: &World, files: &[&str]) {
    let before = index(w);
    let preview = w.preview(target(w));
    assert_eq!(preview["ok"], true, "{preview:#}");
    assert_eq!(preview["staged"], json!(files));
    let result = w.apply(&preview, "c-1").unwrap();
    if files.is_empty() {
        assert_eq!(result.get("staged"), None);
    } else {
        assert_eq!(result["staged"], json!(files));
    }
    assert_eq!(w.apply(&preview, "c-1").unwrap(), result);
    assert_eq!(index(w), before);
}

#[test]
fn rv26_both_names_of_a_staged_rename_are_told() {
    let w = repository(&[("src/a.ts", "a\n")]);
    // What `git mv` leaves on disk and in the index.
    w.tree_edit("s1", "", "src/a.ts", Some("a\n"), None);
    w.tree_edit("s1", "", "src/b.ts", None, Some("a\n"));
    git(&w.main, &["add", "-A"]);
    w.stop("s1");
    names(&w, &["src/a.ts", "src/b.ts"]);
    assert_eq!(w.read("src/a.ts").as_deref(), Some("a\n"));
    assert_eq!(w.read("src/b.ts"), None);
}

#[test]
fn rv26_what_the_agent_staged_is_told_whatever_its_name() {
    let odd = "src/[x] \u{d55c}\u{ae00} $1.ts";
    let w = repository(&[(odd, "one\n"), ("src/x \u{d55c}\u{ae00} $1.ts", "same\n")]);
    w.agent_edit("s1", odd, Some("one\n"), "two\n");
    w.agent_edit("s1", "new.ts", None, "new\n");
    w.agent_edit("s1", "loose.ts", None, "not staged\n");
    git(&w.main, &["add", "--", "new.ts", "src"]);
    w.stop("s1");
    names(&w, &["new.ts", odd]);
}

#[test]
fn rv26_a_file_staged_as_the_revert_leaves_it_is_not_told() {
    // The person staged their own text, and the agent wrote on: the revert goes back to that text.
    let w = repository(&[("a.ts", "one\n"), ("b.ts", "one\n")]);
    w.put("a.ts", "mine\n");
    git(&w.main, &["add", "a.ts"]);
    // In the line ends of a checkout under Windows, the index has the same text without them.
    git(&w.main, &["config", "core.autocrlf", "true"]);
    w.put("b.ts", "mine\r\n");
    git(&w.main, &["add", "b.ts"]);
    w.agent_edit("s1", "a.ts", Some("mine\n"), "agent\n");
    w.agent_edit("s1", "b.ts", Some("mine\r\n"), "agent\r\n");
    // Staged, and none of the revert's.
    w.put("other.ts", "other\n");
    git(&w.main, &["add", "other.ts"]);
    w.stop("s1");
    names(&w, &[]);
}

#[test]
fn rv26_a_folder_without_git_and_one_without_a_commit() {
    let w = World::new();
    fs::remove_dir_all(w.path(".git")).unwrap();
    w.prompt("s1", "Work");
    w.agent_edit("s1", "a.ts", None, "a\n");
    w.stop("s1");
    let preview = w.preview(target(&w));
    assert_eq!(preview["ok"], true, "{preview:#}");
    assert_eq!(preview["staged"], json!([]));
    assert_eq!(w.apply(&preview, "c-1").unwrap().get("staged"), None);

    let w = World::new();
    git(&w.main, &["init", "-q", "-b", "main"]);
    w.prompt("s1", "Work");
    w.agent_edit("s1", "a.ts", None, "a\n");
    git(&w.main, &["add", "a.ts"]);
    w.stop("s1");
    names(&w, &["a.ts"]);
}

/// Each checkout has an index of its own, and a file is named with its tree.
#[test]
fn rv26_the_file_of_a_worktree_is_looked_up_in_its_own_index() {
    let w = repository(&[("a.ts", "one\n")]);
    git(&w.main, &["worktree", "add", "-q", "wt", "-b", "side"]);
    w.tree_edit("s1", "wt", "a.ts", Some("one\n"), Some("two\n"));
    git(&w.path("wt"), &["add", "a.ts"]);
    w.agent_edit("s1", "a.ts", Some("one\n"), "two\n");
    w.stop("s1");
    let preview = w.preview(target(&w));
    assert_eq!(preview["ok"], true, "{preview:#}");
    assert_eq!(preview["staged"], json!(["wt/a.ts"]));
}

/// A refused revert leaves nothing, so there is nothing to compare the index with.
#[test]
fn rv26_a_refused_preview_names_no_staged_file() {
    let w = repository(&[("a.ts", "one\n")]);
    w.agent_edit("s1", "a.ts", Some("one\n"), "two\n");
    git(&w.main, &["add", "a.ts"]);
    w.stop("s1");
    assert_eq!(w.preview(target(&w))["staged"], json!(["a.ts"]));
    w.person_save("a.ts", "mine\n");
    let preview = w.preview(target(&w));
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["staged"], json!([]));
}

/// A host that stopped while it wrote answers the same after its next start.
#[test]
fn rv26_a_revert_finished_at_host_start_tells_them_too() {
    let w = repository(&[("a.ts", "one\n"), ("b.ts", "one\n")]);
    w.agent_edit("s1", "a.ts", Some("one\n"), "two\n");
    w.agent_edit("s1", "b.ts", Some("one\n"), "two\n");
    git(&w.main, &["add", "-A"]);
    w.stop("s1");
    let preview = w.preview(target(&w));
    w.reverts.crash_after_files(1);
    w.apply(&preview, "c-1").unwrap_err();
    let started = Reverts::new(&w.host_root);
    started.recover(&w.shared, w.clock.get() + 1000);
    let result = w.apply(&preview, "c-1").unwrap();
    assert_eq!(result["staged"], json!(["a.ts", "b.ts"]));
}
