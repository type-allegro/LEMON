//! Call files (docs/desktop.md section 5.3): the mark of a called conversation.
//!
//! `<root>/calls/<agent>/<conversation>.json` is written by the hook of a call. Every other hook
//! looks for it with one `stat` and ends when it is missing. `<root>/calls/live/<pid>-<start>.json`
//! names the called conversation an agent's process is in now, and the `.ready` beside it says that
//! the MCP server of that process has its tools switched on (section 8.6). The `.tools` beside a call
//! file says that the hook before a tool call has run in the conversation.
//!
//! `<root>/calls/joins.json` names the projects whose conversations join by themselves (section 5.2).
//! Only the host of a window writes it, and a hook that finds no call file reads it.
//!
//! Hooks, the MCP server and the host use these files, so nothing here needs a host or a journal.
use crate::{
    coderun::held::held,
    journal::{read_retrying, remove_retrying, rename_retrying},
    mcp::link::Proc,
    wire,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::SystemTime,
};

/// The version of the file.
pub const VERSION: u32 = 1;
/// The agents a conversation can be called from.
pub const AGENTS: [&str; 3] = ["claude-code", "codex", "cursor"];
const FOLDER: &str = "calls";
const LIVE: &str = "live";
const TOOLS: &str = "tools";
const JOINS: &str = "joins.json";
/// A call file is small. Something larger under its name is not one.
const LIMIT: u64 = 64 * 1024;
/// The file of the joins holds a name for each conversation that was removed.
const JOINS_LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallFile {
    pub v: u32,
    pub agent: String,
    /// The agent's own ID of the conversation.
    pub conversation: String,
    pub cwd: String,
    #[serde(default)]
    pub transcript: Option<String>,
    /// The settings folder the hook saw (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`).
    #[serde(default)]
    pub config: Option<String>,
    /// The agent's process.
    #[serde(default)]
    pub process: Option<Proc>,
    /// Unix milliseconds of the last call.
    pub called: i64,
    /// How often it was called, 0 for one that only joined.
    pub times: u32,
    /// What wrote the last call. A call of the hook shows the window that the agent runs it.
    #[serde(default)]
    pub by: By,
    /// Set as long as nobody called in it: its project joins (section 5.2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joined: Option<Joined>,
}

/// Whether the agent of a conversation that joined has had the text of section 5.4.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Joined {
    Untold,
    Told,
}

/// What wrote a call: the hook of the agent, or the command `lemonade open`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Hook,
    #[default]
    Command,
}

/// The conversation a process is in now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Live {
    pub v: u32,
    pub agent: String,
    pub conversation: String,
}

/// The projects whose conversations join.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Joins {
    pub v: u32,
    pub projects: Vec<Joining>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Joining {
    /// The engine's workspace.
    pub project: String,
    /// The conversations of it that the person removed, each as `<agent>/<conversation>`.
    pub left: Vec<String>,
}

/// Whether `text` can be the ID of a conversation and the name of a file: letters, digits, `-`,
/// `_` and `.`, 1 to 128 of them, no dot in front.
pub fn valid_conversation(text: &str) -> bool {
    (1..=128).contains(&text.len())
        && !text.starts_with('.')
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Where the call file of a conversation is, `None` for an unknown agent or an ID that cannot be a
/// file name.
pub fn path(root: &Path, agent: &str, conversation: &str) -> Option<PathBuf> {
    (AGENTS.contains(&agent) && valid_conversation(conversation)).then(|| {
        root.join(FOLDER)
            .join(agent)
            .join(format!("{conversation}.json"))
    })
}

/// Whether the conversation called LEMON, or joined: one `stat`.
pub fn is_called(root: &Path, agent: &str, conversation: &str) -> bool {
    path(root, agent, conversation)
        .is_some_and(|path| fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()))
}

/// Whether there is certainly no call file: a folder that cannot be read says nothing.
pub fn is_missing(root: &Path, agent: &str, conversation: &str) -> bool {
    path(root, agent, conversation).is_none_or(|path| {
        fs::symlink_metadata(path).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    })
}

/// When the folder of each agent's call files changed last: a file came, was replaced or went.
pub fn folder_times(root: &Path) -> [Option<SystemTime>; AGENTS.len()] {
    AGENTS.map(|agent| {
        fs::metadata(root.join(FOLDER).join(agent))
            .and_then(|meta| meta.modified())
            .ok()
    })
}

