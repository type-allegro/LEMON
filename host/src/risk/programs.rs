//! What a program written on a command line writes (`node -e`, `python -c`, a here-document that
//! feeds one of them): docs/extension.md section 16.1. The text is split into names, strings and
//! signs, and only the calls that touch files are followed. Nothing is run.
//!
//! A path counts when a call that writes, deletes, renames or creates takes it, through a variable
//! too. A path no call explains (an item of a list, an argument of the program) counts when the
//! program has such a call whose path cannot be told. A path that is only read, printed or
//! compared does not.
use super::{
    shell::join_argv,
    writers::{Act, Start, Target, script_options, under},
};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    Js,
    Python,
    Ruby,
    Perl,
    Php,
}
use Language::{Js, Perl, Php, Python, Ruby};

/// A program on a command line: its language, its text and the arguments it is given.
pub struct Program {
    pub language: Language,
    pub text: String,
    pub args: Vec<String>,
}

/// What a program does, as far as its text says it.
#[derive(Debug, Default)]
pub struct Effects {
    pub targets: Vec<Target>,
    /// The commands it starts.
    pub commands: Vec<String>,
    /// Paths it names and neither writes nor only reads, as far as the text says.
    pub open: Vec<String>,
    /// It deletes a path that the text does not tell.
    pub deletes_unknown: bool,
}

/// The language `name` runs, if it is an interpreter.
pub fn language(name: &str) -> Option<Language> {
    match name {
        "node" | "nodejs" | "deno" | "bun" | "tsx" | "ts-node" => Some(Js),
        "py" | "pypy" | "pypy3" => Some(Python),
        "ruby" => Some(Ruby),
        "perl" => Some(Perl),
        "php" => Some(Php),
        _ => name
            .strip_prefix("python")
            .filter(|v| {
                v.chars()
                    .all(|c| c.is_ascii_digit() || c == '.' || c == 'w')
            })
            .map(|_| Python),
    }
}

/// The programs `name args` gets on its command line, or on its input when that is known.
pub fn programs(name: &str, args: &[String], stdin: Option<&str>) -> Vec<Program> {
    let Some(language) = language(name) else {
        return Vec::new();
    };
    if matches!(language, Ruby | Perl) {
        let run = script_options(name, args);
        let texts = if run.programs.is_empty() && matches!(run.script.as_deref(), None | Some("-"))
        {
            stdin.map(str::to_owned).into_iter().collect()
        } else {
            run.programs
        };
        return texts
            .into_iter()
            .map(|text| Program {
                language,
                text,
                args: run.files.clone(),
            })
            .collect();
    }
    let program = |text: &str, args: &[String]| {
        vec![Program {
            language,
            text: text.to_owned(),
            args: args.to_vec(),
        }]
    };
    // The options that take the program, and those that take another value.
    let (code, valued): (&[&str], &[&str]) = match (language, name) {
        (Python, _) => (&["-c"], &["-W", "-X"]),
        (Php, _) => (&["-r", "--run"], &["-d", "-c"]),
        _ => (
            &["-e", "--eval", "-p", "--print", "-pe"],
            &["-r", "--require", "--import", "--loader", "-C", "--ext"],
        ),
    };
    let mut i = 0;
    if name == "deno" {
        match args.first().map(String::as_str) {
            Some("eval") => {
                let at = args.iter().skip(1).position(|a| !a.starts_with('-'));
                return at
                    .map(|at| program(&args[at + 1], &args[at + 2..]))
                    .unwrap_or_default();
            }
            Some("run") => i = 1,
            _ => return Vec::new(),
        }
    }
    while let Some(a) = args.get(i) {
        let next = args.get(i + 1);
        let rest = args.get(i + 2..).unwrap_or(&[]);
        if code.contains(&a.as_str()) {
            return next.map(|t| program(t, rest)).unwrap_or_default();
        }
        if let Some((option, text)) = a.split_once('=')
            && option.starts_with("--")
            && code.contains(&option)
        {
            return program(text, &args[i + 1..]);
        }
        if language == Python && a == "-m" {
            return Vec::new();
        }
        // `python -Ic "…"`.
        if language == Python
            && a.len() > 2
            && a.starts_with('-')
            && !a.starts_with("--")
            && a.ends_with('c')
        {
            return next.map(|t| program(t, rest)).unwrap_or_default();
        }
        if a == "-" {
            return stdin
                .map(|t| program(t, &args[i + 1..]))
                .unwrap_or_default();
        }
        if !a.starts_with('-') {
            // A script file: its text is not on the command line.
            return Vec::new();
        }
        i += if valued.contains(&a.as_str()) { 2 } else { 1 };
    }
    stdin.map(|t| program(t, &[])).unwrap_or_default()
}

// ---- tokens ----------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Name(String),
    Text(Lit),
    /// Text in backquotes that a shell runs.
    Command(String),
    /// Something with a value that is no string: a number, a pattern.
    Other,
    /// `.` of a method or a module, `->`, `::`.
    Member,
    Sign(char),
    Line,
}

/// A string of the program, up to the first part that is only known when it runs.
#[derive(Debug, Clone, Default, PartialEq)]
struct Lit {
    text: String,
    cut: bool,
    /// The variable it came through.
    var: Option<String>,
    /// It is a path object, not a string: its methods work on the file.
    file: bool,
}

impl Lit {
    fn new(text: impl Into<String>) -> Lit {
        Lit {
            text: text.into(),
            ..Lit::default()
        }
    }

    /// The path it says: what is not known is `*`.
    fn path(&self) -> String {
        if self.cut {
            format!("{}*", self.text)
        } else {
            self.text.clone()
        }
    }

    fn add(&mut self, sign: char, more: &Lit) {
        if self.cut {
            return;
        }
        if sign == '/' {
            if more.text.starts_with(['/', '\\']) {
                self.text.clear();
            } else if !self.text.ends_with(['/', '\\']) {
                self.text.push('/');
            }
        }
        self.text.push_str(&more.text);
        self.cut = more.cut;
        self.file |= more.file;
    }
}

/// Expressions whose value a command line does tell: the home folder, the temporary one and the
/// folder the program runs in.
const PLACES: &[(&str, &str)] = &[
    ("os.homedir()", "~"),
    ("homedir()", "~"),
    ("require(os).homedir()", "~"),
    ("process.env.HOME", "~"),
    ("process.env.USERPROFILE", "~"),
    ("process.env[HOME]", "~"),
    ("Deno.env.get(HOME)", "~"),
    ("os.environ[HOME]", "~"),
    ("os.environ[USERPROFILE]", "~"),
    ("os.environ.get(HOME)", "~"),
    ("os.getenv(HOME)", "~"),
    ("Path.home()", "~"),
    ("pathlib.Path.home()", "~"),
    ("Dir.home", "~"),
    ("ENV[HOME]", "~"),
    ("$ENV{HOME}", "~"),
    ("getenv(HOME)", "~"),
    ("$_SERVER[HOME]", "~"),
    ("os.tmpdir()", "$TMPDIR"),
    ("tmpdir()", "$TMPDIR"),
    ("tempfile.gettempdir()", "$TMPDIR"),
    ("Dir.tmpdir", "$TMPDIR"),
    ("sys_get_temp_dir()", "$TMPDIR"),
    ("process.cwd()", "."),
    ("Deno.cwd()", "."),
    ("__dirname", "."),
    ("os.getcwd()", "."),
    ("Path.cwd()", "."),
    ("Dir.pwd", "."),
    ("getcwd()", "."),
];

