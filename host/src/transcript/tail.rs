//! Reading a transcript that grows (docs/extension.md section 11.1): from the stored byte offset
//! to the end, at most 4 MiB per pass, complete lines only; a longer line is read whole up to
//! 32 MiB, and one above that is passed over and counted. A file shorter than the offset, or
//! whose first bytes changed, was rewritten: it is read from 0 again and the journal's rules of
//! section 3.3 skip what is stored.
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::SystemTime,
};

/// At most this many bytes are read from one file per pass.
pub const MAX_PASS: u64 = 4 * 1024 * 1024;
/// A line longer than a pass is read whole up to this many bytes; a longer one is passed over.
pub const MAX_LINE: u64 = 32 * 1024 * 1024;
/// The bytes of the head that are hashed.
const HEAD: u64 = 4096;

/// Where reading a file stopped.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Position {
    /// The byte offset after the last complete line read.
    pub offset: u64,
    /// The SHA-256 of the first `min(4096, offset)` bytes.
    pub head: Option<String>,
    /// The number of lines read.
    pub lines: i64,
    /// How many of them were longer than `MAX_LINE` and were passed over.
    pub skipped: i64,
}

/// What a pass found.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Pass {
    /// The complete lines, without their line breaks, each with its zero-based line number.
    pub lines: Vec<(i64, String)>,
    /// Where each of `lines` ends in the file: the byte offset after its line break.
    pub ends: Vec<u64>,
    /// The file was rewritten and is read from 0.
    pub rewound: bool,
    /// The file has more than this pass took: read again, to the end of the file.
    pub more: bool,
}

impl Pass {
    /// The place before the last line of a pass over `path` that began at `begun`.
    pub fn before_last(&self, path: &Path, begun: &Position) -> std::io::Result<Position> {
        let count = self.lines.len();
        if count < 2 {
            return Ok(if self.rewound {
                Position::default()
            } else {
                begun.clone()
            });
        }
        let offset = self.ends[count - 2];
        Ok(Position {
            offset,
            head: Some(Head::of(path)?.at(offset)),
            lines: self.lines[count - 2].0 + 1,
            skipped: if self.rewound { 0 } else { begun.skipped },
        })
    }
}

/// What `stat` says about a file, to see that nothing changed without opening it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    pub len: u64,
    pub modified: Option<SystemTime>,
}

pub fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some(Stamp {
        len: meta.len(),
        modified: meta.modified().ok(),
    })
}

/// The stamps of many files at once: a folder holding at least `MANY` of the `paths` is listed
/// once, which costs one open instead of one per file (on Windows the listing carries each file's
/// size and time). A path whose folder was listed and does not show is `None`; paths in small
/// folders are not in the map and are stat-ed on their own.
pub fn stamps(paths: &[PathBuf]) -> HashMap<PathBuf, Option<Stamp>> {
    const MANY: usize = 8;
    let mut by_dir: HashMap<&Path, Vec<&PathBuf>> = HashMap::new();
    for path in paths {
        if let Some(dir) = path.parent() {
            by_dir.entry(dir).or_default().push(path);
        }
    }
    let mut out = HashMap::new();
    for (dir, wanted) in by_dir {
        if wanted.len() < MANY {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut found: HashMap<std::ffi::OsString, Stamp> = HashMap::new();
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                found.insert(
                    entry.file_name(),
                    Stamp {
                        len: meta.len(),
                        modified: meta.modified().ok(),
                    },
                );
            }
        }
        for path in wanted {
            let stamp = path.file_name().and_then(|n| found.get(n)).copied();
            out.insert(path.clone(), stamp);
        }
    }
    out
}

fn head_of(file: &mut File, bytes: u64) -> std::io::Result<String> {
    let mut buffer = vec![0u8; bytes.min(HEAD) as usize];
    file.seek(SeekFrom::Start(0))?;
    file.read_exact(&mut buffer)?;
    Ok(crate::domain::digest(&buffer))
}

/// The number of bytes from here to the next line break, with it; none when there is no such
/// break yet.
fn to_line_end(file: &mut File) -> std::io::Result<Option<u64>> {
    let mut buffer = vec![0u8; 256 * 1024];
    let mut passed = 0;
    loop {
        match file.read(&mut buffer)? {
            0 => return Ok(None),
            n => match buffer[..n].iter().position(|b| *b == b'\n') {
                Some(at) => return Ok(Some(passed + at as u64 + 1)),
                None => passed += n as u64,
            },
        }
    }
}

/// The first bytes of a file, to say where reading stopped at any place in it.
pub struct Head {
    bytes: Vec<u8>,
    /// The digest of all of them, which is the one of every place behind them.
    whole: String,
}

