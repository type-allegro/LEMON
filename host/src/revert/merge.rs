//! The three-way merge of a revert (docs/extension.md section 13.5, "Method").
//!
//! A revert of an edit E of a file is a reverse patch applied to the file as it is now:
//! `base` is the text E left (`after(E)`), `theirs` the text before E, `ours` the text now. The
//! line diffs base to ours and base to theirs (Myers, crate `similar`) are merged: a hunk of
//! `theirs` that does not overlap or touch a hunk of `ours` is applied to `ours`; an overlapping
//! or adjacent pair is a conflict. A line keeps its line break, so a missing final newline is a
//! difference like any other.
//!
//! A scope that changed a file more than once with somebody else's change in between is undone
//! one unbroken stretch of its own changes at a time, the newest first (`undo`), so that what the
//! others did stays.
use similar::{Algorithm, DiffOp, capture_diff_slices};

/// A text as lines that keep their terminators.
pub fn split(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// `base[start..end]` replaced by `lines`. An insertion has `start == end`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hunk {
    pub start: usize,
    pub end: usize,
    pub lines: Vec<String>,
}

/// The hunks of the line diff from `base` to `other`.
pub fn hunks(base: &[&str], other: &[&str]) -> Vec<Hunk> {
    let mut out = Vec::new();
    for op in capture_diff_slices(Algorithm::Myers, base, other) {
        let owned = |range: std::ops::Range<usize>| -> Vec<String> {
            other[range].iter().map(|l| (*l).to_owned()).collect()
        };
        match op {
            DiffOp::Equal { .. } => {}
            DiffOp::Delete {
                old_index, old_len, ..
            } => out.push(Hunk {
                start: old_index,
                end: old_index + old_len,
                lines: Vec::new(),
            }),
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => out.push(Hunk {
                start: old_index,
                end: old_index,
                lines: owned(new_index..new_index + new_len),
            }),
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => out.push(Hunk {
                start: old_index,
                end: old_index + old_len,
                lines: owned(new_index..new_index + new_len),
            }),
        }
    }
    out
}

/// Whether two hunks overlap or touch.
fn meets(a: &Hunk, b: &Hunk) -> bool {
    a.start <= b.end && b.start <= a.end
}

/// Whether two hunks change the same line, or one inserts inside the other.
fn overlaps(a: &Hunk, b: &Hunk) -> bool {
    a.start < b.end && b.start < a.end
}

/// A hunk of `theirs` that cannot be applied, with where it meets `ours`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Conflict {
    /// The lines of `base` the conflicting hunks cover, `start..end` (0-based, half open).
    pub base: (usize, usize),
    /// The lines of `ours` that correspond to them, `start..end`.
    pub ours: (usize, usize),
    /// The lines of `ours` the overlapping hunks of `ours` changed, `start..end`.
    pub changed: (usize, usize),
}

/// The result of merging.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Merged {
    /// `ours` with every hunk of `theirs` that meets no hunk of `ours` applied.
    pub text: String,
    /// The hunks of `theirs` that were applied.
    pub applied: usize,
    /// The hunks of `theirs` that were not.
    pub conflicts: Vec<Conflict>,
}

/// The changes of a scope to one file, undone in the text it has now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Undone {
    /// The text without the changes that could be undone.
    pub text: String,
    /// How many hunks were undone.
    pub applied: usize,
    /// The first place, from the newest stretch on, where somebody else's change overlaps.
    pub clash: Option<Clash>,
    /// Every such place as the lines of the text now, `start..end`, in their order. A place that
    /// several stretches or hunks meet is one place.
    pub places: Vec<(usize, usize)>,
}

/// A place where undoing a stretch meets somebody else's change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Clash {
    /// The index of the stretch.
    pub stretch: usize,
    pub conflict: Conflict,
    /// The text the conflict's `ours` and `changed` count in: the text now with the newer
    /// stretches undone.
    pub text: String,
}

