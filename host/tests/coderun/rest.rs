//! RN39 (docs/extension.md section 14.5): what a partial approval leaves out is a Run of its own that
//! waits for the person. It is made by git alone, applied like any other result, and gone only when the
//! person says so.
use super::support::{Client, Rig, blocked, now_ms, two_agents, unreadable, writes};
use lemonade_host::{
    api::ApiResult,
    coderun::{CodeRuns, call_method},
    journal::Shared,
};
use serde_json::{Value, json};
use std::{fs, path::Path, thread, time::Duration};

const PASSES: &str = "git --version";

/// A verified Run of two agents: Claude Code wrote `a`, Codex `b`.
fn verified(
    rig: &mut Rig,
    a: &[(&str, &str)],
    b: &[(&str, &str)],
    verify: &str,
) -> (Client, String, String) {
    rig.scenario("claude", None, writes(0, a));
    rig.scenario("codex", None, writes(0, b));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), verify, "start-rest");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    (client, workspace, id)
}

/// Applies `files` of a Run and returns the Run of what they leave out, as it is stored.
fn apply_part(client: &mut Client, run: &str, files: &Value, command: &str) -> String {
    client.approve(run, Some(files.clone()), command).unwrap();
    rest_of(client, run)
}

fn rest_of(client: &mut Client, run: &str) -> String {
    let shown = client.show(run);
    assert_eq!(shown["state"], "approved");
    let rest = shown["successor"].as_str();
    rest.unwrap_or_else(|| panic!("no Run of the rest: {shown:#}"))
        .to_owned()
}

fn runs(client: &mut Client, workspace: &str) -> usize {
    let list = client.ok("coderun.list", json!({"workspace": workspace}));
    list["runs"].as_array().unwrap().len()
}

/// Whether git still has a copy of a Run.
fn has_copies(rig: &Rig, run: &str) -> bool {
    rig.worktrees().iter().any(|dir| dir.contains(run))
}

fn recheck(client: &mut Client, run: &str, command: &str) -> String {
    let next = client.ok("coderun.recheck", json!({"run": run, "command": command}));
    next["id"].as_str().unwrap().to_owned()
}

fn code(refusal: &Value) -> &str {
    refusal["data"]["coded"]["code"].as_str().unwrap_or("none")
}

fn paths(preview: &Value) -> Vec<&str> {
    let files = preview["files"].as_array().unwrap().iter();
    files.map(|f| f["path"].as_str().unwrap()).collect()
}

#[test]
fn rn39_what_a_part_leaves_out_waits_and_is_applied_later() {
    let mut rig = Rig::new();
    rig.file("old.txt", "old\n");
    rig.commit("a file");
    let a = [("a.txt", "from a\n"), ("dist/app.js", "built\n")];
    let (mut client, workspace, id) = verified(&mut rig, &a, &[("old.txt", "from b\n")], PASSES);
    let whole = client.show(&id);
    let began = rig.agent_pids().len();
    let some = json!(["a.txt"]);
    let result = client.approve(&id, Some(some), "apply-a").unwrap();
    assert_eq!(result["rest"], json!(["dist/app.js", "old.txt"]));
    let said = &client.kind(&id, "run.approved")[0]["body"]["text"];
    assert_eq!(
        said["text"],
        "Applied 1 file to main, once. 2 files wait: dist/app.js, old.txt."
    );

    let rest = rest_of(&mut client, &id);
    assert_eq!(result["run"]["successor"], rest.as_str());
    let run = client.wait_state(&rest, "verified");
    let left = json!({"of": id, "applied": ["a.txt"], "files": ["dist/app.js", "old.txt"]});
    assert_eq!(run["rest"], left);
    for member in ["title", "task", "verify", "workspace"] {
        assert_eq!(run[member], whole[member], "{member}");
    }
    assert!(whole.get("rest").is_none(), "only a rest says so");
    assert_eq!(run["verification"]["passed"], true, "the whole is checked");
    assert_eq!(rig.agent_pids().len(), began, "no agent runs for it");

    // The preview is against the folder as it is, and changes nothing.
    let preview = client.ok("coderun.preview", json!({"run": rest}));
    assert_eq!(paths(&preview), ["dist/app.js", "old.txt"]);
    assert_eq!(preview["files"][0]["status"], "added");
    assert_eq!(preview["files"][1]["status"], "modified");
    assert_eq!(preview["changed"], json!([]));
    assert!(rig.read("dist/app.js").is_none());

    let result = client.approve(&rest, None, "apply-rest").unwrap();
    assert_eq!(result["rest"], json!([]));
    for (path, text) in [
        ("a.txt", "from a\n"),
        ("dist/app.js", "built\n"),
        ("old.txt", "from b\n"),
    ] {
        assert_eq!(rig.read(path).as_deref(), Some(text), "{path}");
    }
    assert!(client.show(&rest)["successor"].is_null());
    assert_eq!(runs(&mut client, &workspace), 2);
    client.wait_run(&rest, "the end of every copy", |_| {
        rig.worktrees().len() == 1 && rig.run_branches().is_empty()
    });
}

