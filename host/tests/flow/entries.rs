//! F39 to F41: the source of each file that a `package.json` names. People's packages name what
//! their build writes (`dist/index.js`, `out/extension.js`), and the map draws what the build reads:
//! the source by the project's `outDir` and `rootDir`, by the scripts, by a bundler's configuration or
//! by the same path below `src/` (section 12.4). What none of them says is named and not guessed.
//!
//! The built files lie on the disk here as they do for people, beside a `.gitignore` that names them.
use crate::support::*;
use lemonade_host::flow::{index::Index, model::Graph, store::Store};
use serde_json::{Value, json};

/// The entry points of a graph with their reasons, and the names that got none.
fn read(shown: &Value) -> (Vec<String>, Vec<String>) {
    let entries = strings(&shown["entries"])
        .into_iter()
        .map(|path| {
            let reason = &node(shown, &format!("f:{path}"))["entry"];
            format!("{path} ({})", reason.as_str().unwrap_or("no reason"))
        })
        .collect();
    let unplaced = shown["unplacedEntries"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|u| {
            let there = if u["exists"] == json!(true) {
                " is there"
            } else {
                ""
            };
            format!(
                "{} names {}{there}",
                u["manifest"].as_str().unwrap(),
                u["file"].as_str().unwrap()
            )
        })
        .collect();
    (entries, unplaced)
}

fn rig(files: &[(&str, &str)]) -> Rig {
    let rig = Rig::new(files);
    rig.put(".gitignore", "dist/\nout/\nlib/\nbuild/\n");
    rig
}

struct Case<'a> {
    name: &'a str,
    files: &'a [(&'a str, &'a str)],
    /// `path (reason)` of every entry point.
    entries: &'a [&'a str],
    /// `manifest names file` of every name without a source.
    unplaced: &'a [&'a str],
}

/// Every case is looked at before the test fails, so that one run tells which rules are missing.
fn check(cases: &[Case]) {
    let mut failed = Vec::new();
    for case in cases {
        let rig = rig(case.files);
        let got = read(&rig.graph(json!({"level": "file"}), T0));
        let texts = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        let want = (texts(case.entries), texts(case.unplaced));
        if got != want {
            failed.push(format!("{}\n   got {got:?}\n  want {want:?}", case.name));
        }
    }
    assert!(failed.is_empty(), "\n{}", failed.join("\n"));
}

const NONE: &[&str] = &[];
/// Names that are guessed where nothing names an entry: none of them may be drawn here.
const TEMPTING: [(&str, &str); 3] = [
    ("src/main.ts", ""),
    ("src/cli.ts", ""),
    ("src/index.tsx", ""),
];

#[test]
fn f39_the_five_layouts_people_have() {
    check(&[
        Case {
            name: "tsc: outDir dist, rootDir src",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "dist/index.js", "bin": { "a": "dist/bin.js" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "dist", "rootDir": "src" }, "include": ["src"] }"#,
                ),
                ("src/index.ts", "export * from \"./lib\";\n"),
                ("src/bin.ts", "import \"./index\";\n"),
                ("src/lib.ts", "export const x = 1;\n"),
                ("dist/index.js", "built\n"),
                ("dist/bin.js", "#!/usr/bin/env node\nbuilt\n"),
            ],
            entries: &[
                "src/bin.ts (bin a in package.json)",
                "src/index.ts (main in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "tsup: no outDir in tsconfig.json",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "b", "main": "dist/server.js", "bin": { "b": "dist/run.js" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "strict": true } }"#,
                ),
                (
                    "tsup.config.ts",
                    "export default { entry: [\"src/server.ts\", \"src/run.ts\"] };\n",
                ),
                ("src/server.ts", "import \"./lib\";\n"),
                ("src/run.ts", "import \"./server\";\n"),
                ("src/lib.ts", "export const x = 1;\n"),
                ("src/cli.ts", "export const helper = 1;\n"),
            ],
            entries: &[
                "src/run.ts (bin b in package.json)",
                "src/server.ts (main in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "outDir in tsconfig.build.json only (LEMON's own extension)",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "c", "main": "./out/src/extension.js", "engines": { "vscode": "^1.95.0" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "noEmit": true, "rootDir": "." }, "include": ["src"] }"#,
                ),
                (
                    "tsconfig.build.json",
                    r#"{ "extends": "./tsconfig.json", "compilerOptions": { "noEmit": false, "outDir": "out", "rootDir": "." } }"#,
                ),
                (
                    "src/extension.ts",
                    "import { cli } from \"./cli\";\nexport const activate = () => cli;\n",
                ),
                ("src/cli.ts", "export const cli = 1;\n"),
                ("out/src/extension.js", "built\n"),
            ],
            entries: &["src/extension.ts (VS Code extension main)"],
            unplaced: NONE,
        },
        Case {
            name: "a VS Code extension bundled by esbuild (yo code)",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "d", "main": "./dist/extension.js", "engines": { "vscode": "^1.95.0" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "module": "Node16", "rootDir": "src", "strict": true } }"#,
                ),
                (
                    "esbuild.js",
                    "require(\"esbuild\").context({ entryPoints: [\"src/extension.ts\"], outfile: \"dist/extension.js\" });\n",
                ),
                ("src/extension.ts", "import \"./x\";\n"),
                ("src/x.ts", "export const x = 1;\n"),
            ],
            entries: &["src/extension.ts (VS Code extension main)"],
            unplaced: NONE,
        },
        Case {
            name: "a VS Code extension with tsc (yo code)",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "e", "main": "./out/extension.js", "engines": { "vscode": "^1.95.0" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "module": "Node16", "outDir": "out", "rootDir": "src" } }"#,
                ),
                ("src/extension.ts", "import \"./x\";\n"),
                ("src/x.ts", "export const x = 1;\n"),
                ("out/extension.js", "built\n"),
            ],
            entries: &["src/extension.ts (VS Code extension main)"],
            unplaced: NONE,
        },
    ]);
}

