//! Which conversation a server of the app works for (docs/desktop.md section 8.6).
//!
//! The app's agents start this server in every conversation, and only a called one may have its
//! tools. In Claude Code the file `calls/live/<pid>-<start>.json` says which called conversation the
//! agent's process is in; `Live` looks after it.
use super::{link::Proc, process};
use crate::app::callfile;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

/// How often a server looks.
pub const EVERY: Duration = Duration::from_millis(250);
/// Looks without a called conversation after which the agent's process is read again.
const AGAIN: u32 = 20;

/// Whether `root` is the data folder of the app. The engine's servers serve every conversation, the
/// app's only called ones. The call files tell the two apart without a host, and before the first
/// call the file the window writes at each start does (section 5.6): `hello` answers the same in
/// both, and only while a host runs.
pub fn of_the_app(root: &Path) -> bool {
    root.join("calls").is_dir() || root.join("app.json").is_file()
}

/// What a look found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Look {
    Same,
    /// The process went from one called conversation to another: its tools stay.
    Moved,
    /// The tools go on or off.
    Switched,
}

pub struct Live {
    root: PathBuf,
    agent: Option<Proc>,
    /// The file as the last look found it.
    seen: Option<(Option<SystemTime>, u64)>,
    on: bool,
    looks: u32,
}

impl Live {
    pub fn new(root: PathBuf) -> Self {
        Self::of(root, own_agent())
    }

    fn of(root: PathBuf, agent: Option<Proc>) -> Self {
        Self {
            root,
            agent,
            seen: None,
            on: false,
            looks: 0,
        }
    }

    /// The ID of the called conversation the agent's process is in now.
    pub fn conversation(&self) -> Option<String> {
        let live = callfile::live(&self.root, self.agent?)?;
        (live.agent == "claude-code").then_some(live.conversation)
    }

    /// One look: one `stat` as long as nothing changed.
    pub fn look(&mut self) -> Look {
        let Some(agent) = self.agent else {
            return Look::Same;
        };
        // The name is the one of section 5.3. `callfile` reads the file, which costs more.
        let file = format!("{}-{}.json", agent.pid, agent.start);
        let seen = fs::symlink_metadata(self.root.join("calls").join("live").join(file))
            .ok()
            .map(|meta| (meta.modified().ok(), meta.len()));
        if seen == self.seen {
            self.rename(seen.is_some());
            return Look::Same;
        }
        let was = self.on;
        self.on = self.conversation().is_some();
        // A file that names no called conversation yet is read again at the next look.
        self.seen = seen.filter(|_| self.on);
        match (was, self.on) {
            (true, true) => Look::Moved,
            (false, false) => Look::Same,
            _ => Look::Switched,
        }
    }

    /// Linux tells the start of a process by the clock, which can be set while the agent runs. The
    /// hooks then name the process by another start than the one this server read at first.
    fn rename(&mut self, found: bool) {
        self.looks = if found { 0 } else { self.looks + 1 };
        if self.looks == AGAIN {
            self.looks = 0;
            self.agent = own_agent().or(self.agent);
        }
    }

    /// Says for the hook of the call whether the tools are there.
    pub fn set_ready(&self) {
        if let Some(agent) = self.agent {
            let _ = callfile::set_ready(&self.root, agent, self.on);
        }
    }

    /// The server ends, and its tools with it.
    pub fn end(&mut self) {
        if std::mem::take(&mut self.on) {
            self.set_ready();
        }
    }
}

fn own_agent() -> Option<Proc> {
    process::agent_chain(process::own()).first().copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::callfile::{CallFile, VERSION, clear_live, is_ready, set_live, write};

    fn call(root: &Path, agent: &str, conversation: &str) {
        write(
            root,
            &CallFile {
                v: VERSION,
                agent: agent.to_owned(),
                conversation: conversation.to_owned(),
                cwd: "/work".to_owned(),
                transcript: None,
                config: None,
                process: None,
                called: 1,
                times: 1,
                by: callfile::By::Hook,
                joined: None,
            },
        )
        .unwrap();
    }

    #[test]
    fn the_tools_follow_the_process_through_call_clear_and_the_next_call() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        let agent = Proc { pid: 41, start: 42 };
        let mut live = Live::of(root.clone(), Some(agent));
        assert_eq!((live.look(), live.look()), (Look::Same, Look::Same));
        assert!(!root.exists(), "looking makes no folder");

        call(&root, "claude-code", "a");
        assert_eq!(live.look(), Look::Same, "called, and not in this process");
        set_live(&root, agent, "claude-code", "a").unwrap();
        assert_eq!((live.look(), live.look()), (Look::Switched, Look::Same));
        assert_eq!((live.on, live.conversation()), (true, Some("a".to_owned())));
        live.set_ready();
        assert!(is_ready(&root, agent));

        // `/clear` ends the conversation, and the new one did not call.
        clear_live(&root, agent);
        assert_eq!((live.look(), live.on), (Look::Switched, false));
        assert_eq!(live.conversation(), None);

        call(&root, "claude-code", "longer-b");
        set_live(&root, agent, "claude-code", "longer-b").unwrap();
        assert_eq!(live.look(), Look::Switched);
        // Straight from one called conversation to another, between two looks.
        clear_live(&root, agent);
        set_live(&root, agent, "claude-code", "a").unwrap();
        assert_eq!((live.look(), live.on), (Look::Moved, true));
        assert!(!is_ready(&root, agent), "said again after each move");
        live.set_ready();
        live.end();
        assert!(!is_ready(&root, agent));
    }

    #[test]
    fn a_file_that_comes_before_its_call_file_counts_as_soon_as_that_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        let agent = Proc { pid: 41, start: 42 };
        let mut live = Live::of(root.clone(), Some(agent));
        set_live(&root, agent, "claude-code", "a").unwrap();
        assert_eq!((live.look(), live.on), (Look::Same, false));
        call(&root, "claude-code", "a");
        assert_eq!((live.look(), live.on), (Look::Switched, true));
    }

    #[test]
    fn a_data_folder_is_the_apps_once_the_window_ran_or_a_conversation_called() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        assert!(!of_the_app(&root));
        fs::create_dir(&root).unwrap();
        assert!(!of_the_app(&root));
        fs::write(root.join("app.json"), "{}").unwrap();
        assert!(of_the_app(&root));
        let other = dir.path().join("other");
        call(&other, "codex", "c");
        assert!(of_the_app(&other));
    }
}
