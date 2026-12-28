//! What two agents made of one file (docs/desktop.md sections 7.14 and 12.10): the places where their
//! versions do not fit together, what each version and the base have there, and the function around
//! them. Texts in, texts out: git is read by the caller or by `function_of`.
use super::git;
use crate::flow::scan::{self, Def, Lang};
use serde::Serialize;
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::{
    path::Path,
    time::{Duration, Instant},
};

/// The lines of one place that go to the window.
const MOST: usize = 200;
/// A comparison that takes longer goes on with larger pieces.
const WITHIN: Duration = Duration::from_secs(1);

/// Of the base and of the two versions, in this order.
pub(crate) type Three<T> = [T; 3];

/// One place of one version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Place {
    /// The number of its first line.
    pub start: usize,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Compared {
    /// The function that has the first place, by its name.
    pub symbol: Option<String>,
    /// That function has every place, and each place is this function as a whole.
    pub in_one: bool,
    pub places: Three<Vec<Place>>,
}

/// The lines from the first to the second, which is not one of them.
type Lines = (usize, usize);

/// A part of the base that one version changed, and what stands there now.
struct Change {
    base: Lines,
    own: Lines,
}

/// Compares the texts of a file, `None` for a version that has no such file. A file that is no text
/// has no place.
fn compare(path: &str, texts: Three<Option<&[u8]>>) -> Compared {
    let texts = texts.map(|bytes| std::str::from_utf8(bytes.unwrap_or_default()));
    let [Ok(base), Ok(ours), Ok(theirs)] = texts else {
        return Compared::default();
    };
    let texts = [base, ours, theirs];
    if texts.iter().any(|text| text.contains('\0')) {
        return Compared::default();
    }
    let lines = texts.map(|text| text.lines().collect::<Vec<_>>());
    let found = clashes(&lines);
    let Some(first) = found.first() else {
        return Compared::default();
    };
    let functions = texts.map(|text| functions_of(path, text));
    let whole = around(&functions, &found);
    let symbol = match &whole {
        Some(name) => Some(name.clone()),
        None => around(&functions, std::slice::from_ref(first)),
    };
    let places = std::array::from_fn(|of| {
        let place = |(from, to): Lines| Place {
            start: from + 1,
            lines: lines[of][from..to]
                .iter()
                .take(MOST)
                .map(|line| (*line).to_owned())
                .collect(),
        };
        let Some(name) = &whole else {
            return found.iter().map(|at| place(at[of])).collect();
        };
        let function = functions[of].iter().find(|def| def.name == *name);
        // A version without the function has what stands between its first place and its last.
        let raw = (first[of].0, found[found.len() - 1][of].1);
        vec![place(function.map_or(raw, span))]
    });
    Compared {
        in_one: whole.is_some(),
        symbol,
        places,
    }
}

/// Compares what `commits` have at `path`. Without an answer of git there is no place.
pub(crate) fn between(repo: &Path, base: &str, commits: &[String], path: &str) -> Compared {
    let [ours, theirs] = commits else {
        return Compared::default();
    };
    match git::contents_at(repo, &[base, ours, theirs], path) {
        Some(texts) => compare(path, std::array::from_fn(|of| texts[of].as_deref())),
        None => Compared::default(),
    }
}

/// The function that has every place of the versions `commits` made of `path`, by its name.
pub(super) fn function_of(
    repo: &Path,
    base: &str,
    commits: &[String],
    path: &str,
) -> Option<String> {
    let compared = between(repo, base, commits, path);
    compared.symbol.filter(|_| compared.in_one)
}

