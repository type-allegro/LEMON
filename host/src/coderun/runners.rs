//! What a runner of tests says of its own run (docs/extension.md section 4.4), for a check whose end
//! the end of its command does not say. Only the summary that a runner prints counts, in the form it
//! has there: any other line can hold a number before `passed`, and a runner can stop before all of its
//! tests ran. What is not certain is not said.
use super::{examples::plain, verify::counts};

/// What the output of a check tells.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Told {
    /// The summary of a runner counts passed tests and nothing that failed or could not run.
    pub passed: bool,
    /// The summary of a runner counts a failed test, or a file that could not run.
    pub failed: bool,
    /// Something beside the tests went wrong: a compiler, the script around them, a limit, a crash.
    pub trouble: bool,
    /// For a check that runs no tests: what the last line says, and whether one looks like a failure.
    pub last: Last,
    pub doubt: bool,
    /// git could not do its work, and says why.
    pub git: bool,
    /// The output ends with a summary: behind the last one stand only the lines with which its runner
    /// closes it.
    pub ends: bool,
    /// The same, or a report stands there that some runners print behind their summary. One that a filter
    /// cut can be of another run than the summary.
    pub closed: bool,
    /// Its beginning or a piece of its middle is left out.
    pub cut: bool,
    /// A `cd` did not find its folder: what stands behind it with `&&` did not run.
    pub strayed: bool,
    /// How many of its last lines have to be the check's own. jest and pytest say right before their summary
    /// that the coverage is too low, which is no failure of a test: that line has to be among them, or all
    /// that they printed. Playwright names no failure when there was none, and the empty line before its
    /// summary says that nothing of it is missing: another program can have printed that line.
    pub lead: usize,
    pub runs: Runs,
}

/// What the last line of an output says of a compiler, a linter or a build.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Last {
    /// Nothing stands there but what does whatever the program says.
    #[default]
    Nothing,
    /// All went well: the program has this line only then.
    Well,
    /// Some of the files are well. What is wrong with others stands before it.
    OfSome,
    /// Prettier wrote this file. It goes on behind one that it cannot read.
    Written,
    Other,
}

/// The tests that the summaries in an output count: one summary for each run of a runner.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Runs {
    /// How many summaries there are.
    pub count: usize,
    /// How many tests of all of them passed and failed, and of the last one. Nothing where a line is
    /// missing that says it.
    pub all: Option<(i64, i64)>,
    pub last: Option<(i64, i64)>,
    /// They all have the same numbers.
    pub is_same: bool,
    /// The last one counts a failure, and one before it does.
    pub last_failed: bool,
    pub earlier_failed: bool,
    /// cargo prints one for each of its programs.
    pub is_cargo: bool,
    /// One of them names no failure when there was none: it holds where no line of it can be missing.
    pub needs_lines: bool,
}

