//! Which names files use of each other (docs/desktop.md section 12.3): the names beside the white lines
//! of the map and in the reach of a file, and the functions its properties list. `flow.impact` walks on
//! to everything a change can reach and knows only at its symbol level what a file takes; here every
//! file that uses a name is found with it, and nothing beyond.
use super::{
    changed::Touch,
    impact::{Inputs, importers, is_test_file, kind_of},
    model::{Dest, Edge},
    scan::Kind,
    wire::FlowUse,
};
use std::collections::{BTreeMap, BTreeSet};

/// An exported name is followed through this many files at most.
const MAX_HOPS: usize = 12;

/// A use and the lines (from 1) of its file on which the name stands.
pub struct Found {
    pub what: FlowUse,
    pub lines: BTreeSet<u32>,
}

/// Every name that one of `paths` takes from another file of the project, and every name another
/// file takes from one of them. A name counts for the file that defines it: one that only passes it
/// on is neither. Files with tests are left out.
pub fn uses(inputs: &Inputs, paths: &[String]) -> Vec<Found> {
    let asked: BTreeSet<&str> = paths.iter().map(String::as_str).collect();
    let mut found: BTreeMap<(String, String, String), BTreeSet<u32>> = BTreeMap::new();
    for from in users(inputs, &asked) {
        for ((to, symbol), lines) in taken(inputs, &from) {
            if asked.contains(from.as_str()) || asked.contains(to.as_str()) {
                let known = found.entry((from.clone(), to, symbol)).or_default();
                known.extend(lines);
            }
        }
    }
    found
        .into_iter()
        .map(|((from, to, symbol), lines)| Found {
            what: FlowUse {
                kind: defs(inputs, &to).and_then(|defs| kind_of(defs, &symbol)),
                from,
                to,
                symbol,
                changed: None,
            },
            lines,
        })
        .collect()
}

/// Says of each use whether it is one between changed code: `touched` is what the changes did to
/// the files. A line they wrote has the name, and they changed what it names.
pub fn mark(found: &mut [Found], touched: &BTreeMap<String, Touch>) {
    for Found { what, lines } in found {
        let wrote = touched
            .get(&what.from)
            .is_some_and(|touch| lines.iter().any(|line| touch.wrote(*line)));
        let changed = touched
            .get(&what.to)
            .is_some_and(|touch| touch.names.contains(&what.symbol));
        what.changed = Some(wrote && changed);
    }
}

/// The files that may take something: those asked for, and all that import one of them, also through
/// files that pass its names on.
fn users(inputs: &Inputs, asked: &BTreeSet<&str>) -> BTreeSet<String> {
    let g = inputs.graph;
    let mut out: BTreeSet<String> = asked
        .iter()
        .filter(|path| g.files.contains_key(**path) && !is_test_file(inputs, path))
        .map(|path| (*path).to_owned())
        .collect();
    let mut through: Vec<String> = out.iter().cloned().collect();
    let mut seen: BTreeSet<String> = out.clone();
    while let Some(path) = through.pop() {
        for i in importers(g, &path) {
            let edge = &g.edges[i];
            if edge.from == path || is_test_file(inputs, &edge.from) {
                continue;
            }
            out.insert(edge.from.clone());
            if passes_on(inputs, edge) && seen.insert(edge.from.clone()) {
                through.push(edge.from.clone());
            }
        }
    }
    out
}

/// Whether the file of an edge exports something it takes over that edge.
fn passes_on(inputs: &Inputs, edge: &Edge) -> bool {
    !edge.reexports.is_empty()
        || defs(inputs, &edge.from).is_some_and(|defs| {
            defs.iter().filter(|d| d.kind == "export").any(|d| {
                d.local
                    .as_ref()
                    .is_some_and(|local| edge.names.iter().any(|n| n.local == *local))
            })
        })
}

fn defs<'a>(inputs: &Inputs<'a>, path: &str) -> Option<&'a Vec<super::scan::Def>> {
    inputs.sources.get(path).map(|s| &s.scan.defs)
}

fn edges_of<'a>(inputs: &Inputs<'a>, path: &str) -> impl Iterator<Item = &'a Edge> {
    let g = inputs.graph;
    let list = g.outgoing.get(path).map(Vec::as_slice).unwrap_or_default();
    list.iter().map(move |i| &g.edges[*i])
}

