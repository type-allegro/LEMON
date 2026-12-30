//! `coderun.preview` and `coderun.approve` (docs/extension.md section 14.5): the diff of the merge
//! commit against the base, and the approval under the apply lock that writes the selected files
//! into the main checkout exactly once, with the replay of a pending approval at host start. An
//! approval that cannot write a file puts back every file it had written: the folder holds the
//! whole selection or nothing of it, but for files somebody else changed meanwhile, which stay and are
//! named. Each runs a fixed number of git processes, however many files the Run changed.
use super::{
    ApproveParams, State,
    aside::{self, Back, Move},
    engine::{self, load, repo_of},
    files::{self, Content, Is, Refused, Way},
    folder, git,
    held::{LONG, ONCE, SHORT},
    kept,
    model::{self, Author, Run, Versions, said},
    names::Names,
    record::{self, Record, Stood, Written},
    rest, text,
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    changes::data::Kinds,
    coded,
    coded::Coded,
    journal::{Shared, internal, person},
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{PoisonError, atomic::Ordering},
    time::{Duration, Instant},
};

/// How long the folder's state stays good while an approval waits for the engine lock.
const LOOK_AGAIN: Duration = Duration::from_secs(1);

/// One file of an approval's write set, in the order of the writes.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct WriteFile {
    path: String,
    /// What the Run makes of the file besides its text.
    #[serde(flatten)]
    kinds: Kinds,
    /// The SHA-256 of the bytes written, null for a deletion.
    sha256: Option<String>,
    /// What the result holds there besides its bytes. Absent in an approval an older host stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    after: Option<After>,
    /// What stood there before; its bytes are kept under `kept_dir`. Absent in an approval an older
    /// host stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    before: Option<Before>,
    /// The name that the folder in its place gets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    aside: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct After {
    is: Is,
    /// Whether it can be run, where that is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    runs: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Before {
    is: Is,
    #[serde(default)]
    mode: Option<u32>,
    /// The folders above it that were not there.
    #[serde(default)]
    folders: usize,
    /// The SHA-256 of its bytes. Absent in an approval an older host stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
}

fn sha_of(content: &Content) -> Option<String> {
    content.bytes().map(git::sha256_hex)
}

impl Before {
    /// Whether `now` is what stood there.
    fn stands(&self, now: &Content) -> bool {
        let mode = match now {
            Content::File { mode, .. } => *mode,
            _ => None,
        };
        let same_mode = self.mode.is_none() || mode.is_none() || self.mode == mode;
        same_mode && self.is.like(now.is()) && self.sha256 == sha_of(now)
    }
}

impl WriteFile {
    /// Whether `now` is what the result holds here: its kind, its bytes and whether it can be run.
    /// Where the system knows no links and no modes (Windows) the bytes tell.
    fn written(&self, now: &Content) -> bool {
        let like = self.after.as_ref().is_none_or(|after| {
            let runs = match (after.runs, now.runs()) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            };
            runs && after.is.like(now.is())
        });
        like && sha_of(now) == self.sha256
    }

    /// How many folders above it an approval made.
    fn folders(&self) -> usize {
        self.before.as_ref().map_or(0, |b| b.folders)
    }
}

/// A file to write: its entry in the write set, what it is to hold and what it holds.
struct Planned {
    file: WriteFile,
    after: Content,
    /// Whether the Run made it a file that can be run, or took that away.
    exec: Option<bool>,
    before: Content,
}

fn invalid(said: Coded) -> ApiError {
    refuse(ErrorKind::Invalid, said)
}

/// The files of the merge commit against the base, restricted to `files`, and the paths of the
/// result that `files` leaves out.
fn chosen_files(
    repo: &Path,
    run: &Run,
    files: Option<&[String]>,
) -> ApiResult<(Vec<git::FileChange>, Vec<String>)> {
    let Some(commit) = run.merge.commit.as_deref() else {
        return Err(invalid(coded!(
            "run.refused.notMerged",
            json!({}),
            "This task has no merged result yet: look at its files when the merge is done."
        )));
    };
    let all = git::diff_files(repo, &run.base.commit, commit).map_err(unreadable)?;
    let Some(paths) = files else {
        return Ok((all, Vec::new()));
    };
    let known: HashSet<&str> = all.iter().map(|f| f.path.as_str()).collect();
    for path in paths {
        if !known.contains(path.as_str()) {
            return Err(invalid(coded!(
                "run.refused.notItsFile",
                json!({ "path": path }),
                format!("{path} is not a file of this task.")
            )));
        }
    }
    let wanted: HashSet<&str> = paths.iter().map(String::as_str).collect();
    let (chosen, rest): (Vec<_>, Vec<_>) = all
        .into_iter()
        .partition(|f| wanted.contains(f.path.as_str()));
    Ok((chosen, rest.into_iter().map(|f| f.path).collect()))
}

/// The names of all the files of the result, also of those that were left out.
fn names_of(repo: &Path, chosen: &[git::FileChange], rest: &[String]) -> Names {
    let chosen = chosen.iter().map(|f| f.path.as_str());
    folder::names_of(repo, chosen.chain(rest.iter().map(String::as_str)))
}

/// Refuses a new name of a file whose old one was left out, where both are one file: on a disk that
/// ignores case the new one would replace what the person chose to keep.
fn one_of_two(names: &Names, chosen: &[git::FileChange], rest: &[String]) -> ApiResult<()> {
    for file in chosen.iter().filter(|f| f.to.is_some()) {
        let same = |other: &&String| other.to_lowercase() == file.path.to_lowercase();
        let Some(other) = rest.iter().find(same) else {
            continue;
        };
        if names.one_file(&target(names.root(), &file.path)) {
            return Err(invalid(text::one_of_two(other, &file.path)));
        }
    }
    Ok(())
}

fn unreadable(e: String) -> crate::api::ApiError {
    eprintln!("LEMON host: Runs: {e}");
    invalid(coded!(
        "run.refused.resultUnread",
        json!({}),
        "LEMON could not read the task's result with git. Details are in host.log."
    ))
}

/// The digest of a preview: each file with its status, its kind, whether it can be run and the
/// SHA-256 of its raw content.
fn digest_of(repo: &Path, chosen: &[git::FileChange]) -> ApiResult<String> {
    let blobs: Vec<Option<&git::Blob>> = chosen.iter().map(|f| f.to.as_ref()).collect();
    let hashes = git::hash_blobs(repo, &blobs).map_err(unreadable)?;
    let mut hasher = Sha256::new();
    for (file, sha) in chosen.iter().zip(hashes) {
        hasher.update(file.path.as_bytes());
        hasher.update(b"\0");
        hasher.update(file.status.as_bytes());
        hasher.update(b"\0");
        hasher.update(match &file.to {
            Some(blob) if blob.kind == git::BlobKind::Link => "link",
            Some(blob) if blob.exec => "program",
            Some(_) => "file",
            None => "-",
        });
        hasher.update(b"\0");
        hasher.update(sha.as_deref().unwrap_or("-").as_bytes());
        hasher.update(b"\n");
    }
    Ok(hex::encode(hasher.finalize()))
}

