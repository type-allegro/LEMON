//! The processes above `lemonade-host mcp`: the agent that started it (docs/extension.md section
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

/// When `pid` began. Windows takes as long for a name as for all the rest, and nobody asks for it here.
pub fn began(pid: u32) -> Option<i64> {
    #[cfg(windows)]
    let seen = sys::read(pid, false);
    #[cfg(not(windows))]
    let seen = info(pid);
    seen.map(|(_, start, _)| start)
}

/// The parent of `pid` and when `pid` began. Many processes are asked, so not for their names.
#[cfg(windows)]
pub fn parent(pid: u32) -> Option<(u32, i64)> {
    sys::read(pid, false).map(|(parent, start, _)| (parent, start))
}

/// Two start times this close are the same process: Linux derives a start time from the boot time,
/// which moves with the clock.
pub const SAME_START_MS: i64 = 5_000;

/// Whether the process still runs. One that ended stays visible while a handle or its parent holds
/// it, so its exit is asked, not only its presence.
pub fn alive(process: Proc) -> bool {
    u32::try_from(process.pid).is_ok_and(|pid| {
        began(pid).is_some_and(|start| (start - process.start).abs() <= SAME_START_MS)
            && !exited(pid)
    })
}

#[cfg(windows)]
fn exited(pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, STILL_ACTIVE},
        System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    // SAFETY: the handle is checked before it is used and closed once; `code` outlives the call.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return true;
        }
        let mut code = 0u32;
        let read = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        read != 0 && code != STILL_ACTIVE as u32
    }
}

#[cfg(target_os = "linux")]
fn exited(pid: u32) -> bool {
    // It ended after `info` when the file is gone.
    let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
        return true;
    };
    // The state follows the name, which sits in parentheses and may hold any character.
    stat.rfind(')')
        .and_then(|at| stat[at + 1..].split_whitespace().next())
        .is_some_and(|state| matches!(state, "Z" | "X"))
}

/// macOS gives no information on a process that ended (`info`).
#[cfg(not(any(windows, target_os = "linux")))]
fn exited(_pid: u32) -> bool {
    false
}

/// The words of the command line `pid` was started with, or `None` when it cannot be read.
#[cfg(windows)]
pub fn arguments(pid: u32) -> Option<Vec<String>> {
    sys::arguments(pid)
}

/// The IDs of every process that runs.
#[cfg(windows)]
pub fn all() -> Vec<u32> {
    sys::all()
}

/// The ancestors of `pid`, nearest first, at most `MAX_ANCESTORS`.
pub fn ancestors(pid: u32) -> Vec<Proc> {
    // Windows takes as long for the names as for all the rest, and nobody asks for them here.
    #[cfg(windows)]
    return ancestors_by(pid, |pid| sys::read(pid, false));
    #[cfg(not(windows))]
    ancestors_by(pid, info)
}

