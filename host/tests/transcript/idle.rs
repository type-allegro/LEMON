//! C7 (docs/extension.md section 11.1): what an idle pass of the transcript module costs. It is a
//! number of the contract, so it runs in the timing binary (`host/tests/timing.rs`), one test at a
//! time: the pass itself takes about 2 ms for 200 transcripts, and a test process whose other
//! threads compete for the processor would measure that contention instead.
use crate::rig::*;
use std::time::Instant;

#[test]
fn c7_two_hundred_idle_transcripts_cost_a_pass_under_20_ms() {
    let _serial = crate::serial();
    let rig = Rig::new();
    for i in 0..200 {
        let agent = format!("idle-{i:03}");
        rig.session("claude-code", &agent);
        std::fs::write(
            rig.claude_file(&agent),
            claude_text(&rig.repo, &agent)
                .lines()
                .take(2)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();
    }
    let t = rig.transcripts();
    // The first pass registers and reads them all.
    t.pass(&rig.shared, true);
    assert_eq!(
        rig.rpc(&t, "transcript.status", serde_json::json!({}))
            .unwrap()["transcripts"]
            .as_array()
            .unwrap()
            .len(),
        200
    );
    // A second pass finds nothing changed: one stat of each file.
    t.pass(&rig.shared, true);
    let started = Instant::now();
    t.pass(&rig.shared, true);
    let took = started.elapsed();
    assert!(took.as_millis() < 20, "an idle pass took {took:?}");
}
