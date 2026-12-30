//! What `Run its checks` runs (docs/desktop.md section 12.2): the newest check of an agent that named test
//! files, with the tests that reach the file in their place, else the check of the project. Nothing runs
//! for this answer.
//!
//! The command of an agent is taken apart into words and written again word by word, each quoted, so
//! that no name of a file reaches the shell as anything else. What cannot be read without a doubt is
//! not used.
use super::{App, folder, map, valid};
use crate::{
    api::{ApiError, ApiResult},
    coderun::verify_of,
    flow::{
        self,
        files::{ancestors, dir_of, is_test, name_of},
    },
    journal::{Shared, before_check, check_in, checked, internal},
    risk::shell,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    path::{Component, Path},
};

/// A command line, and whether it is the check of the whole project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    pub command: String,
    pub whole: bool,
}

/// How many checks of the agents are looked through.
const LOOKED: i64 = 200;
/// `cmd.exe` takes no longer line (8191), and nobody reads one that is.
const LONGEST: usize = 8_000;
/// Where the journal cuts the command of some channels: nobody knows how one of this length went on.
const CUT: usize = 500;
/// How much of a test file is read for the runner it names.
const HEAD: usize = 64 * 1024;

/// `check.command`: what would run for `path`, or for the project without one.
pub fn of(
    app: &App,
    journal: &Shared,
    project: &str,
    path: Option<&str>,
    now: i64,
) -> ApiResult<Option<Line>> {
    let root = folder(journal, project)?;
    if let Some(path) = path {
        valid(path)?;
        let tests = tests_of(app, journal, project, path, now)?;
        if !tests.is_empty()
            && let Some(command) = like_an_agent(journal, project, &root, &tests)?
        {
            return Ok(Some(Line {
                command,
                whole: false,
            }));
        }
    }
    let own = verify_of(journal, project, &root)?;
    Ok(own.map(|command| Line {
        command,
        whole: true,
    }))
}

/// Whether the name of a file alone says that it is a test, and not only its folder: beside the tests
/// stand the files that help them.
fn is_named_test(path: &str) -> bool {
    is_test(name_of(path))
}

/// The test files that reach `path`, or the file itself when it is one.
fn tests_of(
    app: &App,
    journal: &Shared,
    project: &str,
    path: &str,
    now: i64,
) -> ApiResult<Vec<String>> {
    let own = is_test(path) && Language::of(path).is_some();
    if own && is_named_test(path) {
        return Ok(vec![path.to_owned()]);
    }
    let found = reaching(app, journal, project, path, now)?;
    let named = |list: &[String]| -> Vec<String> {
        let named = list.iter().filter(|p| is_named_test(p));
        named.cloned().collect()
    };
    let rust = |p: &String| Language::of(p) == Some(Language::Rust);
    if own && (rust(&path.to_owned()) || named(&found).is_empty()) {
        return Ok(vec![path.to_owned()]);
    }
    let by_name = named(&found);
    // The tests of Rust have no name of their own: a file in `tests/`, or a module of the code.
    Ok(found
        .into_iter()
        .filter(|p| rust(p) || by_name.is_empty() || by_name.contains(p))
        .collect())
}

/// The tests that `flow.impact` finds for a file, however far they are. None for a file that the map
/// does not know.
pub(super) fn reaching(
    app: &App,
    journal: &Shared,
    project: &str,
    path: &str,
    now: i64,
) -> ApiResult<Vec<String>> {
    let asked = json!({ "workspace": project, "paths": [path], "level": "file", "depth": 50 });
    let found = match flow::call_method(map(app, journal), journal, "flow.impact", &asked, now) {
        Ok(found) => found,
        Err(error) if is_unknown(&error) => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut tests = paths_of(&found["tests"]);
    if Language::of(path) == Some(Language::Go) {
        // A test of Go is of the package it tries: no import leads to it.
        let mut reached = paths_of(&found["files"]);
        reached.push(path.to_owned());
        let folders: BTreeSet<&str> = reached.iter().map(|path| dir_of(path)).collect();
        for folder in folders {
            tests.extend(tests_of_go(&super::folder(journal, project)?, folder));
        }
        tests.sort();
        tests.dedup();
    }
    Ok(tests)
}

/// The tests in a folder of Go.
fn tests_of_go(root: &Path, folder: &str) -> Vec<String> {
    let entries = fs::read_dir(root.join(folder)).into_iter().flatten();
    entries
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| name.ends_with("_test.go"))
        .map(|name| match folder {
            "" => name,
            _ => format!("{folder}/{name}"),
        })
        .collect()
}

/// The `path` of each entry of a list.
pub(super) fn paths_of(list: &Value) -> Vec<String> {
    let list = list.as_array().into_iter().flatten();
    list.filter_map(|one| one["path"].as_str().map(str::to_owned))
        .collect()
}

/// Whether the map refused because it has no such file.
pub(super) fn is_unknown(error: &ApiError) -> bool {
    let code = error.coded.as_ref().map(|said| said.code.as_str());
    matches!(code, Some("flow.refused.noSource" | "flow.refused.noNode"))
}

