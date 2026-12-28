//! `journal.map`: the Project Map of docs/extension.md section 6.2. The workspace is grouped into
//! areas, and each area says what happened in it. Read only: nothing here writes the journal.
use super::{
    Journal, internal,
    model::{Decision, Episode},
    paths,
    rows::{self, DECISION_COLUMNS, ENDED_AFTER, Ep, decision_row},
};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    background,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock, Mutex, PoisonError, mpsc},
    time::{Duration, UNIX_EPOCH},
};

/// The activity windows a client may ask for: an hour, a day, a week, 30 days.
pub const WINDOWS: [i64; 4] = [3_600_000, 86_400_000, 604_800_000, 2_592_000_000];
/// `now` and `readBy` look this far back.
const RECENT: i64 = 10 * 60 * 1000;
/// An area splits while it holds more than this share of all files (percent) ...
const SPLIT_SHARE: usize = 40;
/// ... and more than this many files ...
const SPLIT_FILES: usize = 20;
/// ... and has at least this many subfolders.
const SPLIT_FOLDERS: usize = 2;
/// Folder levels an area may be: the top-level folder is level 1.
const MAX_DEPTH: usize = 4;
/// More areas than this are merged into `~other`.
const MAX_AREAS: usize = 30;
const MAX_LINKS: usize = 60;
const MAX_EPISODES: usize = 5;
const OTHER: &str = "~other";
/// Most time `git ls-files` may take.
const GIT_LIMIT: Duration = Duration::from_secs(20);

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MapParams {
    pub workspace: String,
    pub window_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Activity {
    pub actor: String,
    pub edits: i64,
    pub reads: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Now {
    pub episode: i64,
    pub actor: String,
    pub path: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapArea {
    pub id: String,
    pub name: String,
    pub files: usize,
    pub last_change: Option<i64>,
    pub activity: Vec<Activity>,
    pub now: Option<Now>,
    pub read_by: Vec<i64>,
    pub decisions: Vec<i64>,
    pub assumptions: Vec<i64>,
    pub episodes: Vec<i64>,
    pub verification: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MapLink {
    pub a: String,
    pub b: String,
    pub episodes: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Map {
    pub areas: Vec<MapArea>,
    pub links: Vec<MapLink>,
    pub episodes: Vec<Episode>,
    pub decisions: Vec<Decision>,
    pub generated: i64,
}

// --- the files ----------------------------------------------------------------------------------

struct CachedFiles {
    key: String,
    files: Arc<Vec<String>>,
}

static FILES: LazyLock<Mutex<HashMap<PathBuf, CachedFiles>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
/// How often the file list of a root was read from git, for tests.
static READS: LazyLock<Mutex<HashMap<PathBuf, usize>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// How many times the tracked files of `root` were read from git. A call of `journal.map` reads
/// them again only when `HEAD` or the index changed.
#[doc(hidden)]
pub fn file_list_reads(root: &Path) -> usize {
    let reads = READS.lock().unwrap_or_else(PoisonError::into_inner);
    reads.get(root).copied().unwrap_or(0)
}

fn stamp(path: &Path) -> String {
    match std::fs::metadata(path) {
        Ok(meta) => {
            let nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            format!("{}:{nanos}", meta.len())
        }
        Err(_) => "-".to_owned(),
    }
}

/// What changes when `HEAD` or the index does: the text of `HEAD`, the branch it names and the
/// index file.
fn git_key(root: &Path) -> Option<String> {
    let dotgit = root.join(".git");
    if !dotgit.is_dir() {
        return None;
    }
    let head = std::fs::read_to_string(dotgit.join("HEAD")).unwrap_or_default();
    let head = head.trim();
    let branch = head
        .strip_prefix("ref:")
        .map(|name| stamp(&dotgit.join(name.trim())))
        .unwrap_or_default();
    Some(format!(
        "{head}|{branch}|{}|{}",
        stamp(&dotgit.join("packed-refs")),
        stamp(&dotgit.join("index"))
    ))
}

/// `git ls-files -z` of the main checkout. `None` when git cannot answer.
fn git_files(root: &Path) -> Option<Vec<String>> {
    let mut child = background::command("git")
        .arg("-C")
        .arg(root)
        .args(["ls-files", "-z"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = send.send(out.read_to_end(&mut bytes).ok().map(|_| bytes));
    });
    let Ok(Some(bytes)) = receive.recv_timeout(GIT_LIMIT) else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    if !child.wait().ok()?.success() {
        return None;
    }
    Some(
        bytes
            .split(|b| *b == 0)
            .filter(|name| !name.is_empty())
            .filter_map(|name| String::from_utf8(name.to_vec()).ok())
            .collect(),
    )
}

/// The tracked files of the main checkout, read again only when `HEAD` or the index changed.
fn tracked(root: &Path) -> Arc<Vec<String>> {
    let Some(key) = git_key(root) else {
        return Arc::new(Vec::new());
    };
    {
        let cache = FILES.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(have) = cache.get(root).filter(|have| have.key == key) {
            return have.files.clone();
        }
    }
    *READS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(root.to_path_buf())
        .or_default() += 1;
    let files = Arc::new(git_files(root).unwrap_or_default());
    let mut cache = FILES.lock().unwrap_or_else(PoisonError::into_inner);
    cache.insert(
        root.to_path_buf(),
        CachedFiles {
            key,
            files: files.clone(),
        },
    );
    files
}

// --- the areas ----------------------------------------------------------------------------------

struct AreaDef {
    id: String,
    name: String,
    files: usize,
}

struct Plan {
    /// Sorted by id.
    areas: Vec<AreaDef>,
    index: HashMap<String, usize>,
    other: Option<usize>,
}

struct Group<'a> {
    id: String,
    top: bool,
    paths: Vec<&'a str>,
}

fn depth(id: &str) -> usize {
    if id.is_empty() {
        0
    } else {
        id.matches('/').count() + 1
    }
}

fn last_name(id: &str) -> &str {
    id.rsplit('/').next().unwrap_or(id)
}

/// The folder below `group` that `path` is in, `None` for a file directly in `group`.
fn child_of<'a>(group: &str, path: &'a str) -> Option<&'a str> {
    let rest = if group.is_empty() {
        path
    } else {
        path.get(group.len() + 1..)?
    };
    rest.split_once('/').map(|(folder, _)| folder)
}

fn split(group: Group<'_>) -> Vec<Group<'_>> {
    let mut by: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    let mut top: Vec<&str> = Vec::new();
    for path in group.paths {
        match child_of(&group.id, path) {
            Some(folder) => by
                .entry(format!("{}/{folder}", group.id))
                .or_default()
                .push(path),
            None => top.push(path),
        }
    }
    let mut out = Vec::new();
    if !top.is_empty() {
        out.push(Group {
            id: group.id,
            top: true,
            paths: top,
        });
    }
    out.extend(by.into_iter().map(|(id, paths)| Group {
        id,
        top: false,
        paths,
    }));
    out
}

fn splits(group: &Group<'_>, total: usize) -> bool {
    if group.id.is_empty()
        || group.top
        || depth(&group.id) >= MAX_DEPTH
        || group.paths.len() <= SPLIT_FILES
        || group.paths.len() * 100 <= SPLIT_SHARE * total
    {
        return false;
    }
    let folders: HashSet<&str> = group
        .paths
        .iter()
        .filter_map(|path| child_of(&group.id, path))
        .collect();
    folders.len() >= SPLIT_FOLDERS
}

/// The areas of a file list (section 6.2).
fn plan(files: &[String]) -> Plan {
    let total = files.len();
    let mut by: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    for path in files {
        let top = path.split_once('/').map_or("", |(folder, _)| folder);
        by.entry(top.to_owned()).or_default().push(path);
    }
    let mut groups: Vec<Group<'_>> = by
        .into_iter()
        .map(|(id, paths)| Group {
            id,
            top: false,
            paths,
        })
        .collect();
    while let Some(at) = groups.iter().position(|g| splits(g, total)) {
        let group = groups.swap_remove(at);
        groups.extend(split(group));
    }
    let mut defs: Vec<AreaDef> = groups
        .iter()
        .map(|g| AreaDef {
            id: g.id.clone(),
            name: match (g.id.as_str(), g.top) {
                ("", _) => "(root)".to_owned(),
                (id, true) => format!("{} (top)", last_name(id)),
                (id, false) => last_name(id).to_owned(),
            },
            files: g.paths.len(),
        })
        .collect();
    if defs.len() > MAX_AREAS {
        defs.sort_by(|a, b| b.files.cmp(&a.files).then_with(|| a.id.cmp(&b.id)));
        let rest = defs.split_off(MAX_AREAS - 1);
        defs.push(AreaDef {
            id: OTHER.to_owned(),
            name: "Other".to_owned(),
            files: rest.iter().map(|d| d.files).sum(),
        });
    }
    defs.sort_by(|a, b| a.id.cmp(&b.id));
    let index: HashMap<String, usize> = defs
        .iter()
        .enumerate()
        .map(|(i, d)| (d.id.clone(), i))
        .collect();
    let other = index.get(OTHER).copied();
    Plan {
        areas: defs,
        index,
        other,
    }
}

impl Plan {
    /// The deepest area whose folder holds `path`.
    fn locate(&self, path: &str) -> Option<usize> {
        let Some((folder, _)) = path.rsplit_once('/') else {
            return self.index.get("").copied().or(self.other);
        };
        let mut folder = folder;
        loop {
            if let Some(at) = self.index.get(folder) {
                return Some(*at);
            }
            match folder.rsplit_once('/') {
                Some((parent, _)) => folder = parent,
                None => return self.other,
            }
        }
    }
}

/// `locate` with a memory, for a path that comes up many times.
struct Locator<'a> {
    plan: &'a Plan,
    seen: HashMap<String, Option<usize>>,
}

impl Locator<'_> {
    fn area(&mut self, path: &str) -> Option<usize> {
        if let Some(found) = self.seen.get(path) {
            return *found;
        }
        let found = if paths::valid_relative(path) {
            self.plan.locate(path)
        } else {
            None
        };
        self.seen.insert(path.to_owned(), found);
        found
    }
}

// --- the events ---------------------------------------------------------------------------------

#[derive(Deserialize)]
struct Files<'a>(#[serde(borrow)] Vec<Cow<'a, str>>);

