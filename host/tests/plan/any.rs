//! Whatever agents report in whatever order: what chapter 8 of docs/desktop.md says of every plan holds
//! after each report.
use crate::rig::{Rig, row};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// Numbers that are the same in every run.
struct Dice(u64);

impl Dice {
    fn below(&mut self, most: usize) -> usize {
        // xorshift64
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % most as u64) as usize
    }

    fn one_of<'a>(&mut self, list: &'a [String]) -> &'a str {
        &list[self.below(list.len())]
    }
}

fn change(dice: &mut Dice, ids: &[String], new: &mut usize) -> Value {
    let step = dice.one_of(ids).to_owned();
    let mut next = || {
        *new += 1;
        format!("n{new}")
    };
    match dice.below(11) {
        0 => json!({"op": "start", "step": step, "now": "Reading"}),
        1 => {
            json!({"op": "now", "step": step, "text": "Reading", "share": dice.below(11) as f64 / 10.0})
        }
        2 => json!({"op": "task_done", "step": step, "task": "One"}),
        3 | 4 => json!({"op": "done", "step": step}),
        5 => json!({"op": "reopen", "step": step}),
        6 => {
            json!({"op": "add", "step": next(), "name": "N", "size": 1 + dice.below(5), "feature": "Dates",
            "after": [dice.one_of(ids)], "before": [dice.one_of(ids)], "tasks": ["One", "Two"], "reason": "r"})
        }
        7 => {
            let (one, two) = (next(), next());
            let state = ["todo", "doing", "done"][dice.below(3)];
            json!({"op": "split", "step": step, "reason": "r", "into": [
                {"id": one, "name": "P", "size": 1, "state": state, "tasks": ["One"]},
                {"id": two, "name": "Q", "size": 2, "after": [dice.one_of(&[one.clone(), step.clone()])]}]})
        }
        8 => json!({"op": "drop", "step": step, "reason": "r"}),
        9 => json!({"op": "resize", "step": step, "size": 1 + dice.below(5), "reason": "r"}),
        _ => json!({"op": "move", "step": step, "after": [dice.one_of(ids), dice.one_of(ids)]}),
    }
}

/// What has to be true of a plan that is not proposed.
fn holds(plan: &Value) -> Result<(), String> {
    let steps = plan["steps"].as_array().unwrap();
    let state = |step: &Value| step["state"].as_str().unwrap().to_owned();
    let id = |step: &Value| step["id"].as_str().unwrap().to_owned();
    let counting: HashMap<String, &Value> = steps
        .iter()
        .filter(|step| state(step) != "dropped")
        .map(|step| (id(step), step))
        .collect();
    let value = plan["percent"]["value"].as_u64().unwrap();
    let all = !counting.is_empty() && counting.values().all(|step| state(step) == "done");
    let check = |ok: bool, what: String| if ok { Ok(()) } else { Err(what) };
    check(
        (plan["state"] == "done") == all,
        format!("state {}", plan["state"]),
    )?;
    check((value == 100) == all, format!("value {value}"))?;
    let (mut done, mut total) = (0.0, 0.0);
    for (name, step) in &counting {
        let size = step["size"].as_f64().unwrap();
        let tasks = step["tasks"].as_array().unwrap();
        let finished = tasks.iter().filter(|task| task["done"] == true).count();
        let part = match state(step).as_str() {
            "done" => 1.0,
            "todo" => 0.0,
            _ if tasks.is_empty() => step["share"].as_f64().unwrap_or(0.0),
            _ => finished as f64 / tasks.len() as f64,
        };
        done += size * part;
        total += size;
        check(
            state(step) != "todo" || finished == 0,
            format!("{name} has not begun"),
        )?;
        check(
            state(step) != "done" || finished == tasks.len(),
            format!("{name} is finished"),
        )?;
        check(
            state(step) == "doing" || step["now"].is_null(),
            format!("{name} has a now"),
        )?;
        check(
            state(step) == "todo" || step["owners"].as_array().is_some_and(|all| !all.is_empty()),
            format!("{name} has no owner"),
        )?;
        let after: Vec<&str> = step["after"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a.as_str().unwrap())
            .collect();
        let once: HashSet<&&str> = after.iter().collect();
        check(
            once.len() == after.len(),
            format!("{name} waits twice: {after:?}"),
        )?;
        for before in &after {
            check(
                counting.contains_key(*before),
                format!("{name} waits for {before}"),
            )?;
        }
    }
    if !all && total > 0.0 {
        let by_hand = (100.0 * done / total + 1e-9).round().min(99.0) as u64;
        check(
            value == by_hand,
            format!("value {value}, by hand {by_hand}"),
        )?;
    }
    if let Some(was) = plan["percent"]["was"]["value"].as_u64() {
        check(
            value <= was && value < 100,
            format!("was {was} beside {value}"),
        )?;
    }
    // Every step can be reached by going back to one that waits for nothing.
    let mut free: HashSet<&str> = HashSet::new();
    while free.len() < counting.len() {
        let more: Vec<&str> = counting
            .iter()
            .filter(|(name, step)| {
                !free.contains(name.as_str())
                    && step["after"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|a| free.contains(a.as_str().unwrap()))
            })
            .map(|(name, _)| name.as_str())
            .collect();
        check(!more.is_empty(), "a circle".to_owned())?;
        free.extend(more);
    }
    Ok(())
}

