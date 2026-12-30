//! The verify command of a Run (docs/extension.md section 14.4): detected in the workspace root
//! unless the person set one, run in each worktree and on the merged tree with the shell of the
//! OS, at most 10 minutes, keeping the last 4000 characters of its output.
use super::{runners, shells::Interpreter};
use crate::{
    api::ApiResult,
    app, background,
    journal::{self, Shared},
};
use std::{
    fs,
    io::Read,
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// How long a verify command may run.
pub const LIMIT: Duration = Duration::from_secs(10 * 60);
/// How much of its output is kept.
pub const TAIL: usize = 4000;

/// The verify command of a workspace: `setting` when it is set, else the first of `npm test`
/// (a `test` script in `package.json`), `cargo test` (a Cargo workspace), `python -m pytest`
/// (pytest configured) and `go test ./...` (a Go module) that applies, else none.
pub fn detect(root: &Path, setting: Option<&str>) -> Option<String> {
    if let Some(command) = setting.map(str::trim).filter(|c| !c.is_empty()) {
        return Some(command.to_owned());
    }
    let package = root.join("package.json");
    if let Ok(text) = fs::read_to_string(&package)
        && let Ok(value) = serde_json::from_str::<serde_json::Value>(&text)
        && value
            .get("scripts")
            .and_then(|s| s.get("test"))
            .and_then(serde_json::Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
    {
        return Some("npm test".to_owned());
    }
    if root.join("Cargo.toml").is_file() {
        return Some("cargo test".to_owned());
    }
    let pyproject = fs::read_to_string(root.join("pyproject.toml")).unwrap_or_default();
    if root.join("pytest.ini").is_file()
        || root.join("conftest.py").is_file()
        || pyproject
            .lines()
            .any(|l| l.trim_start().starts_with("[tool.pytest"))
    {
        return Some("python -m pytest".to_owned());
    }
    if root.join("go.mod").is_file() {
        return Some("go test ./...".to_owned());
    }
    None
}

/// The verify command of a project of the journal: the one the person set for it (docs/desktop.md
/// section 12.2), else the one `detect` finds.
pub fn of_project(journal: &Shared, project: &str, root: &Path) -> ApiResult<Option<String>> {
    let set = journal
        .with(|j| app::store::check_command(j.db(), project).map_err(crate::journal::internal))?;
    Ok(detect(root, set.as_deref()))
}

/// What one run of the verify command found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Outcome {
    /// Whether the shell of the command ran at all.
    pub started: bool,
    /// The exit code, or `None` when the command did not start or ran out of time.
    pub exit_code: Option<i32>,
    pub passed: bool,
    /// Tests passed and failed when the output says so.
    pub tests_passed: Option<i64>,
    pub tests_failed: Option<i64>,
    pub output: String,
    /// The first 4,000 characters of standard output alone: what a command answered, without its
    /// warnings.
    pub stdout: String,
    /// The last 4,000 characters of its error output alone.
    pub errors: String,
    pub ms: i64,
}

/// The last `max` characters of `text`.
pub fn tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_owned();
    }
    text.chars().skip(count - max).collect()
}

fn number(token: &str) -> Option<i64> {
    let digits: String = token
        .trim_matches(|c: char| !c.is_ascii_digit())
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse().ok()
    }
}

/// The count next to one of `words` on a line: the number before `passed`, `passing`, `failed`,
/// `failing`, or after `pass` / `fail` in TAP summaries (`# pass 52`). `PASS 52 files` counts no tests.
fn count_on(line: &str, before: &[&str], after: &[&str]) -> Option<i64> {
    // What the number counts: `ℹ pass 5 ℹ fail 1` and `pass 5 fail 1` name nothing.
    let is_noun = |word: &str| {
        word.starts_with(|c: char| c.is_ascii_alphabetic()) && !matches!(word, "pass" | "fail")
    };
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let mut found = None;
    for (i, token) in tokens.iter().enumerate() {
        let word = token
            .trim_matches(|c: char| !c.is_ascii_alphabetic())
            .to_ascii_lowercase();
        if before.contains(&word.as_str())
            && i > 0
            && let Some(n) = number(tokens[i - 1])
        {
            found = Some(n);
        }
        if after.contains(&word.as_str())
            && let Some(next) = tokens.get(i + 1)
            && let Some(n) = number(next)
            && next
                .chars()
                .all(|c| c.is_ascii_digit() || c == ',' || c == ';')
            && tokens.get(i + 2).is_none_or(|word| !is_noun(word))
        {
            found = Some(n);
        }
    }
    found
}

