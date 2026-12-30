//! The git work of a Run (docs/extension.md sections 14.3 to 14.5): the base commit captured with
//! a temporary index, the digest of the main checkout, worktrees and branches, the commits LEMON
//! makes for an agent, the merge in a scratch tree and the files of a result.
//!
//! The person's index, branch and files are never touched: reads of the main checkout run with
//! `GIT_OPTIONAL_LOCKS=0`, and the base is built in an index file of the host's own.
//!
//! Starting git is what costs on a slow disk or a loaded machine, and a request must answer within
//! the 30 s of the host transport: whatever a request asks of many files or refs is one process
//! (`diff --raw --numstat`, `cat-file --batch`, one `rev-parse`), and processes that do not need each
//! other's answer run at the same time.
use super::files::{self, Content, Is};
use crate::{background, changes::data::Kinds};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsStr,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    thread::{self, ScopedJoinHandle},
    time::Duration,
};

/// The identity of every commit LEMON makes (section 14.4).
const IDENTITY: [&str; 6] = [
    "-c",
    "user.name=LEMON",
    "-c",
    "user.email=lemon@localhost",
    "-c",
    "commit.gpgsign=false",
];

/// What one git command did.
#[derive(Debug, Clone)]
pub struct Out {
    pub ok: bool,
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

impl Out {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    /// The first line of stdout, trimmed.
    pub fn line(&self) -> String {
        self.text().lines().next().unwrap_or("").trim().to_owned()
    }
}

/// A short reason for the host log and a refusal, without paths.
pub fn failure(what: &str, out: &Out) -> String {
    let detail: String = out
        .stderr
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .chars()
        .take(200)
        .collect();
    match out.code {
        _ if !detail.is_empty() => format!("git {what} failed: {detail}"),
        // Without a word of git only its exit code tells a refusal from a program that broke down.
        Some(code) => format!("git {what} failed with exit code {code}."),
        None => format!("git {what} failed."),
    }
}

/// Runs `git <args>` in `cwd` with `envs` added. The person's own environment stays, except the
/// variables that would point git elsewhere.
pub fn run(cwd: &Path, args: &[&str], envs: &[(&str, &OsStr)]) -> Out {
    run_input(cwd, args, envs, None)
}

pub fn run_input(cwd: &Path, args: &[&str], envs: &[(&str, &OsStr)], input: Option<&[u8]>) -> Out {
    started(|| run_once(cwd, args, envs, input))
}

/// How often a git that another one is in the way of is run, 20 ms apart.
const TRIES: usize = 10;

/// What `run` gives, and again when git could not begin: once more when Windows did not start it, and
/// for a moment while another git is in its way. Git had changed nothing then, so nothing is done
/// twice.
fn started(mut run: impl FnMut() -> Out) -> Out {
    let mut out = run();
    if never_ran(out.code) {
        out = run();
    }
    for _ in 1..TRIES {
        if !met_another(&out) {
            break;
        }
        thread::sleep(Duration::from_millis(20));
        out = run();
    }
    out
}

/// Whether Windows ended the program before its first line: with many programs starting at once it
/// sometimes cannot set up the libraries of one.
fn never_ran(code: Option<i32>) -> bool {
    // STATUS_DLL_INIT_FAILED and STATUS_COMMITMENT_LIMIT
    const CODES: [u32; 2] = [0xC000_0142, 0xC000_012D];
    cfg!(windows) && code.is_some_and(|code| CODES.contains(&code.cast_unsigned()))
}

/// Whether git gave up because another git changed the repository while it read how things stand: the
/// folder of a worktree went, or on Windows `.git/config` was just being replaced. The end of a Run
/// does both, and so can the person.
///
/// Then these words are the last and only ones of this git itself, which ends with 128. A hook or a
/// filter of the project that calls a git with the same luck can have done its work before: git says
/// more after a filter and ends with 1 after a hook, and neither is run again.
fn met_another(out: &Out) -> bool {
    let mut lines = out.stderr.lines().filter(|line| !line.trim().is_empty());
    let last = lines.next_back().unwrap_or("");
    let is_its_end = last == "fatal: unknown error occurred while reading the configuration files"
        || (last.starts_with("fatal: Invalid path '") && last.contains("/worktrees/"));
    out.code == Some(128)
        && out.stdout.is_empty()
        && is_its_end
        && lines.all(|line| line.starts_with("warning: unable to access '"))
}

fn run_once(cwd: &Path, args: &[&str], envs: &[(&str, &OsStr)], input: Option<&[u8]>) -> Out {
    let Some(child) = start(cwd, args, envs, input) else {
        return Out {
            ok: false,
            code: None,
            stdout: Vec::new(),
            stderr: "git could not be started".to_owned(),
        };
    };
    match child.wait_with_output() {
        Ok(output) => Out {
            ok: output.status.success(),
            code: output.status.code(),
            stdout: output.stdout,
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        },
        Err(_) => Out {
            ok: false,
            code: None,
            stdout: Vec::new(),
            stderr: "git did not finish".to_owned(),
        },
    }
}

/// Starts `git <args>` with its output piped and `input` on its stdin.
fn start(
    cwd: &Path,
    args: &[&str],
    envs: &[(&str, &OsStr)],
    input: Option<&[u8]>,
) -> Option<Child> {
    let mut command = background::command("git");
    command
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .env("LANGUAGE", "C")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in envs {
        command.env(key, value);
    }
    let mut child = command.spawn().ok()?;
    if let Some(bytes) = input
        && let Some(mut stdin) = child.stdin.take()
    {
        let bytes = bytes.to_vec();
        // Written on its own thread, so a large input never waits for the output pipes.
        thread::spawn(move || {
            let _ = stdin.write_all(&bytes);
        });
    }
    Some(child)
}

/// The answer of git work on a scoped thread; a panic there is a failure of that work alone.
fn joined<T>(work: ScopedJoinHandle<'_, Result<T, String>>) -> Result<T, String> {
    work.join()
        .unwrap_or_else(|_| Err("git work ended unexpectedly.".to_owned()))
}

/// `git <args>` that must succeed; its stdout.
pub fn ok(cwd: &Path, what: &str, args: &[&str]) -> Result<Out, String> {
    let out = run(cwd, args, &[]);
    if out.ok {
        Ok(out)
    } else {
        Err(failure(what, &out))
    }
}

fn with_identity<'a>(args: &[&'a str]) -> Vec<&'a str> {
    let mut all: Vec<&str> = IDENTITY.to_vec();
    all.extend_from_slice(args);
    all
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn slashes(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// The commit `HEAD` names, or `None` in a repository without a commit.
pub fn head(repo: &Path) -> Option<String> {
    let out = run(repo, &["rev-parse", "--verify", "-q", "HEAD^{commit}"], &[]);
    let line = out.line();
    (out.ok && !line.is_empty()).then_some(line)
}

/// A fresh temporary index file below `tmp`.
fn temp_index(tmp: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(tmp)
        .map_err(|_| "LEMON could not create its temporary folder.".to_owned())?;
    Ok(tmp.join(format!("index-{}", uuid::Uuid::new_v4().simple())))
}

/// The tree of the main checkout as it is now (tracked changes, untracked files that `.gitignore`
/// does not exclude, and the files `also` whatever it says of them), built in a temporary index
/// (section 14.3).
fn capture_tree(repo: &Path, tmp: &Path, also: &[String]) -> Result<String, String> {
    tree_of(repo, tmp, "HEAD", |env| {
        let add = run(repo, &["add", "-A"], env);
        if !add.ok {
            return Err(failure("add", &add));
        }
        if !also.is_empty() {
            let args = ["update-index", "--add", "-z", "--stdin"];
            let add = run_input(repo, &args, env, Some(also.join("\0").as_bytes()));
            if !add.ok {
                return Err(failure("update-index", &add));
            }
        }
        Ok(())
    })
}

/// The tree of the commit `base` with each file of `changes` as it is after its change: a result
/// without the files of it that are not named (section 14.5).
pub fn tree_with(
    repo: &Path,
    tmp: &Path,
    base: &str,
    changes: &[FileChange],
) -> Result<String, String> {
    let none = "0".repeat(base.len());
    let entries: String = changes
        .iter()
        .map(|change| match &change.to {
            Some(to) => format!("{} {}\t{}\0", to.mode(), to.id, change.path),
            None => format!("0 {none}\t{}\0", change.path),
        })
        .collect();
    tree_of(repo, tmp, base, |env| {
        let args = ["update-index", "-z", "--index-info"];
        let set = run_input(repo, &args, env, Some(entries.as_bytes()));
        if !set.ok {
            return Err(failure("update-index", &set));
        }
        Ok(())
    })
}

/// The tree of a temporary index that begins as the one of `from` and that `change` changes.
fn tree_of(
    repo: &Path,
    tmp: &Path,
    from: &str,
    change: impl FnOnce(&[(&str, &OsStr)]) -> Result<(), String>,
) -> Result<String, String> {
    let index = temp_index(tmp)?;
    let env = [("GIT_INDEX_FILE", index.as_os_str())];
    let result = (|| {
        let read = run(repo, &["read-tree", from], &env);
        if !read.ok {
            return Err(failure("read-tree", &read));
        }
        change(&env)?;
        let tree = run(repo, &["write-tree"], &env);
        if !tree.ok {
            return Err(failure("write-tree", &tree));
        }
        Ok(tree.line())
    })();
    let _ = fs::remove_file(&index);
    let _ = fs::remove_file(index.with_extension("lock"));
    result
}

/// What the refs of the main checkout say: one process.
#[derive(Debug, Clone)]
pub struct Refs {
    pub head: String,
    /// The branch `HEAD` is on, `None` when it is detached.
    pub branch: Option<String>,
    /// The branches below `lemonade/`: those of Runs, of this host root and of others.
    pub taken: Vec<String>,
}

/// The main checkout as a new Run finds it (section 14.3).
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub refs: Refs,
    /// The tree of the folder as it is now, uncommitted and untracked files included.
    pub tree: String,
    /// Whether that tree differs from `HEAD`'s.
    pub dirty: bool,
    pub digest: String,
}

/// Why a folder gives no snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoSnapshot {
    NotARepository,
    NoCommit,
    /// git failed to capture the tree.
    Capture(String),
    /// git failed to read the state for the digest.
    Digest(String),
}

