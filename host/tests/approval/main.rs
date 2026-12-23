//! Integration tests of Tool approvals (docs/extension.md section 8, checks A1 to A17 at the host's
//! side). Synthetic data only.
//!
//! - `local.rs` runs the approval module in this process with a journal in a temporary folder and
//!   a recording stand-in for the driven sessions (`Driven`), so these checks run on every
//!   platform.
//! - Each check file also drives the stand-in agents of section 7.9 through a served host. The
//!   launchers are those of `host/tests/session/support.rs`: an `sh` script on Unix, npm's
//!   `.cmd` shim on Windows, so these tests run on every platform.
#[path = "../session/support.rs"]
mod support;

mod local;

mod answered;
mod attached;
mod claude;
mod codex;
mod ended;
mod moved;
mod notes;
mod race;
mod reads;
mod rules;
mod tools;
mod trees;
mod waiting;
