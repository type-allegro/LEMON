//! `journal.record` for the VS Code (person) and git channels (docs/extension.md section 5.3).
use super::{
    Journal, confidence, internal, paths,
    relink::Maker,
    rows::{
        self, Ep, MAX_TEXT, NewEp, NewEvent, add_event, create_ep, eps, latest_version, next_seq,
        save_ep, sha256, store_version,
    },
};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    background,
    flow::live::day_of,
};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde_json::json;
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};

/// A person episode groups saves until this long passes without one.
const PERSON_GAP: i64 = 30 * 60 * 1000;

/// Title of a person episode that has an edit.
const TITLE_EDITS: &str = "Your edits";
/// Title of a person episode that has decisions and no edit yet.
const TITLE_DECISIONS: &str = "Your decisions";

/// The person's episode of a workspace at `now` for a decision: the latest one when its last
/// activity is less than 30 minutes old, else a new one titled `Your decisions`.
pub(super) fn person_episode(c: &Connection, workspace: &str, now: i64) -> Result<Ep> {
    person_episode_in(c, workspace, "", None, now, TITLE_DECISIONS)
}

/// The person's latest episode, else a new one with `title`.
fn person_episode_in(
    c: &Connection,
    workspace: &str,
    tree: &str,
    branch: Option<&str>,
    now: i64,
    title: &str,
) -> Result<Ep> {
    let found = eps(
        c,
        "WHERE workspace=?1 AND actor='person' AND updated>?2 ORDER BY updated DESC, id DESC LIMIT 1",
        params![workspace, now - PERSON_GAP],
    )?;
    if let Some(ep) = found.into_iter().next() {
        return Ok(ep);
    }
    let mut ep = create_ep(
        c,
        NewEp {
            workspace,
            actor: "person",
            session: "",
            title: title.to_owned(),
            model: None,
            tree,
            branch: branch.map(str::to_owned),
            at: now,
        },
    )?;
    c.execute("UPDATE sessions SET state='idle' WHERE id=?1", [ep.id])?;
    ep.state = "idle".to_owned();
    Ok(ep)
}

mod batch;
mod staged;
pub(crate) use staged::staged_otherwise;

/// The file at `HEAD` of a tree, when git can show it: through the tree's long-lived
/// `git cat-file --batch`, else through a `git show` of its own. Never waits more than 3 s for one
/// answer of either.
pub(super) fn git_show(tree: &Path, path: &str) -> Option<Vec<u8>> {
    batch::show(tree, path, show_once)
}

/// The files of `tree` at `HEAD`, for one look at many of them.
pub(super) fn head_of(tree: &Path) -> batch::Head<'_> {
    batch::Head::of(tree, show_once)
}

/// `git -C <tree> show HEAD:<path>`.
fn show_once(tree: &Path, path: &str) -> Option<Vec<u8>> {
    git_output(tree, &["show", &format!("HEAD:{path}")])
}

/// The output of `git -C <tree> <args>` when it succeeds within 3 s.
pub(super) fn git_output(tree: &Path, args: &[&str]) -> Option<Vec<u8>> {
    git_output_within(tree, args, Duration::from_secs(3))
}

#[cfg(test)]
thread_local! {
    static STARTED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How often this thread started git for an output.
#[cfg(test)]
pub(super) fn started() -> usize {
    STARTED.get()
}

/// The output of `git -C <tree> <args>` when it succeeds within `limit`; a git that has not ended
/// by then is ended and answers nothing. Starting git counts: on a machine that compiles on every
/// core, starting it alone can take longer than 3 s.
fn git_output_within(tree: &Path, args: &[&str], limit: Duration) -> Option<Vec<u8>> {
    #[cfg(test)]
    STARTED.set(STARTED.get() + 1);
    let mut child = background::command("git")
        .arg("-C")
        .arg(tree)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = out.by_ref().take(64 * 1024 * 1024).read_to_end(&mut bytes);
        bytes
    });
    let deadline = Instant::now() + limit;
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(2)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader.join().ok()?;
    ok.then_some(bytes)
}

/// Whether every line of `text` ends with CR LF and there is at least one.
pub(super) fn is_crlf(text: &[u8]) -> bool {
    let newlines = text.iter().filter(|b| **b == b'\n').count();
    newlines > 0 && text.windows(2).filter(|w| *w == b"\r\n").count() == newlines
}

/// The baseline from `git show`, in the line endings of the saved text. A checkout with
/// `core.autocrlf` (the default of Git for Windows) holds CR LF on disk and LF in the blob; a
/// baseline left as it is would differ from the first save on every line.
pub(super) fn in_endings_of(base: Vec<u8>, body: &str) -> Vec<u8> {
    if !is_crlf(body.as_bytes()) || base.contains(&b'\r') {
        return base;
    }
    let mut out = Vec::with_capacity(base.len() + base.len() / 16);
    for byte in base {
        if byte == b'\n' {
            out.push(b'\r');
        }
        out.push(byte);
    }
    out
}

