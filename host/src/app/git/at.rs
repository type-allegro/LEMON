//! `branch.at` (docs/desktop.md section 9.1, docs/inside.md section 8): a new branch with the files of an
//! earlier moment, those that the undo of a preview would leave in the folder.
//!
//! The commit is made through an index and a folder of the host's own. The folder of the person, their
//! index, the checked-out branch and the preview stay as they are, and no hook and no watcher of the
//! repository runs.
use super::{
    Place,
    branch::all,
    first::Scratch,
    read::Config,
    run::{Git, last_lines, without_hooks},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    app::App,
    coded,
    coderun::{
        self,
        git::{self as engine, Out},
    },
    journal::{Shared, internal, resolve},
    revert::{self, Leaf, Reverts},
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::Path, sync::Arc};

/// The folder of the branches, and the start of a name where a branch has the name of the folder.
const FOLDER: &str = "lemon";

#[derive(Serialize)]
struct Made {
    branch: String,
    commit: String,
    /// How many files differ from the folder.
    files: usize,
}

/// git with the index of the host's own. Nothing the repository names runs but the filters its files are
/// stored with, and the index is one file.
fn ask(git: &Git<'_>, args: &[&str], input: Option<&[u8]>) -> Out {
    let own = ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false"];
    git.ask_of(&without_hooks(&[&own, args].concat()), input)
}

/// As `ask`, for a step without which there is no branch.
fn must(git: &Git<'_>, args: &[&str], input: Option<&[u8]>) -> ApiResult<Out> {
    let out = ask(git, args, input);
    if out.ok { Ok(out) } else { Err(failed(&out)) }
}

fn failed(out: &Out) -> ApiError {
    coderun::not_captured(engine::failure("for a branch", out))
}

/// `branch.at`: `preview` is its ID and the digest that the person saw.
pub fn at(
    app: &App,
    journal: &Shared,
    place: &Place,
    preview: (&str, &str),
    now: i64,
) -> ApiResult<Value> {
    let found = resolve(&place.root);
    let top = found.tree_abs;
    let head = coderun::can_begin(&top)?.head;
    // An `App` without a host has previews of its own, which are none.
    let reverts = (app.reverts).get_or_init(|| Arc::new(Reverts::new(journal.root())));
    let leaves = revert::leaves(reverts, journal, &place.project, preview, now)?;

    let scratch = Scratch::new(journal)?;
    let git = Git::at(&top).with("GIT_INDEX_FILE", scratch.index());
    must(&git, &["read-tree", &head], None)?;
    let below = leaves.root.strip_prefix(&top).unwrap_or(Path::new(""));
    let files = leaves.files.into_iter().map(|leaf| Leaf {
        path: below.join(&leaf.path).to_string_lossy().replace('\\', "/"),
        ..leaf
    });
    let files = kept(&git, files.collect())?;
    must(&git, &["add", "-A"], None)?;
    let folder = must(&git, &["write-tree"], None)?.line();
    let gitdir = found.gitdir.ok_or_else(|| internal(()))?;
    put(&git, &scratch, &gitdir, &head, &files)?;
    let tree = must(&git, &["write-tree"], None)?.line();

    let (name, said) = words(journal, leaves.moment)?;
    let commit = engine::commit_tree(&top, &tree, &head, &format!("Files as of {said}"));
    let commit = commit.map_err(coderun::not_captured)?;
    let differs = engine::diff_files(&top, &folder, &tree).map_err(coderun::not_captured)?;
    let made = Made {
        branch: branch(&Git::at(&top), &name, &commit)?,
        files: differs.len(),
        commit,
    };
    serde_json::to_value(made).map_err(internal)
}

/// Those of the files that can be in a commit of this checkout: none of another checkout, of another
/// repository in the folder or of git itself, and none that git ignores and the last commit does not have.
/// A branch is pushed, and a file such as `.env` never was meant to be. The index has the last commit.
fn kept(git: &Git<'_>, mut files: Vec<Leaf>) -> ApiResult<Vec<Leaf>> {
    let is_of_git = |path: &str| {
        path.split('/')
            .any(|part| part.eq_ignore_ascii_case(".git"))
    };
    let is_inside = |path: &str| {
        let mut above = path.match_indices('/').map(|(at, _)| &path[..at]);
        above.any(|folder| git.folder().join(folder).join(".git").exists())
    };
    files.retain(|leaf| leaf.tree.is_empty() && !is_of_git(&leaf.path) && !is_inside(&leaf.path));
    let paths: Vec<&str> = files.iter().map(|leaf| leaf.path.as_str()).collect();
    let args = ["check-ignore", "-z", "--stdin"];
    let out = ask(git, &args, Some(paths.join("\0").as_bytes()));
    // It ends with 1 when none of them is ignored.
    if !out.ok && out.code != Some(1) {
        return Err(failed(&out));
    }
    let text = out.text();
    let ignored: HashSet<&str> = text.split('\0').collect();
    files.retain(|leaf| !ignored.contains(leaf.path.as_str()));
    Ok(files)
}

