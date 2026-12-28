//! What the examples of the agents give (docs/desktop.md section 7.14). When versions do not fit
//! together, each command runs once in each version and once in the base, one after the other, in a
//! worktree of its own: never in the folder of the project, and never in the copy of an agent, so that
//! what a command writes changes nothing of the Run. It is a command the agent ran in this Run
//! (`report`), so a rule or the person let it through already.
use super::{
    State,
    engine::{self, now_ms},
    git,
    model::{self, Example, Given, Run},
    text, verify,
};
use crate::journal::{Shared, spellings};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Weak, atomic::Ordering},
    thread,
    time::Duration,
};

/// How long one command may take, with everything it started.
const LIMIT: Duration = Duration::from_secs(10);
/// The letters of an answer on screen.
const MOST: usize = 60;
/// Folders of installed packages, which git leaves out of a copy and a command may need.
const INSTALLED: [&str; 3] = ["node_modules", ".venv", "venv"];

/// The examples of a Run in the order of its agents, each command once.
pub(crate) fn of(run: &Run) -> Vec<&Example> {
    let mut all: Vec<&Example> = Vec::new();
    for example in run
        .agents
        .iter()
        .filter_map(|a| a.report())
        .flat_map(|r| &r.examples)
    {
        let known = |e: &&Example| e.command == example.command && e.folder == example.folder;
        if !all.iter().any(known) {
            all.push(example);
        }
    }
    all
}

/// What `example` gave in `commit`, `None` while it did not run there.
pub(crate) fn given<'a>(run: &'a Run, example: &Example, commit: &str) -> Option<&'a Given> {
    run.merge.given.iter().find(|given| {
        given.command == example.command && given.folder == example.folder && given.commit == commit
    })
}

/// The next command to run and the commit to run it in: both versions first, for the title of the
/// request waits for them, then the base.
fn due(run: &Run) -> Option<(Example, String)> {
    if !run.window || !run.merge.is_stopped() || model::is_final(&run.state) {
        return None;
    }
    let mut commits: Vec<&String> = Vec::new();
    for commit in run.merge.at_hand().flat_map(|c| &c.commits) {
        if !commit.is_empty() && !commits.contains(&commit) {
            commits.push(commit);
        }
    }
    if commits.is_empty() {
        return None;
    }
    commits.push(&run.base.commit);
    of(run).into_iter().find_map(|example| {
        let commit = commits.iter().find(|c| given(run, example, c).is_none())?;
        Some((example.clone(), (*commit).clone()))
    })
}

/// Runs what is due in a job of its own: the merge and the agents do not wait for it.
pub(super) fn start(state: &Arc<State>, run: &Run) {
    if due(run).is_none() {
        return;
    }
    let Some(claim) = state.claims.try_take(&format!("{}/examples", run.id)) else {
        return;
    };
    let (weak, id) = (Arc::downgrade(state), run.id.clone());
    let started = thread::Builder::new()
        .name("lemon-coderun-examples".to_owned())
        .spawn(move || {
            // The state is held only between two commands.
            while next(&weak, &id) {}
            if let Some(state) = weak.upgrade() {
                if let Some(journal) = state.journal.get() {
                    clear(&state, journal, &id);
                }
                drop(claim);
                state.ring();
            }
        });
    if started.is_err() {
        eprintln!("LEMON host: Runs: the examples could not start");
    }
}

fn folder(state: &State, run: &str) -> PathBuf {
    state.worktrees().join(run).join("examples")
}

fn clear(state: &State, journal: &Shared, id: &str) {
    if let Ok(run) = engine::load(journal, id)
        && let Ok(repo) = engine::repo_of(journal, &run)
    {
        git::remove_worktrees(&repo, &[&folder(state, id)], &[], None);
    }
}

