//! What each change of a report does to the plan (docs/desktop.md sections 8.3 and 8.4).
use crate::rig::{Rig, ids, row, step};
use lemonade_host::plan::{Plan, store, text};
use serde_json::{Value, json};

const A: &str = "claude-code/a";
const X: &str = "codex/x";

fn after(plan: &Value, id: &str) -> Vec<String> {
    let after = step(plan, id)["after"].as_array().unwrap();
    after
        .iter()
        .map(|a| a.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn work_on_a_step_begins_it_and_its_end_ends_its_tasks() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 2), ("b", 2), ("c", 4)]);
    plan["features"][0]["steps"][1]["tasks"] =
        json!(["Parse ISO dates", "Parse zones", "Parse zones"]);
    let set = rig.set(A, plan);
    let one = rig.report(
        A,
        json!([{"op": "start", "step": "a", "now": "Opening  the file"}]),
    );
    let a = step(&one, "a");
    assert_eq!(
        (&a["state"], &a["now"]),
        (&json!("doing"), &json!("Opening the file"))
    );
    assert_eq!(
        (&a["started"], &a["owners"]),
        (&one["updated"], &json!([A]))
    );
    assert!(one["seq"].as_i64() > set["seq"].as_i64());

    // What comes before may still be open: what an agent works on is a fact.
    let two = rig.report(
        X,
        json!([{"op": "now", "step": "a", "text": "Reading", "share": 0.5},
               {"op": "task_done", "step": "b", "task": " parse isodates"},
               {"op": "task_done", "step": "b", "task": "Parse zones"}]),
    );
    let (a, b) = (step(&two, "a"), step(&two, "b"));
    assert_eq!(
        (&a["share"], &a["part"], &a["owners"]),
        (&json!(0.5), &json!(0.5), &json!([A, X]))
    );
    assert_eq!(a["started"], one["updated"], "it began once");
    assert_eq!((&b["state"], &b["owners"]), (&json!("doing"), &json!([X])));
    let done: Vec<bool> = b["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["done"].as_bool().unwrap())
        .collect();
    assert_eq!(
        done,
        [true, true, false],
        "of two with one name the open one"
    );
    assert_eq!(b["by"]["conversation"], X);
    // 2 × 0.5 + 2 × 2/3 = 2.33 of 8 = 29.2
    assert_eq!(two["percent"]["value"], 29);

    let three = rig.report(
        X,
        json!([{"op": "done", "step": "b"}, {"op": "done", "step": "a"}, {"op": "done", "step": "a"}]),
    );
    let (a, b) = (step(&three, "a"), step(&three, "b"));
    assert_eq!((&b["ended"], &b["now"]), (&three["updated"], &Value::Null));
    assert!(
        b["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["done"] == true)
    );
    assert_eq!(
        (&a["share"], &a["now"], &a["part"]),
        (&Value::Null, &Value::Null, &json!(1.0))
    );
    assert_eq!(three["percent"]["value"], 50);
    // A step that is done without a word before: when it began nobody saw.
    let four = rig.report(A, json!([{"op": "done", "step": "c"}]));
    let c = step(&four, "c");
    assert_eq!(
        (&c["started"], &c["ended"]),
        (&Value::Null, &four["updated"])
    );
    assert_eq!(
        (&four["state"], &four["percent"]["value"]),
        (&json!("done"), &json!(100))
    );

    // Taken up again: its tasks are open again, and the plan goes on.
    let five = rig.report(
        A,
        json!([{"op": "reopen", "step": "b", "reason": "A zone was missing"}]),
    );
    let b = step(&five, "b");
    assert_eq!(
        (&b["state"], &b["ended"], &b["part"]),
        (&json!("doing"), &Value::Null, &json!(0.0))
    );
    assert!(
        b["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["done"] == false)
    );
    assert_eq!(five["state"], "active");
    assert_eq!(five["percent"]["value"], 75);
    assert_eq!(
        five["percent"]["was"],
        json!({"value": 100, "reason": "A zone was missing", "at": five["updated"]})
    );
}

#[test]
fn a_step_is_added_between_others_and_the_value_says_why_it_fell() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 2), ("b", 1), ("c", 1)]);
    plan["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name": "Write CSV", "steps": [
        {"id": "w", "name": "Write", "size": 1, "after": ["c"]}]}));
    rig.set(A, plan);
    let begun = rig.report(A, json!([{"op": "done", "step": "a"}]));
    // 2 of 5.
    assert_eq!(begun["percent"]["value"], 40);
    let added = rig.report(
        X,
        json!([{"op": "add", "step": "zones", "name": "Read zones", "size": 3, "feature": "dates",
                "after": ["a"], "before": ["c"], "tasks": ["Old zones"], "reason": "Zones are in the file"}]),
    );
    let new = step(&added, "zones");
    assert_eq!(
        (&new["state"], &new["feature"]),
        (&json!("todo"), &json!("f1"))
    );
    assert_eq!(new["tasks"], json!([{"name": "Old zones", "done": false}]));
    assert_eq!(
        new["reason"],
        json!({"kind": "added", "text": "Zones are in the file", "at": added["updated"], "conversation": X})
    );
    assert_eq!(after(&added, "c"), ["b", "zones"]);
    assert_eq!(
        ids(&added),
        ["a", "b", "zones", "c", "w"],
        "before the first that waits for it"
    );
    // 2 of 8.
    assert_eq!(added["percent"]["value"], 25);
    let was = json!({"value": 40, "reason": "Zones are in the file", "at": added["updated"]});
    assert_eq!(added["percent"]["was"], was);

    // Behind the last it waits for, at the end of its feature, and in a new feature.
    let more = rig.report(
        A,
        json!([
            {"op": "add", "step": "a2", "name": "N", "size": 1, "feature": "Dates", "after": ["a"], "reason": "r"},
            {"op": "add", "step": "end", "name": "N", "size": 1, "feature": "Dates", "reason": "r"},
            {"op": "add", "step": "help", "name": "N", "size": 1, "feature": "Help", "reason": "r"}]),
    );
    assert_eq!(
        ids(&more),
        ["a", "a2", "b", "zones", "c", "end", "w", "help"]
    );
    let orders: Vec<u64> = more["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["order"].as_u64().unwrap())
        .collect();
    assert_eq!(orders, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert_eq!(more["features"][2]["name"], "Help");
    assert_eq!(step(&more, "help")["feature"], "f3");
    // It fell again before it passed 40: the first fall stands.
    assert_eq!(more["percent"]["was"], was);
    // 2 + 1 + 3 = 6 of 11 = 55
    let past = rig.report(
        A,
        json!([{"op": "done", "step": "b"}, {"op": "done", "step": "zones"}]),
    );
    assert_eq!(
        (&past["percent"]["value"], &past["percent"]["was"]),
        (&json!(55), &Value::Null)
    );
}

#[test]
fn the_parts_of_a_split_step_take_its_place() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 1), ("b", 4), ("c", 1)]));
    rig.report(
        A,
        json!([{"op": "done", "step": "a"}, {"op": "now", "step": "b", "text": "x", "share": 0.5}]),
    );
    let split = rig.report(
        A,
        json!([{"op": "split", "step": "b", "reason": "Two kinds of dates", "into": [
            {"id": "b", "name": "Old dates", "size": 2},
            {"id": "b-new", "name": "New dates", "size": 2, "tasks": ["One"]},
            {"id": "b-both", "name": "Both", "size": 1, "after": ["b", "b-new"]},
            {"id": "b-free", "name": "Free", "size": 1}]}]),
    );
    assert_eq!(ids(&split), ["a", "b", "b-new", "b-both", "b-free", "c"]);
    // Those that name no other part take what came before, and `c` waits for those nothing waits for.
    for id in ["b", "b-new", "b-free"] {
        assert_eq!(after(&split, id), ["a"], "{id}");
        let part = step(&split, id);
        assert_eq!(
            (&part["state"], &part["reason"]["kind"]),
            (&json!("todo"), &json!("split"))
        );
        assert_eq!(
            (&part["owners"], &part["feature"]),
            (&json!([]), &json!("f1"))
        );
    }
    assert_eq!(after(&split, "b-both"), ["b", "b-new"]);
    assert_eq!(after(&split, "c"), ["b-both", "b-free"]);
    // 1 + 4 × 0.5 = 3 of 6, and now 1 of 8 = 12.5.
    assert_eq!(split["percent"]["value"], 13);
    assert_eq!(split["percent"]["was"]["value"], 50);
    let change = &rig.changes(&split)[0];
    assert_eq!(
        (&change["op"], &change["step"]),
        (&json!("split"), &json!("b"))
    );
    // A part may come after a step of the plan and takes over what came before as well.
    let again = rig.report(
        A,
        json!([{"op": "split", "step": "b-free", "reason": "r", "into": [
            {"id": "one", "name": "One", "size": 1, "after": ["b-new"]},
            {"id": "two", "name": "Two", "size": 1, "after": ["one"]}]}]),
    );
    assert_eq!(
        (after(&again, "one"), after(&again, "two")),
        (
            vec!["a".to_owned(), "b-new".to_owned()],
            vec!["one".to_owned()]
        )
    );
    assert_eq!(after(&again, "c"), ["b-both", "two"]);
    let left: i64 = rig
        .db()
        .query_row("SELECT count(*) FROM plan_tasks WHERE step='b'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(left, 0);
}

