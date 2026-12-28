//! The person's terminal commands beside the commands of agents (docs/extension.md section 4.8,
//! AT10): a change belongs to the command that made it, whoever typed it.
use crate::support::*;
use lemonade_host::{
    journal::{Journal, JournalEvent, Shared, call_method},
    session::{DrivenSession, Fact},
};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::TempDir;

fn git(root: &Path, args: &[&str]) {
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

fn real_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// A driven Claude Code session in the main folder that began a minute ago, at `t`, and what the
/// person typed in terminals since. The records come first and the files after them, with the times
/// a test gives them, so that no scan runs before its test asks for it.
struct Rig {
    _host: TempDir,
    _repo: TempDir,
    root: PathBuf,
    shared: Shared,
    ws: String,
    t: i64,
    agent: i64,
    /// How far the clock of a test stands before the host's, for what takes minutes.
    behind: Cell<i64>,
}

const FILES: [&str; 3] = ["src/a.js", "src/b.js", "src/c.js"];
/// It names no file of the project.
const GENERATE: &str = "npm run generate";
const WATCH: &str = "npm run dev";

impl Rig {
    fn new() -> Self {
        let host = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let root = canon(repo.path()).join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        for name in FILES {
            fs::write(root.join(name), "one\n").unwrap();
        }
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial"]);
        let mut journal = Journal::memory().unwrap();
        let ws = journal.open_workspace(root.to_str().unwrap()).unwrap().id;
        // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
        let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
        let mut rig = Self {
            shared: Shared::with_journal(host.path(), journal),
            _host: host,
            _repo: repo,
            root,
            ws,
            t,
            agent: 0,
            behind: Cell::new(0),
        };
        rig.agent = rig.session(
            &rig.root,
            "claude-code",
            "5b0c7a1e-3f2d-4e8a-9c61-0d4e5f6a7b8c",
        );
        rig
    }

    /// A worktree of the repository beside the main folder.
    fn worktree(&self) -> PathBuf {
        let other = self.root.parent().unwrap().join("side");
        let path = other.to_str().unwrap();
        git(&self.root, &["worktree", "add", "-q", "-b", "side", path]);
        other
    }

    /// A driven session in `cwd` with one prompt.
    fn session(&self, cwd: &Path, actor: &str, id: &str) -> i64 {
        let new = DrivenSession {
            cwd,
            actor,
            agent_session: Some(id),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at: self.t,
        };
        let session = self.shared.with(|j| j.driven_create(&new)).unwrap();
        let text = "Format the sources".to_owned();
        self.facts(session, 10, Fact::Prompt { id: None, text });
        session
    }

    fn facts(&self, session: i64, at: i64, fact: Fact) {
        self.shared
            .with(|j| j.driven_facts(session, self.t + at, &[fact]))
            .unwrap();
    }

    /// The agent ran `command` from `start` until `end` (milliseconds after `t`); without an end it
    /// still runs.
    fn agent_ran(&self, session: i64, command: &str, start: i64, end: Option<i64>) {
        let call = format!("call-{start}");
        let begun = Fact::Command {
            call: call.clone(),
            command: command.to_owned(),
            shell: None,
            subagent: None,
        };
        self.facts(session, start, begun);
        if let Some(end) = end {
            let ended = Fact::CommandEnd {
                call,
                exit: Some(0),
                failed: false,
                output: String::new(),
                duration: None,
                declined: false,
            };
            self.facts(session, end, ended);
        }
    }

    /// The person ran `command` in a terminal in `cwd`, as VS Code told its start and end.
    fn typed(&self, cwd: &Path, command: &str, start: i64, end: i64) {
        let payload = json!({
            "root": cwd, "cwd": cwd, "command": command, "confidence": "high", "exitCode": 0,
            "startedAt": self.t + start, "endedAt": self.t + end, "output": "", "terminal": "zsh",
        });
        let record = json!({ "source": "terminal", "payload": payload });
        let stored = call_method(&self.shared, "journal.record", &record, self.t + end).unwrap();
        assert_eq!(stored["stored"], 1);
    }

    /// VS Code told that the person started `command` in the terminal `zsh` in `cwd`.
    fn began(&self, cwd: &Path, command: &str, start: i64) {
        self.began_in("zsh", cwd, command, start);
    }

    fn began_in(&self, terminal: &str, cwd: &Path, command: &str, start: i64) {
        let payload = json!({
            "root": cwd, "cwd": cwd, "command": command, "startedAt": self.t + start,
            "terminal": terminal,
        });
        let record = json!({ "source": "terminalStart", "payload": payload });
        let before = self.events().len();
        let stored = call_method(&self.shared, "journal.record", &record, self.t + start).unwrap();
        assert_eq!(stored["stored"], 0);
        assert_eq!(self.events().len(), before);
    }

    /// The origins of the versions of `path`, oldest first.
    fn origins(&self, path: &str) -> Vec<String> {
        self.shared
            .with(|j| {
                let c = j.db_for_tests();
                let mut stmt = c
                    .prepare("SELECT origin FROM versions WHERE path=?1 ORDER BY id")
                    .unwrap();
                let rows = stmt.query_map([path], |r| r.get(0)).unwrap();
                Ok(rows.map(Result::unwrap).collect())
            })
            .unwrap()
    }

    /// Writes a file with the file time `at`.
    fn written(&self, tree: &Path, name: &str, at: i64) {
        fs::write(tree.join(name), format!("two at {at}\n")).unwrap();
        let file = fs::File::options()
            .write(true)
            .open(tree.join(name))
            .unwrap();
        let at = self.t + at + self.behind.get();
        file.set_modified(UNIX_EPOCH + Duration::from_millis(at as u64))
            .unwrap();
    }

    /// Runs every queued scan now.
    fn scan(&self) -> usize {
        let now = real_now() - self.behind.get();
        self.shared.with(|j| Ok(j.scan_pending_now(now))).unwrap()
    }

    fn scans_waiting(&self) -> usize {
        self.shared.with(|j| Ok(j.scans_waiting())).unwrap()
    }

    fn events(&self) -> Vec<JournalEvent> {
        self.shared
            .with(|j| j.since(&self.ws, 0, 1000, real_now()))
            .unwrap()
            .events
    }

    /// Who made each edit of `path`, with which command, and the tree its edit names.
    fn told(&self, path: &str) -> Vec<(String, String, Value)> {
        let events = self.events();
        let edits = events
            .iter()
            .filter(|e| e.kind == "edit" && e.files == [path]);
        edits
            .map(|edit| {
                let via = events
                    .iter()
                    .find(|e| Some(e.id) == edit.detail["via"].as_i64())
                    .unwrap();
                assert_eq!(edit.actor, via.actor);
                assert_eq!(edit.session, via.session);
                assert_eq!(edit.detail["tree"], via.detail["tree"]);
                let command = via.detail["command"].as_str().unwrap().to_owned();
                (edit.actor.clone(), command, edit.detail["tree"].clone())
            })
            .collect()
    }
}

fn of(actor: &str, command: &str) -> Vec<(String, String, Value)> {
    vec![(actor.to_owned(), command.to_owned(), Value::Null)]
}

#[test]
fn a_change_of_a_command_typed_after_the_agents_is_the_persons() {
    // The scan of the agent's command, which had ended 0.3 s before, comes first.
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.agent_ran(rig.agent, "npm test", 1000, Some(2000));
    rig.typed(&root, GENERATE, 2300, 2500);
    rig.written(&root, "src/a.js", 2400);
    // Before VS Code told the start, which it does a moment late.
    rig.written(&root, "src/b.js", 2280);
    // Neither command ran any more: it is of the one that ended last.
    rig.written(&root, "src/c.js", 3000);
    assert_eq!(rig.scan(), 3);
    for path in FILES {
        assert_eq!(rig.told(path), of("person", GENERATE), "{path}");
    }
    assert_eq!(rig.scan(), 0);
}

#[test]
fn a_change_of_a_typed_command_is_told_when_its_scan_is_long_past() {
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.typed(&root, GENERATE, 2300, 2500);
    assert_eq!(rig.scan(), 0);
    rig.agent_ran(rig.agent, "npm test", 1000, Some(2000));
    rig.written(&root, "src/a.js", 2400);
    // Only the scan of the agent's command is due.
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/a.js"), of("person", GENERATE));
}

#[test]
fn a_typed_command_that_names_the_file_changed_it_while_the_agents_ran() {
    let rig = Rig::new();
    let root = rig.root.clone();
    let sed = "sed -i s/one/two/ src/a.js";
    let quick = "sed -i s/one/two/ src/b.js";
    rig.agent_ran(rig.agent, "npm test", 1000, None);
    rig.typed(&root, sed, 2000, 2200);
    // It was over before VS Code told that it had started.
    rig.typed(&root, quick, 3030, 3040);
    rig.written(&root, "src/a.js", 2100);
    rig.written(&root, "src/b.js", 3005);
    rig.written(&root, "src/c.js", 2100);
    assert_eq!(rig.scan(), 3);
    assert_eq!(rig.told("src/a.js"), of("person", sed));
    assert_eq!(rig.told("src/b.js"), of("person", quick));
    // Nothing names this one: it is of the session whose scan finds it.
    assert_eq!(rig.told("src/c.js"), of("claude-code", "npm test"));
}

#[test]
fn a_watcher_of_the_person_does_not_take_what_the_agents_command_writes() {
    for watcher_first in [false, true] {
        let rig = Rig::new();
        let root = rig.root.clone();
        let agent = || rig.agent_ran(rig.agent, "node gen.js", 5000, Some(5500));
        if !watcher_first {
            agent();
        }
        // It ran from before the agent's command until after it.
        rig.typed(&root, WATCH, 1000, 9000);
        if watcher_first {
            agent();
        }
        rig.written(&root, "src/a.js", 5300);
        // Of the watcher alone.
        rig.written(&root, "src/b.js", 8500);
        assert_eq!(rig.scan(), 2, "{watcher_first}");
        let agents = of("claude-code", "node gen.js");
        assert_eq!(rig.told("src/a.js"), agents, "{watcher_first}");
        assert_eq!(rig.told("src/b.js"), of("person", WATCH), "{watcher_first}");
        assert_eq!(rig.scan(), 0);
    }
}

#[test]
fn the_scan_of_a_watcher_leaves_the_change_to_an_agents_command_that_still_runs() {
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.agent_ran(rig.agent, "node gen.js", 5000, None);
    // The scan at the start of the agent's command found nothing yet.
    assert_eq!(rig.scan(), 0);
    rig.typed(&root, WATCH, 1000, 9000);
    rig.written(&root, "src/a.js", 5300);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/a.js"), of("claude-code", "node gen.js"));
}

#[test]
fn of_two_commands_the_person_typed_the_one_that_began_last_changed_the_file() {
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.typed(&root, WATCH, 1000, 9000);
    rig.typed(&root, GENERATE, 5000, 5500);
    rig.written(&root, "src/a.js", 5300);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/a.js"), of("person", GENERATE));
}

#[test]
fn an_agents_command_inside_a_long_one_of_the_person_keeps_what_it_wrote() {
    // `npm run format` runs for 10 s, and began while no agent was at work.
    let format = "npm run format";
    let agents = "node gen.js src/a.js";
    for typed_first in [false, true] {
        let rig = Rig::new();
        let root = rig.root.clone();
        let agent = || rig.agent_ran(rig.agent, agents, 4000, Some(6000));
        if !typed_first {
            agent();
        }
        rig.typed(&root, format, 1000, 11_000);
        if typed_first {
            agent();
        }
        // The agent's command names it.
        rig.written(&root, "src/a.js", 5000);
        // Both ran, and neither names it.
        rig.written(&root, "src/b.js", 5500);
        // Only that of the person ran, 1 s after the agent's had ended.
        rig.written(&root, "src/c.js", 7000);
        assert_eq!(rig.scan(), 3, "{typed_first}");
        let theirs = of("claude-code", agents);
        assert_eq!(rig.told("src/a.js"), theirs, "{typed_first}");
        assert_eq!(rig.told("src/b.js"), theirs, "{typed_first}");
        assert_eq!(rig.told("src/c.js"), of("person", format), "{typed_first}");
        assert_eq!(rig.scan(), 0);
    }
}

#[test]
fn an_agent_started_in_a_terminal_is_no_command_that_changes_files_for_the_person() {
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.agent_ran(rig.agent, "node gen.js &", 1000, Some(2000));
    for (n, line) in [
        "claude --resume 5b0c7a1e",
        "cd src && NODE_ENV=x codex",
        "npm test",
    ]
    .into_iter()
    .enumerate()
    {
        rig.typed(&root, line, 2010 + n as i64, 9000 + n as i64);
    }
    rig.written(&root, "src/a.js", 2005);
    assert_eq!(rig.scan(), 1);
    // `npm test` runs; the agents that were started before it count for nobody.
    rig.written(&root, "src/b.js", 8500);
    rig.typed(&root, "claude", 9100, 30_000);
    rig.written(&root, "src/c.js", 25_000);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/b.js"), of("person", "npm test"));
    assert!(rig.told("src/c.js").is_empty());
}

#[test]
fn a_command_typed_in_another_tree_takes_nothing_of_this_one_and_keeps_its_own() {
    let rig = Rig::new();
    let root = rig.root.clone();
    let side = rig.worktree();
    let codex = rig.session(&side, "codex", "0199a1b2-1111-7222-8333-444455556666");
    // The person's session begins in the main folder and goes over both trees.
    rig.typed(&root, "ls", 100, 110);
    rig.agent_ran(rig.agent, "node gen.js &", 1000, Some(2000));
    rig.agent_ran(codex, "npm test", 1000, Some(2000));
    rig.typed(&side, GENERATE, 2300, 2500);
    rig.written(&root, "src/a.js", 2400);
    rig.written(&side, "src/a.js", 2400);
    assert_eq!(rig.scan(), 2);
    let sessions: Vec<String> = rig
        .shared
        .with(|j| j.since(&rig.ws, 0, 1000, real_now()))
        .unwrap()
        .sessions
        .iter()
        .map(|s| s.actor.clone())
        .collect();
    assert_eq!(sessions.iter().filter(|a| *a == "person").count(), 1);
    let mut told = rig.told("src/a.js");
    told.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(told.len(), 2, "{told:?}");
    assert_eq!(told[0], of("claude-code", "node gen.js &")[0]);
    assert_eq!(
        (told[1].0.as_str(), told[1].1.as_str()),
        ("person", GENERATE)
    );
    let tree = told[1].2.as_str().unwrap();
    assert!(tree.ends_with("side"), "{tree}");
    // A command typed in the session's own tree names none.
    let ls = rig
        .events()
        .into_iter()
        .find(|e| e.detail["command"] == "ls");
    assert_eq!(ls.unwrap().detail["tree"], Value::Null);
}

#[test]
fn a_look_leaves_out_what_a_command_typed_in_its_tree_wrote() {
    let rig = Rig::new();
    let root = rig.root.clone();
    let side = rig.worktree();
    rig.typed(&root, "ls", 100, 110);
    rig.typed(&side, GENERATE, 2300, 2500);
    rig.written(&side, "src/a.js", 2400);
    rig.written(&side, "src/b.js", 1200);
    // A turn begins in the other tree before the scan of the typed command.
    let codex = rig.session(&side, "codex", "0199a1b2-1111-7222-8333-444455556666");
    let text = "Go on".to_owned();
    rig.facts(codex, 9000, Fact::Prompt { id: None, text });
    assert_eq!(rig.scan(), 1);
    let told = rig.told("src/a.js");
    assert_eq!(
        (told[0].0.as_str(), told[0].1.as_str()),
        ("person", GENERATE)
    );
    // Nobody's: it changed outside LEMON's view, before that command.
    assert!(rig.told("src/b.js").is_empty());
}

// --- A command that still runs: VS Code told its start ---------------------------------------------

#[test]
fn what_a_typed_command_that_runs_writes_waits_for_its_end() {
    let rig = Rig::new();
    let root = rig.root.clone();
    let format = "npm run format";
    rig.agent_ran(rig.agent, "npm test", 1000, Some(2000));
    rig.began(&root, format, 2300);
    rig.written(&root, "src/a.js", 2400);
    // The scan of the agent's command comes while the person's runs.
    assert_eq!(rig.scan(), 0);
    assert!(rig.told("src/a.js").is_empty());
    rig.typed(&root, format, 2300, 12_000);
    rig.written(&root, "src/b.js", 11_000);
    assert_eq!(rig.scan(), 2);
    assert_eq!(rig.told("src/a.js"), of("person", format));
    assert_eq!(rig.told("src/b.js"), of("person", format));
    let commands = rig.events().into_iter().filter(|e| e.kind == "command");
    assert_eq!(commands.filter(|e| e.actor == "person").count(), 1);
}

#[test]
fn a_watcher_that_runs_does_not_hold_back_what_the_agents_command_wrote() {
    let rig = Rig::new();
    let root = rig.root.clone();
    let side = rig.worktree();
    rig.began(&root, WATCH, 1000);
    rig.began_in("bash", &side, GENERATE, 5550);
    rig.agent_ran(rig.agent, "node gen.js", 5000, Some(5500));
    rig.written(&root, "src/a.js", 5300);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/a.js"), of("claude-code", "node gen.js"));
    // One it names waits, also while the agent's command runs.
    let sed = "sed -i s/one/two/ src/b.js";
    rig.began_in("fish", &root, sed, 6500);
    rig.agent_ran(rig.agent, "npm test", 6000, Some(7000));
    rig.written(&root, "src/b.js", 6550);
    rig.written(&root, "src/c.js", 6560);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/c.js"), of("claude-code", "npm test"));
    let end = json!({ "source": "terminal", "payload": {
        "root": root, "cwd": root, "command": sed, "confidence": "high", "exitCode": 0,
        "startedAt": rig.t + 6500, "endedAt": rig.t + 6600, "output": "", "terminal": "fish",
    }});
    call_method(&rig.shared, "journal.record", &end, rig.t + 6600).unwrap();
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/b.js"), of("person", sed));
}

#[test]
fn a_start_without_an_end_counts_for_ten_minutes() {
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.behind.set(0);
    rig.agent_ran(rig.agent, "npm test", 1000, Some(2000));
    rig.began(&root, GENERATE, 2300);
    rig.written(&root, "src/a.js", 2400);
    assert_eq!(rig.scan(), 0);
    assert_eq!((rig.scans_waiting(), rig.origins("src/a.js").len()), (0, 0));
    // Nine minutes after the start the change still waits, and no scan looks for it.
    rig.behind.set(-(9 * 60_000 - 60_000));
    rig.written(&root, "src/a.js", 2400);
    assert_eq!(rig.scan(), 0);
    assert!(rig.origins("src/a.js").is_empty());
    // After ten the scan that left it runs again: a change of no command anybody knows.
    rig.behind.set(-(11 * 60_000));
    rig.written(&root, "src/a.js", 2400);
    assert_eq!(rig.scan(), 0);
    assert!(rig.told("src/a.js").is_empty());
    assert_eq!(rig.origins("src/a.js"), ["baseline", "outside"]);
    // It takes no change of a time after those ten minutes.
    let late = 11 * 60_000;
    rig.agent_ran(rig.agent, "npm test", late, Some(late + 500));
    rig.written(&root, "src/b.js", late + 900);
    rig.behind.set(-(12 * 60_000));
    rig.written(&root, "src/b.js", late + 900);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/b.js"), of("claude-code", "npm test"));
}

#[test]
fn an_agents_own_command_in_a_terminal_is_the_agents_from_its_start() {
    // Cursor runs its commands in terminals of VS Code, which the window tells like the person's.
    let rig = Rig::new();
    let root = rig.root.clone();
    let sed = "sed -i s/one/two/ src/a.js";
    rig.began(&root, sed, 1040);
    rig.agent_ran(rig.agent, sed, 1000, Some(2000));
    rig.written(&root, "src/a.js", 1100);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/a.js"), of("claude-code", sed));
    // The end tells that it is the agent's: a change that waited for it is looked for again.
    rig.agent_ran(rig.agent, "npm test", 3000, Some(4000));
    rig.began(&root, GENERATE, 4100);
    rig.written(&root, "src/b.js", 4200);
    assert_eq!(rig.scan(), 0);
    rig.agent_ran(rig.agent, GENERATE, 4100, Some(4300));
    let end = json!({ "source": "terminal", "payload": {
        "root": root, "cwd": root, "command": GENERATE, "confidence": "high", "exitCode": 0,
        "startedAt": rig.t + 4100, "endedAt": rig.t + 4300, "output": "", "terminal": "zsh",
    }});
    let stored = call_method(&rig.shared, "journal.record", &end, rig.t + 4300).unwrap();
    assert_eq!(stored["stored"], 0);
    assert_eq!(rig.scans_waiting(), 3);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/b.js"), of("claude-code", GENERATE));
}

#[test]
fn an_agent_started_in_a_terminal_holds_no_change_back() {
    let rig = Rig::new();
    let root = rig.root.clone();
    rig.began(&root, "claude", 500);
    rig.agent_ran(rig.agent, "node gen.js &", 1000, Some(2000));
    rig.written(&root, "src/a.js", 2400);
    assert_eq!(rig.scan(), 1);
    assert_eq!(rig.told("src/a.js"), of("claude-code", "node gen.js &"));
}

#[test]
fn a_start_is_refused_like_the_record_of_its_end() {
    let rig = Rig::new();
    let root = rig.root.clone();
    let told = |change: &dyn Fn(&mut Value)| {
        let mut payload = json!({
            "root": root, "cwd": root, "command": GENERATE, "startedAt": rig.t, "terminal": "zsh",
        });
        change(&mut payload);
        let record = json!({ "source": "terminalStart", "payload": payload });
        call_method(&rig.shared, "journal.record", &record, rig.t).map_err(|e| e.kind)
    };
    assert!(told(&|_| ()).is_ok());
    let refused = Err(lemonade_host::api::ErrorKind::Invalid);
    assert_eq!(told(&|p| p["cwd"] = json!("/")), refused);
    assert_eq!(told(&|p| p["cwd"] = json!("src")), refused);
    assert_eq!(told(&|p| p["startedAt"] = json!(-1)), refused);
    assert_eq!(told(&|p| p["endedAt"] = json!(5)), refused);
}
