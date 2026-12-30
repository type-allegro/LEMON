//! What a host that stops half way through an approval leaves behind (docs/extension.md section
//! 14.5): at any moment, the next host brings the folder and the journal to one of two states.
//! Either every file of the Run is there and the Run is approved, or the folder is as it was and the
//! Run says why, with the files a person has to look at.
use super::{
    apply::{approve_here, listed},
    support::{Client, Rig, two_agents, wait_for, writes},
};
use lemonade_host::coderun::CodeRuns;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

/// What stands in a folder, without git's own: each path with its kind (`file`, `program`, `link`)
/// and its text. Folders count too, so that an empty one that was left shows.
pub type Tree = BTreeMap<String, String>;

pub fn tree(root: &Path) -> Tree {
    fn walk(root: &Path, dir: &Path, out: &mut Tree) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(root).unwrap().to_string_lossy();
            let name = name.replace('\\', "/");
            let meta = fs::symlink_metadata(&path).unwrap();
            if name == ".git" {
                continue;
            }
            if meta.is_dir() {
                out.insert(name, "folder".to_owned());
                walk(root, &path, out);
            } else if meta.file_type().is_symlink() {
                let to = fs::read_link(&path).unwrap();
                out.insert(name, format!("link to {}", to.display()));
            } else {
                let kind = if mode(&meta) & 0o100 == 0 {
                    "file"
                } else {
                    "program"
                };
                let text = fs::read_to_string(&path).unwrap();
                out.insert(name, format!("{kind} {text}"));
            }
        }
    }
    let mut out = Tree::new();
    walk(root, root, &mut out);
    out
}

#[cfg(unix)]
fn mode(meta: &fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o7777
}

#[cfg(not(unix))]
fn mode(_meta: &fs::Metadata) -> u32 {
    0
}

/// The permission bits of the files of a tree.
fn modes(root: &Path, tree: &Tree) -> BTreeMap<String, u32> {
    tree.iter()
        .filter(|(_, entry)| entry.starts_with("file ") || entry.starts_with("program "))
        .map(|(path, _)| {
            let meta = fs::symlink_metadata(root.join(path)).unwrap();
            (path.clone(), mode(&meta))
        })
        .collect()
}

pub fn copy(from: &Path, to: &Path) {
    let meta = fs::symlink_metadata(from).unwrap();
    if meta.is_dir() {
        fs::create_dir_all(to).unwrap();
        for entry in fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            copy(&entry.path(), &to.join(entry.file_name()));
        }
        fs::set_permissions(to, meta.permissions()).unwrap();
        return;
    }
    #[cfg(unix)]
    if meta.file_type().is_symlink() {
        std::os::unix::fs::symlink(fs::read_link(from).unwrap(), to).unwrap();
        return;
    }
    // The socket of a host is made again by the next one.
    if meta.is_file() {
        fs::copy(from, to).unwrap();
    }
}

/// A verified Run whose folder and journal can be put back to the moment before the approval, for
/// one end of the host after the other.
struct Ready {
    rig: Rig,
    id: String,
    /// The folder before the approval.
    before: Tree,
    modes: BTreeMap<String, u32>,
    /// The folder once the Run is applied.
    after: Tree,
}

impl Ready {
    fn new(mut rig: Rig, id: String) -> Ready {
        rig.stop_host();
        let saved = rig.base.join("saved");
        copy(&rig.repo, &saved.join("repo"));
        copy(&rig.root, &saved.join("root"));
        let before = tree(&rig.repo);
        let modes = modes(&rig.repo, &before);
        approve_here(&mut rig, &id, |_| {}).unwrap();
        let after = tree(&rig.repo);
        assert_ne!(before, after);
        let ready = Ready {
            rig,
            id,
            before,
            modes,
            after,
        };
        ready.again();
        ready
    }

    fn again(&self) {
        let saved = self.rig.base.join("saved");
        for (name, dir) in [("repo", &self.rig.repo), ("root", &self.rig.root)] {
            fs::remove_dir_all(dir).unwrap();
            copy(&saved.join(name), dir);
        }
        assert_eq!(tree(&self.rig.repo), self.before);
    }

