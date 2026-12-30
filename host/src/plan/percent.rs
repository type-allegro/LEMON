//! How far a plan is (docs/desktop.md section 8.4). The rule is here once: for the plan, for each of
//! its features and for the part of one step.
use super::model::{Percent, Plan, Step, StepState, Task, Was};

/// How far a step is, 0 to 1. The finished share of its tasks goes before the share an agent gave.
pub fn part(state: StepState, tasks: &[Task], share: Option<f64>) -> f64 {
    match state {
        StepState::Done => 1.0,
        StepState::Todo | StepState::Dropped => 0.0,
        StepState::Doing if tasks.is_empty() => share.unwrap_or(0.0),
        StepState::Doing => {
            let done = tasks.iter().filter(|task| task.done).count();
            done as f64 / tasks.len() as f64
        }
    }
}

/// The percentage of some steps, without what it was before. Steps that are dropped count for
/// nothing. 100 means that every step that counts is finished, so an open one keeps it at 99.
pub fn of<'a>(steps: impl IntoIterator<Item = &'a Step>) -> Percent {
    let (mut done, mut total, mut open) = (0.0, 0, false);
    for step in steps {
        if step.state != StepState::Dropped {
            done += f64::from(step.size) * part(step.state, &step.tasks, step.share);
            total += step.size;
            open |= step.state != StepState::Done;
        }
    }
    let value = match (total, open) {
        (0, _) => 0,
        (_, false) => 100,
        // Thirds of a step do not add up exactly: a half that comes out a hair too low is a half.
        (_, true) => ((100.0 * done / f64::from(total) + 1e-9).round() as u32).min(99),
    };
    Percent {
        value,
        done,
        total,
        estimate: open,
        was: None,
    }
}

/// Whether no step of the plan counts: all of them were dropped.
pub fn is_empty(plan: &Plan) -> bool {
    let mut steps = plan.steps.iter();
    steps.all(|step| step.state == StepState::Dropped)
}

/// What the window says beside the value after a change: the value before it fell and why, until
/// the value has passed it again. A plan that falls again before that keeps the first fall, whose
/// value it has not passed yet. Nothing is above 100, so reaching it is passing it.
pub fn was(held: Option<Was>, before: u32, after: u32, reason: &str, at: i64) -> Option<Was> {
    let held = held.filter(|was| after <= was.value && after < 100);
    if held.is_none() && after < before {
        return Some(Was {
            value: before,
            reason: reason.to_owned(),
            at,
        });
    }
    held
}

