//! What a revert says of what it did not do (docs/extension.md sections 13.5 and 13.7): the files
//! it left alone, how many places overlap, who did what, and refusals with a code.
use super::support::*;
use lemonade_host::{api::ErrorKind, revert::Reverts};
use rusqlite::params;
use serde_json::{Value, json};
use std::{fs, sync::Arc};

fn text(over: &[(usize, &str)]) -> String {
    (1..=30)
        .map(|i| match over.iter().find(|(at, _)| *at == i) {
            Some((_, line)) => format!("{line}\n"),
            None => format!("line {i}\n"),
        })
        .collect()
}

/// Session `s1`, one episode that changed `a.txt` and `b.txt`.
fn two_files() -> (World, i64) {
    let w = World::new();
    for path in ["a.txt", "b.txt"] {
        w.put(path, "one\n");
    }
    w.prompt("s1", "Change two files");
    for path in ["a.txt", "b.txt"] {
        w.agent_edit("s1", path, Some("one\n"), "AGENT\n");
    }
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    (w, episode)
}

/// Makes the temporary file a revert writes beside `path` impossible to create.
fn block(w: &World, path: &str) {
    fs::create_dir_all(w.path(&format!(".{path}.lemonade-revert-{}", std::process::id()))).unwrap();
}

fn revert_event(w: &World) -> (Value, Value) {
    w.shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row(
                    "SELECT detail, summary_code FROM events WHERE kind='revert'",
                    [],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .unwrap())
        })
        .map(|(detail, code)| {
            (
                serde_json::from_str(&detail).unwrap(),
                serde_json::from_str(&code).unwrap(),
            )
        })
        .unwrap()
}

#[test]
fn a_file_that_cannot_be_written_is_named_in_the_result_and_in_the_journal() {
    let (w, episode) = two_files();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    block(&w, "a.txt");
    let result = w.apply(&preview, "c-1").unwrap();
    assert_eq!(result["files"], json!(["b.txt"]), "{result}");
    assert_eq!(result["partial"], json!(["a.txt"]));
    assert_eq!(w.read("a.txt").unwrap(), "AGENT\n");
    assert_eq!(w.read("b.txt").unwrap(), "one\n");
    let (detail, code) = revert_event(&w);
    assert_eq!(detail["partial"], json!(["a.txt"]));
    assert_eq!(code["code"], "revert.summaryPartial");
    assert_eq!(code["args"]["paths"], "a.txt");
    assert_eq!(code["args"]["count"], 1);
    assert_eq!(
        code["text"],
        "Undid \"Change two files\" (1 file). Left as they were: a.txt"
    );
    // Pressing Revert again shows the same result.
    assert_eq!(w.apply(&preview, "c-1").unwrap(), result);
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
}

#[test]
fn a_revert_that_could_write_nothing_is_an_error_and_records_nothing() {
    let (w, episode) = two_files();
    let preview = w.preview(json!({
        "kind": "file", "episode": episode, "path": "a.txt", "tree": "",
    }));
    block(&w, "a.txt");
    let (code, message) = w.refusal(
        "revert.apply",
        json!({
            "workspace": w.ws, "preview": preview["id"], "digest": preview["digest"],
            "retire": [], "change": "c-1",
        }),
    );
    // Which of the two depends on what the system says of the blocked name.
    assert!(code.starts_with("revert.refused.write"), "{code}");
    assert!(
        message.starts_with("LEMON could not write a.txt: "),
        "{message}"
    );
    assert!(message.ends_with(". Nothing was changed."), "{message}");
    assert_eq!(w.read("a.txt").unwrap(), "AGENT\n");
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        0
    );
    assert!(!w.host_root.join("revert").join("c-1.json").exists());
    // Once the file can be written the same change goes through.
    fs::remove_dir(w.path(&format!(".a.txt.lemonade-revert-{}", std::process::id()))).unwrap();
    let result = w.apply(&preview, "c-1").unwrap();
    assert_eq!(result["files"], json!(["a.txt"]));
    assert!(result.get("partial").is_none(), "{result}");
}

