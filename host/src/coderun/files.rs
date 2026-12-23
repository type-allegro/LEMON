//! One file of the main checkout as an approval finds it, writes it and puts it back
//! (docs/extension.md section 14.5): its bytes with its mode, a symbolic link with its target, or
//! no file at all. A write replaces the file in one step, so that a write that fails leaves the
//! file as it was, and it reads the file once more right before that step, so that what somebody
//! saved meanwhile stays.
use super::{
    held::{self, LONG, MayPass, ONCE, again},
    names::Names,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

/// What stands at a path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Content {
    Missing,
    File {
        bytes: Vec<u8>,
        /// The permission bits, where the system has them.
        mode: Option<u32>,
    },
    /// A symbolic link: the bytes of its target.
    Link(Vec<u8>),
}

impl Content {
    /// The bytes git keeps of it, `None` without a file.
    pub fn bytes(&self) -> Option<&[u8]> {
        match self {
            Content::Missing => None,
            Content::File { bytes, .. } | Content::Link(bytes) => Some(bytes),
        }
    }

    pub fn into_bytes(self) -> Option<Vec<u8>> {
        match self {
            Content::Missing => None,
            Content::File { bytes, .. } | Content::Link(bytes) => Some(bytes),
        }
    }

    /// Whether both hold the same: the modes count only when both are known.
    pub fn same(&self, other: &Content) -> bool {
        match (self, other) {
            (Content::File { mode: Some(m), .. }, Content::File { mode: Some(n), .. })
                if m != n =>
            {
                false
            }
            _ => self.is().like(other.is()) && self.bytes() == other.bytes(),
        }
    }

    /// Whether both are the same to git, which knows of a mode only whether a file can be run.
    pub fn alike(&self, other: &Content) -> bool {
        let runs = match (self.runs(), other.runs()) {
            (Some(a), Some(b)) => a == b,
            _ => true,
        };
        runs && self.is().like(other.is()) && self.bytes() == other.bytes()
    }

    /// The word for its kind, as `Kinds` has it.
    pub fn word(&self) -> Option<&'static str> {
        match self {
            Content::Missing => None,
            Content::Link(_) => Some("link"),
            Content::File { .. } if self.runs() == Some(true) => Some("program"),
            Content::File { .. } => Some("file"),
        }
    }

    pub fn is(&self) -> Is {
        match self {
            Content::Missing => Is::Missing,
            Content::File { .. } => Is::File,
            Content::Link(_) => Is::Link,
        }
    }

    /// Whether its owner can run it, `None` where that is not known.
    pub fn runs(&self) -> Option<bool> {
        match self {
            Content::File { mode, .. } => mode.map(|mode| mode & 0o100 != 0),
            _ => None,
        }
    }
}

/// The kind of what stands at a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Is {
    Missing,
    File,
    Link,
}

impl Is {
    /// Whether two paths can hold the same by their kinds. Without symbolic links a checkout holds a
    /// file with the target as its text (`link`), so there only the bytes tell.
    pub fn like(self, other: Is) -> bool {
        self == other || (cfg!(not(unix)) && self != Is::Missing && other != Is::Missing)
    }
}

/// Why a path does not hold what it was to hold.
#[derive(Debug)]
pub enum Refused {
    /// Something else stands there than the caller had seen: it stays as it is.
    Changed,
    System(io::Error),
}

impl From<io::Error> for Refused {
    fn from(e: io::Error) -> Refused {
        Refused::System(e)
    }
}

impl MayPass for Refused {
    fn held(&self) -> bool {
        matches!(self, Refused::System(e) if held::held(e))
    }
}

/// How a path is written.
pub struct Way<'a> {
    /// The name of the file made beside it first (`temp_name`).
    pub temp: &'a str,
    /// How often it is tried while another program holds the file (`held`).
    pub tries: usize,
    /// The files written together, where some differ only in case (`names`).
    pub names: Option<&'a Names>,
    /// Refuses when what stands there is no longer what the caller saw. It is asked right before
    /// every try.
    pub still: &'a dyn Fn(&Content) -> Result<(), Refused>,
}

