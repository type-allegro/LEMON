//! A rig ends its own stand-ins and nothing else (`standins.rs`).
use crate::support::{Rig, standins};
use serde_json::json;
use std::{
    fs,
    io::Write,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

fn now_ms() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

/// A process of this test that runs for a minute.
fn waiting() -> Child {
    let mut command = if cfg!(windows) {
        let mut ping = Command::new("ping");
        ping.args(["-n", "60", "127.0.0.1"]);
        ping
    } else {
        let mut sleep = Command::new("sleep");
        sleep.arg("60");
        sleep
    };
    command.stdout(Stdio::null()).spawn().unwrap()
}

#[test]
fn the_time_of_a_process_is_read_from_proc() {
    let stat = |state: &str| {
        format!("77 (a) b (c) {state} 1 77 77 0 -1 4194304 90 0 0 0 0 0 0 0 20 0 1 0 12345 9 9")
    };
    // Up for 200.5 s, and made 123.45 s after the start of the system.
    let made = |stat: &str| standins::made(stat, "200.50 800.00\n", 1_000_000, 100);
    assert_eq!(made(&stat("S")), Some((922_950, true)));
    assert_eq!(made(&stat("Z")), Some((922_950, false)));
    assert_eq!(made("77 (a"), None);
    assert_eq!(made("77 (a) S 1"), None);
}

/// The system gives the number of an ended process to a new one: a log that names it is no
/// reason to end what has it now, which may be a `git` of another test or a program of the
/// person.
#[test]
fn a_process_that_got_the_number_of_a_stand_in_is_not_ended() {
    let rig = Rig::new();
    let before = now_ms() - 5_000;
    let mut stranger = waiting();
    let mut own = waiting();
    thread::sleep(Duration::from_millis(50));
    let mut log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&rig.log)
        .unwrap();
    for (pid, at) in [(stranger.id(), before), (own.id(), now_ms())] {
        let line =
            json!({"pid": pid, "tool": "claude-code", "at": at, "kind": "argv", "data": ["-p"]});
        writeln!(log, "{line}").unwrap();
    }
    drop(log);
    drop(rig);
    let left = stranger.try_wait().unwrap();
    let _ = stranger.kill();
    let _ = stranger.wait();
    let ended = own.try_wait().unwrap();
    let _ = own.kill();
    let _ = own.wait();
    assert!(
        left.is_none(),
        "the rig ended a process that is not its own: {left:?}"
    );
    assert!(ended.is_some(), "the rig left a stand-in running");
}
