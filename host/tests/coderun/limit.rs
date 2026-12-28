//! RN25 to RN27 (docs/extension.md section 14.8): every Run request answers within the reply limit
//! of `lemonade-host client` however slow git is, and what a request leaves to the background pass
//! reaches the Run: its result, its failure with the reason, and its end after a host restart.
//!
//! git is held for the calls a request leaves behind or that another Run is at: held git never ends
//! by itself, so a request that waits for it never answers. It is slowed for the requests whose git
//! work was one call per file.
use super::{
    slow::{REPLY_LIMIT, SlowGit, answered},
    support::{Client, Rig, blocked, two_agents, wait_for, writes},
};
use serde_json::{Value, json};
use std::time::Duration;

/// Starts the host and a Run of one Claude Code and one Codex agent with git at its normal speed,
/// and waits until it is verified.
fn verified(rig: &mut Rig, files_a: &[(&str, &str)], files_b: &[(&str, &str)]) -> (Client, String) {
    rig.scenario("claude", None, writes(0, files_a));
    rig.scenario("codex", None, writes(0, files_b));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-limit");
    let id = id_of(&run);
    client.wait_state(&id, "verified");
    (client, id)
}

fn id_of(run: &Value) -> String {
    run["id"].as_str().unwrap().to_owned()
}

/// The answer of a request that must come in time, whatever it says.
fn in_time(client: &mut Client, git: &SlowGit, method: &str, params: Value) -> Value {
    let (answer, took) = answered(client, git, method, params);
    assert!(took < REPLY_LIMIT, "{method} took {took:.1?}");
    answer.unwrap_or_else(|e| panic!("{method} was refused: {e}"))
}

fn states(run: &Value) -> Vec<String> {
    run["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["state"].as_str().unwrap().to_owned())
        .collect()
}

fn nothing_left(rig: &Rig, run: &str) {
    wait_for(Duration::from_secs(30), "the worktrees removed", || {
        (!rig.root.join("worktrees").join(run).exists()
            && rig.worktrees().iter().all(|w| !w.contains(run))
            && rig.run_branches().is_empty())
        .then_some(())
    });
}

#[test]
fn rn25_start_answers_before_its_worktrees_are_made() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["hold worktree add"]);
    let agents: Vec<Value> = (0..6).map(|_| json!({"tool": "claude-code"})).collect();
    let start = json!({"workspace": workspace, "task": "Nothing to do.", "agents": agents,
                       "verify": "git --version", "command": "start-held"});
    let run = in_time(&mut client, &git, "coderun.start", start.clone());
    let id = id_of(&run);
    assert_eq!(states(&run), ["queued"; 6]);
    // Six of one agent: each has its letter behind the name.
    assert_eq!(
        run["agents"][5]["branch"],
        "lemonade/nothing-to-do-claude-f"
    );
    // The worktrees are made side by side, and nothing else waits for them.
    git.held("worktree add", 6);
    assert_eq!(client.ok("coderun.start", start), run, "the same command");
    in_time(&mut client, &git, "coderun.show", json!({"run": id}));
    let listed = in_time(
        &mut client,
        &git,
        "coderun.list",
        json!({"workspace": workspace}),
    );
    assert_eq!(listed["runs"].as_array().unwrap().len(), 1);
    for (method, state) in [("coderun.pause", "paused"), ("coderun.resume", "running")] {
        let params = json!({"run": id, "command": method.replace('.', "-")});
        assert_eq!(in_time(&mut client, &git, method, params)["state"], state);
    }
    assert!(rig.agent_pids().is_empty(), "no agent without its worktree");
    git.rules(&[]);
    client.wait_state(&id, "verified");
    assert_eq!(rig.agent_pids().len(), 6);
    assert_eq!(rig.run_branches().len(), 6);
}

