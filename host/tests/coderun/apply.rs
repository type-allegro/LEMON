//! RN28 and RN29 (docs/extension.md section 14.8): an approval that cannot write a file leaves the
//! folder as it was, in the approval itself and in the replay of a host start, and says which file
//! and why; and a file keeps its mode.
use super::{
    run::{works_on_half, worktree},
    stopped::tree,
    support::{Client, Rig, goes_on_by_itself, now_ms, two_agents, wait_for, writes},
};
use lemonade_host::{
    api::{ApiError, ApiResult},
    coderun::{CodeRuns, Driven},
    journal::Shared,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    io::ErrorKind,
    path::Path,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

/// A verified Run of two agents on a folder with `zdir/z.txt` and `old.txt`.
fn verified(rig: &mut Rig, files_a: &[(&str, &str)], files_b: &[(&str, &str)]) -> (Client, String) {
    rig.file("zdir/z.txt", "one");
    rig.file("old.txt", "old");
    rig.commit("two files");
    rig.scenario("claude", None, writes(0, files_a));
    rig.scenario("codex", None, writes(0, files_b));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-apply");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    (client, id)
}

/// Stops the host and approves the whole Run in this process, with what `prepare` sets.
pub fn approve_here(
    rig: &mut Rig,
    run: &str,
    prepare: impl FnOnce(&CodeRuns),
) -> Result<Value, ApiError> {
    rig.stop_host();
    let runs = CodeRuns::new(&rig.root);
    prepare(&runs);
    let shared = lemonade_host::journal::Shared::open(&rig.root);
    let call = |method: &str, params: Value| {
        lemonade_host::coderun::call_method(&runs, &shared, method, &params, now_ms())
    };
    let preview = call("coderun.preview", json!({"run": run})).unwrap();
    let approve = json!({"run": run, "digest": preview["digest"], "command": "approve-here"});
    call("coderun.approve", approve)
}

fn code(refusal: &Value) -> &str {
    refusal["data"]["coded"]["code"].as_str().unwrap_or("none")
}

/// The files of the folder by name, without git's.
pub fn listed(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name != ".git")
        .collect();
    names.sort();
    names
}

/// Makes the file impossible to replace, as the system at hand does it: a folder that takes no
/// change (Linux, macOS), a read-only file (Windows).
pub fn lock(rig: &Rig, path: &str, locked: bool) {
    let file = rig.repo.join(path);
    let target = if cfg!(windows) {
        file.as_path()
    } else {
        file.parent().unwrap()
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if locked { 0o555 } else { 0o755 };
        fs::set_permissions(target, fs::Permissions::from_mode(mode)).unwrap();
    }
    #[cfg(not(unix))]
    {
        let mut permissions = fs::metadata(target).unwrap().permissions();
        permissions.set_readonly(locked);
        fs::set_permissions(target, permissions).unwrap();
    }
}

/// The session layer of a host that has not stored yet what an agent said last: this does it.
struct Said(Mutex<Option<Box<dyn FnOnce() + Send>>>);

impl Driven for Said {
    fn call(&self, _journal: &Shared, _method: &str, _params: &Value) -> ApiResult<Value> {
        Ok(json!({}))
    }

    fn catch_up(&self, _journal: &Shared, sessions: &BTreeSet<i64>) {
        assert!(!sessions.is_empty(), "whose words are missing");
        if let Some(store) = self.0.lock().unwrap().take() {
            store();
        }
    }
}

