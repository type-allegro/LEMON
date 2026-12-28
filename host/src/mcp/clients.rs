//! The clients of `lemonade-host mcp` and how long each waits for a blocking tool call
//! (docs/extension.md sections 10.1 and 10.3, experiment EX7).
//!
//! The limits are data: a client name prefix and the seconds after which `ask_decision` answers
//! `timeout`. A measured change of a client is one line of `LIMITS`.
use std::time::Duration;

/// How the server tells a client's waiting time: the first row whose prefix starts the lower-case
/// client name wins. A client without a row waits for as long as the person takes (Claude Code
/// sends a progress token and was measured at 330 s without a limit; Codex waits for
/// `tool_timeout_sec`, which Connect sets to 86400).
pub const LIMITS: &[(&str, u64)] = &[
    // cursor-agent 2026.12.15 sends no progressToken and gives up after 60 s, with one retry.
    ("cursor", 50),
];

/// How often the server sends `notifications/progress` while a question is pending.
pub const PROGRESS_EVERY: Duration = Duration::from_secs(10);

/// The text of an `ask_decision` that answered `timeout` (section 10.3).
pub const TIMEOUT_TEXT: &str = "No answer yet. The question stays open in LEMON. Call get_decisions before you continue and before you end your turn: once the person answers, the question and the answer are in its list of answers. Do not ask the same question again.";

/// The agent behind a `clientInfo.name`: `(actor, tool)`. Names containing `claude` are
/// `claude-code`, `codex` is `codex`, `cursor` is `cursor`, any other client is `other` with the
/// name as its tool (section 10.1).
pub fn identify(name: &str) -> (&'static str, String) {
    let lower = name.to_lowercase();
    if lower.contains("claude") {
        ("claude-code", "claude-code".to_owned())
    } else if lower.contains("codex") {
        ("codex", "codex".to_owned())
    } else if lower.contains("cursor") {
        ("cursor", "cursor".to_owned())
    } else {
        ("other", name.to_owned())
    }
}

/// The seconds after which a client of this name gets `timeout`, or `None` when it waits.
pub fn limit_of(name: &str) -> Option<Duration> {
    let lower = name.to_lowercase();
    LIMITS
        .iter()
        .find(|(prefix, _)| lower.starts_with(prefix))
        .map(|(_, seconds)| Duration::from_secs(*seconds))
}

/// What a pending question does next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tick {
    /// Send `notifications/progress` now, then wait again.
    Progress,
    /// The client's limit is reached: answer `timeout`.
    TimedOut,
    /// Wait this many milliseconds, then ask again.
    Wait(u64),
}

/// The clock of one pending `ask_decision`. Time is a number of milliseconds the caller reads from
/// its clock, so a test drives it with a fake one.
#[derive(Debug, Clone)]
pub struct Pending {
    started: u64,
    limit_ms: Option<u64>,
    next_progress: u64,
    progress: bool,
}

impl Pending {
    /// `progress` is true when the client sent a `progressToken`: only then does the server send
    /// progress notifications (a client that sent none cannot use them).
    pub fn new(client: &str, now_ms: u64, progress: bool) -> Self {
        Self {
            started: now_ms,
            limit_ms: limit_of(client).map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)),
            next_progress: now_ms + PROGRESS_EVERY.as_millis() as u64,
            progress,
        }
    }

    /// What to do at `now_ms`. After `Progress` the next one is 10 s later.
    pub fn tick(&mut self, now_ms: u64) -> Tick {
        if let Some(limit) = self.limit_ms
            && now_ms.saturating_sub(self.started) >= limit
        {
            return Tick::TimedOut;
        }
        if self.progress && now_ms >= self.next_progress {
            self.next_progress += PROGRESS_EVERY.as_millis() as u64;
            if self.next_progress <= now_ms {
                self.next_progress = now_ms + PROGRESS_EVERY.as_millis() as u64;
            }
            return Tick::Progress;
        }
        let mut next = if self.progress {
            self.next_progress
        } else {
            now_ms + PROGRESS_EVERY.as_millis() as u64
        };
        if let Some(limit) = self.limit_ms {
            next = next.min(self.started + limit);
        }
        Tick::Wait(next.saturating_sub(now_ms).max(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake clock and a question nobody answers: `run` returns what the client sees by
    /// `until_ms`: the progress notifications sent and the moment of a timeout, if it came.
    fn run(client: &str, progress: bool, until_ms: u64) -> (Vec<u64>, Option<u64>) {
        let mut now = 0u64;
        let mut pending = Pending::new(client, now, progress);
        let mut sent = Vec::new();
        while now <= until_ms {
            match pending.tick(now) {
                Tick::Progress => sent.push(now),
                Tick::TimedOut => return (sent, Some(now)),
                Tick::Wait(ms) => now += ms,
            }
        }
        (sent, None)
    }

    /// M18: `initialize` as cursor-agent, as Claude Code and as Codex, then an `ask_decision` nobody
    /// answers: cursor-agent gets `timeout` at 50 s, the others are still pending at 60 s.
    #[test]
    fn cursor_agent_times_out_at_50_seconds_and_the_others_keep_waiting() {
        let (_, cursor) = run("cursor-agent", false, 60_000);
        assert_eq!(cursor, Some(50_000));
        let (_, app) = run("cursor-vscode", false, 60_000);
        assert_eq!(app, Some(50_000));
        for name in [
            "claude-code",
            "codex-mcp-client",
            "codex_exec",
            "something-else",
        ] {
            let (_, ended) = run(name, true, 60_000);
            assert_eq!(ended, None, "{name} is still pending at 60 s");
        }
    }

    #[test]
    fn progress_goes_out_every_ten_seconds_for_a_client_with_a_token() {
        let (sent, ended) = run("claude-code", true, 25_000);
        assert_eq!(sent, [10_000, 20_000]);
        assert_eq!(ended, None);
        let (sent, _) = run("claude-code", false, 25_000);
        assert!(sent.is_empty(), "no token, no progress");
    }

    #[test]
    fn the_client_names_map_to_actors() {
        assert_eq!(
            identify("claude-code"),
            ("claude-code", "claude-code".into())
        );
        assert_eq!(identify("Claude Desktop").0, "claude-code");
        assert_eq!(identify("codex-mcp-client").0, "codex");
        assert_eq!(identify("cursor-vscode").0, "cursor");
        assert_eq!(identify("zed"), ("other", "zed".into()));
    }

    #[test]
    fn the_limits_are_one_row_per_client() {
        assert_eq!(limit_of("Cursor-Agent"), Some(Duration::from_secs(50)));
        assert_eq!(limit_of("claude-code"), None);
        assert_eq!(limit_of("codex-mcp-client"), None);
    }
}
