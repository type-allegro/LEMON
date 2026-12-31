//! What stands in the person's folder at the paths a Run writes (docs/extension.md section 14.5),
//! whatever git thinks of it: ignored, untracked, or left out of what git looks at. A Run replaces
//! none of it that its base did not have, and a revert takes none of it away.
use super::{
    apply::approve_here,
    slow::SlowGit,
    stopped::tree,
    support::{Client, Rig, two_agents, unreadable, writes},
};
use serde_json::{Value, json};
use std::{fs, path::Path};

/// As `writes`, and the agent then runs `commands` in its worktree.
pub fn does(files: &[(&str, &str)], commands: &[&str]) -> Value {
    let mut steps = writes(0, files);
    let list = steps.as_array_mut().unwrap();
    let last = list.len() - 1;
    for command in commands.iter().rev() {
        list.insert(last, json!({"run": command}));
    }
    steps
}

/// Starts a Run of two agents and waits until it is verified: its workspace and its ID.
pub fn verified(rig: &mut Rig) -> (Client, String, String) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-folder");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    (client, workspace, id)
}

/// Previews and applies the revert of `target`; what it answers.
pub fn revert(client: &mut Client, workspace: &str, target: Value, change: &str) -> Value {
    let target = json!({"workspace": workspace, "target": target});
    let preview = client.ok("revert.preview", target);
    assert_eq!(preview["ok"], true, "{preview:#}");
    let apply = json!({"workspace": workspace, "preview": preview["id"],
                       "digest": preview["digest"], "retire": [], "change": change});
    client.ok("revert.apply", apply)
}

/// A verified Run that adds paths the folder ignores.
fn adds_ignored(rig: &mut Rig) -> (Client, String, String) {
    rig.file(".gitignore", ".env\n/cache\n/build\n/data\n/empty.txt\n");
    rig.commit("ignored");
    rig.scenario(
        "claude",
        None,
        does(
            &[
                (".env", "KEY=run\n"),
                ("build", "from a\n"),
                ("cache/a.txt", "from a\n"),
                ("data/a.txt", "from a\n"),
                ("empty.txt", ""),
            ],
            &["git add -f .env build cache data empty.txt"],
        ),
    );
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    verified(rig)
}

fn clear(path: &Path) {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path).unwrap(),
        Ok(_) => fs::remove_file(path).unwrap(),
        Err(_) => {}
    }
}

/// Approves the whole Run: refused, with `path` named, and nothing in the folder changes.
#[track_caller]
fn refused(rig: &Rig, client: &mut Client, run: &str, path: &str, when: &str) {
    let before = tree(&rig.repo);
    let refusal = client.approve(run, None, "approve-folder").unwrap_err();
    let coded = &refusal["data"]["coded"];
    assert_eq!(
        coded["code"], "run.refused.folderChanged",
        "{when}: {refusal:#}"
    );
    assert_eq!(coded["args"]["paths"], path, "{when}");
    assert_eq!(refusal["data"]["kind"], "stale", "{when}");
    assert_eq!(tree(&rig.repo), before, "{when}");
    let shown = client.show(run);
    assert_eq!(shown["state"], "verified", "{when}");
    assert_eq!(shown["stale"], true, "{when}: Recheck is offered");
    assert_eq!(shown["stalePaths"], json!([path]), "{when}");
    assert!(client.kind(run, "run.approving").is_empty(), "{when}");
}

