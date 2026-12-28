//! CH1 to CH5 (docs/extension.md section 13.9): `changes.list` and `changes.file` for episode,
//! session, Run, `since`, `paths` and `node` scopes.
use super::support::*;
use lemonade_host::api::ErrorKind;
use rusqlite::params;
use serde_json::{Value, json};

fn file<'a>(list: &'a Value, path: &str) -> &'a Value {
    list["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["path"] == path)
        .unwrap_or_else(|| panic!("{path} is not in {list}"))
}

fn paths(list: &Value) -> Vec<String> {
    let mut all: Vec<String> = list["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap().to_owned())
        .collect();
    all.sort();
    all
}

/// The episode of the world's first session with edits to three files: one modified, one added,
/// one deleted.
fn three_files(w: &World) -> (i64, i64) {
    w.put("src/a.ts", "x\ny\n");
    w.put("src/c.ts", "gone\n");
    w.prompt("s1", "Add the thing\nwith details");
    w.agent_edit("s1", "src/a.ts", Some("x\ny\n"), "x\nY\nz\n");
    w.agent_edit("s1", "src/b.ts", None, "new\n");
    w.agent_edit("s1", "src/c.ts", Some("gone\n"), "gone2\n");
    w.plant_delete("s1", "src/c.ts");
    w.stop("s1");
    (w.session_id("s1"), w.episode_id("s1", 1))
}

#[test]
fn ch1_an_episode_lists_its_files_with_status_counts_versions_and_provenance() {
    let w = World::new();
    let (session, episode) = three_files(&w);
    let list = w.list(json!({ "episode": episode }));
    assert_eq!(paths(&list), ["src/a.ts", "src/b.ts", "src/c.ts"]);
    let a = file(&list, "src/a.ts");
    assert_eq!(a["status"], "modified");
    assert_eq!(
        (a["added"].as_i64(), a["removed"].as_i64()),
        (Some(2), Some(1))
    );
    assert_eq!(file(&list, "src/b.ts")["status"], "added");
    assert_eq!(file(&list, "src/b.ts")["base"], Value::Null);
    assert_eq!(file(&list, "src/c.ts")["status"], "deleted");
    assert_eq!(list["totals"]["files"], 3);
    assert_eq!(list["totals"]["added"], 4);
    // The base is the version before the first edit (a baseline), the head the edit's own.
    let versions: Vec<(i64, String)> = w
        .shared
        .with(|j| {
            let c = j.db_for_tests();
            let mut stmt = c
                .prepare("SELECT id, hash FROM versions WHERE path='src/a.ts' ORDER BY id")
                .unwrap();
            Ok(stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect())
        })
        .unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].1, sha("x\ny\n"));
    assert_eq!(a["base"], versions[0].0);
    assert_eq!(a["head"], versions[1].0);
    // Each edit knows its session, episode, number, prompt and confidence.
    let edit = &a["edits"][0];
    assert_eq!(edit["session"], session);
    assert_eq!(edit["episode"], episode);
    assert_eq!(edit["number"], w.episode_number(episode));
    assert_eq!(edit["instruction"], "Add the thing\nwith details");
    assert_eq!(edit["tool"], "claude-code");
    // Its module got a step with its second edit; this first one is of it too (section 9.1).
    assert_eq!(edit["step"]["text"], "Changing src (3 files)");
    assert_eq!(edit["step"]["provenance"], "inference");
    assert_eq!(edit["version"], versions[1].0);
    assert_eq!(edit["confidence"]["level"], "exact");
    assert_eq!(a["confidence"]["level"], "exact");
    assert_eq!(a["revertable"], true);
    // The deleted file has two edits; the file shows both.
    assert_eq!(
        file(&list, "src/c.ts")["edits"].as_array().unwrap().len(),
        2
    );
    // An episode scope has no groups.
    assert_eq!(list["groups"], json!([]));
}

