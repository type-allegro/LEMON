//! The resolved graph of a workspace (docs/extension.md section 12.2): files, modules, folders,
//! the tests lane, other files, file edges, entry points, commands people type and clusters. It is
//! rebuilt from the scans and links after every refresh that changed something.
use super::{
    cluster::{self, Clusters},
    entry::Entry,
    files::{MAX_SOURCE, dir_of, is_package_marker, is_test, join, name_of},
    resolve::{Ctx, Link, Resolver, Source, Target},
    scan::{Kind, Lang, Name},
    text::{jsonc, toml},
    unplaced::Unplaced,
    wire::UnplacedEntry,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FileNode {
    pub path: String,
    pub lang: Lang,
    pub module: String,
    pub folder: String,
    pub test: bool,
    pub lines: u32,
    /// Imports LEMON cannot follow: computed dynamic imports and specs that lead nowhere.
    pub unresolved: Vec<(u32, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Default)]
pub struct ModuleNode {
    pub dir: String,
    /// Source files that are not tests.
    pub files: Vec<String>,
    pub tests: Vec<String>,
    pub face: Option<String>,
    pub folder: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Default)]
pub struct FolderNode {
    pub dir: String,
    pub name: String,
    pub package: bool,
    pub modules: Vec<String>,
    pub tests: Vec<String>,
    pub others: Vec<String>,
}

/// Where a file edge ends.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Dest {
    File(String),
    Module(String),
    External(String),
    Asset(String),
}

/// One file edge: `from` uses `to`, with every spec between them folded in.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Edge {
    pub from: String,
    pub to: Dest,
    pub kinds: u8,
    pub type_only: bool,
    pub cfg: bool,
    /// Names imported from `to`.
    pub names: Vec<Name>,
    /// Names re-exported from `to` (`export … from`, `pub use`).
    pub reexports: Vec<Name>,
}

/// A command people type, attributed to the entry point that reaches it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Command {
    /// What a person types: `tool add`.
    pub name: String,
    pub entry: String,
    pub framework: String,
    /// Files and lines that register or handle it.
    pub places: Vec<(String, u32, u32)>,
    /// The function that handles it, in the file of the registration.
    pub handler: Option<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct Graph {
    pub files: BTreeMap<String, FileNode>,
    pub modules: BTreeMap<String, ModuleNode>,
    pub folders: BTreeMap<String, FolderNode>,
    pub edges: Vec<Edge>,
    /// Edge indexes by the file or module folder they lead to.
    pub importers: HashMap<Dest, Vec<usize>>,
    /// Edge indexes by the file they start from.
    pub outgoing: HashMap<String, Vec<usize>>,
    pub entries: BTreeMap<String, Entry>,
    /// The entry points a `package.json` names whose source is not in the index.
    pub unplaced_entries: Vec<UnplacedEntry>,
    pub commands: Vec<Command>,
    pub clusters: Option<Clusters>,
    /// Other files (not source files, not excluded).
    pub others: Vec<String>,
    pub excluded_patterns: Vec<String>,
    pub excluded_files: usize,
    /// Source files beyond the 50 000 the map shows.
    pub total_sources: usize,
    /// Rust: files reached only through `cfg` `mod` items.
    pub cfg_files: BTreeSet<String>,
    /// What the imports that are not drawn could name.
    pub unplaced: Unplaced,
    /// When there are such imports: the files an entry point reaches over the drawn edges, and
    /// those it could reach only through an import that is not drawn.
    pub reached: BTreeSet<String>,
    pub maybe_reached: BTreeSet<String>,
}

/// The ID of a node kind for a folder path: `m:src/`, `d:/`.
pub fn id(prefix: &str, dir: &str) -> String {
    if dir.is_empty() {
        format!("{prefix}:/")
    } else {
        format!("{prefix}:{dir}/")
    }
}

/// The folder path of a folder-like ID (`m:src/` → `src`, `d:/` → ``).
pub fn dir_of_id(id: &str) -> &str {
    let rest = id.get(2..).unwrap_or("");
    rest.strip_suffix('/').unwrap_or(rest)
}