#[test]
fn what_the_recovery_left_alone_is_in_the_stored_result() {
    let (w, episode) = two_files();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    w.reverts.crash_after_files(1);
    assert!(w.apply(&preview, "c-crash").is_err());
    fs::write(w.path("b.txt"), "mine\n").unwrap();
    Reverts::new(&w.host_root).recover(&w.shared, w.clock.get() + 1000);
    assert_eq!(w.read("b.txt").unwrap(), "mine\n");
    // The tab repeats its change after the restart and gets the names.
    let again = w.apply(&preview, "c-crash").unwrap();
    assert_eq!(again["files"], json!(["a.txt"]));
    assert_eq!(again["partial"], json!(["b.txt"]));
    let (detail, code) = revert_event(&w);
    assert_eq!(detail["partial"], json!(["b.txt"]));
    assert_eq!(code["code"], "revert.summaryPartial");
    let stored: Value = w
        .shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row("SELECT result FROM reverts", [], |r| r.get::<_, String>(0))
                .unwrap())
        })
        .map(|t| serde_json::from_str(&t).unwrap())
        .unwrap();
    assert_eq!(stored["partial"], json!(["b.txt"]));
}

#[test]
fn many_files_left_alone_are_counted_after_the_first_three() {
    let w = World::new();
    w.prompt("s1", "Make files");
    for name in ["a", "b", "c", "d", "e", "f"] {
        w.put(&format!("{name}.txt"), "one\n");
        w.agent_edit("s1", &format!("{name}.txt"), Some("one\n"), "AGENT\n");
    }
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    for name in ["a", "b", "c", "d", "e"] {
        block(&w, &format!("{name}.txt"));
    }
    let result = w.apply(&preview, "c-1").unwrap();
    assert_eq!(result["partial"].as_array().unwrap().len(), 5);
    let (_, code) = revert_event(&w);
    assert_eq!(code["code"], "revert.summaryPartialMore");
    assert_eq!(code["args"]["paths"], "a.txt, b.txt, c.txt");
    assert_eq!(code["args"]["more"], 2);
}

#[test]
fn a_file_deleted_since_does_not_say_who_did_it() {
    let (w, episode) = two_files();
    fs::remove_file(w.path("a.txt")).unwrap();
    let preview = w.preview(json!({
        "kind": "file", "episode": episode, "path": "a.txt", "tree": "",
    }));
    let why = &preview["files"][0]["why"];
    assert_eq!(why["code"], "revert.why.deletedSince");
    assert_eq!(why["text"], "deleted since");
}

#[test]
fn one_line_is_a_line_and_several_are_lines() {
    for (over, said) in [
        (vec![(5, "PERSON 5")], "You saved line 5 at "),
        (
            vec![(5, "PERSON 5"), (6, "PERSON 6")],
            "You saved lines 5–6 at ",
        ),
    ] {
        let w = World::new();
        w.put("a.txt", &text(&[]));
        w.prompt("s1", "Change lines");
        let agent = text(&[(5, "AGENT 5"), (6, "AGENT 6"), (20, "AGENT 20")]);
        w.agent_edit("s1", "a.txt", Some(&text(&[])), &agent);
        w.stop("s1");
        let mut now = vec![(5, "AGENT 5"), (6, "AGENT 6"), (20, "AGENT 20")];
        for (at, line) in &over {
            now.iter_mut().find(|(n, _)| n == at).unwrap().1 = line;
        }
        w.person_save("a.txt", &text(&now));
        let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
        let sentence = preview["refusal"]["text"].as_str().unwrap();
        assert!(sentence.contains(said), "{sentence}");
        let effect = preview["ways"][0]["effect"]["text"].as_str().unwrap();
        let keeps = if over.len() == 1 {
            "keeps line 5 as it is now and undoes the 1 other change that nothing overlaps"
        } else {
            "keeps lines 5–6 as they are now and undoes the 1 other change that nothing overlaps"
        };
        assert_eq!(effect, keeps);
    }
}

