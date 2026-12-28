//! A revert of what an attached Codex session changed while its turn runs (docs/extension.md
//! sections 7.1, 11.6 and 13.5): the apply asks the daemon to interrupt the turn, waits for its
//! end, and only then writes.
use super::{
    super::support::*,
    codex_daemon::{Daemon, SECOND, THREAD, attach, state_of, wait_state_of},
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf, thread, time::Duration};

/// An attached session whose turn made `made.txt` and goes on, and the preview of undoing it.
struct Turn {
    rig: Rig,
    client: Client,
    daemon: Daemon,
    session: i64,
    file: PathBuf,
    apply: Value,
}

fn turn(running_command: bool) -> Turn {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    let file = rig.repo.join("made.txt");
    daemon.turn_started("turn-r");
    fs::write(&file, "one\n").unwrap();
    daemon.push(
        &json!({"method": "item/completed", "params": {"threadId": THREAD,
        "turnId": "turn-r", "item": {"type": "fileChange", "id": "item-r", "status": "completed",
        "changes": [{"path": file, "kind": {"type": "add"}, "diff": "one\n"}]}}}),
    );
    if running_command {
        daemon.command_started("turn-r", "item-c", "cargo build");
    }
    wait_state_of(&mut client, session, "running");
    let edit = wait_for(10 * SECOND, "what the turn did", || {
        let events = client.events(&workspace);
        let of = |kind: &str| events.iter().find(|e| e["kind"] == kind).cloned();
        of("edit").filter(|_| !running_command || of("command").is_some())
    });
    let target = json!({"kind": "edit", "event": edit["id"]});
    let preview = client.ok(
        "revert.preview",
        json!({"workspace": workspace, "target": target}),
    );
    assert_eq!(preview["ok"], true, "{preview}");
    assert_eq!(preview["pause"]["session"], session, "{preview}");
    let apply = json!({"workspace": workspace, "preview": preview["id"],
        "digest": preview["digest"], "retire": [], "change": "rv-attached"});
    Turn {
        rig,
        client,
        daemon,
        session,
        file,
        apply,
    }
}

#[test]
fn a_revert_waits_until_the_daemon_ended_the_turn_and_then_writes() {
    let mut t = turn(true);
    let apply = aside(&t.rig, "revert.apply", t.apply.clone());
    wait_for(10 * SECOND, "the pause to wait for the command", || {
        let shown = t.client.show(t.session);
        (shown["session"]["process"]["state"] == "pausing").then_some(())
    });
    assert!(t.daemon.received("turn/interrupt").is_empty());
    assert!(t.file.exists(), "the command still runs");
    t.daemon
        .command_completed("turn-r", "item-c", "cargo build");
    let asked = t.daemon.wait_received("turn/interrupt", 1);
    assert_eq!(asked[0]["params"]["turnId"], "turn-r", "{asked:?}");
    thread::sleep(Duration::from_millis(700));
    assert!(!apply.is_finished(), "the turn has not ended");
    assert!(t.file.exists(), "nothing is written before the turn ended");
    t.daemon.turn_completed("turn-r", "interrupted");
    let (answer, _) = apply.join().unwrap();
    let answer = answer.unwrap();
    assert_eq!(answer["files"], json!(["made.txt"]), "{answer}");
    assert!(!t.file.exists(), "the revert took the file away");
    // It stays paused until the person continues it (section 13.5).
    assert_eq!(state_of(&mut t.client, t.session), "paused");
    assert!(!t.rig.root.join("control").exists(), "no control file");
}

#[test]
fn a_revert_writes_nothing_when_the_daemon_does_not_end_the_turn() {
    let mut t = turn(false);
    let apply = aside(&t.rig, "revert.apply", t.apply.clone());
    t.daemon.wait_received("turn/interrupt", 1);
    thread::sleep(Duration::from_millis(700));
    assert!(!apply.is_finished(), "the turn has not ended");
    // The daemon goes without an answer: the wait ends at once, not after its 60 s.
    t.daemon.vanish();
    let (answer, took) = apply.join().unwrap();
    let error = answer.unwrap_err();
    assert_eq!(code(&error), "revert.refused.noSafePoint", "{error}");
    assert!(took < 15 * SECOND, "{took:?}");
    assert_eq!(fs::read_to_string(&t.file).unwrap(), "one\n");
    let events = t.client.events(t.apply["workspace"].as_str().unwrap());
    assert!(events.iter().all(|e| e["kind"] != "revert"), "{events:?}");
}

/// A Stop of the person behind the pause does not wait for it.
#[test]
fn a_stop_ends_the_wait_of_a_revert_that_then_writes_nothing() {
    let mut t = turn(true);
    let apply = aside(&t.rig, "revert.apply", t.apply.clone());
    wait_for(10 * SECOND, "the pause to wait for the command", || {
        let shown = t.client.show(t.session);
        (shown["session"]["process"]["state"] == "pausing").then_some(())
    });
    let stop = json!({"session": t.session, "change": "rv-stop"});
    let (_, took) = timed(&mut t.client, "session.stop", stop);
    assert!(took < 10 * SECOND, "{took:?}");
    let error = apply.join().unwrap().0.unwrap_err();
    assert_eq!(code(&error), "revert.refused.noSafePoint", "{error}");
    assert!(t.file.exists());
    t.daemon.wait_received("turn/interrupt", 1);
}
