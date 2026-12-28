//! Assumptions agents record (docs/extension.md section 5.9): the arguments of
//! `lemonade-host note`, and how the host reads an agent's successful `note` command back out of
//! its `command` event.
use super::{
    checks,
    decide::{NewDecision, insert},
    ingest::{Run, summary},
    rows::{NewEvent, add_event, next_seq},
};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde_json::json;

/// The one-line usage `lemonade-host note` prints for bad arguments.
pub const USAGE: &str = "Usage: lemonade-host note --key <short name> --value <what you assumed> [--why <reason>] [--paths <path>,<path>…]";

const MAX_KEY: usize = 200;
const MAX_VALUE: usize = 2000;
const MAX_WHY: usize = 4000;
const MAX_PATHS: usize = 20;

/// A valid note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    pub key: String,
    pub value: String,
    pub why: Option<String>,
    pub paths: Vec<String>,
}

const OPTIONS: [&str; 4] = ["--key", "--value", "--why", "--paths"];

/// Checks the arguments after `note`: `--key` (1 to 200 characters) and `--value` (1 to 2000)
/// are required, `--why` has at most 4000 characters, `--paths` at most 20 comma-separated
/// paths. Each option may be given once. `None` for anything else.
pub fn parse_args(args: &[String]) -> Option<Note> {
    let mut given: [Option<&str>; 4] = [None; 4];
    let mut rest = args.iter();
    while let Some(name) = rest.next() {
        let slot = OPTIONS.iter().position(|o| o == name)?;
        if given[slot].is_some() {
            return None;
        }
        let value = rest.next()?;
        if OPTIONS.contains(&value.as_str()) {
            return None;
        }
        given[slot] = Some(value);
    }
    let [Some(key), Some(value), why, list] = given else {
        return None;
    };
    let (key, value) = (key.trim(), value.trim());
    let within = |text: &str, max: usize| (1..=max).contains(&text.chars().count());
    if !within(key, MAX_KEY) || !within(value, MAX_VALUE) {
        return None;
    }
    let why = why.map(str::trim).filter(|w| !w.is_empty());
    if why.is_some_and(|w| w.chars().count() > MAX_WHY) {
        return None;
    }
    let paths: Vec<String> = list
        .map(|l| {
            l.split(',')
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if paths.len() > MAX_PATHS {
        return None;
    }
    Some(Note {
        key: key.to_owned(),
        value: value.to_owned(),
        why: why.map(str::to_owned),
        paths,
    })
}

/// What `lemonade-host note` prints when the arguments are valid.
pub fn confirmation(note: &Note) -> String {
    format!("Noted for LEMON: {} = {}", note.key, note.value)
}

/// The first word of a command, taken as written: a path may hold backslashes (Windows), so
/// only a quote around it is removed. Returns it and the rest of the command.
fn program(text: &str) -> Option<(&str, &str)> {
    let text = text.trim_start();
    match text.chars().next()? {
        quote @ ('"' | '\'') => {
            let inner = &text[1..];
            let end = inner.find(quote)?;
            Some((&inner[..end], &inner[end + 1..]))
        }
        _ => {
            let end = text.find(char::is_whitespace).unwrap_or(text.len());
            Some((&text[..end], &text[end..]))
        }
    }
}

fn is_host(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or("");
    name == "lemonade-host" || name.eq_ignore_ascii_case("lemonade-host.exe")
}

/// The words of a shell command line with the quoting rules of a POSIX shell: single quotes keep
/// everything, double quotes allow `\"`, `\\`, `` \` `` and `\$`, a backslash outside quotes
/// escapes the next character. The line ends at an unquoted `;`, `|`, `&` or line break, and
/// redirections are dropped.
fn words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = text.chars().peekable();
    // After a redirection operator the next word is a file, not an argument.
    let mut skip = false;
    let flush = |word: &mut Option<String>, out: &mut Vec<String>, skip: &mut bool| {
        if let Some(done) = word.take() {
            if *skip {
                *skip = false;
            } else {
                out.push(done);
            }
        }
    };
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => flush(&mut word, &mut out, &mut skip),
            '\n' | '\r' | ';' | '|' | '&' => {
                flush(&mut word, &mut out, &mut skip);
                return out;
            }
            '>' | '<' => {
                // `2>&1`: a number before the operator names a stream, not an argument.
                if word
                    .as_deref()
                    .is_some_and(|w| !w.is_empty() && w.chars().all(|d| d.is_ascii_digit()))
                {
                    word = None;
                } else {
                    flush(&mut word, &mut out, &mut skip);
                }
                while chars.peek().is_some_and(|n| matches!(n, '>' | '&' | '|')) {
                    chars.next();
                }
                skip = true;
            }
            '\'' => {
                let body = word.get_or_insert_with(String::new);
                for inner in chars.by_ref() {
                    if inner == '\'' {
                        break;
                    }
                    body.push(inner);
                }
            }
            '"' => {
                let body = word.get_or_insert_with(String::new);
                while let Some(inner) = chars.next() {
                    match inner {
                        '"' => break,
                        '\\' => match chars.peek() {
                            Some(&n @ ('"' | '\\' | '`' | '$')) => {
                                body.push(n);
                                chars.next();
                            }
                            Some('\n') => {
                                chars.next();
                            }
                            _ => body.push('\\'),
                        },
                        other => body.push(other),
                    }
                }
            }
            '\\' => {
                let body = word.get_or_insert_with(String::new);
                match chars.next() {
                    Some('\n') | None => {}
                    Some(next) => body.push(next),
                }
            }
            other => word.get_or_insert_with(String::new).push(other),
        }
    }
    flush(&mut word, &mut out, &mut skip);
    out
}

