//! Names that differ only in case (docs/extension.md section 14.5). A change can rename `README.md` to
//! `Readme.md`: for git one file goes and another comes. On a disk that ignores case (Windows, macOS)
//! both names lead to the one file that is there, so it would count as the new file standing in its own
//! way, and as the old one still being there when the new one is written. The files of one set that
//! differ only in case are therefore looked up by the very name the folder has for them.
use super::files::{self, Content};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};

/// The files of one set below `root` that are told apart by case alone.
#[derive(Debug, Default)]
pub struct Names {
    root: PathBuf,
    twins: HashSet<PathBuf>,
}

impl Names {
    /// `paths` are below `root`, all that the set writes.
    pub fn of(root: &Path, paths: impl IntoIterator<Item = PathBuf>) -> Names {
        let mut alike: HashMap<String, Vec<PathBuf>> = HashMap::new();
        for path in paths {
            let any_case = path.to_string_lossy().to_lowercase();
            alike.entry(any_case).or_default().push(path);
        }
        let twins = alike.into_values().filter(|paths| paths.len() > 1);
        Names {
            root: root.to_path_buf(),
            twins: twins.flatten().collect(),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether what answers at `path` is there under the name of another file of the set.
    pub fn taken(&self, path: &Path) -> bool {
        if !self.twins.contains(path) {
            return false;
        }
        let Ok(below) = path.strip_prefix(&self.root) else {
            return false;
        };
        let mut folder = self.root.clone();
        below.iter().any(|name| {
            let entries = fs::read_dir(&folder).into_iter().flatten().flatten();
            let names = entries.map(|entry| entry.file_name().to_string_lossy().into_owned());
            folder.push(name);
            goes_by_another(names, &name.to_string_lossy())
        })
    }

    /// Whether `path` leads to another file of the set: the disk ignores case, and has one file for both.
    pub fn one_file(&self, path: &Path) -> bool {
        self.taken(path) && fs::symlink_metadata(path).is_ok()
    }

    /// `files::word_at` of the file with this very name.
    pub fn word_at(&self, path: &Path) -> Option<&'static str> {
        (!self.taken(path)).then(|| files::word_at(path)).flatten()
    }

    /// `files::read_held` of the file with this very name.
    pub fn read(&self, path: &Path, tries: usize) -> io::Result<Content> {
        if self.taken(path) {
            return Ok(Content::Missing);
        }
        files::read_held(path, tries)
    }
}

/// Whether a folder with the entries `names` has `name` only in another case.
fn goes_by_another(names: impl Iterator<Item = String>, name: &str) -> bool {
    let any_case = name.to_lowercase();
    let mut another = false;
    for entry in names {
        if entry == name {
            return false;
        }
        another |= entry.to_lowercase() == any_case;
    }
    another
}

#[cfg(test)]
mod tests {
    use super::{
        super::{
            files::{Refused, Way, remove_folders, write},
            held::LONG,
        },
        *,
    };

    #[test]
    fn a_name_goes_by_another_only_when_the_folder_does_not_have_it() {
        let by = |names: &[&str], name| {
            goes_by_another(names.iter().map(|name| (*name).to_owned()), name)
        };
        assert!(by(&["a.txt", "README.md"], "Readme.md"));
        assert!(by(&["ÄRGER.md"], "Ärger.md"));
        assert!(!by(&["README.md", "Readme.md"], "Readme.md"));
        assert!(!by(&["README.md"], "README.md"));
        assert!(!by(&["README.txt"], "Readme.md"));
        assert!(!by(&[], "Readme.md"));
    }

    #[test]
    fn only_the_names_of_the_set_that_differ_in_case_are_looked_up_so() {
        let dir = tempfile::tempdir().unwrap();
        let at = |path: &str| dir.path().join(path);
        fs::create_dir(at("docs")).unwrap();
        fs::write(at("docs/a.md"), "one").unwrap();
        fs::write(at("README.md"), "one").unwrap();
        let paths = ["docs/a.md", "Docs/a.md", "README.md", "Readme.md", "b.txt"];
        let names = Names::of(dir.path(), paths.map(at));
        let taken = paths.map(|path| names.taken(&at(path)));
        assert_eq!(taken, [false, true, false, true, false]);
        // Whether that is one file is up to the disk.
        let ignores_case = at("readme.md").exists();
        let one_file = paths.map(|path| names.one_file(&at(path)));
        assert_eq!(one_file, [false, ignores_case, false, ignores_case, false]);
        assert_eq!(names.word_at(&at("README.md")), Some("file"));
        assert_eq!(names.word_at(&at("Readme.md")), None);
        // A person who changed the case themselves has one file, whatever a set of others calls it.
        let one = Names::of(dir.path(), [at("Readme.md"), at("docs/a.md")]);
        assert!(!one.taken(&at("Readme.md")));
        // What is there under no name is not taken either.
        fs::remove_file(at("README.md")).unwrap();
        assert!(!names.taken(&at("README.md")) && !names.taken(&at("Readme.md")));
    }

    /// The writes of an approval and of putting back, the same on a disk that ignores case.
    #[test]
    fn a_rename_of_the_case_alone_is_written_and_put_back() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let file = |text: &str| Content::File {
            bytes: text.as_bytes().to_vec(),
            mode: None,
        };
        let listed = |of: &Path| {
            let mut found: Vec<String> = fs::read_dir(of)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            found.sort();
            found
        };
        for (old, new) in [("README.md", "Readme.md"), ("docs/a.md", "Docs/a.md")] {
            let (old, new) = (root.join(old), root.join(new));
            let names = Names::of(root, [old.clone(), new.clone()]);
            fs::create_dir_all(old.parent().unwrap()).unwrap();
            fs::write(&old, "one").unwrap();
            let first = listed(root);
            let make = |path: &Path, from: &Content, to: &Content| {
                let still = |now: &Content| {
                    if now.same(from) {
                        return Ok(());
                    }
                    Err(Refused::Changed)
                };
                let way = Way {
                    temp: ".lemonade-run-test",
                    tries: LONG,
                    names: Some(&names),
                    links: true,
                    still: &still,
                };
                write(path, to, None, &way).unwrap();
                if *to == Content::Missing {
                    remove_folders(root, path, usize::MAX);
                }
                assert!(names.read(path, LONG).unwrap().same(to), "{path:?}");
            };
            // What the approval finds: the old file and no new one.
            assert!(names.read(&old, LONG).unwrap().same(&file("one")));
            assert!(names.read(&new, LONG).unwrap().same(&Content::Missing));
            // The removal comes first, and is not undone by the look at the new file.
            make(&old, &file("one"), &Content::Missing);
            make(&new, &Content::Missing, &file("two"));
            assert_eq!(names.read(&old, LONG).unwrap(), Content::Missing);
            assert_ne!(listed(root), first);
            // And back, the newest first.
            make(&new, &file("two"), &Content::Missing);
            make(&old, &Content::Missing, &file("one"));
            assert_eq!(names.read(&new, LONG).unwrap(), Content::Missing);
            assert_eq!(listed(root), first);
        }
    }
}
