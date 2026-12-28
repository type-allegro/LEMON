//! Resolution of section 12.3: every spec of a file becomes a file, an asset, a module folder, an
//! external name, or nothing. Resolution is lookups in the listed file set and the configuration
//! files only; nothing on disk is opened except `extends` targets in `node_modules`.
pub mod built;
mod commands;
pub mod go;
pub mod js;
pub mod outside;
pub mod python;
pub mod rust;
pub mod tsconfig;

use super::{
    files::{dir_of, is_config},
    scan::{Kind, Lang, Name, Scan},
};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
};

/// One scanned source file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    pub lang: Lang,
    pub size: u64,
    pub mtime: i64,
    pub hash: String,
    pub scanned: i64,
    pub scan: Scan,
}

impl Source {
    pub fn new(path: &str, lang: Lang, bytes: &[u8]) -> Source {
        Source {
            lang,
            size: bytes.len() as u64,
            mtime: 0,
            hash: String::new(),
            scanned: 0,
            scan: super::scan::scan(lang, path, bytes),
        }
    }
}

/// Where a spec leads.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Target {
    /// A source file of the workspace.
    File(String),
    /// A file of the workspace that is not a source file (JSON, CSS): a leaf at file level.
    Asset(String),
    /// A folder: a Go package or a Python namespace package.
    Module(String),
    /// `npm:x`, `node:x`, `py:x`, `std:x`, `crate:x`, `go:x`.
    External(String),
    /// Nothing in the workspace, and not an external name: counted, never guessed.
    Unresolved,
}

/// A resolved spec: the spec's index in the scan, its target, and the names it imports from the
/// target.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    pub spec: usize,
    pub target: Target,
    pub names: Vec<Name>,
}

/// The inputs of resolution.
pub struct Ctx<'a> {
    pub root: &'a Path,
    pub sources: &'a BTreeMap<String, Source>,
    /// Every listed path that is not excluded, source or not.
    pub all: &'a HashSet<String>,
    /// Every folder that holds a listed path, `""` included.
    pub dirs: &'a HashSet<String>,
    /// The text of every listed configuration file.
    pub configs: &'a BTreeMap<String, String>,
}

impl Ctx<'_> {
    pub fn exists(&self, path: &str) -> bool {
        self.all.contains(path)
    }

    /// The text of a configuration file: listed, or read below the root for paths the listing
    /// leaves out (`node_modules`).
    pub fn config_text(&self, path: &str) -> Option<String> {
        if let Some(text) = self.configs.get(path) {
            return Some(text.clone());
        }
        if path.split('/').any(|p| p == "..") {
            return None;
        }
        let full = self.root.join(path);
        let meta = std::fs::metadata(&full).ok()?;
        if !meta.is_file() || meta.len() > 1 << 20 {
            return None;
        }
        std::fs::read_to_string(full).ok()
    }
}

/// Every folder that holds one of `paths`, `""` included.
pub fn folders<'a>(paths: impl Iterator<Item = &'a String>) -> HashSet<String> {
    let mut out = HashSet::new();
    out.insert(String::new());
    for path in paths {
        let mut dir = dir_of(path);
        while !dir.is_empty() && out.insert(dir.to_owned()) {
            dir = dir_of(dir);
        }
    }
    out
}

/// How near a folder is to the folder of an importer: by the folders they share, and a folder
/// above the importer before one beside it. Of several answers to one name the nearest counts.
pub fn nearness(dir: &str, from: &str) -> usize {
    let shared = dir
        .split('/')
        .zip(from.split('/'))
        .take_while(|(a, b)| a == b && !a.is_empty())
        .count();
    let above = dir.is_empty()
        || from
            .strip_prefix(dir)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    2 * shared + usize::from(above)
}

/// The lookup structures of every language for one file set.
pub struct Resolver {
    pub outside: outside::Outside,
    pub js: js::Js,
    /// What each of `js.packages` names, with its source (section 12.4).
    pub named: Vec<Vec<built::Named>>,
    pub py: python::Py,
    pub rs: rust::Rs,
    pub go: go::Go,
}

impl Resolver {
    pub fn new(ctx: &Ctx) -> Resolver {
        let outside = outside::Outside::new(ctx);
        let js = js::Js::new(ctx, &outside);
        Resolver {
            named: built::named(ctx, &js),
            js,
            py: python::Py::new(ctx, &outside),
            rs: rust::Rs::new(ctx),
            go: go::Go::new(ctx),
            outside,
        }
    }

