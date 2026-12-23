//! The `lemon` command (docs/extension.md section 21.1).
//!
//! `<root>/bin/lemon[.exe]` is the host binary under another name. `main.rs` hands the process to
//! [`main`] when the binary is called `lemon`; `lemon --as-host …` acts as `lemon-host` again,
//! which is how this command starts `serve` and `client` children.
//!
//! Exit codes: 0 success, 1 a refusal (one sentence on stderr, or `{ "error": … }` on stdout
//! with `--json`), 2 bad arguments, 3 the folder is still being read (`flow`), 4 something could
//! not be compared (`events --check`), 5 no host could be started.
// This file is a `#[path]` module of `main.rs`, so its children are named by path: `cli/args.rs`
// is the `lemon-host` parser, not ours.
#[path = "lemon/args.rs"]
mod args;
#[path = "lemon/commands.rs"]
mod commands;
#[path = "lemon/conn.rs"]
mod conn;
#[path = "lemon/cursor.rs"]
mod cursor;
#[path = "lemon/help.rs"]
mod help;
#[path = "lemon/text.rs"]
mod text;

use args::{Parsed, Spec, asks_help};
use conn::Link;
use std::{
    ffi::{OsStr, OsString},
    io::{self, Write},
    path::{Path, PathBuf},
};

pub use conn::AS_HOST;

/// A refusal: the sentence and the exit code. Code 0 with no sentence is a closed pipe.
#[derive(Debug)]
pub struct Fail {
    pub sentence: String,
    pub code: i32,
}

impl Fail {
    pub fn new(sentence: impl Into<String>, code: i32) -> Fail {
        Fail {
            sentence: sentence.into(),
            code,
        }
    }

    /// A mistake in the arguments.
    pub fn usage(sentence: impl Into<String>) -> Fail {
        Fail::new(sentence, 2)
    }

    fn closed() -> Fail {
        Fail::new("", 0)
    }
}

pub type Done<T = ()> = Result<T, Fail>;

/// Whether the executable is called `lemon`.
pub fn invoked_as_lemon(exe: &OsStr) -> bool {
    Path::new(exe)
        .file_stem()
        .and_then(OsStr::to_str)
        .is_some_and(|stem| stem.eq_ignore_ascii_case("lemon"))
}

const HELP: &str = "Usage: lemon <command> [options]

  status [--json]
  sessions [export <session>] [--workspace <dir>] [--host <name>] [--json]
  events [--workspace <dir>] [--after <seq>] [--follow] [--host <name>] [--json] [--check]
  log --kind <message|command|tool|step|prompt|edit> --summary <text> [--tool <name>] [--session <id>]
      [--detail <json>] [--file <path>]...
  step --kind <kind> --text <text> [--tool <name>] [--session <id>]
  note --key <key> --value <value> [--why <reason>] [--paths <path>,<path>...]
  why <path>:<line> [--json]
  decisions [--json]
  flow [<path>] [--level folder|module|file] [--wait <seconds>] [--json]
  cursor-stream [--workspace <dir>]
  otlp-env [--json]

lemon <command> --help (or -h) explains a command, with an example.
Every command takes --root <folder> (else LEMON_ROOT, else the folder whose bin holds this
command, else the default folder).";

/// Runs the command and returns the exit code of the process.
pub fn main(args: Vec<OsString>) -> i32 {
    let args: Vec<String> = match args.into_iter().map(OsString::into_string).collect() {
        Ok(args) => args,
        Err(_) => {
            eprintln!("An argument is not text.");
            return 2;
        }
    };
    let json = args.iter().any(|arg| arg == "--json");
    match run(&args) {
        Ok(()) => 0,
        Err(fail) => {
            // A command that has said everything itself ends with its code alone.
            if !fail.sentence.is_empty() {
                if json {
                    let line = serde_json::json!({ "error": fail.sentence });
                    let _ = writeln!(io::stdout(), "{line}");
                } else {
                    eprintln!("{}", fail.sentence);
                }
            }
            fail.code
        }
    }
}

