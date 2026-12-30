//! Work that was started in the app (docs/desktop.md section 12.10): it is a conversation like a called
//! one, it counts while it works, and it is not forgotten while it does. What really starts and stops
//! agents is tested with the real host in `tests/app/work.test.mjs`.
use crate::{
    events::{Room, briefs},
    support::Rig,
};
use lemonade_host::{
    api::ErrorKind,
    app::callfile::{self, CallFile},
    session::{DrivenSession, ProcessUpdate},
};
use serde_json::{Value, json};
use std::path::Path;

/// An agent that LEMON starts, as `session.start` stores it.
pub fn start(rig: &Rig, (agent, name): (&str, Option<&str>), cwd: &Path, run: Option<&str>) -> i64 {
    let at = rig.later(1_000);
    rig.journal
        .with(|j| {
            j.driven_create(&DrivenSession {
                cwd,
                actor: agent,
                agent_session: name,
                title: String::new(),
                model: None,
                process: json!({ "state": "starting", "cwd": cwd }),
                run: run.map(str::to_owned),
                at,
            })
        })
        .unwrap()
}

/// LEMON hands the agent a text.
fn hand(rig: &Rig, session: i64, text: &str, by: Option<&str>) -> i64 {
    let at = rig.later(1_000);
    rig.journal
        .with(|j| j.driven_prompt_by(session, text, text, "user", by, at))
        .unwrap()
        .1
}

/// The agent's process has another state.
pub fn process(rig: &Rig, session: i64, state: &str, thread: Option<&str>) {
    let over = matches!(state, "ended" | "failed" | "interrupted");
    let update = ProcessUpdate {
        at: rig.later(1_000),
        process: json!({ "state": state }),
        state: match state {
            _ if over => "ended",
            "idle" => "idle",
            _ => "running",
        },
        phase: None,
        agent_session: thread.map(str::to_owned),
        model: None,
        episode_end: None,
    };
    rig.journal
        .with(|j| j.driven_process(session, &update))
        .unwrap();
}

pub fn store_run(rig: &Rig, project: &str, state: &str) {
    let at = rig.later(1_000);
    rig.sql(|db| {
        db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
        db.execute(
            "INSERT OR REPLACE INTO coderuns(id, number, workspace, title, task, task_sha256, base,
               state, stage, hold, interrupted, merge, created_at, updated_at, last_event, seq)
             VALUES ('r-1', 1, ?1, 'Dates as CSV', 't', 'x', '{}', ?2, 'work', 0, 0, '{}', ?3, ?3, 1,
               (SELECT value FROM meta WHERE key='seq'))",
            rusqlite::params![project, state, at],
        )
    });
}

fn running(rig: &Rig) -> Value {
    rig.ok("app.state", json!({}))["running"].clone()
}

#[test]
fn an_agent_started_in_the_app_is_a_call_from_its_first_moment() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    assert_eq!(running(&rig), 0);
    let session = start(&rig, ("claude-code", Some("own-1")), &main, None);
    let state = rig.ok("app.state", json!({}));
    assert_eq!(
        state["projects"][0]["name"], "shop",
        "the project is listed"
    );
    assert_eq!(state["running"], 1);
    let call = &state["calls"][0];
    for (member, value) in [
        ("id", json!("claude-code/own-1")),
        ("origin", json!("app")),
        ("run", Value::Null),
        ("project", state["projects"][0]["id"].clone()),
        ("session", json!(session)),
        ("state", json!("working")),
        ("title", json!("Claude Code")),
        ("called", json!(rig.now.get())),
        ("ended", Value::Null),
        ("reading", Value::Null),
        ("resume", json!("claude --resume own-1")),
    ] {
        assert_eq!(call[member], value, "{member}");
    }
    let prompt = hand(&rig, session, "Export the dates\nas CSV", None);
    assert_eq!(rig.listed("own-1")["title"], "Export the dates");
    let project = json!({ "project": call["project"] });
    let events = rig.ok("app.events", project.clone())["events"].clone();
    let events = events.as_array().unwrap();
    assert_eq!(briefs(events), ["prompt: Export the dates"]);
    assert_eq!(events[0]["id"], prompt);
    assert_eq!(events[0]["call"], "claude-code/own-1");

    let after = rig.ok("app.state", json!({}))["seq"].clone();
    process(&rig, session, "idle", None);
    let idle = rig.ok("app.state", json!({ "after": after }));
    assert_eq!(idle["calls"][0]["state"], "idle");
    assert_eq!(idle["running"], 0, "its turn is over");
    assert!(
        rig.ok("app.state", json!({ "after": idle["seq"] }))
            .get("running")
            .is_none(),
        "it did not change"
    );
    process(&rig, session, "failed", None);
    assert_eq!(rig.listed("own-1")["state"], "ended");
    assert_eq!(
        rig.listed("own-1")["ended"],
        json!({ "at": rig.now.get(), "how": "gone" })
    );
}

