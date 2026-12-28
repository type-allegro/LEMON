//! LEMON's own ways to report (docs/desktop.md sections 8.5 and 8.6). They never make a card: the
//! hook allows the tools of the app's MCP server and the `lemonade plan` command by itself.
use super::event;
use crate::place;
use serde_json::Value;
use std::{env::consts::EXE_SUFFIX, path::Path};

/// How the agents name a tool of the server `lemonade`.
const TOOLS: &str = "mcp__lemonade__";
const VERBS: [&str; 3] = ["get", "set", "report"];
/// What stands in front of a text in PowerShell, or Windows PowerShell pipes it as ASCII. In another
/// shell the brackets are an error, and nothing of the command runs.
pub const UTF8: &str = "$OutputEncoding=[Text.UTF8Encoding]::new($false); ";

/// What reads the line of a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shell {
    /// bash, zsh and their like.
    Posix,
    PowerShell,
}

impl Shell {
    /// Those an agent runs commands in, the usual one first. On Windows Codex and Cursor take
    /// PowerShell, and Claude Code takes Git Bash or has the tool `PowerShell`.
    pub fn all_of(agent: &str, windows: bool) -> &'static [Shell] {
        match (windows, agent) {
            (false, _) => &[Shell::Posix],
            (true, event::CLAUDE) => &[Shell::Posix, Shell::PowerShell],
            (true, _) => &[Shell::PowerShell],
        }
    }

    /// The one a request is about, `None` for a tool that runs no command. Cursor names no tool.
    fn of(agent: &str, tool: Option<&str>, windows: bool) -> Option<Shell> {
        match tool {
            Some("PowerShell") => Some(Shell::PowerShell),
            Some("Bash") => Shell::all_of(agent, windows).first().copied(),
            None if agent == event::CURSOR => Shell::all_of(agent, windows).first().copied(),
            _ => None,
        }
    }
}

/// How the program at `path` is started in `shell`: the form the agent is told first, then others that
/// mean the same. None where the shell would read something in the path itself.
fn programs(path: &str, shell: Shell) -> Vec<String> {
    let (call, in_double, in_single, plain): (_, &[char], &[char], &[char]) = match shell {
        Shell::Posix => (
            "",
            &['"', '$', '`', '\\', '!'],
            &['\''],
            &['/', '.', '_', '-', ':'],
        ),
        // PowerShell takes the curly quotes for quotes.
        Shell::PowerShell => (
            "& ",
            &['"', '$', '`', '“', '”', '„'],
            &['\'', '‘', '’', '‚', '‛'],
            &['/', '\\', '.', '_', '-', ':'],
        ),
    };
    let mut all = Vec::new();
    let backslashes = path.replace('/', "\\");
    for path in [path, &backslashes] {
        if !path.contains(in_double) {
            all.push(format!("{call}\"{path}\""));
        }
        if !path.contains(in_single) {
            all.push(format!("{call}'{path}'"));
        }
        if path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || plain.contains(&c))
        {
            all.push(format!("{call}{path}"));
        }
        if shell == Shell::Posix {
            break;
        }
    }
    all
}

/// Where the `lemonade` command is, with `/` between the folders.
fn path(root: &Path) -> String {
    let bin = place::plain(root).join("bin");
    let path = bin.join(format!("lemonade{EXE_SUFFIX}"));
    let path = path.to_string_lossy();
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.into_owned()
    }
}

/// The command in the words of a text for the agent.
pub fn command(root: &Path, shell: Shell, agent: &str, conversation: &str, verb: &str) -> String {
    let path = path(root);
    let program = programs(&path, shell).into_iter().next();
    let program = program.unwrap_or_else(|| format!("\"{path}\""));
    format!("{program} plan {verb} --conversation {agent}/{conversation}")
}

/// Whether a request of `conversation` is for one of them.
pub fn is_ours(root: &Path, agent: &str, conversation: &str, payload: &Value) -> bool {
    let tool = payload["tool_name"].as_str();
    if agent != event::CURSOR && tool.is_some_and(|tool| tool.starts_with(TOOLS)) {
        return true;
    }
    let line = match agent {
        event::CURSOR => &payload["command"],
        _ => &payload["tool_input"]["command"],
    };
    let (Some(line), Some(shell)) = (line.as_str(), Shell::of(agent, tool, cfg!(windows))) else {
        return false;
    };
    only(line, shell, &path(root), agent, conversation)
}