impl Way<'_> {
    fn look(&self, path: &Path) -> io::Result<Content> {
        match self.names {
            Some(names) => names.read(path, ONCE),
            None => read(path),
        }
    }
}

#[cfg(unix)]
fn mode_of(meta: &fs::Metadata) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    Some(meta.permissions().mode() & 0o7777)
}

#[cfg(not(unix))]
fn mode_of(_meta: &fs::Metadata) -> Option<u32> {
    None
}

/// `mode` with the bits to run the file set where it can be read, or taken away.
#[cfg(unix)]
fn runnable(mode: u32, exec: bool) -> u32 {
    if exec {
        mode | ((mode & 0o444) >> 2)
    } else {
        mode & !0o111
    }
}

/// What stands at `path` now. A folder there counts as no file; a file that cannot be read is an
/// error, never a missing one.
pub fn read(path: &Path) -> io::Result<Content> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok(Content::Missing);
        }
        Err(e) => return Err(e),
    };
    if meta.file_type().is_symlink() {
        return Ok(Content::Link(link_bytes(&fs::read_link(path)?)));
    }
    if meta.is_dir() {
        return Ok(Content::Missing);
    }
    Ok(Content::File {
        bytes: fs::read(path)?,
        mode: mode_of(&meta),
    })
}

/// `read`, `tries` times while another program holds the file.
pub fn read_held(path: &Path, tries: usize) -> io::Result<Content> {
    again(tries, || read(path))
}

/// The word for what stands at `path` now (`Content::word`), without reading it.
pub fn word_at(path: &Path) -> Option<&'static str> {
    let meta = fs::symlink_metadata(path)
        .ok()
        .filter(|meta| !meta.is_dir())?;
    let runs = mode_of(&meta).is_some_and(|mode| mode & 0o100 != 0);
    Some(match (meta.file_type().is_symlink(), runs) {
        (true, _) => "link",
        (false, true) => "program",
        (false, false) => "file",
    })
}

/// The target of a link as git keeps it.
#[cfg(unix)]
fn link_bytes(target: &Path) -> Vec<u8> {
    use std::os::unix::ffi::OsStrExt;
    target.as_os_str().as_bytes().to_vec()
}

#[cfg(not(unix))]
fn link_bytes(target: &Path) -> Vec<u8> {
    target.to_string_lossy().into_owned().into_bytes()
}

/// How many folders above `path` are not there yet, up to `root`. A file that stands where one is to
/// be does not count as a folder: the approval removes it first.
pub fn missing_folders(root: &Path, path: &Path) -> usize {
    path.ancestors()
        .skip(1)
        .take_while(|dir| *dir != root && !dir.is_dir())
        .count()
}

/// Makes `path` hold `content`. A file without a mode of its own gets the one the system gives new
/// files; `exec` then says whether it can be run, `None` leaves that as it is.
pub fn write(
    path: &Path,
    content: &Content,
    exec: Option<bool>,
    way: &Way<'_>,
) -> Result<(), Refused> {
    let above = path.ancestors().skip(1);
    let made = above.take_while(|dir| !dir.exists()).count();
    let done = match content {
        Content::Missing => return remove(path, way),
        Content::File { bytes, mode } => beside(path, way.temp).and_then(|temp| {
            replace(path, &temp, way, || {
                let mut file = fs::File::create(&temp)?;
                file.write_all(bytes)?;
                set_mode(&file, *mode, exec)?;
                file.sync_all()
            })
        }),
        Content::Link(target) => beside(path, way.temp)
            .and_then(|temp| replace(path, &temp, way, || link(target, &temp))),
    };
    if done.is_err() {
        remove_folders(Path::new(""), path, made);
    }
    done
}

