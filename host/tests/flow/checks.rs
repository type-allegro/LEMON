//! What the host says about checks (docs/extension.md section 12.7), on the map, in the side panel
//! of a node and in Impact: files by their whole path, the newest run of the same command, a pass
//! that falls when the code or what it imports changed after the check began, and a result nobody
//! told, which is neither.
use super::support::{Rig, fixtures};
use lemon_host::journal::call_method;
use serde_json::{Value, json};

const NOW: i64 = 1_797_300_000_000;
const MINUTE: i64 = 60_000;
const SUITE: &str = "npm test";

fn ago(minutes: i64) -> i64 {
    NOW - minutes * MINUTE
}

/// How many minutes before `NOW` a time is; an edit is reported 1 ms after its minute.
fn minutes(at: &Value) -> i64 {
    (NOW - at.as_i64().unwrap() + MINUTE - 1) / MINUTE
}

const LEDGER: &str = "src/ledger/ledger.js";
const MONEY: &str = "src/money/money.js";
const UNITS: &str = "src/units/units.js";
const CLI: &str = "src/cli/cli.js";
const IO: &str = "src/io/io.js";
const LEDGER_TEST: &str = "test/ledger.test.js";
const IO_TEST: &str = "test/io.test.js";

/// `cli` uses `ledger`, `ledger` uses `money`, `money` uses `units`; `io` stands alone.
fn rig() -> Rig {
    let rig = Rig::new(&[
        ("package.json", r#"{"name":"w","type":"module"}"#),
        (CLI, "import '../ledger/ledger.js';\n"),
        (LEDGER, "import '../money/money.js';\n"),
        (MONEY, "import '../units/units.js';\n"),
        (UNITS, "export const units = 1;\n"),
        (IO, "export const io = 1;\n"),
        (LEDGER_TEST, "import '../src/ledger/ledger.js';\n"),
        (IO_TEST, "import '../src/io/io.js';\n"),
    ]);
    for session in ["one", "two", "three"] {
        rig.start(session, ago(59));
    }
    rig
}

fn edit(rig: &Rig, session: &str, minutes: i64, path: &str) {
    let text = std::fs::read_to_string(rig.root.join(path)).unwrap_or_default();
    rig.edit(
        session,
        ago(minutes),
        path,
        &format!("{text}// {minutes}\n"),
    );
}

/// A check that took a second.
fn run(rig: &Rig, session: &str, minutes: i64, command: &str, failed: bool, output: &str) {
    let took = json!({"duration_ms": 1000});
    rig.command_with(session, ago(minutes), command, failed, output, took);
}

/// Takes the result of the newest command away, as of one whose end no channel told.
fn untell(rig: &Rig) {
    rig.sql(
        "UPDATE events SET detail=json_set(detail, '$.exitCode', json('null'),
           '$.failed', json('false'))
         WHERE id=(SELECT MAX(id) FROM events WHERE kind='command')",
        [],
    );
}

/// `passed`, `failed 2` or `stale 5` (minutes ago) of a coded sentence.
fn words(text: &Value) -> String {
    match text["code"].as_str().unwrap() {
        "flow.overlay.checksPassed" => "passed".to_owned(),
        "flow.overlay.checksFailed" => format!("failed {}", text["args"]["count"]),
        "flow.overlay.checksStale" => format!("stale {}", minutes(&text["args"]["time"])),
        other => panic!("{other}"),
    }
}

/// What the side panel of the file says about checks; empty when it says nothing.
fn panel(rig: &Rig, path: &str) -> String {
    rig.refresh(NOW);
    let node = rig.call("flow.node", json!({"node": format!("f:{path}")}), NOW);
    let overlays = node["overlays"].as_array().unwrap();
    let check = overlays.iter().find(|o| o["kind"] == "check");
    check.map_or_else(String::new, |o| words(&o["text"]))
}

