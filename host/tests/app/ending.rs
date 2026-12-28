//! A conversation that ends, and one that is opened again (section 5.9).
use crate::support::{Rig, gone, running};
use lemonade_host::{
    api::ErrorKind,
    app::callfile::{self, CallFile},
    journal::ingest_spool,
    mcp::link::Proc,
};
use serde_json::{Value, json};
use std::fs;

fn call(rig: &Rig, conversation: &str, process: Option<Proc>) -> CallFile {
    let file = CallFile {
        process,
        ..rig.file("claude-code", conversation, &rig.repo("shop"))
    };
    rig.call(&file);
    file
}

fn pending(rig: &Rig) -> i64 {
    rig.number("SELECT count(*) FROM approvals WHERE state='pending'")
}

#[test]
fn the_end_says_how_and_closes_the_requests() {
    for (more, how) in [
        (json!({ "reason": "clear", "next": "c-2" }), "cleared"),
        (json!({ "reason": "resume", "next": "c-2" }), "switched"),
        (json!({ "next": "c-2" }), "cleared"),
        (json!({ "reason": "prompt_input_exit" }), "closed"),
        (json!({}), "closed"),
    ] {
        let rig = Rig::new();
        let file = call(&rig, "c-1", Some(running()));
        rig.hook(&file, "UserPromptSubmit", json!({ "prompt": "Add a cart" }));
        rig.approval("a-1", &file);
        assert_eq!(pending(&rig), 1);
        rig.later(1_000);
        let answer = rig.event(&file, "end", more.clone()).unwrap();
        assert_eq!(answer, json!({ "window": false, "plan": null }));
        let ended = rig.listed("c-1");
        assert_eq!(ended["state"], "ended", "{more}");
        assert_eq!(
            ended["ended"],
            json!({ "at": rig.now.get(), "how": how }),
            "{more}"
        );
        assert_eq!(pending(&rig), 0, "{more}");
        let running = "SELECT count(*) FROM episodes WHERE state='running'";
        assert_eq!(rig.number(running), 0, "the turn is over: {more}");
        let cut = "SELECT count(*) FROM episodes WHERE state='interrupted'";
        assert_eq!(rig.number(cut), 1, "the agent did not finish it: {more}");
        // Asked again it changes nothing, whatever it says.
        rig.later(1_000);
        rig.event(&file, "end", json!({ "reason": "logout" }))
            .unwrap();
        assert_eq!(rig.listed("c-1"), ended);
    }
}

#[test]
fn an_event_of_a_conversation_that_was_not_called_is_refused() {
    let rig = Rig::new();
    let file = rig.file("claude-code", "c-1", &rig.repo("shop"));
    for event in ["start", "end"] {
        let refused = rig.event(&file, event, json!({ "reason": "clear" }));
        assert_eq!(refused.unwrap_err().kind, ErrorKind::NotFound, "{event}");
    }
    assert_eq!(
        rig.number("SELECT count(*) FROM sessions"),
        0,
        "nothing is recorded"
    );
}

/// A host that stood still finds the file of a call and what the hooks after it left in the spool. The
/// conversation begins with its call, whichever of them the host looks at first.
#[test]
fn a_call_that_waits_is_heard_before_the_hooks_after_it() {
    for (name, more) in [
        ("SessionStart", json!({ "source": "startup" })),
        ("UserPromptSubmit", json!({ "prompt": "Go on" })),
    ] {
        let rig = Rig::new();
        let file = rig.file("codex", "c-1", &rig.repo("shop"));
        callfile::write(&rig.root, &file).unwrap();
        let mut payload = json!({ "session_id": "c-1", "hook_event_name": name, "cwd": file.cwd });
        for (key, value) in more.as_object().unwrap() {
            payload[key] = value.clone();
        }
        let doc = json!({
            "v": 1, "source": "codex", "phase": "post", "at": rig.later(400), "cwd": file.cwd,
            "payload": payload,
        });
        let spool = rig.root.join("spool");
        fs::create_dir_all(&spool).unwrap();
        fs::write(spool.join("1-hook.json"), doc.to_string()).unwrap();
        ingest_spool(&rig.journal);
        rig.look();
        let starts = "SELECT count(*) FROM events WHERE summary='Session started'";
        assert_eq!(rig.number(starts), 1, "{name}");
        let first = "SELECT at FROM events WHERE summary='Session started'";
        assert_eq!(rig.number(first), file.called, "{name}");
    }
}

