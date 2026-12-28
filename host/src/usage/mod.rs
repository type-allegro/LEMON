//! Tokens and cost (docs/extension.md section 17).
//!
//! The host stores tokens, never prices: the app computes estimates from the per-model
//! counts with its dated price table (section 17.3). `store` keeps one `usage` event per model
//! call, once per key; `claude`, `codex` and `cursor` read what each tool reports; `usage.show`
//! answers with the `Usage` of a workspace, a session or an episode.
pub mod claude;
pub mod codex;
pub mod cursor;
pub mod store;

use crate::{
    api::{ApiResult, ErrorKind, refuse},
    coded,
    coded::Coded,
    journal::Shared,
    rpc::call,
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use store::{aggregate, sessions_with_usage};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ShowParams {
    workspace: String,
    session: Option<i64>,
    episode: Option<i64>,
    since: Option<i64>,
    until: Option<i64>,
}

fn internal<E>(_: E) -> crate::api::ApiError {
    refuse(
        ErrorKind::Internal,
        coded!(
            "usage.refused.internal",
            json!({}),
            "LEMON's background program could not do this."
        ),
    )
}

fn unknown(said: Coded) -> crate::api::ApiError {
    refuse(ErrorKind::NotFound, said)
}

/// The billing of several sessions: the same kind for all, else `unknown`.
fn common_billing(kinds: &[String]) -> &'static str {
    match kinds.split_first() {
        Some((first, rest)) if rest.iter().all(|k| k == first) => match first.as_str() {
            "subscription" => "subscription",
            "api" => "api",
            _ => "unknown",
        },
        _ => "unknown",
    }
}

/// `usage.show` (section 22.1): `{ usage, bySession }`. A session or an episode narrows the
/// answer; `since` (Unix ms) keeps the model calls made at or after it, and `until` those made up to it
/// (docs/desktop.md section 12.9).
fn show(journal: &Shared, p: &ShowParams) -> ApiResult<Value> {
    journal.with(|j| {
        let c = j.db();
        let known: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)",
                [&p.workspace],
                |r| r.get(0),
            )
            .map_err(internal)?;
        if !known {
            return Err(unknown(coded!(
                "usage.refused.unknownWorkspace",
                json!({}),
                "This project is not in the records."
            )));
        }
        let since = p.since.unwrap_or(0);
        let until = p.until.unwrap_or(i64::MAX);
        let one = |session: i64| -> ApiResult<Value> {
            let (stored, actor): (Option<String>, String) = c
                .query_row(
                    "SELECT usage, actor FROM sessions WHERE id=?1 AND workspace=?2",
                    params![session, p.workspace],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(internal)?
                .ok_or_else(|| {
                    unknown(coded!(
                        "usage.refused.unknownSession",
                        json!({}),
                        "This conversation is not in the records."
                    ))
                })?;
            let before: Value = stored
                .as_deref()
                .and_then(|t| serde_json::from_str(t).ok())
                .unwrap_or(Value::Null);
            let billing = before
                .get("billing")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let reported = before
                .get("reported")
                .and_then(Value::as_bool)
                .unwrap_or(actor != "cursor");
            aggregate(
                c,
                "session=?1 AND at>=?2 AND at<=?3",
                params![session, since, until],
                billing,
                reported,
                before.get("contextWindow").cloned().unwrap_or(Value::Null),
                before.get("contextUsed").cloned().unwrap_or(Value::Null),
            )
            .map_err(internal)
        };
        if let Some(session) = p.session {
            let usage = one(session)?;
            return Ok(json!({ "usage": usage.clone(), "bySession": [{ "session": session, "usage": usage }] }));
        }
        if let Some(episode) = p.episode {
            let session: Option<i64> = c
                .query_row(
                    "SELECT session FROM episodes WHERE id=?1 AND workspace=?2",
                    params![episode, p.workspace],
                    |r| r.get(0),
                )
                .optional()
                .map_err(internal)?;
            let session =
                session.ok_or_else(|| {
                    unknown(coded!(
                        "usage.refused.unknownEpisode",
                        json!({}),
                        "This work is not in the records."
                    ))
                })?;
            let whole = one(session)?;
            let usage = aggregate(
                c,
                "episode=?1 AND at>=?2 AND at<=?3",
                params![episode, since, until],
                whole["billing"].as_str().unwrap_or("unknown"),
                whole["reported"].as_bool().unwrap_or(true),
                whole["contextWindow"].clone(),
                whole["contextUsed"].clone(),
            )
            .map_err(internal)?;
            return Ok(json!({ "usage": usage, "bySession": [{ "session": session, "usage": whole }] }));
        }
        let mut by_session = Vec::new();
        let mut kinds = Vec::new();
        for session in sessions_with_usage(c, &p.workspace, p.since).map_err(internal)? {
            // One that used something only later is not in the answer.
            let began: bool = c
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM usage_events WHERE session=?1 AND at>=?2 AND at<=?3)",
                )
                .and_then(|mut stmt| stmt.query_row(params![session, since, until], |r| r.get(0)))
                .map_err(internal)?;
            if !began {
                continue;
            }
            let usage = one(session)?;
            kinds.push(usage["billing"].as_str().unwrap_or("unknown").to_owned());
            by_session.push(json!({ "session": session, "usage": usage }));
        }
        let usage = aggregate(
            c,
            "workspace=?1 AND at>=?2 AND at<=?3",
            params![p.workspace, since, until],
            common_billing(&kinds),
            true,
            Value::Null,
            Value::Null,
        )
        .map_err(internal)?;
        Ok(json!({ "usage": usage, "bySession": by_session }))
    })
}

/// The params of each method (docs/extension.md section 22.1).
pub fn params_of(method: &str) -> &'static [&'static str] {
    match method {
        "usage.show" => &["workspace", "session", "episode", "since", "until"],
        _ => &[],
    }
}

/// Answers one method of this module.
pub fn call_method(journal: &Shared, method: &str, params: &Value, _now: i64) -> ApiResult<Value> {
    match method {
        "usage.show" => call(params, |p: ShowParams| show(journal, &p)),
        _ => crate::rpc::unsupported_method(method, params, params_of(method)),
    }
}
