//! What each edit of a file changed, for the detail of the Changes tab (docs/extension.md section
//! 13.1): the diff of the edit alone, so that the person sees what `Revert this edit` takes away.
use super::{
    data::{self, internal, text_of},
    view::ChangeEdit,
};
use crate::api::ApiResult;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Value, json};
use similar::{Algorithm, ChangeTag, DiffOp, capture_diff_slices_deadline, group_diff_ops};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

/// The unchanged lines shown around a change, as `extension/webview/changes/diff.ts` shows them.
const CONTEXT: usize = 2;
/// The lines of one edit's diff that are sent.
const EDIT_LINES: usize = 1000;
/// The JSON of all diffs of a file together, so that the reply stays far below the frame limit
/// beside the file's two texts. The newest edits come first.
const FILE_BYTES: usize = 3 * 1024 * 1024;
/// How long the diff of one edit may take before it gets coarser.
const WITHIN: Duration = Duration::from_millis(150);

#[derive(Serialize)]
struct Line<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    /// In the file before the edit for a removed line, after it for the others.
    line: usize,
    text: &'a str,
}

#[derive(Serialize)]
struct Hunk<'a> {
    start: usize,
    end: usize,
    lines: Vec<Line<'a>>,
}

/// The bytes a text takes as a JSON string.
pub(crate) fn json_len(text: &str) -> usize {
    let escaped = |b: u8| match b {
        b'"' | b'\\' | b'\n' | b'\r' | b'\t' | 0x08 | 0x0c => 2,
        0..=0x1f => 6,
        _ => 1,
    };
    2 + text.bytes().map(escaped).sum::<usize>()
}

/// Lines without their ends: a change of line ends alone shows no line, as in the tab's diff.
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n')
        .map(|l| {
            let l = l.strip_suffix('\n').unwrap_or(l);
            l.strip_suffix('\r').unwrap_or(l)
        })
        .collect()
}

/// `{ hunks, more }`: the diff from `before` to `after`, and how many of its lines `EDIT_LINES`
/// and `left` leave out.
fn diff(before: &str, after: &str, left: &mut usize) -> Value {
    let (old, new) = (lines(before), lines(after));
    let ops =
        capture_diff_slices_deadline(Algorithm::Myers, &old, &new, Some(Instant::now() + WITHIN));
    let mut hunks: Vec<Hunk<'_>> = Vec::new();
    let (mut sent, mut more) = (0, 0);
    for group in group_diff_ops(ops, CONTEXT) {
        let mut hunk: Vec<Line<'_>> = Vec::new();
        for change in group
            .iter()
            .flat_map(|op: &DiffOp| op.iter_changes(&old, &new))
        {
            let (kind, index) = match change.tag() {
                ChangeTag::Delete => ("del", change.old_index()),
                ChangeTag::Insert => ("add", change.new_index()),
                ChangeTag::Equal => ("ctx", change.new_index()),
            };
            let text = change.value();
            // The words around the text of a line in the JSON.
            let bytes = json_len(text) + 40;
            if more > 0 || sent == EDIT_LINES || bytes > *left {
                more += 1;
                continue;
            }
            *left -= bytes;
            sent += 1;
            hunk.push(Line {
                kind,
                line: index.unwrap_or(0) + 1,
                text,
            });
        }
        if let (Some(first), Some(last)) = (hunk.first(), hunk.last()) {
            hunks.push(Hunk {
                start: first.line,
                end: first.line.max(last.line),
                lines: hunk,
            });
        }
    }
    json!({ "hunks": hunks, "more": more })
}

/// Gives every edit its own diff, null where the text before or after it is not stored.
pub(super) fn add_diffs(
    c: &Connection,
    workspace: &str,
    edits: &mut [ChangeEdit],
) -> ApiResult<()> {
    let mut left = FILE_BYTES;
    for edit in edits.iter_mut().rev() {
        let change = data::change_by(c, workspace, edit.event, edit.version).map_err(internal)?;
        let texts = match change {
            None => None,
            Some((before, after)) => {
                let before = match &before {
                    Some(v) => text_of(c, v).map_err(internal)?,
                    None => Some(String::new()),
                };
                before.zip(text_of(c, &after).map_err(internal)?)
            }
        };
        edit.diff = Some(texts.map_or(Value::Null, |(before, after)| {
            diff(&before, &after, &mut left)
        }));
    }
    Ok(())
}

