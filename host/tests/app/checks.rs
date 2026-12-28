//! The checks that the person runs (section 12.2), as the journal has them. How they run and end is
//! tried with the real host in `tests/app/checks.test.mjs`.
use crate::support::{Rig, running, text};
use lemonade_host::{api::ErrorKind, app::checks, plan};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant},
};

/// A project of a conversation that called, whose check is `script`: its folder and its ID.
fn project(rig: &Rig, script: &str) -> (PathBuf, String) {
    let folder = rig.repo("notes");
    let package = json!({ "scripts": { "test": format!("node -e \"{script}\"") } });
    fs::write(folder.join("package.json"), package.to_string()).unwrap();
    let call = rig.file("claude-code", "one", &folder);
    let project = rig.call(&call)["project"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (folder, project)
}

const LONG: &str = "setInterval(() => {}, 1000)";

fn run(rig: &Rig, project: &str) -> i64 {
    let params = json!({ "project": project, "change": rig.change() });
    rig.ok("check.run", params)["event"].as_i64().unwrap()
}

fn stop(rig: &Rig, event: i64) {
    let params = json!({ "event": event, "change": rig.change() });
    assert_eq!(rig.ok("check.stop", params), json!({}));
}

fn events(rig: &Rig, project: &str) -> Vec<Value> {
    let answer = rig.ok("app.events", json!({ "project": project }));
    answer["events"].as_array().unwrap().clone()
}

fn ended(rig: &Rig, project: &str, event: i64) -> Value {
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let found = events(rig, project).into_iter().find(|e| e["id"] == event);
        let found = found.unwrap_or_else(|| panic!("no event {event}"));
        if !found["until"].is_null() {
            return found;
        }
        assert!(Instant::now() < until, "{event} goes on");
        sleep(Duration::from_millis(20));
    }
}

fn detail(rig: &Rig, event: i64) -> Value {
    let read = "SELECT detail FROM events WHERE id=?1";
    let text: String = rig.sql(|db| db.query_row(read, [event], |row| row.get(0)));
    serde_json::from_str(&text).unwrap()
}

#[test]
fn a_check_is_kept_as_a_command_of_the_person() {
    let rig = Rig::new();
    let (_, project) = project(
        &rig,
        "console.log('x'.repeat(9000) + ' 3 passed'); process.exit(4)",
    );
    let event = run(&rig, &project);
    let told = ended(&rig, &project, event);
    assert_eq!([&told["kind"], &told["actor"]], ["check", "person"]);
    assert_eq!([&told["call"], &told["ok"]], [&json!(null), &json!(false)]);
    let kept = detail(&rig, event);
    assert_eq!(kept["command"], "npm test");
    assert_eq!(kept["exitCode"], 4);
    assert_eq!([&kept["failed"], &kept["check"]], [true, true]);
    assert_eq!(kept["process"], Value::Null, "only while it runs");
    let output = kept["output"].as_str().unwrap();
    assert!(
        output.chars().count() <= 4_000 && output.contains("3 passed"),
        "{output}"
    );
    // The session of the person counts it, that of the agent does not.
    let of = |actor: &str| {
        let read = "SELECT commands || ' ' || failures || ' ' || json_array_length(checks)
                    FROM sessions WHERE actor=?1";
        rig.sql(|db| db.query_row(read, [actor], |row| row.get::<_, String>(0)))
    };
    assert_eq!(of("person"), "1 1 1");
    assert_eq!(
        rig.number("SELECT COUNT(*) FROM command_ends WHERE at IS NULL"),
        0
    );
    let agents = "SELECT COUNT(*) FROM events e JOIN sessions s ON s.id=e.session
                  WHERE e.kind='command' AND s.actor<>'person'";
    assert_eq!(rig.number(agents), 0);
}

#[test]
fn an_emptied_project_gets_no_end_of_its_check() {
    let rig = Rig::new();
    let (_, project) = project(&rig, LONG);
    let event = run(&rig, &project);
    sleep(Duration::from_millis(300));
    let from = Instant::now();
    rig.ok(
        "app.empty",
        json!({ "project": project, "change": rig.change() }),
    );
    assert!(
        from.elapsed() < Duration::from_secs(3),
        "{:?}",
        from.elapsed()
    );
    // The thread of the check writes its end now, and finds nothing to write it to.
    sleep(Duration::from_millis(400));
    assert_eq!(rig.number("SELECT COUNT(*) FROM events"), 0);
    assert_eq!(rig.number("SELECT COUNT(*) FROM command_ends"), 0);
    assert_eq!(rig.number("SELECT COUNT(*) FROM sessions"), 0);
    let params = json!({ "event": event, "change": rig.change() });
    let error = rig.refused("check.stop", params);
    assert_eq!(error.kind, ErrorKind::NotFound);
}

