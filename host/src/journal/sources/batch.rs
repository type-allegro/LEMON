//! `git show HEAD:<path>` through one long-lived `git cat-file --batch` per git directory. Starting
//! a process costs 100 ms and more on Windows, and every edit of a driven session asks for its
//! file at `HEAD` while the journal waits (docs/extension.md section 5.3).
//!
//! The git directory of a tree is found once, by `git -C <tree> rev-parse --absolute-git-dir`, so
//! the checks of git's own discovery (`safe.directory`) apply as they do to `git -C <tree> show`.
//! Its process starts on first use and answers `HEAD:<path>` per request. `missing` is an answer:
//! cat-file resolves `HEAD` and the path again for every request, so it sees every commit made
//! after it started. When the process dies, cannot start, does not answer within 3 s or answers
//! anything else, it is started again once, and then the call falls back to a `git show` of its
//! own, so no answer is lost. A process runs in the host's own folder, never in the tree, and
//! ends after `IDLE` without a request (Windows would not let `git gc` or a person delete files
//! it holds), when the host ends (on Windows a job object ends it with the host), and is never
//! shared between git directories.
//!
//! For every `HEAD:<path>` git reads `HEAD`, its commit and each folder of the path again, 8 ms a
//! file on Windows. Who asks for many files of one moment does it through `Head`: it lists a
//! folder once, and asks for its files by their object names.
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, LazyLock, Mutex, MutexGuard, Once, PoisonError, mpsc},
    thread,
    time::{Duration, Instant},
};

/// How long one answer may take.
const WAIT: Duration = Duration::from_secs(3);
/// A process with no request for this long ends.
const IDLE: Duration = Duration::from_secs(2);
/// How often idle processes are looked for.
const REAP_EVERY: Duration = Duration::from_millis(250);
/// A tree that is not in a git repository is asked again after this long.
const NO_REPOSITORY_AGAIN: Duration = Duration::from_secs(10);
/// A larger file is no answer, as for `git show` (its reader stops there).
const MAX_BYTES: u64 = 64 * 1024 * 1024;

/// What one request answered.
enum Answer {
    /// The file's bytes at `HEAD`.
    Blob(Vec<u8>),
    /// `HEAD` has no such path, or the file is larger than `MAX_BYTES`.
    Nothing,
    /// A folder: its entries as git stores them, and the bytes of an object name in them.
    Folder(Vec<u8>, usize),
    /// `HEAD` has something else at the path: `git show` answers that its own way.
    Other,
}

/// The file at `HEAD` of `tree`. `once` is the per-call `git show`, for every case the batch
/// process cannot answer.
pub(super) fn show(
    tree: &Path,
    path: &str,
    once: fn(&Path, &str) -> Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    // A request is one line.
    if path.contains(['\n', '\r']) {
        return once(tree, path);
    }
    match request(tree, &format!("HEAD:{path}")) {
        Some(Answer::Blob(bytes)) => Some(bytes),
        Some(Answer::Nothing) => None,
        Some(Answer::Folder(..) | Answer::Other) | None => once(tree, path),
    }
}

/// The bytes of the file git holds under the object name `name`.
pub(super) fn object(tree: &Path, name: &str) -> Option<Vec<u8>> {
    match request(tree, name) {
        Some(Answer::Blob(bytes)) => Some(bytes),
        Some(Answer::Nothing) => None,
        _ => super::git_output(tree, &["cat-file", "blob", name]),
    }
}

/// The files of one tree at `HEAD`, for one look at many of them: a folder is listed when a second
/// file of it is asked for, and the files after that by the object names it gave. A commit made
/// meanwhile does not change what a listed folder had.
pub(in crate::journal) struct Head<'a> {
    tree: &'a Path,
    once: fn(&Path, &str) -> Option<Vec<u8>>,
    folders: HashMap<String, Folder>,
}

enum Folder {
    /// One of its files was asked for, by its path.
    Asked,
    /// The object name of each file it has; `None` for what is no file.
    Listed(HashMap<Vec<u8>, Option<String>>),
    /// It cannot be listed: each file is asked for by its path.
    Unlisted,
}

