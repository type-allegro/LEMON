//! TypeScript and JavaScript resolution (docs/extension.md section 12.3): relative specifiers with
//! the extension and `index` rules, `baseUrl` and `paths` of the project a file belongs to,
//! `imports` of `package.json`, import maps of `deno.json`, workspace packages with `exports`,
//! Node builtins and npm externals. A name that cannot be a package, or that no manifest declares
//! while a file has it, is not placed.
use super::{
    Ctx, Target, nearness,
    outside::{Group, Outside},
    tsconfig::{self, Project, Projects},
};
use crate::flow::{
    files::{ancestors, dir_of, join, join_relative, name_of},
    scan::{Kind, Lang, is_declaration},
    text::{Ordered, jsonc},
};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, VecDeque};

/// The extensions tried after a specifier, in order. A declaration describes the JavaScript file
/// beside it, which is the one that runs.
pub const EXTENSIONS: [&str; 10] = [
    ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".d.ts", ".json",
];

/// Node's builtin modules (`require("module").builtinModules` of Node 24, without the `node:`-only
/// ones).
pub const BUILTINS: &[&str] = &[
    "_http_agent",
    "_http_client",
    "_http_common",
    "_http_incoming",
    "_http_outgoing",
    "_http_server",
    "_stream_duplex",
    "_stream_passthrough",
    "_stream_readable",
    "_stream_transform",
    "_stream_wrap",
    "_stream_writable",
    "_tls_common",
    "_tls_wrap",
    "assert",
    "assert/strict",
    "async_hooks",
    "buffer",
    "child_process",
    "cluster",
    "console",
    "constants",
    "crypto",
    "dgram",
    "diagnostics_channel",
    "dns",
    "dns/promises",
    "domain",
    "events",
    "fs",
    "fs/promises",
    "http",
    "http2",
    "https",
    "inspector",
    "inspector/promises",
    "module",
    "net",
    "os",
    "path",
    "path/posix",
    "path/win32",
    "perf_hooks",
    "process",
    "punycode",
    "querystring",
    "readline",
    "readline/promises",
    "repl",
    "stream",
    "stream/consumers",
    "stream/promises",
    "stream/web",
    "string_decoder",
    "sys",
    "timers",
    "timers/promises",
    "tls",
    "trace_events",
    "tty",
    "url",
    "util",
    "util/types",
    "v8",
    "vm",
    "wasi",
    "worker_threads",
    "zlib",
];

/// A `package.json` of the workspace.
#[derive(Clone, Debug)]
pub struct Pkg {
    pub dir: String,
    pub name: Option<String>,
    pub json: Value,
    pub exports: Ordered,
    imports: Ordered,
}

/// A `deno.json` of the workspace: its import map, and the module it is for others.
#[derive(Clone, Debug)]
struct Deno {
    dir: String,
    name: Option<String>,
    exports: Ordered,
    /// The folder the targets of `imports` start from, and the map.
    base: String,
    imports: Vec<(String, String)>,
}

/// Where a target of `exports`, `imports` or an import map leads.
enum Place {
    /// A file of the package, relative to its folder.
    File(String),
    /// Another package, or a builtin.
    Name(String),
}

pub struct Js {
    pub packages: Vec<Pkg>,
    by_name: HashMap<String, Vec<usize>>,
    /// Folder → its `package.json`.
    by_dir: HashMap<String, usize>,
    deno: BTreeMap<String, Deno>,
    projects: Vec<Project>,
    /// The project of every script file that has one.
    pub owners: BTreeMap<String, usize>,
    /// Whether some file belongs to a project only because the project's files import it.
    pub follows: bool,
}

/// `@scope/name/sub` → (`@scope/name`, `sub`); `name/sub` → (`name`, `sub`).
pub fn split_package(spec: &str) -> (&str, &str) {
    let mut parts = spec.splitn(3, '/');
    let first = parts.next().unwrap_or("");
    if first.starts_with('@') {
        let second = parts.next().unwrap_or("");
        let name_len = first.len() + 1 + second.len();
        let name = &spec[..name_len.min(spec.len())];
        let sub = spec.get(name_len + 1..).unwrap_or("");
        (name, sub)
    } else {
        let sub = spec.get(first.len() + 1..).unwrap_or("");
        (first, sub)
    }
}

/// Whether the first part of a specifier can be no package name: npm takes none that starts with
/// `~`, `#` or `$`, and a scope has a name.
fn is_alias(spec: &str) -> bool {
    let scope = spec.starts_with('@')
        && split_package(spec).0.len() == spec.find('/').unwrap_or(spec.len());
    scope || spec.starts_with(['~', '#', '$']) || spec.starts_with("@/")
}

impl Js {
    pub fn new(ctx: &Ctx, outside: &Outside) -> Js {
        let mut packages = Vec::new();
        let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_dir = HashMap::new();
        let mut deno = BTreeMap::new();
        for (path, text) in ctx.configs {
            let dir = dir_of(path).to_owned();
            match name_of(path) {
                "package.json" => {
                    let json = jsonc(text).unwrap_or(Value::Null);
                    let name = json.get("name").and_then(Value::as_str).map(str::to_owned);
                    if let Some(n) = &name {
                        by_name.entry(n.clone()).or_default().push(packages.len());
                    }
                    let (mut exports, mut imports) = (Ordered::Null, Ordered::Null);
                    if json.get("exports").is_some() || json.get("imports").is_some() {
                        let ordered = Ordered::read(text).unwrap_or_default();
                        exports = ordered.get("exports").cloned().unwrap_or_default();
                        imports = ordered.get("imports").cloned().unwrap_or_default();
                    }
                    by_dir.insert(dir.clone(), packages.len());
                    packages.push(Pkg {
                        dir,
                        name,
                        json,
                        exports,
                        imports,
                    });
                }
                "deno.json" | "deno.jsonc" if !deno.contains_key(&dir) => {
                    deno.insert(dir.clone(), Deno::read(ctx, dir, text));
                }
                _ => {}
            }
        }
        let mut js = Js {
            packages,
            by_name,
            by_dir,
            deno,
            projects: Vec::new(),
            owners: BTreeMap::new(),
            follows: false,
        };
        js.assign(ctx, outside);
        js
    }

