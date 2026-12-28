//! The check commands of docs/extension.md section 5.4. The list is data, in this one place, and so
//! is the rule that says how a check ended (`check_result`).
//!
//! It also holds the check of Codex hook trust (section 19.4): Codex runs LEMON's hooks only
//! after the person trusts them, so a Codex session that began after Connect Codex, that LEMON sees
//! through its rollout or the daemon and that reports no hook event for 60 s after its first prompt
//! gets the session flag `hooksMissing`.
use super::{
    Journal,
    channels::rewrite,
    claude::command_of_git,
    covers::STORED,
    kept::Kept,
    model::Check,
    paths,
    rows::{self, NewEvent, add_event, keep_check, load_ep, next_seq, save_ep},
    summary::{Join, Part, command_summary, split},
    terminal::person_session,
};
use crate::{
    app::checks::{CheckEnd, OpenCheck},
    coderun::runners::{self, Last, Runs, Told},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

/// A command is a check when, after leading `cd <dir> &&` and environment assignments, it
/// starts with one of these.
pub const CHECKS: &[&str] = &[
    "npm test",
    "npm run test",
    "npm run lint",
    "npm run typecheck",
    "npm run build",
    "npx vitest",
    "npx jest",
    "npx playwright test",
    "npx cypress run",
    "npx tsc",
    "npx eslint",
    "pnpm test",
    "yarn test",
    "cargo test",
    "cargo clippy",
    "cargo build",
    "go test",
    "go vet",
    "pytest",
    "python -m pytest",
    "python3 -m pytest",
    "py -m pytest",
    "uv run pytest",
    "poetry run pytest",
    "ruff",
    "mypy",
    "dotnet test",
    "mvn test",
    "gradle test",
    "./gradlew test",
    "make test",
    "node --test",
    "node scripts/verify.mjs",
];

/// Skips one word, which may be quoted. Returns the rest after it.
pub(super) fn word(text: &str) -> &str {
    let mut chars = text.char_indices();
    match chars.next() {
        Some((_, quote @ ('"' | '\''))) => match text[1..].find(quote) {
            Some(end) => &text[end + 2..],
            None => "",
        },
        _ => text
            .find(char::is_whitespace)
            .map_or("", |end| &text[end..]),
    }
}

/// The command without leading `cd <dir> &&` and `NAME=value` words.
pub(super) fn core(command: &str) -> &str {
    let mut rest = command.trim_start();
    loop {
        if let Some(after) = rest
            .strip_prefix("cd ")
            .or_else(|| rest.strip_prefix("cd\t"))
        {
            let after = word(after.trim_start()).trim_start();
            if let Some(next) = after.strip_prefix("&&") {
                rest = next.trim_start();
                continue;
            }
            return rest;
        }
        let name = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(rest.len());
        let assignment =
            name > 0 && !rest.as_bytes()[0].is_ascii_digit() && rest[name..].starts_with('=');
        if assignment {
            // `A=$(git log -1)` too
            let value = &rest[name + 1..];
            rest = value[word_end(value)..].trim_start();
            continue;
        }
        return rest;
    }
}

pub fn is_check(command: &str) -> bool {
    held(command).is_some()
}

/// The check a command starts with.
fn prefix(command: &str) -> Option<&'static str> {
    let core = core(command);
    let is_first = |prefix: &&&str| {
        core.strip_prefix(**prefix).is_some_and(|rest| {
            rest.chars()
                .next()
                .is_none_or(|c| !(c.is_alphanumeric() || c == '_'))
        })
    };
    CHECKS.iter().find(is_first).copied()
}

/// A program with nothing before its name, of PowerShell too: `if ($?) { npm run lint }`.
fn named(program: &str) -> &str {
    const BEFORE: &[&str] = &["!", "($?)", "do", "else", "if", "npx", "then", "while", "{"];
    let mut text = core(program);
    while prefix(text).is_none() {
        let mut before = BEFORE.iter();
        let rest =
            before.find_map(|word| text.strip_prefix(word)?.strip_prefix(char::is_whitespace));
        match rest {
            Some(rest) => text = core(rest),
            None => break,
        }
    }
    text
}

fn starts(command: &str) -> bool {
    prefix(command).is_some()
}

fn is_test(check: &str) -> bool {
    check.contains("test") || check.contains("jest") || check.contains("cypress")
}

fn runs_tests(part: &Part) -> bool {
    prefix(&part.text).is_some_and(is_test)
}

/// Whether a check is a script of the project and not the runner itself.
fn is_script(check: &str) -> bool {
    const SCRIPTS: &[&str] = &["gradle", "./gradlew", "make", "mvn", "npm", "pnpm", "yarn"];
    let name = core(check).split_whitespace().next().unwrap_or("");
    SCRIPTS.contains(&name) || core(check).starts_with("node scripts/")
}

/// A program of a command as its shell reads it.
struct Program<'a> {
    /// Its name and what it is given, without the redirections.
    words: Vec<&'a str>,
    moves: Vec<Move<'a>>,
    /// `xargs` gives it more than what stands there.
    is_given: bool,
}

/// A redirection from or to a file: of what a program prints (`1`, or `&` with its errors), of its
/// errors (`2`), or of what it reads (`<`).
struct Move<'a> {
    stream: char,
    adds: bool,
    file: &'a str,
}

/// Where the first word of `text` ends: at a space or a redirection that stands outside of quotes and
/// parentheses.
fn word_end(text: &str) -> usize {
    let (mut quote, mut depth) = (None, 0_usize);
    let mut rest = text.char_indices().peekable();
    while let Some((at, c)) = rest.next() {
        let next = rest.peek().map(|(_, next)| *next);
        match (quote, c) {
            (None | Some('"' | '`'), '\\') => {
                rest.next();
            }
            (Some(open), _) => quote = Some(open).filter(|open| *open != c),
            (None, '"' | '\'' | '`') => quote = Some(c),
            (None, '(') => depth += 1,
            (None, ')') => depth = depth.saturating_sub(1),
            (None, '<' | '>') if depth == 0 && next != Some('(') => return at,
            (None, _) if depth == 0 && c.is_whitespace() => return at,
            _ => {}
        }
    }
    text.len()
}

fn unquoted(word: &str) -> &str {
    word.trim_matches(['"', '\''])
}

/// A file by its name, wherever it is written with quotes or from its folder.
fn file_named(word: &str) -> &str {
    let name = unquoted(word);
    name.strip_prefix("./").unwrap_or(name)
}

impl<'a> Program<'a> {
    fn of(text: &'a str) -> Self {
        let named = named(text);
        let given = named.strip_prefix("xargs ").map(|rest| {
            let is_option =
                |word: &str| word.starts_with(['-', '{']) || word.parse::<i64>().is_ok();
            let mut rest = rest.trim_start();
            while !rest.is_empty() && is_option(&rest[..word_end(rest)]) {
                rest = rest[word_end(rest)..].trim_start();
            }
            rest
        });
        let mut one = Self {
            words: Vec::new(),
            moves: Vec::new(),
            is_given: given.is_some(),
        };
        let mut rest = given.unwrap_or(named);
        while let Some(first) = rest.chars().next() {
            let (stream, sign) = match rest.find(['<', '>']) {
                Some(0) if first == '<' => ('<', rest),
                Some(0) => ('1', rest),
                Some(1) if first.is_ascii_digit() => (first, &rest[1..]),
                Some(1) if matches!(first, '&' | '*') => ('&', &rest[1..]),
                _ => (' ', ""),
            };
            let after = sign.trim_start_matches(['<', '>']);
            if after.len() == sign.len() || after.starts_with('(') {
                let end = word_end(rest).max(first.len_utf8());
                one.words.push(&rest[..end]);
                rest = rest[end..].trim_start();
                continue;
            }
            // `2>&1` joins two streams, and what stands behind `<<` is no file.
            let to = after.trim_start_matches(['|', '&']).trim_start();
            let joins =
                after.starts_with('&') && to.starts_with(|c: char| c.is_ascii_digit() || c == '-');
            let (file, more) = to.split_at(word_end(to));
            if !joins && !sign.starts_with("<<") {
                one.moves.push(Move {
                    stream: if after.starts_with('&') { '&' } else { stream },
                    adds: sign.starts_with(">>"),
                    file: file_named(file),
                });
            }
            rest = more.trim_start();
        }
        one
    }

    fn name(&self) -> &'a str {
        self.words.first().copied().unwrap_or("")
    }

    /// Whether what it prints goes into a file.
    fn is_hidden(&self) -> bool {
        const SHOWN: &[&str] = &["/dev/stderr", "/dev/stdout", "/dev/tty"];
        let is_out = |one: &Move| matches!(one.stream, '1' | '&') && !SHOWN.contains(&one.file);
        self.moves.iter().any(is_out)
    }

    /// The files that it writes anew: `a.log` of `npm test > a.log 2>&1` and of `tee a.log`. One that it
    /// adds to holds more than that.
    fn writes(&self) -> Vec<&'a str> {
        let is_new = |one: &&Move| one.stream != '<' && !one.adds;
        let mut files: Vec<&str> = self
            .moves
            .iter()
            .filter(is_new)
            .map(|one| one.file)
            .collect();
        if self.name() == "tee" && !self.words.iter().any(|w| matches!(*w, "-a" | "--append")) {
            let given = self.words[1..].iter().filter(|word| !word.starts_with('-'));
            files.extend(given.map(|word| file_named(word)));
        }
        files
    }

    /// The files whose lines it shows as they are.
    fn shows(&self) -> Vec<&'a str> {
        if self.marks() {
            return Vec::new();
        }
        self.reads()
    }

    /// Whether it searches files and puts something before each line that it finds, or only counts them: the
    /// name of the file, or a number.
    fn marks(&self) -> bool {
        let name = self.name();
        let is_rg = name == "rg";
        if name == "git" {
            return command_of_git(&self.words.join(" ")) == Some("grep");
        }
        if !is_rg && !name.ends_with("grep") {
            return false;
        }
        // Behind `e` stands what it looks for.
        let short: Vec<&str> = self.words[1..]
            .iter()
            .filter(|word| word.starts_with('-') && !word.starts_with("--"))
            .map(|word| word.split_once('e').map_or(*word, |(flags, _)| flags))
            .collect();
        let has = |letters: &[char], long: &[&str]| {
            short.iter().any(|word| word.contains(letters))
                || self.words.iter().any(|word| long.contains(word))
        };
        const COUNTS: &[&str] = &[
            "--line-number",
            "--count",
            "--files-with-matches",
            "--quiet",
        ];
        let is_marked = has(&['n', 'c', 'l', 'L', 'q'], COUNTS);
        // The name of the file stands there when there can be more than one, and not when it is not wanted.
        let is_bare = has(&[if is_rg { 'I' } else { 'h' }], &["--no-filename"]);
        let files = self.behind_its_script();
        let is_folder = |file: &&str| {
            let last = file.rsplit('/').next().unwrap_or("");
            !last.trim_start_matches('.').contains('.')
        };
        // Without a file it looks through the folder, or through what it is handed.
        let is_handed = self.is_given || self.moves.iter().any(|one| one.stream == '<');
        let is_folder = files.iter().all(is_folder) && !(files.is_empty() && is_handed);
        let is_deep = is_rg || has(&['r', 'R'], &["--recursive"]);
        let is_path = |file: &&&str| file.contains(['.', '/']);
        let is_many = files.iter().filter(is_path).count() > 1 || is_folder && is_deep;
        let is_named = has(&['H'], &["--with-filename"]);
        is_marked || !is_bare && (is_many || is_named)
    }

    /// What stands behind the options, for a program that is given a script or a pattern before its files:
    /// without that.
    fn behind_its_script(&self) -> Vec<&'a str> {
        /// The options whose value is the next word.
        const SHORT: &[(&str, &str)] = &[
            ("awk", "Ffv"),
            ("jq", "fL"),
            ("rg", "ABCEMTefgjmrt"),
            ("sed", "efl"),
            ("grep", "ABCDdefm"),
        ];
        const LONG: &[&str] = &[
            "--after-context",
            "--before-context",
            "--color",
            "--context",
            "--exclude",
            "--exclude-dir",
            "--expression",
            "--file",
            "--glob",
            "--include",
            "--max-count",
            "--regexp",
            "--type",
        ];
        const SCRIPTS: &[&str] = &["--expression", "--file", "--regexp"];
        let of = SHORT.iter().find(|(name, _)| self.name().ends_with(name));
        let takes = of.map_or("", |(_, letters)| letters);
        let (mut files, mut has_script, mut is_value) = (Vec::new(), false, false);
        for word in self.words.iter().skip(1) {
            if std::mem::take(&mut is_value) {
                continue;
            }
            if let Some(name) = word.strip_prefix("--").map(|_| word.split('=').next()) {
                is_value = LONG.contains(word);
                has_script |= name.is_some_and(|name| SCRIPTS.contains(&name));
            } else if let Some(flags) = word.strip_prefix('-').filter(|flags| !flags.is_empty()) {
                // `-A3` has its value in the same word.
                let at = flags.find(|c| takes.contains(c));
                is_value = at.is_some_and(|at| at + 1 == flags.len());
                has_script |= at.is_some_and(|at| flags[at..].starts_with(['e', 'f']));
            } else {
                files.push(file_named(word));
            }
        }
        if !has_script && !files.is_empty() {
            files.remove(0);
        }
        files
    }

    /// The files that it reads and shows, but none of code by its name: they can hold what an earlier run
    /// printed.
    fn reads(&self) -> Vec<&'a str> {
        const ALL: &[&str] = &[
            "Get-Content",
            "bat",
            "cat",
            "cut",
            "diff",
            // `while read line; do echo "$line"; done < a.log`
            "done",
            "head",
            "less",
            "more",
            "nl",
            "sort",
            "tac",
            "tail",
            "uniq",
        ];
        /// What they do with it stands before the file.
        const WITH_A_SCRIPT: &[&str] = &["awk", "egrep", "fgrep", "grep", "jq", "rg", "sed"];
        const CODE: &[&str] = &[
            "bash", "c", "cc", "cfg", "cjs", "cpp", "cs", "css", "cts", "go", "gradle", "h", "hpp",
            "html", "ini", "java", "js", "json", "jsonc", "jsx", "kt", "lock", "mjs", "mts", "php",
            "proto", "ps1", "py", "pyi", "rb", "rs", "scss", "sh", "sql", "svelte", "svg", "swift",
            "toml", "ts", "tsx", "vue", "xml", "yaml", "yml",
        ];
        /// A file that nobody knows.
        const ANY: &str = "?";
        let is_code = |file: &&str| {
            let end = file.rsplit_once('.');
            end.is_some_and(|(_, end)| CODE.contains(&end))
        };
        let is_known = |name: &str| ALL.contains(&name) || WITH_A_SCRIPT.contains(&name);
        // A script that stands in the command, or a difference, has the name of a log in it.
        let names_a_log = |word: &&str| {
            [".log", ".out", ".tap", ".txt"]
                .iter()
                .any(|end| word.contains(end))
        };
        let Some((name, given)) = self.words.split_first() else {
            return Vec::new();
        };
        match *name {
            "find" => {
                let run = given.iter().position(|word| word.starts_with("-exec"));
                let run = run.and_then(|at| given.get(at + 1));
                let is_shown = run.is_some_and(|run| is_known(run) || may_test(run));
                return is_shown.then_some(ANY).into_iter().collect();
            }
            // `git show main:a.log`, `git diff a.log`
            "git" => {
                let all = self.words.join(" ");
                let is_old = |word: &&str| word.contains(':') && !is_code(word);
                let is_shown = match command_of_git(&all) {
                    Some("cat-file" | "show") => {
                        given.iter().any(|word| is_old(word) || names_a_log(word))
                    }
                    Some("diff" | "log" | "stash") => given.iter().any(names_a_log),
                    _ => false,
                };
                return is_shown.then_some(ANY).into_iter().collect();
            }
            "node" | "python" | "python3" | "tsx" => {
                let is_shown = given.iter().any(names_a_log);
                return is_shown.then_some(ANY).into_iter().collect();
            }
            name if !is_known(name) => return Vec::new(),
            // It writes them.
            "sed" if given.iter().any(|word| word.starts_with("-i")) => return Vec::new(),
            _ => {}
        }
        let mut files: Vec<&str> = match WITH_A_SCRIPT.contains(name) {
            true => self.behind_its_script(),
            false => {
                let is_file =
                    |word: &&&str| !word.starts_with('-') && unquoted(word).parse::<i64>().is_err();
                given
                    .iter()
                    .filter(is_file)
                    .map(|word| file_named(word))
                    .collect()
            }
        };
        files.extend(
            self.moves
                .iter()
                .filter(|one| one.stream == '<')
                .map(|one| one.file),
        );
        if self.is_given {
            files.push(ANY);
        }
        files.retain(|file| !is_code(file));
        files
    }
}

/// The programs of a part, each with what the one before it prints.
fn programs(part: &str) -> Vec<Part> {
    split(part, true)
}

