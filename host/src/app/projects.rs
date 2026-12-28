//! The projects of the menu (docs/desktop.md sections 5.8 and 6.1): the folders whose conversations
//! called LEMON.
use super::{
    App,
    model::{AppRequest, Project, RequestState},
    store,
};
use crate::{
    api::ApiResult,
    journal::{Journal, Shared, branch_of, internal, resolve},
};
use anyhow::Result;
use rusqlite::Connection;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::PoisonError,
    time::Instant,
};

/// The projects that are listed, the last call first. What the folder itself says is not in it yet
/// (`look_at_folders`): no folder is read while the journal is held.
pub fn listed(db: &Connection, requests: &[AppRequest]) -> Result<Vec<Project>> {
    let mut projects = db
        .prepare_cached(
            "SELECT w.id, w.name, w.root, p.called, p.opened
             FROM app_projects p JOIN workspaces w ON w.id=p.workspace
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
    for project in projects {
        (project.git, project.branch) = folder(&project.root);
    }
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
        .window(Instant::now())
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
