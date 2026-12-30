//! What git tells of a project before anything is done: its last commit and its branch, where a push of
//! the branch goes, who commits, what is not finished in the folder, and the files that differ from the
//! last commit (docs/desktop.md section 9.1). Nothing here changes anything.
use super::{
    Place,
    run::{Git, unreadable},
};
use crate::{
    api::ApiResult,
    coded,
    coded::Coded,
    journal::{branch_of, internal},
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    path::Path,
};

/// The files of one answer. A folder that ignores nothing can have very many.
pub const SHOWN: usize = 5_000;
/// The files that are named to git in its arguments. The arguments of a program have an end, on Windows
/// at 32,000 letters: past this one git tells all files.
const NAMED: usize = 16_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Repository {
    None,
    /// It has no commit yet.
    Empty,
    Ready,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    Added,
    Modified,
    Deleted,
    /// A merge left more than one version of it.
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GitFile {
    pub path: String,
    pub status: Change,
}

/// Where a push of the branch goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Target {
    pub remote: String,
    pub branch: String,
    /// False when the branch follows none yet.
    pub follows: bool,
    pub ahead: u32,
    /// As far as the folder knows: git asks the remote only when somebody fetches.
    pub behind: u32,
}

/// Why a push goes nowhere, and the remotes of which the person can choose one when that is all it takes
/// (docs/inside.md section 7).
pub struct Nowhere {
    pub why: Coded,
    pub remotes: Vec<String>,
}

impl From<Coded> for Nowhere {
    fn from(why: Coded) -> Nowhere {
        Nowhere {
            why,
            remotes: Vec::new(),
        }
    }
}

#[derive(Serialize)]
struct Refused {
    commit: Option<Coded>,
    push: Option<Coded>,
}

#[derive(Serialize)]
struct Status {
    repository: Repository,
    branch: Option<String>,
    target: Option<Target>,
    /// Those of which `git.push` takes one as `remote`.
    remotes: Vec<String>,
    refused: Refused,
    name: Option<String>,
    email: Option<String>,
    files: Vec<GitFile>,
    more: usize,
}

/// The configuration of git in a folder, every file of it together.
pub struct Config(HashMap<String, String>);

impl Config {
    pub fn of(git: &Git<'_>) -> ApiResult<Config> {
        let out = git.must(&["config", "--null", "--list"], None)?;
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let entries = text.split('\0').filter(|entry| !entry.is_empty());
        // The last one counts.
        Ok(Config(
            entries
                .map(|entry| {
                    let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
                    (key.to_owned(), value.to_owned())
                })
                .collect(),
        ))
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        let value = self.0.get(key).map(String::as_str);
        value.filter(|value| !value.trim().is_empty())
    }

    /// The remotes that have an address.
    pub fn remotes(&self) -> BTreeSet<&str> {
        let keys = self.0.keys().filter(|key| self.get(key).is_some());
        keys.filter_map(|key| {
            let name = key.strip_prefix("remote.")?;
            name.strip_suffix(".url")
                .or_else(|| name.strip_suffix(".pushurl"))
        })
        .collect()
    }

    /// Those that can be asked for their branches: one can have an address for pushes alone.
    pub fn sources(&self) -> Vec<&str> {
        let mut found: Vec<&str> = self.remotes().into_iter().collect();
        found.retain(|name| self.get(&format!("remote.{name}.url")).is_some());
        found
    }

    /// The name and the e-mail git has for a commit: those of the environment, else of the author, else of
    /// the user. Each is there only when the committer has one too.
    pub fn identity(&self) -> (Option<String>, Option<String>) {
        let env = |name: String| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        let of = |role: &str, what: &str| {
            env(format!(
                "GIT_{}_{}",
                role.to_uppercase(),
                what.to_uppercase()
            ))
            .or_else(|| self.get(&format!("{role}.{what}")).map(str::to_owned))
            .or_else(|| self.get(&format!("user.{what}")).map(str::to_owned))
            .or_else(|| env("EMAIL".to_owned()).filter(|_| what == "email"))
        };
        let both = |what: &str| of("committer", what).and_then(|_| of("author", what));
        (both("name"), both("email"))
    }
}

/// A repository and what is checked out in it.
pub struct Checkout {
    pub repository: Repository,
    /// The last commit.
    pub head: Option<String>,
    pub branch: Option<String>,
}

