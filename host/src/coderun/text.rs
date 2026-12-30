//! The sentences of Runs the Run tab and the timeline show (docs/extension.md sections 14.4,
//! 14.5 and 14.7), each a coded sentence with its English text, and the prompts LEMON sends to
//! agents (which are not UI text: the agent reads them).
use super::{aside::Move, held::held};
use crate::{
    api::{ApiError, ErrorKind, INTERNAL},
    coded,
    coded::{Coded, counted},
};
use serde_json::{Value, json};
use std::io;

/// The words of a Run's title in the names of its branches: small letters and digits, at most 3 words
/// and 24 letters with the dashes. `None` when the title has none, as one in Korean.
pub fn branch_words(title: &str) -> Option<String> {
    const MOST: usize = 24;
    let title = title.to_lowercase();
    let mut words = title
        .split(|c: char| !matches!(c, 'a'..='z' | '0'..='9'))
        .filter(|word| !word.is_empty());
    let first = words.next()?;
    let mut name = first[..first.len().min(MOST)].to_owned();
    for word in words.take(2) {
        if name.len() + 1 + word.len() > MOST {
            break;
        }
        name.push('-');
        name.push_str(word);
    }
    Some(name)
}

/// `source` on one line of at most `most` characters: cut at the end of a word, with an ellipsis.
pub fn clipped(source: &str, most: usize) -> String {
    let line = source.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= most {
        return line;
    }
    let head: String = line.chars().take(most.saturating_sub(1)).collect();
    // Whether the cut is at the end of a word already.
    let whole = line.chars().nth(most.saturating_sub(1)) == Some(' ');
    let kept = match head.rfind(' ') {
        // A word longer than half the line is cut: most of the line would be gone with it.
        Some(at) if !whole && head[..at].chars().count() * 2 >= most => &head[..at],
        _ => &head[..],
    };
    let kept = kept.trim_end_matches(|c: char| c.is_whitespace() || ",;:.-–—(".contains(c));
    format!("{kept}…")
}

pub fn tool_label(tool: &str) -> &'static str {
    match tool {
        "codex" => "Codex",
        _ => "Claude Code",
    }
}

fn code_text(code: Option<i64>) -> String {
    code.map_or_else(|| "none".to_owned(), |c| c.to_string())
}

/// The card of an attempt whose check failed while LEMON retries (section 14.4).
pub fn attempt_retrying(number: i64, command: &str, code: Option<i64>) -> Coded {
    let code = code_text(code);
    coded!(
        "run.attempt.retrying",
        json!({ "number": number, "command": command, "code": code }),
        format!(
            "Attempt {number} failed: {command} exit {code}. LEMON retries up to 2 times, then stops and asks you."
        )
    )
}

/// The card of an agent whose third attempt failed its check (section 14.4).
pub fn attempt_stopped(number: i64, command: &str, code: Option<i64>) -> Coded {
    let code = code_text(code);
    coded!(
        "run.attempt.stopped",
        json!({ "number": number, "command": command, "code": code }),
        format!(
            "Attempt {number} failed: {command} exit {code}. LEMON does not try again; tell the agent what to do or stop it."
        )
    )
}

/// Why an agent did not start or go on, as the sentence around it takes it, and in English. A
/// sentence of LEMON goes in with its code, so that the whole reads in one language (section
/// 6.13); what the agent or the system said stays as it was said, in quotation marks.
fn reason(refused: &ApiError) -> (Value, String) {
    let ours = match &refused.coded {
        Some(said) => Some((**said).clone()),
        None if refused.kind == ErrorKind::Internal && refused.message == INTERNAL => {
            Some(coded!("run.refused.internal", json!({}), INTERNAL))
        }
        None => None,
    };
    match ours {
        Some(said) => (json!(said), said.text),
        None => {
            let quoted = format!("“{}”", refused.message);
            (json!(quoted), quoted)
        }
    }
}

pub fn start_failed(tool: &str, refused: &ApiError) -> Coded {
    let label = tool_label(tool);
    let (reason, text) = reason(refused);
    coded!(
        "run.attempt.startFailed",
        json!({ "tool": label, "reason": reason }),
        format!("{label} could not start: {text}")
    )
}

pub fn continue_failed(tool: &str, refused: &ApiError) -> Coded {
    let label = tool_label(tool);
    let (reason, text) = reason(refused);
    coded!(
        "run.attempt.continueFailed",
        json!({ "tool": label, "reason": reason }),
        format!("{label} could not continue: {text}")
    )
}

