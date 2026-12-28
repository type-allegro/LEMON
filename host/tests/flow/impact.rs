//! Impact (docs/extension.md section 12.9). F22: named imports, namespace imports and Go
//! selectors; only importers of the symbol, whole-module importers kept, tests and commands.
//! F23: the walk stops at the depth. F28: a chain across files with a re-export on the way.
use crate::support::*;
use serde_json::{Value, json};

/// `(path, distance)` of an impact's files.
fn files(impact: &Value) -> Vec<(String, u64)> {
    impact["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap().to_owned(),
                f["distance"].as_u64().unwrap(),
            )
        })
        .collect()
}

fn test_paths(impact: &Value) -> Vec<String> {
    impact["tests"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["path"].as_str().unwrap().to_owned())
        .collect()
}

fn f22_rig() -> Rig {
    Rig::new(&[
        (
            "package.json",
            r#"{"name": "lim", "bin": {"lim": "src/cli.ts"}, "scripts": {"test": "vitest run"}, "devDependencies": {"vitest": "1.0.0", "commander": "12.0.0"}}"#,
        ),
        (
            "src/limits.ts",
            "export function checkLimit(amount: number): boolean {\n  return amount < 100;\n}\n\nexport function other(): number {\n  return 1;\n}\n",
        ),
        (
            "src/named.ts",
            "import { checkLimit } from \"./limits\";\n\nexport function useNamed(n: number) {\n  return checkLimit(n);\n}\n",
        ),
        (
            "src/unrelated.ts",
            "import { other } from \"./limits\";\n\nexport function useOther() {\n  return other();\n}\n",
        ),
        (
            "src/spaced.ts",
            "import * as limits from \"./limits\";\n\nexport function useSpaced(n: number) {\n  return limits.checkLimit(n);\n}\n",
        ),
        (
            "src/whole.ts",
            "import * as limits from \"./limits\";\n\nexport const all = limits;\n",
        ),
        (
            "src/cli.ts",
            "import { Command } from \"commander\";\nimport { useNamed } from \"./named\";\nimport { useOther } from \"./unrelated\";\n\nconst program = new Command();\nprogram.name(\"lim\");\nprogram.command(\"check <amount>\").action((amount) => useNamed(Number(amount)));\nprogram.command(\"other\").action(() => useOther());\nprogram.parse();\n",
        ),
        (
            "test/limits.test.ts",
            "import { expect, test } from \"vitest\";\nimport { checkLimit } from \"../src/limits\";\n\ntest(\"limit\", () => {\n  expect(checkLimit(1)).toBe(true);\n});\n",
        ),
        (
            "test/other.test.ts",
            "import { test } from \"vitest\";\nimport { other } from \"../src/limits\";\n\ntest(\"other\", () => {\n  other();\n});\n",
        ),
        ("go.mod", "module example.com/lim\n\ngo 1.22\n"),
        (
            "golim/lim.go",
            "package golim\n\nfunc Check(n int) bool {\n\treturn n < 100\n}\n\nfunc Other() int {\n\treturn 1\n}\n",
        ),
        (
            "gosvc/a.go",
            "package gosvc\n\nimport \"example.com/lim/golim\"\n\nfunc A() bool {\n\treturn golim.Check(1)\n}\n",
        ),
        (
            "gosvc2/b.go",
            "package gosvc2\n\nimport \"example.com/lim/golim\"\n\nfunc B() int {\n\treturn golim.Other()\n}\n",
        ),
        (
            "golim/lim_ext_test.go",
            "package golim_test\n\nimport (\n\t\"testing\"\n\n\t\"example.com/lim/golim\"\n)\n\nfunc TestCheck(t *testing.T) {\n\tif !golim.Check(1) {\n\t\tt.Fatal(\"limit\")\n\t}\n}\n",
        ),
    ])
}

#[test]
fn f22_only_importers_of_the_symbol_whole_modules_kept_tests_and_commands() {
    let rig = f22_rig();
    rig.refresh(T0);

    // TypeScript: named and namespace importers that use checkLimit, the whole-module importer
    // kept, the importer of `other` left out.
    let ts = rig.impact(
        json!({"paths": ["src/limits.ts"], "symbols": ["checkLimit"]}),
        T0,
    );
    assert_eq!(ts["level"], "symbol");
    assert_eq!(
        ts["start"],
        json!({"path": "src/limits.ts", "symbol": "checkLimit", "kind": "function"})
    );
    let at_one: Vec<String> = files(&ts)
        .into_iter()
        .filter(|(_, d)| *d == 1)
        .map(|(p, _)| p)
        .collect();
    assert_eq!(at_one, ["src/named.ts", "src/spaced.ts", "src/whole.ts"]);
    assert_eq!(files(&ts).last().unwrap(), &("src/cli.ts".to_owned(), 2));
    assert!(files(&ts).iter().all(|(p, _)| p != "src/unrelated.ts"));
    let whole = ts["chain"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["path"] == "src/whole.ts")
        .unwrap();
    assert_eq!(whole["symbol"], Value::Null);
    assert_eq!(whole["how"]["code"], "flow.impact.how.imports");
    assert_eq!(test_paths(&ts), ["test/limits.test.ts"]);
    assert_eq!(ts["tests"][0]["covers"]["code"], "flow.impact.covers.calls");
    assert_eq!(ts["tests"][0]["covers"]["args"]["count"], 1);
    assert_eq!(
        ts["tests"][0]["result"]["code"],
        "flow.impact.result.notRun"
    );
    assert_eq!(
        ts["commands"],
        json!([{"name": "lim check", "entry": "src/cli.ts", "framework": "commander"}])
    );
    assert_eq!(ts["entries"], json!(["src/cli.ts"]));
    assert_eq!(ts["run"], json!(["npm test -- limits"]));
    assert_eq!(
        ts["inferences"][0]["code"],
        "flow.impact.inference.commandRuns"
    );

    // Go: the selector golim.Check, not golim.Other.
    let go = rig.impact(json!({"paths": ["golim/lim.go"], "symbols": ["Check"]}), T0);
    assert_eq!(files(&go), [("gosvc/a.go".to_owned(), 1)]);
    assert_eq!(test_paths(&go), ["golim/lim_ext_test.go"]);
    assert_eq!(go["tests"][0]["covers"]["code"], "flow.impact.covers.calls");
    assert_eq!(go["run"], json!(["go test ./golim"]));
    assert_eq!(go["commands"], json!([]));

    // The whole file reaches every importer.
    let file = rig.impact(json!({"paths": ["src/limits.ts"]}), T0);
    assert_eq!(file["level"], "file");
    let at_one: Vec<String> = files(&file)
        .into_iter()
        .filter(|(_, d)| *d == 1)
        .map(|(p, _)| p)
        .collect();
    assert_eq!(
        at_one,
        [
            "src/named.ts",
            "src/spaced.ts",
            "src/unrelated.ts",
            "src/whole.ts"
        ]
    );
    assert_eq!(
        test_paths(&file),
        ["test/limits.test.ts", "test/other.test.ts"]
    );
}