/// The commands in `$(…)` and in backticks: what they print stands in their place.
fn inner(text: &str) -> Vec<&str> {
    let (mut found, mut rest) = (Vec::new(), text);
    while let Some(at) = rest.find(['$', '`', '\'']) {
        let here = &rest[at..];
        // Nothing is run in single quotes.
        let (begin, end) = match here.as_bytes() {
            [b'\'', ..] if !rest[..at].contains('"') => {
                (0, here[1..].find('\'').map_or(here.len(), |end| end + 2))
            }
            [b'`', ..] => (1, here[1..].find('`').map_or(here.len(), |end| end + 1)),
            [b'$', b'(', ..] => {
                let mut depth = 0_usize;
                let end = here.char_indices().skip(1).find(|(_, c)| {
                    match c {
                        '(' => depth += 1,
                        ')' => depth -= 1,
                        _ => {}
                    }
                    depth == 0
                });
                (2, end.map_or(here.len(), |(end, _)| end))
            }
            _ => (0, 1),
        };
        if begin > 0 && begin <= end {
            found.push(&here[begin..end]);
        }
        rest = here.get(end.max(1)..).map_or("", |rest| match begin {
            0 => rest,
            _ => rest.get(1..).unwrap_or(""),
        });
    }
    found
}

/// The commands whose output a program prints as its own: `echo "$(tail -1 a.log)"`.
fn printed(program: &str) -> Vec<&str> {
    match Program::of(program).name() {
        "cat" | "echo" | "printf" | "Write-Host" | "Write-Output" => inner(program),
        _ => Vec::new(),
    }
}

/// Whether a part of a command can print the summary of tests that it runs.
fn tests(part: &str) -> bool {
    programs(part).iter().any(|one| {
        let inside = printed(&one.text);
        may_test(&one.text)
            || inside
                .iter()
                .any(|line| split(line, false).iter().any(|part| tests(&part.text)))
    })
}

/// Whether a part shows lines of files with something before each. Without a file it looks through all in the
/// folder.
fn finds(part: &str) -> bool {
    programs(part).iter().enumerate().any(|(at, one)| {
        let one = Program::of(&one.text);
        one.marks() && (at == 0 || !one.reads().is_empty())
    })
}

/// The files that a part shows, as `Program::shows` says.
fn shown_files(part: &str) -> Vec<String> {
    let mut files = Vec::new();
    for one in programs(part) {
        files.extend(
            Program::of(&one.text)
                .shows()
                .into_iter()
                .map(str::to_owned),
        );
        for line in printed(&one.text) {
            let parts = split(line, false);
            files.extend(parts.iter().flat_map(|part| shown_files(&part.text)));
        }
    }
    files
}

/// Whether what a part prints goes into a file.
fn is_hidden(part: &str) -> bool {
    let programs = programs(part);
    programs
        .iter()
        .any(|one| Program::of(&one.text).is_hidden())
}

/// How many of the last lines of a file a part shows. Nothing where it chooses lines otherwise.
fn lines_shown(part: &str) -> Option<usize> {
    let mut shown = usize::MAX;
    for (at, one) in programs(part).iter().enumerate() {
        let one = Program::of(&one.text);
        let words: Vec<&str> = match at {
            0 => one
                .words
                .iter()
                .filter(|word| !one.shows().contains(&file_named(word)))
                .copied()
                .collect(),
            _ => one.words.clone(),
        };
        shown = shown.min(match words[..] {
            ["cat" | "bat" | "tee" | "Get-Content"] => usize::MAX,
            ["Get-Content", "-Tail" | "-Last", count] => count.parse().ok()?,
            _ => lines("tail", &words.join(" "))?,
        });
    }
    Some(shown)
}

/// A file that a part of the command wrote anew: what it holds is no earlier run.
struct Own {
    file: String,
    /// The part whose tests it is of.
    of: Option<usize>,
}

/// Whether a part runs on while the shell goes on: a lone `&` outside of quotes.
fn is_left_behind(part: &str) -> bool {
    is_left_behind_on(part, cfg!(windows))
}

/// PowerShell and `cmd.exe` read a backslash as any other letter, and nobody says which shell a command
/// was for. What only they take for its end counts there too: `pytest ".\tests\"; git status`.
fn is_left_behind_on(part: &str, windows: bool) -> bool {
    let (is_left, ends) = ends_in(part, true);
    is_left || windows && ends_in(part, false) != (false, ends)
}

/// Whether a lone `&` stands outside of quotes, and how many letters that end a program do.
fn ends_in(part: &str, escapes: bool) -> (bool, usize) {
    let (mut quote, mut before, mut is_left, mut ends) = (None, ' ', false, 0);
    let mut rest = part.chars().peekable();
    while let Some(c) = rest.next() {
        match (quote, c) {
            // `'it'\''s here & there'`
            (None | Some('"'), '\\') if escapes => {
                rest.next();
            }
            (None, '"' | '\'') => quote = Some(c),
            (Some(open), _) if open == c => quote = None,
            (None, ';' | '|' | '\n' | '\r') => ends += 1,
            (None, '&') => {
                let next = rest.peek().copied();
                is_left |=
                    !matches!(before, '>' | '<' | '|' | '&') && !matches!(next, Some('>' | '&'));
                ends += 1;
            }
            _ => {}
        }
        before = c;
    }
    (is_left, ends)
}

/// Whether all that a check prints is shown: nothing takes its output that lets only a part of it
/// through. The lines in which cargo counts its tests can be all that is asked for.
fn is_uncut(part: &str) -> bool {
    let programs = programs(part);
    let has_all = |text: &str| {
        // `grep "test result: ok"` leaves out the ones that failed.
        const WHOLE: &[&str] = &[
            "test result",
            "test result:",
            "^test result",
            "^test result:",
        ];
        let is_whole = |one: &str| WHOLE.contains(&one.trim_matches(['\\', '(', ')', ' ']));
        let words = Program::of(text).words;
        let is_other = words.iter().any(|word| {
            word.starts_with("--invert")
                || word.starts_with("--max")
                || word.starts_with('-')
                    && !word.starts_with("--")
                    && word.contains(['v', 'm', 'c'])
        });
        let is_asked =
            |word: &&str| !word.starts_with('-') && unquoted(word).split('|').any(is_whole);
        words.iter().any(is_asked) && !is_other
    };
    programs.iter().enumerate().all(|(at, one)| {
        let text = &one.text;
        !Program::of(text).is_hidden()
            && (at == 0
                || match text.split_whitespace().next().unwrap_or("") {
                    "cat" | "tee" => true,
                    "grep" | "rg" => has_all(text),
                    _ => false,
                })
    })
}

/// How many tests of a check that LEMON runs itself passed and failed. `runs` has all that the command
/// printed, `text` the end of that. A filter of its own lets the numbers of a single run through.
pub(crate) fn tests_of(command: &str, text: &str, runs: &Runs) -> Counts {
    let parts = split(command, false);
    let shown = shown_by(&parts);
    let is_all = parts.iter().all(|part| {
        part.join != Join::Or && is_uncut(&part.text) && shown_files(&part.text).is_empty()
    });
    let is_one = shown.runs.len() == 1
        && is_seen(&parts, &shown.logs, shown.runs[0])
        && !shown.reads
        && shows_every_run(command, text);
    match runs.count {
        0 if is_one && !shown.finds => {
            runners::other_counts(text, is_all && text.chars().count() < KEPT)
        }
        1 if is_one && !runs.is_cargo && !runs.needs_lines => runs.all,
        _ => runs.all.filter(|_| is_all),
    }
}

/// Whether a part of a command does only what prints nothing where it goes well, or nothing but names.
fn is_quiet(part: &str) -> bool {
    const QUIET: &[&str] = &[
        "cd", "chmod", "cp", "export", "ls", "mkdir", "mv", "rm", "rmdir", "touch",
    ];
    let programs = programs(part);
    let is_known = |one: &Part| QUIET.contains(&Program::of(&one.text).name());
    programs.len() == 1 && programs.iter().all(is_known)
}

/// Whether a part of a command can print the summary of a runner. Every program can that is not known
/// for something else.
fn may_test(program: &str) -> bool {
    /// What agents call beside their checks.
    const OTHERS: &[&str] = &[
        "[", "awk", "cat", "cd", "chmod", "cp", "cut", "date", "df", "diff", "done", "du", "echo",
        "exit", "export", "fi", "find", "for", "git", "grep", "head", "jq", "kill", "ls", "mkdir",
        "mv", "pgrep", "pkill", "prettier", "printf", "ps", "pwd", "rg", "rm", "rmdir", "rustfmt",
        "sed", "set", "sleep", "sort", "source", "stat", "tail", "test", "touch", "true", "tsc",
        "unset", "uptime", "wc", "which", "}",
    ];
    let text = named(program);
    if let Some(check) = prefix(text) {
        return is_test(check) || check.starts_with("node ");
    }
    let given = Program::of(text);
    if given.is_given && !given.words.is_empty() {
        return may_test(&given.words.join(" "));
    }
    let mut words = text.split_whitespace();
    let Some(name) = words.next() else {
        return false;
    };
    let next = words.next().unwrap_or("");
    match name {
        // A file that they run is named for what it does.
        "node" | "python" | "python3" | "tsx" => {
            let text = text.to_lowercase();
            let names = ["test", "spec", "e2e", "check", "verify", "ci."];
            names.iter().any(|name| text.contains(name))
        }
        "npm" => !matches!(next, "ci" | "i" | "install" | "start"),
        "cargo" => !matches!(next, "check" | "fmt" | "run"),
        // `Get-Content`, `Set-Location`
        _ if name.starts_with(|c: char| c.is_ascii_uppercase()) && name.contains('-') => {
            name.starts_with("Invoke-") || name.starts_with("Start-")
        }
        _ => !OTHERS.contains(&name),
    }
}

/// The check in a command, and what the end of the whole command says of it: an agent writes a file and
/// runs the tests in one command, or runs them and makes the commit.
struct Held<'a> {
    before: &'a str,
    /// The check alone: of the last statement that holds one, from its first check to its last, with the
    /// `cd <dir> &&` in front of it.
    check: &'a str,
    /// Only one check stands there.
    one: bool,
    /// The last one is a script, which can do more than run tests.
    is_script: bool,
    /// The last one runs tests: its runner says at its end how many passed.
    tests: bool,
    /// Tests run in a statement before it.
    earlier: bool,
    /// How many parts of the check, and how many others, can print the summary of a runner.
    inside: usize,
    others: usize,
    /// All from the first of these parts to the last, with the check.
    all: &'a str,
    from: usize,
    to: usize,
    /// Each of them runs only when the one before it passed, and none when another one failed.
    is_chain: bool,
    is_and: bool,
    /// All that they print is shown.
    is_uncut: bool,
    /// Another part shows a file, which can hold the summary of an earlier run.
    reads: bool,
    /// Or lines of files, with something before each.
    finds: bool,
    /// What one of all these parts prints is seen. Otherwise no summary in the output is one of theirs.
    is_seen: bool,
    /// How often the output can have what the last check prints: from the check, and from a log that it
    /// wrote and that a later part shows.
    views: usize,
    /// A log that the command wrote is shown.
    is_logged: bool,
    /// Only chosen lines of its log are shown.
    is_chosen: bool,
    /// What it says of errors goes elsewhere.
    is_mute: bool,
    /// How many of the last lines of what the check prints are shown: all without a `tail` behind it.
    shown: usize,
    /// Nothing is printed behind them.
    closes: bool,
    /// What runs behind the check has no words that can be taken for those of a build or a linter.
    is_quiet: bool,
    /// When the command ends with 0, the check passed. With `piped` a filter said so, not the check.
    passes: bool,
    piped: bool,
    /// When the command ends with anything else, the check failed.
    fails: bool,
    /// Nothing runs after it.
    last: bool,
    /// `git` runs after it, once it has passed, and nothing ran before it that can end the command.
    git: bool,
    /// The parts of the command, how many of them are there to their end, and which ones the check is.
    parts: Vec<Part>,
    known: usize,
    first: usize,
    at: usize,
    /// The parts that can print the summary of a runner.
    runs: Vec<usize>,
    /// What the command prints with an `echo`, without the exit codes.
    words: Vec<String>,
    /// Nothing else can have ended its statement up to it, and it ran for certain when that went well.
    begins: bool,
    is_sure: bool,
}

impl Held<'_> {
    /// Whether a summary in the output can only be the one of the check.
    fn is_alone(&self) -> bool {
        self.others == 0 && !self.reads
    }

    /// Whether the log that is shown can be the one of an earlier run: the folder of the check was not
    /// found, so it did not run.
    fn is_stale(&self, told: &Told) -> bool {
        self.is_logged && told.strayed
    }

    /// Whether the output ends with the summary of the check: its tests run last, and all of what they
    /// print is shown, or the last lines. Of a run that failed so many of them hold what failed, or the
    /// numbers.
    fn is_at_the_end(&self, told: &Told) -> bool {
        const ENOUGH: usize = 5;
        let is_shown = self.shown == usize::MAX && told.closed;
        let is_enough = is_shown || self.shown >= ENOUGH && told.ends;
        self.tests && self.closes && is_enough && !self.is_stale(told)
    }

    /// The output without the words that an `echo` of the command prints: they say nothing of a runner. Each
    /// `echo` prints them once, behind what ran before it. That something stands there stays known, and the
    /// length of the output, which says whether it is all there.
    fn heard(&self, output: &str) -> String {
        let hidden = |c: char| if c.is_whitespace() { c } else { 'x' };
        let mut lines: Vec<Cow<str>> = output.split('\n').map(Cow::from).collect();
        for words in &self.words {
            if let Some(line) = lines.iter_mut().rfind(|line| line.trim() == words) {
                *line = line.chars().map(hidden).collect();
            }
        }
        lines.join("\n")
    }

    /// Whether the check ran for certain, whatever the command ended with: nothing stands before it in its
    /// statement. Otherwise the last summary can be the one of tests that ran before that statement.
    fn has_run(&self) -> bool {
        self.begins && self.one
    }

    /// Whether there is one summary of tests that the output can have, and it is the one of the check.
    fn is_only(&self, told: &Told) -> bool {
        self.inside == 1 && self.is_alone() && !self.is_stale(told)
    }

    /// Whether the summary of a pass in the output is the one of the check, and the last thing that it says.
    /// What another step of its script says stands behind it, and can be what went wrong: nobody can tell
    /// such a line from what a later part of the command prints. A runner has no such step.
    fn is_own(&self, told: &Told) -> bool {
        let is_last = told.closed || !self.closes && !self.is_script;
        let has_run = self.passes || self.has_run();
        self.is_only(told) && is_last || has_run && self.is_at_the_end(told)
    }

    /// The exit codes that the command itself prints. A file that it shows can hold such a line of an earlier
    /// run, which counts for its own where that one is not there.
    fn codes(&self, output: &str, told: &Told) -> Vec<(usize, i64)> {
        let is_block = |part: &Part| {
            let first = part.text.split_whitespace().next().unwrap_or("");
            matches!(
                first,
                "if" | "for" | "while" | "until" | "case" | "{" | "function"
            )
        };
        if self.reads && (told.cut || self.parts.iter().any(is_block)) {
            return Vec::new();
        }
        codes(&self.parts[..self.known], output, told.cut)
    }

    /// How the check ended by the exit code that the command itself prints right behind it.
    fn coded(&self, codes: &[(usize, i64)]) -> Option<CheckResult> {
        match codes.iter().find(|(at, _)| *at == self.at)?.1 {
            0 => self.is_sure.then_some(CheckResult::Passed),
            // What stands before it in its statement can have failed too.
            _ if self.begins => Some(CheckResult::Failed),
            _ => Some(CheckResult::Untold),
        }
    }

    /// Whether tests beside the check can be the ones that failed.
    fn is_of_others(&self, told: &Told, codes: &[(usize, i64)]) -> bool {
        let has_passed =
            |run: &&usize| !(self.first..=self.at).contains(*run) && codes.contains(&(**run, 0));
        let is_own = self.is_own_failure(told) || self.coded(codes) == Some(CheckResult::Failed);
        self.runs.iter().filter(has_passed).count() < self.others
            && (!is_own || told.runs.earlier_failed)
    }

    /// Whether a failure that the output counts is the one of the check.
    fn is_own_failure(&self, told: &Told) -> bool {
        self.is_chain && self.is_seen && self.is_alone() && !self.is_stale(told)
            || self.has_run() && self.is_at_the_end(told) && told.runs.last_failed
    }

    /// Whether no line of the check is missing in the output but those before the ones that are shown.
    fn shows_end(&self, output: &str) -> bool {
        !self.is_chosen && shows_end(self.check, output)
    }

    /// How many tests passed and failed in `parts` that can print a summary: the sum of all of them, when
    /// the output holds them all. cargo prints one for each of its programs, other runners one for a run.
    fn numbers(&self, told: &Told, output: &str, parts: usize) -> Counts {
        let runs = &told.runs;
        let is_whole = self.is_uncut && !told.cut;
        // A chain ends with the first part that fails.
        let is_all = runs.count >= parts || told.failed && self.is_and;
        let is_again = runs.count > 1 && self.views > 1;
        let known = match runs.count {
            _ if self.is_stale(told) || !self.is_seen => None,
            0 if parts < 2 && !self.finds => runners::other_counts(output, is_whole),
            0 => None,
            _ if is_again => runs.last.filter(|_| {
                let is_one = parts < 2 && runs.is_same && runs.count == self.views;
                is_one && (is_whole || !runs.is_cargo)
            }),
            1 if parts < 2 && (!runs.is_cargo || names_a_target(self.all)) => {
                runs.all.filter(|_| shows_every_run(self.all, output))
            }
            _ => runs.all.filter(|_| is_whole && is_all),
        };
        // The line that says so has to be one of its own.
        let is_its = !(1..told.lead).contains(&self.shown);
        let is_plain = !runs.needs_lines || self.is_uncut || self.shows_end(output) && is_its;
        known.filter(|_| is_plain)
    }
}

