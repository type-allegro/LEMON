//! Go scanner (docs/extension.md section 12.3): `import "p"` and `import ( … )` with a name, `_`
//! or `.` before the path, outside comments and raw strings; build constraints are recorded.
use super::{Cmd, Def, Kind, Name, Ref, Scan, Spec, first_word};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq)]
enum T {
    Id,
    Str(String),
    Num,
    P(u8),
}

struct Tok {
    t: T,
    line: u32,
    start: usize,
    end: usize,
    depth: u32,
    paren: u32,
}

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
    line: u32,
    depth: u32,
    paren: u32,
    toks: Vec<Tok>,
    /// `//go:build` or `// +build` lines before the package clause.
    build: Vec<String>,
}

fn ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b >= 0x80
}

fn ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80
}

impl Lexer<'_> {
    fn peek(&self, at: usize) -> u8 {
        self.s.get(at).copied().unwrap_or(0)
    }

    fn push(&mut self, t: T, start: usize, line: u32) {
        self.toks.push(Tok {
            t,
            line,
            start,
            end: self.i,
            depth: self.depth,
            paren: self.paren,
        });
    }

    fn run(&mut self) {
        while self.i < self.s.len() {
            let c = self.s[self.i];
            let (start, line) = (self.i, self.line);
            match c {
                b'\n' => {
                    self.line += 1;
                    self.i += 1;
                }
                b' ' | b'\t' | b'\r' | 0x0c => self.i += 1,
                b'/' if self.peek(self.i + 1) == b'/' => {
                    while self.i < self.s.len() && self.s[self.i] != b'\n' {
                        self.i += 1;
                    }
                    let text = String::from_utf8_lossy(&self.s[start + 2..self.i]);
                    let text = text.trim_end();
                    if self.toks.is_empty() {
                        if let Some(expr) = text.strip_prefix("go:build ") {
                            self.build.push(expr.trim().to_owned());
                        } else if let Some(expr) = text.trim_start().strip_prefix("+build ") {
                            self.build.push(expr.trim().to_owned());
                        }
                    }
                }
                b'/' if self.peek(self.i + 1) == b'*' => {
                    self.i += 2;
                    while self.i < self.s.len()
                        && !(self.s[self.i] == b'*' && self.peek(self.i + 1) == b'/')
                    {
                        if self.s[self.i] == b'\n' {
                            self.line += 1;
                        }
                        self.i += 1;
                    }
                    self.i += 2;
                }
                b'"' => {
                    self.i += 1;
                    let mut value = Vec::new();
                    while self.i < self.s.len() && self.s[self.i] != b'"' && self.s[self.i] != b'\n'
                    {
                        if self.s[self.i] == b'\\' {
                            value.push(self.peek(self.i + 1));
                            self.i += 2;
                        } else {
                            value.push(self.s[self.i]);
                            self.i += 1;
                        }
                    }
                    self.i += 1;
                    let value = String::from_utf8_lossy(&value).into_owned();
                    self.push(T::Str(value), start, line);
                }
                b'`' => {
                    self.i += 1;
                    let from = self.i;
                    while self.i < self.s.len() && self.s[self.i] != b'`' {
                        if self.s[self.i] == b'\n' {
                            self.line += 1;
                        }
                        self.i += 1;
                    }
                    let value = String::from_utf8_lossy(&self.s[from..self.i]).into_owned();
                    self.i += 1;
                    self.push(T::Str(value), start, line);
                }
                b'\'' => {
                    self.i += 1;
                    while self.i < self.s.len()
                        && self.s[self.i] != b'\''
                        && self.s[self.i] != b'\n'
                    {
                        if self.s[self.i] == b'\\' {
                            self.i += 1;
                        }
                        self.i += 1;
                    }
                    self.i += 1;
                    self.push(T::Num, start, line);
                }
                b'0'..=b'9' => {
                    while self.i < self.s.len()
                        && (ident_char(self.s[self.i]) || self.s[self.i] == b'.')
                    {
                        self.i += 1;
                    }
                    self.push(T::Num, start, line);
                }
                _ if ident_start(c) => {
                    while self.i < self.s.len() && ident_char(self.s[self.i]) {
                        self.i += 1;
                    }
                    self.push(T::Id, start, line);
                }
                b'{' => {
                    self.i += 1;
                    self.push(T::P(c), start, line);
                    self.depth += 1;
                }
                b'}' => {
                    self.depth = self.depth.saturating_sub(1);
                    self.i += 1;
                    self.push(T::P(c), start, line);
                }
                b'(' | b'[' => {
                    self.i += 1;
                    self.push(T::P(c), start, line);
                    self.paren += 1;
                }
                b')' | b']' => {
                    self.paren = self.paren.saturating_sub(1);
                    self.i += 1;
                    self.push(T::P(c), start, line);
                }
                _ => {
                    self.i += 1;
                    self.push(T::P(c), start, line);
                }
            }
        }
    }
}

