//! What stands in the main checkout at the paths a Run writes (docs/extension.md section 14.5),
//! whatever git thinks of it. The digest of the folder tells of everything git looks at; an ignored
//! file (`.env`, a build output) is in no digest and in no base, so each path the Run writes is looked
//! at by itself: a file the base did not have is the person's, and no approval replaces it. Nor does a
//! file take the place of a folder that stays when the Run's removals are done.
use super::{
    aside::Move,
    files::Content,
    git::{self, FileChange, Look},
    held::SHORT,
    model::Run,
    names::Names,
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashSet},
    fs, io,
    path::Path,
};

/// How many paths a refusal names.
const NAMED: usize = 5;

/// How many files of one folder a recheck takes into its base.
const BELOW: usize = 1000;

/// What stands at each path, `None` where that cannot be read.
pub type Now = Vec<Option<Content>>;

/// What the folder holds at the path of each change, some of the Run's files (`names_of`).
pub fn now_at(names: &Names, changes: &[FileChange]) -> Now {
    let read = |c: &FileChange| names.read(&names.root().join(&c.path), SHORT).ok();
    changes.iter().map(read).collect()
}

/// The names of the files of a Run below `repo`.
pub fn names_of<'a>(repo: &Path, paths: impl IntoIterator<Item = &'a str>) -> Names {
    Names::of(repo, paths.into_iter().map(|path| repo.join(path)))
}

/// What an approval would meet, in path order.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct InTheWay {
    /// Files of the person: a recheck takes them into its base.
    pub files: Vec<String>,
    /// Folders without one, each with a slash at its end: an empty one, another repository, one that
    /// cannot be read. git keeps none of them, so no recheck settles it.
    pub folders: Vec<String>,
}

impl InTheWay {
    /// What is left of it without what `moves` take out of the way.
    pub fn without(mut self, moves: &[Move]) -> InTheWay {
        let stays = |path: &String| {
            !moves
                .iter()
                .any(|one| one.takes(path.trim_end_matches('/')))
        };
        self.files.retain(stays);
        self.folders.retain(stays);
        self
    }

    pub fn all(self) -> Vec<String> {
        let mut all = self.files;
        all.extend(self.folders);
        all.sort();
        all
    }
}

/// The paths where the folder holds something else than the base and than the result, as far as the
/// digest cannot tell: a file (or a file where a folder is to be, or the first thing in a folder where
/// a file is to be) of a path the Run adds, an ignored file of the base that changed, and what cannot
/// be read. `now` is what stands at each of the `changes`.
pub fn in_the_way(repo: &Path, changes: &[FileChange], now: &Now) -> Result<InTheWay, String> {
    let removed = removed_by(changes);
    let submodule = |c: &FileChange| c.kind() == Some("submodule");
    let mut found: BTreeSet<String> = BTreeSet::new();
    let mut folders: BTreeSet<String> = BTreeSet::new();
    let mut known: Vec<&str> = Vec::new();
    let mut looks: Vec<Look<'_>> = Vec::new();
    for (change, now) in changes.iter().zip(now).filter(|(c, _)| !submodule(c)) {
        let path = change.path.as_str();
        if let Some(above) = above(repo, path, &removed) {
            found.insert(above);
            continue;
        }
        match now {
            None => {
                found.insert(path.to_owned());
            }
            Some(_) if change.from.is_some() => known.push(path),
            Some(Content::Missing) => {
                let below = below(repo, path, &removed, 1);
                if below.files.is_empty() {
                    folders.extend(below.folders.into_iter().next());
                }
                found.extend(below.files);
            }
            Some(now) => looks.push(look(change, now)),
        }
    }
    let ignored = git::ignored(repo, &known)?;
    let hidden = |c: &FileChange| c.from.is_some() && ignored.contains(&c.path);
    let hidden = changes.iter().zip(now).filter(|(c, _)| hidden(c));
    looks.extend(hidden.filter_map(|(change, now)| Some(look(change, now.as_ref()?))));
    let unlike = git::unlike(repo, &looks)?;
    let named = looks.iter().zip(unlike).filter(|(_, unlike)| *unlike);
    found.extend(named.map(|(look, _)| look.path.to_owned()));
    Ok(InTheWay {
        files: found.into_iter().collect(),
        folders: folders.into_iter().collect(),
    })
}

/// The files a Run removes.
fn removed_by(changes: &[FileChange]) -> HashSet<&str> {
    let gone = changes.iter().filter(|c| c.to.is_none());
    gone.map(|c| c.path.as_str()).collect()
}

fn look<'a>(change: &'a FileChange, now: &'a Content) -> Look<'a> {
    Look {
        path: &change.path,
        now,
        versions: [Some(change.from.as_ref()), Some(change.to.as_ref())],
    }
}