pub fn read(root: &Path, agent: &str, conversation: &str) -> Option<CallFile> {
    look(root, agent, conversation).ok()?
}

/// As `read`. A file that is there and that another program holds is an error.
fn look(root: &Path, agent: &str, conversation: &str) -> io::Result<Option<CallFile>> {
    let Some(path) = path(root, agent, conversation) else {
        return Ok(None);
    };
    Ok(parse(&path)?.filter(|call: &CallFile| {
        call.v == VERSION && call.agent == agent && call.conversation == conversation
    }))
}

/// Writes the call file whole: a reader sees the one before or this one.
pub fn write(root: &Path, call: &CallFile) -> Result<()> {
    let path = path(root, &call.agent, &call.conversation).context("Invalid conversation")?;
    put(root, &path, call)
}

/// Writes the call file of a conversation that joins, if it has none: of two hooks at the same moment
/// the other one can have been a call.
pub fn create(root: &Path, call: &CallFile) -> Result<()> {
    let path = path(root, &call.agent, &call.conversation).context("Invalid conversation")?;
    let folder = path.parent().context("Invalid path")?;
    prepare(root, folder)?;
    let mut file = tempfile::Builder::new().prefix(".").tempfile_in(folder)?;
    file.write_all(&serde_json::to_vec(call)?)?;
    match file.persist_noclobber(&path) {
        Err(failed) if !path.exists() => Err(failed.error.into()),
        _ => Ok(()),
    }
}

/// Forgets a call. The conversation counts as never called.
pub fn remove(root: &Path, agent: &str, conversation: &str) -> bool {
    path(root, agent, conversation).is_some_and(|path| {
        let _ = fs::remove_file(path.with_extension(TOOLS));
        fs::remove_file(path).is_ok()
    })
}

/// Whether a hook of LEMON runs before each tool call of a called conversation, so that a pause and a
/// stop hold there (docs/inside.md section 3). In Claude Code the hook says so when it runs: one that read
/// its settings before that hook was in them has none. Cursor has had it as long as the hook of the
/// call, and Codex has none (section 4.5).
pub fn holds(root: &Path, agent: &str, conversation: &str) -> bool {
    match agent {
        "claude-code" => {
            path(root, agent, conversation).is_some_and(|path| path.with_extension(TOOLS).is_file())
        }
        "cursor" => read(root, agent, conversation).is_some_and(|call| call.by == By::Hook),
        _ => false,
    }
}

/// Said by the hook before a tool call, of a conversation that called.
pub fn set_holds(root: &Path, agent: &str, conversation: &str) -> Result<()> {
    let path = path(root, agent, conversation).context("Invalid conversation")?;
    let said = path.with_extension(TOOLS);
    if said.is_file() {
        return Ok(());
    }
    put(root, &said, &VERSION)
}

/// Every call file that can be read, the last call first, and whether these are all: another program
/// can hold one.
pub fn all(root: &Path) -> (Vec<CallFile>, bool) {
    let mut whole = true;
    let mut calls = Vec::new();
    for agent in AGENTS {
        let Ok(entries) = fs::read_dir(root.join(FOLDER).join(agent)) else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let name = entry.file_name();
            let Some(name) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
                continue;
            };
            match look(root, agent, name) {
                Ok(call) => calls.extend(call),
                Err(error) => whole &= !held(&error),
            }
        }
    }
    calls.sort_by(|a, b| {
        b.called
            .cmp(&a.called)
            .then_with(|| a.conversation.cmp(&b.conversation))
    });
    (calls, whole)
}

/// The projects that join, `None` when none does: one look for a file that is not there.
pub fn joins(root: &Path) -> Option<Joins> {
    parse_up_to(&joins_path(root), JOINS_LIMIT)
        .ok()?
        .filter(|joins: &Joins| joins.v == VERSION)
}

/// Writes which projects join. Without one there is no file, so that every hook of a conversation
/// that is not followed ends as soon as before.
pub fn set_joins(root: &Path, projects: Vec<Joining>) -> Result<()> {
    let path = joins_path(root);
    if projects.is_empty() {
        return Ok(remove_retrying(&path)?);
    }
    let joins = Joins {
        v: VERSION,
        projects,
    };
    put(root, &path, &joins)
}

