//! How LEMON reaches a conversation, and the conversations that called and that LEMON went on with
//! (docs/inside.md section 3, docs/desktop.md section 5.9), as the store tells them. The commands and the
//! agents are tested with the real host in `tests/app/words.test.mjs`.
use crate::{
    support::{Rig, gone, running},
    work::{process, start, store_run},
};
use lemonade_host::app::callfile::{self, By, CallFile};
use serde_json::{Value, json};

/// A conversation of `agent` that called, open in the process of this test.
fn called(rig: &Rig, agent: &str) -> (CallFile, i64) {
    let file = CallFile {
        process: Some(running()),
        ..rig.file(agent, "c-1", &rig.repo("shop"))
    };
    callfile::set_live(&rig.root, running(), agent, "c-1").unwrap();
    rig.call(&file);
    (file, session(rig))
}

fn session(rig: &Rig) -> i64 {
    rig.number("SELECT id FROM sessions WHERE agent_session='c-1'")
}

/// LEMON goes on with the conversation, as `session.send` stores it.
fn goes_on(rig: &Rig, session: i64) {
    rig.journal.with(|j| j.make_driven(session)).unwrap();
    process(rig, session, "running", None);
}

fn reach(rig: &Rig) -> Value {
    let reach = rig.listed("c-1")["reach"].clone();
    json!([
        reach["by"],
        reach["send"],
        reach["why"]["code"],
        reach["hold"]
    ])
}

fn ended(rig: &Rig) -> Value {
    let call = rig.listed("c-1");
    json!([call["state"], call["ended"]["how"]])
}

fn control(rig: &Rig) -> i64 {
    rig.number("SELECT count(*) FROM sessions WHERE control='driven'")
}

#[test]
fn its_own_program_has_it_until_lemon_or_the_daemon_does() {
    for agent in ["claude-code", "codex"] {
        let rig = Rig::new();
        let (_, session) = called(&rig, agent);
        assert_eq!(reach(&rig), json!(["none", "turn", null, null]), "{agent}");
        rig.sql(|db| db.execute("UPDATE sessions SET state='idle'", []));
        assert_eq!(reach(&rig), json!(["none", "takes", null, null]));
        goes_on(&rig, session);
        assert_eq!(reach(&rig), json!(["lemon", "now", null, null]));
        rig.sql(|db| {
            db.execute(
                "UPDATE sessions SET control='attached', process='{\"state\":\"paused\"}'",
                [],
            )
        });
        assert_eq!(reach(&rig), json!(["daemon", "now", null, "pause"]));
    }
}

#[test]
fn a_pause_holds_from_the_first_tool_call_and_the_window_hears_of_it() {
    let rig = Rig::new();
    let (file, _) = called(&rig, "claude-code");
    rig.ok(
        "app.attach",
        json!({ "pid": 1, "version": "0.1.0", "visible": true }),
    );
    let before = rig.ok("app.state", json!({}));
    assert_eq!(before["calls"][0]["reach"]["by"], "none");
    rig.look();
    assert!(
        rig.ok("app.state", json!({ "after": before["seq"] }))["calls"].is_null(),
        "nothing changed"
    );
    callfile::set_holds(&rig.root, "claude-code", "c-1").unwrap();
    rig.look();
    let told = rig.ok("app.state", json!({ "after": before["seq"] }));
    assert_eq!(told["calls"][0]["reach"]["by"], "hooks");
    // What was said once is not said again.
    rig.look();
    let after = rig.ok("app.state", json!({}))["seq"].clone();
    rig.look();
    assert_eq!(rig.ok("app.state", json!({}))["seq"], after);
    // A conversation that is forgotten begins anew.
    let forget = json!({ "call": "claude-code/c-1", "change": rig.change() });
    rig.ok("call.forget", forget);
    rig.later(1_000);
    rig.call(&CallFile {
        called: rig.now.get(),
        ..file
    });
    assert_eq!(reach(&rig)[0], "none");
}

#[test]
fn cursor_holds_only_where_its_hook_called() {
    for (by, reached) in [(By::Hook, "hooks"), (By::Command, "none")] {
        let rig = Rig::new();
        rig.call(&CallFile {
            by,
            ..rig.file("cursor", "c-1", &rig.repo("shop"))
        });
        assert_eq!(
            reach(&rig),
            json!([reached, "never", "session.refused.cursor", null])
        );
    }
}

#[test]
fn a_folder_that_is_gone_is_said_before_the_person_sends() {
    let rig = Rig::new();
    let (file, _) = called(&rig, "claude-code");
    std::fs::rename(&file.cwd, rig.base.join("moved")).unwrap();
    let never = json!(["none", "never", "session.refused.noFolder", null]);
    assert_eq!(reach(&rig), never);
}

#[test]
fn a_copy_of_a_run_is_reached_by_lemon_until_the_run_is_over() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let agent = start(&rig, ("codex", Some("c-1")), &main, Some("r-1"));
    let project = rig.listed("c-1")["project"].clone();
    let project = project.as_str().unwrap();
    store_run(&rig, project, "running");
    process(&rig, agent, "running", None);
    assert_eq!(reach(&rig), json!(["lemon", "now", null, null]));
    process(&rig, agent, "ended", None);
    store_run(&rig, project, "rejected");
    assert_eq!(
        reach(&rig),
        json!(["lemon", "never", "run.refused.ended", null])
    );
}

