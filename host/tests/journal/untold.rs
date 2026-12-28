//! A check whose result nobody told (docs/extension.md sections 3.1, 3.3 and 9.4): it ran, so it is
//! an event and a fact of its own, and it is neither a pass nor a failure for any reader. Each
//! channel that can leave the result out is here. Synthetic data only.
use crate::support::*;
use lemonade_host::{
    journal::{JournalEvent, Shared, SpoolDoc, call_method, call_method_from},
    session::{DrivenSession, Fact},
};
use serde_json::{Value, json};

const AGENT: &str = "cccc0000-0000-4000-8000-000000000041";
const PROMPT: &str = "Run the checks";

struct Watched {
    rig: Rig,
    ws: String,
    source: &'static str,
}

impl Watched {
    /// A session of `source` with one instruction.
    fn of(source: &'static str) -> Watched {
        let mut rig = Rig::new();
        let ws = rig.workspace().id;
        let mut watched = Watched { rig, ws, source };
        let asked = match source {
            "cursor" => "beforeSubmitPrompt",
            _ => "UserPromptSubmit",
        };
        watched.hook(asked, 0, json!({"prompt": PROMPT, "generation_id": "g"}));
        watched
    }

    fn hook(&mut self, name: &str, at: i64, extra: Value) {
        let main = self.rig.main.clone();
        let mut payload = hook(AGENT, name, &main, extra);
        if self.source == "cursor" {
            payload["conversation_id"] = json!(AGENT);
            payload["workspace_roots"] = json!([main]);
        }
        let mut document: SpoolDoc = doc("post", T0 + at, &main, payload, vec![]);
        document.source = self.source.to_owned();
        self.rig.journal.ingest_document(&document, None).unwrap();
    }

    fn facts(&mut self, at: i64, facts: &[Fact]) {
        let session = self.session()["id"].as_i64().unwrap();
        self.rig
            .journal
            .transcript_facts(session, T0 + at, facts)
            .unwrap();
    }

    fn session(&self) -> Value {
        let all = self
            .rig
            .journal
            .sessions(&self.ws, 5, None, None, T0 + 60_000)
            .unwrap();
        serde_json::to_value(&all[0]).unwrap()
    }

    /// The state of the session, and the checks it stands on as command and failed.
    fn verification(&self) -> (String, Vec<(String, bool)>) {
        verification(&self.session())
    }

    fn commands(&self) -> Vec<JournalEvent> {
        let since = self.rig.journal.since(&self.ws, 0, 1000, T0 + 60_000);
        let events = since.unwrap().events;
        events.into_iter().filter(|e| e.kind == "command").collect()
    }

