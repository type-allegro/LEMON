//! Installing and removing, step by step (docs/desktop.md sections 18.3 and 18.4).
use crate::{
    entry::{Entry, PROGRAM, UNINSTALL},
    folders::{self, Beside, Places},
    pack::Pack,
};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process,
};

/// The part of the progress that checking the archive takes; unpacking it takes the rest.
const CHECKED: f64 = 0.15;

/// What the steps need of Windows.
pub trait System {
    /// Asks an open LEMON to close, and waits until it has.
    fn quit(&self, program: &Path);
    /// Stops the background program of the data folder. False when it goes on.
    fn stop_host(&self, host: &Path, records: &Path) -> bool;
    /// Takes LEMON out of the settings of every agent. `None` when that is done, else what the
    /// program said, one line for each file that could not be cleaned.
    fn disconnect(&self, program: &Path) -> Option<Vec<String>>;
    /// Writes the entry of the Start menu and that of the installed apps.
    fn enter(&self, entry: &Entry) -> io::Result<()>;
    /// Removes both.
    fn leave(&self) -> io::Result<()>;
}

/// Why nothing was done.
#[derive(Debug)]
pub enum Problem {
    /// The setup program is not as it was built.
    Damaged,
    /// LEMON is open, or a file of it is in use.
    InUse(PathBuf),
    /// The background program does not stop.
    Host,
    /// The folder is there and is not LEMON's.
    Foreign(PathBuf),
    /// There is no installed LEMON.
    Missing(PathBuf),
    Failed(PathBuf, io::Error),
    /// The person cancelled.
    Cancelled,
}

impl Problem {
    /// The exit code of the program. 0 is done, 2 is removed with something left behind, 6 are wrong
    /// arguments.
    pub fn code(&self) -> i32 {
        match self {
            Self::Failed(..) => 1,
            Self::Damaged => 3,
            Self::InUse(_) | Self::Host => 4,
            Self::Foreign(_) | Self::Missing(_) => 5,
            Self::Cancelled => 7,
        }
    }
}

pub const LEFT: i32 = 2;
pub const ARGUMENTS: i32 = 6;

/// Installs the archive of `pack`. `told` gets how much is done and says whether to go on.
pub fn install(
    pack: &mut Pack,
    places: &Places,
    system: &impl System,
    told: &mut dyn FnMut(f64) -> bool,
) -> Result<Entry, Problem> {
    let target = &places.target;
    if target.exists() && !folders::is_ours(target) {
        return Err(Problem::Foreign(target.clone()));
    }
    let mut cancelled = false;
    let mut watch = |done: f64| {
        cancelled = !told(done);
        !cancelled
    };
    let made = make(pack, places, &mut watch);
    let beside = match made {
        Err(_) if cancelled => return Err(Problem::Cancelled),
        made => made?,
    };
    // From here on nothing is waited for but LEMON itself.
    close(places, None, system)?;
    let replaced = beside.replace().map_err(|error| match error.kind() {
        // Another program holds a file or the folder itself.
        io::ErrorKind::PermissionDenied | io::ErrorKind::ResourceBusy => {
            Problem::InUse(target.clone())
        }
        _ => Problem::Failed(target.clone(), error),
    })?;
    match enter(target, system) {
        Ok(entry) => {
            replaced.finish();
            Ok(entry)
        }
        Err(error) => {
            // The entries become those of the version that is there again, or go.
            let _ = match replaced.undo() {
                Ok(true) => enter(target, system).map(drop),
                _ => system.leave(),
            };
            Err(Problem::Failed(target.clone(), error))
        }
    }
}

/// Tells Windows about the version in `folder`.
fn enter(folder: &Path, system: &impl System) -> io::Result<Entry> {
    let entry = Entry::read(folder).map_err(io::Error::other)?;
    system.enter(&entry)?;
    Ok(entry)
}

/// Makes the new version beside the installed one.
fn make(
    pack: &mut Pack,
    places: &Places,
    told: &mut dyn FnMut(f64) -> bool,
) -> Result<Beside, Problem> {
    if !pack
        .whole(&mut |done| told(done * CHECKED))
        .map_err(|_| Problem::Damaged)?
    {
        return Err(Problem::Damaged);
    }
    let failed = |error| Problem::Failed(places.programs.clone(), error);
    let beside = Beside::make(places).map_err(failed)?;
    pack.unpack(&beside.folder, &mut |done| {
        told(CHECKED + done * (1.0 - CHECKED))
    })
    .and_then(|()| pack.write_program(&beside.folder.join(UNINSTALL)))
    .map_err(failed)?;
    if !folders::is_ours(&beside.folder) {
        return Err(Problem::Damaged);
    }
    Ok(beside)
}

