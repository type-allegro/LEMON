//! Rust scanner (docs/extension.md section 12.3): nested block comments, raw strings, char
//! literals and lifetimes are honored; `use` trees are expanded; `mod` items carry their inline
//! folder, `#[path]` and `cfg`.
use super::{Cmd, Def, Kind, Name, Ref, Scan, Spec};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq)]
enum T {
    Id,
    Str(String),
    Char,
    Life,
    Num,
    P(u8),
    /// `::`
    Colons,
    /// `=>`
    Arrow,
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
                }
                b'/' if self.peek(self.i + 1) == b'*' => self.block_comment(),
                b'"' => {
                    let value = self.string();
                    self.push(T::Str(value), start, line);
                }
                b'\'' => self.quote(),
                b'0'..=b'9' => {
                    while self.i < self.s.len() {
                        let d = self.s[self.i];
                        if ident_char(d) || (d == b'.' && self.peek(self.i + 1).is_ascii_digit()) {
                            self.i += 1;
                        } else {
                            break;
                        }
                    }
                    self.push(T::Num, start, line);
                }
                _ if ident_start(c) => {
                    while self.i < self.s.len() && ident_char(self.s[self.i]) {
                        self.i += 1;
                    }
                    let word = &self.s[start..self.i];
                    let next = self.peek(self.i);
                    let raw_prefix = matches!(word, b"r" | b"br" | b"cr");
                    if raw_prefix && (next == b'"' || (next == b'#' && self.raw_ahead())) {
                        let value = self.raw_string();
                        self.push(T::Str(value), start, line);
                    } else if matches!(word, b"b" | b"c") && next == b'"' {
                        let value = self.string();
                        self.push(T::Str(value), start, line);
                    } else if word == b"b" && next == b'\'' {
                        self.quote();
                    } else if word == b"r" && next == b'#' && ident_start(self.peek(self.i + 1)) {
                        // A raw identifier `r#type`.
                        self.i += 1;
                        let at = self.i;
                        while self.i < self.s.len() && ident_char(self.s[self.i]) {
                            self.i += 1;
                        }
                        self.toks.push(Tok {
                            t: T::Id,
                            line,
                            start: at,
                            end: self.i,
                            depth: self.depth,
                            paren: self.paren,
                        });
                    } else {
                        self.push(T::Id, start, line);
                    }
                }
                b':' if self.peek(self.i + 1) == b':' => {
                    self.i += 2;
                    self.push(T::Colons, start, line);
                }
                b'=' if self.peek(self.i + 1) == b'>' => {
                    self.i += 2;
                    self.push(T::Arrow, start, line);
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

    fn block_comment(&mut self) {
        self.i += 2;
        let mut nest = 1;
        while self.i < self.s.len() && nest > 0 {
            if self.s[self.i] == b'/' && self.peek(self.i + 1) == b'*' {
                nest += 1;
                self.i += 2;
            } else if self.s[self.i] == b'*' && self.peek(self.i + 1) == b'/' {
                nest -= 1;
                self.i += 2;
            } else {
                if self.s[self.i] == b'\n' {
                    self.line += 1;
                }
                self.i += 1;
            }
        }
    }

    fn string(&mut self) -> String {
        self.i += 1;
        let mut value = Vec::new();
        while self.i < self.s.len() {
            let c = self.s[self.i];
            match c {
                b'"' => {
                    self.i += 1;
                    break;
                }
                b'\\' => {
                    let next = self.peek(self.i + 1);
                    if next == b'\n' {
                        self.line += 1;
                    } else {
                        value.push(next);
                    }
                    self.i += 2;
                }
                _ => {
                    if c == b'\n' {
                        self.line += 1;
                    }
                    value.push(c);
                    self.i += 1;
                }
            }
        }
        String::from_utf8_lossy(&value).into_owned()
    }

    /// Whether `#…#"` follows: a raw string rather than `r#ident`.
    fn raw_ahead(&self) -> bool {
        let mut j = self.i;
        while self.peek(j) == b'#' {
            j += 1;
        }
        self.peek(j) == b'"'
    }

    fn raw_string(&mut self) -> String {
        let mut hashes = 0;
        while self.peek(self.i) == b'#' {
            hashes += 1;
            self.i += 1;
        }
        self.i += 1;
        let start = self.i;
        while self.i < self.s.len() {
            if self.s[self.i] == b'"' && (1..=hashes).all(|h| self.peek(self.i + h) == b'#') {
                let value = String::from_utf8_lossy(&self.s[start..self.i]).into_owned();
                self.i += 1 + hashes;
                return value;
            }
            if self.s[self.i] == b'\n' {
                self.line += 1;
            }
            self.i += 1;
        }
        String::from_utf8_lossy(&self.s[start..]).into_owned()
    }

    /// A char literal `'x'`, `'\n'`, `'\u{1F600}'`, or a lifetime or label `'a`.
    fn quote(&mut self) {
        let (start, line) = (self.i, self.line);
        self.i += 1;
        if self.peek(self.i) == b'\\' {
            self.i += 2;
            while self.i < self.s.len() && self.s[self.i] != b'\'' && self.s[self.i] != b'\n' {
                self.i += 1;
            }
            self.i += 1;
            self.push(T::Char, start, line);
            return;
        }
        let first = self.peek(self.i);
        let width = match first {
            0..=0x7f => 1,
            0xc0..=0xdf => 2,
            0xe0..=0xef => 3,
            _ => 4,
        };
        if self.peek(self.i + width) == b'\'' {
            self.i += width + 1;
            self.push(T::Char, start, line);
            return;
        }
        while self.i < self.s.len() && ident_char(self.s[self.i]) {
            self.i += 1;
        }
        self.push(T::Life, start, line);
    }
}