/// Whether `command` is the `plan` command for this conversation and nothing else, at most with the
/// text it is given in a form of which the shell runs nothing. Anything that could be read in another
/// way is a request like every other.
fn only(command: &str, shell: Shell, path: &str, agent: &str, conversation: &str) -> bool {
    let line = match shell {
        Shell::Posix => before_document(command),
        Shell::PowerShell => behind_here_string(command),
    };
    let rest = line.and_then(|line| {
        let mut programs = programs(path, shell).into_iter();
        programs.find_map(|program| line.strip_prefix(&program)?.strip_prefix(' '))
    });
    let Some(rest) = rest else {
        return false;
    };
    let mut words: Vec<&str> = rest.split(' ').filter(|word| !word.is_empty()).collect();
    if words.last() == Some(&"--json") {
        words.pop();
    }
    let [plan, verb, option, named] = words[..] else {
        return false;
    };
    let named = named
        .strip_prefix(agent)
        .and_then(|rest| rest.strip_prefix('/'))
        .unwrap_or(named);
    plan == "plan" && VERBS.contains(&verb) && option == "--conversation" && named == conversation
}

/// The one line of `command`. A here-document may follow whose word is quoted: the shell gives its text
/// on as it is.
fn before_document(command: &str) -> Option<&str> {
    let command = command.trim_end_matches('\n');
    let Some((line, document)) = command.split_once('\n') else {
        return Some(command);
    };
    let (line, word) = line.trim_end_matches(' ').rsplit_once(' ')?;
    let word = word.strip_prefix("<<'")?.strip_suffix('\'')?;
    if word.is_empty() || !word.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    // The document ends at the first line that is the word. Behind it a command could stand.
    let mut lines = document.split('\n');
    (lines.any(|line| line == word) && lines.next().is_none()).then_some(line)
}

