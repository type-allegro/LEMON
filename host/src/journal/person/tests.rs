use super::*;
use crate::{
    app::{
        App,
        callfile::{self, CallFile},
        store,
    },
    journal::call_method,
    standin::iso,
    transcript::{Env, Options, Transcripts, now_ms},
};
use serde_json::{Value, json};
use std::{process::Command, sync::Arc};

const HEAD: &str = "one\ntwo\nthree\n";

/// A project on screen: a git repository with one commit, and the journal of its host.
struct Desk {
    dir: tempfile::TempDir,
    host: tempfile::TempDir,
    root: PathBuf,
    shared: Shared,
    workspace: String,
    /// The time of the next look.
    now: std::cell::Cell<i64>,
}

fn git(root: &Path, args: &[&str]) {
    git_at(root, args, now_ms());
}

/// git at another time of its clock.
fn git_at(root: &Path, args: &[&str], at: i64) {
    let date = format!("@{} +0000", at / 1000);
    let out = Command::new("git")
        .env("GIT_AUTHOR_DATE", &date)
        .env("GIT_COMMITTER_DATE", &date)
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Person")
        .env("GIT_AUTHOR_EMAIL", "person@example.invalid")
        .env("GIT_COMMITTER_NAME", "Person")
        .env("GIT_COMMITTER_EMAIL", "person@example.invalid")
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {out:?}");
}

impl Desk {
    fn new() -> Desk {
        Desk::of(true)
    }

    fn of(with_git: bool) -> Desk {
        let (dir, host) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(host.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        let root = paths::canonicalize(dir.path()).unwrap().join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("a.txt"), HEAD).unwrap();
        fs::write(root.join("src/b.txt"), HEAD).unwrap();
        fs::write(root.join(".gitignore"), "*.log\n/made/\n").unwrap();
        if with_git {
            git(&root, &["init", "-q", "-b", "main"]);
            git(&root, &["config", "core.autocrlf", "false"]);
            git(&root, &["add", "-A"]);
            let before = now_ms() - 60 * 60_000;
            git_at(&root, &["commit", "-q", "-m", "Base"], before);
        }
        let shared = Shared::open(host.path());
        let opened = shared.with(|j| j.open_workspace(root.to_str().unwrap()));
        Desk {
            dir,
            host,
            root,
            shared,
            workspace: opened.unwrap().id,
            now: std::cell::Cell::new(now_ms()),
        }
    }

    fn put(&self, path: &str, text: &str) {
        fs::write(self.root.join(path), text).unwrap();
    }

    /// The looks of the next three seconds.
    fn look(&self) {
        for _ in 0..3 {
            self.now.set(self.now.get() + 1_000);
            look(&self.shared, &self.workspace, self.now.get());
            self.git_took_no_time();
        }
    }

    /// After a slow look the next one waits longer. The clock here stands still while git works, and
    /// only to start it takes a fifth of a second on some computers.
    fn git_took_no_time(&self) {
        if let Some(mut held) = self.shared.held.person.hold(&self.workspace)
            && let Some(place) = &mut held.place
            && let Some(files) = &mut place.files
        {
            files.next = files.next.min(self.now.get() + FILES_EVERY - SLACK);
        }
    }

    fn events(&self, kinds: &str) -> Vec<String> {
        let sql = format!(
            "SELECT actor || ': ' || summary FROM events WHERE kind IN ({kinds}) ORDER BY id"
        );
        let all = |c: &Connection| {
            let mut stmt = c.prepare(&sql).unwrap();
            let rows = stmt.query_map([], |r| r.get(0)).unwrap();
            rows.collect::<rusqlite::Result<Vec<String>>>().unwrap()
        };
        self.shared.with(|j| Ok(all(j.db()))).unwrap()
    }

    fn edits(&self) -> Vec<String> {
        self.events("'edit'")
    }

    fn value(&self, sql: &str) -> Value {
        let text: String = self
            .shared
            .with(|j| Ok(j.db().query_row(sql, [], |r| r.get(0)).unwrap()))
            .unwrap();
        serde_json::from_str(&text).unwrap()
    }

