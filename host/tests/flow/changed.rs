//! F43 (docs/extension.md section 12.9, Start): the definitions a change touched, and the walk that
//! starts at them. The host finds them, for a scope of section 13.1 or for the newest episode that
//! changed the file.
use crate::support::*;
use lemonade_host::api::ErrorKind;
use serde_json::{Value, json};

const LEDGER: &str = "// Amounts are integer cents.
const cents = (n) => Math.round(n * 100);

export function total(rows) {
  let sum = 0;
  for (const row of rows) {
    sum += cents(row.amount);
  }
  return sum;
}

export function count(rows) {
  return rows.length;
}

export class Ledger {
  constructor() {
    this.rows = [];
  }

  add(row) {
    this.check(row);
    this.rows.push(row);
  }

  check(row) {
    return Boolean(row);
  }
}
";

fn shop() -> Rig {
    let rig = Rig::new(&[
        (
            "package.json",
            r#"{"name": "shop", "type": "module", "bin": {"shop": "src/cli.js"}, "scripts": {"test": "node --test"}}"#,
        ),
        ("src/ledger.js", LEDGER),
        (
            "src/report.js",
            "import { total } from \"./ledger.js\";\n\nexport function report(rows) {\n  return String(total(rows));\n}\n",
        ),
        (
            "src/stats.js",
            "import { count } from \"./ledger.js\";\n\nexport function stats(rows) {\n  return count(rows);\n}\n",
        ),
        (
            "src/store.js",
            "import { Ledger } from \"./ledger.js\";\n\nexport const store = new Ledger();\n",
        ),
        (
            "src/cli.js",
            "import { report } from \"./report.js\";\n\nconsole.log(report([]));\n",
        ),
        (
            "test/ledger.test.js",
            "import { test } from \"node:test\";\nimport { count, total } from \"../src/ledger.js\";\n\ntest(\"ledger\", () => {\n  total([]);\n  count([]);\n  count([1]);\n});\n",
        ),
    ]);
    rig.commit("The shop");
    rig.refresh(T0);
    rig.start("s1", T0 + MIN);
    rig
}

/// The session `s1` gets the prompt `text` and writes `path`; the episode of the edit.
fn turn(rig: &Rig, at: i64, path: &str, after: &str) -> i64 {
    rig.prompt("s1", T0 + at * MIN, &format!("Change number {at}"));
    rig.edit("s1", T0 + at * MIN + 1000, path, after);
    rig.number(
        "SELECT episode FROM events WHERE kind='edit' ORDER BY id DESC LIMIT 1",
        [],
    )
}

fn at(rig: &Rig, params: Value) -> Value {
    rig.impact(params, T0 + 60 * MIN)
}

/// `path symbol kind` of a list of symbols.
fn named(list: &Value) -> Vec<String> {
    let list = list.as_array();
    list.unwrap_or_else(|| panic!("no list of symbols"))
        .iter()
        .map(|s| {
            let kind = s["kind"].as_str().unwrap_or("-");
            format!(
                "{} {} {kind}",
                s["path"].as_str().unwrap(),
                s["symbol"].as_str().unwrap()
            )
        })
        .collect()
}

fn paths(list: &Value) -> Vec<&str> {
    let list = list.as_array().unwrap().iter();
    list.map(|f| f["path"].as_str().unwrap()).collect()
}