/// Puts the file `from`, a copy of what stood at `path` with `mode`, in its place without writing a
/// new one: the way back on a full disk. It cannot go from one file system to another; then the
/// error says so, and `path` and the copy stay as they are.
pub fn put(from: &Path, path: &Path, mode: Option<u32>, way: &Way<'_>) -> Result<(), Refused> {
    let copy = fs::File::open(from)?;
    set_mode(&copy, mode, None)?;
    drop(copy);
    let above = path.ancestors().skip(1);
    let made = above.take_while(|dir| !dir.exists()).count();
    let done = again(way.tries, || {
        untouched(path, way)?;
        fs::create_dir_all(path.parent().unwrap_or(Path::new(".")))?;
        Ok(fs::rename(from, path)?)
    });
    if done.is_err() {
        remove_folders(Path::new(""), path, made);
    }
    done
}

/// The name of the file an approval makes beside the one it writes. The name of the written file is
/// not part of it: with more to it, a long one would be too long for the system.
pub fn temp_name(run: &str) -> String {
    format!(".lemon-run-{run}")
}

/// Removes what a host that ended inside a write left in the folder of `path`: the file `temp`,
/// and with `old` those of a host that named them by its process.
pub fn sweep(path: &Path, temp: &str, old: bool) {
    let Some(dir) = path.parent() else {
        return;
    };
    let _ = take_away(&dir.join(temp));
    if !old {
        return;
    }
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let pid = name.to_str().and_then(|n| n.strip_prefix(".lemon-run-"));
        if pid.is_some_and(|pid| !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit())) {
            let _ = take_away(&entry.path());
        }
    }
}

/// Removes a file of LEMON's own.
pub fn take_away(path: &Path) -> io::Result<()> {
    again(LONG, || fs::remove_file(path))
}

/// The place of `temp` in the folder of `path`, which is made when it is not there.
fn beside(path: &Path, temp: &str) -> Result<PathBuf, Refused> {
    let dir = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    let temp = dir.join(temp);
    // Left by a host that ended while it wrote.
    let _ = take_away(&temp);
    Ok(temp)
}

/// Makes `temp` and renames it over `path`. Nothing is left of it when either fails.
fn replace(
    path: &Path,
    temp: &Path,
    way: &Way<'_>,
    make: impl FnOnce() -> io::Result<()>,
) -> Result<(), Refused> {
    let done = make().map_err(Refused::from).and_then(|()| {
        again(way.tries, || {
            untouched(path, way)?;
            Ok(fs::rename(temp, path)?)
        })
    });
    if done.is_err() {
        let _ = take_away(temp);
    }
    done
}

fn remove(path: &Path, way: &Way<'_>) -> Result<(), Refused> {
    again(way.tries, || {
        if way.look(path)? == Content::Missing {
            return Ok(());
        }
        untouched(path, way)?;
        Ok(fs::remove_file(path)?)
    })
}

/// The last look at `path` before it changes.
fn untouched(path: &Path, way: &Way<'_>) -> Result<(), Refused> {
    (way.still)(&way.look(path)?)
}

