//! Agent processes (docs/extension.md sections 7.2, 7.6 and 7.8): the executable, the login
//! check, the spawn in a process group of its own (a job object on Windows), the newest 64 KiB of
//! stderr, and the end of the group.
//!
//! On Windows `claude` and `codex` are found as `<name>.exe` or as the `<name>.cmd` shim that npm
//! installs, the way a Windows shell tries them: PATH folder by folder, `.exe` before `.cmd` in each.
//! A `.cmd` is started by `std::process::Command`, which runs it through `cmd.exe` with every
//! argument quoted so that quotes, `%`, `^`, `&` and `|` reach the agent as they were; it refuses an
//! argument with a line break, and that is a failed start (the arguments of section 7.2 and 7.3
//! never hold one: the prompt goes to the agent's stdin).
use super::refusal;
use crate::api::ApiError;
use std::{
    collections::VecDeque,
    env,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// The answer of `session.start` on a host whose external agents are off.
pub const OFF: &str = "LEMON starts no agents on this computer.";
/// How long the login check may take.
pub const LOGIN_LIMIT: Duration = Duration::from_secs(15);
/// How much of stderr is kept.
const STDERR_KEPT: usize = 64 * 1024;

/// Whether `LEMON_EXTERNAL_PROVIDERS=off` turned external agents off for this host.
pub fn providers_off() -> bool {
    env::var_os("LEMON_EXTERNAL_PROVIDERS").is_some_and(|v| v == "off")
}

/// Whether a path is a safe place for an executable or its folder: absolute, outside the
/// working folder, not writable by others (as `docs/providers.md` resolves providers).
fn safe(path: &Path, cwd: &Path, directory: bool) -> bool {
    if !path.is_absolute() || path.starts_with(cwd) {
        return false;
    }
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode();
        if mode & 0o002 != 0 || (!directory && mode & 0o111 == 0) {
            return false;
        }
    }
    if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

/// The file name endings an agent executable may have, in the order a Windows shell tries them in
/// one folder (`PATHEXT`: `.exe` before `.cmd`; the shim npm installs is a `.cmd`).
#[cfg(windows)]
const SUFFIXES: [&str; 2] = [".exe", ".cmd"];
#[cfg(not(windows))]
const SUFFIXES: [&str; 1] = [env::consts::EXE_SUFFIX];

/// A path without the verbatim prefix (`\\?\`) that `canonicalize` gives on Windows, when the
/// plain form names the same file: `cmd.exe` cannot run a batch file given in the prefixed form.
fn plain(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\")
            && !rest.starts_with("UNC\\")
            && rest.as_bytes().get(1) == Some(&b':')
        {
            return PathBuf::from(rest.to_owned());
        }
    }
    path
}

/// `name` in the folder `dir`, with the first ending of `SUFFIXES` that has a file there.
fn in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    SUFFIXES
        .iter()
        .map(|suffix| dir.join(format!("{name}{suffix}")))
        .find(|path| path.is_file())
}

/// The first safe `name` in the safe folders `dirs`, in their order; in one folder the endings
/// of `SUFFIXES` in theirs.
fn find(name: &str, dirs: impl Iterator<Item = PathBuf>, cwd: &Path) -> Option<PathBuf> {
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    dirs.filter(|dir| dir.is_absolute() && !dir.starts_with(&cwd))
        .filter_map(|dir| dir.canonicalize().ok())
        .filter(|dir| safe(dir, &cwd, true))
        .find_map(|dir| {
            SUFFIXES
                .iter()
                .filter_map(|suffix| dir.join(format!("{name}{suffix}")).canonicalize().ok())
                .find(|exe| safe(exe, &cwd, false))
        })
        .map(plain)
}

/// The executable `name` (`claude` or `codex`): from `LEMON_AGENT_BIN_DIR` when external
/// agents are off (tests), else from the safe folders of PATH. Off without that folder is
/// `unsupported`.
pub fn resolve(name: &str, label: &str, cwd: &Path) -> Result<PathBuf, ApiError> {
    let missing = || refusal::not_installed(label);
    if providers_off() {
        let dir = env::var_os("LEMON_AGENT_BIN_DIR")
            .map(PathBuf::from)
            .filter(|d| d.is_absolute() && d.is_dir())
            .ok_or_else(refusal::off)?;
        return in_dir(&dir, name).ok_or_else(missing);
    }
    let path = env::var_os("PATH").unwrap_or_default();
    find(name, env::split_paths(&path), cwd).ok_or_else(missing)
}

