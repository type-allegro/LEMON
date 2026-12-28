//! Codex usage (docs/extension.md sections 17.1 and 17.2): the totals of `thread/tokenUsage/updated`
//! (driven and attached sessions) and of the rollout's `token_count` lines, and the account's
//! billing.
//!
//! Both sources report running totals of the thread, so a report is stored as the difference to
//! what the session already holds: the same total from the stream and from the rollout adds
//! nothing the second time (section 3.3), and a resumed thread continues its totals. A sub-agent of
//! a driven session is a thread with totals of its own: its calls count for the session, and the
//! context stays the one of the session's thread.
use super::store::{
    Extras, Increment, Recorded, record, sum, thread_told, threads_told, totals_told,
};
use rusqlite::Connection;
use serde_json::Value;

fn number(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

/// One report of a thread's running totals.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    /// `input` already without the cached input.
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub reasoning: i64,
    pub context_window: Option<i64>,
    /// The tokens the last model call had in its context.
    pub context_used: Option<i64>,
}

impl Snapshot {
    /// The counts in the order of `store::sum`.
    fn counts(&self) -> [i64; 5] {
        [
            self.input,
            self.output,
            self.cache_read,
            self.cache_write,
            self.reasoning,
        ]
    }

    /// What these totals have beyond `have`.
    fn beyond(&self, have: [i64; 5], model: Option<String>) -> Increment {
        let counts = self.counts();
        let more = |n: usize| (counts[n] - have[n]).max(0);
        Increment {
            input: more(0),
            output: more(1),
            cache_read: more(2),
            cache_write: more(3),
            reasoning: more(4),
            model,
            ..Increment::default()
        }
    }
}

fn totals(total: &Value) -> (i64, i64, i64, i64, i64) {
    let cached = number(total, "cachedInputTokens").max(number(total, "cached_input_tokens"));
    let input = number(total, "inputTokens").max(number(total, "input_tokens"));
    let output = number(total, "outputTokens").max(number(total, "output_tokens"));
    let write =
        number(total, "cacheWriteInputTokens").max(number(total, "cache_write_input_tokens"));
    let reasoning =
        number(total, "reasoningOutputTokens").max(number(total, "reasoning_output_tokens"));
    ((input - cached).max(0), output, cached, write, reasoning)
}

fn snapshot(total: &Value, last: Option<&Value>, window: Option<i64>) -> Snapshot {
    let (input, output, cache_read, cache_write, reasoning) = totals(total);
    let context_used = last.map(|l| {
        number(l, "inputTokens").max(number(l, "input_tokens"))
            + number(l, "cacheWriteInputTokens").max(number(l, "cache_write_input_tokens"))
    });
    Snapshot {
        input,
        output,
        cache_read,
        cache_write,
        reasoning,
        context_window: window,
        context_used,
    }
}

/// The `params` of `thread/tokenUsage/updated`: `tokenUsage.total`, `last`, `modelContextWindow`.
pub fn from_update(params: &Value) -> Option<Snapshot> {
    let usage = params.get("tokenUsage")?;
    Some(snapshot(
        usage.get("total")?,
        usage.get("last"),
        usage.get("modelContextWindow").and_then(Value::as_i64),
    ))
}

/// The payload of a rollout `event_msg` `token_count` line; `None` for the lines that only carry
/// rate limits (`info` null).
pub fn from_rollout(payload: &Value) -> Option<Snapshot> {
    let info = payload.get("info").filter(|i| i.is_object())?;
    Some(snapshot(
        info.get("total_token_usage")?,
        info.get("last_token_usage"),
        info.get("model_context_window").and_then(Value::as_i64),
    ))
}

/// `account/read` → `account.type`: `chatgpt` is a subscription, `apiKey` an API key; and the
/// notification `account/updated` → `authMode` `chatgpt` or `apikey`.
pub fn billing_of_account(value: &Value) -> Option<&'static str> {
    let kind = value
        .get("account")
        .and_then(|a| a.get("type"))
        .or_else(|| value.get("authMode"))
        .and_then(Value::as_str)?;
    match kind.to_ascii_lowercase().as_str() {
        "chatgpt" => Some("subscription"),
        "apikey" => Some("api"),
        _ => None,
    }
}

/// The text of `codex login status` (section 17.2).
pub fn billing_of_login_status(text: &str) -> Option<&'static str> {
    if text.contains("Logged in using ChatGPT") {
        Some("subscription")
    } else if text.contains("Logged in using an API key") {
        Some("api")
    } else {
        None
    }
}