/// What Impact of `start` says of the test: `passed`, `failed`, `stale 5 src/a.js` or `not-run`.
fn impact(rig: &Rig, start: &str, test: &str) -> String {
    rig.refresh(NOW);
    let impact = rig.impact(json!({"paths": [start], "level": "file"}), NOW);
    let tests = impact["tests"].as_array().unwrap();
    let found = tests.iter().find(|t| t["path"] == test);
    let result = &found.unwrap_or_else(|| panic!("no {test} in {tests:?}"))["result"];
    let code = result["code"].as_str().unwrap();
    match code.strip_prefix("flow.impact.result.").unwrap() {
        "notRun" => "not-run".to_owned(),
        "stale" => format!(
            "stale {} {}",
            minutes(&result["args"]["time"]),
            result["args"]["path"].as_str().unwrap()
        ),
        "failedBefore" => format!("failed before {}", result["args"]["path"].as_str().unwrap()),
        other => other.to_owned(),
    }
}

/// `one` edited ledger and its suite passed after that.
fn passed() -> Rig {
    let rig = rig();
    edit(&rig, "one", 30, LEDGER);
    run(&rig, "one", 29, SUITE, false, "2 passed");
    rig
}

#[test]
fn a_check_names_a_file_by_its_whole_path() {
    let named = |output: &str| {
        let rig = rig();
        rig.put("src/api/index.js", "export {};\n");
        rig.put("src/web/index.js", "export {};\n");
        run(&rig, "two", 4, "npm run lint", true, output);
        let shown = [IO, LEDGER, "src/api/index.js"].map(|path| panel(&rig, path) == "failed 1");
        (shown, rig)
    };
    for output in [
        "src/io/io.js:3:1 no-undef",
        "at (io.js:3)",
        "  at Object.<anonymous> (./src/io/io.js)",
        "in src\\io\\io.js, line 3.",
        "\u{1b}[31msrc/io/io.js\u{1b}[0m",
    ] {
        assert_eq!(named(output).0, [true, false, false], "{output}");
    }
    for output in [
        // Longer names, the name of a folder alone, code of others, and a name of two files.
        "at src/audio.js:3",
        "src/io/io.json",
        "AssertionError: assertion of io",
        "at node_modules/dep/src/io/io.js:3",
        "at /another/checkout/src/io/io.js:3",
        "at index.js:3",
    ] {
        assert_eq!(named(output).0, [false; 3], "{output}");
    }
    // A path from the root of the disk names a file of this checkout only.
    let rig = rig();
    let output = format!(
        "at {}:3",
        rig.root.join("src").join("io").join("io.js").display()
    );
    run(&rig, "two", 4, "npm run lint", true, &output);
    assert_eq!(panel(&rig, IO), "failed 1", "{output}");
    assert_eq!(panel(&rig, LEDGER), "", "{output}");
}

#[test]
fn a_result_nobody_told_is_no_pass_and_no_failure() {
    let alone = rig();
    edit(&alone, "one", 30, LEDGER);
    run(&alone, "one", 4, SUITE, false, "");
    untell(&alone);
    assert_eq!(panel(&alone, LEDGER), "");
    // Impact says that it ran, and that nobody told the result.
    assert_eq!(impact(&alone, LEDGER, LEDGER_TEST), "untold");

    let failed = rig();
    run(
        &failed,
        "one",
        20,
        SUITE,
        true,
        "FAIL test/ledger.test.js\nat src/ledger/ledger.js:3",
    );
    run(&failed, "one", 4, SUITE, false, "");
    untell(&failed);
    assert_eq!(panel(&failed, LEDGER), "failed 1");
    assert_eq!(impact(&failed, LEDGER, LEDGER_TEST), "failed");

    let passed = passed();
    run(&passed, "one", 4, SUITE, false, "");
    untell(&passed);
    assert_eq!(panel(&passed, LEDGER), "passed");
    assert_eq!(impact(&passed, LEDGER, LEDGER_TEST), "passed");
}

