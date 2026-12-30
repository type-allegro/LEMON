//! What the host does for the window of a paired computer (docs/inside.md section 9.3): the name that a
//! repository has on every computer, and a place beside the window here.
use crate::support::{Rig, text};
use lemonade_host::app::{self, lease::Window, projects};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};

/// Runs git in `folder` with no configuration of this computer.
fn git(folder: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=Person",
            "-c",
            "user.email=person@localhost",
        ])
        .args(["-c", "protocol.file.allow=always"])
        .args(args)
        .current_dir(folder)
        .env("GIT_CONFIG_GLOBAL", folder.join("no-config"))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// Commits a file with `text` and says the name of the commit.
fn commit(folder: &Path, text: &str) -> String {
    fs::write(folder.join("a.txt"), text).unwrap();
    git(folder, &["add", "-A"]);
    git(folder, &["commit", "-q", "-m", text]);
    git(folder, &["rev-parse", "HEAD"])
}

/// What git says at last of the repository of a folder.
fn repo(folder: &Path) -> Option<String> {
    projects::repo(&text(folder), Duration::from_secs(20))
}

#[test]
fn a_repository_has_the_name_of_its_first_commit_however_its_branches_are_kept() {
    let rig = Rig::new();
    let main = rig.folder("main");
    assert_eq!(repo(&main), None, "no repository");
    git(&main, &["init", "-q", "-b", "main"]);
    assert_eq!(repo(&main), None, "no commit");
    let first = commit(&main, "one");
    assert_eq!(repo(&main), Some(first.clone()));
    commit(&main, "two");
    // The names of the branches in one file, a detached head, a clone and a linked worktree.
    let clones = rig.folder("clones");
    let source = text(&main);
    git(&clones, &["clone", "-q", &source, "packed"]);
    git(&clones, &["clone", "-q", &source, "detached"]);
    git(&clones.join("packed"), &["pack-refs", "--all"]);
    git(&clones.join("detached"), &["checkout", "-q", "HEAD~1"]);
    git(
        &main,
        &["worktree", "add", "-q", "-b", "other", "../linked"],
    );
    for name in ["packed", "detached"] {
        assert_eq!(repo(&clones.join(name)), Some(first.clone()), "{name}");
    }
    let linked = rig.file("codex", "c-1", &rig.folder("linked"));
    assert_eq!(rig.call(&linked)["project"]["repo"], json!(first));

    // The end of a history that was cloned without its beginning says nothing of it.
    let url = format!("file://{source}");
    git(&clones, &["clone", "-q", "--depth", "1", &url, "short"]);
    let short = clones.join("short");
    assert_eq!(repo(&short), None);
    git(&short, &["fetch", "-q", "--unshallow"]);
    assert_eq!(repo(&short), Some(first));

    // Another repository in the same folder.
    fs::remove_dir_all(main.join(".git")).unwrap();
    assert_eq!(repo(&main), None);
    git(&main, &["init", "-q", "-b", "main"]);
    let anew = commit(&main, "three");
    assert_eq!(repo(&main), Some(anew));
}

#[test]
fn of_several_beginnings_the_first_one_in_the_order_of_git_counts_on_every_computer() {
    let rig = Rig::new();
    let main = rig.folder("main");
    git(&main, &["init", "-q", "-b", "main"]);
    commit(&main, "one");
    git(&main, &["checkout", "-q", "--orphan", "other"]);
    commit(&main, "two");
    git(
        &main,
        &[
            "merge",
            "-q",
            "--allow-unrelated-histories",
            "-X",
            "ours",
            "-m",
            "Both",
            "main",
        ],
    );
    let all = git(&main, &["rev-list", "--max-parents=0", "HEAD"]);
    assert_eq!(all.lines().count(), 2);
    let clones = rig.folder("clones");
    git(&clones, &["clone", "-q", &text(&main), "clone"]);
    let first = all.lines().next().map(str::to_owned);
    assert_eq!(repo(&main), first);
    assert_eq!(repo(&clones.join("clone")), first);
}

/// git is not asked at every request: it reads the beginning of a history once.
#[test]
fn a_known_repository_is_not_read_again() {
    let rig = Rig::new();
    let main = rig.folder("main");
    git(&main, &["init", "-q", "-b", "main"]);
    let first = commit(&main, "one");
    assert_eq!(repo(&main), Some(first.clone()));
    commit(&main, "two");
    // No git can read it any more, and the branch names a commit still.
    fs::remove_dir_all(main.join(".git/objects")).unwrap();
    assert_eq!(projects::repo(&text(&main), Duration::ZERO), Some(first));
}

fn window(project: Option<&Value>) -> Window {
    Window {
        pid: 5,
        version: "0.1.0".to_owned(),
        visible: true,
        focused: true,
        project: project.map(|project| project.as_str().unwrap().to_owned()),
    }
}

/// The connections of the two windows.
const HERE: u64 = 1;
const THERE: u64 = 2;

#[test]
fn a_window_of_another_computer_is_told_of_changes_and_shows_no_project_here() {
    let rig = Rig::new();
    let shop = rig.repo("shop");
    let file = rig.file("codex", "c-1", &shop);
    let project = rig.call(&file)["project"]["id"].clone();
    let attach = json!({ "pid": 0, "version": "0.1.0", "visible": true });
    let attached = app::attach_far(&rig.app, THERE, &attach).unwrap();
    assert_eq!(attached["app"], app::CONTRACT);
    let beats = |conn: u64, project: &Value| {
        let params = json!({ "visible": true, "focused": true, "project": project });
        app::call_method(
            &rig.app,
            &rig.journal,
            conn,
            "app.beat",
            &params,
            rig.now.get(),
        )
    };
    beats(THERE, &project).unwrap();
    rig.look();
    assert_eq!(
        rig.projects()[0]["opened"],
        Value::Null,
        "nobody opened it here"
    );
    assert_eq!(
        rig.call(&file)["window"],
        false,
        "a call opens the window here"
    );
    let refused = beats(HERE, &project).unwrap_err();
    assert_eq!(refused.message, "No window is attached to this host.");
    // Another branch in the folder has no row that says so.
    let seq = rig.ok("app.state", json!({}))["seq"].clone();
    fs::write(shop.join(".git/HEAD"), "ref: refs/heads/other\n").unwrap();
    rig.look();
    let told = rig.ok("app.state", json!({ "after": seq }));
    assert!(told["seq"].as_i64() > seq.as_i64());
    assert_eq!(told["projects"][0]["branch"], "other");

    rig.app
        .lease
        .attach(HERE, window(Some(&project)), Instant::now());
    rig.look();
    assert!(rig.projects()[0]["opened"].is_i64());
    assert_eq!(rig.call(&file)["window"], true);
}
