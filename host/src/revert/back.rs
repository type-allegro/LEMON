//! What the reverts of LEMON took back (docs/extension.md section 13.6). Changes and the next revert
//! both start from the edits that are still in a file: one a revert took back is done with, also
//! when somebody makes the same change again. A revert that is reverted gives back what it took.
use super::{
    merge,
    target::{ScopeRef, Target},
};
use crate::{
    api::ApiResult,
    changes::{
        data::{self, Edit, Lookup, Scope, internal, joined, text_of},
        is_by,
    },
};
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The revert that took an edit back, as Changes shows it. It is always the person's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reverted {
    /// Its `revert` event.
    pub event: i64,
    pub at: i64,
}

/// An edit that was taken back, and the edit of the revert that did it.
struct Back {
    by: i64,
    reverted: Reverted,
}

/// The reverts that wrote the files of some edits, and what is left of these.
#[derive(Default)]
pub struct Backs {
    /// By the edits that are taken back now.
    back: HashMap<i64, Back>,
    /// By the edits reverts made: the edits each took back.
    took: HashMap<i64, Vec<i64>>,
    /// The edits reverts made.
    made: HashSet<i64>,
    /// By file: the newest of them.
    newest: HashMap<(String, String), i64>,
    /// The edits of reverts that left lines of what they were asked for in the file, each with the
    /// edits it was asked for.
    parts: Vec<(Edit, Vec<i64>)>,
}

/// One applied revert.
struct Applied {
    target: Target,
    /// The episode that applied the Run of the target.
    run: Option<i64>,
    /// The edits a revert of a task was made of. Which edits a task has goes by the plan of now, so
    /// the revert keeps its own.
    edits: HashSet<i64>,
}

impl Applied {
    fn covers(&self, c: &Connection, lookup: &mut Lookup, edit: &Edit) -> ApiResult<bool> {
        if let Target::Edit { event } = self.target {
            return Ok(edit.event == event);
        }
        // Only files this revert wrote are asked for, so the files the target names, and those of
        // the paths or the node of its scope, are right already.
        Ok(match self.target.scope() {
            Some(ScopeRef::Episode(id)) => edit.episode == Some(id),
            Some(ScopeRef::Session(id)) => edit.session == id,
            Some(ScopeRef::Run(_)) => self.run.is_some() && edit.episode == self.run,
            Some(ScopeRef::Wide { scope, who }) => {
                let inside = match scope {
                    Scope::Since { since, until } => {
                        edit.at >= since && until.is_none_or(|until| edit.at <= until)
                    }
                    Scope::Task { .. } => self.edits.contains(&edit.event),
                    _ => true,
                };
                inside
                    && match who {
                        None => true,
                        Some(who) => {
                            let session = lookup.session(c, edit.session).map_err(internal)?;
                            is_by(&who, &edit.actor, session.as_ref().map_or("", |s| &s.tool))
                        }
                    }
            }
            None => false,
        })
    }
}

impl Backs {
    /// What became of `edits` and of the other edits of their files.
    pub fn read(c: &Connection, workspace: &str, edits: &[Edit]) -> ApiResult<Backs> {
        Self::read_at(c, workspace, edits, i64::MAX)
    }

