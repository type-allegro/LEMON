//! What a transcript line means, before the journal stores it (docs/extension.md section 11.1):
//! the same facts a driven stream reports, plus usage, titles, edits with their text, and the
//! lines of types this host does not read (counted per name).
use crate::{
    approval::asks::Seen,
    journal::{Ran, SpoolFile},
    question::aside,
    session::{Fact, codex::Signal},
    usage::{codex::Snapshot, store::Increment},
};
use serde_json::Value;

/// The text an edit wrote, or the patch that describes it.
#[derive(Debug, Clone, PartialEq)]
pub enum EditKind {
    /// The whole new content of the file (a Claude Code `Write`, a Codex `add`).
    Full(String),
    /// Old and new text of a part of the file (an `Edit`, a `StrReplace`) or a unified patch.
    Patch {
        old: Option<String>,
        new: Option<String>,
        diff: Option<String>,
    },
    /// The file was deleted.
    Delete,
}

/// An edit a transcript names.
#[derive(Debug, Clone, PartialEq)]
pub struct Edit {
    pub at: i64,
    pub call: String,
    pub name: String,
    /// The file as the tool named it (absolute).
    pub path: String,
    pub kind: EditKind,
    /// What the file was before the edit, where the tool's answer says it: its text, or that there
    /// was none (a Claude Code `create`, a Codex `add`).
    pub before: Option<SpoolFile>,
    /// What the file was after it, in a conversation that called LEMON.
    pub after: After,
    /// The sub-agent that made it.
    pub subagent: Option<String>,
}

/// What the answer of an edit tool says of the file after the edit, beside what the tool was asked
/// for (docs/desktop.md section 6.4).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct After {
    /// The whole text.
    pub whole: Option<String>,
    /// A unified diff, which says where the change is.
    pub diff: Option<String>,
}

/// A file that was not there, as an edit's `before`.
pub fn no_file(path: &str) -> SpoolFile {
    SpoolFile {
        path: path.to_owned(),
        text: None,
        hash: None,
        size: None,
    }
}

/// How a turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// The agent finished it.
    Done,
    /// The agent finished it while a sub-agent works on in the background: the episode goes on
    /// (section 9.2).
    Interim,
    /// An error ended it. The agent runs no `Stop` hook then.
    Failed,
    /// The person stopped it. Claude Code and Codex run no `Stop` hook then.
    Interrupted,
}

/// A call as the agent's record names it, for the request that may wait for it.
#[derive(Debug, Clone)]
pub struct Asked {
    pub at: i64,
    /// The subagent that calls, `None` for the main conversation.
    pub child: Option<String>,
    pub call: String,
    pub tool: String,
    pub input: Value,
}

impl Asked {
    pub fn seen(self, how: Seen) -> Item {
        Item::Seen {
            at: self.at,
            child: self.child,
            call: self.call,
            tool: self.tool,
            input: self.input,
            how,
        }
    }
}