/// The package name an import path most likely declares: its last element without a `.vN` or
/// `go-` decoration.
pub fn package_name(path: &str) -> String {
    let mut parts: Vec<&str> = path.split('/').collect();
    if parts.len() > 1
        && parts
            .last()
            .is_some_and(|p| p.starts_with('v') && p[1..].chars().all(|c| c.is_ascii_digit()))
    {
        parts.pop();
    }
    let last = parts.last().copied().unwrap_or(path);
    let last = last.split('.').next().unwrap_or(last);
    let last = last.strip_prefix("go-").unwrap_or(last);
    let last = last.strip_suffix("-go").unwrap_or(last);
    last.replace('-', "_")
}

struct Reader<'a> {
    toks: &'a [Tok],
    src: &'a [u8],
    out: Scan,
    skip: Vec<bool>,
}

impl<'a> Reader<'a> {
    fn text(&self, i: usize) -> &'a str {
        let t = &self.toks[i];
        std::str::from_utf8(&self.src[t.start..t.end]).unwrap_or("")
    }

    fn id(&self, i: usize) -> Option<&'a str> {
        match self.toks.get(i)?.t {
            T::Id => Some(self.text(i)),
            _ => None,
        }
    }

    fn is_p(&self, i: usize, c: u8) -> bool {
        matches!(self.toks.get(i), Some(Tok { t: T::P(p), .. }) if *p == c)
    }

    fn string(&self, i: usize) -> Option<String> {
        match &self.toks.get(i)?.t {
            T::Str(s) => Some(s.clone()),
            _ => None,
        }
    }

    fn line(&self, i: usize) -> u32 {
        self.toks.get(i).map_or(0, |t| t.line)
    }

    fn group_end(&self, open: usize) -> usize {
        let tok = &self.toks[open];
        let (close, by_depth) = match tok.t {
            T::P(b'{') => (b'}', true),
            T::P(b'(') => (b')', false),
            _ => (b']', false),
        };
        (open + 1..self.toks.len())
            .find(|&k| {
                self.is_p(k, close)
                    && if by_depth {
                        self.toks[k].depth == tok.depth
                    } else {
                        self.toks[k].paren == tok.paren
                    }
            })
            .unwrap_or(self.toks.len() - 1)
    }

    /// One import spec at `k`: `[name|_|.] "path"`. Returns the index after it.
    fn import_spec(&mut self, k: usize, cfg: bool) -> usize {
        let (alias, at) = match &self.toks.get(k).map(|t| &t.t) {
            Some(T::Id) => (Some(self.text(k).to_owned()), k + 1),
            Some(T::P(b'.')) => (Some(".".to_owned()), k + 1),
            _ => (None, k),
        };
        let Some(path) = self.string(at) else {
            return k + 1;
        };
        let mut spec = Spec::new(path.clone(), Kind::Go, self.line(at));
        spec.cfg = cfg;
        spec.names = match alias.as_deref() {
            Some("_") => Vec::new(),
            Some(".") => vec![Name::whole(".")],
            Some(a) => vec![Name::whole(a)],
            None => vec![Name::whole(package_name(&path))],
        };
        self.out.specs.push(spec);
        at + 1
    }

    /// The end of a top-level statement that starts at `k`: the last token on the line where the
    /// statement ends outside brackets.
    fn statement_end(&self, k: usize) -> usize {
        let (depth, paren) = (self.toks[k].depth, self.toks[k].paren);
        let mut e = k;
        while e + 1 < self.toks.len() {
            let next = &self.toks[e + 1];
            let here = &self.toks[e];
            if next.depth == depth
                && next.paren == paren
                && here.depth == depth
                && here.paren == paren
                && next.line > here.line
            {
                let continues = matches!(
                    self.toks[e].t,
                    T::P(
                        b'=' | b',' | b'+' | b'-' | b'*' | b'/' | b'|' | b'&' | b'.' | b'(' | b'{'
                    )
                );
                if !continues {
                    return e;
                }
            }
            if next.depth < depth || (next.depth == depth && next.paren < paren) {
                return e;
            }
            e += 1;
        }
        e
    }

    /// The kind of the name at `at` that a `word` declares up to `end`: `var Check = func(n int)
    /// bool { … }` is a function, and one that is called at once is what it returns.
    fn declared(&self, word: &'a str, at: usize, end: usize) -> &'a str {
        let written = self.is_p(at + 1, b'=') && self.id(at + 2) == Some("func");
        if word == "var" && written && self.is_p(end, b'}') {
            "func"
        } else {
            word
        }
    }

    fn run(&mut self, build: &[String]) {
        let cfg = !build.is_empty();
        if cfg {
            self.out.flags.build = Some(build.join(" && "));
        }
        let n = self.toks.len();
        let mut i = 0;
        while i < n {
            let tok = &self.toks[i];
            if tok.depth != 0 || tok.paren != 0 {
                i += 1;
                continue;
            }
            match self.id(i) {
                Some("package") => {
                    if let Some(name) = self.id(i + 1) {
                        self.out.flags.package = Some(name.to_owned());
                    }
                    i += 2;
                }
                Some("import") => {
                    let start = i;
                    if self.is_p(i + 1, b'(') {
                        let close = self.group_end(i + 1);
                        let mut k = i + 2;
                        while k < close {
                            k = self.import_spec(k, cfg);
                            while self.is_p(k, b';') {
                                k += 1;
                            }
                        }
                        i = close + 1;
                    } else {
                        i = self.import_spec(i + 1, cfg);
                    }
                    for skip in &mut self.skip[start..i.min(n)] {
                        *skip = true;
                    }
                }
                Some("func") => {
                    let mut k = i + 1;
                    if self.is_p(k, b'(') {
                        k = self.group_end(k) + 1;
                    }
                    let name = self.id(k);
                    let body = (k..n).find(|&e| {
                        self.toks[e].depth == 0 && self.toks[e].paren == 0 && self.is_p(e, b'{')
                    });
                    let end = body.map_or(k, |b| self.group_end(b));
                    if let Some(name) = name {
                        self.out
                            .defs
                            .push(Def::new(name, "func", self.line(i), self.line(end)));
                        self.skip[k] = true;
                    }
                    i = body.map_or(k + 1, |b| b + 1);
                }
                Some(word @ ("type" | "var" | "const")) => {
                    if self.is_p(i + 1, b'(') {
                        let close = self.group_end(i + 1);
                        let mut k = i + 2;
                        while k < close {
                            if let Some(name) = self.id(k)
                                && self.toks[k].paren == self.toks[i + 1].paren + 1
                                && self.toks[k].depth == 0
                            {
                                let end = self.statement_end(k).min(close - 1);
                                self.out.defs.push(Def::new(
                                    name,
                                    self.declared(word, k, end),
                                    self.line(k),
                                    self.line(end),
                                ));
                                self.skip[k] = true;
                                k = end + 1;
                            } else {
                                k += 1;
                            }
                        }
                        i = close + 1;
                    } else if let Some(name) = self.id(i + 1) {
                        let end = self.statement_end(i);
                        let kind = self.declared(word, i + 1, end);
                        self.out
                            .defs
                            .push(Def::new(name, kind, self.line(i), self.line(end)));
                        self.skip[i + 1] = true;
                        i = end + 1;
                    } else {
                        i += 1;
                    }
                }
                _ => i += 1,
            }
        }
        self.refs();
        self.commands();
    }

    fn refs(&mut self) {
        let mut whole: HashSet<String> = HashSet::new();
        for spec in &self.out.specs {
            for name in &spec.names {
                if name.is_whole() && name.local != "." {
                    whole.insert(name.local.clone());
                }
            }
        }
        let defs: HashSet<String> = self.out.defs.iter().map(|d| d.name.clone()).collect();
        let mut refs = Vec::new();
        for i in 0..self.toks.len() {
            if self.skip[i] || (i > 0 && self.is_p(i - 1, b'.')) {
                continue;
            }
            let Some(word) = self.id(i) else { continue };
            if whole.contains(word) {
                if self.is_p(i + 1, b'.')
                    && let Some(member) = self.id(i + 2)
                {
                    refs.push(Ref {
                        name: format!("{word}.{member}"),
                        line: self.line(i),
                    });
                }
            } else if defs.contains(word) {
                refs.push(Ref {
                    name: word.to_owned(),
                    line: self.line(i),
                });
            }
        }
        self.out.refs = refs;
    }

    /// cobra: `&cobra.Command{ Use: "add [amount]", RunE: runAdd }`. The root command (the one
    /// others are added to and that is added to none) names the program.
    fn commands(&mut self) {
        let Some(local) = self.out.specs.iter().find_map(|s| {
            (s.spec == "github.com/spf13/cobra")
                .then(|| s.names.first().map(|n| n.local.clone()))
                .flatten()
        }) else {
            return;
        };
        let n = self.toks.len();
        let mut found: Vec<(Option<String>, Cmd)> = Vec::new();
        for i in 0..n {
            if self.id(i) != Some(local.as_str())
                || !self.is_p(i + 1, b'.')
                || self.id(i + 2) != Some("Command")
                || !self.is_p(i + 3, b'{')
            {
                continue;
            }
            let open = i + 3;
            let close = self.group_end(open);
            let depth = self.toks[open].depth + 1;
            let mut name = None;
            let mut handler = None;
            for k in open + 1..close {
                if self.toks[k].depth != depth || !self.is_p(k + 1, b':') {
                    continue;
                }
                match self.id(k) {
                    Some("Use") => name = self.string(k + 2).and_then(|t| first_word(&t)),
                    Some("Run" | "RunE") => handler = self.id(k + 2).map(str::to_owned),
                    _ => {}
                }
            }
            // `var addCmd = &cobra.Command{` or `addCmd := &cobra.Command{`.
            let mut b = i;
            if b > 0 && self.is_p(b - 1, b'&') {
                b -= 1;
            }
            let var = if b >= 2 && self.is_p(b - 1, b'=') && self.is_p(b - 2, b':') {
                self.id(b - 3)
            } else if b >= 1 && self.is_p(b - 1, b'=') {
                self.id(b - 2)
            } else {
                None
            };
            if let Some(name) = name {
                found.push((
                    var.map(str::to_owned),
                    Cmd {
                        name,
                        line: self.line(i),
                        framework: "cobra".to_owned(),
                        handler,
                        ranges: vec![(self.line(i), self.line(close))],
                    },
                ));
            }
        }
        // `parent.AddCommand(child, …)`
        let mut parents: HashSet<String> = HashSet::new();
        let mut children: HashMap<String, ()> = HashMap::new();
        for i in 0..n {
            if self.id(i) == Some("AddCommand") && i >= 2 && self.is_p(i - 1, b'.') {
                if let Some(parent) = self.id(i - 2) {
                    parents.insert(parent.to_owned());
                }
                if self.is_p(i + 1, b'(') {
                    let close = self.group_end(i + 1);
                    for k in i + 2..close {
                        if let Some(child) = self.id(k) {
                            children.insert(child.to_owned(), ());
                        }
                    }
                }
            }
        }
        let is_root = |var: &Option<String>| {
            var.as_ref().is_some_and(|v| {
                (parents.contains(v) && !children.contains_key(v))
                    || v.to_ascii_lowercase().starts_with("root")
            })
        };
        for (var, cmd) in found {
            if is_root(&var) {
                self.out.flags.program.get_or_insert(cmd.name.clone());
            } else {
                self.out.commands.push(cmd);
            }
        }
    }
}

