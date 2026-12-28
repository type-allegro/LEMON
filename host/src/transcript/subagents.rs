//! The files of the sub-agents of a Claude Code session (docs/extension.md section 11.2). Each
//! sub-agent writes a transcript of its own, `<session>/subagents/agent-<id>.jsonl` beside the
//! session's `<session>.jsonl`. It belongs to that session: the reader and an import read them
//! together, and it is never a session itself.
use super::item::Item;
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

const FOLDER: &str = "subagents";
/// How long after its change a folder is listed again: two files that come within one tick of the
/// file system's clock leave it with one time.
const TICK: Duration = Duration::from_secs(2);
/// How much of its first line says whether a file is a sub-agent's: the line holds its order.
const FIRST_LINE: u64 = 1024 * 1024;

/// Where the files of the sub-agents of the session at `main` are.
fn folder_of(main: &Path) -> PathBuf {
    main.with_extension("").join(FOLDER)
}

/// The ID in the name of a sub-agent's file.
fn named(path: &Path) -> Option<&str> {
    path.file_name()?
        .to_str()?
        .strip_prefix("agent-")?
        .strip_suffix(".jsonl")
        .filter(|id| !id.is_empty())
}

/// The sub-agent whose file `path` is, by its place.
pub fn agent_of(path: &Path) -> Option<&str> {
    let folder = path.parent()?.file_name()?;
    named(path).filter(|_| folder == FOLDER)
}

/// Whether a file is a sub-agent's: by its place, or, for the versions of Claude Code that wrote it
/// beside the session's own, by its name and its first line.
pub fn is_one(path: &Path) -> bool {
    if named(path).is_none() {
        return false;
    }
    let first = || {
        let mut line = Vec::new();
        BufReader::new(fs::File::open(path).ok()?.take(FIRST_LINE))
            .read_until(b'\n', &mut line)
            .ok()?;
        serde_json::from_slice::<Value>(&line).ok()
    };
    agent_of(path).is_some() || first().is_some_and(|line| line["isSidechain"] == true)
}

fn listed(folder: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(folder)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| agent_of(path).is_some())
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

/// The files of the sub-agents of the session at `main`.
pub fn files(main: &Path) -> Vec<PathBuf> {
    listed(&folder_of(main))
}

/// The folder of a session's sub-agents, as the reader of live sessions looks at it: a `stat` says
/// whether something came, and only then it is listed.
#[derive(Debug)]
pub struct Folder {
    path: PathBuf,
    /// The time of its last change, and when that was first seen.
    changed: Option<(SystemTime, Instant)>,
    /// Listed since, at a time when no other file could come with the same time.
    settled: bool,
}

impl Folder {
    pub fn new(main: &Path) -> Folder {
        Folder {
            path: folder_of(main),
            changed: None,
            settled: false,
        }
    }

    /// Whether the session had a sub-agent.
    pub fn exists(&self) -> bool {
        self.changed.is_some()
    }

    /// Whether a look now finds no file that the last one did not, as long as nothing starts one.
    pub fn settled(&self) -> bool {
        self.settled || self.changed.is_none()
    }

    /// The files in it, when one can be new since the last call.
    pub fn news(&mut self, now: Instant) -> Option<Vec<PathBuf>> {
        let changed = fs::metadata(&self.path).ok()?.modified().ok()?;
        let since = match self.changed {
            Some((before, since)) if before == changed => since,
            _ => {
                self.settled = false;
                now
            }
        };
        self.changed = Some((changed, since));
        if self.settled {
            return None;
        }
        self.settled = now.duration_since(since) >= TICK;
        Some(listed(&self.path))
    }
}