/// How many tests passed and failed, as far as it is known.
type Counts = Option<(i64, i64)>;

/// What the parts of a command can put into its output.
#[derive(Default)]
struct Shown {
    /// The parts that can print the summary of tests that they run.
    runs: Vec<usize>,
    /// Those that show what such a part wrote into a file, each with that part.
    logs: Vec<(usize, usize)>,
    /// One shows another file: it can hold the summary of an earlier run.
    reads: bool,
    /// One shows lines of files with something before each.
    finds: bool,
}

fn shown_by(parts: &[Part]) -> Shown {
    let mut shown = Shown::default();
    let mut written: Vec<Own> = Vec::new();
    // Whether a part ran, whatever became of those before it. A `cd` that found no folder says so.
    let ran = |at: usize| {
        let is_sure = |i: &usize| parts[*i].join == Join::Next || *i == 0;
        let begin = (0..=at).rev().find(is_sure).unwrap_or(0);
        (begin..at).all(|i| {
            let is_told = enters(&parts[i]) && !is_mute(&parts[i].text);
            parts[i + 1].join == Join::And && (is_told || only_sets(&parts[i]))
        })
    };
    for (at, part) in parts.iter().enumerate() {
        let is_test = tests(&part.text);
        if enters(part) {
            written.retain(|own| own.file.starts_with(['/', '~', '$']) || own.file.contains(':'));
        }
        let files = shown_files(&part.text);
        let own = |file: &String| written.iter().find(|own| own.file == *file);
        let is_other = files.iter().any(|file| own(file).is_none());
        let log = files.iter().find_map(|file| own(file)?.of);
        if is_test {
            shown.runs.push(at);
        } else if !is_hidden(&part.text) {
            shown.reads |= is_other;
            shown.finds |= finds(&part.text);
            shown
                .logs
                .extend(log.filter(|_| !is_other).map(|of| (at, of)));
        }
        let programs = programs(&part.text);
        let new: Vec<&str> = programs
            .iter()
            .flat_map(|one| Program::of(&one.text).writes())
            .collect();
        written.retain(|own| !new.contains(&own.file.as_str()));
        if ran(at) && (is_test || !is_other) {
            let of = if is_test { Some(at) } else { log };
            written.extend(new.iter().map(|file| Own {
                file: (*file).to_owned(),
                of,
            }));
        }
    }
    shown
}

/// Whether what a part prints is seen: itself, or in a log that it wrote.
fn is_seen(parts: &[Part], logs: &[(usize, usize)], at: usize) -> bool {
    !is_hidden(&parts[at].text) || logs.iter().any(|(_, of)| *of == at)
}

/// `cd <dir>`
fn enters(part: &Part) -> bool {
    part.text.split_whitespace().next() == Some("cd")
}

/// `export NAME=value`: it never fails.
fn only_sets(part: &Part) -> bool {
    part.text.split_whitespace().next() == Some("export")
}

/// Where the statement of a part begins.
fn begin_of(parts: &[Part], at: usize) -> usize {
    let is_next = |part: &Part| part.join == Join::Next;
    parts[..=at].iter().rposition(is_next).unwrap_or(0)
}

/// The first `cd <dir> &&` in front of a part, not before `begin`, or the part itself.
fn with_its_folder(parts: &[Part], mut at: usize, begin: usize) -> usize {
    while at > begin && parts[at].join == Join::And && enters(&parts[at - 1]) {
        at -= 1;
    }
    at
}

/// Whether what a part says of its errors goes elsewhere.
fn is_mute(part: &str) -> bool {
    let first = programs(part).into_iter().next();
    first.is_some_and(|one| {
        Program::of(&one.text)
            .moves
            .iter()
            .any(|one| one.stream == '2')
    })
}

/// The check `command` holds; none when no part of it starts with one.
fn held(command: &str) -> Option<Held<'_>> {
    let command = command.trim();
    if !CHECKS.iter().any(|check| command.contains(check)) {
        return None;
    }
    // Of a command the journal cut nobody knows how its last part goes on, and what stands behind it.
    let is_cut = command.chars().count() == STORED;
    if is_cut && !starts(command) {
        return None;
    }
    let parts = split(command, false);
    let known = parts.len() - usize::from(is_cut);
    let is_check = |part: &Part| starts(&part.text);
    let at = parts[..known].iter().rposition(is_check);
    let at = at.or_else(|| parts.iter().rposition(is_check))?;
    let next = |part: &Part| part.join == Join::Next;
    let begin = begin_of(&parts, at);
    let end = parts[at + 1..].iter().position(next);
    let end = end.map_or(parts.len(), |more| at + 1 + more);
    let mut first = begin + parts[begin..=at].iter().position(|p| starts(&p.text))?;
    let one = first == at;
    first = with_its_folder(&parts, first, begin);
    let (before, rest) = command.split_at(parts[first].place.start);
    let check = &rest[..parts[at].place.end - before.len()];
    let (own, piped) = bare(check);
    // What a pipe hands to another program ends with that program.
    let through = split(own, true).iter().any(|p| p.join == Join::Pipe);
    let ands = parts[begin + 1..end].iter().all(|p| p.join == Join::And);
    let is_open = is_cut || is_left_behind(&parts[at].text);
    let whole = end == parts.len() && ands && !is_open;
    let passes = whole && !through;
    let stops = parts[..begin].iter().any(|part| stops(&part.text));
    let begins = parts[begin..first].iter().all(only_sets);
    // The lines of the last check that its filters let through.
    let last = &parts[at].text;
    let filters = split(last, true)
        .into_iter()
        .filter(|p| p.join == Join::Pipe);
    let shown = filters.map(|filter| match filter.text.split_whitespace().next() {
        Some("cat" | "head" | "tee") => usize::MAX,
        _ => lines("tail", &filter.text).unwrap_or(0),
    });
    let shown = shown.min().unwrap_or(usize::MAX);
    let Shown {
        runs,
        logs,
        reads,
        finds,
    } = shown_by(&parts);
    // A log of the check that is shown is what it prints, too.
    let own_logs: Vec<usize> = logs
        .iter()
        .filter(|(_, of)| *of == at)
        .map(|(i, _)| *i)
        .collect();
    let views: Vec<Option<usize>> = own_logs
        .iter()
        .map(|i| lines_shown(&parts[*i].text))
        .collect();
    let is_direct = !is_hidden(last);
    // Behind `&&` it is shown only when the check passed.
    let is_shown = |i: &usize| i + 1 == parts.len() && parts[*i].join == Join::Next;
    let ends_with_log = own_logs.last().is_some_and(is_shown);
    let is_last = end == parts.len() && end == at + 1 && !is_open;
    let is_own = |i: usize| (first..=at).contains(&i);
    let inside = runs.iter().filter(|i| is_own(**i)).count();
    let mut from = runs.first().map_or(first, |run| *run.min(&first));
    if from != first {
        from = with_its_folder(&parts, from, 0);
    }
    let to = match is_open {
        true => parts.len() - 1,
        false => runs.last().map_or(at, |run| *run.max(&at)),
    };
    let says = |i: &usize| starts(&parts[*i].text) || runs.contains(i);
    // Whether one of them runs is not known where another way than `&&` leads to it.
    let mut joins = (from + 1..=to).filter(says).map(|i| parts[i].join);
    let is_chain = joins.clone().all(|join| join != Join::Or);
    Some(Held {
        before,
        check,
        one,
        is_script: is_script(&parts[at].text),
        tests: runs_tests(&parts[at]),
        earlier: parts[..begin].iter().any(runs_tests),
        inside,
        others: runs.len() - inside + usize::from(is_open),
        all: &command[parts[from].place.start..parts[to].place.end],
        from,
        to,
        is_chain,
        is_and: joins.all(|join| join == Join::And),
        is_uncut: runs.iter().all(|run| is_uncut(&parts[*run].text)),
        reads,
        finds,
        is_seen: (from..=to).filter(says).any(|i| is_seen(&parts, &logs, i)),
        views: usize::from(is_direct) + own_logs.len(),
        is_logged: !logs.is_empty(),
        is_chosen: views.contains(&None),
        is_mute: is_mute(last),
        shown: match views.last() {
            Some(lines) if ends_with_log => lines.unwrap_or(0),
            _ => {
                if is_direct {
                    shown
                } else {
                    0
                }
            }
        },
        closes: is_last || ends_with_log && !is_open,
        is_quiet: !is_open && parts[at + 1..].iter().all(|part| is_quiet(&part.text)),
        passes,
        piped,
        fails: passes && begins && end == at + 1 && !stops,
        last: is_last,
        git: whole
            && begins
            && !stops
            && parts[at + 1..].iter().any(|p| p.text.starts_with("git ")),
        begins,
        // A filter behind an earlier check of the chain hides how that one ended.
        is_sure: at < known
            && parts[begin + 1..=at].iter().all(|p| p.join == Join::And)
            && parts[first..at]
                .iter()
                .all(|p| programs(&p.text).len() == 1),
        words: parts.iter().filter_map(|p| words_of(&p.text)).collect(),
        first,
        at,
        runs,
        known,
        parts,
    })
}

/// `set -e`: the script ends with the first command that fails.
fn stops(part: &str) -> bool {
    let mut words = part.split_whitespace();
    let short = |word: &str| word.starts_with('-') && !word.starts_with("--");
    words.next() == Some("set")
        && words.any(|word| word == "errexit" || short(word) && word.contains('e'))
}

/// What a command checks: the check it holds, or all of it when it holds none. Only the result is meant:
/// what else the command does is not said by it.
pub(crate) fn check_in(command: &str) -> &str {
    held(command).map_or(command, |held| held.check)
}

/// What a command does before its check.
pub(crate) fn before_check(command: &str) -> &str {
    held(command).map_or("", |held| held.before)
}

/// The place among the events of a change the command `id` made, which the scan stored after it: the
/// one of the command (section 4.8). A check at the end of the command tried that change too, so there
/// it stands right before the command.
pub(crate) fn place_of_change(id: i64, command: &str) -> i64 {
    let tried = held(command).is_some_and(|held| held.last && !held.before.is_empty());
    id - i64::from(tried)
}

/// What is kept of an output: its last characters.
const KEPT: usize = 4000;

fn told_by(output: &str) -> Told {
    runners::read(output, output.chars().count() >= KEPT)
}

/// Whether an output has fewer lines than a filter lets through, so that it is all there.
fn has_fewer(output: &str, max: usize) -> bool {
    runners::lines(output).len() + runners::EMPTY < max && output.chars().count() < KEPT
}

/// Whether the end of what a check prints is in this output of it: behind `tail`, `cat` and `tee` it is,
/// and behind a `head` that had fewer lines than it lets through.
fn shows_end(check: &str, output: &str) -> bool {
    let parts = split(check, true);
    let mut filters = parts.iter().filter(|part| part.join == Join::Pipe).rev();
    let is_kept = |part: &Part| {
        let name = part.text.split_whitespace().next();
        matches!(name, Some("tail" | "cat" | "tee"))
    };
    let is_uncut = |max| has_fewer(output, max);
    let last = filters.next();
    last.is_none_or(|last| is_kept(last) || lines("head", &last.text).is_some_and(is_uncut))
        && filters.all(is_kept)
}

/// Whether a check that runs a script in each package of a project shows them all: npm goes on after one
/// that failed, and only its exit code says so at the end.
fn shows_every_run(check: &str, output: &str) -> bool {
    let words: Vec<&str> = check
        .split_whitespace()
        .map(|word| word.split_once('=').map_or(word, |(name, _)| name))
        .collect();
    let count = |names: &[&str]| words.iter().filter(|word| names.contains(word)).count();
    let is_one = count(&["--workspaces", "-ws", "-r", "--recursive"]) == 0
        && count(&["-w", "--workspace"]) < 2;
    let is_whole = |filter: &Part| {
        let max = lines("tail", &filter.text);
        max.is_some_and(|max| has_fewer(output, max))
    };
    let programs = split(check, true);
    is_one
        || output.chars().count() < KEPT
            && (is_uncut(check) || programs.len() == 2 && is_whole(&programs[1]))
}

/// Whether a program prints the words that it is given.
fn is_echo(program: &Program) -> bool {
    matches!(program.name(), "echo" | "Write-Host" | "Write-Output")
}

/// The words that an `echo` prints.
fn given_to(echo: &Program) -> String {
    let is_option = |word: &&&str| matches!(**word, "-e" | "-n");
    let words: Vec<&str> = echo.words[1..]
        .iter()
        .skip_while(is_option)
        .copied()
        .collect();
    words.join(" ").replace(['"', '\''], "")
}

/// Those of a part, when they are the same each time.
fn words_of(part: &str) -> Option<String> {
    let programs = programs(part);
    let echo = Program::of(&programs.first()?.text);
    let words = is_echo(&echo).then(|| given_to(&echo))?;
    let is_plain = !words.trim().is_empty() && !words.contains(['$', '`', '\\', '\n']);
    is_plain.then(|| words.trim().to_owned())
}

/// What an `echo` prints before the exit code of `part`, which runs right before it, and behind that code:
/// `npm test; echo "exit $?"`, `npm test | tail -5; echo "exit ${PIPESTATUS[0]}"`. With it whether the code
/// is the one of the first program of the part.
fn echo_of(part: &str, next: &str) -> Option<(String, String, bool)> {
    const OF_THE_FIRST: &[&str] = &[
        "${PIPESTATUS[0]}",
        "${pipestatus[1]}",
        "$pipestatus[1]",
        "$PIPESTATUS",
    ];
    const OF_THE_LAST: &[&str] = &["$?", "${?}", "$LASTEXITCODE"];
    let says = Program::of(next);
    if !is_echo(&says) || is_hidden(next) || programs(next).len() > 1 {
        return None;
    }
    let text = given_to(&says);
    let (of, code) = [OF_THE_FIRST, OF_THE_LAST]
        .iter()
        .enumerate()
        .find_map(|(of, codes)| Some((of, *codes.iter().find(|code| text.contains(**code))?)))?;
    let (before, after) = text.split_once(code)?;
    if [before, after]
        .iter()
        .any(|text| text.contains(['$', '`', '\\']))
    {
        return None;
    }
    let is_its = (of == 0 || programs(part).len() == 1) && !is_left_behind(part);
    Some((before.trim_start().into(), after.trim_end().into(), is_its))
}

/// The exit codes that a command prints right behind its parts, each with the part it is of. An `echo` in a
/// statement of its own runs whatever became of that part: it and a line belong together where the output has
/// as many such lines as the command has such words.
fn codes(parts: &[Part], output: &str, is_cut: bool) -> Vec<(usize, i64)> {
    let pairs = parts.windows(2).enumerate();
    let mut echoes: Vec<(usize, (String, String, bool))> = pairs
        .filter(|(_, pair)| pair[1].join == Join::Next)
        .filter_map(|(at, pair)| Some((at, echo_of(&pair[0].text, &pair[1].text)?)))
        .collect();
    // A number alone can be a line of something else where not every line is there.
    let is_known = |(before, after, _): &(String, String, bool)| {
        !is_cut
            || [before, after]
                .iter()
                .any(|text| text.contains(|c: char| c.is_alphabetic()))
    };
    echoes.retain(|(_, echo)| is_known(echo));
    let lines = runners::lines(output);
    let mut found = Vec::new();
    for (at, (before, after, is_its)) in &echoes {
        let is_same =
            |other: &&(usize, (String, String, bool))| (&other.1.0, &other.1.1) == (before, after);
        let codes: Vec<i64> = lines
            .iter()
            .filter_map(|line| {
                let code = line
                    .strip_prefix(before.as_str())?
                    .strip_suffix(after.as_str())?;
                let is_code = !code.is_empty() && code.bytes().all(|b| b.is_ascii_digit());
                code.parse().ok().filter(|_| is_code)
            })
            .collect();
        let before_it = echoes
            .iter()
            .filter(is_same)
            .take_while(|other| other.0 < *at)
            .count();
        if !*is_its || codes.len() != echoes.iter().filter(is_same).count() {
            continue;
        }
        // PowerShell has the code of the program before where it does not find one.
        let is_old =
            parts[at + 1].text.contains("$LASTEXITCODE") && !parts[..*at].iter().all(enters);
        if codes[before_it] != 0 || !is_old {
            found.push((*at, codes[before_it]));
        }
    }
    found
}