#[derive(Default)]
struct Acc {
    activity: BTreeMap<String, (i64, i64)>,
    now: Option<(i64, i64, i64, String, String)>,
    read_by: BTreeSet<i64>,
    episodes: HashSet<i64>,
    last_change: Option<i64>,
    decisions: BTreeSet<i64>,
    assumptions: BTreeSet<i64>,
}

fn running(ep: &Ep, now: i64) -> bool {
    ep.state == "running" && !ep.held && now.saturating_sub(ep.updated) < ENDED_AFTER
}

impl Journal {
    /// The Project Map of a workspace for an activity window.
    pub fn map(&self, workspace: &str, window_ms: i64, now: i64) -> ApiResult<Map> {
        if !WINDOWS.contains(&window_ms) {
            return Err(fail(
                ErrorKind::Invalid,
                "windowMs must be 3600000, 86400000, 604800000 or 2592000000.",
            ));
        }
        let c = self.db();
        let ws = rows::workspace(c, workspace)
            .map_err(internal)?
            .ok_or_else(|| fail(ErrorKind::NotFound, "This project is not in the records."))?;
        let root = Path::new(&ws.root);

        // The files: tracked in the main checkout, plus every path with a stored version.
        let mut all: Vec<String> = tracked(root).as_ref().clone();
        {
            let mut stmt = c
                .prepare_cached("SELECT DISTINCT path FROM versions WHERE workspace=?1")
                .map_err(internal)?;
            let found = stmt
                .query_map([workspace], |r| r.get::<_, String>(0))
                .map_err(internal)?;
            for path in found {
                let path = path.map_err(internal)?;
                if paths::valid_relative(&path) {
                    all.push(path);
                }
            }
        }
        all.sort_unstable();
        all.dedup();
        let plan = plan(&all);
        let mut at = Locator {
            plan: &plan,
            seen: HashMap::new(),
        };

        let episodes = rows::eps(c, "WHERE workspace=?1", [workspace]).map_err(internal)?;
        let by_id: HashMap<i64, &Ep> = episodes.iter().map(|e| (e.id, e)).collect();
        let live: HashSet<i64> = episodes
            .iter()
            .filter(|e| running(e, now))
            .map(|e| e.id)
            .collect();

        let low = now.saturating_sub(window_ms);
        let recent = now.saturating_sub(RECENT);
        let mut acc: Vec<Acc> = plan.areas.iter().map(|_| Acc::default()).collect();
        // The areas each episode edited in the window, for the links.
        let mut edited: HashMap<i64, BTreeSet<usize>> = HashMap::new();

        for (kind, from) in [("edit", i64::MIN), ("commit", i64::MIN), ("read", low)] {
            let mut stmt = c
                .prepare_cached(
                    "SELECT id, session, at, actor, files FROM events
                     WHERE workspace=?1 AND kind=?2 AND at>=?3
                       AND (kind<>'read' OR json_extract(detail, '$.notRead') IS NULL)",
                )
                .map_err(internal)?;
            let mut found = stmt
                .query(params![workspace, kind, from])
                .map_err(internal)?;
            while let Some(row) = found.next().map_err(internal)? {
                let seq: i64 = row.get(0).map_err(internal)?;
                let episode: i64 = row.get(1).map_err(internal)?;
                let when: i64 = row.get(2).map_err(internal)?;
                let actor = row
                    .get_ref(3)
                    .map_err(internal)?
                    .as_str()
                    .map_err(internal)?;
                let text = row
                    .get_ref(4)
                    .map_err(internal)?
                    .as_str()
                    .map_err(internal)?;
                let Ok(Files(list)) = serde_json::from_str::<Files<'_>>(text) else {
                    continue;
                };
                for path in &list {
                    let Some(area) = at.area(path) else { continue };
                    let a = &mut acc[area];
                    match kind {
                        "edit" => {
                            if a.last_change.is_none_or(|t| when > t) {
                                a.last_change = Some(when);
                            }
                            a.episodes.insert(episode);
                            if when >= low {
                                a.activity.entry(actor.to_owned()).or_default().0 += 1;
                                edited.entry(episode).or_default().insert(area);
                            }
                            if when >= recent
                                && live.contains(&episode)
                                && a.now.as_ref().is_none_or(|n| (when, seq) > (n.0, n.1))
                            {
                                a.now = Some((
                                    when,
                                    seq,
                                    episode,
                                    actor.to_owned(),
                                    (*path).to_string(),
                                ));
                            }
                        }
                        "commit" => {
                            if a.last_change.is_none_or(|t| when > t) {
                                a.last_change = Some(when);
                            }
                        }
                        _ => {
                            a.activity.entry(actor.to_owned()).or_default().1 += 1;
                            if when >= recent && live.contains(&episode) {
                                a.read_by.insert(episode);
                            }
                        }
                    }
                }
            }
        }

