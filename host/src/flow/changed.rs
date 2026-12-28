//! The definitions a change touched (docs/extension.md section 12.9, Start): what the Symbol level
//! of Impact starts at when nobody names a symbol. A definition is changed when it holds a line
//! whose newest change is of the scope, as blame says, or when the scope only took lines out of it.
use super::{
    impact::{beside, default_at, enclosing, kind_of},
    resolve::Source,
    scan::{self, Def, Lang},
    wire::ImpactSymbol,
};
use crate::{
    api::ApiResult,
    changes::data::{self, Asked, Edit, Found, Scope, Ver, internal},
    journal::{Journal, Shared},
};
use rusqlite::Connection;
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    ops::RangeInclusive,
    path::Path,
    time::{Duration, Instant},
};

/// How long one diff may take before it gets coarser.
const WITHIN: Duration = Duration::from_millis(150);

/// The files a request asks about, as the map read them.
pub struct Files<'a> {
    pub workspace: &'a str,
    /// The folder as the journal names trees.
    pub tree: &'a str,
    pub root: &'a Path,
    pub sources: &'a BTreeMap<String, Source>,
    pub paths: &'a [String],
}

/// What a request's change touched.
#[derive(Debug, Clone, Default)]
pub struct Changed {
    /// In the order of the files asked for, then of the lines.
    pub symbols: Vec<ImpactSymbol>,
    /// None of the files holds a definition LEMON reads.
    pub no_definitions: bool,
}

/// What the changes of a scope did to one file of today.
#[derive(Debug, Clone, Default)]
pub struct Touch {
    /// The names of the definitions they changed.
    pub names: BTreeSet<String>,
    /// The lines (from 1) they wrote, where those stand now.
    lines: Vec<RangeInclusive<usize>>,
}

impl Touch {
    pub fn wrote(&self, line: u32) -> bool {
        let line = usize::try_from(line).unwrap_or(usize::MAX);
        self.lines.iter().any(|lines| lines.contains(&line))
    }
}

/// The definitions of `files` that the changes of `scope` touched; without a scope there are none.
pub fn changed(journal: &Shared, files: &Files, scope: Option<&Scope>) -> ApiResult<Changed> {
    let mut out = Changed {
        symbols: Vec::new(),
        no_definitions: files
            .paths
            .iter()
            .filter_map(|p| files.sources.get(p))
            .all(|s| s.scan.defs.is_empty()),
    };
    let Some(scope) = scope else {
        return Ok(out);
    };
    each(journal, files, scope, |file, touch| {
        out.symbols.extend(file.symbols(&touch.names));
    })?;
    Ok(out)
}

/// What the changes of `scope` did to each of `files` they reached, by its path.
pub fn touched(
    journal: &Shared,
    files: &Files,
    scope: &Scope,
) -> ApiResult<BTreeMap<String, Touch>> {
    let mut out = BTreeMap::new();
    each(journal, files, scope, |file, touch| {
        out.insert(file.path.to_owned(), touch);
    })?;
    Ok(out)
}

/// Goes through the files of `files` that the changes of `scope` reached, in their order.
fn each(
    journal: &Shared,
    files: &Files,
    scope: &Scope,
    mut found: impl FnMut(&Today, Touch),
) -> ApiResult<()> {
    journal.with(|j| {
        let paths: BTreeSet<&str> = files.paths.iter().map(String::as_str).collect();
        let asked = Asked::In {
            tree: files.tree,
            paths: &paths,
        };
        let resolved = j.resolve_asked(files.workspace, scope, asked)?;
        let mut edits: BTreeMap<&str, Vec<&Edit>> = BTreeMap::new();
        for e in &resolved.edits {
            edits.entry(&e.path).or_default().push(e);
        }
        // What nobody reported belongs to the scope as the Changes tab lists it: for a file none
        // of the scope's edits wrote, and never to a Run.
        let mut outside: BTreeMap<String, Vec<Ver>> = BTreeMap::new();
        if let (Some(window), None) = (resolved.window, &resolved.run) {
            let versions = j.outside_versions(files.workspace, window, asked);
            for v in versions.map_err(internal)? {
                if !edits.contains_key(v.path.as_str()) {
                    outside.entry(v.path.clone()).or_default().push(v);
                }
            }
        }
        let mut seen: BTreeSet<&str> = BTreeSet::new();
        for path in files.paths.iter().filter(|p| seen.insert(p)) {
            let Some(file) = Today::read(files, path) else {
                continue;
            };
            let touch = match (edits.get(path.as_str()), outside.get(path)) {
                (Some(edits), _) => file.edited(j, files, edits)?,
                (None, Some(versions)) => file.written(j.db(), files.workspace, versions)?,
                (None, None) => continue,
            };
            found(&file, touch);
        }
        Ok(())
    })
}

/// A file as it is now, with its definitions.
struct Today<'a> {
    path: &'a str,
    lang: Lang,
    text: String,
    defs: Vec<Def>,
}