pub(super) fn as_text(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes)
        .ok()
        .filter(|t| t.len() <= MAX_TEXT && !t.contains('\0'))
}

fn require_dir(root: &str) -> ApiResult<PathBuf> {
    let path = PathBuf::from(root);
    if root.is_empty() || !path.is_absolute() {
        return Err(fail(ErrorKind::Invalid, "Give an absolute folder path."));
    }
    if !path.is_dir() {
        return Err(fail(ErrorKind::NotFound, "That folder does not exist."));
    }
    Ok(path)
}

/// What the person made of a file of a checkout.
pub(super) struct Save<'a> {
    /// The top of the checkout, and the path from there.
    pub root: &'a Path,
    pub path: &'a str,
    /// `None` for a file that is gone.
    pub text: Option<&'a str>,
    /// The file in `HEAD`, for one that has no version yet.
    pub head: Option<Vec<u8>>,
    pub at: i64,
    /// The host saw it change (docs/desktop.md section 6.7). Else an editor told the save.
    pub seen: bool,
}

impl Journal {
    /// A save in the editor. Stores a person `edit` only when the text differs from the latest
    /// stored version of that path. The first save of a path stores a baseline first.
    pub fn record_vscode(
        &mut self,
        root: &str,
        path: &str,
        body: &str,
        now: i64,
    ) -> ApiResult<usize> {
        let start = require_dir(root)?;
        if !paths::valid_relative(path) {
            return Err(fail(ErrorKind::Invalid, "The path is not valid."));
        }
        let found = paths::resolve(&start);
        let Some(rel) = paths::inside(&found.tree_abs, &start.join(path)) else {
            return Err(fail(
                ErrorKind::Invalid,
                "The path is outside the workspace.",
            ));
        };
        let ws_id = paths::workspace_id(&found.root);
        let known = latest_version(self.db(), &ws_id, &found.tree, &rel)
            .map_err(internal)?
            .is_some();
        self.record_save(Save {
            root: &found.tree_abs,
            path: &rel,
            text: Some(body),
            head: match known {
                true => None,
                false => git_show(&found.tree_abs, &rel),
            },
            at: now,
            seen: false,
        })
    }

    /// A save in LEMON's own window, which knows what the file was before it (docs/desktop.md section 6.7).
    pub(crate) fn record_own(
        &mut self,
        root: &Path,
        path: &str,
        before: Vec<u8>,
        text: &str,
        at: i64,
    ) -> ApiResult<usize> {
        self.record_save(Save {
            root,
            path,
            text: Some(text),
            head: Some(before),
            at,
            seen: false,
        })
    }

    /// Stores what the person made of a file, unless the newest version has it already.
    pub(super) fn record_save(&mut self, save: Save<'_>) -> ApiResult<usize> {
        let found = paths::resolve(save.root);
        let rel = save.path;
        let branch = found.gitdir.as_deref().and_then(paths::branch_of);
        let body = save.text.unwrap_or("");
        let missing = save.text.is_none();
        let hash = sha256(body.as_bytes());
        self.transact(|c| {
            let ws = rows::ensure_workspace(c, &found.root)?;
            rows::ensure_tree(
                c,
                &ws.id,
                &found.tree,
                found.gitdir.as_deref(),
                branch.as_deref(),
            )?;
            let mut latest = latest_version(c, &ws.id, &found.tree, rel)?;
            if latest.is_none() {
                // A file HEAD does not hold may have been there before the first save LEMON sees,
                // unless that save made it.
                let first = match save.head {
                    Some(_) => Some(false),
                    None => {
                        super::scan::made_by_last_write(&found.tree_abs.join(rel)).then_some(true)
                    }
                };
                let bytes = in_endings_of(save.head.unwrap_or_default(), body);
                let base = sha256(&bytes);
                let text = as_text(&bytes);
                store_version(c, &ws.id, &found.tree, rel, text, &base, first, None)?;
                latest = latest_version(c, &ws.id, &found.tree, rel)?;
                if latest.as_ref().is_some_and(|v| v.is(&hash, missing)) {
                    return Ok(0);
                }
            }
            // A version no event wrote is what the look before a turn found
            // (docs/extension.md section 4.8).
            let same = latest.filter(|v| v.is(&hash, missing));
            if same
                .as_ref()
                .is_some_and(|v| !save.seen || v.event.is_some())
            {
                return Ok(0);
            }
            let mut ep = person_episode_in(
                c,
                &ws.id,
                &found.tree,
                branch.as_deref(),
                save.at,
                TITLE_EDITS,
            )?;
            // An episode that so far holds decisions only becomes one of edits with its first edit.
            if ep.counts.edits == 0 {
                TITLE_EDITS.clone_into(&mut ep.title);
            }
            let seq = next_seq(c)?;
            if let Some(version) = same {
                rows::remove_newest(c, &version)?;
            }
            let stored = store_version(
                c,
                &ws.id,
                &found.tree,
                rel,
                as_text(body.as_bytes()),
                &hash,
                Some(missing),
                Some(seq),
            )?;
            let summary = match missing {
                true => format!("Deleted {rel} (-{})", stored.removed),
                false => format!("Saved {rel} (+{} -{})", stored.added, stored.removed),
            };
            add_event(
                c,
                &NewEvent {
                    seq,
                    workspace: &ws.id,
                    episode: ep.id,
                    at: save.at,
                    actor: "person",
                    kind: "edit",
                    summary: super::claude::summary("", &summary),
                    files: vec![rel.to_owned()],
                    detail: stored.edit(rel),
                },
            )?;
            if save.seen {
                confidence::set(c, seq, &confidence::by_person())?;
            }
            ep.counts.edits += 1;
            ep.last_edit = seq;
            ep.touch(save.at, "idle");
            save_ep(c, &mut ep)?;
            Ok(1)
        })
        .map_err(internal)
    }