/// Rule 1: the path as written is a source file, unless the project says that a build writes it.
#[test]
fn f39_the_path_as_written() {
    check(&[
        Case {
            name: "a source file, with one of the same name below src/",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./core/index.js" }"#,
                ),
                ("core/index.js", ""),
                ("src/index.ts", ""),
                ("src/index.js", ""),
            ],
            entries: &["core/index.js (main in package.json)"],
            unplaced: NONE,
        },
        Case {
            name: "a built file that is in the repository",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "b", "main": "./esm/index.js", "bin": "bundle/tool.js", "scripts": { "build": "esbuild src/start.ts --bundle --outfile=bundle/tool.js" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "esm", "rootDir": "src" } }"#,
                ),
                ("esm/index.js", "built\n"),
                ("bundle/tool.js", "built\n"),
                ("src/index.ts", ""),
                ("src/start.ts", ""),
            ],
            entries: &[
                "src/index.ts (main in package.json)",
                "src/start.ts (bin b in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "built beside its source, and beside a declaration",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "c", "main": "./src/index.js", "module": "./types.js" }"#,
                ),
                ("src/index.js", "built\n"),
                ("src/index.ts", ""),
                ("types.d.ts", "export {};\n"),
                ("src/types.ts", ""),
            ],
            entries: &[
                "src/index.ts (main in package.json)",
                "src/types.ts (module in package.json)",
            ],
            unplaced: NONE,
        },
    ]);
}

/// Rule 2: `outDir` and `rootDir` of `tsconfig.json` and of any other `tsconfig*.json` beside it.
/// Each source has a name rule 4 would not find.
#[test]
fn f39_out_dir_and_root_dir() {
    check(&[
        Case {
            name: "one configuration for each module system",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/cjs/index.js", "module": "./dist/esm/other.js" }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "noEmit": true }, "include": ["code"] }"#,
                ),
                (
                    "tsconfig.cjs.json",
                    r#"{ "extends": "./tsconfig.json", "compilerOptions": { "outDir": "dist/cjs", "rootDir": "code" } }"#,
                ),
                // Without a rootDir: the one folder `include` names, from the configuration above.
                (
                    "tsconfig.esm.json",
                    r#"{ "extends": "./tsconfig.json", "compilerOptions": { "outDir": "dist/esm" } }"#,
                ),
                ("code/index.ts", ""),
                ("code/other.ts", ""),
            ],
            entries: &[
                "code/index.ts (main in package.json)",
                "code/other.ts (module in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "extends above the package, with ${configDir}",
            files: &[
                (
                    "tsconfig.base.json",
                    r#"{ "compilerOptions": { "outDir": "${configDir}/dist", "rootDir": "${configDir}/code" } }"#,
                ),
                (
                    "packages/a/package.json",
                    r#"{ "name": "a", "main": "dist/start.js" }"#,
                ),
                (
                    "packages/a/tsconfig.json",
                    r#"{ "extends": "../../tsconfig.base.json" }"#,
                ),
                ("packages/a/code/start.ts", ""),
            ],
            entries: &["packages/a/code/start.ts (main in package.json)"],
            unplaced: NONE,
        },
        Case {
            name: "references",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "dist/start.js" }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "files": [], "references": [{ "path": "./config/node.json" }] }"#,
                ),
                (
                    "config/node.json",
                    r#"{ "compilerOptions": { "outDir": "../dist", "rootDir": "../server" } }"#,
                ),
                ("server/start.ts", ""),
            ],
            entries: &["server/start.ts (main in package.json)"],
            unplaced: NONE,
        },
    ]);
}

