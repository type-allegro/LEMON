//! Integration tests of Risk signals (docs/extension.md section 16): K4 to K6, K12 to K15, K18, K19,
//! the call that keeps `catch_up` cheap, and the sentences. Synthetic data only.
#[path = "../approval/local.rs"]
mod local;

mod asks;
mod network;
mod quoting;
mod scan;
mod seen;
mod session;
mod support;
mod table;
