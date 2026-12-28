//! What an agent says of its version with `report_result` (docs/desktop.md sections 7.14 and 8.5),
//! kept with its attempt until it says something else.
use super::{
    State,
    engine::{self, now_ms},
    model::{self, Agent, Example, Report, Run},
    shells::Interpreter,
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail},
    journal::{
        COMMAND_STORED, CommandPart, Join, Shared, canon_lenient, internal, of_shell, spellings,
        split_command,
    },
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::{
    path::{Component, Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

/// The bounds of a report.
pub(crate) const SAYS: usize = 60;
pub(crate) const INPUT: usize = 40;
pub(crate) const EXAMPLES: usize = 5;
/// Below the length at which the journal cuts a command: a cut one is not known to be the same.
pub(crate) const COMMAND: usize = 400;
/// The commands of a conversation that are looked at, the newest first.
const LOOKED_AT: i64 = 2000;
/// How long the record of a command that has just run may be on its way.
const ARRIVES: Duration = Duration::from_secs(2);

/// What was stored of a report.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Stored {
    pub examples: usize,
    /// Why each of the others was not stored, for the agent.
    pub refused: Vec<String>,
}

/// Whether the agent of `session` can report a result: it has the task of a Run that others have
/// too, and does not merge or repair what came of it.
pub(crate) fn is_asked(c: &Connection, session: i64) -> Result<bool> {
    let why: Option<Option<String>> = c
        .prepare_cached(
            "SELECT json_extract(t.reason, '$.why') FROM coderun_attempts t
             JOIN sessions s ON s.id=t.session AND s.run=t.run
             WHERE t.session=?1 AND (SELECT count(*) FROM coderun_agents a WHERE a.run=t.run)>1
             ORDER BY t.number LIMIT 1",
        )?
        .query_row([session], |row| row.get(0))
        .optional()?;
    Ok(why.is_some_and(|why| !matches!(why.as_deref(), Some("merge" | "fix"))))
}

/// Whether the agent of `session` worked for a Run that has ended.
pub(crate) fn is_over(c: &Connection, session: i64) -> Result<bool> {
    let state: Option<String> = c
        .prepare_cached(
            "SELECT r.state FROM sessions s JOIN coderuns r ON r.id=s.run WHERE s.id=?1",
        )?
        .query_row([session], |row| row.get(0))
        .optional()?;
    Ok(state.is_some_and(|state| super::is_final(&state)))
}

fn refused(message: impl AsRef<str>) -> ApiError {
    fail(ErrorKind::Invalid, message)
}

fn not_asked() -> ApiError {
    refused(
        "report_result is for work that several agents do at the same time. You are the only one here: say what you did in your answer.",
    )
}

/// `text` when it is one line of at most `most` characters, else what it is.
fn line(text: &str, most: usize) -> std::result::Result<String, String> {
    let text = text.trim();
    let count = text.chars().count();
    if text.is_empty() {
        Err("is empty".to_owned())
    } else if text.chars().any(char::is_control) {
        Err("has more than one line".to_owned())
    } else if count > most {
        Err(format!("has {count} characters, {most} at most"))
    } else {
        Ok(text.to_owned())
    }
}

/// Stores what the agent of `session` says, in place of what it said before.
pub(super) fn store(
    state: &State,
    journal: &Shared,
    session: i64,
    says: &str,
    examples: &[Value],
) -> ApiResult<Stored> {
    let says = line(says, SAYS).map_err(|why| {
        refused(format!(
            "says {why}. Send one line that tells what this version does. Nothing was stored."
        ))
    })?;
    let run: Option<String> = journal.with(|j| {
        if !is_asked(j.db(), session).map_err(internal)? {
            return Ok(None);
        }
        j.db()
            .query_row("SELECT run FROM sessions WHERE id=?1", [session], |r| {
                r.get(0)
            })
            .map_err(internal)
    })?;
    // A conversation that begins has its attempt once `launch` has stored it.
    let run = match run {
        Some(run) => run,
        None => started(state, journal, session)?.ok_or_else(not_asked)?,
    };
    let run = engine::load(journal, &run)?;
    let agent = &run.agents[of_session(&run, session).ok_or_else(not_asked)?];
    let project = engine::repo_of(journal, &run)?;
    let copy = PathBuf::from(&agent.worktree);
    let until = Instant::now() + ARRIVES;
    let mut kept: Vec<Example> = Vec::new();
    let mut left: Vec<String> = Vec::new();
    for (n, example) in examples.iter().enumerate() {
        let (input, command) = (
            example["input"].as_str().unwrap_or(""),
            example["command"].as_str().unwrap_or("").trim(),
        );
        let taken = if kept.len() == EXAMPLES {
            Err(format!("only {EXAMPLES} are kept"))
        } else {
            read(input, command, &project, &copy).and_then(|(input, command)| {
                loop {
                    if let Some((folder, shell)) = ran_in(journal, agent, &command, &copy)? {
                        break Ok(Example {
                            input,
                            command: command.text,
                            folder,
                            shell: shell.unwrap_or_else(|| Interpreter::of(&agent.tool)),
                        });
                    }
                    if Instant::now() >= until {
                        break Err(
                            "LEMON saw no run of exactly this command in your copy: run it by itself, then report again"
                                .to_owned(),
                        );
                    }
                    thread::sleep(Duration::from_millis(100));
                }
            })
        };
        match taken {
            Ok(example) => kept.push(example),
            Err(why) => {
                let name = if input.trim().is_empty() {
                    command
                } else {
                    input.trim()
                };
                let name = super::text::clipped(name, INPUT);
                left.push(format!("example {} ({name}): {why}", n + 1));
            }
        }
    }
    let stored = Stored {
        examples: kept.len(),
        refused: left,
    };
    let _guard = state.lock();
    let mut run = engine::load(journal, &run.id)?;
    if model::is_final(&run.state) || run.applying {
        return Err(refused(
            "This work has ended: its result was applied or discarded.",
        ));
    }
    let i = of_session(&run, session).ok_or_else(not_asked)?;
    let agent = &mut run.agents[i];
    let newest = agent
        .history
        .iter_mut()
        .chain(std::iter::once(&mut agent.attempt))
        .rev()
        .find(|a| !a.is_of_merge());
    if let Some(attempt) = newest {
        attempt.reason.report = Some(Report {
            says,
            examples: kept,
        });
    }
    engine::save(journal, &mut run, now_ms())?;
    Ok(stored)
}

/// The Run of a conversation once its start is stored, when it is asked for a result.
fn started(state: &State, journal: &Shared, session: i64) -> ApiResult<Option<String>> {
    let _guard = state.lock();
    journal.with(|j| {
        if !is_asked(j.db(), session).map_err(internal)? {
            return Ok(None);
        }
        j.db()
            .query_row("SELECT run FROM sessions WHERE id=?1", [session], |r| {
                r.get(0)
            })
            .map_err(internal)
    })
}

fn of_session(run: &Run, session: i64) -> Option<usize> {
    run.agents
        .iter()
        .position(|a| a.own_attempts().any(|t| t.session == Some(session)))
}

/// A command without the `cd` in front of it, and the folder that `cd` names.
#[derive(Debug, PartialEq, Eq)]
struct Command {
    folder: Option<String>,
    text: String,
}

/// The input and the command of an example, when they can be shown and run again.
fn read(
    input: &str,
    command: &str,
    project: &Path,
    copy: &Path,
) -> std::result::Result<(String, Command), String> {
    let input = line(input, INPUT).map_err(|why| format!("input {why}"))?;
    if command.is_empty() {
        return Err("command is empty".to_owned());
    }
    let count = command.chars().count();
    if count > COMMAND {
        return Err(format!("command has {count} characters, {COMMAND} at most"));
    }
    let elsewhere = spellings(copy)
        .iter()
        .fold(command.to_owned(), |command, copy| {
            command.replace(copy, "")
        });
    if spellings(project).iter().any(|it| elsewhere.contains(it)) {
        return Err(
            "command names the folder of the project: run it in your copy, with paths from its top"
                .to_owned(),
        );
    }
    let command = without_cd(command);
    if within(command.folder.as_deref(), copy).is_none() {
        return Err("command leaves your copy".to_owned());
    }
    Ok((input, command))
}

/// The top of a checkout, as a command names it.
const TOP: &str = "$(git rev-parse --show-toplevel)";

/// Splits `cd <folder> &&` off a command, as often as it stands there.
fn without_cd(command: &str) -> Command {
    let mut rest = command.trim();
    let mut folder: Option<PathBuf> = None;
    while let Some(after) = rest.strip_prefix("cd ") {
        let after = after.trim_start();
        let (name, after) = match after.chars().next() {
            Some(quote @ ('\'' | '"')) => match after[1..].split_once(quote) {
                Some(parts) => parts,
                None => break,
            },
            _ => {
                let end = after.find(|c: char| c.is_whitespace() || c == '&' || c == ';');
                after.split_at(end.unwrap_or(after.len()))
            }
        };
        let Some(next) = after.trim_start().strip_prefix("&&") else {
            break;
        };
        folder = match name {
            "$PWD" | "$(pwd)" => folder,
            TOP => None,
            // Only the shell knows where that is: it looks for the folders that a pattern stands for.
            _ if name.is_empty()
                || name.contains(['$', '`', '*', '?', '['])
                || name.starts_with('~') =>
            {
                break;
            }
            _ => Some(folder.unwrap_or_default().join(of_shell(name))),
        };
        rest = next.trim_start();
    }
    Command {
        folder: folder.map(|folder| folder.to_string_lossy().into_owned()),
        text: rest.to_owned(),
    }
}

/// The command without the `cd` in front of it, when it ran at the top of the checkout `root`.
pub(crate) fn at_top(command: &str, root: &Path) -> Option<String> {
    let command = without_cd(command);
    let folder = within(command.folder.as_deref(), root)?;
    folder.is_empty().then_some(command.text)
}

/// `folder` from the top of the copy, `None` when it leaves the copy.
fn within(folder: Option<&str>, copy: &Path) -> Option<String> {
    let folder = of_shell(folder.unwrap_or(""));
    let inside = if folder.is_absolute() {
        let real = canon_lenient(copy);
        let inside = |folder: &Path| {
            let inside = folder
                .strip_prefix(copy)
                .or_else(|_| folder.strip_prefix(&real));
            inside.ok().map(Path::to_path_buf)
        };
        // Windows knows a folder by more than one name, and by capitals and small letters.
        inside(&folder).or_else(|| inside(&canon_lenient(&folder)))?
    } else {
        folder
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in inside.components() {
        match part {
            Component::Normal(name) => parts.push(name.to_str()?),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// What a command begins with that leaves the shell as it was: one behind it means the same without it.
const LEAVES: [&str; 40] = [
    "[", "bun", "cargo", "cat", "date", "deno", "dotnet", "echo", "env", "false", "find", "git",
    "go", "grep", "head", "java", "ls", "make", "mkdir", "node", "npm", "npx", "php", "pnpm",
    "pwd", "pytest", "python", "python3", "rg", "ruby", "sed", "sleep", "sort", "tail", "test",
    "touch", "true", "uv", "wc", "yarn",
];

/// What stands in a line of which `split_command` may not see where its commands end, or that can set
/// a variable in passing.
const ODD: [&str; 9] = ["`", "$'", "$\"", "$(", "$[", "${", "((", "<(", ">("];
/// The same in PowerShell. It has other quotes, a `\` escapes nothing, a command can go on in the next
/// line in many ways, and a block can move the shell to another folder.
const ODD_THERE: [&str; 22] = [
    "\n", "\r", "`", "$", "@", "(", "{", "}", "<#", "--%", "\\'", "\\\"", "\\;", "\\&", "\\|",
    "\u{2018}", "\u{2019}", "\u{201a}", "\u{201b}", "\u{201c}", "\u{201d}", "\u{201e}",
];

/// Whether a command that begins with this word leaves the shell as it was. A program does that has a
/// path, but a script of PowerShell runs in the shell itself.
fn leaves(command: &str, is_powershell: bool) -> bool {
    let mut words = command.split_whitespace();
    let word = words.next().unwrap_or("");
    // `node () {` makes a function of that name.
    if words.next().is_some_and(|next| next.starts_with('(')) {
        return false;
    }
    let is_path = |word: &str| {
        let plain = |c: char| c.is_alphanumeric() || "/._-~+".contains(c);
        word.contains('/') && word.chars().all(plain)
    };
    LEAVES.contains(&word) || (!is_powershell && is_path(word))
}

/// Whether a lone `&` stands in the command: what is before it runs beside what is behind it.
fn is_beside(command: &str) -> bool {
    let bytes = command.as_bytes();
    let at = |n: Option<usize>| n.and_then(|n| bytes.get(n)).copied().unwrap_or(b' ');
    (0..bytes.len()).any(|n| {
        bytes[n] == b'&'
            && !matches!(at(n.checked_sub(1)), b'&' | b'>' | b'<')
            && !matches!(at(Some(n + 1)), b'&' | b'>')
    })
}

/// The commands that ran one after the other in one `line` that went well, each with the folder that
/// the `cd` before it names. Only those that ran for certain, and only as far as the shell is known to
/// be as it was: the agent runs another one by itself.
fn each(line: &str, is_powershell: bool, copy: &Path) -> Vec<Command> {
    let odd: &[&str] = if is_powershell { &ODD_THERE } else { &ODD };
    // `without_cd` knows these folders.
    let plain = line.replace("$(pwd)", "").replace(TOP, "");
    if odd.iter().any(|odd| plain.contains(odd)) {
        return Vec::new();
    }
    let parts = split_command(line, true);
    // A command with what it is piped into.
    let mut commands: Vec<&[CommandPart]> =
        parts.chunk_by(|_, next| next.join == Join::Pipe).collect();
    let is_cut = line.chars().count() >= COMMAND_STORED;
    if is_cut {
        commands.pop();
    }
    // The line went well, so what stands last in it did. All of that ran when only `&&` joins it.
    let last = commands.iter().rposition(|it| it[0].join == Join::Next);
    let last = last.unwrap_or(0);
    let text = |it: &[CommandPart]| &line[it[0].place.start..it[it.len() - 1].place.end];
    // A lone `&` leaves the whole of it running, and that went well at once.
    let is_and = |it: &&[CommandPart]| it[0].join != Join::Or && !is_beside(text(it));
    let is_whole = !is_cut && commands[last..].iter().all(is_and);
    let (mut all, mut cds, mut folder) = (Vec::new(), String::new(), None);
    // Whether the `cd` right before it went well.
    let mut is_there = false;
    for (n, command) in commands.iter().enumerate() {
        let ran = match command[0].join {
            Join::Next => true,
            Join::And => is_there || (is_whole && n > last),
            Join::Or | Join::Pipe => false,
        };
        is_there = false;
        let text = text(command);
        // A line that only says something. Behind `&&` or `|` the next one goes on with that.
        if text.starts_with('#') && command[0].join == Join::Next {
            continue;
        }
        if text.split_whitespace().next() == Some("cd") {
            cds = format!("{cds}{text} && ");
            let now = without_cd(&format!("{cds}pwd"));
            let there = copy.join(of_shell(now.folder.as_deref().unwrap_or("")));
            if !ran || now.text != "pwd" || !there.is_dir() {
                break;
            }
            (folder, is_there) = (now.folder, true);
            continue;
        }
        let is_known = command.iter().all(|part| leaves(&part.text, is_powershell));
        if !is_known || is_beside(text) {
            break;
        }
        // Only the shell knows what a `$` stands for.
        if ran && !text.contains('$') && command.iter().all(|part| part.heredoc.is_none()) {
            all.push(Command {
                folder: folder.clone(),
                text: text.to_owned(),
            });
        }
    }
    all
}

/// The folder of the copy in which this agent ran `command` in this Run, the same one when it ran
/// there, else where it ran last, and the shell the agent named for it. One that was not let through
/// did not run.
fn ran_in(
    journal: &Shared,
    agent: &Agent,
    command: &Command,
    copy: &Path,
) -> std::result::Result<Option<(String, Option<Interpreter>)>, String> {
    let mut sessions: Vec<i64> = agent.own_attempts().filter_map(|a| a.session).collect();
    sessions.dedup();
    let details: ApiResult<Vec<String>> = journal.with(|j| {
        let mut all = Vec::new();
        for session in sessions.iter().rev() {
            let mut stmt = j
                .db()
                .prepare_cached(
                    "SELECT detail FROM events WHERE session=?1 AND kind='command'
                     ORDER BY seq DESC LIMIT ?2",
                )
                .map_err(internal)?;
            let rows = stmt
                .query_map([*session, LOOKED_AT], |r| r.get::<_, String>(0))
                .map_err(internal)?;
            all.extend(
                rows.collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(internal)?,
            );
        }
        Ok(all)
    });
    let details = details.map_err(|e| e.message)?;
    Ok(ran(&details, command, copy, Interpreter::of(&agent.tool)))
}

/// `ran_in` among the details of the commands of the agent, the newest first. `own` is the shell of an
/// agent that names none.
fn ran(
    details: &[String],
    command: &Command,
    copy: &Path,
    own: Interpreter,
) -> Option<(String, Option<Interpreter>)> {
    let wanted = within(command.folder.as_deref(), copy);
    let mut newest = None;
    for detail in details {
        let detail: Value = serde_json::from_str(detail).unwrap_or(Value::Null);
        let line = detail["command"].as_str().unwrap_or("");
        if detail["declined"] == true || !line.contains(&command.text) {
            continue;
        }
        let shell: Option<Interpreter> = serde_json::from_value(detail["shell"].clone()).ok();
        let mut all = vec![without_cd(line)];
        // Agents often run several commands with one call.
        if detail["exitCode"] == 0 {
            let is_powershell = shell.unwrap_or(own) == Interpreter::PowerShell;
            all.extend(each(line, is_powershell, copy));
        }
        for ran in all.into_iter().filter(|ran| ran.text == command.text) {
            let folder = within(ran.folder.as_deref(), copy);
            let same = folder == wanted;
            let ran = folder.map(|folder| (folder, shell));
            if same {
                return ran;
            }
            newest = newest.or(ran);
        }
    }
    newest
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(command: &str) -> (Option<String>, String) {
        let command = without_cd(command);
        let folder = command.folder.map(|folder| folder.replace('\\', "/"));
        (folder, command.text)
    }

    #[test]
    fn a_command_is_the_same_whatever_cd_stands_in_front_of_it() {
        let some = |folder: &str, text: &str| (Some(folder.to_owned()), text.to_owned());
        assert_eq!(split("node x.mjs"), (None, "node x.mjs".to_owned()));
        assert_eq!(
            split(" cd /top/a && node x.mjs "),
            some("/top/a", "node x.mjs")
        );
        assert_eq!(split("cd '/top/a b' && node x"), some("/top/a b", "node x"));
        assert_eq!(
            split("cd web && cd \"src\" && node x"),
            some("web/src", "node x")
        );
        let top = "cd web && cd \"$(git rev-parse --show-toplevel)\" && node x";
        assert_eq!(split(top), (None, "node x".to_owned()));
        assert_eq!(
            split("cd web && cd \"$PWD\" && node x"),
            some("web", "node x")
        );
        // What only begins like one is a command of its own, and so is a folder the shell makes up.
        assert_eq!(
            split("cd $OUT && node x"),
            (None, "cd $OUT && node x".to_owned())
        );
        assert_eq!(split("cd web; node x"), (None, "cd web; node x".to_owned()));
        assert_eq!(split("cd web"), (None, "cd web".to_owned()));
        // It goes home.
        assert_eq!(split("cd && node x"), (None, "cd && node x".to_owned()));
    }

    #[test]
    fn a_command_has_the_shell_its_record_names_where_it_ran() {
        let row = |command: &str, more: Value| {
            let mut detail = serde_json::json!({"kind": "command", "command": command});
            detail
                .as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            detail.to_string()
        };
        let shell = |shell: &str| serde_json::json!({"shell": shell});
        let copy = Path::new(if cfg!(windows) {
            "D:/runs/a"
        } else {
            "/runs/a"
        });
        let of = |rows: &[String], command: &str| {
            ran(rows, &without_cd(command), copy, Interpreter::Bash)
        };
        let found = |folder: &str, shell| Some((folder.to_owned(), shell));
        let rows = [
            row("cd web && node x", shell("bash")),
            row("node x", shell("powerShell")),
            row("node x", shell("bash")),
            row("node old", serde_json::json!({})),
            row(
                "node no",
                serde_json::json!({"shell": "bash", "declined": true}),
            ),
        ];
        // The newest one in the same folder.
        assert_eq!(
            of(&rows, "node x"),
            found("", Some(Interpreter::PowerShell))
        );
        assert_eq!(
            of(&rows, "cd web && node x"),
            found("web", Some(Interpreter::Bash))
        );
        assert_eq!(
            of(&rows, "cd lib && node x"),
            found("web", Some(Interpreter::Bash))
        );
        // A record of an earlier version names none.
        assert_eq!(of(&rows, "node old"), found("", None));
        assert_eq!(of(&rows, "node no"), None);
    }

    #[test]
    fn a_command_that_ran_in_one_line_with_others_is_known() {
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(copy.join("web").join("src")).unwrap();
        for name in ["a[b]", "ab"] {
            std::fs::create_dir(copy.join(name)).unwrap();
        }
        let at = |detail: Value, command: &str| {
            let known = ran(
                &[detail.to_string()],
                &without_cd(command),
                &copy,
                Interpreter::Bash,
            );
            known.map(|(folder, _)| folder)
        };
        let of = |line: &str, command: &str| {
            at(
                serde_json::json!({"command": line, "exitCode": 0, "failed": false}),
                command,
            )
        };
        // As Claude Code ran its examples.
        let one = |n: u8| format!("node -e \"import {{a}} from './a.mjs'; console.log(a({n}))\"");
        let line = format!("pwd; {}; {}; {}", one(1), one(2), one(3));
        for n in 1..4 {
            assert_eq!(of(&line, &one(n)).as_deref(), Some(""), "{n}");
        }
        assert_eq!(of(&line, &one(4)), None);
        for (line, command, folder) in [
            ("node a && node b", "node b", ""),
            ("test -f x && node a && node b", "node b", ""),
            ("echo 1; node a && node b", "node b", ""),
            ("node a\n\n# The next one.\nnode b", "node b", ""),
            ("bin/dates 3/4; bin/dates 4/5", "bin/dates 4/5", ""),
            (
                "echo 3/4 | node a 2>&1; echo 4/5 | node a",
                "echo 4/5 | node a",
                "",
            ),
            ("node a > x 2>&1; node b &> y; node c", "node c", ""),
            ("node a || echo no; node b", "node b", ""),
            ("node -e 'a && b'; node b", "node b", ""),
            ("cat > x <<'E'\nnode a\nE\nnode b", "node b", ""),
            ("cd web; node a", "node a", "web"),
            ("cd web && node a; node b", "node a", "web"),
            ("cd web && node a; node b", "node b", "web"),
            ("cd web; node a; cd src && node b", "node b", "web/src"),
            ("cd web; node a; cd ..; node b", "node b", ""),
            ("node a; cd web; node a", "node a", ""),
            ("cd $(pwd) && node a; node b", "node b", ""),
            (
                "cd \"$(git rev-parse --show-toplevel)\" && node a; cd web; node b",
                "node b",
                "web",
            ),
            // The shell may find another folder by that name: the line stands as it is.
            ("cd a[b] && node a", "cd a[b] && node a", ""),
        ] {
            assert_eq!(of(line, command).as_deref(), Some(folder), "{line}");
        }
        for (line, command) in [
            // It may not have run.
            ("node a || node b", "node b"),
            ("node a && node b; echo done", "node b"),
            ("node a && node b || node c", "node b"),
            ("false && node a || echo no", "node a"),
            ("if false\nthen\n  node a\nfi", "node a"),
            ("echo x\nwhile false\ndo\n  node a\ndone", "node a"),
            ("f() {\n  node a\n}", "node a"),
            ("false && {\n  node a\n}", "node a"),
            ("node () {\n  node a\n}", "node a"),
            ("false && # Only then.\nnode a", "node a"),
            ("exit; node a", "node a"),
            ("false && node a && node b &", "node a"),
            ("false && node a && node b & echo done", "node a"),
            ("false && node a && (( 1 << 2 ))\nnode b", "node a"),
            ("false && node a && cat <<< x\nnode b", "node a"),
            // It is only a piece of what ran.
            ("node a --all; node b", "node a"),
            ("node a | sort; node b", "node a"),
            ("node a | sort; node b", "sort"),
            ("echo 'x; node a; y'", "node a"),
            ("echo $'a\\'; node a; echo \\''", "node a"),
            ("echo `cat x; node a`", "node a"),
            ("echo \"$(echo \"; node a; \")\"", "node a"),
            ("echo $(case x in y) echo; node a; esac)", "node a"),
            ("cat <(case y in x) :; node a;; esac); node b", "node a"),
            ("cat > x <<'E'\nnode a\nE\nnode b", "node a"),
            ("node a & node b", "node a"),
            ("sleep 1 & { cd web; node a; }; node b", "node a"),
            // It means something else without what stands before it.
            ("X=1; node a", "node a"),
            ("X=1 node a; node b", "node b"),
            ("export X=1; node a", "node a"),
            ("nvm use 18; node a", "node a"),
            (". ./env.sh; node a", "node a"),
            ("echo $((X=1)); node a", "node a"),
            ("echo ${X:=1}; node a", "node a"),
            ("dir=/x; ls $dir/y", "ls $dir/y"),
            // Another folder, or nobody knows which one.
            ("test ! -f a && cd web; node a", "node a"),
            ("node a || cd web; node b", "node b"),
            ("echo x | { cd web; node a; }; node b", "node a"),
            ("cd $OUT; node a", "node a"),
            ("cd; node a", "node a"),
            ("cd - ; node a", "node a"),
            ("cd gone; node a", "node a"),
            ("cd a[b]; node a", "node a"),
            ("cd ..; node a", "node a"),
            ("pushd web; node a", "node a"),
            ("cd web &\nnode a", "node a"),
            ("node b && cd web & node a", "node a"),
        ] {
            assert_eq!(of(line, command), None, "{line}");
        }
        // PowerShell reads some lines in another way.
        let there = |line: &str| {
            let detail = serde_json::json!({"command": line, "exitCode": 0, "shell": "powerShell"});
            at(detail, "node a")
        };
        for line in [
            "echo x; node a",
            "cd web; cd ..; node a",
            "node b 'x y'; node a",
        ] {
            assert_eq!(there(line).as_deref(), Some(""), "{line}");
        }
        for line in [
            "$env:TZ = 'UTC'; node a",
            "echo x | % { cd web; echo y }; node a",
            "echo \"x`\"; node a; echo `\"y\"",
            "echo 'x\\'; node a; echo '\\y'",
            "echo \u{201c}x; node a; y\u{201d}",
            "echo @'\nit's\nnode a\n'@",
            "./env; node a",
            "ls src\\; cd web; node a",
            "echo x,\nnode a",
            "echo x <# ; node a; echo #>",
            "node b\n&& node a",
        ] {
            assert_eq!(there(line), None, "{line}");
        }
        // Nothing is known of a line that went wrong, or whose end nobody told.
        let ended = |exit: Value, command: &str| {
            let failed = !exit.is_null();
            at(
                serde_json::json!({"command": "node a; node b", "exitCode": exit, "failed": failed}),
                command,
            )
        };
        assert_eq!(ended(1.into(), "node a"), None);
        assert_eq!(ended(Value::Null, "node a"), None);
        assert_eq!(ended(1.into(), "node a; node b").as_deref(), Some(""));
        // The journal keeps only the beginning of a long line.
        let cut = |line: &str| {
            format!(
                "{line}; echo {}",
                "x".repeat(COMMAND_STORED - line.len() - 7)
            )
        };
        assert_eq!(cut("").chars().count(), COMMAND_STORED);
        assert_eq!(of(&cut("node a; node b"), "node b").as_deref(), Some(""));
        assert_eq!(of(&cut("node a && node b"), "node b"), None);
        let text = cut("node a; node b");
        let (_, last) = text.rsplit_once("; ").unwrap();
        assert_eq!(of(&text, last), None);
        assert_eq!(of(&text[8..], last).as_deref(), Some(""));
    }

    #[test]
    fn a_folder_is_told_from_the_top_of_the_copy_and_never_leaves_it() {
        let run = if cfg!(windows) { "D:" } else { "" }.to_owned() + "/root/worktrees/cr-1";
        let copy = PathBuf::from(format!("{run}/a"));
        let copy = copy.as_path();
        let of = |folder: &str| within(Some(folder), copy);
        assert_eq!(within(None, copy).as_deref(), Some(""));
        assert_eq!(of(&format!("{run}/a")).as_deref(), Some(""));
        assert_eq!(
            of(&format!("{run}/a/web/./src")).as_deref(),
            Some("web/src")
        );
        assert_eq!(of("web/../lib").as_deref(), Some("lib"));
        assert_eq!(of("../b"), None);
        assert_eq!(of(&format!("{run}/b")), None);
    }

    // The same folder as each shell of Windows writes it.
    #[cfg(windows)]
    #[test]
    fn a_copy_is_known_by_every_name_a_command_gives_it() {
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("내 폴더");
        std::fs::create_dir_all(copy.join("web")).unwrap();
        let names = spellings(&copy);
        assert_eq!(names.len(), 3, "{names:?}");
        assert!(names[2].starts_with("/c/"), "{names:?}");
        for name in names.iter().flat_map(|name| {
            [
                name.clone(),
                name.to_ascii_lowercase(),
                name.to_ascii_uppercase(),
            ]
        }) {
            let command = without_cd(&format!("cd \"{name}/web\" && node x"));
            assert_eq!(command.text, "node x");
            assert_eq!(
                within(command.folder.as_deref(), &copy).as_deref(),
                Some("web"),
                "{name}"
            );
            let other = format!("{name} 2");
            assert_eq!(within(Some(&other), &copy), None, "{other}");
        }
        let project = Path::new(r"C:\work\shop");
        for command in [
            "node C:/work/shop/x.mjs",
            "node /c/work/shop/x.mjs",
            r"node C:\work\shop\x",
        ] {
            assert!(read("x", command, project, &copy).is_err(), "{command}");
        }
        for name in &names {
            assert!(read("x", &format!("node \"{name}/x.mjs\""), &copy, &copy).is_ok());
        }
    }

    #[test]
    fn an_example_that_cannot_be_shown_or_run_again_says_why() {
        let (project, copy) = (Path::new("/work/shop"), Path::new("/data/worktrees/cr-1/a"));
        let read = |input: &str, command: &str| read(input, command, project, copy).map(|_| ());
        assert_eq!(read("03/04/2026", "node x.mjs"), Ok(()));
        assert_eq!(read("x", "node /data/worktrees/cr-1/a/x.mjs"), Ok(()));
        assert_eq!(read(" ", "node x"), Err("input is empty".to_owned()));
        assert_eq!(
            read(&"x".repeat(41), "node x"),
            Err("input has 41 characters, 40 at most".to_owned())
        );
        assert_eq!(
            read("a\nb", "node x"),
            Err("input has more than one line".to_owned())
        );
        assert_eq!(read("x", ""), Err("command is empty".to_owned()));
        assert_eq!(
            read("x", &"x".repeat(401)),
            Err("command has 401 characters, 400 at most".to_owned())
        );
        assert!(
            read("x", "node /work/shop/x.mjs")
                .unwrap_err()
                .contains("folder of the project")
        );
        assert_eq!(
            read("x", "cd .. && node x.mjs"),
            Err("command leaves your copy".to_owned())
        );
    }
}
