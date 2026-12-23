//! How much of an agent's change of a file the result of a Run holds (docs/extension.md section 13.1).
//! git puts every change of a clean merge into it, also one that two agents made alike. What became
//! of a file with a conflict, or of one that was changed after the merge, only its texts tell: they
//! are read once, when the merge is made.
use super::{
    git,
    model::{Change, Run},
};
use serde::{Deserialize, Serialize};
use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
    time::{Duration, Instant},
};

/// Above this a file is compared as a whole.
const MAX_TEXT: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Share {
    /// The result is the agent's version of the file.
    Whole,
    /// All of its change, in a file that is not its version alone.
    Merged,
    /// Some of its change.
    Part,
    /// Nothing of it.
    None,
}

impl Share {
    pub fn word(self) -> &'static str {
        match self {
            Share::Whole => "whole",
            Share::Merged => "merged",
            Share::Part => "part",
            Share::None => "none",
        }
    }
}

/// What the texts said of the files they were read of: by path, then by the agent's letter.
pub type Shares = BTreeMap<String, BTreeMap<String, Share>>;

/// What is there of a change, and what is not.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Tally {
    found: usize,
    missing: usize,
}

impl Tally {
    fn add(&mut self, found: bool) {
        if found {
            self.found += 1;
        } else {
            self.missing += 1;
        }
    }

    fn share(self) -> Share {
        match (self.found, self.missing) {
            (_, 0) => Share::Merged,
            (0, _) => Share::None,
            _ => Share::Part,
        }
    }
}

/// `base[start..end]` replaced by `lines`.
struct Hunk<'a> {
    start: usize,
    end: usize,
    lines: &'a [&'a str],
}

fn ops(old: &[&str], new: &[&str]) -> Vec<DiffOp> {
    let deadline = Instant::now() + Duration::from_secs(5);
    capture_diff_slices_deadline(Algorithm::Myers, old, new, Some(deadline))
}

fn hunks<'a>(base: &[&str], new: &'a [&'a str]) -> Vec<Hunk<'a>> {
    ops(base, new)
        .into_iter()
        .filter(|op| !matches!(op, DiffOp::Equal { .. }))
        .map(|op| Hunk {
            start: op.old_range().start,
            end: op.old_range().end,
            lines: &new[op.new_range()],
        })
        .collect()
}

/// Whether a line says something: a closing brace that two versions share is nobody's change.
fn says(line: &str) -> bool {
    line.chars().any(char::is_alphanumeric)
}

/// Looks for the change `base` to `own` in `result`. `others` are the versions of the other agents.
fn tally(base: &str, own: &str, others: &[&str], result: &str) -> Tally {
    fn split(text: &str) -> Vec<&str> {
        text.lines().collect()
    }
    let (base, own, result) = (split(base), split(own), split(result));
    let others: Vec<Vec<&str>> = others.iter().map(|text| split(text)).collect();
    let others: Vec<Hunk<'_>> = others.iter().flat_map(|o| hunks(&base, o)).collect();
    let result = hunks(&base, &result);
    let mut all = Tally::default();
    for own in hunks(&base, &own) {
        let near: Vec<&Hunk<'_>> = result
            .iter()
            .filter(|r| r.start <= own.end && own.start <= r.end)
            .collect();
        let there: Vec<&str> = near.iter().flat_map(|r| r.lines).copied().collect();
        let gone = |line: usize| near.iter().any(|r| r.start <= line && line < r.end);
        // Another agent's lines stand in the place of these, or beside it.
        let instead = |line: &&str| {
            let over = |o: &&Hunk<'_>| o.start < own.end && own.start < o.end;
            others.iter().filter(over).any(|o| o.lines.contains(line))
        };
        let theirs = |line: &&str| {
            let by = |o: &&Hunk<'_>| o.start <= own.end && own.start <= o.end;
            others.iter().filter(by).any(|o| o.lines.contains(line))
        };
        let mut one = Tally::default();
        for line in own.start..own.end {
            if !gone(line) {
                one.missing += 1;
            } else if own.lines.is_empty() {
                one.add(!there.iter().any(instead));
            }
        }
        let telling = own.lines.iter().any(|line| says(line));
        let mut held = 0;
        for op in ops(own.lines, &there) {
            if let DiffOp::Equal { old_index, len, .. } = op {
                held += len;
                let lines = &own.lines[old_index..old_index + len];
                one.found += lines.iter().filter(|l| !telling || says(l)).count();
            }
        }
        one.missing += own.lines.len() - held;
        // Lines of no agent, in the place of these: somebody settled it in words of their own, and
        // what of this change is in them nobody can say.
        let new = |line: &&str| says(line) && !own.lines.contains(line) && !theirs(line);
        if one.found == 0 && one.missing > 0 && there.iter().any(new) {
            one.found += 1;
        }
        all.found += one.found;
        all.missing += one.missing;
    }
    all
}

/// The texts of one file, `None` for what is not there, is no text or is too large.
struct Texts<'a> {
    base: Option<&'a str>,
    own: Option<&'a str>,
    others: Vec<&'a str>,
    result: Option<&'a str>,
}