fn place(expression: &str) -> Option<&'static str> {
    let plain: String = expression
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '\'' | '"'))
        .collect();
    PLACES
        .iter()
        .find(|(known, _)| *known == plain)
        .map(|(_, value)| *value)
}

fn closing(open: char) -> char {
    match open {
        '(' => ')',
        '[' => ']',
        '{' => '}',
        '<' => '>',
        other => other,
    }
}

struct Lexer {
    chars: Vec<char>,
    at: usize,
    language: Language,
    out: Vec<Token>,
    /// Here-documents whose text begins on the next line.
    waiting: Vec<String>,
}

impl Lexer {
    fn peek(&self, ahead: usize) -> Option<char> {
        self.chars.get(self.at + ahead).copied()
    }

    /// Whether a value ends here: a `/` after it divides, one elsewhere begins a pattern.
    fn after_value(&self) -> bool {
        match self.out.last() {
            Some(Token::Name(n)) => !matches!(
                n.as_str(),
                "return" | "if" | "unless" | "and" | "or" | "not" | "when" | "typeof" | "split"
            ),
            Some(Token::Text(_) | Token::Command(_) | Token::Other) => true,
            Some(Token::Sign(c)) => matches!(c, ')' | ']' | '}'),
            _ => false,
        }
    }

    /// The text up to the closing sign, brackets of the same kind inside it counted. Backslashes
    /// stay.
    fn until(&mut self, open: char) -> String {
        let close = closing(open);
        let (mut depth, mut text) = (0, String::new());
        while let Some(c) = self.peek(0) {
            self.at += 1;
            if c == '\\' {
                text.push(c);
                if let Some(next) = self.peek(0) {
                    text.push(next);
                    self.at += 1;
                }
                continue;
            }
            if c == close && depth == 0 {
                break;
            }
            if open != close {
                depth += i32::from(c == open) - i32::from(c == close);
            }
            text.push(c);
        }
        text
    }

