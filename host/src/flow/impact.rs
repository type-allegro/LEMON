//! Impact (docs/extension.md section 12.9): what a change can reach, walking the edges backwards
//! from the changed files and symbols up to the entry points, with the commands people type, the
//! tests that cover it, the decisions on the way and the commands that run those tests.
use super::{
    changed::Changed,
    codes::{self, Coded},
    files::{dir_of, join, name_of},
    live::{Decision, checks::Checks},
    model::{Dest, Graph, id},
    resolve::{Resolver, Source, outside::Group},
    scan::{Def, Kind, Lang, Name},
    wire::{
        ChainNode, FileDistance, FlowImpact, ImpactCommand, ImpactDecision, ImpactStart,
        ImpactSymbol, ImpactTest, ModuleDistance,
    },
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// The walk stops after this many steps unless the request says otherwise.
pub const DEFAULT_DEPTH: usize = 5;
pub const MAX_DEPTH: usize = 50;
/// At most this many inferences are written.
const MAX_INFERENCES: usize = 3;
/// At most this many changed symbols are listed; the walk starts at all of them.
const MAX_CHANGED: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Symbol,
    File,
    Module,
}

impl Level {
    pub fn parse(text: &str) -> Option<Level> {
        Some(match text {
            "symbol" => Level::Symbol,
            "file" => Level::File,
            "module" => Level::Module,
            _ => return None,
        })
    }

    fn as_str(self) -> &'static str {
        match self {
            Level::Symbol => "symbol",
            Level::File => "file",
            Level::Module => "module",
        }
    }
}

/// What the request asks.
#[derive(Debug, Clone)]
pub struct Request {
    pub paths: Vec<String>,
    pub symbols: Vec<String>,
    pub level: Option<Level>,
    pub depth: usize,
    /// What the change touched: the Symbol level starts there when `symbols` names none. `None`
    /// where nobody asked (`flow.node`).
    pub changed: Option<Changed>,
}

/// What the journal says about the files: the results of the tests, current decisions and the
/// episodes that changed the start.
#[derive(Default)]
pub struct Journal<'a> {
    pub checks: Option<&'a Checks<'a>>,
    pub decisions: Vec<Decision>,
    pub episodes: Vec<i64>,
    /// Who made those episodes' edits of the start (`wire::ChangedBy`), in the same order.
    pub changed_by: Vec<super::wire::ChangedBy>,
}

/// The inputs of a walk.
pub struct Inputs<'a> {
    pub graph: &'a Graph,
    pub sources: &'a BTreeMap<String, Source>,
    pub resolver: Option<&'a Resolver>,
}

/// Whole file: the walk follows every importer.
const WHOLE: &str = "*";

#[derive(Debug, Default)]
struct Walk {
    chain: Vec<ChainNode>,
    /// File → its smallest distance.
    reached: BTreeMap<String, usize>,
    /// `(file, symbol)` pairs the walk passed through.
    seen: BTreeSet<(String, String)>,
    /// File → lines whose occurrences of a walked name led on.
    lines: BTreeMap<String, BTreeSet<u32>>,
    /// Test file → (occurrences of a changed symbol, the file it was reached from).
    covers: BTreeMap<String, (usize, String)>,
    /// Test file → the changed symbols it names.
    names: BTreeMap<String, BTreeSet<(String, String)>>,
    /// What the walked symbols are, by `(file, symbol)`.
    kinds: BTreeMap<(String, String), &'static str>,
}

impl Walk {
    fn add(
        &mut self,
        path: &str,
        symbol: Option<&str>,
        kind: Option<&'static str>,
        how: Coded,
        entry: bool,
        distance: usize,
    ) -> bool {
        let key = (path.to_owned(), symbol.unwrap_or("").to_owned());
        if !self.seen.insert(key.clone()) {
            return false;
        }
        if let Some(kind) = kind {
            self.kinds.insert(key, kind);
        }
        let best = self.reached.entry(path.to_owned()).or_insert(distance);
        *best = (*best).min(distance);
        self.chain.push(ChainNode {
            path: path.to_owned(),
            symbol: symbol.filter(|s| *s != WHOLE).map(str::to_owned),
            kind,
            how,
            entry,
        });
        true
    }
}

/// The definition that encloses a line: the outermost one, so that the next symbol is a name
/// other files can import.
pub(super) fn enclosing(defs: &[Def], line: u32) -> Option<&Def> {
    defs.iter()
        .filter(|d| d.kind != "export" && d.name != "default" && d.line <= line && line <= d.end)
        .max_by_key(|d| (d.end - d.line, std::cmp::Reverse(d.line)))
}

/// What one statement defines together with `def`, itself too: `const { a, b } = make()`.
pub(super) fn beside<'a>(defs: &'a [Def], def: &'a Def) -> impl Iterator<Item = &'a Def> {
    defs.iter().filter(|d| {
        (d.line, d.end) == (def.line, def.end) && d.kind != "export" && d.name != "default"
    })
}