#[test]
fn a_refusal_says_how_many_places_overlap() {
    let w = World::new();
    w.put("a.txt", &text(&[]));
    w.prompt("s1", "Change four lines");
    let agent = [
        (5, "AGENT 5"),
        (12, "AGENT 12"),
        (20, "AGENT 20"),
        (27, "AGENT 27"),
    ];
    w.agent_edit("s1", "a.txt", Some(&text(&[])), &text(&agent));
    w.stop("s1");
    w.person_save(
        "a.txt",
        &text(&[
            (5, "PERSON 5"),
            (12, "PERSON 12"),
            (20, "PERSON 20"),
            (27, "AGENT 27"),
        ]),
    );
    let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
    let refusal = &preview["refusal"];
    assert_eq!(refusal["code"], "revert.refused.laterEdit");
    assert_eq!(refusal["args"]["places"], 3, "{refusal}");
    assert!(
        refusal["text"]
            .as_str()
            .unwrap()
            .contains("You saved line 5, one of 3 places that overlap, at "),
        "{refusal}"
    );
    let effect = &preview["ways"][0]["effect"];
    assert_eq!(effect["args"]["places"], 3);
    assert_eq!(
        effect["text"],
        "keeps the 3 places that overlap as they are now and undoes the 1 other change that nothing overlaps"
    );
    // The way does what it says.
    let hunks = w.preview(preview["ways"][0]["target"].clone());
    w.apply(&hunks, "c-1").unwrap();
    assert_eq!(
        w.read("a.txt").unwrap(),
        text(&[(5, "PERSON 5"), (12, "PERSON 12"), (20, "PERSON 20")])
    );
}

#[test]
fn one_place_met_twice_counts_once() {
    // The agent changed line 5 before and after the person did: two of its series meet one place.
    let w = World::new();
    w.put("a.txt", &text(&[]));
    w.prompt("s1", "Change line 5 twice");
    let first = text(&[(5, "AGENT one"), (20, "AGENT 20")]);
    w.agent_edit("s1", "a.txt", Some(&text(&[])), &first);
    let saved = text(&[(5, "PERSON"), (20, "AGENT 20")]);
    w.person_save("a.txt", &saved);
    let last = text(&[(5, "AGENT two"), (20, "AGENT 20")]);
    w.agent_edit("s1", "a.txt", Some(&saved), &last);
    w.stop("s1");
    w.person_save("a.txt", &text(&[(5, "PERSON again"), (20, "AGENT 20")]));
    let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
    assert_eq!(preview["ok"], false);
    assert!(
        preview["refusal"]["args"].get("places").is_none(),
        "{preview}"
    );
}

#[test]
fn every_refusal_a_person_can_meet_has_a_code() {
    let (w, episode) = two_files();
    let ask = |target: Value| {
        w.refusal(
            "revert.preview",
            json!({ "workspace": w.ws, "target": target }),
        )
    };
    let said = |code: &str, text: &str| (code.to_owned(), text.to_owned());
    assert_eq!(
        ask(json!({ "kind": "edit", "event": 99999 })),
        said("revert.refused.unknownEdit", "Unknown edit.")
    );
    assert_eq!(
        ask(json!({ "kind": "file", "episode": episode, "path": "none.txt", "tree": "" })),
        said(
            "revert.refused.noFile",
            "There is nothing to undo: that change has no file."
        )
    );
    assert_eq!(
        ask(json!({ "kind": "episode", "episode": 99999 })),
        said(
            "changes.refused.unknownEpisode",
            "This work is not in the records."
        )
    );
    assert_eq!(
        ask(json!({ "kind": "session", "session": 99999 })),
        said(
            "changes.refused.unknownSession",
            "This conversation is not in the records."
        )
    );
    assert_eq!(
        ask(json!({ "kind": "run", "run": "cr-none" })),
        said(
            "changes.refused.unknownRun",
            "This task is not in the records."
        )
    );
    assert_eq!(
        w.refusal(
            "revert.preview",
            json!({ "workspace": "0000000000000000", "target": { "kind": "episode", "episode": 1 } })
        ),
        said("changes.refused.unknownWorkspace", "This project is not in the records.")
    );
    assert_eq!(
        w.refusal(
            "changes.file",
            json!({ "workspace": w.ws, "scope": { "episode": episode }, "path": "none.txt" })
        ),
        said(
            "changes.refused.notInScope",
            "The scope does not change that file."
        )
    );
    // Runs that nothing was applied of.
    plant_run(&w, "cr-1", None);
    assert_eq!(
        ask(json!({ "kind": "run", "run": "cr-1" })),
        said(
            "revert.refused.runNotApplied",
            "That task has not been applied, so there is nothing to undo."
        )
    );
    // The apply.
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let apply = |digest: &Value, change: &str| {
        w.refusal(
            "revert.apply",
            json!({ "workspace": w.ws, "preview": preview["id"], "digest": digest, "retire": [],
                    "change": change }),
        )
    };
    assert_eq!(
        apply(&json!("0000"), "c-1"),
        said("revert.refused.previewAgain", "Preview again.")
    );
    fs::write(w.path("a.txt"), "mine\n").unwrap();
    assert_eq!(
        apply(&preview["digest"], "c-2"),
        said(
            "revert.refused.moved",
            "Files changed since the preview: a.txt. Preview again."
        )
    );
}