/// Whether cargo runs one program of tests: `cargo test --test journal`.
fn names_a_target(command: &str) -> bool {
    const MORE: &[&str] = &[
        "--all-targets",
        "--benches",
        "--bins",
        "--doc",
        "--examples",
        "--tests",
    ];
    let words: Vec<&str> = command
        .split_whitespace()
        .map(|word| word.split_once('=').map_or(word, |(name, _)| name))
        .collect();
    let count = |names: &[&str]| words.iter().filter(|word| names.contains(word)).count();
    // Every package has a library of its own.
    let of_one = count(&["-p", "--package"]) == 1 && count(&["--workspace", "--all"]) == 0;
    let libraries = count(&["--lib"]) * if of_one { 1 } else { 2 };
    count(&["--bench", "--bin", "--example", "--test"]) + libraries == 1 && count(MORE) == 0
}

/// How many lines a `head` or a `tail` lets through. None for another program, and for one that counts
/// otherwise.
fn lines(name: &str, filter: &str) -> Option<usize> {
    let words: Vec<&str> = filter.split_whitespace().collect();
    match words[..] {
        [first] if first == name => Some(10),
        [first, "-n", lines] if first == name => lines.parse().ok(),
        [first, lines] if first == name => {
            let mut forms = ["-n", "--lines=", "-"].iter();
            let lines = forms.find_map(|form| lines.strip_prefix(form))?;
            lines.parse().ok()
        }
        _ => None,
    }
}

/// How the check in a command ended, where the end of the command does not say it (section 4.4). `None` where
/// the end says it, and while there is none. A pass that is not certain is not told: it would hide a failure.
/// So would the one of a check when an earlier one of its command failed.
fn by_output(command: &str, exit: Option<i64>, failed: bool, output: &str) -> Option<CheckResult> {
    let held = held(command)?;
    let output = &held.heard(output);
    let end = check_result(exit, failed);
    let result = held.result(end, exit, output);
    if result.unwrap_or(end) != CheckResult::Passed {
        return result;
    }
    let codes = held.codes(output, &told_by(output));
    match held.broken(&codes) {
        Some(_) => Some(CheckResult::Untold),
        None => result,
    }
}

impl Held<'_> {
    /// The earlier check for which the command prints another exit code than 0: where its statement begins to
    /// check, and whether nothing before that place can have failed instead.
    fn broken(&self, codes: &[(usize, i64)]) -> Option<(usize, bool)> {
        let is_check = |at: &usize| starts(&self.parts[*at].text);
        let failed = |(at, code): &&(usize, i64)| *code != 0 && *at < self.first && is_check(at);
        let (at, _) = codes.iter().find(failed)?;
        // Any check of the statement can be the one whose exit code it is.
        let begin = begin_of(&self.parts, *at);
        let from = with_its_folder(&self.parts, (begin..=*at).find(is_check)?, begin);
        Some((from, self.parts[begin..from].iter().all(only_sets)))
    }

    /// How the check ended by the output of the command, where its `end` does not say it.
    fn result(&self, end: CheckResult, exit: Option<i64>, output: &str) -> Option<CheckResult> {
        let held = self;
        let said = match end {
            CheckResult::Untold => true,
            CheckResult::Passed => held.passes && !held.piped,
            CheckResult::Failed => held.fails,
        };
        if said && (end != CheckResult::Passed || !held.earlier) {
            return None;
        }
        let told = told_by(output);
        let codes = held.codes(output, &told);
        let coded = held.coded(&codes);
        match coded {
            Some(CheckResult::Failed) => return coded,
            Some(CheckResult::Passed) if !told.failed || !held.is_of_others(&told, &codes) => {
                return coded;
            }
            _ => {}
        }
        if told.failed {
            return Some(match coded.is_none() && held.is_own_failure(&told) {
                true => CheckResult::Failed,
                false => CheckResult::Untold,
            });
        }
        if said {
            return None;
        }
        let shown = held.shows_end(output) && shows_every_run(held.check, output);
        // In a chain the end of the command tells of every check but the last.
        let is_seen = coded.is_none() && held.views > 0 && !held.is_mute;
        let whole = held.tests && (held.one || held.passes) && shown && is_seen;
        let passed = whole && told.passed && !told.trouble && held.shown >= told.lead;
        // A compiler and a linter only say what is wrong, where it can be seen. `replaces` says how much the end
        // of a filter counts.
        let is_clean = match told.last {
            Last::Nothing => true,
            Last::Well if held.is_quiet => true,
            // Another part can have said it.
            _ if !held.closes => false,
            Last::Well => true,
            Last::OfSome => has_fewer(output, held.shown),
            Last::Written => !held.is_script,
            Last::Other => false,
        };
        let is_silent = is_clean && !told.doubt;
        let silent = held.passes && !held.tests && shown && is_seen && is_silent;
        match end {
            CheckResult::Passed if passed && held.is_own(&told) => Some(CheckResult::Passed),
            CheckResult::Passed if silent => None,
            // git ends with 128 when it can do nothing at all. It ran, so the check before it passed.
            CheckResult::Failed if held.git && exit == Some(128) && told.git => {
                Some(match passed && held.is_only(&told) {
                    true => CheckResult::Passed,
                    false => CheckResult::Untold,
                })
            }
            _ => Some(CheckResult::Untold),
        }
    }
}

/// Whether the `output` of a command says that its check failed: the summary of its runner, or an exit code
/// that the command prints.
pub(super) fn says_failed(command: &str, output: &str) -> bool {
    let Some(held) = held(command) else {
        return false;
    };
    let output = &held.heard(output);
    let told = told_by(output);
    match held.coded(&held.codes(output, &told)) {
        Some(coded) => coded == CheckResult::Failed,
        None => told.failed && held.is_own_failure(&told),
    }
}

/// What a command ran with its check, when some of it failed and it was not the check, or nobody knows: a
/// failure that the output counts, and an exit code that the command prints behind an earlier check. The app
/// tells it all as one check then (docs/desktop.md section 14.6). With it whether one of these checks failed
/// for certain: the exit code can be the one of what runs before that check in its statement. Nothing where a
/// file that the command shows can have said it.
pub(crate) fn failed_with_others<'a>(command: &'a str, output: &str) -> Option<(&'a str, bool)> {
    let command = command.trim();
    let held = held(command)?;
    let (from, is_known) = held.with_others(&held.heard(output))?;
    let all = &command[held.parts[from].place.start..held.parts[held.to].place.end];
    Some((bare(all).0, is_known))
}

impl Held<'_> {
    /// The part with which that begins, and whether one of these checks failed for certain.
    fn with_others(&self, output: &str) -> Option<(usize, bool)> {
        let told = told_by(output);
        let codes = self.codes(output, &told);
        let is_theirs = self.is_chain && self.is_seen && !self.reads && !self.is_stale(&told);
        let is_told = told.failed && is_theirs && self.is_of_others(&told, &codes);
        match self.broken(&codes) {
            Some((from, _)) if is_told => Some((from.min(self.from), true)),
            None if is_told => Some((self.from, true)),
            broken => broken,
        }
    }
}

/// The last `count` lines of an output.
fn end_of(output: &str, count: usize) -> &str {
    let output = output.trim_end();
    let before = output.rmatch_indices('\n').nth(count.saturating_sub(1));
    before.map_or(output, |(at, _)| &output[at + 1..])
}

/// How many tests of its check passed and failed by the `output` of a command. Nothing where the numbers
/// are those of another part of it, or can be.
pub(crate) fn tests_in(command: &str, output: &str) -> Counts {
    let held = held(command)?;
    let output = &held.heard(output);
    let told = told_by(output);
    if held.is_alone() {
        return held.numbers(&told, output, held.inside);
    }
    // The last summary is the one of the check.
    let is_own = held.inside == 1
        && held.has_run()
        && held.is_at_the_end(&told)
        && held.shows_end(output)
        && shows_every_run(held.check, output);
    // A script can run several suites. Of two summaries among the lines that it can have printed nobody knows
    // whether both are its own.
    let is_one = || told_by(end_of(output, held.shown)).runs.count == 1;
    let is_whole = !told.runs.is_cargo && (!held.is_script || is_one());
    told.runs.last.filter(|_| is_own && is_whole)
}

/// The same for all that `failed_with_others` names, and for nothing that stands before it.
pub(crate) fn tests_in_all(command: &str, output: &str) -> Counts {
    let held = held(command)?;
    let output = &held.heard(output);
    let (from, _) = held.with_others(output)?;
    if held.reads {
        return None;
    }
    if from > held.from {
        let is_other = |run: &usize| *run >= from && !(held.first..=held.at).contains(run);
        let is_its = !held.runs.iter().any(is_other);
        return tests_in(command, output).filter(|_| is_its);
    }
    held.numbers(&told_by(output), output, held.inside + held.others)
}

/// Writes into the detail of a command how its check ended, where the end of the command does not say it
/// (`result`). To be asked for whenever its end or its output is told.
pub(crate) fn tell(detail: &mut Value) {
    let text = |name: &str| detail[name].as_str().unwrap_or("");
    let result = (detail["check"] == true)
        .then(|| {
            let (exit, failed) = (detail["exitCode"].as_i64(), detail["failed"] == true);
            by_output(text("command"), exit, failed, text("output"))
        })
        .flatten();
    match result {
        Some(result) => detail["result"] = json!(result.word()),
        None => {
            detail.as_object_mut().map(|detail| detail.remove("result"));
        }
    }
}

/// The check of a `command` event by its name. One whose result the output told has it without the
/// filter: its pass is the one of the check, not of `tail`.
pub(crate) fn check_named(command: &str, by_output: bool) -> &str {
    let check = check_in(command.trim());
    if by_output { bare(check).0 } else { check }
}

/// Redirections that only move the output.
const MOVES: &[&str] = &[
    "2>&1",
    "1>&2",
    ">&2",
    ">/dev/null",
    "1>/dev/null",
    "2>/dev/null",
    "&>/dev/null",
];

/// The command without a redirection at its end that only moves the output.
fn without_move(command: &str) -> Option<&str> {
    let (before, last) = command.rsplit_once(char::is_whitespace)?;
    let before = before.trim_end();
    if MOVES.contains(&last) {
        return Some(before);
    }
    // `> /dev/null`
    let (rest, operator) = before.rsplit_once(char::is_whitespace)?;
    let moves = last == "/dev/null" && matches!(operator, ">" | "1>" | "2>" | "&>");
    moves.then(|| rest.trim_end())
}

/// The command without a filter at its end that only shows less of the output, or all of it. The
/// text of an argument never looks like one: its closing quote would stand in the last word.
fn without_filter(command: &str) -> Option<&str> {
    let (before, filter) = command.rsplit_once('|')?;
    if before.ends_with(['|', '\\']) {
        return None;
    }
    // `|&` hands on the errors too.
    let mut words = filter
        .strip_prefix('&')
        .unwrap_or(filter)
        .split_whitespace();
    let name = words.next()?;
    let mut takes = false;
    let shows = words.all(|word| {
        let number = std::mem::take(&mut takes);
        takes = name != "cat" && matches!(word, "-n" | "-c" | "--lines" | "--bytes");
        let plain = word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '+' | '='));
        plain && (word.starts_with('-') || number)
    });
    let before = before.trim_end();
    (matches!(name, "tail" | "head" | "cat") && shows && !before.is_empty()).then_some(before)
}

/// What a command checks, wherever its output goes (section 4.4): the command without the
/// redirections and the filters at its end that only move or shorten the output, and whether a
/// filter was among them. The exit code is the filter's then: it passes when the check fails.
pub(super) fn bare(command: &str) -> (&str, bool) {
    let mut rest = command.trim();
    let mut piped = false;
    // Of a command the journal cut, nobody knows the end.
    if rest.chars().count() >= STORED {
        return (rest, false);
    }
    loop {
        if let Some(shorter) = without_move(rest) {
            rest = shorter;
        } else if let Some(shorter) = without_filter(rest) {
            rest = shorter;
            piped = true;
        } else {
            return (rest, piped);
        }
    }
}

/// The check of a command alone (`bare`): two commands with the same one are one check.
pub(crate) fn checked(command: &str) -> &str {
    bare(command).0
}

/// Whether a check that ran after another is the same one, so that its result takes the place of
/// the other's (section 3.1). Each is a command and whether it failed. A pass that only a filter
/// reported does not take the place of a failure of the check in other words.
pub(crate) fn replaces((new, failed): (&str, bool), (old, had_failed): (&str, bool)) -> bool {
    if new == old {
        return true;
    }
    let ((check, piped), (before, _)) = (bare(new), bare(old));
    check == before && (failed || !had_failed || !piped)
}

/// How a check ended, as far as anybody told it (section 3.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckResult {
    Passed,
    Failed,
    /// It ran, and no channel said how it came out: no pass and no failure for any reader.
    Untold,
}

/// How a command with this exit code and `failed` flag ended. The one place that says so: a result
/// told as failed is failed, only an exit code of 0 is a pass (a channel that knows of a success
/// without a code stores 0), and a command with neither is untold.
pub fn check_result(exit: Option<i64>, failed: bool) -> CheckResult {
    match exit {
        _ if failed => CheckResult::Failed,
        Some(0) => CheckResult::Passed,
        Some(_) => CheckResult::Failed,
        None => CheckResult::Untold,
    }
}

impl CheckResult {
    pub(crate) fn word(self) -> &'static str {
        match self {
            CheckResult::Passed => "passed",
            CheckResult::Failed => "failed",
            CheckResult::Untold => "untold",
        }
    }
}

/// How a check ended whose command has this `result`, or by the end of its command without one.
pub(crate) fn check_result_by(
    result: Option<&str>,
    exit: Option<i64>,
    failed: bool,
) -> CheckResult {
    let all = [
        CheckResult::Passed,
        CheckResult::Failed,
        CheckResult::Untold,
    ];
    let told = all.into_iter().find(|told| result == Some(told.word()));
    told.unwrap_or_else(|| check_result(exit, failed))
}

/// How the check of a stored `command` event ended.
pub fn check_result_of(detail: &Value) -> CheckResult {
    check_result_by(
        detail.get("result").and_then(Value::as_str),
        detail.get("exitCode").and_then(Value::as_i64),
        detail.get("failed").and_then(Value::as_bool) == Some(true),
    )
}

impl Check {
    /// The check of the `command` event `event` with this detail, which ended at `at`.
    pub(crate) fn of(detail: &Value, at: i64, event: i64) -> Check {
        let command = detail["command"].as_str().unwrap_or("");
        let by_output = detail["result"].is_string();
        let result = check_result_of(detail);
        let exit = match by_output {
            // The code of the command is not the one of its check.
            true => (result == CheckResult::Passed).then_some(0),
            false => detail["exitCode"].as_i64(),
        };
        let command = check_named(command, by_output);
        Check {
            command: command.chars().take(STORED).collect(),
            exit_code: exit,
            failed: result == CheckResult::Failed,
            at,
            event,
        }
    }

    pub fn result(&self) -> CheckResult {
        check_result(self.exit_code, self.failed)
    }
}

/// The terminal of the tests that the person starts in LEMON (section 12.9).
pub(super) const LEMON_TESTS: &str = "LEMON tests";

/// The checks that the person runs in the window (docs/desktop.md section 12.2). Each is a command of
/// the person's session, told at its start as an agent's is: it has a row in `command_ends`, whose end
/// is null while it runs. A command that the person typed is told at its end and has none.
impl Journal {
    /// Stores that the person runs `command` from `at` on in the folder `root` of the project.
    /// Returns its event.
    pub(crate) fn begin_check(
        &mut self,
        workspace: &str,
        root: &Path,
        command: &str,
        at: i64,
    ) -> Result<i64> {
        let found = paths::resolve(root);
        let branch = found.gitdir.as_deref().and_then(paths::branch_of);
        let before = rows::current_seq(self.db())?;
        let event = self.transact(|c| {
            let (gitdir, branch) = (found.gitdir.as_deref(), branch.as_deref());
            rows::ensure_tree(c, workspace, &found.tree, gitdir, branch)?;
            let mut ep = person_session(c, workspace, &found.tree, branch, at)?;
            let mut detail = json!({
                "kind": "command",
                "command": command,
                "exitCode": null,
                "failed": false,
                "check": true,
                "output": "",
                "durationMs": null,
                "declined": false,
                "terminal": LEMON_TESTS,
            });
            if ep.tree != found.tree {
                detail["tree"] = json!(found.tree);
            }
            let seq = next_seq(c)?;
            add_event(
                c,
                &NewEvent {
                    seq,
                    workspace,
                    episode: ep.id,
                    at,
                    actor: "person",
                    kind: "command",
                    summary: command_summary(command, None, false, Some(CheckResult::Untold), &[])
                        .text,
                    files: vec![],
                    detail,
                },
            )?;
            c.run(
                "INSERT INTO command_ends(event, at) VALUES (?1, NULL)",
                [seq],
            )?;
            ep.counts.commands += 1;
            ep.touch(at, "idle");
            save_ep(c, &mut ep)?;
            Ok(seq)
        })?;
        self.settle(before)?;
        Ok(event)
    }

