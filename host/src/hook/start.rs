//! Starting the window's program from a hook (docs/desktop.md section 5.6).
use crate::{journal::read_retrying, transcript::Env};
use serde::Deserialize;
use std::{
    env,
    ffi::{OsStr, OsString},
    io,
    path::{Path, PathBuf},
    time::Duration,
};

/// How long a program that was started is watched for an end with an error.
pub const WATCH: Duration = Duration::from_millis(200);

/// Why no window opens, as section 5.4 has the cases.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotOpened {
    /// The program is not where `app.json` says.
    Gone,
    NoScreen,
    /// It did not start, with the reason in a few words.
    Failed(String),
}

impl NotOpened {
    /// The text for the agent.
    pub fn line(&self) -> String {
        match self {
            Self::Gone => "The LEMON app is not installed any more, so no window opened. The person can install it again. The task goes on as usual.".to_owned(),
            Self::NoScreen => "This session has no screen, so the LEMON window cannot open here. The task goes on as usual.".to_owned(),
            Self::Failed(reason) => format!("The LEMON window could not be started: {reason}. The task goes on as usual."),
        }
    }
}

/// What the window writes at each start.
#[derive(Deserialize)]
struct AppFile {
    v: u32,
    program: PathBuf,
    #[serde(default)]
    args: Vec<String>,
}

/// The program that was just started.
pub struct Started(sys::Child);

impl Started {
    /// Why it counts as not started: it ended with an error. A program that ended well is a second
    /// window, which handed its call to the first one.
    pub fn failed(&mut self) -> Option<NotOpened> {
        sys::ended_badly(&mut self.0).map(NotOpened::Failed)
    }
}

/// Starts the program of `<root>/app.json` for a call, `<agent>/<conversation>@<time>`, or for none.
pub fn app(root: &Path, call: Option<&str>) -> Result<Started, NotOpened> {
    let unread = || NotOpened::Failed("its file app.json cannot be read".to_owned());
    let text = read_retrying(&root.join("app.json")).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => NotOpened::Gone,
        _ => unread(),
    })?;
    let app = serde_json::from_slice::<AppFile>(&text)
        .ok()
        .filter(|app| app.v == 1)
        .ok_or_else(unread)?;
    if !app.program.is_absolute() || !app.program.is_file() {
        return Err(NotOpened::Gone);
    }
    if !has_screen(|name| env::var_os(name)) {
        return Err(NotOpened::NoScreen);
    }
    let mut args: Vec<OsString> = app.args.into_iter().map(OsString::from).collect();
    if let Some(call) = call {
        args.extend(["--call".into(), call.into()]);
    }
    let variables = variables(env::vars_os(), root);
    let home = Env::current().home;
    let folder = if home.is_absolute() && home.is_dir() {
        &home
    } else {
        root
    };
    sys::start(&app.program, &args, &variables, folder)
        .map(Started)
        .map_err(|error| NotOpened::Failed(reason(&error)))
}

/// Opens the window without a conversation (section 5.10): a window that is open comes forward,
/// because the program hands over to it.
pub fn open_window(root: &Path) -> Result<(), NotOpened> {
    let mut started = app(root, None)?;
    std::thread::sleep(WATCH);
    started.failed().map_or(Ok(()), Err)
}

fn reason(error: &io::Error) -> String {
    match error.kind() {
        io::ErrorKind::PermissionDenied => "the system does not allow it to run".to_owned(),
        io::ErrorKind::NotFound => "a file it needs is missing".to_owned(),
        _ => error.raw_os_error().map_or_else(
            || "the system refused to run it".to_owned(),
            |code| format!("the system refused to run it (error {code})"),
        ),
    }
}

