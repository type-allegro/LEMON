//! Every refusal of a plan and of a report, with its words (docs/desktop.md section 8.5): what is
//! wrong and what to send instead. Nothing is stored. The mistakes in the form of what is sent are
//! in `host/src/plan/input.rs`.
use crate::rig::{Rig, row};
use serde_json::{Value, json};

const A: &str = "claude-code/a";

/// `a` is done, `b` in progress with tasks, `c` not begun, `gone` dropped, `d` after `c`.
fn rig() -> Rig {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 1), ("c", 1), ("gone", 1), ("d", 1)]);
    plan["features"][0]["steps"][1]["tasks"] = json!(["Parse ISO dates", "Parse zones"]);
    rig.set(A, plan);
    rig.report(
        A,
        json!([{"op": "done", "step": "a"}, {"op": "start", "step": "b"},
               {"op": "drop", "step": "gone", "reason": "Nobody needs it"}]),
    );
    rig
}

#[test]
fn every_refusal_of_a_change_says_which_one_and_what_to_send_instead() {
    let rig = rig();
    let add = |more: Value| {
        let mut add = json!({"op": "add", "step": "new", "name": "New", "size": 1, "feature": "Dates",
                             "reason": "r"});
        for (key, value) in more.as_object().unwrap() {
            add[key] = value.clone();
        }
        add
    };
    let split = |step: &str, parts: Value| json!({"op": "split", "step": step, "into": parts, "reason": "r"});
    let part = |id: &str, after: Value| json!({"id": id, "name": "P", "size": 1, "after": after});
    let steps = "The steps are a, b, c and d.";
    let before = rig.rows();
    for (change, wanted) in [
        (
            json!({"op": "start", "step": "bb"}),
            format!("(start): the plan has no step \"bb\". {steps}"),
        ),
        (
            json!({"op": "now", "step": "a", "text": "x"}),
            "(now): \"a\" is done already. Send reopen first when it is worked on again.".to_owned(),
        ),
        (
            json!({"op": "start", "step": "gone"}),
            "(start): \"gone\" was dropped (\"Nobody needs it\"). Add a step with a new ID when it is \
             needed after all."
                .to_owned(),
        ),
        (
            json!({"op": "task_done", "step": "b", "task": "Parse"}),
            "(task_done): \"b\" has no task \"Parse\". Its open tasks are: Parse ISO dates; Parse zones."
                .to_owned(),
        ),
        (
            json!({"op": "task_done", "step": "c", "task": "Parse"}),
            "(task_done): \"c\" has no tasks. Send now with share, or done when it is finished.".to_owned(),
        ),
        (
            json!({"op": "reopen", "step": "b"}),
            "(reopen): \"b\" is in progress. Send now or task_done for the work on it.".to_owned(),
        ),
        (
            json!({"op": "reopen", "step": "c"}),
            "(reopen): \"c\" has not begun. Send start to begin it.".to_owned(),
        ),
        (
            add(json!({"step": "a"})),
            "(add): \"a\" is the ID of the step \"Step a\" already. Send another ID.".to_owned(),
        ),
        (
            add(json!({"step": "gone"})),
            "(add): \"gone\" is the ID of the step \"Step gone\", which was dropped, already. Send \
             another ID."
                .to_owned(),
        ),
        (
            add(json!({"after": ["z"]})),
            format!("(add): after names \"z\", which is no step of the plan. {steps}"),
        ),
        (
            add(json!({"before": ["gone"]})),
            "(add): before names \"gone\", which was dropped. Leave it out, or name what came before it \
             (c)."
                .to_owned(),
        ),
        (
            add(json!({"after": ["d"], "before": ["b"]})),
            "(add): a step would wait for itself, new after d after c after b after new. Take one of them \
             out of after or before."
                .to_owned(),
        ),
        (
            split("a", json!([part("p", json!([])), part("q", json!([]))])),
            "(split): \"a\" is done already. Send add for more work, or reopen before split.".to_owned(),
        ),
        (
            split("c", json!([part("p", json!([])), part("p", json!([]))])),
            "(split): two parts have the same ID. Give each part an ID of its own.".to_owned(),
        ),
        (
            split("c", json!([part("p", json!([])), part("b", json!([]))])),
            "(split): \"b\" is the ID of the step \"Step b\" already. Send another ID.".to_owned(),
        ),
        (
            split("c", json!([part("p", json!([])), part("q", json!(["c"]))])),
            "(split): q comes after \"c\", which the parts replace. Name another part, or leave it out."
                .to_owned(),
        ),
        (
            split("c", json!([part("p", json!(["q"])), part("q", json!(["p"]))])),
            "(split): a step would wait for itself, p after q after p. Take one of them out of the after \
             of a part."
                .to_owned(),
        ),
        (
            json!({"op": "move", "step": "b", "after": ["d"], "reason": "r"}),
            "(move): a step would wait for itself, b after d after c after b. Send an after without a \
             step that waits for it."
                .to_owned(),
        ),
        (
            json!({"op": "move", "step": "b", "after": ["b"], "reason": "r"}),
            "(move): a step would wait for itself, b after b. Send an after without a step that waits \
             for it."
                .to_owned(),
        ),
        (
            json!({"op": "resize", "step": "gone", "size": 2, "reason": "r"}),
            "(resize): \"gone\" was dropped (\"Nobody needs it\"). Add a step with a new ID when it is \
             needed after all."
                .to_owned(),
        ),
    ] {
        // The first change is right and is not stored either.
        let first = json!({"op": "rename", "step": "c", "name": "Never stored"});
        let (said, kind) = rig.refused(A, "changes", json!([first, change]));
        assert_eq!((said, kind.as_str()), (format!("Change 2 {wanted}"), "invalid"));
        assert_eq!(rig.rows(), before);
    }
    rig.report(
        A,
        json!([{"op": "task_done", "step": "b", "task": "Parse zones"},
                         {"op": "task_done", "step": "b", "task": "Parse iso dates"}]),
    );
    let (said, _) = rig.refused(
        A,
        "changes",
        json!([{"op": "task_done", "step": "b", "task": "Third"}]),
    );
    assert_eq!(
        said,
        "Change 1 (task_done): \"b\" has no task \"Third\", and all its tasks are done. Send done when \
         the step is finished."
    );
}

