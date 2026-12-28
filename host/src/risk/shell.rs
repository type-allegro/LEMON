//! Reading a shell command the way section 4.9 of docs/extension.md splits it: at `&&`, `||`, `;`,
//! `|` and line breaks outside quotes, with the command word of each part found after environment
//! assignments and wrappers, and the argument of `bash -c` split again. PowerShell spellings go
//! through the same reader.

/// One part of a command line.
#[derive(Debug, Default, Clone)]
pub struct Part {
    /// The text of the part, quotes kept; a command substitution is replaced by `$SUB`.
    pub text: String,
    /// The body of a here-document that is the part's input.
    pub heredoc: Option<String>,
    /// The commands inside `$( … )` of this part.
    pub subs: Vec<String>,
    /// The `( … )` the part stands in, outermost first: a `cd` in one ends with it.
    pub groups: Vec<usize>,
    /// What the part prints goes into the next one (`|`).
    pub piped: bool,
    /// The group that ends behind this part, when a `|` hands on what the whole group prints.
    pub closed: Option<usize>,
    /// The part stands in a process substitution (`<( … )`) or behind the head of a function:
    /// nobody can tell from here who reads what it prints.
    pub handed: bool,
    /// The line of the script the part ends on, and how many here-documents it still waits for.
    line: usize,
    waits: usize,
}

/// The words of a part and where it redirects.
#[derive(Debug, Default, Clone)]
pub struct Words {
    pub words: Vec<String>,
    /// Targets of `>`, `>>`, `&>` and `2>` (not of `2>&1`).
    pub outs: Vec<Out>,
    /// Sources of `<`.
    pub ins: Vec<String>,
    /// The text of a here-string (`<<< text`).
    pub here: Option<String>,
}

/// A file the shell writes for a command.
#[derive(Debug, Clone)]
pub struct Out {
    pub path: String,
    /// `>>`: what the file holds stays.
    pub append: bool,
}

fn is_blank(c: char) -> bool {
    c == ' ' || c == '\t' || c == '\r'
}

