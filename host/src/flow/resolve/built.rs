//! What a `package.json` names, and the source each of those files is built from (docs/extension.md
//! section 12.4). People's packages name what their build writes (`dist/index.js`), and the index
//! holds what the build reads. The rules, first to last:
//!
//! 1. the path as written, when it is a source file and no rule below says that a build writes it;
//! 2. `outDir` and `rootDir` of the package's `tsconfig*.json`;
//! 3. what the package's scripts, or its tsup or vite configuration, say they build;
//! 4. the same path below `src/` or the package's folder, when exactly one file fits.
//!
//! Nothing is run, and a name none of them places stays without a source: it is never guessed.
use super::{
    Ctx,
    commands::{Command, commands, is_plain},
    js::{Js, Pkg, main_exports},
    tsconfig::{self, Project, Projects},
};
use crate::flow::{
    files::{ancestors, dir_of, is_test, join, join_relative, name_of},
    scan::{
        is_declaration,
        js::{Literal, objects},
    },
    text::alternatives,
};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};

/// The field of a `package.json` that names a file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Field {
    /// A program, with its name when `bin` is an object.
    Bin(Option<String>),
    Main,
    Module,
    Exports,
    Browser,
    /// The script that starts the file.
    Script(String),
    /// The module script of the `index.html` a script starts vite with.
    Html,
    /// What Next.js takes a file for by its name, where a script starts it: `page`, `route`.
    Next(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Place {
    Source(String),
    /// A program that is there, in no language the map draws.
    Unread,
    /// Data or a style: no code to look for.
    Data,
    /// No rule leads to a source file.
    Missing,
}

/// A file a `package.json` names, as it is written there without `./`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Named {
    pub field: Field,
    pub file: String,
    pub place: Place,
}

const TS: [&str; 4] = ["ts", "tsx", "mts", "cts"];
const JS: [&str; 4] = ["js", "jsx", "mjs", "cjs"];
/// What a package can name that holds no code.
const DATA: [&str; 20] = [
    "css", "scss", "sass", "less", "styl", "json", "jsonc", "json5", "node", "wasm", "svg", "png",
    "jpg", "html", "md", "mdx", "txt", "yml", "yaml", "toml",
];

/// The files of its `app` folder that Next.js loads by their names.
const NEXT_APP: [&str; 18] = [
    "page",
    "route",
    "layout",
    "template",
    "default",
    "loading",
    "error",
    "global-error",
    "not-found",
    "global-not-found",
    "forbidden",
    "unauthorized",
    "sitemap",
    "robots",
    "manifest",
    "icon",
    "opengraph-image",
    "twitter-image",
];
/// Those beside its `app` or `pages` folder.
const NEXT_ROOT: [&str; 4] = [
    "middleware",
    "proxy",
    "instrumentation",
    "instrumentation-client",
];

/// A built file without its extension, and the extension of its module system.
fn split_built(path: &str) -> Option<(&str, &str)> {
    [
        (".d.ts", "js"),
        (".d.mts", "mjs"),
        (".d.cts", "cjs"),
        (".js", "js"),
        (".jsx", "jsx"),
        (".mjs", "mjs"),
        (".cjs", "cjs"),
    ]
    .iter()
    .find_map(|(end, ext)| Some((path.strip_suffix(end)?, *ext)))
    .filter(|(stem, _)| !stem.is_empty() && !stem.ends_with('/'))
}

/// The extensions of the sources of a built file: those tsc writes it from, and those a bundler
/// may.
fn sources_of(ext: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match ext {
        "mjs" => (&["mts"], &["ts", "tsx", "mjs", "js", "jsx", "cts", "cjs"]),
        "cjs" => (&["cts"], &["ts", "tsx", "cjs", "js", "jsx", "mts", "mjs"]),
        "jsx" => (&["tsx"], &["jsx", "ts", "js"]),
        _ => (&["ts", "tsx"], &["js", "jsx", "mts", "cts", "mjs", "cjs"]),
    }
}

/// The paths a name can stand for: Node completes one without an extension.
fn completed(path: &str) -> Vec<String> {
    let mut out = vec![path.to_owned()];
    if split_built(path).is_none() {
        out.push(format!("{path}.js"));
        out.push(join(path, "index.js"));
    }
    out
}

/// How a build calls what it writes into a folder.
#[derive(Clone, Debug)]
enum Names {
    /// By the source's path below the folder that holds all of them, or below the one given.
    Below(Option<String>),
    /// By the source's own name, with a format behind it at times (`kit.es.js`).
    Own,
    /// It has one source: everything there is built from it.
    One,
}

