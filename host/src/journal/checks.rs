//! The check commands of docs/extension.md section 5.4. The list is data, in this one place, and so
//! is the rule that says how a check ended (`check_result`).
//!
//! It also holds the check of Codex hook trust (section 19.4): Codex runs LEMON's hooks only
//! after the person trusts them, so a Codex session that began after Connect Codex, that LEMON sees
//! through its rollout or the daemon and that reports no hook event for 60 s after its first prompt
//! gets the session flag `hooksMissing`.
use super::{Journal, covers::STORED, model::Check, rows::next_seq};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

/// A command is a check when, after leading `cd <dir> &&` and environment assignments, it
/// starts with one of these.
pub const CHECKS: &[&str] = &[
    "npm test",
    "npm run test",
    "npm run lint",
    "npm run typecheck",
    "npm run build",
    "npx vitest",
    "npx jest",
    "npx tsc",
    "npx eslint",
    "pnpm test",
    "yarn test",
    "cargo test",
    "cargo clippy",
    "cargo build",
    "go test",
    "go vet",
    "pytest",
    "python -m pytest",
    "ruff",
    "mypy",
    "dotnet test",
    "mvn test",
    "gradle test",
    "./gradlew test",
    "make test",
    "node --test",
    "node scripts/verify.mjs",
];

/// Skips one word, which may be quoted. Returns the rest after it.
fn word(text: &str) -> &str {
    let mut chars = text.char_indices();
    match chars.next() {
        Some((_, quote @ ('"' | '\''))) => match text[1..].find(quote) {
            Some(end) => &text[end + 2..],
            None => "",
        },
        _ => text
            .find(char::is_whitespace)
            .map_or("", |end| &text[end..]),
    }
}

/// The command without leading `cd <dir> &&` and `NAME=value` words.
pub(super) fn core(command: &str) -> &str {
    let mut rest = command.trim_start();
    loop {
        if let Some(after) = rest
            .strip_prefix("cd ")
            .or_else(|| rest.strip_prefix("cd\t"))
        {
            let after = word(after.trim_start()).trim_start();
            if let Some(next) = after.strip_prefix("&&") {
                rest = next.trim_start();
                continue;
            }
            return rest;
        }
        let name = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(rest.len());
        let assignment =
            name > 0 && !rest.as_bytes()[0].is_ascii_digit() && rest[name..].starts_with('=');
        if assignment {
            rest = word(&rest[name + 1..]).trim_start();
            continue;
        }
        return rest;
    }
}

pub fn is_check(command: &str) -> bool {
    let core = core(command);
    CHECKS.iter().any(|prefix| {
        core.strip_prefix(prefix).is_some_and(|rest| {
            rest.chars()
                .next()
                .is_none_or(|c| !(c.is_alphanumeric() || c == '_'))
        })
    })
}

/// Whether a command that is no check itself holds one in a later part: `git diff && npm test`, or a
/// script that sets its options first. The check ran, and the end of the whole command is no result
/// of it: a check whose result nobody told (section 9.4, rule `unverified`).
pub fn holds_check(command: &str) -> bool {
    CHECKS.iter().any(|check| command.contains(check))
        && !is_check(command)
        && super::summary::split(command, true)
            .iter()
            .any(|part| is_check(&part.text))
}

/// Redirections that only move the output.
const MOVES: &[&str] = &[
    "2>&1",
    "1>&2",
    ">&2",
    ">/dev/null",
    "1>/dev/null",
    "2>/dev/null",
    "&>/dev/null",
];

/// The command without a redirection at its end that only moves the output.
fn without_move(command: &str) -> Option<&str> {
    let (before, last) = command.rsplit_once(char::is_whitespace)?;
    let before = before.trim_end();
    if MOVES.contains(&last) {
        return Some(before);
    }
    // `> /dev/null`
    let (rest, operator) = before.rsplit_once(char::is_whitespace)?;
    let moves = last == "/dev/null" && matches!(operator, ">" | "1>" | "2>" | "&>");
    moves.then(|| rest.trim_end())
}

