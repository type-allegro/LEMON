//! Paths as the rules of docs/extension.md section 16.1 read them: resolved against the working
//! directory of a command, with `~` and the few variables a person writes expanded, and symlinks
//! resolved when the path exists. Windows spellings (`C:\x`, `C:/x`, `\\server\share`) and POSIX
//! spellings both work on either system, because a command is judged where the host runs and was
//! written wherever the agent runs.
use super::{
    places::{self, Named},
    writers::Start,
};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Where a request or an event happens: the trees of the workspace, the working directory and the
/// places `~` and the temporary folder mean.
#[derive(Debug, Clone)]
pub struct Scope {
    trees: Vec<String>,
    pub cwd: String,
    home: Option<String>,
    temp: Option<String>,
    /// A checkout of the repository on this disk: its other worktrees belong to it too, also
    /// those nobody opened yet.
    repository: Option<PathBuf>,
    /// The project lies on Windows, where `D:x` and `HKCU:\x` are no names of files in a folder.
    windows: bool,
    /// The links that the command makes. They are not on the disk while it is judged.
    links: Vec<Link>,
}

/// A link that a command makes.
#[derive(Debug, Clone)]
struct Link {
    at: String,
    /// Where it leads; a text that is no path when nobody can tell.
    to: String,
}

/// Stands between a folder a program goes to and a word it opens from there. It changes nothing for
/// a name in the folder; on Windows `D:x` behind it is no such name.
pub const WENT: &str = "/./";

/// How many links are followed one after the other.
const MOST_LINKS: usize = 16;

impl Scope {
    /// A scope for `trees` (every tree of the workspace) and the working directory `cwd`. `home`
    /// is what `~` means and `temp` what `$TMPDIR` and `%TEMP%` mean.
    pub fn new(
        trees: &[PathBuf],
        cwd: &Path,
        home: Option<PathBuf>,
        temp: Option<PathBuf>,
    ) -> Scope {
        let key = |p: &Path| real(&normalize(&p.to_string_lossy()));
        let trees: Vec<String> = trees.iter().map(|t| key(t)).collect();
        let cwd = key(cwd);
        let windows = trees.iter().chain([&cwd]).any(|of| is_windows_style(of));
        Scope {
            windows,
            links: Vec::new(),
            trees,
            cwd,
            home: home.as_deref().map(key),
            temp: temp.as_deref().map(key),
            repository: None,
        }
    }

    /// The same scope with another working directory.
    pub fn with_cwd(&self, cwd: &str) -> Scope {
        let mut next = self.clone();
        if let Some(path) = self.resolve(cwd) {
            next.cwd = path;
        }
        next
    }

    /// The same scope in a folder nobody can tell (`cd "$DIR"`): a relative path in it is not known.
    pub fn nowhere(&self) -> Scope {
        Scope {
            cwd: String::new(),
            ..self.clone()
        }
    }