#[test]
fn a_dropped_step_hands_on_what_came_before_it() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 1), ("c", 2), ("d", 1)]);
    plan["features"][0]["steps"][2]["after"] = json!(["a", "b"]);
    plan["features"][0]["steps"][3]["after"] = json!(["b", "c"]);
    rig.set(A, plan);
    let dropped = rig.report(
        A,
        json!([{"op": "drop", "step": "c", "reason": "Nobody needs it"}]),
    );
    let c = step(&dropped, "c");
    assert_eq!(
        (&c["state"], &c["reason"]["kind"]),
        (&json!("dropped"), &json!("dropped"))
    );
    assert_eq!(after(&dropped, "d"), ["b", "a"]);
    assert_eq!(dropped["percent"]["total"], 3);
    // The last open step is dropped: all that counts is done.
    let done = rig.report(
        A,
        json!([{"op": "done", "step": "a"}, {"op": "done", "step": "b"},
               {"op": "drop", "step": "d", "reason": "Not needed"}]),
    );
    assert_eq!(
        (&done["state"], &done["percent"]["value"]),
        (&json!("done"), &json!(100))
    );
    // A step that is added makes it go on.
    let on = rig.report(
        A,
        json!([{"op": "add", "step": "e", "name": "E", "size": 2, "feature": "Dates", "reason": "More"}]),
    );
    assert_eq!(
        (&on["state"], &on["percent"]["value"]),
        (&json!("active"), &json!(50))
    );
    let kept = rig.changes(&on);
    let row = |c: &Value| -> (String, u64, u64) {
        (
            c["op"].as_str().unwrap().to_owned(),
            c["before"].as_u64().unwrap(),
            c["after"].as_u64().unwrap(),
        )
    };
    let kept: Vec<_> = kept.iter().map(row).collect();
    let want = [
        ("add", 100, 50),
        ("drop", 67, 100),
        ("done", 33, 67),
        ("done", 0, 33),
        ("drop", 0, 0),
        ("set", 0, 0),
    ];
    assert_eq!(
        kept,
        want.map(|(op, b, a)| (op.to_owned(), b, a)),
        "the newest first"
    );
}

