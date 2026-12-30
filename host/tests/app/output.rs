//! `app.output` (docs/inside.md section 10) where the event says it all: checks of the person and of LEMON,
//! tools that are no command, and a command whose record was not read yet. The records of the agents are
//! tried with the real host in `tests/app/output.test.mjs`.
use crate::{events::Room, support::text};
use lemonade_host::{
    api::{ApiError, ErrorKind},
    session::Fact,
};
use serde_json::{Value, json};
use std::{
    fs,
    thread::sleep,
    time::{Duration, Instant},
};

fn output(room: &Room, event: &Value) -> Value {
    let params = json!({ "project": room.project, "event": event["id"] });
    room.rig.ok("app.output", params)
}

fn refused(room: &Room, event: &Value) -> ApiError {
    let params = json!({ "project": room.project, "event": event["id"] });
    room.rig.refused("app.output", params)
}

fn code(error: &ApiError) -> String {
    let coded = serde_json::to_value(error.coded.as_ref().unwrap()).unwrap();
    coded["code"].as_str().unwrap().to_owned()
}

#[test]
fn a_check_of_the_person_is_told_from_its_end() {
    let room = Room::new();
    let script = "console.log('3 passed'); process.exit(4)";
    let package = json!({ "scripts": { "test": format!("node -e \"{script}\"") } });
    fs::write(room.main.join("package.json"), package.to_string()).unwrap();
    let params = json!({ "project": room.project, "change": room.rig.change() });
    room.rig.ok("check.run", params);
    let until = Instant::now() + Duration::from_secs(20);
    while room.last("check")["until"].is_null() {
        assert!(Instant::now() < until, "the check goes on");
        sleep(Duration::from_millis(20));
    }
    let told = output(&room, &room.last("check"));
    assert_eq!(told["command"], "npm test");
    assert_eq!([&told["exit"], &told["before"]], [4, 0]);
    assert!(
        told["text"].as_str().unwrap().contains("3 passed"),
        "{told}"
    );
    assert!(told["took"].is_i64(), "{told}");
}

#[test]
fn a_check_of_lemon_and_a_tool_have_no_output() {
    let room = Room::new();
    room.prompts(&room.file, "Look at the lists");
    room.runs(&room.file, "toolu_1", "npm test");
    let check = room.last("check");
    // As the checks of work in a copy are kept (`app/events/runs.rs`).
    let own = "UPDATE app_events SET source='run:r-1' WHERE id=?1";
    room.rig
        .sql(|db| db.execute(own, [check["id"].as_i64().unwrap()]));
    let error = refused(&room, &check);
    assert_eq!(
        (error.kind, code(&error).as_str()),
        (ErrorKind::NotFound, "output.refused.noRecord")
    );

    let tool = Fact::Tool {
        call: "toolu_2".to_owned(),
        name: "mcp__lists__sort".to_owned(),
        input: json!({}),
        subagent: None,
    };
    room.did(&room.file, &[tool]);
    let error = refused(&room, &room.last("run"));
    assert_eq!(
        (error.kind, code(&error).as_str()),
        (ErrorKind::Invalid, "output.refused.noCommand")
    );
}

/// Codex writes a command into its rollout when it is over, and a hook tells its start.
#[test]
fn a_command_that_runs_and_is_not_in_the_record_yet_is_no_refusal() {
    let room = Room::new();
    let record = room.rig.base.join("rollout-c-2.jsonl");
    fs::write(&record, "{}\n").unwrap();
    let mut file = room.rig.file("codex", "c-2", &room.main);
    file.transcript = Some(text(&record));
    room.rig.call(&file);
    room.prompts(&file, "Look at the lists");
    room.runs(&file, "exec-1", "ls lists");
    let waits = output(&room, &room.last("run"));
    let nothing =
        json!({ "command": "ls lists", "text": null, "before": 0, "exit": null, "took": null });
    assert_eq!(waits, nothing);
    room.ran(&file, "exec-1", 0, "one");
    let error = refused(&room, &room.last("run"));
    assert_eq!(
        (error.kind, code(&error).as_str()),
        (ErrorKind::NotFound, "output.refused.missing")
    );
}
