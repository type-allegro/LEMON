//! `git.branches` (docs/desktop.md section 9.1): the branches that have commits which the checked-out one
//! lacks, those of the repository and those of its remotes as the last fetch left them. Nothing here
//! changes anything or asks a remote.
use super::{
    Place, merge,
    read::{Checkout, Config, no_remote, no_repository, number, sides},
    run::Git,
};
use crate::{
    api::ApiResult,
    app::{App, model::CallState, state, store},
    coded::Coded,
    journal::{Shared, canon_lenient, internal, tree_path},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    thread,
    time::UNIX_EPOCH,
};

/// The branches of one answer.
const MOST: usize = 200;
/// How many processes count the commits of a branch at a time, where git cannot count for all in one.
const AT_ONCE: usize = 8;

/// A branch as the window and git call it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    /// `topic`, or `origin/topic` for one of a remote.
    pub name: String,
    /// `refs/heads/topic`
    pub full: String,
    pub remote: Option<String>,
    pub commit: String,
}

#[derive(Serialize)]
struct Worktree {
    path: String,
    call: Option<String>,
    run: Option<String>,
}

#[derive(Serialize)]
struct Branch {
    name: String,
    remote: Option<String>,
    commit: String,
    title: String,
    at: i64,
    ahead: u32,
    behind: u32,
    worktree: Option<Worktree>,
}

#[derive(Serialize)]
struct Refused {
    apply: Option<Coded>,
    fetch: Option<Coded>,
}

#[derive(Serialize)]
struct Branches {
    into: Option<String>,
    branches: Vec<Branch>,
    more: usize,
    fetched: Option<i64>,
    refused: Refused,
}

/// Every branch of the repository and of its remotes. The window names a branch by `name` alone, and what
/// it sends is only compared with these: git is given the commit.
pub fn all(git: &Git<'_>, config: &Config) -> ApiResult<Vec<Named>> {
    let args = [
        "for-each-ref",
        "--format=%(refname)%00%(objectname)%00%(symref)",
        "refs/heads",
        "refs/remotes",
    ];
    let text = git.must(&args, None)?.text();
    let refs = text.lines().filter_map(|line| {
        let mut parts = line.split('\0');
        let (full, commit) = (parts.next()?, parts.next()?);
        // `origin/HEAD` only says which of the others is the first one.
        parts.next()?.is_empty().then_some((full, commit))
    });
    let refs: Vec<(&str, &str)> = refs.collect();
    let own: HashSet<&str> = (refs.iter())
        .filter_map(|(full, _)| full.strip_prefix("refs/heads/"))
        .collect();
    let remotes = config.remotes();
    Ok(refs
        .iter()
        .map(|(full, commit)| {
            let below = full.strip_prefix("refs/remotes/");
            Named {
                name: match below {
                    // git has a branch `origin/topic` of the repository before the one of the remote.
                    Some(name) if own.contains(name) => format!("remotes/{name}"),
                    Some(name) => name.to_owned(),
                    None => full.trim_start_matches("refs/heads/").to_owned(),
                },
                remote: below.map(|name| remote_of(&remotes, name).to_owned()),
                full: (*full).to_owned(),
                commit: (*commit).to_owned(),
            }
        })
        .collect())
}

/// The remote whose branch is kept as `name`. The name of a remote can have a stroke too.
fn remote_of<'a>(remotes: &BTreeSet<&str>, name: &'a str) -> &'a str {
    let is_of = |remote: &&&str| {
        name.strip_prefix(**remote)
            .is_some_and(|rest| rest.starts_with('/'))
    };
    match remotes.iter().filter(is_of).map(|of| of.len()).max() {
        Some(length) => &name[..length],
        None => name.split('/').next().unwrap_or(name),
    }
}

/// `git.branches`.
pub fn list(app: &App, journal: &Shared, place: &Place, now: i64) -> ApiResult<Value> {
    let git = Git::at(&place.root);
    let checkout = Checkout::of(place)?;
    let config = Config::of(&git)?;
    let mut answer = Branches {
        branches: Vec::new(),
        more: 0,
        fetched: place.gitdir.as_deref().and_then(fetched),
        refused: Refused {
            apply: merge::stops(&git, place, &checkout)?,
            fetch: match place.gitdir {
                None => Some(no_repository()),
                Some(_) => config.sources().is_empty().then(no_remote),
            },
        },
        into: checkout.branch,
    };
    if let Some(own) = &checkout.head {
        let found = lacking(&git, &config, own)?;
        answer.more = found.len().saturating_sub(MOST);
        answer.branches = told(app, journal, place, (&git, own), &found, now)?;
    }
    serde_json::to_value(answer).map_err(internal)
}

/// When git asked a remote last. It empties the file when it begins to ask, so one without a line is of
/// a fetch that failed.
fn fetched(gitdir: &Path) -> Option<i64> {
    let meta = fs::metadata(gitdir.join("FETCH_HEAD")).ok()?;
    let at = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    (meta.len() > 0).then(|| i64::try_from(at.as_millis()).ok())?
}

/// A branch with something new, and its newest commit.
struct Newer {
    of: Named,
    at: i64,
    title: String,
    worktree: Option<PathBuf>,
}