    /// The home and temporary folders of this process.
    pub fn from_environment(trees: &[PathBuf], cwd: &Path) -> Scope {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from);
        Scope {
            repository: trees.last().cloned(),
            ..Scope::new(trees, cwd, home, Some(std::env::temp_dir()))
        }
    }

    /// The normalized path `raw` names, with the links of the disk and of the command resolved, or
    /// `None` when it uses a variable that cannot be known (`$DIR`, `%X%`, a command substitution).
    /// A place outside every project that is no file here, or that nobody can tell, comes back as
    /// it was written: no such text is an absolute path.
    pub fn resolve(&self, raw: &str) -> Option<String> {
        let raw = raw.trim();
        let Expanded { text, elsewhere } = self.expand(raw)?;
        if elsewhere {
            return Some(if is_absolute(raw) {
                normalize(raw)
            } else {
                raw.to_owned()
            });
        }
        if self.windows
            && let Some((_, word)) = text.rsplit_once(WENT)
            && places::named(word, true) == Named::Elsewhere
        {
            return Some(word.to_owned());
        }
        let text = self.git_bash(text);
        let path = match places::named(&text, self.windows) {
            Named::File(path) => path,
            Named::Elsewhere => return Some(text),
            Named::Memory => return None,
        };
        let joined = if is_absolute(path) {
            path.to_owned()
        } else {
            let path = if path.starts_with(".\\") || path.starts_with("..\\") {
                path.replace('\\', "/")
            } else {
                path.to_owned()
            };
            if self.cwd.is_empty() {
                return None;
            }
            if !is_rooted(&self.cwd) {
                return Some(format!("{}/{path}", self.cwd));
            }
            format!("{}/{path}", self.cwd)
        };
        let place = self.place(normalize(&joined));
        // `link/../x` lies beside what the link leads to for one program and beside the link for
        // another one.
        if joined.contains("..")
            && self.is_inside(&place)
            && let Some(other) = self.step_by_step(&joined)
            && !self.is_inside(&other)
        {
            return Some(other);
        }
        Some(place)
    }

    /// `path` (normalized) behind the links of the command and of the disk. One of the command
    /// comes first: it can take the place of one that is still there.
    fn place(&self, mut path: String) -> String {
        for _ in 0..MOST_LINKS {
            if let Some(next) = self.behind(&path) {
                path = next;
            } else {
                let on_disk = self.real(&path);
                match self.behind(&on_disk) {
                    Some(next) => path = next,
                    None => return on_disk,
                }
            }
            if !is_rooted(&path) {
                break;
            }
        }
        path
    }

    /// Where `path` leads when it is a link the command made, or below one.
    fn behind(&self, path: &str) -> Option<String> {
        let link = self.links.iter().rev().find(|l| contains(&l.at, path))?;
        let to = link.to.trim_end_matches('/');
        let path = format!("{to}{}", path.get(link.at.len()..).unwrap_or(""));
        Some(if is_rooted(&link.to) {
            normalize(&path)
        } else {
            path
        })
    }

    /// The path a system finds that follows a link before it goes up from there.
    fn step_by_step(&self, joined: &str) -> Option<String> {
        let joined = if is_windows_style(joined) {
            joined.replace('\\', "/")
        } else {
            joined.to_owned()
        };
        // What stands before the first `..`, with its drive or its server.
        let first = joined.split('/').take_while(|part| *part != "..");
        let first: usize = first.map(|part| part.len() + 1).sum();
        let (first, rest) = joined.split_at_checked(first)?;
        let mut path = self.place(normalize(first));
        for part in rest.split('/').filter(|part| !part.is_empty()) {
            if !is_rooted(&path) {
                return Some(path);
            }
            let above = path.trim_end_matches('/');
            path = self.place(normalize(&format!("{above}/{part}")));
        }
        Some(path)
    }

    /// Notes that the command makes a link at `raw` which leads to `to`. Where the words do not tell
    /// what a relative target starts from, one that would be outside counts.
    pub fn link(&mut self, raw: &str, to: &str, start: Start) {
        let Some(at) = self.entry(raw).filter(|at| is_rooted(at)) else {
            return;
        };
        let folder = at.rsplit_once('/').map_or("", |(folder, _)| folder);
        let from_link = Scope {
            cwd: normalize(&format!("{folder}/")),
            ..self.clone()
        };
        let ways: Vec<String> = [(&from_link, Start::Here), (self, Start::Link)]
            .iter()
            .filter(|(_, other)| start != *other)
            .filter_map(|(scope, _)| scope.resolve(to))
            .collect();
        let outside = ways.iter().find(|way| !self.is_inside(way));
        let to = match outside.or(ways.first()) {
            Some(known) => known.clone(),
            // Nobody can tell: the person reads what the command says.
            None if to.is_empty() => raw.trim_end_matches('/').to_owned(),
            None => to.to_owned(),
        };
        self.links.push(Link { at, to });
    }

    /// Where the link that `raw` names leads, when the command made it: the link itself, and nothing
    /// below it.
    pub fn link_at(&self, raw: &str) -> Option<(String, String)> {
        if self.links.is_empty() || raw.ends_with(['/', '\\']) {
            return None;
        }
        let at = self.entry(raw)?;
        let same = |link: &&Link| fold(&link.at) == fold(&at);
        let link = self.links.iter().rev().find(same)?;
        Some((link.at.clone(), link.to.clone()))
    }

    /// The path `raw` names, without following its last part.
    fn entry(&self, raw: &str) -> Option<String> {
        let Expanded { text, elsewhere } = self.expand(raw.trim())?;
        if elsewhere {
            return None;
        }
        let text = if self.windows || text.starts_with(".\\") || text.starts_with("..\\") {
            text.replace('\\', "/")
        } else {
            text
        };
        let text = text.trim_end_matches('/');
        let (folder, name) = match text.rsplit_once('/') {
            Some(("", name)) => ("/", name),
            Some(parts) => parts,
            None => (".", text),
        };
        if matches!(name, "" | "." | "..") || name.contains(':') {
            return self.resolve(text);
        }
        let folder = self.resolve(folder)?;
        Some(format!("{}/{name}", folder.trim_end_matches('/')))
    }

    /// `real`, but another computer is asked nothing: a command only names it, and Windows would
    /// send it the name and the password's proof of this person before the person allowed anything.
    fn real(&self, path: &str) -> String {
        if (cfg!(windows) || self.windows) && path.starts_with("//") {
            let ours = cfg!(windows) && self.trees.iter().any(|tree| share(tree) == share(path));
            if !ours {
                return path.to_owned();
            }
        }
        real(path)
    }

    /// Claude Code runs its commands in Git Bash on Windows, which writes `C:\Users` as `/c/Users`
    /// and calls the temporary folder `/tmp`.
    fn git_bash(&self, path: String) -> String {
        if !self.windows {
            return path;
        }
        let below = |rest: &str| rest.is_empty() || rest.starts_with('/');
        if let Some(rest) = path.strip_prefix("/tmp").filter(|rest| below(rest))
            && let Some(temp) = &self.temp
        {
            return format!("{temp}{rest}");
        }
        match path.as_bytes() {
            [b'/', letter, ..] if letter.is_ascii_alphabetic() && below(&path[2..]) => {
                format!("{}:{}/", letter.to_ascii_uppercase() as char, &path[2..])
            }
            _ => path,
        }
    }

    /// `~`, the variables of a home or temporary folder and `$PWD`, filled in; `None` for any
    /// other variable.
    fn expand(&self, raw: &str) -> Option<Expanded> {
        let mut text = String::new();
        let mut rest = raw;
        if let Some(behind) = raw.strip_prefix('~') {
            if behind.is_empty() || behind.starts_with(['/', '\\']) {
                text.push_str(self.home.as_deref()?);
                rest = behind;
            } else {
                // `~user/...`: another person's home, never inside a tree.
                text.push_str("/~");
                rest = behind;
            }
        }
        // The variables that name no whole path: the drive or the name of the person.
        let mut names = false;
        while let Some(at) = rest.find(['$', '%']) {
            text.push_str(&rest[..at]);
            rest = &rest[at..];
            let Some(variable) = places::variable(rest) else {
                text.push_str(&rest[..1]);
                rest = &rest[1..];
                continue;
            };
            let loose = variable.loose || self.windows;
            let (value, length) = match self.value(variable.name, loose) {
                Some(value) => (value, variable.length),
                None if loose && places::is_windows_folder(variable.name) => {
                    return Some(Expanded {
                        text: raw.to_owned(),
                        elsewhere: true,
                    });
                }
                None if loose && variable.name.eq_ignore_ascii_case("USERNAME") => {
                    names = true;
                    (variable.name, variable.length)
                }
                // `$HOMEx` that a program put together out of the folder and a name.
                None if variable.open => {
                    let known = KNOWN
                        .iter()
                        .find(|known| variable.name.starts_with(**known))?;
                    let over = variable.name.len() - known.len();
                    (self.value(known, false)?, variable.length - over)
                }
                None => return None,
            };
            text.push_str(value);
            rest = &rest[length..];
        }
        text.push_str(rest);
        let elsewhere = names && is_absolute(&text);
        Some(Expanded { text, elsewhere })
    }

    /// The folder a variable names, when it is one of those a host knows.
    fn value(&self, name: &str, loose: bool) -> Option<&str> {
        let known = KNOWN
            .iter()
            .find(|known| name == **known || loose && name.eq_ignore_ascii_case(known))?;
        match *known {
            "HOME" | "USERPROFILE" => self.home.as_deref(),
            "PWD" => Some(self.cwd.as_str()),
            _ => self.temp.as_deref(),
        }
    }

    /// Whether the resolved path is one of the trees or below one, or a file of another worktree
    /// of the repository.
    pub fn is_inside(&self, resolved: &str) -> bool {
        is_rooted(resolved)
            && (self.trees.iter().any(|tree| contains(tree, resolved))
                || self.repository.as_deref().is_some_and(|checkout| {
                    crate::journal::tree_holding(checkout, Path::new(resolved)).is_some()
                }))
    }

    /// Whether every program writes into this folder: the home folder, the temporary one and a root.
    pub fn is_shared(&self, folder: &str) -> bool {
        let key = |p: &str| fold(p.trim_end_matches('/'));
        let folder = key(folder);
        folder.is_empty()
            || folder.ends_with(':')
            || [&self.home, &self.temp]
                .into_iter()
                .flatten()
                .any(|shared| key(shared) == folder)
    }

    /// The tree-relative path of `resolved` with `/` separators, when it is inside a tree.
    pub fn relative(&self, resolved: &str) -> Option<String> {
        let len = self
            .trees
            .iter()
            .filter(|tree| contains(tree, resolved))
            .map(|tree| tree.trim_end_matches('/').len())
            .max()?;
        Some(
            resolved
                .get(len..)
                .unwrap_or("")
                .trim_start_matches('/')
                .to_owned(),
        )
    }
}

