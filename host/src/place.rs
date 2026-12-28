//! Where LEMON keeps its data on this computer (docs/desktop.md section 2.2).
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

/// The variable that names another data folder. Tests set it. The variable of the VS Code extension
/// has another name and is never read.
pub const ROOT_VARIABLE: &str = "LEMONADE_ROOT";
/// The name of the data folder in the folder the system keeps for the programs of a person.
const FOLDER: &str = "lemonade";
/// The host program without its ending.
pub const HOST_PROGRAM: &str = "lemonade-host";

/// The data folder when no argument names it: `LEMONADE_ROOT`, else the folder whose `bin` holds
/// this program, else the default of the system. The caller refuses one that is not absolute.
pub fn root() -> Option<PathBuf> {
    let exe = env::current_exe().ok();
    root_with(|name| env::var_os(name), exe.as_deref())
}

fn root_with(get: impl Fn(&str) -> Option<OsString>, exe: Option<&Path>) -> Option<PathBuf> {
    if let Some(named) = get(ROOT_VARIABLE).filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(named));
    }
    exe.and_then(root_above).or_else(|| default_root(get))
}

/// `<root>` when `exe` is a program in `<root>/bin` as the app installs it, beside `lemonade-host`.
/// A program somewhere else, as in `/usr/local/bin` or in the package of the app, names no root.
pub fn root_above(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent()?;
    let named = bin.file_name()?.to_str()?;
    let is_bin = named == "bin" || (cfg!(windows) && named.eq_ignore_ascii_case("bin"));
    if !is_bin || !bin.join(host_file()).is_file() {
        return None;
    }
    let root = plain(bin.parent()?);
    // The one in a package stands beside the app's own files.
    let is_package = root.join("app").join("package.json").is_file();
    (!is_package && root.parent().is_some()).then_some(root)
}

/// The file name of the host program.
pub fn host_file() -> String {
    format!("{HOST_PROGRAM}{}", env::consts::EXE_SUFFIX)
}

/// Which build this program is: the size of its file and when that was written, in milliseconds. The
/// window gives a program it installs the time of the one it came with, and knows its own build so
/// (docs/desktop.md section 3.3). Read at the start: an update replaces the file of a host that runs.
pub fn build() -> Option<String> {
    let exe = if cfg!(target_os = "linux") {
        // The file that runs, also when another one has its name by now.
        PathBuf::from("/proc/self/exe")
    } else {
        env::current_exe().ok()?
    };
    build_of(&exe)
}

fn build_of(program: &Path) -> Option<String> {
    let file = program.metadata().ok()?;
    let written = file.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(format!(
        "{} {}",
        file.len(),
        (written.as_nanos() + 500_000) / 1_000_000
    ))
}

