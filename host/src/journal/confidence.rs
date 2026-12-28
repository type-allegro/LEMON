//! Attribution confidence (docs/extension.md section 18).
//!
//! Every `edit` event carries `confidence` `{ level, percent, reason }`:
//!
//! - `exact`: the edit's content was captured at the tool call (a hook), at a person's save, a
//!   revert or a Run apply, so its hash is the stored version's;
//! - `likely`: the edit is matched to a reported action by time and content, or a line is found
//!   by the content lookup of section 13.8; `percent = round(40 + 30·c + 30·t)`;
//! - `command`: a change found by the scan of section 4.8, made during a command's turn;
//! - `unattributed`: no matching event, or a likely match below 50.
//!
//! Confidence is stored when the event is created and never raised by a check or a rule. The
//! one way up is `promote`: a channel that reports the exact capture of the same call afterwards
//! is a new fact about that call (section 3.3).
use super::{
    Journal, internal,
    kept::Kept,
    rows::{EVENT_COLUMNS, EventRow, blob_text, event_row, next_seq, runs},
    text,
};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    coded,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

/// A likely match below this percentage is Unattributed.
pub const MIN_PERCENT: i64 = 50;
/// The time share is 1 when the version was stored within this many milliseconds of the call.
const FULL_WITHIN: i64 = 2_000;
/// The time share falls linearly to 0 at this many milliseconds.
const NONE_AFTER: i64 = 120_000;
/// A line found by the content lookup: `c` = 1 and `t` = 0, so 40 + 30.
pub const LOOKUP_PERCENT: i64 = 70;

/// Why an edit is exact.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exact {
    /// A hook captured the file at the tool call (section 4.1).
    Hook,
    /// A driven session's file change whose resulting hash equals the version read after it.
    Driven,
    /// A person's save.
    Save,
    /// A revert LEMON applied.
    Revert,
    /// A Run apply.
    Apply,
}

fn value(level: &str, percent: Option<i64>, reason: crate::coded::Coded) -> Value {
    json!({ "level": level, "percent": percent, "reason": reason })
}

/// The level and percentage of a stored confidence.
pub fn level_of(confidence: &Value) -> Option<&str> {
    confidence.get("level")?.as_str()
}

pub fn exact(kind: Exact) -> Value {
    let reason = match kind {
        Exact::Hook => coded!(
            "confidence.exact.hook",
            json!({}),
            "LEMON saved a copy of the file right after the agent's call, and this is the change it holds."
        ),
        Exact::Driven => coded!(
            "confidence.exact.driven",
            json!({}),
            "LEMON read the file right after the agent's call, and this is the change it found."
        ),
        Exact::Save => coded!("confidence.exact.save", json!({}), "You changed this file."),
        Exact::Revert => coded!(
            "confidence.exact.revert",
            json!({}),
            "LEMON wrote this when a change was undone."
        ),
        Exact::Apply => coded!(
            "confidence.exact.apply",
            json!({}),
            "LEMON wrote this when a task was applied."
        ),
    };
    value("exact", None, reason)
}

/// Programs whose name alone says what the command did.
const NAMED_TOOLS: [&str; 12] = [
    "sed", "awk", "perl", "tee", "patch", "mv", "cp", "rm", "touch", "truncate", "dd", "ln",
];

/// The program of a command line after leading `cd <dir> &&` and environment assignments.
fn program_of(command: &str) -> Option<String> {
    let core = super::checks::core(command.trim());
    let word = core.split_whitespace().next()?;
    let name = word.trim_matches(['"', '\'']).rsplit(['/', '\\']).next()?;
    Some(name.to_owned())
}

/// A change made by a command (section 4.8). The reason names the command: `By a sed command`
/// for a bare utility, else the command itself cut to 60 characters.
pub fn command(command: &str) -> Value {
    let line = super::ingest::line(command, usize::MAX);
    let program = program_of(&line).filter(|p| NAMED_TOOLS.contains(&p.as_str()));
    let reason = match program {
        Some(program) => coded!(
            "confidence.command.tool",
            json!({ "program": program }),
            format!("By a {program} command")
        ),
        None => {
            let shown = super::ingest::cut(&line, 60);
            coded!(
                "confidence.command.line",
                json!({ "command": shown }),
                shown.clone()
            )
        }
    };
    value("command", None, reason)
}

