//! The programs LEMON starts in the background: git, a shell for a check, a tool that is asked
//! something. The person sees none of them.
use std::{
    ffi::OsStr,
    io,
    process::{Child, Command},
};

/// A command that opens no window. The host of a window has no console (`cli/lemon/launch.rs`), and
/// Windows gives every console program that such a process starts one of its own, with a window that
/// takes the focus from the person. What the program starts itself shares the console it has here,
/// which has no window. It finishes what it does when the host is killed (`job`). `creation_flags`
/// replaces the flags: who sets others names these again, or its program ends with the host.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = asked(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW | crate::job::outside());
    }
    command
}

/// One like it that LEMON only asks something, and that leaves nothing half done: it ends with the host.
pub fn asked(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Starts `command` so that it can be ended with everything it starts. On Windows the program first
/// runs once it is in its job, so not even a fast one starts something outside of it.
pub fn start(command: &mut Command) -> io::Result<(Child, Tree)> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let child = command.process_group(0).spawn()?;
        let tree = Tree(child.id());
        Ok((child, tree))
    }
    #[cfg(windows)]
    {
        job::start(command)
    }
}

/// A program and what it started: the group it leads, or its job on Windows. A job knows its
/// processes itself. By the numbers of their parents a stranger could be among them, whose own parent
/// ended long ago and had the number this program has now.
#[cfg(unix)]
pub struct Tree(u32);

#[cfg(windows)]
pub struct Tree(std::os::windows::io::OwnedHandle);

#[cfg(all(test, windows))]
pub(crate) use job::begin;

#[cfg(unix)]
impl Tree {
    pub fn end(&self) {
        if let Ok(pid) = i32::try_from(self.0) {
            // SAFETY: a signal to the process group this process leads.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }

    /// The program is done, and what it left running goes on.
    pub fn let_go(self) {}
}

#[cfg(windows)]
mod job {
    use super::Tree;
    use std::{
        io,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        process::{Child, Command},
    };
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JobObjectBasicProcessIdList,
                QueryInformationJobObject, TerminateJobObject,
            },
            Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
        },
    };

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    /// Its first moment: it stands still in the host's job, and ends with a host that is killed now.
    pub fn begin(command: &mut Command) -> io::Result<Child> {
        command
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()
    }

    pub fn start(command: &mut Command) -> io::Result<(Child, Tree)> {
        let mut child = begin(command)?;
        match contain(&child) {
            Ok(tree) => Ok((child, tree)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(error)
            }
        }
    }

    fn contain(child: &Child) -> io::Result<Tree> {
        // SAFETY: the job handle is new, owned here and not inherited; the child's handle is open.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let tree = Tree(OwnedHandle::from_raw_handle(job));
            tree.limit(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)?;
            if AssignProcessToJobObject(job, child.as_raw_handle()) == 0
                || NtResumeProcess(child.as_raw_handle()) < 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(tree)
        }
    }

    impl Tree {
        fn limit(&self, limit: JOB_OBJECT_LIMIT) -> io::Result<()> {
            // SAFETY: the job handle is open.
            if unsafe { crate::job::limit(self.0.as_raw_handle(), limit) } {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        }

        /// Whether something it started still runs. A process that ended while it was asked for has no name:
        /// the second look does not find it any more.
        fn left_one(&self) -> bool {
            self.holds_one() && self.holds_one()
        }

        /// Whether a program is in the job. The server of the console is none: Windows starts it for the
        /// program, and it ends some milliseconds after the last one on the console. Yes when Windows does
        /// not say, which is so too with more than there is room for.
        fn holds_one(&self) -> bool {
            #[repr(C)]
            struct Listed {
                all: u32,
                told: u32,
                ids: [usize; 64],
            }
            let mut listed = Listed {
                all: 0,
                told: 0,
                ids: [0; 64],
            };
            // SAFETY: the job handle is open and `listed` is the size the call is told.
            let done = unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicProcessIdList,
                    (&raw mut listed).cast(),
                    size_of_val(&listed) as u32,
                    std::ptr::null_mut(),
                )
            };
            done == 0
                || listed.ids[..listed.told as usize].iter().any(|id| {
                    u32::try_from(*id)
                        .ok()
                        .and_then(crate::mcp::process::info)
                        .is_none_or(|(_, _, name)| !name.eq_ignore_ascii_case("conhost.exe"))
                })
        }

        pub fn end(&self) {
            // SAFETY: the job handle is open.
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
        }

        /// The program is done, and what it left running goes on. Without this it ends with the job:
        /// so it goes when the host is killed.
        pub fn let_go(self) {
            if self.left_one() {
                crate::job::let_go();
                let _ = self.limit(0);
            }
        }
    }
}

