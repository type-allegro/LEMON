//! Runs a test with the computer's clock in a chosen time zone. The zone of a process is read once,
//! so the test runs again in a process of its own with `TZ` set, the other tests of the binary
//! keeping theirs. `TZ` is a POSIX zone (`KST-9`: nine hours east), which needs no zone files and
//! which Windows reads too.
#![allow(dead_code)]
use std::process::Command;

pub const SEOUL: &str = "KST-9";
pub const LOS_ANGELES: &str = "PST8";

/// True in the process whose clock is in `zone`: go on with the test. Else runs `test` (its path
/// in the binary, `module::name`) there, fails when it failed, and answers false.
pub fn in_zone(zone: &str, test: &str) -> bool {
    const MARK: &str = "LEMON_TEST_ZONE";
    if std::env::var(MARK).as_deref() == Ok(zone) {
        return true;
    }
    if std::env::var_os(MARK).is_some() {
        return false;
    }
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test, "--nocapture"])
        .env("TZ", zone)
        .env(MARK, zone)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success(),
        "{test} in {zone}:\n{text}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        text.contains("1 passed"),
        "{test} is no test of this binary"
    );
    false
}
