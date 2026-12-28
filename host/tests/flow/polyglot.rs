//! F12: the polyglot fixture (a Python package with a src layout, a Rust workspace of two
//! crates, a Go workspace of two modules, a TypeScript package with paths, a Python backend whose
//! files import each other by name, a Vite application with project references), indexed, equals
//! its hand-written `expected.json`. F17: its Python package against CPython `ast` and
//! `importlib.util.find_spec`. F18: its Go modules against `expected.json` and, when `go` is on
//! PATH, against `go list -json ./...`.
#[path = "layouts.rs"]
mod layouts;

use crate::support::*;
use lemonade_host::flow::{
    model::{Dest, Graph},
    scan::Kind,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    process::{Command, Stdio},
};

/// The fixture indexed through the library.
fn indexed(rig: &Rig) -> Graph {
    (*rig.indexed().graph).clone()
}

fn target(dest: &Dest) -> String {
    match dest {
        Dest::File(p) => format!("f:{p}"),
        Dest::Module(d) => format!("m:{d}/"),
        Dest::External(x) => format!("x:{x}"),
        Dest::Asset(p) => format!("a:{p}"),
    }
}

/// `(from, to)` of every file edge whose importer starts with `prefix`.
fn file_edges(g: &Graph, prefix: &str) -> BTreeSet<(String, String)> {
    g.edges
        .iter()
        .filter(|e| e.from.starts_with(prefix))
        .map(|e| (e.from.clone(), target(&e.to)))
        .collect()
}

