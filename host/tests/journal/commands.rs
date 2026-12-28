//! Changes made by commands (docs/extension.md section 5.8): the scan after a command event of
//! an agent episode. Real git repositories in temporary folders, synthetic sessions.
use crate::support::*;
use lemonade_host::journal::{Journal, JournalEvent, Shared, ingest_spool};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};
use tempfile::TempDir;

const SESSION: &str = "sess-a";

fn git(root: &Path, args: &[&str]) {
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.invalid")
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// A git repository with committed files, an in-memory journal and its workspace.
struct Repo {
    _dir: TempDir,
    root: PathBuf,
    j: Journal,
    ws: String,
}

impl Repo {
    fn new(files: &[(&str, &str)]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = canon(dir.path()).join("repo");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        for (name, text) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial"]);
        let mut j = Journal::memory().unwrap();
        let ws = j.open_workspace(root.to_str().unwrap()).unwrap().id;
        Self {
            _dir: dir,
            root,
            j,
            ws,
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn put(&self, name: &str, text: &str) {
        let path = self.path(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn start(&mut self, session: &str, at: i64) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            session,
            "SessionStart",
            json!({"source": "startup"}),
        );
    }

    /// A `Bash` command that succeeded.
    fn command(&mut self, session: &str, at: i64, command: &str) {
        self.command_of("Bash", session, at, command);
    }

    /// A command of the tool `tool` that succeeded.
    fn command_of(&mut self, tool: &str, session: &str, at: i64, command: &str) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            session,
            "PostToolUse",
            json!({"tool_name":tool,"tool_input":{"command":command},
                   "tool_response":{"stdout":"","stderr":"","interrupted":false}}),
        );
    }

    /// A `Bash` command that failed.
    fn failing(&mut self, session: &str, at: i64, command: &str) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            session,
            "PostToolUseFailure",
            json!({"tool_name":"Bash","tool_input":{"command":command},
                   "error":"Exit code 1\nboom"}),
        );
    }

    fn scan(&mut self, now: i64) -> usize {
        self.j.scan_pending_now(now)
    }

    fn events(&self) -> Vec<JournalEvent> {
        self.j
            .since(&self.ws, 0, 1000, T0 + 100_000)
            .unwrap()
            .events
    }

    fn edits(&self) -> Vec<JournalEvent> {
        self.events()
            .into_iter()
            .filter(|e| e.kind == "edit")
            .collect()
    }

    fn command_event(&self, text: &str) -> JournalEvent {
        self.events()
            .into_iter()
            .find(|e| e.kind == "command" && e.detail["command"] == text)
            .unwrap()
    }

    fn versions(&self, path: &str) -> i64 {
        self.j
            .db_for_tests()
            .query_row("SELECT COUNT(*) FROM versions WHERE path=?1", [path], |r| {
                r.get(0)
            })
            .unwrap()
    }
}

#[test]
fn a_command_keeps_the_shell_of_the_tool_that_ran_it() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    r.start(SESSION, T0);
    r.command_of("Bash", SESSION, T0 + 100, "ls src");
    r.command_of("PowerShell", SESSION, T0 + 200, "Get-ChildItem src");
    assert_eq!(r.command_event("ls src").detail["shell"], "bash");
    let of_powershell = r.command_event("Get-ChildItem src");
    assert_eq!(of_powershell.detail["shell"], "powerShell");
}

#[test]
fn a_command_that_rewrites_a_tracked_file_is_an_edit_with_via() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\nthree\n"), ("src/b.txt", "keep\n")]);
    r.start(SESSION, T0);
    r.put("src/a.txt", "one\nTWO\nthree\n");
    let command = "sed -i 's/two/TWO/' src/a.txt";
    r.command(SESSION, T0 + 100, command);
    assert_eq!(r.j.scans_waiting(), 1);
    assert_eq!(r.scan(T0 + 2000), 1);
    let cmd = r.command_event(command);
    let edits = r.edits();
    assert_eq!(edits.len(), 1);
    let edit = &edits[0];
    assert_eq!(
        edit.summary,
        format!("Changed src/a.txt (+1 \u{2212}1) by {command}")
    );
    assert_eq!(edit.episode, cmd.episode);
    assert_eq!(edit.actor, "claude-code");
    assert_eq!(edit.files, ["src/a.txt"]);
    assert_eq!(edit.detail["via"], json!(cmd.seq));
    assert_eq!(edit.detail["path"], "src/a.txt");
    assert_eq!(
        (edit.detail["added"].clone(), edit.detail["removed"].clone()),
        (json!(1), json!(1))
    );
    assert!(edit.seq > cmd.seq);
    // The file was first stored as HEAD has it, so only the changed line is the agent's.
    assert_eq!(r.versions("src/a.txt"), 2);
    let blame =
        r.j.blame(&r.ws, "", "src/a.txt", "one\nTWO\nthree\n")
            .unwrap();
    assert_eq!(blame.ranges.len(), 1);
    let range = &blame.ranges[0];
    assert_eq!((range.start, range.end), (2, 2));
    assert_eq!(range.actor, "claude-code");
    assert_eq!(range.event, edit.seq);
    assert_eq!(range.episode, cmd.session);
    // The episode counts the edit, and the other file is not in the journal.
    let ep = &r.j.since(&r.ws, 0, 1000, T0 + 5000).unwrap().sessions[0];
    assert_eq!(ep.counts.edits, 1);
    assert_eq!(r.versions("src/b.txt"), 0);
    // A second scan finds nothing new.
    r.command(SESSION, T0 + 3000, "ls");
    assert_eq!(r.scan(T0 + 5000), 0);
    assert_eq!(r.edits().len(), 1);
}

#[test]
fn a_command_that_creates_an_untracked_file_is_an_edit_with_every_line_the_agents() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    r.start(SESSION, T0);
    let body = "alpha line\nbeta line\ngamma line\n";
    r.put("gen/out.txt", body);
    r.command(SESSION, T0 + 100, "node scripts/generate.mjs");
    assert_eq!(r.scan(T0 + 2000), 1);
    let edit = &r.edits()[0];
    assert_eq!(
        edit.summary,
        "Changed gen/out.txt (+3 \u{2212}0) by node scripts/generate.mjs"
    );
    // Untracked: the baseline is empty text, so every line belongs to the command's episode.
    let blame = r.j.blame(&r.ws, "", "gen/out.txt", body).unwrap();
    assert_eq!(blame.ranges.len(), 1);
    assert_eq!((blame.ranges[0].start, blame.ranges[0].end), (1, 3));
    assert_eq!(blame.ranges[0].actor, "claude-code");
    assert_eq!(blame.ranges[0].event, edit.seq);
    assert!(blame.ranges[0].exact);
}

#[test]
fn a_command_that_deletes_a_file_is_an_edit_that_leaves_empty_text() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\n"), ("src/b.txt", "keep\n")]);
    r.start(SESSION, T0);
    fs::remove_file(r.path("src/a.txt")).unwrap();
    r.command(SESSION, T0 + 100, "rm src/a.txt");
    assert_eq!(r.scan(T0 + 2000), 1);
    let edit = &r.edits()[0];
    assert_eq!(
        edit.summary,
        "Changed src/a.txt (+0 \u{2212}2) by rm src/a.txt"
    );
    assert_eq!(edit.detail["removed"], json!(2));
    let version =
        r.j.version(&r.ws, edit.detail["version"].as_i64().unwrap())
            .unwrap();
    assert_eq!(version.text.as_deref(), Some(""));
    assert_eq!(version.previous.as_deref(), Some("one\ntwo\n"));
    // Nothing more once it is gone.
    r.command(SESSION, T0 + 3000, "ls");
    assert_eq!(r.scan(T0 + 5000), 0);
}

#[test]
fn a_file_reverted_to_head_is_found_through_the_stored_paths_of_the_last_day() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\n")]);
    // The session starts on the real clock, as T0 is later than it, and the file has the time of
    // the command that wrote it, however long the calls of git below take.
    let t0 = real_now();
    r.start(SESSION, t0);
    let path = r.path("src/a.txt");
    let root = r.root.clone();
    // The agent edits the file with its own tool, so a version is stored.
    fs::write(&path, "one\ntwo\nthree\n").unwrap();
    write_tool(
        &mut r.j,
        t0 + 10,
        &root,
        SESSION,
        &path,
        Some("one\ntwo\n"),
        "one\ntwo\nthree\n",
    );
    assert_eq!(r.edits().len(), 1);
    // `git checkout` puts HEAD back: `git status` is clean, only the stored path shows it.
    git(&root, &["checkout", "--", "src/a.txt"]);
    dated(&path, t0 + 500);
    let status = Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["status", "--porcelain"])
        .output()
        .unwrap();
    assert!(status.stdout.is_empty());
    let command = "git checkout -- src/a.txt";
    r.command(SESSION, t0 + 1000, command);
    assert_eq!(scan_now(&mut r), 1);
    let edits = r.edits();
    assert_eq!(edits.len(), 2);
    assert_eq!(
        edits[1].summary,
        format!("Changed src/a.txt (+0 \u{2212}1) by {command}")
    );
    let version =
        r.j.version(&r.ws, edits[1].detail["version"].as_i64().unwrap())
            .unwrap();
    assert_eq!(version.text.as_deref(), Some("one\ntwo\n"));
}