/// Rule 3: what the scripts of the same `package.json` build. The sources have other names or other
/// places than the built files, so nothing but the script leads to them.
#[test]
fn f39_the_scripts_say_what_they_build() {
    let sources: Vec<(&str, &str)> = [
        "app/first.ts",
        "app/second.ts",
        "app/deep/third.ts",
        "src/main.ts",
        "src/cli.ts",
    ]
    .iter()
    .map(|p| (*p, ""))
    .collect();
    let mut failed = Vec::new();
    for (script, named, want) in [
        (
            "esbuild app/first.ts --bundle --outfile=dist/tool.js",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "esbuild ./app/first.ts --bundle --outfile=./bin/tool",
            "./bin/tool",
            "app/first.ts",
        ),
        (
            "esbuild app/first.ts app/deep/third.ts --outdir=dist",
            "dist/deep/third.js",
            "app/deep/third.ts",
        ),
        (
            "esbuild app/deep/third.ts --outbase=app --outdir=dist",
            "dist/deep/third.js",
            "app/deep/third.ts",
        ),
        (
            "esbuild tool=app/first.ts --outdir=dist",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "tsup app/first.ts app/second.ts --format esm,cjs --dts",
            "dist/second.cjs",
            "app/second.ts",
        ),
        (
            "tsup 'app/*.ts' -d build",
            "build/first.mjs",
            "app/first.ts",
        ),
        (
            "tsup --entry.tool app/first.ts --out-dir lib",
            "lib/tool.js",
            "app/first.ts",
        ),
        (
            "rollup -i app/first.ts -o dist/tool.js -f cjs",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "rollup --input=app/first.ts --file=dist/tool.mjs",
            "dist/tool.mjs",
            "app/first.ts",
        ),
        (
            "rollup app/deep/third.ts --dir dist",
            "dist/third.js",
            "app/deep/third.ts",
        ),
        (
            "bun build ./app/first.ts --outdir ./dist --target node",
            "dist/first.js",
            "app/first.ts",
        ),
        (
            "bun build app/first.ts --outfile dist/tool.js",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "tsc -p build-config/node.json",
            "dist/second.js",
            "app/second.ts",
        ),
        (
            "tsc --project build-config",
            "dist/deep/third.js",
            "app/deep/third.ts",
        ),
        ("tsc -b build-config", "dist/first.js", "app/first.ts"),
        (
            "tsc -p build-config/plain.json --outDir dist/esm",
            "dist/esm/first.js",
            "app/first.ts",
        ),
        // As people write them.
        (
            "rm -rf dist && NODE_ENV=production npx esbuild app/first.ts --outfile=dist/tool.js",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "concurrently \"tsc --watch\" \"esbuild app/first.ts --outfile=dist/tool.js --watch\"",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "cd app && esbuild first.ts --outfile=../dist/tool.js",
            "dist/tool.js",
            "app/first.ts",
        ),
        (
            "node_modules/.bin/esbuild app/first.ts --outfile=dist/tool.js",
            "dist/tool.js",
            "app/first.ts",
        ),
    ] {
        let manifest =
            json!({"name": "a", "main": named, "scripts": {"build": script}}).to_string();
        let mut files = sources.clone();
        files.push(("package.json", &manifest));
        let node = r#"{ "compilerOptions": { "outDir": "../dist", "rootDir": "../app" } }"#;
        files.push(("build-config/node.json", node));
        files.push(("build-config/tsconfig.json", node));
        files.push((
            "build-config/plain.json",
            r#"{ "compilerOptions": { "rootDir": "../app" } }"#,
        ));
        let got = read(&rig(&files).graph(json!({"level": "file"}), T0));
        if got != (vec![format!("{want} (main in package.json)")], vec![]) {
            failed.push(format!("{script}: {named}\n   got {got:?}"));
        }
    }
    assert!(failed.is_empty(), "\n{}", failed.join("\n"));
}

/// Rule 3, a library's configuration: only an entry that stands there as a plain text is read.
#[test]
fn f39_the_configuration_of_tsup_and_vite() {
    check(&[
        Case {
            name: "tsup: a list, a folder of its own and a function around it",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./build/first.js", "bin": "./build/tool.js" }"#,
                ),
                (
                    "tsup.config.ts",
                    "import { defineConfig } from \"tsup\";\n// entry: [\"src/main.ts\"]\nexport default defineConfig((options) => ([{\n  entry: ['app/first.ts', `app/second.ts`],\n  outDir: \"build\",\n  external: [/^node:['\"]/],\n  minify: !options.watch,\n}, { entry: { tool: \"app/third.ts\" }, outDir: \"build\" }]));\n",
                ),
                ("app/first.ts", ""),
                ("app/second.ts", ""),
                ("app/third.ts", ""),
                ("src/main.ts", ""),
            ],
            entries: &[
                "app/first.ts (main in package.json)",
                "app/third.ts (bin a in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "tsup in package.json",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/first.js", "tsup": { "entry": ["app/first.ts"], "dts": true } }"#,
                ),
                ("app/first.ts", ""),
                ("src/main.ts", ""),
            ],
            entries: &["app/first.ts (main in package.json)"],
            unplaced: NONE,
        },
        Case {
            name: "vite: the one entry of a library, whatever its formats are called",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/kit.umd.cjs", "module": "./dist/kit.js" }"#,
                ),
                (
                    "vite.config.ts",
                    "export default { plugins: [dts({ entry: \"src/main.ts\" })], build: { lib: { entry: \"app/first.ts\", name: \"Kit\", fileName: \"kit\" } } };\n",
                ),
                ("app/first.ts", ""),
                ("src/main.ts", ""),
            ],
            entries: &["app/first.ts (main in package.json)"],
            unplaced: NONE,
        },
        Case {
            name: "vite: several entries by their names",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/second.js", "browser": "./dist/kit.es.js" }"#,
                ),
                (
                    "vite.config.js",
                    "export default defineConfig({ build: { outDir: \"dist\", lib: { entry: { kit: \"app/first.ts\", second: \"app/third.ts\" } } } });\n",
                ),
                ("app/first.ts", ""),
                ("app/third.ts", ""),
            ],
            entries: &[
                "app/first.ts (browser in package.json)",
                "app/third.ts (main in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "an entry that code computes is not read",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/kit.js" }"#,
                ),
                (
                    "tsup.config.ts",
                    "const files = [\"src/main.ts\"];\nexport default { entry: files.concat(\"src/cli.ts\"), entries: \"src/cli.ts\" };\n",
                ),
                (
                    "vite.config.ts",
                    "export default { build: { lib: { entry: resolve(__dirname, \"src/main.ts\") } } };\n",
                ),
                ("src/main.ts", ""),
                ("src/cli.ts", ""),
            ],
            entries: NONE,
            unplaced: &["package.json names dist/kit.js"],
        },
    ]);
}