/// Whether a change can say what the plan says already.
fn repeats(change: &Value) -> bool {
    matches!(
        change["op"].as_str(),
        Some("start" | "now" | "task_done" | "done" | "move")
    )
}

#[test]
fn what_is_true_of_every_plan_stays_true_whatever_is_reported() {
    for seed in 1..=8 {
        let rig = Rig::new();
        let mut dice = Dice(seed * 7_919);
        let mut plan = rig.set(
            "claude-code/a",
            row(&[("a", 1), ("b", 3), ("c", 2), ("d", 5)]),
        );
        let mut new = 0;
        let mut taken = 0;
        let mut last = rig.changes(&plan)[0]["id"].as_i64();
        for _ in 0..80 {
            let named = |step: &&Value| step["state"] != "dropped";
            let mut ids: Vec<String> = Vec::new();
            for step in plan["steps"].as_array().unwrap().iter().filter(named) {
                ids.push(step["id"].as_str().unwrap().to_owned());
            }
            if ids.is_empty() {
                new += 1;
                let id = format!("n{new}");
                let add = json!([{"op": "add", "step": id, "name": "N", "size": 1,
                    "feature": "Dates", "reason": "r"}]);
                plan = rig.report("codex/x", add);
                last = rig.changes(&plan)[0]["id"].as_i64();
                holds(&plan).unwrap();
                continue;
            }
            let count = 1 + dice.below(3);
            let changes: Vec<Value> = (0..count)
                .map(|_| change(&mut dice, &ids, &mut new))
                .collect();
            let who = ["claude-code/a", "codex/x"][dice.below(2)];
            let before = rig.show();
            let reply = rig.rpc("plan.report", rig.write(who, "changes", json!(changes)));
            if reply["error"].is_object() {
                assert_eq!(rig.show(), before, "a refused report stores nothing");
                continue;
            }
            taken += 1;
            plan = reply["result"].clone();
            assert_eq!(rig.show(), plan, "what is shown is what was stored");
            holds(&plan)
                .unwrap_or_else(|what| panic!("{what} after {changes:?} of seed {seed}: {plan}"));
            // The changes lead from the value before to the one after without a gap, in the order in
            // which they were sent. One that only says again what the plan says is not kept.
            let mut kept = rig.changes(&plan);
            kept.retain(|change| change["id"].as_i64() > last);
            last = kept.first().map_or(last, |change| change["id"].as_i64());
            let mut at = before["percent"]["value"].clone();
            let mut sent = changes.iter();
            for change in kept.iter().rev() {
                assert_eq!(change["before"], at, "{changes:?}");
                at = change["after"].clone();
                let is_it =
                    |one: &Value| one["op"] == change["op"] && one["step"] == change["step"];
                for other in sent.by_ref().take_while(|one| !is_it(one)) {
                    assert!(repeats(other), "{other} is not kept: {changes:?}");
                }
            }
            assert!(sent.all(repeats), "{changes:?}, kept {kept:?}");
            assert_eq!(at, plan["percent"]["value"]);
        }
        assert!(taken > 15, "seed {seed}: {taken} reports were taken");
    }
}
