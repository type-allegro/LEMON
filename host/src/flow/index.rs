//! The index of one workspace and its refresh (docs/extension.md section 12.5): list the files,
//! `stat` every source file, re-read only files whose size or modification time changed, skip
//! unchanged contents by SHA-256, resolve every spec again when the file set or a configuration
//! changed and only the re-scanned files' specs otherwise, then rebuild the graph and raise the
//! revision when the graph changed.
use super::{
    files::{self, MAX_SOURCE, is_config},
    model::{self, Graph},
    resolve::{
        Ctx, Link, Resolver, Source, folders,
        outside::{is_lock, lock_names},
    },
    scan::{self, Kind, Lang},
    store::{Meta, Store},
    text::jsonc,
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    hash::{DefaultHasher, Hash, Hasher},
    io::Read as _,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Instant, UNIX_EPOCH},
};

/// Files above this size are nodes without edges: they are not read.
const MAX_READ: u64 = 4 << 20;

/// Lock files are read up to this size; the index keeps only the names they declare.
const MAX_LOCK: u64 = 16 << 20;

/// Progress of a running index, readable without the index lock.
#[derive(Default)]
pub struct Progress {
    pub running: AtomicBool,
    pub done: AtomicUsize,
    pub total: AtomicUsize,
}

/// What a refresh did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Outcome {
    /// Source files added, removed or with new contents.
    pub changed: usize,
    pub revision_changed: bool,
    /// git has not listed the folder yet: nothing was read, and the index is as it was.
    pub waiting: bool,
    pub ms: u64,
}

pub struct Index {
    pub workspace: String,
    /// The folder relative to the workspace root, as the journal names trees: empty for the root,
    /// else a git worktree of the same repository (section 12.5).
    pub folder: String,
    pub root: PathBuf,
    pub revision: i64,
    digest: u64,
    /// When the last refresh finished (host clock, ms).
    pub generated: i64,
    pub refreshed: bool,
    pub sources: BTreeMap<String, Source>,
    others: Vec<String>,
    all: HashSet<String>,
    dirs: HashSet<String>,
    configs: BTreeMap<String, String>,
    stamps: BTreeMap<String, (u64, i64)>,
    globs: Vec<String>,
    pub lists: files::Lists,
    settings_stamp: Option<(u64, i64)>,
    links: HashMap<String, Vec<Link>>,
    resolver: Option<Resolver>,
    pub graph: Arc<Graph>,
    /// Files read from disk by refreshes, for tests.
    pub reads: u64,
}

fn stamp(meta: &std::fs::Metadata) -> (u64, i64) {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_nanos()).unwrap_or(i64::MAX));
    (meta.len(), mtime)
}

