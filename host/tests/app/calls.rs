//! `call.open` and the folder of the call files (sections 5.2, 5.3 and 6.1).
use crate::support::{Rig, gone, running, text};
use lemonade_host::{
    api::ErrorKind,
    app::{
        self,
        callfile::{self, CallFile},
    },
    journal::ingest_spool,
    mcp::spool_document,
};
use serde_json::{Value, json};
use std::fs;

#[test]
fn a_call_names_its_project_and_begins_a_session_the_way_of_the_engine() {
    let rig = Rig::new();
    let repo = rig.repo("shop");
    let answer = rig.call(&rig.file("claude-code", "c-1", &repo));
    assert_eq!(answer["window"], false);
    assert_eq!(answer["plan"], Value::Null);
    let project = &answer["project"];
    assert_eq!(project["name"], "shop");
    assert_eq!(project["root"], text(&repo));
    assert_eq!(project["git"], true);
    assert_eq!(project["branch"], "main");
    assert_eq!(project["above"], Value::Null);
    assert_eq!(project["waiting"], 0);
    let call = rig.listed("c-1");
    assert_eq!(call["id"], "claude-code/c-1");
    assert_eq!(call["project"], project["id"]);
    assert_eq!(call["state"], "working", "the person just typed the call");
    assert!(call["session"].is_i64());
    let start: String = rig.sql(|db| {
        db.query_row("SELECT detail FROM events WHERE kind='session'", [], |r| {
            r.get(0)
        })
    });
    assert_eq!(
        serde_json::from_str::<Value>(&start).unwrap()["phase"],
        "start"
    );
}

#[test]
fn every_agent_begins_with_the_document_of_its_own_hook() {
    let rig = Rig::new();
    let folder = rig.folder("plain");
    for agent in callfile::AGENTS {
        rig.call(&rig.file(agent, "same-id", &folder));
    }
    let calls = rig.calls();
    assert_eq!(calls.len(), 3);
    for call in calls {
        assert!(call["session"].is_i64(), "{call}");
        assert_eq!(call["state"], "working", "{call}");
    }
    assert_eq!(rig.number("SELECT count(*) FROM sessions"), 3);
    assert_eq!(rig.number("SELECT count(*) FROM workspaces"), 1);
}

#[test]
fn asking_twice_changes_nothing() {
    let rig = Rig::new();
    let file = rig.file("codex", "c-1", &rig.folder("work"));
    let first = rig.call(&file);
    let seq = rig.number("SELECT value FROM meta WHERE key='seq'");
    rig.later(50);
    assert_eq!(rig.ok("call.open", json!({ "call": file })), first);
    assert_eq!(rig.number("SELECT value FROM meta WHERE key='seq'"), seq);
    let again = CallFile {
        times: 2,
        ..file.clone()
    };
    rig.ok("call.open", json!({ "call": again }));
    assert_eq!(rig.number("SELECT times FROM called"), 2);
    assert_eq!(rig.number("SELECT count(*) FROM events"), 1);
}

#[test]
fn a_call_that_no_hook_writes_is_refused() {
    let rig = Rig::new();
    let good = serde_json::to_value(rig.file("codex", "c-1", &rig.folder("work"))).unwrap();
    for (name, value) in [
        ("v", json!(2)),
        ("agent", json!("gemini")),
        ("conversation", json!("../c-1")),
        ("conversation", json!("")),
        ("cwd", json!("work")),
        ("transcript", json!("t.jsonl")),
        ("config", json!("~/.codex")),
        ("process", json!({ "pid": 0, "start": 5 })),
        ("called", json!(0)),
        ("times", json!(0)),
        ("called", json!("now")),
    ] {
        let mut call = good.clone();
        call[name] = value;
        let refused = rig.refused("call.open", json!({ "call": call }));
        assert_eq!(refused.kind, ErrorKind::Invalid, "{call}");
    }
    assert!(rig.calls().is_empty());
}

#[test]
fn conversations_of_one_repository_share_a_project() {
    let rig = Rig::new();
    let repo = rig.repo("shop");
    let sub = rig.folder("shop/src/cart");
    let linked = rig.worktree(&repo, "linked");
    let top = rig.call(&rig.file("claude-code", "top", &repo))["project"].clone();
    for (conversation, cwd) in [("sub", &sub), ("linked", &linked)] {
        let project = rig.call(&rig.file("codex", conversation, cwd))["project"].clone();
        assert_eq!(project["id"], top["id"], "{conversation}");
        assert_eq!(
            project["branch"], "main",
            "the project is the main checkout"
        );
    }
    assert_eq!(rig.projects().len(), 1);
}

