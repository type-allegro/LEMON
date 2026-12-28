//! What `lemonade-host record` prints on stdout (docs/extension.md sections 5.6 and 5.7).
//!
//! Only two things are ever printed: the fixed answers of Cursor's `beforeSubmitPrompt` and
//! `preToolUse`, and the decisions of the workspace at a session start of any source, with the
//! instruction of section 5.9 on how to record an assumption. The decisions come from
//! `<root>/journal.sqlite`, opened read-only and never waited for: a locked, missing or damaged
//! database prints nothing, and so does a read that outlasts the time its caller gives it.
use super::{FILE, paths};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};

/// Cursor's answer to `beforeSubmitPrompt`.
pub const CONTINUE: &str = r#"{"continue":true}"#;
/// Cursor's answer to `preToolUse`.
pub const ALLOW: &str = r#"{"permission":"allow"}"#;
/// The most characters of the decisions text.
pub const MAX_CHARS: usize = 4000;
/// How long reading the journal may take for a driven session's first message
/// (`decisions_text_with`). After it the message has no decisions. `record` gives the read the
/// time it has itself instead (record.rs).
pub const READ_BUDGET: Duration = Duration::from_millis(300);

const DECISIONS_HEADER: &str = "LEMON decisions for this workspace. People made or confirmed these; follow them unless the user says otherwise:";
const ASSUMPTIONS_HEADER: &str = "Open assumptions, not confirmed by a person:";

/// The instruction of section 5.9 up to the command to run.
const INSTRUCTION: &str = "When you assume something the user did not say (a default, a limit, a naming or data choice), record it once by running: ";
/// The arguments of that command, as the agent should write them.
const INSTRUCTION_ARGS: &str =
    r#"note --key "<short name>" --value "<what you assumed>" --why "<reason>""#;

/// How an agent starts a program: `"<bin>"`, and `& "<bin>"` in PowerShell, the shell of Codex
/// and Cursor on Windows. `bin` has `/` separators.
pub fn invocation(bin: &str, powershell: bool, windows: bool) -> String {
    let bin = bin.replace('\\', "/");
    if powershell && windows {
        format!("& \"{bin}\"")
    } else {
        format!("\"{bin}\"")
    }
}

/// The instruction line of section 5.9 for a way of starting the program.
pub fn instruction(invocation: &str) -> String {
    format!("{INSTRUCTION}{invocation} {INSTRUCTION_ARGS}")
}

/// The instruction line for this program: the binary that runs, which is the one the hooks
/// name (`<root>/bin/lemonade-host`); when the system cannot say, the one in `<root>/bin`.
fn instruction_here(root: &Path, powershell: bool) -> String {
    let bin = std::env::current_exe().unwrap_or_else(|_| {
        root.join("bin").join(if cfg!(windows) {
            "lemonade-host.exe"
        } else {
            "lemonade-host"
        })
    });
    instruction(&invocation(
        &paths::clean(bin).to_string_lossy(),
        powershell,
        cfg!(windows),
    ))
}

/// What a call prints.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    /// Nothing.
    Nothing,
    /// A fixed answer. Printed whatever else `record` does or fails to do.
    Fixed(&'static str),
    /// The decisions of the workspace of `cwd`, in the format of `cursor` or of the hooks of
    /// Claude Code and Codex. `powershell` is true for the agents whose shell on Windows is
    /// PowerShell (Codex and Cursor), which changes the form of the command in the instruction.
    Decisions {
        cwd: PathBuf,
        cursor: bool,
        powershell: bool,
    },
}