/// Index just after the `)` that closes the substitution whose `(` is at `open`. A `)`, a quote or a
/// backquote in a quoted text, in the body of a here-document or in a comment closes nothing.
fn close_paren(chars: &[char], open: usize) -> usize {
    // What is open, the innermost last: `true` for a `"`, `false` for a `(`.
    let mut stack: Vec<bool> = Vec::new();
    let mut pending: Vec<End> = Vec::new();
    let (mut arithmetic, mut glued) = (0, usize::MAX);
    let mut i = open;
    while i < chars.len() {
        let next = chars.get(i + 1);
        let quoted = stack.last() == Some(&true);
        match chars[i] {
            '\\' => {
                i += 2;
                glued = i;
                continue;
            }
            '"' if quoted => {
                stack.pop();
            }
            '"' => stack.push(true),
            '$' if next == Some(&'(') => {
                i += 1;
                arithmetic = arithmetic.max(arithmetic_end(chars, i));
                stack.push(false);
            }
            _ if quoted => {}
            '$' if next == Some(&'\'') => {
                i = ansi_end(chars, i);
                continue;
            }
            '\'' => {
                i += 1;
                while chars.get(i).is_some_and(|c| *c != '\'') {
                    i += 1;
                }
            }
            '(' => {
                arithmetic = arithmetic.max(arithmetic_end(chars, i));
                stack.push(false);
            }
            ')' => {
                stack.pop();
                if stack.is_empty() {
                    return i + 1;
                }
                glued = i + 1;
            }
            '#' if i != glued && i >= arithmetic && starts_word(chars, i) => {
                i = line_end(chars, i);
                continue;
            }
            '<' if chars[i..].starts_with(&['<', '<', '<']) => i += 2,
            '<' if next == Some(&'<') && i >= arithmetic => {
                if let Some((end, after)) = heredoc_end(chars, i) {
                    pending.push(end);
                    i = after;
                    continue;
                }
            }
            '\n' if !pending.is_empty() => {
                i += 1;
                for end in std::mem::take(&mut pending) {
                    i = heredoc_body(chars, i, &end, true).1;
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    chars.len()
}

/// The script of the substitution whose `(` is at `open`, and the index after it.
fn substitution(chars: &[char], open: usize) -> (String, usize) {
    let end = close_paren(chars, open);
    let last = if chars[end - 1] == ')' { end - 1 } else { end };
    (chars[open + 1..last.max(open + 1)].iter().collect(), end)
}

/// The name in `$($env:TEMP)`, which is how PowerShell puts a variable into a text.
fn variable_alone(script: &str) -> Option<&str> {
    let script = script.trim();
    let start = script.get(..5)?;
    let name = script.get(5..)?;
    let plain = name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    (start.eq_ignore_ascii_case("$env:") && !name.is_empty() && plain).then_some(name)
}

fn line_end(chars: &[char], from: usize) -> usize {
    let rest = chars.get(from..).unwrap_or_default();
    from + rest.iter().position(|c| *c == '\n').unwrap_or(rest.len())
}

/// Whether a `#` at `i` starts a comment: it is the first letter of a word.
fn starts_word(chars: &[char], i: usize) -> bool {
    i == 0 || chars[i - 1].is_whitespace() || matches!(chars[i - 1], ';' | '&' | '|' | '(' | ')')
}

/// Index just after the `$'…'` whose `$` is at `at`; `\'` is a letter of it.
fn ansi_end(chars: &[char], at: usize) -> usize {
    let mut i = at + 2;
    while let Some(c) = chars.get(i) {
        match c {
            '\\' => i += 2,
            '\'' => return i + 1,
            _ => i += 1,
        }
    }
    chars.len()
}

/// Index just after the arithmetic `(( … ))` that starts at `at`, where `<<` is a shift; 0 when
/// there is none there. `((ls); rm a)` is a group in a group.
fn arithmetic_end(chars: &[char], at: usize) -> usize {
    const MAX: usize = 1000;
    if chars.get(at + 1) != Some(&'(') {
        return 0;
    }
    let (mut depth, mut inner) = (0usize, 0);
    for (i, c) in chars.iter().enumerate().skip(at).take(MAX) {
        match c {
            '(' => depth += 1,
            ')' if depth == 2 => {
                depth = 1;
                inner = i;
            }
            ')' if depth == 1 => return if inner + 1 == i { i + 1 } else { 0 },
            ')' => depth -= 1,
            _ => {}
        }
    }
    0
}

/// How a here-document ends.
struct End {
    word: String,
    /// `<<-`: tabs may stand before the end word.
    strip: bool,
    /// A quoted end word: nothing in the body runs.
    quoted: bool,
}

/// The end of the here-document that `<<` at `at` starts, and the index after its word.
fn heredoc_end(chars: &[char], at: usize) -> Option<(End, usize)> {
    let mut i = at + 2;
    let strip = chars.get(i) == Some(&'-');
    if strip {
        i += 1;
    }
    while chars.get(i).is_some_and(|c| is_blank(*c)) {
        i += 1;
    }
    let (mut word, mut quoted) = (String::new(), false);
    let mut quote: Option<char> = None;
    while let Some(&c) = chars.get(i) {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => word.push(c),
            None if c == '\'' || c == '"' => (quote, quoted) = (Some(c), true),
            None if c == '\\' => quoted = true,
            None if c.is_whitespace() || matches!(c, ';' | '|' | '&' | ')' | '<' | '>') => break,
            None => word.push(c),
        }
        i += 1;
    }
    let end = End {
        word,
        strip,
        quoted,
    };
    (!end.word.is_empty()).then_some((end, i))
}

/// The body of a here-document whose first line starts at `from`, and the index after its end word.
/// `inside` a `$( … )` the `)` can stand right behind that word.
fn heredoc_body(chars: &[char], from: usize, end: &End, inside: bool) -> (String, usize) {
    let mut body = String::new();
    let mut at = from;
    while at < chars.len() {
        let stop = line_end(chars, at);
        let line: String = chars[at..stop].iter().collect();
        let text = if end.strip {
            line.trim_start_matches('\t')
        } else {
            line.as_str()
        };
        let after = (stop + 1).min(chars.len());
        if text.trim_end_matches('\r') == end.word {
            return (body, after);
        }
        if inside
            && let Some(rest) = text.strip_prefix(end.word.as_str())
            && rest.trim_start().starts_with(')')
        {
            return (body, stop - rest.chars().count());
        }
        body.push_str(&line);
        body.push('\n');
        at = after;
    }
    (body, chars.len())
}

/// The commands that run in a text the shell expands: `$( … )` and, in a here-document, what
/// stands in backquotes. In PowerShell a backquote only escapes.
fn substitutions(text: &str, backquotes: bool) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let next = chars.get(i + 1);
        match chars[i] {
            '\\' if backquotes => i += 2,
            '`' if !backquotes => i += 2,
            '$' if next == Some(&'(') && chars.get(i + 2) != Some(&'(') => {
                let (script, end) = substitution(&chars, i + 1);
                out.push(script);
                i = end;
            }
            '`' => {
                let from = i + 1;
                i = from;
                while chars.get(i).is_some_and(|c| *c != '`') {
                    i += if chars[i] == '\\' { 2 } else { 1 };
                }
                // One that nothing closes is a letter.
                if i < chars.len() {
                    out.push(chars[from..i].iter().collect());
                    i += 1;
                } else {
                    i = from;
                }
            }
            _ => i += 1,
        }
    }
    out
}

/// The body of the PowerShell here-string (`@'`, line break, text, line break, `'@`) whose `@` is
/// at `at`, and the index after it.
fn here_string(chars: &[char], at: usize) -> Option<(String, usize)> {
    let quote = *chars.get(at + 1).filter(|c| matches!(c, '\'' | '"'))?;
    let mut from = at + 2;
    while chars.get(from).is_some_and(|c| is_blank(*c)) {
        from += 1;
    }
    if chars.get(from) != Some(&'\n') {
        return None;
    }
    from += 1;
    let mut line = from;
    while line < chars.len() {
        if chars[line] == quote && chars.get(line + 1) == Some(&'@') {
            let body: String = chars[from..line].iter().collect();
            return Some((body, line + 2));
        }
        line += chars[line..].iter().position(|c| *c == '\n')? + 1;
    }
    None
}

/// How many `( … )` in each other are told apart.
const MAX_GROUPS: usize = 32;

/// Splits a command line into its parts and leaves out its comments, from a `#` at the start of a
/// word to the end of the line.
pub fn split(src: &str) -> Vec<Part> {
    read(src, true)
}

/// Splits a command line of `cmd`, which has no such comments.
pub fn split_cmd(src: &str) -> Vec<Part> {
    read(src, false)
}

/// Whether a part holds a command in backquotes that the shell runs: not in single quotes, not
/// escaped.
pub fn runs_backquote(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let (mut single, mut double) = (false, false);
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\'' if !double => single = !single,
            _ if single => {}
            '$' if !double && chars.get(i + 1) == Some(&'\'') => {
                i = ansi_end(&chars, i);
                continue;
            }
            '\\' => i += 1,
            '"' => double = !double,
            '`' => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

fn read(src: &str, comments: bool) -> Vec<Part> {
    let chars: Vec<char> = src.chars().collect();
    let mut parts: Vec<Part> = Vec::new();
    let mut part = Part::default();
    let mut pending: Vec<End> = Vec::new();
    let (mut single, mut double) = (false, false);
    let mut i = 0;
    let mut line = 1;
    let (mut groups, mut opened): (Vec<usize>, usize) = (Vec::new(), 0);
    // The group that ended last, the groups of process substitutions, and whether a function
    // started; where a word goes on behind an escape or a substitution.
    let mut closed: Option<usize> = None;
    let handed = std::cell::RefCell::new((Vec::<usize>::new(), false));
    let (mut arithmetic, mut glued) = (0, usize::MAX);
    let finish = |parts: &mut Vec<Part>, part: &mut Part, groups: &[usize], line: usize| {
        if !part.text.trim().is_empty() || part.heredoc.is_some() || !part.subs.is_empty() {
            let (substitutions, function) = &*handed.borrow();
            part.handed = *function || substitutions.iter().any(|g| groups.contains(g));
            part.groups = groups[..groups.len().min(MAX_GROUPS)].to_vec();
            part.line = line;
            parts.push(std::mem::take(part));
        } else {
            *part = Part::default();
        }
    };
    while i < chars.len() {
        let c = chars[i];
        if single {
            part.text.push(c);
            single = c != '\'';
            i += 1;
            continue;
        }
        // A line that goes on: `\` before the line break, a backquote in PowerShell.
        if matches!(c, '\\' | '`') {
            let next = i + 1 + usize::from(chars.get(i + 1) == Some(&'\r'));
            if chars.get(next) == Some(&'\n') {
                part.text.push(' ');
                i = next + 1;
                continue;
            }
        }
        if c == '\\' && i + 1 < chars.len() {
            let next = chars[i + 1];
            // A backslash escapes a quote or `$` in double quotes, and a space or quote outside.
            if matches!(next, '"' | '\\' | '$' | '`' | '\'' | ' ') {
                part.text.push(c);
                part.text.push(next);
                i += 2;
                glued = i;
                continue;
            }
        }
        if c == '$' && chars.get(i + 1) == Some(&'(') && chars.get(i + 2) != Some(&'(') {
            let (script, end) = substitution(&chars, i + 1);
            if let Some(name) = variable_alone(&script) {
                part.text.push_str("${env:");
                part.text.push_str(name);
                part.text.push('}');
            } else {
                part.subs.push(script);
                part.text.push_str("$SUB");
            }
            i = end;
            glued = i;
            continue;
        }
        if double {
            part.text.push(c);
            if c == '"' {
                double = false;
            }
            i += 1;
            continue;
        }
        if c == '$' && chars.get(i + 1) == Some(&'\'') {
            let end = ansi_end(&chars, i);
            part.text.extend(&chars[i..end]);
            i = end;
            continue;
        }
        match c {
            '\'' => {
                single = true;
                part.text.push(c);
            }
            '"' => {
                double = true;
                part.text.push(c);
            }
            '\n' => {
                if !pending.is_empty() {
                    finish(&mut parts, &mut part, &groups, line);
                    let mut j = i + 1;
                    for end in std::mem::take(&mut pending) {
                        let (body, after) = heredoc_body(&chars, j, &end, false);
                        j = after;
                        // `cat <<EOF | python3`: the body belongs to the part that asked for it.
                        let asked = parts.iter_mut().find(|p| p.line == line && p.waits > 0);
                        if let Some(asked) = asked {
                            asked.waits -= 1;
                            if !end.quoted {
                                asked.subs.extend(substitutions(&body, true));
                            }
                            asked.heredoc = Some(body);
                        }
                    }
                    i = j;
                    line += 1;
                    continue;
                }
                finish(&mut parts, &mut part, &groups, line);
                line += 1;
            }
            ';' => finish(&mut parts, &mut part, &groups, line),
            '&' if chars.get(i + 1) == Some(&'&') => {
                finish(&mut parts, &mut part, &groups, line);
                i += 1;
            }
            '#' if comments && i != glued && i >= arithmetic && starts_word(&chars, i) => {
                i = line_end(&chars, i);
                continue;
            }
            '|' => {
                part.piped = chars.get(i + 1) != Some(&'|');
                if part.piped
                    && part.text.trim().is_empty()
                    && let Some(last) = parts.last_mut()
                {
                    last.closed = closed;
                }
                finish(&mut parts, &mut part, &groups, line);
                if matches!(chars.get(i + 1), Some('|' | '&')) {
                    i += 1;
                }
            }
            '@' if part.heredoc.is_none() && here_string(&chars, i).is_some() => {
                if let Some((body, end)) = here_string(&chars, i) {
                    if chars[i + 1] == '"' {
                        part.subs.extend(substitutions(&body, false));
                    }
                    part.heredoc = Some(body);
                    part.text.push_str(" @HERE ");
                    i = end;
                    continue;
                }
            }
            '&' if {
                let before = i == 0 || chars[i - 1].is_whitespace();
                let after = chars
                    .get(i + 1)
                    .is_none_or(|n| n.is_whitespace() || *n == ';');
                before && after && !part.text.trim().is_empty()
            } =>
            {
                finish(&mut parts, &mut part, &groups, line);
            }
            '(' => {
                let substitution = part.text.ends_with(['<', '>']);
                finish(&mut parts, &mut part, &groups, line);
                arithmetic = arithmetic.max(arithmetic_end(&chars, i));
                opened += 1;
                groups.push(opened);
                let next = chars[i + 1..].iter().find(|c| !is_blank(**c));
                let mut handed = handed.borrow_mut();
                handed.1 |= next == Some(&')');
                if substitution {
                    handed.0.push(opened);
                }
            }
            ')' => {
                finish(&mut parts, &mut part, &groups, line);
                closed = groups.pop();
            }
            // A here-string stands in the words of its part.
            '<' if chars[i..].starts_with(&['<', '<', '<']) => {
                part.text.push_str("<<<");
                i += 2;
            }
            '<' if chars.get(i + 1) == Some(&'<') && i >= arithmetic => {
                if let Some((end, after)) = heredoc_end(&chars, i) {
                    pending.push(end);
                    part.waits += 1;
                    part.text.push_str("<< HEREDOC");
                    i = after;
                    continue;
                }
                part.text.push(c);
            }
            _ => part.text.push(c),
        }
        i += 1;
    }
    finish(&mut parts, &mut part, &groups, line);
    parts
}

/// Removes the quotes of the words of one part and finds its redirections.
pub fn words(text: &str) -> Words {
    #[derive(Clone, Copy, PartialEq)]
    enum Into {
        Word,
        Out(bool),
        In,
        Here,
        Skip,
    }
    let chars: Vec<char> = text.chars().collect();
    let mut out = Words::default();
    let mut current = String::new();
    let mut started = false;
    let mut target = Into::Word;
    let (mut single, mut double) = (false, false);
    let mut i = 0;
    let flush = |out: &mut Words, current: &mut String, started: &mut bool, target: &mut Into| {
        if *started {
            let word = std::mem::take(current);
            match *target {
                Into::Word => out.words.push(word),
                Into::Out(append) => out.outs.push(Out { path: word, append }),
                Into::In => out.ins.push(word),
                Into::Here => out.here = Some(word),
                Into::Skip => {}
            }
            *target = Into::Word;
        }
        *started = false;
    };
    while i < chars.len() {
        let c = chars[i];
        if single {
            if c == '\'' {
                single = false;
            } else {
                current.push(c);
            }
            i += 1;
            continue;
        }
        if double {
            if c == '"' {
                double = false;
            } else if c == '\\' && matches!(chars.get(i + 1), Some('"' | '\\' | '$' | '`')) {
                current.push(chars[i + 1]);
                i += 1;
            } else {
                current.push(c);
            }
            i += 1;
            continue;
        }
        match c {
            // `$'…'`: `\'` is a letter of it.
            '$' if chars.get(i + 1) == Some(&'\'') => {
                let end = ansi_end(&chars, i);
                let mut letters = chars[(i + 2).min(end)..end.max(i + 3) - 1].iter();
                while let Some(&c) = letters.next() {
                    current.push(match (c, c == '\\') {
                        (_, true) => match letters.next() {
                            Some('n') => '\n',
                            Some('t') => '\t',
                            Some(&other) => other,
                            None => break,
                        },
                        (c, false) => c,
                    });
                }
                started = true;
                i = end;
                continue;
            }
            '\'' => {
                single = true;
                started = true;
            }
            '"' => {
                double = true;
                started = true;
            }
            '\\' if matches!(chars.get(i + 1), Some(' ' | '"' | '\'' | '$' | '`')) => {
                current.push(chars[i + 1]);
                started = true;
                i += 1;
            }
            c if c.is_whitespace() => flush(&mut out, &mut current, &mut started, &mut target),
            '>' => {
                // `2>`, `&>`: the number or `&` is the stream, not a word.
                if started && (current == "&" || current.chars().all(|d| d.is_ascii_digit())) {
                    current.clear();
                    started = false;
                } else {
                    flush(&mut out, &mut current, &mut started, &mut target);
                }
                i += 1;
                let append = chars.get(i) == Some(&'>');
                if append || chars.get(i) == Some(&'|') {
                    i += 1;
                }
                if chars.get(i) == Some(&'&')
                    && chars
                        .get(i + 1)
                        .is_some_and(|n| n.is_ascii_digit() || *n == '-')
                {
                    i += 2;
                    continue;
                }
                target = Into::Out(append);
                continue;
            }
            '<' => {
                flush(&mut out, &mut current, &mut started, &mut target);
                if chars.get(i + 1) == Some(&'<') {
                    i += 2;
                    target = if chars.get(i) == Some(&'<') {
                        Into::Here
                    } else {
                        Into::Skip
                    };
                    while chars.get(i) == Some(&'<') || chars.get(i) == Some(&'-') {
                        i += 1;
                    }
                } else {
                    i += 1;
                    target = Into::In;
                }
                continue;
            }
            _ => {
                current.push(c);
                started = true;
            }
        }
        i += 1;
    }
    flush(&mut out, &mut current, &mut started, &mut target);
    out
}

/// `NAME=value`.
pub fn is_assignment(word: &str) -> bool {
    let Some((name, _)) = word.split_once('=') else {
        return false;
    };
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The command word as it is compared: its file name, in lower case, without `.exe`.
pub fn command_name(word: &str) -> String {
    shown_name(word).to_lowercase()
}

/// The same as a person reads it, in the letters of the line: PowerShell has `Set-Content`.
pub fn shown_name(word: &str) -> &str {
    let name = super::paths::file_name(word);
    match name.char_indices().rev().nth(3) {
        Some((at, _)) if name[at..].eq_ignore_ascii_case(".exe") => &name[..at],
        _ => name,
    }
}

/// The words of a command given as an argv, quoted so that `words` reads them back.
pub fn join_argv(argv: &[String]) -> String {
    argv.iter()
        .map(|a| {
            if !a.is_empty()
                && !a
                    .chars()
                    .any(|c| c.is_whitespace() || "'\"\\$`;&|<>()*?".contains(c))
            {
                a.clone()
            } else {
                format!("'{}'", a.replace('\'', "'\\''"))
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}