/// The unchanged lines around a change in the diff of the session window (section 6.4).
const PATCH_CONTEXT: usize = 1;
/// The bytes of that diff.
pub(crate) const PATCH_BYTES: usize = 64 * 1024;
/// The diffs kept in memory, and their bytes: a session is read again at each of its events and a
/// list of sessions at each open, and mostly the edit they work on is the same one.
const KEPT: usize = 512;
const KEPT_BYTES: usize = 4 * 1024 * 1024;

/// What one edit changed as a unified diff without file headers, and how many of its lines
/// `PATCH_BYTES` leaves out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Patch {
    pub text: Arc<str>,
    pub more: usize,
    /// The first and the last changed line in the file as the edit left it, also when lines are
    /// left out: where lines were only taken away, the line that stands there now. `None` for a
    /// file with no line and for a patch that names no place.
    pub span: Option<(usize, usize)>,
}

/// A diff by the contents before and after it: equal contents have equal diffs, in any journal.
type Kept = VecDeque<((String, String), Patch)>;
static PATCHES: Mutex<Kept> = Mutex::new(VecDeque::new());

/// `@@ -2,3 +2,3 @@`. A side without lines names the line before it, as git writes it.
fn hunk_head(old: (usize, usize), new: (usize, usize)) -> String {
    let side = |(start, len): (usize, usize)| format!("{},{len}", start + usize::from(len > 0));
    format!("@@ -{} +{} @@\n", side(old), side(new))
}

/// The diff from `before` to `after`, up to `limit` bytes: whole lines, and each head counts the
/// lines that are there.
fn unified(before: &str, after: &str, limit: usize) -> Patch {
    let (old, new) = (lines(before), lines(after));
    let ops =
        capture_diff_slices_deadline(Algorithm::Myers, &old, &new, Some(Instant::now() + WITHIN));
    let mut text = String::new();
    let mut more = 0;
    let (mut inserted, mut taken) = (None, None);
    let widen = |span: Option<(usize, usize)>, line: usize| {
        Some(span.map_or((line, line), |(from, to)| (from.min(line), to.max(line))))
    };
    for group in group_diff_ops(ops, PATCH_CONTEXT) {
        let Some(first) = group.first() else { continue };
        let (from, to) = (first.old_range().start, first.new_range().start);
        // The longest head this hunk can have, so that the text stays within the limit.
        let room =
            limit.saturating_sub(text.len() + hunk_head((from, old.len()), (to, new.len())).len());
        let mut body = String::new();
        let (mut removed, mut added) = (0, 0);
        let mut place = to;
        for change in group.iter().flat_map(|op| op.iter_changes(&old, &new)) {
            let line = change.value();
            match change.tag() {
                ChangeTag::Delete => taken = widen(taken, (place + 1).min(new.len())),
                ChangeTag::Insert => inserted = widen(inserted, place + 1),
                ChangeTag::Equal => {}
            }
            place += usize::from(change.tag() != ChangeTag::Delete);
            if more > 0 || body.len() + line.len() + 2 > room {
                more += 1;
                continue;
            }
            let sign = match change.tag() {
                ChangeTag::Delete => '-',
                ChangeTag::Insert => '+',
                ChangeTag::Equal => ' ',
            };
            removed += usize::from(sign != '+');
            added += usize::from(sign != '-');
            body.push(sign);
            body.push_str(line);
            body.push('\n');
        }
        if !body.is_empty() {
            text.push_str(&hunk_head((from, removed), (to, added)));
            text.push_str(&body);
        }
    }
    Patch {
        text: text.into(),
        more,
        span: inserted.or(taken).filter(|_| !new.is_empty()),
    }
}

