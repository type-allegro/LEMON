//! What a request asks, in a few words (docs/desktop.md section 7.13): `Install left-pad?`. The card
//! has the command or the files below it, so the question names the deed and leaves the rest out. It
//! is LEMON's reading of the request. The records keep the engine's title with the whole command
//! (docs/extension.md section 8.1).
use super::{Approval, rules};
use crate::{
    coded::{Coded, counted},
    journal::checked,
    risk::{bare, positionals, shell},
};
use serde_json::json;

/// The longest command that stands in the question as it is.
const SHORT: usize = 48;
/// The most programs that the question names of a longer one.
const NAMED: usize = 3;

/// Programs whose first word says what they do.
const WITH_VERBS: &[&str] = &[
    "bun", "bundle", "cargo", "docker", "gh", "git", "go", "kubectl", "npm", "npx", "pip", "pip3",
    "pnpm", "poetry", "sudo", "uv", "yarn",
];
/// What a script does beside its work, and the words of the shell itself.
const ASIDE: &[&str] = &[
    ":", "[", "[[", "break", "case", "cd", "continue", "done", "echo", "esac", "exit", "export",
    "false", "fi", "for", "local", "printf", "pwd", "read", "return", "set", "sleep", "test",
    "true", "unset", "wait", "}",
];
/// Programs that only shorten or change what the one before them prints.
const FILTERS: &[&str] = &[
    "awk", "cat", "cut", "grep", "head", "jq", "rg", "sed", "sort", "tail", "tee", "tr", "uniq",
    "wc",
];

/// The question of a request for a tool.
pub(crate) fn asked(approval: &Approval) -> Coded {
    let args = &approval.title.args;
    let text = |key: &str| args[key].as_str().unwrap_or("").to_owned();
    let name = || {
        let path = text("path");
        path.rsplit(['/', '\\']).next().unwrap_or(&path).to_owned()
    };
    match approval.title.code.as_str() {
        "approval.title.run" => command(approval.detail["command"].as_str().unwrap_or("")),
        "approval.title.edit" => {
            let name = name();
            crate::coded!(
                "ask.title.edit",
                json!({ "name": name }),
                format!("Edit {name}?")
            )
        }
        "approval.title.write" => {
            let name = name();
            crate::coded!(
                "ask.title.create",
                json!({ "name": name }),
                format!("Create {name}?")
            )
        }
        "approval.title.files" => {
            let count = args["count"].as_i64().unwrap_or(0);
            crate::coded!(
                "ask.title.files",
                json!({ "count": count }),
                format!("Edit {}?", counted(count, "file", "files"))
            )
        }
        "approval.title.changes" => {
            crate::coded!("ask.title.changes", json!({}), "Edit files?")
        }
        "approval.title.network" => connect(&text("host")),
        "approval.title.networkAny" => {
            crate::coded!("ask.title.network", json!({}), "Allow network access?")
        }
        "approval.title.permissions" => {
            crate::coded!(
                "ask.title.permissions",
                json!({}),
                "Allow extra permissions?"
            )
        }
        "approval.title.use" => tool(&text("tool"), approval),
        _ => approval.title.clone(),
    }
}

fn connect(host: &str) -> Coded {
    crate::coded!(
        "ask.title.connect",
        json!({ "host": host }),
        format!("Connect to {host}?")
    )
}

fn tool(tool: &str, approval: &Approval) -> Coded {
    let of_server = tool
        .strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"));
    if let Some((server, tool)) = of_server {
        return crate::coded!(
            "ask.title.useOf",
            json!({ "tool": tool, "server": server }),
            format!("Use {tool} of {server}?")
        );
    }
    let url = approval.detail["input"]["url"].as_str();
    let host = url
        .and_then(|url| url.split_once("://"))
        .and_then(|(_, rest)| rest.split(['/', '?', '#']).next())
        .filter(|host| !host.is_empty());
    match (tool, host) {
        ("WebFetch", Some(host)) => connect(host),
        ("WebSearch", _) => crate::coded!("ask.title.search", json!({}), "Search the web?"),
        _ => crate::coded!(
            "ask.title.use",
            json!({ "tool": tool }),
            format!("Use {tool}?")
        ),
    }
}