/// The display name of a package root, from its manifest.
fn package_name(ctx: &Ctx, dir: &str) -> Option<String> {
    for (file, read) in [
        ("package.json", 0),
        ("Cargo.toml", 1),
        ("pyproject.toml", 2),
        ("go.mod", 3),
    ] {
        let Some(text) = ctx.configs.get(&join(dir, file)) else {
            continue;
        };
        let name = match read {
            0 => jsonc(text).and_then(|j| j.get("name")?.as_str().map(str::to_owned)),
            1 => toml(text)["package"]["name"].as_str().map(str::to_owned),
            2 => {
                let doc = toml(text);
                doc["project"]["name"]
                    .as_str()
                    .or(doc["tool"]["poetry"]["name"].as_str())
                    .map(str::to_owned)
            }
            _ => super::resolve::go::module_path(text)
                .map(|p| p.rsplit('/').next().unwrap_or(&p).to_owned()),
        };
        if name.is_some() {
            return name;
        }
    }
    None
}

/// The folder of a path's module folder (section 12.2): the nearest package root below the
/// workspace root, else its top-level folder, else the root. A package root at the workspace root
/// does not swallow the top-level folders (section 12.6 shows `tools, scripts, docs` of a
/// workspace with a root `package.json` as folders of their own).
pub fn folder_of(dir: &str, roots: &BTreeSet<String>) -> String {
    let mut d = dir;
    while !d.is_empty() {
        if roots.contains(d) {
            return d.to_owned();
        }
        d = dir_of(d);
    }
    dir.split('/').next().unwrap_or("").to_owned()
}

impl ModuleNode {
    /// Whether it is a module of the map: a folder with source files, or a package with none of its
    /// own. A folder of tests only has its box in the lane.
    pub fn counts(&self) -> bool {
        !self.files.is_empty() || self.tests.is_empty()
    }
}

impl Graph {
    /// The modules of the graph, as many as the map draws at the module level. The rail and the
    /// start page name them at every level (docs/extension.md section 12.6).
    pub fn total_modules(&self) -> usize {
        self.modules.values().filter(|m| m.counts()).count()
    }

    /// The files of the graph, source files and other files. The boxes of the map add up to it at
    /// every level (docs/extension.md section 12.6), and its head names it.
    pub fn total_files(&self) -> usize {
        self.files.len() + self.others.len()
    }

    /// The paths of the files that are no source, as many as there may be source files.
    pub fn named_others(&self) -> Vec<String> {
        let mut paths = self.others.clone();
        paths.sort();
        paths.truncate(MAX_SOURCE);
        paths
    }

    /// How many source files the folder has, when that is more than the graph holds.
    pub fn cut_from(&self) -> Option<usize> {
        Some(self.total_sources).filter(|&n| n > MAX_SOURCE)
    }
}

/// What a scan reports to the graph.
pub struct Inputs<'a> {
    pub ctx: &'a Ctx<'a>,
    pub resolver: &'a Resolver,
    pub links: &'a HashMap<String, Vec<Link>>,
    pub others: &'a [String],
    pub excluded_patterns: &'a [String],
    pub excluded_files: usize,
    pub total_sources: usize,
}

