//! A file another program holds for a moment (docs/extension.md sections 13.5 and 14.5): on Windows a
//! virus scanner or an indexer opens a file right after it was written, and for some milliseconds a
//! rename over it or its removal fails. Such a write is tried again for a short time before it counts
//! as failed. An approval, putting back, a revert and the cleaning of LEMON's own files all wait here.
use std::{
    io,
    sync::{Mutex, PoisonError},
    thread,
    time::Duration,
};

/// The waits between two tries in milliseconds: 2 s in all.
const WAITS: [u64; 12] = [5, 10, 20, 40, 75, 100, 150, 200, 250, 300, 400, 450];

/// How often a held file is tried: for the whole time.
pub const LONG: usize = WAITS.len() + 1;
/// For a quarter of a second, each file after one that stayed held: many of them must not take
/// 2 s each.
pub const SHORT: usize = 7;
/// Without waiting, where somebody comes by again.
pub const ONCE: usize = 1;

/// Whether `e` says that another program has the file, which passes. On Windows a file that is
/// read-only answers as one that is being scanned does (5), so it waits too.
pub fn held(e: &io::Error) -> bool {
    let busy = matches!(
        e.kind(),
        io::ErrorKind::ResourceBusy | io::ErrorKind::ExecutableFileBusy
    );
    // ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
    busy || (cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33)))
}

/// An error of a write, or why there was none.
pub trait MayPass {
    fn held(&self) -> bool;
}

impl MayPass for io::Error {
    fn held(&self) -> bool {
        held(self)
    }
}

/// Does `act`, and again while another program holds the file, `tries` times at most. What `act` looks
/// at before it writes, it looks at each time.
pub fn again<T, E: MayPass>(tries: usize, mut act: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    let mut waits = WAITS.iter().take(tries.saturating_sub(1));
    loop {
        match act() {
            Err(e) if e.held() => match waits.next() {
                Some(wait) => thread::sleep(Duration::from_millis(*wait)),
                None => return Err(e),
            },
            done => return done,
        }
    }
}

/// The errors a test stands in for writes, as the system gives them.
#[derive(Default)]
pub struct Faults(Mutex<Vec<Fault>>);

struct Fault {
    path: String,
    kind: io::ErrorKind,
    /// While the file is put back, not while it is written.
    back: bool,
    /// How many tries it has left.
    times: usize,
    /// What somebody does while the file is held.
    meanwhile: Option<Box<dyn Fn() + Send>>,
}

impl Faults {
    pub fn add(&self, path: &str, kind: io::ErrorKind, back: bool, times: usize) {
        let mut faults = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        faults.push(Fault {
            path: path.to_owned(),
            kind,
            back,
            times,
            meanwhile: None,
        });
    }

    /// `path` is busy for one try to write it, and `act` runs meanwhile.
    pub fn busy_while(&self, path: &str, act: impl Fn() + Send + 'static) {
        let mut faults = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        faults.push(Fault {
            path: path.to_owned(),
            kind: io::ErrorKind::ResourceBusy,
            back: false,
            times: 1,
            meanwhile: Some(Box::new(act)),
        });
    }

    /// Asked right before each try to write `path`.
    pub fn check(&self, path: &str, back: bool) -> io::Result<()> {
        let mut faults = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let mut mine = faults.iter_mut();
        match mine.find(|f| f.path == path && f.back == back && f.times > 0) {
            Some(fault) => {
                fault.times -= 1;
                if let Some(act) = &fault.meanwhile {
                    act();
                }
                Err(fault.kind.into())
            }
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How often `act` ran and what came of it, with an error of `kind` for the first `times`.
    fn tries(most: usize, kind: io::ErrorKind, times: usize) -> (usize, bool) {
        let faults = Faults::default();
        faults.add("a", kind, false, times);
        let mut count = 0;
        let done = again(most, || {
            count += 1;
            faults.check("a", false)
        });
        (count, done.is_ok())
    }

    #[test]
    fn a_held_file_is_tried_for_two_seconds_and_no_other_error_waits() {
        assert_eq!(WAITS.iter().sum::<u64>(), 2000);
        assert_eq!(WAITS.iter().take(SHORT - 1).sum::<u64>(), 250);
        let busy = io::ErrorKind::ResourceBusy;
        assert_eq!(tries(LONG, busy, 0), (1, true));
        assert_eq!(tries(LONG, busy, 3), (4, true));
        assert_eq!(tries(LONG, busy, usize::MAX), (13, false));
        assert_eq!(tries(SHORT, busy, usize::MAX), (7, false));
        assert_eq!(tries(ONCE, busy, 3), (1, false));
        for kind in [
            io::ErrorKind::StorageFull,
            io::ErrorKind::ReadOnlyFilesystem,
        ] {
            assert_eq!(tries(LONG, kind, 1), (1, false));
        }
    }

    #[test]
    fn the_errors_of_a_scanner_are_those_of_windows() {
        for code in [5, 32, 33] {
            assert_eq!(held(&io::Error::from_raw_os_error(code)), cfg!(windows));
        }
        assert!(!held(&io::Error::from_raw_os_error(2)));
    }
}