#[derive(Default, Clone)]
struct Attrs {
    cfg: bool,
    path: Option<String>,
    subcommand: bool,
    rename: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    /// An inline `mod x { … }`.
    Module,
    Impl,
    /// A function body, a struct or enum body, a block: no items at module level inside.
    Other,
}

struct Frame {
    scope: Scope,
    depth: u32,
    name: String,
    cfg: bool,
}

/// One leaf of an expanded `use` tree.
struct Leaf {
    segs: Vec<String>,
    glob: bool,
    alias: Option<String>,
    line: u32,
}

struct Reader<'a> {
    toks: &'a [Tok],
    src: &'a [u8],
    out: Scan,
    skip: Vec<bool>,
    frames: Vec<Frame>,
    /// Leaf locals: the names `use` brought into scope.
    locals: Vec<String>,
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

    fn is(&self, i: usize, t: &T) -> bool {
        self.toks.get(i).is_some_and(|tok| tok.t == *t)
    }

    fn line(&self, i: usize) -> u32 {
        self.toks.get(i).map_or(0, |t| t.line)
    }

    fn scope(&self) -> Scope {
        self.frames.last().map_or(Scope::Module, |f| f.scope)
    }

    fn inline_path(&self) -> String {
        self.frames
            .iter()
            .filter(|f| f.scope == Scope::Module)
            .map(|f| f.name.as_str())
            .collect::<Vec<_>>()
            .join("::")
    }

    fn enclosing_cfg(&self) -> bool {
        self.out.flags.file_cfg || self.frames.iter().any(|f| f.cfg)
    }

    /// The `]` that closes the `[` at `open`.
    fn bracket_end(&self, open: usize) -> usize {
        let level = self.toks[open].paren;
        (open + 1..self.toks.len())
            .find(|&k| self.toks[k].paren == level && self.is_p(k, b']'))
            .unwrap_or(self.toks.len() - 1)
    }

    /// The token that closes the group opened at `open` (`{`, `(` or `[`).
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

    /// Reads `#[…]` or `#![…]` at `i`. Returns the index after it.
    fn attribute(&mut self, i: usize, attrs: &mut Attrs) -> usize {
        let inner = self.is_p(i + 1, b'!');
        let open = if inner { i + 2 } else { i + 1 };
        if !self.is_p(open, b'[') {
            return i + 1;
        }
        let close = self.bracket_end(open);
        let body = open + 1;
        let has = |word: &str| (body..close).any(|k| self.id(k) == Some(word));
        match self.id(body) {
            Some("cfg") => {
                if has("test") {
                    self.out.flags.cfg_test = true;
                }
                if inner && self.frames.is_empty() {
                    self.out.flags.file_cfg = true;
                } else {
                    attrs.cfg = true;
                }
            }
            Some("path") if self.is_p(body + 1, b'=') => {
                if let Some(T::Str(value)) = self.toks.get(body + 2).map(|t| &t.t) {
                    attrs.path = Some(value.clone());
                }
            }
            Some("derive") if has("Subcommand") => attrs.subcommand = true,
            Some("command" | "clap") => {
                for k in body..close {
                    if self.id(k) == Some("name")
                        && self.is_p(k + 1, b'=')
                        && let Some(T::Str(value)) = self.toks.get(k + 2).map(|t| &t.t)
                    {
                        attrs.rename = Some(value.clone());
                    }
                }
            }
            _ => {}
        }
        close + 1
    }

    /// The index of the `{` that opens the item's body, or of the `;` that ends it.
    fn body_or_end(&self, from: usize) -> usize {
        let depth = self.toks[from].depth;
        let paren = self.toks[from].paren;
        (from..self.toks.len())
            .find(|&k| {
                self.toks[k].depth == depth
                    && self.toks[k].paren == paren
                    && (self.is_p(k, b'{') || self.is_p(k, b';'))
            })
            .unwrap_or(self.toks.len() - 1)
    }

    fn def(&mut self, name: &str, kind: &str, start: usize, end: usize, at: usize) {
        self.out
            .defs
            .push(Def::new(name, kind, self.line(start), self.line(end)));
        self.skip[at] = true;
    }

    fn run(&mut self) {
        let n = self.toks.len();
        let mut i = 0;
        let mut attrs = Attrs::default();
        let mut item_start: Option<usize> = None;
        while i < n {
            let depth = self.toks[i].depth;
            while self.frames.last().is_some_and(|f| f.depth > depth) {
                self.frames.pop();
            }
            if self.is_p(i, b'#') {
                item_start.get_or_insert(i);
                i = self.attribute(i, &mut attrs);
                continue;
            }
            if self.is_p(i, b';') || self.is_p(i, b'}') || self.is_p(i, b'{') {
                attrs = Attrs::default();
                item_start = None;
                i += 1;
                continue;
            }
            // `impl Trait + use<'a>` (precise capturing) is not a `use` item.
            if self.id(i) == Some("use") && !self.is_p(i + 1, b'<') {
                i = self.use_tree(i, &attrs);
                attrs = Attrs::default();
                item_start = None;
                continue;
            }
            let scope = self.scope();
            if scope == Scope::Other {
                self.arm(i);
                i += 1;
                continue;
            }
            let start = *item_start.get_or_insert(i);
            match self.id(i) {
                Some("pub") => {
                    i += if self.is_p(i + 1, b'(') {
                        self.group_end(i + 1) - i + 1
                    } else {
                        1
                    };
                    continue;
                }
                Some("unsafe" | "async" | "default" | "auto") => {
                    i += 1;
                    continue;
                }
                Some("extern") if self.id(i + 1) == Some("crate") => {
                    if let Some(name) = self.id(i + 2) {
                        let alias = (self.id(i + 3) == Some("as"))
                            .then(|| self.id(i + 4))
                            .flatten()
                            .unwrap_or(name);
                        let mut spec = Spec::new(name, Kind::Use, self.line(i));
                        spec.names = vec![Name::whole(alias)];
                        spec.scope = self.inline_path();
                        spec.cfg = attrs.cfg || self.enclosing_cfg();
                        self.out.specs.push(spec);
                        self.locals.push(alias.to_owned());
                    }
                    let end = self.body_or_end(i);
                    self.mark(i, end);
                    i = end + 1;
                    attrs = Attrs::default();
                    item_start = None;
                    continue;
                }
                Some("extern") => {
                    i += 1;
                    if matches!(self.toks.get(i).map(|t| &t.t), Some(T::Str(_))) {
                        i += 1;
                    }
                    if self.is_p(i, b'{') {
                        // `extern "C" { … }`: foreign items, not module items.
                        let end = self.group_end(i);
                        i = end + 1;
                        attrs = Attrs::default();
                        item_start = None;
                    }
                    continue;
                }
                Some("mod") => {
                    if let Some(name) = self.id(i + 1) {
                        let cfg = attrs.cfg || self.enclosing_cfg();
                        if self.is_p(i + 2, b';') {
                            let mut spec = Spec::new(name, Kind::Mod, self.line(i));
                            spec.scope = self.inline_path();
                            spec.cfg = cfg;
                            spec.extra = attrs.path.clone().unwrap_or_default();
                            self.out.specs.push(spec);
                            self.def(name, "mod", start, i + 2, i + 1);
                            i += 3;
                        } else if self.is_p(i + 2, b'{') {
                            let end = self.group_end(i + 2);
                            self.def(name, "mod", start, end, i + 1);
                            // An inline module: `local` holds the inline path around it.
                            let scope = self.inline_path();
                            if let Some(def) = self.out.defs.last_mut() {
                                def.local = Some(scope);
                            }
                            self.frames.push(Frame {
                                scope: Scope::Module,
                                depth: self.toks[i + 2].depth + 1,
                                name: name.to_owned(),
                                cfg: attrs.cfg,
                            });
                            i += 3;
                        } else {
                            i += 1;
                        }
                    } else {
                        i += 1;
                    }
                    attrs = Attrs::default();
                    item_start = None;
                    continue;
                }
                Some("fn") => {
                    let name = self.id(i + 1).unwrap_or("");
                    let body = self.body_or_end(i);
                    let end = if self.is_p(body, b'{') {
                        self.group_end(body)
                    } else {
                        body
                    };
                    if !name.is_empty() {
                        self.def(name, "fn", start, end, i + 1);
                    }
                    if self.is_p(body, b'{') {
                        // A `cfg` on the item covers every `use` in its body.
                        self.frames.push(Frame {
                            scope: Scope::Other,
                            depth: self.toks[body].depth + 1,
                            name: String::new(),
                            cfg: attrs.cfg,
                        });
                    }
                    i = body + 1;
                    attrs = Attrs::default();
                    item_start = None;
                    continue;
                }
                Some(
                    word @ ("struct" | "union" | "enum" | "trait" | "type" | "const" | "static"),
                ) if scope == Scope::Module || matches!(word, "type" | "const") => {
                    let mut at = i + 1;
                    if word == "static" && self.id(at) == Some("mut") {
                        at += 1;
                    }
                    if word == "const"
                        && matches!(self.id(at), Some("fn" | "unsafe" | "async" | "extern"))
                    {
                        i += 1;
                        continue;
                    }
                    let name = self.id(at).unwrap_or("_");
                    let body = self.body_or_end(i);
                    let end = if self.is_p(body, b'{') {
                        let close = self.group_end(body);
                        // `struct A(u8);` or `const X: T = T { … };` ends at the `;` after.
                        if matches!(word, "const" | "static" | "type") {
                            self.body_after(close)
                        } else {
                            close
                        }
                    } else {
                        body
                    };
                    if name != "_" {
                        self.def(name, word, start, end, at);
                    }
                    if word == "enum" && attrs.subcommand && self.is_p(body, b'{') {
                        self.subcommands(name, body, end);
                    }
                    if word == "trait" && self.is_p(body, b'{') {
                        self.frames.push(Frame {
                            scope: Scope::Impl,
                            depth: self.toks[body].depth + 1,
                            name: String::new(),
                            cfg: attrs.cfg,
                        });
                        i = body + 1;
                    } else {
                        i = end + 1;
                    }
                    attrs = Attrs::default();
                    item_start = None;
                    continue;
                }
                Some("impl") => {
                    let body = self.body_or_end(i);
                    if self.is_p(body, b'{') {
                        self.frames.push(Frame {
                            scope: Scope::Impl,
                            depth: self.toks[body].depth + 1,
                            name: String::new(),
                            cfg: attrs.cfg,
                        });
                    }
                    i = body + 1;
                    attrs = Attrs::default();
                    item_start = None;
                    continue;
                }
                Some("macro_rules") if self.is_p(i + 1, b'!') => {
                    if let Some(name) = self.id(i + 2) {
                        let open = i + 3;
                        let end = if self.is_p(open, b'{') || self.is_p(open, b'(') {
                            self.group_end(open)
                        } else {
                            open
                        };
                        self.def(name, "macro", start, end, i + 2);
                        i = end + 1;
                    } else {
                        i += 1;
                    }
                    attrs = Attrs::default();
                    item_start = None;
                    continue;
                }
                _ => {}
            }
            self.arm(i);
            i += 1;
        }
        self.refs();
    }

    /// The `;` that ends an item after the group closed at `close`, if it is the next token.
    fn body_after(&self, close: usize) -> usize {
        let depth = self.toks[close].depth;
        (close + 1..self.toks.len())
            .find(|&k| self.toks[k].depth == depth && self.is_p(k, b';'))
            .unwrap_or(close)
    }

    fn mark(&mut self, a: usize, b: usize) {
        for k in a..=b.min(self.skip.len().saturating_sub(1)) {
            self.skip[k] = true;
        }
    }

    fn use_tree(&mut self, i: usize, attrs: &Attrs) -> usize {
        let public = i > 0
            && (self.id(i - 1) == Some("pub")
                || (self.is_p(i - 1, b')') && {
                    let mut k = i - 1;
                    while k > 0 && !self.is_p(k, b'(') {
                        k -= 1;
                    }
                    k > 0 && self.id(k - 1) == Some("pub")
                }));
        let mut k = i + 1;
        let mut leaves = Vec::new();
        self.tree(&mut k, &[], &mut leaves);
        let end = (k..self.toks.len())
            .find(|&e| self.is_p(e, b';') && self.toks[e].depth == self.toks[i].depth)
            .unwrap_or(k);
        let scope = self.inline_path();
        let cfg = attrs.cfg || self.enclosing_cfg();
        for leaf in leaves {
            if leaf.segs.is_empty() {
                continue;
            }
            let mut text = leaf.segs.join("::");
            let names = if leaf.glob {
                text.push_str("::*");
                vec![Name::whole("")]
            } else {
                let last = leaf.segs.last().cloned().unwrap_or_default();
                let local = leaf.alias.clone().unwrap_or_else(|| last.clone());
                if local != "_" {
                    self.locals.push(local.clone());
                }
                vec![Name::new(last, local)]
            };
            let mut spec = Spec::new(text, Kind::Use, leaf.line);
            spec.public = public;
            spec.scope = scope.clone();
            spec.cfg = cfg;
            spec.names = names;
            self.out.specs.push(spec);
        }
        self.mark(i, end);
        end + 1
    }

    fn tree(&self, k: &mut usize, prefix: &[String], out: &mut Vec<Leaf>) {
        let mut segs = prefix.to_vec();
        if self.is(*k, &T::Colons) {
            *k += 1;
        }
        let mut line = self.line(*k);
        loop {
            match self.toks.get(*k).map(|t| &t.t) {
                Some(T::Id) if self.id(*k) != Some("as") => {
                    segs.push(self.text(*k).to_owned());
                    line = self.line(*k);
                    *k += 1;
                    if self.is(*k, &T::Colons) {
                        *k += 1;
                        continue;
                    }
                    break;
                }
                Some(T::P(b'*')) => {
                    out.push(Leaf {
                        segs,
                        glob: true,
                        alias: None,
                        line: self.line(*k),
                    });
                    *k += 1;
                    return;
                }
                Some(T::P(b'{')) => {
                    *k += 1;
                    loop {
                        if self.is_p(*k, b'}') {
                            *k += 1;
                            break;
                        }
                        if *k >= self.toks.len() || self.is_p(*k, b';') {
                            return;
                        }
                        let before = *k;
                        self.tree(k, &segs, out);
                        if self.is_p(*k, b',') {
                            *k += 1;
                        } else if self.is_p(*k, b'}') {
                            *k += 1;
                            break;
                        } else if *k == before {
                            *k += 1;
                        }
                    }
                    return;
                }
                _ => break,
            }
        }
        let mut alias = None;
        if self.id(*k) == Some("as")
            && let Some(name) = self.id(*k + 1)
        {
            alias = Some(name.to_owned());
            *k += 2;
        }
        if segs.last().map(String::as_str) == Some("self") {
            segs.pop();
        }
        if segs.len() > prefix.len()
            || alias.is_some()
            || !segs.is_empty() && segs.len() == prefix.len()
        {
            out.push(Leaf {
                segs,
                glob: false,
                alias,
                line,
            });
        }
    }

    /// The variants of a `#[derive(Subcommand)]` enum, kebab-cased.
    fn subcommands(&mut self, enum_name: &str, open: usize, close: usize) {
        let depth = self.toks[open].depth + 1;
        let mut k = open + 1;
        let mut expect = true;
        let mut rename: Option<String> = None;
        while k < close {
            if self.toks[k].depth == depth && self.toks[k].paren == self.toks[open].paren {
                if self.is_p(k, b'#') {
                    let mut attrs = Attrs::default();
                    k = self.attribute(k, &mut attrs);
                    if attrs.rename.is_some() {
                        rename = attrs.rename;
                    }
                    continue;
                }
                if self.is_p(k, b',') {
                    expect = true;
                } else if expect && let Some(variant) = self.id(k) {
                    expect = false;
                    let name = rename.take().unwrap_or_else(|| kebab(variant));
                    self.out.commands.push(Cmd {
                        name,
                        line: self.line(k),
                        framework: "clap".to_owned(),
                        handler: Some(format!("{enum_name}::{variant}")),
                        ranges: vec![(self.line(k), self.line(k))],
                    });
                }
            }
            k += 1;
        }
    }

    /// A match arm `Enum::Variant … => …`: a row of framework `arm`.
    fn arm(&mut self, i: usize) {
        let Some(first) = self.id(i) else { return };
        if !first.starts_with(|c: char| c.is_ascii_uppercase())
            || first == "Self"
            || !self.is(i + 1, &T::Colons)
            || (i > 0 && self.is(i - 1, &T::Colons))
        {
            return;
        }
        let Some(variant) = self.id(i + 2) else {
            return;
        };
        if self.is(i + 3, &T::Colons) {
            return;
        }
        let depth = self.toks[i].depth;
        let mut k = i + 3;
        let limit = (i + 80).min(self.toks.len());
        while k < limit {
            let tok = &self.toks[k];
            if tok.depth < depth {
                return;
            }
            match tok.t {
                T::Arrow if tok.depth == depth => break,
                T::P(b';') | T::P(b'=') => return,
                T::P(b',') if tok.depth == depth && tok.paren <= self.toks[i].paren => return,
                T::P(b'{') if k == i + 3 => {
                    k = self.group_end(k) + 1;
                    continue;
                }
                T::P(b'{') => return,
                _ => {}
            }
            k += 1;
        }
        if k >= limit {
            return;
        }
        let arrow = k;
        let end = if self.is_p(arrow + 1, b'{') {
            self.group_end(arrow + 1)
        } else {
            let paren = self.toks[arrow].paren;
            (arrow + 1..self.toks.len())
                .find(|&e| {
                    let t = &self.toks[e];
                    t.depth < depth || (t.depth == depth && t.paren == paren && self.is_p(e, b','))
                })
                .map_or(self.toks.len() - 1, |e| e - 1)
        };
        self.out.commands.push(Cmd {
            name: format!("{first}::{variant}"),
            line: self.line(i),
            framework: "arm".to_owned(),
            handler: None,
            ranges: vec![(self.line(i), self.line(end))],
        });
    }

    fn refs(&mut self) {
        let locals: HashSet<String> = self.locals.iter().cloned().collect();
        let defs: HashSet<String> = self.out.defs.iter().map(|d| d.name.clone()).collect();
        let mut refs = Vec::new();
        for i in 0..self.toks.len() {
            if self.skip[i] || (i > 0 && (self.is_p(i - 1, b'.') || self.is(i - 1, &T::Colons))) {
                continue;
            }
            let Some(word) = self.id(i) else { continue };
            if locals.contains(word) || defs.contains(word) {
                // `a::b` names `b` of `a`: a module of a `use` or of a `mod` item, or a type.
                if self.is(i + 1, &T::Colons)
                    && let Some(member) = self.id(i + 2)
                {
                    refs.push(Ref {
                        name: format!("{word}.{member}"),
                        line: self.line(i),
                    });
                }
                refs.push(Ref {
                    name: word.to_owned(),
                    line: self.line(i),
                });
            }
        }
        self.out.refs = refs;
    }
}

