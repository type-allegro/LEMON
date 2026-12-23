//! Rust resolution (docs/extension.md section 12.3): crates from `Cargo.toml` and the packages
//! its dependency tables name, the `mod` tree of every crate root, and `use` paths to the longest
//! prefix that is a module.
use super::{
    Ctx, Target, nearness,
    outside::{Group, Outside, cargo_tables},
};
use crate::flow::{
    files::{ancestors, dir_of, join, join_relative, name_of},
    scan::{Kind, Name, Spec},
    text::toml,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum UnitKind {
    Lib,
    Bin,
    Example,
    Test,
    Bench,
    Build,
}

/// One crate root.
#[derive(Clone, Debug)]
pub struct Unit {
    pub package: usize,
    pub name: String,
    pub root: String,
    pub kind: UnitKind,
}

/// One `[package]` of a `Cargo.toml`.
#[derive(Clone, Debug)]
pub struct Package {
    pub dir: String,
    pub name: String,
    /// The library crate's name: `[lib] name`, else the package name with `-` as `_`.
    pub lib_name: String,
    /// The crates its dependency tables name, by their name in code.
    deps: HashMap<String, Dep>,
    /// Edition 2015: `use` paths start at the crate root.
    from_root: bool,
}

/// Where a dependency comes from.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Dep {
    /// A folder of the workspace, by `path`.
    Local(String),
    /// A registry, a git repository, or a folder outside the workspace.
    Outside,
}

/// Where a file sits in a crate.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Loc {
    pub unit: usize,
    pub path: Vec<String>,
    /// The folder of its child modules.
    pub folder: String,
    /// Reached through a `mod` item with a `cfg` attribute.
    pub cfg: bool,
}

pub struct Rs {
    pub packages: Vec<Package>,
    pub units: Vec<Unit>,
    /// Library units by crate name.
    by_crate: HashMap<String, Vec<usize>>,
    pub locs: HashMap<String, Loc>,
    mods: HashMap<(usize, String), String>,
    children: HashMap<(usize, String), HashSet<String>>,
    mod_links: HashMap<(String, usize), Option<String>>,
}

const STD: [&str; 5] = ["std", "core", "alloc", "proc_macro", "test"];

/// The dependencies of a `Cargo.toml`, with `workspace = true` read from the workspace's own
/// `[workspace.dependencies]` and `[patch]` entries that lead to a folder.
fn dependencies(
    dir: &str,
    doc: &Value,
    workspace: Option<&(String, Value)>,
) -> HashMap<String, Dep> {
    let local = |base: &str, value: &Value| {
        value["path"]
            .as_str()
            .and_then(|p| join_relative(base, p))
            .map(Dep::Local)
    };
    let patched = |name: &str| {
        let (base, root) = workspace?;
        root["patch"]
            .as_object()?
            .values()
            .filter_map(Value::as_object)
            .flatten()
            .find(|(key, value)| value["package"].as_str().unwrap_or(key) == name)
            .and_then(|(_, value)| local(base, value))
    };
    cargo_tables(doc)
        .into_iter()
        .map(|(key, value)| {
            let shared = workspace
                .filter(|_| value["workspace"].as_bool() == Some(true))
                .and_then(|(base, root)| {
                    let table = root["workspace"]["dependencies"].as_object()?;
                    let (_, found) = table.iter().find(|(k, _)| k.replace('-', "_") == key)?;
                    Some((base.as_str(), found))
                });
            let (base, value) = shared.unwrap_or((dir, &value));
            let dep = local(base, value)
                .or_else(|| {
                    let package = value["package"].as_str();
                    package.map_or_else(
                        || patched(&key).or_else(|| patched(&key.replace('_', "-"))),
                        patched,
                    )
                })
                .unwrap_or(Dep::Outside);
            (key, dep)
        })
        .collect()
}

fn stem(path: &str) -> &str {
    let name = name_of(path);
    name.strip_suffix(".rs").unwrap_or(name)
}

