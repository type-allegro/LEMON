//! What became of a message LEMON sent (docs/extension.md section 7.1): one that did not reach the
//! agent says so on its prompt event, by the code of its summary, and so does one the agent never
//! confirmed. The timeline shows the note under the message.
use super::driver::Tool;
use crate::{
    api::ApiResult,
    coded,
    journal::{Journal, internal},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;

/// What is known about a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fate {
    /// The agent answered it, or began its turn.
    Taken,
    /// The agent refused it, or its process ended without having taken it.
    NotTaken,
    /// The agent got it and gave no answer, and its process goes on.
    Unknown,
}

/// Stores what became of the message of the prompt event `event`. The event gets a new `seq`, so
/// an open window reads it again.
pub fn mark(j: &mut Journal, tool: Tool, event: i64, fate: Fate) -> ApiResult<()> {
    j.transact(|c| {
        let stored: Option<(String, Option<String>)> = c
            .query_row(
                "SELECT summary, summary_code FROM events WHERE id=?1 AND kind='prompt'",
                [event],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((summary, before)) = stored else {
            return Ok(());
        };
        let text = summary.strip_prefix("Prompt: ").unwrap_or(&summary);
        let args = json!({ "text": text, "tool": tool.label() });
        let code = match fate {
            Fate::Taken => None,
            Fate::NotTaken => Some(coded!("summary.prompt.notDelivered", args, summary)),
            Fate::Unknown => Some(coded!("summary.prompt.deliveryUnknown", args, summary)),
        }
        .map(|code| serde_json::to_string(&code))
        .transpose()?;
        if code == before {
            return Ok(());
        }
        let seq: i64 = c.query_row(
            "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
            [],
            |r| r.get(0),
        )?;
        c.execute(
            "UPDATE events SET summary_code=?2, seq=?3 WHERE id=?1",
            params![event, code, seq],
        )?;
        Ok(())
    })
    .map_err(internal)
}

/// Whether the agent took none of the messages of `session`: it has no conversation to resume.
pub fn never_began(c: &Connection, session: i64) -> ApiResult<bool> {
    c.query_row(
        "SELECT COUNT(*) > 0 AND COUNT(*) = COALESCE(SUM(
           json_extract(summary_code, '$.code') = 'summary.prompt.notDelivered'), 0)
         FROM events WHERE session=?1 AND kind='prompt'",
        [session],
        |r| r.get(0),
    )
    .map_err(internal)
}