impl Runs {
    /// The runs of two outputs of one command.
    pub fn and(self, other: Self) -> Self {
        match (self.count, other.count) {
            (_, 0) => self,
            (0, _) => other,
            _ => Self {
                count: self.count + other.count,
                all: self
                    .all
                    .zip(other.all)
                    .map(|((p, f), (q, g))| (p + q, f + g)),
                last: None,
                is_same: false,
                last_failed: false,
                earlier_failed: false,
                is_cargo: self.is_cargo || other.is_cargo,
                needs_lines: self.needs_lines || other.needs_lines,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Runner {
    Node,
    Vitest,
    Jest,
    Mocha,
    Playwright,
    Pytest,
    Cargo,
    Go,
}

/// One summary while its lines are read.
struct Summary {
    of: Runner,
    passed: Option<i64>,
    failed: Option<i64>,
    /// The files and the other things that failed.
    broken: Option<i64>,
    /// node: how many tests there are, and how many of them were left out.
    total: Option<i64>,
    aside: i64,
    /// It is seen to its end (node), or from its beginning (Playwright).
    is_whole: bool,
    /// The last line before it that says something, and for Playwright the empty line before it.
    behind: usize,
}

impl Summary {
    fn has_failed(&self) -> bool {
        self.failed.unwrap_or(0) > 0 || self.broken.unwrap_or(0) > 0
    }

    /// How many tests passed and failed. A file that could not run counts as one that failed.
    fn numbers(&self) -> Option<(i64, i64)> {
        let failed = match self.of {
            Runner::Node | Runner::Pytest | Runner::Cargo => self.failed,
            Runner::Vitest | Runner::Jest => self.failed.filter(|n| *n > 0).or(self.broken),
            Runner::Mocha => self.failed.or(Some(0)),
            Runner::Playwright => self.failed.or(self.is_whole.then_some(0)),
            Runner::Go => None,
        };
        self.passed.zip(failed)
    }

    fn needs_lines(&self) -> bool {
        match self.of {
            // Without the line of the cancelled ones the sum says that there is none. Other runners that
            // print the same lines have no such line.
            Runner::Node => {
                let ended = self.passed.unwrap_or(0) + self.failed.unwrap_or(0) + self.aside;
                self.failed.is_some() && !self.is_whole && self.total != Some(ended)
            }
            Runner::Mocha | Runner::Playwright => self.failed.is_none(),
            _ => false,
        }
    }

    /// Whether it says of every test of its run how it ended.
    fn is_told(&self) -> bool {
        let is_seen = self.of != Runner::Node || self.is_whole;
        self.of == Runner::Go || is_seen && self.numbers().is_some()
    }
}

/// The summary of `of` that is read, or a new one where `goes_on` does not know it.
fn summary(all: &mut Vec<Summary>, of: Runner, goes_on: impl Fn(&Summary) -> bool) -> &mut Summary {
    if !all
        .last()
        .is_some_and(|last| last.of == of && goes_on(last))
    {
        all.push(Summary {
            of,
            passed: None,
            failed: None,
            broken: None,
            total: None,
            aside: 0,
            is_whole: false,
            behind: 0,
        });
    }
    let at = all.len() - 1;
    &mut all[at]
}

fn runs(all: &[Summary]) -> Runs {
    let (last, earlier) = (all.last(), &all[..all.len().saturating_sub(1)]);
    let add = |(p, f): (i64, i64), (more, fails): (i64, i64)| (p + more, f + fails);
    let numbers: Option<Vec<(i64, i64)>> = all.iter().map(Summary::numbers).collect();
    Runs {
        count: all.len(),
        is_same: numbers
            .as_ref()
            .is_some_and(|all| all.windows(2).all(|pair| pair[0] == pair[1])),
        all: numbers.and_then(|all| all.into_iter().reduce(add)),
        last: last.and_then(Summary::numbers),
        last_failed: last.is_some_and(Summary::has_failed),
        earlier_failed: earlier.iter().any(Summary::has_failed),
        is_cargo: all.iter().any(|one| one.of == Runner::Cargo),
        needs_lines: all.iter().any(Summary::needs_lines),
    }
}

/// The lines with which a runner closes its summary, each at most once and in this order.
const AFTER_NODE: &[&str] = &["skipped", "todo", "duration_ms"];
const AFTER_VITEST: &[&str] = &["Start at  ", "Duration  "];
const AFTER_JEST: &[&str] = &["Snapshots: ", "Time: ", "Ran all test suites"];
const AFTER_MOCHA: &[&str] = &["pending"];
const AFTER_PLAYWRIGHT: &[&str] = &["To open last HTML report run", "npx playwright show-report"];

/// Which of the lines `rest` can still follow after `line`; nothing when it is none of them.
fn closes(
    rest: &'static [&'static str],
    line: &str,
    words: &[&str],
) -> Option<&'static [&'static str]> {
    let is_mark = |word: &str| !word.contains(|c: char| c.is_ascii_alphanumeric());
    let name = match *words {
        // `ℹ duration_ms 75.1`
        [mark, name, count] if is_mark(mark) && count.parse::<f64>().is_ok() => name,
        // `2 pending`
        [count, name] if count.parse::<i64>().is_ok() => name,
        _ => line,
    };
    let at = rest.iter().position(|one| name.starts_with(one))?;
    Some(&rest[at + 1..])
}

/// A line of what stands behind some summaries: a report on the coverage, a hint of vitest, and what npm
/// says of itself.
fn is_report(line: &str) -> bool {
    const STARTS: &[&str] = &[
        "npm notice",
        "% Coverage report from ",
        "start of coverage report",
        "end of coverage report",
        "Environment  ",
        "Import  ",
        "Transform  ",
        "Isolate  ",
        "create it once per worker with ",
        "persist transforms across runs with ",
        "on CI this only helps when ",
        "learn more: https://vitest.dev/",
    ];
    let line = line.trim_start_matches(['ℹ', '#', ' ']);
    STARTS.iter().any(|start| line.starts_with(start))
        || line.contains(" faster with ")
        || line.matches('|').count() > 1
        || line.chars().all(|c| matches!(c, '-' | '=' | '|' | ' '))
}

/// What an agent puts where it leaves out the middle of a long output: `... [812 characters truncated] ...`,
/// `…812 tokens truncated…`.
fn is_hole(words: &[&str]) -> bool {
    words.windows(3).any(|three| {
        three[0].ends_with(|c: char| c.is_ascii_digit())
            && matches!(three[1], "characters" | "chars" | "tokens" | "lines")
            && three[2].starts_with("truncated")
    })
}

/// A shell says that it did not go into a folder.
fn is_strayed(line: &str) -> bool {
    const WHY: &[&str] = &[
        "no such file or directory",
        "not a directory",
        "can't cd to",
        "cannot find path",
        "string not in pwd",
        "permission denied",
        "too many arguments",
    ];
    let line = line.to_ascii_lowercase();
    ["cd:", "cd :", "set-location"]
        .iter()
        .any(|cd| line.contains(cd))
        && WHY.iter().any(|why| line.contains(why))
}

/// How many empty lines there can have been that an agent leaves out: it hands on an output without those at
/// its beginning and its end.
pub const EMPTY: usize = 2;

/// Reads an output, line by line.
#[derive(Default)]
pub struct Reader {
    told: Told,
    all: Vec<Summary>,
    /// A runner that counts no tests says that they passed.
    whole: bool,
    /// What can still close the last summary, while nothing else stands behind it.
    after: Option<&'static [&'static str]>,
    /// Since the last empty line there are only lines of the kind that Playwright's summary has.
    is_block: bool,
    /// How many of the next lines are not the ones that a program printed.
    skip: usize,
    /// A line looks like a failure.
    doubt: bool,
    /// How many lines there are, which was the last one that says something, and which the last empty one.
    lines: usize,
    last: usize,
    empty: usize,
    /// What the last line that a program printed says.
    says: Last,
}

/// What `output` tells. When it is only the `end` of one, its first line is the rest of a line.
pub fn read(output: &str, end: bool) -> Told {
    let mut reader = Reader {
        skip: usize::from(end),
        ..Reader::default()
    };
    reader.told.cut = end;
    output.lines().for_each(|line| reader.line(line));
    reader.told()
}

/// A line that Claude Code says itself, behind what the command printed.
fn is_remark(line: &str) -> bool {
    line.starts_with("Shell cwd was reset to ") || line == "(Bash completed with no output)"
}

/// The lines that a command printed, without what colors them and without the empty ones at both ends.
pub fn lines(output: &str) -> Vec<String> {
    let lines = output.lines().map(|line| plain(line).trim().to_owned());
    let mut lines: Vec<String> = lines.filter(|line| !is_remark(line)).collect();
    let end = lines
        .iter()
        .rposition(|line| !line.is_empty())
        .map_or(0, |at| at + 1);
    lines.truncate(end);
    let begin = lines.iter().position(|line| !line.is_empty()).unwrap_or(0);
    lines.split_off(begin)
}

impl Reader {
    pub fn line(&mut self, line: &str) {
        let line = plain(line);
        let line = line.trim();
        if is_remark(line) {
            return;
        }
        self.lines += 1;
        let (count, before) = (self.all.len(), self.last);
        match line.is_empty() {
            true => self.empty = self.lines,
            false => self.last = self.lines,
        }
        self.read(line);
        for new in &mut self.all[count..] {
            new.behind = match new.of {
                Runner::Playwright => self.empty,
                _ => before,
            };
        }
        if !line.is_empty() && !is_header(line) {
            // The summary of tests that failed is no doubt but a failure.
            self.says = match self.told.closed {
                true => Last::Well,
                false => said_by(line),
            };
        }
    }

