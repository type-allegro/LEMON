//! The text an agent writes at this moment (docs/extension.md section 6.4). It is shown and never
//! kept: `sessions.now` holds its last characters while the message is written and is NULL again
//! once the message is complete, a tool call starts, the turn ends, or the process or host does.
use crate::{
    api::ApiResult,
    journal::{Journal, internal},
};
use rusqlite::params;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

/// At most four updates a second.
pub const EVERY: Duration = Duration::from_millis(250);
/// The characters `DOING` shows.
const TAIL: usize = 120;

/// What one message of the agent holds so far.
#[derive(Debug, Default)]
pub struct Writing {
    /// The agent's item, when the stream names one: another item is another message.
    item: String,
    since: i64,
    tail: String,
    shown: String,
    shown_at: Option<Instant>,
    /// A thread waits to show what came since `shown_at`.
    pub timer: bool,
}

impl Writing {
    /// Takes the next piece of the text at `now`.
    pub fn push(&mut self, item: &str, piece: &str, now: i64) {
        if self.tail.is_empty() || self.item != item {
            item.clone_into(&mut self.item);
            self.since = now;
            self.tail.clear();
        }
        self.tail.push_str(piece);
        let extra = self.tail.chars().count().saturating_sub(TAIL);
        if let Some((at, _)) = self.tail.char_indices().nth(extra) {
            self.tail.drain(..at);
        }
    }

    /// How long the next update waits: nothing for the first one.
    pub fn wait(&self) -> Duration {
        self.shown_at
            .map_or(Duration::ZERO, |at| EVERY.saturating_sub(at.elapsed()))
    }

    /// The record to store, or `None` when the text did not change since the last one.
    pub fn show(&mut self) -> Option<Value> {
        if self.tail.trim().is_empty() || self.tail == self.shown {
            return None;
        }
        self.shown.clone_from(&self.tail);
        self.shown_at = Some(Instant::now());
        Some(
            json!({ "activity": "writing", "since": self.since, "text": { "args": { "text": self.tail } } }),
        )
    }

    /// Ends the message. Returns whether a record of it is stored.
    pub fn end(&mut self) -> bool {
        self.tail.clear();
        !std::mem::take(&mut self.shown).is_empty()
    }
}

/// Stores what `session` writes now, or that it writes nothing. The session gets a new `seq`, so
/// `journal.wait` wakes the window; no event is made.
pub fn store(j: &mut Journal, session: i64, now: Option<&Value>) -> ApiResult<()> {
    let now = now.map(Value::to_string);
    j.transact(|c| {
        let changed: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND now IS NOT ?2)",
            params![session, now],
            |r| r.get(0),
        )?;
        if changed {
            let seq: i64 = c.query_row(
                "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                [],
                |r| r.get(0),
            )?;
            c.execute(
                "UPDATE sessions SET now=?2, seq=?3 WHERE id=?1",
                params![session, now, seq],
            )?;
        }
        Ok(())
    })
    .map_err(internal)
}

/// No agent of an earlier host writes any more.
pub fn forget(j: &mut Journal) -> ApiResult<()> {
    let left: Vec<i64> = {
        let mut stmt = j
            .db()
            .prepare("SELECT id FROM sessions WHERE now IS NOT NULL")
            .map_err(internal)?;
        stmt.query_map([], |r| r.get(0))
            .map_err(internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)?
    };
    left.iter().try_for_each(|session| store(j, *session, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_text_keeps_its_last_120_characters_and_waits_for_its_turn() {
        let mut writing = Writing::default();
        assert_eq!(writing.wait(), Duration::ZERO);
        writing.push("a", &"가".repeat(200), 5);
        writing.push("a", "끝", 9);
        let shown = writing.show().unwrap();
        let text = shown["text"]["args"]["text"].as_str().unwrap();
        assert_eq!(text.chars().count(), 120);
        assert!(text.ends_with("가끝"));
        assert_eq!(shown["since"], 5);
        // No write while the text does not change, and none before its time.
        assert!(writing.show().is_none());
        assert!(writing.wait() > Duration::ZERO);
        // Another message begins anew.
        writing.push("b", "Next", 12);
        let next = writing.show().unwrap();
        assert_eq!(next["text"]["args"]["text"], "Next");
        assert_eq!(next["since"], 12);
        assert!(writing.end());
        assert!(!writing.end());
        // The rate holds from one message to the next.
        writing.push("c", "x", 13);
        assert!(writing.wait() > Duration::ZERO);
    }
}
