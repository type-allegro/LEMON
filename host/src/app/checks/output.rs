//! What the programs that run tests write about the ones that failed (docs/desktop.md section 14.8).
//!
//! | Program       | A failure begins with                | Its file                                    |
//! | ------------- | ------------------------------------ | ------------------------------------------- |
//! | `node --test` | `✖ title` below `failing tests:`    | `test at file:1:1` above it                 |
//! |               | `not ok 1 - title` (TAP)             | `location`, else the subtest around it      |
//! | vitest        | `FAIL  file > suite > title`         | the same line                               |
//! | jest          | `● suite › title`                    | `FAIL file` above it                        |
//! | pytest        | `____ title ____`                    | `FAILED file::title` at the end             |
//! | `cargo test`  | `---- title stdout ----`             | `Running file`, and the modules of the title |
//! | `go test`     | `--- FAIL: title`                    | `FAIL package` below it, and its lines      |
//!
//! One output can hold several of them, so all are looked for.
use crate::flow::{
    files::{dir_of, is_test, name_of},
    live::checks::colorless,
};
use std::collections::BTreeMap;

/// How many lines about a test are shown.
pub const LINES: usize = 8;

/// A test that failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    /// Where the test can stand, the likeliest first: from the folder of the project or from one
    /// below it.
    pub files: Vec<String>,
    /// `None` when the file failed as a whole.
    pub title: Option<String>,
    pub lines: Vec<String>,
}

/// The output of a check without colours, in which the files of the project have their paths from its
/// folder. `roots`: the ways that folder is written.
pub fn plain(output: &str, roots: &[String]) -> String {
    let mut text = colorless(output).replace("\r\n", "\n");
    for root in roots {
        let slashes = root.replace('\\', "/");
        let doubled = root.replace('\\', "\\\\");
        for (top, border) in [(&slashes, "/"), (root, "\\"), (&doubled, "\\\\")] {
            let top = top.trim_end_matches(['/', '\\']);
            for scheme in ["file:///", "file://", ""] {
                text = text.replace(&format!("{scheme}{top}{border}"), "");
            }
        }
    }
    text
}

/// The tests that failed, in the order they are written.
pub fn failures(text: &str) -> Vec<Failure> {
    let lines: Vec<&str> = text.lines().collect();
    let mut found: Vec<Failure> = Vec::new();
    for read in [spec, tap, vitest, jest, pytest, cargo, go] {
        for failure in read(&lines) {
            let same = |f: &Failure| f.files == failure.files && f.title == failure.title;
            if !found.iter().any(same) {
                found.push(failure);
            }
        }
    }
    found
}

/// The last lines of an output that nobody can take apart.
pub fn last(text: &str) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    let kept = kept(&lines);
    shown(kept[kept.len().saturating_sub(LINES)..].iter().copied())
}

/// The first lines of what was written about a test.
fn first(lines: &[&str]) -> Vec<String> {
    shown(kept(lines).into_iter().take(LINES))
}

/// Lines without what they are all indented by.
fn shown<'l>(lines: impl Iterator<Item = &'l str>) -> Vec<String> {
    let lines: Vec<&str> = lines.map(str::trim_end).collect();
    let indent = |line: &&str| line.len() - line.trim_start().len();
    let least = lines.iter().map(indent).min().unwrap_or(0);
    lines
        .iter()
        .map(|line| line.get(least..).unwrap_or(line.trim_start()).to_owned())
        .collect()
}

// ------------------------------------------------------------------------- the frames of a stack

/// The file of `file:12` or `file:12:3`.
fn placed(text: &str) -> Option<&str> {
    let numbered = |text: &str| -> Option<usize> {
        let (before, number) = text.rsplit_once(':')?;
        let is_number = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
        is_number.then_some(before.len())
    };
    let end = numbered(text)?;
    let end = numbered(&text[..end]).unwrap_or(end);
    Some(&text[..end]).filter(|file| !file.is_empty())
}

/// Whether a file is one of the project. `plain` took the project's folder off its paths, so a path
/// from the root of the disk lies outside.
fn is_own(file: &str) -> bool {
    let bytes = file.as_bytes();
    let rooted = file.starts_with(['/', '\\', '<']) || bytes.get(1) == Some(&b':');
    let named = file.starts_with("node:") || file.starts_with("internal/") || file.contains("://");
    let mut folders = file.split(['/', '\\']);
    let others = folders.any(|part| {
        matches!(
            part,
            "node_modules" | "site-packages" | "dist-packages" | ".."
        )
    });
    !rooted && !named && !others
}

/// Whether a line is a frame of a JavaScript stack, and then whether it lies in the project.
fn script_frame(line: &str) -> Option<bool> {
    let line = line.trim();
    let line = line.strip_suffix(" {").unwrap_or(line);
    let rest = line
        .strip_prefix("at ")
        .or_else(|| line.strip_prefix("❯ "))?;
    let place = match rest.strip_suffix(')').and_then(|r| r.rsplit_once('(')) {
        Some((_, place)) => place,
        None => rest.strip_prefix("async ").unwrap_or(rest),
    };
    // Between the function and the place of vitest stands a blank; a path can hold blanks too.
    let place = match line.starts_with('❯') {
        true => place.rsplit_once("  ").map_or(place, |(_, place)| place),
        false => place,
    };
    if place == "<anonymous>" || place == "native" || place.starts_with("index ") {
        return Some(false);
    }
    placed(place).map(|file| {
        is_own(file)
            && !file
                .split(' ')
                .any(|word| word.starts_with("node:") || word.contains("node_modules/"))
    })
}

