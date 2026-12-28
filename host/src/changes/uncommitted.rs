//! What was changed in the folder of a project and no commit holds yet (docs/desktop.md section 12.7):
//! the letters and the numbers in the tree and on the map. The paths come from the journal, whoever it
//! knows changed them; what each of them was comes from the last commit, and without git from before the
//! first change.
//!
//! git and the files are read with the journal free (section 17.1). What a commit holds never changes,
//! so it is read once, and which commit is `HEAD` is asked again only when git wrote to its own files.
use super::{
    data::{self, Edit, Found, Time, Ver, internal},
    net,
};
use crate::{
    api::ApiResult,
    app::changes::ChangedPath,
    coderun::git,
    domain::digest,
    journal::{self, Shared},
    revert::{text_if_text, valid_relative},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::SystemTime,
};

/// The texts of one commit that are kept, in bytes.
const HELD: usize = 32 * 1024 * 1024;
/// The commits whose files are kept: those of the projects in the window, and one of an earlier time.
const COMMITS: usize = 4;

/// What a path holds: its hash, and its text where that is one. A text the journal stored is read from
/// there when it is needed.
#[derive(Debug, Clone)]
struct Content {
    hash: String,
    text: Option<Arc<str>>,
    stored: bool,
}

impl Content {
    fn of(bytes: &[u8]) -> Content {
        Content {
            hash: digest(bytes),
            text: text_if_text(bytes).map(Arc::from),
            stored: false,
        }
    }

    fn stored(version: &Ver) -> Option<Content> {
        (!version.gone()).then(|| Content {
            hash: version.hash.clone(),
            text: None,
            stored: true,
        })
    }
}

/// What a file held before the first change of it.
enum Before {
    Known(Option<Content>),
    /// Nobody can say: whether the change says that it made the file, and the lines the edits tell.
    Unknown {
        made: bool,
        lines: (i64, i64),
    },
}

struct Changed {
    path: String,
    before: Before,
    /// `None` for a file of which the journal has no version: what is on disk stands for it.
    now: Option<Option<Content>>,
}

/// The commits the journal has of the folder, around a moment.
struct Commits {
    /// The newest one that was there.
    then: Option<String>,
    /// Those that came later, the first one first.
    later: Vec<String>,
}

/// The changed files as the journal has them.
pub(crate) struct Open {
    root: PathBuf,
    files: Vec<Changed>,
    /// For an earlier time: the moment and the commits around it.
    then: Option<(i64, Commits)>,
}

/// Reads the files that were changed in a time. `edits` are those of the folder in it.
pub(crate) fn read(
    c: &Connection,
    workspace: &str,
    root: &str,
    time: Time,
    edits: &[Edit],
) -> Result<Open> {
    let mut by_path: BTreeMap<String, Vec<&Edit>> = BTreeMap::new();
    for edit in edits {
        by_path.entry(edit.path.clone()).or_default().push(edit);
    }
    let mut files = Vec::with_capacity(by_path.len());
    let deleted = deleted(c, workspace, time)?;
    for version in &deleted {
        by_path.entry(version.path.clone()).or_default();
    }
    for (path, edits) in by_path {
        let before = match edits.first() {
            Some(first) => match data::change_of(c, workspace, first)? {
                Some((before, _)) => Before::Known(before.as_ref().and_then(Content::stored)),
                None => Before::Unknown {
                    made: data::says_new(c, Some(first.event))?,
                    lines: (
                        edits.iter().map(|e| e.added).sum(),
                        edits.iter().map(|e| e.removed).sum(),
                    ),
                },
            },
            // A command deleted it, among so many that no edit tells of it.
            None => match deleted.iter().find(|v| v.path == path) {
                Some(gone) => match data::found(c, workspace, gone, None)? {
                    Found::File(before) => Before::Known(Content::stored(&before)),
                    Found::Nothing => Before::Known(None),
                    Found::Unknown => Before::Unknown {
                        made: false,
                        lines: (0, 0),
                    },
                },
                None => continue,
            },
        };
        let now = version_at(c, workspace, &path, time.until)?;
        files.push(Changed {
            path,
            before,
            now: now.as_ref().map(Content::stored),
        });
    }
    let then = match time.until {
        i64::MAX => None,
        until => Some((until, commits(c, workspace, until)?)),
    };
    Ok(Open {
        root: PathBuf::from(root),
        files,
        then,
    })
}

