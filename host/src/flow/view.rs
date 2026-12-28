//! The graph shown (docs/extension.md sections 12.2 and 12.6): the visible nodes of a level after
//! expansion, the file edges aggregated onto them, their layers in flow order and the clusters of
//! a large workspace. Positions are the webview's; nothing here changes host state.
use super::{
    cluster::SMALLER,
    codes::Coded,
    files::name_of,
    layout,
    model::{Dest, Graph, id},
    resolve::Source,
    scan::{Kind, Lang},
    wire::{FindMatch, FlowCluster, FlowEdge, FlowNode, TestResult},
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// The levels of the toolbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Cluster,
    Folder,
    Module,
    File,
}

impl Level {
    pub fn parse(text: &str) -> Option<Level> {
        Some(match text {
            "cluster" => Level::Cluster,
            "folder" => Level::Folder,
            "module" => Level::Module,
            "file" => Level::File,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Level::Cluster => "cluster",
            Level::Folder => "folder",
            Level::Module => "module",
            Level::File => "file",
        }
    }
}

/// What the map asks for.
#[derive(Debug, Clone)]
pub struct Request {
    pub level: Level,
    /// IDs of the clusters, folders and modules the person opened.
    pub open: BTreeSet<String>,
    /// Show external nodes.
    pub external: bool,
    /// Keep edges made only of TypeScript `import type` and `export type`.
    pub type_only: bool,
}

/// What the journal adds: clusters that open by themselves and the newest test results.
#[derive(Debug, Clone, Default)]
pub struct Hints {
    /// Cluster node ID → why it opened by itself.
    pub opened: BTreeMap<String, Coded>,
    /// Test file → `passed`, `failed` or `not-run`.
    pub results: HashMap<String, &'static str>,
}

#[derive(Debug, Clone, Default)]
pub struct View {
    pub level: &'static str,
    pub nodes: Vec<FlowNode>,
    pub edges: Vec<FlowEdge>,
    pub entries: Vec<String>,
    pub layers: BTreeMap<String, usize>,
    pub clusters: Vec<FlowCluster>,
}

/// Entry kinds drawn above their cluster at cluster level, most telling first.
const PULLED: [&str; 12] = [
    "bin",
    "main",
    "module",
    "exports",
    "browser",
    "vite",
    "extension",
    "script",
    "convention",
    "go",
    "python",
    "shebang",
];
/// At most this many entry points are drawn above the clusters.
const MAX_PULLED: usize = 24;

#[derive(Debug, Clone, Default)]
struct Stats {
    files: usize,
    tests: usize,
    /// Its other files (README.md, package.json).
    others: usize,
    lines: u64,
    unresolved: usize,
    reached: bool,
    maybe: bool,
    langs: u8,
    entry: Option<String>,
    modules: BTreeSet<String>,
}

impl Stats {
    fn language(&self) -> Option<&'static str> {
        language(self.langs)
    }

    /// No file of it is reached over the drawn edges, and one may be over another.
    fn maybe_reached(&self) -> bool {
        self.maybe && !self.reached
    }
}

fn lang_bit(lang: Lang) -> u8 {
    1 << (lang as u8)
}

fn language(bits: u8) -> Option<&'static str> {
    if bits.count_ones() > 1 {
        return Some("mixed");
    }
    [Lang::Ts, Lang::Js, Lang::Python, Lang::Rust, Lang::Go]
        .into_iter()
        .find(|l| bits & lang_bit(*l) != 0)
        .map(Lang::as_str)
}

/// The folders of a container: a folder node, a cluster, or the smaller folders.
struct Containers<'g> {
    g: &'g Graph,
    clustered: bool,
}

impl Containers<'_> {
    fn of_folder(&self, folder: &str) -> String {
        match &self.g.clusters {
            Some(c) if self.clustered => c.node_of(folder),
            _ => id("d", folder),
        }
    }
}