/// Stores the difference between `snap` and what the session holds, as the usage of `model`: the
/// totals are the thread's, whichever models it used before. The daemon of an attached session
/// names no model with a total, so it is the one the session has then. The context fill and window
/// are kept even when no token was added. What sub-agents' threads told is not in these totals.
pub fn apply(
    c: &Connection,
    session: i64,
    at: i64,
    source: &str,
    snap: &Snapshot,
    model: Option<&str>,
    billing: Option<&'static str>,
) -> anyhow::Result<Recorded> {
    let mut have = sum(c, session)?;
    for helper in threads_told(c, session)?.values() {
        for (own, theirs) in have.iter_mut().zip(helper) {
            *own -= theirs;
        }
    }
    let extras = Extras {
        billing,
        context_window: snap.context_window,
        context_used: snap.context_used,
        reported: Some(true),
    };
    let inc = snap.beyond(have, model_of(c, session, model)?);
    let done = record(c, session, at, source, None, &inc, &extras)?;
    totals_told(c, session, at)?;
    Ok(done)
}

/// `apply` for `thread`, a sub-agent's: its totals are its own, and it says nothing of the
/// session's context.
pub fn apply_subagent(
    c: &Connection,
    session: i64,
    at: i64,
    source: &str,
    thread: &str,
    snap: &Snapshot,
    model: Option<&str>,
) -> anyhow::Result<Recorded> {
    let have = threads_told(c, session)?.remove(thread).unwrap_or_default();
    let extras = Extras {
        reported: Some(true),
        ..Extras::default()
    };
    let inc = snap.beyond(have, model_of(c, session, model)?);
    let done = record(c, session, at, source, None, &inc, &extras)?;
    thread_told(c, session, thread, snap.counts())?;
    totals_told(c, session, at)?;
    Ok(done)
}