#[test]
fn the_newest_run_of_the_same_command_speaks_for_the_older_ones() {
    // It failed since, with an output that does not name ledger: the older pass is gone.
    let rig = passed();
    run(
        &rig,
        "two",
        4,
        "npm test  2>&1 | tail -20",
        true,
        "FAIL test/ledger.test.js",
    );
    assert_eq!(panel(&rig, LEDGER), "");
    // It passed since: the older failure is gone.
    let rig = passed();
    let lint = "src/ledger/ledger.js:1 no-undef";
    run(&rig, "two", 9, "npm run lint", true, lint);
    assert_eq!(panel(&rig, LEDGER), "failed 1");
    run(&rig, "one", 4, "npm run lint", false, "");
    assert_eq!(panel(&rig, LEDGER), "passed");
    // Another command says nothing of what this one found.
    let rig = passed();
    run(
        &rig,
        "two",
        4,
        "npx eslint .",
        true,
        "src/io/io.js:1 no-undef",
    );
    assert_eq!(panel(&rig, LEDGER), "passed");
}

/// It tries the files as they are, whoever edited them, as in Changes (section 13.1).
#[test]
fn a_check_the_person_ran_counts_for_what_anybody_edited_before_it() {
    let rig = rig();
    let typed = |began: i64, ended: i64, command: &str, exit: i64| {
        rig.typed_from(&rig.root, (ago(began), ago(ended)), command, exit, "");
    };
    edit(&rig, "one", 50, LEDGER);
    run(&rig, "one", 49, SUITE, true, "1 failing");
    edit(&rig, "one", 40, LEDGER);
    edit(&rig, "two", 39, IO);
    let said = |rig: &Rig| [LEDGER, IO, CLI].map(|path| panel(rig, path));
    assert_eq!(said(&rig), ["stale 40", "", ""]);
    typed(31, 30, SUITE, 1);
    assert_eq!(said(&rig), ["failed 1", "failed 1", ""]);
    // One that was running already did not see the edit.
    edit(&rig, "two", 25, CLI);
    typed(26, 24, "npm run lint", 1);
    assert_eq!(said(&rig), ["failed 2", "failed 2", ""]);
    // A failure before the newest change is no failure of what is there now.
    edit(&rig, "two", 20, IO);
    assert_eq!(said(&rig), ["failed 2", "stale 20", ""]);
    typed(11, 10, "npm run lint", 1);
    assert_eq!(said(&rig), ["failed 2", "failed 1", "failed 1"]);
    typed(6, 5, SUITE, 0);
    assert_eq!(said(&rig), ["passed", "passed", "passed"]);
}

#[test]
fn a_pass_falls_when_the_code_or_what_it_imports_changes() {
    for (changed, stale) in [
        (LEDGER, true),
        (MONEY, true),
        (UNITS, true),
        // What imports it, and what it does not know.
        (CLI, false),
        (IO, false),
        (LEDGER_TEST, false),
    ] {
        let rig = passed();
        edit(&rig, "two", 5, changed);
        edit(&rig, "two", 3, changed);
        let expected = if stale { "stale 5" } else { "passed" };
        assert_eq!(panel(&rig, LEDGER), expected, "{changed}");
        // The test stands on its own text too, and on nothing that only the other test uses.
        let test = impact(&rig, LEDGER, LEDGER_TEST);
        if stale || changed == LEDGER_TEST {
            assert_eq!(test, format!("stale 5 {changed}"));
        } else {
            assert_eq!(test, "passed", "{changed}");
        }
    }
    // The one that changed is stale as well, though the suite of another session passed there.
    let rig = passed();
    edit(&rig, "two", 40, MONEY);
    assert_eq!(panel(&rig, LEDGER), "passed", "a change before the check");
}