fn file_view(f: &git::FileChange) -> Value {
    let kinds = f.kinds();
    let mut view =
        json!({ "path": f.path, "status": f.status, "added": f.added, "removed": f.removed });
    for (key, kind) in [("kind", kinds.kind), ("was", kinds.was)] {
        if let Some(kind) = kind {
            view[key] = json!(kind);
        }
    }
    view
}

/// `coderun.preview { run, files? }` → `{ files, digest, rest, changed }`, `rest` the paths of the
/// result that `files` leaves out, `changed` those where the person has something of their own that
/// git does not show, a folder with a slash at its end. Writes nothing.
pub fn preview(
    _state: &State,
    journal: &Shared,
    run: &str,
    files: Option<&[String]>,
) -> ApiResult<Value> {
    let run = load(journal, run)?;
    let repo = repo_of(journal, &run)?;
    let (chosen, rest) = chosen_files(&repo, &run, files)?;
    let names = names_of(&repo, &chosen, &rest);
    let (digest, changed) = std::thread::scope(|s| {
        let look = || folder::in_the_way(&repo, &chosen, &folder::now_at(&names, &chosen));
        let changed = s.spawn(look);
        let digest = digest_of(&repo, &chosen);
        let failed = |_| Err("The look at the folder failed.".to_owned());
        (digest, changed.join().unwrap_or_else(failed))
    });
    let changed = changed.map_err(folder_unread)?.all();
    let files: Vec<Value> = chosen.iter().map(file_view).collect();
    Ok(json!({ "files": files, "digest": digest?, "rest": rest, "changed": changed }))
}

fn stored_result(journal: &Shared, run: &str) -> ApiResult<Option<Value>> {
    journal.with(|j| {
        let text: Option<Option<String>> = j
            .db()
            .query_row(
                "SELECT result FROM coderun_approvals WHERE run=?1 AND state='applied'
                 ORDER BY at LIMIT 1",
                [run],
                |r| r.get(0),
            )
            .optional()
            .map_err(internal)?;
        Ok(text.flatten().and_then(|t| serde_json::from_str(&t).ok()))
    })
}

fn target(repo: &Path, path: &str) -> PathBuf {
    repo.join(path)
}

/// Whether the Run can be approved: verified, not final and not being applied. A Run of a window's
/// host without a command for checks has a result that nothing checked (docs/desktop.md section
/// 12.10).
fn approve_refusal(run: &Run) -> ApiResult<()> {
    if run.applying {
        return Err(invalid(text::being_applied()));
    }
    if model::is_final(&run.state) {
        return Err(invalid(text::ended()));
    }
    if run.block.as_deref() == Some("needsVerify") {
        return Err(invalid(coded!(
            "run.refused.needsVerify",
            json!({}),
            "This task has no verify command: set one to let LEMON test the result."
        )));
    }
    if run.state != "verified" || !run.result_stands() {
        return Err(invalid(coded!(
            "run.refused.notVerified",
            json!({}),
            "Only a verified task can be approved: every agent is done, the merge is clean and the merged tests pass."
        )));
    }
    Ok(())
}

/// The result of a Run that is approved already: nothing is written again.
fn approved_before(
    state: &State,
    journal: &Shared,
    p: &ApproveParams,
    now: i64,
) -> ApiResult<Option<Value>> {
    let _guard = state.lock();
    let mut run = load(journal, &p.run)?;
    if run.disposition.as_deref() != Some("approved") {
        return Ok(None);
    }
    let result = stored_result(journal, &run.id)?
        .ok_or_else(|| fail(ErrorKind::Internal, "The approval of this Run is missing."))?;
    let same = run
        .applied
        .as_ref()
        .and_then(|a| a.get("change"))
        .and_then(Value::as_str)
        == Some(p.command.as_str());
    if !same {
        run.push(
            "run.applyRepeated",
            json!({ "command": p.command, "text": said(text::apply_repeated()) }),
        );
        engine::save(journal, &mut run, now)?;
    }
    Ok(Some(result))
}

fn folder_unread(e: String) -> ApiError {
    eprintln!("LEMON host: Runs: {e}");
    invalid(text::folder_unread())
}

/// Whether the folder is at the Run's base and holds `now` where the Run writes `chosen` as the base
/// or the result has it, else `stale` with up to five paths that moved. A folder that alone is in the
/// place of a file is another refusal: no recheck helps there, for git keeps none. What `moves` take out
/// of the way is in nobody's.
fn at_base(
    repo: &Path,
    run: &Run,
    chosen: &[git::FileChange],
    now: &folder::Now,
    moves: &[Move],
) -> ApiResult<()> {
    let there = folder::in_the_way(repo, chosen, now).map_err(folder_unread)?;
    let there = there.without(moves);
    if let Some(paths) = folder::moved(repo, run, &there).map_err(folder_unread)? {
        let said = text::folder_changed(&paths);
        model::set_stale(&run.id, Some(paths));
        return Err(refuse(ErrorKind::Stale, said));
    }
    if !there.folders.is_empty() {
        return Err(invalid(text::folder_in_place(&there.folders)));
    }
    Ok(())
}

