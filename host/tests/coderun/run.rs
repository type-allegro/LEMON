//! RN1 to RN16, RN21, RN22 and RN24 (docs/extension.md section 14.8): Runs of stand-in agents in
//! temporary git repositories, through the real `lemonade-host` binary.
use super::support::{
    Client, Rig, alive, blocked, goes_on_by_itself, mtime_ms, now_ms, turn_is_over, two_agents,
    wait_for, writes,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

/// A Run of two agents writing one file each, verified with a passing check.
fn verified_pair(
    rig: &mut Rig,
    files_a: &[(&str, &str)],
    files_b: &[(&str, &str)],
) -> (Client, String, Value) {
    rig.scenario("claude", None, writes(0, files_a));
    rig.scenario("codex", None, writes(0, files_b));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-1");
    let id = run["id"].as_str().unwrap().to_owned();
    let verified = client.wait_state(&id, "verified");
    (client, workspace, verified)
}

pub fn worktree(run: &Value, index: usize) -> PathBuf {
    PathBuf::from(run["agents"][index]["worktree"].as_str().unwrap())
}

fn merge_dir(run: &Value) -> PathBuf {
    worktree(run, 0).parent().unwrap().join("merge")
}

fn seqs(events: &[Value]) -> Vec<i64> {
    events.iter().map(|e| e["seq"].as_i64().unwrap()).collect()
}

#[test]
fn rn1_rn2_agents_start_together_on_a_base_of_the_whole_folder() {
    let mut rig = Rig::new();
    // The person's state: a staged change, an unstaged change and an untracked file.
    rig.file(
        "src/lib.txt",
        "one\ntwo\nTHREE\nfour\nfive\nsix\nseven\neight\n",
    );
    rig.git(&["add", "src/lib.txt"]);
    rig.file("README.md", "synthetic, edited by the person\n");
    rig.file("notes.txt", "untracked notes\n");
    let index_before = rig.git(&["ls-files", "-s"]);
    let status_before = rig.git(&["status", "--porcelain", "--untracked-files=all"]);
    let head = rig.git(&["rev-parse", "HEAD"]).trim().to_owned();
    // Each agent holds 3 s before its first write.
    rig.scenario("claude", None, writes(3000, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(3000, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-rn1");
    let id = run["id"].as_str().unwrap().to_owned();
    assert!(id.starts_with("cr-") && id.len() == 19, "{id}");
    assert_eq!(run["number"], 1);

    let started = wait_for(Duration::from_secs(30), "both attempts started", || {
        let events = client.kind(&id, "attempt.started");
        (events.len() >= 2).then_some(events)
    });
    let pids: Vec<i64> = started
        .iter()
        .map(|e| e["body"]["pid"].as_i64().expect("a pid"))
        .collect();
    assert_ne!(pids[0], pids[1], "distinct pids: {started:?}");
    let a_file = worktree(&run, 0).join("a.txt");
    let b_file = worktree(&run, 1).join("b.txt");
    wait_for(Duration::from_secs(30), "both first writes", || {
        (a_file.exists() && b_file.exists()).then_some(())
    });
    let first_write = mtime_ms(&a_file).min(mtime_ms(&b_file));
    for event in &started {
        let at = event["body"]["startedAt"].as_i64().unwrap();
        assert!(
            at < first_write,
            "attempt.started at {at} must come before the first write at {first_write}"
        );
    }
    // Both worked at the same time: each started before the other's first write.
    assert!(mtime_ms(&a_file) > started[1]["body"]["startedAt"].as_i64().unwrap());
    assert!(mtime_ms(&b_file) > started[0]["body"]["startedAt"].as_i64().unwrap());

    // RN2: the base commit holds the whole folder, its parent is HEAD. The reply names HEAD, and
    // the base commit is made before an agent starts.
    assert_eq!(run["base"]["head"], head);
    let run = client.show(&id);
    let base = run["base"]["commit"].as_str().unwrap().to_owned();
    assert_eq!(run["base"]["head"], head);
    assert_eq!(run["base"]["dirty"], true);
    assert_eq!(rig.git(&["rev-parse", &format!("{base}^")]).trim(), head);
    let listed = rig.git(&["ls-files", "-co", "--exclude-standard"]);
    let mut tree_files: Vec<String> = rig
        .git(&["ls-tree", "-r", "--name-only", &base])
        .lines()
        .map(str::to_owned)
        .collect();
    let mut work_files: Vec<String> = listed.lines().map(str::to_owned).collect();
    tree_files.sort();
    work_files.sort();
    work_files.dedup();
    assert_eq!(tree_files, work_files);
    for path in &work_files {
        let in_tree = rig.git(&["rev-parse", &format!("{base}:{path}")]);
        let on_disk = rig.git(&["hash-object", "--", path]);
        assert_eq!(in_tree.trim(), on_disk.trim(), "{path}");
    }

    client.wait_state(&id, "verified");
    // The person's index and files did not change.
    assert_eq!(rig.git(&["ls-files", "-s"]), index_before);
    assert_eq!(
        rig.git(&["status", "--porcelain", "--untracked-files=all"]),
        status_before
    );
    assert_eq!(
        rig.read("README.md").unwrap(),
        "synthetic, edited by the person\n"
    );
    assert!(rig.read("a.txt").is_none() && rig.read("b.txt").is_none());
}

#[test]
fn rn3_rn6_rn16_verified_merge_applies_once_with_gapless_events() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) = verified_pair(
        &mut rig,
        &[("a.txt", "from a\n")],
        &[("src/b.txt", "from b\n")],
    );
    let id = run["id"].as_str().unwrap().to_owned();
    // RN3: each worktree verified, merged, the merged tree verified.
    for agent in run["agents"].as_array().unwrap() {
        assert_eq!(agent["state"], "done", "{agent}");
        assert_eq!(agent["verify"]["exitCode"], 0, "{agent}");
        assert_eq!(agent["result"]["files"], 1, "{agent}");
    }
    assert_eq!(run["merge"]["state"], "merged");
    assert_eq!(run["verification"]["passed"], true);
    assert_eq!(run["verification"]["command"], "git --version");
    assert_eq!(run["stage"], "approve");
    let preview = client.ok("coderun.preview", json!({"run": id}));
    let paths: Vec<&str> = preview["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, ["a.txt", "src/b.txt"]);
    assert_eq!(preview["files"][0]["status"], "added");
    assert_eq!(preview["files"][0]["added"], 1);

    // RN16: reads never write.
    let events_before = client.run_events(&id);
    let seq = client.seq();
    client.show(&id);
    client.ok("coderun.list", json!({"workspace": workspace}));
    client.run_events(&id);
    client.ok("coderun.preview", json!({"run": id, "files": ["a.txt"]}));
    assert_eq!(client.seq(), seq, "a read changed the journal");

    // RN6: c1, c2, c1: one application, the same result three times.
    let first = client.approve(&id, None, "approve-c1").unwrap();
    let written = mtime_ms(&rig.repo.join("a.txt"));
    thread::sleep(Duration::from_millis(50));
    let second = client.approve(&id, None, "approve-c2").unwrap();
    let third = client.approve(&id, None, "approve-c1").unwrap();
    assert_eq!(first, second);
    assert_eq!(first, third);
    assert_eq!(first["files"], json!(["a.txt", "src/b.txt"]));
    assert_eq!(first["run"]["state"], "approved");
    assert_eq!(rig.read("a.txt").unwrap(), "from a\n");
    assert_eq!(rig.read("src/b.txt").unwrap(), "from b\n");
    assert_eq!(
        mtime_ms(&rig.repo.join("a.txt")),
        written,
        "a.txt was written again"
    );
    assert_eq!(client.kind(&id, "run.approving").len(), 1);
    assert_eq!(client.kind(&id, "run.approved").len(), 1);
    assert_eq!(client.kind(&id, "run.applyRepeated").len(), 1);
    let shown = client.show(&id);
    assert_eq!(shown["state"], "approved");
    assert_eq!(shown["applied"]["files"], json!(["a.txt", "src/b.txt"]));
    assert_eq!(shown["applied"]["change"], "approve-c1");

    // RN16: gapless and immutable.
    let events = client.run_events(&id);
    let numbers = seqs(&events);
    assert_eq!(
        numbers,
        (1..=i64::try_from(events.len()).unwrap()).collect::<Vec<_>>()
    );
    assert_eq!(&events[..events_before.len()], &events_before[..]);
    assert_eq!(shown["lastEvent"], json!(events.len()));

    // The worktrees and branches are gone; the applied episode lists the two files.
    wait_for(Duration::from_secs(20), "the worktrees removed", || {
        (rig.worktrees().len() == 1 && rig.run_branches().is_empty()).then_some(())
    });
    let episode = first["episode"].as_i64().unwrap();
    let journal = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 1000}),
    );
    let mut edited: Vec<String> = journal["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["episode"] == episode && e["kind"] == "edit")
        .map(|e| e["detail"]["path"].as_str().unwrap().to_owned())
        .collect();
    edited.sort();
    assert_eq!(edited, ["a.txt", "src/b.txt"]);
    let runs = journal["runs"].as_array().unwrap();
    assert!(
        runs.iter()
            .any(|r| r["id"] == id && r["state"] == "approved")
    );
}

#[test]
fn rn4_rn22_conflicts_block_then_resolve_three_ways() {
    let mut rig = Rig::new();
    for name in ["x.txt", "y.txt", "z.txt"] {
        rig.file(name, "base line\n");
    }
    rig.commit("three files");
    let a_files = [
        ("x.txt", "from a\n"),
        ("y.txt", "from a\n"),
        ("z.txt", "from a\n"),
    ];
    let b_files = [
        ("x.txt", "from b\n"),
        ("y.txt", "from b\n"),
        ("z.txt", "from b\n"),
    ];
    rig.scenario("claude", None, writes(0, &a_files));
    rig.scenario("codex", None, writes(0, &b_files));
    // Codex, asked to merge z.txt in the merge worktree, writes both versions.
    rig.scenario(
        "codex",
        Some("merge"),
        writes(0, &[("z.txt", "from a\nfrom b\n")]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-rn4");
    let id = run["id"].as_str().unwrap().to_owned();

    // RN4: mergeConflict with the paths, lines and both agents; nothing applied.
    let conflicted = client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    assert_eq!(conflicted["merge"]["state"], "conflict");
    let conflicts = conflicted["merge"]["conflicts"].as_array().unwrap();
    let paths: Vec<&str> = conflicts
        .iter()
        .map(|c| c["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, ["x.txt", "y.txt", "z.txt"]);
    for conflict in conflicts {
        assert_eq!(conflict["agents"], json!(["a", "b"]), "{conflict}");
        assert_eq!(conflict["lines"], json!([1, 5]), "{conflict}");
        assert!(conflict["choice"].is_null());
    }
    assert_eq!(rig.read("x.txt").unwrap(), "base line\n");
    let (kind, _) = client.refused(
        "coderun.approve",
        json!({"run": id, "digest": "x", "command": "approve-early"}),
    );
    assert_eq!(kind, "invalid");

    // RN22: Use Claude Code's for x.txt.
    let after_x = client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "x.txt", "choice": {"agent": "a"}, "command": "resolve-x"}),
    );
    assert_eq!(
        after_x["merge"]["conflicts"][0]["choice"],
        json!({"agent": "a"})
    );
    assert!(blocked(&after_x, "mergeConflict"));
    // The merge editor for y.txt: the person saves a resolved file.
    client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "y.txt", "choice": "editor", "command": "resolve-y"}),
    );
    fs::write(merge_dir(&run).join("y.txt"), "resolved by the person\n").unwrap();
    client.wait_run(&id, "y.txt resolved", |r| {
        r["merge"]["conflicts"][1]["resolved"] == true
    });
    // Ask Codex to merge both for z.txt: a new attempt in the merge worktree.
    let asked = client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "z.txt", "choice": "agent-merge", "agent": "b",
               "command": "resolve-z"}),
    );
    assert_eq!(asked["agents"][1]["state"], "merging");
    assert_eq!(asked["agents"][1]["attempt"], 2);

    let verified = client.wait_state(&id, "verified");
    // The merge was its second attempt; the check of its own work stays that of the first.
    assert_eq!(verified["agents"][1]["attempt"], 2);
    assert_eq!(verified["agents"][1]["verify"]["attempt"], 1);
    let commit = verified["merge"]["commit"].as_str().unwrap().to_owned();
    assert_eq!(rig.git(&["show", &format!("{commit}:x.txt")]), "from a\n");
    assert_eq!(
        rig.git(&["show", &format!("{commit}:y.txt")]),
        "resolved by the person\n"
    );
    assert_eq!(
        rig.git(&["show", &format!("{commit}:z.txt")]),
        "from a\nfrom b\n"
    );
    assert_eq!(verified["verification"]["passed"], true);
    let resolved = client.kind(&id, "conflict.resolved");
    let done: Vec<(String, Value)> = resolved
        .iter()
        .filter(|e| e["body"]["pending"].is_null())
        .map(|e| {
            (
                e["body"]["path"].as_str().unwrap().to_owned(),
                e["body"]["choice"].clone(),
            )
        })
        .collect();
    assert_eq!(
        done,
        [
            ("x.txt".to_owned(), json!({"agent": "a"})),
            ("y.txt".to_owned(), json!("editor")),
            ("z.txt".to_owned(), json!("agent-merge")),
        ]
    );
    let merge_start = client
        .kind(&id, "attempt.started")
        .into_iter()
        .find(|e| e["body"]["why"] == "merge")
        .expect("the merge attempt started");
    assert_eq!(merge_start["body"]["agent"], "b");
    assert_eq!(merge_start["body"]["number"], 2);
    let session = merge_start["body"]["session"].as_i64().unwrap();
    let shown = client.ok("session.show", json!({"session": session}));
    let cwd = shown["session"]["process"]["cwd"].as_str().unwrap();
    assert_eq!(Path::new(cwd), merge_dir(&run));
}