/// What the refs say, with the tree of `HEAD`.
fn read_refs(repo: &Path) -> Result<(Refs, String), NoSnapshot> {
    let out = run(
        repo,
        &[
            "rev-parse",
            "--is-inside-work-tree",
            "HEAD^{commit}",
            "HEAD^{tree}",
            "--abbrev-ref",
            "HEAD",
            "--branches=lemonade/*",
        ],
        &[],
    );
    if out.line() != "true" {
        return Err(NoSnapshot::NotARepository);
    }
    let text = out.text();
    let mut lines = text.lines().skip(1).map(str::trim);
    let (true, Some(head), Some(tree), Some(branch)) =
        (out.ok, lines.next(), lines.next(), lines.next())
    else {
        return Err(NoSnapshot::NoCommit);
    };
    let refs = Refs {
        head: head.to_owned(),
        branch: (branch != "HEAD").then(|| branch.to_owned()),
        taken: lines
            .map(|l| l.strip_prefix("heads/").unwrap_or(l).to_owned())
            .collect(),
    };
    Ok((refs, tree.to_owned()))
}

/// What can be said at once of a folder a Run is to start on: its commit and its branches, or that
/// there is no repository or no commit. One process.
pub fn refs(repo: &Path) -> Result<Refs, NoSnapshot> {
    read_refs(repo).map(|(refs, _)| refs)
}

/// Reads the main checkout for a new Run, in three rounds: what the refs say, the state for the
/// digest and the first step of the captured tree at once, then the other steps of the tree. The
/// files `also` are in the tree even where git ignores them.
pub fn snapshot(repo: &Path, tmp: &Path, also: &[String]) -> Result<Snapshot, NoSnapshot> {
    let (refs, tree, state) = thread::scope(|s| {
        let tree = s.spawn(|| capture_tree(repo, tmp, also));
        let state = s.spawn(|| checkout_state(repo));
        (read_refs(repo), joined(tree), joined(state))
    });
    let (refs, head_tree) = refs?;
    let tree = tree.map_err(NoSnapshot::Capture)?;
    let state = state.map_err(NoSnapshot::Digest)?;
    Ok(Snapshot {
        dirty: tree != head_tree,
        tree,
        digest: digest_of(&refs.head, &state, None),
        refs,
    })
}

/// A commit of `tree` (any expression that names one) on `parent`, with LEMON's identity.
pub fn commit_tree(repo: &Path, tree: &str, parent: &str, message: &str) -> Result<String, String> {
    let commit = run(
        repo,
        &with_identity(&["commit-tree", tree, "-p", parent, "-m", message]),
        &[],
    );
    if commit.ok {
        Ok(commit.line())
    } else {
        Err(failure("commit-tree", &commit))
    }
}

/// The untracked files of the main checkout that `.gitignore` does not exclude, in path order.
fn untracked(repo: &Path) -> Result<Vec<String>, String> {
    let out = ok(
        repo,
        "ls-files",
        &["ls-files", "-z", "--others", "--exclude-standard"],
    )?;
    let mut paths: Vec<String> = out
        .stdout
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect();
    paths.sort();
    Ok(paths)
}

/// The tracked files git was told not to look at that differ from `HEAD`, in path order.
fn unwatched(repo: &Path) -> Result<Vec<String>, String> {
    let paths = flagged(repo)?;
    if paths.is_empty() {
        return Ok(paths);
    }
    differing(repo, "HEAD", paths)
}

/// The tracked files git was told not to look at (`assume-unchanged`, `skip-worktree`), in path
/// order. One a sparse checkout leaves out is not in the folder and not in this list.
fn flagged(repo: &Path) -> Result<Vec<String>, String> {
    let out = ok(repo, "ls-files", &["ls-files", "-v", "-z"])?;
    let mut paths: Vec<String> = zero_ended(&out.stdout)
        .iter()
        .filter_map(|entry| {
            let (tag, path) = entry.split_once(' ')?;
            let skipped = tag == "S" || tag == "s";
            let flagged = skipped || tag.starts_with(|c: char| c.is_ascii_lowercase());
            let there = !skipped || fs::symlink_metadata(repo.join(path)).is_ok();
            (flagged && there).then(|| path.to_owned())
        })
        .collect();
    paths.sort();
    Ok(paths)
}

/// Those of `paths` that git ignores and does not track: one process.
pub fn ignored(repo: &Path, paths: &[&str]) -> Result<HashSet<String>, String> {
    if paths.is_empty() {
        return Ok(HashSet::new());
    }
    let args = ["check-ignore", "-z", "--stdin"];
    let out = run_input(repo, &args, &[], Some(paths.join("\0").as_bytes()));
    // It ends with 1 when none of them is ignored.
    if !out.ok && out.code != Some(1) {
        return Err(failure("check-ignore", &out));
    }
    Ok(zero_ended(&out.stdout).into_iter().collect())
}

/// Whether the main checkout's state (section 14.3) is another one than `digest` was made of, which
/// tells of the `kinds` of the files unless an older host made it. Its four processes run at the same
/// time.
pub fn moved(repo: &Path, digest: &str, kinds: bool) -> Result<bool, String> {
    thread::scope(|s| {
        let head = s.spawn(|| Ok(head(repo)));
        let state = checkout_state(repo);
        let head = joined(head)?.ok_or_else(|| "The workspace has no commit yet.".to_owned())?;
        Ok(digest != digest_of(&head, &state?, (!kinds).then_some(repo)))
    })
}

/// What git says of the main checkout: its `git status`, and how every file stands that it names and
/// every one it was told not to look at. While this stays the same, so does the digest. Two processes
/// at the same time, and no content is read here: the digest decides, this only says when it has to be
/// computed again.
pub fn look(repo: &Path) -> Result<String, String> {
    let status = [
        "status",
        "--porcelain=v2",
        "--branch",
        "--no-ahead-behind",
        "--untracked-files=all",
        "--no-renames",
        "-z",
    ];
    let (status, flagged) = thread::scope(|s| {
        let flagged = s.spawn(|| flagged(repo));
        (ok(repo, "status", &status), joined(flagged))
    });
    let mut hasher = Sha256::new();
    let mut add = |path: &str| {
        hasher.update(path);
        hasher.update(stands(&repo.join(path)));
        hasher.update(b"\n");
    };
    flagged?.iter().for_each(|path| add(path));
    for record in status?.stdout.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        hasher.update(record);
        // The fields before the path of a changed, an unmerged and an untracked file.
        let fields = match record[0] {
            b'1' => 8,
            b'u' => 10,
            b'?' => 1,
            _ => continue,
        };
        let path = record.splitn(fields + 1, |b| *b == b' ').nth(fields);
        let path = String::from_utf8_lossy(path.unwrap_or_default());
        hasher.update(stands(&repo.join(&*path)));
        hasher.update(b"\n");
    }
    Ok(hex::encode(hasher.finalize()))
}

/// How a file stands without a look into it: its kind, its rights, its size, its time and what else the
/// system knows of it, where a link leads, or why nobody can say (none is there, its folder cannot be
/// read).
pub fn stands(path: &Path) -> String {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) => return format!("\0{:?}", e.kind()),
    };
    let (kind, rights) = (meta.file_type(), meta.permissions());
    let target = kind.is_symlink().then(|| fs::read_link(path).ok());
    format!(
        "\0{kind:?} {rights:?} {} {:?} {} {target:?}",
        meta.len(),
        meta.modified().ok(),
        which(path, &meta)
    )
}

/// Which file it is and when anything of it last changed. A program sets the time of its content as it
/// likes, and another file has one of its own; it sets neither of these.
#[cfg(unix)]
fn which(_: &Path, meta: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!("{} {} {}", meta.ino(), meta.ctime(), meta.ctime_nsec())
}

#[cfg(windows)]
fn which(path: &Path, _: &fs::Metadata) -> String {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FileBasicInfo,
        GetFileInformationByHandle, GetFileInformationByHandleEx,
    };
    // As its metadata is read: the file and not where it leads, a folder too, and no other program is
    // kept from it.
    let file = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path);
    let file = match file {
        Ok(file) => file,
        Err(e) => return format!("{:?}", e.kind()),
    };
    let mut place = BY_HANDLE_FILE_INFORMATION::default();
    let mut times = FILE_BASIC_INFO::default();
    let size = size_of::<FILE_BASIC_INFO>() as u32;
    // SAFETY: file owns a live handle; both are writable output buffers, the second of the size given.
    unsafe {
        GetFileInformationByHandle(file.as_raw_handle(), &mut place);
        let to = (&raw mut times).cast();
        GetFileInformationByHandleEx(file.as_raw_handle(), FileBasicInfo, to, size);
    }
    format!(
        "{} {} {}",
        place.nFileIndexHigh, place.nFileIndexLow, times.ChangeTime
    )
}

/// What differs from `HEAD` in the main checkout: the diff of the tracked files, the untracked
/// files, and those of the files git was told not to look at.
struct CheckoutState {
    diff: Vec<u8>,
    untracked: Vec<Stands>,
    unwatched: Vec<Stands>,
}

/// A file of the checkout: its kind (`Blob::word`, `none` without a file) and the SHA-256 of its
/// bytes.
struct Stands {
    path: String,
    kind: &'static str,
    sha: String,
}

impl Stands {
    fn read(repo: &Path, path: String) -> Stands {
        let now = files::read(&repo.join(&path)).unwrap_or(Content::Missing);
        Stands {
            kind: now.word().unwrap_or("none"),
            sha: sha256_hex(now.bytes().unwrap_or_default()),
            path,
        }
    }
}

fn checkout_state(repo: &Path) -> Result<CheckoutState, String> {
    thread::scope(|s| {
        let diff = s.spawn(|| {
            ok(
                repo,
                "diff",
                &["diff", "--binary", "--no-ext-diff", "--no-color", "HEAD"],
            )
        });
        let unwatched = s.spawn(|| unwatched(repo));
        let read = |paths: Vec<String>| -> Vec<Stands> {
            let files = paths.into_iter();
            files.map(|path| Stands::read(repo, path)).collect()
        };
        let untracked = untracked(repo).map(read);
        Ok(CheckoutState {
            diff: joined(diff)?.stdout,
            untracked: untracked?,
            unwatched: read(joined(unwatched)?),
        })
    })
}