/// How the folder stands, for the question whether `moved` has to compare again: what git says of it
/// (`git::look`), and what stands at each path the Run writes, above it and below it, which git may
/// ignore: the same places, under the same names, as `in_the_way` looks at. No content is read. Of a
/// folder with more than `BELOW` files the first ones count: `in_the_way` names the first one.
pub fn seen(names: &Names, changes: &[FileChange]) -> Result<String, String> {
    let repo = names.root();
    let mut hasher = Sha256::new();
    hasher.update(git::look(repo)?);
    let removed = removed_by(changes);
    for change in changes {
        let place = repo.join(&change.path);
        hasher.update(&change.path);
        hasher.update(above(repo, &change.path, &removed).unwrap_or_default());
        if names.taken(&place) {
            hasher.update("\0another name");
        } else if is_folder(&place) {
            for below in below(repo, &change.path, &removed, BELOW + 1).all() {
                hasher.update(&below);
                hasher.update(git::stands(&repo.join(&below)));
                hasher.update(b"\n");
            }
        } else {
            hasher.update(git::stands(&place));
        }
        hasher.update(b"\n");
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Whether the folder differs from what the Run was built on, `there` being in the way: `None` when it
/// does not, else at most five paths, and none when only its commit is another one.
pub fn moved(repo: &Path, run: &Run, there: &InTheWay) -> Result<Option<Vec<String>>, String> {
    let mut paths = there.files.clone();
    let base = &run.base;
    if git::moved(repo, &base.digest, base.kinds)? {
        paths.extend(git::changed_since_base(
            repo,
            &base.head,
            &base.commit,
            NAMED,
        ));
    } else if paths.is_empty() {
        return Ok(None);
    }
    paths.extend(there.folders.iter().cloned());
    paths.sort();
    paths.dedup();
    paths.truncate(NAMED);
    Ok(Some(paths))
}

/// Whether an answer of `moved` holds for as long as the folder looks the same (`seen`), `now` being what
/// it rests on. One without a path to name does not, and none that rests on a file that could not be
/// read: another program holds it for a moment, and no look tells when it lets go.
pub fn lasts(now: &Now, moved: Option<&Vec<String>>) -> bool {
    now.iter().all(Option::is_some) && moved.is_none_or(|paths| !paths.is_empty())
}

/// The files of the folder at `paths`, each with what is in its way: a recheck builds on them, also
/// where git ignores them.
pub fn standing(repo: &Path, paths: &BTreeSet<&str>) -> Vec<String> {
    let none = HashSet::new();
    let names = names_of(repo, paths.iter().copied());
    let mut found: BTreeSet<String> = BTreeSet::new();
    for path in paths {
        if names.taken(&repo.join(path)) {
            continue;
        }
        if let Some(above) = above(repo, path, &none) {
            found.insert(above);
        } else if is_folder(&repo.join(path)) {
            found.extend(below(repo, path, &none, BELOW).files);
        } else if fs::symlink_metadata(repo.join(path)).is_ok() {
            found.insert((*path).to_owned());
        }
    }
    found.into_iter().collect()
}

/// The folders that stand where the Run writes a file and stay there when its removals are done, in the
/// order of `changes`: those that an approval can move aside.
pub fn in_place(names: &Names, changes: &[FileChange]) -> Vec<String> {
    let removed = removed_by(changes);
    let written = (changes.iter()).filter(|c| c.to.is_some() && c.kind() != Some("submodule"));
    let paths = written.map(|c| c.path.as_str()).filter(|path| {
        let place = names.root().join(path);
        let is_kept = || !below(names.root(), path, &removed, 1).all().is_empty();
        !names.taken(&place) && is_folder(&place) && is_kept()
    });
    paths.map(str::to_owned).collect()
}

/// A folder of its own, not a link to one.
pub fn is_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// The file or link that stands where `path` needs a folder, unless the Run removes it.
fn above(repo: &Path, path: &str, removed: &HashSet<&str>) -> Option<String> {
    let folders = path.match_indices('/').map(|(at, _)| &path[..at]);
    folders
        .filter(|folder| !removed.contains(folder))
        .find(|folder| {
            let place = repo.join(folder);
            let stands = fs::symlink_metadata(&place).is_ok_and(|meta| !meta.is_dir());
            // git for Windows goes through a junction as through a folder.
            stands && (cfg!(unix) || !place.is_dir())
        })
        .map(str::to_owned)
}

/// What keeps the folder `path` where it is: the first `most` files below it that the Run does not
/// remove, in path order, and the folders met on the way that hold none, that are another repository or
/// that cannot be read. Nothing when the Run removes all there is in it.
fn below(repo: &Path, path: &str, removed: &HashSet<&str>, most: usize) -> InTheWay {
    let mut found = InTheWay::default();
    let mut open = vec![path.to_owned()];
    while let Some(next) = open.pop() {
        let place = repo.join(&next);
        if !is_folder(&place) {
            if next != path && !removed.contains(next.as_str()) {
                found.files.push(next);
                if found.files.len() == most {
                    break;
                }
            }
            continue;
        }
        let entries = fs::read_dir(&place).and_then(Iterator::collect::<io::Result<Vec<_>>>);
        let entries = entries.unwrap_or_default();
        if entries.is_empty() || place.join(".git").exists() {
            found.folders.push(format!("{next}/"));
            continue;
        }
        let mut names: Vec<String> = entries
            .iter()
            .map(|entry| format!("{next}/{}", entry.file_name().to_string_lossy()))
            .collect();
        // The last one is looked at first.
        names.sort_by(|a, b| b.cmp(a));
        open.extend(names);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coderun::git::{Blob, BlobKind};

    // RN36
    #[test]
    fn what_git_ignores_is_seen_where_the_run_writes() {
        let dir = git::tests_folder();
        let repo = dir.path();
        let init = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(repo)
            .status();
        assert!(init.unwrap().success());
        let write = |path: &str, text: &str| fs::write(repo.join(path), text).unwrap();
        write(".gitignore", "*\n");
        let changes = [FileChange {
            path: "conf/.env".to_owned(),
            status: "added",
            added: 1,
            removed: 0,
            from: None,
            to: Some(Blob {
                id: "0".repeat(40),
                kind: BlobKind::File,
                exec: false,
            }),
        }];
        let names = names_of(repo, ["conf/.env"]);
        let now = || seen(&names, &changes).unwrap();
        let mut last = now();
        type Step<'a> = (&'a str, &'a dyn Fn());
        let steps: [Step<'_>; 6] = [
            ("a file where its folder is to be", &|| write("conf", "x\n")),
            ("the folder", &|| {
                fs::remove_file(repo.join("conf")).unwrap();
                fs::create_dir(repo.join("conf")).unwrap();
            }),
            ("a file at the path", &|| write("conf/.env", "KEY=1\n")),
            ("the same file, as long as before", &|| {
                write("conf/.env", "KEY=2\n")
            }),
            ("a folder at the path", &|| {
                fs::remove_file(repo.join("conf/.env")).unwrap();
                fs::create_dir_all(repo.join("conf/.env/a/b")).unwrap();
            }),
            ("a file far below it", &|| write("conf/.env/a/b/c", "x\n")),
        ];
        for (what, step) in steps {
            step();
            let next = now();
            assert_ne!(next, last, "{what}");
            assert_eq!(now(), next, "{what}: it stands still again");
            last = next;
        }
        write("beside.txt", "x\n");
        assert_eq!(now(), last, "another ignored file is none of the Run's");
    }

    // RN36
    #[test]
    fn an_answer_that_rests_on_something_unread_does_not_last() {
        let named = vec!["a.txt".to_owned()];
        let read = vec![Some(Content::Missing)];
        assert!(lasts(&read, None));
        assert!(lasts(&read, Some(&named)));
        assert!(!lasts(&read, Some(&Vec::new())));
        assert!(!lasts(&vec![Some(Content::Missing), None], Some(&named)));
    }

    // RN36
    #[test]
    fn what_stands_beside_the_files_a_run_removes_is_seen() {
        let dir = git::tests_folder();
        let repo = dir.path();
        let init = git::run(repo, &["init", "-q"], &[]);
        assert!(init.ok, "{}", init.stderr);
        let blob = Blob {
            id: "0".repeat(40),
            kind: BlobKind::File,
            exec: false,
        };
        let change = |path: &str, from, to| FileChange {
            path: path.to_owned(),
            status: "modified",
            added: 0,
            removed: 0,
            from,
            to,
        };
        // The folder `log` with one file becomes a file.
        let changes = [
            change("log", None, Some(blob.clone())),
            change("log/a.txt", Some(blob), None),
        ];
        fs::write(repo.join(".gitignore"), "*\n").unwrap();
        fs::create_dir(repo.join("log")).unwrap();
        fs::write(repo.join("log/a.txt"), "one\n").unwrap();
        let removed = removed_by(&changes);
        let in_the_way = || below(repo, "log", &removed, 1).all();
        let names = names_of(repo, ["log", "log/a.txt"]);
        let before = seen(&names, &changes).unwrap();
        assert_eq!(in_the_way(), [""; 0]);
        fs::write(repo.join("log/z.log"), "of the person\n").unwrap();
        assert_eq!(in_the_way(), ["log/z.log"]);
        let mut last = before;
        let mut differs = |what: &str| {
            let next = seen(&names, &changes).unwrap();
            assert_ne!(next, last, "{what}");
            assert_eq!(
                seen(&names, &changes).unwrap(),
                next,
                "{what}: it stands still again"
            );
            last = next;
        };
        differs("a file beside it");
        fs::write(repo.join("log/zz.log"), "one\n").unwrap();
        differs("one more behind the first");
        fs::write(repo.join("log/zz.log"), "longer\n").unwrap();
        differs("what that one holds");
        fs::create_dir(repo.join("log/zzz")).unwrap();
        differs("an empty folder behind them");
        for n in 0..BELOW - 2 {
            fs::write(repo.join(format!("log/z{n:04}")), "").unwrap();
        }
        differs("as many as are looked at");
        fs::write(repo.join("log/zzzz"), "").unwrap();
        differs("one more than that");
    }
}