#[test]
fn rn5_a_failing_merged_check_blocks_verify_failed() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    // Passes where one of the two files is missing, fails where both are.
    let check = "git ls-files --error-unmatch a.txt b.txt && exit 1 || exit 0";
    let run = client.start_run(&workspace, two_agents(), check, "start-rn5");
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "verifyFailed", |r| blocked(r, "verifyFailed"));
    for agent in failed["agents"].as_array().unwrap() {
        assert_eq!(agent["verify"]["exitCode"], 0, "{agent}");
    }
    assert_eq!(failed["merge"]["state"], "merged");
    assert_eq!(failed["verification"]["passed"], false);
    assert_eq!(failed["verification"]["exitCode"], 1);
    let preview = client.ok("coderun.preview", json!({"run": id}));
    let (kind, _) = client.refused(
        "coderun.approve",
        json!({"run": id, "digest": preview["digest"], "command": "approve-rn5"}),
    );
    assert_eq!(kind, "invalid");
    assert!(rig.read("a.txt").is_none());
}

#[test]
fn rn7_two_parallel_approvals_apply_once() {
    let mut rig = Rig::new();
    let (mut client, _workspace, run) =
        verified_pair(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let id = run["id"].as_str().unwrap().to_owned();
    let digest = client.ok("coderun.preview", json!({"run": id}))["digest"].clone();
    let handles: Vec<_> = ["parallel-1", "parallel-2"]
        .into_iter()
        .map(|command| {
            let mut other = rig.client();
            let params = json!({"run": id, "digest": digest, "command": command});
            thread::spawn(move || other.ok("coderun.approve", params))
        })
        .collect();
    let results: Vec<Value> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(results[0], results[1]);
    assert_eq!(client.kind(&id, "run.approving").len(), 1);
    assert_eq!(client.kind(&id, "run.approved").len(), 1);
    assert_eq!(rig.read("a.txt").unwrap(), "from a\n");
}

#[test]
fn rn8_rn24_a_changed_folder_refuses_approve_and_recheck_builds_a_successor() {
    let mut rig = Rig::new();
    let (mut client, _workspace, run) =
        verified_pair(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let id = run["id"].as_str().unwrap().to_owned();
    let pids = rig.agent_pids().len();
    // The person changes a file after the start.
    rig.file("README.md", "changed by the person\n");
    let (kind, message) = match client.approve(&id, None, "approve-rn8") {
        Ok(result) => panic!("approve succeeded: {result}"),
        Err(error) => (
            error["data"]["kind"].as_str().unwrap().to_owned(),
            error["message"].as_str().unwrap().to_owned(),
        ),
    };
    assert_eq!(kind, "stale");
    assert!(message.contains("README.md"), "{message}");
    assert!(message.contains("Recheck"), "{message}");
    assert!(rig.read("a.txt").is_none(), "nothing was written");
    client.wait_run(&id, "stale", |r| {
        r["stale"] == true && r["stalePaths"] == json!(["README.md"])
    });

    // RN24: recheck makes a successor from the folder as it is now.
    let successor = client.ok(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-1"}),
    );
    let next = successor["id"].as_str().unwrap().to_owned();
    assert_ne!(next, id);
    assert_eq!(successor["number"], 2);
    let old = client.show(&id);
    assert_eq!(old["state"], "superseded");
    assert_eq!(old["successor"], next);
    let base = successor["base"]["commit"].as_str().unwrap().to_owned();
    assert_eq!(
        rig.git(&["show", &format!("{base}:README.md")]),
        "changed by the person\n"
    );
    let tools: Vec<&str> = successor["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["tool"].as_str().unwrap())
        .collect();
    assert_eq!(tools, ["claude-code", "codex"]);
    let verified = client.wait_state(&next, "verified");
    for agent in verified["agents"].as_array().unwrap() {
        let result = agent["result"]["commit"].as_str().unwrap();
        assert_eq!(
            rig.git(&["rev-parse", &format!("{result}^")]).trim(),
            base,
            "{agent}"
        );
    }
    // The agents did not run again.
    assert_eq!(rig.agent_pids().len(), pids);
    let approved = client.approve(&next, None, "approve-rn24").unwrap();
    assert_eq!(approved["files"], json!(["a.txt", "b.txt"]));
    assert_eq!(rig.read("README.md").unwrap(), "changed by the person\n");
    assert_eq!(rig.read("b.txt").unwrap(), "from b\n");
}

/// One agent whose result was checked again on a folder with `more` in it: the Run and its successor.
fn checked_again(
    rig: &mut Rig,
    verify: &str,
    more: (&str, &str),
) -> (Client, String, Value, Value) {
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, one, verify, "start-once");
    let id = run["id"].as_str().unwrap().to_owned();
    let run = client.wait_state(&id, "verified");
    rig.file(more.0, more.1);
    let next = client.ok("coderun.recheck", json!({"run": id, "command": "again"}));
    (client, workspace, run, next)
}

/// A person has many Runs: a list of one still has the older ones that have not ended, and of a
/// result that was checked again every Run it stood in.
#[test]
fn a_short_list_has_the_open_runs_and_whole_lines() {
    let mut rig = Rig::new();
    let (mut client, workspace, first, next) = checked_again(
        &mut rig,
        "git --version",
        ("README.md", "changed by the person\n"),
    );
    let id_of = |run: &Value| run["id"].as_str().unwrap().to_owned();
    let (first, next) = (id_of(&first), id_of(&next));
    client.wait_state(&next, "verified");
    let one = json!([{"tool": "claude-code"}]);
    let later = client.start_run(&workspace, one, "git --version", "start-later");
    let later = id_of(&later);
    client.wait_state(&later, "verified");
    let listed = |client: &mut Client, run: Option<&str>| -> Vec<String> {
        let mut params = json!({"workspace": workspace, "limit": 1});
        if let Some(run) = run {
            params["run"] = json!(run);
        }
        let list = client.ok("coderun.list", params);
        list["runs"].as_array().unwrap().iter().map(id_of).collect()
    };
    let all = [later.clone(), next.clone(), first.clone()];
    assert_eq!(listed(&mut client, None), all, "it waits to be applied");
    client.ok("coderun.reject", json!({"run": next, "command": "reject"}));
    assert_eq!(listed(&mut client, None), [later.as_str()]);
    for run in [&first, &next] {
        assert_eq!(listed(&mut client, Some(run)), all);
    }
    assert_eq!(listed(&mut client, Some("no such run")), [later.as_str()]);
}

/// The copy of a Run that was checked again goes, and nobody would apply what is done there: its agent
/// takes no message any more, and does not begin again.
#[test]
fn an_agent_whose_run_has_ended_takes_no_message() {
    let mut rig = Rig::new();
    let (mut client, _workspace, first, next) = checked_again(
        &mut rig,
        "git --version",
        ("README.md", "changed by the person\n"),
    );
    let session = &first["agents"][0]["session"];
    assert!(session.is_i64(), "{first}");
    let pids = rig.agent_pids();
    let send = json!({"session": session, "text": "One more thing.", "change": "message-1"});
    let resume = json!({"session": session, "change": "resume-1"});
    for (method, params) in [("session.send", send), ("session.resume", resume)] {
        let (kind, message) = client.refused(method, params);
        assert_eq!(kind, "invalid", "{message}");
        assert!(message.contains("This task has ended"), "{message}");
    }
    client.wait_state(next["id"].as_str().unwrap(), "verified");
    assert_eq!(rig.agent_pids(), pids, "no agent ran again");
}

/// A result that does not pass on the newer folder goes to an agent. No conversation of the new Run
/// knows the task: the first message has it, and what failed.
#[test]
fn a_result_that_fails_on_the_newer_folder_is_repaired_by_an_agent_that_knows_the_task() {
    let mut rig = Rig::new();
    rig.file("state.txt", "good\n");
    rig.commit("state");
    let verify = "git grep -q good -- state.txt";
    let (mut client, _workspace, _first, next) =
        checked_again(&mut rig, verify, ("state.txt", "bad\n"));
    let next = next["id"].as_str().unwrap().to_owned();
    client.wait_run(&next, "an agent at work", |run| {
        run["agents"][0]["session"].is_i64()
    });
    let told = wait_for(Duration::from_secs(20), "its first message", || {
        let lines = rig.log_lines();
        let mut read = lines.iter().filter(|line| line["kind"] == "in");
        read.find_map(|line| {
            let text = line["data"].to_string();
            text.contains("failed with exit 1").then_some(text)
        })
    });
    assert!(told.contains("Add the files the test asks for."), "{told}");
}

#[test]
fn rn9_a_subset_of_files_is_applied_alone() {
    let mut rig = Rig::new();
    let (mut client, workspace, run) =
        verified_pair(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let id = run["id"].as_str().unwrap().to_owned();
    let result = client
        .approve(&id, Some(json!(["a.txt"])), "approve-rn9")
        .unwrap();
    assert_eq!(result["files"], json!(["a.txt"]));
    assert_eq!(rig.read("a.txt").unwrap(), "from a\n");
    assert!(rig.read("b.txt").is_none());
    let shown = client.show(&id);
    assert_eq!(shown["state"], "approved");
    assert_eq!(shown["applied"]["files"], json!(["a.txt"]));
    let episode = result["episode"].as_i64().unwrap();
    let journal = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 1000}),
    );
    let edits: Vec<&Value> = journal["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["episode"] == episode && e["kind"] == "edit")
        .collect();
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0]["detail"]["path"], "a.txt");
    assert_eq!(edits[0]["actor"], "claude-code");
    // A session of actor `other` with the name of the work holds the one episode, via the Run.
    let session = edits[0]["session"].as_i64().unwrap();
    let shown = client.ok("session.show", json!({"session": session}));
    assert_eq!(
        shown["session"]["title"],
        "Add the files the test asks for."
    );
    assert_eq!(shown["session"]["actor"], "other");
    let episodes = shown["episodes"].as_array().unwrap();
    assert_eq!(episodes.len(), 1, "{episodes:?}");
    assert_eq!(episodes[0]["id"], episode);
    assert_eq!(episodes[0]["title"], shown["session"]["title"]);
    assert_eq!(episodes[0]["via"], id);
    assert_eq!(episodes[0]["counts"]["edits"], 1);
}