/// Tests passed and failed as the output of common runners reports them (npm with jest, vitest or
/// node --test, cargo test, pytest, mocha). A failure that nothing names is none in a whole output.
pub fn counts(output: &str, is_whole: bool) -> (Option<i64>, Option<i64>) {
    let passed_words = (["passed", "passing"].as_slice(), ["pass"].as_slice());
    let failed_words = (["failed", "failing"].as_slice(), ["fail"].as_slice());
    // cargo prints one summary per test binary: their sum.
    let summaries: Vec<&str> = output
        .lines()
        .filter(|l| l.contains("test result:"))
        .collect();
    if !summaries.is_empty() {
        if !is_whole {
            return (None, None);
        }
        let sum = |words: (&[&str], &[&str])| -> Option<i64> {
            let found: Vec<i64> = summaries
                .iter()
                .filter_map(|l| count_on(l, words.0, words.1))
                .collect();
            (!found.is_empty()).then(|| found.iter().sum())
        };
        return (sum(passed_words), sum(failed_words));
    }
    let last = |words: (&[&str], &[&str])| -> Option<i64> {
        output
            .lines()
            .rev()
            .find_map(|l| count_on(l, words.0, words.1))
    };
    let passed = last(passed_words);
    let failed = last(failed_words);
    match (passed, failed) {
        (Some(p), None) if is_whole => (Some(p), Some(0)),
        other => other,
    }
}

/// What a check of LEMON says of its tests while it runs: every line of one of its two streams. The end of
/// its output that is kept does not hold them all.
#[derive(Default)]
struct Heard {
    line: Vec<u8>,
    reader: runners::Reader,
}

impl Heard {
    fn add(&mut self, bytes: &[u8]) {
        /// What stands behind so much of a line says nothing more.
        const LINE: usize = 4096;
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            let room = LINE.saturating_sub(self.line.len()).min(part.len());
            self.line.extend_from_slice(&part[..room]);
            if part.ends_with(b"\n") {
                self.end_line();
            }
        }
    }

    fn end_line(&mut self) {
        let line = std::mem::take(&mut self.line);
        self.reader.line(&background::text(&line));
    }

    fn runs(&mut self) -> runners::Runs {
        if !self.line.is_empty() {
            self.end_line();
        }
        std::mem::take(&mut self.reader).told().runs
    }
}

/// Runs `command` in `cwd` with `shell`, at most `limit`.
pub fn run(shell: Interpreter, command: &str, cwd: &Path, limit: Duration) -> Outcome {
    run_in(shell, command, cwd, limit, &mut |_| true)
}

/// `run` with the shell of the OS, and no longer than `goes_on` says so, which is asked again and
/// again with the ID of the process.
pub fn run_while(
    command: &str,
    cwd: &Path,
    limit: Duration,
    goes_on: &mut dyn FnMut(u32) -> bool,
) -> Outcome {
    run_in(Interpreter::System, command, cwd, limit, goes_on)
}

