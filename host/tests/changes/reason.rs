//! Why a line changed (docs/extension.md sections 9.1 and 13.1): what became of a request, or of a
//! call that was refused, is never the reason of the edit that came after it, and neither is a
//! step that says how the work was checked or that it is done.
use crate::support::*;
use lemonade_host::{
    approval::record,
    coded::Coded,
    session::Fact,
    steps::{self, Draft, Provenance},
};
use serde_json::{Value, json};

const FILE: &str = "data/rates.json";
const CLAIM: &str = "Bring the rates up to date";

/// The request `Run make rates` of session `s1`, decided (`approved` or `denied`, by `person` or
/// `rule`) or ended without an answer (`expired`, `cancelled`).
fn request(w: &World, state: &'static str, by: Option<&'static str>) {
    let (session, episode) = (w.session_id("s1"), w.episode_id("s1", 1));
    let (at, id) = (w.tick(), record::new_id());
    let title = Coded::new(
        "approval.title.run",
        json!({"command": "make rates"}),
        "Run make rates",
    );
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            let new = record::New {
                workspace: &w.ws,
                session,
                episode: Some(episode),
                tool: "claude-code",
                kind: "command",
                tool_name: "Bash",
                call: Some("call-1"),
                link: &Value::Null,
                title: &title,
                detail: &json!({}),
                at,
            };
            record::insert(c, &id, &new).unwrap();
            let phase = if let Some(by) = by {
                let verdict = record::Verdict {
                    state,
                    decision: if state == "approved" { "allow" } else { "deny" },
                    reason: None,
                    rule: (by == "rule").then_some("r-1"),
                    by,
                };
                assert!(record::decide(c, &id, &verdict, at).unwrap());
                "decided"
            } else {
                assert!(record::end(c, &id, state, at).unwrap());
                state
            };
            let approval = record::load(c, &id).unwrap().unwrap();
            let said = Coded::new("approval.event.rule", json!({"match": "**"}), "Answered");
            record::event(c, &approval, phase, &said, "person", Some("call-1"), at).unwrap();
            steps::catch_up(c).unwrap();
            Ok(())
        })
        .unwrap();
}

/// The call of `make rates`, or of the tool `WebFetch`, that was refused.
fn refused(w: &World, tool: bool, source: Option<&str>, unanswered: bool) {
    let (session, at) = (w.session_id("s1"), w.tick());
    let call = "call-1".to_owned();
    let mut facts = vec![if tool {
        Fact::Tool {
            call: call.clone(),
            name: "WebFetch".to_owned(),
            input: json!({}),
            subagent: None,
        }
    } else {
        Fact::Command {
            call: call.clone(),
            command: "make rates".to_owned(),
            shell: None,
            subagent: None,
        }
    }];
    if let Some(source) = source {
        facts.push(Fact::Refused {
            call: call.clone(),
            source: source.to_owned(),
        });
    }
    if unanswered {
        facts.push(Fact::Unanswered { call: call.clone() });
    }
    facts.push(if tool {
        Fact::ToolEnd {
            call,
            failed: true,
            declined: true,
        }
    } else {
        Fact::CommandEnd {
            call,
            exit: None,
            failed: true,
            output: String::new(),
            duration: None,
            declined: true,
        }
    });
    w.shared
        .with(|j| {
            j.driven_facts(session, at, &facts).unwrap();
            Ok(())
        })
        .unwrap();
}

type Happens = Box<dyn Fn(&World)>;