/// One thing a script or a configuration says is built.
#[derive(Clone, Debug)]
enum Build {
    Projects(Vec<Project>),
    File {
        input: String,
        to: String,
    },
    Folder {
        /// The name the build gives a source, when it gives one, and the source.
        inputs: Vec<(Option<String>, String)>,
        to: String,
        names: Names,
    },
}

/// The words of a command: options with their values, and the rest.
#[derive(Default)]
struct Args {
    options: Vec<(String, String)>,
    plain: Vec<String>,
}

impl Args {
    /// `valued` are the options whose value is the next word.
    fn read(words: &[String], valued: &[&str]) -> Args {
        let mut out = Args::default();
        let mut words = words.iter().peekable();
        while let Some(word) = words.next() {
            if !word.starts_with('-') {
                out.plain.push(word.clone());
            } else if let Some((name, value)) = word.split_once('=') {
                out.options.push((name.to_owned(), value.to_owned()));
            } else {
                let takes = valued.contains(&word.as_str()) || word.starts_with("--entry.");
                let value = words.next_if(|next| takes && !next.starts_with('-'));
                out.options
                    .push((word.clone(), value.cloned().unwrap_or_default()));
            }
        }
        out
    }

    fn all<'s>(&'s self, names: &'s [&str]) -> impl Iterator<Item = &'s str> {
        self.options
            .iter()
            .filter(|(name, value)| names.contains(&name.as_str()) && !value.is_empty())
            .map(|(_, value)| value.as_str())
    }

    fn one<'s>(&'s self, names: &'s [&str]) -> Option<&'s str> {
        self.all(names).last()
    }
}

/// What a package says about its own build.
#[derive(Clone, Debug, Default)]
struct Rules {
    /// The projects beside the `package.json`: those its scripts name first, then `tsconfig.json`.
    projects: Vec<Project>,
    builds: Vec<Build>,
    /// The module script of its `index.html`: a page's, built under a name of the bundler's own.
    page: Option<String>,
}

struct Reader<'a> {
    ctx: &'a Ctx<'a>,
    js: &'a Js,
    projects: Projects<'a>,
    rules: HashMap<usize, Rules>,
}

/// What each package of the workspace names, in the order of its fields in section 12.4.
pub fn named(ctx: &Ctx, js: &Js) -> Vec<Vec<Named>> {
    let package_dir = |name: &str| js.package_dir(name);
    let mut reader = Reader {
        ctx,
        js,
        projects: Projects::new(ctx, &package_dir),
        rules: HashMap::new(),
    };
    (0..js.packages.len()).map(|i| reader.package(i)).collect()
}