/// An agent has begun a turn by itself, and the person applies the result or lets it be checked on the
/// newer folder before LEMON has looked at that turn (section 14.5), or has even stored it. What it does
/// then is not in the result.
#[test]
fn rn14_a_turn_that_begins_right_before_an_approval_or_a_recheck_is_seen_there() {
    for (method, code, is_stored) in [
        ("coderun.approve", "run.refused.notVerified", true),
        ("coderun.approve", "run.refused.notVerified", false),
        ("coderun.recheck", "run.refused.recheckTooEarly", true),
        ("coderun.recheck", "run.refused.recheckTooEarly", false),
    ] {
        let mut rig = Rig::new();
        let of_a = [("new/deep/a.txt", "from a")];
        let (mut client, id) = verified(&mut rig, &of_a, &[("zdir/z.txt", "from b")]);
        let session = client.show(&id)["agents"][0]["session"].as_i64().unwrap();
        let is_approval = method == "coderun.approve";
        let mut params = json!({"run": id, "command": "here"});
        if is_approval {
            let preview = client.ok("coderun.preview", json!({"run": id}));
            params["digest"] = preview["digest"].clone();
        }
        drop(client);
        rig.stop_host();
        let journal = rig.root.join("journal.sqlite");
        let begins = move || {
            let db = rusqlite::Connection::open(journal).unwrap();
            let turn = "UPDATE sessions SET state='running', process=json_set(process,
                        '$.state', 'running', '$.turn', '2') WHERE id=?1";
            assert_eq!(db.execute(turn, [session]).unwrap(), 1);
        };
        let runs = CodeRuns::new(&rig.root);
        let shared = Arc::new(Shared::open(&rig.root));
        if !is_approval {
            rig.file("old.txt", "saved by the person");
        }
        if !is_stored {
            shared.open_existing();
            let said = Said(Mutex::new(Some(Box::new(begins))));
            runs.connect(Arc::clone(&shared), Arc::new(said));
        } else if is_approval {
            runs.while_it_waits(begins);
        } else {
            begins();
        }
        let refusal =
            lemonade_host::coderun::call_method(&runs, &shared, method, &params, now_ms())
                .unwrap_err();
        assert_eq!(refusal.coded.unwrap().code, code, "stored: {is_stored}");
        assert_eq!(rig.read("zdir/z.txt").as_deref(), Some("one"));
        assert_eq!(rig.read("new/deep/a.txt"), None);
    }
}

/// The same with the program itself: the person applies the result in the moment in which the agent has begun.
#[test]
fn rn14_an_approval_right_after_the_agent_began_a_turn_by_itself_is_refused() {
    let mut rig = Rig::new();
    let began = json!({"write": {"path": "began.txt", "text": "began\n"}});
    let turn = [began, json!({"sleep": 60_000})];
    rig.scenario(
        "claude",
        None,
        goes_on_by_itself(&[("half.txt", "half\n")], 15_000, &turn),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, one, "git --version", "start-began");
    let id = run["id"].as_str().unwrap().to_owned();
    let works = client.wait_run(&id, "the first turn", works_on_half);
    let is_done = json!({"run": id, "agent": "a", "command": "done-began"});
    client.ok("coderun.markDone", is_done);
    client.wait_state(&id, "verified");
    let preview = client.ok("coderun.preview", json!({"run": id}));
    let has_begun = worktree(&works, 0).join("began.txt");
    let limit = Instant::now() + Duration::from_secs(30);
    while !has_begun.exists() {
        assert!(Instant::now() < limit, "the second turn");
        thread::sleep(Duration::from_millis(1));
    }
    let approve = json!({"run": id, "digest": preview["digest"], "command": "approve-began"});
    let refusal = client.rpc("coderun.approve", approve).unwrap_err();
    assert_eq!(code(&refusal), "run.refused.notVerified", "{refusal}");
    assert_eq!(rig.read("half.txt"), None);
}

#[test]
fn rn28_a_read_only_file_stops_the_approval_and_everything_is_back() {
    let mut rig = Rig::new();
    let (mut client, id) = verified(
        &mut rig,
        &[("new/deep/a.txt", "from a"), ("old.txt", "from a")],
        &[("zdir/z.txt", "from b")],
    );
    let before = listed(&rig.repo);
    lock(&rig, "zdir/z.txt", true);
    let refusal = client.approve(&id, None, "approve-locked").unwrap_err();
    lock(&rig, "zdir/z.txt", false);
    assert_eq!(code(&refusal), "run.refused.writeDenied", "{refusal:#}");
    let message = refusal["message"].as_str().unwrap();
    assert!(message.contains("could not write zdir/z.txt"), "{message}");
    assert_eq!(rig.read("old.txt").as_deref(), Some("old"));
    assert_eq!(rig.read("zdir/z.txt").as_deref(), Some("one"));
    assert_eq!(listed(&rig.repo), before, "nothing of the Run is left");
    assert_eq!(listed(&rig.repo.join("zdir")), ["z.txt"]);

    let run = client.show(&id);
    assert_eq!(run["state"], "verified", "{run:#}");
    assert_eq!(run["notice"]["code"], "run.notice.writeDenied");
    assert_eq!(run["notice"]["args"]["path"], "zdir/z.txt");
    assert_eq!(client.kind(&id, "run.applyStopped").len(), 1);
    assert!(client.kind(&id, "run.approved").is_empty());
    // The Run answers again: nothing to recheck, and the same approval applies it now.
    let (_, message) = client.refused(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-1"}),
    );
    assert!(message.contains("has not changed"), "{message}");
    let applied = client.approve(&id, None, "approve-locked").unwrap();
    assert_eq!(
        applied["files"],
        json!(["new/deep/a.txt", "old.txt", "zdir/z.txt"])
    );
    assert_eq!(rig.read("zdir/z.txt").as_deref(), Some("from b"));
    assert_eq!(rig.read("new/deep/a.txt").as_deref(), Some("from a"));
    assert_eq!(client.show(&id)["state"], "approved");
}

