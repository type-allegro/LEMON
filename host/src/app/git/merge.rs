//! `branch.preview`, `branch.apply` and `git.pull` (docs/desktop.md section 9.1): what bringing a branch
//! into the checked-out one would do, and doing it, whole or not at all.
//!
//! The preview works beside the folder and the index of the person. The merge itself is the one of git in
//! the folder, because the hooks and the signing of a repository need it. So everything that can stop it is
//! looked at before, and `put_back` takes back what a merge that failed after that has written. A merge
//! commit is made in git's own name; where git has none, in the one the request brings, which the
//! repository keeps from then on.
use super::{
    Place,
    branch::{Named, all},
    commit::Who,
    fetch,
    first::Scratch,
    push::LIMIT as REMOTE,
    read::{Checkout, Config, SHOWN, hash, head, number, stops_commit, target, uncommitted},
    record,
    run::{Done, Git, limit, unreadable, without_hooks},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    app::changes::ChangedPath,
    coded,
    coded::Coded,
    coderun::{
        files,
        git::{self as engine, Blob, BlobKind, FileChange, Look},
        held::SHORT,
        names::Names,
    },
    domain,
    journal::{Shared, internal, person},
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    path::Path,
    time::{Duration, Instant},
};

/// The hooks of a repository can check all of it.
const LIMIT: Duration = Duration::from_secs(10 * 60);
/// The commits of one preview.
const COMMITS: usize = 200;
/// The files a sentence names.
const NAMED: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum How {
    /// The checked-out branch only moves to the newest commit of the other one.
    Forward,
    Merge,
    /// There was nothing to bring in.
    None,
}