#[cfg(test)]
thread_local! {
    static OPENED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How often this thread opened a transcript.
#[cfg(test)]
pub(super) fn opened() -> usize {
    OPENED.get()
}

fn open(path: &Path) -> std::io::Result<File> {
    #[cfg(test)]
    OPENED.set(OPENED.get() + 1);
    File::open(path)
}

impl Head {
    pub fn of(path: &Path) -> std::io::Result<Head> {
        let mut bytes = Vec::new();
        open(path)?.take(HEAD).read_to_end(&mut bytes)?;
        let whole = crate::domain::digest(&bytes);
        Ok(Head { bytes, whole })
    }

    /// The `head` of a `Position` at `offset`.
    pub fn at(&self, offset: u64) -> String {
        match usize::try_from(offset) {
            Ok(offset) if offset < self.bytes.len() => crate::domain::digest(&self.bytes[..offset]),
            _ => self.whole.clone(),
        }
    }
}

/// Reads what `position` has not read of `path`, and moves `position` past it.
pub fn read(path: &Path, position: &mut Position) -> std::io::Result<Pass> {
    read_some(path, position, MAX_PASS)
}

/// `read` with a pass of at most `limit` bytes. A longer line is read whole all the same.
pub fn read_some(path: &Path, position: &mut Position, limit: u64) -> std::io::Result<Pass> {
    let mut file = open(path)?;
    let len = file.metadata()?.len();
    let mut pass = Pass::default();
    let changed = match &position.head {
        Some(head) if position.offset > 0 => {
            len < position.offset || head_of(&mut file, position.offset).ok().as_ref() != Some(head)
        }
        _ => len < position.offset,
    };
    if changed {
        *position = Position::default();
        pass.rewound = true;
    }
    if len <= position.offset {
        return Ok(pass);
    }
    let left = len - position.offset;
    let want = left.min(limit);
    file.seek(SeekFrom::Start(position.offset))?;
    let mut bytes = Vec::with_capacity(want as usize);
    file.by_ref().take(want).read_to_end(&mut bytes)?;
    let mut last = bytes.iter().rposition(|b| *b == b'\n');
    // One line is longer than a pass: read on to its end.
    while last.is_none() && (bytes.len() as u64) < left.min(MAX_LINE + 1) {
        let from = bytes.len();
        let step = MAX_PASS.min(MAX_LINE + 1 - from as u64);
        if file.by_ref().take(step).read_to_end(&mut bytes)? == 0 {
            break;
        }
        last = bytes[from..]
            .iter()
            .position(|b| *b == b'\n')
            .map(|at| from + at);
    }
    let Some(last) = last else {
        if bytes.len() as u64 > MAX_LINE
            && let Some(rest) = to_line_end(&mut file)?
        {
            position.offset += bytes.len() as u64 + rest;
            position.lines += 1;
            position.skipped += 1;
            pass.more = position.offset < len;
            position.head = Some(head_of(&mut file, position.offset)?);
        }
        // A partial line waits for its end.
        return Ok(pass);
    };
    let complete = &bytes[..=last];
    let mut number = position.lines;
    let mut end = position.offset;
    for raw in complete[..complete.len() - 1].split(|b| *b == b'\n') {
        end += raw.len() as u64 + 1;
        let text = String::from_utf8_lossy(raw);
        let text = text.trim_end_matches('\r');
        if !text.trim().is_empty() {
            pass.lines.push((number, text.to_owned()));
            pass.ends.push(end);
        }
        number += 1;
    }
    position.lines = number;
    position.offset += complete.len() as u64;
    pass.more = position.offset < len;
    let mut again = open(path)?;
    position.head = Some(head_of(&mut again, position.offset)?);
    Ok(pass)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Every line of `path`, read pass by pass as the reader and the import do.
    fn all(path: &Path, position: &mut Position) -> Vec<(i64, usize)> {
        let mut lines = Vec::new();
        loop {
            let pass = read(path, position).unwrap();
            lines.extend(pass.lines.iter().map(|(n, text)| (*n, text.len())));
            if !pass.more {
                return lines;
            }
        }
    }

    #[test]
    fn a_line_longer_than_a_pass_is_read_whole_and_what_follows_it_too() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let long = MAX_PASS as usize * 2 + 5;
        std::fs::write(&path, format!("one\n{}\nthree\n", "x".repeat(long))).unwrap();
        let mut position = Position::default();
        assert_eq!(all(&path, &mut position), [(0, 3), (1, long), (2, 5)]);
        assert_eq!((position.lines, position.skipped), (3, 0));
        assert_eq!(position.offset, long as u64 + 11);
        // Its end is not written yet: it waits, and is read once it is there.
        std::fs::write(&path, format!("one\n{}", "x".repeat(long))).unwrap();
        let mut position = Position::default();
        assert_eq!(all(&path, &mut position), [(0, 3)]);
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(b"\nthree\n").unwrap();
        assert_eq!(all(&path, &mut position), [(1, long), (2, 5)]);
    }

    #[test]
    fn a_line_above_the_limit_is_passed_over_and_counted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let max = MAX_LINE as usize;
        let text = format!("one\n{}\n{}\nfour\n", "x".repeat(max + 1), "y".repeat(max));
        std::fs::write(&path, &text).unwrap();
        let mut position = Position::default();
        assert_eq!(all(&path, &mut position), [(0, 3), (2, max), (3, 4)]);
        assert_eq!((position.lines, position.skipped), (4, 1));
        assert_eq!(position.offset, text.len() as u64);
        // Without its line break it waits, and is passed over once the break is there.
        std::fs::write(&path, format!("one\n{}", "x".repeat(max + 9))).unwrap();
        let mut position = Position::default();
        assert_eq!(all(&path, &mut position), [(0, 3)]);
        assert_eq!((position.offset, position.skipped), (4, 0));
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(b"\nthree\n").unwrap();
        assert_eq!(all(&path, &mut position), [(2, 5)]);
        assert_eq!(position.skipped, 1);
    }

    #[test]
    fn complete_lines_only_and_a_partial_one_waits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let mut position = Position::default();
        std::fs::write(&path, "one\ntw").unwrap();
        let pass = read(&path, &mut position).unwrap();
        assert_eq!(pass.lines, [(0, "one".to_owned())]);
        assert_eq!(position.offset, 4);
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(b"o\nthree\n").unwrap();
        let pass = read(&path, &mut position).unwrap();
        assert_eq!(pass.lines, [(1, "two".to_owned()), (2, "three".to_owned())]);
        assert_eq!(position.lines, 3);
        assert!(read(&path, &mut position).unwrap().lines.is_empty());
    }
}