/// Runs one command and stores what it gave. False when nothing is left to run, or the host ends.
fn next(weak: &Weak<State>, id: &str) -> bool {
    let Some(state) = weak.upgrade() else {
        return false;
    };
    let Some(journal) = state.journal.get().map(Arc::clone) else {
        return false;
    };
    let Ok(run) = engine::load(&journal, id) else {
        return false;
    };
    let Some((example, commit)) = due(&run) else {
        return false;
    };
    if state.stopping.load(Ordering::SeqCst) {
        return false;
    }
    let dir = folder(&state, id);
    let ready = engine::repo_of(&journal, &run)
        .map_err(|e| e.message)
        .and_then(|repo| git::add_detached(&repo, &dir, &commit));
    let copies: Vec<PathBuf> = run
        .agents
        .iter()
        .map(|a| PathBuf::from(&a.worktree))
        .collect();
    drop(state);
    let gave = match ready {
        Ok(()) => {
            for failure in install(&dir, &example.folder, &copies) {
                eprintln!("LEMON host: Runs: {failure}");
            }
            let command = in_place(&example.command, &copies, &dir);
            let outcome = verify::run(example.shell, &command, &dir.join(&example.folder), LIMIT);
            answer(&outcome, &dir)
        }
        Err(e) => {
            eprintln!("LEMON host: Runs: {e}");
            None
        }
    };
    let Some(state) = weak.upgrade() else {
        return false;
    };
    let _guard = state.lock();
    let Ok(mut run) = engine::load(&journal, id) else {
        return false;
    };
    // Decided, thrown away or told anew meanwhile: what it gave is of no use, or of the next look.
    if !run.merge.is_stopped() || given(&run, &example, &commit).is_some() {
        return due(&run).is_some();
    }
    run.merge.given.push(Given {
        command: example.command,
        folder: example.folder,
        commit,
        gave,
    });
    match engine::save(&journal, &mut run, now_ms()) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("LEMON host: Runs: {}", e.message);
            false
        }
    }
}

/// The command with the folder it runs in now where it names the copy of an agent.
fn in_place(command: &str, copies: &[PathBuf], dir: &Path) -> String {
    let to = spellings(dir);
    let pairs = copies
        .iter()
        .flat_map(|copy| spellings(copy).into_iter().zip(&to));
    pairs.fold(command.to_owned(), |command, (copy, to)| {
        command.replace(&copy, to)
    })
}

/// Links the installed packages of an agent's copy, at the top and where the command runs. Returns
/// what could not be linked: the command can still answer without it.
fn install(dir: &Path, folder: &str, copies: &[PathBuf]) -> Vec<String> {
    let mut failures = Vec::new();
    let mut places = vec![""];
    if !folder.is_empty() {
        places.push(folder);
    }
    for place in places {
        for name in INSTALLED {
            let to = dir.join(place).join(name);
            let from = copies.iter().map(|copy| copy.join(place).join(name));
            if fs::symlink_metadata(&to).is_err()
                && let Some(from) = from.into_iter().find(|from| from.is_dir())
                && let Err(e) = link(&from, &to)
            {
                failures.push(format!(
                    "{} was not linked to {}: {e}",
                    to.display(),
                    from.display()
                ));
            }
        }
    }
    failures
}

#[cfg(unix)]
fn link(from: &Path, to: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(from, to)
}

/// A junction: Windows lets only some people make a link. It is made without a shell, for which
/// `&`, `^` and `%` in the name of a folder have a meaning.
#[cfg(windows)]
fn link(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir(to)?;
    junction::point(to, from).inspect_err(|_| {
        // The empty folder would stand for packages that are not there.
        let _ = fs::remove_dir(to);
    })
}

