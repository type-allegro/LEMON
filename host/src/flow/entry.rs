//! Entry points of section 12.4, each with its reason.
use super::{
    files::{dir_of, is_test, join, name_of},
    model::{Dest, Graph},
    resolve::{
        Ctx, Resolver, Target,
        built::{Field, Place},
        outside::Group,
        rust::UnitKind,
    },
    scan::Lang,
    text::toml,
    unplaced::Unplaced,
    wire::UnplacedEntry,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

/// Why a file is an entry point.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub path: String,
    /// `bin`, `main`, `module`, `exports`, `browser`, `script`, `vite`, `next`, `extension`,
    /// `convention`, `python`, `lib`, `example`, `build`, `go`, `shebang`.
    pub kind: String,
    /// One English line: `bin expense in package.json`, `package main`.
    pub reason: String,
    /// The program name when the rule gives one (a `bin` key, a script name, a crate binary).
    pub name: Option<String>,
}

fn add(
    out: &mut BTreeMap<String, Entry>,
    path: String,
    kind: &str,
    reason: String,
    name: Option<String>,
) {
    out.entry(path.clone()).or_insert(Entry {
        path,
        kind: kind.to_owned(),
        reason,
        name,
    });
}

/// The entry points that the manifests and the files themselves name.
pub fn detect(ctx: &Ctx, resolver: &Resolver) -> BTreeMap<String, Entry> {
    let mut out = BTreeMap::new();
    // TypeScript and JavaScript packages.
    for (pkg, named) in resolver.js.packages.iter().zip(&resolver.named) {
        let short = || {
            pkg.name
                .as_deref()
                .map(|n| n.rsplit('/').next().unwrap_or(n))
        };
        let extension = pkg
            .json
            .get("engines")
            .and_then(|e| e.get("vscode"))
            .is_some();
        for n in named {
            let Place::Source(file) = &n.place else {
                continue;
            };
            let (kind, reason, name) = match &n.field {
                Field::Bin(key) => {
                    let name = key.as_deref().or_else(short);
                    let reason = match name {
                        Some(name) => format!("bin {name} in package.json"),
                        None => "bin in package.json".to_owned(),
                    };
                    ("bin", reason, name)
                }
                Field::Main if extension => {
                    ("extension", "VS Code extension main".to_owned(), None)
                }
                Field::Main => ("main", "main in package.json".to_owned(), None),
                Field::Module => ("module", "module in package.json".to_owned(), None),
                Field::Exports => ("exports", "exports in package.json".to_owned(), None),
                Field::Browser => ("browser", "browser in package.json".to_owned(), None),
                Field::Script(name) => (
                    "script",
                    format!("script {name} in package.json"),
                    Some(name.as_str()),
                ),
                Field::Html => ("vite", "module script of index.html".to_owned(), None),
                Field::Next(what) => ("next", format!("Next.js {what}"), None),
            };
            let name = name.map(str::to_owned);
            add(&mut out, file.clone(), kind, reason, name);
        }
        // A guess by the name, and only where the manifest says nothing: beside a name without a
        // source it would read as the entry the package has.
        if named.is_empty() {
            conventions(ctx, &pkg.dir, &mut out);
        }
    }
    let root_has_manifest = resolver.js.packages.iter().any(|p| p.dir.is_empty());
    if !root_has_manifest {
        conventions(ctx, "", &mut out);
    }
    // In every case a source file whose first line is a shebang.
    for (path, source) in ctx.sources {
        if source.scan.flags.shebang {
            add(
                &mut out,
                path.clone(),
                "shebang",
                "executable script".to_owned(),
                None,
            );
        }
    }
    // Python.
    for (path, source) in ctx.sources {
        if source.lang != Lang::Python {
            continue;
        }
        let name = name_of(path);
        if name == "__main__.py" {
            add(
                &mut out,
                path.clone(),
                "python",
                "__main__.py".to_owned(),
                None,
            );
        } else if name == "manage.py" {
            add(
                &mut out,
                path.clone(),
                "python",
                "manage.py".to_owned(),
                None,
            );
        } else if source.scan.flags.main_guard {
            add(
                &mut out,
                path.clone(),
                "python",
                "if __name__ == \"__main__\"".to_owned(),
                None,
            );
        }
    }
    for (path, text) in ctx.configs {
        let scripts: Vec<(String, String, &str)> = match name_of(path) {
            "pyproject.toml" => {
                let doc = toml(text);
                let mut found = Vec::new();
                for table in [
                    &doc["project"]["scripts"],
                    &doc["tool"]["poetry"]["scripts"],
                ] {
                    if let Some(map) = table.as_object() {
                        for (k, v) in map {
                            if let Some(target) = v.as_str() {
                                found.push((k.clone(), target.to_owned(), "pyproject.toml"));
                            }
                        }
                    }
                }
                found
            }
            "setup.py" => console_scripts(text)
                .into_iter()
                .map(|(k, v)| (k, v, "setup.py"))
                .collect(),
            "setup.cfg" => cfg_scripts(text)
                .into_iter()
                .map(|(k, v)| (k, v, "setup.cfg"))
                .collect(),
            _ => continue,
        };
        for (key, target, file) in scripts {
            let module = target.split(':').next().unwrap_or("").trim();
            if let Some(Target::File(f)) = resolver.py.absolute(ctx, path, module) {
                add(
                    &mut out,
                    f,
                    "python",
                    format!("script {key} in {file}"),
                    Some(key),
                );
            }
        }
    }
    // Rust crate roots, except tests and benches.
    for unit in &resolver.rs.units {
        let (kind, reason) = match unit.kind {
            UnitKind::Lib => ("lib", format!("library {}", unit.name)),
            UnitKind::Bin => ("bin", format!("binary {}", unit.name)),
            UnitKind::Example => ("example", format!("example {}", unit.name)),
            UnitKind::Build => ("build", "build script".to_owned()),
            UnitKind::Test | UnitKind::Bench => continue,
        };
        let name = (unit.kind == UnitKind::Bin).then(|| unit.name.clone());
        add(&mut out, unit.root.clone(), kind, reason, name);
    }
    // Go: every file of a `package main`, and `cmd/*/main.go`.
    for (path, source) in ctx.sources {
        if source.lang != Lang::Go {
            continue;
        }
        let parts: Vec<&str> = path.split('/').collect();
        let cmd = parts.len() >= 3
            && parts[parts.len() - 1] == "main.go"
            && parts[parts.len() - 3] == "cmd";
        if source.scan.flags.package.as_deref() == Some("main") {
            let folder = name_of(dir_of(path));
            let name = (!folder.is_empty()).then(|| folder.to_owned());
            add(
                &mut out,
                path.clone(),
                "go",
                "package main".to_owned(),
                name,
            );
        } else if cmd {
            add(
                &mut out,
                path.clone(),
                "go",
                format!("cmd/{}/main.go", parts[parts.len() - 2]),
                Some(parts[parts.len() - 2].to_owned()),
            );
        }
    }
    out
}

