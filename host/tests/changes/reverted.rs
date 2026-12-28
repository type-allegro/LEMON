//! A file after its revert, in Changes and in the next revert (docs/extension.md section 13.6, check
//! RV24): it says so, it counts for nothing, and what came back or was left is what a revert offers.
//! `planted::revert` is the test's own in `--test changes` and the host's in `--test revert`.
use super::{planted::revert, several::*, support::*};
use rusqlite::params;
use serde_json::{Value, json};

const A: &str = "src/a.txt";
const B: &str = "src/b.txt";

fn row<'a>(list: &'a Value, path: &str) -> &'a Value {
    let files = list["files"].as_array().unwrap();
    files
        .iter()
        .find(|f| f["path"] == path)
        .unwrap_or_else(|| panic!("{path} is not in {list}"))
}

/// The paths a preview lists.
fn rows(preview: &Value) -> Vec<&str> {
    let files = preview["files"].as_array().unwrap();
    files.iter().map(|f| f["path"].as_str().unwrap()).collect()
}

fn file(scope: Value, path: &str) -> Value {
    let mut target = json!({ "kind": "file", "path": path, "tree": "" });
    for (key, value) in scope.as_object().unwrap() {
        target[key] = value.clone();
    }
    target
}

fn is_reverted(file: &Value) {
    assert!(file["reverted"]["at"].is_i64(), "{file}");
    assert!(file["reverted"]["event"].is_i64(), "{file}");
    assert_eq!(file["revertable"]["code"], "changes.revertable.reverted");
    assert_eq!((&file["added"], &file["removed"]), (&json!(0), &json!(0)));
}

fn is_there(file: &Value) {
    assert_eq!(file.get("reverted"), None, "{file}");
    assert_eq!(file["revertable"], true, "{file}");
}

/// The newest edit of a file.
fn newest(w: &World, path: &str) -> i64 {
    w.count(&format!(
        "SELECT MAX(id) FROM events WHERE kind='edit' AND files LIKE '%{path}%'"
    ))
}

/// One episode that changed `a` and made `b`, with a check that passed.
fn two() -> World {
    let w = World::new();
    w.put(A, BEFORE);
    w.prompt("s1", "Change both");
    w.agent_edit("s1", A, Some(BEFORE), FIRST);
    w.agent_edit("s1", B, None, "new\n");
    w.agent_check("s1", "npm test", 0, "ok");
    w.stop("s1");
    w
}

/// The scopes that show the work of `two`; the last ends before anything that follows.
fn all(w: &World) -> Vec<Value> {
    vec![
        json!({ "episode": w.episode_id("s1", 1) }),
        json!({ "session": w.session_id("s1") }),
        json!({ "since": T0 }),
        json!({ "paths": [A, B] }),
        json!({ "node": "m:src" }),
        json!({ "since": T0, "until": w.clock.get() }),
    ]
}

