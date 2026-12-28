//! Command summaries (docs/extension.md section 4.12).
//!
//! `summary` of a `command` event is computed from the command text, in this order:
//!
//! 1. only notes: `Noted assumption: <key> = <value>`, `Noted 3 assumptions: <k1>, <k2>, <k3>`;
//! 2. notes chained after work: `<the other parts by rules 3 to 7> · noted <key>`;
//! 3. a heredoc writing a file: `Wrote <path> with a heredoc (<n> lines)` (`1 line` for one);
//! 4. a script fed to an interpreter: `Ran a <language> script (<n> lines): <first line>` (`1 line`
//!    for one);
//! 5. writing by redirection: `Wrote <path>`, `Appended to <path>`;
//! 6. several commands: `Ran <first command> and <n> more`;
//! 7. one command: `Ran <command>`.
//!
//! Each ends with ` (passed)` for a check that passed, ` (exit N)` or ` (failed)` for a failure
//! and nothing for another command that succeeded, and the whole line is cut to 140 characters.
//! A command that was not let through never ran: `Did not run <command> (not allowed)`.
//!
//! The summary is also a coded sentence (section 6.13). Its code names the rule; `count` holds
//! how the command ended (0 nothing to say, 1 passed, 2 `exit`, 3 failed) so that one catalog
//! entry per outcome (`<code>#=<count>`) holds the whole sentence in each language. The message
//! format selects on `count` alone, so a sentence with its own number of lines cannot select on
//! that number too: the one-line form of rules 3 and 4 has a code of its own (`...One`) whose
//! entries read "1 line" and take no `lines` argument; the other codes are only sent for a line
//! count other than 1.
use super::{
    checks::{CheckResult, check_result, check_result_of},
    kept::Kept,
    note,
};
use crate::{approval::LetThrough, coded, coded::Coded};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

/// The whole summary is at most this many characters.
const MAX: usize = 140;
/// The first command of a chain, and a single command.
const FIRST_MAX: usize = 80;
const ONE_MAX: usize = 120;
/// A command that was not let through, with room for the words around it.
const NOT_RUN_MAX: usize = 110;
/// A script's first line is shown when it has at most this many characters.
const SHORT_LINE: usize = 40;

// ---------------------------------------------------------------------------------------------
// Shell text

/// What stands before a part of a command line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Join {
    /// Nothing, `;` or a line break: it runs whatever came before it.
    Next,
    And,
    Or,
    Pipe,
}

/// A piece of a command line: what a shell runs as one command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Part {
    pub text: String,
    /// The number of lines in the body of its heredoc, when it has one.
    pub heredoc: Option<usize>,
    pub join: Join,
    /// Its place in the command, without the body of its heredoc.
    pub place: std::ops::Range<usize>,
}

fn word_start(prev: Option<char>) -> bool {
    prev.is_none_or(|c| c.is_whitespace() || matches!(c, ';' | '&' | '|' | '(' | ')'))
}

/// The delimiter after `<<` at `from` (just after the operator, which may be followed by `-`),
/// the index after it, and whether leading tabs of the body are ignored.
fn delimiter(chars: &[char], mut from: usize) -> Option<(String, usize, bool)> {
    let strip = chars.get(from) == Some(&'-');
    if strip {
        from += 1;
    }
    while chars.get(from).is_some_and(|c| matches!(c, ' ' | '\t')) {
        from += 1;
    }
    let mut word = String::new();
    let mut at = from;
    while let Some(&c) = chars.get(at) {
        match c {
            '\'' | '"' => {
                at += 1;
                while let Some(&inner) = chars.get(at) {
                    at += 1;
                    if inner == c {
                        break;
                    }
                    word.push(inner);
                }
            }
            '\\' => {
                at += 1;
                if let Some(&next) = chars.get(at) {
                    word.push(next);
                    at += 1;
                }
            }
            c if c.is_whitespace() || matches!(c, ';' | '|' | '&' | '<' | '>' | '(' | ')') => break,
            c => {
                word.push(c);
                at += 1;
            }
        }
    }
    (!word.is_empty()).then_some((word, at, strip))
}