/// The note a successful command records, if it is a valid `lemonade-host note`: after leading
/// `cd <dir> &&`, environment assignments and `& `, a path whose file name is `lemonade-host` or
/// `lemonade-host.exe`, then `note` and valid arguments.
pub fn from_command(command: &str) -> Option<Note> {
    let mut rest = checks::core(command);
    while let Some(after) = rest.strip_prefix('&') {
        if after.starts_with('&') || !after.starts_with(char::is_whitespace) {
            return None;
        }
        rest = checks::core(after.trim_start());
    }
    let (path, tail) = program(rest)?;
    if !is_host(path) {
        return None;
    }
    let words = words(tail);
    let (first, args) = words.split_first()?;
    if first != "note" {
        return None;
    }
    parse_args(args)
}

/// The parts of a command line that a shell runs one after the other: it is split at `&&`, `||`,
/// `;`, `|` and line breaks outside quotes (single quotes keep everything, double quotes allow
/// a backslash before `"` and `\\`, a backslash outside quotes escapes the next character).
/// Empty parts are dropped.
fn parts(command: &str) -> Vec<&str> {
    let bytes = command.as_bytes();
    let mut out = Vec::new();
    let (mut from, mut at) = (0, 0);
    let mut push = |from: usize, to: usize| {
        let part = command[from..to].trim();
        if !part.is_empty() {
            out.push(part);
        }
    };
    while at < bytes.len() {
        match bytes[at] {
            b'\\' => at += 2,
            quote @ (b'\'' | b'"') => {
                at += 1;
                while at < bytes.len() && bytes[at] != quote {
                    // Only a double quote lets a backslash escape.
                    at += if quote == b'"' && bytes[at] == b'\\' {
                        2
                    } else {
                        1
                    };
                }
                at += 1;
            }
            b';' | b'\n' | b'\r' => {
                push(from, at);
                at += 1;
                from = at;
            }
            b'&' | b'|' => {
                // `&&` and `||` end a part; a lone `|` does, too; a lone `&` is a
                // redirection such as `2>&1` or a background marker and does not.
                let double = bytes.get(at + 1) == Some(&bytes[at]);
                if double || bytes[at] == b'|' {
                    push(from, at);
                    at += if double { 2 } else { 1 };
                    from = at;
                } else {
                    at += 1;
                }
            }
            _ => at += 1,
        }
    }
    push(from, command.len());
    out
}