#[test]
fn f43_symbol_level_without_symbols_starts_at_what_changed() {
    let rig = shop();
    let one = LEDGER.replace("  let sum = 0;", "  let sum = 0; // cents");
    turn(&rig, 10, "src/ledger.js", &one);

    let asked = json!({"paths": ["src/ledger.js"], "level": "symbol"});
    let impact = at(&rig, asked);
    assert_eq!(impact["level"], "symbol", "{impact}");
    assert_eq!(
        impact["start"],
        json!({"path": "src/ledger.js", "symbol": "total", "kind": "function"})
    );
    assert_eq!(
        named(&impact["changedSymbols"]),
        ["src/ledger.js total function"]
    );
    assert_eq!(impact["alsoStarts"], Value::Null, "it starts at one");
    assert_eq!(
        impact["changedTotal"],
        Value::Null,
        "all of them are listed"
    );
    assert_eq!(paths(&impact["files"]), ["src/report.js", "src/cli.js"]);
    assert_eq!(
        impact["tests"][0]["covers"]["text"],
        "calls total in 1 place"
    );

    // The level a tab opens on stays, and every level says what changed.
    for (params, level) in [
        (json!({"paths": ["src/ledger.js"]}), "file"),
        (
            json!({"paths": ["src/ledger.js"], "level": "module"}),
            "module",
        ),
        (
            json!({"paths": ["src/ledger.js"], "symbols": ["count"]}),
            "symbol",
        ),
    ] {
        let impact = at(&rig, params);
        assert_eq!(impact["level"], level);
        assert_eq!(
            named(&impact["changedSymbols"]),
            ["src/ledger.js total function"],
            "{level}"
        );
    }
}

#[test]
fn f43_the_scope_says_whose_change_and_the_newest_episode_is_the_default() {
    let rig = shop();
    let one = LEDGER.replace("  let sum = 0;", "  let sum = 0; // cents");
    let first = turn(&rig, 10, "src/ledger.js", &one);
    let two = one
        .replace("Math.round(n * 100)", "Math.floor(n * 100)")
        .replace("  return rows.length;", "  return rows.length || 0;");
    let second = turn(&rig, 20, "src/ledger.js", &two);
    let session = rig.number("SELECT session FROM episodes WHERE id=?1", [first]);
    let changed = |scope: Option<Value>| {
        let mut params = json!({"paths": ["src/ledger.js"], "level": "symbol"});
        if let Some(scope) = scope {
            params["scope"] = scope;
        }
        named(&at(&rig, params)["changedSymbols"])
    };
    let (cents, total, count) = (
        "src/ledger.js cents function",
        "src/ledger.js total function",
        "src/ledger.js count function",
    );
    assert_eq!(changed(None), [cents, count], "in the order of the lines");
    assert_eq!(changed(Some(json!({"episode": second}))), [cents, count]);
    assert_eq!(changed(Some(json!({"episode": first}))), [total]);
    assert_eq!(
        changed(Some(json!({"session": session}))),
        [cents, total, count]
    );
    assert_eq!(
        changed(Some(json!({"since": T0 + 15 * MIN}))),
        [cents, count]
    );
    assert_eq!(
        changed(Some(json!({"since": T0, "until": T0 + 15 * MIN}))),
        [total]
    );
    assert_eq!(
        changed(Some(json!({"paths": ["src/ledger.js"]}))),
        [cents, total, count]
    );
    assert_eq!(
        changed(Some(json!({"node": "m:src/"}))),
        [cents, total, count]
    );

    // A scope is one of section 13.1, and one the journal has.
    let ask = |scope: Value| {
        let params = json!({"paths": ["src/ledger.js"], "scope": scope});
        let error = rig.try_call("flow.impact", params, T0 + 60 * MIN);
        error.unwrap_err().kind
    };
    assert_eq!(ask(json!({"edit": 1})), ErrorKind::Invalid);
    assert_eq!(ask(json!("episode")), ErrorKind::Invalid);
    assert_eq!(ask(json!({"episode": 999_999})), ErrorKind::NotFound);
}