/// `ListAll` → `list-all`, the way clap names a subcommand.
pub fn kebab(name: &str) -> String {
    let mut out = String::new();
    for (i, c) in name.chars().enumerate() {
        if c.is_uppercase() {
            if i > 0 {
                out.push('-');
            }
            out.extend(c.to_lowercase());
        } else if c == '_' {
            out.push('-');
        } else {
            out.push(c);
        }
    }
    out
}

pub fn scan(bytes: &[u8]) -> Scan {
    let mut lexer = Lexer {
        s: bytes,
        i: 0,
        line: 1,
        depth: 0,
        paren: 0,
        toks: Vec::new(),
    };
    lexer.run();
    let toks = lexer.toks;
    let mut reader = Reader {
        skip: vec![false; toks.len()],
        toks: &toks,
        src: bytes,
        out: Scan::default(),
        frames: Vec::new(),
        locals: Vec::new(),
    };
    if !toks.is_empty() {
        reader.run();
    }
    reader.out
}

#[cfg(test)]
mod tests {
    use super::super::testing::table;
    use super::*;

    type ClapRow = (String, String, Option<String>, Vec<(u32, u32)>);

    /// F3: 50 snippets: nested use trees, raw strings, nested block comments, `#[path]`, inline
    /// mods, `cfg`.
    #[test]
    fn f3_every_use_and_mod_form_and_what_hides_one() {
        let rows: &[(&str, &[&str])] = &[
            // 0-9
            ("use std::fs;", &["use std::fs @1"]),
            ("use crate::a::b;", &["use crate::a::b @1"]),
            ("use a::{b, c};", &["use a::b @1", "use a::c @1"]),
            (
                "use a::{b, c::{d, e}};",
                &["use a::b @1", "use a::c::d @1", "use a::c::e @1"],
            ),
            ("use a::{self, b};", &["use a @1", "use a::b @1"]),
            ("use a::*;", &["use a::* @1"]),
            ("use a::b as c;", &["use a::b @1"]),
            ("use a::{b as c, d::*};", &["use a::b @1", "use a::d::* @1"]),
            ("use super::x;", &["use super::x @1"]),
            ("use super::super::y;", &["use super::super::y @1"]),
            // 10-19
            ("use self::m::z;", &["use self::m::z @1"]),
            ("use ::ext::thing;", &["use ext::thing @1"]),
            ("pub use crate::api::Api;", &["use crate::api::Api @1 pub"]),
            ("pub(crate) use inner::X;", &["use inner::X @1 pub"]),
            (
                "use std::{\n    fs,\n    io::{self, Read},\n};",
                &["use std::fs @2", "use std::io @3", "use std::io::Read @3"],
            ),
            ("use {a::b, c};", &["use a::b @1", "use c @1"]),
            ("extern crate serde;", &["use serde @1"]),
            ("extern crate alloc as al;", &["use alloc @1"]),
            ("mod a;", &["mod a @1"]),
            ("pub mod b;", &["mod b @1"]),
            // 20-29: path, inline modules, cfg
            (
                "#[path = \"other.rs\"]\nmod c;",
                &["mod c @2 path other.rs"],
            ),
            ("mod outer {\n    mod inner;\n}", &["mod inner @2 in outer"]),
            (
                "mod a {\n    mod b {\n        mod c;\n    }\n}",
                &["mod c @3 in a::b"],
            ),
            ("mod t {\n    use super::x;\n}", &["use super::x @2 in t"]),
            ("#[cfg(test)]\nmod tests;", &["mod tests @2 cfg"]),
            (
                "#[cfg(test)]\nmod tests {\n    use super::*;\n}",
                &["use super::* @3 cfg in tests"],
            ),
            ("#[cfg(feature = \"x\")]\nuse a::b;", &["use a::b @2 cfg"]),
            (
                "#[cfg(unix)]\n#[path = \"unix.rs\"]\nmod sys;",
                &["mod sys @3 cfg path unix.rs"],
            ),
            ("#![cfg(test)]\nuse a::b;", &["use a::b @2 cfg"]),
            ("#[allow(dead_code)]\nmod quiet;", &["mod quiet @2"]),
            // 30-39: strings and comments
            ("let s = \"use no::thing;\"; use yes;", &["use yes @1"]),
            ("let s = r\"mod no;\"; mod yes;", &["mod yes @1"]),
            (
                "let s = r#\"use \"no\"; mod no;\"#; use yes;",
                &["use yes @1"],
            ),
            ("let s = r##\"a \"# mod no; \"##; mod yes;", &["mod yes @1"]),
            ("// use no;\nuse yes;", &["use yes @2"]),
            (
                "/* use no; /* mod no; */ still comment */ use yes;",
                &["use yes @1"],
            ),
            ("/*\n * mod no;\n */\nmod yes;", &["mod yes @4"]),
            ("let c = '\"'; use yes;", &["use yes @1"]),
            ("fn f<'a>(x: &'a str) {} use yes;", &["use yes @1"]),
            (
                "let b = b\"mod no;\"; let c = b'\\''; mod yes;",
                &["mod yes @1"],
            ),
            // 40-49: positions and items that are not use or mod
            (
                "fn f() {\n    use std::io::Write;\n}",
                &["use std::io::Write @2"],
            ),
            ("fn f() { mod no_items_in_fn_bodies; }", &[]),
            ("let user = 1; let module = 2;", &[]),
            ("struct S { use_count: u32 }", &[]),
            ("impl X {\n    fn m() { use a::b; }\n}", &["use a::b @2"]),
            ("mod a { }\nuse a::x;", &["use a::x @2"]),
            (
                "use a::b::{\n    c,\n    d as e,\n};",
                &["use a::b::c @2", "use a::b::d @3"],
            ),
            ("let r#use = 1; use real;", &["use real @1"]),
            (
                "macro_rules! m { () => { use inside; } }\nuse after;",
                &["use after @2"],
            ),
            (
                "use a::{b::{self as bee}, c};",
                &["use a::b @1", "use a::c @1"],
            ),
        ];
        assert_eq!(rows.len(), 50);
        table(rows, |code| scan(code.as_bytes()));
    }