/// The digest of the main checkout's state (section 14.3): SHA-256 of `HEAD`'s commit ID, `\n`,
/// the bytes of `git diff --binary HEAD`, and in path order each untracked file's path, SHA-256 and
/// kind, and the same of each file git was told not to look at. With `older`, the folder, as a host
/// before kinds counted made it: the untracked files by the bytes a read of them gives.
fn digest_of(head: &str, state: &CheckoutState, older: Option<&Path>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(head.as_bytes());
    hasher.update(b"\n");
    hasher.update(&state.diff);
    let mut add = |file: &Stands, sha: &str, kind: &str| {
        for part in [&file.path, "\0", sha, kind, "\n"] {
            hasher.update(part.as_bytes());
        }
    };
    for file in &state.untracked {
        match (file.kind, older) {
            ("link", Some(repo)) => {
                let bytes = fs::read(repo.join(&file.path)).unwrap_or_default();
                add(file, &sha256_hex(&bytes), "");
            }
            ("file" | "none", _) | (_, Some(_)) => add(file, &file.sha, ""),
            (kind, None) => add(file, &file.sha, &format!("\0{kind}")),
        }
    }
    if older.is_none() {
        for file in &state.unwatched {
            add(file, &file.sha, &format!("\0unwatched {}", file.kind));
        }
    }
    hex::encode(hasher.finalize())
}

/// The digest of a checkout of `commit` in which nothing differs from it: the base of a Run that begins at
/// a branch (section 14.3).
pub fn digest_at(commit: &str) -> String {
    let same = CheckoutState {
        diff: Vec::new(),
        untracked: Vec::new(),
        unwatched: Vec::new(),
    };
    digest_of(commit, &same, None)
}

/// One side of a changed file: a blob and how a checkout writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blob {
    pub id: String,
    pub kind: BlobKind,
    /// A file that can be run (mode 100755).
    pub exec: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlobKind {
    /// A regular file: a checkout applies its filters and line endings.
    File,
    /// A symbolic link: its target, as it is.
    Link,
    /// A commit of a submodule: no content in this repository.
    Submodule,
}

impl Blob {
    /// The word for what a checkout has of it: `file`, `program` (a file that can be run), `link`
    /// or `submodule`.
    pub fn word(&self) -> &'static str {
        match self.kind {
            BlobKind::File if self.exec => "program",
            BlobKind::File => "file",
            BlobKind::Link => "link",
            BlobKind::Submodule => "submodule",
        }
    }

    fn mode(&self) -> &'static str {
        match self.word() {
            "program" => "100755",
            "link" => "120000",
            "submodule" => "160000",
            _ => "100644",
        }
    }
}

/// Gives `each` the raw content of every object `names` names (IDs, or expressions such as
/// `:1:path`), in order and one at a time, through one `git cat-file --batch`; `None` for a name
/// without a blob. No name may hold a line break.
pub fn read_objects(
    cwd: &Path,
    names: &[String],
    mut each: impl FnMut(usize, Option<Vec<u8>>),
) -> Result<(), String> {
    read_named(cwd, names, |index, object| {
        each(
            index,
            object.and_then(|(kind, bytes)| (kind == "blob").then_some(bytes)),
        );
    })
}

/// As `read_objects`, for objects of every kind, each with its kind.
fn read_named(
    cwd: &Path,
    names: &[String],
    mut each: impl FnMut(usize, Option<(String, Vec<u8>)>),
) -> Result<(), String> {
    if names.is_empty() {
        return Ok(());
    }
    let input = format!("{}\n", names.join("\n"));
    let cut = || "git cat-file ended early.".to_owned();
    let mut child = start(cwd, &["cat-file", "--batch"], &[], Some(input.as_bytes()))
        .ok_or_else(|| "git could not be started".to_owned())?;
    // Read away on its own, so that a warning never blocks git.
    if let Some(mut errors) = child.stderr.take() {
        thread::spawn(move || std::io::copy(&mut errors, &mut std::io::sink()));
    }
    let mut out = BufReader::new(child.stdout.take().ok_or_else(cut)?);
    let mut read = || -> Result<(), String> {
        for index in 0..names.len() {
            let mut header = Vec::new();
            if out.read_until(b'\n', &mut header).map_err(|_| cut())? == 0 {
                return Err(cut());
            }
            // `<id> <type> <size>`, else `<name> missing`.
            let header = String::from_utf8_lossy(&header).into_owned();
            let parts: Vec<&str> = header.split_whitespace().collect();
            let found = match parts[..] {
                [_, kind, size] => size.parse::<usize>().ok().map(|size| (kind, size)),
                _ => None,
            };
            let Some((kind, size)) = found else {
                each(index, None);
                continue;
            };
            let mut bytes = vec![0; size];
            out.read_exact(&mut bytes).map_err(|_| cut())?;
            out.read_exact(&mut [0]).map_err(|_| cut())?;
            each(index, Some((kind.to_owned(), bytes)));
        }
        Ok(())
    };
    let result = read();
    drop(out);
    let _ = child.wait();
    result
}

/// The raw content of `path` in each of `commits`, `None` where it has no such file: one process. No
/// answer at all when git lacks one of the commits.
pub fn contents_at(repo: &Path, commits: &[&str], path: &str) -> Option<Vec<Option<Vec<u8>>>> {
    if path.contains(['\n', '\r']) {
        return None;
    }
    // The commit beside its file: a file git cannot find in a commit it has is not there.
    let names: Vec<String> = commits
        .iter()
        .flat_map(|c| [format!("{c}^{{commit}}"), format!("{c}:{path}")])
        .collect();
    let mut known = vec![false; commits.len()];
    let mut found: Vec<Option<Vec<u8>>> = vec![None; commits.len()];
    let read = read_named(repo, &names, |n, object| match (n % 2, object) {
        (0, Some(_)) => known[n / 2] = true,
        (1, Some((kind, bytes))) if kind == "blob" => found[n / 2] = Some(bytes),
        _ => {}
    });
    if let Err(e) = read {
        eprintln!("LEMON host: Runs: {e}");
        return None;
    }
    known.iter().all(|k| *k).then_some(found)
}

/// The SHA-256 of each blob's raw content; `None` for one git cannot give.
pub fn hash_blobs(repo: &Path, blobs: &[Option<&Blob>]) -> Result<Vec<Option<String>>, String> {
    let mut hashes = vec![None; blobs.len()];
    let (wanted, names): (Vec<usize>, Vec<String>) = blobs
        .iter()
        .enumerate()
        .filter_map(|(i, b)| b.map(|b| (i, b)))
        .filter(|(_, b)| b.kind != BlobKind::Submodule)
        .map(|(i, b)| (i, b.id.clone()))
        .unzip();
    read_objects(repo, &names, |n, bytes| {
        hashes[wanted[n]] = bytes.as_deref().map(sha256_hex);
    })?;
    Ok(hashes)
}

/// A path `git cat-file --batch` reads as it is after the ID on its line.
fn plain_path(path: &str) -> bool {
    !path.contains(['\n', '\r']) && !path.starts_with([' ', '\t'])
}

/// The bytes each file of `files` (`(blob, path)`) has once checked out in `repo`: its filters and
/// line endings applied, or its raw content where git cannot apply them. `None` for a file git
/// cannot give. One process for all files, a second for those that need their raw content.
pub fn checkout_files(repo: &Path, files: &[(Option<&Blob>, &str)]) -> Vec<Option<Vec<u8>>> {
    let mut found: Vec<Option<Vec<u8>>> = vec![None; files.len()];
    let filtered: Vec<(usize, &str, &str)> = files
        .iter()
        .enumerate()
        .filter_map(|(i, (blob, path))| {
            blob.filter(|b| b.kind == BlobKind::File)
                .map(|b| (i, b.id.as_str(), *path))
        })
        .collect();
    let (plain, odd): (Vec<_>, Vec<_>) = filtered.into_iter().partition(|f| plain_path(f.2));
    let alone = |(i, id, path): &(usize, &str, &str), found: &mut Vec<Option<Vec<u8>>>| {
        let out = run(
            repo,
            &["cat-file", "--filters", &format!("--path={path}"), id],
            &[],
        );
        if out.ok {
            found[*i] = Some(out.stdout);
        }
    };
    match filter_together(repo, &plain) {
        Some(all) => {
            for ((i, _, _), bytes) in plain.iter().zip(all) {
                found[*i] = Some(bytes);
            }
        }
        None => plain.iter().for_each(|f| alone(f, &mut found)),
    }
    odd.iter().for_each(|f| alone(f, &mut found));
    let (left, names): (Vec<usize>, Vec<String>) = files
        .iter()
        .enumerate()
        .filter(|(i, _)| found[*i].is_none())
        .filter_map(|(i, (blob, _))| blob.map(|b| (i, b)))
        .filter(|(_, b)| b.kind != BlobKind::Submodule)
        .map(|(i, b)| (i, b.id.clone()))
        .unzip();
    let read = read_objects(repo, &names, |n, bytes| found[left[n]] = bytes);
    if let Err(e) = read {
        eprintln!("LEMON host: Runs: {e}");
    }
    found
}

/// The checked-out bytes of `files` (`(_, ID, path)`) through one `git cat-file --batch --filters`.
/// git writes the size of the raw content there, not of what follows, so each object is announced
/// by a mark no file holds, and the answer counts only when every object is there.
fn filter_together(repo: &Path, files: &[(usize, &str, &str)]) -> Option<Vec<Vec<u8>>> {
    if files.is_empty() {
        return Some(Vec::new());
    }
    let mark = format!("lemon-{}", uuid::Uuid::new_v4().simple());
    let input: String = files
        .iter()
        .map(|(_, id, path)| format!("{id} {path}\n"))
        .collect();
    let out = run_input(
        repo,
        &["cat-file", &format!("--batch={mark}"), "--filters"],
        &[],
        Some(input.as_bytes()),
    );
    if !out.ok {
        return None;
    }
    split_marked(&out.stdout, format!("{mark}\n").as_bytes(), files.len())
}

/// The `count` contents of `bytes`, each `mark`, the content and a line break.
fn split_marked(bytes: &[u8], mark: &[u8], count: usize) -> Option<Vec<Vec<u8>>> {
    let mut starts = Vec::new();
    let mut at = 0;
    while at + mark.len() <= bytes.len() {
        if bytes[at] == mark[0] && bytes[at..].starts_with(mark) {
            starts.push(at);
            at += mark.len();
        } else {
            at += 1;
        }
    }
    if starts.len() != count || starts.first() != Some(&0) {
        return None;
    }
    starts
        .iter()
        .enumerate()
        .map(|(n, start)| {
            let end = starts.get(n + 1).copied().unwrap_or(bytes.len());
            bytes[start + mark.len()..end]
                .strip_suffix(b"\n")
                .map(<[u8]>::to_vec)
        })
        .collect()
}