/// The places both versions changed, each in its own way: what git cannot put together line by line.
/// Changes that touch each other are one place, as they are for git.
fn clashes(lines: &Three<Vec<&str>>) -> Vec<Three<Lines>> {
    let [base, ours, theirs] = lines;
    let changed = [changes(base, ours), changes(base, theirs)];
    let mut next = [0, 0];
    let mut found = Vec::new();
    loop {
        let starts = |of: usize, next: [usize; 2]| changed[of].get(next[of]).map(|c| c.base.0);
        let Some(from) = [starts(0, next), starts(1, next)]
            .into_iter()
            .flatten()
            .min()
        else {
            break;
        };
        let began = next;
        let mut to = from;
        while let Some(of) = (0..2).find(|of| starts(*of, next).is_some_and(|start| start <= to)) {
            to = to.max(changed[of][next[of]].base.1);
            next[of] += 1;
        }
        let own = |of: usize| {
            let its = &changed[of][began[of]..next[of]];
            let (first, last) = (its.first()?, its.last()?);
            Some((
                first.own.0 - (first.base.0 - from),
                last.own.1 + (to - last.base.1),
            ))
        };
        if let (Some(a), Some(b)) = (own(0), own(1))
            && let Some((a, b)) = apart(ours, theirs, a, b)
        {
            found.push([(from, to), a, b]);
        }
    }
    if found.is_empty() && ours != theirs {
        found.push(hull(lines));
    }
    found
}