#[test]
fn a_stored_path_older_than_a_day_is_not_looked_at() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    r.start(SESSION, T0);
    let path = r.path("src/a.txt");
    let root = r.root.clone();
    fs::write(&path, "one\ntwo\n").unwrap();
    write_tool(
        &mut r.j,
        T0 + 10,
        &root,
        SESSION,
        &path,
        Some("one\n"),
        "one\ntwo\n",
    );
    git(&root, &["checkout", "--", "src/a.txt"]);
    r.command(SESSION, T0 + 1000, "git checkout -- src/a.txt");
    // Two days later the path is no longer a candidate, and git has nothing to say.
    assert_eq!(r.scan(T0 + 2 * 86_400_000), 0);
}

#[test]
fn a_failed_command_that_still_changed_a_file_is_scanned_too() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    r.start(SESSION, T0);
    r.put("src/a.txt", "one\npartial\n");
    r.failing(SESSION, T0 + 100, "npm run codegen");
    assert_eq!(r.scan(T0 + 2000), 1);
    let edit = &r.edits()[0];
    assert_eq!(
        edit.summary,
        "Changed src/a.txt (+1 \u{2212}0) by npm run codegen"
    );
    assert_eq!(
        edit.detail["via"],
        json!(r.command_event("npm run codegen").seq)
    );
}

#[test]
fn a_file_over_2_mib_and_one_under_node_modules_are_ignored() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    // The session starts on the real clock, as T0 is later than it, and the files have the time of
    // the command that wrote them, however long writing more than 4 MiB takes.
    let t0 = real_now();
    r.start(SESSION, t0);
    let big = "a".repeat(2 * 1024 * 1024 + 1);
    let exact = "b".repeat(2 * 1024 * 1024);
    let made = |name: &str, text: &str| written(&r, name, text, t0 + 50);
    made("big.txt", &big);
    made("exact.txt", &exact);
    made("node_modules/pkg/index.js", "module.exports = 1;\n");
    made("packages/x/node_modules/y.js", "y\n");
    for dir in ["out", "dist", "target"] {
        made(&format!("{dir}/artifact.txt"), "built\n");
    }
    made("src/new.txt", "real\n");
    r.command(SESSION, t0 + 100, "make all");
    assert_eq!(scan_now(&mut r), 2);
    let mut paths: Vec<String> = r
        .edits()
        .iter()
        .map(|e| e.detail["path"].as_str().unwrap().to_owned())
        .collect();
    paths.sort();
    assert_eq!(paths, ["exact.txt", "src/new.txt"]);
    for ignored in [
        "big.txt",
        "node_modules/pkg/index.js",
        "packages/x/node_modules/y.js",
        "out/artifact.txt",
        "dist/artifact.txt",
        "target/artifact.txt",
    ] {
        assert_eq!(r.versions(ignored), 0, "{ignored}");
    }
}

/// A real `git status` lists every untracked file of a folder, one path each
/// (`--untracked-files=all`). The cap of 500 paths is proven where it lives, by
/// `journal::scan::tests`, which feed the reader the entries of 520 files: a real git that lists
/// 520 files inside the 2 s deadline of section 5.8 cannot be had on a busy machine, because
/// starting `git.exe` alone takes longer than that when the machine is loaded.
#[test]
fn every_untracked_file_of_git_status_is_taken_one_by_one() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    r.start(SESSION, T0);
    for n in 0..5 {
        r.put(&format!("many/f{n:03}.txt"), "x\n");
    }
    r.command(SESSION, T0 + 100, "node make-many.mjs");
    assert_eq!(r.scan(T0 + 2000), 5);
    let mut paths: Vec<String> = r
        .edits()
        .iter()
        .map(|e| e.detail["path"].as_str().unwrap().to_owned())
        .collect();
    paths.sort();
    assert_eq!(
        paths,
        [
            "many/f000.txt",
            "many/f001.txt",
            "many/f002.txt",
            "many/f003.txt",
            "many/f004.txt"
        ]
    );
}

/// A pre-tool hook of a `Write` of `path`: the baseline of an edit that is about to land.
fn pre_write(r: &mut Repo, at: i64, session: &str, name: &str, before: &str) {
    let path = r.path(name);
    let root = r.root.clone();
    let input = json!({"file_path": path, "content": "dropped"});
    let pre = hook(
        session,
        "PreToolUse",
        &root,
        json!({"tool_name":"Write","tool_input":input}),
    );
    r.j.ingest_document(
        &doc("pre", at, &root, pre, vec![file(&path, Some(before))]),
        None,
    )
    .unwrap();
}

fn post_write(r: &mut Repo, at: i64, session: &str, name: &str, after: &str) -> usize {
    let path = r.path(name);
    let root = r.root.clone();
    let input = json!({"file_path": path, "content": "dropped"});
    let post = hook(
        session,
        "PostToolUse",
        &root,
        json!({"tool_name":"Write","tool_input":input,"tool_response":{"type":"update"}}),
    );
    r.j.ingest_document(
        &doc("post", at, &root, post, vec![file(&path, Some(after))]),
        None,
    )
    .unwrap()
}

#[test]
fn a_second_agents_edit_in_flight_is_skipped_and_then_recorded_by_its_own_hook() {
    let mut r = Repo::new(&[("src/a.txt", "base\n"), ("src/c.txt", "c\n")]);
    r.start("agent-a", T0);
    r.start("agent-b", T0 + 1);
    // Agent B is about to write src/a.txt: its pre hook stored the baseline, the edit landed on
    // disk, its post hook is still in the spool.
    pre_write(&mut r, T0 + 900, "agent-b", "src/a.txt", "base\n");
    r.put("src/a.txt", "base\nby b\n");
    // Agent A's command also changes another file.
    r.put("src/c.txt", "c\nby a\n");
    r.command("agent-a", T0 + 1000, "make format");
    assert_eq!(r.scan(T0 + 2500), 1);
    let edits = r.edits();
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0].detail["path"], "src/c.txt");
    assert_eq!(edits[0].actor, "claude-code");
    // B's own PostToolUse records src/a.txt in B's episode, without `via`.
    assert_eq!(
        post_write(&mut r, T0 + 2600, "agent-b", "src/a.txt", "base\nby b\n"),
        1
    );
    let edits = r.edits();
    assert_eq!(edits.len(), 2);
    let b = &edits[1];
    assert_eq!(b.detail["path"], "src/a.txt");
    assert!(b.detail.get("via").is_none());
    assert_ne!(b.session, edits[0].session);
    // And agent A's next scan does not claim it.
    r.command("agent-a", T0 + 3000, "ls");
    assert_eq!(r.scan(T0 + 4500), 0);
    let blame = r.j.blame(&r.ws, "", "src/a.txt", "base\nby b\n").unwrap();
    assert_eq!(blame.ranges.len(), 1);
    assert_eq!(blame.ranges[0].event, b.seq);
}

#[test]
fn a_baseline_that_nobody_followed_is_recorded_after_ten_seconds() {
    let mut r = Repo::new(&[("src/a.txt", "base\n")]);
    r.start("agent-a", T0);
    r.start("agent-b", T0 + 1);
    pre_write(&mut r, T0 + 900, "agent-b", "src/a.txt", "base\n");
    // Written 50 ms after the baseline, on the clock of the scan below.
    let scan = T0 + 900 + 10_001;
    written(
        &r,
        "src/a.txt",
        "base\nchanged\n",
        real_now() - (scan - (T0 + 950)),
    );
    r.command("agent-a", T0 + 1000, "make format");
    // More than 10 s after the baseline: the edit hook is not coming.
    assert_eq!(r.scan(scan), 1);
    assert_eq!(r.edits()[0].episode, r.command_event("make format").episode);
}

#[test]
fn a_baseline_of_an_episode_that_stopped_is_not_waited_for() {
    let mut r = Repo::new(&[("src/a.txt", "base\n")]);
    r.start("agent-a", T0);
    r.start("agent-b", T0 + 1);
    pre_write(&mut r, T0 + 900, "agent-b", "src/a.txt", "base\n");
    let root = r.root.clone();
    post(&mut r.j, T0 + 950, &root, "agent-b", "Stop", json!({}));
    r.put("src/a.txt", "base\nchanged\n");
    r.command("agent-a", T0 + 1000, "make format");
    assert_eq!(r.scan(T0 + 2500), 1);
}