impl<'a> Head<'a> {
    pub(in crate::journal) fn of(tree: &'a Path, once: fn(&Path, &str) -> Option<Vec<u8>>) -> Self {
        Self {
            tree,
            once,
            folders: HashMap::new(),
        }
    }

    /// The file at `HEAD`, as `show` gives it.
    pub(in crate::journal) fn file(&mut self, path: &str) -> Option<Vec<u8>> {
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        match self.folders.get(folder) {
            None => {
                self.folders.insert(folder.to_owned(), Folder::Asked);
            }
            Some(Folder::Asked) => {
                let listed = self.list(folder);
                self.folders.insert(folder.to_owned(), listed);
            }
            Some(_) => {}
        }
        if let Some(Folder::Listed(files)) = self.folders.get(folder) {
            match files.get(name.as_bytes()) {
                None => return None,
                Some(Some(object)) => match request(self.tree, object) {
                    Some(Answer::Blob(bytes)) => return Some(bytes),
                    Some(Answer::Nothing) => return None,
                    _ => {}
                },
                Some(None) => {}
            }
        }
        show(self.tree, path, self.once)
    }

    fn list(&self, folder: &str) -> Folder {
        if folder.contains(['\n', '\r']) {
            return Folder::Unlisted;
        }
        match request(self.tree, &format!("HEAD:{folder}")) {
            Some(Answer::Folder(bytes, name)) => {
                entries(&bytes, name).map_or(Folder::Unlisted, Folder::Listed)
            }
            // `HEAD` has no such folder, so no file in it.
            Some(Answer::Nothing) => Folder::Listed(HashMap::new()),
            _ => Folder::Unlisted,
        }
    }
}

/// The entries of a stored folder: `<mode> <name>`, a NUL and the object name in `size` bytes,
/// one after the other.
fn entries(mut bytes: &[u8], size: usize) -> Option<HashMap<Vec<u8>, Option<String>>> {
    let mut found = HashMap::new();
    while !bytes.is_empty() {
        let space = bytes.iter().position(|b| *b == b' ')?;
        let end = bytes.iter().position(|b| *b == 0)?;
        let name = bytes.get(space + 1..end)?;
        let object = bytes.get(end + 1..end + 1 + size)?;
        let is_folder = &bytes[..space] == b"40000";
        found.insert(name.to_vec(), (!is_folder).then(|| hex::encode(object)));
        bytes = &bytes[end + 1 + size..];
    }
    Some(found)
}

/// What the process of `tree` answers to one line; `None` when `tree` is in no repository, or when
/// the process does not answer.
fn request(tree: &Path, line: &str) -> Option<Answer> {
    let entry = entry_of(tree)?;
    let mut guard = lock(&entry);
    guard.used = Instant::now();
    for _ in 0..2 {
        if guard.process.is_none() {
            let Some(process) = Process::start(&guard.dir) else {
                break;
            };
            guard.process = Some(process);
            guard.spawns += 1;
        }
        let wait = guard.wait;
        let answer = guard.process.as_mut().and_then(|p| p.ask(line, wait));
        if answer.is_some() {
            return answer;
        }
        // Dead, silent or garbled: start it again, once.
        guard.process = None;
    }
    drop(guard);
    // The git directory may have moved: the next call finds it again.
    lock(&REGISTRY).trees.remove(tree);
    None
}

/// The process of one git directory.
struct Entry {
    dir: PathBuf,
    process: Option<Process>,
    used: Instant,
    /// How long the process may go without a request: `IDLE`.
    idle: Duration,
    /// How long one answer may take: `WAIT`.
    wait: Duration,
    /// How many processes were started for this directory.
    spawns: usize,
}

/// Where a tree's git directory is.
enum Located {
    Dir(PathBuf),
    /// Not in a git repository when last asked.
    Nowhere(Instant),
}

