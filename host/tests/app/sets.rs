//! What each task changed in a day (docs/desktop.md sections 12.7 to 12.9): `app.changes`, the scope
//! `{ task, since, until }` of the lists and of an undo, and the files other work changed too. In every
//! case the page, the lines and the undo have the same numbers.
use crate::{
    events::Room,
    support::{Rig, text},
};
use lemonade_host::{
    api::ErrorKind,
    app::{callfile::CallFile, changes::shared},
    changes,
    revert::{self, Reverts},
    transcript::now_ms,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::Command,
    sync::Arc,
    time::{Duration, Instant},
};

pub const TEN: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";

/// `TEN` with other lines at some places.
pub fn ten(lines: &[(usize, &str)]) -> String {
    let mut all: Vec<&str> = TEN.lines().collect();
    for (line, text) in lines {
        all[line - 1] = text;
    }
    all.join("\n") + "\n"
}

/// A project on the day after somebody wrote its files.
pub struct Day {
    pub room: Room,
    reverts: Reverts,
    since: i64,
}

impl Day {
    pub fn new(files: &[(&str, &str)]) -> Day {
        let rig = Rig::new();
        rig.now.set(rig.now.get() - 60_000);
        let main = rig.repo("shop");
        let file = rig.file("claude-code", "c-1", &main);
        let project = rig.call(&file)["project"]["id"].clone();
        let project = project.as_str().unwrap().to_owned();
        let room = Room {
            rig,
            file,
            main,
            project,
        };
        let reverts = Reverts::new(&room.rig.root);
        // A conversation that works is paused for an undo.
        reverts.set_pauser(Arc::new(|_: i64, _: &str, _: Duration| Ok(())));
        let mut day = Day {
            room,
            reverts,
            since: 0,
        };
        for (path, text) in files {
            day.saves(path, Some(text));
        }
        day.since = day.room.rig.later(1_000);
        day
    }

    pub fn rig(&self) -> &Rig {
        &self.room.rig
    }

    /// Another conversation in the folder of the project.
    pub fn calls(&self, agent: &str, conversation: &str) -> CallFile {
        let file = self.rig().file(agent, conversation, &self.room.main);
        self.rig().call(&file);
        file
    }

    /// `Room::writes`. The engine tells a new file by when the disk says it was made, so one is not
    /// made before the real time.
    pub fn writes(&self, of: &CallFile, path: &str, content: Option<&str>) -> i64 {
        if content.is_some() && !Path::new(&of.cwd).join(path).exists() {
            let now = &self.rig().now;
            now.set(now.get().max(now_ms()));
        }
        self.room.writes(of, path, content)
    }

    /// The person saves a file in the editor.
    fn saves(&self, path: &str, text_: Option<&str>) -> i64 {
        let full = self.room.main.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        let content = text_.unwrap();
        fs::write(&full, content).unwrap();
        let at = self.rig().later(1_000);
        self.rig()
            .journal
            .with(|j| j.record_vscode(&text(&self.room.main), path, content, at))
            .unwrap();
        at
    }

    fn reads(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.room.main.join(path)).ok()
    }

    fn engine(&self, method: &str, more: Value) -> Result<Value, lemonade_host::api::ApiError> {
        let mut params = json!({ "workspace": self.room.project });
        for (name, value) in more.as_object().unwrap() {
            params[name] = value.clone();
        }
        let (journal, now) = (&self.rig().journal, self.rig().now.get());
        if method.starts_with("changes.") {
            changes::call_method(journal, method, &params, now)
        } else {
            revert::call_method(&self.reverts, journal, method, &params, now)
        }
    }

    fn list(&self, scope: Value) -> Value {
        self.engine("changes.list", json!({ "scope": scope }))
            .unwrap()
    }

    fn file(&self, scope: Value, path: &str) -> Value {
        self.engine("changes.file", json!({ "scope": scope, "path": path }))
            .unwrap()
    }

    fn preview(&self, target: Value) -> Value {
        self.engine("revert.preview", json!({ "target": target }))
            .unwrap()
    }

    pub fn undo(&self, target: Value) -> Value {
        self.rig().later(1_000);
        let preview = self.preview(target);
        assert_eq!(preview["ok"], true, "{}", preview["refusal"]);
        self.engine(
            "revert.apply",
            json!({ "preview": preview["id"], "digest": preview["digest"], "retire": [],
                    "change": self.rig().change() }),
        )
        .unwrap()
    }

    pub fn scope(&self, task: &str) -> Value {
        json!({ "task": task, "since": self.since })
    }

    /// The target of an undo of some files of a set.
    pub fn some(&self, task: &str, paths: &[&str]) -> Value {
        json!({ "kind": "files", "scope": self.scope(task), "paths": paths, "tree": "" })
    }

    /// `app.changes`, after the lines and the undo of each set were compared with it.
    fn changes(&self) -> Value {
        let answer = self.asked(None);
        for set in answer["sets"].as_array().unwrap() {
            self.agrees(set, None);
        }
        answer
    }

    /// The same at an earlier time.
    fn at(&self, until: i64) -> Value {
        let answer = self.asked(Some(until));
        for set in answer["sets"].as_array().unwrap() {
            self.agrees(set, Some(until));
        }
        answer
    }

    fn asked(&self, until: Option<i64>) -> Value {
        let mut params = json!({ "project": self.room.project, "since": self.since });
        if let Some(until) = until {
            params["until"] = json!(until);
        }
        self.rig().ok("app.changes", params)
    }

    fn agrees(&self, set: &Value, until: Option<i64>) {
        let mut scope = match &set["run"] {
            Value::Null => self.scope(set["task"].as_str().unwrap()),
            run => json!({ "run": run }),
        };
        if let Some(until) = until
            && set["run"].is_null()
        {
            scope["until"] = json!(until);
        }
        let list = self.list(scope.clone());
        for file in set["files"].as_array().unwrap() {
            let path = file["path"].as_str().unwrap();
            let shown = list["files"].as_array().unwrap();
            let shown = shown.iter().find(|f| f["path"] == path);
            let shown = shown.unwrap_or_else(|| panic!("{path} is not in the list of {scope}"));
            assert_eq!(&short(shown), file, "{scope}");
            assert_eq!(shown["reverted"].is_object(), set["reverted"] == true);
            let texts = self.file(scope.clone(), path);
            assert_eq!(&short(&texts), file, "{scope}");
            if set["reverted"] == true {
                continue;
            }
            if let (Some(base), Some(head)) =
                (texts["baseText"].as_str(), texts["headText"].as_str())
            {
                assert_eq!(counted(base, head), numbers(file), "{path} of {scope}");
            }
            let target = match &set["run"] {
                Value::Null => json!({ "kind": "file", "scope": scope, "path": path, "tree": "" }),
                run => json!({ "kind": "file", "run": run, "path": path, "tree": "" }),
            };
            if until.is_some() {
                continue;
            }
            let preview = self.preview(target);
            if preview["ok"] == false {
                // Only somebody else's lines stand in the way, and the refusal says whose.
                let refusal = &preview["refusal"];
                let code = refusal["code"].as_str().unwrap();
                assert!(
                    ["revert.refused.laterEdit", "revert.refused.betweenEdit"].contains(&code),
                    "{path} of {scope}: {refusal}"
                );
                assert!(refusal["args"]["actor"].is_string(), "{refusal}");
                continue;
            }
            let row = &preview["files"][0];
            let of = |side: &str| row[side]["text"].as_str().unwrap_or("").to_owned();
            assert_eq!(
                counted(&of("result"), &of("current")),
                numbers(file),
                "{path} of {scope}"
            );
        }
    }

    /// The sets in short: the track, its agents and its files.
    fn sets(&self) -> Vec<String> {
        said(&self.changes())
    }

    /// The files that no commit holds, in short.
    fn open(&self) -> Vec<String> {
        files(&self.changes()["files"])
    }

    fn step_of(&self, op: &str, step: &str) {
        let change = json!([{ "op": op, "step": step }]);
        self.room.plans(&self.room.file, "changes", change);
    }

    pub fn plan(&self, names: &[&str], replace: bool) {
        let list: Vec<Value> = names
            .iter()
            .map(|n| json!({ "id": n, "name": format!("Step {n}"), "size": 3, "after": [] }))
            .collect();
        let mut plan =
            json!({ "title": "Dates", "features": [{ "name": "Dates", "steps": list }] });
        if replace {
            plan["replace"] = json!("The person asked for something else");
        }
        self.room.plans(&self.room.file, "plan", plan);
    }
}

