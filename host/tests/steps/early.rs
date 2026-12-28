//! An instruction the host reads after what followed it (docs/extension.md section 3.1): the file
//! of its hook still waits in the spool while the agent's `report_step` and its first calls are
//! stored. What has no episode yet and happened at or after the instruction joins its episode.
use crate::support::*;
use lemonade_host::steps::{Draft, PlanItem, Provenance};
use serde_json::{Value, json};

fn plan(text: &str, at: i64) -> Draft {
    Draft::new("plan", text, Provenance::Claim, "report_step", at).with_items(vec![
        PlanItem::new("Run the failing test", "in_progress", "report_step"),
        PlanItem::new("Fix it", "pending", "report_step"),
    ])
}

fn event<'a>(events: &'a [Value], kind: &str) -> &'a Value {
    let found: Vec<&Value> = events.iter().filter(|e| e["kind"] == kind).collect();
    assert_eq!(found.len(), 1, "{kind}: {events:?}");
    found[0]
}

/// `journal.session` of the session.
fn shown(r: &Repo) -> Value {
    let view =
        r.j.session(&r.ws, r.session(), None, None, r.now() + 1000)
            .unwrap();
    serde_json::to_value(view).unwrap()
}

#[test]
fn what_followed_an_instruction_that_is_read_late_is_of_its_episode() {
    let mut r = Repo::new();
    r.start();
    let asked = r.tick();
    let planned = r.tick();
    r.record(&[plan("Plan: find the cause", planned)]);
    r.command("npm test", 1);
    r.edit("src/a.ts", "export const a = 2;\n");
    assert!(r.episodes().is_empty(), "no instruction is read yet");
    assert_eq!(r.steps()[0]["episode"], 0);
    let before = r.events().iter().map(|e| e.seq).max().unwrap();
    r.prompt_at("Make the test pass", asked);

    let view = shown(&r);
    let episode = r.episodes()[0];
    assert_eq!(view["episodes"].as_array().unwrap().len(), 1, "{view}");
    assert_eq!(view["episodes"][0]["started"], asked);
    let events = view["events"].as_array().unwrap();
    // The start of the session came before the instruction and stays of no episode.
    assert_eq!(event(events, "session")["episode"], Value::Null);
    let steps = view["steps"].as_array().unwrap();
    assert_eq!(of_kind(steps, "plan")[0]["episode"], episode, "{steps:?}");
    for kind in ["command", "edit"] {
        let event = event(events, kind);
        assert_eq!(event["episode"], episode, "{kind}");
        // A reader that follows the journal hears of the change, and the event has the step the
        // host stored before it.
        assert!(event["seq"].as_i64().unwrap() > before, "{event}");
        assert_eq!(event["step"], of_kind(steps, "plan")[0]["id"], "{event}");
    }
    // The rules read them too, and the episode counts them.
    assert_eq!(texts_of(steps, "verify"), ["npm test failed (exit 1)"]);
    let counted = &view["episodes"][0];
    assert_eq!(counted["counts"]["edits"], 1, "{counted}");
    assert_eq!(counted["counts"]["commands"], 1, "{counted}");
    assert_eq!(counted["counts"]["failures"], 1, "{counted}");
    assert_eq!(counted["state"], "running");
    // What follows is as if the instruction had been read first.
    r.command("npm test", 0);
    let steps = r.steps();
    assert_eq!(of_kind(&steps, "fixed").len(), 1, "{steps:?}");
    assert_eq!(texts_of(&steps, "verify").len(), 2, "{steps:?}");
    assert_eq!(r.plan()[0]["text"], "Run the failing test");
}

fn texts_of(steps: &[Value], kind: &str) -> Vec<String> {
    of_kind(steps, kind)
        .iter()
        .map(|s| s["text"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_step_at_the_time_of_the_instruction_is_of_it_and_an_earlier_one_is_of_none() {
    let mut r = Repo::new();
    let started = r.start();
    let asked = started + 1000;
    r.record(&[
        plan("Plan before", asked - 1),
        Draft::new("next", "Then this", Provenance::Claim, "report_step", asked),
    ]);
    r.set_clock(asked + 500);
    r.prompt_at("Go on", asked);
    let steps = r.steps();
    let episode = json!(r.episodes()[0]);
    assert_eq!(of_kind(&steps, "plan")[0]["episode"], 0);
    assert_eq!(of_kind(&steps, "next")[0]["episode"], episode);
    // A later instruction takes nothing: the session has an episode for every time since the first.
    r.prompt("And now that");
    let again = r.steps();
    assert_eq!(of_kind(&again, "plan")[0]["episode"], 0);
    assert_eq!(of_kind(&again, "next")[0]["episode"], episode);
}

#[test]
fn a_question_and_a_decision_stored_early_join_it_as_well() {
    let mut r = Repo::new();
    r.start();
    let asked = r.tick();
    let session = r.session();
    let at = r.tick();
    r.j.db_for_tests()
        .execute_batch(&format!(
            "INSERT INTO questions(id, workspace, session, question, state, asked, seq)
               VALUES ('q-1', '{ws}', {session}, 'Use cents?', 'pending', {at}, 900001);
             INSERT INTO approvals(id, workspace, session, tool, kind, tool_name, title, detail,
                 state, requested, seq)
               VALUES ('a-1', '{ws}', {session}, 'claude-code', 'command', 'Bash', '{{}}', '{{}}',
                 'pending', {at}, 900002);
             INSERT INTO usage_events(workspace, session, at, source, input, seq)
               VALUES ('{ws}', {session}, {at}, 'hook', 12, 900003);",
            ws = r.ws
        ))
        .unwrap();
    r.command("ls", 0);
    let command = r.events().iter().find(|e| e.kind == "command").unwrap().id;
    r.j.db_for_tests()
        .execute(
            "INSERT INTO decisions(number, workspace, key, value, status, actor, event, paths,
               created, seq, session) VALUES (1, ?1, 'unit', 'cents', 'assumption', 'claude-code',
               ?2, '[]', ?3, 900004, ?4)",
            rusqlite::params![r.ws, command, at, session],
        )
        .unwrap();
    r.prompt_at("Store the amounts", asked);
    let episode = r.episodes()[0];
    for table in ["questions", "approvals", "usage_events", "decisions"] {
        let of: Option<i64> =
            r.j.db_for_tests()
                .query_row(&format!("SELECT episode FROM {table}"), [], |r| r.get(0))
                .unwrap();
        assert_eq!(of, Some(episode), "{table}");
    }
}
