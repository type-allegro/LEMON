//! Python scanner (docs/extension.md section 12.3): comments, single, triple-quoted and f-strings,
//! line continuations and brackets are honored; imports are found at any indentation.
use super::{Cmd, Def, Kind, Name, Ref, Scan, Spec, first_word};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq)]
enum T {
    Name,
    /// A string literal; `true` when it is an f-string (or t-string) with a placeholder.
    Str(String, bool),
    Num,
    Op(&'static str),
    Newline,
}

struct Tok {
    t: T,
    line: u32,
    start: usize,
    end: usize,
    /// Bracket depth around the token.
    depth: u32,
}

const OPS3: &[&str] = &["**=", "//=", ">>=", "<<=", "..."];
const OPS2: &[&str] = &[
    "==", "!=", "<=", ">=", "->", "**", "//", ":=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
    "<<", ">>", "@=",
];
const OPS1: &[&str] = &[
    "(", ")", "[", "]", "{", "}", ":", ",", ";", ".", "=", "+", "-", "*", "/", "%", "&", "|", "^",
    "~", "<", ">", "@", "!",
];

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
    line: u32,
    depth: u32,
    toks: Vec<Tok>,
}

fn ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b >= 0x80
}

fn ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80
}

impl<'a> Lexer<'a> {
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
        });
    }

    fn newline(&mut self) {
        if self.depth == 0 && self.toks.last().is_some_and(|t| t.t != T::Newline) {
            let line = self.line;
            self.push(T::Newline, self.i, line);
        }
    }

    fn run(&mut self) {
        while self.i < self.s.len() {
            let c = self.s[self.i];
            match c {
                b'\n' => {
                    self.newline();
                    self.line += 1;
                    self.i += 1;
                }
                b'\\' if self.peek(self.i + 1) == b'\n' => {
                    self.line += 1;
                    self.i += 2;
                }
                b'\\' if self.peek(self.i + 1) == b'\r' && self.peek(self.i + 2) == b'\n' => {
                    self.line += 1;
                    self.i += 3;
                }
                b' ' | b'\t' | b'\r' | 0x0c => self.i += 1,
                b'#' => {
                    while self.i < self.s.len() && self.s[self.i] != b'\n' {
                        self.i += 1;
                    }
                }
                b'\'' | b'"' => {
                    let (start, line) = (self.i, self.line);
                    let (value, subst) = self.string(false, false);
                    self.push(T::Str(value, subst), start, line);
                }
                b'0'..=b'9' => self.number(),
                b'.' if self.peek(self.i + 1).is_ascii_digit() => self.number(),
                _ if ident_start(c) => {
                    let (start, line) = (self.i, self.line);
                    while self.i < self.s.len() && ident_char(self.s[self.i]) {
                        self.i += 1;
                    }
                    let word = &self.s[start..self.i];
                    let quote = self.peek(self.i);
                    if (quote == b'\'' || quote == b'"') && word.len() <= 2 {
                        let lower: Vec<u8> = word.iter().map(u8::to_ascii_lowercase).collect();
                        let prefix = matches!(
                            lower.as_slice(),
                            b"r" | b"u"
                                | b"b"
                                | b"f"
                                | b"t"
                                | b"br"
                                | b"rb"
                                | b"fr"
                                | b"rf"
                                | b"tr"
                                | b"rt"
                        );
                        if prefix {
                            let raw = lower.contains(&b'r');
                            let fstr = lower.contains(&b'f') || lower.contains(&b't');
                            let (value, subst) = self.string(raw, fstr);
                            self.push(T::Str(value, subst), start, line);
                            continue;
                        }
                    }
                    self.push(T::Name, start, line);
                }
                _ => self.op(),
            }
        }
        self.newline();
    }

    fn number(&mut self) {
        let (start, line) = (self.i, self.line);
        while self.i < self.s.len() && (ident_char(self.s[self.i]) || self.s[self.i] == b'.') {
            self.i += 1;
        }
        self.push(T::Num, start, line);
    }

    fn op(&mut self) {
        let (start, line) = (self.i, self.line);
        let rest = &self.s[self.i..];
        let found = OPS3
            .iter()
            .chain(OPS2)
            .chain(OPS1)
            .find(|op| rest.starts_with(op.as_bytes()))
            .copied();
        match found {
            Some(op) => {
                self.i += op.len();
                match op {
                    "(" | "[" | "{" => {
                        self.push(T::Op(op), start, line);
                        self.depth += 1;
                    }
                    ")" | "]" | "}" => {
                        self.depth = self.depth.saturating_sub(1);
                        self.push(T::Op(op), start, line);
                    }
                    _ => self.push(T::Op(op), start, line),
                }
            }
            None => self.i += 1,
        }
    }

    /// A string from its opening quote. Returns the value and whether an f-string had a
    /// placeholder.
    fn string(&mut self, raw: bool, fstr: bool) -> (String, bool) {
        let q = self.s[self.i];
        let triple = self.peek(self.i + 1) == q && self.peek(self.i + 2) == q;
        self.i += if triple { 3 } else { 1 };
        let mut value = Vec::new();
        let mut subst = false;
        while self.i < self.s.len() {
            let c = self.s[self.i];
            if triple {
                if c == q && self.peek(self.i + 1) == q && self.peek(self.i + 2) == q {
                    self.i += 3;
                    break;
                }
            } else if c == q {
                self.i += 1;
                break;
            } else if c == b'\n' {
                break;
            }
            if c == b'\\' && self.i + 1 < self.s.len() {
                let next = self.s[self.i + 1];
                if next == b'\n' {
                    self.line += 1;
                }
                if raw {
                    value.push(b'\\');
                }
                value.push(next);
                self.i += 2;
                continue;
            }
            if fstr && c == b'{' {
                if self.peek(self.i + 1) == b'{' {
                    value.push(b'{');
                    self.i += 2;
                    continue;
                }
                subst = true;
                self.i += 1;
                self.placeholder();
                continue;
            }
            if c == b'\n' {
                self.line += 1;
            }
            value.push(c);
            self.i += 1;
        }
        (String::from_utf8_lossy(&value).into_owned(), subst)
    }

    /// The expression of an f-string placeholder, up to its `}`; quotes inside it start strings
    /// of their own (Python 3.12).
    fn placeholder(&mut self) {
        let mut nest = 0u32;
        while self.i < self.s.len() {
            let c = self.s[self.i];
            match c {
                b'{' | b'(' | b'[' => {
                    nest += 1;
                    self.i += 1;
                }
                b'}' if nest == 0 => {
                    self.i += 1;
                    return;
                }
                b'}' | b')' | b']' => {
                    nest = nest.saturating_sub(1);
                    self.i += 1;
                }
                b'\'' | b'"' => {
                    let prefix = self.i > 0 && matches!(self.s[self.i - 1], b'f' | b'F');
                    self.string(false, prefix);
                }
                b'\n' => {
                    self.line += 1;
                    self.i += 1;
                }
                _ => self.i += 1,
            }
        }
    }
}