    /// Keeps which process runs the check, for a host that comes after this one. It is nothing a
    /// window shows, so the event stays as new as it was.
    pub(crate) fn check_runs_as(&mut self, check: &OpenCheck, pid: u32, start: i64) -> Result<()> {
        self.db().run(
            "UPDATE events SET detail=json_set(detail, '$.process', json_array(?3, ?4))
             WHERE id=?1 AND at=?2 AND json_extract(detail, '$.terminal')=?5
               AND EXISTS(SELECT 1 FROM command_ends WHERE event=?1 AND at IS NULL)",
            params![check.event, check.began, pid, start, LEMON_TESTS],
        )?;
        Ok(())
    }

    /// Stores how a check ended, and has the files it changed looked for. False when it is not open:
    /// its project was emptied, and another event can have its number.
    pub(crate) fn end_check(&mut self, check: &OpenCheck, end: &CheckEnd<'_>) -> Result<bool> {
        let before = rows::current_seq(self.db())?;
        let ended = self.transact(|c| {
            let open: Option<(i64, Option<i64>, String)> = c
                .row(
                    "SELECT e.session, e.episode, e.detail FROM events e
                     JOIN command_ends k ON k.event=e.id AND k.at IS NULL
                     WHERE e.id=?1 AND e.at=?2 AND json_extract(e.detail, '$.terminal')=?3",
                    params![check.event, check.began, LEMON_TESTS],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((session, episode, detail)) = open else {
                return Ok(false);
            };
            let Some(mut ep) = load_ep(c, session)? else {
                return Ok(false);
            };
            let at = end.at.max(check.began);
            let failed = end.exit.map_or(end.failed, |code| code != 0);
            let mut detail: Value = serde_json::from_str(&detail)?;
            let command = detail["command"].as_str().unwrap_or("").to_owned();
            if let Some(fields) = detail.as_object_mut() {
                fields.remove("process");
            }
            detail["exitCode"] = json!(end.exit);
            detail["failed"] = json!(failed);
            detail["durationMs"] = json!(at - check.began);
            detail["output"] = json!(end.output);
            if let Some(by) = end.stopped {
                detail["stopped"] = json!(by);
            }
            let result = Some(check_result(end.exit, failed));
            let line = command_summary(&command, end.exit, failed, result, &[]).text;
            let seq = rewrite(c, check.event, &detail, Some(&line))?;
            c.run(
                "UPDATE command_ends SET at=?2 WHERE event=?1",
                params![check.event, at],
            )?;
            let result = Check {
                command: super::ingest::cut(command.trim(), STORED),
                exit_code: end.exit,
                failed,
                at,
                event: check.event,
            };
            if let Some(episode) = episode {
                let checks: String =
                    c.row("SELECT checks FROM episodes WHERE id=?1", [episode], |r| {
                        r.get(0)
                    })?;
                let mut checks: Vec<Check> = serde_json::from_str(&checks).unwrap_or_default();
                keep_check(&mut checks, result.clone());
                c.run(
                    "UPDATE episodes SET checks=?2, failures=failures+?3, seq=?4 WHERE id=?1",
                    params![
                        episode,
                        serde_json::to_string(&checks)?,
                        i64::from(failed),
                        seq
                    ],
                )?;
            }
            ep.counts.failures += i64::from(failed);
            ep.record_check(result);
            ep.touch(at, "idle");
            save_ep(c, &mut ep)?;
            Ok(true)
        })?;
        if ended {
            self.queue_scans(before)?;
        }
        Ok(ended)
    }

    /// Whether a command is over; `None` for an event that is no command, or is not there.
    pub(crate) fn is_over(&self, event: i64) -> Result<Option<bool>> {
        Ok(self
            .db()
            .row(
                "SELECT NOT EXISTS(SELECT 1 FROM command_ends k WHERE k.event=e.id AND k.at IS NULL)
                 FROM events e WHERE e.id=?1 AND e.kind='command'",
                [event],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// The checks of the person without an end.
    pub(crate) fn open_checks(&self) -> Result<Vec<OpenCheck>> {
        let mut stmt = self.db().prepare_cached(
            "SELECT e.id, e.at, json_extract(e.detail, '$.process[0]'),
                    json_extract(e.detail, '$.process[1]')
             FROM command_ends k JOIN events e ON e.id=k.event JOIN sessions s ON s.id=e.session
             WHERE k.at IS NULL AND s.actor='person'
               AND json_extract(e.detail, '$.terminal')=?1 ORDER BY e.id",
        )?;
        let rows = stmt.query_map([LEMON_TESTS], |r| {
            let (pid, start): (Option<u32>, Option<i64>) = (r.get(2)?, r.get(3)?);
            Ok(OpenCheck {
                event: r.get(0)?,
                began: r.get(1)?,
                process: pid.zip(start),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

/// How long after its first prompt a Codex session has no hook event before `hooksMissing` is set.
pub const HOOKS_WAIT: i64 = 60_000;
/// A session this long without events is not looked at: it is not running any more.
const HOOKS_ACTIVE: i64 = 6 * 60 * 60 * 1000;

/// The channels whose events are hook events.
const HOOK_CHANNELS: &str = "'hook', 'hook-claude'";

/// Whether a hook of LEMON has run in the session that reports its work. In a conversation that
/// called the app the hooks tell the call and what it asks for, and its transcript tells the work
/// and where a turn ends (docs/desktop.md section 6.1).
pub(super) fn hooked(c: &Connection, session: i64) -> rusqlite::Result<bool> {
    c.prepare_cached(&format!(
        "SELECT EXISTS(SELECT 1 FROM session_channels
                       WHERE session=?1 AND channel IN ({HOOK_CHANNELS}))
           AND NOT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND hooks_missing=1)
           AND NOT EXISTS(SELECT 1 FROM sessions s
                          JOIN called k ON k.agent=s.actor AND k.conversation=s.agent_session
                          WHERE s.id=?1)"
    ))?
    .query_row([session], |r| r.get(0))
}

/// Sets `hooksMissing` on the Codex sessions that LEMON does not drive, that it sees through
/// their rollout (origin `transcript`) or the daemon (control `attached`), whose first prompt is
/// 60 s old and that have no hook channel. Returns the number of sessions flagged.
///
/// Codex runs no hook before the first prompt, so a session without one misses none yet. The time
/// is the prompt's own, whenever LEMON read it.
///
/// Only a session that began after `connected`, the time of Connect Codex, can miss the hooks: Codex
/// reads them when a session begins, so `/hooks` lists none of LEMON's in an older one and there is
/// nothing to trust there. While Codex is not connected (`None`) no session misses them. A flag that
/// stands is cleared where the rule does not hold any more.
pub fn flag_hooks_missing(c: &Connection, now: i64, connected: Option<i64>) -> Result<usize> {
    let flags = Flags::read(c, now, connected)?;
    for (ids, missing) in [(&flags.wrong, false), (&flags.missing, true)] {
        for id in ids {
            let seq = next_seq(c)?;
            c.execute(
                "UPDATE sessions SET hooks_missing=?3, seq=?2 WHERE id=?1",
                params![id, seq, missing],
            )?;
        }
    }
    Ok(flags.missing.len())
}

/// The sessions whose `hooksMissing` does not say what the rule of `flag_hooks_missing` says.
struct Flags {
    /// The flag stands and the rule does not hold any more.
    wrong: Vec<i64>,
    missing: Vec<i64>,
}

impl Flags {
    fn read(c: &Connection, now: i64, connected: Option<i64>) -> Result<Self> {
        let connected = connected.unwrap_or(i64::MAX);
        let wrong = c
            .prepare_cached(
                "SELECT id FROM sessions WHERE actor='codex' AND hooks_missing=1 AND started<?1",
            )?
            .query_map([connected], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let missing = c
            .prepare_cached(&format!(
                "SELECT id FROM sessions
                 WHERE actor='codex' AND hooks_missing=0 AND state<>'ended'
                   AND COALESCE(control, '')<>'driven'
                   AND (origin='transcript' OR control='attached')
                   AND updated>=?2 AND started>=?3
                   AND EXISTS(SELECT 1 FROM events
                              WHERE session=sessions.id AND kind='prompt' AND at BETWEEN ?3 AND ?1)
                   AND NOT EXISTS(SELECT 1 FROM session_channels
                                  WHERE session=sessions.id AND channel IN ({HOOK_CHANNELS}))"
            ))?
            .query_map(
                params![now - HOOKS_WAIT, now - HOOKS_ACTIVE, connected],
                |r| r.get(0),
            )?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self { wrong, missing })
    }
}

/// Whether events are stored whose risk signals or steps are not made yet. A transaction makes them
/// for a thousand events, and the next one goes on (`risk::catch_up`, `steps::catch_up`).
fn underived(c: &Connection) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM (SELECT 'risk_mark' AS mark UNION ALL SELECT 'steps_mark')
                       LEFT JOIN meta ON key=mark
                       WHERE COALESCE(value, 0)<(SELECT value FROM meta WHERE key='seq'))",
    )?
    .query_row([], |r| r.get(0))?)
}

impl Journal {
    /// The hook trust check of section 19.4, run at each pass over the spool: sets `hooksMissing`
    /// on the Codex sessions that have no hook event 60 s after their first prompt, while Codex is
    /// `connected` (since that time). Returns the number of sessions flagged.
    ///
    /// Four passes a second run for as long as the host lives, so one without news only reads. The
    /// transaction looks again by itself. It also makes the records of stored events that are left,
    /// also when nothing else is ever written.
    pub fn check_hooks_missing(&mut self, now: i64, connected: Option<i64>) -> Result<usize> {
        let flags = Flags::read(&self.db, now, connected)?;
        if flags.wrong.is_empty() && flags.missing.is_empty() && !underived(&self.db)? {
            return Ok(0);
        }
        self.transact(|c| flag_hooks_missing(c, now, connected))
    }

    /// The hooks files Connect Codex wrote and has not taken back, each with the time it did (Unix
    /// ms), from the records `<root>/connect/codex/<name>.json` (section 4.14).
    pub fn codex_connected(root: &Path) -> Vec<(PathBuf, i64)> {
        fs::read_dir(root.join("connect").join("codex"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let record: Value = serde_json::from_slice(&fs::read(entry.path()).ok()?).ok()?;
                let hooks = PathBuf::from(record.get("path")?.as_str()?);
                let written = entry.metadata().ok()?.modified().ok()?;
                let at = written.duration_since(UNIX_EPOCH).ok()?.as_millis();
                (hooks.file_name()? == "hooks.json").then_some((hooks, i64::try_from(at).ok()?))
            })
            .collect()
    }
}

/// A Codex hook ran for `session`: a hook spool document of `--source codex` reported it. The
/// session has its hook channel from now on, and a session that was flagged is not any more.
/// Only the ingest of a hook document calls this: what the daemon, the rollout, a transcript or
/// the person report is no hook event, whatever session it belongs to. Returns whether the flag
/// was cleared.
pub fn hooks_arrived(c: &Connection, session: i64) -> Result<bool> {
    let first = !super::ingest::is_native(c, session)?;
    super::channels::join(c, session, super::ingest::NATIVE)?;
    let flagged: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND actor='codex' AND hooks_missing=1)",
        [session],
        |r| r.get(0),
    )?;
    // The session takes commands from now on (`hooked`, section 4.13).
    if flagged || first {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE sessions SET hooks_missing=0, seq=?2 WHERE id=?1",
            params![session, seq],
        )?;
    }
    Ok(flagged)
}

#[cfg(test)]
mod tests {
    use super::{
        Check, CheckResult, bare, check_in, check_result, check_result_of, checked,
        failed_with_others, is_check, is_left_behind_on, place_of_change, replaces, tell, tests_in,
        tests_in_all,
    };
    use serde_json::json;

    #[test]
    fn a_check_is_told_without_what_only_moves_or_shortens_its_output() {
        for (command, piped) in [
            ("npm test", false),
            ("npm test 2>&1", false),
            ("npm test >/dev/null 2>&1", false),
            ("npm test 2> /dev/null", false),
            ("npm test &>/dev/null", false),
            ("npm test | cat", true),
            ("npm test 2>&1 | tail -20", true),
            ("npm test 2>&1 | tail -n 20", true),
            ("npm test|tail --lines=20", true),
            ("npm test |& head -c 400", true),
            ("npm test 2>&1 | head -200 | tail -n +5 2>/dev/null", true),
        ] {
            assert_eq!(bare(command), ("npm test", piped), "{command}");
        }
        // More than the look of the output: another check, a file, a chain, a word in quotes.
        for whole in [
            "npm test > out.txt",
            "npm test 2>&1 | tee out.txt",
            "npm test | grep -v ok",
            "npm test | tail -5 log.txt",
            "npm test | cat -n 5",
            "npm test || cat log.txt",
            "npm test || cat",
            "npm test | tail -20; npm run lint",
            "npm test -- 'a | tail -5'",
            "npm test -- \"a | cat\"",
            "npm test -- a\\|cat",
            "2>&1",
            "| cat",
        ] {
            assert_eq!(bare(whole), (whole, false), "{whole}");
        }
        let cut = format!("npm test -- {} | cat", "x".repeat(481));
        assert_eq!(cut.chars().count(), 499);
        assert!(bare(&cut).1);
        let cut = format!("npm test -- {} | cat", "x".repeat(482));
        assert_eq!(bare(&cut), (cut.as_str(), false));
    }

    #[test]
    fn a_pass_a_filter_reported_takes_the_place_of_no_failure() {
        let (check, piped) = ("npm test 2>&1", "npm test | tail -5");
        for (new, old, same) in [
            ((check, false), ("npm test", true), true),
            ((check, true), (piped, false), true),
            ((check, false), (piped, true), true),
            ((piped, true), (check, true), true),
            ((piped, false), (check, false), true),
            ((piped, false), (check, true), false),
            ((piped, false), (piped, true), true),
            ((check, false), ("npm test -- x", true), false),
        ] {
            assert_eq!(replaces(new, old), same, "{new:?} after {old:?}");
        }
    }

    #[test]
    fn a_result_is_a_pass_only_when_somebody_told_it() {
        for (exit, failed, result) in [
            (Some(0), false, CheckResult::Passed),
            (Some(1), true, CheckResult::Failed),
            (Some(-1), false, CheckResult::Failed),
            (Some(0), true, CheckResult::Failed),
            (None, true, CheckResult::Failed),
            (None, false, CheckResult::Untold),
        ] {
            assert_eq!(check_result(exit, failed), result, "{exit:?} {failed}");
            let detail = json!({"exitCode": exit, "failed": failed});
            assert_eq!(check_result_of(&detail), result, "{detail}");
        }
        assert_eq!(check_result_of(&json!({})), CheckResult::Untold);
    }

    #[test]
    fn recognises_checks_after_cd_and_assignments() {
        for yes in [
            "cargo test",
            "cargo test --locked 2>&1 | tail",
            "cd host && cargo clippy",
            "cd \"my dir\" && cd x && npm run test:unit",
            "CI=1 NODE_ENV='a b' npx vitest run",
            "  pytest -q",
            "python3 -m pytest -q",
            "py -m pytest",
            "uv run pytest tests/test_csv.py",
            "cd api && CI=1 poetry run pytest",
            "node --test tests/*.test.mjs",
            "node scripts/verify.mjs --fast",
            "./gradlew test",
            "ruff check .",
        ] {
            assert!(is_check(yes), "{yes}");
        }
        for no in [
            "git commit -m x",
            "cargo testing",
            "echo cargo test",
            "ls",
            "cat > a.sh <<'EOF'\nnpm test",
            "cat > a.sh <<'EOF'\nnpm test\nEOF",
            "echo 'first\nnpm test'",
            "npm ci\necho npm test",
            "x=$(npm ci && npm test)",
            "",
            "npm install",
            "python3 -m pip install pytest",
            "uv run pytester",
            "poetry run python tool.py",
        ] {
            assert!(!is_check(no), "{no}");
        }
    }