/// `coderun.approve` (section 14.5, steps 1 to 5), one approval at a time. It answers with the
/// files in the folder, so all of it stays on the reply path: six git processes in three rounds,
/// whatever the number of files. The engine lock is held to record the approval, not while git runs
/// or files are written: a Run being applied is changed by nothing else.
pub fn approve(state: &State, journal: &Shared, p: &ApproveParams, now: i64) -> ApiResult<Value> {
    let _apply = state.claims.take("apply");
    // Exactly once: an approved Run returns its stored result and writes nothing.
    if let Some(result) = approved_before(state, journal, p, now)? {
        return Ok(result);
    }
    let run = load(journal, &p.run)?;
    approve_refusal(&run)?;
    if p.files.as_ref().is_some_and(Vec::is_empty) {
        return Err(invalid(coded!(
            "run.refused.noFile",
            json!({}),
            "Choose at least one file to apply."
        )));
    }
    let repo = repo_of(journal, &run)?;
    let (chosen, rest) = chosen_files(&repo, &run, p.files.as_deref())?;
    if chosen.is_empty() {
        return Err(invalid(coded!(
            "run.refused.noChange",
            json!({}),
            "This task changed no file: there is nothing to apply."
        )));
    }
    let names = names_of(&repo, &chosen, &rest);
    one_of_two(&names, &chosen, &rest)?;
    // Step 1: the preview is of this result.
    let after: Vec<(Option<&git::Blob>, &str)> = chosen
        .iter()
        .map(|f| (f.to.as_ref(), f.path.as_str()))
        .collect();
    let (digest, contents) = std::thread::scope(|s| {
        let contents = s.spawn(|| git::checkout_files(&repo, &after));
        let digest = digest_of(&repo, &chosen);
        (digest, contents.join().unwrap_or_default())
    });
    if digest? != p.digest {
        return Err(preview_again());
    }
    // From here to the rows of the files, which are the agents' and not the person's.
    let workspace = run.workspace.clone();
    let _away = person::keep_away(journal, &workspace);
    // Step 2: the write set, the folders that go out of its way, and a copy of what stands there now.
    let mut writes = plan(&names, &chosen, contents)?;
    let moves = if p.aside {
        let all = chosen.iter().map(|f| &f.path).chain(&rest);
        let all: Vec<&str> = all.map(String::as_str).collect();
        aside::moves(&repo, folder::in_place(&names, &chosen), &all)
    } else {
        Vec::new()
    };
    for write in &mut writes {
        let one = moves.iter().find(|one| one.from == write.file.path);
        write.file.aside = one.map(|one| one.to.clone());
    }
    let kept = kept_dir(state, &run.id);
    let files: Vec<(&str, Option<&[u8]>)> = writes
        .iter()
        .map(|w| (w.file.path.as_str(), w.before.bytes()))
        .collect();
    kept::keep(&kept, &repo, &files).map_err(|e| {
        kept::forget(&kept, ONCE);
        let reason = e.to_string();
        refuse(
            ErrorKind::Internal,
            coded!(
                "run.refused.notKept",
                json!({ "reason": reason }),
                format!(
                    "LEMON could not keep a copy of your files as they are ({reason}), so nothing was written."
                )
            ),
        )
    })?;
    let approval = Approval {
        names: &names,
        chosen: &chosen,
        writes: &writes,
        moves: &moves,
    };
    let recorded = record_pending(state, journal, p, &approval, run, now);
    let mut run = recorded.inspect_err(|_| kept::forget(&kept, ONCE))?;
    // Step 4: the folders, then the files, one by one.
    let place = Place {
        repo: &repo,
        names: &names,
        kept: &kept,
        temp: &files::temp_name(&run.id),
    };
    for (index, one) in moves.iter().enumerate() {
        still_running(state).map_err(ended)?;
        if let Err(e) = aside::go(state, &repo, one) {
            let (left, away) = undo_all(state, &place, &[], &moves[..index]).map_err(ended)?;
            let both = text::folder_not_moved(&aside::named(&one.from), &e, &left);
            let (refusal, notice) = text::with_folders(both, &away);
            let _guard = state.lock();
            stop(state, journal, &run.id, &p.command, &said(notice), now);
            return Err(refuse(ErrorKind::Internal, refusal));
        }
        count_file(state);
    }
    for (index, write) in writes.iter().enumerate() {
        let path = &write.file.path;
        if carried(&moves, path) {
            continue;
        }
        still_running(state).map_err(ended)?;
        let put = put_file(state, &place, path, &write.after, write.exec, &write.before);
        if let Err(e) = put {
            let written = undo_of(&writes[..index], &moves);
            let (left, away) = undo_all(state, &place, &written, &moves).map_err(ended)?;
            let (kind, both) = match e {
                Refused::Changed => {
                    model::set_stale(&run.id, Some(vec![path.clone()]));
                    (ErrorKind::Stale, text::file_changed(path, &left))
                }
                Refused::System(e) => {
                    eprintln!(
                        "LEMON host: Runs: a file of Run #{} could not be written: {e}",
                        run.number
                    );
                    (ErrorKind::Internal, text::write_failed(path, &e, &left))
                }
            };
            let (refusal, notice) = text::with_folders(both, &away);
            let _guard = state.lock();
            stop(state, journal, &run.id, &p.command, &said(notice), now);
            return Err(refuse(kind, refusal));
        }
        count_file(state);
    }
    still_running(state).map_err(ended)?;
    // Step 5: the journal, the applied approval and `run.approved`.
    // The Run of the files that are left out takes the next number, before the lock as every claim.
    let is_whole = rest.is_empty();
    let _number = (!is_whole).then(|| state.claims.take(&format!("number/{workspace}")));
    let versions = run.versions();
    let files: Vec<Written> = writes
        .iter()
        .map(|w| Written {
            actor: actor_of(&versions, &w.file.path),
            path: w.file.path.clone(),
            kinds: w.file.kinds.clone(),
            before: Stood::of(&w.before),
            after: w.after.bytes().map(<[u8]>::to_vec),
        })
        .collect();
    let applied = Applied {
        files,
        rest: &rest,
        moved: &moves,
    };
    let guard = state.lock();
    match complete(state, journal, &mut run, &p.command, applied, now) {
        Ok(result) => {
            kept::forget(&kept, ONCE);
            engine::finish(state, journal, &run);
            Ok(result)
        }
        // The journal does not hold it, so the folder must not either.
        Err(e) => {
            eprintln!("LEMON host: Runs: {}", e.message);
            drop(guard);
            let written = undo_of(&writes, &moves);
            let (left, away) = undo_all(state, &place, &written, &moves).map_err(ended)?;
            let (refusal, notice) = text::with_folders(text::record_failed(&left), &away);
            let _guard = state.lock();
            stop(state, journal, &run.id, &p.command, &said(notice), now);
            Err(refuse(ErrorKind::Internal, refusal))
        }
    }
}

/// A test ended the host here (`CodeRuns::crash_after_files`): nothing after this happens.
struct Ended;

fn ended(_: Ended) -> ApiError {
    fail(
        ErrorKind::Internal,
        "The host stopped while it applied this Run. It finishes when the host starts again.",
    )
}

/// Counts a file that was written or put back, and a folder that was moved.
fn count_file(state: &State) {
    state.crash_after.fetch_sub(1, Ordering::SeqCst);
}

fn still_running(state: &State) -> Result<(), Ended> {
    match state.crash_after.load(Ordering::SeqCst) {
        0 => Err(Ended),
        _ => Ok(()),
    }
}

fn preview_again() -> ApiError {
    refuse(
        ErrorKind::Stale,
        coded!(
            "run.refused.previewAgain",
            json!({}),
            "The task's files changed since you looked at them. Look at them again."
        ),
    )
}