fn numbers(file: &Value) -> (i64, i64) {
    (
        file["added"].as_i64().unwrap(),
        file["removed"].as_i64().unwrap(),
    )
}

/// The lines added and removed between two texts, by their longest common part.
fn counted(old: &str, new: &str) -> (i64, i64) {
    let (a, b): (Vec<&str>, Vec<&str>) = (
        old.split_inclusive('\n').collect(),
        new.split_inclusive('\n').collect(),
    );
    let mut row = vec![0i64; b.len() + 1];
    for left in &a {
        let mut before = 0;
        for (n, right) in b.iter().enumerate() {
            let above = row[n + 1];
            row[n + 1] = if left == right {
                before + 1
            } else {
                above.max(row[n])
            };
            before = above;
        }
    }
    let same = row[b.len()];
    (
        i64::try_from(b.len()).unwrap() - same,
        i64::try_from(a.len()).unwrap() - same,
    )
}

/// What a file of `changes.list` says beside the page.
fn short(file: &Value) -> Value {
    json!({ "path": file["path"], "status": file["status"], "added": file["added"],
            "removed": file["removed"] })
}

fn files(list: &Value) -> Vec<String> {
    let list = list.as_array().unwrap().iter();
    list.map(|file| {
        let letter = &file["status"].as_str().unwrap()[..1];
        let (added, removed) = numbers(file);
        format!(
            "{letter} {} +{added} -{removed}",
            file["path"].as_str().unwrap()
        )
    })
    .collect()
}

fn said(answer: &Value) -> Vec<String> {
    let sets = answer["sets"].as_array().unwrap().iter();
    sets.map(|set| {
        let agents: Vec<&str> = (set["agents"].as_array().unwrap().iter())
            .map(|agent| agent.as_str().unwrap())
            .collect();
        let back = if set["reverted"] == true {
            " (back)"
        } else {
            ""
        };
        format!(
            "{} [{}] {}{back}",
            set["task"].as_str().unwrap(),
            agents.join(", "),
            files(&set["files"]).join("; ")
        )
    })
    .collect()
}

