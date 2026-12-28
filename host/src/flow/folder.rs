//! The folder a flow request is about (docs/extension.md section 12.5, "Folder"): the workspace
//! root, a git worktree of the same repository, that is one with the same git common directory,
//! or a folder inside one of them, which counts as that checkout. Each checkout has one index;
//! any other folder is refused. No git process runs: `.git`, its `gitdir:` line and the
//! `commondir` file are read, and the checkout and its tree are found by `journal::resolve`, as
//! the journal names the tree of a session working there.
use super::codes;
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
    journal::canonicalize,
};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    /// The folder on disk the index reads: the top of a checkout.
    pub root: PathBuf,
    /// The folder relative to the workspace root as the journal names trees (`sessions.tree`,
    /// `versions.tree`): empty for the root, `../wt` for a worktree beside it.
    pub tree: String,
}

fn outside() -> ApiError {
    refuse(ErrorKind::Invalid, codes::folder_outside().into())
}

/// The folder of the workspace is not on the disk any more.
pub fn missing() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "flow.refused.noFolder",
            json!({}),
            "The folder of the project is not available."
        ),
    )
}

/// The folder of a request on a workspace whose root is `workspace_root`; without `folder`,
/// the root.
pub fn resolve(workspace_root: &Path, folder: Option<&str>) -> ApiResult<Folder> {
    let root = canonicalize(workspace_root)
        .ok()
        .filter(|r| r.is_dir())
        .ok_or_else(missing)?;
    let Some(folder) = folder else {
        return Ok(Folder {
            root,
            tree: String::new(),
        });
    };
    let path = Path::new(folder);
    if folder.is_empty() || folder.len() > 4096 || folder.contains('\0') || !path.is_absolute() {
        return Err(outside());
    }
    let dir = canonicalize(path)
        .ok()
        .filter(|d| d.is_dir())
        .ok_or_else(outside)?;
    if dir == root {
        return Ok(Folder {
            root,
            tree: String::new(),
        });
    }
    // The checkout this folder is in, and its tree, as the journal names them for the sessions
    // that work here. A folder in no checkout is its own top and has no common directory.
    let checkout = crate::journal::resolve(&dir);
    let top = checkout.tree_abs;
    match (common_dir(&top), common_dir(&root)) {
        (Some(a), Some(b)) if a == b => {
            let tree = if top == root {
                String::new()
            } else if checkout.tree.is_empty() {
                return Err(outside());
            } else {
                checkout.tree
            };
            Ok(Folder { root: top, tree })
        }
        _ => Err(outside()),
    }
}

/// The git common directory of the checkout whose top level is `dir`: `<dir>/.git` for a
/// main checkout; for a worktree the `commondir` of the git directory its `.git` file names.
pub fn common_dir(dir: &Path) -> Option<PathBuf> {
    let dotgit = dir.join(".git");
    let meta = fs::symlink_metadata(&dotgit).ok()?;
    let gitdir = if meta.is_dir() && dotgit.join("HEAD").is_file() {
        dotgit
    } else if meta.is_file() {
        let text = fs::read_to_string(&dotgit).ok()?;
        let target = text.lines().next()?.trim().strip_prefix("gitdir:")?.trim();
        if target.is_empty() {
            return None;
        }
        dir.join(target)
    } else {
        return None;
    };
    let gitdir = canonicalize(&gitdir).ok()?;
    match fs::read_to_string(gitdir.join("commondir")) {
        Ok(text) if !text.trim().is_empty() => canonicalize(&gitdir.join(text.trim())).ok(),
        _ => Some(gitdir),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_is_no_checkout_has_no_common_directory() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(common_dir(dir.path()), None);
        fs::write(dir.path().join(".git"), "not a gitdir line\n").unwrap();
        assert_eq!(common_dir(dir.path()), None);
    }

    #[test]
    fn an_empty_git_folder_is_no_checkout_and_one_with_a_head_is() {
        let dir = tempfile::tempdir().unwrap();
        let dotgit = dir.path().join(".git");
        fs::create_dir(&dotgit).unwrap();
        assert_eq!(common_dir(dir.path()), None);
        fs::write(dotgit.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        assert_eq!(common_dir(dir.path()), Some(canonicalize(&dotgit).unwrap()));
    }

    #[test]
    fn relative_and_missing_folders_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["", "relative/path", "/no/such/folder/anywhere"] {
            let e = resolve(dir.path(), Some(bad)).unwrap_err();
            assert_eq!(e.kind, ErrorKind::Invalid, "{bad}");
            assert_eq!(e.message, "This folder is not part of the project.");
        }
        let root = resolve(dir.path(), None).unwrap();
        assert_eq!(root.tree, "");
        let same = resolve(dir.path(), Some(dir.path().to_str().unwrap())).unwrap();
        assert_eq!(same, root);
    }
}
