//! A slow start holds nobody (docs/extension.md section 7.1): the commands of one session keep
//! their order, and other sessions start beside it. How soon the others answer is measured in
//! `at_once.rs`.
use super::support::*;
use serde_json::{Value, json};
use std::{thread, time::Duration};

const SECOND: Duration = Duration::from_secs(1);

#[test]
fn two_starts_at_once_both_work_and_a_repeated_change_starts_one_session() {
    let mut rig = Rig::new();
    for name in ["claude", "codex"] {
        rig.scenario(name, json!([{"expect": "user"}, {"result": "Done."}]));
    }
    rig.slow("codex", "app-server", 2);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let same = start_params(&workspace, "codex", "t-same");
    let asked = [
        aside(&rig, "session.start", same.clone()),
        aside(&rig, "session.start", same),
        aside(
            &rig,
            "session.start",
            start_params(&workspace, "codex", "t-second"),
        ),
        aside(
            &rig,
            "session.start",
            start_params(&workspace, "claude-code", "t-third"),
        ),
    ];
    let answers: Vec<Value> = asked
        .into_iter()
        .map(|a| a.join().unwrap().0.unwrap())
        .collect();
    assert_eq!(answers[0], answers[1], "one change, one answer");
    let list = client.ok("session.list", json!({"workspace": workspace}));
    assert_eq!(list["sessions"].as_array().unwrap().len(), 3, "{list}");
    for answer in &answers[1..] {
        client.wait_state(answer["session"].as_i64().unwrap(), "idle", 10 * SECOND);
    }
    assert_eq!(rig.agent_pids().len(), 3, "one process for each session");
}

/// Eight agents that still start count: the ninth start is refused at once.
#[test]
fn sessions_that_start_count_for_the_limit_of_running_sessions() {
    let mut rig = Rig::new();
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    rig.slow("codex", "app-server", 4);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let asked: Vec<_> = (0..8)
        .map(|n| {
            aside(
                &rig,
                "session.start",
                start_params(&workspace, "codex", &format!("l-{n}")),
            )
        })
        .collect();
    wait_for(10 * SECOND, "eight sessions that start", || {
        let list = client.ok("session.list", json!({"workspace": workspace}));
        (list["sessions"].as_array().unwrap().len() == 8).then_some(())
    });
    let error = client.error(
        "session.start",
        start_params(&workspace, "codex", "l-ninth"),
    );
    assert_eq!(code(&error), "session.refused.limit", "{error}");
    for start in asked {
        start.join().unwrap().0.unwrap();
    }
}

/// The commands of one session act in the order they came, also those that wait for its start.
#[test]
fn a_send_and_a_pause_that_wait_for_the_start_act_in_the_order_they_came() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([{"expect": "user"}, {"sleep": 30_000}, {"expect": "user"}, {"result": "Done."}]),
    );
    rig.slow("codex", "app-server", 3);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let start = aside(
        &rig,
        "session.start",
        start_params(&workspace, "codex", "o-start"),
    );
    let session = starting(&mut client, &workspace, "codex");
    let send = aside(
        &rig,
        "session.send",
        json!({"session": session, "text": "Mind the tests", "change": "o-send"}),
    );
    thread::sleep(Duration::from_millis(500));
    let pause = aside(
        &rig,
        "session.pause",
        json!({"session": session, "change": "o-pause"}),
    );
    start.join().unwrap().0.unwrap();
    assert_eq!(send.join().unwrap().0.unwrap()["delivered"], "steer");
    pause.join().unwrap().0.unwrap();
    client.wait_state(session, "paused", 10 * SECOND);
    let at = |method: &str| rig.position("in", |m| m["method"] == method).unwrap();
    assert!(at("turn/start") < at("turn/steer"), "the start came first");
    assert!(at("turn/steer") < at("turn/interrupt"), "then the message");
}
