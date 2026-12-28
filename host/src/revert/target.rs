//! What a revert is asked to undo (docs/extension.md section 13.5, "Targets").
use super::back::Backs;
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    changes::{
        Filters,
        data::{self, Edit, RunRow, internal},
        edits_by,
    },
    coded,
    journal::{self, Journal},
};
use serde_json::{Map, Value, json};
use std::{collections::HashSet, fs, path::Path};

/// How many files one target names at most. A whole episode, session or Run has no such limit.
/// The extension holds the same number (`MAX_REVERT_FILES` of `shared/changes.ts`).
pub const MAX_FILES: usize = 5000;

/// The scope of a file target: an episode, a session, a Run, or what Changes shows of several
/// sessions at once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopeRef {
    Episode(i64),
    Session(i64),
    Run(String),
    /// `since`, `paths` or `node` as `changes.list` takes them, with its filter `who`.
    Wide {
        scope: data::Scope,
        who: Option<String>,
    },
}

impl ScopeRef {
    pub fn put(&self, map: &mut Map<String, Value>) {
        match self {
            ScopeRef::Episode(id) => map.insert("episode".to_owned(), json!(id)),
            ScopeRef::Session(id) => map.insert("session".to_owned(), json!(id)),
            ScopeRef::Run(id) => map.insert("run".to_owned(), json!(id)),
            ScopeRef::Wide { scope, who } => {
                if let Some(who) = who {
                    map.insert("who".to_owned(), json!(who));
                }
                map.insert("scope".to_owned(), scope.to_json())
            }
        };
    }