#[test]
fn an_edit_says_when_its_prompt_was_given_not_when_the_file_changed() {
    let w = World::new();
    w.put("src/a.ts", "one\n");
    let asked = w.prompt("s1", "Total the orders");
    w.agent_edit("s1", "src/a.ts", Some("one\n"), "two\n");
    w.agent_edit("s1", "src/b.ts", None, "one\n");
    let list = w.list(json!({ "session": w.session_id("s1") }));
    for path in ["src/a.ts", "src/b.ts"] {
        let edit = &file(&list, path)["edits"][0];
        assert_eq!(edit["instruction"], "Total the orders", "{path}");
        assert_eq!(edit["asked"], asked, "{path}");
        assert!(edit["at"].as_i64().unwrap() > asked, "{path}");
    }
}

#[test]
fn an_edit_shows_the_step_of_its_own_module_and_no_other() {
    let w = World::new();
    w.prompt("s1", "Total the orders");
    w.agent_edit("s1", "app/src/total.ts", None, "one\n");
    w.agent_edit("s1", "lib/tax.ts", None, "one\n");
    w.agent_edit("s1", "lib/tax.ts", Some("one\n"), "two\n");
    w.agent_edit("s1", "docs/notes.md", None, "one\n");
    w.agent_edit("s1", "app/src/total.ts", Some("one\n"), "two\n");
    w.agent_edit("s1", "lib/tax.ts", Some("two\n"), "three\n");
    w.agent_edit("s1", "app/src/total.ts", Some("two\n"), "three\n");
    let list = w.list(json!({ "session": w.session_id("s1") }));
    let steps = |path: &str| -> Vec<Value> {
        let edits = file(&list, path)["edits"].as_array().unwrap();
        edits.iter().map(|e| e["step"]["text"].clone()).collect()
    };
    // Also the edits that were stored before the step of their module.
    assert_eq!(steps("app/src/total.ts"), ["Changing app/src (1 file)"; 3]);
    assert_eq!(steps("lib/tax.ts"), ["Changing lib (1 file)"; 3]);
    // One edit is no step.
    assert_eq!(steps("docs/notes.md"), [Value::Null]);
}

#[test]
fn an_edit_carries_the_code_of_its_step_so_that_the_page_can_say_it_in_korean() {
    let w = World::new();
    w.prompt("s1", "Write the tax module");
    w.agent_edit("s1", "lib/tax.ts", None, "one\n");
    w.agent_edit("s1", "lib/tax.ts", Some("one\n"), "two\n");
    let list = w.list(json!({ "session": w.session_id("s1") }));
    let edits = file(&list, "lib/tax.ts")["edits"].as_array().unwrap();
    assert_eq!(edits.len(), 2);
    for edit in edits {
        let step = &edit["step"];
        assert_eq!(step["text"], "Changing lib (1 file)", "{step}");
        assert_eq!(step["textCode"]["code"], "steps.editing", "{step}");
        assert_eq!(step["textCode"]["args"]["module"], "lib");
    }
}

#[test]
fn changes_file_returns_the_texts_and_null_above_2_mib_or_for_binary() {
    let w = World::new();
    w.put("src/a.ts", "x\ny\n");
    w.prompt("s1", "Edit");
    w.agent_edit("s1", "src/a.ts", Some("x\ny\n"), "x\nY\n");
    w.agent_edit("s1", "src/new.ts", None, "fresh\n");
    let big = "line\n".repeat(500_000);
    w.agent_edit("s1", "src/big.txt", None, &big);
    let episode = w.episode_id("s1", 1);
    let scope = json!({ "episode": episode });
    let got = |path: &str| {
        w.call(
            "changes.file",
            json!({ "workspace": w.ws, "scope": scope, "path": path }),
        )
        .unwrap()
    };
    let a = got("src/a.ts");
    assert_eq!(a["baseText"], "x\ny\n");
    assert_eq!(a["headText"], "x\nY\n");
    assert_eq!(a["path"], "src/a.ts");
    let fresh = got("src/new.ts");
    assert_eq!(fresh["baseText"], "");
    assert_eq!(fresh["headText"], "fresh\n");
    let huge = got("src/big.txt");
    assert!(big.len() > 2 * 1024 * 1024);
    assert_eq!(huge["headText"], Value::Null);
    let missing = w
        .call(
            "changes.file",
            json!({ "workspace": w.ws, "scope": scope, "path": "nope.ts" }),
        )
        .unwrap_err();
    assert_eq!(missing.kind, ErrorKind::NotFound);
}

