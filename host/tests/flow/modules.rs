//! F25: the modules of section 12.2 per language, the tests lane, a literal dynamic import as a
//! `dynamic` edge and a computed `require` counted as `unresolved` on its file and module.
use crate::support::*;
use serde_json::{Value, json};

fn rig() -> Rig {
    Rig::new(&[
        (
            "package.json",
            r#"{"name": "root", "private": true, "workspaces": ["packages/*"]}"#,
        ),
        (
            "packages/alpha/package.json",
            r#"{"name": "@m/alpha", "main": "src/index.ts"}"#,
        ),
        ("packages/alpha/src/index.ts", "export * from \"./util\";\n"),
        (
            "packages/alpha/src/util.ts",
            "export const a = 1;\nexport const lazy = import(\"./lazy\");\nconst name = process.env.PLUGIN ?? \"x\";\nexport const plugin = require(name);\n",
        ),
        ("packages/alpha/src/lazy.ts", "export const later = 2;\n"),
        (
            "packages/alpha/src/util.test.ts",
            "import { a } from \"./util\";\n\nexport const ok = a === 1;\n",
        ),
        ("packages/beta/package.json", r#"{"name": "@m/beta"}"#),
        (
            "packages/beta/index.ts",
            "import { a } from \"@m/alpha\";\n\nexport const b = a + 1;\n",
        ),
        (
            "web/components/index.ts",
            "export { Button } from \"./button\";\n",
        ),
        (
            "web/components/button.ts",
            "export const Button = \"button\";\n",
        ),
        (
            "web/app.ts",
            "import { Button } from \"./components\";\n\nexport const app = Button;\n",
        ),
        ("py/pkg/__init__.py", ""),
        (
            "py/pkg/core.py",
            "from pkg.ns import mod\n\nVALUE = mod.NAME\n",
        ),
        ("py/pkg/ns/mod.py", "NAME = \"ns\"\n"),
        (
            "py/tests/test_core.py",
            "from pkg.core import VALUE\n\n\ndef test_value():\n    assert VALUE\n",
        ),
        (
            "rs/Cargo.toml",
            "[package]\nname = \"modcrate\"\nversion = \"0.0.0\"\nedition = \"2021\"\n",
        ),
        ("rs/src/lib.rs", "pub mod foo;\n"),
        ("rs/src/foo.rs", "pub mod bar;\n"),
        ("rs/src/foo/bar.rs", "pub fn bar() {}\n"),
        ("go/go.mod", "module example.com/m\n\ngo 1.22\n"),
        (
            "go/pkg/a.go",
            "package pkg\n\nfunc A() int {\n\treturn 1\n}\n",
        ),
        (
            "go/pkg/a_test.go",
            "package pkg\n\nimport \"testing\"\n\nfunc TestA(t *testing.T) {\n\tif A() != 1 {\n\t\tt.Fatal(\"a\")\n\t}\n}\n",
        ),
        (
            "tests/e2e/flow.test.ts",
            "import { app } from \"../../web/app\";\n\nexport const seen = app;\n",
        ),
    ])
}

fn by_level<'a>(graph: &'a Value, level: &str) -> Vec<&'a Value> {
    graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["level"] == level)
        .collect()
}