    /// A commit made at `at`. One per sha and workspace.
    pub fn record_git(
        &mut self,
        root: &str,
        sha: &str,
        subject: &str,
        refs: &str,
        files: &[String],
        at: i64,
    ) -> ApiResult<usize> {
        let start = require_dir(root)?;
        let sha_ok = (7..=64).contains(&sha.len())
            && sha
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if !sha_ok {
            return Err(fail(ErrorKind::Invalid, "The commit ID is not valid."));
        }
        if subject.chars().count() > 2000 || refs.chars().count() > 4000 {
            return Err(fail(ErrorKind::Invalid, "The commit text is too long."));
        }
        let found = paths::resolve(&start);
        let branch = refs
            .split(',')
            .find_map(|part| part.trim().strip_prefix("HEAD -> ").map(str::to_owned))
            .or_else(|| found.gitdir.as_deref().and_then(paths::branch_of));
        let subject = super::claude::line(subject, 500);
        let files: Vec<String> = files.iter().take(500).cloned().collect();
        self.transact(|c| {
            let ws = rows::ensure_workspace(c, &found.root)?;
            let tree_branch = found.gitdir.as_deref().and_then(paths::branch_of);
            rows::ensure_tree(
                c,
                &ws.id,
                &found.tree,
                found.gitdir.as_deref(),
                tree_branch.as_deref(),
            )?;
            let seen: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM commits WHERE workspace=?1 AND sha=?2)",
                params![ws.id, sha],
                |r| r.get(0),
            )?;
            if seen {
                return Ok(0);
            }
            let mut detail = json!({"kind":"commit","sha":sha,"subject":subject,"branch":branch});
            let mut during = None;
            // A commit is not made before the command that made it.
            let made = super::relink::maker(c, &ws.id, &found.tree, at, true)?;
            let (committer, at) = match made {
                Maker::Session(session, ran) => (Some(session), at.max(ran.start)),
                Maker::Alone(session, Some(ran)) => {
                    let command = super::relink::during(&ran);
                    detail["during"] = json!(command);
                    during = Some(command);
                    (Some(session), at.max(ran.start))
                }
                Maker::Several(sessions) => {
                    detail["candidates"] = json!(sessions);
                    (None, at)
                }
                Maker::Alone(_, None) | Maker::Nobody => (None, at),
            };
            let (episode, actor) = match committer {
                Some(id) => {
                    let ep = rows::load_ep(c, id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
                    (ep.id, ep.actor)
                }
                None => {
                    let (from, to) = day_of(c, at);
                    let existing = eps(
                        c,
                        "WHERE workspace=?1 AND actor='git' AND started>=?2 AND started<?3
                         ORDER BY id DESC LIMIT 1",
                        params![ws.id, from, to],
                    )?;
                    let mut ep = match existing.into_iter().next() {
                        Some(ep) => ep,
                        None => create_ep(
                            c,
                            NewEp {
                                workspace: &ws.id,
                                actor: "git",
                                session: "",
                                title: "Commits".to_owned(),
                                model: None,
                                tree: &found.tree,
                                branch: branch.clone(),
                                at,
                            },
                        )?,
                    };
                    // The day's session holds the commits of every tree.
                    if ep.tree != found.tree {
                        detail["tree"] = json!(found.tree);
                    }
                    ep.touch(at, "idle");
                    save_ep(c, &mut ep)?;
                    (ep.id, ep.actor)
                }
            };
            let seq = next_seq(c)?;
            add_event(
                c,
                &NewEvent {
                    seq,
                    workspace: &ws.id,
                    episode,
                    at,
                    actor: &actor,
                    kind: "commit",
                    summary: super::relink::words(sha, &subject, during.as_deref()),
                    files,
                    detail,
                },
            )?;
            c.execute(
                "INSERT INTO commits(workspace, sha, event) VALUES (?1, ?2, ?3)",
                params![ws.id, sha, seq],
            )?;
            if let Some(session) = committer {
                // The turn may be over: nothing else would tell the windows of this row.
                let episode =
                    c.query_row("SELECT episode FROM events WHERE id=?1", [seq], |r| {
                        r.get(0)
                    })?;
                rows::joined(c, session, episode, at)?;
            }
            Ok(1)
        })
        .map_err(internal)
    }
}