/// The names a file takes from others and uses, each with the file that defines it and the lines it
/// stands on.
fn taken(inputs: &Inputs, from: &str) -> BTreeMap<(String, String), BTreeSet<u32>> {
    let mut out: BTreeMap<(String, String), BTreeSet<u32>> = BTreeMap::new();
    let Some(source) = inputs.sources.get(from) else {
        return out;
    };
    // The local name an occurrence begins with → the members named behind it, with their lines.
    let mut occurs: BTreeMap<&str, BTreeMap<&str, BTreeSet<u32>>> = BTreeMap::new();
    for r in &source.scan.refs {
        let (local, member) = r.name.split_once('.').unwrap_or((&r.name, ""));
        let member = member.split('.').next().unwrap_or("");
        let members = occurs.entry(local).or_default();
        members.entry(member).or_default().insert(r.line);
    }
    let mut take = |to: &Dest, name: &str, local: &str, lines: &mut dyn Iterator<Item = u32>| {
        let (path, symbol) = match defined(inputs, to, name, MAX_HOPS) {
            Some(found) => found,
            // The scan does not know such a name, but the file is told: `module.exports[key] = …`.
            None => match to {
                Dest::File(path) => (path.clone(), name.to_owned()),
                _ => return,
            },
        };
        if path == from || is_test_file(inputs, &path) {
            return;
        }
        // A default export without a name goes by the one it is given here.
        let symbol = if symbol == "default" {
            local.to_owned()
        } else {
            symbol
        };
        out.entry((path, symbol)).or_default().extend(lines);
    };
    for edge in edges_of(inputs, from) {
        let outside = matches!(edge.to, Dest::Asset(_) | Dest::External(_));
        if outside || edge.kinds == Kind::Mod.bit() {
            continue;
        }
        for name in &edge.names {
            let Some(members) = occurs.get(name.local.as_str()) else {
                continue;
            };
            if name.is_whole() {
                for (member, lines) in members.iter().filter(|(m, _)| !m.is_empty()) {
                    take(&edge.to, member, member, &mut lines.iter().copied());
                }
            } else {
                let mut lines = members.values().flatten().copied();
                take(&edge.to, &name.name, &name.local, &mut lines);
            }
        }
    }
    out
}

/// The file that defines the name `name` of `to`, and what it is called there.
fn defined(inputs: &Inputs, to: &Dest, name: &str, hops: usize) -> Option<(String, String)> {
    if hops == 0 {
        return None;
    }
    let path = match to {
        Dest::File(path) => path,
        // A package of several files: the one that has the name.
        Dest::Module(module) => {
            let files = &inputs.graph.modules.get(module)?.files;
            return files.iter().find_map(|path| {
                let own = defs(inputs, path)?;
                let has = own.iter().any(|d| d.name == name && d.kind != "export");
                has.then(|| (path.clone(), name.to_owned()))
            });
        }
        Dest::Asset(_) | Dest::External(_) => return None,
    };
    let own = defs(inputs, path)?;
    if name != "default" && own.iter().any(|d| d.name == name && d.kind != "export") {
        return Some((path.clone(), name.to_owned()));
    }
    // `export { a as b }`, `export default a`: another name of something of this file, or of
    // something it took from another one.
    if let Some(alias) = own.iter().find(|d| d.name == name) {
        let Some(local) = &alias.local else {
            // `export default function add() {}`: the definition on the same line.
            let named = own
                .iter()
                .find(|d| d.line == alias.line && d.name != name && d.kind != "export");
            let symbol = named.map_or(name, |d| &d.name);
            return Some((path.clone(), symbol.to_owned()));
        };
        if own.iter().any(|d| d.name == *local && d.kind != "export") {
            return Some((path.clone(), local.clone()));
        }
        let passed = edges_of(inputs, path).find_map(|edge| {
            let taken = edge.names.iter().find(|n| n.local == *local)?;
            defined(inputs, &edge.to, &taken.name, hops - 1)
        });
        return passed.or_else(|| Some((path.clone(), local.clone())));
    }
    let mut everything = Vec::new();
    for edge in edges_of(inputs, path) {
        for passed in &edge.reexports {
            if passed.is_whole() {
                if passed.local.is_empty() || passed.local == "*" {
                    everything.push(&edge.to);
                }
            } else if passed.local == name {
                return defined(inputs, &edge.to, &passed.name, hops - 1);
            }
        }
    }
    // `export * from "./a"` passes on all but the default.
    if name == "default" {
        return None;
    }
    everything
        .into_iter()
        .find_map(|to| defined(inputs, to, name, hops - 1))
}