/// The lines that say something, without the frames that lie outside of the project.
fn kept<'l>(lines: &[&'l str]) -> Vec<&'l str> {
    let mut out: Vec<&'l str> = Vec::new();
    // The code below a frame of Python, which goes with it.
    let mut skipping = false;
    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let python = python_frame(trimmed);
        if let Some(own) = python {
            skipping = !own;
        } else if skipping && line.starts_with([' ', '\t', '>']) {
            continue;
        } else {
            skipping = false;
        }
        if python == Some(false) || script_frame(line) == Some(false) {
            continue;
        }
        // Rust and Go write the function on one line and its place on the next.
        let next = lines.get(i + 1).map_or("", |next| next.trim());
        if numbered_frame(trimmed)
            && !next
                .strip_prefix("at ")
                .and_then(placed)
                .is_some_and(is_own)
        {
            continue;
        }
        if go_place(trimmed) == Some(false) {
            continue;
        }
        if !line.starts_with([' ', '\t']) && go_place(next) == Some(false) {
            continue;
        }
        out.push(line);
    }
    out
}

/// `/usr/lib/python3/json/decoder.py:355: in decode` or `File "…", line 355, in decode`.
fn python_frame(line: &str) -> Option<bool> {
    if let Some(rest) = line.strip_prefix("File \"") {
        let (file, rest) = rest.split_once('"')?;
        return rest.starts_with(", line ").then(|| is_own(file));
    }
    let (place, _) = line.split_once(": in ")?;
    let file = placed(place).filter(|file| file.ends_with(".py"))?;
    Some(is_own(file))
}

/// `12: core::panicking::panic_fmt` of a backtrace of Rust.
fn numbered_frame(line: &str) -> bool {
    line.split_once(": ").is_some_and(|(number, name)| {
        number.bytes().all(|b| b.is_ascii_digit()) && name.contains("::") && !name.contains(' ')
    })
}

/// `/usr/local/go/src/testing/testing.go:1689 +0x21f`.
fn go_place(line: &str) -> Option<bool> {
    let place = line.split_once(" +0x").map_or(line, |(place, _)| place);
    let file = placed(place).filter(|file| file.ends_with(".go") && !file.contains(' '))?;
    let traced = line.contains(" +0x") || !is_own(file);
    traced.then(|| is_own(file))
}

// ----------------------------------------------------------------------------------- node --test

/// A title without the time behind it: `adds (1.43ms)`.
fn untimed(title: &str) -> &str {
    let timed = title
        .strip_suffix("ms)")
        .and_then(|rest| rest.rsplit_once(" ("));
    match timed {
        Some((title, time)) if time.bytes().all(|b| b.is_ascii_digit() || b == b'.') => title,
        _ => title,
    }
}

/// Whether the text is the path of a test file: `node --test` takes a file for a test around its tests.
fn is_file(text: &str) -> bool {
    is_test(&text.replace('\\', "/")) && name_of(text).contains('.') && !text.contains(" > ")
}

/// The file of the first frame that lies in a test.
fn framed(lines: &[&str]) -> Vec<String> {
    let places = lines.iter().filter_map(|line| {
        let line = line.trim().trim_end_matches([')', '{', ' ']);
        placed(line.rsplit_once('(').map_or(line, |(_, place)| place))
    });
    let place = |file: &str| file.strip_prefix("at ").unwrap_or(file).to_owned();
    let mut own = places.filter(|file| is_own(file)).map(place);
    own.find(|file| is_file(file)).into_iter().collect()
}

/// What stands above the results about a file that did not run to its end.
fn about(lines: &[&str], file: &str) -> Vec<String> {
    let result = |line: &str| {
        ["✖", "✔", "▶", "ℹ", "ok ", "not ok ", "Subtest: "]
            .iter()
            .any(|mark| line.starts_with(mark))
    };
    let lines = lines
        .iter()
        .map(|line| line.strip_prefix("# ").unwrap_or(line));
    let lines: Vec<&str> = lines.collect();
    let Some(at) = lines
        .iter()
        .position(|line| line.contains(file) && !result(line))
    else {
        return Vec::new();
    };
    let end = lines[at..].iter().position(|line| result(line));
    first(&lines[at..end.map_or(lines.len(), |end| at + end)])
}

fn of_node(all: &[&str], file: Option<String>, title: &str, lines: &[&str]) -> Failure {
    let files = match file {
        Some(file) => vec![file],
        None if is_file(title) => vec![title.to_owned()],
        None => framed(lines),
    };
    let whole = files
        .iter()
        .any(|file| title == file || title.ends_with(&format!("/{file}")));
    let mut said = if whole {
        about(all, &files[0])
    } else {
        Vec::new()
    };
    if said.is_empty() {
        said = first(lines);
    }
    Failure {
        files,
        title: (!whole).then(|| title.to_owned()),
        lines: said,
    }
}