#[test]
fn a_persons_save_before_the_command_is_not_the_agents() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\n")]);
    r.start(SESSION, T0);
    let text = "one\ntwo\nby a person\n";
    r.put("src/a.txt", text);
    let root = r.root.to_str().unwrap().to_owned();
    assert_eq!(
        r.j.record_vscode(&root, "src/a.txt", text, T0 + 50)
            .unwrap(),
        1
    );
    r.command(SESSION, T0 + 100, "cargo test");
    assert_eq!(r.scan(T0 + 2000), 0);
    assert_eq!(r.edits().len(), 1);
    assert_eq!(r.edits()[0].actor, "person");
    let blame = r.j.blame(&r.ws, "", "src/a.txt", text).unwrap();
    assert_eq!(blame.ranges.len(), 1);
    assert_eq!(blame.ranges[0].actor, "person");
    assert_eq!((blame.ranges[0].start, blame.ranges[0].end), (3, 3));
    // A command that then rewrites the person's file is the agent's.
    r.put("src/a.txt", "one\ntwo\nby a person\nand the agent\n");
    r.command(SESSION, T0 + 3000, "echo and the agent >> src/a.txt");
    assert_eq!(r.scan(T0 + 5000), 1);
    let blame =
        r.j.blame(
            &r.ws,
            "",
            "src/a.txt",
            "one\ntwo\nby a person\nand the agent\n",
        )
        .unwrap();
    let who: Vec<(usize, &str)> = blame
        .ranges
        .iter()
        .map(|b| (b.start, b.actor.as_str()))
        .collect();
    assert_eq!(who, [(3, "person"), (4, "claude-code")]);
}

#[test]
fn the_summary_cuts_the_command_to_60_characters() {
    let mut r = Repo::new(&[("a.txt", "x\n")]);
    r.start(SESSION, T0);
    r.put("a.txt", "y\n");
    let command = format!("echo {}", "z".repeat(100));
    r.command(SESSION, T0 + 100, &command);
    r.scan(T0 + 2000);
    let summary = r.edits()[0].summary.clone();
    let shown: String = command.chars().take(60).collect();
    assert_eq!(summary, format!("Changed a.txt (+1 \u{2212}1) by {shown}"));
}

fn write_spool(root: &Path, name: &str, doc: &lemonade_host::journal::SpoolDoc) {
    let dir = root.join("spool");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(name), serde_json::to_vec(doc).unwrap()).unwrap();
}

/// The spool documents of a session that starts at `now` and whose command `make gen` ends 1 ms
/// later.
fn a_command_of_the_spool(host: &Path, root: &Path, now: i64) {
    let start = hook("s", "SessionStart", root, json!({"source":"startup"}));
    let command = hook(
        "s",
        "PostToolUse",
        root,
        json!({"tool_name":"Bash","tool_input":{"command":"make gen"},
               "tool_response":{"stdout":"","stderr":"","interrupted":false}}),
    );
    for (at, name, payload) in [(now, "aaaa", start), (now + 1, "bbbb", command)] {
        let document = doc("post", at, root, payload, vec![]);
        write_spool(host, &format!("{at:016}-1-{name}.json"), &document);
    }
}

#[test]
fn a_pass_right_after_a_command_does_not_scan_yet() {
    let repo = Repo::new(&[("src/b.txt", "bee\n")]);
    let host = tempfile::tempdir().unwrap();
    let shared = Shared::with_journal(host.path(), Journal::memory().unwrap());
    let now = real_now();
    written(&repo, "src/b.txt", "bee\ngenerated\n", now);
    a_command_of_the_spool(host.path(), &repo.root, now);
    // The scan waits 1.5 s after the command event was stored, which is after this moment: a file
    // that a pass found sooner was looked for too early, whatever the machine was busy with.
    let before = Instant::now();
    ingest_spool(&shared);
    ingest_spool(&shared);
    let passed = before.elapsed();
    let edits = shared
        .with(|j| {
            let ws = j.workspaces().unwrap();
            let since = j.since(&ws[0].id, 0, 1000, now + 100_000).unwrap();
            assert_eq!(
                since.events.iter().filter(|e| e.kind == "command").count(),
                1
            );
            Ok(since.events.iter().filter(|e| e.kind == "edit").count())
        })
        .unwrap();
    assert!(
        edits == 0 || passed >= Duration::from_millis(1500),
        "scanned before the delay: {passed:?}"
    );
}

#[test]
fn the_ingest_scans_after_the_delay_and_after_the_edit_hooks_of_the_same_moment() {
    let repo = Repo::new(&[("src/a.txt", "one\n"), ("src/b.txt", "bee\n")]);
    let host = tempfile::tempdir().unwrap();
    let shared = Shared::with_journal(host.path(), Journal::memory().unwrap());
    let root = repo.root.clone();
    let now = real_now();
    let a = repo.path("src/a.txt");
    // The agent's own edit of a.txt, a command that generates b.txt.
    written(&repo, "src/a.txt", "one\ntwo\n", now);
    written(&repo, "src/b.txt", "bee\ngenerated\n", now);
    a_command_of_the_spool(host.path(), &root, now);
    // The files of the spool alone, no scan: the next pass is the first that can run one.
    shared.ingest_spool_files();
    let count = |kind: &str| -> usize {
        shared
            .with(|j| {
                let ws = j.workspaces().unwrap();
                let since = j.since(&ws[0].id, 0, 1000, now + 100_000).unwrap();
                Ok(since.events.iter().filter(|e| e.kind == kind).count())
            })
            .unwrap()
    };
    assert_eq!(count("command"), 1);
    assert_eq!(count("edit"), 0);
    // The scan waits 1.5 s after the command event was stored.
    std::thread::sleep(Duration::from_millis(1600));
    // The edit hook of a.txt reaches the spool in the same moment as the scan is due: it is
    // ingested first, so the scan finds a.txt already recorded and only adds b.txt.
    let input = json!({"file_path": a, "content": "dropped"});
    let edit = doc(
        "post",
        now + 2,
        &root,
        hook(
            "s",
            "PostToolUse",
            &root,
            json!({"tool_name":"Write","tool_input":input,"tool_response":{"type":"update"}}),
        ),
        vec![file(&a, Some("one\ntwo\n"))],
    );
    write_spool(host.path(), &format!("{:016}-1-cccc.json", now + 2), &edit);
    // How long a pass waits for Git is counted in `scan.rs`, with a listing that never ends.
    passes_until_scanned(&shared);
    assert_eq!(count("edit"), 2);
    let events = shared
        .with(|j| {
            let ws = j.workspaces().unwrap();
            Ok(j.since(&ws[0].id, 0, 1000, now + 100_000).unwrap().events)
        })
        .unwrap();
    let edits: Vec<&JournalEvent> = events.iter().filter(|e| e.kind == "edit").collect();
    assert_eq!(edits[0].detail["path"], "src/a.txt");
    assert!(edits[0].detail.get("via").is_none());
    assert_eq!(edits[1].detail["path"], "src/b.txt");
    assert!(edits[1].detail["via"].is_i64());
    let via: Value = edits[1].detail["via"].clone();
    let cmd = events.iter().find(|e| e.kind == "command").unwrap();
    assert_eq!(via, json!(cmd.seq));
}

/// Sets the modification time of a file to `ago` before now (`File::set_modified`, no extra crate).
fn age_file(path: &Path, ago: Duration) {
    let file = fs::File::options().write(true).open(path).unwrap();
    file.set_modified(std::time::SystemTime::now() - ago)
        .unwrap();
}

/// A time long before any turn of these tests.
const LONG_AGO: Duration = Duration::from_secs(40 * 365 * 86_400);

/// Sets the modification time of a folder.
fn age_dir(path: &Path, ago: Duration) {
    set_dir_time(path, std::time::SystemTime::now() - ago);
}

fn set_dir_time(path: &Path, at: std::time::SystemTime) {
    let mut open = fs::OpenOptions::new();
    open.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        // Windows opens a folder only for who says so.
        open.access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
    }
    open.open(path).unwrap().set_modified(at).unwrap();
}

fn real_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn prompt(r: &mut Repo, session: &str, at: i64) {
    let root = r.root.clone();
    post(
        &mut r.j,
        at,
        &root,
        session,
        "UserPromptSubmit",
        json!({"prompt": "Please fix the table"}),
    );
}

