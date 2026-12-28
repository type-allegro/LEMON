//! What the Changes tab shows of a Run (docs/extension.md section 13.1): the files of its result,
//! whose version each one is and what each agent did in it, and their texts from git.
use super::{
    git,
    model::{self, Author, Change, Run, Versions},
    share::Share,
};
use crate::changes::{ChangeFile, data::Kinds};
use anyhow::Result;
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

/// A file of a Run.
#[derive(Debug, Clone)]
pub struct RunFile {
    pub path: String,
    pub status: &'static str,
    pub added: i64,
    pub removed: i64,
    pub of: Of,
}

/// Whose version of a file the Run's result holds, and what each agent did in it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Of {
    /// Whether the Run has a merged result; without one every part is `pending`.
    pub merged: bool,
    /// The letter of the agent whose version the result holds, null when others have a part in it.
    pub by: Option<String>,
    /// What the file is in the result, or in the one agent's version before the merge.
    #[serde(flatten)]
    pub kinds: Kinds,
    pub parts: Vec<Part>,
}

/// One agent's version of a file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub agent: String,
    pub tool: String,
    pub status: &'static str,
    pub added: i64,
    pub removed: i64,
    #[serde(flatten)]
    pub kinds: Kinds,
    /// How much of it the result holds: `whole` (the result is this version), `merged` (all of its
    /// change, beside those of others), `part` (some of it, after a conflict or a fix), `none`, or
    /// `pending` before the merge.
    pub taken: &'static str,
    /// The agent's text of the file, null for a binary file and one above 2 MiB; `changes.file`
    /// alone gives it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_text: Option<Option<String>>,
}

/// The files of a Run and where git has them.
#[derive(Debug, Clone)]
pub struct RunFiles {
    /// The files of the merge commit against the base, else those of the agents' results.
    pub files: Vec<RunFile>,
    /// The letter of the agent each session of the Run belongs to.
    pub letters: HashMap<i64, String>,
    /// Whether the merge worktree is there: the Run has a result and has not ended.
    pub open: bool,
    base: String,
    /// The merge commit, and each agent's commit by its letter.
    merged: Option<String>,
    commits: Vec<(String, String)>,
}

impl RunFiles {
    pub fn merged(&self) -> bool {
        self.merged.is_some()
    }
}

impl RunFile {
    /// A file agents still at work changed, by the edits recorded so far, one row per checkout.
    pub fn working(path: &str, rows: &[ChangeFile], letters: &HashMap<i64, String>) -> RunFile {
        let parts: Vec<Part> = rows
            .iter()
            .filter_map(|row| {
                let edit = row.edits.last()?;
                Some(Part {
                    agent: letters.get(&edit.session)?.clone(),
                    tool: edit.tool.clone(),
                    status: row.status,
                    added: row.added,
                    removed: row.removed,
                    kinds: Kinds::default(),
                    taken: "pending",
                    head_text: None,
                })
            })
            .collect();
        RunFile {
            path: path.to_owned(),
            status: rows.first().map_or("modified", |row| row.status),
            added: rows.iter().map(|row| row.added).sum(),
            removed: rows.iter().map(|row| row.removed).sum(),
            of: Of {
                merged: false,
                by: None,
                kinds: Kinds::default(),
                parts,
            },
        }
    }
}

fn status_of(status: &str) -> &'static str {
    match status {
        "added" => "added",
        "deleted" => "deleted",
        _ => "modified",
    }
}

