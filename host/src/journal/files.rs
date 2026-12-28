//! `journal.file` (docs/extension.md section 22.1): a file of a checkout as it is on the disk now,
//! for a window on another computer that shows it read-only.
use super::{Shared, paths};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    changes::data::MAX_TEXT,
    coded,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs::File,
    io::{ErrorKind as Io, Read},
    path::Path,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FileParams {
    workspace: String,
    path: String,
    #[serde(default)]
    tree: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct FileView {
    /// Relative to the tree, as it was asked for.
    pub path: String,
    /// The tree as the journal names it.
    pub tree: String,
    /// `None` for a file that is binary, not UTF-8 or above 2 MiB.
    pub text: Option<String>,
    /// The SHA-256 of the bytes; `None` above 2 MiB, which is not read.
    pub hash: Option<String>,
    pub size: u64,
}

/// Reads outside the journal's lock: the disk may be slow.
pub(super) fn file(shared: &Shared, q: &FileParams) -> ApiResult<FileView> {
    let root = shared.with(|j| j.workspace_root_of(&q.workspace))?;
    read(Path::new(&root), &q.tree, &q.path)
}

fn no_file(path: &str) -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "file.refused.none",
            json!({ "path": path }),
            format!("There is no file at {path}.")
        ),
    )
}