/// The branches that have a commit which `own` does not have, the newest first.
fn lacking(git: &Git<'_>, config: &Config, own: &str) -> ApiResult<Vec<Newer>> {
    let mut names: HashMap<String, Named> = (all(git, config)?.into_iter())
        .map(|named| (named.full.clone(), named))
        .collect();
    let lacks = format!("--no-merged={own}");
    let args = [
        "for-each-ref",
        &lacks,
        "--sort=refname",
        "--sort=-committerdate",
        "--format=%(refname)%00%(committerdate:unix)%00%(worktreepath)%00%(contents:subject)",
        "refs/heads",
        "refs/remotes",
    ];
    let text = git.must(&args, None)?.text();
    let newer = text.lines().filter_map(|line| {
        let mut parts = line.splitn(4, '\0');
        let of = names.remove(parts.next()?)?;
        let at = parts.next()?.parse::<i64>().ok()? * 1000;
        let worktree = parts.next().filter(|path| !path.is_empty());
        Some(Newer {
            of,
            at,
            worktree: worktree.map(PathBuf::from).filter(|path| path.is_dir()),
            title: parts.next()?.to_owned(),
        })
    });
    Ok(newer.collect())
}

/// The first of `found` with their numbers, and with who works on them.
fn told(
    app: &App,
    journal: &Shared,
    place: &Place,
    (git, own): (&Git<'_>, &str),
    found: &[Newer],
    now: i64,
) -> ApiResult<Vec<Branch>> {
    let found = &found[..found.len().min(MOST)];
    let numbers = apart(git, own, found)?;
    let mut working = match found.iter().any(|one| one.worktree.is_some()) {
        true => working(app, journal, place, now)?,
        false => HashMap::new(),
    };
    Ok(found
        .iter()
        .zip(numbers)
        .map(|(one, (ahead, behind))| Branch {
            name: one.of.name.clone(),
            remote: one.of.remote.clone(),
            commit: one.of.commit.clone(),
            title: one.title.clone(),
            at: one.at,
            ahead,
            behind,
            worktree: one.worktree.as_ref().map(|path| {
                let path = canon_lenient(path);
                let Work { call, run } = working.remove(&path).unwrap_or_default();
                Worktree {
                    path: path.to_string_lossy().into_owned(),
                    call,
                    run,
                }
            }),
        })
        .collect())
}

/// Who works in a folder: the conversation whose agent has a turn there or waits for an answer, and the Run
/// whose copy it is.
#[derive(Default)]
struct Work {
    call: Option<String>,
    run: Option<String>,
}

/// The folders of a project in which LEMON knows of work.
fn working(
    app: &App,
    journal: &Shared,
    place: &Place,
    now: i64,
) -> ApiResult<HashMap<PathBuf, Work>> {
    let mut calls = state::list(app, journal, Some(&place.project), now)?;
    calls.retain(|call| matches!(call.state, CallState::Working | CallState::Waiting));
    journal.with(|j| {
        let db = j.db();
        let mut found: HashMap<_, Work> = HashMap::new();
        for (path, run) in store::copies(db, &place.project).map_err(internal)? {
            let at = found.entry(canon_lenient(Path::new(&path))).or_default();
            at.run = Some(run);
        }
        // The last call comes first, and keeps the place.
        for call in calls {
            let Some(session) = call.session else {
                continue;
            };
            if let Some(tree) = store::tree_of(db, session).map_err(internal)? {
                let at = found.entry(tree_path(&place.root, &tree)).or_default();
                at.call.get_or_insert(call.id);
            }
        }
        Ok(found)
    })
}

/// How many commits each branch has that `own` lacks, and the other way round.
fn apart(git: &Git<'_>, own: &str, found: &[Newer]) -> ApiResult<Vec<(u32, u32)>> {
    if found.is_empty() {
        return Ok(Vec::new());
    }
    let format = format!("--format=%(refname)%00%(ahead-behind:{own})");
    let names: Vec<&str> = found.iter().map(|one| one.of.full.as_str()).collect();
    let args = ["for-each-ref", &format, "--stdin"];
    let out = git.ask_of(&args, Some((names.join("\n") + "\n").as_bytes()));
    if out.ok {
        let text = out.text();
        let told = text.lines().filter_map(|line| {
            let (name, numbers) = line.split_once('\0')?;
            let (ahead, behind) = numbers.split_once(' ')?;
            Some((name, (number(ahead).ok()?, number(behind).ok()?)))
        });
        let told: HashMap<&str, (u32, u32)> = told.collect();
        if let Some(all) = names.iter().map(|name| told.get(name).copied()).collect() {
            return Ok(all);
        }
    }
    // git before 2.41 counts for one branch at a time.
    let part = found.len().div_ceil(AT_ONCE);
    let count = |one: &Newer| sides(git, &one.of.commit, own);
    thread::scope(|scope| {
        let parts: Vec<_> = (found.chunks(part))
            .map(|part| scope.spawn(move || part.iter().map(count).collect::<Vec<_>>()))
            .collect();
        parts
            .into_iter()
            .flat_map(|part| part.join().unwrap_or_else(|_| vec![Err(internal(()))]))
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_remote_of_a_branch_is_the_longest_name_that_fits() {
        let remotes = BTreeSet::from(["origin", "team", "team/web"]);
        for (name, remote) in [
            ("origin/topic", "origin"),
            ("origin/team/web", "origin"),
            ("team/web/topic", "team/web"),
            ("team/webs/topic", "team"),
            ("gone/topic", "gone"),
            ("trunk", "trunk"),
        ] {
            assert_eq!(remote_of(&remotes, name), remote, "{name}");
        }
    }
}