fn run_in(
    shell: Interpreter,
    command: &str,
    cwd: &Path,
    limit: Duration,
    goes_on: &mut dyn FnMut(u32) -> bool,
) -> Outcome {
    let started = Instant::now();
    let not_started = |why: &str| {
        eprintln!("LEMON host: Runs: a command did not start: {why}");
        Outcome {
            output: format!("LEMON could not start {command}."),
            ..Outcome::default()
        }
    };
    let mut process = match shell.command(command) {
        Ok(process) => process,
        Err(why) => return not_started(&why),
    };
    process
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (mut child, tree) = match background::start(&mut process) {
        Ok(started) => started,
        Err(e) => return not_started(&e.to_string()),
    };
    let output = Arc::new(Mutex::new(Vec::<u8>::new()));
    let answer = Arc::new(Mutex::new(Vec::<u8>::new()));
    let errors = Arc::new(Mutex::new(Vec::<u8>::new()));
    let heard = [(); 2].map(|()| Arc::new(Mutex::new(Heard::default())));
    let mut readers = Vec::new();
    for (is_answer, pipe) in [
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .enumerate()
    .filter_map(|(at, pipe)| Some((at == 0, pipe?)))
    {
        let (output, answer) = (Arc::clone(&output), Arc::clone(&answer));
        let (errors, heard) = (
            Arc::clone(&errors),
            Arc::clone(&heard[usize::from(is_answer)]),
        );
        readers.push(thread::spawn(move || {
            let mut pipe = pipe;
            let mut buffer = [0u8; 8192];
            while let Ok(n) = pipe.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                if is_answer {
                    let mut kept = answer.lock().unwrap_or_else(PoisonError::into_inner);
                    // A character has at most 4 bytes, so a cut here is behind the last one kept.
                    let room = (4 * TAIL + 4).saturating_sub(kept.len());
                    kept.extend_from_slice(&buffer[..n.min(room)]);
                } else {
                    keep_end(&errors, &buffer[..n]);
                }
                keep_end(&output, &buffer[..n]);
                let mut heard = heard.lock().unwrap_or_else(PoisonError::into_inner);
                heard.add(&buffer[..n]);
            }
        }));
    }
    let deadline = started + limit;
    let mut late = false;
    let status = loop {
        let stopped = !goes_on(child.id());
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if stopped || Instant::now() >= deadline => {
                late = !stopped;
                tree.end();
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => break None,
        }
    };
    // A grandchild holding the pipes open does not keep the verdict waiting long.
    let join_until = Instant::now() + Duration::from_secs(2);
    for reader in readers {
        while !reader.is_finished() && Instant::now() < join_until {
            thread::sleep(Duration::from_millis(20));
        }
        if reader.is_finished() {
            let _ = reader.join();
        }
    }
    // What still runs now goes on. What a check left that was stopped has ended with it.
    if status.is_some() {
        tree.let_go();
    }
    let mut text = end_of(&output);
    let exit_code = status.and_then(|s| s.code());
    if late {
        text = tail(
            &format!("{text}\nLEMON stopped {command} after 10 minutes."),
            TAIL,
        );
    }
    let [errors_of, answer_of] = heard.map(|heard| {
        let mut heard = heard.lock().unwrap_or_else(PoisonError::into_inner);
        heard.runs()
    });
    let tests = journal::tests_of(command, &text, &answer_of.and(errors_of));
    let answer = answer.lock().unwrap_or_else(PoisonError::into_inner);
    Outcome {
        started: true,
        passed: exit_code == Some(0),
        exit_code,
        tests_passed: tests.map(|(passed, _)| passed),
        tests_failed: tests.map(|(_, failed)| failed),
        output: text,
        stdout: background::text(&answer).chars().take(TAIL).collect(),
        errors: end_of(&errors),
        ms: i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX),
    }
}

/// Adds what a pipe gave and keeps a bounded tail: the last 64 KiB is plenty for 4000 characters.
fn keep_end(kept: &Mutex<Vec<u8>>, new: &[u8]) {
    let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
    kept.extend_from_slice(new);
    if kept.len() > 128 * 1024 {
        let cut = kept.len() - 64 * 1024;
        kept.drain(..cut);
    }
}

/// The last characters of what `keep_end` kept.
fn end_of(kept: &Mutex<Vec<u8>>) -> String {
    let bytes = kept.lock().unwrap_or_else(PoisonError::into_inner).clone();
    // The beginning that was let go can have cut a character of UTF-8.
    let rest = bytes.iter().take(3).take_while(|b| **b & 0xc0 == 0x80);
    tail(&background::text(&bytes[rest.count()..]), TAIL)
}

