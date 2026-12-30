//! The folders an approval moves aside (docs/extension.md section 14.5): each stands where the result
//! writes a file, and gets a free name beside its own. They go before the first file is written and come
//! back when the approval stops, so what is in them is never lost and never written over.
use super::{
    State,
    folder::is_folder,
    held::{LONG, again},
};
use serde::Serialize;
use std::{fs, io, path::Path};

/// A folder and the name it gets, both from the root of the project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Move {
    pub from: String,
    pub to: String,
}

impl Move {
    /// Whether `path` is this folder or below it.
    pub fn takes(&self, path: &str) -> bool {
        path == self.from || self.carries(path)
    }

    /// Whether `path` is below this folder: what the Run removes there goes with it.
    pub fn carries(&self, path: &str) -> bool {
        let rest = path.strip_prefix(self.from.as_str());
        rest.is_some_and(|rest| rest.starts_with('/'))
    }
}

/// How a folder is named where it is told from a file.
pub fn named(path: &str) -> String {
    format!("{path}/")
}

fn stands(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// The names that `folders` get: `build.moved`, then `build.moved-2` and on. A name is free when nothing
/// stands there and the result, `files` being all of its paths, has nothing there. A disk can ignore case.
pub fn moves(repo: &Path, folders: Vec<String>, files: &[&str]) -> Vec<Move> {
    let of_the_result: Vec<String> = files.iter().map(|path| path.to_lowercase()).collect();
    let is_free = |to: &str| {
        let own = to.to_lowercase();
        let mut rests = of_the_result
            .iter()
            .filter_map(|path| path.strip_prefix(&own));
        !rests.any(|rest| rest.is_empty() || rest.starts_with('/')) && !stands(&repo.join(to))
    };
    let moves = folders.into_iter().map(|from| {
        let first = format!("{from}.moved");
        let others = (2..).map(|number| format!("{from}.moved-{number}"));
        let mut names = std::iter::once(first.clone()).chain(others);
        Move {
            to: names.find(|to| is_free(to)).unwrap_or(first),
            from,
        }
    });
    moves.collect()
}

/// Gives a folder another name, unless something has that one by now: a rename would take the place of an
/// empty folder.
fn rename(state: &State, repo: &Path, one: &Move, back: bool) -> io::Result<()> {
    let (from, to) = match back {
        true => (&one.to, &one.from),
        false => (&one.from, &one.to),
    };
    let (from, to) = (repo.join(from), repo.join(to));
    again(LONG, || {
        if stands(&to) {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        state.faults.check(&named(&one.from), back)?;
        fs::rename(&from, &to)
    })
}

/// Moves a folder aside.
pub fn go(state: &State, repo: &Path, one: &Move) -> io::Result<()> {
    rename(state, repo, one, false)
}

/// What came of moving a folder back.
pub enum Back {
    /// It is where it was.
    Done,
    /// It still has the other name.
    Stays,
    /// Somebody moved or removed it.
    Gone,
}

/// Moves a folder back, if it was moved.
pub fn back(state: &State, repo: &Path, one: &Move) -> Back {
    if !is_folder(&repo.join(&one.to)) {
        return match is_folder(&repo.join(&one.from)) {
            true => Back::Done,
            false => Back::Gone,
        };
    }
    match rename(state, repo, one, true) {
        Ok(()) => Back::Done,
        Err(e) => {
            eprintln!("LEMON host: Runs: {} could not be moved back: {e}", one.to);
            Back::Stays
        }
    }
}

/// How the next host finds a folder that an approval was to move aside.
#[derive(Debug, PartialEq, Eq)]
pub enum Found {
    Moved,
    /// It is where it was, and its new name is free.
    Due,
    /// Somebody made a folder there again, or took the name.
    Changed,
}

pub fn look(repo: &Path, one: &Move) -> Found {
    match (
        is_folder(&repo.join(&one.from)),
        stands(&repo.join(&one.to)),
    ) {
        (false, _) => Found::Moved,
        (true, false) => Found::Due,
        (true, true) => Found::Changed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // RN41
    #[test]
    fn a_folder_gets_the_first_name_that_nothing_has() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        let name = |files: &[&str]| {
            let moves = moves(repo, vec!["a/build".to_owned()], files);
            moves.into_iter().map(|one| one.to).collect::<Vec<_>>()
        };
        assert_eq!(name(&["a/build"]), ["a/build.moved"]);
        assert_eq!(name(&["a/build", "a/build.movedx"]), ["a/build.moved"]);
        assert_eq!(name(&["a/build", "a/Build.moved/b"]), ["a/build.moved-2"]);
        fs::create_dir_all(repo.join("a/build.moved")).unwrap();
        fs::write(repo.join("a/build.moved-3"), "").unwrap();
        assert_eq!(name(&["a/build.moved-2"]), ["a/build.moved-4"]);
    }

    // RN41
    #[test]
    fn a_folder_takes_what_is_below_it_and_nothing_else() {
        let one = Move {
            from: "a/b".to_owned(),
            to: "a/b.moved".to_owned(),
        };
        assert!(one.takes("a/b") && one.takes("a/b/c"));
        assert!(one.carries("a/b/c") && !one.carries("a/b"));
        assert!(!one.takes("a/bc") && !one.takes("a"));
    }
}