/// The Python files a server or a person starts by their name: a `main.py` that no import leads to,
/// and what `flask run` looks for. No file of the project names them, so the arrows have to be known.
pub fn started_by_name(
    resolver: &Resolver,
    g: &Graph,
    unplaced: &Unplaced,
    out: &mut BTreeMap<String, Entry>,
) {
    for (path, file) in &g.files {
        let name = name_of(path);
        let flask = matches!(name, "app.py" | "wsgi.py");
        if file.test || out.contains_key(path) || !(flask || name == "main.py") {
            continue;
        }
        if flask && !flask_runs(resolver, g, path) || !apart(g, path) {
            continue;
        }
        let could = |from: &str| from != path && g.files.get(from).is_some_and(|f| !f.test);
        let reason = if flask {
            format!("{name}, which flask run starts")
        } else if unplaced.importers(Group::Python, path).any(could) {
            // An import that is not drawn may lead to it: only the name is known.
            "entry file by its name".to_owned()
        } else {
            "main.py, not imported from elsewhere".to_owned()
        };
        add(out, path.clone(), "python", reason, None);
    }
}

/// Whether `flask run` starts the file: the project declares Flask, the file uses it or lies beside
/// that manifest, and it is the `wsgi.py` of its folder, or the `app.py` of one without.
fn flask_runs(resolver: &Resolver, g: &Graph, path: &str) -> bool {
    let dir = dir_of(path);
    let outside = &resolver.outside;
    let uses = || {
        let flask = Dest::External("py:flask".to_owned());
        let edges = g.outgoing.get(path).into_iter().flatten();
        edges.map(|i| &g.edges[*i]).any(|e| e.to == flask)
    };
    (name_of(path) == "wsgi.py" || !g.files.contains_key(&join(dir, "wsgi.py")))
        && outside.declares(Group::Python, path, "flask")
        && (outside.declares_in(Group::Python, dir, "flask") || uses())
}