impl Reader<'_> {
    fn package(&mut self, i: usize) -> Vec<Named> {
        let js = self.js;
        let pkg = &js.packages[i];
        let text = |field: &str| pkg.json.get(field).and_then(Value::as_str);
        let mut out = Vec::new();
        match pkg.json.get("bin") {
            Some(Value::String(file)) => out.extend(self.field(i, Field::Bin(None), file)),
            Some(Value::Object(map)) => {
                for (key, value) in map {
                    if let Some(file) = value.as_str() {
                        out.extend(self.field(i, Field::Bin(Some(key.clone())), file));
                    }
                }
            }
            _ => {}
        }
        for (field, name) in [(Field::Main, "main"), (Field::Module, "module")] {
            if let Some(file) = text(name) {
                out.extend(self.field(i, field, file));
            }
        }
        // One entry, whichever condition leads to it: a condition of the project's own may name the
        // source itself.
        let exports: Vec<Named> = main_exports(&pkg.exports)
            .iter()
            .filter_map(|file| self.field(i, Field::Exports, file))
            .collect();
        let placed = exports
            .iter()
            .position(|n| matches!(n.place, Place::Source(_)));
        out.extend(exports.into_iter().nth(placed.unwrap_or(0)));
        match pkg.json.get("browser") {
            Some(Value::String(file)) => out.extend(self.field(i, Field::Browser, file)),
            // Replacements of files: the one of the package's own file starts it in a browser.
            Some(Value::Object(map)) => {
                let own: Vec<&str> = ["main", "module"].iter().filter_map(|f| text(f)).collect();
                for (key, value) in map {
                    if let Some(file) = value.as_str()
                        && own.iter().any(|o| bare(o) == bare(key))
                    {
                        out.extend(self.field(i, Field::Browser, file));
                    }
                }
            }
            _ => {}
        }
        let mut next: BTreeSet<String> = BTreeSet::new();
        for (name, script) in scripts(pkg) {
            for command in commands(&pkg.dir, script).iter().filter(|c| !c.nested) {
                match started(&command.words) {
                    Some(Started::File(file)) => {
                        out.extend(self.script(i, name, command, file));
                    }
                    Some(Started::Vite) => {
                        if let Some(source) = self.page(&pkg.dir) {
                            out.push(Named {
                                field: Field::Html,
                                file: "index.html".to_owned(),
                                place: Place::Source(source),
                            });
                        }
                    }
                    Some(Started::Next(folder)) => next.extend(
                        command
                            .dir
                            .as_deref()
                            .and_then(|dir| join_relative(dir, folder)),
                    ),
                    None => {}
                }
            }
        }
        for dir in next {
            self.next(&dir, &mut out);
        }
        out
    }

    /// The files Next.js loads by their names in the folder it is started for: those of its `app`
    /// and `pages`, or, when it has neither, of `src/app` and `src/pages`.
    fn next(&self, dir: &str, out: &mut Vec<Named>) {
        let below = |folder: &str| {
            let prefix = format!("{folder}/");
            let from = self.ctx.sources.range(prefix.clone()..);
            from.map(|(path, _)| path.as_str())
                .take_while(move |path| path.starts_with(&prefix))
                .filter(|path| !is_test(path) && !is_declaration(path))
                .filter_map(|path| {
                    let (stem, ext) = path.rsplit_once('.')?;
                    matches!(ext, "ts" | "tsx" | "js" | "jsx").then_some((path, stem))
                })
                .collect::<Vec<_>>()
        };
        let mut found: Vec<(&str, String)> = Vec::new();
        for base in [dir.to_owned(), join(dir, "src")] {
            let (app, pages) = (join(&base, "app"), join(&base, "pages"));
            for (path, stem) in below(&app) {
                // A folder that starts with `_` is the project's own.
                let own = stem[app.len()..].contains("/_");
                if !own && NEXT_APP.contains(&name_of(stem)) {
                    found.push((path, name_of(stem).to_owned()));
                }
            }
            for (path, stem) in below(&pages) {
                let api = stem[pages.len()..].starts_with("/api/");
                found.push((path, if api { "route" } else { "page" }.to_owned()));
            }
            if !found.is_empty() {
                for name in NEXT_ROOT {
                    let files = ["ts", "js"].map(|ext| join(&base, &format!("{name}.{ext}")));
                    let there = files.iter().find_map(|f| self.ctx.sources.get_key_value(f));
                    found.extend(there.map(|(path, _)| (path.as_str(), name.to_owned())));
                }
                break;
            }
        }
        out.extend(found.into_iter().map(|(path, what)| Named {
            field: Field::Next(what),
            file: path.to_owned(),
            place: Place::Source(path.to_owned()),
        }));
    }

    /// The source file the module script of a package's `index.html` is.
    fn page(&self, dir: &str) -> Option<String> {
        let html = self.ctx.configs.get(&join(dir, "index.html"))?;
        self.written(&join_relative(dir, &vite_script(html)?)?)
    }

    /// The file a field of a package names.
    fn field(&mut self, i: usize, field: Field, file: &str) -> Option<Named> {
        let file = bare(file);
        if file.is_empty() {
            return None;
        }
        let program = matches!(field, Field::Bin(_));
        let place = match join_relative(&self.js.packages[i].dir, file) {
            Some(path) => self.place(i, &path, program),
            None => Place::Missing,
        };
        Some(Named {
            field,
            file: file.to_owned(),
            place,
        })
    }

    /// The file a script starts. A word that is no path of a script (`-e`'s program, a package's
    /// name, a tool below `node_modules`) names nothing, and one without an extension only what it
    /// leads to.
    fn script(&mut self, i: usize, name: &str, command: &Command, file: &str) -> Option<Named> {
        let path = join_relative(command.dir.as_deref()?, file)?;
        if !is_plain(file) || file.split('/').any(|part| part == "node_modules") {
            return None;
        }
        let place = self.place(i, &path, true);
        let is_script = name_of(file)
            .rsplit_once('.')
            .is_some_and(|(_, ext)| TS.contains(&ext) || JS.contains(&ext));
        if !is_script && !matches!(place, Place::Source(_)) {
            return None;
        }
        let dir = &self.js.packages[i].dir;
        let below = match dir.is_empty() {
            true => Some(path.as_str()),
            false => path
                .strip_prefix(dir.as_str())
                .and_then(|r| r.strip_prefix('/')),
        };
        Some(Named {
            field: Field::Script(name.to_owned()),
            file: below.unwrap_or(file).to_owned(),
            place,
        })
    }

    fn place(&mut self, i: usize, path: &str, program: bool) -> Place {
        // A root's script starts a file that another package builds.
        let mut packages = vec![i];
        packages.extend(self.js.package_of(path).filter(|owner| *owner != i));
        let written = self.written(path);
        // What lies there as it is named may be the built file itself.
        if written.as_deref().is_none_or(|w| w == path) {
            for i in &packages {
                if let Some(source) = self.stated(*i, path) {
                    return Place::Source(source);
                }
            }
        }
        if let Some(source) = written {
            return Place::Source(source);
        }
        let data = name_of(path)
            .rsplit_once('.')
            .is_some_and(|(_, ext)| DATA.contains(&ext));
        if data {
            return Place::Data;
        }
        if self.ctx.exists(path) {
            return if program { Place::Unread } else { Place::Data };
        }
        packages
            .iter()
            .find_map(|i| self.same_path(*i, path))
            .map_or(Place::Missing, Place::Source)
    }

    fn there(&self, path: String) -> Option<String> {
        self.ctx.sources.contains_key(&path).then_some(path)
    }

    /// The source file a path names as it is written: of a JavaScript name the TypeScript file beside
    /// it first, which is what tsc writes it from in a project without `outDir`.
    fn written(&self, path: &str) -> Option<String> {
        if let Some((stem, ext)) = split_built(path).filter(|_| !is_declaration(path)) {
            return sources_of(ext)
                .0
                .iter()
                .find_map(|e| self.there(format!("{stem}.{e}")))
                .or_else(|| self.there(path.to_owned()));
        }
        let every = || TS.iter().chain(&JS);
        self.there(path.to_owned())
            .or_else(|| every().find_map(|e| self.there(format!("{path}.{e}"))))
            .or_else(|| every().find_map(|e| self.there(join(path, &format!("index.{e}")))))
    }

    /// The source of a built file without its extension: the kinds tsc writes it from first.
    fn source(&self, stem: &str, ext: &str, built: &str) -> Option<String> {
        let (tsc, others) = sources_of(ext);
        tsc.iter()
            .chain(others)
            .map(|e| format!("{stem}.{e}"))
            .filter(|p| p != built)
            .find_map(|p| self.there(p))
    }

    /// Rules 2 and 3: the source the package's projects, scripts and configurations give.
    fn stated(&mut self, i: usize, path: &str) -> Option<String> {
        if !self.rules.contains_key(&i) {
            let rules = self.read(i);
            self.rules.insert(i, rules);
        }
        let rules = &self.rules[&i];
        let names = completed(path);
        let by_project = |projects: &[Project], built: &str| {
            let (_, ext) = split_built(built)?;
            projects
                .iter()
                .filter_map(|p| p.source_of(built))
                .find_map(|stem| self.source(&stem, ext, built))
        };
        names
            .iter()
            .find_map(|built| by_project(&rules.projects, built))
            .or_else(|| {
                rules.builds.iter().find_map(|build| {
                    names.iter().find_map(|built| match build {
                        Build::Projects(projects) => by_project(projects, built),
                        Build::File { input, to } => (to == built).then(|| input.clone()),
                        Build::Folder { inputs, to, names } => {
                            in_folder(inputs, to, names, built).cloned()
                        }
                    })
                })
            })
            .filter(|source| source != path)
    }

    /// Rule 4: `dist/bin/x.js` is `src/bin/x.ts` or `bin/x.ts`, whichever is there alone.
    fn same_path(&self, i: usize, path: &str) -> Option<String> {
        let dir = self.js.packages[i].dir.as_str();
        let page = self.rules.get(&i).and_then(|r| r.page.as_ref());
        completed(path).iter().find_map(|built| {
            let below = match dir.is_empty() {
                true => built.as_str(),
                false => built.strip_prefix(dir)?.strip_prefix('/')?,
            };
            let (stem, ext) = split_built(below)?;
            // The first folder is the build's own, unless it is the source's.
            let rest = match stem.split_once('/') {
                Some((first, rest)) if first != "src" => rest,
                _ => stem,
            };
            let (tsc, others) = sources_of(ext);
            for kinds in [tsc, others] {
                let mut fits: BTreeSet<String> = [join(dir, &join("src", rest)), join(dir, rest)]
                    .iter()
                    .flat_map(|stem| kinds.iter().map(move |e| format!("{stem}.{e}")))
                    .filter_map(|p| self.there(p))
                    .filter(|p| Some(p) != page)
                    .collect();
                if let Some(one) = fits.pop_first() {
                    return fits.is_empty().then_some(one);
                }
            }
            None
        })
    }

    /// Reads what a package says about its build.
    fn read(&mut self, i: usize) -> Rules {
        let js = self.js;
        let pkg = &js.packages[i];
        let mut builds = Vec::new();
        // The configurations `tsc` is run with.
        let mut said: Vec<String> = Vec::new();
        for (_, script) in scripts(pkg) {
            for command in commands(&pkg.dir, script) {
                self.command(&command, &mut said, &mut builds);
            }
        }
        if let Some(tsup) = pkg.json.get("tsup") {
            self.tsup(&pkg.dir, &tsup.to_string(), &mut builds);
        }
        for ext in TS.iter().chain(&JS).chain(&["json"]) {
            let config = |tool: &str| {
                let path = join(&pkg.dir, &format!("{tool}.config.{ext}"));
                self.ctx.configs.get(&path)
            };
            if let Some(text) = config("tsup") {
                self.tsup(&pkg.dir, text, &mut builds);
            }
            if let Some(text) = config("vite") {
                self.vite(&pkg.dir, text, &mut builds);
            }
        }
        let prefix = join(&pkg.dir, "tsconfig");
        let mut beside: Vec<&String> = self
            .ctx
            .configs
            .range(prefix.clone()..)
            .map(|(path, _)| path)
            .take_while(|path| path.starts_with(&prefix))
            .filter(|path| dir_of(path) == pkg.dir)
            .collect();
        beside.sort_by_key(|path| (!said.contains(path), name_of(path) != tsconfig::NAMES[0]));
        let mut order: Vec<usize> = Vec::new();
        for path in beside {
            for project in self.projects.group(path).unwrap_or_default().order {
                if !order.contains(&project) {
                    order.push(project);
                }
            }
        }
        Rules {
            projects: order
                .into_iter()
                .map(|p| self.projects.all[p].clone())
                .collect(),
            builds,
            page: self.page(&pkg.dir),
        }
    }

    /// The source files an entry stands for: a path, or a pattern.
    fn inputs(&self, dir: &str, text: &str) -> Vec<String> {
        if !text.contains(['*', '?', '{']) {
            return join_relative(dir, text)
                .and_then(|path| self.there(path))
                .into_iter()
                .collect();
        }
        let mut out = Vec::new();
        for pattern in alternatives(text) {
            let Some(pattern) = join_relative(dir, &pattern) else {
                continue;
            };
            let fixed = pattern.find(['*', '?']).unwrap_or(pattern.len());
            let folder = &pattern[..pattern[..fixed].rfind('/').map_or(0, |at| at + 1)];
            out.extend(
                self.ctx
                    .sources
                    .range(folder.to_owned()..)
                    .take_while(|(path, _)| path.starts_with(folder))
                    .filter(|(path, source)| {
                        source.lang.is_script()
                            && !is_declaration(path)
                            && tsconfig::glob(&pattern, path, false)
                    })
                    .map(|(path, _)| path.clone()),
            );
        }
        out
    }

    /// The entries of a command line or a configuration: `(name, text)`.
    fn entries(
        &self,
        dir: &str,
        list: &[(Option<String>, String)],
    ) -> Vec<(Option<String>, String)> {
        let mut out: Vec<(Option<String>, String)> = Vec::new();
        for (name, text) in list {
            match text.strip_prefix('!') {
                Some(left_out) => {
                    let gone = self.inputs(dir, left_out);
                    out.retain(|(_, path)| !gone.contains(path));
                }
                None => {
                    for path in self.inputs(dir, text) {
                        out.push((name.clone(), path));
                    }
                }
            }
        }
        out
    }

    /// What one command builds, when it says so in its words.
    fn command(&mut self, command: &Command, said: &mut Vec<String>, builds: &mut Vec<Build>) {
        let Some(dir) = command.dir.as_deref() else {
            return;
        };
        let words = &command.words;
        let known = ["esbuild", "tsup", "tsup-node", "rollup", "bun", "tsc"];
        let Some((at, tool)) = words
            .iter()
            .enumerate()
            .find_map(|(at, w)| Some((at, *known.iter().find(|k| **k == name_of(w))?)))
        else {
            return;
        };
        let rest = &words[at + 1..];
        let place = |to: Option<&str>| to.and_then(|to| join_relative(dir, to));
        let unnamed = |list: &[String]| -> Vec<(Option<String>, String)> {
            list.iter().map(|text| (None, text.clone())).collect()
        };
        let (list, file, folder, names) = match tool {
            "esbuild" => {
                let args = Args::read(rest, &[]);
                // `out=src/in.ts` gives the built file its name.
                let list = args
                    .plain
                    .iter()
                    .map(|word| match word.split_once('=') {
                        Some((name, path)) => (Some(name.to_owned()), path.to_owned()),
                        None => (None, word.clone()),
                    })
                    .collect();
                (
                    list,
                    place(args.one(&["--outfile"])),
                    place(args.one(&["--outdir"])),
                    Names::Below(place(args.one(&["--outbase"]))),
                )
            }
            "tsup" | "tsup-node" => {
                let args = Args::read(
                    rest,
                    &[
                        "-d",
                        "--out-dir",
                        "--outDir",
                        "--entry",
                        "--format",
                        "--target",
                        "--config",
                        "--tsconfig",
                        "--inject",
                        "--external",
                        "--loader",
                        "--platform",
                        "--onSuccess",
                    ],
                );
                let mut list = unnamed(&args.plain);
                for (name, value) in &args.options {
                    if name == "--entry" {
                        list.push((None, value.clone()));
                    } else if let Some(name) = name.strip_prefix("--entry.") {
                        list.push((Some(name.to_owned()), value.clone()));
                    }
                }
                let to = args.one(&["-d", "--out-dir", "--outDir"]).unwrap_or("dist");
                (list, None, place(Some(to)), Names::Below(None))
            }
            "rollup" => {
                let args = Args::read(
                    rest,
                    &[
                        "-i",
                        "--input",
                        "-o",
                        "--file",
                        "-d",
                        "--dir",
                        "-f",
                        "--format",
                        "-c",
                        "--config",
                        "-n",
                        "--name",
                        "-p",
                        "--plugin",
                        "-e",
                        "--external",
                        "-g",
                        "--globals",
                    ],
                );
                let mut list = unnamed(&args.plain);
                list.extend(
                    args.all(&["-i", "--input"])
                        .map(|text| (None, text.to_owned())),
                );
                (
                    list,
                    place(args.one(&["-o", "--file"])),
                    place(args.one(&["-d", "--dir"])),
                    Names::Own,
                )
            }
            "bun" if rest.first().is_some_and(|word| word == "build") => {
                let args = Args::read(
                    &rest[1..],
                    &[
                        "--outdir",
                        "--outfile",
                        "--target",
                        "--format",
                        "--root",
                        "-e",
                        "--external",
                        "--entry-naming",
                        "--define",
                    ],
                );
                (
                    unnamed(&args.plain),
                    place(args.one(&["--outfile"])),
                    place(args.one(&["--outdir"])),
                    Names::Below(place(args.one(&["--root"]))),
                )
            }
            "tsc" => return self.tsc(dir, rest, said, builds),
            _ => return,
        };
        let inputs = self.entries(dir, &list);
        if let ([(_, input)], Some(to)) = (inputs.as_slice(), file) {
            builds.push(Build::File {
                input: input.clone(),
                to,
            });
        } else if let Some(to) = folder {
            builds.push(Build::Folder { inputs, to, names });
        }
    }

    /// `tsc -p <project>`, `tsc -b <projects>` and the folders its command line gives.
    fn tsc(&mut self, dir: &str, rest: &[String], said: &mut Vec<String>, builds: &mut Vec<Build>) {
        let args = Args::read(
            rest,
            &[
                "-p",
                "--project",
                "--outDir",
                "--rootDir",
                "-t",
                "--target",
                "-m",
                "--module",
                "--moduleResolution",
                "--declarationDir",
            ],
        );
        let has = |names: &[&str]| {
            args.options
                .iter()
                .any(|(n, _)| names.contains(&n.as_str()))
        };
        // A type check builds nothing.
        if has(&["--noEmit"]) {
            return;
        }
        let build = has(&["-b", "--build"]);
        let mut configs: Vec<&str> = args.all(&["-p", "--project"]).collect();
        if build {
            configs.extend(args.plain.iter().map(String::as_str));
        }
        if configs.is_empty() {
            configs.push(".");
        }
        let place = |name: &str| args.one(&[name]).and_then(|to| join_relative(dir, to));
        let (out_dir, root_dir) = (place("--outDir"), place("--rootDir"));
        for config in configs {
            let Some(mut path) = join_relative(dir, config) else {
                continue;
            };
            if !path.ends_with(".json") {
                path = join(&path, tsconfig::NAMES[0]);
            }
            let order = if build {
                self.projects.group(&path).unwrap_or_default().order
            } else {
                self.projects.project(&path).into_iter().collect()
            };
            if order.is_empty() {
                continue;
            }
            let projects = order
                .into_iter()
                .map(|p| self.projects.all[p].with_folders(&out_dir, &root_dir))
                .collect();
            builds.push(Build::Projects(projects));
            said.push(path);
        }
    }

    /// The `entry` of a tsup configuration, where it stands as a plain text.
    fn tsup(&self, dir: &str, text: &str, builds: &mut Vec<Build>) {
        for config in objects(text) {
            let Some(list) = config.get("entry").map(entry_texts) else {
                continue;
            };
            let Some(to) = folder_of(dir, config.get("outDir")) else {
                continue;
            };
            builds.push(Build::Folder {
                inputs: self.entries(dir, &list),
                to,
                names: Names::Below(None),
            });
        }
    }

    /// `build.lib.entry` of a vite configuration, where it stands as a plain text.
    fn vite(&self, dir: &str, text: &str, builds: &mut Vec<Build>) {
        for config in objects(text) {
            let Some(build) = config.get("build").filter(|_| config.get("root").is_none()) else {
                continue;
            };
            let Some(list) = build
                .get("lib")
                .and_then(|l| l.get("entry"))
                .map(entry_texts)
            else {
                continue;
            };
            let Some(to) = folder_of(dir, build.get("outDir")) else {
                continue;
            };
            let names = if list.len() == 1 {
                Names::One
            } else {
                Names::Own
            };
            builds.push(Build::Folder {
                inputs: self.entries(dir, &list),
                to,
                names,
            });
        }
    }
}