/// The command without a filter at its end that only shows less of the output, or all of it. The
/// text of an argument never looks like one: its closing quote would stand in the last word.
fn without_filter(command: &str) -> Option<&str> {
    let (before, filter) = command.rsplit_once('|')?;
    if before.ends_with(['|', '\\']) {
        return None;
    }
    // `|&` hands on the errors too.
    let mut words = filter
        .strip_prefix('&')
        .unwrap_or(filter)
        .split_whitespace();
    let name = words.next()?;
    let mut takes = false;
    let shows = words.all(|word| {
        let number = std::mem::take(&mut takes);
        takes = name != "cat" && matches!(word, "-n" | "-c" | "--lines" | "--bytes");
        let plain = word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '+' | '='));
        plain && (word.starts_with('-') || number)
    });
    let before = before.trim_end();
    (matches!(name, "tail" | "head" | "cat") && shows && !before.is_empty()).then_some(before)
}

/// What a command checks, wherever its output goes (section 4.4): the command without the
/// redirections and the filters at its end that only move or shorten the output, and whether a
/// filter was among them. The exit code is the filter's then: it passes when the check fails.
pub(super) fn bare(command: &str) -> (&str, bool) {
    let mut rest = command.trim();
    let mut piped = false;
    // Of a command the journal cut, nobody knows the end.
    if rest.chars().count() >= STORED {
        return (rest, false);
    }
    loop {
        if let Some(shorter) = without_move(rest) {
            rest = shorter;
        } else if let Some(shorter) = without_filter(rest) {
            rest = shorter;
            piped = true;
        } else {
            return (rest, piped);
        }
    }
}

/// The check of a command alone (`bare`): two commands with the same one are one check.
pub(crate) fn checked(command: &str) -> &str {
    bare(command).0
}

/// Whether a check that ran after another is the same one, so that its result takes the place of
/// the other's (section 3.1). Each is a command and whether it failed. A pass that only a filter
/// reported does not take the place of a failure of the check in other words.
pub(crate) fn replaces((new, failed): (&str, bool), (old, had_failed): (&str, bool)) -> bool {
    if new == old {
        return true;
    }
    let ((check, piped), (before, _)) = (bare(new), bare(old));
    check == before && (failed || !had_failed || !piped)
}

/// How a check ended, as far as anybody told it (section 3.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckResult {
    Passed,
    Failed,
    /// It ran, and no channel said how it came out: no pass and no failure for any reader.
    Untold,
}

/// How a command with this exit code and `failed` flag ended. The one place that says so: a result
/// told as failed is failed, only an exit code of 0 is a pass (a channel that knows of a success
/// without a code stores 0), and a command with neither is untold.
pub fn check_result(exit: Option<i64>, failed: bool) -> CheckResult {
    match exit {
        _ if failed => CheckResult::Failed,
        Some(0) => CheckResult::Passed,
        Some(_) => CheckResult::Failed,
        None => CheckResult::Untold,
    }
}

/// `check_result` of the detail of a stored `command` event.
pub fn check_result_of(detail: &Value) -> CheckResult {
    check_result(
        detail.get("exitCode").and_then(Value::as_i64),
        detail.get("failed").and_then(Value::as_bool) == Some(true),
    )
}

impl Check {
    pub fn result(&self) -> CheckResult {
        check_result(self.exit_code, self.failed)
    }
}

/// How long after its first prompt a Codex session has no hook event before `hooksMissing` is set.
pub const HOOKS_WAIT: i64 = 60_000;
/// A session this long without events is not looked at: it is not running any more.
const HOOKS_ACTIVE: i64 = 6 * 60 * 60 * 1000;

/// The channels whose events are hook events.
const HOOK_CHANNELS: &str = "'hook', 'hook-claude'";

/// Whether a hook of LEMON has run in the session.
pub(super) fn hooked(c: &Connection, session: i64) -> rusqlite::Result<bool> {
    c.prepare_cached(&format!(
        "SELECT EXISTS(SELECT 1 FROM session_channels
                       WHERE session=?1 AND channel IN ({HOOK_CHANNELS}))
           AND NOT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND hooks_missing=1)"
    ))?
    .query_row([session], |r| r.get(0))
}