#[test]
fn size_name_and_place_change_with_who_said_so() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 1), ("b", 1), ("c", 1)]));
    rig.report(X, json!([{"op": "done", "step": "a"}]));
    let plan = rig.report(
        X,
        json!([{"op": "resize", "step": "b", "size": 4, "reason": "Three formats"},
               {"op": "rename", "step": "b", "name": "날짜 읽기/쓰기"},
               {"op": "move", "step": "c", "after": [], "reason": "It needs no dates"}]),
    );
    let (b, c) = (step(&plan, "b"), step(&plan, "c"));
    assert_eq!(
        (&b["size"], &b["name"]),
        (&json!(4), &json!("날짜 읽기/쓰기"))
    );
    assert_eq!(
        (&b["reason"]["kind"], &b["by"]["conversation"]),
        (&json!("resized"), &json!(X))
    );
    assert_eq!(
        (&c["after"], &c["reason"]["kind"]),
        (&json!([]), &json!("moved"))
    );
    assert_eq!(
        b["owners"],
        json!([]),
        "who plans a step does not work on it"
    );
    // 1 of 3 was 33, 1 of 6 is 17.
    assert_eq!(plan["percent"]["was"]["value"], 33);
    assert_eq!(plan["percent"]["was"]["reason"], "Three formats");
}