/// What each chosen file is to hold and what stands there now, removals first: a file can then
/// take the place of a folder whose files are gone.
fn plan(
    names: &Names,
    chosen: &[git::FileChange],
    mut contents: Vec<Option<Vec<u8>>>,
) -> ApiResult<Vec<Planned>> {
    let mut writes: Vec<Planned> = Vec::new();
    contents.resize(chosen.len(), None);
    for (file, content) in chosen.iter().zip(contents) {
        let path = target(names.root(), &file.path);
        let before = names.read(&path, LONG).map_err(|e| {
            let reason = e.to_string();
            refuse(
                ErrorKind::Internal,
                coded!(
                    "run.refused.notRead",
                    json!({ "path": file.path, "reason": reason }),
                    format!(
                        "LEMON could not read {} ({reason}), so nothing was written.",
                        file.path
                    )
                ),
            )
        })?;
        let after = after_of(file.to.as_ref(), content, &before).ok_or_else(|| {
            refuse(
                ErrorKind::Internal,
                coded!(
                    "run.refused.fileUnread",
                    json!({ "path": file.path }),
                    format!(
                        "git could not read the task's {}, so nothing was written.",
                        file.path
                    )
                ),
            )
        })?;
        let exec = exec_of(file);
        writes.push(Planned {
            file: WriteFile {
                path: file.path.clone(),
                kinds: file.kinds(),
                sha256: sha_of(&after),
                after: Some(besides(&after, exec, &before)),
                before: Some(Before {
                    is: before.is(),
                    mode: match before {
                        Content::File { mode, .. } => mode,
                        _ => None,
                    },
                    folders: files::missing_folders(names.root(), &path),
                    sha256: sha_of(&before),
                }),
                aside: None,
            },
            exec,
            after,
            before,
        });
    }
    writes.sort_by_key(|w| w.after != Content::Missing);
    Ok(writes)
}

/// What the result holds at a path, given what stands there; `None` when git could not give it.
fn after_of(to: Option<&git::Blob>, content: Option<Vec<u8>>, before: &Content) -> Option<Content> {
    let Some(blob) = to else {
        return Some(Content::Missing);
    };
    let bytes = content?;
    Some(match blob.kind {
        git::BlobKind::Link => Content::Link(bytes),
        _ => Content::File {
            bytes,
            mode: match before {
                Content::File { mode, .. } => *mode,
                _ => None,
            },
        },
    })
}

/// What the result holds at a path besides its bytes: a file whose right to run the Run left alone
/// keeps the one it had, and of a new one that is no program nothing is said.
fn besides(after: &Content, exec: Option<bool>, before: &Content) -> After {
    After {
        is: after.is(),
        runs: match after {
            Content::File { .. } => exec.or_else(|| before.runs()),
            _ => None,
        },
    }
}

/// Whether the result changes that the file can be run.
fn exec_of(file: &git::FileChange) -> Option<bool> {
    let to = file.to.as_ref()?;
    let was = file.from.as_ref().is_some_and(|b| b.exec);
    (to.exec != was).then_some(to.exec)
}

/// Where an approval keeps what stood in the folder until it ended.
pub(super) fn kept_dir(state: &State, run: &str) -> PathBuf {
    state.tmp().join(format!("apply-{run}"))
}

/// What an approval is about to write.
struct Approval<'a> {
    names: &'a Names,
    chosen: &'a [git::FileChange],
    writes: &'a [Planned],
    moves: &'a [Move],
}

/// Step 1 for the folder and step 3: the folder is at the Run's base, and the pending approval is
/// stored with `run.approving`; the Run settles `applying`. The folder is read last, right before
/// the approval is recorded and the files are written, and once more, at each path too, when the lock
/// was held for long by then. Returns the Run as saved.
fn record_pending(
    state: &State,
    journal: &Shared,
    p: &ApproveParams,
    approval: &Approval<'_>,
    run: Run,
    now: i64,
) -> ApiResult<Run> {
    let Approval {
        names,
        chosen,
        writes,
        moves,
    } = *approval;
    let repo = names.root();
    // What `plan` found at each path: the last look before a write is for the same.
    let found: HashMap<&str, &Content> = writes
        .iter()
        .map(|w| (w.file.path.as_str(), &w.before))
        .collect();
    let stands: folder::Now = chosen
        .iter()
        .map(|c| found.get(c.path.as_str()).map(|&found| found.clone()))
        .collect();
    let set: Vec<&WriteFile> = writes.iter().map(|w| &w.file).collect();
    let set = serde_json::to_string(&set).map_err(internal)?;
    at_base(repo, &run, chosen, &stands, moves)?;
    let _guard = loop {
        let asked = Instant::now();
        if let Some(meanwhile) = state
            .meanwhile
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        {
            meanwhile();
        }
        let guard = state.lock();
        if asked.elapsed() < LOOK_AGAIN {
            break guard;
        }
        drop(guard);
        let now = folder::now_at(names, chosen);
        at_base(repo, &run, chosen, &now, moves)?;
        // The kept copies are of what `plan` found.
        let moved = now.iter().zip(&stands).position(|both| match both {
            (Some(now), Some(then)) => !now.same(then),
            _ => true,
        });
        if let Some(moved) = moved {
            let paths = vec![chosen[moved].path.clone()];
            let said = text::folder_changed(&paths);
            model::set_stale(&run.id, Some(paths));
            return Err(refuse(ErrorKind::Stale, said));
        }
    };
    // The Run is the one looked at: nobody ended it, no agent works on, and it has the same merged result.
    let commit = run.merge.commit;
    let mut run = load(journal, &p.run)?;
    engine::look_again(state, journal, &mut run, now)?;
    approve_refusal(&run)?;
    if run.merge.commit != commit {
        return Err(preview_again());
    }
    let branch = run.base.branch.clone().unwrap_or_else(|| "HEAD".to_owned());
    let short: String = run.base.head.chars().take(7).collect();
    let mut paths: Vec<&str> = writes.iter().map(|w| w.file.path.as_str()).collect();
    paths.sort();
    run.applying = true;
    run.push(
        "run.approving",
        json!({ "command": p.command, "files": paths, "text": said(text::approved()),
                "recheck": said(text::recheck_same(&branch, &short)) }),
    );
    journal.with(|j| {
        j.transact(|c| {
            c.execute(
                "INSERT INTO coderun_approvals(run, command, state, files, result, at)
                 VALUES (?1, ?2, 'pending', ?3, NULL, ?4)",
                params![run.id, p.command, set, now],
            )?;
            model::save(c, &mut run, now)
        })
        .map_err(internal)
    })?;
    Ok(run)
}