    /// Gives every script file its project: that of the nearest `tsconfig.json` or
    /// `jsconfig.json`, or, when it has `references`, the first project that includes the file.
    /// A file no project includes belongs to the first project whose files import it, as it is
    /// part of that program.
    fn assign(&mut self, ctx: &Ctx, outside: &Outside) {
        let package_dir = |name: &str| self.package_dir(name);
        let mut projects = Projects::new(ctx, &package_dir);
        let mut nearest: HashMap<&str, Option<String>> = HashMap::new();
        let mut groups: BTreeMap<String, Option<tsconfig::Group>> = BTreeMap::new();
        let mut owners = BTreeMap::new();
        // Nearest configuration → the files no project of its group includes.
        let mut left: BTreeMap<String, Vec<&String>> = BTreeMap::new();
        for (path, _) in ctx.sources.iter().filter(|(_, s)| s.lang.is_script()) {
            let dir = dir_of(path);
            let found = nearest
                .entry(dir)
                .or_insert_with(|| {
                    ancestors(path).find_map(|d| {
                        tsconfig::NAMES
                            .iter()
                            .map(|n| join(d, n))
                            .find(|p| ctx.configs.contains_key(p))
                    })
                })
                .clone();
            let Some(config) = found else { continue };
            let group = groups
                .entry(config.clone())
                .or_insert_with(|| projects.group(&config));
            let Some(group) = group else { continue };
            let owner = match group.order.as_slice() {
                [only] => Some(*only),
                _ => projects.owner(group, path),
            };
            match owner {
                Some(i) => {
                    owners.insert(path.clone(), i);
                }
                None => left.entry(config).or_default().push(path),
            }
        }
        self.projects = projects.all;
        self.owners = owners;
        self.follows = !left.is_empty();
        for (config, files) in left {
            let Some(Some(group)) = groups.get(&config) else {
                continue;
            };
            self.follow(ctx, outside, group, &files);
        }
    }

    /// Hands the files `left` to the first project of the group whose program reaches them.
    fn follow(&mut self, ctx: &Ctx, outside: &Outside, group: &tsconfig::Group, left: &[&String]) {
        let mut open: std::collections::HashSet<&str> = left.iter().map(|p| p.as_str()).collect();
        for project in &group.order {
            let mut queue: VecDeque<String> = self
                .owners
                .iter()
                .filter(|(_, i)| *i == project)
                .map(|(p, _)| p.clone())
                .collect();
            while let Some(path) = queue.pop_front() {
                if open.is_empty() {
                    return;
                }
                let Some(source) = ctx.sources.get(&path) else {
                    continue;
                };
                for spec in source.scan.specs.iter().filter(|s| !s.unresolved) {
                    if let Target::File(to) =
                        self.resolve(ctx, outside, &path, &spec.spec, spec.kind)
                        && open.remove(to.as_str())
                    {
                        self.owners.insert(to.clone(), *project);
                        queue.push_back(to);
                    }
                }
            }
        }
        // Part of no program: the configuration's own settings, if it has any.
        if let Some(own) = group.order.last() {
            for path in left.iter().filter(|p| open.contains(p.as_str())) {
                self.owners.insert((*path).clone(), *own);
            }
        }
    }

    /// The folder of the first package of a name, for `extends` of a project.
    pub fn package_dir(&self, name: &str) -> Option<String> {
        let found = self.by_name.get(name)?.first()?;
        Some(self.packages[*found].dir.clone())
    }

    /// The package whose folder holds a path, the nearest one.
    pub fn package_of(&self, path: &str) -> Option<usize> {
        ancestors(path).find_map(|dir| self.by_dir.get(dir).copied())
    }

    /// The workspace package of a name, for an importer: the nearest one when several have the
    /// name. `Err` when two are equally near.
    fn package(&self, path: &str, name: &str) -> Result<Option<&Pkg>, ()> {
        let Some(found) = self.by_name.get(name) else {
            return Ok(None);
        };
        let dir = dir_of(path);
        let near = |i: &usize| nearness(&self.packages[*i].dir, dir);
        let best = found.iter().map(near).max().unwrap_or(0);
        let mut nearest = found.iter().filter(|i| near(i) == best);
        match (nearest.next(), nearest.next()) {
            (Some(i), None) => Ok(Some(&self.packages[*i])),
            _ => Err(()),
        }
    }