/// One logical line: tokens `a..b` (without the newline), the indentation of its first token and
/// its last line.
struct Logical {
    a: usize,
    b: usize,
    indent: usize,
    last: u32,
}

struct Reader<'a> {
    toks: &'a [Tok],
    src: &'a [u8],
    out: Scan,
    skip: Vec<bool>,
}

const KEYWORDS: &[&str] = &[
    "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue",
    "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import",
    "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while",
    "with", "yield", "match", "case", "type",
];

impl<'a> Reader<'a> {
    fn text(&self, i: usize) -> &'a str {
        let t = &self.toks[i];
        std::str::from_utf8(&self.src[t.start..t.end]).unwrap_or("")
    }

    fn name(&self, i: usize) -> Option<&'a str> {
        match self.toks.get(i)?.t {
            T::Name => Some(self.text(i)),
            _ => None,
        }
    }

    fn is_op(&self, i: usize, op: &str) -> bool {
        matches!(self.toks.get(i), Some(Tok { t: T::Op(o), .. }) if *o == op)
    }

    fn literal(&self, i: usize) -> Option<String> {
        match &self.toks.get(i)?.t {
            T::Str(s, false) => Some(s.clone()),
            _ => None,
        }
    }

    fn line(&self, i: usize) -> u32 {
        self.toks.get(i).map_or(0, |t| t.line)
    }

    fn logical_lines(&self) -> Vec<Logical> {
        let mut out = Vec::new();
        let mut a = 0;
        for (i, tok) in self.toks.iter().enumerate() {
            if tok.t == T::Newline {
                if i > a {
                    out.push(self.logical(a, i));
                }
                a = i + 1;
            }
        }
        if a < self.toks.len() {
            out.push(self.logical(a, self.toks.len()));
        }
        out
    }

    fn logical(&self, a: usize, b: usize) -> Logical {
        let start = self.toks[a].start;
        let line_start = self.src[..start]
            .iter()
            .rposition(|c| *c == b'\n')
            .map_or(0, |p| p + 1);
        let indent = self.src[line_start..start]
            .iter()
            .map(|c| if *c == b'\t' { 8 } else { 1 })
            .sum();
        Logical {
            a,
            b,
            indent,
            last: self.toks[b - 1].line,
        }
    }

    /// A dotted name from `k`: its text and the index after it.
    fn dotted(&self, mut k: usize, b: usize) -> Option<(String, usize)> {
        let mut parts = vec![self.name(k)?.to_owned()];
        k += 1;
        while k + 1 < b && self.is_op(k, ".") && self.name(k + 1).is_some() {
            parts.push(self.text(k + 1).to_owned());
            k += 2;
        }
        Some((parts.join("."), k))
    }

    fn mark(&mut self, a: usize, b: usize) {
        for k in a..b.min(self.skip.len()) {
            self.skip[k] = true;
        }
    }

    /// `import a.b.c, d as e`.
    fn import(&mut self, p: usize, b: usize) {
        let line = self.line(p);
        let mut k = p + 1;
        let mut end = k;
        while k < b {
            let Some((path, next)) = self.dotted(k, b) else {
                break;
            };
            k = next;
            let mut local = path.clone();
            if self.name(k) == Some("as")
                && let Some(alias) = self.name(k + 1)
            {
                local = alias.to_owned();
                k += 2;
            }
            let mut spec = Spec::new(path, Kind::Import, line);
            spec.names = vec![Name::whole(local)];
            self.out.specs.push(spec);
            end = k;
            if self.is_op(k, ",") {
                k += 1;
            } else {
                break;
            }
        }
        self.mark(p, end);
    }

    /// `from ..a.b import (c, d as e)`, `from . import x`, `from a import *`.
    fn from(&mut self, p: usize, b: usize) {
        let line = self.line(p);
        let mut k = p + 1;
        let mut module = String::new();
        while k < b {
            if self.is_op(k, ".") {
                module.push('.');
                k += 1;
            } else if self.is_op(k, "...") {
                module.push_str("...");
                k += 1;
            } else {
                break;
            }
        }
        if self.name(k).is_some_and(|n| n != "import")
            && let Some((path, next)) = self.dotted(k, b)
        {
            module.push_str(&path);
            k = next;
        }
        if module.is_empty() || self.name(k) != Some("import") {
            return;
        }
        k += 1;
        let mut names = Vec::new();
        if self.is_op(k, "*") {
            names.push(Name::whole(""));
            k += 1;
        } else {
            let paren = self.is_op(k, "(");
            if paren {
                k += 1;
            }
            while k < b {
                let Some(name) = self.name(k) else { break };
                k += 1;
                let mut local = name;
                if self.name(k) == Some("as")
                    && let Some(alias) = self.name(k + 1)
                {
                    local = alias;
                    k += 2;
                }
                names.push(Name::new(name, local));
                if self.is_op(k, ",") {
                    k += 1;
                } else {
                    break;
                }
            }
            if paren && self.is_op(k, ")") {
                k += 1;
            }
        }
        let mut spec = Spec::new(module, Kind::Import, line);
        spec.names = names;
        self.out.specs.push(spec);
        self.mark(p, k);
    }

    /// `importlib.import_module("a")`, `import_module("a")`, `__import__("a")`.
    fn dynamic(&mut self, a: usize, b: usize) {
        for k in a..b {
            let call = match self.name(k) {
                Some("import_module") => {
                    !(k > 0 && self.is_op(k - 1, "."))
                        || (k >= 2 && self.name(k - 2) == Some("importlib"))
                }
                Some("__import__") => !(k > 0 && self.is_op(k - 1, ".")),
                _ => false,
            };
            if !call || !self.is_op(k + 1, "(") || self.is_op(k + 2, ")") {
                continue;
            }
            let line = self.line(k);
            let start = if k >= 2 && self.name(k - 2) == Some("importlib") {
                k - 2
            } else {
                k
            };
            if let Some(s) = self.literal(k + 2)
                && (self.is_op(k + 3, ")") || self.is_op(k + 3, ","))
            {
                let mut spec = Spec::new(s, Kind::Dynamic, line);
                let local = (start >= 2 && self.is_op(start - 1, "="))
                    .then(|| self.name(start - 2))
                    .flatten()
                    .unwrap_or("");
                spec.names = vec![Name::whole(local)];
                self.out.specs.push(spec);
            } else {
                let depth = self.toks[k + 1].depth;
                let close = (k + 2..b)
                    .find(|&e| self.toks[e].depth == depth && self.is_op(e, ")"))
                    .unwrap_or(b - 1);
                let raw = String::from_utf8_lossy(
                    &self.src
                        [self.toks[k + 1].end..self.toks[close].start.max(self.toks[k + 1].end)],
                );
                let mut text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
                if let Some((first, _)) = text.split_once(',')
                    && depth == self.toks[k + 1].depth
                {
                    text = first.trim().to_owned();
                }
                self.out
                    .specs
                    .push(Spec::computed(text, Kind::Dynamic, line));
            }
        }
    }

    /// Modules a framework imports by the name a statement gives it: Django's settings module,
    /// `ROOT_URLCONF`, `WSGI_APPLICATION`, `include("shop.urls")` and `INSTALLED_APPS`, and
    /// `uvicorn.run("app.main:app")`. An installed app is `app.*`: Django loads its models, its
    /// admin and more by their own names.
    fn framework(&mut self, a: usize, b: usize, django: bool) {
        for k in a..b {
            let (Some(word), line) = (self.name(k), self.line(k)) else {
                if self.literal(k).as_deref() == Some("DJANGO_SETTINGS_MODULE") {
                    // `setdefault("…", "shop.settings")` and `environ["…"] = "shop.settings"`.
                    let value = (k + 1..b.min(k + 4)).find_map(|v| self.literal(v));
                    self.named(value, self.line(k));
                }
                continue;
            };
            let set = self.is_op(k + 1, "=");
            match word {
                "ROOT_URLCONF" if set => self.named(self.literal(k + 2), line),
                "WSGI_APPLICATION" | "ASGI_APPLICATION" if set => {
                    let module = self
                        .literal(k + 2)
                        .and_then(|s| s.rsplit_once('.').map(|(m, _)| m.to_owned()));
                    self.named(module, line);
                }
                "include" if django && self.is_op(k + 1, "(") => {
                    let at = if self.is_op(k + 2, "(") { k + 3 } else { k + 2 };
                    self.named(self.literal(at), line);
                }
                "INSTALLED_APPS" if set || self.is_op(k + 1, "+=") => {
                    for v in k + 2..b {
                        let Some(app) = self.literal(v) else { continue };
                        // `shop.apps.ShopConfig` is the class of `shop.apps`.
                        let class = app
                            .rsplit_once('.')
                            .filter(|(_, c)| c.starts_with(|c: char| c.is_ascii_uppercase()));
                        let package = match class {
                            Some((module, _)) => {
                                self.named(Some(module.to_owned()), self.line(v));
                                module
                                    .rsplit_once('.')
                                    .map_or(module, |(p, _)| p)
                                    .to_owned()
                            }
                            None => app.clone(),
                        };
                        self.named(Some(format!("{package}.*")), self.line(v));
                    }
                }
                "run"
                    if self.is_op(k + 1, "(") && k >= 2 && self.name(k - 2) == Some("uvicorn") =>
                {
                    let module = self
                        .literal(k + 2)
                        .and_then(|s| s.split_once(':').map(|(m, _)| m.to_owned()));
                    self.named(module, line);
                }
                _ => {}
            }
        }
    }

    /// A dynamic import of a module a string names.
    fn named(&mut self, module: Option<String>, line: u32) {
        let Some(module) = module else { return };
        let dotted = module
            .strip_suffix(".*")
            .unwrap_or(&module)
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(ident_char));
        if dotted {
            let mut spec = Spec::new(module, Kind::Dynamic, line);
            spec.names = vec![Name::whole("")];
            self.out.specs.push(spec);
        }
    }

    fn run(&mut self) {
        let lines = self.logical_lines();
        let django = self
            .toks
            .iter()
            .any(|t| t.t == T::Name && &self.src[t.start..t.end] == b"django");
        let mut decorators: Option<u32> = None;
        // (name, kind, start line, logical index, name token)
        let mut tops: Vec<(String, &'static str, u32, usize, usize)> = Vec::new();
        for (li, l) in lines.iter().enumerate() {
            let (a, b) = (l.a, l.b);
            // Statement starts: the line start, after `;`, and after the `:` of a compound header.
            let mut starts = vec![a];
            for k in a..b {
                if (self.is_op(k, ";") || self.is_op(k, ":"))
                    && self.toks[k].depth == 0
                    && k + 1 < b
                {
                    starts.push(k + 1);
                }
            }
            for p in starts {
                match self.name(p) {
                    Some("import") => self.import(p, b),
                    Some("from") => self.from(p, b),
                    _ => {}
                }
            }
            self.dynamic(a, b);
            self.framework(a, b, django);
            if l.indent != 0 {
                continue;
            }
            let first = self.name(a);
            if self.is_op(a, "@") {
                decorators.get_or_insert(self.line(a));
                continue;
            }
            let start = decorators.take().unwrap_or(self.line(a));
            match first {
                Some("def") | Some("class") => {
                    if let Some(name) = self.name(a + 1) {
                        let kind = if first == Some("def") { "def" } else { "class" };
                        tops.push((name.to_owned(), kind, start, li, a + 1));
                    }
                }
                Some("async") if self.name(a + 1) == Some("def") => {
                    if let Some(name) = self.name(a + 2) {
                        tops.push((name.to_owned(), "def", start, li, a + 2));
                    }
                }
                Some("if") => {
                    let guard = (self.name(a + 1) == Some("__name__")
                        && self.is_op(a + 2, "==")
                        && self.literal(a + 3).as_deref() == Some("__main__"))
                        || (self.literal(a + 1).as_deref() == Some("__main__")
                            && self.is_op(a + 2, "==")
                            && self.name(a + 3) == Some("__name__"));
                    if guard {
                        self.out.flags.main_guard = true;
                    }
                }
                Some(word) if !KEYWORDS.contains(&word) => {
                    // `NAME = …`, `NAME: T = …`, `a, b = …` at the top level.
                    let mut k = a;
                    let mut names = Vec::new();
                    while let Some(name) = self.name(k) {
                        if KEYWORDS.contains(&name) {
                            names.clear();
                            break;
                        }
                        names.push((name.to_owned(), k));
                        if self.is_op(k + 1, ",") {
                            k += 2;
                        } else {
                            k += 1;
                            break;
                        }
                    }
                    if self.is_op(k, "=") || (names.len() == 1 && self.is_op(k, ":")) {
                        // `double = lambda n: n * 2` is a function.
                        let lambda = names.len() == 1
                            && self.is_op(k, "=")
                            && self.name(k + 1) == Some("lambda");
                        let kind = if lambda { "def" } else { "assign" };
                        for (name, at) in names {
                            tops.push((name, kind, start, li, at));
                        }
                    }
                }
                _ => {}
            }
        }
        // A definition ends before the next logical line at indentation 0.
        for (name, kind, start, li, at) in tops {
            let mut end = lines[li].last;
            for l in &lines[li + 1..] {
                if l.indent == 0 {
                    break;
                }
                end = l.last;
            }
            self.out.defs.push(Def::new(name, kind, start, end));
            self.skip[at] = true;
        }
        self.refs();
        self.commands(&lines);
    }

    fn refs(&mut self) {
        let mut named: HashSet<String> = HashSet::new();
        let mut whole: HashSet<String> = HashSet::new();
        for spec in &self.out.specs {
            for n in &spec.names {
                if n.local.is_empty() {
                    continue;
                }
                if n.is_whole() {
                    whole.insert(n.local.clone());
                } else {
                    named.insert(n.local.clone());
                }
            }
        }
        for def in &self.out.defs {
            named.insert(def.name.clone());
        }
        let mut refs = Vec::new();
        let n = self.toks.len();
        let mut i = 0;
        while i < n {
            if self.skip[i] || (i > 0 && self.is_op(i - 1, ".")) {
                i += 1;
                continue;
            }
            let Some(word) = self.name(i) else {
                i += 1;
                continue;
            };
            // The longest dotted whole-module local that starts here.
            let mut chain = vec![word.to_owned()];
            let mut k = i + 1;
            while self.is_op(k, ".") && self.name(k + 1).is_some() {
                chain.push(self.text(k + 1).to_owned());
                k += 2;
            }
            let mut found = false;
            for len in (1..=chain.len()).rev() {
                let local = chain[..len].join(".");
                if whole.contains(&local) {
                    let name = match chain.get(len) {
                        Some(member) => format!("{local}.{member}"),
                        None => local,
                    };
                    refs.push(Ref {
                        name,
                        line: self.line(i),
                    });
                    found = true;
                    break;
                }
            }
            if !found && named.contains(word) {
                refs.push(Ref {
                    name: word.to_owned(),
                    line: self.line(i),
                });
            }
            i += 1;
        }
        self.out.refs = refs;
    }

    /// argparse: `sub.add_parser("add")`, the handler of `.set_defaults(func=handler)`, and the
    /// program of `ArgumentParser(prog="…")`.
    fn commands(&mut self, lines: &[Logical]) {
        if !self
            .out
            .specs
            .iter()
            .any(|s| s.spec == "argparse" || s.spec.starts_with("argparse."))
        {
            return;
        }
        let mut found: Vec<(Option<String>, Cmd)> = Vec::new();
        for l in lines {
            for k in l.a..l.b {
                if self.name(k) == Some("ArgumentParser") && self.is_op(k + 1, "(") {
                    for e in k + 2..l.b {
                        if self.name(e) == Some("prog")
                            && self.is_op(e + 1, "=")
                            && let Some(p) = self.literal(e + 2)
                            && self.out.flags.program.is_none()
                        {
                            self.out.flags.program = Some(p);
                        }
                    }
                }
                if self.name(k) == Some("add_parser")
                    && k > 0
                    && self.is_op(k - 1, ".")
                    && self.is_op(k + 1, "(")
                    && let Some(text) = self.literal(k + 2)
                    && let Some(name) = first_word(&text)
                {
                    let var = (self.name(l.a).is_some() && self.is_op(l.a + 1, "="))
                        .then(|| self.text(l.a).to_owned());
                    let mut cmd = Cmd {
                        name,
                        line: self.line(k),
                        framework: "argparse".to_owned(),
                        handler: None,
                        ranges: vec![(self.line(l.a), l.last)],
                    };
                    cmd.handler = self.func_after(k, l.b);
                    found.push((var, cmd));
                }
            }
        }
        // `p.set_defaults(func=handler)` on a parser variable.
        for l in lines {
            for k in l.a..l.b {
                if self.name(k) == Some("set_defaults")
                    && k >= 2
                    && self.is_op(k - 1, ".")
                    && let Some(var) = self.name(k - 2)
                    && let Some(handler) = self.func_after(k, l.b)
                {
                    for (v, cmd) in &mut found {
                        if v.as_deref() == Some(var) && cmd.handler.is_none() {
                            cmd.handler = Some(handler.clone());
                            cmd.ranges.push((self.line(l.a), l.last));
                        }
                    }
                }
            }
        }
        self.out.commands = found.into_iter().map(|(_, c)| c).collect();
    }

    /// `func=name` after `k` on the same logical line.
    fn func_after(&self, k: usize, b: usize) -> Option<String> {
        (k..b).find_map(|e| {
            (self.name(e) == Some("func") && self.is_op(e + 1, "="))
                .then(|| self.name(e + 2).map(str::to_owned))
                .flatten()
        })
    }
}