fn command(line: &str) -> Coded {
    if let Some(deed) = rules::command_words(line).and_then(|words| packages(&words)) {
        return deed;
    }
    let whole = inside(line.trim());
    let alone = unfiltered(whole);
    let short = checked(alone.as_deref().unwrap_or(whole));
    if !short.is_empty() && !short.contains('\n') && short.chars().count() <= SHORT {
        return run(short);
    }
    let programs = programs(line);
    match programs.len() {
        0 => crate::coded!("ask.title.command", json!({}), "Run a command?"),
        all if all > NAMED => {
            let (named, count) = (programs[..NAMED].join(", "), all - NAMED);
            crate::coded!(
                "ask.title.runMore",
                json!({ "programs": named, "count": count }),
                format!("Run {named} and {count} more?")
            )
        }
        _ => run(&programs.join(", ")),
    }
}

fn run(what: &str) -> Coded {
    crate::coded!(
        "ask.title.run",
        json!({ "command": what }),
        format!("Run {what}?")
    )
}

/// The command of a line in which all others only shorten what it prints.
fn unfiltered(line: &str) -> Option<String> {
    let parts = shell::split(line);
    let first = parts.first()?;
    let alone = parts.len() > 1
        && first.subs.is_empty()
        && parts.windows(2).all(|two| {
            let words = shell::words(&two[1].text).words;
            let name = words.first().map(|word| shell::command_name(word));
            two[0].piped && name.is_some_and(|name| FILTERS.contains(&name.as_str()))
        });
    alone.then(|| first.text.trim().to_owned())
}

/// A command without the `cd <folder> &&` before it.
fn inside(line: &str) -> &str {
    line.strip_prefix("cd ")
        .and_then(|rest| rest.split_once("&&"))
        .filter(|(folder, _)| !folder.contains(['\n', ';', '|']))
        .map_or(line, |(_, rest)| rest.trim_start())
}

/// The line without the texts in PowerShell's `@' … '@` and `@" … "@`, which are no commands. Only for
/// the question: `sh` reads these signs another way, so nothing that decides may leave them out.
fn without_texts(line: &str) -> String {
    let mut kept = Vec::new();
    let mut lines = line.lines();
    while let Some(one) = lines.next() {
        kept.push(one);
        let end = match one.trim_end() {
            open if open.ends_with("@'") => "'@",
            open if open.ends_with("@\"") => "\"@",
            _ => continue,
        };
        let mut rest = lines.clone();
        if let Some(close) = rest.find(|text| text.starts_with(end)) {
            kept.push(close);
            lines = rest;
        }
    }
    kept.join("\n")
}

/// The programs that a command starts, in its order: `git status`, `node`, `rm`.
fn programs(line: &str) -> Vec<String> {
    let mut all: Vec<String> = Vec::new();
    let mut other = None;
    let mut fed = false;
    for part in shell::split(&without_texts(line)) {
        let filters = std::mem::replace(&mut fed, part.piped);
        let given = shell::words(&part.text).words;
        let (words, _) = bare(&given);
        let Some(word) = words.first() else {
            continue;
        };
        let (name, shown) = (shell::command_name(word), shell::shown_name(word));
        // Whose rights a program gets is the first thing to know of it.
        let rights = given.iter().any(|word| word == "sudo" || word == "doas");
        if ASIDE.contains(&name.as_str()) || filters && FILTERS.contains(&name.as_str()) {
            other.get_or_insert_with(|| shown.to_owned());
            continue;
        }
        let verb = words.get(1).filter(|word| {
            WITH_VERBS.contains(&name.as_str())
                && word.starts_with(|c: char| c.is_ascii_lowercase())
                && word
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-:".contains(c))
        });
        let mut label = match rights {
            true => format!("sudo {shown}"),
            false => shown.to_owned(),
        };
        if let Some(verb) = verb {
            label = format!("{label} {verb}");
        }
        if !all.iter().any(|one| one.eq_ignore_ascii_case(&label)) {
            all.push(label);
        }
    }
    if all.is_empty() {
        all.extend(other);
    }
    all
}