/// Stops the host and approves in this process, stopping after `files` files as a crash would.
fn crash_while_applying(rig: &mut Rig, run: &str, files: usize) {
    rig.stop_host();
    let runs = lemonade_host::coderun::CodeRuns::new(&rig.root);
    runs.crash_after_files(files);
    let shared = lemonade_host::journal::Shared::open(&rig.root);
    let preview = lemonade_host::coderun::call_method(
        &runs,
        &shared,
        "coderun.preview",
        &json!({"run": run}),
        now_ms(),
    )
    .unwrap();
    let crashed = lemonade_host::coderun::call_method(
        &runs,
        &shared,
        "coderun.approve",
        &json!({"run": run, "digest": preview["digest"], "command": "approve-crash"}),
        now_ms(),
    );
    assert!(crashed.is_err(), "the approval did not stop: {crashed:?}");
}

/// Three files without a line break, so that line-ending settings cannot change their bytes.
fn three_files(rig: &mut Rig) -> (Client, String) {
    let (client, _workspace, run) = verified_pair(
        rig,
        &[("a.txt", "from a"), ("c.txt", "also from a")],
        &[("b.txt", "from b")],
    );
    (client, run["id"].as_str().unwrap().to_owned())
}

#[test]
fn rn10_a_crash_after_one_file_is_replayed_at_host_start() {
    let mut rig = Rig::new();
    let (client, id) = three_files(&mut rig);
    drop(client);
    crash_while_applying(&mut rig, &id, 1);
    assert_eq!(rig.read("a.txt").as_deref(), Some("from a"));
    assert!(rig.read("b.txt").is_none() && rig.read("c.txt").is_none());

    let mut client = rig.serve();
    let shown = client.wait_state(&id, "approved");
    assert_eq!(
        shown["applied"]["files"],
        json!(["a.txt", "b.txt", "c.txt"])
    );
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b"));
    assert_eq!(rig.read("c.txt").as_deref(), Some("also from a"));
    assert_eq!(client.kind(&id, "run.approved").len(), 1);
    // The same command, and another, return the one stored result.
    let again = client.approve(&id, None, "approve-crash").unwrap();
    let other = client.approve(&id, None, "approve-after").unwrap();
    assert_eq!(again, other);
    assert_eq!(again["files"], json!(["a.txt", "b.txt", "c.txt"]));
    assert_eq!(client.kind(&id, "run.approved").len(), 1);
}

