//! What the person changes by hand in the project on screen: files and commits
//! (docs/desktop.md section 6.7). In the extension the editor told them; here the host looks.
//!
//! git and the files are read without the journal's lock. git is started for the first look, when
//! `HEAD`, the branch it names or the index changed, when a new name appeared in a folder, and for the
//! text a changed file has in `HEAD`. A look at a project where nothing changed is a `stat` per file.
use super::{
    Journal, Shared,
    edits::written,
    internal,
    kept::Kept,
    model::Version,
    paths,
    ran::{self, Work},
    relink,
    rows::{self, MAX_TEXT, latest_version},
    scan::{connect_writes, folder_mtime},
    sources::{Save, as_text, git_output, git_show, in_endings_of},
};
use crate::{
    api::ApiResult,
    coderun::held::held,
    flow::files::{self, EXCLUDED, Lists},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs::{self, Metadata},
    path::{Path, PathBuf},
    sync::{Condvar, Mutex, PoisonError},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

#[cfg(test)]
mod tests;

/// The files are looked at this often (section 17.3), and a look at very many of them takes at most
/// this part of the time.
const FILES_EVERY: i64 = 2_000;
const PART: u32 = 20;
/// A change rests this long before it is taken for the person's: the tool call that made it is in the
/// transcript of its conversation by then.
const SETTLE: i64 = 1_000;
/// A conversation whose transcript is not read to its end holds a change back at most this long.
const BEHIND: i64 = 30_000;
/// The clocks of a file system and of an agent's record differ by less.
const SLACK: i64 = 100;
/// The changes stored in one look. The next look goes on.
const MOST: usize = 200;
/// The newest moves of `HEAD` that are read.
const MOVES: &str = "-n50";
/// The first look reads more of them: the last host may have been away for long.
const FIRST_MOVES: &str = "-n1000";
const MOVE_FORMAT: &str = "--format=%H%x00%ct%x00%gd%x00%gs%x00%s%x00%D";
/// How often a git that does not answer is asked again for the same moves.
const TRIES: u8 = 3;
/// A lock of the index that is older was left by a git that ended.
const LOCK_AGE: i64 = 60_000;
/// How long a change waits for a record of LEMON's own writes that another program holds.
const HELD: i64 = 60_000;
/// How often the store is told that a host still looks at a project.
const NOTED: i64 = 20_000;
/// A host that was away for less was killed, not closed: it is a minute, and the time in the store can
/// be older by `NOTED`.
const AWAY: i64 = 60_000 + NOTED;
const DAY: i64 = 24 * 60 * 60 * 1000;
/// Files that a move of `HEAD` changed are looked for this long.
const SWEPT: i64 = 30_000;

/// What the host knows of the projects a window showed. The place of a project whose look is under
/// way, or whose files LEMON writes, is `None`.
#[derive(Default)]
pub(super) struct Looks {
    places: Mutex<HashMap<String, Option<Place>>>,
    /// Told when a place is free again.
    free: Condvar,
}

/// The place of one project for as long as a look at it lasts, or LEMON writes its files.
pub(crate) struct Held<'a> {
    looks: &'a Looks,
    workspace: &'a str,
    place: Option<Place>,
}

impl Looks {
    /// `None` while another look at the project lasts, or LEMON writes its files.
    fn hold<'a>(&'a self, workspace: &'a str) -> Option<Held<'a>> {
        let mut all = self.places.lock().unwrap_or_else(PoisonError::into_inner);
        let place = match all.get_mut(workspace) {
            Some(place) => Some(place.take()?),
            None => None,
        };
        all.insert(workspace.to_owned(), None);
        Some(Held {
            looks: self,
            workspace,
            place,
        })
    }

    /// As `hold`, once the place is free.
    fn wait<'a>(&'a self, workspace: &'a str) -> Held<'a> {
        let all = self.places.lock().unwrap_or_else(PoisonError::into_inner);
        let mut all = self
            .free
            .wait_while(all, |all| matches!(all.get(workspace), Some(None)))
            .unwrap_or_else(PoisonError::into_inner);
        let place = all.insert(workspace.to_owned(), None).flatten();
        Held {
            looks: self,
            workspace,
            place,
        }
    }
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        let mut all = (self.looks.places.lock()).unwrap_or_else(PoisonError::into_inner);
        match self.place.take() {
            Some(place) => all.insert(self.workspace.to_owned(), Some(place)),
            None => all.remove(self.workspace),
        };
        self.looks.free.notify_all();
    }
}

