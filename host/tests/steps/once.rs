//! One ingested document is one transaction: the detection and the steps run once for it, and the
//! settling of its events (the confidence of edits, the summaries of commands) happens in the same
//! transaction.

use crate::support::Repo;
use lemonade_host::{risk, steps};

#[test]
fn one_ingested_document_runs_the_detection_and_the_steps_once() {
    let mut r = Repo::new();
    r.prompt("Run the check");
    for (command, exit) in [
        ("npm test", 1),
        ("ls -la src", 0),
        ("git status --short", 0),
    ] {
        let doc = r.command_document(command, exit);
        let (risk_before, steps_before) = (risk::catch_up_runs(), steps::catch_up_runs());
        assert_eq!(r.j.ingest_document(&doc, None).unwrap(), 1, "{command}");
        assert_eq!(
            risk::catch_up_runs() - risk_before,
            1,
            "risk::catch_up runs for {command}"
        );
        assert_eq!(
            steps::catch_up_runs() - steps_before,
            1,
            "steps::catch_up runs for {command}"
        );
    }
    // The settled summary of the last command is there once its ingest returned.
    let last = r
        .events()
        .into_iter()
        .rev()
        .find(|e| e.kind == "command")
        .unwrap();
    assert_eq!(last.summary, "Ran git status --short");
}