fn spec(lines: &[&str]) -> Vec<Failure> {
    let header = lines.iter().position(|line| *line == "✖ failing tests:");
    let start = header.map(|at| at + 1);
    let start = start.or_else(|| lines.iter().position(|line| line.starts_with("test at ")));
    let Some(start) = start else {
        return Vec::new();
    };
    let list = &lines[start..];
    let begins = |line: &str| line.starts_with("✖ ") || line.starts_with("test at ");
    let ends = |line: &str| begins(line) || line.starts_with("npm ");
    let mut out = Vec::new();
    let mut file = None;
    let mut at = 0;
    while at < list.len() {
        let line = list[at];
        at += 1;
        if let Some(place) = line.strip_prefix("test at ") {
            file = placed(place).map(str::to_owned);
        } else if let Some(title) = line.strip_prefix("✖ ") {
            let more = list[at..].iter().position(|line| ends(line));
            let body = &list[at..more.map_or(list.len(), |more| at + more)];
            at += body.len();
            // The suite around tests that failed.
            let suite = body.iter().any(|line| {
                let line = line.trim().trim_matches('\'');
                line.ends_with(" subtest failed") || line.ends_with(" subtests failed")
            });
            if !suite {
                out.push(of_node(lines, file.take(), untimed(title), body));
            }
        }
    }
    out
}

/// A line of TAP as it was meant: comments, titles and quoted values double their backslashes, and with
/// them the paths of Windows.
fn unescaped(line: &str) -> String {
    let text = line.trim_start();
    let is_key = |key: &str| key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    let value = text.split_once(": '").is_some_and(|(key, _)| is_key(key)) && text.ends_with('\'');
    if value || text.starts_with('#') || text.starts_with("not ok ") {
        return line.replace(r"\\", r"\");
    }
    line.to_owned()
}

fn tap(lines: &[&str]) -> Vec<Failure> {
    let lines: Vec<String> = lines.iter().map(|line| unescaped(line)).collect();
    let lines: &[&str] = &lines.iter().map(String::as_str).collect::<Vec<_>>();
    let mut out = Vec::new();
    // The subtests around a line, by their indentation.
    let mut around: BTreeMap<usize, &str> = BTreeMap::new();
    for (at, line) in lines.iter().enumerate() {
        let text = line.trim_start();
        let indent = line.len() - text.len();
        if let Some(name) = text.strip_prefix("# Subtest: ") {
            around.retain(|other, _| *other < indent);
            around.insert(indent, name);
        }
        let Some(rest) = text.strip_prefix("not ok ") else {
            continue;
        };
        let rest = rest
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .trim_start();
        let title = rest.strip_prefix("- ").unwrap_or(rest);
        let upper = title.to_uppercase();
        if upper.contains(" # TODO") || upper.contains(" # SKIP") {
            continue;
        }
        let title = title.replace("\\#", "#");
        let body = lines.get(at + 1..).unwrap_or_default();
        let body = match body.first() {
            Some(begin) if begin.trim() == "---" => {
                let end = body.iter().position(|line| line.trim() == "...");
                &body[1..end.unwrap_or(body.len())]
            }
            _ => &[],
        };
        let Some(told) = Told::read(body) else {
            continue;
        };
        let outer = around.range(..indent).rev().map(|(_, name)| *name);
        let outer = outer.filter(|name| is_file(name)).map(str::to_owned).next();
        let place = told.place.as_deref().and_then(placed).map(str::to_owned);
        let lines_of: Vec<&str> = told.lines.iter().map(String::as_str).collect();
        out.push(of_node(lines, place.or(outer), &title, &lines_of));
    }
    out
}

/// The block below a line of TAP.
struct Told {
    place: Option<String>,
    lines: Vec<String>,
}

impl Told {
    /// `None` for a suite around tests that failed.
    fn read(body: &[&str]) -> Option<Told> {
        // What says nothing of the failure, or says it once more.
        let noise = |key: &str| {
            [
                "duration_ms",
                "type",
                "failureType",
                "exitCode",
                "signal",
                "code",
                "name",
                "operator",
            ]
            .contains(&key)
        };
        let mut told = Told {
            place: None,
            lines: Vec::new(),
        };
        let indent = |line: &str| line.len() - line.trim_start().len();
        let least = body.iter().filter(|line| !line.trim().is_empty());
        let least = least.map(|line| indent(line)).min().unwrap_or(0);
        let mut key = "";
        for line in body {
            if indent(line) > least || line.trim().is_empty() {
                match key {
                    "stack" => {
                        let line = line.trim();
                        told.lines
                            .push(format!("at {}", line.trim_start_matches("at ")));
                    }
                    key if noise(key) => {}
                    _ => told
                        .lines
                        .push(line.get(least + 2..).unwrap_or("").to_owned()),
                }
                continue;
            }
            let Some((name, value)) = line.trim().split_once(':') else {
                continue;
            };
            key = name;
            let value = value.trim();
            let text = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\''));
            let text = text.map_or(value.to_owned(), |text| text.replace("''", "'"));
            match name {
                "failureType" if value.contains("subtestsFailed") => return None,
                "location" => told.place = Some(text),
                "stack" => {}
                _ if noise(name) => {}
                "error" if value.starts_with('|') || value.starts_with('>') => {}
                "error" => told.lines.push(text),
                _ => told.lines.push(format!("{name}: {text}")),
            }
        }
        Some(told)
    }
}

