//! F19: a generated workspace of 10 000 source files, indexed, then 50 files changed (edits,
//! one added, one removed, one `tsconfig.json`); the refreshed graph equals a cold index of the
//! changed tree. F20: a refresh with nothing changed reads no file, keeps the revision and bumps
//! no `seq`. The refresh times of 1, 10 and 100 changed files are printed (section 12 budgets).
use crate::support::*;
use lemonade_host::flow::{index::Index, model::Graph, store::Store};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Instant};

const MODULES: usize = 198;
const PER_MODULE: usize = 50;

fn write(root: &Path, path: &str, text: &str) {
    let full = root.join(path);
    fs::create_dir_all(full.parent().unwrap()).unwrap();
    fs::write(full, text).unwrap();
}

fn source(k: usize, j: usize, extra: &str) -> String {
    let u = j % 50;
    let prev = if k > 0 {
        format!(
            "import {{ v as prev }} from \"../m{:03}/f{j:03}\";\n",
            k - 1
        )
    } else {
        "const prev = 0;\n".to_owned()
    };
    format!(
        "import {{ u{u} }} from \"@lib/u{u}\";\n{prev}{extra}\nexport const v = u{u}() + prev;\n\nexport function f{k}_{j}() {{\n  return v;\n}}\n"
    )
}

/// 10 000 source files: `lib/` and `lib2/` of 50 each, `src/main.ts`, and 198 modules of 50 files
/// but the last, of 49.
fn generate(root: &Path) -> usize {
    let mut files: Vec<(String, String)> = Vec::new();
    let mut add = |path: String, text: String| files.push((path, text));
    for u in 0..50 {
        add(
            format!("lib/u{u}.ts"),
            format!("export function u{u}() {{\n  return {u};\n}}\n"),
        );
        add(
            format!("lib2/u{u}.ts"),
            format!("export function u{u}() {{\n  return -{u};\n}}\n"),
        );
    }
    add(
        "src/main.ts".to_owned(),
        "import { v } from \"./m197/f000\";\n\nconsole.log(v);\n".to_owned(),
    );
    for k in 0..MODULES {
        let count = if k == MODULES - 1 {
            PER_MODULE - 1
        } else {
            PER_MODULE
        };
        for j in 0..count {
            add(format!("src/m{k:03}/f{j:03}.ts"), source(k, j, ""));
        }
    }
    let sources = files.len();
    files.push((
        "package.json".to_owned(),
        r#"{"name": "gen", "bin": {"gen": "src/main.ts"}}"#.to_owned(),
    ));
    files.push((
        "tsconfig.json".to_owned(),
        r#"{"compilerOptions": {"baseUrl": ".", "paths": {"@lib/*": ["lib/*"]}}}"#.to_owned(),
    ));
    put_all(root, &files);
    sources
}

/// The parts of a graph that must not depend on how it was reached.
fn digest(g: &Graph) -> Vec<String> {
    vec![
        format!("{:?}", g.files),
        format!("{:?}", g.modules),
        format!("{:?}", g.folders),
        format!("{:?}", g.edges),
        format!("{:?}", g.entries),
        format!("{:?}", g.commands),
        format!("{:?}", g.clusters),
        format!("{:?}", g.others),
        format!(
            "{:?} {} {}",
            g.excluded_patterns, g.excluded_files, g.total_sources
        ),
    ]
}

/// A `flow.graph` without the fields that name when and in which revision it was read.
fn shown(rig: &Rig, flow: &lemonade_host::flow::Flow, level: &str, now: i64) -> Value {
    let mut g = lemonade_host::flow::call_method(
        flow,
        &rig.journal,
        "flow.graph",
        &json!({"workspace": rig.ws, "level": level, "external": true}),
        now,
    )
    .unwrap();
    for key in ["revision", "read", "indexing"] {
        g.as_object_mut().unwrap().remove(key);
    }
    g
}

