//! F26: a generated workspace of 10 412 source files in 40 top-level folders, 41 220 files under
//! `node_modules` and `dist` and a `lemon.map.exclude` glob; at cluster level the clusters of
//! section 12.6, the excluded counts, and a cluster that opens by itself where an agent edits.
use crate::support::*;
use serde_json::{Value, json};
use std::fs;

/// `(folder, source files)`: 30 folders above 40 files, 10 below; 10 412 files in all.
fn folders() -> Vec<(String, usize)> {
    let mut out = Vec::new();
    for i in 0..30 {
        let n = match i {
            0 => 352,
            1..=23 => 350,
            _ => 300,
        };
        out.push((format!("big{i:02}"), n));
    }
    for i in 0..10 {
        out.push((format!("small{i:02}"), 21));
    }
    out
}

fn write(root: &std::path::Path, path: &str, text: &str) {
    let full = root.join(path);
    fs::create_dir_all(full.parent().unwrap()).unwrap();
    fs::write(full, text).unwrap();
}

fn generate(rig: &Rig) {
    let list = folders();
    let mut files: Vec<(String, String)> = Vec::new();
    for (k, (folder, n)) in list.iter().enumerate() {
        for j in 0..*n {
            // big01 holds a nested package root of 50 files: a folder inside a cluster.
            let path = if folder == "big01" && j >= 300 {
                format!("{folder}/plugins/p{j:03}.ts")
            } else {
                format!("{folder}/f{j:03}.ts")
            };
            let text = if j == 0 && k + 1 < list.len() {
                format!(
                    "import {{ v as next }} from \"../{}/f000\";\n\nexport const v = next + {k};\n",
                    list[k + 1].0
                )
            } else {
                format!("export const v = {j};\n")
            };
            files.push((path, text));
        }
    }
    assert_eq!(files.len(), 10_412);
    let mut also = |path: String, text: &str| files.push((path, text.to_owned()));
    also(
        "big01/plugins/package.json".to_owned(),
        r#"{"name": "plugins"}"#,
    );
    // Excluded: 40 000 files under node_modules, 1 220 under dist, 30 by the person's glob.
    for p in 0..400 {
        for f in 0..100 {
            also(
                format!("node_modules/pkg{p:03}/f{f:03}.js"),
                "module.exports = 1;\n",
            );
        }
    }
    for f in 0..1220 {
        also(format!("dist/chunk{f:04}.js"), "export default 1;\n");
    }
    for f in 0..30 {
        also(format!("generated/g{f:02}.ts"), "export const g = 1;\n");
    }
    also(
        ".vscode/settings.json".to_owned(),
        r#"{"lemon.map.exclude": ["generated/**"]}"#,
    );
    put_all(&rig.root, &files);
}

fn clusters(graph: &Value) -> Vec<(String, String, u64)> {
    graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["level"] == "cluster")
        .map(|n| {
            (
                n["id"].as_str().unwrap().to_owned(),
                n["name"].as_str().unwrap().to_owned(),
                n["files"].as_u64().unwrap(),
            )
        })
        .collect()
}