type Case = (&'static str, &'static str, &'static str, fn(&Rig));

/// RN34
#[test]
fn rn34_a_run_never_replaces_a_file_git_did_not_show_it() {
    let mut rig = Rig::new();
    let (mut client, workspace, id) = adds_ignored(&mut rig);
    let elsewhere = rig.base.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    #[allow(unused_mut)]
    let mut cases: Vec<Case> = vec![
        ("other bytes", ".env", ".env", |rig| {
            rig.file(".env", "KEY=mine\n");
        }),
        ("a file where a folder is to be", "cache", "cache", |rig| {
            rig.file("cache", "mine\n");
        }),
        ("a folder with files", "build", "build/out/x.js", |rig| {
            rig.file("build/out/x.js", "mine\n");
        }),
    ];
    #[cfg(unix)]
    {
        use std::os::unix::fs::{PermissionsExt, symlink};
        cases.push(("another right to run", ".env", ".env", |rig| {
            rig.file(".env", "KEY=run\n");
            let program = fs::Permissions::from_mode(0o755);
            fs::set_permissions(rig.repo.join(".env"), program).unwrap();
        }));
        cases.push(("a link to the same bytes", ".env", ".env", |rig| {
            fs::write(rig.base.join("elsewhere/env"), "KEY=run\n").unwrap();
            symlink(rig.base.join("elsewhere/env"), rig.repo.join(".env")).unwrap();
        }));
        cases.push(("a link to another folder", "data", "data", |rig| {
            symlink(rig.base.join("elsewhere"), rig.repo.join("data")).unwrap();
        }));
    }
    for (when, path, named, put) in cases {
        put(&rig);
        let preview = client.ok("coderun.preview", json!({"run": id}));
        assert_eq!(preview["changed"], json!([named]), "{when}");
        assert_eq!(preview["files"][0]["path"], ".env", "{preview:#}");
        assert_eq!(preview["files"][0]["status"], "added");
        refused(&rig, &mut client, &id, named, when);
        clear(&rig.repo.join(path));
        // The pass that looks at the folder says it is as it was.
        client.wait_run(&id, "a folder at the base", |r| r["stale"] == false);
    }
    assert!(
        !elsewhere.join("a.txt").exists(),
        "nothing went through the link"
    );

    // The pass finds it without an approval, too.
    rig.file(".env", "KEY=mine\n");
    let run = client.wait_run(&id, "a stale Run", |r| r["stale"] == true);
    assert_eq!(run["stalePaths"], json!([".env"]));

    // The same bytes are no conflict, and they stay when the Run is reverted.
    rig.file(".env", "KEY=run\n");
    rig.file("empty.txt", "");
    let preview = client.ok("coderun.preview", json!({"run": id}));
    assert_eq!(preview["changed"], json!([]));
    client.wait_run(&id, "a folder at the base", |r| r["stale"] == false);
    client.approve(&id, None, "approve-same").unwrap();
    assert_eq!(rig.read("cache/a.txt").as_deref(), Some("from a\n"));
    let run = json!({"kind": "run", "run": id});
    let done = revert(&mut client, &workspace, run, "revert-same");
    let reverted = done["files"].as_array().unwrap().iter();
    let mut reverted: Vec<&str> = reverted.map(|f| f.as_str().unwrap()).collect();
    reverted.sort_unstable();
    assert_eq!(reverted, ["b.txt", "build", "cache/a.txt", "data/a.txt"]);
    assert_eq!(rig.read(".env").as_deref(), Some("KEY=run\n"));
    assert_eq!(rig.read("empty.txt").as_deref(), Some(""));
    assert!(rig.read("b.txt").is_none() && rig.read("cache/a.txt").is_none());
}

/// The person leaves the file out: the rest is applied, and the file stays.
#[test]
fn rn34_a_run_is_applied_without_the_file_that_is_in_the_way() {
    let mut rig = Rig::new();
    let (mut client, _, id) = adds_ignored(&mut rig);
    rig.file(".env", "KEY=mine\n");
    let files = json!(["b.txt", "cache/a.txt"]);
    let result = client.approve(&id, Some(files), "approve-rest").unwrap();
    assert_eq!(
        result["rest"],
        json!([".env", "build", "data/a.txt", "empty.txt"])
    );
    assert_eq!(rig.read(".env").as_deref(), Some("KEY=mine\n"));
    assert_eq!(rig.read("cache/a.txt").as_deref(), Some("from a\n"));
}

/// Recheck builds on the person's file: the agent's version meets it there, and once the agent has
/// worked on it the approval changes the file, and a revert gives the person's back.
#[test]
fn rn34_a_recheck_starts_from_the_file_that_was_in_the_way() {
    let mut rig = Rig::new();
    let (mut client, workspace, id) = adds_ignored(&mut rig);
    rig.file(".env", "KEY=mine\n");
    refused(&rig, &mut client, &id, ".env", "before the recheck");
    let next = client.ok(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-1"}),
    );
    let next = next["id"].as_str().unwrap().to_owned();
    let run = client.wait_run(&next, "the end of the picks", |r| {
        r["agents"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["state"] == "failed" || a["state"] == "done")
    });
    assert_eq!(run["agents"][0]["state"], "failed", "{run:#}");
    let failure = &run["agents"][0]["failure"];
    assert!(
        failure.to_string().contains("run.attempt.pickFailed"),
        "{failure:#}"
    );
    let retry = json!({"run": next, "agent": run["agents"][0]["id"], "command": "retry-1"});
    client.ok("coderun.retry", retry);
    client.wait_state(&next, "verified");
    let preview = client.ok("coderun.preview", json!({"run": next}));
    assert_eq!(preview["files"][0]["path"], ".env");
    assert_eq!(preview["files"][0]["status"], "modified");
    assert_eq!(preview["changed"], json!([]));
    // What the person saves there later is a change of the folder, as in any file of the base.
    rig.file(".env", "KEY=later\n");
    refused(&rig, &mut client, &next, ".env", "after the recheck");
    rig.file(".env", "KEY=mine\n");
    client.approve(&next, None, "approve-next").unwrap();
    assert_eq!(rig.read(".env").as_deref(), Some("KEY=run\n"));
    let run = json!({"kind": "run", "run": next});
    revert(&mut client, &workspace, run, "revert-next");
    assert_eq!(rig.read(".env").as_deref(), Some("KEY=mine\n"));
}

/// A tracked file git was told not to look at.
#[test]
fn rn34_a_file_git_was_told_not_to_look_at_is_looked_at() {
    let mut rig = Rig::new();
    rig.file("local.conf", "one\n");
    rig.file("other.conf", "one\n");
    rig.commit("configurations");
    rig.scenario("claude", None, writes(0, &[("local.conf", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("other.conf", "from b\n")]));
    let (mut client, _, id) = verified(&mut rig);
    for (flag, path) in [
        ("assume-unchanged", "local.conf"),
        ("skip-worktree", "other.conf"),
    ] {
        rig.git(&["update-index", &format!("--{flag}"), path]);
        rig.file(path, "mine\n");
        assert_eq!(rig.git(&["status", "--porcelain"]), "");
        refused(&rig, &mut client, &id, path, flag);
        rig.file(path, "one\n");
        client.wait_run(&id, "a folder at the base", |r| r["stale"] == false);
    }
    client.approve(&id, None, "approve-flags").unwrap();
    assert_eq!(rig.read("local.conf").as_deref(), Some("from a\n"));
}

/// The kind and the right to run of a file count as its bytes do. A checkout on Windows has neither.
#[cfg(unix)]
#[test]
fn rn34_a_file_that_became_a_program_or_a_link_is_a_change_of_the_folder() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let mut rig = Rig::new();
    rig.file("tool.sh", "echo one\n");
    rig.commit("a script");
    rig.file("notes.txt", "one\n");
    rig.file("twin.txt", "one\n");
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let (mut client, _, id) = verified(&mut rig);
    let set = |path: &str, mode| {
        fs::set_permissions(rig.repo.join(path), fs::Permissions::from_mode(mode)).unwrap();
    };
    for path in ["tool.sh", "notes.txt"] {
        set(path, 0o755);
        refused(&rig, &mut client, &id, path, "a program");
        set(path, 0o644);
        client.wait_run(&id, "a folder at the base", |r| r["stale"] == false);
    }
    clear(&rig.repo.join("notes.txt"));
    symlink("twin.txt", rig.repo.join("notes.txt")).unwrap();
    refused(&rig, &mut client, &id, "notes.txt", "a link");
}

/// The folder is compared with the base again when it looks another way than at the last comparison
/// (section 14.5). What came into it while it was compared is not what that look saw: the answer is
/// not kept for it, or a folder that looks so once more would have it for ever.
#[test]
fn rn34_a_folder_that_changes_while_it_is_compared_is_compared_again() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let (mut client, _, id) = verified(&mut rig);
    let (first, second) = (rig.repo.join("first.txt"), rig.repo.join("second.txt"));
    fs::write(&first, "mine\n").unwrap();
    client.wait_run(&id, "a file of the person", |r| {
        r["stalePaths"] == json!(["first.txt"])
    });
    // The folder is at the base again, and the comparison of that waits where it asks for the files
    // git does not track, while another file comes.
    git.rules(&["hold ls-files -z --others"]);
    fs::remove_file(&first).unwrap();
    git.held("ls-files -z --others", 1);
    fs::write(&second, "mine\n").unwrap();
    git.rules(&[]);
    client.wait_run(&id, "the file that came meanwhile", |r| {
        r["stalePaths"] == json!(["second.txt"])
    });
    fs::remove_file(&second).unwrap();
    client.wait_run(&id, "a folder at the base", |r| r["stale"] == false);
}

