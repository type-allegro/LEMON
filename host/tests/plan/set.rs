//! Which plan a project has (docs/desktop.md section 8.2) and what one holds when it is made (8.1).
use crate::rig::{Rig, ids, row, step};
use lemonade_host::plan::store;
use serde_json::{Value, json};

#[test]
fn a_plan_is_stored_as_the_claim_of_the_conversation_that_sent_it() {
    let rig = Rig::new();
    assert_eq!(rig.show(), Value::Null, "no plan yet");
    let set = rig.set(
        "claude-code/a",
        json!({"title": "Export dates as CSV", "features": [
            {"name": "Read dates", "steps": [
                {"id": "read-file", "name": "Read the file", "size": 1, "state": "done",
                 "tasks": ["Open it", "Close it"]},
                {"id": "parse", "name": "Parse ISO dates", "size": 3, "after": ["read-file"],
                 "state": "doing", "tasks": [{"name": "With a zone", "done": true}, "Without one"]}]},
            {"name": "Write CSV", "after": ["read dates"], "steps": [
                {"id": "write", "name": "Write the rows", "size": 4, "after": ["parse"]}]}]}),
    );
    assert_eq!(rig.show(), set, "what is shown is what was stored");
    assert_eq!(
        (&set["number"], &set["state"], &set["from"]),
        (&json!(1), &json!("active"), &json!("reported"))
    );
    assert_eq!(set["workspace"], rig.workspace);
    assert_eq!(
        set["features"],
        json!([
            // 1 + 3 × 1/2 = 2.5 of 4 = 62.5
            {"id": "f1", "name": "Read dates", "after": [], "order": 0, "percent": 63},
            {"id": "f2", "name": "Write CSV", "after": ["f1"], "order": 1, "percent": 0}])
    );
    // 2.5 of 8 = 31.25
    assert_eq!(
        set["percent"],
        json!({"value": 31, "done": 2.5, "total": 8, "estimate": true, "was": null})
    );
    let at = &set["updated"];
    let claim = json!({"kind": "claim", "conversation": "claude-code/a", "at": at});
    let done = step(&set, "read-file");
    assert_eq!(
        done["tasks"],
        json!([{"name": "Open it", "done": true}, {"name": "Close it", "done": true}])
    );
    assert_eq!(done["part"], 1.0);
    let doing = step(&set, "parse");
    assert_eq!(doing["owners"], json!(["claude-code/a"]));
    // Nobody saw when it began.
    assert_eq!(
        (&doing["started"], &doing["ended"]),
        (&Value::Null, &Value::Null)
    );
    assert_eq!((&doing["part"], &doing["by"]), (&json!(0.5), &claim));
    let todo = step(&set, "write");
    assert_eq!(
        *todo,
        json!({"id": "write", "feature": "f2", "name": "Write the rows", "size": 4,
               "after": ["parse"], "state": "todo", "now": null, "share": null, "tasks": [],
               "owners": [], "started": null, "ended": null, "order": 2, "by": claim,
               "reason": null, "part": 0.0, "minutes": null, "undone": null})
    );
    let changes = rig.changes(&set);
    assert_eq!(changes.len(), 1);
    assert_eq!(
        (
            &changes[0]["op"],
            &changes[0]["before"],
            &changes[0]["after"],
            &changes[0]["step"]
        ),
        (&json!("set"), &json!(0), &json!(31), &Value::Null)
    );
}

#[test]
fn a_plan_whose_steps_are_all_done_is_done() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1)]);
    plan["features"][0]["steps"][0]["state"] = json!("done");
    let set = rig.set("claude-code/a", plan);
    assert_eq!(
        (&set["state"], &set["percent"]["value"]),
        (&json!("done"), &json!(100))
    );
    assert_eq!(set["percent"]["estimate"], false);
}