/// The files commands deleted in this time whose deletion has no edit of its own.
fn deleted(c: &Connection, workspace: &str, time: Time) -> Result<Vec<Ver>> {
    let ids: Vec<i64> = c
        .prepare_cached(
            "SELECT v.id FROM events e INDEXED BY events_kind
             JOIN versions v INDEXED BY versions_gone ON v.event=e.id AND v.missing=1
             WHERE e.workspace=?1 AND e.kind='command' AND e.at>=?2 AND e.at<=?3 AND v.tree=''
             ORDER BY v.id",
        )?
        .query_map(params![workspace, time.since, time.until], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut found = Vec::new();
    for id in ids {
        found.extend(data::version(c, workspace, id)?.filter(|v| valid_relative(&v.path)));
    }
    Ok(found)
}

/// The newest version of a file of the folder at a moment.
fn version_at(c: &Connection, workspace: &str, path: &str, until: i64) -> Result<Option<Ver>> {
    let mut stmt = c.prepare_cached(
        "SELECT v.id, v.seq, e.at FROM versions v LEFT JOIN events e ON e.id=v.event
         WHERE v.workspace=?1 AND v.tree='' AND v.path=?2 ORDER BY v.id DESC",
    )?;
    let mut rows = stmt.query([workspace, path])?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        if until < i64::MAX {
            let at = match row.get::<_, Option<i64>>(2)? {
                Some(at) => at,
                None => data::version_time(c, workspace, row.get(1)?)?,
            };
            if at > until {
                continue;
            }
        }
        return data::version(c, workspace, id);
    }
    Ok(None)
}

