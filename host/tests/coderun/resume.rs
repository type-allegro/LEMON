//! `coderun.resume` (docs/extension.md sections 7.1 and 14.6): the agents `coderun.pause` paused go
//! on in their sessions, also when the Run is resumed before they reached the pause, and one that
//! cannot says why.
use super::support::{Client, Rig, blocked, two_agents, wait_for, writes};
use serde_json::{Value, json};
use std::{fs, time::Duration};

/// A turn that writes a file and then works far longer than a Run of this test may take, so the
/// Run ends only when the agent hears `Continue.` after its pause (the stand-in's short turn).
fn works(path: &str) -> Value {
    json!([{"expect": "user"}, {"write": {"path": path, "text": "new\n"}},
           {"sleep": 600_000}, {"result": "Done."}])
}

fn session(run: &Value, index: usize) -> i64 {
    run["agents"][index]["session"].as_i64().unwrap()
}

/// The state of a session's process, as the window shows it.
fn process(client: &mut Client, session: i64) -> String {
    let shown = client.ok("session.show", json!({"session": session}));
    shown["session"]["process"]["state"]
        .as_str()
        .unwrap_or("")
        .to_owned()
}

/// Starts a Run of two agents and waits until agent a wrote its file.
fn start(rig: &mut Rig, command: &str) -> (Client, Value) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", command);
    let id = run["id"].as_str().unwrap().to_owned();
    let run = client.wait_run(&id, "both agents working", |r| {
        (0..2).all(|i| r["agents"][i]["session"].is_i64())
    });
    let file = std::path::Path::new(run["agents"][0]["worktree"].as_str().unwrap()).join("a.txt");
    wait_for(Duration::from_secs(30), "the first file", || {
        file.exists().then_some(())
    });
    (client, run)
}

#[test]
fn a_resumed_run_continues_the_agents_it_paused() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, works("a.txt"));
    rig.scenario("codex", None, works("b.txt"));
    let (mut client, run) = start(&mut rig, "start-resume");
    let id = run["id"].as_str().unwrap().to_owned();
    client.ok("coderun.pause", json!({"run": id, "command": "pause-1"}));
    client.wait_state(&id, "paused");
    for i in 0..2 {
        assert_eq!(process(&mut client, session(&run, i)), "paused");
    }
    let resumed = client.ok("coderun.resume", json!({"run": id, "command": "resume-1"}));
    assert_eq!(resumed["state"], "running");
    let verified = client.wait_state(&id, "verified");
    for i in 0..2 {
        assert_eq!(session(&verified, i), session(&run, i), "the same session");
        assert_eq!(verified["agents"][i]["attempt"], 1, "the same attempt");
    }
}

#[test]
fn a_run_resumed_before_its_agents_reached_the_pause_goes_on() {
    let mut rig = Rig::new();
    // Agent a is in a tool call, which a pause waits for (section 7.1).
    let gate = rig.base.join("gate");
    let wait = format!("while [ ! -e '{}' ]; do sleep 0.05; done", gate.display());
    let claude = json!([{"expect": "user"}, {"write": {"path": "a.txt", "text": "new\n"}},
                        {"run": wait}, {"sleep": 600_000}, {"result": "Done."}]);
    rig.scenario("claude", None, claude);
    rig.scenario("codex", None, writes(0, &[("b.txt", "new\n")]));
    let (mut client, run) = start(&mut rig, "start-early");
    let id = run["id"].as_str().unwrap().to_owned();
    let a = session(&run, 0);
    wait_for(Duration::from_secs(30), "the tool call", || {
        rig.log_lines()
            .iter()
            .any(|line| line.to_string().contains("sleep 0.05"))
            .then_some(())
    });
    client.ok("coderun.pause", json!({"run": id, "command": "pause-2"}));
    assert_eq!(process(&mut client, a), "pausing");
    client.ok("coderun.resume", json!({"run": id, "command": "resume-2"}));
    fs::write(&gate, "").unwrap();
    client.wait_state(&id, "verified");
}

#[test]
fn an_agent_that_cannot_go_on_fails_and_says_why() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, works("a.txt"));
    rig.scenario("codex", None, works("b.txt"));
    let (mut client, run) = start(&mut rig, "start-gone");
    let id = run["id"].as_str().unwrap().to_owned();
    client.ok("coderun.pause", json!({"run": id, "command": "pause-3"}));
    client.wait_state(&id, "paused");
    // The session of agent a ends while the Run is paused, and Claude Code is gone by then.
    let a = session(&run, 0);
    client.ok("session.stop", json!({"session": a, "change": "stop-a"}));
    wait_for(Duration::from_secs(30), "the session to end", || {
        (process(&mut client, a) == "ended").then_some(())
    });
    for entry in fs::read_dir(&rig.bin).unwrap() {
        let path = entry.unwrap().path();
        if path.file_stem().unwrap() == "claude" {
            fs::remove_file(path).unwrap();
        }
    }
    client.ok("coderun.resume", json!({"run": id, "command": "resume-3"}));
    let failed = client.wait_run(&id, "a failed agent", |r| blocked(r, "partialFailure"));
    let failure = &failed["agents"][0]["failure"];
    let said = failure.to_string();
    assert!(
        said.contains("Claude Code could not continue: "),
        "{failed:#}"
    );
    assert_eq!(failure["code"], "run.attempt.continueFailed", "{said}");
    // Why, by its own code: both languages say the whole sentence (section 6.13).
    let reason = &failure["args"]["reason"];
    assert_eq!(reason["code"], "session.refused.notInstalled", "{said}");
}