#[test]
fn f22_refusals() {
    let rig = f22_rig();
    for params in [
        json!({"paths": []}),
        json!({"paths": ["../outside.ts"]}),
        json!({"paths": ["/abs.ts"]}),
        json!({"paths": ["src/limits.ts"], "depth": 0}),
        json!({"paths": ["src/limits.ts"], "level": "galaxy"}),
        json!({"paths": ["src/limits.ts"], "unknown": 1}),
    ] {
        let err = rig.try_call("flow.impact", params.clone(), T0).unwrap_err();
        assert_eq!(err.kind, lemonade_host::api::ErrorKind::Invalid, "{params}");
    }
    let err = rig
        .try_call("flow.impact", json!({"paths": ["missing.ts"]}), T0)
        .unwrap_err();
    assert_eq!(err.kind, lemonade_host::api::ErrorKind::NotFound);
}

#[test]
fn f23_the_walk_stops_at_the_depth() {
    let mut files_list: Vec<(String, String)> = vec![(
        "c0.ts".to_owned(),
        "export function s0() {\n  return 0;\n}\n".to_owned(),
    )];
    for i in 1..=7 {
        files_list.push((
            format!("c{i}.ts"),
            format!(
                "import {{ s{p} }} from \"./c{p}\";\n\nexport function s{i}() {{\n  return s{p}() + 1;\n}}\n",
                p = i - 1
            ),
        ));
    }
    let refs: Vec<(&str, &str)> = files_list
        .iter()
        .map(|(p, t)| (p.as_str(), t.as_str()))
        .collect();
    let rig = Rig::new(&refs);
    rig.refresh(T0);
    for depth in [1u64, 3, 5] {
        for params in [
            json!({"paths": ["c0.ts"], "symbols": ["s0"], "depth": depth}),
            json!({"paths": ["c0.ts"], "depth": depth}),
        ] {
            let impact = rig.impact(params.clone(), T0);
            let want: Vec<(String, u64)> = (1..=depth).map(|d| (format!("c{d}.ts"), d)).collect();
            assert_eq!(files(&impact), want, "{params}");
            assert_eq!(impact["depth"], depth);
            let deepest = impact["chain"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c["path"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>();
            assert!(!deepest.contains(&format!("c{}.ts", depth + 1)), "{params}");
        }
    }
    // Without a depth the walk goes 5 steps.
    let default = rig.impact(json!({"paths": ["c0.ts"], "symbols": ["s0"]}), T0);
    assert_eq!(default["depth"], 5);
    assert_eq!(files(&default).len(), 5);
}

#[test]
fn f28_chain_with_calling_definitions_tests_and_files_not_reached() {
    let rig = Rig::new(&[
        (
            "package.json",
            r#"{"name": "budget", "bin": {"budget": "src/cli.ts"}, "scripts": {"test": "node --test"}}"#,
        ),
        (
            "src/budget/limits.ts",
            "export function checkLimit(amount: number): boolean {\n  return amount <= 500;\n}\n",
        ),
        (
            "src/budget/format.ts",
            "export function money(cents: number): string {\n  return String(cents);\n}\n",
        ),
        (
            "src/budget/index.ts",
            "export { checkLimit } from \"./limits\";\nexport { money } from \"./format\";\n",
        ),
        (
            "src/expense.ts",
            "import { checkLimit } from \"./budget\";\n\nexport function addExpense(amount: number) {\n  if (!checkLimit(amount)) {\n    throw new Error(\"over the limit\");\n  }\n  return amount;\n}\n\nexport function listExpenses(): number[] {\n  return [];\n}\n",
        ),
        (
            "src/router.ts",
            "import { addExpense } from \"./expense\";\n\nexport function route(command: string) {\n  if (command === \"add\") {\n    return addExpense(1);\n  }\n  return 0;\n}\n",
        ),
        (
            "src/report.ts",
            "import { listExpenses } from \"./expense\";\nimport { money } from \"./budget\";\n\nexport function report() {\n  return listExpenses().map(money);\n}\n",
        ),
        (
            "src/cli.ts",
            "import { route } from \"./router\";\n\nroute(process.argv[2]);\n",
        ),
        (
            "test/limits.test.ts",
            "import { test } from \"node:test\";\nimport { checkLimit } from \"../src/budget\";\n\ntest(\"limit\", () => {\n  checkLimit(1);\n  checkLimit(900);\n});\n",
        ),
        (
            "test/report.test.ts",
            "import { test } from \"node:test\";\nimport { report } from \"../src/report\";\n\ntest(\"report\", () => {\n  report();\n});\n",
        ),
    ]);
    rig.refresh(T0);
    let impact = rig.impact(
        json!({"paths": ["src/budget/limits.ts"], "symbols": ["checkLimit"]}),
        T0,
    );
    let chain: Vec<(String, Value, String, bool)> = impact["chain"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| !c["path"].as_str().unwrap().starts_with("test/"))
        .map(|c| {
            (
                c["path"].as_str().unwrap().to_owned(),
                c["symbol"].clone(),
                c["how"]["code"].as_str().unwrap().to_owned(),
                c["entry"].as_bool().unwrap(),
            )
        })
        .collect();
    let step =
        |p: &str, s: Value, code: &str, entry: bool| (p.to_owned(), s, code.to_owned(), entry);
    assert_eq!(
        chain,
        vec![
            step(
                "src/budget/limits.ts",
                json!("checkLimit"),
                "flow.impact.how.change",
                false
            ),
            step(
                "src/budget/index.ts",
                json!("checkLimit"),
                "flow.impact.how.reexports",
                false
            ),
            step(
                "src/expense.ts",
                json!("addExpense"),
                "flow.impact.how.calls",
                false
            ),
            step(
                "src/router.ts",
                json!("route"),
                "flow.impact.how.calls",
                false
            ),
            step("src/cli.ts", Value::Null, "flow.impact.how.uses", true),
        ]
    );
    let calls = impact["chain"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["path"] == "src/expense.ts")
        .unwrap();
    assert_eq!(calls["how"]["args"]["caller"], "addExpense");
    assert_eq!(calls["how"]["text"], "addExpense() calls checkLimit");
    assert_eq!(test_paths(&impact), ["test/limits.test.ts"]);
    assert_eq!(impact["tests"][0]["covers"]["args"]["count"], 2);
    assert_eq!(
        impact["tests"][0]["covers"]["text"],
        "calls checkLimit in 2 places"
    );
    assert_eq!(
        impact["notReached"],
        json!(["src/budget/format.ts", "src/report.ts"])
    );
    assert_eq!(impact["entries"], json!(["src/cli.ts"]));
    assert_eq!(impact["run"], json!(["npm test -- test/limits.test.ts"]));
}

/// Section 12.9, WHAT CHANGED IT: each episode that changed the start says which agent made it,
/// its number, and the step its newest edit of the start belongs to (null when it has none).
#[test]
fn the_episodes_that_changed_the_start_name_their_agent_number_and_step() {
    let rig = Rig::new(&[
        (
            "package.json",
            r#"{"name": "lim", "bin": {"lim": "src/cli.ts"}}"#,
        ),
        (
            "src/limits.ts",
            "export function checkLimit(n: number) {\n  return n < 100;\n}\n",
        ),
        (
            "src/cli.ts",
            "import { checkLimit } from \"./limits\";\n\ncheckLimit(1);\n",
        ),
    ]);
    rig.refresh(T0);
    rig.start("s1", T0 + MIN);
    rig.prompt("s1", T0 + 2 * MIN, "Add monthly budget limits");
    rig.edit(
        "s1",
        T0 + 3 * MIN,
        "src/limits.ts",
        "export function checkLimit(n: number) {\n  return n < 500;\n}\n",
    );
    rig.prompt("s1", T0 + 5 * MIN, "Sort by total");
    rig.edit(
        "s1",
        T0 + 6 * MIN,
        "src/limits.ts",
        "export function checkLimit(n: number) {\n  return n <= 500;\n}\n",
    );
    // The second episode's edit belongs to a step the agent reported.
    rig.sql(
        "INSERT INTO steps(workspace, session, episode, at, kind, text, provenance, source, kind_by, seq)
         SELECT workspace, session, episode, at, 'plan', 'Step 2: add a limits module', 'claim',
                'report_step', 'agent', 9999
         FROM events WHERE kind='edit' ORDER BY seq DESC LIMIT 1",
        [],
    );
    rig.sql(
        "UPDATE events SET step=(SELECT max(id) FROM steps)
         WHERE id=(SELECT max(id) FROM events WHERE kind='edit')",
        [],
    );
    let impact = rig.impact(
        json!({"paths": ["src/limits.ts"], "symbols": ["checkLimit"]}),
        T0 + 10 * MIN,
    );
    let episodes = impact["episodes"].as_array().unwrap();
    let by = impact["changedBy"].as_array().unwrap();
    assert_eq!(episodes.len(), 2, "{impact}");
    assert_eq!(by.len(), 2, "{impact}");
    // Newest first, in the order of `episodes`.
    assert_eq!(by[0]["episode"], episodes[0]);
    assert_eq!(by[1]["episode"], episodes[1]);
    assert_eq!(by[0]["number"], 2);
    assert_eq!(by[1]["number"], 1);
    assert_eq!(by[0]["actor"], "claude-code");
    assert_eq!(by[0]["tool"], "claude-code");
    assert_eq!(by[0]["step"]["kind"], "plan");
    assert_eq!(by[0]["step"]["text"], "Step 2: add a limits module");
    assert_eq!(by[0]["step"]["provenance"], "claim");
    assert_eq!(by[1]["step"], Value::Null);
    assert!(by[0]["at"].as_i64().unwrap() > by[1]["at"].as_i64().unwrap());

    // A file nobody changed has no episode and no `changedBy`.
    let quiet = rig.impact(json!({"paths": ["src/cli.ts"]}), T0 + 10 * MIN);
    assert_eq!(quiet["changedBy"], json!([]));

    // An edit that changes late, as when its lines are counted, is as old as before.
    let late = |before: i64| {
        rig.sql(
            "UPDATE events SET seq=(SELECT max(seq) + 1 FROM events)
             WHERE id=(SELECT max(id) FROM events WHERE kind='edit' AND at<?1)",
            [before],
        );
        rig.impact(
            json!({"paths": ["src/limits.ts"], "symbols": ["checkLimit"]}),
            T0 + 10 * MIN,
        )
    };
    let first = late(T0 + 4 * MIN);
    assert_eq!(first["episodes"], impact["episodes"]);
    assert_eq!(first["changedBy"], impact["changedBy"]);
    rig.edit(
        "s1",
        T0 + 7 * MIN,
        "src/limits.ts",
        "export function checkLimit(n: number) {\n  return n <= 900;\n}\n",
    );
    let at = &late(T0 + 7 * MIN)["changedBy"][0]["at"];
    assert!(at.as_i64().unwrap() >= T0 + 7 * MIN, "{at}");
}

/// Section 9.1: what became of a request, a check and the end of the work stand before an edit in
/// the timeline, and are neither what changed the start nor why a node is the way it is.
#[test]
fn only_a_step_of_work_is_the_one_that_changed_the_start() {
    let declined = r#"{"code":"steps.fact.declined","args":{},"text":"You declined Run curl"}"#;
    for before in [
        ("blocked", "You declined Run curl", Some(declined), "fact"),
        ("done", "All done", None, "claim"),
        ("verify", "The tests pass", None, "claim"),
    ] {
        the_limit_is_raised_after(before);
    }
}

fn the_limit_is_raised_after(before: (&str, &str, Option<&str>, &str)) {
    let rig = Rig::new(&[("src/limits.ts", "export const limit = 100;\n")]);
    rig.refresh(T0);
    rig.start("s1", T0 + MIN);
    rig.prompt("s1", T0 + 2 * MIN, "Raise the limit");
    let text = "export const limit = 500;\n";
    rig.edit("s1", T0 + 3 * MIN, "src/limits.ts", text);
    let said = ("progress", "Raise the limit to 500", None, "claim");
    for (kind, text, code, provenance) in [said, before] {
        rig.sql(
            "INSERT INTO steps(workspace, session, episode, at, kind, text, text_code, provenance,
               source, kind_by, seq)
             SELECT workspace, session, episode, at, ?1, ?2, ?3, json_quote(?4), 'event', 'lemon',
               id - 1 FROM events WHERE kind='edit'",
            rusqlite::params![kind, text, code, provenance],
        );
    }
    rig.sql(
        "UPDATE events SET step=(SELECT max(id) FROM steps) WHERE kind='edit'",
        [],
    );
    let now = T0 + 10 * MIN;
    let impact = rig.impact(json!({"paths": ["src/limits.ts"]}), now);
    let step = &impact["changedBy"][0]["step"];
    assert_eq!(step["text"], "Raise the limit to 500", "{impact}");
    rig.refresh(now);
    let node = rig.call("flow.node", json!({"node": "f:src/limits.ts"}), now);
    let steps = node["why"]["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 1, "{node}");
    assert_eq!(steps[0]["text"], "Raise the limit to 500");
}

/// F32: an import LEMON could not place, or whose target is computed when the code runs, draws no
/// arrow. Nothing LEMON answers says then that a file such an import could name is not used.
#[test]
fn f32_an_import_that_is_not_drawn_denies_no_use() {
    let tree = [
        (
            "package.json",
            r#"{"name": "shop", "type": "module", "bin": {"shop": "src/main.js"}}"#,
        ),
        // Only the bundler's configuration, which is code, says what "@" is.
        ("src/main.js", "import { run } from \"./run.js\";\nrun();\n"),
        (
            "src/run.js",
            "import { load } from \"@/api/client\";\nexport function run() {\n  return load();\n}\n",
        ),
        (
            "src/api/client.js",
            "import { base } from \"./base.js\";\nexport function load() {\n  return base;\n}\n",
        ),
        ("src/api/base.js", "export const base = 1;\n"),
        ("src/api/old.js", "export const old = 1;\n"),
        (
            "test/client.test.js",
            "import(`../src/api/${process.env.NAME}.js`);\n",
        ),
    ];
    let rig = Rig::new(&tree);
    rig.refresh(T0);
    let node = |graph: &Value, id: &str| -> Value {
        let nodes = graph["nodes"].as_array().unwrap();
        nodes.iter().find(|n| n["id"] == id).unwrap().clone()
    };
    let g = rig.graph(json!({"level": "file"}), T0);
    assert_eq!(node(&g, "f:src/run.js")["unresolved"], 1);
    for (id, maybe) in [
        ("f:src/main.js", Value::Null),
        ("f:src/run.js", Value::Null),
        ("f:src/api/client.js", json!(true)),
        ("f:src/api/base.js", json!(true)),
        // The test's import could name it, but no entry point leads to a test.
        ("f:src/api/old.js", Value::Null),
    ] {
        assert_eq!(node(&g, id)["maybeReached"], maybe, "{id}");
    }
    let g = rig.graph(json!({"level": "module"}), T0);
    assert_eq!(node(&g, "m:src/api/")["maybeReached"], json!(true));
    assert_eq!(node(&g, "m:src/")["maybeReached"], Value::Null);

    // Impact names the files that may use the change, the holders of such an import first.
    for (start, level) in [
        (json!({"paths": ["src/api/client.js"]}), "file"),
        (
            json!({"paths": ["src/api/client.js"], "symbols": ["load"]}),
            "symbol",
        ),
        (
            json!({"paths": ["src/api/client.js"], "level": "module"}),
            "module",
        ),
    ] {
        let impact = rig.impact(start, T0);
        assert_eq!(impact["level"], level);
        // At module level the files of the changed module itself, which nothing drawn leads on from.
        assert!(files(&impact).iter().all(|(_, d)| *d == 0), "{level}");
        assert_eq!(
            impact["maybe"],
            json!(["src/run.js", "test/client.test.js", "src/main.js"]),
            "{level}"
        );
    }
    let base = rig.impact(json!({"paths": ["src/api/base.js"]}), T0);
    assert_eq!(
        files(&base).into_iter().map(|(p, _)| p).collect::<Vec<_>>(),
        ["src/api/client.js"]
    );
    assert_eq!(
        base["maybe"],
        json!(["test/client.test.js", "src/run.js", "src/main.js"])
    );
    assert_eq!(base["notReached"], json!(["src/api/old.js"]));
    // Up to the depth, as the walk itself.
    let near = rig.impact(json!({"paths": ["src/api/base.js"], "depth": 1}), T0);
    assert_eq!(near["maybe"], json!(["test/client.test.js"]));
    // The side panel of the file: no importer is drawn, and its impact says who may be one.
    let panel = rig.call("flow.node", json!({"node": "f:src/api/client.js"}), T0);
    assert_eq!(panel["importers"], json!([]));
    assert_eq!(panel["node"]["maybeReached"], json!(true));
    assert_eq!(panel["impact"]["maybe"][0], "src/run.js");

    // With every import drawn, neither field is there.
    let mut drawn = tree;
    drawn[2].1 =
        "import { load } from \"./api/client.js\";\nexport function run() {\n  return load();\n}\n";
    drawn[6].1 = "import \"../src/api/client.js\";\n";
    let rig = Rig::new(&drawn);
    rig.refresh(T0);
    let g = rig.graph(json!({"level": "file"}), T0);
    let impact = rig.impact(json!({"paths": ["src/api/client.js"]}), T0);
    for text in [g.to_string(), impact.to_string()] {
        assert!(!text.contains("maybe"), "{text}");
    }
    assert_eq!(node(&g, "f:src/api/old.js")["maybeReached"], Value::Null);
}

/// F45: a module that holds an entry point uses another module in one of its files. What the change
/// reaches there is found file by file, and the side panel of the map says the same.
#[test]
fn f45_a_module_is_reached_in_the_files_that_use_the_change() {
    let mut tree = [
        (
            "package.json",
            r#"{"name": "exp", "type": "module", "bin": {"exp": "src/index.js"}}"#,
        ),
        (
            "src/index.js",
            "import { program } from \"commander\";\nimport { list } from \"./list.js\";\nprogram.command(\"list\").action(() => list());\n",
        ),
        (
            "src/list.js",
            "import { words } from \"./budget/words.js\";\nexport const list = () => words;\n",
        ),
        // Of the module of the entry point, but the entry point does not use it.
        (
            "src/monthly.js",
            "import { limit } from \"./budget/limit.js\";\nexport const monthly = () => limit;\n",
        ),
        ("src/budget/limit.js", "export const limit = 100;\n"),
        ("src/budget/words.js", "export const words = [];\n"),
        // Uses a file of a reached module that does not use the change.
        (
            "tools/print.js",
            "import { list } from \"../src/list.js\";\nlist();\n",
        ),
        // The test beside the code, one that goes over a helper, and one of the other file.
        (
            "src/budget/limit.test.js",
            "import { limit } from \"./limit.js\";\n",
        ),
        (
            "test/helper.js",
            "export { monthly } from \"../src/monthly.js\";\n",
        ),
        (
            "test/monthly.test.js",
            "import { monthly } from \"./helper.js\";\n",
        ),
        (
            "test/list.test.js",
            "import { list } from \"../src/list.js\";\n",
        ),
    ];
    // The other file of the changed module is nobody's yet.
    tree[2].1 = "export const list = () => [];\n";
    let said = |impact: &Value| -> Value {
        let paths = |list: &str, key: &str| -> Vec<String> {
            let list = impact[list].as_array().unwrap();
            let text = |v: &Value| v[key].as_str().unwrap().to_owned();
            list.iter().map(text).collect()
        };
        let chain = impact["chain"].as_array().unwrap();
        let entry = |c: &&Value| c["entry"] == true;
        let named: Vec<&Value> = chain.iter().filter(entry).map(|c| &c["path"]).collect();
        json!({
            "files": paths("files", "path"),
            "modules": paths("modules", "node"),
            "tests": paths("tests", "path"),
            "entries": impact["entries"],
            "commands": impact["commands"].as_array().unwrap().len(),
            "marked": named,
        })
    };
    let answers = |tree: &[(&str, &str)]| -> (Value, Value) {
        let rig = Rig::new(tree);
        rig.refresh(T0);
        let asked = json!({"paths": ["src/budget/limit.js"], "level": "module"});
        let impact = rig.impact(asked, T0);
        assert_eq!(impact["level"], "module");
        let panel = rig.call("flow.node", json!({"node": "m:src/budget/"}), T0);
        (said(&impact), said(&panel["impact"]))
    };
    let mut want = json!({
        "files": ["src/monthly.js"],
        "modules": ["m:src/budget/", "m:src/"],
        "tests": ["src/budget/limit.test.js", "test/helper.js", "test/monthly.test.js"],
        "entries": [],
        "commands": 0,
        "marked": [],
    });
    let (impact, panel) = answers(&tree);
    assert_eq!(panel, want);
    // The page was asked about one file: the rest of its module is a part of the change there.
    want["files"] = json!(["src/budget/words.js", "src/monthly.js"]);
    assert_eq!(impact, want);

    // The entry point uses the other file of the changed module, over one of its own.
    tree[2].1 = "import { words } from \"./budget/words.js\";\nexport const list = () => words;\n";
    let mut want = json!({
        "files": ["src/index.js", "src/list.js", "src/monthly.js", "tools/print.js"],
        "modules": ["m:src/budget/", "m:src/", "m:tools/"],
        "tests": [
            "src/budget/limit.test.js",
            "test/helper.js",
            "test/list.test.js",
            "test/monthly.test.js",
        ],
        "entries": ["src/index.js"],
        "commands": 1,
        "marked": ["src"],
    });
    let (impact, panel) = answers(&tree);
    assert_eq!(panel, want);
    want["files"]
        .as_array_mut()
        .unwrap()
        .insert(0, json!("src/budget/words.js"));
    assert_eq!(impact, want);
}

/// F45: the side panel says what a change reaches without a depth, so it follows the imports to
/// their end.
#[test]
fn f45_the_side_panel_follows_the_imports_to_their_end() {
    let mut tree = vec![(
        "package.json".to_owned(),
        r#"{"name": "far", "type": "module", "main": "s7/a.js"}"#.to_owned(),
    )];
    tree.push(("s0/a.js".to_owned(), "export const a = 1;\n".to_owned()));
    for i in 1..8 {
        let text = format!("export {{ a }} from \"../s{}/a.js\";\n", i - 1);
        tree.push((format!("s{i}/a.js"), text));
    }
    let tree: Vec<(&str, &str)> = tree.iter().map(|(p, t)| (&p[..], &t[..])).collect();
    let rig = Rig::new(&tree);
    rig.refresh(T0);
    for node in ["f:s0/a.js", "m:s0/"] {
        let panel = rig.call("flow.node", json!({"node": node}), T0);
        assert_eq!(files(&panel["impact"]).len(), 7, "{node}");
        assert_eq!(panel["impact"]["entries"], json!(["s7/a.js"]), "{node}");
    }
    // The page has a depth, and says it.
    let page = rig.impact(json!({"paths": ["s0/a.js"]}), T0);
    assert_eq!((files(&page).len(), &page["depth"]), (5, &json!(5)));
    assert_eq!(page["entries"], json!([]));
}

/// F35: the start and every node of the chain say what their symbol is, so that only what a person
/// calls is written with `()`; a file, and a symbol LEMON cannot tell, has no `kind`.
#[test]
fn f35_a_symbol_says_what_it_is() {
    let rig = Rig::new(&[
        (
            "src/limits.ts",
            "export function checkLimit(amount: number, limit: number): number {\n  return Math.min(amount, limit);\n}\n\nexport interface Budget {\n  limit: number;\n}\n",
        ),
        (
            "src/index.ts",
            "export { checkLimit } from \"./limits\";\nexport * as limits from \"./limits\";\n",
        ),
        (
            "src/uses.ts",
            "import { checkLimit } from \"./index\";\n\nexport const ok = checkLimit(200, 100) === 100;\n\nexport const over = (amount: number): boolean => checkLimit(amount, 1) > 1;\n\nexport class Store {\n  add(amount: number) {\n    return checkLimit(amount, 2);\n  }\n}\n\nfunction spend() {\n  return checkLimit(3, 3);\n}\nexport { spend as pay };\n",
        ),
        (
            "src/first.ts",
            "import { checkLimit } from \"./limits\";\n\nexport default function first() {\n  return checkLimit(1, 1);\n}\n",
        ),
        (
            "src/shape.ts",
            "import type { Budget } from \"./limits\";\n\nexport interface Plan {\n  budget: Budget;\n}\n\nexport type Plans = Budget[];\n",
        ),
        (
            "src/run.ts",
            "import { ok } from \"./uses\";\n\nconsole.log(ok);\n",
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
            "use crate::limits::check;\n\npub struct Store;\n\nimpl Store {\n    pub fn add(&self) -> bool {\n        check(2)\n    }\n}\n\npub static FIRST: fn(u32) -> bool = check;\n",
        ),
        ("go.mod", "module example.com/lim\n\ngo 1.22\n"),
        (
            "golim/lim.go",
            "package golim\n\nfunc Check(n int) bool {\n\treturn n < 100\n}\n",
        ),
        (
            "gosvc/a.go",
            "package gosvc\n\nimport \"example.com/lim/golim\"\n\nvar Ok = golim.Check(1)\n\nvar Over = func(n int) bool {\n\treturn !golim.Check(n)\n}\n",
        ),
        ("py/limits.py", "def check(n):\n    return n < 100\n"),
        (
            "py/uses.py",
            "from limits import check\n\nOK = check(1)\n\n\nclass Store:\n    ok = check(2)\n\n\ndef add(n):\n    return check(n)\n",
        ),
    ]);
    rig.refresh(T0);
    let kinds = |impact: &Value| -> Vec<(String, String, Value)> {
        impact["chain"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| {
                (
                    c["path"].as_str().unwrap().to_owned(),
                    c["symbol"].as_str().unwrap_or("").to_owned(),
                    c.get("kind").cloned().unwrap_or(Value::Null),
                )
            })
            .collect()
    };
    let has = |list: &[(String, String, Value)], path: &str, symbol: &str, kind: Value| {
        assert!(
            list.contains(&(path.to_owned(), symbol.to_owned(), kind.clone())),
            "{path} {symbol} {kind}: {list:?}"
        );
    };

    let ts = rig.impact(
        json!({"paths": ["src/limits.ts"], "symbols": ["checkLimit"]}),
        T0,
    );
    assert_eq!(ts["start"]["kind"], "function");
    let list = kinds(&ts);
    has(&list, "src/limits.ts", "checkLimit", json!("function"));
    // A re-export is what it passes on; a namespace is neither.
    has(&list, "src/index.ts", "checkLimit", json!("function"));
    has(&list, "src/index.ts", "limits", Value::Null);
    has(&list, "src/uses.ts", "ok", json!("value"));
    has(&list, "src/uses.ts", "over", json!("function"));
    has(&list, "src/uses.ts", "Store", json!("class"));
    has(&list, "src/uses.ts", "pay", json!("function"));
    has(&list, "src/first.ts", "default", json!("function"));
    // The line that uses the constant has no symbol of its own, and no kind.
    has(&list, "src/run.ts", "", Value::Null);
    let text = |symbol: &str| {
        ts["chain"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["path"] == "src/uses.ts" && c["symbol"] == symbol)
            .unwrap()["how"]["text"]
            .clone()
    };
    assert_eq!(text("ok"), "ok calls checkLimit");
    assert_eq!(text("Store"), "Store calls checkLimit");
    assert_eq!(text("over"), "over() calls checkLimit");
    assert_eq!(text("pay"), "spend() calls checkLimit");

    let budget = rig.impact(
        json!({"paths": ["src/limits.ts"], "symbols": ["Budget"]}),
        T0,
    );
    assert_eq!(budget["start"]["kind"], "interface");
    let list = kinds(&budget);
    has(&list, "src/shape.ts", "Plan", json!("interface"));
    has(&list, "src/shape.ts", "Plans", json!("type"));

    let py = rig.impact(json!({"paths": ["py/limits.py"], "symbols": ["check"]}), T0);
    assert_eq!(py["start"]["kind"], "function");
    let list = kinds(&py);
    has(&list, "py/uses.py", "OK", json!("value"));
    has(&list, "py/uses.py", "Store", json!("class"));
    has(&list, "py/uses.py", "add", json!("function"));

    let rust = rig.impact(
        json!({"paths": ["src/limits.rs"], "symbols": ["check"]}),
        T0,
    );
    assert_eq!(rust["start"]["kind"], "function");
    let list = kinds(&rust);
    has(&list, "src/uses.rs", "add", json!("function"));
    has(&list, "src/uses.rs", "FIRST", json!("value"));

    let go = rig.impact(json!({"paths": ["golim/lim.go"], "symbols": ["Check"]}), T0);
    assert_eq!(go["start"]["kind"], "function");
    let list = kinds(&go);
    has(&list, "gosvc/a.go", "Ok", json!("value"));
    has(&list, "gosvc/a.go", "Over", json!("function"));

    // A name the file does not define, and a file, say nothing.
    let none = rig.impact(json!({"paths": ["src/limits.ts"], "symbols": ["gone"]}), T0);
    assert_eq!(
        none["start"],
        json!({"path": "src/limits.ts", "symbol": "gone"})
    );
    let whole = rig.impact(json!({"paths": ["src/limits.ts"]}), T0);
    assert_eq!(
        whole["start"],
        json!({"path": "src/limits.ts", "symbol": null})
    );
    assert!(
        kinds(&whole).iter().all(|(_, _, kind)| kind.is_null()),
        "{whole}"
    );
}

/// F37: only a function is called. A type, a constant, a class, and a symbol the scan cannot tell
/// are used, in the chain, in what a test covers and in what a command does.
#[test]
fn f37_only_a_function_is_called() {
    let rig = Rig::new(&[
        ("package.json", r#"{"name":"lim","type":"module"}"#),
        (
            "src/limits.ts",
            "export type Limit = number;\n\nexport const MAX: Limit = 100;\n\nexport class Store {}\n\nexport function checkLimit(amount: number): boolean {\n  return amount < MAX;\n}\n",
        ),
        (
            "src/add.ts",
            "import { type Limit, MAX, Store, checkLimit } from \"./limits\";\n\nexport const top: Limit = 1;\n\nexport function add(amount: Limit) {\n  const store = new Store();\n  return checkLimit(amount) && amount < MAX && store;\n}\n",
        ),
        (
            "src/cli.ts",
            "import { Command } from \"commander\";\nimport { add } from \"./add\";\n\nconst program = new Command();\nprogram.name(\"lim\");\nprogram.command(\"add <amount>\").action((amount) => add(Number(amount)));\nprogram.parse();\n",
        ),
        (
            "test/limits.test.ts",
            "import { MAX, type Limit, checkLimit } from \"../src/limits\";\n\ntest(\"limit\", () => {\n  const one: Limit = 1;\n  checkLimit(one);\n  checkLimit(MAX);\n});\n",
        ),
    ]);
    rig.refresh(T0);
    let said = |symbol: &str| {
        let impact = rig.impact(json!({"paths": ["src/limits.ts"], "symbols": [symbol]}), T0);
        let how = |path: &str, symbol: &str| {
            impact["chain"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["path"] == path && c["symbol"] == symbol)
                .unwrap_or_else(|| panic!("{path} {symbol}: {impact}"))["how"]
                .clone()
        };
        let add = how("src/add.ts", "add");
        // The next step is one of `add`, a function, whatever the change is.
        assert_eq!(how_of(&impact, "src/cli.ts"), "uses add");
        (
            add["code"].as_str().unwrap().to_owned(),
            add["text"].as_str().unwrap().to_owned(),
            impact["tests"][0]["covers"]["text"]
                .as_str()
                .unwrap()
                .to_owned(),
            impact["inferences"][0]["text"].as_str().unwrap().to_owned(),
        )
    };
    let row = |code: &str, how: &str, covers: &str, inference: &str| {
        (
            code.to_owned(),
            how.to_owned(),
            covers.to_owned(),
            inference.to_owned(),
        )
    };
    assert_eq!(
        said("checkLimit"),
        row(
            "flow.impact.how.calls",
            "add() calls checkLimit",
            "calls checkLimit in 2 places",
            "Typing lim add runs checkLimit."
        )
    );
    assert_eq!(
        said("Limit"),
        row(
            "flow.impact.how.usedIn",
            "add() uses Limit",
            "uses Limit in 1 place",
            "Typing lim add uses Limit."
        )
    );
    assert_eq!(
        said("MAX"),
        row(
            "flow.impact.how.usedIn",
            "add() uses MAX",
            "uses MAX in 1 place",
            "Typing lim add uses MAX."
        )
    );
    // Inside its own file too: `checkLimit` reads the constant.
    let max = rig.impact(json!({"paths": ["src/limits.ts"], "symbols": ["MAX"]}), T0);
    let own = max["chain"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["path"] == "src/limits.ts" && c["symbol"] == "checkLimit")
        .unwrap();
    assert_eq!(own["how"]["text"], "checkLimit() uses MAX");
}

/// The text of the first node of a file.
fn how_of(impact: &Value, path: &str) -> String {
    impact["chain"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["path"] == path)
        .unwrap()["how"]["text"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn the_decisions_on_the_way_come_with_what_they_say_and_who_made_them() {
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
        ("src/alone.js", "export function alone() {}\n"),
    ]);
    rig.commit("base");
    rig.start("s1", T0);
    rig.prompt("s1", T0 + 500, "Look at util");
    rig.prompt("s1", T0 + 800, "Make util return 1");
    rig.edit(
        "s1",
        T0 + 1_000,
        "src/util.js",
        "export function util() { return 1; }\n",
    );
    let session = rig.number("SELECT id FROM sessions WHERE agent_session='s1'", []);
    let event = rig.number(
        "SELECT id FROM events WHERE session=?1 AND kind='edit'",
        [session],
    );
    for (number, key, value, status, actor, by, path) in [
        (
            4,
            "budget",
            "Limits reset on the 1st of each month, local time.",
            "assumption",
            "claude-code",
            Some((event, session)),
            "src/util.js",
        ),
        (
            7,
            "import",
            "Import skips rows it cannot read.",
            "decided",
            "person",
            None,
            "src/main.js",
        ),
        (
            8,
            "util",
            "util returns 1",
            "confirmed",
            "claude-code",
            Some((event, session)),
            "src/util.js",
        ),
        (
            9,
            "alone",
            "Nothing calls it",
            "assumption",
            "claude-code",
            None,
            "src/alone.js",
        ),
    ] {
        rig.sql(
            "INSERT INTO decisions(number, workspace, key, value, status, actor, episode, event,
               rationale, paths, supersedes, replaced_by, created, confirmed, seq, session)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, NULL, ?8, NULL, NULL, ?9, NULL, ?10, ?11)",
            rusqlite::params![
                number,
                rig.ws,
                key,
                value,
                status,
                actor,
                by.map(|(event, _)| event),
                json!([path]).to_string(),
                T0 + 1_500,
                900_000 + number,
                by.map(|(_, session)| session),
            ],
        );
    }
    let impact = rig.impact(json!({"paths": ["src/util.js"]}), T0 + 3_000);
    let ids = impact["decisions"].as_array().unwrap();
    assert_eq!(ids.len(), 3, "{impact}");
    // In the order of `decisions`: what each says, its state, and the agent and episode people
    // read beside it (`Claude Code #2`), not the row's ID.
    assert_eq!(
        impact["decisionDetails"],
        json!([
            {
                "id": ids[0], "number": 4, "key": "budget",
                "value": "Limits reset on the 1st of each month, local time.",
                "status": "assumption", "actor": "claude-code", "tool": "claude-code",
                "session": session, "episode": 2,
            },
            {
                "id": ids[1], "number": 7, "key": "import",
                "value": "Import skips rows it cannot read.",
                "status": "decided", "actor": "person", "tool": null,
                "session": null, "episode": null,
            },
            {
                "id": ids[2], "number": 8, "key": "util", "value": "util returns 1",
                "status": "confirmed", "actor": "claude-code", "tool": "claude-code",
                "session": session, "episode": 2,
            },
        ]),
        "{impact}"
    );

    // Nothing decided about what the change reaches: an empty list, not a missing one.
    rig.sql("DELETE FROM decisions", []);
    let none = rig.impact(json!({"paths": ["src/util.js"]}), T0 + 4_000);
    assert_eq!(none["decisions"], json!([]));
    assert_eq!(none["decisionDetails"], json!([]));
}

/// What the page says beside a test that does not import the change itself: how many files lie
/// between the two, which is what the arrows of the picture show.
#[test]
fn a_test_names_the_number_of_files_between_it_and_the_change() {
    let rig = Rig::new(&[
        ("package.json", r#"{"name": "plants", "type": "module"}"#),
        ("src/schedule.js", "export const due = () => 1;\n"),
        (
            "src/rooms.js",
            "import { due } from \"./schedule.js\";\nexport const rooms = () => due();\n",
        ),
        (
            "src/table.js",
            "import { rooms } from \"./rooms.js\";\nexport const table = () => rooms();\n",
        ),
        (
            "test/schedule.test.js",
            "import { due } from \"../src/schedule.js\";\ndue();\n",
        ),
        (
            "test/rooms.test.js",
            "import { rooms } from \"../src/rooms.js\";\nrooms();\n",
        ),
        (
            "test/table.test.js",
            "import { table } from \"../src/table.js\";\ntable();\n",
        ),
    ]);
    rig.refresh(T0);
    let impact = rig.impact(json!({"paths": ["src/schedule.js"], "level": "file"}), T0);
    let said: Vec<(&str, &str)> = impact["tests"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            (
                t["path"].as_str().unwrap(),
                t["covers"]["text"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        said,
        [
            (
                "test/rooms.test.js",
                "reaches src/schedule.js through 1 file"
            ),
            ("test/schedule.test.js", "imports src/schedule.js"),
            (
                "test/table.test.js",
                "reaches src/schedule.js through 2 files"
            ),
        ]
    );
}