#[cfg(unix)]
fn set_mode(file: &fs::File, mode: Option<u32>, exec: Option<bool>) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    if mode.is_none() && exec.is_none() {
        return Ok(());
    }
    let mode = match mode {
        Some(mode) => mode,
        None => file.metadata()?.permissions().mode() & 0o7777,
    };
    let mode = exec.map_or(mode, |exec| runnable(mode, exec));
    file.set_permissions(fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
#[allow(clippy::unnecessary_wraps)]
fn set_mode(_file: &fs::File, _mode: Option<u32>, _exec: Option<bool>) -> io::Result<()> {
    Ok(())
}

/// Makes the file at `path` one that can be run, or takes that away.
pub fn set_runs(path: &Path, runs: bool) -> io::Result<()> {
    set_mode(&fs::File::open(path)?, None, Some(runs))
}

#[cfg(unix)]
fn link(target: &[u8], at: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    std::os::unix::fs::symlink(std::ffi::OsStr::from_bytes(target), at)
}

/// Without symbolic links a checkout holds a file with the target as its text.
#[cfg(not(unix))]
fn link(target: &[u8], at: &Path) -> io::Result<()> {
    fs::write(at, target)
}

/// Removes the folders above `path` that hold nothing, `most` at most and none from `root` up: git
/// keeps no empty folder, and one LEMON made for a file goes with it.
pub fn remove_folders(root: &Path, path: &Path, most: usize) {
    for dir in path.ancestors().skip(1).take(most) {
        if dir == root {
            return;
        }
        match again(LONG, || fs::remove_dir(dir)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A write that takes whatever stands there.
    const ANY: Way<'static> = Way {
        temp: ".lemon-run-test",
        tries: held::ONCE,
        names: None,
        still: &|_| Ok(()),
    };

    fn only_if(so: bool) -> Result<(), Refused> {
        if so { Ok(()) } else { Err(Refused::Changed) }
    }

    fn file(bytes: &str) -> Content {
        Content::File {
            bytes: bytes.as_bytes().to_vec(),
            mode: None,
        }
    }

    /// Another program holds the file: each try looks at it again, and what somebody saved between two
    /// of them stays.
    #[test]
    fn a_held_file_is_looked_at_before_every_try() {
        let dir = tempfile::tempdir().unwrap();
        let (path, copy) = (dir.path().join("a.txt"), dir.path().join("copy"));
        for (saved, go) in [
            (false, 0),
            (true, 0),
            (false, 1),
            (true, 1),
            (false, 2),
            (true, 2),
        ] {
            fs::write(&path, "one").unwrap();
            fs::write(&copy, "two").unwrap();
            let looks = std::cell::Cell::new(0);
            let still = |now: &Content| {
                only_if(now.same(&file("one")))?;
                looks.set(looks.get() + 1);
                if looks.get() > 3 {
                    return Ok(());
                }
                if saved && looks.get() == 3 {
                    fs::write(&path, "mine").unwrap();
                }
                Err(Refused::System(io::ErrorKind::ResourceBusy.into()))
            };
            let way = Way {
                tries: LONG,
                still: &still,
                ..ANY
            };
            let done = match go {
                0 => write(&path, &file("two"), None, &way),
                1 => write(&path, &Content::Missing, None, &way),
                _ => put(&copy, &path, None, &way),
            };
            let there = fs::read_to_string(&path).ok();
            if saved {
                assert!(matches!(done, Err(Refused::Changed)), "{go}: {done:?}");
                assert_eq!((looks.get(), there.as_deref()), (3, Some("mine")));
            } else {
                done.unwrap();
                let then = (go != 1).then_some("two");
                assert_eq!((looks.get(), there.as_deref()), (4, then));
            }
            assert!(!dir.path().join(ANY.temp).exists());
        }
    }

    /// The scanner itself: a file that is open and shared with nobody.
    #[cfg(windows)]
    #[test]
    fn a_file_a_scanner_opened_is_written_when_it_lets_go() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        let hold = |path: &Path, ms: u64| {
            let mut open = fs::OpenOptions::new();
            let held = open.read(true).share_mode(0).open(path).unwrap();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(ms));
                drop(held);
            })
        };
        // What stands there is known: a file shared with nobody cannot be read either.
        let way = Way { tries: LONG, ..ANY };
        for content in [file("two"), Content::Missing] {
            fs::write(&path, "one").unwrap();
            let scanner = hold(&path, 300);
            write(&path, &content, None, &way).unwrap();
            assert!(read(&path).unwrap().same(&content));
            scanner.join().unwrap();
        }
        fs::write(&path, "one").unwrap();
        let scanner = hold(&path, 300);
        assert!(matches!(
            write(&path, &file("two"), None, &ANY),
            Err(Refused::System(e)) if held::held(&e)
        ));
        scanner.join().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "one");
    }

    #[test]
    fn a_file_is_replaced_and_put_back_with_its_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("new/deep/a.txt");
        assert!(read(&path).unwrap().same(&Content::Missing));
        assert_eq!(missing_folders(root, &path), 2);
        let made = Content::File {
            bytes: b"one".to_vec(),
            mode: None,
        };
        write(&path, &made, None, &ANY).unwrap();
        assert!(read(&path).unwrap().same(&made));
        assert_eq!(missing_folders(root, &path), 0);
        write(&path, &Content::Missing, None, &ANY).unwrap();
        remove_folders(root, &path, usize::MAX);
        assert!(!root.join("new").exists());
        assert!(root.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_keeps_its_mode_and_a_link_its_target() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("run.sh");
        fs::write(&path, "one").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let before = read(&path).unwrap();
        let Content::File { mode, .. } = &before else {
            panic!("{before:?}");
        };
        assert_eq!(*mode, Some(0o640));
        let after = Content::File {
            bytes: b"two".to_vec(),
            mode: Some(0o640),
        };
        write(&path, &after, Some(true), &ANY).unwrap();
        let Content::File { bytes, mode } = read(&path).unwrap() else {
            panic!("no file");
        };
        assert_eq!((&bytes[..], mode), (&b"two"[..], Some(0o750)));
        assert_eq!(runnable(0o640, true), 0o750);
        assert_eq!(runnable(0o750, false), 0o640);
        write(&path, &Content::Link(b"other.sh".to_vec()), None, &ANY).unwrap();
        assert_eq!(read(&path).unwrap(), Content::Link(b"other.sh".to_vec()));
        write(&path, &before, None, &ANY).unwrap();
        assert_eq!(read(&path).unwrap(), before);
    }

    #[test]
    fn what_was_saved_right_before_the_write_stays() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        fs::write(&path, "one").unwrap();
        let before = read(&path).unwrap();
        let two = Content::File {
            bytes: b"two".to_vec(),
            mode: None,
        };
        let copy = dir.path().join("copy");
        fs::write(&copy, "one").unwrap();
        // The person saves the file when everything is ready to take its place.
        for (saved, go) in [
            ("mine", 0),
            ("mine, for the removal", 1),
            ("mine, for the copy", 2),
        ] {
            fs::write(&path, "one").unwrap();
            let still = |now: &Content| {
                assert!(now.same(&before));
                fs::write(&path, saved).unwrap();
                only_if(read(&path).unwrap().same(&before))
            };
            let way = Way {
                tries: LONG,
                still: &still,
                ..ANY
            };
            let done = match go {
                0 => write(&path, &two, None, &way),
                1 => write(&path, &Content::Missing, None, &way),
                _ => put(&copy, &path, None, &way),
            };
            assert!(matches!(done, Err(Refused::Changed)), "{saved}: {done:?}");
            assert_eq!(fs::read_to_string(&path).unwrap(), saved);
        }
        // Also one that is new: nothing stood there.
        let new = dir.path().join("new/b.txt");
        let nothing = |now: &Content| only_if(*now != Content::Missing);
        let way = Way {
            still: &nothing,
            ..ANY
        };
        assert!(matches!(
            write(&new, &two, None, &way),
            Err(Refused::Changed)
        ));
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            2,
            "nothing is left"
        );
        // A file to remove that is gone already is what the caller wants.
        write(&new, &Content::Missing, None, &way).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_kept_copy_takes_its_place_with_its_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let (path, copy) = (dir.path().join("run.sh"), dir.path().join("0"));
        fs::write(&path, "two").unwrap();
        fs::write(&copy, "one").unwrap();
        fs::set_permissions(&copy, fs::Permissions::from_mode(0o600)).unwrap();
        put(&copy, &path, Some(0o755), &ANY).unwrap();
        let program = Content::File {
            bytes: b"one".to_vec(),
            mode: Some(0o755),
        };
        assert_eq!(read(&path).unwrap(), program);
        assert!(!copy.exists());
        assert!(matches!(
            put(&copy, &path, Some(0o755), &ANY),
            Err(Refused::System(_))
        ));
        assert_eq!(read(&path).unwrap(), program);
    }

    /// LEMON's folder is on another file system than the project.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_kept_copy_of_another_file_system_stays_where_it_is() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let Ok(other) = tempfile::tempdir_in("/dev/shm") else {
            return;
        };
        let device = |dir: &Path| fs::metadata(dir).unwrap().dev();
        if device(dir.path()) == device(other.path()) {
            return;
        }
        let (path, copy) = (dir.path().join("a.txt"), other.path().join("0"));
        fs::write(&path, "two").unwrap();
        fs::write(&copy, "one").unwrap();
        for path in [&path, &dir.path().join("new/deep/b.txt")] {
            let Err(Refused::System(e)) = put(&copy, path, None, &ANY) else {
                panic!("a rename went from one file system to another");
            };
            assert_eq!(e.kind(), io::ErrorKind::CrossesDevices);
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        assert_eq!(fs::read_to_string(&copy).unwrap(), "one");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    /// The bytes of a target need not be UTF-8.
    #[cfg(unix)]
    #[test]
    fn a_link_keeps_every_byte_of_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("link");
        let link = Content::Link(b"caf\xe9.txt".to_vec());
        write(&path, &link, None, &ANY).unwrap();
        assert_eq!(read(&path).unwrap(), link);
    }

    #[cfg(unix)]
    #[test]
    fn kind_bytes_and_the_right_to_run_tell_two_files_apart() {
        let file = |bytes: &str, mode| Content::File {
            bytes: bytes.as_bytes().to_vec(),
            mode,
        };
        let plain = file("a", Some(0o644));
        assert!(plain.alike(&file("a", Some(0o600))) && !plain.same(&file("a", Some(0o600))));
        assert!(!plain.alike(&file("a", Some(0o755))) && !plain.same(&file("a", Some(0o755))));
        assert!(plain.alike(&file("a", None)) && plain.same(&file("a", None)));
        assert!(!plain.alike(&file("b", Some(0o644))));
        let link = Content::Link(b"a".to_vec());
        assert!(!plain.alike(&link) && !plain.same(&link) && link.alike(&link.clone()));
        assert!(!plain.alike(&Content::Missing) && Content::Missing.alike(&Content::Missing));
    }

    #[test]
    fn only_the_files_of_a_write_that_was_cut_off_are_swept() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            ".lemon-run-cr-1",
            ".lemon-run-cr-2",
            ".lemon-run-4242",
            ".lemon-run-",
            "a.txt",
        ] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        let left = || {
            let mut names: Vec<String> = fs::read_dir(dir.path())
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };
        let path = dir.path().join("a.txt");
        sweep(&path, &temp_name("cr-1"), false);
        let others = [".lemon-run-", ".lemon-run-4242", ".lemon-run-cr-2", "a.txt"];
        assert_eq!(left(), others);
        sweep(&path, &temp_name("cr-1"), true);
        assert_eq!(left(), [".lemon-run-", ".lemon-run-cr-2", "a.txt"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_write_that_fails_leaves_none_of_the_folders_it_made() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("empty")).unwrap();
        // No system takes a link to a name with a zero byte.
        let broken = Content::Link(b"a\0b".to_vec());
        let path = dir.path().join("empty/new/deep/link");
        assert!(write(&path, &broken, None, &ANY).is_err());
        assert!(!dir.path().join("empty/new").exists());
        assert!(
            dir.path().join("empty").exists(),
            "a folder that was there stays"
        );
    }

    #[test]
    fn a_file_with_the_longest_name_is_written() {
        let dir = tempfile::tempdir().unwrap();
        // Short enough for the whole path of Windows.
        let path = dir
            .path()
            .join("n".repeat(if cfg!(windows) { 120 } else { 255 }));
        let made = Content::File {
            bytes: b"one".to_vec(),
            mode: None,
        };
        write(&path, &made, None, &ANY).unwrap();
        assert!(read(&path).unwrap().same(&made));
    }

    #[cfg(unix)]
    #[test]
    fn a_write_that_fails_leaves_the_file_and_nothing_beside_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        fs::write(&path, "one").unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o555)).unwrap();
        let two = Content::File {
            bytes: b"two".to_vec(),
            mode: None,
        };
        // The user root writes there all the same.
        let written = write(&path, &two, None, &ANY);
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
        if let Err(e) = written {
            let Refused::System(e) = e else {
                panic!("{e:?}");
            };
            assert_eq!(e.kind(), io::ErrorKind::PermissionDenied);
            assert_eq!(fs::read(&path).unwrap(), b"one");
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