/// Whether a window can be seen from here. Linux names its display. Windows and macOS have a
/// screen except in a session over SSH.
fn has_screen(get: impl Fn(&str) -> Option<OsString>) -> bool {
    let set = |name: &str| get(name).is_some_and(|value| !value.is_empty());
    if set("DISPLAY") || set("WAYLAND_DISPLAY") {
        return true;
    }
    cfg!(any(windows, target_os = "macos"))
        && !["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]
            .into_iter()
            .any(set)
}

/// What an agent passes on and the window must not get: names that begin so, and whole names.
const BEGINNINGS: [&str; 10] = [
    "ELECTRON_",
    "NODE_",
    "npm_",
    "VSCODE_",
    "CURSOR_",
    "CLAUDE",
    "CODEX",
    "ORCA",
    "LEMON_",
    "SNAP",
];
const NAMES: [&str; 10] = [
    "AI_AGENT",
    "APPIMAGE",
    "APPDIR",
    "LD_LIBRARY_PATH",
    "LD_PRELOAD",
    "GIT_ASKPASS",
    "GIT_EDITOR",
    "GIT_TERMINAL_PROMPT",
    "XDG_ACTIVATION_TOKEN",
    "DESKTOP_STARTUP_ID",
];

/// The environment of the window: the one of this program, without what the agent added and with
/// `root`, in which it works also when this program found it by its own place.
fn variables(
    given: impl IntoIterator<Item = (OsString, OsString)>,
    root: &Path,
) -> Vec<(OsString, OsString)> {
    let own = crate::place::ROOT_VARIABLE;
    let mut variables: Vec<(OsString, OsString)> = given
        .into_iter()
        .filter(|(name, _)| !is_the_agents(name))
        .filter(|(name, _)| !same(name.as_encoded_bytes(), own.as_bytes()))
        .collect();
    variables.push((own.into(), root.into()));
    // Windows wants them in the order of their names without regard to case.
    variables.sort_by_key(|(name, _)| name.to_ascii_uppercase());
    variables
}

/// Windows does not tell letters by their case in the names of variables.
fn same(a: &[u8], b: &[u8]) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

fn is_the_agents(name: &OsStr) -> bool {
    let name = name.as_encoded_bytes();
    NAMES.iter().any(|whole| same(name, whole.as_bytes()))
        || BEGINNINGS.iter().any(|begin| {
            name.get(..begin.len())
                .is_some_and(|start| same(start, begin.as_bytes()))
        })
}

#[cfg(unix)]
mod sys {
    use super::{OsString, Path, io};
    use std::{
        fs,
        os::unix::process::{CommandExt, ExitStatusExt},
        process::{Command, Stdio},
    };

    pub type Child = std::process::Child;

    pub fn start(
        program: &Path,
        args: &[OsString],
        variables: &[(OsString, OsString)],
        folder: &Path,
    ) -> io::Result<Child> {
        keep_files();
        let mut command = Command::new(program);
        command
            .args(args)
            .env_clear()
            .envs(variables.iter().map(|(name, value)| (name, value)))
            .current_dir(folder)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // SAFETY: setsid is one of the calls that may stand between fork and exec. A session of
        // its own takes the program out of the agent's terminal and process group.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        command.spawn()
    }

    /// Closes what the agent left open in this process for the program that starts: a pipe the
    /// window kept open would look to the agent like a hook that goes on.
    fn keep_files() {
        let list = if cfg!(target_os = "linux") {
            "/proc/self/fd"
        } else {
            "/dev/fd"
        };
        let open: Vec<i32> = fs::read_dir(list)
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
            .collect();
        for file in open.into_iter().filter(|file| *file > 2) {
            // SAFETY: a number that is no open file any more makes this fail and does nothing.
            unsafe {
                libc::fcntl(file, libc::F_SETFD, libc::FD_CLOEXEC);
            }
        }
    }

    pub fn ended_badly(child: &mut Child) -> Option<String> {
        let status = child.try_wait().ok()??;
        match (status.code(), status.signal()) {
            (Some(0), _) => None,
            (Some(code), _) => Some(format!("it ended with the exit code {code}")),
            (None, signal) => Some(format!("it was ended by signal {}", signal.unwrap_or(0))),
        }
    }
}

#[cfg(windows)]
mod sys {
    use super::{OsString, Path, io};
    use std::os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, WAIT_OBJECT_0},
        System::Threading::{
            CREATE_NEW_PROCESS_GROUP, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DETACHED_PROCESS,
            GetExitCodeProcess, PROCESS_INFORMATION, STARTUPINFOW, WaitForSingleObject,
        },
    };

    pub type Child = OwnedHandle;

    /// The standard library lets a child inherit every handle that may be inherited, so the
    /// program is started with `CreateProcessW` and none, as `lemonade-host start` does.
    pub fn start(
        program: &Path,
        args: &[OsString],
        variables: &[(OsString, OsString)],
        folder: &Path,
    ) -> io::Result<Child> {
        let mut line = command_line(program, args);
        line.push(0);
        let mut block: Vec<u16> = Vec::new();
        for (name, value) in variables {
            block.extend(name.encode_wide());
            block.push(u16::from(b'='));
            block.extend(value.encode_wide());
            block.push(0);
        }
        block.push(0);
        let program: Vec<u16> = program.as_os_str().encode_wide().chain([0]).collect();
        let folder: Vec<u16> = folder.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: both structures are plain data, valid when zeroed, and `cb` gives the size.
        let mut startup: STARTUPINFOW = unsafe { std::mem::zeroed() };
        startup.cb = size_of::<STARTUPINFOW>() as u32;
        // SAFETY: as above.
        let mut process: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: every text is NUL-terminated and lives through the call, the block ends with an
        // empty text, and `line` is writable as CreateProcessW requires. FALSE: no handle is
        // inherited.
        let started = unsafe {
            CreateProcessW(
                program.as_ptr(),
                line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT,
                block.as_ptr().cast(),
                folder.as_ptr(),
                &raw const startup,
                &raw mut process,
            )
        };
        if started == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: both handles were just returned by CreateProcessW; the first is closed once, and
        // the second has one owner from here on.
        unsafe {
            CloseHandle(process.hThread);
            Ok(OwnedHandle::from_raw_handle(process.hProcess))
        }
    }

    pub fn ended_badly(child: &mut Child) -> Option<String> {
        let mut code = 0;
        // SAFETY: the handle is open as long as `child` lives, and `code` outlives the call.
        let ended = unsafe {
            WaitForSingleObject(child.as_raw_handle(), 0) == WAIT_OBJECT_0
                && GetExitCodeProcess(child.as_raw_handle(), &raw mut code) != 0
        };
        (ended && code != 0).then(|| format!("it ended with the exit code {code}"))
    }

    /// The command line as the C runtime of the program splits it again (host/src/cli/lemon/
    /// launch.rs has the same rules for `serve`): the program in quotes, every argument in quotes,
    /// a quote escaped, and the backslashes before a quote doubled.
    fn command_line(program: &Path, args: &[OsString]) -> Vec<u16> {
        const QUOTE: u16 = b'"' as u16;
        const BACKSLASH: u16 = b'\\' as u16;
        let mut line = vec![QUOTE];
        line.extend(program.as_os_str().encode_wide());
        line.push(QUOTE);
        for arg in args {
            line.extend([u16::from(b' '), QUOTE]);
            let mut backslashes = 0;
            for c in arg.encode_wide() {
                if c == QUOTE {
                    line.extend(std::iter::repeat_n(BACKSLASH, backslashes + 1));
                }
                backslashes = if c == BACKSLASH { backslashes + 1 } else { 0 };
                line.push(c);
            }
            line.extend(std::iter::repeat_n(BACKSLASH, backslashes));
            line.push(QUOTE);
        }
        line
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_gets_the_folder_of_this_call_once() {
        let mine = Path::new("mine");
        let given =
            ["lemonade_root", "LEMONADE_ROOT", "Path"].map(|name| (name.into(), "x".into()));
        let got = variables(given, mine);
        let own = (OsString::from(crate::place::ROOT_VARIABLE), mine.into());
        assert_eq!(got.iter().filter(|one| **one == own).count(), 1);
        // One name in two spellings is one variable on Windows, and two elsewhere.
        assert_eq!(got.len(), if cfg!(windows) { 2 } else { 3 });
    }

    /// The program that stands in for the window ends at once.
    #[cfg(windows)]
    #[test]
    fn an_app_whose_file_is_held_is_still_installed() {
        use std::{fs, os::windows::fs::OpenOptionsExt};
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("app.json");
        assert_eq!(app(dir.path(), None).err(), Some(NotOpened::Gone));
        let program = Path::new(&env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe");
        let written = serde_json::json!({
            "v": 1, "program": program, "args": ["/d", "/c", "exit 0"],
        });
        fs::write(&file, written.to_string()).unwrap();
        let hold = || {
            let held = fs::File::options().read(true).share_mode(0).open(&file);
            held.unwrap()
        };
        let held = hold();
        let holder = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(held);
        });
        assert_eq!(app(dir.path(), None).err(), None);
        holder.join().unwrap();
        // One that stays held is no reason to install LEMON again.
        let held = hold();
        let why = app(dir.path(), None).err().unwrap();
        drop(held);
        assert!(matches!(&why, NotOpened::Failed(_)), "{why:?}");
        assert!(!why.line().contains("installed"), "{}", why.line());
    }

    #[test]
    fn what_an_agent_adds_to_the_environment_stays_behind() {
        for name in [
            "ELECTRON_RUN_AS_NODE",
            "NODE_OPTIONS",
            "npm_config_x",
            "VSCODE_PID",
            "CURSOR_AGENT",
            "CLAUDECODE",
            "CLAUDE_CONFIG_DIR",
            "CODEX_HOME",
            "ORCA_X",
            "LEMON_ROOT",
            "SNAP",
            "SNAP_NAME",
            "AI_AGENT",
            "APPIMAGE",
            "LD_PRELOAD",
            "DESKTOP_STARTUP_ID",
        ] {
            assert!(is_the_agents(OsStr::new(name)), "{name}");
        }
        for name in [
            "LEMONADE_ROOT",
            "PATH",
            "HOME",
            "DISPLAY",
            "NODE",
            "MY_CLAUDE",
            "APPIMAGE_X",
            "가",
        ] {
            assert!(!is_the_agents(OsStr::new(name)), "{name}");
        }
    }

    #[test]
    fn a_screen_is_named_by_the_environment() {
        let with = |names: &'static [&str]| {
            has_screen(move |name| names.contains(&name).then(|| ":0".into()))
        };
        assert!(with(&["DISPLAY", "SSH_CONNECTION"]));
        assert!(with(&["WAYLAND_DISPLAY"]));
        assert!(!with(&["SSH_CONNECTION"]));
        assert_eq!(with(&[]), cfg!(any(windows, target_os = "macos")));
        assert!(!has_screen(|name| (name == "DISPLAY"
            || name.starts_with("SSH"))
        .then(|| {
            OsString::from(if name == "DISPLAY" { "" } else { "1" })
        })));
    }
}