/// A path as a manifest writes it, without `./`.
fn bare(file: &str) -> &str {
    file.trim_start_matches("./")
}

fn scripts(pkg: &Pkg) -> impl Iterator<Item = (&String, &str)> {
    pkg.json
        .get("scripts")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(name, script)| Some((name, script.as_str()?)))
}

/// The folder a configuration builds into: `dist` when it says none, `None` when it computes one.
fn folder_of(dir: &str, value: Option<&Literal>) -> Option<String> {
    match value {
        None => join_relative(dir, "dist"),
        Some(Literal::Text(to)) => join_relative(dir, to),
        Some(_) => None,
    }
}

/// The texts of an `entry`: one, a list, or an object that names each.
fn entry_texts(entry: &Literal) -> Vec<(Option<String>, String)> {
    let text = |name: Option<&String>, value: &Literal| match value {
        Literal::Text(text) => Some((name.cloned(), text.clone())),
        _ => None,
    };
    match entry {
        Literal::List(items) => items.iter().filter_map(|item| text(None, item)).collect(),
        Literal::Object(items) => items.iter().filter_map(|(k, v)| text(Some(k), v)).collect(),
        one => text(None, one).into_iter().collect(),
    }
}

/// The source of a built file in the folder a build writes to.
fn in_folder<'i>(
    inputs: &'i [(Option<String>, String)],
    to: &str,
    names: &Names,
    built: &str,
) -> Option<&'i String> {
    let below = match to.is_empty() {
        true => built,
        false => built.strip_prefix(to)?.strip_prefix('/')?,
    };
    let (stem, _) = split_built(below)?;
    if let (Names::One, [(_, only)]) = (names, inputs) {
        return Some(only);
    }
    // The folder that holds every source.
    let shared = || {
        let mut dirs = inputs.iter().map(|(_, path)| dir_of(path));
        let first = dirs.next().unwrap_or("");
        dirs.fold(first, |shared, dir| {
            std::iter::once(shared)
                .chain(ancestors(shared))
                .find(|s| {
                    s.is_empty()
                        || dir
                            .strip_prefix(*s)
                            .is_some_and(|r| r.is_empty() || r.starts_with('/'))
                })
                .unwrap_or("")
        })
        .to_owned()
    };
    inputs
        .iter()
        .find(|(name, path)| {
            let without = path.rsplit_once('.').map_or(path.as_str(), |(s, _)| s);
            match (name, names) {
                (Some(name), Names::Below(_)) => stem == name,
                (name, Names::One | Names::Own) => {
                    let name = name.as_deref().unwrap_or(name_of(without));
                    stem.strip_prefix(name)
                        .is_some_and(|r| r.is_empty() || r.starts_with('.'))
                }
                (None, Names::Below(base)) => {
                    let base = base.clone().unwrap_or_else(shared);
                    join(&base, stem) == without
                }
            }
        })
        .map(|(_, path)| path)
}

