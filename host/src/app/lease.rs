//! The window's lease (docs/desktop.md section 3.2). A window is attached while the connection that
//! called `app.attach` is open and beats at least every 3 s. A window that hangs is not attached.
use std::{
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

/// A window that did not beat for this long is not attached.
pub const SILENT: Duration = Duration::from_secs(3);
/// The host of a window ends when no window was attached for this long.
pub const ALONE: Duration = Duration::from_secs(10);
/// A host that looks several times a second and did not for this long stood still.
const STILL: Duration = Duration::from_secs(1);

/// What the window said last.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Window {
    pub pid: u32,
    pub version: String,
    /// Neither minimized nor hidden.
    pub visible: bool,
    pub focused: bool,
    /// The project on screen.
    pub project: Option<String>,
}

struct Held {
    conn: u64,
    window: Window,
    beat: Instant,
}

struct Inner {
    held: Option<Held>,
    /// Whether a window was attached to this host at all.
    came: bool,
    /// Since when no window is attached, when `held` is empty.
    since: Instant,
    /// When the host looked last (`look`).
    looked: Option<Instant>,
}

impl Inner {
    /// How long the host has stood still at `now`: the computer slept, or the host was stopped. The
    /// window did too, so this time says nothing about it, and the host can be the first to go on.
    fn still(&self, now: Instant) -> Duration {
        self.looked
            .map(|looked| now.saturating_duration_since(looked))
            .filter(|gap| *gap >= STILL)
            .unwrap_or_default()
    }

    /// The time from `from` to `now` in which the host ran.
    fn ran(&self, from: Instant, now: Instant) -> Duration {
        now.saturating_duration_since(from)
            .saturating_sub(self.still(now))
    }
}

pub struct Lease {
    inner: Mutex<Inner>,
    /// Called after a window came, went, or was hidden or shown.
    told: Mutex<Vec<Box<dyn Fn() + Send + Sync>>>,
}

impl Lease {
    pub fn new(now: Instant) -> Self {
        Self {
            inner: Mutex::new(Inner {
                held: None,
                came: false,
                since: now,
                looked: None,
            }),
            told: Mutex::new(Vec::new()),
        }
    }

    /// `tell` runs after each change of what `window` answers that a connection caused. A window
    /// that falls silent causes nothing: who waits looks again by itself.
    pub fn on_change(&self, tell: impl Fn() + Send + Sync + 'static) {
        self.told
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(Box::new(tell));
    }

    /// The host runs at `now`. Called several times a second.
    pub fn look(&self, now: Instant) {
        let mut inner = self.inner();
        let still = inner.still(now);
        if !still.is_zero() {
            inner.since = (inner.since + still).min(now);
            if let Some(held) = &mut inner.held {
                held.beat = (held.beat + still).min(now);
            }
        }
        inner.looked = Some(now);
    }

    /// The connection `conn` is the window's from now on. A window that lost its connection comes
    /// back on another one, so the newest counts.
    pub fn attach(&self, conn: u64, window: Window, now: Instant) {
        {
            let mut inner = self.inner();
            inner.came = true;
            inner.held = Some(Held {
                conn,
                window,
                beat: now,
            });
        }
        self.tell();
    }

    /// A beat of the window. False when this connection does not hold the lease.
    pub fn beat(
        &self,
        conn: u64,
        visible: bool,
        focused: bool,
        project: Option<String>,
        now: Instant,
    ) -> bool {
        let changed = {
            let mut inner = self.inner();
            let still = inner.still(now);
            let Some(held) = inner.held.as_mut().filter(|held| held.conn == conn) else {
                return false;
            };
            let silent = now.saturating_duration_since(held.beat) >= SILENT + still;
            let window = Window {
                visible,
                focused,
                project,
                ..held.window.clone()
            };
            let changed = silent || window != held.window;
            held.window = window;
            held.beat = now;
            changed
        };
        if changed {
            self.tell();
        }
        true
    }

    /// The connection is over. Whoever holds it has no window any more.
    pub fn closed(&self, conn: u64, now: Instant) {
        {
            let mut inner = self.inner();
            if inner.held.as_ref().is_none_or(|held| held.conn != conn) {
                return;
            }
            inner.held = None;
            inner.since = now;
        }
        self.tell();
    }

    /// The window that is attached at `now`.
    pub fn window(&self, now: Instant) -> Option<Window> {
        let inner = self.inner();
        (inner.held.as_ref())
            .filter(|held| inner.ran(held.beat, now) < SILENT)
            .map(|held| held.window.clone())
    }