fn sha256(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// The `mod` structure of a Rust scan: changing it moves other files in the module tree.
fn rust_structure(source: &Source) -> Vec<(String, String, String)> {
    let mut out: Vec<(String, String, String)> = source
        .scan
        .specs
        .iter()
        .filter(|s| s.kind == Kind::Mod)
        .map(|s| (s.spec.clone(), s.scope.clone(), s.extra.clone()))
        .collect();
    out.extend(
        source
            .scan
            .defs
            .iter()
            .filter(|d| d.kind == "mod" && d.local.is_some())
            .map(|d| {
                (
                    d.name.clone(),
                    d.local.clone().unwrap_or_default(),
                    "{}".to_owned(),
                )
            }),
    );
    out
}

fn digest(g: &Graph) -> u64 {
    let mut h = DefaultHasher::new();
    g.files.hash(&mut h);
    g.modules.hash(&mut h);
    g.folders.hash(&mut h);
    g.edges.hash(&mut h);
    for (path, e) in &g.entries {
        (path, &e.kind, &e.reason, &e.name).hash(&mut h);
    }
    g.unplaced_entries.hash(&mut h);
    g.commands.hash(&mut h);
    if let Some(c) = &g.clusters {
        for cluster in &c.clusters {
            (&cluster.dir, &cluster.folders, cluster.files).hash(&mut h);
        }
        c.smaller.hash(&mut h);
    }
    g.others.hash(&mut h);
    g.excluded_patterns.hash(&mut h);
    g.excluded_files.hash(&mut h);
    g.total_sources.hash(&mut h);
    h.finish()
}

/// A source file git listed: its size and modification time, or `None` when it is not there or no
/// file.
type Seen = (String, Lang, Option<(u64, i64)>);

/// A file read from disk: its bytes and its size and modification time, or `None` when it could
/// not be read.
type Read = (String, Lang, Option<(Vec<u8>, (u64, i64))>);

/// From this many files on, the work on them is shared by threads.
const MANY: usize = 256;

/// `work` on every item, in the order of the items: on as many threads as the computer has, at
/// most 8, when there are many. Windows takes a fraction of a millisecond to open a file: one after
/// another, only to read their times, that was the longest part of a refresh of a large folder.
fn each<T: Send, R: Send>(items: Vec<T>, work: impl Fn(T) -> R + Sync) -> Vec<R> {
    if items.len() < MANY {
        return items.into_iter().map(work).collect();
    }
    let threads = std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .clamp(2, 8);
    let chunk = items.len().div_ceil(threads);
    let mut chunks: Vec<Vec<T>> = Vec::new();
    let mut items = items;
    while !items.is_empty() {
        let rest = items.split_off(chunk.min(items.len()));
        chunks.push(std::mem::replace(&mut items, rest));
    }
    let work = &work;
    std::thread::scope(|scope| {
        let handles: Vec<_> = chunks
            .into_iter()
            .map(|c| scope.spawn(move || c.into_iter().map(work).collect::<Vec<_>>()))
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    })
}

/// The size and modification time of every source file.
fn stat_all(root: &Path, items: Vec<(String, Lang)>) -> Vec<Seen> {
    each(items, |(path, lang)| {
        let found = std::fs::metadata(root.join(&path))
            .ok()
            .filter(std::fs::Metadata::is_file)
            .map(|meta| stamp(&meta));
        (path, lang, found)
    })
}

/// Reads files, with their size and modification time: both of the one time the file is opened.
fn read_all(root: &Path, items: Vec<(String, Lang)>, progress: Option<&Progress>) -> Vec<Read> {
    each(items, |(path, lang)| {
        let found = File::open(root.join(&path)).ok().and_then(|mut file| {
            let st = stamp(&file.metadata().ok()?);
            let mut bytes = Vec::new();
            if st.0 <= MAX_READ {
                bytes.reserve_exact(st.0 as usize);
                file.read_to_end(&mut bytes).ok()?;
            }
            Some((bytes, st))
        });
        if let Some(p) = progress {
            p.done.fetch_add(1, Ordering::Relaxed);
        }
        (path, lang, found)
    })
}

fn scan_all(items: Vec<(String, Lang, Vec<u8>)>) -> Vec<(String, Lang, String, scan::Scan)> {
    each(items, |(path, lang, bytes)| {
        let hash = sha256(&bytes);
        let s = scan::scan(lang, &path, &bytes);
        (path, lang, hash, s)
    })
}

impl Index {
    pub fn new(workspace: &str, root: &Path) -> Index {
        Index::new_in(workspace, "", root)
    }

    /// The index of one folder of a workspace: `root` is the folder on disk.
    pub fn new_in(workspace: &str, folder: &str, root: &Path) -> Index {
        Index {
            workspace: workspace.to_owned(),
            folder: folder.to_owned(),
            root: root.to_path_buf(),
            revision: 0,
            digest: 0,
            generated: 0,
            refreshed: false,
            sources: BTreeMap::new(),
            others: Vec::new(),
            all: HashSet::new(),
            dirs: HashSet::new(),
            configs: BTreeMap::new(),
            stamps: BTreeMap::new(),
            globs: Vec::new(),
            lists: files::Lists::default(),
            settings_stamp: None,
            links: HashMap::new(),
            resolver: None,
            graph: Arc::new(Graph::default()),
            reads: 0,
        }
    }

    /// The index as the store left it: scans, revision and digest, not yet refreshed.
    pub fn load(workspace: &str, root: &Path, store: &Store) -> Index {
        Index::load_in(workspace, "", root, store)
    }

    /// The index of one folder as the store left it.
    pub fn load_in(workspace: &str, folder: &str, root: &Path, store: &Store) -> Index {
        let mut index = Index::new_in(workspace, folder, root);
        if let Some((meta, sources)) = store.load(workspace, folder) {
            index.revision = meta.revision;
            index.digest = meta.digest;
            index.generated = meta.generated;
            index.sources = sources;
        }
        index
    }

    /// The lookups of the last refresh, `None` before the first.
    pub fn resolver(&self) -> Option<&Resolver> {
        self.resolver.as_ref()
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

    /// The person's exclusions: `lemon.map.exclude` of the workspace's `.vscode/settings.json`.
    pub fn globs(&self) -> &[String] {
        &self.globs
    }

    fn read_settings(&mut self) {
        let path = self.root.join(".vscode/settings.json");
        let st = std::fs::metadata(&path).ok().map(|m| stamp(&m));
        if st == self.settings_stamp {
            return;
        }
        self.settings_stamp = st;
        self.globs = st
            .and_then(|_| {
                self.reads += 1;
                std::fs::read_to_string(&path).ok()
            })
            .and_then(|t| jsonc(&t))
            .and_then(|v| v.get("lemon.map.exclude").cloned())
            .and_then(|v| {
                v.as_array().map(|a| {
                    a.iter()
                        .filter_map(|g| g.as_str().map(str::to_owned))
                        .filter(|g| !g.trim().is_empty())
                        .collect()
                })
            })
            .unwrap_or_default();
    }

    /// Brings the index up to date with the files.
    pub fn refresh(&mut self, store: &Store, now: i64, progress: Option<&Progress>) -> Outcome {
        let started = Instant::now();
        let old_globs = self.globs.clone();
        self.read_settings();
        let Some(listing) = files::list(&mut self.lists, &self.root, &self.globs) else {
            return Outcome {
                waiting: true,
                ms: started.elapsed().as_millis() as u64,
                ..Outcome::default()
            };
        };
        let mut source_paths: Vec<(String, Lang)> = Vec::new();
        let mut others: Vec<String> = Vec::new();
        for path in &listing.files {
            match Lang::of(path) {
                Some(lang) => source_paths.push((path.clone(), lang)),
                None => others.push(path.clone()),
            }
        }
        let total_sources = source_paths.len();
        source_paths.truncate(MAX_SOURCE);
        if let Some(p) = progress {
            p.total.store(source_paths.len(), Ordering::Relaxed);
            p.done.store(0, Ordering::Relaxed);
        }

        // Stat every source file; keep the ones whose size and time did not change.
        let mut old = std::mem::take(&mut self.sources);
        let mut kept: BTreeMap<String, Source> = BTreeMap::new();
        let mut to_read: Vec<(String, Lang)> = Vec::new();
        for (path, lang, st) in stat_all(&self.root, source_paths) {
            let Some(st) = st else { continue };
            match old.remove(&path) {
                Some(prev) if (prev.size, prev.mtime) == st && prev.lang == lang => {
                    if let Some(p) = progress {
                        p.done.fetch_add(1, Ordering::Relaxed);
                    }
                    kept.insert(path, prev);
                }
                Some(prev) => {
                    to_read.push((path.clone(), lang));
                    old.insert(path, prev);
                }
                None => to_read.push((path, lang)),
            }
        }
        let read = read_all(&self.root, to_read, progress);
        self.reads += read.iter().filter(|(_, _, f)| f.is_some()).count() as u64;
        let mut touched: Vec<String> = Vec::new();
        let mut changed: Vec<String> = Vec::new();
        let mut added = 0usize;
        let mut structure = false;
        let mut fresh: Vec<(String, Lang, Vec<u8>)> = Vec::new();
        let mut stamps_of: HashMap<String, (u64, i64)> = HashMap::new();
        for (path, lang, found) in read {
            let Some((bytes, st)) = found else { continue };
            stamps_of.insert(path.clone(), st);
            if let Some(prev) = old.get(&path)
                && prev.hash == sha256(&bytes)
                && prev.lang == lang
            {
                let mut prev = old.remove(&path).expect("present");
                prev.size = st.0;
                prev.mtime = st.1;
                touched.push(path.clone());
                kept.insert(path, prev);
                continue;
            }
            fresh.push((path, lang, bytes));
        }
        for (path, lang, hash, s) in scan_all(fresh) {
            let st = stamps_of[&path];
            let source = Source {
                lang,
                size: st.0,
                mtime: st.1,
                hash,
                scanned: now,
                scan: s,
            };
            match old.remove(&path) {
                Some(prev) => {
                    if lang == Lang::Rust && rust_structure(&prev) != rust_structure(&source) {
                        structure = true;
                    }
                }
                None => added += 1,
            }
            changed.push(path.clone());
            kept.insert(path, source);
        }
        let removed: Vec<String> = old.into_keys().collect();
        self.sources = kept;

        // Configuration files: re-read only when their size or time changed.
        let mut configs_changed = false;
        let mut configs_moved = 0usize;
        let mut next_configs = BTreeMap::new();
        let mut next_stamps = BTreeMap::new();
        // `setup.py` is a source file and a configuration.
        for path in listing.files.iter().filter(|p| is_config(p)) {
            let Ok(meta) = std::fs::metadata(self.root.join(path)) else {
                continue;
            };
            let st = stamp(&meta);
            if self.stamps.get(path) == Some(&st)
                && let Some(text) = self.configs.get(path)
            {
                next_configs.insert(path.clone(), text.clone());
            } else {
                self.reads += 1;
                let lock = is_lock(path);
                let text = if st.0 <= if lock { MAX_LOCK } else { MAX_READ } {
                    std::fs::read_to_string(self.root.join(path)).unwrap_or_default()
                } else {
                    String::new()
                };
                let text = if lock { lock_names(path, &text) } else { text };
                if self.configs.get(path) != Some(&text) {
                    configs_changed = true;
                    configs_moved += 1;
                }
                next_configs.insert(path.clone(), text);
            }
            next_stamps.insert(path.clone(), st);
        }
        let gone = self
            .configs
            .keys()
            .filter(|p| !next_configs.contains_key(*p))
            .count();
        if gone > 0 {
            configs_changed = true;
            configs_moved += gone;
        }
        self.configs = next_configs;
        self.stamps = next_stamps;

        let others_changed = others != self.others;
        let structural = self.resolver.is_none()
            || added > 0
            || !removed.is_empty()
            || configs_changed
            || structure
            || others_changed
            || self
                .resolver
                .as_ref()
                .is_some_and(|r| r.moved(&self.ctx(), &changed));
        if structural {
            self.others = others;
            self.all = self
                .sources
                .keys()
                .cloned()
                .chain(self.others.iter().cloned())
                .collect();
            self.dirs = folders(self.all.iter());
        }
        let resolved: Vec<(String, Vec<Link>)> = {
            if structural {
                self.resolver = Some(Resolver::new(&self.ctx()));
            }
            let ctx = self.ctx();
            let resolver = self.resolver.as_ref().expect("built above");
            let targets: Vec<&String> = if structural {
                self.sources.keys().collect()
            } else {
                changed.iter().collect()
            };
            targets
                .into_iter()
                .filter_map(|p| {
                    self.sources
                        .get(p)
                        .map(|s| (p.clone(), resolver.resolve(&ctx, p, s)))
                })
                .collect()
        };
        if structural {
            self.links.clear();
        }
        for path in &removed {
            self.links.remove(path);
        }
        self.links.extend(resolved);

        let excluded_moved = self.graph.excluded_files != listing.excluded
            || self.graph.excluded_patterns != listing.patterns
            || old_globs != self.globs
            || self.graph.total_sources != total_sources;
        let mut outcome = Outcome {
            // Configuration files the store does not keep are new after a load, not changed.
            changed: changed.len() + removed.len() + if self.refreshed { configs_moved } else { 0 },
            ..Outcome::default()
        };
        if structural || !changed.is_empty() || excluded_moved || !self.refreshed {
            let ctx = self.ctx();
            let graph = model::build(&model::Inputs {
                ctx: &ctx,
                resolver: self.resolver.as_ref().expect("built above"),
                links: &self.links,
                others: &self.others,
                excluded_patterns: &listing.patterns,
                excluded_files: listing.excluded,
                total_sources,
            });
            let d = digest(&graph);
            if d != self.digest {
                self.revision += 1;
                self.digest = d;
                outcome.revision_changed = true;
            }
            self.graph = Arc::new(graph);
        }
        self.generated = now;
        self.refreshed = true;
        let mut writes: Vec<(&str, &Source)> = Vec::new();
        for path in changed.iter().chain(touched.iter()) {
            if let Some(s) = self.sources.get(path) {
                writes.push((path.as_str(), s));
            }
        }
        store.save(
            &self.workspace,
            &self.folder,
            &writes,
            &removed,
            Meta {
                revision: self.revision,
                files: self.sources.len() as i64,
                generated: now,
                digest: self.digest,
            },
        );
        outcome.ms = started.elapsed().as_millis() as u64;
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::{ThreadId, current};

    /// Which thread took each item, and whether every item came back in its place.
    fn threads_of(count: usize) -> (HashSet<ThreadId>, bool) {
        let took = each((0..count).collect(), |i: usize| (i, current().id()));
        let in_order = took.iter().map(|(i, _)| *i).eq(0..count);
        (took.into_iter().map(|(_, id)| id).collect(), in_order)
    }

    #[test]
    fn many_files_are_shared_by_at_most_eight_threads_and_keep_their_order() {
        for count in [MANY, MANY + 1, 10_000] {
            let (threads, in_order) = threads_of(count);
            assert!((2..=8).contains(&threads.len()), "{count}: {threads:?}");
            assert!(in_order, "{count}");
        }
        let (threads, in_order) = threads_of(MANY - 1);
        assert_eq!(threads, HashSet::from([current().id()]));
        assert!(in_order);
        assert_eq!(threads_of(0), (HashSet::new(), true));
    }

    #[test]
    fn the_times_of_many_files_are_those_of_each_and_a_missing_one_or_a_folder_has_none() {
        let dir = tempfile::tempdir().unwrap();
        let name = |i: usize| (format!("f{i:03}.ts"), Lang::Ts);
        for i in 0..MANY + 40 {
            match i {
                7 => {}
                270 => std::fs::create_dir(dir.path().join(name(i).0)).unwrap(),
                _ => std::fs::write(dir.path().join(name(i).0), "x".repeat(i)).unwrap(),
            }
        }
        // More than MANY goes to threads; one at a time stays on this one.
        let wanted: Vec<_> = (0..MANY + 60)
            .flat_map(|i| stat_all(dir.path(), vec![name(i)]))
            .collect();
        assert_eq!(
            stat_all(dir.path(), (0..MANY + 60).map(name).collect()),
            wanted
        );
        assert_eq!(wanted[7].2, None, "not there");
        assert_eq!(wanted[270].2, None, "a folder");
        assert_eq!(wanted[MANY + 50].2, None, "not there");
        assert_eq!(wanted[290].2.unwrap().0, 290);
    }
}