#[test]
fn a_request_of_work_of_the_app_names_its_call_and_the_call_waits() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let session = start(&rig, ("claude-code", Some("own-1")), &main, None);
    process(&rig, session, "waiting", None);
    rig.approval("a-1", &rig.file("claude-code", "own-1", &main));
    let state = rig.ok("app.state", json!({}));
    assert_eq!(state["requests"][0]["call"], "claude-code/own-1");
    assert_eq!(state["requests"][0]["where"], "window");
    assert_eq!(state["calls"][0]["state"], "waiting");
    assert_eq!(state["projects"][0]["waiting"], 1);
    assert_eq!(state["running"], 1, "one that waits for the person counts");
}

#[test]
fn a_codex_conversation_has_the_name_of_its_session_until_codex_names_it() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let session = start(&rig, ("codex", None), &main, None);
    hand(&rig, session, "Go", None);
    let unnamed = format!("codex/session-{session}");
    let call = rig.calls()[0].clone();
    assert_eq!(
        (&call["id"], &call["resume"]),
        (&json!(unnamed), &Value::Null)
    );
    let events = json!({ "project": call["project"] });
    let first = rig.ok("app.events", events.clone());
    assert_eq!(first["events"][0]["call"], unnamed.as_str());
    process(&rig, session, "running", Some("thread-1"));
    assert_eq!(rig.calls()[0]["id"], "codex/thread-1");
    // The events say so too, for a page that asks what changed.
    let after = json!({ "project": call["project"], "after": first["seq"] });
    assert_eq!(
        rig.ok("app.events", after)["events"][0]["call"],
        "codex/thread-1"
    );
}

/// LEMON gives an agent it starts hooks of its own, which tell what a file held before an edit. They
/// are taken without a call; the hooks of a conversation nobody called are not (section 0).
#[test]
fn the_hooks_of_work_of_the_app_are_taken() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let follows = |agent: &str, name: &str| rig.app.follows(&rig.root, agent, name);
    assert!(!follows("claude-code", "own-1"));
    let session = start(&rig, ("claude-code", Some("own-1")), &main, None);
    assert!(follows("claude-code", "own-1"));
    assert!(!follows("codex", "own-1"));
    assert!(!follows("claude-code", "own-2"));
    process(&rig, session, "ended", None);
    rig.ok(
        "call.forget",
        json!({ "call": "claude-code/own-1", "change": "forget" }),
    );
    assert!(!follows("claude-code", "own-1"));
}

#[test]
fn one_that_calls_lemon_itself_is_one_call() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    start(&rig, ("claude-code", Some("own-1")), &main, None);
    rig.call(&CallFile {
        config: None,
        ..rig.file("claude-code", "own-1", &main)
    });
    let calls = rig.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(
        (&calls[0]["id"], &calls[0]["origin"]),
        (&json!("claude-code/own-1"), &json!("app"))
    );
}

#[test]
fn the_agents_of_a_run_follow_its_first_instruction() {
    let room = Room::new();
    let rig = &room.rig;
    // The files get the time of the computer. A slow one may not reach the turns of the played clock:
    // a file made in its turn is a new one.
    rig.later(600_000);
    store_run(rig, &room.project, "running");
    let copies = ["a", "b"].map(|name| rig.worktree(&room.main, name));
    let one = start(rig, ("claude-code", Some("one")), &copies[0], Some("r-1"));
    let two = start(rig, ("codex", Some("two")), &copies[1], Some("r-1"));
    // The second agent gets the task first.
    let first = hand(rig, two, "Export the dates", None);
    hand(rig, one, "Export the dates", None);
    hand(
        rig,
        one,
        "LEMON asked again: the check failed",
        Some("lemon"),
    );
    let said = hand(rig, one, "Use tabs, please", None);
    for name in ["one", "two"] {
        let call = rig.listed(name);
        assert_eq!(
            (
                &call["origin"],
                &call["run"],
                &call["title"],
                &call["resume"]
            ),
            (
                &json!("app"),
                &json!("r-1"),
                &json!("Dates as CSV"),
                &Value::Null
            )
        );
    }
    room.writes(
        &rig.file("claude-code", "one", &copies[0]),
        "a.ts",
        Some("1\n"),
    );
    room.writes(&rig.file("codex", "two", &copies[1]), "b.ts", Some("1\n"));
    let mut events = room.events();
    events.retain(|event| event["call"] != "claude-code/c-1");
    assert_eq!(
        briefs(&events),
        [
            "prompt: Export the dates",
            "prompt: Use tabs, please",
            "edit ok: a.ts [a.ts]",
            "edit ok: b.ts [b.ts]",
        ]
    );
    assert!(
        events.iter().all(|event| event["prompt"] == first),
        "{events:?}"
    );
    assert_eq!(events[1]["id"], said);
}