impl Rs {
    pub fn new(ctx: &Ctx) -> Rs {
        let mut rs = Rs {
            packages: Vec::new(),
            units: Vec::new(),
            by_crate: HashMap::new(),
            locs: HashMap::new(),
            mods: HashMap::new(),
            children: HashMap::new(),
            mod_links: HashMap::new(),
        };
        let rust_files: Vec<&String> = ctx
            .sources
            .iter()
            .filter(|(_, s)| s.lang == crate::flow::scan::Lang::Rust)
            .map(|(p, _)| p)
            .collect();
        let manifests: Vec<(&String, Value)> = ctx
            .configs
            .iter()
            .filter(|(path, _)| name_of(path) == "Cargo.toml")
            .map(|(path, text)| (path, toml(text)))
            .collect();
        let workspaces: HashMap<&str, (String, Value)> = manifests
            .iter()
            .filter(|(_, doc)| doc["workspace"].is_object())
            .map(|(path, doc)| (dir_of(path), (dir_of(path).to_owned(), doc.clone())))
            .collect();
        for (path, doc) in &manifests {
            let Some(name) = doc["package"]["name"].as_str() else {
                continue;
            };
            let dir = dir_of(path).to_owned();
            let lib_name = doc["lib"]["name"]
                .as_str()
                .map_or_else(|| name.replace('-', "_"), str::to_owned);
            let package = rs.packages.len();
            let workspace = match doc["package"]["workspace"].as_str() {
                Some(root) => join_relative(&dir, root).and_then(|d| workspaces.get(d.as_str())),
                None => ancestors(path).find_map(|d| workspaces.get(d)),
            };
            let edition = &doc["package"]["edition"];
            let edition = edition.as_str().or_else(|| {
                workspace
                    .filter(|_| edition["workspace"].as_bool() == Some(true))?
                    .1["workspace"]["package"]["edition"]
                    .as_str()
            });
            rs.packages.push(Package {
                deps: dependencies(&dir, doc, workspace),
                from_root: edition.is_none_or(|e| e == "2015"),
                dir: dir.clone(),
                name: name.to_owned(),
                lib_name: lib_name.clone(),
            });
            let add = |rs: &mut Rs, root: String, unit_name: String, kind: UnitKind| {
                if ctx.sources.contains_key(&root) && !rs.units.iter().any(|u| u.root == root) {
                    rs.units.push(Unit {
                        package,
                        name: unit_name,
                        root,
                        kind,
                    });
                }
            };
            let lib = doc["lib"]["path"]
                .as_str()
                .and_then(|p| join_relative(&dir, p))
                .unwrap_or_else(|| join(&dir, "src/lib.rs"));
            add(&mut rs, lib, lib_name.clone(), UnitKind::Lib);
            if let Some(bins) = doc["bin"].as_array() {
                for bin in bins {
                    let bin_name = bin["name"].as_str().unwrap_or(name).to_owned();
                    let root = bin["path"]
                        .as_str()
                        .and_then(|p| join_relative(&dir, p))
                        .unwrap_or_else(|| {
                            let flat = join(&dir, &format!("src/bin/{bin_name}.rs"));
                            if ctx.sources.contains_key(&flat) {
                                flat
                            } else {
                                join(&dir, &format!("src/bin/{bin_name}/main.rs"))
                            }
                        });
                    add(&mut rs, root, bin_name, UnitKind::Bin);
                }
            }
            add(
                &mut rs,
                join(&dir, "src/main.rs"),
                name.to_owned(),
                UnitKind::Bin,
            );
            let build = doc["package"]["build"]
                .as_str()
                .and_then(|p| join_relative(&dir, p))
                .unwrap_or_else(|| join(&dir, "build.rs"));
            for (folder, kind) in [
                ("src/bin", UnitKind::Bin),
                ("examples", UnitKind::Example),
                ("tests", UnitKind::Test),
                ("benches", UnitKind::Bench),
            ] {
                let prefix = format!("{}/", join(&dir, folder));
                for file in &rust_files {
                    let Some(rest) = file.strip_prefix(&prefix) else {
                        continue;
                    };
                    let parts: Vec<&str> = rest.split('/').collect();
                    let unit_name = match parts.as_slice() {
                        [one] => one.trim_end_matches(".rs"),
                        [folder, "main.rs"] => folder,
                        _ => continue,
                    };
                    add(&mut rs, (*file).clone(), unit_name.to_owned(), kind);
                }
            }
            add(&mut rs, build, "build_script".to_owned(), UnitKind::Build);
        }
        // Library units first, so a file both a library and a binary declare is the library's.
        let mut order: Vec<usize> = (0..rs.units.len()).collect();
        order.sort_by_key(|i| (rs.units[*i].kind, rs.units[*i].root.clone()));
        for (i, unit) in rs.units.iter().enumerate() {
            if unit.kind == UnitKind::Lib {
                rs.by_crate
                    .entry(rs.packages[unit.package].lib_name.clone())
                    .or_default()
                    .push(i);
            }
        }
        for u in order {
            rs.walk(ctx, u);
        }
        rs
    }