/// Where an approval writes.
struct Place<'a> {
    repo: &'a Path,
    /// The files that are written, by their names.
    names: &'a Names,
    /// The copies of what stood there (`keep`).
    kept: &'a Path,
    /// The name of the file made beside the one that is written.
    temp: &'a str,
}

/// Writes one file of the Run into the folder, unless something else than `before` stands there by
/// now; an emptied folder goes, as git has it.
fn put_file(
    state: &State,
    place: &Place<'_>,
    file: &str,
    content: &Content,
    exec: Option<bool>,
    before: &Content,
) -> Result<(), Refused> {
    let path = target(place.repo, file);
    let way = Way {
        temp: place.temp,
        tries: LONG,
        names: Some(place.names),
        links: matches!(content, Content::Link(_)) && git::keeps_links(place.repo),
        still: &|now| {
            if !now.same(before) {
                return Err(Refused::Changed);
            }
            Ok(state.faults.check(file, false)?)
        },
    };
    files::write(&path, content, exec, &way)?;
    if *content == Content::Missing {
        files::remove_folders(place.repo, &path, usize::MAX);
    }
    Ok(())
}

/// A file an approval wrote, and what stood there before.
struct Undo<'a> {
    /// Its place in the write set, the name of its kept copy.
    index: usize,
    file: &'a WriteFile,
    /// `None` when neither the kept copy nor the base has it any more.
    before: Option<&'a Content>,
}

/// Whether a file goes with a folder that is moved aside: LEMON neither removes it nor puts it back.
fn carried(moves: &[Move], path: &str) -> bool {
    moves.iter().any(|one| one.carries(path))
}

fn undo_of<'a>(writes: &'a [Planned], moves: &[Move]) -> Vec<Undo<'a>> {
    writes
        .iter()
        .enumerate()
        .filter(|(_, w)| !carried(moves, &w.file.path))
        .map(|(index, w)| Undo {
            index,
            file: &w.file,
            before: Some(&w.before),
        })
        .collect()
}

/// Takes back what an approval did, the newest first: the files it wrote, and then the folders it moved
/// aside, whose places are free again. Answers what could not be put back, and the folders that still have
/// their other names.
fn undo_all(
    state: &State,
    place: &Place<'_>,
    written: &[Undo<'_>],
    moved: &[Move],
) -> Result<(text::Left, Vec<Move>), Ended> {
    let mut left = put_back(state, place, written)?;
    let mut away = Vec::new();
    for one in moved.iter().rev() {
        still_running(state)?;
        match aside::back(state, place.repo, one) {
            Back::Done => count_file(state),
            Back::Stays => away.push(one.clone()),
            Back::Gone => left.changed.push(aside::named(&one.from)),
        }
    }
    still_running(state)?;
    left.changed.sort();
    away.reverse();
    Ok((left, away))
}

/// Puts the files an approval wrote back to what stood there, the newest first, and says which it
/// could not. A file somebody changed after LEMON wrote it stays as it is.
fn put_back(state: &State, place: &Place<'_>, written: &[Undo<'_>]) -> Result<text::Left, Ended> {
    let mut left = text::Left::default();
    for undo in written.iter().rev() {
        let (file, name) = (undo.file, &undo.file.path);
        let path = target(place.repo, name);
        if let (Ok(now), Some(before)) = (place.names.read(&path, SHORT), undo.before)
            && now.same(before)
        {
            continue;
        }
        still_running(state)?;
        let tries = if left.ours.is_empty() { LONG } else { SHORT };
        match undo_file(state, place, undo, &path, tries) {
            Ok(()) => {
                if undo.before == Some(&Content::Missing) {
                    files::remove_folders(place.repo, &path, file.folders());
                }
                count_file(state);
            }
            Err(Refused::Changed) => left.changed.push(name.clone()),
            Err(Refused::System(e)) => {
                eprintln!("LEMON host: Runs: {name} could not be put back: {e}");
                left.ours.push(name.clone());
                kept::set_aside(place.kept, undo.index, name);
            }
        }
    }
    still_running(state)?;
    left.ours.sort();
    left.changed.sort();
    Ok(left)
}

/// Puts one file back, `tries` times while another program holds it.
fn undo_file(
    state: &State,
    place: &Place<'_>,
    undo: &Undo<'_>,
    path: &Path,
    tries: usize,
) -> Result<(), Refused> {
    let way = Way {
        temp: place.temp,
        tries,
        names: Some(place.names),
        // What stood there as a link was one.
        links: true,
        still: &|now| {
            if !undo.file.written(now) {
                return Err(Refused::Changed);
            }
            Ok(state.faults.check(&undo.file.path, true)?)
        },
    };
    let Some(before) = undo.before else {
        return Err(if undo.file.written(&place.names.read(path, tries)?) {
            Refused::System(io::Error::other("LEMON has no copy of what stood there"))
        } else {
            Refused::Changed
        });
    };
    match (files::write(path, before, None, &way), before) {
        // On a full disk the kept copy takes its place without a new file. It cannot when LEMON's
        // folder is on another file system: then the file is one of those that are named.
        (Err(Refused::System(e)), Content::File { mode, .. }) => {
            let copy = kept::copy(place.kept, undo.index);
            files::put(&copy, path, *mode, &way).map_err(|second| match second {
                Refused::Changed => second,
                Refused::System(second) => {
                    Refused::System(io::Error::new(e.kind(), format!("{e}; {second}")))
                }
            })
        }
        (done, _) => done,
    }
}

/// Ends a pending approval that wrote nothing that stays: the Run is `verified` again and says why
/// (`notice`). A journal that cannot take that now is asked again by the background pass
/// (`stop_again`). The caller holds the engine lock.
fn stop(state: &State, journal: &Shared, id: &str, command: &str, notice: &Value, now: i64) {
    let kept = kept_dir(state, id);
    // Before the journal, which a full disk may refuse: the next host must not apply the Run.
    if let Err(e) = kept::stop(&kept, notice, || state.faults.check(kept::MARK, false)) {
        eprintln!("LEMON host: Runs: the end of an approval is not on disk: {e}");
    }
    let saved = load(journal, id).and_then(|mut run| {
        run.applying = false;
        run.next_notice = Some(notice.clone());
        run.push(
            "run.applyStopped",
            json!({ "command": command, "text": notice }),
        );
        journal.with(|j| {
            j.transact(|c| {
                c.execute(
                    "DELETE FROM coderun_approvals WHERE run=?1 AND command=?2 AND state='pending'",
                    params![id, command],
                )?;
                model::save(c, &mut run, now)
            })
            .map_err(internal)
        })
    });
    let mut unsaved = state.unsaved.lock().unwrap_or_else(PoisonError::into_inner);
    match saved {
        Ok(()) => {
            unsaved.remove(id);
            kept::forget(&kept, ONCE);
        }
        Err(e) => {
            eprintln!("LEMON host: Runs: {}", e.message);
            unsaved.insert(id.to_owned(), (command.to_owned(), notice.clone()));
        }
    }
}