    /// The target of `spec` imported from `path`.
    pub fn resolve(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        spec: &str,
        kind: Kind,
    ) -> Target {
        let from_ts = Lang::of(path) == Some(Lang::Ts);
        let dir = dir_of(path);
        if spec.starts_with("./") || spec.starts_with("../") || spec == "." || spec == ".." {
            // A bundler's `./icon.svg?react` is the file before the question mark.
            let bare = spec.split('?').next().unwrap_or(spec);
            return [spec, bare]
                .iter()
                .filter_map(|s| join_relative(dir, s))
                .find_map(|p| file_like(ctx, &p, from_ts, 0))
                .unwrap_or(Target::Unresolved);
        }
        if spec.is_empty() || spec.starts_with('/') || spec.contains('\\') {
            return Target::Unresolved;
        }
        if let Some(rest) = spec.strip_prefix("node:") {
            return Target::External(format!("node:{rest}"));
        }
        let project = self.owners.get(path).map(|i| &self.projects[*i]);
        if let Some(project) = project {
            if let Some(found) = project
                .paths_targets(spec)
                .into_iter()
                .flatten()
                .find_map(|candidate| file_like(ctx, &candidate, from_ts, 0))
            {
                return found;
            }
            if let Some(base) = &project.base_url
                && let Some(p) = join_relative(base, spec)
                && let Some(found) = file_like(ctx, &p, from_ts, 0)
            {
                return found;
            }
        }
        if spec.starts_with('#')
            && let Some(i) = ancestors(path).find_map(|d| self.by_dir.get(d))
        {
            // Node asks the nearest package.json only.
            let pkg = &self.packages[*i];
            if let Some(places) = lookup(&pkg.imports, spec, kind) {
                return self.placed(ctx, outside, pkg, places, from_ts);
            }
        }
        if let Some(found) = self.mapped(ctx, outside, path, spec, from_ts) {
            return found;
        }
        self.bare(
            ctx,
            outside,
            path,
            spec,
            kind,
            project.is_some_and(|p| p.names(spec)),
        )
    }

    /// The target of the first of `places` the workspace has.
    fn placed(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        pkg: &Pkg,
        places: Vec<Place>,
        from_ts: bool,
    ) -> Target {
        for place in places {
            match place {
                Place::File(rel) => {
                    if let Some(found) = self.built(ctx, pkg, &rel, from_ts) {
                        return found;
                    }
                }
                Place::Name(name) => {
                    let from = join(&pkg.dir, "package.json");
                    return match name.strip_prefix("node:") {
                        Some(builtin) => Target::External(format!("node:{builtin}")),
                        None => self.bare(ctx, outside, &from, &name, Kind::Import, false),
                    };
                }
            }
        }
        Target::Unresolved
    }

    /// A file of a package by a path its manifest names, or the source that file is built from.
    fn built(&self, ctx: &Ctx, pkg: &Pkg, rel: &str, from_ts: bool) -> Option<Target> {
        let path = join_relative(&pkg.dir, rel)?;
        file_like(ctx, &path, from_ts, 0).or_else(|| {
            let source = self.projects.iter().find_map(|p| p.source_of(&path))?;
            file_like(ctx, &source, true, 1)
        })
    }

    /// A bare specifier: a workspace package, a builtin, or an outside package.
    fn bare(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        spec: &str,
        kind: Kind,
        mapped: bool,
    ) -> Target {
        let from_ts = Lang::of(path) == Some(Lang::Ts);
        if is_alias(spec) {
            return Target::Unresolved;
        }
        let (name, sub) = split_package(spec);
        match self.package(path, name) {
            Ok(Some(pkg)) => return self.package_target(ctx, outside, pkg, sub, from_ts, kind),
            Err(()) => return Target::Unresolved,
            Ok(None) => {}
        }
        if BUILTINS.contains(&spec) || BUILTINS.contains(&name) {
            return Target::External(format!("node:{spec}"));
        }
        // The last part of a scoped name is the folder a workspace would keep it in.
        let short = name.rsplit('/').next().unwrap_or(name);
        if !outside.declares(Group::Script, path, name)
            && (mapped || outside.in_workspace(Group::Script, path, short))
        {
            return Target::Unresolved;
        }
        Target::External(format!("npm:{name}"))
    }

    /// The target of a specifier in the import maps above the importer, and of the specifiers
    /// Deno has of its own: `npm:x`, `jsr:@a/b`, `https://…`.
    fn mapped(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        spec: &str,
        from_ts: bool,
    ) -> Option<Target> {
        for deno in ancestors(path).filter_map(|d| self.deno.get(d)) {
            let exact = deno.imports.iter().find(|(k, _)| k == spec);
            let prefix = deno
                .imports
                .iter()
                .filter(|(k, _)| k.ends_with('/') && spec.starts_with(k.as_str()))
                .max_by_key(|(k, _)| k.len());
            let Some((key, value)) = exact.or(prefix) else {
                continue;
            };
            let to = format!("{value}{}", &spec[key.len()..]);
            if to.starts_with("./") || to.starts_with("../") {
                return Some(
                    join_relative(&deno.base, &to)
                        .and_then(|p| file_like(ctx, &p, from_ts, 0))
                        .unwrap_or(Target::Unresolved),
                );
            }
            return Some(
                remote(&to)
                    .unwrap_or_else(|| self.bare(ctx, outside, path, &to, Kind::Import, false)),
            );
        }
        if let Some(target) = remote(spec) {
            return Some(target);
        }
        // A member of a Deno workspace is imported by the name of its own deno.json.
        let (name, sub) = split_package(spec);
        let member = self
            .deno
            .values()
            .filter(|d| d.name.as_deref() == Some(name))
            .max_by_key(|d| nearness(&d.dir, dir_of(path)))?;
        let key = subpath(sub);
        let places = lookup(&member.exports, &key, Kind::Import)?;
        let found = places.into_iter().find_map(|p| match p {
            Place::File(rel) => {
                join_relative(&member.dir, &rel).and_then(|p| file_like(ctx, &p, from_ts, 0))
            }
            Place::Name(_) => None,
        });
        Some(found.unwrap_or(Target::Unresolved))
    }