// ------------------------------------------------------------------------------- vitest and jest

/// What stands behind `FAIL` at the start of a line.
fn failed(line: &str) -> Option<&str> {
    let rest = line.trim_start().strip_prefix("FAIL")?;
    let rest = rest.starts_with(' ').then(|| rest.trim())?;
    // The name of the project before the file.
    let rest = match rest.strip_prefix('|').and_then(|r| r.split_once('|')) {
        Some((_, rest)) => rest.trim_start(),
        None => rest,
    };
    Some(rest).filter(|rest| !rest.is_empty())
}

/// The file and the title of a line of vitest.
fn vitest_title(line: &str) -> Option<(&str, Option<&str>)> {
    let rest = failed(line)?;
    if let Some((file, again)) = rest.split_once(" [ ")
        && again.trim_end_matches([']', ' ']) == file
    {
        return Some((file, None));
    }
    let (file, title) = rest.split_once(" > ")?;
    Some((file, Some(title)))
}

fn vitest(lines: &[&str]) -> Vec<Failure> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        // Tests with one and the same error stand together above it.
        let titles: Vec<_> = lines[at..]
            .iter()
            .map_while(|line| vitest_title(line))
            .collect();
        if titles.is_empty() {
            at += 1;
            continue;
        }
        at += titles.len();
        let ends = |line: &&str| line.trim().starts_with("⎯⎯") || vitest_title(line).is_some();
        let more = lines[at..].iter().position(ends);
        let body = &lines[at..more.map_or(lines.len(), |more| at + more)];
        at += body.len();
        out.extend(titles.into_iter().map(|(file, title)| Failure {
            files: vec![file.to_owned()],
            title: title.map(str::to_owned),
            lines: first(body),
        }));
    }
    out
}

fn jest(lines: &[&str]) -> Vec<Failure> {
    let mut out = Vec::new();
    let mut file: Option<&str> = None;
    let mut at = 0;
    while at < lines.len() {
        let line = lines[at];
        at += 1;
        if let Some(rest) = failed(line).filter(|_| vitest_title(line).is_none()) {
            // `FAIL unit test/a.test.js (5.2 s)`: the project before it, the time behind it.
            let rest = match rest.rsplit_once(" (") {
                Some((rest, time)) if time.ends_with("s)") => rest,
                _ => rest,
            };
            let last = rest.rsplit_once(' ').map(|(_, last)| last);
            let alone = last.filter(|last| is_file(last) && !is_file(rest.trim_end_matches(last)));
            file = Some(alone.unwrap_or(rest));
            continue;
        }
        if line.trim_start().starts_with("PASS ") {
            file = None;
            continue;
        }
        let Some(title) = line.strip_prefix("  ● ") else {
            continue;
        };
        let ends = |line: &str| {
            line.starts_with("  ● ") || !line.is_empty() && !line.starts_with([' ', '\t'])
        };
        let more = lines[at..].iter().position(|line| ends(line));
        let body = &lines[at..more.map_or(lines.len(), |more| at + more)];
        at += body.len();
        let title = title.trim();
        // What a test wrote itself.
        if title == "Console" {
            continue;
        }
        let files = match file {
            Some(file) => vec![file.to_owned()],
            None => framed(body),
        };
        out.push(Failure {
            files,
            title: (title != "Test suite failed to run").then(|| title.to_owned()),
            lines: first(body),
        });
    }
    out
}

// ---------------------------------------------------------------------------------------- pytest

/// The text of a line that a sign fills to both sides: `=== FAILURES ===`.
fn titled(line: &str, sign: char) -> Option<&str> {
    let line = line.trim_end();
    let inner = line.strip_prefix(sign)?.strip_suffix(sign)?;
    let inner = inner.trim_matches(sign);
    let title = inner.strip_prefix(' ')?.strip_suffix(' ')?.trim();
    let said = !title.is_empty() && !title.chars().all(|c| c == sign || c == ' ');
    said.then_some(title)
}

