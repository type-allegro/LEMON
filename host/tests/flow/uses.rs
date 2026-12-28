//! Who uses which name of which file (docs/desktop.md section 12.3), and the names of a file the
//! finder gives (section 12.6).
use crate::support::*;
use serde_json::{Value, json};

/// `from > to symbol`, with `()` behind a function and `?` behind what the scan cannot tell.
fn said(rig: &Rig, paths: &[&str]) -> Vec<String> {
    rig.call("flow.uses", json!({ "paths": paths }), T0)["uses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| {
            let text = |key: &str| u[key].as_str().unwrap().to_owned();
            let mark = match &u["kind"] {
                Value::Null => "?".to_owned(),
                Value::String(kind) if kind == "function" => "()".to_owned(),
                other => format!(" {}", other.as_str().unwrap()),
            };
            format!("{} > {} {}{mark}", text("from"), text("to"), text("symbol"))
        })
        .collect()
}

#[test]
fn every_file_is_named_with_each_function_it_uses() {
    let rig = Rig::new(&[
        (
            "src/store.mjs",
            "export function readMonth(key) {\n  return key;\n}\n\nexport async function append(entry) {\n  return entry;\n}\n\nexport const LIMIT = 3;\n\nfunction own() {}\n",
        ),
        // Two names of one file, one of them inside of another definition only.
        (
            "src/budget.mjs",
            "import { readMonth, append, LIMIT } from \"./store.mjs\";\n\nexport async function budgetLeft(date) {\n  if (LIMIT > 2) return null;\n  await append(date);\n  return readMonth(date);\n}\n",
        ),
        (
            "src/add.mjs",
            "import { append as put } from \"./store.mjs\";\nimport { budgetLeft } from \"./budget.mjs\";\n\nexport async function add(entry) {\n  await put(entry);\n  return budgetLeft(entry.date);\n}\n",
        ),
        // Taken and never used, and a whole module of which one name is used.
        (
            "src/list.mjs",
            "import { append } from \"./store.mjs\";\nimport * as store from \"./store.mjs\";\n\nexport const list = () => store.readMonth(\"2026-12\");\n",
        ),
        (
            "src/store.test.mjs",
            "import { append } from \"./store.mjs\";\nimport test from \"node:test\";\n\ntest(\"append\", () => append({}));\n",
        ),
    ]);
    rig.refresh(T0);
    assert_eq!(
        said(&rig, &["src/store.mjs"]),
        [
            "src/add.mjs > src/store.mjs append()",
            "src/budget.mjs > src/store.mjs LIMIT value",
            "src/budget.mjs > src/store.mjs append()",
            "src/budget.mjs > src/store.mjs readMonth()",
            "src/list.mjs > src/store.mjs readMonth()",
        ]
    );
    // What a file takes from others, and who takes something of it.
    assert_eq!(
        said(&rig, &["src/budget.mjs"]),
        [
            "src/add.mjs > src/budget.mjs budgetLeft()",
            "src/budget.mjs > src/store.mjs LIMIT value",
            "src/budget.mjs > src/store.mjs append()",
            "src/budget.mjs > src/store.mjs readMonth()",
        ]
    );
    // Nobody uses it, or it is no source file.
    assert!(said(&rig, &["src/store.test.mjs"]).is_empty());
    assert!(said(&rig, &["README.md", "gone.mjs"]).is_empty());
}

