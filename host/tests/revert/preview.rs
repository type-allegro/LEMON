//! What a preview says (docs/extension.md sections 13.5 and 13.7): refusals and their ways
//! forward, the `hunks` target, `also`, and the other targets.
use super::support::*;
use lemon_host::api::ErrorKind;
use rusqlite::params;
use serde_json::{Value, json};

fn lines(prefix: &str, n: usize) -> String {
    (1..=n).map(|i| format!("{prefix}{i}\n")).collect()
}

fn clock(at: i64) -> String {
    let secs = at.div_euclid(1000).rem_euclid(86_400);
    format!("{:02}:{:02} UTC", secs / 3600, secs % 3600 / 60)
}

/// Episode #n: the agent added an import line and changed line 5 of add.ts, and created
/// limits.ts; later the person changed the same line 5 (now line 6).
fn conflicting() -> (World, i64, i64) {
    let w = World::new();
    let original = lines("const line", 10);
    w.put("src/commands/add.ts", &original);
    w.prompt("s1", "Add monthly budget limits");
    let agent = format!(
        "import {{ x }} from 'y';\n{}",
        original
            .replace("const line5;\n", "AGENT five\n")
            .replace("const line5\n", "AGENT five\n")
    );
    // The lines are `const line1\n` ... so line 5 is `const line5\n`.
    let agent = agent.replace("const line5\n", "AGENT five\n");
    w.agent_edit("s1", "src/commands/add.ts", Some(&original), &agent);
    w.agent_edit(
        "s1",
        "src/budget/limits.ts",
        None,
        "export const limits = 1;\n",
    );
    w.stop("s1");
    let saved_at = w.clock.get() + 1000;
    let person = agent.replace("AGENT five\n", "PERSON five\n");
    w.person_save("src/commands/add.ts", &person);
    let episode = w.episode_id("s1", 1);
    (w, episode, saved_at)
}

#[test]
fn a_later_edit_of_the_same_lines_refuses_the_file_and_offers_ways_forward() {
    let (w, episode, saved_at) = conflicting();
    let number = w.episode_number(episode);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], false);
    let refusal = &preview["refusal"];
    assert_eq!(refusal["code"], "revert.refused.laterEdit");
    assert_eq!(refusal["args"]["path"], "src/commands/add.ts");
    assert_eq!(refusal["args"]["lines"], "6");
    assert_eq!(refusal["args"]["by"], "You");
    assert_eq!(refusal["args"]["number"], number);
    // The moment is Unix milliseconds for the UI to write in the person's time zone; the English
    // text keeps its UTC clock for logs and the CLI.
    assert_eq!(refusal["args"]["time"], saved_at);
    assert!(refusal["args"].get("at").is_none());
    assert_eq!(
        refusal["text"],
        format!(
            "Refused: src/commands/add.ts changed after episode #{number}. You saved line 6 at {}. Reverting the file now would also remove your edit, so LEMON stopped before writing anything. Nothing was changed.",
            clock(saved_at)
        )
    );
    // The rows: one refused with both sides, one that would be deleted.
    let rows = preview["files"].as_array().unwrap();
    let add = rows
        .iter()
        .find(|f| f["path"] == "src/commands/add.ts")
        .unwrap();
    assert_eq!(add["action"], "refused");
    assert_eq!(add["result"], Value::Null);
    assert_eq!(add["why"]["code"], "revert.why.changedSince");
    assert_eq!(add["why"]["args"]["time"], saved_at);
    assert_eq!(
        add["why"]["text"],
        format!("you changed it at {}", clock(saved_at))
    );
    let conflict = &add["conflict"];
    assert_eq!(conflict["left"]["label"]["code"], "revert.conflict.left");
    assert!(conflict["left"]["label"]["args"]["time"].is_i64());
    assert_eq!(conflict["right"]["label"]["args"]["time"], saved_at);
    assert_eq!(
        conflict["right"]["label"]["code"],
        "revert.conflict.nowSave"
    );
    let left: Vec<&str> = conflict["left"]["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l.as_str().unwrap())
        .collect();
    let right: Vec<&str> = conflict["right"]["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l.as_str().unwrap())
        .collect();
    assert!(left.contains(&"AGENT five"), "{left:?}");
    assert!(right.contains(&"PERSON five"), "{right:?}");
    assert!(!right.contains(&"AGENT five"));
    let limits = rows
        .iter()
        .find(|f| f["path"] == "src/budget/limits.ts")
        .unwrap();
    assert_eq!(limits["action"], "delete");
    // The ways forward.
    let ways = preview["ways"].as_array().unwrap();
    assert_eq!(ways.len(), 3, "{ways:?}");
    assert_eq!(ways[0]["label"]["code"], "revert.way.others");
    assert_eq!(ways[0]["label"]["text"], "Revert the other 1 file…");
    assert_eq!(
        ways[0]["target"],
        json!({ "kind": "files", "episode": episode, "paths": ["src/budget/limits.ts"], "tree": "" })
    );
    assert_eq!(ways[1]["label"]["code"], "revert.way.hunks");
    assert_eq!(
        ways[1]["label"]["text"],
        format!("Revert only #{number}'s lines in src/commands/add.ts…")
    );
    assert_eq!(
        ways[1]["target"],
        json!({ "kind": "hunks", "episode": episode, "path": "src/commands/add.ts", "tree": "" })
    );
    assert_eq!(ways[2]["label"]["code"], "revert.way.again");
    assert_eq!(ways[2]["target"], Value::Null);
    // A refused preview cannot be applied, and nothing was written.
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Invalid);
    assert!(w.path("src/budget/limits.ts").exists());

    // Way 1: the other files, with their own preview.
    let others = w.preview(ways[0]["target"].clone());
    assert_eq!(others["ok"], true);
    // Way 2: only the lines nothing overlaps; the person's line stays.
    let hunks = w.preview(ways[1]["target"].clone());
    assert_eq!(hunks["ok"], true, "{hunks}");
    assert_eq!(hunks["files"].as_array().unwrap().len(), 1);
    assert_eq!(hunks["files"][0]["action"], "restore");
    w.apply(&hunks, "c-hunks").unwrap();
    let now = w.read("src/commands/add.ts").unwrap();
    assert!(!now.contains("import { x }"), "the import line is reverted");
    assert!(now.contains("PERSON five"), "the person's line is kept");
    assert!(w.path("src/budget/limits.ts").exists());
    // The rest can then be reverted as the first way said: the other file only.
    let rest = w.preview(ways[0]["target"].clone());
    assert_eq!(rest["ok"], true);
    w.apply(&rest, "c-others").unwrap();
    assert!(!w.path("src/budget/limits.ts").exists());
}

