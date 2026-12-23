//! The copies an approval keeps of what stands at the paths it writes (docs/extension.md section
//! 14.5), in `tmp/coderun/apply-<run>/` until it ended: each under its number in the write set, the
//! list of the paths, and the mark of an approval that stopped. A disk that is full takes no new file, so
//! the room of the mark is taken together with the copies.
use super::{
    files::take_away,
    held::{LONG, again},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

/// The mark of an approval that stopped: whatever is in it, no host applies the Run. It holds the
/// sentence for the Run page when that could be written.
pub const MARK: &str = "stopped";
/// The mark before the approval stops, as long as it may get.
const ROOM: &str = "stopping";
const ROOM_BYTES: usize = 16 * 1024;
/// The checkout and the paths of the copies.
const LIST: &str = "list.json";
/// The ending of a copy that is the only one LEMON knows of, while it is still here.
const ONLY: &str = "only";

#[derive(Default, Serialize, Deserialize)]
struct List {
    repo: String,
    files: Vec<String>,
}

/// The list of the copies in `dir` or of those it left.
fn list_of(path: &Path) -> List {
    let bytes = fs::read(path).unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

/// Keeps the bytes of `files`, the paths of the write set with what stands there now, and takes the
/// room of the mark. Nothing of an approval before may stay: its mark would stand for this one.
pub fn keep(dir: &Path, repo: &Path, files: &[(&str, Option<&[u8]>)]) -> io::Result<()> {
    forget(dir, LONG);
    if dir.try_exists()? {
        return Err(io::Error::other(format!(
            "{} is still there",
            dir.display()
        )));
    }
    fs::create_dir_all(dir)?;
    for (index, (_, bytes)) in files.iter().enumerate() {
        if let Some(bytes) = bytes {
            fs::write(copy(dir, index), bytes)?;
        }
    }
    let list = List {
        repo: repo.to_string_lossy().into_owned(),
        files: files.iter().map(|(path, _)| (*path).to_owned()).collect(),
    };
    fs::write(dir.join(LIST), serde_json::to_vec(&list)?)?;
    let mut room = fs::File::create(dir.join(ROOM))?;
    room.write_all(&[b' '; ROOM_BYTES])?;
    room.sync_all()
}

/// The place of the copy of the file with this number in the write set.
pub fn copy(dir: &Path, index: usize) -> PathBuf {
    dir.join(index.to_string())
}

/// What stood at `name` and could not be put back stays with LEMON when the approval ends: it may be
/// the only copy.
pub fn set_aside(dir: &Path, index: usize, name: &str) {
    let copy = copy(dir, index);
    if !copy.exists() || hand_over(dir, &copy, name) {
        return;
    }
    // A full disk has no room for the folders above it: it waits here for the end (`forget`).
    let _ = again(LONG, || fs::rename(&copy, copy.with_extension(ONLY)));
}

/// Moves a copy to its path below `apply-<run>.left/`, where another one stays as it is.
fn hand_over(dir: &Path, copy: &Path, name: &str) -> bool {
    let left = dir.with_extension("left").join(name);
    let moved = match fs::read(&left) {
        Ok(there) => fs::read(copy).is_ok_and(|bytes| bytes == there) && take_away(copy).is_ok(),
        Err(_) => left
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| again(LONG, || fs::rename(copy, &left)))
            .is_ok(),
    };
    if moved {
        eprintln!(
            "LEMON host: Runs: what stood in {name} before is in {}",
            left.display()
        );
    }
    moved
}

/// The copies in `dir` by their numbers, those that are the only ones or the others.
fn copies(dir: &Path, only: bool) -> Vec<(usize, PathBuf)> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|e| e == ONLY) == only)
        .filter_map(|path| Some((path.file_stem()?.to_str()?.parse().ok()?, path)))
        .collect()
}

/// Says on disk that the approval stopped, for a host that starts before the journal has it: it must not
/// apply the Run. Every file is back by now, or set aside. The mark comes first and needs no room; the
/// sentence `notice` then has the room of the copies nobody needs any more; `fault` is what a test puts
/// before each try to write it.
pub fn stop(dir: &Path, notice: &Value, fault: impl Fn() -> io::Result<()>) -> io::Result<()> {
    let mark = dir.join(MARK);
    if !mark.exists() {
        fs::create_dir_all(dir)?;
        again(LONG, || fs::rename(dir.join(ROOM), &mark)).or_else(|_| fs::write(&mark, ""))?;
    }
    for (_, copy) in copies(dir, false) {
        let _ = take_away(&copy);
    }
    if stopped(dir).flatten().as_ref() == Some(notice) {
        return Ok(());
    }
    again(LONG, || {
        fault()?;
        let mut file = fs::OpenOptions::new().write(true).open(&mark)?;
        let bytes = notice.to_string().into_bytes();
        file.write_all(&bytes)?;
        // What stood there may be longer.
        file.set_len(bytes.len() as u64)?;
        file.sync_all()
    })
}