#[test]
fn a_conversation_keeps_the_project_of_its_first_call() {
    let rig = Rig::new();
    let (first, second) = (rig.repo("first"), rig.repo("second"));
    let file = rig.file("claude-code", "c-1", &first);
    let project = rig.call(&file)["project"]["id"].clone();
    rig.later(1_000);
    let moved = CallFile {
        cwd: text(&second),
        times: 2,
        called: rig.now.get(),
        ..file
    };
    assert_eq!(rig.call(&moved)["project"]["id"], project);

    // Its records stay when it is forgotten, and the call goes back to them.
    let forget = json!({ "call": "claude-code/c-1", "change": rig.change() });
    rig.ok("call.forget", forget);
    assert!(rig.calls().is_empty());
    assert_eq!(rig.call(&moved)["project"]["id"], project);

    // Without the records the folder decides.
    let empty = json!({ "project": project, "change": rig.change() });
    rig.ok("app.empty", empty);
    let anew = rig.call(&moved)["project"].clone();
    assert_eq!(anew["name"], "second");
    assert_ne!(anew["id"], project);
}

#[test]
fn a_call_that_was_written_while_no_host_ran_appears_after_the_start() {
    let mut rig = Rig::new();
    let repo = rig.repo("shop");
    let file = rig.file("claude-code", "early", &repo);
    callfile::write(&rig.root, &file).unwrap();
    rig.look();
    let call = rig.listed("early");
    assert_eq!(call["called"], file.called);
    assert_eq!(rig.projects()[0]["name"], "shop");

    // The next one comes while the host is away.
    rig.restart();
    callfile::write(&rig.root, &rig.file("codex", "late", &repo)).unwrap();
    rig.look();
    assert_eq!(rig.calls().len(), 2);
}

/// The MCP server leaves what it could not tell a host (docs/extension.md section 10.4).
#[test]
fn a_note_that_no_host_took_is_taken_in_by_the_next_one() {
    let mut rig = Rig::new();
    let repo = rig.repo("shop");
    let file = rig.file("codex", "c-1", &repo);
    rig.call(&file);
    let (root, now) = (rig.root.clone(), rig.now.get());
    let leaves = |conversation: &str, change: &str| {
        let link = json!({
            "ancestry": [], "cwd": repo, "client": { "name": "codex-mcp-client", "version": "1" },
            "conversation": { "agent": "codex", "id": conversation },
        });
        let link = serde_json::from_value(link).unwrap();
        let note = json!({ "key": "unit", "value": "days" });
        let call = ("note_assumption", &note, change);
        let doc = spool_document(call, &link, now, 4321);
        let spool = root.join("spool");
        fs::create_dir_all(&spool).unwrap();
        let name = format!("{now:016}-4321-{change}.json");
        fs::write(spool.join(name), doc.to_string()).unwrap();
    };
    leaves("c-1", "a1b2");
    leaves("c-other", "c3d4");
    rig.restart();
    let taken = ingest_spool(&rig.journal);
    assert_eq!((taken.events, taken.bad), (1, 0));
    assert_eq!(rig.number("SELECT count(*) FROM decisions"), 1);
    // The host that took it ended before the file was deleted.
    leaves("c-1", "a1b2");
    ingest_spool(&rig.journal);
    assert_eq!(rig.number("SELECT count(*) FROM decisions"), 1);
    let sessions = "SELECT count(*) FROM sessions";
    assert_eq!(rig.number(sessions), 1, "nothing of one that did not call");
    let left = fs::read_dir(rig.root.join("spool")).unwrap().count();
    assert_eq!(left, 0);
}

#[test]
fn a_file_that_is_no_call_stays_where_it_is_and_the_others_are_taken_in() {
    let rig = Rig::new();
    let folder = rig.folder("work");
    callfile::write(&rig.root, &rig.file("codex", "good", &folder)).unwrap();
    let place = rig.root.join("calls/codex");
    fs::write(place.join("broken.json"), "{").unwrap();
    let relative = CallFile {
        cwd: "work".to_owned(),
        ..rig.file("codex", "relative", &folder)
    };
    callfile::write(&rig.root, &relative).unwrap();
    rig.look();
    let names: Vec<_> = rig
        .calls()
        .iter()
        .map(|c| c["conversation"].clone())
        .collect();
    assert_eq!(names, ["good"]);
    assert!(place.join("broken.json").exists() && place.join("relative.json").exists());
}

/// The folder is gone by the time the host starts, or a store refuses one call: the others count.
#[test]
fn a_call_that_cannot_be_stored_does_not_hold_up_the_others() {
    let rig = Rig::new();
    let folder = rig.folder("work");
    let left = rig.folder("left");
    callfile::write(&rig.root, &rig.file("claude-code", "left", &left)).unwrap();
    fs::remove_dir(&left).unwrap();
    callfile::write(&rig.root, &rig.file("codex", "good", &folder)).unwrap();
    // The store refuses every session of this one.
    callfile::write(&rig.root, &rig.file("claude-code", "bad", &folder)).unwrap();
    rig.sql(|db| {
        db.execute_batch(
            "CREATE TRIGGER refuse BEFORE INSERT ON sessions WHEN NEW.agent_session='bad'
             BEGIN SELECT RAISE(ABORT, 'refused'); END",
        )
    });
    rig.look();
    let taken = |name: &str| rig.calls().iter().any(|call| call["conversation"] == name);
    assert!(taken("good") && taken("left") && !taken("bad"));
    // It is tried again.
    rig.sql(|db| db.execute_batch("DROP TRIGGER refuse"));
    rig.look();
    assert!(taken("bad"));
}

