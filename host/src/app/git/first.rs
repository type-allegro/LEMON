//! `git.look` and `git.init` (docs/desktop.md section 9.1): the repository of a folder that has none, and
//! the first commit of one without any. What fails leaves the folder as it was.
use super::{
    Place, commit,
    commit::Who,
    read::{Checkout, Config, Repository},
    record,
    run::{Done, Git, limit},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    app::storage::unknown_project,
    coded, flow,
    journal::{Shared, canonicalize, internal, person, resolve, workspace_id},
};
use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

/// The files of a first commit.
const MOST: usize = 50_000;
/// How long making the index and the hooks may take.
const LIMIT: Duration = Duration::from_secs(10 * 60);
const MESSAGE: &str = "Initial commit";

/// Folders that a tool makes again from the rest of a project, or loads.
const MADE_AGAIN: &[&str] = &[
    "__pycache__",
    "bower_components",
    "build",
    "coverage",
    "DerivedData",
    "dist",
    "node_modules",
    "out",
    "Pods",
    "target",
    "venv",
    ".cache",
    ".dart_tool",
    ".gradle",
    ".mypy_cache",
    ".next",
    ".nuxt",
    ".parcel-cache",
    ".pytest_cache",
    ".ruff_cache",
    ".svelte-kit",
    ".terraform",
    ".tox",
    ".turbo",
    ".venv",
];

#[derive(Debug, Default, Clone, Copy)]
struct Size {
    files: usize,
    bytes: u64,
}

#[derive(Serialize)]
struct Folder {
    name: String,
    files: usize,
    bytes: u64,
}

#[derive(Serialize)]
struct Look {
    repository: Repository,
    files: usize,
    bytes: u64,
    most: usize,
    folders: Vec<Folder>,
    secrets: Vec<String>,
    name: Option<String>,
    email: Option<String>,
}

/// Whether a file of this name usually holds a secret. The example of one holds none.
fn is_secret(path: &str) -> bool {
    const NAMES: &[&str] = &[
        ".env",
        ".htpasswd",
        ".netrc",
        ".pgpass",
        "credentials.json",
        "id_dsa",
        "id_ecdsa",
        "id_ed25519",
        "id_rsa",
        "secrets.json",
        "secrets.toml",
        "secrets.yaml",
        "secrets.yml",
    ];
    const ENDS: &[&str] = &[".jks", ".kdbx", ".key", ".keystore", ".p12", ".pem", ".pfx"];
    const EXAMPLES: &[&str] = &["defaults", "dist", "example", "sample", "template"];
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    NAMES.contains(&name.as_str())
        || ENDS.iter().any(|end| name.ends_with(end))
        || name.strip_prefix(".env.").is_some_and(|rest| {
            let last = rest.rsplit('.').next().unwrap_or(rest);
            !EXAMPLES.contains(&last)
        })
}

/// The folder `root` names, and the project it would be.
pub fn project_of(root: &str) -> ApiResult<(PathBuf, String)> {
    let root = Path::new(root);
    let real = root.is_absolute().then(|| canonicalize(root));
    let real = real.and_then(Result::ok).ok_or_else(unknown_project)?;
    let project = workspace_id(&real);
    Ok((real, project))
}

/// The folder of a project of LEMON that can get a first commit.
fn place(journal: &Shared, root: &str) -> ApiResult<(Place, Checkout)> {
    let (real, project) = project_of(root)?;
    let known: Option<i64> = journal.with(|j| {
        j.db()
            .query_row("SELECT 1 FROM workspaces WHERE id=?1", [&project], |row| {
                row.get(0)
            })
            .optional()
            .map_err(internal)
    })?;
    known.ok_or_else(unknown_project)?;
    let homes = ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os);
    let mut homes = homes.filter_map(|home| canonicalize(Path::new(&home)).ok());
    if homes.any(|home| home.starts_with(&real)) {
        return Err(refuse(
            ErrorKind::Unsupported,
            coded!(
                "git.refused.homeFolder",
                json!({}),
                "LEMON makes no repository of the home folder."
            ),
        ));
    }
    let found = resolve(&real);
    if found.gitdir.is_some() && found.root != real {
        let above = found.root.to_string_lossy();
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.insideRepository",
                json!({ "path": above }),
                format!("This folder is inside the repository {above}.")
            ),
        ));
    }
    let place = Place {
        project,
        root: real,
        gitdir: found.gitdir,
    };
    let checkout = Checkout::of(&place)?;
    if checkout.repository == Repository::Ready {
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.hasCommit",
                json!({}),
                "This folder is a repository with a commit already."
            ),
        ));
    }
    Ok((place, checkout))
}

/// The files git would take in, by its own rules of what is ignored. A repository of its own inside the
/// folder ends with a stroke, and is left out: a commit of it would name a commit nobody else has.
fn listed(git: &Git<'_>, ignore: &[String]) -> ApiResult<Vec<String>> {
    let mut args = vec!["ls-files", "--others", "--exclude-standard", "-z"];
    for pattern in ignore {
        args.extend(["-x", pattern]);
    }
    let text = git.must(&args, None)?.text();
    let files = text.split('\0');
    let is_file = |path: &&str| !path.is_empty() && !path.ends_with('/');
    Ok(files.filter(is_file).map(str::to_owned).collect())
}