/// Closes an installed LEMON that is open.
fn close(places: &Places, own: Option<&Path>, system: &impl System) -> Result<(), Problem> {
    if folders::busy(&places.target, own).is_none() {
        return Ok(());
    }
    system.quit(&places.target.join(PROGRAM));
    folders::in_use(&places.target, own).map_or(Ok(()), |file| Err(Problem::InUse(file)))
}

/// What became of the records.
#[derive(Debug, PartialEq, Eq)]
pub enum Records {
    None,
    Kept(PathBuf),
    Removed,
    /// Not a folder of LEMON, so it was left alone.
    Foreign(PathBuf),
}

/// LEMON is removed.
#[derive(Debug, PartialEq, Eq)]
pub struct Removed {
    /// The agents that could not be disconnected: the lines that say where LEMON is still named.
    pub named: Option<Vec<String>>,
    /// Folders and entries that could not be removed.
    pub left: Vec<PathBuf>,
    pub records: Records,
    /// Where the file of this program is now. It goes when the program has ended.
    pub program: Option<PathBuf>,
}

impl Removed {
    pub fn code(&self) -> i32 {
        let clean = self.named.is_none() && self.left.is_empty();
        if clean && !matches!(self.records, Records::Foreign(_)) {
            0
        } else {
            LEFT
        }
    }
}

/// Removes the installed LEMON. `own` is the file of this program, which is in the folder.
pub fn remove(
    places: &Places,
    own: &Path,
    with_data: bool,
    system: &impl System,
) -> Result<Removed, Problem> {
    let target = &places.target;
    if !folders::is_ours(target) {
        return Err(Problem::Missing(target.clone()));
    }
    close(places, Some(own), system)?;
    let host = target
        .join("resources")
        .join("bin")
        .join("lemonade-host.exe");
    if places.records.is_dir() && !system.stop_host(&host, &places.records) {
        return Err(Problem::Host);
    }

    let named = system.disconnect(&target.join(PROGRAM)).map(|lines| {
        // A program that could not run said nothing: the files themselves tell.
        if lines.is_empty() {
            naming(&places.home)
        } else {
            lines
        }
    });
    let mut left = Vec::new();
    if system.leave().is_err() {
        left.push(PathBuf::from(crate::entry::KEY));
    }
    let made = folders::made_folders(target);
    // Windows keeps the file of a program that runs, but lets it change its place.
    let name = format!("lemonade-uninstall-{}.exe", process::id());
    let program = [places.temp.clone(), places.programs.clone()]
        .map(|folder| folder.join(&name))
        .into_iter()
        .find(|path| own.starts_with(target) && fs::rename(own, path).is_ok());
    left.extend(folders::remove_program(places));
    let records = match () {
        () if !places.records.exists() => Records::None,
        () if !with_data => Records::Kept(places.records.clone()),
        () if !places.records_are_ours() => Records::Foreign(places.records.clone()),
        () => {
            left.extend(folders::remove(&places.records));
            Records::Removed
        }
    };
    // Only empty ones go.
    for folder in made {
        let _ = fs::remove_dir(folder);
    }
    Ok(Removed {
        named,
        left,
        records,
        program,
    })
}

