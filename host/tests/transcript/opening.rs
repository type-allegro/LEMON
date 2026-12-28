//! What the host of a window takes in while it opens (docs/desktop.md section 6.8).
use super::support::*;
use lemonade_host::{
    rpc::Host,
    runtime::{LaunchEvent, LaunchRequest, Launcher},
};
use serde_json::json;
use std::{fs, sync::Arc, time::Duration};
use tokio::sync::mpsc::UnboundedSender;

/// No worker runs in these tests.
struct Never;

impl Launcher for Never {
    fn launch(&self, batch: Vec<LaunchRequest>, _: UnboundedSender<LaunchEvent>) {
        assert!(batch.is_empty());
    }
}

/// The spool holds what hooks wrote before the host of a window started. It knows from its first look
/// which conversations called.
#[test]
fn the_host_of_a_window_starts_without_taking_in_other_conversations() {
    let rig = Rig::new();
    let spool = rig.root.join("spool");
    fs::create_dir_all(&spool).unwrap();
    for n in 0..200 {
        let doc = json!({"v": 1, "source": "claude-code", "phase": "post", "at": now(), "pid": 1,
            "cwd": rig.repo, "files": [], "payload": {"session_id": format!("other-{n}"),
                "hook_event_name": "UserPromptSubmit", "cwd": rig.repo, "prompt": "Not called"}});
        fs::write(spool.join(format!("{n:04}.json")), doc.to_string()).unwrap();
    }
    // What an earlier host left of a revert is looked at while the host opens, which takes a while.
    let left = rig.root.join("revert");
    fs::create_dir_all(&left).unwrap();
    let much = format!("{{\"nothing\":[{}0]}}", "0,".repeat(1_000_000));
    fs::write(left.join("left.json"), much).unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let _host = runtime.block_on(async {
        let (stop, _) = tokio::sync::watch::channel(false);
        let host = Host::open_for(&rig.root, stop, Arc::new(Never), true).unwrap();
        while fs::read_dir(&spool).unwrap().count() > 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        host
    });
    let taken = rig.count("SELECT COUNT(*) FROM sessions");
    assert_eq!(taken, 0, "of 200 conversations that did not call");
}
