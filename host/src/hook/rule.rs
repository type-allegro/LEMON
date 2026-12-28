//! The rule file of Cursor (docs/desktop.md section 4.6). Cursor has no hook that adds text to a
//! prompt, so the first call in a project writes the guide where Cursor reads it, and a note of
//! what was written, by which Disconnect takes it back.
use super::{files, skill};
use crate::{
    coderun::held::held,
    domain::digest,
    journal::{canon_lenient, read_retrying, remove_retrying, resolve, while_held},
    wire,
};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

const RULE: &str = include_str!("../../../texts/rule-cursor.mdc");
/// Where the file goes in the folder Cursor has open, with `/` as git writes it.
const PLACE: &str = ".cursor/rules/lemonade.mdc";

/// `<root>/connect/cursor/rules/<16 hex of the rule file's path>.json`.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Note {
    path: String,
    /// Of the text that was written. A file with other bytes is somebody else's.
    sha256: String,
    /// The file that keeps git from showing the rule, and the line that was added to it. A line
    /// that was there already is not the app's.
    exclude: Option<String>,
    line: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    was: Option<Was>,
}

/// What the exclude file was before the line, where taking the line out would not bring it back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Was {
    /// There was none.
    Missing,
    /// Its last line had no end.
    Open,
}

/// Writes the rule of the project in `folder` when it has none, or an older one of the app. A
/// project that cannot be written goes without.
pub fn write(root: &Path, folder: &Path) {
    if folder.is_absolute() && folder.is_dir() {
        let _ = put(root, &canon_lenient(folder), &text());
    }
}

fn text() -> String {
    RULE.replace(skill::PLACE, skill::GUIDE)
}

fn put(root: &Path, folder: &Path, text: &str) -> Result<()> {
    let rule = folder.join(".cursor").join("rules").join("lemonade.mdc");
    let path = rule.to_string_lossy().into_owned();
    let notes = root.join("connect").join("cursor").join("rules");
    let noted = notes.join(format!("{}.json", &digest(path.as_bytes())[..16]));
    let sha256 = digest(text.as_bytes());
    let before = read_note(&noted);

    if fs::symlink_metadata(&rule).is_ok() {
        let Ok(bytes) = fs::read(&rule) else {
            return Ok(());
        };
        let there = digest(&bytes);
        let note = match before {
            Some(note) => note,
            None => match moved(&notes, &there, exclude(folder)) {
                Some((old, note)) => {
                    let note = Note { path, ..note };
                    write_note(root, &noted, &note)?;
                    let _ = fs::remove_file(old);
                    note
                }
                None => return Ok(()),
            },
        };
        if note.sha256 == sha256 || (there != note.sha256 && there != sha256) {
            return Ok(());
        }
        // An older text of the app; or this one, by a hook that ended before it wrote its note.
        if there != sha256 {
            files::replace(&rule, text)?;
        }
        return write_note(root, &noted, &Note { sha256, ..note });
    }

    // The exclude file is read before the note: another hook that writes the same rule at this
    // moment leaves its note first and its line last.
    let git = exclude(folder);
    let listed = match &git {
        Some((file, line)) => has_line(file, line)?,
        None => false,
    };
    let is_new = before.is_none();
    let known = before.filter(|note| note.line.is_some());
    let (exclude, line, was) = match (&git, known) {
        (_, Some(note)) if listed => (note.exclude, note.line, note.was),
        (Some((file, _)), _) if listed => (Some(file.to_string_lossy().into_owned()), None, None),
        (Some((file, line)), _) => (
            Some(file.to_string_lossy().into_owned()),
            Some(line.clone()),
            before_line(file)?,
        ),
        (None, _) => (None, None, None),
    };
    let note = Note {
        path,
        sha256,
        exclude,
        line,
        was,
    };
    write_note(root, &noted, &note)?;
    // Of several hooks one creates the file, and that one adds the line.
    if let Err(error) = files::create(&rule, text) {
        // A project that cannot be written has nothing that Disconnect would have to take back.
        if is_new && fs::symlink_metadata(&rule).is_err() {
            let _ = fs::remove_file(&noted);
        }
        return Err(error);
    }
    if let Some((file, line)) = git.filter(|_| !listed) {
        let added = add_line(&file, &line);
        // Without the line git shows the rule. The next call writes both.
        if added.as_ref().is_err_and(held) {
            remove_retrying(&rule)?;
            if is_new {
                let _ = remove_retrying(&noted);
            }
        }
        added?;
    }
    Ok(())
}

fn read_note(file: &Path) -> Option<Note> {
    serde_json::from_slice(&read_retrying(file).ok()?).ok()
}

