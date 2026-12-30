//! `git.commit` (docs/desktop.md section 9.1): one commit of exactly the files the person chose, as they
//! stand in the folder. What else is staged or changed stays as it is.
use super::{
    Place,
    read::{Change, Checkout, Config, GitFile, differing, head, stops_commit},
    record,
    run::{Done, Git, limit},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded, flow,
    journal::{Shared, canonicalize, person},
};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Duration};

/// How long a message may be.
const MESSAGE: usize = 10_000;
/// How long a name or an e-mail may be.
const NAME: usize = 200;
/// The hooks of a repository can check all of it.
const LIMIT: Duration = Duration::from_secs(10 * 60);

/// Who commits, as far as the request says it.
#[derive(Default)]
pub struct Who {
    pub name: Option<String>,
    pub email: Option<String>,
}

impl Who {
    pub fn of(name: Option<&str>, email: Option<&str>) -> ApiResult<Who> {
        let is_word = |word: &&str| {
            !word.contains(|c: char| c.is_control() || "<>".contains(c))
                && (1..=NAME).contains(&word.chars().count())
        };
        let read = |word: Option<&str>| match word.map(str::trim) {
            Some(word) if !is_word(&word) => Err(refuse(
                ErrorKind::Invalid,
                coded!(
                    "git.refused.identityWords",
                    json!({}),
                    "Write the name and the e-mail on one line each, without < and >."
                ),
            )),
            word => Ok(word.map(str::to_owned)),
        };
        Ok(Who {
            name: read(name)?,
            email: read(email)?,
        })
    }

    /// Refuses when git would not know who commits.
    pub fn check(&self, config: &Config) -> ApiResult<()> {
        let (name, email) = config.identity();
        let has_name = self.name.is_some() || name.is_some();
        let has_email = self.email.is_some() || email.is_some();
        if has_name && has_email {
            return Ok(());
        }
        Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "git.refused.identity",
                json!({}),
                "git has no name or no e-mail for a commit here. Give both."
            ),
        ))
    }

    /// git with what the request says of the person, for this one commit.
    pub fn in_git<'a>(&self, mut git: Git<'a>) -> Git<'a> {
        for (word, names) in [
            (&self.name, ["GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"]),
            (&self.email, ["GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"]),
        ] {
            for name in names {
                if let Some(word) = word {
                    git = git.with(name, word);
                }
            }
        }
        git
    }

    /// Keeps it in the configuration of this repository, once a commit was made with it.
    pub fn keep(&self, git: &Git<'_>) {
        for (key, word) in [("user.name", &self.name), ("user.email", &self.email)] {
            let Some(word) = word else { continue };
            let out = git.ask(&["config", "--local", "--replace-all", key, word]);
            if !out.ok {
                eprintln!("LEMON host: git did not keep {key}: {}", out.stderr.trim());
            }
        }
    }
}

/// What a commit asks for.
pub struct Asked<'a> {
    pub message: &'a str,
    pub files: &'a [String],
    pub who: Who,
}

/// Refuses what no folder can make right, before git is asked anything.
pub fn check(message: &str, files: &[String]) -> ApiResult<()> {
    if message.trim().is_empty() || message.contains('\0') || message.chars().count() > MESSAGE {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "git.refused.message",
                json!({}),
                "Give a message of 1 to 10,000 characters."
            ),
        ));
    }
    if files.is_empty() {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "git.refused.noFiles",
                json!({}),
                "Choose at least one file."
            ),
        ));
    }
    for path in files {
        let is_git = |part: &str| part.eq_ignore_ascii_case(".git");
        if !flow::valid_path(path) || path.split('/').any(is_git) {
            return Err(outside(path));
        }
    }
    Ok(())
}

pub fn outside(path: &str) -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "git.refused.outside",
            json!({ "path": path }),
            format!("{path} is not a file of this project.")
        ),
    )
}

/// Whether a link on its way leads the path out of the project.
fn leaves(root: &Path, path: &str) -> bool {
    let above = Path::new(path).parent().map(|above| root.join(above));
    let real = above.and_then(|above| canonicalize(&above).ok());
    real.is_some_and(|real| !real.starts_with(root))
}

