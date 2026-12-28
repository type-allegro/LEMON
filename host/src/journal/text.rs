//! Lines, line diffs and provenance runs (docs/extension.md sections 4 and 6.1).
use serde::{Deserialize, Serialize};
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::time::{Duration, Instant};

/// The lines of a text: split at `\n`, and a final empty piece is no line.
pub fn lines(text: &str) -> Vec<&str> {
    let mut parts: Vec<&str> = text.split('\n').collect();
    if parts.last().is_some_and(|last| last.is_empty()) {
        parts.pop();
    }
    parts
}

/// `lines` lines written by `event`. `event` null means before recording or unrecorded.
/// `exact` is true when the lines have a recorded event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Run {
    pub lines: u32,
    pub event: Option<i64>,
    pub exact: bool,
}

pub fn compress(events: &[Option<i64>]) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    for event in events {
        match runs.last_mut() {
            Some(run) if run.event == *event => run.lines += 1,
            _ => runs.push(Run {
                lines: 1,
                event: *event,
                exact: event.is_some(),
            }),
        }
    }
    runs
}

pub fn expand(runs: &[Run]) -> Vec<Option<i64>> {
    let mut events = Vec::new();
    for run in runs {
        events.extend(std::iter::repeat_n(run.event, run.lines as usize));
    }
    events
}

/// A Myers line diff. A pathological input ends with a valid, less minimal diff after 150 ms.
pub fn diff(old: &[&str], new: &[&str]) -> Vec<DiffOp> {
    let deadline = Instant::now() + Duration::from_millis(150);
    capture_diff_slices_deadline(Algorithm::Myers, old, new, Some(deadline))
}

/// Lines added and removed by a diff.
pub fn counts(ops: &[DiffOp]) -> (usize, usize) {
    let (mut added, mut removed) = (0, 0);
    for op in ops {
        match *op {
            DiffOp::Equal { .. } => {}
            DiffOp::Delete { old_len, .. } => removed += old_len,
            DiffOp::Insert { new_len, .. } => added += new_len,
            DiffOp::Replace {
                old_len, new_len, ..
            } => {
                removed += old_len;
                added += new_len;
            }
        }
    }
    (added, removed)
}

/// The way from one text to the other, as a patch without places: `-` for a line that went, `+` for
/// one that came and a space for one both hold, in the order of the texts. An agent names lines
/// around its change to say where it is: with them both texts can be read back from the patch.
pub fn patch(old: &str, new: &str) -> String {
    let (old, new) = (lines(old), lines(new));
    let mut out = String::new();
    let mut put = |sign: char, line: &str| {
        out.push(sign);
        out.push_str(line);
        out.push('\n');
    };
    for op in diff(&old, &new) {
        if matches!(op, DiffOp::Equal { .. }) {
            old[op.old_range()].iter().for_each(|line| put(' ', line));
        } else {
            old[op.old_range()].iter().for_each(|line| put('-', line));
            new[op.new_range()].iter().for_each(|line| put('+', line));
        }
    }
    out
}

/// The patch that takes `patch` back, whether its hunks say their places or not.
pub fn reversed(patch: &str) -> String {
    let mut out = String::with_capacity(patch.len());
    for line in patch.split_inclusive('\n') {
        let ranges = line.strip_prefix("@@ -").and_then(|rest| {
            let (old, rest) = rest.split_once(" +")?;
            let (new, rest) = rest.split_once(' ')?;
            Some((old, new, rest))
        });
        match (ranges, line.chars().next()) {
            (Some((old, new, rest)), _) => out.push_str(&format!("@@ -{new} +{old} {rest}")),
            (None, Some(sign @ ('-' | '+'))) => {
                out.push(if sign == '-' { '+' } else { '-' });
                out.push_str(&line[1..]);
            }
            _ => out.push_str(line),
        }
    }
    out
}

/// The writer of each new line: equal lines keep theirs, inserted lines get `inserted`.
pub fn derive(
    previous: &[Option<i64>],
    ops: &[DiffOp],
    new_len: usize,
    inserted: Option<i64>,
) -> Vec<Option<i64>> {
    let mut events = vec![inserted; new_len];
    for op in ops {
        if let DiffOp::Equal {
            old_index,
            new_index,
            len,
        } = *op
        {
            for k in 0..len {
                events[new_index + k] = previous.get(old_index + k).copied().flatten();
            }
        }
    }
    events
}

/// Indexes of the new lines a diff inserts.
pub fn inserted(ops: &[DiffOp]) -> Vec<usize> {
    let mut out = Vec::new();
    for op in ops {
        match *op {
            DiffOp::Insert {
                new_index, new_len, ..
            }
            | DiffOp::Replace {
                new_index, new_len, ..
            } => out.extend(new_index..new_index + new_len),
            _ => {}
        }
    }
    out
}

/// The provenance mark of lines that changed outside LEMON's view (section 18): a version of
/// origin `outside` writes it into the runs of the lines it inserted. It is no event ID, so no
/// event is ever found for it; blame reports such lines as Unattributed, and an equal line
/// keeps the mark into later versions until an event rewrites it.
pub const OUTSIDE: i64 = -1;

/// A line the content fallback may match: at least 4 characters once trimmed and one letter
/// or digit.
pub fn matchable(trimmed: &str) -> bool {
    trimmed.chars().count() >= 4 && trimmed.chars().any(char::is_alphanumeric)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_ignore_the_final_newline() {
        assert_eq!(lines(""), Vec::<&str>::new());
        assert_eq!(lines("a\nb\n"), ["a", "b"]);
        assert_eq!(lines("a\nb"), ["a", "b"]);
        assert_eq!(lines("a\n\n"), ["a", ""]);
    }

    #[test]
    fn runs_round_trip() {
        let events = vec![None, Some(3), Some(3), Some(5), None];
        assert_eq!(expand(&compress(&events)), events);
        assert_eq!(compress(&events).len(), 4);
    }

    #[test]
    fn short_and_symbol_lines_do_not_match() {
        for no in ["", "}", "abc", "  ", "{{}}", "-----"] {
            assert!(!matchable(no), "{no}");
        }
        assert!(matchable("a = 1"));
        assert!(matchable("abcd"));
    }
}