#[derive(Serialize)]
struct Commit {
    commit: String,
    title: String,
    author: String,
    at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    branch: String,
    into: String,
    digest: String,
    how: How,
    commits: Vec<Commit>,
    more_commits: usize,
    files: Vec<ChangedPath>,
    more_files: usize,
    conflicts: Vec<String>,
    refused: Option<Coded>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Applied {
    branch: String,
    into: String,
    how: How,
    commit: String,
    commits: u32,
    files: Vec<ChangedPath>,
    more_files: usize,
}

/// The checked-out branch and its newest commit.
struct Base {
    into: String,
    own: String,
}

/// What a branch would bring into the checked-out one.
struct Coming {
    base: Base,
    branch: Named,
    how: How,
    commits: u32,
    /// What the folder would get. With a conflict there is no result: then it is what the branch itself
    /// changed since both were one.
    files: Vec<FileChange>,
    conflicts: Vec<String>,
}

fn conflict(why: Coded) -> ApiError {
    refuse(ErrorKind::Conflict, why)
}

/// Some files in a sentence.
fn listed(paths: &[String]) -> String {
    let mut text = paths[..paths.len().min(NAMED)].join(", ");
    if paths.len() > NAMED {
        text.push_str(", …");
    }
    text
}

/// Why no branch at all can be brought into this folder now.
pub fn stops(git: &Git<'_>, place: &Place, checkout: &Checkout) -> ApiResult<Option<Coded>> {
    if place.gitdir.is_some() && checkout.head.is_none() {
        return Ok(Some(coded!(
            "branch.refused.noCommit",
            json!({}),
            "This repository has no commit yet, so no branch can be applied to it."
        )));
    }
    if let Some(why) = stops_commit(git, place, checkout)? {
        return Ok(Some(why));
    }
    Ok(changed(&uncommitted(git)?))
}

fn changed(paths: &[String]) -> Option<Coded> {
    let paths = (!paths.is_empty()).then(|| listed(paths))?;
    Some(coded!(
        "branch.refused.changed",
        json!({ "paths": paths }),
        format!(
            "These files have changes that are not committed: {paths}. Commit or undo them first."
        )
    ))
}

fn base(git: &Git<'_>, place: &Place) -> ApiResult<Base> {
    let checkout = Checkout::of(place)?;
    if checkout.branch.is_none() || checkout.head.is_none() {
        let why = stops(git, place, &checkout)?;
        return Err(why.map_or_else(|| internal(()), conflict));
    }
    Ok(Base {
        into: checkout.branch.unwrap_or_default(),
        own: checkout.head.unwrap_or_default(),
    })
}

/// The branch the window calls `name`.
pub fn find(git: &Git<'_>, name: &str) -> ApiResult<Named> {
    let mut known = all(git, &Config::of(git)?)?.into_iter();
    known.find(|branch| branch.name == name).ok_or_else(|| {
        refuse(
            ErrorKind::NotFound,
            coded!(
                "branch.refused.unknown",
                json!({ "branch": name }),
                format!("This repository has no branch {name}.")
            ),
        )
    })
}

/// Names the branch, the checked-out one and the newest commit of each.
fn digest(base: &Base, branch: &Named) -> String {
    let of = [&base.into, &base.own, &branch.full, &branch.commit].map(String::as_str);
    domain::digest(of.join("\0").as_bytes())
}

/// What bringing `branch` in would do. It writes nothing but objects that no branch names.
fn look(journal: &Shared, place: &Place, base: Base, branch: Named) -> ApiResult<Coming> {
    let git = Git::at(&place.root);
    let (own, theirs, into) = (&base.own, &branch.commit, &base.into);
    let shared = git.ask(&["merge-base", "--all", own, theirs]);
    let text = shared.text();
    let bases: Vec<&str> = match shared.code {
        Some(0) => text.lines().collect(),
        Some(1) => {
            return Err(conflict(coded!(
                "branch.refused.unrelated",
                json!({ "branch": branch.name, "into": into }),
                format!(
                    "{} and {into} have no commit in common, so git does not merge them.",
                    branch.name
                )
            )));
        }
        _ => return Err(unreadable(&shared)),
    };
    if bases.contains(&theirs.as_str()) {
        return Err(conflict(coded!(
            "branch.refused.nothingNew",
            json!({ "branch": branch.name, "into": into }),
            format!("{into} has every commit of {} already.", branch.name)
        )));
    }
    let is_forward = bases.contains(&own.as_str());
    let merged = match is_forward {
        true => Ok(theirs.clone()),
        false => merged(journal, place, &bases, own, theirs)?,
    };
    let (files, conflicts) = match merged {
        Ok(result) => (engine::diff_files(&place.root, own, &result), Vec::new()),
        Err(conflicts) => (engine::diff_files(&place.root, bases[0], theirs), conflicts),
    };
    let range = format!("{own}..{theirs}");
    let commits = git.must(&["rev-list", "--count", &range, "--"], None)?;
    Ok(Coming {
        how: match is_forward {
            true => How::Forward,
            false => How::Merge,
        },
        commits: number(&commits.line())?,
        files: files.map_err(internal)?,
        conflicts,
        base,
        branch,
    })
}

/// The tree a merge of two commits gives, or the files git cannot merge. It is made in a folder of the
/// host's own: a program that the person set for merges of some files gets its files there.
fn merged(
    journal: &Shared,
    place: &Place,
    bases: &[&str],
    own: &str,
    theirs: &str,
) -> ApiResult<Result<String, Vec<String>>> {
    let scratch = Scratch::new(journal)?;
    let gitdir = place.gitdir.as_deref().ok_or_else(|| internal(()))?;
    let folder = scratch.path().join("folder");
    fs::create_dir(&folder).map_err(internal)?;
    let git = Git::at(&folder).with("GIT_DIR", gitdir);
    let args = [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        own,
        theirs,
    ];
    let out = git.ask(&args);
    let text = out.text();
    let mut parts = text.split('\0').filter(|part| !part.is_empty());
    let tree = parts.next().unwrap_or("").to_owned();
    match out.code {
        Some(0) => Ok(Ok(tree)),
        Some(1) => Ok(Err(plain(parts, own, theirs))),
        // git before 2.38 does not know this way, and answers how the older one is used.
        Some(129) => {
            let git = git
                .with("GIT_WORK_TREE", &folder)
                .with("GIT_INDEX_FILE", scratch.index());
            merged_beside(&git, bases, own, theirs)
        }
        _ => Err(unreadable(&out)),
    }
}

/// As `merged`, for an older git: `git` has an index and an empty folder of its own, where it takes a
/// file that is not there for one that did not change.
fn merged_beside(
    git: &Git<'_>,
    bases: &[&str],
    own: &str,
    theirs: &str,
) -> ApiResult<Result<String, Vec<String>>> {
    git.must(&without_hooks(&["read-tree", own]), None)?;
    let args = [&["merge-recursive"], bases, &["--", own, theirs]].concat();
    let out = git.ask(&without_hooks(&args));
    match out.code {
        Some(0) => {
            let tree = git.must(&without_hooks(&["write-tree"]), None)?;
            Ok(Ok(tree.line()))
        }
        Some(1) => Ok(Err(unmerged(git, own, theirs)?)),
        _ => Err(unreadable(&out)),
    }
}

fn unmerged(git: &Git<'_>, own: &str, theirs: &str) -> ApiResult<Vec<String>> {
    let text = git.must(&["ls-files", "--unmerged", "-z"], None)?.text();
    let paths = text.split('\0').filter_map(|entry| entry.split_once('\t'));
    Ok(plain(paths.map(|(_, path)| path), own, theirs))
}

/// The files of a conflict as a person knows them. Where one side has a file and the other a folder, git
/// calls the file after its side: `docs~4f1c…`.
fn plain<'a>(paths: impl Iterator<Item = &'a str>, own: &str, theirs: &str) -> Vec<String> {
    let ends = [own, theirs].map(|side| format!("~{side}"));
    let plain = paths.map(|path| {
        let cut = ends.iter().find_map(|end| path.rfind(end.as_str()));
        path[..cut.unwrap_or(path.len())].to_owned()
    });
    plain.collect::<BTreeSet<_>>().into_iter().collect()
}