    fn read(&mut self, line: &str) {
        let words: Vec<&str> = line.split_whitespace().collect();
        if self.skip > 0 || is_hole(&words) {
            // Claude Code puts an empty line behind it, and then the rest of a line.
            self.skip = match self.skip {
                0 => 2 * usize::from(line.starts_with("... [")),
                more => more - 1,
            };
            (self.after, self.is_block) = (None, false);
            (self.told.closed, self.told.cut) = (false, true);
            self.last = 0;
            return;
        }
        let (told, all) = (&mut self.told, &mut self.all);
        // go, for each package: `ok  \texample.com/x\t0.01s`. It ends with `FAIL` when one failed.
        if line.starts_with("ok  \t") {
            self.whole |= !line.ends_with("[no tests to run]");
            summary(all, Runner::Go, |_| false);
            self.after = Some(&[]);
            told.closed = true;
            return;
        }
        if line == "FAIL" || line.starts_with("FAIL\t") {
            told.failed = true;
            let own = summary(all, Runner::Go, |last| last.broken.is_some());
            own.broken = Some(1);
            told.closed = true;
            return;
        }
        if line.is_empty() {
            self.is_block = true;
            return;
        }
        let was_block = std::mem::take(&mut self.is_block);
        let was_closed = std::mem::replace(&mut told.closed, true);
        if is_title(line) {
            // A test that passed, whatever its title says.
            (self.after, told.closed) = (None, false);
            return;
        }
        match words[..] {
            // node --test: `ℹ fail 0`, `# fail 0`.
            [
                mark,
                what @ ("tests" | "pass" | "fail" | "cancelled"),
                count,
            ] if !mark.contains(|c: char| c.is_ascii_alphanumeric())
                && count.parse::<i64>().is_ok() =>
            {
                let count = count.parse::<i64>().unwrap_or(0);
                match what {
                    "tests" => {
                        summary(all, Runner::Node, |_| false).total = Some(count);
                        (self.after, told.closed) = (None, false);
                        return;
                    }
                    "pass" => {
                        let is_next =
                            |last: &Summary| last.passed.is_none() && last.failed.is_none();
                        summary(all, Runner::Node, is_next).passed = Some(count);
                    }
                    "fail" => {
                        let own = summary(all, Runner::Node, |last| last.failed.is_none());
                        own.failed = Some(count);
                    }
                    _ => {
                        let is_next = |last: &Summary| last.failed.is_some() && !last.is_whole;
                        let own = summary(all, Runner::Node, is_next);
                        own.failed = Some(own.failed.unwrap_or(0) + count);
                        own.is_whole = true;
                    }
                }
                self.after = Some(AFTER_NODE);
                return;
            }
            [_, "skipped" | "todo", count] => {
                let own = all.last_mut().filter(|last| last.of == Runner::Node);
                if let (Some(own), Ok(count)) = (own, count.parse::<i64>()) {
                    own.aside += count;
                }
            }
            // tape names no failure when there was none, and says this.
            ["#", "ok"] => {
                let own = all.last_mut().filter(|last| last.of == Runner::Node);
                if let Some(own) = own.filter(|own| own.failed.is_none()) {
                    own.failed = Some(0);
                    return;
                }
            }
            // mocha: `5 passing (12ms)` and `1 failing` on the next line.
            [count, "passing", time] if time.starts_with('(') && time.ends_with(')') => {
                summary(all, Runner::Mocha, |_| false).passed = count.parse().ok();
                self.after = Some(AFTER_MOCHA);
                return;
            }
            [count, "failing"] if count.parse().is_ok_and(|n: i64| n > 0) => {
                told.failed = true;
                let own = summary(all, Runner::Mocha, |last| last.failed.is_none());
                own.failed = count.parse().ok();
                return;
            }
            // Playwright: `1 failed`, a line for each of these tests, `2 skipped` and
            // `4 passed (3.2s)`. It names no failure when there was none, so all of it has to be there.
            [count, "failed"] if count.parse().is_ok_and(|n: i64| n > 0) => {
                told.failed = true;
                summary(all, Runner::Playwright, |_| false).failed = count.parse().ok();
                return;
            }
            [count, "passed", time] if time.starts_with('(') && time.ends_with(')') => {
                let is_next = |last: &Summary| last.passed.is_none() && !was_block;
                let own = summary(all, Runner::Playwright, is_next);
                (own.passed, own.is_whole) = (count.parse().ok(), was_block);
                self.after = Some(AFTER_PLAYWRIGHT);
                return;
            }
            [count, what @ ("skipped" | "flaky")] if count.parse::<i64>().is_ok() => {
                self.is_block = was_block;
                // `--fail-on-flaky-tests`, which can stand in its configuration too.
                told.trouble |= what == "flaky";
            }
            _ if line.contains(" › ") => self.is_block = was_block,
            _ => {}
        }
        // vitest: `Test Files  1 failed | 2 passed (3)`, `Tests  5 passed (5)`, `Errors  1 error`.
        // jest: `Test Suites: 1 failed, 2 passed, 3 total`, `Tests:       5 passed, 5 total`.
        const NAMES: &[(&str, bool, &str)] = &[
            ("Test Files  ", false, "files"),
            ("Tests  ", false, "tests"),
            ("Type Errors  ", false, "more"),
            ("Errors  ", false, "more"),
            ("Test Suites: ", true, "files"),
            ("Tests: ", true, "tests"),
        ];
        let named = NAMES
            .iter()
            .find_map(|(name, is_jest, what)| Some((line.strip_prefix(name)?, is_jest, *what)));
        if let Some((rest, is_jest, what)) = named {
            let (runner, after) = match is_jest {
                true => (Runner::Jest, AFTER_JEST),
                false => (Runner::Vitest, AFTER_VITEST),
            };
            let (passed, failed) = counted(rest);
            match what {
                "files" => summary(all, runner, |_| false).broken = Some(failed),
                "tests" => {
                    let own = summary(all, runner, |last| last.passed.is_none());
                    (own.passed, own.failed) = (Some(passed), Some(failed));
                }
                _ => {
                    let own = summary(all, runner, |_| true);
                    if failed > 0 || own.broken.is_some() {
                        own.broken = Some(own.broken.unwrap_or(0) + failed);
                    }
                }
            }
            self.after = Some(after);
            return;
        }
        // cargo, for each of its programs: `test result: ok. 5 passed; 0 failed; 0 ignored; …`.
        if let Some(rest) = line.strip_prefix("test result: ") {
            let (passed, failed) = counted(rest);
            told.failed |= failed > 0 || rest.starts_with("FAILED");
            let own = summary(all, Runner::Cargo, |_| false);
            (own.passed, own.failed) = (Some(passed), Some(failed));
            self.after = Some(&[]);
            return;
        }
        // Maven and Gradle say how the whole build ended, as their exit code does.
        if line == "[INFO] BUILD SUCCESS" || line.starts_with("BUILD SUCCESSFUL in ") {
            self.whole = true;
            self.after = Some(&[]);
            return;
        }
        if let Some((passed, failed)) = pytest(line) {
            let own = summary(all, Runner::Pytest, |_| false);
            (own.passed, own.failed) = (Some(passed), Some(failed));
            self.after = Some(&[]);
            return;
        }
        // A second one of these lines is of a run whose own summary was cut off.
        self.after = self.after.and_then(|rest| closes(rest, line, &words));
        told.closed = self.after.is_some() || was_closed && is_report(line);
        told.git |= line.starts_with("fatal: ");
        told.strayed |= is_strayed(line);
        told.trouble |= is_trouble(line, &words);
        self.doubt |= is_doubt(line, &words);
    }