/// The data folder of the person on this system.
fn default_root(get: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let absolute = |name: &str| {
        get(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let data = if cfg!(windows) {
        absolute("LOCALAPPDATA")?
    } else if cfg!(target_os = "macos") {
        absolute("HOME")?.join("Library/Application Support")
    } else {
        absolute("XDG_DATA_HOME")
            .or_else(|| absolute("HOME").map(|home| home.join(".local/share")))?
    };
    Some(data.join(FOLDER))
}

/// A path without Windows' verbatim prefix (`\\?\`), in front of a drive or of a network folder.
pub fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn no_path_keeps_the_verbatim_prefix_of_windows() {
        for (verbatim, own) in [
            (r"\\?\C:\Users\me", r"C:\Users\me"),
            (r"\\?\UNC\server\home\me", r"\\server\home\me"),
            (r"C:\Users\me", r"C:\Users\me"),
            (r"\\server\home", r"\\server\home"),
            ("/home/me", "/home/me"),
        ] {
            assert_eq!(plain(Path::new(verbatim)), Path::new(own));
        }
    }

    fn lookup(pairs: &[(&str, &Path)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.as_os_str().to_owned()))
            .collect();
        move |name| map.get(name).cloned()
    }

    #[test]
    fn the_program_of_a_package_names_no_data_folder() {
        let temp = tempfile::tempdir().unwrap();
        let resources = plain(temp.path()).join("resources");
        let exe = resources.join("bin").join(host_file());
        std::fs::create_dir_all(resources.join("bin")).unwrap();
        std::fs::create_dir_all(resources.join("app")).unwrap();
        std::fs::write(&exe, "").unwrap();
        assert_eq!(root_above(&exe), Some(resources.clone()));
        std::fs::write(resources.join("app").join("package.json"), "{}").unwrap();
        assert_eq!(root_above(&exe), None);
    }

    #[test]
    fn the_variable_comes_first_then_the_bin_then_the_system() {
        let temp = tempfile::tempdir().unwrap();
        let named = temp.path().join("named");
        let home = temp.path().join("home");
        let everything: &[(&str, &Path)] = &[
            (ROOT_VARIABLE, &named),
            ("HOME", &home),
            ("XDG_DATA_HOME", &home),
            ("LOCALAPPDATA", &home),
            ("LEMON_ROOT", Path::new("/the/extension")),
        ];
        let bin = temp.path().join("data").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join(host_file()), "").unwrap();
        let exe = bin.join("lemonade");
        assert_eq!(
            root_with(lookup(everything), Some(&exe)),
            Some(named.clone())
        );
        assert_eq!(
            root_with(lookup(&everything[1..]), Some(&exe)),
            Some(temp.path().join("data"))
        );
        let own = if cfg!(target_os = "macos") {
            home.join("Library/Application Support/lemonade")
        } else {
            home.join("lemonade")
        };
        assert_eq!(root_with(lookup(&everything[1..]), None), Some(own));
        assert_eq!(root_with(lookup(&everything[4..]), None), None);
        // An empty variable names nothing; a relative one is given on, and the caller refuses it.
        let empty: &[(&str, &Path)] = &[(ROOT_VARIABLE, Path::new(""))];
        assert_eq!(root_with(lookup(empty), None), None);
        let relative: &[(&str, &Path)] = &[(ROOT_VARIABLE, Path::new("here"))];
        assert_eq!(root_with(lookup(relative), None), Some("here".into()));
    }

    /// The other systems have one such folder each, which the first test names.
    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn without_a_data_home_the_folder_is_in_the_home_folder() {
        let get = |name: &str| (name == "HOME").then(|| OsString::from("/home/me"));
        assert_eq!(
            root_with(get, None),
            Some("/home/me/.local/share/lemonade".into())
        );
        let relative = |name: &str| match name {
            "XDG_DATA_HOME" => Some(OsString::from("data")),
            "HOME" => Some(OsString::from("/home/me")),
            _ => None,
        };
        assert_eq!(
            root_with(relative, None),
            Some("/home/me/.local/share/lemonade".into())
        );
    }

    #[test]
    fn the_root_of_an_installed_program_is_the_folder_above_its_bin() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("data");
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join("lemonade");
        // Without the host beside it, a bin folder is any bin folder.
        assert_eq!(root_above(&exe), None);
        std::fs::write(bin.join(host_file()), "").unwrap();
        assert_eq!(root_above(&exe), Some(root.clone()));
        let other = temp.path().join("tools");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join(host_file()), "").unwrap();
        assert_eq!(root_above(&other.join("lemonade")), None);
    }

    #[test]
    fn a_build_is_the_size_and_the_time_of_its_file_to_the_next_millisecond() {
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("program");
        assert_eq!(build_of(&program), None);
        std::fs::write(&program, "12345").unwrap();
        let file = std::fs::File::options().write(true).open(&program).unwrap();
        // Node writes a time with a fraction that can lie a little below the millisecond.
        for (nanos, expected) in [
            (1_766_700_000_123_000_000, "5 1766700000123"),
            (1_766_700_000_122_999_900, "5 1766700000123"),
            (1_766_700_000_123_400_000, "5 1766700000123"),
        ] {
            let at = UNIX_EPOCH + std::time::Duration::from_nanos(nanos);
            file.set_modified(at).unwrap();
            assert_eq!(build_of(&program).as_deref(), Some(expected));
        }
        assert_eq!(build(), build_of(&env::current_exe().unwrap()));
    }

    #[test]
    fn a_drive_loses_the_verbatim_prefix() {
        assert_eq!(plain(Path::new(r"\\?\C:\a b")), PathBuf::from(r"C:\a b"));
        assert_eq!(plain(Path::new("/r/bin")), PathBuf::from("/r/bin"));
    }
}
