//! RV8 (docs/extension.md section 13.8): reverting a Run after its apply restores the Run's files.
use super::support::{Rig, two_agents, writes};
use serde_json::{Value, json};

#[test]
fn rv8_reverting_an_applied_run_restores_its_files() {
    let mut rig = Rig::new();
    // One file the Run changes and one it creates.
    rig.scenario(
        "claude",
        None,
        writes(
            0,
            &[(
                "src/lib.txt",
                "one\ntwo\nthree by a\nfour\nfive\nsix\nseven\neight\n",
            )],
        ),
    );
    rig.scenario("codex", None, writes(0, &[("new.txt", "created by b\n")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-rv8");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    let applied = client.approve(&id, None, "approve-rv8").unwrap();
    assert_eq!(applied["files"], json!(["new.txt", "src/lib.txt"]));
    assert_eq!(
        rig.read("src/lib.txt").unwrap(),
        "one\ntwo\nthree by a\nfour\nfive\nsix\nseven\neight\n"
    );

    let preview = client.ok(
        "revert.preview",
        json!({"workspace": workspace, "target": {"kind": "run", "run": id}}),
    );
    let retire: Vec<Value> = preview["also"]
        .as_array()
        .map(|also| {
            also.iter()
                .filter(|a| a["kind"] == "retire")
                .map(|a| a["decision"].clone())
                .collect()
        })
        .unwrap_or_default();
    let reverted = client.ok(
        "revert.apply",
        json!({"workspace": workspace, "preview": preview["id"], "digest": preview["digest"],
               "retire": retire, "change": "revert-rv8"}),
    );
    let mut files: Vec<String> = reverted["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f.as_str().unwrap().to_owned())
        .collect();
    files.sort();
    assert_eq!(files, ["new.txt", "src/lib.txt"]);
    assert_eq!(
        rig.read("src/lib.txt").unwrap(),
        "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n"
    );
    assert!(
        rig.read("new.txt").is_none(),
        "the file the Run created is gone"
    );
}