    pub fn told(self) -> Told {
        let mut told = self.told;
        let is_one = self.whole || self.all.iter().any(|one| one.passed.unwrap_or(0) > 0);
        told.failed |= self.all.iter().any(Summary::has_failed);
        let says_more =
            |one: &&Summary| matches!(one.of, Runner::Jest | Runner::Pytest | Runner::Playwright);
        let last = self.all.last().filter(says_more);
        // Without a line before it empty ones can have been there: an agent leaves them out.
        told.lead = last.map_or(0, |one| match one.behind {
            0 => self.lines + 1 + EMPTY,
            at => self.lines + 1 - at,
        });
        let is_cut_off = told.cut && last.is_some_and(|one| one.behind == 0);
        // Where one run is not seen to its end, another one says nothing of it.
        told.passed =
            is_one && !told.failed && !is_cut_off && self.all.iter().all(Summary::is_told);
        told.ends = self.after.is_some();
        told.last = self.says;
        told.doubt = self.doubt || told.trouble || told.failed;
        told.runs = runs(&self.all);
        told
    }
}

/// The numbers of a runner whose summary is not known: what the last lines with them say. That none
/// failed is known when nothing of the output is missing (`is_whole`), or when it says so.
pub fn other_counts(output: &str, is_whole: bool) -> Option<(i64, i64)> {
    let lines = output.lines().map(plain).filter(|line| {
        let line = line.trim();
        // deno: `ok | 5 passed | 0 failed (12ms)`
        (!is_title(line) || line.starts_with("ok |")) && !line.starts_with("Snapshots")
    });
    let lines: Vec<String> = lines.map(|line| line.to_string()).collect();
    let (passed, failed) = counts(&lines.join("\n"), is_whole);
    passed.zip(failed)
}

/// The title of a test that passed.
pub fn is_title(line: &str) -> bool {
    ["✔ ", "✓ ", "√ ", "ok "]
        .iter()
        .any(|mark| line.starts_with(mark))
}

/// The numbers before `passed` and before what says that a test or a file did not.
fn counted(list: &str) -> (i64, i64) {
    let words: Vec<&str> = list
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '|'))
        .filter(|word| !word.is_empty())
        .collect();
    let (mut passed, mut failed) = (0, 0);
    for pair in words.windows(2) {
        let Ok(count) = pair[0].parse::<i64>() else {
            continue;
        };
        match pair[1] {
            "passed" => passed += count,
            "failed" | "error" | "errors" => failed += count,
            _ => {}
        }
    }
    (passed, failed)
}

/// The last line of pytest, `==== 5 passed, 2 errors in 0.42s ====`, or the same without the frame.
fn pytest(line: &str) -> Option<(i64, i64)> {
    let (list, time) = line.trim_matches(['=', ' ']).rsplit_once(" in ")?;
    let seconds = time.split_whitespace().next()?.strip_suffix('s')?;
    let is_list = list.split(", ").all(|one| {
        one.split_once(' ')
            .is_some_and(|(count, _)| count.parse::<i64>().is_ok())
    });
    (seconds.parse::<f64>().is_ok() && is_list).then(|| counted(list))
}

/// A line that no test prints for itself: the numbers of the tests do not know what it says.
fn is_trouble(line: &str, words: &[&str]) -> bool {
    const STARTS: &[&str] = &[
        "npm error",
        "npm ERR!",
        "error Command failed",
        "error TS",
        "FAIL",
        "Traceback (most recent call last)",
        "INTERNALERROR>",
        "!!!",
        "info Visit https://yarnpkg.com/en/docs/cli/run",
    ];
    const PARTS: &[&str] = &[
        "ELIFECYCLE",
        ": error TS",
        " - error TS",
        "does not meet threshold",
        "does not meet global threshold",
        "threshold for ",
        "Segmentation fault",
        "core dumped",
        "didn't exit successfully",
        "node down: ",
        "Maximum crashed workers reached",
        "command not found",
        "is not recognized as",
    ];
    // `error: could not compile`, `TypeError: …`, `a.py:1: error: …`, `error[E0308]: …`
    let named = words.iter().any(|word| {
        let word = word.to_ascii_lowercase();
        word.ends_with("error:") || word.starts_with("error[")
    });
    // `Found 2 errors in 1 file`, `✖ 3 problems (3 errors, 0 warnings)`
    let counted = words.windows(2).any(|pair| {
        let count = pair[0].trim_start_matches('(').parse::<i64>();
        let what = pair[1].trim_end_matches(|c: char| !c.is_ascii_alphabetic());
        matches!(what, "error" | "errors") && count.is_ok_and(|n| n > 0)
    });
    let ended = ["exited with code ", "exit status "]
        .iter()
        .find_map(|end| line.split_once(end));
    // `Snapshots:   1 obsolete, 2 passed, 3 total`
    let obsolete = line.starts_with("Snapshots") && line.contains(" obsolete");
    // `make: *** [Makefile:3: test] Error 1`, `make[1]: *** …`
    let made = line
        .split_once(": *** ")
        .is_some_and(|(program, _)| program.contains("make") && !program.contains(' '));
    // Playwright: `1 interrupted`, `3 did not run`
    let unrun = matches!(words, [count, "interrupted"] | [count, "did", "not", "run"]
        if count.parse::<i64>().is_ok());
    named
        || counted
        || obsolete
        || made
        || unrun
        || ended.is_some_and(|(_, code)| !code.starts_with('0'))
        || matches!(line, "Killed" | "Aborted")
        || STARTS.iter().any(|start| line.starts_with(start))
        || PARTS.iter().any(|part| line.contains(part))
}

