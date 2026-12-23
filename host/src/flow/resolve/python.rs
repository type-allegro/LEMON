//! Python resolution (docs/extension.md section 12.3): the folders Python itself puts first on
//! `sys.path` (a script's own, a test's), package roots, `a.b.c` to a module file, a package or a
//! namespace folder, `from a import b` as a submodule or an attribute, relative levels, and
//! standard library names as `std:` externals. A name that two folders answer equally well, or
//! that only an undeclared file has, is not placed: it is counted, never guessed.
use super::{
    Ctx, Target, nearness,
    outside::{Group, Outside, is_requirements},
};
use crate::flow::{
    files::{ancestors, dir_of, join, join_relative, name_of},
    scan::{Kind, Lang, Name, Spec},
    text::toml,
};
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};

/// `sys.stdlib_module_names` of CPython 3.13.
pub const STDLIB: &[&str] = &[
    "__future__",
    "_abc",
    "_aix_support",
    "_android_support",
    "_apple_support",
    "_ast",
    "_asyncio",
    "_bisect",
    "_blake2",
    "_bz2",
    "_codecs",
    "_codecs_cn",
    "_codecs_hk",
    "_codecs_iso2022",
    "_codecs_jp",
    "_codecs_kr",
    "_codecs_tw",
    "_collections",
    "_collections_abc",
    "_colorize",
    "_compat_pickle",
    "_compression",
    "_contextvars",
    "_csv",
    "_ctypes",
    "_curses",
    "_curses_panel",
    "_datetime",
    "_dbm",
    "_decimal",
    "_elementtree",
    "_frozen_importlib",
    "_frozen_importlib_external",
    "_functools",
    "_gdbm",
    "_hashlib",
    "_heapq",
    "_imp",
    "_interpchannels",
    "_interpqueues",
    "_interpreters",
    "_io",
    "_ios_support",
    "_json",
    "_locale",
    "_lsprof",
    "_lzma",
    "_markupbase",
    "_md5",
    "_multibytecodec",
    "_multiprocessing",
    "_opcode",
    "_opcode_metadata",
    "_operator",
    "_osx_support",
    "_overlapped",
    "_pickle",
    "_posixshmem",
    "_posixsubprocess",
    "_py_abc",
    "_pydatetime",
    "_pydecimal",
    "_pyio",
    "_pylong",
    "_pyrepl",
    "_queue",
    "_random",
    "_scproxy",
    "_sha1",
    "_sha2",
    "_sha3",
    "_signal",
    "_sitebuiltins",
    "_socket",
    "_sqlite3",
    "_sre",
    "_ssl",
    "_stat",
    "_statistics",
    "_string",
    "_strptime",
    "_struct",
    "_suggestions",
    "_symtable",
    "_sysconfig",
    "_thread",
    "_threading_local",
    "_tkinter",
    "_tokenize",
    "_tracemalloc",
    "_typing",
    "_uuid",
    "_warnings",
    "_weakref",
    "_weakrefset",
    "_winapi",
    "_wmi",
    "_zoneinfo",
    "abc",
    "antigravity",
    "argparse",
    "array",
    "ast",
    "asyncio",
    "atexit",
    "base64",
    "bdb",
    "binascii",
    "bisect",
    "builtins",
    "bz2",
    "cProfile",
    "calendar",
    "cmath",
    "cmd",
    "code",
    "codecs",
    "codeop",
    "collections",
    "colorsys",
    "compileall",
    "concurrent",
    "configparser",
    "contextlib",
    "contextvars",
    "copy",
    "copyreg",
    "csv",
    "ctypes",
    "curses",
    "dataclasses",
    "datetime",
    "dbm",
    "decimal",
    "difflib",
    "dis",
    "doctest",
    "email",
    "encodings",
    "ensurepip",
    "enum",
    "errno",
    "faulthandler",
    "fcntl",
    "filecmp",
    "fileinput",
    "fnmatch",
    "fractions",
    "ftplib",
    "functools",
    "gc",
    "genericpath",
    "getopt",
    "getpass",
    "gettext",
    "glob",
    "graphlib",
    "grp",
    "gzip",
    "hashlib",
    "heapq",
    "hmac",
    "html",
    "http",
    "idlelib",
    "imaplib",
    "importlib",
    "inspect",
    "io",
    "ipaddress",
    "itertools",
    "json",
    "keyword",
    "linecache",
    "locale",
    "logging",
    "lzma",
    "mailbox",
    "marshal",
    "math",
    "mimetypes",
    "mmap",
    "modulefinder",
    "msvcrt",
    "multiprocessing",
    "netrc",
    "nt",
    "ntpath",
    "nturl2path",
    "numbers",
    "opcode",
    "operator",
    "optparse",
    "os",
    "pathlib",
    "pdb",
    "pickle",
    "pickletools",
    "pkgutil",
    "platform",
    "plistlib",
    "poplib",
    "posix",
    "posixpath",
    "pprint",
    "profile",
    "pstats",
    "pty",
    "pwd",
    "py_compile",
    "pyclbr",
    "pydoc",
    "pydoc_data",
    "pyexpat",
    "queue",
    "quopri",
    "random",
    "re",
    "readline",
    "reprlib",
    "resource",
    "rlcompleter",
    "runpy",
    "sched",
    "secrets",
    "select",
    "selectors",
    "shelve",
    "shlex",
    "shutil",
    "signal",
    "site",
    "smtplib",
    "socket",
    "socketserver",
    "sqlite3",
    "sre_compile",
    "sre_constants",
    "sre_parse",
    "ssl",
    "stat",
    "statistics",
    "string",
    "stringprep",
    "struct",
    "subprocess",
    "symtable",
    "sys",
    "sysconfig",
    "syslog",
    "tabnanny",
    "tarfile",
    "tempfile",
    "termios",
    "textwrap",
    "this",
    "threading",
    "time",
    "timeit",
    "tkinter",
    "token",
    "tokenize",
    "tomllib",
    "trace",
    "traceback",
    "tracemalloc",
    "tty",
    "turtle",
    "turtledemo",
    "types",
    "typing",
    "unicodedata",
    "unittest",
    "urllib",
    "uuid",
    "venv",
    "warnings",
    "wave",
    "weakref",
    "webbrowser",
    "winreg",
    "winsound",
    "wsgiref",
    "xml",
    "xmlrpc",
    "zipapp",
    "zipfile",
    "zipimport",
    "zlib",
    "zoneinfo",
];