#[test]
fn only_a_check_that_was_started_here_is_stopped() {
    let rig = Rig::new();
    let (folder, project) = project(&rig, LONG);
    let call = rig.file("claude-code", "one", &folder);
    rig.hook(&call, "SessionStart", json!({ "source": "startup" }));
    let ran = json!({ "tool_name": "Bash", "tool_input": { "command": "npm test" },
                      "tool_response": { "stdout": "ok" } });
    rig.hook(&call, "PostToolUse", ran);
    let agents = rig.number("SELECT MAX(id) FROM events WHERE kind='command'");
    stop(&rig, agents);
    // One that still runs.
    rig.sql(|db| {
        db.execute(
            "INSERT OR REPLACE INTO command_ends(event, at) VALUES (?1, NULL)",
            [agents],
        )
    });
    let params = json!({ "event": agents, "change": rig.change() });
    let error = rig.refused("check.stop", params);
    assert_eq!(error.kind, ErrorKind::Conflict);
    assert_eq!(error.coded.unwrap().code, "check.refused.notStarted");
    // It is no check of the person either, for the next one and for the next host.
    let own = run(&rig, &project);
    checks::recover(&rig.journal, rig.now.get());
    assert_eq!(
        rig.number("SELECT COUNT(*) FROM command_ends WHERE at IS NULL"),
        1
    );
    assert_eq!(detail(&rig, own)["stopped"], "host");
}

#[test]
fn a_process_with_the_id_of_the_check_is_left_alone() {
    let rig = Rig::new();
    let (_, project) = project(&rig, "0");
    let event = run(&rig, &project);
    ended(&rig, &project, event);
    let own = running();
    // As a killed host leaves it, long ago: by now this test has the ID of its check.
    rig.sql(|db| {
        db.execute("UPDATE command_ends SET at=NULL WHERE event=?1", [event])?;
        db.execute(
            "UPDATE events SET detail=json_set(detail, '$.process', json_array(?2, ?3)) WHERE id=?1",
            [event, own.pid, own.start - 60_000],
        )
    });
    checks::recover(&rig.journal, rig.now.get());
    let told = ended(&rig, &project, event);
    assert_eq!(told["text"]["code"], "event.check.closed");
    assert_eq!(told["ok"], false);
}

#[test]
fn a_check_needs_the_folder_of_its_project() {
    let rig = Rig::new();
    let (folder, project) = project(&rig, "0");
    let ask = |rig: &Rig, path: &str| {
        rig.rpc("check.command", json!({ "project": project, "path": path }))
    };
    for path in ["../notes/a.js", "/etc/hosts", ""] {
        assert_eq!(
            ask(&rig, path).unwrap_err().kind,
            ErrorKind::Invalid,
            "{path}"
        );
    }
    fs::remove_dir_all(Path::new(&text(&folder))).unwrap();
    let error = rig.refused(
        "check.run",
        json!({ "project": project, "change": rig.change() }),
    );
    assert_eq!(error.coded.unwrap().code, "check.refused.noFolder");
    assert_eq!(
        rig.number("SELECT COUNT(*) FROM events WHERE kind='command'"),
        0
    );
}

#[test]
fn a_passed_check_changes_nothing_of_the_plan() {
    let rig = Rig::new();
    let (_, project) = project(&rig, "");
    let steps = json!([{ "id": "read", "name": "Read dates", "size": 1, "state": "doing" }]);
    let sent = json!({ "agent": "claude-code", "conversation": "one", "change": rig.change(),
        "plan": { "title": "Dates", "features": [{ "name": "Dates", "steps": steps }] } });
    let set = plan::call_method(&rig.journal, "plan.set", &sent, rig.later(1)).unwrap();
    assert_eq!(set["steps"][0]["by"]["kind"], "claim");
    let event = run(&rig, &project);
    assert_eq!(ended(&rig, &project, event)["ok"], true);
    // It is still what the agent says of its work (section 8.1).
    let shown = json!({ "workspace": project });
    let shown = plan::call_method(&rig.journal, "plan.show", &shown, rig.now.get());
    assert_eq!(shown.unwrap(), set);
}