/// Every fact of a request or of a refused call (section 9.4), and what leads to it.
fn facts() -> Vec<(&'static str, Happens)> {
    vec![
        (
            "You declined to run make rates",
            Box::new(|w| request(w, "denied", Some("person"))),
        ),
        (
            "Declined by rule: Run make rates",
            Box::new(|w| request(w, "denied", Some("rule"))),
        ),
        (
            "Declined outside LEMON: Run make rates",
            Box::new(|w| {
                refused(w, false, None, false);
                request(w, "cancelled", None);
            }),
        ),
        (
            "Not answered: Run make rates",
            Box::new(|w| request(w, "expired", None)),
        ),
        (
            "Not run: LEMON did not answer (make rates)",
            Box::new(|w| refused(w, false, None, true)),
        ),
        (
            "Allowed by rule: **",
            Box::new(|w| request(w, "approved", Some("rule"))),
        ),
        (
            "You allowed it to run make rates",
            Box::new(|w| request(w, "approved", Some("person"))),
        ),
        (
            "Claude Code did not allow it to run make rates",
            Box::new(|w| refused(w, false, Some("config"), false)),
        ),
        (
            "Claude Code did not allow it to use WebFetch",
            Box::new(|w| refused(w, true, Some("config"), false)),
        ),
        (
            "It was not allowed to run make rates",
            Box::new(|w| refused(w, false, None, false)),
        ),
        (
            "It was not allowed to use WebFetch",
            Box::new(|w| refused(w, true, None, false)),
        ),
    ]
}

/// Every step that says how the work was checked or that it is done, and what leads to it.
fn ends() -> Vec<(&'static str, Happens)> {
    vec![
        ("All done", Box::new(|w| says(w, "done", "All done"))),
        (
            "The tests pass",
            Box::new(|w| says(w, "verify", "The tests pass")),
        ),
        (
            "npm test passed",
            Box::new(|w| w.agent_command("s1", "npm test", 0)),
        ),
        (
            "npm test failed (exit 1)",
            Box::new(|w| w.agent_command("s1", "npm test", 1)),
        ),
        (
            "Not verified: no check ran after the last edit",
            Box::new(|w| {
                w.agent_edit("s1", "docs/notes.md", None, "one\n");
                w.stop("s1");
            }),
        ),
    ]
}

/// What the agent said it is doing.
fn claim(w: &World, text: &str) {
    says(w, "progress", text);
}

fn says(w: &World, kind: &'static str, text: &str) {
    let (session, at) = (w.session_id("s1"), w.tick());
    let draft = Draft::new(kind, text, Provenance::Claim, "report_step", at);
    w.shared
        .with(|j| {
            steps::store::record(j.db_for_tests(), session, at, &[draft]).unwrap();
            Ok(())
        })
        .unwrap();
}

/// The text of the step the newest edit stands in: its place in the timeline.
fn stands_in(w: &World) -> Option<String> {
    w.shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row(
                    "SELECT (SELECT text FROM steps WHERE id=e.step) FROM events e
                     WHERE kind='edit' ORDER BY id DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .unwrap())
        })
        .unwrap()
}

/// The newest edit of the file as Changes lists it.
fn listed(w: &World) -> Value {
    let list = w.list(json!({ "session": w.session_id("s1") }));
    let files = list["files"].as_array().unwrap();
    let file = files.iter().find(|f| f["path"] == FILE).unwrap();
    let edits = file["edits"].as_array().unwrap();
    edits.last().unwrap().clone()
}

#[test]
fn no_fact_of_a_request_or_a_refused_call_is_the_reason_of_an_edit() {
    for (fact, happens) in facts() {
        let w = World::new();
        w.prompt("s1", "Update the rates");
        claim(&w, CLAIM);
        happens(&w);
        w.agent_edit("s1", FILE, None, "{}\n");
        // The timeline keeps the edit in its place, after the fact.
        assert_eq!(stands_in(&w).as_deref(), Some(fact));
        let edit = listed(&w);
        assert_eq!(edit["step"]["text"], CLAIM, "{fact}: {edit}");
        assert_eq!(edit["step"]["provenance"], "claim", "{fact}");
    }
}

#[test]
fn an_edit_with_nothing_but_such_facts_has_its_prompt_and_no_step() {
    for (fact, happens) in facts() {
        let w = World::new();
        w.prompt("s1", "Update the rates");
        happens(&w);
        w.agent_edit("s1", FILE, None, "{}\n");
        assert_eq!(stands_in(&w).as_deref(), Some(fact));
        let edit = listed(&w);
        assert_eq!(edit["step"], Value::Null, "{fact}: {edit}");
        assert_eq!(edit["instruction"], "Update the rates", "{fact}");
    }
}

