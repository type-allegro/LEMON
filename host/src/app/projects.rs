//! The projects of the menu (docs/desktop.md sections 5.8 and 6.1): the folders whose conversations
//! called LEMON.
use super::{
    App,
    model::{AppRequest, CheckCommand, Project, RequestState},
    store,
};
use crate::{
    api::ApiResult,
    coderun::{self, detect_verify},
    journal::{Journal, Shared, branch_of, internal, resolve},
};
use anyhow::Result;
use rusqlite::Connection;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Condvar, LazyLock, Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// The projects that are listed, the last call first. What the folder itself says is not in it yet
/// (`look_at_folders`): no folder is read while the journal is held.
pub fn listed(db: &Connection, requests: &[AppRequest]) -> Result<Vec<Project>> {
    let mut projects = db
        .prepare_cached(
            "SELECT w.id, w.name, w.root, p.called, p.opened, c.command, coalesce(j.joins, 0)
             FROM app_projects p JOIN workspaces w ON w.id=p.workspace
             LEFT JOIN app_checks c ON c.workspace=p.workspace
             LEFT JOIN app_joins j ON j.workspace=p.workspace
             WHERE p.listed=1 ORDER BY p.called DESC, w.id",
        )?
        .query_map([], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                above: None,
                root: row.get(2)?,
                branch: None,
                git: false,
                called: row.get(3)?,
                opened: row.get(4)?,
                waiting: 0,
                checks: CheckCommand {
                    set: row.get(5)?,
                    found: None,
                },
                joins: row.get(6)?,
                repo: None,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for project in &mut projects {
        let waits = |request: &&AppRequest| {
            request.project == project.id && request.state == RequestState::Open
        };
        project.waiting = u32::try_from(requests.iter().filter(waits).count())?;
    }
    name_apart(&mut projects);
    Ok(projects)
}

/// Gives projects of one name the folder above, or as many folders above as tell them apart.
fn name_apart(projects: &mut [Project]) {
    let mut same: HashMap<&str, Vec<usize>> = HashMap::new();
    for (at, project) in projects.iter().enumerate() {
        same.entry(&project.name).or_default().push(at);
    }
    let groups: Vec<Vec<usize>> = same.into_values().filter(|of| of.len() > 1).collect();
    for group in groups {
        let folders: Vec<Vec<String>> = group
            .iter()
            .map(|at| folders_above(&projects[*at].root))
            .collect();
        for (mine, at) in group.iter().enumerate() {
            let own = &folders[mine];
            let above = (1..=own.len())
                .map(|count| &own[own.len() - count..])
                .find(|above| {
                    folders
                        .iter()
                        .enumerate()
                        .all(|(other, folders)| other == mine || !folders.ends_with(above))
                })
                .unwrap_or(own);
            projects[*at].above = (!above.is_empty()).then(|| above.join("/"));
        }
    }
}

/// The names of the folders a folder lies in, the outermost first.
fn folders_above(root: &str) -> Vec<String> {
    Path::new(root)
        .parent()
        .map(|above| {
            above
                .iter()
                .map(|name| name.to_string_lossy().into_owned())
                .filter(|name| name != "/" && name != "\\")
                .collect()
        })
        .unwrap_or_default()
}

/// Whether the folder is a git checkout, and its branch, read from `.git` without starting git. A
/// folder that is gone is none.
pub fn folder(root: &str) -> (bool, Option<String>) {
    let root = PathBuf::from(root);
    if !root.is_dir() {
        return (false, None);
    }
    let found = resolve(&root);
    match found.gitdir.filter(|_| found.root == root) {
        Some(gitdir) => (true, branch_of(&gitdir)),
        None => (false, None),
    }
}

pub fn look_at_folders(projects: &mut [Project]) {
    for project in &mut *projects {
        (project.git, project.branch) = folder(&project.root);
        project.checks.found = detect_verify(Path::new(&project.root), None);
        BEGINNINGS.ask(&project.root);
    }
    // git reads all of them at once by now.
    for project in projects {
        project.repo = BEGINNINGS.said(&project.root, |since| since + SOON);
    }
}

// ------------------------------------------------------------------------------ the repository

/// For how long after it was asked git keeps an answer waiting. The hook of an agent waits for one of
/// these answers, and a long history takes seconds: the window hears of it then (`state::watch`).
const SOON: Duration = Duration::from_millis(150);
/// git is asked again this long after it could not say where a history begins.
const AGAIN: Duration = Duration::from_secs(60);

/// What the files of git say of the newest commit of a folder. No git is started for it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Newest {
    /// No repository, no commit, or the end of a history that was cloned without its beginning.
    None,
    /// The branch names one.
    There,
    /// Only git can say it: the names of all branches are in one file.
    Perhaps,
}

impl Newest {
    fn of(root: &str) -> Self {
        let root = Path::new(root);
        let found = resolve(root);
        let Some(gitdir) = found.gitdir.filter(|_| found.root == root) else {
            return Self::None;
        };
        if gitdir.join("shallow").is_file() {
            return Self::None;
        }
        let head = fs::read_to_string(gitdir.join("HEAD")).unwrap_or_default();
        match head.trim().strip_prefix("ref:") {
            Some(name) if gitdir.join(name.trim()).is_file() => Self::There,
            None if !head.trim().is_empty() => Self::There,
            _ if gitdir.join("packed-refs").is_file() || gitdir.join("reftable").is_dir() => {
                Self::Perhaps
            }
            _ => Self::None,
        }
    }
}