/// The hook of a start that got no answer leaves it for the next host, which heard the call.
#[test]
fn a_start_that_no_host_answered_is_told_once() {
    for agent in ["claude-code", "codex"] {
        let mut rig = Rig::new();
        let file = CallFile {
            process: Some(running()),
            ..rig.file(agent, "c-1", &rig.repo("shop"))
        };
        rig.call(&file);
        let starts = "SELECT count(*) FROM events WHERE summary='Session started'";
        assert_eq!(rig.number(starts), 1);
        rig.restart();
        for source in ["startup", "clear", "compact"] {
            rig.hook(&file, "SessionStart", json!({ "source": source }));
            assert_eq!(rig.number(starts), 1, "{agent}, {source}");
        }
        rig.hook(&file, "SessionStart", json!({ "source": "resume" }));
        assert_eq!(rig.number(starts), 2, "{agent} was opened again");
        rig.hook(&file, "SessionEnd", json!({ "reason": "other" }));
        rig.look();
        rig.later(1_000);
        rig.hook(&file, "SessionStart", json!({ "source": "startup" }));
        assert_eq!(rig.number(starts), 3, "{agent} had ended");
    }
}

#[test]
fn a_conversation_that_is_opened_again_goes_on_in_the_process_of_its_file() {
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(gone()));
    rig.event(&file, "end", json!({ "reason": "prompt_input_exit" }))
        .unwrap();
    let opened = CallFile {
        process: Some(running()),
        ..file.clone()
    };
    callfile::write(&rig.root, &opened).unwrap();
    rig.later(1_000);
    let answer = rig
        .event(&file, "start", json!({ "reason": "resume" }))
        .unwrap();
    assert_eq!(answer, json!({ "window": false, "plan": null }));
    let on = rig.listed("c-1");
    assert_eq!(on["ended"], Value::Null);
    assert_eq!(on["state"], "idle", "it was opened, and no turn began");
    assert_eq!(rig.number("SELECT pid FROM called"), running().pid);
    rig.looks();
    assert_eq!(rig.listed("c-1")["ended"], Value::Null, "its process runs");
    rig.hook(&file, "UserPromptSubmit", json!({ "prompt": "Go on" }));
    assert_eq!(rig.listed("c-1")["state"], "working");
    let seq = rig.number("SELECT value FROM meta WHERE key='seq'");
    rig.event(&file, "start", json!({ "reason": "resume" }))
        .unwrap();
    assert_eq!(
        rig.number("SELECT value FROM meta WHERE key='seq'"),
        seq,
        "asked again"
    );
}

#[test]
fn a_shorter_context_changes_nothing() {
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    rig.event(&file, "end", json!({ "reason": "clear" }))
        .unwrap();
    let before = rig.listed("c-1");
    rig.event(&file, "start", json!({ "reason": "compact" }))
        .unwrap();
    assert_eq!(rig.listed("c-1"), before);
}

#[test]
fn a_process_that_is_gone_ends_its_conversation_and_no_other() {
    let rig = Rig::new();
    let killed = call(&rig, "killed", Some(gone()));
    call(&rig, "runs", Some(running()));
    call(&rig, "unknown", None);
    rig.approval("a-1", &killed);
    rig.look();
    assert_eq!(rig.listed("killed")["ended"], Value::Null, "not asked yet");
    rig.looks();
    assert_eq!(rig.listed("killed")["ended"]["how"], "gone");
    assert_eq!(pending(&rig), 0);
    for alive in ["runs", "unknown"] {
        assert_eq!(rig.listed(alive)["ended"], Value::Null, "{alive}");
    }
}

#[test]
fn the_word_of_the_agent_takes_the_place_of_a_process_that_was_gone() {
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(gone()));
    rig.looks();
    let gone = rig.listed("c-1")["ended"].clone();
    assert_eq!(gone["how"], "gone");
    rig.event(&file, "end", json!({ "reason": "prompt_input_exit" }))
        .unwrap();
    let told = rig.listed("c-1")["ended"].clone();
    assert_eq!(told, json!({ "at": gone["at"], "how": "closed" }));
}

/// A hook that finds no host leaves the end in the spool, and the engine takes it in.
#[test]
fn an_end_that_only_the_engine_heard_ends_the_conversation() {
    for (process, reason, how) in [
        (Some(running()), "clear", "cleared"),
        (Some(gone()), "prompt_input_exit", "closed"),
        (None, "resume", "switched"),
    ] {
        let mut rig = Rig::new();
        let file = call(&rig, "c-1", process);
        rig.later(1_000);
        rig.hook(&file, "SessionEnd", json!({ "reason": reason }));
        let at = rig.now.get();
        rig.restart();
        rig.looks();
        let ended = rig.listed("c-1")["ended"].clone();
        assert_eq!(ended, json!({ "at": at, "how": how }));
        // It says the same when the host found the process gone before it read the spool.
        let rig = Rig::new();
        let file = call(&rig, "c-1", process);
        rig.looks();
        rig.hook(&file, "SessionEnd", json!({ "reason": reason }));
        rig.looks();
        assert_eq!(rig.listed("c-1")["ended"]["how"], how);
    }
}