fn pytest(lines: &[&str]) -> Vec<Failure> {
    let mut sections: Vec<(&str, &[&str])> = Vec::new();
    let mut open = false;
    let mut from: Option<(&str, usize)> = None;
    let mut summary: Vec<(&str, Option<&str>, &str)> = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        let big = titled(line, '=');
        let small = titled(line, '_').filter(|_| open);
        if (big.is_some() || small.is_some())
            && let Some((title, start)) = from.take()
        {
            sections.push((title, &lines[start..at]));
        }
        if let Some(title) = big {
            open = matches!(title, "FAILURES" | "ERRORS");
        }
        from = from.or(small.map(|title| (title, at + 1)));
        let failed = line
            .strip_prefix("FAILED ")
            .or_else(|| line.strip_prefix("ERROR "));
        if let Some(rest) = failed {
            let (id, said) = rest.split_once(" - ").unwrap_or((rest, ""));
            let (file, title) = match id.split_once("::") {
                Some((file, title)) => (file, Some(title)),
                None => (id, None),
            };
            if file.ends_with(".py") {
                summary.push((file, title, said));
            }
        }
    }
    if let Some((title, start)) = from {
        sections.push((title, &lines[start..]));
    }
    let mut out = Vec::new();
    for (file, title, said) in summary {
        let is_of = |name: &str| match title {
            Some(title) => {
                let title = title.replace("::", ".");
                name == title || name.starts_with("ERROR at ") && name.ends_with(&title)
            }
            None => name.starts_with("ERROR collecting ") && name.ends_with(file),
        };
        let section = sections.iter().position(|(name, _)| is_of(name));
        let body = section.map(|at| python_lines(sections.remove(at).1));
        let body = body.filter(|lines| !lines.is_empty());
        let said = Some(said).filter(|said| !said.is_empty()).into_iter();
        out.push(Failure {
            files: vec![file.to_owned()],
            title: title.map(str::to_owned),
            lines: body.unwrap_or_else(|| shown(said)),
        });
    }
    // Without the list at the end, the places say the file.
    for (name, body) in sections {
        let places = body.iter().filter_map(|line| {
            let (place, _) = line
                .split_once(": ")
                .unwrap_or((line.trim_end_matches(':'), ""));
            placed(place).filter(|file| is_file(file) && is_own(file))
        });
        let collected = name.strip_prefix("ERROR collecting ");
        let file = collected.or(places.into_iter().next());
        out.push(Failure {
            files: file.into_iter().map(str::to_owned).collect(),
            title: collected.is_none().then(|| name.replace('.', "::")),
            lines: python_lines(body),
        });
    }
    out
}

/// pytest writes a whole function down to the line that failed, so its lines begin there: the ones it
/// marks with `>`, what it says of them (`E`), and where that is.
fn python_lines(body: &[&str]) -> Vec<String> {
    if !body.iter().any(|line| line.starts_with('>')) {
        return first(body);
    }
    let mut out: Vec<&str> = Vec::new();
    for frame in body.split(|line| line.starts_with("_ _ ")) {
        let place = |line: &&&str| {
            let (place, _) = line
                .split_once(": ")
                .unwrap_or((line.trim_end_matches(':'), ""));
            placed(place).is_some_and(|file| file.ends_with(".py") && !file.starts_with(' '))
        };
        let at = frame.iter().rev().find(place);
        let own = at.is_none_or(|line| is_own(line));
        let told = frame.iter().filter(|line| {
            line.starts_with("E ") || own && (line.starts_with('>') || Some(*line) == at)
        });
        out.extend(told);
    }
    shown(out.into_iter().take(LINES))
}

// ------------------------------------------------------------------------------------ cargo test

fn cargo(lines: &[&str]) -> Vec<Failure> {
    let mut out = Vec::new();
    // The file its tests are compiled from.
    let mut target: Option<&str> = None;
    for (at, line) in lines.iter().enumerate() {
        if let Some(rest) = line.trim_start().strip_prefix("Running ") {
            let rest = rest.strip_prefix("unittests ").unwrap_or(rest);
            let file = rest.rsplit_once(" (").map_or(rest, |(file, _)| file);
            target = Some(file).filter(|file| file.ends_with(".rs"));
        }
        if line.trim_start().starts_with("Doc-tests ") {
            target = None;
        }
        let title = line.strip_prefix("---- ");
        let title = title.and_then(|rest| rest.strip_suffix(" ----"));
        let Some(title) = title.and_then(|title| title.rsplit_once(" std")) else {
            continue;
        };
        let title = title.0;
        let ends = |line: &str| {
            line.starts_with("---- ") || line == "failures:" || line.starts_with("test result: ")
        };
        let rest = &lines[at + 1..];
        let end = rest
            .iter()
            .position(|line| ends(line))
            .unwrap_or(rest.len());
        let roots = match target {
            Some(file) => vec![file.to_owned()],
            None => rest.iter().find_map(|line| rerun(line)).unwrap_or_default(),
        };
        let mut files = Vec::new();
        for root in &roots {
            let folder = dir_of(root);
            let mut modules: Vec<&str> = title.split("::").collect();
            // The last name is the function.
            while modules.pop().is_some() && !modules.is_empty() {
                let path = modules.join("/");
                files.push(format!("{folder}/{path}.rs"));
                files.push(format!("{folder}/{path}/mod.rs"));
            }
        }
        files.extend(roots);
        out.push(Failure {
            files,
            title: Some(title.to_owned()),
            lines: first(&rest[..end]),
        });
    }
    out
}

/// The files a target can begin with, from `error: test failed, to rerun pass …`.
fn rerun(line: &str) -> Option<Vec<String>> {
    let (_, rest) = line.split_once("to rerun pass ")?;
    let mut words = rest.trim_matches(['`', '\'', ' ']).split_whitespace();
    while let Some(word) = words.next() {
        match word {
            "--test" => {
                let name = words.next()?;
                return Some(vec![
                    format!("tests/{name}.rs"),
                    format!("tests/{name}/main.rs"),
                ]);
            }
            "--lib" => return Some(vec!["src/lib.rs".to_owned()]),
            "--bin" => {
                let name = words.next()?;
                return Some(vec![
                    format!("src/bin/{name}.rs"),
                    format!("src/bin/{name}/main.rs"),
                    "src/main.rs".to_owned(),
                ]);
            }
            _ => {}
        }
    }
    None
}

