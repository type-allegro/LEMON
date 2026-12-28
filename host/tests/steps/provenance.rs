//! I12 and I13 of docs/extension.md section 9.5.
use crate::support::*;
use lemonade_host::steps::{self, Draft, PlanItem, Provenance, rules};
use serde_json::{Value, json};

fn claim(kind: &'static str, text: &str, source: &str, at: i64) -> Draft {
    Draft::new(kind, text, Provenance::Claim, source, at)
}

fn plan(items: &[(&str, &'static str)], source: &str, at: i64) -> Draft {
    claim("plan", "The plan", source, at).with_items(
        items
            .iter()
            .map(|(t, s)| PlanItem::new(*t, s, source))
            .collect(),
    )
}

/// What a step is, without the fields that move when it is changed in place.
fn identity(step: &Value) -> Value {
    json!([
        step["id"],
        step["kind"],
        step["text"],
        step["provenance"],
        step["source"],
        step["kindBy"],
        step["items"],
        step["events"],
        step["supersedes"]
    ])
}

fn run_every_rule_again(r: &Repo) {
    for episode in r.episodes() {
        rules::run(r.j.db_for_tests(), episode).unwrap();
    }
    r.catch_up();
}

#[test]
fn i12_steps_of_all_three_provenances_keep_theirs_when_every_rule_runs_again() {
    let mut r = Repo::new();
    r.prompt("Fix the budget limits");
    r.read("src/a.ts");
    r.read("src/b.ts");
    r.read("src/a.ts");
    r.command("npm test", 1);
    r.edit("src/a.ts", "export const a = 2;\n");
    r.command("npm test", 0);
    // The agent's own words: a claim of its own kind and one LEMON classified.
    let said = claim(
        "next",
        "I'll look at the limits first.",
        "assistant-text",
        r.now(),
    )
    .by(steps::KindBy::Lemon);
    let planned = plan(
        &[("Read", "pending"), ("Fix", "pending")],
        "report_step",
        r.now(),
    );
    r.record(&[said, planned]);
    let before = r.steps();
    let provenance = |name: &str| before.iter().filter(|s| s["provenance"] == name).count();
    assert!(provenance("claim") >= 2, "{before:#?}");
    assert!(provenance("inference") >= 2, "{before:#?}");
    assert!(provenance("fact") >= 2, "{before:#?}");
    // Every rule again, the same drafts again, another catch-up: nothing is added or changed.
    run_every_rule_again(&r);
    r.record(&[
        claim(
            "next",
            "I'll look at the limits first.",
            "assistant-text",
            r.now(),
        )
        .by(steps::KindBy::Lemon),
        plan(
            &[("Read", "pending"), ("Fix", "pending")],
            "report_step",
            r.now(),
        ),
    ]);
    run_every_rule_again(&r);
    let after = r.steps();
    assert_eq!(before.len(), after.len());
    for (b, a) in before.iter().zip(&after) {
        assert_eq!(identity(b), identity(a));
    }
    // A step has one provenance, and a status update is a step of its own: the plan step is
    // not rewritten.
    r.record(
        &[claim("progress", "Completed: Read", "report_step", r.now())
            .with_items(vec![PlanItem::new("Read", "completed", "report_step")])],
    );
    let updated = r.steps();
    let plan_step = updated.iter().find(|s| s["kind"] == "plan").unwrap();
    assert_eq!(plan_step["items"][0]["status"], "pending");
    assert_eq!(r.plan()[0]["status"], "completed");
}

#[test]
fn i12_a_newer_plan_supersedes_the_older_of_its_source_and_both_stay_addressable() {
    let mut r = Repo::new();
    r.prompt("Ship the importer");
    let first = r.record(&[plan(&[("Read", "pending")], "todo", r.now())])[0]
        .id()
        .unwrap();
    // Another source's plan does not supersede it.
    let other = r.record(&[plan(&[("Think", "pending")], "report_step", r.now() + 1)])[0]
        .id()
        .unwrap();
    let second = r.record(&[plan(
        &[("Read", "completed"), ("Write", "pending")],
        "todo",
        r.now() + 2,
    )])[0]
        .id()
        .unwrap();
    let c = r.j.db_for_tests();
    let step = |id| steps::store::get(c, id).unwrap().unwrap();
    assert_eq!(step(first)["supersedes"], Value::Null);
    assert_eq!(step(other)["supersedes"], Value::Null);
    assert_eq!(step(second)["supersedes"], json!(first));
    // The old plan is still stored, with its items and provenance.
    assert_eq!(step(first)["items"][0]["status"], "pending");
    assert_eq!(step(first)["provenance"], "claim");
    assert_eq!(r.steps().iter().filter(|s| s["kind"] == "plan").count(), 3);
    // The session's plan is the newest plan of any source.
    let plan = r.plan();
    assert_eq!(plan.as_array().unwrap().len(), 2);
    assert_eq!(plan[0]["text"], "Read");
    assert_eq!(plan[0]["status"], "completed");
    assert_eq!(plan[1]["text"], "Write");
}

#[test]
fn i13_each_event_belongs_to_the_newest_step_of_its_episode_stored_before_it() {
    let mut r = Repo::new();
    r.prompt("First task");
    r.read("src/a.ts");
    let early = r.events().iter().map(|e| e.id).collect::<Vec<_>>();
    // No step yet: the events have none.
    assert!(r.events().iter().all(|e| e.step.is_none()));
    let first = r.record(&[claim(
        "plan",
        "Read, then change a.ts",
        "report_step",
        r.now(),
    )])[0]
        .id()
        .unwrap();
    r.edit("src/a.ts", "export const a = 2;\n");
    let second = r.record(&[claim("progress", "Changed a.ts", "report_step", r.now())])[0]
        .id()
        .unwrap();
    r.read("src/b.ts");
    let events = r.events();
    for e in &events {
        let expected = if early.contains(&e.id) {
            None
        } else if e.kind == "read" {
            Some(second)
        } else if e.kind == "edit" {
            Some(first)
        } else {
            e.step
        };
        assert_eq!(e.step, expected, "{} {}", e.kind, e.summary);
    }
    assert!(events.iter().any(|e| e.step == Some(first)));
    assert!(events.iter().any(|e| e.step == Some(second)));
    // A new instruction opens a new episode: its events do not belong to the steps of the old
    // one until it has a step of its own.
    let boundary = r.events().last().unwrap().id;
    r.prompt("Second task");
    r.read("src/a.ts");
    let episodes = r.episodes();
    assert_eq!(episodes.len(), 2);
    let of_new: Vec<_> = r.events().into_iter().filter(|e| e.id > boundary).collect();
    assert!(of_new.len() >= 2);
    assert!(of_new.iter().all(|e| e.step.is_none()), "{of_new:#?}");
    let third = r.record(&[claim(
        "next",
        "Second task: look at a.ts",
        "report_step",
        r.now(),
    )])[0]
        .id()
        .unwrap();
    r.read("src/b.ts");
    let last = r.events().into_iter().last().unwrap();
    assert_eq!(last.step, Some(third));
    // The step records the episode it was stored for.
    let stored = steps::store::get(r.j.db_for_tests(), third)
        .unwrap()
        .unwrap();
    assert_eq!(stored["episode"], json!(episodes[1]));
}

#[test]
fn i13_an_event_keeps_its_step_when_catch_up_runs_again() {
    let mut r = Repo::new();
    r.prompt("Task");
    let step = r.record(&[claim("plan", "Do it carefully", "report_step", r.now())])[0]
        .id()
        .unwrap();
    r.read("src/a.ts");
    let linked: Vec<_> = r.events().iter().map(|e| (e.id, e.step)).collect();
    assert!(linked.iter().any(|(_, s)| *s == Some(step)));
    // A newer step does not take events that already belong to an older one.
    r.record(&[claim("next", "Then read b.ts", "report_step", r.now() + 1)]);
    run_every_rule_again(&r);
    let again: Vec<_> = r.events().iter().map(|e| (e.id, e.step)).collect();
    assert_eq!(linked, again);
}

/// A hook tells of a call at once, the transcript of the words before it later.
#[test]
fn i13_words_stored_after_the_calls_they_announce_take_them() {
    let mut r = Repo::new();
    let next = |text: &str, at: i64| claim("next", text, "report_step", at);
    let step_of = |r: &Repo, kind: &str| {
        let events = r.events();
        let found: Vec<_> = events.iter().filter(|e| e.kind == kind).collect();
        found.iter().map(|e| e.step).collect::<Vec<_>>()
    };
    r.prompt("Raise the budget limit");
    let first = r.record(&[next("Next, I'll read a.ts.", r.now())])[0].id();
    r.read("src/a.ts");
    let raise = r.tick();
    r.edit("src/a.ts", "export const a = 2;\n");
    let check = r.tick();
    r.command("npm test", 1);
    r.read("src/b.ts");
    // So far each call is of the words before the ones that announced it.
    let failed = r
        .steps()
        .iter()
        .find(|s| s["provenance"] == "fact")
        .and_then(|s| s["id"].as_i64());
    assert!(failed.is_some());
    assert_eq!(step_of(&r, "edit"), [first]);
    assert_eq!(step_of(&r, "command"), [first]);
    assert_eq!(step_of(&r, "read"), [first, failed]);

    let edit = r.events().iter().find(|e| e.kind == "edit").unwrap().id;
    let reason = |r: &Repo| steps::store::reason_of(r.j.db_for_tests(), edit).unwrap();
    assert_eq!(reason(&r), first);
    let stored = r.record(&[
        next("Next, I'll raise the limit.", raise),
        next("Next, I'll run the tests.", check),
    ]);
    r.catch_up();
    let (raised, tested) = (stored[0].id(), stored[1].id());
    let expected = |r: &Repo| {
        assert_eq!(step_of(r, "edit"), [raised]);
        assert_eq!(step_of(r, "command"), [tested]);
        // The first read came before both, and the last one is of the check's result.
        assert_eq!(step_of(r, "read"), [first, failed]);
        assert_eq!(reason(r), raised);
    };
    expected(&r);
    // The windows are told: what a claim took is a changed event.
    let changed = r.j.since(&r.ws, 0, 1000, r.now() + 1_000_000).unwrap();
    let newest = stored.iter().filter_map(|s| s.id()).max();
    assert!(newest.is_some());
    assert!(
        changed
            .events
            .iter()
            .filter(|e| e.kind == "edit" || e.kind == "command")
            .all(|e| e.seq > e.id)
    );
    // Once more changes nothing.
    r.record(&[next("Next, I'll raise the limit.", raise)]);
    run_every_rule_again(&r);
    expected(&r);
}

/// The words of the agent lead to the same places whether a stream stores each before the calls it
/// announces, or one pass of a transcript stores them all after the hooks told of those calls.
#[test]
fn i13_late_words_lead_to_the_same_places_as_words_in_time() {
    let places = |late: bool| {
        let mut r = Repo::new();
        r.prompt("Read everything, then raise the limit");
        let mut said = Vec::new();
        for n in 0..30 {
            let words = claim("next", &format!("Now part {n}."), "report_step", r.tick());
            if late {
                said.push(words);
            } else {
                r.record(&[words]);
                r.catch_up();
            }
            r.read(if n % 2 == 0 { "src/a.ts" } else { "src/b.ts" });
            r.read("package.json");
            if n % 10 == 9 {
                r.edit("src/a.ts", &format!("export const a = {n};\n"));
                r.edit("src/b.ts", &format!("export const b = {n};\n"));
                r.edit("package.json", &format!("{{\"version\": \"{n}\"}}\n"));
            }
            if n % 10 == 5 {
                r.command("npm test", i64::from(n < 10));
                r.command("git status", 0);
            }
        }
        r.record(&said);
        r.catch_up();
        let steps = r.steps();
        let mut events = r.events();
        events.sort_by_key(|e| e.id);
        let calls = events.iter().filter(|e| e.kind != "prompt");
        let places: Vec<_> = calls
            .map(|e| {
                let step = e.step.map(|id| {
                    let step = steps.iter().find(|s| s["id"] == json!(id)).unwrap();
                    step["text"].as_str().unwrap().to_owned()
                });
                (e.at, e.summary.clone(), step)
            })
            .collect();
        // The same again changes nothing.
        r.record(&said);
        run_every_rule_again(&r);
        assert_eq!(steps.len(), r.steps().len());
        places
    };
    let (in_time, late) = (places(false), places(true));
    assert!(in_time.len() > 70, "{}", in_time.len());
    assert!(in_time.iter().all(|(_, _, step)| step.is_some()));
    for (a, b) in in_time.iter().zip(&late) {
        assert_eq!(a, b);
    }
    assert_eq!(in_time.len(), late.len());
}

fn with_folders() -> Repo {
    let r = Repo::new();
    for folder in ["app/src", "lib", "docs"] {
        std::fs::create_dir_all(r.root.join(folder)).unwrap();
    }
    r
}

/// The step of each edit: its file and the step's text.
fn edit_steps(r: &Repo) -> Vec<(String, Option<String>)> {
    let steps = r.steps();
    r.events()
        .iter()
        .filter(|e| e.kind == "edit")
        .map(|e| {
            let text = e.step.map(|id| {
                let step = steps.iter().find(|s| s["id"] == json!(id)).unwrap();
                step["text"].as_str().unwrap().to_owned()
            });
            (e.files[0].clone(), text)
        })
        .collect()
}

#[test]
fn i13_an_edit_is_never_of_the_step_that_changes_another_module() {
    let mut r = with_folders();
    r.prompt("Total the orders");
    // One edit is no step yet; two of one module are, and the step is stored after them.
    r.edit("app/src/total.ts", "one\n");
    r.edit("lib/tax.ts", "one\n");
    r.edit("lib/tax.ts", "two\n");
    let lib = Some("Changing lib (1 file)".to_owned());
    // The newest step before the next two is the one of lib.
    r.edit("docs/notes.md", "one\n");
    r.edit("app/src/total.ts", "two\n");
    r.edit("lib/tax.ts", "three\n");
    r.edit("app/src/total.ts", "three\n");
    let app = Some("Changing app/src (1 file)".to_owned());
    let of = |path: &str, step: &Option<String>| (path.to_owned(), step.clone());
    assert_eq!(
        edit_steps(&r),
        [
            of("app/src/total.ts", &None),
            of("lib/tax.ts", &None),
            of("lib/tax.ts", &None),
            of("docs/notes.md", &None),
            of("app/src/total.ts", &None),
            of("lib/tax.ts", &lib),
            of("app/src/total.ts", &app),
        ]
    );
    // What is no edit keeps the newest step before it.
    r.read("docs/notes.md");
    let read = r.events().into_iter().next_back().unwrap();
    let steps = r.steps();
    let newest = steps.iter().map(|s| s["id"].as_i64().unwrap()).max();
    assert_eq!(read.step, newest);
}

#[test]
fn i13_an_edit_keeps_the_step_the_agent_named_for_it() {
    let mut r = with_folders();
    r.prompt("Total the orders");
    r.record(&[claim("plan", "Read, then total", "report_step", r.now())]);
    r.edit("app/src/total.ts", "one\n");
    r.edit("lib/tax.ts", "one\n");
    r.edit("lib/tax.ts", "two\n");
    // The step of lib is newer, but this edit is not in lib: it is of the agent's own step.
    r.edit("app/src/total.ts", "two\n");
    let said = Some("Read, then total".to_owned());
    let steps = edit_steps(&r);
    assert_eq!(steps[0].1, said);
    assert_eq!(steps[3].1, said);
    r.edit("app/src/total.ts", "three\n");
    assert_eq!(edit_steps(&r)[0].1, said);
    assert_eq!(edit_steps(&r)[3].1, said);
    assert_eq!(
        edit_steps(&r)[4].1.as_deref(),
        Some("Changing app/src (1 file)")
    );
}
