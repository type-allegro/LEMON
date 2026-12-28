//! Workspace and tree of a directory: walk up to the nearest `.git`. A `.git` file that points
//! into `<main>/.git/worktrees/<name>` makes a worktree tree of `<main>`. No git process.
use std::{
    cell::RefCell,
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::OnceLock,
};

/// Where a directory belongs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    /// The workspace root: the main checkout.
    pub root: PathBuf,
    /// The checkout the directory is in.
    pub tree_abs: PathBuf,
    /// `tree_abs` relative to `root`, with `/` separators. Empty for the main checkout.
    pub tree: String,
    /// The git directory of the tree: `<tree>/.git` or `<main>/.git/worktrees/<name>`.
    pub gitdir: Option<PathBuf>,
}

/// Removes `.` and `..` components without touching the disk.
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

#[cfg(windows)]
pub(super) fn clean(path: PathBuf) -> PathBuf {
    use std::{ffi::OsString, path::Prefix};
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return path;
    };
    let mut out = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            PathBuf::from(format!("{}:", char::from(letter.to_ascii_uppercase())))
        }
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let mut unc = OsString::from(r"\\");
            unc.push(server);
            unc.push(r"\");
            unc.push(share);
            PathBuf::from(unc)
        }
        _ => return path,
    };
    out.extend(parts.map(|part| part.as_os_str()));
    out
}

#[cfg(not(windows))]
pub(super) fn clean(path: PathBuf) -> PathBuf {
    path
}

/// Resolves an existing path using native separators and ordinary Windows drive or UNC paths.
pub(crate) fn canonicalize(path: &Path) -> std::io::Result<PathBuf> {
    fs::canonicalize(path).map(clean)
}

/// The canonical form of a path. A part that does not exist (yet) stays as it is.
pub fn canon_lenient(path: &Path) -> PathBuf {
    let path = normalize(path);
    if let Ok(real) = canonicalize(&path) {
        return real;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) if !parent.as_os_str().is_empty() => {
            canon_lenient(parent).join(name)
        }
        _ => clean(path),
    }
}

/// A path that stands in a command: Git Bash writes `C:\Users` as `/c/Users`.
pub(crate) fn of_shell(path: &str) -> PathBuf {
    if cfg!(windows)
        && let [b'/', letter, rest @ ..] = path.as_bytes()
        && letter.is_ascii_alphabetic()
        && matches!(rest.first(), None | Some(b'/'))
    {
        return PathBuf::from(format!("{}:/{}", char::from(*letter), &path[2..]));
    }
    PathBuf::from(path)
}

/// Every way a command writes this folder. Windows has `C:\a`, `C:/a` and, in Git Bash, `/c/a`; they
/// are always in this order.
pub(crate) fn spellings(path: &Path) -> Vec<String> {
    let own = path.to_string_lossy().into_owned();
    if !cfg!(windows) {
        return vec![own];
    }
    let slashes = own.replace('\\', "/");
    let bash = match slashes.split_once(':') {
        Some((drive, rest)) if drive.len() == 1 => {
            Some(format!("/{}{rest}", drive.to_ascii_lowercase()))
        }
        _ => None,
    };
    [own, slashes].into_iter().chain(bash).collect()
}

/// The first 16 hex characters of SHA-256 of the canonical root. On Windows the text is
/// lowercased and has `/` separators.
pub fn workspace_id(root: &Path) -> String {
    let mut text = root.to_string_lossy().into_owned();
    if cfg!(windows) {
        text = text.replace('\\', "/").to_lowercase();
    }
    crate::domain::digest(text.as_bytes())[..16].to_owned()
}

pub fn name_of(root: &Path) -> String {
    root.file_name()
        .map_or_else(|| "/".to_owned(), |n| n.to_string_lossy().into_owned())
}

/// `to` relative to `from`, with `/` separators and `..` where it leaves `from`.
pub fn relative(from: &Path, to: &Path) -> String {
    let a: Vec<_> = from.components().collect();
    let b: Vec<_> = to.components().collect();
    let common = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let mut parts: Vec<String> = Vec::new();
    for _ in common..a.len() {
        parts.push("..".to_owned());
    }
    for part in &b[common..] {
        parts.push(part.as_os_str().to_string_lossy().into_owned());
    }
    parts.join("/")
}