fn baselines(r: &Repo) -> i64 {
    r.j.db_for_tests()
        .query_row("SELECT COUNT(*) FROM baselines", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn a_file_reverted_before_the_prompt_is_not_credited_and_the_agents_later_rewrite_is() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\nthree\n")]);
    // A person's `git checkout other -- src/a.txt` in a terminal, before the session.
    git(&r.root, &["checkout", "-q", "-b", "other"]);
    r.put("src/a.txt", "one\nTWO\nthree\n");
    git(&r.root, &["commit", "-q", "-am", "other"]);
    git(&r.root, &["checkout", "-q", "main"]);
    git(&r.root, &["checkout", "other", "--", "src/a.txt"]);
    assert_eq!(
        fs::read_to_string(r.path("src/a.txt")).unwrap(),
        "one\nTWO\nthree\n"
    );
    // The checkout happened long before the prompt.
    age_file(&r.path("src/a.txt"), LONG_AGO);
    r.start(SESSION, T0);
    prompt(&mut r, SESSION, T0 + 1000);
    r.command(SESSION, T0 + 2000, "npm test");
    assert_eq!(r.j.scans_waiting(), 1);
    // Not credited: no edit, no baseline, but the content is known as a version without event.
    assert_eq!(r.scan(T0 + 4000), 0);
    assert!(r.edits().is_empty());
    assert_eq!(baselines(&r), 0);
    assert_eq!(r.versions("src/a.txt"), 2);
    let eventless: i64 =
        r.j.db_for_tests()
            .query_row(
                "SELECT COUNT(*) FROM versions WHERE path='src/a.txt' AND event IS NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
    assert_eq!(eventless, 2);
    let ep = &r.j.since(&r.ws, 0, 1000, T0 + 5000).unwrap().sessions[0];
    assert_eq!(ep.counts.edits, 0);
    let blame =
        r.j.blame(&r.ws, "", "src/a.txt", "one\nTWO\nthree\n")
            .unwrap();
    assert!(blame.known);
    assert!(blame.ranges.is_empty());
    // A later scan of the same file finds no difference.
    r.command(SESSION, T0 + 5000, "npm run lint");
    assert_eq!(r.scan(T0 + 7000), 0);
    assert_eq!(r.versions("src/a.txt"), 2);
    assert!(r.edits().is_empty());
    // The agent's command that rewrites it during the turn is credited, measured against the
    // version of the checkout: only the new line is the agent's.
    r.put("src/a.txt", "one\nTWO\nthree\nfour\n");
    let command = "echo four >> src/a.txt";
    r.command(SESSION, T0 + 8000, command);
    assert_eq!(r.scan(T0 + 10_000), 1);
    let edits = r.edits();
    assert_eq!(edits.len(), 1);
    assert_eq!(
        edits[0].summary,
        format!("Changed src/a.txt (+1 \u{2212}0) by {command}")
    );
    assert_eq!(edits[0].detail["via"], json!(r.command_event(command).seq));
    assert_eq!(r.versions("src/a.txt"), 3);
    let blame =
        r.j.blame(&r.ws, "", "src/a.txt", "one\nTWO\nthree\nfour\n")
            .unwrap();
    assert_eq!(blame.ranges.len(), 1);
    assert_eq!((blame.ranges[0].start, blame.ranges[0].end), (4, 4));
    assert_eq!(blame.ranges[0].event, edits[0].seq);
}

#[test]
fn an_old_change_to_a_path_with_a_stored_version_gets_a_version_without_event() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\n")]);
    r.start(SESSION, T0);
    let path = r.path("src/a.txt");
    let root = r.root.clone();
    fs::write(&path, "one\ntwo\nthree\n").unwrap();
    write_tool(
        &mut r.j,
        T0 + 10,
        &root,
        SESSION,
        &path,
        Some("one\ntwo\n"),
        "one\ntwo\nthree\n",
    );
    assert_eq!(r.edits().len(), 1);
    // A person puts HEAD back in a terminal, then the next prompt comes.
    git(&root, &["checkout", "--", "src/a.txt"]);
    age_file(&path, LONG_AGO);
    prompt(&mut r, SESSION, T0 + 1000);
    r.command(SESSION, T0 + 2000, "cargo test");
    assert_eq!(r.scan(T0 + 4000), 0);
    assert_eq!(r.edits().len(), 1);
    // baseline, the agent's edit, the person's checkout.
    assert_eq!(r.versions("src/a.txt"), 3);
    assert_eq!(baselines(&r), 1);
    r.command(SESSION, T0 + 5000, "ls");
    assert_eq!(r.scan(T0 + 7000), 0);
    assert_eq!(r.versions("src/a.txt"), 3);
}

#[test]
fn a_file_deleted_before_the_turn_is_not_credited_and_one_deleted_during_it_is() {
    let mut r = Repo::new(&[
        ("gone/a.txt", "old one\nold two\n"),
        ("live/b.txt", "new one\n"),
        ("nest/x/y/c.txt", "deep\n"),
    ]);
    // `git rm`-like removals by a person long before the session, and one during the turn.
    fs::remove_file(r.path("gone/a.txt")).unwrap();
    age_dir(&r.path("gone"), LONG_AGO);
    r.start(SESSION, T0);
    prompt(&mut r, SESSION, T0 + 1000);
    fs::remove_file(r.path("live/b.txt")).unwrap();
    // A whole folder: the nearest folder above that still exists changed when it went.
    fs::remove_dir_all(r.path("nest/x")).unwrap();
    r.command(SESSION, T0 + 2000, "rm -r live/b.txt nest/x");
    assert_eq!(r.scan(T0 + 4000), 2);
    let mut credited: Vec<String> = r
        .edits()
        .iter()
        .map(|e| e.detail["path"].as_str().unwrap().to_owned())
        .collect();
    credited.sort();
    assert_eq!(credited, ["live/b.txt", "nest/x/y/c.txt"]);
    // The earlier deletion has a version of empty text without an event.
    assert_eq!(r.versions("gone/a.txt"), 2);
    let latest: (Option<i64>, String) =
        r.j.db_for_tests()
            .query_row(
                "SELECT event, hash FROM versions WHERE path='gone/a.txt' ORDER BY id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
    assert_eq!(latest, (None, sha("")));
    r.command(SESSION, T0 + 5000, "ls");
    assert_eq!(r.scan(T0 + 7000), 0);
    assert_eq!(r.versions("gone/a.txt"), 2);
}

#[test]
fn a_file_deleted_in_a_folder_that_vanished_before_the_turn_is_not_credited() {
    let mut r = Repo::new(&[("nest/x/c.txt", "deep\n"), ("src/a.txt", "keep\n")]);
    fs::remove_dir_all(r.path("nest/x")).unwrap();
    age_dir(&r.path("nest"), LONG_AGO);
    r.start(SESSION, T0);
    prompt(&mut r, SESSION, T0 + 1000);
    r.command(SESSION, T0 + 2000, "ls");
    assert_eq!(r.scan(T0 + 4000), 0);
    assert!(r.edits().is_empty());
    assert_eq!(r.versions("nest/x/c.txt"), 2);
}

#[test]
fn the_turn_starts_at_the_latest_prompt_before_the_command_else_at_the_episode_start() {
    let mut r = Repo::new(&[
        ("a.txt", "a\n"),
        ("b.txt", "b\n"),
        ("c.txt", "c\n"),
        ("d.txt", "d\n"),
        ("e.txt", "e\n"),
        ("f.txt", "f\n"),
    ]);
    // The clock of every time below, of the events and of the files. The scans run at the time they
    // are asked for: one asked for at `now` takes the time that passed since then off the file
    // times, and d.txt, written just before the prompt, has less than a second to spare.
    let now = real_now();
    // The episode started a minute ago; there is no prompt event.
    r.start(SESSION, now - 60_000);
    written(&r, "a.txt", "a changed\n", now - 120_000); // before the episode
    written(&r, "b.txt", "b changed\n", now - 30_000); // after it
    r.command(SESSION, now - 20_000, "make first");
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(r.edits().len(), 1);
    assert_eq!(r.edits()[0].detail["path"], "b.txt");
    assert_eq!(r.versions("a.txt"), 2);
    // A prompt 10 s ago starts a new turn: a change from before it is not the command's, one
    // from just before it by a file time in whole seconds, and later ones, are.
    prompt(&mut r, SESSION, now - 10_000);
    // Between the episode start and the prompt.
    written(&r, "c.txt", "c changed\n", now - 30_000);
    written(&r, "d.txt", "d changed\n", (now - 10_100) / 1000 * 1000);
    let fine = now - 10_700;
    let fine = fine + i64::from(fine % 1000 == 0);
    written(&r, "f.txt", "f changed\n", fine);
    r.command(SESSION, now - 3000, "make second");
    // A later prompt does not move the start of the earlier command's turn.
    prompt(&mut r, SESSION, now - 2000);
    written(&r, "e.txt", "e changed\n", now - 5000);
    assert_eq!(scan_now(&mut r), 2);
    let mut paths: Vec<String> = r
        .edits()
        .iter()
        .skip(1)
        .map(|e| e.detail["path"].as_str().unwrap().to_owned())
        .collect();
    paths.sort();
    assert_eq!(paths, ["d.txt", "e.txt"]);
    assert_eq!(r.versions("c.txt"), 2);
    // Nobody's yet: it was written during no command, and a later scan looks at it again.
    assert_eq!(r.versions("f.txt"), 0);
    assert_eq!(baselines(&r), 0);
    let second = r.command_event("make second").seq;
    assert!(
        r.edits()
            .iter()
            .skip(1)
            .all(|e| e.detail["via"] == json!(second))
    );
}

/// The cost of one scan in a repository of 10 000 tracked files with 20 changed: 50 runs, each
/// after a new command. Not a check; run it in a release build to read the numbers:
/// `cargo test --release --test journal scan_cost -- --ignored --nocapture`.
#[test]
#[ignore = "a measurement"]
fn scan_cost_with_10000_tracked_files_and_20_changed() {
    let files: Vec<(String, String)> = (0..10_000)
        .map(|n| {
            (
                format!("src/d{:02}/f{n:05}.txt", n % 100),
                format!("line {n}\nsecond\n"),
            )
        })
        .collect();
    let refs: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let mut r = Repo::new(&refs);
    r.start(SESSION, T0);
    let mut times = Vec::new();
    for run in 0..50 {
        for n in 0..20 {
            r.put(&files[n * 7].0, &format!("run {run}\nchanged {n}\n"));
        }
        r.command(SESSION, T0 + 100 + run as i64, "node format.mjs");
        let started = Instant::now();
        let stored = r.scan(T0 + 2000 + run as i64);
        times.push(started.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(stored, 20);
    }
    times.sort_by(f64::total_cmp);
    println!(
        "scan after a command, 10000 tracked files, 20 changed, 50 runs: median {:.1} ms, p95 {:.1} ms, max {:.1} ms",
        times[24], times[47], times[49]
    );
}

#[test]
fn a_command_event_has_the_summary_and_the_summary_code_of_section_4_12() {
    let mut r = Repo::new(&[("src/a.txt", "one\n")]);
    r.start(SESSION, T0);
    let table = [
        (
            "cat > notes.txt <<'EOF'\none\ntwo\nEOF",
            "Wrote notes.txt with a heredoc (2 lines)",
            "summary.command.heredoc",
        ),
        (
            "set -eu\nnpm ci\nnpm run gen",
            "Ran npm ci and 1 more",
            "summary.command.several",
        ),
        (
            "python3 -c \"print(1)\"",
            "Ran a Python script (1 line): print(1)",
            "summary.command.scriptFirstOne",
        ),
        ("ls -la", "Ran ls -la", "summary.command.ran"),
        (
            "printf 'x' > out.txt",
            "Wrote out.txt",
            "summary.command.write",
        ),
    ];
    for (index, (command, summary, code)) in table.iter().enumerate() {
        r.command(SESSION, T0 + 100 + index as i64, command);
        let event = r.command_event(command);
        assert_eq!(&event.summary, summary, "{command}");
        let coded = event.summary_code.clone().unwrap();
        assert_eq!(coded["code"], *code, "{command}");
        assert_eq!(coded["text"], *summary);
        assert_eq!(coded["args"]["count"], 0);
        assert!(event.summary.chars().count() <= 140);
    }
    // One that holds a check says how that ended.
    let build = "set -eu\nnpm ci\nnpm run build";
    r.command(SESSION, T0 + 400, build);
    let event = r.command_event(build);
    assert_eq!(event.summary, "Ran npm ci and 1 more (passed)");
    assert_eq!(event.summary_code.unwrap()["args"]["count"], 1);
    // A failed command ends with its exit code, and the code says so.
    r.failing(SESSION, T0 + 500, "make all");
    let event = r.command_event("make all");
    assert_eq!(event.summary, "Ran make all (exit 1)");
    let coded = event.summary_code.unwrap();
    assert_eq!(
        (
            coded["args"]["count"].clone(),
            coded["args"]["exit"].clone()
        ),
        (json!(2), json!(1))
    );
}

// --- The command a change belongs to (section 4.8) --------------------------------------------
//
// A driven Claude Code stream, as in the evidence run of 8be67e7: each tool call is reported when
// it starts and when it ends, and the person declines some of them before they run. The times are
// on the host clock, so the scan compares the file times with the run of each command.

const DRIVEN_AGENT: &str = "5b0c7a1e-3f2d-4e8a-9c61-0d4e5f6a7b8c";

/// A driven session in the repository that started a minute ago, with one prompt: its time base.
fn driven(r: &mut Repo) -> (i64, i64) {
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    let id =
        r.j.driven_create(&lemonade_host::session::DrivenSession {
            cwd: &r.root,
            actor: "claude-code",
            agent_session: Some(DRIVEN_AGENT),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at: t,
        })
        .unwrap();
    r.j.driven_facts(
        id,
        t + 10,
        &[Fact::Prompt {
            id: None,
            text: "Fix the total and keep the report format".to_owned(),
        }],
    )
    .unwrap();
    (id, t)
}

use lemonade_host::session::Fact;

/// The stream reports a `Bash` call starting.
fn starts(r: &mut Repo, session: i64, at: i64, call: &str, command: &str) {
    r.j.driven_facts(
        session,
        at,
        &[Fact::Command {
            call: call.to_owned(),
            command: command.to_owned(),
            shell: None,
            subagent: None,
        }],
    )
    .unwrap();
}

/// The stream reports how the call ended: it ran, or the person declined it before it ran.
fn ends(r: &mut Repo, session: i64, at: i64, call: &str, declined: bool) {
    r.j.driven_facts(
        session,
        at,
        &[Fact::CommandEnd {
            call: call.to_owned(),
            exit: (!declined).then_some(0),
            failed: declined,
            output: if declined {
                "The person declined this Bash in LEMON.".to_owned()
            } else {
                String::new()
            },
            duration: None,
            declined,
        }],
    )
    .unwrap();
}

/// Writes a file of the repository with the file time `at` (host clock).
fn written(r: &Repo, name: &str, text: &str, at: i64) {
    r.put(name, text);
    dated(&r.path(name), at);
}

/// Gives a file the modification time `at`.
fn dated(path: &Path, at: i64) {
    let file = fs::File::options().write(true).open(path).unwrap();
    file.set_modified(std::time::UNIX_EPOCH + Duration::from_millis(at as u64))
        .unwrap();
}

/// Runs every queued scan now, on the host clock.
fn scan_now(r: &mut Repo) -> usize {
    r.j.scan_pending_now(real_now())
}

const CURL: &str = "curl -s https://example.invalid/rates.json -o data/rates.json";
const SED: &str = "sed -i 's/Bus pass/Bus pass (monthly)/' data/expenses.json";
const EXPENSES: &str = "[{\"name\":\"Bus pass\",\"cents\":4500}]\n";
const MONTHLY: &str = "[{\"name\":\"Bus pass (monthly)\",\"cents\":4500}]\n";

/// The one edit of a path, and the command it names.
fn credited(r: &Repo, path: &str) -> (JournalEvent, Option<JournalEvent>) {
    let edits: Vec<JournalEvent> = r
        .edits()
        .into_iter()
        .filter(|e| e.files == [path])
        .collect();
    assert_eq!(edits.len(), 1, "{edits:?}");
    let edit = edits.into_iter().next().unwrap();
    let via = edit.detail["via"].as_i64();
    let command = r
        .events()
        .into_iter()
        .find(|e| e.kind == "command" && Some(e.id) == via);
    (edit, command)
}

#[test]
fn a_declined_command_is_not_the_via_of_the_sed_that_ran_after_it() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-curl", CURL);
    ends(&mut r, session, t + 1500, "call-curl", true);
    starts(&mut r, session, t + 2000, "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 2200);
    ends(&mut r, session, t + 2400, "call-sed", false);
    // The scans of the curl run first, as in the evidence: the change is the sed's all the same.
    assert_eq!(scan_now(&mut r), 1);
    let (edit, command) = credited(&r, "data/expenses.json");
    let command = command.expect("the edit names a command");
    assert_eq!(command.detail["command"], SED);
    assert_eq!(edit.detail["via"], json!(r.command_event(SED).id));
    assert_eq!(
        edit.at, command.at,
        "the edit is placed at the command that made it"
    );
    assert_eq!(
        edit.summary,
        format!("Changed data/expenses.json (+1 \u{2212}1) by {SED}")
    );
    // The confidence is the sed's too (section 18), not the declined curl's.
    assert_eq!(
        edit.confidence.as_ref().unwrap()["reason"]["args"]["program"],
        "sed"
    );
}

#[test]
fn of_two_commands_the_second_that_wrote_is_the_via_while_it_runs_and_after() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-test", "npm test");
    ends(&mut r, session, t + 1400, "call-test", false);
    starts(&mut r, session, t + 2000, "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 2200);
    // The scan of npm test runs while the sed still runs: the sed holds the write.
    assert_eq!(scan_now(&mut r), 1);
    let (_, command) = credited(&r, "data/expenses.json");
    assert_eq!(command.unwrap().detail["command"], SED);
    ends(&mut r, session, t + 2400, "call-sed", false);
    assert_eq!(scan_now(&mut r), 0, "the change is stored once");
    assert_eq!(
        credited(&r, "data/expenses.json").1.unwrap().detail["command"],
        SED
    );
}

/// A `Bash` call that the hooks of an agent in a terminal report: its start (`PreToolUse`), or its
/// end (`PostToolUse`).
fn hooked(r: &mut Repo, at: i64, hook: &str, call: &str, command: &str) {
    let root = r.root.clone();
    let mut extra = json!({"tool_name": "Bash", "tool_use_id": call,
        "tool_input": {"command": command}});
    if hook == "PostToolUse" {
        extra["tool_response"] = json!({"stdout": "", "stderr": "", "interrupted": false});
    }
    post(&mut r.j, at, &root, SESSION, hook, extra);
}

#[test]
fn a_write_of_a_command_that_only_its_start_hook_reported_waits_for_that_command() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.start(SESSION, t);
    prompt(&mut r, SESSION, t + 10);
    hooked(&mut r, t + 1000, "PreToolUse", "call-test", "npm test");
    hooked(&mut r, t + 1400, "PostToolUse", "call-test", "npm test");
    hooked(&mut r, t + 2000, "PreToolUse", "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 2200);
    // The scan of npm test runs while the sed still runs, 0.8 s after npm test ended: the write is
    // not npm test's, and no event names the sed yet.
    assert_eq!(scan_now(&mut r), 0, "{:?}", r.edits());
    hooked(&mut r, t + 9000, "PostToolUse", "call-sed", SED);
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(
        credited(&r, "data/expenses.json").1.unwrap().detail["command"],
        SED
    );
}

#[test]
fn a_command_of_the_transcript_whose_end_only_a_hook_tells_is_scanned_again_then() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.start(SESSION, t);
    prompt(&mut r, SESSION, t + 10);
    let session = r.events().last().unwrap().session;
    let start = Fact::Command {
        call: "call-sed".to_owned(),
        command: SED.to_owned(),
        shell: None,
        subagent: None,
    };
    r.j.transcript_facts(session, t + 1000, &[start]).unwrap();
    assert_eq!(scan_now(&mut r), 0, "it has written nothing yet");
    written(&r, "data/expenses.json", MONTHLY, t + 20_000);
    // The hook completes the event of the transcript and stores none of its own.
    hooked(&mut r, t + 21_000, "PostToolUse", "call-sed", SED);
    assert_eq!(scan_now(&mut r), 1);
    let (_, command) = credited(&r, "data/expenses.json");
    assert_eq!(command.unwrap().detail["command"], SED);
}

#[test]
fn a_start_hook_without_an_end_holds_nothing_after_its_turn() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.start(SESSION, t);
    prompt(&mut r, SESSION, t + 10);
    // The person refused the call in the terminal: no hook reports an end, and they go on.
    hooked(&mut r, t + 1000, "PreToolUse", "call-curl", CURL);
    prompt(&mut r, SESSION, t + 5000);
    hooked(&mut r, t + 6000, "PreToolUse", "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 6200);
    hooked(&mut r, t + 6400, "PostToolUse", "call-sed", SED);
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(
        credited(&r, "data/expenses.json").1.unwrap().detail["command"],
        SED
    );
}

#[test]
fn a_heredoc_that_wrote_a_file_is_its_via_and_not_the_declined_command_before_it() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    let heredoc = "cat > data/notes.txt <<'EOF'\nTotals are added in whole cents.\nThe report format is unchanged.\nEOF";
    starts(&mut r, session, t + 1000, "call-env", "cat .env.example");
    ends(&mut r, session, t + 1400, "call-env", true);
    starts(&mut r, session, t + 2000, "call-heredoc", heredoc);
    written(
        &r,
        "data/notes.txt",
        "Totals are added in whole cents.\nThe report format is unchanged.\n",
        t + 2300,
    );
    ends(&mut r, session, t + 2500, "call-heredoc", false);
    assert_eq!(scan_now(&mut r), 1);
    let (edit, command) = credited(&r, "data/notes.txt");
    assert_eq!(command.unwrap().detail["command"], heredoc);
    assert_eq!(
        edit.summary,
        "Changed data/notes.txt (+2 \u{2212}0) by cat > data/notes.txt <<'EOF'"
    );
}

#[test]
fn a_command_that_ends_before_the_scan_does_not_take_the_change_of_the_one_before_it() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 1200);
    ends(&mut r, session, t + 1400, "call-sed", false);
    starts(&mut r, session, t + 2000, "call-test", "npm test");
    ends(&mut r, session, t + 2400, "call-test", false);
    // npm test is the newest command to end, but the write is in the sed's run.
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(
        credited(&r, "data/expenses.json").1.unwrap().detail["command"],
        SED
    );
}