/// The paths of the main checkout that differ from `base_commit`, at most `limit`, in path order:
/// read only, nothing is written to the repository. A fixed number of processes, however many files
/// changed.
pub fn changed_since_base(
    repo: &Path,
    base_head: &str,
    base_commit: &str,
    limit: usize,
) -> Vec<String> {
    let names = |from: &str, to: Option<&str>| -> Vec<String> {
        let mut args = vec!["diff", "-z", "--name-only", "--no-renames", from];
        args.extend(to);
        let out = run(repo, &args, &[]);
        if out.ok {
            zero_ended(&out.stdout)
        } else {
            Vec::new()
        }
    };
    let mut candidates: Vec<String> = thread::scope(|s| {
        let work = [
            s.spawn(|| Ok(names("HEAD", None))),
            s.spawn(|| Ok(names(base_head, Some(base_commit)))),
            // Empty while `HEAD` is still the Run's.
            s.spawn(|| Ok(names(base_head, Some("HEAD")))),
            s.spawn(|| untracked(repo)),
            s.spawn(|| unwatched(repo)),
        ];
        work.into_iter()
            .flat_map(|w| joined(w).unwrap_or_default())
            .collect()
    });
    candidates.sort();
    candidates.dedup();
    let all = candidates.clone();
    let mut changed = differing(repo, base_commit, candidates).unwrap_or_else(|e| {
        eprintln!("LEMON host: Runs: {e}");
        all
    });
    changed.truncate(limit);
    changed
}

/// Those of `paths` whose file in the checkout is another one than `commit` has.
fn differing(repo: &Path, commit: &str, paths: Vec<String>) -> Result<Vec<String>, String> {
    let (blobs, now) = thread::scope(|s| {
        let blobs = s.spawn(|| blobs_of(repo, commit));
        let now: Vec<Content> = paths
            .iter()
            .map(|path| files::read(&repo.join(path)).unwrap_or(Content::Missing))
            .collect();
        (joined(blobs), now)
    });
    let blobs = blobs?;
    let looks: Vec<Look<'_>> = paths
        .iter()
        .zip(&now)
        .map(|(path, now)| Look {
            path,
            now,
            versions: [Some(blobs.get(path)), None],
        })
        .collect();
    let unlike = unlike(repo, &looks)?;
    let differ = paths.into_iter().zip(unlike).filter(|(_, unlike)| *unlike);
    Ok(differ.map(|(path, _)| path).collect())
}

/// A path of the checkout with what stands there, and the versions it may hold; `Some(None)` is a
/// version without the file.
pub struct Look<'a> {
    pub path: &'a str,
    pub now: &'a Content,
    pub versions: [Option<Option<&'a Blob>>; 2],
}

impl<'a> Look<'a> {
    fn blobs(&self) -> impl Iterator<Item = &'a Blob> + use<'a> {
        self.versions.into_iter().flatten().flatten()
    }

    fn may_miss(&self) -> bool {
        self.versions.contains(&Some(None))
    }
}

/// For each path whether it holds none of its versions, by the kind, the right to run and the bytes:
/// those git would store of it, or the raw ones of the version. At most three processes.
pub fn unlike(repo: &Path, looks: &[Look<'_>]) -> Result<Vec<bool>, String> {
    let mut unlike: Vec<bool> = looks
        .iter()
        .map(|look| *look.now != Content::Missing || !look.may_miss())
        .collect();
    let there = || (0..looks.len()).filter(|i| *looks[*i].now != Content::Missing);
    // Which versions have the bytes, then whether the right to run is theirs as well.
    let mut same: Vec<Vec<&Blob>> = vec![Vec::new(); looks.len()];
    let kind_fits = |now: &Content, blob: &Blob| match blob.kind {
        BlobKind::File => now.is().like(Is::File),
        BlobKind::Link => now.is().like(Is::Link),
        BlobKind::Submodule => false,
    };
    let regular: Vec<usize> = there()
        .filter(|i| looks[*i].now.is() == Is::File && looks[*i].blobs().next().is_some())
        .collect();
    let paths: Vec<&str> = regular.iter().map(|i| looks[*i].path).collect();
    for (i, id) in regular.iter().zip(hash_files(repo, &paths)) {
        let blobs = looks[*i].blobs();
        same[*i].extend(blobs.filter(|b| b.kind == BlobKind::File && Some(&b.id) == id.as_ref()));
    }
    let raw: Vec<(usize, &Blob)> = there()
        .filter(|i| same[*i].is_empty())
        .flat_map(|i| {
            let blobs = looks[i].blobs().filter(move |b| kind_fits(looks[i].now, b));
            blobs.map(move |b| (i, b))
        })
        .collect();
    let blobs: Vec<Option<&Blob>> = raw.iter().map(|(_, blob)| Some(*blob)).collect();
    for ((i, blob), sha) in raw.iter().zip(hash_blobs(repo, &blobs)?) {
        if sha.is_some() && sha == looks[*i].now.bytes().map(sha256_hex) {
            same[*i].push(blob);
        }
    }
    let mut runs_differ = Vec::new();
    for (i, blobs) in same
        .iter()
        .enumerate()
        .filter(|(_, blobs)| !blobs.is_empty())
    {
        let runs = looks[i].now.runs();
        if blobs.iter().any(|b| runs.is_none_or(|runs| runs == b.exec)) {
            unlike[i] = false;
        } else {
            runs_differ.push(i);
        }
    }
    if !runs_differ.is_empty() && !keeps_modes(repo) {
        for i in runs_differ {
            unlike[i] = false;
        }
    }
    Ok(unlike)
}

/// Whether the right to run of a file in the checkout means something to git (`core.fileMode`): on
/// some disks every file has it.
fn keeps_modes(repo: &Path) -> bool {
    let args = ["config", "--type=bool", "core.fileMode"];
    run(repo, &args, &[]).line() != "false"
}

/// Whether a link of a commit is a link in the checkout (`core.symlinks`).
#[cfg(unix)]
pub fn keeps_links(_repo: &Path) -> bool {
    true
}

/// Git of Windows makes links only where it was told that the system does.
#[cfg(windows)]
pub fn keeps_links(repo: &Path) -> bool {
    let args = ["config", "--type=bool", "core.symlinks"];
    run(repo, &args, &[]).line() == "true"
}

/// The entries of a `-z` list.
fn zero_ended(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect()
}

/// Every file of `commit`, by path.
fn blobs_of(repo: &Path, commit: &str) -> Result<HashMap<String, Blob>, String> {
    let out = ok(
        repo,
        "ls-tree",
        &["ls-tree", "-r", "-z", "--full-tree", commit],
    )?;
    Ok(zero_ended(&out.stdout)
        .iter()
        .filter_map(|entry| listed(entry))
        .collect())
}

/// An entry of `ls-tree -z`: `<mode> <type> <id>\t<path>`.
fn listed(entry: &str) -> Option<(String, Blob)> {
    let (meta, path) = entry.split_once('\t')?;
    let mut fields = meta.split(' ');
    let (mode, _, id) = (fields.next()?, fields.next()?, fields.next()?);
    Some((path.to_owned(), blob_of(mode, id)?))
}

/// The object ID each file of the checkout would have now; `None` for one git cannot read.
fn hash_files(repo: &Path, paths: &[&str]) -> Vec<Option<String>> {
    if paths.is_empty() {
        return Vec::new();
    }
    let input: String = paths.iter().map(|p| format!("{}\n", quoted(p))).collect();
    let out = run_input(
        repo,
        &["hash-object", "--stdin-paths"],
        &[],
        Some(input.as_bytes()),
    );
    let ids: Vec<String> = out.text().lines().map(|l| l.trim().to_owned()).collect();
    if out.ok && ids.len() == paths.len() {
        return ids.into_iter().map(Some).collect();
    }
    // A file went or cannot be read, and git stopped there: each on its own.
    paths
        .iter()
        .map(|path| {
            let out = run(repo, &["hash-object", "--", path], &[]);
            out.ok.then(|| out.line())
        })
        .collect()
}

/// A path as a line of `--stdin-paths`: in C quotes when git would read it as something else.
fn quoted(path: &str) -> String {
    if !path.starts_with('"') && !path.contains(['\n', '\r']) {
        return path.to_owned();
    }
    let mut text = String::from("\"");
    for c in path.chars() {
        match c {
            '"' => text.push_str("\\\""),
            '\\' => text.push_str("\\\\"),
            '\n' => text.push_str("\\n"),
            '\r' => text.push_str("\\r"),
            other => text.push(other),
        }
    }
    text.push('"');
    text
}

/// How often a git process that met a worktree in the making is asked again, each time after twice
/// the wait: about 2.5 s in all.
const MEETINGS: u32 = 7;

/// Runs a git process that reads the admin files of every worktree of the repository: one that
/// adds or removes a worktree or deletes a branch. Such a process ends without its work when
/// another one is just making or removing a worktree, as those of the agents side by side are
/// ("failed to read .git/worktrees/a1/commondir"). That says nothing about this one, so it is
/// asked again.
fn among_worktrees(repo: &Path, args: &[&str]) -> Out {
    let mut wait = Duration::from_millis(20);
    for _ in 0..MEETINGS {
        let out = run(repo, args, &[]);
        if out.ok || !(out.stderr.contains("failed to read") && out.stderr.contains("commondir")) {
            return out;
        }
        thread::sleep(wait);
        wait *= 2;
    }
    run(repo, args, &[])
}

/// `git worktree add -b <branch> <dir> <commit>` (section 14.3): the worktree with its branch in one
/// process. `commit` is the base of this Run alone. A branch of that name that already exists (of
/// another LEMON root on the same repository) gets a suffix; what an interrupted try of this Run
/// left goes first. Returns the branch made; after a failure neither the worktree nor the branch
/// is left.
pub fn add_worktree(
    repo: &Path,
    dir: &Path,
    commit: &str,
    branch: &str,
    suffix: &str,
) -> Result<String, String> {
    clear_folder(repo, dir)?;
    let target = slashes(dir);
    let names = [branch.to_owned(), format!("{branch}-{suffix}")];
    let mut last = String::new();
    for name in &names {
        let args = ["worktree", "add", "-q", "-b", name, &target, commit];
        let mut out = among_worktrees(repo, &args);
        if !out.ok && out.stderr.contains("a branch named") {
            let at = run(
                repo,
                &["rev-parse", "-q", "--verify", &format!("refs/heads/{name}")],
                &[],
            );
            if at.line() != commit {
                last = failure("worktree add", &out);
                continue;
            }
            // Made for this worktree by a try that ended before the worktree was there.
            remove_worktrees(repo, &[], &[name], None);
            out = among_worktrees(repo, &args);
        }
        if out.ok {
            return Ok(name.clone());
        }
        remove_worktrees(repo, &[dir], &[name], None);
        return Err(failure("worktree add", &out));
    }
    Err(last)
}

/// `git worktree add --detach <dir> <commit>`: the merge worktree (section 14.4), in place of the
/// one of an earlier merge.
pub fn add_detached(repo: &Path, dir: &Path, commit: &str) -> Result<(), String> {
    clear_folder(repo, dir)?;
    let out = among_worktrees(
        repo,
        &["worktree", "add", "--detach", "-q", &slashes(dir), commit],
    );
    if out.ok {
        Ok(())
    } else {
        remove_worktrees(repo, &[dir], &[], None);
        Err(failure("worktree add", &out))
    }
}

/// Makes room for a worktree: its parent folder, and nothing at `dir`.
fn clear_folder(repo: &Path, dir: &Path) -> Result<(), String> {
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "LEMON could not create the worktree folder.".to_owned())?;
    }
    if dir.exists() {
        // Only the branch this very worktree has checked out is known to be the Run's own.
        let own = checked_out(dir);
        let own: Vec<&str> = own.iter().map(String::as_str).collect();
        remove_worktrees(repo, &[dir], &own, None);
    }
    Ok(())
}