// --------------------------------------------------------------------------------------- go test

/// The name behind `--- FAIL: `, and how far that is indented.
fn go_title(line: &str) -> Option<(usize, &str)> {
    let text = line.trim_start();
    let rest = text.strip_prefix("--- FAIL: ")?;
    let title = rest.rsplit_once(" (").map_or(rest, |(title, _)| title);
    Some((line.len() - text.len(), title))
}

fn go(lines: &[&str]) -> Vec<Failure> {
    let mut out = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        let Some((indent, title)) = go_title(line) else {
            continue;
        };
        let rest = &lines[at + 1..];
        let deeper = |line: &str| {
            let text = line.trim_start();
            text.is_empty() || line.len() - text.len() > indent && !text.starts_with("--- ")
        };
        let mut body = &rest[..rest.iter().take_while(|line| deeper(line)).count()];
        // A test around others that failed, which says nothing itself.
        let inner = rest.get(body.len()).and_then(|line| go_title(line));
        let around = inner.is_some_and(|(more, _)| more > indent);
        let empty = |body: &[&str]| body.iter().all(|line| line.trim().is_empty());
        if empty(body) && around {
            continue;
        }
        if empty(body) && rest.first().is_some_and(|line| line.starts_with("panic: ")) {
            let end = rest.iter().position(|line| line.starts_with("FAIL"));
            body = &rest[..end.unwrap_or(rest.len())];
        }
        if empty(body) {
            // With `-v` its lines stand above, behind the line that says it runs.
            let runs = |line: &&str| {
                let name = line.strip_prefix("=== ").and_then(|l| l.split_once(' '));
                name.is_some_and(|(_, name)| name.trim() == title)
            };
            let from = lines[..at].iter().rposition(runs);
            body = from.map_or(&[], |from| &lines[from + 1..at]);
            let end = body.iter().position(|line| line.starts_with("=== "));
            body = &body[..end.unwrap_or(body.len())];
        }
        let package = rest.iter().find_map(|line| {
            let rest = line.strip_prefix("FAIL")?;
            let rest = rest.strip_prefix(['\t', ' '])?;
            rest.split_whitespace().next()
        });
        out.push(Failure {
            files: go_files(body, package.unwrap_or("")),
            title: Some(title.to_owned()),
            lines: first(body),
        });
    }
    out
}

