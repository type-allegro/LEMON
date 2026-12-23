//! `tsconfig.json` and `jsconfig.json` (docs/extension.md section 12.3): `extends`, `baseUrl`,
//! `paths`, and which project of `references` a file belongs to by `files`, `include` and `exclude`.
use super::Ctx;
use crate::flow::{
    files::{ancestors, dir_of, join, join_relative, name_of},
    text::jsonc,
};
use serde_json::Value;
use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap, HashSet},
};

/// One project: what its configuration says, with `extends` followed.
#[derive(Clone, Debug, Default)]
pub struct Project {
    pub base_url: Option<String>,
    pub paths: Vec<(String, Vec<String>)>,
    pub paths_base: String,
    files: Option<Vec<String>>,
    include: Option<Vec<String>>,
    exclude: Option<Vec<String>>,
    /// The configuration files its `references` name. `extends` does not hand them down.
    references: Vec<String>,
    allow_js: bool,
    out_dir: Option<String>,
    root_dir: Option<String>,
    declaration_dir: Option<String>,
}

/// The projects a nearest `tsconfig.json` stands for: the referenced ones in the order `tsc -b`
/// builds them, then its own.
#[derive(Clone, Debug, Default)]
pub struct Group {
    pub order: Vec<usize>,
}

/// Folders a wildcard never enters.
const NEVER: [&str; 3] = ["node_modules", "bower_components", "jspm_packages"];

const TS_FILES: [&str; 4] = [".ts", ".tsx", ".mts", ".cts"];

/// The names of configuration files, the first of a folder counts.
pub const NAMES: [&str; 2] = ["tsconfig.json", "jsconfig.json"];

/// `*` and `?` inside one name; every other character is itself (`app/[id]` is a folder's name).
fn wild(pattern: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while t < text.len() {
        match pattern.get(p) {
            Some(b'*') => {
                star = Some((p, t));
                p += 1;
            }
            Some(c) if *c == b'?' || *c == text[t] => {
                p += 1;
                t += 1;
            }
            _ => match star {
                Some((sp, st)) => {
                    p = sp + 1;
                    t = st + 1;
                    star = Some((sp, st + 1));
                }
                None => return false,
            },
        }
    }
    pattern[p..].iter().all(|c| *c == b'*')
}

/// Whether a path matches an `include` pattern (whole), or an `exclude` pattern (a prefix of the
/// path is enough).
fn matches(pattern: &[&str], path: &[&str], exclude: bool) -> bool {
    match pattern.split_first() {
        None => path.is_empty() || exclude,
        Some((&"**", rest)) => {
            let mut k = 0;
            loop {
                if matches(rest, &path[k..], exclude) {
                    return true;
                }
                // The folders `**` spans are neither hidden nor package folders.
                let open = path.len() > k + 1
                    && (exclude || !path[k].starts_with('.') && !NEVER.contains(&path[k]));
                if !open {
                    return exclude && rest.is_empty();
                }
                k += 1;
            }
        }
        Some((first, rest)) => {
            let Some((name, below)) = path.split_first() else {
                return false;
            };
            let hidden = !exclude
                && first.starts_with(['*', '?'])
                && (name.starts_with('.') || !below.is_empty() && NEVER.contains(name));
            !hidden && wild(first.as_bytes(), name.as_bytes()) && matches(rest, below, exclude)
        }
    }
}

/// Whether a file is one a pattern of `include` or `exclude` names.
pub fn glob(pattern: &str, path: &str, exclude: bool) -> bool {
    let mut parts: Vec<&str> = pattern.split('/').filter(|p| !p.is_empty()).collect();
    // `src` means everything below it, `src/a.ts` the file.
    let folder = parts.last().is_none_or(|l| !l.contains(['*', '?', '.']));
    if !exclude && folder {
        parts.push("**");
        parts.push("*");
    }
    matches(&parts, &path.split('/').collect::<Vec<_>>(), exclude)
}

impl Project {
    /// Whether the project's `files`, `include` and `exclude` hold a file. `lenient` takes a JavaScript
    /// file in a project without `allowJs` too: a bundler reads it with the same paths.
    fn includes(&self, dir: &str, path: &str, lenient: bool) -> bool {
        if self
            .files
            .as_ref()
            .is_some_and(|f| f.iter().any(|f| f == path))
        {
            return true;
        }
        let script = TS_FILES.iter().any(|e| path.ends_with(e));
        if !script && !self.allow_js && !lenient {
            return false;
        }
        let whole = [join(dir, "**/*")];
        let include: &[String] = match (&self.include, &self.files) {
            (Some(list), _) => list,
            (None, None) => &whole,
            (None, Some(_)) => return false,
        };
        if !include.iter().any(|p| glob(p, path, false)) {
            return false;
        }
        match &self.exclude {
            Some(list) => !list.iter().any(|p| glob(p, path, true)),
            None => ![&self.out_dir, &self.declaration_dir]
                .into_iter()
                .flatten()
                .any(|d| !d.is_empty() && glob(d, path, true)),
        }
    }

