//! The sets of a day (docs/desktop.md section 12.7): what each task changed in the folder of the
//! project. A task is a track of the timeline (`app::events::task::Tracks`). `app.changes` lists the
//! sets, and the scope `{ task, since, until }` is the edits of one of them.
//!
//! Only what stands in the folder counts. An edit in the copy of a Run or in another worktree is in no
//! set, and the applied result of a Run is a set of its own. What an undo wrote is no set: it is told by
//! the changes it took back.
use super::{
    data::{self, Asked, Edit, Time, internal},
    net::{self, Net},
};
use crate::{
    api::ApiResult,
    app::{
        changes::{ChangeSet, ChangedPath},
        events::task::Tracks,
    },
    coderun::result,
    revert::{back::Backs, valid_relative},
};
use anyhow::Result;
use rusqlite::{Connection, params};
use std::collections::{HashMap, HashSet};

/// The agents of a project's conversations.
const TOOLS: [&str; 3] = ["claude-code", "codex", "cursor"];

/// The edits in the folder of the project itself, whoever made them, oldest first.
pub(crate) fn in_folder(
    c: &Connection,
    workspace: &str,
    time: Time,
    asked: Asked<'_>,
) -> Result<Vec<Edit>> {
    let mut edits = data::edits_in(c, workspace, time, asked)?;
    edits.retain(|e| e.tree.is_empty() && valid_relative(&e.path));
    Ok(edits)
}