/// The admin folder of a linked worktree, as its `.git` file names it.
fn admin_dir(dir: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(dir.join(".git")).ok()?;
    Some(dir.join(text.strip_prefix("gitdir:")?.trim()))
}

/// The branch a linked worktree has checked out.
fn checked_out(dir: &Path) -> Option<String> {
    let head = fs::read_to_string(admin_dir(dir)?.join("HEAD")).ok()?;
    Some(head.trim().strip_prefix("ref: refs/heads/")?.to_owned())
}

/// The commit a merge in progress in a linked worktree is merging, `None` without one.
pub fn merging(dir: &Path) -> Option<String> {
    let head = fs::read_to_string(admin_dir(dir)?.join("MERGE_HEAD")).ok()?;
    head.lines().next().map(|l| l.trim().to_owned())
}

/// Removes the worktrees `dirs` with their admin files, then `branches`, and the detached worktree
/// `last` at the end: when none of them is listed any more, the branches are gone as well. One
/// process per worktree that is there, one for what git still lists of deleted folders and one for
/// the branches.
pub fn remove_worktrees(repo: &Path, dirs: &[&Path], branches: &[&str], last: Option<&Path>) {
    // Whether git's own removal was enough.
    let remove = |dir: &Path| {
        // git for Windows goes through a junction and empties the folder it leads to, such as the
        // packages of the project that an agent linked into its copy. Only the link goes here, and
        // git, which then finds no folder, takes the worktree off its list.
        #[cfg(windows)]
        if fs::remove_dir_all(dir).is_err() && dir.exists() {
            return false;
        }
        // Twice: also one that git had locked while it was still making it.
        let args = ["worktree", "remove", "--force", "--force", &slashes(dir)];
        let removed = among_worktrees(repo, &args).ok;
        if dir.exists() {
            let _ = fs::remove_dir_all(dir);
        }
        removed
    };
    for dir in dirs.iter().filter(|dir| dir.exists()) {
        remove(dir);
    }
    let _ = run(repo, &["worktree", "prune"], &[]);
    if !branches.is_empty() {
        let mut args = vec!["branch", "-D", "-q"];
        args.extend(branches);
        let _ = among_worktrees(repo, &args);
    }
    if last.is_some_and(|dir| dir.exists() && !remove(dir)) {
        let _ = run(repo, &["worktree", "prune"], &[]);
    }
}

/// `git add -A` and, when anything is staged, `git commit -m <message>` with LEMON's identity.
pub fn commit_all(dir: &Path, message: &str) -> Result<(), String> {
    let add = run(dir, &["add", "-A"], &[]);
    if !add.ok {
        return Err(failure("add", &add));
    }
    let commit = run(
        dir,
        &with_identity(&["commit", "-q", "--no-verify", "-m", message]),
        &[],
    );
    // git also ends with 1 when there is nothing to commit; anything staged was refused.
    if !commit.ok && (commit.code != Some(1) || !run(dir, &["diff", "--cached", "--quiet"], &[]).ok)
    {
        return Err(failure("commit", &commit));
    }
    Ok(())
}

/// The commit a worktree is at and the files it changes against `base`, read at the same time.
pub fn head_and_changes(dir: &Path, base: &str) -> Result<(String, Vec<FileChange>), String> {
    thread::scope(|s| {
        let head = s.spawn(|| Ok(head(dir)));
        let files = diff_files(dir, base, "HEAD");
        let head = joined(head)?.ok_or_else(|| "The worktree has no commit.".to_owned())?;
        Ok((head, files?))
    })
}

/// One file of a diff between two commits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChange {
    pub path: String,
    /// `added`, `modified` or `deleted`.
    pub status: &'static str,
    pub added: i64,
    pub removed: i64,
    /// The file before and after; `None` on the side without it.
    pub from: Option<Blob>,
    pub to: Option<Blob>,
}

impl FileChange {
    /// What the file is in the result (`Blob::word`), `None` for a deleted one.
    pub fn kind(&self) -> Option<&'static str> {
        self.to.as_ref().map(Blob::word)
    }

    /// Whether the content stayed what it was.
    pub fn is_same(&self) -> bool {
        match (&self.from, &self.to) {
            (Some(from), Some(to)) => from.id == to.id,
            _ => false,
        }
    }

    /// What it is in the result and what it was in the base.
    pub fn kinds(&self) -> Kinds {
        let was = self.from.as_ref().map(Blob::word);
        Kinds {
            kind: self.kind().map(str::to_owned),
            was: was.filter(|_| was != self.kind()).map(str::to_owned),
        }
    }
}

/// The files `to` changes against `from`, in path order (no rename detection): one process.
pub fn diff_files(repo: &Path, from: &str, to: &str) -> Result<Vec<FileChange>, String> {
    let out = ok(
        repo,
        "diff",
        &[
            "diff",
            "-z",
            "--raw",
            "--numstat",
            "--no-abbrev",
            "--no-renames",
            from,
            to,
        ],
    )?;
    Ok(parse_changes(&out.stdout))
}

/// `:<mode> <mode> <id> <id> <status>`, `<path>` of each file, then `<added>\t<removed>\t<path>`
/// of each, every one ended by a zero byte.
fn parse_changes(bytes: &[u8]) -> Vec<FileChange> {
    let mut files: Vec<FileChange> = Vec::new();
    let mut lines: HashMap<String, (i64, i64)> = HashMap::new();
    let entries = zero_ended(bytes);
    let mut entries = entries.iter();
    while let Some(entry) = entries.next() {
        if let Some(raw) = entry.strip_prefix(':') {
            let fields: Vec<&str> = raw.split(' ').collect();
            let ([from_mode, to_mode, from, to, status], Some(path)) =
                (&fields[..], entries.next())
            else {
                continue;
            };
            files.push(FileChange {
                path: path.clone(),
                status: match status.chars().next() {
                    Some('A') => "added",
                    Some('D') => "deleted",
                    _ => "modified",
                },
                added: 0,
                removed: 0,
                from: blob_of(from_mode, from),
                to: blob_of(to_mode, to),
            });
        } else {
            let mut fields = entry.splitn(3, '\t');
            // `-` for a binary file.
            let mut count = || {
                fields
                    .next()
                    .and_then(|n| n.parse::<i64>().ok())
                    .unwrap_or(0)
            };
            let counts = (count(), count());
            if let Some(path) = fields.next() {
                lines.insert(path.to_owned(), counts);
            }
        }
    }
    for file in &mut files {
        (file.added, file.removed) = lines.get(&file.path).copied().unwrap_or_default();
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files
}

fn blob_of(mode: &str, id: &str) -> Option<Blob> {
    let kind = match mode {
        "000000" => return None,
        "120000" => BlobKind::Link,
        "160000" => BlobKind::Submodule,
        _ => BlobKind::File,
    };
    Some(Blob {
        id: id.to_owned(),
        kind,
        exec: mode == "100755",
    })
}

/// The unified diff of `path` between two commits, at most `max` characters.
pub fn diff_text(repo: &Path, from: &str, to: &str, path: &str, max: usize) -> String {
    let out = run(
        repo,
        &["diff", "--no-color", "--no-ext-diff", from, to, "--", path],
        &[],
    );
    out.text().chars().take(max).collect()
}

/// How merging one branch into the merge worktree went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Merged {
    Clean,
    /// The paths left unmerged.
    Conflict(Vec<String>),
}

/// `git merge --no-ff --no-edit <branch>` in the merge worktree (section 14.4).
pub fn merge_branch(dir: &Path, branch: &str) -> Result<Merged, String> {
    let out = run(
        dir,
        &with_identity(&["merge", "--no-ff", "--no-edit", "--no-verify", "-q", branch]),
        &[],
    );
    if out.ok {
        return Ok(Merged::Clean);
    }
    let left = conflicts(dir)?;
    if left.is_empty() {
        return Err(failure("merge", &out));
    }
    Ok(Merged::Conflict(left))
}

/// The paths in conflict as a person knows them. Where one side has a link and the other a file, git
/// puts the file beside the link, under a name of its own (`conf~lemon_run-1-b`): that one is no
/// path of the project.
pub fn conflicts(dir: &Path) -> Result<Vec<String>, String> {
    let mut paths = unmerged(dir)?;
    let beside: Vec<String> = paths
        .iter()
        .flat_map(|p| put_beside(dir, p, &paths))
        .collect();
    paths.retain(|path| !beside.contains(path));
    Ok(paths)
}

/// Those of the unmerged `paths` that are git's own names for the other side of `path`: no side has
/// a file there.
fn put_beside(dir: &Path, path: &str, paths: &[String]) -> Vec<String> {
    let named = format!("{path}~");
    let sides = ["HEAD", "MERGE_HEAD"];
    let own = |p: &&String| {
        p.starts_with(&named) && !sides.iter().any(|side| file_in(dir, side, p).is_some())
    };
    paths.iter().filter(own).cloned().collect()
}

/// The file `path` of `commit`.
fn file_in(dir: &Path, commit: &str, path: &str) -> Option<Blob> {
    let args = [
        "--literal-pathspecs",
        "ls-tree",
        "-z",
        "--full-tree",
        commit,
        "--",
        path,
    ];
    let out = run(dir, &args, &[]);
    let (_, blob) = zero_ended(&out.stdout)
        .iter()
        .find_map(|entry| listed(entry))?;
    Some(blob)
}

/// The bytes `path` has once the last commit is checked out, `None` when it has no such file.
pub fn last_committed(repo: &Path, path: &str) -> Option<Vec<u8>> {
    let blob = file_in(repo, "HEAD", path)?;
    checkout_files(repo, &[(Some(&blob), path)]).pop().flatten()
}