/// A folder without a file of its own stands where the Run writes a file: git tells of none, a recheck
/// can take none into its base, and no file can be renamed over one.
#[test]
fn rn34_a_folder_in_the_place_of_a_file_is_named_beforehand() {
    let mut rig = Rig::new();
    let (mut client, _, id) = adds_ignored(&mut rig);
    let empty: fn(&Rig) = |rig| fs::create_dir(rig.repo.join("build")).unwrap();
    let below: fn(&Rig) = |rig| fs::create_dir_all(rig.repo.join("build/a/b")).unwrap();
    let other: fn(&Rig) = |rig| {
        fs::create_dir_all(rig.repo.join("build/.git")).unwrap();
        fs::write(rig.repo.join("build/mine.txt"), "mine").unwrap();
    };
    let cases = [
        ("an empty folder", "build/", empty),
        ("an empty folder below", "build/a/b/", below),
        ("a repository of its own", "build/", other),
    ];
    for (when, path, make) in cases {
        make(&rig);
        let before = tree(&rig.repo);
        let preview = client.ok("coderun.preview", json!({"run": id}));
        assert_eq!(preview["changed"], json!([path]), "{when}");
        let refusal = client.approve(&id, None, "approve-in-place").unwrap_err();
        let coded = &refusal["data"]["coded"];
        assert_eq!(coded["code"], "run.refused.folderInPlace", "{when}");
        assert_eq!(coded["args"]["paths"], path, "{when}");
        assert_eq!(tree(&rig.repo), before, "{when}");
        assert!(client.kind(&id, "run.approving").is_empty(), "{when}");
        // A recheck would meet it again: it is offered by a stale Run only.
        assert_eq!(client.show(&id)["stale"], false, "{when}");
        clear(&rig.repo.join("build"));
    }
    // With a file of the person's in it, that file is what changed.
    fs::create_dir_all(rig.repo.join("build/a/b")).unwrap();
    fs::write(rig.repo.join("build/z.txt"), "mine").unwrap();
    refused(&rig, &mut client, &id, "build/z.txt", "a file in it");
    clear(&rig.repo.join("build"));
    client.approve(&id, None, "approve-in-place").unwrap();
    assert_eq!(rig.read("build").as_deref(), Some("from a\n"));
}