    /// The project as `tsc --outDir … --rootDir …` builds it.
    pub fn with_folders(&self, out_dir: &Option<String>, root_dir: &Option<String>) -> Project {
        Project {
            out_dir: out_dir.clone().or_else(|| self.out_dir.clone()),
            root_dir: root_dir.clone().or_else(|| self.root_dir.clone()),
            ..self.clone()
        }
    }

    /// The source a built file comes from, without its extension: `dist/a.js` → `src/a` with
    /// `outDir` `dist` and `rootDir` `src`, or with the one folder `include` names.
    pub fn source_of(&self, built: &str) -> Option<String> {
        let out = self.out_dir.as_deref().filter(|o| !o.is_empty())?;
        let rest = built.strip_prefix(out)?.strip_prefix('/')?;
        let root = match (&self.root_dir, &self.include) {
            (Some(dir), _) => dir.clone(),
            (None, Some(list)) => {
                let mut dirs = list.iter().map(|p| {
                    let fixed: Vec<&str> = p
                        .split('/')
                        .take_while(|s| !s.contains(['*', '?', '.']))
                        .collect();
                    fixed.join("/")
                });
                let first = dirs.next()?;
                dirs.all(|d| d == first).then_some(first)?
            }
            _ => return None,
        };
        let stem = [".d.ts", ".js", ".mjs", ".cjs"]
            .iter()
            .find_map(|e| rest.strip_suffix(e))?;
        Some(join(&root, stem))
    }

    /// The candidates of `paths` for a specifier: the exact pattern first, then the pattern with
    /// the longest prefix before `*`. `None` when no pattern matches; the pattern `*` matches
    /// every name and says nothing about one.
    pub fn paths_targets(&self, spec: &str) -> Option<Vec<String>> {
        let base = self.base_url.as_deref().unwrap_or(&self.paths_base);
        if let Some((_, targets)) = self.paths.iter().find(|(p, _)| p == spec) {
            return Some(
                targets
                    .iter()
                    .filter_map(|t| join_relative(base, t))
                    .collect(),
            );
        }
        let mut best: Option<(&str, &Vec<String>, &str)> = None;
        for (pattern, targets) in &self.paths {
            let Some((prefix, suffix)) = pattern.split_once('*') else {
                continue;
            };
            if spec.len() >= prefix.len() + suffix.len()
                && spec.starts_with(prefix)
                && spec.ends_with(suffix)
                && best.is_none_or(|(p, _, _)| prefix.len() > p.len())
            {
                let star = &spec[prefix.len()..spec.len() - suffix.len()];
                best = Some((prefix, targets, star));
            }
        }
        best.map(|(_, targets, star)| {
            targets
                .iter()
                .filter_map(|t| join_relative(base, &t.replacen('*', star, 1)))
                .collect()
        })
    }

    /// Whether a pattern other than `*` speaks of the specifier.
    pub fn names(&self, spec: &str) -> bool {
        self.paths.iter().any(|(p, _)| match p.split_once('*') {
            Some((prefix, suffix)) => {
                !(prefix.is_empty() && suffix.is_empty())
                    && spec.len() >= prefix.len() + suffix.len()
                    && spec.starts_with(prefix)
                    && spec.ends_with(suffix)
            }
            None => p == spec,
        })
    }
}

/// The configurations of a workspace, each read once.
pub struct Projects<'a> {
    ctx: &'a Ctx<'a>,
    /// The folder of a workspace package by its name, for `extends: "@acme/tsconfig/base.json"`.
    package_dir: &'a dyn Fn(&str) -> Option<String>,
    pub all: Vec<Project>,
    dirs: Vec<String>,
    by_path: BTreeMap<String, Option<usize>>,
    /// What each file of a chain of `extends` gave, by the file and the folder of the chain's
    /// first one: a base that several name is read once. `None` while it is read, so a circle ends.
    bases: RefCell<HashMap<(String, String), Option<Project>>>,
}

