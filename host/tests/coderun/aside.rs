//! RN41 (docs/extension.md section 14.8): an approval with `aside` moves the folders that stand where the
//! result writes a file to a free name beside them. Nothing of them is lost, whatever happens then: the
//! result is applied, or every folder has its name back.
use super::{
    apply::lock,
    folder::verified,
    stopped::{Tree, copy, tree},
    support::{Client, Rig, now_ms, wait_for, writes},
};
use lemonade_host::{
    api::ApiError,
    coderun::{CodeRuns, call_method},
    journal::Shared,
};
use serde_json::{Value, json};
use std::{fs, io::ErrorKind, time::Duration};

/// The files the Run writes, and the one it removes.
const FILES: [&str; 7] = [
    "b.txt",
    "build",
    "conf/deep/key",
    "data",
    "data.moved",
    "log",
    "log/a.txt",
];

/// A verified Run, and the folder and the journal as they were then, for one approval after the other.
struct Ready {
    rig: Rig,
    id: String,
}

impl Ready {
    /// Two agents add files, and one of them makes the folder `log` a file. git ignores `*.o`.
    fn new() -> Ready {
        let mut rig = Rig::new();
        rig.file(".gitignore", "*.o\n");
        rig.file("log/a.txt", "of the base\n");
        rig.commit("a folder");
        let of_a = ["build", "conf/deep/key", "data", "data.moved", "log"];
        let mut steps = writes(0, &of_a.map(|path| (path, "from a\n")));
        let list = steps.as_array_mut().unwrap();
        list.insert(1, json!({"run": "git rm -r -q log"}));
        rig.scenario("claude", None, steps);
        rig.scenario("codex", None, writes(0, &[("b.txt", "from b\n")]));
        let (client, _, id) = verified(&mut rig);
        drop(client);
        rig.stop_host();
        let ready = Ready { rig, id };
        for (name, dir) in ready.dirs() {
            copy(&dir, &ready.rig.base.join("saved").join(name));
        }
        ready
    }

