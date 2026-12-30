//! The minutes an agent expects a step to take (docs/desktop.md section 8.1): given with a step, kept
//! with it and told in every plan. The window works out the end of the plan from them.
use crate::rig::{Rig, ids, row, step};
use serde_json::{Value, json};

const A: &str = "claude-code/a";
const X: &str = "codex/x";

/// `row` with the minutes of its steps, `null` for one that has none.
fn timed(steps: &[(&str, u32)], minutes: &[Value]) -> Value {
    let mut plan = row(steps);
    for (i, minutes) in minutes.iter().enumerate() {
        plan["features"][0]["steps"][i]["minutes"] = minutes.clone();
    }
    plan
}

/// The minutes of every step, in the order of the plan.
fn minutes(plan: &Value) -> Vec<Option<f64>> {
    let steps = plan["steps"].as_array().unwrap();
    let of = |step: &Value| {
        assert!(step.get("minutes").is_some(), "every step tells it: {step}");
        step["minutes"].as_f64()
    };
    steps.iter().map(of).collect()
}

#[test]
fn every_plan_tells_the_minutes_of_its_steps_also_the_one_of_the_next_host() {
    let mut rig = Rig::new();
    let steps = [("a", 1), ("b", 2), ("c", 3), ("d", 4), ("e", 5), ("f", 1)];
    let given = [
        json!(12),
        json!(7.26),
        json!(1440),
        json!(0.01),
        json!(null),
    ];
    // One decimal, and never nothing. The last step does not name them at all.
    let kept = [
        Some(12.0),
        Some(7.3),
        Some(1440.0),
        Some(0.1),
        None,
        None::<f64>,
    ];
    let set = rig.set(A, timed(&steps, &given));
    assert_eq!(minutes(&set), kept);
    let everywhere = |rig: &Rig, plan: &Value| {
        assert_eq!(rig.show(), *plan);
        let list = rig.ok("plan.list", json!({ "workspace": rig.workspace }));
        assert_eq!(list["plans"], json!([plan]));
        let state = rig.ok("app.state", json!({ "project": rig.workspace }));
        assert_eq!(state["plan"], *plan);
        assert_eq!(rig.tool(X, "get_plan", json!({}))["plan"], *plan);
    };
    everywhere(&rig, &set);
    rig.restart(|_| {});
    everywhere(&rig, &set);
    // Work on a step leaves them as they are.
    let done = rig.report(
        X,
        json!([{"op": "start", "step": "a"}, {"op": "done", "step": "a"},
               {"op": "now", "step": "b", "text": "Reading", "share": 0.5},
               {"op": "rename", "step": "c", "name": "Another name"},
               {"op": "move", "step": "d", "after": []},
               {"op": "drop", "step": "e", "reason": "Nobody needs it"}]),
    );
    assert_eq!(minutes(&done), kept);
}

#[test]
fn a_plan_that_is_sent_again_with_other_minutes_is_another_one() {
    let rig = Rig::new();
    let plan = |minutes: Value| timed(&[("a", 1)], &[minutes]);
    let set = rig.set(A, plan(json!(10)));
    assert_eq!(rig.set(A, plan(json!(10.04))), set, "the same once more");
    let other = rig.set(A, plan(json!(20)));
    assert_eq!(
        (&other["id"], minutes(&other)),
        (&set["id"], vec![Some(20.0)])
    );
    assert_eq!(minutes(&rig.set(A, row(&[("a", 1)]))), [None]);
}

#[test]
fn an_added_step_and_every_part_have_minutes_of_their_own_or_none() {
    let mut rig = Rig::new();
    rig.set(A, timed(&[("a", 1), ("b", 4)], &[json!(5), json!(40)]));
    let added = rig.report(
        A,
        json!([{"op": "add", "step": "c", "name": "C", "size": 1, "minutes": 2.5, "feature": "Dates",
                "reason": "More"},
               {"op": "add", "step": "d", "name": "D", "size": 1, "feature": "Dates",
                "reason": "More"}]),
    );
    assert_eq!(ids(&added), ["a", "b", "c", "d"]);
    assert_eq!(minutes(&added), [Some(5.0), Some(40.0), Some(2.5), None]);
    // The 40 minutes are nobody's any more, also not those of the part with the same ID.
    let split = rig.report(
        A,
        json!([{"op": "split", "step": "b", "reason": "Two kinds", "into": [
            {"id": "b", "name": "Old dates", "size": 2},
            {"id": "b-new", "name": "New dates", "size": 2, "minutes": 15}]}]),
    );
    assert_eq!(ids(&split), ["a", "b", "b-new", "c", "d"]);
    let kept = [Some(5.0), None, Some(15.0), Some(2.5), None];
    assert_eq!(minutes(&split), kept);
    rig.restart(|_| {});
    assert_eq!(rig.show(), split);
}

#[test]
fn a_new_size_changes_the_minutes_only_when_it_names_them() {
    let rig = Rig::new();
    rig.set(A, timed(&[("a", 1), ("b", 1)], &[json!(5), json!(null)]));
    let resize = |more: Value| {
        let mut change = json!({"op": "resize", "step": "a", "reason": "Three formats"});
        change
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        let plan = rig.report(X, json!([change]));
        let a = step(&plan, "a");
        assert_eq!(a["reason"]["kind"], "resized");
        assert_eq!(a["by"]["conversation"], X);
        (a["size"].as_u64().unwrap(), a["minutes"].as_f64())
    };
    assert_eq!(resize(json!({"size": 3, "minutes": 20})), (3, Some(20.0)));
    assert_eq!(resize(json!({"size": 4})), (4, Some(20.0)));
    // Some models send every field: `null` is one that is not there.
    assert_eq!(resize(json!({"size": 5, "minutes": null})), (5, Some(20.0)));
    assert_eq!(minutes(&rig.show()), [Some(20.0), None]);
}

