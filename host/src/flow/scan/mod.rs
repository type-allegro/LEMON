//! Hand-written scanners of docs/extension.md section 12.1: one pass per file that finds the
//! import-like statements, the definitions Impact needs, the occurrences of imported names and the
//! commands people type. A scanner reads bytes and never executes anything.
pub mod go;
pub mod js;
pub mod python;
pub mod rust;

use serde::{Deserialize, Serialize};

/// The language of a source file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Lang {
    Ts,
    Js,
    Python,
    Rust,
    Go,
}

impl Lang {
    /// The language of a path by its extension, or `None` for a file that is not a source file.
    pub fn of(path: &str) -> Option<Lang> {
        let name = path.rsplit('/').next().unwrap_or(path);
        let ext = name.rsplit_once('.').map(|(_, e)| e)?;
        Some(match ext {
            "ts" | "tsx" | "mts" | "cts" => Lang::Ts,
            "js" | "jsx" | "mjs" | "cjs" => Lang::Js,
            "py" => Lang::Python,
            "rs" => Lang::Rust,
            "go" => Lang::Go,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Lang::Ts => "ts",
            Lang::Js => "js",
            Lang::Python => "python",
            Lang::Rust => "rust",
            Lang::Go => "go",
        }
    }

    pub fn parse(text: &str) -> Option<Lang> {
        Some(match text {
            "ts" => Lang::Ts,
            "js" => Lang::Js,
            "python" => Lang::Python,
            "rust" => Lang::Rust,
            "go" => Lang::Go,
            _ => return None,
        })
    }

    /// TypeScript and JavaScript share one scanner and one resolver.
    pub fn is_script(self) -> bool {
        matches!(self, Lang::Ts | Lang::Js)
    }
}

/// A TypeScript declaration file: a node without outgoing edges.
pub fn is_declaration(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.ends_with(".d.ts") || name.ends_with(".d.mts") || name.ends_with(".d.cts")
}

/// The kinds of section 12.2, in the order the contract lists them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    Import,
    Require,
    Export,
    Dynamic,
    Use,
    Mod,
    Go,
}

impl Kind {
    pub const ALL: [Kind; 7] = [
        Kind::Import,
        Kind::Require,
        Kind::Export,
        Kind::Dynamic,
        Kind::Use,
        Kind::Mod,
        Kind::Go,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Import => "import",
            Kind::Require => "require",
            Kind::Export => "export",
            Kind::Dynamic => "dynamic",
            Kind::Use => "use",
            Kind::Mod => "mod",
            Kind::Go => "go",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.as_str() == text)
    }

    pub fn bit(self) -> u8 {
        1 << (self as u8)
    }

    /// The kinds of a bit set, in contract order.
    pub fn list(bits: u8) -> Vec<&'static str> {
        Kind::ALL
            .into_iter()
            .filter(|k| bits & k.bit() != 0)
            .map(Kind::as_str)
            .collect()
    }
}

/// One imported name: `name` as the target exports it (`*` for the whole module, `default` for a
/// default export) and `local`, the name it has in the importing file.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct Name {
    pub name: String,
    pub local: String,
}

impl Name {
    pub fn new(name: impl Into<String>, local: impl Into<String>) -> Name {
        Name {
            name: name.into(),
            local: local.into(),
        }
    }

    pub fn whole(local: impl Into<String>) -> Name {
        Name::new("*", local)
    }

    pub fn is_whole(&self) -> bool {
        self.name == "*"
    }
}

/// One import-like statement (a row of the `specs` table).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Spec {
    /// The specifier as written; for a computed dynamic import, the argument text.
    pub spec: String,
    pub kind: Kind,
    pub line: u32,
    pub type_only: bool,
    /// A `cfg` attribute (Rust) or a build constraint (Go) applies.
    pub cfg: bool,
    /// A dynamic import whose argument is computed: counted, never followed.
    pub unresolved: bool,
    /// A re-export: Rust `pub use` (TypeScript and JavaScript re-exports are of kind `export`).
    pub public: bool,
    /// Rust: the inline `mod` path the statement is in, `a::b`; empty elsewhere.
    pub scope: String,
    /// Rust: the `#[path]` of a `mod` item; empty elsewhere.
    pub extra: String,
    pub names: Vec<Name>,
}

impl Spec {
    pub fn new(spec: impl Into<String>, kind: Kind, line: u32) -> Spec {
        Spec {
            spec: spec.into(),
            kind,
            line,
            type_only: false,
            cfg: false,
            unresolved: false,
            public: false,
            scope: String::new(),
            extra: String::new(),
            names: Vec::new(),
        }
    }

    pub fn computed(text: impl Into<String>, kind: Kind, line: u32) -> Spec {
        let mut spec = Spec::new(text, kind, line);
        spec.unresolved = true;
        spec
    }

    /// `kind spec @line`, with ` type`, ` cfg`, ` pub` and ` ?` (computed) when they apply. The
    /// scanner tests compare these lines.
    pub fn show(&self) -> String {
        let mut out = if self.unresolved {
            format!("{} ? @{}", self.kind.as_str(), self.line)
        } else {
            format!("{} {} @{}", self.kind.as_str(), self.spec, self.line)
        };
        if self.type_only {
            out.push_str(" type");
        }
        if self.cfg {
            out.push_str(" cfg");
        }
        if self.public {
            out.push_str(" pub");
        }
        if !self.scope.is_empty() {
            out.push_str(&format!(" in {}", self.scope));
        }
        if !self.extra.is_empty() {
            out.push_str(&format!(" path {}", self.extra));
        }
        out
    }
}