#[test]
fn rn28_a_run_that_could_not_be_written_can_be_cancelled_and_rejected() {
    for method in ["coderun.cancel", "coderun.reject"] {
        let mut rig = Rig::new();
        let (mut client, id) = verified(&mut rig, &[("a.txt", "from a")], &[("zdir/z.txt", "b")]);
        lock(&rig, "zdir/z.txt", true);
        client.approve(&id, None, "approve-locked").unwrap_err();
        lock(&rig, "zdir/z.txt", false);
        client.ok(method, json!({"run": id, "command": "end-it"}));
        let state = client.show(&id)["state"].clone();
        assert!(
            state == "cancelled" || state == "rejected",
            "{method}: {state}"
        );
        assert!(rig.read("a.txt").is_none());
    }
}

#[test]
fn rn28_a_full_disk_stops_the_approval_and_everything_is_back() {
    let mut rig = Rig::new();
    let (client, id) = verified(
        &mut rig,
        &[("a.txt", "from a"), ("old.txt", "from a")],
        &[("zdir/z.txt", "from b")],
    );
    drop(client);
    let refusal = approve_here(&mut rig, &id, |runs| {
        runs.fail_write("zdir/z.txt", ErrorKind::StorageFull, false);
    })
    .unwrap_err();
    assert!(
        refusal.message.contains("the disk is full"),
        "{}",
        refusal.message
    );
    assert!(rig.read("a.txt").is_none());
    assert_eq!(rig.read("old.txt").as_deref(), Some("old"));
    let mut client = rig.serve();
    let run = client.show(&id);
    assert_eq!(run["state"], "verified");
    assert_eq!(run["notice"]["code"], "run.notice.writeFull");
    client.approve(&id, None, "approve-again").unwrap();
    assert_eq!(rig.read("zdir/z.txt").as_deref(), Some("from b"));
}

#[test]
fn rn28_when_putting_back_fails_too_the_files_are_named() {
    let mut rig = Rig::new();
    let (client, id) = verified(
        &mut rig,
        &[("a.txt", "from a"), ("old.txt", "from a")],
        &[("zdir/z.txt", "from b")],
    );
    drop(client);
    let refusal = approve_here(&mut rig, &id, |runs| {
        runs.fail_write("zdir/z.txt", ErrorKind::StorageFull, false);
        runs.fail_write("old.txt", ErrorKind::StorageFull, true);
    })
    .unwrap_err();
    assert!(
        refusal
            .message
            .contains("These files hold the task's version: old.txt."),
        "{}",
        refusal.message
    );
    assert_eq!(rig.read("old.txt").as_deref(), Some("from a"));
    assert!(rig.read("a.txt").is_none(), "what can go back goes back");
    let mut client = rig.serve();
    let run = client.show(&id);
    assert_eq!(run["state"], "verified");
    assert_eq!(run["notice"]["code"], "run.notice.writeHalf");
    assert_eq!(run["notice"]["args"]["files"], "old.txt");
    // The folder changed, so the way on is a recheck, or the end of the Run.
    let refused = client.approve(&id, None, "approve-half").unwrap_err();
    assert_eq!(code(&refused), "run.refused.folderChanged");
    client.ok(
        "coderun.reject",
        json!({"run": id, "command": "reject-half"}),
    );
}

#[test]
fn rn28_the_replay_of_a_host_start_puts_everything_back_as_well() {
    let mut rig = Rig::new();
    let (client, id) = verified(
        &mut rig,
        &[("a.txt", "from a"), ("old.txt", "from a")],
        &[("zdir/z.txt", "from b")],
    );
    drop(client);
    approve_here(&mut rig, &id, |runs| runs.crash_after_files(2)).unwrap_err();
    assert_eq!(rig.read("a.txt").as_deref(), Some("from a"));
    assert_eq!(rig.read("old.txt").as_deref(), Some("from a"));
    lock(&rig, "zdir/z.txt", true);
    let mut client = rig.serve();
    let run = client.wait_state(&id, "verified");
    lock(&rig, "zdir/z.txt", false);
    assert_eq!(run["notice"]["code"], "run.notice.writeDenied", "{run:#}");
    assert!(rig.read("a.txt").is_none());
    assert_eq!(rig.read("old.txt").as_deref(), Some("old"));
    assert_eq!(rig.read("zdir/z.txt").as_deref(), Some("one"));
    assert!(client.kind(&id, "run.approved").is_empty());
    client.approve(&id, None, "approve-again").unwrap();
    assert_eq!(rig.read("old.txt").as_deref(), Some("from a"));
}

