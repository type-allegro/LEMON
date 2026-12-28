//! Provenance, blame and the content fallback.
use super::support::*;
use lemonade_host::journal::{BlameRange, Journal};
use proptest::prelude::*;
use serde_json::json;

fn edit_events(j: &Journal, ws: &str) -> Vec<(i64, String)> {
    j.since(ws, 0, 1000, T0)
        .unwrap()
        .events
        .into_iter()
        .filter(|e| e.kind == "edit")
        .map(|e| (e.seq, e.actor))
        .collect()
}

fn text(lines: &[&str]) -> String {
    lines.iter().map(|l| format!("{l}\n")).collect()
}

fn shape(ranges: &[BlameRange]) -> Vec<(usize, usize, i64, bool)> {
    ranges
        .iter()
        .map(|r| (r.start, r.end, r.event, r.exact))
        .collect()
}

#[test]
fn baseline_agent_edit_person_save_and_an_unrecorded_change() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let path = cwd.join("src/main.txt");
    let root = cwd.to_str().unwrap().to_owned();
    let j = &mut rig.journal;

    let v0 = text(&["alpha one", "beta two", "gamma three"]);
    let v1 = text(&["alpha one", "BETA TWO CHANGED", "gamma three", "delta four"]);
    // The file existed before the agent touched it: PreToolUse stores a baseline.
    write_tool(j, T0, &cwd, "s1", &path, Some(&v0), &v1);
    let known = j.blame(&ws.id, "", "src/main.txt", &v0).unwrap();
    assert!(known.known);
    assert!(known.ranges.is_empty(), "the baseline has no event");
    let agent = edit_events(j, &ws.id)[0].0;
    assert_eq!(
        shape(&j.blame(&ws.id, "", "src/main.txt", &v1).unwrap().ranges),
        [(2, 2, agent, true), (4, 4, agent, true)]
    );

    // A person saves one more line and changes one of the agent's.
    let v2 = text(&[
        "alpha one",
        "BETA TWO CHANGED",
        "gamma three",
        "delta four",
        "epsilon five",
    ]);
    assert_eq!(
        j.record_vscode(&root, "src/main.txt", &v2, T0 + 1000)
            .unwrap(),
        1
    );
    assert_eq!(
        j.record_vscode(&root, "src/main.txt", &v2, T0 + 1001)
            .unwrap(),
        0,
        "unchanged text"
    );
    let person = edit_events(j, &ws.id)[1].clone();
    assert_eq!(person.1, "person");
    let blamed = j.blame(&ws.id, "", "src/main.txt", &v2).unwrap();
    assert_eq!(
        shape(&blamed.ranges),
        [
            (2, 2, agent, true),
            (4, 4, agent, true),
            (5, 5, person.0, true)
        ]
    );
    assert_eq!(blamed.ranges[2].actor, "person");
    assert_eq!(blamed.ranges[0].actor, "claude-code");

    // Unsaved text: a typed line has no source, the lines around it keep theirs.
    let typed = text(&[
        "alpha one",
        "BETA TWO CHANGED",
        "just typed here",
        "gamma three",
        "delta four",
        "epsilon five",
    ]);
    assert_eq!(
        shape(&j.blame(&ws.id, "", "src/main.txt", &typed).unwrap().ranges),
        [
            (2, 2, agent, true),
            (5, 5, agent, true),
            (6, 6, person.0, true)
        ]
    );

    // An unrecorded change (a git checkout, say) is a baseline at the next PreToolUse: its
    // new lines have no event, the others keep theirs.
    let v3 = text(&[
        "alpha one",
        "BETA TWO CHANGED",
        "unrecorded line",
        "gamma three",
        "delta four",
        "epsilon five",
    ]);
    let v4 = format!("{v3}zeta six\n");
    write_tool(j, T0 + 2000, &cwd, "s1", &path, Some(&v3), &v4);
    let last = edit_events(j, &ws.id)[2].0;
    assert_eq!(
        shape(&j.blame(&ws.id, "", "src/main.txt", &v4).unwrap().ranges),
        [
            (2, 2, agent, true),
            (5, 5, agent, true),
            (6, 6, person.0, true),
            (7, 7, last, true)
        ]
    );
    // Unknown workspace, bad path, unknown file.
    assert!(j.blame("nope", "", "a", "").is_err());
    assert!(j.blame(&ws.id, "", "../a", "").is_err());
    assert!(!j.blame(&ws.id, "", "src/other.txt", "x\n").unwrap().known);
}