#[test]
fn no_check_and_no_end_of_the_work_is_the_reason_of_an_edit() {
    for (end, happens) in ends() {
        for claimed in [true, false] {
            let w = World::new();
            w.prompt("s1", "Update the rates");
            if claimed {
                claim(&w, CLAIM);
            }
            happens(&w);
            w.agent_edit("s1", FILE, None, "{}\n");
            assert_eq!(stands_in(&w).as_deref(), Some(end));
            let edit = listed(&w);
            let step = if claimed { json!(CLAIM) } else { Value::Null };
            assert_eq!(edit["step"]["text"], step, "{end}: {edit}");
            assert_eq!(edit["instruction"], "Update the rates", "{end}");
        }
    }
}

/// `Looking through data (3 files)` says what the agent did before the edit, not why it made it.
#[test]
fn that_the_agent_looked_through_files_is_not_the_reason_of_an_edit() {
    const LOOKED: &str = "Looking through data (3 files)";
    for claimed in [true, false] {
        let w = World::new();
        w.prompt("s1", "Update the rates");
        if claimed {
            claim(&w, CLAIM);
        }
        let (session, at) = (w.session_id("s1"), w.tick());
        let looked = Draft::new(
            "progress",
            LOOKED,
            Provenance::Inference,
            "rule:investigating",
            at,
        );
        w.shared
            .with(|j| {
                steps::store::record(j.db_for_tests(), session, at, &[looked]).unwrap();
                Ok(())
            })
            .unwrap();
        w.agent_edit("s1", FILE, None, "{}\n");
        assert_eq!(stands_in(&w).as_deref(), Some(LOOKED));
        let edit = listed(&w);
        let step = if claimed { json!(CLAIM) } else { Value::Null };
        assert_eq!(edit["step"]["text"], step, "{edit}");
        assert_eq!(edit["instruction"], "Update the rates");
    }
}

#[test]
fn a_change_a_command_made_after_a_declined_one_is_not_because_of_the_refusal() {
    a_sed_after("You declined to run make rates", |w| {
        request(w, "denied", Some("person"));
    });
}

#[test]
fn a_change_a_command_made_after_the_agent_was_done_is_not_because_it_was() {
    a_sed_after("All done", |w| says(w, "done", "All done"));
}

/// `happens` stores the step `before`, and a command changes the file after it.
fn a_sed_after(before: &str, happens: impl Fn(&World)) {
    const SED: &str = "sed -i s/pass/passes/ data/rates.json";
    for claimed in [true, false] {
        let w = World::new();
        w.prompt("s1", "Update the rates");
        if claimed {
            claim(&w, CLAIM);
        }
        happens(&w);
        w.agent_command("s1", SED, 0);
        // A step that is newer than the command is not the command's.
        claim(&w, "Now the tests");
        let ids = (w.session_id("s1"), w.episode_id("s1", 1));
        let event = w.plant_edit(
            ids,
            "claude-code",
            "",
            FILE,
            Some("pass\n"),
            Some("passes\n"),
        );
        w.shared
            .with(|j| {
                let c = j.db_for_tests();
                c.execute(
                    "UPDATE events SET step=NULL, detail=json_set(detail, '$.via',
                       (SELECT max(id) FROM events WHERE kind='command')) WHERE id=?1",
                    [event],
                )
                .unwrap();
                steps::store::link_event(c, event, ids.0, ids.1).unwrap();
                Ok(())
            })
            .unwrap();
        assert_eq!(stands_in(&w).as_deref(), Some(before));
        let edit = listed(&w);
        let step = if claimed { json!(CLAIM) } else { Value::Null };
        assert_eq!(edit["step"]["text"], step, "{edit}");
        // What made the change is said beside it.
        assert_eq!(edit["confidence"]["reason"]["args"]["command"], SED);
    }
}