/// A host that stood still: the hook of the end left it in the spool, the agent was gone, and the look
/// at the processes came before the pass over the spool. An end that is older than the one the host
/// has told counts for nothing.
#[test]
fn an_end_in_the_spool_is_read_before_a_process_counts_as_gone() {
    let rig = Rig::new();
    let file = CallFile {
        process: Some(gone()),
        ..rig.file("codex", "c-1", &rig.repo("shop"))
    };
    rig.call(&file);
    let doc = json!({
        "v": 1, "source": "codex", "phase": "post", "at": rig.now.get(), "cwd": file.cwd,
        "payload": {
            "session_id": "c-1", "hook_event_name": "SessionEnd", "cwd": file.cwd, "reason": "other",
        },
    });
    let spool = rig.root.join("spool");
    fs::create_dir_all(&spool).unwrap();
    fs::write(spool.join("1-end.json"), doc.to_string()).unwrap();
    rig.looks();
    ingest_spool(&rig.journal);
    rig.looks();
    assert_eq!(rig.listed("c-1")["ended"]["how"], "closed");
}

#[test]
fn a_conversation_the_live_process_is_in_goes_on_although_an_end_was_left() {
    let mut rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    rig.later(1_000);
    // `/resume` to another conversation and back, while no host ran.
    rig.hook(&file, "SessionEnd", json!({ "reason": "resume" }));
    callfile::set_live(&rig.root, running(), "claude-code", "c-1").unwrap();
    rig.restart();
    rig.looks();
    let call = rig.listed("c-1");
    assert_eq!(
        (&call["state"], &call["ended"]),
        (&json!("idle"), &Value::Null)
    );
}

/// Something a conversation does.
type Deed = fn(&Rig, &CallFile);

/// What a conversation can do after an end began: the hook of each is heard, or its line is read.
const DEEDS: [(&str, Deed); 5] = [
    ("start", |rig, file| {
        rig.event(
            file,
            "start",
            json!({ "reason": "resume", "at": rig.now.get() }),
        )
        .unwrap();
    }),
    ("call", |rig, file| {
        let again = CallFile {
            called: rig.now.get(),
            times: file.times + 1,
            ..file.clone()
        };
        rig.call(&again);
    }),
    ("prompt", |rig, file| {
        rig.hook(file, "UserPromptSubmit", json!({ "prompt": "Go on" }));
    }),
    ("request", |rig, file| {
        rig.approval("a-1", file);
        rig.sql(|db| {
            db.execute(
                "INSERT INTO asks(id, session, agent, conversation, kind, body, key, place, at)
                 SELECT id, session, tool, ?1, 'tool', '{}', '', 'window', requested
                 FROM approvals",
                [&file.conversation],
            )
        });
    }),
    ("tool", |rig, file| {
        let command = json!({
            "tool_name": "Bash", "tool_use_id": "t-1", "tool_input": { "command": "make" },
            "tool_response": { "stdout": "", "stderr": "", "interrupted": false },
        });
        rig.hook(file, "PostToolUse", command);
    }),
];

/// Cursor starts the next hook before the last one is over: the end of a conversation is heard after
/// what came later.
#[test]
fn an_end_older_than_the_last_deed_counts_for_nothing_in_whichever_order_it_is_heard() {
    for (deed, does) in DEEDS {
        let rig = Rig::new();
        let file = call(&rig, "c-1", Some(running()));
        let began = rig.later(1_000);
        rig.later(3_000);
        does(&rig, &file);
        let late = json!({ "reason": "completed", "at": began });
        let answer = rig.event(&file, "end", late).unwrap();
        assert_eq!(answer, json!({ "window": false, "plan": null }), "{deed}");
        rig.looks();
        assert_eq!(rig.listed("c-1")["ended"], Value::Null, "{deed} came later");
        // One that began after it counts.
        let at = rig.later(1_000);
        rig.later(400);
        rig.event(&file, "end", json!({ "reason": "completed", "at": at }))
            .unwrap();
        let ended = json!({ "at": at, "how": "closed" });
        assert_eq!(rig.listed("c-1")["ended"], ended, "{deed} came first");
    }
}

