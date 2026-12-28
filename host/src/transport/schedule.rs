//! The dial schedule of docs/remote.md, section 3, as a pure function of the
//! failure history. Nothing here reads a clock or sleeps: the caller passes
//! monotonic instants, so tests can use a fake one.
use std::time::{Duration, Instant};

/// Wait after each of the first [`QUICK_FAILURES`] failures, and after a channel ended.
pub const QUICK: Duration = Duration::from_millis(1200);
pub const QUICK_FAILURES: u32 = 5;
/// Wait while less than [`STEADY_UNTIL`] has passed since the anchor.
pub const STEADY: Duration = Duration::from_secs(3);
pub const STEADY_UNTIL: Duration = Duration::from_secs(60);
/// Wait for a client that stays away. One wait plus a 6 s connect timeout is
/// shorter than the client's 18 s listen window.
pub const AWAY: Duration = Duration::from_secs(8);
/// Wait after the client answered the handshake and did not prove its key.
pub const REFUSED: Duration = Duration::from_secs(60);
/// While a channel is live the peer is tried this often, to find out whether
/// the client has come back and the channel is dead.
pub const LIVE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// Nobody listens, or the handshake ended or stopped before it was done.
    Unreachable,
    /// The client answered the handshake and did not prove its key.
    Refused,
}

/// What one dial task has seen since its anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct History {
    /// The start of the task, or the moment its last channel ended. A channel
    /// that is live counts as a success up to its end.
    pub anchor: Instant,
    /// Consecutive failures since the anchor.
    pub failures: u32,
    /// The latest failure, if there is one since the anchor.
    pub last: Option<Failure>,
    /// A channel of this peer is live.
    pub live: bool,
}

impl History {
    pub fn new(start: Instant) -> Self {
        Self {
            anchor: start,
            failures: 0,
            last: None,
            live: false,
        }
    }
    pub fn failed(&mut self, failure: Failure) {
        self.failures = self.failures.saturating_add(1);
        self.last = Some(failure);
    }
    /// A handshake succeeded.
    pub fn connected(&mut self) {
        self.live = true;
        self.failures = 0;
        self.last = None;
    }
    /// The live channel ended at `now`.
    pub fn ended(&mut self, now: Instant) {
        self.live = false;
        self.anchor = now;
        self.failures = 0;
        self.last = None;
    }
}

/// How long to wait before the next dial, measured from the end of the last attempt.
pub fn wait(history: &History, now: Instant) -> Duration {
    if history.live {
        return LIVE;
    }
    if history.last == Some(Failure::Refused) {
        return REFUSED;
    }
    if history.failures <= QUICK_FAILURES {
        return QUICK;
    }
    if now.saturating_duration_since(history.anchor) < STEADY_UNTIL {
        STEADY
    } else {
        AWAY
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(base: Instant, seconds: f64) -> Instant {
        base + Duration::from_secs_f64(seconds)
    }

    #[test]
    fn every_row_of_the_schedule() {
        let base = Instant::now();
        let mut history = History::new(base);
        // Nothing failed yet, or a channel just ended: the old 1.2 s.
        assert_eq!(wait(&history, base), QUICK);
        // The first five failures wait 1.2 s, however late they are.
        for n in 1..=5 {
            history.failed(Failure::Unreachable);
            assert_eq!(wait(&history, at(base, f64::from(n))), QUICK, "failure {n}");
        }
        let mut late = History::new(base);
        for _ in 0..5 {
            late.failed(Failure::Unreachable);
        }
        assert_eq!(wait(&late, at(base, 600.0)), QUICK);
        // From the sixth on: 3 s until 60 s after the anchor, then 8 s.
        history.failed(Failure::Unreachable);
        assert_eq!(wait(&history, at(base, 7.0)), STEADY);
        assert_eq!(wait(&history, at(base, 59.999)), STEADY);
        assert_eq!(wait(&history, at(base, 60.0)), AWAY);
        assert_eq!(wait(&history, at(base, 3600.0)), AWAY);
        // A refused handshake waits 60 s at any count or age.
        let mut refused = History::new(base);
        refused.failed(Failure::Refused);
        assert_eq!(wait(&refused, base), REFUSED);
        for _ in 0..10 {
            refused.failed(Failure::Refused);
        }
        assert_eq!(wait(&refused, at(base, 1000.0)), REFUSED);
        // A later failure to connect replaces it.
        refused.failed(Failure::Unreachable);
        assert_eq!(wait(&refused, at(base, 1000.0)), AWAY);
        // A live channel is tried every 5 s, whatever happened before.
        history.connected();
        assert_eq!(wait(&history, at(base, 3600.0)), LIVE);
        assert_eq!(history.failures, 0);
        // When it ends, the anchor moves and the quick wait is back.
        history.ended(at(base, 5000.0));
        assert_eq!(wait(&history, at(base, 5000.0)), QUICK);
        for _ in 0..6 {
            history.failed(Failure::Unreachable);
        }
        assert_eq!(wait(&history, at(base, 5010.0)), STEADY);
        assert_eq!(wait(&history, at(base, 5060.0)), AWAY);
    }

    #[test]
    fn a_fake_clock_walks_the_schedule() {
        // A fake clock that only advances by what the schedule asks for. Each
        // attempt takes no time here; every wait is exact.
        let base = Instant::now();
        let mut history = History::new(base);
        let mut clock = base;
        let mut waits = Vec::new();
        while clock.duration_since(base) < Duration::from_secs(70) {
            history.failed(Failure::Unreachable);
            let pause = wait(&history, clock);
            waits.push(pause);
            clock += pause;
        }
        assert_eq!(waits[..5], [QUICK; 5], "1.2 s for the first five failures");
        let steady = waits.iter().filter(|w| **w == STEADY).count();
        let away = waits.iter().filter(|w| **w == AWAY).count();
        assert_eq!(waits.len(), 5 + steady + away);
        // 5 x 1.2 s = 6 s, then 3 s waits until 60 s have passed, then 8 s.
        assert_eq!(steady, 18);
        assert!(away >= 1);
        let first_away = waits.iter().position(|w| *w == AWAY).unwrap();
        let before: Duration = waits[..first_away].iter().sum();
        assert!(before >= Duration::from_secs(60) && before < Duration::from_secs(63));
        assert!(waits[first_away..].iter().all(|w| *w == AWAY));
        // A refused handshake: exactly 60 s.
        let mut refused = History::new(base);
        refused.failed(Failure::Refused);
        assert_eq!(wait(&refused, base), Duration::from_secs(60));
        // A live channel: exactly 5 s.
        let mut live = History::new(base);
        live.connected();
        assert_eq!(wait(&live, base), Duration::from_secs(5));
        // The constants are the ones of section 3.
        assert_eq!(QUICK, Duration::from_millis(1200));
        assert_eq!(STEADY, Duration::from_secs(3));
        assert_eq!(AWAY, Duration::from_secs(8));
    }
}