#[test]
fn a_hunks_target_with_nothing_that_no_later_change_overlaps_has_nothing_to_do() {
    let w = World::new();
    w.put("a.txt", "one\ntwo\nthree\n");
    w.prompt("s1", "Change two");
    w.agent_edit(
        "s1",
        "a.txt",
        Some("one\ntwo\nthree\n"),
        "one\nAGENT\nthree\n",
    );
    w.person_save("a.txt", "one\nPERSON\nthree\n");
    let episode = w.episode_id("s1", 1);
    let preview =
        w.preview(json!({ "kind": "hunks", "episode": episode, "path": "a.txt", "tree": "" }));
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["refusal"]["code"], "revert.refused.nothing");
    // It writes nothing, so it lists nothing; and it does not say that nothing of the change is left.
    assert_eq!(preview["files"], json!([]));
    assert_eq!(preview["also"], json!([]));
    assert_eq!(w.read("a.txt").as_deref(), Some("one\nPERSON\nthree\n"));
}

#[test]
fn a_created_file_the_person_edited_since_is_refused() {
    let w = World::new();
    w.prompt("s1", "Create it");
    w.agent_edit("s1", "b.txt", None, "agent\n");
    w.person_save("b.txt", "agent\nmine\n");
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["files"][0]["action"], "refused");
    assert_eq!(preview["refusal"]["code"], "revert.refused.laterEdit");
    // Only "preview again" is left: nothing of it can be reverted by lines.
    let ways = preview["ways"].as_array().unwrap();
    assert_eq!(ways.len(), 1);
    assert_eq!(ways[0]["label"]["code"], "revert.way.again");
}

#[test]
fn several_refused_files_are_named_in_one_refusal() {
    let w = World::new();
    w.put("a.txt", "1\n2\n3\n");
    w.put("b.txt", "1\n2\n3\n");
    w.prompt("s1", "Two files");
    w.agent_edit("s1", "a.txt", Some("1\n2\n3\n"), "1\nA\n3\n");
    w.agent_edit("s1", "b.txt", Some("1\n2\n3\n"), "1\nB\n3\n");
    w.person_save("a.txt", "1\nmine a\n3\n");
    w.person_save("b.txt", "1\nmine b\n3\n");
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["refusal"]["code"], "revert.refused.several");
    assert_eq!(preview["refusal"]["args"]["more"], 1);
    assert!(
        preview["refusal"]["text"]
            .as_str()
            .unwrap()
            .ends_with(" 1 more file also changed. Nothing was changed."),
        "{}",
        preview["refusal"]["text"]
    );
    // No other file is left, so there is no "revert the others".
    let codes: Vec<&str> = preview["ways"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["label"]["code"].as_str().unwrap())
        .collect();
    assert!(!codes.contains(&"revert.way.others"), "{codes:?}");
}