#[test]
fn a_failed_test_file_stays_failed_after_a_change() {
    let rig = rig();
    run(&rig, "one", 20, SUITE, true, "FAIL test/ledger.test.js");
    assert_eq!(impact(&rig, MONEY, LEDGER_TEST), "failed");
    edit(&rig, "two", 5, MONEY);
    assert_eq!(
        impact(&rig, MONEY, LEDGER_TEST),
        format!("failed before {MONEY}")
    );
}

#[test]
fn a_check_counts_from_when_it_began() {
    // Ten minutes long, told at its end: a duration, the hook before it, or neither.
    let long = json!({"duration_ms": 10 * MINUTE});
    let during = |during: i64, who: &str, more: &Value| {
        let rig = rig();
        edit(&rig, "one", 40, LEDGER);
        if let Some(call) = more["tool_use_id"].as_str() {
            rig.before_command("one", ago(30), SUITE, call);
        }
        edit(&rig, who, during, MONEY);
        rig.command_with("one", ago(20), SUITE, false, "", more.clone());
        (panel(&rig, LEDGER), rig)
    };
    assert_eq!(during(25, "two", &long).0, "stale 25");
    assert_eq!(during(31, "two", &long).0, "passed");
    // What its own agent did before the end it did before the start.
    assert_eq!(during(25, "one", &long).0, "passed");
    let hooked = json!({"tool_use_id": "call-1"});
    assert_eq!(during(25, "two", &hooked).0, "stale 25");
    assert_eq!(during(31, "two", &hooked).0, "passed");
    // Nothing told its start: it may have begun as soon as the session was done with the edit.
    assert_eq!(during(25, "two", &json!({})).0, "stale 25");

    // Told at its start: it has a row with its end, and the time of the event is the start.
    let rig = passed();
    edit(&rig, "two", 25, MONEY);
    assert_eq!(panel(&rig, LEDGER), "stale 25");
    run(&rig, "one", 24, SUITE, false, "");
    rig.sql(
        "INSERT INTO command_ends(event, at)
         SELECT MAX(id), ?1 FROM events WHERE kind='command'",
        [ago(10)],
    );
    rig.sql(
        "UPDATE events SET detail=json_set(detail, '$.durationMs', 840000)
         WHERE id=(SELECT MAX(id) FROM events WHERE kind='command')",
        [],
    );
    assert_eq!(panel(&rig, LEDGER), "passed");
}

#[test]
fn what_the_check_itself_wrote_is_no_change() {
    let rig = passed();
    edit(&rig, "two", 28, MONEY);
    assert_eq!(panel(&rig, LEDGER), "stale 28");
    rig.sql(
        "UPDATE events SET detail=json_set(detail, '$.via',
           (SELECT MAX(id) FROM events WHERE kind='command'))
         WHERE id=(SELECT MAX(id) FROM events WHERE kind='edit')",
        [],
    );
    assert_eq!(panel(&rig, LEDGER), "passed");
    assert_eq!(impact(&rig, LEDGER, LEDGER_TEST), "passed");
}

#[test]
fn a_file_that_went_or_is_no_source_counts_for_its_module() {
    for path in ["src/money/gone.js", "src/money/rates.json"] {
        let rig = rig();
        rig.put(path, "0\n");
        edit(&rig, "one", 30, LEDGER);
        run(&rig, "one", 29, SUITE, false, "");
        assert_eq!(panel(&rig, LEDGER), "passed", "{path}");
        edit(&rig, "two", 5, path);
        rig.remove(path);
        assert_eq!(panel(&rig, LEDGER), "stale 5", "{path}");
        assert_eq!(panel(&rig, IO), "", "{path}");
    }
}

