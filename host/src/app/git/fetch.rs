//! `git.fetch` (docs/desktop.md section 9.1): the branches of the remotes as they are there now. What it
//! writes is what git keeps of the remotes: never the folder, and never a branch of the person.
use super::{
    Place,
    push::{DENIED, LIMIT, ssh},
    read::{Config, no_remote, no_repository},
    record,
    run::{Done, Git, limit, unreadable, without_hooks},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
    journal::branch_of,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Instant};

/// What git, ssh and curl say when nobody answered at the address of a remote.
const UNREACHABLE: &[&str] = &[
    "Could not read from remote repository",
    "Could not resolve host",
    "does not appear to be a git repository",
    "unable to access '",
    "unable to connect to ",
];

/// Asks every remote, the one that the checked-out branch follows first. When one fails the others are
/// asked all the same, and the failure is told at the end.
pub fn fetch(place: &Place) -> ApiResult<Value> {
    let Some(gitdir) = &place.gitdir else {
        return Err(refuse(ErrorKind::Conflict, no_repository()));
    };
    let git = Git::at(&place.root);
    let config = Config::of(&git)?;
    let mut remotes = config.sources();
    if remotes.is_empty() {
        return Err(refuse(ErrorKind::Conflict, no_remote()));
    }
    let followed = branch_of(gitdir).and_then(|branch| {
        config
            .get(&format!("branch.{branch}.remote"))
            .map(str::to_owned)
    });
    remotes.sort_by_key(|remote| Some(*remote) != followed.as_deref());
    let before = kept(&git)?;
    let until = Instant::now() + limit(LIMIT);
    let mut failure = None;
    for remote in remotes {
        let done = ask(place, &config, remote, &branches(&git, remote)?, until)?;
        if !done.is_ok() {
            failure.get_or_insert_with(|| failed(remote, &done));
        }
    }
    if let Some(failure) = failure {
        return Err(failure);
    }
    let after = kept(&git)?;
    let moved = (after.iter()).filter(|(name, commit)| before.get(*name) != Some(*commit));
    let gone = before.keys().filter(|name| !after.contains_key(*name));
    Ok(json!({ "fetched": record::now(), "changed": moved.count() + gone.count() }))
}

/// Asks one remote for `refs`, until `until`.
pub fn ask(
    place: &Place,
    config: &Config,
    remote: &str,
    refs: &[String],
    until: Instant,
) -> ApiResult<Done> {
    let mut args = without_hooks(&[
        "fetch",
        "--prune",
        "--no-recurse-submodules",
        // What the configuration says of other places counts for nothing here.
        "--refmap=",
        "--",
        remote,
    ]);
    args.extend(refs.iter().map(String::as_str));
    let mut asks = Git::at(&place.root);
    if let Some(ssh) = ssh(config) {
        asks = asks.with("GIT_SSH_COMMAND", ssh);
    }
    asks.act(&args, None, until.saturating_duration_since(Instant::now()))
}

/// The branches of a remote that the repository keeps, as the configuration says it. Of a remote that is
/// mirrored, or says nothing, all of them are kept where git usually has them: a mirror would write over
/// the branches of the person.
fn branches(git: &Git<'_>, remote: &str) -> ApiResult<Vec<String>> {
    let key = format!("remote.{remote}.fetch");
    let out = git.ask(&["config", "--null", "--get-all", &key]);
    if !out.ok && out.code != Some(1) {
        return Err(unreadable(&out));
    }
    let text = out.text();
    let is_kept = |refs: &&str| {
        let into = refs.split_once(':').map(|(_, into)| into);
        refs.starts_with('^') || into.is_some_and(|into| into.starts_with("refs/remotes/"))
    };
    let mut refs: Vec<String> = text
        .split('\0')
        .filter(is_kept)
        .map(str::to_owned)
        .collect();
    if refs.iter().all(|refs| refs.starts_with('^')) {
        refs.push(format!("+refs/heads/*:refs/remotes/{remote}/*"));
    }
    Ok(refs)
}

/// What the repository keeps of its remotes: each branch, and its commit.
fn kept(git: &Git<'_>) -> ApiResult<BTreeMap<String, String>> {
    let args = [
        "for-each-ref",
        "--format=%(symref)%00%(refname)%00%(objectname)",
        "refs/remotes",
    ];
    let text = git.must(&args, None)?.text();
    let refs = text.lines().filter_map(|line| {
        let (name, commit) = line.strip_prefix('\0')?.split_once('\0')?;
        Some((name.to_owned(), commit.to_owned()))
    });
    Ok(refs.collect())
}

/// Why git got nothing from a remote.
pub fn failed(remote: &str, done: &Done) -> ApiError {
    if done.is_late {
        return refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.fetchLate",
                json!({}),
                "The remote did not answer within 60 seconds, so LEMON stopped the fetch."
            ),
        );
    }
    let lines = done.last_lines();
    let args = json!({ "remote": remote, "lines": lines });
    let errors = String::from_utf8_lossy(&done.stderr);
    let says = |all: &[&str]| all.iter().any(|words| errors.contains(words));
    // git ends with the same words when nobody answered and when it was not let in.
    let said = if says(DENIED) {
        coded!(
            "git.refused.fetchDenied",
            args,
            format!("{remote} does not let git in:\n{lines}")
        )
    } else if says(UNREACHABLE) {
        coded!(
            "git.refused.unreachable",
            args,
            format!("{remote} cannot be reached:\n{lines}")
        )
    } else {
        coded!(
            "git.refused.fetchFailed",
            args,
            format!("git could not fetch from {remote}:\n{lines}")
        )
    };
    refuse(ErrorKind::Conflict, said)
}