#[test]
fn rn25_a_run_cancelled_while_its_worktrees_are_made_leaves_nothing() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["hold worktree add"]);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-gone");
    let id = id_of(&run);
    git.held("worktree add", 2);
    let cancelled = in_time(
        &mut client,
        &git,
        "coderun.cancel",
        json!({"run": id, "command": "cancel-held"}),
    );
    assert_eq!(cancelled["state"], "cancelled");
    git.rules(&[]);
    nothing_left(&rig, &id);
    assert!(rig.agent_pids().is_empty(), "no agent started");
}

/// The commit of another Run's finished turn never ends here; the request makes its own worktree
/// and starts its agent all the same.
#[test]
fn rn25_an_isolated_session_answers_while_another_runs_git_is_held() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["hold commit -q --no-verify"]);
    let one = json!([{"tool": "claude-code"}]);
    let other = client.start_run(&workspace, one, "git --version", "start-other");
    git.held("commit -q --no-verify", 1);
    let started = in_time(
        &mut client,
        &git,
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "isolated",
               "prompt": "Add a file.", "change": "isolated-held"}),
    );
    assert!(started["session"].is_i64(), "{started}");
    assert!(started["episode"].is_i64(), "{started}");
    let run = client.show(started["run"].as_str().unwrap());
    assert_eq!(run["agents"][0]["session"], started["session"]);
    assert_eq!(run["agents"][0]["branch"], "lemonade/add-a-file-claude");
    git.rules(&[]);
    client.wait_state(&id_of(&other), "verified");
}

#[test]
fn rn25_preview_and_approve_of_many_files_answer_with_a_slow_git() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let names: Vec<(String, String)> = (0..40)
        .map(|n| {
            (
                format!("made/file-{n:02}.txt"),
                format!("file {n} from a\n"),
            )
        })
        .collect();
    let list: Vec<(&str, &str)> = names.iter().map(|(p, t)| (&p[..], &t[..])).collect();
    let (mut client, id) = verified(&mut rig, &list, &[("b.txt", "from b\n")]);
    let whole = client.ok("coderun.preview", json!({"run": id}));
    git.rules(&["delay 1000"]);
    let preview = in_time(&mut client, &git, "coderun.preview", json!({"run": id}));
    assert_eq!(preview, whole, "a slow git changes nothing of the preview");
    assert_eq!(preview["files"].as_array().unwrap().len(), 41);
    let approve = json!({"run": id, "digest": preview["digest"], "command": "approve-slow"});
    let applied = in_time(&mut client, &git, "coderun.approve", approve.clone());
    git.rules(&[]);
    assert_eq!(applied["files"].as_array().unwrap().len(), 41);
    assert_eq!(applied["run"]["state"], "approved");
    for (path, text) in &names {
        assert_eq!(rig.read(path).as_ref(), Some(text), "{path}");
    }
    assert_eq!(client.ok("coderun.approve", approve), applied);
    nothing_left(&rig, &id);
}

#[test]
fn rn25_recheck_answers_before_the_results_are_applied_again() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let (mut client, id) = verified(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let pids = rig.agent_pids();
    rig.file("README.md", "changed by the person\n");
    git.rules(&["hold cherry-pick"]);
    let recheck = json!({"run": id, "command": "recheck-held"});
    let next = in_time(&mut client, &git, "coderun.recheck", recheck.clone());
    let next_id = id_of(&next);
    assert_eq!(states(&next), ["queued"; 2]);
    let old = client.show(&id);
    assert_eq!(old["state"], "superseded");
    assert_eq!(old["successor"], next["id"]);
    git.held("cherry-pick", 2);
    // Once: the same command answers the same Run, and another finds the old Run ended.
    assert_eq!(client.ok("coderun.recheck", recheck), next);
    let (kind, _) = client.refused(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-again"}),
    );
    assert_eq!(kind, "invalid");
    assert!(
        rig.worktrees().iter().any(|w| w.contains(&id)),
        "the results stay until they are applied again"
    );
    git.rules(&[]);
    let done = client.wait_state(&next_id, "verified");
    assert_eq!(done["agents"][0]["result"]["files"], 1);
    assert_eq!(rig.agent_pids(), pids, "no agent ran again");
    let started = client.kind(&next_id, "attempt.started");
    assert!(started.iter().all(|e| e["body"]["recheck"] == true));
    wait_for(Duration::from_secs(30), "the old worktrees gone", || {
        (!rig.root.join("worktrees").join(&id).exists()).then_some(())
    });
}