/// The two ranges without the lines both have at their beginning and at their end, `None` when
/// nothing is left: both made the same change.
fn apart(ours: &[&str], theirs: &[&str], a: Lines, b: Lines) -> Option<(Lines, Lines)> {
    let (own, its) = (&ours[a.0..a.1], &theirs[b.0..b.1]);
    let head = own.iter().zip(its).take_while(|(a, b)| a == b).count();
    let (own, its) = (&own[head..], &its[head..]);
    let tail = own
        .iter()
        .rev()
        .zip(its.iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    (own.len().max(its.len()) > tail)
        .then_some(((a.0 + head, a.1 - tail), (b.0 + head, b.1 - tail)))
}

/// Everything between the first line and the last one that is not the same in all three: for
/// versions that differ although no line clashes.
fn hull(lines: &Three<Vec<&str>>) -> Three<Lines> {
    let [base, ours, theirs] = lines;
    let shortest = base.len().min(ours.len()).min(theirs.len());
    let head = (0..shortest)
        .take_while(|n| base[*n] == ours[*n] && base[*n] == theirs[*n])
        .count();
    let from_end = |of: &Vec<&'_ str>, n: usize| of[of.len() - 1 - n].to_owned();
    let tail = (0..shortest - head)
        .take_while(|n| {
            let end = from_end(base, *n);
            end == from_end(ours, *n) && end == from_end(theirs, *n)
        })
        .count();
    std::array::from_fn(|of| (head, lines[of].len() - tail))
}

fn changes(base: &[&str], own: &[&str]) -> Vec<Change> {
    let deadline = Some(Instant::now() + WITHIN);
    capture_diff_slices_deadline(Algorithm::Myers, base, own, deadline)
        .iter()
        .filter(|op| !matches!(op, DiffOp::Equal { .. }))
        .map(|op| {
            let (old, new) = (op.old_range(), op.new_range());
            Change {
                base: (old.start, old.end),
                own: (new.start, new.end),
            }
        })
        // One replacement can come as a deletion and an insertion beside it.
        .fold(Vec::new(), |mut all: Vec<Change>, next| {
            match all.last_mut() {
                Some(last) if last.base.1 == next.base.0 && last.own.1 == next.own.0 => {
                    last.base.1 = next.base.1;
                    last.own.1 = next.own.1;
                }
                _ => all.push(next),
            }
            all
        })
}

/// The lines of a definition.
fn span(def: &Def) -> Lines {
    (
        def.line.saturating_sub(1) as usize,
        usize::try_from(def.end).unwrap_or(usize::MAX),
    )
}

fn functions_of(path: &str, text: &str) -> Vec<Def> {
    let Some(lang) = Lang::of(path) else {
        return Vec::new();
    };
    let count = text.lines().count();
    let lines: Vec<&str> = text.lines().collect();
    let is_function = |def: &Def| match def.kind.as_str() {
        "function" | "func" | "fn" | "def" => true,
        // `const add = (a, b) => a + b` is one to whoever reads it.
        "const" | "let" | "var" => {
            let (from, to) = span(def);
            is_arrow(&lines[from.min(count)..to.min(count)].join("\n"))
        }
        _ => false,
    };
    scan::scan(lang, path, text.as_bytes())
        .defs
        .into_iter()
        .filter(|def| usize::try_from(def.end).is_ok_and(|end| end <= count) && is_function(def))
        .collect()
}

/// Whether the text of a definition gives its name a function.
fn is_arrow(text: &str) -> bool {
    let Some((_, value)) = text.split_once('=') else {
        return false;
    };
    let value = value.trim_start();
    let value = value.strip_prefix("async").unwrap_or(value).trim_start();
    if value.starts_with("function") {
        return true;
    }
    let after = if value.starts_with('(') {
        let mut depth = 0;
        let end = value.char_indices().find_map(|(at, c)| {
            depth += match c {
                '(' => 1,
                ')' => -1,
                _ => 0,
            };
            (depth == 0).then_some(at + 1)
        });
        let after = end.map_or("", |end| value[end..].trim_start());
        // What it returns can stand in between.
        match after.strip_prefix(':') {
            Some(returns) => returns.split_once("=>").map_or("", |(_, _)| "=>"),
            None => after,
        }
    } else {
        value
            .trim_start_matches(|c: char| c.is_alphanumeric() || c == '_' || c == '$')
            .trim_start()
    };
    after.starts_with("=>")
}

/// The one function that has all of `places` in both versions. A version that removed the function
/// has nothing at any place.
fn around(functions: &Three<Vec<Def>>, places: &[Three<Lines>]) -> Option<String> {
    let has = |of: usize, def: &Def| {
        let (from, to) = span(def);
        places.iter().all(|place| {
            let (start, end) = place[of];
            if start == end {
                from < start && start < to
            } else {
                from <= start && end <= to
            }
        })
    };
    let gone = |of: usize, name: &str| {
        !functions[of].iter().any(|def| def.name == name)
            && places.iter().all(|place| place[of].0 == place[of].1)
    };
    let named = |of: usize| functions[of].iter().filter(move |def| has(of, def));
    named(1)
        .chain(named(2))
        .map(|def| &def.name)
        .find(|name| (1..3).all(|of| named(of).any(|def| def.name == **name) || gone(of, name)))
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "import { pad } from './pad.mjs';\n\nexport function parseDate(text) {\n  return new Date(text);\n}\n\nexport const rows = (all) => all;\n";

    fn three(base: &str, ours: &str, theirs: &str) -> Compared {
        compare(
            "src/dates.mjs",
            [
                Some(base.as_bytes()),
                Some(ours.as_bytes()),
                Some(theirs.as_bytes()),
            ],
        )
    }

    fn texts(of: &[Place]) -> Vec<(usize, String)> {
        of.iter().map(|p| (p.start, p.lines.join("\n"))).collect()
    }

    #[test]
    fn places_in_one_function_are_that_function_as_a_whole() {
        let ours = BASE.replace(
            "  return new Date(text);",
            "  const [d, m, y] = text.split('/');\n  return `${y}-${m}-${d}`;",
        );
        let theirs = format!(
            "// Dates.\n{}",
            BASE.replace("new Date(text)", "new Date(text).toISOString()")
        );
        let found = three(BASE, &ours, &theirs);
        assert_eq!(found.symbol.as_deref(), Some("parseDate"));
        assert!(found.in_one);
        assert_eq!(
            texts(&found.places[0]),
            [(
                3,
                "export function parseDate(text) {\n  return new Date(text);\n}".to_owned()
            )]
        );
        assert_eq!(found.places[1][0].start, 3);
        assert_eq!(found.places[1][0].lines.len(), 4);
        // The line above it is no place: only one of them has it, and it stays.
        assert_eq!(found.places[2][0].start, 4);
        assert_eq!(found.places[2][0].lines.len(), 3);
    }

    #[test]
    fn places_in_several_functions_are_told_each_by_itself() {
        let ours = BASE
            .replace("new Date(text)", "new Date(text + 'Z')")
            .replace("=> all;", "=> all.filter(Boolean);");
        let theirs = BASE
            .replace("new Date(text)", "Date.parse(text)")
            .replace("=> all;", "=> all.slice();");
        let found = three(BASE, &ours, &theirs);
        assert_eq!(
            (found.symbol.as_deref(), found.in_one),
            (Some("parseDate"), false)
        );
        assert_eq!(
            texts(&found.places[1]),
            [
                (4, "  return new Date(text + 'Z');".to_owned()),
                (
                    7,
                    "export const rows = (all) => all.filter(Boolean);".to_owned()
                )
            ]
        );
        assert_eq!(found.places[0].len(), 2);
        // An arrow function has a name like every other.
        let ours = BASE.replace("=> all;", "=> all.filter(Boolean);");
        let theirs = BASE.replace("=> all;", "=> all.slice();");
        assert_eq!(three(BASE, &ours, &theirs).symbol.as_deref(), Some("rows"));
    }

    #[test]
    fn a_change_both_made_is_no_place_and_its_lines_are_left_out() {
        let ours = BASE.replace("  return new Date(text);", "  check(text);\n  return 1;");
        let theirs = BASE.replace("  return new Date(text);", "  check(text);\n  return 2;");
        let lines: Three<Vec<&str>> =
            [BASE, &ours, &theirs].map(|text| text.lines().collect::<Vec<_>>());
        assert_eq!(clashes(&lines), [[(3, 4), (4, 5), (4, 5)]]);
        let same: Three<Vec<&str>> =
            [BASE, &ours, &ours].map(|text| text.lines().collect::<Vec<_>>());
        assert!(clashes(&same).is_empty());
    }

    #[test]
    fn a_file_that_one_deleted_or_both_made_or_that_is_no_text() {
        let changed = BASE.replace("new Date(text)", "Date.parse(text)");
        let gone = compare(
            "src/dates.mjs",
            [Some(BASE.as_bytes()), None, Some(changed.as_bytes())],
        );
        assert_eq!(texts(&gone.places[1]), [(1, String::new())]);
        assert_eq!(gone.places[2][0].lines.len(), changed.lines().count());
        let made = compare(
            "src/new.py",
            [
                None,
                Some(b"def total(a):\n    return 1\n"),
                Some(b"def total(a):\n    return 2\n"),
            ],
        );
        assert_eq!((made.symbol.as_deref(), made.in_one), (Some("total"), true));
        assert_eq!(texts(&made.places[0]), [(1, String::new())]);
        let binary = [Some(&b"a\0b"[..]), Some(b"a\0c"), Some(b"a\0d")];
        assert_eq!(compare("logo.png", binary), Compared::default());
        let no_text = [Some(&b"\xff\xfe"[..]), Some(b"\xff"), Some(b"\xfe")];
        assert_eq!(compare("notes.txt", no_text), Compared::default());
    }

    #[test]
    fn a_function_one_agent_removed_still_has_its_name() {
        let ours = BASE.replace(
            "export function parseDate(text) {\n  return new Date(text);\n}\n",
            "",
        );
        let theirs = BASE.replace("new Date(text)", "Date.parse(text)");
        let found = three(BASE, &ours, &theirs);
        assert_eq!(found.symbol.as_deref(), Some("parseDate"));
        assert!(found.in_one);
        assert!(found.places[1][0].lines.is_empty());
    }

    #[test]
    fn only_a_value_that_is_a_function_counts_as_one() {
        for text in [
            "const a = (x) => x",
            "const a = async x => x",
            "export const a = (x: number, y = f(1)): string => x",
            "const a = function (x) {}",
        ] {
            assert!(is_arrow(text), "{text}");
        }
        for text in ["const a = b.map((x) => x)", "const a = (1 + 2)", "let a"] {
            assert!(!is_arrow(text), "{text}");
        }
    }
}