    fn call(&self, transcript: &Path) {
        let call = CallFile {
            v: callfile::VERSION,
            agent: "claude-code".to_owned(),
            conversation: "conversation-1".to_owned(),
            cwd: self.root.to_string_lossy().into_owned(),
            transcript: Some(transcript.to_string_lossy().into_owned()),
            config: None,
            process: None,
            called: now_ms() - 60_000,
            times: 1,
            by: callfile::By::Hook,
            joined: None,
        };
        callfile::write(self.host.path(), &call).unwrap();
        self.shared
            .with(|j| {
                j.transact(|c| store::put(c, &self.workspace, &call, 1))
                    .map_err(internal)
            })
            .unwrap();
    }
}

/// A called conversation of Claude Code and the host that reads it.
struct Talk<'a> {
    desk: &'a Desk,
    file: PathBuf,
    t: Transcripts,
    lines: Vec<Value>,
}

impl<'a> Talk<'a> {
    fn new(desk: &'a Desk) -> Talk<'a> {
        let file = desk.dir.path().join("transcript.jsonl");
        let env = Env {
            home: desk.dir.path().to_owned(),
            codex_home: desk.dir.path().join(".codex"),
            claude_dir: desk.dir.path().join(".claude"),
        };
        let options = Options {
            attach: false,
            ..Options::quiet()
        };
        let t = Transcripts::with_env(desk.host.path(), options, env);
        t.attend_by_hand(&Arc::new(App::new(true)));
        let mut talk = Talk {
            desk,
            file,
            t,
            lines: Vec::new(),
        };
        let prompt = json!({"role": "user", "content": "Work on the lists"});
        talk.say(json!({"type": "user", "message": prompt}), now_ms() - 5_000);
        desk.call(&talk.file);
        talk.read();
        talk
    }

    fn say(&mut self, mut line: Value, at: i64) {
        line["uuid"] = json!(format!("u{}", self.lines.len()));
        line["sessionId"] = json!("conversation-1");
        line["cwd"] = json!(self.desk.root);
        line["timestamp"] = json!(iso(at));
        self.lines.push(line);
        let text: String = self.lines.iter().map(|line| format!("{line}\n")).collect();
        fs::write(&self.file, text).unwrap();
    }

    fn asks(&mut self, id: &str, name: &str, input: Value) {
        let content = json!([{"type": "tool_use", "id": id, "name": name, "input": input}]);
        let message = json!({"id": format!("msg_{id}"), "role": "assistant",
            "model": "claude-opus-5-6", "content": content,
            "usage": {"input_tokens": 1, "output_tokens": 1}});
        self.say(json!({"type": "assistant", "message": message}), now_ms());
    }

    fn starts(&mut self, id: &str, name: &str) {
        let line = json!({"type": "call-started", "toolUseId": id, "name": name, "input": {}});
        self.say(line, now_ms());
    }

    fn ends(&mut self, id: &str) {
        let content = json!([{"type": "tool_result", "tool_use_id": id, "content": "ok"}]);
        let message = json!({"role": "user", "content": content});
        self.say(json!({"type": "user", "message": message}), now_ms());
    }

    fn read(&self) {
        self.t.pass(&self.desk.shared, true);
    }

    fn edit(&mut self, id: &str, old: &str, new: &str) {
        let path = self.desk.root.join("a.txt");
        let input = json!({"file_path": path, "old_string": old, "new_string": new});
        self.asks(id, "Edit", input);
        let text = fs::read_to_string(&path).unwrap();
        fs::write(&path, text.replace(old, new)).unwrap();
        self.ends(id);
        self.read();
    }
}

fn pause() {
    std::thread::sleep(std::time::Duration::from_millis(2 * SLACK as u64 + 20));
}

#[test]
fn what_was_there_before_the_first_look_is_no_event() {
    let desk = Desk::new();
    desk.put("a.txt", "one\ntwo\nthree\nfour\n");
    desk.put("new.txt", "new\n");
    desk.look();
    desk.look();
    assert_eq!(desk.events("'edit', 'commit'"), Vec::<String>::new());
}

#[test]
fn a_file_the_person_changed_is_one_edit_that_says_it_is_an_inference() {
    for with_git in [true, false] {
        let desk = Desk::of(with_git);
        desk.look();
        desk.put("a.txt", "one\n2\nthree\n");
        desk.look();
        desk.look();
        // Without git nobody knows what the file held before.
        let said = match with_git {
            true => "person: Saved a.txt (+1 -1)",
            false => "person: Saved a.txt (+3 -0)",
        };
        assert_eq!(desk.edits(), [said]);
        let confidence = desk.value("SELECT confidence FROM events WHERE kind='edit'");
        assert_eq!(confidence["level"], "likely");
        assert_eq!(confidence["reason"]["code"], "confidence.likely.person");
        desk.put("a.txt", "one\n2\n3\n");
        desk.look();
        assert_eq!(desk.edits()[1..], ["person: Saved a.txt (+1 -1)"]);
    }
}

#[test]
fn new_moved_and_removed_files_are_changes_and_ignored_ones_are_not() {
    let desk = Desk::new();
    desk.look();
    desk.put("src/new.txt", "new\n");
    desk.put("src/debug.log", "a line\n");
    fs::create_dir_all(desk.root.join("made")).unwrap();
    desk.put("made/out.txt", "made\n");
    fs::create_dir_all(desk.root.join("node_modules/x")).unwrap();
    desk.put("node_modules/x/index.js", "0\n");
    fs::create_dir_all(desk.root.join("docs/deep")).unwrap();
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved src/new.txt (+1 -0)"]);
    // The folder that was empty at the last look has a file now.
    desk.put("docs/deep/note.md", "note\n");
    desk.look();
    assert_eq!(
        desk.edits()[1..],
        ["person: Saved docs/deep/note.md (+1 -0)"]
    );
    fs::rename(desk.root.join("src/b.txt"), desk.root.join("src/c.txt")).unwrap();
    desk.look();
    assert_eq!(
        desk.edits()[2..],
        [
            "person: Deleted src/b.txt (-3)",
            "person: Saved src/c.txt (+3 -0)"
        ]
    );
}

#[test]
fn a_commit_is_told_once_and_a_move_to_an_older_one_is_none() {
    let desk = Desk::new();
    desk.look();
    desk.put("a.txt", "one\n2\nthree\n");
    git(&desk.root, &["commit", "-q", "-am", "Use a number"]);
    desk.look();
    desk.look();
    let commits = desk.events("'commit'");
    assert_eq!(commits.len(), 1, "{commits:?}");
    assert!(commits[0].starts_with("git: Committed "), "{commits:?}");
    assert!(commits[0].ends_with(": Use a number"), "{commits:?}");
    // The file was written before git had it.
    assert_eq!(desk.edits(), ["person: Saved a.txt (+1 -1)"]);
    git(&desk.root, &["checkout", "-q", "-b", "old", "HEAD~1"]);
    desk.look();
    git(&desk.root, &["checkout", "-q", "main"]);
    desk.look();
    assert_eq!(desk.events("'commit'"), commits);
    assert_eq!(desk.edits().len(), 1, "git changed the file, nobody else");
    // The next change is the person's again.
    desk.put("a.txt", "one\n2\n3\n");
    desk.look();
    assert_eq!(desk.edits()[1..], ["person: Saved a.txt (+1 -1)"]);
}

#[test]
fn the_first_commit_of_a_repository_is_told() {
    let desk = Desk::of(false);
    git(&desk.root, &["init", "-q", "-b", "main"]);
    desk.look();
    git(&desk.root, &["add", "-A"]);
    git(&desk.root, &["commit", "-q", "-m", "Begin"]);
    desk.look();
    let commits = desk.events("'commit'");
    assert_eq!(commits.len(), 1, "{commits:?}");
    assert_eq!(desk.edits(), Vec::<String>::new());
}

impl Desk {
    /// The host was killed, and another one looks `away` ms later.
    fn next_host(&self, away: i64) -> Shared {
        self.now.set(self.now.get() + away);
        Shared::open(self.host.path())
    }