#[test]
fn rn25_resolve_answers_before_the_merge_goes_on() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let (mut client, id) = conflicted(&mut rig, &two_agents());
    git.rules(&["hold commit -q --no-edit"]);
    let resolved = in_time(
        &mut client,
        &git,
        "coderun.resolve",
        json!({"run": id, "path": "x.txt", "choice": {"agent": "a"}, "command": "resolve-held"}),
    );
    assert_eq!(resolved["merge"]["state"], "resolving");
    assert_eq!(resolved["merge"]["conflicts"][0]["resolved"], true);
    assert_eq!(resolved["state"], "running");
    git.rules(&[]);
    let done = client.wait_state(&id, "verified");
    let commit = done["merge"]["commit"].as_str().unwrap();
    assert_eq!(rig.git(&["show", &format!("{commit}:x.txt")]), "from a\n");
}

/// A Run whose agents all wrote `x.txt`: blocked on the conflict of the first two.
fn conflicted(rig: &mut Rig, agents: &Value) -> (Client, String) {
    rig.file("x.txt", "base line\n");
    rig.commit("a file");
    rig.scenario("claude", None, writes(0, &[("x.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("x.txt", "from b\n")]));
    rig.scenario("claude", Some("c"), writes(0, &[("x.txt", "from c\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(
        &workspace,
        agents.clone(),
        "git --version",
        "start-conflict",
    );
    let id = id_of(&run);
    client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    (client, id)
}

/// The pass looks at the folder every 2 s and compares it with the Run's base when it moved; here first
/// the look never ends, then the comparison.
#[test]
fn rn25_no_request_waits_for_the_git_of_the_background_pass() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    // The agent stays in its turn after its file is written.
    let stays = json!([{"expect": "user"}, {"write": {"path": "a.txt", "text": "from a\n"}},
                       {"sleep": 120_000}]);
    rig.scenario("claude", None, stays);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let pair = json!([{"tool": "claude-code"}, {"tool": "claude-code"}]);
    let run = client.start_run(&workspace, pair, "git --version", "start-pass");
    let id = id_of(&run);
    for agent in run["agents"].as_array().unwrap() {
        let file = std::path::Path::new(agent["worktree"].as_str().unwrap()).join("a.txt");
        wait_for(Duration::from_secs(60), "the agent's file", || {
            file.exists().then_some(())
        });
    }
    git.rules(&["hold status --porcelain=v2"]);
    git.held("status --porcelain=v2", 1);
    let mut ask = |method: &str, agent: Option<&str>| {
        let mut params = json!({"run": id, "command": method.replace('.', "-")});
        if let Some(agent) = agent {
            params["agent"] = json!(agent);
        }
        in_time(&mut client, &git, method, params)
    };
    let marked = ask("coderun.markDone", Some("a"));
    assert_eq!(marked["agents"][0]["state"], "verifying");
    assert_eq!(marked["agents"][0]["result"]["files"], 1);
    ask("coderun.pause", None);
    git.rules(&["hold diff --binary"]);
    std::fs::write(rig.repo.join("beside.txt"), "saved by the person\n").unwrap();
    git.held("diff --binary", 1);
    ask("coderun.resume", None);
    ask("coderun.cancel", Some("b"));
    client.wait_run(&id, "agent a done and b stopped", |r| {
        states(r) == ["done", "cancelled"]
    });
    let given = json!({"run": id, "agent": "b", "tool": "claude-code", "command": "assign-b"});
    let given = in_time(&mut client, &git, "coderun.assign", given);
    assert_eq!(given["agents"][1]["attempt"], 2);
    git.rules(&[]);
}

#[test]
fn rn25_requests_answer_while_worktrees_cannot_be_removed() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let (mut client, id) = verified(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    git.rules(&["hold worktree remove"]);
    let changed = in_time(
        &mut client,
        &git,
        "coderun.setVerify",
        json!({"run": id, "verify": "git version", "command": "verify-held"}),
    );
    assert_eq!(changed["merge"]["state"], "pending");
    assert_eq!(states(&changed), ["verifying"; 2]);
    git.rules(&[]);
    client.wait_state(&id, "verified");
    git.rules(&["hold worktree remove"]);
    let rejected = in_time(
        &mut client,
        &git,
        "coderun.reject",
        json!({"run": id, "command": "reject-held"}),
    );
    assert_eq!(rejected["state"], "rejected");
    // A worktree of the Run is listed until its branches are gone.
    git.rules(&["hold branch -D"]);
    git.held("branch -D", 1);
    assert_eq!(rig.worktrees().len(), 2, "the folder and the merge");
    assert_eq!(rig.run_branches().len(), 2);
    git.rules(&[]);
    nothing_left(&rig, &id);
}

/// Two Runs of one title at once: the second is named before git has the branches of the first. Each
/// has branches of its own, so the end of one leaves those of the other; a name that is free again
/// is given again.
#[test]
fn rn25_runs_of_one_title_never_share_a_branch() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let branches = |run: &Value| -> Vec<String> {
        let agents = run["agents"].as_array().unwrap().iter();
        agents
            .map(|a| a["branch"].as_str().unwrap().to_owned())
            .collect()
    };
    let plain = [
        "lemonade/add-the-files-claude",
        "lemonade/add-the-files-codex",
    ];
    git.rules(&["hold worktree add"]);
    let first = client.start_run(&workspace, two_agents(), "git --version", "start-one");
    let second = client.start_run(&workspace, two_agents(), "git --version", "start-two");
    assert_eq!(branches(&first), plain);
    assert_eq!(branches(&second), plain.map(|name| format!("{name}-2")));
    git.rules(&[]);
    let first = client.wait_state(&id_of(&first), "verified");
    let second = client.wait_state(&id_of(&second), "verified");
    assert_eq!(rig.run_branches().len(), 4);
    let reject = |client: &mut Client, run: &Value| {
        let id = id_of(run);
        let params = json!({"run": id, "command": format!("reject-{id}")});
        client.ok("coderun.reject", params);
        wait_for(Duration::from_secs(30), "the worktrees removed", || {
            (!rig.root.join("worktrees").join(&id).exists()).then_some(())
        });
    };
    reject(&mut client, &second);
    assert_eq!(rig.run_branches(), plain, "those of the first Run stay");
    reject(&mut client, &first);
    assert!(rig.run_branches().is_empty());
    let third = client.start_run(&workspace, two_agents(), "git --version", "start-three");
    assert_eq!(branches(&third), plain, "the names are free again");
    client.wait_state(&id_of(&third), "verified");
}

#[test]
fn rn26_a_worktree_git_cannot_make_fails_its_agent_with_the_reason() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["fail worktree add"]);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-fail");
    let id = id_of(&run);
    let failed = client.wait_run(&id, "taskFailed", |r| blocked(r, "taskFailed"));
    assert_eq!(states(&failed), ["failed"; 2]);
    assert_eq!(
        failed["agents"][0]["failure"]["text"],
        "Claude Code could not start: LEMON could not create a copy for the task. Details are in host.log."
    );
    assert!(rig.agent_pids().is_empty(), "no agent without its worktree");
    git.rules(&[]);
    for agent in ["a", "b"] {
        let retry = json!({"run": id, "agent": agent, "command": format!("retry-{agent}")});
        in_time(&mut client, &git, "coderun.retry", retry);
    }
    let done = client.wait_state(&id, "verified");
    assert_eq!(done["agents"][0]["attempt"], 2);
    assert_eq!(done["agents"][0]["branch"], "lemonade/add-the-files-claude");
}

#[test]
fn rn26_a_result_git_cannot_apply_again_says_so_and_a_retry_applies_it() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let (mut client, id) = verified(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let pids = rig.agent_pids();
    rig.file("README.md", "changed by the person\n");
    git.rules(&["fail LEMON Run #1 agent a:"]);
    let next = client.ok(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-fail"}),
    );
    let next = id_of(&next);
    let failed = client.wait_run(&next, "partialFailure", |r| blocked(r, "partialFailure"));
    let said = failed["agents"][0]["failure"]["text"].as_str().unwrap();
    assert!(said.contains("could not read an agent's result"), "{said}");
    git.rules(&[]);
    client.ok(
        "coderun.retry",
        json!({"run": next, "agent": "a", "command": "retry-pick"}),
    );
    let done = client.wait_state(&next, "verified");
    assert_eq!(done["agents"][0]["result"]["files"], 1);
    assert_eq!(rig.agent_pids(), pids, "no agent ran again");
}

#[test]
fn rn26_a_merge_git_cannot_make_blocks_the_run_until_a_retry() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["fail merge --no-ff"]);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-merge");
    let id = id_of(&run);
    let failed = client.wait_run(&id, "mergeConflict", |r| blocked(r, "mergeConflict"));
    assert_eq!(failed["merge"]["error"], "merge");
    git.rules(&[]);
    let again = client.ok(
        "coderun.retry",
        json!({"run": id, "agent": "a", "command": "retry-merge"}),
    );
    assert_eq!(again["merge"]["error"], Value::Null);
    assert_eq!(states(&again), ["done"; 2], "the agents' work is kept");
    client.wait_state(&id, "verified");
}

#[test]
fn rn27_a_restart_while_worktrees_are_made_loses_the_attempts_until_retry() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["hold worktree add"]);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-kill");
    let id = id_of(&run);
    git.held("worktree add", 2);
    drop(client);
    rig.kill_host();
    git.abandon();

    let mut client = rig.serve();
    let shown = client.wait_state(&id, "interrupted");
    assert_eq!(states(&shown), ["lost"; 2]);
    assert!(rig.agent_pids().is_empty(), "nothing started by itself");
    let retry = |client: &mut Client, agent: &str| {
        let params = json!({"run": id, "agent": agent, "command": format!("retry-{agent}")});
        client.ok("coderun.retry", params);
    };
    // The first one runs while the other is still lost.
    retry(&mut client, "a");
    client.wait_run(&id, "agent a at work", |r| {
        r["agents"][0]["session"].is_i64() && r["agents"][1]["state"] == "lost"
    });
    retry(&mut client, "b");
    client.wait_state(&id, "verified");
    assert_eq!(
        rig.run_branches(),
        [
            "lemonade/add-the-files-claude",
            "lemonade/add-the-files-codex"
        ]
    );
}