#[test]
fn f43_several_changed_symbols_are_one_start() {
    let rig = shop();
    let after = LEDGER
        .replace("  let sum = 0;", "  let sum = 0; // cents")
        .replace("  return rows.length;", "  return rows.length || 0;");
    turn(&rig, 10, "src/ledger.js", &after);
    let impact = at(&rig, json!({"paths": ["src/ledger.js"], "level": "symbol"}));
    assert_eq!(impact["start"]["symbol"], "total");
    assert_eq!(
        named(&impact["alsoStarts"]),
        ["src/ledger.js count function"]
    );
    assert_eq!(
        paths(&impact["files"]),
        ["src/report.js", "src/stats.js", "src/cli.js"]
    );
    // The test calls both: no one symbol is what it covers.
    assert_eq!(
        impact["tests"][0]["covers"],
        json!({"code": "flow.impact.covers.changed", "args": {"count": 3, "symbols": 2},
               "text": "uses 2 changed symbols in 3 places"})
    );

    // Of several files: the changed symbols of each, in the order they were asked for.
    let report = "import { total } from \"./ledger.js\";\n\nexport function report(rows) {\n  return `${total(rows)}`;\n}\n";
    rig.edit("s1", T0 + 12 * MIN, "src/report.js", report);
    let both = at(
        &rig,
        json!({"paths": ["src/report.js", "src/ledger.js", "src/stats.js"], "level": "symbol"}),
    );
    let listed = [
        "src/report.js report function",
        "src/ledger.js total function",
        "src/ledger.js count function",
    ];
    assert_eq!(named(&both["changedSymbols"]), listed);
    assert_eq!(both["start"]["path"], "src/report.js");
    assert_eq!(named(&both["alsoStarts"]), listed[1..]);
    // A file that was asked for and that nothing in this change touched is one the change reaches.
    assert_eq!(paths(&both["files"]), ["src/cli.js", "src/stats.js"]);

    // Symbols that were asked for by name are told the same way.
    let picked = at(
        &rig,
        json!({"paths": ["src/ledger.js"], "symbols": ["total", "count"]}),
    );
    assert_eq!(
        named(&picked["alsoStarts"]),
        ["src/ledger.js count function"]
    );
}

#[test]
fn f43_lines_taken_out_a_method_and_a_new_file() {
    let rig = shop();
    // Only a line less, in a method: its class changed.
    let less = LEDGER.replace("    this.check(row);\n", "");
    let episode = turn(&rig, 10, "src/ledger.js", &less);
    let ask = |params: Value| at(&rig, params);
    let impact = ask(json!({"paths": ["src/ledger.js"], "level": "symbol"}));
    assert_eq!(
        named(&impact["changedSymbols"]),
        ["src/ledger.js Ledger class"]
    );
    assert_eq!(paths(&impact["files"]), ["src/store.js"]);
    // The last line of a definition, at its very end.
    rig.put(
        "py/ledger.py",
        "def total(rows):\n    print(rows)\n    return sum(rows)\n\n\ndef log(rows):\n    print(rows)\n    print(len(rows))\n",
    );
    rig.commit("The ledger in Python");
    turn(
        &rig,
        20,
        "py/ledger.py",
        "def total(rows):\n    print(rows)\n    return sum(rows)\n\n\ndef log(rows):\n    print(rows)\n",
    );
    let python = ask(json!({"paths": ["py/ledger.py"], "level": "symbol"}));
    assert_eq!(
        named(&python["changedSymbols"]),
        ["py/ledger.py log function"]
    );

    // A definition the change took away has no line any more.
    let gone = less.replace(
        "export function count(rows) {\n  return rows.length;\n}\n\n",
        "",
    );
    turn(&rig, 30, "src/ledger.js", &gone);
    let impact = ask(json!({"paths": ["src/ledger.js"], "level": "symbol"}));
    assert_eq!(impact["level"], "file");
    assert_eq!(impact["changedSymbols"], json!([]));
    // The older change is still that of its episode.
    let impact = ask(json!({"paths": ["src/ledger.js"], "scope": {"episode": episode}}));
    assert_eq!(
        named(&impact["changedSymbols"]),
        ["src/ledger.js Ledger class"]
    );

    // A file the change made: every definition.
    let new = "import { total } from \"./ledger.js\";\n\nexport const RATE = 7;\n\nfunction tax(n) {\n  return n * RATE;\n}\n\nexport default function due(rows) {\n  return tax(total(rows));\n}\n";
    turn(&rig, 40, "src/tax.js", new);
    let impact = ask(json!({"paths": ["src/tax.js"], "level": "symbol"}));
    assert_eq!(
        named(&impact["changedSymbols"]),
        [
            "src/tax.js RATE value",
            "src/tax.js tax function",
            "src/tax.js due function"
        ]
    );
}