/// Whether no file imports this one, but for tests, files that it imports itself and those that need
/// its types alone.
fn apart(g: &Graph, path: &str) -> bool {
    let edges = |list: Option<&Vec<usize>>| -> Vec<usize> { list.cloned().unwrap_or_default() };
    let importers: Vec<&str> = edges(g.importers.get(&Dest::File(path.to_owned())))
        .into_iter()
        .map(|i| &g.edges[i])
        .filter(|e| !e.type_only && !g.files.get(&e.from).is_some_and(|f| f.test))
        .map(|e| e.from.as_str())
        .collect();
    if importers.is_empty() {
        return true;
    }
    let mut own = BTreeSet::from([path]);
    let mut queue = vec![path];
    while let Some(from) = queue.pop() {
        for i in edges(g.outgoing.get(from)) {
            let edge = &g.edges[i];
            if let Dest::File(to) = &edge.to
                && !edge.type_only
                && own.insert(to)
            {
                queue.push(to);
            }
        }
    }
    importers.iter().all(|from| own.contains(from))
}

/// The files the `package.json` files name whose source is not in the index: the map says so and
/// draws no other file in their place. A package below a test folder is a fixture, not a part of
/// the project that starts.
pub fn unplaced(resolver: &Resolver) -> Vec<UnplacedEntry> {
    let mut out: Vec<UnplacedEntry> = Vec::new();
    for (pkg, named) in resolver.js.packages.iter().zip(&resolver.named) {
        let manifest = join(&pkg.dir, "package.json");
        if is_test(&manifest) {
            continue;
        }
        for n in named {
            let exists = match n.place {
                Place::Missing => false,
                Place::Unread => true,
                Place::Source(_) | Place::Data => continue,
            };
            let entry = UnplacedEntry {
                manifest: manifest.clone(),
                file: n.file.clone(),
                exists,
            };
            if !out.contains(&entry) {
                out.push(entry);
            }
        }
    }
    out
}

/// `main.*`, `cli.*`, `index.*`, `src/main.*`, `src/cli.*`, `src/index.*`, `cli/main.*`,
/// `cli/index.*`, `cli/cli.*`, `bin/*` and `cmd/*.*` of a package without a `package.json` entry.
fn conventions(ctx: &Ctx, dir: &str, out: &mut BTreeMap<String, Entry>) {
    let script = |p: &str| ctx.sources.get(p).is_some_and(|s| s.lang.is_script());
    for stem in [
        "main",
        "cli",
        "index",
        "src/main",
        "src/cli",
        "src/index",
        "cli/main",
        "cli/index",
        "cli/cli",
    ] {
        for ext in ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"] {
            let p = join(dir, &format!("{stem}.{ext}"));
            if script(&p) {
                add(
                    out,
                    p,
                    "convention",
                    "entry file by its name".to_owned(),
                    None,
                );
            }
        }
    }
    for folder in ["bin", "cmd"] {
        let prefix = format!("{}/", join(dir, folder));
        let inside: Vec<String> = ctx
            .sources
            .range(prefix.clone()..)
            .take_while(|(p, _)| p.starts_with(&prefix))
            .filter(|(p, s)| s.lang.is_script() && !p[prefix.len()..].contains('/'))
            .map(|(p, _)| p.clone())
            .collect();
        for p in inside {
            add(
                out,
                p,
                "convention",
                "entry file by its name".to_owned(),
                None,
            );
        }
    }
}

/// `"name = pkg.mod:func"` strings of a `setup.py`.
fn console_scripts(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for piece in text.split(['"', '\'']) {
        if let Some((name, target)) = piece.split_once('=') {
            let (name, target) = (name.trim(), target.trim());
            if !name.is_empty()
                && !name.contains(char::is_whitespace)
                && target.contains(':')
                && !target.contains(char::is_whitespace)
                && target.split(':').next().is_some_and(|m| {
                    !m.is_empty()
                        && m.chars()
                            .all(|c| c.is_alphanumeric() || c == '.' || c == '_')
                })
            {
                out.push((name.to_owned(), target.to_owned()));
            }
        }
    }
    out
}

