//! What installing and removing need of Windows itself (docs/desktop.md section 18.3).
use crate::{
    entry::{ACTIVATOR, APP_ID, Entry, KEY, NAME, Value, traces},
    job::System,
    words::Words,
};
use std::{
    env, fs,
    io::{self, Read},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, PROPERTYKEY},
        Globalization::GetUserDefaultUILanguage,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, CLSIDFromString, COINIT_APARTMENTTHREADED, CoCreateInstance,
                CoInitializeEx, CoTaskMemFree, IPersistFile,
                StructuredStorage::{
                    InitPropVariantFromCLSID, PROPVARIANT, PVCHF_DEFAULT, PropVariantChangeType,
                },
            },
            Registry::{HKEY_CURRENT_USER, REG_DWORD, REG_SZ, RegDeleteTreeW, RegSetKeyValueW},
            Threading::CREATE_NO_WINDOW,
            Variant::VT_LPWSTR,
        },
        UI::Shell::{
            FOLDERID_Programs, IShellLinkW, KF_FLAG_CREATE, PropertiesSystem::IPropertyStore,
            SHGetKnownFolderPath, ShellLink,
        },
    },
    core::{GUID, HSTRING, Interface},
};

/// `System.AppUserModel.ID` of an entry in the Start menu.
const APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
    pid: 5,
};
/// `System.AppUserModel.ToastActivatorCLSID`, the class that takes a click on a notification.
const TOAST_ACTIVATOR: PROPERTYKEY = PROPERTYKEY {
    fmtid: APP_USER_MODEL_ID.fmtid,
    pid: 26,
};
/// `lemonade-app --quit` waits up to 10 s for the window, and `lemonade-host stop` for the host.
const STOP_WITHIN: Duration = Duration::from_secs(20);
const DISCONNECT_WITHIN: Duration = Duration::from_secs(60);
/// The exit code of `lemonade-host stop` when no host runs.
const NO_HOST: i32 = 5;

/// This Windows.
#[derive(Debug, Clone)]
pub struct Windows {
    /// The folder of the person, in which the programs start: a program keeps its folder in use.
    pub home: PathBuf,
}

/// Korean when the person reads Windows in Korean, else English.
pub fn language() -> Words {
    // The lowest ten bits are the language, the others the country.
    let language = unsafe { GetUserDefaultUILanguage() } & 0x3ff;
    if language == 0x12 {
        Words::Korean
    } else {
        Words::English
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// A text for the entry of the Start menu. `From<&str>` makes a value of another kind, and Electron
/// writes an entry again whose ID is not of this one.
fn text_value(text: &str) -> windows::core::Result<PROPVARIANT> {
    let mut value = PROPVARIANT::default();
    let text = PROPVARIANT::from(text);
    unsafe { PropVariantChangeType(&mut value, &text, PVCHF_DEFAULT, VT_LPWSTR)? };
    Ok(value)
}

/// The entry of the Start menu.
pub fn shortcut() -> io::Result<PathBuf> {
    let folder = unsafe {
        let text = SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_CREATE, None)?;
        let folder = text.to_string();
        CoTaskMemFree(Some(text.as_ptr().cast()));
        folder.map_err(io::Error::other)?
    };
    Ok(Path::new(&folder).join(format!("{NAME}.lnk")))
}

impl Windows {
    fn command(&self, program: &Path) -> Command {
        let mut command = Command::new(program);
        // With these from the terminal of an editor no window appears.
        command
            .env_remove("ELECTRON_RUN_AS_NODE")
            .env_remove("NODE_OPTIONS");
        command.current_dir(&self.home).stdin(Stdio::null());
        command
    }

    /// The exit code and the output of a program. Nothing when it does not start, or not end in time.
    fn run(&self, program: &Path, args: &[&Path], within: Duration) -> Option<(i32, String)> {
        let mut child = self
            .command(program)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW.0)
            .spawn()
            .ok()?;
        let mut output = child.stdout.take()?;
        let (tell, told) = mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = output.read_to_end(&mut bytes);
            let _ = tell.send(bytes);
        });
        let end = Instant::now() + within;
        let status = loop {
            match child.try_wait().ok()? {
                Some(status) => break status,
                None if Instant::now() < end => thread::sleep(Duration::from_millis(50)),
                None => {
                    let _ = child.kill();
                    return None;
                }
            }
        };
        // A program that it started may hold the output open for longer.
        let bytes = told
            .recv_timeout(Duration::from_secs(1))
            .unwrap_or_default();
        Some((status.code()?, String::from_utf8_lossy(&bytes).into_owned()))
    }

    /// Starts LEMON.
    pub fn open(&self, program: &Path) -> io::Result<()> {
        self.command(program)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(drop)
    }

    fn write_shortcut(&self, entry: &Entry) -> io::Result<()> {
        let text = |path: &Path| HSTRING::from(path.as_os_str());
        let program = text(&entry.program());
        unsafe {
            // It may be there already; then the objects work all the same.
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&program)?;
            link.SetIconLocation(&program, 0)?;
            // Electron writes an entry again whose folder is not that of its program. The program
            // itself goes to the folder of the person when it starts.
            link.SetWorkingDirectory(&text(&entry.folder))?;
            let store: IPropertyStore = link.cast()?;
            store.SetValue(&APP_USER_MODEL_ID, &text_value(APP_ID)?)?;
            let class = CLSIDFromString(&HSTRING::from(ACTIVATOR))?;
            store.SetValue(&TOAST_ACTIVATOR, &InitPropVariantFromCLSID(&class)?)?;
            store.Commit()?;
            link.cast::<IPersistFile>()?
                .Save(&text(&shortcut()?), true)?;
        }
        Ok(())
    }
}