    /// Approves in this process; the host ends after `files` files, written or put back.
    fn ends_after(&mut self, files: usize, prepare: impl FnOnce(&CodeRuns)) {
        let ended = approve_here(&mut self.rig, &self.id, |runs| {
            prepare(runs);
            runs.crash_after_files(files);
        })
        .unwrap_err();
        assert!(ended.message.contains("host stopped"), "{}", ended.message);
    }

    /// The next host: the Run once its approval is no longer under way.
    fn next_host(&mut self) -> (Client, Value) {
        let mut client = self.rig.serve();
        let run = client.wait_run(&self.id, "the end of the approval", |run| {
            run["state"] != "applying"
        });
        (client, run)
    }

    #[track_caller]
    fn everything_is_there(&mut self, when: &str) {
        let (mut client, run) = self.next_host();
        assert_eq!(run["state"], "approved", "{when}: {run:#}");
        assert_eq!(tree(&self.rig.repo), self.after, "{when}");
        assert_eq!(client.kind(&self.id, "run.approved").len(), 1, "{when}");
        // The host removes the worktrees now. A git of it that outlives it stands in the folder, and
        // Windows removes no folder in which a process stands (`again`).
        let worktrees = self.rig.root.join("worktrees").join(&self.id);
        wait_for(Duration::from_secs(30), "the worktrees gone", || {
            (!worktrees.exists()).then_some(())
        });
        drop(client);
        self.rig.stop_host();
    }

    /// Nothing is applied and the Run page says `notice`; `mine` is what the person did meanwhile.
    #[track_caller]
    fn nothing_changed(&mut self, notice: &str, args: Value, mine: &[(&str, &str)], when: &str) {
        let (mut client, run) = self.next_host();
        assert_eq!(run["state"], "verified", "{when}: {run:#}");
        assert_eq!(run["notice"]["code"], notice, "{when}: {run:#}");
        assert_eq!(run["notice"]["args"], args, "{when}: {run:#}");
        assert!(client.kind(&self.id, "run.approved").is_empty(), "{when}");
        let mut expected = self.before.clone();
        for (path, entry) in mine {
            expected.insert((*path).to_owned(), (*entry).to_owned());
        }
        let there = tree(&self.rig.repo);
        assert_eq!(there, expected, "{when}");
        let mut modes = modes(&self.rig.repo, &there);
        modes.retain(|path, _| mine.iter().all(|(own, _)| own != path));
        let mut expected = self.modes.clone();
        expected.retain(|path, _| modes.contains_key(path));
        assert_eq!(modes, expected, "{when}");
        drop(client);
        self.rig.stop_host();
    }
}

/// The kinds and rights a checkout on Windows does not have.
#[cfg(unix)]
mod kinds {
    use super::{
        super::{apply::lock, folder::revert, support::now_ms},
        *,
    };
    use lemonade_host::{api::ApiResult, coderun::Driven, journal::Shared};
    use std::{
        collections::BTreeSet,
        io::ErrorKind,
        os::unix::fs::{PermissionsExt, symlink},
        sync::Arc,
    };

    /// How many files the Run of `every_kind` writes.
    const FILES: usize = 11;

    impl Ready {
        /// The name of the file an approval of this Run makes beside the one it writes.
        fn temp(&self) -> String {
            format!(".lemonade-run-{}", self.id)
        }
    }

    /// The session layer of an in-process host whose agents have ended.
    struct NoSessions;

    impl Driven for NoSessions {
        fn call(&self, _journal: &Shared, _method: &str, _params: &Value) -> ApiResult<Value> {
            Ok(json!({}))
        }

        fn catch_up(&self, _journal: &Shared, _sessions: &BTreeSet<i64>) {}
    }