#[test]
fn a_name_that_is_passed_on_counts_for_the_file_that_defines_it() {
    let rig = Rig::new(&[
        (
            "src/limits.ts",
            "export function check(n: number): boolean {\n  return n < 100;\n}\n\nexport interface Budget {\n  limit: number;\n}\n\nexport default class Limits {}\n\nfunction inner() {}\nexport { inner as shown };\n",
        ),
        (
            "src/index.ts",
            "export { check as checkLimit, default as Limits } from \"./limits\";\nexport * from \"./more\";\nexport * as parts from \"./more\";\n",
        ),
        (
            "src/more.ts",
            "import { shown } from \"./limits\";\nexport { shown };\nexport const more = () => 1;\nexport default () => 2;\n",
        ),
        (
            "src/uses.ts",
            "import { checkLimit, Limits, more, shown } from \"./index\";\nimport type { Budget } from \"./limits\";\nimport two from \"./more\";\n\nexport function use(budget: Budget) {\n  return [checkLimit(budget.limit), new Limits(), more(), shown(), two()];\n}\n",
        ),
    ]);
    rig.refresh(T0);
    let uses = said(&rig, &["src/limits.ts"]);
    assert_eq!(
        uses,
        [
            "src/uses.ts > src/limits.ts Budget interface",
            "src/uses.ts > src/limits.ts Limits class",
            "src/uses.ts > src/limits.ts check()",
            "src/uses.ts > src/limits.ts inner()",
        ]
    );
    // The default export without a name has the one it is given.
    assert_eq!(
        said(&rig, &["src/more.ts"]),
        [
            "src/uses.ts > src/more.ts more()",
            "src/uses.ts > src/more.ts two?",
        ]
    );
    // The file in between defines nothing.
    assert!(said(&rig, &["src/index.ts"]).is_empty());
}

#[test]
fn packages_and_modules_of_other_languages() {
    let rig = Rig::new(&[
        ("go.mod", "module example.com/lim\n\ngo 1.22\n"),
        ("lim/a.go", "package lim\n\nfunc Other() {}\n"),
        (
            "lim/b.go",
            "package lim\n\nfunc Check(n int) bool {\n\treturn n < 100\n}\n",
        ),
        (
            "svc/a.go",
            "package svc\n\nimport \"example.com/lim/lim\"\n\nfunc Over(n int) bool {\n\treturn !lim.Check(n)\n}\n",
        ),
        ("py/limits.py", "def check(n):\n    return n < 100\n"),
        (
            "py/uses.py",
            "import limits\nfrom limits import check\n\n\ndef add(n):\n    return check(n) or limits.check(n)\n",
        ),
        (
            "Cargo.toml",
            "[package]\nname = \"lim\"\nversion = \"0.1.0\"\nedition = \"2024\"\n",
        ),
        ("src/lib.rs", "pub mod limits;\npub mod uses;\n"),
        (
            "src/limits.rs",
            "pub fn check(n: u32) -> bool {\n    n < 100\n}\n",
        ),
        (
            "src/uses.rs",
            "use crate::limits::check;\n\npub fn add() -> bool {\n    check(2)\n}\n",
        ),
    ]);
    rig.refresh(T0);
    assert_eq!(said(&rig, &["lim/b.go"]), ["svc/a.go > lim/b.go Check()"]);
    assert!(said(&rig, &["lim/a.go"]).is_empty());
    assert_eq!(
        said(&rig, &["py/limits.py"]),
        ["py/uses.py > py/limits.py check()"]
    );
    assert_eq!(
        said(&rig, &["src/limits.rs"]),
        ["src/uses.rs > src/limits.rs check()"]
    );
}

#[test]
fn files_that_pass_each_other_s_names_on_do_not_run_in_circles() {
    let rig = Rig::new(&[
        (
            "src/a.ts",
            "export * from \"./b\";\nexport const one = 1;\n",
        ),
        (
            "src/b.ts",
            "export * from \"./a\";\nexport const two = 2;\n",
        ),
        (
            "src/c.ts",
            "import { one, two, gone } from \"./b\";\n\nexport const all = () => [one, two, gone];\n",
        ),
    ]);
    rig.refresh(T0);
    assert_eq!(
        said(&rig, &["src/a.ts", "src/b.ts"]),
        [
            "src/c.ts > src/a.ts one value",
            "src/c.ts > src/b.ts gone?",
            "src/c.ts > src/b.ts two value",
        ]
    );
}

