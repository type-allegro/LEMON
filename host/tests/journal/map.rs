//! `journal.map` (docs/extension.md section 6.2): the area rule, every per-area field, links, the
//! refusals and the speed target. Synthetic repositories made with git, synthetic journals.
use super::support::*;
use lemonade_host::{
    api::ErrorKind,
    journal::{Journal, Shared, Workspace, call_method, map::file_list_reads},
};
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};
use tempfile::TempDir;

const HOUR: i64 = 3_600_000;
const DAY: i64 = 86_400_000;
const MIN: i64 = 60_000;
const NOW: i64 = T0 + 40 * DAY;

fn git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// `n` file names in each folder; the folder "" is the root.
fn names(spec: &[(&str, usize)]) -> Vec<String> {
    let mut out = Vec::new();
    for (folder, n) in spec {
        for i in 0..*n {
            out.push(if folder.is_empty() {
                format!("f{i:03}.txt")
            } else {
                format!("{folder}/f{i:03}.txt")
            });
        }
    }
    out
}

/// A synthetic git checkout with the given tracked files, and a journal that knows it.
struct Repo {
    _dir: TempDir,
    root: PathBuf,
    journal: Journal,
    ws: Workspace,
    seq: i64,
}

impl Repo {
    fn new(files: &[String]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = canon(dir.path()).join("repo");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "--initial-branch=main"]);
        for name in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "x\n").unwrap();
        }
        git(&root, &["add", "-A"]);
        let mut journal = Journal::memory().unwrap();
        let ws = journal.open_workspace(root.to_str().unwrap()).unwrap();
        Self {
            _dir: dir,
            root,
            journal,
            ws,
            seq: 1000,
        }
    }

    fn next(&mut self) -> i64 {
        self.seq += 1;
        self.seq
    }

    /// An episode the host did not ingest. `checks` is the JSON of its stored checks.
    fn episode(&mut self, actor: &str, state: &str, updated: i64, checks: Value, edit: i64) -> i64 {
        let seq = self.next();
        let db = self.journal.db_for_tests();
        let number: i64 = db
            .query_row(
                "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1 RETURNING next_episode-1",
                [&self.ws.id],
                |r| r.get(0),
            )
            .unwrap();
        db.execute(
            "INSERT INTO sessions(workspace, number, actor, tool, agent_session, title, title_set,
               model, tree, branch, state, started, updated, ended, prompts, edits, commands,
               failures, checks, last_edit, origin, day, seq)
             VALUES (?1, ?2, ?3, ?3, ?4, ?5, 1, NULL, '', NULL, ?6, ?7, ?8, NULL, 0, 0, 0, 0, ?9,
               ?10, 'hook', 0, ?11)",
            params![
                self.ws.id,
                number,
                actor,
                format!("s{number}"),
                format!("Episode {number}"),
                state,
                updated - HOUR,
                updated,
                checks.to_string(),
                edit,
                seq
            ],
        )
        .unwrap();
        db.last_insert_rowid()
    }

    fn event(&mut self, episode: i64, at: i64, actor: &str, kind: &str, files: &[&str]) {
        let seq = self.next();
        let detail = match kind {
            "edit" => json!({"kind":"edit","path":files[0],"added":1,"removed":0,"version":0}),
            "read" => json!({"kind":"read","paths":files}),
            "commit" => json!({"kind":"commit","sha":"abc","subject":"s","branch":null}),
            other => json!({"kind":other}),
        };
        self.journal
            .db_for_tests()
            .execute(
                "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
                 VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'x', ?7, ?8)",
                params![
                    seq,
                    self.ws.id,
                    episode,
                    at,
                    actor,
                    kind,
                    json!(files).to_string(),
                    detail.to_string()
                ],
            )
            .unwrap();
    }

    fn decision(&mut self, status: &str, key: &str, paths: &[&str]) -> i64 {
        let seq = self.next();
        let db = self.journal.db_for_tests();
        db.execute(
            "INSERT INTO decisions(number, workspace, key, value, status, actor, session, event,
               rationale, paths, supersedes, replaced_by, created, confirmed, seq)
             VALUES (?1, ?2, ?3, 'v', ?4, 'person', NULL, NULL, NULL, ?5, NULL, NULL, ?6, NULL, ?7)",
            params![seq, self.ws.id, key, status, json!(paths).to_string(), NOW, seq],
        )
        .unwrap();
        db.last_insert_rowid()
    }

    fn map(&self, window: i64) -> Value {
        serde_json::to_value(self.journal.map(&self.ws.id, window, NOW).unwrap()).unwrap()
    }
}

fn area<'a>(map: &'a Value, id: &str) -> &'a Value {
    map["areas"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == id)
        .unwrap_or_else(|| panic!("no area {id:?} in {:?}", ids(map)))
}

fn ids(map: &Value) -> Vec<String> {
    map["areas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["id"].as_str().unwrap().to_owned())
        .collect()
}

fn counts(map: &Value) -> Vec<(String, u64)> {
    map["areas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["id"].as_str().unwrap().to_owned(),
                a["files"].as_u64().unwrap(),
            )
        })
        .collect()
}