/// The variables whose value the scope has.
const KNOWN: &[&str] = &["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "PWD"];

/// A path with its variables filled in.
struct Expanded {
    text: String,
    /// It names a folder of Windows that is in no project.
    elsewhere: bool,
}

/// The computer and the share of a path in the network, as Windows compares them.
fn share(path: &str) -> Option<String> {
    let mut parts = path.strip_prefix("//")?.split('/');
    let (computer, share) = (parts.next()?, parts.next()?);
    Some(format!("{computer}/{share}").to_lowercase())
}

/// Whether a resolved text is a path: a drive alone is the folder that drive stands in.
fn is_rooted(path: &str) -> bool {
    is_absolute(path) && !path.ends_with(':')
}

/// A drive (`C:\`, `C:/`), a UNC (`\\host`, `//host`) or a rooted (`/`, `\`) path.
pub fn is_absolute(path: &str) -> bool {
    path.starts_with(['/', '\\']) || drive(path).is_some()
}

/// Whether a path names no file below the folder it is read from, on Windows or elsewhere: an
/// absolute one, a drive without a root (`D:notes.txt`), a place of PowerShell (`HKCU:\x`).
pub fn leaves_the_folder(path: &str) -> bool {
    is_absolute(path) || places::named(path, true) != Named::File(path)
}

fn drive(path: &str) -> Option<char> {
    let b = path.as_bytes();
    (b.len() >= 2
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && (b.len() == 2 || matches!(b[2], b'/' | b'\\')))
    .then(|| b[0] as char)
}

/// A drive or UNC path: compared without regard to case.
pub fn is_windows_style(path: &str) -> bool {
    drive(path).is_some()
        || path.starts_with("\\\\")
        || (path.starts_with("//") && !path.starts_with("///"))
}

/// `path` with `/` separators and no `.`, `..` or empty part; a drive path keeps `X:` first and a
/// UNC path `//` first. `path` must be absolute.
pub fn normalize(path: &str) -> String {
    let mut text = path.to_owned();
    for prefix in ["\\\\?\\UNC\\", "//?/UNC/"] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = format!("//{rest}");
        }
    }
    for prefix in ["\\\\?\\", "//?/"] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest.to_owned();
        }
    }
    // `\\.\C:\x` is the same file; `\\.\C:` is the drive itself and stays a device.
    for prefix in ["\\\\.\\", "//./"] {
        if let Some(rest) = text.strip_prefix(prefix)
            && rest.len() > 2
            && drive(rest).is_some()
        {
            text = rest.to_owned();
        }
    }
    let windows = is_windows_style(&text);
    if windows || text.starts_with('\\') {
        text = text.replace('\\', "/");
    }
    let (head, rest) = if let Some(letter) = drive(&text) {
        (format!("{letter}:"), text[2..].to_owned())
    } else if let Some(rest) = text.strip_prefix("//") {
        ("//".to_owned(), rest.to_owned())
    } else {
        (String::new(), text)
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    if head == "//" {
        format!("//{}", parts.join("/"))
    } else {
        format!("{head}/{}", parts.join("/"))
    }
}