/// The plan before any input is read: a Cursor `preToolUse` is the only hook that runs in phase
/// `pre`, so its answer is known without a payload.
pub fn initial_plan(source: &str, phase: &str) -> Plan {
    if source == "cursor" && phase == "pre" {
        Plan::Fixed(ALLOW)
    } else {
        Plan::Nothing
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// What a call prints, from its stdin. `process_cwd` is the working folder of the process.
/// Only a payload that can be a session start (or a Cursor hook) is parsed, so that the hooks of
/// every tool call stay as cheap as before.
pub fn plan(source: &str, phase: &str, input: &[u8], process_cwd: &Path) -> Plan {
    if !["pre", "post"].contains(&phase) {
        return Plan::Nothing;
    }
    let cursor = match source {
        "claude-code" | "codex" => false,
        "cursor" => true,
        _ => return Plan::Nothing,
    };
    let fallback = initial_plan(source, phase);
    let wanted = if cursor {
        phase == "pre"
            || ["sessionStart", "beforeSubmitPrompt"]
                .iter()
                .any(|n| contains(input, n.as_bytes()))
    } else {
        contains(input, b"SessionStart")
    };
    if !wanted {
        return Plan::Nothing;
    }
    let Ok(payload) = serde_json::from_slice::<Value>(input) else {
        return fallback;
    };
    if !payload.is_object() {
        return fallback;
    }
    let hook = payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let powershell = source != "claude-code" || payload.get("cursor_version").is_some();
    let start = || Plan::Decisions {
        cwd: payload_cwd(&payload, process_cwd),
        cursor,
        powershell,
    };
    match (cursor, hook) {
        (false, "SessionStart") | (true, "sessionStart") => start(),
        (true, "beforeSubmitPrompt") => Plan::Fixed(CONTINUE),
        (true, "preToolUse") => Plan::Fixed(ALLOW),
        (true, "") => fallback,
        _ => Plan::Nothing,
    }
}

/// The payload's `cwd`, else the first of its `workspace_roots`, else the process folder.
fn payload_cwd(payload: &Value, process_cwd: &Path) -> PathBuf {
    fn text(v: Option<&Value>) -> Option<&str> {
        v.and_then(Value::as_str).filter(|c| !c.is_empty())
    }
    text(payload.get("cwd"))
        .or_else(|| text(payload.get("workspace_roots")?.get(0)))
        .map_or_else(|| process_cwd.to_path_buf(), PathBuf::from)
}

/// The text of a plan, newline included, its decisions read within [`READ_BUDGET`]. `record`
/// prints its fixed answers from here; it reads the decisions of a session start through
/// [`start_render`] instead, for as long as it runs.
pub fn render(plan: &Plan, root: &Path) -> Option<String> {
    match plan {
        Plan::Nothing => None,
        Plan::Fixed(answer) => Some(format!("{answer}\n")),
        Plan::Decisions { .. } => {
            start_render(plan, root, Box::new(|| {}))?.answer_by(Instant::now() + READ_BUDGET)
        }
    }
}

/// The JSON of section 5.7 around the text.
pub fn wrap(text: &str, cursor: bool) -> String {
    let value = if cursor {
        json!({ "additional_context": text })
    } else {
        json!({ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": text } })
    };
    value.to_string()
}

/// The text of a session start for the workspace of `cwd` for an agent whose shell is not
/// PowerShell, or `None` when the workspace is unknown or the read fails. It is read to its end,
/// however long that takes: what a journal says does not depend on how busy the machine is.
pub fn decisions_text(root: &Path, cwd: &Path) -> Option<String> {
    read_decisions(root, cwd, &instruction_here(root, false))
}

/// The text of a session start for the workspace of `cwd`: its decisions and assumptions, then
/// `instruction`. `None` when the workspace is unknown, the read fails or it takes more than
/// 300 ms.
pub fn decisions_text_with(root: &Path, cwd: &Path, instruction: &str) -> Option<String> {
    read_within_budget(root, cwd, instruction, Box::new(|| {}))
}

/// `decisions_text_with`, with what runs on the reader's thread before it reads.
fn read_within_budget(
    root: &Path,
    cwd: &Path,
    instruction: &str,
    before: Box<dyn FnOnce() + Send>,
) -> Option<String> {
    // A thread, so that a stalled disk cannot hold the agent longer than the budget.
    read_in_background(root, cwd, instruction, before)
        .recv_timeout(READ_BUDGET)
        .ok()
        .flatten()
}

/// Reads the text of a session start for the workspace of `cwd` on a thread of its own and
/// returns where it arrives: `None` when the workspace is unknown or the read fails. `before`
/// runs on that thread first (a seam for tests).
fn read_in_background(
    root: &Path,
    cwd: &Path,
    instruction: &str,
    before: Box<dyn FnOnce() + Send>,
) -> mpsc::Receiver<Option<String>> {
    let (root, cwd, instruction) = (
        root.to_path_buf(),
        cwd.to_path_buf(),
        instruction.to_owned(),
    );
    let (send, receive) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        before();
        let _ = send.send(read_decisions(&root, &cwd, &instruction));
    });
    ahead_of_others(&reader);
    receive
}

/// The decisions of a session start while they are read (`start_render`).
pub struct Reading {
    answer: mpsc::Receiver<Option<String>>,
    cursor: bool,
}

impl Reading {
    /// The text to print, newline included, when the read ends by `deadline` and finds the
    /// workspace; `None` otherwise.
    pub fn answer_by(self, deadline: Instant) -> Option<String> {
        let left = deadline.saturating_duration_since(Instant::now());
        let text = self.answer.recv_timeout(left).ok().flatten()?;
        Some(format!("{}\n", wrap(&text, self.cursor)))
    }
}

/// Starts reading the decisions a session start prints, on a thread of its own; `None` for any
/// other plan. `before` runs on that thread before the read (a seam for tests).
pub fn start_render(plan: &Plan, root: &Path, before: Box<dyn FnOnce() + Send>) -> Option<Reading> {
    let Plan::Decisions {
        cwd,
        cursor,
        powershell,
    } = plan
    else {
        return None;
    };
    Some(Reading {
        answer: read_in_background(root, cwd, &instruction_here(root, *powershell), before),
        cursor: *cursor,
    })
}

/// The agent waits for this read. On a busy machine a new thread of normal priority waits behind
/// every other runnable one, often longer than the budget, while the read itself takes a few
/// milliseconds: on Windows it runs above normal priority.
#[cfg(windows)]
fn ahead_of_others<T>(thread: &std::thread::JoinHandle<T>) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Threading::{SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL};
    // SAFETY: the handle is the JoinHandle's own, open for the whole call.
    unsafe { SetThreadPriority(thread.as_raw_handle(), THREAD_PRIORITY_ABOVE_NORMAL) };
}

#[cfg(not(windows))]
fn ahead_of_others<T>(_: &std::thread::JoinHandle<T>) {}

fn open_read_only(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    // Never wait for a writer. rusqlite's default is five seconds.
    db.busy_timeout(Duration::ZERO)?;
    db.execute_batch("PRAGMA query_only=1")?;
    Ok(db)
}

/// Display name of an actor, as the app shows it.
fn actor_name(actor: &str) -> String {
    match actor {
        "claude-code" => "Claude Code".to_owned(),
        "codex" => "Codex".to_owned(),
        "cursor" => "Cursor".to_owned(),
        other => {
            let mut chars = other.chars();
            chars.next().map_or_else(String::new, |first| {
                first.to_uppercase().chain(chars).collect()
            })
        }
    }
}

/// One line of text: line breaks become spaces.
fn one_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push(' ');
            }
            '\n' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

