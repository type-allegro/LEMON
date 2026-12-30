//! `git.push` (docs/desktop.md section 9.1): the branch that is checked out goes to the branch it follows,
//! or under its own name to the only remote or to the one the person chose. It is never forced.
use super::{
    Place,
    read::{Checkout, Config, Target, target},
    record,
    run::{Done, Git, limit},
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
    journal::{Shared, internal},
    risk::shell,
};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

/// How long a remote may take to answer.
pub const LIMIT: Duration = Duration::from_secs(60);

/// What git and ssh say when a remote does not let somebody in, or does not take what was sent.
pub const DENIED: &[&str] = &[
    "[remote rejected]",
    "Authentication failed",
    "Permission denied",
    "Permission to ",
    "could not read Username",
    "could not read Password",
    "terminal prompts disabled",
    "Host key verification failed",
    "Repository not found",
    "repository not found",
    "returned error: 401",
    "returned error: 403",
];

/// Pushes the branch, to `remote` where the person chose one, and tells it as the person's.
pub fn push(journal: &Shared, place: &Place, remote: Option<&str>) -> ApiResult<Value> {
    let git = Git::at(&place.root);
    let checkout = Checkout::of(place)?;
    let config = Config::of(&git)?;
    let to = target(&git, &config, &checkout, remote)?
        .map_err(|nowhere| refuse(ErrorKind::Conflict, nowhere.why))?;
    let branch = checkout.branch.unwrap_or_default();
    let refs = format!("refs/heads/{branch}:refs/heads/{}", to.branch);
    let mut args = vec!["push", "--porcelain"];
    if !to.follows {
        args.push("--set-upstream");
    }
    args.extend(["--", &to.remote, &refs]);
    let mut sends = Git::at(&place.root);
    if let Some(ssh) = ssh(&config) {
        sends = sends.with("GIT_SSH_COMMAND", ssh);
    }
    let began = record::now();
    let done = sends.act(&args, None, limit(LIMIT))?;
    if !done.is_ok() {
        return Err(failed(&to, &done));
    }
    let commits = sent(&git, &to, &done)?;
    record::push(journal, place, (&to.remote, &to.branch), began);
    Ok(json!({ "remote": to.remote, "branch": to.branch, "commits": commits }))
}

/// The line of git about the branch: its sign, and what happened to it.
fn line_of(done: &Done, to: &Target) -> Option<(char, String)> {
    let text = String::from_utf8_lossy(&done.stdout).into_owned();
    let end = format!(":refs/heads/{}", to.branch);
    text.lines().find_map(|line| {
        let (sign, rest) = (line.chars().next()?, line.get(1..)?);
        let (names, happened) = rest.strip_prefix('\t')?.split_once('\t')?;
        names.ends_with(&end).then(|| (sign, happened.to_owned()))
    })
}

/// How many commits went to the remote.
fn sent(git: &Git<'_>, to: &Target, done: &Done) -> ApiResult<u32> {
    match line_of(done, to) {
        // `1a2b3c4..5d6e7f8`
        Some((' ', range)) => {
            let range = range.split_whitespace().next().unwrap_or_default();
            let out = git.must(&["rev-list", "--count", range, "--"], None)?;
            out.line().parse().map_err(internal)
        }
        Some(('=', _)) => Ok(0),
        _ => Ok(to.ahead),
    }
}

/// The command of git for ssh, which must not wait for a word in a terminal: the one of the person, with
/// the option that says so. `None` for a program whose options nobody knows.
pub fn ssh(config: &Config) -> Option<String> {
    let env = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
    let line = env("GIT_SSH_COMMAND").or_else(|| config.get("core.sshcommand").map(str::to_owned));
    let command = match line {
        Some(line) => line,
        None => match env("GIT_SSH") {
            Some(program) => format!("'{}'", program.replace('\'', "'\\''")),
            None => "ssh".to_owned(),
        },
    };
    let option = quiet(&command)?;
    Some(format!("{command} {option}"))
}

fn quiet(command: &str) -> Option<&'static str> {
    // The shell of git takes a stroke of Windows for its own sign.
    let words = shell::words(&command.replace('\\', "/")).words;
    let program = Path::new(words.first()?).file_stem()?.to_str()?;
    match program.to_ascii_lowercase().as_str() {
        "ssh" => Some("-o BatchMode=yes"),
        "plink" | "tortoiseplink" => Some("-batch"),
        _ => None,
    }
}

fn failed(to: &Target, done: &Done) -> ApiError {
    if done.is_late {
        return refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.pushLate",
                json!({}),
                "The push did not end within 60 seconds, so LEMON stopped it."
            ),
        );
    }
    let happened = line_of(done, to).map(|(_, happened)| happened);
    let is = |words: &str| happened.as_ref().is_some_and(|said| said.contains(words));
    if is("(fetch first)") || is("(non-fast-forward)") {
        let (remote, branch) = (&to.remote, &to.branch);
        return refuse(
            ErrorKind::Conflict,
            coded!(
                "git.refused.remoteAhead",
                json!({ "remote": remote, "branch": branch }),
                format!(
                    "The branch {branch} of {remote} has commits that this folder does not have."
                )
            ),
        );
    }
    let lines = done.last_lines();
    let errors = String::from_utf8_lossy(&done.stderr);
    let is_denied = |words: &&str| errors.contains(*words) || is(words);
    let said = if DENIED.iter().any(is_denied) {
        coded!(
            "git.refused.remoteDenied",
            json!({ "remote": to.remote, "lines": lines }),
            format!("{} did not accept the push:\n{lines}", to.remote)
        )
    } else {
        coded!(
            "git.refused.pushFailed",
            json!({ "lines": lines }),
            format!("git could not push:\n{lines}")
        )
    };
    refuse(ErrorKind::Conflict, said)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_asks_nothing_and_an_unknown_program_gets_no_option_it_may_not_know() {
        for (command, option) in [
            ("ssh", Some("-o BatchMode=yes")),
            (
                "ssh -i ~/.ssh/work -o IdentitiesOnly=yes",
                Some("-o BatchMode=yes"),
            ),
            ("'/opt/my tools/ssh' -v", Some("-o BatchMode=yes")),
            (
                r#""C:\Windows\System32\OpenSSH\ssh.exe""#,
                Some("-o BatchMode=yes"),
            ),
            (
                r#""C:/Program Files/PuTTY/plink.exe" -agent"#,
                Some("-batch"),
            ),
            ("/home/me/bin/through-the-gate", None),
            ("", None),
        ] {
            assert_eq!(quiet(command), option, "{command}");
        }
    }
}