/// A line that is there whatever a program says: the command that a script runs, a remark of npm or node.
fn is_header(line: &str) -> bool {
    [
        "> ",
        "$ ",
        "npm notice",
        "npm warn",
        "(node:",
        "(Use `node ",
    ]
    .iter()
    .any(|start| line.starts_with(start))
}

/// What the last line of a compiler, a linter or a build says. A word for it says nothing: TypeScript names a
/// property `success` in what it complains of.
fn said_by(line: &str) -> Last {
    /// The lines that they have at their end when all went well, and only then: how such a line begins, behind
    /// a mark like `✓`, and what it has in it then.
    const LINES: &[(&str, &str)] = &[
        // cargo
        ("Finished ", " target(s) in "),
        // vite, Parcel, esbuild, yarn, Rollup, tsup
        ("built in ", ""),
        ("Built in ", ""),
        ("Done in ", ""),
        ("created ", " in "),
        ("ESM ", " Build success in "),
        ("CJS ", " Build success in "),
        ("DTS ", " Build success in "),
        // Prettier, ruff, mypy, Biome, svelte-check, oxlint
        ("All matched files use Prettier code style!", ""),
        ("All checks passed!", ""),
        ("Success: no issues found in ", ""),
        ("Checked ", " No fixes applied."),
        ("svelte-check found 0 errors and 0 warnings", ""),
        ("Found 0 warnings and 0 errors.", ""),
        ("Found 0 errors.", ""),
        // webpack, next and the legend under its table, Babel, Nx, Angular, Astro
        ("webpack ", " compiled successfully"),
        ("Compiled successfully", ""),
        ("(Static) ", "prerendered as static content"),
        ("(Dynamic) ", "server-rendered on demand"),
        ("Successfully compiled ", ""),
        ("NX ", "Successfully ran target "),
        ("Application bundle generation complete.", ""),
        ("[build] Complete!", ""),
        // node scripts/verify.mjs
        ("VERIFY: PASS", ""),
    ];
    let is_mark = |c: char| !c.is_ascii() || c.is_whitespace();
    let text = line.trim_start_matches(is_mark);
    let is_number = |word: &str| word.parse::<i64>().is_ok();
    let is_time = |word: &str| word.strip_suffix("ms").is_some_and(is_number);
    // eslint: `✖ 2 problems (0 errors, 2 warnings)`
    let is_warned = line.starts_with("✖ ") && line.contains(" (0 errors, ");
    let is_line = |(start, more): &(&str, &str)| {
        text.strip_prefix(start)
            .is_some_and(|rest| rest.contains(more))
    };
    match text.split_whitespace().collect::<Vec<_>>()[..] {
        // ruff: `2 files already formatted`, `5 files left unchanged`
        [count, "file" | "files", "already", "formatted"]
        | [count, "file" | "files", "left", "unchanged"]
            if is_number(count) =>
        {
            Last::OfSome
        }
        // Prettier: `src/a.ts 79ms (unchanged)`
        [_, time] | [_, time, "(unchanged)"] if is_time(time) => Last::Written,
        _ if is_warned || LINES.iter().any(is_line) => Last::Well,
        _ => Last::Other,
    }
}

