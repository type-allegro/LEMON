//! The facts and rules of section 9.4, plan and `journal.since` as `catch_up` stores them from
//! the events the hooks reported.
use crate::support::*;
use lemonade_host::steps::{self, Draft, PlanItem, Provenance};
use serde_json::{Value, json};

fn by_source<'a>(steps: &'a [Value], source: &str) -> Vec<&'a Value> {
    steps.iter().filter(|s| s["source"] == source).collect()
}

#[test]
fn a_check_that_fails_then_passes_after_edits_gives_fixed_and_one_fact_per_result() {
    let mut r = Repo::new();
    r.prompt("Make the tests pass");
    r.command("cd app && npm test", 1);
    r.edit("src/a.ts", "export const a = 2;\n");
    r.edit("src/b.ts", "export const b = 2;\n");
    r.command("npm test", 0);
    let steps = r.steps();
    let fixed = by_source(&steps, "rule:fixed");
    assert_eq!(fixed.len(), 1);
    assert_eq!(fixed[0]["kind"], "fixed");
    assert_eq!(fixed[0]["provenance"], "inference");
    assert_eq!(fixed[0]["kindBy"], "lemon");
    assert_eq!(
        fixed[0]["text"],
        "Fixed: npm test passes after editing 2 files (src/a.ts, src/b.ts)"
    );
    assert_eq!(fixed[0]["textCode"]["code"], "steps.fixed");
    assert_eq!(fixed[0]["textCode"]["args"]["count"], 2);
    assert_eq!(fixed[0]["events"].as_array().unwrap().len(), 4);
    // The pass is stated once, by its fact: no `Verified by` line repeats it (section 9.4).
    assert!(by_source(&steps, "rule:verified").is_empty());
    let facts: Vec<_> = steps
        .iter()
        .filter(|s| s["provenance"] == "fact")
        .map(|s| s["text"].as_str().unwrap())
        .collect();
    assert_eq!(facts, ["npm test failed (exit 1)", "npm test passed"]);
    // The fixed step belongs to the episode of the instruction.
    assert_eq!(fixed[0]["episode"], json!(r.episodes()[0]));
}

#[test]
fn a_new_instruction_ends_the_episode_before_it_and_unverified_fires_once() {
    let mut r = Repo::new();
    r.prompt("Change a.ts");
    r.edit("src/a.ts", "export const a = 3;\n");
    assert!(by_source(&r.steps(), "rule:unverified").is_empty());
    r.prompt("Now something else");
    let steps = r.steps();
    let found = by_source(&steps, "rule:unverified");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["kind"], "next");
    assert_eq!(
        found[0]["text"],
        "Not verified: no check ran after the last edit"
    );
    assert_eq!(found[0]["episode"], json!(r.episodes()[0]));
    r.read("src/b.ts");
    run_again(&r);
    assert_eq!(by_source(&r.steps(), "rule:unverified").len(), 1);
}

/// Codex was killed before its first edit and went on: its process counted as gone meanwhile. Nothing
/// in its transcript marks the end of the turn, which the next instruction tells.
#[test]
fn an_edit_after_an_end_that_was_none_is_not_verified_either() {
    let mut r = Repo::new();
    r.prompt("Change a.ts");
    r.end();
    r.start();
    r.edit("src/a.ts", "export const a = 3;\n");
    let began = r.prompt("Now something else");
    let steps = r.steps();
    let found = by_source(&steps, "rule:unverified");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["episode"], json!(r.episodes()[0]));
    assert_eq!(found[0]["at"], began);
}

fn run_again(r: &Repo) {
    for e in r.episodes() {
        steps::rules::run(r.j.db_for_tests(), e).unwrap();
    }
}

#[test]
fn the_end_of_the_turn_ends_the_episode_too() {
    let mut r = Repo::new();
    r.prompt("Change a.ts");
    r.edit("src/a.ts", "export const a = 3;\n");
    r.stop("Changed a.ts.");
    assert_eq!(by_source(&r.steps(), "rule:unverified").len(), 1);
    // A check after the edit and before the end: nothing to flag.
    let mut ok = Repo::new();
    ok.prompt("Change a.ts");
    ok.edit("src/a.ts", "export const a = 3;\n");
    ok.command("cargo test", 0);
    ok.stop("Changed a.ts.");
    assert!(by_source(&ok.steps(), "rule:unverified").is_empty());
}