/// The diff of the edit `event` with this detail: its version against the one before. `None` where
/// the text before or after it is not stored (binary, not UTF-8, above 2 MiB, or a file that may
/// have been there and that LEMON had not seen: `data::found`) and for an edit without a version. It
/// is computed when it is read; the journal holds the versions.
pub(crate) fn patch_of(
    c: &Connection,
    workspace: &str,
    event: i64,
    edit: &Value,
) -> anyhow::Result<Option<Patch>> {
    let change = data::change_by(c, workspace, event, edit["version"].as_i64())?;
    let Some((before, after)) = change else {
        return Ok(None);
    };
    let key = (
        before
            .as_ref()
            .map_or_else(data::empty_hash, |v| v.hash.clone()),
        after.hash.clone(),
    );
    let kept = || PATCHES.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((_, patch)) = kept().iter().find(|(k, _)| *k == key) {
        return Ok(Some(patch.clone()));
    }
    let before = match &before {
        Some(v) => text_of(c, v)?,
        None => Some(String::new()),
    };
    let Some((before, after)) = before.zip(text_of(c, &after)?) else {
        return Ok(None);
    };
    let patch = unified(&before, &after, PATCH_BYTES);
    let mut kept = kept();
    kept.push_front((key, patch.clone()));
    let bytes = |kept: &Kept| kept.iter().map(|(_, p)| p.text.len()).sum::<usize>();
    while kept.len() > KEPT || bytes(&kept) > KEPT_BYTES {
        kept.pop_back();
    }
    Ok(Some(patch))
}

