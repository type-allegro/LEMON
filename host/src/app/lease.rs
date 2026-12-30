//! The window's lease (docs/desktop.md section 3.2). A window is attached while the connection that
//! called `app.attach` is open and beats at least every 3 s. A window that hangs is not attached.
//!
//! The window of a paired computer holds a place beside it (docs/inside.md section 9.3): the person can
//! answer a request there, and it counts for nothing else. Its connection serves one request at a time
//! (docs/remote.md section 3), so while the host serves one the place stays without a beat.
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
    /// A request of the connection of a paired computer is in service, so no beat can come.
    busy: bool,
}

struct Inner {
    held: Option<Held>,
    /// The windows of paired computers, each on the link of its own.
    far: Vec<Held>,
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

    /// Whether the window of `held` is attached at `now`.
    fn stands(&self, held: &Held, now: Instant) -> bool {
        held.busy || self.ran(held.beat, now) < SILENT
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
                far: Vec::new(),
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
            let Inner { held, far, .. } = &mut *inner;
            for held in held.iter_mut().chain(far) {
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
                busy: false,
            });
        }
        self.tell();
    }

    /// The connection `conn` of a paired computer has a window from now on.
    pub fn attach_far(&self, conn: u64, window: Window, now: Instant) {
        {
            let mut inner = self.inner();
            inner.far.retain(|held| held.conn != conn);
            inner.far.push(Held {
                conn,
                window,
                beat: now,
                busy: false,
            });
        }
        self.tell();
    }

    /// A beat of a window. False when this connection does not hold the lease and has no place beside it.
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
            let Inner { held, far, .. } = &mut *inner;
            let mut all = held.iter_mut().chain(far);
            let Some(held) = all.find(|held| held.conn == conn) else {
                return false;
            };
            let silent = !held.busy && now.saturating_duration_since(held.beat) >= SILENT + still;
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

    /// A request of the connection `conn` of a paired computer is in service from now on, until
    /// `served`. Its window keeps its place that long. One that was silent for too long before has none
    /// to keep: only its next beat brings it back, and tells who waits.
    pub fn serves(&self, conn: u64, now: Instant) {
        let mut inner = self.inner();
        if let Some(at) = inner.far.iter().position(|held| held.conn == conn) {
            let stands = inner.stands(&inner.far[at], now);
            inner.far[at].busy = stands;
        }
    }

    /// The request is over, however it ended. The window has the time of a beat for its next one.
    pub fn served(&self, conn: u64, now: Instant) {
        let mut inner = self.inner();
        let mut far = inner.far.iter_mut();
        if let Some(held) = far.find(|held| held.conn == conn && held.busy) {
            held.busy = false;
            held.beat = now;
        }
    }

    /// The connection is over. Whoever holds it has no window any more.
    pub fn closed(&self, conn: u64, now: Instant) {
        {
            let mut inner = self.inner();
            if inner.held.as_ref().is_some_and(|held| held.conn == conn) {
                inner.held = None;
                inner.since = now;
            } else {
                let before = inner.far.len();
                inner.far.retain(|held| held.conn != conn);
                if inner.far.len() == before {
                    return;
                }
            }
        }
        self.tell();
    }

    /// The window in which the person can answer at `now`: the one of this computer, or one of a paired
    /// computer when there is none here or it is hidden.
    pub fn window(&self, now: Instant) -> Option<Window> {
        let inner = self.inner();
        let stands = |held: &&Held| inner.stands(held, now);
        let mut found: Option<&Held> = None;
        for held in inner.held.iter().chain(&inner.far).filter(stands) {
            if found.is_none_or(|found| !found.window.visible && held.window.visible) {
                found = Some(held);
            }
        }
        found.map(|held| held.window.clone())
    }

    /// The window of this computer that is attached at `now`.
    pub fn own(&self, now: Instant) -> Option<Window> {
        let inner = self.inner();
        (inner.held.as_ref())
            .filter(|held| inner.stands(held, now))
            .map(|held| held.window.clone())
    }

    /// Whether the first window is still to come: the one that started this host is on its way. When it
    /// does not come, the host ends (`ALONE`).
    pub fn is_awaited(&self) -> bool {
        !self.inner().came
    }

    /// For how long no window of this computer has been attached at `now`, zero while one is.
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
    fn a_window_of_another_computer_can_answer_and_is_nothing_else_here() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let of = |version: &str, visible: bool| Window {
            version: version.to_owned(),
            visible,
            ..window()
        };
        let version = |found: Option<Window>| found.map(|window| window.version);
        let lease = Lease::new(start);
        lease.attach_far(7, of("far", true), at(1000));
        assert_eq!(version(lease.window(at(1000))).as_deref(), Some("far"));
        assert_eq!(lease.own(at(1000)), None);
        assert!(
            lease.is_awaited(),
            "the window of this computer is still to come"
        );
        assert_eq!(
            lease.alone(at(9000)),
            Duration::from_secs(9),
            "nobody is here"
        );
        // The one of this computer comes first, unless it is hidden.
        lease.attach(3, of("own", true), at(1500));
        assert_eq!(version(lease.window(at(1500))).as_deref(), Some("own"));
        assert!(lease.beat(3, false, false, None, at(2000)));
        assert_eq!(version(lease.window(at(2000))).as_deref(), Some("far"));
        assert_eq!(version(lease.own(at(2000))).as_deref(), Some("own"));
        assert!(lease.beat(7, false, false, None, at(2100)));
        assert_eq!(version(lease.window(at(2100))).as_deref(), Some("own"));
        // Another one on the same link takes its place, and its silence ends it as it ends one here.
        lease.attach_far(7, of("next", true), at(2200));
        assert_eq!(version(lease.window(at(4999))).as_deref(), Some("next"));
        assert_eq!(lease.window(at(5200)), None);
        assert!(lease.beat(7, true, false, None, at(6000)));
        assert_eq!(version(lease.window(at(6000))).as_deref(), Some("next"));
        // The end of its link is its end and not the one of the window here.
        lease.closed(7, at(6100));
        assert_eq!(lease.window(at(6100)), None);
        assert!(!lease.beat(7, true, false, None, at(6200)));
        assert!(lease.beat(3, true, true, None, at(6200)));
    }

    /// The host of a computer that slept hears the window of the other one a moment later.
    #[test]
    fn time_in_which_the_host_stood_still_says_nothing_about_a_window_there() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        lease.attach_far(7, window(), at(0));
        lease.look(at(250));
        lease.look(at(90_000));
        assert_eq!(lease.window(at(90_100)), Some(window()));
        for ms in 1..14 {
            lease.look(at(90_000 + ms * 250));
        }
        assert_eq!(lease.window(at(93_200)), None);
    }

    /// The link of a paired computer serves one request at a time, so none of its beats comes meanwhile.
    #[test]
    fn a_window_there_keeps_its_place_while_a_request_of_it_is_in_service() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let hidden = Window {
            visible: false,
            project: Some("w".to_owned()),
            ..window()
        };
        let lease = Lease::new(start);
        lease.attach_far(7, window(), at(0));
        assert!(lease.beat(7, false, true, Some("w".to_owned()), at(1000)));
        lease.serves(7, at(1500));
        assert_eq!(lease.window(at(4000)), Some(hidden.clone()));
        assert_eq!(lease.window(at(11_499)), Some(hidden.clone()));
        lease.served(7, at(11_500));
        assert_eq!(lease.window(at(14_499)), Some(hidden.clone()));
        assert_eq!(lease.window(at(14_500)), None, "silent for 3 s after it");
        // Two of them, one after the other, and no beat between them.
        assert!(lease.beat(7, false, true, Some("w".to_owned()), at(20_000)));
        for (from, to) in [(22_900, 27_000), (29_900, 34_000)] {
            lease.serves(7, at(from));
            assert_eq!(lease.window(at(to)), Some(hidden.clone()));
            lease.served(7, at(to));
        }
        assert_eq!(lease.window(at(36_999)), Some(hidden));
        assert_eq!(lease.window(at(37_000)), None);
        // It counts for nothing else here.
        assert_eq!(lease.own(at(30_000)), None);
        assert_eq!(lease.alone(at(30_000)), Duration::from_secs(30));
    }

    #[test]
    fn a_place_ends_with_its_connection_in_the_middle_of_a_request() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        lease.attach_far(7, window(), at(0));
        lease.serves(7, at(1000));
        assert_eq!(lease.window(at(5000)), Some(window()));
        lease.closed(7, at(5000));
        assert_eq!(lease.window(at(5000)), None);
        // The host goes on with the request, and its end brings no place back.
        lease.served(7, at(6000));
        assert_eq!(lease.window(at(6000)), None);
        assert!(!lease.beat(7, true, true, None, at(6000)));
    }

    #[test]
    fn a_request_in_service_gives_nobody_a_place_who_has_none() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        lease.serves(9, at(0));
        assert_eq!(lease.window(at(100)), None, "nothing is attached on it");
        lease.served(9, at(200));
        assert_eq!(lease.window(at(200)), None);
        // The window of this computer beats beside its requests, and ends 3 s after its beat.
        lease.attach(3, window(), at(1000));
        lease.serves(3, at(2000));
        assert_eq!(lease.window(at(3999)), Some(window()));
        assert_eq!(lease.window(at(4000)), None);
        lease.served(3, at(4000));
        assert_eq!((lease.window(at(4000)), lease.own(at(4000))), (None, None));
        assert_eq!(lease.alone(at(5000)), Duration::from_secs(1));
        // A request does not bring back a place that was silent for too long. The next beat does.
        lease.attach_far(7, window(), at(10_000));
        lease.serves(7, at(13_000));
        assert_eq!(lease.window(at(13_000)), None);
        lease.served(7, at(14_000));
        assert_eq!(lease.window(at(14_000)), None);
        assert!(lease.beat(7, true, true, None, at(14_100)));
        assert_eq!(lease.window(at(14_100)), Some(window()));
    }

    #[test]
    fn time_in_which_the_host_stood_still_takes_no_place_from_a_window_that_asks_first() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        lease.attach_far(7, window(), at(0));
        lease.look(at(250));
        // The host serves its request before it looks.
        lease.serves(7, at(90_000));
        lease.look(at(90_100));
        lease.look(at(180_000));
        assert_eq!(lease.window(at(180_000)), Some(window()));
        lease.served(7, at(180_100));
        for ms in 1..14 {
            lease.look(at(180_000 + ms * 250));
        }
        assert_eq!(lease.window(at(183_090)), Some(window()));
        assert_eq!(lease.window(at(183_110)), None);
    }

    /// Every beat is a request in service itself.
    #[test]
    fn a_request_in_service_wakes_nobody_and_a_beat_in_it_wakes_as_ever() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let lease = Lease::new(start);
        let heard = Arc::new(AtomicU32::new(0));
        let count = Arc::clone(&heard);
        lease.on_change(move || {
            count.fetch_add(1, Ordering::Relaxed);
        });
        lease.attach_far(7, window(), at(0));
        assert_eq!(heard.load(Ordering::Relaxed), 1);
        lease.serves(7, at(100));
        lease.served(7, at(10_000));
        assert_eq!(heard.load(Ordering::Relaxed), 1);
        let beats = |visible: bool, ms: u64| {
            lease.serves(7, at(ms));
            assert!(lease.beat(7, visible, true, None, at(ms)));
            lease.served(7, at(ms));
            heard.load(Ordering::Relaxed)
        };
        assert_eq!(beats(true, 11_000), 1, "nothing changed");
        assert_eq!(beats(false, 12_000), 2, "it is hidden");
        assert_eq!(beats(false, 16_000), 3, "it was gone and is back");
        // One that the host takes in just in time and answers a moment later.
        lease.serves(7, at(18_900));
        assert!(lease.beat(7, false, true, None, at(19_100)));
        assert_eq!(heard.load(Ordering::Relaxed), 3, "it was never gone");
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
        lease.attach_far(7, window(), start);
        lease.beat(7, true, true, None, start);
        lease.closed(7, start);
        assert_eq!(heard.load(Ordering::Relaxed), 5);
    }
}