/// The default export that holds a line and has no name of its own.
pub(super) fn default_at(defs: &[Def], line: u32) -> Option<&Def> {
    let holds = |d: &Def| d.line <= line && line <= d.end;
    defs.iter()
        .find(|d| d.name == "default" && d.local.is_none() && holds(d))
}

/// The names other files import a definition by: its own, export-list aliases and `default`.
fn exported_names(defs: &[Def], def: &Def) -> Vec<String> {
    let mut out = vec![def.name.clone()];
    for d in defs {
        let alias = d.kind == "export" && d.local.as_deref() == Some(def.name.as_str());
        let default = d.name == "default"
            && (d.local.as_deref() == Some(def.name.as_str())
                || (d.line == def.line && d.local.is_none()));
        if alias || default {
            out.push(d.name.clone());
        }
    }
    out.sort();
    out.dedup();
    out
}

/// What a file's definition of `name` is (`wire::ChainNode::kind`), also under a name it is
/// exported by.
pub(super) fn kind_of(defs: &[Def], name: &str) -> Option<&'static str> {
    let of = |d: &Def| {
        Some(match d.kind.as_str() {
            "function" | "def" | "fn" | "func" => "function",
            "class" => "class",
            "interface" | "trait" => "interface",
            "type" | "enum" | "struct" | "union" => "type",
            "const" | "let" | "var" | "static" | "assign" => "value",
            _ => return None,
        })
    };
    // A name can be defined twice, as `type Budget` beside `function Budget`.
    let named = |name: &str| {
        let kinds = || defs.iter().filter(|d| d.name == name).filter_map(of);
        kinds()
            .find(|k| *k == "function")
            .or_else(|| kinds().next())
    };
    named(name).or_else(|| {
        let alias = defs.iter().find(|d| d.name == name)?;
        match &alias.local {
            Some(local) => named(local),
            // `export default function add() {}`: the definition on the same line.
            None if name == "default" => defs
                .iter()
                .find(|d| d.line == alias.line && d.name != name)
                .and_then(of),
            None => None,
        }
    })
}

/// One importer's use of a symbol: the next symbols in it, each with how it uses the symbol.
struct Step {
    next: Option<String>,
    /// What `next` is (`kind_of`).
    kind: Option<&'static str>,
    how: Coded,
    lines: Vec<u32>,
}

fn is_mod_only(kinds: u8) -> bool {
    kinds == Kind::Mod.bit()
}

/// How importer `from` takes `symbol`, which is a `kind` and which a sentence calls `said`, from
/// `to` over one edge.
#[allow(clippy::too_many_arguments)]
fn steps(
    inputs: &Inputs,
    edge_names: &[Name],
    reexports: &[Name],
    kinds: u8,
    from: &str,
    to: &str,
    symbol: &str,
    said: &str,
    kind: Option<&'static str>,
) -> Vec<Step> {
    let mut out = Vec::new();
    let Some(source) = inputs.sources.get(from) else {
        return out;
    };
    let lang = source.lang;
    if symbol == WHOLE {
        out.push(Step {
            next: Some(WHOLE.to_owned()),
            kind: None,
            how: codes::how_imports(to),
            lines: Vec::new(),
        });
        return out;
    }
    // Re-exports pass the symbol on under its exported name.
    for n in reexports {
        let (next, kind) = if n.is_whole() {
            if n.local.is_empty() || n.local == "*" {
                (symbol.to_owned(), kind)
            } else {
                // `export * as limits`: a namespace that holds the symbol.
                (n.local.clone(), None)
            }
        } else if n.name == symbol {
            (n.local.clone(), kind)
        } else {
            continue;
        };
        out.push(Step {
            next: Some(next),
            kind,
            how: codes::how_reexports(said, to),
            lines: Vec::new(),
        });
    }
    // Imports: the local names the symbol has in the importer.
    let mut named: Vec<&str> = Vec::new();
    let mut members: Vec<String> = Vec::new();
    let mut whole_kept = false;
    for n in edge_names {
        if n.is_whole() {
            if !n.local.is_empty() {
                members.push(format!("{}.{symbol}", n.local));
            }
            // A whole-module import counts as importing every symbol; Go imports name their
            // symbols with selectors, and a Rust `mod` item is structure, not use.
            whole_kept |= lang != Lang::Go && !is_mod_only(kinds);
        } else if n.name == symbol {
            named.push(&n.local);
        }
    }
    if named.is_empty() && members.is_empty() && !whole_kept {
        return out;
    }
    let defs = &source.scan.defs;
    let mut lines: Vec<u32> = source
        .scan
        .refs
        .iter()
        .filter(|r| named.contains(&r.name.as_str()) || members.contains(&r.name))
        .map(|r| r.line)
        .collect();
    lines.sort_unstable();
    lines.dedup();
    let mut found = false;
    let mut callers: BTreeMap<String, Vec<u32>> = BTreeMap::new();
    let mut top: Vec<u32> = Vec::new();
    for line in &lines {
        match enclosing(defs, *line) {
            Some(d) => callers.entry(d.name.clone()).or_default().push(*line),
            None => top.push(*line),
        }
    }
    for (caller, at) in callers {
        let def = defs.iter().find(|d| d.name == caller && d.kind != "export");
        let names = def.map_or_else(|| vec![caller.clone()], |d| exported_names(defs, d));
        let caller_kind = kind_of(defs, &caller);
        for name in names {
            found = true;
            out.push(Step {
                next: Some(name),
                kind: caller_kind,
                how: codes::how_calls(&caller, caller_kind, said, kind, to),
                lines: at.clone(),
            });
        }
    }
    if !top.is_empty() {
        found = true;
        out.push(Step {
            next: Some(WHOLE.to_owned()),
            kind: None,
            how: codes::how_uses(said, to),
            lines: top,
        });
    }
    // `import { a } from "./x"; export { a }`.
    for d in defs.iter().filter(|d| d.kind == "export") {
        if let Some(local) = &d.local
            && named.contains(&local.as_str())
        {
            found = true;
            out.push(Step {
                next: Some(d.name.clone()),
                kind,
                how: codes::how_reexports(said, to),
                lines: Vec::new(),
            });
        }
    }
    if !found && (!named.is_empty() || whole_kept) {
        // Imported by name, or the whole module, but no occurrence leads on. A Go selector or a
        // Rust module path that never names the symbol does not take it.
        out.push(Step {
            next: None,
            kind: None,
            how: codes::how_imports(to),
            lines: Vec::new(),
        });
    }
    out
}