fn run(args: &[String]) -> Done {
    let Some(command) = args.first() else {
        return Err(Fail::usage(
            "Give a command: status, sessions, events, log, step, note, why, decisions, flow, \
             cursor-stream or otlp-env.",
        ));
    };
    let rest = &args[1..];
    match command.as_str() {
        "--help" | "-h" | "help" => out(HELP),
        "--version" => out(&format!("lemon {}", env!("CARGO_PKG_VERSION"))),
        name => {
            let Some(command) = COMMANDS.iter().find(|command| command.name == name) else {
                return Err(Fail::usage("Unknown command. Run lemon --help."));
            };
            if asks_help(rest, command.spec) {
                let export = name == "sessions" && rest.iter().any(|word| word == "export");
                return out(if export {
                    help::SESSIONS_EXPORT
                } else {
                    command.help
                });
            }
            (command.run)(rest)
        }
    }
}

/// A command: what it takes, what `--help` says of it and what runs it.
struct Command {
    name: &'static str,
    spec: &'static Spec,
    help: &'static str,
    run: fn(&[String]) -> Done,
}

const COMMANDS: &[Command] = &[
    Command {
        name: "status",
        spec: &commands::STATUS,
        help: help::STATUS,
        run: commands::status,
    },
    Command {
        name: "sessions",
        spec: &commands::SESSIONS,
        help: help::SESSIONS,
        run: commands::sessions,
    },
    Command {
        name: "events",
        spec: &commands::EVENTS,
        help: help::EVENTS,
        run: commands::events,
    },
    Command {
        name: "log",
        spec: &commands::LOG,
        help: help::LOG,
        run: commands::log,
    },
    Command {
        name: "step",
        spec: &commands::STEP,
        help: help::STEP,
        run: commands::step,
    },
    Command {
        name: "note",
        spec: &commands::NOTE,
        help: help::NOTE,
        run: commands::note,
    },
    Command {
        name: "why",
        spec: &commands::WHY,
        help: help::WHY,
        run: commands::why,
    },
    Command {
        name: "decisions",
        spec: &commands::DECISIONS,
        help: help::DECISIONS,
        run: commands::decisions,
    },
    Command {
        name: "flow",
        spec: &commands::FLOW,
        help: help::FLOW,
        run: commands::flow,
    },
    Command {
        name: "cursor-stream",
        spec: &cursor::SPEC,
        help: help::CURSOR_STREAM,
        run: cursor::stream,
    },
    Command {
        name: "otlp-env",
        spec: &commands::OTLP_ENV,
        help: help::OTLP_ENV,
        run: commands::otlp_env,
    },
];

/// One line on stdout. A closed pipe ends the command quietly.
pub fn out(line: &str) -> Done {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{line}")
        .and_then(|()| stdout.flush())
        .map_err(|_| Fail::closed())
}

/// The folder of the LEMON data: `--root`, else `LEMON_ROOT`, else the folder whose `bin` holds
/// this command, else the default of the platform (docs/extension.md sections 2.2 and 21.1).
fn root_of(given: Option<&str>) -> Done<PathBuf> {
    let root = match given {
        Some(path) => PathBuf::from(path),
        None => match std::env::var_os("LEMON_ROOT").filter(|value| !value.is_empty()) {
            Some(path) => PathBuf::from(path),
            None => std::env::current_exe()
                .ok()
                .and_then(|exe| root_above(&exe))
                .or_else(default_root)
                .ok_or_else(|| {
                    Fail::usage("LEMON could not find its data folder. Give one with --root.")
                })?,
        },
    };
    if !root.is_absolute() || root.parent().is_none() {
        return Err(Fail::usage("Give --root as an absolute folder path."));
    }
    Ok(root)
}

/// `<root>` when `exe` is `<root>/bin/lemon` as the extension installs it, beside `lemon-host`
/// (section 2.2). A `lemon` somewhere else, as in `/usr/local/bin`, names no root.
fn root_above(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent()?;
    let host = if cfg!(windows) {
        "lemon-host.exe"
    } else {
        "lemon-host"
    };
    let named = bin.file_name()?.to_str()?;
    let is_bin = named == "bin" || (cfg!(windows) && named.eq_ignore_ascii_case("bin"));
    if !is_bin || !bin.join(host).is_file() {
        return None;
    }
    let root = text::plain(bin.parent()?);
    root.parent().is_some().then_some(root)
}

fn default_root() -> Option<PathBuf> {
    let var = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    if cfg!(windows) {
        return Some(var("LOCALAPPDATA")?.join("lemon-vscode"));
    }
    if cfg!(target_os = "macos") {
        return Some(var("HOME")?.join("Library/Application Support/lemon-vscode"));
    }
    let data =
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|home| home.join(".local/share")))?;
    Some(data.join("lemon-vscode"))
}