#[test]
fn rv24_a_reverted_file_says_so_and_counts_for_nothing_in_every_scope() {
    for (gone, kept, left) in [(A, B, 1), (B, A, 1)] {
        let w = two();
        let scopes = all(&w);
        for scope in &scopes {
            let list = w.list(scope.clone());
            assert_eq!(list["totals"]["files"], 2);
            assert_eq!(list["totals"]["reverted"], 0);
            assert_eq!(row(&list, gone)["verification"]["now"], "passed");
        }
        let episode = json!({ "episode": w.episode_id("s1", 1) });
        revert(&w, file(episode, gone));
        for scope in &scopes {
            let list = w.list(scope.clone());
            is_reverted(row(&list, gone));
            is_there(row(&list, kept));
            // The check ran before the revert: it says nothing about this file as it is now.
            let check = &row(&list, gone)["verification"];
            assert_eq!(check["now"], "stale", "{scope}");
            assert_eq!(check["text"]["code"], "changes.check.reverted");
            assert_eq!(row(&list, kept)["verification"]["now"], "passed");
            let totals = &list["totals"];
            assert_eq!(
                (&totals["files"], &totals["reverted"]),
                (&json!(1), &json!(1))
            );
            assert_eq!(totals["added"], row(&list, kept)["added"]);
            // So does the heading of the episode, where the scope has headings.
            if let Some(group) = list["groups"].get(0) {
                assert_eq!(group["title"]["args"]["count"], 1, "{scope}");
                assert_eq!(group["files"], json!([A, B]));
            }
            // The next revert is of the other file, in its words, its rows and its digest.
            let mut both = json!({ "kind": "files", "paths": [A, B], "tree": "" });
            if scope.get("episode").or(scope.get("session")).is_some() {
                for (key, id) in scope.as_object().unwrap() {
                    both[key] = id.clone();
                }
            } else {
                both["scope"] = scope.clone();
            }
            let preview = w.preview(both);
            assert_eq!(preview["ok"], true, "{preview}");
            assert_eq!(rows(&preview), [kept], "{scope}");
            assert_eq!(preview["title"]["args"]["count"], left);
            assert_eq!(preview["also"][0]["text"]["code"], "revert.also.gone");
            assert_eq!(preview["also"][0]["text"]["args"]["paths"], gone);
        }
        let list = w.call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": scopes[0], "checks": "passed" }),
        );
        assert_eq!(list.unwrap()["files"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn rv24_nothing_is_left_of_an_episode_that_was_reverted() {
    let w = two();
    let episode = w.episode_id("s1", 1);
    let whole = json!({ "kind": "episode", "episode": episode });
    revert(&w, whole.clone());
    for scope in all(&w) {
        let list = w.list(scope);
        is_reverted(row(&list, A));
        is_reverted(row(&list, B));
        let totals = json!({ "files": 0, "added": 0, "removed": 0, "reverted": 2 });
        assert_eq!(list["totals"], totals);
    }
    let edit = w.count("SELECT MIN(id) FROM events WHERE kind='edit'");
    for target in [
        whole,
        file(json!({ "episode": episode }), B),
        json!({ "kind": "session", "session": w.session_id("s1") }),
        json!({ "kind": "edit", "event": edit }),
    ] {
        let preview = w.preview(target);
        assert_eq!(preview["ok"], false);
        assert_eq!(preview["files"], json!([]));
        assert_eq!(preview["refusal"]["code"], "revert.refused.reverted");
        assert_eq!(preview["title"]["args"]["number"].is_null(), {
            preview["title"]["code"] == "revert.title.session"
        });
    }
}

#[test]
fn rv24_a_change_made_again_is_what_a_revert_offers() {
    let w = two();
    let first = newest(&w, "a.txt");
    let (one, session) = (w.episode_id("s1", 1), w.session_id("s1"));
    revert(&w, file(json!({ "episode": one }), A));
    w.prompt("s1", "Make it again");
    w.agent_edit("s1", A, Some(BEFORE), FIRST);
    w.stop("s1");
    // The first episode's change is taken back; the same lines are the second one's now.
    let list = w.list(json!({ "episode": one }));
    is_reverted(row(&list, A));
    let whole = w.preview(json!({ "kind": "episode", "episode": one }));
    assert_eq!(rows(&whole), [B]);
    let edit = w.preview(json!({ "kind": "edit", "event": first }));
    assert_eq!(edit["refusal"]["code"], "revert.refused.reverted");
    let two = json!({ "episode": w.episode_id("s1", 2) });
    is_there(row(&w.list(two.clone()), A));
    assert_eq!(rows(&w.preview(file(two, A))), [A]);
    for scope in [
        json!({ "session": session }),
        json!({ "since": T0 }),
        json!({ "paths": [A, B] }),
        json!({ "node": "m:src" }),
    ] {
        let list = w.list(scope.clone());
        let a = row(&list, A);
        is_there(a);
        // One line changed once: the edit that was taken back and its revert count for nothing.
        assert_eq!((&a["added"], &a["removed"]), (&json!(1), &json!(1)));
        assert!(a["edits"][0]["reverted"]["at"].is_i64(), "{a}");
        assert_eq!(
            a["edits"][0]["revertable"]["code"],
            "changes.revertable.reverted"
        );
        let last = a["edits"].as_array().unwrap().last().unwrap();
        is_there(last);
        assert_eq!(list["totals"]["reverted"], 0);
        if scope.get("session").is_some() {
            // What the first episode did to it was taken back; what the second did is there.
            let counts = |n: usize| list["groups"][n]["title"]["args"]["count"].clone();
            assert_eq!([counts(0), counts(1)], [json!(1), json!(1)]);
        }
        let target = match scope.get("session") {
            Some(_) => file(scope, A),
            None => file(json!({ "scope": scope }), A),
        };
        let preview = w.preview(target);
        assert_eq!(preview["files"][0]["result"]["text"], BEFORE);
    }
}

#[test]
fn rv24_a_reverted_revert_gives_the_change_back() {
    let w = two();
    let episode = json!({ "episode": w.episode_id("s1", 1) });
    revert(&w, file(episode.clone(), A));
    let undo = newest(&w, "a.txt");
    // The revert itself is an edit of the person that can be taken back.
    let you = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "since": T0 }, "who": "you" }),
        )
        .unwrap();
    is_there(row(&you, A));
    revert(&w, json!({ "kind": "edit", "event": undo }));
    assert_eq!(w.read(A).as_deref(), Some(FIRST));
    for scope in all(&w) {
        let list = w.list(scope.clone());
        is_there(row(&list, A));
        assert_eq!(row(&list, A)["added"], 1, "{scope}");
        assert_eq!(list["totals"]["reverted"], 0);
    }
    let again = w.preview(file(episode.clone(), A));
    assert_eq!(again["files"][0]["result"]["text"], BEFORE);
    // And once more: what is told is the newest revert.
    revert(&w, file(episode.clone(), A));
    let a = row(&w.list(episode), A).clone();
    is_reverted(&a);
    let last = w.count("SELECT MAX(id) FROM events WHERE kind='revert'");
    assert_eq!(a["reverted"]["event"], last);
    let since = w.list(json!({ "since": T0 }));
    is_reverted(row(&since, A));
}