        // Current decisions and assumptions by the paths they name.
        let decisions: Vec<Decision> = {
            let mut stmt = c
                .prepare_cached(&format!(
                    "SELECT {DECISION_COLUMNS} FROM decisions
                     WHERE workspace=?1 AND status IN ('decided', 'confirmed', 'assumption')
                     ORDER BY id"
                ))
                .map_err(internal)?;
            stmt.query_map([workspace], decision_row)
                .map_err(internal)?
                .collect::<rusqlite::Result<_>>()
                .map_err(internal)?
        };
        let mut named_decisions: BTreeSet<i64> = BTreeSet::new();
        for d in &decisions {
            let areas: BTreeSet<usize> = d.paths.iter().filter_map(|p| at.area(p)).collect();
            for area in areas {
                if d.status == "assumption" {
                    acc[area].assumptions.insert(d.id);
                } else {
                    acc[area].decisions.insert(d.id);
                }
                named_decisions.insert(d.id);
            }
        }

        // Links: two areas edited by at least two episodes in the window.
        let mut pairs: HashMap<(usize, usize), i64> = HashMap::new();
        for areas in edited.values() {
            let list: Vec<usize> = areas.iter().copied().collect();
            for (i, a) in list.iter().enumerate() {
                for b in &list[i + 1..] {
                    *pairs.entry((*a, *b)).or_default() += 1;
                }
            }
        }
        let mut links: Vec<MapLink> = pairs
            .into_iter()
            .filter(|(_, n)| *n >= 2)
            .map(|((a, b), n)| MapLink {
                a: plan.areas[a].id.clone(),
                b: plan.areas[b].id.clone(),
                episodes: n,
            })
            .collect();
        links.sort_by(|x, y| {
            y.episodes
                .cmp(&x.episodes)
                .then_with(|| x.a.cmp(&y.a))
                .then_with(|| x.b.cmp(&y.b))
        });
        links.truncate(MAX_LINKS);

