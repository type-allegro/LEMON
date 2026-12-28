//! TypeScript and JavaScript scanner (docs/extension.md section 12.3). A lexer that knows
//! comments, strings, template literals with `${}`, regular expression literals and JSX turns the
//! file into tokens; the statements are then read from the tokens.
use super::{Cmd, Def, Kind, Name, Ref, Scan, Spec, first_word, is_ident_char, is_ident_start};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq)]
enum T {
    /// An identifier or keyword; its text is the source between `start` and `end`.
    Id,
    Str(String),
    /// A template literal: `Some(text)` when it has no substitution. `None` opens a template with
    /// substitutions; its inner tokens follow, then `TplEnd`.
    Tpl(Option<String>),
    TplEnd,
    P(u8),
    Num,
    Re,
    Jsx,
}

struct Tok {
    t: T,
    line: u32,
    start: usize,
    end: usize,
    /// Open `{` (and `${`) around the token. A brace itself has the outer depth.
    depth: u32,
    /// Open `(` and `[` around the token. A bracket itself has the outer count.
    paren: u32,
}

const EXPR_KEYWORDS: &[&str] = &[
    "return",
    "typeof",
    "instanceof",
    "in",
    "of",
    "new",
    "delete",
    "void",
    "throw",
    "case",
    "do",
    "else",
    "yield",
    "await",
];

const MAX_NEST: u32 = 64;

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
    line: u32,
    toks: Vec<Tok>,
    jsx: bool,
    depth: u32,
    paren: u32,
    nest: u32,
}

impl<'a> Lexer<'a> {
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

    fn text(&self, tok: &Tok) -> &'a str {
        std::str::from_utf8(&self.s[tok.start..tok.end]).unwrap_or("")
    }

    fn peek(&self, at: usize) -> u8 {
        self.s.get(at).copied().unwrap_or(0)
    }

    /// Whether a `/` here starts a regular expression (and a `<` may start JSX).
    fn expression_start(&self) -> bool {
        match self.toks.last() {
            None => true,
            Some(tok) => match &tok.t {
                T::P(c) => !matches!(c, b')' | b']'),
                T::Id => EXPR_KEYWORDS.contains(&self.text(tok)),
                T::Tpl(None) => true,
                _ => false,
            },
        }
    }

    fn code(&mut self, stop: bool) {
        let base = self.depth;
        while self.i < self.s.len() {
            let b = self.s[self.i];
            match b {
                b'\n' => {
                    self.line += 1;
                    self.i += 1;
                }
                b' ' | b'\t' | b'\r' | 0x0b | 0x0c => self.i += 1,
                b'/' => match self.peek(self.i + 1) {
                    b'/' => self.line_comment(),
                    b'*' => self.block_comment(),
                    _ if self.expression_start() => self.regex(),
                    _ => {
                        let (start, line) = (self.i, self.line);
                        self.i += 1;
                        self.push(T::P(b'/'), start, line);
                    }
                },
                b'\'' | b'"' => self.string(b),
                b'`' => self.template(),
                b'{' => {
                    let (start, line) = (self.i, self.line);
                    self.i += 1;
                    self.push(T::P(b'{'), start, line);
                    self.depth += 1;
                }
                b'}' => {
                    if stop && self.depth == base {
                        self.i += 1;
                        return;
                    }
                    self.depth = self.depth.saturating_sub(1);
                    let (start, line) = (self.i, self.line);
                    self.i += 1;
                    self.push(T::P(b'}'), start, line);
                }
                b'(' | b'[' => {
                    let (start, line) = (self.i, self.line);
                    self.i += 1;
                    self.push(T::P(b), start, line);
                    self.paren += 1;
                }
                b')' | b']' => {
                    self.paren = self.paren.saturating_sub(1);
                    let (start, line) = (self.i, self.line);
                    self.i += 1;
                    self.push(T::P(b), start, line);
                }
                b'#' if self.i == 0 && self.peek(1) == b'!' => self.line_comment(),
                b'<' if self.jsx && self.expression_start() && self.jsx_start() => {
                    let (start, line) = (self.i, self.line);
                    self.i += 1;
                    self.jsx_element();
                    self.push(T::Jsx, start, line);
                }
                b'0'..=b'9' => self.number(),
                b'.' if self.peek(self.i + 1).is_ascii_digit() => self.number(),
                _ if is_ident_start(b) => {
                    let (start, line) = (self.i, self.line);
                    while self.i < self.s.len() && is_ident_char(self.s[self.i]) {
                        self.i += 1;
                    }
                    self.push(T::Id, start, line);
                }
                _ => {
                    let (start, line) = (self.i, self.line);
                    self.i += 1;
                    self.push(T::P(b), start, line);
                }
            }
        }
    }

    fn line_comment(&mut self) {
        while self.i < self.s.len() && self.s[self.i] != b'\n' {
            self.i += 1;
        }
    }

    fn block_comment(&mut self) {
        self.i += 2;
        while self.i < self.s.len() {
            if self.s[self.i] == b'*' && self.peek(self.i + 1) == b'/' {
                self.i += 2;
                return;
            }
            if self.s[self.i] == b'\n' {
                self.line += 1;
            }
            self.i += 1;
        }
    }

    fn number(&mut self) {
        let (start, line) = (self.i, self.line);
        while self.i < self.s.len() && (is_ident_char(self.s[self.i]) || self.s[self.i] == b'.') {
            self.i += 1;
        }
        self.push(T::Num, start, line);
    }

    fn string(&mut self, quote: u8) {
        let (start, line) = (self.i, self.line);
        self.i += 1;
        let mut value = Vec::new();
        while self.i < self.s.len() {
            let c = self.s[self.i];
            if c == quote {
                self.i += 1;
                break;
            }
            if c == b'\\' && self.i + 1 < self.s.len() {
                let next = self.s[self.i + 1];
                match next {
                    b'\n' => self.line += 1,
                    b'\r' => {}
                    b'n' => value.push(b'\n'),
                    b't' => value.push(b'\t'),
                    other => value.push(other),
                }
                self.i += 2;
                continue;
            }
            if c == b'\n' {
                break;
            }
            value.push(c);
            self.i += 1;
        }
        self.push(
            T::Str(String::from_utf8_lossy(&value).into_owned()),
            start,
            line,
        );
    }

    fn regex(&mut self) {
        let (start, line) = (self.i, self.line);
        self.i += 1;
        let mut class = false;
        loop {
            if self.i >= self.s.len() || self.s[self.i] == b'\n' {
                // Not a regular expression after all: a division.
                self.i = start + 1;
                self.push(T::P(b'/'), start, line);
                return;
            }
            let c = self.s[self.i];
            if c == b'\\' {
                self.i += 2;
                continue;
            }
            if class {
                if c == b']' {
                    class = false;
                }
            } else if c == b'[' {
                class = true;
            } else if c == b'/' {
                self.i += 1;
                break;
            }
            self.i += 1;
        }
        while self.i < self.s.len() && is_ident_char(self.s[self.i]) {
            self.i += 1;
        }
        self.push(T::Re, start, line);
    }

    /// Code inside `${…}` or a JSX `{…}`: up to the brace that closes it.
    fn inner(&mut self) {
        let (depth, paren) = (self.depth, self.paren);
        self.nest += 1;
        self.depth += 1;
        if self.nest <= MAX_NEST {
            self.code(true);
        }
        self.nest -= 1;
        self.depth = depth;
        self.paren = paren;
    }

    fn template(&mut self) {
        let (start, line) = (self.i, self.line);
        self.i += 1;
        let head = self.toks.len();
        self.push(T::Tpl(None), start, line);
        let mut text = Vec::new();
        let mut substituted = false;
        while self.i < self.s.len() {
            match self.s[self.i] {
                b'`' => {
                    self.i += 1;
                    break;
                }
                b'\\' => {
                    if self.peek(self.i + 1) == b'\n' {
                        self.line += 1;
                    }
                    text.push(self.peek(self.i + 1));
                    self.i += 2;
                }
                b'$' if self.peek(self.i + 1) == b'{' => {
                    substituted = true;
                    self.i += 2;
                    self.inner();
                }
                c => {
                    if c == b'\n' {
                        self.line += 1;
                    }
                    text.push(c);
                    self.i += 1;
                }
            }
        }
        if substituted {
            let line = self.line;
            self.push(T::TplEnd, self.i, line);
        } else {
            self.toks[head].t = T::Tpl(Some(String::from_utf8_lossy(&text).into_owned()));
            self.toks[head].end = self.i;
        }
    }

    /// A `<` in expression position starts JSX when a tag name or `>` follows; `<T,>` and
    /// `<T extends …>` are type parameters.
    fn jsx_start(&self) -> bool {
        let next = self.peek(self.i + 1);
        if next == b'>' {
            return true;
        }
        if !is_ident_start(next) {
            return false;
        }
        let mut j = self.i + 1;
        while j < self.s.len() && (is_ident_char(self.s[j]) || matches!(self.s[j], b'.' | b'-')) {
            j += 1;
        }
        while j < self.s.len() && matches!(self.s[j], b' ' | b'\t') {
            j += 1;
        }
        !(self.peek(j) == b',' || self.s[j..].starts_with(b"extends "))
    }

    fn jsx_element(&mut self) {
        self.nest += 1;
        if self.nest > MAX_NEST {
            self.nest -= 1;
            return;
        }
        if self.peek(self.i) == b'>' {
            self.i += 1;
            self.jsx_children();
            self.nest -= 1;
            return;
        }
        while self.i < self.s.len()
            && (is_ident_char(self.s[self.i]) || matches!(self.s[self.i], b'.' | b':' | b'-'))
        {
            self.i += 1;
        }
        while self.i < self.s.len() {
            match self.s[self.i] {
                b'\n' => {
                    self.line += 1;
                    self.i += 1;
                }
                b'/' if self.peek(self.i + 1) == b'>' => {
                    self.i += 2;
                    break;
                }
                b'>' => {
                    self.i += 1;
                    self.jsx_children();
                    break;
                }
                b'{' => {
                    self.i += 1;
                    self.inner();
                }
                q @ (b'"' | b'\'') => {
                    self.i += 1;
                    while self.i < self.s.len() && self.s[self.i] != q {
                        if self.s[self.i] == b'\n' {
                            self.line += 1;
                        }
                        self.i += 1;
                    }
                    self.i += 1;
                }
                _ => self.i += 1,
            }
        }
        self.nest -= 1;
    }

    fn jsx_children(&mut self) {
        while self.i < self.s.len() {
            match self.s[self.i] {
                b'\n' => {
                    self.line += 1;
                    self.i += 1;
                }
                b'{' => {
                    self.i += 1;
                    self.inner();
                }
                b'<' => {
                    if self.peek(self.i + 1) == b'/' {
                        while self.i < self.s.len() && self.s[self.i] != b'>' {
                            if self.s[self.i] == b'\n' {
                                self.line += 1;
                            }
                            self.i += 1;
                        }
                        self.i += 1;
                        return;
                    }
                    self.i += 1;
                    self.jsx_element();
                }
                _ => self.i += 1,
            }
        }
    }
}