#[test]
fn f19_refresh_after_50_changes_equals_a_cold_index() {
    let rig = Rig::empty();
    assert_eq!(generate(&rig.root), 10_000);
    let started = Instant::now();
    let mut index = rig.indexed();
    println!(
        "F19 cold index of 10 000 files: {} ms",
        started.elapsed().as_millis()
    );
    assert_eq!(index.graph.total_sources, 10_000);
    let reads_before = index.reads;
    rig.refresh(T0);

    // 47 edits that change edges, one added file, one removed file, the tsconfig paths.
    for i in 0..47 {
        let k = 10 + i;
        let extra = if i == 0 {
            "import { added } from \"../m005/added\";\n".to_owned()
        } else {
            format!("import {{ v as skip }} from \"../m{:03}/f001\";\n", k - 2)
        };
        write(
            &rig.root,
            &format!("src/m{k:03}/f001.ts"),
            &source(k, 1, &extra),
        );
    }
    write(
        &rig.root,
        "src/m005/added.ts",
        "import { u1 } from \"@lib/u1\";\n\nexport const added = u1();\n",
    );
    fs::remove_file(rig.root.join("src/m100/f002.ts")).unwrap();
    write(
        &rig.root,
        "tsconfig.json",
        r#"{"compilerOptions": {"baseUrl": ".", "paths": {"@lib/*": ["lib2/*"]}}}"#,
    );
    let started = Instant::now();
    let outcome = index.refresh(&Store::none(), T0 + 1, None);
    println!(
        "F19 refresh of 50 changed files: {} ms",
        started.elapsed().as_millis()
    );
    assert!(outcome.revision_changed);
    assert_eq!(outcome.changed, 50);
    assert_eq!(
        index.reads - reads_before,
        49,
        "the 48 changed sources and the tsconfig, nothing else"
    );

    let fresh = rig.indexed();
    assert_eq!(digest(&index.graph), digest(&fresh.graph));
    // The tsconfig change moved every @lib edge to lib2.
    assert!(
        index
            .graph
            .edges
            .iter()
            .any(|e| e.from == "src/m000/f000.ts" && format!("{:?}", e.to).contains("lib2/u0.ts"))
    );
    assert!(!index.graph.files.contains_key("src/m100/f002.ts"));
    assert!(index.graph.files.contains_key("src/m005/added.ts"));

    // The same through flow.graph: the host that knew the folder before the changes and a new one.
    let other_state = rig.dir.path().join("other-state");
    fs::create_dir_all(&other_state).unwrap();
    let fresh_flow = listed_flow(&other_state);
    rig.refresh(T0 + 2);
    lemonade_host::flow::call_method(
        &fresh_flow,
        &rig.journal,
        "flow.refresh",
        &json!({"workspace": rig.ws}),
        T0 + 2,
    )
    .unwrap();
    for level in ["module", "file"] {
        assert_eq!(
            shown(&rig, &rig.flow, level, T0 + 3),
            shown(&rig, &fresh_flow, level, T0 + 3),
            "{level}"
        );
    }
}

#[test]
fn f20_a_refresh_with_nothing_changed_reads_nothing_and_bumps_nothing() {
    let rig = Rig::empty();
    generate(&rig.root);
    let mut index = rig.indexed();
    let (reads, revision) = (index.reads, index.revision);
    let started = Instant::now();
    let outcome = index.refresh(&Store::none(), T0 + 10_000, None);
    println!(
        "F20 refresh with nothing changed: {} ms",
        started.elapsed().as_millis()
    );
    assert_eq!(index.reads, reads, "no file re-read");
    assert_eq!(outcome.changed, 0);
    assert!(!outcome.revision_changed);
    assert_eq!(index.revision, revision);

    // Through the methods: the first refresh bumps seq once, the next ones never.
    let before = rig.seq();
    let first = rig.refresh(T0);
    let after_first = rig.seq();
    assert!(after_first > before, "a new revision bumps seq");
    for i in 1..=3 {
        let again = rig.refresh(T0 + i * 10_000);
        assert_eq!(again["changed"], 0);
        assert_eq!(again["revision"], first["revision"]);
        assert_eq!(rig.seq(), after_first, "no seq bump without a change");
    }
    let status = rig.call("flow.status", json!({}), T0 + 50_000);
    assert_eq!(status["revision"], first["revision"]);
    assert_eq!(status["files"], 10_000);
    assert_eq!(status["indexing"], Value::Null);
}

