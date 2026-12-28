//! A change the command scan stores (docs/extension.md section 4.8) belongs to the step of the
//! command that made it (sections 6.9 and 9.1): the scan stores the edit at its command's time,
//! often after newer steps and the final reply, and the edit takes the step of its `via`
//! command, never the step that is newest when the scan stores it. The evidence run at f54c8b3
//! showed why: a `sed` in step 29 and a heredoc in step 31 were stored by the scan after the
//! final reply and showed step 34. Synthetic data only.
use crate::support::*;
use lemonade_host::{
    journal::JournalEvent,
    steps::{self, Draft, Provenance},
};
use serde_json::Value;
use std::{
    fs,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub(crate) const SED: &str = "sed -i 's/a = 1/a = 7/' src/a.ts";
const HEREDOC: &str = "cat > src/b.ts <<'EOF'\nexport const b = 8;\nEOF";

/// A claim a transcript reader stored now: the step the agent is on.
pub(crate) fn claim(r: &mut Repo, text: &str) -> i64 {
    let at = r.tick();
    r.record(&[Draft::new(
        "next",
        text,
        Provenance::Claim,
        "assistant-text",
        at,
    )]);
    r.steps()
        .iter()
        .rev()
        .find(|s| s["text"] == text)
        .and_then(|s| s["id"].as_i64())
        .expect("the claim is stored")
}

pub(crate) fn command_event(r: &Repo, command: &str) -> JournalEvent {
    r.events()
        .into_iter()
        .find(|e| e.kind == "command" && e.detail["command"] == command)
        .expect("the command event")
}

/// The edit the scan stored for `path`.
pub(crate) fn scanned(r: &Repo, path: &str) -> JournalEvent {
    let edits: Vec<JournalEvent> = r
        .events()
        .into_iter()
        .filter(|e| e.kind == "edit" && e.files == [path])
        .collect();
    assert_eq!(edits.len(), 1, "{edits:?}");
    edits.into_iter().next().unwrap()
}

/// The host's clock now, in milliseconds.
pub(crate) fn real_now() -> i64 {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

/// Writes `rel` with the file time `at` (host clock), as a command running then would have.
pub(crate) fn written(r: &Repo, rel: &str, text: &str, at: i64) {
    let path = r.root.join(rel);
    fs::write(&path, text).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_millis(u64::try_from(at).unwrap()))
        .unwrap();
}

pub(crate) fn step_text(steps: &[Value], id: Option<i64>) -> Option<String> {
    let id = id?;
    steps
        .iter()
        .find(|s| s["id"] == id)
        .map(|s| s["text"].as_str().unwrap().to_owned())
}

/// A turn on the host clock, its events 5 s apart from a minute ago: a claim (step A), `SED`, a
/// claim (step B), `HEREDOC` when `heredoc`, a closing claim and the end of the turn. Returns
/// the steps A and B.
fn turn(r: &mut Repo, heredoc: bool) -> (Option<i64>, i64) {
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let base = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.set_clock(base);
    r.prompt("Rename the bus pass and write the notes");
    r.set_clock(base + 5_000);
    let a = heredoc.then(|| claim(r, "I'll change the constant with sed."));
    r.set_clock(base + 10_000);
    r.command(SED, 0);
    r.set_clock(base + 15_000);
    let b = claim(r, "Now I'll write b.ts with a heredoc.");
    if heredoc {
        r.set_clock(base + 20_000);
        r.command(HEREDOC, 0);
    }
    r.set_clock(base + 25_000);
    claim(r, "Next I'll tell you what changed.");
    r.stop("Renamed it and wrote the notes.");
    (a, b)
}

#[test]
fn a_change_the_scan_stores_after_newer_steps_belongs_to_the_step_of_its_command() {
    let mut r = Repo::new();
    let (a, b) = turn(&mut r, true);
    let sed = command_event(&r, SED);
    let heredoc = command_event(&r, HEREDOC);
    assert_eq!(sed.step, a, "the sed runs in step A");
    assert_eq!(heredoc.step, Some(b), "the heredoc runs in step B");
    // Each command wrote its file while it ran; the scans run once the turn is over, after the
    // final reply and the closing step.
    written(&r, "src/a.ts", "export const a = 7;\n", sed.at - 2_500);
    written(&r, "src/b.ts", "export const b = 8;\n", heredoc.at - 2_500);
    assert_eq!(r.j.scan_pending_now(real_now()), 2);
    r.catch_up();
    let steps = r.steps();
    let changed = scanned(&r, "src/a.ts");
    assert_eq!(changed.detail["via"].as_i64(), Some(sed.id));
    assert_eq!(changed.at, sed.at, "the change is at its command's time");
    assert_eq!(
        changed.step,
        a,
        "the sed's change shows {:?}, not the step of its command",
        step_text(&steps, changed.step)
    );
    let written = scanned(&r, "src/b.ts");
    assert_eq!(written.detail["via"].as_i64(), Some(heredoc.id));
    assert_eq!(
        written.step,
        Some(b),
        "the heredoc's change shows {:?}, not the step of its command",
        step_text(&steps, written.step)
    );
    // The rules read every event again: the steps of the changes stay.
    for e in r.episodes() {
        steps::rules::run(r.j.db_for_tests(), e).unwrap();
    }
    assert_eq!(scanned(&r, "src/a.ts").step, a);
    assert_eq!(scanned(&r, "src/b.ts").step, Some(b));
}

#[test]
fn a_change_of_a_command_that_had_no_step_has_none() {
    let mut r = Repo::new();
    let (a, _) = turn(&mut r, false);
    assert_eq!(a, None);
    let sed = command_event(&r, SED);
    assert_eq!(sed.step, None, "no step came before the sed");
    written(&r, "src/a.ts", "export const a = 7;\n", sed.at - 2_500);
    assert_eq!(r.j.scan_pending_now(real_now()), 1);
    r.catch_up();
    let changed = scanned(&r, "src/a.ts");
    assert_eq!(changed.detail["via"].as_i64(), Some(sed.id));
    assert_eq!(
        changed.step,
        None,
        "the sed's change shows {:?}",
        step_text(&r.steps(), changed.step)
    );
}