#[test]
fn a_report_falls_as_a_whole_from_what_was_on_screen() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 4), ("b", 1), ("c", 1)]));
    let begun = rig.report(A, json!([{"op": "done", "step": "a"}]));
    // 4 of 6.
    assert_eq!(begun["percent"]["value"], 67);
    let new = |id: &str, size: u32, reason: &str| json!({"op": "add", "step": id, "name": "N", "size": size, "feature": "F", "reason": reason});
    // 80 after the first change, 57 after the second, 50 at the end: nobody saw 80 or 57.
    let turned = rig.report(
        A,
        json!([{"op": "drop", "step": "b", "reason": "Nobody needs it"},
               new("d", 2, "A report"), new("e", 1, "A summary")]),
    );
    assert_eq!(turned["percent"]["value"], 50);
    assert_eq!(
        turned["percent"]["was"],
        json!({"value": 67, "reason": "A report", "at": turned["updated"]})
    );

    // More was done than was added: the value on screen only grows.
    let rig = Rig::new();
    rig.set(A, row(&[("a", 1), ("b", 1)]));
    let grown = rig.report(A, json!([{"op": "done", "step": "a"}, new("c", 1, "More")]));
    assert_eq!(
        (&grown["percent"]["value"], &grown["percent"]["was"]),
        (&json!(33), &Value::Null)
    );
}

#[test]
fn a_conversation_works_on_the_step_it_touched_last() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 1), ("c", 1), ("d", 1)]);
    for i in [0, 1] {
        plan["features"][0]["steps"][i]["state"] = json!("doing");
    }
    rig.set(A, plan);
    let of = |who: &str| store::step_of(&rig.db(), &rig.workspace, who).unwrap();
    assert_eq!(
        of(A).as_deref(),
        Some("b"),
        "the last one that came in progress"
    );
    assert_eq!(of(X), None);
    rig.report(
        A,
        json!([{"op": "start", "step": "c"}, {"op": "now", "step": "a", "text": "x"}]),
    );
    assert_eq!(of(A).as_deref(), Some("a"));
    // Another conversation works on it too, and a new name is no work.
    rig.report(
        X,
        json!([{"op": "start", "step": "b"}, {"op": "rename", "step": "a", "name": "New"}]),
    );
    assert_eq!((of(X).as_deref(), of(A).as_deref()), (Some("b"), Some("a")));
    rig.report(X, json!([{"op": "done", "step": "a"}]));
    assert_eq!(
        of(A).as_deref(),
        Some("c"),
        "a finished step is worked on by nobody"
    );
    rig.report(
        A,
        json!([{"op": "done", "step": "c"}, {"op": "done", "step": "b"}]),
    );
    assert_eq!((of(A), of(X)), (None, None));
}

