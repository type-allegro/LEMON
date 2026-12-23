//! The processes above `lemon-host mcp`: the agent that started it (docs/extension.md section
//! 10.5, rule 3). A process is identified by its ID and its start time in milliseconds since the
//! Unix epoch, which together stay unique after the ID is reused (section 4.1).
use super::link::Proc;

/// How many ancestors are collected.
pub const MAX_ANCESTORS: usize = 8;

/// The shells a process may run under between the agent and the server (section 10.5): when the
/// parent is one of them, the agent is its parent.
pub const SHELLS: [&str; 7] = [
    "sh",
    "bash",
    "zsh",
    "fish",
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
];

/// `pid` of this process.
pub fn own() -> u32 {
    std::process::id()
}

/// `(parent pid, start time in ms, file name)` of a process, or `None` when it cannot be read.
pub fn info(pid: u32) -> Option<(u32, i64, String)> {
    sys::info(pid)
}

/// The ancestors of `pid`, nearest first, at most `MAX_ANCESTORS`.
pub fn ancestors(pid: u32) -> Vec<Proc> {
    let mut out = Vec::new();
    let mut next = info(pid).map(|(parent, ..)| parent);
    while let Some(parent) = next {
        if parent == 0 || out.len() >= MAX_ANCESTORS {
            break;
        }
        let Some((grand, start, _)) = info(parent) else {
            break;
        };
        out.push(Proc {
            pid: i64::from(parent),
            start,
        });
        next = Some(grand);
    }
    out
}

/// What the host links by: the agent process first, then its own ancestors. The agent is the
/// parent of `pid`, or its grandparent when the parent is a shell.
pub fn agent_chain(pid: u32) -> Vec<Proc> {
    let chain = ancestors(pid);
    let Some(parent) = chain.first() else {
        return chain;
    };
    let shell = info(u32::try_from(parent.pid).unwrap_or(0))
        .is_some_and(|(_, _, name)| SHELLS.contains(&name.to_lowercase().as_str()));
    if shell && chain.len() > 1 {
        chain[1..].to_vec()
    } else {
        chain
    }
}

#[cfg(target_os = "linux")]
mod sys {
    use std::fs;

    fn boot_time_ms() -> Option<i64> {
        let stat = fs::read_to_string("/proc/stat").ok()?;
        let line = stat.lines().find(|l| l.starts_with("btime "))?;
        Some(line.split_whitespace().nth(1)?.parse::<i64>().ok()? * 1000)
    }

    pub fn info(pid: u32) -> Option<(u32, i64, String)> {
        let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // The name sits in parentheses and may hold spaces: fields count from the last `)`.
        let rest = stat.get(stat.rfind(')')? + 2..)?;
        let fields: Vec<&str> = rest.split_whitespace().collect();
        let parent = fields.get(1)?.parse::<u32>().ok()?;
        let ticks = fields.get(19)?.parse::<i64>().ok()?;
        // SAFETY: sysconf has no preconditions. c_long is i64 on 64-bit Linux and i32 on
        // 32-bit targets, so the conversion stays.
        #[allow(clippy::useless_conversion)]
        let hz = i64::from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).max(1);
        let start = boot_time_ms()? + ticks * 1000 / hz;
        let name = fs::read_to_string(format!("/proc/{pid}/comm"))
            .map(|s| s.trim().to_owned())
            .unwrap_or_default();
        Some((parent, start, name))
    }
}

#[cfg(target_os = "macos")]
mod sys {
    pub fn info(pid: u32) -> Option<(u32, i64, String)> {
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
            let start = (bsd.pbi_start_tvsec as i64) * 1000 + (bsd.pbi_start_tvusec as i64) / 1000;
            let name = std::ffi::CStr::from_ptr(bsd.pbi_comm.as_ptr())
                .to_string_lossy()
                .into_owned();
            Some((bsd.pbi_ppid, start, name))
        }
    }
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        System::Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
    };

    #[repr(C)]
    struct Basic {
        exit_status: i32,
        peb: *mut c_void,
        affinity: usize,
        priority: i32,
        unique_pid: usize,
        parent_pid: usize,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQueryInformationProcess(
            process: HANDLE,
            class: u32,
            info: *mut c_void,
            length: u32,
            returned: *mut u32,
        ) -> i32;
    }

    pub fn info(pid: u32) -> Option<(u32, i64, String)> {
        // SAFETY: the handle is closed before the function returns, and every buffer outlives
        // the call that fills it.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut basic = std::mem::zeroed::<Basic>();
            let status = NtQueryInformationProcess(
                handle,
                0,
                (&mut basic as *mut Basic).cast(),
                std::mem::size_of::<Basic>() as u32,
                std::ptr::null_mut(),
            );
            let (mut created, mut a, mut b, mut c) = (
                std::mem::zeroed::<FILETIME>(),
                std::mem::zeroed::<FILETIME>(),
                std::mem::zeroed::<FILETIME>(),
                std::mem::zeroed::<FILETIME>(),
            );
            let timed = GetProcessTimes(handle, &mut created, &mut a, &mut b, &mut c);
            let mut buffer = [0u16; 520];
            let mut length = buffer.len() as u32;
            let named = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut length);
            CloseHandle(handle);
            if status != 0 || timed == 0 {
                return None;
            }
            let ticks =
                (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            // 100 ns units since 1601-01-01 to milliseconds since 1970-01-01.
            let start = (ticks / 10_000) as i64 - 11_644_473_600_000;
            let name = if named != 0 {
                let path = String::from_utf16_lossy(&buffer[..length as usize]);
                path.rsplit(['\\', '/']).next().unwrap_or("").to_owned()
            } else {
                String::new()
            };
            Some((basic.parent_pid as u32, start, name))
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
mod sys {
    pub fn info(_pid: u32) -> Option<(u32, i64, String)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_has_a_start_time_and_a_parent() {
        let (parent, start, _) = info(own()).expect("this process can be read");
        assert!(parent > 0);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        assert!(start > 1_500_000_000_000 && start <= now + 2000, "{start}");
        assert!(!ancestors(own()).is_empty());
    }

    #[test]
    fn a_pid_with_another_start_time_is_not_the_same_process() {
        let parent = ancestors(own())[0];
        let other = Proc {
            pid: parent.pid,
            start: parent.start + 1,
        };
        assert_ne!(parent, other);
    }
}
