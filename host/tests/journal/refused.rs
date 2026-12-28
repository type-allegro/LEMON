//! A call that was not let through (docs/extension.md sections 4.12, 8 and 9.4): it ran nothing, so
//! it is no result of a check and has no outcome, and only a report that names the person, or an
//! approval LEMON holds, says that the person refused it.
use crate::support::*;
use lemonade_host::{
    journal::JournalEvent,
    session::{DrivenSession, Fact},
};
use serde_json::{Value, json};

struct Driven {
    rig: Rig,
    ws: String,
    session: i64,
    calls: usize,
}

impl Driven {
    fn of(actor: &str) -> Driven {
        let mut rig = Rig::new();
        let ws = rig.workspace().id;
        let session = rig
            .journal
            .driven_create(&DrivenSession {
                cwd: &rig.main,
                actor,
                agent_session: Some("bbbb0000-0000-4000-8000-000000000023"),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at: T0,
            })
            .unwrap();
        let mut driven = Driven {
            rig,
            ws,
            session,
            calls: 0,
        };
        let text = "Run the checks".to_owned();
        driven.facts(10, &[Fact::Prompt { id: None, text }]);
        driven
    }

    fn facts(&mut self, at: i64, facts: &[Fact]) {
        self.rig
            .journal
            .driven_facts(self.session, T0 + at, facts)
            .unwrap();
    }

    /// A command called at `at` that ended `took` later: with an exit code, or refused by
    /// `Some(source)`, or by nobody it names.
    fn command(&mut self, at: i64, took: i64, command: &str, end: Result<i64, Option<&str>>) {
        self.calls += 1;
        let call = format!("call-{}", self.calls);
        self.facts(
            at,
            &[Fact::Command {
                call: call.clone(),
                command: command.to_owned(),
                shell: None,
                subagent: None,
            }],
        );
        let mut facts = Vec::new();
        if let Err(Some(source)) = end {
            facts.push(Fact::Refused {
                call: call.clone(),
                source: source.to_owned(),
            });
        }
        facts.push(Fact::CommandEnd {
            call,
            exit: end.ok(),
            failed: end != Ok(0),
            output: String::new(),
            duration: None,
            declined: end.is_err(),
        });
        self.facts(at + took, &facts);
        self.rig.journal.scan_pending_now(T0 + at + took + 5000);
    }

    fn events(&self, kind: &str) -> Vec<JournalEvent> {
        let since = self.rig.journal.since(&self.ws, 0, 1000, T0 + 1_000_000);
        let events = since.unwrap().events;
        events.into_iter().filter(|e| e.kind == kind).collect()
    }

    fn steps(&self) -> Vec<Value> {
        let since = self.rig.journal.since(&self.ws, 0, 1000, T0 + 1_000_000);
        since.unwrap().steps
    }

    fn blocked(&self) -> Vec<(String, String)> {
        self.steps()
            .iter()
            .filter(|s| s["kind"] == "blocked")
            .map(|s| {
                assert_eq!(s["provenance"], "fact");
                let code = s["textCode"]["code"].as_str().unwrap().to_owned();
                (code, s["text"].as_str().unwrap().to_owned())
            })
            .collect()
    }