/// The `console_scripts` of a `setup.cfg`: `name = pkg.mod:func`, one a line.
fn cfg_scripts(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let (mut section, mut key) = ("", "");
    for line in text.lines() {
        let mut value = line.trim();
        if value.is_empty() || value.starts_with(['#', ';']) {
            continue;
        }
        // A value goes on in the lines that are indented.
        if !line.starts_with(char::is_whitespace) {
            if let Some(name) = value.strip_prefix('[').and_then(|r| r.strip_suffix(']')) {
                (section, key) = (name.trim(), "");
                continue;
            }
            let (name, rest) = value.split_once(['=', ':']).unwrap_or((value, ""));
            (key, value) = (name.trim(), rest.trim());
        }
        if matches!(section, "options.entry_points" | "entry_points")
            && key == "console_scripts"
            && let Some((name, target)) = value.split_once('=')
        {
            out.push((name.trim().to_owned(), target.trim().to_owned()));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::resolve::{Resolver, testing::Tree};
    use super::*;

    /// F9: each entry rule.
    #[test]
    fn f9_each_entry_rule_and_its_reason() {
        let tree = Tree::new(&[
            // JavaScript: bin object, main, module, exports, scripts, vite, extension.
            (
                "apps/cli/package.json",
                r#"{ "name": "@x/expense", "bin": { "expense": "./bin/cli.js" }, "main": "lib/index.js", "scripts": { "start": "node --enable-source-maps src/start.mjs", "dev": "tsx watch src/dev.ts && echo done" } }"#,
            ),
            // A shebang on a file a rule already names keeps the first reason.
            ("apps/cli/bin/cli.js", "#!/usr/bin/env node\n"),
            ("apps/cli/lib/index.ts", ""),
            // A shebang names a file no other rule names.
            (
                "apps/cli/scripts/release.mjs",
                "#!/usr/bin/env node\nconsole.log(1);\n",
            ),
            ("apps/cli/scripts/plain.mjs", "console.log(1);\n"),
            ("apps/cli/src/start.mjs", ""),
            ("apps/cli/src/dev.ts", ""),
            (
                "apps/lib/package.json",
                r#"{ "name": "lib", "module": "esm/index.js", "exports": { ".": { "import": "./esm/entry.js" } } }"#,
            ),
            ("apps/lib/esm/index.js", ""),
            ("apps/lib/esm/entry.js", ""),
            (
                "apps/web/package.json",
                r#"{ "name": "web", "scripts": { "dev": "vite" } }"#,
            ),
            (
                "apps/web/index.html",
                "<html><script type=\"module\" src=\"/src/main.tsx\"></script></html>",
            ),
            ("apps/web/src/main.tsx", ""),
            (
                "apps/ext/package.json",
                r#"{ "name": "ext", "main": "./out/extension.js", "engines": { "vscode": "^1.95.0" } }"#,
            ),
            ("apps/ext/out/extension.ts", ""),
            // The usual extension: its folder `out` is never in the index.
            (
                "apps/ext-usual/package.json",
                r#"{ "name": "ext-usual", "main": "./out/extension.js", "engines": { "vscode": "^1.95.0" } }"#,
            ),
            (
                "apps/ext-usual/tsconfig.json",
                r#"{ "compilerOptions": { "outDir": "out", "rootDir": "src" } }"#,
            ),
            ("apps/ext-usual/src/extension.ts", ""),
            ("apps/ext-usual/src/cli.ts", ""),
            (
                "apps/bare/package.json",
                r#"{ "name": "bare", "bin": "cli.js" }"#,
            ),
            ("apps/bare/cli.js", ""),
            // Conventions: a package with no entry field.
            ("tools/package.json", r#"{ "name": "tools" }"#),
            ("tools/src/index.ts", ""),
            ("tools/bin/run.js", ""),
            ("tools/src/helper.ts", ""),
            // Every other convention, in a package with no entry field.
            (
                "conv/package.json",
                r#"{ "name": "conv", "scripts": { "test": "node --test" } }"#,
            ),
            ("conv/main.js", ""),
            ("conv/cli.ts", ""),
            ("conv/index.mjs", ""),
            ("conv/src/main.ts", ""),
            ("conv/src/cli.ts", ""),
            ("conv/cli/main.js", ""),
            ("conv/cli/index.ts", ""),
            ("conv/cli/cli.js", ""),
            ("conv/cli/other.js", ""),
            ("conv/cmd/serve.ts", ""),
            ("conv/cmd/sub/deep.ts", ""),
            ("conv/lib/util.js", ""),
            // Python.
            (
                "py/pyproject.toml",
                "[project.scripts]\nshop = \"shop.cli:main\"\n",
            ),
            ("py/shop/__init__.py", ""),
            ("py/shop/__main__.py", ""),
            ("py/shop/cli.py", "def main(): pass\n"),
            (
                "py/shop/job.py",
                "if __name__ == \"__main__\":\n    run()\n",
            ),
            (
                "py/setup.py",
                "setup(entry_points={\"console_scripts\": [\"shopctl = shop.ctl:run\"]})\n",
            ),
            ("py/shop/ctl.py", ""),
            ("site/manage.py", ""),
            ("py/tools/fix.py", "#!/usr/bin/env python3\nprint(1)\n"),
            // Rust.
            ("rs/Cargo.toml", "[package]\nname = \"poly-cli\"\n"),
            ("rs/src/lib.rs", ""),
            ("rs/src/main.rs", ""),
            ("rs/src/bin/extra.rs", ""),
            ("rs/examples/demo.rs", ""),
            ("rs/tests/it.rs", ""),
            ("rs/benches/b.rs", ""),
            ("rs/build.rs", ""),
            ("rs/src/attrs.rs", "#![allow(dead_code)]\n"),
            // Go.
            ("go/go.mod", "module example.com/go\n"),
            ("go/cmd/expense/main.go", "package main\n"),
            ("go/cmd/tool/main.go", "package tool\n"),
            ("go/app/run.go", "package main\n"),
            ("go/lib/lib.go", "package lib\n"),
        ]);
        let ctx = tree.ctx();
        let resolver = Resolver::new(&ctx);
        let got: Vec<(String, String, String)> = detect(&ctx, &resolver)
            .into_values()
            .map(|e| (e.path, e.kind, e.reason))
            .collect();
        let want: Vec<(&str, &str, &str)> = vec![
            ("apps/bare/cli.js", "bin", "bin bare in package.json"),
            ("apps/cli/bin/cli.js", "bin", "bin expense in package.json"),
            ("apps/cli/lib/index.ts", "main", "main in package.json"),
            (
                "apps/cli/scripts/release.mjs",
                "shebang",
                "executable script",
            ),
            (
                "apps/cli/src/dev.ts",
                "script",
                "script dev in package.json",
            ),
            (
                "apps/cli/src/start.mjs",
                "script",
                "script start in package.json",
            ),
            (
                "apps/ext-usual/src/extension.ts",
                "extension",
                "VS Code extension main",
            ),
            (
                "apps/ext/out/extension.ts",
                "extension",
                "VS Code extension main",
            ),
            (
                "apps/lib/esm/entry.js",
                "exports",
                "exports in package.json",
            ),
            ("apps/lib/esm/index.js", "module", "module in package.json"),
            (
                "apps/web/src/main.tsx",
                "vite",
                "module script of index.html",
            ),
            ("conv/cli.ts", "convention", "entry file by its name"),
            ("conv/cli/cli.js", "convention", "entry file by its name"),
            ("conv/cli/index.ts", "convention", "entry file by its name"),
            ("conv/cli/main.js", "convention", "entry file by its name"),
            ("conv/cmd/serve.ts", "convention", "entry file by its name"),
            ("conv/index.mjs", "convention", "entry file by its name"),
            ("conv/main.js", "convention", "entry file by its name"),
            ("conv/src/cli.ts", "convention", "entry file by its name"),
            ("conv/src/main.ts", "convention", "entry file by its name"),
            ("go/app/run.go", "go", "package main"),
            ("go/cmd/expense/main.go", "go", "package main"),
            ("go/cmd/tool/main.go", "go", "cmd/tool/main.go"),
            ("py/shop/__main__.py", "python", "__main__.py"),
            ("py/shop/cli.py", "python", "script shop in pyproject.toml"),
            ("py/shop/ctl.py", "python", "script shopctl in setup.py"),
            ("py/shop/job.py", "python", "if __name__ == \"__main__\""),
            ("py/tools/fix.py", "shebang", "executable script"),
            ("rs/build.rs", "build", "build script"),
            ("rs/examples/demo.rs", "example", "example demo"),
            ("rs/src/bin/extra.rs", "bin", "binary extra"),
            ("rs/src/lib.rs", "lib", "library poly_cli"),
            ("rs/src/main.rs", "bin", "binary poly-cli"),
            ("site/manage.py", "python", "manage.py"),
            ("tools/bin/run.js", "convention", "entry file by its name"),
            ("tools/src/index.ts", "convention", "entry file by its name"),
        ];
        let want: Vec<(String, String, String)> = want
            .into_iter()
            .map(|(a, b, c)| (a.to_owned(), b.to_owned(), c.to_owned()))
            .collect();
        assert_eq!(got, want);
    }
}
