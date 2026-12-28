//! Go resolution (docs/extension.md section 12.3): module paths from `go.mod`, `go.work` `use`
//! lines and local `replace` lines; an import path resolves to its package folder.
use super::{
    Ctx, Target, nearness,
    outside::{Group, Outside},
};
use crate::flow::files::{dir_of, join_relative, name_of};
use std::collections::HashSet;

/// The first elements of the standard library's import paths, and cgo's `C`.
const STD: &[&str] = &[
    "C",
    "archive",
    "arena",
    "bufio",
    "builtin",
    "bytes",
    "cmd",
    "cmp",
    "compress",
    "container",
    "context",
    "crypto",
    "database",
    "debug",
    "embed",
    "encoding",
    "errors",
    "expvar",
    "flag",
    "fmt",
    "go",
    "hash",
    "html",
    "image",
    "index",
    "internal",
    "io",
    "iter",
    "log",
    "maps",
    "math",
    "mime",
    "net",
    "os",
    "path",
    "plugin",
    "reflect",
    "regexp",
    "runtime",
    "simd",
    "slices",
    "sort",
    "strconv",
    "strings",
    "structs",
    "sync",
    "syscall",
    "testing",
    "text",
    "time",
    "unicode",
    "unique",
    "unsafe",
    "uuid",
    "vendor",
    "weak",
];

/// A known module: its path and its folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Module {
    pub path: String,
    pub dir: String,
    /// The folder of the `go.mod` or `go.work` whose local `replace` says so: it speaks for the
    /// files below it only.
    scope: Option<String>,
}

pub struct Go {
    /// Longest module path first.
    pub modules: Vec<Module>,
    /// Folders that hold `.go` files.
    packages: HashSet<String>,
}

/// The `module` line of a `go.mod`.
pub fn module_path(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let line = line.split("//").next().unwrap_or("").trim();
        line.strip_prefix("module")
            .filter(|rest| rest.starts_with([' ', '\t']))
            .map(|rest| rest.trim().trim_matches('"').to_owned())
            .filter(|p| !p.is_empty())
    })
}

