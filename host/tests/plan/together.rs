//! Reports of several conversations, whole or not at all (docs/desktop.md section 8.2), and how long
//! one takes in the largest plan.
use crate::rig::{Rig, row, step};
use serde_json::{Value, json};
use std::sync::Barrier;

const A: &str = "claude-code/a";
const X: &str = "codex/x";

#[test]
fn a_report_whose_last_change_is_wrong_stores_nothing() {
    let rig = Rig::new();
    let steps: Vec<(String, u32)> = (0..40).map(|i| (format!("s{i}"), 1)).collect();
    let steps: Vec<(&str, u32)> = steps
        .iter()
        .map(|(id, size)| (id.as_str(), *size))
        .collect();
    let set = rig.set(A, row(&steps));
    let before = rig.rows();
    let mut changes: Vec<Value> = (0..39)
        .map(|i| json!({"op": "done", "step": format!("s{i}")}))
        .collect();
    changes.push(json!({"op": "done", "step": "s40"}));
    let (said, _) = rig.refused(A, "changes", json!(changes));
    assert!(
        said.starts_with("Change 40 (done): the plan has no step \"s40\"."),
        "{said}"
    );
    assert_eq!(rig.rows(), before);
    assert_eq!(rig.show(), set);
    changes.pop();
    let done = rig.report(A, json!(changes));
    // 39 of 40 = 97.5
    assert_eq!(done["percent"]["value"], 98);
    assert_eq!(rig.changes(&done).len(), 40);
}

#[test]
fn two_conversations_that_report_at_the_same_moment_are_taken_one_after_the_other() {
    let rig = Rig::new();
    let mut plan = row(&[("both", 5), ("mine", 5), ("theirs", 5)]);
    let tasks: Vec<String> = (0..20).map(|i| format!("Task {i}")).collect();
    plan["features"][0]["steps"][0]["tasks"] = json!(tasks);
    rig.set(A, plan);
    let start = Barrier::new(2);
    std::thread::scope(|scope| {
        for (who, own, first) in [(A, "mine", 0), (X, "theirs", 10)] {
            let (rig, start) = (&rig, &start);
            scope.spawn(move || {
                start.wait();
                for i in 0..10 {
                    rig.report(
                        who,
                        json!([{"op": "task_done", "step": "both", "task": format!("Task {}", first + i)},
                               {"op": "now", "step": own, "text": "Working", "share": f64::from(i + 1) / 10.0}]),
                    );
                }
            });
        }
    });
    let plan = rig.show();
    let both = step(&plan, "both");
    assert!(
        both["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["done"] == true),
        "no report is lost"
    );
    let mut owners: Vec<&str> = both["owners"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o.as_str().unwrap())
        .collect();
    owners.sort_unstable();
    assert_eq!(owners, [A, X]);
    assert_eq!(
        (&step(&plan, "mine")["part"], &step(&plan, "theirs")["part"]),
        (&json!(1.0), &json!(1.0))
    );
    let mut changes = rig.changes(&plan);
    changes.reverse();
    assert_eq!(changes.len(), 41);
    for pair in changes.windows(2) {
        assert_eq!(
            pair[0]["after"], pair[1]["before"],
            "each saw the plan as the one before left it"
        );
    }
    // The two changes of a report stand together.
    for pair in changes[1..].chunks(2) {
        assert_eq!(pair[0]["conversation"], pair[1]["conversation"]);
        assert_eq!(
            (&pair[0]["op"], &pair[1]["op"]),
            (&json!("task_done"), &json!("now"))
        );
    }
}

#[test]
fn two_conversations_that_make_a_plan_at_the_same_moment_make_one() {
    let rig = Rig::new();
    let start = Barrier::new(2);
    let replies: Vec<Value> = std::thread::scope(|scope| {
        let threads: Vec<_> = ["a", "b"]
            .map(|conversation| {
                let (rig, start) = (&rig, &start);
                scope.spawn(move || {
                    start.wait();
                    rig.rpc(
                        "plan.set",
                        json!({"agent": "claude-code", "conversation": conversation,
                               "plan": row(&[(conversation, 1)]), "change": conversation}),
                    )
                })
            })
            .into();
        threads.into_iter().map(|t| t.join().unwrap()).collect()
    });
    let made: Vec<&Value> = replies
        .iter()
        .filter(|r| r.get("result").is_some())
        .collect();
    assert_eq!(made.len(), 1, "{replies:?}");
    let refused = replies.iter().find(|r| r.get("error").is_some()).unwrap();
    assert_eq!(refused["error"]["data"]["kind"], "conflict");
    assert_eq!(rig.show(), made[0]["result"]);
}

#[test]
fn a_report_on_a_plan_of_400_steps_writes_what_it_names_and_takes_no_more_than_20_ms() {
    let rig = Rig::new();
    let features: Vec<Value> = (0..40)
        .map(|f| {
            let steps: Vec<Value> = (0..10)
                .map(|s| {
                    let place = f * 10 + s;
                    let after: Vec<String> = (place > 0).then(|| format!("s{}", place - 1)).into_iter().collect();
                    json!({"id": format!("s{place}"), "name": format!("Step number {place}"), "size": 3,
                           "after": after, "tasks": ["First", "Second", "Third"]})
                })
                .collect();
            json!({"name": format!("Feature {f}"), "steps": steps})
        })
        .collect();
    rig.set(
        A,
        json!({"title": "The largest plan", "features": features}),
    );
    rig.db()
        .execute_batch(
            "CREATE TABLE written(what TEXT);
             CREATE TRIGGER s AFTER INSERT ON plan_steps BEGIN INSERT INTO written VALUES ('step'); END;
             CREATE TRIGGER t AFTER INSERT ON plan_tasks BEGIN INSERT INTO written VALUES ('task'); END;
             CREATE TRIGGER f AFTER INSERT ON plan_features BEGIN INSERT INTO written VALUES ('feature'); END;",
        )
        .unwrap();
    let mut times: Vec<f64> = (0..21)
        .map(|i| {
            let changes = json!([{"op": "done", "step": format!("s{i}")},
                                 {"op": "start", "step": format!("s{}", i + 1), "now": "Reading dates"},
                                 {"op": "task_done", "step": format!("s{}", i + 1), "task": "First"}]);
            let (reply, took) = rig.timed("plan.report", rig.write(A, "changes", changes));
            assert!(reply.get("result").is_some(), "{reply}");
            took.as_secs_f64() * 1000.0
        })
        .collect();
    let count = |what: &str| -> i64 {
        rig.db()
            .query_row("SELECT count(*) FROM written WHERE what=?1", [what], |r| {
                r.get(0)
            })
            .unwrap()
    };
    // Two steps with three tasks each, 21 times: what a report costs does not grow with the plan.
    assert_eq!(
        (count("step"), count("task"), count("feature")),
        (42, 21 * 6, 0)
    );
    times.sort_by(f64::total_cmp);
    // The middle one: other work on the computer slows single ones down.
    println!(
        "a report takes {:.1} ms, the slowest {:.1} ms",
        times[10], times[20]
    );
    // A build without optimization spends most of the time on the JSON of the answer.
    if !cfg!(debug_assertions) {
        assert!(times[10] <= 20.0, "{times:?}");
    }
}