fn plan_of(rig: &Rig) -> Plan {
    store::current(&rig.db(), &rig.workspace).unwrap().unwrap()
}

#[test]
fn the_plan_as_text_says_what_an_agent_needs_to_go_on() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 1), ("b", 2), ("c", 3), ("d", 1)]);
    plan["features"][0]["steps"][1]["tasks"] = json!(["One", "Two"]);
    plan["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name": "Write", "after": ["Dates"], "steps": [
        {"id": "w", "name": "Write rows", "size": 5, "after": ["c"]}]}));
    rig.set(A, plan);
    rig.report(
        A,
        json!([{"op": "done", "step": "a"}, {"op": "now", "step": "b", "text": "Reading zones"},
               {"op": "task_done", "step": "b", "task": "One"},
               {"op": "drop", "step": "d", "reason": "Not needed"}]),
    );
    rig.report(X, json!([{"op": "start", "step": "b"}, {"op": "resize", "step": "w", "size": 1, "reason": "Small"}]));
    rig.report(
        X,
        json!([{"op": "resize", "step": "w", "size": 5, "reason": "Large after all"}]),
    );
    assert_eq!(
        text(&plan_of(&rig), 6000),
        "Plan \"Export dates\" (active): 18%, 1 of 4 steps done, 1 dropped. It was at 29%: Large after \
         all. A step is: ID [size] state: name.\n\
         \n\
         Dates: 33%, 1 of 3\n\
         \x20 a [1] done: Step a\n\
         \x20 b [2] doing by claude-code/a and codex/x, after a: Step b (now: Reading zones). Open \
         tasks: Two\n\
         \x20 c [3] todo, after b: Step c\n\
         Write: 0%, 0 of 1, after Dates\n\
         \x20 w [5] todo, after c: Write rows"
    );
}

/// A plan of `features` features with `each` steps, with the longest words there are.
fn wide(features: usize, each: usize, begun: usize) -> Value {
    let long = |start: String| {
        format!("{start}{}", "-x".repeat(20))
            .chars()
            .take(40)
            .collect::<String>()
    };
    let features: Vec<Value> = (0..features)
        .map(|f| {
            let steps: Vec<Value> = (0..each)
                .map(|s| {
                    let place = f * each + s;
                    let after: Vec<String> = (place > 0).then(|| long(format!("s{}", place - 1))).into_iter().collect();
                    let state = match place {
                        p if p < begun => "done",
                        p if p == begun => "doing",
                        _ => "todo",
                    };
                    json!({"id": long(format!("s{place}")), "name": long(format!("Name {place} ")), "size": 3,
                           "after": after, "state": state, "tasks": ["First task", "Second task"]})
                })
                .collect();
            json!({"name": long(format!("Feature {f} ")), "steps": steps})
        })
        .collect();
    json!({"title": "A wide plan", "features": features})
}