fn git(folder: &Path, at: i64, args: &[&str]) -> String {
    let when = format!("{} +0000", at.div_euclid(1000));
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(["-c", "core.autocrlf=false", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(folder)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_AUTHOR_DATE", &when)
        .env("GIT_COMMITTER_DATE", &when)
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "git {args:?}: {said}");
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

impl Day {
    /// The folder as a real repository whose first commit was made yesterday.
    fn in_git(files: &[(&str, &str)]) -> Day {
        let day = Day::new(files);
        let main = &day.room.main;
        fs::remove_dir_all(main.join(".git")).unwrap();
        let before = day.since - 30_000;
        git(main, before, &["init", "-q", "-b", "main"]);
        git(main, before, &["add", "-A"]);
        git(
            main,
            before,
            &["commit", "-q", "--allow-empty", "-m", "Start"],
        );
        day
    }

    /// A commit of these paths, which the journal gets to know.
    fn commits(&self, paths: &[&str], told: bool) -> (String, i64) {
        // Whole seconds, as git counts them.
        let at = (self.rig().later(2_000) / 1000 + 1) * 1000;
        self.rig().now.set(at);
        let main = &self.room.main;
        let mut add = vec!["add", "-A", "--"];
        add.extend(paths);
        git(main, at, &add);
        git(main, at, &["commit", "-q", "-m", "Work"]);
        let sha = git(main, at, &["rev-parse", "HEAD"]);
        if told {
            let files: Vec<String> = paths.iter().map(|p| (*p).to_owned()).collect();
            self.rig()
                .journal
                .with(|j| j.record_git(&text(main), &sha, "Work", "HEAD -> main", &files, at))
                .unwrap();
        }
        (sha, at)
    }
}

#[test]
fn a_day_of_two_agents_and_the_person_is_told_by_its_tasks() {
    let day = Day::new(&[("src/a.ts", TEN), ("src/b.ts", TEN), ("notes.md", "a\n")]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let first = day.room.prompts(one, "Change the first line");
    let second = day.room.prompts(&two, "Change the last line");
    day.writes(one, "src/a.ts", Some(&ten(&[(1, "one")])));
    day.room
        .writes(&two, "src/a.ts", Some(&ten(&[(1, "one"), (10, "ten")])));
    day.room
        .writes(&two, "src/b.ts", Some(&ten(&[(5, "five")])));
    let saved = day.saves("notes.md", Some("a\nb\nc\n"));
    assert_eq!(
        day.sets(),
        [
            "own [] m notes.md +2 -0".to_owned(),
            format!("prompt:{second} [codex] m src/a.ts +1 -1; m src/b.ts +1 -1"),
            format!("prompt:{first} [claude-code] m src/a.ts +1 -1"),
        ]
    );
    let changes = day.changes();
    assert_eq!(changes["sets"][0]["at"], saved);
    assert_eq!(changes["sets"][0]["run"], Value::Null);
    assert_eq!(
        files(&changes["files"]),
        ["m notes.md +2 -0", "m src/a.ts +2 -2", "m src/b.ts +1 -1"],
        "what both did to the file, once"
    );
    // Each task has its own lines, although the other changed the file after or before it.
    let of = |event: i64| day.file(day.scope(&format!("prompt:{event}")), "src/a.ts");
    assert_eq!(of(first)["headText"], ten(&[(1, "one")]));
    assert_eq!(of(second)["baseText"], ten(&[(1, "one")]));
    // The filters of the other scopes.
    let mut asked = json!({ "scope": day.scope("own"), "who": "claude-code" });
    let none = day.engine("changes.list", asked.clone()).unwrap();
    assert_eq!(none["files"], json!([]));
    asked["who"] = json!("you");
    let mine = day.engine("changes.list", asked).unwrap();
    assert_eq!(files(&mine["files"]), ["m notes.md +2 -0"]);
}

#[test]
fn several_edits_of_a_file_count_as_one_change() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let task = format!("prompt:{}", day.room.prompts(one, "Change it"));
    day.writes(one, "a.ts", Some(&ten(&[(1, "x")])));
    day.writes(one, "a.ts", Some(&ten(&[(1, "y")])));
    day.writes(one, "b.ts", Some(&ten(&[(1, "x")])));
    day.writes(one, "b.ts", Some(TEN));
    assert_eq!(day.sets(), [format!("{task} [claude-code] m a.ts +1 -1")]);
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
    let list = day.list(day.scope(&task));
    assert_eq!(
        list["files"].as_array().unwrap().len(),
        1,
        "b.ts ends as it began"
    );
    // What another task did in between is no part of it.
    let other = format!("prompt:{}", day.room.prompts(&two, "The middle"));
    day.room
        .writes(&two, "a.ts", Some(&ten(&[(1, "y"), (5, "five")])));
    let both = ten(&[(1, "y"), (5, "five"), (10, "z")]);
    day.writes(one, "a.ts", Some(&both));
    assert_eq!(
        day.sets(),
        [
            format!("{task} [claude-code] m a.ts +2 -2"),
            format!("{other} [codex] m a.ts +1 -1"),
        ]
    );
    let shown = day.file(day.scope(&task), "a.ts");
    assert_eq!(shown["baseText"], ten(&[(5, "five")]));
    assert_eq!(shown["headText"], both);
}

#[test]
fn a_step_that_changes_while_a_conversation_works_parts_its_edits() {
    let day = Day::new(&[]);
    let file = &day.room.file;
    let prompt = day.room.prompts(file, "Export the dates");
    day.writes(file, "plan.md", Some("p\n"));
    day.plan(&["read", "write"], false);
    day.step_of("start", "read");
    day.writes(file, "read.ts", Some("r\n"));
    day.step_of("done", "read");
    day.step_of("start", "write");
    day.writes(file, "write.ts", Some("w\n"));
    day.writes(file, "read.ts", Some("r\nw\n"));
    assert_eq!(
        day.sets(),
        [
            "step:write [claude-code] a write.ts +1 -0; m read.ts +1 -0".to_owned(),
            "step:read [claude-code] a read.ts +1 -0".to_owned(),
            format!("prompt:{prompt} [claude-code] a plan.md +1 -0"),
        ]
    );
    // A step the plan does not have any more gives its work to the instruction.
    day.plan(&["write"], true);
    assert_eq!(
        day.sets(),
        [
            "step:write [claude-code] a write.ts +1 -0; m read.ts +1 -0".to_owned(),
            format!("prompt:{prompt} [claude-code] a plan.md +1 -0; a read.ts +1 -0"),
        ]
    );
    assert_eq!(day.list(day.scope("step:read"))["files"], json!([]));
}

#[test]
fn work_before_any_instruction_belongs_to_its_conversation() {
    let day = Day::new(&[]);
    day.writes(&day.room.file, "a.ts", Some("1\n"));
    assert_eq!(
        day.sets(),
        ["call:claude-code/c-1 [claude-code] a a.ts +1 -0"]
    );
}

#[test]
fn a_file_that_was_made_and_moved_and_one_that_was_deleted() {
    let day = Day::new(&[("old.ts", "1\n2\n"), ("한글 메모.md", "가\n")]);
    let file = &day.calls("codex", "c-2");
    let task = format!("prompt:{}", day.room.prompts(file, "Move the files"));
    day.writes(file, "draft.ts", Some("d\n"));
    day.writes(file, "draft.ts", None);
    day.writes(file, "new name.ts", Some("1\n2\n"));
    day.writes(file, "old.ts", None);
    day.writes(file, "한글 메모.md", Some("가\n나\n"));
    let expected = [
        "a new name.ts +2 -0",
        "d old.ts +0 -2",
        "m 한글 메모.md +1 -0",
    ];
    assert_eq!(
        day.sets(),
        [format!("{task} [codex] {}", expected.join("; "))]
    );
    assert_eq!(
        day.open(),
        expected,
        "a file that was made and deleted again is none"
    );
    // Undone, they are as they were.
    day.undo(day.some(&task, &["new name.ts", "old.ts", "한글 메모.md"]));
    assert_eq!(day.reads("old.ts").as_deref(), Some("1\n2\n"));
    assert_eq!(day.reads("new name.ts"), None);
    assert_eq!(day.reads("한글 메모.md").as_deref(), Some("가\n"));
    assert_eq!(day.open(), Vec::<String>::new());
}

#[test]
fn a_file_that_is_no_text_or_too_large_has_no_lines() {
    let day = Day::new(&[]);
    let file = &day.room.file;
    let task = format!("prompt:{}", day.room.prompts(file, "Write large files"));
    let large = "0123456789abcdef\n".repeat(200_000);
    day.writes(file, "large.txt", Some(&large));
    day.writes(file, "small.txt", Some("s\n"));
    assert_eq!(
        day.sets(),
        [format!(
            "{task} [claude-code] a large.txt +0 -0; a small.txt +1 -0"
        )]
    );
    assert_eq!(day.open(), ["a large.txt +0 -0", "a small.txt +1 -0"]);
}

#[test]
fn only_the_folder_of_the_project_counts_and_only_since_the_day_began() {
    let day = Day::new(&[("a.ts", TEN)]);
    let (rig, file) = (day.rig(), &day.room.file);
    let copy = rig.worktree(&day.room.main, "copy");
    let there = rig.file("codex", "c-2", &copy);
    rig.call(&there);
    day.room.prompts(&there, "Try it in a copy");
    day.writes(&there, "a.ts", Some("other\n"));
    fs::write(rig.base.join("outside.txt"), "x\n").unwrap();
    day.room.prompts(file, "Look outside");
    day.writes(file, "../outside.txt", Some("y\n"));
    assert_eq!(day.changes(), json!({ "sets": [], "files": [] }));

    let mut day = day;
    let task = format!("prompt:{}", day.room.prompts(&day.room.file, "Change it"));
    let at = day
        .room
        .writes(&day.room.file, "a.ts", Some(&ten(&[(1, "x")])));
    let set = [format!("{task} [claude-code] m a.ts +1 -1")];
    for since in [at, at - 1] {
        day.since = since;
        assert_eq!(day.sets(), set);
    }
    day.since = at + 1;
    assert_eq!(day.changes(), json!({ "sets": [], "files": [] }));
}

#[test]
fn a_scope_of_a_task_names_a_track_and_a_time() {
    let day = Day::new(&[]);
    let since = day.since;
    for scope in [
        json!({ "task": "own" }),
        json!({ "task": "someone", "since": since }),
        json!({ "task": "prompt:first", "since": since }),
        json!({ "task": "step:", "since": since }),
        json!({ "task": 7, "since": since }),
        json!({ "task": "own", "since": since, "until": "now" }),
        json!({ "task": "own", "since": since, "episode": 1 }),
        json!({ "task": "own", "until": since }),
    ] {
        let refused = day.engine("changes.list", json!({ "scope": scope }));
        assert_eq!(refused.unwrap_err().kind, ErrorKind::Invalid, "{scope}");
    }
    let unknown = json!({ "project": "ws-none", "since": since });
    let refused = day.rig().refused("app.changes", unknown);
    assert_eq!(refused.kind, ErrorKind::NotFound);
}

/// It is a change of the person like one in an editor (section 12.8).
#[test]
fn an_undo_stops_no_agent_that_works() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let one = &day.room.file;
    let first = format!("prompt:{}", day.room.prompts(one, "One line"));
    day.writes(one, "a.ts", Some(&ten(&[(1, "x")])));
    let second = format!("prompt:{}", day.room.prompts(one, "The next file"));
    day.writes(one, "b.ts", Some(&ten(&[(2, "y")])));
    let state = || day.rig().listed(&one.conversation)["state"].clone();
    assert_eq!(state(), "working");
    let preview = day.preview(day.some(&first, &["a.ts"]));
    assert_eq!(preview["ok"], true, "{}", preview["refusal"]);
    assert_eq!(preview["pause"], Value::Null);
    day.undo(day.some(&first, &["a.ts"]));
    assert_eq!(day.reads("a.ts").unwrap(), TEN);
    assert_eq!(state(), "working");
    day.writes(one, "b.ts", Some(&ten(&[(2, "y"), (3, "z")])));
    assert_eq!(
        day.sets(),
        [
            format!("{second} [claude-code] m b.ts +2 -2"),
            format!("{first} [claude-code] m a.ts +0 -0 (back)"),
        ]
    );
}

#[test]
fn an_undo_of_a_file_and_of_a_set_is_seen_at_once() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN), ("c.ts", TEN)]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let task = format!("prompt:{}", day.room.prompts(one, "Three files"));
    for path in ["a.ts", "b.ts"] {
        day.writes(one, path, Some(&ten(&[(1, "x")])));
    }
    let made = day.writes(one, "new.ts", Some("n\n"));
    let other = format!("prompt:{}", day.room.prompts(&two, "Another line"));
    day.room
        .writes(&two, "a.ts", Some(&ten(&[(1, "x"), (10, "z")])));

    day.undo(json!({ "kind": "file", "scope": day.scope(&task), "path": "a.ts", "tree": "" }));
    assert_eq!(
        day.reads("a.ts").unwrap(),
        ten(&[(10, "z")]),
        "the other line stays"
    );
    assert_eq!(
        day.sets(),
        [
            format!("{other} [codex] m a.ts +1 -1"),
            format!("{task} [claude-code] m b.ts +1 -1; a new.ts +1 -0"),
        ]
    );
    assert_eq!(
        day.open(),
        ["m a.ts +1 -1", "m b.ts +1 -1", "a new.ts +1 -0"]
    );
    let list = day.list(day.scope(&task));
    assert_eq!(
        list["totals"],
        json!({ "files": 2, "added": 2, "removed": 1, "reverted": 1 })
    );

    let before = day.rig().now.get();
    day.undo(day.some(&task, &["b.ts", "new.ts"]));
    assert_eq!(day.reads("b.ts").unwrap(), TEN);
    assert_eq!(day.reads("new.ts"), None);
    assert_eq!(
        day.sets(),
        [
            format!("{other} [codex] m a.ts +1 -1"),
            format!("{task} [claude-code] m a.ts +0 -0; m b.ts +0 -0; a new.ts +0 -0 (back)"),
        ],
        "a set that was taken back keeps its files"
    );
    assert_eq!(
        day.changes()["sets"][1]["at"],
        made,
        "an undo is no work of the set"
    );
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
    let again = day.preview(day.some(&task, &["b.ts"]));
    assert_eq!(again["refusal"]["code"], "revert.refused.reverted");
    // At a time before the undo the set stood whole but for the one file.
    assert_eq!(
        said(&day.at(before))[1],
        format!("{task} [claude-code] m b.ts +1 -1; a new.ts +1 -0")
    );
}