    fn look_of(&self, shared: &Shared) {
        for _ in 0..3 {
            self.now.set(self.now.get() + 1_000);
            look(shared, &self.workspace, self.now.get());
        }
    }

    fn commit(&self, text: &str, subject: &str) {
        self.put("a.txt", text);
        git(&self.root, &["commit", "-q", "-am", subject]);
    }

    fn subjects(&self) -> Vec<String> {
        let events = self.events("'commit'");
        let subject = |event: &String| {
            let (actor, rest) = event.split_once(": ").unwrap();
            format!("{actor}: {}", rest.split_once(": ").unwrap().1)
        };
        events.iter().map(subject).collect()
    }
}

#[test]
fn a_commit_made_while_a_killed_host_was_away_is_told_by_the_next_one() {
    let desk = Desk::new();
    desk.look();
    desk.commit("1\n", "One");
    desk.look();
    desk.commit("2\n", "Two");
    let next = desk.next_host(5_000);
    desk.look_of(&next);
    assert_eq!(desk.subjects(), ["git: One", "git: Two"]);
    desk.look_of(&desk.next_host(5_000));
    assert_eq!(desk.subjects().len(), 2, "and nobody tells one twice");
    // The window was closed for a while: that is the person's own time.
    desk.commit("3\n", "Three");
    let next = desk.next_host(10 * 60_000);
    desk.look_of(&next);
    assert_eq!(desk.subjects().len(), 2);
    desk.commit("4\n", "Four");
    desk.look_of(&next);
    assert_eq!(desk.subjects()[2..], ["git: Four"]);
}

#[test]
fn a_host_that_looks_for_long_says_so() {
    let desk = Desk::new();
    desk.look();
    desk.now.set(desk.now.get() + 10 * 60_000);
    desk.look();
    desk.commit("1\n", "One");
    desk.look_of(&desk.next_host(5_000));
    assert_eq!(desk.subjects(), ["git: One"]);
}

#[test]
fn a_commit_of_a_conversation_is_told_however_long_no_host_ran() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    desk.look();
    talk.asks("t1", "Bash", json!({"command": "git commit -qam One"}));
    talk.starts("t1", "Bash");
    desk.commit("1\n", "One");
    talk.ends("t1");
    let next = desk.next_host(10 * 60_000);
    desk.look_of(&next);
    assert_eq!(
        desk.subjects(),
        Vec::<String>::new(),
        "its transcript says whose it is"
    );
    talk.t.pass(&next, true);
    desk.look_of(&next);
    assert_eq!(desk.subjects(), ["claude-code: One"]);
}