#[test]
fn a_long_plan_says_what_is_left_out_of_its_text() {
    for (features, each, begun) in [
        (6, 10, 30),
        (1, 60, 0),
        (60, 1, 59),
        (8, 50, 200),
        (60, 6, 0),
    ] {
        let rig = Rig::new();
        rig.set(A, wide(features, each, begun));
        let plan = plan_of(&rig);
        let whole = text(&plan, usize::MAX);
        // One character too long: every step is there, and only tasks are left out.
        let almost = whole.chars().count() - 1;
        let said = text(&plan, almost);
        let only_tasks = "\n\nNot shown: the tasks of steps not begun. get_plan with the name of a \
                          feature shows all of its steps and tasks.";
        let is_all_begun = begun + 1 == features * each;
        assert_eq!(said.ends_with(only_tasks), !is_all_begun, "{said}");
        for limit in [almost, 6000, 2000, 700] {
            let said = text(&plan, limit);
            let name = format!("{features} × {each}, {limit}: {said}");
            assert!(
                said.chars().count() <= limit,
                "{} characters in {name}",
                said.chars().count()
            );
            let steps = said.lines().filter(|line| line.starts_with("  s")).count();
            let note = said.split("Not shown: ").nth(1);
            // What is not left out is not named: `0 steps` tells nothing.
            let left: usize = match note.and_then(|note| note.split_once(" step")) {
                Some((count, _)) if !note.unwrap().starts_with("the tasks") => {
                    count.parse().unwrap()
                }
                _ => 0,
            };
            assert_eq!(steps + left, features * each, "{name}");
            assert!(!said.contains("Not shown: 0"), "{name}");
            let hidden = said.lines().any(|line| {
                let of_a_step = line.starts_with("  s") && !line.contains(" done");
                of_a_step && !line.contains("Open tasks")
            });
            let tasks = note.is_some_and(|note| note.contains("the tasks of steps not begun"));
            assert_eq!(tasks, hidden, "{name}");
            // The step in progress goes before all others.
            assert!(said.contains(" doing by claude-code/a"), "{name}");
        }
        assert!(
            !whole.contains("Not shown") && whole.contains("Open tasks: First task; Second task")
        );
    }
}

#[test]
fn a_plan_whose_steps_were_all_dropped_goes_on_without_a_step() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 2), ("b", 1)]));
    let half = rig.report(A, json!([{"op": "done", "step": "a"}]));
    assert_eq!(half["percent"]["value"], 67);
    let drop = |id: &str| json!({"op": "drop", "step": id, "reason": "Not needed"});
    let empty = rig.report(A, json!([drop("a"), drop("b")]));
    assert_eq!(
        (&empty["state"], &empty["percent"]["value"]),
        (&json!("active"), &json!(0))
    );
    assert_eq!(empty["percent"]["was"]["value"], 67);
    assert_eq!(rig.show(), empty, "it is still the plan of the project");
    // Another conversation puts its plan in the place of it only with the reason.
    let (said, kind) = rig.refused(X, "plan", row(&[("c", 1)]));
    assert_eq!(kind, "conflict");
    assert_eq!(
        said,
        "The project has a plan already: \"Export dates\", and it has no step left. Put new steps in \
         with report_progress and add, or send replace with the reason when the person asked for a \
         new plan."
    );
    let add = |id: &str| json!({"op": "add", "step": id, "name": "New", "size": 1, "feature": "Dates", "reason": "More"});
    let on = rig.report(X, json!([add("c")]));
    assert_eq!(
        (&on["state"], &on["percent"]["value"]),
        (&json!("active"), &json!(0))
    );
    let done = rig.report(X, json!([{"op": "done", "step": "c"}]));
    assert_eq!(
        (&done["state"], &done["percent"]["value"]),
        (&json!("done"), &json!(100))
    );
    // One that is done and loses its last step is not done any more.
    let empty = rig.report(X, json!([drop("c")]));
    assert_eq!(empty["state"], "active");
    let mut plan = row(&[("d", 1)]);
    plan["replace"] = json!("The person asked for something else");
    let next = rig.set(X, plan);
    assert_eq!(
        (&next["number"], &next["state"]),
        (&json!(2), &json!("active"))
    );
    let old = rig.ok("plan.show", json!({ "plan": empty["id"] }));
    assert_eq!(old["state"], "replaced");
}