/// Why this branch cannot be brought in now, `who` being what the request says of the person.
fn refusal(git: &Git<'_>, place: &Place, coming: &Coming, who: &Who) -> ApiResult<Option<Coded>> {
    let checkout = Checkout::of(place)?;
    if let Some(why) = stops_commit(git, place, &checkout)? {
        return Ok(Some(why));
    }
    if !coming.conflicts.is_empty() {
        return Ok(Some(conflicts(coming, &coming.conflicts)));
    }
    let mut own = uncommitted(git)?;
    own.extend(unwatched(git, &coming.files)?);
    own.sort();
    own.dedup();
    if let Some(why) = changed(&own) {
        return Ok(Some(why));
    }
    let others = in_the_way(&place.root, &coming.files);
    if !others.is_empty() {
        let (branch, paths) = (&coming.branch.name, listed(&others));
        return Ok(Some(coded!(
            "branch.refused.inTheWay",
            json!({ "branch": branch, "paths": paths }),
            format!(
                "{branch} adds files where others stand that git does not track: {paths}. Move or delete them first."
            )
        )));
    }
    if coming.how == How::Merge && who.check(&Config::of(git)?).is_err() {
        return Ok(Some(coded!(
            "branch.refused.identity",
            json!({}),
            "git has no name or no e-mail for a merge commit here. Give both."
        )));
    }
    Ok(None)
}

fn conflicts(coming: &Coming, paths: &[String]) -> Coded {
    let (branch, into, paths) = (&coming.branch.name, &coming.base.into, listed(paths));
    coded!(
        "branch.refused.conflicts",
        json!({ "branch": branch, "into": into, "paths": paths }),
        format!("{branch} and {into} conflict in: {paths}. Nothing was changed.")
    )
}

/// Those of `files` that differ from the last commit although `git status` is silent: git was told not to
/// look at them, and a merge would write over them.
fn unwatched(git: &Git<'_>, files: &[FileChange]) -> ApiResult<Vec<String>> {
    let text = git.must(&["ls-files", "-v", "-z"], None)?.text();
    let told = text.split('\0').filter_map(|entry| {
        let (tag, path) = entry.split_once(' ')?;
        (tag == "S" || tag.chars().all(char::is_lowercase)).then_some(path)
    });
    let told: HashSet<&str> = told.collect();
    let mut found = Vec::new();
    for file in files
        .iter()
        .filter(|file| told.contains(file.path.as_str()))
    {
        let own = hash(git, &file.path)?;
        if own.is_some() && own != file.from.as_ref().map(|blob| blob.id.clone()) {
            found.push(file.path.clone());
        }
    }
    Ok(found)
}