/// The first lines of a patch an imported edit holds, up to `PATCH_BYTES`.
pub(crate) fn within(patch: &str) -> Patch {
    let mut end = 0;
    let mut more = 0;
    for line in patch.split_inclusive('\n') {
        if more > 0 || end + line.len() > PATCH_BYTES {
            more += 1;
        } else {
            end += line.len();
        }
    }
    Patch {
        text: patch[..end].into(),
        more,
        span: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn all(before: &str, after: &str) -> Value {
        diff(before, after, &mut usize::MAX.clone())
    }

    #[test]
    fn line_ends_alone_are_no_change_and_a_missing_last_one_neither() {
        assert_eq!(
            all("a\nb\n", "a\r\nb\r\n"),
            json!({ "hunks": [], "more": 0 })
        );
        assert_eq!(all("a\nb", "a\nb\n"), json!({ "hunks": [], "more": 0 }));
        assert_eq!(all("", ""), json!({ "hunks": [], "more": 0 }));
    }

    #[test]
    fn a_text_takes_the_bytes_its_json_takes() {
        for text in ["", "plain", "\"q\" \\ \t\r\n", "\u{1}\u{8}\u{c}", "줄 é"] {
            assert_eq!(json_len(text), json!(text).to_string().len(), "{text:?}");
        }
    }

    #[test]
    fn a_patch_has_one_line_around_each_change_and_heads_as_git_writes_them() {
        let text = |before: &str, after: &str| unified(before, after, PATCH_BYTES).text.to_string();
        assert_eq!(
            text("a\nb\nc\nd\n", "a\nb\nC\nd\n"),
            "@@ -2,3 +2,3 @@\n b\n-c\n+C\n d\n"
        );
        assert_eq!(text("", "a\n"), "@@ -0,0 +1,1 @@\n+a\n");
        assert_eq!(text("a\n", ""), "@@ -1,1 +0,0 @@\n-a\n");
        assert_eq!(text("a\n", "a\r\n"), "");
        assert_eq!(text("a\n", "a\nb\n"), "@@ -1,1 +1,2 @@\n a\n+b\n");
        // Two changes with two lines between them keep one line each and are two places.
        assert_eq!(
            text("a\nb\nc\nd\ne\n", "A\nb\nc\nd\nE\n"),
            "@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -4,2 +4,2 @@\n d\n-e\n+E\n"
        );
    }

    #[test]
    fn a_patch_says_which_lines_of_the_file_changed() {
        let span = |before: &str, after: &str| unified(before, after, PATCH_BYTES).span;
        assert_eq!(span("a\nb\nc\nd\n", "a\nB\nC\nd\n"), Some((2, 3)));
        assert_eq!(span("", "a\nb\n"), Some((1, 2)));
        assert_eq!(span("a\nb\nc\nd\ne\n", "A\nb\nc\nd\nE\n"), Some((1, 5)));
        // Lines taken away: the line that stands there now, at the end the last one.
        assert_eq!(span("a\nb\nc\n", "a\nc\n"), Some((2, 2)));
        assert_eq!(span("a\nb\nc\n", "a\n"), Some((1, 1)));
        assert_eq!(span("a\n", ""), None);
        assert_eq!(span("a\n", "a\r\n"), None);
        // Also of the lines that are left out.
        assert_eq!(unified("", "a\nb\nc\n", 0).span, Some((1, 3)));
    }

    #[test]
    fn an_imported_patch_is_cut_at_a_line() {
        assert_eq!(within("-a\n+b\n").more, 0);
        assert_eq!(&*within("-a\n+b").text, "-a\n+b");
        let long = format!("+{}\n", "x".repeat(1000)).repeat(100);
        let cut = within(&long);
        assert!(cut.text.len() <= PATCH_BYTES && cut.text.ends_with('\n'));
        assert_eq!(cut.text.lines().count() + cut.more, 100);
    }

    proptest! {
        /// A patch stays within its limit, its heads count its lines, and what is not in it is
        /// counted.
        #[test]
        fn a_patch_is_never_longer_than_its_limit(
            before in proptest::collection::vec("[ab]{0,6}", 0..30),
            after in proptest::collection::vec("[ab]{0,6}", 0..30),
            limit in 0_usize..200,
        ) {
            let (before, after) = (before.join("\n"), after.join("\n"));
            let whole = unified(&before, &after, usize::MAX);
            let cut = unified(&before, &after, limit);
            prop_assert!(cut.text.len() <= limit);
            prop_assert_eq!(whole.more, 0);
            let body = |p: &Patch| p.text.lines().filter(|l| !l.starts_with("@@ ")).count();
            prop_assert_eq!(body(&cut) + cut.more, body(&whole));
            let mut counts = Vec::new();
            for line in cut.text.lines() {
                if let Some(head) = line.strip_prefix("@@ -") {
                    let numbers: Vec<usize> = head.trim_end_matches(" @@").split([',', ' ', '+'])
                        .filter(|n| !n.is_empty()).map(|n| n.parse().unwrap()).collect();
                    counts.push((numbers[1], numbers[3]));
                } else {
                    let left = counts.last_mut().unwrap();
                    left.0 -= usize::from(!line.starts_with('+'));
                    left.1 -= usize::from(!line.starts_with('-'));
                }
            }
            prop_assert!(counts.iter().all(|left| *left == (0, 0)), "{}", cut.text);
        }

        /// The lines of the diff that are not removed are the text after the edit where the
        /// diff says they are, and the ones that are not added the text before it.
        #[test]
        fn the_lines_are_where_the_diff_says(
            before in proptest::collection::vec("[abc]", 0..30),
            after in proptest::collection::vec("[abc]", 0..30),
        ) {
            let text = |lines: &[String]| -> String {
                lines.iter().map(|l| format!("{l}\n")).collect()
            };
            let found = all(&text(&before), &text(&after));
            let (mut added, mut removed) = (0, 0);
            for line in found["hunks"].as_array().unwrap().iter()
                .flat_map(|h| h["lines"].as_array().unwrap())
            {
                let at = line["line"].as_u64().unwrap() as usize - 1;
                let of = if line["type"] == "del" { &before } else { &after };
                prop_assert_eq!(line["text"].as_str().unwrap(), &of[at]);
                added += usize::from(line["type"] == "add");
                removed += usize::from(line["type"] == "del");
            }
            prop_assert_eq!(before.len() + added, after.len() + removed);
            prop_assert_eq!(added == 0 && removed == 0, before == after);
        }
    }
}