/// Whether the output of a command holds the line `Noted for LEMON: <key> = <value>` of this
/// note (a value with line breaks is printed over several lines).
fn confirmed(output: &str, note: &Note) -> bool {
    let line = confirmation(note);
    output.match_indices(&line).any(|(at, found)| {
        let before = output[..at].chars().next_back();
        let after = output[at + found.len()..].trim_start_matches([' ', '\t']);
        before.is_none_or(|c| c == '\n' || c == '\r')
            && after.chars().next().is_none_or(|c| c == '\n' || c == '\r')
    })
}

/// Every note a command records, in order. The note that starts a command that did not fail (as
/// `from_command` reads it) counts as it always did. A command is also split into its
/// parts (`&&`, `||`, `;`, `|` and line breaks outside quotes), and a part that is a valid note
/// counts only when the output holds its `Noted for LEMON` line: a part after a failed step may
/// not have run.
pub fn from_chain(command: &str, output: &str, failed: bool) -> Vec<Note> {
    // A failed command may have stopped before its first note: then every note needs its line.
    let mut leading = if failed { None } else { from_command(command) };
    let mut found: Vec<Note> = Vec::new();
    for part in parts(command) {
        let Some(note) = from_command(part) else {
            continue;
        };
        let first = leading.as_ref() == Some(&note);
        if first {
            leading = None;
        }
        if (first || confirmed(output, &note)) && !found.contains(&note) {
            found.push(note);
        }
    }
    if let Some(note) = leading {
        found.insert(0, note);
    }
    found
}

/// The summary of the command event of a recorded note.
pub fn event_summary(note: &Note) -> String {
    let flat = |t: &str| t.split_whitespace().collect::<Vec<_>>().join(" ");
    summary(
        "",
        &format!(
            "Noted assumption: {} = {}",
            flat(&note.key),
            flat(&note.value)
        ),
    )
}

/// Whether a decision or assumption of the workspace that is still current has this key and
/// value.
pub fn is_duplicate(c: &Connection, workspace: &str, note: &Note) -> Result<bool> {
    Ok(c.query_row(
        "SELECT EXISTS(SELECT 1 FROM decisions WHERE workspace=?1 AND key=?2 AND value=?3
           AND status IN ('assumption', 'confirmed', 'decided'))",
        params![workspace, note.key, note.value],
        |r| r.get(0),
    )?)
}