        // The areas, and every episode and decision they name.
        let mut named_episodes: BTreeSet<i64> = BTreeSet::new();
        let mut areas = Vec::with_capacity(plan.areas.len());
        for (def, a) in plan.areas.iter().zip(acc) {
            let mut latest: Vec<&Ep> = a
                .episodes
                .iter()
                .filter_map(|id| by_id.get(id).copied())
                .collect();
            latest.sort_by(|x, y| y.updated.cmp(&x.updated).then_with(|| y.id.cmp(&x.id)));
            latest.truncate(MAX_EPISODES);
            let verification = latest.first().map_or("none", |e| e.verification().state);
            let mut activity: Vec<Activity> = a
                .activity
                .into_iter()
                .map(|(actor, (edits, reads))| Activity {
                    actor,
                    edits,
                    reads,
                })
                .collect();
            activity.sort_by(|x, y| {
                y.edits
                    .cmp(&x.edits)
                    .then_with(|| y.reads.cmp(&x.reads))
                    .then_with(|| x.actor.cmp(&y.actor))
            });
            let now_edit = a.now.map(|(when, _, episode, actor, path)| Now {
                episode,
                actor,
                path,
                at: when,
            });
            let episode_ids: Vec<i64> = latest.iter().map(|e| e.id).collect();
            named_episodes.extend(&episode_ids);
            named_episodes.extend(&a.read_by);
            if let Some(n) = &now_edit {
                named_episodes.insert(n.episode);
            }
            areas.push(MapArea {
                id: def.id.clone(),
                name: def.name.clone(),
                files: def.files,
                last_change: a.last_change,
                activity,
                now: now_edit,
                read_by: a.read_by.into_iter().collect(),
                decisions: a.decisions.into_iter().collect(),
                assumptions: a.assumptions.into_iter().collect(),
                episodes: episode_ids,
                verification,
            });
        }
        Ok(Map {
            areas,
            links,
            episodes: named_episodes
                .iter()
                .filter_map(|id| by_id.get(id).map(|e| e.view(now)))
                .collect(),
            decisions: decisions
                .into_iter()
                .filter(|d| named_decisions.contains(&d.id))
                .collect(),
            generated: now,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(list: &[(&str, usize)]) -> Vec<String> {
        let mut out = Vec::new();
        for (folder, n) in list {
            for i in 0..*n {
                out.push(if folder.is_empty() {
                    format!("f{i:03}.txt")
                } else {
                    format!("{folder}/f{i:03}.txt")
                });
            }
        }
        out.sort();
        out
    }

    #[test]
    fn depth_and_names() {
        assert_eq!(depth(""), 0);
        assert_eq!(depth("a"), 1);
        assert_eq!(depth("a/b/c"), 3);
        assert_eq!(last_name("a/b"), "b");
    }

    #[test]
    fn locate_walks_up_to_the_deepest_area() {
        let p = plan(&files(&[("", 2), ("a", 3), ("b", 1)]));
        let id = |path: &str| p.locate(path).map(|i| p.areas[i].id.as_str());
        assert_eq!(id("x.txt"), Some(""));
        assert_eq!(id("a/deep/er/x.rs"), Some("a"));
        assert_eq!(id("new/x.rs"), None);
    }
}
