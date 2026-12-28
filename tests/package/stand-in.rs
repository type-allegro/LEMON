//! Stands in for LEMON's window in the tests of the packages: `lemonade-app.exe` on Windows and
//! `lemonade-bin` on Linux. It writes down how it was called and knows the options that installing
//! and removing use (docs/desktop.md section 18.4): `--quit` and `--disconnect`.
//! In the folder `LEMONADE_TEST_NOTES`:
//!   calls     one line for each call
//!   open      is there while a window is open
//!   quit      asks that window to close
//!   stubborn  a window that does not close when it is asked
//!   named     what `--disconnect` says is left; without it everything is disconnected
//!   mute      a `--disconnect` that fails without a word
use std::{
    env, fs,
    io::Write,
    path::PathBuf,
    process::exit,
    thread::sleep,
    time::{Duration, Instant},
};

fn main() {
    let notes = PathBuf::from(env::var_os("LEMONADE_TEST_NOTES").expect("LEMONADE_TEST_NOTES"));
    let args: Vec<String> = env::args()
        .skip(1)
        .filter(|arg| arg != "--no-sandbox")
        .collect();
    let has = |name: &str| notes.join(name).exists();
    let mut calls = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(notes.join("calls"))
        .unwrap();
    writeln!(
        calls,
        "{}",
        if args.is_empty() {
            "window".into()
        } else {
            args.join(" ")
        }
    )
    .unwrap();
    drop(calls);
    let until = |done: &dyn Fn() -> bool, limit: u64| {
        let end = Instant::now() + Duration::from_secs(limit);
        while !done() && Instant::now() < end {
            sleep(Duration::from_millis(20));
        }
    };
    match args.first().map(String::as_str) {
        Some("--quit") => {
            if has("open") && !has("stubborn") {
                fs::write(notes.join("quit"), "").unwrap();
                until(&|| !has("open"), 10);
            }
            exit(0);
        }
        Some("--disconnect") if has("mute") => exit(1),
        Some("--disconnect") => {
            let Ok(named) = fs::read_to_string(notes.join("named")) else {
                exit(0)
            };
            print!("{named}");
            exit(1);
        }
        _ => {
            fs::write(notes.join("open"), "").unwrap();
            until(&|| has("quit"), 60);
            let _ = fs::remove_file(notes.join("quit"));
            let _ = fs::remove_file(notes.join("open"));
        }
    }
}