/// Stores the assumption of the command event `command` of the run's episode, and its
/// `decision` event.
pub(super) fn record(run: &mut Run<'_>, note: &Note, command: i64) -> Result<()> {
    let at = run.doc.at;
    let decision = insert(
        run.c,
        NewDecision {
            workspace: &run.ep.workspace,
            key: &note.key,
            value: &note.value,
            status: "assumption",
            actor: run.actor,
            episode: Some(run.ep.id),
            event: Some(command),
            rationale: note.why.as_deref(),
            paths: note.paths.clone(),
            supersedes: None,
            now: at,
        },
    )?;
    let seq = next_seq(run.c)?;
    add_event(
        run.c,
        &NewEvent {
            seq,
            workspace: &run.ep.workspace,
            episode: run.ep.id,
            at,
            actor: run.actor,
            kind: "decision",
            summary: summary("Assumed: ", &note.key),
            files: note.paths.clone(),
            detail: json!({"kind":"decision","decision":decision.id,"action":"created"}),
        },
    )?;
    run.events += 1;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(command: &str) -> Option<Note> {
        from_command(command)
    }

    #[test]
    fn reads_posix_quoting() {
        let n = note(
            r#""/opt/lemon/bin/lemonade-host" note --key "port" --value 'a "b" c' --why "it\'s \"ok\"" --paths a.ts,b/c.ts"#,
        );
        // A single quote inside double quotes stays; `\'` keeps its backslash in a POSIX shell.
        let n = n.unwrap();
        assert_eq!(n.key, "port");
        assert_eq!(n.value, "a \"b\" c");
        assert_eq!(n.why.as_deref(), Some("it\\'s \"ok\""));
        assert_eq!(n.paths, ["a.ts", "b/c.ts"]);
        let n = note(r"lemonade-host note --key a\ b --value x\\y").unwrap();
        assert_eq!((n.key.as_str(), n.value.as_str()), ("a b", r"x\y"));
    }

    #[test]
    fn accepts_prefixes_and_the_powershell_call_operator() {
        for command in [
            r#"cd /repo && "/x/lemonade-host" note --key k --value v"#,
            r#"cd "my repo" && FOO=1 BAR='a b' /x/lemonade-host note --key k --value v"#,
            r#"& "C:/Users/me/AppData/Local/lemonade/bin/lemonade-host.exe" note --key k --value v"#,
            r#"& 'C:\Users\me\lemonade-host.exe' note --key k --value v"#,
            r#"C:\tools\lemonade-host.exe note --key k --value v 2>&1"#,
            r#"lemonade-host note --key k --value v && echo done"#,
            r#"lemonade-host note --key k --value v | cat"#,
        ] {
            let n = note(command).unwrap_or_else(|| panic!("{command}"));
            assert_eq!((n.key.as_str(), n.value.as_str()), ("k", "v"), "{command}");
        }
    }

    fn chain(command: &str, output: &str) -> Vec<(String, String)> {
        from_chain(command, output, false)
            .into_iter()
            .map(|n| (n.key, n.value))
            .collect()
    }

    fn pair(key: &str, value: &str) -> (String, String) {
        (key.to_owned(), value.to_owned())
    }

    #[test]
    fn splits_a_command_outside_quotes() {
        assert_eq!(
            parts("a && b || c; d | e\nf\r\ng &"),
            ["a", "b", "c", "d", "e", "f", "g &"]
        );
        assert_eq!(
            parts(r#"echo "a && b; c" 'd || e' f\; g\&\&h > o 2>&1"#),
            [r#"echo "a && b; c" 'd || e' f\; g\&\&h > o 2>&1"#]
        );
        assert_eq!(
            parts(r#"echo "say \" && done" && x"#),
            [r#"echo "say \" && done""#, "x"]
        );
        assert_eq!(parts(r"echo 'a\' && x"), [r"echo 'a\'", "x"]);
        assert_eq!(parts("  "), Vec::<&str>::new());
        assert_eq!(parts(r#"echo "open && x"#), [r#"echo "open && x"#]);
    }

    #[test]
    fn a_chained_note_counts_when_the_output_holds_its_line() {
        let note = r#""/x/lemonade-host" note --key k --value "two words""#;
        let done = "Noted for LEMON: k = two words\n";
        assert_eq!(
            chain(&format!("printf x > f && {note}"), done),
            [pair("k", "two words")]
        );
        assert_eq!(chain(&format!("false && {note}"), "no output"), []);
        assert_eq!(
            chain(
                &format!("echo hi; {note}"),
                "hi\nNoted for LEMON: k = two words"
            ),
            [pair("k", "two words")]
        );
        // Another note's line, or the line inside another line, is not this note's.
        assert_eq!(
            chain(&format!("x && {note}"), "Noted for LEMON: k = other\n"),
            []
        );
        assert_eq!(
            chain(
                &format!("x && {note}"),
                "see Noted for LEMON: k = two words"
            ),
            []
        );
        assert_eq!(
            chain(
                &format!("x && {note}"),
                "Noted for LEMON: k = two words and more"
            ),
            []
        );
        // The note that starts the command counts without it, as before.
        assert_eq!(
            chain(&format!("{note} && echo done"), ""),
            [pair("k", "two words")]
        );
        assert_eq!(
            chain(&format!("cd /r && {note}"), ""),
            [pair("k", "two words")]
        );
        // Two notes: the first by the old rule, the second by its line.
        let second = "lemonade-host note --key j --value 2";
        assert_eq!(
            chain(&format!("{note} && {second}"), "Noted for LEMON: j = 2\n"),
            [pair("k", "two words"), pair("j", "2")]
        );
        assert_eq!(
            chain(&format!("{note} && {second}"), ""),
            [pair("k", "two words")]
        );
        // A value over several lines is printed over several lines.
        assert_eq!(
            chain(
                "x && lemonade-host note --key k --value 'a\nb'",
                "Noted for LEMON: k = a\nb\n"
            ),
            [pair("k", "a\nb")]
        );
        // The same note twice is one.
        assert_eq!(
            chain(&format!("x && {note}; {note}"), done),
            [pair("k", "two words")]
        );
        // A step after the note failed: the note ran, its line says so.
        assert_eq!(
            from_chain(&format!("{note} && false"), done, true)
                .into_iter()
                .map(|n| (n.key, n.value))
                .collect::<Vec<_>>(),
            [pair("k", "two words")]
        );
        assert_eq!(from_chain(&format!("{note} && false"), "", true), []);
        assert_eq!(
            from_chain(&format!("printf x > f && {note} && false"), done, true).len(),
            1
        );
        // Quoted separators and `echo lemonade-host note` make no note.
        assert_eq!(
            chain(
                r#"echo "x && lemonade-host note --key k --value v""#,
                "Noted for LEMON: k = v"
            ),
            []
        );
        assert_eq!(
            chain(
                "echo ok && echo lemonade-host note --key k --value v",
                "Noted for LEMON: k = v"
            ),
            []
        );
    }

    #[test]
    fn refuses_what_is_not_a_valid_note() {
        let long = "k".repeat(201);
        let too_many = (0..21)
            .map(|i| format!("p{i}"))
            .collect::<Vec<_>>()
            .join(",");
        for command in [
            "echo lemonade-host note --key k --value v",
            "lemonade-host-extra note --key k --value v",
            "lemonade-host notes --key k --value v",
            "lemonade-host --key k --value v",
            "lemonade-host note --key k",
            "lemonade-host note --value v",
            "lemonade-host note --key '' --value v",
            "lemonade-host note --key k --value '  '",
            "lemonade-host note --key k --value v --extra x",
            "lemonade-host note --key k --key j --value v",
            "lemonade-host note --key k --value",
            "lemonade-host note --key --value v",
            "lemonade-host note k v",
            &format!("lemonade-host note --key {long} --value v"),
            &format!("lemonade-host note --key k --value v --paths {too_many}"),
            "ls && lemonade-host note --key k --value v",
            "cd x; lemonade-host note --key k --value v",
        ] {
            assert_eq!(note(command), None, "{command}");
        }
    }

    #[test]
    fn checks_the_limits() {
        let args = |key: &str, value: &str, why: &str| {
            parse_args(&[
                "--key".into(),
                key.into(),
                "--value".into(),
                value.into(),
                "--why".into(),
                why.into(),
            ])
        };
        assert!(args(&"k".repeat(200), &"v".repeat(2000), &"w".repeat(4000)).is_some());
        assert!(args(&"k".repeat(201), "v", "").is_none());
        assert!(args("k", &"v".repeat(2001), "").is_none());
        assert!(args("k", "v", &"w".repeat(4001)).is_none());
        let twenty = (0..20)
            .map(|i| format!("p{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let n = parse_args(&[
            "--key".into(),
            "k".into(),
            "--value".into(),
            "v".into(),
            "--paths".into(),
            twenty,
        ])
        .unwrap();
        assert_eq!(n.paths.len(), 20);
    }
}