#[test]
fn a_go_test_stands_on_the_files_of_its_own_package() {
    let rig = Rig::new(&[
        ("go.mod", "module example.com/w\n\ngo 1.22\n"),
        (
            "lim/lim.go",
            "package lim\n\nfunc Check() int { return rate() }\n",
        ),
        (
            "lim/rate.go",
            "package lim\n\nfunc rate() int { return 1 }\n",
        ),
        (
            "lim/lim_test.go",
            "package lim\n\nfunc TestCheck() { Check() }\n",
        ),
        (
            "other/other.go",
            "package other\n\nfunc Other() int { return 1 }\n",
        ),
    ]);
    rig.start("one", ago(59));
    rig.start("two", ago(59));
    edit(&rig, "one", 30, "lim/lim.go");
    run(
        &rig,
        "one",
        29,
        "go test ./...",
        false,
        "ok example.com/w/lim",
    );
    assert_eq!(panel(&rig, "lim/lim.go"), "passed");
    edit(&rig, "two", 6, "other/other.go");
    assert_eq!(panel(&rig, "lim/lim.go"), "passed");
    assert_eq!(panel(&rig, "lim/lim_test.go"), "passed");
    edit(&rig, "two", 5, "lim/rate.go");
    assert_eq!(panel(&rig, "lim/lim.go"), "stale 5");
    assert_eq!(panel(&rig, "lim/lim_test.go"), "stale 5");
}

/// One graph with its checks, asked without reading the folder again.
fn graph(rig: &Rig, level: &str, activity: &str) -> Value {
    rig.call(
        "flow.graph",
        json!({"level": level, "activity": activity}),
        NOW,
    )
}

fn rows(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().unwrap().iter()
}

/// Everything that says something of checks at one moment says the same: the map at two levels and
/// in two windows, the side panel of every node, and Impact of every file, file by file and by
/// module.
fn agree(rig: &Rig, story: &str) {
    rig.refresh(NOW);
    let [hour, week, files] = [("module", "hour"), ("module", "week"), ("file", "week")]
        .map(|(level, activity)| graph(rig, level, activity));
    // A window leaves nodes out, it never says something else of one.
    for mark in rows(&hour["checks"]["nodes"]) {
        assert!(
            rows(&week["checks"]["nodes"]).any(|m| m == mark),
            "{mark} {story}"
        );
    }
    assert_eq!(hour["checks"]["tests"], week["checks"]["tests"], "{story}");
    assert_eq!(files["checks"]["tests"], week["checks"]["tests"], "{story}");
    // The side panel of a node says what its box says, also of a tests box.
    for map in [&week, &files] {
        for node in rows(&map["nodes"]).filter(|n| n["open"] == false) {
            let id = node["id"].as_str().unwrap();
            let panel = rig.call("flow.node", json!({"node": id}), NOW);
            let panel = rows(&panel["overlays"]).find(|o| o["kind"] == "check");
            let panel = panel.map_or_else(String::new, |o| words(&o["text"]));
            let mark = rows(&map["checks"]["nodes"]).find(|m| m["node"] == id);
            let mut drawn = mark.map_or_else(String::new, |m| words(&m["text"]));
            if let Some(tests) = rows(&map["checks"]["tests"]).find(|t| t["node"] == id) {
                let any = |result: &str| rows(&tests["files"]).any(|f| f["result"] == result);
                drawn = match tests["since"].as_i64() {
                    _ if any("failed") => "failed".to_owned(),
                    Some(_) => format!("stale {}", minutes(&tests["since"])),
                    None if any("not-run") => String::new(),
                    None => "passed".to_owned(),
                };
                assert!(panel.starts_with(&drawn), "{id}: {panel} {drawn} {story}");
                assert_eq!(panel.is_empty(), drawn.is_empty(), "{id} {story}");
            } else {
                assert_eq!(panel, drawn, "{id} {story}");
            }
        }
    }
    // Impact says of each test what its box says.
    let boxes = &week["checks"]["tests"];
    let of = |path: &Value| {
        let mut files = rows(boxes).flat_map(|b| rows(&b["files"]).map(move |f| (b, f)));
        files.find(|(_, f)| f["path"] == *path).unwrap()
    };
    let sources: Vec<&Value> = rows(&files["nodes"])
        .filter(|n| n["level"] == "file")
        .map(|n| &n["path"])
        .collect();
    for (start, level) in sources.iter().flat_map(|p| [(p, "file"), (p, "module")]) {
        let impact = rig.impact(json!({"paths": [start], "level": level}), NOW);
        for test in rows(&impact["tests"]) {
            let (tests, file) = of(&test["path"]);
            let code = test["result"]["code"].as_str().unwrap();
            let said = match code.strip_prefix("flow.impact.result.").unwrap() {
                "passed" | "passedApart" => "passed",
                "failed" | "failedBefore" => "failed",
                "notRun" => "not-run",
                other => other,
            };
            let context = format!("{} of {start} {level}: {story}", test["path"]);
            // That it ran since is all that is known: the box has no result of the file as it is.
            if said == "untold" {
                let known = file["result"].as_str().unwrap();
                assert!(matches!(known, "not-run" | "stale"), "{context}: {known}");
                continue;
            }
            assert_eq!(said, file["result"], "{context}");
            if said == "stale" {
                let (since, at) = (&tests["since"], &test["result"]["args"]["time"]);
                assert!(since.as_i64() <= at.as_i64(), "{context}");
            }
        }
    }
}