#[test]
fn an_undone_undo_gives_the_set_back() {
    let day = Day::new(&[("a.ts", TEN)]);
    let task = format!("prompt:{}", day.room.prompts(&day.room.file, "Change it"));
    day.room
        .writes(&day.room.file, "a.ts", Some(&ten(&[(1, "x")])));
    let undone = day.undo(day.some(&task, &["a.ts"]));
    day.undo(json!({ "kind": "episode", "episode": undone["episode"] }));
    assert_eq!(day.sets(), [format!("{task} [claude-code] m a.ts +1 -1")]);
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
}

#[test]
fn a_change_that_came_later_on_the_same_lines_names_who_made_it() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let task = format!("prompt:{}", day.room.prompts(one, "The first line"));
    day.room
        .writes(one, "a.ts", Some(&ten(&[(1, "x"), (10, "x")])));
    day.writes(one, "b.ts", Some(&ten(&[(1, "x")])));
    let other = format!("prompt:{}", day.room.prompts(&two, "The same line"));
    let at = day
        .room
        .writes(&two, "a.ts", Some(&ten(&[(1, "y"), (10, "x")])));
    let preview = day.preview(day.some(&task, &["a.ts", "b.ts"]));
    assert_eq!(preview["ok"], false);
    assert_eq!(
        day.reads("b.ts").unwrap(),
        ten(&[(1, "x")]),
        "a preview writes nothing"
    );
    let refusal = &preview["refusal"];
    assert_eq!(refusal["code"], "revert.refused.laterEdit");
    for (name, value) in [
        ("path", json!("a.ts")),
        ("actor", json!("codex")),
        ("by", json!("Codex")),
        ("time", json!(at)),
        ("task", json!(other)),
    ] {
        assert_eq!(refusal["args"][name], value, "{name}");
    }
    let conflict = &preview["files"][0]["conflict"];
    let (left, right) = (&conflict["left"], &conflict["right"]);
    assert_eq!(right["label"]["args"]["task"], json!(other));
    // In words the task has the name the window gives it, and no number of an episode is said.
    let who = json!({
        "code": "revert.who.task",
        "args": { "by": "Codex", "title": "The same line" },
        "text": "Codex (“The same line”)",
    });
    assert_eq!(refusal["args"]["who"], who);
    assert_eq!(right["label"]["args"]["who"], who);
    let words = |of: &Value| of["text"].as_str().unwrap().to_owned();
    let said = words(refusal);
    assert!(
        said.starts_with("Refused: a.ts changed later. Codex (“The same line”) changed line 1 at "),
        "{said}"
    );
    let now = words(&right["label"]);
    assert!(
        now.starts_with("Now, changed by Codex (“The same line”) at "),
        "{now}"
    );
    let own = words(&left["label"]);
    assert!(own.starts_with("The change to undo, "), "{own}");
    assert!(!format!("{said}{now}{own}").contains('#'));

    // Only the lines nobody else changed: the rest of the change stays, and is still to undo.
    let hunks = json!({ "kind": "hunks", "scope": day.scope(&task), "path": "a.ts", "tree": "" });
    day.undo(hunks);
    assert_eq!(day.reads("a.ts").unwrap(), ten(&[(1, "y")]));
    assert_eq!(
        day.sets(),
        [
            format!("{other} [codex] m a.ts +1 -1"),
            format!("{task} [claude-code] m a.ts +1 -1; m b.ts +1 -1"),
        ],
        "the line that was not taken back counts as it did before"
    );
    // The person's own change is named without a task.
    day.saves("b.ts", Some(&ten(&[(1, "mine")])));
    let preview = day.preview(day.some(&task, &["b.ts"]));
    let args = &preview["refusal"]["args"];
    assert_eq!(
        (&args["actor"], &args["task"], &args["who"]["code"]),
        (&json!("person"), &Value::Null, &json!("revert.who.you"))
    );
}