#[test]
fn a_look_takes_in_each_file_that_came_since_also_within_one_step_of_the_clock() {
    let rig = Rig::new();
    let folder = rig.folder("work");
    for n in 0..20 {
        callfile::write(&rig.root, &rig.file("codex", &format!("c-{n}"), &folder)).unwrap();
        rig.look();
        assert_eq!(rig.calls().len(), n + 1);
    }
}

#[test]
fn a_look_without_a_new_file_opens_no_store() {
    let rig = Rig::new();
    rig.looks();
    assert!(!rig.root.join("journal.sqlite").exists());
}

#[test]
fn what_is_known_of_a_conversation_begins_with_its_file() {
    let rig = Rig::new();
    let of = |id: &str| app::known(&rig.journal, "codex", id, rig.now.get()).unwrap();
    assert_eq!(of("c-1"), None);
    let file = rig.file("codex", "c-1", &rig.repo("shop"));
    callfile::write(&rig.root, &file).unwrap();
    let known = of("c-1").unwrap();
    assert_eq!((known.called, known.times), (file.called, 1));
    let again = CallFile {
        called: rig.later(10),
        times: 2,
        ..file
    };
    callfile::write(&rig.root, &again).unwrap();
    assert_eq!(of("c-1").unwrap().times, 2);
    assert_eq!(of("../c-1"), None);
}

#[test]
fn a_row_whose_file_went_while_no_host_ran_is_dropped() {
    let mut rig = Rig::new();
    let folder = rig.folder("work");
    rig.call(&rig.file("codex", "stays", &folder));
    rig.call(&rig.file("codex", "went", &folder));
    assert!(callfile::remove(&rig.root, "codex", "went"));
    rig.restart();
    rig.look();
    let names: Vec<_> = rig
        .calls()
        .iter()
        .map(|c| c["conversation"].clone())
        .collect();
    assert_eq!(names, ["stays"]);
}

#[test]
fn a_call_after_the_end_goes_on_and_an_older_file_does_not_wake_what_ended() {
    let mut rig = Rig::new();
    let file = CallFile {
        process: Some(running()),
        ..rig.file("claude-code", "c-1", &rig.repo("shop"))
    };
    rig.call(&file);
    rig.later(1_000);
    rig.event(&file, "end", json!({ "reason": "clear" }))
        .unwrap();
    rig.restart();
    rig.look();
    assert_eq!(rig.listed("c-1")["ended"]["how"], "cleared");

    let again = CallFile {
        called: rig.later(1_000),
        times: 2,
        ..file
    };
    callfile::write(&rig.root, &again).unwrap();
    rig.look();
    let call = rig.listed("c-1");
    assert_eq!(
        (&call["state"], &call["ended"]),
        (&json!("working"), &Value::Null)
    );
}

#[test]
fn an_agent_that_opened_a_conversation_again_while_no_host_ran_goes_on() {
    let mut rig = Rig::new();
    let file = CallFile {
        process: Some(gone()),
        ..rig.file("claude-code", "c-1", &rig.repo("shop"))
    };
    rig.call(&file);
    rig.looks();
    assert_eq!(rig.listed("c-1")["ended"]["how"], "gone");
    // `claude --resume` in another process: the hook writes it into the file.
    let opened = CallFile {
        process: Some(running()),
        ..file
    };
    callfile::write(&rig.root, &opened).unwrap();
    rig.restart();
    rig.looks();
    let call = rig.listed("c-1");
    assert_eq!(
        (&call["state"], &call["ended"]),
        (&json!("idle"), &Value::Null)
    );
}

#[test]
fn a_call_that_was_not_used_for_ninety_days_is_forgotten_with_its_file() {
    let mut rig = Rig::new();
    let folder = rig.folder("work");
    let (old, used) = (
        rig.file("codex", "old", &folder),
        rig.file("codex", "used", &folder),
    );
    rig.call(&old);
    rig.call(&used);
    let day = 24 * 3_600_000;
    rig.later(60 * day);
    rig.hook(&used, "UserPromptSubmit", json!({ "prompt": "Go on" }));
    rig.later(29 * day);
    rig.restart();
    rig.look();
    assert_eq!(rig.calls().len(), 2);
    rig.later(2 * day);
    rig.restart();
    rig.look();
    let names: Vec<_> = rig
        .calls()
        .iter()
        .map(|c| c["conversation"].clone())
        .collect();
    assert_eq!(names, ["used"]);
    assert!(!callfile::is_called(&rig.root, "codex", "old"));
    assert!(callfile::is_called(&rig.root, "codex", "used"));
}