/// Keeps the look away from the files of a project while LEMON itself writes them, until their
/// versions are stored: a look between the two would take them for the person's. Waits for one that
/// is under way.
pub(crate) fn keep_away<'a>(shared: &'a Shared, workspace: &'a str) -> Held<'a> {
    shared.held.person.wait(workspace)
}

/// One look at the project `workspace`, asked for once per second while a window shows it.
pub(crate) fn look(shared: &Shared, workspace: &str, now: i64) {
    let Some(mut held) = shared.held.person.hold(workspace) else {
        return;
    };
    if held.place.is_none() {
        let root = shared.with(|j| rows::workspace(j.db(), workspace).map_err(internal));
        if let Ok(Some(found)) = root {
            let last = shared.with(|j| Last::of(j.db(), workspace, now).map_err(internal));
            held.place = Place::open(Path::new(&found.root), last.ok().flatten(), now);
        }
    }
    let Some(place) = &mut held.place else {
        return;
    };
    if let Err(error) = place.look(shared, workspace, now) {
        eprintln!(
            "The look at the project on screen failed: {}",
            error.message
        );
    }
}

/// When and how large a file was. Two different ones are two contents.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mark {
    written: Option<SystemTime>,
    size: u64,
}

impl Mark {
    fn of(meta: &Metadata) -> Mark {
        Mark {
            written: meta.modified().ok(),
            size: meta.len(),
        }
    }

    fn at(path: &Path) -> Option<Mark> {
        fs::metadata(path).ok().map(|meta| Mark::of(&meta))
    }
}

/// A file that changed and is not judged yet.
struct Change {
    /// When it was written, or its folder when it is gone.
    at: i64,
    /// When the look found it.
    found: i64,
    /// Another program held it, or a record of LEMON's own writes, when it was to be stored.
    is_held: bool,
}

/// A project between two looks.
struct Place {
    root: PathBuf,
    /// When the first look was.
    opened: i64,
    /// When the store was told last that a host looks at it.
    noted: i64,
    head: Option<Head>,
    lists: Lists,
    /// `None` until git has listed them.
    files: Option<Files>,
    changed: BTreeMap<String, Change>,
    /// The files a move of `HEAD` changed, and when that was seen.
    swept: HashMap<String, i64>,
    /// The files of a new commit, the commit `HEAD` was at before it, and when that was seen.
    committed: HashMap<String, (String, i64)>,
}

struct Files {
    marks: HashMap<String, Mark>,
    folders: HashMap<String, Option<Mark>>,
    /// Names that git ignores.
    ignored: HashSet<String>,
    /// When they are looked at next.
    next: i64,
}

impl Place {
    /// Takes in what is there, so that none of it becomes an event.
    fn open(root: &Path, last: Option<Last>, now: i64) -> Option<Place> {
        root.is_dir().then(|| Place {
            root: root.to_path_buf(),
            opened: now,
            noted: 0,
            head: paths::resolve(root).gitdir.map(|dir| Head::of(dir, last)),
            lists: Lists::default(),
            files: None,
            changed: BTreeMap::new(),
            swept: HashMap::new(),
            committed: HashMap::new(),
        })
    }

