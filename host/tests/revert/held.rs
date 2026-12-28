//! An empty file and no file have the same text; a version says which of the two the path held
//! (`versions.missing`), and Changes and a revert go by it (docs/extension.md sections 13.1 and
//! 13.5).
use crate::support::*;
use serde_json::{Value, json};
use std::fs;

const FILE: &str = "pkg/__init__.py";

enum Did {
    /// The agent's edit: what the path held before and after it.
    Agent(Option<&'static str>, Option<&'static str>),
    /// A change LEMON did not see.
    Unseen(Option<&'static str>),
}
use Did::{Agent, Unseen};

/// One episode of `steps` on a path that held `first`: the file's row in Changes, the row of the
/// revert's preview and the preview. An allowed revert is applied, and the path then holds `first`.
fn episode(first: Option<&str>, steps: &[Did]) -> (Value, Value, Value) {
    let w = World::new();
    if let Some(text) = first {
        w.put(FILE, text);
    }
    w.prompt("s1", "Work on the package");
    for step in steps {
        match step {
            Agent(before, after) => {
                w.agent_change("s1", FILE, *before, *after);
            }
            Unseen(Some(text)) => w.put(FILE, text),
            Unseen(None) => fs::remove_file(w.path(FILE)).unwrap(),
        }
    }
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let list = w.list(json!({ "episode": episode }));
    let left = w.read(FILE);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    if preview["ok"] == true {
        w.apply(&preview, "c-1").unwrap();
        assert_eq!(w.read(FILE).as_deref(), first, "{preview}");
    } else {
        assert_eq!(w.read(FILE), left);
    }
    (
        list["files"][0].clone(),
        preview["files"][0].clone(),
        preview,
    )
}

#[test]
fn an_empty_file_that_was_there_is_not_deleted_by_a_revert() {
    let (file, plan, _) = episode(Some(""), &[Agent(Some(""), Some("one\n"))]);
    assert_eq!(file["status"], "modified", "{file}");
    assert_eq!(plan["action"], "restore", "{plan}");
    assert_eq!(plan["result"]["text"], "");
    // Filled, then deleted: it comes back empty.
    let steps = [Agent(Some(""), Some("one\n")), Agent(Some("one\n"), None)];
    let (file, plan, _) = episode(Some(""), &steps);
    assert_eq!(file["status"], "deleted", "{file}");
    assert_eq!(plan["action"], "recreate", "{plan}");
}

#[test]
fn an_empty_file_that_was_deleted_comes_back() {
    let (file, plan, preview) = episode(Some(""), &[Agent(Some(""), None)]);
    assert_eq!(file["status"], "deleted", "{file}");
    assert_eq!(file["revertable"], true);
    assert_eq!(plan["action"], "recreate", "{plan}");
    assert_eq!(plan["why"]["code"], "revert.why.deletedHere");
    assert_eq!(preview["ok"], true, "{preview}");
}

#[test]
fn an_empty_file_that_was_made_is_an_added_one() {
    let (file, plan, _) = episode(None, &[Agent(None, Some(""))]);
    assert_eq!(file["status"], "added", "{file}");
    assert_eq!(plan["action"], "delete", "{plan}");
    let again = [
        Agent(None, Some("")),
        Agent(Some(""), None),
        Agent(None, Some("")),
    ];
    let (file, plan, _) = episode(None, &again);
    assert_eq!(file["status"], "added", "{file}");
    assert_eq!(plan["action"], "delete", "{plan}");
}

#[test]
fn a_file_made_deleted_and_made_again_is_an_added_one_in_every_scope() {
    let w = World::new();
    w.prompt("s1", "Make it");
    w.agent_change("s1", FILE, None, Some("one\n"));
    w.prompt("s1", "Delete it");
    w.agent_change("s1", FILE, Some("one\n"), None);
    w.prompt("s1", "Make it again");
    w.agent_change("s1", FILE, None, Some("two\n"));
    w.stop("s1");
    let of = |scope: Value| w.list(scope)["files"][0].clone();
    for (n, status, base) in [
        (1, "added", true),
        (2, "deleted", false),
        (3, "added", true),
    ] {
        let file = of(json!({ "episode": w.episode_id("s1", n) }));
        assert_eq!(file["status"], status, "{file}");
        assert_eq!(file["base"].is_null(), base, "{file}");
    }
    let file = of(json!({ "session": w.session_id("s1") }));
    assert_eq!(file["status"], "added", "{file}");
    let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 3) }));
    assert_eq!(preview["files"][0]["action"], "delete", "{preview}");
}

#[test]
fn a_file_made_and_taken_away_again_leaves_nothing_to_revert() {
    for text in ["one\n", ""] {
        let made = || Agent(None, Some(text));
        let steps = [made(), Agent(Some(text), None)];
        let (file, _, preview) = episode(None, &steps);
        assert_eq!(file["status"], "deleted", "{file}");
        assert_eq!(file["revertable"]["code"], "changes.revertable.nothing");
        assert_eq!(preview["refusal"]["code"], "revert.refused.nothing");
    }
    // The empty file that is there now is somebody else's: it stays.
    let steps = [
        Agent(None, Some("one\n")),
        Agent(Some("one\n"), None),
        Unseen(Some("")),
    ];
    let (file, _, preview) = episode(None, &steps);
    assert_eq!(file["revertable"]["code"], "changes.revertable.nothing");
    assert_eq!(preview["refusal"]["code"], "revert.refused.nothing");
}

#[test]
fn a_file_the_scope_emptied_and_somebody_else_deleted_is_refused() {
    let steps = [Agent(Some("one\n"), Some("")), Unseen(None)];
    let (file, plan, preview) = episode(Some("one\n"), &steps);
    // It was emptied: Changes says what the scope did.
    assert_eq!(file["status"], "modified", "{file}");
    assert_eq!(plan["action"], "refused", "{plan}");
    assert_eq!(preview["refusal"]["code"], "revert.refused.deletedSince");
}

#[test]
fn a_revert_records_whether_it_left_a_file_and_can_be_reverted_itself() {
    // What the path held, what the agent left there, what the revert's own episode says, and what
    // a revert of the revert does.
    for (first, left, status, action) in [
        (Some(""), Some("one\n"), "modified", "restore"),
        (Some(""), None, "added", "delete"),
        (None, Some(""), "deleted", "recreate"),
    ] {
        let w = World::new();
        if let Some(text) = first {
            w.put(FILE, text);
        }
        w.prompt("s1", "Work on the package");
        w.agent_change("s1", FILE, first, left);
        w.stop("s1");
        let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
        let done = w.apply(&preview, "c-1").unwrap();
        assert_eq!(w.read(FILE).as_deref(), first);
        let list = w.list(json!({ "episode": done["episode"] }));
        assert_eq!(list["files"][0]["status"], status, "{list}");
        let again = w.preview(json!({ "kind": "episode", "episode": done["episode"] }));
        assert_eq!(again["files"][0]["action"], action, "{again}");
        w.apply(&again, "c-2").unwrap();
        assert_eq!(w.read(FILE).as_deref(), left);
    }
}

#[test]
fn a_version_that_does_not_say_goes_by_its_text() {
    // As an older LEMON stored a deletion.
    let w = World::new();
    w.put(FILE, "one\n");
    w.prompt("s1", "Delete it");
    w.agent_edit("s1", FILE, Some("one\n"), "two\n");
    w.plant_delete("s1", FILE);
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let list = w.list(json!({ "episode": episode }));
    assert_eq!(list["files"][0]["status"], "deleted", "{list}");
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["files"][0]["action"], "recreate", "{preview}");
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), "one\n");
}