    /// A string: its escapes read, and cut at the first value put into it.
    fn string(&self, raw: &str, escapes: bool, values: Option<&str>) -> Lit {
        let chars: Vec<char> = raw.chars().collect();
        let mut lit = Lit::default();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if c == '\\' && i + 1 < chars.len() {
                let next = chars[i + 1];
                i += 2;
                match next {
                    '\\' | '\'' | '"' | '`' | '/' | '$' | '#' if escapes || next != '/' => {
                        lit.text.push(next);
                    }
                    'n' if escapes => lit.text.push('\n'),
                    't' if escapes => lit.text.push('\t'),
                    '\n' => {}
                    _ => {
                        if !escapes || self.language == Python {
                            lit.text.push('\\');
                        }
                        lit.text.push(next);
                    }
                }
                continue;
            }
            if let Some(mark) = values
                && let Some((expression, end)) = inserted(mark, &chars, i)
            {
                match place(&expression) {
                    Some(value) => lit.text.push_str(value),
                    None => {
                        lit.cut = true;
                        break;
                    }
                }
                i = end;
                continue;
            }
            lit.text.push(c);
            i += 1;
        }
        lit
    }

    /// The text of a here-document or of a comment does not matter: only where it ends does.
    fn skip_waiting(&mut self) {
        for end in std::mem::take(&mut self.waiting) {
            loop {
                let line: String = self.chars[self.at..]
                    .iter()
                    .take_while(|c| **c != '\n')
                    .collect();
                self.at += line.chars().count() + 1;
                if line.trim().trim_end_matches(';') == end || self.at >= self.chars.len() {
                    self.at = self.at.min(self.chars.len());
                    break;
                }
            }
        }
    }

    fn line_comment(&mut self) {
        while self.peek(0).is_some_and(|c| c != '\n') {
            self.at += 1;
        }
    }

    fn quoted(&mut self, quote: char, prefix: &str) {
        let python = self.language == Python;
        self.at += 1;
        if python && self.peek(0) == Some(quote) && self.peek(1) == Some(quote) {
            self.at += 2;
            let mut raw = String::new();
            while self.at < self.chars.len() {
                if self.peek(0) == Some(quote)
                    && self.peek(1) == Some(quote)
                    && self.peek(2) == Some(quote)
                {
                    self.at += 3;
                    break;
                }
                raw.extend(self.peek(0));
                self.at += 1;
            }
            let lit = self.string(&raw, true, prefix.contains('f').then_some("{"));
            self.out.push(Token::Text(lit));
            return;
        }
        let raw = self.until(quote);
        let token = match (self.language, quote) {
            (Js, '`') => Token::Text(self.string(&raw, true, Some("${"))),
            (_, '`') => Token::Command(raw),
            (Js, _) => Token::Text(self.string(&raw, true, None)),
            (Python, _) => Token::Text(self.string(
                &raw,
                !prefix.contains('r'),
                prefix.contains('f').then_some("{"),
            )),
            (_, '\'') => Token::Text(self.string(&raw, false, None)),
            (Ruby, _) => Token::Text(self.string(&raw, true, Some("#{"))),
            _ => Token::Text(self.string(&raw, true, Some("$"))),
        };
        self.out.push(token);
    }

    /// The words of `%w[…]` and `qw(…)`, as a list.
    fn word_list(&mut self, raw: &str) {
        self.out.push(Token::Sign('['));
        for word in raw.split_whitespace() {
            self.out.push(Token::Text(Lit::new(word)));
            self.out.push(Token::Sign(','));
        }
        self.out.push(Token::Sign(']'));
    }

    /// Perl's `q(…)`, `qq{…}`, `qw(…)`, `s/…/…/`; `false` when `name` is none of them here.
    fn perl_quote(&mut self, name: &str) -> bool {
        let Some(open) = self.peek(0) else {
            return false;
        };
        let plain = matches!(self.out.last(), Some(Token::Member | Token::Sign('{')));
        if !matches!(name, "q" | "qq" | "qw" | "qr" | "m" | "s" | "tr" | "y")
            || open.is_alphanumeric()
            || open.is_whitespace()
            || matches!(open, ',' | ';' | ')' | '=' | '}' | '_')
            || plain
        {
            return false;
        }
        self.at += 1;
        let raw = self.until(open);
        match name {
            "q" => {
                let lit = self.string(&raw, false, None);
                self.out.push(Token::Text(lit));
            }
            "qq" => {
                let lit = self.string(&raw, true, Some("$"));
                self.out.push(Token::Text(lit));
            }
            "qw" => self.word_list(&raw),
            _ => {
                if matches!(name, "s" | "tr" | "y") {
                    let mut second = open;
                    if closing(open) != open {
                        while self.peek(0).is_some_and(char::is_whitespace) {
                            self.at += 1;
                        }
                        second = self.peek(0).unwrap_or(open);
                        self.at += 1;
                    }
                    self.until(second);
                }
                while self.peek(0).is_some_and(|c| c.is_ascii_alphabetic()) {
                    self.at += 1;
                }
                self.out.push(Token::Other);
            }
        }
        true
    }

    /// `<<~EOS`, `<<'EOS'`, `<<<EOS`: what ends the here-document.
    fn heredoc(&mut self) -> bool {
        if !matches!(self.language, Ruby | Perl | Php) || self.peek(1) != Some('<') {
            return false;
        }
        let mut i = 2 + usize::from(self.peek(2) == Some('<'));
        while matches!(self.peek(i), Some('~' | '-' | '"' | '\'')) {
            i += 1;
        }
        let mut end = String::new();
        while let Some(c) = self.peek(i).filter(|c| c.is_alphanumeric() || *c == '_') {
            end.push(c);
            i += 1;
        }
        if !end.starts_with(|c: char| c.is_ascii_uppercase() || c == '_') {
            return false;
        }
        i += usize::from(matches!(self.peek(i), Some('"' | '\'')));
        self.at += i;
        self.waiting.push(end);
        self.out.push(Token::Other);
        true
    }

    fn name(&mut self) {
        let mut name = String::new();
        while let Some(c) = self.peek(0) {
            let more = c.is_alphanumeric() || matches!(c, '_' | '$' | '@') && self.language != Perl;
            let first = name.is_empty() && matches!(c, '$' | '@' | '%' | '_');
            if !more && !first && !(c == '_' && self.language == Perl) {
                break;
            }
            name.push(c);
            self.at += 1;
        }
        let quote = self.peek(0).filter(|c| matches!(c, '\'' | '"'));
        if self.language == Python
            && let Some(quote) = quote
            && name.len() <= 2
            && name.to_lowercase().chars().all(|c| "rbuf".contains(c))
        {
            self.quoted(quote, &name.to_lowercase());
            return;
        }
        if self.language == Ruby
            && matches!(self.peek(0), Some('?' | '!'))
            && self.peek(1) != Some('=')
        {
            name.extend(self.peek(0));
            self.at += 1;
        }
        if self.language == Perl && self.perl_quote(&name) {
            return;
        }
        self.out.push(Token::Name(name));
    }

    fn run(mut self) -> Vec<Token> {
        while let Some(c) = self.peek(0) {
            let next = self.peek(1);
            match c {
                '\n' => {
                    self.at += 1;
                    self.out.push(Token::Line);
                    if !self.waiting.is_empty() {
                        self.skip_waiting();
                    }
                }
                _ if c.is_whitespace() => self.at += 1,
                '#' if self.language != Js => self.line_comment(),
                '/' if matches!(self.language, Js | Php) && next == Some('/') => {
                    self.line_comment();
                }
                '/' if matches!(self.language, Js | Php) && next == Some('*') => {
                    self.at += 2;
                    while self.at < self.chars.len()
                        && !(self.peek(0) == Some('*') && self.peek(1) == Some('/'))
                    {
                        self.at += 1;
                    }
                    self.at = (self.at + 2).min(self.chars.len());
                }
                '\'' | '"' | '`' => self.quoted(c, ""),
                '/' if matches!(self.language, Js | Ruby | Perl) && !self.after_value() => {
                    self.at += 1;
                    self.until('/');
                    while self.peek(0).is_some_and(|c| c.is_ascii_alphabetic()) {
                        self.at += 1;
                    }
                    self.out.push(Token::Other);
                }
                '%' if self.language == Ruby
                    && !self.after_value()
                    && next.is_some_and(|n| "wWiIqQx".contains(n))
                    && self.peek(2).is_some_and(|o| closing(o) != o || o == '|') =>
                {
                    let open = self.peek(2).unwrap_or('(');
                    self.at += 3;
                    let raw = self.until(open);
                    match next {
                        Some('x') => self.out.push(Token::Command(raw)),
                        Some('q') => {
                            let lit = self.string(&raw, false, None);
                            self.out.push(Token::Text(lit));
                        }
                        Some('Q') => {
                            let lit = self.string(&raw, true, Some("#{"));
                            self.out.push(Token::Text(lit));
                        }
                        _ => self.word_list(&raw),
                    }
                }
                '<' if self.heredoc() => {}
                _ if c.is_ascii_digit() => {
                    while self
                        .peek(0)
                        .is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '.'))
                    {
                        self.at += 1;
                    }
                    self.out.push(Token::Other);
                }
                '$' | '@' if next.is_none_or(|n| !n.is_alphanumeric() && n != '_' && n != '@') => {
                    self.at += 1;
                    self.out.push(if self.language == Js {
                        Token::Name(c.to_string())
                    } else {
                        Token::Other
                    });
                }
                _ if c.is_alphabetic() || matches!(c, '_' | '$' | '@') => self.name(),
                '-' if next == Some('>') => {
                    self.at += 2;
                    self.out.push(Token::Member);
                }
                ':' if next == Some(':') => {
                    self.at += 2;
                    self.out.push(Token::Member);
                }
                '?' | '&' if next == Some('.') && self.language != Php => {
                    self.at += 2;
                    self.out.push(Token::Member);
                }
                '.' if !matches!(self.language, Perl | Php) => {
                    self.at += 1;
                    self.out.push(Token::Member);
                }
                // `==`, `=>`, `!=`, `<=`: no assignment.
                '=' | '!' | '<' | '>' if matches!(next, Some('=' | '~' | '>')) => {
                    self.at += 1 + usize::from(next.is_some());
                    if self.peek(0) == Some('=') {
                        self.at += 1;
                    }
                    self.out.push(Token::Sign('?'));
                }
                _ => {
                    self.at += 1;
                    self.out.push(Token::Sign(c));
                }
            }
        }
        self.out
    }
}

/// A value put into a string at `i`: its expression and the index after it.
fn inserted(mark: &str, chars: &[char], i: usize) -> Option<(String, usize)> {
    let braces = |open: usize| {
        let mut depth = 0;
        for (j, c) in chars.iter().enumerate().skip(open) {
            depth += i32::from(*c == '{') - i32::from(*c == '}');
            if depth == 0 {
                return Some((chars[open + 1..j].iter().collect::<String>(), j + 1));
            }
        }
        None
    };
    match mark {
        "{" if chars[i] == '{' && chars.get(i + 1) != Some(&'{') => braces(i),
        "$" if chars[i] == '$' => {
            let mut end = i + 1;
            while chars
                .get(end)
                .is_some_and(|c| c.is_alphanumeric() || *c == '_')
            {
                end += 1;
            }
            let name: String = chars[i..end].iter().collect();
            // The shell has put its own variables in already, or left them for the paths to read.
            if matches!(name.as_str(), "$HOME" | "$TMPDIR" | "$PWD") || end == i + 1 {
                return None;
            }
            if chars.get(end) == Some(&'{') {
                let (inner, end) = braces(end)?;
                return Some((format!("{name}{{{inner}}}"), end));
            }
            Some((name, end))
        }
        "${" | "#{" if chars[i] == mark.chars().next()? && chars.get(i + 1) == Some(&'{') => {
            braces(i + 1)
        }
        _ => None,
    }
}

