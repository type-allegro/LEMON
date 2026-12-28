//! F30: the layouts people really have (`fixtures/layouts.json`). Each is a small workspace with every
//! arrow the language itself resolves, written by hand before LEMON's answer was looked at, and the
//! imports that stay out: those are counted on their file (`n imports not drawn`), never taken for
//! an outside package. `tests/ext/flow-oracle.test.mjs` holds the same table against tsc, Node and
//! CPython (F31).
use crate::support::*;
use lemonade_host::flow::{
    index::Index,
    model::{Dest, Graph},
    store::Store,
};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
};

#[derive(Deserialize)]
struct Table {
    layouts: Vec<Layout>,
}

#[derive(Deserialize)]
struct Layout {
    name: String,
    group: String,
    files: BTreeMap<String, String>,
    /// `importer -> target`: a file, or a folder ending in `/` (Go packages, namespace folders).
    arrows: BTreeSet<String>,
    /// `file: specifier` of every import that is not drawn.
    out: BTreeSet<String>,
}

fn refreshed(index: &mut Index) -> Graph {
    index.refresh(&Store::none(), T0, None);
    (*index.graph).clone()
}

fn arrows(g: &Graph) -> BTreeSet<String> {
    g.edges
        .iter()
        .filter_map(|e| {
            let to = match &e.to {
                Dest::File(p) | Dest::Asset(p) => p.clone(),
                Dest::Module(d) => format!("{d}/"),
                Dest::External(_) => return None,
            };
            Some(format!("{} -> {to}", e.from))
        })
        .collect()
}

fn not_drawn(g: &Graph) -> BTreeSet<String> {
    g.files
        .values()
        .flat_map(|f| f.unresolved.iter().map(|(_, s)| format!("{}: {s}", f.path)))
        .collect()
}

fn check(group: &str) {
    let text = fs::read_to_string(fixtures().join("layouts.json")).unwrap();
    let table: Table = serde_json::from_str(&text).unwrap();
    let mut failed: BTreeMap<String, String> = BTreeMap::new();
    let mut seen = 0;
    for l in table.layouts.into_iter().filter(|l| l.group == group) {
        seen += 1;
        let files: Vec<(&str, &str)> = l
            .files
            .iter()
            .map(|(p, t)| (p.as_str(), t.as_str()))
            .collect();
        let rig = Rig::new(&files);
        let g = refreshed(&mut rig.index());
        let (got, out) = (arrows(&g), not_drawn(&g));
        if got != l.arrows || out != l.out {
            failed.insert(
                l.name,
                format!(
                    "missing {:?}, wrong {:?}, not counted {:?}, counted wrongly {:?}",
                    l.arrows.difference(&got).collect::<Vec<_>>(),
                    got.difference(&l.arrows).collect::<Vec<_>>(),
                    l.out.difference(&out).collect::<Vec<_>>(),
                    out.difference(&l.out).collect::<Vec<_>>(),
                ),
            );
        }
    }
    assert!(seen > 0, "no layout of {group}");
    assert!(failed.is_empty(), "{failed:#?}");
}

#[test]
fn f30_python_layouts() {
    check("python");
}

#[test]
fn f30_typescript_and_javascript_layouts() {
    check("script");
}

#[test]
fn f30_rust_and_go_layouts() {
    check("rust-go");
}

/// F19 for what one file's contents say about another file's imports: a main guard, a neighbour
/// imported by name, a file that a project's program reaches. After each edit the refreshed graph
/// equals a cold one.
#[test]
fn f30_an_edit_that_moves_other_files_imports() {
    let rig = Rig::new(&[
        ("jobs/run.py", "import queue\n"),
        ("jobs/queue.py", ""),
        ("jobs/sub/x.py", "import queue\n"),
        (
            "tsconfig.json",
            r#"{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }"#,
        ),
        (
            "tsconfig.app.json",
            r#"{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } }, "files": ["src/main.ts"] }"#,
        ),
        ("src/main.ts", ""),
        ("src/a.ts", "import \"@/b\";\n"),
        ("src/b.ts", ""),
    ]);
    let mut index = rig.index();
    let before = refreshed(&mut index);
    assert_eq!(arrows(&before), BTreeSet::new());
    for (path, text, gained) in [
        (
            "jobs/run.py",
            "import queue\nif __name__ == \"__main__\":\n    pass\n",
            &[
                "jobs/run.py -> jobs/queue.py",
                "jobs/sub/x.py -> jobs/queue.py",
            ][..],
        ),
        (
            "src/main.ts",
            "import \"./a\";\n",
            &["src/main.ts -> src/a.ts", "src/a.ts -> src/b.ts"][..],
        ),
        // A file that imports its own name wraps the package of that name.
        ("jobs/queue.py", "import queue\n", &[][..]),
    ] {
        let old = arrows(&refreshed(&mut index));
        rig.put(path, text);
        let warm = refreshed(&mut index);
        let cold = refreshed(&mut rig.index());
        assert_eq!(arrows(&warm), arrows(&cold), "{path}");
        assert_eq!(not_drawn(&warm), not_drawn(&cold), "{path}");
        let new: BTreeSet<String> = arrows(&warm).difference(&old).cloned().collect();
        let want: BTreeSet<String> = gained.iter().map(|s| (*s).to_owned()).collect();
        assert_eq!(new, want, "{path}");
    }
    assert!(!arrows(&refreshed(&mut index)).contains("jobs/run.py -> jobs/queue.py"));
}

/// `setup.py` is a source file and a manifest: its scripts are entry points and its requirements
/// are declared.
#[test]
fn f30_setup_py_is_read_as_a_manifest_too() {
    let rig = Rig::new(&[
        (
            "setup.py",
            "from setuptools import setup\nsetup(install_requires=[\"billing>=1\"], entry_points={\"console_scripts\": [\"shop = shop.cli:main\"]})\n",
        ),
        ("shop/__init__.py", ""),
        ("shop/cli.py", "import billing\n"),
        ("old/billing.py", ""),
    ]);
    let g = refreshed(&mut rig.index());
    assert_eq!(g.entries["shop/cli.py"].reason, "script shop in setup.py");
    assert_eq!(not_drawn(&g), BTreeSet::new());
}