/// Replays one step of a history.
fn replay(rig: &Rig, step: &Value) {
    let who = step["who"].as_str().unwrap();
    let minutes = step["ago"].as_i64().unwrap();
    if let Some(path) = step["edit"].as_str() {
        edit(rig, who, minutes, path);
        if step["by"] == "the last run" {
            rig.sql(
                "UPDATE events SET detail=json_set(detail, '$.via',
                   (SELECT MAX(id) FROM events WHERE kind='command'))
                 WHERE id=(SELECT MAX(id) FROM events WHERE kind='edit')",
                [],
            );
        }
        return;
    }
    let command = step["run"].as_str().unwrap();
    let output = step["output"].as_str().unwrap_or("");
    let failed = step["failed"] == true;
    let took = step["ms"].as_i64().unwrap_or(1000);
    let ended = ago(minutes);
    if who == "person" {
        let ran = (ended - took, ended);
        rig.typed_from(&rig.root, ran, command, failed.into(), output);
    } else {
        let took = json!({"duration_ms": took});
        rig.command_with(who, ended, command, failed, output, took);
    }
    if step["untold"] == true {
        untell(rig);
    }
}

/// The events of a rig that say something of checks, as `journal.since` gives them.
fn events(rig: &Rig) -> Vec<Value> {
    let since = json!({"workspace": rig.ws, "after": 0, "limit": 1000});
    let since = call_method(&rig.journal, "journal.since", &since, NOW).unwrap();
    rows(&since["events"])
        .filter(|e| e["kind"] == "edit" || e["kind"] == "command")
        .cloned()
        .collect()
}