fn joins_path(root: &Path) -> PathBuf {
    root.join(FOLDER).join(JOINS)
}

fn live_path(root: &Path, process: Proc, ending: &str) -> PathBuf {
    root.join(FOLDER)
        .join(LIVE)
        .join(format!("{}-{}.{ending}", process.pid, process.start))
}

/// The called conversation the agent process `process` is in now.
pub fn live(root: &Path, process: Proc) -> Option<Live> {
    let live: Live = parse(&live_path(root, process, "json")).ok()??;
    (live.v == VERSION && is_called(root, &live.agent, &live.conversation)).then_some(live)
}

pub fn set_live(root: &Path, process: Proc, agent: &str, conversation: &str) -> Result<()> {
    ensure!(
        path(root, agent, conversation).is_some(),
        "Invalid conversation"
    );
    put(
        root,
        &live_path(root, process, "json"),
        &Live {
            v: VERSION,
            agent: agent.to_owned(),
            conversation: conversation.to_owned(),
        },
    )
}

/// The processes that are said to be in the conversation now. One that was killed is still among them.
pub fn processes(root: &Path, agent: &str, conversation: &str) -> Vec<Proc> {
    let Ok(files) = fs::read_dir(root.join(FOLDER).join(LIVE)) else {
        return Vec::new();
    };
    files
        .flatten()
        .filter_map(|file| {
            let name = file.file_name().into_string().ok()?;
            let (pid, start) = name.strip_suffix(".json")?.split_once('-')?;
            let process = Proc {
                pid: pid.parse().ok()?,
                start: start.parse().ok()?,
            };
            live(root, process)
                .is_some_and(|live| live.agent == agent && live.conversation == conversation)
                .then_some(process)
        })
        .collect()
}

/// The process left its called conversation, or it ended. While the file stays, what the next
/// conversation of the process reports goes to the one it left.
pub fn clear_live(root: &Path, process: Proc) {
    for ending in ["json", "ready"] {
        let _ = remove_retrying(&live_path(root, process, ending));
    }
}

/// Whether the MCP server of the process has its tools switched on.
pub fn is_ready(root: &Path, process: Proc) -> bool {
    live_path(root, process, "ready").is_file()
}

/// Said by the MCP server, for the hook of the call that waits for it (section 5.2).
pub fn set_ready(root: &Path, process: Proc, ready: bool) -> Result<()> {
    let path = live_path(root, process, "ready");
    if ready {
        return put(root, &path, &VERSION);
    }
    Ok(remove_retrying(&path)?)
}

/// `None` when there is no such file, or none that holds a `T`. An error when nobody knows.
fn parse<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    parse_up_to(path, LIMIT)
}