#[test]
fn some_lines_that_were_taken_back_are_gone_from_the_set() {
    let day = Day::new(&[("a.ts", TEN)]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let task = format!("prompt:{}", day.room.prompts(one, "Three places"));
    let three = "1\none more\n2\n3\n4\nfive\nsix\n7\n8\n9\nx\n";
    day.writes(one, "a.ts", Some(three));
    day.room.prompts(&two, "One of these lines");
    let after = three.replace("five\n", "FIVE\n");
    day.writes(&two, "a.ts", Some(&after));
    assert_eq!(
        said(&day.changes())[1],
        format!("{task} [claude-code] m a.ts +4 -3")
    );
    let hunks = json!({ "kind": "hunks", "scope": day.scope(&task), "path": "a.ts", "tree": "" });
    let partly = day.undo(hunks);
    let left = day.reads("a.ts").unwrap();
    assert!(left.contains("FIVE\n") && !left.contains("one more") && left.ends_with("\n10\n"));
    // The lines the other conversation changed a part of are left, and nothing of what was taken back.
    let shown = day.file(day.scope(&task), "a.ts");
    assert_eq!(numbers(&shown), (2, 2));
    assert_eq!(shown["baseText"], TEN);
    assert_eq!(shown["headText"], ten(&[(5, "five"), (6, "six")]));
    let changes = day.changes();
    let set = &changes["sets"];
    let mine = set.as_array().unwrap().iter();
    let mine = mine.clone().find(|set| set["task"] == task.as_str());
    let mine = mine.expect("the set still has lines");
    assert_eq!(numbers(&mine["files"][0]), (2, 2));
    assert_eq!(
        mine["agents"],
        json!(["claude-code"]),
        "the person took lines back"
    );
    // Undone, all of it is there again.
    day.undo(json!({ "kind": "episode", "episode": partly["episode"] }));
    assert_eq!(day.reads("a.ts").unwrap(), after);
    assert_eq!(
        said(&day.changes())[1],
        format!("{task} [claude-code] m a.ts +4 -3")
    );
}

/// The changes of a conversation in the folder, whatever step of the plan they were made at.
#[test]
fn the_list_of_a_conversation_says_what_an_undo_left_of_it() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN), ("c.ts", TEN)]);
    let (one, two) = (&day.room.file, day.calls("codex", "c-2"));
    let prompt = day.room.prompts(one, "Three places");
    day.writes(one, "b.ts", Some(&ten(&[(1, "x")])));
    day.plan(&["read", "write"], false);
    day.step_of("start", "read");
    day.writes(
        one,
        "a.ts",
        Some(&ten(&[(1, "x"), (5, "five"), (6, "six")])),
    );
    // Another conversation changes one of its lines, so an undo can take back only the others.
    day.room.prompts(&two, "One of these lines");
    day.writes(
        &two,
        "a.ts",
        Some(&ten(&[(1, "x"), (5, "FIVE"), (6, "six")])),
    );
    let session: i64 = day.rig().sql(|db| {
        let of = "SELECT session FROM events WHERE id=?1";
        db.query_row(of, [prompt], |row| row.get(0))
    });
    let left = || -> Vec<String> {
        let list = day.list(json!({ "session": session }));
        let files = list["files"].as_array().unwrap().iter();
        let mut left: Vec<String> = files
            .filter(|file| file["edits"] != json!([]) && file["reverted"].is_null())
            .map(|file| {
                format!(
                    "{}{}",
                    file["tree"].as_str().unwrap(),
                    file["path"].as_str().unwrap()
                )
            })
            .collect();
        left.sort();
        left
    };
    assert_eq!(left(), ["a.ts", "b.ts"]);
    let step =
        json!({ "kind": "hunks", "scope": day.scope("step:read"), "path": "a.ts", "tree": "" });
    day.undo(step);
    assert_eq!(left(), ["a.ts", "b.ts"], "some of its lines are there");
    // At the instruction, with the step out of the plan: both files stand on one track.
    day.plan(&["write"], true);
    day.writes(&two, "a.ts", Some(&ten(&[(5, "five"), (6, "six")])));
    let task = format!("prompt:{prompt}");
    day.undo(day.some(&task, &["a.ts"]));
    assert_eq!(left(), ["b.ts"]);
    day.undo(day.some(&task, &["b.ts"]));
    assert_eq!(left(), Vec::<String>::new());
}

#[test]
fn what_an_undo_took_back_does_not_change_with_the_plan() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN)]);
    let file = &day.room.file;
    let prompt = day.room.prompts(file, "Export the dates");
    day.plan(&["read", "write"], false);
    day.step_of("start", "read");
    day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    day.undo(day.some("step:read", &["a.ts"]));
    day.plan(&["write"], true);
    let back = format!("prompt:{prompt} [claude-code] m a.ts +0 -0 (back)");
    assert_eq!(day.sets(), [back]);
    // Later work under the instruction was not part of that undo.
    day.writes(file, "a.ts", Some(&ten(&[(2, "y")])));
    assert_eq!(
        day.sets(),
        [format!("prompt:{prompt} [claude-code] m a.ts +1 -1")]
    );
}

