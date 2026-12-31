//! Ends the stand-ins a test left running. Their log names them by number (`pid`, `at`), and the
//! system gives the number of an ended process to a new one, so a number alone is no reason to end
//! anything: it may be a `git` of the test beside this one, or a program of the person. A number is
//! that of a stand-in only when the process that has it now was made before the stand-in wrote its
//! line; one whose time cannot be read is left alone.
use serde_json::Value;
use std::{
    collections::BTreeMap,
    thread,
    time::{Duration, Instant},
};

/// Ends every stand-in of `lines`, the lines of a log, that still runs, and waits until it is gone.
pub fn end(lines: &[Value]) {
    // Of two stand-ins with one number the first has ended, so the last line counts.
    let mut last: BTreeMap<u32, i64> = BTreeMap::new();
    for line in lines {
        if let (Some(pid), Some(at)) = (line["pid"].as_u64(), line["at"].as_i64()) {
            last.insert(u32::try_from(pid).unwrap(), at);
        }
    }
    let own: Vec<process::Own> = last
        .into_iter()
        .filter_map(|(pid, at)| process::Own::of(pid, at))
        .collect();
    for process in &own {
        process.kill();
    }
    let end = Instant::now() + Duration::from_secs(10);
    while own.iter().any(process::Own::runs) && Instant::now() < end {
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(windows)]
mod process {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_TIMEOUT},
        System::Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
        },
    };

    /// From 1601, where Windows begins to count, to 1970, in milliseconds.
    const TO_1970: i64 = 11_644_473_600_000;

    /// A stand-in, held by a handle: its number stays its own while that is open.
    pub struct Own(HANDLE);

    impl Own {
        /// The process with the number `pid` when it was there already at `at`, when the stand-in
        /// with that number wrote its line: then it is that one.
        pub fn of(pid: u32, at: i64) -> Option<Own> {
            let rights =
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE;
            // SAFETY: a handle that was opened is closed when `Own` goes.
            let handle = unsafe { OpenProcess(rights, 0, pid) };
            if handle.is_null() {
                return None;
            }
            let own = Own(handle);
            let mut times = [FILETIME::default(); 4];
            let [made, exit, kernel, user] = &mut times;
            // SAFETY: the handle is open and the four times are locals.
            let known = unsafe { GetProcessTimes(handle, made, exit, kernel, user) } != 0;
            let ticks =
                i64::from(times[0].dwHighDateTime) << 32 | i64::from(times[0].dwLowDateTime);
            (known && ticks / 10_000 - TO_1970 <= at).then_some(own)
        }

        pub fn kill(&self) {
            // SAFETY: the handle is open.
            unsafe { TerminateProcess(self.0, 1) };
        }

        pub fn runs(&self) -> bool {
            // SAFETY: the handle is open.
            unsafe { WaitForSingleObject(self.0, 0) == WAIT_TIMEOUT }
        }
    }

    impl Drop for Own {
        fn drop(&mut self) {
            // SAFETY: the handle is open and closed once here.
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// When the process of `stat` (`/proc/<pid>/stat`) was made, in milliseconds since 1970, and whether
/// it still runs. `uptime` is `/proc/uptime` as it was at `now`, and `ticks` make a second.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
pub fn made(stat: &str, uptime: &str, now: i64, ticks: i64) -> Option<(i64, bool)> {
    // The name before the last bracket may hold spaces and brackets of its own.
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    let after_boot = fields.get(19)?.parse::<i64>().ok()? * 1000 / ticks;
    let (seconds, rest) = uptime.split_whitespace().next()?.split_once('.')?;
    let up = seconds.parse::<i64>().ok()? * 1000 + format!("{rest:0<3.3}").parse::<i64>().ok()?;
    Some((now - up + after_boot, *fields.first()? != "Z"))
}

/// What macOS says of the process `pid`, where there is no `/proc`: when it was made, in milliseconds
/// since 1970, its group, and whether it still runs. One that ended is known there until the one
/// that started it has asked how it ended.
#[cfg(target_os = "macos")]
pub fn told(pid: u32) -> Option<(i64, u32, bool)> {
    // SAFETY: `proc_bsdinfo` is plain data, and proc_pidinfo writes at most its size.
    unsafe {
        let mut bsd: libc::proc_bsdinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let got = libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut bsd as *mut libc::proc_bsdinfo).cast(),
            size,
        );
        if got != size {
            return None;
        }
        let made = (bsd.pbi_start_tvsec as i64) * 1000 + (bsd.pbi_start_tvusec as i64) / 1000;
        Some((made, bsd.pbi_pgid, bsd.pbi_status != libc::SZOMB))
    }
}

/// Whether a process of the group `group` still runs, on macOS.
#[cfg(target_os = "macos")]
pub fn group_runs(group: u32) -> bool {
    let mut pids: Vec<libc::pid_t> = vec![0; 4096];
    let size = (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
    // SAFETY: the list has room for `size` bytes, and no more are written to it.
    unsafe { libc::proc_listpgrppids(group as libc::pid_t, pids.as_mut_ptr().cast(), size) };
    // No process has the number 0, which is what the rest of the list holds. Each one is asked about
    // once more: it may have ended since, and its number may be that of another process by now.
    pids.into_iter()
        .filter_map(|pid| u32::try_from(pid).ok().filter(|pid| *pid > 0))
        .any(|pid| told(pid).is_some_and(|(_, of, runs)| runs && of == group))
}

#[cfg(unix)]
mod process {
    use std::process::Command;

    /// Both clocks of `/proc` count in hundredths of a second.
    const ROUNDED: i64 = 20;

    /// A stand-in: its number and when it was made.
    pub struct Own(u32, i64);

    impl Own {
        /// The process with the number `pid` when it was there already at `at`, when the stand-in
        /// with that number wrote its line: then it is that one.
        pub fn of(pid: u32, at: i64) -> Option<Own> {
            let (made, runs) = look(pid)?;
            (runs && made <= at + ROUNDED).then_some(Own(pid, at))
        }

        pub fn kill(&self) {
            let pid = self.0.to_string();
            let _ = Command::new("kill").arg("-9").arg(pid).status();
        }

        pub fn runs(&self) -> bool {
            Own::of(self.0, self.1).is_some()
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn look(pid: u32) -> Option<(i64, bool)> {
        use std::{
            fs,
            time::{SystemTime, UNIX_EPOCH},
        };
        let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let uptime = fs::read_to_string("/proc/uptime").ok()?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
        // SAFETY: it only reads a constant of the system.
        let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        super::made(&stat, &uptime, i64::try_from(now.as_millis()).ok()?, ticks)
    }

    #[cfg(target_os = "macos")]
    fn look(pid: u32) -> Option<(i64, bool)> {
        let (made, _, runs) = super::told(pid)?;
        Some((made, runs))
    }
}
