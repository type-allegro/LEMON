//! The file list of section 12.5: `git ls-files` in a git checkout, a walk elsewhere, the fixed
//! exclusions plus the person's globs, and the counts of what was left out.
use super::{
    resolve::outside::{is_lock, is_requirements},
    text::glob,
};
use std::{
    path::Path,
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

/// Folders that are never drawn.
pub const EXCLUDED: [&str; 10] = [
    "node_modules",
    "dist",
    "build",
    "out",
    "target",
    "vendor",
    ".git",
    "__pycache__",
    ".venv",
    "coverage",
];

/// The most source files the map shows.
pub const MAX_SOURCE: usize = 50_000;

/// A refresh waits this long for git; an answer that comes later is taken by a later refresh.
const GIT_LIMIT: Duration = Duration::from_secs(5);

/// The files of a checkout as git names them, or `None` when git cannot list them.
pub type Lister = Arc<dyn Fn(&Path) -> Option<Vec<String>> + Send + Sync>;

/// How the files of one folder are listed, and the last list of git for it. One `git ls-files`
/// runs at a time. When it takes longer than the limit it goes on in the background, the last list
/// stands meanwhile, and without one the folder is not listed at all: a walk would draw the files
/// that `.gitignore` leaves out.
pub struct Lists {
    git: Lister,
    limit: Duration,
    last: Option<Vec<String>>,
    running: Option<mpsc::Receiver<(Option<Vec<String>>, Duration)>>,
    /// The last run took longer than the limit: with a list at hand, do not wait for the next.
    slow: bool,
    /// A refresh came while a run was on: that run may have missed what the refresh was for.
    again: bool,
    /// An answer of git waits to be taken; readable without the lock of the index.
    pub answered: Arc<AtomicBool>,
}

/// What `Lists` knows of a folder.
enum Known<'a> {
    /// No git checkout, or git cannot list it.
    Walk,
    Git(&'a [String]),
    /// git has not answered yet and never did for this folder.
    Waiting,
}

impl Default for Lists {
    fn default() -> Lists {
        Lists::new(Arc::new(git_files), GIT_LIMIT)
    }
}

impl Lists {
    pub fn new(git: Lister, limit: Duration) -> Lists {
        Lists {
            git,
            limit,
            last: None,
            running: None,
            slow: false,
            again: false,
            answered: Arc::default(),
        }
    }

    fn start(&self, root: &Path) -> mpsc::Receiver<(Option<Vec<String>>, Duration)> {
        let (send, receive) = mpsc::channel();
        let (git, root, answered) = (self.git.clone(), root.to_path_buf(), self.answered.clone());
        std::thread::spawn(move || {
            let started = Instant::now();
            let found = git(&root);
            // Before the answer, so that the refresh that takes it clears the flag after it.
            answered.store(true, Ordering::Release);
            let _ = send.send((found, started.elapsed()));
        });
        receive
    }

    fn known(&mut self, root: &Path) -> Known<'_> {
        if !root.join(".git").exists() {
            (self.last, self.running, self.slow, self.again) = (None, None, false, false);
            self.answered.store(false, Ordering::Release);
            return Known::Walk;
        }
        let earlier = self.running.take();
        let late = earlier.is_some();
        let running = earlier.unwrap_or_else(|| self.start(root));
        let wait = if late || (self.slow && self.last.is_some()) {
            Duration::ZERO
        } else {
            self.limit
        };
        match running.recv_timeout(wait) {
            Ok((found, took)) => {
                self.answered.store(false, Ordering::Release);
                self.slow = took > self.limit;
                if found.is_some() {
                    self.last = found;
                }
                if std::mem::take(&mut self.again) {
                    self.running = Some(self.start(root));
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.again = late;
                self.running = Some(running);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {}
        }
        match &self.last {
            Some(files) => Known::Git(files),
            None if self.running.is_some() => Known::Waiting,
            None => Known::Walk,
        }
    }
}

/// What the list found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Listing {
    /// Every path that is not excluded, sorted.
    pub files: Vec<String>,
    /// Files left out by the exclusions.
    pub excluded: usize,
    /// The exclusions that left out at least one file: the fixed names first, then the globs.
    pub patterns: Vec<String>,
}

/// The exclusion that leaves `path` out, if one does: a fixed folder name (any folder on the
/// path) or one of the person's globs.
pub fn excluded_by<'p>(path: &str, globs: &'p [String]) -> Option<&'p str> {
    let mut parts: Vec<&str> = path.split('/').collect();
    parts.pop();
    if let Some(name) = parts.iter().find_map(|p| EXCLUDED.iter().find(|e| *e == p)) {
        return Some(name);
    }
    globs.iter().find(|g| glob(g, path)).map(String::as_str)
}