#[test]
fn rv24_one_of_two_edits_of_the_same_line_is_reverted_and_the_other_is_left() {
    for path in [A, "src/한 글.txt"] {
        let w = World::new();
        w.put(path, "zero\n");
        w.prompt("s1", "Twice");
        w.agent_edit("s1", path, Some("zero\n"), "one\n");
        w.agent_edit("s1", path, Some("one\n"), "two\n");
        w.stop("s1");
        let episode = json!({ "episode": w.episode_id("s1", 1) });
        revert(&w, json!({ "kind": "edit", "event": newest(&w, path) }));
        assert_eq!(w.read(path).as_deref(), Some("one\n"));
        for scope in [episode, json!({ "since": T0 })] {
            let list = w.list(scope.clone());
            let a = row(&list, path);
            is_there(a);
            assert_eq!((&a["added"], &a["removed"]), (&json!(1), &json!(1)));
            is_there(&a["edits"][0]);
            assert!(a["edits"][1]["reverted"].is_object(), "{a}");
            // The change of the person is the revert, not one that stands in the way of the rest.
            let target = match scope.get("episode") {
                Some(_) => file(scope, path),
                None => file(json!({ "scope": scope }), path),
            };
            let preview = w.preview(target);
            assert_eq!(preview["ok"], true, "{preview}");
            assert_eq!(preview["files"][0]["result"]["text"], "zero\n");
        }
    }
}

#[test]
fn rv24_the_lines_a_revert_left_are_still_to_revert() {
    let w = World::new();
    w.put(A, BEFORE);
    w.prompt("s1", "Two places");
    w.agent_edit("s1", A, Some(BEFORE), BOTH);
    w.stop("s1");
    w.person_save(A, "MINE\ntwo\nthree\nfour\nFIVE\n");
    let episode = w.episode_id("s1", 1);
    let hunks = json!({ "kind": "hunks", "episode": episode, "path": A, "tree": "" });
    revert(&w, hunks);
    assert_eq!(w.read(A).as_deref(), Some("MINE\ntwo\nthree\nfour\nfive\n"));
    let list = w.list(json!({ "episode": episode }));
    is_there(row(&list, A));
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["files"][0]["action"], "refused");
    // Without a change in the way the same target takes all of it back.
    let w = two();
    let episode = w.episode_id("s1", 1);
    let hunks = json!({ "kind": "hunks", "episode": episode, "path": A, "tree": "" });
    revert(&w, hunks);
    is_reverted(row(&w.list(json!({ "episode": episode })), A));
}

#[test]
fn rv24_the_filter_shows_what_became_of_the_changes_of_one_author() {
    let w = two_authors();
    let scope = json!({ "since": T0 });
    let with = |method: &str, who: Option<&str>| {
        let mut params = json!({ "workspace": w.ws, "scope": scope });
        if let Some(who) = who {
            params["who"] = json!(who);
        }
        if method == "changes.file" {
            params["path"] = json!(A);
        }
        w.call(method, params).unwrap()
    };
    let mut target = file(json!({ "scope": scope }), A);
    target["who"] = json!("claude-code");
    revert(&w, target);
    assert_eq!(w.read(A).as_deref(), Some("one\ntwo\nthree\nfour\nFIVE\n"));
    is_reverted(row(&with("changes.list", Some("claude-code")), A));
    is_reverted(&with("changes.file", Some("claude-code")));
    for who in [Some("codex"), None] {
        let list = with("changes.list", who);
        is_there(row(&list, A));
        assert_eq!(row(&list, A)["added"], 1);
    }
}

