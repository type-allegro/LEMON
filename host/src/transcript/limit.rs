//! A turn that ended at a usage limit of its agent, as the record of the conversation tells it
//! (docs/inside.md sections 10 and 11). What a line says of a limit is read here and nowhere else.
//!
//! | Agent       | The limit                                             | When the agent is free again               |
//! | ----------- | ----------------------------------------------------- | ------------------------------------------ |
//! | Claude Code | a line of its own whose `error` is `rate_limit`       | where its sentence has a whole time         |
//! | Codex       | the end of the turn with `usage_limit_exceeded`       | `resets_at` of the window that is used up  |
//! | Cursor      | its record does not say why a turn failed             |                                            |
use super::item::{Item, parse_time};
use crate::journal::Journal;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

/// No window of an agent is longer: a time after that is another number.
const LONGEST: i64 = 40 * 24 * 3_600_000;

/// The limit in a line that Claude Code wrote itself, `said` being its sentence.
pub fn of_claude(line: &Value, said: &str, at: i64, key: &str) -> Option<Item> {
    (line.get("error").and_then(Value::as_str) == Some("rate_limit")).then(|| Item::Limit {
        at,
        key: key.to_owned(),
        text: said.to_owned(),
        until: time_in(said, at),
    })
}

/// The limit in the `error` of a turn of Codex that is over. `windows` is what the rollout said last
/// of the limits (`rate_limits` of a `token_count`).
pub fn of_codex(error: &Value, windows: &Value, at: i64, key: &str) -> Option<Item> {
    let is_limit =
        error.get("codex_error_info").and_then(Value::as_str) == Some("usage_limit_exceeded");
    is_limit.then(|| {
        let said = error.get("message").and_then(Value::as_str);
        let said = said.unwrap_or("usage_limit_exceeded").trim();
        Item::Limit {
            at,
            key: key.to_owned(),
            text: said.to_owned(),
            until: reset(windows, at).or_else(|| time_in(said, at)),
        }
    })
}

/// When every window that is used up is free again. Nobody knows it when the account may spend no more.
fn reset(windows: &Value, at: i64) -> Option<i64> {
    if windows["spend_control_reached"] == true {
        return None;
    }
    let used_up = ["primary", "secondary"].into_iter().filter(|name| {
        windows[name]["used_percent"]
            .as_f64()
            .is_some_and(|used| used >= 100.0)
    });
    let times: Option<Vec<i64>> = used_up
        .map(|name| is_after(windows[name]["resets_at"].as_i64()?.checked_mul(1000)?, at))
        .collect();
    times?.into_iter().max()
}

fn is_after(time: i64, at: i64) -> Option<i64> {
    (time > at && time - at <= LONGEST).then_some(time)
}

/// The one time in a sentence that is a moment by itself: Unix seconds or milliseconds, or a date and a
/// time with their zone. `3 pm` is none: neither its day nor its zone is said.
fn time_in(said: &str, at: i64) -> Option<i64> {
    let words = said.split(|c: char| c.is_whitespace() || matches!(c, '|' | '(' | ')' | ','));
    let mut times = words.filter_map(|word| {
        let word = word.trim_end_matches(['.', ';']);
        let is_number = word.bytes().all(|b| b.is_ascii_digit());
        let time = match word.len() {
            10 if is_number => word.parse::<i64>().ok()? * 1000,
            13 if is_number => word.parse().ok()?,
            _ => {
                let (_, clock) = word.split_once('T')?;
                let has_zone = clock.ends_with('Z') || clock.contains(['+', '-']);
                has_zone.then(|| parse_time(word)).flatten()?
            }
        };
        is_after(time, at)
    });
    let time = times.next()?;
    times.all(|other| other == time).then_some(time)
}

/// The name of the row in `calls` that says the last turn of a session ended at a limit: the time after
/// it is when the agent is free again, or nothing.
const ROW: &str = "limit\n";

/// Stores the limit with the event that tells it, both in one commit.
pub fn store(
    j: &mut Journal,
    session: i64,
    (at, key, text): (i64, &str, &str),
    until: Option<i64>,
) -> crate::api::ApiResult<()> {
    j.batch(|j| {
        j.agent_error(session, at, key, text)?;
        j.transact(|c| {
            let event: Option<i64> = c
                .prepare_cached("SELECT event FROM calls WHERE session=?1 AND call=?2")?
                .query_row(params![session, format!("error\n{key}")], |r| r.get(0))
                .optional()?;
            let Some(event) = event else { return Ok(()) };
            over(c, session, i64::MAX)?;
            let until = until.map(|until| until.to_string()).unwrap_or_default();
            c.execute(
                "INSERT INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
                params![session, format!("{ROW}{until}"), event],
            )?;
            Ok(())
        })
        .map_err(crate::journal::internal)
    })
}