/// The paths of the worktree's index that are unmerged. A list git could not make is an error: taken
/// for an empty one, a conflict would count as settled.
pub fn unmerged(dir: &Path) -> Result<Vec<String>, String> {
    let out = run(dir, &["diff", "-z", "--name-only", "--diff-filter=U"], &[]);
    if !out.ok {
        return Err(failure("diff", &out));
    }
    let mut paths: Vec<String> = out
        .stdout
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect();
    paths.sort();
    paths.dedup();
    Ok(paths)
}

/// Whether `line` is a conflict marker of `sign`, with a label or without.
fn marks(line: &str, sign: &str) -> bool {
    line.strip_prefix(sign)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
}

/// How many lines of a text are `=======`: the middle marker of a conflict, and also the line under
/// a heading in many documents.
pub fn rules(text: &str) -> usize {
    text.lines().filter(|line| *line == "=======").count()
}

/// Whether a text holds a conflict marker line. `own` lines of `=======` are text of the file
/// itself (`rules` less one for each conflict), so only one more than those is a marker.
pub fn has_markers(text: &str, own: usize) -> bool {
    text.lines()
        .any(|line| marks(line, "<<<<<<<") || marks(line, ">>>>>>>"))
        || rules(text) > own
}

/// One conflict of a file: its 1-based lines, markers included, and what each side has there.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Hunk {
    pub lines: [i64; 2],
    pub ours: Vec<String>,
    pub theirs: Vec<String>,
}

/// Every conflict of a file with markers, in order.
pub fn hunks(text: &str) -> Vec<Hunk> {
    enum At {
        Outside,
        Ours,
        Base,
        Theirs,
    }
    let mut found = Vec::new();
    let mut hunk = Hunk::default();
    let mut at = At::Outside;
    for (i, line) in text.lines().enumerate() {
        let n = i64::try_from(i + 1).unwrap_or(i64::MAX);
        match at {
            At::Outside if marks(line, "<<<<<<<") => {
                hunk = Hunk {
                    lines: [n, n],
                    ..Hunk::default()
                };
                at = At::Ours;
            }
            At::Outside => {}
            // The base in between, with the conflict style diff3.
            At::Ours if marks(line, "|||||||") => at = At::Base,
            At::Ours | At::Base if line == "=======" => at = At::Theirs,
            At::Ours => hunk.ours.push(line.to_owned()),
            At::Base => {}
            At::Theirs if marks(line, ">>>>>>>") => {
                hunk.lines[1] = n;
                found.push(std::mem::take(&mut hunk));
                at = At::Outside;
            }
            At::Theirs => hunk.theirs.push(line.to_owned()),
        }
    }
    found
}

/// The versions of an unmerged path: its base, ours and theirs; `None` for a side without the
/// file. A path staged by a choice that was never recorded (the host ended in between) is made
/// unmerged again first, from what git keeps of it.
pub fn versions(dir: &Path, path: &str) -> Result<[Option<Blob>; 3], String> {
    let mut found = staged(dir, path)?;
    if found.iter().all(Option::is_none) {
        ok(
            dir,
            "checkout -m",
            &["--literal-pathspecs", "checkout", "-m", "--", path],
        )?;
        found = staged(dir, path)?;
        if found.iter().all(Option::is_none) {
            return Err("the file has no conflict in the merge worktree".to_owned());
        }
    }
    // Of a file and a link at one path git keeps only one there (`conflicts`).
    for (side, commit) in [(1, "HEAD"), (2, "MERGE_HEAD")] {
        if found[side].is_none() {
            found[side] = file_in(dir, commit, path);
        }
    }
    Ok(found)
}

/// Where the links at an unmerged path lead, ours and theirs; `None` for a side with no link.
pub fn link_targets(dir: &Path, path: &str) -> Result<[Option<String>; 2], String> {
    let [_, ours, theirs] = versions(dir, path)?;
    let links = [ours, theirs].map(|side| side.filter(|blob| blob.kind == BlobKind::Link));
    let mut sides = Vec::new();
    let mut names = Vec::new();
    for (side, link) in links.iter().enumerate() {
        if let Some(link) = link {
            sides.push(side);
            names.push(link.id.clone());
        }
    }
    let mut targets = [None, None];
    read_objects(dir, &names, |index, bytes| {
        targets[sides[index]] = bytes.map(|b| String::from_utf8_lossy(&b).into_owned());
    })?;
    Ok(targets)
}

/// The stages 1 to 3 the index has of `path`.
fn staged(dir: &Path, path: &str) -> Result<[Option<Blob>; 3], String> {
    let args = ["--literal-pathspecs", "ls-files", "-u", "-z", "--", path];
    let out = ok(dir, "ls-files", &args)?;
    let mut found = [None, None, None];
    for entry in zero_ended(&out.stdout) {
        // `<mode> <id> <stage>\t<path>`
        let Some((meta, _)) = entry.split_once('\t').filter(|(_, p)| *p == path) else {
            continue;
        };
        let fields: Vec<&str> = meta.split(' ').collect();
        if let [mode, id, stage] = fields[..]
            && let Some(side) = stage.parse::<usize>().ok().and_then(|n| n.checked_sub(1))
            && let Some(place) = found.get_mut(side)
        {
            *place = blob_of(mode, id);
        }
    }
    Ok(found)
}

/// Resolves the conflicting hunks of `path` in favor of one side (`ours`: the tree merged so far;
/// else the branch being merged) and stages the file. The hunks that merged cleanly stay, as does a
/// right to run that only one side changed. A link, a binary file and one the other side deleted
/// are taken as a whole. A fixed number of processes.
pub fn resolve_side(dir: &Path, tmp: &Path, path: &str, ours: bool) -> Result<(), String> {
    let found = versions(dir, path)?;
    let [base, mine, theirs] = &found;
    let chosen = if ours { mine } else { theirs };
    match (chosen, mine, theirs) {
        // The chosen side deleted the file.
        (None, _, _) => {
            let out = run(dir, &["rm", "-q", "--cached", "--", path], &[]);
            let _ = fs::remove_file(dir.join(path));
            if !out.ok {
                return Err(failure("rm", &out));
            }
        }
        (Some(side), Some(mine), Some(theirs))
            if mine.kind == BlobKind::File && theirs.kind == BlobKind::File =>
        {
            let base = base.as_ref().filter(|b| b.kind == BlobKind::File);
            let exec = match base {
                Some(base) if base.exec == mine.exec => theirs.exec,
                Some(base) if base.exec == theirs.exec => mine.exec,
                _ => side.exec,
            };
            match merged_text(dir, tmp, [Some(mine), base, Some(theirs)], ours)? {
                Some(text) => stage_text(dir, path, &text, exec)?,
                None => {
                    let whole = Blob {
                        exec,
                        ..side.clone()
                    };
                    take(dir, path, &whole)?;
                }
            }
        }
        (Some(side), _, _) => take(dir, path, side)?,
    }
    clear_beside(dir, &[path])
}

/// Makes `blob` the file at `path`, in the index and in the worktree, whatever stands there: a link
/// there is replaced, never written through.
fn take(dir: &Path, path: &str, blob: &Blob) -> Result<(), String> {
    let info = format!("{},{},{path}", blob.mode(), blob.id);
    let args = ["update-index", "--add", "--replace", "--cacheinfo", &info];
    ok(dir, "update-index", &args)?;
    ok(dir, "checkout-index", &["checkout-index", "-f", "--", path])?;
    Ok(())
}

/// `git merge-file` of ours, the base and theirs with every conflict in favor of one side; `None` for a
/// binary file, which it does not merge.
fn merged_text(
    dir: &Path,
    tmp: &Path,
    sides: [Option<&Blob>; 3],
    ours: bool,
) -> Result<Option<Vec<u8>>, String> {
    let ids: Vec<String> = sides.iter().flatten().map(|b| b.id.clone()).collect();
    let mut read: Vec<Option<Vec<u8>>> = vec![None; ids.len()];
    read_objects(dir, &ids, |n, bytes| read[n] = bytes)?;
    let mut read = read.into_iter();
    let mut texts: Vec<Vec<u8>> = Vec::new();
    for side in sides {
        texts.push(match side {
            Some(_) => read
                .next()
                .flatten()
                .ok_or_else(|| "git has no content of a side".to_owned())?,
            None => Vec::new(),
        });
    }
    let unusable = |_| "LEMON could not use its temporary folder.".to_owned();
    fs::create_dir_all(tmp).map_err(unusable)?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let paths = ["ours", "base", "theirs"].map(|side| tmp.join(format!("{side}-{id}")));
    for (target, bytes) in paths.iter().zip(&texts) {
        fs::write(target, bytes).map_err(unusable)?;
    }
    let favor = if ours { "--ours" } else { "--theirs" };
    let [a, b, c] = [0, 1, 2].map(|n| slashes(&paths[n]));
    let out = run(dir, &["merge-file", "-p", favor, &a, &b, &c], &[]);
    for p in &paths {
        let _ = fs::remove_file(p);
    }
    let binary = |bytes: &Vec<u8>| bytes.iter().take(8000).any(|b| *b == 0);
    if out.ok {
        Ok(Some(out.stdout))
    } else if texts.iter().any(binary) {
        Ok(None)
    } else {
        Err(failure("merge-file", &out))
    }
}

/// Writes the merged text of `path` and stages it as a file that can be run, or as one that cannot.
fn stage_text(dir: &Path, path: &str, text: &[u8], exec: bool) -> Result<(), String> {
    let failed = |_| "LEMON could not write the merged file.".to_owned();
    let file = dir.join(path);
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::remove_file(&file);
    fs::write(&file, text).map_err(failed)?;
    files::set_runs(&file, exec).map_err(failed)?;
    let mode = if exec { "--chmod=+x" } else { "--chmod=-x" };
    ok(
        dir,
        "add",
        &["--literal-pathspecs", "add", mode, "--", path],
    )?;
    Ok(())
}

/// Takes git's own copies of the other side (`conflicts`) away, once `paths` are settled.
fn clear_beside(dir: &Path, paths: &[&str]) -> Result<(), String> {
    let left = unmerged(dir)?;
    for path in paths {
        for name in put_beside(dir, path, &left) {
            ok(dir, "rm", &["rm", "-q", "--cached", "--", &name])?;
            let _ = fs::remove_file(dir.join(name));
        }
    }
    Ok(())
}

pub fn add_path(dir: &Path, path: &str) -> Result<(), String> {
    add_paths(dir, &[path])
}