/// A Run in the journal: its row, and its sessions marked as its tasks.
fn plant_run(w: &World, id: &str, sessions: &[&str], verification: Option<Value>, merge: Value) {
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            c.execute(
                "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base, verify,
                   state, stage, block, hold, interrupted, merge, verification, disposition, applied,
                   successor, created_at, updated_at, last_event, seq)
                 VALUES (?1, 7, ?2, 'Fix CSV import dates', 'task', 'x', '{}', 'npm test',
                   'verified', 'approve', NULL, 0, 0, ?3, ?4, NULL, NULL, NULL, ?5, ?5, 0, 1)",
                params![
                    id,
                    w.ws,
                    merge.to_string(),
                    verification.map(|v| v.to_string()),
                    T0
                ],
            )
            .unwrap();
            for s in sessions {
                c.execute(
                    "UPDATE sessions SET run=?1 WHERE agent_session=?2",
                    params![id, s],
                )
                .unwrap();
            }
            Ok(())
        })
        .unwrap();
}

#[test]
fn ch2_a_run_lists_the_files_of_its_agents_with_the_run_verification() {
    let w = World::new();
    w.put("src/csv.ts", "parse\n");
    w.prompt("agent-a", "Fix the dates");
    w.agent_edit("agent-a", "src/csv.ts", Some("parse\n"), "parse a\n");
    w.prompt("agent-b", "Fix the dates");
    w.agent_edit("agent-b", "src/io.ts", None, "io b\n");
    w.prompt("other", "Unrelated");
    w.agent_edit("other", "src/other.ts", None, "other\n");
    plant_run(
        &w,
        "cr-1",
        &["agent-a", "agent-b"],
        Some(json!({ "passed": true, "command": "npm test", "exitCode": 0, "at": T0 })),
        json!({ "state": "merged", "conflicts": [] }),
    );
    let list = w.list(json!({ "run": "cr-1" }));
    assert_eq!(paths(&list), ["src/csv.ts", "src/io.ts"]);
    for f in list["files"].as_array().unwrap() {
        assert_eq!(f["verification"]["now"], "passed");
        assert_eq!(f["verification"]["text"]["code"], "changes.check.passed");
    }
    // A conflict on one path shows `Conflict` on that file only.
    let w2 = World::new();
    w2.prompt("agent-a", "x");
    w2.agent_edit("agent-a", "src/csv.ts", None, "a\n");
    w2.agent_edit("agent-a", "src/io.ts", None, "b\n");
    plant_run(
        &w2,
        "cr-2",
        &["agent-a"],
        None,
        json!({ "state": "conflict", "conflicts": [{ "path": "src/csv.ts", "lines": "40-52", "agents": ["a", "b"] }] }),
    );
    let list = w2.list(json!({ "run": "cr-2" }));
    assert_eq!(
        file(&list, "src/csv.ts")["verification"]["text"]["code"],
        "changes.check.conflict"
    );
    assert_eq!(
        file(&list, "src/io.ts")["verification"]["text"]["code"],
        "changes.check.none"
    );
    // Once the person resolved it and the merged tree passed, the file shows the Run's check.
    let w3 = World::new();
    w3.prompt("agent-a", "x");
    w3.agent_edit("agent-a", "src/csv.ts", None, "a\n");
    plant_run(
        &w3,
        "cr-3",
        &["agent-a"],
        Some(json!({ "passed": true, "command": "npm test", "exitCode": 0, "at": T0 })),
        json!({ "state": "merged", "conflicts": [{ "path": "src/csv.ts", "lines": "40-52", "agents": ["a", "b"], "resolved": true }] }),
    );
    let list = w3.list(json!({ "run": "cr-3" }));
    assert_eq!(
        file(&list, "src/csv.ts")["verification"]["text"]["code"],
        "changes.check.passed"
    );
    let unknown = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "run": "cr-nope" } }),
        )
        .unwrap_err();
    assert_eq!(unknown.kind, ErrorKind::NotFound);
}