/// The importers of a file: edges to it and, for Go and namespace packages, to its module.
pub(super) fn importers(g: &Graph, path: &str) -> Vec<usize> {
    let mut out: Vec<usize> = Vec::new();
    if let Some(list) = g.importers.get(&Dest::File(path.to_owned())) {
        out.extend(list);
    }
    if let Some(f) = g.files.get(path)
        && let Some(list) = g.importers.get(&Dest::Module(f.module.clone()))
    {
        out.extend(list);
    }
    out.sort_unstable();
    out.dedup();
    out
}

pub(super) fn is_test_file(inputs: &Inputs, path: &str) -> bool {
    inputs.graph.files.get(path).is_some_and(|f| f.test)
        || inputs
            .sources
            .get(path)
            .is_some_and(|s| s.scan.flags.cfg_test)
}

fn walk_symbols(inputs: &Inputs, starts: &[(String, Vec<String>)], depth: usize) -> Walk {
    let g = inputs.graph;
    let mut w = Walk::default();
    let mut queue: VecDeque<(String, String, usize)> = VecDeque::new();
    for (path, symbols) in starts {
        for s in symbols {
            let source = inputs.sources.get(path);
            w.add(
                path,
                Some(s),
                source.and_then(|f| kind_of(&f.scan.defs, s)),
                codes::how_change(s),
                g.entries.contains_key(path),
                0,
            );
            queue.push_back((path.clone(), s.clone(), 0));
        }
    }
    // The changed symbols by every name they go by, their re-exports too: a test that names one of
    // these calls the change.
    let mut same: BTreeMap<(String, String), (String, String)> = BTreeMap::new();
    for (path, symbols) in starts {
        for s in symbols {
            let start = (path.clone(), s.clone());
            same.insert(start.clone(), start);
        }
    }
    // Other files may import a changed symbol by another name (`export { a as b }`, `default`).
    for start in same.keys().cloned().collect::<Vec<_>>() {
        let (path, s) = &start;
        let defs = inputs.sources.get(path).map(|f| &f.scan.defs);
        let def = defs.and_then(|defs| {
            let def = defs.iter().find(|d| d.name == *s && d.kind != "export")?;
            Some((defs, def))
        });
        let names = def.map(|(defs, def)| exported_names(defs, def));
        for name in names.unwrap_or_default() {
            let alias = (path.clone(), name.clone());
            if w.seen.insert(alias.clone()) {
                if let Some(kind) = w.kinds.get(&start).copied() {
                    w.kinds.insert(alias.clone(), kind);
                }
                same.insert(alias, start.clone());
                queue.push_back((path.clone(), name, 0));
            }
        }
    }
    while let Some((path, symbol, distance)) = queue.pop_front() {
        let Some(source) = inputs.sources.get(&path) else {
            continue;
        };
        let symbol_kind = w.kinds.get(&(path.clone(), symbol.clone())).copied();
        let start = same.get(&(path.clone(), symbol.clone())).cloned();
        let said = start.as_ref().map_or(symbol.clone(), |(_, s)| s.clone());
        // Other definitions of the same file that use the symbol.
        if symbol != WHOLE {
            let defs = &source.scan.defs;
            for r in source.scan.refs.iter().filter(|r| r.name == symbol) {
                let Some(d) = enclosing(defs, r.line) else {
                    // A default export without a name, or the code that runs when the file is
                    // imported: with it every importer of the file. Go and Rust have neither.
                    if !(source.lang.is_script() || source.lang == Lang::Python) {
                        continue;
                    }
                    let default = default_at(defs, r.line);
                    let name = default.map_or(WHOLE, |_| "default");
                    w.lines.entry(path.clone()).or_default().insert(r.line);
                    let entry = g.entries.contains_key(&path);
                    let kind = default.and_then(|_| kind_of(defs, name));
                    let how = codes::how_uses(&said, &path);
                    if w.add(&path, Some(name), kind, how, entry, distance) {
                        queue.push_front((path.clone(), name.to_owned(), distance));
                    }
                    continue;
                };
                if d.name == symbol {
                    continue;
                }
                w.lines.entry(path.clone()).or_default().insert(r.line);
                for d in beside(defs, d) {
                    let kind = kind_of(defs, &d.name);
                    for name in exported_names(defs, d) {
                        let how = codes::how_calls(&d.name, kind, &said, symbol_kind, &path);
                        if w.add(
                            &path,
                            Some(&name),
                            kind,
                            how,
                            g.entries.contains_key(&path),
                            distance,
                        ) {
                            queue.push_front((path.clone(), name, distance));
                        }
                    }
                }
            }
        }
        if distance >= depth {
            continue;
        }
        for i in importers(g, &path) {
            let e = &g.edges[i];
            if e.from == path {
                continue;
            }
            for step in steps(
                inputs,
                &e.names,
                &e.reexports,
                e.kinds,
                &e.from,
                &path,
                &symbol,
                &said,
                symbol_kind,
            ) {
                let entry = g.entries.contains_key(&e.from);
                w.lines
                    .entry(e.from.clone())
                    .or_default()
                    .extend(step.lines.iter().copied());
                if is_test_file(inputs, &e.from) {
                    let slot = w.covers.entry(e.from.clone()).or_insert((0, path.clone()));
                    // Only references of a changed symbol itself count as calling it.
                    if let Some(start) = &start
                        && !step.lines.is_empty()
                    {
                        slot.0 += step.lines.len();
                        let names = w.names.entry(e.from.clone()).or_default();
                        names.insert(start.clone());
                    }
                }
                let reexport = step.how.code == "flow.impact.how.reexports";
                if reexport
                    && let Some(next) = &step.next
                    && let Some(start) = &start
                {
                    let key = (e.from.clone(), next.clone());
                    same.entry(key).or_insert_with(|| start.clone());
                }
                match step.next {
                    Some(next) => {
                        let to = Some(next.as_str());
                        if w.add(&e.from, to, step.kind, step.how, entry, distance + 1) {
                            queue.push_back((e.from.clone(), next, distance + 1));
                        }
                    }
                    None => {
                        w.add(&e.from, None, None, step.how, entry, distance + 1);
                    }
                }
            }
        }
    }
    w
}