/// What a command of a script starts.
#[derive(Debug, PartialEq, Eq)]
enum Started<'a> {
    File(&'a str),
    Vite,
    /// Next.js, for the folder given or the one the command runs in.
    Next(&'a str),
}

/// The file a command runs with `node`, `tsx` or `ts-node`, or `vite`, or `next`.
fn started(words: &[String]) -> Option<Started<'_>> {
    let at = words
        .iter()
        .position(|w| !w.contains('=') && !matches!(w.as_str(), "npx" | "exec" | "cross-env"))?;
    match words[at].as_str() {
        program @ ("node" | "tsx" | "ts-node") => {
            // `tsx watch <file>` runs the file and watches it.
            let watch = program == "tsx" && words.get(at + 1).is_some_and(|w| w == "watch");
            let mut rest = words[at + 1 + usize::from(watch)..].iter();
            while let Some(word) = rest.next() {
                match word.as_str() {
                    // Modules loaded before the file, and settings.
                    "-r"
                    | "--require"
                    | "--import"
                    | "--loader"
                    | "--experimental-loader"
                    | "-C"
                    | "--conditions"
                    | "-P"
                    | "--project"
                    | "--tsconfig" => {
                        rest.next();
                    }
                    // A program in the words themselves.
                    "-e" | "--eval" | "-p" | "--print" => return None,
                    option if option.starts_with('-') => {}
                    file => return Some(Started::File(file)),
                }
            }
            None
        }
        "vite" => Some(Started::Vite),
        // `next` alone is `next dev`.
        "next" => {
            let valued = ["-p", "--port", "-H", "--hostname", "--keepAliveTimeout"];
            let args = Args::read(&words[at + 1..], &valued);
            let folder = match args.plain.first().map(String::as_str) {
                None => ".",
                Some("dev" | "build" | "start") => {
                    let given = words[at + 1..]
                        .iter()
                        .find(|w| args.plain.get(1) == Some(*w));
                    given.map_or(".", String::as_str)
                }
                Some(_) => return None,
            };
            Some(Started::Next(folder))
        }
        _ => None,
    }
}