    /// A `cfg` on a function, an `impl` or a trait covers the `use` items in its body, and the
    /// precise capturing `use<…>` of an `impl Trait` is no `use` item.
    #[test]
    fn cfg_on_an_item_covers_the_uses_in_its_body() {
        let rows: &[(&str, &[&str])] = &[
            (
                "#[cfg(test)]\nfn shelf() {\n    use crate::edit::apply;\n}",
                &["use crate::edit::apply @3 cfg"],
            ),
            (
                "#[cfg(test)]\nimpl A {\n    fn f() {\n        use b::c;\n    }\n}",
                &["use b::c @4 cfg"],
            ),
            (
                "#[cfg(unix)]\ntrait T {\n    fn f() {\n        use b::c;\n    }\n}",
                &["use b::c @4 cfg"],
            ),
            (
                "#[cfg(test)]\nfn a() {}\nfn b() {\n    use c::d;\n}",
                &["use c::d @4"],
            ),
            (
                "fn f() {\n    fn g<'a>(x: &'a u8) -> impl Sized + use<'a> {\n        x\n    }\n    use a::b;\n}",
                &["use a::b @5"],
            ),
        ];
        table(rows, |code| scan(code.as_bytes()));
    }

    #[test]
    fn defs_refs_and_names() {
        let s = scan(
            b"use crate::budget::limits::check_limit;\nuse crate::store;\n\npub fn add(e: u32) -> bool {\n    store::save(e);\n    check_limit(e)\n}\n\npub struct Store;\nconst MAX: u32 = 3;\nimpl Store {\n    pub fn open() -> Self { add(1); Store }\n}\nmacro_rules! m { () => {} }\n",
        );
        assert_eq!(
            s.specs[0].names,
            vec![Name::new("check_limit", "check_limit")]
        );
        assert_eq!(s.specs[1].names, vec![Name::new("store", "store")]);
        let defs: Vec<(String, String, u32, u32)> = s
            .defs
            .iter()
            .map(|d| (d.name.clone(), d.kind.clone(), d.line, d.end))
            .collect();
        assert_eq!(
            defs,
            vec![
                ("add".into(), "fn".into(), 4, 7),
                ("Store".into(), "struct".into(), 9, 9),
                ("MAX".into(), "const".into(), 10, 10),
                ("open".into(), "fn".into(), 12, 12),
                ("m".into(), "macro".into(), 14, 14),
            ]
        );
        let refs: Vec<(String, u32)> = s.refs.iter().map(|r| (r.name.clone(), r.line)).collect();
        assert!(refs.contains(&("store.save".into(), 5)), "{refs:?}");
        assert!(refs.contains(&("check_limit".into(), 6)), "{refs:?}");
        assert!(refs.contains(&("add".into(), 12)), "{refs:?}");
    }