#[test]
fn f43_without_a_changed_definition_it_stays_file() {
    let rig = shop();
    let file = |params: Value| {
        let impact = at(&rig, params);
        assert_eq!(impact["level"], "file", "{impact}");
        assert_eq!(impact["start"]["symbol"], Value::Null);
        assert_eq!(impact["changedSymbols"], json!([]));
        impact
    };
    // Nobody changed it.
    let asked = json!({"paths": ["src/ledger.js"], "level": "symbol"});
    let impact = file(asked.clone());
    assert_eq!(impact["noDefinitions"], Value::Null);
    // A line outside every definition.
    let note = LEDGER.replace("integer cents.", "integer cents, never floats.");
    turn(&rig, 10, "src/ledger.js", &note);
    assert_eq!(file(asked)["noDefinitions"], Value::Null);
    // A file with no definition at all says so.
    turn(&rig, 20, "src/cli.js", "console.log(1);\n");
    let bare = file(json!({"paths": ["src/cli.js"], "level": "symbol"}));
    assert_eq!(bare["noDefinitions"], json!(true));
    // The side panel of the map asks for no symbols, and its answer has none.
    let panel = rig.call(
        "flow.node",
        json!({"node": "f:src/ledger.js"}),
        T0 + 60 * MIN,
    );
    assert_eq!(panel["impact"]["level"], "file");
    assert_eq!(panel["impact"]["changedSymbols"], Value::Null);
}

/// Another program wrote the file while the session worked: Changes lists it for the session, with
/// nobody's name (section 18), and so does the start.
#[test]
fn f43_a_change_nobody_reported_counts_in_its_window() {
    let rig = shop();
    // What the file was before, as LEMON stores a file at its first sight.
    let store = |text: &str, origin: &str| {
        let hash = lemonade_host::domain::digest(text.as_bytes());
        rig.sql(
            "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
            rusqlite::params![hash, text.as_bytes()],
        );
        rig.sql("UPDATE meta SET value=value+1 WHERE key='seq'", []);
        rig.sql(
            "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin)
             SELECT ?1, '', 'src/ledger.js', value, NULL, ?2, ?3 FROM meta WHERE key='seq'",
            rusqlite::params![rig.ws, hash, origin],
        );
    };
    store(LEDGER, "baseline");
    rig.prompt("s1", T0 + 10 * MIN, "Look around");
    rig.command("s1", T0 + 11 * MIN, "ls", false, "src");
    let after = LEDGER
        .replace("  return rows.length;", "  return rows.length || 0;")
        .replace("    this.check(row);\n", "");
    rig.put("src/ledger.js", &after);
    store(&after, "outside");
    rig.command("s1", T0 + 12 * MIN, "ls", false, "src");
    let session = rig.number("SELECT max(session) FROM events", []);
    let impact = at(
        &rig,
        json!({"paths": ["src/ledger.js"], "level": "symbol", "scope": {"session": session}}),
    );
    assert_eq!(
        named(&impact["changedSymbols"]),
        ["src/ledger.js count function", "src/ledger.js Ledger class"]
    );
    // No episode changed it, and without a scope it is an episode's change.
    let impact = at(&rig, json!({"paths": ["src/ledger.js"]}));
    assert_eq!(impact["changedSymbols"], json!([]));
}