pub fn scan(bytes: &[u8]) -> Scan {
    let mut lexer = Lexer {
        s: bytes,
        i: 0,
        line: 1,
        depth: 0,
        toks: Vec::new(),
    };
    lexer.run();
    let toks = lexer.toks;
    let mut reader = Reader {
        skip: vec![false; toks.len()],
        toks: &toks,
        src: bytes,
        out: Scan::default(),
    };
    reader.run();
    reader.out
}

#[cfg(test)]
mod tests {
    use super::super::testing::{CmdRow, table};
    use super::*;

    /// F2: 50 snippets: parenthesized and continued imports, triple-quoted strings containing
    /// `import`, f-strings, relative levels.
    #[test]
    fn f2_every_import_form_and_what_hides_one() {
        let rows: &[(&str, &[&str])] = &[
            // 0-9
            ("import os", &["import os @1"]),
            ("import a.b.c", &["import a.b.c @1"]),
            ("import a.b as x", &["import a.b @1"]),
            ("import a, b", &["import a @1", "import b @1"]),
            ("import a as x, b.c as y", &["import a @1", "import b.c @1"]),
            ("from a.b import c, d", &["import a.b @1"]),
            ("from a.b import (c, d)", &["import a.b @1"]),
            ("from a import (\n    c,\n    d,\n)", &["import a @1"]),
            ("from . import x", &["import . @1"]),
            ("from ..pkg import y", &["import ..pkg @1"]),
            // 10-19
            ("from ... import z", &["import ... @1"]),
            ("from .... import w", &["import .... @1"]),
            ("from .mod import f", &["import .mod @1"]),
            ("from a import *", &["import a @1"]),
            (
                "import a.b, \\\n    c.d",
                &["import a.b @1", "import c.d @1"],
            ),
            ("from a \\\n  import b", &["import a @1"]),
            (
                "def f():\n    import inner\n    return inner",
                &["import inner @2"],
            ),
            (
                "if TYPE_CHECKING:\n    from typing_extensions import Self",
                &["import typing_extensions @2"],
            ),
            (
                "try:\n    import ujson as json\nexcept ImportError:\n    import json",
                &["import ujson @2", "import json @4"],
            ),
            ("if x: import fast", &["import fast @1"]),
            // 20-29: strings and comments
            ("s = 'import no'", &[]),
            ("s = \"from no import x\"", &[]),
            ("s = '''\nimport no\n'''\nimport yes", &["import yes @4"]),
            (
                "s = \"\"\"\nfrom no import x\n\"\"\"\nfrom yes import z",
                &["import yes @4"],
            ),
            ("# import no\nimport yes", &["import yes @2"]),
            ("x = 1  # from no import y", &[]),
            ("s = r'\\'import no'\nimport yes", &["import yes @2"]),
            ("s = f'{x} import no'\nimport yes", &["import yes @2"]),
            (
                "s = f\"{d['k']} from no import y\"\nimport yes",
                &["import yes @2"],
            ),
            (
                "s = f'''\n{x}\nimport no\n'''\nimport yes",
                &["import yes @5"],
            ),
            // 30-39: dynamic imports
            ("importlib.import_module(\"a.b\")", &["dynamic a.b @1"]),
            (
                "m = importlib.import_module('plugins.csv')",
                &["dynamic plugins.csv @1"],
            ),
            ("__import__(\"a\")", &["dynamic a @1"]),
            ("importlib.import_module(name)", &["dynamic ? @1"]),
            (
                "importlib.import_module(f\"plugins.{x}\")",
                &["dynamic ? @1"],
            ),
            ("importlib.import_module(f\"plain\")", &["dynamic plain @1"]),
            ("__import__(\"a\" + b)", &["dynamic ? @1"]),
            (
                "from importlib import import_module\nimport_module(\"c\")",
                &["import importlib @1", "dynamic c @2"],
            ),
            ("obj.import_module(\"no\")", &[]),
            (
                "importlib.import_module(\n    \"wrapped\"\n)",
                &["dynamic wrapped @1"],
            ),
            // 40-49: positions and names that are not imports
            ("\n\nimport late", &["import late @3"]),
            ("x = 1; import a; import b", &["import a @1", "import b @1"]),
            ("raise X from err", &[]),
            ("yield from gen()", &[]),
            ("print('a'); from x import y", &["import x @1"]),
            ("class A:\n    from . import sibling", &["import . @2"]),
            (
                "from __future__ import annotations",
                &["import __future__ @1"],
            ),
            ("importer = 1\nimport_this = 2", &[]),
            ("s = b'import no'\nimport yes", &["import yes @2"]),
            (
                "x = (\n  'a'\n  'import no'\n)\nimport yes",
                &["import yes @5"],
            ),
        ];
        assert_eq!(rows.len(), 50);
        table(rows, |code| scan(code.as_bytes()));
    }