/// Those of `edits` that a task made, each with the name of its track.
fn by_task(c: &Connection, workspace: &str, edits: &[Edit]) -> Result<Vec<(String, Edit)>> {
    // LEMON wrote these files itself: for an undo, or as the result of a Run.
    let own: HashSet<i64> = c
        .prepare_cached(
            "SELECT episode FROM reverts WHERE workspace=?1 AND episode IS NOT NULL
             UNION ALL
             SELECT json_extract(applied, '$.episode') FROM coderuns
             WHERE workspace=?1 AND json_extract(applied, '$.episode') IS NOT NULL",
        )?
        .query_map([workspace], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut tracks = Tracks::new(c, workspace)?;
    let mut found = Vec::new();
    for edit in edits {
        if edit.episode.is_some_and(|id| own.contains(&id)) {
            continue;
        }
        if let Some(track) = tracks.of(edit)? {
            found.push((track, edit.clone()));
        }
    }
    Ok(found)
}

/// The edits of the scope `{ task, since, until }`, oldest first.
pub(super) fn of_task(
    c: &Connection,
    workspace: &str,
    task: &str,
    time: Time,
    asked: Asked<'_>,
) -> ApiResult<Vec<Edit>> {
    let all = in_folder(c, workspace, time, asked).map_err(internal)?;
    let mut mine: Vec<Edit> = by_task(c, workspace, &all)
        .map_err(internal)?
        .into_iter()
        .filter(|(track, _)| track == task)
        .map(|(_, edit)| edit)
        .collect();
    Backs::read_at(c, workspace, &mine, time.until)?.with_parts(&mut mine);
    Ok(mine)
}

/// A set before its lines are counted.
struct Open {
    task: String,
    run: Option<String>,
    at: i64,
    /// Its newest edit: of two sets that changed something at the same moment the later one is first.
    last: i64,
    agents: Vec<String>,
    files: Vec<(String, Net)>,
}

/// The sets of a time as the journal has them.
pub(crate) struct Day {
    sets: Vec<Open>,
}

/// The edits of a set as they are gathered.
struct Gathered {
    task: String,
    run: Option<String>,
    at: i64,
    agents: Vec<String>,
    edits: Vec<Edit>,
}

/// Reads the sets of a time. `edits` are those of the folder in it.
pub(crate) fn read(c: &Connection, workspace: &str, time: Time, edits: &[Edit]) -> ApiResult<Day> {
    let mut sets: Vec<Gathered> = Vec::new();
    let mut place: HashMap<String, usize> = HashMap::new();
    for (task, edit) in by_task(c, workspace, edits).map_err(internal)? {
        let index = *place.entry(task.clone()).or_insert_with(|| {
            sets.push(Gathered {
                task,
                run: None,
                at: edit.at,
                agents: Vec::new(),
                edits: Vec::new(),
            });
            sets.len() - 1
        });
        let set = &mut sets[index];
        set.at = set.at.max(edit.at);
        if TOOLS.contains(&edit.actor.as_str()) && !set.agents.contains(&edit.actor) {
            set.agents.push(edit.actor.clone());
        }
        set.edits.push(edit);
    }
    sets.extend(applied(c, workspace, time).map_err(internal)?);
    let all: Vec<Edit> = sets.iter().flat_map(|set| set.edits.clone()).collect();
    let backs = Backs::read_at(c, workspace, &all, time.until)?;
    let mut day = Day { sets: Vec::new() };
    for mut set in sets {
        let last = set.edits.iter().map(|e| e.event).max().unwrap_or(0);
        backs.with_parts(&mut set.edits);
        day.sets.push(Open {
            files: files_of(c, workspace, &set, &backs).map_err(internal)?,
            task: set.task,
            run: set.run,
            at: set.at,
            last,
            agents: set.agents,
        });
    }
    Ok(day)
}

/// The results of Runs that were applied in this time, each as a set of its own.
fn applied(c: &Connection, workspace: &str, time: Time) -> Result<Vec<Gathered>> {
    let runs: Vec<(String, i64)> = c
        .prepare_cached(
            "SELECT id, json_extract(applied, '$.at') FROM coderuns
             WHERE workspace=?1 AND json_extract(applied, '$.at') BETWEEN ?2 AND ?3 ORDER BY id",
        )?
        .query_map(params![workspace, time.since, time.until], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if runs.is_empty() {
        return Ok(Vec::new());
    }
    let tracks = Tracks::new(c, workspace)?;
    let mut sets = Vec::new();
    for (id, at) in runs {
        let Some(row) = data::run_row(c, workspace, &id)? else {
            continue;
        };
        sets.push(Gathered {
            task: tracks.of_run(workspace, &id, at)?,
            at,
            agents: agents_of(c, &id)?,
            edits: data::run_edits(c, workspace, &row)?,
            run: Some(id),
        });
    }
    Ok(sets)
}

/// The agents whose work the result of a Run holds, in the order they changed something.
fn agents_of(c: &Connection, run: &str) -> Result<Vec<String>> {
    let Some(files) = result::files_of(c, run)? else {
        return Ok(Vec::new());
    };
    let first: HashMap<i64, i64> = c
        .prepare_cached(
            "SELECT e.session, min(e.id) FROM events e JOIN sessions s ON s.id=e.session
             WHERE s.run=?1 AND e.kind='edit' GROUP BY e.session",
        )?
        .query_map([run], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let began = |letter: &str| {
        let of = files.letters.iter().filter(|(_, l)| *l == letter);
        of.filter_map(|(session, _)| first.get(session)).min()
    };
    let parts = files.files.iter().flat_map(|file| &file.of.parts);
    let mut held: Vec<(i64, &str, &str)> = parts
        .filter(|part| part.taken != "none")
        .map(|part| {
            let began = began(&part.agent).copied().unwrap_or(i64::MAX);
            (began, part.agent.as_str(), part.tool.as_str())
        })
        .collect();
    held.sort_unstable();
    let mut agents: Vec<String> = Vec::new();
    for (_, _, tool) in held {
        if !agents.iter().any(|known| known == tool) {
            agents.push(tool.to_owned());
        }
    }
    Ok(agents)
}

/// The files of a set in the order it first changed them.
fn files_of(
    c: &Connection,
    workspace: &str,
    set: &Gathered,
    backs: &Backs,
) -> Result<Vec<(String, Net)>> {
    let mut order: Vec<(&str, Vec<Edit>)> = Vec::new();
    let mut place: HashMap<&str, usize> = HashMap::new();
    for edit in &set.edits {
        let index = *place.entry(&edit.path).or_insert_with(|| {
            order.push((&edit.path, Vec::new()));
            order.len() - 1
        });
        order[index].1.push(edit.clone());
    }
    let mut files = Vec::with_capacity(order.len());
    for (path, edits) in order {
        let left = backs.left(&edits);
        let net = match set.run {
            // `{ run }` has the numbers its edits were stored with, one for each file.
            Some(_) => net::of(c, workspace, &edits, &left, None)?,
            None => net::read(c, workspace, &edits, &left)?,
        };
        files.push((path.to_owned(), net));
    }
    Ok(files)
}

impl Day {
    /// The sets with their lines, the last changed first. A file that ended as it began is in none,
    /// and a set without a file is left out. One of which nothing is left because it was taken back
    /// keeps the files it had, without lines as in `changes.list` (docs/extension.md section 13.1).
    pub(crate) fn sets(mut self) -> Vec<ChangeSet> {
        self.sets.sort_by_key(|set| (-set.at, -set.last));
        let mut sets = Vec::new();
        for set in self.sets {
            let (mut files, mut back) = (Vec::new(), Vec::new());
            for (path, net) in set.files {
                let of = if net.back { &mut back } else { &mut files };
                if let Some((added, removed)) = net.count.done() {
                    of.push(ChangedPath {
                        path,
                        status: net.status,
                        added,
                        removed,
                    });
                }
            }
            let reverted = files.is_empty() && !back.is_empty();
            if reverted {
                files = back;
            }
            if !files.is_empty() {
                sets.push(ChangeSet {
                    task: set.task,
                    run: set.run,
                    at: set.at,
                    agents: set.agents,
                    files,
                    reverted,
                });
            }
        }
        sets
    }
}