/// No event matches the change: a version of origin `outside`.
pub fn outside() -> Value {
    value(
        "unattributed",
        None,
        coded!(
            "confidence.unattributed.outside",
            json!({}),
            "LEMON saw this change but not who made it. It happened outside a recorded conversation, for example in a terminal or another program."
        ),
    )
}

/// A match whose percentage is below 50.
fn too_weak(percent: i64) -> Value {
    value(
        "unattributed",
        None,
        coded!(
            "confidence.unattributed.low",
            json!({ "percent": percent }),
            format!("The best match is {percent}%, too weak to say who made this change.")
        ),
    )
}

/// The lines an action claims, or an edit inserted: trimmed, at least 4 characters with a
/// letter or digit.
pub fn claim_lines(body: &str) -> Vec<&str> {
    body.lines()
        .map(str::trim)
        .filter(|l| text::matchable(l))
        .collect()
}

/// `c`: the share of the claimed lines that are found verbatim among the inserted lines. 0 when
/// the action claims no matchable line.
pub fn content_share(claimed: &[&str], inserted: &[&str]) -> f64 {
    if claimed.is_empty() {
        return 0.0;
    }
    let found = claimed.iter().filter(|c| inserted.contains(c)).count();
    found as f64 / claimed.len() as f64
}

/// `t`: 1 when the version was stored within 2 s of the call, falling linearly to 0 at 120 s.
pub fn time_share(delta_ms: i64) -> f64 {
    let delta = delta_ms.abs();
    if delta <= FULL_WITHIN {
        1.0
    } else if delta >= NONE_AFTER {
        0.0
    } else {
        1.0 - (delta - FULL_WITHIN) as f64 / (NONE_AFTER - FULL_WITHIN) as f64
    }
}

/// `round(40 + 30·c + 30·t)`.
pub fn percent_of(content: f64, time: f64) -> i64 {
    (40.0 + 30.0 * content + 30.0 * time).round() as i64
}

fn share_percent(share: f64) -> i64 {
    (share * 100.0).round() as i64
}

/// A version that could only be rebuilt from what the agent reported (docs/desktop.md section 6.4):
/// the percentage of `likely`, and the sentence that says so.
pub fn rebuilt(claimed: &[&str], inserted: &[&str], at: i64) -> Value {
    let mut confidence = likely(claimed, inserted, Some(at), at);
    confidence["reason"] = json!(coded!(
        "confidence.likely.rebuilt",
        json!({}),
        "LEMON rebuilt this version from what the agent reported, because the file had changed again when LEMON read it."
    ));
    confidence
}

/// A change the host found while no agent worked (docs/desktop.md section 6.7).
pub fn by_person() -> Value {
    value(
        "likely",
        Some(LOOKUP_PERCENT),
        coded!(
            "confidence.likely.person",
            json!({}),
            "No agent was working when this file changed, so LEMON counts it as your change. A program you ran can have made it."
        ),
    )
}

/// An edit matched to a reported action by time and content (an imported `Write` or `Edit`, a
/// Codex rollout patch, a Cursor transcript edit): `claimed` are the lines the action claims to
/// insert, `inserted` the lines the edit inserted, `action_at` the action's time when it has one
/// and `stored_at` the time the version was stored. Below 50 the edit is Unattributed.
pub fn likely(
    claimed: &[&str],
    inserted: &[&str],
    action_at: Option<i64>,
    stored_at: i64,
) -> Value {
    let content = content_share(claimed, inserted);
    let delta = action_at.map(|at| stored_at - at);
    let time = delta.map_or(0.0, time_share);
    let percent = percent_of(content, time);
    if percent < MIN_PERCENT {
        return too_weak(percent);
    }
    let reason = match delta {
        Some(delta) => {
            let seconds = (delta.abs() as f64 / 1000.0).round() as i64;
            coded!(
                "confidence.likely.computed",
                json!({ "content": content, "seconds": seconds }),
                format!(
                    "{}% of the agent's lines are in this change, stored {seconds} s after its tool call.",
                    share_percent(content)
                )
            )
        }
        None => coded!(
            "confidence.likely.content",
            json!({ "content": content }),
            format!(
                "{}% of the agent's lines are in this change; the tool call has no time.",
                share_percent(content)
            )
        ),
    };
    value("likely", Some(percent), reason)
}