/// Stages files of a worktree whose conflicts were settled there.
pub fn add_paths(dir: &Path, paths: &[&str]) -> Result<(), String> {
    let mut args = vec!["--literal-pathspecs", "add", "--"];
    args.extend(paths);
    ok(dir, "add", &args)?;
    clear_beside(dir, paths)
}

/// Concludes a merge whose conflicts are all staged. Returns the merge commit.
pub fn conclude_merge(dir: &Path) -> Result<String, String> {
    let out = run(
        dir,
        &with_identity(&["commit", "-q", "--no-edit", "--no-verify"]),
        &[],
    );
    if !out.ok {
        return Err(failure("commit", &out));
    }
    head(dir).ok_or_else(|| "The merge has no commit.".to_owned())
}

/// `git cherry-pick <commit>` onto the worktree's branch with LEMON's identity. A pick that does
/// not apply is aborted and reported as `Ok(false)`. With `renames` a change of a file follows it to
/// another name in the worktree.
pub fn cherry_pick(dir: &Path, commit: &str, renames: bool) -> Result<bool, String> {
    let mut args = vec!["cherry-pick", "--allow-empty", "--keep-redundant-commits"];
    if !renames {
        args.push("-Xno-renames");
    }
    args.push(commit);
    let out = run(dir, &with_identity(&args), &[]);
    if out.ok {
        return Ok(true);
    }
    let left = unmerged(dir);
    let _ = run(dir, &["cherry-pick", "--abort"], &[]);
    if !left?.is_empty() {
        Ok(false)
    } else {
        Err(failure("cherry-pick", &out))
    }
}

/// The checkout that `folder` lies in, when it lies in one.
#[cfg(test)]
fn checkout_above(folder: &Path) -> Option<&Path> {
    folder.ancestors().find(|above| {
        let git = above.join(".git");
        // The one of a worktree is a file. An empty folder of that name is no repository.
        git.is_file() || git.join("HEAD").is_file()
    })
}

