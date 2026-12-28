//! What a file was before and after an edit that a transcript tells (docs/desktop.md section 6.4). In
//! the extension a hook captures both texts. Here the file is read as soon as the finished edit is
//! met, and what it does not hold any more comes from what the agent reported.
use super::{
    Kept,
    confidence::{self, Exact},
    model::Version,
    record::capture,
    rows::{self, VERSION_COLUMNS, blob_text, next_seq, sha256, version_row},
    scan::patched,
    sources, text,
};
use crate::journal::SpoolFile;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{fs, path::Path, time::UNIX_EPOCH};

/// A finished edit as the agent's record tells it.
pub(crate) struct Finished<'a> {
    pub workspace: &'a str,
    pub tree: &'a str,
    /// Its path in the tree, and on disk.
    pub rel: &'a str,
    pub path: &'a Path,
    /// When its result was written.
    pub at: i64,
    pub change: Change<'a>,
    /// What the file was before, where the record holds it whole.
    pub before: Option<&'a SpoolFile>,
}

/// What an edit put into the file, as far as the record says it.
#[derive(Clone, Copy, Default)]
pub(crate) struct Change<'a> {
    /// The whole text after it.
    pub whole: Option<&'a str>,
    /// Unified diffs, or the lines around the change: each says the same change in its own way.
    pub parts: &'a [String],
}

/// How the text after an edit is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum How {
    /// The file held what the edit left.
    Read,
    /// The file had changed again: the text is what the agent reported.
    Rebuilt,
    /// Nobody wrote the file after the edit, and it holds another text than the one reported: a
    /// program that formats it ran with the edit.
    Altered,
}

/// A file around an edit. `before` is `None` where the newest version stands or nobody knows.
pub(crate) struct Around {
    pub before: Option<SpoolFile>,
    pub after: SpoolFile,
    pub how: How,
}

/// A text the file may have had before the edit.
struct Before {
    text: String,
    missing: bool,
}

/// Agents report most texts with LF, and a whole text as they wrote it; a checkout can hold CR LF. The
/// texts are compared with LF and stored as the file has them.
struct Endings {
    crlf: bool,
}

impl Endings {
    fn plain(&self, text: &str) -> String {
        match self.crlf {
            true => text.replace("\r\n", "\n"),
            false => text.to_owned(),
        }
    }

    fn file(&self, path: &Path, text: &str) -> SpoolFile {
        let text = match self.crlf {
            true => self.plain(text).replace('\n', "\r\n"),
            false => text.to_owned(),
        };
        SpoolFile {
            path: path.to_string_lossy().into_owned(),
            size: Some(text.len() as u64),
            hash: Some(sha256(text.as_bytes())),
            text: Some(text),
        }
    }
}

fn no_file(path: &Path) -> SpoolFile {
    SpoolFile {
        path: path.to_string_lossy().into_owned(),
        text: None,
        hash: None,
        size: None,
    }
}

/// When the file was written last (Unix ms).
pub(super) fn written(path: &Path) -> Option<i64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let since = modified.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis()).ok()
}

/// The text `change` makes of `before`, when it fits there.
fn made(change: Change<'_>, before: &str) -> Vec<String> {
    match change.whole {
        Some(whole) => vec![whole.to_owned()],
        None => fitting(change.parts, |patch| patched(before, patch)),
    }
}

/// What the first of `parts` that fits gives.
fn fitting(parts: &[String], of: impl Fn(&str) -> Vec<String>) -> Vec<String> {
    let texts = parts.iter().map(|patch| of(patch));
    texts
        .into_iter()
        .find(|texts| !texts.is_empty())
        .unwrap_or_default()
}

/// The text `change` was made to, when `after` has the new lines at their place.
fn taken_back(change: Change<'_>, after: &str) -> Option<String> {
    let texts = fitting(change.parts, |patch| patched(after, &text::reversed(patch)));
    let mut texts = texts.into_iter();
    // More than one text leads here: which one it was is not in the patch.
    texts.next().filter(|_| texts.next().is_none())
}

