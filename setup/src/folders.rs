//! The installed folder: replacing it in one step and removing it (docs/desktop.md sections 18.2 to
//! 18.4). The new version is made beside the installed one, then the names change.
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process, thread,
    time::Duration,
};

const NAME: &str = "lemonade";
/// The list that the package has of itself. A folder without it is not LEMON's.
pub const BUILD_FILE: &str = "lemonade-build.json";
/// The folders that installing made, one per line. Removing takes them away when they are empty.
const MADE_FILE: &str = "made-folders.txt";
/// A scanner looks at new programs for a moment, and a program that ends holds its files as long.
const TRIES: usize = 15;
const BETWEEN: Duration = Duration::from_millis(200);

/// Where LEMON is on this computer.
#[derive(Debug, Clone)]
pub struct Places {
    /// `%LOCALAPPDATA%\Programs`
    pub programs: PathBuf,
    /// The installed folder.
    pub target: PathBuf,
    /// The data folder of section 2.2.
    pub records: PathBuf,
    /// The folder of the person.
    pub home: PathBuf,
    /// Where files stand for a short time.
    pub temp: PathBuf,
}

impl Places {
    /// From the environment, as the host finds its data folder (host/src/place.rs).
    pub fn find() -> Option<Self> {
        Self::with(|name| env::var_os(name).map(PathBuf::from))
    }

    fn with(get: impl Fn(&str) -> Option<PathBuf>) -> Option<Self> {
        let folder = |name| get(name).filter(|path| path.is_absolute());
        let home = folder("USERPROFILE")?;
        let local = folder("LOCALAPPDATA").unwrap_or_else(|| home.join("AppData").join("Local"));
        let programs = local.join("Programs");
        Some(Self {
            target: programs.join(NAME),
            programs,
            records: folder("LEMONADE_ROOT").unwrap_or_else(|| local.join(NAME)),
            home,
            temp: env::temp_dir(),
        })
    }

    /// The same with the folder that a program lies in as the installed one, when it is.
    pub fn around(self, program: &Path) -> Option<Self> {
        let target = program.parent().filter(|folder| is_ours(folder))?;
        Some(Self {
            programs: target.parent()?.to_owned(),
            target: target.to_owned(),
            ..self
        })
    }

    /// The records are in a folder that LEMON made: nobody loses another one by a wrong
    /// `LEMONADE_ROOT`.
    pub fn records_are_ours(&self) -> bool {
        let real = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
        let records = real(&self.records);
        !real(&self.home).starts_with(&records)
            && !real(&self.programs).starts_with(&records)
            && (records.join("app").is_dir() || records.join("bin").join("version").is_file())
    }
}

pub fn is_ours(folder: &Path) -> bool {
    folder.join(BUILD_FILE).is_file()
}

/// `folder` and those above it that are not there yet, the innermost first.
fn missing(folder: &Path) -> Vec<PathBuf> {
    let folders = folder.ancestors().take_while(|path| !path.exists());
    folders.map(Path::to_owned).collect()
}

/// The new version while it is made beside the installed one. Dropped, it goes.
#[derive(Debug)]
pub struct Beside {
    pub folder: PathBuf,
    target: PathBuf,
    old: PathBuf,
}

impl Beside {
    /// An empty folder beside the installed one, with the list of the folders this makes. What an
    /// installation that was cut off left behind goes first.
    pub fn make(places: &Places) -> io::Result<Self> {
        let Places {
            programs, target, ..
        } = places;
        let mut made = made_folders(target);
        made.extend(missing(programs));
        fs::create_dir_all(programs)?;
        restore(programs, target);
        let beside = Self {
            folder: programs.join(format!("{NAME}.new-{}", process::id())),
            target: target.clone(),
            old: programs.join(format!("{NAME}.old-{}", process::id())),
        };
        fs::create_dir(&beside.folder)?;
        let lines: String = made
            .iter()
            .map(|path| format!("{}\n", path.display()))
            .collect();
        fs::write(beside.folder.join(MADE_FILE), lines)?;
        Ok(beside)
    }

    /// Changes the names. When that fails the installed version is as it was.
    pub fn replace(self) -> io::Result<Replaced> {
        let installed = self.target.exists();
        if installed {
            rename(&self.target, &self.old)?;
        }
        if let Err(error) = rename(&self.folder, &self.target) {
            if installed {
                rename(&self.old, &self.target)?;
            }
            return Err(error);
        }
        Ok(Replaced {
            beside: self,
            installed,
        })
    }
}

impl Drop for Beside {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
    }
}

/// The new version in its place, with the old one still there.
#[derive(Debug)]
pub struct Replaced {
    beside: Beside,
    installed: bool,
}

impl Replaced {
    /// Puts the old version back. Says whether there was one.
    pub fn undo(self) -> io::Result<bool> {
        rename(&self.beside.target, &self.beside.folder)?;
        if self.installed {
            rename(&self.beside.old, &self.beside.target)?;
        }
        Ok(self.installed)
    }

    /// Removes the old version. What cannot be removed goes with the next installation.
    pub fn finish(self) {
        let _ = fs::remove_dir_all(&self.beside.old);
    }
}