/// A helper that is not exported reaches what uses it in its own file, and goes out from there.
#[test]
fn f43_a_helper_goes_out_through_its_own_file() {
    let rig = shop();
    let cents = LEDGER.replace("Math.round(n * 100)", "Math.floor(n * 100)");
    turn(&rig, 10, "src/ledger.js", &cents);
    let impact = at(&rig, json!({"paths": ["src/ledger.js"], "level": "symbol"}));
    assert_eq!(impact["start"]["symbol"], "cents");
    let own: Vec<&Value> = impact["chain"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["path"] == "src/ledger.js")
        .map(|c| &c["symbol"])
        .collect();
    assert_eq!(own, ["cents", "total"]);
    assert_eq!(paths(&impact["files"]), ["src/report.js", "src/cli.js"]);

    // Used where the file itself runs: whatever imports the file runs it.
    let start = |path: &str, symbol: &str| {
        let params = json!({"paths": [path], "symbols": [symbol]});
        at(&rig, params)
    };
    rig.put(
        "src/setup.js",
        "function prepare() {\n  return 1;\n}\n\nprepare();\n",
    );
    rig.put("src/main.js", "import \"./setup.js\";\n");
    rig.put(
        "py/setup.py",
        "def prepare():\n    return 1\n\n\nprepare()\n",
    );
    rig.put("py/main.py", "import setup\n");
    // Used in what the file exports as its default, and exported under another name.
    rig.put(
        "src/table.js",
        "const width = 80;\n\nfunction pad(n) {\n  return n + 1;\n}\n\nexport default {\n  width,\n  pad,\n};\n\nfunction row() {\n  return 1;\n}\nexport { row as line };\n",
    );
    rig.put(
        "src/print.js",
        "import table, { line } from \"./table.js\";\n\nexport function print() {\n  return table.pad(1);\n}\n\nexport function rule() {\n  return line();\n}\n",
    );
    rig.put(
        "src/first.js",
        "export default function first() {\n  return 1;\n}\n",
    );
    rig.put(
        "src/second.js",
        "import one from \"./first.js\";\n\nexport function second() {\n  return one();\n}\n",
    );
    rig.refresh(T0 + 50 * MIN);
    for (path, symbol, reached) in [
        ("src/setup.js", "prepare", "src/main.js"),
        ("py/setup.py", "prepare", "py/main.py"),
        ("src/table.js", "width", "src/print.js"),
        ("src/table.js", "pad", "src/print.js"),
        ("src/table.js", "row", "src/print.js"),
        ("src/first.js", "first", "src/second.js"),
    ] {
        let impact = start(path, symbol);
        assert_eq!(paths(&impact["files"]), [reached], "{path} {symbol}");
        assert_eq!(impact["start"]["symbol"], symbol);
        assert_eq!(impact["alsoStarts"], Value::Null, "{path} {symbol}");
    }
    // It is the changed symbol that the sentences name, whatever the importers call it.
    let how = &start("src/first.js", "first")["chain"][1]["how"];
    assert_eq!(how["text"], "second() calls first");
}

/// More than a hundred: the walk starts at all of them, and the answer lists a hundred.
#[test]
fn f43_the_list_is_cut_and_the_walk_is_not() {
    let rig = shop();
    let many: String = (0..120)
        .map(|i| format!("export function f{i}() {{\n  return {i};\n}}\n"))
        .collect();
    turn(&rig, 10, "src/many.js", &many);
    rig.put(
        "src/last.js",
        "import { f119 } from \"./many.js\";\n\nexport const last = f119();\n",
    );
    rig.refresh(T0 + 50 * MIN);
    let impact = at(&rig, json!({"paths": ["src/many.js"], "level": "symbol"}));
    assert_eq!(impact["changedSymbols"].as_array().unwrap().len(), 100);
    assert_eq!(impact["changedTotal"], 120);
    assert_eq!(impact["alsoStarts"].as_array().unwrap().len(), 119);
    assert_eq!(paths(&impact["files"]), ["src/last.js"]);
}