    /// Whether new contents of the `changed` files move the imports of other files: which project
    /// a script file belongs to and where Python starts follow from what files import. The rest
    /// follows from the file set and the configuration files.
    pub fn moved(&self, ctx: &Ctx, changed: &[String]) -> bool {
        let any = |of: fn(Lang) -> bool| {
            changed
                .iter()
                .filter_map(|p| ctx.sources.get(p))
                .any(|s| of(s.lang))
        };
        self.js.follows
            && any(Lang::is_script)
            && js::Js::new(ctx, &self.outside).owners != self.js.owners
            || any(|l| l == Lang::Python) && self.py.learn(ctx, &self.outside) != self.py.learned
    }

    /// The links of one file. Specs that are computed dynamic imports get no link.
    pub fn resolve(&self, ctx: &Ctx, path: &str, source: &Source) -> Vec<Link> {
        let mut out = Vec::new();
        for (i, spec) in source.scan.specs.iter().enumerate() {
            if spec.unresolved {
                continue;
            }
            match source.lang {
                Lang::Ts | Lang::Js => {
                    let target = self
                        .js
                        .resolve(ctx, &self.outside, path, &spec.spec, spec.kind);
                    out.push(Link {
                        spec: i,
                        target,
                        names: spec.names.clone(),
                    });
                }
                Lang::Python => {
                    for (target, names) in self.py.resolve(ctx, &self.outside, path, spec) {
                        out.push(Link {
                            spec: i,
                            target,
                            names,
                        });
                    }
                }
                Lang::Rust => {
                    let (target, names) = self.rs.resolve_at(ctx, &self.outside, path, i, spec);
                    out.push(Link {
                        spec: i,
                        target,
                        names,
                    });
                }
                Lang::Go => out.push(Link {
                    spec: i,
                    target: self.go.resolve(&self.outside, path, &spec.spec),
                    names: spec.names.clone(),
                }),
            }
        }
        out
    }
}

/// Whether a spec kind belongs to a language (a guard for stored rows).
pub fn kind_fits(lang: Lang, kind: Kind) -> bool {
    match lang {
        Lang::Ts | Lang::Js => matches!(
            kind,
            Kind::Import | Kind::Require | Kind::Export | Kind::Dynamic
        ),
        Lang::Python => matches!(kind, Kind::Import | Kind::Dynamic),
        Lang::Rust => matches!(kind, Kind::Use | Kind::Mod),
        Lang::Go => kind == Kind::Go,
    }
}

/// The configuration files among the listed paths.
pub fn config_paths(all: &[String]) -> impl Iterator<Item = &String> {
    all.iter().filter(|p| is_config(p))
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use crate::flow::files::is_config;

    /// A synthetic workspace held in memory: `(path, text)` pairs.
    pub struct Tree {
        pub sources: BTreeMap<String, Source>,
        pub all: HashSet<String>,
        pub dirs: HashSet<String>,
        pub configs: BTreeMap<String, String>,
        pub root: std::path::PathBuf,
    }

    impl Tree {
        pub fn new(files: &[(&str, &str)]) -> Tree {
            let mut sources = BTreeMap::new();
            let mut configs = BTreeMap::new();
            let mut all = HashSet::new();
            for (path, text) in files {
                all.insert((*path).to_owned());
                if let Some(lang) = Lang::of(path) {
                    sources.insert((*path).to_owned(), Source::new(path, lang, text.as_bytes()));
                }
                if is_config(path) {
                    let text = if outside::is_lock(path) {
                        outside::lock_names(path, text)
                    } else {
                        (*text).to_owned()
                    };
                    configs.insert((*path).to_owned(), text);
                }
            }
            let dirs = folders(all.iter());
            Tree {
                sources,
                all,
                dirs,
                configs,
                root: std::path::PathBuf::from("/nonexistent-lemon-test-root"),
            }
        }

        pub fn ctx(&self) -> Ctx<'_> {
            Ctx {
                root: &self.root,
                sources: &self.sources,
                all: &self.all,
                dirs: &self.dirs,
                configs: &self.configs,
            }
        }

        /// `spec → target` for every link of `path`, as text.
        pub fn links(&self, path: &str) -> Vec<String> {
            let ctx = self.ctx();
            let resolver = Resolver::new(&ctx);
            let source = &self.sources[path];
            resolver
                .resolve(&ctx, path, source)
                .into_iter()
                .map(|l| format!("{} -> {}", source.scan.specs[l.spec].spec, show(&l.target)))
                .collect()
        }
    }

    pub fn show(target: &Target) -> String {
        match target {
            Target::File(p) => p.clone(),
            Target::Asset(p) => format!("asset:{p}"),
            Target::Module(p) => format!("{p}/"),
            Target::External(x) => x.clone(),
            Target::Unresolved => "?".to_owned(),
        }
    }
}
