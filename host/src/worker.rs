//! Worker processes: the stand-in and the provider adapters behind `runtime::Launcher`.
//! The contract is docs/runtime.md, sections 9 and 12.
mod launcher;
mod stand_in;

pub use launcher::{DEADLINE, MAX_HOLD_MS, ProcessLauncher, STDOUT_CAP};
pub use stand_in::{stand_in, stand_in_reply};