/// The note of the project that stood elsewhere when the rule was written, with the exclude file it has
/// now: the folder of the note is gone, and the text (`there`) and the line are those of the note. A
/// rule that has no such note is not the app's.
fn moved(notes: &Path, there: &str, git: Option<(PathBuf, String)>) -> Option<(PathBuf, Note)> {
    let has = |line: &str| {
        git.as_ref()
            .is_some_and(|(file, own)| own == line && has_line(file, own).unwrap_or(false))
    };
    fs::read_dir(notes).ok()?.flatten().find_map(|entry| {
        let note = read_note(&entry.path())?;
        // `.cursor/rules/lemonade.mdc` below it.
        let is_gone = !Path::new(&note.path).ancestors().nth(3)?.exists();
        let is_same = note.sha256 == there && note.line.as_deref().is_none_or(has);
        let exclude = git
            .as_ref()
            .map(|(file, _)| file.to_string_lossy().into_owned());
        (is_gone && is_same).then(|| (entry.path(), Note { exclude, ..note }))
    })
}

/// Git's file of names it does not show, and the line for the rule in `folder`. A worktree reads
/// the one of its main checkout. `None` in a project without git.
fn exclude(folder: &Path) -> Option<(PathBuf, String)> {
    let found = resolve(folder);
    let git = if found.tree.is_empty() {
        found.gitdir?
    } else {
        found.root.join(".git")
    };
    let inside = folder.strip_prefix(&found.tree_abs).ok()?;
    let mut line = String::new();
    for part in inside.components() {
        line.push('/');
        for c in part.as_os_str().to_string_lossy().chars() {
            if matches!(c, '*' | '?' | '[' | ']' | '\\') {
                line.push('\\');
            }
            line.push(c);
        }
    }
    Some((git.join("info").join("exclude"), format!("{line}/{PLACE}")))
}

/// An exclude file that another program holds is an error: what it says is not known, and the next
/// call reads it.
fn has_line(file: &Path, line: &str) -> io::Result<bool> {
    match read_retrying(file) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes)
            .lines()
            .any(|there| there == line)),
        Err(error) if held(&error) => Err(error),
        Err(_) => Ok(false),
    }
}

/// The same for what it was before the line.
fn before_line(file: &Path) -> io::Result<Option<Was>> {
    match read_retrying(file) {
        Ok(bytes) => Ok((!bytes.is_empty() && !bytes.ends_with(b"\n")).then_some(Was::Open)),
        Err(error) if held(&error) => Err(error),
        Err(error) => Ok((error.kind() == io::ErrorKind::NotFound).then_some(Was::Missing)),
    }
}

/// Adds the line at the end, in one write, and leaves the rest of the file as it is.
fn add_line(file: &Path, line: &str) -> io::Result<()> {
    fs::create_dir_all(file.parent().unwrap_or(file))?;
    let start = if before_line(file)? == Some(Was::Open) {
        "\n"
    } else {
        ""
    };
    let mut to = fs::File::options();
    let mut file = while_held(6, || to.append(true).create(true).open(file))?;
    file.write_all(format!("{start}{line}\n").as_bytes())
}