/// The subset the person applied says what it left out, to the client and in the events.
#[test]
fn rn29_an_approval_of_some_files_names_the_rest() {
    let mut rig = Rig::new();
    let (mut client, id) = verified(
        &mut rig,
        &[("a.txt", "from a"), ("dist/bundle.js", "built")],
        &[("zdir/z.txt", "from b")],
    );
    let some = json!({"run": id, "files": ["a.txt"]});
    let preview = client.ok("coderun.preview", some);
    assert_eq!(preview["rest"], json!(["dist/bundle.js", "zdir/z.txt"]));
    let result = client
        .approve(&id, Some(json!(["a.txt"])), "approve-some")
        .unwrap();
    assert_eq!(result["files"], json!(["a.txt"]));
    assert_eq!(result["rest"], json!(["dist/bundle.js", "zdir/z.txt"]));
    let applied = &client.show(&id)["applied"];
    assert_eq!(applied["rest"], json!(["dist/bundle.js", "zdir/z.txt"]));
    let event = &client.kind(&id, "run.approved")[0]["body"];
    assert_eq!(event["rest"], json!(["dist/bundle.js", "zdir/z.txt"]));
    assert_eq!(event["text"]["code"], "run.event.appliedPart");
    assert_eq!(event["text"]["args"]["left"], "dist/bundle.js, zdir/z.txt");
}

/// Windows keeps no mode of a file.
#[cfg(unix)]
mod modes {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn mode(rig: &Rig, path: &str) -> u32 {
        let meta = fs::metadata(rig.repo.join(path)).unwrap();
        meta.permissions().mode() & 0o777
    }

