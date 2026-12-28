//! Integration tests of driven sessions (docs/extension.md section 7.10: D4–D16) through the real
//! binary: `lemonade-host serve` with the stand-in agents of section 7.9, spoken to through
//! `lemonade-host client`. Synthetic data only; no real agent CLI is started.

mod asked;
mod attached;
mod attached_controls;
mod delivery;
mod doing;
mod drive;
mod episodes;
mod header;
mod held;
mod host_stop;
mod no_hooks;
mod refused;
mod settle;
#[path = "../support/standins_tests.rs"]
mod standins_tests;
mod starting;
mod steps;
mod stop_waiting;
mod support;
mod telemetry;
mod threads;
mod usage;