/// Ends the processes that the one with the ID `pid` leads, which a host that is gone had started. On
/// Windows none is left: they were in a job of that host and went with it.
pub fn end_tree(pid: u32) {
    #[cfg(unix)]
    if let Ok(pid) = i32::try_from(pid) {
        // SAFETY: a signal to the process group this process leads.
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
    #[cfg(not(unix))]
    let _ = pid;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            fs::write(dir.path().join(name), text).unwrap();
        }
        dir
    }

    /// RN23: the command of section 14.4 for each kind of workspace, or none; the setting first.
    #[test]
    fn rn23_the_verify_command_is_detected_per_workspace_or_taken_from_the_setting() {
        let npm = folder(&[("package.json", r#"{"scripts":{"test":"vitest run"}}"#)]);
        assert_eq!(detect(npm.path(), None).as_deref(), Some("npm test"));
        let no_script = folder(&[("package.json", r#"{"scripts":{"build":"tsc"}}"#)]);
        assert_eq!(detect(no_script.path(), None), None);
        let cargo = folder(&[("Cargo.toml", "[workspace]\nmembers = [\"host\"]\n")]);
        assert_eq!(detect(cargo.path(), None).as_deref(), Some("cargo test"));
        let pytest = folder(&[("pytest.ini", "[pytest]\n")]);
        assert_eq!(
            detect(pytest.path(), None).as_deref(),
            Some("python -m pytest")
        );
        let pyproject = folder(&[(
            "pyproject.toml",
            "[project]\nname='x'\n[tool.pytest.ini_options]\n",
        )]);
        assert_eq!(
            detect(pyproject.path(), None).as_deref(),
            Some("python -m pytest")
        );
        let conftest = folder(&[("conftest.py", "")]);
        assert_eq!(
            detect(conftest.path(), None).as_deref(),
            Some("python -m pytest")
        );
        let plain_python = folder(&[("pyproject.toml", "[project]\nname='x'\n")]);
        assert_eq!(detect(plain_python.path(), None), None);
        let go = folder(&[("go.mod", "module example.com/x\n")]);
        assert_eq!(detect(go.path(), None).as_deref(), Some("go test ./..."));
        let none = folder(&[("README.md", "hi\n")]);
        assert_eq!(detect(none.path(), None), None);
        // The first that applies.
        let both = folder(&[
            ("package.json", r#"{"scripts":{"test":"jest"}}"#),
            ("go.mod", "module x\n"),
        ]);
        assert_eq!(detect(both.path(), None).as_deref(), Some("npm test"));
        // The setting wins; an empty setting does not count.
        assert_eq!(
            detect(go.path(), Some(" make check ")).as_deref(),
            Some("make check")
        );
        assert_eq!(
            detect(go.path(), Some("  ")).as_deref(),
            Some("go test ./...")
        );
        assert_eq!(
            detect(none.path(), Some("npm run verify")).as_deref(),
            Some("npm run verify")
        );
    }

    #[test]
    fn test_counts_are_read_from_the_runners_summaries() {
        assert_eq!(
            counts("Tests:       1 failed, 51 passed, 52 total", true),
            (Some(51), Some(1))
        );
        assert_eq!(
            counts(" Tests  52 passed (52)\n", true),
            (Some(52), Some(0))
        );
        assert_eq!(
            counts(
                "test result: ok. 40 passed; 0 failed; 0 ignored\ntest result: ok. 12 passed; 0 failed;",
                true
            ),
            (Some(52), Some(0))
        );
        assert_eq!(
            counts("# tests 9\n# pass 8\n# fail 1\n", true),
            (Some(8), Some(1))
        );
        assert_eq!(
            counts("===== 5 passed, 1 failed in 0.12s =====", true),
            (Some(5), Some(1))
        );
        assert_eq!(
            counts("  3 passing (20ms)\n  1 failing\n", true),
            (Some(3), Some(1))
        );
        assert_eq!(counts("ok  example.com/x 0.01s\n", true), (None, None));
        // What a script counts besides are no tests.
        assert_eq!(
            counts("NAMES: PASS 955 paths\nVERIFY: PASS\n", true),
            (None, None)
        );
        assert_eq!(counts("ℹ pass 0 ℹ fail 1 ", false), (Some(0), Some(1)));
    }

    #[test]
    fn a_check_of_lemon_counts_every_run_that_it_printed() {
        let cargo = "test result: ok. 5 passed; 0 failed; 0 ignored; finished in 0.00s\n";
        let pytest = "1 failed, 3 passed in 0.12s\n";
        let jest = "Test Suites: 1 passed, 1 total\nTests:       7 passed, 7 total\n";
        let long = format!("{cargo}{}\n{cargo}", "x\n".repeat(TAIL));
        let list = format!(
            "\n  50 failed\n{}  4 passed (3.2s)\n",
            "    a › b\n".repeat(TAIL)
        );
        for (command, out, errors, all) in [
            ("cargo test", long.as_str(), "", Some((10, 0))),
            (
                "cargo test --lib && pytest -q",
                &format!("{cargo}{pytest}"),
                "",
                Some((8, 1)),
            ),
            ("npx playwright test", &list, "", Some((4, 50))),
            // jest prints its summary among its errors.
            ("npx jest", "", jest, Some((7, 0))),
            ("npm test", cargo, jest, Some((12, 0))),
            // A filter that stands in the command.
            ("cargo test | tail -1", cargo, "", None),
            ("npm test | tail -3", pytest, "", Some((3, 1))),
            // A file has what an earlier run printed.
            (
                "npm test; cat old.log",
                &format!("{cargo}{pytest}"),
                "",
                None,
            ),
            ("pytest -q > a.log && tail -1 old.log", pytest, "", None),
            (
                "pytest -q > a.log && tail -1 a.log",
                pytest,
                "",
                Some((3, 1)),
            ),
            // The first one is not seen.
            ("pytest -q > a.log && npm test | tail -3", pytest, "", None),
            ("npm run check", "All 3 passed\n", "", Some((3, 0))),
            ("npm run check; grep -rn x a", "All 3 passed\n", "", None),
            ("npm run check", "done\n", "", None),
        ] {
            let mut heard = [out, errors].map(|text| {
                let mut heard = Heard::default();
                // A pipe gives it in pieces.
                text.as_bytes().chunks(7).for_each(|bytes| heard.add(bytes));
                heard.runs()
            });
            let runs = heard[0].and(std::mem::take(&mut heard[1]));
            let text = tail(&format!("{out}{errors}"), TAIL);
            let tests = journal::tests_of(command, &text, &runs);
            assert_eq!(tests, all, "{command}: {text}");
        }
    }

    #[test]
    fn the_tail_keeps_the_last_characters() {
        assert_eq!(tail("abcdef", 3), "def");
        assert_eq!(tail("ab", 3), "ab");
    }

    #[test]
    fn a_command_runs_in_its_folder_and_reports_its_exit() {
        let dir = folder(&[("ok.txt", "x")]);
        let passed = run(
            Interpreter::System,
            "git --version",
            dir.path(),
            Duration::from_secs(30),
        );
        assert!(passed.passed, "{passed:?}");
        assert!(passed.output.contains("git version"));
        let failed = run(
            Interpreter::System,
            "git rev-parse --verify no-such-ref",
            dir.path(),
            Duration::from_secs(30),
        );
        assert!(!failed.passed);
        assert!(failed.exit_code.is_some_and(|c| c != 0));
    }

    /// A command that starts a program, which writes `mark` two seconds later.
    #[cfg(windows)]
    fn leaves(dir: &Path, and_then: &str) -> String {
        fs::write(
            dir.join("later.cmd"),
            "@ping -n 3 127.0.0.1 >nul\r\n@echo x>mark.txt\r\n",
        )
        .unwrap();
        format!("start /b cmd /c .\\later.cmd >nul 2>nul & {and_then}")
    }

    #[cfg(windows)]
    #[test]
    fn a_command_that_is_stopped_takes_with_it_what_it_started() {
        let dir = folder(&[]);
        let line = leaves(dir.path(), "ping -n 30 127.0.0.1 >nul");
        let started = Instant::now();
        let out = run(
            Interpreter::System,
            &line,
            dir.path(),
            Duration::from_millis(700),
        );
        assert_eq!(out.exit_code, None);
        assert!(started.elapsed() < Duration::from_secs(5));
        thread::sleep(Duration::from_secs(4));
        assert!(!dir.path().join("mark.txt").exists());
    }

    /// Such as the server that a build tool keeps for the next build.
    #[cfg(windows)]
    #[test]
    fn what_a_command_left_running_goes_on_after_its_end() {
        let dir = folder(&[]);
        let line = leaves(dir.path(), "exit 0");
        let out = run(
            Interpreter::System,
            &line,
            dir.path(),
            Duration::from_secs(20),
        );
        assert!(out.passed, "{}", out.output);
        let until = Instant::now() + Duration::from_secs(15);
        while !dir.path().join("mark.txt").exists() {
            assert!(Instant::now() < until, "it was ended with the command");
            thread::sleep(Duration::from_millis(50));
        }
    }

    /// A host that is killed closes its job and ends nothing itself.
    #[cfg(windows)]
    #[test]
    fn a_command_goes_with_its_host() {
        let dir = folder(&[]);
        let line = leaves(dir.path(), "ping -n 30 127.0.0.1 >nul");
        let mut process = Interpreter::System.command(&line).unwrap();
        process.current_dir(dir.path());
        let (mut child, tree) = background::start(&mut process).unwrap();
        thread::sleep(Duration::from_millis(500));
        assert!(child.try_wait().unwrap().is_none());
        drop(tree);
        child.wait().unwrap();
        thread::sleep(Duration::from_secs(4));
        assert!(!dir.path().join("mark.txt").exists());
    }
}