/// Runs a command with a time limit and returns its exit success and stdout, or `None` when it
/// could not start, ran too long or gave way to what waits (`gives_way`); it is killed then.
pub fn run_limited(
    program: &Path,
    args: &[&str],
    cwd: &Path,
    limit: Duration,
    gives_way: &dyn Fn() -> bool,
) -> Option<(bool, String)> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // On Windows the job also holds what a `.cmd` shim started; it ends with this function.
    let (mut child, _group) = launch(&mut command, false).ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.by_ref().take(1024 * 1024).read_to_string(&mut text);
        text
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let text = reader.join().unwrap_or_default();
                return Some((status.success(), text));
            }
            Ok(None) if started.elapsed() < limit && !gives_way() => {
                thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// What the login check found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Login {
    In,
    Out,
    /// It could not run, ran out of `LOGIN_LIMIT`, gave way, or its answer names no login.
    Unknown,
}

/// The login check of section 7.6; its output is never stored. It ends early when `gives_way`.
pub fn login(program: &Path, codex: bool, cwd: &Path, gives_way: &dyn Fn() -> bool) -> Login {
    let args: &[&str] = if codex {
        &["login", "status"]
    } else {
        &["auth", "status", "--json"]
    };
    let Some((ok, text)) = run_limited(program, args, cwd, LOGIN_LIMIT, gives_way) else {
        return Login::Unknown;
    };
    let signed_in = if codex {
        Some(ok)
    } else {
        serde_json::from_str::<serde_json::Value>(text.trim())
            .ok()
            .and_then(|v| v.get("loggedIn").and_then(serde_json::Value::as_bool))
    };
    match signed_in {
        Some(true) => Login::In,
        Some(false) => Login::Out,
        None => Login::Unknown,
    }
}

/// The newest bytes of a process's stderr.
#[derive(Debug, Default)]
pub struct Ring {
    bytes: VecDeque<u8>,
    /// The pipe is closed: nothing follows.
    pub ended: bool,
}

impl Ring {
    pub fn push(&mut self, data: &[u8]) {
        self.bytes.extend(data);
        let extra = self.bytes.len().saturating_sub(STDERR_KEPT);
        self.bytes.drain(..extra);
    }

    pub fn text(&self) -> String {
        let (a, b) = self.bytes.as_slices();
        String::from_utf8_lossy(&[a, b].concat()).into_owned()
    }

    /// The last non-empty line, with the home folder shown as `~` (section 7.8).
    pub fn last_line(&self) -> String {
        let text = self.text();
        let line = text
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim();
        let line: String = line.chars().take(500).collect();
        match env::var("HOME").or_else(|_| env::var("USERPROFILE")) {
            Ok(home) if !home.is_empty() && home != "/" => line.replace(&home, "~"),
            _ => line,
        }
    }
}

/// A started agent process.
pub struct Spawned {
    pub child: Child,
    pub stdin: ChildStdin,
    pub stdout: ChildStdout,
    pub stderr: Arc<Mutex<Ring>>,
    pub pid: u32,
}

/// Starts `program` with `args` in `cwd`, in a process group of its own, with the person's
/// environment plus `envs`. stderr is read into a ring on its own thread.
pub fn spawn(
    program: &Path,
    args: &[String],
    cwd: &Path,
    envs: &[(&str, String)],
) -> io::Result<Spawned> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in envs {
        command.env(key, value);
    }
    let (mut child, group) = launch(&mut command, true)?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("no stdin"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("no stdout"))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| io::Error::other("no stderr"))?;
    let ring = Arc::new(Mutex::new(Ring::default()));
    let kept = Arc::clone(&ring);
    thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        while let Ok(n) = stderr.read(&mut buffer) {
            if n == 0 {
                break;
            }
            kept.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(&buffer[..n]);
        }
        kept.lock().unwrap_or_else(PoisonError::into_inner).ended = true;
    });
    let pid = child.id();
    #[cfg(windows)]
    job::keep(pid, group);
    #[cfg(not(windows))]
    let () = group;
    Ok(Spawned {
        child,
        stdin,
        stdout,
        stderr: ring,
        pid,
    })
}