    /// The next host in this process, which itself ends after `files` files.
    fn next_host_ends_after(ready: &mut Ready, files: usize) {
        let runs = CodeRuns::new(&ready.rig.root);
        runs.crash_after_files(files);
        let journal = Arc::new(Shared::open(&ready.rig.root));
        journal.open_existing();
        runs.connect(Arc::clone(&journal), Arc::new(NoSessions));
        // A command waits for the replay.
        let params = json!({"run": ready.id, "digest": "", "command": "approve-here"});
        lemonade_host::coderun::call_method(&runs, &journal, "coderun.approve", &params, now_ms())
            .unwrap_err();
    }

    fn set(rig: &Rig, path: &str, mode: u32) {
        fs::set_permissions(rig.repo.join(path), fs::Permissions::from_mode(mode)).unwrap();
    }

    /// A Run that changes files in every way git knows. They are written in this order:
    /// `gone.txt` (deleted), `swap` (deleted, a folder takes its place), `bin/both.sh` (new text, still a program), `link.txt` (a link that
    /// becomes a file with the same bytes), `new/deep/a.txt` (added), `old.txt` (new text),
    /// `plain.txt` (a file that becomes a link with the same bytes), `swap/in.txt` (added), `tool.sh` (only the right to
    /// run), `was.sh` (only loses it), `zdir/z.txt` (new text).
    fn every_kind() -> Ready {
        let mut rig = Rig::new();
        rig.file("target.txt", "target");
        rig.file("plain.txt", "target.txt");
        symlink("target.txt", rig.repo.join("link.txt")).unwrap();
        for path in [
            "gone.txt",
            "swap",
            "old.txt",
            "tool.sh",
            "was.sh",
            "bin/both.sh",
            "zdir/z.txt",
        ] {
            rig.file(path, "one");
        }
        set(&rig, "was.sh", 0o755);
        set(&rig, "bin/both.sh", 0o755);
        set(&rig, "old.txt", 0o600);
        rig.commit("files of every kind");
        rig.scenario(
            "claude",
            None,
            json!([
                {"expect": "user"},
                {"run": "chmod +x tool.sh && chmod -x was.sh && rm gone.txt"},
                {"run": "rm plain.txt && ln -s target.txt plain.txt"},
                {"run": "rm link.txt && printf target.txt > link.txt"},
                {"write": {"path": "new/deep/a.txt", "text": "from a"}},
                {"run": "rm swap && mkdir swap && printf two > swap/in.txt"},
                {"run": "printf two > old.txt && printf two > bin/both.sh"},
                {"result": "Done with the task."}
            ]),
        );
        rig.scenario("codex", None, writes(0, &[("zdir/z.txt", "two")]));
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let run = client.start_run(&workspace, two_agents(), "git --version", "start-kinds");
        let id = run["id"].as_str().unwrap().to_owned();
        client.wait_state(&id, "verified");
        drop(client);
        let ready = Ready::new(rig, id);
        for (path, entry) in [
            ("bin/both.sh", "program two"),
            ("link.txt", "file target.txt"),
            ("new/deep/a.txt", "file from a"),
            ("old.txt", "file two"),
            ("plain.txt", "link to target.txt"),
            ("swap", "folder"),
            ("swap/in.txt", "file two"),
            ("tool.sh", "program one"),
            ("was.sh", "file one"),
            ("zdir/z.txt", "file two"),
        ] {
            assert_eq!(ready.after[path], entry, "{path}");
        }
        assert!(!ready.after.contains_key("gone.txt"));
        ready
    }

    #[test]
    fn a_host_that_ends_before_between_or_after_the_files_leaves_them_to_the_next() {
        let mut ready = every_kind();
        for files in 0..=FILES {
            ready.again();
            ready.ends_after(files, |_| {});
            let written = tree(&ready.rig.repo);
            assert_eq!(written == ready.before, files == 0, "after {files} files");
            assert_eq!(
                written == ready.after,
                files == FILES,
                "after {files} files"
            );
            ready.everything_is_there(&format!("after {files} files"));
        }
    }