/// Splits a command at `&&`, `||`, `;` and line breaks outside quotes, parentheses and heredoc
/// bodies, and also at a lone `|` when `pipes` is set. A heredoc body belongs to the part that
/// holds its `<<`. Empty parts are dropped.
pub(crate) fn split(command: &str, pipes: bool) -> Vec<Part> {
    let (places, chars): (Vec<usize>, Vec<char>) = command.char_indices().unzip();
    let place = |at: usize| places.get(at).copied().unwrap_or(command.len());
    let mut parts: Vec<Part> = Vec::new();
    // (index its part will have, delimiter, ignore leading tabs)
    let mut pending: Vec<(usize, String, bool)> = Vec::new();
    let mut depth = 0usize;
    let mut i = 0;
    // Where the part that is read begins, and what stands before it. After `&&` a line can break.
    let (mut from, mut join) = (0, Join::Next);
    let mut push = |parts: &mut Vec<Part>, from: usize, to: usize, next: Join| {
        let whole = &command[place(from)..place(to)];
        let text = whole.trim();
        if !text.is_empty() {
            let start = place(from) + whole.len() - whole.trim_start().len();
            parts.push(Part {
                text: text.to_owned(),
                heredoc: None,
                join: std::mem::replace(&mut join, next),
                place: start..start + text.len(),
            });
        }
    };
    while i < chars.len() {
        let c = chars[i];
        match c {
            '\\' => {
                i += 2;
                continue;
            }
            '\'' => {
                i += 1;
                while i < chars.len() {
                    i += 1;
                    if chars[i - 1] == '\'' {
                        break;
                    }
                }
                continue;
            }
            '"' => {
                i += 1;
                while i < chars.len() {
                    let inner = chars[i];
                    i += 1;
                    if inner == '\\' {
                        i += 1;
                    } else if inner == '"' {
                        break;
                    }
                }
                continue;
            }
            '#' if word_start((i > from).then(|| chars[i - 1])) && depth == 0 => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            // A here-string.
            '<' if chars[i..].starts_with(&['<', '<', '<']) => {
                i += 3;
                continue;
            }
            '<' if chars.get(i + 1) == Some(&'<') => {
                if let Some((word, next, strip)) = delimiter(&chars, i + 2) {
                    pending.push((parts.len(), word, strip));
                    i = next;
                    continue;
                }
            }
            ';' if depth == 0 => {
                push(&mut parts, from, i, Join::Next);
                i += 1;
                from = i;
                continue;
            }
            '&' | '|' if depth == 0 => {
                let double = chars.get(i + 1) == Some(&c);
                if double || (c == '|' && pipes) {
                    let next = match (c, double) {
                        ('&', _) => Join::And,
                        (_, true) => Join::Or,
                        _ => Join::Pipe,
                    };
                    push(&mut parts, from, i, next);
                    i += if double { 2 } else { 1 };
                    from = i;
                    continue;
                }
            }
            '\n' | '\r' if depth == 0 => {
                push(&mut parts, from, i, Join::Next);
                i += 1;
                if c == '\r' && chars.get(i) == Some(&'\n') {
                    i += 1;
                }
                // The bodies of the heredocs this line opened.
                for (index, word, strip) in std::mem::take(&mut pending) {
                    let mut lines = 0usize;
                    let mut body = String::new();
                    while i < chars.len() {
                        let end = chars[i..]
                            .iter()
                            .position(|&c| c == '\n')
                            .map_or(chars.len(), |p| i + p);
                        let line: String = chars[i..end].iter().collect();
                        i = (end + 1).min(chars.len());
                        let line = line.trim_end_matches('\r');
                        body.push('\n');
                        body.push_str(line);
                        let shown = if strip {
                            line.trim_start_matches('\t')
                        } else {
                            line
                        };
                        if shown == word {
                            break;
                        }
                        lines += 1;
                    }
                    if let Some(part) = parts.get_mut(index) {
                        part.text.push_str(&body);
                        part.heredoc = Some(lines);
                    }
                }
                from = i;
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    push(&mut parts, from, chars.len(), Join::Next);
    parts
}

/// A word or a redirection of a command line.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Tok {
    Word(String),
    /// An operator such as `>`, `>>`, `<<`, `2>`.
    Redirect(String),
}

/// The words of a command line without quotes; `None` when it holds a redirection.
pub(super) fn words(line: &str) -> Option<Vec<String>> {
    tokens(line)
        .into_iter()
        .map(|tok| match tok {
            Tok::Word(word) => Some(word),
            Tok::Redirect(_) => None,
        })
        .collect()
}

/// The words and redirections of a command line, with quotes removed. A word that is a whole
/// quoted string is kept as one word with its line breaks.
fn tokens(line: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = line.chars().peekable();
    let flush = |word: &mut Option<String>, out: &mut Vec<Tok>| {
        if let Some(w) = word.take() {
            out.push(Tok::Word(w));
        }
    };
    while let Some(c) = chars.next() {
        match c {
            c if c.is_whitespace() => flush(&mut word, &mut out),
            '>' | '<' => {
                let mut op = String::new();
                // A number before the operator is a file descriptor.
                if let Some(w) = word.take() {
                    if w.chars().all(|d| d.is_ascii_digit()) {
                        op.push_str(&w);
                    } else {
                        out.push(Tok::Word(w));
                    }
                }
                op.push(c);
                while let Some(&n) = chars.peek() {
                    if matches!(n, '>' | '<' | '-' | '&' | '|') && (n != '-' || c == '<') {
                        op.push(n);
                        chars.next();
                    } else {
                        break;
                    }
                }
                out.push(Tok::Redirect(op));
            }
            '\'' => {
                let body = word.get_or_insert_with(String::new);
                for inner in chars.by_ref() {
                    if inner == '\'' {
                        break;
                    }
                    body.push(inner);
                }
            }
            '"' => {
                let body = word.get_or_insert_with(String::new);
                while let Some(inner) = chars.next() {
                    match inner {
                        '"' => break,
                        '\\' => match chars.peek() {
                            Some(&n @ ('"' | '\\' | '`' | '$')) => {
                                body.push(n);
                                chars.next();
                            }
                            Some('\n') => {
                                chars.next();
                            }
                            _ => body.push('\\'),
                        },
                        other => body.push(other),
                    }
                }
            }
            '\\' => {
                let body = word.get_or_insert_with(String::new);
                match chars.peek() {
                    Some(&n @ (' ' | '"' | '\'' | '\\' | '$')) => {
                        body.push(n);
                        chars.next();
                    }
                    Some('\n') => {
                        chars.next();
                    }
                    _ => body.push('\\'),
                }
            }
            other => word.get_or_insert_with(String::new).push(other),
        }
    }
    flush(&mut word, &mut out);
    out
}

/// A command's words and its redirections `(operator, operand)`. The operand of a redirection
/// is the word after it; a `>&` or `<&` operand is a descriptor.
struct Line {
    words: Vec<String>,
    redirects: Vec<(String, String)>,
}

fn parse_line(first_line: &str) -> Line {
    let mut words = Vec::new();
    let mut redirects = Vec::new();
    let mut it = tokens(first_line).into_iter();
    while let Some(tok) = it.next() {
        match tok {
            Tok::Word(w) => words.push(w),
            Tok::Redirect(op) => {
                if let Some(Tok::Word(operand)) = it.next() {
                    redirects.push((op, operand));
                }
            }
        }
    }
    Line { words, redirects }
}

fn first_line(text: &str) -> &str {
    text.lines().next().unwrap_or("")
}

/// The program name of a word: no folder, no `.exe`, lower case.
fn program(word: &str) -> String {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
}

// ---------------------------------------------------------------------------------------------
// The rules

/// How a command ended, for the ending of a summary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    Quiet,
    Passed,
    Exit(i64),
    Failed,
    /// A check whose result nobody told.
    Untold,
}

/// A command that failed says so. One that did not says how the check in it ended, or that nobody
/// told it.
fn end_of(exit: Option<i64>, failed: bool, check: Option<CheckResult>) -> End {
    match (check_result(exit, failed), exit, check) {
        (CheckResult::Failed, Some(code), _) if code != 0 => End::Exit(code),
        (CheckResult::Failed, ..) | (.., Some(CheckResult::Failed)) => End::Failed,
        (.., Some(CheckResult::Untold)) => End::Untold,
        (.., Some(CheckResult::Passed)) => End::Passed,
        (.., None) => End::Quiet,
    }
}

impl End {
    fn suffix(self) -> String {
        match self {
            End::Quiet => String::new(),
            End::Passed => " (passed)".to_owned(),
            End::Exit(code) => format!(" (exit {code})"),
            End::Failed => " (failed)".to_owned(),
            End::Untold => " (result not told)".to_owned(),
        }
    }

    fn count(self) -> i64 {
        match self {
            End::Quiet => 0,
            End::Passed => 1,
            End::Exit(_) => 2,
            End::Failed => 3,
            End::Untold => 4,
        }
    }
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let mut kept: String = text.chars().take(max.saturating_sub(1)).collect();
        kept.push('…');
        kept
    }
}

/// A line break shown as `⏎`.
fn flatten(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("⏎")
}

/// What a rule found: the sentence and its arguments.
struct Said {
    form: Form,
    args: Value,
    text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
    Noted,
    NotedMany,
    RanNoted,
    Heredoc,
    HeredocAppend,
    HeredocOne,
    HeredocAppendOne,
    Script,
    ScriptFirst,
    ScriptOne,
    ScriptFirstOne,
    Write,
    Append,
    Several,
    Ran,
}

/// Rule 3: `cat > <path> <<…`, `cat <<… > <path>`, `tee <path> <<…`.
fn heredoc_file(part: &Part) -> Option<Said> {
    let lines = part.heredoc?;
    let line = parse_line(first_line(&part.text));
    let name = program(line.words.first()?);
    let heredoc = line
        .redirects
        .iter()
        .any(|(op, _)| op == "<<" || op == "<<-");
    if !heredoc {
        return None;
    }
    let (path, append) = match name.as_str() {
        "cat" => {
            let (op, path) = line
                .redirects
                .iter()
                .find(|(op, _)| op == ">" || op == ">>")?;
            (path.clone(), op == ">>")
        }
        "tee" => {
            let append = line.words.iter().any(|w| w == "-a" || w == "--append");
            let path = line.words.iter().skip(1).find(|w| !w.starts_with('-'))?;
            (path.clone(), append)
        }
        _ => return None,
    };
    let verb = if append { "Appended to" } else { "Wrote" };
    Some(if lines == 1 {
        Said {
            form: if append {
                Form::HeredocAppendOne
            } else {
                Form::HeredocOne
            },
            args: json!({ "path": path }),
            text: format!("{verb} {path} with a heredoc (1 line)"),
        }
    } else {
        Said {
            form: if append {
                Form::HeredocAppend
            } else {
                Form::Heredoc
            },
            args: json!({ "path": path, "lines": lines }),
            text: format!("{verb} {path} with a heredoc ({lines} lines)"),
        }
    })
}