#[test]
fn an_undo_stands_on_the_track_it_was_asked_for_by() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN), ("c.ts", TEN)]);
    let file = &day.room.file;
    let prompt = day.room.prompts(file, "Export the dates");
    day.writes(file, "b.ts", Some(&ten(&[(1, "x")])));
    day.plan(&["read"], false);
    day.step_of("start", "read");
    day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    day.saves("c.ts", Some(&ten(&[(1, "x")])));
    let undone = |task: &str, path: &str| {
        day.undo(day.some(task, &[path]));
        let event = day.room.last("undo");
        assert_eq!(event["actor"], "person");
        assert_eq!(event["files"], json!([path]));
        assert_eq!(event["text"]["code"], "event.undo.file");
        assert_eq!(event["text"]["args"], json!({ "path": path }));
        (event["step"].clone(), event["prompt"].clone())
    };
    assert_eq!(undone("step:read", "a.ts"), (json!("read"), Value::Null));
    let by_prompt = undone(&format!("prompt:{prompt}"), "b.ts");
    assert_eq!(by_prompt, (Value::Null, json!(prompt)));
    assert_eq!(undone("own", "c.ts"), (Value::Null, Value::Null));
    // One that was stored before keeps what it had: the events are not made again.
    let last = day.room.last("undo")["id"].as_i64().unwrap();
    let marked = "json_set(body, '$.step', 'as-it-was')";
    let sql = format!("UPDATE app_events SET body={marked} WHERE id={last}");
    day.rig().sql(|db| db.execute(&sql, []));
    day.room.prompts(file, "Something else");
    assert_eq!(day.room.last("undo")["step"], "as-it-was");
}

#[test]
fn an_earlier_time_shows_the_day_as_it_was() {
    let day = Day::new(&[("a.ts", TEN)]);
    let file = &day.room.file;
    let task = format!("prompt:{}", day.room.prompts(file, "Twice"));
    let first = day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    let second = day
        .room
        .writes(file, "a.ts", Some(&ten(&[(1, "x"), (2, "y")])));
    let set = |lines: &str| vec![format!("{task} [claude-code] m a.ts {lines}")];
    for (until, lines) in [(first, "+1 -1"), (second - 1, "+1 -1"), (second, "+2 -2")] {
        let then = day.at(until);
        assert_eq!(said(&then), set(lines));
        assert_eq!(files(&then["files"]), [format!("m a.ts {lines}")]);
    }
    assert_eq!(day.at(first)["sets"][0]["at"], first);
    assert_eq!(day.at(first - 1), json!({ "sets": [], "files": [] }));
    let undone = day.undo(day.some(&task, &["a.ts"]));
    assert!(undone["revert"].is_string());
    assert_eq!(
        said(&day.at(second)),
        set("+2 -2"),
        "it was taken back later"
    );
    assert_eq!(files(&day.at(second)["files"]), ["m a.ts +2 -2"]);
    let now = day.rig().now.get();
    assert_eq!(
        said(&day.at(now)),
        [format!("{task} [claude-code] m a.ts +0 -0 (back)")]
    );
}

#[test]
fn a_commit_takes_away_what_it_holds() {
    let day = Day::in_git(&[
        ("a.ts", TEN),
        ("b c.ts", TEN),
        ("한글.md", "가\n"),
        ("gone.ts", TEN),
    ]);
    let file = &day.calls("codex", "c-2");
    let task = format!("prompt:{}", day.room.prompts(file, "Change them"));
    day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    day.room
        .writes(file, "b c.ts", Some(&ten(&[(1, "x"), (2, "y")])));
    day.writes(file, "한글.md", Some("가\n나\n"));
    day.writes(file, "gone.ts", None);
    let before = day.writes(file, "new.ts", Some("n\n"));
    let all = [
        "m a.ts +1 -1",
        "m b c.ts +2 -2",
        "d gone.ts +0 -10",
        "a new.ts +1 -0",
        "m 한글.md +1 -0",
    ];
    assert_eq!(day.open(), all);
    let sets = day.sets();
    let (_, at) = day.commits(&["a.ts", "gone.ts", "한글.md"], true);
    assert_eq!(day.open(), ["m b c.ts +2 -2", "a new.ts +1 -0"]);
    assert_eq!(day.sets(), sets, "a commit changes no set");
    // More of a file that is held: from the commit on, not from the morning.
    let last = day
        .room
        .writes(file, "a.ts", Some(&ten(&[(1, "x"), (3, "z")])));
    assert_eq!(
        day.open(),
        ["m a.ts +1 -1", "m b c.ts +2 -2", "a new.ts +1 -0"]
    );
    // Earlier times: before the commit, at it and after it.
    assert_eq!(files(&day.at(before)["files"]), all);
    assert_eq!(
        files(&day.at(at)["files"]),
        ["m b c.ts +2 -2", "a new.ts +1 -0"]
    );
    assert_eq!(files(&day.at(last)["files"]), day.open());
    // A file that is put back to what the commit holds differs no more.
    day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    assert_eq!(day.open(), ["m b c.ts +2 -2", "a new.ts +1 -0"]);
    assert!(said(&day.changes())[0].starts_with(&task));
}

#[test]
fn a_commit_that_the_journal_did_not_see_counts_too() {
    let day = Day::in_git(&[("a.ts", TEN)]);
    let file = &day.room.file;
    day.room.prompts(file, "Change it");
    let before = day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
    let (_, at) = day.commits(&["a.ts"], false);
    assert_eq!(day.open(), Vec::<String>::new());
    assert_eq!(files(&day.at(before)["files"]), ["m a.ts +1 -1"]);
    assert_eq!(files(&day.at(at)["files"]), Vec::<String>::new());
    // A reset gives the change back, and the log of git still knows what was there between.
    let reset = (day.rig().later(5_000) / 1000) * 1000;
    git(&day.room.main, reset, &["reset", "-q", "--soft", "HEAD~1"]);
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
    assert_eq!(files(&day.at(at + 1_000)["files"]), Vec::<String>::new());
}

#[test]
fn a_commit_that_git_threw_away_does_not_fail_the_answer() {
    let day = Day::in_git(&[("a.ts", TEN)]);
    let file = &day.room.file;
    day.room.prompts(file, "Change it");
    let before = day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    let (_, at) = day.commits(&["a.ts"], true);
    let main = &day.room.main;
    let reset = (day.rig().later(5_000) / 1000) * 1000;
    git(main, reset, &["reset", "-q", "--soft", "HEAD~1"]);
    git(
        main,
        reset,
        &[
            "reflog",
            "expire",
            "--expire=now",
            "--expire-unreachable=now",
            "--all",
        ],
    );
    git(main, reset, &["gc", "-q", "--prune=now"]);
    for until in [before, at, at + 1_000] {
        assert_eq!(
            files(&day.at(until)["files"]),
            ["m a.ts +1 -1"],
            "{}",
            until - at
        );
    }
}