/// A temporary folder for a test that makes a repository. Git would take a checkout above it for the
/// project, and the test would write into that one.
#[cfg(test)]
pub(super) fn tests_folder() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    if let Some(checkout) = checkout_above(dir.path()) {
        panic!(
            "the temporary folder {} lies in the checkout {}: set TMP (TMPDIR) to a folder outside",
            dir.path().display(),
            checkout.display()
        );
    }
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_git_that_met_another_one_runs_again_and_every_other_failure_stands() {
        let said = |stderr: &str| Out {
            ok: stderr.is_empty(),
            code: Some(if stderr.is_empty() { 0 } else { 128 }),
            stdout: Vec::new(),
            stderr: stderr.to_owned(),
        };
        let mut met = vec![
            "fatal: Invalid path '/tmp/shop/.git/worktrees/a': No such file or directory\n",
            "warning: unable to access '.git/config': Permission denied\n\
             fatal: unknown error occurred while reading the configuration files\n",
        ];
        let last = met[0];
        assert!(started(|| said(met.pop().unwrap_or_default())).ok);
        assert!(met.is_empty(), "{met:?}");

        let times = |stderr: &str| {
            let mut runs = 0;
            let out = started(|| {
                runs += 1;
                said(stderr)
            });
            assert_eq!(out.stderr, stderr);
            runs
        };
        assert_eq!(times("fatal: a branch named 'a' already exists"), 1);
        assert_eq!(times(last), TRIES);
        // A filter of the project called that git, and this one goes on to say what it made of it.
        let filter = "fatal: unknown error occurred while reading the configuration files\n\
                      error: external filter 'count' failed 128\n\
                      fatal: one.txt: clean filter 'count' failed";
        assert_eq!(times(filter), 1);
    }

    /// What a hook of the project did cannot be taken back, so its commit is tried once, whatever its
    /// own git said.
    #[test]
    fn a_hook_that_fails_runs_once() {
        let dir = tests_folder();
        let repo = dir.path().join("repo");
        fs::create_dir(&repo).unwrap();
        assert!(run(&repo, &["init", "-q", "-b", "main"], &[]).ok);
        let hook = repo.join(".git/hooks/prepare-commit-msg");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        let count = slashes(&repo.join(".git/count"));
        let words = "fatal: unknown error occurred while reading the configuration files";
        fs::write(
            &hook,
            format!("#!/bin/sh\necho once >> '{count}'\necho '{words}' >&2\nexit 128\n"),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::write(repo.join("one.txt"), "one\n").unwrap();
        let refused = commit_all(&repo, "one").unwrap_err();
        assert!(refused.contains("reading the configuration"), "{refused}");
        assert_eq!(fs::read_to_string(&count).unwrap(), "once\n");
    }

    #[test]
    fn a_checkout_above_the_folder_of_a_test_is_seen() {
        let dir = tests_folder();
        let inside = dir.path().join("target/tmp");
        fs::create_dir_all(&inside).unwrap();
        let git = dir.path().join(".git");
        fs::create_dir_all(git.join("objects")).unwrap();
        assert_eq!(checkout_above(&inside), None);
        fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        assert_eq!(checkout_above(&inside), Some(dir.path()));
        // A worktree has a file there.
        fs::remove_dir_all(&git).unwrap();
        fs::write(&git, "gitdir: x\n").unwrap();
        assert_eq!(checkout_above(&inside), Some(dir.path()));
    }

    #[test]
    fn a_git_that_windows_could_not_start_is_started_once_more_and_no_other() {
        let runs = |codes: &[u32]| {
            let mut left = codes.iter();
            let mut count = 0;
            let out = started(|| {
                count += 1;
                let code = left.next().unwrap().cast_signed();
                Out {
                    ok: code == 0,
                    code: Some(code),
                    stdout: Vec::new(),
                    stderr: String::new(),
                }
            });
            (count, out.code.unwrap().cast_unsigned())
        };
        let again = if cfg!(windows) { 2 } else { 1 };
        for never_ran in [0xC000_0142, 0xC000_012D] {
            assert_eq!(runs(&[never_ran, 0]).0, again);
            // Once more, not until it works.
            assert_eq!(runs(&[never_ran, never_ran, 0]), (again, never_ran));
        }
        // Git answered, was ended, or broke down in the middle of its work.
        for ran in [0, 1, 128, 0xC000_0005] {
            assert_eq!(runs(&[ran, 0]), (1, ran));
        }
    }

    /// Where git keeps links and the system makes none, as Windows without the right to: a copy and a
    /// merge fail with the name of the link, and nobody takes the missing link for a removed one. A
    /// target that is too long for the system stands in for the missing right.
    #[test]
    fn a_link_that_cannot_be_made_ends_a_copy_and_a_merge_with_its_name() {
        let dir = tests_folder();
        let repo = dir.path().join("repo");
        fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| ok(&repo, args[0], &with_identity(args)).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "core.symlinks", "true"]);
        git(&["commit", "-q", "--allow-empty", "-m", "one"]);
        let long = vec![b'x'; 40_000];
        let blob = run_input(&repo, &["hash-object", "-w", "--stdin"], &[], Some(&long)).line();
        git(&["checkout", "-q", "-b", "other"]);
        let entry = format!("120000,{blob},docs/link");
        git(&["update-index", "--add", "--cacheinfo", &entry]);
        git(&["commit", "-q", "-m", "two"]);
        let copy = dir.path().join("copy");
        let said = add_detached(&repo, &copy, "other").unwrap_err();
        assert!(said.contains("docs/link"), "{said}");
        assert!(!copy.exists());

        add_detached(&repo, &copy, "main").unwrap();
        let said = merge_branch(&copy, "other").map(|_| ()).unwrap_err();
        assert!(said.contains("docs/link"), "{said}");
        assert_eq!(head(&copy), Some(git(&["rev-parse", "main"]).line()));
    }

    // RN36
    #[test]
    fn a_failure_without_a_word_says_the_exit_code() {
        let out = |code, stderr: &str| Out {
            ok: false,
            code,
            stdout: Vec::new(),
            stderr: stderr.to_owned(),
        };
        let said = |code, stderr| failure("merge", &out(code, stderr));
        assert_eq!(
            said(Some(2), "\nfatal: no\nmore"),
            "git merge failed: fatal: no"
        );
        assert_eq!(
            said(Some(128), " \n"),
            "git merge failed with exit code 128."
        );
        assert_eq!(said(None, ""), "git merge failed.");
    }

    #[test]
    fn a_list_of_conflicts_that_git_could_not_make_is_no_empty_one() {
        let nowhere = tempfile::tempdir().unwrap();
        let said = unmerged(nowhere.path()).unwrap_err();
        assert!(said.starts_with("git diff failed"), "{said}");
        assert!(conflicts(nowhere.path()).is_err());
    }

    #[test]
    fn a_file_with_another_content_never_stands_as_before() {
        let dir = tempfile::tempdir().unwrap();
        let (path, other) = (dir.path().join("a.txt"), dir.path().join("b.txt"));
        let time = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        // As a write within one tick of the file system leaves it: as long as before, at the same time.
        let write = |path: &Path, text: &str| {
            fs::write(path, text).unwrap();
            let file = fs::OpenOptions::new().write(true).open(path).unwrap();
            file.set_modified(time).unwrap();
        };
        write(&path, "one\n");
        let first = stands(&path);
        assert_eq!(stands(&path), first, "it stands still");
        write(&path, "two\n");
        let second = stands(&path);
        assert_ne!(second, first, "written again");
        write(&other, "six\n");
        fs::rename(&other, &path).unwrap();
        assert_ne!(stands(&path), second, "another file under its name");
    }

    // An agent that needs the packages of the project links them into its copy.
    #[cfg(windows)]
    #[test]
    fn what_a_junction_in_a_copy_leads_to_stays_when_the_copy_goes() {
        let dir = tests_folder();
        let (repo, copy) = (dir.path().join("repo"), dir.path().join("copy"));
        let packages = repo.join("node_modules");
        fs::create_dir_all(packages.join("deep")).unwrap();
        fs::write(packages.join("deep").join("index.js"), "kept").unwrap();
        for args in [
            &["init", "-q"][..],
            &with_identity(&["commit", "-q", "--allow-empty", "-m", "one"]),
        ] {
            assert!(run(&repo, args, &[]).ok);
        }
        let copies = || run(&repo, &["worktree", "list"], &[]).stdout.len();
        let alone = copies();
        for locked in [false, true] {
            add_detached(&repo, &copy, "HEAD").unwrap();
            assert!(copies() > alone);
            let linked = background::command("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(copy.join("node_modules"))
                .arg(&packages)
                .output()
                .unwrap();
            assert!(linked.status.success());
            assert!(copy.join("node_modules/deep/index.js").exists());
            if locked {
                assert!(run(&repo, &["worktree", "lock", &slashes(&copy)], &[]).ok);
            }
            remove_worktrees(&repo, &[&copy], &[], None);
            assert!(!copy.exists());
            assert_eq!(copies(), alone, "git lists it no more");
            assert!(packages.join("deep/index.js").exists());
        }
    }

    // RN36. git makes no links on Windows: a checkout has files with the target as their text.
    #[cfg(unix)]
    #[test]
    fn a_link_that_leads_elsewhere_never_stands_as_before() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("link");
        let lead = |to: &str| {
            let _ = fs::remove_file(&link);
            std::os::unix::fs::symlink(to, &link).unwrap();
            let touch = std::process::Command::new("touch")
                .args(["-h", "-t", "202001010000"])
                .arg(&link)
                .status();
            assert!(touch.unwrap().success());
            stands(&link)
        };
        assert_ne!(lead("a.txt"), lead("b.txt"));
    }

    #[test]
    fn a_diff_of_one_process_gives_the_files_with_their_lines_and_blobs() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let none = "0".repeat(40);
        let text = format!(
            ":100644 100755 {a} {b} M\0z.txt\0:000000 120000 {none} {b} A\0:odd name\0\
             :160000 000000 {a} {none} D\0sub\0\
             3\t1\tz.txt\0-\t-\t:odd name\00\t1\tsub\0"
        );
        let files = parse_changes(text.as_bytes());
        let paths: Vec<_> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, [":odd name", "sub", "z.txt"]);
        assert_eq!((files[0].status, files[0].added), ("added", 0));
        assert_eq!(files[0].from, None);
        assert_eq!(files[0].to.as_ref().unwrap().kind, BlobKind::Link);
        assert_eq!((files[1].status, files[1].removed), ("deleted", 1));
        assert_eq!(files[1].from.as_ref().unwrap().kind, BlobKind::Submodule);
        assert_eq!((files[2].added, files[2].removed), (3, 1));
        assert_eq!(files[2].to.as_ref().unwrap().id, b);
        assert!(files[2].to.as_ref().unwrap().exec);
        assert!(!files[2].from.as_ref().unwrap().exec);
    }

    #[test]
    fn a_look_differs_whenever_the_digest_does() {
        let dir = tests_folder();
        let repo = dir.path();
        let git = |args: &[&str]| {
            let out = run(repo, &with_identity(args), &[]);
            assert!(out.ok, "git {args:?}: {}", out.stderr);
        };
        let write = |path: &str, text: &str| fs::write(repo.join(path), text).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "core.autocrlf", "false"]);
        write("a.txt", "one\n");
        write("with space.txt", "one\n");
        write(".gitignore", "ignored\n");
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "files"]);
        let digest = || digest_of(&head(repo).unwrap(), &checkout_state(repo).unwrap(), None);
        let both = || (look(repo).unwrap(), digest());
        let mut last = both();
        assert_eq!(both(), last, "nothing changed");
        write("ignored", "not of the folder's state\n");
        assert_eq!(both(), last, "an ignored file");
        type Step<'a> = (&'a str, &'a dyn Fn());
        let steps: [Step<'_>; 10] = [
            ("a tracked file", &|| write("a.txt", "two\n")),
            ("the same file, as long as before", &|| {
                write("a.txt", "six\n")
            }),
            ("a path with a space", &|| write("with space.txt", "two\n")),
            ("the same path again", &|| write("with space.txt", "six\n")),
            ("a new file", &|| write("new \u{d55c}.txt", "one\n")),
            ("the new file again", &|| write("new \u{d55c}.txt", "two\n")),
            ("a deleted file", &|| {
                fs::remove_file(repo.join("a.txt")).unwrap()
            }),
            ("a commit of all of it", &|| {
                git(&["add", "-A"]);
                git(&["commit", "-q", "-m", "all"]);
            }),
            ("a commit that changes no file", &|| {
                git(&["commit", "-q", "--allow-empty", "-m", "none"]);
            }),
            ("a file git was told not to look at", &|| {
                git(&["update-index", "--assume-unchanged", "with space.txt"]);
                write("with space.txt", "for me alone\n");
            }),
        ];
        for (what, step) in steps {
            step();
            let now = both();
            assert_ne!(now.1, last.1, "{what}: the digest");
            assert_ne!(now.0, last.0, "{what}: the look");
            assert_eq!(both(), now, "{what}: it stands still again");
            last = now;
        }
    }

    #[test]
    fn marked_contents_are_told_apart_whatever_they_hold() {
        let split = |bytes: &[u8], count| split_marked(bytes, b"M1\n", count);
        assert_eq!(
            split(b"M1\none\n\nM1\n\nM1\n\0M1 x\n", 3),
            Some(vec![b"one\n".to_vec(), Vec::new(), b"\0M1 x".to_vec()])
        );
        assert_eq!(split(b"M1\none\n", 2), None, "one is missing");
        assert_eq!(
            split(b"x missing\nM1\none\n", 1),
            None,
            "a file git has not"
        );
    }

    /// A worktree another process is just making: git read its admin files before they were whole.
    fn half_made(repo: &Path) -> PathBuf {
        let admin = repo.join(".git/worktrees/half");
        fs::create_dir_all(&admin).unwrap();
        fs::write(admin.join("gitdir"), "/nowhere/half/.git\n").unwrap();
        fs::write(admin.join("HEAD"), "ref: refs/heads/none\n").unwrap();
        fs::write(admin.join("locked"), "initializing\n").unwrap();
        fs::write(admin.join("commondir"), "").unwrap();
        admin
    }

    /// A Run an older host started is not told of a change because the digest tells more by now: links and
    /// the right to run, which no checkout on Windows has.
    #[cfg(unix)]
    #[test]
    fn a_digest_of_an_older_host_is_compared_as_that_host_made_it() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let dir = tests_folder();
        let repo = dir.path();
        assert!(run(repo, &["init", "-q", "-b", "main"], &[]).ok);
        let first = with_identity(&["commit", "-q", "--allow-empty", "-m", "one"]);
        assert!(run(repo, &first, &[]).ok);
        let tool = repo.join("tool");
        let set = |mode| fs::set_permissions(&tool, fs::Permissions::from_mode(mode)).unwrap();
        fs::write(&tool, "one\n").unwrap();
        set(0o755);
        symlink("tool", repo.join("link")).unwrap();
        let sha = sha256_hex(b"one\n");
        let head = head(repo).unwrap();
        let older = format!("{head}\nlink\0{sha}\ntool\0{sha}\n");
        let older = sha256_hex(older.as_bytes());
        assert!(!moved(repo, &older, false).unwrap());
        assert!(moved(repo, &older, true).unwrap());
        let newer = digest_of(&head, &checkout_state(repo).unwrap(), None);
        assert!(!moved(repo, &newer, true).unwrap());
        set(0o644);
        assert!(moved(repo, &newer, true).unwrap());
        assert!(!moved(repo, &older, false).unwrap());
    }

    #[test]
    fn a_worktree_in_the_making_stops_no_other_one() {
        let dir = tests_folder();
        let repo = dir.path().join("repo");
        fs::create_dir(&repo).unwrap();
        assert!(run(&repo, &["init", "-q", "-b", "main"], &[]).ok);
        let first = with_identity(&["commit", "-q", "--allow-empty", "-m", "one"]);
        assert!(run(&repo, &first, &[]).ok);
        let commit = head(&repo).unwrap();
        let tree = dir.path().join("a");
        // Whole again after a moment, as the worktree of the agent beside it is.
        let meets = |act: &dyn Fn()| {
            let admin = half_made(&repo);
            assert!(
                !run(&repo, &["worktree", "list"], &[]).ok,
                "git stops there"
            );
            thread::scope(|s| {
                s.spawn(|| {
                    thread::sleep(Duration::from_millis(150));
                    fs::write(admin.join("commondir"), "../..\n").unwrap();
                });
                act();
            });
        };
        meets(&|| {
            let branch = add_worktree(&repo, &tree, &commit, "lemonade/run-1-a", "x").unwrap();
            assert_eq!(
                branch, "lemonade/run-1-a",
                "the branch of the first try is taken over"
            );
        });
        assert_eq!(head(&tree).unwrap(), commit);
        meets(&|| add_detached(&repo, &dir.path().join("merge"), &commit).unwrap());
        meets(&|| remove_worktrees(&repo, &[&tree], &["lemonade/run-1-a"], None));
        assert!(!tree.exists());
        let branch = ["rev-parse", "-q", "--verify", "refs/heads/lemonade/run-1-a"];
        assert!(!run(&repo, &branch, &[]).ok, "its branch is gone too");
    }

    #[test]
    fn a_path_git_would_unquote_is_quoted() {
        assert_eq!(quoted("a b\\c.txt"), "a b\\c.txt");
        assert_eq!(quoted("a\nb"), "\"a\\nb\"");
        assert_eq!(quoted("\"x\\"), "\"\\\"x\\\\\"");
    }

    #[test]
    fn conflict_markers_are_found_with_their_lines() {
        let text = "a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> lemonade/run-1-b\nd\n";
        assert!(has_markers(text, 0));
        assert_eq!(
            hunks(text),
            [Hunk {
                lines: [2, 6],
                ours: vec!["b".to_owned()],
                theirs: vec!["c".to_owned()],
            }]
        );
        assert!(!has_markers("a\n== not a marker\n", 0));
        assert_eq!(hunks("plain\n"), []);
    }

    #[test]
    fn every_conflict_of_a_file_is_found_without_the_base_between_the_sides() {
        let text = "Title\n=======\n<<<<<<< HEAD\na\n||||||| base\nold\n=======\nb\n>>>>>>> x\n\
                    mid\n<<<<<<< HEAD\n=======\nc\nd\n>>>>>>> x\n";
        let found = hunks(text);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].lines, [3, 9]);
        assert_eq!(
            (&found[0].ours[..], &found[0].theirs[..]),
            (&["a".to_owned()][..], &["b".to_owned()][..])
        );
        assert_eq!(
            (found[1].lines, found[1].ours.len(), found[1].theirs.len()),
            ([11, 15], 0, 2)
        );
        // The line under the heading is the file's own.
        assert_eq!(rules(text) - found.len(), 1);
    }

    #[test]
    fn a_line_under_a_heading_is_no_conflict_marker() {
        let own = "Title\n=======\ntext\n";
        assert!(!has_markers(own, 1));
        assert!(has_markers("Title\n=======\none\n=======\ntwo\n", 1));
        assert!(has_markers("Title\n=======\n<<<<<<< HEAD\ntext\n", 1));
        assert!(!has_markers("<<<<<<<<<< not a marker\n", 0));
    }
}