/// Rule 4: the same path below `src/` or the package's folder, when exactly one file fits.
#[test]
fn f39_the_same_path_below_src() {
    check(&[
        Case {
            name: "below src/ and below the package's folder",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "dist/server/start.js", "bin": { "x": "dist/bin/x.js", "y": "build/bin/y.js" } }"#,
                ),
                ("src/bin/x.ts", ""),
                ("bin/y.ts", ""),
                ("server/start.tsx", ""),
                ("src/cli.ts", ""),
            ],
            entries: &[
                "bin/y.ts (bin y in package.json)",
                "server/start.tsx (main in package.json)",
                "src/bin/x.ts (bin x in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "a bundle in the package's own folder",
            files: &[
                ("package.json", r#"{ "name": "a", "main": "main.js" }"#),
                ("src/main.ts", ""),
                ("src/cli.ts", ""),
            ],
            entries: &["src/main.ts (main in package.json)"],
            unplaced: NONE,
        },
        Case {
            name: "two files fit",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "dist/index.js", "bin": "dist/run.js" }"#,
                ),
                ("index.ts", ""),
                ("src/index.ts", ""),
                ("src/run.ts", ""),
                ("src/run.tsx", ""),
            ],
            entries: NONE,
            unplaced: &[
                "package.json names dist/run.js",
                "package.json names dist/index.js",
            ],
        },
        Case {
            name: "the script of a page is not what a program is built from (Electron and vite)",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "dist-electron/main.js", "scripts": { "dev": "vite" } }"#,
                ),
                (
                    "index.html",
                    "<script type=\"module\" src=\"/src/main.tsx\"></script>\n",
                ),
                ("src/main.tsx", ""),
                ("electron/main.ts", ""),
            ],
            entries: &["src/main.tsx (module script of index.html)"],
            unplaced: &["package.json names dist-electron/main.js"],
        },
        Case {
            name: "a folder of that name is not the file",
            files: &[
                ("package.json", r#"{ "name": "a", "bin": "dist/cli.js" }"#),
                ("src/cli/index.ts", ""),
                ("src/cli.test.ts", ""),
                ("src/cli.d.ts", ""),
            ],
            entries: NONE,
            unplaced: &["package.json names dist/cli.js"],
        },
        Case {
            name: "names Node completes",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist", "module": "dist/esm.min" }"#,
                ),
                ("src/index.ts", ""),
                ("src/esm.min.ts", ""),
            ],
            entries: &[
                "src/esm.min.ts (module in package.json)",
                "src/index.ts (main in package.json)",
            ],
            unplaced: NONE,
        },
    ]);
}

/// `.mjs` and `.cjs`: `.mts` and `.cts` first, as tsc writes them, then what a bundler writes.
#[test]
fn f39_the_other_extensions() {
    check(&[
        Case {
            name: "tsc",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/index.cjs", "module": "./dist/index.mjs" }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "dist", "rootDir": "code" } }"#,
                ),
                ("code/index.cts", ""),
                ("code/index.mts", ""),
                ("code/index.ts", ""),
            ],
            entries: &[
                "code/index.cts (main in package.json)",
                "code/index.mts (module in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "by the path",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/a.cjs", "module": "./dist/b.mjs", "bin": "./dist/c.mjs" }"#,
                ),
                ("src/a.cts", ""),
                ("src/a.ts", ""),
                ("src/b.mts", ""),
                ("src/c.ts", ""),
            ],
            entries: &[
                "src/a.cts (main in package.json)",
                "src/b.mts (module in package.json)",
                "src/c.ts (bin a in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "exports, with the source under a condition of its own",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "exports": { ".": { "types": "./dist/index.d.mts", "import": "./dist/bundle.mjs", "source": "./code/start.mts" }, "./package.json": "./package.json" } }"#,
                ),
                ("code/start.mts", ""),
                ("src/cli.ts", ""),
            ],
            entries: &["code/start.mts (exports in package.json)"],
            unplaced: NONE,
        },
    ]);
}