fn walk_files(inputs: &Inputs, starts: &[String], depth: usize) -> Walk {
    let g = inputs.graph;
    let mut w = Walk::default();
    let mut queue: VecDeque<(String, usize)> = VecDeque::new();
    for path in starts {
        let how = codes::how_change(name_of(path));
        w.add(
            path,
            Some(WHOLE),
            None,
            how,
            g.entries.contains_key(path),
            0,
        );
        queue.push_back((path.clone(), 0));
    }
    while let Some((path, distance)) = queue.pop_front() {
        if distance >= depth {
            continue;
        }
        for i in importers(g, &path) {
            let e = &g.edges[i];
            if e.from == path {
                continue;
            }
            if is_test_file(inputs, &e.from) {
                w.covers.entry(e.from.clone()).or_insert((0, path.clone()));
            }
            let how = codes::how_imports(&path);
            if w.add(
                &e.from,
                Some(WHOLE),
                None,
                how,
                g.entries.contains_key(&e.from),
                distance + 1,
            ) {
                queue.push_back((e.from.clone(), distance + 1));
            }
        }
    }
    w
}

/// The modules the imports lead to from the files of the changed ones, found file by file: a reached
/// module can hold files, an entry point among them, that never use the change.
fn walk_modules(
    inputs: &Inputs,
    starts: &[String],
    depth: usize,
) -> (Walk, BTreeMap<String, usize>) {
    let g = inputs.graph;
    let mut w = Walk::default();
    let module_of = |path: &str| g.files.get(path).map(|f| f.module.clone());
    // The change is one of the whole modules.
    let mut own: BTreeSet<String> = starts.iter().cloned().collect();
    for m in starts.iter().filter_map(|p| module_of(p)) {
        own.extend(g.modules.get(&m).into_iter().flat_map(|m| m.files.clone()));
    }
    let own: Vec<String> = own.into_iter().collect();
    let found = walk_files(inputs, &own, MAX_DEPTH);
    let files_of = |module: &str| -> Vec<&String> {
        let files = g.modules.get(module).into_iter().flat_map(|m| &m.files);
        files.filter(|f| found.reached.contains_key(*f)).collect()
    };
    let holds_entry = |module: &str| {
        let files = files_of(module);
        files.iter().any(|f| g.entries.contains_key(*f))
    };
    // Reverse module edges: target module → the modules of the reached files that import it.
    let mut reverse: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for e in &g.edges {
        let to = match &e.to {
            Dest::File(p) => module_of(p),
            Dest::Module(d) => Some(d.clone()),
            _ => None,
        };
        let from = g.files.get(&e.from).filter(|f| !f.test);
        let (Some(to), Some(from)) = (to, from) else {
            continue;
        };
        if to != from.module && found.reached.contains_key(&e.from) {
            reverse.entry(to).or_default().insert(from.module.clone());
        }
    }
    let mut modules: BTreeMap<String, usize> = BTreeMap::new();
    let mut queue: VecDeque<(String, usize)> = VecDeque::new();
    for m in starts.iter().filter_map(|p| module_of(p)) {
        if modules.insert(m.clone(), 0).is_none() {
            let entry = holds_entry(&m);
            w.add(&m, None, None, codes::how_change(&m), entry, 0);
            queue.push_back((m, 0));
        }
    }
    while let Some((m, distance)) = queue.pop_front() {
        if distance >= depth {
            continue;
        }
        for next in reverse.get(&m).into_iter().flatten() {
            if modules.contains_key(next) {
                continue;
            }
            modules.insert(next.clone(), distance + 1);
            let how = codes::how_imports_module(&m);
            w.add(next, None, None, how, holds_entry(next), distance + 1);
            queue.push_back((next.clone(), distance + 1));
        }
    }
    // The reached files carry their module's distance.
    for (m, d) in &modules {
        for f in files_of(m) {
            w.reached.entry(f.clone()).or_insert(*d);
        }
    }
    // The tests of the reached modules, and those that lead there over another test's file. The
    // nearest come first, so what a test was reached from is known.
    let mut tests: Vec<(&String, &String)> = found
        .covers
        .iter()
        .map(|(t, (_, from))| (t, from))
        .collect();
    tests.sort_by_key(|(test, _)| (found.reached.get(*test), *test));
    for (test, from) in tests {
        let through = match module_of(from).filter(|m| modules.contains_key(m)) {
            Some(module) => module,
            None if w.covers.contains_key(from) => from.clone(),
            None => continue,
        };
        w.covers.insert(test.clone(), (0, through));
    }
    (w, modules)
}