    fn dirs(&self) -> [(&'static str, std::path::PathBuf); 2] {
        [
            ("repo", self.rig.repo.clone()),
            ("root", self.rig.root.clone()),
        ]
    }

    /// As it was when the Run was verified, with what `put` makes; what the folder holds then.
    fn again(&self, put: impl Fn(&Rig)) -> Tree {
        for (name, dir) in self.dirs() {
            fs::remove_dir_all(&dir).unwrap();
            copy(&self.rig.base.join("saved").join(name), &dir);
        }
        put(&self.rig);
        tree(&self.rig.repo)
    }

    /// Approves in this process, with `more` params and what `prepare` sets.
    fn approve(&self, more: &Value, prepare: impl FnOnce(&CodeRuns)) -> Result<Value, ApiError> {
        let runs = CodeRuns::new(&self.rig.root);
        prepare(&runs);
        let shared = Shared::open(&self.rig.root);
        let mut params = json!({"run": self.id});
        if let Some(files) = more.get("files") {
            params["files"] = files.clone();
        }
        let call = |method, params: &Value| call_method(&runs, &shared, method, params, now_ms());
        params["digest"] = call("coderun.preview", &params).unwrap()["digest"].clone();
        params["command"] = json!("approve-aside");
        for (name, value) in more.as_object().unwrap() {
            params[name] = value.clone();
        }
        call("coderun.approve", &params)
    }

    fn aside(&self, prepare: impl FnOnce(&CodeRuns)) -> Result<Value, ApiError> {
        self.approve(&json!({"aside": true}), prepare)
    }

    /// The next host: the Run once its approval is no longer under way.
    fn next_host(&mut self) -> (Client, Value) {
        let mut client = self.rig.serve();
        let run = client.wait_run(&self.id, "the end of the approval", |run| {
            run["state"] != "applying"
        });
        (client, run)
    }

    fn ends(&mut self, client: Client) {
        let worktrees = self.rig.root.join("worktrees").join(&self.id);
        wait_for(Duration::from_secs(30), "the worktrees gone", || {
            (!worktrees.exists()).then_some(())
        });
        drop(client);
        self.rig.stop_host();
    }

    /// The folder once the Run is applied and what stood at `from` before is at `to`.
    fn applied(&self, before: &Tree, moves: &[(&str, &str)]) -> Tree {
        let mut after = Tree::new();
        for (path, entry) in before {
            let name = |from: &str, to: &str| {
                let rest = path.strip_prefix(from)?;
                (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
            };
            let moved = moves.iter().find_map(|(from, to)| name(from, to));
            after.insert(moved.unwrap_or_else(|| path.clone()), entry.clone());
        }
        if !moves.iter().any(|(from, _)| *from == "log") {
            after.remove("log/a.txt");
        }
        for folder in ["conf", "conf/deep"] {
            after.insert(folder.to_owned(), "folder".to_owned());
        }
        for path in FILES.iter().filter(|path| **path != "log/a.txt") {
            let text = match *path {
                "b.txt" => "file from b\n",
                _ => "file from a\n",
            };
            after.insert((*path).to_owned(), text.to_owned());
        }
        after
    }
}

fn moved(moves: &[(&str, &str)]) -> Value {
    let moves = moves.iter();
    moves
        .map(|(from, to)| json!({ "from": from, "to": to }))
        .collect()
}

fn folder(rig: &Rig, path: &str) {
    fs::create_dir_all(rig.repo.join(path)).unwrap();
}

/// A folder of each kind, and names that are taken already: by a folder, a file of the result and a file
/// git ignores.
fn several(rig: &Rig) {
    folder(rig, "build/a/b");
    folder(rig, "build.moved");
    rig.file("build.moved-2/x.o", "taken");
    folder(rig, "conf/deep/key/.git");
    rig.file("conf/deep/key/mine.o", "mine");
    folder(rig, "data");
    rig.file("log/z/z.o", "mine");
}

const SEVERAL: [(&str, &str); 4] = [
    ("build", "build.moved-3"),
    ("conf/deep/key", "conf/deep/key.moved"),
    ("data", "data.moved-2"),
    ("log", "log.moved"),
];

type Case = (
    &'static str,
    fn(&Rig),
    &'static [(&'static str, &'static str)],
);

#[test]
fn rn41_the_folders_in_the_way_are_moved_and_the_result_is_applied() {
    let ready = Ready::new();
    let cases: [Case; 6] = [
        ("nothing", |_| {}, &[]),
        (
            "an empty folder",
            |rig| folder(rig, "build"),
            &[("build", "build.moved")],
        ),
        (
            "a repository of its own",
            |rig| {
                folder(rig, "build/.git");
                rig.file("build/mine.o", "mine");
            },
            &[("build", "build.moved")],
        ),
        (
            "a folder with a file git ignores",
            |rig| rig.file("build/out/x.o", "mine"),
            &[("build", "build.moved")],
        ),
        (
            "what else is in the folder whose file the Run removes",
            |rig| folder(rig, "log/empty"),
            &[("log", "log.moved")],
        ),
        ("several, and names that are taken", several, &SEVERAL),
    ];
    for (when, put, moves) in cases {
        let before = ready.again(put);
        // As today without `aside`, and nothing is moved.
        if !moves.is_empty() {
            for more in [json!({}), json!({"aside": false})] {
                let refusal = ready.approve(&more, |_| {}).unwrap_err().coded.unwrap();
                let is_file = when.contains("ignores") || when.contains("several");
                let code = match is_file {
                    true => "run.refused.folderChanged",
                    false => "run.refused.folderInPlace",
                };
                assert_eq!(refusal.code, code, "{when}");
                assert_eq!(tree(&ready.rig.repo), before, "{when}");
            }
        }
        let result = ready
            .aside(|_| {})
            .unwrap_or_else(|e| panic!("{when}: {e}"));
        assert_eq!(result["files"], json!(FILES), "{when}");
        let answered = result.get("moved").cloned();
        let expected = (!moves.is_empty()).then(|| moved(moves));
        assert_eq!(answered, expected, "{when}");
        let after = ready.applied(&before, moves);
        assert_eq!(tree(&ready.rig.repo), after, "{when}");
        // Once: the same answer again, and nothing is moved again.
        folder(&ready.rig, "data.moved-9");
        let again = ready.aside(|_| {}).unwrap();
        assert_eq!(again, result, "{when}");
        fs::remove_dir(ready.rig.repo.join("data.moved-9")).unwrap();
        assert_eq!(tree(&ready.rig.repo), after, "{when}");
    }
}

/// Only the folders where one of the chosen files goes, and only when nothing else is in the way.
#[test]
fn rn41_no_other_folder_is_moved() {
    let ready = Ready::new();
    let before = ready.again(several);
    let more = json!({"aside": true, "files": ["b.txt", "data"]});
    let result = ready.approve(&more, |_| {}).unwrap();
    assert_eq!(result["moved"], moved(&[("data", "data.moved-2")]));
    let mut after = before;
    after.insert("b.txt".to_owned(), "file from b\n".to_owned());
    after.insert("data".to_owned(), "file from a\n".to_owned());
    after.insert("data.moved-2".to_owned(), "folder".to_owned());
    assert_eq!(tree(&ready.rig.repo), after);

    for path in ["README.md", "b.txt"] {
        let before = ready.again(|rig| {
            several(rig);
            rig.file(path, "mine\n");
        });
        let refusal = ready.aside(|_| {}).unwrap_err().coded.unwrap();
        assert_eq!(refusal.code, "run.refused.folderChanged");
        assert_eq!(refusal.args["paths"], path);
        assert_eq!(tree(&ready.rig.repo), before, "{path}");
    }
}

#[test]
fn rn41_a_move_that_fails_leaves_every_folder_where_it_was() {
    let ready = Ready::new();
    let before = ready.again(several);
    let denied = |runs: &CodeRuns| runs.fail_write("data/", ErrorKind::PermissionDenied, false);
    let refusal = ready.aside(denied).unwrap_err().coded.unwrap();
    assert_eq!(refusal.code, "run.refused.folderNotMoved");
    assert_eq!(refusal.args["path"], "data/");
    assert!(refusal.text.contains("data/"), "{}", refusal.text);
    assert_eq!(tree(&ready.rig.repo), before);
    // Nothing is left of it: the next press applies the Run.
    ready.aside(|_| {}).unwrap();
    assert_eq!(tree(&ready.rig.repo), ready.applied(&before, &SEVERAL));

    // The same from the system: the folder above takes no change. The user root changes it all the same.
    if cfg!(unix) {
        let before = ready.again(several);
        lock(&ready.rig, "conf/deep/key", true);
        let is_locked = fs::write(ready.rig.repo.join("conf/deep/probe"), "").is_err();
        let refused = ready.aside(|_| {});
        lock(&ready.rig, "conf/deep/key", false);
        if is_locked {
            let refusal = refused.unwrap_err().coded.unwrap();
            assert_eq!(refusal.code, "run.refused.folderNotMoved");
            assert_eq!(refusal.args["path"], "conf/deep/key/");
            assert_eq!(tree(&ready.rig.repo), before);
        }
    }
}

#[test]
fn rn41_a_file_that_cannot_be_written_gives_the_folders_their_names_back() {
    let mut ready = Ready::new();
    let full = |runs: &CodeRuns| runs.fail_write("log", ErrorKind::StorageFull, false);
    let before = ready.again(several);
    let refusal = ready.aside(full).unwrap_err().coded.unwrap();
    assert_eq!(refusal.code, "run.refused.writeFull");
    assert_eq!(tree(&ready.rig.repo), before);

    // One that cannot be moved back is named, with the name it has now.
    ready.again(several);
    let stays = |runs: &CodeRuns| {
        full(runs);
        runs.fail_write("build/", ErrorKind::PermissionDenied, true);
    };
    let refusal = ready.aside(stays).unwrap_err().coded.unwrap();
    assert_eq!(refusal.code, "run.refused.foldersLeft");
    assert_eq!(refusal.args["said"]["code"], "run.refused.writeFull");
    assert_eq!(refusal.args["from"], "build");
    assert_eq!(refusal.args["to"], "build.moved-3");
    let mut there = before.clone();
    for path in ["build", "build/a", "build/a/b"] {
        there.remove(path);
        let path = path.replacen("build", "build.moved-3", 1);
        there.insert(path, "folder".to_owned());
    }
    assert_eq!(tree(&ready.rig.repo), there);
    let (client, run) = ready.next_host();
    assert_eq!(run["state"], "verified", "{run:#}");
    assert_eq!(run["notice"]["code"], "run.notice.foldersLeft");
    assert_eq!(run["notice"]["args"]["to"], "build.moved-3");
    drop(client);
}

/// Four moves and seven files, one of which goes with its folder: the host ends after each of them.
#[test]
fn rn41_a_host_that_ends_after_a_move_or_a_file_finishes_at_its_next_start() {
    let mut ready = Ready::new();
    for steps in 0..=10 {
        let before = ready.again(several);
        let ended = ready.aside(|runs| runs.crash_after_files(steps));
        let ended = ended.unwrap_err();
        assert!(ended.message.contains("host stopped"), "{}", ended.message);
        let (mut client, run) = ready.next_host();
        assert_eq!(run["state"], "approved", "{steps}: {run:#}");
        let after = ready.applied(&before, &SEVERAL);
        assert_eq!(tree(&ready.rig.repo), after, "after {steps}");
        let approved = client.kind(&ready.id, "run.approved");
        assert_eq!(approved.len(), 1, "after {steps}");
        assert_eq!(approved[0]["body"]["moved"], moved(&SEVERAL));
        let approve = json!({"run": ready.id, "digest": "any", "command": "approve-aside",
                             "aside": true});
        let result = client.ok("coderun.approve", approve);
        assert_eq!(result["moved"], moved(&SEVERAL), "after {steps}");
        ready.ends(client);
    }
}

/// While everything goes back, too: the next host finishes the Run or undoes it, and never half of it.
#[test]
fn rn41_a_host_that_ends_while_the_folders_go_back_leaves_no_half() {
    let mut ready = Ready::new();
    let mut ends = 0;
    for steps in 10.. {
        let before = ready.again(several);
        let ended = ready.aside(|runs| {
            runs.fail_write("log", ErrorKind::StorageFull, false);
            runs.crash_after_files(steps);
        });
        if !ended.unwrap_err().message.contains("host stopped") {
            assert_eq!(tree(&ready.rig.repo), before);
            break;
        }
        ends += 1;
        let (client, run) = ready.next_host();
        assert_eq!(run["state"], "approved", "{steps}: {run:#}");
        let after = ready.applied(&before, &SEVERAL);
        assert_eq!(tree(&ready.rig.repo), after, "after {steps}");
        ready.ends(client);
    }
    assert!(ends >= 8, "{ends}");
}

/// What somebody did before the next host started stays, and the folders have their names back.
#[test]
fn rn41_a_change_of_somebody_stops_the_replay_and_the_folders_go_back() {
    let mut ready = Ready::new();
    let four = |ready: &Ready| {
        let ended = ready.aside(|runs| runs.crash_after_files(4)).unwrap_err();
        assert!(ended.message.contains("host stopped"), "{}", ended.message);
    };
    let mut before = ready.again(several);
    four(&ready);
    ready.rig.file("b.txt", "mine\n");
    let (client, run) = ready.next_host();
    assert_eq!(run["state"], "verified", "{run:#}");
    assert_eq!(run["notice"]["code"], "run.notice.applyStopped");
    assert_eq!(run["notice"]["args"]["path"], "b.txt");
    before.insert("b.txt".to_owned(), "file mine\n".to_owned());
    assert_eq!(tree(&ready.rig.repo), before);
    drop(client);
    ready.rig.stop_host();

    // A program made the folder again: both stay, and the notice has both names.
    let mut before = ready.again(several);
    four(&ready);
    ready.rig.file("build/new.o", "new");
    let (client, run) = ready.next_host();
    assert_eq!(run["state"], "verified", "{run:#}");
    let notice = &run["notice"];
    assert_eq!(notice["code"], "run.notice.foldersLeft", "{run:#}");
    assert_eq!(notice["args"]["said"]["code"], "run.notice.folderNotMoved");
    assert_eq!(notice["args"]["said"]["args"]["path"], "build/");
    assert_eq!(notice["args"]["to"], "build.moved-3");
    for path in ["a", "a/b"] {
        before.remove(&format!("build/{path}"));
        before.insert(format!("build.moved-3/{path}"), "folder".to_owned());
    }
    before.insert("build.moved-3".to_owned(), "folder".to_owned());
    before.insert("build/new.o".to_owned(), "file new".to_owned());
    assert_eq!(tree(&ready.rig.repo), before);
    drop(client);
}