/// The test files that lines name, in the folder of their package: its name begins with that of the
/// module, which is no folder.
fn go_files(body: &[&str], package: &str) -> Vec<String> {
    let words = body.iter().flat_map(|line| line.split_whitespace());
    let named = words.filter_map(|word| {
        let end = word.find("_test.go")? + "_test.go".len();
        Some(&word[..end]).filter(|file| is_own(file))
    });
    let Some(file) = named.into_iter().next() else {
        return Vec::new();
    };
    if file.contains('/') {
        return vec![file.to_owned()];
    }
    let mut out = Vec::new();
    let mut folder = package;
    while let Some((_, rest)) = folder.split_once('/') {
        out.push(format!("{rest}/{file}"));
        folder = rest;
    }
    // The package of the module's own folder: nowhere else.
    out.push(format!("./{file}"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What each program wrote about its project in `tests/app/checks`.
    macro_rules! written {
        ($file:literal) => {
            plain(
                include_str!(concat!("../../../../tests/app/checks/", $file)),
                &["/home/user/notes".to_owned()],
            )
        };
    }

    /// The first place, the title and the lines of each failure.
    fn read(text: &str) -> Vec<(String, Option<String>, Vec<String>)> {
        let found = failures(text).into_iter();
        let first = |files: Vec<String>| files.into_iter().next().unwrap_or_default();
        found.map(|f| (first(f.files), f.title, f.lines)).collect()
    }

    fn is(file: &str, title: &str, lines: &[&str]) -> (String, Option<String>, Vec<String>) {
        (
            file.to_owned(),
            (!title.is_empty()).then(|| title.to_owned()),
            lines.iter().map(|line| (*line).to_owned()).collect(),
        )
    }

    #[test]
    fn node_says_it_as_spec() {
        let broken = [
            "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'src/gone.mjs' imported from test/broken.test.mjs",
            "  code: 'ERR_MODULE_NOT_FOUND',",
            "  url: 'src/gone.mjs'",
            "}",
            "Node.js v24.21.0",
        ];
        assert_eq!(
            read(&written!("node/spec.txt")),
            [
                is("test/broken.test.mjs", "", &broken),
                is(
                    "test/total.test.mjs",
                    "adds the amounts",
                    &[
                        "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
                        "6 !== 5",
                        "    at TestContext.<anonymous> (test/total.test.mjs:6:10)",
                        "  generatedMessage: true,",
                        "  code: 'ERR_ASSERTION',",
                        "  actual: 6,",
                        "  expected: 5,",
                        "  operator: 'strictEqual',",
                    ],
                ),
                is(
                    "test/total.test.mjs",
                    "reads a short date",
                    &[
                        "RangeError: Invalid date: 25-12",
                        "    at monthOf (src/total.mjs:6:41)",
                        "    at TestContext.<anonymous> (test/total.test.mjs:14:18)",
                    ],
                ),
            ]
        );
    }

    #[test]
    fn node_says_it_as_tap() {
        let said = read(&written!("node/tap.txt"));
        let names: Vec<_> = said
            .iter()
            .map(|(file, title, _)| (&**file, title.as_deref()))
            .collect();
        assert_eq!(
            names,
            [
                ("test/broken.test.mjs", None),
                ("test/total.test.mjs", Some("adds the amounts")),
                ("test/total.test.mjs", Some("reads a short date")),
            ]
        );
        assert!(
            said[0].2[0].contains("Cannot find module 'src/gone.mjs'"),
            "{:?}",
            said[0].2
        );
        assert_eq!(
            said[1].2,
            [
                "Expected values to be strictly equal:",
                "6 !== 5",
                "expected: 5",
                "actual: 6",
                "at TestContext.<anonymous> (test/total.test.mjs:6:10)",
            ]
        );
        assert_eq!(
            said[2].2,
            [
                "Invalid date: 25-12",
                "at monthOf (src/total.mjs:6:41)",
                "at TestContext.<anonymous> (test/total.test.mjs:14:18)",
            ]
        );
    }

    #[test]
    fn vitest_says_it_with_colours_and_without() {
        let adds = is(
            "test/total.test.ts",
            "adds the amounts",
            &[
                "AssertionError: expected 6 to be 5 // Object.is equality",
                "- Expected",
                "+ Received",
                "- 5",
                "+ 6",
                " ❯ test/total.test.ts:5:25",
                "      3|",
                "      4| test(\"adds the amounts\", () => {",
            ],
        );
        let reads = is(
            "test/total.test.ts",
            "months > reads a short date",
            &[
                "RangeError: Invalid date: 25-12",
                " ❯ test/total.test.ts:13:12",
                "     11|   });",
                "     12|   it(\"reads a short date\", () => {",
                "     13|     expect(monthOf(\"25-12\")).toBe(\"2025-12\");",
                "       |            ^",
                "     14|   });",
                "     15| });",
            ],
        );
        let broken = is(
            "test/broken.test.ts",
            "",
            &[
                "Error: Cannot find module '../src/gone' imported from test/broken.test.ts",
                " ❯ test/broken.test.ts:1:1",
                "      1| import { gone } from \"../src/gone\";",
                "       | ^",
                "      2|",
                "      3| gone();",
            ],
        );
        assert_eq!(
            read(&written!("vitest/output.txt")),
            [broken, adds.clone(), reads.clone()]
        );
        assert_eq!(read(&written!("vitest/colour.txt")), [adds, reads]);
    }

    #[test]
    fn jest_says_it_once_and_not_what_a_test_wrote() {
        let said = read(&written!("jest/output.txt"));
        assert_eq!(
            said,
            [
                is(
                    "test/total.test.js",
                    "adds the amounts",
                    &[
                        "expect(received).toBe(expected) // Object.is equality",
                        "Expected: 5",
                        "Received: 6",
                        "  2 |",
                        "  3 | test(\"adds the amounts\", () => {",
                        "> 4 |   expect(total([2, 3])).toBe(5);",
                        "    |                         ^",
                        "  5 | });",
                    ],
                ),
                is(
                    "test/total.test.js",
                    "months › reads a short date",
                    &[
                        "RangeError: Invalid date: 25-12",
                        "  4 |",
                        "  5 | function monthOf(date) {",
                        "> 6 |   if (!/^\\d{4}-\\d{2}/.test(date)) throw new RangeError(`Invalid date: ${date}`);",
                        "    |                                          ^",
                        "  7 |   return date.slice(0, 7);",
                        "  8 | }",
                        "  9 |",
                    ],
                ),
                is(
                    "test/broken.test.js",
                    "",
                    &[
                        "Cannot find module '../src/gone' from 'test/broken.test.js'",
                        "> 1 | const { gone } = require(\"../src/gone\");",
                        "    |                  ^",
                        "  2 |",
                        "  3 | test(\"is gone\", () => gone());",
                        "  at Object.require (test/broken.test.js:1:18)",
                    ],
                ),
            ]
        );
    }

    #[test]
    fn pytest_says_it_in_its_sections() {
        assert_eq!(
            read(&written!("pytest/output.txt")),
            [
                is(
                    "tests/test_total.py",
                    "test_adds_the_amounts",
                    &[
                        ">       assert total([2, 3]) == 5",
                        "E       assert 6 == 5",
                        "E        +  where 6 = total([2, 3])",
                        "tests/test_total.py:5: AssertionError",
                    ],
                ),
                is(
                    "tests/test_total.py",
                    "TestMonths::test_reads_a_short_date",
                    &[
                        ">       assert month_of(\"25-12\") == \"2025-12\"",
                        "tests/test_total.py:13:",
                        ">           raise ValueError(f\"Invalid date: {date}\")",
                        "E           ValueError: Invalid date: 25-12",
                        "notes/total.py:8: ValueError",
                    ],
                ),
            ]
        );
        assert_eq!(
            read(&written!("pytest/collect.txt")),
            [is(
                "tests/test_broken.py",
                "",
                &[
                    "ImportError while importing test module 'tests/test_broken.py'.",
                    "Hint: make sure your test modules/packages have valid Python names.",
                    "Traceback:",
                    "tests/test_broken.py:1: in <module>",
                    "    from notes.gone import gone",
                    "E   ModuleNotFoundError: No module named 'notes.gone'",
                ],
            )]
        );
    }

    #[test]
    fn cargo_says_where_the_test_can_stand() {
        let text = written!("cargo/output.txt");
        assert_eq!(
            read(&text),
            [
                is(
                    "src/total/tests.rs",
                    "total::tests::adds_nothing",
                    &[
                        "thread 'total::tests::adds_nothing' (3728609) panicked at src/total.rs:15:9:",
                        "assertion `left == right` failed",
                        "  left: 1",
                        " right: 0",
                        "note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace",
                    ],
                ),
                is(
                    "tests/total.rs",
                    "adds_the_amounts",
                    &[
                        "thread 'adds_the_amounts' (3728613) panicked at tests/total.rs:5:5:",
                        "assertion `left == right` failed: two amounts",
                        "  left: 6",
                        " right: 5",
                        "note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace",
                    ],
                ),
                is(
                    "tests/months.rs",
                    "months::reads_a_short_date",
                    &[
                        "thread 'months::reads_a_short_date' (3728615) panicked at src/total.rs:6:19:",
                        "a date has a month",
                    ],
                ),
            ]
        );
        let files: Vec<_> = failures(&text).into_iter().map(|f| f.files).collect();
        assert!(files[0].contains(&"src/total.rs".to_owned()), "{files:?}");
        assert_eq!(files[2].last().unwrap(), "tests/total.rs");
    }

    #[test]
    fn go_says_it_by_package() {
        assert_eq!(
            read(&written!("go/output.txt")),
            [
                is(
                    "notes/total/total_test.go",
                    "TestAddsTheAmounts",
                    &["total_test.go:7: Total(2, 3) = 6, want 5"],
                ),
                is(
                    "notes/total/total_test.go",
                    "TestMonths/adds_nothing",
                    &["total_test.go:19: Total() = 1, want 0"],
                ),
            ]
        );
        assert_eq!(
            read(&written!("go/panic.txt")),
            [is(
                "total/total_test.go",
                "TestReadsAShortDate",
                &[
                    "panic: runtime error: slice bounds out of range [:7] with length 5 [recovered]",
                    "\tpanic: runtime error: slice bounds out of range [:7] with length 5",
                    "goroutine 7 [running]:",
                    "example.com/notes/total.MonthOf(...)",
                    "\ttotal/total.go:12",
                    "example.com/notes/total.TestReadsAShortDate(0xc0000b8680?)",
                    "\ttotal/total_test.go:26 +0x1d",
                ],
            )]
        );
    }

    #[test]
    fn a_package_of_go_does_not_say_where_its_module_ends() {
        let found = failures(&written!("go/output.txt"));
        assert_eq!(
            found[0].files,
            [
                "notes/total/total_test.go",
                "total/total_test.go",
                "./total_test.go"
            ]
        );
    }

    /// Node 24 on Windows, in the folder `C:\work\notes`.
    #[test]
    fn a_path_of_windows_is_read_from_tap() {
        let said = [
            r"# Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\\work\\notes\\src\\gone.mjs' imported from C:\\work\\notes\\test\\broken.test.mjs",
            r"# Subtest: test\\broken.test.mjs",
            r"not ok 1 - test\\broken.test.mjs",
            "  ---",
            r"  location: 'C:\\work\\notes\\test\\broken.test.mjs:1:1'",
            "  error: 'test failed'",
            "  ...",
            "not ok 2 - adds the amounts",
            "  ---",
            r"  location: 'C:\\work\\notes\\test\\total.test.mjs:5:1'",
            "  error: |-",
            r"    '\\d' is kept as it is",
            "  ...",
        ];
        let found = failures(&plain(&said.join("\n"), &[r"C:\work\notes".to_owned()]));
        let read: Vec<_> = (found.iter())
            .map(|f| (f.files[0].as_str(), f.title.as_deref(), f.lines[0].as_str()))
            .collect();
        let error = r"Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'src\gone.mjs' imported from test\broken.test.mjs";
        assert_eq!(
            read,
            [
                (r"test\broken.test.mjs", None, error),
                (
                    r"test\total.test.mjs",
                    Some("adds the amounts"),
                    r"'\\d' is kept as it is"
                ),
            ]
        );
    }

    #[test]
    fn a_folder_of_windows_goes_too() {
        let roots = [r"C:\work\notes".to_owned()];
        assert_eq!(
            plain("at a (file:///C:/work/notes/test/a.test.mjs:1:2)", &roots),
            "at a (test/a.test.mjs:1:2)"
        );
        assert_eq!(
            plain(r"C:\work\notes\test\a.test.mjs", &roots),
            r"test\a.test.mjs"
        );
    }

    #[test]
    fn an_output_that_passed_or_is_unknown_has_no_failures() {
        for text in [
            "",
            "ok\n",
            "1 failing\n  1) adds\n",
            "FAIL\n",
            "error: no such file\n",
        ] {
            assert_eq!(failures(text), [], "{text}");
        }
        assert_eq!(last("\n  a\n\n    b\n\n"), ["a", "  b"]);
    }
}
