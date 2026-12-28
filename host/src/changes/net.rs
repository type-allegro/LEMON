//! What several edits made of a file, all together: the change from before the first of them to after
//! the last (docs/desktop.md section 12.7). `app.changes` and the scope of a task both count here, so
//! a file has the same numbers in the list, in the lines and in what an undo takes back.
use super::{
    data::{self, Edit, Found, Stretch, Ver, text_of},
    view::status_of,
};
use crate::revert::merge;
use anyhow::Result;
use rusqlite::Connection;
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::{
    collections::HashMap,
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

/// How long the lines of one file are compared before the count gets coarser.
const WITHIN: Duration = Duration::from_millis(150);
/// How many counts are kept.
const KEPT: usize = 20_000;

/// The lines a change added and removed, `None` for a file that ended as it began.
pub(crate) type Lines = Option<(i64, i64)>;

/// What was counted, by the hashes of the texts. The page asks after every edit of an agent, and one
/// file is another one then.
static COUNTED: Mutex<Option<HashMap<String, Lines>>> = Mutex::new(None);

/// The count kept under `name`.
pub(crate) fn kept(name: &str) -> Option<Lines> {
    let counted = COUNTED.lock().unwrap_or_else(PoisonError::into_inner);
    counted.as_ref()?.get(name).copied()
}

pub(crate) fn keep(name: String, lines: Lines) -> Lines {
    let mut counted = COUNTED.lock().unwrap_or_else(PoisonError::into_inner);
    let counted = counted.get_or_insert_default();
    if counted.len() >= KEPT {
        counted.clear();
    }
    counted.insert(name, lines);
    lines
}

/// The lines of a change, or the texts it takes to count them. They are compared with the journal
/// free (section 17.1).
#[derive(Debug)]
pub(crate) enum Count {
    Known(Lines),
    Texts {
        name: String,
        /// Before and after each unbroken stretch of the change, the last one the newest.
        own: Vec<(String, String)>,
    },
}

impl Count {
    pub(crate) fn done(self) -> Lines {
        match self {
            Count::Known(lines) => lines,
            Count::Texts { name, own } => {
                let lines = own_change(&own).map(|(base, head)| counts(&base, &head));
                keep(name, lines)
            }
        }
    }
}

/// The texts before and after what `own` made of a file, without what others did in between, and
/// `None` when it ended as it began.
pub(crate) fn own_change(own: &[(String, String)]) -> Option<(String, String)> {
    let (first, rest) = own.split_first()?;
    let Some((_, head)) = rest.last() else {
        return Some(first.clone());
    };
    let base = merge::without_own(own, head);
    if base != *head {
        return Some((base, head.clone()));
    }
    // Lines of it can still be there where somebody else changed a part of the same place: an undo of
    // some lines leaves just those. Then it is what the stretches make of the first text.
    let mut made = first.1.clone();
    for (before, after) in rest {
        let next = merge::merge3(before, &made, after);
        if !next.conflicts.is_empty() {
            return None;
        }
        made = next.text;
    }
    (made != first.0).then(|| (first.0.clone(), made))
}

/// Lines added and removed between two texts.
pub(crate) fn counts(old: &str, new: &str) -> (i64, i64) {
    let a: Vec<&str> = old.split_inclusive('\n').collect();
    let b: Vec<&str> = new.split_inclusive('\n').collect();
    let until = Instant::now() + WITHIN;
    let (mut added, mut removed) = (0, 0);
    for op in capture_diff_slices_deadline(Algorithm::Myers, &a, &b, Some(until)) {
        let (gone, come) = match op {
            DiffOp::Equal { .. } => (0, 0),
            DiffOp::Delete { old_len, .. } => (old_len, 0),
            DiffOp::Insert { new_len, .. } => (0, new_len),
            DiffOp::Replace {
                old_len, new_len, ..
            } => (old_len, new_len),
        };
        removed += i64::try_from(gone).unwrap_or(i64::MAX);
        added += i64::try_from(come).unwrap_or(i64::MAX);
    }
    (added, removed)
}

/// What some edits made of a file.
#[derive(Debug)]
pub(crate) struct Net {
    pub status: &'static str,
    pub count: Count,
    /// The version before the first of them and the one the last of them left, where both are stored.
    pub ends: Option<(Option<i64>, i64)>,
    /// A revert took all of them back.
    pub back: bool,
}

/// What a path held before the first of `edits`, by the rule the revert plan uses
/// (docs/extension.md section 13.5), and what the last of them left.
pub(crate) fn ends_of(
    c: &Connection,
    workspace: &str,
    edits: &[Edit],
) -> Result<(Found, Option<Ver>)> {
    let (Some(first), Some(last)) = (edits.first(), edits.last()) else {
        return Ok((Found::Unknown, None));
    };
    let head = match last.version {
        Some(id) => data::version(c, workspace, id)?,
        None => None,
    };
    let base = match data::change_of(c, workspace, first)? {
        Some((Some(before), _)) => Found::File(before),
        Some((None, _)) => Found::Nothing,
        None if data::says_new(c, Some(first.event))? => Found::Nothing,
        None => Found::Unknown,
    };
    Ok((base, head))
}

/// The change of `edits`, all of one file, of which `left` are still in it.
pub(crate) fn read(c: &Connection, workspace: &str, edits: &[Edit], left: &[Edit]) -> Result<Net> {
    let mut own = Some(Vec::new());
    for edit in left {
        let change = data::change_of(c, workspace, edit)?;
        own = own.zip(change).map(|(mut all, change)| {
            all.push(change);
            all
        });
    }
    let own = own.map(data::stretches);
    of(c, workspace, edits, left, own.as_deref())
}

/// `read` with the unbroken stretches of the edits that are left, `None` when one of them has no
/// stored version.
pub(crate) fn of(
    c: &Connection,
    workspace: &str,
    edits: &[Edit],
    left: &[Edit],
    own: Option<&[Stretch]>,
) -> Result<Net> {
    let whole = |count| -> Result<Net> {
        let (base, head) = ends_of(c, workspace, edits)?;
        Ok(Net {
            status: status_of(&base, head.as_ref()),
            count,
            ends: None,
            back: left.is_empty(),
        })
    };
    if left.is_empty() {
        return whole(Count::Known(Some((0, 0))));
    }
    let Some(own) = own else {
        // Nobody stored the texts: what each edit said of itself.
        let sum = |of: fn(&Edit) -> i64| left.iter().map(of).sum();
        return whole(Count::Known(Some((sum(|e| e.added), sum(|e| e.removed)))));
    };
    let (Some(first), Some(last)) = (own.first(), own.last()) else {
        return whole(Count::Known(None));
    };
    let base = first.before.clone().map_or(Found::Nothing, Found::File);
    Ok(Net {
        status: status_of(&base, Some(&last.after)),
        count: count(c, own)?,
        ends: Some((first.before.as_ref().map(|v| v.id), last.after.id)),
        back: false,
    })
}

fn count(c: &Connection, own: &[Stretch]) -> Result<Count> {
    let hash = |v: &Option<Ver>| v.as_ref().map_or_else(data::empty_hash, |v| v.hash.clone());
    let names: Vec<String> = own
        .iter()
        .map(|s| format!("{}>{}", hash(&s.before), s.after.hash))
        .collect();
    let name = names.join("|");
    if let Some(lines) = kept(&name) {
        return Ok(Count::Known(lines));
    }
    let mut texts = Vec::with_capacity(own.len());
    for stretch in own {
        let before = match &stretch.before {
            Some(v) => text_of(c, v)?,
            None => Some(String::new()),
        };
        // A file that is no text, or a large one, has no lines.
        let (Some(before), Some(after)) = (before, text_of(c, &stretch.after)?) else {
            return Ok(Count::Known(keep(name, Some((0, 0)))));
        };
        texts.push((before, after));
    }
    Ok(Count::Texts { name, own: texts })
}