fn tokens(language: Language, text: &str) -> Vec<Token> {
    let lexer = Lexer {
        chars: text.chars().collect(),
        at: 0,
        language,
        out: Vec::new(),
        waiting: Vec::new(),
    };
    let read = lexer.run();
    // The places whose value is known, as strings.
    let mut out: Vec<Token> = Vec::with_capacity(read.len());
    let mut i = 0;
    'next: while i < read.len() {
        if matches!(read[i], Token::Name(_)) && !matches!(out.last(), Some(Token::Member)) {
            let mut said = String::new();
            for (j, token) in read.iter().enumerate().skip(i).take(12) {
                match token {
                    Token::Name(n) => said.push_str(n),
                    Token::Text(l) => said.push_str(&l.text),
                    Token::Member => said.push('.'),
                    Token::Sign(c) => said.push(*c),
                    _ => break,
                }
                let calls = matches!(read.get(j + 1), Some(Token::Sign('(')));
                if !calls && let Some(value) = place(&said) {
                    out.push(Token::Text(Lit::new(value)));
                    i = j + 1;
                    continue 'next;
                }
            }
        }
        out.push(read[i].clone());
        i += 1;
    }
    out
}

// ---- calls -----------------------------------------------------------------------------------

/// What a call does with its arguments.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Role {
    /// It writes these arguments.
    At(&'static [(usize, Act)]),
    /// It makes a link at its second argument, or at the path it is a method of, to the first one.
    Links,
    /// It writes every argument from this one on.
    From(usize, Act),
    /// It deletes them and what is below.
    Tree,
    /// It opens the path at this argument; the next one says for what.
    Open(usize),
    /// It reads, compares or prints them.
    Reads,
    /// It gives back the path it got.
    Same,
    /// It gives back the path of its arguments, one after the other.
    Join,
    /// It starts a command.
    Runs,
    /// It changes the folder the program works in.
    Folder,
    /// Nobody knows.
    Unknown,
}

const FIRST: &[(usize, Act)] = &[(0, Act::Write)];
const SECOND: &[(usize, Act)] = &[(1, Act::Write)];
const MOVES: &[(usize, Act)] = &[(0, Act::Move), (1, Act::Write)];
const INTO: &[(usize, Act)] = &[(1, Act::Make)];

/// The modules whose functions with an everyday name (`remove`, `move`) touch files.
const FILE_MODULES: &[&str] = &[
    "fs",
    "fsp",
    "fse",
    "fsPromises",
    "promises",
    "Deno",
    "Bun",
    "require",
    "import",
    "os",
    "shutil",
    "io",
    "codecs",
    "File",
    "FileUtils",
    "Dir",
    "IO",
    "Copy",
    "Path",
    "tarfile",
];

/// The role of a function that is called by its name or as a function of a module.
fn function(language: Language, module: Option<&str>, name: &str, known: bool) -> Role {
    use Role::{At, Folder, From, Join, Links, Open, Reads, Runs, Same, Tree, Unknown};
    // Names no other thing has.
    let role = match (language, name.trim_end_matches("Sync")) {
        (
            Js,
            "writeFile" | "writeTextFile" | "createWriteStream" | "outputFile" | "outputJson"
            | "writeJson" | "writeJSON",
        ) => At(FIRST),
        (Js, "appendFile") => From(0, Act::Edit),
        (Js, "mkdirp" | "ensureDir" | "ensureFile" | "mkdtemp" | "utimes" | "chmod" | "chown") => {
            At(&[(0, Act::Make)])
        }
        (Js, "copyFile") => At(SECOND),
        (Js, "symlink") => Links,
        (Js, "unlink" | "rmdir") => At(&[(0, Act::Delete)]),
        (Js, "rimraf" | "emptyDir") => Tree,
        (Js, "truncate") => At(&[(0, Act::Edit)]),
        (
            Js,
            "readFile" | "readTextFile" | "createReadStream" | "readdir" | "readDir" | "readlink"
            | "stat" | "lstat" | "exists" | "access" | "realpath" | "opendir" | "readJson"
            | "pathExists" | "require" | "import",
        ) => Reads,
        (Js, "execFile" | "spawn" | "execa") => Runs,
        (Python, "makedirs") => At(&[(0, Act::Make)]),
        (Python, "rmtree") => Tree,
        (Python, "removedirs") => At(&[(0, Act::Delete)]),
        (Python, "copyfile" | "copy2" | "copytree" | "urlretrieve") => At(SECOND),
        (Python, "extractall") => At(&[(0, Act::Make)]),
        (Python, "unpack_archive") => At(INTO),
        (
            Python,
            "to_csv" | "to_json" | "to_excel" | "to_parquet" | "to_pickle" | "to_html" | "savefig"
            | "imwrite" | "savetxt" | "make_archive",
        ) => At(FIRST),
        (Python, "ZipFile" | "TarFile") => Open(0),
        (Python, "check_call" | "check_output" | "Popen" | "getoutput" | "popen") => Runs,
        (
            Python,
            "listdir" | "scandir" | "walk" | "glob" | "iglob" | "isfile" | "isdir" | "getsize"
            | "exists" | "stat" | "load" | "loadtxt" | "getmtime",
        ) => Reads,
        (Python, _) if name.starts_with("read_") => Reads,
        (
            Ruby,
            "rm"
            | "rm_f"
            | "rm_r"
            | "rm_rf"
            | "rm_rf!"
            | "rmtree"
            | "remove_dir"
            | "remove_entry"
            | "remove_entry_secure",
        ) => Tree,
        (Ruby, "mkdir_p" | "makedirs" | "mkpath" | "touch") => From(0, Act::Make),
        (Ruby, "cp" | "cp_r" | "copy_file" | "copy_entry") => At(SECOND),
        (Ruby, "ln" | "ln_s" | "ln_sf") => Links,
        (Ruby, "mv") => At(MOVES),
        (Ruby, "binwrite") => At(FIRST),
        (
            Ruby,
            "read" | "readlines" | "binread" | "foreach" | "exist?" | "file?" | "directory?"
            | "glob" | "entries" | "children" | "stat" | "size" | "mtime" | "require"
            | "require_relative" | "load" | "basename" | "extname",
        ) => Reads,
        (Perl, "make_path" | "mkpath") => From(0, Act::Make),
        (Perl, "remove_tree" | "rmtree") => Tree,
        (Perl, "write_file" | "append_file") => At(FIRST),
        (Perl, "opendir" | "read_file" | "do" | "use" | "require" | "stat" | "basename") => Reads,
        (Php, "file_put_contents" | "tempnam") => At(FIRST),
        (Php, "fopen") => Open(0),
        (Php, "move_uploaded_file") => At(SECOND),
        (
            Php,
            "file_get_contents" | "file" | "readfile" | "scandir" | "glob" | "is_file" | "is_dir"
            | "file_exists" | "opendir" | "filesize" | "stat" | "include" | "include_once"
            | "require" | "require_once" | "basename",
        ) => Reads,
        (Php, "shell_exec" | "passthru" | "proc_open" | "popen") => Runs,
        (_, "chdir") => Folder,
        _ => Unknown,
    };
    if role != Unknown {
        return role;
    }
    // Everyday names: of a module that touches files, or called alone.
    let alone = module.is_none();
    if known || alone {
        let role = match (language, name.trim_end_matches("Sync")) {
            (Js, "rename" | "move") => At(MOVES),
            (Python, "rename" | "renames" | "replace" | "move") => At(MOVES),
            (Ruby | Perl | Php, "rename" | "move" | "mv") => At(MOVES),
            (_, "copy" | "cp" | "install") => At(SECOND),
            (_, "link" | "symlink") => Links,
            (_, "rm") => Tree,
            (Ruby | Perl, "unlink" | "delete") => From(0, Act::Delete),
            (_, "remove" | "unlink" | "rmdir") => At(&[(0, Act::Delete)]),
            (_, "mkdir" | "utime" | "touch") => At(&[(0, Act::Make)]),
            (_, "truncate") => At(&[(0, Act::Edit)]),
            (Ruby | Perl, "chmod" | "chown") => From(1, Act::Make),
            (_, "chmod" | "chown") => At(&[(0, Act::Make)]),
            (Perl, "open") => Open(1),
            (_, "open") => Open(0),
            (Ruby, "new") if module == Some("File") => Open(0),
            (Js | Ruby, "write") if known => At(FIRST),
            _ => Unknown,
        };
        if role != Unknown {
            return role;
        }
    }
    let processes = matches!(
        module,
        None | Some("os" | "subprocess" | "sp" | "child_process" | "cp" | "require" | "Kernel")
    );
    if processes
        && matches!(
            name,
            "system" | "exec" | "execSync" | "run" | "call" | "spawn"
        )
    {
        return Runs;
    }
    match name {
        "join" if matches!(module, Some("path" | "File" | "posix" | "win32") | None) => Join,
        "resolve" if matches!(module, Some("path" | "require")) => Join,
        "Path" | "PurePath" | "Pathname" | "path" => Join,
        "print" | "println" | "puts" | "echo" | "printf" | "pp" | "p" | "say" | "die" | "log"
        | "info" | "warn" | "error" | "debug" | "write" | "fetch" | "get" | "set" | "has"
        | "delete" | "replace" | "replaceAll" | "split" | "startsWith" | "endsWith"
        | "startswith" | "endswith" | "includes" | "indexOf" | "match" | "test" | "sub"
        | "gsub" | "exec" | "loads" | "parse" | "remove" | "count" | "find" => Reads,
        _ => Same,
    }
}