/// `browser` as a file, and as the browser's version of what the package names.
#[test]
fn f39_the_browser_field() {
    check(&[
        Case {
            name: "a web extension",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "./dist/node.js", "browser": "./dist/web/start.js", "engines": { "vscode": "^1.95.0" } }"#,
                ),
                ("src/node.ts", ""),
                ("src/web/start.ts", ""),
            ],
            entries: &[
                "src/node.ts (VS Code extension main)",
                "src/web/start.ts (browser in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "replacements: that of the main file is an entry",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "main": "dist/index.js", "browser": { "./dist/index.js": "./dist/index.browser.js", "./dist/fs.js": "./dist/fs.browser.js", "net": false } }"#,
                ),
                ("src/index.ts", ""),
                ("src/index.browser.ts", ""),
                ("src/fs.browser.ts", ""),
            ],
            entries: &[
                "src/index.browser.ts (browser in package.json)",
                "src/index.ts (main in package.json)",
            ],
            unplaced: NONE,
        },
    ]);
}

/// `node dist/server.js` names a built file as `main` does.
#[test]
fn f39_a_script_that_starts_a_built_file() {
    check(&[
        Case {
            name: "a server",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "scripts": { "build": "tsc", "start": "node --enable-source-maps dist/server.js" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "dist", "rootDir": "code" } }"#,
                ),
                ("code/server.ts", ""),
                ("src/cli.ts", ""),
            ],
            entries: &["code/server.ts (script start in package.json)"],
            unplaced: NONE,
        },
        Case {
            name: "as Nest and ts-node projects write it",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "scripts": { "start:prod": "node dist/main", "job": "node -r dotenv/config --import ./trace.mjs dist/job.js", "dev": "node --require ts-node/register dev/run.ts" } }"#,
                ),
                (
                    "tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "./dist" } }"#,
                ),
                ("src/main.ts", ""),
                ("src/job.ts", ""),
                ("src/cli.ts", ""),
                ("dev/run.ts", ""),
                ("trace.mjs", ""),
            ],
            entries: &[
                "dev/run.ts (script dev in package.json)",
                "src/job.ts (script job in package.json)",
                "src/main.ts (script start:prod in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "a root's script starts what a package builds",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "root", "scripts": { "api": "node packages/api/dist/start.js", "web": "cd packages/web && node dist/start.js" } }"#,
                ),
                (
                    "packages/api/package.json",
                    r#"{ "name": "api", "bin": "dist/start.js" }"#,
                ),
                (
                    "packages/api/tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "dist", "rootDir": "code" } }"#,
                ),
                ("packages/api/code/start.ts", ""),
                (
                    "packages/web/package.json",
                    r#"{ "name": "web", "scripts": { "build": "esbuild code/first.ts --outfile=dist/start.js", "check": "tsc --noEmit -p test/tsconfig.json" } }"#,
                ),
                ("packages/web/code/first.ts", ""),
                (
                    "packages/web/test/tsconfig.json",
                    r#"{ "compilerOptions": { "outDir": "../dist", "rootDir": "." } }"#,
                ),
                ("packages/web/test/start.ts", ""),
            ],
            entries: &[
                "packages/api/code/start.ts (script api in package.json)",
                "packages/web/code/first.ts (script web in package.json)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "a file nothing leads to, and words that are no file of the package",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "scripts": { "start": "node dist/bundle.js", "x": "node -e 'run(1)'", "y": "node node_modules/tool/bin.js", "z": "node $TOOL/z.js", "w": "node --import tsx src/other.ts", "v": "cd web && node serve.js" } }"#,
                ),
                TEMPTING[0],
                TEMPTING[1],
                ("web/serve.js", ""),
            ],
            entries: &["web/serve.js (script v in package.json)"],
            unplaced: &[
                "package.json names dist/bundle.js",
                "package.json names src/other.ts",
            ],
        },
        Case {
            name: "commands that name no file of the package leave the names to tell",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "a", "scripts": { "x": "node -e 'run(1)'", "y": "node node_modules/tool/bin.js", "test": "node --test" } }"#,
                ),
                TEMPTING[0],
            ],
            entries: &["src/main.ts (entry file by its name)"],
            unplaced: NONE,
        },
    ]);
}