/// The settings files of the agents that name LEMON's program.
fn naming(home: &Path) -> Vec<String> {
    let folder = |variable: &str, name: &str| {
        env::var_os(variable).map_or_else(|| home.join(name), PathBuf::from)
    };
    let claude = folder("CLAUDE_CONFIG_DIR", ".claude");
    let codex = folder("CODEX_HOME", ".codex");
    let cursor = home.join(".cursor");
    let files = [
        claude.join("settings.json"),
        claude.join(".claude.json"),
        home.join(".claude.json"),
        codex.join("hooks.json"),
        codex.join("config.toml"),
        cursor.join("hooks.json"),
        cursor.join("mcp.json"),
    ];
    let names = |file: &&PathBuf| {
        let text = fs::read(file).unwrap_or_default();
        String::from_utf8_lossy(&text).contains("lemonade-host")
    };
    files
        .iter()
        .filter(names)
        .map(|file| file.display().to_string())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pack::tests::{Temp, archive, ending};
    use std::cell::{Cell, RefCell};

    /// Writes down what it is asked for.
    #[derive(Default)]
    struct Fake {
        calls: RefCell<Vec<String>>,
        no_entry: Cell<bool>,
        host_goes_on: bool,
        still_named: Option<Vec<String>>,
    }

    impl Fake {
        fn call(&self, text: impl Into<String>) {
            self.calls.borrow_mut().push(text.into());
        }
    }

    impl System for Fake {
        fn quit(&self, _: &Path) {
            self.call("quit");
        }
        fn stop_host(&self, host: &Path, _: &Path) -> bool {
            self.call(format!("stop {}", host.is_file()));
            !self.host_goes_on
        }
        fn disconnect(&self, program: &Path) -> Option<Vec<String>> {
            self.call(format!("disconnect {}", program.is_file()));
            self.still_named.clone()
        }
        fn enter(&self, entry: &Entry) -> io::Result<()> {
            self.call(format!("enter {}", entry.version));
            if self.no_entry.get() {
                Err(io::Error::other("no"))
            } else {
                Ok(())
            }
        }
        fn leave(&self) -> io::Result<()> {
            self.call("leave");
            Ok(())
        }
    }

    struct Computer {
        temp: Temp,
        places: Places,
        system: Fake,
    }

    impl Computer {
        fn new(name: &str) -> Self {
            let temp = Temp::new(name);
            let home = temp.0.join("홍 길동");
            let local = home.join("AppData").join("Local");
            fs::create_dir_all(&local).unwrap();
            let programs = local.join("Programs");
            let places = Places {
                target: programs.join("lemonade"),
                programs,
                records: local.join("lemonade"),
                home,
                temp: temp.0.clone(),
            };
            Self {
                temp,
                places,
                system: Fake::default(),
            }
        }

        fn setup(&self, version: &str) -> Pack {
            let about = format!(r#"{{ "version": "{version}", "bytes": 2048 }}"#);
            let packed = archive(&[
                ("lemonade-build.json", &about),
                ("lemonade-app.exe", version),
                ("resources/bin/lemonade-host.exe", version),
            ]);
            self.pack(&ending(&packed, version))
        }

        fn pack(&self, end: &[u8]) -> Pack {
            let path = self.temp.0.join("setup.exe");
            fs::write(&path, [b"MZ setup", end].concat()).unwrap();
            Pack::open(&path).unwrap().unwrap()
        }

        fn install(&self, version: &str) -> Result<Entry, Problem> {
            install(
                &mut self.setup(version),
                &self.places,
                &self.system,
                &mut |_| true,
            )
        }

        fn remove(&self, with_data: bool) -> Result<Removed, Problem> {
            let own = self.places.target.join(UNINSTALL);
            let mut removed = remove(&self.places, &own, with_data, &self.system)?;
            // Its own file goes last, as the program does it at its end.
            fs::remove_file(removed.program.take().unwrap()).unwrap();
            Ok(removed)
        }

        fn installed(&self) -> Option<String> {
            fs::read_to_string(self.places.target.join(PROGRAM)).ok()
        }

        /// The folder of the person has nothing but what Windows made.
        fn untouched(&self) -> bool {
            let local = self.places.programs.parent().unwrap();
            fs::read_dir(local).unwrap().next().is_none()
        }

        fn calls(&self) -> Vec<String> {
            self.system.calls.take()
        }
    }

    #[test]
    fn installing_replacing_and_removing_leave_nothing_behind() {
        let computer = Computer::new("job");
        assert_eq!(computer.install("1.0.0").unwrap().version, "1.0.0");
        assert_eq!(computer.installed().as_deref(), Some("1.0.0"));
        let uninstall = computer.places.target.join(UNINSTALL);
        assert_eq!(fs::read(uninstall).unwrap(), b"MZ setup");
        computer.install("1.1.0").unwrap();
        assert_eq!(computer.installed().as_deref(), Some("1.1.0"));
        assert_eq!(computer.calls(), ["enter 1.0.0", "enter 1.1.0"]);
        let removed = computer.remove(false).unwrap();
        let clean = Removed {
            named: None,
            left: vec![],
            records: Records::None,
            program: None,
        };
        assert_eq!((removed.code(), removed), (0, clean));
        // The agents are disconnected while the program is still there.
        assert_eq!(computer.calls(), ["disconnect true", "leave"]);
        assert!(computer.untouched());
    }

    #[test]
    fn a_damaged_archive_changes_nothing() {
        let computer = Computer::new("damaged-job");
        computer.install("1.0.0").unwrap();
        computer.calls();
        let mut end = ending(&archive(&[("lemonade-build.json", "{}")]), "2.0.0");
        end[30] ^= 1;
        let mut pack = computer.pack(&end);
        let problem = install(&mut pack, &computer.places, &computer.system, &mut |_| true);
        assert_eq!(problem.unwrap_err().code(), 3);
        assert_eq!(computer.installed().as_deref(), Some("1.0.0"));
        assert_eq!(computer.calls(), [""; 0]);
    }

    #[test]
    fn cancelling_and_a_failing_entry_bring_back_what_was_there() {
        let computer = Computer::new("back");
        let mut pack = computer.setup("1.0.0");
        let problem = install(&mut pack, &computer.places, &computer.system, &mut |done| {
            done < 0.5
        });
        assert_eq!(problem.unwrap_err().code(), 7);
        computer.system.no_entry.set(true);
        assert_eq!(computer.install("1.0.0").unwrap_err().code(), 1);
        assert_eq!(computer.installed(), None);
        assert_eq!(computer.calls(), ["enter 1.0.0", "leave"]);
        computer.system.no_entry.set(false);
        computer.install("1.0.0").unwrap();
        computer.system.no_entry.set(true);
        assert_eq!(computer.install("1.1.0").unwrap_err().code(), 1);
        assert_eq!(computer.installed().as_deref(), Some("1.0.0"));
        assert_eq!(
            computer.calls(),
            ["enter 1.0.0", "enter 1.1.0", "enter 1.0.0"]
        );
    }

    #[test]
    fn the_folder_of_somebody_else_is_left_alone() {
        let computer = Computer::new("foreign");
        fs::create_dir_all(&computer.places.target).unwrap();
        fs::write(computer.places.target.join("mine.txt"), "x").unwrap();
        assert_eq!(computer.install("1.0.0").unwrap_err().code(), 5);
        assert_eq!(computer.remove(true).unwrap_err().code(), 5);
        assert!(computer.places.target.join("mine.txt").is_file());
    }

    #[test]
    fn the_records_go_only_when_the_person_wants_it() {
        let computer = Computer::new("records-job");
        let records = computer.places.records.clone();
        fs::create_dir_all(records.join("app")).unwrap();
        computer.install("1.0.0").unwrap();
        let removed = computer.remove(false).unwrap();
        assert_eq!(removed.records, Records::Kept(records.clone()));
        assert!(records.join("app").is_dir());
        computer.install("1.0.0").unwrap();
        computer.calls();
        assert_eq!(computer.remove(true).unwrap().records, Records::Removed);
        assert_eq!(computer.calls(), ["stop true", "disconnect true", "leave"]);
        assert!(computer.untouched());
    }

    #[test]
    fn a_host_that_goes_on_keeps_everything() {
        let mut computer = Computer::new("host-job");
        fs::create_dir_all(computer.places.records.join("app")).unwrap();
        computer.install("1.0.0").unwrap();
        computer.system.host_goes_on = true;
        assert_eq!(computer.remove(true).unwrap_err().code(), 4);
        assert_eq!(computer.installed().as_deref(), Some("1.0.0"));
        assert!(computer.places.records.is_dir());
    }

    #[test]
    fn an_agent_that_cannot_be_disconnected_is_named_and_the_rest_goes() {
        let mut computer = Computer::new("named");
        computer.install("1.0.0").unwrap();
        let line = "~/.codex/hooks.json: cannot be written".to_owned();
        computer.system.still_named = Some(vec![line.clone()]);
        let removed = computer.remove(false).unwrap();
        assert_eq!((removed.code(), removed.named), (2, Some(vec![line])));
        assert_eq!(computer.installed(), None);
        // A program that cannot run says nothing. The settings files are looked at instead.
        computer.install("1.0.0").unwrap();
        computer.system.still_named = Some(vec![]);
        let settings = computer.places.home.join(".cursor").join("hooks.json");
        fs::create_dir_all(settings.parent().unwrap()).unwrap();
        fs::write(&settings, "C:/x/lemonade-host.exe hook cursor").unwrap();
        let named = computer.remove(false).unwrap().named.unwrap();
        assert_eq!(named, [settings.display().to_string()]);
    }
}