/// What git said of where the history of a folder begins.
enum Beginning {
    /// It reads since then.
    Read(Instant),
    At(String),
    /// It could not say it then.
    Unsaid(Instant, Newest),
}

/// Where the histories of the projects begin, by their folders (docs/inside.md section 9.3). It never
/// changes once there is a commit, so git reads it once.
#[derive(Default)]
struct Beginnings {
    known: Mutex<HashMap<String, Beginning>>,
    heard: Condvar,
}

static BEGINNINGS: LazyLock<Beginnings> = LazyLock::new(Beginnings::default);

impl Beginnings {
    /// Has git read it, if nobody did.
    fn ask(&'static self, root: &str) {
        let newest = Newest::of(root);
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        if newest == Newest::None {
            known.remove(root);
            return;
        }
        let is_over = match known.get(root) {
            None => true,
            Some(Beginning::Read(_) | Beginning::At(_)) => false,
            Some(Beginning::Unsaid(at, then)) => *then != newest || at.elapsed() >= AGAIN,
        };
        if !is_over {
            return;
        }
        let (since, folder) = (Instant::now(), root.to_owned());
        let read = thread::Builder::new().spawn(move || {
            let begins = first_commit(&folder);
            let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
            // The folder can be another repository by now, which is read by itself.
            if matches!(known.get(&folder), Some(Beginning::Read(at)) if *at == since) {
                let said = begins.map_or(Beginning::Unsaid(Instant::now(), newest), Beginning::At);
                known.insert(folder, said);
            }
            self.heard.notify_all();
        });
        let now = match read {
            Ok(_) => Beginning::Read(since),
            Err(_) => Beginning::Unsaid(since, newest),
        };
        known.insert(root.to_owned(), now);
    }

    /// What git said, which can still read until the moment `until` gives for the one it began at.
    fn said(&self, root: &str, until: impl Fn(Instant) -> Instant) -> Option<String> {
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            let since = match known.get(root)? {
                Beginning::At(commit) => return Some(commit.clone()),
                Beginning::Unsaid(..) => return None,
                Beginning::Read(since) => *since,
            };
            let left = until(since).saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            known = self
                .heard
                .wait_timeout(known, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

/// The commit the history of a folder begins with, the first one in the order of git when there are
/// several. What one computer put in the place of a commit for itself is not looked at.
fn first_commit(root: &str) -> Option<String> {
    let args = [
        "--no-replace-objects",
        "rev-list",
        "--max-parents=0",
        "HEAD",
    ];
    let out = coderun::git::run(Path::new(root), &args, &[]);
    let commit = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .map(str::to_owned);
    commit.filter(|commit| out.ok && is_commit(commit))
}

/// Whether `text` can be the whole name of a commit, as `Project.repo` has it.
pub fn is_commit(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The repository the folder `root` belongs to (`Project.repo`). git can still read it `within` this time.
pub fn repo(root: &str, within: Duration) -> Option<String> {
    let until = Instant::now() + within;
    BEGINNINGS.ask(root);
    BEGINNINGS.said(root, |_| until)
}

/// `app.open`: lists the project of a folder, as a call from it does, and says its ID. In a git
/// checkout that is the checkout the folder is in.
pub fn open(journal: &mut Journal, root: &str, now: i64) -> ApiResult<String> {
    let project = journal.open_workspace(root)?.id;
    journal
        .transact(|c| {
            let seq = crate::approval::record::next_seq(c)?;
            store::begun(c, &project, now, seq)
        })
        .map_err(internal)?;
    Ok(project)
}

/// Keeps when a project was on screen last: when the window shows it, and when it shows another
/// one, or is gone.
pub fn shown(app: &App, journal: &Shared, now: i64) {
    let shown = app
        .lease
        .own(Instant::now())
        .and_then(|window| window.project);
    let mut last = app.shown.lock().unwrap_or_else(PoisonError::into_inner);
    if *last == shown {
        return;
    }
    let stored = journal.with(|j| {
        j.transact(|c| {
            let seq = crate::approval::record::next_seq(c)?;
            for project in last.iter().chain(shown.iter()) {
                store::opened(c, project, now, seq)?;
            }
            Ok(())
        })
        .map_err(internal)
    });
    if stored.is_ok() {
        *last = shown;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(root: &str) -> Project {
        Project {
            id: root.to_owned(),
            name: root.rsplit('/').next().unwrap().to_owned(),
            above: None,
            root: root.to_owned(),
            branch: None,
            git: false,
            called: 1,
            opened: None,
            waiting: 0,
            checks: CheckCommand::default(),
            joins: true,
            repo: None,
        }
    }

    #[test]
    fn projects_of_one_name_show_the_folder_above_and_others_do_not() {
        let mut projects = [
            "/work/one/app",
            "/work/two/app",
            "/work/shop",
            "/a/x/api",
            "/b/x/api",
            "/api",
        ]
        .map(project);
        name_apart(&mut projects);
        let above: Vec<_> = projects.iter().map(|p| p.above.as_deref()).collect();
        assert_eq!(
            above,
            [
                Some("one"),
                Some("two"),
                None,
                Some("a/x"),
                Some("b/x"),
                None
            ]
        );
    }
}