#[test]
fn every_refusal_of_a_plan_says_where_and_what_to_send_instead() {
    let rig = Rig::new();
    let feature = |name: &str, after: Value, steps: Value| json!({"name": name, "after": after, "steps": steps});
    let step = |id: &str, after: Value| json!({"id": id, "name": "S", "size": 1, "after": after});
    let one = |id: &str| json!([step(id, json!([]))]);
    for (features, wanted) in [
        (
            json!([
                feature("Dates", json!([]), one("a")),
                feature(" dates", json!([]), one("b"))
            ]),
            "Feature 2 (\"dates\"): feature 1 has this name already. Give each feature a name of its own.",
        ),
        (
            json!([
                feature("Dates", json!(["CSV"]), one("a")),
                feature("Write", json!([]), one("b"))
            ]),
            "Feature 1 (\"Dates\"): there is no feature \"CSV\" to come after. The features are Dates and \
             Write.",
        ),
        (
            json!([
                feature("Dates", json!(["Write"]), one("a")),
                feature("Write", json!(["Dates"]), one("b"))
            ]),
            "The features wait for each other in a circle: Dates after Write after Dates. Take one of them \
             out of an after.",
        ),
        (
            json!([
                feature("Dates", json!([]), one("a")),
                feature("Write", json!([]), one("a"))
            ]),
            "Step 1 of feature 2 (a): step 1 of feature 1 has this ID already. Give each step an ID of its \
             own.",
        ),
        (
            json!([feature(
                "Dates",
                json!([]),
                json!([step("a", json!([])), step("b", json!(["z"]))])
            )]),
            "Step 2 of feature 1 (b): there is no step \"z\" to come after. The steps are a and b.",
        ),
        (
            json!([feature(
                "Dates",
                json!([]),
                json!([
                    step("a", json!(["c"])),
                    step("b", json!(["a"])),
                    step("c", json!(["b"]))
                ])
            )]),
            "The steps wait for each other in a circle: a after c after b after a. Take one of them out of \
             an after.",
        ),
        (json!([]), "The plan: it has 0 features. Send 1 to 60."),
    ] {
        let (said, kind) = rig.refused(A, "plan", json!({"title": "T", "features": features}));
        assert_eq!((said.as_str(), kind.as_str()), (wanted, "invalid"));
        assert_eq!(rig.rows(), "");
    }
}