/// The same in PowerShell, where the text stands in front: `@'`, the lines of the text, and as the last
/// line `'@ | ` with the command.
fn behind_here_string(command: &str) -> Option<&str> {
    let ends = ['\r', '\n'];
    let command = command.trim_end_matches(ends);
    let (is_marked, command) = match command.strip_prefix(UTF8) {
        Some(rest) => (true, rest),
        None => (false, command),
    };
    let Some(text) = command.strip_prefix("@'") else {
        return (!command.contains(ends)).then_some(command);
    };
    let mut lines = text.split(ends);
    if !lines.next()?.trim_matches([' ', '\t']).is_empty() {
        return None;
    }
    // It ends at the first line with a single quote, of which PowerShell knows five, and an `@` in
    // front.
    let closes = |line: &str| {
        let mut letters = line.chars();
        letters.next().is_some_and(|c| "'‘’‚‛".contains(c)) && letters.next() == Some('@')
    };
    let last = loop {
        let line = lines.next()?;
        if closes(line) {
            break line;
        }
        // Without the brackets in front another shell would go on behind this quote.
        if !is_marked && line.contains('\'') {
            return None;
        }
    };
    if lines.next().is_some() {
        return None;
    }
    let piped = last.strip_prefix("'@")?.trim_start_matches(' ');
    Some(piped.strip_prefix('|')?.trim_start_matches(' '))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PATH: &str = "/data 데이터/bin/lemonade";
    const ON_WINDOWS: &str = "C:/Users/me/AppData/Local/lemonade/bin/lemonade.exe";

    fn posix(rest: &str) -> bool {
        only(
            &format!("\"{PATH}\"{rest}"),
            Shell::Posix,
            PATH,
            "codex",
            "c-1",
        )
    }

    fn powershell(command: &str) -> bool {
        only(command, Shell::PowerShell, ON_WINDOWS, "codex", "c-1")
    }

    #[test]
    fn the_command_is_known_with_and_without_a_document() {
        for good in [
            " plan get --conversation codex/c-1",
            " plan get --conversation c-1 --json",
            " plan  report  --conversation codex/c-1\n",
            " plan set --conversation codex/c-1 <<'JSON'\n{\"title\": \"$(x) `y`\"}\nJSON",
            " plan report --conversation codex/c-1 --json <<'E'\n{}\n\nE\n\n",
        ] {
            assert!(posix(good), "{good}");
        }
        let get = "plan get --conversation codex/c-1";
        for program in [format!("'{PATH}'"), format!("\"{PATH}\"")] {
            let command = format!("{program} {get}");
            assert!(
                only(&command, Shell::Posix, PATH, "codex", "c-1"),
                "{command}"
            );
        }
        assert!(only(
            &format!("{ON_WINDOWS} {get}"),
            Shell::Posix,
            ON_WINDOWS,
            "codex",
            "c-1"
        ));
        let plain = "/data/bin/lemonade";
        assert!(only(
            &format!("{plain} {get}"),
            Shell::Posix,
            plain,
            "codex",
            "c-1"
        ));
        let spaced = format!("{PATH} {get}");
        assert!(
            !only(&spaced, Shell::Posix, PATH, "codex", "c-1"),
            "two words of a shell"
        );
    }

    #[test]
    fn nothing_else_passes_with_it() {
        for bad in [
            "",
            " plan",
            " plan get",
            " plan drop --conversation codex/c-1",
            " plan get --conversation codex/c-2",
            " plan get --conversation claude-code/c-1",
            " plan get --conversation codex/c-1 --root /x",
            " plan get --conversation codex/c-1; rm x",
            " plan get --conversation codex/c-1 ; rm x",
            " plan get --conversation codex/c-1 && rm x",
            " plan get --conversation codex/c-1 || rm x",
            " plan get --conversation codex/c-1 | sh",
            " plan get --conversation codex/c-1 &",
            " plan get --conversation codex/c-1 > x",
            " plan get --conversation codex/c-1 2>&1",
            " plan get --conversation codex/c-1 < x",
            " plan get --conversation codex/c-1 $(rm x)",
            " plan get --conversation codex/c-1 `rm x`",
            " plan get --conversation codex/c-1 <(rm x)",
            " plan get --conversation codex/c-1\nrm x",
            " plan get --conversation codex/c-1\r\nrm x",
            " plan get --conversation codex/c-1\trm",
            " plan set --conversation codex/c-1 <<JSON\n$(rm x)\nJSON",
            " plan set --conversation codex/c-1 <<\\JSON\n{}\nJSON",
            " plan set --conversation codex/c-1 <<< {}",
            " plan set --conversation codex/c-1 <<'JSON'\n{}\nJSON\nrm x",
            " plan set --conversation codex/c-1 <<'JSON'\nJSON\nrm x\nJSON",
            " plan set --conversation codex/c-1 <<'JSON'\n{}",
            " plan set --conversation codex/c-1 <<'JSON'\n{}\nJSON\r",
            " plan set --conversation codex/c-1 <<''\n{}\n",
            " plan set --conversation codex/c-1 <<'JSON'; rm x\n{}\nJSON",
            " plan set --conversation codex/c-1 <<'JSON' | sh\n{}\nJSON",
            " plan set --conversation codex/c-1 <<'A' <<'B'\nA\nrm x\nB",
            "x plan get --conversation codex/c-1",
            "; rm x; plan get --conversation codex/c-1",
            " open --session c-1",
        ] {
            assert!(!posix(bad), "{bad}");
        }
        for bad in [
            format!("rm x; \"{PATH}\" plan get --conversation codex/c-1"),
            format!("PATH=/x \"{PATH}\" plan get --conversation codex/c-1"),
            format!("(\"{PATH}\" plan get --conversation codex/c-1)"),
            format!("sh -c '\"{PATH}\" plan get --conversation codex/c-1'"),
            format!("\"/x{PATH}\" plan get --conversation codex/c-1"),
            "lemonade plan get --conversation codex/c-1".to_owned(),
            // The words of the other shell.
            format!("& \"{PATH}\" plan get --conversation codex/c-1"),
            format!("@'\n{{}}\n'@ | & \"{PATH}\" plan set --conversation codex/c-1"),
        ] {
            assert!(!only(&bad, Shell::Posix, PATH, "codex", "c-1"), "{bad}");
        }
    }

    #[test]
    fn in_powershell_the_text_stands_in_front() {
        let call = format!("& \"{ON_WINDOWS}\" plan");
        let back = ON_WINDOWS.replace('/', "\\");
        for good in [
            format!("{call} get --conversation codex/c-1"),
            format!("{UTF8}{call} get --conversation codex/c-1 --json\r\n"),
            format!("& '{back}' plan get --conversation codex/c-1"),
            format!("& {ON_WINDOWS} plan get --conversation codex/c-1"),
            format!("{UTF8}@'\n{{}}\n'@ | {call} set --conversation codex/c-1"),
            format!(
                "@' \r\n{{\"title\": \"$(x) `y` “z”\"}}\r\n'@|{call} set --conversation c-1\r\n"
            ),
            // A quote in the text, also at the start of a line and with an `@` that is not in front.
            format!(
                "{UTF8}@'\n{{\"a\": \"don't\",\n'b\n '@\n’ @\n'@ | {call} report --conversation codex/c-1"
            ),
        ] {
            assert!(powershell(&good), "{good}");
        }
        let end = format!("'@ | {call} set --conversation codex/c-1");
        for bad in [
            String::new(),
            format!("\"{ON_WINDOWS}\" plan get --conversation codex/c-1"),
            format!("{call} get --conversation codex/c-2"),
            format!("{call} get --conversation codex/c-1; rm x"),
            format!("{call} get --conversation codex/c-1 | iex"),
            format!("{call} get --conversation codex/c-1 $(rm x)"),
            format!("{call} get --conversation codex/c-1\nrm x"),
            format!("{call} get --conversation codex/c-1\rrm x"),
            format!("{call} set --conversation codex/c-1 <<'JSON'\n{{}}\nJSON"),
            format!("rm x; {call} get --conversation codex/c-1"),
            // The text ends before the last line, at any of the quotes and after any end of a line.
            format!("{UTF8}@'\n{{}}\n'@; rm x\n{end}"),
            format!("{UTF8}@'\n{{}}\n’@; rm x\n{end}"),
            format!("{UTF8}@'\n{{}}\n‛@; rm x\n{end}"),
            format!("{UTF8}@'\n{{}}\r'@; rm x\n{end}"),
            format!("{UTF8}@'\n'@; rm x\n{end}"),
            // Something stands behind it, or in front.
            format!("{UTF8}@'\n{{}}\n{end}\nrm x"),
            format!("{UTF8}@'\n{{}}\n{end}; rm x"),
            format!("rm x; @'\n{{}}\n{end}"),
            format!("{UTF8}@' + (rm x) + @'\n{{}}\n{end}"),
            // PowerShell runs what stands in a text in double quotes.
            format!("{UTF8}@\"\n$(rm x)\n\"@ | {call} set --conversation codex/c-1"),
            // It goes somewhere else.
            format!("{UTF8}@'\n{{}}\n'@ | iex"),
            format!("{UTF8}@'\n{{}}\n'@ | iex | {call} set --conversation codex/c-1"),
            format!("{UTF8}@'\n{{}}\n'@ > x"),
            format!("{UTF8}@'\n{{}}"),
            format!("{UTF8}{UTF8}{call} get --conversation codex/c-1"),
            // Git Bash would go on behind the quote in the text.
            format!("@'\ndon't\nrm x #'\n{end}"),
        ] {
            assert!(!powershell(&bad), "{bad}");
        }
    }

    #[test]
    fn a_path_the_shell_would_read_has_no_form() {
        let at = |path: &str, shell| programs(path, shell);
        assert_eq!(at("/a$b/x", Shell::Posix), ["'/a$b/x'"]);
        assert_eq!(at("/a'b/x", Shell::Posix), ["\"/a'b/x\""]);
        assert!(at("/a$'b/x", Shell::Posix).is_empty());
        assert_eq!(
            at("C:/O’B/x", Shell::PowerShell),
            ["& \"C:/O’B/x\"", "& \"C:\\O’B\\x\""]
        );
        assert!(at("C:/“$’/x", Shell::PowerShell).is_empty());
        assert_eq!(at("C:/a b/x", Shell::PowerShell)[0], "& \"C:/a b/x\"");
    }

    #[test]
    fn the_tool_says_which_shell_reads_the_line() {
        let of = |agent, tool, windows| Shell::of(agent, tool, windows);
        assert_eq!(of("claude-code", Some("Bash"), true), Some(Shell::Posix));
        assert_eq!(
            of("claude-code", Some("PowerShell"), true),
            Some(Shell::PowerShell)
        );
        assert_eq!(of("codex", Some("Bash"), true), Some(Shell::PowerShell));
        assert_eq!(of("cursor", None, true), Some(Shell::PowerShell));
        for (agent, tool) in [
            ("claude-code", Some("Bash")),
            ("codex", Some("Bash")),
            ("cursor", None),
        ] {
            assert_eq!(of(agent, tool, false), Some(Shell::Posix));
        }
        assert_eq!(of("claude-code", Some("Write"), false), None);
        assert_eq!(of("codex", None, true), None);
    }

    #[test]
    fn the_command_of_the_text_is_allowed_and_the_tools_are() {
        let root = Path::new(if cfg!(windows) {
            "C:/Users/a b/lemonade"
        } else {
            "/data 데이터"
        });
        for agent in ["claude-code", "codex", "cursor"] {
            let shell = Shell::all_of(agent, cfg!(windows))[0];
            let line = command(root, shell, agent, "c-1", "get");
            let payload = if agent == "cursor" {
                json!({ "command": line })
            } else {
                json!({ "tool_name": "Bash", "tool_input": { "command": line } })
            };
            assert!(is_ours(root, agent, "c-1", &payload), "{line}");
            assert!(!is_ours(root, agent, "c-2", &payload), "{line}");
        }
        let tool = json!({ "tool_name": "mcp__lemonade__get_plan", "tool_input": {} });
        assert!(is_ours(root, "codex", "c-1", &tool));
        assert!(!is_ours(root, "cursor", "c-1", &tool));
    }
}