/// The folder a command works on: `--workspace`, else the current folder, as an absolute path.
/// With `--host` it is a folder of that host, so a path that is absolute on Windows or on Unix stays
/// as it is written, whatever this computer runs.
fn folder_of(given: Option<&str>, on_paired_host: bool) -> Done<PathBuf> {
    let cwd = std::env::current_dir()
        .map_err(|_| Fail::new("LEMON could not read the current folder.", 1))?;
    let path = match given {
        Some(path) if !path.is_empty() => {
            let absolute = on_paired_host && text::absolute_on_a_host(path);
            let path = PathBuf::from(path);
            if absolute || path.is_absolute() {
                path
            } else {
                cwd.join(path)
            }
        }
        _ => cwd,
    };
    Ok(text::plain(&path))
}

/// The ID of the deepest workspace that holds a folder, in a paired host's `journal.workspaces`.
fn workspace_of(answer: &serde_json::Value, folder: &str) -> Option<String> {
    let wanted = text::key(folder);
    answer["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|ws| Some((ws["id"].as_str()?, ws["root"].as_str()?)))
        .filter(|(_, root)| {
            let root = text::key(root);
            wanted == root || wanted.starts_with(&format!("{root}/"))
        })
        .max_by_key(|(_, root)| root.len())
        .map(|(id, _)| id.to_owned())
}

/// What a command works with: the connection, the folder and the output mode.
pub struct Ctx {
    pub link: Link,
    pub json: bool,
    pub folder: PathBuf,
    workspace: Option<String>,
}

impl Ctx {
    pub fn new(parsed: &Parsed) -> Done<Ctx> {
        let root = root_of(parsed.value("--root"))?;
        let host = parsed.value("--host").map(str::to_owned);
        if host.as_deref().is_some_and(str::is_empty) {
            return Err(Fail::usage("Option --host needs a value."));
        }
        let folder = folder_of(parsed.value("--workspace"), host.is_some())?;
        Ok(Ctx {
            link: Link::new(root, host)?,
            json: parsed.has("--json"),
            folder,
            workspace: None,
        })
    }

    /// The ID of the workspace of the folder: the host opens it when it is a local one, and finds
    /// it among its workspaces when it is a paired one.
    pub fn workspace(&mut self) -> Done<String> {
        if let Some(id) = &self.workspace {
            return Ok(id.clone());
        }
        let folder = self.folder.to_string_lossy().into_owned();
        let id = if self.link.is_remote() {
            let all = self
                .link
                .call("journal.workspaces", &serde_json::json!({}))?;
            workspace_of(&all, &folder)
                .ok_or_else(|| Fail::new("That folder is not a workspace of that host.", 1))?
        } else {
            let opened = self
                .link
                .call("journal.open", &serde_json::json!({ "root": folder }))?;
            opened["id"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| Fail::new("The LEMON host did not answer.", 1))?
        };
        self.workspace = Some(id.clone());
        Ok(id)
    }

    /// The answer as JSON on one line, or `plain` as text.
    pub fn show(&self, value: &serde_json::Value, plain: impl FnOnce() -> String) -> Done {
        if self.json {
            out(&value.to_string())
        } else {
            out(&plain())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_is_the_host_binary_called_lemon() {
        for name in ["lemon", "lemon.exe", "/r/bin/lemon", "Lemon.EXE"] {
            assert!(invoked_as_lemon(OsStr::new(name)), "{name}");
        }
        for name in ["lemon-host", "lemon-host.exe", "/r/bin/lemons", "host"] {
            assert!(!invoked_as_lemon(OsStr::new(name)), "{name}");
        }
    }

    #[test]
    fn the_root_must_be_an_absolute_folder() {
        let absolute = std::env::temp_dir();
        assert_eq!(root_of(Some(absolute.to_str().unwrap())).unwrap(), absolute);
        for bad in ["relative/folder", ""] {
            let fail = root_of(Some(bad)).unwrap_err();
            assert_eq!(fail.code, 2, "{bad}");
        }
    }

    #[test]
    fn the_root_of_an_installed_command_is_the_folder_above_its_bin() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("data");
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join("lemon");
        // Without lemon-host beside it, a bin folder is any bin folder.
        assert_eq!(root_above(&exe), None);
        for name in ["lemon-host", "lemon-host.exe"] {
            std::fs::write(bin.join(name), "").unwrap();
        }
        assert_eq!(root_above(&exe), Some(root.clone()));
        let other = temp.path().join("tools");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("lemon-host"), "").unwrap();
        assert_eq!(root_above(&other.join("lemon")), None);
    }

    #[test]
    fn every_command_explains_the_options_it_takes_with_an_example_that_parses() {
        for command in COMMANDS {
            let (name, help) = (command.name, command.help);
            assert!(help.starts_with(&format!("Usage: lemon {name}")), "{name}");
            let spec = command.spec;
            let taken: Vec<&str> = [spec.values, spec.repeated, spec.switches]
                .concat()
                .into_iter()
                // Accepted by the parser and refused by the host, or without effect there.
                .filter(|option| {
                    *option != "--host" || !["log", "step", "note", "otlp-env"].contains(&name)
                })
                .collect();
            for option in &taken {
                assert!(help.contains(&format!(" {option}")), "{name} {option}");
            }
            // Nothing is explained that the command does not take.
            for line in help.lines().filter(|line| line.starts_with("  --")) {
                let option = line.split_whitespace().next().unwrap();
                assert!(taken.contains(&option), "{name} explains {option}");
            }
            let example = help
                .lines()
                .find_map(|line| line.strip_prefix("Example: "))
                .unwrap_or_else(|| panic!("{name} has no example"));
            let ran = example.rsplit("| ").next().unwrap();
            let words = words_of(ran);
            assert_eq!(&words[..2], ["lemon", name], "{example}");
            args::parse(&words[2..], spec).unwrap_or_else(|why| panic!("{example}: {why}"));
            assert!(
                HELP.contains(&format!("  {name}")),
                "{name} is not in lemon --help"
            );
        }
        assert!(help::SESSIONS_EXPORT.contains("\nExample: lemon sessions export "));
        // The step kinds are the host's own.
        let words: Vec<&str> = help::STEP
            .split(|c: char| !c.is_ascii_lowercase())
            .collect();
        for kind in lemon_host::steps::KINDS {
            assert!(words.contains(&kind), "{kind}");
        }
    }

    /// The words of a command line with double quotes, as a shell splits it.
    fn words_of(line: &str) -> Vec<String> {
        let mut words = vec![String::new()];
        let mut quoted = false;
        for c in line.chars() {
            match c {
                '"' => quoted = !quoted,
                ' ' if !quoted => words.push(String::new()),
                c => words.last_mut().unwrap().push(c),
            }
        }
        words
    }

    #[test]
    fn no_code_of_the_command_is_hidden_from_the_compiler() {
        let hidden = concat!("allow(", "dead_code)");
        for source in [
            include_str!("lemon.rs"),
            include_str!("lemon/commands.rs"),
            include_str!("lemon/conn.rs"),
        ] {
            assert!(!source.contains(hidden));
        }
    }

    #[test]
    fn a_folder_of_a_paired_host_stays_as_that_host_writes_it() {
        for path in [
            r"C:\Users\A\repo",
            "C:/Users/A/repo",
            r"\\pc\share\repo",
            "/home/a/repo",
        ] {
            assert_eq!(
                folder_of(Some(path), true).unwrap(),
                PathBuf::from(path),
                "{path}"
            );
        }
        let cwd = std::env::current_dir().unwrap();
        assert_eq!(folder_of(Some("src"), true).unwrap(), cwd.join("src"));
        assert_eq!(folder_of(Some("src"), false).unwrap(), cwd.join("src"));
        assert_eq!(folder_of(None, true).unwrap(), text::plain(&cwd));
    }

    #[test]
    fn finds_a_folder_among_the_workspaces_of_a_paired_host() {
        let answer = serde_json::json!({ "workspaces": [
            { "id": "drive", "root": "C:\\Users\\A" },
            { "id": "repo", "root": "c:\\users\\a\\repo" },
            { "id": "unix", "root": "/home/a/Repo" },
        ]});
        for (folder, id) in [
            (r"C:\Users\A\repo", Some("repo")),
            ("c:/Users/a/Repo/src", Some("repo")),
            (r"C:\Users\A\repository", Some("drive")),
            ("/home/a/Repo/src", Some("unix")),
            ("/home/a/repo", None),
            (r"D:\Users\A\repo", None),
        ] {
            assert_eq!(workspace_of(&answer, folder).as_deref(), id, "{folder}");
        }
    }

    #[test]
    fn a_closed_pipe_is_a_quiet_success() {
        let closed = Fail::closed();
        assert_eq!((closed.code, closed.sentence.as_str()), (0, ""));
        assert_eq!(Fail::usage("x").code, 2);
    }
}