    /// Reads `scope` and `who` of a file target. An episode, a session and a Run have a key of
    /// their own, and one of them is one kind of target, not two.
    fn wide(scope: &Value, who: Option<&Value>) -> ApiResult<ScopeRef> {
        let scope = data::Scope::parse(scope)?;
        if matches!(
            scope,
            data::Scope::Episode(_) | data::Scope::Session(_) | data::Scope::Run(_)
        ) {
            return Err(bad());
        }
        let who = match who {
            None => None,
            Some(who) => Some(who.as_str().ok_or_else(bad)?.to_owned()),
        };
        Ok(ScopeRef::Wide {
            scope,
            who: Filters::parse(who, None)?.who,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Edit {
        event: i64,
    },
    File {
        scope: ScopeRef,
        tree: String,
        path: String,
    },
    Hunks {
        scope: ScopeRef,
        tree: String,
        path: String,
    },
    Files {
        scope: ScopeRef,
        /// `(tree, path)` of each file: a scope may have changed files of several checkouts.
        files: Vec<(String, String)>,
    },
    Episode(i64),
    Session(i64),
    Run(String),
}

/// A path inside a tree: relative, `/` separated, no `..`, no empty part.
pub fn valid_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains('\0')
        && !path.as_bytes().get(1).is_some_and(|b| *b == b':')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// The text of a tree as the journal writes it (`journal::paths::relative`): empty for the main
/// checkout, else a path from it, which starts with `..` for a worktree beside it. Whether it is
/// a checkout of the repository is `is_checkout`.
fn valid_tree(tree: &str) -> bool {
    let rest = tree.trim_start_matches("../");
    tree.is_empty() || rest == ".." || valid_relative(rest)
}

/// Whether `tree` is a checkout of the repository at `root`: the main folder, or a worktree that
/// `git worktree list` names, that is one whose record in `.git/worktrees` names its folder back.
/// Nothing else is read or written by a revert.
pub fn is_checkout(root: &Path, tree: &str) -> bool {
    if tree.is_empty() {
        return true;
    }
    let found = journal::resolve(&root.join(tree));
    if found.tree != tree || found.root != journal::resolve(root).root {
        return false;
    }
    let Some(record) = found.gitdir else {
        return false;
    };
    let Ok(text) = fs::read_to_string(record.join("gitdir")) else {
        return false;
    };
    // `<folder>/.git`, absolute or (`worktree.useRelativePaths`) from the record's folder.
    let named = record.join(text.trim());
    named
        .parent()
        .and_then(|folder| journal::canonicalize(folder).ok())
        .is_some_and(|folder| folder == found.tree_abs)
}

fn bad() -> crate::api::ApiError {
    fail(ErrorKind::Invalid, "The revert target is not valid.")
}

impl Target {
    pub fn parse(value: &Value) -> ApiResult<Target> {
        let map = value.as_object().ok_or_else(bad)?;
        let kind = map.get("kind").and_then(Value::as_str).ok_or_else(bad)?;
        let allowed: &[&str] = match kind {
            "edit" => &["kind", "event"],
            "file" | "hunks" => &[
                "kind", "episode", "session", "run", "scope", "who", "path", "tree",
            ],
            "files" => &[
                "kind", "episode", "session", "run", "scope", "who", "paths", "tree", "files",
            ],
            "episode" => &["kind", "episode"],
            "session" => &["kind", "session"],
            "run" => &["kind", "run"],
            _ => return Err(bad()),
        };
        if map.keys().any(|k| !allowed.contains(&k.as_str())) {
            return Err(bad());
        }
        let int = |key: &str| map.get(key).and_then(Value::as_i64);
        let text = |key: &str| map.get(key).and_then(Value::as_str);
        let scope = || -> ApiResult<ScopeRef> {
            let given = ["episode", "session", "run", "scope"]
                .iter()
                .filter(|k| map.contains_key(**k))
                .count();
            // `who` is a filter of a list of several sessions.
            if given != 1 || (map.contains_key("who") && !map.contains_key("scope")) {
                return Err(bad());
            }
            if let Some(scope) = map.get("scope") {
                return ScopeRef::wide(scope, map.get("who"));
            }
            if let Some(id) = int("episode") {
                return Ok(ScopeRef::Episode(id));
            }
            if let Some(id) = int("session") {
                return Ok(ScopeRef::Session(id));
            }
            text("run")
                .filter(|r| crate::domain::valid_id(r))
                .map(|r| ScopeRef::Run(r.to_owned()))
                .ok_or_else(bad)
        };
        let tree = || -> ApiResult<String> {
            match map.get("tree") {
                None => Ok(String::new()),
                Some(Value::String(t)) if valid_tree(t) => Ok(t.clone()),
                _ => Err(bad()),
            }
        };
        let path_ok = |p: &str| valid_relative(p);
        Ok(match kind {
            "edit" => Target::Edit {
                event: int("event").ok_or_else(bad)?,
            },
            "file" | "hunks" => {
                let path = text("path")
                    .filter(|p| path_ok(p))
                    .ok_or_else(bad)?
                    .to_owned();
                if kind == "file" {
                    Target::File {
                        scope: scope()?,
                        tree: tree()?,
                        path,
                    }
                } else {
                    Target::Hunks {
                        scope: scope()?,
                        tree: tree()?,
                        path,
                    }
                }
            }
            "files" => {
                // `paths` of one `tree`, or `files` that each name their own.
                let files: Vec<(String, String)> = match (map.get("paths"), map.get("files")) {
                    (Some(paths), None) => {
                        let tree = tree()?;
                        paths
                            .as_array()
                            .ok_or_else(bad)?
                            .iter()
                            .map(|p| {
                                p.as_str()
                                    .filter(|p| path_ok(p))
                                    .map(|p| (tree.clone(), p.to_owned()))
                            })
                            .collect::<Option<_>>()
                    }
                    (None, Some(files)) if !map.contains_key("tree") => files
                        .as_array()
                        .ok_or_else(bad)?
                        .iter()
                        .map(|f| {
                            let f = f.as_object().filter(|f| f.len() == 2)?;
                            let tree = f.get("tree")?.as_str().filter(|t| valid_tree(t))?;
                            let path = f.get("path")?.as_str().filter(|p| path_ok(p))?;
                            Some((tree.to_owned(), path.to_owned()))
                        })
                        .collect::<Option<_>>(),
                    _ => None,
                }
                .ok_or_else(bad)?;
                if files.is_empty() || files.len() > MAX_FILES {
                    return Err(bad());
                }
                Target::Files {
                    scope: scope()?,
                    files,
                }
            }
            "episode" => Target::Episode(int("episode").ok_or_else(bad)?),
            "session" => Target::Session(int("session").ok_or_else(bad)?),
            _ => Target::Run(
                text("run")
                    .filter(|r| crate::domain::valid_id(r))
                    .ok_or_else(bad)?
                    .to_owned(),
            ),
        })
    }

    /// The target as the digest and the `revert` event keep it.
    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        match self {
            Target::Edit { event } => {
                map.insert("kind".into(), json!("edit"));
                map.insert("event".into(), json!(event));
            }
            Target::File { scope, tree, path } | Target::Hunks { scope, tree, path } => {
                let kind = if matches!(self, Target::File { .. }) {
                    "file"
                } else {
                    "hunks"
                };
                map.insert("kind".into(), json!(kind));
                scope.put(&mut map);
                map.insert("path".into(), json!(path));
                map.insert("tree".into(), json!(tree));
            }
            Target::Files { scope, files } => {
                map.insert("kind".into(), json!("files"));
                scope.put(&mut map);
                files_into(files, &mut map);
            }
            Target::Episode(id) => {
                map.insert("kind".into(), json!("episode"));
                map.insert("episode".into(), json!(id));
            }
            Target::Session(id) => {
                map.insert("kind".into(), json!("session"));
                map.insert("session".into(), json!(id));
            }
            Target::Run(id) => {
                map.insert("kind".into(), json!("run"));
                map.insert("run".into(), json!(id));
            }
        }
        Value::Object(map)
    }

    /// The scope of a way forward that keeps the same changes: the scope a file target has, the
    /// episode of an edit target, the target itself otherwise.
    pub fn scope(&self) -> Option<ScopeRef> {
        match self {
            Target::File { scope, .. }
            | Target::Hunks { scope, .. }
            | Target::Files { scope, .. } => Some(scope.clone()),
            Target::Episode(id) => Some(ScopeRef::Episode(*id)),
            Target::Session(id) => Some(ScopeRef::Session(*id)),
            Target::Run(id) => Some(ScopeRef::Run(id.clone())),
            Target::Edit { .. } => None,
        }
    }
}

/// The files of a `files` target: `paths` and `tree` for one tree, as every client reads it, else
/// `files` with a tree each.
pub fn files_into(files: &[(String, String)], map: &mut Map<String, Value>) {
    if files.windows(2).all(|two| two[0].0 == two[1].0) {
        let paths: Vec<&str> = files.iter().map(|(_, path)| path.as_str()).collect();
        map.insert("paths".into(), json!(paths));
        map.insert("tree".into(), json!(files.first().map_or("", |f| &f.0)));
    } else {
        let files: Vec<Value> = files
            .iter()
            .map(|(tree, path)| json!({ "path": path, "tree": tree }))
            .collect();
        map.insert("files".into(), json!(files));
    }
}

/// The edits a target covers.
pub struct Covered {
    /// Those that are in their files: what the revert undoes.
    pub edits: Vec<Edit>,
    /// Those of files the revert leaves alone, since nothing of the change is left in them.
    pub out: Vec<Edit>,
    /// Those an earlier revert took back already (section 13.6), in whatever file.
    pub back: Vec<Edit>,
    /// The sessions the target is about.
    pub sessions: Vec<i64>,
    pub run: Option<RunRow>,
}

impl Covered {
    /// The edits the revert is told by: those it undoes, or all of the change when nothing of it
    /// is left.
    pub fn told(&self) -> &[Edit] {
        if !self.edits.is_empty() {
            &self.edits
        } else if !self.out.is_empty() {
            &self.out
        } else {
            &self.back
        }
    }

    /// The files the change was made in and nothing of it is left in, each once.
    pub fn gone(&self) -> Vec<(String, String)> {
        let kept: HashSet<_> = self.edits.iter().map(Edit::key).collect();
        let mut found = Vec::new();
        for key in self.out.iter().chain(&self.back).map(Edit::key) {
            if !kept.contains(&key) && !found.contains(&key) {
                found.push(key);
            }
        }
        found
    }

    /// The edits an undo of a task keeps with it, for a later plan can give the task other ones. Empty
    /// for any other target, whose edits its own words name.
    pub fn kept(&self, target: &Target) -> Vec<i64> {
        match target.scope() {
            Some(ScopeRef::Wide {
                scope: data::Scope::Task { .. },
                ..
            }) => (self.edits.iter().chain(&self.back).map(|e| e.event)).collect(),
            _ => Vec::new(),
        }
    }

    /// Leaves out what earlier reverts took back.
    fn leave_reverted(&mut self, scope: Option<&ScopeRef>, backs: &Backs) {
        let kept: HashSet<i64> = backs.left(&self.edits).iter().map(|e| e.event).collect();
        if kept.len() < self.edits.len() {
            self.back.extend(
                self.edits
                    .iter()
                    .filter(|e| !kept.contains(&e.event))
                    .cloned(),
            );
            self.keep(scope, |e| kept.contains(&e.event));
        }
    }

    /// Leaves out the files in which the revert would change nothing.
    pub fn leave_out(&mut self, scope: Option<&ScopeRef>, files: &HashSet<(String, String)>) {
        if !files.is_empty() {
            self.out.extend(
                self.edits
                    .iter()
                    .filter(|e| files.contains(&e.key()))
                    .cloned(),
            );
            self.keep(scope, |e| !files.contains(&e.key()));
        }
    }

    /// Goes on without files whose content before the change nobody has: the change stays in them.
    pub fn go_without(&mut self, scope: Option<&ScopeRef>, files: &HashSet<(String, String)>) {
        if !files.is_empty() {
            self.keep(scope, |e| !files.contains(&e.key()));
        }
    }

    /// The episodes of the edits, each once, in the order of their first edit.
    pub fn episodes(&self) -> Vec<i64> {
        let mut found = Vec::new();
        for episode in self.told().iter().filter_map(|e| e.episode) {
            if !found.contains(&episode) {
                found.push(episode);
            }
        }
        found
    }

    /// Keeps the edits `keep` names. The sessions of a wide scope are those that made one of
    /// them: another session of the same time or folder has nothing to do with the revert.
    fn keep(&mut self, scope: Option<&ScopeRef>, keep: impl Fn(&Edit) -> bool) {
        self.edits.retain(keep);
        if matches!(scope, Some(ScopeRef::Wide { .. })) {
            self.sessions.clear();
            for edit in &self.edits {
                if !self.sessions.contains(&edit.session) {
                    self.sessions.push(edit.session);
                }
            }
        }
    }
}

impl Journal {
    pub(crate) fn target_edits(&self, workspace: &str, target: &Target) -> ApiResult<Covered> {
        let c = self.db();
        let nothing = || {
            refuse(
                ErrorKind::NotFound,
                coded!(
                    "revert.refused.noFile",
                    json!({}),
                    "There is nothing to undo: that change has no file."
                ),
            )
        };
        let scoped = |scope: &ScopeRef| -> ApiResult<Covered> {
            let (scope, who) = match scope {
                ScopeRef::Episode(id) => (data::Scope::Episode(*id), None),
                ScopeRef::Session(id) => (data::Scope::Session(*id), None),
                ScopeRef::Run(id) => (data::Scope::Run(id.clone()), None),
                ScopeRef::Wide { scope, who } => (scope.clone(), who.as_deref()),
            };
            let mut resolved = self.resolve_scope(workspace, &scope)?;
            if let Some(who) = who {
                resolved.edits = edits_by(c, resolved.edits, who).map_err(internal)?;
            }
            Ok(Covered {
                edits: resolved.edits,
                out: Vec::new(),
                back: Vec::new(),
                sessions: resolved.sessions,
                run: resolved.run,
            })
        };
        let mut covered = match target {
            Target::Edit { event } => {
                let edit = data::edit(c, workspace, *event)
                    .map_err(internal)?
                    .ok_or_else(|| {
                        refuse(
                            ErrorKind::NotFound,
                            coded!("revert.refused.unknownEdit", json!({}), "Unknown edit."),
                        )
                    })?;
                Covered {
                    sessions: vec![edit.session],
                    edits: vec![edit],
                    out: Vec::new(),
                    back: Vec::new(),
                    run: None,
                }
            }
            Target::File { scope, tree, path } | Target::Hunks { scope, tree, path } => {
                let mut covered = scoped(scope)?;
                covered.keep(Some(scope), |e| e.tree == *tree && e.path == *path);
                covered
            }
            Target::Files { scope, files } => {
                let mut covered = scoped(scope)?;
                let files: HashSet<(&str, &str)> = files
                    .iter()
                    .map(|(tree, path)| (tree.as_str(), path.as_str()))
                    .collect();
                covered.keep(Some(scope), |e| {
                    files.contains(&(e.tree.as_str(), e.path.as_str()))
                });
                covered
            }
            Target::Episode(id) => scoped(&ScopeRef::Episode(*id))?,
            Target::Session(id) => scoped(&ScopeRef::Session(*id))?,
            Target::Run(id) => {
                let covered = scoped(&ScopeRef::Run(id.clone()))?;
                if covered.run.as_ref().is_none_or(|r| r.applied.is_none()) {
                    return Err(refuse(
                        ErrorKind::Invalid,
                        coded!(
                            "revert.refused.runNotApplied",
                            json!({}),
                            "That task has not been applied, so there is nothing to undo."
                        ),
                    ));
                }
                covered
            }
        };
        if covered.edits.is_empty() {
            return Err(nothing());
        }
        let backs = Backs::read(c, workspace, &covered.edits)?;
        covered.leave_reverted(target.scope().as_ref(), &backs);
        Ok(covered)
    }
}