/// A folder of the host's own for as long as git looks at one without a repository, or works where the
/// person's own is not touched.
pub struct Scratch(tempfile::TempDir);

impl Scratch {
    pub fn new(journal: &Shared) -> ApiResult<Scratch> {
        let folder = journal.root().join("tmp").join("git");
        fs::create_dir_all(&folder).map_err(internal)?;
        tempfile::tempdir_in(folder).map(Scratch).map_err(internal)
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    /// An index that knows nothing: what the person staged says nothing of a first commit.
    pub fn index(&self) -> PathBuf {
        self.0.path().join("index")
    }

    /// git in the folder of `place`, with a repository beside it when the folder has none.
    fn beside<'a>(&self, place: &'a Place) -> ApiResult<Git<'a>> {
        let git = Git::at(&place.root).with("GIT_INDEX_FILE", self.index());
        if place.gitdir.is_some() {
            return Ok(git);
        }
        let own = self.0.path().join("repository");
        fs::create_dir(&own).map_err(internal)?;
        Git::at(&own).must(&["init", "--quiet", "--bare"], None)?;
        Ok(git.with("GIT_DIR", own).with("GIT_WORK_TREE", &place.root))
    }
}

/// `git.look`.
pub fn look(journal: &Shared, root: &str) -> ApiResult<Value> {
    let (place, checkout) = place(journal, root)?;
    let scratch = Scratch::new(journal)?;
    let git = scratch.beside(&place)?;
    let files = listed(&git, &[])?;
    let (name, email) = Config::of(&Git::at(&place.root))?.identity();
    let mut all = Size::default();
    let mut folders: HashMap<&str, Size> = HashMap::new();
    let mut secrets = Vec::new();
    for path in &files {
        let bytes = fs::symlink_metadata(place.root.join(path)).map_or(0, |meta| meta.len());
        all.files += 1;
        all.bytes += bytes;
        let above = path.rsplit_once('/').map_or("", |(above, _)| above);
        if let Some(name) = above.split('/').find(|name| MADE_AGAIN.contains(name)) {
            let size = folders.entry(name).or_default();
            size.files += 1;
            size.bytes += bytes;
        } else if is_secret(path) {
            secrets.push(path.clone());
        }
    }
    let mut folders: Vec<Folder> = folders
        .into_iter()
        .map(|(name, Size { files, bytes })| Folder {
            name: name.to_owned(),
            files,
            bytes,
        })
        .collect();
    folders.sort_by(|a, b| (b.files, &a.name).cmp(&(a.files, &b.name)));
    secrets.sort();
    let look = Look {
        repository: checkout.repository,
        files: all.files,
        bytes: all.bytes,
        most: MOST,
        folders,
        secrets,
        name,
        email,
    };
    serde_json::to_value(look).map_err(internal)
}

/// A name as a line of `.gitignore`: one without a stroke counts in every folder, a path from the top.
fn pattern(name: &str) -> ApiResult<String> {
    if !flow::valid_path(name) || name.contains(char::is_control) {
        return Err(commit::outside(name));
    }
    let mut line = String::new();
    if name.contains('/') {
        line.push('/');
    }
    for (at, c) in name.char_indices() {
        let is_sign = "*?[".contains(c) || at == 0 && "#!".contains(c);
        let is_last_space = c == ' ' && name[at..].trim_end().is_empty();
        if is_sign || is_last_space {
            line.push('\\');
        }
        line.push(c);
    }
    Ok(line)
}

/// What `git.init` did to the folder so far. It is undone unless the commit was made.
struct Undo {
    ignore: Option<(PathBuf, Option<Vec<u8>>)>,
    made: Option<PathBuf>,
}

impl Undo {
    fn keep(mut self) {
        self.ignore = None;
        self.made = None;
    }
}

impl Drop for Undo {
    fn drop(&mut self) {
        if let Some((path, before)) = self.ignore.take() {
            let _ = match before {
                Some(text) => fs::write(&path, text),
                None => fs::remove_file(&path),
            };
        }
        if let Some(made) = self.made.take() {
            let _ = fs::remove_dir_all(made);
        }
    }
}

/// Adds the lines to `.gitignore` that are not in it. Its lines keep their ends.
fn ignore(root: &Path, patterns: &[String], undo: &mut Undo) -> ApiResult<()> {
    let path = root.join(".gitignore");
    match fs::symlink_metadata(&path) {
        // git reads none that is a link, and writing it would write another file.
        Ok(meta) if !meta.is_file() => return Err(commit::outside(".gitignore")),
        _ => {}
    }
    let before = match fs::read(&path) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(internal(error)),
    };
    let mut text = before.clone().unwrap_or_default();
    let known = String::from_utf8_lossy(&text).into_owned();
    let is_known = |line: &str| known.lines().any(|own| own.trim_end_matches('/') == line);
    let end: &str = if known.contains("\r\n") { "\r\n" } else { "\n" };
    let mut fresh: Vec<&String> = Vec::new();
    for line in patterns {
        if !is_known(line) && !fresh.contains(&line) {
            fresh.push(line);
        }
    }
    if fresh.is_empty() {
        return Ok(());
    }
    if !text.is_empty() && !text.ends_with(b"\n") {
        text.extend_from_slice(end.as_bytes());
    }
    for line in fresh {
        text.extend_from_slice(line.as_bytes());
        text.extend_from_slice(end.as_bytes());
    }
    undo.ignore = Some((path.clone(), before));
    fs::write(&path, text).map_err(internal)
}