#[test]
fn the_content_fallback_finds_a_moved_line_and_never_a_short_one() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let path = cwd.join("src/f.txt");
    let j = &mut rig.journal;
    let v1 = text(&[
        "fn compute_total() {",
        "    let value = load_value();",
        "}",
        "abc",
        "----",
        "tail marker line",
    ]);
    write_tool(j, T0, &cwd, "s", &path, None, &v1);
    let first = edit_events(j, &ws.id)[0].0;

    // An unrecorded change moves the last line to the top.
    let moved = text(&[
        "tail marker line",
        "fn compute_total() {",
        "    let value = load_value();",
        "}",
        "abc",
        "----",
    ]);
    let blamed = j.blame(&ws.id, "", "src/f.txt", &moved).unwrap();
    assert_eq!(
        shape(&blamed.ranges),
        [(1, 1, first, false), (2, 6, first, true)]
    );
    // Trimmed text matches: indentation does not matter.
    let indented = j
        .blame(&ws.id, "", "src/f.txt", "        tail marker line\n")
        .unwrap();
    assert_eq!(shape(&indented.ranges), [(1, 1, first, false)]);

    // A later agent edit drops everything but the first line. What it dropped is still found
    // by content, except the lines that are too short to mean anything.
    write_tool(
        j,
        T0 + 10,
        &cwd,
        "s",
        &path,
        Some(&v1),
        &text(&["fn compute_total() {"]),
    );
    let second = edit_events(j, &ws.id)[1].0;
    let back = text(&[
        "tail marker line",
        "fn compute_total() {",
        "    let value = load_value();",
        "}",
        "abc",
        "----",
        "}",
    ]);
    let blamed = j.blame(&ws.id, "", "src/f.txt", &back).unwrap();
    assert_eq!(
        shape(&blamed.ranges),
        [
            (1, 1, first, false),
            (2, 2, first, true),
            (3, 3, first, false)
        ]
    );
    let _ = second;
}

#[test]
fn the_content_fallback_reaches_other_trees_of_the_workspace() {
    let mut rig = Rig::new();
    let wt = rig.worktree();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    let line = "let merged_in_later = true;";
    write_tool(
        j,
        T0,
        &wt,
        "agent-in-wt",
        &wt.join("src/m.txt"),
        None,
        &text(&[line, "other worktree line"]),
    );
    let event = edit_events(j, &ws.id)[0].0;
    // The main checkout got the line by a merge nobody recorded: a baseline without event.
    write_tool(
        j,
        T0 + 10,
        &cwd,
        "agent-main",
        &cwd.join("src/m.txt"),
        Some(&text(&["unrelated header", line])),
        &text(&["unrelated header", line, "new tail line"]),
    );
    let blamed = j
        .blame(
            &ws.id,
            "",
            "src/m.txt",
            &text(&["unrelated header", line, "new tail line"]),
        )
        .unwrap();
    let wt_hit = blamed.ranges.iter().find(|r| r.start == 2).unwrap();
    assert_eq!((wt_hit.event, wt_hit.exact), (event, false));
    let own = blamed.ranges.iter().find(|r| r.start == 3).unwrap();
    assert!(own.exact);
}

#[test]
fn a_big_file_or_binary_file_has_a_version_without_blame() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let path = cwd.join("src/blob.bin");
    let j = &mut rig.journal;
    let pre = hook(
        "s",
        "PreToolUse",
        &cwd,
        json!({"tool_name":"Write","tool_input":{"file_path": path}}),
    );
    let mut capture = file(&path, None);
    capture.hash = Some(sha("binary"));
    capture.size = Some(6);
    j.ingest_document(&doc("pre", T0, &cwd, pre, vec![capture.clone()]), None)
        .unwrap();
    let post_hook = hook(
        "s",
        "PostToolUse",
        &cwd,
        json!({"tool_name":"Write","tool_input":{"file_path": path}}),
    );
    capture.hash = Some(sha("binary2"));
    assert_eq!(
        j.ingest_document(&doc("post", T0 + 1, &cwd, post_hook, vec![capture]), None)
            .unwrap(),
        1
    );
    let blamed = j.blame(&ws.id, "", "src/blob.bin", "text\n").unwrap();
    assert!(blamed.known);
    assert!(blamed.ranges.is_empty());
    let event = j.since(&ws.id, 0, 10, T0).unwrap().events.pop().unwrap();
    let version = j
        .version(&ws.id, event.detail["version"].as_i64().unwrap())
        .unwrap();
    assert_eq!(version.text, None);
    assert_eq!(version.previous, None);
    assert_eq!(version.version.hash, sha("binary2"));
}

// ------------------------------------------------------------- the oracle

/// One step of a random history. Lines are always fresh and unique, so that a line diff has
/// exactly one answer.
#[derive(Debug, Clone)]
enum Step {
    Agent { at: u8, remove: u8, add: u8 },
    Person { at: u8, remove: u8, add: u8 },
    Unrecorded { at: u8, remove: u8, add: u8 },
}