pub fn build(input: &Inputs) -> Graph {
    let ctx = input.ctx;
    let resolver = input.resolver;
    let mut g = Graph {
        others: input.others.to_vec(),
        excluded_patterns: input.excluded_patterns.to_vec(),
        excluded_files: input.excluded_files,
        total_sources: input.total_sources,
        ..Graph::default()
    };
    let roots: BTreeSet<String> = ctx
        .all
        .iter()
        .filter(|p| is_package_marker(name_of(p)))
        .map(|p| dir_of(p).to_owned())
        .filter(|d| !d.is_empty())
        .collect();
    let module_dir = |path: &str, source: &Source| -> String {
        match source.lang {
            Lang::Rust => resolver.rs.module_dir(path),
            _ => dir_of(path).to_owned(),
        }
    };
    // Files and modules.
    for (path, source) in ctx.sources {
        let module = module_dir(path, source);
        let folder = folder_of(&module, &roots);
        let test = is_test(path);
        let unresolved: Vec<(u32, String)> = source
            .scan
            .specs
            .iter()
            .filter(|s| s.unresolved)
            .map(|s| (s.line, s.spec.clone()))
            .collect();
        g.files.insert(
            path.clone(),
            FileNode {
                path: path.clone(),
                lang: source.lang,
                module: module.clone(),
                folder: folder.clone(),
                test,
                lines: source.scan.lines,
                unresolved,
            },
        );
        let m = g
            .modules
            .entry(module.clone())
            .or_insert_with(|| ModuleNode {
                dir: module.clone(),
                folder: folder.clone(),
                ..ModuleNode::default()
            });
        if test {
            m.tests.push(path.clone());
        } else {
            m.files.push(path.clone());
        }
    }
    // Edges.
    let mut index: HashMap<(String, Dest), usize> = HashMap::new();
    for (path, links) in input.links {
        let Some(source) = ctx.sources.get(path) else {
            continue;
        };
        if super::scan::is_declaration(path) {
            continue;
        }
        let own_module = g.files[path].module.clone();
        // A Go external test package (`package x_test`) imports the package of its own folder.
        let external_test = source.lang == Lang::Go
            && source
                .scan
                .flags
                .package
                .as_deref()
                .is_some_and(|p| p.ends_with("_test"));
        for link in links {
            let spec = &source.scan.specs[link.spec];
            let to = match &link.target {
                Target::File(p) if p == path => continue,
                Target::File(p) => Dest::File(p.clone()),
                Target::Module(d) if *d == own_module && !external_test => continue,
                Target::Module(d) => Dest::Module(d.clone()),
                Target::External(x) => Dest::External(x.clone()),
                Target::Asset(p) => Dest::Asset(p.clone()),
                Target::Unresolved => {
                    g.files
                        .get_mut(path)
                        .expect("a scanned file")
                        .unresolved
                        .push((spec.line, spec.spec.clone()));
                    continue;
                }
            };
            let reexport = spec.kind == Kind::Export || spec.public;
            let at = *index.entry((path.clone(), to.clone())).or_insert_with(|| {
                g.edges.push(Edge {
                    from: path.clone(),
                    to: to.clone(),
                    kinds: 0,
                    type_only: true,
                    cfg: true,
                    names: Vec::new(),
                    reexports: Vec::new(),
                });
                g.edges.len() - 1
            });
            let edge = &mut g.edges[at];
            edge.kinds |= spec.kind.bit();
            edge.type_only &= spec.type_only;
            edge.cfg &= spec.cfg;
            for name in &link.names {
                let list = if reexport {
                    &mut edge.reexports
                } else {
                    &mut edge.names
                };
                if !list.contains(name) {
                    list.push(name.clone());
                }
            }
        }
    }
    // Rust: an edge out of a file reached only through `cfg` modules is conditional too.
    for (path, loc) in &resolver.rs.locs {
        if loc.cfg {
            g.cfg_files.insert(path.clone());
        }
    }
    for edge in &mut g.edges {
        if g.cfg_files.contains(&edge.from) {
            edge.cfg = true;
        }
        edge.names
            .sort_by(|a, b| (&a.name, &a.local).cmp(&(&b.name, &b.local)));
        edge.reexports
            .sort_by(|a, b| (&a.name, &a.local).cmp(&(&b.name, &b.local)));
    }
    g.edges
        .sort_by(|a, b| (&a.from, &a.to).cmp(&(&b.from, &b.to)));
    for f in g.files.values_mut() {
        f.unresolved.sort();
        f.unresolved.dedup();
    }
    // Namespace folders and Go packages imported as modules have a module node.
    for edge in &g.edges {
        if let Dest::Module(d) = &edge.to
            && !g.modules.contains_key(d)
        {
            let folder = folder_of(d, &roots);
            g.modules.insert(
                d.clone(),
                ModuleNode {
                    dir: d.clone(),
                    folder,
                    ..ModuleNode::default()
                },
            );
        }
    }
    for (i, edge) in g.edges.iter().enumerate() {
        g.importers.entry(edge.to.clone()).or_default().push(i);
        g.outgoing.entry(edge.from.clone()).or_default().push(i);
    }
    // Faces.
    let unplaced = Unplaced::new(ctx, resolver, input.links);
    let mut entries = super::entry::detect(ctx, resolver);
    super::entry::started_by_name(resolver, &g, &unplaced, &mut entries);
    for m in g.modules.values_mut() {
        m.files.sort();
        m.tests.sort();
        m.face = face(m, &entries, resolver);
    }
    // Folders.
    for m in g.modules.values() {
        let f = g
            .folders
            .entry(m.folder.clone())
            .or_insert_with(|| FolderNode {
                dir: m.folder.clone(),
                ..FolderNode::default()
            });
        if !m.files.is_empty() || m.tests.is_empty() {
            f.modules.push(m.dir.clone());
        }
        f.tests.extend(m.tests.iter().cloned());
    }
    for path in input.others {
        let folder = folder_of(dir_of(path), &roots);
        g.folders
            .entry(folder.clone())
            .or_insert_with(|| FolderNode {
                dir: folder.clone(),
                ..FolderNode::default()
            })
            .others
            .push(path.clone());
    }
    let folder_dirs: Vec<String> = g.folders.keys().cloned().collect();
    for dir in folder_dirs {
        let package = roots.contains(&dir) || (dir.is_empty() && is_root_package(ctx));
        let name = package_name(ctx, &dir).unwrap_or_else(|| {
            if dir.is_empty() {
                "(root)".to_owned()
            } else {
                dir.clone()
            }
        });
        let f = g.folders.get_mut(&dir).expect("a folder");
        f.package = package;
        f.name = name;
        f.modules.sort();
        f.tests.sort();
        f.others.sort();
    }
    g.entries = entries;
    g.unplaced_entries = super::entry::unplaced(resolver);
    g.commands = commands(ctx, resolver, &g);
    g.unplaced = unplaced;
    if !g.unplaced.is_empty() {
        (g.reached, g.maybe_reached) = g.unplaced.reach(&g);
    }
    // Clusters.
    let module_count = g.modules.values().filter(|m| !m.files.is_empty()).count();
    if cluster::clustered(g.files.len(), module_count) {
        let mut sizes: BTreeMap<String, usize> = BTreeMap::new();
        for f in g.files.values() {
            *sizes.entry(f.folder.clone()).or_default() += 1;
        }
        // A folder of only other files has no box and joins no count; its node sits with the
        // smaller folders.
        g.clusters = Some(cluster::compute(&sizes));
    }
    g
}