#[test]
fn a_session_that_does_not_pause_is_refused_with_a_code() {
    let w = World::new();
    w.put("a.txt", "one\n");
    w.prompt("s1", "Still at work");
    w.agent_edit("s1", "a.txt", Some("one\n"), "AGENT\n");
    let preview = w.preview(json!({ "kind": "session", "session": w.session_id("s1") }));
    assert!(preview["pause"].is_object());
    let params = |change: &str| {
        json!({ "workspace": w.ws, "preview": preview["id"], "digest": preview["digest"],
                "retire": [], "change": change })
    };
    assert_eq!(
        w.refusal("revert.apply", params("c-1")),
        (
            "revert.refused.noPause".to_owned(),
            "LEMON cannot pause Claude Code here. Nothing was written.".to_owned()
        )
    );
    w.reverts.set_pauser(Arc::new(
        |_: i64, _: &str, _: std::time::Duration| -> Result<(), String> { Err("late".into()) },
    ));
    assert_eq!(
        w.refusal("revert.apply", params("c-2")),
        (
            "revert.refused.noSafePoint".to_owned(),
            "Claude Code did not reach a safe point to pause. Nothing was written.".to_owned()
        )
    );
    assert_eq!(
        w.call("revert.apply", params("c-3")).unwrap_err().kind,
        ErrorKind::Stale
    );
    assert_eq!(w.read("a.txt").unwrap(), "AGENT\n");
}

/// A Run of this workspace, applied when `applied` says with what.
fn plant_run(w: &World, id: &str, applied: Option<Value>) {
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base,
                       verify, state, stage, block, hold, interrupted, merge, verification,
                       disposition, applied, successor, created_at, updated_at, last_event, seq)
                     VALUES (?1, 1, ?2, 'Orders report', 'task', 'x', ?3, 'npm test', 'approved',
                       'done', NULL, 0, 0, '{}', NULL, NULL, ?4, NULL, ?5, ?5, 0, 1)",
                    params![
                        id,
                        w.ws,
                        json!({ "head": "9c41e2a", "commit": "9c41e2a", "dirty": false,
                                "digest": "d", "branch": "main" })
                        .to_string(),
                        applied.map(|v| v.to_string()),
                        T0
                    ],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
}