/// Saves the end of an approval that the journal could not take when it stopped. The caller holds
/// the engine lock.
pub fn stop_again(state: &State, journal: &Shared, id: &str, now: i64) {
    let waiting = state
        .unsaved
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(id)
        .cloned();
    if let Some((command, notice)) = waiting {
        stop(state, journal, id, &command, &notice, now);
    }
}

/// The tool whose version of `path` the result holds, or `other` when the Run merged several.
fn actor_of(versions: &Versions<'_>, path: &str) -> String {
    match versions.author(path) {
        Author::Agent(agent) => agent.tool.clone(),
        Author::Run => "other".to_owned(),
    }
}

/// What an approval did, for the journal.
struct Applied<'a> {
    files: Vec<Written>,
    /// The files of the result that were left out.
    rest: &'a [String],
    /// The folders that were moved aside.
    moved: &'a [Move],
}

/// Step 5 in one transaction; returns `{ run, files, rest, episode }` and, when folders were moved,
/// `moved`. The files that were left out are a Run of their own from then on, the successor of this one.
fn complete(
    state: &State,
    journal: &Shared,
    run: &mut Run,
    command: &str,
    applied: Applied<'_>,
    now: i64,
) -> ApiResult<Value> {
    let Applied {
        mut files,
        rest,
        moved,
    } = applied;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let paths: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
    let branch = run.base.branch.clone().unwrap_or_else(|| "HEAD".to_owned());
    let mut next = rest::draft(state, journal, run, &paths, rest, now)?;
    journal.with(|j| {
        j.transact(|c| {
            let recorded = record::record(
                c,
                &Record {
                    workspace: &run.workspace,
                    run: &run.id,
                    title: &run.title,
                    files: &files,
                    now,
                },
            )?;
            run.applied = Some(json!({
                "files": paths, "rest": rest, "at": now, "change": command,
                "episode": recorded.episode,
            }));
            run.disposition = Some("approved".to_owned());
            run.applying = false;
            let count = i64::try_from(paths.len()).unwrap_or(0);
            let sentence = if rest.is_empty() {
                text::applied(count, &branch)
            } else {
                text::applied_part(count, &branch, rest)
            };
            let mut body = json!({
                "command": command, "files": paths, "rest": rest,
                "episode": recorded.episode, "session": recorded.session,
                "text": said(sentence),
            });
            if !moved.is_empty() {
                body["moved"] = json!(moved);
            }
            run.push("run.approved", body);
            if let Some(next) = &mut next {
                run.successor = Some(next.id.clone());
                engine::insert_new(c, next, now)?;
            }
            model::save(c, run, now)?;
            let mut result = json!({
                "run": model::view(run), "files": paths, "rest": rest,
                "episode": recorded.episode,
            });
            if !moved.is_empty() {
                result["moved"] = json!(moved);
            }
            c.execute(
                "UPDATE coderun_approvals SET state='applied', result=?3 WHERE run=?1 AND command=?2",
                params![run.id, command, serde_json::to_string(&result)?],
            )?;
            Ok(result)
        })
        .map_err(internal)
    })
}

/// A file of a pending approval as the base and the result have it.
struct Side {
    /// Its blob in the base, its bytes in a checkout of it, and the SHA-256 of its raw content there.
    from: Option<git::Blob>,
    base: Option<Vec<u8>>,
    base_raw: Option<String>,
    /// Its blob in the result and its bytes in a checkout of it.
    to: Option<git::Blob>,
    after: Option<Vec<u8>>,
    exec: Option<bool>,
}

/// Reads every file of a write set from the base and the result, and names the files of the
/// result that are not in the set: three git processes for all.
fn both_sides(repo: &Path, run: &Run, set: &[WriteFile]) -> Option<(Vec<Side>, Vec<String>)> {
    let commit = run.merge.commit.as_deref()?;
    let changes = git::diff_files(repo, &run.base.commit, commit)
        .map_err(|e| eprintln!("LEMON host: Runs: {e}"))
        .ok()?;
    let by_path: HashMap<&str, &git::FileChange> =
        changes.iter().map(|c| (c.path.as_str(), c)).collect();
    let found: Vec<Option<&git::FileChange>> = set
        .iter()
        .map(|f| by_path.get(f.path.as_str()).copied())
        .collect();
    let of = |side: fn(&git::FileChange) -> Option<&git::Blob>| {
        found.iter().map(move |c| c.and_then(side))
    };
    let base_blobs: Vec<Option<&git::Blob>> = of(|c| c.from.as_ref()).collect();
    let paths = || set.iter().map(|f| f.path.as_str());
    let files: Vec<(Option<&git::Blob>, &str)> = base_blobs
        .iter()
        .copied()
        .zip(paths())
        .chain(of(|c| c.to.as_ref()).zip(paths()))
        .collect();
    let mut bases = git::checkout_files(repo, &files);
    let afters = bases.split_off(set.len());
    let raws = git::hash_blobs(repo, &base_blobs)
        .map_err(|e| eprintln!("LEMON host: Runs: {e}"))
        .ok()?;
    let sides = bases
        .into_iter()
        .zip(raws)
        .zip(afters)
        .zip(&found)
        .map(|(((base, base_raw), after), change)| Side {
            from: change.and_then(|c| c.from.clone()),
            base,
            base_raw,
            to: change.and_then(|c| c.to.clone()),
            after,
            exec: change.and_then(exec_of),
        })
        .collect();
    let chosen: HashSet<&str> = paths().collect();
    let rest = changes
        .iter()
        .filter(|c| !chosen.contains(c.path.as_str()))
        .map(|c| c.path.clone())
        .collect();
    Some((sides, rest))
}

/// The files of the result that are not in a write set, as the Run has them.
fn left_out(run: &Run, set: &[WriteFile]) -> Vec<String> {
    let chosen: HashSet<&str> = set.iter().map(|f| f.path.as_str()).collect();
    let changes = run.merge.changes.iter().map(|c| c.path.as_str());
    let left = changes.filter(|path| !chosen.contains(path));
    left.map(str::to_owned).collect()
}