impl<'a> Today<'a> {
    /// `None` for a path that is no source of the map, and for a file that cannot be read as text.
    fn read(files: &Files<'a>, path: &'a str) -> Option<Today<'a>> {
        let source = files.sources.get(path)?;
        let text = std::fs::read_to_string(files.root.join(path)).ok()?;
        // The map may be a moment older than the file.
        let defs = if crate::domain::digest(text.as_bytes()) == source.hash {
            source.scan.defs.clone()
        } else {
            scan::scan(source.lang, path, text.as_bytes()).defs
        };
        Some(Today {
            path,
            lang: source.lang,
            text,
            defs,
        })
    }

    /// What the edits of a scope changed.
    fn edited(&self, j: &Journal, files: &Files, edits: &[&Edit]) -> ApiResult<Touch> {
        let events: HashSet<i64> = edits.iter().map(|e| e.event).collect();
        let blame = j.blame_view(files.workspace, files.tree, self.path, &self.text)?;
        let mut touch = Touch::default();
        for range in &blame.ranges {
            if range.event.is_some_and(|event| events.contains(&event)) {
                touch
                    .names
                    .extend(held(&self.defs, range.start..=range.end));
                touch.lines.push(range.start..=range.end);
            }
        }
        let mut changes = Vec::new();
        for edit in edits {
            changes.extend(data::change_of(j.db(), files.workspace, edit).map_err(internal)?);
        }
        for (before, after) in self.texts(j.db(), changes)? {
            touch.names.extend(self.lines_taken(&before, &after));
        }
        Ok(touch)
    }

    /// The same of versions that no edit wrote: of them blame knows only that it was nobody LEMON
    /// saw, so their lines are followed to the file of today.
    fn written(&self, c: &Connection, workspace: &str, versions: &[Ver]) -> ApiResult<Touch> {
        let mut changes = Vec::new();
        for v in versions {
            match data::found(c, workspace, v, None).map_err(internal)? {
                Found::File(before) => changes.push((Some(before), v.clone())),
                Found::Nothing => changes.push((None, v.clone())),
                // What the file was nobody can say.
                Found::Unknown => {}
            }
        }
        let mut touch = Touch::default();
        for (before, after) in self.texts(c, changes)? {
            let given: HashSet<usize> = Moved::between(&before, &after).given.into_iter().collect();
            let kept = kept(&after, &self.text);
            let lines = kept.filter(|(old, _)| given.contains(old));
            for (_, line) in lines {
                touch.names.extend(held(&self.defs, line..=line));
                touch.lines.push(line..=line);
            }
            touch.names.extend(self.lines_taken(&before, &after));
        }
        Ok(touch)
    }

    /// The texts before and after each unbroken stretch of the changes, where LEMON stores both.
    fn texts(
        &self,
        c: &Connection,
        changes: Vec<(Option<Ver>, Ver)>,
    ) -> ApiResult<Vec<(String, String)>> {
        let mut out = Vec::new();
        for stretch in data::stretches(changes) {
            let before = match &stretch.before {
                Some(v) => data::text_of(c, v).map_err(internal)?,
                None => Some(String::new()),
            };
            let after = data::text_of(c, &stretch.after).map_err(internal)?;
            out.extend(before.zip(after));
        }
        Ok(out)
    }

    /// The definitions a change only took lines out of: it gave them none.
    fn lines_taken(&self, before: &str, after: &str) -> BTreeSet<String> {
        let moved = Moved::between(before, after);
        if moved.taken.is_empty() {
            return BTreeSet::new();
        }
        let of = |text: &str, lines: &[usize]| -> BTreeSet<String> {
            let defs = scan::scan(self.lang, self.path, text.as_bytes()).defs;
            let names = lines.iter().flat_map(|line| held(&defs, *line..=*line));
            names.collect()
        };
        let given = of(after, &moved.given);
        let mut names = of(before, &moved.taken);
        names.retain(|name| !given.contains(name));
        names
    }

    /// The definitions of today with these names, in the order of the lines.
    fn symbols(&self, names: &BTreeSet<String>) -> Vec<ImpactSymbol> {
        let mut defs: Vec<&Def> = self.defs.iter().filter(|d| d.kind != "export").collect();
        defs.sort_by_key(|d| (d.line, std::cmp::Reverse(d.end)));
        let mut seen: BTreeSet<&str> = BTreeSet::new();
        defs.into_iter()
            .filter(|d| names.contains(&d.name) && seen.insert(&d.name))
            .map(|d| ImpactSymbol {
                path: self.path.to_owned(),
                symbol: d.name.clone(),
                kind: kind_of(&self.defs, &d.name),
            })
            .collect()
    }
}

/// The names of the definitions that hold these lines (from 1): the outermost, which is the one
/// other files can import, and what its statement defines beside it. A default export without a name
/// is `default`.
fn held(defs: &[Def], lines: RangeInclusive<usize>) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for line in lines {
        let Ok(line) = u32::try_from(line) else {
            break;
        };
        if let Some(outer) = enclosing(defs, line) {
            names.extend(beside(defs, outer).map(|d| d.name.clone()));
        } else if let Some(d) = default_at(defs, line) {
            names.insert(d.name.clone());
        }
    }
    names
}

/// The lines (from 1) a change took from the text before it and gave to the text after it.
struct Moved {
    taken: Vec<usize>,
    given: Vec<usize>,
}

impl Moved {
    fn between(before: &str, after: &str) -> Moved {
        let mut out = Moved {
            taken: Vec::new(),
            given: Vec::new(),
        };
        for op in diff(before, after) {
            if !matches!(op, DiffOp::Equal { .. }) {
                out.taken.extend(op.old_range().map(|i| i + 1));
                out.given.extend(op.new_range().map(|i| i + 1));
            }
        }
        out
    }
}

/// The lines (from 1) that two texts share, in the first and in the second.
fn kept(from: &str, to: &str) -> impl Iterator<Item = (usize, usize)> {
    diff(from, to)
        .into_iter()
        .filter(|op| matches!(op, DiffOp::Equal { .. }))
        .flat_map(|op| op.old_range().zip(op.new_range()))
        .map(|(old, new)| (old + 1, new + 1))
}

/// By lines without their ends, as the diffs of the Changes tab.
fn diff(before: &str, after: &str) -> Vec<DiffOp> {
    let (old, new): (Vec<&str>, Vec<&str>) = (before.lines().collect(), after.lines().collect());
    capture_diff_slices_deadline(Algorithm::Myers, &old, &new, Some(Instant::now() + WITHIN))
}