#[test]
fn rn27_a_restart_while_results_are_applied_again_keeps_them_for_the_retry() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let (mut client, id) = verified(&mut rig, &[("a.txt", "from a\n")], &[("b.txt", "from b\n")]);
    let pids = rig.agent_pids();
    rig.file("README.md", "changed by the person\n");
    git.rules(&["hold cherry-pick"]);
    let next = client.ok(
        "coderun.recheck",
        json!({"run": id, "command": "recheck-kill"}),
    );
    let next = id_of(&next);
    git.held("cherry-pick", 2);
    drop(client);
    rig.kill_host();
    git.abandon();

    let mut client = rig.serve();
    let shown = client.wait_state(&next, "interrupted");
    assert_eq!(states(&shown), ["lost"; 2]);
    assert_eq!(client.show(&id)["state"], "superseded");
    for agent in ["a", "b"] {
        client.ok(
            "coderun.retry",
            json!({"run": next, "agent": agent, "command": format!("again-{agent}")}),
        );
    }
    let done = client.wait_state(&next, "verified");
    let commit = done["merge"]["commit"].as_str().unwrap();
    assert_eq!(rig.git(&["show", &format!("{commit}:a.txt")]), "from a\n");
    assert_eq!(rig.git(&["show", &format!("{commit}:b.txt")]), "from b\n");
    assert_eq!(rig.agent_pids(), pids, "no agent ran again");
}