/// Sets `hooksMissing` on the Codex sessions that LEMON does not drive, that it sees through
/// their rollout (origin `transcript`) or the daemon (control `attached`), whose first prompt is
/// 60 s old and that have no hook channel. Returns the number of sessions flagged.
///
/// Codex runs no hook before the first prompt, so a session without one misses none yet. The time
/// is the prompt's own, whenever LEMON read it.
///
/// Only a session that began after `connected`, the time of Connect Codex, can miss the hooks: Codex
/// reads them when a session begins, so `/hooks` lists none of LEMON's in an older one and there is
/// nothing to trust there. While Codex is not connected (`None`) no session misses them. A flag that
/// stands is cleared where the rule does not hold any more.
pub fn flag_hooks_missing(c: &Connection, now: i64, connected: Option<i64>) -> Result<usize> {
    let connected = connected.unwrap_or(i64::MAX);
    let mut stmt = c.prepare(
        "SELECT id FROM sessions WHERE actor='codex' AND hooks_missing=1 AND started<?1",
    )?;
    let wrong = stmt
        .query_map([connected], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    for id in wrong {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE sessions SET hooks_missing=0, seq=?2 WHERE id=?1",
            params![id, seq],
        )?;
    }
    let mut stmt = c.prepare(&format!(
        "SELECT id FROM sessions
         WHERE actor='codex' AND hooks_missing=0 AND state<>'ended'
           AND COALESCE(control, '')<>'driven'
           AND (origin='transcript' OR control='attached')
           AND updated>=?2 AND started>=?3
           AND EXISTS(SELECT 1 FROM events
                      WHERE session=sessions.id AND kind='prompt' AND at BETWEEN ?3 AND ?1)
           AND NOT EXISTS(SELECT 1 FROM session_channels
                          WHERE session=sessions.id AND channel IN ({HOOK_CHANNELS}))"
    ))?;
    let ids = stmt
        .query_map(
            params![now - HOOKS_WAIT, now - HOOKS_ACTIVE, connected],
            |r| r.get::<_, i64>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    for id in &ids {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE sessions SET hooks_missing=1, seq=?2 WHERE id=?1",
            params![id, seq],
        )?;
    }
    Ok(ids.len())
}

impl Journal {
    /// The hook trust check of section 19.4, run at each pass over the spool: sets `hooksMissing`
    /// on the Codex sessions that have no hook event 60 s after their first prompt, while Codex is
    /// `connected` (since that time). Returns the number of sessions flagged.
    pub fn check_hooks_missing(&mut self, now: i64, connected: Option<i64>) -> Result<usize> {
        self.transact(|c| flag_hooks_missing(c, now, connected))
    }

    /// The hooks files Connect Codex wrote and has not taken back, each with the time it did (Unix
    /// ms), from the records `<root>/connect/codex/<name>.json` (section 4.14).
    pub fn codex_connected(root: &Path) -> Vec<(PathBuf, i64)> {
        fs::read_dir(root.join("connect").join("codex"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let record: Value = serde_json::from_slice(&fs::read(entry.path()).ok()?).ok()?;
                let hooks = PathBuf::from(record.get("path")?.as_str()?);
                let written = entry.metadata().ok()?.modified().ok()?;
                let at = written.duration_since(UNIX_EPOCH).ok()?.as_millis();
                (hooks.file_name()? == "hooks.json").then_some((hooks, i64::try_from(at).ok()?))
            })
            .collect()
    }
}

/// A Codex hook ran for `session`: a hook spool document of `--source codex` reported it. The
/// session has its hook channel from now on, and a session that was flagged is not any more.
/// Only the ingest of a hook document calls this: what the daemon, the rollout, a transcript or
/// the person report is no hook event, whatever session it belongs to. Returns whether the flag
/// was cleared.
pub fn hooks_arrived(c: &Connection, session: i64) -> Result<bool> {
    let first = !super::ingest::is_native(c, session)?;
    super::channels::join(c, session, super::ingest::NATIVE)?;
    let flagged: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND actor='codex' AND hooks_missing=1)",
        [session],
        |r| r.get(0),
    )?;
    // The session takes commands from now on (`hooked`, section 4.13).
    if flagged || first {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE sessions SET hooks_missing=0, seq=?2 WHERE id=?1",
            params![session, seq],
        )?;
    }
    Ok(flagged)
}