pub fn session_failed(tool: &str, number: i64) -> Coded {
    let label = tool_label(tool);
    coded!(
        "run.attempt.sessionFailed",
        json!({ "tool": label, "number": number }),
        format!("{label}'s work ended with an error on attempt {number}.")
    )
}

pub fn attempt_lost(number: i64) -> Coded {
    coded!(
        "run.attempt.lost",
        json!({ "number": number }),
        format!(
            "Attempt {number} was lost when LEMON restarted. Nothing restarts until you retry it."
        )
    )
}

pub fn markers_left(path: &str) -> Coded {
    coded!(
        "run.attempt.markersLeft",
        json!({ "path": path }),
        format!("{path} still has conflict markers after the agent's merge.")
    )
}

pub fn pick_failed(letter: &str) -> Coded {
    coded!(
        "run.attempt.pickFailed",
        json!({ "letter": letter }),
        format!("The result of copy {letter} does not apply on the new base.")
    )
}

pub fn commit_failed(letter: &str) -> Coded {
    coded!(
        "run.attempt.commitFailed",
        json!({ "letter": letter }),
        format!("LEMON could not commit the changes of copy {letter}.")
    )
}

/// `agents` are those that changed the file, by name.
pub fn conflict(path: &str, agents: &[String]) -> Coded {
    match agents {
        [first, second] => coded!(
            "run.event.conflictTwo",
            json!({ "path": path, "first": first, "second": second }),
            format!("Conflict in {path}: {first} and {second} changed the same lines.")
        ),
        [] | [_] => coded!(
            "run.event.conflictOne",
            json!({ "path": path }),
            format!("Conflict in {path}: the agents' versions do not fit together.")
        ),
        more => {
            let agents = more.join(", ");
            coded!(
                "run.event.conflict",
                json!({ "path": path, "agents": agents }),
                format!("Conflict in {path}: {agents} changed the same lines.")
            )
        }
    }
}

pub fn merged(count: i64) -> Coded {
    coded!(
        "run.event.merged",
        json!({ "count": count }),
        format!(
            "Merged into the scratch tree: {}.",
            counted(count, "file", "files")
        )
    )
}

pub fn chose(path: &str, agent: &str) -> Coded {
    coded!(
        "run.event.chose",
        json!({ "path": path, "agent": agent }),
        format!("Conflict in {path}: you chose {agent}'s version.")
    )
}

pub fn chose_editor(path: &str) -> Coded {
    coded!(
        "run.event.choseEditor",
        json!({ "path": path }),
        format!("Conflict in {path}: you resolved it in the merge editor.")
    )
}

pub fn asked_merge(path: &str, agent: &str) -> Coded {
    coded!(
        "run.event.askedMerge",
        json!({ "path": path, "agent": agent }),
        format!("Conflict in {path}: you asked {agent} to merge both versions.")
    )
}

pub fn agent_merged(path: &str, agent: &str) -> Coded {
    coded!(
        "run.event.agentMerged",
        json!({ "path": path, "agent": agent }),
        format!("Conflict in {path}: {agent} merged both versions.")
    )
}

/// The merged tree's check (section 14.4): `npm test passed 52 of 52 on the merged tree.`
pub fn merged_verify(
    command: &str,
    passed: bool,
    code: Option<i64>,
    tests: (Option<i64>, Option<i64>),
) -> Coded {
    match (passed, code, tests) {
        (true, _, (Some(ok), Some(bad))) => {
            let total = ok + bad;
            coded!(
                "run.event.verifyPassedCount",
                json!({ "command": command, "passed": ok, "total": total }),
                format!("{command} passed {ok} of {total} on the merged tree.")
            )
        }
        (true, _, _) => coded!(
            "run.event.verifyPassed",
            json!({ "command": command }),
            format!("{command} passed on the merged tree.")
        ),
        (false, None, _) => coded!(
            "run.event.verifyStopped",
            json!({ "command": command }),
            format!("{command} did not finish on the merged tree.")
        ),
        (false, Some(code), _) => {
            let code = code.to_string();
            coded!(
                "run.event.verifyFailed",
                json!({ "command": command, "code": code }),
                format!("{command} failed with exit {code} on the merged tree.")
            )
        }
    }
}

pub fn approved() -> Coded {
    coded!("run.event.approved", json!({}), "Approved by you.")
}