    /// A workspace package: `exports`, then `module`, `main`, `index` (and `src/index` for a
    /// package whose built entry is not in the workspace).
    fn package_target(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        pkg: &Pkg,
        sub: &str,
        from_ts: bool,
        kind: Kind,
    ) -> Target {
        if let Some(places) = lookup(&pkg.exports, &subpath(sub), kind) {
            if places.is_empty() {
                return Target::Unresolved;
            }
            let found = self.placed(ctx, outside, pkg, places, from_ts);
            if found != Target::Unresolved {
                return found;
            }
        }
        let mut candidates: Vec<&str> = Vec::new();
        if sub.is_empty() {
            for field in ["module", "main"] {
                candidates.extend(pkg.json.get(field).and_then(Value::as_str));
            }
            candidates.extend(["index", "src/index"]);
        } else {
            candidates.push(sub);
        }
        candidates
            .into_iter()
            .find_map(|c| self.built(ctx, pkg, c, from_ts))
            .unwrap_or(Target::Unresolved)
    }
}

impl Deno {
    fn read(ctx: &Ctx, dir: String, text: &str) -> Deno {
        let json = Ordered::read(text).unwrap_or_default();
        // `importMap` names a file that holds the map in place of `imports`.
        let file = json
            .get("importMap")
            .and_then(Ordered::text)
            .and_then(|p| join_relative(&dir, p));
        let outer = file
            .as_ref()
            .and_then(|p| ctx.config_text(p))
            .and_then(|t| Ordered::read(&t));
        let base = match (&file, &outer) {
            (Some(file), Some(_)) => dir_of(file).to_owned(),
            _ => dir.clone(),
        };
        let imports = outer
            .as_ref()
            .unwrap_or(&json)
            .get("imports")
            .map(Ordered::entries)
            .unwrap_or_default()
            .iter()
            .filter_map(|(k, v)| Some((k.clone(), v.text()?.to_owned())))
            .collect();
        Deno {
            name: json.get("name").and_then(Ordered::text).map(str::to_owned),
            exports: json.get("exports").cloned().unwrap_or_default(),
            dir,
            base,
            imports,
        }
    }
}

/// `npm:chalk@5/x` → `npm:chalk`, `jsr:@oak/oak@17` → `jsr:@oak/oak`, `https://deno.land/x` →
/// `https:deno.land`.
fn remote(spec: &str) -> Option<Target> {
    for scheme in ["npm", "jsr"] {
        if let Some(rest) = spec.strip_prefix(scheme).and_then(|r| r.strip_prefix(':')) {
            let (name, _) = split_package(rest.trim_start_matches('/'));
            let end = name
                .char_indices()
                .skip(1)
                .find(|(_, c)| *c == '@')
                .map_or(name.len(), |(i, _)| i);
            return Some(Target::External(format!("{scheme}:{}", &name[..end])));
        }
    }
    ["https", "http"].iter().find_map(|scheme| {
        let rest = spec.strip_prefix(scheme)?.strip_prefix("://")?;
        let host = rest.split('/').next().unwrap_or(rest);
        Some(Target::External(format!("{scheme}:{host}")))
    })
}

/// The key of `exports` for a subpath.
fn subpath(sub: &str) -> String {
    if sub.is_empty() {
        ".".to_owned()
    } else {
        format!("./{sub}")
    }
}

/// Whether a condition holds for an importer: Node's own, in the module system the import is
/// written in.
fn holds(condition: &str, kind: Kind) -> bool {
    match condition {
        "node" | "node-addons" | "default" => true,
        "require" => kind == Kind::Require,
        "import" | "module-sync" => kind != Kind::Require,
        _ => false,
    }
}

/// What a target of `exports` or `imports` leads to, best first: what Node takes, then the other
/// conditions in the order of the file, for a package whose built files are not in the workspace.
/// Returns whether `null` closes the path.
fn targets(value: &Ordered, kind: Kind, star: Option<&str>, out: &mut Vec<Place>) -> bool {
    match value {
        Ordered::Null => return true,
        Ordered::Text(text) => {
            let text = match star {
                Some(star) => text.replace('*', star),
                None => text.clone(),
            };
            if text.starts_with("./") {
                out.push(Place::File(text));
            } else if !text.starts_with("../") && !text.starts_with('/') {
                out.push(Place::Name(text));
            }
        }
        Ordered::List(items) => {
            for item in items {
                targets(item, kind, star, out);
            }
        }
        Ordered::Map(entries) => {
            for (_, value) in entries.iter().filter(|(c, _)| holds(c, kind)) {
                if targets(value, kind, star, out) {
                    return true;
                }
            }
            // TypeScript written as modules may be built to `require`, and a custom condition may
            // name the source.
            for (_, value) in entries.iter().filter(|(c, _)| !holds(c, kind)) {
                targets(value, kind, star, out);
            }
        }
        Ordered::Other => {}
    }
    false
}

/// The places a key of `exports` or `imports` leads to: the exact key, else the pattern with the
/// longest prefix. `None` when no key names it, an empty list when `null` closes it.
fn lookup(map: &Ordered, key: &str, kind: Kind) -> Option<Vec<Place>> {
    let mut out = keyed(map, key, kind)?;
    if key.starts_with('.') {
        // `exports` names files only; one written without `./` is a file all the same.
        for place in &mut out {
            if let Place::Name(name) = place {
                *place = Place::File(std::mem::take(name));
            }
        }
    }
    Some(out)
}