    #[test]
    fn a_host_that_ends_inside_a_write_leaves_nothing_beside_the_file() {
        let mut ready = every_kind();
        // The next file is new/deep/a.txt: its folders and half of the file beside it are there.
        for (mine, notice) in [(false, ""), (true, "run.notice.applyStopped")] {
            ready.again();
            ready.ends_after(4, |_| {});
            let folder = ready.rig.repo.join("new/deep");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(ready.temp()), "fr").unwrap();
            if mine {
                fs::write(ready.rig.repo.join("old.txt"), "mine").unwrap();
                let args = json!({"path": "old.txt"});
                ready.nothing_changed(notice, args, &[("old.txt", "file mine")], "inside a write");
            } else {
                ready.everything_is_there("inside a write");
            }
        }
    }

    #[test]
    fn a_host_that_ends_while_files_go_back_leaves_one_of_the_two_states() {
        let mut ready = every_kind();
        let last = FILES - 1;
        // The last file cannot be written, and the host ends after `back` files went back: with
        // all of them back it ends before the journal says so.
        for back in [0, 1, 4, last] {
            for still in [false, true] {
                ready.again();
                ready.ends_after(last + back, |runs| {
                    runs.fail_write("zdir/z.txt", ErrorKind::StorageFull, false);
                });
                let all = tree(&ready.rig.repo) == ready.before;
                assert_eq!(all, back == last, "{back} files are back");
                let when = format!("{back} files were back, the cause stays: {still}");
                if still {
                    lock(&ready.rig, "zdir/z.txt", true);
                    let args = json!({"path": "zdir/z.txt"});
                    ready.nothing_changed("run.notice.writeDenied", args, &[], &when);
                    lock(&ready.rig, "zdir/z.txt", false);
                } else {
                    ready.everything_is_there(&when);
                }
            }
        }
        // The next host ends the same way while it puts the files back.
        ready.again();
        ready.ends_after(6, |_| {});
        fs::write(ready.rig.repo.join("zdir/z.txt"), "mine").unwrap();
        next_host_ends_after(&mut ready, 2);
        assert_ne!(tree(&ready.rig.repo), ready.before);
        let args = json!({"path": "zdir/z.txt"});
        let mine = [("zdir/z.txt", "file mine")];
        ready.nothing_changed("run.notice.applyStopped", args, &mine, "the second host");
    }

    /// Whether the journal refuses the end of an approval.
    fn journal_refuses(ready: &Ready, on: bool) {
        let shared = Shared::open(&ready.rig.root);
        shared
            .with(|j| {
                let sql = if on {
                    "CREATE TRIGGER no_end BEFORE UPDATE ON coderun_approvals
                       BEGIN SELECT RAISE(ABORT, 'refused'); END;
                     CREATE TRIGGER no_stop BEFORE DELETE ON coderun_approvals
                       BEGIN SELECT RAISE(ABORT, 'refused'); END;"
                } else {
                    "DROP TRIGGER no_end; DROP TRIGGER no_stop;"
                };
                j.db_for_tests().execute_batch(sql).unwrap();
                Ok(())
            })
            .unwrap();
    }

    /// The approval stopped and the journal could not take that: the next host says so and does
    /// not apply the Run after all.
    #[test]
    fn an_approval_that_ended_without_the_journal_stays_ended() {
        let mut ready = every_kind();
        journal_refuses(&ready, true);
        let refusal = approve_here(&mut ready.rig, &ready.id, |_| {}).unwrap_err();
        assert!(refusal.message.contains("could not record"), "{refusal:?}");
        assert_eq!(tree(&ready.rig.repo), ready.before);
        journal_refuses(&ready, false);
        ready.nothing_changed("run.notice.notRecorded", json!({}), &[], "no journal");
    }

    /// On a full disk neither the journal nor a new file takes that an approval stopped. The person was
    /// told that nothing is applied, so no host applies the Run later.
    #[test]
    fn an_approval_that_ended_on_a_full_disk_stays_ended() {
        let mut ready = every_kind();
        let full = |runs: &CodeRuns| {
            runs.fail_write("zdir/z.txt", ErrorKind::StorageFull, false);
            runs.fail_write("stopped", ErrorKind::StorageFull, false);
        };
        journal_refuses(&ready, true);
        let refusal = approve_here(&mut ready.rig, &ready.id, full).unwrap_err();
        assert!(refusal.message.contains("the disk is full"), "{refusal:?}");
        assert_eq!(tree(&ready.rig.repo), ready.before);
        // The copies that nobody needs any more give their space back.
        let kept = format!("tmp/coderun/apply-{}", ready.id);
        let names = |kept: &str| {
            let entries = fs::read_dir(ready.rig.root.join(kept)).unwrap();
            let mut names: Vec<_> = entries.map(|e| e.unwrap().file_name()).collect();
            names.sort();
            names
        };
        assert_eq!(names(&kept), ["list.json", "stopped"]);
        journal_refuses(&ready, false);
        ready.nothing_changed("run.notice.notRecorded", json!({}), &[], "no room");
        // The next host names what the one before could not put back, and writes nothing.
        ready.again();
        journal_refuses(&ready, true);
        approve_here(&mut ready.rig, &ready.id, |runs| {
            full(runs);
            runs.fail_write("old.txt", ErrorKind::StorageFull, true);
        })
        .unwrap_err();
        journal_refuses(&ready, false);
        let args = json!({"files": "old.txt"});
        let mine = [("old.txt", "file two")];
        ready.nothing_changed("run.notice.notRecordedHalf", args, &mine, "one left");
    }

    /// A folder that a cut-off write made stands where a file of the person is to go back.
    #[test]
    fn a_file_goes_back_where_a_folder_was_begun() {
        let mut ready = every_kind();
        // `swap` is deleted, and the next file is swap/in.txt.
        ready.ends_after(7, |_| {});
        let folder = ready.rig.repo.join("swap");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join(ready.temp()), "tw").unwrap();
        fs::write(ready.rig.repo.join("old.txt"), "mine").unwrap();
        let args = json!({"path": "old.txt"});
        let mine = [("old.txt", "file mine")];
        ready.nothing_changed("run.notice.applyStopped", args, &mine, "a folder");
    }

    /// The next host finds every file written, and neither the copies nor git say what stood there: no
    /// revert takes one of them for a new file.
    #[test]
    fn a_file_whose_content_before_is_lost_is_never_reverted_as_a_new_one() {
        let mut ready = every_kind();
        ready.ends_after(FILES, |_| {});
        let kept = format!("tmp/coderun/apply-{}", ready.id);
        fs::remove_dir_all(ready.rig.root.join(kept)).unwrap();
        let (objects, away) = (
            ready.rig.repo.join(".git/objects"),
            ready.rig.repo.join(".git/away"),
        );
        fs::rename(&objects, &away).unwrap();
        fs::create_dir(&objects).unwrap();
        let (mut client, run) = ready.next_host();
        assert_eq!(run["state"], "approved", "{run:#}");
        fs::remove_dir_all(&objects).unwrap();
        fs::rename(&away, &objects).unwrap();
        let target =
            json!({"workspace": run["workspace"], "target": {"kind": "run", "run": ready.id}});
        let preview = client.ok("revert.preview", target);
        // It goes on with the files the Run added, and names the others.
        let rows = preview["files"].as_array().unwrap();
        let added = |row: &Value| !ready.before.contains_key(row["path"].as_str().unwrap());
        assert!(!rows.is_empty() && rows.iter().all(added), "{rows:#?}");
        let left = &preview["also"][0]["text"];
        assert_eq!(left["code"], "revert.also.unrecordedMore", "{left}");
        let run_left = tree(&ready.rig.repo);
        let target = json!({"kind": "run", "run": ready.id});
        let workspace = run["workspace"].as_str().unwrap();
        revert(&mut client, workspace, target, "revert-lost");
        let there = tree(&ready.rig.repo);
        for (path, was) in &ready.before {
            // The folder that took the place of a file held the Run's file alone: it went with it.
            let of_the_run = |left: &&String| *left == "folder" && was != "folder";
            let left = run_left.get(path).filter(|left| !of_the_run(left));
            assert_eq!(there.get(path), left, "{path}");
        }
    }

    #[test]
    fn the_notice_names_every_file_that_may_hold_a_part_of_the_result() {
        let mut ready = every_kind();
        let write = |ready: &Ready, path: &str| {
            fs::write(ready.rig.repo.join(path), "mine").unwrap();
        };
        // LEMON had written old.txt: what the person made of it holds a part of the Run.
        ready.ends_after(6, |_| {});
        write(&ready, "old.txt");
        let args = json!({"path": "old.txt"});
        let mine = [("old.txt", "file mine")];
        ready.nothing_changed("run.notice.applyStopped", args, &mine, "one file");
        // More than one, one of them not written yet.
        ready.again();
        ready.ends_after(6, |_| {});
        write(&ready, "zdir/z.txt");
        write(&ready, "bin/both.sh");
        write(&ready, "old.txt");
        let mine = [
            ("bin/both.sh", "program mine"),
            ("old.txt", "file mine"),
            ("zdir/z.txt", "file mine"),
        ];
        let args = json!({"path": "bin/both.sh", "changed": "bin/both.sh, old.txt, zdir/z.txt"});
        ready.nothing_changed("run.notice.applyStoppedChanged", args, &mine, "three files");
        // Only the right to run, which is a change of its own.
        ready.again();
        ready.ends_after(6, |_| {});
        set(&ready.rig, "old.txt", 0o755);
        let args = json!({"path": "old.txt"});
        let mine = [("old.txt", "program two")];
        ready.nothing_changed("run.notice.applyStopped", args, &mine, "a mode");
        // And one that LEMON cannot put back.
        ready.again();
        ready.ends_after(6, |_| {});
        write(&ready, "old.txt");
        lock(&ready.rig, "bin/both.sh", true);
        let args = json!({"path": "old.txt", "files": "bin/both.sh", "changed": "old.txt"});
        let mine = [("old.txt", "file mine"), ("bin/both.sh", "program two")];
        ready.nothing_changed("run.notice.applyStoppedHalfMixed", args, &mine, "both");
        // What stood there before stays with LEMON: the host log says where.
        let kept = format!("tmp/coderun/apply-{}.left/bin/both.sh", ready.id);
        let kept = fs::read_to_string(ready.rig.root.join(kept)).unwrap();
        assert_eq!(kept, "one");
        lock(&ready.rig, "bin/both.sh", false);
        // git cannot give the Run's version of a file that is not written yet.
        ready.again();
        ready.ends_after(6, |_| {});
        let objects = ready.rig.repo.join(".git/objects");
        fs::rename(&objects, ready.rig.repo.join(".git/away")).unwrap();
        fs::create_dir(&objects).unwrap();
        let (mut client, run) = ready.next_host();
        assert_eq!(run["notice"]["code"], "run.notice.applyUnread", "{run:#}");
        assert_eq!(run["notice"]["args"], json!({"path": "plain.txt"}));
        assert!(client.kind(&ready.id, "run.approved").is_empty());
        assert_eq!(tree(&ready.rig.repo), ready.before);
    }

    /// An approval that an older host stored says less of each file, and that host named the file it
    /// was writing by its process.
    #[test]
    fn an_approval_of_an_older_host_ends_in_one_of_the_two_states_too() {
        let mut ready = every_kind();
        let older = |ready: &Ready, copies: bool| {
            let shared = Shared::open(&ready.rig.root);
            shared
                .with(|j| {
                    let db = j.db_for_tests();
                    let files: String = db
                        .query_row("SELECT files FROM coderun_approvals", [], |r| r.get(0))
                        .unwrap();
                    let mut files: Vec<Value> = serde_json::from_str(&files).unwrap();
                    for file in &mut files {
                        let file = file.as_object_mut().unwrap();
                        file.remove("after").unwrap();
                        if copies {
                            file["before"].as_object_mut().unwrap().remove("sha256");
                        } else {
                            file.remove("before").unwrap();
                        }
                    }
                    let files = serde_json::to_string(&files).unwrap();
                    db.execute("UPDATE coderun_approvals SET files=?1", [files])
                        .unwrap();
                    Ok(())
                })
                .unwrap();
            if !copies {
                let kept = format!("tmp/coderun/apply-{}", ready.id);
                fs::remove_dir_all(ready.rig.root.join(kept)).unwrap();
            }
            fs::write(ready.rig.repo.join("zdir/.lemonade-run-4242"), "tw").unwrap();
        };
        for copies in [true, false] {
            for files in [0, 6, FILES] {
                ready.again();
                ready.ends_after(files, |_| {});
                older(&ready, copies);
                ready.everything_is_there(&format!("{files} files, copies: {copies}"));
            }
        }
        // With its copies everything goes back; the modes of git are all it knows without them.
        ready.again();
        ready.ends_after(6, |_| {});
        older(&ready, true);
        fs::write(ready.rig.repo.join("zdir/z.txt"), "mine").unwrap();
        let args = json!({"path": "zdir/z.txt"});
        let mine = [("zdir/z.txt", "file mine")];
        ready.nothing_changed("run.notice.applyStopped", args, &mine, "an older host");
        ready.again();
        ready.ends_after(6, |_| {});
        older(&ready, false);
        fs::write(ready.rig.repo.join("zdir/z.txt"), "mine").unwrap();
        let (_, run) = ready.next_host();
        assert_eq!(run["notice"]["code"], "run.notice.applyStopped", "{run:#}");
        let mut expected = ready.before.clone();
        expected.insert("zdir/z.txt".to_owned(), "file mine".to_owned());
        // Nor does such an approval say which folders it made: they stay, empty.
        for folder in ["new", "new/deep"] {
            expected.insert(folder.to_owned(), "folder".to_owned());
        }
        assert_eq!(tree(&ready.rig.repo), expected);
    }

    /// On a full disk the copy LEMON kept takes the place of the file, and a program stays one.
    #[test]
    fn a_program_goes_back_as_one_on_a_full_disk() {
        let mut ready = every_kind();
        ready.ends_after(6, |_| {});
        fs::write(ready.rig.repo.join("zdir/z.txt"), "mine").unwrap();
        // No new file can be made beside bin/both.sh, as on a full disk: a folder has its name.
        for name in [
            ready.temp(),
            format!(".lemonade-run-{}", std::process::id()),
        ] {
            fs::create_dir_all(ready.rig.repo.join("bin").join(name).join("full")).unwrap();
        }
        next_host_ends_after(&mut ready, usize::MAX);
        let there = tree(&ready.rig.repo);
        assert_eq!(there["bin/both.sh"], "program one");
        assert_eq!(there["old.txt"], "file one");
    }
}

