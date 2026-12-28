//! The newest result of each test file on the map (docs/extension.md section 12.7): only a command
//! that runs tests gives one, and a run that failed never leaves the pass of an older run in place.
//! Impact says the same of the file as the map.
use super::support::Rig;
use serde_json::{Value, json};

const NOW: i64 = 1_797_300_000_000;
const MINUTE: i64 = 60_000;

fn rig() -> Rig {
    Rig::new(&[
        ("package.json", r#"{"name":"w","type":"module"}"#),
        ("src/util.js", "export function util() {}\n"),
        ("test/add.test.js", "import '../src/util.js';\n"),
        ("test/error.test.js", "import '../src/util.js';\n"),
        ("test/report.test.js", "import '../src/util.js';\n"),
    ])
}

/// The results of add, error and report after these commands, oldest first: the command, whether
/// it failed, and its output.
fn results(commands: &[(&str, bool, &str)]) -> [String; 3] {
    let rig = rig();
    rig.start("s1", NOW - 30 * MINUTE);
    for (at, (command, failed, output)) in commands.iter().enumerate() {
        let at = NOW - (20 - at as i64) * MINUTE;
        rig.command("s1", at, command, *failed, output);
    }
    let graph = rig.graph(json!({"level": "module"}), NOW);
    let tests: Vec<Value> = graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["level"] == "tests")
        .unwrap_or_else(|| panic!("no tests box in {graph}"))["tests"]
        .as_array()
        .unwrap()
        .clone();
    let impact = rig.impact(json!({"paths": ["src/util.js"]}), NOW);
    ["add", "error", "report"].map(|name| {
        let path = format!("test/{name}.test.js");
        let of = |list: &[Value]| -> Value {
            let test = list.iter().find(|t| t["path"] == *path);
            test.unwrap_or_else(|| panic!("no {path} in {list:?}"))["result"].clone()
        };
        let map = of(&tests).as_str().unwrap().to_owned();
        // Impact says the same of the file: no edit is newer than the run (section 12.9).
        let code = match map.as_str() {
            "passed" => "flow.impact.result.passed",
            "failed" => "flow.impact.result.failed",
            _ => "flow.impact.result.notRun",
        };
        let said = of(impact["tests"].as_array().unwrap());
        assert_eq!(said["code"], code, "{path}, on the map {map}: {commands:?}");
        map
    })
}

const PASS: (&str, bool, &str) = ("npm test", false, "3 passed");

#[test]
fn a_check_that_runs_no_test_gives_no_result() {
    for command in [
        "npm run lint",
        "npm run build",
        "npx tsc --noEmit",
        "npx eslint src test/add.test.js",
        "cargo clippy --all-targets",
    ] {
        assert_eq!(
            results(&[(command, false, "")]),
            ["not-run"; 3],
            "{command}"
        );
        // Nor does it take one away.
        let after = results(&[PASS, (command, true, "test/add.test.js: error")]);
        assert_eq!(after, ["passed"; 3], "{command}");
    }
    assert_eq!(results(&[PASS]), ["passed"; 3]);
    let both = "npm run lint && npm test";
    assert_eq!(results(&[(both, false, "")]), ["passed"; 3]);
    // The file a script writes is not the only one its check runs.
    let script = "cat >> test/add.test.js <<'EOF'\nit('adds');\nEOF\nnpm test";
    assert_eq!(results(&[(script, false, "")]), ["passed"; 3]);
    assert_eq!(results(&[PASS, (script, true, "")]), ["failed"; 3]);
}

#[test]
fn a_failed_run_that_names_no_file_replaces_an_older_pass() {
    // The echo of npm names the pattern, no file.
    let echo = "> w@1.0.0 test\n> node --test test/*.test.js\n\nnpm error Lifecycle script failed";
    for output in ["", "1 failing", echo] {
        assert_eq!(
            results(&[PASS, ("npm test", true, output)]),
            ["failed"; 3],
            "{output}"
        );
        assert_eq!(results(&[("npm test", true, output)]), ["failed"; 3]);
    }
    // The next run that passes is the newest again.
    assert_eq!(results(&[("npm test", true, ""), PASS]), ["passed"; 3]);
}

#[test]
fn a_failed_run_that_names_files_fails_the_ones_it_blames() {
    // vitest: the failing file on its own line, a passing one named too, one of them called error.
    let vitest = " ✓ test/error.test.js (3 tests)\n FAIL  test/add.test.js > adds\n 1 failed";
    assert_eq!(
        results(&[PASS, ("npx vitest run", true, vitest)]),
        ["failed", "passed", "passed"]
    );
    // Without an older run the file it does not name did not run.
    assert_eq!(
        results(&[("npx vitest run", true, vitest)]),
        ["failed", "passed", "not-run"]
    );
    // node --test: the place of the failing test stands on a line that does not say failed.
    let node = "✖ failing tests:\n\ntest at test/add.test.js:3:1\n✖ adds (1.2ms)\n  AssertionError";
    assert_eq!(
        results(&[PASS, ("node --test", true, node)]),
        ["failed", "passed", "passed"]
    );
    // One file run by its name.
    assert_eq!(
        results(&[PASS, ("node --test test/report.test.js", true, "")]),
        ["passed", "passed", "failed"]
    );
    // npm says first what it runs, with every file of the script: the place of the failure is the
    // only line that blames one.
    let npm = "\n> w@1.0.0 test\n> node --test test/error.test.js test/add.test.js\n\n✔ errs (0.9ms)\n\
               ✖ adds (1.2ms)\nℹ tests 2\nℹ fail 1\n\n✖ failing tests:\n\n\
               test at test/add.test.js:6:1\n✖ adds (1.2ms)\n  AssertionError [ERR_ASSERTION]: 1 !== 2\n\
               at TestContext.<anonymous> (file:///w/test/add.test.js:7:10)";
    assert_eq!(
        results(&[("npm test", true, npm)]),
        ["failed", "passed", "not-run"]
    );
    // The same of files given to the runner by name, and none is spared when none is blamed.
    let named = "node --test test/error.test.js test/add.test.js";
    assert_eq!(
        results(&[(named, true, npm)]),
        ["failed", "passed", "not-run"]
    );
    assert_eq!(
        results(&[(named, true, "exit 1")]),
        ["failed", "failed", "not-run"]
    );
    // Impact ran one file, and the script of the project names another, which failed.
    let related = "npm test -- test/error.test.js";
    assert_eq!(
        results(&[(related, true, npm)]),
        ["failed", "passed", "not-run"]
    );
    // A place in a file the run was not given does not say that the one it was given passed.
    let other = "\n> w@1.0.0 test\n> node --test test/error.test.js\n\n✖ errs (1.2ms)\n\n\
                 test at test/report.test.js:3:1\n> 12 | expect(\"test/report.test.js\")";
    assert_eq!(
        results(&[(related, true, other)]),
        ["not-run", "failed", "failed"]
    );
}