/// What stood at a path before the approval: the kept copy, else what the base has. `None` when
/// neither has it any more.
fn before_of(kept: &Path, index: usize, file: &WriteFile, side: Option<&Side>) -> Option<Content> {
    let base = || {
        let side = side?;
        let Some(from) = &side.from else {
            return Some(Content::Missing);
        };
        let bytes = side.base.clone()?;
        Some(match from.kind {
            git::BlobKind::Link => Content::Link(bytes),
            _ => Content::File {
                bytes,
                mode: from.exec.then_some(0o755),
            },
        })
    };
    let Some(before) = &file.before else {
        return base();
    };
    let copy = || fs::read(kept::copy(kept, index)).ok();
    let kept_as = |bytes: Vec<u8>| {
        let whole = before.sha256.is_none() || before.sha256 == Some(git::sha256_hex(&bytes));
        whole.then_some(match before.is {
            Is::Link => Content::Link(bytes),
            _ => Content::File {
                bytes,
                mode: before.mode,
            },
        })
    };
    match before.is {
        Is::Missing => Some(Content::Missing),
        _ => copy()
            .and_then(kept_as)
            .or_else(|| base()?.into_bytes().and_then(kept_as)),
    }
}

/// A file of a pending approval as the next host finds it.
struct Seen {
    now: Content,
    /// What stood there before the approval, where that is known.
    before: Option<Content>,
    found: Found,
}

enum Found {
    /// It holds the result.
    Written,
    /// It is as it was, and this is what it is to hold.
    Due(Content),
    /// Somebody changed it.
    Changed,
    /// git could not give the Run's version.
    Unread,
}

fn look(place: &Place<'_>, index: usize, file: &WriteFile, side: Option<&Side>) -> Seen {
    let before = before_of(place.kept, index, file, side);
    let Ok(now) = place.names.read(&target(place.repo, &file.path), LONG) else {
        return Seen {
            now: Content::Missing,
            before,
            found: Found::Changed,
        };
    };
    if file.written(&now) {
        return Seen {
            now,
            before,
            found: Found::Written,
        };
    }
    let as_before = before.as_ref().is_some_and(|before| now.alike(before))
        // An older host kept no copy: then the file may also stand there as git holds it.
        || (file.before.is_none()
            && now != Content::Missing
            && side.is_some_and(|side| side.base_raw == sha_of(&now)));
    if !as_before {
        let unknown = side.is_none() && before.is_none();
        return Seen {
            now,
            before,
            found: if unknown {
                Found::Unread
            } else {
                Found::Changed
            },
        };
    }
    let after = match (&file.sha256, side) {
        (None, _) => Some(Content::Missing),
        (Some(_), Some(side)) => after_of(side.to.as_ref(), side.after.clone(), &now)
            .filter(|after| sha_of(after) == file.sha256),
        (Some(_), None) => None,
    };
    Seen {
        // What goes back is what stands there now: its mode may differ from the one it had.
        before: Some(now.clone()),
        now,
        found: after.map_or(Found::Unread, Found::Due),
    }
}

/// What the result holds besides its bytes, for an approval an older host stored without it.
fn besides_of(side: &Side, before: Option<&Content>) -> After {
    After {
        is: match &side.to {
            None => Is::Missing,
            Some(blob) if blob.kind == git::BlobKind::Link => Is::Link,
            Some(_) => Is::File,
        },
        runs: side.exec.or_else(|| before.and_then(Content::runs)),
    }
}