/// The lines of a directive, one-line (`use ./a`) or grouped (`use ( ./a ./b )`).
pub fn directive<'t>(text: &'t str, word: &str) -> Vec<&'t str> {
    let mut out = Vec::new();
    let mut in_block = false;
    for line in text.lines() {
        let line = line.split("//").next().unwrap_or("").trim();
        if in_block {
            if line == ")" {
                in_block = false;
            } else if !line.is_empty() {
                out.push(line);
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix(word)
            && rest.starts_with([' ', '\t', '('])
        {
            let rest = rest.trim();
            if rest == "(" {
                in_block = true;
            } else if !rest.is_empty() {
                out.push(rest);
            }
        }
    }
    out
}

impl Go {
    pub fn new(ctx: &Ctx) -> Go {
        let mut modules: Vec<Module> = Vec::new();
        let add = |modules: &mut Vec<Module>, path: String, dir: String| {
            if !modules.iter().any(|m| m.path == path && m.dir == dir) {
                modules.push(Module {
                    path,
                    dir,
                    scope: None,
                });
            }
        };
        let mut replaces: Vec<Module> = Vec::new();
        let mut work_dirs: Vec<String> = Vec::new();
        for (path, text) in ctx.configs {
            let dir = dir_of(path);
            match name_of(path) {
                "go.mod" => {
                    if let Some(module) = module_path(text) {
                        add(&mut modules, module, dir.to_owned());
                    }
                    replaces.extend(local_replaces(text, dir));
                }
                "go.work" => {
                    for line in directive(text, "use") {
                        if let Some(d) = join_relative(dir, line.trim_matches('"')) {
                            work_dirs.push(d);
                        }
                    }
                    replaces.extend(local_replaces(text, dir));
                }
                _ => {}
            }
        }
        // `go.work` `use` folders whose `go.mod` the listing has are already known; their order
        // is kept.
        for d in work_dirs {
            let gomod = crate::flow::files::join(&d, "go.mod");
            if let Some(module) = ctx.configs.get(&gomod).and_then(|t| module_path(t)) {
                add(&mut modules, module, d);
            }
        }
        modules.extend(replaces);
        modules.sort_by(|a, b| b.path.len().cmp(&a.path.len()).then(a.path.cmp(&b.path)));
        let packages = ctx
            .sources
            .keys()
            .filter(|p| p.ends_with(".go"))
            .map(|p| dir_of(p).to_owned())
            .collect();
        Go { modules, packages }
    }

    /// The module an import path belongs to, for an importer, and the rest of the path: the
    /// longest module path, a `replace` that speaks for the importer before the module's own
    /// folder, and the nearest of several folders. `Err` when two are equally near.
    fn module<'i>(&self, path: &str, import: &'i str) -> Result<Option<(&Module, &'i str)>, ()> {
        let dir = dir_of(path);
        let above = |scope: &str| nearness(scope, dir) % 2 == 1;
        let mut best: Option<((usize, bool, usize), &Module, &str)> = None;
        let mut tie = false;
        for module in &self.modules {
            let Some(rest) = import
                .strip_prefix(module.path.as_str())
                .filter(|r| r.is_empty() || r.starts_with('/'))
            else {
                continue;
            };
            let near = match &module.scope {
                Some(scope) if !above(scope) => continue,
                Some(scope) => nearness(scope, dir),
                None => nearness(&module.dir, dir),
            };
            let rank = (module.path.len(), module.scope.is_some(), near);
            match &best {
                Some((top, _, _)) if *top > rank => {}
                Some((top, held, _)) if *top == rank => tie |= held.dir != module.dir,
                _ => {
                    best = Some((rank, module, rest.trim_start_matches('/')));
                    tie = false;
                }
            }
        }
        if tie {
            return Err(());
        }
        Ok(best.map(|(_, module, rest)| (module, rest)))
    }

    pub fn resolve(&self, outside: &Outside, path: &str, import: &str) -> Target {
        match self.module(path, import) {
            Err(()) => return Target::Unresolved,
            Ok(Some((module, rest))) => {
                return match join_relative(&module.dir, rest) {
                    Some(folder) if self.packages.contains(&folder) => Target::Module(folder),
                    _ => Target::Unresolved,
                };
            }
            Ok(None) => {}
        }
        let first = import.split('/').next().unwrap_or(import);
        if STD.contains(&first) {
            return Target::External(format!("std:{import}"));
        }
        // `example.com/shop/v2` is the package `shop`.
        let mut parts = import.rsplit('/');
        let last = parts.next().unwrap_or(import);
        let version = last
            .strip_prefix('v')
            .is_some_and(|n| n.parse::<u32>().is_ok());
        let name = if version {
            parts.next().unwrap_or(last)
        } else {
            last
        };
        if !outside.declares(Group::Go, path, import) && outside.in_workspace(Group::Go, path, name)
        {
            return Target::Unresolved;
        }
        Target::External(format!("go:{import}"))
    }
}

