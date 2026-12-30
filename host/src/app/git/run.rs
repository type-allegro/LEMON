//! How git is started for what the person pressed (docs/desktop.md section 9.1): its arguments as a list,
//! the configuration of the person, and nobody at a terminal, so no editor, no pager and no prompt.
//!
//! `ask` reads and leaves the repository as it is. `act` changes something: it has a time limit, and it
//! runs the hooks of the repository, which are given the environment of the person.
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    background, coded,
    coderun::git::{self as engine, Out},
};
use serde_json::json;
use std::{
    ffi::{OsStr, OsString},
    io::{Read, Write},
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// How many of the last lines of git a sentence holds, and how long each may be.
const LINES: usize = 12;
const LINE: usize = 300;
/// How much of what git writes is kept.
const KEPT: usize = 64 * 1024;
/// A program that a hook left behind can hold the pipes of git open. What it writes is not waited for.
const LAST_WORDS: Duration = Duration::from_secs(2);

/// The arguments of a git in which no hook of the repository runs. Only in a commit, a merge or a push
/// that the person asked for does one have a place.
pub fn without_hooks<'a>(args: &[&'a str]) -> Vec<&'a str> {
    [&["-c", "core.hooksPath=/dev/null"], args].concat()
}

/// git in one folder.
pub struct Git<'a> {
    folder: &'a Path,
    envs: Vec<(&'static str, OsString)>,
}

/// What an `act` did.
pub struct Done {
    /// `None` when it was ended, by the limit or by somebody else.
    pub code: Option<i32>,
    pub is_late: bool,
    /// The ID its process had: git names a lock after it.
    pub process: u32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl Done {
    pub fn is_ok(&self) -> bool {
        self.code == Some(0)
    }

    /// The last lines git wrote about it, or how it ended when it wrote none.
    pub fn last_lines(&self) -> String {
        let said = [&self.stderr, &self.stdout]
            .into_iter()
            .map(|of| last_lines(of));
        let said = said.into_iter().find(|lines| !lines.is_empty());
        said.unwrap_or_else(|| match self.code {
            Some(code) => format!("exit code {code}"),
            None => "no exit code".to_owned(),
        })
    }
}

impl<'a> Git<'a> {
    pub fn at(folder: &'a Path) -> Git<'a> {
        let above = folder.parent().unwrap_or(folder);
        Git {
            folder,
            // A folder whose own repository is damaged is never taken for a part of one above it.
            envs: vec![("GIT_CEILING_DIRECTORIES", above.into())],
        }
    }

    pub fn with(mut self, name: &'static str, value: impl Into<OsString>) -> Self {
        self.envs.push((name, value.into()));
        self
    }

    pub fn folder(&self) -> &Path {
        self.folder
    }

    pub fn ask(&self, args: &[&str]) -> Out {
        self.ask_of(args, None)
    }

    pub fn ask_of(&self, args: &[&str], input: Option<&[u8]>) -> Out {
        let envs: Vec<(&str, &OsStr)> = (self.envs.iter())
            .map(|(name, value)| (*name, value.as_os_str()))
            .collect();
        engine::run_input(self.folder, args, &envs, input)
    }

    /// As `ask`, for what git can always tell of a repository it can read.
    pub fn must(&self, args: &[&str], input: Option<&[u8]>) -> ApiResult<Out> {
        let out = self.ask_of(args, input);
        if out.ok {
            Ok(out)
        } else {
            Err(unreadable(&out))
        }
    }

    pub fn act(&self, args: &[&str], input: Option<&[u8]>, limit: Duration) -> ApiResult<Done> {
        let mut command = background::command("git");
        command
            .arg("--no-pager")
            .args(args)
            .current_dir(self.folder)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", ":")
            .env("GIT_SEQUENCE_EDITOR", ":")
            // The words of git in English, which are read here. The rest of the locale is the hooks'.
            .env("LANGUAGE", "C")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .envs(self.envs.iter().map(|(name, value)| (name, value)))
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (mut child, tree) = background::start(&mut command).map_err(|_| no_git())?;
        if let (Some(bytes), Some(mut stdin)) = (input, child.stdin.take()) {
            let bytes = bytes.to_vec();
            // On its own thread, so that a long input never waits for the output.
            thread::spawn(move || {
                let _ = stdin.write_all(&bytes);
            });
        }
        let stdout = child.stdout.take().map(Heard::of);
        let stderr = child.stderr.take().map(Heard::of);
        let process = child.id();
        let deadline = Instant::now() + limit;
        let mut pause = Duration::from_millis(2);
        let mut is_late = false;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < deadline => {
                    thread::sleep(pause);
                    pause = (pause * 2).min(Duration::from_millis(50));
                }
                ended => {
                    is_late = ended.is_ok();
                    tree.end();
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };
        let until = Instant::now() + LAST_WORDS;
        let [stdout, stderr] =
            [stdout, stderr].map(|of| of.map(|of| of.end(until)).unwrap_or_default());
        if status.is_some() {
            tree.let_go();
        }
        Ok(Done {
            code: status.and_then(|status| status.code()),
            is_late,
            process,
            stdout,
            stderr,
        })
    }
}

/// What a pipe of git gives, read on a thread of its own.
struct Heard {
    kept: Arc<Mutex<Vec<u8>>>,
    reader: thread::JoinHandle<()>,
}

impl Heard {
    fn of(mut pipe: impl Read + Send + 'static) -> Heard {
        let kept = Arc::new(Mutex::new(Vec::new()));
        let into = Arc::clone(&kept);
        let reader = thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            while let Ok(count @ 1..) = pipe.read(&mut buffer) {
                let mut kept = into.lock().unwrap_or_else(PoisonError::into_inner);
                kept.extend_from_slice(&buffer[..count]);
                if kept.len() > 2 * KEPT {
                    let cut = kept.len() - KEPT;
                    kept.drain(..cut);
                }
            }
        });
        Heard { kept, reader }
    }

