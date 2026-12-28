//! Installs LEMON on Windows for one person, and removes it (docs/desktop.md sections 18.3 and 18.4).
//! What touches Windows itself is behind the trait [`job::System`], so that the order of the steps,
//! the archive and the replacing are tested on every system.

#[cfg(windows)]
pub mod dialog;
pub mod entry;
pub mod folders;
pub mod job;
pub mod pack;
#[cfg(windows)]
pub mod system;
pub mod words;