/// The installed version comes back when an installation was cut off between its two steps, and
/// the folders of such an installation go.
fn restore(programs: &Path, target: &Path) {
    let left = |kind: &str| {
        let prefix = format!("{NAME}.{kind}-");
        let entries = fs::read_dir(programs).into_iter().flatten().flatten();
        entries
            .filter(move |entry| entry.file_name().to_string_lossy().starts_with(&prefix))
            .map(|entry| entry.path())
            .collect::<Vec<_>>()
    };
    for old in left("old") {
        if target.exists() || !is_ours(&old) || fs::rename(&old, target).is_err() {
            let _ = fs::remove_dir_all(&old);
        }
    }
    for new in left("new") {
        let _ = fs::remove_dir_all(&new);
    }
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    for _ in 1..TRIES {
        match fs::rename(from, to) {
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied || is_sharing(&error) => {
                thread::sleep(BETWEEN);
            }
            done => return done,
        }
    }
    fs::rename(from, to)
}

/// Whether Windows says that a program has the file open.
fn is_sharing(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33))
}

/// A program or a library of `folder` that runs now. Only Windows keeps files that are in use.
/// `besides` is a program that may run: this one.
pub fn in_use(folder: &Path, besides: Option<&Path>) -> Option<PathBuf> {
    for _ in 1..TRIES {
        busy(folder, besides)?;
        thread::sleep(BETWEEN);
    }
    busy(folder, besides)
}

/// One look, without waiting for programs that are about to end.
pub fn busy(folder: &Path, besides: Option<&Path>) -> Option<PathBuf> {
    let mut folders = vec![folder.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                folders.push(path);
            } else if besides != Some(path.as_path()) && is_program(&path) && runs(&path) {
                return Some(path);
            }
        }
    }
    None
}

fn is_program(path: &Path) -> bool {
    let ending = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    ending == "exe" || ending == "dll"
}

#[cfg(windows)]
fn runs(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    let opened = fs::OpenOptions::new().write(true).share_mode(0).open(path);
    opened.is_err_and(|error| error.kind() != io::ErrorKind::NotFound)
}

#[cfg(not(windows))]
fn runs(_path: &Path) -> bool {
    false
}

/// The folders that installing made, the innermost first.
pub fn made_folders(target: &Path) -> Vec<PathBuf> {
    let lines = fs::read_to_string(target.join(MADE_FILE)).unwrap_or_default();
    lines
        .lines()
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .collect()
}

/// Removes the installed folder. Under another name first, so that no half of a program stays
/// where LEMON is started. Says what is left of it.
pub fn remove_program(places: &Places) -> Vec<PathBuf> {
    let old = places
        .programs
        .join(format!("{NAME}.old-{}", process::id()));
    let folder = if rename(&places.target, &old).is_ok() {
        old
    } else {
        places.target.clone()
    };
    remove(&folder)
}

/// Removes a folder with everything in it. Says what is left of it: Windows keeps the file of a
/// program that runs, and then nothing but that file stays.
pub fn remove(folder: &Path) -> Vec<PathBuf> {
    let mut left = Vec::new();
    for _ in 0..TRIES {
        left = clear(folder);
        if left.is_empty() {
            return left;
        }
        thread::sleep(BETWEEN);
    }
    // Of a long list the folder says enough.
    if left.len() > 5 {
        left = vec![folder.to_owned()];
    }
    left
}

