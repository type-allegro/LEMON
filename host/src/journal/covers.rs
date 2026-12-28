//! When a pass of one check covers an earlier failure of another (docs/extension.md section 3.1).
//!
//! `npm test` runs what `npm test -- x` runs, so its pass says that the narrower command passes
//! too. More arguments do not always mean fewer tests, though: `cargo test --workspace` runs more
//! than `cargo test`. So only an argument LEMON knows to choose a part of the same tests counts,
//! and the failure stands beside every other one: a false "failed" costs a look, a false "passed"
//! hides a failure.
use super::{
    checks::{bare, core},
    summary::{split, words},
};

/// The journal keeps this many characters of a check's command.
pub(crate) const STORED: usize = 500;

/// What a word that is no option names, where a command takes one.
#[derive(Clone, Copy, PartialEq)]
enum Bare {
    /// Another target, package or project: it chooses no part of the tests.
    Other,
    /// A path; another word may be a mode.
    Path,
    /// A test or a path.
    Test,
}

/// How a check command reads the arguments after its own words.
struct Runner {
    /// How many words the command itself has.
    words: usize,
    /// The words before `--` and after it.
    before: Bare,
    after: Bare,
    /// The options that select tests by name or file, each with its value; one that ends with "="
    /// takes it only there.
    options: &'static [&'static str],
    /// Whether the options stand after `--` as well: a script hands them on to its test runner.
    script: bool,
}

/// A script can run any test runner, so it takes the options of all of them.
const SCRIPT: &[&str] = &[
    "-k",
    "-t",
    "--testNamePattern",
    "--test-name-pattern",
    "-g",
    "--grep",
    "--filter",
    "--tests",
    "-run",
    "--run=",
    "-Dtest=",
    "-R",
];
/// The targets of `cargo test` that are a part of what it runs: with a name, and without one.
const CARGO_NAMED: &[&str] = &["--test", "--bin"];
const CARGO: &[&str] = &["--lib", "--doc"];
/// The first words of `npx vitest` that are its mode and not the name of a test.
const VITEST: &[&str] = &["run", "watch", "dev", "related", "bench", "list", "init"];

/// The runner of a check command; `None` for one whose arguments never choose a part of it
/// (`make`, `cargo build`, `cargo clippy`, `go vet`) or are not known.
fn runner(words: &[&str]) -> Option<Runner> {
    use Bare::{Other, Path, Test};
    let of = |words, before, after, options| Runner {
        words,
        before,
        after,
        options,
        script: false,
    };
    let script = |words, after| Runner {
        script: true,
        ..of(words, Other, after, SCRIPT)
    };
    Some(match words {
        ["npm" | "pnpm" | "yarn", "test", ..] => script(2, Test),
        ["npm", "run", name, ..] if name.starts_with("test") => script(3, Test),
        ["npm", "run", _, ..] => script(3, Path),
        ["npx", "vitest", mode, ..] if VITEST.contains(mode) => {
            of(3, Test, Test, &["-t", "--testNamePattern"])
        }
        ["npx", "vitest" | "jest", ..] => of(2, Test, Test, &["-t", "--testNamePattern"]),
        ["npx", "tsc" | "eslint", ..] | ["ruff", _, ..] => of(2, Path, Path, &[]),
        ["mypy", ..] => of(1, Path, Path, &[]),
        ["cargo", "test", ..] => of(2, Test, Test, CARGO_NAMED),
        ["go", "test", ..] => of(2, Other, Other, &["-run"]),
        ["pytest", ..] => of(1, Test, Test, &["-k"]),
        ["python" | "python3" | "py", "-m", "pytest", ..]
        | ["uv" | "poetry", "run", "pytest", ..] => of(3, Test, Test, &["-k"]),
        ["dotnet", "test", ..] => of(2, Other, Other, &["--filter"]),
        ["mvn", "test", ..] => of(2, Other, Other, &["-Dtest="]),
        ["gradle" | "./gradlew", "test", ..] => of(2, Other, Other, &["--tests"]),
        ["node", "--test", ..] => of(2, Test, Test, &["--test-name-pattern"]),
        _ => return None,
    })
}

/// What an argument chooses. Two of one kind choose more than one of them, not less.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// A test or a path by its place.
    Named,
    /// Tests by an option with a pattern.
    Pattern,
    /// A target of `cargo test`.
    Target,
    /// An option LEMON does not know.
    Unknown,
}