/// Puts the files into the index as the undo would leave them in the folder.
fn put(
    git: &Git<'_>,
    scratch: &Scratch,
    gitdir: &Path,
    head: &str,
    files: &[Leaf],
) -> ApiResult<()> {
    // What goes comes first: a file can then stand where a folder was.
    let none = "0".repeat(head.len());
    let (gone, stays): (Vec<_>, Vec<_>) = files.iter().partition(|leaf| leaf.bytes.is_none());
    let mut entries: String = gone
        .iter()
        .map(|leaf| format!("0 {none}\t{}\0", leaf.path))
        .collect();
    let folder = scratch.path().join("files");
    fs::create_dir(&folder).map_err(internal)?;
    let mut written: Vec<&Leaf> = Vec::new();
    for leaf in stays {
        let bytes = leaf.bytes.as_deref().unwrap_or_default();
        if leaf.kind.as_deref() == Some("link") {
            let args = ["hash-object", "-w", "--stdin", "--no-filters"];
            let id = must(git, &args, Some(bytes))?.line();
            entries.push_str(&format!("120000 {id}\t{}\0", leaf.path));
            continue;
        }
        let path = folder.join(&leaf.path);
        let above = path.parent().unwrap_or(&folder);
        fs::create_dir_all(above).map_err(internal)?;
        fs::write(&path, bytes).map_err(internal)?;
        written.push(leaf);
    }
    let set = ["update-index", "-z", "--index-info"];
    must(git, &set, Some(entries.as_bytes()))?;

    // git reads them from a folder of its own with the filters and the line endings of the repository. What
    // the undo says of the right to run a file counts, and else what the index has of it.
    let beside = Git::at(&folder)
        .with("GIT_DIR", gitdir)
        .with("GIT_WORK_TREE", &folder)
        .with("GIT_INDEX_FILE", scratch.index());
    for (kind, mode) in [
        (Some("program"), Some("--chmod=+x")),
        (Some("file"), Some("--chmod=-x")),
        (None, None),
    ] {
        let of_kind = written.iter().filter(|leaf| leaf.kind.as_deref() == kind);
        let paths: Vec<&str> = of_kind.map(|leaf| leaf.path.as_str()).collect();
        if paths.is_empty() {
            continue;
        }
        let mut args = vec!["-c", "core.fileMode=false", "-c", "core.symlinks=true"];
        args.extend(["update-index", "--add", "--replace"]);
        args.extend(mode);
        args.extend(["-z", "--stdin"]);
        must(&beside, &args, Some(paths.join("\0").as_bytes()))?;
    }
    Ok(())
}