/// The files of the Run `id`; `None` when the journal has none it can read.
pub fn files_of(c: &Connection, id: &str) -> Result<Option<RunFiles>> {
    let Some(run) = model::load(c, id)? else {
        return Ok(None);
    };
    let merged = run.merge.commit.is_some();
    let versions = run.versions();
    let mut files: Vec<RunFile> = Vec::new();
    if merged {
        files.extend(
            run.merge
                .changes
                .iter()
                .map(|c| file_of(&run, &versions, c)),
        );
    } else {
        let mut there = HashSet::new();
        for result in run.agents.iter().filter_map(|a| a.result.as_ref()) {
            for change in &result.changes {
                if there.insert(change.path.as_str()) {
                    files.push(file_of(&run, &versions, change));
                }
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let mut letters = HashMap::new();
    for agent in &run.agents {
        for attempt in agent.history.iter().chain(std::iter::once(&agent.attempt)) {
            letters.extend(attempt.session.map(|s| (s, agent.letter.clone())));
        }
        letters.extend(agent.session.map(|s| (s, agent.letter.clone())));
    }
    Ok(Some(RunFiles {
        files,
        letters,
        open: merged && !model::is_final(&run.state),
        base: run.base.commit.clone(),
        merged: run.merge.commit.clone(),
        commits: run
            .agents
            .iter()
            .filter_map(|a| Some((a.letter.clone(), a.result.as_ref()?.commit.clone())))
            .collect(),
    }))
}

fn file_of(run: &Run, versions: &Versions<'_>, shown: &Change) -> RunFile {
    RunFile {
        path: shown.path.clone(),
        status: status_of(&shown.status),
        added: shown.added,
        removed: shown.removed,
        of: of(run, versions, shown),
    }
}

/// Whose version of a changed file the result holds, and each agent's part in it.
fn of(run: &Run, versions: &Versions<'_>, shown: &Change) -> Of {
    let path = shown.path.as_str();
    let merged = run.merge.commit.is_some();
    let by = match versions.author(path) {
        Author::Agent(agent) if merged => Some(agent.letter.clone()),
        _ => None,
    };
    let parts: Vec<Part> = versions
        .agents
        .iter()
        .filter_map(|(agent, changes)| Some((*agent, *changes.get(path)?)))
        .map(|(agent, own)| Part {
            agent: agent.letter.clone(),
            tool: agent.tool.clone(),
            status: status_of(&own.status),
            added: own.added,
            removed: own.removed,
            kinds: own.kinds.clone(),
            taken: if merged {
                versions.share(agent, path).word()
            } else {
                "pending"
            },
            head_text: None,
        })
        .collect();
    // Two agents may have left a file of two kinds: before the merge each part says its own.
    let kinds = if merged || parts.len() == 1 {
        shown.kinds.clone()
    } else {
        Kinds::default()
    };
    Of {
        merged,
        by,
        kinds,
        parts,
    }
}

/// The versions the result of the Run `id` holds nothing of, each by its agent's ID and its path.
pub fn left_out(c: &Connection, id: &str) -> Result<HashSet<(String, String)>> {
    let Some(run) = model::load(c, id)?.filter(|run| run.merge.commit.is_some()) else {
        return Ok(HashSet::new());
    };
    let versions = run.versions();
    let all = versions.agents.iter().flat_map(|(agent, changes)| {
        let out = changes
            .keys()
            .filter(|path| versions.share(agent, path) == Share::None);
        out.map(|path| (agent.id.clone(), (*path).to_owned()))
    });
    Ok(all.collect())
}

/// The texts of one file of a Run.
pub struct Texts {
    /// The file at the base and in the result (the empty text on a side without it), null for a
    /// binary file and one above `most` bytes. `None` without a merged result.
    pub result: Option<(Option<String>, Option<String>)>,
    /// The file at the base, and in each agent's result by its letter.
    pub base: Option<String>,
    pub parts: HashMap<String, Option<String>>,
}

/// Reads `path` from the base, the result and every agent's commit: one git process. `None` when
/// git cannot give it, as for a Run whose commits git has cleaned up.
pub fn texts_of(repo: &Path, files: &RunFiles, path: &str, most: usize) -> Option<Texts> {
    let mut commits = vec![files.base.as_str()];
    commits.extend(files.merged.as_deref());
    commits.extend(files.commits.iter().map(|(_, commit)| commit.as_str()));
    let found = git::contents_at(repo, &commits, path)?;
    let mut texts = found.into_iter().map(|bytes| match bytes {
        None => Some(String::new()),
        Some(bytes) if bytes.len() > most || bytes.contains(&0) => None,
        Some(bytes) => String::from_utf8(bytes).ok(),
    });
    let base = texts.next()?;
    let result = match files.merged {
        Some(_) => Some((base.clone(), texts.next()?)),
        None => None,
    };
    let letters = files.commits.iter().map(|(letter, _)| letter.clone());
    Some(Texts {
        result,
        base,
        parts: letters.zip(texts).collect(),
    })
}