#[test]
fn minutes_that_do_not_fit_are_refused_with_what_fits() {
    let rig = Rig::new();
    let send = "Send a number greater than 0 and at most 1440, such as 15.";
    let wrong = [
        (json!(0), "0"),
        (json!(-5), "-5"),
        (json!(1440.01), "1440.01"),
        (json!("15"), "\"15\""),
        (json!(true), "true"),
        (json!([15]), "a list"),
    ];
    for (value, shown) in &wrong {
        let plan = timed(&[("a", 1), ("b", 1)], &[json!(5), value.clone()]);
        let (said, kind) = rig.refused(A, "plan", plan);
        let place = "Step 2 of feature 1 (b)";
        assert_eq!(said, format!("{place}: minutes is {shown}. {send}"));
        assert_eq!(kind, "invalid");
    }
    assert_eq!(rig.show(), Value::Null, "nothing is stored");

    rig.set(A, timed(&[("a", 1)], &[json!(5)]));
    let before = rig.rows();
    for (value, shown) in &wrong {
        let part = json!({"id": "a-2", "name": "Two", "size": 1, "minutes": value});
        for (change, place) in [
            (
                json!({"op": "add", "step": "b", "name": "B", "size": 1, "minutes": value,
                       "feature": "Dates", "reason": "r"}),
                "Change 1 (add)",
            ),
            (
                json!({"op": "resize", "step": "a", "size": 2, "minutes": value, "reason": "r"}),
                "Change 1 (resize)",
            ),
            (
                json!({"op": "split", "step": "a", "reason": "r",
                       "into": [{"id": "a-1", "name": "One", "size": 1}, part]}),
                "Change 1 (split), part 2 (a-2)",
            ),
        ] {
            let (said, kind) = rig.refused(A, "changes", json!([change]));
            assert_eq!(said, format!("{place}: minutes is {shown}. {send}"));
            assert_eq!(kind, "invalid");
        }
    }
    // The other changes of a step take none.
    let start = json!([{"op": "start", "step": "a", "minutes": 5}]);
    let (said, _) = rig.refused(A, "changes", start);
    let fields = "The fields are op, step and now.";
    assert_eq!(
        said,
        format!("Change 1 (start): \"minutes\" is no field here. {fields}")
    );
    assert_eq!(rig.rows(), before);
}

/// The same work on a plan without minutes and on one with them.
#[test]
fn minutes_change_neither_the_percentage_nor_the_order() {
    let worked = |with: bool| {
        let rig = Rig::new();
        let of = |minutes: f64| if with { json!(minutes) } else { json!(null) };
        let steps = [("a", 2), ("b", 5), ("c", 1)];
        rig.set(A, timed(&steps, &[of(90.0), of(1.0), of(700.0)]));
        rig.report(
            A,
            json!([{"op": "done", "step": "a"},
                   {"op": "now", "step": "b", "text": "Reading", "share": 0.4}]),
        );
        rig.report(
            A,
            json!([{"op": "add", "step": "d", "name": "D", "size": 3, "minutes": of(1440.0),
                    "feature": "Dates", "before": ["c"], "reason": "More"},
                   {"op": "split", "step": "c", "reason": "Two kinds", "into": [
                       {"id": "c-1", "name": "One", "size": 1, "minutes": of(0.5)},
                       {"id": "c-2", "name": "Two", "size": 1, "after": ["c-1"]}]}]),
        );
        // A new expectation and the size it had.
        let plan = rig.report(
            A,
            json!([{"op": "resize", "step": "d", "size": 3, "minutes": of(30.0), "reason": "Quick"}]),
        );
        let changes: Vec<Value> = rig
            .changes(&plan)
            .iter()
            .map(|c| json!([c["op"], c["step"], c["before"], c["after"]]))
            .collect();
        let mut percent = plan["percent"].clone();
        // 2 + 5 × 0.4 = 4 of 8, before the plan grew.
        assert_eq!(percent["was"]["value"], 50);
        percent["was"]["at"] = json!(0);
        let steps: Vec<Value> = plan["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| json!([s["id"], s["order"], s["part"], s["after"]]))
            .collect();
        (percent, plan["features"].clone(), steps, changes)
    };
    let with = worked(true);
    assert_eq!(with, worked(false));
    // 4 of 2 + 5 + 3 + 1 + 1.
    assert_eq!(with.0["value"], 33);
    assert_eq!(with.3[0], json!(["resize", "d", 33, 33]));
}

/// A store of a host that knew no minutes: the column is not there, and neither is what it holds.
#[test]
fn an_older_store_keeps_its_plan_and_takes_minutes_from_then_on() {
    let mut rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 3)]);
    plan["features"][0]["steps"][1]["tasks"] = json!(["One", "Two"]);
    rig.set(A, plan);
    let old = rig.report(
        A,
        json!([{"op": "done", "step": "a"}, {"op": "task_done", "step": "b", "task": "One"}]),
    );
    assert_eq!(minutes(&old), [None, None]);
    let rows = rig.rows();
    rig.restart(|db| {
        db.execute_batch("ALTER TABLE plan_steps DROP COLUMN minutes")
            .unwrap();
    });
    assert_eq!(rig.show(), old);
    assert_eq!(rig.rows(), rows, "every row is as it was");
    let resized = rig.report(
        A,
        json!([{"op": "resize", "step": "b", "size": 3, "minutes": 25, "reason": "Two formats"}]),
    );
    assert_eq!(minutes(&resized), [None, Some(25.0)]);
    assert_eq!(resized["percent"], old["percent"]);
    rig.restart(|_| {});
    assert_eq!(rig.show(), resized);
}
