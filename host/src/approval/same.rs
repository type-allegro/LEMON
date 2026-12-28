//! Whether a call in the agent's own record is the one a hook asked about (docs/desktop.md sections
//! 7.3 and 7.8). The payload of a hook has no ID of the call, and the two write one call in different
//! forms: a command as a text or as the argv of a shell, keys in another order, defaults left out,
//! a path as the model wrote it or whole and with the separators of the system.
use super::rules;
use crate::domain::digest;
use serde_json::{Map, Value, json};
use std::path::{Component, Path, PathBuf, Prefix};

/// The names agents give to a tool that runs a command, in their letters and digits alone.
const COMMANDS: &[&str] = &[
    "bash",
    "command",
    "commandexecution",
    "containerexec",
    "exec",
    "execcommand",
    "localshell",
    "localshellcall",
    "runterminalcmd",
    "shell",
    "unifiedexec",
];
/// The same for the tool that applies a patch.
const PATCHES: &[&str] = &["applypatch", "filechange"];
/// A conversation has one of these open at most, and the person can change its input before it runs
/// (the plan's text, the answers), so its name says which call it is.
const ALONE: &[&str] = &["askuserquestion", "exitplanmode"];

/// Where the agents' own tools name a file or a folder.
const PATHS: &[&str] = &["file_path", "notebook_path", "path"];

fn letters(name: &str) -> String {
    let name = name.strip_prefix("mcp__").unwrap_or(name);
    name.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// What Codex puts in front of each command for PowerShell. The payload of its hook is without it.
const IN_UTF_8: &str = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;";

/// The command a call runs, without the shell the agent starts for it. `None` for another tool.
pub(super) fn command(tool: &str, input: &Value) -> Option<String> {
    if !COMMANDS.contains(&letters(tool).as_str()) {
        return None;
    }
    let given = ["command", "cmd", "script"]
        .iter()
        .find_map(|key| input.get(*key))
        .unwrap_or(input);
    match given {
        Value::String(line) => {
            Some(rules::line_inside(line).unwrap_or_else(|| line.trim().to_owned()))
        }
        Value::Array(list) => {
            let argv: Vec<String> = list
                .iter()
                .filter_map(|word| word.as_str().map(str::to_owned))
                .collect();
            Some(rules::argv_inside(&argv).unwrap_or_else(|| rules::display_argv(&argv)))
        }
        _ => None,
    }
    .map(|line| {
        let line = line.trim();
        line.strip_prefix(IN_UTF_8)
            .unwrap_or(line)
            .trim()
            .to_owned()
    })
}

/// The files a patch names, whether the call holds its text or the list of its changes.
fn patched(tool: &str, input: &Value, base: &Path) -> Option<Vec<String>> {
    if !PATCHES.contains(&letters(tool).as_str()) {
        return None;
    }
    let mut files: Vec<String> = match input.get("changes") {
        Some(Value::Object(changes)) => changes.keys().cloned().collect(),
        Some(Value::Array(changes)) => changes
            .iter()
            .filter_map(|change| change["path"].as_str().map(str::to_owned))
            .collect(),
        _ => ["command", "input", "patch"]
            .iter()
            .find_map(|key| input.get(*key))
            .unwrap_or(input)
            .as_str()?
            .lines()
            .filter_map(file_line)
            .map(|(_, path)| path.to_owned())
            .collect(),
    };
    for file in &mut files {
        *file = whole(base, file);
    }
    files.sort();
    files.dedup();
    Some(files)
}

/// The line of a patch that begins the changes of a file: what happens to it, and its path.
pub(super) fn file_line(line: &str) -> Option<(&'static str, &str)> {
    [
        ("add", "*** Add File: "),
        ("update", "*** Update File: "),
        ("delete", "*** Delete File: "),
    ]
    .into_iter()
    .find_map(|(kind, begin)| Some((kind, line.strip_prefix(begin)?.trim())))
}

/// One path for every way to write it. Windows takes both separators and every case of a letter.
fn whole(base: &Path, path: &str) -> String {
    let at_home = path
        .strip_prefix('~')
        .and_then(|rest| rest.strip_prefix(std::path::is_separator))
        .and_then(|rest| Some(std::env::home_dir()?.join(rest)));
    let mut out = PathBuf::new();
    for part in at_home.unwrap_or_else(|| base.join(path)).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            // `\\?\C:\a` is `C:\a`.
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::VerbatimDisk(disk) => out.push(format!("{}:", char::from(disk))),
                _ => out.push(part),
            },
            other => out.push(other),
        }
    }
    let out = out.to_string_lossy();
    if cfg!(windows) {
        out.to_lowercase()
    } else {
        out.into_owned()
    }
}

/// The input of a tool of the agent's own, with its paths whole.
fn placed(mut input: Value, base: &Path) -> Value {
    for name in PATHS {
        if let Some(path) = input.get_mut(*name)
            && let Some(text) = path.as_str()
        {
            *path = json!(whole(base, text));
        }
    }
    input
}

/// `value` without what says the same as nothing: `"replace_all": false` and no `replace_all`.
fn plain(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, value)| (key.clone(), plain(value)))
                .filter(|(_, value)| !is_nothing(value))
                .collect::<Map<_, _>>(),
        ),
        Value::Array(list) => Value::Array(list.iter().map(plain).collect()),
        other => other.clone(),
    }
}