/// The session layer of an in-process host whose agents have ended: nothing to stop.
struct NoSessions;

impl lemonade_host::coderun::Driven for NoSessions {
    fn call(
        &self,
        _journal: &lemonade_host::journal::Shared,
        _method: &str,
        _params: &Value,
    ) -> lemonade_host::api::ApiResult<Value> {
        Ok(json!({}))
    }

    fn catch_up(&self, _journal: &lemonade_host::journal::Shared, _sessions: &BTreeSet<i64>) {}
}

/// RN10 at its cause: the replay runs git for every file and every worktree, as long as the
/// machine takes, and the host listens only once `CodeRuns::connect` has returned. The journal the
/// replay reads is held here, as a slow git holds the replay: `connect` returns while it is held,
/// and a command waits for the replay and answers with its result.
#[test]
fn rn10_the_host_answers_while_the_replay_of_host_start_waits() {
    use std::sync::{Arc, mpsc};
    let mut rig = Rig::new();
    let (client, id) = three_files(&mut rig);
    drop(client);
    crash_while_applying(&mut rig, &id, 1);

    let journal = Arc::new(lemonade_host::journal::Shared::open(&rig.root));
    journal.open_existing();
    let (held, on_held) = mpsc::channel();
    let (release, on_release) = mpsc::channel::<()>();
    let holder = {
        let journal = Arc::clone(&journal);
        thread::spawn(move || {
            journal
                .with(|_| {
                    held.send(()).unwrap();
                    // Released when `connect` has returned. A `connect` that waits for the replay
                    // never returns while this is held: after a long time this lets go, so that
                    // the test ends and says so.
                    Ok(on_release.recv_timeout(Duration::from_secs(30)).is_err())
                })
                .unwrap()
        })
    };
    on_held.recv().unwrap();
    let runs = lemonade_host::coderun::CodeRuns::new(&rig.root);
    runs.connect(Arc::clone(&journal), Arc::new(NoSessions));
    let _ = release.send(());
    let waited = holder.join().unwrap();
    assert!(
        !waited,
        "CodeRuns::connect waited for the replay: the host would not answer until it ended"
    );
    // A command waits for the replay, and finds the Run approved: it returns the one result.
    let again = lemonade_host::coderun::call_method(
        &runs,
        &journal,
        "coderun.approve",
        &json!({"run": id, "digest": "", "command": "approve-after-start"}),
        now_ms(),
    )
    .unwrap();
    assert_eq!(again["files"], json!(["a.txt", "b.txt", "c.txt"]));
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b"));
    assert_eq!(rig.read("c.txt").as_deref(), Some("also from a"));
}

#[test]
fn rn11_a_file_changed_during_the_crash_stops_the_replay() {
    let mut rig = Rig::new();
    let (client, id) = three_files(&mut rig);
    drop(client);
    crash_while_applying(&mut rig, &id, 1);
    // The person writes b.txt before LEMON could.
    rig.file("b.txt", "the person's b");
    let mut client = rig.serve();
    let shown = client.wait_state(&id, "verified");
    let notice = shown["notice"]["text"].as_str().unwrap_or("");
    assert!(notice.contains("b.txt"), "{shown:#}");
    assert_eq!(shown["notice"]["code"], "run.notice.applyStopped");
    assert_eq!(rig.read("b.txt").as_deref(), Some("the person's b"));
    assert!(
        rig.read("a.txt").is_none(),
        "the file written before the crash is back as it was"
    );
    assert!(rig.read("c.txt").is_none(), "nothing more was written");
    assert!(client.kind(&id, "run.approved").is_empty());
}