fn write_note(root: &Path, noted: &Path, note: &Note) -> Result<()> {
    let folder = noted.parent().context("Invalid path")?;
    for folder in [
        root,
        &root.join("connect"),
        &root.join("connect/cursor"),
        folder,
    ] {
        wire::private_dir(folder)?;
    }
    files::replace(noted, &serde_json::to_string(note)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_whose_note_was_not_written_any_more_is_still_the_apps() {
        let dir = tempfile::tempdir().unwrap();
        let base = canon_lenient(dir.path());
        let (root, folder) = (base.join("lemonade"), base.join("work"));
        fs::create_dir(&folder).unwrap();
        let rule = folder.join(PLACE);
        put(&root, &folder, "one").unwrap();
        // A hook replaced the text and was ended before its note.
        fs::write(&rule, "two").unwrap();
        put(&root, &folder, "two").unwrap();
        put(&root, &folder, "three").unwrap();
        assert_eq!(fs::read_to_string(&rule).unwrap(), "three");
        fs::write(&rule, "mine").unwrap();
        put(&root, &folder, "four").unwrap();
        assert_eq!(fs::read_to_string(&rule).unwrap(), "mine");
    }

    /// The notes of `root`.
    fn notes(root: &Path) -> Vec<Note> {
        let files = fs::read_dir(root.join("connect/cursor/rules"));
        files
            .into_iter()
            .flatten()
            .filter_map(|file| read_note(&file.unwrap().path()))
            .collect()
    }

    #[test]
    fn a_project_that_was_moved_takes_its_note_along_and_a_copy_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let base = canon_lenient(dir.path());
        let (root, old, new) = (base.join("lemonade"), base.join("old"), base.join("new"));
        fs::create_dir_all(old.join(".git/info")).unwrap();
        fs::write(old.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(old.join(".git/info/exclude"), "*.log").unwrap();
        put(&root, &old, "one").unwrap();
        let before = notes(&root).remove(0);
        fs::rename(&old, &new).unwrap();
        // While the old place is taken again, nobody can say that the project moved.
        fs::create_dir(&old).unwrap();
        put(&root, &new, "one").unwrap();
        assert_eq!(notes(&root), [before]);
        fs::remove_dir(&old).unwrap();
        // A newer text comes with the first call at the new place.
        for text in ["one", "two"] {
            put(&root, &new, text).unwrap();
            // As this system writes a path. The line for git has `/` on every system.
            let place = |end: &str| {
                let path = end
                    .split('/')
                    .fold(new.clone(), |path, name| path.join(name));
                Some(path.to_string_lossy().into_owned())
            };
            assert_eq!(
                notes(&root),
                [Note {
                    path: place(PLACE).unwrap(),
                    sha256: digest(text.as_bytes()),
                    exclude: place(".git/info/exclude"),
                    line: Some(format!("/{PLACE}")),
                    was: Some(Was::Open),
                }]
            );
            assert_eq!(fs::read_to_string(new.join(PLACE)).unwrap(), text);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_project_that_cannot_be_written_leaves_no_note() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let base = canon_lenient(dir.path());
        let (root, folder) = (base.join("lemonade"), base.join("work"));
        fs::create_dir(&folder).unwrap();
        let rights = |mode| fs::set_permissions(&folder, fs::Permissions::from_mode(mode)).unwrap();
        rights(0o555);
        let written = put(&root, &folder, "one");
        rights(0o755);
        assert!(written.is_err());
        assert_eq!(notes(&root), []);
        put(&root, &folder, "one").unwrap();
        assert_eq!(notes(&root).len(), 1);
    }

    /// The person's exclude file while another program has it: longer than a hook waits, and shorter.
    #[cfg(windows)]
    #[test]
    fn an_exclude_file_that_is_held_gets_its_line_once_and_keeps_its_own() {
        use crate::journal::hold_for;
        const LINE: &str = "/.cursor/rules/lemonade.mdc";
        for (own, noted) in [(LINE, None), ("*.log", Some(Was::Open))] {
            let dir = tempfile::tempdir().unwrap();
            let base = canon_lenient(dir.path());
            let (root, folder) = (base.join("lemonade"), base.join("work"));
            let exclude = folder.join(".git/info/exclude");
            fs::create_dir_all(folder.join(".git/info")).unwrap();
            fs::write(folder.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
            fs::write(&exclude, own).unwrap();
            let other = hold_for(&exclude, 2000);
            assert!(put(&root, &folder, "one").is_err());
            other.join().unwrap();
            assert!(!folder.join(PLACE).exists(), "git would show it");
            assert_eq!(notes(&root), []);
            // The next call.
            let other = hold_for(&exclude, 100);
            put(&root, &folder, "one").unwrap();
            other.join().unwrap();
            let lines = if own == LINE {
                LINE.to_owned()
            } else {
                format!("{own}\n{LINE}\n")
            };
            assert_eq!(fs::read_to_string(&exclude).unwrap(), lines);
            assert_eq!(notes(&root)[0].was, noted);
            assert!(folder.join(PLACE).exists());
        }
    }

    /// It may be read and not written: a hook that only reads would think all is well.
    #[cfg(windows)]
    #[test]
    fn a_rule_whose_line_cannot_be_written_comes_with_the_next_call() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let base = canon_lenient(dir.path());
        let (root, folder) = (base.join("lemonade"), base.join("work"));
        let exclude = folder.join(".git/info/exclude");
        fs::create_dir_all(folder.join(".git/info")).unwrap();
        fs::write(folder.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(&exclude, "*.log\n").unwrap();
        // FILE_SHARE_READ
        let other = fs::File::options().read(true).share_mode(1).open(&exclude);
        assert!(put(&root, &folder, "one").is_err());
        assert!(!folder.join(PLACE).exists(), "git would show it");
        assert_eq!(notes(&root), []);
        drop(other);
        put(&root, &folder, "one").unwrap();
        let lines = fs::read_to_string(&exclude).unwrap();
        assert_eq!(lines, format!("*.log\n/{PLACE}\n"));
        assert!(folder.join(PLACE).exists());
    }

    #[test]
    fn a_line_that_was_there_is_not_noted_and_one_of_ours_stays_ours() {
        let dir = tempfile::tempdir().unwrap();
        let base = canon_lenient(dir.path());
        let (root, folder) = (base.join("lemonade"), base.join("work"));
        fs::create_dir_all(folder.join(".git")).unwrap();
        fs::write(folder.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let note = || -> Note {
            let folder = root.join("connect/cursor/rules");
            let file = fs::read_dir(folder).unwrap().next().unwrap().unwrap();
            serde_json::from_slice(&fs::read(file.path()).unwrap()).unwrap()
        };
        put(&root, &folder, "one").unwrap();
        assert_eq!(note().line.as_deref(), Some("/.cursor/rules/lemonade.mdc"));
        // Somebody deleted the rule. The line is still there and still the app's.
        fs::remove_file(folder.join(PLACE)).unwrap();
        put(&root, &folder, "one").unwrap();
        assert_eq!(note().line.as_deref(), Some("/.cursor/rules/lemonade.mdc"));
        let exclude = fs::read_to_string(folder.join(".git/info/exclude")).unwrap();
        assert_eq!(exclude, "/.cursor/rules/lemonade.mdc\n");
        // The same line by somebody else.
        fs::remove_file(folder.join(PLACE)).unwrap();
        fs::remove_dir_all(root.join("connect")).unwrap();
        put(&root, &folder, "one").unwrap();
        assert_eq!(note().line, None);
        assert!(note().exclude.is_some());
    }
}