/// What stands where `files` adds one, and is no file of the last commit. git itself would write over those
/// it ignores.
fn in_the_way(root: &Path, files: &[FileChange]) -> Vec<String> {
    let names = Names::of(root, files.iter().map(|file| root.join(&file.path)));
    let gone = files.iter().filter(|file| file.to.is_none());
    let gone: HashSet<&str> = gone.map(|file| file.path.as_str()).collect();
    let stands = |path: &str| {
        let full = root.join(path);
        let meta = fs::symlink_metadata(&full).ok();
        meta.filter(|_| !gone.contains(path) && !names.taken(&full))
    };
    let mut found = BTreeSet::new();
    let mut above = HashSet::new();
    for file in files.iter().filter(|file| file.from.is_none()) {
        // What stands in the folder of a submodule is a repository of its own, which git leaves alone.
        if (file.to.as_ref()).is_some_and(|to| to.kind == BlobKind::Submodule) {
            continue;
        }
        if stands(&file.path).is_some_and(|meta| !meta.is_dir() || holds(root, &file.path, &gone)) {
            found.insert(file.path.clone());
        }
        let mut path = file.path.as_str();
        while let Some((folder, _)) = path.rsplit_once('/')
            && above.insert(folder)
        {
            if stands(folder).is_some_and(|meta| !meta.is_dir()) {
                found.insert(folder.to_owned());
            }
            path = folder;
        }
    }
    found.into_iter().collect()
}

/// Whether a folder has a file that is not among `gone`.
fn holds(root: &Path, folder: &str, gone: &HashSet<&str>) -> bool {
    let entries = fs::read_dir(root.join(folder)).into_iter().flatten();
    entries.flatten().any(|entry| {
        let path = format!("{folder}/{}", entry.file_name().to_string_lossy());
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => holds(root, &path, gone),
            _ => !gone.contains(path.as_str()),
        }
    })
}

fn shown(files: &[FileChange]) -> (Vec<ChangedPath>, usize) {
    let first = files.iter().take(SHOWN).map(|file| ChangedPath {
        path: file.path.clone(),
        status: file.status,
        added: file.added,
        removed: file.removed,
    });
    (first.collect(), files.len().saturating_sub(SHOWN))
}

/// `branch.preview`.
pub fn preview(journal: &Shared, place: &Place, name: &str) -> ApiResult<Value> {
    let git = Git::at(&place.root);
    let base = base(&git, place)?;
    let branch = find(&git, name)?;
    let coming = look(journal, place, base, branch)?;
    let commits = commits(&git, &coming)?;
    let (files, more_files) = shown(&coming.files);
    let preview = Preview {
        digest: digest(&coming.base, &coming.branch),
        how: coming.how,
        more_commits: (coming.commits as usize).saturating_sub(commits.len()),
        commits,
        files,
        more_files,
        refused: refusal(&git, place, &coming, &Who::default())?,
        conflicts: coming.conflicts,
        branch: coming.branch.name,
        into: coming.base.into,
    };
    serde_json::to_value(preview).map_err(internal)
}