/// Makes the commit, and tells it as the person's.
pub fn commit(journal: &Shared, place: &Place, asked: &Asked<'_>) -> ApiResult<Value> {
    check(asked.message, asked.files)?;
    if let Some(path) = asked.files.iter().find(|path| leaves(&place.root, path)) {
        return Err(outside(path));
    }
    let git = Git::at(&place.root);
    let checkout = Checkout::of(place)?;
    if let Some(why) = stops_commit(&git, place, &checkout)? {
        return Err(refuse(ErrorKind::Conflict, why));
    }
    let found = differing(&git, Some(asked.files))?;
    if found.is_empty() {
        return Err(refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.same",
                json!({}),
                "None of these files differs from the last commit."
            ),
        ));
    }
    asked.who.check(&Config::of(&git)?)?;

    let listed = |only_new: bool| -> Vec<u8> {
        let paths = found.iter().filter(|(_, file)| file.is_new || !only_new);
        paths
            .flat_map(|(path, _)| [path.as_bytes(), b"\0"].concat())
            .collect()
    };
    let all = listed(false);
    let new = listed(true);
    // The look at the project would give the commit to an agent whose command runs now, so it waits until
    // the commit is told.
    let _away = person::keep_away(journal, &place.project);
    let began = record::now();
    let most = limit(LIMIT);
    if !new.is_empty() {
        // git commits by name only what its index knows.
        let args = [
            "--literal-pathspecs",
            "add",
            "--intent-to-add",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ];
        let done = git.act(&args, Some(&new), most)?;
        if !done.is_ok() {
            forget(&git, &new);
            return Err(failed(&done));
        }
    }
    let message = format!("--message={}", asked.message);
    let args = [
        "--literal-pathspecs",
        "-c",
        "user.useConfigOnly=true",
        "commit",
        "--quiet",
        "--only",
        "--cleanup=verbatim",
        &message,
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
    ];
    let own = asked.who.in_git(Git::at(&place.root));
    let done = own.act(&args, Some(&all), most);
    let made = match &done {
        Ok(done) => made(&git, place, done, checkout.head.as_deref(), asked.message)?,
        Err(_) => None,
    };
    let Some(sha) = made else {
        forget(&git, &new);
        return Err(done.map_or_else(|error| error, |done| failed(&done)));
    };
    asked.who.keep(&git);
    let files = files_of(&git, &sha)?;
    record::commit(journal, place, (&sha, &files), began);
    Ok(json!({ "commit": sha, "files": files }))
}

/// The commit that was made. One that git tells as failed can be made all the same: its last hook runs
/// behind it, and may be the one that did not end. A lock of a git that was ended is taken away.
pub fn made(
    git: &Git<'_>,
    place: &Place,
    done: &Done,
    before: Option<&str>,
    message: &str,
) -> ApiResult<Option<String>> {
    if done.is_late
        && let Some(gitdir) = &place.gitdir
    {
        let next = format!("next-index-{}.lock", done.process);
        for lock in ["index.lock", &next] {
            let _ = fs::remove_file(gitdir.join(lock));
        }
    }
    let Some(now) = head(git)?.filter(|now| Some(now.as_str()) != before) else {
        return Ok(None);
    };
    if done.is_ok() {
        return Ok(Some(now));
    }
    // Somebody else can have committed meanwhile.
    let own = git.must(
        &[
            "show",
            "-s",
            "--no-show-signature",
            "--format=%P%x00%B",
            &now,
        ],
        None,
    )?;
    let text = own.text();
    let is_own = text.split_once('\0').is_some_and(|(parents, body)| {
        parents == before.unwrap_or("") && body.trim_end() == message.trim_end()
    });
    Ok(is_own.then_some(now))
}

/// Takes new files out of the index again, where only this commit had put their names.
fn forget(git: &Git<'_>, new: &[u8]) {
    if new.is_empty() {
        return;
    }
    let out = git.ask_of(
        &["update-index", "--force-remove", "-z", "--stdin"],
        Some(new),
    );
    if !out.ok {
        eprintln!(
            "LEMON host: the index kept new files of a commit that was not made: {}",
            out.stderr.trim()
        );
    }
}

/// The files of a commit.
pub fn files_of(git: &Git<'_>, sha: &str) -> ApiResult<Vec<GitFile>> {
    let args = [
        "diff-tree",
        "--no-commit-id",
        "--name-status",
        "--no-renames",
        "--root",
        "-r",
        "-z",
        sha,
    ];
    let text = git.must(&args, None)?.text();
    let mut parts = text.split('\0');
    let mut files = Vec::new();
    while let (Some(how), Some(path)) = (parts.next(), parts.next()) {
        files.push(GitFile {
            path: path.to_owned(),
            status: match how {
                "A" => Change::Added,
                "D" => Change::Deleted,
                _ => Change::Modified,
            },
        });
    }
    Ok(files)
}

/// Why git did not commit.
pub fn failed(done: &Done) -> ApiError {
    if done.is_late {
        return refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.commitLate",
                json!({}),
                "The commit did not end within 10 minutes, so LEMON stopped it. Check the hooks of this repository."
            ),
        );
    }
    let lines = done.last_lines();
    let args = json!({ "lines": lines });
    let errors = String::from_utf8_lossy(&done.stderr);
    let is_unsigned = ["failed to sign the data", "failed to write commit object"]
        .iter()
        .any(|words| errors.contains(words));
    let said = if is_unsigned {
        coded!(
            "git.refused.signing",
            args,
            format!("The commit could not be signed:\n{lines}")
        )
    } else if done.code == Some(1) {
        // git itself ends with 128. With 1 it ends when a hook did not let the commit through.
        coded!(
            "git.refused.hook",
            args,
            format!("A hook of this repository stopped the commit:\n{lines}")
        )
    } else {
        coded!(
            "git.refused.commitFailed",
            args,
            format!("git could not commit:\n{lines}")
        )
    };
    refuse(ErrorKind::Conflict, said)
}