fn keyed(map: &Ordered, key: &str, kind: Kind) -> Option<Vec<Place>> {
    let mut out = Vec::new();
    let keyed = map.entries().iter().any(|(k, _)| k.starts_with(['.', '#']));
    if !keyed {
        if key != "." || *map == Ordered::Null {
            return None;
        }
        targets(map, kind, None, &mut out);
        return Some(out);
    }
    if let Some(value) = map.get(key) {
        targets(value, kind, None, &mut out);
        return Some(out);
    }
    // Node's order: the longest prefix before `*`, then the longest pattern.
    let mut best: Option<((usize, usize), &Ordered, &str)> = None;
    for (pattern, value) in map.entries() {
        let Some((prefix, suffix)) = pattern.split_once('*') else {
            continue;
        };
        if key.len() > prefix.len() + suffix.len()
            && key.starts_with(prefix)
            && key.ends_with(suffix)
            && best.is_none_or(|(rank, _, _)| (prefix.len(), pattern.len()) > rank)
        {
            best = Some((
                (prefix.len(), pattern.len()),
                value,
                &key[prefix.len()..key.len() - suffix.len()],
            ));
        }
    }
    let (_, value, star) = best?;
    targets(value, kind, Some(star), &mut out);
    Some(out)
}

/// The files `exports` gives for the package itself, relative to the package: what `import` takes
/// first, then the other conditions. Declarations are not among them.
pub fn main_exports(exports: &Ordered) -> Vec<String> {
    lookup(exports, ".", Kind::Import)
        .into_iter()
        .flatten()
        .filter_map(|p| match p {
            Place::File(rel) => Some(rel),
            Place::Name(_) => None,
        })
        .filter(|rel| !is_declaration(rel))
        .collect()
}

