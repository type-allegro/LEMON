//! The scripts of Codex's `exec` tool. Codex runs a command from JavaScript that it writes itself, and
//! its rollout holds the script. A command that nobody let through leaves no other trace
//! (docs/desktop.md section 7.8), so its text is read from there.

/// What a script asks for, as far as it stands there as text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Script {
    /// The `cmd` of each `exec_command` call, in order.
    pub commands: Vec<String>,
    /// The text each `apply_patch` call is given.
    pub patches: Vec<String>,
    /// How long the script waits at most for the first of its commands to give back, in ms: a command
    /// that takes longer goes on, and the script without it.
    pub waits: u64,
}

/// How long Codex waits for a command where the script says nothing, and at most.
const WAITS: u64 = 10_000;
const WAITS_AT_MOST: u64 = 30_000;

impl Script {
    /// A command or a patch the script puts together from parts is not in it.
    pub fn of(script: &str) -> Script {
        let calls = |name: &str| -> Vec<&str> {
            script
                .match_indices(name)
                .map(|(at, found)| script[at + found.len()..].trim_start())
                .collect()
        };
        let commands = calls("exec_command(");
        let said = calls("yield_time_ms").into_iter().filter_map(|rest| {
            let value = rest.trim_start_matches(['"', '\'']).trim_start();
            let value = value.strip_prefix(':')?.trim_start();
            let digit = |c: &char| c.is_ascii_digit() || *c == '_';
            let number: String = value.chars().take_while(digit).collect();
            number.replace('_', "").parse::<u64>().ok()
        });
        let mut waits: Vec<u64> = said.collect();
        if waits.len() < commands.len() || waits.is_empty() {
            waits.push(WAITS);
        }
        Script {
            waits: waits
                .into_iter()
                .min()
                .map_or(WAITS, |ms| ms.min(WAITS_AT_MOST)),
            commands: commands
                .into_iter()
                .filter_map(|args| field(args, "cmd"))
                .collect(),
            patches: calls("apply_patch(")
                .into_iter()
                .filter_map(|args| literal(args).map(|(text, _)| text))
                .collect(),
        }
    }
}

/// The text of the field `name` of the object `args` begins with.
fn field(args: &str, name: &str) -> Option<String> {
    let mut rest = args.strip_prefix('{')?;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == ',');
        let (key, after) = match rest.chars().next()? {
            '"' | '\'' => literal(rest)?,
            _ => {
                let word = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
                let end = rest.find(|c| !word(c)).filter(|end| *end > 0)?;
                (rest[..end].to_owned(), &rest[end..])
            }
        };
        let value = after.trim_start().strip_prefix(':')?.trim_start();
        if key == name {
            return literal(value).map(|(text, _)| text);
        }
        rest = past(value)?;
    }
}

/// What stands after the value `text` begins with: the comma or the bracket that ends it.
fn past(text: &str) -> Option<&str> {
    let mut rest = text;
    let mut depth = 0;
    loop {
        let next = rest.chars().next()?;
        match next {
            ',' | '}' if depth == 0 => return Some(rest),
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth -= 1,
            '"' | '\'' | '`' => {
                rest = closed(rest)?.1;
                continue;
            }
            _ => {}
        }
        rest = &rest[next.len_utf8()..];
    }
}

/// The inside of the string `text` begins with, as it is written, and what stands after it.
fn closed(text: &str) -> Option<(&str, &str)> {
    let quote = text.chars().next()?;
    let inside = &text[1..];
    let mut escaped = false;
    for (at, c) in inside.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            _ if c == quote => return Some((&inside[..at], &inside[at + 1..])),
            _ => {}
        }
    }
    None
}

/// The string literal `text` begins with, and what stands after it. A template with a value in it is
/// none.
fn literal(text: &str) -> Option<(String, &str)> {
    let quote = text.chars().next().filter(|c| "\"'`".contains(*c))?;
    let (inside, rest) = closed(text)?;
    if quote == '`' && inside.replace("\\$", "").contains("${") {
        return None;
    }
    Some((unescaped(inside), rest))
}

/// A string without its escapes.
pub fn unescaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            // A line of the script that goes on in the next one.
            Some('\n') | None => {}
            Some(kind @ ('u' | 'x')) => {
                let digits: String = match chars.as_str().strip_prefix('{') {
                    Some(long) => {
                        let digits: String = long.chars().take_while(|c| *c != '}').collect();
                        chars.by_ref().take(digits.len() + 2).for_each(drop);
                        digits
                    }
                    None => chars
                        .by_ref()
                        .take(if kind == 'u' { 4 } else { 2 })
                        .collect(),
                };
                let code = u32::from_str_radix(&digits, 16).ok();
                out.extend(code.and_then(char::from_u32));
            }
            Some(other) => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_script_says_how_long_it_waits_for_a_command() {
        for (script, waits) in [
            (
                "text(await tools.exec_command({\"cmd\": \"npm test\"}));",
                10_000,
            ),
            (
                "tools.exec_command({cmd:\"npm i\",yield_time_ms:1000})",
                1_000,
            ),
            (
                "tools.exec_command({\"cmd\":\"npm i\",\"yield_time_ms\": 30_000})",
                30_000,
            ),
            (
                "tools.exec_command({cmd:\"npm i\", 'yield_time_ms' : 120000})",
                30_000,
            ),
            // One of the two says nothing.
            (
                "tools.exec_command({cmd:\"a\",yield_time_ms:20000}); tools.exec_command({cmd:\"b\"})",
                10_000,
            ),
        ] {
            assert_eq!(Script::of(script).waits, waits, "{script}");
        }
    }

    #[test]
    fn the_commands_of_a_script_are_read_however_it_writes_them() {
        let table = [
            (
                r#"const r = await tools.exec_command({"cmd": "touch one.txt", "sandbox_permissions": "require_escalated"}); text(r.output)"#,
                vec!["touch one.txt"],
            ),
            (
                r"await tools.exec_command({ workdir: '/a, b', yield_time_ms: 1000, cmd: 'grep \'x\' a.txt' })",
                vec!["grep 'x' a.txt"],
            ),
            (
                "await Promise.all([tools.exec_command({cmd:`cat a\nb`}), tools.exec_command({env: {A: [1, \"}\"]}, cmd: \"ls\"})])",
                vec!["cat a\nb", "ls"],
            ),
            (
                r#"tools.exec_command({cmd: "caf\u00e9 \x41 \u{1F34B}"})"#,
                vec!["caf\u{e9} A \u{1F34B}"],
            ),
            // The command is not in the script.
            ("tools.exec_command({cmd: command})", vec![]),
            ("tools.exec_command({cmd: `rm ${name}`})", vec![]),
            ("tools.exec_command(args)", vec![]),
            ("text(ALL_TOOLS)", vec![]),
            (r#"tools.exec_command({"cmd": "cut"#, vec![]),
        ];
        for (script, commands) in table {
            assert_eq!(Script::of(script).commands, commands, "{script}");
        }
    }

    #[test]
    fn the_patch_of_a_script_is_read() {
        let script = r#"await tools.apply_patch("*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch")"#;
        assert_eq!(
            Script::of(script).patches,
            ["*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch"]
        );
    }
}