/// The newest check of an agent that named test files, with `tests` in their place.
fn like_an_agent(
    journal: &Shared,
    project: &str,
    root: &Path,
    tests: &[String],
) -> ApiResult<Option<String>> {
    let ran: Vec<(String, String)> = journal.with(|j| {
        let mut read = j
            .db()
            .prepare_cached(
                "SELECT coalesce(json_extract(e.detail, '$.command'), ''), s.tree
                 FROM events e JOIN sessions s ON s.id=e.session
                 WHERE e.workspace=?1 AND e.kind='command' AND s.actor NOT IN ('person', 'git')
                   AND json_extract(e.detail, '$.check')
                   AND NOT coalesce(json_extract(e.detail, '$.declined'), 0)
                 ORDER BY e.at DESC, e.id DESC LIMIT ?2",
            )
            .map_err(internal)?;
        let rows = read
            .query_map(rusqlite::params![project, LOOKED], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(internal)?;
        rows.collect::<rusqlite::Result<_>>().map_err(internal)
    })?;
    let root = fs::canonicalize(root).unwrap_or_else(|_| root.to_owned());
    for (command, tree) in ran {
        match Template::read(&command, &root, &root.join(tree)) {
            Read::Nothing => {}
            Read::Unclear => return Ok(None),
            // A check of other tests: those of the interface beside those of the host.
            Read::Named(template) => {
                if let Some(line) = template.with(&root, tests) {
                    return Ok(Some(line).filter(|line| line.len() <= LONGEST));
                }
            }
        }
    }
    Ok(None)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Language {
    Script,
    Python,
    Rust,
    Go,
}

impl Language {
    fn of(path: &str) -> Option<Language> {
        Some(match name_of(path).rsplit_once('.')?.1 {
            "js" | "mjs" | "cjs" | "jsx" | "ts" | "mts" | "cts" | "tsx" | "vue" | "svelte" => {
                Language::Script
            }
            "py" => Language::Python,
            "rs" => Language::Rust,
            "go" => Language::Go,
            _ => return None,
        })
    }
}

/// The programs that run tests, as far as LEMON knows how they are given files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Runner {
    Node,
    Vitest,
    Jest,
    /// A script of `package.json` that runs none of those above.
    Script,
    Pytest,
    Cargo,
    Go,
}

impl Runner {
    /// The runner of a command and how many words name it.
    fn of(words: &[&str], base: &Path) -> Option<(Runner, usize)> {
        Some(match words {
            ["node", "--test", ..] => (Runner::Node, 2),
            // Its other modes do not end, or run no test.
            ["npx", "vitest", "run", ..] => (Runner::Vitest, 3),
            ["npx", "vitest", mode, ..]
                if ["watch", "dev", "related", "bench", "list", "init"].contains(mode) =>
            {
                return None;
            }
            ["npx", "vitest", ..] => (Runner::Vitest, 2),
            ["npx", "jest", ..] => (Runner::Jest, 2),
            ["npm" | "pnpm" | "yarn", "test", ..] => (Runner::script(base, "test"), 2),
            ["npm", "run", name, ..] if name.starts_with("test") => (Runner::script(base, name), 3),
            ["pytest", ..] => (Runner::Pytest, 1),
            ["python" | "python3" | "py", "-m", "pytest", ..] => (Runner::Pytest, 3),
            ["uv" | "poetry", "run", "pytest", ..] => (Runner::Pytest, 3),
            ["cargo", "test", ..] => (Runner::Cargo, 2),
            ["go", "test", ..] => (Runner::Go, 2),
            _ => return None,
        })
    }

    /// The runner that a script of `package.json` starts.
    fn script(base: &Path, name: &str) -> Runner {
        let text = fs::read_to_string(base.join("package.json")).unwrap_or_default();
        let package: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let script = package["scripts"][name].as_str().unwrap_or("");
        let runs = |word: &str| script.split_whitespace().any(|w| w == word);
        if runs("vitest") {
            Runner::Vitest
        } else if runs("jest") {
            Runner::Jest
        } else if runs("node") && runs("--test") {
            Runner::Node
        } else {
            Runner::Script
        }
    }

    fn language(self) -> Language {
        match self {
            Runner::Pytest => Language::Python,
            Runner::Cargo => Language::Rust,
            Runner::Go => Language::Go,
            _ => Language::Script,
        }
    }

    /// Whether the word after this option belongs to it.
    fn takes_value(self, option: &str) -> bool {
        let known: &[&str] = match self {
            Runner::Node => &[
                "--import",
                "--require",
                "-r",
                "--loader",
                "--experimental-loader",
                "--conditions",
                "-C",
                "--test-reporter",
                "--test-reporter-destination",
                "--test-concurrency",
                "--test-timeout",
                "--test-name-pattern",
                "--test-skip-pattern",
                "--test-shard",
            ],
            Runner::Vitest => &[
                "--config",
                "-c",
                "--project",
                "--reporter",
                "--outputFile",
                "--environment",
                "--exclude",
                "--pool",
                "--mode",
                "--testNamePattern",
                "-t",
                "--testTimeout",
                "--hookTimeout",
                "--maxWorkers",
                "--minWorkers",
                "--retry",
                "--shard",
            ],
            Runner::Jest => &[
                "--config",
                "-c",
                "--testNamePattern",
                "-t",
                "--testPathPattern",
                "--testPathPatterns",
                "--testPathIgnorePatterns",
                "--testEnvironment",
                "--testTimeout",
                "--maxWorkers",
                "-w",
                "--reporters",
                "--selectProjects",
                "--setupFilesAfterEnv",
                "--shard",
                "--changedSince",
            ],
            Runner::Script => &[
                "--config",
                "-c",
                "--testNamePattern",
                "--test-name-pattern",
                "-t",
                "-g",
                "--grep",
                "--reporter",
                "--require",
                "-r",
                "--import",
                "--timeout",
            ],
            Runner::Pytest => &[
                "-k",
                "-m",
                "-p",
                "-c",
                "-n",
                "-o",
                "-W",
                "--maxfail",
                "--tb",
                "--durations",
                "--ignore",
                "--deselect",
                "--junitxml",
                "--confcutdir",
            ],
            Runner::Cargo => &[
                "-p",
                "--package",
                "-F",
                "--features",
                "--target",
                "--target-dir",
                "--profile",
                "-j",
                "--jobs",
                "--color",
                "--message-format",
                "--exclude",
                "--config",
                "-Z",
                "--test",
                "--bin",
                "--example",
                "--bench",
                "--test-threads",
                "--skip",
            ],
            Runner::Go => &[
                "-run",
                "-skip",
                "-bench",
                "-count",
                "-timeout",
                "-tags",
                "-cpu",
                "-parallel",
                "-p",
                "-coverprofile",
                "-coverpkg",
                "-covermode",
                "-ldflags",
                "-gcflags",
                "-o",
                "-exec",
            ],
        };
        known.contains(&option)
    }

    /// Options that go with the files that were named: they choose tests by their names or by the last
    /// run, so that nothing of other files would run and the check would pass. With them go those that
    /// write snapshots again, and those that wait for somebody.
    fn leaves_out(self, option: &str) -> bool {
        let known: &[&str] = match self {
            Runner::Node => &[
                "--test-name-pattern",
                "--test-skip-pattern",
                "--test-only",
                "--test-shard",
                "--test-update-snapshots",
                "--watch",
                "--inspect",
                "--inspect-brk",
            ],
            Runner::Vitest | Runner::Jest | Runner::Script => &[
                "-t",
                "--testNamePattern",
                "--test-name-pattern",
                "--testPathPattern",
                "--testPathPatterns",
                "-g",
                "--grep",
                "--changed",
                "--changedSince",
                "--onlyChanged",
                "-o",
                "--onlyFailures",
                "-f",
                "--shard",
                "-u",
                "--update",
                "--updateSnapshot",
                "--watch",
                "--watchAll",
                "--ui",
                "--inspect",
                "--inspect-brk",
            ],
            Runner::Pytest => &[
                "-k",
                "--deselect",
                "--lf",
                "--last-failed",
                "--ff",
                "--failed-first",
                "--sw",
                "--stepwise",
                "--pdb",
                "--trace",
                "--snapshot-update",
            ],
            Runner::Cargo => &[
                "-p",
                "--package",
                "--lib",
                "--bins",
                "--bin",
                "--examples",
                "--example",
                "--benches",
                "--bench",
                "--tests",
                "--all-targets",
                "--doc",
                "--exact",
                "--skip",
            ],
            Runner::Go => &["-run", "-skip", "-bench"],
        };
        known.contains(&option)
    }

    /// Options that say where the files are looked for: their names mean something else then.
    fn moves(self, option: &str) -> bool {
        let known: &[&str] = match self {
            Runner::Node => &[],
            Runner::Vitest => &["--root", "-r", "--dir", "--workspace"],
            Runner::Jest => &["--rootDir", "--roots", "--projects"],
            Runner::Script => &[],
            Runner::Pytest => &["--rootdir", "--pyargs"],
            Runner::Cargo => &["--manifest-path", "-C"],
            Runner::Go => &["-C", "-args", "--args"],
        };
        let of_npm = ["-w", "--workspace", "--workspaces", "--prefix", "--filter"];
        let script = !matches!(self, Runner::Pytest | Runner::Cargo | Runner::Go);
        known.contains(&option) || script && self != Runner::Jest && of_npm.contains(&option)
    }

    /// Whether a word that is no option names test files.
    fn is_file(self, word: &str) -> bool {
        // `tests/test_a.py::test_b`, `src/a.test.ts:12`
        let word = word.split("::").next().unwrap_or(word);
        let word = match word.rsplit_once(':') {
            Some((file, line)) if line.bytes().all(|b| b.is_ascii_digit()) => file,
            _ => word,
        };
        match self {
            Runner::Cargo => false,
            Runner::Go => {
                !word.contains("...")
                    && (word == "." || word.starts_with("./") || word.ends_with("_test.go"))
            }
            _ => is_test(word) && Language::of(word) == Some(self.language()),
        }
    }

    /// Whether it can run this test file.
    fn runs(self, root: &Path, test: &str) -> bool {
        if Language::of(test) != Some(self.language()) {
            return false;
        }
        if self.language() != Language::Script || self == Runner::Script {
            return true;
        }
        let bytes = fs::read(root.join(test)).unwrap_or_default();
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(HEAD)]).into_owned();
        let names = |module: &str| {
            [format!("\"{module}\""), format!("'{module}'")]
                .iter()
                .any(|quoted| head.contains(quoted))
        };
        // Tests that name no runner have its functions from the runner itself.
        let of = [
            (Runner::Node, "node:test"),
            (Runner::Vitest, "vitest"),
            (Runner::Jest, "@jest/globals"),
        ];
        let named = of.iter().find(|(_, module)| names(module));
        named.is_none_or(|(runner, _)| *runner == self)
    }
}