struct Reader<'a> {
    toks: &'a [Tok],
    src: &'a [u8],
    out: Scan,
    /// Tokens that belong to import and export statements or declare a binding.
    skip: Vec<bool>,
}

impl<'a> Reader<'a> {
    fn text(&self, i: usize) -> &'a str {
        let tok = &self.toks[i];
        std::str::from_utf8(&self.src[tok.start..tok.end]).unwrap_or("")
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

    /// A string literal (or a template without substitution) at `i`.
    fn lit(&self, i: usize) -> Option<String> {
        match &self.toks.get(i)?.t {
            T::Str(s) => Some(s.clone()),
            T::Tpl(Some(s)) => Some(s.clone()),
            _ => None,
        }
    }

    fn plain_str(&self, i: usize) -> Option<String> {
        match &self.toks.get(i)?.t {
            T::Str(s) => Some(s.clone()),
            _ => None,
        }
    }

    fn line(&self, i: usize) -> u32 {
        self.toks.get(i).map_or(0, |t| t.line)
    }

    /// `x.import`, `a.require`: a member, not a statement. A spread `...` is not a member access.
    fn after_dot(&self, i: usize) -> bool {
        i > 0
            && self.is_p(i - 1, b'.')
            && !(i >= 3 && self.is_p(i - 2, b'.') && self.is_p(i - 3, b'.'))
    }

    fn mark(&mut self, from: usize, to: usize) {
        for k in from..=to.min(self.toks.len().saturating_sub(1)) {
            self.skip[k] = true;
        }
    }

    /// The `)` that closes the `(` at `open`.
    fn close_of(&self, open: usize) -> Option<usize> {
        let level = self.toks.get(open)?.paren;
        (open + 1..self.toks.len()).find(|&k| {
            self.toks[k].paren == level && matches!(self.toks[k].t, T::P(b')') | T::P(b']'))
        })
    }

    /// The `{` that opens the `}` at `close`.
    fn open_of(&self, close: usize) -> Option<usize> {
        let depth = self.toks.get(close)?.depth;
        (0..close)
            .rev()
            .find(|&k| self.toks[k].depth == depth && self.is_p(k, b'{'))
    }

    fn arg_text(&self, open: usize) -> String {
        let Some(close) = self.close_of(open) else {
            return String::new();
        };
        let raw = String::from_utf8_lossy(&self.src[self.toks[open].end..self.toks[close].start]);
        let mut text: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.chars().count() > 80 {
            text = text.chars().take(79).collect::<String>() + "…";
        }
        text
    }

    fn push(&mut self, spec: Spec) {
        self.out.specs.push(spec);
    }

    fn run(&mut self) {
        let n = self.toks.len();
        let mut i = 0;
        while i < n {
            let next = match self.id(i) {
                Some("import") if !self.after_dot(i) => self.import(i),
                Some("export") if !self.after_dot(i) => self.export(i),
                Some("require")
                    if !self.after_dot(i) && self.id(i.wrapping_sub(1)) != Some("function") =>
                {
                    self.require(i);
                    i + 1
                }
                _ => i + 1,
            };
            i = next.max(i + 1);
        }
        self.defs();
        self.refs();
        self.commands();
    }

    /// `{ a, b as c, type d, "e" as f }` from the `{` at `k`. Returns the index after `}`.
    fn braces(&self, k: usize, names: &mut Vec<Name>) -> Option<usize> {
        let mut k = k + 1;
        loop {
            if self.is_p(k, b'}') {
                return Some(k + 1);
            }
            if k >= self.toks.len() {
                return None;
            }
            let mut name = self.id(k).map(str::to_owned).or_else(|| self.lit(k))?;
            k += 1;
            if name == "type"
                && (self.id(k).is_some_and(|x| x != "as")
                    || self.lit(k).is_some()
                    || (self.id(k) == Some("as") && self.id(k + 1) == Some("as")))
            {
                name = self.id(k).map(str::to_owned).or_else(|| self.lit(k))?;
                k += 1;
            }
            let mut local = name.clone();
            if self.id(k) == Some("as") {
                local = self
                    .id(k + 1)
                    .map(str::to_owned)
                    .or_else(|| self.lit(k + 1))?;
                k += 2;
            }
            names.push(Name::new(name, local));
            if self.is_p(k, b',') {
                k += 1;
            } else if !self.is_p(k, b'}') {
                return None;
            }
        }
    }