    /// The `mod` tree of one crate root.
    fn walk(&mut self, ctx: &Ctx, unit: usize) {
        let root = self.units[unit].root.clone();
        let mut queue: VecDeque<(String, Vec<String>, String, bool)> = VecDeque::new();
        queue.push_back((root.clone(), Vec::new(), dir_of(&root).to_owned(), false));
        let mut seen: HashSet<String> = HashSet::new();
        while let Some((file, path, folder, cfg)) = queue.pop_front() {
            if !seen.insert(file.clone()) {
                continue;
            }
            self.locs.entry(file.clone()).or_insert_with(|| Loc {
                unit,
                path: path.clone(),
                folder: folder.clone(),
                cfg,
            });
            self.mods
                .entry((unit, path.join("::")))
                .or_insert_with(|| file.clone());
            let Some(source) = ctx.sources.get(&file) else {
                continue;
            };
            // Inline modules belong to their file.
            for def in &source.scan.defs {
                if def.kind == "mod"
                    && let Some(scope) = &def.local
                {
                    let mut inner = path.clone();
                    inner.extend(
                        scope
                            .split("::")
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned),
                    );
                    self.children
                        .entry((unit, inner.join("::")))
                        .or_default()
                        .insert(def.name.clone());
                    inner.push(def.name.clone());
                    self.mods
                        .entry((unit, inner.join("::")))
                        .or_insert_with(|| file.clone());
                }
            }
            for (i, spec) in source.scan.specs.iter().enumerate() {
                if spec.kind != Kind::Mod {
                    continue;
                }
                let scope: Vec<String> = spec
                    .scope
                    .split("::")
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect();
                let mut parent = path.clone();
                parent.extend(scope.iter().cloned());
                self.children
                    .entry((unit, parent.join("::")))
                    .or_default()
                    .insert(spec.spec.clone());
                let base = join(&folder, &scope.join("/"));
                let target = if !spec.extra.is_empty() {
                    let from = if scope.is_empty() {
                        dir_of(&file)
                    } else {
                        base.as_str()
                    };
                    join_relative(from, &spec.extra).filter(|p| ctx.sources.contains_key(p))
                } else {
                    [
                        join(&base, &format!("{}.rs", spec.spec)),
                        join(&base, &format!("{}/mod.rs", spec.spec)),
                    ]
                    .into_iter()
                    .find(|p| ctx.sources.contains_key(p))
                };
                self.mod_links
                    .entry((file.clone(), i))
                    .or_insert_with(|| target.clone());
                if let Some(target) = target {
                    let mut child = parent.clone();
                    child.push(spec.spec.clone());
                    let child_folder = if name_of(&target) == "mod.rs" {
                        dir_of(&target).to_owned()
                    } else {
                        join(dir_of(&target), stem(&target))
                    };
                    queue.push_back((target, child, child_folder, cfg || spec.cfg));
                }
            }
        }
    }

    /// The module folder of a Rust file: the file's folder for a crate root and `mod.rs`, else
    /// `<folder>/<stem>`.
    pub fn module_dir(&self, path: &str) -> String {
        let is_root = self.units.iter().any(|u| u.root == path);
        if is_root || name_of(path) == "mod.rs" {
            dir_of(path).to_owned()
        } else {
            join(dir_of(path), stem(path))
        }
    }

    /// The crate a name in `path` stands for: its package's own library and dependencies first,
    /// then the nearest library of that name in the workspace. `Some(None)` when the name is a
    /// crate's but not one whose files LEMON can point at.
    fn crate_of(&self, path: &str, name: &str) -> Option<Option<usize>> {
        let package = self
            .locs
            .get(path)
            .map(|l| self.units[l.unit].package)
            .or_else(|| {
                ancestors(path).find_map(|d| self.packages.iter().position(|p| p.dir == d))
            });
        let found = self
            .by_crate
            .get(name)
            .map(Vec::as_slice)
            .unwrap_or_default();
        if let Some(package) = package {
            if let Some(own) = found.iter().find(|u| self.units[**u].package == package) {
                return Some(Some(*own));
            }
            if let Some(dep) = self.packages[package].deps.get(name) {
                let Dep::Local(dir) = dep else {
                    return None;
                };
                return Some(self.units.iter().position(|u| {
                    u.kind == UnitKind::Lib && self.packages[u.package].dir == *dir
                }));
            }
        }
        if STD.contains(&name) {
            return None;
        }
        let near = |u: &usize| nearness(&self.packages[self.units[*u].package].dir, dir_of(path));
        let best = found.iter().map(near).max()?;
        let mut nearest = found.iter().filter(|u| near(u) == best);
        match (nearest.next(), nearest.next()) {
            (Some(one), None) => Some(Some(*one)),
            _ => Some(None),
        }
    }

    /// The path of a `use` whose first segment another `use` of the same module imports:
    /// `use crate::model as m; use m::Kind;` → `crate::model::Kind`.
    fn through(source: &super::Source, spec: &Spec, first: &str) -> Option<String> {
        let other = source.scan.specs.iter().find(|s| {
            s.kind == Kind::Use
                && s.scope == spec.scope
                && s.spec != spec.spec
                && s.names.first().is_some_and(|n| n.local == first)
        })?;
        let (_, rest) = spec.spec.split_once("::")?;
        Some(format!("{}::{rest}", other.spec))
    }

    /// The target of spec `index` of `path`, with the names it imports.
    pub fn resolve_at(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        index: usize,
        spec: &Spec,
    ) -> (Target, Vec<Name>) {
        if spec.kind == Kind::Mod {
            let target = self
                .mod_links
                .get(&(path.to_owned(), index))
                .cloned()
                .flatten()
                .map_or(Target::Unresolved, Target::File);
            return (target, vec![Name::whole(spec.spec.clone())]);
        }
        self.resolve(ctx, outside, path, spec, 0)
    }

    /// The target of a `use` or `extern crate` spec of `path`, with the names it imports.
    fn resolve(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        spec: &Spec,
        depth: u32,
    ) -> (Target, Vec<Name>) {
        if spec.kind == Kind::Mod {
            return (Target::Unresolved, Vec::new());
        }
        let mut segs: Vec<&str> = spec.spec.split("::").filter(|s| !s.is_empty()).collect();
        let glob = segs.last() == Some(&"*");
        if glob {
            segs.pop();
        }
        let local = spec
            .names
            .first()
            .map(|n| n.local.clone())
            .unwrap_or_default();
        let Some(first) = segs.first().copied() else {
            return (Target::Unresolved, Vec::new());
        };
        let loc = self.locs.get(path);
        let scope: Vec<String> = spec
            .scope
            .split("::")
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        let here = loc.map(|l| {
            let mut p = l.path.clone();
            p.extend(scope.iter().cloned());
            p
        });
        let known = self.crate_of(path, first);
        let (unit, start, rest): (usize, Vec<String>, &[&str]) = match (first, loc, &here) {
            ("crate", Some(l), _) => (l.unit, Vec::new(), &segs[1..]),
            ("self", Some(l), Some(h)) => (l.unit, h.clone(), &segs[1..]),
            ("super", Some(l), Some(h)) => {
                let n = segs.iter().take_while(|s| **s == "super").count();
                if n > h.len() {
                    return (Target::Unresolved, Vec::new());
                }
                (l.unit, h[..h.len() - n].to_vec(), &segs[n..])
            }
            (name, Some(l), Some(h))
                if self
                    .children
                    .get(&(l.unit, h.join("::")))
                    .is_some_and(|c| c.contains(name)) =>
            {
                (l.unit, h.clone(), &segs[..])
            }
            ("crate" | "self" | "super", _, _) => return (Target::Unresolved, Vec::new()),
            (_, _, _) if known.is_some() => match known.flatten() {
                Some(unit) => (unit, Vec::new(), &segs[1..]),
                None => return (Target::Unresolved, Vec::new()),
            },
            (name, Some(l), _)
                if self.packages[self.units[l.unit].package].from_root
                    && self
                        .children
                        .get(&(l.unit, String::new()))
                        .is_some_and(|c| c.contains(name)) =>
            {
                (l.unit, Vec::new(), &segs[..])
            }
            (name, _, _) if STD.contains(&name) => {
                return (
                    Target::External(format!("std:{name}")),
                    names(glob, &[], &local),
                );
            }
            (name, _, _) => {
                let declared = outside.declares(Group::Rust, path, name);
                if !declared && let Some(source) = ctx.sources.get(path) {
                    if depth < 4
                        && let Some(whole) = Rs::through(source, spec, name)
                    {
                        let mut spec = spec.clone();
                        spec.spec = whole;
                        return self.resolve(ctx, outside, path, &spec, depth + 1);
                    }
                    // `use Kind::A` of an enum of the file, or one a glob brings in: no crate.
                    let own = source.scan.defs.iter().any(|d| d.name == name);
                    if own || name.starts_with(|c: char| c.is_ascii_uppercase()) {
                        return (
                            Target::File(path.to_owned()),
                            names(glob, &segs[1..], &local),
                        );
                    }
                    if outside.in_workspace(Group::Rust, path, name) {
                        return (Target::Unresolved, Vec::new());
                    }
                }
                return (
                    Target::External(format!("crate:{name}")),
                    names(glob, &segs[1..], &local),
                );
            }
        };
        for k in (0..=rest.len()).rev() {
            let mut key = start.clone();
            key.extend(rest[..k].iter().map(|s| (*s).to_owned()));
            if let Some(file) = self.mods.get(&(unit, key.join("::"))) {
                return (Target::File(file.clone()), names(glob, &rest[k..], &local));
            }
        }
        (Target::Unresolved, Vec::new())
    }

    /// The library root of a crate name, for entry and command attribution.
    pub fn crate_root(&self, name: &str) -> Option<&str> {
        self.by_crate
            .get(name)
            .and_then(|u| u.first())
            .map(|u| self.units[*u].root.as_str())
    }
}