/// A test file by the patterns of section 12.9: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`,
/// `*_test.go`, or a file under `__tests__/`, `test/` or `tests/`.
pub fn is_test(path: &str) -> bool {
    let mut parts: Vec<&str> = path.split('/').collect();
    let name = parts.pop().unwrap_or("");
    if parts
        .iter()
        .any(|p| matches!(*p, "__tests__" | "test" | "tests"))
    {
        return true;
    }
    let stem_parts: Vec<&str> = name.split('.').collect();
    if stem_parts.len() >= 3
        && stem_parts[1..stem_parts.len() - 1]
            .iter()
            .any(|p| *p == "test" || *p == "spec")
    {
        return true;
    }
    (name.starts_with("test_") && name.ends_with(".py"))
        || name.ends_with("_test.py")
        || name.ends_with("_test.go")
}

/// Configuration files a resolver reads; a change to one resolves every spec again.
pub fn is_config(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    is_lock(path)
        || is_requirements(path)
        || matches!(
            name,
            "package.json"
                | "Cargo.toml"
                | "go.mod"
                | "go.work"
                | "pyproject.toml"
                | "setup.py"
                | "setup.cfg"
                | "Pipfile"
                | "environment.yml"
                | "environment.yaml"
                | "pytest.ini"
                | "tox.ini"
                | "deno.json"
                | "deno.jsonc"
                | "import_map.json"
                | "index.html"
        )
        || (name.starts_with("tsconfig") || name.starts_with("jsconfig")) && name.ends_with(".json")
        || is_bundler_config(name)
        || path == ".vscode/settings.json"
}

/// `tsup.config.*` and `vite.config.*`: the entry of a library there says what its built files are
/// built from (section 12.4).
fn is_bundler_config(name: &str) -> bool {
    let ext = ["tsup.config.", "vite.config."]
        .iter()
        .find_map(|start| name.strip_prefix(start));
    matches!(
        ext,
        Some("ts" | "mts" | "cts" | "js" | "mjs" | "cjs" | "json")
    )
}

/// The folders that make a package root (section 12.2).
pub fn is_package_marker(name: &str) -> bool {
    matches!(
        name,
        "package.json" | "Cargo.toml" | "go.mod" | "pyproject.toml" | "setup.py"
    )
}

/// Lists the workspace. `globs` are the person's exclusions. `None` while git has not answered for
/// this folder yet.
pub fn list(lists: &mut Lists, root: &Path, globs: &[String]) -> Option<Listing> {
    let mut excluded_hits: Vec<(String, usize)> = Vec::new();
    let count = |pattern: &str, n: usize, hits: &mut Vec<(String, usize)>| match hits
        .iter_mut()
        .find(|(p, _)| p == pattern)
    {
        Some(hit) => hit.1 += n,
        None => hits.push((pattern.to_owned(), n)),
    };
    let mut files = Vec::new();
    match lists.known(root) {
        Known::Waiting => return None,
        Known::Git(listed) => {
            for path in listed {
                match excluded_by(path, globs) {
                    Some(pattern) => count(pattern, 1, &mut excluded_hits),
                    None => files.push(path.clone()),
                }
            }
        }
        Known::Walk => walk(root, "", globs, &mut files, &mut |p, n| {
            count(p, n, &mut excluded_hits)
        }),
    }
    files.sort_unstable();
    files.dedup();
    let excluded = excluded_hits.iter().map(|(_, n)| n).sum();
    let mut patterns: Vec<String> = Vec::new();
    for name in EXCLUDED {
        if excluded_hits.iter().any(|(p, _)| p == name) {
            patterns.push(name.to_owned());
        }
    }
    for g in globs {
        if excluded_hits.iter().any(|(p, _)| p == g) && !patterns.contains(g) {
            patterns.push(g.clone());
        }
    }
    Some(Listing {
        files,
        excluded,
        patterns,
    })
}

/// Counts the files below an excluded folder without reading them.
fn count_files(dir: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut n = 0;
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            n += count_files(&entry.path());
        } else if kind.is_file() {
            n += 1;
        }
    }
    n
}

