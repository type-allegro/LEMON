//! The shell a command runs in. Unix has one for all: `sh`. On Windows a person's own command gets
//! `cmd.exe`, and one that an agent ran gets the shell it was written for, because `$HOME`, a quote
//! or `||` mean something else in each: Claude Code runs its commands in Git Bash and, where there
//! is none, in PowerShell, as Codex and Cursor do.
use crate::background;
use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Interpreter {
    /// The one of the system.
    #[default]
    System,
    Bash,
    PowerShell,
}

/// Stands in front of a line for PowerShell, as Codex does it: a program that writes into a pipe
/// would use the old code page.
pub const UTF8: &str = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); ";

impl Interpreter {
    /// The shell a tool of Claude Code runs its commands in: it has one tool for each.
    pub fn of_tool(name: &str) -> Option<Interpreter> {
        match name {
            "Bash" => Some(Interpreter::Bash),
            "PowerShell" => Some(Interpreter::PowerShell),
            _ => None,
        }
    }

    /// The shell of the agent `tool`.
    #[cfg(windows)]
    pub fn of(tool: &str) -> Interpreter {
        if tool == "claude-code" && windows::git_bash().is_some() {
            Interpreter::Bash
        } else {
            Interpreter::PowerShell
        }
    }

    #[cfg(not(windows))]
    pub fn of(_: &str) -> Interpreter {
        Interpreter::System
    }

    /// The process that runs `line`, or why this computer has none.
    #[cfg(not(windows))]
    pub fn command(self, line: &str) -> Result<Command, String> {
        let mut process = background::command("sh");
        process.arg("-c").arg(line);
        Ok(process)
    }

    /// The process that runs `line`, or why this computer has none.
    #[cfg(windows)]
    pub fn command(self, line: &str) -> Result<Command, String> {
        use std::os::windows::process::CommandExt;
        Ok(match self {
            Interpreter::System => {
                let mut process = background::command("cmd.exe");
                process.raw_arg("/D /S /C \"").raw_arg(line).raw_arg("\"");
                process
            }
            Interpreter::Bash => {
                let bash = windows::only_git(windows::git_bash())?;
                let mut process = background::command(bash);
                // With the space the line is always one word in quotes. Without quotes the runtime
                // of Git Bash puts names of files in the place of a `*`.
                process.arg("-c").arg(format!(" {line}"));
                process
            }
            Interpreter::PowerShell => {
                let mut process = background::command(windows::powershell());
                process.args(["-NoProfile", "-NonInteractive", "-Command"]);
                process.arg(format!("{UTF8}{line}"));
                process
            }
        })
    }
}

#[cfg(windows)]
mod windows {
    use std::{
        env,
        ffi::OsStr,
        path::{Path, PathBuf},
    };

    /// `name` in the folders of PATH, by its whole path: a bare name would first be looked for in the
    /// folder of the project.
    fn on_path(name: &str) -> Option<PathBuf> {
        let path = env::var_os("PATH")?;
        env::split_paths(&path)
            .filter(|folder| folder.is_absolute())
            .map(|folder| folder.join(name))
            .find(|file| file.is_file())
    }

    /// The `bash.exe` of Git for Windows, where Claude Code looks for it: the one a variable names,
    /// the one beside the `git` on PATH, the one of the usual folder. Never just any `bash` on PATH:
    /// the one in System32 starts Linux.
    pub fn git_bash() -> Option<PathBuf> {
        let named = env::var_os("CLAUDE_CODE_GIT_BASH_PATH").map(PathBuf::from);
        let beside = on_path("git.exe").and_then(|git| of_git(&git));
        let usual = env::var_os("ProgramFiles")
            .map(|folder| Path::new(&folder).join("Git").join("bin").join("bash.exe"));
        [named, beside, usual]
            .into_iter()
            .flatten()
            .find(|file| file.is_absolute() && file.is_file())
    }

    /// The bash that was found. There is no other one to take: a bare `bash.exe` is the one in
    /// System32.
    pub fn only_git(found: Option<PathBuf>) -> Result<PathBuf, String> {
        found.ok_or_else(|| "Git Bash was not found on this computer".to_owned())
    }

    /// Git's `bash.exe` for `<Git>/cmd/git.exe` or `<Git>/mingw64/bin/git.exe`.
    fn of_git(git: &Path) -> Option<PathBuf> {
        git.ancestors()
            .skip(2)
            .take(2)
            .map(|folder| folder.join("bin").join("bash.exe"))
            .find(|bash| bash.is_file())
    }

    /// PowerShell 7 when it is installed, else the one of Windows, as Codex chooses.
    pub fn powershell() -> PathBuf {
        on_path("pwsh.exe").unwrap_or_else(|| {
            let windows = env::var_os("SystemRoot");
            let windows = windows
                .as_deref()
                .unwrap_or_else(|| OsStr::new(r"C:\Windows"));
            Path::new(windows).join(r"System32\WindowsPowerShell\v1.0\powershell.exe")
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn without_git_bash_no_other_bash_is_started() {
            let why = only_git(None).unwrap_err();
            assert!(why.contains("Git Bash"), "{why}");
            let found = PathBuf::from(r"C:\Git\bin\bash.exe");
            assert_eq!(only_git(Some(found.clone())), Ok(found));
        }
    }
}