    fn end(self, until: Instant) -> Vec<u8> {
        while !self.reader.is_finished() && Instant::now() < until {
            thread::sleep(Duration::from_millis(5));
        }
        std::mem::take(&mut *self.kept.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// How long an `act` may take. A test makes it shorter.
pub fn limit(usual: Duration) -> Duration {
    let off = std::env::var_os("LEMON_EXTERNAL_PROVIDERS").is_some_and(|v| v == "off");
    let told = std::env::var("LEMON_TEST_GIT_LIMIT_MS").ok();
    let told = told.filter(|_| off).and_then(|ms| ms.parse().ok());
    told.map_or(usual, Duration::from_millis)
}

fn no_git() -> ApiError {
    refuse(
        ErrorKind::Unsupported,
        coded!(
            "git.refused.noGit",
            json!({}),
            "git is not installed on this computer, or it cannot be started."
        ),
    )
}

/// git cannot read a repository: it is damaged, or it belongs to somebody else.
pub fn unreadable(out: &Out) -> ApiError {
    if out.code.is_none() {
        return no_git();
    }
    let lines = last_lines(out.stderr.as_bytes());
    refuse(
        ErrorKind::Damaged,
        coded!(
            "git.refused.unreadable",
            json!({ "lines": lines }),
            format!("git cannot read this repository:\n{lines}")
        ),
    )
}

/// The last lines of what a program wrote, as a person reads them: without colours, without the states
/// of a progress line that were written over, and without a password in an address.
pub fn last_lines(bytes: &[u8]) -> String {
    let text = background::text(bytes);
    let lines: Vec<String> = text
        .lines()
        .map(|line| plain(line.trim_end().rsplit('\r').next().unwrap_or("")))
        .filter(|line| !line.trim().is_empty())
        .collect();
    lines[lines.len().saturating_sub(LINES)..].join("\n")
}

fn plain(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line.chars().peekable();
    while let Some(c) = rest.next() {
        if c == '\u{1b}' {
            // `ESC [ 3 1 m`: everything up to its letter.
            if rest.next_if_eq(&'[').is_some() {
                while rest.next().is_some_and(|c| !('@'..='~').contains(&c)) {}
            }
        } else if c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    without_password(&out).chars().take(LINE).collect()
}

/// `https://name:secret@host/x` as `https://host/x`.
fn without_password(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        out.push_str(before);
        let host = after
            .find(|c: char| c == '/' || c.is_whitespace())
            .unwrap_or(after.len());
        rest = match after[..host].rfind('@') {
            Some(name) if after[..name].contains(':') => &after[name + 1..],
            _ => after,
        };
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_lines_are_what_a_person_reads() {
        let long = "x".repeat(400);
        let many: String = (1..=20).map(|n| format!("line {n}\n")).collect();
        for (said, lines) in [
            ("a\n\n  \nb\n".to_owned(), "a\nb".to_owned()),
            (
                "\x1b[1;31merror\x1b[0m: 한글\x07".to_owned(),
                "error: 한글".to_owned(),
            ),
            (
                "Writing: 10%\rWriting: 100%\r\ndone".to_owned(),
                "Writing: 100%\ndone".to_owned(),
            ),
            (
                "fatal: 'https://me:s3cret@host.invalid/a@b' and ssh://git@h/x".to_owned(),
                "fatal: 'https://host.invalid/a@b' and ssh://git@h/x".to_owned(),
            ),
            (long, "x".repeat(LINE)),
            (
                many,
                (9..=20)
                    .map(|n| format!("line {n}"))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            (String::new(), String::new()),
        ] {
            assert_eq!(last_lines(said.as_bytes()), lines);
        }
    }
}