/// A history with the graph of its files, and after each step the events and the host's answer. The
/// IDs count the events, so that nothing else the journal numbers moves them.
fn record(history: &Value) -> Value {
    let files: Vec<(&str, &str)> = history["files"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(path, text)| (path.as_str(), text.as_str().unwrap()))
        .collect();
    let rig = Rig::new(&files);
    for session in ["one", "two", "three"] {
        rig.start(session, ago(59));
    }
    rig.refresh(NOW);
    let mut moments: Vec<(Vec<Value>, Value)> = Vec::new();
    for step in rows(&history["steps"]) {
        replay(&rig, step);
        agree(&rig, &format!("{}, after {step}", history["name"]));
        let answer = graph(&rig, "module", "hour")["checks"].clone();
        moments.push((events(&rig), answer));
    }
    let ids: Vec<i64> = moments
        .last()
        .map(|(events, _)| events.iter().map(|e| e["id"].as_i64().unwrap()).collect())
        .unwrap_or_default();
    let count = |id: &Value| {
        let id = id.as_i64().unwrap();
        ids.iter().filter(|known| **known <= id).count()
    };
    let mut told = 0;
    let moments: Vec<Value> = moments
        .iter()
        .map(|(events, answer)| {
            let new = events
                .iter()
                .skip(std::mem::replace(&mut told, events.len()));
            let new: Vec<Value> = new
                .map(|e| {
                    assert_eq!(
                        e["id"], e["seq"],
                        "the page would take it for a change: {e}"
                    );
                    let mut detail = e["detail"].clone();
                    let detail = detail.as_object_mut().unwrap();
                    detail.retain(|key, _| !matches!(key.as_str(), "patch" | "version"));
                    if let Some(via) = detail.get("via") {
                        let via = count(via);
                        detail.insert("via".to_owned(), json!(via));
                    }
                    let mut event = json!({
                        "id": count(&e["id"]), "seq": count(&e["seq"]), "session": e["session"],
                        "episode": null, "at": e["at"], "kind": e["kind"], "files": e["files"],
                        "detail": detail,
                    });
                    if e["actor"] == "person" {
                        event["actor"] = json!("person");
                    }
                    event
                })
                .collect();
            let mut answer = answer.clone();
            answer["seq"] = json!(count(&answer["seq"]));
            for mark in answer["nodes"].as_array_mut().unwrap() {
                mark["check"] = json!(count(&mark["check"]));
            }
            for tests in answer["tests"].as_array_mut().unwrap() {
                for file in tests["files"].as_array_mut().unwrap() {
                    if !file["check"].is_null() {
                        file["check"] = json!(count(&file["check"]));
                    }
                }
            }
            let began = answer["began"].as_object().unwrap().iter();
            answer["began"] = began
                .map(|(id, at)| {
                    let id = json!(id.parse::<i64>().unwrap());
                    (count(&id).to_string(), at.clone())
                })
                .collect::<serde_json::Map<_, _>>()
                .into();
            json!({"events": new, "answer": answer})
        })
        .collect();
    let drawn = graph(&rig, "module", "hour");
    let nodes = rows(&drawn["nodes"]).map(|n| {
        let tests = n["tests"].as_array().map(|tests| {
            let files = tests
                .iter()
                .map(|t| json!({"path": t["path"], "result": "not-run"}));
            files.collect::<Vec<_>>()
        });
        json!({"id": n["id"], "level": n["level"], "path": n["path"], "open": n["open"],
               "tests": tests})
    });
    let edges = rows(&drawn["edges"]).map(|e| json!({"from": e["from"], "to": e["to"]}));
    json!({
        "name": history["name"], "exact": history["exact"], "now": NOW,
        "graph": {"nodes": nodes.collect::<Vec<_>>(), "edges": edges.collect::<Vec<_>>()},
        "moments": moments,
    })
}

/// One history for the host and for the page: `recorded.json` holds what the host answers after each
/// step of `histories.json`, and `extension/src/checkMarks.history.test.ts` has the page decide the
/// same events. After a change of a history or of the rule, `LEMON_RECORD=1` writes it again, and
/// `npx prettier --write` gives it the form of the repository.
#[test]
fn the_page_reads_the_answers_the_host_gives_to_the_same_histories() {
    let folder = fixtures().join("checks");
    let read = |name: &str| -> Value {
        serde_json::from_str(&std::fs::read_to_string(folder.join(name)).unwrap()).unwrap()
    };
    let recorded: Value = std::thread::scope(|scope| {
        let histories = read("histories.json");
        let histories: Vec<_> = rows(&histories)
            .map(|h| {
                let h = h.clone();
                scope.spawn(move || record(&h))
            })
            .collect();
        histories.into_iter().map(|h| h.join().unwrap()).collect()
    });
    if std::env::var_os("LEMON_RECORD").is_some() {
        let text = serde_json::to_string_pretty(&recorded).unwrap();
        std::fs::write(folder.join("recorded.json"), format!("{text}\n")).unwrap();
        return;
    }
    let known = read("recorded.json");
    for (now, then) in rows(&recorded).zip(rows(&known)) {
        let name = &now["name"];
        assert_eq!(now["graph"], then["graph"], "{name}");
        for (step, (now, then)) in rows(&now["moments"])
            .zip(rows(&then["moments"]))
            .enumerate()
        {
            assert_eq!(now, then, "{name}, step {step}");
        }
    }
    assert_eq!(recorded, known);
}