/// `file` relative to the tree, when it is inside it. Never contains `..`.
pub fn inside(tree_abs: &Path, file: &Path) -> Option<String> {
    let file = canon_lenient(file);
    let rest = file.strip_prefix(tree_abs).ok()?;
    let parts: Vec<String> = rest
        .components()
        .filter_map(|c| match c {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// What an event calls a path a tool named: relative to the tree when it is inside it, `.` for the
/// tree itself (a search over the whole repository), else the whole path.
pub fn shown(tree_abs: &Path, full: PathBuf) -> String {
    match inside(tree_abs, &full) {
        Some(rel) => rel,
        None if canon_lenient(&full) == tree_abs => ".".to_owned(),
        None => clean(full).to_string_lossy().into_owned(),
    }
}

/// A `.git` file: `gitdir: <path>`, absolute or relative to its folder.
fn read_gitfile(file: &Path, folder: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(file).ok()?;
    let line = text.lines().next()?.trim();
    let target = line.strip_prefix("gitdir:")?.trim();
    if target.is_empty() {
        return None;
    }
    let target = Path::new(target);
    let full = if target.is_absolute() {
        target.to_path_buf()
    } else {
        folder.join(target)
    };
    Some(canon_lenient(&full))
}

/// The main checkout of `<main>/.git/worktrees/<name>`.
fn worktree_main(gitdir: &Path) -> Option<PathBuf> {
    let worktrees = gitdir.parent()?;
    if worktrees.file_name()? != "worktrees" {
        return None;
    }
    let dotgit = worktrees.parent()?;
    if dotgit.file_name()? != ".git" || !dotgit.join("HEAD").is_file() {
        return None;
    }
    Some(dotgit.parent()?.to_path_buf())
}

/// The person's home folder, by each name the system gives it.
fn homes() -> &'static [PathBuf] {
    static HOMES: OnceLock<Vec<PathBuf>> = OnceLock::new();
    HOMES.get_or_init(|| {
        ["HOME", "USERPROFILE"]
            .into_iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from)
            .filter(|home| home.is_absolute())
            .map(|home| canon_lenient(&home))
            .collect()
    })
}

/// A checkout and the branch that is checked out there.
type Checkout = (Resolved, Option<String>);

thread_local! {
    /// What `checkout` answered since the `Steady` of this thread began. `None` without one.
    static KNOWN: RefCell<Option<HashMap<PathBuf, Checkout>>> = const { RefCell::new(None) };
}

/// While it lives, `checkout` asks the disk once per folder on this thread: a slice of a long
/// transcript is some hundred lines of one folder.
pub(crate) struct Steady(());

impl Steady {
    pub(crate) fn begin() -> Steady {
        KNOWN.with(|known| *known.borrow_mut() = Some(HashMap::new()));
        Steady(())
    }
}

impl Drop for Steady {
    fn drop(&mut self) {
        KNOWN.with(|known| *known.borrow_mut() = None);
    }
}

/// `resolve` with the branch of the checkout it finds.
pub(super) fn checkout(start: &Path) -> Checkout {
    let known = KNOWN.with(|known| known.borrow().as_ref()?.get(start).cloned());
    known.unwrap_or_else(|| {
        let found = resolve(start);
        let branch = found.gitdir.as_deref().and_then(branch_of);
        let found = (found, branch);
        KNOWN.with(|known| {
            if let Some(known) = known.borrow_mut().as_mut() {
                known.insert(start.to_path_buf(), found.clone());
            }
        });
        found
    })
}

/// The checkout that holds `start`, else the folder itself. The home folder is never taken as a
/// checkout (docs/desktop.md section 6.1): one that keeps its settings in git would make one
/// project of everything the person has.
pub fn resolve(start: &Path) -> Resolved {
    resolve_below(start, homes())
}

fn resolve_below(start: &Path, homes: &[PathBuf]) -> Resolved {
    let start = canon_lenient(start);
    let mut dir = Some(start.as_path());
    while let Some(folder) = dir {
        if homes.iter().any(|home| home == folder) {
            break;
        }
        let dotgit = folder.join(".git");
        if let Ok(meta) = fs::symlink_metadata(&dotgit) {
            if meta.is_dir() && dotgit.join("HEAD").is_file() {
                return Resolved {
                    root: folder.to_path_buf(),
                    tree_abs: folder.to_path_buf(),
                    tree: String::new(),
                    gitdir: Some(dotgit),
                };
            }
            if meta.is_file()
                && let Some(gitdir) = read_gitfile(&dotgit, folder)
            {
                if let Some(main) = worktree_main(&gitdir) {
                    let tree = relative(&main, folder);
                    return Resolved {
                        root: main,
                        tree_abs: folder.to_path_buf(),
                        tree,
                        gitdir: Some(gitdir),
                    };
                }
                return Resolved {
                    root: folder.to_path_buf(),
                    tree_abs: folder.to_path_buf(),
                    tree: String::new(),
                    gitdir: Some(gitdir),
                };
            }
        }
        dir = folder.parent();
    }
    Resolved {
        root: start.clone(),
        tree_abs: start,
        tree: String::new(),
        gitdir: None,
    }
}

/// Whether git lists the checkout as one of its repository: the main one, or a worktree whose
/// entry in `<main>/.git/worktrees` names it. A `.git` file alone could claim any folder.
fn listed(found: &Resolved) -> bool {
    if found.tree_abs == found.root {
        return true;
    }
    let Some(gitdir) = &found.gitdir else {
        return false;
    };
    let Ok(back) = fs::read_to_string(gitdir.join("gitdir")) else {
        return false;
    };
    canon_lenient(&gitdir.join(back.trim())) == found.tree_abs.join(".git")
}

/// The other checkout of the repository of `tree_abs` that holds `file`, and the file's path in
/// it. `None` for a file of `tree_abs` itself and for one of no checkout of this repository. Read
/// from the files git keeps, as `resolve` does, without a git process.
pub fn other_tree(tree_abs: &Path, file: &Path) -> Option<(Resolved, String)> {
    if inside(tree_abs, file).is_some() {
        return None;
    }
    let found = resolve(file.parent()?);
    let own = resolve(tree_abs);
    let same = found.gitdir.is_some() && found.root == own.root && listed(&found);
    let rel = inside(&found.tree_abs, file).filter(|rel| valid_relative(rel))?;
    same.then_some((found, rel))
}

/// `<gitdir>/HEAD` as `ref: refs/heads/<name>`. A detached HEAD has no branch.
pub fn branch_of(gitdir: &Path) -> Option<String> {
    let text = fs::read_to_string(gitdir.join("HEAD")).ok()?;
    let name = text
        .trim()
        .strip_prefix("ref:")?
        .trim()
        .strip_prefix("refs/heads/")?;
    (!name.is_empty()).then(|| name.to_owned())
}

/// The absolute path of a tree of a workspace.
pub fn tree_path(root: &Path, tree: &str) -> PathBuf {
    if tree.is_empty() {
        root.to_path_buf()
    } else {
        canon_lenient(&root.join(tree))
    }
}

/// A path inside a tree: relative, `/` separated, no `..`, no empty part.
pub fn valid_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains('\0')
        && !path.as_bytes().get(1).is_some_and(|b| *b == b':')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths_climb_out_of_the_root() {
        assert_eq!(relative(Path::new("/a/b"), Path::new("/a/b/c/d")), "c/d");
        assert_eq!(relative(Path::new("/a/b"), Path::new("/a/x")), "../x");
        assert_eq!(relative(Path::new("/a/b"), Path::new("/a/b")), "");
    }

    #[test]
    fn valid_relative_refuses_escapes() {
        for bad in ["", "/a", "../a", "a/../b", "a//b", "a/./b", "C:/a", "a\\b"] {
            assert!(!valid_relative(bad), "{bad}");
        }
        assert!(valid_relative("src/a.rs"));
    }

    #[test]
    fn only_git_metadata_identifies_a_repository() {
        let dir = tempfile::tempdir().unwrap();
        let main = canonicalize(dir.path()).unwrap().join("main");
        let child = main.join("child");
        fs::create_dir_all(child.join(".git")).unwrap();
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let found = resolve(&child);
        assert_eq!(found.root, main);
        assert_eq!(found.gitdir, Some(main.join(".git")));

        fs::remove_dir(child.join(".git")).unwrap();
        fs::write(child.join(".git"), "not a gitdir line\n").unwrap();
        assert_eq!(resolve(&child).root, main);

        let admin = main.join(".git/worktrees/wt");
        fs::create_dir_all(&admin).unwrap();
        fs::write(admin.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
        let wt = main.parent().unwrap().join("wt");
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), "gitdir: ../main/.git/worktrees/wt\n").unwrap();
        let found = resolve(&wt);
        assert_eq!(found.root, main);
        assert_eq!(found.tree_abs, wt);
        assert_eq!(found.tree, "../wt");
        assert_eq!(found.gitdir, Some(admin));
    }

    #[test]
    fn the_home_folder_is_no_checkout_and_a_repository_below_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let home = canonicalize(dir.path()).unwrap().join("me");
        let (notes, repo) = (home.join("notes"), home.join("code/app"));
        for git in [home.join(".git"), repo.join(".git")] {
            fs::create_dir_all(&git).unwrap();
            fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        }
        fs::create_dir_all(&notes).unwrap();
        fs::create_dir_all(repo.join("src")).unwrap();
        let homes = [home.clone()];
        for folder in [&notes, &home] {
            let found = resolve_below(folder, &homes);
            assert_eq!((&found.root, &found.gitdir), (folder, &None));
        }
        assert_eq!(resolve_below(&repo.join("src"), &homes).root, repo);
        assert_eq!(resolve_below(&notes, &[]).root, home);
    }

    #[test]
    fn a_stray_empty_git_folder_does_not_make_a_repository_root() {
        let dir = tempfile::tempdir().unwrap();
        let stray = canonicalize(dir.path()).unwrap().join("stray");
        let sub = stray.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir(stray.join(".git")).unwrap();
        let found = resolve(&sub);
        assert_ne!(found.root, stray);
        assert_ne!(found.gitdir, Some(stray.join(".git")));
        // With the HEAD file git requires, the same folder is the root.
        fs::write(stray.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let found = resolve(&sub);
        assert_eq!(found.root, stray);
        assert_eq!(found.gitdir, Some(stray.join(".git")));
    }

    #[cfg(windows)]
    #[test]
    fn windows_drive_and_unc_paths_use_native_spelling() {
        assert_eq!(
            clean(PathBuf::from(r"\\?\c:\Repo\src")),
            PathBuf::from(r"C:\Repo\src")
        );
        assert_eq!(
            clean(PathBuf::from(r"\\?\UNC\server\share\Repo")),
            PathBuf::from(r"\\server\share\Repo")
        );
        assert_eq!(
            clean(PathBuf::from("c:/Repo/src")).as_os_str(),
            r"C:\Repo\src"
        );
    }
}