#[test]
fn reads_keep_one_progress_step_that_is_updated_not_repeated() {
    let mut r = Repo::new();
    r.prompt("Find where limits are read");
    for i in 0..5 {
        r.read(&format!("src/budget/f{i}.ts"));
    }
    let steps = r.steps();
    let found = by_source(&steps, "rule:investigating");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["text"], "Looking through src/budget (5 files)");
    let id = found[0]["id"].clone();
    let seq = found[0]["seq"].as_i64().unwrap();
    for i in 5..8 {
        r.read(&format!("src/budget/f{i}.ts"));
    }
    let steps = r.steps();
    let found = by_source(&steps, "rule:investigating");
    assert_eq!(found.len(), 1, "one step, updated");
    assert_eq!(found[0]["id"], id);
    assert_eq!(found[0]["text"], "Looking through src/budget (8 files)");
    assert!(
        found[0]["seq"].as_i64().unwrap() > seq,
        "clients see the change"
    );
    // The edit that ends the investigation stops the updates.
    r.edit("src/a.ts", "export const a = 5;\n");
    r.read("src/budget/f9.ts");
    assert_eq!(
        by_source(&r.steps(), "rule:investigating")[0]["text"],
        "Looking through src/budget (8 files)"
    );
}

#[test]
fn a_catch_up_with_nothing_new_writes_nothing() {
    let mut r = Repo::new();
    r.prompt("Task");
    r.command("npm test", 0);
    let c = r.j.db_for_tests();
    let seq = |c: &rusqlite::Connection| -> i64 {
        c.query_row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))
            .unwrap()
    };
    let before = seq(c);
    assert_eq!(r.catch_up(), 0);
    assert_eq!(r.catch_up(), 0);
    assert_eq!(seq(c), before);
}

#[test]
fn steps_are_for_agents_a_persons_edits_have_none() {
    let mut r = Repo::new();
    let at = r.tick();
    r.j.record_vscode(
        r.root.to_str().unwrap(),
        "src/a.ts",
        "export const a = 9;\n",
        at,
    )
    .unwrap();
    r.j.record_vscode(
        r.root.to_str().unwrap(),
        "src/a.ts",
        "export const a = 10;\n",
        at + 10,
    )
    .unwrap();
    r.catch_up();
    let any: i64 =
        r.j.db_for_tests()
            .query_row("SELECT COUNT(*) FROM steps", [], |row| row.get(0))
            .unwrap();
    assert_eq!(any, 0);
}

#[test]
fn the_session_plan_follows_the_newest_plan_and_its_status_updates() {
    let mut r = Repo::new();
    r.prompt("Do three things");
    let items = |statuses: [&'static str; 3]| -> Vec<PlanItem> {
        ["Read", "Edit", "Test"]
            .iter()
            .zip(statuses)
            .map(|(t, s)| PlanItem::new(*t, s, "todo"))
            .collect()
    };
    let at = r.now();
    r.record(&[
        Draft::new("plan", "Three things", Provenance::Claim, "todo", at).with_items(items([
            "in_progress",
            "pending",
            "pending",
        ])),
    ]);
    assert_eq!(r.plan().as_array().unwrap().len(), 3);
    assert_eq!(r.plan()[0]["status"], "in_progress");
    assert_eq!(r.plan()[0]["source"], "todo");
    r.record(&[steps::plan::item_update(
        &PlanItem::new("Read", "completed", "todo"),
        "todo",
        at + 10,
    )]);
    r.record(&[steps::plan::item_update(
        &PlanItem::new("Edit", "blocked", "todo"),
        "todo",
        at + 20,
    )]);
    let plan = r.plan();
    let shown: Vec<_> = plan
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["text"].as_str().unwrap(), i["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        shown,
        [
            ("Read", "completed"),
            ("Edit", "blocked"),
            ("Test", "pending")
        ]
    );
    // The session record says the plan changed: a client reading by seq gets it.
    let since = r.j.since(&r.ws, 0, 1000, r.now() + 10_000).unwrap();
    assert_eq!(since.sessions[0].plan.as_array().unwrap().len(), 3);
}

#[test]
fn a_numbered_update_names_the_item_of_the_current_plan() {
    let mut r = Repo::new();
    r.prompt("Do two things");
    let at = r.now();
    r.record(&[
        Draft::new("plan", "Two things", Provenance::Claim, "commentary", at).with_items(vec![
            PlanItem::new("Add the file", "in_progress", "commentary"),
            PlanItem::new("Run the check", "pending", "commentary"),
        ]),
    ]);
    let mut update = Draft::new("progress", "", Provenance::Claim, "commentary", at + 5)
        .with_status(Some("blocked"));
    update.target = Some(steps::Target::Number(2));
    let put = r.record(&[update]);
    assert!(put[0].changed());
    let steps = r.steps();
    let last = steps.last().unwrap();
    assert_eq!(last["text"], "Blocked: Run the check");
    assert_eq!(last["status"], "blocked");
    assert_eq!(last["items"][0]["text"], "Run the check");
    assert_eq!(r.plan()[1]["status"], "blocked");
    // An item the plan does not have stores nothing.
    let mut missing = Draft::new("progress", "", Provenance::Claim, "commentary", at + 9)
        .with_status(Some("completed"));
    missing.target = Some(steps::Target::Number(7));
    assert_eq!(r.record(&[missing]), [steps::Put::Skipped]);
}

