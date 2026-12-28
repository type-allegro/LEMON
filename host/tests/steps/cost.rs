//! What one transaction costs (docs/extension.md section 9.4: rules run after each stored event):
//! the steps of one event are derived from that event and what the rules keep of its episode,
//! not from the whole episode again, and nothing else an ingest does reads the whole journal.
use crate::support::Repo;
use std::time::{Duration, Instant};

/// The hook call `round` of the work, and what storing it took. Every rule reads these calls: a check
/// fails, a file is edited, the check passes, with other commands and reads between. Returns how
/// many documents it stored: an edit is two, before and after the call.
fn hook_call(repo: &mut Repo, round: usize) -> (u32, Duration) {
    let edits = round / 8 + 1;
    let started = Instant::now();
    match round % 8 {
        0 => repo.command("npm test", 1),
        1 => repo.read("src/a.ts"),
        2 => repo.command("ls -la src", 0),
        3 => {
            let path = ["src/a.ts", "src/b.ts"][edits % 2];
            repo.edit(path, &format!("export const v = {edits};\n"));
        }
        4 => repo.command("git status --short", 0),
        5 => repo.read("src/b.ts"),
        6 => repo.command("cat README.md | wc -l", 0),
        _ => repo.command("npm test", 0),
    }
    (if round % 8 == 3 { 2 } else { 1 }, started.elapsed())
}

/// 10 000 events, each stored by its own hook document (`Journal::ingest_document`, one
/// transaction each), into one episode: the median ingest of the last 1000 takes at most 1.5 times
/// the median ingest of the first 1000. The median, not the sum: a moment the machine spends on
/// other work lands on a few ingests and is not a cost of the journal; a cost that grows with the
/// episode moves every ingest of the last 1000, so the median. The first 1000 are those of a second
/// episode, stored in turns with the last 1000 of the long one: a machine that is busier at the end
/// of the test than at its start slows both alike.
#[test]
fn the_last_thousand_of_ten_thousand_single_event_ingests_take_at_most_half_again_the_first() {
    const EVENTS: usize = 10_000;
    const BLOCK: usize = 1_000;
    let mut repo = Repo::new();
    repo.prompt("Keep the budget module tidy");
    let (mut stored, mut round) = (0, 0);
    while stored < EVENTS - BLOCK {
        stored += hook_call(&mut repo, round).0 as usize;
        round += 1;
    }
    assert_eq!((stored, round % 8), (EVENTS - BLOCK, 0));
    let mut young = Repo::new();
    young.prompt("Keep the budget module tidy");
    let (mut first, mut last) = (Vec::with_capacity(BLOCK), Vec::with_capacity(BLOCK));
    let mut turn = 0;
    while last.len() < BLOCK {
        for (repo, round, times) in [
            (&mut young, turn, &mut first),
            (&mut repo, round, &mut last),
        ] {
            let (documents, took) = hook_call(repo, round);
            times.extend((0..documents).map(|_| took / documents));
        }
        turn += 1;
        round += 1;
    }
    let median = |block: &[Duration]| {
        let mut sorted = block.to_vec();
        sorted.sort();
        sorted[sorted.len() / 2]
    };
    let (first, last) = (median(&first[..BLOCK]), median(&last[..BLOCK]));
    let ratio = last.as_secs_f64() / first.as_secs_f64();
    println!(
        "10000 single-event ingests, median of the first 1000 {first:?}, of the last 1000 {last:?} ({ratio:.3})"
    );
    // The rules ran on every one of them.
    let steps = repo.steps();
    let rule = |rule: &str| steps.iter().filter(|s| s["source"] == rule).count();
    let rounds = round / 8;
    assert_eq!(rule("rule:fixed"), rounds);
    // Each pass is one line, its fact (section 9.4).
    assert_eq!(rule("rule:verified"), 0);
    assert_eq!(rule("rule:editing-module"), 1);
    let fact = |text: &str| steps.iter().filter(|s| s["text"] == text).count();
    assert_eq!(fact("npm test passed"), rounds);
    // The last round may stop after its first command, the failing check.
    assert_eq!(fact("npm test failed (exit 1)"), round.div_ceil(8));
    assert_eq!(repo.episodes().len(), 1, "one episode");
    assert!(
        ratio <= 1.5,
        "the median of the last 1000 ingests is {last:?}, of the first 1000 {first:?}: {ratio:.3} times"
    );
}
