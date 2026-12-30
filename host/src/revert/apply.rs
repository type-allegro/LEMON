//! `revert.apply` (docs/extension.md section 13.5): pause, recheck, intent record, write, one
//! journal transaction, exactly once; and the recovery of an intent record a crash left behind.
use super::{
    PAUSE_WITHIN, Reverts,
    plan::{Current, Named, absolute, differs, out_of_reach, read_current, text_if_text},
    record::{self, Record, Written},
    staged::staged,
    target::{ScopeRef, Target, is_checkout},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    changes::data::{Kinds, Scope, empty_hash, internal},
    coded,
    coded::Coded,
    coderun::{
        files::{self, Content, Refused, Way},
        git,
        held::{LONG, SHORT, held},
        names::Names,
    },
    domain::{digest, valid_id},
    journal::{Shared, person},
    plan::undone,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::PoisonError,
};

/// Folder of the intent records below the host root.
const FOLDER: &str = "revert";

/// One file of an intent record.
#[derive(Serialize, Deserialize)]
struct IntentFile {
    tree: String,
    path: String,
    /// `delete`, `restore` or `recreate`.
    action: String,
    #[serde(rename = "currentSha256")]
    current_sha256: Option<String>,
    /// The bytes to write, in hex; null for a delete.
    result: Option<String>,
    /// The kind it gets and the one it has. Absent in a record of an older host.
    #[serde(flatten)]
    kinds: Kinds,
}

impl IntentFile {
    /// The SHA-256 of what is on disk now.
    fn current(&self, names: &Names) -> Option<String> {
        match read_current(names, &self.tree, &self.path, self.kinds.link()) {
            Current::Missing => None,
            Current::Bytes(b) => Some(digest(&b)),
            Current::Unreadable => Some("unreadable".to_owned()),
        }
    }

    /// Whether what is on disk now is of `kind`, where that is known.
    fn is(&self, names: &Names, kind: Option<&str>) -> bool {
        let path = || absolute(names.root(), &self.tree, &self.path);
        kind.is_none() || names.word_at(&path()) == kind
    }

    /// Whether `now`, read right before the write, is what the preview saw.
    fn stands(&self, now: &Content) -> bool {
        let was = self.kinds.was.as_deref();
        now.bytes().map(digest) == self.current_sha256 && (was.is_none() || now.word() == was)
    }

    /// Whether the file is on disk what the preview saw.
    fn as_seen(&self, names: &Names) -> bool {
        self.current(names) == self.current_sha256 && self.is(names, self.kinds.was.as_deref())
    }

    /// Whether the revert leaves the file another one than it is.
    fn changes(&self) -> bool {
        let now = self.current_sha256.as_deref();
        differs(&self.kinds, now, self.wanted().as_deref())
    }

    /// What the revert leaves; `None` for no file.
    fn left(&self) -> Option<Vec<u8>> {
        let bytes = self.result.as_ref().filter(|_| self.action != "delete");
        bytes.and_then(|h| hex::decode(h).ok())
    }

    /// The SHA-256 of what the revert leaves.
    fn wanted(&self) -> Option<String> {
        self.left().map(|b| digest(&b))
    }
}

/// The files a revert writes, by their names.
fn names_of(root: &Path, files: &[IntentFile]) -> Names {
    let path = |file: &IntentFile| absolute(root, &file.tree, &file.path);
    Names::of(root, files.iter().map(path))
}

/// What a crash must be able to finish (step 4).
#[derive(Serialize, Deserialize)]
struct Intent {
    revert: String,
    change: String,
    workspace: String,
    root: String,
    target: Value,
    #[serde(rename = "targetText")]
    target_text: String,
    #[serde(rename = "episodeTitle")]
    episode_title: String,
    retire: Vec<i64>,
    digest: String,
    params: String,
    at: i64,
    files: Vec<IntentFile>,
    /// What git holds staged of them with other content. Absent in a record of an older host.
    #[serde(default)]
    staged: Vec<String>,
    /// The edits an undo of a task was made of, as `staged`.
    #[serde(default)]
    edits: Vec<i64>,
}

fn folder(revert: &Reverts) -> PathBuf {
    revert.root.join(FOLDER)
}

fn intent_path(revert: &Reverts, change: &str) -> PathBuf {
    folder(revert).join(format!("{change}.json"))
}