/// What holds an agent's descendants: the job object on Windows, nothing on Unix, where the
/// process group is the pid.
#[cfg(windows)]
type Group = std::os::windows::io::OwnedHandle;
#[cfg(not(windows))]
type Group = ();

/// Starts `command`. With `own_group` the process leads a group of its own on Unix; on Windows it
/// is always in a job object (a `.cmd` shim runs the agent as a child of `cmd.exe`), and what
/// closes the job's handle ends everything in it.
fn launch(command: &mut Command, own_group: bool) -> io::Result<(Child, Group)> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        if own_group {
            command.process_group(0);
        }
        Ok((command.spawn()?, ()))
    }
    #[cfg(windows)]
    {
        let _ = own_group;
        job::start(command)
    }
}

/// Sends SIGTERM (or SIGKILL with `kill`) to the process group `pid` leads.
#[cfg(unix)]
pub fn signal_group(pid: u32, kill: bool) {
    let Ok(group) = libc::pid_t::try_from(pid) else {
        return;
    };
    if group <= 1 {
        return;
    }
    let signal = if kill { libc::SIGKILL } else { libc::SIGTERM };
    // SAFETY: kill only sends a signal; the negative ID names the group this host created with
    // process_group(0) for this agent, never another process.
    unsafe {
        libc::kill(-group, signal);
    }
}

/// Windows has no SIGTERM for a tree: both ends the job object `pid` started (section 7.2,
/// `TerminateJobObject`).
#[cfg(windows)]
pub fn signal_group(pid: u32, _kill: bool) {
    job::terminate(pid);
}

#[cfg(not(any(unix, windows)))]
pub fn signal_group(_pid: u32, _kill: bool) {}

/// Whether any process of the group `pid` leads is still alive.
#[cfg(unix)]
pub fn group_alive(pid: u32) -> bool {
    let Ok(group) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if group <= 1 {
        return false;
    }
    // SAFETY: signal 0 only checks that the group exists; nothing is sent.
    unsafe { libc::kill(-group, 0) == 0 }
}

/// Whether the job object `pid` started still holds a process.
#[cfg(windows)]
pub fn group_alive(pid: u32) -> bool {
    job::alive(pid)
}

#[cfg(not(any(unix, windows)))]
pub fn group_alive(_pid: u32) -> bool {
    false
}