/// Section 14.5: what the person saves while LEMON writes the other files stays.
#[test]
fn a_file_saved_right_before_its_write_stays() {
    let mut rig = Rig::new();
    rig.file("zdir/z.txt", "one");
    rig.commit("one more file");
    let names: Vec<String> = (0..400).map(|n| format!("many/f{n:03}.txt")).collect();
    let files: Vec<(&str, &str)> = names.iter().map(|n| (n.as_str(), "from a")).collect();
    rig.scenario("claude", None, writes(0, &files));
    rig.scenario(
        "codex",
        None,
        writes(0, &[("zdir/z.txt", "from b"), ("znew.txt", "from b")]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-saved");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    drop(client);
    let mut ready = Ready::new(rig, id);
    // An existing file, and one that is not there yet; in an approval, and in its replay.
    let moments = [
        ("zdir/z.txt", false),
        ("znew.txt", false),
        ("zdir/z.txt", true),
    ];
    for (path, replayed) in moments {
        ready.again();
        if replayed {
            ready.ends_after(0, |_| {});
        }
        let repo = ready.rig.repo.clone();
        let person = thread::spawn(move || {
            let started = Instant::now();
            while !repo.join("many/f000.txt").exists() {
                assert!(
                    started.elapsed() < Duration::from_secs(60),
                    "nothing was written"
                );
                thread::yield_now();
            }
            fs::write(repo.join(path), "mine").unwrap();
            assert!(
                !repo.join("many/f399.txt").exists(),
                "the person came too late"
            );
        });
        if replayed {
            drop(ready.next_host());
            person.join().unwrap();
        } else {
            let id = ready.id.clone();
            let refusal = approve_here(&mut ready.rig, &id, |_| {});
            person.join().unwrap();
            let coded = refusal.unwrap_err().coded.unwrap();
            assert_eq!(coded.code, "run.refused.folderChanged");
            assert_eq!(coded.args, json!({"paths": path}));
        }
        let mine = [(path, "file mine")];
        let args = json!({"path": path});
        ready.nothing_changed("run.notice.fileChanged", args, &mine, path);
    }
}

/// The real host, killed at one moment after the other while it applies a Run of many files.
#[test]
fn a_host_killed_at_any_moment_of_an_approval_leaves_one_of_the_two_states() {
    let mut rig = Rig::new();
    for n in 0..60 {
        rig.file(&format!("old/f{n:02}.txt"), "one");
    }
    rig.commit("sixty files");
    let old: Vec<String> = (0..60).map(|n| format!("old/f{n:02}.txt")).collect();
    let new: Vec<String> = (0..60).map(|n| format!("new/d{n:02}/f.txt")).collect();
    let texts = |names: &'_ [String]| -> Vec<(String, String)> {
        names
            .iter()
            .map(|n| (n.clone(), "two".repeat(4000)))
            .collect()
    };
    let (old, new) = (texts(&old), texts(&new));
    let of = |files: &[(String, String)]| {
        let files: Vec<(&str, &str)> = files.iter().map(|(a, b)| (&a[..], &b[..])).collect();
        writes(0, &files)
    };
    rig.scenario("claude", None, of(&old));
    rig.scenario("codex", None, of(&new));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-killed");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    drop(client);
    let mut ready = Ready::new(rig, id);
    let mut half = 0;
    // The new files come first, then the others.
    let written = |repo: &Path, step: usize| match step {
        0..5 => repo.join(&new[step * 14].0).exists(),
        _ => fs::metadata(repo.join(&old[(step - 5) * 20].0)).is_ok_and(|m| m.len() > 3),
    };
    for step in 0..8 {
        ready.again();
        let mut client = ready.rig.serve();
        let id = ready.id.clone();
        let approving = thread::spawn(move || {
            let preview = client.ok("coderun.preview", json!({"run": id}));
            let params =
                json!({"run": id, "digest": preview["digest"], "command": "approve-killed"});
            let _ = client.try_rpc("coderun.approve", params, Duration::from_secs(20));
        });
        let started = Instant::now();
        while !written(&ready.rig.repo, step) {
            assert!(
                started.elapsed() < Duration::from_secs(60),
                "nothing was written"
            );
            thread::yield_now();
        }
        ready.rig.kill_host();
        approving.join().unwrap();
        let left = tree(&ready.rig.repo);
        half += usize::from(left != ready.before && left != ready.after);
        ready.everything_is_there(&format!("killed at step {step}"));
    }
    assert!(half > 3, "the host was killed half way only {half} times");
    assert_eq!(listed(&ready.rig.repo), ["README.md", "new", "old", "src"]);
}

/// What stood in the folder is kept until the approval ended, and no longer.
#[test]
fn the_copies_an_approval_kept_are_gone_when_it_ended() {
    let mut rig = Rig::new();
    rig.scenario("claude", None, writes(0, &[("README.md", "from a")]));
    rig.scenario("codex", None, writes(0, &[("b.txt", "from b")]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-copies");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_state(&id, "verified");
    drop(client);
    let mut ready = Ready::new(rig, id);
    let kept: PathBuf = ready
        .rig
        .root
        .join("tmp/coderun")
        .join(format!("apply-{}", ready.id));
    ready.ends_after(1, |_| {});
    assert!(kept.join("0").is_file() || kept.join("1").is_file());
    ready.everything_is_there("one file");
    assert!(!kept.exists());
}
