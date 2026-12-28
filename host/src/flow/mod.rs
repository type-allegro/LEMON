//! Code flow (docs/extension.md section 12): hand-written scanners and resolvers for TS/JS,
//! Python, Rust and Go, the index of each workspace folder in `<root>/flow.sqlite` with its
//! incremental refresh, the graph shown at each level, the side panel of a node, Find and Impact.
//! A folder is the workspace root or one of its git worktrees (section 12.5, `folder::resolve`).
//!
//! The host holds one `Flow` and routes every `flow.*` method to `call_method`.
pub mod changed;
pub mod cluster;
pub mod codes;
pub mod entry;
pub mod files;
pub mod folder;
pub mod impact;
pub mod index;
pub mod layout;
pub mod live;
pub mod model;
pub mod node;
pub mod resolve;
pub mod scan;
pub mod store;
pub mod text;
pub mod unplaced;
pub mod uses;
pub mod view;
pub mod wire;

use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    changes::data::Scope,
    coded,
    coded::Coded,
    journal::Shared,
    rpc::call,
};
use index::{Index, Progress};
use live::checks::Checks;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock, PoisonError, Weak,
        atomic::{AtomicBool, AtomicI64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use store::Store;
use wire::{Excluded, FlowGraph, Indexing};

/// `flow.graph` refreshes first when the last refresh is older than this.
pub const STALE_MS: i64 = 5_000;
/// A refresh follows an `edit` or `command` event of the workspace after this quiet time.
pub const DEBOUNCE_MS: i64 = 500;
/// How often the background watcher looks at the journal.
const TICK: Duration = Duration::from_millis(100);
/// `flow.find` returns at most this many matches unless asked for fewer.
const FIND_LIMIT: usize = 50;

/// One folder of a workspace: its index and what the background work knows about it.
struct Space {
    workspace: String,
    /// The folder relative to the workspace root as the journal names trees, empty for the root.
    tree: String,
    root: PathBuf,
    index: Mutex<Index>,
    progress: Progress,
    /// A background cold index runs, or waits for git to list the folder.
    indexing: AtomicBool,
    /// A list of git that came after its limit waits for a refresh (`files::Lists`).
    listed: Arc<AtomicBool>,
    /// The newest `edit` or `command` seq the index has seen, and when it moved (ms).
    activity: AtomicI64,
    moved_at: AtomicI64,
}

impl Space {
    fn lock(&self) -> std::sync::MutexGuard<'_, Index> {
        self.index.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Inner {
    store: Store,
    /// By workspace and tree.
    spaces: Mutex<HashMap<(String, String), Arc<Space>>>,
    /// A journal handle of our own for background work, on the same file as the host's.
    journal: OnceLock<Arc<Shared>>,
    watcher: OnceLock<()>,
    /// What lists a checkout in place of git, and how long a refresh waits for it.
    lister: OnceLock<(files::Lister, Duration)>,
}

/// The code-flow indexes of a host. `Send + Sync`; each workspace folder has its own lock.
#[derive(Clone)]
pub struct Flow {
    inner: Arc<Inner>,
}

impl Flow {
    /// `state_root` is the host root: the index lives in `<state_root>/flow.sqlite`.
    pub fn new(state_root: &Path) -> Flow {
        Flow {
            inner: Arc::new(Inner {
                store: Store::open(state_root),
                spaces: Mutex::new(HashMap::new()),
                journal: OnceLock::new(),
                watcher: OnceLock::new(),
                lister: OnceLock::new(),
            }),
        }
    }

    /// Lists the checkouts opened from now on with `git` and not with the program, and waits
    /// `limit` for it: tests make a slow git of it.
    pub fn list_with(&self, git: files::Lister, limit: Duration) {
        let _ = self.inner.lister.set((git, limit));
    }
}

impl Flow {
    /// A flow index whose background work uses the host's own journal handle, so one process
    /// keeps one connection to the journal (no second writer to wait for).
    pub fn with_journal(state_root: &Path, journal: &Arc<Shared>) -> Flow {
        let flow = Flow::new(state_root);
        let _ = flow.inner.journal.set(Arc::clone(journal));
        flow
    }
}

fn clock() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn invalid(message: &str) -> crate::api::ApiError {
    fail(ErrorKind::Invalid, message)
}

fn not_found(said: Coded) -> crate::api::ApiError {
    refuse(ErrorKind::NotFound, said)
}

/// A workspace-relative path as the map spells it: `/` separators, no `..`, not absolute.
pub fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains('\0')
        && !path.contains(':')
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GraphParams {
    workspace: String,
    #[serde(default)]
    folder: Option<String>,
    level: String,
    #[serde(default)]
    open: Vec<String>,
    #[serde(default)]
    external: bool,
    #[serde(default)]
    type_only: Option<bool>,
    /// Names the files that are no source too: a list of all files shows them.
    #[serde(default)]
    others: bool,
    #[serde(default)]
    activity: Option<String>,
    /// The start of the person's day for `activity: "today"`; else this computer's midnight.
    #[serde(default)]
    today: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NodeParams {
    workspace: String,
    #[serde(default)]
    folder: Option<String>,
    node: String,
    /// As in `flow.graph`; a node's panel always holds the last 7 days.
    #[serde(default)]
    today: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FindParams {
    workspace: String,
    #[serde(default)]
    folder: Option<String>,
    query: String,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkspaceParams {
    workspace: String,
    #[serde(default)]
    folder: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImpactParams {
    workspace: String,
    #[serde(default)]
    folder: Option<String>,
    paths: Vec<String>,
    #[serde(default)]
    symbols: Option<Vec<String>>,
    #[serde(default)]
    level: Option<String>,
    #[serde(default)]
    depth: Option<usize>,
    /// Whose change it is (section 13.1); without it the newest episode's that changed the files.
    #[serde(default)]
    scope: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UsesParams {
    workspace: String,
    #[serde(default)]
    folder: Option<String>,
    paths: Vec<String>,
    /// Whose changes the uses are looked at for (section 13.1): each says whether it is one of them.
    #[serde(default)]
    scope: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UsesResult {
    revision: i64,
    uses: Vec<wire::FlowUse>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RefreshResult {
    revision: i64,
    changed: usize,
    ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusResult {
    revision: i64,
    /// The source files.
    files: usize,
    /// With the other files, as the map counts them (`FlowGraph::total_files`).
    total_files: usize,
    generated: i64,
    indexing: Option<Indexing>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FindResult {
    matches: Vec<wire::FindMatch>,
}

/// Every method of the code-flow index, sorted.
pub const METHODS: &[&str] = &[
    "flow.find",
    "flow.graph",
    "flow.impact",
    "flow.node",
    "flow.refresh",
    "flow.status",
    "flow.uses",
];

/// Runs one `flow.*` method. `now` is the host clock in Unix milliseconds.
pub fn call_method(
    flow: &Flow,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    match method {
        "flow.graph" => call(params, |q: GraphParams| flow.graph(journal, q, now)),
        "flow.node" => call(params, |q: NodeParams| flow.node(journal, q, now)),
        "flow.find" => call(params, |q: FindParams| flow.find(journal, q, now)),
        "flow.refresh" => call(params, |q: WorkspaceParams| flow.refresh(journal, q, now)),
        "flow.status" => call(params, |q: WorkspaceParams| flow.status(journal, q)),
        "flow.impact" => call(params, |q: ImpactParams| flow.impact(journal, q, now)),
        "flow.uses" => call(params, |q: UsesParams| flow.uses(journal, q, now)),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}

/// Whether a refresh is due before answering, and how to answer while a cold index runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Want {
    /// Refresh now, whatever the age.
    Refresh,
    /// Refresh when stale; start a cold index in the background instead of waiting for it.
    Fresh,
    /// Wait for the index, refreshing when stale.
    Wait,
}

impl Flow {
    /// The space of a workspace ID and folder, both re-validated on every request: the workspace
    /// against the journal, the folder against the workspace root's git common directory.
    fn space(
        &self,
        journal: &Shared,
        workspace: &str,
        folder: Option<&str>,
    ) -> ApiResult<Arc<Space>> {
        if workspace.is_empty() || workspace.len() > 200 {
            return Err(invalid("workspace is not a workspace ID."));
        }
        let root = PathBuf::from(live::root_of(journal, workspace)?);
        if !root.is_absolute() || !root.is_dir() {
            return Err(folder::missing());
        }
        let folder = folder::resolve(&root, folder)?;
        // Background work reads the journal through a connection of its own, on the host's
        // journal file; a journal that has no file (in memory) gets no background reads.
        if journal.root().join(crate::journal::FILE).is_file() {
            let _ = self
                .inner
                .journal
                .get_or_init(|| Arc::new(Shared::open(journal.root())));
        }
        let key = (workspace.to_owned(), folder.tree.clone());
        let mut spaces = self
            .inner
            .spaces
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(s) = spaces.get(&key)
            && s.root == folder.root
        {
            return Ok(s.clone());
        }
        let mut index = Index::load_in(workspace, &folder.tree, &folder.root, &self.inner.store);
        if let Some((git, limit)) = self.inner.lister.get() {
            index.lists = files::Lists::new(git.clone(), *limit);
        }
        let space = Arc::new(Space {
            workspace: workspace.to_owned(),
            tree: folder.tree,
            root: folder.root,
            listed: index.lists.answered.clone(),
            index: Mutex::new(index),
            progress: Progress::default(),
            indexing: AtomicBool::new(false),
            activity: AtomicI64::new(-1),
            moved_at: AtomicI64::new(0),
        });
        spaces.insert(key, space.clone());
        drop(spaces);
        self.start_watcher();
        Ok(space)
    }

    /// Brings a space up to date as `want` asks. Returns whether the index is usable now.
    fn ensure(
        &self,
        journal: &Shared,
        space: &Arc<Space>,
        want: Want,
        now: i64,
    ) -> ApiResult<bool> {
        if space.indexing.load(Ordering::Acquire) && want == Want::Fresh {
            return Ok(false);
        }
        let activity = live::activity_seq(journal, &space.workspace, &space.tree).unwrap_or(0);
        let mut index = space.lock();
        let cold = !index.refreshed && index.sources.is_empty();
        if cold && want == Want::Fresh {
            drop(index);
            self.start_cold(space, now);
            return Ok(false);
        }
        let seen = space.activity.load(Ordering::Acquire);
        let due = want == Want::Refresh
            || !index.refreshed
            || now - index.generated > STALE_MS
            || (seen >= 0 && activity != seen);
        if due {
            space.progress.running.store(true, Ordering::Release);
            let outcome = index.refresh(&self.inner.store, now, Some(&space.progress));
            if outcome.waiting {
                drop(index);
                self.start_cold(space, now);
                return match want {
                    Want::Wait => Err(not_found(codes::folder_reading().into())),
                    _ => Ok(false),
                };
            }
            space.progress.running.store(false, Ordering::Release);
            space.activity.store(activity, Ordering::Release);
            if outcome.revision_changed {
                // Never hold the index lock across the journal's write transaction.
                let revision = index.revision;
                drop(index);
                let _ = live::bump(journal, &space.workspace, revision);
            }
        } else if seen < 0 {
            space.activity.store(activity, Ordering::Release);
        }
        Ok(true)
    }

    /// A cold index runs in the background, once git has listed the folder; the map shows its
    /// progress meanwhile.
    fn start_cold(&self, space: &Arc<Space>, now: i64) {
        if space.indexing.swap(true, Ordering::AcqRel) {
            return;
        }
        space.progress.running.store(true, Ordering::Release);
        let inner = Arc::downgrade(&self.inner);
        let space = space.clone();
        std::thread::spawn(move || {
            let (journal, activity, outcome, revision) = loop {
                let Some(inner) = inner.upgrade() else {
                    space.indexing.store(false, Ordering::Release);
                    return;
                };
                let journal = inner.journal.get().cloned();
                let activity = journal
                    .as_ref()
                    .and_then(|j| live::activity_seq(j, &space.workspace, &space.tree).ok())
                    .unwrap_or(0);
                let mut index = space.lock();
                let outcome = index.refresh(&inner.store, now.max(clock()), Some(&space.progress));
                if !outcome.waiting {
                    break (journal, activity, outcome, index.revision);
                }
                drop(index);
                drop(inner);
                std::thread::sleep(TICK);
            };
            space.activity.store(activity, Ordering::Release);
            space.progress.running.store(false, Ordering::Release);
            space.indexing.store(false, Ordering::Release);
            if outcome.revision_changed
                && let Some(j) = journal
            {
                let _ = live::bump(&j, &space.workspace, revision);
            }
        });
    }

    /// One background thread per host: a refresh after an `edit` or `command` event of an
    /// open workspace, once the journal was quiet for `DEBOUNCE_MS`, and one when git answered
    /// after the refresh that asked.
    fn start_watcher(&self) {
        let mut started = false;
        self.inner.watcher.get_or_init(|| {
            started = true;
        });
        if !started {
            return;
        }
        let weak: Weak<Inner> = Arc::downgrade(&self.inner);
        std::thread::spawn(move || {
            // The journal's global seq: while it stays and no refresh waits for its quiet time,
            // nothing was recorded and the spaces are not read.
            let mut last = -1;
            loop {
                std::thread::sleep(TICK);
                let Some(inner) = weak.upgrade() else { return };
                let Some(journal) = inner.journal.get().cloned() else {
                    continue;
                };
                let spaces: Vec<Arc<Space>> = inner
                    .spaces
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .values()
                    .cloned()
                    .collect();
                let seq = live::journal_seq(&journal).unwrap_or(-1);
                let waiting = spaces.iter().any(|s| {
                    s.moved_at.load(Ordering::Acquire) != 0 || s.listed.load(Ordering::Acquire)
                });
                if seq == last && seq >= 0 && !waiting {
                    continue;
                }
                last = seq;
                for space in spaces {
                    watch_one(&inner, &journal, &space);
                }
            }
        });
    }

    fn graph(&self, journal: &Shared, q: GraphParams, now: i64) -> ApiResult<FlowGraph> {
        let level = view::Level::parse(&q.level)
            .ok_or_else(|| invalid("level must be cluster, folder, module or file."))?;
        let from = live::window(journal, q.activity.as_deref(), now, q.today)?;
        if q.open.len() > 10_000 || q.open.iter().any(|o| o.len() > 4200) {
            return Err(invalid("open lists too many nodes."));
        }
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        let ready = self.ensure(journal, &space, Want::Fresh, now)?;
        let indexing = space
            .progress
            .running
            .load(Ordering::Acquire)
            .then(|| Indexing {
                done: space.progress.done.load(Ordering::Relaxed),
                total: space.progress.total.load(Ordering::Relaxed),
            });
        if !ready {
            return Ok(FlowGraph {
                revision: 0,
                level: level.as_str(),
                nodes: Vec::new(),
                edges: Vec::new(),
                entries: Vec::new(),
                unplaced_entries: Vec::new(),
                layers: Default::default(),
                clusters: Vec::new(),
                others: None,
                excluded: Excluded {
                    patterns: Vec::new(),
                    files: 0,
                },
                total_files: 0,
                total_modules: 0,
                total_sources: None,
                indexing: indexing.or(Some(Indexing { done: 0, total: 0 })),
                read: 0,
                checks: None,
            });
        }
        let index = space.lock();
        let g = index.graph.clone();
        let (revision, read) = (index.revision, index.generated);
        drop(index);
        let live = live::read(journal, &q.workspace, &space.tree, now)?;
        let checks = Checks::new(&g, &live, &space.root.to_string_lossy());
        let hints = hints(&g, &live, &checks, from);
        let req = view::Request {
            level,
            open: q.open.into_iter().collect(),
            external: q.external,
            type_only: q.type_only.unwrap_or(true),
        };
        let v = view::build(&g, &req, &hints);
        let said = checks.answer(&v.nodes, &v.edges, from);
        Ok(FlowGraph {
            revision,
            level: v.level,
            nodes: v.nodes,
            edges: v.edges,
            entries: v.entries,
            unplaced_entries: g.unplaced_entries.clone(),
            layers: v.layers,
            clusters: v.clusters,
            others: q.others.then(|| g.named_others()),
            excluded: Excluded {
                patterns: g.excluded_patterns.clone(),
                files: g.excluded_files,
            },
            total_files: g.total_files(),
            total_modules: g.total_modules(),
            total_sources: g.cut_from(),
            indexing,
            read,
            checks: Some(said),
        })
    }

    fn node(&self, journal: &Shared, q: NodeParams, now: i64) -> ApiResult<node::NodeResult> {
        if q.node.len() < 3 || q.node.len() > 4200 {
            return Err(invalid("node is not a map node ID."));
        }
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        self.ensure(journal, &space, Want::Wait, now)?;
        let index = space.lock();
        let from = live::window(journal, Some("week"), now, q.today)?;
        let live = live::read(journal, &q.workspace, &space.tree, now)?;
        let g = index.graph.clone();
        let checks = Checks::new(&g, &live, &space.root.to_string_lossy());
        let hints = hints(&g, &live, &checks, from);
        let imp = impact::Journal {
            checks: Some(&checks),
            decisions: live.decisions.clone(),
            ..impact::Journal::default()
        };
        let inputs = impact::Inputs {
            graph: &g,
            sources: &index.sources,
            resolver: index.resolver(),
        };
        node::build(
            &g,
            &inputs,
            journal,
            &q.workspace,
            &space.tree,
            from,
            &q.node,
            &live,
            &checks,
            &hints,
            &imp,
            now,
        )?
        .ok_or_else(|| {
            not_found(coded!(
                "flow.refused.noNode",
                json!({}),
                "The map has no such node."
            ))
        })
    }

    fn find(&self, journal: &Shared, q: FindParams, now: i64) -> ApiResult<FindResult> {
        if q.query.len() > 500 {
            return Err(refuse(
                ErrorKind::Invalid,
                coded!(
                    "flow.refused.queryTooLong",
                    json!({}),
                    "The search text is too long."
                ),
            ));
        }
        let limit = q.limit.unwrap_or(FIND_LIMIT).clamp(1, 500);
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        self.ensure(journal, &space, Want::Wait, now)?;
        let index = space.lock();
        Ok(FindResult {
            matches: view::find(&index.graph, &index.sources, &q.query, limit),
        })
    }

    fn refresh(&self, journal: &Shared, q: WorkspaceParams, now: i64) -> ApiResult<RefreshResult> {
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        let activity = live::activity_seq(journal, &space.workspace, &space.tree).unwrap_or(0);
        let mut index = space.lock();
        space.progress.running.store(true, Ordering::Release);
        let outcome = index.refresh(&self.inner.store, now, Some(&space.progress));
        let revision = index.revision;
        drop(index);
        if outcome.waiting {
            self.start_cold(&space, now);
        } else {
            space.progress.running.store(false, Ordering::Release);
            space.activity.store(activity, Ordering::Release);
        }
        if outcome.revision_changed {
            let _ = live::bump(journal, &space.workspace, revision);
        }
        Ok(RefreshResult {
            revision,
            changed: outcome.changed,
            ms: outcome.ms,
        })
    }

    fn status(&self, journal: &Shared, q: WorkspaceParams) -> ApiResult<StatusResult> {
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        let indexing = space
            .progress
            .running
            .load(Ordering::Acquire)
            .then(|| Indexing {
                done: space.progress.done.load(Ordering::Relaxed),
                total: space.progress.total.load(Ordering::Relaxed),
            });
        match space.index.try_lock() {
            Ok(index) => Ok(StatusResult {
                revision: index.revision,
                files: index.graph.files.len(),
                total_files: index.graph.total_files(),
                generated: index.generated,
                indexing,
            }),
            Err(_) => Ok(StatusResult {
                revision: 0,
                files: 0,
                total_files: 0,
                generated: 0,
                indexing: indexing.or(Some(Indexing { done: 0, total: 0 })),
            }),
        }
    }

    fn uses(&self, journal: &Shared, q: UsesParams, now: i64) -> ApiResult<UsesResult> {
        check_paths(&q.paths)?;
        let scope = q.scope.as_ref().map(Scope::parse).transpose()?;
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        self.ensure(journal, &space, Want::Wait, now)?;
        let index = space.lock();
        let inputs = impact::Inputs {
            graph: &index.graph,
            sources: &index.sources,
            resolver: index.resolver(),
        };
        let mut found = uses::uses(&inputs, &q.paths);
        if let Some(scope) = scope {
            let ends = found.iter().flat_map(|u| [&u.what.from, &u.what.to]);
            let paths: BTreeSet<String> = ends.cloned().collect();
            let files = changed::Files {
                workspace: &q.workspace,
                tree: &space.tree,
                root: &space.root,
                sources: &index.sources,
                paths: &paths.into_iter().collect::<Vec<_>>(),
            };
            uses::mark(&mut found, &changed::touched(journal, &files, &scope)?);
        }
        Ok(UsesResult {
            revision: index.revision,
            uses: found.into_iter().map(|u| u.what).collect(),
        })
    }

    fn impact(&self, journal: &Shared, q: ImpactParams, now: i64) -> ApiResult<wire::FlowImpact> {
        check_paths(&q.paths)?;
        let symbols = q.symbols.unwrap_or_default();
        if symbols.len() > 100 || symbols.iter().any(|s| s.is_empty() || s.len() > 200) {
            return Err(invalid("symbols must be 1 to 100 names."));
        }
        let level = match q.level.as_deref() {
            None => None,
            Some(l) => Some(
                impact::Level::parse(l)
                    .ok_or_else(|| invalid("level must be symbol, file or module."))?,
            ),
        };
        let depth = q.depth.unwrap_or(impact::DEFAULT_DEPTH);
        if depth == 0 || depth > impact::MAX_DEPTH {
            return Err(invalid("depth must be 1 to 50."));
        }
        let scope = q.scope.as_ref().map(Scope::parse).transpose()?;
        let space = self.space(journal, &q.workspace, q.folder.as_deref())?;
        self.ensure(journal, &space, Want::Wait, now)?;
        let index = space.lock();
        if !q.paths.iter().any(|p| index.graph.files.contains_key(p)) {
            return Err(not_found(coded!(
                "flow.refused.noSource",
                json!({}),
                "None of the paths is a source file of the map."
            )));
        }
        let (workspace, tree) = (q.workspace.as_str(), space.tree.as_str());
        let live = live::read(journal, workspace, tree, now)?;
        let checks = Checks::new(&index.graph, &live, &space.root.to_string_lossy());
        let history = live::history(journal, workspace, tree, &q.paths)?;
        let scope = scope.or_else(|| match history.episodes.first() {
            Some(episode) => Some(Scope::Episode(*episode)),
            // Edits of a session that nobody has asked for anything yet.
            None => history.edited.then(|| Scope::Paths(q.paths.clone())),
        });
        let files = changed::Files {
            workspace,
            tree,
            root: &space.root,
            sources: &index.sources,
            paths: &q.paths,
        };
        let changed = changed::changed(journal, &files, scope.as_ref())?;
        let imp = impact::Journal {
            changed_by: live::changed_by(journal, workspace, tree, &q.paths, &history.episodes)?,
            episodes: history.episodes,
            checks: Some(&checks),
            decisions: live.decisions.clone(),
        };
        let inputs = impact::Inputs {
            graph: &index.graph,
            sources: &index.sources,
            resolver: index.resolver(),
        };
        Ok(impact::impact(
            &inputs,
            &impact::Request {
                paths: q.paths,
                symbols,
                level,
                depth,
                changed: Some(changed),
            },
            &imp,
        ))
    }
}

/// Refuses a list of files that is empty or too long, and a name that leads out of the workspace.
fn check_paths(paths: &[String]) -> ApiResult<()> {
    if paths.is_empty() || paths.len() > 1000 {
        return Err(invalid("paths must name 1 to 1000 files."));
    }
    if let Some(bad) = paths.iter().find(|p| !valid_path(p)) {
        let shown: String = bad.chars().take(80).collect();
        return Err(invalid(&format!("{shown} is not a workspace path.")));
    }
    Ok(())
}

/// The background refresh of one workspace folder after journal activity in its tree.
fn watch_one(inner: &Inner, journal: &Shared, space: &Space) {
    if space.indexing.load(Ordering::Acquire) {
        return;
    }
    let Ok(activity) = live::activity_seq(journal, &space.workspace, &space.tree) else {
        return;
    };
    let now = clock();
    if !space.listed.load(Ordering::Acquire) {
        let seen = space.activity.load(Ordering::Acquire);
        if seen < 0 || activity == seen {
            space.moved_at.store(0, Ordering::Release);
            return;
        }
        let moved = space.moved_at.load(Ordering::Acquire);
        if moved == 0 {
            space.moved_at.store(now, Ordering::Release);
            return;
        }
        if now - moved < DEBOUNCE_MS {
            return;
        }
    }
    let Ok(mut index) = space.index.try_lock() else {
        return;
    };
    // Another event during the quiet time starts it again.
    space.moved_at.store(0, Ordering::Release);
    space.progress.running.store(true, Ordering::Release);
    let outcome = index.refresh(&inner.store, now, Some(&space.progress));
    space.progress.running.store(false, Ordering::Release);
    space.activity.store(activity, Ordering::Release);
    let revision = index.revision;
    drop(index);
    if outcome.revision_changed {
        let _ = live::bump(journal, &space.workspace, revision);
    }
}

/// What the journal adds to the graph: clusters that open by themselves and the test results since
/// `from`.
fn hints(g: &model::Graph, live: &live::Live, checks: &Checks, from: i64) -> view::Hints {
    let mut out = view::Hints {
        results: checks.results(from),
        ..view::Hints::default()
    };
    if let Some(c) = &g.clusters {
        for path in checks.failed_at(from) {
            if let Some(f) = g.files.get(path) {
                out.opened
                    .entry(c.node_of(&f.folder))
                    .or_insert_with(codes::cluster_opened_check);
            }
        }
        for t in live.editing.iter().chain(live.reading.iter()) {
            if let Some(f) = g.files.get(&t.path) {
                out.opened
                    .insert(c.node_of(&f.folder), codes::cluster_opened_agent());
            }
        }
    }
    out
}
