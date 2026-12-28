//! `journal.blame` (docs/extension.md sections 13.8 and 18).
use super::{
    Journal, confidence, internal,
    model::{Blame, BlameRange},
    paths,
    rows::{self, EVENT_COLUMNS, blob_text, event_row, latest_version, runs},
    text,
};
use crate::api::{ApiResult, ErrorKind, fail};
use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

/// The author of each line of the editor's text, before the lines are merged into ranges.
struct Lines {
    /// The event that wrote each line: `None` for a baseline line or an unknown one, and
    /// `Some(text::OUTSIDE)` for a line changed outside LEMON's view.
    events: Vec<Option<i64>>,
    /// False for a line found by its content.
    exact: Vec<bool>,
    /// False when no version of the path is stored.
    known: bool,
}

/// A range of `journal.blame` with its attribution (section 13.8): contract 1's fields, where
/// `episode` names the session, and contract 2's `session`, `confidence` and `unattributed`. A
/// range of lines changed outside LEMON's view has no event, session, actor or time.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AttributedRange {
    pub start: usize,
    pub end: usize,
    pub event: Option<i64>,
    pub episode: Option<i64>,
    pub session: Option<i64>,
    pub actor: Option<String>,
    pub at: Option<i64>,
    pub exact: bool,
    pub confidence: Option<Value>,
    pub unattributed: bool,
}

/// The result of `journal.blame` with attribution confidence.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AttributedBlame {
    pub ranges: Vec<AttributedRange>,
    pub known: bool,
}

/// What blame needs of the event that wrote a line.
#[derive(Clone)]
struct Writer {
    session: i64,
    actor: String,
    at: i64,
    confidence: Option<Value>,
}

impl Journal {
    /// `version` is the stored version `body` is compared with, the latest one when `None`.
    fn blame_lines(
        &self,
        workspace: &str,
        tree: &str,
        path: &str,
        body: &str,
        version: Option<i64>,
    ) -> ApiResult<Lines> {
        let c = self.db();
        if rows::workspace(c, workspace).map_err(internal)?.is_none() {
            return Err(fail(
                ErrorKind::NotFound,
                "This project is not in the records.",
            ));
        }
        if !paths::valid_relative(path) {
            return Err(fail(ErrorKind::Invalid, "The path is not valid."));
        }
        let none = |known| Lines {
            events: Vec::new(),
            exact: Vec::new(),
            known,
        };
        let version = match version {
            Some(id) => rows::version_by_id(c, id).map_err(internal)?,
            None => latest_version(c, workspace, tree, path).map_err(internal)?,
        };
        let Some(version) = version else {
            return Ok(none(false));
        };
        let Some(old) = blob_text(c, &version.hash).map_err(internal)? else {
            return Ok(none(true));
        };
        let Some(list) = runs(c, version.id).map_err(internal)? else {
            return Ok(none(true));
        };
        let old_lines = text::lines(&old);
        let new_lines = text::lines(body);
        let ops = text::diff(&old_lines, &new_lines);
        let mut events = text::derive(&text::expand(&list), &ops, new_lines.len(), None);
        let mut exact = vec![true; new_lines.len()];

        let mut lookup = c
            .prepare_cached(
                "SELECT MAX(event) FROM line_events WHERE workspace=?1 AND path=?2 AND text=?3",
            )
            .map_err(internal)?;
        let mut found: HashMap<&str, Option<i64>> = HashMap::new();
        for (index, line) in new_lines.iter().enumerate() {
            if events[index].is_some() {
                continue;
            }
            let trimmed = line.trim();
            if !text::matchable(trimmed) {
                continue;
            }
            let event = match found.get(trimmed) {
                Some(event) => *event,
                None => {
                    let event: Option<i64> = lookup
                        .query_row(rusqlite::params![workspace, path, trimmed], |r| r.get(0))
                        .map_err(internal)?;
                    found.insert(trimmed, event);
                    event
                }
            };
            if event.is_some() {
                events[index] = event;
                exact[index] = false;
            }
        }
        Ok(Lines {
            events,
            exact,
            known: true,
        })
    }

    /// Who wrote each line of `body`, the editor's current text. The latest stored version of
    /// the path is diffed against it and equal lines keep that version's provenance. A line
    /// that is still unknown is looked up by its trimmed content among the lines events
    /// inserted into the same path in any tree of the workspace.
    pub fn blame(&self, workspace: &str, tree: &str, path: &str, body: &str) -> ApiResult<Blame> {
        self.blame_from(workspace, tree, path, body, None)
    }