    /// Whether the first window is still to come: the one that started this host is on its way. When it
    /// does not come, the host ends (`ALONE`).
    pub fn is_awaited(&self) -> bool {
        !self.inner().came
    }

    /// For how long no window has been attached at `now`, zero while one is.
    pub fn alone(&self, now: Instant) -> Duration {
        let inner = self.inner();
        match &inner.held {
            Some(held) => inner.ran(held.beat, now).saturating_sub(SILENT),
            None => inner.ran(inner.since, now),
        }
    }

    fn inner(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tell(&self) {
        for tell in &*self.told.lock().unwrap_or_else(PoisonError::into_inner) {
            tell();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    };

    fn window() -> Window {
        Window {
            pid: 5,
            version: "0.1.0".to_owned(),
            visible: true,
            focused: true,
            project: None,
        }
    }

    #[test]
    fn a_window_is_attached_while_it_beats_and_its_connection_is_open() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        assert_eq!(lease.window(at(0)), None);
        assert_eq!(lease.alone(at(400)), Duration::from_millis(400));
        lease.attach(3, window(), at(1000));
        assert_eq!(lease.window(at(3999)), Some(window()));
        assert_eq!(lease.window(at(4000)), None, "silent for 3 s");
        assert_eq!(lease.alone(at(3000)), Duration::ZERO);
        assert_eq!(lease.alone(at(6000)), Duration::from_secs(2));
        assert!(lease.beat(3, false, false, Some("w".to_owned()), at(7000)));
        let now = lease.window(at(7100)).unwrap();
        assert!(!now.visible && now.project.as_deref() == Some("w") && now.pid == 5);
        lease.closed(3, at(8000));
        assert_eq!(lease.window(at(8000)), None);
        assert_eq!(lease.alone(at(9500)), Duration::from_millis(1500));
        assert!(!lease.beat(3, true, true, None, at(9500)));
    }

    /// A closed lid: nobody ran, and the host can go on before the window beats.
    #[test]
    fn time_in_which_the_host_stood_still_says_nothing_about_the_window() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        lease.attach(3, window(), at(0));
        for ms in [250, 500, 750] {
            lease.look(at(ms));
        }
        // It is asked before it looks, and after that.
        assert_eq!(lease.window(at(90_750)), Some(window()));
        assert_eq!(lease.alone(at(90_750)), Duration::ZERO);
        lease.look(at(90_750));
        assert_eq!(lease.window(at(90_800)), Some(window()));
        for ms in 0..12 {
            lease.look(at(91_000 + ms * 250));
        }
        // From then on a window that says nothing is gone as always, 3 s after its beat.
        assert_eq!(lease.window(at(92_990)), Some(window()));
        assert_eq!(lease.window(at(93_010)), None);
        lease.closed(3, at(94_000));
        lease.look(at(94_000));
        lease.look(at(200_000));
        assert_eq!(lease.alone(at(200_100)), Duration::from_millis(100));
        // A beat that came first is not taken for a later one.
        lease.attach(4, window(), at(300_000));
        lease.look(at(300_100));
        for ms in 1..12 {
            lease.look(at(300_100 + ms * 250));
        }
        assert_eq!(lease.window(at(303_090)), Some(window()));
        assert_eq!(lease.window(at(303_110)), None);
    }

    #[test]
    fn a_window_that_comes_back_keeps_the_lease_when_its_old_connection_ends() {
        let start = Instant::now();
        let lease = Lease::new(start);
        lease.attach(3, window(), start);
        lease.attach(4, window(), start);
        lease.closed(3, start);
        assert_eq!(lease.window(start), Some(window()));
        assert!(!lease.beat(3, true, true, None, start));
        assert!(lease.beat(4, true, true, None, start));
    }

    #[test]
    fn who_waits_hears_of_a_change_and_of_nothing_else() {
        let start = Instant::now();
        let lease = Lease::new(start);
        let heard = Arc::new(AtomicU32::new(0));
        let count = Arc::clone(&heard);
        lease.on_change(move || {
            count.fetch_add(1, Ordering::Relaxed);
        });
        lease.attach(1, window(), start);
        lease.beat(1, true, true, None, start);
        assert_eq!(heard.load(Ordering::Relaxed), 1);
        lease.beat(1, false, true, None, start);
        lease.closed(2, start);
        lease.closed(1, start);
        assert_eq!(heard.load(Ordering::Relaxed), 3);
    }
}