pub fn recheck_same(branch: &str, head: &str) -> Coded {
    coded!(
        "run.event.recheckSame",
        json!({ "branch": branch, "head": head }),
        format!("Recheck: {branch} is still at {head}, where this task started.")
    )
}

pub fn applied(count: i64, branch: &str) -> Coded {
    coded!(
        "run.event.applied",
        json!({ "count": count, "branch": branch }),
        format!(
            "Applied {} to {branch}, once.",
            counted(count, "file", "files")
        )
    )
}

/// Some files of the result were left out and wait in a Run of their own: the first five by name.
pub fn applied_part(count: i64, branch: &str, rest: &[String]) -> Coded {
    let mut left = rest.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
    if rest.len() > 5 {
        left.push_str(", …");
    }
    let files = counted(count, "file", "files");
    let waits = rest.len();
    // The forms of a sentence go by one count, which is the one of the applied files.
    if waits == 1 {
        coded!(
            "run.event.appliedPartOne",
            json!({ "count": count, "branch": branch, "left": left }),
            format!("Applied {files} to {branch}, once. 1 file waits: {left}.")
        )
    } else {
        coded!(
            "run.event.appliedPart",
            json!({ "count": count, "branch": branch, "waits": waits, "left": left }),
            format!("Applied {files} to {branch}, once. {waits} files wait: {left}.")
        )
    }
}

pub fn apply_repeated() -> Coded {
    coded!(
        "run.event.applyRepeated",
        json!({}),
        "Approve pressed again: same result returned, nothing written."
    )
}

/// The replay of a host start stopped at `path`: somebody changed it (`left.changed` has all such
/// files), or git could not read the Run's version of it.
pub fn apply_stopped(path: &str, left: &Left) -> Coded {
    match (left.ours.as_slice(), left.changed.as_slice()) {
        ([], []) => coded!(
            "run.notice.applyUnread",
            json!({ "path": path }),
            format!(
                "git could not read this task's {path}, so LEMON stopped applying the task. Nothing is applied: every file it had written is back as it was."
            )
        ),
        ([], [one]) if one == path => coded!(
            "run.notice.applyStopped",
            json!({ "path": path }),
            format!(
                "{path} changed while LEMON applied this task, so LEMON stopped. That file stays as it is and may hold a part of the task's version. Every other file is as it was."
            )
        ),
        (files, []) => {
            let files = files.join(", ");
            coded!(
                "run.notice.applyStoppedHalf",
                json!({ "path": path, "files": files }),
                format!(
                    "LEMON stopped applying this task at {path} and could not put everything back. These files hold the task's version: {files}. Every other file is as it was."
                )
            )
        }
        _ => stopped_changed(path, left).1,
    }
}

/// `path` was changed right before LEMON was to write it: the refusal of the approval, and the
/// sentence for the Run page.
pub fn file_changed(path: &str, left: &Left) -> (Coded, Coded) {
    if *left == Left::default() {
        return (
            folder_changed(&[path.to_owned()]),
            coded!(
                "run.notice.fileChanged",
                json!({ "path": path }),
                format!(
                    "{path} changed right before LEMON was to write it, so LEMON stopped. Nothing is applied: that file stays as it is now, and every other file is as it was."
                )
            ),
        );
    }
    let mut left = left.clone();
    left.changed.push(path.to_owned());
    left.changed.sort();
    stopped_changed(path, &left)
}

/// An approval stopped at `path`, and files somebody changed stay as they are.
fn stopped_changed(path: &str, left: &Left) -> (Coded, Coded) {
    let (files, changed) = (left.ours.join(", "), left.changed.join(", "));
    if files.is_empty() {
        let args = json!({ "path": path, "changed": changed });
        let text = format!(
            "LEMON stopped applying this task at {path}. These files changed meanwhile: {changed}. They stay as they are and may hold a part of the task's version. Every other file is as it was."
        );
        return (
            coded!(
                "run.refused.applyStoppedChanged",
                args.clone(),
                text.clone()
            ),
            coded!("run.notice.applyStoppedChanged", args, text),
        );
    }
    let args = json!({ "path": path, "files": files, "changed": changed });
    let text = format!(
        "LEMON stopped applying this task at {path} and could not put everything back. These files hold the task's version: {files}. These changed meanwhile, stay as they are and may hold a part of it: {changed}. Every other file is as it was."
    );
    (
        coded!(
            "run.refused.applyStoppedHalfMixed",
            args.clone(),
            text.clone()
        ),
        coded!("run.notice.applyStoppedHalfMixed", args, text),
    )
}