fn read(root: &Path, tree: &str, path: &str) -> ApiResult<FileView> {
    if !paths::valid_relative(path) {
        return Err(fail(ErrorKind::Invalid, "The path is not valid."));
    }
    let root = paths::canon_lenient(root);
    let dir = paths::tree_path(&root, tree);
    let tree = if dir == root {
        String::new()
    } else {
        // Another tree is a worktree of the same repository.
        let found = paths::resolve(&dir);
        if found.root != root || found.tree_abs != dir {
            return Err(refuse(
                ErrorKind::Invalid,
                coded!(
                    "file.refused.otherTree",
                    json!({}),
                    "This folder is not a checkout of the project."
                ),
            ));
        }
        found.tree
    };
    let full = dir.join(path);
    if paths::inside(&dir, &full).is_none() {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "file.refused.linkOut",
                json!({ "path": path }),
                format!("{path} is a link that leaves the project, so LEMON does not open it.")
            ),
        ));
    }
    let failed = |e: &std::io::Error| match e.kind() {
        Io::NotFound | Io::NotADirectory => no_file(path),
        _ => refuse(
            ErrorKind::Invalid,
            coded!(
                "file.refused.unreadable",
                json!({ "path": path }),
                format!("LEMON cannot read {path}.")
            ),
        ),
    };
    let meta = std::fs::metadata(&full).map_err(|e| failed(&e))?;
    if !meta.is_file() {
        return Err(no_file(path));
    }
    let mut view = FileView {
        path: path.to_owned(),
        tree,
        text: None,
        hash: None,
        size: meta.len(),
    };
    let limit = MAX_TEXT as u64;
    if view.size > limit {
        return Ok(view);
    }
    let mut bytes = Vec::new();
    File::open(&full)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|e| failed(&e))?;
    // It may have grown since.
    view.size = view.size.max(bytes.len() as u64);
    if bytes.len() > MAX_TEXT {
        return Ok(view);
    }
    view.hash = Some(crate::domain::digest(&bytes));
    view.size = bytes.len() as u64;
    view.text = crate::revert::text_if_text(&bytes);
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_file_is_read_with_its_hash_and_size() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("src/a.txt"), "one\nüwö\n").unwrap();
        assert_eq!(
            read(dir.path(), "", "src/a.txt").unwrap(),
            FileView {
                path: "src/a.txt".into(),
                tree: String::new(),
                text: Some("one\nüwö\n".into()),
                hash: Some(crate::domain::digest("one\nüwö\n".as_bytes())),
                size: 10,
            }
        );
    }

    #[test]
    fn a_file_with_no_text_says_its_size() {
        let dir = tempfile::tempdir().unwrap();
        for (name, bytes) in [("a.bin", &b"a\0b"[..]), ("latin1.txt", &b"\xe9t\xe9"[..])] {
            fs::write(dir.path().join(name), bytes).unwrap();
            let view = read(dir.path(), "", name).unwrap();
            assert_eq!(view.text, None, "{name}");
            assert_eq!(view.hash, Some(crate::domain::digest(bytes)));
            assert_eq!(view.size, 3);
        }
        fs::write(dir.path().join("big.txt"), "x".repeat(MAX_TEXT)).unwrap();
        assert!(read(dir.path(), "", "big.txt").unwrap().text.is_some());
        fs::write(dir.path().join("big.txt"), "x".repeat(MAX_TEXT + 1)).unwrap();
        let view = read(dir.path(), "", "big.txt").unwrap();
        assert_eq!((view.text, view.hash), (None, None));
        assert_eq!(view.size, MAX_TEXT as u64 + 1);
    }

    #[test]
    fn a_refusal_the_person_reads_has_its_code() {
        let dir = tempfile::tempdir().unwrap();
        let e = read(dir.path(), "", "none.txt").unwrap_err();
        let coded = e.coded.unwrap();
        assert_eq!(coded.code, "file.refused.none");
        assert_eq!(coded.args, json!({ "path": "none.txt" }));
        assert_eq!(coded.text, e.message);
        assert_eq!(read(dir.path(), "", "../none.txt").unwrap_err().coded, None);
    }

    #[test]
    fn what_is_no_file_of_the_project_is_refused_with_a_sentence() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(outer.path().join("secret.txt"), "s").unwrap();
        for (path, kind, message) in [
            (
                "src/none.txt",
                ErrorKind::NotFound,
                "There is no file at src/none.txt.",
            ),
            ("src", ErrorKind::NotFound, "There is no file at src."),
            (
                "../secret.txt",
                ErrorKind::Invalid,
                "The path is not valid.",
            ),
            ("/etc/hosts", ErrorKind::Invalid, "The path is not valid."),
            ("", ErrorKind::Invalid, "The path is not valid."),
        ] {
            let e = read(&root, "", path).unwrap_err();
            assert_eq!((e.kind, e.message.as_str()), (kind, message), "{path}");
        }
        // Another folder is no tree of this project.
        fs::create_dir_all(outer.path().join("other")).unwrap();
        fs::write(outer.path().join("other/a.txt"), "x").unwrap();
        let e = read(&root, "../other", "a.txt").unwrap_err();
        assert_eq!(e.message, "This folder is not a checkout of the project.");
    }

    /// A link of Windows to a file needs a right most persons do not have.
    #[cfg(unix)]
    #[test]
    fn a_link_is_followed_inside_the_project_only() {
        use std::os::unix::fs::symlink;
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("repo");
        fs::create_dir_all(&root).unwrap();
        fs::write(outer.path().join("secret.txt"), "s").unwrap();
        fs::write(root.join("a.txt"), "inside").unwrap();
        symlink("a.txt", root.join("link.txt")).unwrap();
        symlink("../secret.txt", root.join("out.txt")).unwrap();
        assert_eq!(
            read(&root, "", "link.txt").unwrap().text.as_deref(),
            Some("inside")
        );
        let e = read(&root, "", "out.txt").unwrap_err();
        assert_eq!(
            e.message,
            "out.txt is a link that leaves the project, so LEMON does not open it."
        );
    }

    /// What leads out on Windows without a right of its own: a junction, a link to a folder.
    #[cfg(windows)]
    #[test]
    fn a_junction_is_followed_inside_the_project_only() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("repo");
        fs::create_dir_all(root.join("in")).unwrap();
        fs::create_dir_all(outer.path().join("other")).unwrap();
        fs::write(outer.path().join("other/secret.txt"), "s").unwrap();
        fs::write(root.join("in/a.txt"), "inside").unwrap();
        for (link, to) in [
            ("link", root.join("in")),
            ("out", outer.path().join("other")),
        ] {
            let made = crate::background::command("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .args([root.join(link), to])
                .output()
                .unwrap();
            assert!(made.status.success());
        }
        assert_eq!(
            read(&root, "", "link/a.txt").unwrap().text.as_deref(),
            Some("inside")
        );
        let e = read(&root, "", "out/secret.txt").unwrap_err();
        assert_eq!(
            e.message,
            "out/secret.txt is a link that leaves the project, so LEMON does not open it."
        );
    }

    #[test]
    fn a_worktree_of_the_repository_is_a_tree() {
        let outer = tempfile::tempdir().unwrap();
        let main = outer.path().join("main");
        let admin = main.join(".git/worktrees/wt");
        fs::create_dir_all(&admin).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(admin.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
        let wt = outer.path().join("wt");
        fs::create_dir_all(wt.join("src")).unwrap();
        fs::write(wt.join(".git"), "gitdir: ../main/.git/worktrees/wt\n").unwrap();
        fs::write(wt.join("src/w.txt"), "in the worktree").unwrap();
        let view = read(&main, "../wt", "src/w.txt").unwrap();
        assert_eq!(view.tree, "../wt");
        assert_eq!(view.text.as_deref(), Some("in the worktree"));
        // A folder inside a checkout is not its top.
        assert!(read(&main, "../wt/src", "w.txt").is_err());
    }
}
