//! Cursor usage (docs/extension.md section 17.2). An interactive turn tells its counts in the
//! payloads of `stop` and `afterAgentResponse`, the same in both, and in both hook channels
//! (section 4.6). `cursor-agent -p` runs neither hook; with `--output-format stream-json` it ends
//! with a `result` line whose `usage` carries them (EX4). A turn is one row, whoever tells it.
//! Cursor's transcripts carry no counts, so a session seen only through them, or through the hooks
//! of `-p`, is `reported: false`.
use super::store::{
    Extras, Increment, PAIRED, Recorded, SAME_CALL_MS, also, complete, key_of, known, record,
    refresh, rewrite,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

/// The sources of the rows of Cursor: its stream, and its hooks.
const STREAM: &str = "cursor-stream";
const HOOK: &str = "cursor-hook";

/// What a report of Cursor says besides tokens: the counts are its own, and it runs on a plan.
fn plan() -> Extras {
    Extras {
        billing: Some("subscription"),
        reported: Some(true),
        ..Extras::default()
    }
}

fn number(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

/// The increment of a stream-json `result` line, or `None` for any other line or a result
/// without `usage`. The key names the run, so the same result piped twice is counted once.
pub fn from_result(line: &Value) -> Option<(String, Increment)> {
    if line.get("type").and_then(Value::as_str) != Some("result") {
        return None;
    }
    let usage = line.get("usage").filter(|u| u.is_object())?;
    let key = format!(
        "cursor\n{}\n{}",
        line.get("session_id").and_then(Value::as_str).unwrap_or(""),
        line.get("request_id").and_then(Value::as_str).unwrap_or("")
    );
    let inc = Increment {
        input: number(usage, "inputTokens"),
        output: number(usage, "outputTokens"),
        cache_read: number(usage, "cacheReadTokens"),
        cache_write: number(usage, "cacheWriteTokens"),
        reasoning: number(usage, "reasoningTokens"),
        model: line.get("model").and_then(Value::as_str).map(str::to_owned),
        ..Increment::default()
    };
    Some((key, inc))
}

/// Stores the `result` line of a Cursor stream in `session`: the session's counts become
/// `reported`, its billing a Cursor plan (`subscription`).
pub fn apply(c: &Connection, session: i64, at: i64, line: &Value) -> Result<Recorded> {
    let Some((mut key, inc)) = from_result(line) else {
        return Ok(Recorded::Duplicate);
    };
    if key.ends_with('\n') {
        // A result with neither a request nor a duration: the counts identify it.
        key.push_str(&format!("{}:{}:{}", inc.input, inc.output, inc.cache_read));
    }
    // Whether the stream counts the cached input in `inputTokens` or beside it, a row of the hooks
    // holds the rest.
    let uncached = inc.input - inc.cache_read - inc.cache_write;
    if !known(c, session, &key)?
        && let Some(event) = same_turn(c, session, at, HOOK, &inc, uncached)?
    {
        pair(c, session, &key, event)?;
        complete(c, session, event, &inc)?;
        return Ok(Recorded::Duplicate);
    }
    record(c, session, at, STREAM, Some(&key), &inc, &plan())
}

/// The counts of the turn that a `stop` or `afterAgentResponse` payload tells, or `None` when it has
/// none. Its `input_tokens` holds the cached input too. The key names the turn as the key of a
/// stream does: by the conversation and the prompt.
pub fn from_hook(payload: &Value) -> Option<(String, Increment)> {
    let name = |key: &str| payload.get(key).and_then(Value::as_str).unwrap_or("");
    let (conversation, turn) = (name("conversation_id"), name("generation_id"));
    // `-p` names every turn like the conversation, so nothing tells one from the next.
    if turn.is_empty() || turn == conversation {
        return None;
    }
    let (cache_read, cache_write) = (
        number(payload, "cache_read_tokens"),
        number(payload, "cache_write_tokens"),
    );
    let inc = Increment {
        input: (number(payload, "input_tokens") - cache_read - cache_write).max(0),
        output: number(payload, "output_tokens"),
        cache_read,
        cache_write,
        model: payload
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_owned),
        ..Increment::default()
    };
    (!inc.is_empty()).then(|| (format!("cursor\n{conversation}\n{turn}"), inc))
}

/// Stores the counts a hook payload tells of its turn, once for the turn: `stop` and
/// `afterAgentResponse` tell the same ones, in each hook channel. When a later report of the turn
/// has more, its row grows to that.
pub fn apply_hook(c: &Connection, session: i64, at: i64, payload: &Value) -> Result<Recorded> {
    let Some((key, inc)) = from_hook(payload) else {
        return Ok(Recorded::Duplicate);
    };
    if known(c, session, &key)? {
        let changed = c.execute(
            "UPDATE usage_events SET input=MAX(input, ?4), output=MAX(output, ?5),
               cache_read=MAX(cache_read, ?6), cache_write=MAX(cache_write, ?7)
             WHERE source=?3 AND event=(SELECT event FROM calls WHERE session=?1 AND call=?2)
               AND (input<?4 OR output<?5 OR cache_read<?6 OR cache_write<?7)",
            params![
                session,
                key_of(&key),
                HOOK,
                inc.input,
                inc.output,
                inc.cache_read,
                inc.cache_write
            ],
        )?;
        if changed > 0 {
            let event = c.query_row(
                "SELECT event FROM calls WHERE session=?1 AND call=?2",
                params![session, key_of(&key)],
                |r| r.get(0),
            )?;
            rewrite(c, session, event)?;
        }
        return Ok(Recorded::Duplicate);
    }
    let whole = inc.input + inc.cache_read + inc.cache_write;
    if let Some(event) = same_turn(c, session, at, STREAM, &inc, whole)? {
        pair(c, session, &key, event)?;
        refresh(c, session, &plan())?;
        return Ok(Recorded::Duplicate);
    }
    record(c, session, at, HOOK, Some(&key), &inc, &plan())
}

/// The row that the other `source` stored for the turn with the counts `inc`, when its key names the
/// turn otherwise: the same counts (its input `inc.input` or `input`), told within the hour, and no
/// pair of another turn yet.
fn same_turn(
    c: &Connection,
    session: i64,
    at: i64,
    source: &str,
    inc: &Increment,
    input: i64,
) -> Result<Option<i64>> {
    Ok(c.query_row(
        "SELECT u.event FROM usage_events u
         WHERE u.session=?1 AND u.source=?2 AND u.input IN (?3, ?4) AND u.output=?5
           AND u.cache_read=?6 AND u.cache_write=?7 AND ABS(u.at-?8)<=?9
           AND NOT EXISTS (SELECT 1 FROM calls k WHERE k.session=?1 AND k.call=?10 || u.event)
         ORDER BY ABS(u.at-?8), u.id LIMIT 1",
        params![
            session,
            source,
            inc.input,
            input,
            inc.output,
            inc.cache_read,
            inc.cache_write,
            at,
            SAME_CALL_MS,
            key_of(PAIRED)
        ],
        |r| r.get(0),
    )
    .optional()?)
}

/// Notes that the row of `event` is the turn `key` too, and that it has its pair.
fn pair(c: &Connection, session: i64, key: &str, event: i64) -> Result<()> {
    also(c, session, &format!("{PAIRED}{event}"), event)?;
    also(c, session, key, event)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_result_of_a_stream_has_the_counts_of_ex4() {
        let line = json!({
            "type": "result", "subtype": "success", "session_id": "s", "request_id": "r1",
            "usage": {"inputTokens": 1200, "outputTokens": 310, "cacheReadTokens": 4000,
                      "cacheWriteTokens": 90, "reasoningTokens": 12}
        });
        let (key, inc) = from_result(&line).unwrap();
        assert_eq!(key, "cursor\ns\nr1");
        assert_eq!(
            (
                inc.input,
                inc.output,
                inc.cache_read,
                inc.cache_write,
                inc.reasoning
            ),
            (1200, 310, 4000, 90, 12)
        );
        assert!(from_result(&json!({"type": "assistant"})).is_none());
        assert!(from_result(&json!({"type": "result"})).is_none());
    }

    /// The end of an interactive turn as cursor-agent 2026.12.15 tells it (the counts of the capture
    /// `cursor-agent-both-hooks.jsonl`).
    fn ended(hook: &str, turn: &str) -> Value {
        json!({"hook_event_name": hook, "conversation_id": "c", "generation_id": turn,
               "model": "grok-4.7-medium", "input_tokens": 94923, "output_tokens": 514,
               "cache_read_tokens": 87040, "cache_write_tokens": 0})
    }

    /// The result of a stream with the counts of that turn, its input counted as `input`.
    fn streamed(request: &str, input: i64) -> Value {
        json!({"type": "result", "session_id": "c", "request_id": request,
               "usage": {"inputTokens": input, "outputTokens": 514, "cacheReadTokens": 87040,
                         "cacheWriteTokens": 0, "reasoningTokens": 40}})
    }

    enum Told {
        Hook(Value),
        Stream(Value),
    }

    /// What a session holds after reports 1 s apart: its rows `(source, input, output, cache read,
    /// reasoning)` and its `Usage`.
    fn rows_of(reports: &[Told]) -> (Vec<(String, [i64; 4])>, Value) {
        let mut journal = crate::journal::Journal::memory().unwrap();
        let id = super::super::store::tests::session(&mut journal);
        journal
            .db()
            .execute("UPDATE sessions SET actor='cursor', tool='cursor'", [])
            .unwrap();
        for (n, told) in reports.iter().enumerate() {
            let at = 1000 * (n as i64 + 1);
            journal
                .transact(|c| match told {
                    Told::Hook(payload) => apply_hook(c, id, at, payload),
                    Told::Stream(line) => apply(c, id, at, line),
                })
                .unwrap();
        }
        let c = journal.db();
        let rows = c
            .prepare(
                "SELECT source, input, output, cache_read, reasoning FROM usage_events ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((r.get(0)?, [r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?]))
            })
            .unwrap()
            .map(rusqlite::Result::unwrap)
            .collect();
        let usage: Option<String> = c
            .query_row("SELECT usage FROM sessions", [], |r| r.get(0))
            .unwrap();
        // The event of each row says what the row says.
        let differing: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM usage_events u JOIN events e ON e.id=u.event
                 WHERE json_extract(e.detail,'$.input')<>u.input
                   OR json_extract(e.detail,'$.output')<>u.output",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(differing, 0);
        let usage = usage.map_or(Value::Null, |u| serde_json::from_str(&u).unwrap());
        (rows, usage)
    }

    #[test]
    fn u8_an_interactive_turn_is_one_row_without_the_cached_input() {
        use Told::Hook;
        let turn = || ("cursor-hook".to_owned(), [7883, 514, 87040, 0]);
        let (rows, usage) = rows_of(&[
            Hook(ended("afterAgentResponse", "g1")),
            Hook(ended("stop", "g1")),
            Hook(ended("stop", "g1")),
        ]);
        assert_eq!(rows, [turn()]);
        assert_eq!(usage["reported"], true);
        assert_eq!(usage["billing"], "subscription");
        assert_eq!(usage["total"], 95_437);
        assert_eq!(usage["models"][0]["model"], "grok-4.7-medium");
        // The next prompt is another turn, also with the same counts.
        let (rows, _) = rows_of(&[Hook(ended("stop", "g1")), Hook(ended("stop", "g2"))]);
        assert_eq!(rows, [turn(), turn()]);
    }

    #[test]
    fn u8_a_later_report_of_the_turn_with_more_raises_its_row() {
        let mut first = ended("afterAgentResponse", "g1");
        first["input_tokens"] = json!(40_000);
        first["cache_read_tokens"] = json!(38_000);
        first["output_tokens"] = json!(100);
        let more = ended("stop", "g1");
        let (rows, usage) = rows_of(&[
            Told::Hook(first.clone()),
            Told::Hook(more),
            Told::Hook(first),
        ]);
        assert_eq!(rows, [("cursor-hook".to_owned(), [7883, 514, 87040, 0])]);
        assert_eq!(usage["total"], 95_437);
    }

    #[test]
    fn u8_a_turn_that_the_stream_tells_too_is_one_row() {
        use Told::{Hook, Stream};
        // Under another name or the same one, and with the cached input counted or not.
        for request in ["r1", "g1"] {
            for input in [94_923, 7883] {
                let (rows, usage) = rows_of(&[
                    Stream(streamed(request, input)),
                    Hook(ended("afterAgentResponse", "g1")),
                    Hook(ended("stop", "g1")),
                ]);
                assert_eq!(
                    rows,
                    [("cursor-stream".to_owned(), [input, 514, 87040, 40])],
                    "{request} {input}, the stream first"
                );
                assert_eq!(usage["reported"], true);
            }
        }
        for input in [94_923, 7883] {
            let (rows, _) = rows_of(&[
                Hook(ended("stop", "g1")),
                Stream(streamed("r1", input)),
                Hook(ended("afterAgentResponse", "g1")),
            ]);
            // The stream knows the thinking tokens too.
            assert_eq!(rows, [("cursor-hook".to_owned(), [7883, 514, 87040, 40])]);
        }
        // One result stands for one turn.
        let (rows, _) = rows_of(&[
            Stream(streamed("r1", 7883)),
            Hook(ended("stop", "g1")),
            Hook(ended("stop", "g2")),
        ]);
        assert_eq!(rows.len(), 2);
    }

    #[test]
    fn u8_a_payload_without_counts_or_of_print_mode_reports_nothing() {
        let mut bare = ended("stop", "g1");
        for key in [
            "input_tokens",
            "output_tokens",
            "cache_read_tokens",
            "cache_write_tokens",
        ] {
            bare.as_object_mut().unwrap().remove(key);
        }
        let mut zero = ended("stop", "g1");
        for key in ["input_tokens", "output_tokens", "cache_read_tokens"] {
            zero[key] = json!(0);
        }
        let mut unnamed = ended("stop", "g1");
        unnamed.as_object_mut().unwrap().remove("generation_id");
        for payload in [bare, zero, unnamed, ended("stop", "c")] {
            let (rows, usage) = rows_of(&[Told::Hook(payload.clone())]);
            assert_eq!(rows, [], "{payload}");
            assert_eq!(usage, Value::Null, "{payload}");
        }
    }

    /// U8, its second half (docs/extension.md sections 17.1, 17.2): a Cursor session seen only
    /// through its hooks has no token counts, so `usage.show` answers `reported: false`, also once
    /// a channel stored the session's `Usage` without counts (`store::refresh`, as the transcript
    /// reader does with an empty increment). The run's stream result then reports the counts.
    #[test]
    fn u8_a_session_seen_only_through_hooks_has_reported_false() {
        use crate::{
            api::{ErrorKind, fail},
            journal::{Journal, Shared, SpoolDoc},
        };
        const T0: i64 = 1_797_000_000_000;
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("main");
        std::fs::create_dir_all(main.join(".git")).unwrap();
        std::fs::write(main.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let shared = Shared::with_journal(&main, Journal::memory().unwrap());
        let cwd = main.to_string_lossy().into_owned();
        let hook = |at: i64, payload: Value| {
            let doc = SpoolDoc {
                v: 1,
                source: "cursor".to_owned(),
                phase: "post".to_owned(),
                at,
                cwd: cwd.clone(),
                pid: 1,
                payload,
                files: vec![],
            };
            shared
                .with(|j| {
                    j.ingest_document(&doc, None)
                        .map_err(|_| fail(ErrorKind::Internal, "the hook was not stored"))
                })
                .unwrap();
        };
        hook(
            T0,
            json!({"hook_event_name": "beforeSubmitPrompt", "conversation_id": "u8-conv",
                   "generation_id": "g1", "prompt": "Add a helper", "cwd": cwd}),
        );
        hook(
            T0 + 1,
            json!({"hook_event_name": "afterAgentResponse", "conversation_id": "u8-conv",
                   "generation_id": "g1", "text": "I added the helper.", "cwd": cwd}),
        );
        let (workspace, session): (String, i64) = shared
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row(
                        "SELECT workspace, id FROM sessions WHERE actor='cursor'",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .unwrap())
            })
            .unwrap();
        let shown = || -> Value {
            crate::usage::call_method(
                &shared,
                "usage.show",
                &json!({"workspace": workspace, "session": session}),
                T0 + 10,
            )
            .unwrap()["usage"]
                .clone()
        };
        let stored = || -> Value {
            shared
                .with(|j| {
                    let text: Option<String> = j
                        .db_for_tests()
                        .query_row("SELECT usage FROM sessions WHERE id=?1", [session], |r| {
                            r.get(0)
                        })
                        .unwrap();
                    Ok(text.map_or(Value::Null, |t| serde_json::from_str(&t).unwrap()))
                })
                .unwrap()
        };
        let in_db = |f: &dyn Fn(&Connection) -> anyhow::Result<Recorded>| {
            shared
                .with(|j| {
                    j.transact(f)
                        .map_err(|_| fail(ErrorKind::Internal, "the usage was not stored"))
                })
                .unwrap()
        };

        // Only hooks: no `Usage` stored, and none reported.
        assert_eq!(stored(), Value::Null);
        let usage = shown();
        assert_eq!(usage["reported"], false);
        assert_eq!(usage["total"], 0);

        // A channel stores the record without counts: it says `reported: false` too.
        let empty = in_db(&|c| {
            record(
                c,
                session,
                T0 + 2,
                "transcript",
                None,
                &Increment::default(),
                &Extras::default(),
            )
        });
        assert_eq!(empty, Recorded::Duplicate);
        assert_eq!(stored()["reported"], false);
        let usage = shown();
        assert_eq!(usage["reported"], false);
        assert_eq!(usage["total"], 0);

        // The stream of a run of the same conversation reports its counts.
        let line = json!({"type": "result", "subtype": "success", "session_id": "u8-conv",
                          "request_id": "r1",
                          "usage": {"inputTokens": 1200, "outputTokens": 310,
                                    "cacheReadTokens": 4000, "cacheWriteTokens": 90,
                                    "reasoningTokens": 12}});
        assert!(matches!(
            in_db(&|c| apply(c, session, T0 + 3, &line)),
            Recorded::Added(_)
        ));
        let usage = shown();
        assert_eq!(usage["reported"], true);
        assert_eq!(usage["input"], 1200);
        assert_eq!(usage["total"], 1200 + 310 + 4000 + 90);
        assert_eq!(usage["billing"], "subscription");
    }
}