    fn import(&mut self, i: usize) -> usize {
        let line = self.line(i);
        let j = i + 1;
        if self.is_p(j, b'(') {
            self.dynamic(i);
            return i + 1;
        }
        if self.is_p(j, b'.') {
            return i + 1;
        }
        if let Some(s) = self.plain_str(j) {
            self.push(Spec::new(s, Kind::Import, line));
            self.mark(i, j);
            return j + 1;
        }
        let mut k = j;
        let mut type_only = false;
        if self.id(k) == Some("type")
            && (self.id(k + 1).is_some_and(|x| x != "from")
                || self.is_p(k + 1, b'{')
                || self.is_p(k + 1, b'*'))
        {
            type_only = true;
            k += 1;
        }
        let mut names = Vec::new();
        if let Some(x) = self.id(k) {
            if self.is_p(k + 1, b'=') {
                // `import x = require("s")`; `import x = A.B` is a namespace alias.
                if self.id(k + 2) == Some("require")
                    && self.is_p(k + 3, b'(')
                    && self.is_p(k + 5, b')')
                    && let Some(s) = self.lit(k + 4)
                {
                    let mut spec = Spec::new(s, Kind::Require, line);
                    spec.type_only = type_only;
                    spec.names = vec![Name::whole(x)];
                    self.push(spec);
                    self.mark(i, k + 5);
                    return k + 6;
                }
                return k + 1;
            }
            if x == "from" && self.plain_str(k + 1).is_some() {
                // `import from "x"` is not valid; nothing is imported.
                return k + 1;
            }
            names.push(Name::new("default", x));
            k += 1;
            if self.is_p(k, b',') {
                k += 1;
            }
        }
        if self.is_p(k, b'*') {
            if self.id(k + 1) == Some("as")
                && let Some(ns) = self.id(k + 2)
            {
                names.push(Name::whole(ns));
                k += 3;
            } else {
                return k;
            }
        } else if self.is_p(k, b'{') {
            match self.braces(k, &mut names) {
                Some(after) => k = after,
                None => return k + 1,
            }
        }
        if self.id(k) == Some("from")
            && let Some(s) = self.plain_str(k + 1)
        {
            let mut spec = Spec::new(s, Kind::Import, line);
            spec.type_only = type_only;
            spec.names = names;
            self.push(spec);
            self.mark(i, k + 1);
            return k + 2;
        }
        i + 1
    }

    fn export(&mut self, i: usize) -> usize {
        let line = self.line(i);
        let mut k = i + 1;
        let mut type_only = false;
        if self.id(k) == Some("type") && (self.is_p(k + 1, b'{') || self.is_p(k + 1, b'*')) {
            type_only = true;
            k += 1;
        }
        if self.is_p(k, b'*') {
            let mut names = vec![Name::whole("*")];
            k += 1;
            if self.id(k) == Some("as") {
                if let Some(ns) = self
                    .id(k + 1)
                    .map(str::to_owned)
                    .or_else(|| self.lit(k + 1))
                {
                    names = vec![Name::new("*", ns)];
                }
                k += 2;
            }
            if self.id(k) == Some("from")
                && let Some(s) = self.plain_str(k + 1)
            {
                let mut spec = Spec::new(s, Kind::Export, line);
                spec.type_only = type_only;
                spec.names = names;
                self.push(spec);
                self.mark(i, k + 1);
                return k + 2;
            }
            return k;
        }
        if self.is_p(k, b'{') {
            let mut names = Vec::new();
            let Some(after) = self.braces(k, &mut names) else {
                return k + 1;
            };
            if self.id(after) == Some("from")
                && let Some(s) = self.plain_str(after + 1)
            {
                let mut spec = Spec::new(s, Kind::Export, line);
                spec.type_only = type_only;
                spec.names = names;
                self.push(spec);
                self.mark(i, after + 1);
                return after + 2;
            }
            let end = self.line(after - 1);
            for name in names {
                self.out.defs.push(Def {
                    name: name.local,
                    kind: "export".to_owned(),
                    line,
                    end,
                    local: Some(name.name),
                });
            }
            self.mark(i, after - 1);
            return after;
        }
        if self.id(k) == Some("import") {
            return self.import(k);
        }
        k
    }

    fn dynamic(&mut self, i: usize) {
        let line = self.line(i);
        if let Some(s) = self.lit(i + 2)
            && (self.is_p(i + 3, b')') || self.is_p(i + 3, b','))
        {
            let names = self.binding(i, i + 1);
            let mut spec = Spec::new(s, Kind::Dynamic, line);
            spec.names = names;
            self.push(spec);
        } else if !self.is_p(i + 2, b')') {
            let text = self.arg_text(i + 1);
            self.push(Spec::computed(text, Kind::Dynamic, line));
        }
    }

    fn require(&mut self, i: usize) {
        if !self.is_p(i + 1, b'(') {
            return;
        }
        let line = self.line(i);
        if let Some(s) = self.lit(i + 2)
            && self.is_p(i + 3, b')')
        {
            let names = self.binding(i, i + 1);
            let mut spec = Spec::new(s, Kind::Require, line);
            spec.names = names;
            self.push(spec);
        } else if !self.is_p(i + 2, b')') {
            let text = self.arg_text(i + 1);
            self.push(Spec::computed(text, Kind::Require, line));
        }
    }

    /// The names a `require(…)` or `import(…)` call binds: `const x = …` (the whole module),
    /// `const { a, b: c } = …`, `… .member`, else the whole module without a name.
    fn binding(&mut self, i: usize, open: usize) -> Vec<Name> {
        let mut b = i;
        if b > 0 && self.id(b - 1) == Some("await") {
            b -= 1;
        }
        let close = self.close_of(open);
        let member = close
            .filter(|c| self.is_p(c + 1, b'.'))
            .and_then(|c| self.id(c + 2));
        if b >= 2 && self.is_p(b - 1, b'=') && !self.is_p(b - 2, b'=') {
            if let Some(x) = self.id(b - 2) {
                self.skip[b - 2] = true;
                return vec![match member {
                    Some(m) => Name::new(m, x),
                    None => Name::whole(x),
                }];
            }
            if self.is_p(b - 2, b'}')
                && let Some(open_brace) = self.open_of(b - 2)
            {
                let names = self.pattern(open_brace, b - 2);
                self.mark(open_brace, b - 2);
                return names;
            }
        }
        match member {
            Some(m) => vec![Name::new(m, m)],
            None => vec![Name::whole("")],
        }
    }

    /// The names of an object pattern `{ a, b: c, d = 1, ...rest }` between two braces.
    fn pattern(&self, open: usize, close: usize) -> Vec<Name> {
        let depth = self.toks[open].depth + 1;
        let paren = self.toks[open].paren;
        let mut names = Vec::new();
        let mut k = open + 1;
        while k < close {
            if self.toks[k].depth != depth || self.toks[k].paren != paren {
                k += 1;
                continue;
            }
            if let Some(a) = self.id(k) {
                if k >= 1 && self.is_p(k - 1, b'.') {
                    names.push(Name::whole(a));
                } else {
                    let local = if self.is_p(k + 1, b':') {
                        self.id(k + 2).unwrap_or(a)
                    } else {
                        a
                    };
                    names.push(Name::new(a, local));
                }
                while k < close
                    && !(self.is_p(k, b',')
                        && self.toks[k].depth == depth
                        && self.toks[k].paren == paren)
                {
                    k += 1;
                }
            }
            k += 1;
        }
        names
    }

    /// Whether the token at `p` (the one before a declaration) lets a statement begin.
    fn statement_boundary(&self, p: Option<usize>, at: usize) -> bool {
        let Some(p) = p else { return true };
        match &self.toks[p].t {
            T::P(b';') | T::P(b'}') => true,
            T::P(c) if b"=([,:?!&|+-*/%<>.~^".contains(c) => false,
            T::Id if EXPR_KEYWORDS.contains(&self.text(p)) => false,
            _ => self.toks[p].line < self.toks[at].line,
        }
    }

    /// The index of the last token of the statement that starts at `start`.
    fn statement_end(&self, start: usize) -> usize {
        let depth = self.toks[start].depth;
        let paren = self.toks[start].paren;
        let n = self.toks.len();
        let mut k = start + 1;
        while k < n {
            let tok = &self.toks[k];
            if tok.depth < depth || (tok.depth == depth && tok.paren < paren) {
                return k - 1;
            }
            if tok.depth == depth && tok.paren == paren {
                if self.is_p(k, b';') {
                    return k;
                }
                let prev = &self.toks[k - 1];
                if tok.line > prev.line && self.continues(k - 1, k) {
                    return k - 1;
                }
            }
            k += 1;
        }
        n - 1
    }