#[test]
fn a_commit_before_the_first_look_at_a_called_project_is_told() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    talk.asks("t1", "Bash", json!({"command": "git commit -qam One"}));
    talk.starts("t1", "Bash");
    desk.commit("1\n", "One");
    talk.ends("t1");
    talk.read();
    desk.look();
    assert_eq!(
        desk.subjects(),
        ["claude-code: One"],
        "and none from before the call"
    );
}

#[test]
fn a_log_that_was_cleaned_meanwhile_tells_no_history() {
    let desk = Desk::new();
    desk.commit("1\n", "One");
    desk.look();
    desk.commit("2\n", "Two");
    git(&desk.root, &["reflog", "expire", "--expire=now", "--all"]);
    let next = desk.next_host(5_000);
    desk.look_of(&next);
    assert_eq!(desk.subjects(), Vec::<String>::new());
    desk.commit("3\n", "Three");
    desk.look_of(&next);
    assert_eq!(desk.subjects(), ["git: Three"]);
}

#[test]
fn a_file_saved_and_committed_at_once_is_the_persons_edit_after_a_checkout_too() {
    let desk = Desk::new();
    git(&desk.root, &["checkout", "-q", "-b", "topic"]);
    desk.look();
    desk.commit("1\n", "One");
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved a.txt (+1 -3)"]);
}

fn moved(what: &str, sha: &str, made: i64, moved: i64) -> Move {
    Move {
        sha: sha.to_owned(),
        made,
        moved,
        what: what.to_owned(),
        subject: format!("Subject {sha}"),
        refs: String::new(),
    }
}