#[test]
fn one_edit_is_reverted_and_a_later_unrelated_edit_stays() {
    let w = World::new();
    let base = lines("l", 12);
    w.put("a.txt", &base);
    w.prompt("s1", "First");
    let first = base.replace("l2\n", "E1\n");
    w.agent_edit("s1", "a.txt", Some(&base), &first);
    let e1 = w.count("SELECT MAX(id) FROM events WHERE kind='edit'");
    w.prompt("s1", "Second");
    let second = first.replace("l10\n", "E2\n");
    w.agent_edit("s1", "a.txt", Some(&first), &second);
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "edit", "event": e1 }));
    assert_eq!(preview["ok"], true, "{preview}");
    assert_eq!(preview["title"]["code"], "revert.title.edit");
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read("a.txt").unwrap(), base.replace("l10\n", "E2\n"));
    // Nothing is left of the first episode in the file: it was reverted already.
    let again = w.preview(json!({
        "kind": "file", "episode": w.episode_id("s1", 1), "path": "a.txt", "tree": "",
    }));
    assert_eq!(again["ok"], false);
    assert_eq!(again["files"], json!([]));
    assert_eq!(again["refusal"]["code"], "revert.refused.reverted");
}

#[test]
fn a_session_target_reverts_every_episode_and_leaves_what_was_not_its_own() {
    let w = World::new();
    w.put("a.txt", "a\n");
    w.prompt("s1", "First task");
    w.agent_edit("s1", "a.txt", Some("a\n"), "a\n1\n");
    w.prompt("s1", "Second task");
    w.agent_edit("s1", "b.txt", None, "b\n");
    w.stop("s1");
    w.put("README.md", "someone else's\n");
    let session = w.session_id("s1");
    let preview = w.preview(json!({ "kind": "session", "session": session }));
    assert_eq!(preview["title"]["code"], "revert.title.session");
    assert_eq!(preview["title"]["text"], "Revert session: First task");
    assert_eq!(preview["files"].as_array().unwrap().len(), 2);
    let applied = w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read("a.txt").as_deref(), Some("a\n"));
    assert_eq!(w.read("b.txt"), None);
    assert_eq!(w.read("README.md").as_deref(), Some("someone else's\n"));
    assert_eq!(applied["files"].as_array().unwrap().len(), 2);
    assert_eq!(
        w.count("SELECT COUNT(*) FROM episodes WHERE actor='person' AND title='Revert session: First task'"),
        1
    );
}

#[test]
fn the_assumption_of_the_episode_is_offered_checked_and_retired_when_asked() {
    let w = World::new();
    w.prompt("s1", "Limits");
    let assumed = w.plant_assumption("s1", "limits.reset", "Limits reset on the 1st, local time");
    let confirmed = w.plant_assumption("s1", "limits.scope", "Per category");
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "UPDATE decisions SET status='confirmed' WHERE id=?1",
                    params![confirmed],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    w.agent_edit("s1", "a.ts", None, "a\n");
    let episode = w.episode_id("s1", 1);
    let number = w.episode_number(episode);
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let also = preview["also"].as_array().unwrap();
    let retire: Vec<&Value> = also.iter().filter(|a| a["kind"] == "retire").collect();
    assert_eq!(
        retire.len(),
        1,
        "a confirmed decision is not offered: {also:?}"
    );
    assert_eq!(retire[0]["decision"], assumed);
    assert_eq!(retire[0]["checked"], true);
    assert_eq!(retire[0]["text"]["code"], "revert.also.retire");
    assert_eq!(
        retire[0]["text"]["text"],
        format!("Retire the assumption made in #{number}: \"Limits reset on the 1st, local time\"")
    );
    let last = also.last().unwrap();
    assert_eq!(last["text"]["code"], "revert.also.recorded");
    assert_eq!(
        last["text"]["text"],
        format!(
            "The revert is recorded as your change, linked to #{number}, so it can be reverted too."
        )
    );
    w.apply(&preview, "c-1").unwrap();
    let status = |id: i64| -> String {
        w.shared
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row("SELECT status FROM decisions WHERE id=?1", [id], |r| {
                        r.get(0)
                    })
                    .unwrap())
            })
            .unwrap()
    };
    assert_eq!(status(assumed), "retired");
    assert_eq!(status(confirmed), "confirmed");
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='decision' AND json_extract(detail,'$.action')='retired'"),
        1
    );
}