fn write_value(name: &str, value: &Value) -> io::Result<()> {
    let (kind, bytes) = match value {
        Value::Text(text) => (
            REG_SZ,
            wide(text)
                .iter()
                .flat_map(|unit| unit.to_le_bytes())
                .collect(),
        ),
        Value::Number(number) => (REG_DWORD, number.to_le_bytes().to_vec()),
    };
    let (key, name) = (HSTRING::from(KEY), HSTRING::from(name));
    // The key is made when it is not there.
    let done = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            &key,
            &name,
            kind.0,
            Some(bytes.as_ptr().cast()),
            bytes.len() as u32,
        )
    };
    done.ok().map_err(io::Error::from)
}

/// Removes a key below `HKEY_CURRENT_USER` with all that is in it.
fn remove_key(key: &str) -> io::Result<()> {
    match unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(key)) } {
        ERROR_FILE_NOT_FOUND => Ok(()),
        done => done.ok().map_err(io::Error::from),
    }
}

impl System for Windows {
    fn quit(&self, program: &Path) {
        self.run(program, &[Path::new("--quit")], STOP_WITHIN);
    }

    fn stop_host(&self, host: &Path, records: &Path) -> bool {
        let args = [Path::new("stop"), Path::new("--root"), records];
        self.run(host, &args, STOP_WITHIN)
            .is_some_and(|(code, _)| code == 0 || code == NO_HOST)
    }

    fn disconnect(&self, program: &Path) -> Option<Vec<String>> {
        match self.run(program, &[Path::new("--disconnect")], DISCONNECT_WITHIN) {
            Some((0, _)) => None,
            Some((_, output)) => {
                let lines = output.lines().filter(|line| !line.trim().is_empty());
                Some(lines.map(str::to_owned).collect())
            }
            None => Some(Vec::new()),
        }
    }

    fn enter(&self, entry: &Entry) -> io::Result<()> {
        self.write_shortcut(entry)?;
        for (name, value) in entry.values() {
            write_value(name, &value)?;
        }
        Ok(())
    }

    fn leave(&self) -> io::Result<()> {
        let gone = |error: io::Error| match error.kind() {
            io::ErrorKind::NotFound => Ok(()),
            _ => Err(error),
        };
        let mut done = shortcut().and_then(fs::remove_file).or_else(gone);
        for key in traces().iter().map(String::as_str).chain([KEY]) {
            // The others go all the same.
            let removed = remove_key(key);
            done = done.and(removed);
        }
        done
    }
}

/// Removes the file of this program, which calls it last: a program cannot remove its own file. The
/// command processor of Windows does it, and tries for some seconds.
pub fn remove_later(program: &Path) {
    let once = "ping -n 2 127.0.0.1 & del /f /q \"%LEMONADE_LEFT%\"";
    let line = format!("/d /c \"{}\"", [once; 5].join(" & "));
    let windows = PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()));
    let _ = Command::new(windows.join("System32").join("cmd.exe"))
        .raw_arg(line)
        .env("LEMONADE_LEFT", program)
        .current_dir(windows)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn();
}