#[test]
fn a_plan_nobody_began_gives_way_to_the_next_one_in_its_place() {
    let rig = Rig::new();
    let asked = |mut plan: Value| {
        plan["ask"] = json!(true);
        plan
    };
    // One that waits for the person's word gives way to anybody's.
    let first = rig.set("claude-code/a", asked(row(&[("a", 1)])));
    assert_eq!(first["state"], "proposed");
    let second = rig.set("codex/x", asked(row(&[("b", 1), ("c", 1)])));
    assert_eq!(
        (&second["id"], &second["number"]),
        (&first["id"], &first["number"])
    );
    assert_eq!(
        (&second["state"], ids(&second)),
        (&json!("proposed"), vec!["b", "c"])
    );
    // Now it is Codex's: without a question it is active at once.
    let third = rig.set("codex/x", row(&[("b", 1)]));
    assert_eq!(
        (&third["id"], &third["state"]),
        (&first["id"], &json!("active"))
    );
    assert_eq!(third["created"], first["created"]);
    // Active and not begun: the conversation that made it may send it anew, another one may not.
    let fourth = rig.set("codex/x", row(&[("d", 2)]));
    assert_eq!((&fourth["id"], ids(&fourth)), (&first["id"], vec!["d"]));
    let (said, kind) = rig.refused("claude-code/a", "plan", row(&[("e", 1)]));
    assert_eq!(kind, "conflict");
    assert_eq!(
        said,
        "The project has a plan already: \"Export dates\", 0%, 0 of 1 steps done. Join it with \
         report_progress (get_plan lists its steps, add puts in new ones), or send replace with the \
         reason when the person asked for a new plan."
    );
    // Begun: also its own conversation has to say why there is a new one.
    rig.report("codex/x", json!([{"op": "start", "step": "d"}]));
    let (said, _) = rig.refused("codex/x", "plan", row(&[("e", 1)]));
    assert!(said.starts_with("The project has a plan already"), "{said}");
    assert_eq!(ids(&rig.show()), ["d"]);
    let count: i64 = rig
        .db()
        .query_row("SELECT count(*) FROM plan_steps", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1, "nothing is left of the plans before");
}

#[test]
fn a_new_plan_has_the_reason_or_follows_one_that_is_done() {
    let rig = Rig::new();
    let first = rig.set("claude-code/a", row(&[("a", 1), ("b", 1)]));
    rig.report("claude-code/a", json!([{"op": "start", "step": "a"}]));
    let mut plan = row(&[("c", 2)]);
    plan["replace"] = json!("The person asked for two exports");
    let second = rig.set("codex/x", plan);
    assert_eq!(
        (&second["number"], &second["state"]),
        (&json!(2), &json!("active"))
    );
    assert_ne!(second["id"], first["id"]);
    assert_eq!(rig.show(), second);
    let old = rig.ok("plan.show", json!({ "plan": first["id"] }));
    assert_eq!(
        (&old["state"], step(&old, "a")["state"].as_str()),
        (&json!("replaced"), Some("doing"))
    );
    assert_eq!(
        rig.changes(&second)[0]["reason"],
        "The person asked for two exports"
    );
    assert_eq!(rig.changes(&first).len(), 2, "its changes are still there");

    let done = rig.report("codex/x", json!([{"op": "done", "step": "c"}]));
    assert_eq!(done["state"], "done");
    let third = rig.set("claude-code/b", row(&[("d", 1)]));
    assert_eq!(
        (&third["number"], &third["state"]),
        (&json!(3), &json!("active"))
    );
    assert_eq!(
        rig.ok("plan.show", json!({ "plan": second["id"] }))["state"],
        "done"
    );
    let list = rig.ok("plan.list", json!({ "workspace": rig.workspace }));
    let numbers: Vec<&Value> = list["plans"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["number"])
        .collect();
    assert_eq!(numbers, [3, 2, 1], "the newest first");
}

#[test]
fn a_feature_keeps_its_id_when_the_plan_is_sent_changed() {
    let rig = Rig::new();
    let plan = |names: &[&str]| {
        let features: Vec<Value> = names
            .iter()
            .enumerate()
            .map(|(i, name)| json!({"name": name, "steps": [{"id": format!("s{i}"), "name": "S", "size": 1}]}))
            .collect();
        json!({"title": "T", "features": features})
    };
    let shape = |set: Value| -> Vec<(String, String)> {
        let features = set["features"].as_array().unwrap();
        let text = |v: &Value| v.as_str().unwrap().to_owned();
        features
            .iter()
            .map(|f| (text(&f["id"]), text(&f["name"])))
            .collect()
    };
    let pairs = |list: &[(&str, &str)]| -> Vec<(String, String)> {
        list.iter()
            .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
            .collect()
    };
    rig.set("claude-code/a", plan(&["Read", "Write"]));
    let changed = rig.set("claude-code/a", plan(&["Check", "read", "Write"]));
    assert_eq!(
        shape(changed),
        pairs(&[("f3", "Check"), ("f1", "read"), ("f2", "Write")])
    );
}