/// A call linked to its session because only that session was running (section 10.5): `c` is 1
/// when the call's content is known and matches (`content` is `Some(share)`), else 0.5.
pub fn only_running(content: Option<f64>, action_at: Option<i64>, stored_at: i64) -> Value {
    let share = content.map_or(0.5, |_| 1.0);
    let delta = action_at.map(|at| stored_at - at);
    let time = delta.map_or(0.0, time_share);
    let percent = percent_of(share, time);
    if percent < MIN_PERCENT {
        return too_weak(percent);
    }
    value(
        "likely",
        Some(percent),
        coded!(
            "confidence.likely.onlyRunning",
            json!({}),
            "The tool call was linked to this conversation because it was the only one going on."
        ),
    )
}

/// A line found by the content lookup of section 13.8: `c` = 1 and `t` = 0.
pub fn lookup() -> Value {
    value(
        "likely",
        Some(LOOKUP_PERCENT),
        coded!(
            "confidence.likely.lookup",
            json!({}),
            "This line has the same text as a line an agent wrote earlier in this file, so it may \
             have moved here."
        ),
    )
}

/// The confidence of an edit event that has none stored: the facts of the event say which.
/// `None` when they do not (an imported edit sets its own, section 11.5).
pub fn classify(c: &Connection, event: &EventRow) -> Result<Option<Value>> {
    if event.kind != "edit" {
        return Ok(None);
    }
    if let Some(via) = event.detail.get("via").and_then(Value::as_i64) {
        let text: Option<String> = c
            .row("SELECT detail FROM events WHERE id=?1", [via], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .and_then(|d| serde_json::from_str::<Value>(&d).ok())
            .and_then(|d| d.get("command")?.as_str().map(str::to_owned));
        return Ok(Some(text.map_or_else(
            || {
                value(
                    "command",
                    None,
                    coded!(
                        "confidence.command.line",
                        json!({ "command": "" }),
                        "By a command"
                    ),
                )
            },
            |text| command(&text),
        )));
    }
    let has_version = event.detail.get("version").is_some_and(|v| !v.is_null());
    if !has_version {
        return Ok(None);
    }
    Ok(Some(match event.actor.as_str() {
        "person" => exact(Exact::Save),
        _ => exact(Exact::Hook),
    }))
}

/// Stores `confidence` on an event that has none.
pub fn set(c: &Connection, event: i64, confidence: &Value) -> Result<()> {
    c.run(
        "UPDATE events SET confidence=?2 WHERE id=?1 AND confidence IS NULL",
        params![event, serde_json::to_string(confidence)?],
    )?;
    Ok(())
}

/// Gives the edit event `id` the confidence its facts say, when it has none: the one call a
/// channel makes right after it stored an edit.
pub fn stamp(c: &Connection, id: i64) -> Result<()> {
    let row = c
        .row(
            &format!("SELECT {EVENT_COLUMNS} FROM events WHERE id=?1"),
            [id],
            event_row,
        )
        .optional()?;
    if let Some(row) = row
        && row.confidence.is_none()
        && let Some(confidence) = classify(c, &row)?
    {
        set(c, id, &confidence)?;
    }
    Ok(())
}

/// The edit events stored or changed after `after` that have no confidence. The condition on
/// `seq` reads the `seq` index, so the work is proportional to the new events and not to the
/// journal.
const UNSTAMPED: &str =
    "SELECT id FROM events WHERE seq>?1 AND kind='edit' AND confidence IS NULL ORDER BY seq";

/// The IDs of the edit events `fill` gives a confidence, in the order they were created.
fn unstamped(c: &Connection, after: i64) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached(UNSTAMPED)?;
    let mut ids = stmt
        .query_map([after], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    ids.sort_unstable();
    Ok(ids)
}

/// Gives every edit event stored after `after` that has no confidence the one its facts say.
pub fn fill(c: &Connection, after: i64) -> Result<usize> {
    let ids = unstamped(c, after)?;
    for id in &ids {
        stamp(c, *id)?;
    }
    Ok(ids.len())
}

/// A channel reported the exact capture of the call that `event` records (section 3.3): the
/// event becomes `exact` and takes a new `seq`. An event that is exact already stays as it is.
/// Returns whether anything changed.
pub fn promote(c: &Connection, event: i64, kind: Exact) -> Result<bool> {
    let stored: Option<Option<String>> = c
        .row(
            "SELECT confidence FROM events WHERE id=?1 AND kind='edit'",
            [event],
            |r| r.get(0),
        )
        .optional()?;
    let Some(stored) = stored else {
        return Ok(false);
    };
    let current = stored
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| level_of(&v).map(str::to_owned));
    if current.as_deref() == Some("exact") {
        return Ok(false);
    }
    let seq = next_seq(c)?;
    c.run(
        "UPDATE events SET confidence=?2, seq=?3 WHERE id=?1",
        params![event, serde_json::to_string(&exact(kind))?, seq],
    )?;
    Ok(true)
}