/// The white lines of the map: of all a file uses, what the changes of a scope connect.
#[test]
fn with_a_scope_each_use_says_whether_it_is_one_between_changed_code() {
    const STORE: &str = "export function readMonth(key) {\n  return read(key);\n}\n\nexport function append(entry) {\n  return entry;\n}\n\nexport function readLimits() {\n  return {};\n}\n\nfunction read(key) {\n  return key;\n}\n";
    const ADD: &str = "import { append } from \"./store.mjs\";\n\nexport function add(entry) {\n  append(entry);\n  return true;\n}\n";
    let rig = Rig::new(&[("src/store.mjs", STORE), ("src/add.mjs", ADD)]);
    rig.commit("The shop");
    rig.refresh(T0);
    rig.start("s1", T0 + MIN);
    let turn = |at: i64, path: &str, after: &str| {
        rig.prompt("s1", T0 + at * MIN, &format!("Change number {at}"));
        rig.edit("s1", T0 + at * MIN + 1000, path, after);
    };
    // One turn changes two functions of the store, inside of one and below the head of the other.
    let store = STORE
        .replace("return read(key);", "return months.get(key);")
        .replace("  return entry;", "  months.clear();\n  return entry;");
    turn(10, "src/store.mjs", &store);
    // The next writes a new file, and the last a line that calls it into an old one.
    turn(
        20,
        "src/budget.mjs",
        "import { readLimits, readMonth } from \"./store.mjs\";\n\nexport function budgetLeft(key) {\n  return readLimits()[key] - readMonth(key);\n}\n",
    );
    let add = ADD
        .replace(
            "store.mjs\";\n",
            "store.mjs\";\nimport { budgetLeft } from \"./budget.mjs\";\n",
        )
        .replace("return true;", "return budgetLeft(entry.key) > 0;");
    turn(30, "src/add.mjs", &add);
    rig.refresh(T0 + 40 * MIN);

    let changed = |scope: Value| -> Vec<String> {
        let paths = ["src/add.mjs", "src/budget.mjs"];
        let asked = json!({ "paths": paths, "scope": scope });
        let answer = rig.call("flow.uses", asked, T0 + 40 * MIN);
        let uses = answer["uses"].as_array().unwrap().iter();
        uses.filter(|u| u["changed"].as_bool().expect("each says it"))
            .map(|u| {
                format!(
                    "{} > {} {}",
                    u["from"].as_str().unwrap(),
                    u["to"].as_str().unwrap(),
                    u["symbol"].as_str().unwrap()
                )
            })
            .collect()
    };
    // Not: the call of `append`, whose line is an old one, and `readLimits`, which is as it was.
    assert_eq!(
        changed(json!({ "since": T0 })),
        [
            "src/add.mjs > src/budget.mjs budgetLeft",
            "src/budget.mjs > src/store.mjs readMonth",
        ]
    );
    // From a later moment on, only what was written after it on both sides.
    assert_eq!(
        changed(json!({ "since": T0 + 15 * MIN })),
        ["src/add.mjs > src/budget.mjs budgetLeft"]
    );
    assert!(changed(json!({ "since": T0 + 35 * MIN })).is_empty());
    // Without a scope no use says anything about it.
    let plain = rig.call("flow.uses", json!({ "paths": ["src/add.mjs"] }), T0);
    let mut plain = plain["uses"].as_array().unwrap().iter();
    assert!(plain.all(|u| u.get("changed").is_none()));
    let wrong = json!({ "paths": ["src/add.mjs"], "scope": { "nothing": 1 } });
    assert!(rig.try_call("flow.uses", wrong, T0).is_err());
}

#[test]
fn the_paths_are_checked() {
    let rig = Rig::new(&[("src/a.ts", "export const one = 1;\n")]);
    rig.refresh(T0);
    for paths in [json!([]), json!(["../a.ts"]), json!(["/etc/passwd"])] {
        assert!(
            rig.try_call("flow.uses", json!({ "paths": paths }), T0)
                .is_err()
        );
    }
}

/// Section 12.6: the functions of a file come with it, after everything that has the word itself.
#[test]
fn the_finder_names_what_a_found_file_defines() {
    let rig = Rig::new(&[
        (
            "src/io/store.mjs",
            "export function readMonth(key) {\n  return key;\n}\n\nexport function append(entry) {\n  return entry;\n}\n",
        ),
        ("src/store/list.mjs", "export function list() {}\n"),
        ("src/shop.mjs", "export function restore() {}\n"),
    ]);
    rig.refresh(T0);
    let found = rig.call("flow.find", json!({ "query": "store" }), T0);
    let names: Vec<&str> = found["matches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["symbol"].as_str().or(m["path"].as_str()).unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "src/io/store.mjs",
            "src/store/list.mjs",
            "restore",
            "readMonth",
            "append"
        ]
    );
}
