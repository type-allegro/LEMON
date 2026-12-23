//! The verify command of a Run (docs/extension.md section 14.4): detected in the workspace root
//! unless the person set one, run in each worktree and on the merged tree with the shell of the
//! OS, at most 10 minutes, keeping the last 4000 characters of its output.
use std::{
    fs,
    io::Read,
    path::Path,
    process::{Command, Stdio},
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

/// What one run of the verify command found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    /// The exit code, or `None` when the command did not start or ran out of time.
    pub exit_code: Option<i32>,
    pub passed: bool,
    /// Tests passed and failed when the output says so.
    pub tests_passed: Option<i64>,
    pub tests_failed: Option<i64>,
    pub output: String,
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
/// `failing`, or after `pass` / `fail` in TAP summaries (`# pass 52`).
fn count_on(line: &str, before: &[&str], after: &[&str]) -> Option<i64> {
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
        {
            found = Some(n);
        }
    }
    found
}

/// Tests passed and failed as the output of common runners reports them (npm with jest, vitest or
/// node --test, cargo test, pytest, mocha).
pub fn counts(output: &str) -> (Option<i64>, Option<i64>) {
    let passed_words = (["passed", "passing"].as_slice(), ["pass"].as_slice());
    let failed_words = (["failed", "failing"].as_slice(), ["fail"].as_slice());
    // cargo prints one summary per test binary: their sum.
    let summaries: Vec<&str> = output
        .lines()
        .filter(|l| l.contains("test result:"))
        .collect();
    if !summaries.is_empty() {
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
        (Some(p), None) => (Some(p), Some(0)),
        other => other,
    }
}

/// Runs `command` in `cwd` with the shell of the OS, at most `limit`.
pub fn run(command: &str, cwd: &Path, limit: Duration) -> Outcome {
    let started = Instant::now();
    let mut process = shell(command);
    process
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        process.process_group(0);
    }
    let Ok(mut child) = process.spawn() else {
        return Outcome {
            exit_code: None,
            passed: false,
            tests_passed: None,
            tests_failed: None,
            output: format!("LEMON could not start {command}."),
            ms: 0,
        };
    };
    let output = Arc::new(Mutex::new(Vec::<u8>::new()));
    let mut readers = Vec::new();
    for pipe in [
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
    .flatten()
    {
        let output = Arc::clone(&output);
        readers.push(thread::spawn(move || {
            let mut pipe = pipe;
            let mut buffer = [0u8; 8192];
            while let Ok(n) = pipe.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                let mut out = output.lock().unwrap_or_else(PoisonError::into_inner);
                out.extend_from_slice(&buffer[..n]);
                // Keep a bounded tail: the last 64 KiB is plenty for 4000 characters.
                if out.len() > 128 * 1024 {
                    let cut = out.len() - 64 * 1024;
                    out.drain(..cut);
                }
            }
        }));
    }
    let deadline = started + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                kill_tree(&mut child);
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
    let bytes = output
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let mut text = tail(&String::from_utf8_lossy(&bytes), TAIL);
    let exit_code = status.and_then(|s| s.code());
    if status.is_none() {
        text = tail(
            &format!("{text}\nLEMON stopped {command} after 10 minutes."),
            TAIL,
        );
    }
    let (tests_passed, tests_failed) = counts(&text);
    Outcome {
        passed: exit_code == Some(0),
        exit_code,
        tests_passed,
        tests_failed,
        output: text,
        ms: i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX),
    }
}

#[cfg(unix)]
fn shell(command: &str) -> Command {
    let mut process = Command::new("sh");
    process.arg("-c").arg(command);
    process
}

#[cfg(windows)]
fn shell(command: &str) -> Command {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let mut process = Command::new("cmd.exe");
    process
        .raw_arg("/D /S /C \"")
        .raw_arg(command)
        .raw_arg("\"")
        .creation_flags(CREATE_NO_WINDOW);
    process
}

fn kill_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        if let Ok(pid) = i32::try_from(child.id()) {
            // SAFETY: a signal to the process group this child leads.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        let _ = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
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
            counts("Tests:       1 failed, 51 passed, 52 total"),
            (Some(51), Some(1))
        );
        assert_eq!(counts(" Tests  52 passed (52)\n"), (Some(52), Some(0)));
        assert_eq!(
            counts(
                "test result: ok. 40 passed; 0 failed; 0 ignored\ntest result: ok. 12 passed; 0 failed;"
            ),
            (Some(52), Some(0))
        );
        assert_eq!(
            counts("# tests 9\n# pass 8\n# fail 1\n"),
            (Some(8), Some(1))
        );
        assert_eq!(
            counts("===== 5 passed, 1 failed in 0.12s ====="),
            (Some(5), Some(1))
        );
        assert_eq!(
            counts("  3 passing (20ms)\n  1 failing\n"),
            (Some(3), Some(1))
        );
        assert_eq!(counts("ok  example.com/x 0.01s\n"), (None, None));
    }

    #[test]
    fn the_tail_keeps_the_last_characters() {
        assert_eq!(tail("abcdef", 3), "def");
        assert_eq!(tail("ab", 3), "ab");
    }

    #[test]
    fn a_command_runs_in_its_folder_and_reports_its_exit() {
        let dir = folder(&[("ok.txt", "x")]);
        let passed = run("git --version", dir.path(), Duration::from_secs(30));
        assert!(passed.passed, "{passed:?}");
        assert!(passed.output.contains("git version"));
        let failed = run(
            "git rev-parse --verify no-such-ref",
            dir.path(),
            Duration::from_secs(30),
        );
        assert!(!failed.passed);
        assert!(failed.exit_code.is_some_and(|c| c != 0));
    }
}