#[test]
fn rn39_an_approval_of_the_whole_result_leaves_no_rest() {
    let mut rig = Rig::new();
    let (mut client, workspace, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        PASSES,
    );
    let all = json!(["a.txt", "b.txt"]);
    let result = client.approve(&id, Some(all), "apply-all").unwrap();
    assert_eq!(result["rest"], json!([]));
    assert!(client.show(&id)["successor"].is_null());
    assert_eq!(runs(&mut client, &workspace), 1);
}

#[test]
fn rn39_a_folder_that_changed_refuses_the_rest_until_it_is_checked_again() {
    let mut rig = Rig::new();
    let (mut client, workspace, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        PASSES,
    );
    let began = rig.agent_pids().len();
    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    client.wait_state(&rest, "verified");
    rig.file("README.md", "changed by the person\n");
    let refusal = client.approve(&rest, None, "too-early").unwrap_err();
    assert_eq!(refusal["data"]["kind"], "stale");
    assert_eq!(code(&refusal), "run.refused.folderChanged");
    assert!(rig.read("b.txt").is_none(), "nothing was written");

    let next = recheck(&mut client, &rest, "again");
    let run = client.wait_state(&next, "verified");
    let left = json!({"of": id, "applied": ["a.txt"], "files": ["b.txt"]});
    assert_eq!(run["rest"], left, "it is still the rest of the same result");
    assert_eq!(rig.agent_pids().len(), began, "no agent runs for it");
    client.approve(&next, None, "apply-rest").unwrap();
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b\n"));
    assert_eq!(
        rig.read("README.md").as_deref(),
        Some("changed by the person\n")
    );
    assert_eq!(runs(&mut client, &workspace), 3);
}

/// The file that was left out is the person's own now: the result does not fit, and stays until the
/// person takes the change back or discards it.
#[test]
fn rn39_a_rest_that_does_not_fit_the_folder_is_not_lost() {
    let mut rig = Rig::new();
    let (mut client, _, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        PASSES,
    );
    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    client.wait_state(&rest, "verified");
    rig.file("b.txt", "mine\n");
    let next = recheck(&mut client, &rest, "again-1");
    let run = client.wait_run(&next, "a result that does not fit", |r| {
        r["state"] == "blocked"
    });
    assert_eq!(run["rest"]["files"], json!(["b.txt"]));
    let failure = &run["agents"][1]["failure"];
    assert_eq!(failure["code"], "run.attempt.pickFailed", "{failure:#}");
    // The host clears the copies of ended Runs every 2 s.
    thread::sleep(Duration::from_secs(3));

    fs::remove_file(rig.repo.join("b.txt")).unwrap();
    let last = recheck(&mut client, &next, "again-2");
    let run = client.wait_state(&last, "verified");
    let left = json!({"of": id, "applied": ["a.txt"], "files": ["b.txt"]});
    assert_eq!(run["rest"], left);
    client.approve(&last, None, "apply-rest").unwrap();
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b\n"));
}

#[test]
fn rn39_a_rest_that_is_discarded_leaves_what_was_applied() {
    let mut rig = Rig::new();
    let (mut client, _, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        PASSES,
    );
    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    client.wait_state(&rest, "verified");
    // It waits for as long as the person likes: no pass takes it away.
    thread::sleep(Duration::from_secs(3));
    assert_eq!(client.show(&rest)["state"], "verified");
    assert!(has_copies(&rig, &rest));

    client.ok("coderun.reject", json!({"run": rest, "command": "discard"}));
    assert_eq!(client.show(&rest)["state"], "rejected");
    client.wait_run(&rest, "the end of every copy", |_| {
        rig.worktrees().len() == 1 && rig.run_branches().is_empty()
    });
    assert_eq!(client.show(&id)["state"], "approved");
    assert_eq!(rig.read("a.txt").as_deref(), Some("from a\n"));
    assert!(rig.read("b.txt").is_none());
}