/// The name of the file made beside the one at `path` that is written.
fn temp_name(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    format!(".{name}.lemonade-revert-{}", std::process::id())
}

fn params_digest(workspace: &str, preview: &str, digest_: &str, retire: &[i64]) -> String {
    let mut retire = retire.to_vec();
    retire.sort_unstable();
    retire.dedup();
    digest(
        json!({ "workspace": workspace, "preview": preview, "digest": digest_, "retire": retire })
            .to_string()
            .as_bytes(),
    )
}

fn stale(said: Coded) -> ApiError {
    refuse(ErrorKind::Stale, said)
}

/// The preview is not (or no longer) the one the person saw.
fn preview_again() -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!("revert.refused.previewAgain", json!({}), "Preview again."),
    )
}

/// Files are not what the preview saw.
fn moved_since(moved: &[String]) -> ApiError {
    let paths = moved.join(", ");
    stale(coded!(
        "revert.refused.moved",
        json!({ "paths": paths, "count": moved.len() }),
        format!("Files changed since the preview: {paths}. Preview again.")
    ))
}

/// A revert that could write no file: why the first one failed.
fn not_written(file: &IntentFile, refused: &Refused) -> ApiError {
    use std::io::ErrorKind as Io;
    let path = super::joined(&file.tree, &file.path);
    let error = match refused {
        Refused::Changed => return moved_since(&[path]),
        Refused::System(error) => error,
    };
    refuse(
        ErrorKind::Internal,
        match error.kind() {
            kind if held(error)
                || matches!(kind, Io::PermissionDenied | Io::ReadOnlyFilesystem) =>
            {
                coded!(
                    "revert.refused.writeDenied",
                    json!({ "path": path }),
                    format!(
                        "LEMON could not write {path}: it is read-only, or another program holds it. Nothing was changed."
                    )
                )
            }
            kind => coded!(
                "revert.refused.write",
                json!({ "path": path, "reason": kind.to_string() }),
                format!("LEMON could not write {path}: {kind}. Nothing was changed.")
            ),
        },
    )
}

/// Whether each tree of a revert's files is a checkout of the repository now.
fn checkouts<'a>(root: &Path, trees: impl Iterator<Item = &'a str>) -> HashMap<String, bool> {
    let mut out = HashMap::new();
    for tree in trees {
        if !out.contains_key(tree) {
            out.insert(tree.to_owned(), is_checkout(root, tree));
        }
    }
    out
}