    /// Code, text and provenance of the steps of this kind.
    fn steps(&self, kind: &str) -> Vec<(String, String, String)> {
        let since = self.rig.journal.since(&self.ws, 0, 1000, T0 + 60_000);
        since
            .unwrap()
            .steps
            .iter()
            .filter(|s| s["kind"] == kind)
            .map(|s| {
                (
                    s["textCode"]["code"].as_str().unwrap_or("").to_owned(),
                    s["text"].as_str().unwrap().to_owned(),
                    s["provenance"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    }
}

fn verification(session: &Value) -> (String, Vec<(String, bool)>) {
    let v = &session["verification"];
    let checks = v["checks"].as_array().unwrap().iter();
    let checks = checks
        .map(|c| {
            (
                c["command"].as_str().unwrap().to_owned(),
                c["failed"] == true,
            )
        })
        .collect();
    (v["state"].as_str().unwrap().to_owned(), checks)
}

fn step(code: &str, text: &str) -> (String, String, String) {
    (code.to_owned(), text.to_owned(), "fact".to_owned())
}

fn untold(check: &str) -> (String, String, String) {
    step(
        "steps.fact.untold",
        &format!("{check} ran, its result was not told"),
    )
}

fn none() -> (String, Vec<(String, bool)>) {
    ("none".to_owned(), vec![])
}

fn state(name: &str, checks: &[(&str, bool)]) -> (String, Vec<(String, bool)>) {
    let checks = checks.iter().map(|(c, f)| ((*c).to_owned(), *f)).collect();
    (name.to_owned(), checks)
}

/// A PostToolUse of Codex whose rollout had no line for the command yet.
fn codex(command: &str, call: &str) -> Value {
    json!({"tool_name": "Bash", "tool_use_id": call, "tool_input": {"command": command},
           "tool_response": "not ok 1 - adds\n# fail 1"})
}

/// The end of a call as the rollout tells it.
fn ended(call: &str, exit: i64) -> Fact {
    Fact::CommandEnd {
        call: call.to_owned(),
        exit: Some(exit),
        failed: exit != 0,
        output: String::new(),
        duration: Some(20),
        declined: false,
    }
}

#[test]
fn a_codex_hook_without_an_exit_code_is_no_pass() {
    let mut s = Watched::of("codex");
    s.hook("PostToolUse", 100, codex("npm test", "exec-1"));
    let event = &s.commands()[0];
    assert_eq!(event.detail["check"], true, "it is a check that ran");
    assert_eq!(event.detail["exitCode"], Value::Null);
    assert_eq!(event.detail["failed"], false);
    assert_eq!(event.summary, "Ran npm test (result not told)");
    assert_eq!(event.summary_code.as_ref().unwrap()["args"]["count"], 4);
    assert_eq!(s.verification(), none());
    assert_eq!(s.session()["counts"]["failures"], 0);
    assert_eq!(s.steps("verify"), [untold("npm test")]);
}

#[test]
fn a_cursor_shell_without_an_exit_code_is_no_pass() {
    for output in ["1 failing", "{\"output\":\"1 failing\"}"] {
        let mut s = Watched::of("cursor");
        s.hook(
            "postToolUse",
            100,
            json!({"tool_name": "Shell", "tool_use_id": "t1",
                   "tool_input": {"command": "npm test"}, "tool_output": output}),
        );
        let event = &s.commands()[0];
        assert_eq!(event.summary, "Ran npm test (result not told)", "{output}");
        assert_eq!(s.verification(), none(), "{output}");
        assert_eq!(s.steps("verify"), [untold("npm test")], "{output}");
    }
}

/// The hook came, so the call succeeded: Claude Code tells a failure as PostToolUseFailure.
#[test]
fn a_bash_call_of_claude_code_whose_hook_came_still_passes() {
    let mut s = Watched::of("claude-code");
    s.hook(
        "PostToolUse",
        100,
        json!({"tool_name": "Bash", "tool_use_id": "t1", "tool_input": {"command": "npm test"},
               "tool_response": {"stdout": "ok", "stderr": "", "interrupted": false}}),
    );
    assert_eq!(s.commands()[0].detail["exitCode"], 0);
    assert_eq!(s.commands()[0].summary, "Ran npm test (passed)");
    assert_eq!(s.verification(), state("passed", &[("npm test", false)]));
    assert_eq!(
        s.steps("verify"),
        [step("steps.fact.passed", "npm test passed")]
    );
}

/// What Claude Code answers for a line that ended with 1 because of what its last program says with
/// that, such as `git diff` of a difference: it is no error.
fn excused(command: &str, output: &str, means: &str) -> Value {
    json!({"tool_name": "Bash", "tool_use_id": "t1", "tool_input": {"command": command},
           "tool_response": {"stdout": output, "stderr": "", "interrupted": false,
                             "returnCodeInterpretation": means}})
}

/// The tests before that program can have ended the line as well: only their own words count then.
#[test]
fn a_line_that_ended_with_1_and_is_no_error_to_claude_code_is_no_pass() {
    let line = "npm test && git diff --stat";
    for (output, name) in [
        (
            "\u{2139} tests 2\n\u{2139} pass 1\n\u{2139} fail 1",
            "failed",
        ),
        (
            "\u{2139} tests 2\n\u{2139} pass 2\n\u{2139} fail 0",
            "untold",
        ),
        ("", "untold"),
    ] {
        let mut s = Watched::of("claude-code");
        s.hook("PostToolUse", 100, excused(line, output, "Files differ"));
        let event = &s.commands()[0];
        assert_eq!(event.detail["exitCode"], Value::Null, "{output}");
        let failed = name == "failed";
        assert_eq!(event.detail["failed"], failed, "{output}");
        assert_eq!(s.session()["counts"]["failures"], u8::from(failed));
        let (known, said) = match failed {
            true => (
                state("failed", &[("npm test", true)]),
                step("steps.fact.failedNoExit", "npm test failed"),
            ),
            false => (none(), untold("npm test")),
        };
        assert_eq!(s.verification(), known, "{output}");
        assert_eq!(s.steps("verify"), [said], "{output}");
    }
}

/// Tests that ran in a statement before the check: the output does not say whose their failure is.
#[test]
fn a_failure_of_the_tests_before_it_is_not_put_down_to_a_check() {
    let fail = "\u{2139} tests 2\n\u{2139} pass 1\n\u{2139} fail 1";
    for (line, means) in [
        (
            "npm test; npm run lint && grep -rn TODO src",
            "No matches found",
        ),
        ("npm test; npm run lint", ""),
    ] {
        let mut s = Watched::of("claude-code");
        s.hook("PostToolUse", 100, excused(line, fail, means));
        assert_eq!(s.commands()[0].detail["failed"], false, "{line}");
        assert_eq!(s.session()["counts"]["failures"], 0, "{line}");
        assert_eq!(s.verification(), none(), "{line}");
        assert_eq!(s.steps("verify"), [untold("npm run lint")], "{line}");
    }
}

/// A search that found nothing is a line like every other one.
#[test]
fn a_search_that_found_nothing_is_no_failure() {
    let search = "grep -rn total src";
    let mut found = excused(search, "", "");
    let said = [found.clone(), {
        found["tool_response"]["returnCodeInterpretation"] = json!("No matches found");
        found
    }]
    .map(|answer| {
        let mut s = Watched::of("claude-code");
        s.hook("PostToolUse", 100, answer);
        assert_eq!(s.commands()[0].detail["failed"], false);
        assert_eq!(s.session()["counts"]["failures"], 0);
        s.commands()[0].summary.clone()
    });
    assert_eq!(said[0], said[1]);
}

/// An untold run changes nothing in what is known: a result told before stands, as after a call
/// that was declined.
#[test]
fn an_untold_run_leaves_the_result_told_before() {
    for (exit, name) in [(0, "passed"), (1, "failed")] {
        let mut s = Watched::of("codex");
        let mut told = codex("npm test", "exec-1");
        told["tool_response"] = json!({"exit_code": exit, "output": ""});
        s.hook("PostToolUse", 100, told);
        s.hook("PostToolUse", 200, codex("npm test", "exec-2"));
        assert_eq!(
            s.verification(),
            state(name, &[("npm test", exit != 0)]),
            "{exit}"
        );
        assert_eq!(s.steps("verify").len(), 2);
        assert_eq!(s.steps("verify")[1], untold("npm test"));
        // Neither fixed nor broken by a run nobody knows the result of.
        assert_eq!(s.steps("fixed"), []);
        assert_eq!(s.steps("blocked"), []);
    }
}

/// The hook came before the rollout's line: the rollout tells the result later, and every reader
/// has it then, in the step that said that it was not told.
#[test]
fn a_result_told_later_is_the_result_of_the_check() {
    for (exit, name, said) in [
        (0, "passed", step("steps.fact.passed", "npm test passed")),
        (
            1,
            "failed",
            step("steps.fact.failed", "npm test failed (exit 1)"),
        ),
    ] {
        let mut s = Watched::of("codex");
        s.hook("PostToolUse", 100, codex("npm test", "exec-1"));
        assert_eq!(s.steps("verify"), [untold("npm test")]);
        s.facts(300, &[ended("exec-1", exit)]);
        assert_eq!(s.commands().len(), 1);
        assert_eq!(s.commands()[0].detail["exitCode"], exit);
        assert_eq!(s.verification(), state(name, &[("npm test", exit != 0)]));
        assert_eq!(s.session()["counts"]["failures"], exit);
        assert_eq!(s.steps("verify"), [said], "one step, changed in place");
        // Read again from all its events, as after a restart: the same step, once.
        let episode: i64 = s
            .rig
            .journal
            .db_for_tests()
            .query_row("SELECT MAX(id) FROM episodes", [], |r| r.get(0))
            .unwrap();
        lemonade_host::steps::rules::run(s.rig.journal.db_for_tests(), episode).unwrap();
        assert_eq!(s.steps("verify").len(), 1);
    }
}

#[test]
fn a_result_told_later_never_takes_the_place_of_a_newer_run() {
    let mut s = Watched::of("codex");
    s.hook("PostToolUse", 100, codex("npm test", "exec-1"));
    let mut newer = codex("npm test", "exec-2");
    newer["tool_response"] = json!({"exit_code": 0, "output": ""});
    s.hook("PostToolUse", 200, newer);
    s.facts(300, &[ended("exec-1", 1)]);
    // The event that changed last is the newest by `seq`: the older run, which failed.
    let exits: Vec<Value> = s
        .commands()
        .iter()
        .map(|e| e.detail["exitCode"].clone())
        .collect();
    assert_eq!(exits, [json!(0), json!(1)]);
    assert_eq!(s.verification(), state("passed", &[("npm test", false)]));
}

/// The session ended while its check still ran: nobody ever told how it came out.
#[test]
fn a_check_that_still_ran_when_the_session_ended_is_no_pass() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let session = rig
        .journal
        .driven_create(&DrivenSession {
            cwd: &rig.main,
            actor: "codex",
            agent_session: Some(AGENT),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at: T0,
        })
        .unwrap();
    let text = PROMPT.to_owned();
    let command = Fact::Command {
        call: "exec-1".to_owned(),
        command: "npm test".to_owned(),
        shell: None,
        subagent: None,
    };
    let j = &mut rig.journal;
    j.driven_facts(
        session,
        T0 + 10,
        &[Fact::Prompt { id: None, text }, command],
    )
    .unwrap();
    j.driven_process(
        session,
        &lemonade_host::session::ProcessUpdate {
            at: T0 + 500,
            process: json!({"state": "interrupted"}),
            state: "ended",
            phase: Some(("interrupted", None)),
            agent_session: None,
            model: None,
            episode_end: Some("interrupted"),
        },
    )
    .unwrap();
    let s = Watched {
        rig,
        ws,
        source: "codex",
    };
    assert_eq!(s.commands()[0].summary, "Ran npm test");
    assert_eq!(s.verification(), none());
    assert_eq!(s.steps("verify"), []);
}

/// A journal an earlier host wrote holds untold runs among the checks of its sessions.
#[test]
fn an_untold_result_stored_by_an_earlier_host_is_read_as_untold() {
    let mut s = Watched::of("codex");
    s.hook("PostToolUse", 100, codex("npm test", "exec-1"));
    let event = s.commands()[0].id;
    let checks = json!([
        {"command": "npm test", "exitCode": null, "failed": false, "at": T0 + 100, "event": event},
    ]);
    let db = s.rig.journal.db_for_tests();
    for table in ["sessions", "episodes"] {
        db.execute(
            &format!("UPDATE {table} SET checks=?1"),
            [checks.to_string()],
        )
        .unwrap();
    }
    assert_eq!(s.verification(), none());
}

/// The person's own commands (section 4.15): a shell without shell integration tells no code.
#[test]
fn a_terminal_command_without_an_exit_code_is_no_pass() {
    let rig = Rig::new();
    let shared = Shared::with_journal(
        rig.main.parent().unwrap(),
        lemonade_host::journal::Journal::memory().unwrap(),
    );
    let ws = shared
        .with(|j| j.open_workspace(rig.main.to_str().unwrap()))
        .unwrap();
    let record = |command: &str, at: i64| {
        let payload = json!({
            "root": rig.main, "cwd": rig.main, "command": command, "confidence": "high",
            "exitCode": null, "startedAt": at, "endedAt": at + 10, "output": "1 failing",
            "terminal": "sh",
        });
        let params = json!({"source": "terminal", "payload": payload});
        call_method(&shared, "journal.record", &params, at + 20).unwrap()
    };
    record("npm test", T0);
    record("ls", T0 + 100);
    let read = |method: &str, params: Value| {
        call_method_from(&shared, method, &params, T0 + 1000, false).unwrap()
    };
    let page = read(
        "journal.since",
        json!({"workspace": ws.id, "after": 0, "limit": 50}),
    );
    let said: Vec<&str> = page["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["summary"].as_str().unwrap())
        .collect();
    assert_eq!(said, ["Ran npm test (result not told)", "Ran ls"]);
    let sessions = read("journal.sessions", json!({"workspace": ws.id, "limit": 5}));
    assert_eq!(verification(&sessions["sessions"][0]), none());
}