/// How much of `own` is in `result`, which is not the version of its agent. `others` are the
/// changes of the other agents.
fn share_of(own: &Change, others: &[&Change], result: &Change, texts: &Texts<'_>) -> Share {
    if own.status == "deleted" || result.status == "deleted" {
        return Share::None;
    }
    let mut found = Tally::default();
    if !own.same {
        found = match (texts.own, texts.result) {
            (Some(text), Some(result)) => {
                tally(texts.base.unwrap_or(""), text, &texts.others, result)
            }
            _ if own.blob == result.blob => Tally {
                found: 1,
                missing: 0,
            },
            _ if others.iter().any(|o| o.blob == result.blob) => Tally {
                found: 0,
                missing: 1,
            },
            _ => Tally {
                found: 1,
                missing: 1,
            },
        };
    }
    let alike = own.alike(result);
    if own.kinds.was.is_some() {
        found.add(alike);
    } else if own.status == "added" && !alike {
        found.missing += 1;
    }
    found.share()
}

/// Reads what became of the files of `changes`, the result of `run` against its base, that git did not
/// merge alone: those that had a conflict and, when the Run had a result before, those that are not as
/// they were in it.
pub fn measure(repo: &Path, run: &Run, changes: &[Change]) -> Shares {
    let mut asked: HashSet<&str> = run
        .merge
        .conflicts
        .iter()
        .map(|c| c.path.as_str())
        .collect();
    if run.merge.commit.is_some() {
        asked.extend(run.merge.shares.keys().map(String::as_str));
        let before = run.versions().merged;
        let moved = changes
            .iter()
            .filter(|c| before.get(c.path.as_str()).is_none_or(|b| !b.leaves(c)));
        asked.extend(moved.map(|c| c.path.as_str()));
    }
    let agents = run.versions().agents;
    let mut names: Vec<String> = Vec::new();
    // Each file with where its texts begin: the base's, the result's, then one for each agent.
    type Versions<'a> = Vec<(&'a str, &'a Change)>;
    let mut files: Vec<(&Change, Versions<'_>, usize)> = Vec::new();
    for change in changes.iter().filter(|c| asked.contains(c.path.as_str())) {
        let path = change.path.as_str();
        let own: Versions<'_> = agents
            .iter()
            .filter_map(|(agent, of)| Some((agent.letter.as_str(), *of.get(path)?)))
            .collect();
        let known = |c: &Change| c.status == "deleted" || c.blob.is_some();
        if path.contains(['\n', '\r']) || !known(change) || !own.iter().all(|(_, c)| known(c)) {
            continue;
        }
        let start = names.len();
        let nothing = || "nothing".to_owned();
        names.push(format!("{}:{path}", run.base.commit));
        names.push(change.blob.clone().unwrap_or_else(nothing));
        names.extend(
            own.iter()
                .map(|(_, c)| c.blob.clone().unwrap_or_else(nothing)),
        );
        files.push((change, own, start));
    }
    let mut found: Vec<Option<String>> = Vec::with_capacity(names.len());
    let read = git::read_objects(repo, &names, |_, bytes| {
        let text = bytes.filter(|b| b.len() <= MAX_TEXT && !b.contains(&0));
        found.push(text.and_then(|b| String::from_utf8(b).ok()));
    });
    if let Err(e) = read {
        eprintln!("LEMON host: Runs: {e}");
        return Shares::new();
    }
    let text = |at: usize| found[at].as_deref();
    let mut shares = Shares::new();
    for (change, own, start) in files {
        let of = own.iter().enumerate().map(|(n, (letter, mine))| {
            let rest = || own.iter().enumerate().filter(|(i, _)| *i != n);
            let texts = Texts {
                base: text(start),
                own: text(start + 2 + n),
                others: rest().filter_map(|(i, _)| text(start + 2 + i)).collect(),
                result: text(start + 1),
            };
            let others: Vec<&Change> = rest().map(|(_, (_, c))| *c).collect();
            let share = if mine.leaves(change) {
                Share::Whole
            } else {
                share_of(mine, &others, change, &texts)
            };
            ((*letter).to_owned(), share)
        });
        shares.insert(change.path.clone(), of.collect());
    }
    shares
}

#[cfg(test)]
mod tests {
    use super::*;

    fn share(base: &str, own: &str, others: &[&str], result: &str) -> Share {
        tally(base, own, others, result).share()
    }

    #[test]
    fn a_change_is_looked_for_line_by_line_where_it_was_made() {
        let base = "1\n2\n3\n4\n5\n6\n";
        let (a, b) = ("1\nA\n3\n4\n5\n6\n", "1\nB\n3\n4\n5\nEND\n");
        // Settled for one: nothing of a, all of b; or b without the line that lost.
        assert_eq!(share(base, a, &[b], b), Share::None);
        assert_eq!(share(base, b, &[a], b), Share::Merged);
        let settled = "1\nA\n3\n4\n5\nEND\n";
        assert_eq!(share(base, a, &[b], settled), Share::Merged);
        assert_eq!(share(base, b, &[a], settled), Share::Part);
        // By hand: both lines, a line of nobody's, or the base's again.
        let both = "1\nA\nB\n3\n4\n5\nEND\n";
        assert_eq!(share(base, a, &[b], both), Share::Merged);
        assert_eq!(share(base, b, &[a], both), Share::Merged);
        let own = "1\nA and B\n3\n4\n5\n6\n";
        assert_eq!(share(base, a, &[b], own), Share::Part);
        assert_eq!(share(base, a, &[b], base), Share::None);
        // A line somewhere else is another change.
        assert_eq!(share(base, a, &[b], "1\n2\n3\n4\n5\nA\n"), Share::None);
    }

    #[test]
    fn a_line_beside_and_a_brace_are_not_the_change() {
        let base = "1\n2\n3\n4\n";
        // Changes of neighbors are one conflict for git.
        let (a, b) = ("1\nA\n3\n4\n", "1\n2\nB\n4\n");
        assert_eq!(share(base, b, &[a], a), Share::None);
        assert_eq!(share(base, a, &[b], b), Share::None);
        assert_eq!(share(base, a, &[b], "1\nA\nB\n4\n"), Share::Merged);
        let (a, b) = ("1\nif a {\n}\n3\n4\n", "1\nif b {\n}\n3\n4\n");
        assert_eq!(share(base, a, &[b], b), Share::None);
        assert_eq!(share(base, a, &[b], a), Share::Merged);
    }

    #[test]
    fn lines_that_were_taken_out_are_looked_for_as_well() {
        let base = "1\n2\n3\n4\n5\n";
        let (cut, b) = ("1\n4\n5\n", "1\n2\nB\n4\n5\n");
        assert_eq!(share(base, cut, &[b], b), Share::None);
        assert_eq!(share(base, cut, &[b], cut), Share::Merged);
        assert_eq!(share(base, b, &[cut], cut), Share::None);
        assert_eq!(
            share(base, cut, &["1\n2\n3\n4\nB\n"], "1\n4\nB\n"),
            Share::Merged
        );
        assert_eq!(share(base, cut, &[b], base), Share::None);
    }
}