/// A command of an agent without the test files it named.
#[derive(Debug, PartialEq, Eq)]
struct Template {
    runner: Runner,
    /// The folder below the project it runs in, empty for the project's own.
    base: String,
    /// The words before the files and behind them.
    before: Vec<String>,
    after: Vec<String>,
    named: Vec<String>,
    /// It chose the packages of `cargo` by name.
    packages: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Read {
    /// No test file is named.
    Nothing,
    /// Test files are named, in a way that is not certain to be read right.
    Unclear,
    Named(Template),
}

impl Template {
    /// `tree` is the checkout the agent works in: the project, or a copy of it.
    fn read(command: &str, root: &Path, tree: &Path) -> Read {
        // What runs after the check is no part of it; what ran before can have made what it needs.
        let ready = before_check(command).is_empty();
        let command = checked(check_in(command)).replace("\\\n", " ");
        let parts = shell::split(&command);
        let unclear = |words: &str| {
            let named = words
                .split(|c: char| c.is_whitespace() || "\"'`()|;&".contains(c))
                .any(|word| is_test(word) && Language::of(word).is_some());
            if named { Read::Unclear } else { Read::Nothing }
        };
        if !ready {
            return unclear(&command);
        }
        let Some((last, first)) = parts.split_last() else {
            return Read::Nothing;
        };
        if command.chars().count() == CUT {
            return unclear(&command);
        }
        let mut rest = command.trim();
        let mut place = Some(String::new());
        for part in first {
            // Only `cd <folder> &&` goes before it: what else ran there can have changed anything.
            let words = literal(&part.text);
            let to = match words.as_deref() {
                Some([(cd, _), (to, false)]) if cd == "cd" => to,
                _ => return unclear(&command),
            };
            let after = rest.strip_prefix(part.text.trim());
            let after = after.and_then(|rest| rest.trim_start().strip_prefix("&&"));
            let Some(after) = after else {
                return unclear(&command);
            };
            rest = after.trim_start();
            place = place.and_then(|from| inside(&from, to, tree));
        }
        let plain = last.heredoc.is_none()
            && last.subs.is_empty()
            && last.groups.is_empty()
            && !last.piped
            && !last.handed
            && rest == last.text.trim();
        let (Some(words), Some(base), true) = (literal(rest), place, plain) else {
            return unclear(&command);
        };
        let assigned = words.iter().take_while(|(w, _)| shell::is_assignment(w));
        let assigned = assigned.count();
        let of: Vec<&str> = words[assigned..].iter().map(|(w, _)| w.as_str()).collect();
        let folder = root.join(&base);
        let Some((runner, own)) = Runner::of(&of, &folder) else {
            return Read::Nothing;
        };
        let start = assigned + own;
        let mut template = Template {
            runner,
            base,
            before: words[..start].iter().map(|(w, _)| w.clone()).collect(),
            after: Vec::new(),
            named: Vec::new(),
            packages: false,
        };
        if !template.take(&words[start..]) || cfg!(windows) && assigned > 0 {
            return match template.named.is_empty() {
                true => Read::Nothing,
                false => Read::Unclear,
            };
        }
        match template.named.is_empty() {
            true => Read::Nothing,
            false => Read::Named(template),
        }
    }

