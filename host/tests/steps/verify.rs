//! One VERIFY line per check result (docs/extension.md section 9.4): the session of the recorded
//! Claude Code hooks, a failing check, an edit and a passing check, stores the fact of each result
//! and no `Verified by` line beside the passed fact, whether the rules read the events one
//! transaction at a time or all again. Synthetic data only.
use crate::support::*;
use lemonade_host::steps;
use serde_json::Value;

/// The verify steps of the session: provenance, text code and text.
fn verify_lines(steps: &[Value]) -> Vec<(String, String, String)> {
    of_kind(steps, "verify")
        .into_iter()
        .map(|s| {
            (
                s["provenance"].as_str().unwrap().to_owned(),
                s["textCode"]["code"].as_str().unwrap_or("").to_owned(),
                s["text"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn line(code: &str, text: &str) -> (String, String, String) {
    ("fact".to_owned(), code.to_owned(), text.to_owned())
}

fn rerun(r: &Repo) -> usize {
    r.episodes()
        .into_iter()
        .map(|e| steps::rules::run(r.j.db_for_tests(), e).unwrap())
        .sum()
}

#[test]
fn a_pass_after_the_edit_is_one_verify_line_read_one_by_one_and_all_again() {
    let mut r = Repo::new();
    r.prompt("Fix the checkout retry");
    r.read("src/a.ts");
    r.command("npm test -- checkout", 1);
    r.edit("src/a.ts", "export const a = 2;\n");
    r.command("npm test", 0);
    r.stop("Fixed the retry.");
    let expected = [
        line("steps.fact.failed", "npm test -- checkout failed (exit 1)"),
        line("steps.fact.passed", "npm test passed"),
    ];
    let steps = r.steps();
    assert_eq!(verify_lines(&steps), expected);
    assert!(
        steps.iter().all(|s| s["source"] != "rule:verified"),
        "{:?}",
        texts(&steps)
    );
    // The edit is verified: no `Not verified` at the end of the turn.
    assert!(steps.iter().all(|s| s["source"] != "rule:unverified"));
    // All events read again: nothing new, nothing doubled.
    assert_eq!(rerun(&r), 0);
    assert_eq!(verify_lines(&r.steps()), expected);
}

#[test]
fn a_pass_before_the_edit_and_one_after_it_are_one_line_each() {
    let mut r = Repo::new();
    r.prompt("Tighten a");
    r.command("npm test", 0);
    r.edit("src/a.ts", "export const a = 3;\n");
    r.command("npm test", 0);
    r.stop("Done.");
    let expected = [
        line("steps.fact.passed", "npm test passed"),
        line("steps.fact.passed", "npm test passed"),
    ];
    let steps = r.steps();
    assert_eq!(verify_lines(&steps), expected);
    let events: Vec<Value> = of_kind(&steps, "verify")
        .into_iter()
        .map(|s| s["events"].clone())
        .collect();
    assert_ne!(
        events[0], events[1],
        "each line rests on its own check event"
    );
    assert!(steps.iter().all(|s| s["source"] != "rule:unverified"));
    assert_eq!(rerun(&r), 0);
    assert_eq!(verify_lines(&r.steps()), expected);
}

#[test]
fn an_edit_after_the_last_pass_is_not_verified_by_it() {
    let mut r = Repo::new();
    r.prompt("Change a and b");
    r.edit("src/a.ts", "export const a = 4;\n");
    r.command("npm test", 0);
    r.edit("src/b.ts", "export const b = 4;\n");
    r.stop("Changed both.");
    let steps = r.steps();
    assert_eq!(
        verify_lines(&steps),
        [line("steps.fact.passed", "npm test passed")]
    );
    let not: Vec<&Value> = steps
        .iter()
        .filter(|s| s["source"] == "rule:unverified")
        .collect();
    assert_eq!(not.len(), 1, "{:?}", texts(&steps));
    assert_eq!(
        not[0]["text"],
        "Not verified: no check ran after the last edit"
    );
}

/// A check whose result nobody told is said as what it is, and it verifies nothing: the end of the
/// turn says that the edit is not verified, and that a check did run.
#[test]
fn an_untold_check_after_the_edit_verifies_nothing() {
    let mut r = Repo::new();
    r.prompt("Change a");
    r.command("npm test", 1);
    r.edit("src/a.ts", "export const a = 5;\n");
    r.untold("npm test");
    r.stop("Changed it.");
    let steps = r.steps();
    let expected = [
        line("steps.fact.failed", "npm test failed (exit 1)"),
        line("steps.fact.untold", "npm test ran, its result was not told"),
    ];
    assert_eq!(verify_lines(&steps), expected);
    assert!(
        steps.iter().all(|s| s["source"] != "rule:fixed"),
        "{:?}",
        texts(&steps)
    );
    let not: Vec<(&Value, &Value)> = steps
        .iter()
        .filter(|s| s["source"] == "rule:unverified")
        .map(|s| (&s["textCode"]["code"], &s["text"]))
        .collect();
    assert_eq!(
        not,
        [(
            &Value::from("steps.unverifiedUntold"),
            &Value::from("Not verified: the result of the last check was not told")
        )]
    );
    assert_eq!(rerun(&r), 0);
    assert_eq!(verify_lines(&r.steps()), expected);
}

/// The sentences of the rule `unverified` among the steps.
fn not_verified(r: &Repo) -> Vec<String> {
    r.steps()
        .iter()
        .filter(|s| s["source"] == "rule:unverified")
        .map(|s| s["text"].as_str().unwrap().to_owned())
        .collect()
}

/// The person writes while a check runs: the instruction before it has ended, the check has not.
/// Nothing is said of it until its result is there, and a result that came is never followed by
/// `no check ran`.
#[test]
fn a_check_that_still_runs_when_the_person_writes_decides_when_it_ends() {
    for (exit, fact) in [
        (1, line("steps.fact.failed", "npm test failed (exit 1)")),
        (0, line("steps.fact.passed", "npm test passed")),
    ] {
        let mut r = Repo::new();
        r.prompt("Change a");
        r.edit("src/a.ts", "export const a = 6;\n");
        let call = r.begin("npm test");
        r.prompt("Keep the comment to one line");
        assert_eq!(not_verified(&r), [""; 0]);
        r.read("src/b.ts");
        assert_eq!(not_verified(&r), [""; 0]);
        r.finish(&call, Some(exit));
        r.stop("Changed it.");
        let steps = r.steps();
        assert_eq!(verify_lines(&steps), [fact]);
        assert_eq!(
            of_kind(&steps, "verify")[0]["episode"],
            serde_json::json!(r.episodes()[0])
        );
        assert_eq!(not_verified(&r), [""; 0]);
        assert_eq!(rerun(&r), 0);
        assert_eq!(not_verified(&r), [""; 0]);
    }
}

/// Nobody tells how that check came out: said once the turn has ended, or once its session has.
#[test]
fn a_check_that_never_tells_its_result_is_said_when_its_turn_or_its_session_ends() {
    let untold = ["Not verified: the result of the last check was not told"];
    let mut r = Repo::new();
    r.prompt("Change a");
    r.edit("src/a.ts", "export const a = 7;\n");
    let call = r.begin("npm test");
    r.steer("Keep the comment to one line");
    r.finish(&call, None);
    assert_eq!(not_verified(&r), [""; 0]);
    r.stop("Changed it.");
    assert_eq!(not_verified(&r), untold);
    assert_eq!(rerun(&r), 0);

    let mut r = Repo::new();
    r.prompt("Change a");
    r.edit("src/a.ts", "export const a = 8;\n");
    r.begin("npm test");
    r.stop("Started the tests.");
    assert_eq!(not_verified(&r), [""; 0]);
    r.end();
    assert_eq!(not_verified(&r), untold);
    assert_eq!(rerun(&r), 0);
}

/// The person sends a message into the turn right after an edit: the turn goes on, and the check the
/// agent runs next is of that edit. What the turn left unchecked is said where it ends, once.
#[test]
fn a_message_into_the_turn_does_not_end_what_the_turn_checks() {
    let none = ["Not verified: no check ran after the last edit"];
    for exit in [0, 1] {
        let mut r = Repo::new();
        r.prompt("Change a");
        r.edit("src/a.ts", "export const a = 9;\n");
        r.steer("Keep the comment to one line");
        assert_eq!(not_verified(&r), [""; 0], "the turn goes on");
        r.command("npm test", exit);
        r.stop("Changed it.");
        assert_eq!(not_verified(&r), [""; 0]);
        assert_eq!(rerun(&r), 0);
        // The next instruction begins a turn of its own.
        r.prompt("Change b");
        r.edit("src/b.ts", "export const b = 9;\n");
        r.stop("Changed it.");
        assert_eq!(not_verified(&r), none);
    }
    // Two messages, and no check in the whole turn: one sentence, in its last episode.
    let mut r = Repo::new();
    r.prompt("Change a");
    r.edit("src/a.ts", "export const a = 10;\n");
    r.steer("Keep the comment to one line");
    r.read("src/b.ts");
    r.steer("And say what you did");
    assert_eq!(not_verified(&r), [""; 0]);
    r.stop("Changed it.");
    assert_eq!(not_verified(&r), none);
    let steps = r.steps();
    let said = steps.iter().find(|s| s["source"] == "rule:unverified");
    assert_eq!(said.unwrap()["episode"], serde_json::json!(r.episodes()[2]));
    assert_eq!(rerun(&r), 0);
    // The check of the first episode ends after the turn did, without a result.
    let mut r = Repo::new();
    r.prompt("Change a");
    r.edit("src/a.ts", "export const a = 11;\n");
    let call = r.begin("npm test");
    r.steer("Keep the comment to one line");
    r.stop("The tests still run.");
    assert_eq!(not_verified(&r), [""; 0]);
    r.finish(&call, None);
    assert_eq!(
        not_verified(&r),
        ["Not verified: the result of the last check was not told"]
    );
    assert_eq!(rerun(&r), 0);
}