/// One thing a line says.
#[derive(Debug, Clone, PartialEq)]
pub enum Item {
    /// The items after it come from this line of a Cursor transcript (zero-based). Its lines have
    /// no ID and no time: the number is what a line's instruction and calls are known by
    /// (docs/extension.md section 11.4).
    Line {
        line: i64,
    },
    /// What the steps reader found in a line (docs/extension.md section 9.2): claims, plans and
    /// thinking facts. It comes before the facts of the same line, so that the events the line
    /// stores belong to its steps.
    Steps {
        parsed: crate::steps::Parsed,
    },
    Facts {
        at: i64,
        facts: Vec<Fact>,
    },
    /// The agent's text of a turn in a Claude Code transcript (docs/extension.md sections 3.3 and
    /// 11.2), with the phase the lines read so far give it: `commentary` once a tool call or more
    /// text followed it, `final` once the turn ended after it, `None` while no line after it
    /// tells. A reply stored with no phase gets one when a later line or the `Stop` hook tells.
    Reply {
        at: i64,
        id: String,
        text: String,
        phase: Option<&'static str>,
        /// The turn ended with it while a sub-agent works in the background (section 9.2): it is
        /// commentary, whatever the `Stop` hook said.
        background: bool,
    },
    /// The usage of one model call, once per `key`.
    Usage {
        at: i64,
        key: String,
        inc: Increment,
        context_used: Option<i64>,
        window: Option<i64>,
    },
    /// A thread's running totals (Codex).
    Snapshot {
        at: i64,
        snap: Snapshot,
        model: Option<String>,
    },
    Edit(Edit),
    /// A sub-agent made this call, which started one of its own: the row of that one has no other
    /// place for it (docs/extension.md section 4.2).
    Nested {
        call: String,
        subagent: String,
    },
    /// The agent stopped with an error in place of a reply; `key` names its line.
    Error {
        at: i64,
        key: String,
        text: String,
    },
    /// The turn ended at a usage limit of the agent, with its own sentence; `key` names the line. `until`
    /// is when the agent is free again, where that is said without a doubt (docs/inside.md section 10).
    Limit {
        at: i64,
        key: String,
        text: String,
        until: Option<i64>,
    },
    /// A session title the agent generated (`ai-title`) or a `summary` line.
    Title {
        at: i64,
        text: String,
    },
    /// The session's permission or plan mode.
    Mode {
        at: i64,
        mode: String,
    },
    /// The turn's duration (`system` / `turn_duration`).
    TurnDuration {
        at: i64,
        ms: i64,
    },
    /// The session's running cost as Claude Code reports it (`cost-state`).
    Cost {
        at: i64,
        usd: f64,
    },
    /// A tool call Cursor's transcript names, to be matched to what the hooks reported.
    Call {
        at: i64,
        line: i64,
        index: usize,
        name: String,
        input: Value,
    },
    /// The turn ended and the agent waits. The last item of its line.
    Idle {
        at: i64,
        end: End,
    },
    /// The duration line of a turn that had ended says otherwise than the lines before it whether a
    /// sub-agent works on in the background (section 9.2): the turn's episode is open only then.
    Recount {
        at: i64,
        waits: bool,
    },
    /// The agent went on after its turn had ended, with no prompt between: a `Stop` hook of the
    /// person's own sent it on.
    WentOn {
        at: i64,
    },
    /// A line about a call that somebody may have been asked about (docs/desktop.md section 7.8), of
    /// a called conversation only.
    Seen {
        at: i64,
        child: Option<String>,
        call: String,
        tool: String,
        input: Value,
        how: Seen,
    },
    /// When a call of a called conversation ran (docs/desktop.md section 6.7).
    Ran {
        at: i64,
        call: String,
        how: Ran,
    },
    /// What the person answered to the questions of a call.
    Answered {
        at: i64,
        call: String,
        answers: Value,
    },
    /// The agent asked the person something and goes on working (docs/desktop.md section 7.4).
    Aside {
        at: i64,
        asked: aside::Asked,
    },
    /// The person's message `text` is their answer to such questions.
    Replied {
        at: i64,
        id: String,
        text: String,
        replies: Vec<aside::Reply>,
    },
    /// A turn is over that the daemon told of. What follows from it for the session is in its process
    /// record.
    TurnOver {
        at: i64,
    },
    /// What the transcript says about the conversation itself: its ID, folder and model.
    Meta {
        at: i64,
        id: Option<String>,
        cwd: Option<String>,
        model: Option<String>,
        /// The conversation is a sub-agent's (Codex).
        subagent: bool,
    },
}

impl Item {
    /// The item of a question the agent does not wait for, or of an answer to one.
    pub fn of_aside(signal: Signal, at: i64) -> Option<Item> {
        match signal {
            Signal::Asked(asked) => Some(Item::Aside { at, asked }),
            Signal::Replied { id, text, replies } => Some(Item::Replied {
                at,
                id,
                text,
                replies,
            }),
            _ => None,
        }
    }