/// Undoes the unbroken stretches of a scope's own changes in `now`, the newest first, each by a
/// merge of its own. `stretches` holds what the file was before and after each, oldest first.
pub fn undo(stretches: &[(String, String)], now: &str) -> Undone {
    let mut out = Undone {
        text: now.to_owned(),
        applied: 0,
        clash: None,
        places: Vec::new(),
    };
    for (stretch, (before, after)) in stretches.iter().enumerate().rev() {
        let mut merged = merge3(after, &out.text, before);
        out.applied += merged.applied;
        if !merged.conflicts.is_empty() {
            let since = hunks(&split(&out.text), &split(now));
            let met = merged.conflicts.iter().map(|c| moved(&since, c.changed));
            out.places.extend(met);
        }
        if out.clash.is_none() && !merged.conflicts.is_empty() {
            out.clash = Some(Clash {
                stretch,
                conflict: merged.conflicts.swap_remove(0),
                text: out.text,
            });
        }
        out.text = merged.text;
    }
    out.places.sort_unstable();
    out.places.dedup_by(|next, kept| {
        let same = next.0 <= kept.1;
        if same {
            kept.1 = kept.1.max(next.1);
        }
        same
    });
    out
}

/// `head` without a scope's own changes, to show them apart from everybody else's. As `undo`,
/// but lines that only touch are no conflict, and where somebody else changed lines of a block
/// the scope inserted, the rest of the block still goes.
pub fn without_own(stretches: &[(String, String)], head: &str) -> String {
    stretches
        .iter()
        .rev()
        .fold(head.to_owned(), |text, (before, after)| {
            merge(after, &text, before, true).text
        })
}

/// Where the lines `start..end` of `old` are in `new`: with what replaced them, and as an empty
/// range where they stood when they are gone.
pub fn follow(old: &str, new: &str, range: (usize, usize)) -> (usize, usize) {
    moved(&hunks(&split(old), &split(new)), range)
}

/// `follow` by the hunks of the line diff from `old` to `new`.
fn moved(hunks: &[Hunk], (start, end): (usize, usize)) -> (usize, usize) {
    let (mut from, mut to) = (start, end);
    // The lines the changes before the range and in it add (or, below zero, take away).
    let (mut before, mut within) = (0i64, 0i64);
    for h in hunks {
        let change =
            i64::try_from(h.lines.len()).unwrap_or(0) - i64::try_from(h.end - h.start).unwrap_or(0);
        if h.end <= start {
            before += change;
        } else if h.start < end {
            from = from.min(h.start);
            to = to.max(h.end);
            within += change;
        }
    }
    let at = |line: usize, shift: i64| {
        usize::try_from(i64::try_from(line).unwrap_or(0) + shift).unwrap_or(0)
    };
    (at(from, before), at(to, before + within))
}

/// Applies the changes `base` to `theirs` made to `ours`.
pub fn merge3(base: &str, ours: &str, theirs: &str) -> Merged {
    merge(base, ours, theirs, false)
}

/// `merge3`, or with `loose` the merge of `without_own`.
fn merge(base: &str, ours: &str, theirs: &str, loose: bool) -> Merged {
    let base_lines = split(base);
    let ours_lines = split(ours);
    let theirs_lines = split(theirs);
    let h_ours = hunks(&base_lines, &ours_lines);
    let h_theirs = hunks(&base_lines, &theirs_lines);
    // Where each hunk of `ours` is in `ours`.
    let mut ours_at: Vec<(usize, usize)> = Vec::new();
    let mut shift: i64 = 0;
    for h in &h_ours {
        let start = usize::try_from(i64::try_from(h.start).unwrap_or(0) + shift).unwrap_or(0);
        ours_at.push((start, start + h.lines.len()));
        shift +=
            i64::try_from(h.lines.len()).unwrap_or(0) - i64::try_from(h.end - h.start).unwrap_or(0);
    }
    let delta_upto = |limit: usize, strict: bool| -> i64 {
        h_ours
            .iter()
            .filter(|h| {
                if strict {
                    h.end < limit
                } else {
                    h.end <= limit
                }
            })
            .map(|h| {
                i64::try_from(h.lines.len()).unwrap_or(0)
                    - i64::try_from(h.end - h.start).unwrap_or(0)
            })
            .sum()
    };
    let mut keep: Vec<Hunk> = Vec::new();
    let mut conflicts: Vec<Conflict> = Vec::new();
    for t in &h_theirs {
        let meeting: Vec<usize> = h_ours
            .iter()
            .enumerate()
            .filter(|(_, o)| if loose { overlaps(t, o) } else { meets(t, o) })
            .map(|(i, _)| i)
            .collect();
        if meeting.is_empty() {
            // Two insertions at one place are the same change when they insert the same lines.
            if !h_ours.contains(t) {
                keep.push(t.clone());
            }
            continue;
        }
        // Both sides made the same change: nothing to do.
        if meeting.len() == 1 && h_ours[meeting[0]] == *t {
            continue;
        }
        // A block that only goes away: its lines that `ours` did not change go.
        if loose && t.lines.is_empty() {
            let mut at = t.start;
            let changed = meeting.iter().map(|&i| (h_ours[i].start, h_ours[i].end));
            for (start, end) in changed.chain([(t.end, t.end)]) {
                if at < start.min(t.end) {
                    keep.push(Hunk {
                        start: at,
                        end: start.min(t.end),
                        lines: Vec::new(),
                    });
                }
                at = at.max(end);
            }
            continue;
        }
        let mut start = t.start;
        let mut end = t.end;
        let mut changed = (usize::MAX, 0);
        for &i in &meeting {
            start = start.min(h_ours[i].start);
            end = end.max(h_ours[i].end);
            changed = (changed.0.min(ours_at[i].0), changed.1.max(ours_at[i].1));
        }
        let from = usize::try_from(i64::try_from(start).unwrap_or(0) + delta_upto(start, true))
            .unwrap_or(0);
        let to =
            usize::try_from(i64::try_from(end).unwrap_or(0) + delta_upto(end, false)).unwrap_or(0);
        conflicts.push(Conflict {
            base: (start, end),
            ours: (from, to.max(from)),
            changed,
        });
    }
    // Walk the base once, taking each hunk of `ours` and each kept hunk of `theirs` in order.
    let mut all: Vec<(&Hunk, bool)> = h_ours.iter().map(|h| (h, true)).collect();
    all.extend(keep.iter().map(|h| (h, false)));
    all.sort_by_key(|(h, ours)| (h.start, h.end, !*ours));
    let mut text = String::with_capacity(ours.len());
    let mut at = 0;
    for (h, _) in &all {
        for line in &base_lines[at.min(h.start)..h.start] {
            text.push_str(line);
        }
        for line in &h.lines {
            text.push_str(line);
        }
        at = h.end;
    }
    for line in &base_lines[at.min(base_lines.len())..] {
        text.push_str(line);
    }
    Merged {
        text,
        applied: keep.len(),
        conflicts,
    }
}

