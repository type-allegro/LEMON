//! What a path of Windows names besides a file below a root (docs/extension.md section 16.1): a
//! drive without a root (`D:notes.txt`), and the providers of PowerShell with their drives
//! (`FileSystem::C:\x`, `HKCU:\Software`, `Env:PATH`). Nothing is asked: what the words do not tell
//! is outside every project.
use super::paths::is_absolute;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Named<'a> {
    /// A path like any other, without the name of the provider of files in front of it.
    File(&'a str),
    /// No file of a project: another store of Windows, or a folder that nobody can tell.
    Elsewhere,
    /// Something in the memory of the shell.
    Memory,
}

/// The stores that PowerShell shows as drives, by the name of the drive and of the provider.
fn store(name: &str) -> Option<Named<'static>> {
    let is = |names: &[&str]| names.iter().any(|known| name.eq_ignore_ascii_case(known));
    if is(&["Env", "Environment", "Variable", "Function", "Alias"]) {
        Some(Named::Memory)
    } else if is(&[
        "HKCU",
        "HKLM",
        "HKCR",
        "HKU",
        "HKCC",
        "Registry",
        "Cert",
        "Certificate",
        "WSMan",
        "Temp",
    ]) {
        Some(Named::Elsewhere)
    } else {
        None
    }
}

/// What `path` names, its variables already filled in. `windows` says that the project is on Windows:
/// elsewhere a colon is a letter like any other, but for the stores PowerShell has everywhere.
pub fn named(path: &str, windows: bool) -> Named<'_> {
    let Some((name, rest)) = path.split_once(':') else {
        return Named::File(path);
    };
    // A colon behind a separator, or behind a name with a dot, begins the name of a data stream:
    // `.\D:x` and `a.txt:x` are files of the folder.
    if let Some(rest) = rest.strip_prefix(':') {
        // `Module\Provider::path`.
        let provider = name.rsplit('\\').next().unwrap_or(name);
        if name.starts_with('.') || name.contains('/') || provider.is_empty() {
            return Named::File(path);
        }
        if provider.eq_ignore_ascii_case("FileSystem") {
            // A relative one starts at the folder of the process, which `cd` of PowerShell does not
            // change.
            return match named(rest, windows) {
                Named::File(file) if is_absolute(file) => Named::File(file),
                _ => Named::Elsewhere,
            };
        }
        return store(provider).unwrap_or(if windows {
            Named::Elsewhere
        } else {
            Named::File(path)
        });
    }
    if name.is_empty() || name.contains(['/', '\\', '.', '~', ';']) || rest.starts_with("//") {
        return Named::File(path);
    }
    if let Some(store) = store(name) {
        return store;
    }
    // `D:x` lies in the folder that drive D: stands in, and `Out:\x` below the root somebody gave
    // that drive.
    let letter = name.len() == 1 && name.starts_with(|c: char| c.is_ascii_alphabetic());
    if !windows || letter && rest.starts_with(['/', '\\']) {
        Named::File(path)
    } else {
        Named::Elsewhere
    }
}

/// The folders every Windows has a variable for, none of which lies in a project. Which folder it is
/// only that system knows.
const FOLDERS: &[&str] = &[
    "ALLUSERSPROFILE",
    "APPDATA",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "CommonProgramW6432",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "OneDrive",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "PUBLIC",
    "SystemDrive",
    "SystemRoot",
    "windir",
];

pub fn is_windows_folder(variable: &str) -> bool {
    FOLDERS.iter().any(|f| f.eq_ignore_ascii_case(variable))
}

/// A variable in a text.
#[derive(Debug, PartialEq, Eq)]
pub struct Variable<'a> {
    pub name: &'a str,
    /// The letters it takes in the text.
    pub length: usize,
    /// A form of PowerShell or `cmd`, for which `Home` and `HOME` are the same.
    pub loose: bool,
    /// Its name ends where the letters of a name do, not at a sign of its own.
    pub open: bool,
}

/// The variable that `text` begins with: `$NAME`, `${NAME}`, `$env:NAME`, `${env:NAME}` or `%NAME%`.
/// Something else a shell puts a value in the place of (`$(…)`, `${x:-…}`) has a name nobody knows.
pub fn variable(text: &str) -> Option<Variable<'_>> {
    let letters = |text: &str| {
        let end = text.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'));
        end.unwrap_or(text.len())
    };
    let of_env = |text: &str| {
        text.get(..4)
            .is_some_and(|start| start.eq_ignore_ascii_case("env:"))
    };
    if let Some(rest) = text.strip_prefix('%') {
        let name = &rest[..rest.find('%')?];
        let known = is_windows_folder(name) || !name.is_empty() && letters(name) == name.len();
        return known.then_some(Variable {
            name,
            length: name.len() + 2,
            loose: true,
            open: false,
        });
    }
    let rest = text.strip_prefix('$')?;
    if let Some(inner) = rest.strip_prefix('{') {
        let end = inner.find('}').unwrap_or(inner.len());
        let loose = of_env(inner);
        return Some(Variable {
            name: &inner[if loose { 4 } else { 0 }..end],
            length: text.len().min(end + 3),
            loose,
            open: false,
        });
    }
    if rest.starts_with('(') {
        return Some(Variable {
            name: "",
            length: text.len(),
            loose: false,
            open: false,
        });
    }
    let loose = of_env(rest);
    let from = if loose { 4 } else { 0 };
    let name = &rest[from..from + letters(&rest[from..])];
    let starts = |c: char| c.is_ascii_alphabetic() || c == '_';
    (loose || name.starts_with(starts)).then_some(Variable {
        name,
        length: 1 + from + name.len(),
        loose,
        open: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_variable_is_read_in_every_form_a_shell_writes_it() {
        let read = |text: &'static str| {
            variable(text).map(|v| (v.name, &text[..v.length], v.loose, v.open))
        };
        assert_eq!(read("$HOME/x"), Some(("HOME", "$HOME", false, true)));
        assert_eq!(read("${HOME}x"), Some(("HOME", "${HOME}", false, false)));
        assert_eq!(
            read("$env:TEMP\\x"),
            Some(("TEMP", "$env:TEMP", true, true))
        );
        assert_eq!(
            read("${Env:ProgramFiles(x86)}\\x"),
            Some(("ProgramFiles(x86)", "${Env:ProgramFiles(x86)}", true, false))
        );
        assert_eq!(read("%TEMP%\\x"), Some(("TEMP", "%TEMP%", true, false)));
        assert_eq!(
            read("%ProgramFiles(x86)%\\x"),
            Some(("ProgramFiles(x86)", "%ProgramFiles(x86)%", true, false))
        );
        assert_eq!(read("${x"), Some(("x", "${x", false, false)));
        assert_eq!(read("$(pwd)/x"), Some(("", "$(pwd)/x", false, false)));
        for text in ["", "x", "$", "$1", "$/", "%", "%%", "%a b%", "100%"] {
            assert_eq!(read(text), None, "{text}");
        }
    }
}