/// The module script of an `index.html`: `<script type="module" src="…">`.
fn vite_script(html: &str) -> Option<String> {
    let mut rest = html;
    while let Some(at) = rest.find("<script") {
        let tag_end = rest[at..].find('>').map_or(rest.len(), |e| at + e);
        let tag = &rest[at..tag_end];
        rest = &rest[tag_end.min(rest.len())..];
        if !tag.contains("module") {
            continue;
        }
        let Some(src_at) = tag.find("src=") else {
            continue;
        };
        let value = &tag[src_at + 4..];
        let quote = value.chars().next()?;
        if quote != '"' && quote != '\'' {
            continue;
        }
        let end = value[1..].find(quote)?;
        return Some(value[1..1 + end].to_owned());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_commands() {
        let read = |script: &str| -> Vec<String> {
            commands("", script)
                .iter()
                .filter_map(|c| match started(&c.words)? {
                    Started::File(file) => Some(file.to_owned()),
                    Started::Vite => Some("vite".to_owned()),
                    Started::Next(folder) => Some(format!("next in {folder}")),
                })
                .collect()
        };
        assert_eq!(
            read("NODE_ENV=x node --test test/a.js && vite build"),
            ["test/a.js", "vite"]
        );
        assert_eq!(
            read("npx tsx watch src/dev.ts; ts-node a.ts"),
            ["src/dev.ts", "a.ts"]
        );
        assert_eq!(
            read("node -r dotenv/config --enable-source-maps a.js b.js; node -e 'x()' c.js"),
            ["a.js"]
        );
        assert_eq!(
            read("cross-env A=1 next dev -p 3000 web && next build && next --turbo; next lint"),
            ["next in web", "next in .", "next in ."]
        );
        assert_eq!(read("npm run build && echo node"), Vec::<String>::new());
        assert_eq!(
            vite_script("<script src=\"a.js\"></script><script type='module' src='/m.ts'>"),
            Some("/m.ts".to_owned())
        );
    }
}