fn model_of(c: &Connection, session: i64, named: Option<&str>) -> anyhow::Result<Option<String>> {
    Ok(match named {
        Some(model) => Some(model.to_owned()),
        None => c.query_row("SELECT model FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MAIN: &str = include_str!("../../tests/journal/fixtures/codex-app-server-0.177.4.jsonl");
    const ROLLOUT: &str = include_str!("../../tests/journal/fixtures/codex-0.177.4-rollout.jsonl");

    fn last_update() -> Snapshot {
        let mut found = None;
        for line in MAIN.lines().filter(|l| !l.trim().is_empty()) {
            let v: Value = serde_json::from_str(line).unwrap();
            let msg = &v["msg"];
            if v["dir"] == "in" && msg["method"] == "thread/tokenUsage/updated" {
                found = from_update(&msg["params"]);
            }
        }
        found.expect("the recording has token updates")
    }

    // U2 of docs/extension.md section 17.4.
    #[test]
    fn the_last_update_of_the_recording_is_the_total_without_cache() {
        let snap = last_update();
        assert_eq!(snap.context_window, Some(258_400));
        // Input never includes the cached input.
        let mut raw = None;
        for line in MAIN.lines().filter(|l| !l.trim().is_empty()) {
            let v: Value = serde_json::from_str(line).unwrap();
            if v["dir"] == "in" && v["msg"]["method"] == "thread/tokenUsage/updated" {
                raw = Some(v["msg"]["params"]["tokenUsage"]["total"].clone());
            }
        }
        let raw = raw.unwrap();
        assert_eq!(
            snap.input,
            raw["inputTokens"].as_i64().unwrap() - raw["cachedInputTokens"].as_i64().unwrap()
        );
        assert_eq!(snap.cache_read, raw["cachedInputTokens"].as_i64().unwrap());
        assert_eq!(snap.output, raw["outputTokens"].as_i64().unwrap());
    }

    // U2 of docs/extension.md section 17.4.
    /// The totals are the thread's: a new model does not bring the old one's tokens again.
    #[test]
    fn a_thread_that_changes_its_model_keeps_its_totals() {
        let mut journal = crate::journal::Journal::memory().unwrap();
        let id = super::super::store::tests::session(&mut journal);
        let total = |input: i64, output: i64| Snapshot {
            input,
            output,
            cache_read: 0,
            cache_write: 0,
            reasoning: 0,
            context_window: None,
            context_used: None,
        };
        for (at, snap, model) in [
            (1, total(100, 10), "gpt-5.5"),
            (2, total(250, 30), "gpt-5.5-mini"),
        ] {
            journal
                .transact(|c| apply(c, id, at, "stream", &snap, Some(model), None))
                .unwrap();
        }
        let rows: Vec<(String, i64, i64)> = journal
            .db()
            .prepare("SELECT model, input, output FROM usage_events ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            rows,
            [
                ("gpt-5.5".to_owned(), 100, 10),
                ("gpt-5.5-mini".to_owned(), 150, 20)
            ]
        );
    }

    /// An attached session hears each total twice: from the daemon, which names no model, and from
    /// the thread's rollout, which does. In both orders it is one total of the session's model.
    #[test]
    fn a_total_that_two_channels_tell_counts_once_for_the_sessions_model() {
        for order in [[None, Some("gpt-5.5")], [Some("gpt-5.5"), None]] {
            let mut journal = crate::journal::Journal::memory().unwrap();
            let id = super::super::store::tests::session(&mut journal);
            journal
                .db()
                .execute("UPDATE sessions SET model='gpt-5.5' WHERE id=?1", [id])
                .unwrap();
            for (at, input, output) in [(1, 100, 10), (2, 250, 30)] {
                let snap = Snapshot {
                    input,
                    output,
                    cache_read: 40 * at,
                    cache_write: 0,
                    reasoning: 0,
                    context_window: None,
                    context_used: None,
                };
                for model in order {
                    journal
                        .transact(|c| apply(c, id, at, "stream", &snap, model, None))
                        .unwrap();
                }
            }
            let rows: Vec<(Option<String>, i64, i64, i64)> = journal
                .db()
                .prepare("SELECT model, input, output, cache_read FROM usage_events ORDER BY id")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            let model = Some("gpt-5.5".to_owned());
            assert_eq!(
                rows,
                [(model.clone(), 100, 10, 40), (model, 150, 20, 40)],
                "{order:?}"
            );
        }
    }

    // U3 of docs/extension.md section 17.4.
    #[test]
    fn the_rollout_ends_at_the_totals_of_its_last_token_count() {
        let mut last = None;
        for line in ROLLOUT.lines().filter(|l| !l.trim().is_empty()) {
            let v: Value = serde_json::from_str(line).unwrap();
            if v["type"] == "event_msg"
                && v["payload"]["type"] == "token_count"
                && let Some(snap) = from_rollout(&v["payload"])
            {
                last = Some(snap);
            }
        }
        let snap = last.unwrap();
        assert_eq!(snap.context_window, Some(258_400));
        assert!(snap.input > 0 && snap.cache_read > 0);
    }

    // U3 of docs/extension.md section 17.4.
    #[test]
    fn a_rollout_and_the_app_server_give_the_same_totals() {
        let totals = json!({
            "inputTokens": 31_876, "cachedInputTokens": 22_026, "cacheWriteInputTokens": 0,
            "outputTokens": 181, "reasoningOutputTokens": 40, "totalTokens": 32_057
        });
        let update = json!({"threadId": "t", "turnId": "u", "tokenUsage": {
            "total": totals, "last": totals, "modelContextWindow": 258_400}});
        let rollout = json!({"type": "token_count", "info": {
            "total_token_usage": {
                "input_tokens": 31_876, "cached_input_tokens": 22_026,
                "cache_write_input_tokens": 0, "output_tokens": 181,
                "reasoning_output_tokens": 40, "total_tokens": 32_057},
            "last_token_usage": {
                "input_tokens": 31_876, "cached_input_tokens": 22_026,
                "cache_write_input_tokens": 0, "output_tokens": 181,
                "reasoning_output_tokens": 40, "total_tokens": 32_057},
            "model_context_window": 258_400}});
        let a = from_update(&update).unwrap();
        let b = from_rollout(&rollout).unwrap();
        assert_eq!(a, b);
        // Input never includes the cached input.
        assert_eq!(
            (a.input, a.cache_read, a.output, a.reasoning),
            (9_850, 22_026, 181, 40)
        );
        // A token_count line with only rate limits has no totals.
        assert!(from_rollout(&json!({"type": "token_count", "info": null})).is_none());
    }

    // U2 of docs/extension.md section 17.4.
    #[test]
    fn billing_follows_the_account() {
        assert_eq!(
            billing_of_account(&json!({"account": {"type": "chatgpt", "email": "x"}})),
            Some("subscription")
        );
        assert_eq!(
            billing_of_account(&json!({"account": {"type": "apiKey"}})),
            Some("api")
        );
        assert_eq!(
            billing_of_account(&json!({"authMode": "apikey"})),
            Some("api")
        );
        assert_eq!(billing_of_account(&json!({"account": null})), None);
        assert_eq!(
            billing_of_login_status("Logged in using ChatGPT"),
            Some("subscription")
        );
        assert_eq!(
            billing_of_login_status("Logged in using an API key - sk-***"),
            Some("api")
        );
    }
}