/// The arguments one by one: the kind, and whether each is known to choose a part of the tests.
/// `after` says that a `--` stands before them.
fn chosen(args: &[&str], runner: &Runner, mut after: bool) -> Vec<(Kind, bool)> {
    let mut out = Vec::new();
    let mut args = args.iter().copied().peekable();
    while let Some(arg) = args.next() {
        if arg == "--" && !after {
            after = true;
            continue;
        }
        if !arg.starts_with('-') || arg == "-" {
            let takes = if after { runner.after } else { runner.before };
            // A variable or a call can hold anything, and `./...` is every package below.
            let plain = !arg.contains(['$', '`', '&']) && !arg.ends_with("...");
            let path = arg.contains(['/', '\\', '.']);
            let part = takes == Bare::Test || takes == Bare::Path && path;
            out.push((Kind::Named, plain && part));
            continue;
        }
        let (name, joined) = match arg.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (arg, None),
        };
        let known = runner.script || !after;
        let only_joined = |o: &&str| o.strip_suffix('=') == Some(name);
        let kind = if known && runner.options == CARGO_NAMED && CARGO.contains(&arg) {
            out.push((Kind::Target, true));
            continue;
        } else if known && runner.options.contains(&name) {
            if runner.options == CARGO_NAMED {
                Kind::Target
            } else {
                Kind::Pattern
            }
        } else if known && joined.is_some() && runner.options.iter().any(only_joined) {
            Kind::Pattern
        } else {
            out.push((Kind::Unknown, false));
            continue;
        };
        let value = joined.or_else(|| args.next_if(|next| !next.starts_with('-')));
        out.push((kind, value.is_some_and(|v| !v.is_empty())));
    }
    out
}

/// Whether `narrow` is `wide` with arguments that each choose a part of the tests of `wide`. What
/// `wide` names itself is not chosen from by naming more: `pytest a b` runs more than `pytest a`.
fn covers(wide: &str, narrow: &str) -> bool {
    let ((wide, piped), (narrow, _)) = (bare(wide), bare(narrow));
    // The pass of a pipe is the one of its last command, and says nothing of the tests.
    if piped {
        return false;
    }
    let longer = narrow
        .strip_prefix(wide)
        .is_some_and(|rest| rest.starts_with(char::is_whitespace));
    // A chain or a pipe is more than a command with its arguments, and so is a redirection.
    // Of a command the journal cut, nobody knows the last arguments.
    let cut = narrow.chars().count() >= STORED;
    if !longer || cut || split(core(narrow), true).len() != 1 {
        return false;
    }
    let (Some(wide), Some(narrow)) = (words(core(wide)), words(core(narrow))) else {
        return false;
    };
    let wide: Vec<&str> = wide.iter().map(String::as_str).collect();
    let narrow: Vec<&str> = narrow.iter().map(String::as_str).collect();
    let (Some(runner), Some(same), Some(more)) =
        (runner(&wide), runner(&narrow), narrow.get(wide.len()..))
    else {
        return false;
    };
    if runner.words != same.words {
        return false;
    }
    let own = &wide[runner.words..];
    let has = chosen(own, &runner, false);
    chosen(more, &runner, own.contains(&"--"))
        .iter()
        .all(|(kind, part)| *part && has.iter().all(|(own, _)| own != kind))
}