/// The files an approval that stopped could not put back.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Left {
    /// They hold the Run's version.
    pub ours: Vec<String>,
    /// Somebody changed them after LEMON wrote them, so they stay as they are.
    pub changed: Vec<String>,
}

/// A file of the Run could not be written: the refusal of the approval, and the same sentence for
/// the Run page.
pub fn write_failed(path: &str, error: &io::Error, left: &Left) -> (Coded, Coded) {
    let reason = error.to_string();
    let (files, changed) = (left.ours.join(", "), left.changed.join(", "));
    if !left.ours.is_empty() && !left.changed.is_empty() {
        let args = json!({ "path": path, "reason": reason, "files": files, "changed": changed });
        let text = format!(
            "LEMON could not write {path} ({reason}) and could not put everything back. These files hold the task's version: {files}. These changed meanwhile and stay as they are: {changed}. Every other file is as it was."
        );
        return (
            coded!("run.refused.writeHalfMixed", args.clone(), text.clone()),
            coded!("run.notice.writeHalfMixed", args, text),
        );
    }
    if !left.ours.is_empty() {
        let args = json!({ "path": path, "reason": reason, "files": files });
        let text = format!(
            "LEMON could not write {path} ({reason}) and could not put everything back. These files hold the task's version: {files}. Every other file is as it was."
        );
        return (
            coded!("run.refused.writeHalf", args.clone(), text.clone()),
            coded!("run.notice.writeHalf", args, text),
        );
    }
    if !left.changed.is_empty() {
        let args = json!({ "path": path, "reason": reason, "changed": changed });
        let text = format!(
            "LEMON could not write {path} ({reason}). Nothing is applied. These files changed meanwhile and stay as they are: {changed}. Every other file is as it was."
        );
        return (
            coded!("run.refused.writeChanged", args.clone(), text.clone()),
            coded!("run.notice.writeChanged", args, text),
        );
    }
    match error.kind() {
        kind if held(error)
            || matches!(
                kind,
                io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem
            ) =>
        {
            let args = json!({ "path": path });
            let text = format!(
                "LEMON could not write {path}: the file or its folder is read-only, or another program has it open. Nothing is applied, and every file is as it was."
            );
            (
                coded!("run.refused.writeDenied", args.clone(), text.clone()),
                coded!("run.notice.writeDenied", args, text),
            )
        }
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => {
            let args = json!({ "path": path });
            let text = format!(
                "LEMON could not write {path}: the disk is full. Nothing is applied, and every file is as it was."
            );
            (
                coded!("run.refused.writeFull", args.clone(), text.clone()),
                coded!("run.notice.writeFull", args, text),
            )
        }
        _ => {
            let args = json!({ "path": path, "reason": reason });
            let text = format!(
                "LEMON could not write {path}: {reason}. Nothing is applied, and every file is as it was."
            );
            (
                coded!("run.refused.writeFailed", args.clone(), text.clone()),
                coded!("run.notice.writeFailed", args, text),
            )
        }
    }
}

/// A folder in the place of a file could not be moved aside: the refusal of the approval, and the same
/// sentence for the Run page.
pub fn folder_not_moved(folder: &str, error: &io::Error, left: &Left) -> (Coded, Coded) {
    if *left != Left::default() {
        return write_failed(folder, error, left);
    }
    let reason = error.to_string();
    let args = json!({ "path": folder, "reason": reason });
    let text = format!(
        "LEMON could not move the folder {folder} aside ({reason}). Nothing is applied, and every file is as it was."
    );
    (
        coded!("run.refused.folderNotMoved", args.clone(), text.clone()),
        coded!("run.notice.folderNotMoved", args, text),
    )
}

/// What an approval that stopped says (`said`), and the folders it could not give their names back, each
/// with the name it has now.
pub fn with_folders(said: (Coded, Coded), away: &[Move]) -> (Coded, Coded) {
    if away.is_empty() {
        return said;
    }
    let names = |of: fn(&Move) -> &str| away.iter().map(of).collect::<Vec<_>>().join(", ");
    let (from, to) = (names(|one| &one.from), names(|one| &one.to));
    let args = |said: &Coded| json!({ "said": said, "count": away.len(), "from": from, "to": to });
    let text = |said: &Coded| {
        let said = &said.text;
        if away.len() == 1 {
            format!("{said} LEMON could not give the folder {from} its name back: it is now {to}.")
        } else {
            format!(
                "{said} LEMON could not give these folders their names back: {from}. They are now {to}."
            )
        }
    };
    let (refusal, notice) = said;
    (
        coded!("run.refused.foldersLeft", args(&refusal), text(&refusal)),
        coded!("run.notice.foldersLeft", args(&notice), text(&notice)),
    )
}