/// Run #1, applied: Claude Code (a) made `bin/orders.js`, Codex (b) made `src/csv.js`, and both
/// changed `src/sum.js`. The agents worked in worktrees that are gone; LEMON's own session `Run
/// #1` wrote the files to the main folder.
fn applied_run() -> (World, &'static str) {
    let w = World::new();
    let id = "cr-1";
    w.put("src/sum.js", "one\ntwo\n");
    let event = |agent: &str, actor: &str, tree: &str, edits: &[(&str, Option<&str>, &str)]| {
        w.prompt(agent, "Write the orders report");
        for (path, before, after) in edits {
            let edit = w.tree_edit(agent, tree, path, *before, Some(after));
            w.shared
                .with(|j| {
                    let c = j.db_for_tests();
                    c.execute(
                        "INSERT INTO steps(workspace, session, episode, at, kind, text, provenance,
                           source, kind_by, events, seq)
                         SELECT workspace, session, episode, at, 'create', ?2, 'claim', 'text',
                           'rule', json_array(id), id FROM events WHERE id=?1",
                        params![edit, format!("Write {path}")],
                    )
                    .unwrap();
                    c.execute(
                        "UPDATE events SET step=?2, actor=?3 WHERE id=?1",
                        params![edit, c.last_insert_rowid(), actor],
                    )
                    .unwrap();
                    Ok(())
                })
                .unwrap();
        }
        w.stop(agent);
        let session = w.session_id(agent);
        w.shared
            .with(|j| {
                j.db_for_tests()
                    .execute(
                        "UPDATE sessions SET run=?2, actor=?3, tool=?3, tree=?4, branch=?5
                         WHERE id=?1",
                        params![session, id, actor, tree, format!("lemonade/{agent}")],
                    )
                    .unwrap();
                Ok(())
            })
            .unwrap();
        session
    };
    let a = event(
        "run-1-a",
        "claude-code",
        "../wt-a",
        &[
            ("bin/orders.js", None, "a\n"),
            ("src/sum.js", Some("one\ntwo\n"), "ONE\ntwo\n"),
        ],
    );
    let b = event(
        "run-1-b",
        "codex",
        "../wt-b",
        &[
            ("src/csv.js", None, "b\n"),
            ("src/sum.js", Some("one\ntwo\n"), "one\nTWO\n"),
        ],
    );
    for name in ["wt-a", "wt-b"] {
        fs::remove_dir_all(w.main.parent().unwrap().join(name)).unwrap();
    }
    // The apply's own session and episode.
    w.prompt("apply", "Task #1 applied");
    let (session, episode) = (w.session_id("apply"), w.episode_id("apply", 1));
    w.plant_edit(
        (session, episode),
        "claude-code",
        "",
        "bin/orders.js",
        None,
        Some("a\n"),
    );
    w.plant_edit(
        (session, episode),
        "codex",
        "",
        "src/csv.js",
        None,
        Some("b\n"),
    );
    w.plant_edit(
        (session, episode),
        "other",
        "",
        "src/sum.js",
        Some("one\ntwo\n"),
        Some("ONE\nTWO\n"),
    );
    w.stop("apply");
    plant_run(
        &w,
        id,
        Some(
            json!({ "files": ["bin/orders.js", "src/csv.js", "src/sum.js"], "at": T0,
                     "change": "c", "episode": episode }),
        ),
    );
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            c.execute(
                "UPDATE sessions SET run=?2, actor='other', tool='LEMON Run', branch=NULL
                 WHERE id=?1",
                params![session, id],
            )
            .unwrap();
            for (letter, tool, session, paths) in [
                ("a", "claude-code", a, ["bin/orders.js", "src/sum.js"]),
                ("b", "codex", b, ["src/csv.js", "src/sum.js"]),
            ] {
                let changes: Vec<Value> = paths
                    .iter()
                    .map(|p| json!({ "path": p, "status": "added", "added": 1, "removed": 0 }))
                    .collect();
                c.execute(
                    "INSERT INTO coderun_agents(run, id, letter, tool, worktree, branch, state,
                       attempts, session, result)
                     VALUES (?1, ?2, ?2, ?3, 'gone', ?4, 'done', 1, ?5, ?6)",
                    params![
                        id,
                        letter,
                        tool,
                        format!("lemonade/run-1-{letter}"),
                        session,
                        json!({ "commit": "c", "files": 2, "added": 2, "removed": 0,
                                "changes": changes })
                        .to_string()
                    ],
                )
                .unwrap();
            }
            Ok(())
        })
        .unwrap();
    (w, id)
}