/// The job object of an agent on Windows: created with the process still suspended, so that not
/// even a fast `cmd.exe` can start a child outside it, and closed (which ends everything in it)
/// when the handle drops.
#[cfg(windows)]
mod job {
    use super::Group;
    use std::{
        io,
        os::windows::{
            io::{AsRawHandle, FromRawHandle},
            process::CommandExt,
        },
        process::{Child, Command},
        sync::{Mutex, PoisonError},
    };
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
                QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
            },
            Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
        },
    };

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    /// The jobs of the agents this host started, by the pid of the process each started.
    static JOBS: Mutex<Vec<(u32, Group)>> = Mutex::new(Vec::new());

    /// The number of processes in the job.
    pub fn count(pid: u32) -> u32 {
        let jobs = JOBS.lock().unwrap_or_else(PoisonError::into_inner);
        jobs.iter()
            .find(|(old, _)| *old == pid)
            .and_then(|(_, job)| active(job))
            .unwrap_or(0)
    }

    fn active(job: &Group) -> Option<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: the job handle is open and `info` is the size the call is told.
        let ok = unsafe {
            QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&raw mut info).cast(),
                size_of_val(&info) as u32,
                std::ptr::null_mut(),
            )
        };
        (ok != 0).then_some(info.ActiveProcesses)
    }

    /// Starts `command` in a job of its own; the process runs only once it is in the job.
    pub fn start(command: &mut Command) -> io::Result<(Child, Group)> {
        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let mut child = command.spawn()?;
        match contain(&child) {
            Ok(job) => Ok((child, job)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(error)
            }
        }
    }

    fn contain(child: &Child) -> io::Result<Group> {
        let process = child.as_raw_handle();
        // SAFETY: the job handle is new and owned here; the limits and the child's handle outlive
        // the calls.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Group::from_raw_handle(job);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(job.as_raw_handle(), process) == 0
                || NtResumeProcess(process) < 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    /// Remembers the job of the process `pid`, and drops the jobs that hold nothing any more.
    pub fn keep(pid: u32, job: Group) {
        let mut jobs = JOBS.lock().unwrap_or_else(PoisonError::into_inner);
        jobs.retain(|(old, held)| *old != pid && active(held) != Some(0));
        jobs.push((pid, job));
    }

    pub fn terminate(pid: u32) {
        let jobs = JOBS.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(at) = jobs.iter().position(|(old, _)| *old == pid) {
            // SAFETY: the handle is the open job of this agent.
            unsafe { TerminateJobObject(jobs[at].1.as_raw_handle(), 1) };
        }
    }

    pub fn alive(pid: u32) -> bool {
        count(pid) > 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// An agent file `name` in `dir` that `safe` accepts.
    fn put(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    fn same(found: Option<PathBuf>, expected: &Path) {
        let expected = plain(expected.canonicalize().unwrap());
        assert_eq!(found, Some(expected));
    }

    fn folder(base: &Path, name: &str) -> PathBuf {
        let dir = base.join(name);
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn the_first_safe_folder_of_path_wins_and_an_exe_beats_a_cmd_in_one_folder() {
        let base = tempfile::tempdir().unwrap();
        let cwd = folder(base.path(), "work");
        let (one, two, three) = (
            folder(base.path(), "one"),
            folder(base.path(), "two"),
            folder(base.path(), "three"),
        );
        let ends = if cfg!(windows) {
            ["claude.cmd", "claude.exe"]
        } else {
            ["claude", "claude"]
        };
        let first = put(&one, ends[0]);
        put(&two, ends[1]);
        let both = put(&three, ends[1]);
        if cfg!(windows) {
            put(&three, ends[0]);
        }
        let dirs = |list: &[&PathBuf]| list.iter().map(|d| (*d).clone()).collect::<Vec<_>>();
        same(
            find("claude", dirs(&[&one, &two]).into_iter(), &cwd),
            &first,
        );
        same(
            find("claude", dirs(&[&three, &one]).into_iter(), &cwd),
            &both,
        );
        assert_eq!(find("codex", dirs(&[&one, &two]).into_iter(), &cwd), None);
    }

    #[test]
    fn a_folder_inside_the_working_folder_is_never_searched() {
        let base = tempfile::tempdir().unwrap();
        let cwd = folder(base.path(), "work");
        let inside = folder(&cwd, "bin");
        let outside = folder(base.path(), "bin");
        let file = if cfg!(windows) { "codex.cmd" } else { "codex" };
        put(&inside, file);
        assert_eq!(find("codex", [inside.clone()].into_iter(), &cwd), None);
        let there = put(&outside, file);
        same(find("codex", [inside, outside].into_iter(), &cwd), &there);
    }

    #[test]
    fn a_relative_folder_of_path_is_never_searched() {
        let base = tempfile::tempdir().unwrap();
        let cwd = folder(base.path(), "work");
        assert_eq!(find("codex", [PathBuf::from(".")].into_iter(), &cwd), None);
    }

    #[test]
    #[cfg(unix)]
    fn an_answer_that_names_no_login_says_nothing_of_one() {
        let base = tempfile::tempdir().unwrap();
        // macOS keeps `false` in /usr/bin alone.
        let no = ["/bin/false", "/usr/bin/false"].map(Path::new);
        let no = no.into_iter().find(|program| program.exists()).unwrap();
        for program in [Path::new("/bin/echo"), no] {
            let found = login(program, false, base.path(), &|| false);
            assert_eq!(found, Login::Unknown, "{}", program.display());
        }
        let codex = login(no, true, base.path(), &|| false);
        assert_eq!(codex, Login::Out, "Codex says it with its exit code");
    }

    #[test]
    fn the_test_folder_lookup_takes_a_cmd_where_there_is_no_exe() {
        let base = tempfile::tempdir().unwrap();
        let file = if cfg!(windows) {
            "claude.cmd"
        } else {
            "claude"
        };
        let path = put(base.path(), file);
        assert_eq!(in_dir(base.path(), "claude"), Some(path));
        assert_eq!(in_dir(base.path(), "codex"), None);
    }

    #[cfg(windows)]
    mod windows {
        use super::*;

        fn batch(dir: &Path, name: &str, body: &str) -> PathBuf {
            let path = dir.join(name);
            fs::write(&path, format!("@echo off\r\n{body}\r\n")).unwrap();
            path
        }

        fn wait_exit(spawned: &mut Spawned) -> Option<i32> {
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(20) {
                if let Some(status) = spawned.child.try_wait().unwrap() {
                    return status.code();
                }
                thread::sleep(Duration::from_millis(20));
            }
            None
        }

        #[test]
        fn a_cmd_is_started_and_its_exit_status_is_the_agents() {
            let base = tempfile::tempdir().unwrap();
            let cmd = batch(base.path(), "claude.cmd", "exit /b 3");
            let mut spawned = spawn(&cmd, &[], base.path(), &[]).unwrap();
            assert_eq!(wait_exit(&mut spawned), Some(3));
        }

        #[test]
        fn an_argument_with_a_line_break_is_refused_and_nothing_starts() {
            let base = tempfile::tempdir().unwrap();
            let cmd = batch(base.path(), "claude.cmd", "exit /b 0");
            for text in ["a\nb", "a\r\nb"] {
                let started = spawn(&cmd, &[text.to_owned()], base.path(), &[]);
                assert!(started.is_err(), "{text:?}");
            }
        }

        #[test]
        fn the_end_of_the_group_ends_what_a_cmd_started() {
            let base = tempfile::tempdir().unwrap();
            // cmd.exe runs ping as its child, as a shim runs the agent.
            let cmd = batch(base.path(), "claude.cmd", "ping -n 60 127.0.0.1 >nul");
            let mut spawned = spawn(&cmd, &[], base.path(), &[]).unwrap();
            let pid = spawned.pid;
            let started = Instant::now();
            while job::count(pid) < 2 {
                assert!(
                    started.elapsed() < Duration::from_secs(20),
                    "no child of the shim"
                );
                thread::sleep(Duration::from_millis(20));
            }
            assert!(group_alive(pid));
            signal_group(pid, true);
            assert!(
                wait_exit(&mut spawned).is_some(),
                "the shim is still running"
            );
            let started = Instant::now();
            while group_alive(pid) {
                assert!(
                    started.elapsed() < Duration::from_secs(20),
                    "the group is alive"
                );
                thread::sleep(Duration::from_millis(20));
            }
        }

        #[test]
        fn a_login_check_through_a_cmd_runs_and_a_stuck_one_is_ended_with_its_children() {
            let base = tempfile::tempdir().unwrap();
            let ok = batch(base.path(), "ok.cmd", "echo {\"loggedIn\":true}");
            let login = |cmd: &Path, codex: bool| login(cmd, codex, base.path(), &|| false);
            assert_eq!(login(&ok, false), Login::In);
            let no = batch(base.path(), "no.cmd", "echo {\"loggedIn\":false}");
            assert_eq!(login(&no, false), Login::Out);
            let odd = batch(base.path(), "odd.cmd", "echo error: unknown option");
            assert_eq!(login(&odd, false), Login::Unknown);
            let codex = batch(base.path(), "codex.cmd", "exit /b %errorlevel%");
            assert_eq!(login(&codex, true), Login::In);
            let slow = batch(base.path(), "slow.cmd", "ping -n 60 127.0.0.1 >nul");
            let started = Instant::now();
            let limit = Duration::from_millis(500);
            let answer = run_limited(&slow, &[], base.path(), limit, &|| false);
            assert!(answer.is_none());
            assert!(started.elapsed() < Duration::from_secs(10));
            // It gives way at once to a stop that waits, long before its limit.
            let (started, limit) = (Instant::now(), Duration::from_secs(50));
            let answer = run_limited(&slow, &[], base.path(), limit, &|| {
                started.elapsed() > Duration::from_millis(200)
            });
            assert!(answer.is_none());
            assert!(started.elapsed() < Duration::from_secs(10));
        }
    }
}