    fn look(&mut self, shared: &Shared, workspace: &str, now: i64) -> ApiResult<()> {
        // `git.init` can make the repository of a folder that is on screen (docs/desktop.md section 9.1).
        // What was committed there since the last look is told; git has seconds in its log.
        if self.head.is_none() {
            let found = paths::resolve(&self.root);
            let own = found.gitdir.filter(|_| found.root == self.root);
            let at = self.opened.max(now - AWAY + NOTED) - 1_000;
            let read = Read::Nothing;
            self.head = own.map(|dir| Head::of(dir, Some(Last { read, at })));
        }
        let mut rests = true;
        let mut listed = true;
        if let Some(head) = &mut self.head {
            let was = head.index;
            rests = head.rests(now);
            listed = was == head.index;
            // Whose a commit is that was made while no host ran, the transcripts say.
            let waits = head.known.is_none()
                && head.last.is_some()
                && now - self.opened < BEHIND
                && is_behind(shared, workspace)?;
            if rests
                && !waits
                && let Some(news) = head.news(&self.root)
            {
                let mut commits = Vec::new();
                for commit in &news.commits {
                    let files = commit.files(&self.root);
                    if let Some(before) = &news.before {
                        let before = (before.clone(), now);
                        let files = files.iter().map(|path| (path.clone(), before.clone()));
                        self.committed.extend(files);
                    }
                    commits.push((commit, files));
                }
                let agents = news.looked.is_some_and(|at| now - at >= AWAY);
                // One transaction: a host that is killed here tells a commit neither twice nor never.
                shared.with(|j| {
                    j.batch(|j| {
                        for (commit, files) in &commits {
                            commit.store(j, (workspace, &self.root), files, agents)?;
                        }
                        let newest = head.known.as_ref().and_then(|known| known.first());
                        Last::put(j, workspace, newest, now)
                    })
                })?;
                self.noted = now;
                self.swept
                    .extend(news.swept.into_iter().map(|path| (path, now)));
            } else if head.known.is_some() && now - self.noted >= NOTED {
                shared.with(|j| Last::looked(j, workspace, now))?;
                self.noted = now;
            }
        }
        self.swept.retain(|_, at| now - *at < SWEPT);
        self.committed.retain(|_, (_, at)| now - *at < SWEPT);
        self.find(now, listed);
        // While git moves `HEAD` nobody can say whether a file is the person's change or git's.
        if rests {
            self.judge(shared, workspace, now)?;
        }
        Ok(())
    }

    /// Looks which files changed since the last time. `listed` says that the index is still the one
    /// the files were listed from.
    fn find(&mut self, now: i64, listed: bool) {
        let Some(files) = &mut self.files else {
            let Some(list) = files::list(&mut self.lists, &self.root, &[]) else {
                return;
            };
            self.files = Some(Files::of(&self.root, list.files, now));
            return;
        };
        if now < files.next && listed {
            return;
        }
        let started = Instant::now();
        let mut found = files.changed(&self.root);
        let fresh = files.appeared(&self.root, self.head.is_some());
        found.extend(files.add(&self.root, fresh));
        // What only the index tells was there before: a file that is no longer ignored.
        if !listed && let Some(list) = files::list(&mut self.lists, &self.root, &[]) {
            files.ignored.clear();
            files.add(&self.root, list.files);
        }
        for (path, at) in found {
            let first = self.changed.get(&path).map_or(now, |change| change.found);
            let change = Change {
                at,
                found: first,
                is_held: false,
            };
            self.changed.insert(path, change);
        }
        let took = (started.elapsed() * PART).as_millis() as i64;
        files.next = now + FILES_EVERY.max(took) - SLACK;
    }

    /// Records the changes that nobody else made.
    fn judge(&mut self, shared: &Shared, workspace: &str, now: i64) -> ApiResult<()> {
        let mut due: Vec<_> = (self.changed.iter())
            .filter(|(_, change)| now - change.at >= SETTLE)
            .collect();
        // Those that were held come last: many of them never keep another one waiting.
        due.sort_by_key(|(_, change)| change.is_held);
        let due: Vec<(String, i64)> = (due.into_iter())
            .map(|(path, change)| (path.clone(), change.at))
            .take(MOST)
            .collect();
        if due.is_empty() {
            return Ok(());
        }
        let behind = is_behind(shared, workspace)?;
        for (path, at) in due {
            if behind
                && self
                    .changed
                    .get(&path)
                    .is_some_and(|c| now - c.found < BEHIND)
            {
                continue;
            }
            let (work, latest) = shared.with(|j| {
                let c = j.db();
                let work = ran::at(c, workspace, at - SLACK, at + SLACK).map_err(internal)?;
                let latest = latest_version(c, workspace, "", &path).map_err(internal)?;
                Ok((work, latest))
            })?;
            let found = self.changed.get(&path).map_or(now, |change| change.found);
            match work {
                // It may have waited for an answer then: its end says when it began.
                Work::Open => continue,
                Work::Behind if now - found < ran::OUTLIVED => continue,
                Work::Ran => {}
                Work::None | Work::Behind => {
                    let waits = (self.changed.get(&path)).is_some_and(|c| now - c.found < HELD);
                    if !self.store(shared, &path, at, latest, waits)? {
                        if let Some(change) = self.changed.get_mut(&path) {
                            change.is_held = true;
                        }
                        continue;
                    }
                }
            }
            self.changed.remove(&path);
        }
        Ok(())
    }