fn commits(c: &Connection, workspace: &str, until: i64) -> Result<Commits> {
    const OF: &str = "SELECT json_extract(e.detail, '$.sha') FROM events e
         JOIN sessions s ON s.id=e.session
         WHERE e.workspace=?1 AND e.kind='commit'
           AND COALESCE(json_extract(e.detail, '$.tree'), s.tree)=''";
    Ok(Commits {
        then: c
            .prepare_cached(&format!(
                "{OF} AND e.at<=?2 ORDER BY e.at DESC, e.id DESC LIMIT 1"
            ))?
            .query_row(params![workspace, until], |r| r.get(0))
            .optional()?,
        later: c
            .prepare_cached(&format!("{OF} AND e.at>?2 ORDER BY e.at, e.id"))?
            .query_map(params![workspace, until], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?,
    })
}

impl Open {
    /// The files that differ from the last commit, in the order of their paths.
    pub(crate) fn files(self, journal: &Shared) -> ApiResult<Vec<ChangedPath>> {
        let paths: Vec<&str> = self.files.iter().map(|f| f.path.as_str()).collect();
        let held = committed(&self.root, self.then.as_ref(), &paths);
        let mut out = Vec::new();
        let mut pairs: Vec<(ChangedPath, Content, Content)> = Vec::new();
        for (index, file) in self.files.into_iter().enumerate() {
            let now = file.now.unwrap_or_else(|| on_disk(&self.root, &file.path));
            let before = match &held {
                Some(held) => held[index].clone(),
                None => match file.before {
                    Before::Known(before) => before,
                    Before::Unknown { made, lines } => {
                        out.push(ChangedPath {
                            path: file.path,
                            status: match (&now, made) {
                                (None, _) => "deleted",
                                (_, true) => "added",
                                _ => "modified",
                            },
                            added: lines.0,
                            removed: lines.1,
                        });
                        continue;
                    }
                },
            };
            let status = match (&before, &now) {
                (None, None) => continue,
                (Some(before), Some(now)) if before.hash == now.hash => continue,
                (None, Some(_)) => "added",
                (Some(_), None) => "deleted",
                _ => "modified",
            };
            let nothing = || Content {
                hash: data::empty_hash(),
                text: Some(Arc::from("")),
                stored: false,
            };
            let changed = ChangedPath {
                path: file.path,
                status,
                added: 0,
                removed: 0,
            };
            pairs.push((
                changed,
                before.unwrap_or_else(nothing),
                now.unwrap_or_else(nothing),
            ));
        }
        out.extend(counted(journal, pairs)?);
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }
}

/// The files with their lines. The texts the journal has are read at once.
fn counted(
    journal: &Shared,
    pairs: Vec<(ChangedPath, Content, Content)>,
) -> ApiResult<Vec<ChangedPath>> {
    let name = |a: &Content, b: &Content| format!("{}={}", a.hash, b.hash);
    let mut texts: HashMap<String, Option<Arc<str>>> = HashMap::new();
    for (_, before, now) in &pairs {
        if net::kept(&name(before, now)).is_none() {
            for content in [before, now].into_iter().filter(|content| content.stored) {
                texts.insert(content.hash.clone(), None);
            }
        }
    }
    if !texts.is_empty() {
        journal.with(|j| {
            for (hash, text) in &mut texts {
                *text = data::blob(j.db(), hash)
                    .map_err(internal)?
                    .and_then(|bytes| String::from_utf8(bytes).ok())
                    .map(Arc::from);
            }
            Ok(())
        })?;
    }
    let text = |content: &Content| match &content.text {
        Some(text) => Some(Arc::clone(text)),
        None if content.hash == data::empty_hash() => Some(Arc::from("")),
        None => texts.get(&content.hash).cloned().flatten(),
    };
    let mut out = Vec::with_capacity(pairs.len());
    for (mut file, before, now) in pairs {
        let name = name(&before, &now);
        let lines = net::kept(&name).unwrap_or_else(|| {
            net::keep(
                name,
                match (text(&before), text(&now)) {
                    (Some(before), Some(now)) => {
                        let now = as_committed(&before, &now);
                        let same = file.status == "modified" && *before == *now;
                        (!same).then(|| net::counts(&before, &now))
                    }
                    // One that is no text, or is too large to be kept as one, has no lines.
                    _ => Some((0, 0)),
                },
            )
        });
        if let Some((added, removed)) = lines {
            (file.added, file.removed) = (added, removed);
            out.push(file);
        }
    }
    Ok(out)
}

/// A text as git would store it: with `core.autocrlf` a file has other line ends in the folder than in
/// the commit, and that is no change.
fn as_committed(committed: &str, now: &Arc<str>) -> Arc<str> {
    if !committed.contains('\r') && now.contains("\r\n") {
        Arc::from(now.replace("\r\n", "\n"))
    } else {
        Arc::clone(now)
    }
}

/// What stands in the folder at a path.
fn on_disk(root: &Path, path: &str) -> Option<Content> {
    let full = root.join(path);
    let found = fs::symlink_metadata(&full).ok()?;
    found
        .is_file()
        .then(|| fs::read(&full).ok())?
        .map(|bytes| Content::of(&bytes))
}

// ------------------------------------------------------------------------------ the commit

/// What git wrote last to the files that say which commit is `HEAD`.
type Marks = Vec<Option<(SystemTime, u64)>>;

/// The commit that is `HEAD` of a folder, as it was asked for last.
struct Head {
    root: PathBuf,
    marks: Marks,
    commit: Option<String>,
}

/// The files of a commit that were read.
struct Tree {
    root: PathBuf,
    commit: String,
    files: HashMap<String, Option<Content>>,
    bytes: usize,
}

static HEADS: Mutex<Vec<Head>> = Mutex::new(Vec::new());
/// The one that was asked for last is the last one.
static TREES: Mutex<Vec<Tree>> = Mutex::new(Vec::new());

/// What the last commit holds of `paths`, each `None` without a file: the commit that is `HEAD`, or the
/// one that was at an earlier time. `None` for a folder without git, or when git gives no answer.
fn committed(
    root: &Path,
    then: Option<&(i64, Commits)>,
    paths: &[&str],
) -> Option<Vec<Option<Content>>> {
    let gitdir = journal::resolve(root).gitdir?;
    if paths.is_empty() {
        return Some(Vec::new());
    }
    let now = head(root, &gitdir)?;
    let commit = match then {
        None => now,
        Some((until, commits)) => head_at(root, *until, commits, now),
    };
    let Some(commit) = commit else {
        // Before the first commit nothing is held.
        return Some(vec![None; paths.len()]);
    };
    let mut found = kept_of(root, &commit, paths);
    let missing: Vec<&str> = paths
        .iter()
        .filter(|path| !found.contains_key(**path))
        .copied()
        .collect();
    if !missing.is_empty() {
        let read = objects(root, &commit, &missing)?;
        keep(root, commit, &read);
        found.extend(read);
    }
    paths.iter().map(|path| found.remove(*path)).collect()
}

/// Those of `paths` that were read of a commit before.
fn kept_of(root: &Path, commit: &str, paths: &[&str]) -> HashMap<String, Option<Content>> {
    let mut trees = TREES.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(place) = place_of(&trees, root, commit) else {
        return HashMap::new();
    };
    let tree = trees.remove(place);
    let found = paths
        .iter()
        .filter_map(|path| Some(((*path).to_owned(), tree.files.get(*path)?.clone())))
        .collect();
    trees.push(tree);
    found
}

fn place_of(trees: &[Tree], root: &Path, commit: &str) -> Option<usize> {
    trees
        .iter()
        .position(|tree| tree.root == root && tree.commit == commit)
}

fn keep(root: &Path, commit: String, read: &HashMap<String, Option<Content>>) {
    let mut trees = TREES.lock().unwrap_or_else(PoisonError::into_inner);
    let mut tree = match place_of(&trees, root, &commit) {
        Some(place) => trees.remove(place),
        None => Tree {
            root: root.to_path_buf(),
            commit,
            files: HashMap::new(),
            bytes: 0,
        },
    };
    let bytes: usize = read.values().flatten().map(size).sum();
    if tree.bytes + bytes > HELD {
        tree.files.clear();
        tree.bytes = 0;
    }
    if bytes <= HELD {
        tree.bytes += bytes;
        tree.files
            .extend(read.iter().map(|(path, of)| (path.clone(), of.clone())));
    }
    trees.push(tree);
    let more = trees.len().saturating_sub(COMMITS);
    trees.drain(..more);
}

fn size(content: &Content) -> usize {
    content.text.as_ref().map_or(0, |text| text.len())
}

/// Reads files of a commit.
fn objects(root: &Path, commit: &str, paths: &[&str]) -> Option<HashMap<String, Option<Content>>> {
    // git reads one name in each line.
    let (odd, plain): (Vec<&str>, Vec<&str>) =
        paths.iter().partition(|path| path.contains(['\n', '\r']));
    let names: Vec<String> = plain
        .iter()
        .map(|path| format!("{commit}:{path}"))
        .collect();
    let mut found = HashMap::new();
    git::read_objects(root, &names, |index, bytes| {
        found.insert(
            plain[index].to_owned(),
            bytes.map(|bytes| Content::of(&bytes)),
        );
    })
    .ok()?;
    for path in odd {
        let out = git::run(
            root,
            &["cat-file", "blob", &format!("{commit}:{path}")],
            &[],
        );
        let content = out.ok.then(|| Content::of(&out.stdout));
        found.insert(path.to_owned(), content);
    }
    Some(found)
}

/// The commit that is `HEAD` now, `Some(None)` before the first one. `None` when git gives no answer.
fn head(root: &Path, gitdir: &Path) -> Option<Option<String>> {
    let marks = marks(gitdir);
    {
        let heads = HEADS.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(known) = heads.iter().find(|head| head.root == root)
            && known.marks == marks
        {
            return Some(known.commit.clone());
        }
    }
    // The marks are older than the answer: what git writes meanwhile is seen next time.
    let out = git::run(root, &["rev-parse", "--verify", "-q", "HEAD^{commit}"], &[]);
    let commit = match out.code {
        Some(0) => Some(out.line()),
        // A branch without a commit.
        Some(1) => None,
        _ => return None,
    };
    let mut heads = HEADS.lock().unwrap_or_else(PoisonError::into_inner);
    heads.retain(|head| head.root != root);
    heads.push(Head {
        root: root.to_path_buf(),
        marks,
        commit: commit.clone(),
    });
    Some(commit)
}

/// A commit, a checkout, a reset or a fetch writes at least one of these files.
fn marks(gitdir: &Path) -> Marks {
    let common = fs::read_to_string(gitdir.join("commondir"))
        .map_or_else(|_| gitdir.to_path_buf(), |to| gitdir.join(to.trim()));
    let branch = fs::read_to_string(gitdir.join("HEAD"))
        .ok()
        .and_then(|text| Some(common.join(text.trim().strip_prefix("ref: ")?)));
    [
        Some(gitdir.join("HEAD")),
        Some(gitdir.join("logs/HEAD")),
        Some(common.join("packed-refs")),
        Some(common.join("reftable/tables.list")),
        branch,
    ]
    .into_iter()
    .map(|path| {
        let found = fs::metadata(path?).ok()?;
        Some((found.modified().ok()?, found.len()))
    })
    .collect()
}

/// The commit that was `HEAD` at `until`. git's own log of `HEAD` knows it, also after a reset or a
/// checkout. Where that does not reach back so far, the commits the journal saw do; a commit git has
/// thrown away since gives way to the next source.
fn head_at(root: &Path, until: i64, commits: &Commits, now: Option<String>) -> Option<String> {
    let of = |name: &str| {
        let name = format!("{name}^{{commit}}");
        let out = git::run(root, &["rev-parse", "--verify", &name], &[]);
        let line = out.line();
        (out.ok && !line.is_empty()).then_some((line, out.stderr))
    };
    let seconds = until.div_euclid(1000);
    // A shorter number is the place of an entry in the log and not a time.
    let told = (seconds >= 100_000_000)
        .then(|| of(&format!("HEAD@{{{seconds}}}")))
        .flatten();
    let (told, too_early) = match told {
        // The log begins later: git answers its oldest entry and says so.
        Some((commit, said)) => (Some(commit), said.contains("only goes back to")),
        None => (None, true),
    };
    if too_early && let Some((commit, _)) = commits.then.as_deref().and_then(of) {
        return Some(commit);
    }
    // The times of git are whole seconds, and the oldest entry can be the first commit itself. What
    // came later was made on top of the one that is asked for.
    let later = match &told {
        Some(commit) => commits.later.iter().find(|later| *later == commit),
        None => commits.later.iter().find(|later| of(later).is_some()),
    };
    match later {
        // The first commit has none before it.
        Some(later) => of(&format!("{later}^")).map(|(commit, _)| commit),
        None => told.or(now),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_ends_that_git_stores_otherwise_are_no_change() {
        let now: Arc<str> = Arc::from("one\r\ntwo\r\n");
        assert_eq!(&*as_committed("one\ntwo\n", &now), "one\ntwo\n");
        assert_eq!(&*as_committed("one\r\n", &now), &*now);
    }
}