/// The files were written and the journal could not take the approval, so they went back.
pub fn record_failed(left: &Left) -> (Coded, Coded) {
    let all: Vec<&str> = left
        .ours
        .iter()
        .chain(&left.changed)
        .map(String::as_str)
        .collect();
    if all.is_empty() {
        let text = "LEMON could not record the approval, so it put every file back. Nothing is applied. Details are in host.log.";
        return (
            coded!("run.refused.notRecorded", json!({}), text),
            coded!("run.notice.notRecorded", json!({}), text),
        );
    }
    let args = json!({ "files": all.join(", ") });
    let text = format!(
        "LEMON could not record the approval and could not put everything back. These files are not as they were: {}. Every other file is. Details are in host.log.",
        all.join(", ")
    );
    (
        coded!("run.refused.notRecordedHalf", args.clone(), text.clone()),
        coded!("run.notice.notRecordedHalf", args, text),
    )
}

pub fn being_applied() -> Coded {
    coded!(
        "run.refused.applying",
        json!({}),
        "LEMON is applying this task now. Wait until it is done."
    )
}

pub fn ended() -> Coded {
    coded!(
        "run.refused.ended",
        json!({}),
        "This task has ended. Start a new task to change it."
    )
}

pub fn folder_unread() -> Coded {
    coded!(
        "run.refused.folderUnread",
        json!({}),
        "LEMON could not read the folder's state with git. Details are in host.log."
    )
}

/// The folder is not at the Run's base any more; `paths` are up to five that moved.
pub fn folder_changed(paths: &[String]) -> Coded {
    if paths.is_empty() {
        return coded!(
            "run.refused.baseMoved",
            json!({}),
            "Your folder is at another commit than when this task started. Recheck to rebuild the task on the current state."
        );
    }
    let paths = paths.join(", ");
    coded!(
        "run.refused.folderChanged",
        json!({ "paths": paths }),
        format!(
            "Your folder changed since this task started: {paths}. Recheck to rebuild the task on the current state."
        )
    )
}

/// Folders stand where the Run writes files, and no recheck takes them away.
pub fn folder_in_place(folders: &[String]) -> Coded {
    let (count, paths) = (folders.len(), folders.join(", "));
    coded!(
        "run.refused.folderInPlace",
        json!({ "count": count, "paths": paths }),
        if count == 1 {
            format!(
                "A folder stands where this task writes a file: {paths}. Move or remove it, then apply the task again. Nothing was written."
            )
        } else {
            format!(
                "Folders stand where this task writes files: {paths}. Move or remove them, then apply the task again. Nothing was written."
            )
        }
    )
}

/// `path` is `other` with another case, which the person left out, and the disk ignores case.
pub fn one_of_two(other: &str, path: &str) -> Coded {
    coded!(
        "run.refused.oneOfTwo",
        json!({ "other": other, "path": path }),
        format!(
            "{other} and {path} are one file on this disk, which ignores case. Choose both or neither."
        )
    )
}

pub fn rejected() -> Coded {
    coded!(
        "run.event.rejected",
        json!({}),
        "Rejected by you. Nothing was applied."
    )
}

pub fn cancelled() -> Coded {
    coded!("run.event.cancelled", json!({}), "Cancelled by you.")
}

pub fn superseded() -> Coded {
    coded!(
        "run.event.superseded",
        json!({}),
        "Checked again on the current folder, in a newer copy."
    )
}

/// The turn LEMON sends an agent whose worktree failed the verify command (section 14.4).
pub fn retry_prompt(command: &str, code: Option<i64>, output: &str) -> String {
    let code = code_text(code);
    format!(
        "{command} failed with exit {code} in your worktree. Fix it and run it again.\n\n{}",
        output.trim_end()
    )
}

