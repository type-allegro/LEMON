//! `lemonade-host end --process <pid>`: ends a program that the starter of this one started, with
//! everything it started (docs/desktop.md section 4.2). Windows only: elsewhere a program leads a
//! group, which can be ended as one.
//!
//! Windows knows a tree of processes only by the number each has of its parent, and it gives the
//! number of a process that ended to another one. Many programs of a person have a parent that ended
//! long ago. So a process is a child only when it was made after its parent, and each is held by a
//! handle from the last look at its times on: while that is open, its number stays its own.
//!
//! Exit codes: 0 nothing of the tree is left, 1 something is, 2 bad arguments or a process that is
//! not the starter's.
use std::ffi::OsString;

const USAGE: &str = "Use lemonade-host end --process <pid>.";

/// The number in the arguments, `None` when they are not the ones of the usage.
fn number(args: &[OsString]) -> Option<u32> {
    let [key, value] = args else {
        return None;
    };
    let text = value
        .to_str()
        .filter(|text| key == "--process" && text.bytes().all(|b| b.is_ascii_digit()))?;
    text.parse().ok().filter(|&pid| pid != 0)
}

pub fn main(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    let Some(pid) = number(&args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    match end(pid) {
        Ok(true) => 0,
        Ok(false) => 1,
        Err(sentence) => {
            eprintln!("{sentence}");
            2
        }
    }
}

#[cfg(not(windows))]
fn end(_: u32) -> Result<bool, &'static str> {
    Err("lemonade-host end is for Windows.")
}

#[cfg(windows)]
use tree::end;

#[cfg(windows)]
mod tree {
    use lemonade_host::mcp::process;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0},
        System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
            TerminateProcess, WaitForSingleObject,
        },
    };

    /// A process that is being ended can still start one.
    const LOOKS: usize = 5;
    /// How long one is waited for, in milliseconds.
    const GONE_WITHIN: u32 = 1_000;

    /// A process as the system lists it.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Seen {
        pub pid: u32,
        pub parent: u32,
        /// When it was made.
        pub began: i64,
    }

    fn seen(pid: u32) -> Option<Seen> {
        let (parent, began) = process::parent(pid)?;
        Some(Seen { pid, parent, began })
    }

    /// The children of `tree` in `list`, and theirs, parents before their children.
    pub fn below(tree: &[Seen], list: &[Seen]) -> Vec<Seen> {
        let mut all = tree.to_vec();
        let mut at = 0;
        while let Some(parent) = all.get(at).copied() {
            for one in list {
                let is_child = one.parent == parent.pid && one.began >= parent.began;
                if is_child && all.iter().all(|known| known.pid != one.pid) {
                    all.push(*one);
                }
            }
            at += 1;
        }
        all.split_off(tree.len())
    }

    /// A process of the tree, held so that nobody else gets its number.
    struct Held {
        seen: Seen,
        handle: HANDLE,
    }

    impl Held {
        /// `None` when it may not be ended, or when another process has the number by now.
        fn of(as_seen: Seen) -> Option<Held> {
            let rights =
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE;
            // SAFETY: a handle that was opened is closed when `Held` goes.
            let handle = unsafe { OpenProcess(rights, 0, as_seen.pid) };
            if handle.is_null() {
                return None;
            }
            let held = Held {
                seen: as_seen,
                handle,
            };
            (seen(as_seen.pid) == Some(as_seen)).then_some(held)
        }

        fn is_gone(&self, within: u32) -> bool {
            // SAFETY: the handle is open.
            unsafe { WaitForSingleObject(self.handle, within) == WAIT_OBJECT_0 }
        }
    }

    impl Drop for Held {
        fn drop(&mut self) {
            // SAFETY: the handle is open and closed once here.
            unsafe { CloseHandle(self.handle) };
        }
    }

    /// Ends `pid` and what is below it, when it is a child of the process that started this one.
    pub fn end(pid: u32) -> Result<bool, &'static str> {
        const NOT_YOURS: &str = "That is not a process of the program that asks.";
        let own = seen(process::own()).ok_or(NOT_YOURS)?;
        let starter = seen(own.parent).ok_or(NOT_YOURS)?;
        let root = seen(pid).ok_or(NOT_YOURS)?;
        let is_child = |one: Seen| one.parent == starter.pid && one.began >= starter.began;
        if pid == own.pid || !is_child(own) || !is_child(root) {
            return Err(NOT_YOURS);
        }
        Ok(end_below(Held::of(root).ok_or(NOT_YOURS)?))
    }

    /// Whether nothing of the tree of `root` is left.
    fn end_below(root: Held) -> bool {
        let mut tree = vec![root];
        for _ in 0..LOOKS {
            let known: Vec<Seen> = tree.iter().map(|held| held.seen).collect();
            let list: Vec<Seen> = process::all().into_iter().filter_map(seen).collect();
            let new = below(&known, &list);
            let is_whole = new.is_empty();
            tree.extend(new.into_iter().filter_map(Held::of));
            if is_whole && tree.iter().all(|held| held.is_gone(0)) {
                return true;
            }
            for held in &tree {
                // SAFETY: the handle is open. One that ended already stays as it is.
                unsafe { TerminateProcess(held.handle, 1) };
            }
            for held in &tree {
                held.is_gone(GONE_WITHIN);
            }
        }
        false
    }

    #[cfg(test)]
    mod tests;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_process_is_named_by_its_number() {
        let read = |args: &[&str]| number(&args.iter().map(OsString::from).collect::<Vec<_>>());
        assert_eq!(read(&["--process", "4120"]), Some(4120));
        for wrong in [
            &[][..],
            &["--process"],
            &["--process", ""],
            &["--process", "0"],
            &["--process", "-3"],
            &["--process", "4294967296"],
            &["--window", "3"],
            &["--process", "3", "4"],
        ] {
            assert_eq!(read(wrong), None, "{wrong:?}");
        }
    }
}
