//! Paths as the rules of docs/extension.md section 16.1 read them: resolved against the working
//! directory of a command, with `~` and the few variables a person writes expanded, and symlinks
//! resolved when the path exists. Windows spellings (`C:\x`, `C:/x`, `\\server\share`) and POSIX
//! spellings both work on either system, because a command is judged where the host runs and was
//! written wherever the agent runs.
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
}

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
        Scope {
            trees: trees.iter().map(|t| key(t)).collect(),
            cwd: key(cwd),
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

    /// The normalized, symlink-resolved path `raw` names, or `None` when it uses a variable that
    /// cannot be known (`$DIR`, `%X%`, a command substitution).
    pub fn resolve(&self, raw: &str) -> Option<String> {
        let expanded = self.expand(raw.trim())?;
        let absolute = is_absolute(&expanded);
        let expanded = if !absolute && (expanded.starts_with(".\\") || expanded.starts_with("..\\"))
        {
            expanded.replace('\\', "/")
        } else {
            expanded
        };
        let joined = if absolute {
            expanded
        } else if self.cwd.is_empty() {
            return None;
        } else {
            format!("{}/{expanded}", self.cwd)
        };
        Some(real(&normalize(&joined)))
    }

    /// `~`, the variables of a home or temporary folder and `$PWD`, expanded; `None` for any
    /// other variable.
    fn expand(&self, raw: &str) -> Option<String> {
        let mut text = raw.to_owned();
        if let Some(rest) = text.strip_prefix('~') {
            if rest.is_empty() || rest.starts_with(['/', '\\']) {
                let home = self.home.as_deref()?;
                text = format!("{home}{rest}");
            } else {
                // `~user/...`: another person's home, never inside a tree.
                return Some(format!("/~{rest}"));
            }
        }
        for (names, value) in [
            (&["HOME", "USERPROFILE"][..], self.home.as_deref()),
            (&["TMPDIR", "TEMP", "TMP"][..], self.temp.as_deref()),
            (&["PWD"][..], Some(self.cwd.as_str())),
        ] {
            for name in names {
                for form in [
                    format!("${{{name}}}"),
                    format!("$env:{name}"),
                    format!("${name}"),
                    format!("%{name}%"),
                ] {
                    if text.contains(&form) {
                        let value = value?;
                        text = replace_variable(&text, &form, value);
                    }
                }
            }
        }
        if has_variable(&text) {
            return None;
        }
        Some(text)
    }

    /// Whether the resolved path is one of the trees or below one, or a file of another worktree
    /// of the repository.
    pub fn is_inside(&self, resolved: &str) -> bool {
        self.trees.iter().any(|tree| contains(tree, resolved))
            || self.repository.as_deref().is_some_and(|checkout| {
                crate::journal::tree_holding(checkout, Path::new(resolved)).is_some()
            })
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

fn replace_variable(text: &str, form: &str, value: &str) -> String {
    text.replace(form, value)
}

fn has_variable(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'$' if bytes
                .get(i + 1)
                .is_some_and(|b| b.is_ascii_alphabetic() || matches!(b, b'_' | b'{' | b'(')) =>
            {
                return true;
            }
            b'%' => {
                if let Some(end) = text[i + 1..].find('%')
                    && end > 0
                    && text[i + 1..i + 1 + end]
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    return true;
                }
            }
            _ => {}
        }
        i += 1;
    }
    false
}

/// A drive (`C:\`, `C:/`), a UNC (`\\host`, `//host`) or a rooted (`/`, `\`) path.
pub fn is_absolute(path: &str) -> bool {
    path.starts_with(['/', '\\']) || drive(path).is_some()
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

/// A place writes to are harmless: the null device and the standard streams.
pub fn is_device(path: &str) -> bool {
    let lower = path.to_lowercase();
    matches!(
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
    ) || lower.starts_with("/dev/fd/")
}