/// `1-based` line numbers of a range of `start..end`, as the first and last line.
pub fn line_range(start: usize, end: usize) -> (usize, usize) {
    (start + 1, end.max(start + 1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn lines(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("line {i}\n")).collect()
    }

    /// One change at base index `at`.
    #[derive(Debug, Clone)]
    enum Change {
        Replace(String),
        Delete,
        InsertAfter(String),
    }

    fn apply(base: &[String], changes: &[(usize, Change)]) -> Vec<String> {
        let mut out = Vec::new();
        for (i, line) in base.iter().enumerate() {
            match changes.iter().find(|(at, _)| *at == i) {
                Some((_, Change::Replace(text))) => out.push(text.clone()),
                Some((_, Change::Delete)) => {}
                Some((_, Change::InsertAfter(text))) => {
                    out.push(line.clone());
                    out.push(text.clone());
                }
                None => out.push(line.clone()),
            }
        }
        out
    }

    fn change(kind: u8, tag: &str, at: usize) -> Change {
        match kind % 3 {
            0 => Change::Replace(format!("{tag} replaces {at}\n")),
            1 => Change::Delete,
            _ => Change::InsertAfter(format!("{tag} inserts after {at}\n")),
        }
    }

    proptest! {
        /// RV1: a random base, an edit E, then unrelated later edits; reverting E gives the later
        /// edits applied to the text before E.
        #[test]
        fn reverting_an_edit_leaves_unrelated_later_edits(
            size in 12usize..40,
            seeds in proptest::collection::vec((0u8..3, any::<bool>(), 3usize..6), 2..7),
        ) {
            let base = lines(size);
            // Positions at least 3 apart, each given to the edit or to the later edits.
            let mut at = 1;
            let mut e = Vec::new();
            let mut later = Vec::new();
            for (kind, mine, gap) in seeds {
                if at >= size - 1 { break; }
                if mine { e.push((at, change(kind, "E", at))); } else { later.push((at, change(kind, "S", at))); }
                at += gap;
            }
            prop_assume!(!e.is_empty());
            let before: String = base.concat();
            let after_e: String = apply(&base, &e).concat();
            // The later edits are made on the text E left, at the same base positions.
            let after_e_lines = apply(&base, &e);
            let mut map = Vec::new();
            // Position of each base line in the text E left.
            let mut position = 0;
            for (i, _) in base.iter().enumerate() {
                match e.iter().find(|(a, _)| *a == i) {
                    Some((_, Change::Delete)) => map.push(None),
                    Some((_, Change::InsertAfter(_))) => { map.push(Some(position)); position += 2; }
                    _ => { map.push(Some(position)); position += 1; }
                }
            }
            let mut mapped = Vec::new();
            for (i, c) in &later {
                if let Some(p) = map[*i] { mapped.push((p, c.clone())); }
            }
            let current: String = apply(&after_e_lines, &mapped).concat();
            let expected: String = apply(&base, &later.iter().filter(|(i, _)| map[*i].is_some()).cloned().collect::<Vec<_>>()).concat();
            let merged = merge3(&after_e, &current, &before);
            prop_assert!(merged.conflicts.is_empty(), "{:?}", merged.conflicts);
            prop_assert_eq!(merged.text, expected);
        }
    }

    /// The text before and after each unbroken stretch of the scope's own steps, and the last text.
    /// `steps` are changes of `base` in the order they were made, each with whether it is the
    /// scope's own.
    fn stretches_of(
        base: &[String],
        steps: &[(bool, usize, Change)],
    ) -> (Vec<(String, String)>, String) {
        let mut done: Vec<(usize, Change)> = Vec::new();
        let mut text: String = base.concat();
        let mut out: Vec<(String, String)> = Vec::new();
        let mut open = false;
        for (own, at, change) in steps {
            done.push((*at, change.clone()));
            let next: String = apply(base, &done).concat();
            if *own {
                match out.last_mut() {
                    Some(last) if open => last.1 = next.clone(),
                    _ => out.push((text, next.clone())),
                }
            }
            open = *own;
            text = next;
        }
        (out, text)
    }

    proptest! {
        /// RV18: a scope and others change a file in turns, on lines apart from each other;
        /// undoing the scope gives what the others did to the first text, and nothing else.
        #[test]
        fn undoing_a_scope_leaves_what_others_did_in_between(
            size in 12usize..60,
            seeds in proptest::collection::vec((0u8..3, any::<bool>(), 3usize..6, any::<u16>()), 2..10),
        ) {
            let base = lines(size);
            let mut at = 1;
            let mut steps: Vec<(u16, bool, usize, Change)> = Vec::new();
            for (kind, own, gap, order) in seeds {
                if at >= size - 1 { break; }
                steps.push((order, own, at, change(kind, if own { "OWN" } else { "OTHER" }, at)));
                at += gap;
            }
            // The order they are made in is not the order of their lines.
            steps.sort_by_key(|s| s.0);
            let steps: Vec<(bool, usize, Change)> =
                steps.into_iter().map(|(_, own, at, c)| (own, at, c)).collect();
            let (stretches, now) = stretches_of(&base, &steps);
            let others: Vec<(usize, Change)> =
                steps.iter().filter(|s| !s.0).map(|s| (s.1, s.2.clone())).collect();
            let expected: String = apply(&base, &others).concat();
            let undone = undo(&stretches, &now);
            prop_assert!(undone.clash.is_none(), "{:?}", undone.clash);
            prop_assert_eq!(&undone.text, &expected);
            prop_assert_eq!(undone.applied, steps.iter().filter(|s| s.0).count());
            prop_assert_eq!(without_own(&stretches, &now), expected);
        }
    }

    /// Lines `1` to `n`, some of them replaced.
    fn numbered(n: usize, over: &[(usize, &str)]) -> String {
        (1..=n)
            .map(|i| match over.iter().find(|(at, _)| *at == i) {
                Some((_, text)) => format!("{text}\n"),
                None => format!("{i}\n"),
            })
            .collect()
    }

    #[test]
    fn a_change_in_between_on_the_same_line_is_a_clash_of_the_older_stretch() {
        let stretches = [
            (numbered(9, &[]), numbered(9, &[(5, "A1"), (8, "A1")])),
            (
                numbered(9, &[(5, "P"), (8, "A1")]),
                numbered(9, &[(5, "A2"), (8, "A1")]),
            ),
        ];
        let undone = undo(
            &stretches,
            &numbered(9, &[(2, "LATER"), (5, "A2"), (8, "A1")]),
        );
        let clash = undone.clash.unwrap();
        assert_eq!(clash.stretch, 0);
        assert_eq!(clash.conflict.changed, (4, 5));
        // The newer stretch is undone where the clash is seen, and the rest of the older one too.
        assert_eq!(
            clash.text,
            numbered(9, &[(2, "LATER"), (5, "P"), (8, "A1")])
        );
        assert_eq!(undone.applied, 2);
        assert_eq!(undone.text, numbered(9, &[(2, "LATER"), (5, "P")]));
    }

    #[test]
    fn a_scope_is_shown_without_the_lines_of_others_in_a_block_it_wrote() {
        // The scope wrote the file, somebody changed line 3 and added a line, the scope went on.
        let created = numbered(6, &[]);
        let theirs = numbered(6, &[(3, "OTHER"), (5, "5\nADDED")]);
        let head = numbered(6, &[(3, "OTHER"), (5, "5\nADDED"), (6, "MORE")]);
        let stretches = [(String::new(), created), (theirs, head.clone())];
        assert_eq!(without_own(&stretches, &head), "OTHER\nADDED\n");
        // A revert does not take the file apart like that: it meets somebody else's lines.
        assert_eq!(undo(&stretches, &head).clash.unwrap().stretch, 0);
        // Lines that only touch are told apart as well.
        let touching = [
            (numbered(4, &[]), numbered(4, &[(2, "OWN")])),
            (
                numbered(4, &[(2, "OWN"), (3, "OTHER")]),
                numbered(4, &[(2, "OWN"), (3, "OTHER"), (4, "OWN")]),
            ),
        ];
        assert_eq!(
            without_own(&touching, &touching[1].1),
            numbered(4, &[(3, "OTHER")])
        );
    }

    #[test]
    fn lines_are_followed_into_a_text_that_changed() {
        let old = numbered(9, &[]);
        // Two lines before them.
        let shifted = numbered(9, &[(1, "a\nb\n1")]);
        assert_eq!(follow(&old, &shifted, (4, 6)), (6, 8));
        // Replaced by more lines, and gone.
        assert_eq!(
            follow(&old, &numbered(9, &[(5, "x\ny\nz")]), (4, 5)),
            (4, 7)
        );
        let gone: String = numbered(9, &[]).replace("5\n", "");
        assert_eq!(follow(&old, &gone, (4, 5)), (4, 4));
        assert_eq!(follow(&old, &old, (2, 4)), (2, 4));
    }

    #[test]
    fn an_overlapping_later_edit_is_a_conflict_with_its_range() {
        // RV2: E added lines 3-4; a later edit changed line 4.
        let before = "a\nb\nc\nd\ne\nf\n";
        let after_e = "a\nb\nc\nE1\nE2\nd\ne\nf\n";
        let now = "a\nb\nc\nE1\nMINE\nd\ne\nf\n";
        let merged = merge3(after_e, now, before);
        assert_eq!(merged.applied, 0);
        assert_eq!(merged.conflicts.len(), 1);
        let conflict = &merged.conflicts[0];
        assert_eq!(conflict.base, (3, 5));
        // Line 5 of the current text (index 4) is the one changed since.
        assert_eq!(conflict.changed, (4, 5));
        assert_eq!(conflict.ours, (3, 5));
        assert_eq!(merged.text, now);
    }

    #[test]
    fn a_touching_later_edit_is_a_conflict() {
        let before = "a\nb\nc\n";
        let after_e = "a\nX\nc\n";
        // The later edit changes the next line: adjacent hunks.
        let now = "a\nX\nY\n";
        let merged = merge3(after_e, now, before);
        assert_eq!(merged.conflicts.len(), 1);
    }

    #[test]
    fn the_same_change_on_both_sides_is_not_a_conflict() {
        let before = "a\nb\nc\n";
        let after_e = "a\nX\nc\n";
        let merged = merge3(after_e, before, before);
        assert!(merged.conflicts.is_empty());
        assert_eq!(merged.text, before);
    }

    #[test]
    fn a_missing_final_newline_survives() {
        let before = "a\nb";
        let after_e = "a\nb\nc";
        let now = "z\na\nb\nc";
        let merged = merge3(after_e, now, before);
        assert!(merged.conflicts.is_empty(), "{:?}", merged.conflicts);
        assert_eq!(merged.text, "z\na\nb");
    }

    #[test]
    fn non_conflicting_hunks_are_applied_beside_a_conflict() {
        let before = "1\n2\n3\n4\n5\n6\n7\n8\n";
        let after_e = "1\nA\n3\n4\n5\n6\nB\n8\n";
        let now = "1\nA\nMINE\n4\n5\n6\nB\n8\n";
        let merged = merge3(after_e, now, before);
        assert_eq!(merged.conflicts.len(), 1);
        assert_eq!(merged.applied, 1);
        assert_eq!(merged.text, "1\nA\nMINE\n4\n5\n6\n7\n8\n");
    }
}