fn read_decisions(root: &Path, cwd: &Path, instruction: &str) -> Option<String> {
    let path = root.join(FILE);
    // Nothing is created: a root with no journal has no decisions.
    std::fs::symlink_metadata(&path)
        .ok()?
        .is_file()
        .then_some(())?;
    let found = paths::resolve(cwd);
    let id = paths::workspace_id(&found.root);
    let db = open_read_only(&path).ok()?;
    let known: Option<String> = db
        .query_row("SELECT id FROM workspaces WHERE id=?1", [&id], |r| r.get(0))
        .ok();
    known?;
    let mut stmt = db
        .prepare(
            "SELECT d.key, d.value, d.status, d.actor, d.rationale, e.number
             FROM decisions d LEFT JOIN sessions e ON e.id=d.session
             WHERE d.workspace=?1 AND d.status IN ('decided', 'confirmed', 'assumption')
             ORDER BY d.id DESC",
        )
        .ok()?;
    let rows = stmt
        .query_map([&id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<i64>>(5)?,
            ))
        })
        .ok()?;
    let (mut decided, mut assumed) = (Vec::new(), Vec::new());
    for row in rows {
        let (key, value, status, actor, rationale, number) = row.ok()?;
        let (key, value) = (one_line(&key), one_line(&value));
        if status == "assumption" {
            let who = actor_name(&actor);
            assumed.push(match number {
                Some(n) => format!("- {key}: {value} ({who} #{n})"),
                None => format!("- {key}: {value} ({who})"),
            });
        } else {
            let why = rationale
                .as_deref()
                .map(one_line)
                .filter(|r| !r.trim().is_empty());
            decided.push(match why {
                Some(why) => format!("- {key}: {value} ({why})"),
                None => format!("- {key}: {value}"),
            });
        }
    }
    compose_with(&decided, &assumed, Some(instruction))
}