fn walk(
    root: &Path,
    rel: &str,
    globs: &[String],
    out: &mut Vec<String>,
    excluded: &mut dyn FnMut(&str, usize),
) {
    let dir = if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let mut items: Vec<(String, bool)> = entries
        .flatten()
        .filter_map(|e| {
            let kind = e.file_type().ok()?;
            let name = e.file_name().into_string().ok()?;
            (kind.is_dir() || kind.is_file()).then_some((name, kind.is_dir()))
        })
        .collect();
    items.sort();
    for (name, is_dir) in items {
        let path = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if is_dir {
            if name == ".git" {
                continue;
            }
            if let Some(hit) = EXCLUDED.iter().find(|e| **e == name) {
                excluded(hit, count_files(&root.join(&path)));
                continue;
            }
            walk(root, &path, globs, out, excluded);
        } else {
            match excluded_by(&path, globs) {
                Some(pattern) => excluded(pattern, 1),
                None => out.push(path),
            }
        }
    }
}

/// `git ls-files -z --cached --others --exclude-standard` in `root`, however long it takes. `None`
/// when git is not there or cannot answer.
pub fn git_files(root: &Path) -> Option<Vec<String>> {
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args([
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(
        out.stdout
            .split(|b| *b == 0)
            .filter(|name| !name.is_empty())
            .filter_map(|name| String::from_utf8(name.to_vec()).ok())
            .collect(),
    )
}

/// The folder of a path: `a/b` for `a/b/c.ts`, `""` at the root.
pub fn dir_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(d, _)| d)
}

/// The file name of a path.
pub fn name_of(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, n)| n)
}

/// `dir/name`, or `name` at the root.
pub fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_owned()
    } else if name.is_empty() {
        dir.to_owned()
    } else {
        format!("{dir}/{name}")
    }
}