#[test]
fn a_time_before_gits_own_log_goes_by_the_commits_of_the_journal() {
    let day = Day::in_git(&[("a.ts", TEN)]);
    let file = &day.room.file;
    day.room.prompts(file, "Change it");
    let before = day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    let (_, one) = day.commits(&["a.ts"], true);
    let between = day
        .room
        .writes(file, "a.ts", Some(&ten(&[(1, "x"), (2, "y"), (3, "z")])));
    let (_, two) = day.commits(&["a.ts"], true);
    // Only the newest entry of the log is left.
    let log = day.room.main.join(".git/logs/HEAD");
    let last = fs::read_to_string(&log)
        .unwrap()
        .lines()
        .last()
        .unwrap()
        .to_owned();
    fs::write(&log, last + "\n").unwrap();
    assert_eq!(
        files(&day.at(before)["files"]),
        ["m a.ts +1 -1"],
        "before both"
    );
    assert_eq!(files(&day.at(one)["files"]), Vec::<String>::new());
    assert_eq!(
        files(&day.at(between)["files"]),
        ["m a.ts +2 -2"],
        "from the first on"
    );
    assert_eq!(files(&day.at(two)["files"]), Vec::<String>::new());
    // Without any log at all: git answers from the one of the branch while that is there.
    fs::remove_dir_all(day.room.main.join(".git/logs")).unwrap();
    assert_eq!(files(&day.at(before)["files"]), ["m a.ts +1 -1"]);
    assert_eq!(files(&day.at(between)["files"]), ["m a.ts +2 -2"]);
}

#[test]
fn a_repository_without_a_commit_holds_nothing() {
    let day = Day::new(&[("a.ts", TEN)]);
    let main = &day.room.main;
    fs::remove_dir_all(main.join(".git")).unwrap();
    git(main, day.since, &["init", "-q", "-b", "main"]);
    let file = &day.room.file;
    day.room.prompts(file, "Change it");
    let at = day.writes(file, "a.ts", Some(&ten(&[(1, "x")])));
    assert_eq!(day.open(), ["a a.ts +10 -0"]);
    let (_, first) = day.commits(&["a.ts"], true);
    assert_eq!(day.open(), Vec::<String>::new());
    assert_eq!(
        files(&day.at(at)["files"]),
        ["a a.ts +10 -0"],
        "before the first commit"
    );
    assert_eq!(files(&day.at(first)["files"]), Vec::<String>::new());
}

#[test]
fn a_file_the_person_changed_and_no_agent_is_open_too() {
    let day = Day::in_git(&[("a.ts", TEN), ("b.ts", TEN)]);
    day.saves("a.ts", Some(&ten(&[(1, "x")])));
    day.saves("b.ts", Some(TEN));
    assert_eq!(day.sets(), ["own [] m a.ts +1 -1"]);
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
    // With other line ends in the folder than in the commit the file is the same.
    day.saves("b.ts", Some(&TEN.replace('\n', "\r\n")));
    assert_eq!(day.open(), ["m a.ts +1 -1"]);
}

/// A Run that works in copies made at `at`.
fn store_run(day: &Day, id: &str, state: &str, at: i64) {
    let number = i64::from(id.as_bytes()[id.len() - 1]);
    day.rig().sql(|db| {
        db.execute(
            "INSERT OR REPLACE INTO coderuns(id, number, workspace, title, task, task_sha256, base,
               state, stage, hold, interrupted, merge, created_at, updated_at, last_event, seq)
             VALUES (?1, ?2, ?3, 'Dates', 't', 'x', '{}', ?4, 'work', 0, 0, '{}', ?5, ?5, 1, 1)",
            rusqlite::params![id, number, day.room.project, state, at],
        )
    });
}

#[test]
fn a_result_names_the_files_other_work_changed_too() {
    let day = Day::new(&[("a.ts", TEN), ("b.ts", TEN), ("c.ts", TEN), ("d.ts", TEN)]);
    let result: Vec<String> = ["d.ts", "c.ts", "b.ts", "a.ts"].map(str::to_owned).to_vec();
    let ask = |run: &str| {
        day.rig()
            .journal
            .with(|j| Ok(shared(j.db_for_tests(), run, &result).unwrap()))
            .unwrap()
    };
    assert_eq!(ask("r-1"), None, "nobody knows the Run");
    let one = &day.room.file;
    day.room.prompts(one, "Before the copies");
    day.writes(one, "d.ts", Some("before\n"));
    store_run(&day, "r-1", "verified", day.rig().later(1_000));
    assert_eq!(ask("r-1"), Some(Vec::new()));
    // In the folder, by the person, in a copy of its own, and of a file the result has not.
    let task = format!("prompt:{}", day.room.prompts(one, "While it works"));
    day.writes(one, "a.ts", Some(&ten(&[(1, "x")])));
    day.writes(one, "other.ts", Some("o\n"));
    day.saves("c.ts", Some("mine\n"));
    let copy = day.rig().worktree(&day.room.main, "copy");
    let two = day.rig().file("codex", "c-2", &copy);
    day.rig().call(&two);
    day.room.prompts(&two, "In a copy");
    day.writes(&two, "b.ts", Some("copy\n"));
    assert_eq!(ask("r-1").unwrap(), ["b.ts", "a.ts"]);
    // What was taken back is no change, and a conversation that ended is no work in progress.
    day.undo(day.some(&task, &["a.ts"]));
    assert_eq!(ask("r-1").unwrap(), ["b.ts"]);
    let ended = json!({ "reason": "logout" });
    day.rig().event(&two, "end", ended).unwrap();
    assert_eq!(ask("r-1"), Some(Vec::new()));
}

#[test]
fn a_result_does_not_name_its_own_run_but_another_one() {
    let day = Day::new(&[("a.ts", TEN)]);
    let ask = |run: &str| {
        let files = ["a.ts".to_owned()];
        day.rig()
            .journal
            .with(|j| Ok(shared(j.db_for_tests(), run, &files).unwrap()))
            .unwrap()
            .unwrap()
    };
    let at = day.rig().later(1_000);
    store_run(&day, "r-1", "verified", at);
    store_run(&day, "r-2", "running", at);
    let copy = day.rig().worktree(&day.room.main, "copy");
    let agent = day.rig().file("codex", "own", &copy);
    day.rig().call(&agent);
    day.room.prompts(&agent, "The task");
    day.writes(&agent, "a.ts", Some("r\n"));
    // The session is one of the second Run: it was started in the app and nobody called it.
    let session = day.room.session(&agent);
    day.rig().sql(|db| {
        db.execute("DELETE FROM called WHERE conversation='own'", [])?;
        db.execute(
            "UPDATE sessions SET run='r-2', origin='driven', control='driven' WHERE id=?1",
            [session],
        )
    });
    assert_eq!(ask("r-1"), ["a.ts"]);
    assert_eq!(ask("r-2"), Vec::<String>::new());
    store_run(&day, "r-2", "cancelled", at);
    assert_eq!(ask("r-1"), Vec::<String>::new(), "it was decided");
}