/// Standard modules a file of the same name never stands in for: built into the interpreter,
/// frozen, or loaded before the first line of a script runs.
const FIXED: &[&str] = &[
    "__future__",
    "_abc",
    "_ast",
    "_codecs",
    "_collections",
    "_collections_abc",
    "_frozen_importlib",
    "_frozen_importlib_external",
    "_functools",
    "_imp",
    "_io",
    "_locale",
    "_operator",
    "_signal",
    "_sitebuiltins",
    "_sre",
    "_stat",
    "_string",
    "_symtable",
    "_thread",
    "_tracemalloc",
    "_typing",
    "_warnings",
    "_weakref",
    "abc",
    "atexit",
    "builtins",
    "codecs",
    "encodings",
    "errno",
    "faulthandler",
    "gc",
    "genericpath",
    "importlib",
    "io",
    "itertools",
    "marshal",
    "nt",
    "ntpath",
    "os",
    "posix",
    "posixpath",
    "pwd",
    "runpy",
    "site",
    "stat",
    "sys",
    "time",
    "zipimport",
];

/// Standard modules that are built in or loaded at the start on some platforms and files on
/// others, so that a file of the same name stands in for them here and not there.
const SOMETIMES_FIXED: &[&str] = &[
    "array",
    "binascii",
    "cmath",
    "fcntl",
    "grp",
    "math",
    "mmap",
    "msvcrt",
    "select",
    "syslog",
    "types",
    "unicodedata",
    "winreg",
    "zlib",
];

/// Standard names that are packages: `a.b` may be a module of theirs.
const STD_PACKAGES: &[&str] = &[
    "asyncio",
    "collections",
    "concurrent",
    "ctypes",
    "curses",
    "dbm",
    "email",
    "encodings",
    "ensurepip",
    "html",
    "http",
    "idlelib",
    "importlib",
    "json",
    "logging",
    "multiprocessing",
    "os",
    "pathlib",
    "pydoc_data",
    "re",
    "sqlite3",
    "string",
    "sysconfig",
    "tkinter",
    "tomllib",
    "turtledemo",
    "unittest",
    "urllib",
    "venv",
    "wsgiref",
    "xml",
    "xmlrpc",
    "zipfile",
    "zoneinfo",
];

pub struct Py {
    /// Package roots in the order of section 12.3.
    pub roots: Vec<String>,
    /// Folders that hold a `.py` file at any depth.
    py_dirs: HashSet<String>,
    /// Folders that hold a Python project's manifest: where its commands are run.
    projects: HashSet<String>,
    pub learned: Learned,
}

/// What the files' own contents say about `sys.path`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Learned {
    /// Folders Python puts first on `sys.path` for the files in and below them: a script's own
    /// folder, the folder pytest adds for a test or a `conftest.py`, and a folder whose files
    /// import each other by name, which works in no other way.
    starts: BTreeSet<String>,
    /// Every dotted name an absolute import goes through: `a.b.c`, `a.b`, `a`.
    dotted: HashSet<String>,
    /// Files that import their own name: `clients/redis.py` with `import redis` wraps the
    /// outside package of that name.
    wraps: HashSet<String>,
}