#[test]
fn rn39_a_second_press_makes_no_second_rest() {
    let mut rig = Rig::new();
    let (mut client, workspace, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        PASSES,
    );
    let some = json!(["a.txt"]);
    let shown = client.ok("coderun.preview", json!({"run": id, "files": some}));
    let press = |command: &str| json!({"run": id, "digest": shown["digest"], "files": some, "command": command});
    let first = client.ok("coderun.approve", press("apply-a"));
    let same = client.ok("coderun.approve", press("apply-a"));
    let other = client.ok("coderun.approve", press("apply-b"));
    assert_eq!((&same, &other), (&first, &first));
    assert_eq!(runs(&mut client, &workspace), 2);
    assert_eq!(client.kind(&id, "run.approved").len(), 1);
}

#[test]
fn rn39_a_part_of_the_rest_leaves_the_rest_of_the_rest() {
    let mut rig = Rig::new();
    let a = [("a.txt", "from a\n"), ("c.txt", "also from a\n")];
    let (mut client, _, id) = verified(&mut rig, &a, &[("b.txt", "from b\n")], PASSES);
    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    client.wait_state(&rest, "verified");
    let last = apply_part(&mut client, &rest, &json!(["b.txt"]), "apply-b");
    let run = client.wait_state(&last, "verified");
    let left = json!({"of": rest, "applied": ["a.txt", "b.txt"], "files": ["c.txt"]});
    assert_eq!(run["rest"], left);
    client.approve(&last, None, "apply-c").unwrap();
    for (path, text) in [
        ("a.txt", "from a\n"),
        ("b.txt", "from b\n"),
        ("c.txt", "also from a\n"),
    ] {
        assert_eq!(rig.read(path).as_deref(), Some(text), "{path}");
    }
}

/// What the person chose in a conflict, and what they wrote there, is part of the result: nobody is asked
/// about it again.
#[test]
fn rn39_a_rest_keeps_what_was_chosen_in_a_conflict() {
    let mut rig = Rig::new();
    rig.file("both.txt", "base\n");
    rig.file("mixed.txt", "base\n");
    rig.commit("two files");
    let of_a = [
        ("a.txt", "from a\n"),
        ("both.txt", "of a\n"),
        ("mixed.txt", "of a\n"),
    ];
    rig.scenario("claude", None, writes(0, &of_a));
    let of_b = [("both.txt", "of b\n"), ("mixed.txt", "of b\n")];
    rig.scenario("codex", None, writes(0, &of_b));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), PASSES, "start-both");
    let id = run["id"].as_str().unwrap().to_owned();
    let run = client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    let choice = json!({"run": id, "path": "both.txt", "choice": {"agent": "b"}, "command": "b"});
    client.ok("coderun.resolve", choice);
    let own = json!({"run": id, "path": "mixed.txt", "choice": "editor", "command": "own"});
    client.ok("coderun.resolve", own);
    let mixed = "of a\nof b\nand of the person\n";
    let copy = Path::new(run["agents"][0]["worktree"].as_str().unwrap());
    let merge = copy.parent().unwrap().join("merge");
    fs::write(merge.join("mixed.txt"), mixed).unwrap();
    client.wait_state(&id, "verified");

    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    let run = client.wait_state(&rest, "verified");
    assert_eq!(run["merge"]["conflicts"], json!([]));
    let scope = json!({"workspace": workspace, "scope": {"run": rest}});
    let files = client.ok("changes.list", scope)["files"].clone();
    assert_eq!(files.as_array().unwrap().len(), 2);
    assert_eq!(files[0]["run"]["by"], "b", "{files:#}");
    client.approve(&rest, None, "apply-both").unwrap();
    assert_eq!(rig.read("both.txt").as_deref(), Some("of b\n"));
    assert_eq!(rig.read("mixed.txt").as_deref(), Some(mixed));
}