fn ancestors_by(pid: u32, info: impl Fn(u32) -> Option<(u32, i64, String)>) -> Vec<Proc> {
    let mut out = Vec::new();
    let mut next = info(pid);
    while let Some((parent, child, _)) = next {
        if parent == 0 || out.len() >= MAX_ANCESTORS {
            break;
        }
        next = info(parent);
        let Some((_, start, _)) = next else {
            break;
        };
        // Windows leaves a process the ID of a parent that ended, and gives it to another one later.
        if cfg!(windows) && start > child {
            break;
        }
        out.push(Proc {
            pid: i64::from(parent),
            start,
        });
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

/// The words of a command line as the runtime of a program of Windows gives them to it. The system
/// has `CommandLineToArgvW` for it, but that lies in shell32, which brings the whole window system
/// along: every start of a hook would wait 4 ms for it.
#[cfg(windows)]
fn words(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut letters = line.chars().peekable();
    // The program has quotes around its path or none, and no backslash means anything in it.
    let quoted = letters.next_if_eq(&'"').is_some();
    let mut program = String::new();
    while let Some(letter) = letters.next_if(|c| quoted || !matches!(c, ' ' | '\t')) {
        if quoted && letter == '"' {
            break;
        }
        program.push(letter);
    }
    words.push(program);
    loop {
        while letters.next_if(|c| matches!(c, ' ' | '\t')).is_some() {}
        if letters.peek().is_none() {
            return words;
        }
        let mut word = String::new();
        let mut quoted = false;
        while let Some(letter) = letters.next_if(|c| quoted || !matches!(c, ' ' | '\t')) {
            match letter {
                '\\' => {
                    let mut count = 1;
                    while letters.next_if_eq(&'\\').is_some() {
                        count += 1;
                    }
                    // Only in front of a quote two of them are one, and an odd one takes its meaning.
                    let before_quote = letters.peek() == Some(&'"');
                    let kept = if before_quote { count / 2 } else { count };
                    word.extend(std::iter::repeat_n('\\', kept));
                    if before_quote && count % 2 == 1 {
                        letters.next();
                        word.push('"');
                    }
                }
                '"' if quoted && letters.next_if_eq(&'"').is_some() => word.push('"'),
                '"' => quoted = !quoted,
                letter => word.push(letter),
            }
        }
        words.push(word);
    }
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, UNICODE_STRING},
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

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn K32EnumProcesses(ids: *mut u32, bytes: u32, written: *mut u32) -> i32;
    }

    pub fn all() -> Vec<u32> {
        let mut ids = vec![0u32; 1024];
        loop {
            let room = u32::try_from(ids.len() * 4).unwrap_or(u32::MAX);
            let mut written = 0;
            // SAFETY: the buffer has the size that is passed.
            if unsafe { K32EnumProcesses(ids.as_mut_ptr(), room, &mut written) } == 0 {
                return Vec::new();
            }
            // A full buffer may have left some out.
            if written < room {
                ids.truncate(written as usize / 4);
                return ids;
            }
            ids.resize(ids.len() * 2, 0);
        }
    }

    pub fn arguments(pid: u32) -> Option<Vec<String>> {
        /// `ProcessCommandLineInformation`: a `UNICODE_STRING` with its text behind it.
        const COMMAND_LINE: u32 = 60;
        // SAFETY: the handle is closed once.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }
        // The longest command line of Windows, and what stands before it. 8-byte units keep the
        // `UNICODE_STRING` aligned.
        let mut buffer = vec![0u64; (65_536 + 64) / 8];
        // SAFETY: the buffer has the size that is passed.
        let status = unsafe {
            NtQueryInformationProcess(
                handle,
                COMMAND_LINE,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                std::ptr::null_mut(),
            )
        };
        // SAFETY: the handle was opened above and is not used again.
        unsafe { CloseHandle(handle) };
        if status != 0 {
            return None;
        }
        // SAFETY: success wrote a UNICODE_STRING at the start, whose text lies in the buffer.
        let line = unsafe {
            let text = &*buffer.as_ptr().cast::<UNICODE_STRING>();
            if text.Buffer.is_null() || text.Length == 0 {
                return None;
            }
            std::slice::from_raw_parts(text.Buffer, usize::from(text.Length) / 2)
        };
        Some(super::words(&String::from_utf16_lossy(line)))
    }

    pub fn info(pid: u32) -> Option<(u32, i64, String)> {
        read(pid, true)
    }

    /// `info`, whose name is empty unless it is asked for.
    pub fn read(pid: u32, name: bool) -> Option<(u32, i64, String)> {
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
            let named = name
                && QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut length) != 0;
            CloseHandle(handle);
            if status != 0 || timed == 0 {
                return None;
            }
            let ticks =
                (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            // 100 ns units since 1601-01-01 to milliseconds since 1970-01-01.
            let start = (ticks / 10_000) as i64 - 11_644_473_600_000;
            let name = if named {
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

    /// Windows gives the ID of a process that ended to a later one: that one started no older process.
    #[test]
    fn a_process_that_is_younger_is_no_parent() {
        let table = |pid: u32| match pid {
            30 => Some((20, 300, "hook".to_owned())),
            20 => Some((10, 200, "agent".to_owned())),
            10 => Some((5, 250, "a stranger".to_owned())),
            5 => Some((0, 1, "system".to_owned())),
            _ => None,
        };
        let found: Vec<i64> = ancestors_by(30, table).iter().map(|p| p.pid).collect();
        assert_eq!(
            found,
            if cfg!(windows) {
                &[20][..]
            } else {
                &[20, 10, 5]
            }
        );
    }

    #[cfg(windows)]
    #[test]
    fn the_words_of_a_command_line_are_those_the_program_got() {
        assert!(all().contains(&own()));
        assert_eq!(arguments(own()), Some(std::env::args().collect()));
        assert_eq!(arguments(0), None);
        for (line, expected) in [
            (
                r#""C:\a b\x.exe" -c "echo 1" "#,
                &[r"C:\a b\x.exe", "-c", "echo 1"][..],
            ),
            (r#"x.exe a\\b "a b\\" c"#, &["x.exe", r"a\\b", r"a b\", "c"]),
            (
                r#"x.exe a\"b "c\\\"d" e"#,
                &["x.exe", r#"a"b"#, r#"c\"d"#, "e"],
            ),
            (
                r#"x.exe "say ""hi"" now" "" 내\폴더"#,
                &["x.exe", r#"say "hi" now"#, "", r"내\폴더"],
            ),
            (
                "x.exe\t -Command  \"@'\nline\n'@\"",
                &["x.exe", "-Command", "@'\nline\n'@"],
            ),
            (r#""C:\a\"b\ c"#, &[r"C:\a\", r"b\", "c"]),
        ] {
            assert_eq!(words(line), expected, "{line}");
        }
    }

    #[test]
    fn a_running_process_is_alive_and_one_that_ended_is_not() {
        use std::time::{Duration, Instant};
        let (_, start, _) = info(own()).expect("this process");
        let proc = |pid: u32, start: i64| Proc {
            pid: i64::from(pid),
            start,
        };
        assert!(alive(proc(own(), start)));
        assert!(
            alive(proc(own(), start + 1500)),
            "the boot time moved with the clock"
        );
        assert!(!alive(proc(own(), start - 60_000)), "the ID was used again");
        // A child that ended while this process still holds its handle (and has not waited).
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let started = info(pid).map(|(_, start, _)| start);
        let until = Instant::now() + Duration::from_secs(20);
        while !exited(pid) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Some(start) = started {
            assert!(!alive(proc(pid, start)), "it ended");
        }
        child.wait().unwrap();
        assert!(!alive(proc(pid, started.unwrap_or(0))));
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