/// The first segment of a dotted name.
fn top(dotted: &str) -> &str {
    dotted.split('.').next().unwrap_or(dotted)
}

/// The name a file is imported by: its stem, or its folder's name for `__init__.py`.
fn module_name(path: &str) -> &str {
    match name_of(path) {
        "__init__.py" => name_of(dir_of(path)),
        name => name.trim_end_matches(".py"),
    }
}

impl Py {
    pub fn new(ctx: &Ctx, outside: &Outside) -> Py {
        let mut roots: Vec<String> = vec![String::new()];
        let push = |roots: &mut Vec<String>, dir: String| {
            if !roots.contains(&dir) {
                roots.push(dir);
            }
        };
        let inits: Vec<&String> = ctx
            .sources
            .keys()
            .filter(|p| name_of(p) == "__init__.py")
            .collect();
        if inits.iter().any(|p| dir_of(dir_of(p)) == "src") {
            push(&mut roots, "src".to_owned());
        }
        let mut projects = HashSet::new();
        for (path, text) in ctx.configs {
            let dir = dir_of(path);
            match name_of(path) {
                "setup.py" | "setup.cfg" | "Pipfile" | "pytest.ini" | "tox.ini" => {
                    projects.insert(dir.to_owned());
                }
                _ if is_requirements(path) && name_of(dir) != "requirements" => {
                    projects.insert(dir.to_owned());
                }
                _ => {}
            }
            if name_of(path) != "pyproject.toml" {
                continue;
            }
            projects.insert(dir.to_owned());
            let doc = toml(text);
            let tool = &doc["tool"];
            if let Some(list) = tool["setuptools"]["packages"]["find"]["where"].as_array() {
                for w in list.iter().filter_map(Value::as_str) {
                    if let Some(d) = join_relative(dir, w) {
                        push(&mut roots, d);
                    }
                }
            }
            if let Some(d) = tool["setuptools"]["package-dir"][""].as_str()
                && let Some(d) = join_relative(dir, d)
            {
                push(&mut roots, d);
            }
            if let Some(list) = tool["poetry"]["packages"].as_array() {
                for item in list {
                    if let Some(from) = item["from"].as_str()
                        && let Some(d) = join_relative(dir, from)
                    {
                        push(&mut roots, d);
                    }
                }
            }
            // pytest puts these on sys.path for the project's tests.
            let paths = &tool["pytest"]["ini_options"]["pythonpath"];
            let one = paths.as_str().map(|s| vec![s]).unwrap_or_default();
            let many = paths
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str);
            for p in one.into_iter().flat_map(str::split_whitespace).chain(many) {
                if let Some(d) = join_relative(dir, p) {
                    push(&mut roots, d);
                }
            }
        }
        // The parent of every top-level package.
        let init_set: HashSet<&str> = inits.iter().map(|p| p.as_str()).collect();
        let mut parents: Vec<String> = inits
            .iter()
            .filter_map(|p| {
                let pkg = dir_of(p);
                if pkg.is_empty() {
                    return None;
                }
                let parent = dir_of(pkg);
                (!init_set.contains(join(parent, "__init__.py").as_str()))
                    .then(|| parent.to_owned())
            })
            .collect();
        parents.sort();
        parents.dedup();
        for p in parents {
            push(&mut roots, p);
        }
        let mut py_dirs = HashSet::new();
        for path in ctx.sources.keys().filter(|p| p.ends_with(".py")) {
            let mut d = dir_of(path);
            while !d.is_empty() && py_dirs.insert(d.to_owned()) {
                d = dir_of(d);
            }
        }
        let mut py = Py {
            roots,
            py_dirs,
            projects,
            learned: Learned::default(),
        };
        py.learned = py.learn(ctx, outside);
        py
    }

    /// Reads `Learned` from the scans. A refresh compares it to know that other files' imports
    /// may lead elsewhere now.
    pub fn learn(&self, ctx: &Ctx, outside: &Outside) -> Learned {
        let package = |dir: &str| ctx.exists(&join(dir, "__init__.py"));
        let Learned {
            mut starts,
            mut dotted,
            mut wraps,
        } = Learned::default();
        let python = || ctx.sources.iter().filter(|(_, s)| s.lang == Lang::Python);
        for (path, source) in python() {
            let dir = dir_of(path);
            let name = name_of(path);
            if (source.scan.flags.main_guard || matches!(name, "manage.py" | "__main__.py"))
                && !package(dir)
            {
                starts.insert(dir.to_owned());
            }
            if name == "conftest.py" || name.starts_with("test_") || name.ends_with("_test.py") {
                // pytest adds the first folder above that is no package.
                let base = std::iter::once(dir)
                    .chain(ancestors(dir).filter(|_| !dir.is_empty()))
                    .find(|d| !package(d));
                starts.extend(base.map(str::to_owned));
            }
            for spec in &source.scan.specs {
                if spec.unresolved || spec.spec.starts_with('.') {
                    continue;
                }
                if top(&spec.spec) == module_name(path) {
                    wraps.insert(path.clone());
                }
                let mut at = spec.spec.as_str();
                while !dotted.contains(at) {
                    dotted.insert(at.to_owned());
                    let Some((parent, _)) = at.rsplit_once('.') else {
                        break;
                    };
                    at = parent;
                }
            }
        }
        // A folder whose files import each other by name, which no other rule explains.
        let mut named = BTreeSet::new();
        for (path, source) in python() {
            let dir = dir_of(path);
            if starts.contains(dir) || named.contains(dir) {
                continue;
            }
            let beside = source.scan.specs.iter().any(|spec| {
                let first = top(&spec.spec);
                !spec.unresolved
                    && !first.is_empty()
                    && !STDLIB.contains(&first)
                    && self
                        .sibling(ctx, &wraps, path, first)
                        .is_some_and(|t| self.is_meant(ctx, &t, dir, &spec.spec, &spec.names))
                    && !outside.declares(Group::Python, path, first)
                    && !ancestors(path)
                        .filter(|d| starts.contains(*d))
                        .any(|d| self.regular(ctx, d, first).is_some())
                    && !self
                        .roots
                        .iter()
                        .any(|r| r != dir && self.at(ctx, &join(r, first), true).is_some())
            });
            if beside {
                named.insert(dir.to_owned());
            }
        }
        starts.extend(named);
        Learned {
            starts,
            dotted,
            wraps,
        }
    }

    /// Whether an import of `target`, the first part of `dotted` found in `dir`, takes a module
    /// from there. `import docker` beside a plain folder `docker/` takes nothing from it.
    fn is_meant(
        &self,
        ctx: &Ctx,
        target: &Target,
        dir: &str,
        dotted: &str,
        names: &[Name],
    ) -> bool {
        let Target::Module(_) = target else {
            return matches!(target, Target::File(_));
        };
        match self.at(ctx, &join(dir, &dotted.replace('.', "/")), true) {
            Some(Target::Module(folder)) => names
                .iter()
                .any(|n| !n.is_whole() && self.at(ctx, &join(&folder, &n.name), true).is_some()),
            found => found.is_some(),
        }
    }

    /// A regular module or package `name` directly in `dir`.
    fn regular(&self, ctx: &Ctx, dir: &str, name: &str) -> Option<String> {
        let path = join(dir, name);
        [format!("{path}/__init__.py"), format!("{path}.py")]
            .into_iter()
            .find(|p| ctx.exists(p))
    }

    /// A module, package or folder `name` beside the importer, unless it is the importer or a
    /// file that itself imports the name: a wrapper of the outside package it is named like.
    fn sibling(
        &self,
        ctx: &Ctx,
        wraps: &HashSet<String>,
        path: &str,
        name: &str,
    ) -> Option<Target> {
        let found = self.at(ctx, &join(dir_of(path), name), true)?;
        match &found {
            Target::File(p) if p == path || wraps.contains(p) => None,
            _ => Some(found),
        }
    }

    /// A module path `a/b/c` below `base`: the package, the file, or the namespace folder.
    fn at(&self, ctx: &Ctx, path: &str, namespace: bool) -> Option<Target> {
        let init = join(path, "__init__.py");
        if ctx.exists(&init) {
            return Some(Target::File(init));
        }
        let file = format!("{path}.py");
        if !path.is_empty() && ctx.exists(&file) {
            return Some(Target::File(file));
        }
        (namespace && !path.is_empty() && self.py_dirs.contains(path))
            .then(|| Target::Module(path.to_owned()))
    }

    /// The package roots for an importer: those above it first, the nearest first, then the ones
    /// that share the most folders with it.
    fn near(&self, dir: &str) -> Vec<(usize, &str)> {
        let mut out: Vec<(usize, &str)> = self
            .roots
            .iter()
            .map(|r| (nearness(r, dir), r.as_str()))
            .collect();
        out.sort_by_key(|(near, _)| std::cmp::Reverse(*near));
        out
    }

    /// An absolute dotted name in the package roots: regular modules and packages first, then a
    /// namespace folder. Two roots that are equally near and answer differently leave the name
    /// unplaced.
    fn rooted(&self, ctx: &Ctx, dir: &str, rel: &str, namespace: bool) -> Option<Target> {
        let mut found: Option<(usize, Target)> = None;
        for (near, root) in self.near(dir) {
            if found.as_ref().is_some_and(|(best, _)| *best != near) {
                break;
            }
            let Some(target) = self.at(ctx, &join(root, rel), namespace) else {
                continue;
            };
            match &found {
                Some((_, first)) if *first != target => return Some(Target::Unresolved),
                Some(_) => {}
                None => found = Some((near, target)),
            }
        }
        found.map(|(_, t)| t)
    }

    /// The module a manifest names (`pkg.mod` of `pkg.mod:func`), from the manifest's folder.
    pub fn absolute(&self, ctx: &Ctx, manifest: &str, dotted: &str) -> Option<Target> {
        let rel = dotted.replace('.', "/");
        let dir = dir_of(manifest);
        self.rooted(ctx, dir, &rel, false)
            .or_else(|| self.at(ctx, &join(dir, &rel), false))
            .or_else(|| self.rooted(ctx, dir, &rel, true))
    }

    /// An absolute dotted name imported from `path`, in CPython's order: the folder the script
    /// starts in, the standard library, the package roots, namespace folders, the importer's own
    /// folder, and the outside packages the project declares.
    fn imported(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        dotted: &str,
        names: &[Name],
    ) -> Target {
        let first = top(dotted);
        let whole = first == dotted;
        let rel = dotted.replace('.', "/");
        let dir = dir_of(path);
        let declared = || outside.declares(Group::Python, path, first);
        let std = STDLIB.contains(&first);
        let wraps = &self.learned.wraps;
        let starts: Vec<&str> = ancestors(path)
            .filter(|d| self.learned.starts.contains(*d))
            .collect();
        if !FIXED.contains(&first) {
            for start in &starts {
                let Some(hit) = self.regular(ctx, start, first) else {
                    continue;
                };
                // A file that imports its own name wraps the package of that name.
                if hit == path || wraps.contains(&hit) {
                    if std || declared() {
                        break;
                    }
                    return if hit == path {
                        external(first)
                    } else {
                        Target::Unresolved
                    };
                }
                if SOMETIMES_FIXED.contains(&first) {
                    return Target::Unresolved;
                }
                return self
                    .at(ctx, &join(start, &rel), true)
                    .unwrap_or(Target::Unresolved);
            }
        }
        if std {
            return self.standard(ctx, path, dotted);
        }
        if let Some(found) = self.rooted(ctx, dir, &rel, false) {
            return found;
        }
        let owned = self
            .roots
            .iter()
            .any(|r| self.regular(ctx, r, first).is_some());
        // An installed package wins over a plain folder of its name.
        if !owned && declared() {
            return external(first);
        }
        let mut places: Vec<String> = starts.iter().map(|s| (*s).to_owned()).collect();
        places.extend(
            ancestors(path)
                .filter(|d| self.projects.contains(*d))
                .map(str::to_owned),
        );
        let found = places
            .iter()
            .find_map(|d| self.at(ctx, &join(d, &rel), false))
            .or_else(|| {
                places
                    .iter()
                    .find_map(|d| self.at(ctx, &join(d, &rel), true))
            })
            .or_else(|| self.rooted(ctx, dir, &rel, true))
            .or_else(|| {
                self.sibling(ctx, wraps, path, first)?;
                self.at(ctx, &join(dir, &rel), true)
            });
        match found {
            Some(Target::Module(folder))
                if whole
                    && !self.is_meant(
                        ctx,
                        &Target::Module(folder.clone()),
                        dir_of(&folder),
                        dotted,
                        names,
                    ) =>
            {
                Target::Unresolved
            }
            Some(target) => target,
            None if owned || outside.in_workspace(Group::Python, path, first) => Target::Unresolved,
            None => external(first),
        }
    }

    /// A name of the standard library that no script's folder shadows.
    fn standard(&self, ctx: &Ctx, path: &str, dotted: &str) -> Target {
        let first = top(dotted);
        let dir = dir_of(path);
        let std = Target::External(format!("std:{first}"));
        if FIXED.contains(&first) {
            return std;
        }
        if first != dotted {
            // `queue` has no modules, so `queue.jobs` is the workspace's; `http.server` may be either.
            return match self.rooted(ctx, dir, &dotted.replace('.', "/"), false) {
                Some(_) if STD_PACKAGES.contains(&first) => {
                    let package = self.rooted(ctx, dir, first, false).is_some();
                    if package { Target::Unresolved } else { std }
                }
                Some(found) => found,
                None => std,
            };
        }
        // A file of that name beside the importer, in a folder that is neither a package nor
        // imported by a dotted name: a script nobody marked as one may start here.
        let beside = self.regular(ctx, dir, first).filter(|p| p != path);
        let package = ctx.exists(&join(dir, "__init__.py"));
        match beside {
            Some(p) if !package && !self.learned.wraps.contains(&p) && !self.is_dotted(dir) => {
                Target::Unresolved
            }
            _ => std,
        }
    }

    /// Whether an import goes through the folder by a dotted name: `app.core` for `svc/app/core`.
    fn is_dotted(&self, dir: &str) -> bool {
        let mut rest = dir;
        while !rest.is_empty() {
            if self.learned.dotted.contains(&rest.replace('/', ".")) {
                return true;
            }
            rest = rest.split_once('/').map_or("", |(_, r)| r);
        }
        false
    }

    /// The folder a relative import starts from: the importer's package, one level up per extra
    /// dot.
    fn relative_base(path: &str, dots: usize) -> Option<String> {
        let mut base = dir_of(path).to_owned();
        for _ in 1..dots {
            if base.is_empty() {
                return None;
            }
            base = dir_of(&base).to_owned();
        }
        Some(base)
    }

    /// The module a spec names (its `from` part), as a folder-relative path, and its target.
    fn module(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        spec: &Spec,
    ) -> (Option<String>, Target) {
        let module = spec.spec.as_str();
        let dots = module.chars().take_while(|c| *c == '.').count();
        if let Some(app) = module.strip_suffix(".*") {
            // An installed Django app: which of its modules are loaded is Django's to say.
            return match self.imported(ctx, outside, path, app, &spec.names) {
                Target::External(name) => (None, Target::External(name)),
                _ => (None, Target::Unresolved),
            };
        }
        if dots == 0 {
            let target = self.imported(ctx, outside, path, module, &spec.names);
            let base = match &target {
                Target::File(f) if name_of(f) == "__init__.py" => Some(dir_of(f).to_owned()),
                Target::File(f) => Some(f.trim_end_matches(".py").to_owned()),
                Target::Module(d) => Some(d.clone()),
                _ => None,
            };
            return (base, target);
        }
        let Some(base) = Py::relative_base(path, dots) else {
            return (None, Target::Unresolved);
        };
        let rest = module[dots..].replace('.', "/");
        let full = join(&base, &rest);
        let target = if rest.is_empty() {
            let init = join(&full, "__init__.py");
            if ctx.exists(&init) {
                Target::File(init)
            } else {
                Target::Module(full.clone())
            }
        } else {
            self.at(ctx, &full, true).unwrap_or(Target::Unresolved)
        };
        (Some(full), target)
    }

    /// The targets of one spec, each with the names it imports.
    pub fn resolve(
        &self,
        ctx: &Ctx,
        outside: &Outside,
        path: &str,
        spec: &Spec,
    ) -> Vec<(Target, Vec<Name>)> {
        let is_from = spec
            .names
            .first()
            .is_some_and(|n| !n.is_whole() || n.local.is_empty())
            && spec.kind == Kind::Import
            && !spec
                .names
                .iter()
                .any(|n| n.is_whole() && !n.local.is_empty());
        let (base, target) = self.module(ctx, outside, path, spec);
        if !is_from {
            return vec![(target, spec.names.clone())];
        }
        // `from m import a, b`: a submodule of `m` when one exists, else an attribute of `m`.
        let mut out: Vec<(Target, Vec<Name>)> = Vec::new();
        let mut attributes = Vec::new();
        for name in &spec.names {
            if name.is_whole() {
                attributes.push(name.clone());
                continue;
            }
            let sub = base
                .as_ref()
                .filter(|_| matches!(target, Target::File(_) | Target::Module(_)))
                .and_then(|b| self.at(ctx, &join(b, &name.name), true));
            match sub {
                Some(t) => out.push((t, vec![Name::whole(name.local.clone())])),
                None => attributes.push(name.clone()),
            }
        }
        if !attributes.is_empty() || out.is_empty() {
            out.insert(0, (target, attributes));
        }
        out
    }
}