    /// Sorts the arguments. False when one cannot be written again as it was meant.
    fn take(&mut self, args: &[(String, bool)]) -> bool {
        let mut clear = true;
        let mut args = args.iter().peekable();
        // The word behind an option that is not known can be its value.
        let mut open = false;
        while let Some((word, glob)) = args.next() {
            let after_option = std::mem::take(&mut open);
            if word == "--" {
                self.keep(word);
                continue;
            }
            if !word.starts_with('-') || word == "-" {
                if self.runner.is_file(word) {
                    self.named.push(word.clone());
                } else if after_option {
                    clear &= !glob;
                    self.keep(word);
                }
                // Any other word chooses more tests than those of the file.
                continue;
            }
            let (option, joined) = match word.split_once('=') {
                Some((option, value)) => (option, Some(value)),
                None => (word.as_str(), None),
            };
            clear &= !self.runner.moves(option);
            let value = match joined {
                None if self.runner.takes_value(option) => args.next(),
                _ => None,
            };
            if self.runner == Runner::Cargo && option == "--test" {
                let name = joined.or(value.map(|(name, _)| name.as_str()));
                self.named.extend(name.map(str::to_owned));
                continue;
            }
            self.packages |= matches!(option, "-p" | "--package") && self.runner == Runner::Cargo;
            if self.runner.leaves_out(option) {
                continue;
            }
            clear &= !glob && value.is_none_or(|(_, glob)| !glob);
            open = joined.is_none() && value.is_none();
            self.keep(word);
            if let Some((value, _)) = value {
                self.keep(value);
            }
        }
        clear
    }

    fn keep(&mut self, word: &str) {
        match self.named.is_empty() {
            true => self.before.push(word.to_owned()),
            false => self.after.push(word.to_owned()),
        }
    }

