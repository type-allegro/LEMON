//! `git` as the Run tests put it on the host's PATH (`slow.rs` compiles this file once): it writes
//! each call to a log, does what the rules of the test say, and runs the real git with the same
//! arguments, folder, environment and pipes.
//!
//! `<LEMON_TEST_GIT>/rules`, one rule per line, read at every call:
//! - `delay <ms>`: every call waits that long first (a slow disk, a loaded machine).
//! - `hold <text>`: a call whose arguments contain the text waits until the rule is gone; with a
//!   file `abandon` beside the rules it ends without running git, as if it had been killed.
//! - `fail <text>`: such a call fails without running git.
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, exit},
    thread::sleep,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

fn rules(dir: &Path) -> Vec<(String, String)> {
    // The file is always there; a read may fail for the moment in which the test replaces it.
    let text = (0..100).find_map(|_| {
        let read = fs::read_to_string(dir.join("rules")).ok();
        if read.is_none() {
            sleep(Duration::from_millis(10));
        }
        read
    });
    text.unwrap_or_default()
        .lines()
        .filter_map(|l| l.split_once(' '))
        .map(|(a, b)| (a.to_owned(), b.to_owned()))
        .collect()
}

fn note(dir: &Path, kind: &str, line: &str) {
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    // Runs set LC_ALL for their git calls; the other modules of the host do not.
    let run = env::var("LC_ALL").is_ok_and(|v| v == "C");
    let text = format!("{at}\t{}\t{kind}\t{line}\n", if run { "run" } else { "other" });
    if let Ok(mut log) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("log"))
    {
        let _ = log.write_all(text.as_bytes());
    }
}

fn main() {
    let dir = PathBuf::from(env::var_os("LEMON_TEST_GIT").expect("LEMON_TEST_GIT"));
    let real = env::var_os("LEMON_TEST_REAL_GIT").expect("LEMON_TEST_REAL_GIT");
    let args: Vec<_> = env::args_os().skip(1).collect();
    let line = args
        .iter()
        .map(|a| a.to_string_lossy().replace(['\n', '\t'], " "))
        .collect::<Vec<_>>()
        .join(" ");
    note(&dir, "call", &line);
    for (rule, value) in rules(&dir) {
        match rule.as_str() {
            "delay" => sleep(Duration::from_millis(value.parse().unwrap_or(0))),
            "fail" if line.contains(&value) => {
                eprintln!("fatal: synthetic failure of the test");
                exit(1);
            }
            "hold" if line.contains(&value) => {
                note(&dir, "held", &line);
                let end = Instant::now() + Duration::from_secs(120);
                while Instant::now() < end
                    && rules(&dir).iter().any(|(r, v)| r == "hold" && *v == value)
                {
                    if dir.join("abandon").exists() {
                        note(&dir, "left", &line);
                        exit(1);
                    }
                    sleep(Duration::from_millis(20));
                }
                note(&dir, "left", &line);
            }
            _ => {}
        }
    }
    let status = Command::new(real).args(&args).status();
    exit(status.ok().and_then(|s| s.code()).unwrap_or(1));
}