fn external(first: &str) -> Target {
    Target::External(format!("py:{first}"))
}

#[cfg(test)]
mod tests {
    use super::super::Resolver;
    use super::super::testing::{Tree, show};

    /// F6: a `src/` layout, namespace packages, `from a import b` submodule against attribute.
    #[test]
    fn f6_src_layout_namespace_packages_submodule_and_attribute() {
        let tree = Tree::new(&[
            ("pyproject.toml", "[project]\nname = \"shop\"\n"),
            ("src/shop/__init__.py", "from .prices import total\n"),
            ("src/shop/prices.py", "def total(): pass\n"),
            ("src/shop/util/__init__.py", ""),
            ("src/shop/util/money.py", ""),
            ("src/shop/plugins/csv.py", ""),
            ("src/shop/plugins/deep/x.py", ""),
            (
                "src/shop/cart.py",
                "import shop.prices\n\
                 from shop import util\n\
                 from shop.util import money, missing_attr\n\
                 from shop.prices import total\n\
                 from . import prices\n\
                 from .util.money import thing\n\
                 from .. import nothing\n\
                 import shop.plugins\n\
                 from shop.plugins import csv\n\
                 import os.path\n\
                 import requests.adapters\n\
                 importlib.import_module(\"shop.plugins.deep\")\n\
                 from shop.plugins.deep import x\n\
                 from . import *\n",
            ),
            (
                "tools/report.py",
                "import shop.cart\nfrom shop.util import money\n",
            ),
        ]);
        let ctx = tree.ctx();
        let resolver = Resolver::new(&ctx);
        assert_eq!(resolver.py.roots, vec!["", "src"]);
        let source = &tree.sources["src/shop/cart.py"];
        let got: Vec<String> = resolver
            .resolve(&ctx, "src/shop/cart.py", source)
            .iter()
            .map(|l| {
                let names: Vec<String> = l
                    .names
                    .iter()
                    .map(|n| {
                        if n.is_whole() {
                            format!("*{}", n.local)
                        } else {
                            n.name.clone()
                        }
                    })
                    .collect();
                format!(
                    "{} -> {} [{}]",
                    source.scan.specs[l.spec].spec,
                    show(&l.target),
                    names.join(",")
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                "shop.prices -> src/shop/prices.py [*shop.prices]",
                "shop -> src/shop/util/__init__.py [*util]",
                "shop.util -> src/shop/util/__init__.py [missing_attr]",
                "shop.util -> src/shop/util/money.py [*money]",
                "shop.prices -> src/shop/prices.py [total]",
                ". -> src/shop/prices.py [*prices]",
                ".util.money -> src/shop/util/money.py [thing]",
                ".. -> src/ [nothing]",
                "shop.plugins -> src/shop/plugins/ [*shop.plugins]",
                "shop.plugins -> src/shop/plugins/csv.py [*csv]",
                "os.path -> std:os [*os.path]",
                "requests.adapters -> py:requests [*requests.adapters]",
                "shop.plugins.deep -> src/shop/plugins/deep/ [*]",
                "shop.plugins.deep -> src/shop/plugins/deep/x.py [*x]",
                ". -> src/shop/__init__.py [*]",
            ]
        );
        assert_eq!(
            tree.links("tools/report.py"),
            vec![
                "shop.cart -> src/shop/cart.py",
                "shop.util -> src/shop/util/money.py"
            ]
        );
    }

    #[test]
    fn roots_from_pyproject_and_top_level_packages() {
        let tree = Tree::new(&[
            (
                "py/pyproject.toml",
                "[tool.setuptools.packages.find]\nwhere = [\"lib\"]\n[tool.poetry]\npackages = [{ include = \"x\", from = \"code\" }]\n",
            ),
            ("py/lib/alpha/__init__.py", ""),
            ("py/code/beta/__init__.py", ""),
            ("other/gamma/__init__.py", ""),
            ("main.py", "import alpha\nimport beta\nimport gamma\n"),
        ]);
        let ctx = tree.ctx();
        let resolver = Resolver::new(&ctx);
        assert_eq!(resolver.py.roots, vec!["", "py/lib", "py/code", "other"]);
        assert_eq!(
            tree.links("main.py"),
            vec![
                "alpha -> py/lib/alpha/__init__.py",
                "beta -> py/code/beta/__init__.py",
                "gamma -> other/gamma/__init__.py",
            ]
        );
    }

    /// CPython's order for a script's folder: a file there comes before the standard library, but
    /// not before a module that is built in or loaded already.
    #[test]
    fn a_scripts_own_folder_comes_first() {
        let guard = "if __name__ == \"__main__\":\n    pass\n";
        let run = format!(
            "import queue\nimport time\nimport os\nimport math\nimport json\nimport util\nimport requests\nfrom queue import jobs\n{guard}"
        );
        let tree = Tree::new(&[
            ("util.py", ""),
            ("jobs/run.py", run.as_str()),
            ("jobs/queue.py", ""),
            ("jobs/time.py", ""),
            ("jobs/os.py", ""),
            ("jobs/math.py", ""),
            ("jobs/util.py", ""),
            // A wrapper of the package it is named like.
            ("jobs/requests.py", "import requests\n"),
            ("jobs/sub/x.py", "import queue\nimport util\n"),
            // No script here: what Python takes depends on how it is started.
            ("other/a.py", "import queue\nimport json\n"),
            ("other/queue.py", ""),
            // Imported as `pkg.b`, so its own folder is on no path.
            ("pkg/b.py", "import queue\n"),
            ("pkg/queue.py", ""),
            ("main.py", "import pkg.b\n"),
        ]);
        assert_eq!(
            tree.links("jobs/run.py"),
            vec![
                "queue -> jobs/queue.py",
                "time -> std:time",
                "os -> std:os",
                "math -> ?",
                "json -> std:json",
                "util -> jobs/util.py",
                "requests -> ?",
                "queue -> jobs/queue.py",
            ]
        );
        assert_eq!(
            tree.links("jobs/sub/x.py"),
            vec!["queue -> jobs/queue.py", "util -> jobs/util.py"]
        );
        assert_eq!(
            tree.links("other/a.py"),
            vec!["queue -> ?", "json -> std:json"]
        );
        assert_eq!(tree.links("pkg/b.py"), vec!["queue -> std:queue"]);
    }

    /// Two packages of one name: the nearer root answers, two equally near ones do not.
    #[test]
    fn the_nearest_root_answers() {
        let tree = Tree::new(&[
            ("a/shop/__init__.py", ""),
            ("a/shop/x.py", "import shop.y\n"),
            ("a/shop/y.py", ""),
            ("b/shop/__init__.py", ""),
            ("b/shop/x.py", "import shop.y\n"),
            ("b/shop/y.py", ""),
            ("c/run.py", "import shop.y\nimport shop.gone\n"),
        ]);
        assert_eq!(tree.links("a/shop/x.py"), vec!["shop.y -> a/shop/y.py"]);
        assert_eq!(tree.links("b/shop/x.py"), vec!["shop.y -> b/shop/y.py"]);
        assert_eq!(
            tree.links("c/run.py"),
            vec!["shop.y -> ?", "shop.gone -> ?"]
        );
    }

    /// An outside package the project declares comes before a plain folder or a neighbour of its
    /// name; a folder nothing is taken from is not guessed.
    #[test]
    fn declared_packages_and_plain_folders() {
        let tree = Tree::new(&[
            ("requirements.txt", "docker>=7\nPyYAML\n"),
            (
                "ops/up.py",
                "import docker\nimport yaml\nimport deploy\nfrom deploy import steps\nimport helm\n",
            ),
            ("ops/docker/build.py", ""),
            ("ops/yaml/x.py", ""),
            ("ops/deploy/steps.py", ""),
            ("ops/helm/x.py", ""),
            // pytest puts `lib` on the path.
            (
                "pyproject.toml",
                "[tool.pytest.ini_options]\npythonpath = [\"lib\"]\n",
            ),
            ("lib/tool.py", ""),
            (
                "tests/test_a.py",
                "import tool\nimport queue.jobs\nimport http.gone\n",
            ),
            ("queue/jobs.py", ""),
        ]);
        assert_eq!(
            tree.links("ops/up.py"),
            vec![
                "docker -> py:docker",
                "yaml -> py:yaml",
                "deploy -> ?",
                "deploy -> ops/deploy/steps.py",
                "helm -> ?",
            ]
        );
        assert_eq!(
            tree.links("tests/test_a.py"),
            vec![
                "tool -> lib/tool.py",
                "queue.jobs -> queue/jobs.py",
                "http.gone -> std:http"
            ]
        );
    }

    /// Modules a framework imports by name; an installed app of the workspace is counted.
    #[test]
    fn django_settings_and_uvicorn() {
        let tree = Tree::new(&[
            (
                "manage.py",
                "import os\nos.environ.setdefault(\"DJANGO_SETTINGS_MODULE\", \"site_.settings\")\n",
            ),
            (
                "site_/settings.py",
                "INSTALLED_APPS = [\n    \"django.contrib.admin\",\n    \"orders\",\n    \"bills.apps.BillsConfig\",\n]\nROOT_URLCONF = \"site_.urls\"\nWSGI_APPLICATION = \"site_.wsgi.application\"\n",
            ),
            (
                "site_/urls.py",
                "from django.urls import include, path\nurls = [path(\"o/\", include(\"orders.urls\")), path(\"b/\", include((\"bills.urls\", \"b\")))]\n",
            ),
            ("site_/wsgi.py", ""),
            ("orders/urls.py", ""),
            ("orders/models.py", ""),
            ("bills/apps.py", ""),
            ("bills/urls.py", ""),
            ("run.py", "import uvicorn\nuvicorn.run(\"api.main:app\")\n"),
            ("api/main.py", ""),
        ]);
        assert_eq!(
            tree.links("manage.py"),
            vec!["os -> std:os", "site_.settings -> site_/settings.py"]
        );
        assert_eq!(
            tree.links("site_/settings.py"),
            vec![
                "django.contrib.admin.* -> py:django",
                "orders.* -> ?",
                "bills.apps -> bills/apps.py",
                "bills.* -> ?",
                "site_.urls -> site_/urls.py",
                "site_.wsgi -> site_/wsgi.py",
            ]
        );
        assert_eq!(
            tree.links("site_/urls.py"),
            vec![
                "django.urls -> py:django",
                "orders.urls -> orders/urls.py",
                "bills.urls -> bills/urls.py",
            ]
        );
        assert_eq!(
            tree.links("run.py"),
            vec!["uvicorn -> py:uvicorn", "api.main -> api/main.py"]
        );
    }
}
