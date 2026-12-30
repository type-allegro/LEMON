//! Integration tests of Code Runs (docs/extension.md section 14): RN1 to RN16, RN21, RN22, RN24 to
//! RN41 and RV8, through the real `lemonade-host` binary with stand-in agents, and who ended a Run
//! agent's session (sections 7.1 and 9.4).
mod apply;
mod aside;
mod base;
mod ended;
mod flow;
mod folder;
mod kinds;
mod limit;
mod merged;
mod ready;
mod rest;
mod resume;
mod revert;
mod run;
mod slow;
#[path = "../support/standins_tests.rs"]
mod standins_tests;
mod stopped;
mod support;