#[test]
fn a_plan_has_room_for_so_many_steps_and_features() {
    let rig = Rig::new();
    let steps = |f: usize, count: usize| -> Vec<Value> {
        (0..count)
            .map(|s| json!({"id": format!("s-{f}-{s}"), "name": "S", "size": 1}))
            .collect()
    };
    let features: Vec<Value> = (0..60)
        .map(|f| json!({"name": format!("F {f}"), "steps": steps(f, if f < 40 { 9 } else { 2 })}))
        .collect();
    rig.set(A, json!({"title": "T", "features": features}));
    let add = |feature: &str| json!([{"op": "add", "step": "new", "name": "New", "size": 1, "feature": feature, "reason": "r"}]);
    let split = json!([{"op": "split", "step": "s-0-0", "reason": "r", "into": [
        {"id": "p", "name": "P", "size": 1}, {"id": "q", "name": "Q", "size": 1}]}]);
    let full = "the plan has 400 steps, and 400 is the most. Send the work as tasks of a step, or make a \
                step larger with resize.";
    assert_eq!(
        rig.refused(A, "changes", add("F 1")).0,
        format!("Change 1 (add): {full}")
    );
    assert_eq!(
        rig.refused(A, "changes", split).0,
        format!("Change 1 (split): {full}")
    );
    // A dropped step keeps its place among them.
    rig.report(A, json!([{"op": "drop", "step": "s-0-8", "reason": "r"}]));
    assert_eq!(
        rig.refused(A, "changes", add("F 1")).0,
        format!("Change 1 (add): {full}")
    );

    // An ID that is not there is answered with those that look like it.
    let (said, _) = rig.refused(A, "changes", json!([{"op": "done", "step": "s-0-zzz"}]));
    assert_eq!(
        said,
        "Change 1 (done): the plan has no step \"s-0-zzz\". get_plan lists the steps."
    );

    let other = Rig::new();
    let features: Vec<Value> = (0..60)
        .map(|f| json!({"name": format!("F {f}"), "steps": [{"id": format!("read-{f}"), "name": "S", "size": 1}]}))
        .collect();
    other.set(A, json!({"title": "T", "features": features}));
    assert_eq!(
        other.refused(A, "changes", add("One more")).0,
        "Change 1 (add): the plan has 60 features, which is the most. Send the name of one of them as \
         feature."
    );
    let (said, _) = other.refused(A, "changes", json!([{"op": "done", "step": "read-dates"}]));
    assert!(said.starts_with("Change 1 (done): the plan has no step \"read-dates\". Steps with a like ID are read-0, "), "{said}");
    assert!(said.ends_with("; get_plan lists all."), "{said}");
}

#[test]
fn only_a_conversation_that_called_lemon_reports() {
    let rig = Rig::new();
    for (field, value) in [
        ("plan", row(&[("a", 1)])),
        ("changes", json!([{"op": "done", "step": "a"}])),
    ] {
        for who in ["claude-code/nobody", "codex/a"] {
            let (said, kind) = rig.refused(who, field, value.clone());
            assert_eq!(
                said,
                "LEMON is not open for this conversation, so nothing was recorded."
            );
            assert_eq!(kind, "not_found");
        }
    }
    assert_eq!(rig.rows(), "");
}

#[test]
fn what_a_window_asks_for_and_is_not_there_has_a_code() {
    let rig = Rig::new();
    for (method, params, code) in [
        (
            "plan.show",
            json!({"workspace": "w-0"}),
            Some("plan.refused.project"),
        ),
        (
            "plan.list",
            json!({"workspace": "w-0"}),
            Some("plan.refused.project"),
        ),
        (
            "plan.show",
            json!({"plan": "p-0"}),
            Some("plan.refused.unknown"),
        ),
        (
            "plan.show",
            json!({"plan": "todo-7"}),
            Some("plan.refused.unknown"),
        ),
        (
            "plan.changes",
            json!({"plan": "p-0"}),
            Some("plan.refused.unknown"),
        ),
        ("plan.show", json!({}), None),
        (
            "plan.show",
            json!({"plan": "p-0", "workspace": rig.workspace}),
            None,
        ),
        ("plan.changes", json!({"plan": "p-0", "more": 1}), None),
    ] {
        let error = &rig.rpc(method, params)["error"];
        assert_eq!(
            error["data"]["coded"]["code"].as_str(),
            code,
            "{method}: {error}"
        );
        assert_eq!(
            error["data"]["kind"],
            if code.is_some() {
                "not_found"
            } else {
                "invalid"
            }
        );
    }
}