impl Checkout {
    pub fn of(place: &Place) -> ApiResult<Checkout> {
        let Some(gitdir) = &place.gitdir else {
            return Ok(Checkout {
                repository: Repository::None,
                head: None,
                branch: None,
            });
        };
        let head = head(&Git::at(&place.root))?;
        Ok(Checkout {
            repository: match head {
                Some(_) => Repository::Ready,
                None => Repository::Empty,
            },
            head,
            branch: branch_of(gitdir),
        })
    }
}

/// The last commit, `None` in a repository without one.
pub fn head(git: &Git<'_>) -> ApiResult<Option<String>> {
    let out = git.ask(&["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
    match out.code {
        Some(0) => Ok(Some(out.line())),
        Some(1) => Ok(None),
        _ => Err(unreadable(&out)),
    }
}

pub fn no_repository() -> Coded {
    coded!(
        "git.refused.noRepository",
        json!({}),
        "This folder is not a git repository yet."
    )
}

pub fn no_remote() -> Coded {
    coded!(
        "git.refused.noRemote",
        json!({}),
        "This repository has no remote."
    )
}

fn detached() -> Coded {
    coded!(
        "git.refused.detached",
        json!({}),
        "No branch is checked out in this folder. Check out a branch first."
    )
}

/// Why no commit can be made in this folder now, whatever its files are.
pub fn stops_commit(git: &Git<'_>, place: &Place, checkout: &Checkout) -> ApiResult<Option<Coded>> {
    let Some(gitdir) = &place.gitdir else {
        return Ok(Some(no_repository()));
    };
    if let Some(began) = unfinished(gitdir) {
        return Ok(Some(began));
    }
    if checkout.branch.is_none() {
        return Ok(Some(detached()));
    }
    // A stash that was taken back can leave them too, and git commits no file until they are gone.
    let left = git.must(&["ls-files", "--unmerged", "-z"], None)?.text();
    let path = left.split('\0').find_map(|entry| entry.split_once('\t'));
    Ok(path.map(|(_, path)| {
        coded!(
            "git.refused.conflict",
            json!({ "path": path }),
            format!("{path} still has a conflict. Resolve it first.")
        )
    }))
}

/// What git began in the folder and did not end. A rebase stands on no branch, so it is told first.
fn unfinished(gitdir: &Path) -> Option<Coded> {
    let has = |names: &[&str]| names.iter().any(|name| gitdir.join(name).exists());
    if has(&["rebase-merge", "rebase-apply"]) {
        return Some(coded!(
            "git.refused.rebasing",
            json!({}),
            "A rebase is not finished in this folder. Finish or cancel it first."
        ));
    }
    if has(&["MERGE_HEAD"]) {
        return Some(coded!(
            "git.refused.merging",
            json!({}),
            "A merge is not finished in this folder. Finish or cancel it first."
        ));
    }
    has(&["CHERRY_PICK_HEAD", "REVERT_HEAD"]).then(|| {
        coded!(
            "git.refused.picking",
            json!({}),
            "A cherry-pick or a revert is not finished in this folder. Finish or cancel it first."
        )
    })
}

/// Where a push of the branch goes: to the branch it follows, else under its own name to the only remote
/// or to `chosen`. Else why there is no push. `chosen` comes with the request and is only compared with the
/// remotes of the repository, so git is given none but one of those (docs/inside.md section 9.1).
pub fn target(
    git: &Git<'_>,
    config: &Config,
    checkout: &Checkout,
    chosen: Option<&str>,
) -> ApiResult<Result<Target, Nowhere>> {
    let Some(branch) = &checkout.branch else {
        let why = match checkout.repository {
            Repository::None => no_repository(),
            _ => detached(),
        };
        return Ok(Err(why.into()));
    };
    let remotes = config.remotes();
    // A branch can follow another one of the folder, whose remote is `.`: that is no place to push to.
    let followed = config
        .get(&format!("branch.{branch}.remote"))
        .filter(|remote| remotes.contains(remote))
        .zip(
            config
                .get(&format!("branch.{branch}.merge"))
                .and_then(|name| name.strip_prefix("refs/heads/")),
        );
    if let Some(chosen) = chosen.filter(|_| !remotes.is_empty()) {
        if !remotes.contains(chosen) {
            let why = coded!(
                "git.refused.unknownRemote",
                json!({ "remote": chosen }),
                format!("This repository has no remote {chosen}.")
            );
            return Ok(Err(why.into()));
        }
        if let Some((follows, _)) = followed.filter(|(remote, _)| *remote != chosen) {
            let why = coded!(
                "git.refused.otherRemote",
                json!({ "branch": branch, "follows": follows, "remote": chosen }),
                format!("{branch} follows a branch of {follows}, not one of {chosen}.")
            );
            return Ok(Err(why.into()));
        }
    }
    let (remote, name) = match (followed, chosen, remotes.len()) {
        (Some((remote, name)), ..) => (remote.to_owned(), name.to_owned()),
        (None, _, 0) => return Ok(Err(no_remote().into())),
        (None, Some(chosen), _) => (chosen.to_owned(), branch.clone()),
        (None, None, 1) => (remotes.into_iter().collect(), branch.clone()),
        (None, None, _) => {
            let remotes: Vec<String> = remotes.into_iter().map(str::to_owned).collect();
            let named = remotes.join(", ");
            let why = coded!(
                "git.refused.severalRemotes",
                json!({ "branch": branch, "remotes": named }),
                format!(
                    "{branch} follows no branch of a remote yet, and this repository has several remotes: {named}."
                )
            );
            return Ok(Err(Nowhere { why, remotes }));
        }
    };
    if checkout.head.is_none() {
        let why = coded!(
            "git.refused.noCommit",
            json!({}),
            "This repository has no commit yet. Commit first, then push."
        );
        return Ok(Err(why.into()));
    }
    let follows = followed.is_some();
    let known = if follows {
        let own = format!("refs/heads/{branch}");
        let out = git.must(&["for-each-ref", "--format=%(upstream)", &own], None)?;
        out.line()
    } else {
        format!("refs/remotes/{remote}/{name}")
    };
    let (ahead, behind) = apart(git, &remote, &known)?;
    Ok(Ok(Target {
        remote,
        branch: name,
        follows,
        ahead,
        behind,
    }))
}

/// How many commits the folder has that the branch `known` of the remote does not, and the other way
/// round. A branch the remote does not have yet gets all that none of its other branches has.
fn apart(git: &Git<'_>, remote: &str, known: &str) -> ApiResult<(u32, u32)> {
    if !known.is_empty() && git.ask(&["rev-parse", "--verify", "-q", known]).ok {
        return sides(git, "HEAD", known);
    }
    let remotes = format!("--remotes={remote}");
    let out = git.must(&["rev-list", "--count", "HEAD", "--not", &remotes], None)?;
    Ok((number(&out.line())?, 0))
}

pub fn number(text: &str) -> ApiResult<u32> {
    text.trim().parse().map_err(internal)
}

/// How many commits `one` has that `other` does not, and the other way round.
pub fn sides(git: &Git<'_>, one: &str, other: &str) -> ApiResult<(u32, u32)> {
    let range = format!("{one}...{other}");
    let out = git.must(&["rev-list", "--left-right", "--count", &range, "--"], None)?;
    let line = out.line();
    let (left, right) = line.split_once('\t').ok_or_else(|| internal(()))?;
    Ok((number(left)?, number(right)?))
}

/// How a file of the folder differs from the last commit, and whether git does not know it yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Differs {
    pub how: Change,
    pub is_new: bool,
}

/// The files of the folder that differ from the last commit, or those of `only`: as they stand, whatever
/// of them is staged.
pub fn differing(git: &Git<'_>, only: Option<&[String]>) -> ApiResult<BTreeMap<String, Differs>> {
    let mut args = vec![
        "--literal-pathspecs",
        "status",
        "--porcelain=v2",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        // A submodule differs when it is at another commit: no commit takes what changed inside of it.
        "--ignore-submodules=dirty",
    ];
    if let Some(only) = only
        && only.iter().map(|path| path.len() + 3).sum::<usize>() < NAMED
    {
        args.push("--");
        args.extend(only.iter().map(String::as_str));
    }
    let out = git.must(&args, None)?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut found = BTreeMap::new();
    let mut unsure: Vec<(String, String, bool)> = Vec::new();
    for entry in text.split('\0') {
        let Some((kind, rest)) = entry.split_once(' ') else {
            continue;
        };
        let new = |how| Differs { how, is_new: false };
        match kind {
            // A repository of its own inside the folder ends with a stroke. It is none of the files.
            "?" if !rest.ends_with('/') => {
                let how = Change::Added;
                found.insert(rest.to_owned(), Differs { how, is_new: true });
            }
            "u" => {
                if let Some(path) = rest.splitn(10, ' ').nth(9) {
                    found.insert(path.to_owned(), new(Change::Conflict));
                }
            }
            "1" => {
                let parts: Vec<&str> = rest.splitn(8, ' ').collect();
                let [states, _, mode, _, own_mode, last, _, path] = parts[..] else {
                    continue;
                };
                let (staged, folder) = states.split_at(1);
                match (staged, folder) {
                    // It was staged, and is gone again.
                    ("A", "D") => {}
                    ("A", _) | (".", "A") => {
                        found.insert(path.to_owned(), new(Change::Added));
                    }
                    (_, "D") => {
                        found.insert(path.to_owned(), new(Change::Deleted));
                    }
                    (".", _) | (_, ".") if staged != "D" => {
                        found.insert(path.to_owned(), new(Change::Modified));
                    }
                    // What is staged says nothing of the file in the folder.
                    _ => {
                        let is_other = own_mode != "000000" && own_mode != mode;
                        unsure.push((path.to_owned(), last.to_owned(), is_other));
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(only) = only {
        let only: HashSet<&String> = only.iter().collect();
        found.retain(|path, _| only.contains(path));
        unsure.retain(|(path, ..)| only.contains(path));
    }
    for (path, last, is_other) in unsure {
        let is_new = found.remove(&path).is_some_and(|known| known.is_new);
        let how = match hash(git, &path)? {
            None => Change::Deleted,
            Some(own) if own == last && !is_other => continue,
            Some(_) => Change::Modified,
        };
        found.insert(path, Differs { how, is_new });
    }
    Ok(found)
}

/// The files git tracks that are not as in the last commit, in the folder or in the index, by name. One
/// that was staged and stands in the folder as before is among them: a merge begins with neither.
pub fn uncommitted(git: &Git<'_>) -> ApiResult<Vec<String>> {
    let args = [
        "status",
        "--porcelain=v2",
        "-z",
        "--no-renames",
        "--untracked-files=no",
        "--ignore-submodules=dirty",
    ];
    let text = git.must(&args, None)?.text();
    let mut found: Vec<String> = text
        .split('\0')
        .filter_map(|entry| {
            let (kind, rest) = entry.split_once(' ')?;
            // The path stands behind seven fields, and behind nine where a merge left it.
            let fields = match kind {
                "1" => 7,
                "u" => 9,
                _ => return None,
            };
            rest.splitn(fields + 1, ' ').nth(fields).map(str::to_owned)
        })
        .collect();
    found.sort();
    Ok(found)
}

/// The name git would give what stands at `path` now: the content of a file, or the place a link names.
/// `None` when neither is there.
pub fn hash(git: &Git<'_>, path: &str) -> ApiResult<Option<String>> {
    let full = git.folder().join(path);
    let out = match fs::symlink_metadata(&full) {
        Ok(meta) if meta.is_symlink() => {
            let to = fs::read_link(&full).map_err(internal)?;
            let to = to.to_string_lossy().into_owned();
            git.must(&["hash-object", "--stdin"], Some(to.as_bytes()))?
        }
        Ok(meta) if meta.is_file() => git.must(&["hash-object", "--", path], None)?,
        _ => return Ok(None),
    };
    Ok(Some(out.line()))
}

/// `git.status`.
pub fn status(place: &Place, only: Option<&[String]>) -> ApiResult<Value> {
    let git = Git::at(&place.root);
    let checkout = Checkout::of(place)?;
    let config = Config::of(&git)?;
    let (name, email) = config.identity();
    let (target, push, remotes) = match target(&git, &config, &checkout, None)? {
        Ok(target) => (Some(target), None, Vec::new()),
        Err(nowhere) => (None, Some(nowhere.why), nowhere.remotes),
    };
    let mut files = Vec::new();
    if checkout.repository != Repository::None && only.is_none_or(|only| !only.is_empty()) {
        let found = differing(&git, only)?.into_iter();
        files.extend(found.map(|(path, differs)| GitFile {
            path,
            status: differs.how,
        }));
    }
    let more = files.len().saturating_sub(SHOWN);
    files.truncate(SHOWN);
    let status = Status {
        repository: checkout.repository,
        refused: Refused {
            commit: stops_commit(&git, place, &checkout)?,
            push,
        },
        branch: checkout.branch,
        target,
        remotes,
        name,
        email,
        files,
        more,
    };
    serde_json::to_value(status).map_err(internal)
}