/// The commits that come in, the newest first.
fn commits(git: &Git<'_>, coming: &Coming) -> ApiResult<Vec<Commit>> {
    let range = format!("{}..{}", coming.base.own, coming.branch.commit);
    let count = format!("--max-count={COMMITS}");
    let args = [
        "log",
        "-z",
        "--no-show-signature",
        "--format=%H%x00%ct%x00%an%x00%s",
        &count,
        &range,
        "--",
    ];
    let text = git.must(&args, None)?.text();
    let mut parts = text.split('\0');
    let mut found = Vec::new();
    while let (Some(commit), Some(at), Some(author), Some(title)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    {
        found.push(Commit {
            commit: commit.to_owned(),
            title: title.to_owned(),
            author: author.to_owned(),
            at: at.parse::<i64>().map_err(internal)? * 1000,
        });
    }
    Ok(found)
}

/// `branch.apply`: `seen` is the digest of the preview that the person saw.
pub fn apply(
    journal: &Shared,
    place: &Place,
    name: &str,
    seen: &str,
    who: &Who,
) -> ApiResult<Value> {
    // From here on no other part of LEMON writes in the folder, and the look at the project waits until
    // the merge is told: it would take the files for the person's own edits.
    let _away = person::keep_away(journal, &place.project);
    let git = Git::at(&place.root);
    let base = base(&git, place)?;
    let branch = find(&git, name)?;
    if digest(&base, &branch) != seen {
        let into = &base.into;
        return Err(conflict(coded!(
            "branch.refused.moved",
            json!({ "branch": name, "into": into }),
            format!("{name} or {into} changed since the preview. Preview again.")
        )));
    }
    let coming = look(journal, place, base, branch)?;
    let line = format!("git merge {}", record::word(name));
    bring(
        journal,
        place,
        &coming,
        (&line, &format!("merge {name}")),
        who,
    )
}

/// `git.pull`: the branch that a push goes to, asked of its remote and brought in like any other. `remote`
/// is the one the person chose, as for a push.
pub fn pull(journal: &Shared, place: &Place, remote: Option<&str>, who: &Who) -> ApiResult<Value> {
    let git = Git::at(&place.root);
    let into = base(&git, place)?.into;
    let config = Config::of(&git)?;
    let to = target(&git, &config, &Checkout::of(place)?, remote)?
        .map_err(|nowhere| conflict(nowhere.why))?;
    let own = format!("refs/heads/{into}");
    let args = ["for-each-ref", "--format=%(upstream)", &own];
    let kept = Some(git.must(&args, None)?.line());
    // A repository can keep only some branches of a remote. This one is asked for by its name.
    let kept = kept
        .filter(|kept| to.follows && kept.starts_with("refs/remotes/"))
        .unwrap_or_else(|| format!("refs/remotes/{}/{}", to.remote, to.branch));
    let refs = [format!("+refs/heads/{}:{kept}", to.branch)];
    let began = record::now();
    let until = Instant::now() + limit(REMOTE);
    let done = fetch::ask(place, &config, &to.remote, &refs, until)?;
    let is_missing = !done.is_ok();
    if is_missing {
        let errors = String::from_utf8_lossy(&done.stderr);
        if done.is_late || !errors.contains("couldn't find remote ref") {
            return Err(fetch::failed(&to.remote, &done));
        }
        // A remote that the person chose for a branch that follows none need not have it yet: then there
        // is nothing to bring (section 9.1).
        if to.follows || remote.is_none() {
            let (remote, branch) = (&to.remote, &to.branch);
            return Err(conflict(coded!(
                "git.refused.noRemoteBranch",
                json!({ "remote": remote, "branch": branch }),
                format!("{remote} has no branch {branch} yet. Push first.")
            )));
        }
    }

    let _away = person::keep_away(journal, &place.project);
    // Looked at once more: the remote may have taken a minute.
    let base = base(&git, place)?;
    let words = [&to.remote, &to.branch].map(|word| record::word(word));
    let line = format!("git pull {}", words.join(" "));
    if is_missing {
        let branch = format!("{}/{}", to.remote, to.branch);
        return nothing_new(journal, place, (&line, began), branch, base);
    }
    let mut known = all(&git, &config)?.into_iter();
    let theirs = known.find(|branch| branch.full == kept);
    let theirs = theirs.ok_or_else(|| internal(()))?;
    let known = git.ask(&["merge-base", "--is-ancestor", &theirs.commit, &base.own]);
    if known.ok {
        return nothing_new(journal, place, (&line, began), theirs.name, base);
    }
    let coming = look(journal, place, base, theirs)?;
    let action = format!("pull {} {}", to.remote, to.branch);
    bring(journal, place, &coming, (&line, &action), who)
}

/// The answer of a pull that had nothing to bring, told as the person's.
fn nothing_new(
    journal: &Shared,
    place: &Place,
    (line, began): (&str, i64),
    branch: String,
    base: Base,
) -> ApiResult<Value> {
    record::merge(journal, place, line, None, began);
    let applied = Applied {
        branch,
        into: base.into,
        how: How::None,
        commit: base.own,
        commits: 0,
        files: Vec::new(),
        more_files: 0,
    };
    serde_json::to_value(applied).map_err(internal)
}

/// Brings the branch in and tells it as the person's, with the command `line`. git's own log of the moves
/// of the branch gets `action`.
fn bring(
    journal: &Shared,
    place: &Place,
    coming: &Coming,
    (line, action): (&str, &str),
    asked: &Who,
) -> ApiResult<Value> {
    let git = Git::at(&place.root);
    // The name and the e-mail of the request are used, and kept, only where a merge commit is made and git
    // lacks one of its own (section 9.1).
    let none = Who::default();
    let has_own = matches!(Config::of(&git)?.identity(), (Some(_), Some(_)));
    let who = match coming.how == How::Merge && !has_own {
        true => asked,
        false => &none,
    };
    if let Some(why) = refusal(&git, place, coming, who)? {
        return Err(conflict(why));
    }
    let (into, theirs) = (&coming.base.into, &coming.branch.commit);
    // The person can have told git how to merge into this branch in a terminal, such as without a commit.
    // The preview said something else. git takes no name with this sign here, and then the options below
    // stand alone.
    let own_way = format!("branch.{into}.mergeOptions=");
    let mut args = vec!["-c", "user.useConfigOnly=true"];
    if !into.contains('=') {
        args.extend(["-c", &own_way]);
    }
    args.extend([
        "merge",
        "--quiet",
        "--no-edit",
        "--no-squash",
        "--commit",
        "--no-overwrite-ignore",
    ]);
    let message;
    if coming.how == How::Forward {
        args.push("--ff-only");
    } else {
        message = words(&git, coming)?;
        args.extend(["--no-ff", "-m", &message]);
    }
    args.push(theirs);
    let began = record::now();
    let merges = who.in_git(Git::at(&place.root).with("GIT_REFLOG_ACTION", action));
    let done = merges.act(&args, None, limit(LIMIT))?;
    if done.is_late
        && let Some(gitdir) = &place.gitdir
    {
        let _ = fs::remove_file(gitdir.join("index.lock"));
    }
    let Some(commit) = made(&git, coming, &done)? else {
        // None was foreseen, but a program that merges some files can answer otherwise the second time.
        let clash = unmerged(&git, &coming.base.own, theirs)?;
        let left = put_back(&git, place, coming)?;
        if left.is_empty() && !clash.is_empty() {
            return Err(conflict(conflicts(coming, &clash)));
        }
        return Err(failed(coming, &done, &left));
    };
    who.keep(&git);
    let is_merge = coming.how == How::Merge;
    record::merge(journal, place, line, is_merge.then_some(&*commit), began);
    // A hook can have changed what a merge commit holds.
    let files = engine::diff_files(&place.root, &coming.base.own, &commit).map_err(internal)?;
    let (files, more_files) = shown(&files);
    let applied = Applied {
        branch: coming.branch.name.clone(),
        into: into.clone(),
        how: coming.how,
        commit,
        commits: coming.commits,
        files,
        more_files,
    };
    serde_json::to_value(applied).map_err(internal)
}

/// The message of the merge commit in the words of git.
fn words(git: &Git<'_>, coming: &Coming) -> ApiResult<String> {
    let Named { full, commit, .. } = &coming.branch;
    let what = match full.strip_prefix("refs/heads/") {
        Some(name) => format!("branch '{name}'"),
        None => {
            let name = full.trim_start_matches("refs/remotes/");
            format!("remote-tracking branch '{name}'")
        }
    };
    let told = format!("{commit}\t\t{what} of .\n");
    let out = git.must(&["fmt-merge-msg", "--no-log"], Some(told.as_bytes()))?;
    Ok(out.text().trim_end().to_owned())
}

/// The commit the branch is at when the other one came in. What git says of its end does not count alone:
/// its last hook runs behind the merge, and may be the one that did not end.
fn made(git: &Git<'_>, coming: &Coming, done: &Done) -> ApiResult<Option<String>> {
    let (own, theirs) = (&coming.base.own, &coming.branch.commit);
    let Some(now) = head(git)?.filter(|now| now != own) else {
        return Ok(None);
    };
    if done.is_ok() || now == *theirs {
        return Ok(Some(now));
    }
    let args = ["show", "-s", "--no-show-signature", "--format=%P", &now];
    let parents = git.must(&args, None)?.line();
    Ok((parents == format!("{own} {theirs}")).then_some(now))
}

/// Takes back what a merge that failed left in the index and in the folder. Answers the files that are not
/// as they were before: something else wrote them meanwhile, such as a hook, and that is not thrown away.
fn put_back(git: &Git<'_>, place: &Place, coming: &Coming) -> ApiResult<Vec<String>> {
    let (root, files) = (&place.root, &coming.files);
    let left = || -> ApiResult<Vec<String>> {
        let mut left = uncommitted(git)?;
        left.extend(in_the_way(root, files));
        Ok(left)
    };
    // The hook that stopped the merge would stop this as well.
    let undo = |args: &[&str], input: Option<&[u8]>| {
        let out = git.ask_of(&without_hooks(args), input);
        if !out.ok {
            eprintln!(
                "LEMON host: git did not take back a merge with {}: {}",
                args[0],
                out.stderr.trim()
            );
        }
    };
    let gitdir = place.gitdir.as_deref();
    if gitdir.is_some_and(|gitdir| gitdir.join("MERGE_HEAD").exists()) {
        undo(&["merge", "--abort"], None);
    }
    // Somebody else moved the branch meanwhile: the index and the folder are theirs now.
    if left()?.is_empty() || head(git)?.as_ref() != Some(&coming.base.own) {
        return left();
    }
    // git takes back all of it or nothing, and nothing where it made no merge commit. So file by file.
    undo(&["reset", "--quiet", "--mixed"], None);
    let (added, others): (Vec<_>, Vec<_>) = files.iter().partition(|file| file.from.is_none());
    for file in written(git, &added)? {
        let full = root.join(&file.path);
        let _ = files::take_away(&full);
        files::remove_folders(root, &full, usize::MAX);
    }
    let names: Vec<u8> = (written(git, &others)?.iter())
        .flat_map(|file| [file.path.as_bytes(), b"\0"].concat())
        .collect();
    if !names.is_empty() {
        let args = [
            "checkout-index",
            "--quiet",
            "--force",
            "-u",
            "-z",
            "--stdin",
        ];
        undo(&args, Some(&names));
    }
    left()
}

/// Those of `files` that stand in the folder as the merge writes them.
fn written<'a>(git: &Git<'_>, files: &[&'a FileChange]) -> ApiResult<Vec<&'a FileChange>> {
    let stands = files.iter().filter_map(|file| {
        let now = files::read_held(&git.folder().join(&file.path), SHORT);
        Some((*file, now.ok()?))
    });
    let stands: Vec<_> = stands.collect();
    let looks: Vec<Look<'_>> = (stands.iter())
        .map(|(file, now)| Look {
            path: &file.path,
            now,
            versions: [Some(file.to.as_ref()), None::<Option<&Blob>>],
        })
        .collect();
    let unlike = engine::unlike(git.folder(), &looks).map_err(internal)?;
    let same = stands.iter().zip(unlike).filter(|(_, unlike)| !unlike);
    Ok(same.map(|((file, _), _)| *file).collect())
}

/// Why git did not bring the branch in, `left` being the files that are not as before.
fn failed(coming: &Coming, done: &Done, left: &[String]) -> ApiError {
    let branch = &coming.branch.name;
    let said = done.last_lines();
    // git tells how to go on with a merge that is gone again.
    let lines: Vec<&str> = said
        .lines()
        .filter(|line| !line.starts_with("Not committing merge;"))
        .collect();
    let lines = match (lines.is_empty(), done.code) {
        (true, Some(code)) => format!("exit code {code}"),
        _ => lines.join("\n"),
    };
    let args = json!({ "lines": lines });
    let errors = String::from_utf8_lossy(&done.stderr);
    let is_unsigned = ["failed to sign the data", "failed to write commit object"]
        .iter()
        .any(|words| errors.contains(words));
    conflict(if !left.is_empty() {
        let paths = listed(left);
        coded!(
            "branch.refused.left",
            json!({ "branch": branch, "paths": paths, "lines": lines }),
            format!(
                "git could not merge {branch}, and these files are not as they were before: {paths}\n{lines}"
            )
        )
    } else if done.is_late {
        coded!(
            "branch.refused.late",
            json!({}),
            "The merge did not end within 10 minutes, so LEMON stopped it. Check the hooks of this repository."
        )
    } else if is_unsigned {
        coded!(
            "branch.refused.signing",
            args,
            format!("The merge commit could not be signed:\n{lines}")
        )
    } else if coming.how == How::Merge && done.code == Some(1) {
        // git itself ends with 128, and there was no conflict.
        coded!(
            "branch.refused.hook",
            args,
            format!("A hook of this repository stopped the merge:\n{lines}")
        )
    } else {
        coded!(
            "branch.refused.failed",
            json!({ "branch": branch, "lines": lines }),
            format!("git could not merge {branch}:\n{lines}")
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_of_a_conflict_has_the_name_the_person_knows() {
        let (own, theirs) = ("4f1c".repeat(10), "09ab".repeat(10));
        let paths = [
            format!("docs~{theirs}"),
            format!("a/b~{own}"),
            format!("a/b~{own}_0"),
            "a/b".to_owned(),
            "~notes".to_owned(),
        ];
        let plain = plain(paths.iter().map(String::as_str), &own, &theirs);
        assert_eq!(plain, ["a/b", "docs", "~notes"]);
    }

    #[test]
    fn a_sentence_names_five_files() {
        let paths: Vec<String> = (1..=6).map(|n| format!("{n}.txt")).collect();
        assert_eq!(listed(&paths[..5]), "1.txt, 2.txt, 3.txt, 4.txt, 5.txt");
        assert_eq!(listed(&paths), "1.txt, 2.txt, 3.txt, 4.txt, 5.txt, …");
    }
}