/// What cannot be read is no missing file.
#[test]
fn rn34_a_file_that_cannot_be_read_is_named_beforehand() {
    let mut rig = Rig::new();
    let (mut client, _, id) = adds_ignored(&mut rig);
    let env = rig.repo.join(".env");
    fs::write(&env, "KEY=run\n").unwrap();
    let _closed = unreadable(&env);
    // The user root reads it all the same.
    if fs::read(&env).is_err() {
        let preview = client.ok("coderun.preview", json!({"run": id}));
        assert_eq!(preview["changed"], json!([".env"]));
        client.approve(&id, None, "approve-unread").unwrap_err();
        assert!(client.kind(&id, "run.approving").is_empty());
        assert!(rig.read("build").is_none());
    }
}

/// What could not be read may be read a moment after, and nothing else in the folder changed (RN36).
#[test]
fn rn36_a_run_is_not_stale_once_the_place_of_its_file_can_be_read_again() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("conf/a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let (mut client, _, id) = verified(&mut rig);
    let conf = rig.repo.join("conf");
    // At once: a look between the two would find a place that can be read.
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        fs::DirBuilder::new().mode(0o000).create(&conf).unwrap();
        // The user root reads it all the same.
        if fs::read_dir(&conf).is_err() {
            client.wait_run(&id, "stale", |r| r["stalePaths"] == json!(["conf/a.txt"]));
        }
        fs::set_permissions(&conf, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
        const DELETE: u32 = 0x0001_0000;
        fs::create_dir(&conf).unwrap();
        let held = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .access_mode(0x4000_0000 | DELETE)
            .share_mode(0)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
            .open(conf.join("a.txt"))
            .unwrap();
        client.wait_run(&id, "stale", |r| r["stalePaths"] == json!(["conf/a.txt"]));
        drop(held);
    }
    client.wait_run(&id, "as it was", |r| r["stale"] == false);
}

/// An approval waits long for its turn after it looked at the folder: it looks again, at every path.
#[test]
fn rn34_a_file_saved_while_an_approval_waits_is_seen_before_it_writes() {
    let mut rig = Rig::new();
    let (client, _, id) = adds_ignored(&mut rig);
    drop(client);
    let env = rig.repo.join(".env");
    let refusal = approve_here(&mut rig, &id, move |runs| {
        runs.while_it_waits(move || {
            fs::write(&env, "KEY=mine\n").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(1100));
        });
    })
    .unwrap_err();
    let coded = refusal.coded.unwrap();
    assert_eq!(coded.code, "run.refused.folderChanged");
    assert_eq!(coded.args, json!({"paths": ".env"}));
    let mut client = rig.serve();
    assert!(client.kind(&id, "run.approving").is_empty());
    assert_eq!(rig.read(".env").as_deref(), Some("KEY=mine\n"));
}