/// The person's session goes over the checkouts of the repository: a check is of the one it was typed
/// in.
#[test]
fn a_check_typed_in_another_checkout_says_nothing_of_this_one() {
    let rig = rig();
    rig.commit("base");
    let other = rig.worktree("wt", "feature");
    rig.typed(&rig.root, NOW - 20 * MINUTE, "npm test", 0);
    rig.typed(&other, NOW - 10 * MINUTE, "npm test", 1);
    let (map, code, _) = result_of_add(&rig);
    assert_eq!(
        (map.as_str(), code.as_str()),
        ("passed", "flow.impact.result.passed")
    );
    rig.typed(&rig.root, NOW - 5 * MINUTE, "npm test", 1);
    assert_eq!(result_of_add(&rig).0, "failed");
}

/// The result of `test/add.test.js` on the map and in Impact.
fn result_of_add(rig: &Rig) -> (String, String, String) {
    let graph = rig.graph(json!({"level": "module"}), NOW);
    let nodes = graph["nodes"].as_array().unwrap();
    let tests = nodes.iter().find(|n| n["level"] == "tests").unwrap();
    let impact = rig.impact(json!({"paths": ["src/util.js"]}), NOW);
    let of = |list: &Value| -> Value {
        let mut all = list.as_array().unwrap().iter();
        let test = all.find(|t| t["path"] == "test/add.test.js");
        test.unwrap()["result"].clone()
    };
    let said = of(&impact["tests"]);
    (
        of(&tests["tests"]).as_str().unwrap().to_owned(),
        said["code"].as_str().unwrap().to_owned(),
        said["text"].as_str().unwrap().to_owned(),
    )
}

/// A run whose exit code nobody told gives no result, whatever its output says, and takes none
/// away. Impact says that it ran.
#[test]
fn a_run_whose_result_nobody_told_gives_no_result() {
    for output in ["", "1 failing", "ok 1 - test/add.test.js"] {
        for command in ["npm test", "node --test test/add.test.js"] {
            let rig = rig();
            rig.untold("c1", NOW - 10 * MINUTE, command, output);
            let (map, code, text) = result_of_add(&rig);
            assert_eq!(map, "not-run", "{command}: {output}");
            assert_eq!(code, "flow.impact.result.untold", "{command}: {output}");
            assert!(text.starts_with("ran at "), "{text}");
            assert!(text.ends_with(", its result was not told"), "{text}");
        }
    }
    // One that is about another file says nothing of this one.
    let other = rig();
    other.untold(
        "c1",
        NOW - 10 * MINUTE,
        "node --test test/error.test.js",
        "",
    );
    assert_eq!(result_of_add(&other).1, "flow.impact.result.notRun");
    // A result told before the untold run stands.
    for (failed, state) in [(false, "passed"), (true, "failed")] {
        let rig = rig();
        rig.start("s1", NOW - 30 * MINUTE);
        rig.command("s1", NOW - 20 * MINUTE, "npm test", failed, "");
        rig.untold("c1", NOW - 10 * MINUTE, "npm test", "");
        let (map, code, _) = result_of_add(&rig);
        assert_eq!(map, state);
        assert_eq!(code, format!("flow.impact.result.{state}"));
    }
}

/// The box of a file: a check of the session that edited it marks it, an untold one does not.
#[test]
fn an_untold_check_puts_no_mark_on_a_file() {
    let marks = |rig: &Rig| -> Vec<Value> {
        let node = rig.call("flow.node", json!({"node": "f:src/util.js"}), NOW);
        let overlays = node["overlays"].as_array().unwrap().iter();
        overlays
            .filter(|o| o["kind"] == "check")
            .map(|o| o["text"]["code"].clone())
            .collect()
    };
    for (command, expected) in [
        ("untold", vec![]),
        ("told", vec!["flow.overlay.checksPassed"]),
    ] {
        let rig = rig();
        rig.edit(
            "c1",
            NOW - 20 * MINUTE,
            "src/util.js",
            "export const util = 2;\n",
        );
        if command == "told" {
            rig.command("c1", NOW - 10 * MINUTE, "npm test", false, "");
        } else {
            rig.untold("c1", NOW - 10 * MINUTE, "npm test", "");
        }
        assert_eq!(marks(&rig), expected, "{command}");
    }
}