/// The role of a method of a path object: what it does to the file, and to its arguments.
fn method(name: &str) -> Option<(Option<Act>, Role)> {
    Some(match name {
        "write_text" | "write_bytes" | "write" | "binwrite" | "spew" | "spurt" | "writer" => {
            (Some(Act::Write), Role::Reads)
        }
        "append" => (Some(Act::Edit), Role::Reads),
        "symlink_to" | "hardlink_to" => (None, Role::Links),
        "touch" | "mkdir" | "mkpath" | "chmod" => (Some(Act::Make), Role::Reads),
        "unlink" | "rmdir" | "delete" | "rmtree" | "remove" | "remove_tree" => {
            (Some(Act::Delete), Role::Reads)
        }
        "rename" | "replace" | "move" => (Some(Act::Move), Role::At(FIRST)),
        "joinpath" | "join" | "child" => (None, Role::Join),
        "resolve" | "absolute" | "expanduser" | "to_s" | "as_posix" | "expand_path" => {
            (None, Role::Same)
        }
        _ => return None,
    })
}

#[derive(Debug, Default)]
struct Call {
    name: String,
    module: Option<String>,
    /// The value the method is called on.
    on: Vec<Lit>,
}

#[derive(Debug, Clone)]
enum Piece {
    Value(Lit),
    Unknown,
    Sign(char),
}

/// An open bracket, a call without brackets, or the whole program.
#[derive(Debug, Default)]
struct Frame {
    /// `(`, `[`, `{`; `i` for an index, `l` for a call without brackets, `p` for the program.
    open: char,
    call: Option<Call>,
    args: Vec<Vec<Lit>>,
    /// Named arguments and the fields of an object.
    fields: Vec<(String, Vec<Lit>)>,
    names: Vec<String>,
    pieces: Vec<Piece>,
    /// The name before `=` or `:`.
    key: Option<String>,
}

impl Frame {
    fn is_block(&self) -> bool {
        matches!(self.open, 'p' | '{')
    }

    /// The paths of the pieces read since the last `,`: strings put together with `+`, `.` or `/`.
    fn take(&mut self) -> Vec<Lit> {
        let mut out: Vec<Lit> = Vec::new();
        let mut now: Option<Lit> = None;
        let mut sign: Option<char> = None;
        // Whether an unknown value stands before the next piece.
        let mut lost = false;
        for piece in std::mem::take(&mut self.pieces) {
            match piece {
                Piece::Sign(c @ ('+' | '.' | '/')) => sign = Some(c),
                Piece::Sign(_) => {
                    out.extend(now.take());
                    (sign, lost) = (None, false);
                }
                Piece::Value(lit) => {
                    match (&mut now, sign.take()) {
                        (Some(before), Some(c)) => before.add(c, &lit),
                        (None, Some(_)) if lost => {}
                        // Two strings side by side are one in Python; elsewhere this is a list.
                        (_, _) => {
                            out.extend(now.take());
                            now = Some(lit);
                        }
                    }
                }
                Piece::Unknown => match (&mut now, sign.take()) {
                    (Some(before), Some(_)) => before.cut = true,
                    _ => {
                        out.extend(now.take());
                        lost = true;
                    }
                },
            }
        }
        out.extend(now);
        out
    }
}

struct Reader {
    language: Language,
    frames: Vec<Frame>,
    vars: HashMap<String, Vec<Lit>>,
    /// Variables a call that is understood took: they need no other explanation.
    explained: Vec<String>,
    modules: Vec<String>,
    /// The folder the program went to.
    folder: String,
    /// Paths no call explains.
    loose: Vec<Lit>,
    /// A call writes a path that the text does not tell.
    blind: bool,
    out: Effects,
}

impl Reader {
    fn top(&mut self) -> &mut Frame {
        if self.frames.is_empty() {
            self.frames.push(Frame {
                open: 'p',
                ..Frame::default()
            });
        }
        let last = self.frames.len() - 1;
        &mut self.frames[last]
    }

    fn piece(&mut self, piece: Piece) {
        self.top().pieces.push(piece);
    }

    /// Ends an argument, or a statement.
    fn end_part(&mut self) {
        let block = self.top().is_block();
        let frame = self.top();
        let given = !frame.pieces.is_empty();
        let value = frame.take();
        let key = frame.key.take();
        match key {
            Some(key) if block && self.frames.last().is_some_and(|f| f.open == '{') => {
                self.top().fields.push((key.clone(), value.clone()));
                if !matches!(
                    key.as_str(),
                    "cwd" | "mode" | "flag" | "flags" | "encoding" | "shell"
                ) {
                    self.assign(&key, value);
                }
            }
            Some(key) if block => self.assign(&key, value),
            Some(key) => self.top().fields.push((key, value)),
            None if block => self.loose.extend(value),
            None if given => self.top().args.push(value),
            None => {}
        }
    }