/// The lists of a session and of an episode stand as the timeline does (section 6.4): by time, and a
/// check's result before what LEMON concludes from it, which it stores first.
#[test]
fn the_steps_of_a_session_and_of_an_episode_stand_by_time() {
    let mut r = Repo::new();
    let asked = r.prompt("Make the test pass");
    r.command("npm test", 1);
    r.edit("src/a.ts", "export const a = 7;\n");
    r.command("npm test", 0);
    // A step the agent's transcript tells of last happened between the two.
    r.record(&[Draft::new(
        "cause",
        "The limit is off by one",
        Provenance::Claim,
        "report_step",
        asked + 150,
    )]);
    let kinds = |steps: &[Value]| -> Vec<String> {
        steps
            .iter()
            .map(|s| s["kind"].as_str().unwrap().to_owned())
            .collect()
    };
    let order = ["verify", "cause", "verify", "fixed"];
    assert_eq!(kinds(&r.steps()), order);
    let episode = r.episodes()[0];
    let view = r.j.episode(&r.ws, episode, r.now()).unwrap();
    assert_eq!(kinds(&view.steps), order);
    let fixed = r.steps().pop().unwrap();
    let verify = r.steps()[2].clone();
    assert_eq!(fixed["at"], verify["at"]);
    assert!(
        fixed["id"].as_i64() < verify["id"].as_i64(),
        "stored the other way round"
    );
}

/// A transcript read behind the hooks tells of an older plan last: it replaces no newer one, and the
/// newer one replaces it.
#[test]
fn a_plan_stored_late_is_the_one_that_was_replaced() {
    let mut r = Repo::new();
    r.prompt("Do it");
    let at = r.now();
    let plan = |text: &str, at: i64| {
        Draft::new("plan", text, Provenance::Claim, "todo", at)
            .with_items(vec![PlanItem::new(text, "pending", "todo")])
    };
    let replaces = |r: &Repo| -> Vec<(String, Option<String>)> {
        let steps = r.steps();
        let text = |id: &Value| {
            let found = steps.iter().find(|s| s["id"] == *id)?;
            Some(found["text"].as_str()?.to_owned())
        };
        steps
            .iter()
            .map(|s| (text(&s["id"]).unwrap(), text(&s["supersedes"])))
            .collect()
    };
    r.record(&[plan("First", at + 10), plan("Third", at + 30)]);
    r.record(&[plan("Second", at + 20)]);
    let some = |text: &str| Some(text.to_owned());
    assert_eq!(
        replaces(&r),
        [
            ("First".to_owned(), None),
            ("Second".to_owned(), some("First")),
            ("Third".to_owned(), some("Second")),
        ]
    );
    // One from before them all, and the next one replaces the newest.
    r.record(&[plan("Zero", at + 5)]);
    r.record(&[plan("Fourth", at + 40)]);
    assert_eq!(
        replaces(&r),
        [
            ("Zero".to_owned(), None),
            ("First".to_owned(), some("Zero")),
            ("Second".to_owned(), some("First")),
            ("Third".to_owned(), some("Second")),
            ("Fourth".to_owned(), some("Third")),
        ]
    );
    assert_eq!(r.plan()[0]["text"], "Fourth");
}

#[test]
fn since_lists_the_steps_of_a_workspace_by_seq() {
    let mut r = Repo::new();
    r.prompt("Task");
    r.command("npm test", 1);
    r.edit(
        "src/a.ts",
        "export const a = 4;
",
    );
    r.command("npm test", 0);
    let c = r.j.db_for_tests();
    let all = steps::store::since(c, &r.ws, 0, i64::MAX).unwrap();
    assert!(all.len() >= 2);
    let seqs: Vec<i64> = all.iter().map(|s| s["seq"].as_i64().unwrap()).collect();
    assert!(seqs.windows(2).all(|w| w[0] < w[1]));
    let newer = steps::store::since(c, &r.ws, seqs[0], i64::MAX).unwrap();
    assert_eq!(newer.len(), all.len() - 1);
    assert!(
        steps::store::since(c, "other-workspace", 0, i64::MAX)
            .unwrap()
            .is_empty()
    );
    let by_episode = steps::store::of_episode(c, r.episodes()[0]).unwrap();
    assert_eq!(by_episode.len(), all.len());
    // Every field of the Step of section 22.2 is there.
    for key in [
        "id",
        "session",
        "episode",
        "at",
        "kind",
        "text",
        "textCode",
        "provenance",
        "source",
        "kindBy",
        "status",
        "items",
        "events",
        "supersedes",
        "seq",
    ] {
        assert!(all[0].get(key).is_some(), "{key}");
    }
}