/// The language of an interpreter and the flags that give it a script inline.
fn interpreter(name: &str) -> Option<(&'static str, &'static [&'static str])> {
    Some(match name {
        "python" | "python3" | "python2" | "py" => ("Python", &["-c"]),
        "node" | "nodejs" => ("Node", &["-e", "--eval", "-p", "--print"]),
        "bash" | "sh" | "zsh" | "dash" => ("shell", &["-c"]),
        "ruby" => ("Ruby", &["-e"]),
        "perl" => ("Perl", &["-e", "-E"]),
        "pwsh" | "powershell" => ("PowerShell", &["-command", "-c"]),
        _ => return None,
    })
}

/// Rule 4: a script fed to an interpreter.
fn script(part: &Part) -> Option<Said> {
    // A script given inline may span lines inside its quotes; a heredoc's body follows the line.
    let line = parse_line(if part.heredoc.is_some() {
        first_line(&part.text)
    } else {
        &part.text
    });
    let mut words = line.words.iter();
    let mut name = program(words.next()?);
    // A PowerShell call `& "path\pwsh.exe" …` starts with the call operator.
    if name == "&"
        && let Some(next) = words.next()
    {
        name = program(next);
    }
    let (language, flags) = interpreter(&name)?;
    let rest: Vec<&String> = words.collect();
    let body: String = if part.heredoc.is_some() {
        // The part's text after its first line is the body and the delimiter line.
        let mut lines: Vec<&str> = part.text.lines().skip(1).collect();
        lines.pop();
        lines.join("\n")
    } else {
        let at = rest
            .iter()
            .position(|w| flags.contains(&w.to_ascii_lowercase().as_str()))?;
        let tail = &rest[at + 1..];
        if tail.is_empty() {
            return None;
        }
        // PowerShell takes the rest of the line as the command; the others take one word.
        if language == "PowerShell" {
            tail.iter()
                .map(|w| w.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            tail[0].clone()
        }
    };
    let lines: Vec<&str> = body.lines().collect();
    let count = lines.len().max(usize::from(!body.trim().is_empty()));
    if count == 0 {
        return None;
    }
    let first = lines
        .iter()
        .map(|l| l.trim())
        .find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("//"))
        .filter(|l| l.chars().count() <= SHORT_LINE);
    Some(match (first, count) {
        (Some(first), 1) => Said {
            form: Form::ScriptFirstOne,
            args: json!({ "language": language, "first": first }),
            text: format!("Ran a {language} script (1 line): {first}"),
        },
        (Some(first), _) => Said {
            form: Form::ScriptFirst,
            args: json!({ "language": language, "lines": count, "first": first }),
            text: format!("Ran a {language} script ({count} lines): {first}"),
        },
        (None, 1) => Said {
            form: Form::ScriptOne,
            args: json!({ "language": language }),
            text: format!("Ran a {language} script (1 line)"),
        },
        (None, _) => Said {
            form: Form::Script,
            args: json!({ "language": language, "lines": count }),
            text: format!("Ran a {language} script ({count} lines)"),
        },
    })
}

/// Rule 5: one `printf`, `echo` or `cat` whose output goes to a file.
fn redirected(part: &Part) -> Option<Said> {
    if part.heredoc.is_some() || part.text.contains('\n') {
        return None;
    }
    let line = parse_line(&part.text);
    let name = program(line.words.first()?);
    if !matches!(name.as_str(), "printf" | "echo" | "cat") {
        return None;
    }
    let (op, path) = line
        .redirects
        .iter()
        .rev()
        .find(|(op, path)| (op == ">" || op == ">>") && path != "/dev/null" && path != "NUL")?;
    if op == ">>" {
        Some(Said {
            form: Form::Append,
            args: json!({ "path": path }),
            text: format!("Appended to {path}"),
        })
    } else {
        Some(Said {
            form: Form::Write,
            args: json!({ "path": path }),
            text: format!("Wrote {path}"),
        })
    }
}

/// Rule 7: one command.
fn one(text: &str) -> Said {
    let shown = cut(&flatten(text.trim()), ONE_MAX);
    Said {
        form: Form::Ran,
        args: json!({ "command": shown }),
        text: format!("Ran {shown}"),
    }
}

/// A part that only sets things up: `set -e`, `cd <dir>`, environment assignments.
fn is_setup(text: &str) -> bool {
    let line = parse_line(first_line(text));
    let Some(first) = line.words.first() else {
        return false;
    };
    if text.contains('\n') {
        return false;
    }
    match first.as_str() {
        "set" => line
            .words
            .iter()
            .skip(1)
            .all(|w| w.starts_with('-') || w.starts_with('+') || is_set_option(w)),
        "cd" | "pushd" => true,
        _ => line.words.iter().all(|w| is_assignment(w)),
    }
}

fn is_set_option(word: &str) -> bool {
    matches!(
        word,
        "pipefail" | "errexit" | "nounset" | "xtrace" | "noclobber" | "noglob"
    )
}

fn is_assignment(word: &str) -> bool {
    let Some((name, _)) = word.split_once('=') else {
        return false;
    };
    !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
}

fn is_comment(text: &str) -> bool {
    text.trim_start().starts_with('#')
}

/// Rules 3 to 7 for a command that is not only notes.
fn work(command: &str) -> Said {
    let all = split(command, false);
    let mut parts: Vec<Part> = all.into_iter().filter(|p| !is_comment(&p.text)).collect();
    // Setup parts in front do not count.
    let lead = parts.iter().take_while(|p| is_setup(&p.text)).count();
    let original = command.trim();
    parts.drain(..lead);
    match parts.as_slice() {
        [] => one(original),
        // One command is left. A command on one line keeps its whole text, so that
        // `cd app && cargo test` reads as it always did (contract 1); a script's lines keep
        // only the command.
        [only] => heredoc_file(only)
            .or_else(|| script(only))
            .or_else(|| redirected(only))
            .unwrap_or_else(|| {
                if original.contains('\n') {
                    one(&only.text)
                } else {
                    one(original)
                }
            }),
        [first, rest @ ..] => {
            let shown = cut(&flatten(first_line(&first.text)), FIRST_MAX);
            let more = rest.len();
            Said {
                form: Form::Several,
                args: json!({ "first": shown, "more": more }),
                text: format!("Ran {shown} and {more} more"),
            }
        }
    }
}

/// The keys of the notes joined, cut so that the line fits.
fn keys_that_fit(prefix: &str, keys: &[&str]) -> String {
    let room = MAX.saturating_sub(prefix.chars().count() + " (exit 255)".len());
    let mut out = String::new();
    for (index, key) in keys.iter().enumerate() {
        let sep = if index == 0 { "" } else { ", " };
        if out.chars().count() + sep.len() + key.chars().count() > room {
            if out.is_empty() {
                out = cut(key, room);
            } else {
                out.push('…');
            }
            break;
        }
        out.push_str(sep);
        out.push_str(key);
    }
    out
}

fn said(command: &str, notes: &[note::Note]) -> Said {
    if notes.is_empty() {
        return work(command);
    }
    let parts = split(command, true);
    let is_note = |p: &Part| note::from_command(&p.text).is_some();
    let others: Vec<&Part> = parts.iter().filter(|p| !is_note(p)).collect();
    let flat = |t: &str| t.split_whitespace().collect::<Vec<_>>().join(" ");
    if others.is_empty() {
        return match notes {
            [one] => {
                let (key, value) = (flat(&one.key), flat(&one.value));
                Said {
                    form: Form::Noted,
                    args: json!({ "key": key, "value": value }),
                    text: format!("Noted assumption: {key} = {value}"),
                }
            }
            many => {
                let keys: Vec<String> = many.iter().map(|n| flat(&n.key)).collect();
                let refs: Vec<&str> = keys.iter().map(String::as_str).collect();
                let prefix = format!("Noted {} assumptions: ", many.len());
                let list = keys_that_fit(&prefix, &refs);
                Said {
                    form: Form::NotedMany,
                    args: json!({ "notes": many.len(), "keys": list }),
                    text: format!("{prefix}{list}"),
                }
            }
        };
    }
    let rest: String = others
        .iter()
        .map(|p| p.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    // Both parts are sentences of their own: the page translates them before this one (section
    // 6.13). How the command ended is said once, at the end of the whole.
    let body = work(&rest).coded(End::Quiet, None);
    let noted = match notes {
        [one] => json!(flat(&one.key)),
        many => json!(coded!(
            "summary.command.assumptions",
            json!({ "count": many.len() }),
            format!("{} assumptions", many.len())
        )),
    };
    let shown = noted
        .get("text")
        .unwrap_or(&noted)
        .as_str()
        .unwrap_or_default();
    Said {
        form: Form::RanNoted,
        text: format!("{} · noted {shown}", body.text),
        args: json!({ "body": body, "noted": noted }),
    }
}

impl Said {
    /// The sentence with its code and how the command ended, the text cut to `max` characters.
    fn coded(self, end: End, max: Option<usize>) -> Coded {
        let mut text = format!("{}{}", self.text, end.suffix());
        if let Some(max) = max {
            text = cut(&text, max);
        }
        let mut args = self.args;
        if let Some(map) = args.as_object_mut() {
            map.insert("count".to_owned(), json!(end.count()));
            if let End::Exit(code) = end {
                map.insert("exit".to_owned(), json!(code));
            }
        }
        // The code names the rule; the literal of each code is what the localization check reads.
        match self.form {
            Form::Noted => coded!("summary.command.noted", args, text),
            Form::NotedMany => coded!("summary.command.notedMany", args, text),
            Form::RanNoted => coded!("summary.command.ranNoted", args, text),
            Form::Heredoc => coded!("summary.command.heredoc", args, text),
            Form::HeredocAppend => coded!("summary.command.heredocAppend", args, text),
            Form::HeredocOne => coded!("summary.command.heredocOne", args, text),
            Form::HeredocAppendOne => coded!("summary.command.heredocAppendOne", args, text),
            Form::Script => coded!("summary.command.script", args, text),
            Form::ScriptFirst => coded!("summary.command.scriptFirst", args, text),
            Form::ScriptOne => coded!("summary.command.scriptOne", args, text),
            Form::ScriptFirstOne => coded!("summary.command.scriptFirstOne", args, text),
            Form::Write => coded!("summary.command.write", args, text),
            Form::Append => coded!("summary.command.append", args, text),
            Form::Several => coded!("summary.command.several", args, text),
            Form::Ran => coded!("summary.command.ran", args, text),
        }
    }
}

/// The summary of a `command` event: the sentence, with the code that names its rule. `check` is
/// how the check in it ended, `notes` are the assumptions the command recorded (section 4.9).
pub fn command_summary(
    command: &str,
    exit: Option<i64>,
    failed: bool,
    check: Option<CheckResult>,
    notes: &[note::Note],
) -> Coded {
    said(command, notes).coded(end_of(exit, failed, check), Some(MAX))
}

/// The summary of a command that was not let through: it never ran, so it has no outcome. Who
/// refused it is not said here, because not every report names them (section 9.4 does).
pub fn not_run(command: &str) -> Coded {
    let shown = cut(&flatten(command.trim()), NOT_RUN_MAX);
    let text = format!("Did not run {shown} (not allowed)");
    coded!("summary.command.notRun", json!({ "command": shown }), text)
}

/// The summary of another tool's call that was not let through.
pub fn not_used(tool: &str) -> Coded {
    let shown = cut(&flatten(tool.trim()), NOT_RUN_MAX);
    let text = format!("Did not use {shown} (not allowed)");
    coded!("summary.tool.notUsed", json!({ "tool": shown }), text)
}

/// The summary of a call that waits: how long, in seconds, with a tenth below ten.
fn waited(ms: i64) -> Coded {
    let seconds = if ms < 9_950 {
        let tenths = (ms.max(0) + 50) / 100;
        match tenths % 10 {
            0 => json!(tenths / 10),
            _ => json!(tenths as f64 / 10.0),
        }
    } else {
        json!((ms + 500) / 1000)
    };
    let text = format!("Waited {seconds} s");
    coded!("summary.tool.waited", json!({ "seconds": seconds }), text)
}

/// The summary of what a sub-agent said: its first words, and that they are not the session's.
pub fn subagent_said(body: &str) -> Coded {
    const WHO: &str = "Sub-agent: ";
    let text = super::ingest::summary(WHO, body);
    let words = text.strip_prefix(WHO).unwrap_or(&text).to_owned();
    coded!("summary.message.subagent", json!({ "text": words }), text)
}

/// The summary of a command whose request still waits: the agent named it, and nothing ran.
fn asked(command: &str) -> Coded {
    let shown = cut(&flatten(command.trim()), NOT_RUN_MAX);
    let text = format!("Waiting for approval to run {shown}");
    coded!("summary.command.asked", json!({ "command": shown }), text)
}

/// The summary of another tool's call whose request still waits.
fn asked_to_use(tool: &str) -> Coded {
    let shown = cut(&flatten(tool.trim()), NOT_RUN_MAX);
    let text = format!("Waiting for approval to use {shown}");
    coded!("summary.tool.asked", json!({ "tool": shown }), text)
}

/// The summary of a file read or a search whose request still waits. `tool` is the agent's tool,
/// said when the call named neither a file nor what it looked for.
fn asked_to_read(tool: &str, path: Option<&str>, pattern: Option<&str>) -> Coded {
    match (path, pattern) {
        (_, Some(pattern)) => {
            let shown = cut(&flatten(pattern.trim()), NOT_RUN_MAX);
            let text = format!("Waiting for approval to search for {shown}");
            coded!("summary.search.asked", json!({ "pattern": shown }), text)
        }
        (Some(path), None) => {
            let shown = cut(&flatten(path.trim()), NOT_RUN_MAX);
            let text = format!("Waiting for approval to read {shown}");
            coded!("summary.read.asked", json!({ "path": shown }), text)
        }
        (None, None) => asked_to_use(tool),
    }
}

/// The summary of a file read or a search that was not let through.
fn not_read(tool: &str, path: Option<&str>, pattern: Option<&str>) -> Coded {
    match (path, pattern) {
        (_, Some(pattern)) => {
            let shown = cut(&flatten(pattern.trim()), NOT_RUN_MAX);
            let text = format!("Did not search for {shown} (not allowed)");
            coded!(
                "summary.search.notSearched",
                json!({ "pattern": shown }),
                text
            )
        }
        (Some(path), None) => {
            let shown = cut(&flatten(path.trim()), NOT_RUN_MAX);
            let text = format!("Did not read {shown} (not allowed)");
            coded!("summary.read.notRead", json!({ "path": shown }), text)
        }
        (None, None) => not_used(tool),
    }
}

/// The summary of a file read or a search that failed: it gave the agent nothing.
fn could_not_read(tool: &str, path: Option<&str>, pattern: Option<&str>) -> Coded {
    let shown = |text: &str| cut(&flatten(text.trim()), NOT_RUN_MAX);
    match (path, pattern) {
        (_, Some(pattern)) => {
            let shown = shown(pattern);
            let text = format!("Could not search for {shown}");
            coded!("summary.search.failed", json!({ "pattern": shown }), text)
        }
        (Some(path), None) => {
            let shown = shown(path);
            let text = format!("Could not read {shown}");
            coded!("summary.read.failed", json!({ "path": shown }), text)
        }
        (None, None) => {
            let shown = shown(tool);
            let text = format!("{shown} failed");
            coded!("summary.tool.failed", json!({ "tool": shown }), text)
        }
    }
}

/// A stored `command`, `tool` or `read` event, as its summary needs it.
struct Row {
    id: i64,
    session: i64,
    kind: String,
    call: Option<String>,
    summary: String,
    code: Option<String>,
    detail: String,
}

const ROW: &str = "id, session, kind, call, summary, summary_code, detail";

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Row> {
    Ok(Row {
        id: r.get(0)?,
        session: r.get(1)?,
        kind: r.get(2)?,
        call: r.get(3)?,
        summary: r.get(4)?,
        code: r.get(5)?,
        detail: r.get(6)?,
    })
}

/// What an event says: its text, its code (none for the plain `Used <tool>` and `Read <file>`),
/// and its detail when that says whether the file was read.
struct Settled {
    text: String,
    code: Option<String>,
    detail: Option<String>,
}

/// What the request of an event's call says of it. The agent names a call before the person answers
/// its request: until the call has an end of its own, the request says whether it ran at all. After
/// that end its request has nothing to say, whatever becomes of it: a request that ran out of its
/// time in LEMON may have been answered in the agent's own window.
fn request_of(c: &Connection, row: &Row, declined: bool) -> Result<Option<LetThrough>> {
    match &row.call {
        Some(call) if !declined && super::channels::is_pending(c, row.session, row.id)? => {
            crate::approval::let_through(c, row.session, call)
        }
        _ => Ok(None),
    }
}

/// Settles the summary of one event. `None` when the event has a summary of its own that is not
/// settled here.
fn settled(c: &Connection, row: &Row) -> Result<Option<Settled>> {
    let Ok(detail) = serde_json::from_str::<Value>(&row.detail) else {
        return Ok(None);
    };
    if row.kind == "read" {
        return read_settled(c, row, detail);
    }
    let text = |key: &str| detail.get(key).and_then(Value::as_str);
    let flag = |key: &str| detail.get(key).and_then(Value::as_bool) == Some(true);
    let request = request_of(c, row, flag("declined"))?;
    // How long a wait asked for, until its end says how long it was; one that failed says neither.
    let wait = text("name")
        .and_then(|tool| crate::session::codex::wait_asked(tool, &detail["input"]))
        .filter(|_| !flag("failed"));
    let wait = detail["waitedMs"].as_i64().or(wait);
    let coded = match (text("command"), text("name")) {
        (Some(command), _) if flag("declined") || request == Some(LetThrough::No) => {
            not_run(command)
        }
        (Some(command), _) if request == Some(LetThrough::Waits) => asked(command),
        (Some(command), _) => {
            let exit = detail.get("exitCode").and_then(Value::as_i64);
            let failed = flag("failed");
            let notes = note::from_chain(command, text("output").unwrap_or_default(), failed);
            let check = flag("check").then(|| check_result_of(&detail));
            command_summary(command, exit, failed, check, &notes)
        }
        (None, Some(tool)) if flag("declined") || request == Some(LetThrough::No) => not_used(tool),
        (None, Some(tool)) if request == Some(LetThrough::Waits) => asked_to_use(tool),
        (None, Some(_)) if wait.is_some() => waited(wait.unwrap_or_default()),
        // It was let through: what the request had said of it goes.
        (None, Some(tool))
            if row
                .code
                .as_deref()
                .is_some_and(|code| code.contains("\"summary.tool.")) =>
        {
            return Ok(Some(Settled {
                text: super::ingest::summary("Used ", tool),
                code: None,
                detail: None,
            }));
        }
        _ => return Ok(None),
    };
    Ok(Some(Settled {
        code: Some(serde_json::to_string(&coded)?),
        text: coded.text,
        detail: None,
    }))
}

/// Settles a `read` event: `notRead` in its detail while its request waits, once it let nothing
/// through, and when it failed. What takes a read as a file the agent has seen looks at that mark
/// alone.
fn read_settled(c: &Connection, row: &Row, mut detail: Value) -> Result<Option<Settled>> {
    let declined = detail["declined"] == true;
    let request = request_of(c, row, declined)?;
    let text = |key: &str| detail.get(key).and_then(Value::as_str);
    let tool = text("tool").unwrap_or("Read");
    let path = detail["paths"].get(0).and_then(Value::as_str);
    let coded = if declined || request == Some(LetThrough::No) {
        Some(not_read(tool, path, text("pattern")))
    } else if request == Some(LetThrough::Waits) {
        Some(asked_to_read(tool, path, text("pattern")))
    } else if detail["failed"] == true {
        Some(could_not_read(tool, path, text("pattern")))
    } else if detail["notRead"] == true {
        // It was let through: what the request had said of it goes.
        None
    } else {
        return Ok(None);
    };
    let (text, code) = match coded {
        Some(coded) => {
            let code = serde_json::to_string(&coded)?;
            (coded.text, Some(code))
        }
        None => (super::ingest::read_line(tool, path, text("pattern")), None),
    };
    if let Some(detail) = detail.as_object_mut() {
        if code.is_some() {
            detail.insert("notRead".to_owned(), json!(true));
        } else {
            detail.remove("notRead");
        }
    }
    Ok(Some(Settled {
        text,
        code,
        detail: Some(serde_json::to_string(&detail)?),
    }))
}

/// Gives the command events stored after `after` their summary of section 4.12, with its code,
/// and the calls of other tools and the reads whose request let nothing through theirs, as well as
/// a call that waits and a read that failed. The
/// recording channels write the contract 1 line first; the host settles it here, in the transaction of the same
/// ingest, before anything reads it.
pub fn refresh(c: &Connection, after: i64) -> Result<usize> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {ROW} FROM events WHERE seq>?1
           AND (kind='command' OR kind IN ('tool', 'read') AND (summary_code IS NOT NULL
             OR json_extract(detail, '$.declined')=1
             OR kind='read' AND json_extract(detail, '$.failed')=1
             OR json_extract(detail, '$.name') IN ('clock.sleep', 'clocksleep')
             OR EXISTS(SELECT 1 FROM approvals a WHERE a.session=events.session AND a.call=events.call)))
         ORDER BY seq"
    ))?;
    let rows = stmt
        .query_map([after], row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    let mut changed = 0;
    for row in rows {
        let Some(said) = settled(c, &row)? else {
            continue;
        };
        c.run(
            "UPDATE events SET summary=?2, summary_code=?3, detail=COALESCE(?4, detail) WHERE id=?1",
            params![row.id, said.text, said.code, said.detail],
        )?;
        if said.text != row.summary {
            changed += 1;
        }
    }
    Ok(changed)
}