/// What a program printed. Most write UTF-8. On Windows the command processor and many older programs
/// write in the code page of the system instead (949 in Korea), and one output can hold both: each
/// line is read by itself.
pub fn text(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for line in bytes.split_inclusive(|byte| *byte == b'\n') {
        match std::str::from_utf8(line) {
            Ok(line) => out.push_str(line),
            // Only its last character is cut.
            Err(error) if error.error_len().is_none() => {
                out.push_str(&String::from_utf8_lossy(line));
            }
            Err(_) => match of_code_page(line) {
                Some(line) => out.push_str(&line),
                None => out.push_str(&String::from_utf8_lossy(line)),
            },
        }
    }
    out
}

/// A line in the code page consoles have here. Nothing when it is not in that one either.
#[cfg(windows)]
fn of_code_page(line: &[u8]) -> Option<String> {
    const CP_OEMCP: u32 = 1;
    in_code_page(CP_OEMCP, line)
}

#[cfg(not(windows))]
fn of_code_page(_line: &[u8]) -> Option<String> {
    None
}

#[cfg(windows)]
fn in_code_page(page: u32, line: &[u8]) -> Option<String> {
    const MB_ERR_INVALID_CHARS: u32 = 8;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MultiByteToWideChar(
            page: u32,
            flags: u32,
            bytes: *const u8,
            length: i32,
            wide: *mut u16,
            room: i32,
        ) -> i32;
    }
    let length = i32::try_from(line.len()).ok()?;
    // No character becomes more units than it has bytes.
    let mut wide = vec![0u16; line.len()];
    // SAFETY: both buffers have the lengths that are passed.
    let units = unsafe {
        MultiByteToWideChar(
            page,
            MB_ERR_INVALID_CHARS,
            line.as_ptr(),
            length,
            wide.as_mut_ptr(),
            length,
        )
    };
    wide.truncate(usize::try_from(units).ok().filter(|units| *units > 0)?);
    String::from_utf16(&wide).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// "한글" in code page 949.
    #[cfg(windows)]
    const HANGUL: &[u8] = &[0xc7, 0xd1, 0xb1, 0xdb];

    #[cfg(windows)]
    #[test]
    fn a_line_in_the_code_page_of_the_system_is_read_with_it() {
        assert_eq!(in_code_page(949, HANGUL).as_deref(), Some("한글"));
        assert_eq!(in_code_page(949, &[0xc7]), None, "half a character");
        // The code page of this system reads its own letters, whichever that is.
        let own = Command::new("cmd")
            .args(["/d", "/c", "chcp"])
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&own.stdout).into_owned();
        if said.contains("949") {
            let both = [HANGUL, b"\r\n", "한글\n".as_bytes(), b"plain"].concat();
            assert_eq!(text(&both), "한글\r\n한글\nplain");
        }
    }

    #[test]
    fn utf_8_stays_as_it_is_also_when_its_end_is_cut() {
        let whole = "가나 ok\n다라";
        assert_eq!(text(whole.as_bytes()), whole);
        let cut = &whole.as_bytes()[..whole.len() - 1];
        assert_eq!(text(cut), "가나 ok\n다\u{fffd}");
        assert_eq!(text(b""), "");
    }
}