/// The moment in the time of this computer, for the name of the branch and for the message.
fn words(journal: &Shared, moment: i64) -> ApiResult<(String, String)> {
    journal.with(|j| {
        j.db()
            .query_row(
                "SELECT strftime('%Y-%m-%d-%H%M', ?1, 'unixepoch', 'localtime'),
                        strftime('%Y-%m-%d %H:%M', ?1, 'unixepoch', 'localtime')",
                [moment.div_euclid(1000)],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(internal)
    })
}

/// Makes the branch `lemon/<moment>` at the commit, with a number behind it when that is taken, and answers
/// its name.
fn branch(git: &Git<'_>, moment: &str, commit: &str) -> ApiResult<String> {
    let known = all(git, &Config::of(git)?)?;
    let own = known.iter().filter(|branch| branch.remote.is_none());
    let own: Vec<&str> = own.map(|branch| branch.name.as_str()).collect();
    // git keeps no branch below the name of another one.
    let wanted = match own.iter().any(|name| name.eq_ignore_ascii_case(FOLDER)) {
        true => format!("{FOLDER}-{moment}"),
        false => format!("{FOLDER}/{moment}"),
    };
    let is_taken = |name: &str| {
        let mut rests = own.iter().filter_map(|own| own.strip_prefix(name));
        rests.any(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    let none = "0".repeat(commit.len());
    let mut number = 1;
    loop {
        let name = match number {
            1 => wanted.clone(),
            _ => format!("{wanted}-{number}"),
        };
        number += 1;
        if is_taken(&name) {
            continue;
        }
        // It is made only where there is none: another program can have taken the name meanwhile.
        let full = format!("refs/heads/{name}");
        let out = git.ask(&without_hooks(&["update-ref", &full, commit, &none]));
        if out.ok {
            return Ok(name);
        }
        if !git.ask(&["rev-parse", "--verify", "--quiet", &full]).ok {
            return Err(not_made(&name, &out));
        }
    }
}

fn not_made(branch: &str, out: &Out) -> ApiError {
    let lines = last_lines(out.stderr.as_bytes());
    refuse(
        ErrorKind::Conflict,
        coded!(
            "branch.refused.notMade",
            json!({ "branch": branch, "lines": lines }),
            format!("git could not make the branch {branch}:\n{lines}")
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leaf(path: &str, kind: Option<&str>, text: Option<&str>) -> Leaf {
        Leaf {
            tree: String::new(),
            path: path.to_owned(),
            kind: kind.map(str::to_owned),
            bytes: text.map(|text| text.as_bytes().to_vec()),
        }
    }

    #[test]
    fn the_index_gets_what_the_undo_leaves_and_git_can_keep() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Shared::open(&dir.path().join("data"));
        let repo = dir.path().join("repo");
        let write = |path: &str, text: &str| {
            let path = repo.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        for (path, text) in [
            (".gitignore", "*.log\n"),
            ("a/b.txt", "b\n"),
            ("gone.txt", "gone\n"),
            ("kept.log", "kept\n"),
            ("run.sh", "run\n"),
            ("same.txt", "same\n"),
        ] {
            write(path, text);
        }
        let own = Git::at(&repo);
        own.must(&["init", "-q"], None).unwrap();
        own.must(&["add", "-A", "-f"], None).unwrap();
        let who = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
        let commit = [&who[..], &["commit", "-q", "-m", "First"]].concat();
        own.must(&commit, None).unwrap();
        let head = own.must(&["rev-parse", "HEAD"], None).unwrap().line();
        write("inner/.git/HEAD", "");

        let elsewhere = Leaf {
            tree: "copy".to_owned(),
            ..leaf("same.txt", None, Some("of another checkout"))
        };
        let files = vec![
            leaf("a", Some("file"), Some("a file\n")),
            leaf("a/b.txt", None, None),
            leaf("b/link", Some("link"), Some("../same.txt")),
            leaf("gone.txt", None, None),
            leaf("kept.log", None, Some("then\n")),
            leaf("new.txt", None, Some("new\n")),
            leaf("run.sh", Some("program"), Some("run\n")),
            leaf("other.log", None, Some("ignored\n")),
            leaf(".git/config", None, Some("of git\n")),
            leaf("inner/x.txt", None, Some("of another repository\n")),
            elsewhere,
        ];
        let scratch = Scratch::new(&journal).unwrap();
        let git = Git::at(&repo).with("GIT_INDEX_FILE", scratch.index());
        must(&git, &["read-tree", &head], None).unwrap();
        let files = kept(&git, files).unwrap();
        put(&git, &scratch, &repo.join(".git"), &head, &files).unwrap();
        let out = must(&git, &["ls-files", "--stage"], None).unwrap().text();
        let found: Vec<(String, &str, String)> = out
            .lines()
            .map(|line| {
                let (entry, path) = line.split_once('\t').unwrap();
                let mut parts = entry.split(' ');
                let (mode, id) = (parts.next().unwrap(), parts.next().unwrap());
                let text = must(&git, &["cat-file", "blob", id], None).unwrap().text();
                (mode.to_owned(), path, text)
            })
            .collect();
        let found: Vec<(&str, &str, &str)> = (found.iter())
            .map(|(mode, path, text)| (mode.as_str(), *path, text.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                ("100644", ".gitignore", "*.log\n"),
                ("100644", "a", "a file\n"),
                ("120000", "b/link", "../same.txt"),
                ("100644", "kept.log", "then\n"),
                ("100644", "new.txt", "new\n"),
                ("100755", "run.sh", "run\n"),
                ("100644", "same.txt", "same\n"),
            ]
        );
    }
}