#[test]
fn an_amended_commit_and_the_steps_of_a_rebase_are_left_out() {
    let mut moves = vec![
        moved(
            "rebase (finish): returning to refs/heads/topic",
            "f",
            90,
            90,
        ),
        moved("rebase (pick): Two", "f", 90, 90),
        moved("rebase (pick): One", "e", 89, 89),
        moved("rebase (start): checkout main", "a", 10, 88),
        moved("checkout: moving from main to topic", "d", 50, 80),
        moved("commit (amend): Better", "c", 70, 70),
        moved("commit: Worse", "b", 60, 60),
        moved("commit: Before", "a", 10, 10),
    ];
    moves[0].refs = "HEAD -> topic".to_owned();
    let told: Vec<(String, String)> = made(&moves, 7)
        .into_iter()
        .map(|commit| (commit.sha, commit.refs))
        .collect();
    let expected = [("c", "HEAD -> main"), ("f", "HEAD -> topic")];
    let expected = expected.map(|(sha, refs)| (sha.to_owned(), refs.to_owned()));
    assert_eq!(told, expected);
}

#[test]
fn a_change_while_an_agents_call_runs_is_not_the_persons() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    desk.look();
    talk.asks("t1", "Bash", json!({"command": "make lists"}));
    talk.starts("t1", "Bash");
    pause();
    desk.put("src/b.txt", "one\n");
    talk.read();
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new(), "it runs");
    talk.ends("t1");
    talk.read();
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new(), "it ran");
    pause();
    desk.put("a.txt", "one\n");
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved a.txt (+0 -2)"]);
}

/// The person changes a file and then lets the command run that waited.
#[test]
fn a_change_while_a_call_waits_for_an_answer_is_the_persons() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    desk.look();
    talk.asks("t1", "Bash", json!({"command": "ls"}));
    talk.read();
    pause();
    desk.put("a.txt", "one\n");
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new(), "nobody can say yet");
    pause();
    talk.starts("t1", "Bash");
    talk.ends("t1");
    talk.read();
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved a.txt (+0 -2)"]);
}

#[test]
fn an_edit_of_the_person_between_two_edits_of_an_agent_has_its_own_lines() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    desk.look();
    talk.edit("t1", "one", "1");
    pause();
    desk.look();
    desk.put("a.txt", "1\nzwei\nthree\n");
    desk.look();
    pause();
    talk.edit("t2", "three", "3");
    desk.look();
    assert_eq!(
        desk.edits(),
        [
            "claude-code: Edited a.txt (+1 -1)",
            "person: Saved a.txt (+1 -1)",
            "claude-code: Edited a.txt (+1 -1)",
        ]
    );
    let blame = desk
        .shared
        .with(|j| j.blame(&desk.workspace, "", "a.txt", "1\nzwei\n3\n"))
        .unwrap();
    let actors: Vec<&str> = blame.ranges.iter().map(|r| r.actor.as_str()).collect();
    assert_eq!(actors, ["claude-code", "person", "claude-code"]);
}

/// The person saves a file, and an agent writes it right after that: the look that found the save would read
/// what the agent wrote.
#[test]
fn what_an_agent_writes_right_after_a_save_is_not_the_persons() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    desk.look();
    desk.put("a.txt", "one\nzwei\nthree\n");
    let saved = now_ms();
    if let Some(mut held) = desk.shared.held.person.hold(&desk.workspace) {
        held.place.as_mut().unwrap().files.as_mut().unwrap().next = 0;
    }
    let look_at = |now| look(&desk.shared, &desk.workspace, now);
    look_at(saved + SLACK);
    pause();
    let path = desk.root.join("a.txt");
    talk.asks(
        "t1",
        "Edit",
        json!({"file_path": path, "old_string": "three", "new_string": "3"}),
    );
    talk.read();
    desk.put("a.txt", "one\nzwei\n3\n");
    look_at(saved + SETTLE + SLACK);
    assert_eq!(desk.edits(), Vec::<String>::new(), "nobody knows yet");
    talk.ends("t1");
    talk.read();
    for seconds in 2..5 {
        look_at(saved + seconds * 1_000);
    }
    let told = desk.edits();
    let its = "claude-code: Edited a.txt";
    assert!(told.len() == 1 && told[0].starts_with(its), "{told:?}");
}