fn is_root_package(ctx: &Ctx) -> bool {
    ctx.all
        .iter()
        .any(|p| !p.contains('/') && is_package_marker(p))
}

/// The face of a module: TypeScript and JavaScript `index.*` (or a package's entry), Python
/// `__init__.py`, the Rust module's own file; Go packages have none.
fn face(m: &ModuleNode, entries: &BTreeMap<String, Entry>, resolver: &Resolver) -> Option<String> {
    let files = &m.files;
    for ext in ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"] {
        let index = join(&m.dir, &format!("index.{ext}"));
        if files.contains(&index) {
            return Some(index);
        }
    }
    let init = join(&m.dir, "__init__.py");
    if files.contains(&init) {
        return Some(init);
    }
    let rust: Vec<&String> = files.iter().filter(|f| f.ends_with(".rs")).collect();
    if !rust.is_empty() {
        let roots: Vec<&&String> = rust
            .iter()
            .filter(|f| resolver.rs.units.iter().any(|u| u.root == ***f))
            .collect();
        if let Some(lib) = roots.iter().find(|f| f.ends_with("lib.rs")) {
            return Some((**lib).clone());
        }
        if let Some(first) = roots.first() {
            return Some((**first).clone());
        }
        let own = rust
            .iter()
            .find(|f| name_of(f) == "mod.rs" || resolver.rs.module_dir(f) == m.dir);
        return own.map(|f| (*f).clone());
    }
    let script_entry = files
        .iter()
        .find(|f| entries.contains_key(*f) && Lang::of(f).is_some_and(Lang::is_script));
    script_entry.cloned()
}

