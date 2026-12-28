//! The setup program of LEMON for Windows, and the program that removes it: one file, which installs
//! when an archive is at its end, and removes when it lies in the installed folder.
//!   lemonade-<version>-windows-x64-setup.exe [--quiet]
//!   uninstall.exe [--quiet] [--with-data]
//! `--quiet` shows no window. The exit codes are those of `job::Problem`.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    std::process::exit(windows::main());
}

#[cfg(not(windows))]
fn main() {
    eprintln!("This program installs LEMON on Windows.");
    std::process::exit(lemonade_setup::job::ARGUMENTS);
}

#[cfg(windows)]
mod windows {
    use lemonade_setup::{
        dialog::{self, Work},
        folders::Places,
        job::{self, ARGUMENTS, Problem},
        pack::Pack,
        system::{Windows, language, remove_later},
        words::Said,
    };
    use std::env;

    pub fn main() -> i32 {
        let words = language();
        let args: Vec<String> = env::args().skip(1).collect();
        let has = |name: &str| args.iter().any(|arg| arg == name);
        let (quiet, with_data) = (has("--quiet"), has("--with-data"));
        let known = args.len() == usize::from(quiet) + usize::from(with_data);
        let (Some(places), Ok(own), true) = (Places::find(), env::current_exe(), known) else {
            eprintln!("{}", words.arguments());
            return ARGUMENTS;
        };
        // The folder that a program is started in stays in use for as long as it runs.
        let _ = env::set_current_dir(env::temp_dir());
        let system = Windows {
            home: places.home.clone(),
        };
        let (work, places) = match (Pack::open(&own), places.clone().around(&own)) {
            (Ok(Some(pack)), _) => (Some(Work::Install(pack)), places),
            (Ok(None), Some(installed)) => (Some(Work::Remove { own, with_data }), installed),
            // A download that was cut off has lost its end.
            _ => (None, places),
        };
        if !quiet {
            return dialog::show(work, places, system, words);
        }
        match work {
            Some(Work::Install(mut pack)) => {
                match job::install(&mut pack, &places, &system, &mut |_| true) {
                    Ok(entry) => told(&words.installed(&entry.version), 0),
                    Err(problem) => told(&words.problem(&problem, false), problem.code()),
                }
            }
            Some(Work::Remove { own, with_data }) => {
                match job::remove(&places, &own, with_data, &system) {
                    Ok(removed) => {
                        let code = told(&words.removed(&removed), removed.code());
                        if let Some(program) = &removed.program {
                            remove_later(program);
                        }
                        code
                    }
                    Err(problem) => told(&words.problem(&problem, true), problem.code()),
                }
            }
            None => told(
                &words.problem(&Problem::Damaged, false),
                Problem::Damaged.code(),
            ),
        }
    }

    /// For a caller that reads the output.
    fn told(said: &Said, code: i32) -> i32 {
        eprintln!("{}\n{}", said.title, said.text);
        code
    }
}