/// A turn that was at work at `at` ends the limit before it.
pub fn over(c: &Connection, session: i64, at: i64) -> Result<()> {
    c.prepare_cached(
        "DELETE FROM calls WHERE session=?1 AND call BETWEEN ?2 AND ?2||':'
           AND (SELECT at FROM events WHERE id=calls.event)<=?3",
    )?
    .execute(params![session, ROW, at])?;
    Ok(())
}

/// The limit at which the last turn of a session ended: when, the agent's sentence, and when it is free
/// again. `None` once another turn began.
pub fn of_session(c: &Connection, session: i64) -> Result<Option<(i64, String, Option<i64>)>> {
    Ok(c.prepare_cached(
        "SELECT e.at, json_extract(e.detail, '$.reason'), substr(k.call, length(?2)+1)
         FROM calls k JOIN events e ON e.id=k.event
         WHERE k.session=?1 AND k.call BETWEEN ?2 AND ?2||':'
           AND NOT EXISTS(SELECT 1 FROM episodes p WHERE p.session=?1 AND p.started>e.at)",
    )?
    .query_row(params![session, ROW], |r| {
        let until: String = r.get(2)?;
        Ok((r.get(0)?, r.get(1)?, until.parse().ok()))
    })
    .optional()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const AT: i64 = 1_797_511_720_000;
    const HOUR: i64 = 3_600_000;

    #[test]
    fn a_sentence_has_a_time_only_when_it_is_a_whole_one() {
        let free = AT + HOUR;
        let seconds = free / 1000;
        for said in [
            format!("Usage limit reached|{seconds}"),
            format!("Usage limit reached. Free again at {free}."),
            "Usage limit reached. Resets at 2026-12-17T13:48:40Z.".to_owned(),
            "Usage limit reached (resets 2026-12-17T22:48:40+09:00)".to_owned(),
        ] {
            assert_eq!(time_in(&said, AT), Some(free), "{said}");
        }
        for said in [
            "You have reached your limit.\nTry again at 3 pm.".to_owned(),
            "Limit reached, resets 3pm (Asia/Seoul)".to_owned(),
            "Resets at 2026-12-17T13:48:40".to_owned(),
            // Before the turn ended, and long after any window.
            format!("Limit reached|{}", seconds - 7200),
            format!("Limit reached|{}", seconds + 90 * 24 * 3600),
            // Two times: which one counts is not said.
            format!("Limit reached|{seconds}|{}", seconds + 60),
            "rate_limit".to_owned(),
        ] {
            assert_eq!(time_in(&said, AT), None, "{said}");
        }
    }

    #[test]
    fn codex_is_free_when_every_window_that_is_used_up_is() {
        let window = |used: f64, hours: i64| json!({ "used_percent": used, "resets_at": (AT + hours * HOUR) / 1000 });
        let until = |windows: Value| reset(&windows, AT);
        let hours = |count: i64| Some(AT + count * HOUR);
        assert_eq!(
            until(json!({ "primary": window(100.0, 2), "secondary": window(40.0, 90) })),
            hours(2)
        );
        assert_eq!(
            until(json!({ "primary": window(100.0, 2), "secondary": window(100.0, 90) })),
            hours(90)
        );
        assert_eq!(
            until(json!({ "primary": window(99.0, 2), "secondary": null })),
            None
        );
        assert_eq!(
            until(json!({ "primary": window(100.0, -1), "secondary": null })),
            None
        );
        // One of the two says no time: the other one is not the answer.
        let silent = json!({ "used_percent": 100, "resets_at": null });
        assert_eq!(
            until(json!({ "primary": window(100.0, 2), "secondary": silent })),
            None
        );
        let spent = json!({ "primary": window(100.0, 2), "spend_control_reached": true });
        assert_eq!(until(spent), None);
        assert_eq!(until(Value::Null), None);
    }

    #[test]
    fn only_the_words_of_a_limit_are_one() {
        let claude = |error: Value| of_claude(&json!({ "error": error }), "Said", AT, "k");
        assert!(claude(json!("rate_limit")).is_some());
        for other in [
            json!("overloaded_error"),
            json!("authentication_failed"),
            Value::Null,
        ] {
            assert_eq!(claude(other), None);
        }
        let codex = |info: Value| {
            let error = json!({ "message": "Said", "codex_error_info": info });
            of_codex(&error, &Value::Null, AT, "k")
        };
        assert!(codex(json!("usage_limit_exceeded")).is_some());
        for other in [
            json!("server_overloaded"),
            json!({ "other": {} }),
            Value::Null,
        ] {
            assert_eq!(codex(other), None);
        }
    }
}