    /// `blame` against an older version of the path: who wrote the lines of a text the file had
    /// before its latest changes.
    pub fn blame_from(
        &self,
        workspace: &str,
        tree: &str,
        path: &str,
        body: &str,
        version: Option<i64>,
    ) -> ApiResult<Blame> {
        let c = self.db();
        let lines = self.blame_lines(workspace, tree, path, body, version)?;
        let mut info: HashMap<i64, Option<(i64, String, i64)>> = HashMap::new();
        let mut ranges: Vec<BlameRange> = Vec::new();
        for (index, event) in lines.events.iter().enumerate() {
            let Some(event) = *event else {
                continue;
            };
            let details = match info.get(&event) {
                Some(details) => details.clone(),
                None => {
                    let row: Option<(i64, String, i64)> = c
                        .query_row(
                            "SELECT session, actor, at FROM events WHERE id=?1",
                            [event],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()
                        .map_err(internal)?;
                    info.insert(event, row.clone());
                    row
                }
            };
            let Some((episode, actor, at)) = details else {
                continue;
            };
            let line = index + 1;
            match ranges.last_mut() {
                Some(last)
                    if last.end + 1 == line
                        && last.event == event
                        && last.exact == lines.exact[index] =>
                {
                    last.end = line;
                }
                _ => ranges.push(BlameRange {
                    start: line,
                    end: line,
                    event,
                    episode,
                    actor,
                    at,
                    exact: lines.exact[index],
                }),
            }
        }
        Ok(Blame {
            ranges,
            known: lines.known,
        })
    }

    /// `journal.blame` with the attribution confidence of section 18: each range names its
    /// confidence, and lines changed outside LEMON's view come back as ranges with no event and
    /// `unattributed: true`. Baseline lines are omitted.
    pub fn blame_view(
        &self,
        workspace: &str,
        tree: &str,
        path: &str,
        body: &str,
    ) -> ApiResult<AttributedBlame> {
        let lines = self.blame_lines(workspace, tree, path, body, None)?;
        let mut writers: HashMap<i64, Option<Writer>> = HashMap::new();
        let mut ranges: Vec<AttributedRange> = Vec::new();
        for (index, event) in lines.events.iter().enumerate() {
            let Some(event) = *event else {
                continue;
            };
            let line = index + 1;
            let range = if event == text::OUTSIDE {
                AttributedRange {
                    start: line,
                    end: line,
                    event: None,
                    episode: None,
                    session: None,
                    actor: None,
                    at: None,
                    exact: false,
                    confidence: Some(confidence::outside()),
                    unattributed: true,
                }
            } else {
                let writer = match writers.get(&event) {
                    Some(writer) => writer.clone(),
                    None => {
                        let writer = self.writer(event)?;
                        writers.insert(event, writer.clone());
                        writer
                    }
                };
                let Some(writer) = writer else {
                    continue;
                };
                let exact = lines.exact[index];
                let stored = writer.confidence;
                let attributed = match stored.as_ref().and_then(confidence::level_of) {
                    // A line found by its content is a likely match, unless the edit itself
                    // has no attribution to give.
                    Some("unattributed") => stored,
                    _ if !exact => Some(confidence::lookup()),
                    _ => stored,
                };
                let unattributed =
                    attributed.as_ref().and_then(confidence::level_of) == Some("unattributed");
                AttributedRange {
                    start: line,
                    end: line,
                    event: Some(event),
                    episode: Some(writer.session),
                    session: Some(writer.session),
                    actor: Some(writer.actor),
                    at: Some(writer.at),
                    exact,
                    confidence: attributed,
                    unattributed,
                }
            };
            match ranges.last_mut() {
                Some(last)
                    if last.end + 1 == line
                        && last.event == range.event
                        && last.exact == range.exact
                        && last.unattributed == range.unattributed
                        && last.confidence == range.confidence =>
                {
                    last.end = line;
                }
                _ => ranges.push(range),
            }
        }
        Ok(AttributedBlame {
            ranges,
            known: lines.known,
        })
    }

    /// The session, actor, time and confidence of the event that wrote lines. The confidence of
    /// an edit stored before contract 2 is read from the facts of the event.
    fn writer(&self, event: i64) -> ApiResult<Option<Writer>> {
        let c = self.db();
        let row = c
            .query_row(
                &format!("SELECT {EVENT_COLUMNS} FROM events WHERE id=?1"),
                [event],
                event_row,
            )
            .optional()
            .map_err(internal)?;
        let Some(row) = row else {
            return Ok(None);
        };
        let confidence = match row.confidence.clone() {
            Some(stored) => Some(stored),
            None => confidence::classify(c, &row).map_err(internal)?,
        };
        Ok(Some(Writer {
            session: row.session,
            actor: row.actor,
            at: row.at,
            confidence,
        }))
    }
}