/// A copy with its part of the rest alone is no whole project: only the merged result is checked, and
/// when that fails the person is asked instead of an agent.
#[test]
fn rn39_the_checks_of_a_rest_start_no_agent() {
    let mut rig = Rig::new();
    rig.file("state.txt", "good\n");
    rig.commit("a file");
    let (mut client, _, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        "git grep -q good -- state.txt",
    );
    let began = rig.agent_pids().len();
    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    let run = client.wait_state(&rest, "verified");
    assert!(run["agents"][1]["verify"].is_null(), "{run:#}");
    rig.file("state.txt", "bad\n");
    let next = recheck(&mut client, &rest, "again");
    client.wait_run(&next, "a failed check", |r| blocked(r, "verifyFailed"));
    assert_eq!(rig.agent_pids().len(), began, "no agent runs for it");

    // Another command checks the same result.
    let set = json!({"run": next, "verify": PASSES, "command": "set"});
    client.ok("coderun.setVerify", set);
    let run = client.wait_state(&next, "verified");
    assert_eq!(run["verification"]["command"], PASSES);
    assert_eq!(rig.agent_pids().len(), began);
}

/// Stops the host and applies `files` in this process, where no pass follows. It ends after `after` of
/// them as a crash does.
fn apply_here(rig: &mut Rig, run: &str, files: &Value, after: usize) -> ApiResult<Value> {
    rig.stop_host();
    let runs = CodeRuns::new(&rig.root);
    runs.crash_after_files(after);
    let shared = Shared::open(&rig.root);
    let call = |method: &str, params: Value| call_method(&runs, &shared, method, &params, now_ms());
    let preview = call("coderun.preview", json!({"run": run, "files": files})).unwrap();
    let digest = &preview["digest"];
    let params = json!({"run": run, "digest": digest, "files": files, "command": "here"});
    call("coderun.approve", params)
}

/// The files are in the folder and the journal does not say so yet: the next host ends the approval and
/// makes the rest with it. Its checks run when the person goes on, as those of every Run.
#[test]
fn rn39_a_host_that_ends_in_the_approval_leaves_the_rest_to_the_next() {
    for after in [1, 2] {
        let mut rig = Rig::new();
        let a = [("a.txt", "from a"), ("c.txt", "also from a")];
        let (client, workspace, id) = verified(&mut rig, &a, &[("b.txt", "from b")], PASSES);
        drop(client);
        apply_here(&mut rig, &id, &json!(["a.txt", "c.txt"]), after).unwrap_err();
        let mut client = rig.serve();
        client.wait_state(&id, "approved");
        let rest = rest_of(&mut client, &id);
        let run = client.show(&rest);
        let left = json!({"of": id, "applied": ["a.txt", "c.txt"], "files": ["b.txt"]});
        assert_eq!(run["rest"], left);
        assert_eq!(run["state"], "interrupted");
        client.ok("coderun.resume", json!({"run": rest, "command": "go-on"}));
        client.wait_state(&rest, "verified");
        client.approve(&rest, None, "apply-rest").unwrap();
        assert_eq!(rig.read("b.txt").as_deref(), Some("from b"));
        assert_eq!(runs(&mut client, &workspace), 2);
    }
}

/// The part is applied and the copies of the rest are not made yet when the host is gone.
#[test]
fn rn39_a_host_that_ends_after_the_approval_leaves_the_rest_to_the_next() {
    let mut rig = Rig::new();
    let (mut client, _, id) = verified(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("b.txt", "from b\n")],
        PASSES,
    );
    let rest = apply_part(&mut client, &id, &json!(["a.txt"]), "apply-a");
    drop(client);
    rig.kill_host();
    let mut client = rig.serve();
    let run = client.show(&rest);
    assert!(
        run["state"] == "interrupted" || run["state"] == "verified",
        "{run:#}"
    );
    assert_eq!(run["rest"]["files"], json!(["b.txt"]));
    client.ok("coderun.resume", json!({"run": rest, "command": "go-on"}));
    client.wait_state(&rest, "verified");
    client.approve(&rest, None, "apply-rest").unwrap();
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b\n"));
    assert_eq!(rig.read("a.txt").as_deref(), Some("from a\n"));
}

