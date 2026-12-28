//! F11: the synthetic copy of the demo project expense-cli (its files and import lines as in
//! the demo, every other line synthetic), indexed, equals its hand-written `expected.json`.
use crate::support::*;
use serde_json::{Value, json};

#[test]
fn f11_expense_cli_graph_equals_expected_json() {
    let want = expected("expense-cli");
    let rig = Rig::fixture("expense-cli");
    let shown = rig.graph(json!({"level": "file", "external": true}), T0);
    let plain = rig.call("flow.graph", json!({"level": "file"}), T0);

    // Files: the file nodes and the tests of the tests lane.
    let mut files: Vec<String> = Vec::new();
    let mut tests: Vec<String> = Vec::new();
    for n in shown["nodes"].as_array().unwrap() {
        match n["level"].as_str().unwrap() {
            "file" => files.push(n["path"].as_str().unwrap().to_owned()),
            "tests" => {
                for t in n["tests"].as_array().unwrap() {
                    tests.push(t["path"].as_str().unwrap().to_owned());
                }
            }
            _ => {}
        }
    }
    files.extend(tests.iter().cloned());
    files.sort();
    tests.sort();
    assert_eq!(files, strings(&want["files"]), "files");
    assert_eq!(tests, strings(&want["tests"]), "tests");

    let mut modules: Vec<String> = shown["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["level"] == "module")
        .map(|n| n["id"].as_str().unwrap().to_owned())
        .collect();
    modules.sort();
    assert_eq!(modules, strings(&want["modules"]), "modules");

    // Entry points with their reasons.
    assert_eq!(
        strings(&shown["entries"]),
        want["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["path"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    );
    for e in want["entries"].as_array().unwrap() {
        let path = e["path"].as_str().unwrap();
        assert_eq!(
            node(&shown, &format!("f:{path}"))["entry"],
            e["reason"],
            "{path}"
        );
    }

    // Edges with kinds and counts.
    let mut got: Vec<Value> = shown["edges"]
        .as_array()
        .unwrap()
        .iter()
        .map(
            |e| json!({"from": e["from"], "to": e["to"], "kinds": e["kinds"], "count": e["count"]}),
        )
        .collect();
    let mut want_edges = want["edges"].as_array().unwrap().clone();
    let key = |v: &Value| (v["from"].to_string(), v["to"].to_string());
    got.sort_by_key(key);
    want_edges.sort_by_key(key);
    assert_eq!(got, want_edges, "edges");

    // Layers with external nodes hidden.
    assert_eq!(plain["layers"], want["layers"], "layers");
    assert!(
        plain["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|n| n["level"] != "external")
    );
}

#[test]
fn the_panel_of_a_file_lists_its_own_edges_a_test_file_too() {
    let rig = Rig::fixture("expense-cli");
    rig.refresh(T0);
    let test = rig.call("flow.node", json!({"node": "f:test/core.test.js"}), T0);
    assert_eq!(test["node"]["id"], "f:test/core.test.js");
    assert_eq!(test["node"]["parent"], "t:test/");
    assert_eq!(
        strings(&test["imports"]),
        ["f:core/expense.js", "x:node:assert/strict", "x:node:test"]
    );
    assert_eq!(test["importers"], json!([]));
    let core = rig.call("flow.node", json!({"node": "f:core/expense.js"}), T0);
    assert_eq!(core["node"]["parent"], "m:core/");
    assert_eq!(
        strings(&core["importers"]),
        [
            "f:cli/main.js",
            "f:report/monthly.js",
            "f:storage/expenses.js",
            "f:test/core.test.js"
        ]
    );
    assert_eq!(core["files"], json!(["core/expense.js"]));
    assert_eq!(core["impact"]["level"], "file");
    let missing = rig
        .try_call("flow.node", json!({"node": "f:nope.js"}), T0)
        .unwrap_err();
    assert_eq!(missing.kind, lemonade_host::api::ErrorKind::NotFound);
}