/// Builds the graph shown for a request.
pub fn build(g: &Graph, req: &Request, hints: &Hints) -> View {
    let clustered = g.clusters.is_some();
    let level = match (req.level, clustered) {
        (Level::Cluster, false) => Level::Folder,
        (Level::Folder, true) => Level::Cluster,
        (l, _) => l,
    };
    let containers = Containers { g, clustered };
    let expanded = |cid: &str| -> bool {
        matches!(level, Level::Module | Level::File)
            || req.open.contains(cid)
            || hints.opened.contains_key(cid)
    };
    let explicit_modules = req.open.iter().any(|o| o.starts_with("m:"));
    let module_expanded = |mid: &str| -> bool {
        req.open.contains(mid) || (level == Level::File && !explicit_modules)
    };

    // Entry points drawn above their clusters.
    let mut pulled: BTreeSet<String> = BTreeSet::new();
    if level == Level::Cluster && clustered {
        let mut ranked: Vec<(usize, &String)> = g
            .entries
            .iter()
            .filter(|(path, _)| g.files.get(*path).is_some_and(|f| !f.test))
            .filter_map(|(path, e)| {
                PULLED
                    .iter()
                    .position(|k| *k == e.kind)
                    .map(|rank| (rank, path))
            })
            .collect();
        ranked.sort();
        pulled = ranked
            .into_iter()
            .take(MAX_PULLED)
            .map(|(_, p)| p.clone())
            .collect();
    }

    // Statistics per container, module and folder.
    let mut by_container: BTreeMap<String, Stats> = BTreeMap::new();
    let mut by_module: BTreeMap<String, Stats> = BTreeMap::new();
    let mut tests_of: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in g.files.values() {
        if f.test {
            tests_of
                .entry(f.folder.clone())
                .or_default()
                .push(f.path.clone());
            let c = by_container
                .entry(containers.of_folder(&f.folder))
                .or_default();
            c.tests += 1;
            continue;
        }
        if pulled.contains(&f.path) {
            continue;
        }
        let entry = g.entries.get(&f.path).map(|e| e.reason.clone());
        for stats in [
            by_container
                .entry(containers.of_folder(&f.folder))
                .or_default(),
            by_module.entry(f.module.clone()).or_default(),
        ] {
            stats.files += 1;
            stats.lines += u64::from(f.lines);
            stats.unresolved += f.unresolved.len();
            stats.reached |= g.reached.contains(&f.path);
            stats.maybe |= g.maybe_reached.contains(&f.path);
            stats.langs |= lang_bit(f.lang);
            if stats.entry.is_none() {
                stats.entry.clone_from(&entry);
            }
            stats.modules.insert(f.module.clone());
        }
    }

    for (folder, f) in g.folders.iter().filter(|(_, f)| !f.others.is_empty()) {
        by_container
            .entry(containers.of_folder(folder))
            .or_default()
            .others += f.others.len();
    }
    // What a cluster counts, open or closed: its sources, its tests and its other files, which its
    // closed box stands for and its open one shows in boxes of their own (F38). A folder has its
    // tests and other files beside it.
    let counted = |cid: &str| -> usize {
        by_container.get(cid).map_or(0, |s| {
            s.files + if clustered { s.tests + s.others } else { 0 }
        })
    };

    let mut nodes: Vec<FlowNode> = Vec::new();
    let mut box_children: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let empty = Stats::default();

    // Containers and their modules and files.
    let container_ids: BTreeSet<String> = if clustered {
        let c = g.clusters.as_ref().expect("clustered");
        let mut ids: BTreeSet<String> = (0..c.clusters.len()).map(|i| c.id(i)).collect();
        if !c.smaller.is_empty() {
            ids.insert(SMALLER.to_owned());
        }
        ids
    } else {
        g.folders.keys().map(|d| id("d", d)).collect()
    };
    let mut modules_of: BTreeMap<String, Vec<&String>> = BTreeMap::new();
    for (dir, m) in &g.modules {
        // One whose files all stand above their cluster has its boxes there.
        let above = !m.files.is_empty() && m.files.iter().all(|f| pulled.contains(f));
        if m.counts() && !above {
            modules_of
                .entry(containers.of_folder(&m.folder))
                .or_default()
                .push(dir);
        }
    }
    for cid in &container_ids {
        let stats = by_container.get(cid).unwrap_or(&empty);
        let open = expanded(cid);
        let modules = modules_of.get(cid).map_or(0, Vec::len);
        // A folder of only tests or other files has no box: its lane nodes stand for it.
        if !clustered && modules == 0 && stats.files == 0 {
            continue;
        }
        let (level_name, path, name, face) = if clustered {
            let c = g.clusters.as_ref().expect("clustered");
            if cid == SMALLER {
                let names: Vec<&str> = c.smaller.iter().take(3).map(|d| display(d)).collect();
                (
                    "cluster",
                    String::new(),
                    crate::coded::counted(
                        c.smaller.len() as i64,
                        "smaller folder",
                        "smaller folders",
                    ),
                    Some(names.join(", ")),
                )
            } else {
                let dir = model::dir_of_id(cid).to_owned();
                ("cluster", dir.clone(), display(&dir).to_owned(), None)
            }
        } else {
            let dir = model::dir_of_id(cid).to_owned();
            let name = g
                .folders
                .get(&dir)
                .map_or_else(|| display(&dir).to_owned(), |f| f.name.clone());
            ("folder", dir, name, None)
        };
        nodes.push(FlowNode {
            id: cid.clone(),
            level: level_name,
            path,
            name,
            language: stats.language(),
            entry: stats.entry.clone(),
            face,
            files: counted(cid),
            modules,
            lines: stats.lines,
            unresolved: stats.unresolved,
            maybe_reached: stats.maybe_reached(),
            parent: None,
            openable: modules > 0,
            open,
            tests: None,
        });
        if !open {
            continue;
        }
        for dir in modules_of.get(cid).into_iter().flatten() {
            let m = &g.modules[*dir];
            let mid = id("m", dir);
            let stats = by_module.get(*dir).unwrap_or(&empty);
            let open = module_expanded(&mid) && stats.files > 0;
            box_children
                .entry(cid.clone())
                .or_default()
                .push(mid.clone());
            nodes.push(FlowNode {
                id: mid.clone(),
                level: "module",
                path: (*dir).clone(),
                name: display(dir).to_owned(),
                language: stats.language(),
                entry: stats.entry.clone(),
                face: m.face.clone(),
                files: stats.files,
                modules: 0,
                lines: stats.lines,
                unresolved: stats.unresolved,
                maybe_reached: stats.maybe_reached(),
                parent: Some(cid.clone()),
                openable: stats.files > 0,
                open,
                tests: None,
            });
            if !open {
                continue;
            }
            for path in m.files.iter().filter(|p| !pulled.contains(*p)) {
                let f = &g.files[path];
                let fid = format!("f:{path}");
                box_children
                    .entry(mid.clone())
                    .or_default()
                    .push(fid.clone());
                nodes.push(file_node(g, f, Some(mid.clone())));
            }
        }
    }
    // Entry points above their clusters.
    for path in &pulled {
        let f = &g.files[path];
        nodes.push(file_node(g, f, Some(containers.of_folder(&f.folder))));
    }
    // The tests lane and other files: per folder, inside an opened cluster when clustered. Where
    // every folder with sources is a cluster there is no box of smaller folders, and the other
    // files outside the clusters stand on their own.
    let lane_visible = |folder: &str| -> Option<Option<String>> {
        let cid = containers.of_folder(folder);
        if clustered && container_ids.contains(&cid) {
            expanded(&cid).then_some(Some(cid))
        } else {
            Some(None)
        }
    };
    for (folder, tests) in &tests_of {
        let Some(parent) = lane_visible(folder) else {
            continue;
        };
        let mut langs = 0u8;
        let mut lines = 0u64;
        let mut unresolved = 0usize;
        for t in tests {
            let f = &g.files[t];
            langs |= lang_bit(f.lang);
            lines += u64::from(f.lines);
            unresolved += f.unresolved.len();
        }
        nodes.push(FlowNode {
            id: id("t", folder),
            level: "tests",
            path: folder.clone(),
            name: "test".to_owned(),
            language: language(langs),
            entry: None,
            face: None,
            files: tests.len(),
            modules: 0,
            lines,
            unresolved,
            maybe_reached: false,
            parent,
            openable: false,
            open: false,
            tests: Some(
                tests
                    .iter()
                    .map(|t| TestResult {
                        path: t.clone(),
                        result: hints.results.get(t).copied().unwrap_or("not-run"),
                    })
                    .collect(),
            ),
        });
    }
    for (folder, f) in &g.folders {
        if f.others.is_empty() {
            continue;
        }
        let Some(parent) = lane_visible(folder) else {
            continue;
        };
        let mut others = f.others.clone();
        others.sort_by_key(|p| {
            (
                !name_of(p).to_ascii_lowercase().starts_with("readme"),
                p.clone(),
            )
        });
        nodes.push(FlowNode {
            id: id("o", folder),
            level: "other",
            path: folder.clone(),
            name: "Other files".to_owned(),
            language: None,
            entry: None,
            face: others.first().cloned(),
            files: f.others.len(),
            modules: 0,
            lines: 0,
            unresolved: 0,
            maybe_reached: false,
            parent,
            openable: false,
            open: false,
            tests: None,
        });
    }

    // Edges.
    let visible_tests = |folder: &str| lane_visible(folder).is_some();
    let rep_file = |path: &str| -> Option<String> {
        if pulled.contains(path) {
            return Some(format!("f:{path}"));
        }
        let f = g.files.get(path)?;
        if f.test {
            return visible_tests(&f.folder).then(|| id("t", &f.folder));
        }
        let cid = containers.of_folder(&f.folder);
        if !expanded(&cid) {
            return Some(cid);
        }
        let mid = id("m", &f.module);
        if !module_expanded(&mid) {
            return Some(mid);
        }
        Some(format!("f:{path}"))
    };
    let rep_module = |dir: &str| -> Option<String> {
        let m = g.modules.get(dir)?;
        let cid = containers.of_folder(&m.folder);
        if !expanded(&cid) {
            return Some(cid);
        }
        Some(id("m", dir))
    };
    let mut agg: BTreeMap<(String, String), (u8, usize, bool, bool)> = BTreeMap::new();
    let mut externals: BTreeSet<String> = BTreeSet::new();
    let mut assets: BTreeSet<String> = BTreeSet::new();
    for e in &g.edges {
        if e.type_only && !req.type_only {
            continue;
        }
        let Some(from) = rep_file(&e.from) else {
            continue;
        };
        let to = match &e.to {
            Dest::File(p) => rep_file(p),
            Dest::Module(d) => rep_module(d),
            Dest::External(x) => req.external.then(|| {
                externals.insert(x.clone());
                format!("x:{x}")
            }),
            Dest::Asset(p) => (level == Level::File && from.starts_with("f:")).then(|| {
                assets.insert(p.clone());
                format!("f:{p}")
            }),
        };
        let Some(to) = to else { continue };
        if from == to {
            continue;
        }
        let slot = agg.entry((from, to)).or_insert((0, 0, true, true));
        slot.0 |= e.kinds;
        slot.1 += 1;
        slot.2 &= e.type_only;
        slot.3 &= e.cfg;
    }
    for x in externals {
        nodes.push(FlowNode {
            id: format!("x:{x}"),
            level: "external",
            path: x.clone(),
            name: x,
            language: None,
            entry: None,
            face: None,
            files: 0,
            modules: 0,
            lines: 0,
            unresolved: 0,
            maybe_reached: false,
            parent: None,
            openable: false,
            open: false,
            tests: None,
        });
    }
    for p in assets {
        nodes.push(FlowNode {
            id: format!("f:{p}"),
            level: "asset",
            path: p.clone(),
            name: name_of(&p).to_owned(),
            language: None,
            entry: None,
            face: None,
            files: 0,
            modules: 0,
            lines: 0,
            unresolved: 0,
            maybe_reached: false,
            parent: None,
            openable: false,
            open: false,
            tests: None,
        });
    }
    let edges: Vec<FlowEdge> = agg
        .into_iter()
        .map(|((from, to), (kinds, count, type_only, cfg))| FlowEdge {
            from,
            to,
            kinds: Kind::list(kinds),
            count,
            type_only,
            cfg,
        })
        .collect();
    nodes.sort_by(|a, b| a.id.cmp(&b.id));

    // Layers, without the open boxes and the lanes.
    let layered: BTreeSet<&str> = nodes
        .iter()
        .filter(|n| !n.open && n.level != "tests" && n.level != "other")
        .map(|n| n.id.as_str())
        .collect();
    let mut lay_edges: Vec<(String, String)> = Vec::new();
    for e in &edges {
        if !layered.contains(e.from.as_str()) {
            continue;
        }
        if layered.contains(e.to.as_str()) {
            lay_edges.push((e.from.clone(), e.to.clone()));
        } else if let Some(children) = box_children.get(&e.to) {
            for c in children.iter().filter(|c| layered.contains(c.as_str())) {
                lay_edges.push((e.from.clone(), c.clone()));
            }
        }
    }
    let lay_nodes: Vec<String> = layered.iter().map(|s| (*s).to_owned()).collect();
    let entry_nodes: BTreeSet<String> = nodes
        .iter()
        .filter(|n| layered.contains(n.id.as_str()) && n.entry.is_some())
        .map(|n| n.id.clone())
        .collect();
    let lay = layout::layout(&lay_nodes, &lay_edges, &entry_nodes);

    // Clusters.
    let mut clusters = Vec::new();
    if let Some(c) = &g.clusters {
        for i in 0..c.clusters.len() {
            let cid = c.id(i);
            clusters.push(FlowCluster {
                files: counted(&cid),
                modules: modules_of.get(&cid).map_or(0, Vec::len),
                opened: hints.opened.get(&cid).cloned(),
                node: cid,
            });
        }
        if !c.smaller.is_empty() {
            clusters.push(FlowCluster {
                node: SMALLER.to_owned(),
                files: counted(SMALLER),
                modules: modules_of.get(SMALLER).map_or(0, Vec::len),
                opened: hints.opened.get(SMALLER).cloned(),
            });
        }
    }
    View {
        level: level.as_str(),
        nodes,
        edges,
        entries: g.entries.keys().cloned().collect(),
        layers: lay.layers,
        clusters,
    }
}