#[test]
fn a_step_that_has_not_begun_has_no_finished_task() {
    let rig = Rig::new();
    let tasks = json!([{"name": "One", "done": true}, "Two"]);
    let done = |plan: &Value, id: &str| -> Vec<bool> {
        let tasks = step(plan, id)["tasks"].as_array().unwrap().clone();
        tasks.iter().map(|t| t["done"] == true).collect()
    };
    let mut plan = row(&[("a", 1), ("b", 1), ("c", 1)]);
    for i in 0..3 {
        plan["features"][0]["steps"][i]["tasks"] = tasks.clone();
    }
    plan["features"][0]["steps"][1]["state"] = json!("doing");
    plan["features"][0]["steps"][2]["state"] = json!("done");
    let set = rig.set(A, plan);
    assert_eq!(done(&set, "a"), [false, false]);
    assert_eq!(done(&set, "b"), [true, false], "this one has begun");
    assert_eq!(done(&set, "c"), [true, true]);
    let added = rig.report(
        A,
        json!([{"op": "add", "step": "d", "name": "D", "size": 1, "feature": "Dates", "tasks": tasks,
                "reason": "r"},
               {"op": "split", "step": "a", "reason": "r", "into": [
                {"id": "a1", "name": "A1", "size": 1, "tasks": tasks},
                {"id": "a2", "name": "A2", "size": 1, "tasks": tasks, "state": "doing"}]}]),
    );
    assert_eq!(done(&added, "d"), [false, false]);
    assert_eq!(done(&added, "a1"), [false, false]);
    assert_eq!(done(&added, "a2"), [true, false]);
    // What was not finished then does not count when the step begins.
    let begun = rig.report(A, json!([{"op": "start", "step": "d"}]));
    assert_eq!(step(&begun, "d")["part"], 0.0);
}

#[test]
fn the_parts_of_a_split_step_say_how_far_they_are() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 2), ("b", 2)]);
    plan["ask"] = json!(true);
    rig.set(A, plan);
    let split = |step: &str, first: Value, second: Value| {
        json!([{"op": "split", "step": step, "reason": "Two kinds", "into": [
            {"id": format!("{step}-1"), "name": "One", "size": 1, "state": first},
            {"id": format!("{step}-2"), "name": "Two", "size": 1, "state": second}]}])
    };
    let still = rig.report(A, split("b", json!("todo"), Value::Null));
    assert_eq!(still["state"], "proposed", "nothing has begun");
    let begun = rig.report(X, split("a", json!("done"), json!("doing")));
    assert_eq!(begun["state"], "active", "its first step has begun");
    let (one, two) = (step(&begun, "a-1"), step(&begun, "a-2"));
    assert_eq!(
        (&one["state"], &one["owners"], &one["part"]),
        (&json!("done"), &json!([X]), &json!(1.0))
    );
    assert_eq!(
        (&two["state"], &two["owners"]),
        (&json!("doing"), &json!([X]))
    );
    // Nobody saw when they began and ended.
    assert_eq!(
        (&one["started"], &one["ended"]),
        (&Value::Null, &Value::Null)
    );
    // 1 of 4
    assert_eq!(begun["percent"]["value"], 25);
    // The last open step is split into parts that are finished: all of the plan is done.
    let done = rig.report(
        A,
        json!([{"op": "done", "step": "b-1"}, {"op": "done", "step": "b-2"}]),
    );
    assert_eq!(done["state"], "active");
    let done = rig.report(A, split("a-2", json!("done"), json!("done")));
    assert_eq!(
        (&done["state"], &done["percent"]["value"]),
        (&json!("done"), &json!(100))
    );
}

#[test]
fn a_step_is_moved_without_a_reason() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 1), ("b", 1), ("c", 1)]));
    let moves = |more: Value| {
        let mut change = json!({"op": "move", "step": "c", "after": ["a"]});
        if !more.is_null() {
            change["reason"] = more;
        }
        rig.report(A, json!([change]))
    };
    let plan = moves(Value::Null);
    assert_eq!(after(&plan, "c"), ["a"]);
    assert_eq!(step(&plan, "c")["reason"], Value::Null);
    assert_eq!(rig.changes(&plan)[0]["reason"], Value::Null);
    let plan = moves(json!("It needs no zones"));
    assert_eq!(step(&plan, "c")["reason"]["text"], "It needs no zones");
    // The reason of the move before says nothing of this one, that of another change stays.
    assert_eq!(step(&moves(Value::Null), "c")["reason"], Value::Null);
    rig.report(
        A,
        json!([{"op": "resize", "step": "c", "size": 3, "reason": "Larger"}]),
    );
    assert_eq!(step(&moves(Value::Null), "c")["reason"]["text"], "Larger");
}