/// The scan names the command that changed a file in the same field as a revert its own edits.
#[test]
fn rv24_the_change_a_command_made_is_work_whose_checks_count() {
    let w = two();
    w.prompt("s2", "Rewrite it by a command");
    let place = (w.session_id("s2"), w.episode_id("s2", 1));
    w.agent_command("s2", "node rewrite.js", 0);
    let command = w.count("SELECT MAX(id) FROM events WHERE kind='command'");
    let edit = w.plant_edit(place, "claude-code", "", A, Some(FIRST), Some(BOTH));
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "UPDATE events SET detail=json_set(detail, '$.via', ?2) WHERE id=?1",
                    params![edit, command],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    w.agent_check("s2", "npm test", 1, "1 failed");
    w.stop("s2");
    let since = json!({ "since": T0 });
    let check = |w: &World| row(&w.list(since.clone()), A)["verification"].clone();
    assert_eq!(check(&w)["now"], "failed");
    revert(&w, json!({ "kind": "edit", "event": edit }));
    assert_eq!(check(&w)["now"], "stale");
    assert_eq!(check(&w)["text"]["code"], "changes.check.reverted");
}

#[test]
fn rv24_a_file_of_an_applied_run_says_so_too() {
    let w = World::new();
    w.put(A, BEFORE);
    w.put(B, BEFORE);
    w.prompt("lemon", "Apply the Run");
    let place = (w.session_id("lemon"), w.episode_id("lemon", 1));
    for path in [A, B] {
        w.plant_edit(place, "claude-code", "", path, Some(BEFORE), Some(FIRST));
    }
    w.stop("lemon");
    w.shared
        .with(|j| {
            let applied = json!({ "episode": place.1, "files": [A, B] }).to_string();
            let check = json!({ "passed": true, "command": "npm test", "exitCode": 0, "at": T0 });
            j.db_for_tests()
                .execute(
                    "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base,
                       verify, state, stage, block, hold, interrupted, merge, verification,
                       disposition, applied, successor, created_at, updated_at, last_event, seq)
                     VALUES ('cr-1', 7, ?1, 'Fix it', 'task', 'x', '{}', 'npm test', 'applied',
                       'apply', NULL, 0, 0, '{\"state\":\"merged\",\"conflicts\":[]}', ?2, NULL, ?3,
                       NULL, ?4, ?4, 0, 1)",
                    params![w.ws, check.to_string(), applied, T0],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    let run = json!({ "run": "cr-1" });
    assert_eq!(
        row(&w.list(run.clone()), A)["verification"]["now"],
        "passed"
    );
    revert(&w, file(run.clone(), A));
    let list = w.list(run.clone());
    is_reverted(row(&list, A));
    is_there(row(&list, B));
    assert_eq!(row(&list, A)["verification"]["now"], "stale");
    assert_eq!(row(&list, B)["verification"]["now"], "passed");
    assert_eq!(
        rows(&w.preview(json!({ "kind": "run", "run": "cr-1" }))),
        [B]
    );
    revert(&w, json!({ "kind": "run", "run": "cr-1" }));
    assert_eq!(w.list(run)["totals"]["reverted"], 2);
}

#[test]
fn rv24_the_preview_leaves_out_a_file_somebody_took_back_by_hand() {
    let w = two();
    w.person_save(A, BEFORE);
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(rows(&preview), [B]);
    assert_eq!(
        preview["also"][0]["text"]["text"],
        "Nothing of this change is left in src/a.txt: it stays as it is now."
    );
    let alone = w.preview(file(json!({ "episode": episode }), A));
    assert_eq!(alone["ok"], false);
    assert_eq!(alone["files"], json!([]));
    assert_eq!(alone["refusal"]["code"], "revert.refused.nothing");
    // A session at work is not to be paused for a revert of nothing.
    let w = World::new();
    w.put(A, BEFORE);
    w.prompt("s1", "Still at it");
    w.agent_edit("s1", A, Some(BEFORE), FIRST);
    let target = json!({ "kind": "episode", "episode": w.episode_id("s1", 1) });
    assert!(w.preview(target.clone())["pause"].is_object());
    w.person_save(A, BEFORE);
    let preview = w.preview(target);
    assert_eq!(preview["refusal"]["code"], "revert.refused.nothing");
    assert_eq!(preview["pause"], Value::Null);
}