#[test]
fn f26_clusters_excluded_counts_and_a_cluster_that_opens_by_itself() {
    let rig = Rig::empty();
    generate(&rig);
    let g = rig.graph(json!({"level": "cluster"}), T0);
    assert_eq!(g["level"], "cluster");

    let mut want: Vec<(String, String, u64)> = (0..24)
        .map(|i| {
            // big01 counts its package.json too (F38).
            let files = if i < 2 { 352 - i } else { 350 };
            (format!("c:big{i:02}/"), format!("big{i:02}"), files)
        })
        .collect();
    // Six folders of 300 files and ten of 21 join one node, with `.vscode/settings.json`.
    want.push((
        "c:~smaller/".to_owned(),
        "16 smaller folders".to_owned(),
        6 * 300 + 10 * 21 + 1,
    ));
    let mut got = clusters(&g);
    got.sort();
    want.sort();
    assert_eq!(got, want, "24 clusters by file count, the rest in one node");
    assert!(
        node_ids(&g)
            .iter()
            .all(|id| !id.starts_with("c:big01/plugins"))
    );
    assert_eq!(g["clusters"].as_array().unwrap().len(), 25);
    assert!(
        g["clusters"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["opened"].is_null())
    );
    assert_eq!(
        g["excluded"],
        json!({"patterns": ["node_modules", "dist", "generated/**"], "files": 41_250})
    );
    // Closed clusters show no modules; edges between clusters carry their file counts.
    assert!(node_ids(&g).iter().all(|id| !id.starts_with("m:")));
    let between = g["edges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["from"] == "c:big00/" && e["to"] == "c:big01/")
        .expect("an edge between two clusters");
    assert_eq!(between["count"], 1);

    // An agent edits a file of big05: big05 opens by itself and shows its modules.
    let at = T0 + 60_000;
    rig.start("sess-cluster", at - 1_000);
    rig.edit(
        "sess-cluster",
        at,
        "big05/f010.ts",
        "export const v = 10_000;\n",
    );
    let g = rig.call("flow.graph", json!({"level": "cluster"}), at + 2_000);
    let opened: Vec<&Value> = g["clusters"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| !c["opened"].is_null())
        .collect();
    assert_eq!(opened.len(), 1);
    assert_eq!(opened[0]["node"], "c:big05/");
    assert_eq!(opened[0]["opened"]["code"], "flow.cluster.opened.agent");
    assert_eq!(opened[0]["opened"]["text"], "Opened: an agent works here");
    assert_eq!(node(&g, "c:big05/")["open"], true);
    assert_eq!(node(&g, "m:big05/")["parent"], "c:big05/");
    assert_eq!(node(&g, "c:big06/")["open"], false);
    // The person opens another cluster.
    let g = rig.call(
        "flow.graph",
        json!({"level": "cluster", "open": ["c:big07/"]}),
        at + 2_000,
    );
    assert_eq!(node(&g, "c:big07/")["open"], true);
    assert_eq!(node(&g, "m:big07/")["files"], 350);
}

/// F34: above 50 000 source files the graph holds the first 50 000 by path and says how many there
/// are, and so do the side panel of a node and Impact; up to 50 000 none of them says anything.
#[test]
fn f34_more_source_files_than_the_map_reads_are_counted() {
    let rig_of = |count: usize| {
        let rig = Rig::as_shipped().with(&[
            ("a/first.js", "export const first = 1;\n"),
            ("z/last.js", "export const last = 1;\n"),
        ]);
        // git also names files that are not on disk (deleted, not staged): they stand for the rest.
        rig.flow.list_with(
            std::sync::Arc::new(move |_: &std::path::Path| {
                let mut listed = vec!["z/last.js".to_owned(), "a/first.js".to_owned()];
                listed.extend((2..count).map(|i| format!("m/f{i:05}.js")));
                Some(listed)
            }),
            std::time::Duration::from_secs(60),
        );
        rig
    };
    // What `flow.node`, its impact and `flow.impact` say about the first file.
    let said = |rig: &Rig| {
        let node = rig.call("flow.node", json!({"node": "f:a/first.js"}), T0);
        let impact = rig.impact(json!({"paths": ["a/first.js"]}), T0);
        [
            node.get("totalSources").cloned(),
            node["impact"].get("totalSources").cloned(),
            impact.get("totalSources").cloned(),
        ]
    };
    let rig = rig_of(50_001);
    let over = rig.graph(json!({"level": "file"}), T0);
    assert_eq!(over["totalSources"], 50_001);
    let ids = node_ids(&over);
    assert!(ids.contains(&"f:a/first.js".to_owned()), "{ids:?}");
    assert!(!ids.contains(&"f:z/last.js".to_owned()), "{ids:?}");
    let count = Some(json!(50_001));
    assert_eq!(said(&rig), [count.clone(), count.clone(), count]);
    let rig = rig_of(50_000);
    let all = rig.graph(json!({"level": "file"}), T0);
    assert_eq!(all.get("totalSources"), None);
    assert_eq!(said(&rig), [None, None, None]);
    assert!(node_ids(&all).contains(&"f:z/last.js".to_owned()));
}

/// The files of the boxes that stand for themselves, as the client adds them up: an open box's
/// files are those of its parts, and a package is no file of the workspace.
fn drawn_files(graph: &Value) -> u64 {
    let nodes = graph["nodes"].as_array().unwrap();
    nodes
        .iter()
        .filter(|n| n["open"] == false && n["level"] != "external")
        .map(|n| n["files"].as_u64().unwrap())
        .sum()
}

/// How many boxes of a level the graph draws, open ones with them.
fn level_nodes(graph: &Value, level: &str) -> usize {
    let nodes = graph["nodes"].as_array().unwrap();
    nodes.iter().filter(|n| n["level"] == level).count()
}

/// F38: whatever the map draws, its boxes add up to the files of the index: every level, clusters
/// closed, one open, all open, a module open into its files, with packages shown. A closed cluster
/// counts its other files as its open one shows them. The modules are one number as well.
#[test]
fn f38_every_level_adds_up_to_the_files_of_the_index() {
    // Sources, tests and other files in clusters, in small folders, in a package inside a cluster
    // and at the top; an entry point above its cluster, an asset, a package and a folder that holds
    // other files only.
    let sources = |rig: &Rig, folder: &str, count: usize| {
        for i in 0..count {
            write(
                &rig.root,
                &format!("{folder}/part{}/f{i:03}.ts", i % 3),
                &format!("export const v{i} = {i};\n"),
            );
        }
        write(
            &rig.root,
            &format!("{folder}/part0/a.test.ts"),
            "test('a', () => {});\n",
        );
        write(&rig.root, &format!("{folder}/README.md"), "# Folder\n");
        write(&rig.root, &format!("{folder}/part1/data.json"), "{}\n");
    };
    let large = Rig::empty();
    for folder in ["apps/api", "apps/web", "packages/core", "packages/billing"] {
        sources(&large, folder, 110);
    }
    sources(&large, "packages/core/plugins", 45);
    write(
        &large.root,
        "packages/core/plugins/package.json",
        r#"{"name": "plugins"}"#,
    );
    write(
        &large.root,
        "apps/api/package.json",
        r#"{"name": "api", "bin": "./cli.ts"}"#,
    );
    write(
        &large.root,
        "apps/api/cli.ts",
        "import { join } from \"node:path\";\nimport data from \"./part1/data.json\";\n\
         import { v0 } from \"./part0/f000\";\nexport const run = () => join(String(v0), String(data));\n",
    );
    let every_folder_a_cluster = Rig::empty();
    for folder in ["one", "two", "three", "four"] {
        sources(&every_folder_a_cluster, folder, 110);
    }
    sources(&large, "tools", 4);
    write(&large.root, "scripts/run.ts", "export const run = 1;\n");
    for rig in [&large, &every_folder_a_cluster] {
        write(&rig.root, ".github/workflows/ci.yml", "on: push\n");
        write(&rig.root, ".github/CODEOWNERS", "* @team\n");
        write(&rig.root, "README.md", "# Workspace\n");
    }
    let small = Rig::empty();
    sources(&small, "src", 12);
    write(&small.root, "docs/guide.md", "# Guide\n");
    write(&small.root, "package.json", r#"{"name": "small"}"#);

    let mut wrong = Vec::new();
    for (name, rig) in [
        ("large", &large),
        ("every folder a cluster", &every_folder_a_cluster),
        ("small", &small),
    ] {
        let mut files = 0;
        let mut folders = vec![rig.root.clone()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap().map(Result::unwrap) {
                match entry.file_type().unwrap().is_dir() {
                    true if entry.file_name() == ".git" => {}
                    true => folders.push(entry.path()),
                    false => files += 1,
                }
            }
        }
        let closed = rig.graph(json!({"level": "cluster"}), T0);
        let ids: Vec<String> = clusters(&closed).into_iter().map(|(id, _, _)| id).collect();
        assert_eq!(ids.is_empty(), name == "small", "{name}: {ids:?}");
        let mut asked = vec![
            ("closed".to_owned(), json!({"level": "cluster"})),
            ("folders".to_owned(), json!({"level": "folder"})),
            ("modules".to_owned(), json!({"level": "module"})),
            ("files".to_owned(), json!({"level": "file"})),
            (
                "files and packages".to_owned(),
                json!({"level": "file", "external": true}),
            ),
            (
                "all open".to_owned(),
                json!({"level": "cluster", "open": ids}),
            ),
        ];
        for id in &ids {
            asked.push((
                format!("{id} open"),
                json!({"level": "cluster", "open": [id]}),
            ));
        }
        if name == "large" {
            asked.push((
                "a module open".to_owned(),
                json!({"level": "cluster", "open": ["c:apps/", "m:apps/api/part1/"]}),
            ));
        }
        for (what, params) in asked {
            let g = rig.graph(params, T0);
            let drawn = drawn_files(&g);
            if drawn != files || g["totalFiles"] != files {
                wrong.push(format!(
                    "{name}, {what}: {drawn} drawn, {} said, {files} files",
                    g["totalFiles"]
                ));
            }
            // One number of modules, that of the boxes where each module has one.
            let modules = &rig.graph(json!({"level": "module"}), T0);
            if g["totalModules"].is_null() || g["totalModules"] != modules["totalModules"] {
                wrong.push(format!(
                    "{name}, {what}: {} modules, {} at Modules",
                    g["totalModules"], modules["totalModules"]
                ));
            }
            let boxes = level_nodes(&g, "module");
            if g["level"] != "cluster" && g["level"] != "folder" && g["totalModules"] != boxes {
                wrong.push(format!(
                    "{name}, {what}: {boxes} modules drawn, {} said",
                    g["totalModules"]
                ));
            }
            // A cluster says one number, open or closed, on its box and in the list of clusters.
            for id in &ids {
                let of = |g: &Value| node(g, id)["files"].clone();
                if of(&g) != of(&closed) && g["level"] == "cluster" {
                    wrong.push(format!(
                        "{name}, {what}: {id} {} not {}",
                        of(&g),
                        of(&closed)
                    ));
                }
            }
            // Each box stands in a box that is there.
            let all = node_ids(&g);
            for n in g["nodes"].as_array().unwrap() {
                if let Some(parent) = n["parent"]
                    .as_str()
                    .filter(|p| !all.iter().any(|id| id == p))
                {
                    wrong.push(format!(
                        "{name}, {what}: {} stands in {parent}, which is not drawn",
                        n["id"]
                    ));
                }
            }
        }
        let status = rig.call("flow.status", json!({}), T0);
        if status["totalFiles"] != files {
            wrong.push(format!(
                "{name}, flow.status: {} said, {files} files",
                status["totalFiles"]
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// F38: a cluster's panel lists the changes of all the files its box counts, its README.md too: the
/// map marks them on that box while the cluster is closed.
#[test]
fn f38_the_panel_of_a_cluster_lists_the_changes_of_its_other_files() {
    let rig = Rig::empty();
    for i in 0..420 {
        write(
            &rig.root,
            &format!("{}/f{i:03}.ts", ["one", "two", "three"][i % 3]),
            &format!("export const v{i} = {i};\n"),
        );
    }
    write(&rig.root, "one/README.md", "# One\n");
    write(&rig.root, "two/README.md", "# Two\n");
    rig.refresh(T0);
    let at = T0 + 60_000;
    rig.start("sess-readme", at - 1_000);
    rig.edit("sess-readme", at, "one/README.md", "# One, changed\n");
    let panel = |node: &str| {
        let shown = rig.call("flow.node", json!({"node": node}), at + 1_000);
        let changed = shown["changes"].as_array().unwrap();
        let paths: Vec<String> = changed
            .iter()
            .map(|c| c["path"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            shown["files"].as_array().unwrap().len() as u64,
            shown["node"]["files"].as_u64().unwrap(),
            "{node}: the panel's files are those its box counts"
        );
        // What a change reaches starts at source files only.
        assert_eq!(
            shown["impact"]["start"]["path"]
                .as_str()
                .map(|p| p.ends_with(".ts")),
            Some(true)
        );
        paths
    };
    assert_eq!(panel("c:one/"), ["one/README.md"]);
    assert_eq!(panel("c:two/"), [] as [&str; 0]);
}