#[test]
fn rn27_a_restart_in_a_merge_goes_on_where_git_was() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    let three = json!([{"tool": "claude-code"}, {"tool": "codex"}, {"tool": "claude-code"}]);
    let (mut client, id) = conflicted(&mut rig, &three);
    git.rules(&["hold commit -q --no-edit"]);
    client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "x.txt", "choice": {"agent": "a"}, "command": "resolve-b"}),
    );
    git.held("commit -q --no-edit", 1);
    // The merge of b is concluded and c's conflicts, but the host ends before it records that.
    git.rules(&["hold --diff-filter=U"]);
    git.held("--diff-filter=U", 1);
    drop(client);
    rig.kill_host();
    git.abandon();

    let mut client = rig.serve();
    let shown = client.wait_run(&id, "the conflict of c", |r| {
        blocked(r, "mergeConflict") && r["merge"]["conflicts"].as_array().unwrap().len() == 2
    });
    assert_eq!(shown["merge"]["merged"], json!(["a", "b"]));
    let open = &shown["merge"]["conflicts"][1];
    assert_eq!(open["resolved"], false);
    assert_eq!(open["agents"][2], "c", "{open}");
    client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "x.txt", "choice": {"agent": "c"}, "command": "resolve-c"}),
    );
    let done = client.wait_state(&id, "verified");
    let commit = done["merge"]["commit"].as_str().unwrap();
    assert_eq!(rig.git(&["show", &format!("{commit}:x.txt")]), "from c\n");
}