/// A definition (a row of the `defs` table). `local` is set for an entry of a local export list
/// (`export { a as b }`, `module.exports = { a }`): the exported name `name` stands for `local`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Def {
    pub name: String,
    pub kind: String,
    pub line: u32,
    pub end: u32,
    pub local: Option<String>,
}

impl Def {
    pub fn new(name: impl Into<String>, kind: &str, line: u32, end: u32) -> Def {
        Def {
            name: name.into(),
            kind: kind.to_owned(),
            line,
            end: end.max(line),
            local: None,
        }
    }
}

/// An occurrence of an imported or locally defined name (a row of the `refs` table). A use of a
/// member of a whole-module import is `local.member`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Ref {
    pub name: String,
    pub line: u32,
}

/// A command people type (a row of the `commands` table). `handler` is the function that handles
/// it when the registration names one; `ranges` are the lines that register or handle it. For
/// clap, `handler` is `Enum::Variant`; a row of framework `arm` is a match arm of that path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cmd {
    pub name: String,
    pub line: u32,
    pub framework: String,
    pub handler: Option<String>,
    pub ranges: Vec<(u32, u32)>,
}

/// What else a scanner learns about a file.
#[derive(Clone, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Flags {
    /// Python: `if __name__ == "__main__":`.
    pub main_guard: bool,
    /// Rust: the file contains `#[cfg(test)]`.
    pub cfg_test: bool,
    /// Rust: an inner `#![cfg(...)]` makes the whole file conditional.
    pub file_cfg: bool,
    /// Go: the package clause.
    pub package: Option<String>,
    /// Go: the build constraint.
    pub build: Option<String>,
    /// The program name a command-line parser declares (`prog=`, `.name()`, cobra's root `Use`).
    pub program: Option<String>,
    /// The first line is a shebang (`#!/usr/bin/env node`): an executable script (section 12.4).
    pub shebang: bool,
}

impl Flags {
    pub fn is_default(&self) -> bool {
        *self == Flags::default()
    }
}

/// The result of scanning one file.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Scan {
    pub specs: Vec<Spec>,
    pub defs: Vec<Def>,
    pub refs: Vec<Ref>,
    pub commands: Vec<Cmd>,
    pub flags: Flags,
    pub lines: u32,
}

/// Scans one file. `path` decides the dialect (JSX, declaration files).
pub fn scan(lang: Lang, path: &str, bytes: &[u8]) -> Scan {
    let mut out = match lang {
        Lang::Ts | Lang::Js => js::scan(path, bytes),
        Lang::Python => python::scan(bytes),
        Lang::Rust => rust::scan(bytes),
        Lang::Go => go::scan(bytes),
    };
    out.lines = count_lines(bytes);
    out.flags.shebang = is_shebang(lang, bytes);
    out.refs.sort();
    out.refs.dedup();
    out
}

/// A first line `#!…`. In Rust, `#![…]` is an inner attribute, not a shebang.
pub fn is_shebang(lang: Lang, bytes: &[u8]) -> bool {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let Some(rest) = bytes.strip_prefix(b"#!") else {
        return false;
    };
    if lang == Lang::Rust {
        let first = rest.iter().find(|b| !b.is_ascii_whitespace());
        return first != Some(&b'[');
    }
    true
}

pub fn count_lines(bytes: &[u8]) -> u32 {
    if bytes.is_empty() {
        return 0;
    }
    let newlines = bytes.iter().filter(|b| **b == b'\n').count() as u32;
    if bytes.last() == Some(&b'\n') {
        newlines
    } else {
        newlines + 1
    }
}

/// The first word of a command registration (`add <amount>` → `add`).
pub(crate) fn first_word(text: &str) -> Option<String> {
    let word = text.split_whitespace().next()?;
    let word = word.trim_matches(|c| c == '"' || c == '\'');
    if word.is_empty()
        || word.starts_with('<')
        || word.starts_with('[')
        || word.starts_with('-')
        || word == "*"
        || word == "$0"
    {
        return None;
    }
    Some(word.to_owned())
}

pub(crate) fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$' || b >= 0x80
}

pub(crate) fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

#[cfg(test)]
pub(crate) mod testing {
    use super::Scan;

    /// A command of a scan as the tests compare it: name, handler and line ranges.
    pub type CmdRow = (String, Option<String>, Vec<(u32, u32)>);

    /// The specs of a scan as the lines of `Spec::show`.
    pub fn specs(scan: &Scan) -> Vec<String> {
        scan.specs.iter().map(super::Spec::show).collect()
    }

    /// Checks a table of snippets and reports every failing row at once.
    pub fn table(rows: &[(&str, &[&str])], run: impl Fn(&str) -> Scan) {
        let mut failed = Vec::new();
        for (i, (code, want)) in rows.iter().enumerate() {
            let got = specs(&run(code));
            let want: Vec<String> = want.iter().map(|s| (*s).to_owned()).collect();
            if got != want {
                failed.push(format!(
                    "row {i}: {code:?}\n  want {want:?}\n  got  {got:?}"
                ));
            }
        }
        assert!(failed.is_empty(), "{}", failed.join("\n"));
    }
}