/// A version nobody reported (section 18).
fn plant_outside(w: &World, rel: &str, text: &str) {
    w.put(rel, text);
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            let seq: i64 = c
                .query_row(
                    "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            c.execute(
                "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
                params![sha(text), text.as_bytes()],
            )
            .unwrap();
            c.execute(
                "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin)
                 VALUES (?1, '', ?2, ?3, NULL, ?4, 'outside')",
                params![w.ws, rel, seq, sha(text)],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
}

#[test]
fn ch3_a_since_scope_lists_two_episodes_and_the_unattributed_group() {
    let w = World::new();
    w.put("src/a.ts", "one\n");
    let start = w.clock.get();
    w.prompt("s1", "First task");
    w.agent_edit("s1", "src/a.ts", Some("one\n"), "one\ntwo\n");
    w.prompt("s1", "Second task");
    w.agent_edit("s1", "src/b.ts", None, "b\n");
    plant_outside(&w, "README.md", "# readme\nchanged elsewhere\n");
    w.stop("s1");
    let list = w.list(json!({ "since": start }));
    assert_eq!(paths(&list), ["README.md", "src/a.ts", "src/b.ts"]);
    let outside = file(&list, "README.md");
    assert_eq!(outside["confidence"]["level"], "unattributed");
    assert_eq!(outside["edits"], json!([]));
    // No version before it and nobody who says that it was new: it may have been there.
    assert_eq!(outside["status"], "modified");
    assert_eq!(
        outside["revertable"]["code"],
        "changes.revertable.noVersion"
    );
    let groups = list["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 3, "{groups:?}");
    assert_eq!(groups[0]["title"]["code"], "changes.group.episode");
    assert_eq!(groups[0]["files"], json!(["src/a.ts"]));
    assert_eq!(groups[1]["files"], json!(["src/b.ts"]));
    assert_eq!(groups[2]["title"]["code"], "changes.group.unattributed");
    assert_eq!(groups[2]["files"], json!(["README.md"]));
    // `until` before the second episode leaves it out.
    let first_only = w.list(json!({ "since": start, "until": start + 3500 }));
    assert_eq!(paths(&first_only), ["src/a.ts"]);
    // The `who` filter keeps one tool's edits and drops the unattributed change.
    let who = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "since": start }, "who": "person" }),
        )
        .unwrap();
    assert_eq!(who["files"], json!([]));
    let who = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "since": start }, "who": "claude-code" }),
        )
        .unwrap();
    assert_eq!(paths(&who), ["src/a.ts", "src/b.ts"]);
}