    /// Whether automatic semicolon insertion ends a statement between `prev` and `next`.
    fn continues(&self, prev: usize, next: usize) -> bool {
        let ends = match &self.toks[prev].t {
            T::Id => !EXPR_KEYWORDS.contains(&self.text(prev)),
            T::Num | T::Str(_) | T::Tpl(Some(_)) | T::TplEnd | T::Re | T::Jsx => true,
            T::P(c) => matches!(c, b')' | b']' | b'}'),
            T::Tpl(None) => false,
        };
        if !ends {
            return false;
        }
        match &self.toks[next].t {
            T::Id => !matches!(
                self.text(next),
                "as" | "satisfies" | "instanceof" | "in" | "of" | "extends" | "implements"
            ),
            T::P(b'@') => true,
            T::Str(_) | T::Num => true,
            _ => false,
        }
    }

    /// The last token of a declaration with a `{}` body.
    fn block_end(&self, start: usize) -> usize {
        let depth = self.toks[start].depth;
        let n = self.toks.len();
        let mut k = start + 1;
        while k < n {
            let tok = &self.toks[k];
            if tok.depth == depth && tok.paren == self.toks[start].paren {
                if self.is_p(k, b';') {
                    return k;
                }
                if self.is_p(k, b'{') {
                    return (k + 1..n)
                        .find(|&e| self.toks[e].depth == depth && self.is_p(e, b'}'))
                        .unwrap_or(n - 1);
                }
            }
            k += 1;
        }
        n - 1
    }

    /// The first token of the statement a declaration keyword at `i` belongs to, skipping the
    /// modifiers before it.
    fn modifiers(&self, i: usize) -> usize {
        let mut s = i;
        while s > 0
            && matches!(
                self.id(s - 1),
                Some("export" | "default" | "async" | "declare" | "abstract")
            )
        {
            s -= 1;
        }
        s
    }

    fn def(&mut self, name: &str, kind: &str, start: usize, end: usize, name_at: Option<usize>) {
        let (line, end) = (self.line(start), self.line(end));
        self.out.defs.push(Def::new(name, kind, line, end));
        if let Some(at) = name_at {
            self.skip[at] = true;
        }
    }

    fn defs(&mut self) {
        let n = self.toks.len();
        for i in 0..n {
            if self.toks[i].depth != 0 || self.toks[i].paren != 0 || self.after_dot(i) {
                continue;
            }
            let Some(word) = self.id(i) else { continue };
            let start = self.modifiers(i);
            let boundary = self.statement_boundary(start.checked_sub(1), start);
            match word {
                "function" if boundary => {
                    let at = if self.is_p(i + 1, b'*') { i + 2 } else { i + 1 };
                    if let Some(name) = self.id(at) {
                        let end = self.block_end(i);
                        self.def(name, "function", start, end, Some(at));
                    }
                }
                "class" if boundary => {
                    if let Some(name) = self.id(i + 1).filter(|n| *n != "extends") {
                        let end = self.block_end(i);
                        self.def(name, "class", start, end, Some(i + 1));
                    }
                }
                "interface" if boundary => {
                    if let Some(name) = self.id(i + 1)
                        && (self.is_p(i + 2, b'{')
                            || self.is_p(i + 2, b'<')
                            || self.id(i + 2) == Some("extends"))
                    {
                        let end = self.block_end(i);
                        self.def(name, "interface", start, end, Some(i + 1));
                    }
                }
                "type" if boundary => {
                    if let Some(name) = self.id(i + 1)
                        && (self.is_p(i + 2, b'=') || self.is_p(i + 2, b'<'))
                    {
                        let end = self.statement_end(i);
                        self.def(name, "type", start, end, Some(i + 1));
                    }
                }
                "enum" if boundary || self.id(i.wrapping_sub(1)) == Some("const") => {
                    if let Some(name) = self.id(i + 1)
                        && self.is_p(i + 2, b'{')
                    {
                        let start =
                            self.modifiers(if self.id(i.wrapping_sub(1)) == Some("const") {
                                i - 1
                            } else {
                                i
                            });
                        let end = self.block_end(i);
                        self.def(name, "enum", start, end, Some(i + 1));
                    }
                }
                "const" | "let" | "var" if boundary && self.id(i + 1) != Some("enum") => {
                    let end = self.statement_end(i);
                    for (name, at) in self.declarators(i, end) {
                        // A name of a destructuring pattern stands inside its brackets.
                        let own = self.toks[at].depth == self.toks[i].depth
                            && self.toks[at].paren == self.toks[i].paren;
                        let given = own.then(|| self.initializer(at, end)).flatten();
                        let kind = given.and_then(|p| self.written(p)).unwrap_or(word);
                        self.def(&name, kind, start, end, Some(at));
                    }
                }
                "default" if self.id(i.wrapping_sub(1)) == Some("export") => {
                    let end = match self.id(i + 1) {
                        Some("function" | "class" | "async") => self.block_end(i),
                        _ => self.statement_end(i),
                    };
                    // A named one has a definition of its own on the same line.
                    let at = i + 1 + usize::from(self.id(i + 1) == Some("async"));
                    let name = if self.is_p(at + 1, b'*') {
                        at + 2
                    } else {
                        at + 1
                    };
                    let named = matches!(self.id(at), Some("function" | "class"))
                        && self.id(name).is_some_and(|n| n != "extends");
                    let kind = if named { None } else { self.written(i + 1) };
                    self.def("default", kind.unwrap_or("default"), i - 1, end, None);
                }
                "module"
                    if boundary && self.is_p(i + 1, b'.') && self.id(i + 2) == Some("exports") =>
                {
                    if self.is_p(i + 3, b'=') && self.is_p(i + 4, b'{') {
                        self.export_object(i, i + 4);
                    } else if self.is_p(i + 3, b'.')
                        && let Some(name) = self.id(i + 4)
                        && self.is_p(i + 5, b'=')
                    {
                        let end = self.statement_end(i);
                        let kind = self.written(i + 6).unwrap_or("const");
                        self.def(name, kind, i, end, Some(i + 4));
                    }
                }
                "exports" if boundary && self.is_p(i + 1, b'.') => {
                    if let Some(name) = self.id(i + 2)
                        && self.is_p(i + 3, b'=')
                    {
                        let end = self.statement_end(i);
                        let kind = self.written(i + 4).unwrap_or("const");
                        self.def(name, kind, i, end, Some(i + 2));
                    }
                }
                _ => {}
            }
        }
    }

    /// The first token of what the name declared at `at` is given, past its type:
    /// `add: (a: number) => void = …`.
    fn initializer(&self, at: usize, end: usize) -> Option<usize> {
        let (depth, paren) = (self.toks[at].depth, self.toks[at].paren);
        let mut angles = 0i32;
        for k in at + 1..=end.min(self.toks.len() - 1) {
            let tok = &self.toks[k];
            if tok.depth != depth || tok.paren != paren {
                continue;
            }
            match tok.t {
                T::P(b'=') if !self.is_p(k + 1, b'>') => return Some(k + 1),
                T::P(b'<') => angles += 1,
                T::P(b'>') if !self.is_p(k - 1, b'=') => angles -= 1,
                T::P(b',') if angles == 0 => return None,
                _ => {}
            }
        }
        None
    }