/// Each package is asked for itself, whatever folder of the checkout is open.
#[test]
fn f39_a_workspace_of_packages_and_a_folder_inside_it() {
    let rig = rig(&[
        (
            "package.json",
            r#"{ "name": "root", "private": true, "workspaces": ["packages/*"], "scripts": { "build": "tsc -b packages/core" } }"#,
        ),
        ("src/cli.ts", ""),
        (
            "packages/core/package.json",
            r#"{ "name": "core", "main": "dist/index.js" }"#,
        ),
        (
            "packages/core/tsconfig.json",
            r#"{ "compilerOptions": { "outDir": "dist", "rootDir": "code" } }"#,
        ),
        ("packages/core/code/index.ts", ""),
        ("packages/core/src/cli.ts", ""),
        (
            "packages/app/package.json",
            r#"{ "name": "app", "bin": "dist/app.js", "scripts": { "build": "tsup code/app.ts" } }"#,
        ),
        ("packages/app/code/app.ts", "import \"core\";\n"),
        ("packages/app/src/main.ts", ""),
        (
            "packages/lost/package.json",
            r#"{ "name": "lost", "main": "dist/lost.js" }"#,
        ),
        ("packages/lost/src/index.ts", ""),
        ("packages/plain/package.json", r#"{ "name": "plain" }"#),
        ("packages/plain/src/index.ts", ""),
    ]);
    let want = (
        vec![
            "packages/app/code/app.ts (bin app in package.json)".to_owned(),
            "packages/core/code/index.ts (main in package.json)".to_owned(),
            "packages/plain/src/index.ts (entry file by its name)".to_owned(),
            "src/cli.ts (entry file by its name)".to_owned(),
        ],
        vec!["packages/lost/package.json names dist/lost.js".to_owned()],
    );
    assert_eq!(read(&rig.graph(json!({"level": "file"}), T0)), want);
    let inside = rig.root.join("packages/app");
    let shown = rig.call_in(&inside, "flow.graph", json!({"level": "file"}), T0);
    assert_eq!(read(&shown), want, "with packages/app open");
}

/// Rule 5: a name without a source is said and nothing is drawn in its place; a guess by the name
/// is made only where the package names nothing, and says so.
#[test]
fn f40_what_has_no_source_is_said_and_not_guessed() {
    let tempted = |manifest: &'static str| -> Vec<(&'static str, &'static str)> {
        [("package.json", manifest)]
            .into_iter()
            .chain(TEMPTING)
            .collect()
    };
    let lost = tempted(
        r#"{ "name": "a", "main": "./dist/kit.js", "module": "dist/kit.js", "bin": { "kit": "dist/run.js" } }"#,
    );
    let half = tempted(r#"{ "name": "a", "main": "dist/index.js", "module": "dist/kit.esm.js" }"#);
    let other = tempted(
        r#"{ "name": "a", "bin": { "tool": "bin/tool", "gone": "bin/gone" }, "main": "theme.json" }"#,
    )
    .into_iter()
    .chain([("bin/tool", "#!/bin/sh\n"), ("theme.json", "{}\n")])
    .collect::<Vec<_>>();
    let unnamed = tempted(r#"{ "name": "a", "types": "dist/index.d.ts", "main": "" }"#);
    check(&[
        Case {
            name: "nothing names the source: one line per name",
            files: &lost,
            entries: NONE,
            unplaced: &[
                "package.json names dist/run.js",
                "package.json names dist/kit.js",
            ],
        },
        Case {
            name: "one of two",
            files: &half,
            entries: &["src/index.tsx (main in package.json)"],
            unplaced: &["package.json names dist/kit.esm.js"],
        },
        Case {
            name: "a program that is there, in no language the map draws",
            files: &other,
            entries: NONE,
            unplaced: &[
                "package.json names bin/gone",
                "package.json names bin/tool is there",
            ],
        },
        Case {
            name: "a package that names nothing",
            files: &unnamed,
            entries: &[
                "src/cli.ts (entry file by its name)",
                "src/index.tsx (entry file by its name)",
                "src/main.ts (entry file by its name)",
            ],
            unplaced: NONE,
        },
    ]);
}

fn refreshed(index: &mut Index) -> Graph {
    index.refresh(&Store::none(), T0, None);
    (*index.graph).clone()
}

/// The answer follows the files: a source that appears, a script and a configuration that change.
/// Each time the refreshed graph says what a cold one says, and the revision tells the window.
#[test]
fn f40_the_answer_follows_the_files() {
    let rig = rig(&[
        ("package.json", r#"{ "name": "a", "main": "dist/kit.js" }"#),
        ("tsup.config.ts", "export default { entry: [] };\n"),
        ("app/kit.ts", ""),
        ("app/run.ts", ""),
    ]);
    let mut index = Index::new(&rig.ws, &rig.root);
    let mut revision = 0;
    let mut step = |put: Option<(&str, &str)>, entries: &[&str], unplaced: &[&str]| {
        if let Some((path, text)) = put {
            rig.put(path, text);
        }
        let warm = refreshed(&mut index);
        let cold = refreshed(&mut Index::new(&rig.ws, &rig.root));
        for (g, which) in [(&warm, "warm"), (&cold, "cold")] {
            let got: Vec<&str> = g.entries.keys().map(String::as_str).collect();
            assert_eq!(got, entries, "{which} after {put:?}");
            let got: Vec<&str> = g.unplaced_entries.iter().map(|u| u.file.as_str()).collect();
            assert_eq!(got, unplaced, "{which} after {put:?}");
        }
        assert!(index.revision > revision, "a new revision after {put:?}");
        revision = index.revision;
    };
    step(None, &[], &["dist/kit.js"]);
    step(
        Some((
            "tsup.config.ts",
            "export default { entry: [\"app/kit.ts\"] };\n",
        )),
        &["app/kit.ts"],
        &[],
    );
    step(
        Some((
            "package.json",
            r#"{ "name": "a", "main": "dist/gone.js", "scripts": { "build": "tsup app/run.ts" } }"#,
        )),
        &[],
        &["dist/gone.js"],
    );
    // Only the name moves: no entry, no file and no edge changes.
    step(
        Some(("package.json", r#"{ "name": "a", "main": "dist/lost.js" }"#)),
        &[],
        &["dist/lost.js"],
    );
    step(Some(("src/lost.ts", "")), &["src/lost.ts"], &[]);
}

/// The programs of a `setup.cfg`, as setuptools and pbr read them, and of nothing else there.
#[test]
fn f41_the_console_scripts_of_a_setup_cfg() {
    check(&[
        Case {
            name: "setuptools, with a comment, an extra and a source folder",
            files: &[
                (
                    "setup.cfg",
                    "[metadata]\nname = shop\n\n[options]\npackage_dir =\n    = src\n\n[options.entry_points]\n# The programs.\nconsole_scripts =\n    shop = shop.cli:main\n    ; an old one\n    shop-admin = shop.admin.run:main [admin]\n    gone = shop.gone:main\npytest11 =\n    shop = shop.plugin\n\n[flake8]\nconsole_scripts = x = shop.cart:x\n",
                ),
                ("setup.py", "from setuptools import setup\nsetup()\n"),
                ("src/shop/__init__.py", ""),
                ("src/shop/cli.py", "from shop import cart\n"),
                ("src/shop/cart.py", ""),
                ("src/shop/plugin.py", ""),
                ("src/shop/gone_too.py", ""),
                ("src/shop/admin/__init__.py", ""),
                ("src/shop/admin/run.py", ""),
            ],
            entries: &[
                "src/shop/admin/run.py (script shop-admin in setup.cfg)",
                "src/shop/cli.py (script shop in setup.cfg)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "pbr, on one line",
            files: &[
                (
                    "setup.cfg",
                    "[entry_points]\nconsole_scripts = shop = shop.cmd:main\n",
                ),
                ("shop/__init__.py", ""),
                ("shop/cmd.py", ""),
            ],
            entries: &["shop/cmd.py (script shop in setup.cfg)"],
            unplaced: NONE,
        },
    ]);
}

/// A `main.py` that no import leads to is started by something else: a server, a container, a person.
#[test]
fn f41_a_main_py_that_nothing_imports() {
    const APP: &str = "from fastapi import FastAPI\nfrom routes import router\napp = FastAPI()\n";
    check(&[
        Case {
            name: "started by uvicorn",
            files: &[
                ("requirements.txt", "fastapi\nuvicorn\n"),
                ("main.py", APP),
                ("routes.py", "from db import get\nrouter = 1\n"),
                ("db.py", "def get(): pass\n"),
            ],
            entries: &["main.py (main.py, not imported from elsewhere)"],
            unplaced: NONE,
        },
        Case {
            name: "in a package, with a test that imports it, and a fixture of that name",
            files: &[
                ("pyproject.toml", "[project]\nname = \"shop\"\n"),
                ("app/__init__.py", ""),
                ("app/main.py", "from app import routes\n"),
                ("app/routes.py", ""),
                ("tests/test_main.py", "from app.main import app\n"),
                ("tests/fixtures/main.py", ""),
            ],
            entries: &["app/main.py (main.py, not imported from elsewhere)"],
            unplaced: NONE,
        },
        Case {
            name: "imported back by what it imports",
            files: &[
                ("main.py", "import routes\napp = 1\n"),
                ("routes.py", "import views\n"),
                ("views.py", "from main import app\n"),
            ],
            entries: &["main.py (main.py, not imported from elsewhere)"],
            unplaced: NONE,
        },
        Case {
            name: "a part of another program",
            files: &[
                (
                    "run.py",
                    "from shop import main\nif __name__ == \"__main__\":\n    main.go()\n",
                ),
                ("shop/__init__.py", ""),
                ("shop/main.py", "def go(): pass\n"),
                ("tool/main.py", "if __name__ == \"__main__\":\n    pass\n"),
            ],
            entries: &[
                "run.py (if __name__ == \"__main__\")",
                "tool/main.py (if __name__ == \"__main__\")",
            ],
            unplaced: NONE,
        },
        Case {
            name: "an import that is computed may lead to it: only the name speaks for it",
            files: &[
                ("main.py", ""),
                (
                    "load.py",
                    "import importlib\ndef load(name):\n    return importlib.import_module(name)\n",
                ),
            ],
            entries: &["main.py (entry file by its name)"],
            unplaced: NONE,
        },
    ]);
}

/// The entry follows the imports of the other files, warm as cold.
#[test]
fn f41_a_main_py_follows_the_imports_of_others() {
    let rig = rig(&[
        ("main.py", "import routes\n"),
        ("routes.py", ""),
        ("run.py", ""),
    ]);
    let mut index = Index::new(&rig.ws, &rig.root);
    let mut step = |path: &str, text: &str, want: &[&str]| {
        rig.put(path, text);
        let warm = refreshed(&mut index);
        let cold = refreshed(&mut Index::new(&rig.ws, &rig.root));
        for (g, which) in [(&warm, "warm"), (&cold, "cold")] {
            let reasons = g.entries.iter().map(|(p, e)| format!("{p} ({})", e.reason));
            assert_eq!(
                reasons.collect::<Vec<_>>(),
                want,
                "{which}: {path} {text:?}"
            );
        }
    };
    let apart = ["main.py (main.py, not imported from elsewhere)"];
    step("routes.py", "import main\n", &apart);
    step("run.py", "import main\n", &[]);
    step("run.py", "x = 1\n", &apart);
    step(
        "run.py",
        "import importlib, sys\nimportlib.import_module(sys.argv[1])\n",
        &["main.py (entry file by its name)"],
    );
}

/// `flask run` starts the `wsgi.py` or else the `app.py` of a project that declares Flask.
#[test]
fn f41_what_flask_run_starts() {
    check(&[
        Case {
            name: "app.py",
            files: &[
                ("requirements.txt", "flask\n"),
                (
                    "app.py",
                    "from flask import Flask\nimport store\napp = Flask(__name__)\n",
                ),
                ("store.py", "x = 1\n"),
            ],
            entries: &["app.py (app.py, which flask run starts)"],
            unplaced: NONE,
        },
        Case {
            name: "wsgi.py goes before app.py",
            files: &[
                (
                    "pyproject.toml",
                    "[project]\nname = \"shop\"\ndependencies = [\"Flask>=3\"]\n",
                ),
                (
                    "wsgi.py",
                    "from shop import create_app\napp = create_app()\n",
                ),
                ("app.py", "import flask\n"),
                (
                    "shop/__init__.py",
                    "from flask import Flask\ndef create_app(): return Flask(__name__)\n",
                ),
            ],
            entries: &["wsgi.py (wsgi.py, which flask run starts)"],
            unplaced: NONE,
        },
        Case {
            name: "a folder of the project, by what the file imports",
            files: &[
                ("requirements.txt", "flask\nstreamlit\n"),
                ("server/app.py", "from flask import Flask\n"),
                ("board/app.py", "import streamlit\n"),
            ],
            entries: &["server/app.py (app.py, which flask run starts)"],
            unplaced: NONE,
        },
        Case {
            name: "imported by the file that starts it, and a project without Flask",
            files: &[
                ("one/requirements.txt", "flask\n"),
                (
                    "one/run.py",
                    "from app import app\nif __name__ == \"__main__\":\n    app.run()\n",
                ),
                (
                    "one/app.py",
                    "from flask import Flask\napp = Flask(__name__)\n",
                ),
                ("two/requirements.txt", "streamlit\n"),
                ("two/app.py", "import streamlit\n"),
            ],
            entries: &["one/run.py (if __name__ == \"__main__\")"],
            unplaced: NONE,
        },
    ]);
}

/// The files Next.js loads by their names, where a script starts it.
#[test]
fn f41_the_files_next_loads_by_their_names() {
    check(&[
        Case {
            name: "the app folder",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "web", "scripts": { "dev": "next dev --turbopack", "build": "next build" }, "dependencies": { "next": "15" } }"#,
                ),
                (
                    "app/layout.tsx",
                    "import \"./g.css\";\nexport default () => null;\n",
                ),
                ("app/g.css", ""),
                (
                    "app/page.tsx",
                    "import { Card } from \"../components/card\";\n",
                ),
                ("app/(shop)/cart/[id]/page.tsx", ""),
                ("app/(shop)/cart/[id]/total.ts", ""),
                ("app/_parts/page.tsx", ""),
                ("app/api/orders/route.ts", ""),
                ("app/page.test.tsx", ""),
                ("components/card.tsx", "export const Card = 1;\n"),
                ("middleware.ts", ""),
                // Not read by Next.js, since `app` is there; and names a guess would take.
                ("src/app/page.tsx", ""),
                ("src/index.ts", ""),
                ("main.ts", ""),
            ],
            entries: &[
                "app/(shop)/cart/[id]/page.tsx (Next.js page)",
                "app/api/orders/route.ts (Next.js route)",
                "app/layout.tsx (Next.js layout)",
                "app/page.tsx (Next.js page)",
                "middleware.ts (Next.js middleware)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "pages below src, started through cross-env, and a folder a script names",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "root", "scripts": { "docs": "next dev docs -p 4000", "lint": "next lint" } }"#,
                ),
                ("docs/pages/index.jsx", ""),
                (
                    "web/package.json",
                    r#"{ "name": "web", "scripts": { "dev": "cross-env PORT=1 next dev" } }"#,
                ),
                ("web/src/pages/_app.tsx", ""),
                ("web/src/pages/blog/[slug].tsx", ""),
                ("web/src/pages/api/hello.ts", ""),
                ("web/src/pages/blog/slug.d.ts", ""),
                ("web/src/lib/a.ts", ""),
                ("pages/index.tsx", ""),
            ],
            entries: &[
                "docs/pages/index.jsx (Next.js page)",
                "web/src/pages/_app.tsx (Next.js page)",
                "web/src/pages/api/hello.ts (Next.js route)",
                "web/src/pages/blog/[slug].tsx (Next.js page)",
            ],
            unplaced: NONE,
        },
        Case {
            name: "a library for Next.js starts nothing",
            files: &[
                (
                    "package.json",
                    r#"{ "name": "kit", "main": "src/kit.ts", "peerDependencies": { "next": "15" }, "scripts": { "check": "next info" } }"#,
                ),
                ("src/kit.ts", ""),
                ("app/page.tsx", ""),
            ],
            entries: &["src/kit.ts (main in package.json)"],
            unplaced: NONE,
        },
    ]);
}