#[test]
fn a_whole_run_is_said_to_be_of_its_agents_and_on_the_branch_it_was_applied_to() {
    let (w, id) = applied_run();
    let preview = w.preview(json!({ "kind": "run", "run": id }));
    assert_eq!(preview["ok"], true, "{preview}");
    let about = &preview["about"];
    assert_eq!(about["actors"], json!(["claude-code", "codex"]), "{about}");
    assert_eq!(about["branch"], "main", "{about}");
    let row = |path: &str| {
        preview["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == path)
            .unwrap()
            .clone()
    };
    let orders = row("bin/orders.js");
    assert_eq!(orders["why"]["code"], "revert.why.createdBy");
    assert_eq!(orders["why"]["text"], "created by Claude Code");
    assert_eq!(
        orders["by"],
        json!([{ "actor": "claude-code", "step": "Write bin/orders.js" }])
    );
    assert_eq!(row("src/csv.js")["why"]["text"], "created by Codex");
    let sum = row("src/sum.js");
    assert_eq!(sum["why"]["code"], "revert.why.edited");
    assert_eq!(
        sum["by"],
        json!([
            { "actor": "claude-code", "step": "Write src/sum.js" },
            { "actor": "codex", "step": "Write src/sum.js" },
        ])
    );
    let by = |p: &Value| -> Vec<Value> {
        let files = p["files"].as_array().unwrap();
        files.iter().map(|f| f["by"].clone()).collect()
    };
    // The agents said what they write before they wrote it. An approval and the end of the work
    // that stand between in the timeline are not the step the edits were made in.
    let approval = r#"{"code":"steps.fact.allowedByRule","args":{}}"#;
    for (kind, text, code) in [
        ("progress", "Allowed by rule: **", Some(approval)),
        ("done", "All done", None),
    ] {
        w.shared
            .with(|j| {
                let c = j.db_for_tests();
                c.execute(
                    "INSERT INTO steps(workspace, session, episode, at, kind, text, text_code,
                       provenance, source, kind_by, seq)
                     SELECT workspace, session, episode, at, ?1, ?2, ?3, '\"fact\"', 'event',
                       'lemon', id - 1 FROM events WHERE kind='edit' ORDER BY id LIMIT 1",
                    params![kind, text, code],
                )
                .unwrap();
                c.execute(
                    "UPDATE events SET step=?1 WHERE kind='edit' AND step IS NOT NULL",
                    [c.last_insert_rowid()],
                )
                .unwrap();
                c.execute(
                    "UPDATE steps SET seq=json_extract(events, '$[0]') - 1 WHERE source='text'",
                    [],
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
        let again = w.preview(json!({ "kind": "run", "run": id }));
        assert_eq!(by(&again), by(&preview), "{text}: {again}");
    }
    // One file of the Run names its own agent only.
    let one = w.preview(json!({ "kind": "file", "run": id, "path": "src/csv.js", "tree": "" }));
    assert_eq!(one["about"]["actors"], json!(["codex"]), "{one}");
    // Other targets say nothing new.
    let (w, episode) = two_files();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert!(preview["files"][0].get("by").is_none());
}

/// Another program holds a file for a moment, or for good.
#[test]
fn a_held_file_is_tried_again_before_it_counts_as_left_alone() {
    let (w, episode) = two_files();
    let target = json!({ "kind": "episode", "episode": episode });
    let preview = w.preview(target.clone());
    let busy = std::io::ErrorKind::ResourceBusy;
    w.reverts.fail_tries("a.txt", busy, usize::MAX);
    w.reverts.fail_tries("b.txt", busy, 3);
    let result = w.apply(&preview, "c-held").unwrap();
    assert_eq!(result["partial"], json!(["a.txt"]), "{result}");
    assert_eq!(result["files"], json!(["b.txt"]));
    assert_eq!(
        w.read("a.txt").unwrap(),
        "AGENT
"
    );
}

/// The record of a revert stayed when its rows were stored. The next host takes only the record away:
/// the person may have undone the revert by then.
#[test]
fn the_recovery_does_not_repeat_a_revert_that_is_stored() {
    let (w, episode) = two_files();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    w.reverts.crash_after_files(1);
    assert!(w.apply(&preview, "c-crash").is_err());
    let record = w.host_root.join("revert/c-crash.json");
    let kept = fs::read(&record).unwrap();
    let next = Reverts::new(&w.host_root);
    next.recover(&w.shared, w.clock.get() + 1000);
    assert!(!record.exists());
    let reverted = w.read("a.txt").unwrap();
    assert_ne!(
        reverted,
        "AGENT
"
    );
    for path in ["a.txt", "b.txt"] {
        fs::write(
            w.path(path),
            "AGENT
",
        )
        .unwrap();
    }
    fs::write(&record, kept).unwrap();
    next.recover(&w.shared, w.clock.get() + 2000);
    assert!(!record.exists());
    assert_eq!(
        w.read("a.txt").unwrap(),
        "AGENT
"
    );
    assert_eq!(
        w.read("b.txt").unwrap(),
        "AGENT
"
    );
}

/// Somebody saves a file after the recheck, while another program holds it: the save stays.
#[test]
fn a_file_saved_right_before_the_write_is_not_reverted() {
    let (w, episode) = two_files();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    for path in ["a.txt", "b.txt"] {
        let full = w.path(path);
        w.reverts
            .busy_while(path, move || fs::write(&full, "mine\n").unwrap());
    }
    let refused = w.apply(&preview, "c-late").unwrap_err();
    assert_eq!(refused.coded.unwrap().code, "revert.refused.moved");
    for path in ["a.txt", "b.txt"] {
        assert_eq!(w.read(path).unwrap(), "mine\n");
    }
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        0
    );
}