/// How long `body` takes in the middle of eleven times, below `limit` ms in a release build. Another
/// build has no limit of its own: other work shares the computer.
fn median(what: &str, limit: f64, mut body: impl FnMut()) {
    body();
    let mut times: Vec<f64> = (0..11)
        .map(|_| {
            let started = Instant::now();
            body();
            started.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    times.sort_by(f64::total_cmp);
    println!("{what}: {:.1} ms (longest {:.1})", times[5], times[10]);
    let limit = if cfg!(debug_assertions) {
        5_000.0
    } else {
        limit
    };
    assert!(times[5] < limit, "{what} took {:.1} ms", times[5]);
}

/// 50,000 events, 40 conversations and 200 files changed today in one project: the page asks after
/// every edit of an agent.
#[test]
fn a_busy_day_answers_in_time() {
    const CONVERSATIONS: usize = 40;
    const FILES: usize = 200;
    const LINES: usize = 300;
    let of_file = |file: usize, edit: usize| -> String {
        let line = |n: usize| match edit {
            0 => format!("export const line{n} = {file};\n"),
            _ if n % 60 == edit => format!("export const line{n} = \"{edit} of {file}\";\n"),
            _ if (1..edit).contains(&(n % 60)) => format!("export const line{n} = \"before\";\n"),
            _ => format!("export const line{n} = {file};\n"),
        };
        (0..LINES).map(line).collect()
    };
    let path = |file: usize| format!("src/part-{}/file-{file}.ts", file % 20);
    let seeds: Vec<(String, String)> = (0..2 * FILES).map(|n| (path(n), of_file(n, 0))).collect();
    let seeds: Vec<(&str, &str)> = seeds.iter().map(|(p, t)| (&p[..], &t[..])).collect();
    let mut day = Day::in_git(&seeds);
    let calls: Vec<CallFile> = (0..CONVERSATIONS)
        .map(|n| day.calls(["claude-code", "codex"][n % 2], &format!("busy-{n}")))
        .collect();
    // The days before: every fourth event is an edit with its version.
    day.rig().sql(|db| {
        db.execute_batch("BEGIN")?;
        let base: i64 = db.query_row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))?;
        let sessions: i64 = db.query_row("SELECT max(id) FROM sessions", [], |r| r.get(0))?;
        let many = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50000)";
        let old = day.since - 90_000_000;
        db.execute(
            &format!(
                "{many} INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
                 SELECT ?1+i, ?1+i, s.workspace, s.id, ?2+i*1000, s.actor,
                   CASE i%4 WHEN 0 THEN 'edit' ELSE 'tool' END, 'Did it', '[\"src/old-' || (i%900) || '.ts\"]',
                   CASE i%4 WHEN 0 THEN json_object('kind', 'edit', 'path', 'src/old-' || (i%900) || '.ts',
                     'added', 1, 'removed', 1, 'version', ?4+i)
                   ELSE json_object('kind', 'tool', 'text', hex(randomblob(150))) END
                 FROM n JOIN sessions s ON s.id=2+i%(?3-1)"
            ),
            rusqlite::params![base, old, sessions, 1_000_000],
        )?;
        db.execute(
            &format!(
                "{many} INSERT INTO versions(id, workspace, tree, path, seq, event, hash, origin, missing)
                 SELECT 1000000+i, ?1, '', 'src/old-' || (i%900) || '.ts', ?2+i, ?2+i,
                   (SELECT hash FROM versions LIMIT 1), 'event', 0 FROM n WHERE i%4=0"
            ),
            rusqlite::params![day.room.project, base],
        )?;
        db.execute("UPDATE meta SET value=value+50000 WHERE key='seq'", [])?;
        db.execute_batch("COMMIT")
    });
    day.since = day.rig().later(1_000);
    // Each conversation changes five files in three turns, and each file a second time by another one.
    let mut last = String::new();
    for (n, of) in calls.iter().enumerate() {
        last = format!("prompt:{}", day.room.prompts(of, &format!("Part {n}")));
        for file in (0..5).map(|k| 5 * n + k) {
            for edit in 1..=3 {
                day.writes(of, &path(file), Some(&of_file(file, edit)));
            }
        }
    }
    for (n, of) in calls.iter().enumerate() {
        let file = (5 * n + 7) % FILES;
        day.writes(of, &path(file), Some(&of_file(file, 4)));
    }
    let answer = day.asked(None);
    assert_eq!(answer["files"].as_array().unwrap().len(), FILES);
    assert_eq!(answer["sets"].as_array().unwrap().len(), CONVERSATIONS);
    assert!(day.rig().number("SELECT count(*) FROM events") > 50_000);

    // git has to be asked: another commit is HEAD.
    let main = day.room.main.clone();
    let mut commit = day.since / 1000;
    let mut count = 0;
    let mut commits = || {
        commit += 1;
        git(
            &main,
            commit * 1000,
            &["commit", "-q", "--allow-empty", "-m", "More"],
        );
    };
    let mut asks = Vec::new();
    for _ in 0..12 {
        commits();
        let started = Instant::now();
        day.asked(None);
        asks.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    asks.sort_by(f64::total_cmp);
    println!(
        "app.changes, git is asked: {:.1} ms (longest {:.1})",
        asks[6], asks[11]
    );
    // One file changed since the last question.
    let mut news = Vec::new();
    for _ in 0..12 {
        count += 1;
        let text = of_file(3, 1).replace("line7 =", &format!("line7{count} ="));
        day.writes(&calls[0], &path(3), Some(&text));
        let started = Instant::now();
        day.asked(None);
        news.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    news.sort_by(f64::total_cmp);
    println!(
        "app.changes, one file changed: {:.1} ms (longest {:.1})",
        news[6], news[11]
    );
    if !cfg!(debug_assertions) {
        assert!(asks[6] < 60.0, "git is asked: {asks:?}");
        assert!(news[6] < 15.0, "one file changed: {news:?}");
    }
    median("changes.list of a task", 60.0, || {
        day.list(day.scope(&last));
    });
    median("changes.file of a task", 60.0, || {
        day.file(day.scope(&last), &path(FILES - 1));
    });
    let until = day.rig().now.get() - 5_000;
    median("app.changes at an earlier time", 1_000.0, || {
        day.asked(Some(until));
    });
}