/// The texts of the file before and after `edit`, or `None` when neither the file nor the record says
/// them.
///
/// The file is what the edit left when a known text before it and the change give it, or when nobody
/// wrote it since. Else it changed again, and the change is applied to the text before it. That is
/// what the tool's result says, the newest version, the change taken back, or the file in `HEAD`.
///
/// `later` is the version of an edit made after this one and stored first. The file has that edit
/// too, so the text it was made to stands for the file.
pub(crate) fn around(
    c: &Connection,
    edit: &Finished<'_>,
    later: Option<i64>,
) -> Result<Option<Around>> {
    let next = match later {
        Some(id) => rows::version_by_id(c, id)?,
        None => None,
    };
    let found = match &next {
        Some(next) => rows::version_before(c, next)?,
        None => None,
    };
    let latest = match (&next, &found) {
        (Some(_), Some(found)) => rows::version_before(c, found)?,
        (Some(_), None) => None,
        (None, _) => rows::latest_version(c, edit.workspace, edit.tree, edit.rel)?,
    };
    let text_of = |version: &Option<Version>| match version {
        Some(version) => blob_text(c, &version.hash),
        None => Ok(None),
    };
    let left = match (&next, &found) {
        (None, _) => capture(edit.path),
        (Some(_), Some(found)) if found.missing != Some(true) => SpoolFile {
            path: edit.path.to_string_lossy().into_owned(),
            text: blob_text(c, &found.hash)?,
            hash: Some(found.hash.clone()),
            size: None,
        },
        (Some(_), _) => no_file(edit.path),
    };
    let latest_text = text_of(&latest)?;
    let endings = Endings {
        crlf: [&left.text, &latest_text]
            .into_iter()
            .find_map(Option::as_ref)
            .is_some_and(|text| sources::is_crlf(text.as_bytes())),
    };
    let known = |version: &Option<Version>, text: Option<String>| {
        let missing = version.as_ref()?.missing == Some(true);
        let text = endings.plain(&text?);
        Some(Before { text, missing })
    };
    let told = edit.before.and_then(|file| match &file.text {
        Some(text) => Some(Before {
            text: endings.plain(text),
            missing: false,
        }),
        None => file.missing().then(|| Before {
            text: String::new(),
            missing: true,
        }),
    });
    let is_told = told.is_some();
    let befores: Vec<Before> = told
        .into_iter()
        .chain(known(&latest, latest_text))
        .collect();
    let is_left = |text: &str| left.hash == endings.file(edit.path, text).hash;
    let file_of = |before: &Before| match before.missing {
        true => no_file(edit.path),
        false => endings.file(edit.path, &before.text),
    };
    for before in &befores {
        if made(edit.change, &before.text)
            .iter()
            .any(|text| is_left(text))
        {
            return Ok(Some(Around {
                before: Some(file_of(before)),
                after: left.clone(),
                how: How::Read,
            }));
        }
    }
    let plain = left.text.as_deref().map(|text| endings.plain(text));
    let back = plain.and_then(|text| taken_back(edit.change, &text));
    let back = back.map(|text| endings.file(edit.path, &text));
    let untouched = next.is_none() && written(edit.path).is_some_and(|at| at <= edit.at);
    if left.hash.is_some() && untouched {
        // The person or a program changed another part of the file before the edit, and no version
        // says so: the text before the edit has that change.
        let how = if back.is_some() {
            How::Read
        } else {
            How::Altered
        };
        let before = match is_told {
            true => befores.first().map(file_of),
            false => back,
        };
        return Ok(Some(Around {
            before,
            after: left,
            how,
        }));
    }
    let head = || {
        let bytes = sources::git_show(edit.path.ancestors().nth(depth(edit.rel))?, edit.rel)?;
        let text = sources::as_text(&bytes)?;
        Some(Before {
            text: endings.plain(text),
            missing: false,
        })
    };
    // The text the later edit was made to is the last guess: a change that names no lines around it
    // can fit a second time.
    let last = known(&found, text_of(&found)?);
    let head = befores.is_empty().then(head).flatten();
    let rebuilt = |before: &Before| {
        let text = made(edit.change, &before.text).into_iter().next()?;
        Some(Around {
            before: Some(file_of(before)),
            how: match is_left(&text) {
                true => How::Read,
                false => How::Rebuilt,
            },
            after: endings.file(edit.path, &text),
        })
    };
    if let Some(around) = befores.iter().chain(&head).find_map(rebuilt) {
        return Ok(Some(around));
    }
    if let Some(before) = back {
        return Ok(Some(Around {
            before: Some(before),
            after: left,
            how: How::Read,
        }));
    }
    Ok(last.as_ref().and_then(rebuilt).or_else(|| {
        edit.change.whole.map(|body| Around {
            before: None,
            after: endings.file(edit.path, body),
            how: How::Rebuilt,
        })
    }))
}

