//! `lemonade-host front --window <handle>`: puts a window of the program that started this one in
//! front of all others, with the keyboard, and says whether it is there (docs/desktop.md section
//! 5.7). Windows only.
//!
//! The person called the window from a terminal, so it may come forward. Windows gives the
//! foreground to few programs though, and Electron does not hear of it: a window that was refused
//! believes that it has the focus (experiment E1). One of the few is the program that gave the last
//! input. So this command gives one that moves nothing, asks then, and looks which window is in
//! front.
//!
//! Exit codes: 0 the window is in front, 1 the system refused, 2 bad arguments or a window that is
//! not the starter's.
use std::ffi::OsString;

const USAGE: &str = "Use lemonade-host front --window <handle>.";

/// The handle in the arguments, `None` when they are not the ones of the usage.
fn handle(args: &[OsString]) -> Option<usize> {
    let [key, value] = args else {
        return None;
    };
    let text = value
        .to_str()
        .filter(|text| key == "--window" && text.bytes().all(|b| b.is_ascii_digit()))?;
    text.parse().ok().filter(|&window| window != 0)
}

pub fn main(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    let Some(window) = handle(&args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    match front(window) {
        Ok(true) => 0,
        Ok(false) => 1,
        Err(sentence) => {
            eprintln!("{sentence}");
            2
        }
    }
}

#[cfg(windows)]
fn front(window: usize) -> Result<bool, &'static str> {
    use lemonade_host::mcp::process;
    use std::time::Duration;
    use windows_sys::Win32::{Foundation::HWND, UI::Input::KeyboardAndMouse::INPUT};
    /// Another program can take the foreground in between.
    const TRIES: u32 = 5;
    const BETWEEN: Duration = Duration::from_millis(20);
    let windows = windows::load().ok_or("Windows did not load its library of windows.")?;
    let window = window as HWND;
    let mut owner = 0;
    // SAFETY: a value that is no window leaves `owner` as it is.
    unsafe { (windows.process_of)(window, &raw mut owner) };
    let starter = process::info(process::own()).map(|(parent, ..)| parent);
    if owner == 0 || starter != Some(owner) {
        return Err("That is not a window of the program that asks.");
    }
    // SAFETY: plain data, valid when zeroed: the mouse is moved by nothing.
    let nothing: INPUT = unsafe { std::mem::zeroed() };
    for _ in 0..TRIES {
        // SAFETY: the functions take any window, and `nothing` is one INPUT of the size that is told.
        unsafe {
            if (windows.in_front)() == window {
                return Ok(true);
            }
            (windows.send_input)(1, &raw const nothing, size_of::<INPUT>() as i32);
            (windows.to_front)(window);
        }
        std::thread::sleep(BETWEEN);
    }
    // SAFETY: it takes nothing.
    Ok(unsafe { (windows.in_front)() } == window)
}

/// The functions of `user32.dll`. Windows loads what a program names before its first line, and with
/// this library come those that draw: 3 ms of every start, also of a hook an agent waits for, which
/// has no window. So it is loaded here, by the one command that needs it.
#[cfg(windows)]
mod windows {
    use std::{ffi::CStr, mem::transmute};
    use windows_sys::Win32::{Foundation::HWND, UI::Input::KeyboardAndMouse::INPUT};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryExW(name: *const u16, file: usize, flags: u32) -> usize;
        fn GetProcAddress(library: usize, name: *const std::ffi::c_char) -> usize;
    }

    pub struct Windows {
        pub in_front: unsafe extern "system" fn() -> HWND,
        pub to_front: unsafe extern "system" fn(HWND) -> i32,
        pub process_of: unsafe extern "system" fn(HWND, *mut u32) -> u32,
        pub send_input: unsafe extern "system" fn(u32, *const INPUT, i32) -> u32,
    }

    pub fn load() -> Option<Windows> {
        // LOAD_LIBRARY_SEARCH_SYSTEM32: the one of Windows, whatever lies beside this program.
        const OF_WINDOWS: u32 = 0x800;
        let name: Vec<u16> = "user32.dll\0".encode_utf16().collect();
        // SAFETY: the name ends with a zero.
        let library = unsafe { LoadLibraryExW(name.as_ptr(), 0, OF_WINDOWS) };
        let find = |name: &CStr| {
            // SAFETY: the name ends with a zero, and no library gives no function.
            let found = unsafe { GetProcAddress(library, name.as_ptr()) };
            (library != 0 && found != 0).then_some(found)
        };
        // SAFETY: each function has the form that Windows documents for its name, and the library is
        // never let go.
        unsafe {
            Some(Windows {
                in_front: transmute::<usize, unsafe extern "system" fn() -> HWND>(find(
                    c"GetForegroundWindow",
                )?),
                to_front: transmute::<usize, unsafe extern "system" fn(HWND) -> i32>(find(
                    c"SetForegroundWindow",
                )?),
                process_of: transmute::<usize, unsafe extern "system" fn(HWND, *mut u32) -> u32>(
                    find(c"GetWindowThreadProcessId")?,
                ),
                send_input: transmute::<
                    usize,
                    unsafe extern "system" fn(u32, *const INPUT, i32) -> u32,
                >(find(c"SendInput")?),
            })
        }
    }
}

#[cfg(not(windows))]
fn front(_: usize) -> Result<bool, &'static str> {
    Err("lemonade-host front is for Windows.")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(args: &[&str]) -> Option<usize> {
        handle(&args.iter().map(OsString::from).collect::<Vec<_>>())
    }

    #[test]
    fn a_window_is_named_by_its_handle() {
        assert_eq!(read(&["--window", "183637514"]), Some(183_637_514));
        for wrong in [
            &[][..],
            &["--window"],
            &["--window", ""],
            &["--window", "0"],
            &["--window", "-3"],
            &["--window", "0x30"],
            &["--window", "99999999999999999999999"],
            &["--root", "3"],
            &["--window", "3", "4"],
        ] {
            assert_eq!(read(wrong), None, "{wrong:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_has_the_functions_for_the_way_to_the_front() {
        let windows = windows::load().unwrap();
        let mut owner = 7;
        // SAFETY: no window has this handle, so nothing is told of it.
        unsafe { (windows.process_of)(usize::MAX as _, &raw mut owner) };
        assert_eq!(owner, 7);
    }

    #[test]
    fn a_window_of_another_program_is_left_alone() {
        // On Windows this handle is of no window; elsewhere there are none at all.
        assert!(front(usize::MAX).is_err());
    }
}