#[derive(Default)]
struct Registry {
    trees: HashMap<PathBuf, Located>,
    dirs: HashMap<PathBuf, Arc<Mutex<Entry>>>,
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The entry of the git directory of `tree`, or `None` when `tree` is in no git repository.
fn entry_of(tree: &Path) -> Option<Arc<Mutex<Entry>>> {
    let known = match lock(&REGISTRY).trees.get(tree) {
        Some(Located::Dir(dir)) => Some(dir.clone()),
        Some(Located::Nowhere(at)) if at.elapsed() < NO_REPOSITORY_AGAIN => return None,
        _ => None,
    };
    // Found outside the lock: other trees are not held while git starts.
    let dir = match known {
        Some(dir) => dir,
        None => {
            let found = git_dir(tree);
            let located = match &found {
                Some(dir) => Located::Dir(dir.clone()),
                None => Located::Nowhere(Instant::now()),
            };
            lock(&REGISTRY).trees.insert(tree.to_path_buf(), located);
            found?
        }
    };
    start_reaper();
    let mut registry = lock(&REGISTRY);
    let entry = registry.dirs.entry(dir.clone()).or_insert_with(|| {
        Arc::new(Mutex::new(Entry {
            dir,
            process: None,
            used: Instant::now(),
            idle: IDLE,
            wait: WAIT,
            spawns: 0,
        }))
    });
    Some(Arc::clone(entry))
}

/// `git -C <tree> rev-parse --absolute-git-dir`.
fn git_dir(tree: &Path) -> Option<PathBuf> {
    let out = super::git_output(tree, &["rev-parse", "--absolute-git-dir"])?;
    let text = String::from_utf8(out).ok()?;
    let dir = text.trim_end_matches(['\n', '\r']);
    (!dir.is_empty()).then(|| PathBuf::from(dir))
}

/// Ends the processes that had no request for `IDLE`, every `REAP_EVERY`, for as long as the
/// host runs. A process busy with a request is left alone.
fn start_reaper() {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        thread::spawn(|| {
            loop {
                thread::sleep(REAP_EVERY);
                let entries: Vec<_> = lock(&REGISTRY).dirs.values().cloned().collect();
                for entry in entries {
                    if let Ok(mut entry) = entry.try_lock()
                        && entry.process.is_some()
                        && entry.used.elapsed() >= entry.idle
                    {
                        entry.process = None;
                    }
                }
            }
        });
    });
}

/// One `git cat-file --batch`.
struct Process {
    child: Child,
    stdin: ChildStdin,
    /// The answers in order; `None` for one that does not parse (the reader stops there).
    answers: mpsc::Receiver<Option<Answer>>,
    /// The lines it was asked.
    #[cfg(test)]
    asked: Vec<String>,
    #[cfg(windows)]
    job: job::Job,
}

impl Process {
    fn start(dir: &Path) -> Option<Self> {
        let mut command = Command::new("git");
        command
            .arg("--git-dir")
            .arg(dir)
            .args(["cat-file", "--batch"])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        job::configure(&mut command);
        let mut child = command.spawn().ok()?;
        #[cfg(windows)]
        let Some(job) = job::Job::contain(&child) else {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        };
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        };
        let (send, answers) = mpsc::channel();
        // Not joined: it ends when the process's output ends.
        thread::spawn(move || read_answers(stdout, &send));
        Some(Self {
            child,
            stdin,
            answers,
            #[cfg(test)]
            asked: Vec::new(),
            #[cfg(windows)]
            job,
        })
    }

    /// The object of one line; `None` when the process did not answer it well. Every answer is read
    /// before the next request is written, and a process that missed one is dropped, so an answer
    /// always belongs to the request before it.
    fn ask(&mut self, line: &str, wait: Duration) -> Option<Answer> {
        #[cfg(test)]
        self.asked.push(line.to_owned());
        self.stdin.write_all(format!("{line}\n").as_bytes()).ok()?;
        self.stdin.flush().ok()?;
        self.answers.recv_timeout(wait).ok().flatten()
    }

    /// Ends the process and every process it started.
    fn end(&mut self) {
        #[cfg(windows)]
        self.job.terminate();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.end();
    }
}

/// Reads the answers of one process until its output ends or an answer does not parse.
fn read_answers(stdout: ChildStdout, send: &mpsc::Sender<Option<Answer>>) {
    let mut reader = BufReader::new(stdout);
    loop {
        let mut header = Vec::new();
        match reader.read_until(b'\n', &mut header) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        let answer = answer(&header, &mut reader);
        let parsed = answer.is_some();
        if send.send(answer).is_err() || !parsed {
            return;
        }
    }
}