/// A line that can tell of a failure: a word for it, or a place in a file as a compiler names one.
fn is_doubt(line: &str, words: &[&str]) -> bool {
    // rustc shows the place of a warning in the same way, and says `error` of an error.
    let place = !line.starts_with("-->")
        && words.iter().any(|word| {
            let word = word.trim_end_matches([':', ',', ')']);
            // `C:\a.go:3:2`: the drive is no part of its own.
            let word = match word.as_bytes() {
                [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic() => &word[2..],
                _ => word,
            };
            let mut parts = word.split(':');
            let is_file = parts
                .next()
                .is_some_and(|p| p.contains('.') && p.contains(|c: char| c.is_ascii_alphabetic()));
            let is_line = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
            is_file && parts.next().is_some_and(is_line)
        });
    let text = line.to_ascii_lowercase();
    let parts: Vec<&str> = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect();
    // `0 errors`, `no errors`, `Failures: 0`
    let said = parts.iter().enumerate().any(|(i, part)| {
        let before = i.checked_sub(1).map_or("", |i| parts[i]);
        let after = parts.get(i + 1).copied().unwrap_or("");
        let is_word = matches!(
            *part,
            "error" | "errors" | "fail" | "fails" | "failed" | "failure" | "failures" | "fatal"
        );
        is_word && !matches!(before, "0" | "no" | "without") && after != "0"
    });
    place || said
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(output: &str) -> Told {
        read(output, false)
    }

    fn is_clean(output: &str) -> bool {
        let told = told(output);
        !told.doubt && matches!(told.last, Last::Nothing | Last::Well)
    }

    const NODE: &str = "✔ says TypeError: x (1ms)\nℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\n\
                        ℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 75.1\n";
    const VITEST: &str = " ✓ a.test.ts (4 tests) 3ms\n\n Test Files  2 passed (2)\n      \
                          Tests  4 passed | 1 skipped (5)\n   Start at  12:29:25\n   Duration  432ms\n";
    const JEST: &str = "PASS ./a.test.js\n\nTest Suites: 1 passed, 1 total\nTests:       5 passed, 5 \
                        total\nSnapshots:   0 total\nTime:        0.5 s\nRan all test suites.\n";
    const CARGO: &str = "running 5 tests\ntest a ... ok\n\ntest result: ok. 5 passed; 0 failed; 0 \
                         ignored; 0 measured; 0 filtered out; finished in 0.00s\n";

    #[test]
    fn the_summary_of_a_runner_says_that_all_passed() {
        for output in [
            NODE,
            "# tests 9\n# pass 9\n# fail 0\n# cancelled 0\n",
            "?   \texample.com/a\t[no test files]\nok  \texample.com/x\t0.012s\nok  \texample.com/y\t(cached)\n",
            "[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS\n",
            "BUILD SUCCESSFUL in 3s\n4 actionable tasks: 4 executed\n",
            VITEST,
            "\u{1b}[2m Test Files \u{1b}[22m \u{1b}[1m\u{1b}[32m1 passed\u{1b}[39m\u{1b}[22m\u{1b}[90m (1)\u{1b}[39m\n\
             \u{1b}[2m      Tests \u{1b}[22m \u{1b}[1m\u{1b}[32m1 passed\u{1b}[39m\u{1b}[22m\u{1b}[90m (1)\u{1b}[39m\n",
            JEST,
            CARGO,
            "a.py .....   [100%]\n\n===== 5 passed, 1 warning in 0.12s =====",
            ".....   [100%]\n5 passed in 61.22s (0:01:01)\n",
            "Required test coverage of 90% reached. Total coverage: 95.00%\n5 passed in 0.12s\n",
            "  5 passing (12ms)\n  2 pending\n",
        ] {
            let told = told(output);
            assert!(
                told.passed && !told.failed && !told.trouble,
                "{output}: {told:?}"
            );
        }
        // jest and pytest say before it that the coverage was too low, and count no test for that.
        let jest = JEST.trim_start_matches("PASS ./a.test.js").to_owned();
        let gate = "Jest: \"global\" coverage threshold for lines (90%) not met: 50%\n";
        let fails = "FAIL Required test coverage of 90% not reached. Total coverage: 80.00%\n";
        let long = jest.lines().count();
        for (output, lead, trouble) in [
            (jest.clone(), long + 1 + EMPTY, false),
            (format!("{gate}{jest}"), long + 1, true),
            (format!("a\n\n\n{jest}"), long + 3, false),
            ("5 passed in 0.12s\n".to_owned(), 2 + EMPTY, false),
            (format!("/w\n{fails}5 passed in 0.12s\n"), 2, true),
            (format!("5 passed in 0.12s\n{NODE}"), 0, false),
            // Playwright's begins with an empty line, which can be another program's.
            ("exit 0\n\n  2 passed (768ms)\n".to_owned(), 2, false),
            ("a\n\n  1 skipped\n  2 passed (1.0s)\n".to_owned(), 3, false),
        ] {
            let told = told(&output);
            assert_eq!((told.lead, told.trouble), (lead, trouble), "{output}");
        }
        // Where the beginning is cut off it can have stood there.
        assert!(!read(&format!("rest\n{jest}"), true).passed);
        assert!(read(&format!("rest\na.js\n{jest}"), true).passed);
    }

    #[test]
    fn a_summary_ends_the_output_when_only_its_own_lines_stand_behind_it() {
        for (output, ends) in [
            (NODE.to_owned(), true),
            (VITEST.to_owned(), true),
            (JEST.to_owned(), true),
            (CARGO.to_owned(), true),
            ("5 passed in 0.12s\n\n".to_owned(), true),
            ("  5 passing (12ms)\n  2 pending\n".to_owned(), true),
            (format!("{NODE}{VITEST}"), true),
            // What another run left of its own end.
            (format!("{NODE}ℹ duration_ms 81.4\n"), false),
            (format!("{NODE}ℹ skipped 0\n"), false),
            (format!("{NODE}   Duration  1s\n"), false),
            (
                format!("{VITEST}   Start at  12:29:27\n   Duration  1s\n"),
                false,
            ),
            (format!("{JEST}Ran all test suites.\n"), false),
            (
                format!("{NODE}    at Test.run (node:internal/test:1)\n  }}\n"),
                false,
            ),
            (format!("{CARGO}✔ adds (1ms)\n"), false),
            (format!("{NODE}done\n"), false),
            (String::new(), false),
        ] {
            assert_eq!(told(&output).ends, ends, "{output}");
        }
    }

    #[test]
    fn a_failed_test_and_a_file_that_did_not_run_are_failures() {
        for output in [
            "ℹ pass 1\nℹ fail 1\nℹ cancelled 0\n",
            "ℹ pass 1\nℹ fail 0\nℹ cancelled 1\n",
            "✖ failing tests:\nℹ fail 2\n",
            " Test Files  1 failed | 1 passed (2)\n      Tests  5 passed (5)\n",
            " Test Files  1 passed (1)\n      Tests  5 passed (5)\n     Errors  1 error\n",
            "Test Suites: 1 failed, 2 passed, 3 total\nTests:       5 passed, 5 total\n",
            "Tests:       1 failed, 51 passed, 52 total",
            "===== 5 passed, 2 errors in 0.4s =====",
            "===== 1 failed, 3 passed in 0.12s =====",
            "test result: ok. 5 passed; 0 failed; 0 ignored\ntest result: FAILED. 1 passed; 1 failed;",
            "  3 passing (20ms)\n  1 failing\n",
            "ok  \texample.com/x\t0.012s\n--- FAIL: TestY (0.00s)\nFAIL\texample.com/y\t0.003s\nFAIL\n",
            "  1 failed\n    a.spec.ts:3:1 › x\n  5 passed (3.2s)\n",
        ] {
            let told = told(output);
            assert!(told.failed && !told.passed, "{output}: {told:?}");
        }
    }

    #[test]
    fn numbers_that_are_no_summary_and_a_summary_that_is_cut_say_nothing() {
        for output in [
            "",
            "2 seconds passed\npass 1\n1 passed\n",
            "ok  example.com/x 0.01s\n",
            "ok  \texample.com/x\t0.012s [no tests to run]\n",
            "5 passing (expected\n",
            // Nobody sees how many passed.
            "ℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 75\n",
            "ok 1 - adds\nok 2 - takes\n",
            // What it says of the others was cut off.
            "ℹ cancelled 0\nℹ skipped 0\n",
            "ℹ pass 5\nℹ fail 0\n",
            "ℹ pass 0\nℹ fail 0\nℹ cancelled 0\n",
            "      Tests  4 passed (4)\n   Start at  12:29:25\n",
            "Tests:       5 passed, 5 total\n",
            " Test Files  1 passed (1)\n",
            "no tests ran in 0.01s\n",
        ] {
            let told = told(output);
            assert!(!told.passed && !told.failed, "{output}: {told:?}");
        }
    }

    #[test]
    fn what_goes_wrong_beside_the_tests_is_no_pass() {
        for (summary, more) in [
            (CARGO, "error: test failed, to rerun pass `--lib`"),
            (CARGO, "error[E0308]: mismatched types"),
            (
                CARGO,
                "error: could not compile `x` (test \"api\") due to 1 previous error",
            ),
            (
                VITEST,
                "src/a.ts(3,7): error TS2322: Type 'string' is not assignable.",
            ),
            (
                VITEST,
                "src/a.ts:3:7 - error TS2322: Type 'string' is not assignable.",
            ),
            (VITEST, "npm error code 2"),
            (VITEST, "npm ERR! Test failed.  See above for more details."),
            (
                VITEST,
                " ELIFECYCLE  Test failed. See above for more details.",
            ),
            (VITEST, "error Command failed with exit code 1."),
            (
                NODE,
                "Error: 71.43% line coverage does not meet threshold of 90%.",
            ),
            (NODE, "Segmentation fault (core dumped)"),
            (NODE, "✖ 1 error"),
            (
                JEST,
                "Jest: \"global\" coverage threshold for lines (90%) not met: 50%",
            ),
            (JEST, "✖ 3 problems (3 errors, 0 warnings)"),
            (JEST, "Snapshots:   1 obsolete, 2 passed, 3 total"),
            (VITEST, "  Snapshots  1 obsolete"),
            (
                VITEST,
                "info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.",
            ),
            (
                CARGO,
                "  process didn't exit successfully: `x` (signal: 11, SIGSEGV: invalid memory reference)",
            ),
            (
                "5 passed in 0.12s\n",
                "[gw0] node down: Not properly terminated",
            ),
            ("5 passed in 0.12s\n", "INTERNALERROR> KeyError: 'x'"),
            (
                "5 passed in 0.12s\n",
                "!!!!!!!!!!!!!!! KeyboardInterrupt !!!!!!!!!!!!!!!",
            ),
            ("ok  \tx\t0.01s\n", "exit status 2"),
            (
                "5 passed in 0.12s\n",
                "FAIL Required test coverage of 90% not reached.",
            ),
            (
                "5 passed in 0.12s\n",
                "a.py:3: error: Incompatible types in assignment",
            ),
            (
                "5 passed in 0.12s\n",
                "Found 2 errors in 1 file (checked 3 source files)",
            ),
        ] {
            let output = format!("{summary}{more}\n");
            assert!(told(&output).trouble && !is_clean(&output), "{more}");
        }
        assert!(told("fatal: Unable to create '.git/index.lock': Read-only file system\n").git);
        assert!(!told("a fatal: b\n").git);
    }

    #[test]
    fn the_numbers_of_a_run_are_those_of_a_summary_that_is_all_there() {
        let played = "\n  1 failed\n    a.spec.ts:3:1 › two ───\n  2 flaky\n  1 skipped\n  4 passed (1.1s)\n";
        for (output, all, needs_lines) in [
            (NODE, Some((2, 0)), false),
            (VITEST, Some((4, 0)), false),
            (JEST, Some((5, 0)), false),
            (CARGO, Some((5, 0)), false),
            (
                "Test Files  1 failed (1)\n     Tests  no tests\n",
                Some((0, 1)),
                false,
            ),
            (" Tests  4 failed | 1 passed (5)\n", Some((1, 4)), false),
            // Nothing says whether a file could not run.
            (" Tests  5 passed (5)\n", None, false),
            (" Test Files  1 passed (1)\n", None, false),
            ("ℹ pass 5\n", None, false),
            ("ℹ pass 5\nℹ fail 0\n", Some((5, 0)), true),
            // A test that was cancelled counts beside them, and so it does when another one failed.
            ("ℹ pass 5\nℹ fail 1\n", Some((5, 1)), true),
            ("ℹ tests 7\nℹ pass 5\nℹ fail 1\n", Some((5, 1)), true),
            ("ℹ tests 6\nℹ pass 5\nℹ fail 1\n", Some((5, 1)), false),
            ("ℹ pass 5\nℹ fail 0\nℹ cancelled 2\n", Some((5, 2)), false),
            ("ℹ tests 5\nℹ pass 5\nℹ fail 0\n", Some((5, 0)), false),
            ("ℹ tests 7\nℹ pass 5\nℹ fail 0\n", Some((5, 0)), true),
            (
                "ℹ tests 7\nℹ pass 5\nℹ fail 0\nℹ skipped 2\n",
                Some((5, 0)),
                false,
            ),
            ("  5 passing (12ms)\n", Some((5, 0)), true),
            ("  5 passing (12ms)\n  1 failing\n", Some((5, 1)), false),
            (played, Some((4, 1)), false),
            ("\n  1 skipped\n  4 passed (1.1s)\n", Some((4, 0)), true),
            // It can have named a failure before that.
            ("    a.spec.ts:3:1 › two\n  4 passed (1.1s)\n", None, true),
            // Two runs, of which the first passed no test.
            ("\n  3 failed\n\n  4 passed (1.1s)\n", None, true),
            ("ok  \texample.com/x\t0.012s\n", None, false),
        ] {
            let runs = told(output).runs;
            assert_eq!((runs.all, runs.needs_lines), (all, needs_lines), "{output}");
        }
    }

    #[test]
    fn a_piece_that_is_missing_in_an_output_is_no_part_of_a_summary() {
        for hole in [
            "\n\n... [812 characters truncated] ...\n\n",
            "…812 tokens truncated…",
        ] {
            let told = told(&format!(
                "\n  2 failed\n    a.sp{hole}ts:3 › x\n  4 passed (1s)\n"
            ));
            assert!(told.cut && told.failed, "{hole}: {told:?}");
            let output = format!("ℹ pass 1\nℹ fail 0\nℹ can{hole}\n  4 passed (1s)\n");
            assert!(!super::read(&output, false).passed, "{hole}");
        }
        // The end of an output begins with the rest of a line.
        let output = "3 passed in 0.12s\n";
        assert_eq!(read(output, false).runs.all, Some((3, 0)));
        assert_eq!(read(output, true).runs.all, None);
    }

    #[test]
    fn a_folder_that_was_not_found_is_told_by_the_shell() {
        for line in [
            "bash: line 1: cd: web: No such file or directory",
            "(eval):cd:1: no such file or directory: web",
            "sh: 1: cd: can't cd to web",
            "Set-Location: Cannot find path 'C:\\a\\web' because it does not exist.",
        ] {
            assert!(told(line).strayed, "{line}");
        }
        assert!(!told("cat: a.txt: No such file or directory\n").strayed);
    }

    #[test]
    fn a_linter_and_a_build_say_nothing_or_that_all_went_well() {
        for output in [
            "",
            "\n> x@1.0.0 lint\n> eslint .\n\n",
            "$ eslint .\nnpm notice New minor version of npm available!\n",
            "(node:7) ExperimentalWarning: x\n(Use `node --trace-warnings ...` to show where)\n",
            "(Bash completed with no output)",
            "\nShell cwd was reset to /home/a/x\n",
            "vite v8.4.4 building for production...\n✓ built in 1.20s\n",
            "warning: unused variable\n  --> src/a.rs:3:7\n    Finished `dev` profile [unoptimized] target(s) in 0.15s\n",
            "Checking formatting...\nAll matched files use Prettier code style!\n",
            "  3:10  warning  'x' is never used  no-unused-vars\n\n✖ 1 problem (0 errors, 1 warning)\n",
            "Found 0 errors.\n",
            "All checks passed!\n",
            "Success: no issues found in 5 source files\n",
            "Tests run: 5, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS\n",
            "webpack 5.90.0 compiled successfully in 1234 ms\n",
            "+ First Load JS shared by all  87.3 kB\n\n○  (Static)  prerendered as static content\n",
            "Done in 1.20s.\n",
            // Tests before it passed, and it says nothing.
            &format!("{VITEST}\n> x@1.0.0 lint\n> eslint .\n\n"),
        ] {
            assert!(is_clean(output), "{output}");
        }
        for output in [
            // The program is not there, and its shell says so.
            "\n> x@1.0.0 lint\n> eslint .\n\nsh: 1: eslint: not found\n",
            "This is not the tsc command you are looking for\n- Use yarn to avoid accidentally running code\n",
            "ESLint couldn't find an eslint.config.(js|mjs|cjs) file.\n",
            // No word of these says that it is a failure.
            "[warn] a.js\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.\n",
            "✖ 2 problems (0 errors, 2 warnings)\n\nESLint found too many warnings (maximum: 0).\n",
            "Would reformat: a.py\n1 file would be reformatted, 2 files already formatted\n",
            "Command running in background with ID: x. Output is being written to: /tmp/x\n",
            "  3:10  error  'x' is defined but never used  no-unused-vars\n",
            "# example.com/x\n./a.go:3:2: result of fmt call not used\n",
            "C:\\x\\a.go:3:2: result of fmt call not used\n",
            "C:/x/a.go:3: result of fmt call not used\n",
            "BUILD FAILURE\n",
            "The build did not complete\n",
            // It names a property, and another program.
            "  Property 'success' is missing in type '{}' but required in type 'Result'.\n",
            "    12 const done = 'Done in 1.2s';\n",
            "Linting complete: 3 problems\n",
            // What stands behind it can be another step of the script.
            "✓ built in 1.20s\nchecking the size of a.js\n",
            "a.ts(3,1): error TS2322: x\n✓ built in 1.20s\n",
        ] {
            assert!(!is_clean(output), "{output}");
        }
        // What went wrong with other files stands before these.
        for (output, last) in [
            ("2 files already formatted\n", Last::OfSome),
            ("1 file left unchanged\n", Last::OfSome),
            ("1 file reformatted, 2 files left unchanged\n", Last::Other),
            ("src/b.js 8ms (unchanged)\n", Last::Written),
            ("src/b.js 8ms\n", Last::Written),
            (
                "svelte-check found 0 errors and 2 warnings in 1 file\n",
                Last::Other,
            ),
        ] {
            assert_eq!(told(output).last, last, "{output}");
        }
    }

    #[test]
    fn a_line_found_in_a_file_is_no_summary() {
        for summary in [
            NODE,
            VITEST,
            JEST,
            CARGO,
            "  5 passing (12ms)\n  1 failing\n",
            "5 passed in 0.12s\n",
            "=== 1 failed, 3 passed in 0.12s ===\n",
            "  1 failed\n    a.spec.ts:3:1 › x\n  4 passed (1.1s)\n",
            "ok  \texample.com/x\t0.012s\n",
            "FAIL\texample.com/x\t0.012s\n",
            "[INFO] BUILD SUCCESS\n",
            "BUILD SUCCESSFUL in 2s\n",
        ] {
            for mark in ["b.log:", "logs/b.log:12:", "12:", "12-", "b.log-12-"] {
                let lines: Vec<String> = summary.lines().map(|l| format!("{mark}{l}")).collect();
                let told = told(&lines.join("\n"));
                assert!(!told.passed && !told.failed, "{mark}: {summary}");
                assert_eq!(told.runs.count, 0, "{mark}: {summary}");
            }
        }
    }
}