    /// What the expression at `p` writes out: a function (`function () {}`, `async a => a`,
    /// `<T>(a: T): T => a`) or a class. `None` for every other value.
    fn written(&self, mut p: usize) -> Option<&'static str> {
        let arrow = |k: usize| self.is_p(k, b'=') && self.is_p(k + 1, b'>');
        if self.id(p) == Some("async") && !arrow(p + 1) {
            p += 1;
        }
        match self.id(p) {
            Some("class") => return Some("class"),
            // `function () { … }()` is what the call returns.
            Some("function") => {
                let called = self.is_p(self.block_end(p) + 1, b'(');
                return (!called).then_some("function");
            }
            Some(_) => return arrow(p + 1).then_some("function"),
            None => {}
        }
        if self.is_p(p, b'<') {
            let mut angles = 0i32;
            while p < self.toks.len() {
                if self.is_p(p, b'<') {
                    angles += 1;
                } else if self.is_p(p, b'>') && !self.is_p(p - 1, b'=') {
                    angles -= 1;
                }
                p += 1;
                if angles == 0 {
                    break;
                }
            }
        }
        if !self.is_p(p, b'(') {
            return None;
        }
        // After its parameters only an arrow or the type it returns can follow.
        let close = self.close_of(p)?;
        (arrow(close + 1) || self.is_p(close + 1, b':')).then_some("function")
    }

    /// `module.exports = { a, b: c, d() {} }`: an export list.
    fn export_object(&mut self, start: usize, open: usize) {
        let n = self.toks.len();
        let close = (open + 1..n)
            .find(|&k| self.toks[k].depth == self.toks[open].depth && self.is_p(k, b'}'))
            .unwrap_or(n - 1);
        let line = self.line(start);
        let end = self.line(close);
        let depth = self.toks[open].depth + 1;
        let mut k = open + 1;
        let mut expect_key = true;
        while k < close {
            if self.toks[k].depth == depth && self.toks[k].paren == self.toks[open].paren {
                if self.is_p(k, b',') {
                    expect_key = true;
                } else if expect_key && let Some(key) = self.id(k) {
                    expect_key = false;
                    let local = if self.is_p(k + 1, b':') {
                        self.id(k + 2).unwrap_or(key)
                    } else {
                        key
                    };
                    self.out.defs.push(Def {
                        name: key.to_owned(),
                        kind: "export".to_owned(),
                        line,
                        end,
                        local: Some(local.to_owned()),
                    });
                }
            }
            k += 1;
        }
        self.mark(start, close);
    }

    /// The names a `const`/`let`/`var` statement declares at its top level.
    fn declarators(&self, i: usize, end: usize) -> Vec<(String, usize)> {
        let depth = self.toks[i].depth;
        let paren = self.toks[i].paren;
        let mut out = Vec::new();
        let mut k = i + 1;
        let mut expect = true;
        while k <= end && k < self.toks.len() {
            let tok = &self.toks[k];
            if tok.depth == depth && tok.paren == paren {
                if self.is_p(k, b',') {
                    expect = true;
                } else if expect {
                    expect = false;
                    if let Some(name) = self.id(k) {
                        out.push((name.to_owned(), k));
                    } else if self.is_p(k, b'{') || self.is_p(k, b'[') {
                        // A destructuring pattern: its plain names.
                        let close = if self.is_p(k, b'{') {
                            (k + 1..self.toks.len())
                                .find(|&e| self.toks[e].depth == depth && self.is_p(e, b'}'))
                        } else {
                            self.close_of(k)
                        };
                        if let Some(close) = close {
                            for e in k + 1..close {
                                if let Some(name) = self.id(e)
                                    && !self.is_p(e + 1, b':')
                                    && !self.is_p(e.wrapping_sub(1), b'=')
                                {
                                    out.push((name.to_owned(), e));
                                }
                            }
                            k = close;
                        }
                    }
                }
            }
            k += 1;
        }
        out
    }

    fn refs(&mut self) {
        let mut named: HashMap<&str, ()> = HashMap::new();
        let mut whole: HashSet<String> = HashSet::new();
        let specs = std::mem::take(&mut self.out.specs);
        for spec in &specs {
            for name in &spec.names {
                if name.local.is_empty() || spec.kind == Kind::Export {
                    continue;
                }
                if name.is_whole() {
                    whole.insert(name.local.clone());
                }
            }
        }
        let mut locals: HashSet<String> = specs
            .iter()
            .filter(|s| s.kind != Kind::Export)
            .flat_map(|s| s.names.iter())
            .filter(|n| !n.local.is_empty() && !n.is_whole())
            .map(|n| n.local.clone())
            .collect();
        for def in &self.out.defs {
            if def.kind != "export" && def.name != "default" {
                locals.insert(def.name.clone());
            }
        }
        for local in &locals {
            named.insert(local.as_str(), ());
        }
        let mut refs = Vec::new();
        for i in 0..self.toks.len() {
            if self.skip[i] || self.after_dot(i) {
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
                } else {
                    refs.push(Ref {
                        name: word.to_owned(),
                        line: self.line(i),
                    });
                }
            } else if named.contains_key(word) {
                refs.push(Ref {
                    name: word.to_owned(),
                    line: self.line(i),
                });
            }
        }
        self.out.specs = specs;
        self.out.refs = refs;
    }

    fn commands(&mut self) {
        let framework = self.out.specs.iter().find_map(|s| {
            let root = s.spec.split('/').next().unwrap_or("");
            match root {
                "commander" => Some("commander"),
                "yargs" => Some("yargs"),
                _ => None,
            }
        });
        let Some(framework) = framework else { return };
        let n = self.toks.len();
        let mut found: Vec<(usize, String)> = Vec::new();
        for i in 0..n {
            match self.id(i) {
                Some("command") if i > 0 && self.is_p(i - 1, b'.') && self.is_p(i + 1, b'(') => {
                    if let Some(text) = self.lit(i + 2) {
                        if let Some(name) = first_word(&text) {
                            found.push((i, name));
                        }
                    } else if self.is_p(i + 2, b'{') {
                        let depth = self.toks[i + 2].depth + 1;
                        let close = self.close_of(i + 1).unwrap_or(n - 1);
                        let name = (i + 3..close).find_map(|k| {
                            (self.toks[k].depth == depth
                                && self.id(k) == Some("command")
                                && self.is_p(k + 1, b':'))
                            .then(|| self.lit(k + 2))
                            .flatten()
                            .and_then(|t| first_word(&t))
                        });
                        if let Some(name) = name {
                            found.push((i, name));
                        }
                    }
                }
                Some("Command")
                    if i > 0
                        && self.id(i - 1) == Some("new")
                        && self.is_p(i + 1, b'(')
                        && self.lit(i + 2).is_some() =>
                {
                    if let Some(name) = self.lit(i + 2).and_then(|t| first_word(&t)) {
                        found.push((i, name));
                    }
                }
                Some("name" | "scriptName")
                    if i > 0
                        && self.is_p(i - 1, b'.')
                        && self.is_p(i + 1, b'(')
                        && self.is_p(i + 3, b')')
                        && self.out.flags.program.is_none() =>
                {
                    if let Some(text) = self.plain_str(i + 2) {
                        self.out.flags.program = Some(text);
                    }
                }
                _ => {}
            }
        }
        for (idx, (i, name)) in found.iter().enumerate() {
            let start = *i;
            let stmt = self.statement_end(start.saturating_sub(1));
            // The registration ends where the next one in the same chain begins.
            let limit = found
                .get(idx + 1)
                .map(|(next, _)| next.saturating_sub(2))
                .filter(|next| *next < stmt)
                .unwrap_or(stmt);
            let mut handler = None;
            if framework == "commander" {
                for k in start..=limit.min(n - 1) {
                    if self.id(k) == Some("action")
                        && k > 0
                        && self.is_p(k - 1, b'.')
                        && self.is_p(k + 1, b'(')
                        && self.is_p(k + 3, b')')
                        && let Some(h) = self.id(k + 2)
                    {
                        handler = Some(h.to_owned());
                        break;
                    }
                }
            } else if let Some(close) = self.close_of(start + 1) {
                if self.id(close - 1).is_some() && self.is_p(close - 2, b',') {
                    handler = self.id(close - 1).map(str::to_owned);
                } else {
                    let depth = self.toks[start + 1].depth + 1;
                    for k in start + 2..close {
                        if self.toks[k].depth == depth
                            && self.id(k) == Some("handler")
                            && self.is_p(k + 1, b':')
                            && let Some(h) = self.id(k + 2)
                        {
                            handler = Some(h.to_owned());
                        }
                    }
                }
            }
            let line = self.line(start);
            let end = self.line(limit.min(n - 1)).max(line);
            self.out.commands.push(Cmd {
                name: name.clone(),
                line,
                framework: framework.to_owned(),
                handler,
                ranges: vec![(line, end)],
            });
        }
    }
}

/// A value of an object literal, as far as it stands there as a plain text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Literal {
    Text(String),
    List(Vec<Literal>),
    Object(Vec<(String, Literal)>),
    /// A number, a name, a call: what only running the file could tell, or nobody asks for.
    Other,
}

