//! RN40 (docs/extension.md section 14.8): a Run that begins at a branch. Its copies have the files of the
//! branch and not those of the folder, and its result comes into the folder the way of a result that was
//! made on an older one: checked again there, then applied.
use super::{
    stopped::tree,
    support::{Client, Rig, two_agents, writes},
};
use serde_json::{Value, json};
use std::{fs, path::Path};

const LINES: &str = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";

fn with(line: &str, text: &str) -> String {
    LINES.replacen(line, text, 1)
}

/// A repository whose branch `earlier` has the first commit and one more, while `main` moved on, with a
/// change that is not committed. Answers the newest commit of `earlier`.
fn moved_on(rig: &Rig) -> String {
    rig.git(&["branch", "earlier"]);
    rig.git(&["checkout", "-q", "earlier"]);
    rig.file("then.txt", "of the branch\n");
    rig.commit("of the branch");
    rig.git(&["checkout", "-q", "main"]);
    rig.file("src/lib.txt", &with("one", "the first"));
    rig.file("now.txt", "later\n");
    rig.commit("later");
    rig.file("README.md", "not committed\n");
    commit_of(rig, "earlier")
}

fn commit_of(rig: &Rig, name: &str) -> String {
    rig.git(&["rev-parse", name]).trim().to_owned()
}

fn start(client: &mut Client, workspace: &str, base: &str, command: &str) -> Result<Value, Value> {
    let params = json!({
        "workspace": workspace, "task": "Change the list.", "agents": two_agents(),
        "verify": "git --version", "base": base, "command": command,
    });
    client.rpc("coderun.start", params)
}

fn id_of(run: &Value) -> String {
    run["id"].as_str().unwrap().to_owned()
}

fn recheck(client: &mut Client, run: &str) -> String {
    let next = client.ok("coderun.recheck", json!({"run": run, "command": "recheck"}));
    id_of(&next)
}

