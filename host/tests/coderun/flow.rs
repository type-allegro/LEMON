//! RN30 to RN32 (docs/extension.md section 14.8): a Run without a verify command waits for the
//! person, a Run starts at once however slow git is, and a conflict names every place it settles.
use super::{
    slow::{SlowGit, answered},
    support::{Client, Rig, blocked, two_agents, wait_for, writes},
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf, time::Duration};

fn start(client: &mut Client, workspace: &str, agents: Value, verify: Option<&str>) -> String {
    let run = client.ok(
        "coderun.start",
        json!({"workspace": workspace, "task": "Add the files.", "agents": agents,
               "verify": verify, "command": "start-flow"}),
    );
    run["id"].as_str().unwrap().to_owned()
}

fn code(refusal: &Value) -> &str {
    refusal["data"]["coded"]["code"].as_str().unwrap_or("none")
}

#[test]
fn rn30_a_run_without_a_verify_command_waits_for_one() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let id = start(&mut client, &workspace, two_agents(), None);
    let run = client.wait_run(&id, "the block", |r| blocked(r, "needsVerify"));
    assert_eq!(run["stage"], "work", "{run:#}");
    assert!(run["verify"].is_null());
    assert_eq!(run["merge"]["state"], "pending");
    for agent in run["agents"].as_array().unwrap() {
        assert_eq!(agent["state"], "done");
        assert!(agent["verify"].is_null(), "no check ran: {agent:#}");
    }
    let refusal = client
        .rpc(
            "coderun.approve",
            json!({"run": id, "digest": "x", "command": "approve-1"}),
        )
        .unwrap_err();
    assert_eq!(code(&refusal), "run.refused.needsVerify");
    // It says so after a restart as well.
    drop(client);
    rig.stop_host();
    let mut client = rig.serve();
    assert!(blocked(&client.show(&id), "needsVerify"));

    let set = json!({"run": id, "verify": "git --version", "command": "set-1"});
    let run = client.ok("coderun.setVerify", set);
    assert_eq!(run["state"], "running", "{run:#}");
    assert!(run["block"].is_null());
    let run = client.wait_state(&id, "verified");
    assert_eq!(run["verify"], "git --version");
    client.approve(&id, None, "approve-2").unwrap();
    assert_eq!(rig.read("b.txt").as_deref(), Some("from b\n"));
}

/// A window reads the sessions while the agents start: one that has no Run yet would stand there
/// as a session of its own.
#[test]
fn rn38_an_agents_session_is_of_its_run_from_its_first_row() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE seen(session INTEGER, run TEXT);
         CREATE TRIGGER seen_driven AFTER UPDATE ON sessions WHEN NEW.origin='driven'
           BEGIN INSERT INTO seen VALUES (NEW.id, NEW.run); END;",
    )
    .unwrap();
    let id = start(&mut client, &workspace, two_agents(), Some("git --version"));
    client.wait_state(&id, "verified");
    let count = |of: &str| -> i64 { db.query_row(of, [], |r| r.get(0)).unwrap() };
    assert_eq!(count("SELECT count(DISTINCT session) FROM seen"), 2);
    assert_eq!(count("SELECT count(*) FROM seen WHERE run IS NULL"), 0);
}

#[test]
fn rn31_start_answers_within_two_seconds_when_git_takes_one() {
    let mut rig = Rig::new();
    let git = SlowGit::on(&mut rig);
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    rig.file("notes.txt", "not committed\n");
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    git.rules(&["delay 1000"]);
    let start = json!({"workspace": workspace, "task": "Add the files.", "agents": two_agents(),
                       "verify": "git --version", "command": "start-slow"});
    let (answer, took) = answered(&mut client, &git, "coderun.start", start.clone());
    let run = answer.unwrap();
    assert!(took < Duration::from_secs(2), "start took {took:.1?}");
    assert_eq!(run["state"], "running");
    assert_eq!(run["base"]["head"], rig.git(&["rev-parse", "HEAD"]).trim());
    let id = run["id"].as_str().unwrap().to_owned();
    // The same request again, as a client whose link was cut sends it: the same Run.
    assert_eq!(client.ok("coderun.start", start), run);
    git.rules(&[]);
    let run = client.wait_state(&id, "verified");
    assert_eq!(run["base"]["dirty"], true);
    let base = run["base"]["commit"].as_str().unwrap();
    assert_eq!(
        rig.git(&["show", &format!("{base}:notes.txt")]),
        "not committed\n"
    );
    let listed = client.ok("coderun.list", json!({"workspace": workspace}));
    assert_eq!(listed["runs"].as_array().unwrap().len(), 1);
}

#[test]
fn rn31_what_cannot_start_is_refused_at_once() {
    let mut rig = Rig::new();
    fs::remove_dir_all(rig.repo.join(".git")).unwrap();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let start = json!({"workspace": workspace, "task": "Add the files.", "agents": two_agents(),
                       "command": "start-none"});
    let refusal = client.rpc("coderun.start", start.clone()).unwrap_err();
    assert_eq!(code(&refusal), "run.refused.notARepository");
    rig.git(&["init", "-q"]);
    let refusal = client.rpc("coderun.start", start).unwrap_err();
    assert_eq!(code(&refusal), "run.refused.noCommit");
    let listed = client.ok("coderun.list", json!({"workspace": workspace}));
    assert_eq!(listed["runs"], json!([]));
}

