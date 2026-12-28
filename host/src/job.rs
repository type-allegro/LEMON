//! The job of the host itself (docs/desktop.md section 16.2). On Windows a program that must end with
//! the host starts suspended and runs once it is in a job of its own. A host that is killed between the
//! two would leave it standing still for ever, and nothing would show whose it was. So the host is in a
//! job too, which ends with it, and what it starts is in that one from its first moment.
//!
//! What finishes without the host starts outside of it (`background`): a git, which would leave its lock
//! files. A check starts in it like everything else; what it leaves running may go on (`let_go`).
#[cfg(windows)]
use std::{
    ffi::c_void,
    ptr::null_mut,
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicPtr, Ordering},
    },
};

/// The handle of the host's job, null without one.
#[cfg(windows)]
static JOB: AtomicPtr<c_void> = AtomicPtr::new(null_mut());

/// Puts this process into its job, once, before it starts anything. Without one it works as well.
#[cfg(not(windows))]
pub fn enter() {}

/// Puts this process into its job, once, before it starts anything. Without one it works as well.
#[cfg(windows)]
pub fn enter() {
    if let Some(job) = entered() {
        JOB.store(job, Ordering::Relaxed);
    }
}

/// A new job that this process is in, and that ends with it.
#[cfg(windows)]
fn entered() -> Option<*mut c_void> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            Threading::GetCurrentProcess,
        },
    };
    // SAFETY: the job handle is new and not inherited. Once this process is in the job nobody closes the
    // handle: Windows does, when the process ends.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        if limit(job, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
            && AssignProcessToJobObject(job, GetCurrentProcess()) != 0
        {
            return Some(job);
        }
        CloseHandle(job);
    }
    None
}

/// Sets the limit of a job. A program that asks to start another one outside of it may, as without a job.
///
/// # Safety
/// `job` is the open handle of a job.
#[cfg(windows)]
pub(crate) unsafe fn limit(
    job: *mut c_void,
    limit: windows_sys::Win32::System::JobObjects::JOB_OBJECT_LIMIT,
) -> bool {
    use windows_sys::Win32::System::JobObjects::{
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = limit | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    // SAFETY: the handle is open, and `limits` is the size the call is told.
    unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ) != 0
    }
}

/// The host goes into so many jobs at most. Windows nests about a hundred (101 on Windows 10 22H2), and what
/// an agent runs makes some of its own.
#[cfg(windows)]
const DEEPEST: u32 = 32;

/// What a check left running goes on without the host: the job that both are in ends nothing any more.
/// The host goes into a new one inside of it first, so what it begins from now on ends with it as before.
/// What began earlier and must end with the host is in a job of its own by then.
#[cfg(windows)]
pub(crate) fn let_go() {
    static DEPTH: Mutex<u32> = Mutex::new(1);
    let mut depth = DEPTH.lock().unwrap_or_else(PoisonError::into_inner);
    let job = JOB.load(Ordering::Relaxed);
    if job.is_null() {
        return;
    }
    if *depth < DEEPEST
        && let Some(next) = entered()
    {
        JOB.store(next, Ordering::Relaxed);
        *depth += 1;
    }
    // SAFETY: nobody closes the handle while this process runs.
    unsafe { limit(job, 0) };
}