/// The agent that LEMON runs has the hooks of the person: they write its process into the call file.
#[test]
fn after_lemons_agent_the_call_names_the_process_that_still_has_it() {
    let rig = Rig::new();
    let (file, session) = called(&rig, "claude-code");
    goes_on(&rig, session);
    let of_lemon = CallFile {
        process: Some(gone()),
        ..file
    };
    callfile::write(&rig.root, &of_lemon).unwrap();
    callfile::set_live(&rig.root, gone(), "claude-code", "c-1").unwrap();
    rig.event(&of_lemon, "start", json!({ "reason": "resume" }))
        .unwrap();
    rig.looks();
    assert_eq!(ended(&rig), json!(["working", null]), "LEMON's agent works");
    process(&rig, session, "ended", None);
    rig.looks();
    assert_eq!(ended(&rig), json!(["idle", null]), "the terminal is open");
    let named = callfile::read(&rig.root, "claude-code", "c-1").unwrap();
    assert_eq!(named.process, Some(running()));
    assert_eq!(control(&rig), 0);
    assert_eq!(reach(&rig), json!(["none", "takes", null, null]));
    let seq = rig.ok("app.state", json!({}))["seq"].clone();
    rig.looks();
    assert_eq!(rig.ok("app.state", json!({}))["seq"], seq, "it rests");
    // The terminal is closed.
    callfile::clear_live(&rig.root, running());
    rig.event(&file_of(&rig), "end", json!({ "reason": "logout" }))
        .unwrap();
    assert_eq!(ended(&rig), json!(["ended", "closed"]));
}

fn file_of(rig: &Rig) -> CallFile {
    callfile::read(&rig.root, "claude-code", "c-1").unwrap()
}

#[test]
fn without_a_terminal_the_conversation_ends_with_lemons_agent() {
    for (state, how) in [
        ("ended", "closed"),
        ("failed", "gone"),
        ("interrupted", "gone"),
    ] {
        let mut rig = Rig::new();
        let (file, session) = called(&rig, "claude-code");
        goes_on(&rig, session);
        // Its own program ends while LEMON's agent works: the conversation goes on.
        rig.later(1_000);
        callfile::clear_live(&rig.root, running());
        rig.event(&file, "end", json!({ "reason": "logout" }))
            .unwrap();
        // Not even for a moment, in which the questions of the agent would close.
        let open = "SELECT count(*) FROM called WHERE ended IS NULL";
        assert_eq!(rig.number(open), 1, "{state}");
        rig.looks();
        assert_eq!(ended(&rig), json!(["working", null]), "{state}");
        process(&rig, session, state, None);
        let at = rig.now.get();
        // Another host finds the same.
        rig.restart();
        rig.looks();
        let call = rig.listed("c-1");
        assert_eq!(call["ended"], json!({ "at": at, "how": how }), "{state}");
        assert_eq!(control(&rig), 0, "{state}");
        // LEMON goes on with it again.
        goes_on(&rig, session);
        rig.look();
        assert_eq!(ended(&rig), json!(["working", null]), "{state}");
        assert_eq!(rig.number(open), 1, "{state}");
    }
}

#[test]
fn a_call_from_another_terminal_takes_the_conversation_back() {
    let rig = Rig::new();
    let (file, session) = called(&rig, "claude-code");
    callfile::clear_live(&rig.root, running());
    goes_on(&rig, session);
    process(&rig, session, "ended", None);
    rig.look();
    assert_eq!(ended(&rig), json!(["ended", "closed"]));
    rig.later(1_000);
    callfile::set_live(&rig.root, running(), "claude-code", "c-1").unwrap();
    rig.call(&CallFile {
        called: rig.now.get(),
        times: 2,
        ..file.clone()
    });
    assert_eq!(control(&rig), 0);
    assert_eq!(rig.listed("c-1")["ended"], Value::Null);
    // Its hooks and its transcript count again.
    rig.later(1_000);
    rig.hook(&file, "UserPromptSubmit", json!({ "prompt": "Add a cart" }));
    assert_eq!(ended(&rig), json!(["working", null]));
}

#[test]
fn a_called_conversation_that_lemon_runs_counts_and_is_not_forgotten() {
    let rig = Rig::new();
    let (_, session) = called(&rig, "claude-code");
    let running = |rig: &Rig| rig.ok("app.state", json!({}))["running"].clone();
    assert_eq!(running(&rig), 0);
    goes_on(&rig, session);
    assert_eq!(running(&rig), 1);
    for state in ["running", "paused"] {
        process(&rig, session, state, None);
        let one = json!({ "call": "claude-code/c-1", "change": rig.change() });
        let refused = rig.refused("call.forget", one);
        assert_eq!(
            refused.coded.unwrap().code,
            "call.refused.goesOn",
            "{state}"
        );
        let project = rig.listed("c-1")["project"].clone();
        let all = json!({ "project": project, "change": rig.change() });
        let refused = rig.refused("call.forget", all);
        assert_eq!(refused.coded.unwrap().code, "call.refused.projectWorks");
    }
    process(&rig, session, "idle", None);
    assert_eq!(running(&rig), 0);
    let one = json!({ "call": "claude-code/c-1", "change": rig.change() });
    rig.ok("call.forget", one);
    assert!(rig.calls().is_empty());
}