/// A Run goes on for as long as its agents need, over a folder that mostly stands still.
#[test]
fn rn36_a_folder_that_stands_still_is_not_compared_again() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(600_000, &[]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(
        &workspace,
        json!([{"tool": "claude-code"}]),
        "git --version",
        "start-still",
    );
    let id = id_of(&run);
    let count = |text: &str| git.calls().iter().filter(|c| c.contains(text)).count();
    let looks = |more: usize| {
        let before = count("status --porcelain=v2");
        wait_for(Duration::from_secs(60), "looks at the folder", || {
            (count("status --porcelain=v2") >= before + more).then_some(())
        });
    };
    // The base takes the state of the folder once, and the first look compares it.
    looks(2);
    let (diffs, lists) = (count("diff --binary"), count("ls-files -z --others"));
    looks(3);
    assert_eq!(count("diff --binary"), diffs, "nothing changed");
    assert_eq!(count("ls-files -z --others"), lists, "nothing changed");
    assert_eq!(
        client.ok("coderun.show", json!({"run": id}))["stale"],
        false
    );
    // A change is seen as before, and so is the next one of the same file and its end.
    let path = rig.repo.join("beside.txt");
    std::fs::write(&path, "saved by the person\n").unwrap();
    let moved = |r: &Value| r["stale"] == true && r["stalePaths"] == json!(["beside.txt"]);
    client.wait_run(&id, "stale", moved);
    let diffs = count("diff --binary");
    looks(3);
    assert!(count("diff --binary") <= diffs + 1, "it stands still again");
    assert!(moved(&client.ok("coderun.show", json!({"run": id}))));
    std::fs::remove_file(&path).unwrap();
    client.wait_run(&id, "as it was", |r| r["stale"] == false);
}