/// The commands people type, each with the entry that reaches it and its program name.
fn commands(ctx: &Ctx, resolver: &Resolver, g: &Graph) -> Vec<Command> {
    let mut arms: HashMap<String, Vec<(String, u32, u32)>> = HashMap::new();
    for (path, source) in ctx.sources {
        for cmd in &source.scan.commands {
            if cmd.framework == "arm" {
                for (a, b) in &cmd.ranges {
                    arms.entry(cmd.name.clone())
                        .or_default()
                        .push((path.clone(), *a, *b));
                }
            }
        }
    }
    let mut out = Vec::new();
    for (path, source) in ctx.sources {
        for cmd in &source.scan.commands {
            if cmd.framework == "arm" {
                continue;
            }
            let mut places: Vec<(String, u32, u32)> = cmd
                .ranges
                .iter()
                .map(|(a, b)| (path.clone(), *a, *b))
                .collect();
            let mut home = path.clone();
            if cmd.framework == "clap"
                && let Some(key) = &cmd.handler
                && let Some(found) = arms.get(key)
            {
                places.extend(found.iter().cloned());
                if let Some((file, _, _)) = found.first() {
                    home = file.clone();
                }
            }
            let entry = nearest_entry(g, &home).unwrap_or_else(|| home.clone());
            let program = program_name(ctx, resolver, g, &entry, path);
            let name = match program {
                Some(p) if p != cmd.name => format!("{p} {}", cmd.name),
                _ => cmd.name.clone(),
            };
            let handler = match cmd.framework.as_str() {
                "clap" => None,
                _ => cmd.handler.clone().map(|h| (path.clone(), h)),
            };
            out.push(Command {
                name,
                entry,
                framework: cmd.framework.clone(),
                places,
                handler,
            });
        }
    }
    out.sort_by(|a, b| (&a.entry, &a.name).cmp(&(&b.entry, &b.name)));
    out.dedup_by(|a, b| a.entry == b.entry && a.name == b.name);
    out
}

/// The entry point nearest to a file over reverse edges (the file itself when it is one).
pub fn nearest_entry(g: &Graph, path: &str) -> Option<String> {
    if g.entries.contains_key(path) {
        return Some(path.to_owned());
    }
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut queue: VecDeque<String> = VecDeque::new();
    queue.push_back(path.to_owned());
    seen.insert(path.to_owned());
    while let Some(current) = queue.pop_front() {
        let mut next: Vec<String> = Vec::new();
        let module = g.files.get(&current).map(|f| f.module.clone());
        let mut dests = vec![Dest::File(current.clone())];
        if let Some(m) = module {
            dests.push(Dest::Module(m));
        }
        for d in dests {
            for i in g.importers.get(&d).into_iter().flatten() {
                next.push(g.edges[*i].from.clone());
            }
        }
        next.sort();
        for n in next {
            if g.entries.contains_key(&n) && g.entries[&n].kind != "lib" {
                return Some(n);
            }
            if seen.insert(n.clone()) {
                queue.push_back(n);
            }
        }
    }
    None
}

/// The program a command belongs to: the parser's own name, else the entry's name (a `bin`
/// key, a script, a crate binary, a `cmd/` folder).
fn program_name(
    ctx: &Ctx,
    _resolver: &Resolver,
    g: &Graph,
    entry: &str,
    file: &str,
) -> Option<String> {
    for path in [file, entry] {
        if let Some(p) = ctx
            .sources
            .get(path)
            .and_then(|s| s.scan.flags.program.clone())
        {
            return Some(p);
        }
    }
    // Go: cobra's root command may sit in another file of the package.
    if let Some(module) = g.files.get(file).map(|f| f.module.clone())
        && let Some(m) = g.modules.get(&module)
    {
        for other in &m.files {
            if let Some(p) = ctx
                .sources
                .get(other)
                .and_then(|s| s.scan.flags.program.clone())
            {
                return Some(p);
            }
        }
    }
    g.entries.get(entry).and_then(|e| match e.kind.as_str() {
        "bin" | "go" => e.name.clone(),
        "python" if e.reason.starts_with("script") => e.name.clone(),
        _ => None,
    })
}