/// The call asks the person; `answer` is the state it got and when.
fn asks(r: &Repo, session: i64, at: i64, call: &str, answer: Option<(&str, i64)>) {
    use lemonade_host::approval::record;
    let c = r.j.db_for_tests();
    let id = record::new_id();
    record::insert(
        c,
        &id,
        &record::New {
            workspace: &r.ws,
            session,
            episode: None,
            tool: "claude-code",
            kind: "command",
            tool_name: "Bash",
            call: Some(call),
            link: &Value::Null,
            title: &lemonade_host::coded::Coded::new(
                "approval.title.run",
                json!({}),
                "Run a command",
            ),
            detail: &json!({}),
            at,
        },
    )
    .unwrap();
    if let Some((state, decided)) = answer {
        let verdict = record::Verdict {
            state,
            decision: if state == "approved" { "allow" } else { "deny" },
            reason: None,
            rule: None,
            by: "person",
        };
        assert!(record::decide(c, &id, &verdict, decided).unwrap());
    }
}

#[test]
fn a_command_that_still_waited_for_its_approval_does_not_take_the_write_of_the_one_before_it() {
    // As in the evidence run of 2026-12-22: the note was asked for while the heredoc waited, and
    // its rule let it start only after the heredoc had written and ended.
    let heredoc = "cat > data/notes.txt <<'EOF'\nWhole cents.\nEOF";
    let note = "lemonade-host note --key rounding --value 'whole cents'";
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-heredoc", heredoc);
    asks(
        &r,
        session,
        t + 1000,
        "call-heredoc",
        Some(("approved", t + 1486)),
    );
    starts(&mut r, session, t + 1399, "call-note", note);
    asks(
        &r,
        session,
        t + 1399,
        "call-note",
        Some(("approved", t + 1620)),
    );
    written(&r, "data/notes.txt", "Whole cents.\n", t + 1500);
    ends(&mut r, session, t + 1585, "call-heredoc", false);
    ends(&mut r, session, t + 1728, "call-note", false);
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(
        credited(&r, "data/notes.txt").1.unwrap().detail["command"],
        heredoc
    );
}