/// A small generator of its own, so that the histories are the same on every computer.
struct Dice(u64);

impl Dice {
    fn of(&mut self, sides: usize) -> usize {
        self.0 = self.0.wrapping_mul(48_271) % 2_147_483_647;
        self.0 as usize % sides
    }
}

/// The files of the random histories, with some that share a module and a tests box.
const CODE: [&str; 7] = [
    "src/a/one.js",
    "src/a/two.js",
    "src/b/one.js",
    "src/b/three.js",
    "src/c/four.js",
    "lib/five.js",
    "main.js",
];
const TESTS: [&str; 3] = ["test/a.test.js", "test/b.test.js", "e2e/c.test.js"];

/// Eight steps on a workspace with random imports.
fn random(dice: &mut Dice) -> Value {
    let mut files = serde_json::Map::new();
    files.insert(
        "package.json".into(),
        json!(r#"{"name":"w","type":"module"}"#),
    );
    for path in CODE.iter().chain(&TESTS) {
        let up = "../".repeat(path.matches('/').count());
        let uses = 1 + dice.of(2);
        let text: String = (0..uses)
            .map(|_| CODE[dice.of(CODE.len())])
            .filter(|used| used != path)
            .map(|used| {
                format!(
                    "import '{}{used}';\n",
                    if up.is_empty() { "./" } else { &up }
                )
            })
            .collect();
        files.insert((*path).to_owned(), json!(text));
    }
    let steps: Vec<Value> = (0..8)
        .map(|step| {
            let edits = dice.of(2) == 0;
            let who = ["one", "two", "three", "person"][dice.of(if edits { 3 } else { 4 })];
            let ago = 50 - 5 * step as i64;
            if edits {
                let any = dice.of(CODE.len() + TESTS.len());
                let path = CODE.iter().chain(&TESTS).nth(any).unwrap();
                return json!({"ago": ago, "who": who, "edit": path});
            }
            let test = TESTS[dice.of(3)];
            let run = ["npm test", "npm test", "npx vitest run", "npm run lint"][dice.of(4)];
            let run = if run.ends_with("run") {
                format!("{run} {test}")
            } else {
                run.to_owned()
            };
            let failed = dice.of(2) == 0;
            let output = format!(
                "FAIL {} at {}:3",
                TESTS[dice.of(3)],
                CODE[dice.of(CODE.len())]
            );
            let output = if failed { output } else { String::new() };
            let untold = dice.of(6) == 0;
            let took = [1000, 9 * MINUTE][dice.of(2)];
            json!({"ago": ago, "who": who, "run": run, "failed": failed, "untold": untold,
                   "ms": took, "output": output})
        })
        .collect();
    json!({"name": "random", "files": files, "steps": steps})
}

#[test]
fn the_map_the_side_panel_and_impact_say_the_same_of_random_histories() {
    let mut dice = Dice(20_261_222);
    let histories: Vec<Value> = (0..12).map(|_| random(&mut dice)).collect();
    std::thread::scope(|scope| {
        for some in histories.chunks(3) {
            scope.spawn(move || {
                for history in some {
                    let files = history["files"].as_object().unwrap();
                    let files: Vec<(&str, &str)> = files
                        .iter()
                        .map(|(path, text)| (path.as_str(), text.as_str().unwrap()))
                        .collect();
                    let rig = Rig::new(&files);
                    for session in ["one", "two", "three"] {
                        rig.start(session, ago(59));
                    }
                    for step in rows(&history["steps"]) {
                        replay(&rig, step);
                    }
                    agree(&rig, &history.to_string());
                }
            });
        }
    });
}