fn parse_up_to<T: DeserializeOwned>(path: &Path, limit: u64) -> io::Result<Option<T>> {
    let bytes = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= limit => read_retrying(path),
        Ok(_) => return Ok(None),
        Err(error) => Err(error),
    };
    match bytes {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn prepare(root: &Path, folder: &Path) -> Result<()> {
    // Only the first call finds no folders. An agent waits for the others, and on Windows the look at
    // where the root lies takes longer than writing the file.
    let folders = [root, &root.join(FOLDER), folder];
    if folders.iter().any(|folder| wire::own_dir(folder).is_err()) {
        for folder in folders {
            wire::private_dir(folder)?;
        }
    }
    Ok(())
}

/// Writes `value` under a name of its own, then renames it to `path`.
fn put(root: &Path, path: &Path, value: &impl Serialize) -> Result<()> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let folder = path.parent().context("Invalid path")?;
    prepare(root, folder)?;
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let temporary = folder.join(format!(".{}-{n}.tmp", std::process::id()));
    let written = (|| {
        let mut file = fs::File::options()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(&serde_json::to_vec(value)?)?;
        drop(file);
        rename_retrying(&temporary, path)?;
        Ok(())
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    use crate::journal::hold_for;

    fn call(conversation: &str, called: i64) -> CallFile {
        CallFile {
            v: VERSION,
            agent: "codex".to_owned(),
            conversation: conversation.to_owned(),
            cwd: "/work/a b".to_owned(),
            transcript: Some("/home/p/.codex/sessions/r.jsonl".to_owned()),
            config: None,
            process: Some(Proc { pid: 7, start: 8 }),
            called,
            times: 1,
            by: By::Hook,
            joined: None,
        }
    }

    #[test]
    fn a_call_file_marks_a_conversation_until_it_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("lemonade");
        assert!(!is_called(&root, "codex", "c-1"));
        assert!(!root.exists(), "looking makes no folder");
        write(&root, &call("c-1", 5)).unwrap();
        assert!(is_called(&root, "codex", "c-1"));
        assert!(!is_called(&root, "claude-code", "c-1"));
        assert_eq!(read(&root, "codex", "c-1"), Some(call("c-1", 5)));
        write(&root, &call("c-1", 9)).unwrap();
        write(&root, &call("c-2", 7)).unwrap();
        assert_eq!(all(&root), (vec![call("c-1", 9), call("c-2", 7)], true));
        assert!(remove(&root, "codex", "c-1"));
        assert!(!is_called(&root, "codex", "c-1"));
        let left: Vec<_> = fs::read_dir(root.join("calls/codex")).unwrap().collect();
        assert_eq!(left.len(), 1, "no temporary file stays");
    }

    #[test]
    fn a_conversation_that_joins_takes_no_call_away() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        let joined = CallFile {
            times: 0,
            joined: Some(Joined::Untold),
            ..call("c-1", 5)
        };
        create(root, &joined).unwrap();
        assert_eq!(read(root, "codex", "c-1"), Some(joined.clone()));
        write(root, &call("c-1", 6)).unwrap();
        create(root, &joined).unwrap();
        assert_eq!(read(root, "codex", "c-1"), Some(call("c-1", 6)));
        let left: Vec<_> = fs::read_dir(root.join("calls/codex")).unwrap().collect();
        assert_eq!(left.len(), 1, "no temporary file stays");
        assert!(
            create(
                root,
                &CallFile {
                    conversation: "../x".to_owned(),
                    ..joined
                }
            )
            .is_err()
        );
    }

    #[test]
    fn the_file_of_the_joins_is_there_only_when_a_project_joins() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        assert_eq!(joins(root), None);
        let project = |name: &str| Joining {
            project: name.to_owned(),
            left: vec!["codex/c-1".to_owned()],
        };
        set_joins(root, vec![project("a"), project("b")]).unwrap();
        assert_eq!(joins(root).unwrap().projects, [project("a"), project("b")]);
        assert_eq!(all(root), (vec![], true), "it is no call");
        fs::write(joins_path(root), r#"{"v":2,"projects":[]}"#).unwrap();
        assert_eq!(joins(root), None, "of a newer LEMON");
        set_joins(root, vec![]).unwrap();
        assert!(!joins_path(root).exists());
        set_joins(root, vec![]).unwrap();
    }

    #[test]
    fn a_name_that_leaves_the_folder_is_no_conversation() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["", ".", "..", "../x", "a/b", "a\\b", ".hidden", "a b", "é"] {
            assert_eq!(path(dir.path(), "codex", bad), None, "{bad}");
            assert!(write(dir.path(), &call(bad, 1)).is_err(), "{bad}");
        }
        assert_eq!(path(dir.path(), "codex", &"a".repeat(129)), None);
        assert_eq!(path(dir.path(), "live", "c-1"), None);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_file_that_is_damaged_or_of_another_version_is_no_call_to_read() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        write(root, &call("c-1", 1)).unwrap();
        let file = path(root, "codex", "c-1").unwrap();
        fs::write(&file, "{").unwrap();
        assert_eq!(read(root, "codex", "c-1"), None);
        assert_eq!(all(root), (vec![], true), "it says nothing later either");
        let newer = CallFile {
            v: 2,
            ..call("c-1", 1)
        };
        fs::write(&file, serde_json::to_vec(&newer).unwrap()).unwrap();
        assert_eq!(read(root, "codex", "c-1"), None);
    }

    #[test]
    fn a_call_file_without_what_wrote_it_is_one_of_the_command() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        write(root, &call("c-1", 1)).unwrap();
        let file = path(root, "codex", "c-1").unwrap();
        let mut value: serde_json::Value =
            serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(value["by"], "hook");
        value.as_object_mut().unwrap().remove("by");
        fs::write(&file, value.to_string()).unwrap();
        assert_eq!(read(root, "codex", "c-1").unwrap().by, By::Command);
    }

    #[test]
    fn a_pause_holds_where_a_hook_runs_before_each_tool_call() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        let called = |agent: &str, by| CallFile {
            agent: agent.to_owned(),
            by,
            ..call("c.1", 1)
        };
        for agent in AGENTS {
            write(root, &called(agent, By::Hook)).unwrap();
        }
        assert!(!holds(root, "claude-code", "c.1"), "it did not run yet");
        set_holds(root, "claude-code", "c.1").unwrap();
        assert!(holds(root, "claude-code", "c.1"));
        assert!(!holds(root, "claude-code", "c"));
        assert!(!holds(root, "codex", "c.1"));
        assert!(holds(root, "cursor", "c.1"));
        write(root, &called("cursor", By::Command)).unwrap();
        assert!(!holds(root, "cursor", "c.1"), "the command proves no hook");
        assert_eq!(all(root).0.len(), 3, "it is no call");
        assert!(remove(root, "claude-code", "c.1"));
        write(root, &called("claude-code", By::Hook)).unwrap();
        assert!(
            !holds(root, "claude-code", "c.1"),
            "forgotten with the call"
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_process_stays_in_its_conversation_while_another_program_holds_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        let process = Proc { pid: 41, start: 42 };
        write(root, &call("c-1", 1)).unwrap();
        set_live(root, process, "codex", "c-1").unwrap();
        let holder = hold_for(&live_path(root, process, "json"), 100);
        assert_eq!(live(root, process).unwrap().conversation, "c-1");
        holder.join().unwrap();
        let file = path(root, "codex", "c-1").unwrap();
        let holder = hold_for(&file, 100);
        assert_eq!(read(root, "codex", "c-1"), Some(call("c-1", 1)));
        holder.join().unwrap();
        // It leaves it all the same.
        let holder = hold_for(&live_path(root, process, "json"), 100);
        clear_live(root, process);
        assert!(!live_path(root, process, "json").exists());
        holder.join().unwrap();
        // One that stays held is a call that nobody read yet.
        let holder = hold_for(&file, 1500);
        assert_eq!(all(root), (vec![], false));
        holder.join().unwrap();
        assert_eq!(all(root), (vec![call("c-1", 1)], true));
    }

    /// Each of the three folders is looked at before every write, also once all of them are there.
    #[test]
    fn a_folder_that_is_not_private_gets_no_call() {
        for names in [&[][..], &[FOLDER], &[FOLDER, "codex"]] {
            let dir = tempfile::tempdir().unwrap();
            let root = &dir.path().join("lemonade");
            write(root, &call("c-1", 1)).unwrap();
            write(root, &call("c-1", 2)).unwrap();
            let folder = names
                .iter()
                .fold(root.clone(), |path, name| path.join(name));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
            }
            #[cfg(windows)]
            {
                let elsewhere = dir.path().join("elsewhere");
                fs::rename(&folder, &elsewhere).unwrap();
                let made = std::process::Command::new("cmd.exe")
                    .args(["/d", "/c", "mklink", "/J"])
                    .args([&folder, &elsewhere])
                    .output()
                    .unwrap();
                assert!(made.status.success(), "{made:?}");
            }
            assert!(write(root, &call("c-1", 3)).is_err(), "{names:?}");
            assert_eq!(
                read(root, "codex", "c-1"),
                Some(call("c-1", 2)),
                "{names:?}"
            );
        }
    }

    #[test]
    fn a_process_is_in_one_called_conversation_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let root = &dir.path().join("lemonade");
        let process = Proc { pid: 41, start: 42 };
        assert_eq!(live(root, process), None);
        write(root, &call("c-1", 1)).unwrap();
        set_live(root, process, "codex", "c-1").unwrap();
        assert_eq!(live(root, process).unwrap().conversation, "c-1");
        assert_eq!(live(root, Proc { pid: 41, start: 43 }), None);
        assert!(!is_ready(root, process));
        set_ready(root, process, true).unwrap();
        assert!(is_ready(root, process));
        set_ready(root, process, false).unwrap();
        set_ready(root, process, false).unwrap();
        assert!(!is_ready(root, process));
        remove(root, "codex", "c-1");
        assert_eq!(live(root, process), None, "a forgotten call is not live");
        clear_live(root, process);
        assert_eq!(all(root), (vec![], true));
    }
}
