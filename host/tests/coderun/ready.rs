//! RN37 (docs/extension.md section 14.8): whether a Run can start in a folder is the answer of the
//! host that holds it, by the check `coderun.start` begins with; and a Run of a folder inside a
//! checkout is a Run of the checkout.
use super::support::{Client, Rig, two_agents, writes};
use serde_json::{Value, json};
use std::{fs, path::Path};

/// The workspace of a folder, as `journal.open` answers for it.
fn open(client: &mut Client, folder: &Path) -> Value {
    client.ok("journal.open", json!({"root": folder}))
}

/// Whether a Run can start there: `yes`, or the code of the reason.
fn ready(client: &mut Client, workspace: &Value) -> String {
    let answer = client.ok("coderun.ready", json!({"workspace": workspace["id"]}));
    match answer["refused"]["code"].as_str() {
        Some(code) => {
            assert_eq!(answer["ready"], false, "{answer}");
            code.to_owned()
        }
        None => {
            assert_eq!(answer, json!({"ready": true}));
            "yes".to_owned()
        }
    }
}

#[test]
fn rn37_ready_answers_for_the_checkout_a_folder_is_in() {
    let mut rig = Rig::new();
    rig.file("packages/cli/main.txt", "synthetic\n");
    let beside = rig.repo.parent().unwrap().to_path_buf();
    let mut client = rig.serve();

    // The top, a folder below it and a linked worktree, whose `.git` is a file.
    let top = rig.repo.clone();
    let below = rig.repo.join("packages/cli");
    let linked = beside.join("linked");
    rig.git(&[
        "worktree",
        "add",
        "-q",
        "--detach",
        linked.to_str().unwrap(),
    ]);
    for folder in [&top, &below, &linked] {
        let workspace = open(&mut client, folder);
        assert_eq!(ready(&mut client, &workspace), "yes", "{folder:?}");
    }

    // A worktree of a bare repository has no main checkout: it is its own.
    let bare = beside.join("bare.git");
    let of_bare = beside.join("of-bare");
    rig.git(&["clone", "-q", "--bare", ".", bare.to_str().unwrap()]);
    rig.git(&[
        "--git-dir",
        bare.to_str().unwrap(),
        "worktree",
        "add",
        "-q",
        "--detach",
        of_bare.to_str().unwrap(),
    ]);
    let workspace = open(&mut client, &of_bare);
    assert_eq!(ready(&mut client, &workspace), "yes");

    // No git at all, then git without a commit.
    let plain = beside.join("plain");
    fs::create_dir(&plain).unwrap();
    let workspace = open(&mut client, &plain);
    assert_eq!(ready(&mut client, &workspace), "run.refused.notARepository");
    rig.git(&["init", "-q", plain.to_str().unwrap()]);
    assert_eq!(ready(&mut client, &workspace), "run.refused.noCommit");

    // A `.git` folder that holds no repository.
    let broken = beside.join("broken");
    fs::create_dir_all(broken.join(".git")).unwrap();
    let workspace = open(&mut client, &broken);
    assert_eq!(ready(&mut client, &workspace), "run.refused.notARepository");

    // A folder that is gone, and a workspace the host does not know.
    let gone = beside.join("gone");
    fs::create_dir(&gone).unwrap();
    let workspace = open(&mut client, &gone);
    fs::remove_dir(&gone).unwrap();
    assert_eq!(ready(&mut client, &workspace), "run.refused.notARepository");
    let (kind, _) = client.refused("coderun.ready", json!({"workspace": "none"}));
    assert_eq!(kind, "not_found");
}

/// The folder was a workspace before git came to the folder above it.
#[test]
fn rn37_a_run_of_a_folder_inside_a_checkout_is_a_run_of_the_checkout() {
    let mut rig = Rig::new();
    fs::remove_dir_all(rig.repo.join(".git")).unwrap();
    rig.file("packages/cli/main.txt", "synthetic\n");
    let mut client = rig.serve();
    let below = rig.repo.join("packages/cli");
    let part = open(&mut client, &below);
    rig.git(&["init", "-q"]);
    rig.commit("The first commit");
    rig.file("notes.txt", "beside it, not committed\n");

    rig.scenario(
        "claude",
        None,
        writes(0, &[("packages/cli/a.txt", "from a\n")]),
    );
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
    let id = part["id"].as_str().unwrap();
    let run = client.start_run(id, two_agents(), "git --version", "start-part");
    let id = run["id"].as_str().unwrap().to_owned();
    let run = client.wait_state(&id, "verified");
    let whole = open(&mut client, &rig.repo)["id"].clone();
    assert_eq!(run["workspace"], whole, "the workspace of the checkout");
    let session = run["agents"][0]["session"].as_i64().unwrap();
    let shown = client.ok(
        "journal.session",
        json!({"workspace": whole, "id": session}),
    );
    assert_eq!(shown["session"]["run"], id, "{shown:#}");
    let listed = client.ok("coderun.list", json!({"workspace": whole}));
    assert_eq!(listed["runs"][0]["id"], id);

    client.approve(&id, None, "approve-part").unwrap();
    client.wait_state(&id, "approved");
    assert_eq!(rig.read("packages/cli/a.txt").unwrap(), "from a\n");
    assert_eq!(rig.read("b.txt").unwrap(), "from b\n");
    assert_eq!(rig.read("notes.txt").unwrap(), "beside it, not committed\n");
    assert_eq!(ready(&mut client, &part), "yes");
}