    fn assign(&mut self, name: &str, value: Vec<Lit>) {
        if value.is_empty() {
            self.vars.remove(name);
            return;
        }
        let value: Vec<Lit> = value
            .into_iter()
            .map(|l| Lit {
                var: Some(name.to_owned()),
                ..l
            })
            .collect();
        self.vars.insert(name.to_owned(), value);
    }

    fn explain(&mut self, lits: &[Lit]) {
        self.explained
            .extend(lits.iter().filter_map(|l| l.var.clone()));
    }

    fn write(&mut self, act: Act, lits: &[Lit], recursive: bool) {
        let told: Vec<&Lit> = lits.iter().filter(|l| !l.text.is_empty()).collect();
        self.blind |= told.is_empty();
        self.out.deletes_unknown |= told.is_empty() && act == Act::Delete;
        self.explain(lits);
        for lit in told {
            let mut target = Target::new(act, under(&self.folder, &lit.path()));
            target.recursive = recursive;
            self.out.targets.push(target);
        }
    }

    /// The act an open file is for, by its mode; `None` when it is only read.
    fn mode(&self, frame: &Frame, at: usize) -> Option<Act> {
        let field = |names: &[&str]| {
            frame
                .fields
                .iter()
                .find(|(n, _)| names.contains(&n.as_str()))
                .and_then(|(_, v)| v.first())
        };
        let flags = ["O_WRONLY", "O_RDWR", "O_CREAT", "O_APPEND", "O_TRUNC"];
        if frame.names.iter().any(|n| flags.contains(&n.as_str()))
            || self.language == Js
                && frame
                    .names
                    .iter()
                    .any(|n| matches!(n.as_str(), "write" | "append" | "create"))
        {
            return Some(Act::Write);
        }
        let said = field(&["mode", "flag", "flags"])
            .or_else(|| frame.args.get(at).and_then(|a| a.first()))?;
        let mode = said.text.trim_start_matches(':');
        if mode.contains('>') {
            return Some(if mode.contains(">>") {
                Act::Edit
            } else {
                Act::Write
            });
        }
        if mode.len() > 6 {
            return None;
        }
        match mode.chars().next()? {
            'w' => Some(Act::Write),
            'a' => Some(Act::Edit),
            'x' | 'c' => Some(Act::Make),
            _ if mode.contains('+') => Some(Act::Edit),
            _ => None,
        }
    }

    /// Ends the innermost bracket and gives its value to the one around it.
    fn close(&mut self) {
        self.end_part();
        let Some(frame) = self.frames.pop() else {
            return;
        };
        let value = match frame.open {
            '{' => {
                let parent = self.top();
                parent.fields.extend(frame.fields);
                parent.names.extend(frame.names);
                parent.pieces.push(Piece::Unknown);
                return;
            }
            'i' => Vec::new(),
            _ => match &frame.call {
                Some(call) => self.call(call, &frame),
                None => {
                    self.top().names.extend(frame.names.iter().cloned());
                    frame.args.concat()
                }
            },
        };
        if value.is_empty() {
            self.piece(Piece::Unknown);
        }
        for (i, lit) in value.into_iter().enumerate() {
            if i > 0 {
                self.piece(Piece::Sign(','));
            }
            self.piece(Piece::Value(lit));
        }
    }

    /// One call: what it writes, and the path it gives back.
    fn call(&mut self, call: &Call, frame: &Frame) -> Vec<Lit> {
        let all = || -> Vec<Lit> { frame.args.concat() };
        let nothing: Vec<Lit> = Vec::new();
        let arg = |i: usize| frame.args.get(i).unwrap_or(&nothing);
        let is_file = call.on.iter().any(|l| l.file);
        let mut role = Role::Unknown;
        if is_file {
            if call.name == "open" {
                self.explain(&call.on);
                if let Some(act) = self.mode(frame, 0) {
                    self.write(act, &call.on, false);
                }
                return Vec::new();
            }
            match method(&call.name) {
                Some((act, rest)) => {
                    if let Some(act) = act {
                        self.write(act, &call.on, call.name.contains("tree"));
                    }
                    role = rest;
                }
                None => {
                    self.explain(&call.on);
                    return Vec::new();
                }
            }
        } else if !call.on.is_empty() {
            // A method of a string: `'../out/{}'.format(name)`.
            return match call.name.as_str() {
                "format" => call
                    .on
                    .iter()
                    .map(|l| match l.text.split_once('{') {
                        Some((before, _)) => Lit {
                            text: before.to_owned(),
                            cut: true,
                            ..l.clone()
                        },
                        None => l.clone(),
                    })
                    .collect(),
                "join" | "split" | "includes" | "startsWith" | "startswith" => Vec::new(),
                "concat" => call.on.iter().cloned().chain(all()).collect(),
                _ => call.on.clone(),
            };
        }
        if role == Role::Unknown {
            let module = call.module.as_deref();
            let known = module.is_some_and(|m| {
                FILE_MODULES.contains(&m) || self.modules.iter().any(|own| own == m)
            });
            role = function(self.language, module, &call.name, known);
            if self.language == Python && call.name == "connect" && module == Some("sqlite3") {
                role = Role::Unknown;
            }
        }
        match role {
            Role::At(places) => {
                for (i, act) in places {
                    self.write(*act, arg(*i), false);
                }
                self.explain(&all());
                Vec::new()
            }
            Role::Links => {
                let (at, to) = if call.on.is_empty() {
                    (arg(1).to_vec(), arg(0))
                } else {
                    (call.on.clone(), arg(0))
                };
                let to = to.first().map(Lit::path).unwrap_or_default();
                let symbolic = call.name.contains("sym") || call.name.contains("_s");
                let start = if symbolic { Start::Link } else { Start::Here };
                let first = self.out.targets.len();
                self.write(Act::Make, &at, false);
                for target in &mut self.out.targets[first..] {
                    *target = Target::link(std::mem::take(&mut target.path), &to, start);
                }
                self.explain(&all());
                Vec::new()
            }
            Role::From(from, act) => {
                let lits: Vec<Lit> = frame.args.iter().skip(from).flatten().cloned().collect();
                self.write(act, &lits, false);
                Vec::new()
            }
            Role::Tree => {
                self.write(Act::Delete, &all(), true);
                Vec::new()
            }
            Role::Open(at) => {
                // Perl's two-argument form has the mode and the path in one string.
                if self.language == Perl
                    && frame.args.len() == at + 1
                    && let Some(said) = arg(at).first()
                {
                    let path = said.text.trim_start_matches(['+', '>', '<', ' ']);
                    if said.text.contains('>') {
                        let act = if said.text.contains(">>") {
                            Act::Edit
                        } else {
                            Act::Write
                        };
                        let lit = Lit {
                            text: path.to_owned(),
                            ..said.clone()
                        };
                        self.write(act, &[lit], false);
                    }
                    return Vec::new();
                }
                let (path, mode) = if self.language == Perl {
                    (at + 1, at)
                } else {
                    (at, at + 1)
                };
                self.explain(&all());
                if let Some(act) = self.mode(frame, mode) {
                    let lits = arg(path).to_vec();
                    self.write(act, &lits, false);
                }
                Vec::new()
            }
            Role::Reads => {
                self.explain(&all());
                Vec::new()
            }
            Role::Runs => {
                self.explain(&all());
                let words: Vec<String> = all().iter().map(Lit::path).collect();
                let folder = frame
                    .fields
                    .iter()
                    .find(|(n, _)| n == "cwd")
                    .and_then(|(_, v)| v.first());
                let folder = folder.map_or_else(|| self.folder.clone(), Lit::path);
                let command = match words.as_slice() {
                    [] => return Vec::new(),
                    [one] => one.clone(),
                    more => join_argv(more),
                };
                self.out.commands.push(if folder == "." {
                    command
                } else {
                    format!("cd {} && {command}", join_argv(&[folder]))
                });
                Vec::new()
            }
            Role::Folder => {
                if let Some(to) = arg(0).first() {
                    self.explain(arg(0));
                    self.folder = under(&self.folder, &to.path());
                }
                Vec::new()
            }
            Role::Join => {
                let mut value: Option<Lit> = call.on.first().cloned();
                for (i, part) in frame.args.iter().enumerate() {
                    match (&mut value, part.first()) {
                        (None, Some(first)) if i == 0 => value = Some(first.clone()),
                        (None, _) => return Vec::new(),
                        (Some(value), Some(more)) => value.add('/', more),
                        (Some(value), None) => {
                            value.add('/', &Lit::new(""));
                            value.cut = true;
                        }
                    }
                }
                let object = matches!(
                    call.name.as_str(),
                    "Path" | "PurePath" | "Pathname" | "path" | "joinpath" | "child"
                );
                value
                    .into_iter()
                    .map(|l| Lit {
                        file: l.file || object,
                        ..l
                    })
                    .collect()
            }
            Role::Same | Role::Unknown => {
                let file = call.name == "file" || call.module.as_deref() == Some("Pathname");
                let base = call.on.iter().cloned().chain(all());
                base.map(|l| Lit {
                    file: l.file || file,
                    ..l
                })
                .collect()
            }
        }
    }