#[test]
fn a_session_scope_groups_by_episode_and_names_what_changed_while_it_ran() {
    let w = World::new();
    w.put("src/report.ts", "a\nb\n");
    w.prompt("s1", "Add a report");
    w.agent_edit("s1", "src/report.ts", Some("a\nb\n"), "a\nb\nc\n");
    w.prompt("s1", "Sort it");
    w.agent_edit("s1", "src/report.ts", None, "a\nb\nc\nd\n");
    plant_outside(&w, "README.md", "# changed\n");
    w.stop("s1");
    let session = w.session_id("s1");
    let list = w.list(json!({ "session": session }));
    assert_eq!(paths(&list), ["README.md", "src/report.ts"]);
    assert_eq!(
        file(&list, "src/report.ts")["edits"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let groups = list["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 3);
    assert_eq!(groups[0]["files"], json!(["src/report.ts"]));
    assert_eq!(groups[1]["files"], json!(["src/report.ts"]));
    assert_eq!(groups[2]["title"]["code"], "changes.group.notFromSession");
    assert_eq!(groups[2]["files"], json!(["README.md"]));
    // Both episodes of the session are named with their numbers.
    let n1 = w.episode_number(w.episode_id("s1", 1));
    assert_eq!(groups[0]["title"]["args"]["number"], n1);
}

#[test]
fn ch4_a_node_scope_lists_only_the_files_of_that_module() {
    let w = World::new();
    w.prompt("s1", "Two modules");
    w.agent_edit("s1", "src/report/monthly.ts", None, "m\n");
    w.agent_edit("s1", "src/report/table.ts", None, "t\n");
    w.agent_edit("s1", "src/cli/add.ts", None, "c\n");
    w.agent_edit("s1", "src/reporting/other.ts", None, "o\n");
    let module = w.list(json!({ "node": "m:src/report/" }));
    assert_eq!(
        paths(&module),
        ["src/report/monthly.ts", "src/report/table.ts"]
    );
    let one = w.list(json!({ "node": "f:src/cli/add.ts" }));
    assert_eq!(paths(&one), ["src/cli/add.ts"]);
    let none = w.list(json!({ "node": "x:npm:date-fns" }));
    assert_eq!(none["files"], json!([]));
    let by_path = w.list(json!({ "paths": ["src/cli/add.ts", "src/report/table.ts"] }));
    assert_eq!(paths(&by_path), ["src/cli/add.ts", "src/report/table.ts"]);
}

fn set_confidence(w: &World, rel: &str, nth: usize, value: Value) {
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            let id: i64 = c
                .query_row(
                    "SELECT id FROM events WHERE kind='edit' AND json_extract(detail, '$.path')=?1
                     ORDER BY id LIMIT 1 OFFSET ?2",
                    params![rel, nth as i64],
                    |r| r.get(0),
                )
                .unwrap();
            c.execute(
                "UPDATE events SET confidence=?2 WHERE id=?1",
                params![id, value.to_string()],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
}

#[test]
fn ch5_the_confidence_of_a_file_is_the_lowest_of_its_edits() {
    let w = World::new();
    w.prompt("s1", "Mixed");
    for rel in ["f.ts", "g.ts", "h.ts", "i.ts"] {
        w.agent_edit("s1", &format!("src/{rel}"), None, "1 one\n");
        w.agent_edit("s1", &format!("src/{rel}"), None, "1 one\n2 two\n");
    }
    let reason = json!({ "code": "x.y", "args": {}, "text": "why" });
    let level = |l: &str, p: Value| json!({ "level": l, "percent": p, "reason": reason });
    set_confidence(&w, "src/f.ts", 0, level("exact", Value::Null));
    set_confidence(&w, "src/f.ts", 1, level("likely", json!(82)));
    set_confidence(&w, "src/g.ts", 0, level("likely", json!(82)));
    set_confidence(&w, "src/g.ts", 1, level("likely", json!(60)));
    set_confidence(&w, "src/h.ts", 0, level("exact", Value::Null));
    set_confidence(&w, "src/h.ts", 1, level("unattributed", Value::Null));
    set_confidence(&w, "src/i.ts", 0, level("likely", json!(90)));
    set_confidence(&w, "src/i.ts", 1, level("command", Value::Null));
    let list = w.list(json!({ "episode": w.episode_id("s1", 1) }));
    let of = |p: &str| {
        let c = &file(&list, p)["confidence"];
        (
            c["level"].as_str().unwrap().to_owned(),
            c["percent"].clone(),
        )
    };
    assert_eq!(of("src/f.ts"), ("likely".to_owned(), json!(82)));
    assert_eq!(of("src/g.ts"), ("likely".to_owned(), json!(60)));
    assert_eq!(of("src/h.ts"), ("unattributed".to_owned(), Value::Null));
    assert_eq!(of("src/i.ts"), ("command".to_owned(), Value::Null));
    // The stored value of each edit is returned unchanged; nothing is promoted.
    assert_eq!(
        file(&list, "src/f.ts")["edits"][0]["confidence"],
        level("exact", Value::Null)
    );
}

/// A pass covers an earlier failure of the same command with arguments that choose a part of its
/// tests (section 3.1), for the session and for its files alike.
#[test]
fn a_pass_of_a_command_covers_an_earlier_failure_of_a_part_of_its_tests() {
    let states = |runs: &[(&str, i64)]| {
        let w = World::new();
        w.prompt("s1", "Work");
        w.agent_edit("s1", "src/a.ts", None, "a\n");
        for (command, exit) in runs {
            w.agent_command("s1", command, *exit);
        }
        // The next instruction edits nothing: the results since the last edit still count.
        w.prompt("s1", "Anything else?");
        let id = w.session_id("s1");
        let shown = lemonade_host::journal::call_method(
            &w.shared,
            "journal.session",
            &json!({ "workspace": w.ws, "id": id }),
            w.tick(),
        )
        .unwrap();
        let verification = &shown["session"]["verification"];
        let listed: Vec<String> = verification["checks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["command"].as_str().unwrap().to_owned())
            .collect();
        let list = w.list(json!({ "session": id }));
        let now = file(&list, "src/a.ts")["verification"]["now"].clone();
        assert_eq!(verification["state"], now, "{runs:?}: session and file");
        (now.as_str().unwrap().to_owned(), listed)
    };
    let is = |state: &str, listed: &[&str]| {
        (
            state.to_owned(),
            listed.iter().map(|c| (*c).to_owned()).collect::<Vec<_>>(),
        )
    };
    assert_eq!(
        states(&[("npm test -- x", 1), ("npm test", 0)]),
        is("passed", &["npm test"])
    );
    // The other way round, a later failure, another command, a chain and an argument that adds
    // tests are not covered.
    for runs in [
        [("npm test", 1), ("npm test -- x", 0)],
        [("npm test", 0), ("npm test -- x", 1)],
        [("npm run test:unit", 1), ("npm run test", 0)],
        [("npm test && npm run lint", 1), ("npm test", 0)],
        [("cargo test --workspace", 1), ("cargo test", 0)],
    ] {
        assert_eq!(states(&runs), is("failed", &[runs[0].0, runs[1].0]));
    }
    // What only moves or shortens the output is no part of the check, on either side.
    for (failed, passed) in [
        ("npm test 2>&1 | tail -20", "npm test"),
        ("npm test 2>&1", "npm test"),
        ("npm test", "npm test > /dev/null 2>&1"),
        ("npm test -- x 2>&1 | head -n 40", "npm test 2>/dev/null"),
    ] {
        assert_eq!(states(&[(failed, 1), (passed, 0)]), is("passed", &[passed]));
    }
    assert_eq!(
        states(&[("npm test 2>&1 | tail -20", 0), ("npm test", 1)]),
        is("failed", &["npm test"])
    );
    // The exit code of a pipe is the one of its last command: such a pass hides no failure, until
    // the check itself passes.
    let (lint, piped) = ("npm run lint", "npm run lint 2>&1 | tail -20");
    assert_eq!(
        states(&[(lint, 1), (piped, 0)]),
        is("failed", &[lint, piped])
    );
    assert_eq!(
        states(&[(lint, 1), (piped, 0), (lint, 0)]),
        is("passed", &[lint])
    );
    // The same text again is the same check, as before.
    assert_eq!(states(&[(piped, 1), (piped, 0)]), is("passed", &[piped]));
    // Tests say themselves how they ended: without their summary such a pass is not told.
    let piped = "npm test 2>&1 | tail -20";
    for failed in ["npm test", "npm test -- x", piped] {
        assert_eq!(states(&[(failed, 1), (piped, 0)]), is("failed", &[failed]));
    }
}

#[test]
fn the_check_state_of_a_file_follows_the_checks_after_its_newest_edit() {
    let w = World::new();
    w.prompt("s1", "Work");
    w.agent_edit("s1", "src/a.ts", None, "a\n");
    let state = |w: &World| {
        let list = w.list(json!({ "session": w.session_id("s1") }));
        let v = &file(&list, "src/a.ts")["verification"];
        (
            v["then"].as_str().unwrap().to_owned(),
            v["now"].as_str().unwrap().to_owned(),
            v["text"]["code"].as_str().unwrap().to_owned(),
        )
    };
    assert_eq!(state(&w).1, "none");
    assert_eq!(state(&w).2, "changes.check.none");
    w.agent_command("s1", "npm test", 0);
    assert_eq!(state(&w).1, "passed");
    assert_eq!(state(&w).0, "passed");
    w.agent_edit("s1", "src/b.ts", None, "b\n");
    // An edit of another file after the check makes the earlier result stale.
    assert_eq!(state(&w).1, "stale");
    assert_eq!(state(&w).2, "changes.check.stale");
    w.agent_command("s1", "npm test", 1);
    let (_, now, code) = state(&w);
    assert_eq!(
        (now.as_str(), code.as_str()),
        ("failed", "changes.check.failed")
    );
    let failed = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "session": w.session_id("s1") }, "checks": "failed" }),
        )
        .unwrap();
    assert_eq!(paths(&failed), ["src/a.ts", "src/b.ts"]);
    let passed = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "session": w.session_id("s1") }, "checks": "passed" }),
        )
        .unwrap();
    assert_eq!(passed["files"], json!([]));
    let bad = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "session": 1 }, "checks": "sometimes" }),
        )
        .unwrap_err();
    assert_eq!(bad.kind, ErrorKind::Invalid);
}