    fn at_mut(&mut self) -> Option<&mut i64> {
        match self {
            Item::Line { .. } | Item::Steps { .. } | Item::Nested { .. } => None,
            Item::Facts { at, .. }
            | Item::Reply { at, .. }
            | Item::Usage { at, .. }
            | Item::Snapshot { at, .. }
            | Item::Edit(Edit { at, .. })
            | Item::Title { at, .. }
            | Item::Mode { at, .. }
            | Item::TurnDuration { at, .. }
            | Item::Cost { at, .. }
            | Item::Call { at, .. }
            | Item::Idle { at, .. }
            | Item::Recount { at, .. }
            | Item::WentOn { at }
            | Item::Error { at, .. }
            | Item::Limit { at, .. }
            | Item::Seen { at, .. }
            | Item::Ran { at, .. }
            | Item::Answered { at, .. }
            | Item::Aside { at, .. }
            | Item::Replied { at, .. }
            | Item::TurnOver { at }
            | Item::Meta { at, .. } => Some(at),
        }
    }

    /// The time of the item, when it has one.
    pub fn at(&mut self) -> Option<i64> {
        self.at_mut().copied()
    }

    /// Gives the item another time, and the steps of a line too.
    pub fn set_at(&mut self, to: i64) {
        if let Item::Steps { parsed } = self {
            for step in &mut parsed.steps {
                step.at = to;
            }
        }
        if let Some(at) = self.at_mut() {
            *at = to;
        }
    }
}

/// Milliseconds since the epoch of an RFC 3339 time such as `2026-12-17T12:48:40.064Z`.
pub fn parse_time(text: &str) -> Option<i64> {
    let text = text.trim();
    let (date, rest) = text.split_once(['T', ' '])?;
    let mut d = date.split('-');
    let year: i64 = d.next()?.parse().ok()?;
    let month: i64 = d.next()?.parse().ok()?;
    let day: i64 = d.next()?.parse().ok()?;
    let clock_end = rest
        .find(['Z', '+'])
        .or_else(|| rest.rfind('-'))
        .unwrap_or(rest.len());
    let (clock, zone) = rest.split_at(clock_end);
    let mut t = clock.split(':');
    let hour: i64 = t.next()?.parse().ok()?;
    let minute: i64 = t.next()?.parse().ok()?;
    let seconds = t.next().unwrap_or("0");
    let (sec, frac) = seconds.split_once('.').unwrap_or((seconds, ""));
    let sec: i64 = sec.parse().ok()?;
    let millis: i64 = format!("{frac:0<3}")[..3].parse().ok()?;
    // Days since 1970-01-01 (Howard Hinnant's civil-from-days, inverted).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let mut offset = 0;
    if let Some(sign) = zone.chars().next().filter(|c| matches!(c, '+' | '-')) {
        let digits: String = zone[1..].chars().filter(char::is_ascii_digit).collect();
        if digits.len() >= 2 {
            let h: i64 = digits[..2].parse().ok()?;
            let m: i64 = digits.get(2..4).and_then(|m| m.parse().ok()).unwrap_or(0);
            offset = (h * 60 + m) * 60_000;
            if sign == '-' {
                offset = -offset;
            }
        }
    }
    Some(((days * 24 + hour) * 60 + minute) * 60_000 + sec * 1000 + millis - offset)
}

/// The `timestamp` of a line, in milliseconds.
pub fn line_time(line: &Value) -> Option<i64> {
    match line.get("timestamp")? {
        Value::String(text) => parse_time(text),
        Value::Number(n) => n
            .as_i64()
            .map(|n| if n < 100_000_000_000 { n * 1000 } else { n }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc_3339_times_become_milliseconds() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_time("2026-12-17T12:48:40.064Z"),
            Some(1_797_511_720_064)
        );
        assert_eq!(
            parse_time("2026-12-17T21:48:40.064+09:00"),
            Some(1_797_511_720_064)
        );
        assert_eq!(parse_time("nonsense"), None);
    }
}