/// The first message of an agent that merges a conflict (section 14.4), `lines` when git left the
/// lines of both sides in the file. `words` are the person's own (docs/desktop.md section 7.14).
pub fn merge_prompt(
    path: &str,
    lines: bool,
    sides: &[(String, String)],
    tests: &[String],
    words: Option<&str>,
) -> String {
    let found = if lines {
        "The file in this folder has git conflict markers. Edit it so it keeps the intent of both sides and has no marker left.".to_owned()
    } else {
        format!(
            "git cannot merge the versions line by line: one of them deleted the file, made it another kind of file (a link, or a file that can be run), or it is not text. This folder has one of them now. Leave at {path} what keeps the intent of both sides, or remove it if it is to be gone."
        )
    };
    let mut text = format!(
        "Both agents changed {path}. Merge both versions so that both tests pass:\n\n{found}\n"
    );
    for (who, diff) in sides {
        text.push_str(&format!("\n--- {who} ---\n{}\n", diff.trim_end()));
    }
    if !tests.is_empty() {
        text.push_str("\nTest files of the worktrees:\n");
        for test in tests {
            text.push_str(&format!("- {test}\n"));
        }
    }
    if let Some(words) = words {
        text.push_str(&format!(
            "\nThe person saw both versions and wrote this. It decides where they differ:\n\n{}\n",
            words.trim()
        ));
    }
    text
}