/// What the person checks, in a terminal or from Impact, tries the files of its tree as they are: it
/// counts for each of them, whichever session edited it, when it began after that session's newest
/// edit (section 13.1).
#[test]
fn a_check_the_person_ran_counts_for_the_files_of_its_tree() {
    let w = World::new();
    w.prompt("s1", "Work");
    w.agent_edit("s1", "src/a.ts", None, "a\n");
    w.prompt("s2", "More work");
    let edited = w.agent_edit("s2", "src/b.ts", None, "b\n");
    let states = |w: &World| {
        ["src/a.ts", "src/b.ts"].map(|path| {
            let scope =
                json!({ "session": w.session_id(if path == "src/a.ts" { "s1" } else { "s2" }) });
            let found = w
                .call(
                    "changes.file",
                    json!({ "workspace": w.ws, "scope": scope, "path": path }),
                )
                .unwrap();
            let v = &found["verification"];
            let checks: Vec<String> = found["checks"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c["command"].as_str().unwrap().to_owned())
                .collect();
            let code = v["text"]["code"].as_str().unwrap();
            (
                format!(
                    "{} {}",
                    v["then"].as_str().unwrap(),
                    v["now"].as_str().unwrap()
                ),
                code.trim_start_matches("changes.check.").to_owned(),
                checks.join(", "),
            )
        })
    };
    let is = |state: &str, code: &str, checks: &str| {
        (state.to_owned(), code.to_owned(), checks.to_owned())
    };
    assert_eq!(
        states(&w),
        [is("none none", "none", ""), is("none none", "none", "")]
    );
    // It began before the second edit: it says nothing of that file.
    let done = w.tick();
    w.typed("npm run lint", edited - 1, done, Some(0));
    assert_eq!(
        states(&w),
        [
            is("passed passed", "passed", "npm run lint"),
            is("none none", "none", "")
        ]
    );
    // In another checkout it says nothing of these.
    let other = w.worktree("other");
    let began = w.tick();
    w.typed_in(&other, "npm run build", began, w.tick(), Some(1));
    assert_eq!(states(&w)[1], is("none none", "none", ""));
    let began = w.tick();
    w.typed("npm test", began, w.tick(), Some(1));
    assert_eq!(
        states(&w),
        [
            is("failed failed", "failed", ""),
            is("failed failed", "failed", "")
        ]
    );
    // An agent the person had fix it: the later pass of the same check takes the failure's place.
    w.agent_edit("s1", "src/a.ts", Some("a\n"), "aa\n");
    assert_eq!(
        states(&w),
        [
            is("none stale", "stale", ""),
            is("failed failed", "failed", "")
        ]
    );
    w.agent_command("s1", "npm test", 0);
    assert_eq!(
        states(&w),
        [
            is("passed passed", "passed", "npm test"),
            is("passed passed", "passed", "npm test")
        ]
    );
    // After another edit of the session nothing it ran is of the file as it is now, and a check
    // whose result the terminal did not tell is none.
    w.agent_edit("s2", "src/c.ts", None, "c\n");
    assert_eq!(states(&w)[1], is("passed stale", "stale", ""));
    let began = w.tick();
    w.typed("npm test", began, w.tick(), None);
    assert_eq!(states(&w)[1], is("passed stale", "untold", ""));
}