    #[test]
    fn a_command_that_does_more_has_its_check_by_name() {
        let file = "cat > test/a.test.js <<'EOF'\nit('says \"no\"');\nnpm run lint\nEOF\n";
        for (command, check) in [
            (format!("{file}npm test"), "npm test"),
            (
                format!("{file}\n  CI=1 npm test 2>&1 | tail -5\n"),
                "CI=1 npm test 2>&1 | tail -5",
            ),
            (
                format!("{file}{file}cd app && npm test"),
                "cd app && npm test",
            ),
            ("cd x; cargo test".to_owned(), "cargo test"),
            ("export CI=1\r\nset -x\r\npytest -q".to_owned(), "pytest -q"),
            (
                "ls\ncd a &&\n cd b && go test ./...".to_owned(),
                "cd a &&\n cd b && go test ./...",
            ),
            ("git diff && cargo test".to_owned(), "cargo test"),
            (
                "npm test && git add -A && git commit -m x".to_owned(),
                "npm test",
            ),
            (
                "cd app && npm test; echo done".to_owned(),
                "cd app && npm test",
            ),
            ("npm test || true".to_owned(), "npm test"),
            // From the first check of a chain to the last.
            (
                "ls && npm run lint && npm run fmt && npm test && git push".to_owned(),
                "npm run lint && npm run fmt && npm test",
            ),
            // Of two statements the end of the last one is known.
            ("npm run lint\nnpm test".to_owned(), "npm test"),
        ] {
            assert!(is_check(&command), "{command}");
            assert_eq!(check_in(&command), check, "{command}");
            // What a person allows is named whole.
            assert_ne!(checked(&command), checked(check), "{command}");
        }
        for whole in ["npm run lint && npm test", "cd a && CI=1 npm test", "ls"] {
            assert_eq!(check_in(whole), whole);
        }
        // The journal cut this one: the word at its end can have gone on.
        let cut = format!("echo {}\nnpm test -- a", "x".repeat(481));
        assert_eq!((cut.chars().count(), is_check(&cut)), (500, false));
        assert!(is_check(&format!("{cut}b")));
    }