/// `replace a => ./b` and `replace a v1 => ../b` lines with a local folder.
fn local_replaces(text: &str, dir: &str) -> Vec<Module> {
    directive(text, "replace")
        .into_iter()
        .filter_map(|line| {
            let (from, to) = line.split_once("=>")?;
            let from = from.split_whitespace().next()?.trim_matches('"').to_owned();
            let to = to.split_whitespace().next()?.trim_matches('"');
            (to.starts_with("./") || to.starts_with("../"))
                .then(|| join_relative(dir, to))
                .flatten()
                .map(|d| Module {
                    path: from,
                    dir: d,
                    scope: Some(dir.to_owned()),
                })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::testing::Tree;
    use super::*;

    /// F8: `go.mod`, `go.work`, a local `replace`.
    #[test]
    fn f8_go_mod_go_work_and_local_replace() {
        let tree = Tree::new(&[
            ("go.work", "go 1.23\n\nuse (\n\t./app\n\t./lib\n)\n"),
            (
                "app/go.mod",
                "module example.com/app\n\ngo 1.23\n\nrequire example.com/shared v0.0.0\n\nreplace example.com/shared => ../third/shared\n",
            ),
            (
                "app/main.go",
                "package main\n\nimport (\n\t\"fmt\"\n\t\"net/http\"\n\t\"example.com/app/internal/store\"\n\t\"example.com/lib/greet\"\n\t\"example.com/shared/util\"\n\t\"example.com/lib/missing\"\n\t\"github.com/spf13/cobra\"\n)\n",
            ),
            ("app/internal/store/store.go", "package store\n"),
            ("lib/go.mod", "module example.com/lib\n"),
            ("lib/greet/greet.go", "package greet\n"),
            ("third/shared/util/util.go", "package util\n"),
        ]);
        assert_eq!(
            tree.links("app/main.go"),
            vec![
                "fmt -> std:fmt",
                "net/http -> std:net/http",
                "example.com/app/internal/store -> app/internal/store/",
                "example.com/lib/greet -> lib/greet/",
                "example.com/shared/util -> third/shared/util/",
                "example.com/lib/missing -> ?",
                "github.com/spf13/cobra -> go:github.com/spf13/cobra",
            ]
        );
        assert_eq!(
            module_path("// c\nmodule  \"x.org/y\" // trailing\n").as_deref(),
            Some("x.org/y")
        );
    }

    /// A `replace` speaks for its own module; two folders of one module path answer for the files
    /// near them; what no go.mod explains is not placed.
    #[test]
    fn replaces_copies_and_paths_no_go_mod_explains() {
        let go = |import: &str| format!("package main\n\nimport \"{import}\"\n");
        let (kit, store, cobra) = (go("a.org/kit"), go("a.org/x/store"), go("a.org/cobra/v2"));
        let tree = Tree::new(&[
            (
                "one/go.mod",
                "module a.org/one\nreplace a.org/kit => ./kit\n",
            ),
            ("one/main.go", kit.as_str()),
            ("one/kit/k.go", "package kit\n"),
            (
                "two/go.mod",
                "module a.org/two\nrequire a.org/cobra/v2 v2.0.0\nreplace a.org/kit => ../kit2\n",
            ),
            ("two/main.go", kit.as_str()),
            ("two/cmd.go", cobra.as_str()),
            ("kit2/k.go", "package kit\n"),
            ("cobra/c.go", "package cobra\n"),
            ("v1/go.mod", "module a.org/x\n"),
            ("v1/main.go", store.as_str()),
            ("v1/store/s.go", "package store\n"),
            ("v2/go.mod", "module a.org/x\n"),
            ("v2/main.go", store.as_str()),
            ("v2/store/s.go", "package store\n"),
            ("lone/a.go", store.as_str()),
            ("lone/b.go", kit.as_str()),
            ("lone/c.go", cobra.as_str()),
            (
                "lone/d.go",
                "package main\n\nimport (\n\t\"C\"\n\t\"net/http\"\n\t\"b.org/other\"\n)\n",
            ),
        ]);
        for (path, want) in [
            ("one/main.go", "a.org/kit -> one/kit/"),
            ("two/main.go", "a.org/kit -> kit2/"),
            ("two/cmd.go", "a.org/cobra/v2 -> go:a.org/cobra/v2"),
            ("v1/main.go", "a.org/x/store -> v1/store/"),
            ("v2/main.go", "a.org/x/store -> v2/store/"),
            ("lone/a.go", "a.org/x/store -> ?"),
            ("lone/b.go", "a.org/kit -> ?"),
            ("lone/c.go", "a.org/cobra/v2 -> ?"),
        ] {
            assert_eq!(tree.links(path), vec![want], "{path}");
        }
        assert_eq!(
            tree.links("lone/d.go"),
            vec![
                "C -> std:C",
                "net/http -> std:net/http",
                "b.org/other -> go:b.org/other"
            ]
        );
    }
}