/// The pending approval of a Run: its command and its write set.
fn pending_of(journal: &Shared, run: &str) -> Option<(String, String)> {
    journal
        .with(|j| {
            j.db()
                .query_row(
                    "SELECT command, files FROM coderun_approvals WHERE run=?1 AND state='pending'
                     ORDER BY at LIMIT 1",
                    [run],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(internal)
        })
        .ok()
        .flatten()
}

/// The folders that an approval was to move aside, as its write set names them.
fn moves_of(set: &[WriteFile]) -> Vec<Move> {
    let moves = set.iter().filter_map(|file| {
        Some(Move {
            from: file.path.clone(),
            to: file.aside.clone()?,
        })
    });
    moves.collect()
}

/// The replay of a pending approval at host start (section 14.5). Every file is looked at first: one
/// that holds the result was written, one as it was before is written now, and any other stops the
/// replay, as a file that cannot be written does. The folders that were to be moved aside are looked at
/// and moved in the same way, before the files. Then step 5 runs, or every file written and every folder
/// moved goes back to what it was. The caller holds the engine lock.
pub fn replay(state: &State, journal: &Shared, run: &mut Run, now: i64) {
    let Some((command, set_text)) = pending_of(journal, &run.id) else {
        return;
    };
    let kept = kept_dir(state, &run.id);
    let mut set: Vec<WriteFile> = serde_json::from_str(&set_text).unwrap_or_default();
    let repo = repo_of(journal, run);
    // It stopped and every file is back; only the journal does not say so yet.
    if let Some(notice) = kept::stopped(&kept) {
        let left = || repo.map_or_else(|_| Default::default(), |repo| left_of(&repo, &set));
        let notice = notice.unwrap_or_else(|| {
            let (left, away) = left();
            said(text::with_folders(text::record_failed(&left), &away).1)
        });
        stop(state, journal, &run.id, &command, &notice, now);
        return;
    }
    let Ok(repo) = repo else {
        return;
    };
    let workspace = run.workspace.clone();
    let _away = person::keep_away(journal, &workspace);
    let names = folder::names_of(&repo, set.iter().map(|f| f.path.as_str()));
    let place = Place {
        repo: &repo,
        names: &names,
        kept: &kept,
        temp: &files::temp_name(&run.id),
    };
    sweep(&place, &set);
    // Without an answer of git every file that is not written yet is one that cannot be read.
    let (sides, rest) =
        both_sides(&repo, run, &set).unwrap_or_else(|| (Vec::new(), left_out(run, &set)));
    for (index, (file, side)) in set.iter_mut().zip(&sides).enumerate() {
        if file.after.is_none() {
            let before = before_of(&kept, index, file, Some(side));
            file.after = Some(besides_of(side, before.as_ref()));
        }
    }
    let moves = moves_of(&set);
    let folders: Vec<aside::Found> = moves.iter().map(|one| aside::look(&repo, one)).collect();
    let seen: Vec<Seen> = set
        .iter()
        .enumerate()
        .map(|(index, file)| look(&place, index, file, sides.get(index)))
        .collect();
    let undo = |index: usize| Undo {
        index,
        file: &set[index],
        before: seen[index].before.as_ref(),
    };
    let found = |index: &usize| &seen[*index].found;
    let mut done: Vec<usize> = (0..set.len())
        .filter(|index| matches!(found(index), Found::Written))
        .filter(|index| !carried(&moves, &set[*index].path))
        .collect();
    let of = |wanted: aside::Found| {
        let both = moves.iter().zip(&folders);
        both.filter(move |(_, found)| **found == wanted)
            .map(|(one, _)| one)
    };
    // The one somebody made again is among them: what LEMON moved still has the other name.
    let mut moved: Vec<Move> = (of(aside::Found::Moved).chain(of(aside::Found::Changed)))
        .cloned()
        .collect();
    let mut stopped = stop_of(&set, &seen).or_else(|| {
        let again = of(aside::Found::Changed).next()?;
        Some(Stop::Move(
            again.from.clone(),
            io::ErrorKind::AlreadyExists.into(),
        ))
    });
    if stopped.is_none() {
        for one in of(aside::Found::Due) {
            if still_running(state).is_err() {
                return;
            }
            if let Err(e) = aside::go(state, &repo, one) {
                stopped = Some(Stop::Move(one.from.clone(), e));
                break;
            }
            count_file(state);
            moved.push(one.clone());
        }
    }
    if stopped.is_none() {
        for (index, one) in seen.iter().enumerate() {
            if carried(&moves, &set[index].path) {
                continue;
            }
            let (Found::Due(after), Some(before)) = (&one.found, &one.before) else {
                continue;
            };
            if still_running(state).is_err() {
                return;
            }
            let path = &set[index].path;
            let exec = sides.get(index).and_then(|side| side.exec);
            if let Err(e) = put_file(state, &place, path, after, exec, before) {
                stopped = Some(Stop::Write(path.clone(), e));
                break;
            }
            count_file(state);
            done.push(index);
        }
    }
    if still_running(state).is_err() {
        return;
    }
    done.sort_unstable();
    // A write that was cut off had made folders for a file that is not there.
    let unmake = || {
        for file in &set {
            let path = target(&repo, &file.path);
            if names
                .read(&path, ONCE)
                .is_ok_and(|now| now == Content::Missing)
            {
                files::remove_folders(&repo, &path, file.folders());
            }
        }
    };
    let back = || {
        // One may stand where a file goes back to.
        unmake();
        let written: Vec<Undo<'_>> = done.iter().map(|index| undo(*index)).collect();
        let left = undo_all(state, &place, &written, &moved);
        unmake();
        left
    };
    let notice = if let Some(stopped) = stopped {
        let Ok((mut left, away)) = back() else {
            return;
        };
        let notice = match stopped {
            Stop::Write(path, Refused::System(e)) => text::write_failed(&path, &e, &left).1,
            Stop::Write(path, Refused::Changed) => text::file_changed(&path, &left).1,
            Stop::Move(path, e) => text::folder_not_moved(&aside::named(&path), &e, &left).1,
            Stop::Found(path, changed) => {
                left.changed.extend(changed);
                left.changed.sort();
                text::apply_stopped(&path, &left)
            }
        };
        text::with_folders((notice.clone(), notice), &away).1
    } else {
        // The host may have ended before it took an emptied folder away.
        for file in set.iter().filter(|file| file.sha256.is_none()) {
            files::remove_folders(&repo, &target(&repo, &file.path), usize::MAX);
        }
        let versions = run.versions();
        let bytes = |content: &Content| content.bytes().map(<[u8]>::to_vec);
        let files: Vec<Written> = set
            .iter()
            .zip(&seen)
            .map(|(file, one)| Written {
                actor: actor_of(&versions, &file.path),
                path: file.path.clone(),
                kinds: file.kinds.clone(),
                before: match (&one.before, &file.before) {
                    (Some(before), _) => Stood::of(before),
                    (None, before) => Stood::Lost(before.as_ref().and_then(|b| b.sha256.clone())),
                },
                after: match &one.found {
                    Found::Due(after) => bytes(after),
                    // Written before the host ended.
                    _ => bytes(&one.now),
                },
            })
            .collect();
        let applied = Applied {
            files,
            rest: &rest,
            moved: &moves,
        };
        match complete(state, journal, run, &command, applied, now) {
            Ok(_) => {
                kept::forget(&kept, ONCE);
                engine::finish(state, journal, run);
                return;
            }
            Err(e) => {
                eprintln!("LEMON host: Runs: {}", e.message);
                let Ok((left, away)) = back() else {
                    return;
                };
                text::with_folders(text::record_failed(&left), &away).1
            }
        }
    };
    stop(state, journal, &run.id, &command, &said(notice), now);
}

/// The files of an approval that stopped which are not as they were, and the folders that still have
/// another name, for a mark without its sentence.
fn left_of(repo: &Path, set: &[WriteFile]) -> (text::Left, Vec<Move>) {
    let mut left = text::Left::default();
    let mut away = moves_of(set);
    away.retain(|one| folder::is_folder(&repo.join(&one.to)));
    let names = folder::names_of(repo, set.iter().map(|f| f.path.as_str()));
    for file in set.iter().filter(|file| !carried(&away, &file.path)) {
        let Ok(now) = names.read(&target(repo, &file.path), SHORT) else {
            left.changed.push(file.path.clone());
            continue;
        };
        if file
            .before
            .as_ref()
            .is_some_and(|before| before.stands(&now))
        {
            continue;
        }
        let of = if file.written(&now) {
            &mut left.ours
        } else {
            &mut left.changed
        };
        of.push(file.path.clone());
    }
    left.ours.sort();
    left.changed.sort();
    (left, away)
}

/// Removes what a host that ended inside a write left beside the files of a write set.
fn sweep(place: &Place<'_>, set: &[WriteFile]) {
    // An older host named those files by its process.
    let old = set.iter().any(|file| file.after.is_none());
    let mut looked = HashSet::new();
    for file in set {
        let path = target(place.repo, &file.path);
        if looked.insert(path.parent().map(Path::to_owned)) {
            files::sweep(&path, place.temp, old);
        }
    }
}

/// Why a replay stopped.
enum Stop {
    /// At the first file somebody changed, with all of them; or at one git could not read, with none.
    Found(String, Vec<String>),
    /// This file could not be written.
    Write(String, Refused),
    /// This folder could not be moved aside, or somebody made it again.
    Move(String, io::Error),
}

fn stop_of(set: &[WriteFile], seen: &[Seen]) -> Option<Stop> {
    let paths = |of: fn(&Found) -> bool| {
        set.iter()
            .zip(seen)
            .filter(move |(_, one)| of(&one.found))
            .map(|(file, _)| file.path.clone())
    };
    let mut changed: Vec<String> = paths(|found| matches!(found, Found::Changed)).collect();
    changed.sort();
    let first = changed.first().cloned();
    first
        .or_else(|| paths(|found| matches!(found, Found::Unread)).next())
        .map(|path| Stop::Found(path, changed))
}