    /// Whether a file was written since the look that found it: what it holds now may be of somebody else,
    /// and the next one says when that was.
    fn is_written_again(&self, path: &str) -> bool {
        let known = self.files.as_ref().and_then(|files| files.marks.get(path));
        Mark::at(&self.root.join(path)).as_ref() != known
    }

    /// Stores what the person made of a file, unless it is what somebody stored already or what git
    /// put there. `false` when another program holds the file or has written it meanwhile, or holds a record
    /// that says what LEMON wrote and `waits` is given: a later look stores it.
    fn store(
        &self,
        shared: &Shared,
        path: &str,
        at: i64,
        latest: Option<Version>,
        waits: bool,
    ) -> ApiResult<bool> {
        let full = self.root.join(path);
        let bytes = match fs::metadata(&full) {
            Ok(meta) if meta.len() > MAX_TEXT as u64 => return Ok(true),
            Ok(_) => match fs::read(&full) {
                Ok(_) if self.is_written_again(path) => return Ok(false),
                Ok(bytes) => Some(bytes),
                Err(error) => return Ok(!held(&error)),
            },
            Err(error) if held(&error) => return Ok(false),
            Err(_) => None,
        };
        let text = match &bytes {
            Some(bytes) => match as_text(bytes) {
                Some(text) => Some(text),
                None => return Ok(true),
            },
            None => None,
        };
        let hash = rows::sha256(text.unwrap_or("").as_bytes());
        if (latest.as_ref()).is_some_and(|v| v.is(&hash, text.is_none()) && v.event.is_some()) {
            return Ok(true);
        }
        // What Connect wrote and Disconnect took back is LEMON's (docs/extension.md section 4.14).
        let (ours, is_held) = connect_writes(shared.root());
        if (ours.iter()).any(|write| write.is_of(&self.root, path, &hash, text.is_none())) {
            return Ok(true);
        }
        if is_held && waits {
            return Ok(false);
        }
        let swept = self.swept.contains_key(path);
        let head = match self.committed.get(path) {
            // Saved and committed between two looks: `HEAD` has the change already.
            Some((before, _)) if !swept => {
                git_output(&self.root, &["show", &format!("{before}:{path}")])
            }
            _ if self.head.is_some() && (latest.is_none() || swept) => git_show(&self.root, path),
            _ => None,
        };
        let is_head = match (&head, text) {
            (Some(head), Some(text)) => in_endings_of(head.clone(), text) == text.as_bytes(),
            (None, None) => true,
            _ => false,
        };
        if swept && is_head {
            return Ok(true);
        }
        shared.with(|j| {
            j.record_save(Save {
                root: &self.root,
                path,
                text,
                head,
                at,
                seen: true,
            })
        })?;
        Ok(true)
    }
}

impl Files {
    fn of(root: &Path, list: Vec<String>, now: i64) -> Files {
        let mut files = Files {
            marks: HashMap::with_capacity(list.len()),
            folders: HashMap::new(),
            ignored: HashSet::new(),
            next: now + FILES_EVERY - SLACK,
        };
        files.watch(root, "");
        files.add(root, list);
        files
    }

    /// Looks for new names in `folder` from now on, and in those above it.
    fn watch(&mut self, root: &Path, folder: &str) {
        let mut next = Some(folder);
        while let Some(folder) = next {
            if self.folders.contains_key(folder) {
                return;
            }
            let mark = Mark::at(&root.join(folder));
            self.folders.insert(folder.to_owned(), mark);
            next = (!folder.is_empty()).then(|| files::dir_of(folder));
        }
    }

    /// Takes in the files of `list` that are new: each with the time it came.
    fn add(&mut self, root: &Path, list: Vec<String>) -> Vec<(String, i64)> {
        let mut found = Vec::new();
        for path in list {
            if self.marks.contains_key(&path) || files::excluded_by(&path, &[]).is_some() {
                continue;
            }
            let full = root.join(&path);
            let Some(meta) = fs::symlink_metadata(&full).ok().filter(Metadata::is_file) else {
                continue;
            };
            self.watch(root, files::dir_of(&path));
            self.marks.insert(path.clone(), Mark::of(&meta));
            found.push((path, came(&meta)));
        }
        found
    }