#[test]
fn rn12_a_host_kill_loses_running_attempts_until_retry() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(60_000, &[("a.txt", "late a\n")]));
    rig.scenario("codex", None, writes(60_000, &[("b.txt", "late b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-rn12");
    let id = run["id"].as_str().unwrap().to_owned();
    wait_for(Duration::from_secs(30), "both attempts started", || {
        (client.kind(&id, "attempt.started").len() == 2).then_some(())
    });
    drop(client);
    rig.kill_host();
    let before = rig.agent_pids();
    assert_eq!(before.len(), 2);

    let mut client = rig.serve();
    let shown = client.wait_state(&id, "interrupted");
    assert_eq!(shown["interrupted"], true);
    for agent in shown["agents"].as_array().unwrap() {
        assert_eq!(agent["state"], "lost", "{agent}");
    }
    assert_eq!(client.kind(&id, "attempt.lost").len(), 2);
    // Nothing restarts on its own.
    thread::sleep(Duration::from_secs(2));
    assert_eq!(rig.agent_pids(), before);
    assert_eq!(client.show(&id)["state"], "interrupted");

    let retried = client.ok(
        "coderun.retry",
        json!({"run": id, "agent": "a", "command": "retry-a"}),
    );
    assert_eq!(retried["agents"][0]["attempt"], 2);
    assert_eq!(retried["agents"][0]["state"], "running");
    assert_eq!(retried["agents"][1]["state"], "lost");
    wait_for(Duration::from_secs(20), "a new stand-in", || {
        (rig.agent_pids().len() == 3).then_some(())
    });
}

#[test]
fn rn13_cancel_waits_for_both_processes_then_removes_the_worktrees() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(60_000, &[("a.txt", "late a\n")]));
    rig.scenario("codex", None, writes(60_000, &[("b.txt", "late b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-rn13");
    let id = run["id"].as_str().unwrap().to_owned();
    wait_for(Duration::from_secs(30), "both agents running", || {
        let shown = client.show(&id);
        shown["agents"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["state"] == "running")
            .then_some(())
    });
    let pids = rig.agent_pids();
    assert_eq!(pids.len(), 2);
    let cancelling = client.ok("coderun.cancel", json!({"run": id, "command": "cancel-1"}));
    assert_eq!(cancelling["state"], "cancelling");
    let cancelled = client.wait_state(&id, "cancelled");
    let confirmed = cancelled["confirmedAt"].as_i64().expect("confirmedAt");
    assert!(confirmed >= cancelled["createdAt"].as_i64().unwrap());
    wait_for(Duration::from_secs(10), "both processes ended", || {
        pids.iter().all(|p| !alive(*p)).then_some(())
    });
    wait_for(Duration::from_secs(20), "the worktrees removed", || {
        (rig.worktrees().len() == 1
            && rig.run_branches().is_empty()
            && !rig.root.join("worktrees").join(&id).exists())
        .then_some(())
    });
}

#[test]
fn rn14_a_failed_session_blocks_partial_failure_and_retry_reuses_the_worktree() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, json!([{"expect": "user"}, {"exit": 3}]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-rn14");
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "partialFailure", |r| blocked(r, "partialFailure"));
    assert_eq!(failed["agents"][0]["state"], "failed");
    assert!(!failed["agents"][0]["failure"].is_null(), "{failed:#}");

    // The retry starts a new attempt in the same worktree.
    rig.scenario("claude", Some("a"), writes(0, &[("a.txt", "from a\n")]));
    let retried = client.ok(
        "coderun.retry",
        json!({"run": id, "agent": "a", "command": "retry-rn14"}),
    );
    assert_eq!(retried["agents"][0]["attempt"], 2);
    let started = client
        .kind(&id, "attempt.started")
        .into_iter()
        .find(|e| e["body"]["agent"] == "a" && e["body"]["number"] == 2)
        .expect("attempt 2 started");
    let session = started["body"]["session"].as_i64().unwrap();
    let shown = client.ok("session.show", json!({"session": session}));
    assert_eq!(
        Path::new(shown["session"]["process"]["cwd"].as_str().unwrap()),
        worktree(&run, 0)
    );
    let verified = client.wait_state(&id, "verified");
    assert_eq!(verified["agents"][0]["state"], "done");
}

const LIMIT: &str = "You have reached your limit.";

/// The end of a turn that the limit of the account ended.
fn at_the_limit(program: &str) -> Value {
    match program {
        "claude" => json!({"emit": {"type": "result", "subtype": "success", "is_error": true,
            "num_turns": 1, "result": LIMIT, "session_id": "{{session}}"}}),
        _ => json!({"emit": {"method": "turn/completed", "params": {"threadId": "{{thread}}",
            "turn": {"id": "{{turn}}", "items": [], "itemsView": "notLoaded", "status": "failed",
                "error": {"message": LIMIT, "codexErrorInfo": "usageLimitExceeded",
                    "additionalDetails": null}}}}}),
    }
}

/// The process of an agent goes on after a turn that an error ended, as when a limit is reached. What
/// that turn left is no result: the Run says what the agent said, and a retry or a message goes on.
#[test]
fn rn14_a_turn_that_an_error_ended_fails_its_attempt_with_the_words_of_the_agent() {
    for (tool, name, label, writes_to) in [
        ("claude-code", "claude", "Claude Code", false),
        ("codex", "codex", "Codex", true),
    ] {
        let mut rig = Rig::new();
        rig.scenario(
            name,
            None,
            json!([
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                at_the_limit(name),
                {"expect": "user"},
                {"write": {"path": "whole.txt", "text": "whole\n"}},
                {"result": "Done with the task."}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": tool}]);
        let run = client.start_run(&workspace, one, "git --version", "start-limit");
        let id = run["id"].as_str().unwrap().to_owned();
        let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
        let agent = &failed["agents"][0];
        assert_eq!(agent["state"], "failed", "{failed:#}");
        assert_eq!(agent["result"], Value::Null, "{failed:#}");
        assert_eq!(
            agent["failure"]["text"],
            format!("{label} reported an error: {LIMIT}")
        );
        let session = agent["session"].as_i64().unwrap();

        if writes_to {
            client.ok(
                "session.send",
                json!({"session": session, "text": "Go on.", "change": "msg-limit"}),
            );
        } else {
            rig.scenario(name, None, writes(0, &[("whole.txt", "whole\n")]));
            client.ok(
                "coderun.retry",
                json!({"run": id, "agent": "a", "command": "retry-limit"}),
            );
        }
        let verified = client.wait_state(&id, "verified");
        let agent = &verified["agents"][0];
        assert_eq!(
            (&agent["state"], &agent["attempt"]),
            (&json!("done"), &json!(2))
        );
        assert_eq!(agent["session"] == session, writes_to, "{verified:#}");
        // What the first attempt had written is still there.
        assert_eq!(agent["result"]["files"], 2, "{verified:#}");
    }
}

/// A message that the agent refuses changes nothing of that: what the failed turn left is no result.
#[test]
fn rn14_a_refused_message_makes_no_result_of_what_an_error_ended() {
    // It answers at once, after LEMON has looked at the message, or after LEMON has stopped waiting.
    // LEMON takes no result within 10 s of a message, so each one is looked at after that.
    for (wait, until) in [(json!(null), 12), (json!(4_000), 12), (json!(18_000), 21)] {
        let mut rig = Rig::new();
        rig.scenario(
            "codex",
            None,
            json!([
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                at_the_limit("codex"),
                {"expect": "user"},
                {"write": {"path": "whole.txt", "text": "whole\n"}},
                {"result": "Done with the task."},
                // The task is the first request of this method.
                {"refuse": "turn/start", "after": 1, "ms": wait}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": "codex"}]);
        let run = client.start_run(&workspace, one, "git --version", "start-refused");
        let id = run["id"].as_str().unwrap().to_owned();
        let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
        let session = failed["agents"][0]["session"].as_i64().unwrap();
        let sent = Instant::now();
        client.refused(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": "msg-refused"}),
        );
        thread::sleep(Duration::from_secs(until).saturating_sub(sent.elapsed()));
        let now = client.show(&id);
        assert!(blocked(&now, "taskFailed"), "{now:#}");
        let agent = &now["agents"][0];
        assert_eq!(agent["state"], "failed", "{now:#}");
        assert_eq!(agent["result"], Value::Null, "{now:#}");
        assert_eq!(
            agent["failure"]["text"],
            format!("Codex reported an error: {LIMIT}")
        );
        // The next one arrives, and the agent goes on.
        client.ok(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": "msg-again"}),
        );
        let verified = client.wait_state(&id, "verified");
        assert_eq!(verified["agents"][0]["result"]["files"], 2, "{verified:#}");
    }
}

/// A message whose turn begins only after LEMON has stopped waiting for that. Until then the agent stands
/// as before it: what a failed turn left is no result, and what a finished one left stays the result. Then
/// the agent works again.
#[test]
fn rn14_a_turn_that_begins_after_its_limit_is_a_new_attempt() {
    for fails in [true, false] {
        let first = if fails {
            at_the_limit("codex")
        } else {
            json!({"result": "Half of it."})
        };
        let mut rig = Rig::new();
        rig.scenario(
            "codex",
            None,
            json!([
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                first,
                {"expect": "user"},
                {"sleep": 1_000},
                {"write": {"path": "whole.txt", "text": "whole\n"}},
                {"result": "Done with the task."},
                {"silent": "turn/start", "after": 1, "ms": 32_000}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": "codex"}]);
        let run = client.start_run(&workspace, one, "git --version", "start-late");
        let id = run["id"].as_str().unwrap().to_owned();
        let files = |r: &Value| r["agents"][0]["result"]["files"].as_i64();
        let as_before = |r: &Value| {
            if fails {
                blocked(r, "taskFailed") && files(r).is_none()
            } else {
                r["state"] == "verified" && files(r) == Some(1)
            }
        };
        let ended = client.wait_run(&id, "the first turn", as_before);
        let session = ended["agents"][0]["session"].as_i64().unwrap();
        client.refused(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": "msg-late"}),
        );
        // LEMON has looked at the message, and Codex has not begun with it.
        thread::sleep(Duration::from_secs(4));
        let now = client.show(&id);
        assert!(as_before(&now), "{now:#}");
        client.wait_run(&id, "the whole", |r| {
            r["state"] == "verified" && files(r) == Some(2)
        });
    }
}

/// The first turn has written its half, and the Run knows the conversation.
pub fn works_on_half(run: &Value) -> bool {
    run["agents"][0]["session"].is_i64() && worktree(run, 0).join("half.txt").exists()
}

/// The person writes again before the agent has begun with their message. Another process goes on with
/// the new message alone, whether the last turn failed, left a result or is over only just now.
#[test]
fn rn14_a_message_after_one_in_doubt_is_the_next_attempt() {
    for (first, is_over) in [
        (at_the_limit("codex"), true),
        (json!({"result": "Half of it."}), true),
        (json!({"result": "Half of it."}), false),
    ] {
        let mut rig = Rig::new();
        // Left alone it would begin with the first message 2 s after LEMON has stopped waiting.
        rig.scenario(
            "codex",
            None,
            json!([
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                first,
                {"expect": "user"},
                {"write": {"path": "late.txt", "text": "late\n"}},
                {"result": "Done late."},
                {"silent": "turn/start", "after": 1, "ms": 17_000}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": "codex"}]);
        let run = client.start_run(&workspace, one, "git --version", "start-doubt");
        let id = run["id"].as_str().unwrap().to_owned();
        let files = |r: &Value| r["agents"][0]["result"]["files"].as_i64();
        let begun = client.wait_run(&id, "the end of the first turn", |r| {
            if is_over {
                blocked(r, "taskFailed") || r["state"] == "verified"
            } else {
                works_on_half(r)
            }
        });
        let session = begun["agents"][0]["session"].as_i64().unwrap();
        wait_for(Duration::from_secs(10), "an idle agent", || {
            let shown = client.ok("session.show", json!({"session": session}));
            (shown["session"]["process"]["state"] == "idle").then_some(())
        });
        client.refused(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": "msg-doubt"}),
        );
        rig.scenario(
            "codex",
            None,
            json!([
                {"expect": "user"},
                {"write": {"path": "whole.txt", "text": "whole\n"}},
                {"result": "Done with the task."}
            ]),
        );
        let sent = client.ok(
            "session.send",
            json!({"session": session, "text": "Go on, please.", "change": "msg-again"}),
        );
        assert_eq!(sent["delivered"], "resumed", "{sent}");
        let verified = client.wait_run(&id, "the whole", |r| {
            r["state"] == "verified" && files(r) == Some(2)
        });
        assert!(!worktree(&verified, 0).join("late.txt").exists());
        // No attempt failed with the process that made room for the next one.
        for ended in client.kind(&id, "attempt.ended") {
            let said = ended["body"]["exit"]["error"]["text"].as_str();
            assert!(
                ended["body"]["state"] != "failed"
                    || said.is_some_and(|said| said.ends_with(LIMIT)),
                "{ended}"
            );
        }
    }
}

/// A message comes with the end of a turn that the limit ended, and its own turn is not confirmed. What
/// the first turn left is no result, whenever LEMON looks at the attempt.
#[test]
fn rn14_a_message_with_the_end_of_a_failed_turn_makes_no_result_of_it() {
    // The end of the turn, and the look of Codex at the message: at once behind it, or after a while.
    for (ends, looks) in [(1_500, 1_500), (1_000, 2_500)] {
        let mut rig = Rig::new();
        rig.scenario(
            "codex",
            None,
            json!([
                {"refuse": "turn/steer", "ms": looks},
                {"silent": "turn/start", "after": 1},
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                {"sleep": ends},
                at_the_limit("codex"),
                {"expect": "user"}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": "codex"}]);
        let run = client.start_run(&workspace, one, "git --version", "start-crossed");
        let id = run["id"].as_str().unwrap().to_owned();
        let works = client.wait_run(&id, "the first turn", works_on_half);
        let session = works["agents"][0]["session"].as_i64().unwrap();
        client.refused(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": "msg-crossed"}),
        );
        // LEMON takes no result within 10 s of a message.
        thread::sleep(Duration::from_secs(12));
        let now = client.show(&id);
        assert!(blocked(&now, "taskFailed"), "{now:#}");
        assert_eq!(now["agents"][0]["result"], Value::Null, "{now:#}");
        let said = now["agents"][0]["failure"]["text"].as_str().unwrap();
        assert!(said.ends_with(LIMIT), "{now:#}");
    }
}

/// The same where Codex begins the next turn with the message, but only after LEMON has told how the first
/// one ended: that turn is a new attempt.
#[test]
fn rn14_a_turn_that_follows_the_end_of_another_is_a_new_attempt() {
    // LEMON takes a result 10 s after a message at the earliest.
    for (first, looks) in [
        (at_the_limit("codex"), 3_000),
        (json!({"result": "Half of it."}), 14_000),
    ] {
        let mut rig = Rig::new();
        rig.scenario(
            "codex",
            None,
            json!([
                {"refuse": "turn/steer", "ms": looks},
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                {"sleep": 1_000},
                first,
                {"expect": "user"},
                {"sleep": 1_000},
                {"write": {"path": "whole.txt", "text": "whole\n"}},
                {"result": "Done with the task."}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": "codex"}]);
        let run = client.start_run(&workspace, one, "git --version", "start-follows");
        let id = run["id"].as_str().unwrap().to_owned();
        let works = client.wait_run(&id, "the first turn", works_on_half);
        let session = works["agents"][0]["session"].as_i64().unwrap();
        let sent = client.ok(
            "session.send",
            json!({"session": session, "text": "Go on.", "change": "msg-follows"}),
        );
        assert_eq!(sent["delivered"], "turn", "{sent:#}");
        let verified = client.wait_run(&id, "the whole", |r| {
            r["state"] == "verified" && r["agents"][0]["result"]["files"] == 2
        });
        let agent = &verified["agents"][0];
        assert_eq!(
            (&agent["session"], &agent["attempt"]),
            (&json!(session), &json!(2)),
            "{verified:#}"
        );
    }
}

/// A program can go on by itself after a turn that an error ended, as when a command of it is over. The
/// next conversation of its agent has the copy for itself.
#[test]
fn rn14_a_retry_has_the_copy_of_the_agent_for_itself() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        None,
        json!([
            {"expect": "user"},
            {"write": {"path": "half.txt", "text": "half\n"}},
            at_the_limit("claude"),
            {"sleep": 6_000},
            {"write": {"path": "late.txt", "text": "late\n"}},
            {"expect": "user"}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, one, "git --version", "start-alone");
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    let session = failed["agents"][0]["session"].as_i64().unwrap();
    rig.scenario(
        "claude",
        None,
        json!([
            {"expect": "user"},
            {"sleep": 8_000},
            {"write": {"path": "whole.txt", "text": "whole\n"}},
            {"result": "Done with the task."}
        ]),
    );
    client.ok(
        "coderun.retry",
        json!({"run": id, "agent": "a", "command": "retry-alone"}),
    );
    let verified = client.wait_state(&id, "verified");
    assert_eq!(verified["agents"][0]["result"]["files"], 2, "{verified:#}");
    let shown = client.ok("session.show", json!({"session": session}));
    assert_eq!(shown["session"]["process"]["state"], "ended", "{shown:#}");
}

/// The person tries again, and the next conversation cannot begin. A message brings the old one back, which
/// an error ends again: the retry after that ends it once more, and begins.
#[test]
fn rn14_a_retry_begins_also_after_one_that_could_not() {
    let mut rig = Rig::new();
    let fails = |file: &str| {
        json!([
            {"expect": "user"},
            {"write": {"path": file, "text": "half\n"}},
            at_the_limit("claude"),
            {"expect": "user"}
        ])
    };
    rig.scenario("claude", None, fails("half.txt"));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, one, "git --version", "start-twice");
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    let session = failed["agents"][0]["session"].as_i64().unwrap();

    // Claude Code is gone for a moment, as while it is installed anew.
    let programs = || fs::read_dir(&rig.bin).unwrap().map(|e| e.unwrap().path());
    let claude: Vec<PathBuf> = programs()
        .filter(|path| path.file_stem().unwrap() == "claude")
        .collect();
    let away = rig.base.join("away");
    fs::create_dir(&away).unwrap();
    let there = |path: &PathBuf| away.join(path.file_name().unwrap());
    claude
        .iter()
        .for_each(|path| fs::rename(path, there(path)).unwrap());
    let again = |command: &str| json!({"run": id, "agent": "a", "command": command});
    client.ok("coderun.retry", again("retry-1"));
    client.wait_run(&id, "the start that failed", |r| {
        blocked(r, "taskFailed")
            && r["agents"][0]["failure"]
                .to_string()
                .contains("notInstalled")
    });
    claude
        .iter()
        .for_each(|path| fs::rename(there(path), path).unwrap());

    rig.scenario("claude", None, fails("more.txt"));
    let on = json!({"session": session, "text": "Go on.", "change": "msg-twice"});
    client.ok("session.send", on);
    // The third attempt: the Run stands as after the second one until LEMON has seen the message.
    client.wait_run(&id, "the second error", |r| {
        blocked(r, "taskFailed") && r["agents"][0]["attempt"].as_i64() > Some(2)
    });
    let works = json!([
        {"expect": "user"},
        {"write": {"path": "whole.txt", "text": "whole\n"}},
        {"result": "Done with the task."}
    ]);
    rig.scenario("claude", None, works);
    client.ok("coderun.retry", again("retry-2"));
    let verified = client.wait_state(&id, "verified");
    assert_eq!(verified["agents"][0]["result"]["files"], 3, "{verified:#}");
    assert_ne!(verified["agents"][0]["session"], session, "{verified:#}");
}

/// A Claude Code begins a turn by itself, as when a command that it left in the background is over: `turn`
/// is what it does then. The Run had the result of its first turn and is in work again. Answers with its ID
/// and the conversation.
fn goes_on_after_its_result(rig: &mut Rig, turn: &[Value]) -> (Client, String, Value) {
    let half = [("half.txt", "half\n")];
    rig.scenario("claude", None, goes_on_by_itself(&half, 15_000, turn));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, one, "git --version", "start-by-itself");
    let id = run["id"].as_str().unwrap().to_owned();
    let works = client.wait_run(&id, "the first turn", works_on_half);
    let session = works["agents"][0]["session"].clone();
    let is_done = json!({"run": id, "agent": "a", "command": "done-by-itself"});
    client.ok("coderun.markDone", is_done);
    let first = client.wait_state(&id, "verified");
    assert_eq!(first["agents"][0]["result"]["files"], 1, "{first:#}");
    client.wait_state(&id, "running");
    (client, id, session)
}

/// What the agent does in a turn that it begins by itself is in the result, also when LEMON had made one
/// before, and that one cannot be applied meanwhile.
#[test]
fn rn14_a_turn_that_the_agent_begins_by_itself_is_a_new_attempt() {
    let mut rig = Rig::new();
    let whole = json!({"write": {"path": "whole.txt", "text": "whole\n"}});
    let turn = [json!({"sleep": 2_000}), whole, turn_is_over()];
    let (mut client, id, session) = goes_on_after_its_result(&mut rig, &turn);
    let verified = client.wait_state(&id, "verified");
    let agent = &verified["agents"][0];
    assert_eq!(
        (
            &agent["session"],
            &agent["attempt"],
            &agent["result"]["files"]
        ),
        (&session, &json!(2), &json!(2)),
        "{verified:#}"
    );
}

/// An error ends such a turn, as when a limit is reached. What it left is no result, and the one before it
/// cannot be applied.
#[test]
fn rn14_an_error_in_a_turn_that_the_agent_began_by_itself_fails_its_attempt() {
    let mut rig = Rig::new();
    let part = json!({"write": {"path": "part.txt", "text": "part\n"}});
    let turn = [json!({"sleep": 2_000}), part, at_the_limit("claude")];
    let (mut client, id, _) = goes_on_after_its_result(&mut rig, &turn);
    let over = client.wait_run(&id, "the end of the second turn", |r| {
        r["agents"][0]["attempt"] == 2 && r["state"] != "running"
    });
    assert!(blocked(&over, "taskFailed"), "{over:#}");
    let agent = &over["agents"][0];
    assert_eq!(
        agent["failure"]["text"],
        format!("Claude Code reported an error: {LIMIT}")
    );
    assert_eq!(agent["result"]["files"], 1, "{over:#}");
    client.approve(&id, None, "approve-part").unwrap_err();
}

/// It goes on by itself after a turn that an error ended, too: its work has not failed then.
#[test]
fn rn14_an_agent_that_goes_on_by_itself_after_an_error_has_a_result() {
    let mut rig = Rig::new();
    let whole = json!({"write": {"path": "whole.txt", "text": "whole\n"}});
    let turn = [json!({"sleep": 2_000}), whole, turn_is_over()];
    let mut steps = goes_on_by_itself(&[("half.txt", "half\n")], 5_000, &turn);
    steps[2] = at_the_limit("claude");
    rig.scenario("claude", None, steps);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, one, "git --version", "start-after-error");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    client.wait_state(&id, "running");
    let over = client.wait_run(&id, "the end of the second turn", |r| {
        r["agents"][0]["attempt"] == 2 && r["state"] != "running"
    });
    let agent = &over["agents"][0];
    assert_eq!(
        (&over["state"], &agent["result"]["files"]),
        (&json!("verified"), &json!(2)),
        "{over:#}"
    );
}

/// The host ends in such a turn, or the person stops the agent. The result before it lacks what the agent
/// did since, and is not there again when another conversation goes on with the work.
#[test]
fn rn14_a_cut_in_a_turn_that_the_agent_began_by_itself_brings_no_old_result_back() {
    for is_stopped in [false, true] {
        let mut rig = Rig::new();
        let part = json!({"write": {"path": "part.txt", "text": "part\n"}});
        let turn = [part, json!({"sleep": 60_000})];
        let (mut client, id, _) = goes_on_after_its_result(&mut rig, &turn);
        client.wait_run(&id, "the second turn", |r| {
            worktree(r, 0).join("part.txt").exists()
        });
        rig.scenario("claude", None, writes(2_000, &[("whole.txt", "whole\n")]));
        let of = |command: &str| json!({"run": id, "agent": "a", "command": command});
        if is_stopped {
            client.ok("coderun.cancel", of("stop-cut"));
        } else {
            drop(client);
            rig.kill_host();
            client = rig.serve();
            client.wait_state(&id, "interrupted");
            client.ok(
                "coderun.resume",
                json!({"run": id, "command": "resume-cut"}),
            );
        }
        client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
        client.ok("coderun.retry", of("retry-cut"));
        let verified = client.wait_state(&id, "verified");
        let commit = verified["merge"]["commit"].as_str().unwrap();
        let files = rig.git(&["ls-tree", "--name-only", commit]);
        for made in ["half.txt", "part.txt", "whole.txt"] {
            assert!(files.lines().any(|name| name == made), "{made}: {files}");
        }
    }
}

/// The person tries again, or gives the work to another program, instead of writing. The conversation that
/// has not begun with their message ends before the next one begins in its copy, and the message stays
/// with the person.
#[test]
fn rn14_a_retry_begins_when_an_agent_with_a_message_in_doubt_is_gone() {
    for next in ["codex", "claude"] {
        begins_after_a_doubt(next);
    }
}

fn begins_after_a_doubt(next: &str) {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        None,
        json!([
            {"expect": "user"},
            {"write": {"path": "half.txt", "text": "half\n"}},
            at_the_limit("codex"),
            {"expect": "user"},
            {"write": {"path": "late.txt", "text": "late\n"}},
            {"result": "Done late."},
            {"silent": "turn/start", "after": 1, "ms": 17_000}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let one = json!([{"tool": "codex"}]);
    let run = client.start_run(&workspace, one, "git --version", "start-doubt");
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    let session = failed["agents"][0]["session"].as_i64().unwrap();
    client.refused(
        "session.send",
        json!({"session": session, "text": "Go on.", "change": "msg-doubt"}),
    );
    rig.scenario(
        next,
        None,
        json!([
            {"expect": "user"},
            {"sleep": 4_000},
            {"write": {"path": "whole.txt", "text": "whole\n"}},
            {"result": "Done with the task."}
        ]),
    );
    // LEMON has seen that the message is in doubt.
    client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    let mut of = json!({"run": id, "agent": "a", "command": "again"});
    let method = if next == "claude" {
        of["tool"] = json!("claude-code");
        "coderun.assign"
    } else {
        "coderun.retry"
    };
    client.ok(method, of);
    let verified = client.wait_state(&id, "verified");
    assert_eq!(verified["agents"][0]["result"]["files"], 2, "{verified:#}");
    assert_ne!(verified["agents"][0]["session"], session, "{verified:#}");
    let told = rig.log_lines();
    let told = told
        .iter()
        .filter(|line| line["kind"] == "in" && line["data"].to_string().contains("Go on."));
    assert_eq!(told.count(), 1, "only the first conversation got it");
}

/// The same where LEMON looks at the attempt only later: the process has ended well by then, or another
/// notice stands in the place of the error.
#[test]
fn rn14_what_an_error_ended_is_no_result_however_late_it_is_seen() {
    let no_tools = json!({"emit": {"method": "mcpServer/startupStatus/updated", "params": {
        "threadId": "{{thread}}", "name": "lemonade", "environmentId": null, "status": "failed",
        "durationMs": 20, "error": "gone", "failureReason": null}}});
    for (tool, name, last) in [
        ("claude-code", "claude", json!({"exit": 0})),
        ("codex", "codex", json!({"exit": 0})),
        ("codex", "codex", no_tools),
    ] {
        let mut rig = Rig::new();
        rig.scenario(
            name,
            None,
            json!([
                {"expect": "user"},
                {"write": {"path": "half.txt", "text": "half\n"}},
                at_the_limit(name),
                last
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let one = json!([{"tool": tool}]);
        let run = client.start_run(&workspace, one, "git --version", "start-late");
        let id = run["id"].as_str().unwrap().to_owned();
        let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
        let agent = &failed["agents"][0];
        assert_eq!(agent["state"], "failed", "{failed:#}");
        assert_eq!(agent["result"], Value::Null, "{failed:#}");
        let said = agent["failure"]["text"].as_str().unwrap();
        assert!(
            said.ends_with(&format!("reported an error: {LIMIT}")),
            "{said}"
        );
    }
}

#[test]
fn rn15_a_message_to_a_done_agent_discards_the_merge() {
    let mut rig = Rig::new();
    let (mut client, _workspace, run) =
        verified_pair(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let id = run["id"].as_str().unwrap().to_owned();
    let session = run["agents"][0]["session"].as_i64().unwrap();
    client.ok(
        "session.send",
        json!({"session": session, "text": "One more thing, please.", "change": "msg-rn15"}),
    );
    let reopened = client.wait_run(&id, "the agent reopened", |r| {
        r["agents"][0]["state"] == "running" && r["merge"]["state"] == "pending"
    });
    assert!(reopened["merge"]["commit"].is_null());
    assert!(reopened["verification"].is_null());
    assert_eq!(reopened["agents"][0]["attempt"], 2);
    assert!(
        client
            .kind(&id, "merge.recorded")
            .iter()
            .any(|e| e["body"]["discarded"] == true)
    );
    // Done again after the quiet time: merged and verified again.
    client.wait_state(&id, "verified");
}

#[test]
fn rn21_three_failed_checks_retry_twice_then_block_task_failed() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(
        &workspace,
        json!([{"tool": "claude-code"}]),
        "exit 3",
        "start-rn21",
    );
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    let agent = &failed["agents"][0];
    assert_eq!(agent["state"], "failed");
    assert_eq!(agent["attempt"], 3);
    assert_eq!(agent["verify"]["attempt"], 3);
    assert_eq!(agent["failure"]["code"], "run.attempt.stopped");
    assert_eq!(
        agent["failure"]["text"],
        "Attempt 3 failed: exit 3 exit 3. LEMON does not try again; tell the agent what to do or stop it."
    );
    let retries = client.kind(&id, "attempt.retry");
    assert_eq!(retries.len(), 2);
    assert!(retries.iter().all(|e| e["body"]["reason"] == "verify"));
    // The two retries reached the agent as new turns with the failure.
    let session = agent["session"].as_i64().unwrap();
    let journal = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 1000}),
    );
    let prompts: Vec<String> = journal["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["session"] == session && e["kind"] == "prompt")
        .map(|e| e["detail"]["text"].as_str().unwrap_or("").to_owned())
        .collect();
    let retry_prompts: Vec<&String> = prompts
        .iter()
        .filter(|p| p.starts_with("exit 3 failed with exit 3 in your worktree."))
        .collect();
    assert_eq!(retry_prompts.len(), 2, "{prompts:?}");

    // A client can never mark a message as LEMON's: `retry` is not a param of session.send.
    let (kind, _) = client.refused(
        "session.send",
        json!({"session": session, "text": "Mine.", "change": "msg-rn21-mark", "retry": true}),
    );
    assert_eq!(kind, "invalid");

    // A message of the person starts attempt 4.
    client.ok(
        "session.send",
        json!({"session": session, "text": "Leave the check as it is.", "change": "msg-rn21"}),
    );
    client.wait_run(&id, "attempt 4", |r| {
        r["agents"][0]["attempt"] == 4 && r["agents"][0]["state"] != "failed"
    });

    // LEMON's retries read as LEMON's, the person's message as theirs (section 9.4, N3-P2-22):
    // the retry's prompt carries `by: lemon` and its fact is `steps.fact.lemonAsked`.
    let view = client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    );
    let marks: Vec<(String, Value)> = view["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "prompt")
        .map(|e| {
            let text = e["detail"]["text"].as_str().unwrap_or("");
            (
                text.lines().next().unwrap_or("").to_owned(),
                e["detail"]["by"].clone(),
            )
        })
        .collect();
    for (text, by) in &marks {
        let retry = text.starts_with("exit 3 failed with exit 3 in your worktree.");
        assert_eq!(
            by,
            &if retry { json!("lemon") } else { Value::Null },
            "{marks:?}"
        );
    }
    let facts: Vec<(String, String)> = view["steps"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| {
            let code = s["textCode"]["code"].as_str()?;
            matches!(code, "steps.fact.said" | "steps.fact.lemonAsked")
                .then(|| (code.to_owned(), s["text"].as_str().unwrap_or("").to_owned()))
        })
        .collect();
    let asked = facts
        .iter()
        .filter(|(code, text)| {
            code == "steps.fact.lemonAsked"
                && text.starts_with("LEMON asked again: exit 3 failed with exit 3")
        })
        .count();
    assert_eq!(asked, 2, "{facts:?}");
    assert!(
        facts.contains(&(
            "steps.fact.said".to_owned(),
            "You said: Leave the check as it is.".to_owned()
        )),
        "{facts:?}"
    );
    assert_eq!(facts.len(), 3, "{facts:?}");
}