    fn set(rig: &Rig, path: &str, mode: u32) {
        fs::set_permissions(rig.repo.join(path), fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn rn28_a_file_keeps_its_mode_applied_and_put_back() {
        let mut rig = Rig::new();
        rig.file("run.sh", "echo one");
        rig.file("read.txt", "one");
        set(&rig, "run.sh", 0o755);
        rig.commit("a script");
        let (mut client, id) = verified(
            &mut rig,
            &[("run.sh", "echo two"), ("read.txt", "two")],
            &[("zdir/z.txt", "from b")],
        );
        // git keeps only whether a file can be run: the folder is still at the Run's base.
        set(&rig, "read.txt", 0o440);
        lock(&rig, "zdir/z.txt", true);
        client.approve(&id, None, "approve-modes").unwrap_err();
        lock(&rig, "zdir/z.txt", false);
        assert_eq!(rig.read("run.sh").as_deref(), Some("echo one"));
        assert_eq!(
            (mode(&rig, "run.sh"), mode(&rig, "read.txt")),
            (0o755, 0o440)
        );
        client.approve(&id, None, "approve-modes").unwrap();
        assert_eq!(rig.read("run.sh").as_deref(), Some("echo two"));
        assert_eq!(rig.read("read.txt").as_deref(), Some("two"));
        assert_eq!(
            (mode(&rig, "run.sh"), mode(&rig, "read.txt")),
            (0o755, 0o440)
        );
    }
}

/// Another program, a virus scanner most of all, holds a file for a moment: LEMON waits for it, in the
/// approval and while it puts back. One that is held for good is a file that cannot be written.
#[test]
fn rn28_a_file_held_for_a_moment_stops_nothing() {
    let mut rig = Rig::new();
    let (client, id) = verified(
        &mut rig,
        &[("a.txt", "from a"), ("old.txt", "from a")],
        &[("zdir/z.txt", "from b")],
    );
    drop(client);
    let before = tree(&rig.repo);
    let refusal = approve_here(&mut rig, &id, |runs| {
        runs.fail_tries("a.txt", ErrorKind::ResourceBusy, false, 3);
        runs.fail_tries("old.txt", ErrorKind::ResourceBusy, true, 4);
        runs.fail_write("zdir/z.txt", ErrorKind::ResourceBusy, false);
    })
    .unwrap_err();
    // a.txt was written, and old.txt went back: only the last one was held for good.
    let coded = refusal.coded.unwrap();
    assert_eq!(coded.code, "run.refused.writeDenied");
    assert_eq!(coded.args["path"], "zdir/z.txt");
    assert_eq!(tree(&rig.repo), before);
    approve_here(&mut rig, &id, |runs| {
        for path in ["a.txt", "old.txt", "zdir/z.txt"] {
            runs.fail_tries(path, ErrorKind::ResourceBusy, false, 5);
        }
    })
    .unwrap();
    assert_eq!(rig.read("old.txt").as_deref(), Some("from a"));
    assert_eq!(rig.read("zdir/z.txt").as_deref(), Some("from b"));
}

/// What stood in a file that could not be put back stays with LEMON as long as it is the only copy, and
/// goes when the Run is over and the person has it again.
#[test]
fn rn28_the_copy_of_a_file_goes_when_the_person_has_it_back() {
    let mut rig = Rig::new();
    rig.file("done.txt", "in git");
    rig.file("zdir/z.txt", "one");
    rig.file("old.txt", "old");
    rig.commit("files");
    // No commit holds this one.
    rig.file("old.txt", "not committed");
    let agent = [("old.txt", "from a"), ("done.txt", "from a")];
    rig.scenario("claude", None, writes(0, &agent));
    rig.scenario("codex", None, writes(0, &[("zdir/z.txt", "from b")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-left");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    drop(client);
    rig.stop_host();
    approve_here(&mut rig, &id, |runs| {
        runs.fail_write("zdir/z.txt", ErrorKind::StorageFull, false);
        runs.fail_write("old.txt", ErrorKind::StorageFull, true);
        runs.fail_write("done.txt", ErrorKind::StorageFull, true);
    })
    .unwrap_err();
    let tmp = rig.root.join("tmp/coderun");
    let left = tmp.join(format!("apply-{id}.left"));
    let names = |dir: &Path| match fs::read_dir(dir) {
        Ok(entries) => {
            let mut names: Vec<String> = entries
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|name| name.contains("apply") || dir != tmp)
                .collect();
            names.sort();
            names
        }
        Err(_) => Vec::new(),
    };
    assert_eq!(names(&left), ["done.txt", "old.txt"]);
    let passed = |done: &dyn Fn() -> bool, what: &str| {
        wait_for(Duration::from_secs(60), what, || done().then_some(()));
    };
    // The Run is not over: its copies stay, though git has one of them. The copies of an approval
    // no journal knows of are looked at in the same pass: the folder has one, nobody the other.
    let kept = tmp.join("apply-cr-zz");
    fs::create_dir_all(&kept).unwrap();
    let list = json!({"repo": rig.repo, "files": ["zdir/z.txt", "deep/gone.txt"]});
    fs::write(kept.join("list.json"), list.to_string()).unwrap();
    fs::write(kept.join("0"), "one").unwrap();
    fs::write(kept.join("1"), "the only one").unwrap();
    let mut client = rig.serve();
    passed(&|| !kept.exists(), "the copies of no approval");
    let rescued = tmp.join("apply-cr-zz.left");
    assert_eq!(names(&rescued), ["deep"]);
    let only = fs::read_to_string(rescued.join("deep/gone.txt")).unwrap();
    assert_eq!(only, "the only one");
    assert_eq!(names(&left), ["done.txt", "old.txt"]);
    // Over: the last commit has done.txt, and nobody else has what stood in old.txt.
    let reject = json!({"run": id, "command": "reject-left"});
    client.ok("coderun.reject", reject);
    passed(&|| names(&left) == ["old.txt"], "the copy git has");
    assert_eq!(
        fs::read_to_string(left.join("old.txt")).unwrap(),
        "not committed"
    );
    drop(client);
    rig.stop_host();
    // The next host knows no such Run any more: the only copy stays, until the person has it.
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.execute("DELETE FROM coderuns WHERE id=?1", [&id])
        .unwrap();
    drop(db);
    fs::remove_dir_all(&rescued).unwrap();
    fs::create_dir_all(&kept).unwrap();
    let client = rig.serve();
    passed(&|| !kept.exists(), "a pass");
    assert_eq!(names(&left), ["old.txt"]);
    drop(client);
    rig.stop_host();
    fs::copy(left.join("old.txt"), rig.repo.join("old.txt")).unwrap();
    let _client = rig.serve();
    passed(&|| names(&tmp).is_empty(), "the last copy");
}