/// The request of `call` was stored, answered or ended: the event of the call says what that
/// means for it, with a new `seq` when its summary changed.
pub(crate) fn request_moved(c: &Connection, session: i64, call: &str) -> Result<()> {
    match super::channels::call_event(c, session, call, None)? {
        Some(event) => settle(c, event),
        None => Ok(()),
    }
}

/// Settles the summary of one event of a call now, with a new `seq` when it changed.
pub(super) fn settle(c: &Connection, event: i64) -> Result<()> {
    let found = c.row(
        &format!("SELECT {ROW} FROM events WHERE id=?1 AND kind IN ('command', 'tool', 'read')"),
        [event],
        row,
    );
    let Some(row) = found.optional()? else {
        return Ok(());
    };
    if let Some(said) = settled(c, &row)?
        && (&said.text, &said.code) != (&row.summary, &row.code)
    {
        c.run(
            "UPDATE events SET summary=?2, summary_code=?3, detail=COALESCE(?4, detail), seq=?5
             WHERE id=?1",
            params![
                row.id,
                said.text,
                said.code,
                said.detail,
                super::rows::next_seq(c)?
            ],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        approval::{
            record,
            waits::{self, Why},
        },
        journal::{Journal, SpoolDoc},
        session::Fact,
    };

    fn s(command: &str) -> String {
        command_summary(command, Some(0), false, None, &[]).text
    }

    fn with(command: &str, exit: Option<i64>, failed: bool, check: bool) -> String {
        let check = check.then(|| check_result(exit, failed));
        command_summary(command, exit, failed, check, &[]).text
    }

    fn note(key: &str, value: &str) -> note::Note {
        note::Note {
            key: key.to_owned(),
            value: value.to_owned(),
            why: None,
            paths: Vec::new(),
        }
    }

    fn noted(command: &str, notes: &[note::Note]) -> String {
        command_summary(command, Some(0), false, None, notes).text
    }

    // DF3
    #[test]
    fn heredocs_writing_files_say_where_and_how_long() {
        let table = [
            (
                "cat > src/a.txt <<'EOF'\none\ntwo\nEOF",
                "Wrote src/a.txt with a heredoc (2 lines)",
            ),
            (
                "cat > src/a.txt <<EOF\none\ntwo\nthree\nEOF\n",
                "Wrote src/a.txt with a heredoc (3 lines)",
            ),
            (
                "cat <<\"END\" > out/b.md\nx\nEND",
                "Wrote out/b.md with a heredoc (1 line)",
            ),
            (
                "cat <<-EOF > c.txt\n\tline\n\tEOF",
                "Wrote c.txt with a heredoc (1 line)",
            ),
            (
                "tee notes.txt <<'EOF'\na\nb\nEOF",
                "Wrote notes.txt with a heredoc (2 lines)",
            ),
            (
                "cat >> log.txt <<EOF\nmore\nEOF",
                "Appended to log.txt with a heredoc (1 line)",
            ),
            (
                "cd /repo && cat > f.js <<'EOF'\nlet a = 1;\nEOF",
                "Wrote f.js with a heredoc (1 line)",
            ),
            (
                "set -eu\ncat > f.js <<'EOF'\nlet a = 1;\nlet b = 2;\nEOF",
                "Wrote f.js with a heredoc (2 lines)",
            ),
        ];
        for (command, expected) in table {
            assert_eq!(s(command), expected, "{command}");
        }
        assert_eq!(
            with("cat > f.txt <<EOF\na\nEOF", Some(1), true, false),
            "Wrote f.txt with a heredoc (1 line) (exit 1)"
        );
    }

    // DF4
    #[test]
    fn scripts_fed_to_interpreters_say_the_language_and_the_size() {
        let table = [
            (
                "python - <<'EOF'\nimport os\nprint(os.getcwd())\nEOF",
                "Ran a Python script (2 lines): import os",
            ),
            (
                "python3 -c \"print(1)\"",
                "Ran a Python script (1 line): print(1)",
            ),
            (
                "node -e \"console.log(1)\"",
                "Ran a Node script (1 line): console.log(1)",
            ),
            (
                "node - <<EOF\n// start\nconst fs = require('fs');\nfs.writeFileSync('a', 'b');\nEOF",
                "Ran a Node script (3 lines): const fs = require('fs');",
            ),
            (
                "bash -c 'echo hi && echo there'",
                "Ran a shell script (1 line): echo hi && echo there",
            ),
            (
                "sh -c \"set -e\nmake all\nmake test\"",
                "Ran a shell script (3 lines): set -e",
            ),
            ("ruby -e 'puts 1'", "Ran a Ruby script (1 line): puts 1"),
            ("perl -e 'print 1'", "Ran a Perl script (1 line): print 1"),
            (
                "powershell -NoProfile -Command \"Get-ChildItem -Recurse\"",
                "Ran a PowerShell script (1 line): Get-ChildItem -Recurse",
            ),
            (
                "pwsh -c Get-Date",
                "Ran a PowerShell script (1 line): Get-Date",
            ),
            (
                "& \"C:/Program Files/PowerShell/7/pwsh.exe\" -Command \"$a = 1\"",
                "Ran a PowerShell script (1 line): $a = 1",
            ),
            (
                "python3 -c \"import sys; print(sys.version); print('a long long long line of text')\"",
                "Ran a Python script (1 line)",
            ),
        ];
        for (command, expected) in table {
            assert_eq!(s(command), expected, "{command}");
        }
        assert_eq!(
            with("node -e \"process.exit(3)\"", Some(3), true, false),
            "Ran a Node script (1 line): process.exit(3) (exit 3)"
        );
    }

    // DF5
    #[test]
    fn several_commands_say_the_first_and_how_many_more() {
        let table = [
            (
                "set -eu\nnpm ci\nnpm run build\nnpm test",
                "Ran npm ci and 2 more",
            ),
            (
                "set -euo pipefail\nmkdir -p out && cp a out/ && ls out",
                "Ran mkdir -p out and 2 more",
            ),
            (
                "cd /repo && git add -A && git commit -m x",
                "Ran git add -A and 1 more",
            ),
            ("# build\nnpm ci; npm test", "Ran npm ci and 1 more"),
            (
                "#!/bin/sh\nset -e\nFOO=1\nmake\nmake install",
                "Ran make and 1 more",
            ),
            ("cd a\ncd b\nls", "Ran ls"),
            ("npm ci || npm install", "Ran npm ci and 1 more"),
            ("echo a | sort | uniq", "Ran echo a | sort | uniq"),
            ("cd /repo", "Ran cd /repo"),
            ("npm test\n# done", "Ran npm test"),
        ];
        for (command, expected) in table {
            assert_eq!(s(command), expected, "{command}");
        }
        let long = format!("{} --flag\nls", "x".repeat(120));
        let text = s(&long);
        assert!(text.starts_with("Ran xxx"), "{text}");
        assert!(text.ends_with("… and 1 more"), "{text}");
        assert!(text.chars().count() <= MAX);
        // A heredoc body is not another command.
        assert_eq!(
            s("cat > a.txt <<EOF\nnpm test\nmake\nEOF\nls"),
            "Ran cat > a.txt <<EOF and 1 more"
        );
    }

    // DF6
    #[test]
    fn the_contract_1_one_line_forms_keep_their_texts() {
        assert_eq!(
            with("npm test", Some(0), false, true),
            "Ran npm test (passed)"
        );
        assert_eq!(
            with("npm test", Some(1), true, true),
            "Ran npm test (exit 1)"
        );
        assert_eq!(
            with("cargo build", None, true, true),
            "Ran cargo build (failed)"
        );
        assert_eq!(with("ls -la", Some(0), false, false), "Ran ls -la");
        assert_eq!(with("ls -la", None, false, false), "Ran ls -la");
        assert_eq!(
            with("git status", Some(128), true, false),
            "Ran git status (exit 128)"
        );
        assert_eq!(s("git commit -m \"a\nb\""), "Ran git commit -m \"a⏎b\"");
        // Writing by redirection and a single command with a long text.
        assert_eq!(s("printf 'x' > out.txt"), "Wrote out.txt");
        assert_eq!(s("echo done >> log.txt"), "Appended to log.txt");
        assert_eq!(s("cat a.txt b.txt > all.txt"), "Wrote all.txt");
        assert_eq!(s("echo hi > /dev/null"), "Ran echo hi > /dev/null");
        assert_eq!(s("echo hi 2>&1"), "Ran echo hi 2>&1");
        let long = s(&format!("grep {}", "a".repeat(200)));
        assert_eq!(long.chars().count(), "Ran ".len() + ONE_MAX);
        assert!(long.ends_with('…'));
        assert!(s(&"y".repeat(500)).chars().count() <= MAX);
    }

    // DF7
    #[test]
    fn notes_say_what_was_noted_within_the_limit() {
        let n = |k: &str, v: &str| note(k, v);
        let one = n("retries", "3");
        let cmd = r#""/x/lemonade-host" note --key retries --value 3"#;
        assert_eq!(
            noted(cmd, std::slice::from_ref(&one)),
            "Noted assumption: retries = 3"
        );
        let three = [n("a", "1"), n("b", "2"), n("c", "3")];
        let cmd = r#"lemonade-host note --key a --value 1 && lemonade-host note --key b --value 2 && lemonade-host note --key c --value 3"#;
        assert_eq!(noted(cmd, &three), "Noted 3 assumptions: a, b, c");
        let chained =
            r#"printf 'x' > src/kelvin.js && "/x/lemonade-host" note --key kelvin --value yes"#;
        assert_eq!(
            noted(chained, &[n("kelvin", "yes")]),
            "Wrote src/kelvin.js · noted kelvin"
        );
        let chained = r#"npm test && lemonade-host note --key a --value 1 && lemonade-host note --key b --value 2"#;
        assert_eq!(
            noted(chained, &[n("a", "1"), n("b", "2")]),
            "Ran npm test · noted 2 assumptions"
        );
        // A failing command ends with its status after the notes.
        let one = command_summary(chained, Some(1), true, None, &[n("a", "1")]);
        assert_eq!(one.text, "Ran npm test · noted a (exit 1)");
        // The parts are sentences of their own, so that a page can say them in its language.
        assert_eq!(
            one.args,
            json!({
                "body": {"code": "summary.command.ran", "args": {"command": "npm test", "count": 0},
                         "text": "Ran npm test"},
                "noted": "a", "count": 2, "exit": 1
            })
        );
        let passed = Some(CheckResult::Passed);
        let two = command_summary(chained, Some(0), false, passed, &[n("a", "1"), n("b", "2")]);
        assert_eq!(two.text, "Ran npm test · noted 2 assumptions (passed)");
        assert_eq!(two.args["noted"]["code"], "summary.command.assumptions");
        assert_eq!(two.args["noted"]["args"], json!({"count": 2}));
        // Long keys and values stay within 140 characters.
        let key = "k".repeat(100);
        let long = [n(&key, &"v".repeat(500)), n("two", "2"), n("three", "3")];
        let cmd = format!(
            "lemonade-host note --key {key} --value x && lemonade-host note --key two --value 2 && lemonade-host note --key three --value 3"
        );
        for notes in [&long[..1], &long[..]] {
            let text = noted(&cmd, notes);
            assert!(text.chars().count() <= MAX, "{text}");
        }
        let many: Vec<note::Note> = (0..30).map(|i| n(&format!("key{i}"), "v")).collect();
        let cmd = (0..30)
            .map(|i| format!("lemonade-host note --key key{i} --value v"))
            .collect::<Vec<_>>()
            .join(" && ");
        let text = noted(&cmd, &many);
        assert!(
            text.starts_with("Noted 30 assumptions: key0, key1"),
            "{text}"
        );
        assert!(text.chars().count() <= MAX && text.ends_with('…'), "{text}");
    }

    #[test]
    fn the_code_names_the_rule_and_the_ending() {
        let (passed, failed) = (Some(CheckResult::Passed), Some(CheckResult::Failed));
        let c = command_summary("npm test", Some(1), true, failed, &[]);
        assert_eq!(c.code, "summary.command.ran");
        assert_eq!(c.args["count"], 2);
        assert_eq!(c.args["exit"], 1);
        assert_eq!(c.args["command"], "npm test");
        let c = command_summary("npm test", Some(0), false, passed, &[]);
        assert_eq!(c.args["count"], 1);
        // The end of a longer command is not the one of its check.
        let longer = |exit, check| {
            command_summary("npm test; echo ok", Some(exit), exit != 0, Some(check), &[]).text
        };
        for (exit, check, text) in [
            (0, CheckResult::Failed, "Ran npm test and 1 more (failed)"),
            (
                0,
                CheckResult::Untold,
                "Ran npm test and 1 more (result not told)",
            ),
            (0, CheckResult::Passed, "Ran npm test and 1 more (passed)"),
            (
                128,
                CheckResult::Passed,
                "Ran npm test and 1 more (exit 128)",
            ),
        ] {
            assert_eq!(longer(exit, check), text);
        }
        let c = command_summary("cat > a <<EOF\nx\ny\nEOF", Some(0), false, None, &[]);
        assert_eq!(
            (c.code.as_str(), c.args["count"].as_i64()),
            ("summary.command.heredoc", Some(0))
        );
        let c = command_summary("cat > a <<EOF\nx\nEOF", Some(0), false, None, &[]);
        assert_eq!(
            (c.code.as_str(), c.args["count"].as_i64()),
            ("summary.command.heredocOne", Some(0))
        );
    }

    #[test]
    fn one_line_has_its_own_code_and_no_line_count() {
        // The message format selects on `count` (the ending) alone, so one line is a code of its
        // own whose catalog entries read "1 line"; every other count keeps `lines`.
        let table = [
            (
                "cat > a <<EOF\nx\nEOF",
                "summary.command.heredocOne",
                false,
                "Wrote a with a heredoc (1 line)",
            ),
            (
                "cat >> a <<EOF\nx\nEOF",
                "summary.command.heredocAppendOne",
                false,
                "Appended to a with a heredoc (1 line)",
            ),
            (
                "cat > a <<EOF\nx\ny\nEOF",
                "summary.command.heredoc",
                true,
                "Wrote a with a heredoc (2 lines)",
            ),
            (
                "cat >> a <<EOF\nx\ny\nEOF",
                "summary.command.heredocAppend",
                true,
                "Appended to a with a heredoc (2 lines)",
            ),
            (
                "node -e 'console.log(1)'",
                "summary.command.scriptFirstOne",
                false,
                "Ran a Node script (1 line): console.log(1)",
            ),
            (
                "python3 -c 'import os\nprint(os.name)'",
                "summary.command.scriptFirst",
                true,
                "Ran a Python script (2 lines): import os",
            ),
            (
                "python3 -c 'print(\"a very long first line of a script that is not shown\")'",
                "summary.command.scriptOne",
                false,
                "Ran a Python script (1 line)",
            ),
            (
                "python3 -c 'print(\"a very long first line of a script that is not shown\")\nprint(2)'",
                "summary.command.script",
                true,
                "Ran a Python script (2 lines)",
            ),
        ];
        for (command, code, has_lines, text) in table {
            let c = command_summary(command, Some(0), false, None, &[]);
            assert_eq!(c.code, code, "{command}");
            assert_eq!(c.text, text, "{command}");
            assert_eq!(c.args.get("lines").is_some(), has_lines, "{command}");
            // Whatever the ending, a count of one never reads "1 lines".
            let passed = Some(CheckResult::Passed);
            for (exit, failed, check) in [(Some(0), false, passed), (Some(3), true, None)] {
                let c = command_summary(command, exit, failed, check, &[]);
                assert!(!c.text.contains("1 lines"), "{}", c.text);
                assert_eq!(c.code, code, "{command}");
            }
        }
        // Zero lines of a heredoc is still plural; its text keeps `lines`.
        let c = command_summary(
            "cat > a <<EOF
EOF",
            Some(0),
            false,
            None,
            &[],
        );
        assert_eq!(c.code, "summary.command.heredoc");
        assert_eq!(c.text, "Wrote a with a heredoc (0 lines)");
    }

    #[test]
    fn the_split_keeps_heredoc_bodies_and_quotes_whole() {
        let parts = split("a && b; c\nd", false);
        let texts: Vec<&str> = parts.iter().map(|p| p.text.as_str()).collect();
        assert_eq!(texts, ["a", "b", "c", "d"]);
        let parts = split("cat <<EOF > f && echo ok\nx && y\nEOF\nls", false);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0].heredoc, Some(1));
        assert!(parts[0].text.contains("x && y"));
        assert_eq!(parts[2].text, "ls");
        let parts = split(r#"echo "a && b" 'c; d' && e"#, false);
        assert_eq!(parts.len(), 2);
        assert_eq!(split("a | b", false).len(), 1);
        assert_eq!(split("a | b", true).len(), 2);
        assert_eq!(split("x=$(a && b) c", false).len(), 1);
        // A here-string has no body in the lines behind it.
        for line in ["cat <<< x\nnpm test", "cat <<<x\nnpm test"] {
            let parts = split(line, false);
            assert_eq!(parts.len(), 2, "{line}");
            assert!(parts[0].heredoc.is_none(), "{line}");
        }
    }

    /// A session with one call, a `Bash` or a `WebFetch`, and its request in `state`.
    fn asking(kind: &str, state: &str, why: Option<&str>) -> Connection {
        let c = crate::journal::schema::memory().unwrap();
        crate::approval::waits::table(&c).unwrap();
        let detail = if kind == "command" {
            json!({"kind":"command","command":"npm publish","exitCode":null,"failed":false,
                   "check":false,"output":"","declined":false})
        } else if kind == "read" {
            json!({"kind":"read","paths":["../notes.md"]})
        } else if kind == "search" {
            json!({"kind":"read","paths":["../docs"],"tool":"Glob","pattern":"*.md"})
        } else {
            json!({"kind":"tool","name":"WebFetch","input":{},"failed":false,"declined":false})
        };
        let (kind, line) = match kind {
            "read" => ("read", "Read ../notes.md"),
            "search" => ("read", "Searched files for *.md in ../docs"),
            other => (other, "Used WebFetch"),
        };
        c.execute(
            "INSERT INTO events(id,seq,workspace,session,at,actor,kind,summary,files,detail,call)
             VALUES (1,1,'w',10,1,'claude-code',?1,?3,'[]',?2,'call')",
            params![kind, detail.to_string(), line],
        )
        .unwrap();
        c.execute_batch(
            "INSERT INTO calls(session, call, event) VALUES (10, 'call', 1);
             INSERT INTO calls(session, call, event) VALUES (10, 'pending'||char(10)||1, 1);
             UPDATE meta SET value=1 WHERE key='seq';",
        )
        .unwrap();
        c.execute(
            "INSERT INTO approvals(id,workspace,session,tool,kind,tool_name,call,title,detail,state,
               requested,seq) VALUES ('a-1','w',10,'claude-code',?1,'Bash','call','{}','{}',?2,1,1)",
            params![kind, state],
        )
        .unwrap();
        if let Some(why) = why {
            c.execute(
                "INSERT INTO request_calls(id, session, why) VALUES ('a-1', 10, ?1)",
                [why],
            )
            .unwrap();
        }
        c
    }

    fn shown(c: &Connection) -> (String, i64) {
        c.query_row("SELECT summary, seq FROM events WHERE id=1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap()
    }

    /// Whether the event says that nothing was read.
    fn not_read_mark(c: &Connection) -> bool {
        c.query_row(
            "SELECT json_extract(detail, '$.notRead') IS NOT NULL FROM events WHERE id=1",
            [],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn a_call_says_what_its_request_let_happen() {
        let table = [
            ("pending", None, "Waiting for approval to", ""),
            ("approved", None, "", ""),
            ("denied", None, "Did not", " (not allowed)"),
            ("expired", Some("session"), "Did not", " (not allowed)"),
            ("expired", None, "Did not", " (not allowed)"),
            ("cancelled", Some("withdrawn"), "Did not", " (not allowed)"),
            ("cancelled", Some("turn"), "Did not", " (not allowed)"),
            // Answered where LEMON does not see the answer, or the call has a result.
            ("cancelled", Some("elsewhere"), "", ""),
            ("expired", Some("call"), "", ""),
        ];
        for (state, why, before, after) in table {
            for (kind, ran, what) in [
                ("command", "Ran npm publish", "run npm publish"),
                ("tool", "Used WebFetch", "use WebFetch"),
                ("read", "Read ../notes.md", "read ../notes.md"),
                (
                    "search",
                    "Searched files for *.md in ../docs",
                    "search for *.md",
                ),
            ] {
                let expected = if before.is_empty() {
                    ran.to_owned()
                } else {
                    format!("{before} {what}{after}")
                };
                let c = asking(kind, state, why);
                refresh(&c, 0).unwrap();
                assert_eq!(shown(&c), (expected, 1), "{kind} {state} {why:?}");
                assert_eq!(
                    not_read_mark(&c),
                    matches!(kind, "read" | "search") && !before.is_empty(),
                    "{kind} {state} {why:?}"
                );
            }
        }
    }

    #[test]
    fn a_call_is_read_again_when_its_request_moves_and_only_then() {
        for (kind, ran) in [
            ("command", "Ran npm publish"),
            ("tool", "Used WebFetch"),
            ("read", "Read ../notes.md"),
            ("search", "Searched files for *.md in ../docs"),
        ] {
            let c = asking(kind, "pending", None);
            refresh(&c, 0).unwrap();
            request_moved(&c, 10, "call").unwrap();
            assert_eq!(shown(&c).1, 1, "{kind}: nothing changed");
            c.execute("UPDATE approvals SET state='approved'", [])
                .unwrap();
            request_moved(&c, 10, "call").unwrap();
            let (text, seq) = shown(&c);
            assert_eq!(text, ran);
            assert!(seq > 1, "{kind}: a window reads it again");
            assert!(!not_read_mark(&c), "{kind}: it was let through");
            // The end of a command has the last word.
            if kind == "command" {
                c.execute_batch(
                    "DELETE FROM calls WHERE call LIKE 'pending%';
                     UPDATE approvals SET state='denied';",
                )
                .unwrap();
                request_moved(&c, 10, "call").unwrap();
                assert_eq!(shown(&c).0, ran);
            }
        }
    }

    /// The call of a tool: how the stream starts and ends it, what the hook after it reports, and
    /// the first word of its event.
    struct Played {
        actor: &'static str,
        start: Fact,
        end: Fact,
        hook: Value,
        ran: &'static str,
    }

    fn calls() -> Vec<Played> {
        let call = || "call-1".to_owned();
        let end = || Fact::ToolEnd {
            call: call(),
            failed: false,
            declined: false,
        };
        let command = |actor| Played {
            actor,
            start: Fact::Command {
                call: call(),
                command: "npm publish".to_owned(),
                shell: None,
                subagent: None,
            },
            end: Fact::CommandEnd {
                call: call(),
                exit: Some(0),
                failed: false,
                output: String::new(),
                duration: None,
                declined: false,
            },
            hook: json!({"tool_name":"Bash","tool_input":{"command":"npm publish"},
                "tool_response":{"exit_code":0,"stdout":""}}),
            ran: "Ran ",
        };
        let tool = |actor| Played {
            actor,
            start: Fact::Tool {
                call: call(),
                name: "mcp__db__query".to_owned(),
                input: json!({}),
                subagent: None,
            },
            end: end(),
            hook: json!({"tool_name":"mcp__db__query","tool_input":{}}),
            ran: "Used ",
        };
        let read = |name: &str, input: Value, ran| Played {
            actor: "claude-code",
            start: Fact::Read {
                call: call(),
                name: name.to_owned(),
                path: input["file_path"].as_str().map(str::to_owned),
                pattern: input["pattern"].as_str().map(str::to_owned),
                subagent: None,
            },
            end: end(),
            hook: json!({"tool_name":name,"tool_input":input}),
            ran,
        };
        vec![
            read("Read", json!({"file_path":"notes.md"}), "Read "),
            read("Grep", json!({"pattern":"cents"}), "Searched "),
            tool("claude-code"),
            command("claude-code"),
            tool("codex"),
            command("codex"),
        ]
    }

    /// The summary of the call's event and whether it says that nothing was read.
    fn said(j: &Journal, session: i64) -> Option<(String, bool)> {
        j.db()
            .query_row(
                "SELECT summary, json_extract(detail, '$.notRead') IS NOT NULL FROM events
                 WHERE session=?1 AND kind IN ('command', 'tool', 'read')",
                [session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .unwrap()
    }

    // ADVICE 42, point 7: the request ran out of its time in LEMON, the agent asked in its own
    // window, the person allowed the call there, and it ran.
    #[test]
    fn a_call_with_an_end_of_its_own_ran_whatever_becomes_of_its_request() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::memory().unwrap();
        let mut number = 0;
        for why in [Why::Withdrawn, Why::Turn, Why::Session] {
            for (started, by_hook) in [(true, false), (true, true), (false, true)] {
                for request_first in [true, false] {
                    for played in calls() {
                        number += 1;
                        let agent = format!("agent-{number}");
                        let what = format!(
                            "{} {} {why:?} started {started} hook {by_hook} request first {request_first}",
                            played.actor, played.hook["tool_name"]
                        );
                        let session = j
                            .driven_create(&crate::session::DrivenSession {
                                cwd: dir.path(),
                                actor: played.actor,
                                agent_session: Some(&agent),
                                title: String::new(),
                                model: None,
                                process: Value::Null,
                                run: None,
                                at: 1_000,
                            })
                            .unwrap();
                        let id = format!("a-{number}");
                        if started {
                            j.driven_facts(session, 2_000, std::slice::from_ref(&played.start))
                                .unwrap();
                        }
                        j.transact(|c| {
                            let workspace: String = c.query_row(
                                "SELECT workspace FROM sessions WHERE id=?1",
                                [session],
                                |r| r.get(0),
                            )?;
                            record::insert(
                                c,
                                &id,
                                &record::New {
                                    workspace: &workspace,
                                    session,
                                    episode: None,
                                    tool: played.actor,
                                    kind: "command",
                                    tool_name: "Tool",
                                    call: Some("call-1"),
                                    link: &Value::Null,
                                    title: &coded!(
                                        "approval.title.run",
                                        json!({"command": "x"}),
                                        "Run x"
                                    ),
                                    detail: &json!({}),
                                    at: 2_100,
                                },
                            )?;
                            request_moved(c, session, "call-1")
                        })
                        .unwrap();
                        let request_ends = |j: &mut Journal| {
                            j.transact(|c| waits::end_approval(c, &id, why, 3_000))
                                .unwrap();
                        };
                        if request_first {
                            request_ends(&mut j);
                            if started {
                                let (text, _) = said(&j, session).unwrap();
                                assert!(text.starts_with("Did not "), "{what}: {text}");
                            }
                        }
                        if by_hook {
                            let mut payload = played.hook.clone();
                            payload["hook_event_name"] = json!("PostToolUse");
                            payload["session_id"] = json!(agent);
                            payload["tool_use_id"] = json!("call-1");
                            let doc = SpoolDoc {
                                v: 1,
                                source: played.actor.to_owned(),
                                phase: "post".to_owned(),
                                at: 3_100,
                                cwd: dir.path().to_string_lossy().into_owned(),
                                pid: 0,
                                payload,
                                files: Vec::new(),
                            };
                            j.ingest_document(&doc, None).unwrap();
                        } else {
                            j.driven_facts(session, 3_100, std::slice::from_ref(&played.end))
                                .unwrap();
                        }
                        if !request_first {
                            request_ends(&mut j);
                        }
                        let (text, not_read) = said(&j, session).unwrap();
                        assert!(text.starts_with(played.ran), "{what}: {text}");
                        assert!(!not_read, "{what}: it was read");
                    }
                }
            }
        }
    }
}