pub fn scan(bytes: &[u8]) -> Scan {
    let mut lexer = Lexer {
        s: bytes,
        i: 0,
        line: 1,
        depth: 0,
        paren: 0,
        toks: Vec::new(),
        build: Vec::new(),
    };
    lexer.run();
    let (toks, build) = (lexer.toks, lexer.build);
    let mut reader = Reader {
        skip: vec![false; toks.len()],
        toks: &toks,
        src: bytes,
        out: Scan::default(),
    };
    reader.run(&build);
    reader.out
}

#[cfg(test)]
mod tests {
    use super::super::testing::{CmdRow, table};
    use super::*;

    /// F4: 25 snippets: grouped imports with aliases, `_`, `.`, raw strings.
    #[test]
    fn f4_every_import_form_and_what_hides_one() {
        let rows: &[(&str, &[&str])] = &[
            ("package a\nimport \"fmt\"", &["go fmt @2"]),
            ("package a\nimport f \"fmt\"", &["go fmt @2"]),
            ("package a\nimport _ \"embed\"", &["go embed @2"]),
            ("package a\nimport . \"strings\"", &["go strings @2"]),
            (
                "package a\nimport (\n\t\"fmt\"\n\t\"os\"\n)",
                &["go fmt @3", "go os @4"],
            ),
            (
                "package a\nimport (\n\tf \"fmt\"\n\t_ \"embed\"\n\t. \"math\"\n)",
                &["go fmt @3", "go embed @4", "go math @5"],
            ),
            ("package a\nimport (\"a\"; \"b\")", &["go a @2", "go b @2"]),
            (
                "package a\nimport \"example.com/m/pkg\"",
                &["go example.com/m/pkg @2"],
            ),
            ("package a\nimport `raw/path`", &["go raw/path @2"]),
            (
                "package a\nimport (\n\t// \"no\"\n\t\"yes\"\n)",
                &["go yes @4"],
            ),
            (
                "package a\n/* import \"no\" */\nimport \"yes\"",
                &["go yes @3"],
            ),
            (
                "package a\nvar s = `\nimport \"no\"\n`\nimport \"late\"",
                &["go late @5"],
            ),
            ("package a\nvar s = \"import \\\"no\\\"\"", &[]),
            ("package a\n// import \"no\"", &[]),
            ("package a\nfunc f() { x := \"import\" }", &[]),
            (
                "//go:build linux\n\npackage a\nimport \"syscall\"",
                &["go syscall @4 cfg"],
            ),
            (
                "// +build windows\n\npackage a\nimport \"os\"",
                &["go os @4 cfg"],
            ),
            (
                "package a\n\nimport (\n\t\"fmt\"\n\n\t\"example.com/x\"\n)",
                &["go fmt @4", "go example.com/x @6"],
            ),
            (
                "package main\nimport \"fmt\"\nimport \"os\"",
                &["go fmt @2", "go os @3"],
            ),
            (
                "package a\nimport (\n\tyaml \"gopkg.in/yaml.v3\"\n)",
                &["go gopkg.in/yaml.v3 @3"],
            ),
            ("package a\nfunc importer() {}", &[]),
            ("package a\nvar r = 'x'\nimport \"after\"", &["go after @3"]),
            (
                "package a\nimport (\n\t\"a\" // trailing \"no\"\n)",
                &["go a @3"],
            ),
            ("package a\nimport (\n)", &[]),
            (
                "package a\nimport \"github.com/spf13/cobra\"",
                &["go github.com/spf13/cobra @2"],
            ),
        ];
        assert_eq!(rows.len(), 25);
        table(rows, |code| scan(code.as_bytes()));
    }