/// Marks the lines version `version` inserted as changed outside LEMON's view, and its origin as
/// `outside` (section 3.1). Lines of the version that no event wrote and that equal a line of
/// the previous version keep what that version said.
pub fn mark_outside(c: &Connection, version: i64) -> Result<()> {
    c.run(
        "UPDATE versions SET origin='outside' WHERE id=?1",
        [version],
    )?;
    let row: Option<(String, String, String, String)> = c
        .row(
            "SELECT workspace, tree, path, hash FROM versions WHERE id=?1",
            [version],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((workspace, tree, path, hash)) = row else {
        return Ok(());
    };
    let previous: Option<String> = c
        .row(
            "SELECT hash FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3 AND id<?4
             ORDER BY id DESC LIMIT 1",
            params![workspace, tree, path, version],
            |r| r.get(0),
        )
        .optional()?;
    let (Some(previous), Some(list)) = (previous, runs(c, version)?) else {
        return Ok(());
    };
    let (Some(old), Some(new)) = (blob_text(c, &previous)?, blob_text(c, &hash)?) else {
        return Ok(());
    };
    let ops = text::diff(&text::lines(&old), &text::lines(&new));
    let mut events = text::expand(&list);
    for index in text::inserted(&ops) {
        if let Some(slot) = events.get_mut(index)
            && slot.is_none()
        {
            *slot = Some(text::OUTSIDE);
        }
    }
    let compact: Vec<(u32, Option<i64>, bool)> = text::compress(&events)
        .iter()
        .map(|r| (r.lines, r.event, r.exact))
        .collect();
    c.run(
        "UPDATE provenance SET runs=?2 WHERE version=?1",
        params![version, serde_json::to_string(&compact)?],
    )?;
    Ok(())
}

impl Journal {
    /// The confidence of an edit matched to a reported action by time and content (an imported
    /// `Write` or `Edit`, a Codex rollout patch, a Cursor transcript edit): `claimed` are the
    /// lines the action claims to insert, `inserted` the lines the edit inserted, `action_at`
    /// the time of the action when it has one and `stored_at` the time the version was stored.
    /// Section 18 gives `percent = round(40 + 30·c + 30·t)`; below 50 the answer is
    /// Unattributed.
    pub fn likely_confidence(
        claimed: &[&str],
        inserted: &[&str],
        action_at: Option<i64>,
        stored_at: i64,
    ) -> Value {
        likely(claimed, inserted, action_at, stored_at)
    }

    /// The confidence of a call linked to its session because only that session was running
    /// (section 10.5): `c` is 1 when the call's content is known, else 0.5.
    pub fn only_running_confidence(
        content_known: bool,
        action_at: Option<i64>,
        stored_at: i64,
    ) -> Value {
        only_running(content_known.then_some(1.0), action_at, stored_at)
    }

    /// The lines of `body` that count as content of an action: trimmed, at least 4 characters
    /// with a letter or digit.
    pub fn claimed_lines(body: &str) -> Vec<&str> {
        claim_lines(body)
    }

    /// Stores `confidence` on the edit event `event` when it has none. Confidence is stored
    /// when the event is created and never raised afterwards.
    pub fn set_edit_confidence(&mut self, event: i64, confidence: &Value) -> ApiResult<()> {
        if confidence.get("level").and_then(Value::as_str).is_none() {
            return Err(fail(ErrorKind::Invalid, "The confidence has no level."));
        }
        self.transact(|c| set(c, event, confidence))
            .map_err(internal)
    }

    /// The exact confidence of a source: `hook`, `driven`, `save`, `revert` or `apply`.
    pub fn exact_confidence(source: &str) -> Option<Value> {
        Some(exact(match source {
            "hook" => Exact::Hook,
            "driven" => Exact::Driven,
            "save" => Exact::Save,
            "revert" => Exact::Revert,
            "apply" => Exact::Apply,
            _ => return None,
        }))
    }

    /// A channel reported the exact capture of the call that `event` records (section 3.3):
    /// the event becomes `exact` (`source` is `hook` or `driven`) and takes a new `seq`; its
    /// `id` stays. Returns whether it changed.
    pub fn confirm_capture(&mut self, event: i64, source: &str) -> ApiResult<bool> {
        let kind = match source {
            "hook" => Exact::Hook,
            "driven" => Exact::Driven,
            _ => return Err(fail(ErrorKind::Invalid, "The source is not a capture.")),
        };
        self.transact(|c| promote(c, event, kind)).map_err(internal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn percent(v: &Value) -> Option<i64> {
        v["percent"].as_i64()
    }

    #[test]
    fn time_falls_from_one_to_zero() {
        assert_eq!(time_share(0), 1.0);
        assert_eq!(time_share(2_000), 1.0);
        assert_eq!(time_share(120_000), 0.0);
        assert_eq!(time_share(500_000), 0.0);
        let mid = time_share(61_000);
        assert!((mid - 0.5).abs() < 1e-9, "{mid}");
    }

    #[test]
    fn the_formula_rounds_forty_plus_thirty_plus_thirty() {
        assert_eq!(percent_of(1.0, 1.0), 100);
        assert_eq!(percent_of(0.0, 0.0), 40);
        assert_eq!(percent_of(1.0, 0.0), 70);
        assert_eq!(percent_of(0.94, 1.0), 98);
    }

    #[test]
    fn content_counts_matchable_lines_only() {
        let claimed = claim_lines("  let total = 1;\n}\n\n  return total;\nab\n");
        assert_eq!(claimed, ["let total = 1;", "return total;"]);
        assert_eq!(content_share(&claimed, &["return total;", "x"]), 0.5);
        assert_eq!(content_share(&[], &["a"]), 0.0);
    }

    #[test]
    fn likely_below_fifty_is_unattributed() {
        let claimed = ["let total = 1;"];
        let v = likely(&claimed, &["something else entirely"], Some(0), 200_000);
        assert_eq!(v["level"], "unattributed");
        assert_eq!(percent(&v), None);
        assert_eq!(v["reason"]["code"], "confidence.unattributed.low");
        let v = likely(&claimed, &claimed, Some(0), 1_000);
        assert_eq!(
            (v["level"].as_str(), percent(&v)),
            (Some("likely"), Some(100))
        );
    }

    #[test]
    fn only_running_uses_one_or_a_half() {
        assert_eq!(percent(&only_running(Some(1.0), Some(0), 500)), Some(100));
        // c = 0.5 and t = 1: 40 + 15 + 30
        assert_eq!(percent(&only_running(None, Some(0), 500)), Some(85));
        // c = 0.5, t = 0: 55
        assert_eq!(percent(&only_running(None, None, 500)), Some(55));
    }

    #[test]
    fn a_command_is_named_by_its_tool_or_by_itself() {
        let sed = command("cd /repo && sed -i s/a/b/ f.txt");
        assert_eq!(sed["reason"]["text"], "By a sed command");
        let npm = command("npm install date-fns@4");
        assert_eq!(npm["reason"]["text"], "npm install date-fns@4");
        assert_eq!(npm["level"], "command");
    }
    fn edit_row(c: &Connection, id: i64, seq: i64, confidence: Option<&str>) {
        c.execute(
            "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
               summary_code, files, detail, call, confidence, step)
             VALUES (?1, ?2, 'w', 1, NULL, 0, 'claude-code', 'edit', 'Edited a.ts', NULL, '[]',
               '{}', NULL, ?3, NULL)",
            params![id, seq, confidence],
        )
        .unwrap();
    }

    #[test]
    fn the_edits_to_fill_are_found_by_the_seq_index_and_filled_in_the_order_they_were_created() {
        let j = Journal::memory().unwrap();
        let c = j.db_for_tests();
        let plan: Vec<String> = c
            .prepare(&format!("EXPLAIN QUERY PLAN {UNSTAMPED}"))
            .unwrap()
            .query_map([0], |r| r.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(plan.len(), 1, "{plan:?}");
        assert!(
            plan[0].starts_with("SEARCH events USING INDEX sqlite_autoindex_events_1 (seq>?)"),
            "{plan:?}"
        );
        // An older edit that changed after a newer one took the newer seq: it is still filled
        // first. One stored before `after` and one that has its confidence are left out.
        edit_row(c, 10, 30, None);
        edit_row(c, 20, 21, None);
        edit_row(c, 5, 5, None);
        edit_row(c, 25, 25, Some(r#"{"level":"exact"}"#));
        assert_eq!(unstamped(c, 15).unwrap(), [10, 20]);
    }
}