/// The stored result of a change ID, `Ok(None)` when it was not used.
fn stored(journal: &Shared, change: &str, params_digest: &str) -> ApiResult<Option<Value>> {
    journal.with(|j| {
        let row: Option<(String, String, String)> = j
            .db()
            .query_row(
                "SELECT method, digest, result FROM commands WHERE change=?1",
                [change],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(internal)?;
        match row {
            None => Ok(None),
            Some((method, found, result)) => {
                if method != "revert.apply" || found != params_digest {
                    return Err(fail(
                        ErrorKind::Conflict,
                        "The change ID was used with different content.",
                    ));
                }
                serde_json::from_str(&result).map(Some).map_err(internal)
            }
        }
    })
}

/// Pauses the sessions that still work on the files, all at once: each has the whole time to reach
/// its pause point, and the answer comes within that of one. None is paused when one is out of
/// reach. Those that reached their point stay paused also when another did not: the person
/// continues them (section 13.5).
fn pause_all(revert: &Reverts, journal: &Shared, sessions: &[i64], change: &str) -> ApiResult<()> {
    let mut named = Vec::new();
    for session in sessions {
        named.push(journal.with(|j| {
            let who = Named::of(j, *session, sessions.len() > 1)?;
            // It left the daemon since the preview, or its hooks file went.
            if j.session_brief(*session)?.out_of_reach() {
                return Err(stale(out_of_reach(&who)));
            }
            Ok(who)
        })?);
    }
    let Some(first) = named.first() else {
        return Ok(());
    };
    let Some(pauser) = revert.pauser() else {
        let who = &first.who;
        return Err(stale(coded!(
            "revert.refused.noPause",
            json!({ "who": who }),
            format!("LEMON cannot pause {who} here. Nothing was written.")
        )));
    };
    let reached: Vec<bool> = std::thread::scope(|s| {
        let pauses: Vec<_> = sessions
            .iter()
            .enumerate()
            .map(|(n, session)| {
                // Each pause is a command of its own, repeated with the same apply.
                let id = match n {
                    0 => format!("{change}-pause"),
                    _ => digest(format!("{change}-pause-{session}").as_bytes()),
                };
                let pauser = &pauser;
                s.spawn(move || pauser.pause(*session, &id, PAUSE_WITHIN).is_ok())
            })
            .collect();
        pauses
            .into_iter()
            .map(|p| p.join().unwrap_or(false))
            .collect()
    });
    let Some(Named { who, title }) = named
        .iter()
        .zip(&reached)
        .find(|(_, r)| !**r)
        .map(|(n, _)| n)
    else {
        return Ok(());
    };
    Err(stale(match title {
        Some(title) => coded!(
            "revert.refused.noSafePointNamed",
            json!({ "who": who, "title": title }),
            format!("{who}, “{title}”, did not reach a safe point to pause. Nothing was written.")
        ),
        None => coded!(
            "revert.refused.noSafePoint",
            json!({ "who": who }),
            format!("{who} did not reach a safe point to pause. Nothing was written.")
        ),
    }))
}

#[allow(clippy::too_many_arguments)]
pub fn apply(
    revert: &Reverts,
    journal: &Shared,
    workspace: &str,
    preview: &str,
    digest_: &str,
    retire: &[i64],
    change: &str,
    now: i64,
) -> ApiResult<Value> {
    if !valid_id(change) {
        return Err(fail(ErrorKind::Invalid, "The change ID is not valid."));
    }
    // The host's revert lock: one apply at a time, from the first check to the last write.
    let _lock = revert.lock.lock().unwrap_or_else(PoisonError::into_inner);
    let again = params_digest(workspace, preview, digest_, retire);
    if let Some(result) = stored(journal, change, &again)? {
        return Ok(result);
    }
    // 1. The preview exists, is ok and its digest is the one given.
    let held = {
        let previews = revert
            .previews
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        previews
            .get(preview)
            .filter(|p| {
                p.workspace == workspace
                    && p.ok
                    && p.digest == digest_
                    && now.saturating_sub(p.created) < super::PREVIEW_TTL_MS
            })
            .map(|p| {
                (
                    p.target.clone(),
                    p.target_text.clone(),
                    p.episode_title.clone(),
                    p.pause.clone(),
                    p.retire.clone(),
                    p.edits.clone(),
                    p.digest.clone(),
                    p.files
                        .iter()
                        .map(|f| IntentFile {
                            tree: f.tree.clone(),
                            path: f.path.clone(),
                            action: f.action.to_owned(),
                            current_sha256: f.current_sha.clone(),
                            result: f.result.as_ref().map(hex::encode),
                            kinds: f.kinds.clone(),
                        })
                        .collect::<Vec<_>>(),
                )
            })
    };
    let Some((target, target_text, episode_title, pause, offered, edits, preview_digest, files)) =
        held
    else {
        return Err(preview_again());
    };
    if retire.iter().any(|id| !offered.contains(id)) {
        return Err(preview_again());
    }
    let root = journal.with(|j| j.workspace_root_of(workspace))?;
    let root = PathBuf::from(root);

    // 2. Pause the target's running sessions.
    pause_all(revert, journal, &pause, change)?;

    // From here to the rows of the files, which are LEMON's and not the person's.
    let _away = person::keep_away(journal, workspace);

    // What git has staged of them, for the result: asked before the recheck, so that nothing stands
    // between it, the writes and their rows. The revert does not touch the index.
    let left: Vec<_> = files.iter().map(IntentFile::left).collect();
    let still_staged = staged(
        &root,
        (files.iter().zip(&left)).map(|(f, l)| (f.tree.as_str(), f.path.as_str(), l.as_deref())),
    );

    // 3. Recheck: every file is as the preview saw it, in a checkout that is still there.
    let known = checkouts(&root, files.iter().map(|f| f.tree.as_str()));
    let mut moved: Vec<String> = Vec::new();
    let names = names_of(&root, &files);
    for file in &files {
        if !known[&file.tree] || !file.as_seen(&names) {
            moved.push(super::joined(&file.tree, &file.path));
        }
    }
    if !moved.is_empty() {
        return Err(moved_since(&moved));
    }

    // Files that already look the way the revert leaves them are not written.
    let mut effective: Vec<IntentFile> = files.into_iter().filter(IntentFile::changes).collect();
    // Removals first: a file can then take the place of another whose name differs only in case.
    effective.sort_by_key(|file| file.action != "delete");
    if effective.is_empty() {
        return Err(preview_again());
    }
    let revert_id = format!("rv-{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);
    let intent = Intent {
        revert: revert_id.clone(),
        change: change.to_owned(),
        workspace: workspace.to_owned(),
        root: root.to_string_lossy().into_owned(),
        target,
        target_text,
        episode_title,
        retire: retire.to_vec(),
        digest: preview_digest,
        params: again,
        at: now,
        files: effective,
        staged: still_staged,
        edits,
    };
    // 4. The intent record.
    let record_path = intent_path(revert, change);
    let body = serde_json::to_vec(&intent).map_err(internal)?;
    let record = Content::File {
        bytes: body,
        mode: None,
    };
    let way = Way {
        temp: &temp_name(&record_path),
        tries: LONG,
        names: None,
        links: false,
        still: &|_| Ok(()),
    };
    files::write(&record_path, &record, None, &way).map_err(internal)?;
    // 5. The files.
    let limit = revert.crash_limit();
    let mut wrote = 0;
    let mut failed: Option<ApiError> = None;
    for file in &intent.files {
        if wrote >= limit {
            return Err(fail(
                ErrorKind::Internal,
                "The host stopped while it was writing the revert.",
            ));
        }
        if let Err(refused) = write_file(revert, &names, file, LONG) {
            failed = Some(not_written(file, &refused));
            break;
        }
        wrote += 1;
    }
    // What came after a file that could not be written is written all the same: the result names
    // what was left (`partial`).
    let (written, partial) = finish(
        revert,
        &intent,
        wrote,
        if failed.is_none() { LONG } else { SHORT },
    );
    if let (Some(refusal), true) = (failed, written.is_empty()) {
        // No file changed, so there is no revert to record and nothing to finish later.
        let _ = files::take_away(&record_path);
        return Err(refusal);
    }
    // 6. One journal transaction, then the record goes.
    store(revert, journal, &intent, written, partial, now)
}

/// Writes one file of a revert, unless something else stands there by now than the preview saw, and
/// `tries` times while another program holds it.
fn write_file(
    revert: &Reverts,
    names: &Names,
    file: &IntentFile,
    tries: usize,
) -> Result<(), Refused> {
    let full = absolute(names.root(), &file.tree, &file.path);
    let (content, runs) = match (&file.action[..], &file.result) {
        ("delete", _) | (_, None) => (Content::Missing, None),
        (_, Some(hex_bytes)) => {
            let bytes = hex::decode(hex_bytes).map_err(std::io::Error::other)?;
            match file.kinds.kind.as_deref() {
                Some("link") => (Content::Link(bytes), None),
                // The file keeps its permissions, but for the right to run where that goes back.
                kind => {
                    let mode = match names.read(&full, tries)? {
                        Content::File { mode, .. } => mode,
                        _ => None,
                    };
                    let runs = kind.map(|kind| kind == "program");
                    (Content::File { bytes, mode }, runs)
                }
            }
        }
    };
    let links = matches!(content, Content::Link(_))
        && git::keeps_links(&absolute(names.root(), &file.tree, ""));
    let way = Way {
        temp: &temp_name(&full),
        tries,
        names: Some(names),
        links,
        still: &|now| {
            if !file.stands(now) {
                return Err(Refused::Changed);
            }
            Ok(revert.faults.check(&file.path, false)?)
        },
    };
    files::write(&full, &content, runs, &way)?;
    take_emptied(names, file);
    Ok(())
}

/// A folder that is empty after a removal goes, as git has it and as an approval does it.
fn take_emptied(names: &Names, file: &IntentFile) {
    if file.action == "delete" {
        let checkout = absolute(names.root(), &file.tree, "");
        files::remove_folders(&checkout, &checkout.join(&file.path), usize::MAX);
    }
}

/// Finishes the files of an intent, the first `wrote` of which are written: writes every other
/// one that still needs it. Returns what is written and the names of what is not (`partial`): a
/// file that is neither as it was recorded nor as it should become, one that cannot be written,
/// and one whose worktree is gone. A held file is tried `tries` times, until one stayed held.
fn finish(
    revert: &Reverts,
    intent: &Intent,
    wrote: usize,
    mut tries: usize,
) -> (Vec<Written>, Vec<String>) {
    let root = PathBuf::from(&intent.root);
    let known = checkouts(&root, intent.files.iter().map(|f| f.tree.as_str()));
    let names = names_of(&root, &intent.files);
    let mut written: Vec<Written> = Vec::new();
    let mut partial: Vec<String> = Vec::new();
    for (index, file) in intent.files.iter().enumerate() {
        let as_wanted =
            || file.current(&names) == file.wanted() && file.is(&names, file.kinds.kind.as_deref());
        let mut write = || {
            let done = write_file(revert, &names, file, tries);
            if matches!(done, Err(Refused::System(_))) {
                tries = SHORT;
            }
            done.is_ok()
        };
        let done = index < wrote
            || (known[&file.tree] && (as_wanted() || (file.as_seen(&names) && write())));
        if !done {
            partial.push(super::joined(&file.tree, &file.path));
            continue;
        }
        // The host may have ended right after the removal.
        take_emptied(&names, file);
        // What the file is now.
        let (text, hash, missing) = match (&file.action[..], &file.result) {
            ("delete", _) | (_, None) => (Some(String::new()), empty_hash(), true),
            (_, Some(h)) => {
                let bytes = hex::decode(h).unwrap_or_default();
                let hash = digest(&bytes);
                (text_if_text(&bytes), hash, false)
            }
        };
        written.push(Written {
            tree: file.tree.clone(),
            path: file.path.clone(),
            text,
            hash,
            missing,
            kinds: file.kinds.clone(),
        });
    }
    (written, partial)
}

/// Stores the journal rows of an intent once and deletes its record.
fn store(
    revert: &Reverts,
    journal: &Shared,
    intent: &Intent,
    written: Vec<Written>,
    partial: Vec<String>,
    now: i64,
) -> ApiResult<Value> {
    let rec = Record {
        workspace: &intent.workspace,
        revert: &intent.revert,
        change: &intent.change,
        target: &intent.target,
        target_text: &intent.target_text,
        episode_title: intent.episode_title.clone(),
        files: written,
        staged: (intent.staged.iter())
            .filter(|name| !partial.contains(name))
            .cloned()
            .collect(),
        partial,
        retire: intent.retire.clone(),
        edits: &intent.edits,
        digest: &intent.digest,
        now,
    };
    let result = journal.with(|j| {
        j.transact(|c| {
            // A recovery that finds the revert already stored changes nothing.
            let known: Option<String> = c
                .query_row(
                    "SELECT result FROM reverts WHERE change=?1",
                    [&intent.change],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(known) = known {
                return Ok(serde_json::from_str::<Value>(&known)?);
            }
            let mut result = record::record(c, &rec)?;
            if let Some(plan) = undone::follow(c, &undo_of(c, &rec, &result)?)? {
                result["plan"] = plan;
                c.execute(
                    "UPDATE reverts SET result=?2 WHERE change=?1",
                    params![intent.change, serde_json::to_string(&result)?],
                )?;
            }
            c.execute(
                "INSERT OR IGNORE INTO commands(change, method, digest, result, at)
                 VALUES (?1, 'revert.apply', ?2, ?3, ?4)",
                params![
                    intent.change,
                    intent.params,
                    serde_json::to_string(&result)?,
                    now
                ],
            )?;
            Ok(result)
        })
        .map_err(internal)
    })?;
    let _ = files::take_away(&intent_path(revert, &intent.change));
    Ok(result)
}

/// What the plan has to know of an undo that was just recorded (docs/desktop.md section 8.3).
fn undo_of<'a>(
    c: &Connection,
    rec: &Record<'a>,
    result: &Value,
) -> rusqlite::Result<undone::Undo<'a>> {
    let event = c.query_row(
        "SELECT id FROM events WHERE episode=?1 AND kind='revert'",
        [result["episode"].as_i64()],
        |row| row.get(0),
    )?;
    let files = rec.files.iter();
    Ok(undone::Undo {
        workspace: rec.workspace,
        event,
        files: files.map(|f| (f.tree.clone(), f.path.clone())).collect(),
        since: gone_back_to(rec.target),
        at: rec.now,
    })
}

/// The first moment that is taken back by a target that goes back to a moment: everything since then,
/// whoever changed it.
fn gone_back_to(target: &Value) -> Option<i64> {
    match Target::parse(target) {
        Ok(Target::Files {
            scope:
                ScopeRef::Wide {
                    scope: Scope::Since { since, until: None },
                    who: None,
                },
            ..
        }) => Some(since),
        _ => None,
    }
}

/// What the undo of a preview would leave in the folder.
pub struct Leaves {
    /// The folder of the project.
    pub root: PathBuf,
    /// The moment whose files these are: the last one before what is taken back, for an undo that goes back
    /// to a moment, else the one of the preview, which is the folder without one change.
    pub moment: i64,
    pub files: Vec<Leaf>,
}

/// One file of it.
pub struct Leaf {
    pub tree: String,
    pub path: String,
    /// `Kinds::kind`
    pub kind: Option<String>,
    /// `None` for no file.
    pub bytes: Option<Vec<u8>>,
}

/// What the undo of a preview would leave, for a branch with it (docs/inside.md section 8), under the
/// checks of `apply`: the preview is of this project and has this digest, and every file is as it saw it.
/// It writes nothing, and the preview stands as before.
pub fn leaves(
    revert: &Reverts,
    journal: &Shared,
    workspace: &str,
    (preview, digest_): (&str, &str),
    now: i64,
) -> ApiResult<Leaves> {
    let held = {
        let previews = revert
            .previews
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let held = previews.get(preview).filter(|p| {
            p.workspace == workspace
                && p.ok
                && p.digest == digest_
                && now.saturating_sub(p.created) < super::PREVIEW_TTL_MS
        });
        held.map(|p| {
            let files = p.files.iter().map(|f| IntentFile {
                tree: f.tree.clone(),
                path: f.path.clone(),
                action: f.action.to_owned(),
                current_sha256: f.current_sha.clone(),
                result: f.result.as_ref().map(hex::encode),
                kinds: f.kinds.clone(),
            });
            let since = gone_back_to(&p.target);
            let moment = since.map_or(p.created, |since| since - 1);
            (moment, files.collect::<Vec<_>>())
        })
    };
    let (moment, files) = held.ok_or_else(preview_again)?;
    if !files.iter().any(IntentFile::changes) {
        return Err(preview_again());
    }
    let root = PathBuf::from(journal.with(|j| j.workspace_root_of(workspace))?);
    let known = checkouts(&root, files.iter().map(|f| f.tree.as_str()));
    let names = names_of(&root, &files);
    let moved = files
        .iter()
        .filter(|f| !known[&f.tree] || !f.as_seen(&names));
    let moved: Vec<String> = moved.map(|f| super::joined(&f.tree, &f.path)).collect();
    if !moved.is_empty() {
        return Err(moved_since(&moved));
    }
    let files = files.into_iter().map(|file| Leaf {
        bytes: file.left(),
        tree: file.tree,
        path: file.path,
        kind: file.kinds.kind,
    });
    Ok(Leaves {
        files: files.collect(),
        root,
        moment,
    })
}

/// At host start: completes each intent record an earlier host left behind (step 4's record).
pub fn recover(revert: &Reverts, journal: &Shared, now: i64) {
    let _lock = revert.lock.lock().unwrap_or_else(PoisonError::into_inner);
    let Ok(entries) = fs::read_dir(folder(revert)) else {
        return;
    };
    let mut records: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    records.sort();
    for path in records {
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(intent) = serde_json::from_slice::<Intent>(&bytes) else {
            // Not a record this host wrote: leave it for a person to look at.
            continue;
        };
        // Its rows are there and only the record was left: the files may be others by now.
        if stored(journal, &intent.change, &intent.params).is_ok_and(|known| known.is_some()) {
            let _ = files::take_away(&path);
            continue;
        }
        let _away = person::keep_away(journal, &intent.workspace);
        let (written, partial) = finish(revert, &intent, 0, LONG);
        let _ = store(
            revert,
            journal,
            &intent,
            written,
            partial,
            now.max(intent.at),
        );
    }
}