#[test]
fn rn40_a_run_begins_at_a_branch_and_its_result_is_checked_on_the_folder_first() {
    let mut rig = Rig::new();
    let commit = moved_on(&rig);
    let of_a = with("eight", "EIGHT");
    rig.scenario("claude", None, writes(0, &[("src/lib.txt", &of_a)]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let before = tree(&rig.repo);
    let index = fs::read(rig.repo.join(".git/index")).unwrap();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let begun = start(&mut client, &workspace, "earlier", "start-base").unwrap();
    let id = id_of(&begun);
    let base = json!({
        "head": commit, "commit": commit, "dirty": false, "digest": begun["base"]["digest"],
        "branch": "main", "from": "earlier",
    });
    assert_eq!(begun["base"], base);
    let created = &client.kind(&id, "run.created")[0]["body"]["base"];
    assert_eq!(created["from"], "earlier");
    // The same press again is the same Run, also when the branch has moved.
    rig.git(&["branch", "-f", "earlier", "main"]);
    let again = start(&mut client, &workspace, "earlier", "start-base").unwrap();
    assert_eq!(again["id"], id);

    let run = client.wait_state(&id, "verified");
    assert_eq!(run["base"], base);
    for agent in run["agents"].as_array().unwrap() {
        let copy = Path::new(agent["worktree"].as_str().unwrap());
        assert!(copy.join("then.txt").exists(), "{}", copy.display());
        assert!(!copy.join("now.txt").exists(), "{}", copy.display());
        let readme = fs::read_to_string(copy.join("README.md")).unwrap();
        assert_eq!(readme, "synthetic\n");
    }
    let paths = |run: &Value| -> Vec<String> {
        let changes = run["merge"]["changes"].as_array().unwrap().iter();
        changes
            .map(|c| c["path"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(paths(&run), ["b.txt", "src/lib.txt"]);
    assert_eq!(tree(&rig.repo), before);
    assert_eq!(fs::read(rig.repo.join(".git/index")).unwrap(), index);

    // The folder holds other files than the branch: refused as on a folder that moved on.
    let refusal = client.approve(&id, None, "approve-early").unwrap_err();
    let coded = &refusal["data"]["coded"];
    assert_eq!(coded["code"], "run.refused.folderChanged", "{refusal:#}");
    let named = "README.md, now.txt, src/lib.txt, then.txt";
    assert_eq!(coded["args"]["paths"], named);
    assert_eq!(tree(&rig.repo), before);

    let next = recheck(&mut client, &id);
    let run = client.wait_state(&next, "verified");
    assert!(run["base"].get("from").is_none(), "it began at the folder");
    assert_eq!(paths(&run), ["b.txt", "src/lib.txt"]);
    client.approve(&next, None, "approve-next").unwrap();
    let mut after = before;
    let both = with("one", "the first").replacen("eight", "EIGHT", 1);
    after.insert("src/lib.txt".to_owned(), format!("file {both}"));
    after.insert("b.txt".to_owned(), "file from b\n".to_owned());
    assert_eq!(tree(&rig.repo), after);
}

#[test]
fn rn40_a_result_that_conflicts_with_the_folder_is_not_applied() {
    let mut rig = Rig::new();
    moved_on(&rig);
    let of_a = with("one", "from a");
    rig.scenario("claude", None, writes(0, &[("src/lib.txt", &of_a)]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let before = tree(&rig.repo);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let id = id_of(&start(&mut client, &workspace, "earlier", "start-base").unwrap());
    client.wait_state(&id, "verified");
    let next = recheck(&mut client, &id);
    // The Run is blocked as soon as the result of a does not apply, and b is checked after that.
    let run = client.wait_run(&next, "the end of the picks", |r| {
        r["state"] == "blocked" && r["agents"][1]["state"] == "done"
    });
    let failure = run["agents"][0]["failure"].to_string();
    assert!(failure.contains("run.attempt.pickFailed"), "{run:#}");
    assert_eq!(tree(&rig.repo), before);
}

/// Nothing differs then, so there is nothing to check again.
#[test]
fn rn40_a_folder_that_is_at_the_branch_takes_the_result_at_once() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("a.txt", "from a\n")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = start(&mut client, &workspace, "main", "start-base").unwrap();
    let id = id_of(&run);
    client.wait_state(&id, "verified");
    rig.file("README.md", "saved meanwhile\n");
    client.approve(&id, None, "approve-early").unwrap_err();
    rig.file("README.md", "synthetic\n");
    client.approve(&id, None, "approve-main").unwrap();
    assert_eq!(rig.read("a.txt").as_deref(), Some("from a\n"));
}

#[test]
fn rn40_only_a_branch_of_the_repository_is_a_base() {
    let mut rig = Rig::new();
    let commit = moved_on(&rig);
    let main = commit_of(&rig, "main");
    rig.git(&["remote", "add", "origin", "https://host.invalid/notes.git"]);
    rig.git(&["update-ref", "refs/remotes/origin/topic", &main]);
    rig.git(&["tag", "v1"]);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    for name in [
        "",
        "none",
        "HEAD",
        "v1",
        "main~1",
        "refs/heads/main",
        "--help",
        "../earlier",
        "topic",
        "Earlier",
        commit.as_str(),
    ] {
        let refusal = start(&mut client, &workspace, name, "start-none").unwrap_err();
        let data = &refusal["data"];
        assert_eq!(data["coded"]["code"], "branch.refused.unknown", "{name}");
        assert_eq!(data["coded"]["args"]["branch"], name);
        assert_eq!(data["kind"], "not_found", "{name}");
    }
    let runs = client.ok("coderun.list", json!({"workspace": workspace}));
    assert_eq!(runs["runs"], json!([]));
    assert_eq!(rig.worktrees().len(), 1);
    let run = start(&mut client, &workspace, "origin/topic", "start-remote").unwrap();
    assert_eq!(run["base"]["commit"], main);
    assert_eq!(run["base"]["from"], "origin/topic");
    let cancel = json!({"run": run["id"], "command": "cancel"});
    client.ok("coderun.cancel", cancel);
}