/// The lines that the agent writes while the hook of the end starts are no sign that it goes on.
#[test]
fn the_last_lines_of_a_conversation_do_not_keep_it_open() {
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    let began = rig.later(1_000);
    rig.later(900);
    let (_, tool) = DEEDS[4];
    tool(&rig, &file);
    rig.event(&file, "end", json!({ "reason": "completed", "at": began }))
        .unwrap();
    assert_eq!(rig.listed("c-1")["ended"]["at"], began);
}

#[test]
fn a_start_that_is_heard_after_its_end_opens_nothing_again() {
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    let start = rig.later(1_000);
    let end = rig.later(200);
    rig.later(300);
    rig.event(&file, "end", json!({ "reason": "completed", "at": end }))
        .unwrap();
    rig.event(&file, "start", json!({ "at": start })).unwrap();
    let ended = json!({ "at": end, "how": "closed" });
    assert_eq!(rig.listed("c-1")["ended"], ended);
    rig.looks();
    assert_eq!(rig.listed("c-1")["ended"], ended);
    // One that began after the end opens it.
    let start = rig.later(200);
    rig.later(300);
    rig.event(&file, "start", json!({ "at": start })).unwrap();
    assert_eq!(rig.listed("c-1")["ended"], Value::Null);
}

/// No host ran at the end, and its document is read after the next start was told.
#[test]
fn an_older_end_in_the_spool_ends_nothing() {
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    let end = rig.later(1_000);
    let start = rig.later(3_000);
    rig.event(&file, "start", json!({ "at": start })).unwrap();
    let now = rig.now.replace(end);
    rig.hook(&file, "SessionEnd", json!({ "reason": "completed" }));
    rig.now.set(now);
    rig.looks();
    let on = rig.listed("c-1");
    assert_eq!((&on["ended"], &on["state"]), (&Value::Null, &json!("idle")));
}

/// The clock was set back by an hour, and what the store holds has times ahead of it.
#[test]
fn a_time_ahead_of_the_clock_keeps_no_end_from_counting() {
    const HOUR: i64 = 3_600_000;
    for (deed, does) in DEEDS {
        let rig = Rig::new();
        let file = call(&rig, "c-1", Some(running()));
        rig.later(HOUR);
        does(&rig, &file);
        rig.later(-HOUR);
        rig.event(
            &file,
            "end",
            json!({ "reason": "completed", "at": rig.now.get() }),
        )
        .unwrap();
        let ended = json!({ "at": rig.now.get(), "how": "closed" });
        assert_eq!(rig.listed("c-1")["ended"], ended, "{deed}");
    }
    // The end itself has such a time: told by its hook, and left in the spool.
    let rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    let ahead = rig.now.get() + HOUR;
    rig.event(&file, "end", json!({ "reason": "completed", "at": ahead }))
        .unwrap();
    let ended = json!({ "at": rig.now.get(), "how": "closed" });
    assert_eq!(rig.listed("c-1")["ended"], ended);
    for is_open in [false, true] {
        let mut rig = Rig::new();
        let file = call(&rig, "c-1", Some(running()));
        rig.later(HOUR);
        rig.hook(&file, "SessionEnd", json!({ "reason": "resume" }));
        rig.later(-HOUR);
        if is_open {
            callfile::set_live(&rig.root, running(), "claude-code", "c-1").unwrap();
        }
        rig.restart();
        let met = rig.now.get();
        rig.looks();
        let call = rig.listed("c-1");
        if is_open {
            assert_eq!(call["ended"], Value::Null, "its process is in it");
            assert_eq!(call["state"], "idle", "the engine knows it too");
        } else {
            let at = call["ended"]["at"].as_i64().unwrap();
            assert!((met..=rig.now.get()).contains(&at), "{call}");
        }
    }
}

/// The hook of an older LEMON sends no time, and a store of it has no column for one.
#[test]
fn a_hook_and_a_store_without_the_time_work_as_before() {
    let mut rig = Rig::new();
    let file = call(&rig, "c-1", Some(running()));
    rig.sql(|db| db.execute_batch("ALTER TABLE called DROP COLUMN begun"));
    rig.restart();
    rig.later(1_000);
    rig.event(&file, "start", json!({ "reason": "resume" }))
        .unwrap();
    let begun = "SELECT begun FROM called";
    assert_eq!(rig.number(begun), rig.now.get());
    rig.later(1_000);
    rig.event(&file, "end", json!({ "reason": "completed" }))
        .unwrap();
    let ended = json!({ "at": rig.now.get(), "how": "closed" });
    assert_eq!(rig.listed("c-1")["ended"], ended);
}