/// Whether the approval stopped, and the sentence it left when that can be read.
pub fn stopped(dir: &Path) -> Option<Option<Value>> {
    let mark = dir.join(MARK);
    if matches!(mark.try_exists(), Ok(false)) {
        return None;
    }
    let bytes = fs::read(mark).unwrap_or_default();
    Some(serde_json::from_slice(&bytes).ok())
}

/// Removes what an approval that ended kept, `tries` times while a program holds a part of it: the pass
/// of the Runs comes by for what is left. A copy that is the only one goes to its place in
/// `apply-<run>.left/` now, and stays where it is when that fails again.
pub fn forget(dir: &Path, tries: usize) {
    let list = list_of(&dir.join(LIST));
    let mut stays = false;
    for (index, copy) in copies(dir, true) {
        let name = list.files.get(index);
        stays |= !name.is_some_and(|name| hand_over(dir, &copy, name));
    }
    if stays {
        return;
    }
    if dir.with_extension("left").exists() {
        // It says whose files those are.
        let _ = fs::rename(dir.join(LIST), dir.with_extension("left.json"));
    }
    let _ = again(tries, || fs::remove_dir_all(dir));
}

/// The checkout the copies of an approval came from, by the list it kept or left.
pub fn repo_of(dir: &Path) -> Option<PathBuf> {
    let lists = [dir.join(LIST), dir.with_extension("left.json")];
    let mut repos = lists.iter().map(|list| list_of(list).repo);
    repos.find(|repo| !repo.is_empty()).map(PathBuf::from)
}

/// Removes what an approval kept that no Run in the journal knows of. Nobody can say how far it came, so
/// each copy may be the only one: those the person `has`, by their path and bytes, go, and the others go
/// to `apply-<run>.left/`.
pub fn rescue(dir: &Path, tries: usize, has: impl Fn(&str, &[u8]) -> bool) {
    let list = list_of(&dir.join(LIST));
    for (index, copy) in copies(dir, false) {
        let known = list.files.get(index).is_some_and(|name| {
            let bytes = fs::read(&copy);
            bytes.is_ok_and(|bytes| has(name, &bytes))
        });
        let done = if known {
            take_away(&copy)
        } else {
            fs::rename(&copy, copy.with_extension(ONLY))
        };
        if done.is_err() {
            return;
        }
    }
    forget(dir, tries);
}