#[test]
fn a_change_of_a_command_that_had_to_ask_stands_after_its_approval() {
    // As in the evidence of 2026-12-22: the stream tells the call, the person allows it seconds
    // after that, and only then can it write.
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-sed", SED);
    asks(
        &r,
        session,
        t + 1000,
        "call-sed",
        Some(("approved", t + 3000)),
    );
    written(&r, "data/expenses.json", MONTHLY, t + 3100);
    ends(&mut r, session, t + 3200, "call-sed", false);
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(credited(&r, "data/expenses.json").0.at, t + 3000);

    // One that asked nobody began when it was told.
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 1200);
    ends(&mut r, session, t + 1500, "call-sed", false);
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(credited(&r, "data/expenses.json").0.at, t + 1000);
}

#[test]
fn a_command_whose_approval_waits_or_was_denied_changed_nothing() {
    for answer in [None, Some(("denied", 1450))] {
        let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
        let (session, t) = driven(&mut r);
        starts(&mut r, session, t + 1000, "call-sed", SED);
        starts(&mut r, session, t + 1100, "call-curl", CURL);
        asks(
            &r,
            session,
            t + 1100,
            "call-curl",
            answer.map(|(state, at)| (state, t + at)),
        );
        // The curl has no end yet: without its approval it would seem to run until now.
        written(&r, "data/expenses.json", MONTHLY, t + 1200);
        ends(&mut r, session, t + 1500, "call-sed", false);
        assert_eq!(scan_now(&mut r), 1, "{answer:?}");
        assert_eq!(
            credited(&r, "data/expenses.json").1.unwrap().detail["command"],
            SED,
            "{answer:?}"
        );
    }
}

#[test]
fn a_change_of_two_seconds_after_the_last_command_is_its_and_a_later_one_is_no_commands() {
    for (after, stored) in [(1_300, 1), (8_800, 0)] {
        let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
        let (session, t) = driven(&mut r);
        starts(&mut r, session, t + 1000, "call-gen", "npm run watch &");
        ends(&mut r, session, t + 1200, "call-gen", false);
        written(&r, "data/expenses.json", MONTHLY, t + 1200 + after);
        assert_eq!(scan_now(&mut r), stored, "{after} ms after its end");
    }
}