#[test]
fn f25_modules_tests_lane_dynamic_and_unresolved() {
    let rig = rig();
    let modules = rig.graph(json!({"level": "module"}), T0);
    let mut got: Vec<(String, u64, Value)> = by_level(&modules, "module")
        .into_iter()
        .map(|n| {
            (
                n["id"].as_str().unwrap().to_owned(),
                n["files"].as_u64().unwrap(),
                n["face"].clone(),
            )
        })
        .collect();
    got.sort_by(|a, b| a.0.cmp(&b.0));
    let m = |id: &str, files: u64, face: Value| (id.to_owned(), files, face);
    assert_eq!(
        got,
        vec![
            m("m:go/pkg/", 1, Value::Null),
            m(
                "m:packages/alpha/src/",
                3,
                json!("packages/alpha/src/index.ts")
            ),
            m("m:packages/beta/", 1, json!("packages/beta/index.ts")),
            m("m:py/pkg/", 2, json!("py/pkg/__init__.py")),
            m("m:py/pkg/ns/", 1, Value::Null),
            m("m:rs/src/", 1, json!("rs/src/lib.rs")),
            m("m:rs/src/foo/", 1, json!("rs/src/foo.rs")),
            m("m:rs/src/foo/bar/", 1, json!("rs/src/foo/bar.rs")),
            m("m:web/", 1, Value::Null),
            m("m:web/components/", 2, json!("web/components/index.ts")),
        ],
        "modules with their source file counts and faces"
    );
    // Modules of only tests are in the tests lane, one node per folder.
    let mut lane: Vec<(String, Vec<String>)> = by_level(&modules, "tests")
        .into_iter()
        .map(|n| {
            let tests = n["tests"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["path"].as_str().unwrap().to_owned())
                .collect();
            (n["id"].as_str().unwrap().to_owned(), tests)
        })
        .collect();
    lane.sort();
    assert_eq!(
        lane,
        vec![
            ("t:go/".to_owned(), vec!["go/pkg/a_test.go".to_owned()]),
            (
                "t:packages/alpha/".to_owned(),
                vec!["packages/alpha/src/util.test.ts".to_owned()]
            ),
            ("t:py/".to_owned(), vec!["py/tests/test_core.py".to_owned()]),
            (
                "t:tests/".to_owned(),
                vec!["tests/e2e/flow.test.ts".to_owned()]
            ),
        ]
    );
    assert!(by_level(&modules, "tests").iter().all(|n| {
        n["tests"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["result"] == "not-run")
    }));
    // Workspace package import across packages.
    assert!(edges(&modules).contains(&(
        "m:packages/beta/".to_owned(),
        "m:packages/alpha/src/".to_owned(),
        vec!["import".to_owned()]
    )));

    // The computed require is counted on its file and its module; the literal import is an edge.
    assert_eq!(node(&modules, "m:packages/alpha/src/")["unresolved"], 1);
    let files = rig.call("flow.graph", json!({"level": "file"}), T0);
    assert_eq!(
        node(&files, "f:packages/alpha/src/util.ts")["unresolved"],
        1
    );
    assert_eq!(
        node(&files, "f:packages/alpha/src/lazy.ts")["unresolved"],
        0
    );
    assert!(edges(&files).contains(&(
        "f:packages/alpha/src/util.ts".to_owned(),
        "f:packages/alpha/src/lazy.ts".to_owned(),
        vec!["dynamic".to_owned()]
    )));
    // Python namespace folder: an edge to its file; Rust foo.rs with foo/: a module each.
    assert!(edges(&files).contains(&(
        "f:py/pkg/core.py".to_owned(),
        "f:py/pkg/ns/mod.py".to_owned(),
        vec!["import".to_owned()]
    )));
    assert!(edges(&files).contains(&(
        "f:rs/src/foo.rs".to_owned(),
        "f:rs/src/foo/bar.rs".to_owned(),
        vec!["mod".to_owned()]
    )));
    // Folders: package roots, top-level folders.
    let folders = rig.call("flow.graph", json!({"level": "folder"}), T0);
    let mut ids: Vec<String> = by_level(&folders, "folder")
        .into_iter()
        .map(|n| n["id"].as_str().unwrap().to_owned())
        .collect();
    ids.sort();
    assert_eq!(
        ids,
        [
            "d:go/",
            "d:packages/alpha/",
            "d:packages/beta/",
            "d:py/",
            "d:rs/",
            "d:web/"
        ]
    );
    assert_eq!(node(&folders, "d:packages/alpha/")["modules"], 1);
    assert_eq!(node(&folders, "d:packages/alpha/")["files"], 3);
}
