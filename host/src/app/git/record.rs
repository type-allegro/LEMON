//! What LEMON did with git at the press of the person, in the records (docs/desktop.md section 6.7): a
//! command of the person as in a terminal, and the commit it made. By that command the commit is not
//! taken for the one of an agent whose own command ran at the same time.
use super::{Place, read::GitFile, run::Git};
use crate::{
    api::ApiResult,
    journal::{self, Shared, internal},
};
use serde_json::json;

/// The terminal such a command names.
const TERMINAL: &str = "LEMON";
/// The records take no longer subject.
const SUBJECT: usize = 2_000;

/// The clock git has too: a commit is found by the second it was made in.
pub fn now() -> i64 {
    crate::transcript::now_ms()
}

/// Tells a commit with its files, and the command that made it. What cannot be stored is only missing in
/// the records: the commit is made.
pub fn commit(journal: &Shared, place: &Place, (sha, files): (&str, &[GitFile]), began: i64) {
    let stored = told(&Git::at(&place.root), sha).and_then(|(at, subject)| {
        let quoted = subject.replace('\'', "'\\''");
        command(journal, place, &format!("git commit -m '{quoted}'"), began)?;
        let files: Vec<String> = files.iter().map(|file| file.path.clone()).collect();
        keep(journal, place, sha, (at, &subject), &files)
    });
    if let Err(error) = stored {
        eprintln!(
            "LEMON host: a commit is not in the records: {}",
            error.message
        );
    }
}

/// Tells a merge or a pull by its command, and the merge commit when it made one. What the branch changed
/// is the work of others, so the commit has no files, as one that is made in a terminal.
pub fn merge(journal: &Shared, place: &Place, line: &str, made: Option<&str>, began: i64) {
    let stored = command(journal, place, line, began).and_then(|()| {
        let Some(sha) = made else { return Ok(()) };
        let (at, subject) = told(&Git::at(&place.root), sha)?;
        keep(journal, place, sha, (at, &subject), &[])
    });
    if let Err(error) = stored {
        eprintln!(
            "LEMON host: a merge is not in the records: {}",
            error.message
        );
    }
}

/// A word of a command as it would be typed in a terminal.
pub fn word(text: &str) -> String {
    let is_plain = |c: char| c.is_alphanumeric() || "/._-+=:,@%".contains(c);
    if text.chars().all(is_plain) {
        text.to_owned()
    } else {
        format!("'{}'", text.replace('\'', "'\\''"))
    }
}

fn keep(
    journal: &Shared,
    place: &Place,
    sha: &str,
    (at, subject): (i64, &str),
    files: &[String],
) -> ApiResult<()> {
    let subject: String = subject.chars().take(SUBJECT).collect();
    let root = place.root.to_string_lossy();
    journal.with(|j| j.record_git(&root, sha, &subject, "", files, at))?;
    Ok(())
}

pub fn push(journal: &Shared, place: &Place, (remote, branch): (&str, &str), began: i64) {
    let line = format!("git push {remote} {branch}");
    if let Err(error) = command(journal, place, &line, began) {
        eprintln!(
            "LEMON host: a push is not in the records: {}",
            error.message
        );
    }
}

fn command(journal: &Shared, place: &Place, command: &str, began: i64) -> ApiResult<()> {
    let ended = now().max(began);
    let payload = json!({
        "root": place.root, "cwd": place.root, "command": command, "confidence": "high",
        "exitCode": 0, "startedAt": began, "endedAt": ended, "output": "", "terminal": TERMINAL,
    });
    let asked = json!({ "source": "terminal", "payload": payload });
    journal::call_method(journal, "journal.record", &asked, ended).map(|_| ())
}

/// When a commit was made, and its subject.
fn told(git: &Git<'_>, sha: &str) -> ApiResult<(i64, String)> {
    let args = [
        "show",
        "-s",
        "--no-show-signature",
        "--format=%ct%x00%s",
        sha,
    ];
    let text = git.must(&args, None)?.text();
    let (at, subject) = text.split_once('\0').ok_or_else(|| internal(()))?;
    let at: i64 = at.trim().parse().map_err(internal)?;
    Ok((at * 1000, subject.trim_end().to_owned()))
}