/// One answer: `<name> missing`, or `<oid> <type> <size>`, the content and a line end.
fn answer(header: &[u8], reader: &mut impl Read) -> Option<Answer> {
    let header = std::str::from_utf8(header).ok()?.strip_suffix('\n')?;
    if header.ends_with(" missing") {
        return Some(Answer::Nothing);
    }
    let mut parts = header.split(' ');
    let (Some(object), Some(kind), Some(size), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    let size: u64 = size.parse().ok()?;
    if matches!(kind, "blob" | "tree") && size <= MAX_BYTES {
        let mut bytes = vec![0; usize::try_from(size).ok()?];
        reader.read_exact(&mut bytes).ok()?;
        let mut end = [0u8; 1];
        reader.read_exact(&mut end).ok()?;
        if end != *b"\n" {
            return None;
        }
        return Some(match kind {
            "blob" => Answer::Blob(bytes),
            _ => Answer::Folder(bytes, object.len() / 2),
        });
    }
    let skipped = io::copy(&mut reader.take(size + 1), &mut io::sink()).ok()?;
    if skipped != size + 1 {
        return None;
    }
    Some(if kind == "blob" {
        Answer::Nothing
    } else {
        Answer::Other
    })
}

#[cfg(windows)]
mod job {
    use std::{
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        process::{Child, Command},
    };
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject, TerminateJobObject,
            },
            Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
        },
    };

    // The process starts suspended and is resumed once it is in its job, so a git launcher cannot
    // start the real git outside it (std exposes the process handle, not its first thread).
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    pub fn configure(command: &mut Command) {
        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }

    /// A job that ends its processes when it is closed, also when the host ends.
    pub struct Job(OwnedHandle);

    impl Job {
        /// Puts the suspended `child` in a new job and resumes it.
        pub fn contain(child: &Child) -> Option<Self> {
            let process = child.as_raw_handle();
            // SAFETY: the job handle is owned from creation on and not inheritable; the child's
            // handle and the limits stay alive through every call.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return None;
                }
                let job = OwnedHandle::from_raw_handle(job);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let contained = SetInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of_val(&limits) as u32,
                ) != 0
                    && AssignProcessToJobObject(job.as_raw_handle(), process) != 0;
                (contained && NtResumeProcess(process) >= 0).then_some(Self(job))
            }
        }

        /// Ends every process of the job now.
        pub fn terminate(&self) {
            // SAFETY: the handle is owned by `self` and open.
            unsafe {
                TerminateJobObject(self.0.as_raw_handle(), 1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A repository in a temporary folder, its git kept from the person's configuration.
    struct Repo {
        dir: tempfile::TempDir,
    }

    impl Repo {
        fn new() -> Self {
            let repo = Self {
                dir: tempfile::tempdir().unwrap(),
            };
            repo.git(&["init", "-q", "-b", "main"]);
            repo
        }

        /// A repository whose process ends neither for idling nor for a slow answer. Its test
        /// counts the processes its requests start, and on a busy machine the test's own git calls
        /// between two requests (a `git show` to compare with, a commit) can take longer than
        /// `IDLE`, and git's own start longer than `WAIT`: a process ended there is not one
        /// started per request.
        fn held() -> Self {
            let repo = Self::new();
            {
                let entry = repo.entry();
                let mut entry = lock(&entry);
                (entry.idle, entry.wait) = (Duration::MAX, Duration::MAX);
            }
            repo
        }

        fn path(&self) -> &Path {
            self.dir.path()
        }

        fn git(&self, args: &[&str]) {
            let status = Command::new("git")
                .arg("-C")
                .arg(self.path())
                .args(["-c", "core.autocrlf=false", "-c", "core.safecrlf=false"])
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_AUTHOR_NAME", "Person")
                .env("GIT_AUTHOR_EMAIL", "person@example.invalid")
                .env("GIT_COMMITTER_NAME", "Person")
                .env("GIT_COMMITTER_EMAIL", "person@example.invalid")
                .env_remove("GIT_DIR")
                .env_remove("GIT_WORK_TREE")
                .env_remove("GIT_INDEX_FILE")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        }

        /// Writes the text files and commits them.
        fn commit(&self, files: &[(&str, &str)], message: &str) {
            let files: Vec<(&str, &[u8])> = files.iter().map(|(n, t)| (*n, t.as_bytes())).collect();
            self.commit_bytes(&files, message);
        }

        /// Writes the files and commits them.
        fn commit_bytes(&self, files: &[(&str, &[u8])], message: &str) {
            for (name, bytes) in files {
                let path = self.path().join(name);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, bytes).unwrap();
            }
            self.git(&["add", "-A"]);
            self.git(&["commit", "-q", "-m", message]);
        }

        /// The batch's answer. What the batch hands to a one-shot `git show` (a folder at the path,
        /// a process that failed twice) goes to `shown_by_git`, which has no deadline: these tests
        /// are about the batch process, not about how fast this machine starts git.
        fn show(&self, path: &str) -> Option<Vec<u8>> {
            show(self.path(), path, shown_by_git)
        }

        fn entry(&self) -> Arc<Mutex<Entry>> {
            entry_of(self.path()).expect("a git directory")
        }

        fn spawns(&self) -> usize {
            lock(&self.entry()).spawns
        }

        fn running(&self) -> bool {
            lock(&self.entry()).process.is_some()
        }
    }

    /// What `git -C <tree> show HEAD:<path>` answers, however long git takes to start and answer:
    /// what the tests compare the batch with. `show_once` gives up on a git that has not ended
    /// within 3 s, and on a machine that compiles on every core starting git alone can take that
    /// long; compared with it, the batch's right answer read as wrong.
    fn shown_by_git(tree: &Path, path: &str) -> Option<Vec<u8>> {
        let out = Command::new("git")
            .arg("-C")
            .arg(tree)
            .args(["show", &format!("HEAD:{path}")])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .unwrap();
        out.status.success().then_some(out.stdout)
    }

    #[test]
    fn a_git_show_past_its_deadline_answers_nothing_so_the_tests_compare_without_one() {
        let repo = Repo::held();
        repo.commit(&[("with space.txt", "spaced\n")], "files");
        // The failure seen under a compiling load, made certain: a one-shot `git show` whose git
        // has not ended by its deadline (here one that has passed when git starts) answers None.
        let late = super::super::git_output_within(
            repo.path(),
            &["show", "HEAD:with space.txt"],
            Duration::ZERO,
        );
        assert_eq!(late, None);
        // The batch answers the file, and so does git when it is given the time it takes.
        assert_eq!(repo.show("with space.txt").unwrap(), b"spaced\n");
        assert_eq!(
            repo.show("with space.txt"),
            shown_by_git(repo.path(), "with space.txt")
        );
    }

    #[test]
    fn many_requests_are_answered_by_one_process_as_git_show_answers_them() {
        let repo = Repo::held();
        repo.commit(
            &[
                ("a.txt", "one\n"),
                ("src/b.txt", "two\nlines\n"),
                ("empty.txt", ""),
                ("with space.txt", "spaced\n"),
            ],
            "files",
        );
        for _ in 0..10 {
            for path in ["a.txt", "src/b.txt", "empty.txt", "with space.txt"] {
                assert_eq!(repo.show(path), shown_by_git(repo.path(), path), "{path}");
            }
        }
        assert_eq!(repo.show("src/b.txt").unwrap(), b"two\nlines\n");
        assert_eq!(repo.show("empty.txt").unwrap(), b"");
        assert_eq!(repo.spawns(), 1, "forty-one requests, one process");
    }

    #[test]
    fn a_path_not_in_head_is_no_answer_and_keeps_the_process() {
        let repo = Repo::held();
        repo.commit(&[("a.txt", "one\n")], "a");
        fs::write(repo.path().join("untracked.txt"), "new\n").unwrap();
        assert_eq!(repo.show("untracked.txt"), None);
        assert_eq!(repo.show("no/such/file.txt"), None);
        assert_eq!(repo.show("a.txt").unwrap(), b"one\n");
        assert_eq!(repo.spawns(), 1);
    }

    #[test]
    fn binary_and_crlf_files_come_back_byte_for_byte() {
        let repo = Repo::held();
        let binary: Vec<u8> = (0..=255u8).cycle().take(70_000).collect();
        let crlf = b"first\r\nsecond\r\n\r\nno end\r".to_vec();
        let lone = b"\n".to_vec();
        repo.commit_bytes(
            &[
                ("bin.dat", binary.as_slice()),
                ("crlf.txt", crlf.as_slice()),
                ("lone.txt", lone.as_slice()),
            ],
            "bytes",
        );
        for (path, bytes) in [
            ("bin.dat", &binary),
            ("crlf.txt", &crlf),
            ("lone.txt", &lone),
        ] {
            let shown = repo.show(path).unwrap();
            assert_eq!(&shown, bytes, "{path}");
            assert_eq!(Some(shown), shown_by_git(repo.path(), path));
        }
        assert_eq!(repo.spawns(), 1);
    }

    #[test]
    fn a_folder_at_the_path_is_answered_by_git_show() {
        let repo = Repo::held();
        repo.commit(&[("src/a.txt", "one\n")], "a");
        assert_eq!(repo.show("src"), shown_by_git(repo.path(), "src"));
        assert!(repo.show("src").is_some(), "git show lists a folder");
        // The folder's answer was read whole: the next request is answered by the same process.
        assert_eq!(repo.show("src/a.txt").unwrap(), b"one\n");
        assert_eq!(repo.spawns(), 1);
    }

    /// The lines the process of a repository was asked since it started.
    fn asked(repo: &Repo) -> Vec<String> {
        let entry = repo.entry();
        let entry = lock(&entry);
        entry.process.as_ref().unwrap().asked.clone()
    }

    #[test]
    fn many_files_of_a_folder_are_read_after_one_listing_of_it() {
        let repo = Repo::held();
        let names: Vec<String> = (0..40).map(|i| format!("src/deep/f{i}.txt")).collect();
        let texts: Vec<String> = (0..40).map(|i| format!("text {i}\n")).collect();
        let mut files: Vec<(&str, &str)> = names
            .iter()
            .zip(&texts)
            .map(|(n, t)| (n.as_str(), t.as_str()))
            .collect();
        files.extend([
            ("top.txt", "top\n"),
            ("other.txt", "other\n"),
            ("empty.txt", ""),
        ]);
        repo.commit(&files, "files");
        let mut head = Head::of(repo.path(), shown_by_git);
        for (path, text) in &files {
            assert_eq!(head.file(path).unwrap(), text.as_bytes(), "{path}");
        }
        let lines = asked(&repo);
        assert_eq!(
            lines.len(),
            files.len() + 2,
            "a request a file, two folders"
        );
        // `HEAD` and the folders are walked for the first file of a folder and for its listing,
        // and for no file after them.
        let walked: Vec<&str> = lines
            .iter()
            .map(String::as_str)
            .filter(|l| l.starts_with("HEAD:"))
            .collect();
        assert_eq!(
            walked,
            [
                "HEAD:src/deep/f0.txt",
                "HEAD:src/deep",
                "HEAD:top.txt",
                "HEAD:"
            ]
        );
        assert_eq!(repo.spawns(), 1);
    }

    #[test]
    fn a_listed_folder_answers_as_git_show_does() {
        let repo = Repo::held();
        let binary: Vec<u8> = (0..=255u8).cycle().take(5_000).collect();
        repo.commit_bytes(
            &[
                ("src/a.txt", b"one\n".as_slice()),
                ("src/with space.txt", b"spaced\n".as_slice()),
                ("src/\u{d55c}\u{ae00}.txt", b"named\n".as_slice()),
                ("src/bin.dat", binary.as_slice()),
                ("src/inner/b.txt", b"two\n".as_slice()),
            ],
            "files",
        );
        fs::write(repo.path().join("src/untracked.txt"), "new\n").unwrap();
        let mut head = Head::of(repo.path(), shown_by_git);
        for path in [
            "src/a.txt",
            "src/with space.txt",
            "src/\u{d55c}\u{ae00}.txt",
            "src/bin.dat",
            // Not in `HEAD`, a folder, and a file below a folder that is not there.
            "src/untracked.txt",
            "src/inner",
            "src/inner/b.txt",
            "src/inner/none.txt",
            "none/x.txt",
            "none/y.txt",
            "none/z.txt",
        ] {
            assert_eq!(head.file(path), shown_by_git(repo.path(), path), "{path}");
        }
        assert_eq!(repo.spawns(), 1);
    }

    #[test]
    fn a_folder_that_cannot_be_listed_is_read_file_by_file() {
        // No repository, and one without a commit.
        let dir = tempfile::tempdir().unwrap();
        let mut head = Head::of(dir.path(), |_, path| Some(path.as_bytes().to_vec()));
        for path in ["a.txt", "b.txt", "c.txt"] {
            assert_eq!(head.file(path).unwrap(), path.as_bytes());
        }
        let repo = Repo::held();
        let mut head = Head::of(repo.path(), shown_by_git);
        for path in ["a.txt", "b.txt", "c.txt"] {
            assert_eq!(head.file(path), None, "{path}");
        }
    }

    #[test]
    fn a_stored_folder_that_does_not_parse_is_no_listing() {
        let mut bytes = b"100644 a.txt\0".to_vec();
        bytes.extend([0xab; 20]);
        bytes.extend(b"40000 inner\0");
        bytes.extend([0xcd; 20]);
        let found = entries(&bytes, 20).unwrap();
        assert_eq!(found[b"a.txt".as_slice()], Some("ab".repeat(20)));
        assert_eq!(found[b"inner".as_slice()], None);
        assert!(entries(&bytes[..bytes.len() - 1], 20).is_none());
        assert!(entries(b"100644", 20).is_none());
        assert!(entries(b"", 20).unwrap().is_empty());
    }

    #[test]
    fn commits_made_after_the_start_are_seen_without_a_new_process() {
        let repo = Repo::held();
        repo.commit(&[("a.txt", "one\n")], "a");
        assert_eq!(repo.show("later.txt"), None);
        repo.commit(&[("later.txt", "added\n")], "add");
        assert_eq!(repo.show("later.txt").unwrap(), b"added\n");
        repo.commit(&[("later.txt", "changed\n")], "change");
        assert_eq!(repo.show("later.txt").unwrap(), b"changed\n");
        fs::remove_file(repo.path().join("later.txt")).unwrap();
        repo.git(&["add", "-A"]);
        repo.git(&["commit", "-q", "-m", "remove"]);
        assert_eq!(repo.show("later.txt"), None);
        assert_eq!(repo.spawns(), 1, "one process saw all three commits");
    }

    #[test]
    fn a_killed_process_is_started_again_and_the_answer_is_not_lost() {
        let repo = Repo::held();
        repo.commit(&[("a.txt", "one\n")], "a");
        assert_eq!(repo.show("a.txt").unwrap(), b"one\n");
        {
            let entry = repo.entry();
            let mut entry = lock(&entry);
            // Ended under the entry's feet: its handles stay as they were.
            entry.process.as_mut().unwrap().end();
        }
        assert_eq!(repo.show("a.txt").unwrap(), b"one\n");
        assert_eq!(repo.spawns(), 2);
        assert_eq!(repo.show("a.txt").unwrap(), b"one\n");
        assert_eq!(repo.spawns(), 2);
    }

    #[test]
    fn a_tree_outside_git_is_answered_by_git_show() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        assert_eq!(
            show(dir.path(), "a.txt", super::super::show_once),
            super::super::show_once(dir.path(), "a.txt")
        );
        assert!(entry_of(dir.path()).is_none());
    }

    #[test]
    fn an_idle_process_ends_and_leaves_the_folder_free() {
        let repo = Repo::new();
        lock(&repo.entry()).wait = Duration::MAX;
        repo.commit(&[("a.txt", "one\n")], "a");
        assert_eq!(repo.show("a.txt").unwrap(), b"one\n");
        assert!(repo.running());
        let deadline = Instant::now() + IDLE + Duration::from_secs(3);
        while repo.running() {
            assert!(
                Instant::now() < deadline,
                "the process outlived its idle time"
            );
            thread::sleep(Duration::from_millis(50));
        }
        // Nothing holds the repository: it can be removed whole.
        let path = repo.path().to_path_buf();
        repo.dir.close().unwrap();
        assert!(!path.exists());
    }
}