    fn close_line_calls(&mut self) {
        while self.top().open == 'l' {
            self.close();
        }
    }

    fn close_bracket(&mut self, open: char) {
        self.close_line_calls();
        let same = |f: &Frame| f.open == open || open == '[' && f.open == 'i';
        if !self.frames.iter().skip(1).any(same) {
            return;
        }
        while let Some(last) = self.frames.last() {
            let found = same(last);
            self.close();
            if found {
                break;
            }
        }
    }

    fn read(&mut self, tokens: &[Token], ahead: usize) {
        let mut i = ahead;
        while i < tokens.len() {
            let next = tokens.get(i + 1);
            match &tokens[i] {
                Token::Line => {
                    let continued = matches!(next, Some(Token::Member));
                    if !continued {
                        self.close_line_calls();
                        if self.top().is_block() {
                            self.end_part();
                        }
                    }
                }
                Token::Text(lit) => self.piece(Piece::Value(lit.clone())),
                Token::Command(text) => {
                    self.out.commands.push(text.clone());
                    self.piece(Piece::Unknown);
                }
                Token::Other => self.piece(Piece::Unknown),
                Token::Member => {
                    if let Some(Token::Name(name)) = next {
                        i = self.name(tokens, i + 1, name, true);
                        continue;
                    }
                }
                Token::Name(name) => {
                    i = self.name(tokens, i, name, false);
                    continue;
                }
                Token::Sign(c) => self.sign(tokens, i, *c),
            }
            i += 1;
        }
        while self.frames.len() > 1 {
            self.close();
        }
        self.end_part();
    }

    fn sign(&mut self, tokens: &[Token], i: usize, c: char) {
        match c {
            '(' => self.frames.push(Frame {
                open: '(',
                ..Frame::default()
            }),
            '[' => {
                let index = i > 0
                    && matches!(
                        tokens[i - 1],
                        Token::Name(_) | Token::Text(_) | Token::Sign(')' | ']')
                    )
                    && !matches!(&tokens[i - 1], Token::Name(n) if matches!(n.as_str(), "in" | "of" | "return"));
                if index {
                    self.top().pieces.pop();
                }
                self.frames.push(Frame {
                    open: if index { 'i' } else { '[' },
                    ..Frame::default()
                });
            }
            '{' => self.frames.push(Frame {
                open: '{',
                ..Frame::default()
            }),
            ')' => self.close_bracket('('),
            ']' => self.close_bracket('['),
            '}' => self.close_bracket('{'),
            ',' => self.end_part(),
            ';' => {
                self.close_line_calls();
                self.end_part();
            }
            ':' if self.top().is_block() => self.end_part(),
            '+' | '.' | '/' => {
                // `+=` adds to a name; the rest of the statement stands alone.
                self.piece(Piece::Sign(c));
            }
            _ => self.piece(Piece::Sign(' ')),
        }
    }