#[cfg(test)]
mod tests {
    use super::{CheckResult, bare, check_result, check_result_of, is_check, replaces};
    use serde_json::json;

    #[test]
    fn a_check_is_told_without_what_only_moves_or_shortens_its_output() {
        for (command, piped) in [
            ("npm test", false),
            ("npm test 2>&1", false),
            ("npm test >/dev/null 2>&1", false),
            ("npm test 2> /dev/null", false),
            ("npm test &>/dev/null", false),
            ("npm test | cat", true),
            ("npm test 2>&1 | tail -20", true),
            ("npm test 2>&1 | tail -n 20", true),
            ("npm test|tail --lines=20", true),
            ("npm test |& head -c 400", true),
            ("npm test 2>&1 | head -200 | tail -n +5 2>/dev/null", true),
        ] {
            assert_eq!(bare(command), ("npm test", piped), "{command}");
        }
        // More than the look of the output: another check, a file, a chain, a word in quotes.
        for whole in [
            "npm test > out.txt",
            "npm test 2>&1 | tee out.txt",
            "npm test | grep -v ok",
            "npm test | tail -5 log.txt",
            "npm test | cat -n 5",
            "npm test || cat log.txt",
            "npm test || cat",
            "npm test | tail -20; npm run lint",
            "npm test -- 'a | tail -5'",
            "npm test -- \"a | cat\"",
            "npm test -- a\\|cat",
            "2>&1",
            "| cat",
        ] {
            assert_eq!(bare(whole), (whole, false), "{whole}");
        }
        let cut = format!("npm test -- {} | cat", "x".repeat(481));
        assert_eq!(cut.chars().count(), 499);
        assert!(bare(&cut).1);
        let cut = format!("npm test -- {} | cat", "x".repeat(482));
        assert_eq!(bare(&cut), (cut.as_str(), false));
    }

    #[test]
    fn a_pass_a_filter_reported_takes_the_place_of_no_failure() {
        let (check, piped) = ("npm test 2>&1", "npm test | tail -5");
        for (new, old, same) in [
            ((check, false), ("npm test", true), true),
            ((check, true), (piped, false), true),
            ((check, false), (piped, true), true),
            ((piped, true), (check, true), true),
            ((piped, false), (check, false), true),
            ((piped, false), (check, true), false),
            ((piped, false), (piped, true), true),
            ((check, false), ("npm test -- x", true), false),
        ] {
            assert_eq!(replaces(new, old), same, "{new:?} after {old:?}");
        }
    }

    #[test]
    fn a_result_is_a_pass_only_when_somebody_told_it() {
        for (exit, failed, result) in [
            (Some(0), false, CheckResult::Passed),
            (Some(1), true, CheckResult::Failed),
            (Some(-1), false, CheckResult::Failed),
            (Some(0), true, CheckResult::Failed),
            (None, true, CheckResult::Failed),
            (None, false, CheckResult::Untold),
        ] {
            assert_eq!(check_result(exit, failed), result, "{exit:?} {failed}");
            let detail = json!({"exitCode": exit, "failed": failed});
            assert_eq!(check_result_of(&detail), result, "{detail}");
        }
        assert_eq!(check_result_of(&json!({})), CheckResult::Untold);
    }

    #[test]
    fn recognises_checks_after_cd_and_assignments() {
        for yes in [
            "cargo test",
            "cargo test --locked 2>&1 | tail",
            "cd host && cargo clippy",
            "cd \"my dir\" && cd x && npm run test:unit",
            "CI=1 NODE_ENV='a b' npx vitest run",
            "  pytest -q",
            "node --test tests/*.test.mjs",
            "node scripts/verify.mjs --fast",
            "./gradlew test",
            "ruff check .",
        ] {
            assert!(is_check(yes), "{yes}");
        }
        for no in [
            "git commit -m x",
            "cargo testing",
            "echo cargo test",
            "cd x; cargo test",
            "ls",
            "",
            "npm install",
        ] {
            assert!(!is_check(no), "{no}");
        }
    }
}