/// `dir` joined with a relative path that may hold `.` and `..`. `None` when it leaves the root.
pub fn join_relative(dir: &str, rel: &str) -> Option<String> {
    let mut parts: Vec<&str> = if dir.is_empty() {
        Vec::new()
    } else {
        dir.split('/').collect()
    };
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

/// Every folder above a path, nearest first, ending with `""`.
pub fn ancestors(path: &str) -> impl Iterator<Item = &str> {
    let mut current = Some(dir_of(path));
    std::iter::from_fn(move || {
        let here = current?;
        current = if here.is_empty() {
            None
        } else {
            Some(dir_of(here))
        };
        Some(here)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_patterns() {
        for path in [
            "src/a.test.ts",
            "src/a.spec.js",
            "tests/x.rs",
            "pkg/test/b.py",
            "a/__tests__/c.tsx",
            "py/test_cart.py",
            "py/cart_test.py",
            "go/x_test.go",
        ] {
            assert!(is_test(path), "{path}");
        }
        for path in [
            "src/testing.ts",
            "src/contest.py",
            "src/test.ts",
            "latest/a.go",
            "a.test",
        ] {
            assert!(!is_test(path), "{path}");
        }
    }

    #[test]
    fn exclusions_and_paths() {
        let globs = vec!["generated".to_owned()];
        assert_eq!(
            excluded_by("node_modules/a/b.js", &globs),
            Some("node_modules")
        );
        assert_eq!(excluded_by("src/generated/x.ts", &globs), Some("generated"));
        assert_eq!(excluded_by("src/dist.ts", &globs), None);
        assert_eq!(join_relative("a/b", "../c/./d"), Some("a/c/d".into()));
        assert_eq!(join_relative("a", "../../x"), None);
        assert_eq!(
            ancestors("a/b/c.ts").collect::<Vec<_>>(),
            vec!["a/b", "a", ""]
        );
        assert_eq!(ancestors("c.ts").collect::<Vec<_>>(), vec![""]);
    }

    #[test]
    fn walk_counts_what_it_leaves_out() {
        let dir = tempfile::tempdir().unwrap();
        for path in [
            "src/a.ts",
            "node_modules/x/i.js",
            "node_modules/y.js",
            "gen/z.ts",
            "README.md",
        ] {
            let full = dir.path().join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, "x").unwrap();
        }
        let listing = list(&mut Lists::default(), dir.path(), &["gen".to_owned()]).unwrap();
        assert_eq!(listing.files, vec!["README.md", "src/a.ts"]);
        assert_eq!(listing.excluded, 3);
        assert_eq!(listing.patterns, vec!["node_modules", "gen"]);
    }

    /// A git that answers when the test sends an answer, and the folder it lists: a checkout
    /// with a file that `.gitignore` leaves out.
    fn gated() -> (
        mpsc::Sender<Option<Vec<&'static str>>>,
        Lists,
        tempfile::TempDir,
    ) {
        let dir = tempfile::tempdir().unwrap();
        for path in [".git/HEAD", ".gitignore", "a.ts", "ignored/x.ts"] {
            let full = dir.path().join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, "ignored/\n").unwrap();
        }
        let (answer, answers) = mpsc::channel::<Option<Vec<&str>>>();
        let answers = std::sync::Mutex::new(answers);
        let git = move |_: &Path| {
            let found = answers.lock().unwrap().recv().ok().flatten()?;
            Some(found.into_iter().map(str::to_owned).collect())
        };
        let lists = Lists::new(Arc::new(git), Duration::from_millis(50));
        (answer, lists, dir)
    }

    fn until_answered(lists: &Lists) {
        let end = Instant::now() + Duration::from_secs(10);
        // The flag is up just before the answer is there: the answer is there for certain once the
        // run is over, which lets go of its own hold on the flag.
        while !lists.answered.load(Ordering::Acquire) || Arc::strong_count(&lists.answered) > 1 {
            assert!(Instant::now() < end, "git answered");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn a_slow_git_is_waited_for_in_the_background_and_its_last_list_stands_meanwhile() {
        let (answer, mut lists, dir) = gated();
        let mut files = || list(&mut lists, dir.path(), &[]).map(|l| l.files);
        // No list yet: nothing is listed, and never what a walk would find.
        assert_eq!(files(), None);
        assert_eq!(files(), None);
        answer.send(Some(vec!["a.ts"])).unwrap();
        until_answered(&lists);
        let mut files = || list(&mut lists, dir.path(), &[]).map(|l| l.files);
        assert_eq!(files().unwrap(), vec!["a.ts"]);
        // A refresh came during that run, so one more run looks for what it may have missed.
        assert_eq!(files().unwrap(), vec!["a.ts"]);
        answer.send(Some(vec!["a.ts", "b.ts"])).unwrap();
        until_answered(&lists);
        let started = Instant::now();
        let listed = list(&mut lists, dir.path(), &[]).unwrap().files;
        assert_eq!(listed, vec!["a.ts", "b.ts"]);
        assert!(started.elapsed() < Duration::from_millis(50));
        // A git that was in time is waited for again, and its answer is taken at once.
        for name in ["c.ts", "d.ts", "e.ts"] {
            answer.send(Some(vec!["a.ts", name])).unwrap();
        }
        let end = Instant::now() + Duration::from_secs(10);
        while !list(&mut lists, dir.path(), &[])
            .unwrap()
            .files
            .contains(&"e.ts".to_owned())
        {
            assert!(Instant::now() < end, "the answers are taken in order");
        }
    }

    #[test]
    fn a_git_that_cannot_list_leaves_the_last_list_or_a_walk() {
        let (answer, mut lists, dir) = gated();
        // Each run is asked for before its answer is sent, and listed again once it is there: how
        // long a busy computer takes to start the run decides nothing.
        assert_eq!(list(&mut lists, dir.path(), &[]), None);
        answer.send(None).unwrap();
        until_answered(&lists);
        let walked = list(&mut lists, dir.path(), &[]).unwrap().files;
        assert_eq!(walked, vec![".gitignore", "a.ts", "ignored/x.ts"]);
        assert_eq!(list(&mut lists, dir.path(), &[]), None);
        answer.send(Some(vec!["a.ts"])).unwrap();
        until_answered(&lists);
        assert_eq!(
            list(&mut lists, dir.path(), &[]).unwrap().files,
            vec!["a.ts"]
        );
        assert_eq!(
            list(&mut lists, dir.path(), &[]).unwrap().files,
            vec!["a.ts"]
        );
        answer.send(None).unwrap();
        until_answered(&lists);
        assert_eq!(
            list(&mut lists, dir.path(), &[]).unwrap().files,
            vec!["a.ts"]
        );
        // A folder that is no checkout any more is walked, without waiting for git.
        std::fs::remove_dir_all(dir.path().join(".git")).unwrap();
        let walked = list(&mut lists, dir.path(), &[]).unwrap().files;
        assert_eq!(walked, vec![".gitignore", "a.ts", "ignored/x.ts"]);
    }
}
