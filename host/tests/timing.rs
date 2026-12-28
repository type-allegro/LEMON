//! Tests whose subject is elapsed time: the answer of `journal.wait` (E3, E4, E5), and what
//! answers while an agent starts slowly (D19). They
//! are a binary of their own and run one at a time, so a bound of 50 ms measures the host and not
//! a test process whose other threads compete for the processor (docs/extension.md section 27.1).
//! Synthetic data only.
use std::sync::{Mutex, MutexGuard, PoisonError};

#[path = "session/at_once.rs"]
mod at_once;
#[path = "session/support.rs"]
mod driven;
#[path = "transcript/idle.rs"]
mod idle;
#[path = "transcript/support.rs"]
mod rig;
#[path = "journal/support.rs"]
mod support;
#[path = "journal/wait.rs"]
mod wait;

/// Held by every test of this binary for its whole run.
pub fn serial() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}