    /// The command with those of `tests` that it can run; `None` when there are none.
    fn with(mut self, root: &Path, tests: &[String]) -> Option<String> {
        let own: Vec<&str> = tests
            .iter()
            .map(String::as_str)
            .filter(|test| self.runner.runs(root, test))
            .collect();
        self.find_base(root, &own);
        let below = |path: &&&str| self.relative(path).is_some();
        let own: Vec<&str> = own.iter().filter(below).copied().collect();
        let files = match self.runner {
            Runner::Cargo => self.targets(root, &own),
            Runner::Go => self.go_packages(root, &own),
            _ => self.files(&own),
        };
        if files.is_empty() {
            return None;
        }
        let mut line = String::new();
        if !self.base.is_empty() {
            line = format!("cd {} && ", quoted(&self.base)?);
        }
        let words = self.before.iter().chain(&files).chain(&self.after);
        let words: Option<Vec<String>> = words
            .enumerate()
            .map(|(at, word)| match word.split_once('=') {
                // A shell reads `'CI=1'` as the name of a program.
                Some((name, value)) if at < self.before.len() && shell::is_assignment(word) => {
                    Some(format!("{name}={}", quoted(value)?))
                }
                _ => quoted(word),
            })
            .collect();
        line.push_str(&words?.join(" "));
        Some(line)
    }

    /// The path of a file from the folder the command runs in.
    fn relative<'p>(&self, path: &'p str) -> Option<&'p str> {
        if self.base.is_empty() {
            return Some(path);
        }
        path.strip_prefix(self.base.as_str())?.strip_prefix('/')
    }

    /// An agent stays in the folder it went to in an earlier command. When what it named is not where
    /// the command would look, it is looked for in the folders above the tests.
    fn find_base(&mut self, root: &Path, tests: &[&str]) {
        let holds = |folder: &str| {
            let folder = root.join(folder);
            match self.runner {
                Runner::Cargo => folder.join("Cargo.toml").is_file(),
                Runner::Go => folder.join("go.mod").is_file(),
                _ => self.named.iter().any(|name| {
                    let name = name.split("::").next().unwrap_or(name);
                    name.contains(['*', '{']) || folder.join(name).is_file()
                }),
            }
        };
        if holds(&self.base) {
            return;
        }
        let above = tests.iter().flat_map(|test| ancestors(test));
        if let Some(found) = above.into_iter().find(|folder| holds(folder)) {
            self.base = found.to_owned();
        }
    }

    /// The names of the files as the runner reads them.
    fn files(&mut self, tests: &[&str]) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for test in tests {
            let mut name = self.relative(test).unwrap_or(test).to_owned();
            if self.runner == Runner::Node {
                // A pattern for `node --test`: it finds nothing for `app/[id]/a.test.mjs`, and passes.
                name = name.replace('[', "[[]");
            }
            if name.starts_with('-') {
                name.insert_str(0, "./");
            }
            out.push(name);
        }
        // Jest reads each word as a regular expression.
        let by_path = "--runTestsByPath";
        let special = |name: &String| name.contains(['(', ')', '[', ']', '{', '}', '+', '$', '^']);
        if self.runner == Runner::Jest
            && out.iter().any(special)
            && !self.before.iter().any(|word| word == by_path)
        {
            out.insert(0, by_path.to_owned());
        }
        out
    }

    /// The targets of `cargo test` the tests are in, with their packages where these have to be named.
    fn targets(&self, root: &Path, tests: &[&str]) -> Vec<String> {
        let own = manifest(&root.join(&self.base));
        let mut packages: BTreeSet<String> = BTreeSet::new();
        let mut targets: BTreeSet<(&str, String)> = BTreeSet::new();
        for test in tests {
            let mut above = ancestors(test);
            let Some(at) = above.find(|dir| root.join(dir).join("Cargo.toml").is_file()) else {
                continue;
            };
            let folder = root.join(at);
            let inside = match at {
                "" => test,
                _ => test[at.len()..].trim_start_matches('/'),
            };
            let target = match inside.split_once('/') {
                Some(("tests", file)) => match file.split_once('/') {
                    None => ("--test", file.trim_end_matches(".rs").to_owned()),
                    Some((name, _))
                        if folder.join("tests").join(name).join("main.rs").is_file() =>
                    {
                        ("--test", name.to_owned())
                    }
                    // A module that several of them share.
                    Some(_) => continue,
                },
                Some(("src", _)) if folder.join("src/lib.rs").is_file() => ("--lib", String::new()),
                Some(("src", _)) => ("--bins", String::new()),
                _ => continue,
            };
            let Some(name) = manifest(&folder) else {
                continue;
            };
            if self.packages || own.as_ref().is_some_and(|own| *own != name) {
                packages.insert(name);
            }
            targets.insert(target);
        }
        let packages = packages
            .into_iter()
            .flat_map(|name| ["-p".to_owned(), name]);
        let targets = targets.into_iter().flat_map(|(option, name)| {
            let name = Some(name).filter(|name| !name.is_empty());
            std::iter::once(option.to_owned()).chain(name)
        });
        packages.chain(targets).collect()
    }

    /// The packages of `go test` the tests are in, as far as they are of the module it runs in.
    fn go_packages(&self, root: &Path, tests: &[&str]) -> Vec<String> {
        let module = |dir: &str| -> Option<String> {
            std::iter::once(dir)
                .chain(ancestors(dir))
                .find(|dir| root.join(dir).join("go.mod").is_file())
                .map(str::to_owned)
        };
        let own = module(&self.base);
        let packages: BTreeSet<String> = tests
            .iter()
            .filter(|test| own.is_some() && module(dir_of(test)) == own)
            .filter_map(|test| self.relative(test))
            .map(|test| match dir_of(test) {
                "" => ".".to_owned(),
                dir => format!("./{dir}"),
            })
            .collect();
        packages.into_iter().collect()
    }
}