    /// The known files that were written or went, and when.
    fn changed(&mut self, root: &Path) -> Vec<(String, i64)> {
        let mut found = Vec::new();
        self.marks.retain(|path, mark| {
            let full = root.join(path);
            match fs::symlink_metadata(&full).ok().filter(Metadata::is_file) {
                Some(meta) => {
                    let now = Mark::of(&meta);
                    if now != *mark {
                        *mark = now;
                        found.push((path.clone(), came(&meta)));
                    }
                    true
                }
                None => {
                    let at = folder_mtime(root, &full).map_or(0, |time| time.at);
                    found.push((path.clone(), at));
                    false
                }
            }
        });
        found
    }

    /// The files with a new name in a folder that changed, without those git ignores.
    fn appeared(&mut self, root: &Path, git: bool) -> Vec<String> {
        let mut names = Vec::new();
        let mut opened = Vec::new();
        for (folder, mark) in &mut self.folders {
            let full = root.join(folder);
            let now = Mark::at(&full);
            if now == *mark {
                continue;
            }
            opened.push((folder.clone(), *mark));
            *mark = now;
            for entry in fs::read_dir(&full).into_iter().flatten().flatten() {
                let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type())
                else {
                    continue;
                };
                let left_out = kind.is_dir() && EXCLUDED.contains(&name.as_str());
                let path = files::join(folder, &name);
                if !left_out && !self.marks.contains_key(&path) && !self.ignored.contains(&path) {
                    names.push((path, kind.is_dir()));
                }
            }
        }
        self.folders.retain(|_, mark| mark.is_some());
        names.retain(|(path, is_dir)| !is_dir || !self.folders.contains_key(path));
        let mut found = Vec::new();
        for (path, is_dir) in &names {
            match is_dir {
                true => below(root, path, &mut found, &mut |empty| self.watch(root, empty)),
                false => found.push(path.clone()),
            }
        }
        if !git || found.is_empty() {
            return found;
        }
        let Some(kept) = unignored(root, &names) else {
            // git did not answer: the next look finds the same folders changed.
            self.folders.extend(opened);
            return Vec::new();
        };
        let is_kept = |path: &str| kept.iter().any(|file| file == path || is_in(file, path));
        let ignored = names.iter().filter(|(path, _)| !is_kept(path));
        let ignored: Vec<String> = ignored.map(|(path, _)| path.clone()).collect();
        self.ignored.extend(ignored);
        kept
    }
}

fn is_in(file: &str, folder: &str) -> bool {
    file.strip_prefix(folder)
        .is_some_and(|rest| rest.starts_with('/'))
}

/// The files below `folder`. `empty` is told a folder that holds nothing yet.
fn below(root: &Path, folder: &str, out: &mut Vec<String>, empty: &mut dyn FnMut(&str)) {
    let mut any = false;
    let entries = fs::read_dir(root.join(folder)).into_iter().flatten();
    for entry in entries.flatten() {
        any = true;
        let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else {
            continue;
        };
        let path = files::join(folder, &name);
        if kind.is_file() {
            out.push(path);
        } else if kind.is_dir() && !EXCLUDED.contains(&name.as_str()) {
            below(root, &path, out, empty);
        }
    }
    if !any {
        empty(folder);
    }
}

/// The files that git does not ignore among `names` and below them. `None` when git does not answer.
fn unignored(root: &Path, names: &[(String, bool)]) -> Option<Vec<String>> {
    let mut kept = Vec::new();
    for part in names.chunks(100) {
        let mut args = vec![
            "--literal-pathspecs",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
        ];
        args.extend(part.iter().map(|(path, _)| path.as_str()));
        kept.extend(names_of(&git_output(root, &args)?));
    }
    Some(kept)
}

/// The paths git printed with `-z`.
fn names_of(out: &[u8]) -> Vec<String> {
    let names = out.split(|b| *b == 0).filter(|name| !name.is_empty());
    names
        .filter_map(|name| String::from_utf8(name.to_vec()).ok())
        .collect()
}

fn millis(time: SystemTime) -> Option<i64> {
    let since = time.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis()).ok()
}