#[test]
fn a_binary_file_changed_since_is_not_revertable_and_says_why() {
    let w = World::new();
    w.prompt("s1", "Binary");
    // A file whose content is not stored: only its hash is, so it has no text.
    w.agent_edit("s1", "src/a.ts", None, "text\n");
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            c.execute("DELETE FROM blobs", []).unwrap();
            Ok(())
        })
        .unwrap();
    w.put("src/a.ts", "text\nchanged since\n");
    let list = w.list(json!({ "episode": w.episode_id("s1", 1) }));
    let f = file(&list, "src/a.ts");
    assert_eq!(f["revertable"]["code"], "changes.revertable.binaryChanged");
    // Unchanged on disk, it can be reverted (the file was created: it is deleted).
    w.put("src/a.ts", "text\n");
    let list = w.list(json!({ "episode": w.episode_id("s1", 1) }));
    assert_eq!(file(&list, "src/a.ts")["revertable"], true);
}

#[test]
fn the_methods_refuse_unknown_params_bad_scopes_and_unknown_workspaces() {
    let w = World::new();
    let unknown = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "episode": 1 }, "extra": 1 }),
        )
        .unwrap_err();
    assert_eq!(unknown.kind, ErrorKind::Invalid);
    for scope in [
        json!({}),
        json!({ "episode": "1" }),
        json!({ "episode": 1, "session": 2 }),
        json!({ "until": 3 }),
        json!({ "paths": [] }),
        json!("episode"),
    ] {
        let e = w
            .call("changes.list", json!({ "workspace": w.ws, "scope": scope }))
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Invalid, "{scope}");
    }
    let nope = w
        .call(
            "changes.list",
            json!({ "workspace": "0000000000000000", "scope": { "episode": 1 } }),
        )
        .unwrap_err();
    assert_eq!(nope.kind, ErrorKind::NotFound);
    let no_episode = w
        .call(
            "changes.list",
            json!({ "workspace": w.ws, "scope": { "episode": 999 } }),
        )
        .unwrap_err();
    assert_eq!(no_episode.kind, ErrorKind::NotFound);
}