    #[test]
    fn clap_subcommands_and_arms() {
        let s = scan(
            b"#[derive(Subcommand)]\nenum Commands {\n    Add { amount: u32 },\n    #[command(name = \"imp\")]\n    Import(Args),\n    ListAll,\n}\nfn main() {\n    match cli.command {\n        Commands::Add { amount } => add::run(amount),\n        Commands::Import(a) => {\n            import(a);\n        }\n        Commands::ListAll => list(),\n    }\n}\n",
        );
        let cmds: Vec<ClapRow> = s
            .commands
            .iter()
            .map(|c| {
                (
                    c.name.clone(),
                    c.framework.clone(),
                    c.handler.clone(),
                    c.ranges.clone(),
                )
            })
            .collect();
        assert_eq!(
            cmds,
            vec![
                (
                    "add".into(),
                    "clap".into(),
                    Some("Commands::Add".into()),
                    vec![(3, 3)]
                ),
                (
                    "imp".into(),
                    "clap".into(),
                    Some("Commands::Import".into()),
                    vec![(5, 5)]
                ),
                (
                    "list-all".into(),
                    "clap".into(),
                    Some("Commands::ListAll".into()),
                    vec![(6, 6)]
                ),
                ("Commands::Add".into(), "arm".into(), None, vec![(10, 10)]),
                (
                    "Commands::Import".into(),
                    "arm".into(),
                    None,
                    vec![(11, 13)]
                ),
                (
                    "Commands::ListAll".into(),
                    "arm".into(),
                    None,
                    vec![(14, 14)]
                ),
            ]
        );
        assert_eq!(kebab("ListAll"), "list-all");
    }

    #[test]
    fn cfg_test_flag() {
        assert!(
            scan(b"fn a() {}\n#[cfg(test)]\nmod tests {}\n")
                .flags
                .cfg_test
        );
        assert!(!scan(b"fn a() {}\n").flags.cfg_test);
    }
}