/// When a file came to what it is: one that was moved or unpacked keeps the time it was written.
fn came(meta: &Metadata) -> i64 {
    let times = [meta.modified().ok(), meta.created().ok()];
    let at = times.into_iter().flatten().filter_map(millis).max();
    #[cfg(unix)]
    let at = {
        use std::os::unix::fs::MetadataExt;
        at.max(Some(meta.ctime() * 1000 + meta.ctime_nsec() / 1_000_000))
    };
    at.unwrap_or(0)
}

/// How far the transcript of a called conversation of the project is read.
struct End {
    /// Where its call says it is.
    called: Option<String>,
    read: Option<(String, i64)>,
}

impl End {
    fn is_behind(&self) -> bool {
        match (&self.read, &self.called) {
            (Some((path, offset)), _) => {
                fs::metadata(path).is_ok_and(|meta| meta.len() > *offset as u64)
            }
            (None, Some(path)) => fs::metadata(path).is_ok_and(|meta| meta.len() > 0),
            (None, None) => false,
        }
    }
}

/// Whether a transcript of the project is not read to its end.
fn is_behind(shared: &Shared, workspace: &str) -> ApiResult<bool> {
    let ends = shared.with(|j| ends(j.db(), workspace).map_err(internal))?;
    Ok(ends.into_iter().any(|end| end.is_behind()))
}