/// The flag of a program that starts outside of the host's job. A process without one may be in the
/// job of a stranger that refuses the flag.
#[cfg(windows)]
pub(crate) fn outside() -> u32 {
    use windows_sys::Win32::System::Threading::CREATE_BREAKAWAY_FROM_JOB;
    if JOB.load(Ordering::Relaxed).is_null() {
        0
    } else {
        CREATE_BREAKAWAY_FROM_JOB
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::background;
    use std::{
        env,
        io::{BufRead, BufReader},
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        process::{Child, Command, Stdio},
    };
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{
            CREATE_NO_WINDOW, CREATE_SUSPENDED, OpenProcess, PROCESS_SYNCHRONIZE,
            PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
        },
    };

    const HOST: &str = "LEMON_TEST_JOB_HOST";
    const ALONE: &str = "without a job";
    const IN_ITS_JOB: &str = "in its job";

    fn quiet(command: &mut Command) -> &mut Command {
        // It would end by itself after a minute.
        command
            .args(["-n", "60", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
    }

    /// The host of the test below, in a process of its own. Nothing in the test of its name.
    #[test]
    fn a_host_that_is_killed() {
        let Ok(how) = env::var(HOST) else {
            return;
        };
        if how == IN_ITS_JOB {
            enter();
        }
        let ping = || Command::new("ping");
        let ours = || JOB.load(Ordering::Relaxed);
        let first = ours();
        let exits = &mut Command::new("cmd");
        let (mut done, tree) = background::start(exits.args(["/c", "exit"])).unwrap();
        done.wait().unwrap();
        tree.let_go();
        assert_eq!(ours(), first, "it left nothing running");
        let mut all = Vec::new();
        for _ in 0..2 {
            let (left, tree) = background::start(quiet(&mut ping())).unwrap();
            tree.let_go();
            all.push(left);
        }
        assert_eq!(ours() != first, how == IN_ITS_JOB);
        // As every program starts that is to end with the host, before it is in its own job.
        let flags = CREATE_NO_WINDOW | CREATE_SUSPENDED;
        all.push(quiet(&mut ping()).creation_flags(flags).spawn().unwrap());
        all.push(background::begin(quiet(&mut ping())).unwrap());
        all.push(quiet(&mut background::command("ping")).spawn().unwrap());
        let ids: Vec<String> = all.iter().map(|child| child.id().to_string()).collect();
        println!("\nSTARTED {}", ids.join(" "));
        // Killed long before that.
        let _ = all.last_mut().unwrap().wait();
        for mut child in all {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    struct Seen(OwnedHandle);

    impl Seen {
        fn of(pid: u32) -> Seen {
            // SAFETY: the handle is new and owned here.
            unsafe {
                let process = OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, 0, pid);
                assert!(!process.is_null(), "{pid} runs");
                Seen(OwnedHandle::from_raw_handle(process))
            }
        }

        fn wait(&self, ms: u32) -> u32 {
            // SAFETY: the handle is open.
            unsafe { WaitForSingleObject(self.0.as_raw_handle(), ms) }
        }
    }

    impl Drop for Seen {
        fn drop(&mut self) {
            // SAFETY: the handle is open, and the process is one this test started.
            unsafe { TerminateProcess(self.0.as_raw_handle(), 1) };
        }
    }

    /// What two checks of a host had left running, a program and a check that it had just begun, and a git
    /// of it, once that host was killed.
    fn killed(how: &str) -> [Seen; 5] {
        let mut host: Child = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "job::tests::a_host_that_is_killed",
                "--nocapture",
            ])
            .env(HOST, how)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(host.stdout.take().unwrap()).lines();
        let started = lines
            .find_map(|line| line.unwrap().strip_prefix("STARTED ").map(str::to_owned))
            .unwrap();
        let seen = started
            .split(' ')
            .map(|pid| Seen::of(pid.trim().parse().unwrap()))
            .collect::<Vec<_>>()
            .try_into()
            .ok()
            .unwrap();
        host.kill().unwrap();
        host.wait().unwrap();
        seen
    }

    #[test]
    fn a_program_that_a_killed_host_had_begun_ends_with_it_and_what_may_go_on_goes_on() {
        let [_, _, begun, ..] = killed(ALONE);
        assert_eq!(begun.wait(1000), WAIT_TIMEOUT, "what this is for");
        let [left, left_later, begun, check, git] = killed(IN_ITS_JOB);
        assert_eq!(begun.wait(10_000), WAIT_OBJECT_0, "it stands still");
        assert_eq!(check.wait(10_000), WAIT_OBJECT_0, "a check stands still");
        for (one, why) in [
            (git, "a git finishes what it writes"),
            (left, "what a check left goes on"),
            (left_later, "what a later check left goes on"),
        ] {
            assert_eq!(one.wait(300), WAIT_TIMEOUT, "{why}");
        }
    }
}