/// `git.init`: the repository where there is none, and one commit of everything that is not ignored.
pub fn init(journal: &Shared, root: &str, names: &[String], who: &Who) -> ApiResult<Value> {
    let patterns: Vec<String> = names
        .iter()
        .map(|name| pattern(name))
        .collect::<Result<_, _>>()?;
    let (mut place, checkout) = place(journal, root)?;
    let folder = place.root.clone();
    let config = Config::of(&Git::at(&folder))?;
    who.check(&config)?;
    let scratch = Scratch::new(journal)?;
    if listed(&scratch.beside(&place)?, &patterns)?.len() > MOST {
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.tooMany",
                json!({}),
                "The first commit would take more than 50,000 files. Ignore the folders that need no commit."
            ),
        ));
    }

    // As in `commit`: the look at the project waits until the commit is told.
    let project = place.project.clone();
    let _away = person::keep_away(journal, &project);
    let began = record::now();
    let mut undo = Undo {
        ignore: None,
        made: None,
    };
    ignore(&folder, &patterns, &mut undo)?;
    if checkout.repository == Repository::None {
        let own = folder.join(".git");
        if fs::symlink_metadata(&own).is_err() {
            undo.made = Some(own);
        }
        let mut args = vec!["init", "--quiet"];
        if config.get("init.defaultbranch").is_none() {
            args.extend(["-b", "main"]);
        }
        let done = Git::at(&folder).act(&args, None, limit(LIMIT))?;
        if !done.is_ok() {
            return Err(not_made(&done));
        }
        place.gitdir = resolve(&folder).gitdir;
    }
    let index = scratch.0.path().join("first");
    let with_index = || Git::at(&folder).with("GIT_INDEX_FILE", &index);
    let files = listed(&with_index(), &[])?;
    let paths: Vec<u8> = files
        .iter()
        .flat_map(|path| [path.as_bytes(), b"\0"].concat())
        .collect();
    let args = ["update-index", "--add", "--remove", "-z", "--stdin"];
    let done = with_index().act(&args, Some(&paths), limit(LIMIT))?;
    if !done.is_ok() {
        return Err(not_made(&done));
    }
    let message = format!("--message={MESSAGE}");
    let args = [
        "-c",
        "user.useConfigOnly=true",
        "commit",
        "--quiet",
        "--allow-empty",
        "--cleanup=verbatim",
        &message,
    ];
    let done = who.in_git(with_index()).act(&args, None, limit(LIMIT))?;
    let git = Git::at(&folder);
    let Some(sha) = commit::made(&git, &place, &done, None, MESSAGE)? else {
        return Err(commit::failed(&done));
    };
    undo.keep();
    who.keep(&git);
    // The index of the folder is the one of the commit now. `git reset` would be a move of `HEAD` in its log.
    git.must(&["read-tree", "HEAD"], None)?;
    git.ask(&["update-index", "-q", "--refresh"]);
    let files = commit::files_of(&git, &sha)?;
    record::commit(journal, &place, (&sha, &files), began);
    let branch = Checkout::of(&place)?.branch;
    Ok(json!({ "commit": sha, "branch": branch, "files": files.len() }))
}

fn not_made(done: &Done) -> ApiError {
    let lines = done.last_lines();
    refuse(
        ErrorKind::Conflict,
        coded!(
            "git.refused.initFailed",
            json!({ "lines": lines }),
            format!("git could not make the repository:\n{lines}")
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_one_line_of_gitignore_and_nothing_else() {
        for (name, line) in [
            ("node_modules", "node_modules"),
            ("web/dist", "/web/dist"),
            ("#a*[b]?", "\\#a\\*\\[b]\\?"),
            ("!x", "\\!x"),
            ("a b  ", "a b\\ \\ "),
        ] {
            assert_eq!(pattern(name).unwrap(), line);
        }
        for name in ["", "../x", "/x", "a\nb", "a\\b"] {
            assert!(pattern(name).is_err(), "{name:?}");
        }
    }

    #[test]
    fn a_secret_is_known_by_its_name() {
        for path in [
            ".env",
            "web/.env.local",
            "keys/a.PEM",
            "id_ed25519",
            ".env.production",
        ] {
            assert!(is_secret(path), "{path}");
        }
        for path in [
            ".env.example",
            ".envrc.md",
            "src/key.ts",
            ".env.local.sample",
            "id_rsa.pub",
        ] {
            assert!(!is_secret(path), "{path}");
        }
    }
}