/// The names of a resolved `use`: a glob or a module is a whole-module import; otherwise the
/// first item after the module.
fn names(glob: bool, items: &[&str], local: &str) -> Vec<Name> {
    if glob {
        vec![Name::whole("")]
    } else if items.is_empty() {
        vec![Name::whole(local)]
    } else if items.len() == 1 {
        vec![Name::new(items[0], local)]
    } else {
        vec![Name::new(items[0], items[0])]
    }
}

/// The `[package]` name of a parsed `Cargo.toml`.
pub fn package_name(doc: &Value) -> Option<&str> {
    doc["package"]["name"].as_str()
}

#[cfg(test)]
mod tests {
    use super::super::testing::Tree;
    use super::*;

    /// F7: a workspace of two crates, `mod.rs` and `foo.rs` + `foo/`, `super::super::`,
    /// `#[path]`.
    #[test]
    fn f7_two_crates_mod_rs_foo_and_folder_super_super_and_path() {
        let tree = Tree::new(&[
            ("Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n"),
            (
                "crates/core/Cargo.toml",
                "[package]\nname = \"poly-core\"\n",
            ),
            (
                "crates/core/src/lib.rs",
                "pub mod money;\npub mod tax;\nmod net;\n#[path = \"platform/unix.rs\"]\nmod sys;\n#[cfg(test)]\nmod tests {\n    use super::*;\n}\npub use money::Cents;\n",
            ),
            ("crates/core/src/money.rs", "pub struct Cents;\n"),
            (
                "crates/core/src/tax.rs",
                "pub mod rates;\nuse crate::money::Cents;\n",
            ),
            (
                "crates/core/src/tax/rates.rs",
                "use super::super::money;\nuse super::*;\nuse crate::sys::now;\nuse self::inner::X;\nmod inner { pub struct X; }\n",
            ),
            (
                "crates/core/src/net/mod.rs",
                "mod http;\nuse std::io;\nuse serde::Serialize;\n",
            ),
            (
                "crates/core/src/net/http.rs",
                "use crate::net;\nuse super::super::tax::rates::{self, *};\n",
            ),
            ("crates/core/src/platform/unix.rs", "pub fn now() {}\n"),
            (
                "crates/cli/Cargo.toml",
                "[package]\nname = \"poly-cli\"\n[[bin]]\nname = \"poly\"\npath = \"src/main.rs\"\n",
            ),
            (
                "crates/cli/src/main.rs",
                "mod args;\nuse poly_core::tax::rates::Rate;\nuse poly_core::{money, net};\nuse args::Args;\nextern crate poly_core as core2;\nuse crate::missing::Thing;\n",
            ),
            ("crates/cli/src/args.rs", "pub struct Args;\n"),
            (
                "crates/cli/tests/run.rs",
                "use poly_cli as _;\nuse poly_core::money::Cents;\n",
            ),
        ]);
        let ctx = tree.ctx();
        let outside = Outside::new(&ctx);
        let rs = Rs::new(&ctx);
        let show = |path: &str| -> Vec<String> {
            let source = &tree.sources[path];
            source
                .scan
                .specs
                .iter()
                .enumerate()
                .map(|(i, spec)| {
                    let (target, names) = rs.resolve_at(&ctx, &outside, path, i, spec);
                    let names: Vec<String> = names
                        .iter()
                        .map(|n| {
                            if n.is_whole() {
                                format!("*{}", n.local)
                            } else {
                                n.name.clone()
                            }
                        })
                        .collect();
                    format!(
                        "{} -> {} [{}]",
                        spec.spec,
                        super::super::testing::show(&target),
                        names.join(",")
                    )
                })
                .collect()
        };
        assert_eq!(
            show("crates/core/src/lib.rs"),
            vec![
                "money -> crates/core/src/money.rs [*money]",
                "tax -> crates/core/src/tax.rs [*tax]",
                "net -> crates/core/src/net/mod.rs [*net]",
                "sys -> crates/core/src/platform/unix.rs [*sys]",
                "super::* -> crates/core/src/lib.rs [*]",
                "money::Cents -> crates/core/src/money.rs [Cents]",
            ]
        );
        assert_eq!(
            show("crates/core/src/tax/rates.rs"),
            vec![
                "super::super::money -> crates/core/src/money.rs [*money]",
                "super::* -> crates/core/src/tax.rs [*]",
                "crate::sys::now -> crates/core/src/platform/unix.rs [now]",
                "self::inner::X -> crates/core/src/tax/rates.rs [X]",
            ]
        );
        assert_eq!(
            show("crates/core/src/net/http.rs"),
            vec![
                "crate::net -> crates/core/src/net/mod.rs [*net]",
                "super::super::tax::rates -> crates/core/src/tax/rates.rs [*rates]",
                "super::super::tax::rates::* -> crates/core/src/tax/rates.rs [*]",
            ]
        );
        assert_eq!(
            show("crates/core/src/net/mod.rs"),
            vec![
                "http -> crates/core/src/net/http.rs [*http]",
                "std::io -> std:std [*io]",
                "serde::Serialize -> crate:serde [Serialize]",
            ]
        );
        assert_eq!(
            show("crates/cli/src/main.rs"),
            vec![
                "args -> crates/cli/src/args.rs [*args]",
                "poly_core::tax::rates::Rate -> crates/core/src/tax/rates.rs [Rate]",
                "poly_core::money -> crates/core/src/money.rs [*money]",
                "poly_core::net -> crates/core/src/net/mod.rs [*net]",
                "args::Args -> crates/cli/src/args.rs [Args]",
                "poly_core -> crates/core/src/lib.rs [*core2]",
                "crate::missing::Thing -> crates/cli/src/main.rs [missing]",
            ]
        );
        assert_eq!(
            rs.module_dir("crates/core/src/tax.rs"),
            "crates/core/src/tax"
        );
        assert_eq!(
            rs.module_dir("crates/core/src/net/mod.rs"),
            "crates/core/src/net"
        );
        assert_eq!(rs.module_dir("crates/core/src/lib.rs"), "crates/core/src");
        let kinds: Vec<(String, UnitKind)> =
            rs.units.iter().map(|u| (u.root.clone(), u.kind)).collect();
        assert!(kinds.contains(&("crates/cli/tests/run.rs".into(), UnitKind::Test)));
        assert!(kinds.contains(&("crates/cli/src/main.rs".into(), UnitKind::Bin)));
        assert!(rs.locs["crates/core/src/tax/rates.rs"].path == vec!["tax", "rates"]);
    }

