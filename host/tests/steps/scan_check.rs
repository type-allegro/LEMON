//! A check that ran after a command and before the command scan stored the command's change
//! (docs/extension.md section 4.8) ran after the change: the change is at its command's time and
//! takes its command's place among the episode's events, never the place it was stored in. The
//! rules of section 9.4 (`fixed`, `unverified`), the episode's verification of section 3.1 (the
//! CodeLens check state) and the check state of the file in Changes all read it there. The
//! evidence run at f54c8b3 showed why: a `sed` and a heredoc, `npm test` after them, and the
//! scan storing both changes after the test and the final reply. Synthetic data only.
use crate::{scan_step::*, support::*};
use lemonade_host::{
    changes,
    journal::{JournalEvent, Shared},
};
use serde_json::{Value, json};

const TEST: &str = "npm test";

fn by_source<'a>(steps: &'a [Value], source: &str) -> Vec<&'a Value> {
    steps.iter().filter(|s| s["source"] == source).collect()
}

/// The command events that ran `command`, oldest first.
fn commands(r: &Repo, command: &str) -> Vec<JournalEvent> {
    r.events()
        .into_iter()
        .filter(|e| e.kind == "command" && e.detail["command"] == command)
        .collect()
}

/// A turn on the host clock, its events 5 s apart from a minute ago: `npm test` failing first
/// when `failing_first`, a claim, `SED`, `npm test` passing, a closing claim and the end of the
/// turn. Then the sed's file is written while the sed ran, and the scans run after the turn:
/// the change is stored after the passing test and the final reply. Returns the change.
fn turn(r: &mut Repo, failing_first: bool) -> JournalEvent {
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let base = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.set_clock(base);
    r.prompt("Rename the bus pass and run the tests");
    if failing_first {
        r.set_clock(base + 5_000);
        r.command(TEST, 1);
    }
    r.set_clock(base + 10_000);
    claim(r, "I'll change the constant with sed.");
    r.set_clock(base + 15_000);
    r.command(SED, 0);
    r.set_clock(base + 25_000);
    r.command(TEST, 0);
    r.set_clock(base + 30_000);
    claim(r, "Next I'll tell you what changed.");
    r.stop("Renamed it; the tests pass.");
    let sed = command_event(r, SED);
    written(r, "src/a.ts", "export const a = 7;\n", sed.at - 2_500);
    assert_eq!(r.j.scan_pending_now(real_now()), 1);
    r.catch_up();
    let changed = scanned(r, "src/a.ts");
    let passed = commands(r, TEST).pop().unwrap();
    assert_eq!(changed.detail["via"].as_i64(), Some(sed.id));
    assert_eq!(changed.at, sed.at, "the change is at its command's time");
    assert!(
        changed.id > passed.id,
        "the scan stored the change after the test"
    );
    changed
}

/// The verification (section 3.1) of the session's only episode, which the CodeLens shows, and
/// of the session, as `journal.session` gives them.
fn verifications(r: &Repo) -> (Value, Value) {
    let view =
        r.j.session(&r.ws, r.session(), None, None, real_now())
            .unwrap();
    let view = serde_json::to_value(view).unwrap();
    (
        view["episodes"][0]["verification"].clone(),
        view["session"]["verification"].clone(),
    )
}

/// The verification states of the episode and the session.
fn states(r: &Repo) -> (String, String) {
    let (episode, session) = verifications(r);
    (
        episode["state"].as_str().unwrap().to_owned(),
        session["state"].as_str().unwrap().to_owned(),
    )
}