#[test]
fn what_works_is_not_forgotten() {
    let room = Room::new();
    let rig = &room.rig;
    let session = start(rig, ("claude-code", Some("own-1")), &room.main, None);
    hand(rig, session, "Go", None);
    let forget = |of: Value| {
        let mut params = of;
        params["change"] = json!(rig.change());
        rig.rpc("call.forget", params)
    };
    let one = json!({ "call": "claude-code/own-1" });
    let refused = forget(one.clone()).unwrap_err();
    assert_eq!(refused.kind, ErrorKind::Conflict);
    assert_eq!(refused.coded.unwrap().code, "call.refused.works");
    let refused = forget(json!({ "project": room.project })).unwrap_err();
    assert_eq!(refused.coded.unwrap().code, "call.refused.projectWorks");
    assert_eq!(rig.calls().len(), 2, "nothing was forgotten");
    process(rig, session, "ended", None);
    forget(one.clone()).unwrap();
    assert_eq!(rig.calls().len(), 1);
    assert!(
        room.events()
            .iter()
            .all(|event| event["call"] != "claude-code/own-1")
    );
    rig.look();
    assert_eq!(rig.calls().len(), 1, "it stays forgotten");
    assert_eq!(forget(one).unwrap_err().kind, ErrorKind::NotFound);
    // An agent of a Run is part of what the Run still does.
    store_run(rig, &room.project, "blocked");
    let agent = start(rig, ("codex", Some("two")), &room.main, Some("r-1"));
    process(rig, agent, "ended", None);
    let of_run = json!({ "call": "codex/two" });
    assert_eq!(
        forget(of_run.clone()).unwrap_err().kind,
        ErrorKind::Conflict
    );
    store_run(rig, &room.project, "rejected");
    forget(of_run).unwrap();
    forget(json!({ "project": room.project })).unwrap();
    assert_eq!(rig.projects(), [Value::Null; 0]);
    rig.look();
    assert_eq!(
        rig.projects(),
        [Value::Null; 0],
        "what it had lists it no more"
    );
}

/// Somebody opens it again with `claude --resume`, where no variable of the host tells its hooks that it
/// was work of the app.
#[test]
fn work_that_was_removed_does_not_join_by_itself() {
    let room = Room::new();
    let rig = &room.rig;
    let session = start(rig, ("claude-code", Some("own-1")), &room.main, None);
    process(rig, session, "ended", None);
    let left = || callfile::joins(&rig.root).unwrap().projects[0].left.clone();
    assert_eq!(left(), [""; 0]);
    let params = json!({ "call": "claude-code/own-1", "change": rig.change() });
    rig.ok("call.forget", params);
    assert_eq!(left(), ["claude-code/own-1"]);
}

#[test]
fn what_works_counts_once_over_all_projects() {
    let room = Room::new();
    let rig = &room.rig;
    assert_eq!(
        running(rig),
        0,
        "an agent in a terminal is no work of the app"
    );
    let session = start(
        rig,
        ("claude-code", Some("own-1")),
        &rig.repo("other"),
        None,
    );
    for (state, count) in [
        ("starting", 1),
        ("running", 1),
        ("waiting", 1),
        ("pausing", 1),
        ("paused", 0),
        ("idle", 0),
        ("stopping", 1),
        ("ended", 0),
        ("failed", 0),
        ("interrupted", 0),
    ] {
        process(rig, session, state, None);
        assert_eq!(running(rig), count, "a session that is {state}");
    }
    let agent = start(rig, ("codex", Some("two")), &room.main, Some("r-1"));
    process(rig, agent, "running", None);
    for (state, count) in [
        ("running", 1),
        ("pausing", 1),
        ("paused", 0),
        ("blocked", 0),
        ("applying", 1),
        ("cancelling", 1),
        ("verified", 0),
        ("interrupted", 0),
        ("approved", 0),
        ("rejected", 0),
        ("cancelled", 0),
        ("superseded", 0),
    ] {
        store_run(rig, &room.project, state);
        assert_eq!(running(rig), count, "a Run that is {state}");
    }
}

#[test]
fn stopping_answers_once_how_many_there_were() {
    let room = Room::new();
    let rig = &room.rig;
    let session = start(rig, ("claude-code", Some("own-1")), &room.main, None);
    let stop = json!({ "change": "stop-1" });
    assert_eq!(rig.ok("app.stop", stop.clone()), json!({ "stopped": 1 }));
    process(rig, session, "ended", None);
    assert_eq!(
        rig.ok("app.stop", stop),
        json!({ "stopped": 1 }),
        "the stored answer"
    );
    let another = json!({ "change": "stop-2" });
    assert_eq!(rig.ok("app.stop", another), json!({ "stopped": 0 }));
    assert_eq!(
        rig.refused("app.stop", json!({ "change": "no spaces" }))
            .kind,
        ErrorKind::Invalid
    );
}