fn steps() -> impl Strategy<Value = Vec<Step>> {
    let one =
        (0u8..3, any::<u8>(), 0u8..4, 0u8..4).prop_map(|(kind, at, remove, add)| match kind {
            0 => Step::Agent { at, remove, add },
            1 => Step::Person { at, remove, add },
            _ => Step::Unrecorded { at, remove, add },
        });
    prop::collection::vec(one, 1..14)
}

/// The oracle: a list of lines with the event that wrote each.
type Model = Vec<(String, Option<i64>)>;

fn mutate(
    model: &Model,
    counter: &mut u32,
    at: u8,
    remove: u8,
    add: u8,
    event: Option<i64>,
) -> Model {
    let mut next = model.clone();
    let start = if next.is_empty() {
        0
    } else {
        at as usize % (next.len() + 1)
    };
    let end = (start + remove as usize).min(next.len());
    let fresh: Vec<(String, Option<i64>)> = (0..add)
        .map(|_| {
            *counter += 1;
            (format!("fresh line number {counter}"), event)
        })
        .collect();
    next.splice(start..end, fresh);
    next
}

fn render(model: &Model) -> String {
    model.iter().map(|(l, _)| format!("{l}\n")).collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn blame_equals_a_naive_per_line_oracle(history in steps(), tail in (any::<u8>(), 0u8..3, 1u8..3)) {
        let mut rig = Rig::new();
        let ws = rig.workspace();
        let cwd = rig.main.clone();
        let root = cwd.to_str().unwrap().to_owned();
        let path = cwd.join("src/p.txt");
        let mut counter = 0u32;
        // The file before recording: ten lines nobody wrote down.
        let mut model: Model = mutate(&Vec::new(), &mut counter, 0, 0, 10, None);
        let mut now = T0;
        let mut seen = 0i64;
        let mut first = true;
        for step in &history {
            now += 100;
            let (at, remove, add, kind) = match *step {
                Step::Agent { at, remove, add } => (at, remove, add, 0),
                Step::Person { at, remove, add } => (at, remove, add, 1),
                Step::Unrecorded { at, remove, add } => (at, remove, add, 2),
            };
            let before = render(&model);
            // The event of this step is the next edit event, when there is one.
            let mut next = mutate(&model, &mut counter, at, remove, add, None);
            if render(&next) == before {
                continue;
            }
            let j = &mut rig.journal;
            match kind {
                0 => {
                    write_tool(j, now, &cwd, "s", &path, Some(&before), &render(&next));
                }
                1 => {
                    if first {
                        // A person save needs a stored version to start from.
                        write_tool(j, now, &cwd, "s", &path, Some(&before), &before);
                    }
                    j.record_vscode(&root, "src/p.txt", &render(&next), now).unwrap();
                }
                _ => {
                    // Seen only by the next PreToolUse of an agent: a baseline.
                    let hook_payload = hook("s", "PreToolUse", &cwd, json!({"tool_name":"Write","tool_input":{"file_path": path}}));
                    j.ingest_document(&doc("pre", now, &cwd, hook_payload, vec![file(&path, Some(&render(&next)))]), None).unwrap();
                }
            }
            first = false;
            if kind < 2 {
                let events = j.since(&ws.id, seen, 1000, now).unwrap();
                seen = events.last;
                let event = events.events.iter().rev().find(|e| e.kind == "edit").map(|e| e.seq);
                prop_assert!(event.is_some());
                for (index, line) in next.iter_mut().enumerate() {
                    // Fresh lines carry the event; the oracle knows which are fresh.
                    if line.1.is_none() && !model.iter().any(|m| m.0 == line.0) {
                        line.1 = event;
                    }
                    let _ = index;
                }
            }
            model = next;
        }
        // The editor holds one more change that was never saved.
        let unsaved = mutate(&model, &mut counter, tail.0, tail.1, tail.2, None);
        let blamed = rig.journal.blame(&ws.id, "", "src/p.txt", &render(&unsaved)).unwrap();
        if first {
            prop_assert!(!blamed.known);
            return Ok(());
        }
        // The expected event of each line, by the oracle. Lines of the unsaved change are new.
        let mut got: Vec<Option<i64>> = vec![None; unsaved.len()];
        for range in &blamed.ranges {
            prop_assert!(range.exact);
            for line in range.start..=range.end {
                got[line - 1] = Some(range.event);
            }
        }
        let want: Vec<Option<i64>> = unsaved
            .iter()
            .map(|(line, event)| if model.iter().any(|m| &m.0 == line) { *event } else { None })
            .collect();
        prop_assert_eq!(got, want);
    }
}