#[test]
fn a_file_time_can_lie_before_the_start_of_the_command_that_wrote_it() {
    // A file system that keeps whole seconds names the second in which the command started. On
    // one that keeps parts of a second, a busy computer read the start half a second late at
    // most; a time before that is of no command.
    for (part, stored) in [(0, 1), (450, 1), (7, 0)] {
        let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
        let (session, t) = driven(&mut r);
        let second = (t / 1000 + 5) * 1000;
        starts(&mut r, session, second + 900, "call-sed", SED);
        written(&r, "data/expenses.json", MONTHLY, second + part);
        assert_eq!(scan_now(&mut r), stored, "while it runs, {part} ms");
        ends(&mut r, session, second + 980, "call-sed", false);
        assert_eq!(scan_now(&mut r), 0, "after it, {part} ms");
        assert_eq!(r.edits().len(), stored, "{part} ms");
    }
}

/// The files the short commands below write, each with one line.
const LETTERS: [(&str, &str); 4] = [
    ("src/a.txt", "one\n"),
    ("src/b.txt", "one\n"),
    ("src/c.txt", "one\n"),
    ("src/d.txt", "one\n"),
];

/// The command each path was credited to.
fn credits(r: &Repo) -> Vec<(String, String)> {
    let events = r.events();
    let mut credits: Vec<(String, String)> = r
        .edits()
        .iter()
        .map(|edit| {
            let via = events.iter().find(|e| edit.detail["via"] == json!(e.id));
            let command = via.unwrap().detail["command"].as_str().unwrap();
            (edit.files[0].clone(), command.to_owned())
        })
        .collect();
    credits.sort();
    credits
}

#[test]
fn of_short_commands_whose_starts_are_read_late_the_nearest_changed_the_file() {
    // Codex runs one after the other, each for 50 ms, and a busy host reads each start 40 ms late:
    // every one of them could have written what the first wrote.
    let commands = [
        "node one.js",
        "node two.js",
        "node three.js",
        "npm run bundle",
        "sed -i s/one/two/ src/d.txt",
    ];
    let mut r = Repo::new(&LETTERS);
    let (session, t) = driven(&mut r);
    for (n, command) in commands.iter().enumerate() {
        let (at, call) = (t + 1000 + 100 * n as i64, format!("call-{n}"));
        starts(&mut r, session, at + 40, &call, command);
        ends(&mut r, session, at + 50, &call, false);
    }
    written(&r, "src/a.txt", "two\n", t + 1020);
    written(&r, "src/b.txt", "two\n", t + 1120);
    // After the last of them, by what it left running.
    written(&r, "src/c.txt", "two\n", t + 1900);
    // The third had just ended and the fourth starts first, but the fifth names it.
    written(&r, "src/d.txt", "two\n", t + 1255);
    assert_eq!(scan_now(&mut r), 4);
    let of = |path: &str, n: usize| (path.to_owned(), commands[n].to_owned());
    let nearest = [
        of("src/a.txt", 0),
        of("src/b.txt", 1),
        of("src/c.txt", 4),
        of("src/d.txt", 4),
    ];
    assert_eq!(credits(&r), nearest);
}

#[test]
fn of_commands_that_only_their_ends_tell_the_first_to_end_after_the_write_made_it() {
    // Hooks of a session without a start: nobody says when its first command began.
    for first in ["node one.js", "sed -i s/one/two/ src/a.txt"] {
        let commands = [first, "node two.js", "rm src/old.txt", "npm run bundle"];
        let mut r = Repo::new(&LETTERS);
        // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
        let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
        for (n, command) in commands.iter().enumerate() {
            r.command(SESSION, t + 100 + 80 * n as i64, command);
        }
        written(&r, "src/a.txt", "two\n", t + 60);
        written(&r, "src/b.txt", "two\n", t + 150);
        assert_eq!(scan_now(&mut r), 2);
        let of = |path: &str, n: usize| (path.to_owned(), commands[n].to_owned());
        assert_eq!(credits(&r), [of("src/a.txt", 0), of("src/b.txt", 1)]);
    }
}

#[test]
fn the_nearest_command_is_the_same_whichever_sessions_scan_finds_the_change() {
    for codex_first in [false, true] {
        let mut r = Repo::new(&LETTERS);
        let (claude, t) = driven(&mut r);
        let root = r.root.clone();
        let codex = codex_beside(&mut r, &root, t);
        let mut ran = |session: i64, command: &str, start: i64, end: i64| {
            starts(&mut r, session, t + start, command, command);
            ends(&mut r, session, t + end, command, false);
        };
        let mut both = [
            (claude, "npm test", 1000, 2000),
            (codex, "node one.js", 2140, 2200),
        ];
        if codex_first {
            both.reverse();
        }
        for (session, command, start, end) in both {
            ran(session, command, start, end);
        }
        // Codex had begun; its start was read 40 ms late.
        written(&r, "src/a.txt", "two\n", t + 2120);
        assert_eq!(scan_now(&mut r), 1, "{codex_first}");
        let of_codex = [("src/a.txt".to_owned(), "node one.js".to_owned())];
        assert_eq!(credits(&r), of_codex, "{codex_first}");
    }
}

#[test]
fn a_command_whose_start_is_read_late_keeps_its_file_and_one_that_reads_it_takes_none() {
    let mut r = Repo::new(&LETTERS);
    let (claude, t) = driven(&mut r);
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    let mut ran = |session: i64, command: &str, start: i64, end: i64| {
        starts(&mut r, session, t + start, command, command);
        ends(&mut r, session, t + end, command, false);
    };
    ran(claude, "node gen.js", 1000, 1500);
    ran(claude, "cat src/b.txt", 1520, 1530);
    ran(claude, "npm test", 2000, 4000);
    // It wrote its file at 2100, and the host read the line of its start 300 ms later.
    ran(codex, "sed -i s/one/two/ src/a.txt", 2400, 2410);
    written(&r, "src/a.txt", "two\n", t + 2100);
    written(&r, "src/b.txt", "two\n", t + 1400);
    assert_eq!(scan_now(&mut r), 2);
    let of = |path: &str, command: &str| (path.to_owned(), command.to_owned());
    let made = [
        of("src/a.txt", "sed -i s/one/two/ src/a.txt"),
        of("src/b.txt", "node gen.js"),
    ];
    assert_eq!(credits(&r), made);
}

#[test]
fn a_session_that_ended_claims_no_later_change() {
    // As an import stores a past session: its commands are old, and another agent, or the person,
    // changed the tree after it. A command that never got an end does not run on either.
    for (call, ended_by) in [("git ls-files", true), ("npm run dev", false)] {
        let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
        let (session, t) = driven(&mut r);
        starts(&mut r, session, t + 1000, "call-1", call);
        if ended_by {
            ends(&mut r, session, t + 1200, "call-1", false);
        }
        r.j.db_for_tests()
            .execute(
                "UPDATE sessions SET state='ended', ended=?2 WHERE id=?1",
                [session, t + 1500],
            )
            .unwrap();
        written(&r, "data/expenses.json", MONTHLY, t + 9_000);
        assert_eq!(scan_now(&mut r), 0, "{call}");
        assert!(r.edits().is_empty(), "{:?}", r.edits());
        assert_eq!(
            r.versions("data/expenses.json"),
            0,
            "a later scan can still name it"
        );
    }
}

#[test]
fn a_change_that_no_command_that_ran_can_have_made_is_no_commands() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (session, t) = driven(&mut r);
    starts(&mut r, session, t + 1000, "call-curl", CURL);
    written(&r, "data/expenses.json", MONTHLY, t + 1200);
    ends(&mut r, session, t + 1500, "call-curl", true);
    assert_eq!(scan_now(&mut r), 0);
    assert!(r.edits().is_empty(), "{:?}", r.edits());
    assert_eq!(
        r.versions("data/expenses.json"),
        0,
        "nothing is stored for it yet"
    );
    // A command that started well after the write ran and ended: it did not make the change.
    starts(&mut r, session, t + 5000, "call-ls", "ls data");
    ends(&mut r, session, t + 5200, "call-ls", false);
    assert_eq!(scan_now(&mut r), 0);
    assert!(r.edits().is_empty(), "{:?}", r.edits());
}

#[test]
fn of_two_commands_hooks_report_at_their_end_the_second_that_wrote_is_the_via() {
    // Claude Code's hooks report a command once it ended: it ran from the session's previous
    // event until then.
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    r.start(SESSION, t);
    r.command(SESSION, t + 1000, "npm test");
    written(&r, "data/expenses.json", MONTHLY, t + 2200);
    r.command(SESSION, t + 2400, SED);
    // The scan of npm test runs first and finds the sed's change.
    assert_eq!(scan_now(&mut r), 1);
    let (edit, command) = credited(&r, "data/expenses.json");
    assert_eq!(command.unwrap().detail["command"], SED);
    assert_eq!(edit.at, t + 2400);
}

// Two agents in one tree: a change is of the command whose run holds the file's time, whichever
// session's scan finds it first (section 4.8).

const NOTE: &str = "lemonade-host note --key total --value cents; sleep 5";