/// Removes all that can be removed below `folder`, and the folder when nothing is left in it.
fn clear(folder: &Path) -> Vec<PathBuf> {
    if fs::remove_dir_all(folder).is_ok() || !folder.exists() {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(folder) else {
        return vec![folder.to_owned()];
    };
    let mut left = Vec::new();
    for path in entries.flatten().map(|entry| entry.path()) {
        // A link goes itself. What it leads to is not LEMON's.
        if path.symlink_metadata().is_ok_and(|it| it.is_dir()) {
            left.extend(clear(&path));
        } else if fs::remove_file(&path).is_err()
            && fs::remove_dir(&path).is_err()
            && path.symlink_metadata().is_ok()
        {
            left.push(path);
        }
    }
    if left.is_empty() && fs::remove_dir(folder).is_err() && folder.exists() {
        left.push(folder.to_owned());
    }
    left
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pack::tests::Temp;

    fn places(temp: &Temp) -> Places {
        let home = temp.0.join("홍 길동");
        fs::create_dir_all(&home).unwrap();
        let get = |name: &str| (name == "USERPROFILE").then(|| home.clone());
        Places::with(get).unwrap()
    }

    fn version(folder: &Path) -> String {
        fs::read_to_string(folder.join(BUILD_FILE)).unwrap()
    }

    fn install(places: &Places, text: &str) -> io::Result<Replaced> {
        let beside = Beside::make(places)?;
        fs::write(beside.folder.join(BUILD_FILE), text)?;
        beside.replace()
    }

    /// Every name below `folder`.
    fn names(folder: &Path) -> Vec<String> {
        let mut found: Vec<String> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        found.sort();
        found
    }

    #[test]
    fn the_places_come_from_the_environment() {
        let root = env::temp_dir();
        let get = |name: &str| match name {
            "USERPROFILE" => Some(root.join("me")),
            "LOCALAPPDATA" => Some(root.join("local")),
            "LEMONADE_ROOT" => Some(PathBuf::from("relative")),
            _ => None,
        };
        let places = Places::with(get).unwrap();
        assert_eq!(places.target, root.join("local/Programs/lemonade"));
        assert_eq!(places.records, root.join("local/lemonade"));
        assert!(Places::with(|_| None).is_none());
    }

    #[test]
    fn a_version_takes_the_place_of_another_in_one_step() {
        let temp = Temp::new("replace");
        let places = places(&temp);
        install(&places, "one").unwrap().finish();
        assert_eq!(version(&places.target), "one");
        let second = install(&places, "two").unwrap();
        assert_eq!(version(&places.target), "two");
        second.finish();
        assert_eq!(names(&places.programs), ["lemonade"]);
        // The folders that the first installation made are still known.
        assert_eq!(made_folders(&places.target).first(), Some(&places.programs));
    }

    #[test]
    fn undoing_brings_the_old_version_back_and_leaves_nothing_new() {
        let temp = Temp::new("undo");
        let places = places(&temp);
        assert!(!install(&places, "one").unwrap().undo().unwrap());
        assert_eq!(names(&places.programs), [""; 0]);
        install(&places, "one").unwrap().finish();
        assert!(install(&places, "two").unwrap().undo().unwrap());
        assert_eq!(version(&places.target), "one");
        assert_eq!(names(&places.programs), ["lemonade"]);
    }

    #[test]
    fn a_new_version_that_is_given_up_goes() {
        let temp = Temp::new("given-up");
        let places = places(&temp);
        drop(Beside::make(&places).unwrap());
        assert_eq!(names(&places.programs), [""; 0]);
    }

    #[test]
    fn what_was_cut_off_is_repaired_by_the_next_installation() {
        let temp = Temp::new("cut-off");
        let places = places(&temp);
        install(&places, "one").unwrap().finish();
        // Cut off between the two steps: the old version has its other name, the new one its first.
        fs::rename(&places.target, places.programs.join("lemonade.old-1")).unwrap();
        fs::create_dir(places.programs.join("lemonade.new-1")).unwrap();
        let beside = Beside::make(&places).unwrap();
        assert_eq!(version(&places.target), "one");
        drop(beside);
        assert_eq!(names(&places.programs), ["lemonade"]);
    }

    #[test]
    fn records_are_removed_only_from_a_folder_of_lemon() {
        let temp = Temp::new("records");
        let mut places = places(&temp);
        fs::create_dir_all(&places.records).unwrap();
        assert!(!places.records_are_ours());
        fs::create_dir(places.records.join("app")).unwrap();
        assert!(places.records_are_ours());
        fs::create_dir(places.home.join("app")).unwrap();
        places.records = places.home.clone();
        assert!(!places.records_are_ours());
        places.records = temp.0.clone();
        assert!(!places.records_are_ours());
    }

    #[test]
    fn a_removed_program_leaves_no_folder() {
        let temp = Temp::new("remove");
        let places = places(&temp);
        install(&places, "one").unwrap().finish();
        assert!(remove_program(&places).is_empty());
        assert_eq!(names(&places.programs), [""; 0]);
    }

    /// Keeps a file from being removed, as Windows does it with a program that runs.
    #[cfg(windows)]
    fn held(file: &Path) -> impl Sized {
        use std::os::windows::fs::OpenOptionsExt;
        let mut open = fs::OpenOptions::new();
        open.read(true).share_mode(0).open(file).unwrap()
    }

    #[cfg(unix)]
    fn held(file: &Path) -> impl Sized {
        use std::os::unix::fs::PermissionsExt;
        struct Folder(PathBuf);
        impl Folder {
            fn allow(&self, mode: u32) -> io::Result<()> {
                fs::set_permissions(&self.0, fs::Permissions::from_mode(mode))
            }
        }
        impl Drop for Folder {
            fn drop(&mut self) {
                let _ = self.allow(0o755);
            }
        }
        let folder = Folder(file.parent().unwrap().to_owned());
        folder.allow(0o555).unwrap();
        folder
    }

    /// An open conversation runs the host as its MCP server, from the folder of the records.
    #[test]
    fn a_file_that_is_held_is_all_that_stays_of_the_records() {
        let temp = Temp::new("held");
        let records = temp.0.join("records");
        for name in ["app", "bin", "store/projects"] {
            fs::create_dir_all(records.join(name)).unwrap();
            fs::write(records.join(name).join("file"), "x").unwrap();
        }
        fs::write(records.join("journal.sqlite"), "x").unwrap();
        let file = records.join("bin").join("file");
        let hold = held(&file);
        assert_eq!(remove(&records), std::slice::from_ref(&file));
        assert_eq!(names(&records), ["bin"]);
        drop(hold);
        assert!(remove(&records).is_empty());
        assert!(!records.exists());
    }
}