fn count(text: &str) -> usize {
    text.chars().count()
}

/// The text of section 5.7 from the lines of the decided and confirmed decisions and of the
/// assumptions, each newest first. `None` when there are none. At most 4000 characters, whole
/// lines only, then `…and <n> more in LEMON.`.
pub fn compose(decided: &[String], assumed: &[String]) -> Option<String> {
    compose_with(decided, assumed, None)
}

/// As `compose`, then `instruction` on a line of its own. The instruction counts in the 4000
/// characters and is never cut: the lines give way to it. With no decision line and no
/// assumption line the text is the instruction alone, without the decisions header.
pub fn compose_with(
    decided: &[String],
    assumed: &[String],
    instruction: Option<&str>,
) -> Option<String> {
    let reserve = instruction.map_or(0, |i| 1 + count(i));
    let list = compose_list(decided, assumed, MAX_CHARS.saturating_sub(reserve));
    match (list, instruction) {
        (Some(list), Some(i)) => Some(format!("{list}\n{i}")),
        (None, Some(i)) => Some(i.to_owned()),
        (list, None) => list,
    }
}

/// The lines of section 5.7 in at most `limit` characters, `None` when there are none, or when
/// not even the header and the count of the rest fit.
fn compose_list(decided: &[String], assumed: &[String], limit: usize) -> Option<String> {
    if decided.is_empty() && assumed.is_empty() {
        return None;
    }
    let items: Vec<&String> = decided.iter().chain(assumed).collect();
    let total = items.len();
    // The lines of the text without the "more" line, and the length of their first `k` items.
    let mut lines: Vec<&str> = vec![DECISIONS_HEADER];
    let mut after: Vec<usize> = Vec::with_capacity(total + 1);
    let mut length = count(DECISIONS_HEADER);
    after.push(length);
    let mut at = Vec::with_capacity(total + 1);
    at.push(1);
    for (i, line) in items.iter().enumerate() {
        if i == decided.len() {
            lines.push(ASSUMPTIONS_HEADER);
            length += 1 + count(ASSUMPTIONS_HEADER);
        }
        lines.push(line);
        length += 1 + count(line);
        after.push(length);
        at.push(lines.len());
    }
    let more = |left: usize| format!("…and {left} more in LEMON.");
    let kept = (0..=total).rev().find(|&k| {
        let extra = if k < total {
            1 + count(&more(total - k))
        } else {
            0
        };
        after[k] + extra <= limit
    })?;
    let mut out = lines[..at[kept]].join("\n");
    if kept < total {
        out.push('\n');
        out.push_str(&more(total - kept));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The read waits here until the test lets it go, so an answer without it can only come from
    /// the end of the budget.
    #[test]
    fn a_read_that_never_ends_costs_the_first_message_its_decisions_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let (go, held) = mpsc::channel::<()>();
        let before = Box::new(move || {
            let _ = held.recv();
        });
        let started = Instant::now();
        assert_eq!(
            read_within_budget(dir.path(), dir.path(), "instruction", before),
            None
        );
        assert!(started.elapsed() >= READ_BUDGET, "the read had its budget");
        drop(go);
    }

    /// A writer that holds the journal costs a session start no wait at all: SQLite gives up at
    /// once, for `record` and for the first message alike, because both read through here.
    #[test]
    fn a_locked_journal_is_never_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        Connection::open(&path).unwrap();
        let wait = |db: &Connection| -> i64 {
            db.query_row("PRAGMA busy_timeout", [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(wait(&open_read_only(&path).unwrap()), 0);
        assert_ne!(
            wait(&Connection::open(&path).unwrap()),
            0,
            "a connection waits unless it is told not to"
        );
    }
}