/// The relative rules: the exact path, the TypeScript source of a `.js` specifier (before the exact
/// path in a TypeScript file), its declaration, the extensions, then `<path>/index` with the
/// extensions, then a folder's `package.json` `main`.
pub fn file_like(ctx: &Ctx, p: &str, from_ts: bool, depth: u32) -> Option<Target> {
    if p.is_empty() && depth > 0 {
        return None;
    }
    let mut tries: Vec<String> = Vec::new();
    // Of a specifier written with a JavaScript extension: the TypeScript sources and the
    // declaration (`.d.mts` for `.mjs`, `.d.cts` for `.cjs`).
    let (sources, declaration): (Vec<String>, Option<String>) = [
        (".js", &[".ts", ".tsx"][..], Some(".d.ts")),
        (".jsx", &[".tsx"][..], None),
        (".mjs", &[".mts"][..], Some(".d.mts")),
        (".cjs", &[".cts"][..], Some(".d.cts")),
    ]
    .iter()
    .find_map(|(ext, sources, declaration)| {
        let stem = p.strip_suffix(ext)?;
        let with = |end: &str| format!("{stem}{end}");
        Some((
            sources.iter().map(|s| with(s)).collect(),
            declaration.map(with),
        ))
    })
    .unwrap_or_default();
    if !p.is_empty() {
        tries.extend(sources);
        // tsc takes the source of a built file before the file.
        tries.insert(if from_ts { tries.len() } else { 0 }, p.to_owned());
        tries.extend(declaration);
        for ext in EXTENSIONS {
            tries.push(format!("{p}{ext}"));
        }
    }
    for ext in EXTENSIONS {
        tries.push(join(p, &format!("index{ext}")));
    }
    if let Some(hit) = tries.into_iter().find(|t| ctx.exists(t)) {
        return Some(match Lang::of(&hit) {
            Some(_) => Target::File(hit),
            None => Target::Asset(hit),
        });
    }
    let manifest = join(p, "package.json");
    if depth == 0
        && let Some(text) = ctx.configs.get(&manifest)
        && let Some(main) =
            jsonc(text).and_then(|j| j.get("main").and_then(Value::as_str).map(str::to_owned))
        && let Some(target) = join_relative(p, &main)
    {
        return file_like(ctx, &target, from_ts, depth + 1);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::super::testing::Tree;
    use super::*;

    /// F5: a synthetic tree with tsconfig `paths`, `extends`, workspaces, `exports` maps and
    /// `.js` → `.ts`.
    #[test]
    fn f5_paths_extends_workspaces_exports_and_js_to_ts() {
        let tree = Tree::new(&[
            (
                "package.json",
                r#"{ "name": "root", "workspaces": ["packages/*"] }"#,
            ),
            (
                "tsconfig.base.json",
                "{\n  // shared\n  \"compilerOptions\": {\n    \"baseUrl\": \".\",\n    \"paths\": { \"@lib/*\": [\"packages/lib/src/*\"], \"@exact\": [\"app/exact.ts\"], \"@lib/special/*\": [\"app/special/*\"], },\n  },\n}\n",
            ),
            (
                "app/tsconfig.json",
                r#"{ "extends": "../tsconfig.base.json" }"#,
            ),
            (
                "app/main.ts",
                "import { a } from \"./util.js\";\n\
                 import b from \"./folder\";\n\
                 import c from \"@lib/math\";\n\
                 import d from \"@exact\";\n\
                 import e from \"@lib/special/x\";\n\
                 import f from \"lib\";\n\
                 import g from \"lib/feature\";\n\
                 import h from \"lib/extra/thing\";\n\
                 import i from \"react\";\n\
                 import j from \"@scope/pkg/deep\";\n\
                 import k from \"fs/promises\";\n\
                 import l from \"node:path\";\n\
                 import m from \"./data.json\";\n\
                 import n from \"./missing\";\n\
                 import o from \"./styles.css\";\n\
                 import p from \"app/exact\";\n\
                 import q from \"esm\";\n",
            ),
            ("app/util.ts", "export const a = 1;"),
            ("app/util.js", "exports.a = 1;"),
            ("app/folder/index.tsx", "export default 1;"),
            ("app/exact.ts", ""),
            ("app/special/x.ts", ""),
            ("app/data.json", "{}"),
            ("app/styles.css", ""),
            (
                "packages/lib/package.json",
                r#"{ "name": "lib", "exports": { ".": { "types": "./src/index.d.ts", "import": "./src/index.mjs", "require": "./src/index.cjs" }, "./feature": "./src/feature.js", "./extra/*": "./src/extra/*.js" } }"#,
            ),
            ("packages/lib/src/index.mjs", ""),
            ("packages/lib/src/index.cjs", ""),
            ("packages/lib/src/feature.ts", ""),
            ("packages/lib/src/extra/thing.js", ""),
            ("packages/lib/src/math.ts", ""),
            (
                "packages/esm/package.json",
                r#"{ "name": "esm", "module": "lib/esm.js", "main": "dist/cjs.js" }"#,
            ),
            ("packages/esm/lib/esm.js", ""),
            (
                "plain/run.js",
                "require(\"./util.js\"); require(\"./helper\");",
            ),
            ("plain/util.js", ""),
            ("plain/util.ts", ""),
            ("plain/helper/index.js", ""),
        ]);
        assert_eq!(
            tree.links("app/main.ts"),
            vec![
                "./util.js -> app/util.ts",
                "./folder -> app/folder/index.tsx",
                "@lib/math -> packages/lib/src/math.ts",
                "@exact -> app/exact.ts",
                "@lib/special/x -> app/special/x.ts",
                "lib -> packages/lib/src/index.mjs",
                "lib/feature -> packages/lib/src/feature.ts",
                "lib/extra/thing -> packages/lib/src/extra/thing.js",
                "react -> npm:react",
                "@scope/pkg/deep -> npm:@scope/pkg",
                "fs/promises -> node:fs/promises",
                "node:path -> node:path",
                "./data.json -> asset:app/data.json",
                "./missing -> ?",
                "./styles.css -> asset:app/styles.css",
                "app/exact -> app/exact.ts",
                "esm -> packages/esm/lib/esm.js",
            ]
        );
        // A JavaScript importer keeps Node's choice: the file it names exists, so that file.
        assert_eq!(
            tree.links("plain/run.js"),
            vec![
                "./util.js -> plain/util.js",
                "./helper -> plain/helper/index.js"
            ]
        );
    }

    /// A specifier written with a JavaScript extension follows tsc: `.mjs` finds `.mts`, else
    /// `.d.mts`; `.cjs` finds `.cts`, else `.d.cts`; `.js` finds `.ts`, `.tsx`, else `.d.ts`.
    #[test]
    fn esm_and_cjs_specifiers_find_typescript_sources_and_declarations() {
        let tree = Tree::new(&[
            ("tsconfig.json", "{}"),
            (
                "src/app.ts",
                "import \"./decl.mjs\";\nimport \"./both.mjs\";\nimport \"./src.mjs\";\nimport \"./cdecl.cjs\";\nimport \"./cboth.cjs\";\nimport \"./csrc.cjs\";\nimport \"./jdecl.js\";\nimport \"./jboth.js\";\nimport \"./plain.mjs\";\nimport \"./gone.mjs\";",
            ),
            ("src/decl.d.mts", ""),
            ("src/both.mts", ""),
            ("src/both.d.mts", ""),
            ("src/src.mts", ""),
            ("src/cdecl.d.cts", ""),
            ("src/cboth.cts", ""),
            ("src/cboth.d.cts", ""),
            ("src/csrc.cts", ""),
            ("src/jdecl.d.ts", ""),
            ("src/jboth.ts", ""),
            ("src/jboth.d.ts", ""),
            ("src/plain.mjs", ""),
        ]);
        assert_eq!(
            tree.links("src/app.ts"),
            vec![
                "./decl.mjs -> src/decl.d.mts",
                "./both.mjs -> src/both.mts",
                "./src.mjs -> src/src.mts",
                "./cdecl.cjs -> src/cdecl.d.cts",
                "./cboth.cjs -> src/cboth.cts",
                "./csrc.cjs -> src/csrc.cts",
                "./jdecl.js -> src/jdecl.d.ts",
                "./jboth.js -> src/jboth.ts",
                "./plain.mjs -> src/plain.mjs",
                "./gone.mjs -> ?",
            ]
        );
        // A declaration file of another flavor is no stand-in: `.d.mts` does not answer `.cjs`.
        let mixed = Tree::new(&[
            ("a.ts", "import \"./x.cjs\";\nimport \"./y.mjs\";"),
            ("x.d.mts", ""),
            ("y.d.cts", ""),
        ]);
        assert_eq!(mixed.links("a.ts"), vec!["./x.cjs -> ?", "./y.mjs -> ?"]);
    }

    /// F42: a declaration describes the JavaScript file beside it. The arrow goes to the file that
    /// runs, however the import names it; to the declaration only when it stands alone.
    #[test]
    fn f42_a_declaration_does_not_take_the_arrow_of_the_file_it_describes() {
        let files = [
            (
                "tsconfig.json",
                r#"{ "compilerOptions": { "paths": { "@/*": ["./lib/*"] } } }"#,
            ),
            ("lib/a.js", ""),
            ("lib/a.d.ts", ""),
            ("lib/b.mjs", ""),
            ("lib/b.d.mts", ""),
            ("lib/c.cjs", ""),
            ("lib/c.d.cts", ""),
            ("lib/d/index.js", ""),
            ("lib/d/index.d.ts", ""),
            ("lib/e.ts", ""),
            ("lib/e.js", ""),
            ("lib/alone.d.ts", ""),
            (
                "kit/package.json",
                r#"{ "name": "kit", "main": "./main.js", "types": "./main.d.ts" }"#,
            ),
            ("kit/main.js", ""),
            ("kit/main.d.ts", ""),
        ];
        let text = "import \"./lib/a.js\";\nimport \"./lib/a\";\nimport \"@/a\";\nimport \"./lib/b.mjs\";\nimport \"./lib/c.cjs\";\nimport \"./lib/d\";\nimport \"./lib/alone.js\";\nimport \"kit\";\nimport \"./lib/e.js\";";
        let mut tree: Vec<(&str, &str)> = files.to_vec();
        tree.extend([("app.ts", text), ("run.mjs", text)]);
        let tree = Tree::new(&tree);
        let both = [
            "./lib/a.js -> lib/a.js",
            "./lib/a -> lib/a.js",
            "@/a -> lib/a.js",
            "./lib/b.mjs -> lib/b.mjs",
            "./lib/c.cjs -> lib/c.cjs",
            "./lib/d -> lib/d/index.js",
            "./lib/alone.js -> lib/alone.d.ts",
            "kit -> kit/main.js",
        ];
        // The source of a built file goes before it in TypeScript, as tsc has it.
        for (path, last) in [
            ("app.ts", "./lib/e.js -> lib/e.ts"),
            ("run.mjs", "./lib/e.js -> lib/e.js"),
        ] {
            let mut want = both.to_vec();
            want.push(last);
            assert_eq!(tree.links(path), want, "{path}");
        }
    }

    /// Node's rules for `exports` and `imports`: the first condition of the file that holds, by the
    /// module system of the import; `null` closes a path; `#name` is the nearest package.json's.
    #[test]
    fn conditions_imports_and_null() {
        let tree = Tree::new(&[
            (
                "lib/package.json",
                r#"{ "name": "lib", "exports": { ".": { "browser": "./web.js", "import": "./esm.js", "require": "./cjs.js" }, "./order": { "default": "./first.js", "import": "./esm.js" }, "./closed/*": null, "./src": { "acme-source": "./src/a.ts", "default": "./dist/a.js" }, "./bare": "esm.js" } }"#,
            ),
            ("lib/web.js", ""),
            ("lib/esm.js", ""),
            ("lib/cjs.js", ""),
            ("lib/first.js", ""),
            ("lib/src/a.ts", ""),
            ("lib/closed/x.js", ""),
            (
                "app/package.json",
                r##"{ "name": "app", "imports": { "#db": { "types": "./types/db.d.ts", "node": "./src/db.js", "default": "./src/web.js" }, "#lib/*": "./src/lib/*.js", "#lib/private/*": null, "#lib/*.json": "./data/*.json", "#fs": "node:fs", "#dep": "lodash/fp", "#ws": "lib", "#up": "../lib/esm.js" }, "dependencies": { "lodash": "4" } }"##,
            ),
            (
                "app/main.js",
                "import \"lib\";\nrequire(\"lib\");\nimport \"lib/order\";\nimport \"lib/closed/x\";\nimport \"lib/src\";\nimport \"lib/bare\";\nimport \"#db\";\nimport \"#lib/a\";\nimport \"#lib/private/b\";\nimport \"#lib/c.json\";\nimport \"#fs\";\nimport \"#dep\";\nimport \"#ws\";\nimport \"#up\";\nimport \"#gone\";",
            ),
            ("app/types/db.d.ts", ""),
            ("app/src/db.js", ""),
            ("app/src/web.js", ""),
            ("app/src/lib/a.js", ""),
            ("app/src/lib/private/b.js", ""),
            ("app/data/c.json", ""),
            // The nearest package.json has no `imports`: Node looks no further up.
            ("app/inner/package.json", r#"{ "type": "module" }"#),
            ("app/inner/x.js", "import \"#db\";"),
        ]);
        assert_eq!(
            tree.links("app/main.js"),
            vec![
                "lib -> lib/esm.js",
                "lib -> lib/cjs.js",
                "lib/order -> lib/first.js",
                "lib/closed/x -> ?",
                "lib/src -> lib/src/a.ts",
                "lib/bare -> lib/esm.js",
                "#db -> app/src/db.js",
                "#lib/a -> app/src/lib/a.js",
                "#lib/private/b -> ?",
                "#lib/c.json -> asset:app/data/c.json",
                "#fs -> node:fs",
                "#dep -> npm:lodash",
                "#ws -> lib/esm.js",
                "#up -> ?",
                "#gone -> ?",
            ]
        );
        assert_eq!(tree.links("app/inner/x.js"), vec!["#db -> ?"]);
    }

    /// The nearest of two packages of one name; two that are equally near leave the import
    /// unplaced.
    #[test]
    fn two_packages_of_one_name() {
        let tree = Tree::new(&[
            ("a/ui/package.json", r#"{ "name": "ui" }"#),
            ("a/ui/index.js", ""),
            ("a/app.js", "import \"ui\";"),
            ("b/ui/package.json", r#"{ "name": "ui" }"#),
            ("b/ui/index.js", ""),
            ("b/app.js", "import \"ui\";"),
            ("c/app.js", "import \"ui\";"),
        ]);
        assert_eq!(tree.links("a/app.js"), vec!["ui -> a/ui/index.js"]);
        assert_eq!(tree.links("b/app.js"), vec!["ui -> b/ui/index.js"]);
        assert_eq!(tree.links("c/app.js"), vec!["ui -> ?"]);
    }

    /// A built file of a workspace package is its source, by `outDir` and `rootDir`.
    #[test]
    fn a_built_file_is_its_source() {
        let tree = Tree::new(&[
            (
                "packages/ui/package.json",
                r#"{ "name": "@acme/ui", "exports": { "./card": { "types": "./dist/card.d.ts", "default": "./dist/card.js" } } }"#,
            ),
            (
                "packages/ui/tsconfig.json",
                r#"{ "compilerOptions": { "outDir": "dist" }, "include": ["src"] }"#,
            ),
            ("packages/ui/src/card.tsx", ""),
            (
                "app/x.ts",
                "import \"@acme/ui/card\";\nimport \"@acme/ui/gone\";",
            ),
        ]);
        assert_eq!(
            tree.links("app/x.ts"),
            vec![
                "@acme/ui/card -> packages/ui/src/card.tsx",
                "@acme/ui/gone -> ?"
            ]
        );
    }

    /// Which bare names are outside packages, and which are imports LEMON could not place.
    #[test]
    fn names_that_cannot_be_packages_are_not_placed() {
        let tree = Tree::new(&[
            (
                "package.json",
                r#"{ "dependencies": { "react": "19", "@acme/known": "1" }, "devDependencies": { "@types/estree": "1" } }"#,
            ),
            (
                "package-lock.json",
                r#"{ "packages": { "node_modules/ms": {} } }"#,
            ),
            (
                "tsconfig.json",
                r#"{ "compilerOptions": { "paths": { "@gen/*": ["./generated/*"], "@acme/*": ["./acme/*"], "*": ["./types/*"] } } }"#,
            ),
            (
                "src/a.ts",
                "import \"react\";\nimport \"ms\";\nimport \"estree\";\nimport \"left-pad\";\nimport \"@/x\";\nimport \"~/x\";\nimport \"~x\";\nimport \"$lib/x\";\nimport \"#x\";\nimport \"store\";\nimport \"store/cart\";\nimport \"@shop/store\";\nimport \"@gen/client\";\nimport \"@acme/known\";\nimport \"./logo.svg?react\";\nimport \"./gone\";",
            ),
            ("src/logo.svg", ""),
            ("src/react.ts", ""),
            ("src/ms.ts", ""),
            ("src/estree.ts", ""),
            ("src/store/cart.ts", ""),
        ]);
        assert_eq!(
            tree.links("src/a.ts"),
            vec![
                "react -> npm:react",
                "ms -> npm:ms",
                "estree -> npm:estree",
                "left-pad -> npm:left-pad",
                "@/x -> ?",
                "~/x -> ?",
                "~x -> ?",
                "$lib/x -> ?",
                "#x -> ?",
                "store -> ?",
                "store/cart -> ?",
                "@shop/store -> ?",
                "@gen/client -> ?",
                "@acme/known -> npm:@acme/known",
                "./logo.svg?react -> asset:src/logo.svg",
                "./gone -> ?",
            ]
        );
    }

    /// Deno: the import maps above the importer, `importMap`, members by their names, and the
    /// specifiers that name where a package comes from.
    #[test]
    fn deno_import_maps_and_members() {
        let tree = Tree::new(&[
            (
                "deno.jsonc",
                "{ // maps\n \"workspace\": [\"./kit\", \"./app\"], \"imports\": { \"@std/path\": \"jsr:@std/path@^1\", \"~/\": \"./shared/\", \"~/deep/\": \"./deep/\" } }",
            ),
            (
                "kit/deno.json",
                r#"{ "name": "@me/kit", "exports": { ".": "./mod.ts", "./log": "./log.ts" } }"#,
            ),
            ("kit/mod.ts", ""),
            ("kit/log.ts", ""),
            (
                "app/deno.json",
                r#"{ "importMap": "./maps/import_map.json" }"#,
            ),
            (
                "app/maps/import_map.json",
                r#"{ "imports": { "db": "../db.ts", "oak": "https://deno.land/x/oak/mod.ts" } }"#,
            ),
            ("app/db.ts", ""),
            (
                "app/main.ts",
                "import \"db\";\nimport \"oak\";\nimport \"@std/path\";\nimport \"~/a.ts\";\nimport \"~/deep/b.ts\";\nimport \"~/gone.ts\";\nimport \"@me/kit\";\nimport \"@me/kit/log\";\nimport \"npm:@s/p@1/sub\";",
            ),
            ("shared/a.ts", ""),
            ("deep/b.ts", ""),
        ]);
        assert_eq!(
            tree.links("app/main.ts"),
            vec![
                "db -> app/db.ts",
                "oak -> https:deno.land",
                "@std/path -> jsr:@std/path",
                "~/a.ts -> shared/a.ts",
                "~/deep/b.ts -> deep/b.ts",
                "~/gone.ts -> ?",
                "@me/kit -> kit/mod.ts",
                "@me/kit/log -> kit/log.ts",
                "npm:@s/p@1/sub -> npm:@s/p",
            ]
        );
    }

    #[test]
    fn split_package_names() {
        assert_eq!(split_package("@a/b/c/d"), ("@a/b", "c/d"));
        assert_eq!(split_package("@a/b"), ("@a/b", ""));
        assert_eq!(split_package("lodash/fp"), ("lodash", "fp"));
        assert_eq!(split_package("react"), ("react", ""));
    }

    #[test]
    fn jsconfig_and_nearest_config() {
        let tree = Tree::new(&[
            (
                "web/jsconfig.json",
                r#"{ "compilerOptions": { "baseUrl": "src" } }"#,
            ),
            ("web/src/app.js", "import x from \"components/button\";"),
            ("web/src/components/button.jsx", ""),
        ]);
        assert_eq!(
            tree.links("web/src/app.js"),
            vec!["components/button -> web/src/components/button.jsx"]
        );
    }
}