    /// A name, with the names after it (`fs.promises.writeFile`), and the call it begins. `after`
    /// is `true` when a `.` stands before it. Returns the index to go on at.
    fn name(&mut self, tokens: &[Token], at: usize, name: &str, after: bool) -> usize {
        let mut chain = vec![name.to_owned()];
        let mut i = at + 1;
        while let (Some(Token::Member), Some(Token::Name(more))) =
            (tokens.get(i), tokens.get(i + 1))
        {
            chain.push(more.clone());
            i += 2;
        }
        let next = tokens.get(i);
        self.top().names.extend(chain.iter().cloned());
        if !after && chain.len() == 1 {
            match name {
                "const" | "let" | "var" | "my" | "our" | "local" | "new" | "await" | "return"
                | "async" | "function" | "def" | "yield" => return i,
                "in" | "of" | "if" | "unless" | "else" | "and" | "or" | "as" | "from" | "do"
                | "then" | "for" | "while" | "with" | "try" | "end" => {
                    if matches!(name, "if" | "unless" | "or" | "and" | "do") {
                        self.close_line_calls();
                    }
                    self.piece(Piece::Sign(' '));
                    return i;
                }
                _ => {}
            }
            let key = matches!(next, Some(Token::Sign('=')))
                || matches!(next, Some(Token::Sign(':')))
                    && self.language == Js
                    && self.top().open == '{'
                || matches!(next, Some(Token::Sign(':'))) && self.language == Ruby;
            if key {
                let frame = self.top();
                frame.pieces.clear();
                frame.key = Some(name.to_owned());
                return i + 1;
            }
        }
        // A property of a value: `Path('../a/b').parent`.
        let called = matches!(next, Some(Token::Sign('(')));
        let function = chain.pop().unwrap_or_default();
        let value = if after {
            self.value_before()
        } else if let Some(first) = chain.first().or(Some(&function)).filter(|_| {
            // A variable, or a method of one.
            chain.len() == 1 || chain.is_empty() && !called
        }) {
            self.vars.get(first).cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        if chain.is_empty() && !after && !called && !value.is_empty() {
            self.values(value);
            return i;
        }
        let module = chain.last().cloned();
        let bare = !called && self.takes_bare(&module, &function, next);
        if called || bare {
            let module = module.or_else(|| after.then(|| self.module_before(tokens, at)).flatten());
            self.frames.push(Frame {
                open: if called { '(' } else { 'l' },
                call: Some(Call {
                    name: function,
                    module,
                    on: value,
                }),
                ..Frame::default()
            });
            return if called { i + 1 } else { i };
        }
        if self.language == Js
            && function == "$"
            && let Some(Token::Text(text)) = next
        {
            self.out.commands.push(text.path());
            self.piece(Piece::Unknown);
            return i + 1;
        }
        if !value.is_empty() {
            match function.as_str() {
                "parent" | "dirname" => {
                    self.values(
                        value
                            .into_iter()
                            .map(|mut l| {
                                l.add('/', &Lit::new(".."));
                                l
                            })
                            .collect(),
                    );
                    return i;
                }
                // Methods without brackets (Ruby).
                _ if self.language == Ruby => {
                    let call = Call {
                        name: function,
                        module: None,
                        on: value,
                    };
                    let back = self.call(&call, &Frame::default());
                    self.values(back);
                    return i;
                }
                _ => {}
            }
        }
        self.piece(Piece::Unknown);
        i
    }

    fn values(&mut self, value: Vec<Lit>) {
        if value.is_empty() {
            self.piece(Piece::Unknown);
        }
        for (i, lit) in value.into_iter().enumerate() {
            if i > 0 {
                self.piece(Piece::Sign(','));
            }
            self.piece(Piece::Value(lit));
        }
    }

    /// Takes the value a `.` follows.
    fn value_before(&mut self) -> Vec<Lit> {
        let frame = self.top();
        match frame.pieces.pop() {
            Some(Piece::Value(lit)) => vec![lit],
            Some(other @ Piece::Sign(_)) => {
                frame.pieces.push(other);
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// The module a method is taken from when the module is itself a call: `require('fs').rm`.
    fn module_before(&self, tokens: &[Token], at: usize) -> Option<String> {
        let mut depth = 0;
        for j in (0..at.saturating_sub(1)).rev() {
            match &tokens[j] {
                Token::Sign(')' | ']') => depth += 1,
                Token::Sign('(' | '[') => {
                    depth -= 1;
                    if depth == 0 {
                        return match j.checked_sub(1).map(|k| &tokens[k]) {
                            Some(Token::Name(name)) => Some(name.clone()),
                            _ => Some("?".to_owned()),
                        };
                    }
                }
                Token::Name(name) if depth == 0 => return Some(name.clone()),
                _ if depth == 0 => break,
                _ => {}
            }
        }
        Some("?".to_owned())
    }

    /// Ruby, Perl and PHP call a function without brackets: `unlink "../out/x"`.
    fn takes_bare(&self, module: &Option<String>, name: &str, next: Option<&Token>) -> bool {
        if !matches!(self.language, Ruby | Perl | Php) || name.starts_with(['$', '@', '%']) {
            return false;
        }
        let begins = match next {
            Some(Token::Text(_) | Token::Name(_)) => true,
            Some(Token::Sign('[')) => self.language == Ruby,
            _ => false,
        };
        let module = module.as_deref();
        let known = module.is_some_and(|m| FILE_MODULES.contains(&m));
        begins
            && !matches!(
                function(self.language, module, name, known),
                Role::Same | Role::Unknown
            )
    }

    /// The names a program gave the modules that touch files.
    fn find_modules(&mut self, tokens: &[Token]) {
        const MODULES: &[&str] = &[
            "fs",
            "node:fs",
            "fs/promises",
            "node:fs/promises",
            "fs-extra",
            "child_process",
            "node:child_process",
        ];
        let is_module = |t: Option<&Token>| matches!(t, Some(Token::Text(l)) if MODULES.contains(&l.text.as_str()));
        for (i, token) in tokens.iter().enumerate() {
            let Token::Name(name) = token else {
                continue;
            };
            let word =
                |k: usize, w: &str| matches!(tokens.get(i + k), Some(Token::Name(n)) if n == w);
            let sign = |k: usize, c: char| tokens.get(i + k) == Some(&Token::Sign(c));
            let required = sign(1, '=')
                && (word(2, "require") && is_module(tokens.get(i + 4))
                    || word(2, "await") && word(3, "import") && is_module(tokens.get(i + 5)));
            let imported = word(1, "from") && is_module(tokens.get(i + 2));
            let renamed = i > 1
                && matches!(&tokens[i - 1], Token::Name(n) if n == "as")
                && matches!(&tokens[i - 2], Token::Name(n) if matches!(n.as_str(), "os" | "shutil"));
            if required || imported || renamed {
                self.modules.push(name.clone());
            }
        }
    }
}

/// Folders at the root of a system: a string that begins with another one is a route of a web
/// page or a pattern more often than a path.
const ROOTS: &[&str] = &[
    "bin",
    "boot",
    "data",
    "dev",
    "etc",
    "home",
    "lib",
    "media",
    "mnt",
    "opt",
    "private",
    "proc",
    "root",
    "run",
    "sbin",
    "srv",
    "sys",
    "tmp",
    "usr",
    "var",
    "Applications",
    "Library",
    "System",
    "Users",
    "Volumes",
];

/// Whether a string nothing explains reads as a path.
fn reads_as_path(text: &str) -> bool {
    if text.contains(['\n', '"', '\'', '<', '>', '|', '`', '(', ';'])
        || text.contains("://")
        || text.len() > 400
    {
        return false;
    }
    let unix = text.replace('\\', "/");
    if unix.starts_with("../") || unix == ".." || unix.starts_with("~/") || unix.starts_with('$') {
        return true;
    }
    if let Some(rest) = unix.strip_prefix('/') {
        let root = rest.split('/').next().unwrap_or("");
        // `/c/Users` is how Git Bash writes a drive.
        return ROOTS.contains(&root)
            || root.len() == 1 && root.starts_with(|c: char| c.is_ascii_alphabetic());
    }
    let b = unix.as_bytes();
    b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/'
        || unix.contains("/../")
        || unix.contains('/') && !unix.contains(' ')
}

/// What a program does to the files its text names. `given` are paths from outside its text: its
/// arguments and the variables set for it.
pub fn effects(program: &Program, given: &[String]) -> Effects {
    let tokens = tokens(program.language, &program.text);
    let mut reader = Reader {
        language: program.language,
        frames: Vec::new(),
        vars: HashMap::new(),
        explained: Vec::new(),
        modules: Vec::new(),
        folder: ".".to_owned(),
        loose: Vec::new(),
        blind: false,
        out: Effects::default(),
    };
    reader.find_modules(&tokens);
    // PHP and Perl files may begin with a line that is no statement.
    reader.read(&tokens, 0);
    let Reader {
        vars,
        explained,
        mut loose,
        blind,
        folder,
        mut out,
        ..
    } = reader;
    loose.extend(vars.into_values().flatten());
    let mut open: Vec<String> = loose
        .iter()
        .filter(|l| l.var.as_ref().is_none_or(|v| !explained.contains(v)))
        .map(Lit::path)
        .chain(program.args.iter().chain(given).cloned())
        .filter(|p| reads_as_path(p))
        .map(|p| under(&folder, &p))
        .collect();
    open.sort();
    open.dedup();
    if blind {
        out.targets
            .extend(open.drain(..).map(|p| Target::new(Act::Write, p)));
    }
    out.open = open;
    out
}