fn list(value: &Value) -> Vec<i64> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_i64().unwrap())
        .collect()
}

// --- the area rule ------------------------------------------------------------------------------

#[test]
fn a_flat_repository_has_one_area_per_top_level_folder_and_one_for_the_root() {
    let repo = Repo::new(&names(&[("", 2), ("docs", 3), ("src", 5), ("tests", 4)]));
    let map = repo.map(DAY);
    assert_eq!(
        counts(&map),
        [
            ("".into(), 2),
            ("docs".into(), 3),
            ("src".into(), 5),
            ("tests".into(), 4)
        ]
    );
    let names: Vec<&str> = map["areas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["(root)", "docs", "src", "tests"]);
    assert_eq!(map["generated"], NOW);
    assert_eq!(map["links"], json!([]));
    let quiet = area(&map, "src");
    assert_eq!(quiet["lastChange"], Value::Null);
    assert_eq!(quiet["now"], Value::Null);
    assert_eq!(quiet["activity"], json!([]));
    assert_eq!(quiet["verification"], "none");
}

#[test]
fn a_heavy_folder_splits_again_and_its_own_files_form_a_top_area() {
    // src holds 104 of 139 files; src/a holds 72 of them, still more than 40% of all.
    let repo = Repo::new(&names(&[
        ("", 5),
        ("docs", 30),
        ("src", 10),
        ("src/a", 2),
        ("src/a/x", 40),
        ("src/a/y", 30),
        ("src/b", 22),
    ]));
    let map = repo.map(DAY);
    assert_eq!(
        counts(&map),
        [
            ("".into(), 5),
            ("docs".into(), 30),
            ("src".into(), 10),
            ("src/a".into(), 2),
            ("src/a/x".into(), 40),
            ("src/a/y".into(), 30),
            ("src/b".into(), 22),
        ]
    );
    assert_eq!(area(&map, "src")["name"], "src (top)");
    assert_eq!(area(&map, "src/a")["name"], "a (top)");
    assert_eq!(area(&map, "src/a/x")["name"], "x");
    assert_eq!(area(&map, "src/b")["name"], "b");
}

#[test]
fn the_split_needs_more_than_40_percent_more_than_20_files_and_two_subfolders() {
    // Exactly 40%: no split. 41%: split.
    let at40 = Repo::new(&names(&[("src/a", 20), ("src/b", 20), ("z", 60)])).map(DAY);
    assert_eq!(ids(&at40), ["src", "z"]);
    let at41 = Repo::new(&names(&[("src/a", 21), ("src/b", 20), ("z", 59)])).map(DAY);
    assert_eq!(ids(&at41), ["src/a", "src/b", "z"]);
    // Exactly 20 files: no split, 21: split.
    let at20 = Repo::new(&names(&[("src/a", 10), ("src/b", 10), ("z", 10)])).map(DAY);
    assert_eq!(ids(&at20), ["src", "z"]);
    let at21 = Repo::new(&names(&[("src/a", 11), ("src/b", 10), ("z", 9)])).map(DAY);
    assert_eq!(ids(&at21), ["src/a", "src/b", "z"]);
    // One subfolder only: no split, however big.
    let one = Repo::new(&names(&[("src/a", 50), ("z", 10)])).map(DAY);
    assert_eq!(ids(&one), ["src", "z"]);
    assert_eq!(area(&one, "src")["files"], 50);
}

#[test]
fn areas_are_never_more_than_four_folder_levels_deep() {
    let repo = Repo::new(&names(&[
        ("p1/p2/p3/p4/x", 30),
        ("p1/p2/p3/p4/y", 30),
        ("p1/o1", 5),
        ("p1/p2/o2", 5),
        ("p1/p2/p3/o3", 5),
        ("z", 20),
    ]));
    let map = repo.map(DAY);
    assert_eq!(
        counts(&map),
        [
            ("p1/o1".into(), 5),
            ("p1/p2/o2".into(), 5),
            ("p1/p2/p3/o3".into(), 5),
            ("p1/p2/p3/p4".into(), 60),
            ("z".into(), 20),
        ]
    );
    assert_eq!(area(&map, "p1/p2/p3/p4")["name"], "p4");
}

#[test]
fn more_than_30_areas_keep_the_29_largest_and_merge_the_rest_into_other() {
    // Folders f01..f35 hold 1..35 files, and 3 files sit at the root.
    let mut spec: Vec<(String, usize)> = (1..=35).map(|i| (format!("f{i:02}"), i)).collect();
    spec.push((String::new(), 3));
    let spec: Vec<(&str, usize)> = spec.iter().map(|(a, n)| (a.as_str(), *n)).collect();
    let repo = Repo::new(&names(&spec));
    let map = repo.map(DAY);
    let all = ids(&map);
    assert_eq!(all.len(), 30);
    assert_eq!(all.first().map(String::as_str), Some("f07"));
    assert_eq!(all.last().map(String::as_str), Some("~other"));
    // f01..f06 (21 files) and the root (3 files) are the smallest areas.
    let other = area(&map, "~other");
    assert_eq!(other["name"], "Other");
    assert_eq!(other["files"], 24);
    let total: u64 = counts(&map).iter().map(|(_, n)| n).sum();
    assert_eq!(total, (1..=35).sum::<u64>() + 3);
    let sorted = {
        let mut copy = all.clone();
        copy.sort();
        copy
    };
    assert_eq!(all, sorted, "sorted by id");
}

#[test]
fn exactly_30_areas_are_kept_and_a_tie_is_broken_by_path() {
    let spec: Vec<(String, usize)> = (1..=30).map(|i| (format!("d{i:02}"), 2)).collect();
    let spec: Vec<(&str, usize)> = spec.iter().map(|(a, n)| (a.as_str(), *n)).collect();
    let repo = Repo::new(&names(&spec));
    assert_eq!(ids(&repo.map(DAY)).len(), 30);
    assert!(!ids(&repo.map(DAY)).contains(&"~other".to_owned()));

    // 31 folders of 2 files: all tie, so the 29 first by path stay; d30 and d31 are Other.
    let spec: Vec<(String, usize)> = (1..=31).map(|i| (format!("d{i:02}"), 2)).collect();
    let spec: Vec<(&str, usize)> = spec.iter().map(|(a, n)| (a.as_str(), *n)).collect();
    let map = Repo::new(&names(&spec)).map(DAY);
    let all = ids(&map);
    assert_eq!(all.len(), 30);
    assert_eq!(all[28], "d29");
    assert_eq!(all[29], "~other");
    assert_eq!(area(&map, "~other")["files"], 4);
}

#[test]
fn root_files_form_the_root_area_and_belong_to_no_folder() {
    let mut repo = Repo::new(&names(&[("", 2), ("src", 3)]));
    let e = repo.episode("claude-code", "running", NOW - MIN, json!([]), 0);
    repo.event(e, NOW - MIN, "claude-code", "edit", &["f001.txt"]);
    repo.event(e, NOW - MIN, "claude-code", "edit", &["src/f000.txt"]);
    let map = repo.map(DAY);
    assert_eq!(area(&map, "")["activity"][0]["edits"], 1);
    assert_eq!(area(&map, "src")["activity"][0]["edits"], 1);
    assert_eq!(area(&map, "")["now"]["path"], "f001.txt");
}

#[test]
fn a_stored_version_of_an_untracked_file_counts_in_its_area_and_other_trees_share_paths() {
    let mut repo = Repo::new(&names(&[("src", 3), ("docs", 2)]));
    let main = repo.root.clone();
    // The agent writes src/new.rs and scratch/z.md, neither tracked.
    for (i, rel) in ["src/new.rs", "scratch/z.md"].iter().enumerate() {
        let path = main.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let at = NOW - 5 * MIN + i as i64 * 10;
        write_tool(
            &mut repo.journal,
            at,
            &main,
            "untracked-1",
            &path,
            None,
            "text\n",
        );
    }
    let before = repo.map(DAY);
    assert_eq!(
        counts(&before),
        [("docs".into(), 2), ("scratch".into(), 1), ("src".into(), 4)]
    );
    // A worktree edits the same relative path: it counts once.
    let wt = main.parent().unwrap().join("wt");
    let admin = main.join(".git/worktrees/wt");
    fs::create_dir_all(&admin).unwrap();
    fs::write(admin.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
    fs::create_dir_all(wt.join("src")).unwrap();
    fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
    let path = wt.join("src/new.rs");
    write_tool(
        &mut repo.journal,
        NOW - MIN,
        &wt,
        "untracked-2",
        &path,
        None,
        "other\n",
    );
    let after = repo.map(DAY);
    assert_eq!(
        counts(&after),
        [("docs".into(), 2), ("scratch".into(), 1), ("src".into(), 4)]
    );
    let src = area(&after, "src");
    assert_eq!(src["activity"][0]["actor"], "claude-code");
    assert_eq!(src["activity"][0]["edits"], 2);
    assert_eq!(list(&src["episodes"]).len(), 2);
    assert!(src["lastChange"].as_i64().unwrap() >= NOW - MIN);
}

#[test]
fn the_file_list_is_read_again_only_when_head_or_the_index_changed() {
    let repo = Repo::new(&names(&[("src", 3)]));
    assert_eq!(file_list_reads(&repo.root), 0);
    for _ in 0..4 {
        assert_eq!(counts(&repo.map(DAY)), [("src".into(), 3)]);
    }
    assert_eq!(file_list_reads(&repo.root), 1);
    // The index changes.
    fs::write(repo.root.join("docs.md"), "d\n").unwrap();
    git(&repo.root, &["add", "docs.md"]);
    assert_eq!(counts(&repo.map(DAY)), [("".into(), 1), ("src".into(), 3)]);
    assert_eq!(file_list_reads(&repo.root), 2);
    repo.map(HOUR);
    assert_eq!(file_list_reads(&repo.root), 2);
    // HEAD changes: a commit moves the branch.
    git(
        &repo.root,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-q",
            "-m",
            "first",
        ],
    );
    repo.map(DAY);
    let reads = file_list_reads(&repo.root);
    assert!(reads >= 3, "{reads}");
    repo.map(DAY);
    assert_eq!(file_list_reads(&repo.root), reads);
}

// --- the fields of an area ----------------------------------------------------------------------

fn scenario() -> Repo {
    let mut repo = Repo::new(&names(&[("", 1), ("docs", 3), ("src", 4), ("tests", 2)]));
    // Checks: a passing one after the last edit, a failing one, a stale one.
    let passed = json!([{"command":"npm test","exitCode":0,"failed":false,"at":NOW,"event":50}]);
    let failed = json!([{"command":"npm test","exitCode":1,"failed":true,"at":NOW,"event":50}]);
    let stale = json!([{"command":"npm test","exitCode":0,"failed":false,"at":NOW,"event":5}]);
    let running = repo.episode("claude-code", "running", NOW - MIN, passed, 10);
    let idle = repo.episode("codex", "idle", NOW - 2 * MIN, failed, 10);
    let ended = repo.episode("cursor", "ended", NOW - 3 * HOUR, stale, 10);
    let person = repo.episode("person", "idle", NOW - 5 * DAY, json!([]), 0);
    let _ = (running, idle, ended, person);
    repo
}

#[test]
fn edits_and_reads_count_per_actor_inside_the_window_only() {
    let mut repo = scenario();
    let (running, idle, person) = (1, 2, 4);
    // Edits: claude 3 in src (2 files), codex 1 in src, claude 1 in docs.
    repo.event(
        running,
        NOW - 2 * MIN,
        "claude-code",
        "edit",
        &["src/f000.txt"],
    );
    repo.event(
        running,
        NOW - 2 * MIN,
        "claude-code",
        "edit",
        &["src/f000.txt"],
    );
    repo.event(
        running,
        NOW - HOUR - MIN,
        "claude-code",
        "edit",
        &["src/f001.txt"],
    );
    repo.event(idle, NOW - 4 * HOUR, "codex", "edit", &["src/f002.txt"]);
    repo.event(
        running,
        NOW - 2 * HOUR,
        "claude-code",
        "edit",
        &["docs/f000.txt"],
    );
    // Reads: a read event with three paths counts three, two in src and one in tests.
    repo.event(
        idle,
        NOW - 30 * MIN,
        "codex",
        "read",
        &["src/f000.txt", "src/f001.txt", "tests/f000.txt"],
    );
    repo.event(
        running,
        NOW - 20 * MIN,
        "claude-code",
        "read",
        &["src/f003.txt"],
    );
    // The window edge: exactly 24 h old counts, 1 ms older does not.
    repo.event(person, NOW - DAY, "person", "edit", &["tests/f000.txt"]);
    repo.event(person, NOW - DAY - 1, "person", "edit", &["tests/f001.txt"]);
    // Events of other kinds and paths outside any area are ignored.
    repo.event(running, NOW - MIN, "claude-code", "prompt", &[]);
    repo.event(
        running,
        NOW - MIN,
        "claude-code",
        "edit",
        &["/etc/outside.txt"],
    );
    repo.event(
        running,
        NOW - MIN,
        "claude-code",
        "edit",
        &["nowhere/new.txt"],
    );

    let day = repo.map(DAY);
    assert_eq!(
        area(&day, "src")["activity"],
        json!([
            {"actor":"claude-code","edits":3,"reads":1},
            {"actor":"codex","edits":1,"reads":2},
        ])
    );
    assert_eq!(
        area(&day, "docs")["activity"],
        json!([{"actor":"claude-code","edits":1,"reads":0}])
    );
    assert_eq!(
        area(&day, "tests")["activity"],
        json!([
            {"actor":"person","edits":1,"reads":0},
            {"actor":"codex","edits":0,"reads":1},
        ])
    );
    // A shorter window drops what is older.
    let hour = repo.map(HOUR);
    assert_eq!(
        area(&hour, "src")["activity"],
        json!([
            {"actor":"claude-code","edits":2,"reads":1},
            {"actor":"codex","edits":0,"reads":2},
        ])
    );
    assert_eq!(area(&hour, "docs")["activity"], json!([]));
    // A longer one takes the 1 ms older edit in.
    let month = repo.map(30 * DAY);
    assert_eq!(area(&month, "tests")["activity"][0]["edits"], 2);
    // `lastChange` ignores the window.
    assert_eq!(area(&hour, "docs")["lastChange"], NOW - 2 * HOUR);
}

#[test]
fn a_read_that_was_not_let_through_is_no_activity() {
    let mut repo = scenario();
    for file in ["src/f000.txt", "docs/f000.txt"] {
        repo.event(1, NOW - MIN, "claude-code", "read", &[file]);
    }
    repo.journal
        .db_for_tests()
        .execute(
            "UPDATE events SET detail=json_set(detail, '$.notRead', json('true'))
             WHERE kind='read' AND files LIKE '%docs%'",
            [],
        )
        .unwrap();
    let day = repo.map(DAY);
    assert_eq!(
        area(&day, "src")["activity"],
        json!([{"actor":"claude-code","edits":0,"reads":1}])
    );
    assert_eq!(area(&day, "docs")["activity"], json!([]));
}

#[test]
fn now_is_the_latest_edit_of_a_running_episode_in_the_last_10_minutes() {
    let mut repo = scenario();
    let (running, idle) = (1, 2);
    repo.event(
        running,
        NOW - 4 * MIN,
        "claude-code",
        "edit",
        &["src/f000.txt"],
    );
    repo.event(
        running,
        NOW - 2 * MIN,
        "claude-code",
        "edit",
        &["src/f001.txt"],
    );
    // A later edit of an idle episode and an older one of the running episode do not count.
    repo.event(idle, NOW - MIN, "codex", "edit", &["src/f002.txt"]);
    repo.event(
        running,
        NOW - 9 * MIN,
        "claude-code",
        "edit",
        &["src/f003.txt"],
    );
    // The 10-minute boundary: exactly 10 minutes is inside, one millisecond more is not.
    repo.event(
        running,
        NOW - 10 * MIN,
        "claude-code",
        "edit",
        &["docs/f000.txt"],
    );
    repo.event(
        running,
        NOW - 10 * MIN - 1,
        "claude-code",
        "edit",
        &["tests/f000.txt"],
    );
    let map = repo.map(DAY);
    assert_eq!(
        area(&map, "src")["now"],
        json!({"episode":running,"actor":"claude-code","path":"src/f001.txt","at":NOW-2*MIN})
    );
    assert_eq!(area(&map, "docs")["now"]["at"], NOW - 10 * MIN);
    assert_eq!(area(&map, "tests")["now"], Value::Null);
    // `now` does not depend on the window.
    assert_eq!(
        area(&repo.map(30 * DAY), "src")["now"],
        area(&map, "src")["now"]
    );
    // An episode that was running but has had no event for 6 hours reads as ended.
    let stale = repo.episode("claude-code", "running", NOW - 7 * HOUR, json!([]), 0);
    repo.event(
        stale,
        NOW - 5 * MIN,
        "claude-code",
        "edit",
        &["docs/f001.txt"],
    );
    assert_eq!(area(&repo.map(DAY), "docs")["now"]["path"], "docs/f000.txt");
    // One that the person holds in its own terminal (section 4.13) works on nothing now.
    repo.journal
        .control_record(running, "pause", None, NOW)
        .unwrap();
    assert_eq!(area(&repo.map(DAY), "docs")["now"], Value::Null);
}

#[test]
fn read_by_lists_running_episodes_that_read_the_area_in_the_last_10_minutes() {
    let mut repo = scenario();
    let (running, idle, ended) = (1, 2, 3);
    let second = repo.episode("cursor", "running", NOW - 3 * MIN, json!([]), 0);
    repo.event(
        running,
        NOW - 10 * MIN,
        "claude-code",
        "read",
        &["docs/f000.txt"],
    );
    repo.event(
        second,
        NOW - 2 * MIN,
        "cursor",
        "read",
        &["docs/f001.txt", "docs/f002.txt"],
    );
    repo.event(
        running,
        NOW - MIN,
        "claude-code",
        "read",
        &["docs/f001.txt"],
    );
    repo.event(idle, NOW - MIN, "codex", "read", &["docs/f000.txt"]);
    repo.event(ended, NOW - MIN, "cursor", "read", &["docs/f000.txt"]);
    // Too old by one millisecond.
    repo.event(
        second,
        NOW - 10 * MIN - 1,
        "cursor",
        "read",
        &["tests/f000.txt"],
    );
    let map = repo.map(DAY);
    assert_eq!(list(&area(&map, "docs")["readBy"]), [running, second]);
    assert_eq!(area(&map, "tests")["readBy"], json!([]));
    assert_eq!(area(&map, "src")["readBy"], json!([]));
    // Both episodes are named in the episodes of the map.
    let named: Vec<i64> = map["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_i64().unwrap())
        .collect();
    assert!(named.contains(&running) && named.contains(&second));
    assert!(
        !named.contains(&idle),
        "an episode no area names is left out"
    );
}

#[test]
fn idle_episodes_keep_activity_but_have_no_now() {
    let mut repo = scenario();
    repo.event(2, NOW - MIN, "codex", "edit", &["docs/f000.txt"]);
    let map = repo.map(DAY);
    let docs = area(&map, "docs");
    assert_eq!(docs["now"], Value::Null);
    assert_eq!(docs["activity"][0]["actor"], "codex");
    assert_eq!(list(&docs["episodes"]), [2]);
    assert_eq!(docs["verification"], "failed");
}

#[test]
fn decisions_and_assumptions_belong_to_the_areas_their_paths_are_in() {
    let mut repo = scenario();
    let decided = repo.decision("decided", "retry limit", &["src/f000.txt"]);
    let confirmed = repo.decision("confirmed", "ids", &["docs/f000.txt", "docs/f001.txt"]);
    let both = repo.decision(
        "decided",
        "api",
        &["src/f001.txt", "tests/f000.txt", "nowhere/x"],
    );
    let assumed = repo.decision("assumption", "locale", &["src/f002.txt"]);
    let assumed_two = repo.decision("assumption", "tz", &["src/f002.txt", "src/f003.txt"]);
    // Replaced and retired decisions are history, and a decision without paths belongs nowhere.
    repo.decision("replaced", "old", &["src/f000.txt"]);
    repo.decision("retired", "gone", &["docs/f000.txt"]);
    let free = repo.decision("decided", "no paths", &[]);
    let map = repo.map(DAY);
    assert_eq!(list(&area(&map, "src")["decisions"]), [decided, both]);
    assert_eq!(
        list(&area(&map, "src")["assumptions"]),
        [assumed, assumed_two]
    );
    assert_eq!(list(&area(&map, "docs")["decisions"]), [confirmed]);
    assert_eq!(list(&area(&map, "tests")["decisions"]), [both]);
    assert_eq!(area(&map, "tests")["assumptions"], json!([]));
    assert_eq!(area(&map, "")["decisions"], json!([]));
    // The map carries exactly the decisions an area names.
    let named: Vec<i64> = map["decisions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_i64().unwrap())
        .collect();
    assert_eq!(named, [decided, confirmed, both, assumed, assumed_two]);
    assert!(!named.contains(&free));
    // The window does not matter.
    assert_eq!(
        area(&repo.map(HOUR), "src")["decisions"],
        area(&map, "src")["decisions"]
    );
}

#[test]
fn episodes_are_the_latest_five_that_edited_the_area_at_any_time() {
    let mut repo = scenario();
    // Eight more episodes edit src, one per day back, plus one that only reads it.
    let mut made = Vec::new();
    for i in 0..8 {
        let e = repo.episode("claude-code", "ended", NOW - (i + 2) * DAY, json!([]), 0);
        repo.event(
            e,
            NOW - (i + 2) * DAY,
            "claude-code",
            "edit",
            &["src/f000.txt"],
        );
        made.push(e);
    }
    let reader = repo.episode("codex", "idle", NOW - MIN, json!([]), 0);
    repo.event(reader, NOW - MIN, "codex", "read", &["src/f000.txt"]);
    // The running episode edited it too, most recently updated.
    repo.event(1, NOW - 3 * DAY, "claude-code", "edit", &["src/f001.txt"]);
    let map = repo.map(HOUR);
    let src = area(&map, "src");
    // Latest update first: the running one (NOW-1min) then the newest of the eight.
    assert_eq!(
        list(&src["episodes"]),
        [1, made[0], made[1], made[2], made[3]]
    );
    assert_eq!(src["lastChange"], NOW - 2 * DAY);
    // The window is one hour, yet the old edits still name their episodes: only the read counts.
    assert_eq!(
        src["activity"],
        json!([{"actor":"codex","edits":0,"reads":1}])
    );
}

#[test]
fn the_verification_is_that_of_the_latest_episode_that_edited_the_area() {
    let mut repo = scenario();
    // running (#1): passed, updated NOW-1min. idle (#2): failed, updated NOW-2min. ended (#3): stale.
    repo.event(2, NOW - 30 * MIN, "codex", "edit", &["src/f000.txt"]);
    repo.event(3, NOW - 4 * HOUR, "cursor", "edit", &["src/f001.txt"]);
    let map = repo.map(DAY);
    assert_eq!(area(&map, "src")["verification"], "failed");
    repo.event(1, NOW - 20 * MIN, "claude-code", "edit", &["src/f002.txt"]);
    assert_eq!(area(&repo.map(DAY), "src")["verification"], "passed");
    repo.event(3, NOW - 4 * HOUR, "cursor", "edit", &["tests/f000.txt"]);
    assert_eq!(area(&repo.map(DAY), "tests")["verification"], "stale");
    assert_eq!(area(&map, "docs")["verification"], "none");
}

#[test]
fn last_change_is_the_latest_edit_or_commit_in_the_area() {
    let mut repo = scenario();
    repo.event(1, NOW - 9 * DAY, "claude-code", "edit", &["docs/f000.txt"]);
    repo.event(
        1,
        NOW - 3 * DAY,
        "claude-code",
        "commit",
        &["docs/f001.txt", "src/f000.txt"],
    );
    repo.event(1, NOW - 5 * DAY, "claude-code", "read", &["docs/f002.txt"]);
    repo.event(1, NOW - 6 * DAY, "claude-code", "edit", &["src/f000.txt"]);
    let map = repo.map(HOUR);
    assert_eq!(area(&map, "docs")["lastChange"], NOW - 3 * DAY);
    assert_eq!(area(&map, "src")["lastChange"], NOW - 3 * DAY);
    assert_eq!(area(&map, "tests")["lastChange"], Value::Null);
}

#[test]
fn two_areas_are_linked_by_at_least_two_episodes_that_edited_both_in_the_window() {
    let mut repo = scenario();
    let a = repo.episode("claude-code", "idle", NOW - HOUR, json!([]), 0);
    let b = repo.episode("codex", "idle", NOW - HOUR, json!([]), 0);
    let c = repo.episode("person", "idle", NOW - HOUR, json!([]), 0);
    for (episode, actor, files) in [
        (
            a,
            "claude-code",
            ["src/f000.txt", "docs/f000.txt", "tests/f000.txt"],
        ),
        (b, "codex", ["src/f001.txt", "docs/f001.txt", "f000.txt"]),
        (c, "person", ["src/f002.txt", "docs/f002.txt", "f000.txt"]),
    ] {
        for file in files {
            repo.event(episode, NOW - 30 * MIN, actor, "edit", &[file]);
        }
        // Reading does not link.
        repo.event(episode, NOW - 30 * MIN, actor, "read", &["tests/f001.txt"]);
    }
    // Two older episodes edited docs and tests together, two days ago.
    for _ in 0..2 {
        let old = repo.episode("claude-code", "ended", NOW - 2 * DAY, json!([]), 0);
        repo.event(
            old,
            NOW - 2 * DAY,
            "claude-code",
            "edit",
            &["docs/f000.txt"],
        );
        repo.event(
            old,
            NOW - 2 * DAY,
            "claude-code",
            "edit",
            &["tests/f000.txt"],
        );
    }
    let map = repo.map(DAY);
    // docs+src: a, b, c = 3. ""+docs and ""+src: b, c = 2. tests with others: only a = 1, none.
    assert_eq!(
        map["links"],
        json!([
            {"a":"docs","b":"src","episodes":3},
            {"a":"","b":"docs","episodes":2},
            {"a":"","b":"src","episodes":2},
        ])
    );
    // The older pair of episodes links docs and tests only in a window that reaches back to it.
    let week = repo.map(7 * DAY);
    assert!(
        week["links"]
            .as_array()
            .unwrap()
            .contains(&json!({"a":"docs","b":"tests","episodes":3}))
    );
}

#[test]
fn links_are_capped_at_60_strongest_first_and_ties_by_ids() {
    // 12 folders, two episodes edit all of them: 66 pairs of 2 episodes each.
    let spec: Vec<(String, usize)> = (1..=12).map(|i| (format!("d{i:02}"), 3)).collect();
    let spec: Vec<(&str, usize)> = spec.iter().map(|(a, n)| (a.as_str(), *n)).collect();
    let mut repo = Repo::new(&names(&spec));
    let a = repo.episode("claude-code", "idle", NOW - HOUR, json!([]), 0);
    let b = repo.episode("codex", "idle", NOW - HOUR, json!([]), 0);
    let c = repo.episode("cursor", "idle", NOW - HOUR, json!([]), 0);
    for episode in [a, b] {
        for i in 1..=12 {
            repo.event(
                episode,
                NOW - MIN,
                "other",
                "edit",
                &[&format!("d{i:02}/f000.txt")],
            );
        }
    }
    // A third episode makes one pair stronger: it sorts first although its ids are last.
    for folder in ["d11", "d12"] {
        repo.event(
            c,
            NOW - MIN,
            "other",
            "edit",
            &[&format!("{folder}/f001.txt")],
        );
    }
    let map = repo.map(DAY);
    let links = map["links"].as_array().unwrap();
    assert_eq!(links.len(), 60);
    assert_eq!(links[0], json!({"a":"d11","b":"d12","episodes":3}));
    assert_eq!(links[1], json!({"a":"d01","b":"d02","episodes":2}));
    assert_eq!(links[2], json!({"a":"d01","b":"d03","episodes":2}));
    // The 59 weaker pairs that fit are the first 59 in id order, the strong pair left out.
    let mut weaker = Vec::new();
    for i in 1..=12 {
        for j in (i + 1)..=12 {
            if (i, j) != (11, 12) {
                weaker.push(json!({"a":format!("d{i:02}"),"b":format!("d{j:02}"),"episodes":2}));
            }
        }
    }
    assert_eq!(&links[1..], &weaker[..59]);
}

// --- the method ---------------------------------------------------------------------------------

#[test]
fn the_method_refuses_unknown_params_other_windows_and_unknown_workspaces() {
    let Repo {
        _dir,
        root,
        journal,
        ws,
        ..
    } = Repo::new(&names(&[("src", 2)]));
    let ws = ws.id;
    let shared = Shared::with_journal(&root, journal);
    let ask = |params: Value| call_method(&shared, "journal.map", &params, NOW);
    let kind = |params: Value| ask(params).unwrap_err().kind;
    for window in [HOUR, DAY, 7 * DAY, 30 * DAY] {
        let ok = ask(json!({"workspace": ws, "windowMs": window})).unwrap();
        assert_eq!(ok["areas"][0]["id"], "src");
        assert_eq!(ok["generated"], NOW);
    }
    for bad in [0, -DAY, DAY + 1, 2 * DAY, 3_600_001] {
        assert_eq!(
            kind(json!({"workspace": ws, "windowMs": bad})),
            ErrorKind::Invalid,
            "{bad}"
        );
    }
    assert_eq!(
        kind(json!({"workspace": ws, "windowMs": "day"})),
        ErrorKind::Invalid
    );
    assert_eq!(kind(json!({"workspace": ws})), ErrorKind::Invalid);
    assert_eq!(kind(json!({"windowMs": DAY})), ErrorKind::Invalid);
    assert_eq!(
        kind(json!({"workspace": ws, "windowMs": DAY, "extra": 1})),
        ErrorKind::Invalid
    );
    assert_eq!(
        kind(json!({"workspace": "nope", "windowMs": DAY})),
        ErrorKind::NotFound
    );
    assert_eq!(kind(json!(null)), ErrorKind::Invalid);
}

// --- the speed target ---------------------------------------------------------------------------

/// A small deterministic generator: the same data on every run.
struct Lcg(u64);

impl Lcg {
    fn next(&mut self, below: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % below
    }
}

/// 10 000 files, 50 000 events: under 200 ms. In a release build the test asserts it and prints
/// the median and the 95th percentile (`cargo test --release --test journal map_speed -- --nocapture`).
#[test]
fn map_speed_with_10000_files_and_50000_events() {
    // 50 packages of 4 folders of 50 files: 10 000 files.
    let files: Vec<String> = (0..50)
        .flat_map(|p| {
            (0..4)
                .flat_map(move |s| (0..50).map(move |f| format!("pkg{p:02}/mod{s}/file{f:02}.rs")))
        })
        .collect();
    assert_eq!(files.len(), 10_000);
    let mut repo = Repo::new(&files);
    let mut rng = Lcg(7);
    let actors = ["claude-code", "codex", "cursor", "person"];
    let mut episodes = Vec::new();
    for i in 0..400 {
        let state = if i >= 396 {
            "running"
        } else if i % 3 == 0 {
            "idle"
        } else {
            "ended"
        };
        let updated = NOW - (rng.next(20 * DAY as u64) as i64);
        let updated = if state == "running" {
            NOW - MIN
        } else {
            updated
        };
        let checks = json!([{"command":"cargo test","exitCode":0,"failed":false,"at":updated,"event":1_000_000}]);
        episodes.push(repo.episode(actors[(i % 4) as usize], state, updated, checks, 0));
    }
    let tx = repo.journal.db_for_tests().unchecked_transaction().unwrap();
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
                 VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'x', ?7, ?8)",
            )
            .unwrap();
        for n in 0..50_000i64 {
            let episode = episodes[rng.next(400) as usize];
            let actor = actors[(episode % 4) as usize];
            let pick = |rng: &mut Lcg| {
                format!(
                    "pkg{:02}/mod{}/file{:02}.rs",
                    rng.next(50),
                    rng.next(4),
                    rng.next(50)
                )
            };
            let at = NOW - rng.next(30 * DAY as u64) as i64;
            let (kind, files, detail) = match rng.next(10) {
                0..=3 => {
                    let p = pick(&mut rng);
                    (
                        "edit",
                        json!([p]),
                        json!({"kind":"edit","path":p,"added":3,"removed":1,"version":0}),
                    )
                }
                4..=6 => {
                    let list: Vec<String> = (0..1 + rng.next(3)).map(|_| pick(&mut rng)).collect();
                    ("read", json!(list), json!({"kind":"read","paths":list}))
                }
                7 => (
                    "commit",
                    json!([pick(&mut rng)]),
                    json!({"kind":"commit","sha":"a","subject":"s","branch":null}),
                ),
                8 => (
                    "command",
                    json!([]),
                    json!({"kind":"command","command":"cargo test"}),
                ),
                _ => ("prompt", json!([]), json!({"kind":"prompt","text":"go"})),
            };
            stmt.execute(params![
                5_000_000 + n,
                repo.ws.id,
                episode,
                at,
                actor,
                kind,
                files.to_string(),
                detail.to_string()
            ])
            .unwrap();
        }
    }
    tx.commit().unwrap();
    for i in 0..60 {
        let paths: Vec<String> = (0..1 + i % 3)
            .map(|k| format!("pkg{:02}/mod{}/file00.rs", (i * 7 + k) % 50, k % 4))
            .collect();
        let refs: Vec<&str> = paths.iter().map(String::as_str).collect();
        let status = ["decided", "confirmed", "assumption"][(i % 3) as usize];
        repo.decision(status, &format!("decision {i}"), &refs);
    }

    let started = Instant::now();
    let first = repo.map(30 * DAY);
    let cold = started.elapsed();
    let mut times = Vec::new();
    for round in 0..41 {
        let window = [HOUR, DAY, 7 * DAY, 30 * DAY][round % 4];
        let started = Instant::now();
        let map = repo.map(window);
        times.push(started.elapsed());
        assert!(map["areas"].as_array().unwrap().len() <= 30);
        assert!(map["links"].as_array().unwrap().len() <= 60);
    }
    times.sort();
    let median = times[times.len() / 2];
    let p95 = times[(times.len() * 95).div_ceil(100) - 1];
    println!(
        "journal.map 10000 files, 50000 events: first call {:.1} ms, median {:.1} ms, p95 {:.1} ms (41 calls, windows 1 h to 30 days)",
        cold.as_secs_f64() * 1000.0,
        median.as_secs_f64() * 1000.0,
        p95.as_secs_f64() * 1000.0
    );
    assert_eq!(file_list_reads(&repo.root), 1);
    let total: u64 = counts(&first).iter().map(|(_, n)| n).sum();
    assert_eq!(total, 10_000);
    assert!(!first["links"].as_array().unwrap().is_empty());
    if !cfg!(debug_assertions) {
        assert!(cold.as_millis() < 200, "first call {cold:?}");
        assert!(median.as_millis() < 200, "median {median:?}");
        assert!(p95.as_millis() < 200, "p95 {p95:?}");
    }
}