#[test]
fn f19_refresh_of_1_10_and_100_changed_files() {
    let rig = Rig::empty();
    generate(&rig.root);
    let store_dir = rig.dir.path().join("store");
    fs::create_dir_all(&store_dir).unwrap();
    let store = Store::open(&store_dir);
    let started = Instant::now();
    let mut index = rig.index();
    index.refresh(&store, T0, None);
    let cold_ms = started.elapsed().as_millis();
    println!("F21 cold index of 10 000 files: {cold_ms} ms");
    let mut round = 0;
    for count in [1usize, 10, 100] {
        round += 1;
        for i in 0..count {
            let k = 20 + i;
            let extra = format!("// round {round}, {}\n", "x".repeat(round));
            write(
                &rig.root,
                &format!("src/m{k:03}/f003.ts"),
                &source(k, 3, &extra),
            );
        }
        let started = Instant::now();
        let outcome = index.refresh(&store, T0 + round as i64, None);
        let ms = started.elapsed().as_millis();
        println!("F21 refresh of {count} changed files: {ms} ms");
        assert_eq!(outcome.changed, count);
        if !cfg!(debug_assertions) {
            assert!(ms < 2_000, "refresh of {count} files took {ms} ms");
        }
    }
    if !cfg!(debug_assertions) {
        assert!(cold_ms < 15_000, "cold index took {cold_ms} ms");
    }
    // A host that starts again loads the scans from the store: it reads no source file, only the
    // two configuration files, which the store does not keep.
    let mut again = listed(Index::load(&rig.ws, &rig.root, &store));
    let reads = again.reads;
    let outcome = again.refresh(&store, T0 + 10, None);
    assert_eq!(outcome.changed, 0);
    assert_eq!(again.reads - reads, 2);
    assert!(!outcome.revision_changed);
    assert_eq!(digest(&again.graph), digest(&index.graph));

    // Through the methods, as the map sees a change: flow.refresh, then flow.graph at the top
    // level and at file level.
    let started = Instant::now();
    rig.refresh(T0 + 20);
    let cold_ms = started.elapsed().as_millis();
    println!("F21 cold index through flow.refresh: {cold_ms} ms");
    for count in [1usize, 10, 100] {
        round += 1;
        for i in 0..count {
            let k = 20 + i;
            let extra = format!("// round {round}, {}\n", "x".repeat(round));
            write(
                &rig.root,
                &format!("src/m{k:03}/f004.ts"),
                &source(k, 4, &extra),
            );
        }
        let now = T0 + 20 + round as i64;
        let started = Instant::now();
        let refreshed = rig.call("flow.refresh", json!({}), now);
        let top = rig.call("flow.graph", json!({"level": "cluster"}), now);
        let ms = started.elapsed().as_millis();
        let started = Instant::now();
        let files = rig.call("flow.graph", json!({"level": "file"}), now);
        let file_ms = started.elapsed().as_millis();
        println!(
            "F21 flow.refresh and flow.graph after {count} changed files: {ms} ms (file level: {file_ms} ms more)"
        );
        assert_eq!(refreshed["changed"], count);
        assert_eq!(top["revision"], refreshed["revision"]);
        assert_eq!(files["revision"], refreshed["revision"]);
        if !cfg!(debug_assertions) {
            assert!(ms < 2_000, "{count} files: {ms} ms");
            assert!(
                ms + file_ms < 2_000,
                "{count} files at file level: {} ms",
                ms + file_ms
            );
        }
    }
    if !cfg!(debug_assertions) {
        assert!(
            cold_ms < 15_000,
            "cold index through flow.refresh took {cold_ms} ms"
        );
    }
}
