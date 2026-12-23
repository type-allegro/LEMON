//! The side panel of a node (docs/extension.md section 12.8, `flow.node`): its edges, files, what
//! agents do there now, its changes, its impact and why it is the way it is.
//!
//! Everything is read for the folder the index draws (section 12.5): the sessions of its tree, its
//! changes, and the episodes, steps and decisions on its files, as the contract 2 journal records
//! them (section 22.2).
use super::{
    codes,
    files::is_test,
    impact::{self, Inputs},
    live::{
        self, Live,
        checks::{Checks, Mark},
    },
    model::{Dest, Graph, id as id_of},
    view::{self, Hints, Level, Request},
    wire::{FlowImpact, FlowNode, FlowNodeOverlay},
};
use crate::{
    api::ApiResult,
    changes::{
        ChangeFile,
        data::{Asked, Scope},
    },
    journal::{
        Journal, Shared,
        contract2::{Decision, Episode},
    },
};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Why {
    /// The episodes (section 22.2 `Episode`) whose edits created or changed the node's files,
    /// newest first.
    pub episodes: Vec<Episode>,
    /// The steps (section 22.2 `Step`) those edits belong to, newest first.
    pub steps: Vec<Value>,
    /// Current decisions and assumptions whose `paths` include a file of the node.
    pub decisions: Vec<Decision>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeResult {
    pub node: FlowNode,
    pub imports: Vec<String>,
    pub importers: Vec<String>,
    pub files: Vec<String>,
    pub overlays: Vec<FlowNodeOverlay>,
    pub changes: Vec<ChangeFile>,
    pub impact: Option<FlowImpact>,
    /// As in `FlowGraph`: the edges of the files past `files::MAX_SOURCE` are not known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_sources: Option<usize>,
    pub why: Why,
}

/// The level a node is drawn at, for its edges.
fn level_of(id: &str, clustered: bool) -> Level {
    match &id[..2.min(id.len())] {
        "f:" => Level::File,
        "m:" => Level::Module,
        "c:" => Level::Cluster,
        "t:" | "o:" if clustered => Level::Module,
        _ => Level::Folder,
    }
}

/// A file's own edges as map IDs: what it imports, and the files that import it (a Go package
/// import takes every file of the package).
fn file_edges(g: &Graph, path: &str) -> (Vec<String>, Vec<String>) {
    let module = g.files.get(path).map(|f| f.module.clone());
    let mut imports = Vec::new();
    let mut importers = Vec::new();
    for e in &g.edges {
        if e.from == path {
            imports.push(match &e.to {
                Dest::File(p) | Dest::Asset(p) => format!("f:{p}"),
                Dest::Module(d) => id_of("m", d),
                Dest::External(x) => format!("x:{x}"),
            });
        }
        let takes = match &e.to {
            Dest::File(p) => p == path,
            Dest::Module(d) => module.as_deref() == Some(d.as_str()),
            _ => false,
        };
        if takes && e.from != path {
            importers.push(format!("f:{}", e.from));
        }
    }
    imports.sort();
    imports.dedup();
    importers.sort();
    importers.dedup();
    (imports, importers)
}

/// The files a node stands for: source files, and the other files a cluster counts (F38).
pub fn files_of(g: &Graph, node: &FlowNode) -> Vec<String> {
    let dir = node.path.as_str();
    let mut out: Vec<String> = match node.level {
        "file" => vec![node.path.clone()],
        "module" => g
            .modules
            .get(dir)
            .map(|m| m.files.clone())
            .unwrap_or_default(),
        "tests" => g
            .files
            .values()
            .filter(|f| f.test && f.folder == dir)
            .map(|f| f.path.clone())
            .collect(),
        "other" => g
            .folders
            .get(dir)
            .map(|f| f.others.clone())
            .unwrap_or_default(),
        "folder" => g
            .files
            .values()
            .filter(|f| f.folder == dir)
            .map(|f| f.path.clone())
            .collect(),
        "cluster" => match &g.clusters {
            Some(c) => g
                .files
                .values()
                .filter(|f| c.node_of(&f.folder) == node.id)
                .map(|f| f.path.clone())
                .chain(
                    g.folders
                        .iter()
                        .filter(|(folder, _)| c.node_of(folder) == node.id)
                        .flat_map(|(_, f)| f.others.iter().cloned()),
                )
                .collect(),
            None => Vec::new(),
        },
        _ => Vec::new(),
    };
    out.sort();
    out
}

/// One overlay per kind and session, newest first.
fn seen(out: &[FlowNodeOverlay], kind: &str, session: i64) -> bool {
    out.iter()
        .any(|o| o.kind == kind && o.session == Some(session))
}

/// What agents do on the node's files now (section 12.7). `mark` is what the map says there about
/// checks, and `named` tells whether a command names the node.
fn overlays(
    live: &Live,
    files: &BTreeSet<&str>,
    mark: Option<Mark>,
    named: impl Fn(&str) -> bool,
) -> Vec<FlowNodeOverlay> {
    let mut out = Vec::new();
    for t in live
        .editing
        .iter()
        .rev()
        .filter(|t| files.contains(t.path.as_str()))
    {
        // A Run agent edits in its worktree: "Run #7: Codex editing csv.ts".
        let (kind, text) = match t.run {
            Some(run) => ("run", codes::overlay_run_editing(run, &t.tool, &t.path)),
            None => ("editing", codes::overlay_editing(&t.tool, &t.path)),
        };
        if seen(&out, kind, t.session) {
            continue;
        }
        out.push(FlowNodeOverlay {
            kind,
            tool: Some(t.tool.clone()),
            session: Some(t.session),
            episode: t.episode,
            text,
            at: Some(t.at),
        });
    }
    for t in live
        .reading
        .iter()
        .rev()
        .filter(|t| files.contains(t.path.as_str()))
    {
        if seen(&out, "reading", t.session) {
            continue;
        }
        out.push(FlowNodeOverlay {
            kind: "reading",
            tool: Some(t.tool.clone()),
            session: Some(t.session),
            episode: t.episode,
            text: codes::overlay_reading(&t.tool, &t.path, t.at),
            at: Some(t.at),
        });
    }
    if let Some(mark) = mark {
        out.push(FlowNodeOverlay {
            kind: "check",
            tool: None,
            session: Some(mark.check.session),
            episode: mark.check.episode,
            text: mark.text,
            at: Some(mark.check.at),
        });
    }
    // A pending approval that names a file of the node.
    for a in &live.approvals {
        let names = a.files.iter().any(|p| files.contains(p.as_str()))
            || (!a.command.is_empty() && named(&a.command));
        if !names || seen(&out, "approval", a.session) {
            continue;
        }
        out.push(FlowNodeOverlay {
            kind: "approval",
            tool: Some(a.tool.clone()),
            session: Some(a.session),
            episode: a.episode,
            text: codes::overlay_approval(&a.tool),
            at: Some(a.requested),
        });
    }
    out
}

/// The changes of the node's files in the folder since `from`: the `ChangeFile`s of `changes.list`
/// (section 13) whose tree is the folder's.
fn changes(
    journal: &Shared,
    workspace: &str,
    tree: &str,
    from: i64,
    files: &BTreeSet<&str>,
) -> ApiResult<Vec<ChangeFile>> {
    journal.with(|j| of_files(j, workspace, tree, from, files))
}

fn of_files(
    journal: &Journal,
    workspace: &str,
    tree: &str,
    from: i64,
    files: &BTreeSet<&str>,
) -> ApiResult<Vec<ChangeFile>> {
    let scope = Scope::Since {
        since: from,
        until: None,
    };
    let asked = Asked::In { tree, paths: files };
    journal.changed_files(workspace, &scope, asked)
}

/// Why the node is the way it is (section 12.8): the episodes and steps whose edits created or
/// changed its files, and the current decisions and assumptions on them.
fn why(
    journal: &Shared,
    workspace: &str,
    tree: &str,
    files: &[String],
    set: &BTreeSet<&str>,
    now: i64,
) -> ApiResult<Why> {
    let history = live::history(journal, workspace, tree, files)?;
    let mut episodes = journal.with(|j| j.episode_records(workspace, now))?;
    episodes.retain(|e| history.episodes.contains(&e.id));
    episodes.sort_by_key(|e| {
        history
            .episodes
            .iter()
            .position(|id| *id == e.id)
            .unwrap_or(usize::MAX)
    });
    let steps = live::steps(journal, workspace, &history.steps)?;
    let mut current = journal.with(|j| j.decisions(workspace))?;
    current.retain(|d| {
        matches!(d.status.as_str(), "assumption" | "confirmed" | "decided")
            && d.paths.iter().any(|p| set.contains(p.as_str()))
    });
    let events: Vec<i64> = current
        .iter()
        .filter(|d| d.episode.is_none())
        .filter_map(|d| d.event)
        .collect();
    let of_event = live::decision_episodes(journal, &events)?;
    let decisions = current
        .iter()
        .map(|d| {
            let episode = d
                .episode
                .or_else(|| d.event.and_then(|e| of_event.get(&e).copied().flatten()));
            d.record(episode)
        })
        .collect();
    Ok(Why {
        episodes,
        steps,
        decisions,
    })
}

/// Builds the side panel of `id`. `None` when the graph has no such node.
#[allow(clippy::too_many_arguments)]
pub fn build(
    g: &Graph,
    inputs: &Inputs,
    journal: &Shared,
    workspace: &str,
    tree: &str,
    from: i64,
    id: &str,
    live: &Live,
    checks: &Checks,
    hints: &Hints,
    imp: &impact::Journal,
    now: i64,
) -> ApiResult<Option<NodeResult>> {
    let clustered = g.clusters.is_some();
    let level = level_of(id, clustered);
    let req = Request {
        level,
        open: BTreeSet::new(),
        external: true,
        type_only: true,
    };
    // Every box opened, so that every node of the level is visible.
    let mut wide = req.clone();
    wide.level = if level == Level::Cluster {
        Level::Cluster
    } else {
        level
    };
    let mut v = view::build(g, &wide, hints);
    if !v.nodes.iter().any(|n| n.id == id) {
        let mut all = req.clone();
        all.level = Level::File;
        v = view::build(g, &all, hints);
    }
    // Any source file, a test file of the lane too, lists its own edges: the files it imports and
    // the files that import it, never the lane or module boxes the map folds them into.
    let file = id.strip_prefix("f:").and_then(|p| g.files.get(p));
    let (node, mut imports, mut importers) = match file {
        Some(f) => {
            let (imports, importers) = file_edges(g, &f.path);
            let node = match v.nodes.iter().find(|n| n.id == id) {
                Some(shown) => shown.clone(),
                None => {
                    let parent = if f.test {
                        id_of("t", &f.folder)
                    } else {
                        id_of("m", &f.module)
                    };
                    view::file_node(g, f, Some(parent))
                }
            };
            (node, imports, importers)
        }
        None => {
            let Some(node) = v.nodes.iter().find(|n| n.id == id).cloned() else {
                return Ok(None);
            };
            let imports: Vec<String> = v
                .edges
                .iter()
                .filter(|e| e.from == id)
                .map(|e| e.to.clone())
                .collect();
            let importers: Vec<String> = v
                .edges
                .iter()
                .filter(|e| e.to == id)
                .map(|e| e.from.clone())
                .collect();
            (node, imports, importers)
        }
    };
    imports.sort();
    importers.sort();
    let files = files_of(g, &node);
    let set: BTreeSet<&str> = files.iter().map(String::as_str).collect();
    let mark = checks.mark(&v.nodes, &v.edges, &node);
    let named = |command: &str| checks.names(&v.nodes, &node, command);
    let overlays = overlays(live, &set, mark, named);
    let changes = changes(journal, workspace, tree, from, &set)?;
    let sources: Vec<String> = files
        .iter()
        .filter(|f| g.files.contains_key(*f) && !is_test(f))
        .cloned()
        .collect();
    let impact = match node.level {
        "file" | "module" | "folder" | "cluster" if !sources.is_empty() => {
            let level = if node.level == "file" {
                impact::Level::File
            } else {
                impact::Level::Module
            };
            Some(impact::impact(
                inputs,
                &impact::Request {
                    paths: sources.clone(),
                    symbols: Vec::new(),
                    level: Some(level),
                    // The panel says what is reached and what is not, and names no depth.
                    depth: impact::MAX_DEPTH,
                    changed: None,
                },
                imp,
            ))
        }
        _ => None,
    };
    let why = why(journal, workspace, tree, &files, &set, now)?;
    Ok(Some(NodeResult {
        node,
        imports,
        importers,
        files,
        overlays,
        changes,
        impact,
        total_sources: g.cut_from(),
        why,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::changes::work::{T0, WS, project, steps};

    /// The changes of the ten files of one folder, and the steps SQLite takes to find them.
    fn of_a_folder(project_files: i64) -> (Vec<ChangeFile>, i64) {
        let (dir, journal) = project(project_files);
        // The counter sits on the connection, which stays the same behind the lock.
        let journal = Shared::with_journal(dir.path(), journal);
        let names: Vec<String> = (10..20).map(|n| format!("src/d1/f{n}.ts")).collect();
        let files: BTreeSet<&str> = names.iter().map(String::as_str).collect();
        journal
            .with(|j| {
                let (found, steps) = steps(j.db(), || of_files(j, WS, "", T0, &files));
                Ok((found?, steps))
            })
            .unwrap()
    }

    #[test]
    fn rv27_the_side_panel_does_not_build_the_files_of_other_nodes() {
        let (few, small) = of_a_folder(30);
        let (same, large) = of_a_folder(600);
        let paths = |files: &[ChangeFile]| -> Vec<String> {
            files.iter().map(|f| f.path.clone()).collect()
        };
        assert_eq!(few.len(), 10);
        assert_eq!(paths(&few), paths(&same));
        // A file of another node is passed over, a small part of what one of these takes.
        let (other, own) = ((large - small) / 570, small / 10);
        println!("a file of another node: {other}, of this one: {own} steps");
        assert!(other * 5 < own, "{other} of {own} steps");
    }
}