/// Something of the person goes on writing a file, a log for one: it is told once it rests.
#[test]
fn a_file_that_something_goes_on_writing_is_told_once_it_rests() {
    let desk = Desk::new();
    desk.look();
    desk.now.set(now_ms());
    if let Some(mut held) = desk.shared.held.person.hold(&desk.workspace) {
        held.place.as_mut().unwrap().files.as_mut().unwrap().next = 0;
    }
    let mut told = Vec::new();
    for seconds in 1..=16_usize {
        // The last write is a twentieth of a second old at each look.
        let now = desk.now.get() + 1_000;
        desk.now.set(now);
        if seconds <= 12 {
            desk.put("a.txt", &"one\n".repeat(seconds));
            let path = desk.root.join("a.txt");
            let file = fs::File::options().write(true).open(path).unwrap();
            let at = std::time::Duration::from_millis(now as u64 - 50);
            file.set_modified(std::time::UNIX_EPOCH + at).unwrap();
        }
        look(&desk.shared, &desk.workspace, now);
        told.push(desk.edits().len());
    }
    assert_eq!(told[..12], [0; 12]);
    assert_eq!(desk.edits(), ["person: Saved a.txt (+11 -2)"]);
}

/// The host reads a line of the agent later than it finds the file.
#[test]
fn a_transcript_that_is_not_read_yet_holds_a_change_back() {
    let desk = Desk::new();
    let mut talk = Talk::new(&desk);
    desk.look();
    talk.asks("t1", "Bash", json!({"command": "make lists"}));
    desk.put("src/b.txt", "one\n");
    talk.ends("t1");
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new());
    talk.read();
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new());
}

/// The look before a turn (docs/extension.md section 4.8) can store the file first.
#[test]
fn a_change_that_was_stored_without_an_event_is_still_told() {
    let desk = Desk::new();
    desk.look();
    desk.put("a.txt", "one\n2\nthree\n");
    desk.shared
        .with(|j| {
            j.transact(|c| {
                for text in [HEAD, "one\n2\nthree\n"] {
                    let (hash, text) = (rows::sha256(text.as_bytes()), Some(text));
                    let (ws, missing) = (&desk.workspace, Some(false));
                    rows::store_version(c, ws, "", "a.txt", text, &hash, missing, None)?;
                }
                Ok(())
            })
            .map_err(internal)
        })
        .unwrap();
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved a.txt (+1 -1)"]);
    let versions = "SELECT json_group_array(event IS NULL) FROM versions";
    assert_eq!(desk.value(versions), json!([1, 0]));
}

#[test]
fn what_lemon_writes_is_not_looked_at_before_it_is_stored() {
    let desk = Desk::new();
    desk.look();
    let away = keep_away(&desk.shared, &desk.workspace);
    desk.put("a.txt", "LEMON's\n");
    pause();
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new());
    // Another project is looked at meanwhile, and the next one that writes here waits.
    assert!(desk.shared.held.person.hold("another").is_some());
    std::thread::scope(|s| {
        let next = s.spawn(|| drop(keep_away(&desk.shared, &desk.workspace)));
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!next.is_finished());
        drop(away);
        next.join().unwrap();
    });
    // Nobody stored it here, so it is the person's: the look goes on where it was.
    desk.look();
    assert_eq!(desk.edits().len(), 1);
}

#[test]
fn a_look_at_a_project_that_did_not_change_starts_no_git() {
    let desk = Desk::new();
    desk.look();
    let before = super::super::sources::started();
    for _ in 0..10 {
        desk.look();
    }
    assert_eq!(super::super::sources::started(), before);
}