    #[test]
    fn the_check_of_a_longer_command_ends_as_its_end_or_its_output_says() {
        use CheckResult::{Failed, Passed, Untold};
        let (pass, fail) = (
            "ℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\n",
            "ℹ pass 1\nℹ fail 1\nℹ cancelled 0\n",
        );
        // Two suites of which each says how it ended, and two of which the end of the second is cut off.
        let twice = format!("{pass}ℹ duration_ms 81.4\n{pass}ℹ duration_ms 95.2\n");
        let cut = format!("{pass}ℹ duration_ms 81.4\nℹ duration_ms 95.2\n");
        const CARGO: &str = "running 5 tests\ntest result: ok. 5 passed; 0 failed; 0 ignored\n";
        // A run of tests that passed, one of Playwright that did not, and what an earlier run left in a file.
        let played = "\n  1 failed\n    a.spec.ts:3:1 › two ───\n  1 skipped\n  4 passed (1.1s)\n";
        let (then, both) = (format!("{pass}{played}"), format!("{fail}{pass}"));
        let old = format!("{pass}ℹ duration_ms 81.4\nℹ duration_ms 95.2\n");
        let table = "------|-----|\nFile  | %   | a\n------|-----|\n";
        let gone = format!("bash: line 1: cd: web: No such file or directory\n{pass}");
        let cut_off = |command: &str| format!("{command}{}", "x".repeat(500 - command.len()));
        let commits = cut_off("npm test 2>&1 | tail -5 && git add -A && git commit -m \"");
        let types = cut_off("npx tsc --noEmit | head -5; cat > a.ts <<'EOF'\n// ");
        let coded_off = cut_off("npm test > a.log; echo \"test $?\"; cat > a.ts <<'EOF'\n// ");
        let locked = "fatal: Unable to create '.git/index.lock': Read-only file system\n";
        let error = "error: test failed, to rerun pass `--lib`\n";
        let commit = "npm test && git add -A && git commit -m x";
        let script = "set -e\nnpm ci\nnpm test";
        for (command, exit, output, result) in [
            // The end is the one of the check.
            ("npm test", 0, fail, None),
            ("npm test", 1, pass, None),
            ("npm run lint && npm test", 1, "", None),
            ("cat > a <<E\nE\nnpm test", 1, "", None),
            // A chain that ends with 0 passed every part of it.
            (commit, 0, "", None),
            ("git diff && npm test", 0, "", None),
            (script, 0, "", None),
            // Another end can be the one of another part. git says 128 when it could not work at all.
            (commit, 1, "", Some(Untold)),
            (commit, 1, pass, Some(Untold)),
            (commit, 1, fail, Some(Failed)),
            (commit, 128, &format!("{pass}{locked}"), Some(Passed)),
            // The tests can call git too.
            (commit, 128, locked, Some(Untold)),
            (commit, 128, pass, Some(Untold)),
            (commit, 128, "", Some(Untold)),
            (commit, 128, fail, Some(Failed)),
            (
                commit,
                128,
                "fatal: no tag\nnpm error code 128",
                Some(Untold),
            ),
            // The git before the check ended the command, so the check never ran.
            (
                "git checkout main && npm test && git commit -m x",
                128,
                &format!("{pass}{locked}"),
                Some(Untold),
            ),
            (
                "set -e\ngit pull\nnpm test && git commit -m x",
                128,
                &format!("{pass}{locked}"),
                Some(Untold),
            ),
            ("npm test && npm run deploy", 128, pass, Some(Untold)),
            ("git diff && npm test", 128, "", Some(Untold)),
            (script, 1, "", Some(Untold)),
            (script, 1, fail, Some(Failed)),
            // What runs after it whatever it says, or takes its output, ends the command.
            ("npm test; echo done", 0, "", Some(Untold)),
            ("npm test; git status --short", 0, pass, Some(Passed)),
            // Such a line can be the one of a later step in the script of the check.
            (
                "npm test; git status --short",
                0,
                &format!("{pass}[warn] Code style issues found in the above file.\n"),
                Some(Untold),
            ),
            (
                "npm test; echo done",
                0,
                &format!("{pass}done\n"),
                Some(Untold),
            ),
            ("npm test; echo done", 0, fail, Some(Failed)),
            ("npm test || true", 0, "", Some(Untold)),
            ("npm test || true", 0, fail, Some(Failed)),
            // A number is no summary, and a summary knows only of the tests.
            ("npm test || true", 0, "2 seconds passed", Some(Untold)),
            (
                "cargo test; echo done",
                0,
                &format!("test result: ok. 5 passed; 0 failed\n{error}"),
                Some(Untold),
            ),
            (
                "pytest; echo done",
                0,
                "5 passed, 2 errors in 0.4s",
                Some(Failed),
            ),
            // Nobody knows what else a program behind it took away.
            ("npm test | grep pass", 0, pass, Some(Untold)),
            ("npm test 2>&1 | tee log", 0, pass, Some(Passed)),
            ("npm test && npm run lint; echo done", 0, pass, Some(Untold)),
            ("npm test | grep -c fail", 0, "", Some(Untold)),
            ("npm test | grep -c fail", 1, "", Some(Untold)),
            (
                "npm test && npm run test:e2e; echo done",
                0,
                pass,
                Some(Untold),
            ),
            // Behind a filter tests need their summary.
            ("npm test 2>&1 | tail -5", 0, "", Some(Untold)),
            ("npm test 2>&1 | tail -5", 0, "..X.", Some(Untold)),
            ("npm test 2>&1 | tail -5", 0, pass, Some(Passed)),
            ("npm test 2>&1 | tail -5", 0, fail, Some(Failed)),
            ("npm test 2>&1 | tail -5", 0, error, Some(Untold)),
            ("pytest -q | head -1", 0, ".F.. [100%]", Some(Untold)),
            ("npm test | head -1", 0, "5 passing (12ms)", Some(Untold)),
            ("npm test | head -n 9", 0, "5 passing (12ms)", Some(Passed)),
            ("npm test | head -c 9", 0, "5 passing (12ms)", Some(Untold)),
            ("npm test | head | tail -1", 0, pass, Some(Untold)),
            (
                "npm test | head -900",
                0,
                &format!("{}\n{pass}", "x".repeat(super::KEPT)),
                Some(Untold),
            ),
            ("npm run lint && npm test | tail", 0, pass, Some(Passed)),
            (
                "npm test && npm run lint | tail",
                0,
                &format!("{pass}3 files have no header"),
                Some(Untold),
            ),
            (
                "npm test && npm run lint | tail",
                0,
                &format!("{pass}\n> x@1.0.0 lint\n> eslint .\n\n"),
                None,
            ),
            // Claude Code leaves out the empty lines at both ends, which are the first ones of npm.
            ("npm run lint 2>&1 | head -1", 0, "", Some(Untold)),
            (
                "npm run lint 2>&1 | head -4",
                0,
                "> x@1.0.0 lint\n> eslint .\n",
                Some(Untold),
            ),
            (
                "npm run lint 2>&1 | head -5",
                0,
                "> x@1.0.0 lint\n> eslint .\n",
                None,
            ),
            ("npx tsc | head -3", 0, "", None),
            // Silence says nothing where the errors are not seen, and of a program that is not there.
            ("cargo build 2>a.log | tail -20", 0, "", Some(Untold)),
            ("cargo build > a.log 2>&1 | tail", 0, "", Some(Untold)),
            ("cargo build &> a.log | tail", 0, "", Some(Untold)),
            ("npx tsc 2>/dev/null | head -5", 0, "", Some(Untold)),
            ("cargo build 2>a.log", 0, "", None),
            (
                "npm run lint 2>&1 | tail -5",
                0,
                "\n> x@1.0.0 lint\n> eslint .\n\nsh: 1: eslint: not found\n",
                Some(Untold),
            ),
            (
                "npm run lint 2>&1 | tail -5",
                0,
                "\n> x@1.0.0 lint\n> prettier --check .\n\n[warn] Code style issues found in 2 files.\n",
                Some(Untold),
            ),
            (
                "cd /b && npx tsc | tail -3",
                0,
                "\nShell cwd was reset to /a\n",
                None,
            ),
            (
                "cd /b && npm test 2>&1 | tail -5",
                0,
                &format!("{pass}\nShell cwd was reset to /a\n"),
                Some(Passed),
            ),
            // An earlier run stands in a file, with no name before its lines.
            (
                "pytest -q > a.log; grep -h passed a.log b.log",
                0,
                "7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "pytest -q > a.log; git --no-pager show HEAD:b.txt | tail -1",
                0,
                "7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "pytest -q > a.log; git -C a diff b.txt",
                0,
                " 7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "pytest -q > a.log; while read l; do echo \"$l\"; done < b.log",
                0,
                "7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "pytest -q > a.log; x=$(tail -1 b.log); echo \"$x\"",
                0,
                "7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "pytest -q > a.log; find . -name '*.log' -exec sh -c 'tail -1 $0' {} \\;",
                0,
                "7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "npm test | tail -5; grep -rn TODO src docs; git diff --stat",
                0,
                pass,
                Some(Passed),
            ),
            // What a check puts into a file is not seen, whatever stands in the output.
            (
                "pytest -q > a.log; grep -e passed -e failed b.log",
                0,
                "7 passed in 0.10s\n",
                Some(Untold),
            ),
            (
                "pytest -q > a.log; rg passed /tmp/b",
                0,
                "1 failed, 7 passed in 0.10s\n",
                Some(Untold),
            ),
            ("npm test > a.log; echo done", 0, pass, Some(Untold)),
            ("npm test | tail -5; grep -c x a.txt", 0, pass, Some(Passed)),
            (
                "npm test | tail -5; grep -e a -e b a.log",
                0,
                pass,
                Some(Untold),
            ),
            (
                "npm test | tail -5; grep --color always a a.log",
                0,
                pass,
                Some(Untold),
            ),
            (
                "npm test | tail -5; grep -A 2 TODO a.md b.ts",
                0,
                pass,
                Some(Passed),
            ),
            (
                "npm test | tail -5; rg -g '*.log' x .",
                0,
                pass,
                Some(Passed),
            ),
            ("npm test | tail -5; rg x < a.log", 0, pass, Some(Untold)),
            // The command itself prints how it ended, wherever the output of the check is.
            (
                "npm test > a.log; echo $?; tail -3 a.log",
                0,
                "0\nx\n",
                Some(Passed),
            ),
            (
                "npm test > a.log; echo $?; tail -3 a.log",
                0,
                "1\nx\n",
                Some(Failed),
            ),
            (
                "npm test > a.log; echo $?; tail -3 a.log",
                0,
                "1\n0\n",
                Some(Untold),
            ),
            (
                "npm test > a.log; echo $?; grep -c x a.log",
                1,
                "0\n0\n",
                Some(Untold),
            ),
            (
                "npm test > a.log; echo \"= $? =\"; grep -c x a.log",
                1,
                "= 0 =\n0\n",
                Some(Passed),
            ),
            (
                "npx tsc > a.log; echo \"tsc=$?\" >> a.log; cat a.log",
                0,
                "tsc=0\n",
                Some(Untold),
            ),
            (
                "npx tsc | head -5; echo \"tsc $?\"",
                0,
                "tsc 0\n",
                Some(Untold),
            ),
            (
                "npx tsc | head -5; echo \"tsc ${pipestatus[1]}\"",
                0,
                "tsc 2\n",
                Some(Failed),
            ),
            ("git pull && npm test; echo $?", 0, "1\n", Some(Untold)),
            ("git pull && npm test; echo $?", 0, "0\n", Some(Passed)),
            ("git pull || npm test; echo $?", 0, "0\n", Some(Untold)),
            ("cd a && npm test; echo $?", 0, "1\n", Some(Failed)),
            ("npm test & echo $?", 0, "0\n", Some(Untold)),
            ("npm test; echo $?", 0, "0\n1\n", Some(Untold)),
            // Of a command that was cut the parts that are there are known.
            (&coded_off, 0, "test 0\nx\n", Some(Passed)),
            (&coded_off, 0, "test 2\nx\n", Some(Failed)),
            // An `echo` that need not run, and a file with such a line of an earlier run.
            (
                "npm test > a.log && echo \"exit $?\"; cat old.log",
                0,
                "exit 0\n",
                Some(Untold),
            ),
            (
                "if [ -d x ]\nthen\nnpm test > a.log\necho \"exit $?\"\nfi\ncat old.log",
                0,
                "exit 0\n",
                Some(Untold),
            ),
            (
                "npm test > a.log; echo \"exit $?\"; cat old.log",
                0,
                "exit 0\nexit 1\n",
                Some(Untold),
            ),
            (
                "npm test > a.log; echo \"exit $?\"; cat old.log",
                0,
                "exit 0\n",
                Some(Passed),
            ),
            // An earlier check failed, or can have failed: the pass of the last one does not hide it.
            (
                "npx tsc > a.log; echo \"tsc $?\"; npm test",
                0,
                "tsc 2\n",
                Some(Untold),
            ),
            (
                "npx tsc > a.log; echo \"tsc $?\"; npm test",
                0,
                "tsc 0\n",
                None,
            ),
            (
                "npx tsc > a.log; echo \"tsc $?\"; npm test > b.log; echo \"test $?\"",
                0,
                "tsc 2\ntest 0\n",
                Some(Untold),
            ),
            (
                "npx tsc > a.log; echo \"tsc $?\"; npm test > b.log; echo \"test $?\"",
                0,
                "tsc 2\ntest 1\n",
                Some(Failed),
            ),
            ("ls x > a.log; echo \"ls $?\"; npm test", 0, "ls 2\n", None),
            // Tests before it passed, so the check behind `||` did not run.
            (
                "npx mocha || npx jest",
                0,
                "  2 passing (4ms)\n",
                Some(Untold),
            ),
            (
                "node --test > a.log; cat a.log || npm test",
                0,
                "ℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\n",
                Some(Untold),
            ),
            // The command says so of another program.
            (
                "npm ci || echo '1 failed'; cargo build | tail -3",
                0,
                "npm error code ENOENT\n1 failed\n    Finished `dev` profile target(s) in 1.20s\n",
                Some(Untold),
            ),
            (
                "npm test 2>/dev/null || echo FAIL",
                0,
                "ℹ tests 2\nℹ pass 1\nℹ fail 1\nℹ cancelled 0\nFAIL\n",
                Some(Failed),
            ),
            ("npm run lint || echo failed", 0, "failed\n", Some(Untold)),
            // The empty line that says that no failure stands above is another program's.
            (
                "npx tsc > a.log; echo \"tsc $?\"; tail -1 a.log; npx playwright test | tail -1",
                0,
                "tsc 0\n\n  2 passed (768ms)\n",
                Some(Untold),
            ),
            (
                "pwd; npx playwright test | tail -2",
                0,
                "/w\n\n  2 passed (768ms)\n",
                Some(Passed),
            ),
            // Tests ran before the statement of the check, and nobody knows whether the check did.
            (
                "npx vitest run a; npx tsc > b.log && node --test",
                2,
                " Test Files  1 failed (1)\n      Tests  3 failed | 8 passed (11)\n   Start at  18:27:43\n   Duration  466ms\n",
                None,
            ),
            // PowerShell has the code of git where it finds no pytest.
            (
                "git status --short; pytest -q; echo \"exit $LASTEXITCODE\"",
                0,
                "exit 0\n",
                Some(Untold),
            ),
            (
                "cd web; pytest -q; echo \"exit $LASTEXITCODE\"",
                0,
                "exit 0\n",
                Some(Passed),
            ),
            // An `export` before the check does not fail.
            ("export CI=1 && npm test", 1, "", None),
            (
                "export CI=1 && npm test > a.log; echo \"exit $?\"",
                0,
                "exit 1\n",
                Some(Failed),
            ),
            ("export CI=1; git pull && npm test", 1, "", Some(Untold)),
            // What stands before them is no test.
            (
                "L=$(grep -n 'a b' c.ts | cut -d: -f1) && sed -i \"${L}d\" c.ts && npm test | grep fail",
                0,
                fail,
                Some(Failed),
            ),
            (
                "export PATH=/b:$PATH && npm test > a.log 2>&1; grep fail a.log",
                0,
                fail,
                Some(Failed),
            ),
            (
                "npx prettier --write a.ts; npx tsc --noEmit | head",
                0,
                "a.ts 79ms (unchanged)\n",
                None,
            ),
            (
                "cd /b && npx tsc | head -5; npx tsc -p x | head -5",
                0,
                "\n\nShell cwd was reset to /a",
                None,
            ),
            // A failure of others stands beside it.
            (
                "npm test -- a; npx jest; echo $?",
                0,
                &format!("{fail}0\n"),
                Some(Untold),
            ),
            ("npm test; echo $?", 0, &format!("{fail}0\n"), Some(Passed)),
            (
                "npm test 2>&1 | tail -5; echo \"exit: ${PIPESTATUS[0]}\"",
                0,
                &format!("{pass}exit: 1\n"),
                Some(Failed),
            ),
            (
                "npm test 2>&1 | tail -5; echo \"exit: ${PIPESTATUS[0]}\"",
                0,
                &format!("{pass}exit: 0\n"),
                Some(Passed),
            ),
            (
                "npm test; echo tests=$?",
                0,
                &format!("{pass}tests=2\n"),
                Some(Failed),
            ),
            ("npm test; echo $?", 0, &format!("{pass}1\n"), Some(Failed)),
            ("npm test; echo $?", 0, &format!("{pass}0\n"), Some(Passed)),
            // These runners say before their summary that the coverage was too low.
            (
                "pytest -q | tail -1",
                0,
                "3 passed in 0.12s\n",
                Some(Untold),
            ),
            (
                "pytest -q | tail -2",
                0,
                "...   [100%]\n3 passed in 0.12s\n",
                Some(Passed),
            ),
            // The line before it is of another command.
            (
                "pwd && pytest -q | tail -1",
                0,
                "/w\n3 passed in 0.12s\n",
                Some(Untold),
            ),
            (
                "pwd && pytest -q | tail -2",
                0,
                "/w\n.. [100%]\n3 passed in 0.12s\n",
                Some(Passed),
            ),
            (
                "pwd && pytest -q | tail -3",
                0,
                "/w\n3 passed in 0.12s\n",
                Some(Passed),
            ),
            (
                "pytest -q | tail -3",
                0,
                "3 passed in 0.12s\n",
                Some(Untold),
            ),
            (
                "pytest -q | tail -4",
                0,
                "3 passed in 0.12s\n",
                Some(Passed),
            ),
            // A filter hides the end of the tests before the check whose exit code is printed.
            (
                "pytest -q 2>&1 | head -20 && npx tsc --noEmit; echo \"exit $?\"",
                0,
                "1 failed, 3 passed in 0.12s\nexit 0\n",
                Some(Failed),
            ),
            (
                "pytest -q 2>&1 | head -20 && npx tsc --noEmit; echo \"exit $?\"",
                0,
                "4 passed in 0.12s\nexit 0\n",
                Some(Untold),
            ),
            (
                "pytest -q && npx tsc --noEmit; echo \"exit $?\"",
                0,
                "4 passed in 0.12s\nexit 0\n",
                Some(Passed),
            ),
            // The error of another file stands above the lines that are shown.
            (
                "npm run lint:fix --silent 2>&1 | tail -3",
                0,
                "a.js 8ms\nb.js 8ms (unchanged)\nc.js 1ms (unchanged)\n",
                Some(Untold),
            ),
            (
                "ruff format . 2>&1 | tail -1",
                0,
                "2 files left unchanged\n",
                Some(Untold),
            ),
            (
                "ruff format . 2>&1 | tail -5",
                0,
                "2 files left unchanged\n",
                None,
            ),
            // Another part of the command says that it went well.
            (
                "npx tsc --noEmit | tail -1 && npx vite build",
                0,
                "    Property 'x' is missing in type 'A'.\n✓ built in 1.20s\n",
                Some(Untold),
            ),
            (
                "npx tsc --noEmit | tail -1 && npx prettier --write a.ts",
                0,
                "    Property 'x' is missing in type 'A'.\na.ts 8ms\n",
                Some(Untold),
            ),
            ("npx tsc --noEmit | tail -1 && git add -A", 0, "", None),
            (
                "cargo build --release 2>&1 | tail -3 && cp a b",
                0,
                "   Compiling a v0.1.0\n    Finished `release` profile [optimized] target(s) in 2m 53s\n",
                None,
            ),
            (
                "npx tsc --noEmit --pretty false | tail -1 && npx prettier --check .",
                0,
                "  Property 'x' is missing in type 'A' but required in type 'B'.\nChecking formatting...\nAll matched files use Prettier code style!\n",
                Some(Untold),
            ),
            (
                "npx tsc --noEmit | tail -1 && echo 'Found 0 errors.'",
                0,
                "  Property 'x' is missing in type 'A'.\nFound 0 errors.\n",
                Some(Untold),
            ),
            (
                "npx tsc --noEmit | tail -1 && cat build.log",
                0,
                "    Property 'x' is missing in type 'A'.\n✓ built in 1.20s\n",
                Some(Untold),
            ),
            // `--fail-on-flaky-tests`
            (
                "npx playwright test | tail",
                0,
                "\n  1 flaky\n    a › b\n  1 passed (1.1s)\n",
                Some(Untold),
            ),
            (
                "npm test 2>&1 | tail -5",
                0,
                "Test Suites: 1 passed, 1 total\nTests:       5 passed, 5 total\n\
                 Snapshots:   0 total\nTime:        1 s\nRan all test suites.\n",
                Some(Untold),
            ),
            (
                "npm test 2>&1 | tail -7",
                0,
                "PASS ./a.test.js\n\nTest Suites: 1 passed, 1 total\nTests:       5 passed, 5 total\n\
                 Snapshots:   0 total\nTime:        1 s\nRan all test suites.\n",
                Some(Passed),
            ),
            ("npm test | tail -5; rg passed logs", 0, pass, Some(Passed)),
            (
                "npm test | tail -5; grep passed a.log",
                0,
                pass,
                Some(Untold),
            ),
            // The other checks say what is wrong. The end of a filter counts for less.
            ("npx tsc --noEmit | head -5", 0, "", None),
            ("npm run typecheck | head -2", 0, "> x\n> tsc", Some(Untold)),
            (
                "npx tsc --noEmit | head -5",
                0,
                "a.ts(1,2): error TS2322: x",
                Some(Untold),
            ),
            ("npm run build 2>&1 | tail -5", 0, "built in 1.2s", None),
            ("npm run build; echo done", 0, pass, Some(Untold)),
            // Of the tests in a statement before it the output says how they ended, and not whose the
            // numbers are.
            ("npm test; npm run lint", 0, fail, Some(Untold)),
            ("npm test; npm run lint", 0, pass, None),
            ("npm test; npm run lint", 1, fail, None),
            ("npm test; npm run lint && git push", 1, fail, Some(Untold)),
            (
                "npm test | tail -5; npx tsc --noEmit | head -9",
                0,
                fail,
                Some(Untold),
            ),
            (
                "npm test | tail -5; npx tsc --noEmit | head -9",
                0,
                pass,
                None,
            ),
            // The output ends with what the last tests say of themselves.
            (
                "npm test -- a\nnpm test -- b | tail -5",
                0,
                fail,
                Some(Failed),
            ),
            (
                "npm test -- a\nnpm test -- b | tail -4",
                0,
                fail,
                Some(Untold),
            ),
            ("npm run lint; npm test | tail -5", 0, fail, Some(Failed)),
            // A check that runs no tests did not fail with those of another program.
            ("npx tsc --noEmit && npm run e2e", 1, played, Some(Untold)),
            ("npx tsc --noEmit && npx playwright test", 1, played, None),
            ("npx playwright test | tail -5", 0, played, Some(Failed)),
            // Nor did tests that another program ran after them.
            ("npm test && npm run e2e", 1, &then, Some(Untold)),
            ("npm test && npm run e2e", 1, fail, Some(Untold)),
            ("npm test && npx playwright test", 1, &then, None),
            ("npm run e2e; npm test | tail -5", 0, &both, Some(Untold)),
            ("npm run e2e; npm test", 0, &both, None),
            // The second run passed.
            ("npm test || npm test", 0, &both, Some(Untold)),
            // A file can hold the end of an earlier run.
            ("tail old.tap; node --test | tail -1", 0, &old, Some(Untold)),
            ("tail old.tap; npm test | tail -5", 0, &twice, Some(Passed)),
            ("npm test | tail -1; cat old.log", 0, pass, Some(Untold)),
            ("npm test; cat old.log", 0, fail, Some(Untold)),
            (
                "npm test | tail -1; grep -E '^#' old",
                0,
                pass,
                Some(Untold),
            ),
            ("npm test | tail; grep -n pass a.md", 0, pass, Some(Passed)),
            ("npm test | tail; sed -n 1,9p a.mjs", 0, pass, Some(Passed)),
            // This one has what the check itself wrote.
            (
                "npm test > a.log 2>&1; tail -5 a.log",
                0,
                pass,
                Some(Passed),
            ),
            (
                "npm test > a.log 2>&1; tail -5 a.log",
                0,
                fail,
                Some(Failed),
            ),
            (
                "npm test | tee 'a.log' | tail -1; cat a.log",
                0,
                pass,
                Some(Passed),
            ),
            ("npm test >> a.log; tail -5 a.log", 0, pass, Some(Untold)),
            // It has more than its last lines there when another step says something at its end.
            (
                "npm test > a.log 2>&1; tail -5 a.log",
                0,
                &format!("{pass}The docs are old\n"),
                Some(Untold),
            ),
            (
                "npm run e2e; npm test > a.log 2>&1; tail -5 a.log",
                0,
                pass,
                Some(Passed),
            ),
            ("npm test > a.log; grep -E 'ℹ' a.log", 0, pass, Some(Untold)),
            // The log of an earlier run, wherever its name stands.
            (
                "npm test > a.log; tail -5 b.log 2>/dev/null",
                0,
                pass,
                Some(Untold),
            ),
            ("npm test > a.log; tail -5 < b.log", 0, pass, Some(Untold)),
            ("npm test > a.log; tail -5 < ./a.log", 0, pass, Some(Passed)),
            (
                "npm test > a.log; tail -5 'a.log' 2>&1",
                0,
                pass,
                Some(Passed),
            ),
            (
                "npm test > a.log; cd b; tail -5 a.log",
                0,
                pass,
                Some(Untold),
            ),
            (
                "for f in *.log; do tail -5 $f; done; npm test | tail -1",
                0,
                &old,
                Some(Untold),
            ),
            (
                "find . -name '*.log' -exec tail {} \\;; npm test | tail -1",
                0,
                &old,
                Some(Untold),
            ),
            (
                "ls *.log | xargs -n 1 tail; npm test | tail -1",
                0,
                &old,
                Some(Untold),
            ),
            (
                "echo \"$(tail -5 old.log)\"; npm test | tail -1",
                0,
                &old,
                Some(Untold),
            ),
            (
                "git show main:old.log; npm test | tail -1",
                0,
                &old,
                Some(Untold),
            ),
            (
                "echo \"$(date)\"; npm test | tail -1",
                0,
                pass,
                Some(Passed),
            ),
            (
                "ls | xargs rm -f; npm test | tail -1",
                0,
                pass,
                Some(Passed),
            ),
            // The check did not run, so its log is an older one.
            ("mkdir a && npm test > b; tail b", 0, pass, Some(Untold)),
            ("cd web && npm test > a; tail a", 0, pass, Some(Passed)),
            ("cd web && npm test > a; tail a", 0, &gone, Some(Untold)),
            ("cd web; npm test | tail", 0, &gone, Some(Passed)),
            // What it says of an error is not shown.
            ("npm test 2>/dev/null | tail -20", 0, pass, Some(Untold)),
            ("npm test 2>/dev/null | tail -20", 0, fail, Some(Failed)),
            // It runs on when its command is over.
            ("npm test &", 0, "", Some(Untold)),
            ("npm test > a.log 2>&1 & sleep 2", 0, "", Some(Untold)),
            ("npm test -- -t 'a & b' &> a.log", 0, "", None),
            // Nobody knows what stands behind the end that the journal cut off.
            (&commits, 0, "", Some(Untold)),
            (&commits, 0, pass, Some(Untold)),
            (&types, 0, "", Some(Untold)),
            // Another step of its script says something behind the tests, or only a report does.
            (
                "npm test | tail",
                0,
                &format!("{pass}The docs are old\n"),
                Some(Untold),
            ),
            (
                "npm test | tail -40",
                0,
                &format!("{pass}{table}"),
                Some(Passed),
            ),
            (
                "npm run e2e; npm test | tail -9",
                0,
                &format!("{pass}{table}"),
                Some(Untold),
            ),
            // npm goes on with the next package after one that failed.
            ("npm test --workspaces | tail -3", 0, pass, Some(Untold)),
            ("npm test --workspaces | tail -9", 0, pass, Some(Passed)),
            ("npm test -w a | tail -3", 0, pass, Some(Passed)),
            (
                "npm test --workspace=a --workspace=b | tail -3",
                0,
                pass,
                Some(Untold),
            ),
            ("npm run lint -ws | tail -1", 0, "ok", Some(Untold)),
            ("npm test --workspaces", 0, "", None),
            ("npm run lint; npm run e2e", 0, fail, Some(Untold)),
            ("npm run build | tail", 0, fail, Some(Failed)),
            ("npm test && npm run lint; date", 0, fail, Some(Failed)),
            // A pass has to be the one of the check: another suite can have said it.
            (
                "npm test -- a\nnpm test -- b | tail",
                0,
                &twice,
                Some(Passed),
            ),
            (
                "npm test -- a\nnpm test -- b | tail -5",
                0,
                pass,
                Some(Passed),
            ),
            (
                "npm test -- a\nnpm test -- b | tail -4",
                0,
                pass,
                Some(Untold),
            ),
            ("npm test -- a\nnpm test -- b | tail", 0, &cut, Some(Untold)),
            (
                "npm test -- a\nnpm test -- b | tail -c 9",
                0,
                pass,
                Some(Untold),
            ),
            (
                "npm test -- a && npm test -- b | tail",
                0,
                &twice,
                Some(Passed),
            ),
            (
                "npm test -- a && npm test -- b | tail -1",
                0,
                pass,
                Some(Untold),
            ),
            ("npm test -- a && npm test -- b", 0, "", None),
            ("npm test -- a; npm test -- b", 0, &cut, None),
            ("npm run e2e; npm test | tail", 0, &twice, Some(Passed)),
            ("npm run e2e; npm test | tail", 0, &cut, Some(Untold)),
            ("npm run e2e; npm test > log | tail", 0, pass, Some(Untold)),
            (
                "npm run e2e; npm test 2>/dev/null | tail",
                0,
                pass,
                Some(Untold),
            ),
            ("npm run e2e; cargo test | tail -5", 0, CARGO, Some(Passed)),
            ("npm run e2e; cargo test | tail -1", 0, CARGO, Some(Untold)),
            (
                "./ci.sh; npm test | tail",
                0,
                &format!("{pass}done"),
                Some(Untold),
            ),
            ("npm test | tail; npm run e2e", 0, pass, Some(Untold)),
            ("npm test; node test/e2e.mjs", 0, pass, Some(Untold)),
            // What is known for something else has no summary.
            (
                "npm test | tail; node src/cli.mjs list",
                0,
                pass,
                Some(Passed),
            ),
            (
                "npm ci; npm test | tail; git status",
                0,
                &format!("{pass}M a"),
                Some(Untold),
            ),
            (
                "npm ci; node --test | tail; git status",
                0,
                &format!("{pass}M a"),
                Some(Passed),
            ),
            (
                "npm ci; node --test | tail; git status",
                0,
                &format!("{pass}ℹ Error: 50% line coverage does not meet threshold of 90%.\nM a"),
                Some(Untold),
            ),
            (
                "npx prettier --check a.test.mjs; npm test; ls",
                0,
                pass,
                Some(Passed),
            ),
            ("npm test; if ($?) { npm run lint }", 0, pass, Some(Passed)),
            ("npm test; if ($?) { npm run e2e }", 0, pass, Some(Untold)),
            ("npm test; Get-Content a.test.mjs", 0, pass, Some(Passed)),
            (
                "npm test; if [ -f a ]; then npm run e2e; fi",
                0,
                pass,
                Some(Untold),
            ),
        ] {
            let mut detail = json!({"kind": "command", "command": command, "exitCode": exit,
                                    "failed": exit != 0, "check": true, "output": output});
            tell(&mut detail);
            let said = result.map(|result| json!(result.word()));
            assert_eq!(
                detail.get("result"),
                said.as_ref(),
                "{command}: {exit} {output}"
            );
            let end = check_result(Some(exit), exit != 0);
            assert_eq!(check_result_of(&detail), result.unwrap_or(end), "{command}");
            let check = Check::of(&detail, 5, 7);
            assert_eq!(
                check.result(),
                result.unwrap_or(end),
                "{command}: {check:?}"
            );
            assert!(
                result.is_none() || !check.command.contains("tail"),
                "{check:?}"
            );
        }
        // While nobody told an end there is no result, whatever the output says so far.
        let mut detail = json!({"command": commit, "exitCode": null, "failed": false, "check": true,
                                "output": fail, "result": "failed"});
        tell(&mut detail);
        assert_eq!(check_result_of(&detail), Untold);
        assert_eq!(detail.get("result"), None);
    }