    /// Dependencies: `workspace = true`, a renamed package, `[patch]`, a registry crate that a
    /// folder of the workspace is named like, and names that are no crates.
    #[test]
    fn dependency_tables_say_which_crate_a_name_is() {
        let tree = Tree::new(&[
            (
                "Cargo.toml",
                "[workspace]\nmembers = [\"*\"]\n[workspace.package]\nedition = \"2021\"\n[workspace.dependencies]\nshop-core = { path = \"core\" }\nlog = \"0.4\"\n[patch.crates-io]\nhttp-kit = { path = \"forks/http\" }\n",
            ),
            (
                "core/Cargo.toml",
                "[package]\nname = \"shop-core\"\nedition.workspace = true\n",
            ),
            ("core/src/lib.rs", "pub mod money;\n"),
            ("core/src/money.rs", "pub enum Kind { A }\n"),
            (
                "log/Cargo.toml",
                "[package]\nname = \"log\"\nedition = \"2021\"\n",
            ),
            ("log/src/lib.rs", ""),
            (
                "forks/http/Cargo.toml",
                "[package]\nname = \"http-kit\"\nedition = \"2021\"\n",
            ),
            ("forks/http/src/lib.rs", ""),
            (
                "app/Cargo.toml",
                "[package]\nname = \"app\"\nedition = { workspace = true }\n[dependencies]\nshop-core.workspace = true\nlog = { workspace = true }\nhttp-kit = \"1\"\ncore2 = { path = \"../core\", package = \"shop-core\" }\nlost = { path = \"../lost\" }\n[target.'cfg(unix)'.dependencies]\nnix = \"0.29\"\n",
            ),
            (
                "app/src/main.rs",
                "mod util;\nuse shop_core::money::Kind;\nuse Kind::A;\nuse log::info;\nuse http_kit::get;\nuse core2::money;\nuse money::Kind as K;\nuse lost::x;\nuse nix::y;\nuse app::run;\nuse util::z;\nenum Mine { B }\nuse Mine::B;\nuse Glob::C;\nuse helper::h;\n",
            ),
            ("app/src/lib.rs", ""),
            ("app/src/util.rs", ""),
            ("app/src/deep/helper.rs", ""),
        ]);
        assert_eq!(
            tree.links("app/src/main.rs"),
            vec![
                "util -> app/src/util.rs",
                "shop_core::money::Kind -> core/src/money.rs",
                "Kind::A -> core/src/money.rs",
                "log::info -> crate:log",
                "http_kit::get -> forks/http/src/lib.rs",
                "core2::money -> core/src/money.rs",
                "money::Kind -> core/src/money.rs",
                "lost::x -> ?",
                "nix::y -> crate:nix",
                "app::run -> app/src/lib.rs",
                "util::z -> app/src/util.rs",
                "Mine::B -> app/src/main.rs",
                "Glob::C -> app/src/main.rs",
                "helper::h -> ?",
            ]
        );
    }

    /// Edition 2015: `use` paths start at the crate root, in every module.
    #[test]
    fn edition_2015_paths_start_at_the_root() {
        let files = |edition: &'static str| {
            [
                ("Cargo.toml", edition),
                ("src/lib.rs", "pub mod money;\npub mod cart;\n"),
                ("src/money.rs", ""),
                ("src/cart.rs", "use money::Cents;\n"),
            ]
        };
        let old = Tree::new(&files("[package]\nname = \"x\"\n"));
        assert_eq!(
            old.links("src/cart.rs"),
            vec!["money::Cents -> src/money.rs"]
        );
        // Since 2018 that is a crate, and the only `money` here is a module: not placed.
        let new = Tree::new(&files("[package]\nname = \"x\"\nedition = \"2021\"\n"));
        assert_eq!(new.links("src/cart.rs"), vec!["money::Cents -> ?"]);
    }
}