/// What several files of one session say, in the order it happened. Each list comes with the time
/// that the lines without one were given, which says nothing of when they were written. The items of
/// one file keep their order; one without a time of its own goes with the item it stands before.
pub fn in_order(lists: Vec<(Vec<Item>, i64)>) -> Vec<Item> {
    let mut lists: Vec<(Vec<Item>, i64)> = lists
        .into_iter()
        .filter(|(list, _)| !list.is_empty())
        .collect();
    if lists.len() < 2 {
        return lists.pop().map(|(list, _)| list).unwrap_or_default();
    }
    let mut all: Vec<(i64, Item)> = Vec::with_capacity(lists.iter().map(|(l, _)| l.len()).sum());
    for (mut list, given) in lists {
        let mut times: Vec<i64> = list
            .iter_mut()
            .rev()
            .scan(i64::MAX, |next, item| {
                *next = item.at().filter(|at| *at != given).unwrap_or(*next);
                Some(*next)
            })
            .collect();
        times.reverse();
        let mut last = i64::MIN;
        for (time, item) in times.into_iter().zip(list) {
            // What stands after the last timed item goes with that one.
            last = if time == i64::MAX {
                last
            } else {
                last.max(time)
            };
            all.push((last, item));
        }
    }
    all.sort_by_key(|(at, _)| *at);
    all.into_iter().map(|(_, item)| item).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_is_listed_when_it_changed_and_not_at_every_look() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("s-1.jsonl");
        let mut folder = Folder::new(&main);
        let start = Instant::now();
        assert_eq!(folder.news(start), None);
        assert!(!folder.exists());
        let subagents = dir.path().join("s-1").join("subagents");
        fs::create_dir_all(&subagents).unwrap();
        let file = |name: &str| {
            let path = subagents.join(name);
            fs::write(&path, "{}\n").unwrap();
            path
        };
        let one = file("agent-a1.jsonl");
        file("agent-a1.meta.json");
        file("agent-.jsonl");
        let after = |ms: u64| start + Duration::from_millis(ms);
        assert_eq!(folder.news(after(500)), Some(vec![one.clone()]));
        assert!(folder.exists());
        // A second file can have come with the same time: it is listed for a moment longer.
        assert_eq!(folder.news(after(1000)), Some(vec![one.clone()]));
        assert_eq!(folder.news(after(2600)), Some(vec![one.clone()]));
        assert_eq!(folder.news(after(3100)), None);
        assert_eq!(folder.news(after(60_000)), None);
        let changed = fs::metadata(&subagents).unwrap().modified().unwrap();
        let two = file("agent-a2.jsonl");
        // Never within the tick of a coarse clock, for this test.
        while fs::metadata(&subagents).unwrap().modified().unwrap() == changed {
            fs::remove_file(&two).unwrap();
            fs::write(&two, "{}\n").unwrap();
        }
        assert_eq!(folder.news(after(60_500)), Some(vec![one, two]));
    }

    #[test]
    fn a_file_is_a_subagents_by_its_place_or_its_first_line() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, text: &str| {
            let path = dir.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            path
        };
        assert!(is_one(&file("s-1/subagents/agent-a1.jsonl", "")));
        assert!(is_one(&file(
            "agent-a2.jsonl",
            "{\"type\":\"user\",\"isSidechain\":true}\n"
        )));
        // Another agent's file with such a name, and a session of its own.
        let own = "{\"type\":\"user\",\"isSidechain\":false}\n";
        assert!(!is_one(&file("agent-a3.jsonl", own)));
        assert!(!is_one(&file("s-1/agent-a4.jsonl", own)));
        assert!(!is_one(&file("s-1.jsonl", "")));
        assert!(!is_one(&dir.path().join("agent-gone.jsonl")));
        assert_eq!(
            agent_of(&file("s-1/subagents/agent-a5.jsonl", "")),
            Some("a5")
        );
        assert_eq!(agent_of(Path::new("agent-a6.jsonl")), None);
    }

    #[test]
    fn the_items_of_several_files_come_in_the_order_they_happened() {
        let idle = |at: i64| Item::Idle {
            at,
            end: super::super::item::End::Done,
        };
        let line = |line: i64| Item::Line { line };
        // The first list has an item without a time before its third one and after its last one, one
        // with the time of its file at the start, and one that is told later than it happened.
        let file = 900;
        let own = vec![
            idle(file),
            idle(10),
            line(1),
            idle(40),
            idle(30),
            idle(60),
            line(2),
        ];
        let one = vec![idle(20), line(3), idle(50)];
        let two = vec![line(4)];
        let order = in_order(vec![(own.clone(), file), (one, 901), (two, 902)]);
        assert_eq!(
            order,
            [
                line(4),
                idle(file),
                idle(10),
                idle(20),
                line(1),
                idle(40),
                idle(30),
                line(3),
                idle(50),
                idle(60),
                line(2),
            ]
        );
        assert_eq!(in_order(vec![(Vec::new(), 1), (own.clone(), file)]), own);
        assert_eq!(in_order(Vec::new()), Vec::<Item>::new());
    }
}