    fn checks(&self) -> Vec<(String, bool)> {
        let stored: String = self
            .rig
            .journal
            .db_for_tests()
            .query_row(
                "SELECT checks FROM sessions WHERE id=?1",
                [self.session],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str::<Vec<Value>>(&stored)
            .unwrap()
            .iter()
            .map(|c| {
                (
                    c["command"].as_str().unwrap().to_owned(),
                    c["failed"] == true,
                )
            })
            .collect()
    }
}

#[test]
fn a_declined_check_is_no_result_and_an_earlier_one_stands() {
    let mut s = Driven::of("claude-code");
    s.command(1000, 100, "npm test", Err(Some("user_reject")));
    assert_eq!(s.checks(), []);
    let event = &s.events("command")[0];
    assert_eq!(event.detail["declined"], true);
    assert_eq!(event.detail["check"], false);
    assert!(s.steps().iter().all(|step| step["kind"] != "verify"));

    s.command(2000, 100, "npm test", Ok(0));
    s.command(3000, 100, "npm test", Err(Some("user_reject")));
    assert_eq!(s.checks(), [("npm test".to_owned(), false)]);
    let verify = s.steps().iter().filter(|x| x["kind"] == "verify").count();
    assert_eq!(verify, 1, "the check that passed");
}

/// The failures of the session, and of its episodes together.
fn failures(s: &Driven) -> (i64, i64) {
    let db = s.rig.journal.db_for_tests();
    let one = |sql: &str| db.query_row(sql, [s.session], |r| r.get(0)).unwrap();
    (
        one("SELECT failures FROM sessions WHERE id=?1"),
        one("SELECT SUM(failures) FROM episodes WHERE session=?1"),
    )
}

#[test]
fn a_call_that_never_ran_is_no_failure() {
    let mut s = Driven::of("claude-code");
    s.command(1000, 100, "npm install", Err(Some("user_reject")));
    s.command(2000, 100, "rm -rf dist", Err(None));
    assert_eq!(s.events("command")[0].detail["failed"], true);
    assert_eq!(failures(&s), (0, 0));
    // One that ran and failed counts, whatever was refused before it.
    s.command(3000, 100, "npm test", Ok(1));
    assert_eq!(failures(&s), (1, 1));
    // A tool that LEMON has no kind for, refused.
    let call = || "web-1".to_owned();
    let tool = Fact::Tool {
        call: call(),
        name: "WebFetch".to_owned(),
        input: json!({"url": "https://example.com"}),
        subagent: None,
    };
    let end = Fact::ToolEnd {
        call: call(),
        failed: true,
        declined: true,
    };
    s.facts(4000, &[tool, end]);
    assert_eq!(failures(&s), (1, 1));
}

/// Two channels report one call (section 3.3): the first only that it failed, the next that it was
/// refused. What was counted for the first goes.
#[test]
fn a_failure_that_turns_out_to_be_a_refusal_is_taken_back() {
    let mut s = Driven::of("claude-code");
    let session = "bbbb0000-0000-4000-8000-000000000023";
    let main = s.rig.main.clone();
    for (n, tool, input) in [
        (1, "Bash", json!({"command": "npm install"})),
        (2, "WebFetch", json!({"url": "https://example.com"})),
    ] {
        let call = format!("toolu_{n}");
        let extra = json!({"tool_name": tool, "tool_use_id": call, "tool_input": input,
            "error": "The call did not run"});
        let at = T0 + n * 1000;
        post(
            &mut s.rig.journal,
            at,
            &main,
            session,
            "PostToolUseFailure",
            extra,
        );
        assert_eq!(failures(&s), (1, 1), "{tool}");
        let mut facts = vec![Fact::Refused {
            call: call.clone(),
            source: "user_reject".to_owned(),
        }];
        facts.push(if tool == "Bash" {
            Fact::CommandEnd {
                call,
                exit: None,
                failed: true,
                output: String::new(),
                duration: None,
                declined: true,
            }
        } else {
            Fact::ToolEnd {
                call,
                failed: true,
                declined: true,
            }
        });
        s.facts(n * 1000 + 100, &facts);
        assert_eq!(failures(&s), (0, 0), "{tool}");
    }
}

/// What a run told as failed had replaced stands again when that run turns out to be refused, also
/// where the check was written in other words (section 3.1).
#[test]
fn what_a_refused_run_replaced_stands_again() {
    let mut s = Driven::of("claude-code");
    let stand = |list: &[(&str, bool)]| -> Vec<(String, bool)> {
        list.iter().map(|(c, f)| ((*c).to_owned(), *f)).collect()
    };
    s.command(1000, 100, "npm test", Ok(0));
    s.command(2000, 100, "npm run lint", Ok(0));
    let (main, piped) = (s.rig.main.clone(), "npm test 2>&1 | tail -5");
    post(
        &mut s.rig.journal,
        T0 + 3000,
        &main,
        "bbbb0000-0000-4000-8000-000000000023",
        "PostToolUseFailure",
        json!({"tool_name": "Bash", "tool_use_id": "toolu_9", "tool_input": {"command": piped},
            "error": "The call did not run"}),
    );
    assert_eq!(s.checks(), stand(&[("npm run lint", false), (piped, true)]));
    let call = || "toolu_9".to_owned();
    let refused = Fact::Refused {
        call: call(),
        source: "user_reject".to_owned(),
    };
    let end = Fact::CommandEnd {
        call: call(),
        exit: None,
        failed: true,
        output: String::new(),
        duration: None,
        declined: true,
    };
    s.facts(3100, &[refused, end]);
    let after = stand(&[("npm run lint", false), ("npm test", false)]);
    assert_eq!(s.checks(), after);
}

#[test]
fn only_a_report_that_names_the_person_says_that_they_declined() {
    let cases = [
        (
            Some("user_reject"),
            "steps.fact.declined",
            "You declined to run head -15 a.js",
        ),
        (
            Some("user_abort"),
            "steps.fact.declined",
            "You declined to run head -15 a.js",
        ),
        (
            Some("config"),
            "steps.fact.refusedRun",
            "Claude Code did not allow it to run head -15 a.js",
        ),
        (
            Some("hook"),
            "steps.fact.refusedRun",
            "Claude Code did not allow it to run head -15 a.js",
        ),
        (
            None,
            "steps.fact.notAllowedRun",
            "It was not allowed to run head -15 a.js",
        ),
    ];
    for (source, code, text) in cases {
        let mut s = Driven::of("claude-code");
        s.command(1000, 100, "head -15 a.js", Err(source));
        assert_eq!(s.blocked(), [(code.to_owned(), text.to_owned())]);
        let by = s.events("command")[0].detail.get("declinedBy").cloned();
        assert_eq!(by, source.map(Value::from));
        // What the agent does next follows a refusal the person made, or one nobody asked them.
        s.command(2000, 100, "cat a.js", Ok(0));
        let steps = s.steps();
        let retry = steps.iter().find(|x| x["kind"] == "decision").unwrap();
        let person = code == "steps.fact.declined";
        let expected = if person {
            "steps.retry"
        } else {
            "steps.retryNotAllowed"
        };
        assert_eq!(retry["textCode"]["code"], expected);
        assert_eq!(
            retry["text"].as_str().unwrap().contains("you declined"),
            person
        );
    }
}

#[test]
fn a_refused_call_has_a_sentence_of_its_own_without_an_outcome() {
    let mut s = Driven::of("claude-code");
    s.command(
        1000,
        100,
        "npm install csv-stringify",
        Err(Some("user_reject")),
    );
    let event = &s.events("command")[0];
    let text = "Did not run npm install csv-stringify (not allowed)";
    assert_eq!(event.summary, text);
    let code = event.summary_code.as_ref().unwrap();
    assert_eq!(code["code"], "summary.command.notRun");
    assert_eq!(
        code["args"],
        json!({"command": "npm install csv-stringify"})
    );

    let call = "tool-1".to_owned();
    let name = "WebFetch".to_owned();
    s.facts(
        2000,
        &[
            Fact::Tool {
                call: call.clone(),
                name,
                input: json!({"url": "https://example.com"}),
                subagent: None,
            },
            Fact::Refused {
                call: call.clone(),
                source: "config".to_owned(),
            },
            Fact::ToolEnd {
                call,
                failed: true,
                declined: true,
            },
        ],
    );
    s.rig.journal.scan_pending_now(T0 + 9000);
    let event = &s.events("tool")[0];
    assert_eq!(event.summary, "Did not use WebFetch (not allowed)");
    assert_eq!(
        event.summary_code.as_ref().unwrap()["code"],
        "summary.tool.notUsed"
    );
    assert_eq!(event.detail["declinedBy"], "config");
    let last = s.blocked().pop().unwrap();
    assert_eq!(last.0, "steps.fact.refusedUse");
    assert_eq!(last.1, "Claude Code did not allow it to use WebFetch");
}

#[test]
fn the_result_of_a_check_stands_at_the_time_it_ended() {
    // The person let the command run eight seconds after the agent asked for it.
    let mut s = Driven::of("claude-code");
    s.command(2000, 8000, "npm test", Ok(1));
    s.command(20_000, 700, "npm run lint", Err(Some("config")));
    let steps = s.steps();
    let at = |kind: &str| steps.iter().find(|x| x["kind"] == kind).unwrap()["at"].clone();
    assert_eq!(at("verify"), T0 + 10_000);
    assert_eq!(at("blocked"), T0 + 20_700);
    // The call itself stands where the agent made it.
    assert_eq!(s.events("command")[0].at, T0 + 2000);
}

#[test]
fn a_hook_that_completes_a_streamed_call_settles_its_sentence_in_the_same_transaction() {
    let mut s = Driven::of("claude-code");
    let session = "bbbb0000-0000-4000-8000-000000000023";
    let command = "cat <<'EOF' > notes.txt\none\ntwo\nEOF";
    s.facts(
        1000,
        &[Fact::Command {
            call: "toolu_9".to_owned(),
            command: command.to_owned(),
            shell: None,
            subagent: None,
        }],
    );
    let main = s.rig.main.clone();
    let extra = json!({"tool_name": "Bash", "tool_use_id": "toolu_9",
        "tool_input": {"command": command},
        "tool_response": {"stdout": "", "stderr": "", "interrupted": false}});
    let stored = post(
        &mut s.rig.journal,
        T0 + 1500,
        &main,
        session,
        "PostToolUse",
        extra,
    );
    assert_eq!(stored, 0, "the call has its event already");
    // Read as `lemonade events` and the exports read it: before any later scan.
    let db = s.rig.journal.db_for_tests();
    let (text, code): (String, Option<String>) = db
        .query_row(
            "SELECT summary, summary_code FROM events WHERE kind='command'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(text, "Wrote notes.txt with a heredoc (2 lines)");
    assert!(code.unwrap().contains("summary.command.heredoc"));
}