#[test]
fn the_editors_save_and_the_look_tell_one_change_once() {
    let desk = Desk::new();
    desk.look();
    let text = "one\n2\nthree\n";
    desk.put("a.txt", text);
    let save = json!({"source": "vscode",
        "payload": {"root": desk.root, "path": "a.txt", "text": text}});
    call_method(&desk.shared, "journal.record", &save, now_ms()).unwrap();
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved a.txt (+1 -1)"]);
}

/// Connect writes the settings of an agent in the project, and Disconnect takes them back.
#[test]
fn what_connect_writes_is_not_the_persons() {
    let desk = Desk::new();
    desk.look();
    let (before, after) = (HEAD, "one\ntwo\nthree\nlemon\n");
    let sha = |text: &str| rows::sha256(text.as_bytes());
    let folder = desk.host.path().join("connect/claude-code");
    fs::create_dir_all(&folder).unwrap();
    let record = json!({"path": desk.root.join("a.txt"), "existed": true,
        "beforeSha256": sha(before), "afterSha256": sha(after)});
    fs::write(folder.join("a.json"), record.to_string()).unwrap();
    for text in [after, before] {
        desk.put("a.txt", text);
        desk.look();
        assert_eq!(desk.edits(), Vec::<String>::new());
    }
    desk.put("a.txt", "one\ntwo\nthree\nlemon\nmine\n");
    desk.look();
    assert_eq!(desk.edits().len(), 1, "what the person adds to it is");
}

/// The look comes by while another program has the file, or the record of what Connect wrote.
#[cfg(windows)]
#[test]
fn a_change_whose_file_is_held_is_told_by_a_later_look() {
    use crate::journal::hold_for;
    let desk = Desk::new();
    desk.look();
    pause();
    desk.put("a.txt", "one\n2\nthree\n");
    let other = hold_for(&desk.root.join("a.txt"), 3_000);
    desk.look();
    assert!(!other.is_finished(), "it was held meanwhile");
    assert!(desk.edits().is_empty());
    other.join().unwrap();
    desk.look();
    assert_eq!(desk.edits().len(), 1, "{:?}", desk.edits());

    let sha = |text: &str| rows::sha256(text.as_bytes());
    let (before, after) = ("one\n2\nthree\n", "one\nof LEMON\nthree\n");
    let folder = desk.host.path().join("connect/claude-code");
    fs::create_dir_all(&folder).unwrap();
    let record = folder.join("held.json");
    let text = json!({"path": desk.root.join("a.txt"), "existed": true,
        "beforeSha256": sha(before), "afterSha256": sha(after)});
    fs::write(&record, text.to_string()).unwrap();
    pause();
    desk.put("a.txt", after);
    let other = hold_for(&record, 6_000);
    desk.look();
    assert!(!other.is_finished(), "it was held meanwhile");
    other.join().unwrap();
    desk.look();
    assert_eq!(desk.edits().len(), 1, "{:?}", desk.edits());
}

/// Cursor's transcript has no times: its hooks tell when a call ran.
#[test]
fn a_change_while_a_call_of_cursor_runs_is_not_the_persons() {
    let desk = Desk::new();
    desk.look();
    let hook = |name: &str| {
        let payload = json!({"conversation_id": "cursor-1", "hook_event_name": name,
            "workspace_roots": [desk.root], "generation_id": "g1", "tool_name": "Shell",
            "tool_use_id": "c1", "tool_input": {"command": "make lists"}, "prompt": "Make them"});
        let doc = json!({"v": 1, "source": "cursor", "phase": "post", "at": now_ms(), "pid": 1,
            "cwd": desk.root, "files": [], "payload": payload});
        let doc = serde_json::from_value(doc).unwrap();
        let told = desk.shared.with(|j| Ok(j.ingest_document(&doc, None)));
        told.unwrap().unwrap();
    };
    hook("beforeSubmitPrompt");
    hook("preToolUse");
    pause();
    desk.put("a.txt", "one\n");
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new(), "it runs");
    pause();
    hook("postToolUse");
    desk.look();
    assert_eq!(desk.edits(), Vec::<String>::new(), "it ran");
    pause();
    desk.put("src/b.txt", "one\n");
    desk.look();
    assert_eq!(desk.edits(), ["person: Saved src/b.txt (+0 -2)"]);
}