#[test]
fn a_lower_share_makes_the_value_fall_without_a_reason() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 1), ("b", 1)]));
    let share = |step: &str, share: f64| {
        rig.report(
            A,
            json!([{"op": "now", "step": step, "text": "Reading", "share": share}]),
        )
    };
    assert_eq!(share("a", 0.8)["percent"]["value"], 40);
    let fallen = share("a", 0.2);
    assert_eq!(fallen["percent"]["value"], 10);
    assert_eq!(
        fallen["percent"]["was"],
        json!({"value": 40, "reason": "", "at": fallen["updated"]})
    );
}

#[test]
fn a_step_that_is_taken_up_again_needs_no_reason() {
    let rig = Rig::new();
    rig.set(A, row(&[("a", 1), ("b", 1)]));
    rig.report(A, json!([{"op": "done", "step": "a"}]));
    let again = rig.report(X, json!([{"op": "reopen", "step": "a"}]));
    assert_eq!(step(&again, "a")["state"], "doing");
    // The value stands alone in the window.
    assert_eq!(
        again["percent"]["was"],
        json!({"value": 50, "reason": "", "at": again["updated"]})
    );
}

/// An agent whose MCP server ended before the answer reports once more.
#[test]
fn a_change_that_is_reported_again_is_kept_once() {
    let rig = Rig::new();
    let mut plan = row(&[("a", 2), ("b", 2)]);
    plan["features"][0]["steps"][0]["tasks"] = json!(["Parse", "Print"]);
    rig.set(A, plan);
    let ops = |plan: &Value| -> Vec<Value> {
        let kept = rig.changes(plan);
        kept.iter().rev().map(|c| c["op"].clone()).collect()
    };
    let mut last = Value::Null;
    for change in [
        json!({"op": "start", "step": "a"}),
        json!({"op": "now", "step": "a", "text": "Reading", "share": 0.5}),
        json!({"op": "task_done", "step": "a", "task": "Parse"}),
        json!({"op": "done", "step": "a"}),
    ] {
        rig.report(A, json!([change]));
        last = rig.report(A, json!([change]));
    }
    assert_eq!(ops(&last), ["set", "start", "now", "task_done", "done"]);
    // Another conversation that begins the same step is news.
    rig.report(A, json!([{"op": "start", "step": "b"}]));
    let two = rig.report(X, json!([{"op": "start", "step": "b"}]));
    assert_eq!(ops(&two)[5..], ["start", "start"]);
}

/// The same for a plan, also one that replaced another: the agent waited for the answer, so nothing
/// was reported on it yet.
#[test]
fn a_plan_that_is_sent_again_is_kept_once() {
    let rig = Rig::new();
    let sent = row(&[("a", 2), ("b", 2)]);
    let first = rig.set(A, sent.clone());
    let again = rig.set(A, sent.clone());
    assert_eq!(again, first);
    assert_eq!(rig.changes(&again).len(), 1);
    rig.report(A, json!([{"op": "start", "step": "a"}]));

    let mut other = row(&[("c", 2)]);
    other["replace"] = json!("The person asked for less");
    let second = rig.set(A, other.clone());
    assert_ne!(second["id"], first["id"]);
    assert_eq!(rig.set(A, other.clone()), second);
    assert_eq!(rig.changes(&second).len(), 1);

    // What differs is news, and so is the plan of another conversation.
    other["title"] = json!("Another title");
    let third = rig.set(A, other.clone());
    assert_ne!(third["id"], second["id"]);
    assert_ne!(rig.set(X, other)["id"], third["id"]);
}