/// Removes from `apply-<run>.left/` each copy the person `has`, by its path and bytes, with the folders
/// that hold nothing then. The others stay.
pub fn tidy(dir: &Path, has: impl Fn(&str, &[u8]) -> bool) {
    fn walk(at: &Path, name: &str, has: &impl Fn(&str, &[u8]) -> bool) {
        for entry in fs::read_dir(at).into_iter().flatten().flatten() {
            let path = entry.path();
            let Some(own) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let name = if name.is_empty() {
                own
            } else {
                format!("{name}/{own}")
            };
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => walk(&path, &name, has),
                Ok(kind)
                    if kind.is_file() && fs::read(&path).is_ok_and(|bytes| has(&name, &bytes)) =>
                {
                    let _ = take_away(&path);
                }
                _ => {}
            }
        }
        // Only an empty folder goes.
        let _ = fs::remove_dir(at);
    }
    let left = dir.with_extension("left");
    walk(&left, "", &has);
    if matches!(left.try_exists(), Ok(false)) {
        let _ = take_away(&dir.with_extension("left.json"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn kept(dir: &Path) -> PathBuf {
        let kept = dir.join("apply-cr-1");
        let files = [
            ("a.txt", Some(&b"one"[..])),
            ("new.txt", None),
            ("deep/b.txt", Some(b"two")),
        ];
        keep(&kept, dir, &files).unwrap();
        kept
    }

    fn listed(dir: &Path) -> Vec<String> {
        let entries = fs::read_dir(dir).into_iter().flatten().flatten();
        let mut names: Vec<String> = entries
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_mark_needs_no_room_and_counts_without_its_sentence() {
        let dir = tempfile::tempdir().unwrap();
        let kept = kept(dir.path());
        assert_eq!(listed(&kept), ["0", "2", "list.json", "stopping"]);
        assert_eq!(stopped(&kept), None);
        let full = || Err(io::ErrorKind::StorageFull.into());
        assert!(stop(&kept, &json!({"text": "why"}), full).is_err());
        assert_eq!(stopped(&kept), Some(None));
        assert_eq!(listed(&kept), ["list.json", "stopped"]);
        // The disk has room again.
        stop(&kept, &json!({"text": "why"}), || Ok(())).unwrap();
        assert_eq!(stopped(&kept), Some(Some(json!({"text": "why"}))));
        // A shorter sentence leaves nothing of a longer one.
        for text in ["why, and at length", "no"] {
            stop(&kept, &json!({ "text": text }), || Ok(())).unwrap();
            assert_eq!(stopped(&kept), Some(Some(json!({ "text": text }))));
        }
        // Half a sentence is a mark too.
        fs::write(kept.join(MARK), "{\"text\": \"wh").unwrap();
        assert_eq!(stopped(&kept), Some(None));
        forget(&kept, LONG);
        assert!(listed(dir.path()).is_empty());
    }

    /// The folder for the copy cannot be made: the copy is there until it can.
    #[test]
    fn the_only_copy_of_a_file_is_never_removed() {
        let dir = tempfile::tempdir().unwrap();
        let kept = kept(dir.path());
        let left = dir.path().join("apply-cr-1.left");
        fs::write(&left, "in the way").unwrap();
        set_aside(&kept, 2, "deep/b.txt");
        stop(&kept, &json!({}), || Ok(())).unwrap();
        forget(&kept, LONG);
        assert!(
            keep(&kept, dir.path(), &[]).is_err(),
            "no other approval takes its place"
        );
        assert_eq!(fs::read(kept.join("2.only")).unwrap(), b"two");
        assert_eq!(stopped(&kept), Some(Some(json!({}))));
        fs::remove_file(&left).unwrap();
        forget(&kept, LONG);
        assert_eq!(fs::read(left.join("deep/b.txt")).unwrap(), b"two");
        assert_eq!(
            listed(dir.path()),
            ["apply-cr-1.left", "apply-cr-1.left.json"]
        );
        // Another copy of the same path does not replace it, and the same one is not kept twice.
        let keeps = |bytes: &'static [u8]| {
            keep(&kept, dir.path(), &[("deep/b.txt", Some(bytes))]).unwrap();
            set_aside(&kept, 0, "deep/b.txt");
            forget(&kept, LONG);
            fs::read(left.join("deep/b.txt")).unwrap()
        };
        assert_eq!(keeps(b"two"), b"two");
        assert!(!kept.exists());
        assert_eq!(keeps(b"three"), b"two");
        assert_eq!(fs::read(kept.join("0.only")).unwrap(), b"three");
    }

    /// The copies of an approval nobody knows of any more, as with a journal that is gone.
    #[test]
    fn what_no_run_knows_of_is_handed_over_and_goes_when_the_person_has_it() {
        let dir = tempfile::tempdir().unwrap();
        let kept = kept(dir.path());
        assert_eq!(repo_of(&kept).as_deref(), Some(dir.path()));
        rescue(&kept, LONG, |name, bytes| {
            (name, bytes) == ("a.txt", b"one")
        });
        let left = dir.path().join("apply-cr-1.left");
        assert_eq!(listed(&left), ["deep"]);
        assert_eq!(fs::read(left.join("deep/b.txt")).unwrap(), b"two");
        assert_eq!(
            repo_of(&kept).as_deref(),
            Some(dir.path()),
            "by what it left"
        );
        tidy(&kept, |_, bytes| bytes == b"one");
        assert_eq!(fs::read(left.join("deep/b.txt")).unwrap(), b"two");
        tidy(&kept, |name, bytes| (name, bytes) == ("deep/b.txt", b"two"));
        assert!(listed(dir.path()).is_empty());
        // Without its list nobody can say whose a copy is.
        fs::create_dir_all(&kept).unwrap();
        fs::write(kept.join("0"), "one").unwrap();
        rescue(&kept, LONG, |_, _| true);
        assert_eq!(listed(&kept), ["0.only"]);
    }
}