#[test]
fn f12_polyglot_graph_equals_expected_json() {
    let want = expected("polyglot");
    let rig = Rig::fixture("polyglot");
    let g = indexed(&rig);

    let files: BTreeMap<String, bool> =
        g.files.values().map(|f| (f.path.clone(), f.test)).collect();
    let want_files: BTreeMap<String, bool> = serde_json::from_value(want["files"].clone()).unwrap();
    assert_eq!(files, want_files, "files and the tests among them");

    let mut edges: Vec<Value> = g
        .edges
        .iter()
        .map(|e| json!({"from": e.from, "to": target(&e.to), "kinds": Kind::list(e.kinds), "typeOnly": e.type_only}))
        .collect();
    let mut want_edges = want["edges"].as_array().unwrap().clone();
    let key = |v: &Value| (v["from"].to_string(), v["to"].to_string());
    edges.sort_by_key(key);
    want_edges.sort_by_key(key);
    assert_eq!(edges, want_edges, "edges");
    assert!(
        g.edges.iter().all(|e| !e.cfg),
        "no edge of the fixture has a cfg"
    );

    let not_drawn: BTreeMap<String, Vec<String>> = g
        .files
        .values()
        .filter(|f| !f.unresolved.is_empty())
        .map(|f| {
            let specs = f.unresolved.iter().map(|(_, s)| s.clone()).collect();
            (f.path.clone(), specs)
        })
        .collect();
    let want_not_drawn: BTreeMap<String, Vec<String>> =
        serde_json::from_value(want["notDrawn"].clone()).unwrap();
    assert_eq!(not_drawn, want_not_drawn, "imports not drawn");

    let entries: BTreeMap<String, String> = g
        .entries
        .iter()
        .map(|(p, e)| (p.clone(), e.reason.clone()))
        .collect();
    let want_entries: BTreeMap<String, String> =
        serde_json::from_value(want["entries"].clone()).unwrap();
    assert_eq!(entries, want_entries, "entry points and reasons");

    let modules: BTreeMap<String, Value> = g
        .modules
        .iter()
        .map(|(d, m)| (d.clone(), json!({"files": m.files, "tests": m.tests})))
        .collect();
    let want_modules: BTreeMap<String, Value> =
        serde_json::from_value(want["modules"].clone()).unwrap();
    assert_eq!(modules, want_modules, "modules");

    // The same through flow.graph: the folder boxes and the entry points.
    let shown = rig.graph(json!({"level": "folder"}), T0);
    let folders: Vec<String> = shown["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["level"] == "folder")
        .map(|n| n["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(folders, strings(&want["folders"]), "folders");
    assert_eq!(
        strings(&shown["entries"]),
        want_entries.keys().cloned().collect::<Vec<_>>()
    );
}

/// The oracle of F17. Top-level names go through `importlib.util.find_spec`; a dotted name goes
/// through `importlib.machinery.PathFinder.find_spec` with its parent's search locations and the
/// parent registered as an empty module, which is what `find_spec` does after importing the
/// parent, so that no code of the fixture runs.
const PYTHON_ORACLE: &str = r#"
import ast, importlib.machinery, importlib.util, json, os, sys, types

root = os.path.realpath(sys.argv[1])
roots = [os.path.normpath(os.path.join(root, r)) for r in sys.argv[2].split(",")]
files = sys.argv[3:]
sys.path[:0] = roots
std = set(sys.stdlib_module_names)

def inside(path):
    return path is not None and os.path.realpath(path).startswith(root + os.sep)

def rel(path):
    return os.path.relpath(os.path.realpath(path), root).replace(os.sep, "/")

def spec_of(name):
    parts = name.split(".")
    spec = importlib.util.find_spec(parts[0])
    for i in range(1, len(parts)):
        if spec is None or spec.submodule_search_locations is None:
            return None
        # The parent as an import leaves it in sys.modules, without running its code.
        parent = ".".join(parts[:i])
        if parent not in sys.modules:
            stub = types.ModuleType(parent)
            stub.__path__ = list(spec.submodule_search_locations)
            stub.__spec__ = spec
            sys.modules[parent] = stub
        spec = importlib.machinery.PathFinder.find_spec(
            ".".join(parts[: i + 1]), list(spec.submodule_search_locations))
    return spec

def local(name):
    top = name.split(".")[0]
    if top in std:
        return None
    first = importlib.util.find_spec(top)
    if first is None:
        return None
    places = [first.origin] + list(first.submodule_search_locations or [])
    if not any(inside(p) for p in places if p):
        return None
    return spec_of(name)

def node(name):
    top = name.split(".")[0]
    if top in std:
        return "x:std:" + top
    spec = local(name)
    if spec is None:
        return "x:py:" + top
    if spec.origin and spec.origin not in ("namespace", "built-in") and inside(spec.origin):
        return "f:" + rel(spec.origin)
    locations = [p for p in (spec.submodule_search_locations or []) if inside(p)]
    return "m:" + rel(locations[0]) + "/"

def package_of(path):
    full = os.path.normpath(os.path.join(root, path))
    for r in roots:
        if full.startswith(r + os.sep):
            parts = os.path.relpath(full, r).replace(os.sep, "/").split("/")
            return ".".join(parts[:-1])
    return ""

edges = set()
for path in files:
    tree = ast.parse(open(os.path.join(root, path), encoding="utf-8").read())
    package = package_of(path)
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                edges.add((path, node(a.name)))
        elif isinstance(n, ast.ImportFrom):
            base = importlib.util.resolve_name("." * n.level + (n.module or ""), package) if n.level else n.module
            for a in n.names:
                sub = base + "." + a.name
                if a.name != "*" and local(sub) is not None:
                    edges.add((path, node(sub)))
                else:
                    edges.add((path, node(base)))
print(json.dumps(sorted(edges)))
"#;

#[test]
fn f17_python_edges_equal_cpython_find_spec() {
    let want = expected("polyglot");
    let rig = Rig::fixture("polyglot");
    let g = indexed(&rig);
    let py: Vec<String> = g
        .files
        .keys()
        .filter(|p| p.starts_with("py/") && p.ends_with(".py"))
        .cloned()
        .collect();
    assert!(py.len() >= 9, "the fixture's Python files: {py:?}");
    let roots: Vec<String> = serde_json::from_value(want["python"]["roots"].clone()).unwrap();
    let python = if cfg!(windows) { "python" } else { "python3" };
    let out = Command::new(python)
        .arg("-I")
        .arg("-B")
        .arg("-c")
        .arg(PYTHON_ORACLE)
        .arg(&rig.root)
        .arg(roots.join(","))
        .args(&py)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .stderr(Stdio::inherit())
        .output()
        .expect("CPython runs");
    assert!(out.status.success(), "the oracle failed");
    let oracle: Vec<(String, String)> = serde_json::from_slice(&out.stdout).unwrap();
    let oracle: BTreeSet<(String, String)> = oracle.into_iter().collect();
    assert_eq!(file_edges(&g, "py/"), oracle);
}

/// The Go imports of the index as `go list` names them: import path → imports, test files out.
fn go_imports(g: &Graph, modules: &BTreeMap<String, String>) -> BTreeMap<String, Vec<String>> {
    let import_path = |dir: &str| -> String {
        let (root, path) = modules
            .iter()
            .filter(|(root, _)| dir == root.as_str() || dir.starts_with(&format!("{root}/")))
            .max_by_key(|(root, _)| root.len())
            .unwrap_or_else(|| panic!("no module holds {dir}"));
        format!("{path}{}", &dir[root.len()..])
    };
    let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for f in g
        .files
        .values()
        .filter(|f| f.path.ends_with(".go") && !f.test)
    {
        out.entry(import_path(&f.module)).or_default();
    }
    for e in &g.edges {
        let Some(f) = g.files.get(&e.from) else {
            continue;
        };
        if !e.from.ends_with(".go") || f.test {
            continue;
        }
        let to = match &e.to {
            Dest::Module(d) => import_path(d),
            Dest::External(x) => x
                .strip_prefix("std:")
                .or_else(|| x.strip_prefix("go:"))
                .unwrap()
                .to_owned(),
            other => panic!("a Go edge to {other:?}"),
        };
        out.entry(import_path(&f.module)).or_default().insert(to);
    }
    out.into_iter()
        .map(|(k, v)| (k, v.into_iter().collect()))
        .collect()
}

fn go_on_path() -> bool {
    Command::new("go")
        .arg("version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

#[test]
fn f18_go_imports_equal_expected_json_and_go_list() {
    let want = expected("polyglot");
    let rig = Rig::fixture("polyglot");
    let g = indexed(&rig);
    let modules: BTreeMap<String, String> =
        serde_json::from_value(want["go"]["modules"].clone()).unwrap();
    let ours = go_imports(&g, &modules);
    let expected_imports: BTreeMap<String, Vec<String>> =
        serde_json::from_value(want["go"]["imports"].clone()).unwrap();
    assert_eq!(ours, expected_imports, "against expected.json");

    // The go list half runs only where go is installed.
    if !go_on_path() {
        println!("F18: go is not on PATH; the go list comparison runs where it is");
        return;
    }
    let cache = rig.dir.path().join("go-cache");
    let mut listed: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for dir in modules.keys() {
        let out = Command::new("go")
            .args(["list", "-json", "./..."])
            .current_dir(rig.root.join(dir))
            .env("GOWORK", rig.root.join("go/go.work"))
            .env("GOFLAGS", "")
            .env("GOPROXY", "off")
            .env("GOTOOLCHAIN", "local")
            .env("GOCACHE", cache.join("build"))
            .env("GOPATH", cache.join("path"))
            .env("GOMODCACHE", cache.join("mod"))
            .stderr(Stdio::inherit())
            .output()
            .unwrap();
        assert!(out.status.success(), "go list in {dir}");
        let text = String::from_utf8(out.stdout).unwrap();
        for package in serde_json::Deserializer::from_str(&text).into_iter::<Value>() {
            let package = package.unwrap();
            let imports: Vec<String> = package["Imports"]
                .as_array()
                .map(|a| a.iter().map(|v| v.as_str().unwrap().to_owned()).collect())
                .unwrap_or_default();
            listed.insert(package["ImportPath"].as_str().unwrap().to_owned(), imports);
        }
    }
    assert_eq!(ours, listed, "against go list");
}