/// Resolves symlinks in the longest existing prefix of `path` (normalized, absolute) and keeps
/// the rest as written.
fn real(path: &str) -> String {
    if !Path::new(path).is_absolute() {
        return path.to_owned();
    }
    let mut existing = path.to_owned();
    let mut rest: Vec<String> = Vec::new();
    for _ in 0..64 {
        if fs::symlink_metadata(&existing).is_ok() {
            return match fs::canonicalize(&existing) {
                Ok(resolved) => {
                    let mut out = normalize(&resolved.to_string_lossy());
                    for part in rest.iter().rev() {
                        if !out.ends_with('/') {
                            out.push('/');
                        }
                        out.push_str(part);
                    }
                    out
                }
                Err(_) => path.to_owned(),
            };
        }
        let Some(cut) = existing.trim_end_matches('/').rfind('/') else {
            break;
        };
        let name = existing[cut + 1..].trim_end_matches('/').to_owned();
        rest.push(name);
        existing.truncate(cut);
        if existing.is_empty() || existing.ends_with(':') {
            existing.push('/');
        }
    }
    path.to_owned()
}

fn fold(path: &str) -> String {
    if is_windows_style(path) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

/// Whether `path` is `tree` or below it.
fn contains(tree: &str, path: &str) -> bool {
    let (tree, path) = (fold(tree), fold(path));
    let tree = tree.trim_end_matches('/');
    path == tree || path.starts_with(&format!("{tree}/")) || tree.is_empty()
}

/// The last part of a path in either spelling.
pub fn file_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
}

/// A place writes to are harmless: the null device, the standard streams and what PowerShell keeps
/// in its memory (`Env:`).
pub fn is_device(path: &str) -> bool {
    let lower = path.to_lowercase();
    places::named(path, false) == Named::Memory
        || matches!(
            lower.as_str(),
            "/dev/null"
                | "/dev/stdout"
                | "/dev/stderr"
                | "/dev/stdin"
                | "/dev/tty"
                | "/dev/zero"
                | "nul"
                | "nul:"
                | "con"
                | "$null"
        )
        || lower.starts_with("/dev/fd/")
}
