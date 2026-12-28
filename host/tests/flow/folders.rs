//! The folder of a flow request (docs/extension.md section 12.5, "Folder"): the workspace root or
//! a git worktree of the same repository has an index of its own, a folder inside one of them
//! gets the index of that checkout, and any other folder is refused.
use super::support::{MIN, Rig, T0, edges, node_ids, put_in};
use lemonade_host::api::ErrorKind;
use serde_json::{Value, json};
use std::{fs, path::Path};

const REFUSED: &str = "This folder is not part of the project.";

fn base() -> Rig {
    let rig = Rig::new(&[
        (
            "package.json",
            r#"{"name":"w","type":"module","bin":{"w":"src/main.js"}}"#,
        ),
        (
            "src/main.js",
            "import { util } from './util.js';\nutil();\n",
        ),
        ("src/util.js", "export function util() {}\n"),
    ]);
    rig.commit("base");
    rig
}

fn has(graph: &Value, id: &str) -> bool {
    node_ids(graph).iter().any(|n| n == id)
}

#[test]
fn a_worktree_of_the_repository_gets_its_own_graph() {
    let rig = base();
    let wt = rig.worktree("wt", "feature");
    // The worktree adds a file and an import the root does not have.
    put_in(&wt, "src/extra.js", "export const extra = 1;\n");
    put_in(
        &wt,
        "src/main.js",
        "import { util } from './util.js';\nimport { extra } from './extra.js';\nutil(extra);\n",
    );
    rig.call_in(&wt, "flow.refresh", json!({}), T0);
    let in_wt = rig.call_in(&wt, "flow.graph", json!({"level": "file"}), T0);
    let at_root = rig.graph(json!({"level": "file"}), T0);
    assert!(has(&in_wt, "f:src/extra.js"), "{:?}", node_ids(&in_wt));
    assert!(!has(&at_root, "f:src/extra.js"), "{:?}", node_ids(&at_root));
    assert!(
        edges(&in_wt)
            .iter()
            .any(|(from, to, _)| from == "f:src/main.js" && to == "f:src/extra.js")
    );
    assert!(
        !edges(&at_root)
            .iter()
            .any(|(_, to, _)| to == "f:src/extra.js")
    );
    // Each folder answers every method from its own index.
    let status = |folder: Option<&Path>| {
        let v = match folder {
            Some(f) => rig.call_in(f, "flow.status", json!({}), T0),
            None => rig.call("flow.status", json!({}), T0),
        };
        v["files"].as_i64().unwrap()
    };
    assert_eq!(status(Some(&wt)), 3);
    assert_eq!(status(None), 2);
    let found = rig.call_in(&wt, "flow.find", json!({"query": "extra"}), T0);
    assert!(
        found["matches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["path"] == "src/extra.js"),
        "{found}"
    );
    let root_found = rig.call("flow.find", json!({"query": "extra"}), T0);
    assert!(
        !root_found["matches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["path"] == "src/extra.js"),
        "{root_found}"
    );
    let impact = rig.call_in(
        &wt,
        "flow.impact",
        json!({"paths": ["src/extra.js"], "level": "file"}),
        T0,
    );
    assert!(
        impact["files"].to_string().contains("src/main.js"),
        "{impact}"
    );
    assert!(
        rig.try_call("flow.impact", json!({"paths": ["src/extra.js"]}), T0)
            .is_err(),
        "the root has no src/extra.js"
    );
    // The root named as the folder is the same index as no folder.
    let named = rig.call_in(&rig.root, "flow.graph", json!({"level": "file"}), T0);
    assert_eq!(node_ids(&named), node_ids(&at_root));
    assert_eq!(named["revision"], at_root["revision"]);
}

/// What a person can meet has a code, so that the window says it in their language (section 6.13);
/// what only a program can send wrong has none.
#[test]
fn a_refusal_a_person_can_meet_has_a_code() {
    let rig = base();
    rig.refresh(T0);
    let code = |method: &str, params: Value| {
        let error = rig.try_call(method, params, T0).unwrap_err();
        let Some(said) = error.coded else {
            return String::new();
        };
        assert_eq!(said.text, error.message);
        said.code
    };
    for (method, params, expected) in [
        (
            "flow.node",
            json!({"node": "f:src/gone.js"}),
            "flow.refused.noNode",
        ),
        (
            "flow.find",
            json!({"query": "x".repeat(5000)}),
            "flow.refused.queryTooLong",
        ),
        (
            "flow.impact",
            json!({"paths": ["src/gone.js"]}),
            "flow.refused.noSource",
        ),
        (
            "flow.graph",
            json!({"level": "file", "folder": rig.root.parent().unwrap()}),
            "flow.folder.outside",
        ),
        ("flow.graph", json!({"level": "planet"}), ""),
    ] {
        assert_eq!(code(method, params.clone()), expected, "{method} {params}");
    }
    let unknown = lemonade_host::flow::call_method(
        &rig.flow,
        &rig.journal,
        "flow.status",
        &json!({"workspace": "0123456789abcdef"}),
        T0,
    )
    .unwrap_err();
    assert_eq!(unknown.coded.unwrap().code, "flow.refused.unknownWorkspace");
    fs::rename(&rig.root, rig.root.with_file_name("moved")).unwrap();
    assert_eq!(
        code("flow.graph", json!({"level": "file"})),
        "flow.refused.noFolder"
    );
}

#[test]
fn the_sessions_of_a_worktree_show_on_its_map_only() {
    let rig = base();
    let wt = rig.worktree("wt", "feature");
    rig.start_in(&wt, "in-worktree", T0);
    rig.edit_in(
        &wt,
        "in-worktree",
        T0 + 1_000,
        "src/util.js",
        "export function util() { return 2; }\n",
    );
    let now = T0 + 2_000;
    // The journal names the session's tree as the folder is named.
    let (session, tree): (i64, String) = rig
        .journal
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row(
                    "SELECT id, tree FROM sessions WHERE agent_session='in-worktree'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap())
        })
        .unwrap();
    assert_eq!(tree, "../wt");
    rig.call_in(&wt, "flow.refresh", json!({}), now);
    let in_wt = rig.call_in(&wt, "flow.node", json!({"node": "f:src/util.js"}), now);
    let overlays = in_wt["overlays"].as_array().unwrap();
    assert!(
        overlays.iter().any(|o| o["kind"] == "editing"
            && o["session"] == session
            && o["tool"] == "claude-code"),
        "{in_wt}"
    );
    let changes = in_wt["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1, "{in_wt}");
    assert_eq!(changes[0]["path"], "src/util.js");
    assert_eq!(changes[0]["tree"], "../wt");
    // The root's file of the same path was not touched: no overlay, no change.
    rig.refresh(now);
    let at_root = rig.call("flow.node", json!({"node": "f:src/util.js"}), now);
    assert_eq!(at_root["overlays"], json!([]), "{at_root}");
    assert_eq!(at_root["changes"], json!([]), "{at_root}");
    assert_eq!(
        fs::read_to_string(rig.root.join("src/util.js")).unwrap(),
        "export function util() {}\n"
    );
    // The graph of the worktree opens nothing at the root: a later read sees no overlay there.
    let later = rig.call("flow.node", json!({"node": "f:src/util.js"}), now + MIN);
    assert_eq!(later["overlays"], json!([]));
}

/// A session of the main folder writes a file of the worktree beside it (section 3.3): the edit is
/// that worktree's, whose map, changes and impact have it, and the main folder's file of the same
/// path was not touched.
#[test]
fn an_edit_in_another_worktree_shows_on_the_map_of_that_worktree_only() {
    let rig = base();
    let wt = rig.worktree("wt", "feature");
    rig.refresh(T0);
    rig.call_in(&wt, "flow.refresh", json!({}), T0);
    rig.start("at-root", T0);
    rig.prompt("at-root", T0 + 500, "Change the worktree");
    let there = wt.join("src/util.js");
    rig.edit(
        "at-root",
        T0 + 1_000,
        there.to_str().unwrap(),
        "export function util() { return 2; }\n",
    );
    let now = T0 + 2_000;
    let node = json!({"node": "f:src/util.js"});
    let in_wt = rig.call_in(&wt, "flow.node", node.clone(), now);
    let editing = |v: &Value| {
        let all = v["overlays"].as_array().unwrap();
        all.iter().filter(|o| o["kind"] == "editing").count()
    };
    assert_eq!(editing(&in_wt), 1, "{in_wt}");
    assert_eq!(in_wt["changes"][0]["tree"], "../wt", "{in_wt}");
    assert_eq!(in_wt["why"]["episodes"].as_array().unwrap().len(), 1);
    let at_root = rig.call("flow.node", node, now);
    assert_eq!(editing(&at_root), 0, "{at_root}");
    assert_eq!(at_root["changes"], json!([]), "{at_root}");
    assert_eq!(at_root["why"]["episodes"], json!([]), "{at_root}");

    let paths = json!({"paths": ["src/util.js"]});
    let by = |v: Value| v["changedBy"].as_array().unwrap().len();
    assert_eq!(by(rig.call_in(&wt, "flow.impact", paths.clone(), now)), 1);
    assert_eq!(by(rig.call("flow.impact", paths, now)), 0);
}

#[test]
fn a_folder_inside_a_checkout_gets_the_map_of_that_checkout() {
    let rig = base();
    let wt = rig.worktree("wt", "feature");
    put_in(&wt, "src/deep/extra.js", "export const extra = 1;\n");
    rig.call_in(&wt, "flow.refresh", json!({}), T0);
    rig.refresh(T0);
    let methods = [
        ("flow.graph", json!({"level": "file"})),
        ("flow.node", json!({"node": "f:src/main.js"})),
        ("flow.find", json!({"query": "main"})),
        ("flow.status", json!({})),
        ("flow.impact", json!({"paths": ["src/util.js"]})),
    ];
    for (top, inside) in [
        (rig.root.clone(), rig.root.join("src")),
        (wt.clone(), wt.join("src")),
        (wt.clone(), wt.join("src/deep")),
    ] {
        for (method, params) in &methods {
            assert_eq!(
                rig.call_in(&inside, method, params.clone(), T0),
                rig.call_in(&top, method, params.clone(), T0),
                "{method} in {}",
                inside.display()
            );
        }
    }
    let at_root = rig.call_in(
        &rig.root.join("src"),
        "flow.graph",
        json!({"level": "file"}),
        T0,
    );
    assert!(has(&at_root, "f:src/main.js"), "{:?}", node_ids(&at_root));
    assert!(!has(&at_root, "f:src/deep/extra.js"));
    // A folder with an empty `.git` is no checkout of its own, as for the journal.
    fs::create_dir_all(rig.root.join("src/inner/.git")).unwrap();
    let inner = rig.call_in(&rig.root.join("src/inner"), "flow.status", json!({}), T0);
    assert_eq!(inner["files"], 2);
    // An edit inside the subfolder is found by a refresh that names the subfolder.
    put_in(&wt, "src/deep/more.js", "export const more = 1;\n");
    rig.call_in(&wt.join("src/deep"), "flow.refresh", json!({}), T0 + MIN);
    let after = rig.call_in(&wt, "flow.graph", json!({"level": "file"}), T0 + MIN);
    assert!(has(&after, "f:src/deep/more.js"), "{:?}", node_ids(&after));
}

#[test]
fn a_foreign_folder_is_refused() {
    let rig = base();
    let other = tempfile::tempdir().unwrap();
    let other = fs::canonicalize(other.path()).unwrap();
    rig.git(&other, &["init", "-q", "-b", "main"]);
    // A clone of the same repository has a git common directory of its own.
    let clone = rig.root.parent().unwrap().join("clone");
    rig.git(
        rig.root.parent().unwrap(),
        &[
            "clone",
            "-q",
            rig.root.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    // A repository inside this one, a submodule for example, is a repository of its own.
    let nested = rig.root.join("vendored");
    fs::create_dir_all(&nested).unwrap();
    rig.git(&nested, &["init", "-q", "-b", "main"]);
    fs::create_dir_all(nested.join("lib")).unwrap();
    let in_nested = nested.join("lib");
    let missing = rig.root.join("no-such-folder");
    let calls = [
        ("flow.graph", json!({"level": "file"})),
        ("flow.node", json!({"node": "f:src/main.js"})),
        ("flow.find", json!({"query": "main"})),
        ("flow.refresh", json!({})),
        ("flow.status", json!({})),
        ("flow.impact", json!({"paths": ["src/util.js"]})),
    ];
    for folder in [
        other.to_str().unwrap(),
        clone.to_str().unwrap(),
        nested.to_str().unwrap(),
        in_nested.to_str().unwrap(),
        rig.root.parent().unwrap().to_str().unwrap(),
        missing.to_str().unwrap(),
        "src",
        "",
    ] {
        for (method, params) in &calls {
            let mut params = params.clone();
            params["folder"] = json!(folder);
            let e = rig
                .try_call(method, params, T0)
                .expect_err(&format!("{method} in {folder}"));
            assert_eq!(e.kind, ErrorKind::Invalid, "{method} in {folder}");
            assert_eq!(e.message, REFUSED, "{method} in {folder}");
        }
    }
    // Without folder, the workspace root.
    rig.refresh(T0);
    assert_eq!(rig.call("flow.status", json!({}), T0)["files"], 2);
}