/// The refused revert writes nothing, so it says nothing of what follows one (RV26).
#[test]
fn a_refused_preview_records_and_retires_nothing() {
    let w = World::new();
    w.put("a.ts", "one\n");
    w.prompt("s1", "Limits");
    w.plant_assumption("s1", "limits.reset", "On the 1st");
    w.agent_edit("s1", "a.ts", Some("one\n"), "two\n");
    w.stop("s1");
    let target = json!({ "kind": "episode", "episode": w.episode_id("s1", 1) });
    let codes = |ok: bool| -> Vec<Value> {
        let preview = w.preview(target.clone());
        assert_eq!(preview["ok"], ok, "{preview:#}");
        let also = preview["also"].as_array().unwrap().iter();
        also.map(|a| a["text"]["code"].clone()).collect()
    };
    assert_eq!(codes(true), ["revert.also.retire", "revert.also.recorded"]);
    w.person_save("a.ts", "mine\n");
    assert_eq!(codes(false), Vec::<Value>::new());
}

#[test]
fn an_assumption_stays_when_the_person_unchecks_it() {
    let w = World::new();
    w.prompt("s1", "Limits");
    let assumed = w.plant_assumption("s1", "k", "v");
    w.agent_edit("s1", "a.ts", None, "a\n");
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
    let applied = w
        .call(
            "revert.apply",
            json!({
                "workspace": w.ws, "preview": preview["id"], "digest": preview["digest"],
                "retire": [], "change": "c-1",
            }),
        )
        .unwrap();
    let episode = applied["episode"].as_i64().unwrap();
    // The answer has the number the tab says, and not only the ID (section 3.1).
    let number: i64 = w
        .shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row("SELECT number FROM episodes WHERE id=?1", [episode], |r| {
                    r.get(0)
                })
                .unwrap())
        })
        .unwrap();
    assert_eq!(applied["number"], number);
    let status: String = w
        .shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row("SELECT status FROM decisions WHERE id=?1", [assumed], |r| {
                    r.get(0)
                })
                .unwrap())
        })
        .unwrap();
    assert_eq!(status, "assumption");
}

#[test]
fn a_removed_dependency_is_named_and_stays_installed_until_the_person_installs() {
    let w = World::new();
    let before = "{\n  \"name\": \"x\",\n  \"dependencies\": {}\n}\n";
    let after =
        "{\n  \"name\": \"x\",\n  \"dependencies\": {\n    \"date-fns\": \"4.0.0\"\n  }\n}\n";
    w.put("package.json", before);
    w.put("package-lock.json", "a\n");
    w.prompt("s1", "Add date-fns");
    w.agent_edit("s1", "package.json", Some(before), after);
    w.agent_edit(
        "s1",
        "package-lock.json",
        Some("a\n"),
        &format!("a\n{}", lines("lock", 12)),
    );
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
    let rows = preview["files"].as_array().unwrap();
    let pkg = rows.iter().find(|f| f["path"] == "package.json").unwrap();
    assert_eq!(pkg["why"]["code"], "revert.why.dependencyRemoved");
    assert_eq!(pkg["why"]["text"], "date-fns removed");
    let lock = rows
        .iter()
        .find(|f| f["path"] == "package-lock.json")
        .unwrap();
    assert_eq!(lock["why"]["text"], "12 lines removed");
    let notes: Vec<&str> = preview["also"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["kind"] == "note")
        .map(|a| a["text"]["text"].as_str().unwrap())
        .collect();
    assert!(
        notes.contains(&"node_modules/date-fns stays installed until you run npm install."),
        "{notes:?}"
    );
}