enum Deed {
    Install,
    Remove,
    Update,
}

/// The question of a package manager that installs, removes or updates packages, and does nothing
/// else.
fn packages(words: &[String]) -> Option<Coded> {
    let manager = shell::command_name(words.first()?);
    let mut args = &words[1..];
    let mut manager = manager.as_str();
    if matches!(manager, "python" | "python3" | "py")
        && args.len() > 2
        && args[0] == "-m"
        && args[1] == "pip"
    {
        (manager, args) = ("pip", &args[2..]);
    }
    if manager == "uv" && args.first().is_some_and(|word| word == "pip") {
        (manager, args) = ("pip", &args[1..]);
    }
    // The options with a value of their own, which is no name of a package.
    let valued: Vec<&str> = [
        "--branch",
        "--cache",
        "--config",
        "--constraint",
        "--cwd",
        "--dir",
        "--directory",
        "--editable",
        "--extra",
        "--extra-index-url",
        "--features",
        "--filter",
        "--git",
        "--group",
        "--index-url",
        "--manifest-path",
        "--package",
        "--path",
        "--prefix",
        "--project",
        "--python",
        "--registry",
        "--rename",
        "--requirement",
        "--rev",
        "--tag",
        "--target",
        "--workspace",
        "-C",
        "-F",
        "-G",
        "-Z",
        "-c",
        "-e",
        "-i",
        "-p",
        "-r",
        "-t",
        "-w",
    ]
    .into_iter()
    // pnpm's `-w` is a flag: the root of the workspace.
    .filter(|option| manager != "pnpm" || *option != "-w")
    .collect();
    let given = positionals(args, &valued);
    let verb = given.first().map_or("", String::as_str);
    let deed = match (manager, verb) {
        ("npm" | "pnpm" | "yarn" | "bun", "install" | "i" | "add" | "ci")
        | ("pip" | "pip3" | "poetry" | "bundle" | "gem" | "cargo", "install")
        | ("cargo" | "poetry" | "uv" | "bundle", "add")
        | ("go", "get") => Deed::Install,
        ("npm" | "pnpm" | "yarn" | "bun", "remove" | "rm" | "uninstall" | "un")
        | ("pip" | "pip3" | "gem" | "cargo", "uninstall")
        | ("cargo" | "poetry" | "uv" | "bundle", "remove") => Deed::Remove,
        ("npm" | "pnpm" | "yarn" | "bun", "update" | "up" | "upgrade")
        | ("cargo" | "poetry" | "bundle" | "gem", "update") => Deed::Update,
        _ => return None,
    };
    let names: Vec<Option<&str>> = given[1..].iter().map(|name| name_of(name)).collect();
    let count = names.len() as i64;
    let those = counted(count, "package", "packages");
    Some(match (deed, names.as_slice()) {
        (Deed::Install, []) => {
            crate::coded!("ask.title.installAll", json!({}), "Install the packages?")
        }
        (Deed::Install, [Some(name)]) => crate::coded!(
            "ask.title.install",
            json!({ "name": name }),
            format!("Install {name}?")
        ),
        (Deed::Install, [Some(name), Some(other)]) => crate::coded!(
            "ask.title.installTwo",
            json!({ "name": name, "other": other }),
            format!("Install {name} and {other}?")
        ),
        (Deed::Install, _) => crate::coded!(
            "ask.title.installCount",
            json!({ "count": count }),
            format!("Install {those}?")
        ),
        (Deed::Remove, []) => return None,
        (Deed::Remove, [Some(name)]) => crate::coded!(
            "ask.title.remove",
            json!({ "name": name }),
            format!("Remove {name}?")
        ),
        (Deed::Remove, _) => crate::coded!(
            "ask.title.removeCount",
            json!({ "count": count }),
            format!("Remove {those}?")
        ),
        (Deed::Update, []) => {
            crate::coded!("ask.title.updateAll", json!({}), "Update the packages?")
        }
        (Deed::Update, [Some(name)]) => crate::coded!(
            "ask.title.update",
            json!({ "name": name }),
            format!("Update {name}?")
        ),
        (Deed::Update, _) => crate::coded!(
            "ask.title.updateCount",
            json!({ "count": count }),
            format!("Update {those}?")
        ),
    })
}