/// The person was faster than the background pass: what is left fits the folder in no Run yet. The copies
/// of the Run it is of stay for as long.
#[test]
fn rn39_a_rest_that_was_never_made_is_still_taken_from_its_run() {
    let mut rig = Rig::new();
    let (a, b) = ([("a.txt", "from a\n")], [("b.txt", "from b\n")]);
    let (client, _, id) = verified(&mut rig, &a, &b, PASSES);
    drop(client);
    apply_here(&mut rig, &id, &json!(["a.txt"]), usize::MAX).unwrap();
    rig.file("b.txt", "mine\n");
    let mut client = rig.serve();
    let rest = rest_of(&mut client, &id);
    client.ok("coderun.resume", json!({"run": rest, "command": "go-on"}));
    let does_not_fit = |client: &mut Client, run: &str| {
        let run = client.wait_run(run, "a result that does not fit", |r| {
            r["state"] == "blocked"
        });
        assert_eq!(
            run["agents"][1]["failure"]["code"],
            "run.attempt.pickFailed"
        );
        assert_eq!(run["rest"]["files"], json!(["b.txt"]));
    };
    does_not_fit(&mut client, &rest);
    let next = recheck(&mut client, &rest, "again-1");
    does_not_fit(&mut client, &next);
    thread::sleep(Duration::from_secs(3));
    assert!(has_copies(&rig, &id), "the result is there");

    fs::remove_file(rig.repo.join("b.txt")).unwrap();
    let last = recheck(&mut client, &next, "again-2");
    client.wait_state(&last, "verified");
    client.approve(&last, None, "apply-rest").unwrap();
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b\n"));
    client.wait_run(&last, "the end of every copy", |_| {
        rig.worktrees().len() == 1
    });
}

/// git cannot read a file of the folder when the rest begins: the Run says so and is there.
#[test]
fn rn39_a_rest_stays_when_git_cannot_read_the_folder() {
    let mut rig = Rig::new();
    let (a, b) = ([("a.txt", "from a\n")], [("b.txt", "from b\n")]);
    let (client, _, id) = verified(&mut rig, &a, &b, PASSES);
    drop(client);
    apply_here(&mut rig, &id, &json!(["a.txt"]), usize::MAX).unwrap();
    rig.file("locked.txt", "mine\n");
    let held = unreadable(&rig.repo.join("locked.txt"));
    let mut client = rig.serve();
    let rest = rest_of(&mut client, &id);
    client.ok("coderun.resume", json!({"run": rest, "command": "go-on"}));
    let run = client.wait_run(&rest, "the reason", |r| r["state"] == "blocked");
    for agent in run["agents"].as_array().unwrap() {
        let reason = &agent["failure"]["args"]["reason"]["code"];
        assert_eq!(reason, "run.refused.notCaptured", "{agent:#}");
    }
    drop(held);
    fs::remove_file(rig.repo.join("locked.txt")).unwrap();
    let next = recheck(&mut client, &rest, "again");
    client.wait_state(&next, "verified");
    client.approve(&next, None, "apply-rest").unwrap();
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b\n"));
}

/// A result that moves a folder and adds a file to the old one, applied without that file: git must not
/// take the move for one of the file as well.
#[test]
fn rn39_what_is_left_keeps_its_name_when_the_part_moved_its_folder() {
    let mut rig = Rig::new();
    let text = |name: &str| format!("{name}\n").repeat(20);
    for name in ["one", "two", "three"] {
        rig.file(&format!("old/{name}.txt"), &text(name));
    }
    rig.commit("a folder");
    let mut steps = writes(0, &[("old/more.txt", "more\n")]);
    let list = steps.as_array_mut().unwrap();
    let last = list.len() - 1;
    let moves = "mkdir new; for n in one two three; do git mv old/$n.txt new/$n.txt; done";
    list.insert(last, json!({"run": moves}));
    rig.scenario("claude", None, steps);
    rig.scenario("codex", None, writes(0, &[]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), PASSES, "start-move");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    let moved = json!([
        "new/one.txt",
        "new/three.txt",
        "new/two.txt",
        "old/one.txt",
        "old/three.txt",
        "old/two.txt",
    ]);
    let rest = apply_part(&mut client, &id, &moved, "apply-move");
    let run = client.wait_state(&rest, "verified");
    assert_eq!(run["rest"]["files"], json!(["old/more.txt"]));
    client.approve(&rest, None, "apply-more").unwrap();
    assert_eq!(rig.read("old/more.txt").as_deref(), Some("more\n"));
    assert_eq!(rig.read("new/two.txt"), Some(text("two")));
    assert!(rig.read("old/two.txt").is_none());
}