    #[test]
    fn a_backslash_hides_the_end_of_a_check_only_where_every_shell_says_so() {
        let both = |line: &str| [false, true].map(|windows| is_left_behind_on(line, windows));
        for line in [
            r"node --test 'it'\''s a & b.mjs'",
            r#"npm test -- -t "a \" & b""#,
            r#"pytest ".\tests\"; git status --short"#,
            r#"pytest ".\tests\"; & git status --short"#,
            r#"pytest ".\tests\" & git status --short"#,
            r"pytest .\tests\; git status --short",
        ] {
            assert_eq!(both(line), [false, true], "{line}");
        }
        for line in [
            r".\node_modules\.bin\vitest run 2>&1 | tail -5",
            r#"npx vitest run "src\a b & c""#,
            "npm test &> a.log",
        ] {
            assert_eq!(both(line), [false, false], "{line}");
        }
        for line in ["npm test &", r#"npm test -- "src\a" & sleep 1"#] {
            assert_eq!(both(line), [true, true], "{line}");
        }
        // A file whose name has a quote: its own check has its numbers.
        let command = r"node --test 'it'\''s a & b.mjs'";
        let output = "ℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\n";
        assert_eq!(
            tests_in(command, output),
            (!cfg!(windows)).then_some((2, 0))
        );
    }

    #[test]
    fn the_tests_of_a_statement_before_a_check_are_not_counted_as_its_own() {
        let (pass, fail) = (
            "\u{2139} pass 5\n\u{2139} fail 0\n\u{2139} cancelled 0\n",
            "\u{2139} pass 4\n\u{2139} fail 1\n\u{2139} cancelled 0\n",
        );
        let (twice, cut) = (
            pass.repeat(2),
            format!("{pass}\u{2139} duration_ms 1\n  }}"),
        );
        let cargo = "test result: ok. 5 passed; 0 failed; 0 ignored\n".repeat(2);
        let long = format!("{}\n{cargo}", "x".repeat(super::KEPT));
        // The first of its programs is not there any more, and an `echo` ends it.
        let end = "\ntest result: ok. 100 passed; 0 failed; 0 ignored\n=== Git status ===";
        let full = format!("{}{end}", "x".repeat(super::KEPT - end.len()));
        let title = "    a.spec.ts:3:1 › two ───────\n";
        let played = format!("\n  1 failed\n{title}  4 passed (1.1s)\n");
        let cut_list = format!("{}  4 passed (1.1s)\n", title.repeat(150));
        let hole = "\n  2 failed\n    a.sp\n\n... [812 characters truncated] ...\n\nec.ts\n\n  4 passed (1s)\n";
        let both = format!("{fail}{pass}");
        let ended = format!("{pass}\u{2139} skipped 0\n\u{2139} duration_ms 1\n").repeat(2);
        for (command, output, counts) in [
            ("npm test", fail, Some((4, 1))),
            ("npm run lint; npm test", fail, Some((4, 1))),
            ("npm run lint && npm test", pass, Some((5, 0))),
            ("npm test; npm run lint", pass, None),
            ("npm test; npm run lint", fail, None),
            ("npx jest a; npx jest b", &twice, Some((5, 0))),
            // A script can run several suites: both summaries can be the ones of the second.
            ("npm test -- a; npm test -- b", &twice, None),
            ("npm test -- a | tail -1; npm test", &twice, None),
            (
                "npm test -- a; npm test -- b | tail -5",
                &ended,
                Some((5, 0)),
            ),
            ("npm test -- a; npm test -- b | tail -8", &ended, None),
            ("npm test -- a; npm test -- b", pass, Some((5, 0))),
            ("npm test -- a; npm test -- b | tail -1", pass, None),
            ("npm test -- a; npm test -- b", &cut, None),
            ("npm run e2e; npm run lint", pass, None),
            ("npm run lint; npm run e2e", fail, None),
            // Of one statement with both they are its own.
            ("npm test && npx tsc", pass, Some((5, 0))),
            (
                "npx prettier -w a.test.ts && npm test && npx tsc",
                fail,
                Some((4, 1)),
            ),
            ("npm test -- a; npm test -- b", fail, Some((4, 1))),
            // Those of cargo are the sum of both.
            ("cargo test a; cargo test b", &cargo, None),
            ("cargo test", &cargo, Some((10, 0))),
            ("npm test && node a.mjs", pass, Some((5, 0))),
            // Of an output that is not whole nobody knows how many programs ran.
            (
                "cargo test; echo '=== Git status ==='; git status --short",
                &full,
                None,
            ),
            ("cargo test | tail -9", &cargo, None),
            ("cargo test", &long, None),
            ("cargo test | grep '^test result'", &cargo, Some((10, 0))),
            // The numbers are the sum of all that ran, or none.
            ("npm test && npx jest", &twice, Some((10, 0))),
            ("npm test && npx jest", fail, Some((4, 1))),
            ("npm test && npx jest", pass, None),
            ("npm test | tail && npx jest", &twice, None),
            ("npm test", &twice, Some((10, 0))),
            ("npm test | tail -20", &twice, None),
            ("npm test && npm run e2e", &twice, None),
            // Those of an earlier run stand in a file.
            ("tail old.log; npx jest", &both, Some((5, 0))),
            ("tail old.log; npm test", &both, None),
            ("npm test; cat old.log", &both, None),
            // A log that is shown again has the same run once more.
            ("npm test | tee a; tail a", &twice, Some((5, 0))),
            ("npm test | tee a; tail a", &both, None),
            ("npm test > a; tail a", pass, Some((5, 0))),
            ("npm test > a; tail a; tail a", &twice, Some((5, 0))),
            ("npm test > a; cat a", &twice, None),
            // A filter can leave out the lines that say of a failure, or the runs before the last one.
            ("npm test | grep pass", "ℹ pass 5\n", None),
            (
                "npm test | grep -E 'pass|fail'",
                "ℹ pass 5\nℹ fail 0\n",
                None,
            ),
            (
                "npm test | grep -E 'tests|pass|fail'",
                "ℹ tests 5\nℹ pass 5\nℹ fail 0\n",
                Some((5, 0)),
            ),
            (
                "npm test | grep -E 'tests|pass|fail'",
                "ℹ tests 6\nℹ pass 5\nℹ fail 0\n",
                None,
            ),
            ("npm test | grep passing", "  5 passing (12ms)\n", None),
            ("npm test | tail -3", "  5 passing (12ms)\n\n", Some((5, 0))),
            (
                "npm test | tail -1",
                "ok | 5 passed | 0 failed (12ms)\n",
                Some((5, 0)),
            ),
            ("npm test | tail -1", "5 passed\n", None),
            ("npm test", "5 passed\n", Some((5, 0))),
            ("npm test", "✔ shows 3 passed\n", None),
            ("npm test", "# tests 5\n# pass  5\n\n# ok\n", Some((5, 0))),
            ("npm test -w a -w b | tail -3", pass, None),
            (
                "npm test --workspace=a --workspace=b",
                &twice,
                Some((10, 0)),
            ),
            ("cargo test | grep 'test result: ok'", &cargo, None),
            (
                "cargo test --test a",
                &long[..super::KEPT + 49],
                Some((5, 0)),
            ),
            ("cargo test --test a --lib", &long[..super::KEPT + 49], None),
            ("npx playwright test", &played, Some((4, 1))),
            ("npx playwright test", &cut_list, None),
            (
                "npx playwright test | grep passed",
                "  4 passed (1.1s)\n",
                None,
            ),
            ("npm test", hole, None),
            // A package has one library.
            (
                "cargo test -p a --lib b 2>&1 | tail -3",
                "test result: ok. 2 passed; 0 failed; 0 ignored\n",
                Some((2, 0)),
            ),
            (
                "cargo test --lib b 2>&1 | tail -3",
                "test result: ok. 2 passed; 0 failed; 0 ignored\n",
                None,
            ),
            // A line that is not asked for has some of them.
            (
                "node --test | grep -E '^# (tests|pass|fail) '",
                "# tests 7\n# pass 5\n# fail 1\n",
                None,
            ),
            (
                "node --test | grep -E '^# (tests|pass|fail) '",
                "# tests 6\n# pass 5\n# fail 1\n",
                Some((5, 1)),
            ),
            (
                "cargo test 2>&1 | grep -E 'test result.*FAILED|^error:'",
                "test result: FAILED. 1 passed; 1 failed; 0 ignored\nerror: test failed\n",
                None,
            ),
            (
                "cargo test 2>&1 | grep -E '^test result:|^error:'",
                "test result: FAILED. 1 passed; 1 failed; 0 ignored\nerror: test failed\n",
                Some((1, 1)),
            ),
            // The tests of a run whose coverage was too low.
            ("pytest -q | tail -1", "3 passed in 0.12s\n", Some((3, 0))),
            (
                "pytest -q > a.log; rg passed b",
                "7 passed in 0.10s\n",
                None,
            ),
            // Those of an earlier run stand in a file, whatever stands before them.
            (
                "pytest -q > a.log; grep -h passed a.log b.log",
                "7 passed in 0.10s\n",
                None,
            ),
            (
                "pytest -q > a.log; grep -rn passed logs",
                "logs/b.log:3:=== 7 passed in 0.10s ===\n",
                None,
            ),
            (
                "pytest -q > a.log; git -c a=b show HEAD:b.txt",
                "7 passed in 0.10s\n",
                None,
            ),
            // Snapshots are no tests.
            (
                "npx jest | tail -3",
                "Snapshots:   2 passed, 2 total\nTime:        1 s\nRan all test suites.\n",
                None,
            ),
            (
                "npx jest",
                "Test Suites: 1 passed, 1 total\nTests:       5 passed, 5 total\n\
                 Snapshots:   2 passed, 2 total\n",
                Some((5, 0)),
            ),
            (
                "npx vitest run",
                " Test Files  1 failed (1)\n      Tests  4 failed (4)\n",
                Some((0, 4)),
            ),
        ] {
            assert_eq!(tests_in(command, output), counts, "{command}: {output}");
        }
    }

    #[test]
    fn a_command_is_told_with_the_other_tests_that_can_have_failed_in_it() {
        let (pass, fail) = (
            "\u{2139} pass 5\n\u{2139} fail 0\n\u{2139} cancelled 0",
            "\u{2139} pass 4\n\u{2139} fail 1\n\u{2139} cancelled 0",
        );
        let both = "npm test; npm run lint";
        let coded = "npx tsc > a.log; echo \"tsc $?\"; npm test > b.log; echo \"test $?\"";
        let coded_part = "npx tsc > a.log; echo \"tsc $?\"; npm test > b.log";
        for (command, output, told) in [
            (both, fail, Some(both)),
            (both, pass, None),
            (both, "", None),
            (
                "ls\ncd a && npm test | tail -5; ls; npx tsc | head -5; echo",
                fail,
                Some("cd a && npm test | tail -5; ls; npx tsc"),
            ),
            // Of two suites a pass can be the one of the other.
            ("npm test -- a; npm test -- b", pass, None),
            ("npm run e2e; npm test; npm run lint", pass, None),
            ("npm test | tail -1; npm run lint; npm run e2e", pass, None),
            // The last tests say of themselves that they failed.
            ("npm test -- a; npm test -- b", fail, None),
            (
                "npm test -- a; npm test -- b",
                &format!("{fail}\n{fail}"),
                Some("npm test -- a; npm test -- b"),
            ),
            (
                "npm test -- a; npm test -- b",
                &format!("{fail}\n{pass}"),
                Some("npm test -- a; npm test -- b"),
            ),
            ("npm run lint; npm test", fail, None),
            ("npm test && npm run lint", fail, None),
            ("npm test; echo done", fail, None),
            (
                "ls && npm test && npm run e2e | tail -5; echo",
                fail,
                Some("npm test && npm run e2e"),
            ),
            (
                "npm run lint; npm run e2e",
                fail,
                Some("npm run lint; npm run e2e"),
            ),
            // A file can have said it, or the first one of two runs of which the second passed.
            ("cat old.log; npm run lint", fail, None),
            ("npm test; cat old.log", fail, None),
            ("npm test || npm test", &format!("{fail}\n{pass}"), None),
            // The command prints itself how each of them ended.
            (coded, "tsc 2\ntest 0\n", Some(coded_part)),
            (coded, "tsc 2\ntest 1\n", Some(coded_part)),
            (coded, "tsc 0\ntest 1\n", None),
            (coded, "test 1\n", None),
            (
                "npm test -- a; echo \"a $?\"; npm test -- b; echo \"b $?\"",
                &format!("{pass}\na 0\n{fail}\nb 1\n"),
                None,
            ),
            (
                "npm test -- a; echo \"a $?\"; npm test -- b; echo \"b $?\"",
                &format!("{fail}\na 1\n{pass}\nb 0\n"),
                Some("npm test -- a; echo \"a $?\"; npm test -- b"),
            ),
            (
                "ls; cd a && npm run lint && npx tsc | head; echo ${PIPESTATUS[0]}; npm test",
                &format!("1\n{pass}"),
                Some("cd a && npm run lint && npx tsc | head; echo ${PIPESTATUS[0]}; npm test"),
            ),
        ] {
            let told = told.map(|all| (all, true));
            assert_eq!(failed_with_others(command, output), told, "{command}");
        }
        // The tests did not run where git ended the statement, and nobody can tell.
        let pulled = "git pull && npm test; echo \"tests $?\"; npm run lint";
        assert_eq!(
            failed_with_others(
                pulled,
                "fatal: Not possible to fast-forward, aborting.\ntests 128\n"
            ),
            Some(("npm test; echo \"tests $?\"; npm run lint", false))
        );
        // Only from the check that failed on.
        let korean =
            "npx vitest run 한글.test.ts; npx tsc; echo \"tsc $?\"; npm test; echo \"test $?\"";
        assert_eq!(
            failed_with_others(korean, &format!("{pass}\ntsc 2\n{pass}\ntest 0\n")),
            Some(("npx tsc; echo \"tsc $?\"; npm test", true))
        );
        // The numbers are those of both, when the output has both.
        let (one, other) = ("1 failed, 3 passed in 0.12s\n", "7 passed in 0.10s\n");
        for (command, output, counts) in [
            ("pytest a; pytest b", format!("{one}{other}"), Some((10, 1))),
            ("pytest a | tail; pytest b", format!("{one}{other}"), None),
            ("pytest a; pytest b", one.to_owned(), None),
            ("pytest a; ruff check", one.to_owned(), Some((3, 1))),
            // Only what is told is counted: without the first tests, which stand before the check that failed.
            (
                "pytest a; ruff check .; echo \"lint $?\"; pytest b",
                format!("{other}lint 1\n{one}"),
                Some((3, 1)),
            ),
            // Nobody knows which tests failed, so all of them are told, and counted.
            (
                "pytest a; ruff check .; echo \"lint $?\"; pytest b; pytest c",
                format!("{other}lint 1\n{one}{other}"),
                Some((17, 1)),
            ),
        ] {
            assert_eq!(tests_in_all(command, &output), counts, "{command}");
        }
    }

    #[test]
    fn a_change_stands_before_the_check_at_the_end_of_its_command() {
        for (command, place) in [
            ("cat > a <<E\nE\nnpm test", 6),
            ("sed -i s/a/b/ a.ts && npm test", 6),
            // The check itself, or what runs after it, can have made the change.
            ("npm run lint -- --fix", 7),
            ("npm test && npm run format", 7),
            ("sed -i s/a/b/ a.ts && npm test && npm run format", 7),
            ("sed -i s/a/b/ a.ts", 7),
        ] {
            assert_eq!(place_of_change(7, command), place, "{command}");
        }
    }
}