use super::model;

/// The last segment of a folder path, or `(root)`.
fn display(dir: &str) -> &str {
    if dir.is_empty() {
        "(root)"
    } else {
        name_of(dir)
    }
}

pub fn file_node(g: &Graph, f: &model::FileNode, parent: Option<String>) -> FlowNode {
    FlowNode {
        id: format!("f:{}", f.path),
        level: "file",
        path: f.path.clone(),
        name: name_of(&f.path).to_owned(),
        language: Some(f.lang.as_str()),
        entry: g.entries.get(&f.path).map(|e| e.reason.clone()),
        face: None,
        files: 1,
        modules: 0,
        lines: u64::from(f.lines),
        unresolved: f.unresolved.len(),
        maybe_reached: g.maybe_reached.contains(&f.path),
        parent,
        openable: false,
        open: false,
        tests: None,
    }
}

/// `Find file or symbol`: file paths and `defs` names, best matches first. What a file defines whose
/// own name has the word comes after everything that has it itself, in the order of its lines.
pub fn find(
    g: &Graph,
    sources: &BTreeMap<String, Source>,
    query: &str,
    limit: usize,
) -> Vec<FindMatch> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let lower = q.to_lowercase();
    let mut found: Vec<(u8, u8, String, u32, FindMatch)> = Vec::new();
    let in_name = |path: &str| name_of(path).to_lowercase().contains(&lower);
    for path in g.files.keys() {
        let name = name_of(path).to_lowercase();
        let stem = name.split('.').next().unwrap_or("").to_owned();
        let score = if name == lower || stem == lower {
            0
        } else if name.starts_with(&lower) {
            1
        } else if path.to_lowercase().contains(&lower) {
            2
        } else {
            continue;
        };
        found.push((
            score,
            0,
            path.clone(),
            0,
            FindMatch {
                node: format!("f:{path}"),
                path: path.clone(),
                symbol: None,
                line: None,
            },
        ));
    }
    for (path, source) in sources {
        if !g.files.contains_key(path) {
            continue;
        }
        let mut seen: BTreeSet<(&str, u32)> = BTreeSet::new();
        for d in &source.scan.defs {
            if d.kind == "export" || d.name == "default" || !seen.insert((&d.name, d.line)) {
                continue;
            }
            let name = d.name.to_lowercase();
            let score = if d.name == q {
                0
            } else if name == lower {
                1
            } else if name.starts_with(&lower) {
                2
            } else if name.contains(&lower) {
                3
            } else if in_name(path) {
                4
            } else {
                continue;
            };
            found.push((
                score,
                1,
                path.clone(),
                d.line,
                FindMatch {
                    node: format!("f:{path}"),
                    path: path.clone(),
                    symbol: Some(d.name.clone()),
                    line: Some(d.line),
                },
            ));
        }
    }
    found.sort_by(|a, b| (a.0, a.1, &a.2, a.3).cmp(&(b.0, b.1, &b.2, b.3)));
    found.into_iter().take(limit).map(|f| f.4).collect()
}