    #[test]
    fn a_name_given_a_function_is_a_function() {
        let s = scan(
            b"package a\n\nvar Check = func(n int) bool {\n\treturn n < 100\n}\n\nvar Max = func() int { return 3 }()\n\nvar (\n\tAdd = func(n int) int { return n }\n\tMin = 1\n)\n",
        );
        let kinds: Vec<(&str, &str)> = s
            .defs
            .iter()
            .map(|d| (d.name.as_str(), d.kind.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                ("Check", "func"),
                ("Max", "var"),
                ("Add", "func"),
                ("Min", "var")
            ]
        );
    }

    #[test]
    fn package_defs_refs_names() {
        let s = scan(
            b"package budget\n\nimport (\n\t\"example.com/app/store\"\n\tl \"example.com/app/limits\"\n)\n\nfunc Add(e int) bool {\n\tstore.Save(e)\n\treturn l.Check(e) && helper()\n}\n\nfunc helper() bool { return true }\n\ntype (\n\tA int\n\tB struct {\n\t\tX int\n\t}\n)\n\nvar Max = 3\n",
        );
        assert_eq!(s.flags.package.as_deref(), Some("budget"));
        assert_eq!(s.specs[0].names, vec![Name::whole("store")]);
        assert_eq!(s.specs[1].names, vec![Name::whole("l")]);
        let defs: Vec<(String, String, u32, u32)> = s
            .defs
            .iter()
            .map(|d| (d.name.clone(), d.kind.clone(), d.line, d.end))
            .collect();
        assert_eq!(
            defs,
            vec![
                ("Add".into(), "func".into(), 8, 11),
                ("helper".into(), "func".into(), 13, 13),
                ("A".into(), "type".into(), 16, 16),
                ("B".into(), "type".into(), 17, 19),
                ("Max".into(), "var".into(), 22, 22),
            ]
        );
        let refs: Vec<(String, u32)> = s.refs.iter().map(|r| (r.name.clone(), r.line)).collect();
        assert!(refs.contains(&("store.Save".into(), 9)), "{refs:?}");
        assert!(refs.contains(&("l.Check".into(), 10)), "{refs:?}");
        assert!(refs.contains(&("helper".into(), 10)), "{refs:?}");
        assert_eq!(package_name("gopkg.in/yaml.v3"), "yaml");
        assert_eq!(package_name("github.com/x/go-thing/v2"), "thing");
    }

    #[test]
    fn cobra_commands_and_program() {
        let s = scan(
            b"package cmd\n\nimport \"github.com/spf13/cobra\"\n\nvar rootCmd = &cobra.Command{\n\tUse: \"expense\",\n}\n\nvar addCmd = &cobra.Command{\n\tUse:  \"add [amount]\",\n\tRunE: runAdd,\n}\n\nfunc init() {\n\trootCmd.AddCommand(addCmd)\n}\n",
        );
        let got: Vec<CmdRow> = s
            .commands
            .iter()
            .map(|c| (c.name.clone(), c.handler.clone(), c.ranges.clone()))
            .collect();
        assert_eq!(
            got,
            vec![("add".into(), Some("runAdd".into()), vec![(9, 12)])]
        );
        assert_eq!(s.flags.program.as_deref(), Some("expense"));
    }
}