/// The check state of `rel` in Changes for the session (section 13): `then` and `now`.
fn file_check(r: Repo, rel: &str) -> (String, String) {
    let session = r.session();
    let ws = r.ws.clone();
    let state = tempfile::tempdir().unwrap();
    let shared = Shared::with_journal(state.path(), r.j);
    let list = changes::call_method(
        &shared,
        "changes.list",
        &json!({ "workspace": ws, "scope": { "session": session } }),
        real_now(),
    )
    .unwrap();
    let file = list["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["path"] == rel)
        .unwrap_or_else(|| panic!("{rel} in {list}"))
        .clone();
    let v = &file["verification"];
    (
        v["then"].as_str().unwrap().to_owned(),
        v["now"].as_str().unwrap().to_owned(),
    )
}

#[test]
fn a_check_after_the_command_checked_the_change_the_scan_stored_after_it() {
    let mut r = Repo::new();
    turn(&mut r, false);
    let steps = r.steps();
    assert_eq!(
        by_source(&steps, "rule:unverified"),
        Vec::<&Value>::new(),
        "npm test ran after the sed, so after its change"
    );
    // The CodeLens check state: the episode's newest check ran after its newest change, and so
    // did the session's.
    let (episode, session) = verifications(&r);
    assert_eq!(episode["state"], "passed", "{episode}");
    assert_eq!(episode["checks"][0]["command"], TEST);
    assert_eq!(session["state"], "passed", "{session}");
    // The rules read every event again: still no `Not verified` line.
    for e in r.episodes() {
        lemonade_host::steps::rules::run(r.j.db_for_tests(), e).unwrap();
    }
    assert!(by_source(&r.steps(), "rule:unverified").is_empty());
    // Changes: the file's check ran after its change, then and now.
    assert_eq!(
        file_check(r, "src/a.ts"),
        ("passed".to_owned(), "passed".to_owned())
    );
}

#[test]
fn a_check_that_failed_before_the_command_and_passed_after_it_is_fixed_by_the_change() {
    let mut r = Repo::new();
    let changed = turn(&mut r, true);
    let tests = commands(&r, TEST);
    let steps = r.steps();
    let fixed = by_source(&steps, "rule:fixed");
    assert_eq!(fixed.len(), 1, "{steps:#?}");
    assert_eq!(
        fixed[0]["text"],
        "Fixed: npm test passes after editing 1 file (src/a.ts)"
    );
    assert_eq!(
        fixed[0]["events"],
        json!([tests[0].id, changed.id, tests[1].id]),
        "the failure, the change and the pass"
    );
    assert!(by_source(&steps, "rule:unverified").is_empty());
    assert_eq!(states(&r), ("passed".to_owned(), "passed".to_owned()));
    // The rules read every event again: one fixed step, stored once.
    for e in r.episodes() {
        lemonade_host::steps::rules::run(r.j.db_for_tests(), e).unwrap();
    }
    assert_eq!(by_source(&r.steps(), "rule:fixed").len(), 1);
}

/// An agent changes a file and runs the tests in one command: the check at its end tried what the
/// command had changed, which the scan stores after both.
#[test]
fn a_check_at_the_end_of_a_command_checked_what_the_command_changed() {
    let mut r = Repo::new();
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let base = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    let script = "cat > src/a.ts <<'EOF'\nexport const a = 7;\nEOF\nnpm test";
    r.set_clock(base);
    r.prompt("Rename the bus pass and run the tests");
    r.set_clock(base + 5_000);
    r.command(TEST, 1);
    r.set_clock(base + 15_000);
    r.command(script, 0);
    r.stop("Renamed it; the tests pass.");
    let ran = command_event(&r, script);
    written(&r, "src/a.ts", "export const a = 7;\n", ran.at - 2_500);
    assert_eq!(r.j.scan_pending_now(real_now()), 1);
    r.catch_up();
    let changed = scanned(&r, "src/a.ts");
    assert_eq!(changed.detail["via"].as_i64(), Some(ran.id));
    assert!(changed.id > ran.id);
    let failed = command_event(&r, TEST);
    // Again with every event read anew.
    for again in [false, true] {
        if again {
            for e in r.episodes() {
                lemonade_host::steps::rules::run(r.j.db_for_tests(), e).unwrap();
            }
        }
        let steps = r.steps();
        assert!(
            by_source(&steps, "rule:unverified").is_empty(),
            "{steps:#?}"
        );
        let fixed = by_source(&steps, "rule:fixed");
        assert_eq!(fixed.len(), 1, "{steps:#?}");
        assert_eq!(
            fixed[0]["text"],
            "Fixed: npm test passes after editing 1 file (src/a.ts)"
        );
        assert_eq!(fixed[0]["events"], json!([failed.id, changed.id, ran.id]));
    }
    let (episode, session) = verifications(&r);
    assert_eq!(episode["state"], "passed", "{episode}");
    assert_eq!(episode["checks"].as_array().unwrap().len(), 1, "{episode}");
    assert_eq!(episode["checks"][0]["command"], TEST);
    assert_eq!(session["state"], "passed", "{session}");
    // What another tool changes after it was not there when it ran.
    let session = r.session();
    r.prompt("And the other one");
    r.edit("src/b.ts", "export const b = 2;\n");
    let view = r.j.session(&r.ws, session, None, None, real_now()).unwrap();
    let view = serde_json::to_value(view).unwrap();
    assert_eq!(view["session"]["verification"]["state"], "stale");
    assert_eq!(
        file_check(r, "src/a.ts"),
        ("passed".to_owned(), "stale".to_owned())
    );
}

#[test]
fn a_change_the_scan_stored_with_no_check_after_its_command_is_not_verified() {
    let mut r = Repo::new();
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let base = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.set_clock(base);
    r.prompt("Run the tests and rename the bus pass");
    r.set_clock(base + 5_000);
    r.command(TEST, 0);
    r.set_clock(base + 15_000);
    r.command(SED, 0);
    r.set_clock(base + 25_000);
    claim(&mut r, "Next I'll tell you what changed.");
    r.stop("Renamed it.");
    let sed = command_event(&r, SED);
    written(&r, "src/a.ts", "export const a = 7;\n", sed.at - 2_500);
    assert_eq!(r.j.scan_pending_now(real_now()), 1);
    r.catch_up();
    assert_eq!(scanned(&r, "src/a.ts").detail["via"].as_i64(), Some(sed.id));
    assert_eq!(by_source(&r.steps(), "rule:unverified").len(), 1);
    assert_eq!(states(&r), ("stale".to_owned(), "stale".to_owned()));
    assert_eq!(
        file_check(r, "src/a.ts"),
        ("none".to_owned(), "stale".to_owned())
    );
}

#[test]
fn a_fixed_step_stored_before_the_scan_names_the_change_too_and_stays_one_step() {
    let mut r = Repo::new();
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let base = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.set_clock(base);
    r.prompt("Make the tests pass");
    r.set_clock(base + 5_000);
    r.command(TEST, 1);
    r.set_clock(base + 10_000);
    r.edit("src/b.ts", "export const b = 2;\n");
    r.set_clock(base + 20_000);
    r.command(SED, 0);
    r.set_clock(base + 30_000);
    r.command(TEST, 0);
    r.stop("The tests pass.");
    let before = by_source(&r.steps(), "rule:fixed")
        .into_iter()
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(before.len(), 1);
    assert_eq!(
        before[0]["text"],
        "Fixed: npm test passes after editing 1 file (src/b.ts)"
    );
    let sed = command_event(&r, SED);
    written(&r, "src/a.ts", "export const a = 7;\n", sed.at - 2_500);
    assert!(r.j.scan_pending_now(real_now()) >= 1);
    r.catch_up();
    let changed = scanned(&r, "src/a.ts");
    assert_eq!(changed.detail["via"].as_i64(), Some(sed.id));
    let steps = r.steps();
    let fixed = by_source(&steps, "rule:fixed");
    assert_eq!(fixed.len(), 1, "one step for one pass: {fixed:#?}");
    assert_eq!(fixed[0]["id"], before[0]["id"], "the step changed in place");
    assert_eq!(
        fixed[0]["text"],
        "Fixed: npm test passes after editing 2 files (src/b.ts, src/a.ts)"
    );
    assert!(
        fixed[0]["events"]
            .as_array()
            .unwrap()
            .contains(&json!(changed.id))
    );
    for e in r.episodes() {
        lemonade_host::steps::rules::run(r.j.db_for_tests(), e).unwrap();
    }
    assert_eq!(by_source(&r.steps(), "rule:fixed").len(), 1);
}

/// A stream fact of the driven session `session` at `at`.
fn fact(r: &mut Repo, session: i64, at: i64, fact: lemonade_host::session::Fact) {
    r.j.driven_facts(session, at, &[fact]).unwrap();
    r.catch_up();
}

#[test]
fn a_change_the_scan_stores_while_a_later_check_runs_is_read_before_that_check() {
    use lemonade_host::session::{DrivenSession, Fact};
    let mut r = Repo::new();
    let t = real_now() - 60_000;
    let session =
        r.j.driven_create(&DrivenSession {
            cwd: &r.root,
            actor: "claude-code",
            agent_session: Some("drv-scan-check"),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at: t,
        })
        .unwrap();
    let command = |call: &str, command: &str| Fact::Command {
        call: call.to_owned(),
        command: command.to_owned(),
        shell: None,
        subagent: None,
    };
    let end = |call: &str| Fact::CommandEnd {
        call: call.to_owned(),
        exit: Some(0),
        failed: false,
        output: String::new(),
        duration: None,
        declined: false,
    };
    fact(
        &mut r,
        session,
        t + 10,
        Fact::Prompt {
            id: None,
            text: "Rename the bus pass and run the tests".to_owned(),
        },
    );
    fact(&mut r, session, t + 1_000, command("call-sed", SED));
    written(&r, "src/a.ts", "export const a = 7;\n", t + 1_200);
    fact(&mut r, session, t + 1_400, end("call-sed"));
    // The test starts, and the scan stores the sed's change while the test still runs: the rules
    // read the change and wait for the test's end.
    fact(&mut r, session, t + 2_000, command("call-test", TEST));
    assert_eq!(r.j.scan_pending_now(real_now()), 1);
    r.catch_up();
    let changed = scanned(&r, "src/a.ts");
    let sed = command_event(&r, SED);
    assert_eq!(changed.detail["via"].as_i64(), Some(sed.id));
    // Another check starts and ends while the test runs: it waits for the test's end too.
    fact(
        &mut r,
        session,
        t + 2_200,
        command("call-lint", "npm run lint"),
    );
    fact(&mut r, session, t + 2_300, end("call-lint"));
    assert!(
        r.steps().iter().all(|s| s["text"] != "npm run lint passed"),
        "the rules wait for the test's end"
    );
    fact(&mut r, session, t + 2_600, end("call-test"));
    fact(
        &mut r,
        session,
        t + 3_000,
        Fact::Final {
            text: "Renamed it; the tests pass.".to_owned(),
        },
    );
    let test = command_event(&r, TEST);
    assert!(
        test.id < changed.id,
        "the test was stored before the change"
    );
    let steps = r.steps();
    assert!(
        by_source(&steps, "rule:unverified").is_empty(),
        "{steps:#?}"
    );
    for text in ["npm test passed", "npm run lint passed"] {
        assert_eq!(
            steps.iter().filter(|s| s["text"] == text).count(),
            1,
            "{text}"
        );
    }
    assert_eq!(states(&r), ("passed".to_owned(), "passed".to_owned()));
    // Reading every event again stores nothing new.
    for e in r.episodes() {
        assert_eq!(
            lemonade_host::steps::rules::run(r.j.db_for_tests(), e).unwrap(),
            0
        );
    }
}