/// The results that count among `list`, the newest one of each distinct command (section 3.1),
/// without a failure that a pass after it covers. `of` gives the event, the command and whether it
/// failed.
pub(crate) fn uncovered<T>(list: Vec<T>, of: impl Fn(&T) -> (i64, &str, bool)) -> Vec<T> {
    let counts: Vec<bool> = list
        .iter()
        .map(|c| {
            let (event, command, failed) = of(c);
            let covered = |p: &T| {
                let (after, wide, bad) = of(p);
                !bad && after > event && covers(wide, command)
            };
            !(failed && list.iter().any(covered))
        })
        .collect();
    let mut counts = counts.into_iter();
    list.into_iter()
        .filter(|_| counts.next() == Some(true))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{covers, uncovered};

    /// A command, what is added to it, and whether a pass of the command covers a failure of both.
    const TABLE: &[(&str, &str, bool)] = &[
        // An option that selects tests by name or file, with its value.
        ("pytest", "-k total", true),
        ("npx jest", "-t total", true),
        ("npx vitest run", "-t 'adds a total'", true),
        ("npx jest", "--testNamePattern=total", true),
        ("npx vitest", "--testNamePattern total", true),
        ("node --test", "--test-name-pattern=total", true),
        ("npm test", "-- -g total", true),
        ("npm test", "-- --grep total", true),
        ("dotnet test", "--filter Name~Total", true),
        ("./gradlew test", "--tests '*Total*'", true),
        ("go test ./...", "-run TestTotal", true),
        ("go test", "-run=TestTotal", true),
        ("npm test", "-- --run=total", true),
        ("mvn test", "-Dtest=TotalTest", true),
        ("npm test", "-- -R total", true),
        ("cargo test --locked", "--test session", true),
        ("cargo test", "--test=session", true),
        ("cargo test", "--bin lemon", true),
        ("cargo test", "--lib", true),
        ("cargo test", "--doc", true),
        // The same option without a value, or where it means something else.
        ("pytest", "-k", false),
        ("npx jest", "-t --coverage", false),
        ("npm test", "-- --run", false),
        ("mvn test", "-Dtest=", false),
        ("npx tsc", "-t es5", false),
        ("ruff check", "-t py39", false),
        ("cargo clippy", "--lib", false),
        // An argument that names a test or a path.
        ("npm test", "-- x", true),
        ("npm test", "-- src/report src/csv.test.ts", true),
        ("npm run test:unit", "-- monthly", true),
        ("npx vitest run", "src/csv.test.ts", true),
        ("pytest -q", "tests/test_csv.py", true),
        ("node --test", "tests/csv.test.mjs", true),
        ("cargo test", "steps::rules", true),
        ("cargo test --lib", "steps::rules", true),
        ("cargo test", "-- steps::rules", true),
        ("npx eslint", "src/csv.ts", true),
        ("npx tsc", "src/csv.ts", true),
        ("ruff check", "src/csv.py", true),
        ("mypy", "src/csv.py", true),
        ("npm run lint", "-- src/csv.ts", true),
        ("cd app && CI=1 npm test", "-- x", true),
        // A word that is no path, where no test is run.
        ("npm run build", "-- production", false),
        // Not a package pattern, not a package of Go or a project of .NET.
        ("npm test", "-- ./...", false),
        ("go test", "./...", false),
        ("go test", "./report", false),
        ("go vet", "./...", false),
        ("dotnet test", "tests/Report.csproj", false),
        // Another target, not a test.
        ("make test", "lint", false),
        ("make test", "-k lint", false),
        ("make test", "-- lint", false),
        ("mvn test", "verify", false),
        ("./gradlew test", "build", false),
        ("npm run test", "x", false),
        ("yarn test", "x", false),
        ("npx vitest", "bench", false),
        ("npx vitest", "run src/csv.test.ts", false),
        ("ruff", "check src/csv.py", false),
        ("node scripts/verify.mjs", "x", false),
        // Anything else covers nothing, alone or beside an argument that would.
        ("cargo test", "--workspace", false),
        ("cargo test", "--all", false),
        ("cargo test", "-p lemonade-host", false),
        ("cargo test", "--all-targets", false),
        ("cargo test", "--all-features", false),
        ("cargo test", "--features slow", false),
        ("cargo test", "--release", false),
        ("cargo test", "-- --ignored", false),
        ("cargo test", "-- --lib", false),
        ("cargo clippy", "--all-targets -- -D warnings", false),
        ("cargo clippy", "-- -D warnings", false),
        ("npm test", "-- --an-option-nobody-knows", false),
        ("npm test", "--workspaces", false),
        ("npm test", "-- x --coverage", false),
        ("pytest", "$FILES", false),
        // More of what the command names already is more tests, not fewer.
        ("pytest tests/a", "tests/b", false),
        ("npm test -- a", "b", false),
        ("npm test a", "-- b", false),
        ("cargo test --test session", "--test steps", false),
        ("cargo test --lib", "--doc", false),
        ("pytest -k total", "-k sum", false),
        ("pytest tests/a", "-k total", true),
        // More than arguments.
        ("npm test", "&& npm run lint", false),
        ("npm test", "-- x; npm run lint", false),
        ("npm test", "-- x | tee out.txt", false),
        ("npm test", "-- x > out.txt", false),
        // What only moves or shortens the output is no argument.
        ("npm test", "-- x 2>&1", true),
        ("npm test", "-- x 2>&1 | tail -20", true),
        ("npm test", "-- --workspaces 2>&1 | tail -20", false),
        ("npm test", "\nnpm run lint", false),
    ];

    #[test]
    fn a_pass_covers_only_arguments_that_choose_a_part_of_the_same_tests() {
        let wrong: Vec<String> = TABLE
            .iter()
            .filter(|(wide, more, covered)| covers(wide, &format!("{wide} {more}")) != *covered)
            .map(|(wide, more, covered)| format!("{wide}  +  {more}: wanted {covered}"))
            .collect();
        assert!(
            wrong.is_empty(),
            "{} rows:\n{}",
            wrong.len(),
            wrong.join("\n")
        );
    }

    #[test]
    fn a_command_covers_no_other_command() {
        for (wide, narrow) in [
            ("npm test", "npm test"),
            ("npm test -- x", "npm test"),
            ("npm run test", "npm run test:unit"),
            ("npm test", "cd app && npm test -- x"),
        ] {
            assert!(!covers(wide, narrow), "{wide} / {narrow}");
        }
        assert!(covers("npm test 2>&1", "npm test -- x | tail -5"));
        assert!(!covers("npm test 2>&1 | tail -5", "npm test -- x"));
        // Cut where it was stored, it may have lost an argument that adds tests.
        let long = format!("npm test -- {}", "x".repeat(600));
        let stored: String = long.chars().take(500).collect();
        assert!(!covers("npm test", &stored));
    }

    #[test]
    fn only_a_pass_after_a_failure_covers_it() {
        let left = |list: Vec<(i64, &'static str, bool)>| -> Vec<i64> {
            uncovered(list, |c| *c).into_iter().map(|c| c.0).collect()
        };
        let (wide, narrow) = ("npm test", "npm test -- x");
        assert_eq!(left(vec![(1, narrow, true), (2, wide, false)]), [2]);
        assert_eq!(left(vec![(1, wide, false), (2, narrow, true)]), [1, 2]);
        assert_eq!(left(vec![(1, narrow, true), (2, wide, true)]), [1, 2]);
        assert_eq!(left(vec![(1, narrow, false), (2, wide, false)]), [1, 2]);
    }
}