    #[test]
    fn a_name_given_a_lambda_is_a_function() {
        let s = scan(
            b"double = lambda n: n * 2\nkeys = sorted([1], key=lambda n: n)\na, b = lambda: 1, 2\n",
        );
        let kinds: Vec<(&str, &str)> = s
            .defs
            .iter()
            .map(|d| (d.name.as_str(), d.kind.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                ("double", "def"),
                ("keys", "assign"),
                ("a", "assign"),
                ("b", "assign")
            ]
        );
    }

    #[test]
    fn names_defs_refs_main_guard() {
        let s = scan(
            b"import a.b as x\nimport os.path\nfrom .limits import check_limit, other as o\n\n@decorator\ndef add(e):\n    if check_limit(e):\n        x.write(e)\n    return os.path.join('a')\n\nclass Store:\n    pass\n\nLIMIT: int = 5\nif __name__ == \"__main__\":\n    add(1)\n",
        );
        assert_eq!(s.specs[0].names, vec![Name::whole("x")]);
        assert_eq!(s.specs[1].names, vec![Name::whole("os.path")]);
        assert_eq!(
            s.specs[2].names,
            vec![
                Name::new("check_limit", "check_limit"),
                Name::new("other", "o")
            ]
        );
        let defs: Vec<(String, String, u32, u32)> = s
            .defs
            .iter()
            .map(|d| (d.name.clone(), d.kind.clone(), d.line, d.end))
            .collect();
        assert_eq!(
            defs,
            vec![
                ("add".into(), "def".into(), 5, 9),
                ("Store".into(), "class".into(), 11, 12),
                ("LIMIT".into(), "assign".into(), 14, 14),
            ]
        );
        assert!(s.flags.main_guard);
        let refs: Vec<(String, u32)> = s.refs.iter().map(|r| (r.name.clone(), r.line)).collect();
        assert!(refs.contains(&("check_limit".into(), 7)), "{refs:?}");
        assert!(refs.contains(&("x.write".into(), 8)), "{refs:?}");
        assert!(refs.contains(&("os.path.join".into(), 9)), "{refs:?}");
        assert!(refs.contains(&("add".into(), 16)), "{refs:?}");
    }

    #[test]
    fn argparse_commands_with_handlers() {
        let s = scan(
            b"import argparse\nfrom .cmds import run_add\n\ndef main():\n    parser = argparse.ArgumentParser(prog=\"expense\")\n    sub = parser.add_subparsers()\n    add = sub.add_parser(\"add\", help=\"Add\")\n    add.set_defaults(func=run_add)\n    sub.add_parser(\"report\").set_defaults(func=report)\n",
        );
        let got: Vec<CmdRow> = s
            .commands
            .iter()
            .map(|c| (c.name.clone(), c.handler.clone(), c.ranges.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("add".into(), Some("run_add".into()), vec![(7, 7), (8, 8)]),
                ("report".into(), Some("report".into()), vec![(9, 9)]),
            ]
        );
        assert_eq!(s.flags.program.as_deref(), Some("expense"));
    }
}