impl Literal {
    pub fn get(&self, key: &str) -> Option<&Literal> {
        match self {
            Literal::Object(items) => items.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

/// The object literals of a configuration written in JavaScript, TypeScript or JSON, outermost only:
/// `export default { … }`, `defineConfig(() => ({ … }))`, a list of them. Nothing is run, and what is
/// inside a call (`plugins: [dts({ … })]`) is not taken for the configuration's own.
pub fn objects(text: &str) -> Vec<Literal> {
    let toks = tokens(text.as_bytes(), false);
    let mut close = vec![None; toks.len()];
    let mut open = Vec::new();
    for (i, tok) in toks.iter().enumerate() {
        match tok.t {
            T::P(b'{' | b'[' | b'(') => open.push(i),
            T::P(b'}' | b']' | b')') => {
                if let Some(start) = open.pop() {
                    close[start] = Some(i);
                }
            }
            _ => {}
        }
    }
    let values = Values {
        read: Reader {
            skip: Vec::new(),
            toks: &toks,
            src: text.as_bytes(),
            out: Scan::default(),
        },
        close,
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        match values.object(i, 0) {
            Some((object, after)) => {
                out.push(object);
                i = after;
            }
            None => i += 1,
        }
    }
    out
}

/// Reads the values of object literals. Each function gives a value and the token after it.
struct Values<'a> {
    read: Reader<'a>,
    /// The bracket that closes the one at an index.
    close: Vec<Option<usize>>,
}

impl Values<'_> {
    /// The object literal that opens at `i`. `None` for a block of statements.
    fn object(&self, i: usize, nest: u32) -> Option<(Literal, usize)> {
        let read = &self.read;
        if !read.is_p(i, b'{') || nest > MAX_NEST {
            return None;
        }
        let end = self.close[i]?;
        let mut out = Vec::new();
        let mut i = i + 1;
        while i < end {
            if read.is_p(i, b',') {
                i += 1;
                continue;
            }
            // `async buildEnd() {}`, `get name() {}`
            let modifier = matches!(read.id(i), Some("async" | "get" | "set"));
            if modifier && read.id(i + 1).is_some() {
                i += 1;
            }
            let Some(key) = read.id(i).map(str::to_owned).or_else(|| read.lit(i)) else {
                // `...rest` and `[computed]: value` say nothing.
                if read.is_p(i, b'.') || read.is_p(i, b'[') {
                    i = self.past(i)?;
                    continue;
                }
                return None;
            };
            if read.is_p(i + 1, b':') {
                let (value, after) = self.value(i + 2, nest)?;
                out.push((key, value));
                i = after;
                continue;
            }
            let body = |at: usize| Some(read.is_p(self.close[at]? + 1, b'{'));
            let method = read.is_p(i + 1, b'(') && body(i + 1)?;
            if !method && !read.is_p(i + 1, b',') && i + 1 != end {
                return None;
            }
            out.push((key, Literal::Other));
            i = self.past(i)?;
        }
        Some((Literal::Object(out), end + 1))
    }

    fn list(&self, i: usize, nest: u32) -> Option<(Literal, usize)> {
        if nest > MAX_NEST {
            return None;
        }
        let end = self.close[i]?;
        let mut out = Vec::new();
        let mut i = i + 1;
        while i < end {
            if self.read.is_p(i, b',') {
                i += 1;
                continue;
            }
            let (value, after) = self.value(i, nest)?;
            out.push(value);
            i = after;
        }
        Some((Literal::List(out), end + 1))
    }

    /// The value of an item, and the comma or bracket that ends the item.
    fn value(&self, i: usize, nest: u32) -> Option<(Literal, usize)> {
        let read = if let Some(text) = self.read.lit(i) {
            Some((Literal::Text(text), i + 1))
        } else if self.read.is_p(i, b'[') {
            self.list(i, nest + 1)
        } else {
            self.object(i, nest + 1)
        };
        let end = self.past(i)?;
        Some(match read {
            // `"src/" + name` is computed; `["a"] as const` is the list.
            Some((value, after))
                if after == end || matches!(self.read.id(after), Some("as" | "satisfies")) =>
            {
                (value, end)
            }
            _ => (Literal::Other, end),
        })
    }

    /// The comma or closing bracket that ends the item at `i`.
    fn past(&self, i: usize) -> Option<usize> {
        let mut i = i;
        while let Some(tok) = self.read.toks.get(i) {
            match tok.t {
                T::P(b',' | b'}' | b']' | b')') => return Some(i),
                T::P(b'{' | b'[' | b'(') => i = self.close[i]? + 1,
                _ => i += 1,
            }
        }
        None
    }
}

fn tokens(bytes: &[u8], jsx: bool) -> Vec<Tok> {
    let mut lexer = Lexer {
        s: bytes,
        i: 0,
        line: 1,
        toks: Vec::new(),
        jsx,
        depth: 0,
        paren: 0,
        nest: 0,
    };
    lexer.code(false);
    lexer.toks
}

/// Scans a TypeScript or JavaScript file. JSX is read in every dialect but plain `.ts`, `.mts` and
/// `.cts`, where `<T>x` is a type assertion. Declaration files keep their definitions only.
pub fn scan(path: &str, bytes: &[u8]) -> Scan {
    let ext = path.rsplit_once('.').map_or("", |(_, e)| e);
    let jsx = !matches!(ext, "ts" | "mts" | "cts");
    let toks = tokens(bytes, jsx);
    let mut reader = Reader {
        skip: vec![false; toks.len()],
        toks: &toks,
        src: bytes,
        out: Scan::default(),
    };
    reader.run();
    let mut out = reader.out;
    if super::is_declaration(path) {
        out.specs.clear();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::testing::{CmdRow, table};
    use super::*;

    fn ts(code: &str) -> Scan {
        scan("src/a.ts", code.as_bytes())
    }

    fn tsx(code: &str) -> Scan {
        scan("src/a.tsx", code.as_bytes())
    }

    /// F39: the plain values of a configuration, and nothing that only running it could tell.
    #[test]
    fn f39_object_literals_of_a_configuration() {
        fn show(value: &Literal) -> String {
            match value {
                Literal::Text(text) => format!("'{text}'"),
                Literal::List(items) => {
                    format!("[{}]", items.iter().map(show).collect::<Vec<_>>().join(" "))
                }
                Literal::Object(items) => {
                    let items: Vec<String> = items
                        .iter()
                        .map(|(k, v)| format!("{k}={}", show(v)))
                        .collect();
                    format!("{{{}}}", items.join(" "))
                }
                Literal::Other => "?".to_owned(),
            }
        }
        for (code, want) in [
            (
                "export default { a: \"x\", 'b': [`y`, 'z',], };",
                "{a='x' b=['y' 'z']}",
            ),
            (
                "{ \"entry\": { \"cli\": \"src/a.ts\" }, \"n\": 1 }",
                "{entry={cli='src/a.ts'} n=?}",
            ),
            (
                "defineConfig((options) => ({ entry: ['a'] as const, watch: !options.watch }))",
                "{entry=['a'] watch=?}",
            ),
            (
                "module.exports = defineConfig(({ mode }) => { const x = 1; return { a: 'b' } })",
                "{mode=?} {a='b'}",
            ),
            ("f(() => { load(mode); return { a: 'b' } })", "{a='b'}"),
            ("export default [{ a: 'b' }, { a: 'c' }]", "{a='b'} {a='c'}"),
            (
                "{ a: 'x' + y, b: `x${y}`, c: ['p', q, r('s')], ...rest, [k]: 'v', d, e: f }",
                "{a=? b=? c=['p' ? ?] d=? e=?}",
            ),
            (
                "{ plugins: [dts({ entry: 'no' })], async onSuccess() { run({ a: 'no' }) }, z: 'yes' }",
                "{plugins=[?] onSuccess=? z='yes'}",
            ),
            (
                "{ r: [/^['\"]{/], // a: 'no'\n a: 'x' /* , b: 'no' */ }",
                "{r=[?] a='x'}",
            ),
            ("{ a: { b: ", ""),
            ("if (x) { run(); }", ""),
        ] {
            let got: Vec<String> = objects(code).iter().map(show).collect();
            assert_eq!(got.join(" "), want, "{code}");
        }
        let deep = "{a:".repeat(100_000);
        assert!(objects(&deep).is_empty());
        objects(&"{a:[".repeat(50_000));
    }

    /// F1: 80 snippets: every statement form, strings, template literals with `${}` holding
    /// `import(`, regular expressions containing quotes, comments containing `import`, JSX.
    #[test]
    fn f1_every_statement_form_and_what_hides_one() {
        let rows: &[(&str, &[&str])] = &[
            // 0-9: the statement forms
            ("import x from \"./a\";", &["import ./a @1"]),
            ("import \"./side\";", &["import ./side @1"]),
            ("import type { T } from './t';", &["import ./t @1 type"]),
            ("import { a, b as c } from \"./a\"", &["import ./a @1"]),
            ("import * as ns from \"./ns\";", &["import ./ns @1"]),
            ("import def, { x } from \"./m\";", &["import ./m @1"]),
            ("import def, * as all from \"./m\";", &["import ./m @1"]),
            ("export * from \"./all\";", &["export ./all @1"]),
            (
                "export * as utils from \"./utils\";",
                &["export ./utils @1"],
            ),
            ("export { a, b as c } from \"./re\";", &["export ./re @1"]),
            // 10-19
            (
                "export type { T } from \"./types\";",
                &["export ./types @1 type"],
            ),
            (
                "export type * from \"./types\";",
                &["export ./types @1 type"],
            ),
            (
                "import x = require(\"./legacy\");",
                &["require ./legacy @1"],
            ),
            ("const fs = require(\"fs\");", &["require fs @1"]),
            ("const { a } = require('./a');", &["require ./a @1"]),
            ("await import(\"./lazy\");", &["dynamic ./lazy @1"]),
            ("const m = await import('./m.js');", &["dynamic ./m.js @1"]),
            ("import(name);", &["dynamic ? @1"]),
            ("require(path.join(dir, 'x'));", &["require ? @1"]),
            ("import(`./tpl`);", &["dynamic ./tpl @1"]),
            // 20-29: template literals
            ("import(`./${name}`);", &["dynamic ? @1"]),
            ("const s = `import x from \"./no\"`;", &[]),
            ("const s = `${import(\"./yes\")}`;", &["dynamic ./yes @1"]),
            (
                "const s = `a ${ `b ${ require(\"./deep\") }` } c`;",
                &["require ./deep @1"],
            ),
            (
                "const s = `line1\nline2 ${x}\n`;\nimport \"./after\";",
                &["import ./after @4"],
            ),
            (
                "const s = `{ not a brace`; import \"./b\";",
                &["import ./b @1"],
            ),
            ("const s = `\\` import \"./no\"`;", &[]),
            (
                "const s = `${ { a: 1 }.a }`; import \"./c\";",
                &["import ./c @1"],
            ),
            ("const t = `${'}'}`; import \"./d\";", &["import ./d @1"]),
            ("tag`import \"./no\"`;", &[]),
            // 30-39: strings and comments
            ("const s = \"import x from './no'\";", &[]),
            ("const s = 'require(\"./no\")';", &[]),
            ("const s = \"a \\\" import('./no')\";", &[]),
            (
                "// import x from \"./no\"\nimport \"./yes\";",
                &["import ./yes @2"],
            ),
            (
                "/* import x from \"./no\" */ import \"./yes\";",
                &["import ./yes @1"],
            ),
            (
                "/*\n import(\"./no\")\n*/\nrequire(\"./yes\");",
                &["require ./yes @4"],
            ),
            ("const url = \"http://x\"; // require('./no')", &[]),
            (
                "#!/usr/bin/env node\nimport \"./cli\";",
                &["import ./cli @2"],
            ),
            ("/** @see import(\"./no\") */\nexport {};", &[]),
            ("const s = 'it\\'s'; import \"./q\";", &["import ./q @1"]),
            // 40-49: regular expressions and division
            ("const re = /\"/; import \"./a\";", &["import ./a @1"]),
            ("const re = /'/g; import \"./a\";", &["import ./a @1"]),
            ("const re = /[/\"]/; import \"./a\";", &["import ./a @1"]),
            (
                "const re = /import\\(\"x\"\\)/; import \"./a\";",
                &["import ./a @1"],
            ),
            ("const x = a / b / c; import \"./a\";", &["import ./a @1"]),
            ("if (/'/.test(s)) require(\"./a\");", &["require ./a @1"]),
            (
                "return /\"/.test(s) && require(\"./a\");",
                &["require ./a @1"],
            ),
            (
                "const y = (a) / 2; const z = '/'; import \"./a\";",
                &["import ./a @1"],
            ),
            ("x = [1] / 2; import \"./a\";", &["import ./a @1"]),
            (
                "const q = s.split(/`/); import \"./a\";",
                &["import ./a @1"],
            ),
            // 50-59: names that are not statements
            ("obj.import(\"./no\");", &[]),
            ("obj.require(\"./no\");", &[]),
            ("import.meta.url; import \"./a\";", &["import ./a @1"]),
            ("function require(x) { return x; }", &[]),
            ("require.resolve(\"./no\");", &[]),
            ("const o = { import: 1, require: 2 };", &[]),
            ("let importer = require; importer(\"./no\");", &[]),
            ("export const a = 1;", &[]),
            ("export default function main() {}", &[]),
            ("export { a, b };", &[]),
            // 60-69: multi-line and positions
            (
                "import {\n  a,\n  b,\n} from \"./multi\";",
                &["import ./multi @1"],
            ),
            ("\n\nexport {\n  x\n} from \"./x\";", &["export ./x @3"]),
            (
                "const a = require(\n  \"./wrapped\"\n);",
                &["require ./wrapped @1"],
            ),
            (
                "import a from \"./a\"\nimport b from \"./b\"",
                &["import ./a @1", "import ./b @2"],
            ),
            (
                "function f() {\n  return import(\"./inner\");\n}",
                &["dynamic ./inner @2"],
            ),
            (
                "if (x) {\n  require(\"./cond\");\n}",
                &["require ./cond @2"],
            ),
            (
                "import { type A, B } from \"./mixed\";",
                &["import ./mixed @1"],
            ),
            (
                "import type from \"./default-named-type\";",
                &["import ./default-named-type @1"],
            ),
            ("import { default as d } from \"./d\";", &["import ./d @1"]),
            ("export { default } from \"./d\";", &["export ./d @1"]),
            // 70-79: misc forms
            (
                "import json from \"./data.json\" with { type: \"json\" };",
                &["import ./data.json @1"],
            ),
            (
                "const x = await import(\"./a\", { with: { type: \"json\" } });",
                &["dynamic ./a @1"],
            ),
            ("require(\"./a\" + suffix);", &["require ? @1"]),
            ("import(\"./a\").then((m) => m.run());", &["dynamic ./a @1"]),
            (
                "const { a: renamed } = require(\"./ren\");",
                &["require ./ren @1"],
            ),
            ("import \"node:fs\";", &["import node:fs @1"]),
            ("import React from \"react\";", &["import react @1"]),
            (
                "import x from '@scope/pkg/sub';",
                &["import @scope/pkg/sub @1"],
            ),
            (
                "module.exports = require(\"./reexport\");",
                &["require ./reexport @1"],
            ),
            (
                "export import Sub = require(\"./sub\");",
                &["require ./sub @1"],
            ),
        ];
        assert_eq!(rows.len(), 80);
        table(rows, ts);
    }

    #[test]
    fn f1_jsx_text_and_attributes_hide_quotes_and_imports() {
        let rows: &[(&str, &[&str])] = &[
            (
                "const el = <p>Don't import(\"./no\")</p>;\nimport \"./yes\";",
                &["import ./yes @2"],
            ),
            (
                "return <a title=\"it's\" href='/x'>{require(\"./in-jsx\")}</a>;",
                &["require ./in-jsx @1"],
            ),
            (
                "const f = <>\n  <b/>\n</>;\nimport \"./after\";",
                &["import ./after @4"],
            ),
            (
                "const g = <T,>(x: T) => x; import \"./g\";",
                &["import ./g @1"],
            ),
            ("if (a < b) { import(\"./cmp\"); }", &["dynamic ./cmp @1"]),
        ];
        table(rows, tsx);
        // A plain .ts file has no JSX: `<T>x` is a type assertion.
        table(
            &[("const v = <any>x; import \"./ts\";", &["import ./ts @1"])],
            ts,
        );
    }

    #[test]
    fn names_defs_refs_and_lines() {
        let code = "import { checkLimit, other as o } from \"./limits\";\n\
                    import * as io from \"./io\";\n\
                    const { save } = require(\"./store\");\n\
                    export function addExpense(e) {\n\
                    \x20 save(e);\n\
                    \x20 return checkLimit(e) && io.write(e);\n\
                    }\n\
                    export const total = 1,\n\
                    \x20 other = 2;\n\
                    export default class Report {}\n\
                    function helper() { return addExpense(1); }\n\
                    export { helper as aid };\n";
        let s = ts(code);
        assert_eq!(
            s.specs[0].names,
            vec![
                Name::new("checkLimit", "checkLimit"),
                Name::new("other", "o")
            ]
        );
        assert_eq!(s.specs[1].names, vec![Name::whole("io")]);
        assert_eq!(s.specs[2].names, vec![Name::new("save", "save")]);
        let defs: Vec<(String, String, u32, u32)> = s
            .defs
            .iter()
            .map(|d| (d.name.clone(), d.kind.clone(), d.line, d.end))
            .collect();
        assert!(
            defs.contains(&("addExpense".into(), "function".into(), 4, 7)),
            "{defs:?}"
        );
        assert!(
            defs.contains(&("total".into(), "const".into(), 8, 9)),
            "{defs:?}"
        );
        assert!(
            defs.contains(&("other".into(), "const".into(), 8, 9)),
            "{defs:?}"
        );
        assert!(
            defs.contains(&("default".into(), "default".into(), 10, 10)),
            "{defs:?}"
        );
        assert!(
            defs.contains(&("Report".into(), "class".into(), 10, 10)),
            "{defs:?}"
        );
        assert!(
            defs.contains(&("helper".into(), "function".into(), 11, 11)),
            "{defs:?}"
        );
        let aid = s.defs.iter().find(|d| d.name == "aid").unwrap();
        assert_eq!(
            (aid.kind.as_str(), aid.local.as_deref()),
            ("export", Some("helper"))
        );
        let refs: Vec<(String, u32)> = s.refs.iter().map(|r| (r.name.clone(), r.line)).collect();
        assert!(refs.contains(&("save".into(), 5)), "{refs:?}");
        assert!(refs.contains(&("checkLimit".into(), 6)), "{refs:?}");
        assert!(refs.contains(&("io.write".into(), 6)), "{refs:?}");
        assert!(refs.contains(&("addExpense".into(), 11)), "{refs:?}");
        assert!(!refs.iter().any(|(_, line)| *line == 1), "{refs:?}");
    }

    #[test]
    fn common_js_exports_are_an_export_list() {
        let s = scan(
            "core/expense.js",
            b"function createExpense() {}\nfunction formatAmount() {}\nmodule.exports = { createExpense, fmt: formatAmount };\nexports.extra = () => 1;\n",
        );
        let list: Vec<(String, Option<String>)> = s
            .defs
            .iter()
            .filter(|d| d.kind == "export")
            .map(|d| (d.name.clone(), d.local.clone()))
            .collect();
        assert_eq!(
            list,
            vec![
                ("createExpense".into(), Some("createExpense".into())),
                ("fmt".into(), Some("formatAmount".into()))
            ]
        );
        assert!(s.defs.iter().any(|d| d.name == "extra" && d.line == 4));
    }

    #[test]
    fn a_name_given_a_function_is_a_function() {
        let kinds = |s: &Scan| -> Vec<(String, String)> {
            s.defs
                .iter()
                .map(|d| (d.name.clone(), d.kind.clone()))
                .collect()
        };
        for (code, name, kind) in [
            ("const f = () => 1;", "f", "function"),
            ("const f = a => a;", "f", "function"),
            ("const f = async (a) => a;", "f", "function"),
            ("const f = async a => a;", "f", "function"),
            ("const f = async => async;", "f", "function"),
            ("const f = (a: number): boolean => a > 1;", "f", "function"),
            (
                "const f = ({ a, b }: P, [c]: Q[] = []) => a;",
                "f",
                "function",
            ),
            ("const f = <T,>(a: T): T => a;", "f", "function"),
            (
                "const f = <T extends Map<string, () => void>>(a: T) => a;",
                "f",
                "function",
            ),
            (
                "const f: (a: number) => boolean = (a) => a > 1;",
                "f",
                "function",
            ),
            (
                "const f: Handler<string, number> = (a) => a;",
                "f",
                "function",
            ),
            ("const f = function () { return 1; };", "f", "function"),
            (
                "const f = async function* named() { yield 1; };",
                "f",
                "function",
            ),
            (
                "const f = function () { return 1; }.bind(this);",
                "f",
                "function",
            ),
            ("let a = 1, f = () => 1;", "a", "let"),
            ("let a = 1, f = () => 1;", "f", "function"),
            ("let a: Map<string, number>, f = () => 1;", "a", "let"),
            ("let a: number\nlet f = () => 1", "a", "let"),
            (
                "export const f = checkLimit(200, 100) === 100;",
                "f",
                "const",
            ),
            ("const f: (a: number) => boolean = check;", "f", "const"),
            ("const f = (a + b) * 2;", "f", "const"),
            ("const f = (a) ? (b) : (c);", "f", "const"),
            ("const f = memo(() => 1);", "f", "const"),
            ("const f = (() => 1)();", "f", "const"),
            ("var f = function () { return 1; }();", "f", "var"),
            ("const f = [() => 1];", "f", "const"),
            ("const f = { run: () => 1 };", "f", "const"),
            ("const f = <T>(value);", "f", "const"),
            ("const { f = () => 1 } = props;", "f", "const"),
            ("const f = class {};", "f", "class"),
            ("exports.f = (a) => a;", "f", "function"),
            ("exports.f = 1;", "f", "const"),
            ("module.exports.f = function () {};", "f", "function"),
            ("export default () => 1;", "default", "function"),
            ("export default function () {}", "default", "function"),
            (
                "export default async function* () {}",
                "default",
                "function",
            ),
            ("export default class extends Base {}", "default", "class"),
            ("export default function add() {}", "default", "default"),
            ("export default function add() {}", "add", "function"),
            ("export default { run: 1 };", "default", "default"),
        ] {
            let found = kinds(&ts(code));
            assert!(
                found.contains(&(name.to_owned(), kind.to_owned())),
                "{code}: {found:?}"
            );
        }
    }

    #[test]
    fn commander_and_yargs_commands_with_handlers() {
        let s = ts("import { Command } from \"commander\";\n\
                    const program = new Command();\n\
                    program.name(\"expense\");\n\
                    program\n\
                    \x20 .command(\"add <amount>\")\n\
                    \x20 .action(addHandler);\n\
                    program.command(\"import\").action(() => importCsv());\n");
        let got: Vec<CmdRow> = s
            .commands
            .iter()
            .map(|c| (c.name.clone(), c.handler.clone(), c.ranges.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("add".into(), Some("addHandler".into()), vec![(5, 6)]),
                ("import".into(), None, vec![(7, 7)]),
            ]
        );
        assert_eq!(s.flags.program.as_deref(), Some("expense"));
        let y = ts("import yargs from \"yargs\";\n\
                    yargs(process.argv)\n\
                    \x20 .command(\"list\", \"List\", () => {}, listHandler)\n\
                    \x20 .command({ command: \"sum <month>\", handler: sumHandler })\n\
                    \x20 .parse();\n");
        let got: Vec<(String, Option<String>)> = y
            .commands
            .iter()
            .map(|c| (c.name.clone(), c.handler.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("list".into(), Some("listHandler".into())),
                ("sum".into(), Some("sumHandler".into()))
            ]
        );
        assert!(ts("x.command(\"no\");").commands.is_empty());
    }

    #[test]
    fn declaration_files_have_no_outgoing_specs() {
        let s = scan(
            "types/a.d.ts",
            b"import { X } from \"./x\";\nexport interface A {}\n",
        );
        assert!(s.specs.is_empty());
        assert_eq!(s.defs[0].name, "A");
    }
}