/// A check whose result nobody told leaves the file unchecked (section 13.1), and its text says
/// that a check ran. The state of the session is the same.
#[test]
fn an_untold_check_is_no_result_of_a_file() {
    let w = World::new();
    w.prompt("s1", "Work");
    w.agent_edit("s1", "src/a.ts", None, "a\n");
    let state = |w: &World| {
        let id = w.session_id("s1");
        let list = w.list(json!({ "session": id }));
        let v = &file(&list, "src/a.ts")["verification"];
        let shown = w
            .shared
            .with(|j| j.session_view(id, w.clock.get()))
            .unwrap();
        let session = serde_json::to_value(shown).unwrap();
        (
            v["then"].as_str().unwrap().to_owned(),
            v["now"].as_str().unwrap().to_owned(),
            v["text"]["code"].as_str().unwrap().to_owned(),
            session["verification"]["state"]
                .as_str()
                .unwrap()
                .to_owned(),
        )
    };
    let is = |then: &str, now: &str, code: &str, session: &str| {
        let code = format!("changes.check.{code}");
        (then.to_owned(), now.to_owned(), code, session.to_owned())
    };
    w.untold_command("s1", "npm test");
    assert_eq!(state(&w), is("none", "none", "untold", "none"));
    // A result told before the untold run stands.
    w.agent_command("s1", "npm test", 1);
    w.untold_command("s1", "npm test");
    assert_eq!(state(&w), is("failed", "failed", "failed", "failed"));
    // After an edit the older result is stale, and the untold run says no more than that it ran.
    w.agent_edit("s1", "src/a.ts", Some("a\n"), "b\n");
    assert_eq!(state(&w), is("none", "stale", "stale", "stale"));
    w.untold_command("s1", "npm test");
    assert_eq!(state(&w), is("none", "stale", "untold", "stale"));
    // Nor does one inside a longer command, whose end is no result of it.
    w.agent_edit("s1", "src/a.ts", Some("b\n"), "c\n");
    assert_eq!(state(&w), is("none", "stale", "stale", "stale"));
    w.agent_command("s1", "git diff && npm test | grep fail", 1);
    assert_eq!(state(&w), is("none", "stale", "untold", "stale"));
}