/// How many folders and names a path in a tree has.
fn depth(rel: &str) -> usize {
    rel.split('/').count()
}

/// The confidence of an edit whose texts are known `how` (docs/extension.md section 18).
pub(crate) fn confidence(how: How, claimed: &[&str], inserted: &[&str], at: i64) -> Value {
    match how {
        How::Read => confidence::exact(Exact::Driven),
        How::Rebuilt => confidence::rebuilt(claimed, inserted, at),
        How::Altered => confidence::likely(claimed, inserted, Some(at), at),
    }
}

/// The oldest version of the file that an edit made after `at` wrote. The transcript of another
/// conversation told it first.
pub(crate) fn newer(c: &Connection, edit: &Finished<'_>) -> Result<Option<i64>> {
    Ok(c.row(
        "SELECT v.id FROM versions v JOIN events e ON e.id=v.event
         WHERE v.workspace=?1 AND v.tree=?2 AND v.path=?3 AND e.at>?4 ORDER BY v.id LIMIT 1",
        params![edit.workspace, edit.tree, edit.rel, edit.at],
        |r| r.get(0),
    )
    .optional()?)
}

/// Puts an edit that is stored without a version (`event`) where it belongs, before the version
/// `newer`: the text after it may be there already, as what the file was before the later edit.
pub(crate) fn insert(c: &Connection, event: i64, newer: i64, around: &Around) -> Result<()> {
    let content = |file: &SpoolFile| {
        let text = file.text.clone().or(file.missing().then(String::new));
        let hash = file
            .hash
            .clone()
            .or(text.as_ref().map(|t| sha256(t.as_bytes())));
        hash.map(|hash| (hash, text))
    };
    let (Some((hash, text)), Some(next)) = (content(&around.after), rows::version_by_id(c, newer)?)
    else {
        return Ok(());
    };
    let before = rows::version_before(c, &next)?;
    let own = match before.filter(|v| v.event.is_none() && v.is(&hash, around.after.missing())) {
        Some(version) => version,
        None => {
            let missing = around.after.missing();
            rows::insert_before(c, &next, text.as_deref(), &hash, missing, None)?;
            let of = [&next.workspace, &next.tree, &next.path, &hash];
            c.row(
                &format!(
                    "SELECT {VERSION_COLUMNS} FROM versions WHERE workspace=?1 AND tree=?2
                       AND path=?3 AND hash=?4 AND event IS NULL ORDER BY id DESC LIMIT 1"
                ),
                of,
                version_row,
            )?
        }
    };
    c.run(
        "UPDATE events SET detail=json_set(detail, '$.version', ?2), seq=?3 WHERE id=?1",
        params![event, own.id, next_seq(c)?],
    )?;
    if let Some(before) = &around.before
        && let Some((hash, text)) = content(before)
    {
        rows::insert_before(
            c,
            &own,
            text.as_deref(),
            &hash,
            before.missing(),
            Some(event),
        )?;
    }
    Ok(())
}

/// What the person answered to the questions of a call, beside the questions.
pub(crate) fn answered(c: &Connection, session: i64, call: &str, answers: &Value) -> Result<()> {
    c.run(
        "UPDATE events SET detail=json_set(detail, '$.input.answers', json(?3)), seq=?4
         WHERE id=(SELECT event FROM calls WHERE session=?1 AND call=?2) AND kind='tool'
           AND json_type(detail, '$.input')='object'",
        params![session, call, json!(answers).to_string(), next_seq(c)?],
    )?;
    Ok(())
}