#[test]
fn a_proposed_plan_starts_with_the_persons_word_or_with_its_first_step() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 1)]);
    plan["ask"] = json!(true);
    let set = rig.set("claude-code/a", plan.clone());
    let id = set["id"].as_str().unwrap();
    store::answered(&rig.db(), id, false, 5).unwrap();
    assert_eq!(rig.show(), set, "asked for changes: it stays as it is");
    store::answered(&rig.db(), id, true, 6).unwrap();
    let started = rig.show();
    assert_eq!(
        (&started["state"], &started["updated"]),
        (&json!("active"), &json!(6))
    );
    assert!(
        started["seq"].as_i64() > set["seq"].as_i64(),
        "a window notices it"
    );

    // Sent again with a question it waits again, and work on a step starts it as well.
    let again = rig.set("claude-code/a", plan);
    assert_eq!(
        (&again["id"], &again["state"]),
        (&set["id"], &json!("proposed"))
    );
    let planned = rig.report(
        "claude-code/a",
        json!([{"op": "rename", "step": "b", "name": "Another name"}]),
    );
    assert_eq!(
        planned["state"], "proposed",
        "a better plan is still a plan"
    );
    let begun = rig.report(
        "claude-code/a",
        json!([{"op": "now", "step": "a", "text": "Reading"}]),
    );
    assert_eq!(begun["state"], "active");
    // An answer that comes late changes nothing.
    rig.report(
        "claude-code/a",
        json!([{"op": "done", "step": "a"}, {"op": "done", "step": "b"}]),
    );
    store::answered(&rig.db(), id, true, 9).unwrap();
    assert_eq!(rig.show()["state"], "done");
}

#[test]
fn a_write_that_is_sent_again_changes_nothing() {
    let rig = Rig::new();
    let params = |change: &str, plan: Value| json!({"agent": "claude-code", "conversation": "a", "plan": plan, "change": change});
    let set = rig.ok("plan.set", params("c-1", row(&[("a", 1)])));
    let before = rig.rows();
    assert_eq!(rig.ok("plan.set", params("c-1", row(&[("a", 1)]))), set);
    let changes = json!([{"op": "start", "step": "a"}]);
    let report =
        json!({"agent": "claude-code", "conversation": "a", "changes": changes, "change": "c-1"});
    for (method, params) in [
        ("plan.set", params("c-1", row(&[("b", 1)]))),
        ("plan.report", report),
    ] {
        let reply = rig.rpc(method, params);
        assert_eq!(reply["error"]["data"]["kind"], "conflict", "{reply}");
    }
    assert_eq!(rig.rows(), before);
}

#[test]
fn a_proposed_plan_whose_steps_are_all_done_is_done_with_the_persons_word() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 1)]);
    for i in 0..2 {
        plan["features"][0]["steps"][i]["state"] = json!("done");
    }
    plan["ask"] = json!(true);
    let set = rig.set("claude-code/a", plan);
    assert_eq!(
        set["state"], "proposed",
        "it waits for the word all the same"
    );
    store::answered(&rig.db(), set["id"].as_str().unwrap(), true, 6).unwrap();
    let done = rig.show();
    assert_eq!(
        (&done["state"], &done["percent"]["value"], &done["updated"]),
        (&json!("done"), &json!(100), &json!(6))
    );
    assert!(
        done["seq"].as_i64() > set["seq"].as_i64(),
        "a window notices it"
    );
}

#[test]
fn work_of_every_kind_starts_a_proposed_plan() {
    for change in [
        json!({"op": "start", "step": "a"}),
        json!({"op": "now", "step": "a", "text": "Reading"}),
        json!({"op": "task_done", "step": "a", "task": "One"}),
        json!({"op": "done", "step": "a"}),
        json!({"op": "reopen", "step": "b"}),
    ] {
        let rig = Rig::new();
        let mut plan = row(&[("a", 1), ("b", 1), ("c", 1)]);
        plan["features"][0]["steps"][0]["tasks"] = json!(["One", "Two"]);
        plan["features"][0]["steps"][1]["state"] = json!("done");
        plan["ask"] = json!(true);
        assert_eq!(rig.set("claude-code/a", plan)["state"], "proposed");
        let begun = rig.report("codex/x", json!([change]));
        assert_eq!(begun["state"], "active", "{change}");
    }
    // The last open step is finished without a word before: the plan is done at once.
    let rig = Rig::new();
    let mut plan = row(&[("a", 1)]);
    plan["ask"] = json!(true);
    rig.set("claude-code/a", plan);
    let done = rig.report("claude-code/a", json!([{"op": "done", "step": "a"}]));
    assert_eq!(done["state"], "done");
}

#[test]
fn a_title_and_a_reason_may_name_files() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 1)]);
    plan["title"] = json!("Move src/dates.ts to lib/");
    assert_eq!(
        rig.set("claude-code/a", plan.clone())["title"],
        plan["title"]
    );
    let why = "dates.ts is read by /src/lib/export.ts too";
    let more = rig.report(
        "claude-code/a",
        json!([{"op": "resize", "step": "a", "size": 3, "reason": why}]),
    );
    assert_eq!(step(&more, "a")["reason"]["text"], why);
    plan["replace"] = json!(why);
    let next = rig.set("claude-code/a", plan);
    assert_eq!(rig.changes(&next)[0]["reason"], why);
}