fn ends(c: &Connection, workspace: &str) -> anyhow::Result<Vec<End>> {
    let mut stmt = c.prepare_cached(
        "SELECT c.transcript, t.path, t.offset FROM called c
         LEFT JOIN sessions s ON s.actor=c.agent AND s.agent_session=c.conversation
         LEFT JOIN transcripts t ON t.session=s.id
         WHERE c.workspace=?1 AND c.ended IS NULL",
    )?;
    let rows = stmt.query_map(params![workspace], |r| {
        let path: Option<String> = r.get(1)?;
        Ok(End {
            called: r.get(0)?,
            read: path.zip(r.get(2)?),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The commits and moves of `HEAD`.
struct Head {
    gitdir: PathBuf,
    /// `HEAD`, its log and the branch it names.
    refs: Vec<Option<Mark>>,
    index: Option<Mark>,
    /// How often git is asked for the moves of the newest change yet.
    tries: u8,
    /// The newest moves of the last look. `None` until git has told them once.
    known: Option<Vec<Move>>,
    /// Where the host before this one was.
    last: Option<Last>,
}

/// What a host read last of the moves of `HEAD` in a project, and when a host last looked.
struct Last {
    read: Read,
    at: i64,
}

enum Read {
    /// Up to this move, `None` in a repository without a commit.
    Until(Option<Move>),
    /// Nothing, since the first call of the last day: no host lived until its first look.
    Nothing,
}

impl Last {
    fn of(c: &Connection, workspace: &str, now: i64) -> Result<Option<Last>> {
        let row: Option<(String, i64)> = c
            .prepare_cached("SELECT move, at FROM app_heads WHERE workspace=?1")?
            .query_row([workspace], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if let Some((newest, at)) = row {
            let read = Read::Until(serde_json::from_str(&newest)?);
            return Ok(Some(Last { read, at }));
        }
        let called: Option<i64> = c.query_row(
            "SELECT MIN(called) FROM called WHERE workspace=?1 AND called>?2",
            params![workspace, now - DAY],
            |r| r.get(0),
        )?;
        let read = Read::Nothing;
        Ok(called.map(|at| Last { read, at }))
    }

    fn put(j: &mut Journal, workspace: &str, newest: Option<&Move>, now: i64) -> ApiResult<()> {
        let newest = serde_json::to_string(&newest).map_err(internal)?;
        j.transact(|c| {
            c.run(
                "INSERT INTO app_heads(workspace, move, at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(workspace) DO UPDATE SET move=excluded.move, at=excluded.at",
                params![workspace, newest, now],
            )?;
            Ok(())
        })
        .map_err(internal)
    }

    fn looked(j: &mut Journal, workspace: &str, now: i64) -> ApiResult<()> {
        let sql = "UPDATE app_heads SET at=?2 WHERE workspace=?1";
        j.transact(|c| {
            c.run(sql, params![workspace, now])?;
            Ok(())
        })
        .map_err(internal)
    }
}

/// One move of `HEAD`.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Move {
    sha: String,
    /// When its commit was made and when `HEAD` went there, in seconds.
    made: i64,
    moved: i64,
    /// `commit: Add x`, `checkout: moving from main to topic`.
    what: String,
    subject: String,
    refs: String,
}

impl Move {
    /// Whether the files it changed were written by the person before it, not by git.
    fn is_commit(&self) -> bool {
        self.what.starts_with("commit")
    }

    /// Whether both are one line of git's log. The branches at a commit are no part of it: they go
    /// on with the next one.
    fn is(&self, other: &Move) -> bool {
        (&self.sha, self.moved, &self.what) == (&other.sha, other.moved, &other.what)
    }

    /// Stores the commit it made. With `agents` only one that a command of an agent made.
    fn store(
        &self,
        j: &mut Journal,
        (workspace, root): (&str, &Path),
        files: &[String],
        agents: bool,
    ) -> ApiResult<()> {
        let at = self.made * 1000;
        if agents && !relink::is_of_an_agent(j.db(), workspace, root, at).map_err(internal)? {
            return Ok(());
        }
        let root = root.to_string_lossy();
        j.record_git(&root, &self.sha, &self.subject, &self.refs, files, at)?;
        Ok(())
    }

    fn files(&self, root: &Path) -> Vec<String> {
        let args = [
            "diff-tree",
            "--no-commit-id",
            "--name-only",
            "-r",
            "-z",
            "--root",
        ];
        let args: Vec<&str> = args.into_iter().chain([self.sha.as_str()]).collect();
        names_of(&git_output(root, &args).unwrap_or_default())
    }
}

struct News {
    /// When the host before this one looked last, in the first news of this one.
    looked: Option<i64>,
    /// Where `HEAD` was at the last look.
    before: Option<String>,
    /// The commits made since the last look, oldest first.
    commits: Vec<Move>,
    swept: BTreeSet<String>,
}

impl Head {
    fn of(gitdir: PathBuf, last: Option<Last>) -> Head {
        Head {
            refs: Vec::new(),
            index: Mark::at(&gitdir.join("index")),
            gitdir,
            tries: TRIES,
            known: None,
            last,
        }
    }

    /// Whether git is at rest: `HEAD` stands where it stood at the last look, and no git works on the
    /// index or in the middle of a rebase.
    fn rests(&mut self, now: i64) -> bool {
        self.index = Mark::at(&self.gitdir.join("index"));
        let head = fs::read_to_string(self.gitdir.join("HEAD")).unwrap_or_default();
        let branch = head.strip_prefix("ref: ").map(str::trim);
        let names = ["HEAD", "logs/HEAD", "packed-refs"];
        let refs: Vec<Option<Mark>> = (names.into_iter().chain(branch))
            .map(|name| Mark::at(&self.gitdir.join(name)))
            .collect();
        let first = self.refs.is_empty();
        if refs != self.refs {
            self.refs = refs;
            self.tries = TRIES;
            if !first {
                return false;
            }
        }
        let works = written(&self.gitdir.join("index.lock")).is_some_and(|at| now - at < LOCK_AGE);
        let rebases = ["rebase-merge", "rebase-apply"];
        !works && !rebases.iter().any(|name| self.gitdir.join(name).exists())
    }

    /// What moved `HEAD` since the last look, read from git's own log of its moves.
    fn news(&mut self, root: &Path) -> Option<News> {
        if self.tries == 0 {
            return None;
        }
        self.tries -= 1;
        // A repository without a commit has no log and no branch yet.
        let empty = self.refs[1..].iter().all(Option::is_none);
        let count = match self.known {
            Some(_) => MOVES,
            None => FIRST_MOVES,
        };
        let moves = match empty {
            true => Vec::new(),
            false => moves(root, count)?,
        };
        self.tries = 0;
        let place = |last: &Move| moves.iter().position(|m| m.is(last));
        let (known, count, looked) = match (self.known.replace(moves.clone()), self.last.take()) {
            (Some(known), _) => {
                let count = known.first().and_then(place).unwrap_or(moves.len());
                (known, count, None)
            }
            // git may no longer say what came after the move: then nobody knows what is new.
            (None, Some(Last { read, at })) => {
                let (known, count) = match read {
                    Read::Until(None) => (None, moves.len()),
                    Read::Until(Some(last)) => {
                        let count = place(&last).unwrap_or(0);
                        (Some(last), count)
                    }
                    Read::Nothing => {
                        let since = moves.iter().take_while(|m| m.moved * 1000 > at);
                        let count = since.count();
                        (moves.get(count).cloned(), count)
                    }
                };
                (known.into_iter().collect(), count, Some(at))
            }
            (None, None) => (Vec::new(), 0, None),
        };
        let (last, fresh) = (known.first(), &moves[..count]);
        let is_known = |sha: &str| known.iter().any(|m| m.sha == sha);
        let mut commits = made(&moves, fresh.len());
        commits.retain(|commit| !is_known(&commit.sha));
        let mut swept = BTreeSet::new();
        if let (Some(last), Some(now)) = (last, moves.first())
            && last.sha != now.sha
            && !fresh.iter().all(Move::is_commit)
        {
            let args = ["diff-tree", "--name-only", "-r", "-z", &last.sha, &now.sha];
            swept.extend(names_of(&git_output(root, &args).unwrap_or_default()));
        }
        Some(News {
            looked,
            before: last.map(|last| last.sha.clone()),
            commits,
            swept,
        })
    }
}

/// The newest moves of `HEAD`, the newest first.
fn moves(root: &Path, count: &str) -> Option<Vec<Move>> {
    let read = |args: &[&str]| git_output(root, args).map(|out| moves_of(&out));
    let log = ["log", "-g", count, "--date=unix", MOVE_FORMAT, "HEAD"];
    let moves = read(&log).unwrap_or_default();
    // Without a log of its moves (git can be told to keep none), `HEAD`'s own commit and its time.
    match moves.first().is_some_and(|m| m.refs.starts_with("HEAD")) {
        true => Some(moves),
        false => read(&["log", "-1", MOVE_FORMAT]),
    }
}

fn moves_of(out: &[u8]) -> Vec<Move> {
    let text = String::from_utf8_lossy(out);
    text.lines()
        .filter_map(|line| {
            let mut parts = line.split('\0');
            let mut next = || parts.next().unwrap_or("");
            let (sha, made, name) = (next(), next().parse().ok()?, next());
            let moved = name
                .split_once("@{")
                .and_then(|(_, at)| at.strip_suffix('}'));
            Some(Move {
                sha: sha.to_owned(),
                made,
                moved: moved.and_then(|at| at.parse().ok()).unwrap_or(made),
                what: next().to_owned(),
                subject: next().to_owned(),
                refs: next().to_owned(),
            })
        })
        .collect()
}

/// The commits that the `fresh` newest of `moves` made, oldest first (docs/extension.md section 4.3).
/// git takes the time of a commit and that of the move to it from one look at the clock, so a move
/// to an older commit made none: a checkout, a reset, a stash, a fast-forward. A rebase makes many,
/// of which the last is told, and an amended commit is left out, since another took its place.
fn made(moves: &[Move], fresh: usize) -> Vec<Move> {
    const MAKES_ONE: [&str; 5] = ["commit", "merge", "pull", "cherry-pick", "revert"];
    let first = moves.first().map_or("", |m| m.refs.as_str());
    let first = first
        .strip_prefix("HEAD -> ")
        .and_then(|refs| refs.split(',').next());
    let mut branch = first.map(str::to_owned);
    let mut amended = false;
    let mut found: Vec<Move> = Vec::new();
    for (index, one) in moves.iter().take(fresh).enumerate() {
        let word = one
            .what
            .split(|c: char| !c.is_alphanumeric() && c != '-')
            .next();
        let makes = index == 0 || word.is_some_and(|word| MAKES_ONE.contains(&word));
        if (one.moved - one.made).abs() <= 1 && !amended && makes {
            // `HEAD` may have gone back to a commit just made: its place is the move that made it.
            found.retain(|commit| commit.sha != one.sha);
            let refs = branch.as_ref().map(|branch| format!("HEAD -> {branch}"));
            found.push(Move {
                refs: refs.unwrap_or_default(),
                ..one.clone()
            });
        }
        amended = one.what.starts_with("commit (amend)");
        let left = one.what.strip_prefix("checkout: moving from ");
        if let Some((left, _)) = left.and_then(|rest| rest.split_once(" to ")) {
            let is_sha = left.len() >= 40 && left.bytes().all(|b| b.is_ascii_hexdigit());
            branch = (!is_sha).then(|| left.to_owned());
        }
    }
    found.reverse();
    found
}