/// What an agent of a Run is told after its task and never shown as the person's words
/// (docs/desktop.md section 7.14): that another one has the same task and what LEMON asks of it for
/// the comparison, what the person `wrote` to the conversations it goes on for, and what failed in the
/// attempts before this one.
pub fn after_task(several: bool, wrote: &[String], failed: Option<&str>) -> Option<String> {
    const SEVERAL: &str = "Another agent has the same task and works on it at the same time, each in a copy of its own. LEMON puts the results together, and the person decides where they differ. When your work is done, call the tool report_result of the MCP server lemonade once. says: what your version does, in one line of at most 60 characters in the person's language. examples: up to 5 inputs as the task writes them, each with input (at most 40 characters) and command, the command that prints what comes out. Run each command by itself in this folder before you report it: LEMON takes only commands you ran here, and runs them in copies of both versions.";
    const WROTE: &str = "Another conversation worked on this task before you. After the task the person wrote this to it, the first message first. It belongs to the task, and where the two differ, it counts:";
    let wrote: Vec<&str> = wrote.iter().map(|text| text.trim()).collect();
    let wrote = (!wrote.is_empty()).then(|| format!("{WROTE}\n\n{}", wrote.join("\n\n---\n\n")));
    let parts: Vec<&str> = several
        .then_some(SEVERAL)
        .into_iter()
        .chain(wrote.as_deref())
        .chain(failed)
        .collect();
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// The first message of an agent that fixes the merged tree (section 14.4).
pub fn fix_prompt(command: &str, code: Option<i64>, output: &str) -> String {
    let code = code_text(code);
    format!(
        "{command} failed with exit {code} on the merged tree in this folder. Fix it so that it passes, then stop.\n\n{}",
        output.trim_end()
    )
}

/// The first message of an agent of a Run: the task and the agent's extra instruction.
pub fn task_prompt(task: &str, extra: Option<&str>) -> String {
    match extra.map(str::trim).filter(|e| !e.is_empty()) {
        Some(extra) => format!("{task}\n\n{extra}"),
        None => task.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_branch_has_the_first_words_of_the_title() {
        for (title, words) in [
            ("Import dates in CSV files", Some("import-dates-in")),
            ("  Fix #42: the login/logout  ", Some("fix-42-the")),
            ("CSV 파일에서 날짜 읽기", Some("csv")),
            ("날짜 읽기", None),
            ("...", None),
            // 24 letters at most, the dashes among them; a word that does not fit stays away whole.
            ("Internationalize dashboard", Some("internationalize")),
            ("Refactor authentication 2", Some("refactor-authentication")),
            ("abcdefgh abcdefgh abcdef", Some("abcdefgh-abcdefgh-abcdef")),
            ("abcdefgh abcdefgh abcdefg", Some("abcdefgh-abcdefgh")),
            // Only a first word that is longer is cut.
            (
                "abcdefghijklmnopqrstuvwxyz0123 b",
                Some("abcdefghijklmnopqrstuvwx"),
            ),
        ] {
            assert_eq!(branch_words(title).as_deref(), words, "{title}");
        }
    }

    /// Section 14.5: every file that is not as it was has its name in the notice.
    #[test]
    fn an_approval_that_stopped_names_every_file_it_left() {
        let left = |ours: &[&str], changed: &[&str]| Left {
            ours: ours.iter().map(|&s| s.to_owned()).collect(),
            changed: changed.iter().map(|&s| s.to_owned()).collect(),
        };
        for (left, code) in [
            (left(&[], &[]), "run.notice.applyUnread"),
            (left(&[], &["a.txt"]), "run.notice.applyStopped"),
            (left(&[], &["b.txt"]), "run.notice.applyStoppedChanged"),
            (
                left(&[], &["a.txt", "b.txt"]),
                "run.notice.applyStoppedChanged",
            ),
            (left(&["c.txt"], &[]), "run.notice.applyStoppedHalf"),
            (
                left(&["c.txt"], &["a.txt"]),
                "run.notice.applyStoppedHalfMixed",
            ),
        ] {
            let said = apply_stopped("a.txt", &left);
            assert_eq!(said.code, code);
            for name in left.ours.iter().chain(&left.changed) {
                assert!(said.text.contains(name.as_str()), "{}", said.text);
            }
        }
        for (left, refusal, notice, files) in [
            (left(&[], &[]), "folderChanged", "fileChanged", ""),
            (
                left(&[], &["b.txt"]),
                "applyStoppedChanged",
                "applyStoppedChanged",
                "",
            ),
            (
                left(&["c.txt"], &[]),
                "applyStoppedHalfMixed",
                "applyStoppedHalfMixed",
                "c.txt",
            ),
        ] {
            let said = file_changed("a.txt", &left);
            assert_eq!(said.0.code, format!("run.refused.{refusal}"));
            assert_eq!(said.1.code, format!("run.notice.{notice}"));
            assert_eq!(said.1.args["files"].as_str().unwrap_or(""), files);
            for name in left.ours.iter().chain(&left.changed) {
                assert!(said.0.text.contains(name.as_str()), "{}", said.0.text);
            }
            assert!(said.0.text.contains("a.txt") && said.1.text.contains("a.txt"));
        }
    }

    #[test]
    fn a_count_of_files_reads_in_the_singular_for_one() {
        for (count, merged_text, applied_text) in [
            (
                0,
                "Merged into the scratch tree: 0 files.",
                "Applied 0 files to main, once.",
            ),
            (
                1,
                "Merged into the scratch tree: 1 file.",
                "Applied 1 file to main, once.",
            ),
            (
                4,
                "Merged into the scratch tree: 4 files.",
                "Applied 4 files to main, once.",
            ),
        ] {
            let merged = merged(count);
            assert_eq!(merged.text, merged_text);
            assert_eq!(merged.args["count"], count);
            let applied = applied(count, "main");
            assert_eq!(applied.text, applied_text);
            assert_eq!(applied.args["count"], count);
        }
    }

    #[test]
    fn why_an_agent_did_not_start_is_a_sentence_of_lemon_or_a_quotation() {
        let refused = crate::api::refuse(
            ErrorKind::Invalid,
            coded!(
                "session.refused.notInstalled",
                json!({ "tool": "Codex" }),
                "Codex is not installed on this computer, or not in PATH."
            ),
        );
        for (said, code, start) in [
            (
                start_failed("codex", &refused),
                "run.attempt.startFailed",
                "Codex could not start: ",
            ),
            (
                continue_failed("codex", &refused),
                "run.attempt.continueFailed",
                "Codex could not continue: ",
            ),
        ] {
            assert_eq!(said.code, code);
            assert_eq!(said.text, format!("{start}{}", refused.message));
            assert_eq!(said.args["reason"]["code"], "session.refused.notInstalled");
            assert_eq!(said.args["reason"]["args"]["tool"], "Codex");
        }
        // The sentence of a failure inside the host has no code where it is made.
        let inside = crate::api::fail(ErrorKind::Internal, INTERNAL);
        let said = start_failed("codex", &inside);
        assert_eq!(said.args["reason"]["code"], "run.refused.internal");
        assert_eq!(
            said.text,
            "Codex could not start: LEMON's background program could not do this."
        );
        // What the system said is quoted as it was said.
        let system = crate::api::fail(ErrorKind::Invalid, "No such device.");
        let said = start_failed("claude-code", &system);
        assert_eq!(said.args["reason"], "“No such device.”");
        assert_eq!(said.text, "Claude Code could not start: “No such device.”");
    }
}