/// git refuses to add a file it cannot read: the folder cannot be captured.
#[cfg(unix)]
#[test]
fn rn31_a_folder_git_cannot_capture_ends_the_run_with_the_reason() {
    use std::os::unix::fs::PermissionsExt;
    let mut rig = Rig::new();
    rig.file("secret.txt", "nobody reads it\n");
    let file = rig.repo.join("secret.txt");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let id = start(&mut client, &workspace, two_agents(), Some("git --version"));
    let run = client.wait_state(&id, "cancelled");
    assert_eq!(run["notice"]["code"], "run.refused.notCaptured", "{run:#}");
    assert!(rig.agent_pids().is_empty(), "no agent started");
    assert_eq!(client.kind(&id, "run.baseFailed").len(), 1);
    assert!(client.kind(&id, "run.cancelRequested").is_empty());
}

fn merge_dir(run: &Value) -> PathBuf {
    let worktree = PathBuf::from(run["agents"][0]["worktree"].as_str().unwrap());
    worktree.parent().unwrap().join("merge")
}

/// Lines 1 to 12 under a heading, with some replaced.
fn page(lines: &[(usize, &str)]) -> String {
    let mut text = "Orders\n=======\n".to_owned();
    for n in 1..=12 {
        let own = format!("line {n}");
        let line = lines
            .iter()
            .find(|(at, _)| *at == n)
            .map_or(&own[..], |l| l.1);
        text.push_str(line);
        text.push('\n');
    }
    text
}

#[test]
fn rn32_a_conflict_shows_every_place_and_every_agent() {
    let mut rig = Rig::new();
    rig.file("page.md", &page(&[]));
    rig.commit("a page");
    let (a, b) = (page(&[(1, "a's first")]), page(&[(11, "b's last")]));
    let c = page(&[(1, "c's first"), (11, "c's last")]);
    rig.scenario("claude", Some("a"), writes(0, &[("page.md", &a)]));
    rig.scenario("codex", None, writes(0, &[("page.md", &b)]));
    rig.scenario("claude", Some("c"), writes(0, &[("page.md", &c)]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let agents = json!([{"tool": "claude-code"}, {"tool": "codex"}, {"tool": "claude-code"}]);
    let id = start(&mut client, &workspace, agents, Some("git --version"));
    let run = client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    let conflict = &run["merge"]["conflicts"][0];
    assert_eq!(conflict["agents"], json!(["a", "b", "c"]));
    let places = conflict["places"].as_array().unwrap();
    assert_eq!(places.len(), 2, "{conflict:#}");
    assert_eq!(places[0]["lines"], json!([3, 7]));
    assert_eq!(places[0]["sides"][0]["agents"], json!(["a", "b"]));
    assert_eq!(places[0]["sides"][0]["lines"], json!(["a's first"]));
    assert_eq!(places[1]["sides"][0]["lines"], json!(["b's last"]));
    assert_eq!(places[1]["sides"][1]["agents"], json!(["c"]));
    assert_eq!(places[1]["sides"][1]["lines"], json!(["c's last"]));
    assert_eq!(conflict["lines"], json!([3, places[1]["lines"][1]]));
    let event = &client.kind(&id, "merge.recorded")[0]["body"]["text"];
    assert_eq!(event["code"], "run.event.conflict");
    assert_eq!(
        event["args"]["agents"],
        "Claude Code a, Codex, Claude Code c"
    );

    // The person settles it in the editor. The line under the heading is no conflict marker.
    client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "page.md", "choice": "editor", "command": "resolve-page"}),
    );
    let settled = page(&[(1, "both"), (11, "both")]);
    fs::write(merge_dir(&run).join("page.md"), &settled).unwrap();
    let run = client.wait_state(&id, "verified");
    let commit = run["merge"]["commit"].as_str().unwrap();
    assert_eq!(rig.git(&["show", &format!("{commit}:page.md")]), settled);
}

#[test]
fn rn32_one_agents_version_of_a_binary_file_is_taken_whole() {
    let mut rig = Rig::new();
    rig.file("logo.bin", "\u{0}base\n");
    rig.commit("a binary file");
    rig.scenario("claude", None, writes(0, &[("logo.bin", "\u{0}from a\n")]));
    rig.scenario("codex", None, writes(0, &[("logo.bin", "\u{0}from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let id = start(&mut client, &workspace, two_agents(), Some("git --version"));
    client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    client.ok(
        "coderun.resolve",
        json!({"run": id, "path": "logo.bin", "choice": {"agent": "b"}, "command": "resolve-bin"}),
    );
    client.wait_state(&id, "verified");
    client.approve(&id, None, "approve-bin").unwrap();
    assert_eq!(rig.read("logo.bin").as_deref(), Some("\u{0}from b\n"));
    wait_for(Duration::from_secs(30), "the worktrees gone", || {
        (!rig.root.join("worktrees").join(&id).exists()).then_some(())
    });
}