/// The name of a package without its version: `left-pad@1`, `@types/node@20`, `django>=4`. A path
/// or an address is no name.
fn name_of(given: &str) -> Option<&str> {
    if given.starts_with(['.', '/', '~']) || given.contains("://") || given.contains('\\') {
        return None;
    }
    let version = given
        .char_indices()
        .skip(1)
        .find(|(_, c)| "@=<>!~[; ".contains(*c));
    Some(version.map_or(given, |(at, _)| &given[..at]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_asked_about_in_a_few_words() {
        for (line, question) in [
            ("npm install date-fns@4", "Install date-fns?"),
            ("cd app && npm i -D @types/node@20", "Install @types/node?"),
            ("npm install a b@1", "Install a and b?"),
            ("pnpm add -w a b c", "Install 3 packages?"),
            ("npm ci", "Install the packages?"),
            ("npm install --prefix web", "Install the packages?"),
            ("npm install ./local", "Install 1 package?"),
            ("python3 -m pip install 'django>=4'", "Install django?"),
            ("pip install -r requirements.txt", "Install the packages?"),
            ("uv add httpx", "Install httpx?"),
            ("cargo add serde --features derive", "Install serde?"),
            ("npm uninstall date-fns", "Remove date-fns?"),
            ("cargo update", "Update the packages?"),
            ("yarn upgrade a b", "Update 2 packages?"),
            // Whatever else the line does belongs to the question.
            ("npm install x && rm y", "Run npm install x && rm y?"),
            ("npm test", "Run npm test?"),
            (
                "cd /home/someone/work && npm test 2>&1 | tail -40",
                "Run npm test?",
            ),
            (
                "npm test 2>&1 | grep -E \"^ℹ (pass|fail)\"",
                "Run npm test?",
            ),
            ("cat a | grep b && cat c", "Run cat a | grep b && cat c?"),
            ("ls $(pwd) | sort", "Run ls $(pwd) | sort?"),
            ("git push --force", "Run git push --force?"),
            (
                "git status --short && git log --oneline | head -5 && find . -type f | head -50 && ls -la",
                "Run git status, git log, find and 1 more?",
            ),
            (
                "mkdir -p /tmp/a/very/long/path/to/some/check && cat > /tmp/a/check.mjs <<'EOF'\nimport { rm } from 'x';\nrm('y');\nEOF\nnode /tmp/a/check.mjs",
                "Run mkdir, cat, node?",
            ),
            (
                "F=/tmp/a/very/long/path/to/some/file.json && rm -f $F && node src/cli.mjs add --file $F; echo done",
                "Run rm, node?",
            ),
            (
                "for f in src/one.mjs src/two.mjs src/three.mjs; do sudo chown me \"$f\"; done; timeout 60 npm test",
                "Run sudo chown, npm test?",
            ),
            (
                "echo one two three four five six seven eight nine ten",
                "Run echo?",
            ),
            // PowerShell: its own letters, and no program out of a text.
            (
                "Set-Content -LiteralPath 'greet.js' -Encoding utf8 -Value @'\nimport { a } from 'b';\n// don't\nexport const c = 1;\n'@\nset-content -LiteralPath \"d.js\" -Value @\"\nimport e;\n\"@; & 'C:\\Program Files\\nodejs\\Node.EXE' --test",
                "Run Set-Content, Node?",
            ),
            (
                "Get-ChildItem -Force | Select-Object Mode, Name; rg --files -g package.json",
                "Run Get-ChildItem, Select-Object, rg?",
            ),
            ("", "Run a command?"),
        ] {
            assert_eq!(command(line).text, question, "{line}");
        }
    }
}