/// A word of a command line. A file name can hold what a shell reads as more than a name, as
/// `[id].test.ts` does.
fn quoted(word: &str) -> String {
    if word
        .chars()
        .all(|c| c.is_alphanumeric() || "_./-+@%:,".contains(c))
    {
        return word.to_owned();
    }
    let quote = if cfg!(windows) { "''" } else { r"'\''" };
    format!("'{}'", word.replace('\'', quote))
}

/// The commands that run the impacted tests (section 12.9).
pub fn run_commands(inputs: &Inputs, tests: &[String]) -> Vec<String> {
    let mut js: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut python: Vec<String> = Vec::new();
    let mut cargo: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut go: BTreeSet<String> = BTreeSet::new();
    for path in tests {
        let Some(lang) = Lang::of(path) else { continue };
        match lang {
            Lang::Ts | Lang::Js => {
                let dir = inputs
                    .resolver
                    .and_then(|r| {
                        r.js.packages
                            .iter()
                            .filter(|p| {
                                p.dir.is_empty() || path.starts_with(&format!("{}/", p.dir))
                            })
                            .max_by_key(|p| p.dir.len())
                    })
                    .map(|p| p.dir.clone());
                js.entry(dir.unwrap_or_default())
                    .or_default()
                    .push(path.clone());
            }
            Lang::Python => python.push(quoted(path)),
            Lang::Rust => {
                let Some(r) = inputs.resolver else { continue };
                let Some(loc) = r.rs.locs.get(path) else {
                    continue;
                };
                let unit = &r.rs.units[loc.unit];
                let package = &r.rs.packages[unit.package];
                let tests = cargo.entry(package.name.clone()).or_default();
                let in_tests = path.strip_prefix(&join(&package.dir, "tests/")).is_some();
                if in_tests {
                    tests.insert(unit.name.clone());
                } else {
                    tests.insert(String::new());
                }
            }
            Lang::Go => {
                go.insert(dir_of(path).to_owned());
            }
        }
    }
    let mut out = Vec::new();
    for (dir, files) in js {
        let json = inputs
            .resolver
            .and_then(|r| r.js.packages.iter().find(|p| p.dir == dir))
            .map(|p| &p.json);
        let script = json
            .and_then(|j| j.get("scripts"))
            .and_then(|s| s.get("test"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let has = |name: &str| {
            json.is_some_and(|j| {
                ["dependencies", "devDependencies"]
                    .iter()
                    .any(|k| j.get(*k).and_then(|d| d.get(name)).is_some())
            })
        };
        let relative: Vec<String> = files
            .iter()
            .map(|f| {
                quoted(if dir.is_empty() {
                    f
                } else {
                    &f[dir.len() + 1..]
                })
            })
            .collect();
        let stems: Vec<String> = files
            .iter()
            .map(|f| quoted(name_of(f).split('.').next().unwrap_or("")))
            .collect();
        let npm = if dir.is_empty() {
            "npm test".to_owned()
        } else {
            format!("npm --prefix {} test", quoted(&dir))
        };
        let cd = if dir.is_empty() {
            String::new()
        } else {
            format!("cd {} && ", quoted(&dir))
        };
        let line = if script.contains("vitest") || script.contains("jest") {
            format!("{npm} -- {}", stems.join(" "))
        } else if script.contains("node --test") {
            format!("{npm} -- {}", relative.join(" "))
        } else if has("vitest") {
            format!("{cd}npx vitest run {}", relative.join(" "))
        } else if has("jest") {
            format!("{cd}npx jest {}", relative.join(" "))
        } else {
            format!("{cd}node --test {}", relative.join(" "))
        };
        out.push(line);
    }
    if !python.is_empty() {
        out.push(format!("python -m pytest {}", python.join(" ")));
    }
    for (krate, targets) in cargo {
        let mut line = format!("cargo test -p {krate}");
        let named: Vec<&String> = targets.iter().filter(|t| !t.is_empty()).collect();
        if !targets.contains("") {
            for t in named {
                line.push_str(&format!(" --test {t}"));
            }
        }
        out.push(line);
    }
    for dir in go {
        out.push(if dir.is_empty() {
            "go test .".to_owned()
        } else {
            format!("go test {}", quoted(&format!("./{dir}")))
        });
    }
    out
}

/// The files the walk could have gone on to over an import that is not drawn, and those that use
/// them, up to `depth`: the files that hold such an import first, then the nearest.
fn maybe_reached(g: &Graph, walk: &Walk, depth: usize) -> Vec<String> {
    if g.unplaced.is_empty() {
        return Vec::new();
    }
    let known = |path: &str| walk.reached.contains_key(path) || walk.covers.contains_key(path);
    let mut found: BTreeMap<String, usize> = BTreeMap::new();
    let mut holders: BTreeSet<String> = BTreeSet::new();
    let mut at: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for (path, distance) in &walk.reached {
        at.entry(*distance).or_default().push(path.clone());
    }
    for distance in 0..depth {
        let mut next: Vec<String> = Vec::new();
        for path in at.remove(&distance).unwrap_or_default() {
            let Some(file) = g.files.get(&path) else {
                continue;
            };
            for from in g.unplaced.importers(Group::of(file.lang), &path) {
                if !known(from) {
                    holders.insert(from.to_owned());
                    next.push(from.to_owned());
                }
            }
            // The walk went on from the files it reached itself.
            if found.contains_key(&path) {
                let drawn = importers(g, &path).into_iter().map(|i| &g.edges[i].from);
                next.extend(drawn.filter(|from| !known(from)).cloned());
            }
        }
        for path in next {
            if !found.contains_key(&path) {
                found.insert(path.clone(), distance + 1);
                at.entry(distance + 1).or_default().push(path);
            }
        }
    }
    let mut out: Vec<String> = found.keys().cloned().collect();
    out.sort_by_key(|p| (!holders.contains(p), found[p], p.clone()));
    out
}

/// The impact of a request.
pub fn impact(inputs: &Inputs, req: &Request, journal: &Journal) -> FlowImpact {
    let g = inputs.graph;
    let depth = req.depth.clamp(1, MAX_DEPTH);
    let paths: Vec<String> = req
        .paths
        .iter()
        .filter(|p| g.files.contains_key(*p))
        .cloned()
        .collect();
    let level = req.level.unwrap_or(if req.symbols.is_empty() {
        Level::File
    } else {
        Level::Symbol
    });
    // The symbols asked for, else what the change touched. Without either there is no symbol to
    // start at, and the files are the start.
    let changed = req.changed.as_ref();
    let mut starts: Vec<(String, Vec<String>)> = Vec::new();
    if level == Level::Symbol && !req.symbols.is_empty() {
        starts.extend(paths.iter().map(|p| (p.clone(), req.symbols.clone())));
    } else if level == Level::Symbol {
        for s in changed.iter().flat_map(|c| &c.symbols) {
            match starts.last_mut() {
                Some((path, symbols)) if *path == s.path => symbols.push(s.symbol.clone()),
                _ => starts.push((s.path.clone(), vec![s.symbol.clone()])),
            }
        }
    }
    let level = if level == Level::Symbol && starts.is_empty() {
        Level::File
    } else {
        level
    };
    let paths = if level == Level::Symbol {
        starts.iter().map(|(path, _)| path.clone()).collect()
    } else {
        paths
    };
    let (walk, modules_reached) = match level {
        Level::Module => {
            let (w, m) = walk_modules(inputs, &paths, depth);
            (w, Some(m))
        }
        Level::Symbol => (walk_symbols(inputs, &starts, depth), None),
        Level::File => (walk_files(inputs, &paths, depth), None),
    };
    let start_set: BTreeSet<&String> = paths.iter().collect();
    // Files and tests.
    let mut files: Vec<FileDistance> = Vec::new();
    let mut test_paths: Vec<(String, usize)> = Vec::new();
    for (path, d) in &walk.reached {
        if !g.files.contains_key(path) {
            continue;
        }
        if is_test_file(inputs, path) {
            test_paths.push((path.clone(), *d));
        } else if !start_set.contains(path) {
            files.push(FileDistance {
                path: path.clone(),
                distance: *d,
            });
        }
    }
    for path in walk.covers.keys() {
        if !test_paths.iter().any(|(p, _)| p == path) {
            test_paths.push((path.clone(), walk.reached.get(path).copied().unwrap_or(1)));
        }
    }
    files.sort_by(|a, b| (a.distance, &a.path).cmp(&(b.distance, &b.path)));
    test_paths.sort_by(|a, b| a.0.cmp(&b.0));
    // Modules.
    let mut module_best: BTreeMap<String, usize> = BTreeMap::new();
    match &modules_reached {
        Some(m) => module_best = m.clone(),
        None => {
            for (path, d) in &walk.reached {
                if let Some(f) = g.files.get(path)
                    && !f.test
                {
                    let slot = module_best.entry(f.module.clone()).or_insert(*d);
                    *slot = (*slot).min(*d);
                }
            }
        }
    }
    let mut modules: Vec<ModuleDistance> = module_best
        .iter()
        .map(|(m, d)| ModuleDistance {
            node: id("m", m),
            distance: *d,
        })
        .collect();
    modules.sort_by(|a, b| (a.distance, &a.node).cmp(&(b.distance, &b.node)));
    // Entries and commands.
    let reached_files: BTreeSet<&String> = walk.reached.keys().collect();
    let entries: Vec<String> = g
        .entries
        .keys()
        .filter(|e| reached_files.contains(e))
        .cloned()
        .collect();
    let mut commands: Vec<ImpactCommand> = Vec::new();
    for c in &g.commands {
        let by_handler = c
            .handler
            .as_ref()
            .is_some_and(|(file, name)| walk.seen.contains(&(file.clone(), name.clone())));
        // At file and module level a reached file reaches its commands; at symbol level only an
        // occurrence that led on inside a command's lines, or a walked definition there, does.
        let by_place = c.places.iter().any(|(file, a, b)| {
            (level != Level::Symbol && reached_files.contains(file))
                || walk
                    .lines
                    .get(file)
                    .is_some_and(|lines| lines.range(*a..=*b).next().is_some())
                || walk.seen.iter().any(|(p, s)| {
                    p == file
                        && inputs.sources.get(p).is_some_and(|src| {
                            src.scan
                                .defs
                                .iter()
                                .any(|d| d.name == *s && *a <= d.line && d.end <= *b)
                        })
                })
        });
        if by_handler || by_place {
            commands.push(ImpactCommand {
                name: c.name.clone(),
                entry: c.entry.clone(),
                framework: c.framework.clone(),
            });
        }
    }
    commands.sort_by(|a, b| (&a.entry, &a.name).cmp(&(&b.entry, &b.name)));
    commands.dedup();
    // Tests with how they cover the change and their newest result.
    // The starts of the Symbol level are the first nodes of the chain, in their order.
    let kind = walk.chain.first().and_then(|c| c.kind);
    let mut also_starts: Vec<ImpactSymbol> = Vec::new();
    if level == Level::Symbol {
        let nodes = walk.chain.iter();
        let rest = nodes.take_while(|c| c.how.code == codes::CHANGE).skip(1);
        also_starts.extend(rest.map(|c| ImpactSymbol {
            path: c.path.clone(),
            symbol: c.symbol.clone().unwrap_or_default(),
            kind: c.kind,
        }));
    }
    let first_symbol = starts.first().and_then(|(_, symbols)| symbols.first());
    let start_label = first_symbol.cloned().unwrap_or_else(|| {
        paths
            .first()
            .map(|p| name_of(p).to_owned())
            .unwrap_or_default()
    });
    let tests: Vec<ImpactTest> = test_paths
        .iter()
        .map(|(path, d)| {
            let covers = match walk.covers.get(path) {
                Some((count, _)) if *count > 0 && level == Level::Symbol => {
                    let names = walk.names.get(path).into_iter().flatten();
                    let names: Vec<&(String, String)> = names.collect();
                    match names[..] {
                        [name] => {
                            let kind = walk.kinds.get(name).copied();
                            codes::covers_calls(*count as i64, &name.1, kind)
                        }
                        _ => codes::covers_changed(*count as i64, names.len() as i64),
                    }
                }
                Some((_, from)) if *d <= 1 => codes::covers_imports(from),
                // The files between the test and the change are one fewer than the import steps.
                _ => {
                    let between = d.saturating_sub(1) as i64;
                    codes::covers_reaches(paths.first().map_or("", String::as_str), between)
                }
            };
            // The state of the file as the map has it (section 12.7): a run that failed may name
            // this file as one that passed.
            let told = journal.checks.and_then(|c| c.test(path, &paths));
            // A run since the change whose result nobody told: the file did run, no more is known.
            let old = told.is_none_or(|t| t.changed.is_some() || t.failed && t.apart.is_some());
            let untold = (journal.checks.filter(|_| old)).and_then(|c| c.untold(path, &paths));
            let result = match (told, untold) {
                (_, Some(at)) => codes::result_untold(at),
                (None, None) => codes::result_not_run(),
                (Some(t), None) if t.failed => match t.changed.or(t.apart) {
                    Some((_, changed)) => codes::result_failed_before(changed, t.at),
                    None => codes::result_failed(t.at),
                },
                (Some(t), None) => match (t.changed, t.apart) {
                    (Some((at, changed)), _) => codes::result_stale(changed, at),
                    (None, Some((_, changed))) => codes::result_passed_apart(changed, t.at),
                    (None, None) => codes::result_passed(t.at),
                },
            };
            ImpactTest {
                path: path.clone(),
                covers,
                result,
            }
        })
        .collect();
    // Decisions on the way.
    let touched: BTreeSet<&String> = walk.reached.keys().chain(paths.iter()).collect();
    let decision_details: Vec<ImpactDecision> = journal
        .decisions
        .iter()
        .filter(|d| d.paths.iter().any(|p| touched.contains(p)))
        .map(|d| ImpactDecision {
            id: d.id,
            number: d.number,
            key: d.key.clone(),
            value: d.value.clone(),
            status: d.status.clone(),
            actor: d.actor.clone(),
            tool: d.tool.clone(),
            session: d.session,
            episode: d.episode,
        })
        .collect();
    let decisions: Vec<i64> = decision_details.iter().map(|d| d.id).collect();
    // Inferences. A file and a module run too.
    let runs = level != Level::Symbol || kind == Some("function");
    let inferences: Vec<Coded> = commands
        .iter()
        .take(MAX_INFERENCES)
        .map(|c| match also_starts.len() {
            0 => codes::inference_command_runs(&c.name, &start_label, runs),
            more => codes::inference_command_reaches(&c.name, more as i64 + 1),
        })
        .collect();
    let run = run_commands(
        inputs,
        &tests.iter().map(|t| t.path.clone()).collect::<Vec<_>>(),
    );
    // Files of the same modules the change cannot reach.
    let mut not_reached: Vec<String> = Vec::new();
    for m in module_best.keys() {
        if let Some(node) = g.modules.get(m) {
            for f in &node.files {
                if !walk.reached.contains_key(f) && !start_set.contains(f) {
                    not_reached.push(f.clone());
                }
            }
        }
    }
    let maybe = maybe_reached(g, &walk, depth);
    let open: BTreeSet<&String> = maybe.iter().collect();
    not_reached.retain(|f| !open.contains(f));
    not_reached.sort();
    not_reached.dedup();
    if level == Level::Module {
        // The module level names modules, and no file that the change passes over.
        not_reached.clear();
    }
    FlowImpact {
        level: level.as_str(),
        start: ImpactStart {
            path: paths.first().cloned().unwrap_or_default(),
            symbol: first_symbol.cloned(),
            kind,
        },
        also_starts,
        chain: walk.chain,
        files,
        modules,
        tests,
        decisions,
        decision_details,
        episodes: journal.episodes.clone(),
        changed_by: journal.changed_by.clone(),
        entries,
        commands,
        inferences,
        run,
        not_reached,
        maybe,
        total_sources: g.cut_from(),
        depth,
        changed_symbols: changed.map(|c| c.symbols.iter().take(MAX_CHANGED).cloned().collect()),
        changed_total: changed
            .map(|c| c.symbols.len())
            .filter(|total| *total > MAX_CHANGED),
        no_definitions: changed.is_some_and(|c| c.no_definitions),
    }
}
