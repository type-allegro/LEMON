//! `lemonade-host start --root <root> [--window on]`: starts `serve` for the root and exits at once,
//! printing the process ID of `serve` (docs/extension.md section 2.3). Windows only. `--window on` is
//! for the host of a window (docs/desktop.md section 3.1) and goes on to `serve`.
//!
//! Windows gives a child every inheritable handle of its parent when the parent asks for handle
//! inheritance, and Node's `spawn` always asks: a host that VS Code or the desktop app started
//! directly would keep the window's pipes and files open for as long as it runs. This command is
//! the child they start instead. It starts `serve` with `CreateProcessW` and no handle
//! inheritance, detached from its console with the flags of `lemonade`'s own start (`conn.rs`), and
//! ends, so whatever it inherited is closed again a moment later.
//!
//! Exit codes: 0 `serve` was started, 1 it could not be (one sentence on stderr), 2 bad arguments.
use std::ffi::OsString;

/// `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`: no console, not in the
/// starter's Ctrl+C group, no window.
#[cfg(windows)]
pub const DETACH: u32 = 0x0000_0008 | 0x0000_0200 | 0x0800_0000;

const USAGE: &str = "Use lemonade-host start --root <absolute private data folder> [--window on].";

/// The arguments of `serve` for those of `start`, `None` when they are not the ones of the usage.
fn serve_args(args: &[OsString]) -> Option<Vec<OsString>> {
    let (root, window) = match args {
        [key, root] if key == "--root" => (root, false),
        [key, root, window, on] if key == "--root" && window == "--window" && on == "on" => {
            (root, true)
        }
        _ => return None,
    };
    if !std::path::Path::new(root).is_absolute() {
        return None;
    }
    let mut serve: Vec<OsString> = vec!["serve".into(), "--root".into(), root.clone()];
    if window {
        serve.extend(["--window".into(), "on".into()]);
    }
    Some(serve)
}

pub fn main(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    let Some(serve) = serve_args(&args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    match start(&serve) {
        Ok(pid) => {
            println!("{pid}");
            0
        }
        Err(sentence) => {
            eprintln!("{sentence}");
            1
        }
    }
}

#[cfg(windows)]
fn start(serve: &[OsString]) -> Result<u32, &'static str> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{CreateProcessW, PROCESS_INFORMATION, STARTUPINFOW},
    };
    const NOT_STARTED: &str = "LEMON's background program could not be started.";
    let exe = std::env::current_exe().map_err(|_| NOT_STARTED)?;
    let mut args: Vec<OsString> = Vec::new();
    // The name `lemonade` needs `--as-host` to act as the host.
    if crate::lemon::invoked_as_lemon(exe.as_os_str()) {
        args.push(crate::lemon::AS_HOST.into());
    }
    args.extend_from_slice(serve);
    let program: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut line = command_line(exe.as_os_str(), &args);
    line.push(0);
    // SAFETY: both structures are plain data, valid when zeroed, and `cb` gives the size.
    let mut startup: STARTUPINFOW = unsafe { std::mem::zeroed() };
    startup.cb = u32::try_from(size_of::<STARTUPINFOW>()).map_err(|_| NOT_STARTED)?;
    // SAFETY: as above.
    let mut process: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: `program` and `line` are NUL-terminated and live through the call; `line` is
    // writable as CreateProcessW requires. No handle is inherited (FALSE); the environment and
    // the working folder are this process's.
    let started = unsafe {
        CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            DETACH,
            std::ptr::null(),
            std::ptr::null(),
            &raw const startup,
            &raw mut process,
        )
    };
    if started == 0 {
        return Err(NOT_STARTED);
    }
    // SAFETY: both handles were just returned by CreateProcessW and are closed once.
    unsafe {
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    Ok(process.dwProcessId)
}

#[cfg(not(windows))]
fn start(_: &[OsString]) -> Result<u32, &'static str> {
    Err(
        "lemonade-host start is for Windows. Start lemonade-host serve --root <folder> detached instead.",
    )
}

/// The command line of `program` and `args` as the C runtime of `serve` splits it again: the
/// program in quotes, an argument with a space or tab, or an empty one, in quotes, a quote
/// escaped, and the backslashes before a quote, or before the closing quote, doubled.
#[cfg(windows)]
fn command_line(program: &std::ffi::OsStr, args: &[OsString]) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    const QUOTE: u16 = b'"' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    let mut line = vec![QUOTE];
    line.extend(program.encode_wide());
    line.push(QUOTE);
    for arg in args {
        line.push(u16::from(b' '));
        let quoted = arg.is_empty() || arg.encode_wide().any(|c| c == 0x20 || c == 0x09);
        if quoted {
            line.push(QUOTE);
        }
        let mut backslashes = 0;
        for c in arg.encode_wide() {
            if c == BACKSLASH {
                backslashes += 1;
            } else {
                if c == QUOTE {
                    line.extend(std::iter::repeat_n(BACKSLASH, backslashes + 1));
                }
                backslashes = 0;
            }
            line.push(c);
        }
        if quoted {
            line.extend(std::iter::repeat_n(BACKSLASH, backslashes));
            line.push(QUOTE);
        }
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    fn serve(args: &[&str]) -> Option<Vec<String>> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        serve_args(&args)?
            .into_iter()
            .map(|arg| arg.into_string().ok())
            .collect()
    }

    #[test]
    fn a_start_passes_the_root_and_the_window_on_to_serve() {
        let root = if cfg!(windows) {
            r"C:\데이터 a"
        } else {
            "/데이터 a"
        };
        assert_eq!(serve(&["--root", root]).unwrap(), ["serve", "--root", root]);
        assert_eq!(
            serve(&["--root", root, "--window", "on"]).unwrap(),
            ["serve", "--root", root, "--window", "on"]
        );
        for wrong in [
            &[][..],
            &["--root"],
            &["--root", "data"],
            &["--data", root],
            &["--root", root, "--window"],
            &["--root", root, "--window", "off"],
            &["--window", "on", "--root", root],
            &["--root", root, "--window", "on", "more"],
        ] {
            assert_eq!(serve(wrong), None, "{wrong:?}");
        }
    }

    #[cfg(windows)]
    fn text(program: &str, args: &[&str]) -> String {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        String::from_utf16(&command_line(program.as_ref(), &args)).unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn arguments_are_quoted_only_when_they_need_it() {
        assert_eq!(
            text(
                r"C:\a b\lemonade-host.exe",
                &["serve", "--root", r"C:\Users\p\root"]
            ),
            r#""C:\a b\lemonade-host.exe" serve --root C:\Users\p\root"#
        );
        assert_eq!(
            text(r"C:\h.exe", &["--root", r"C:\LEMON Ö root\", ""]),
            r#""C:\h.exe" --root "C:\LEMON Ö root\\" """#
        );
        assert_eq!(text(r"C:\h.exe", &[r#"a\"b"#]), r#""C:\h.exe" a\\\"b"#);
    }
}