/// The name of the package in a folder with a `Cargo.toml`.
fn manifest(folder: &Path) -> Option<String> {
    let text = fs::read_to_string(folder.join("Cargo.toml")).ok()?;
    let mut lines = text.lines().map(str::trim);
    lines.find(|line| *line == "[package]")?;
    lines
        .take_while(|line| !line.starts_with('['))
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| key.trim() == "name")
        .map(|(_, name)| name.trim().trim_matches(['"', '\'']).to_owned())
}

/// The folder below `top` that `cd to` leads to from `from`, by its path from there; `None` for one that
/// is not there or lies outside.
fn inside(from: &str, to: &str, top: &Path) -> Option<String> {
    let folder = fs::canonicalize(top.join(from).join(to)).ok()?;
    let top = fs::canonicalize(top).ok()?;
    if !folder.is_dir() {
        return None;
    }
    let mut parts = Vec::new();
    for part in folder.strip_prefix(top).ok()?.components() {
        match part {
            Component::Normal(part) => parts.push(part.to_str()?.to_owned()),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// The words of a command that stand for nothing but themselves, each with whether the shell looks for
/// files with it; `None` when the shell puts something else in a place.
fn literal(text: &str) -> Option<Vec<(String, bool)>> {
    let mut globs = Vec::new();
    let (mut single, mut double) = (false, false);
    let mut word: Option<bool> = None;
    for c in text.chars() {
        match c {
            '\'' if !double => single = !single,
            '"' if !single => double = !double,
            _ if single => {}
            '$' | '`' | '\\' => return None,
            _ if double => {}
            '(' | ')' | '<' | '>' | '&' | ';' | '|' | '\n' => return None,
            '#' | '~' if word.is_none() => return None,
            c if c.is_whitespace() => {
                globs.extend(word.take());
                continue;
            }
            '*' | '?' | '[' | '{' => word = Some(true),
            _ => {}
        }
        word.get_or_insert(false);
    }
    globs.extend(word);
    let words = shell::words(text).words;
    let read = !single && !double && words.len() == globs.len();
    read.then(|| words.into_iter().zip(globs).collect())
}

/// A word as the shell of the system reads it back, on one line; `None` for one it cannot be given.
fn quoted(word: &str) -> Option<String> {
    quoted_for(word, cfg!(windows))
}

fn quoted_for(word: &str, windows: bool) -> Option<String> {
    let safe = |c: char| c.is_ascii_alphanumeric() || "_./-+@:,=".contains(c);
    if word.chars().any(char::is_control) {
        return None;
    }
    if !word.is_empty() && word.chars().all(safe) {
        return Some(word.to_owned());
    }
    if windows {
        // `cmd.exe` puts a variable in a quoted word too, and has no way to write a quote in one.
        let read = !word.contains(['"', '%', '!']) && !word.ends_with('\\');
        return read.then(|| format!("\"{word}\""));
    }
    Some(format!("'{}'", word.replace('\'', "'\\''")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A name with letters that shells read. Windows allows no quote in one.
    const ODD: &str = if cfg!(windows) {
        "app/it's 한글 $(x).test.mjs"
    } else {
        "app/it's \"한글\" $(x).test.mjs"
    };

    /// A project with the runners LEMON knows. Its folder has another name than any of its files.
    fn project() -> tempfile::TempDir {
        let dir = tempfile::Builder::new()
            .prefix("lemonade-checks-")
            .tempdir()
            .unwrap();
        for (path, text) in [
            (
                "package.json",
                r#"{"scripts":{"test":"vitest run","test:api":"node --test"}}"#,
            ),
            ("test/a.test.ts", "import { test } from \"vitest\";\n"),
            ("test/b.test.ts", "import { test } from \"vitest\";\n"),
            ("test/a.test.mjs", "import { test } from \"node:test\";\n"),
            ("test/b.test.mjs", "import { test } from 'node:test';\n"),
            (
                "app/[id]/c.test.mjs",
                "import { test } from \"node:test\";\n",
            ),
            (ODD, "import { test } from \"node:test\";\n"),
            ("-odd.test.mjs", "import { test } from \"node:test\";\n"),
            ("web/package.json", r#"{"scripts":{"test":"jest"}}"#),
            ("web/test/d.test.js", "test(\"d\", () => {});\n"),
            ("web/test/(e).test.js", "test(\"e\", () => {});\n"),
            ("tests/test_a.py", ""),
            ("tests/test_b.py", ""),
            (
                "Cargo.toml",
                "[package]\nname = \"notes\"\n\n[workspace]\nmembers = [\"core\"]\n",
            ),
            ("src/lib.rs", ""),
            ("src/total.rs", ""),
            ("tests/a.rs", ""),
            ("tests/b/main.rs", ""),
            ("tests/b/part.rs", ""),
            ("tests/shared/part.rs", ""),
            ("core/Cargo.toml", "[package]\nname = \"notes-core\"\n"),
            ("core/tests/c.rs", ""),
            ("go/go.mod", "module example.com/notes\n"),
            ("go/a/a_test.go", ""),
            ("go/b/b_test.go", ""),
        ] {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        dir
    }

    /// What would run for `tests` after an agent ran `command`: `-` when it named no test file, `?`
    /// when it cannot be read for certain.
    fn line(root: &Path, command: &str, tests: &[&str]) -> String {
        let root = fs::canonicalize(root).unwrap();
        let tests: Vec<String> = tests.iter().map(|test| (*test).to_owned()).collect();
        match Template::read(command, &root, &root) {
            Read::Nothing => "-".to_owned(),
            Read::Unclear => "?".to_owned(),
            Read::Named(template) => template.with(&root, &tests).unwrap_or_default(),
        }
    }

    #[test]
    fn the_other_tests_stand_where_the_named_ones_stood() {
        let dir = project();
        for (command, tests, expected) in [
            (
                "npx vitest run test/a.test.ts",
                &["test/b.test.ts"][..],
                "npx vitest run test/b.test.ts",
            ),
            (
                "npx vitest run --reporter dot test/a.test.ts --no-color",
                &["test/a.test.ts", "test/b.test.ts"],
                "npx vitest run --reporter dot test/a.test.ts test/b.test.ts --no-color",
            ),
            (
                "npm test -- test/a.test.ts",
                &["test/b.test.ts"],
                "npm test -- test/b.test.ts",
            ),
            (
                "npm run test:api -- test/a.test.mjs",
                &["test/b.test.mjs"],
                "npm run test:api -- test/b.test.mjs",
            ),
            (
                "node --test test/a.test.mjs",
                &["test/b.test.mjs"],
                "node --test test/b.test.mjs",
            ),
            (
                "node --test --test-reporter=spec test/*.test.mjs",
                &["test/b.test.mjs"],
                "node --test --test-reporter=spec test/b.test.mjs",
            ),
            (
                "pytest tests/test_a.py -q",
                &["tests/test_b.py"],
                "pytest tests/test_b.py -q",
            ),
            (
                "python -m pytest -q tests/test_a.py::test_one",
                &["tests/test_b.py"],
                "python -m pytest -q tests/test_b.py",
            ),
            (
                "python3 -m pytest tests/test_a.py",
                &["tests/test_b.py"],
                "python3 -m pytest tests/test_b.py",
            ),
            (
                "py -m pytest -q tests/test_a.py",
                &["tests/test_b.py"],
                "py -m pytest -q tests/test_b.py",
            ),
            (
                "uv run pytest tests/test_a.py -q",
                &["tests/test_b.py"],
                "uv run pytest tests/test_b.py -q",
            ),
            (
                "poetry run pytest tests/test_a.py",
                &["tests/test_b.py"],
                "poetry run pytest tests/test_b.py",
            ),
            (
                "cargo test --locked --test a",
                &["tests/b/main.rs"],
                "cargo test --locked --test b",
            ),
            (
                "cargo test --test a -- --test-threads=4",
                &["tests/b/part.rs", "src/total.rs"],
                "cargo test --lib --test b -- --test-threads=4",
            ),
            (
                "cargo test --test a",
                &["core/tests/c.rs"],
                "cargo test -p notes-core --test c",
            ),
            (
                "cd go && go test ./a",
                &["go/b/b_test.go"],
                "cd go && go test ./b",
            ),
            (
                "cd go && go test -v ./a -count=1",
                &["go/b/b_test.go"],
                "cd go && go test -v ./b -count=1",
            ),
            (
                "cd web && npx jest test/d.test.js",
                &["web/test/d.test.js"],
                "cd web && npx jest test/d.test.js",
            ),
            // What only moves the output is taken off, as where a check is told by its command.
            (
                "npx vitest run test/a.test.ts 2>&1 | tail -20",
                &["test/b.test.ts"],
                "npx vitest run test/b.test.ts",
            ),
        ] {
            assert_eq!(line(dir.path(), command, tests), expected, "{command}");
        }
    }

    #[test]
    fn what_would_run_no_test_of_the_file_is_left_out() {
        let dir = project();
        for (command, tests, expected) in [
            (
                "npx vitest run test/a.test.ts -t 'adds nothing'",
                &["test/b.test.ts"][..],
                "npx vitest run test/b.test.ts",
            ),
            (
                "node --test --test-name-pattern=adds test/a.test.mjs",
                &["test/b.test.mjs"],
                "node --test test/b.test.mjs",
            ),
            (
                "pytest tests/test_a.py -k adds -x",
                &["tests/test_b.py"],
                "pytest tests/test_b.py -x",
            ),
            (
                "cargo test --test a adds_nothing",
                &["tests/b/main.rs"],
                "cargo test --test b",
            ),
            (
                "cd go && go test ./a -run TestA",
                &["go/b/b_test.go"],
                "cd go && go test ./b",
            ),
            (
                "npx vitest run -u test/a.test.ts",
                &["test/b.test.ts"],
                "npx vitest run test/b.test.ts",
            ),
        ] {
            assert_eq!(line(dir.path(), command, tests), expected, "{command}");
        }
    }

    #[test]
    fn a_command_that_cannot_be_taken_apart_is_not_used() {
        let dir = project();
        let tests = &["test/b.test.mjs"];
        for command in [
            "node --test test/a.test.mjs | grep ok",
            "npm run build && node --test test/a.test.mjs",
            "npm run gen && node --test test/a.test.mjs",
            "cat > test/a.test.mjs <<'EOF'\nx\nEOF\nnode --test test/a.test.mjs",
            "cd web; node --test test/a.test.mjs",
            "node --test $FILES test/a.test.mjs",
            "node --test `ls test/a.test.mjs`",
            "node --test \"$(ls)\" test/a.test.mjs",
            "node --test test/a.test.mjs > out.txt",
            "(node --test test/a.test.mjs)",
            "node --test test/a.test.mjs &",
            "cd .. && node --test test/a.test.mjs",
            "cd /tmp && node --test test/a.test.mjs",
            "cd gone && node --test test/a.test.mjs",
            "npx vitest run --root web test/a.test.ts",
        ] {
            assert_eq!(line(dir.path(), command, tests), "?", "{command}");
        }
        let long = format!("node --test test/a.test.mjs {:0>473}", "");
        assert_eq!(line(dir.path(), &long[..500], tests), "?");
        // What the agent did after its check is not done again.
        for command in [
            "node --test test/a.test.mjs && rm -rf out",
            "node --test test/a.test.mjs; echo done",
        ] {
            let own = "node --test test/b.test.mjs";
            assert_eq!(line(dir.path(), command, tests), own, "{command}");
        }
        for command in [
            "npm test",
            "cat > test/a.test.mjs <<'EOF'\nx\nEOF\nnpm test",
            "cargo test",
            "go test ./...",
            "npm run lint",
            "npx tsc --noEmit",
        ] {
            assert_eq!(line(dir.path(), command, tests), "-", "{command}");
        }
        // A runner of another language, and one that this test does not name.
        assert_eq!(line(dir.path(), "pytest tests/test_a.py", tests), "");
        assert_eq!(line(dir.path(), "npx vitest run test/a.test.ts", tests), "");
        // A module that several targets share is none itself.
        assert_eq!(
            line(dir.path(), "cargo test --test a", &["tests/shared/part.rs"]),
            ""
        );
    }

    #[test]
    fn no_name_of_a_file_is_read_by_the_shell() {
        let dir = project();
        // The shell of each system quotes in its own way.
        let own = |unix: &str| {
            if cfg!(windows) {
                unix.replace('\'', "\"")
            } else {
                unix.to_owned()
            }
        };
        assert_eq!(
            line(dir.path(), "node --test test/a.test.mjs", &[ODD]),
            if cfg!(windows) {
                format!("node --test \"{ODD}\"")
            } else {
                r#"node --test 'app/it'\''s "한글" $(x).test.mjs'"#.to_owned()
            }
        );
        assert_eq!(
            line(
                dir.path(),
                "node --test test/a.test.mjs",
                &["app/[id]/c.test.mjs", "-odd.test.mjs"]
            ),
            own("node --test 'app/[[]id]/c.test.mjs' ./-odd.test.mjs")
        );
        assert_eq!(
            line(
                dir.path(),
                "cd web && npx jest test/d.test.js",
                &["web/test/(e).test.js"]
            ),
            own("cd web && npx jest --runTestsByPath 'test/(e).test.js'")
        );
        assert_eq!(
            line(
                dir.path(),
                "CI=1 node --test test/a.test.mjs",
                &["test/b.test.mjs"]
            ),
            // `cmd.exe` knows no variable in front of a command.
            if cfg!(windows) {
                "?"
            } else {
                "CI=1 node --test test/b.test.mjs"
            }
        );
    }

    #[test]
    fn an_agent_can_have_gone_to_the_folder_before() {
        let dir = project();
        assert_eq!(
            line(
                dir.path(),
                "npx jest test/d.test.js",
                &["web/test/d.test.js"]
            ),
            "cd web && npx jest test/d.test.js"
        );
        assert_eq!(
            line(dir.path(), "go test ./a", &["go/b/b_test.go"]),
            "cd go && go test ./b"
        );
    }

    #[test]
    fn a_word_is_quoted_for_the_shell_of_the_system() {
        let unix = |word| quoted_for(word, false);
        let windows = |word| quoted_for(word, true);
        let is = |word: &str| Some(word.to_owned());
        assert_eq!(unix("test/a-b_c.test.ts"), is("test/a-b_c.test.ts"));
        assert_eq!(unix("a b"), is("'a b'"));
        assert_eq!(unix("a'b"), is(r"'a'\''b'"));
        assert_eq!(unix("$(x);`y`"), is("'$(x);`y`'"));
        assert_eq!(unix(""), is("''"));
        assert_eq!(unix("a\nb"), None);
        assert_eq!(windows("a & b"), is("\"a & b\""));
        for word in ["100%.ts", "a!b", "a\"b", "a b\\", "a\nb"] {
            assert_eq!(windows(word), None, "{word}");
        }
    }
}