#[cfg(windows)]
mod junction {
    use std::{
        ffi::c_void,
        fs, io,
        os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
        path::{Path, absolute},
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{GENERIC_WRITE, HANDLE},
        Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT},
    };

    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;

    // `windows-sys` has it behind a feature that this program does not take.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn DeviceIoControl(
            device: HANDLE,
            code: u32,
            input: *const c_void,
            input_size: u32,
            output: *mut c_void,
            output_size: u32,
            returned: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;
    }

    /// Makes the empty folder `at` a junction to the folder `to` of this computer.
    pub fn point(at: &Path, to: &Path) -> io::Result<()> {
        let data = data(to)?;
        let folder = fs::OpenOptions::new()
            .access_mode(GENERIC_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(at)?;
        let mut returned = 0;
        // SAFETY: folder owns a live handle, data is readable for the size given, and the call waits
        // for its end because the handle was not opened for overlapped use.
        let done = unsafe {
            DeviceIoControl(
                folder.as_raw_handle(),
                FSCTL_SET_REPARSE_POINT,
                data.as_ptr().cast(),
                data.len() as u32,
                ptr::null_mut(),
                0,
                &raw mut returned,
                ptr::null_mut(),
            )
        };
        if done == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// The REPARSE_DATA_BUFFER of a junction: its tag and size, the place and size of its two names,
    /// and the names, one for the system and one to show.
    fn data(to: &Path) -> io::Result<Vec<u8>> {
        let invalid = |why| io::Error::new(io::ErrorKind::InvalidInput, why);
        let to = absolute(to)?;
        let wide: Vec<u16> = to.as_os_str().encode_wide().collect();
        let verbatim: Vec<u16> = r"\\?\".encode_utf16().collect();
        let shown = wide.strip_prefix(verbatim.as_slice()).unwrap_or(&wide);
        if shown.get(1) != Some(&u16::from(b':')) {
            return Err(invalid("a junction leads only to a drive of this computer"));
        }
        let system: Vec<u16> = r"\??\"
            .encode_utf16()
            .chain(shown.iter().copied())
            .collect();
        let (system_size, shown_size) = (2 * system.len(), 2 * shown.len());
        // Four numbers of 16 bits, and a zero behind each name.
        let names = 8 + system_size + 2 + shown_size + 2;
        let size = |n: usize| u16::try_from(n).map_err(|_| invalid("the path is too long"));
        let mut data = Vec::with_capacity(8 + names);
        data.extend(IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
        for number in [names, 0, 0, system_size, system_size + 2, shown_size] {
            data.extend(size(number)?.to_le_bytes());
        }
        for name in [system.as_slice(), shown] {
            data.extend(name.iter().chain(&[0]).flat_map(|unit| unit.to_le_bytes()));
        }
        Ok(data)
    }
}

/// The first line that came out, or why the command failed. `None` when it did not run, or when the
/// line is too long to tell what it says.
fn answer(outcome: &verify::Outcome, dir: &Path) -> Option<model::Gave> {
    if !outcome.started {
        return None;
    }
    let ends: &[char] = if cfg!(windows) { &['\\', '/'] } else { &['/'] };
    let here: Vec<String> = spellings(dir)
        .iter()
        .flat_map(|dir| ends.iter().map(move |end| format!("{dir}{end}")))
        .collect();
    let short = |line: &str| {
        here.iter()
            .fold(plain(line), |line, here| line.replace(here, ""))
    };
    let filled = |line: String| Some(line.trim().to_owned()).filter(|l| !l.is_empty());
    if !outcome.passed {
        let error = outcome
            .output
            .lines()
            .map(plain)
            .find(|line| is_error(line));
        let last = |source: &str| source.lines().rev().find_map(|line| filled(short(line)));
        // Without words of its own: the exit, or that it was still running.
        let end = || match outcome.exit_code {
            Some(code) => format!("exit {code}"),
            None => format!("> {} s", LIMIT.as_secs()),
        };
        let said = powershell(&outcome.errors)
            .map(|sentence| short(&sentence))
            .or(error)
            .or_else(|| {
                // Of one that was stopped the last line says nothing about the end.
                outcome.exit_code?;
                let errors = last(&outcome.errors).map(|line| of_shell(&line).to_owned());
                errors.or_else(|| last(&outcome.output))
            });
        return Some(gave(&said.unwrap_or_else(end), false));
    }
    let mut lines = outcome.stdout.lines();
    let first = lines.find_map(|line| filled(short(line)));
    let first = first.unwrap_or_default();
    let cut = outcome.stdout.chars().count() >= verify::TAIL && !outcome.stdout.contains('\n');
    (!cut).then(|| gave(&first, true))
}

fn gave(line: &str, ok: bool) -> model::Gave {
    let line = line.replace('\t', " ");
    let shown = text::clipped(&line, MOST);
    model::Gave {
        // Two long lines can be the same up to where they are cut.
        whole: shown
            .ends_with('…')
            .then(|| git::sha256_hex(line.as_bytes())),
        text: shown,
        ok,
    }
}

/// A line of the error output without the name of the shell and the line in front:
/// `/usr/bin/bash: line 1: x: command not found`, `sh: 1: x: not found`.
fn of_shell(line: &str) -> &str {
    let Some((shell, mut rest)) = line.split_once(": ") else {
        return line;
    };
    let name = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    if !matches!(name, "sh" | "bash" | "bash.exe" | "dash") {
        return line;
    }
    rest = rest.strip_prefix("-c: ").unwrap_or(rest);
    match rest.split_once(": ") {
        Some((at, said)) if at.trim_start_matches("line ").parse::<u32>().is_ok() => said,
        _ => rest,
    }
}

/// The sentence of the error of PowerShell at the end of `errors`, without the marks around it.
fn powershell(errors: &str) -> Option<String> {
    let raw: Vec<&str> = errors.lines().collect();
    let lines: Vec<String> = raw.iter().map(|line| plain(line)).collect();
    of_windows_powershell(&lines).or_else(|| of_powershell_7(&raw, &lines))
}

/// Windows PowerShell 5.1: the sentence, the place of the error, its marks behind `+`, and what kind
/// it is. One that could not be read has its place in front of the sentence. The words for the place
/// are in the language of the system.
fn of_windows_powershell(lines: &[String]) -> Option<String> {
    /// A longer line goes on in the next one.
    const WIDTH: usize = 79;
    let kind = lines
        .iter()
        .rposition(|line| line.starts_with("    + CategoryInfo"))?;
    // Something else came after it.
    if lines[kind..]
        .iter()
        .any(|line| !line.is_empty() && !line.starts_with(' '))
    {
        return None;
    }
    let mark = |line: &String| line.starts_with("+ ");
    let mut end = kind;
    while end > 0 && mark(&lines[end - 1]) {
        end -= 1;
    }
    if end < kind {
        end = end.checked_sub(1)?;
    }
    let mut start = end.checked_sub(1)?;
    // A letter of Korean takes two places.
    let width = |line: &str| {
        line.chars()
            .map(|c| 1 + usize::from(c >= '\u{1100}'))
            .sum::<usize>()
    };
    while start > 0 && !mark(&lines[start - 1]) && width(&lines[start - 1]) >= WIDTH {
        start -= 1;
    }
    let sentence = lines[start..end].concat();
    // `Write-Error` names the line it stands in, which begins with what LEMON put there.
    let own = sentence
        .strip_prefix(super::shells::UTF8.trim_end())
        .and_then(|line| line.rsplit_once(" : "));
    let sentence = own.map_or(sentence.as_str(), |(_, said)| said).trim();
    (!sentence.is_empty()).then(|| sentence.to_owned())
}

/// PowerShell 7: `Name: the sentence`, or the name alone, the line of the script and the sentence
/// behind a `|`. All of it is red, which tells it from the words of a program.
fn of_powershell_7(raw: &[&str], lines: &[String]) -> Option<String> {
    const RED: &str = "\u{1b}[31;1m";
    let named = |at: &usize| {
        let name = lines[*at].split_once(':').map(|(name, _)| name);
        raw[*at].starts_with(RED)
            && name.is_some_and(|name| {
                !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '-')
            })
    };
    let head = (0..raw.len()).rev().find(named)?;
    let coloured = |line: &&str| line.trim().is_empty() || line.starts_with('\u{1b}');
    if !raw[head..].iter().all(coloured) {
        return None;
    }
    let first = lines[head].trim();
    if !first.ends_with(':') {
        return Some(first.to_owned());
    }
    // In front of the `|` of the script stands the number of its line.
    let behind = lines[head..].iter().filter_map(|line| {
        let (number, text) = line.split_once('|')?;
        number.trim().is_empty().then(|| text.trim())
    });
    let all = behind.collect::<Vec<_>>().join(" ");
    let sentence = all.rsplit('~').next().unwrap_or("").trim();
    (!sentence.is_empty()).then(|| sentence.to_owned())
}

/// `RangeError: Invalid time value`, `ValueError: …`, `panic: …`: what a program says of its end.
fn is_error(line: &str) -> bool {
    line.split_once(':').is_some_and(|(name, _)| {
        let named = ["Error", "Exception", "error", "panic", "fatal"];
        !name.is_empty()
            && !name.contains(char::is_whitespace)
            && !name.contains(['/', '\\'])
            && named.iter().any(|word| name.ends_with(word))
    })
}

/// A line without the colours and the other codes of a terminal.
pub(super) fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line.chars().peekable();
    while let Some(c) = rest.next() {
        if c == '\u{1b}' {
            match rest.next() {
                // `ESC [ 31 m`: up to its letter.
                Some('[') => while rest.next().is_some_and(|c| !('@'..='~').contains(&c)) {},
                // `ESC ] … BEL`: a title or a link.
                Some(']') => while rest.next().is_some_and(|c| c != '\u{7}' && c != '\\') {},
                _ => {}
            }
        } else if !c.is_control() || c == '\t' {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{super::shells::Interpreter, *};

    /// The shell of Claude Code, which these commands are written for.
    fn run(command: &str, dir: &Path, limit: Duration) -> verify::Outcome {
        verify::run(Interpreter::of("claude-code"), command, dir, limit)
    }

    fn told(command: &str) -> Option<(String, bool)> {
        let dir = tempfile::tempdir().unwrap();
        let outcome = run(command, dir.path(), Duration::from_secs(20));
        answer(&outcome, dir.path()).map(|gave| (gave.text, gave.ok))
    }

    fn said(text: &str, ok: bool) -> Option<(String, bool)> {
        Some((text.to_owned(), ok))
    }

    #[test]
    fn a_command_names_the_copy_it_runs_in_and_finds_the_packages_of_an_agent() {
        let dir = tempfile::tempdir().unwrap();
        let (copy, here) = (dir.path().join("a copy"), dir.path().join("examples 예"));
        for folder in [
            &copy.join("node_modules"),
            &copy.join("web/.venv"),
            &here.join("web"),
        ] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join("it.txt"), "it\n").unwrap();
        }
        let copies = [copy.clone()];
        for name in spellings(&copy) {
            let command = in_place(
                &format!("cat '{name}/web/it.txt'; echo '{name}/x'"),
                &copies,
                &here,
            );
            assert!(!command.contains("a copy"), "{command}");
            let gave = answer(&run(&command, &here, LIMIT), &here).unwrap();
            assert_eq!((gave.text.as_str(), gave.ok), ("it", true), "{command}");
            let shown = in_place(&format!("echo '{name}/x'"), &copies, &here);
            assert_eq!(answer(&run(&shown, &here, LIMIT), &here).unwrap().text, "x");
        }
        assert_eq!(install(&here, "web", &copies), Vec::<String>::new());
        for packages in ["node_modules", "web/.venv"] {
            let link = here.join(packages);
            assert_eq!(fs::read_to_string(link.join("it.txt")).unwrap(), "it\n");
            assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        }
    }

    // Each agent of Windows has a shell of its own, and none is the one of the system.
    #[cfg(windows)]
    #[test]
    fn an_example_runs_in_the_shell_of_its_agent() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.txt"), "x").unwrap();
        let told = |shell: Interpreter, command: &str| {
            let outcome = verify::run(shell, command, dir.path(), Duration::from_secs(20));
            answer(&outcome, dir.path()).map(|gave| (gave.text, gave.ok))
        };
        let bash = Interpreter::of("claude-code");
        assert_eq!(
            bash,
            Interpreter::Bash,
            "Git for Windows is on this computer"
        );
        assert_eq!(
            told(bash, "[ -f b ] || echo '날짜 \"*\"' ${PWD:+$((1+1))}"),
            said("날짜 \"*\" 2", true)
        );
        assert_eq!(told(bash, "ls|cat"), said("a.txt", true));
        assert_eq!(
            told(bash, "printf%"),
            said("printf%: command not found", false)
        );
        for tool in ["codex", "cursor"] {
            let shell = Interpreter::of(tool);
            assert_eq!(shell, Interpreter::PowerShell);
            assert_eq!(
                told(shell, "$n = 2; Write-Output \"날짜 '$n'\""),
                said("날짜 '2'", true)
            );
            assert_eq!(told(shell, "exit 3"), said("exit 3", false));
            // In the words of the version and the language that is installed here.
            for command in [
                "Get-NoSuch1 a",
                "echo )",
                "function f { Get-NoSuch1 }\nf; exit 1",
            ] {
                let (text, ok) = told(shell, command).unwrap();
                assert!(!ok && text.chars().count() > 12, "{command}: {text}");
                assert!(
                    !text.contains(['~', '+', '|']) && !text.contains("CategoryInfo"),
                    "{command}: {text}"
                );
            }
        }
        assert_eq!(
            told(Interpreter::System, "echo %OS%"),
            said("Windows_NT", true)
        );
    }

    #[test]
    fn the_first_line_that_came_out_is_the_answer() {
        assert_eq!(told("printf 5"), said("5", true));
        assert_eq!(
            told("printf '\\n\\n  2026-03-04 \\nmore\\n'"),
            said("2026-03-04", true)
        );
        assert_eq!(told("true"), said("", true));
        // A warning is no answer, whichever came first.
        assert_eq!(
            told("echo '(node:4711) Warning: old' >&2; echo 7"),
            said("7", true)
        );
        assert_eq!(
            told("printf '\\033[31mred\\033[0m\\033]0;title\\007 one\\n'"),
            said("red one", true)
        );
        assert_eq!(told("pwd; true").map(|(_, ok)| ok), Some(true));
    }

    #[test]
    fn a_command_that_failed_says_so_in_its_own_words() {
        assert_eq!(
            told(
                "printf 'x.mjs:3\\n  throw 1\\n\\nRangeError: Invalid time value\\n    at x\\n' >&2; exit 1"
            ),
            said("RangeError: Invalid time value", false)
        );
        assert_eq!(told("exit 3"), said("exit 3", false));
        assert_eq!(told("echo half; exit 1"), said("half", false));
        // Why it failed stands in the error output, and there at the end.
        assert_eq!(
            told("echo out; echo first >&2; echo 'no such date' >&2; exit 2"),
            said("no such date", false)
        );
        assert_eq!(told("echo one; echo two; exit 1"), said("two", false));
        assert_eq!(told("false"), said("exit 1", false));
    }

    fn failed(errors: &str) -> String {
        let outcome = verify::Outcome {
            started: true,
            exit_code: Some(1),
            output: errors.to_owned(),
            errors: errors.to_owned(),
            ..verify::Outcome::default()
        };
        answer(&outcome, Path::new("/nowhere")).unwrap().text
    }

    // As Windows PowerShell 5.1 and PowerShell 7 wrote them on a Windows in Korean, whose words for
    // the place of an error are no help to find it.
    #[test]
    fn an_error_of_powershell_is_its_sentence_without_the_marks() {
        let place = "위치 줄:1 문자:55\r\n+ [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Get-Foo1 a\r\n+                                                       ~~~~~~~~\r\n";
        let kind = "    + CategoryInfo          : ObjectNotFound: (Get-Foo1:String) [], CommandNotFoundEx \r\n   ception\r\n    + FullyQualifiedErrorId : CommandNotFoundException\r\n \r\n";
        let long = "Get-Foo1 : The term 'Get-Foo1' is not recognized as the name of a cmdlet, function, script file, or operable program. C\r\nheck the spelling of the name.\r\n";
        let shown = "Get-Foo1 : The term 'Get-Foo1' is not recognized as the…";
        assert_eq!(failed(&format!("{long}{place}{kind}")), shown);
        assert_eq!(failed(&format!("a note\n{long}{place}{kind}")), shown);
        // One that could not be read has its place in front, or none.
        let unread = "Unexpected token ')' in expression or statement.";
        assert_eq!(failed(&format!("{place}{unread}\r\n{kind}")), unread);
        assert_eq!(failed(&format!("{unread}\r\n{kind}")), unread);
        // It names the whole line LEMON gave it.
        assert_eq!(
            failed(&format!(
                "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Write-Error 'told so' : told so\r\n{kind}"
            )),
            "told so"
        );
        // What a program says after it is newer.
        assert_eq!(failed(&format!("{long}{place}{kind}gave up\n")), "gave up");

        let (red, blue, end) = ("\u{1b}[31;1m", "\u{1b}[36;1m", "\u{1b}[0m");
        assert_eq!(
            failed(&format!(
                "note\n{red}Get-Foo1: {red}'Get-Foo1' is not known.{end}\r\n{red}{red}Check the name.{end}\r\n"
            )),
            "Get-Foo1: 'Get-Foo1' is not known."
        );
        let line =
            format!("{red}{blue}Line |{end}\r\n{red}{blue}   3 | {end} {blue}Get-Foo1 a{end}\r\n");
        assert_eq!(
            failed(&format!(
                "{red}Get-Foo1: {end}\r\n{line}{blue}     | {red} ~~~~~~~~{end}\r\n{blue}     | {red}'Get-Foo1' is not known.{end}\r\n{red}Check the name.{end}\r\n"
            )),
            "'Get-Foo1' is not known."
        );
        assert_eq!(
            failed(&format!(
                "{red}ParserError: {end}\r\n{line}{blue}     | {red}   ~{end}\r\n{blue}     | {red}At line:1 char:60 + echo ) + {end}\r\n{blue}     | {red}~ Unexpected token ')'.{end}\r\n"
            )),
            "Unexpected token ')'."
        );
    }

    #[test]
    fn a_shell_says_its_own_name_and_that_is_no_part_of_the_error() {
        assert_eq!(
            failed("/usr/bin/bash: line 1: printf%: command not found\n"),
            "printf%: command not found"
        );
        assert_eq!(
            failed("/usr/bin/bash: -c: line 2: syntax error: unexpected end of file\n"),
            "syntax error: unexpected end of file"
        );
        assert_eq!(failed("sh: 1: printf%: not found\n"), "printf%: not found");
        assert_eq!(
            failed("cat: nofile: No such file or directory\n"),
            "cat: nofile: No such file or directory"
        );
    }

    #[test]
    fn a_command_whose_shell_did_not_start_has_no_answer() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        let outcome = verify::run(Interpreter::default(), "echo 5", &gone, LIMIT);
        assert!(!outcome.started);
        assert_eq!(answer(&outcome, &gone), None);
    }

    #[test]
    fn packages_are_linked_from_and_to_folders_of_any_name() {
        let dir = tempfile::tempdir().unwrap();
        // The names a command line of Windows trips over.
        let copy = dir.path().join("a & b (100%) ^");
        let here = dir.path().join("%OS% & c ^ 예");
        fs::create_dir_all(copy.join("node_modules")).unwrap();
        fs::create_dir(&here).unwrap();
        fs::write(copy.join("node_modules/it.txt"), "it\n").unwrap();
        assert_eq!(
            install(&here, "", std::slice::from_ref(&copy)),
            Vec::<String>::new()
        );
        let link = here.join("node_modules");
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read_to_string(link.join("it.txt")).unwrap(), "it\n");
        // Taking the link away leaves what it leads to.
        #[cfg(windows)]
        fs::remove_dir(&link).unwrap();
        #[cfg(unix)]
        fs::remove_file(&link).unwrap();
        assert!(copy.join("node_modules/it.txt").is_file());
        // One that cannot be made is told, and nothing is left in its place.
        let failures = install(&here.join("not there"), "", std::slice::from_ref(&copy));
        assert_eq!(failures.len(), 1, "{failures:?}");
        assert!(failures[0].contains("node_modules"), "{failures:?}");
        assert!(!here.join("not there").exists());
    }

    #[test]
    fn a_long_line_is_shown_cut_and_compared_whole() {
        let line = |end: &str| format!("printf '{}{end}\\n'", "ab ".repeat(40));
        let dir = tempfile::tempdir().unwrap();
        let of = |command: &str| answer(&run(command, dir.path(), LIMIT), dir.path()).unwrap();
        let (one, two) = (of(&line("1")), of(&line("2")));
        assert_eq!(one.text, two.text);
        assert!(one.text.chars().count() <= MOST);
        assert_ne!(one, two);
        assert_eq!(one, of(&line("1")));
        // A line that did not end within what is kept says nothing.
        assert_eq!(told("head -c 9000 /dev/zero | tr '\\0' a"), None);
        assert_eq!(
            told("echo 5; head -c 9000 /dev/zero | tr '\\0' a"),
            said("5", true)
        );
    }
}