/// A driven Codex session in the folder `cwd` that started with the one of `driven`.
fn codex_beside(r: &mut Repo, cwd: &Path, t: i64) -> i64 {
    let id =
        r.j.driven_create(&lemonade_host::session::DrivenSession {
            cwd,
            actor: "codex",
            agent_session: Some("0199a1b2-1111-7222-8333-444455556666"),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at: t,
        })
        .unwrap();
    let text = "Write the bus pass as monthly".to_owned();
    r.j.driven_facts(id, t + 20, &[Fact::Prompt { id: None, text }])
        .unwrap();
    id
}

/// The session and the command of each edit of `path`, with the other sessions it names.
fn told(r: &Repo, path: &str) -> Vec<(i64, String, Value)> {
    let events = r.events();
    let edits = r.edits().into_iter().filter(|e| e.files == [path]);
    edits
        .map(|e| {
            let via = events
                .iter()
                .find(|c| Some(c.id) == e.detail["via"].as_i64());
            let command = via.unwrap().detail["command"].as_str().unwrap().to_owned();
            assert_eq!(e.actor == "codex", via.unwrap().actor == "codex");
            assert_eq!(e.session, via.unwrap().session);
            (e.session, command, e.detail["others"].clone())
        })
        .collect()
}

#[test]
fn a_change_of_another_sessions_command_is_not_of_the_one_that_ended_before_it() {
    // The evidence run (2026-12-22): the scan of Claude Code's command, which had ended 0.3 s
    // before, came before that of the sed of Codex.
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (claude, t) = driven(&mut r);
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    starts(&mut r, claude, t + 1000, "call-note", NOTE);
    ends(&mut r, claude, t + 2000, "call-note", false);
    starts(&mut r, codex, t + 2030, "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 2300);
    ends(&mut r, codex, t + 2430, "call-sed", false);
    assert_eq!(scan_now(&mut r), 1);
    let one = [(codex, SED.to_owned(), json!([claude]))];
    assert_eq!(told(&r, "data/expenses.json"), one);
    assert_eq!(scan_now(&mut r), 0);
}

#[test]
fn a_change_of_another_session_is_told_once_when_that_session_has_no_scan_waiting() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (claude, t) = driven(&mut r);
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    // The scan of the sed runs while the sed waits, and finds nothing.
    starts(&mut r, claude, t + 1000, "call-note", NOTE);
    starts(&mut r, codex, t + 1500, "call-sed", SED);
    assert_eq!(scan_now(&mut r), 0);
    ends(&mut r, claude, t + 2000, "call-note", false);
    written(&r, "data/expenses.json", MONTHLY, t + 2300);
    // Only the scan of the other command is due: nothing is lost, and nothing is told twice.
    assert_eq!(scan_now(&mut r), 1);
    let one = [(codex, SED.to_owned(), json!([claude]))];
    assert_eq!(told(&r, "data/expenses.json"), one);
    ends(&mut r, codex, t + 2430, "call-sed", false);
    assert_eq!(scan_now(&mut r), 0);
    assert_eq!(told(&r, "data/expenses.json"), one);
}

#[test]
fn of_two_sessions_whose_commands_run_the_one_that_names_the_file_changed_it() {
    // Claude Code's command is still at work, and started last.
    let mut r = Repo::new(&[
        ("data/expenses.json", EXPENSES),
        ("data/report.txt", "one\n"),
        ("data/total.txt", "one\n"),
    ]);
    let (claude, t) = driven(&mut r);
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    let sed = format!("cd data && {}", SED.replace("data/", ""));
    starts(&mut r, codex, t + 1000, "call-sed", &sed);
    starts(&mut r, claude, t + 1100, "call-test", "npm test");
    written(&r, "data/expenses.json", MONTHLY, t + 1300);
    // Neither names this one: it is the change of the session whose scan finds it.
    written(&r, "data/report.txt", "two\n", t + 1300);
    ends(&mut r, codex, t + 1430, "call-sed", false);
    // Only the run of Claude Code's command holds this one.
    written(&r, "data/total.txt", "two\n", t + 3000);
    assert_eq!(scan_now(&mut r), 3);
    let sessions = |path: &str| {
        let told = told(&r, path);
        told.into_iter().map(|t| (t.0, t.1)).collect::<Vec<_>>()
    };
    assert_eq!(sessions("data/expenses.json"), [(codex, sed.clone())]);
    assert_eq!(sessions("data/report.txt"), [(codex, sed)]);
    let test = (claude, "npm test".to_owned());
    assert_eq!(sessions("data/total.txt"), [test]);
}

#[test]
fn a_change_after_every_command_ended_is_of_the_last_that_ended() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (claude, t) = driven(&mut r);
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    starts(&mut r, claude, t + 1000, "call-note", NOTE);
    ends(&mut r, claude, t + 2000, "call-note", false);
    starts(&mut r, codex, t + 2030, "call-gen", "node gen.js &");
    ends(&mut r, codex, t + 2430, "call-gen", false);
    written(&r, "data/expenses.json", MONTHLY, t + 2900);
    assert_eq!(scan_now(&mut r), 1);
    assert_eq!(told(&r, "data/expenses.json")[0].0, codex);
}

#[test]
fn a_write_of_another_session_that_only_its_start_hook_reported_waits_for_that_command() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    // No file time of the test stands on a whole second: that would say that the disk keeps no parts.
    let t = (real_now() - 60_000) / 1_000 * 1_000 + 7;
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    r.start(SESSION, t);
    prompt(&mut r, SESSION, t + 10);
    starts(&mut r, codex, t + 1000, "call-note", NOTE);
    ends(&mut r, codex, t + 2000, "call-note", false);
    // Claude Code in a terminal: no event names its sed before the sed ended.
    hooked(&mut r, t + 2030, "PreToolUse", "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 2300);
    assert_eq!(scan_now(&mut r), 0, "{:?}", r.edits());
    hooked(&mut r, t + 9000, "PostToolUse", "call-sed", SED);
    assert_eq!(scan_now(&mut r), 1);
    let (_, command) = credited(&r, "data/expenses.json");
    let command = command.unwrap();
    assert_eq!(command.detail["command"], SED);
    assert_ne!(command.session, codex);
}

#[test]
fn a_file_another_sessions_command_deleted_is_its_deletion() {
    // More files than a scan reads: the ones past them are counted for the command alone.
    let names: Vec<String> = (0..520).map(|n| format!("data/old/f{n:03}.txt")).collect();
    let files: Vec<(&str, &str)> = names.iter().map(|n| (n.as_str(), "old\n")).collect();
    let mut r = Repo::new(&files);
    r.put("data/keep.txt", "keep\n");
    let (claude, t) = driven(&mut r);
    let root = r.root.clone();
    let codex = codex_beside(&mut r, &root, t);
    starts(&mut r, claude, t + 1000, "call-note", NOTE);
    ends(&mut r, claude, t + 2000, "call-note", false);
    let remove = "rm -r data/old";
    starts(&mut r, codex, t + 2030, "call-rm", remove);
    fs::remove_dir_all(r.path("data/old")).unwrap();
    let at = std::time::UNIX_EPOCH + Duration::from_millis((t + 2300) as u64);
    set_dir_time(&r.path("data"), at);
    ends(&mut r, codex, t + 2430, "call-rm", false);
    let stored = scan_now(&mut r);
    assert!(stored > 400, "{stored}");
    let edits = told(&r, "data/old/f000.txt");
    assert_eq!(edits, [(codex, remove.to_owned(), json!([claude]))]);
    let sql = "SELECT e.session, COUNT(DISTINCT v.path) FROM versions v
               JOIN events e ON e.id=v.event WHERE v.missing=1 GROUP BY e.session";
    let count: Vec<(i64, i64)> =
        r.j.db_for_tests()
            .prepare(sql)
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
    assert_eq!(count, [(codex, 520)]);
}

#[test]
fn a_command_in_another_tree_of_the_workspace_takes_no_change() {
    let mut r = Repo::new(&[("data/expenses.json", EXPENSES)]);
    let (claude, t) = driven(&mut r);
    let other = r.root.parent().unwrap().join("wt");
    let add = [
        "worktree",
        "add",
        "-q",
        "-b",
        "side",
        other.to_str().unwrap(),
    ];
    git(&r.root, &add);
    let codex = codex_beside(&mut r, &other, t);
    let trees = "SELECT COUNT(DISTINCT workspace), COUNT(DISTINCT tree) FROM sessions";
    let count: (i64, i64) =
        r.j.db_for_tests()
            .query_row(trees, [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
    assert_eq!(count, (1, 2));
    starts(&mut r, claude, t + 1000, "call-gen", "node gen.js");
    ends(&mut r, claude, t + 2000, "call-gen", false);
    // It runs when the file of the main folder changes, and names a file of that path.
    starts(&mut r, codex, t + 2030, "call-sed", SED);
    written(&r, "data/expenses.json", MONTHLY, t + 2300);
    ends(&mut r, codex, t + 2430, "call-sed", false);
    assert_eq!(scan_now(&mut r), 1);
    let one = [(claude, "node gen.js".to_owned(), Value::Null)];
    assert_eq!(told(&r, "data/expenses.json"), one);
}