/// Works out every number of the plan from its steps. `was` stays as it is.
pub fn fill(plan: &mut Plan) {
    for step in &mut plan.steps {
        step.part = part(step.state, &step.tasks, step.share);
    }
    for feature in &mut plan.features {
        feature.percent = of(plan.steps.iter().filter(|s| s.feature == feature.id)).value;
    }
    plan.percent = Percent {
        was: plan.percent.was.take(),
        ..of(&plan.steps)
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::model::{Source, SourceKind};
    use StepState::{Doing, Done, Dropped, Todo};

    fn step(size: u32, state: StepState) -> Step {
        Step {
            id: "s".to_owned(),
            feature: "f1".to_owned(),
            name: "Step".to_owned(),
            size,
            after: Vec::new(),
            state,
            now: None,
            share: None,
            tasks: Vec::new(),
            owners: Vec::new(),
            started: None,
            ended: None,
            order: 0,
            by: Source {
                kind: SourceKind::Claim,
                conversation: None,
                at: 0,
            },
            reason: None,
            part: 0.0,
            minutes: None,
            undone: None,
        }
    }

    fn shared(size: u32, share: f64) -> Step {
        Step {
            share: Some(share),
            ..step(size, Doing)
        }
    }

    /// A step in progress with `done` of `all` tasks finished.
    fn tasks(size: u32, done: usize, all: usize) -> Step {
        let task = |i| Task {
            name: format!("Task {i}"),
            done: i < done,
        };
        Step {
            tasks: (0..all).map(task).collect(),
            ..step(size, Doing)
        }
    }

    #[test]
    fn the_percentage_is_what_a_person_works_out_by_hand() {
        let long = |doing: Step| {
            let mut steps = vec![step(1, Done); 399];
            steps.push(doing);
            steps
        };
        // Name, steps, value, done, total, estimate.
        type Case = (&'static str, Vec<Step>, u32, f64, u32, bool);
        let cases: Vec<Case> = vec![
            ("nothing", vec![], 0, 0.0, 0, false),
            // 0 of 3 + 2
            (
                "not begun",
                vec![step(3, Todo), step(2, Todo)],
                0,
                0.0,
                5,
                true,
            ),
            // 3 of 3 + 5 = 37.5, a half goes up
            (
                "one of two",
                vec![step(3, Done), step(5, Todo)],
                38,
                3.0,
                8,
                true,
            ),
            // 4 × 1/4 = 1 of 4 + 4 = 12.5
            (
                "a quarter of the tasks",
                vec![tasks(4, 1, 4), step(4, Todo)],
                13,
                1.0,
                8,
                true,
            ),
            // 5 × 0.3 = 1.5 of 10
            (
                "a share",
                vec![shared(5, 0.3), step(5, Todo)],
                15,
                1.5,
                10,
                true,
            ),
            // Tasks 1/2 go before the share 0.9: 2 × 0.5 = 1 of 4
            (
                "tasks and a share",
                vec![
                    Step {
                        share: Some(0.9),
                        ..tasks(2, 1, 2)
                    },
                    step(2, Todo),
                ],
                25,
                1.0,
                4,
                true,
            ),
            // In progress and nobody said how far: 0
            (
                "no word of it",
                vec![step(2, Doing), step(2, Done)],
                50,
                2.0,
                4,
                true,
            ),
            // The dropped 5 is out: 1 of 1 + 3
            (
                "a dropped step",
                vec![step(1, Done), step(5, Dropped), step(3, Todo)],
                25,
                1.0,
                4,
                true,
            ),
            // What is left of the plan is finished
            (
                "all that counts is done",
                vec![step(2, Done), step(5, Dropped)],
                100,
                2.0,
                2,
                false,
            ),
            (
                "all done",
                vec![step(2, Done), step(3, Done)],
                100,
                5.0,
                5,
                false,
            ),
            ("all dropped", vec![step(2, Dropped)], 0, 0.0, 0, false),
            // 399 of 400 = 99.75, and a step is open
            ("one of 400 open", long(step(1, Todo)), 99, 399.0, 400, true),
            // Every task is ticked and the step is not finished: 400 of 400, and still 99
            (
                "open with all its tasks",
                long(tasks(1, 2, 2)),
                99,
                400.0,
                400,
                true,
            ),
            // 1 of 400 = 0.25
            (
                "one of 400 done",
                [vec![step(1, Done)], vec![step(1, Todo); 399]].concat(),
                0,
                1.0,
                400,
                true,
            ),
            // 1/3 + 1/3 + 1/3 of 1 + 1 + 1 + 5 = 12.5
            (
                "three thirds",
                vec![
                    tasks(1, 1, 3),
                    tasks(1, 1, 3),
                    tasks(1, 1, 3),
                    step(5, Todo),
                ],
                13,
                1.0,
                8,
                true,
            ),
        ];
        for (name, steps, value, done, total, estimate) in cases {
            let got = of(&steps);
            assert_eq!(
                (got.value, got.total, got.estimate),
                (value, total, estimate),
                "{name}"
            );
            assert!((got.done - done).abs() < 1e-9, "{name}: {}", got.done);
            assert_eq!(got.was, None, "{name}");
        }
    }

    #[test]
    fn a_fallen_value_is_told_until_it_is_passed_again() {
        // Name, the values one after the other, what `was` says after each of them.
        type Case = (&'static str, &'static [u32], &'static [Option<u32>]);
        let cases: [Case; 6] = [
            ("rises", &[10, 20, 20], &[None, None]),
            (
                "falls and stays below",
                &[54, 45, 50],
                &[Some(54), Some(54)],
            ),
            (
                "comes back to the same",
                &[54, 45, 54],
                &[Some(54), Some(54)],
            ),
            ("passes the old value", &[54, 45, 55], &[Some(54), None]),
            // 54 is not passed yet, so the second fall, from 50, does not hide it.
            (
                "falls twice",
                &[54, 45, 50, 40, 52, 55],
                &[Some(54), Some(54), Some(54), Some(54), None],
            ),
            (
                "a finished plan grows",
                &[100, 80, 99, 100],
                &[Some(100), Some(100), None],
            ),
        ];
        for (name, values, wanted) in cases {
            let mut held = None;
            for (i, pair) in values.windows(2).enumerate() {
                held = was(held, pair[0], pair[1], &format!("why {i}"), i as i64);
                assert_eq!(held.as_ref().map(|w| w.value), wanted[i], "{name}, {i}");
            }
        }
        let first = was(None, 54, 45, "the plan grew", 7);
        let second = was(first.clone(), 50, 40, "again", 9);
        assert_eq!(second, first, "the reason stays with its value");
        // A value that is passed and falls in one change is told anew.
        let anew = was(first, 60, 58, "later", 11).unwrap();
        assert_eq!(
            (anew.value, anew.reason.as_str(), anew.at),
            (60, "later", 11)
        );
    }

    #[test]
    fn a_feature_counts_its_own_steps_by_the_same_rule() {
        let of_feature = |feature: &str, step: Step| Step {
            feature: feature.to_owned(),
            ..step
        };
        let feature = |id: &str| crate::plan::Feature {
            id: id.to_owned(),
            name: id.to_owned(),
            after: Vec::new(),
            order: 0,
            percent: 7,
        };
        let mut plan = Plan {
            id: "p".to_owned(),
            workspace: "w".to_owned(),
            number: 1,
            title: "T".to_owned(),
            state: crate::plan::PlanState::Active,
            from: crate::plan::Origin::Reported,
            features: vec![feature("f1"), feature("f2"), feature("f3")],
            steps: vec![
                of_feature("f1", step(1, Done)),
                of_feature("f1", tasks(3, 1, 3)),
                of_feature("f2", step(4, Done)),
                of_feature("f3", step(5, Dropped)),
            ],
            percent: Percent {
                was: was(None, 90, 10, "r", 1),
                ..of(&[])
            },
            created: 0,
            updated: 0,
            seq: 0,
        };
        fill(&mut plan);
        let features: Vec<u32> = plan.features.iter().map(|f| f.percent).collect();
        // 1 + 3 × 1/3 = 2 of 4; 4 of 4; nothing that counts.
        assert_eq!(features, [50, 100, 0]);
        // 2 + 4 = 6 of 8.
        assert_eq!((plan.percent.value, plan.percent.total), (75, 8));
        let parts: Vec<f64> = plan.steps.iter().map(|s| s.part).collect();
        assert_eq!(parts, [1.0, 1.0 / 3.0, 1.0, 0.0]);
        assert_eq!(plan.percent.was.unwrap().value, 90, "kept");
    }
}