impl<'a> Projects<'a> {
    pub fn new(ctx: &'a Ctx<'a>, package_dir: &'a dyn Fn(&str) -> Option<String>) -> Projects<'a> {
        Projects {
            ctx,
            package_dir,
            all: Vec::new(),
            dirs: Vec::new(),
            by_path: BTreeMap::new(),
            bases: RefCell::default(),
        }
    }

    pub fn project(&mut self, path: &str) -> Option<usize> {
        if let Some(i) = self.by_path.get(path) {
            return *i;
        }
        let project = self.load(path, dir_of(path), 0);
        let i = project.map(|p| {
            self.all.push(p);
            self.dirs.push(dir_of(path).to_owned());
            self.all.len() - 1
        });
        self.by_path.insert(path.to_owned(), i);
        i
    }

    /// The projects of a configuration file: its references first, each after its own
    /// references, as `tsc -b` builds them.
    pub fn group(&mut self, path: &str) -> Option<Group> {
        let mut group = Group::default();
        let mut seen = HashSet::new();
        self.visit(path, &mut group, &mut seen);
        (!group.order.is_empty()).then_some(group)
    }

    fn visit(&mut self, path: &str, group: &mut Group, seen: &mut HashSet<String>) {
        if !seen.insert(path.to_owned()) {
            return;
        }
        let Some(i) = self.project(path) else {
            return;
        };
        for reference in self.all[i].references.clone() {
            self.visit(&reference, group, seen);
        }
        group.order.push(i);
    }

    /// The first project of a group that includes the file.
    pub fn owner(&self, group: &Group, path: &str) -> Option<usize> {
        [false, true].into_iter().find_map(|lenient| {
            group
                .order
                .iter()
                .copied()
                .find(|i| self.all[*i].includes(&self.dirs[*i], path, lenient))
        })
    }

    /// Loads a configuration file and the chain of `extends` below it. `top` is the folder of the
    /// file the chain starts from: `${configDir}`.
    fn load(&self, path: &str, top: &str, depth: u32) -> Option<Project> {
        let key = (path.to_owned(), top.to_owned());
        if let Some(known) = self.bases.borrow().get(&key) {
            return known.clone();
        }
        self.bases.borrow_mut().insert(key.clone(), None);
        let project = self.read(path, top, depth);
        self.bases.borrow_mut().insert(key, project.clone());
        project
    }

    fn read(&self, path: &str, top: &str, depth: u32) -> Option<Project> {
        if depth > 8 {
            return None;
        }
        let json = jsonc(&self.ctx.config_text(path)?)?;
        let dir = dir_of(path);
        let place = |text: &str| match text.strip_prefix("${configDir}") {
            Some(rest) => join_relative(top, rest),
            None => join_relative(dir, text),
        };
        let places = |value: Option<&Value>| -> Option<Vec<String>> {
            Some(
                value?
                    .as_array()?
                    .iter()
                    .filter_map(Value::as_str)
                    .filter_map(place)
                    .collect(),
            )
        };
        let mut project = Project::default();
        let extends: Vec<&str> = match json.get("extends") {
            Some(Value::String(s)) => vec![s],
            Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        for ext in extends {
            let Some(base) = self
                .extends_path(dir, ext)
                .and_then(|target| self.load(&target, top, depth + 1))
            else {
                continue;
            };
            if !base.paths.is_empty() {
                project.paths = base.paths;
                project.paths_base = base.paths_base;
            }
            project.base_url = base.base_url.or(project.base_url);
            project.files = base.files.or(project.files);
            project.include = base.include.or(project.include);
            project.exclude = base.exclude.or(project.exclude);
            project.out_dir = base.out_dir.or(project.out_dir);
            project.root_dir = base.root_dir.or(project.root_dir);
            project.declaration_dir = base.declaration_dir.or(project.declaration_dir);
            project.allow_js |= base.allow_js;
        }
        let options = json.get("compilerOptions");
        let option = |name: &str| options.and_then(|o| o.get(name));
        let folder = |name: &str| option(name).and_then(Value::as_str).and_then(place);
        project.base_url = folder("baseUrl").or(project.base_url);
        project.out_dir = folder("outDir").or(project.out_dir);
        project.root_dir = folder("rootDir").or(project.root_dir);
        project.declaration_dir = folder("declarationDir").or(project.declaration_dir);
        project.files = places(json.get("files")).or(project.files);
        project.include = places(json.get("include")).or(project.include);
        project.exclude = places(json.get("exclude")).or(project.exclude);
        let js = ["allowJs", "checkJs"]
            .iter()
            .find_map(|n| option(n).and_then(Value::as_bool));
        project.allow_js = js.unwrap_or(project.allow_js || name_of(path) == "jsconfig.json");
        if let Some(paths) = option("paths").and_then(Value::as_object) {
            project.paths = paths
                .iter()
                .map(|(k, v)| {
                    let targets = v
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(|t| match t.strip_prefix("${configDir}/") {
                            // From the folder of the paths: up to the root, then down.
                            Some(rest) => {
                                let up =
                                    "../".repeat(dir.split('/').filter(|p| !p.is_empty()).count());
                                format!("{up}{}", join(top, rest))
                            }
                            None => t.to_owned(),
                        })
                        .collect();
                    (k.clone(), targets)
                })
                .collect();
            project.paths_base = dir.to_owned();
        }
        project.references = json
            .get("references")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|r| r.get("path").and_then(Value::as_str))
            .filter_map(|p| join_relative(dir, p))
            .map(|p| {
                if p.ends_with(".json") {
                    p
                } else {
                    join(&p, "tsconfig.json")
                }
            })
            .collect();
        Some(project)
    }

    /// The file an `extends` value names: relative to the configuration, in a package of the
    /// workspace, or in a package of `node_modules`. As TypeScript, it takes `\` for `/`.
    fn extends_path(&self, dir: &str, ext: &str) -> Option<String> {
        let ext = &ext.replace('\\', "/");
        let read = |p: &str| p.ends_with(".json") && self.ctx.config_text(p).is_some();
        let from = |base: String| {
            [
                base.clone(),
                format!("{base}.json"),
                join(&base, "tsconfig.json"),
            ]
            .into_iter()
            .find(|p| read(p))
        };
        if ext.starts_with("./") || ext.starts_with("../") {
            let p = join_relative(dir, ext)?;
            return [p.clone(), format!("{p}.json")]
                .into_iter()
                .find(|p| read(p));
        }
        let (name, sub) = super::js::split_package(ext);
        if let Some(found) = (self.package_dir)(name)
            .and_then(|d| join_relative(&d, sub))
            .and_then(from)
        {
            return Some(found);
        }
        ancestors(&join(dir, "x")).find_map(|d| from(join(d, &format!("node_modules/{ext}"))))
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::Tree;
    use super::*;

    #[test]
    fn include_and_exclude_match_as_in_typescript() {
        for (pattern, path, want) in [
            ("src", "src/a/b.ts", true),
            ("src", "srcs/a.ts", false),
            ("src/**/*", "src/a.ts", true),
            ("src/*", "src/a/b.ts", false),
            ("src/*.ts", "src/a.ts", true),
            ("**/*.spec.ts", "a/b/c.spec.ts", true),
            ("**/*", ".next/types/a.ts", false),
            (".next/types/**/*.ts", ".next/types/a.ts", true),
            ("**/*", "a/node_modules/x/i.ts", false),
            ("app/[id]/page.tsx", "app/[id]/page.tsx", true),
            ("vite.config.ts", "vite.config.ts", true),
            ("a?.ts", "ab.ts", true),
        ] {
            assert_eq!(glob(pattern, path, false), want, "{pattern} {path}");
        }
        for (pattern, path, want) in [
            ("src/old", "src/old/a.ts", true),
            ("src/old", "src/older.ts", false),
            ("**/*.spec.ts", "src/a.spec.ts", true),
            ("**/fixtures", "a/b/fixtures/c/d.ts", true),
            ("node_modules", "src/a.ts", false),
            ("src/**", "src/a/b.ts", true),
        ] {
            assert_eq!(glob(pattern, path, true), want, "exclude {pattern} {path}");
        }
    }

    #[test]
    fn a_group_is_the_references_in_build_order_then_itself() {
        let tree = Tree::new(&[
            (
                "tsconfig.json",
                r#"{ "files": [], "references": [{ "path": "a" }, { "path": "./tsconfig.node.json" }, { "path": "gone" }] }"#,
            ),
            // The two reference each other: read once each.
            (
                "a/tsconfig.json",
                r#"{ "references": [{ "path": "../b" }] }"#,
            ),
            (
                "b/tsconfig.json",
                r#"{ "references": [{ "path": "../a" }], "compilerOptions": { "allowJs": true } }"#,
            ),
            (
                "tsconfig.node.json",
                r#"{ "extends": ["./tsconfig.base", "@acme/ts/tsconfig.strict.json"], "include": ["*.config.ts"] }"#,
            ),
            (
                "tsconfig.base.json",
                r#"{ "compilerOptions": { "outDir": "${configDir}/dist" }, "files": ["x.ts"] }"#,
            ),
            (
                "ts/tsconfig.strict.json",
                r#"{ "compilerOptions": { "rootDir": "${configDir}/src" } }"#,
            ),
        ]);
        let ctx = tree.ctx();
        let dir = |name: &str| (name == "@acme/ts").then(|| "ts".to_owned());
        let mut projects = Projects::new(&ctx, &dir);
        let group = projects.group("tsconfig.json").unwrap();
        let of = |projects: &mut Projects, path: &str| projects.project(path).unwrap();
        let want: Vec<usize> = [
            "b/tsconfig.json",
            "a/tsconfig.json",
            "tsconfig.node.json",
            "tsconfig.json",
        ]
        .iter()
        .map(|p| of(&mut projects, p))
        .collect();
        assert_eq!(group.order, want);
        for (path, owner) in [
            ("a/x.ts", Some("a/tsconfig.json")),
            // Only b allows JavaScript; without such a project the first that matches takes it.
            ("b/x.js", Some("b/tsconfig.json")),
            ("a/x.js", Some("a/tsconfig.json")),
            ("vite.config.ts", Some("tsconfig.node.json")),
            ("x.ts", Some("tsconfig.node.json")),
            ("src/lost.ts", None),
        ] {
            let owner = owner.map(|p| of(&mut projects, p));
            assert_eq!(projects.owner(&group, path), owner, "{path}");
        }
        let node = of(&mut projects, "tsconfig.node.json");
        assert_eq!(
            projects.all[node].source_of("dist/lib/a.js").as_deref(),
            Some("src/lib/a")
        );
        assert_eq!(projects.all[node].source_of("other/a.js"), None);
    }

    /// Windows writes `..\base.json`; no way of writing it leaves the repository.
    #[test]
    fn an_extends_value_with_backslashes_is_the_same_path() {
        let tree = Tree::new(&[
            (
                "a/tsconfig.json",
                r#"{ "extends": "..\\tsconfig.base.json" }"#,
            ),
            (
                "tsconfig.base.json",
                r#"{ "compilerOptions": { "baseUrl": "lib" } }"#,
            ),
            (
                "out/tsconfig.json",
                r#"{ "extends": ["..\\..\\tsconfig.base.json", "x\\..\\..\\..\\tsconfig.base.json"] }"#,
            ),
        ]);
        let ctx = tree.ctx();
        let mut projects = Projects::new(&ctx, &|_| None);
        let a = projects.project("a/tsconfig.json").unwrap();
        assert_eq!(projects.all[a].base_url.as_deref(), Some("lib"));
        let out = projects.project("out/tsconfig.json").unwrap();
        assert_eq!(projects.all[out].base_url, None);
    }

    /// Eight levels of six files that each extend all six below: 6^8 ways down, 49 files to read.
    #[test]
    fn a_base_that_many_extend_is_read_once() {
        let mut files = vec![(
            "tsconfig.json".to_owned(),
            r#"{ "extends": ["./tsconfig.1-0", "./tsconfig.1-1", "./tsconfig.1-2", "./tsconfig.1-3", "./tsconfig.1-4", "./tsconfig.1-5"] }"#
                .to_owned(),
        )];
        for level in 1..=8 {
            let below: Vec<String> = (0..6)
                .map(|i| format!(r#""./tsconfig.{}-{i}""#, level + 1))
                .collect();
            for i in 0..6 {
                let text = if level == 8 {
                    format!(r#"{{ "compilerOptions": {{ "outDir": "dist{i}" }} }}"#)
                } else {
                    format!(r#"{{ "extends": [{}] }}"#, below.join(", "))
                };
                files.push((format!("tsconfig.{level}-{i}.json"), text));
            }
        }
        // And a circle: each of the two still gives what it says itself.
        files.push((
            "tsconfig.one.json".into(),
            r#"{ "extends": "./tsconfig.two", "compilerOptions": { "baseUrl": "lib" } }"#.into(),
        ));
        files.push((
            "tsconfig.two.json".into(),
            r#"{ "extends": "./tsconfig.one", "compilerOptions": { "outDir": "out" } }"#.into(),
        ));
        let files: Vec<(&str, &str)> = files
            .iter()
            .map(|(p, t)| (p.as_str(), t.as_str()))
            .collect();
        let tree = Tree::new(&files);
        let ctx = tree.ctx();
        let mut projects = Projects::new(&ctx, &|_| None);
        let top = projects.project("tsconfig.json").unwrap();
        assert_eq!(projects.all[top].out_dir.as_deref(), Some("dist5"));
        assert_eq!(projects.bases.borrow().len(), 1 + 8 * 6);
        let one = projects.project("tsconfig.one.json").unwrap();
        assert_eq!(projects.all[one].base_url.as_deref(), Some("lib"));
        assert_eq!(projects.all[one].out_dir.as_deref(), Some("out"));
    }
}