fn is_nothing(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => true,
        Value::String(text) => text.is_empty(),
        Value::Array(list) => list.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

/// The same for every form of one call. A relative path begins at `base`.
pub(super) fn key(tool: &str, input: &Value, base: &Path) -> String {
    let name = letters(tool);
    let (name, what) = if let Some(line) = command(tool, input) {
        ("command".to_owned(), json!(line))
    } else if let Some(files) = patched(tool, input, base) {
        ("patch".to_owned(), json!(files))
    } else if ALONE.contains(&name.as_str()) {
        (name, Value::Null)
    } else {
        // Codex writes the arguments of a tool as a text.
        let read = input
            .as_str()
            .and_then(|text| serde_json::from_str::<Value>(text).ok());
        let input = plain(read.as_ref().unwrap_or(input));
        // A server names its own things: only the server knows what a `path` is there.
        let ours = !tool.starts_with("mcp__") && !tool.contains(['.', '/', ':']);
        (name, if ours { placed(input, base) } else { input })
    };
    digest(format!("{name}\n{what}").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same(a: (&str, Value), b: (&str, Value)) -> bool {
        let base = Path::new("/work/cli");
        key(a.0, &a.1, base) == key(b.0, &b.1, base)
    }

    #[test]
    fn one_call_has_one_key_in_the_payload_of_a_hook_and_in_the_record() {
        assert!(
            same(
                (
                    "Bash",
                    json!({"command": "touch made.txt", "description": "Make it",
                           "sandbox_permissions": "require_escalated"})
                ),
                (
                    "commandExecution",
                    json!({"command": ["/usr/bin/zsh", "-lc", "touch made.txt"]})
                ),
            ),
            "a text and the argv of a shell"
        );
        assert!(same(
            ("Bash", json!({"command": "/usr/bin/zsh -lc 'npm test'"})),
            (
                "exec_command",
                json!({"cmd": "npm test", "workdir": "/work/cli"})
            ),
        ));
        assert!(
            same(
                (
                    "Edit",
                    json!({"file_path": "/a", "old_string": "x", "new_string": "y"})
                ),
                (
                    "Edit",
                    json!({"replace_all": false, "new_string": "y", "old_string": "x",
                           "file_path": "/a"})
                ),
            ),
            "another order, and a default that is missing"
        );
        assert!(same(
            ("mcp__lemonade__report_plan", json!({"text": "hello"})),
            ("lemonade.report_plan", json!("{\"text\":\"hello\"}")),
        ));
        assert!(same(
            (
                "apply_patch",
                json!({"command": "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** End Patch"})
            ),
            (
                "fileChange",
                json!({"changes": {"/work/cli/src/a.ts": {"type": "update"}}})
            ),
        ));
        assert!(
            same(
                ("ExitPlanMode", json!({"plan": "one"})),
                ("ExitPlanMode", json!({"plan": "one, edited"})),
            ),
            "the person can edit the plan before it starts"
        );
    }

    #[test]
    fn a_path_is_the_same_however_it_is_written() {
        let edit = |path: &str| ("Edit", json!({"file_path": path, "old_string": "x"}));
        assert!(same(edit("/work/cli/src/a.ts"), edit("src/a.ts")));
        assert!(same(edit("/work/cli/src/a.ts"), edit("./lib/../src/a.ts")));
        assert!(!same(edit("/work/cli/src/a.ts"), edit("/work/src/a.ts")));
        let home = std::env::home_dir().unwrap().join("notes.md");
        assert!(same(edit(home.to_str().unwrap()), edit("~/notes.md")));
        assert!(!same(edit(home.to_str().unwrap()), edit("~notes.md")));
        // The path of a server is what the server says it is.
        let served = |path: &str| ("mcp__store__get", json!({ "path": path }));
        assert!(!same(served("/work/cli/a"), served("a")));
    }

    /// Claude Code hands the hook the path of the system and keeps what the model wrote.
    #[cfg(windows)]
    #[test]
    fn a_path_of_windows_is_the_same_in_the_payload_and_in_the_record() {
        let base = Path::new(r"C:\Users\kim\가계부 앱");
        let of = |tool: &str, input: Value| key(tool, &input, base);
        let write = |path: &str| of("Write", json!({ "file_path": path, "content": "x" }));
        let one = write(r"C:\Users\kim\가계부 앱\src\a.ts");
        for other in [
            "C:/Users/kim/가계부 앱/src/a.ts",
            r"c:\users\kim\가계부 앱\src\A.ts",
            r"\\?\C:\Users\kim\가계부 앱\src\a.ts",
            r"src\a.ts",
            "src/a.ts",
        ] {
            assert_eq!(write(other), one, "{other}");
        }
        assert_ne!(write(r"D:\Users\kim\가계부 앱\src\a.ts"), one);
        let patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** End Patch";
        assert_eq!(
            of("apply_patch", json!({ "command": patch })),
            of(
                "fileChange",
                json!({ "changes": { r"c:\Users\kim\가계부 앱\src\a.ts": { "type": "update" } } })
            ),
        );
    }

    #[test]
    fn another_call_has_another_key() {
        for (a, b) in [
            (json!({"command": "touch a"}), json!({"command": "touch b"})),
            (
                json!({"command": "touch a"}),
                json!({"command": "touch  a"}),
            ),
        ] {
            assert!(!same(("Bash", a), ("Bash", b)));
        }
        assert!(!same(
            ("Edit", json!({"file_path": "/a", "old_string": "x"})),
            (
                "Edit",
                json!({"file_path": "/a", "old_string": "x", "replace_all": true})
            ),
        ));
        assert!(!same(
            ("WebSearch", json!({"query": "a"})),
            ("WebFetch", json!({"query": "a"})),
        ));
    }
}