    /// What had become of them at `then`: the reverts that came later are not counted.
    pub fn read_at(c: &Connection, workspace: &str, edits: &[Edit], then: i64) -> ApiResult<Backs> {
        let mut out = Backs::default();
        let names: HashMap<String, (String, String)> = edits
            .iter()
            .map(|e| (joined(&e.tree, &e.path), e.key()))
            .collect();
        let mut reverts: HashMap<i64, Applied> = HashMap::new();
        let mut written: HashSet<(String, String)> = HashSet::new();
        let mut stmt = c
            .prepare_cached(
                "SELECT r.episode, r.target, r.files,
                   (SELECT json_extract(e.detail, '$.edits') FROM events e
                    WHERE e.episode=r.episode AND e.kind='revert')
                 FROM reverts r WHERE r.workspace=?1 AND r.episode IS NOT NULL AND r.at<=?2",
            )
            .map_err(internal)?;
        let rows: Vec<(i64, String, String, Option<String>)> = stmt
            .query_map(params![workspace, then], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map_err(internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)?;
        for (episode, target, files, edits) in rows {
            let files: Vec<String> = serde_json::from_str(&files).unwrap_or_default();
            let mut mine = files.iter().filter_map(|f| names.get(f)).peekable();
            if mine.peek().is_none() {
                continue;
            }
            written.extend(mine.cloned());
            let target = serde_json::from_str::<Value>(&target)
                .ok()
                .and_then(|t| Target::parse(&t).ok());
            let Some(target) = target else { continue };
            let run = match target.scope() {
                Some(ScopeRef::Run(id)) => data::run_row(c, workspace, &id)
                    .map_err(internal)?
                    .and_then(|run| run.applied?.get("episode")?.as_i64()),
                _ => None,
            };
            let edits = edits
                .and_then(|text| serde_json::from_str(&text).ok())
                .unwrap_or_default();
            reverts.insert(episode, Applied { target, run, edits });
        }
        if reverts.is_empty() {
            return Ok(out);
        }
        let mut files: HashMap<(String, String), Vec<Edit>> = HashMap::new();
        for edit in data::edits_of(c, workspace, &written).map_err(internal)? {
            files.entry(edit.key()).or_default().push(edit);
        }
        let mut lookup = Lookup::default();
        for (key, edits) in files {
            for (n, edit) in edits.iter().enumerate() {
                let Some(revert) = edit.episode.and_then(|e| reverts.get(&e)) else {
                    continue;
                };
                out.made.insert(edit.event);
                out.newest.insert(key.clone(), edit.event);
                out.replay(c, workspace, &mut lookup, revert, edit, &edits[..n])?;
            }
        }
        Ok(out)
    }

    /// What one revert did to the edits `before` its own edit of the file, `made`.
    fn replay(
        &mut self,
        c: &Connection,
        workspace: &str,
        lookup: &mut Lookup,
        revert: &Applied,
        made: &Edit,
        before: &[Edit],
    ) -> ApiResult<()> {
        let mut covered: Vec<&Edit> = Vec::new();
        for edit in before {
            if revert.covers(c, lookup, edit)? {
                covered.push(edit);
            }
        }
        let took: Vec<&Edit> = covered
            .iter()
            .filter(|e| !self.back.contains_key(&e.event))
            .copied()
            .collect();
        // The lines of a change that others changed since were left: it is still there.
        if matches!(revert.target, Target::Hunks { .. }) && leaves(c, workspace, &took, made)? {
            let of = took.iter().map(|e| e.event).collect();
            self.parts.push((made.clone(), of));
            return Ok(());
        }
        for edit in &took {
            // A revert that is taken back: what it took is there again, but for what this one
            // covers itself.
            for event in self.took.get(&edit.event).into_iter().flatten() {
                if self.back.get(event).is_some_and(|b| b.by == edit.event)
                    && !covered.iter().any(|e| e.event == *event)
                {
                    self.back.remove(event);
                }
            }
        }
        for edit in &took {
            let reverted = Reverted {
                event: made.via.unwrap_or(made.event),
                at: made.at,
            };
            let by = made.event;
            self.back.insert(edit.event, Back { by, reverted });
        }
        self.took
            .insert(made.event, took.iter().map(|e| e.event).collect());
        Ok(())
    }

    /// The revert that took an edit back, `None` while the edit is in its file.
    pub fn of(&self, edit: i64) -> Option<&Reverted> {
        self.back.get(&edit).map(|b| &b.reverted)
    }

    /// Adds to the edits of a task what reverts wrote that took back only some lines of them. The
    /// change that is left is both together, and an undo of the rest takes both back.
    pub fn with_parts(&self, edits: &mut Vec<Edit>) {
        if self.parts.is_empty() {
            return;
        }
        let mut own: HashSet<i64> = edits.iter().map(|e| e.event).collect();
        for (made, of) in &self.parts {
            if !of.is_empty() && of.iter().all(|e| own.contains(e)) {
                own.insert(made.event);
                edits.push(made.clone());
            }
        }
        edits.sort_by_key(|e| e.event);
    }

    /// Whether a revert made an edit.
    pub fn made(&self, edit: i64) -> bool {
        self.made.contains(&edit)
    }

    /// The newest edit a revert made in a file.
    pub fn newest(&self, key: &(String, String)) -> Option<i64> {
        self.newest.get(key).copied()
    }

    /// Those of a scope's `edits` that a revert of the scope undoes: not one that was taken back,
    /// and not a revert in the scope that took back changes of the scope alone, which is undone
    /// with them. A revert that also took others back stays with what it took: undoing the scope
    /// has to give the others back.
    pub fn left(&self, edits: &[Edit]) -> Vec<Edit> {
        if self.newest.is_empty() {
            return edits.to_vec();
        }
        let own: HashSet<i64> = edits.iter().map(|e| e.event).collect();
        let closed = |revert: i64| {
            self.took
                .get(&revert)
                .is_some_and(|took| !took.is_empty() && took.iter().all(|e| own.contains(e)))
        };
        edits
            .iter()
            .filter(|e| match self.back.get(&e.event) {
                Some(back) => own.contains(&back.by) && !closed(back.by),
                None => !closed(e.event),
            })
            .cloned()
            .collect()
    }
}

/// Whether a revert of only the lines nobody else changed left something of `edits` in the file.
fn leaves(c: &Connection, workspace: &str, edits: &[&Edit], made: &Edit) -> ApiResult<bool> {
    let mut changes = Vec::new();
    for edit in edits {
        let Some(change) = data::change_of(c, workspace, edit).map_err(internal)? else {
            return Ok(true);
        };
        changes.push(change);
    }
    let text = |version: &data::Ver| text_of(c, version).map_err(internal);
    let mut texts = Vec::new();
    for stretch in data::stretches(changes) {
        let before = match &stretch.before {
            Some(version) => text(version)?,
            None => Some(String::new()),
        };
        let (Some(before), Some(after)) = (before, text(&stretch.after)?) else {
            return Ok(true);
        };
        texts.push((before, after));
    }
    let now = match data::change_of(c, workspace, made).map_err(internal)? {
        Some((_, after)) => text(&after)?,
        None => None,
    };
    Ok(now.is_none_or(|now| {
        let undone = merge::undo(&texts, &now);
        undone.clash.is_some() || undone.applied > 0
    }))
}