#[test]
fn a_run_target_reverts_what_the_run_applied() {
    let w = World::new();
    w.put("src/csv.ts", "old\n");
    w.prompt("run-apply", "Run #7 applied");
    w.agent_edit("run-apply", "src/csv.ts", Some("old\n"), "new\n");
    let episode = w.episode_id("run-apply", 1);
    let insert = |applied: &str| {
        w.shared
            .with(|j| {
                j.db_for_tests()
                    .execute(
                        "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base,
                           verify, state, stage, block, hold, interrupted, merge, verification,
                           disposition, applied, successor, created_at, updated_at, last_event, seq)
                         VALUES ('cr-7', 7, ?1, 'Fix CSV import dates', 't', 'x', '{}', NULL,
                           'approved', 'apply', NULL, 0, 0, '{}', NULL, NULL, ?2, NULL, 0, 0, 0, 1)",
                        params![w.ws, applied],
                    )
                    .unwrap();
                Ok(())
            })
            .unwrap();
    };
    // Not applied yet: nothing to revert.
    insert("null");
    let error = w
        .call(
            "revert.preview",
            json!({ "workspace": w.ws, "target": { "kind": "run", "run": "cr-7" } }),
        )
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Invalid);
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "UPDATE coderuns SET applied=?1 WHERE id='cr-7'",
                    params![json!({ "files": ["src/csv.ts"], "at": 1, "change": "x", "episode": episode }).to_string()],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    let preview = w.preview(json!({ "kind": "run", "run": "cr-7" }));
    assert_eq!(
        preview["title"]["text"],
        "Revert Run #7: Fix CSV import dates"
    );
    assert_eq!(preview["ok"], true);
    w.stop("run-apply");
    let preview = w.preview(json!({ "kind": "run", "run": "cr-7" }));
    w.apply(&preview, "c-run").unwrap();
    assert_eq!(w.read("src/csv.ts").as_deref(), Some("old\n"));
    let same_scope = w.list(json!({ "run": "cr-7" }));
    assert_eq!(same_scope["files"][0]["path"], "src/csv.ts");
}

#[test]
fn bad_targets_are_refused() {
    let w = World::new();
    w.prompt("s1", "x");
    w.agent_edit("s1", "a.txt", None, "a\n");
    let ask = |target: Value| {
        w.call(
            "revert.preview",
            json!({ "workspace": w.ws, "target": target }),
        )
        .unwrap_err()
    };
    for target in [
        json!({}),
        json!({ "kind": "nope" }),
        json!({ "kind": "edit" }),
        json!({ "kind": "edit", "event": 1, "extra": 2 }),
        json!({ "kind": "file", "path": "a.txt", "tree": "" }),
        json!({ "kind": "file", "episode": 1, "session": 1, "path": "a.txt", "tree": "" }),
        json!({ "kind": "file", "episode": 1, "path": "../a.txt", "tree": "" }),
        json!({ "kind": "files", "episode": 1, "paths": [], "tree": "" }),
        json!({ "kind": "run", "run": "bad id" }),
        json!("episode"),
    ] {
        assert_eq!(ask(target.clone()).kind, ErrorKind::Invalid, "{target}");
    }
    assert_eq!(
        ask(json!({ "kind": "edit", "event": 99999 })).kind,
        ErrorKind::NotFound
    );
    assert_eq!(
        ask(json!({ "kind": "episode", "episode": 99999 })).kind,
        ErrorKind::NotFound
    );
    assert_eq!(
        ask(json!({ "kind": "run", "run": "cr-none" })).kind,
        ErrorKind::NotFound
    );
    let w2 = w
        .call(
            "revert.preview",
            json!({ "workspace": "0000000000000000", "target": { "kind": "episode", "episode": 1 } }),
        )
        .unwrap_err();
    assert_eq!(w2.kind, ErrorKind::NotFound);
    let unknown = w
        .call(
            "revert.preview",
            json!({ "workspace": w.ws, "target": {}, "x": 1 }),
        )
        .unwrap_err();
    assert_eq!(unknown.kind, ErrorKind::Invalid);
}

#[test]
fn a_preview_says_who_made_the_change_when_and_where() {
    let (w, episode, saved_at) = conflicting();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let about = &preview["about"];
    // The agent that made the episode's edits, once; the person's later save is not part of it.
    assert_eq!(about["actors"], json!(["claude-code"]), "{preview}");
    let at = about["at"].as_i64().unwrap();
    assert!(
        at < saved_at,
        "the newest edit of the episode, not the later save"
    );
    assert!(at > 0);
    // The folder the change was made in, by its name.
    let folder = w.main.file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!(about["workspace"], folder);
    assert!(about.get("branch").is_some());
}

#[test]
fn a_session_preview_names_the_agent_of_its_edits_once() {
    let (w, _, _) = conflicting();
    let session = w.session_id("s1");
    let preview = w.preview(json!({ "kind": "session", "session": session }));
    assert_eq!(
        preview["about"]["actors"],
        json!(["claude-code"]),
        "{preview}"
    );
}
