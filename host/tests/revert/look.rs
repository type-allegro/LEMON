//! The look at a tree when a turn begins (docs/extension.md section 4.8): what a command changes is
//! measured against what was there, and a file is taken for a new one only when the tree was listed
//! without it between the prompt and the command. The host's own passes run here, with real times.
//! Synthetic data only.
use super::{
    attrib::{NEW, OLD, Rig, git},
    unrecorded::{FILE, is_new, is_unrecorded, newest, preview, turn_over, view},
};
use lemonade_host::{
    journal::{Shared, ingest_spool},
    transcript::now_ms,
};
use serde_json::{Value, json};
use std::{fs, thread::sleep, time::Duration};

/// Longer than the slack of a file time in whole seconds.
const A_WHILE: Duration = Duration::from_millis(2_100);

/// What the host does every 250 ms, until every look and every scan ran.
fn passes(rig: &Rig) {
    loop {
        ingest_spool(&rig.shared);
        let waiting = rig
            .shared
            .with(|j| Ok(j.looks_waiting() + j.scans_waiting()))
            .unwrap();
        if waiting == 0 {
            return;
        }
        sleep(Duration::from_millis(50));
    }
}

/// The session starts and the person's prompt starts its turn, now.
fn begins(rig: &mut Rig) {
    rig.t0 = now_ms() - 500;
    rig.start();
}

/// The person's next prompt, now.
fn prompts(rig: &Rig) {
    rig.hook(
        "post",
        now_ms(),
        json!({ "hook_event_name": "UserPromptSubmit", "prompt": "And now the cents" }),
        json!([]),
    );
}

fn stops(rig: &Rig) {
    rig.hook(
        "post",
        now_ms(),
        json!({ "hook_event_name": "Stop", "last_assistant_message": "Done." }),
        json!([]),
    );
}

fn bash(rig: &Rig, phase: &str, call: &str) {
    let hook = if phase == "pre" {
        "PreToolUse"
    } else {
        "PostToolUse"
    };
    rig.hook(
        phase,
        now_ms(),
        json!({
            "hook_event_name": hook, "tool_name": "Bash", "tool_use_id": call,
            "tool_input": { "command": "node build.mjs" },
            "tool_response": { "stdout": "", "stderr": "", "interrupted": false },
        }),
        json!([]),
    );
}

/// A command of the agent that does `change`.
fn runs(rig: &Rig, call: &str, change: impl FnOnce()) {
    bash(rig, "pre", call);
    change();
    bash(rig, "post", call);
}

/// Puts another file in the place of `path`, as `sed -i` and most programs do.
fn replace(rig: &Rig, path: &str, text: &str) {
    rig.put("src/.tmp", text);
    fs::rename(rig.repo.join("src/.tmp"), rig.repo.join(path)).unwrap();
}

/// The newest edit is a change of `before`, and its revert brings that back.
fn is_a_change_of(rig: &Rig, before: &str) {
    turn_over(rig);
    let (episode, event) = newest(rig);
    let file = view(rig, episode, FILE);
    assert_eq!(file["status"], "modified", "{file:#}");
    assert_eq!(file["baseText"], before, "{file:#}");
    assert_eq!(file["revertable"], true, "{file:#}");
    assert_ne!(file["edits"][0]["diff"], json!(null), "{file:#}");
    let plan = preview(rig, json!({ "kind": "edit", "event": event }));
    assert_eq!(plan["files"][0]["action"], "restore", "{plan:#}");
    rig.apply(&plan);
    assert_eq!(rig.read(FILE).as_deref(), Some(before));
}

fn edits(rig: &Rig) -> i64 {
    rig.count("SELECT COUNT(*) FROM events WHERE kind='edit'")
}

#[test]
fn an_old_file_a_command_put_another_in_the_place_of() {
    let mut rig = Rig::new(&[]);
    rig.put(FILE, OLD);
    sleep(A_WHILE);
    begins(&mut rig);
    passes(&rig);
    // It is what was there, and no change of anybody.
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM versions WHERE origin='baseline'"),
        1
    );
    assert_eq!(rig.count("SELECT COUNT(*) FROM versions"), 1);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_a_change_of(&rig, OLD);
}

#[test]
fn without_a_look_before_the_command_the_same_file_is_not_a_new_one() {
    // The host hears of the prompt and of the command in one pass, as on a busy computer.
    let mut rig = Rig::new(&[]);
    rig.put(FILE, OLD);
    sleep(A_WHILE);
    begins(&mut rig);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    assert_eq!(edits(&rig), 1);
    is_unrecorded(&rig);
}

#[test]
fn a_file_a_command_really_made() {
    let mut rig = Rig::new(&[]);
    begins(&mut rig);
    passes(&rig);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_new(&rig);
}

/// A host that ends before its look leaves it to the next one (docs/desktop.md section 16.1), which
/// makes it before the command as well as the first would have.
#[test]
fn a_look_that_was_due_when_the_host_ended() {
    for old in [true, false] {
        let mut rig = Rig::new(&[]);
        if old {
            rig.put(FILE, OLD);
            sleep(A_WHILE);
        }
        begins(&mut rig);
        rig.shared = Shared::open(&rig.root);
        passes(&rig);
        runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
        passes(&rig);
        if old {
            let file = view(&rig, newest(&rig).0, FILE);
            assert_eq!(file["status"], "modified", "{file:#}");
            assert_eq!(file["baseText"], OLD, "{file:#}");
        } else {
            is_new(&rig);
        }
    }
}

/// Two hosts ended before the look, and a command of the turn wrote the file meanwhile: nobody knows
/// what it was, and least of all is it what the command wrote.
#[test]
fn a_command_between_two_hosts_that_ended_before_their_look() {
    for (old, told) in [(true, true), (true, false), (false, true), (false, false)] {
        let mut rig = Rig::new(&[]);
        if old {
            rig.put(FILE, OLD);
            sleep(A_WHILE);
        }
        begins(&mut rig);
        rig.shared = Shared::open(&rig.root);
        bash(&rig, "pre", "toolu_c1");
        replace(&rig, FILE, NEW);
        if told {
            bash(&rig, "post", "toolu_c1");
        }
        rig.shared = Shared::open(&rig.root);
        passes(&rig);
        if !told {
            // Its end is told after the look of the third host.
            bash(&rig, "post", "toolu_c1");
            passes(&rig);
        }
        assert_eq!(edits(&rig), 1, "old {old}, told {told}");
        is_unrecorded(&rig);
    }
}

/// What a tree listed is in the memory of its host: the next one cannot say that a file was not
/// there before the command.
#[test]
fn a_look_of_the_host_before() {
    let mut rig = Rig::new(&[]);
    begins(&mut rig);
    passes(&rig);
    rig.shared = Shared::open(&rig.root);
    passes(&rig);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_unrecorded(&rig);
}

/// Its turn began more than 30 minutes ago, so no look is made for it.
#[test]
fn a_session_that_began_long_before_the_host() {
    for old in [true, false] {
        let mut rig = Rig::new(&[]);
        if old {
            rig.put(FILE, OLD);
            sleep(A_WHILE);
        }
        rig.t0 = now_ms() - 31 * 60_000;
        rig.start();
        rig.shared = Shared::open(&rig.root);
        passes(&rig);
        runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
        passes(&rig);
        is_unrecorded(&rig);
        // Its next turn begins with a look.
        sleep(A_WHILE);
        rig.put("src/other.js", OLD);
        sleep(A_WHILE);
        prompts(&rig);
        passes(&rig);
        runs(&rig, "toolu_c2", || replace(&rig, "src/other.js", NEW));
        passes(&rig);
        let file = view(&rig, newest(&rig).0, "src/other.js");
        assert_eq!(file["baseText"], OLD, "{file:#}");
    }
}

#[test]
fn a_tree_with_more_files_than_a_look_reads() {
    let mut rig = Rig::new(&[]);
    fs::create_dir(rig.repo.join("data")).unwrap();
    for n in 0..600 {
        rig.put(&format!("data/f{n:03}.txt"), OLD);
    }
    // After the 600 in the order of Git, and one that is too large to be read.
    rig.put(FILE, OLD);
    rig.put("src/large.js", &"x".repeat(3 * 1024 * 1024));
    sleep(A_WHILE);
    begins(&mut rig);
    passes(&rig);
    assert_eq!(rig.count("SELECT COUNT(*) FROM versions"), 500);
    // The scan sees 500 files too: the 600 go, and the others come within its limit.
    runs(&rig, "toolu_c1", || {
        fs::remove_dir_all(rig.repo.join("data")).unwrap();
        replace(&rig, "src/large.js", NEW);
        rig.put("src/made.js", NEW);
        replace(&rig, FILE, NEW);
    });
    passes(&rig);
    let episode = newest(&rig).0;
    for path in [FILE, "src/large.js"] {
        let file = view(&rig, episode, path);
        assert_eq!(file["status"], "modified", "{file:#}");
        assert_eq!(file["baseText"], json!(null), "{file:#}");
        assert_eq!(file["revertable"]["code"], "changes.revertable.noVersion");
    }
    let made = view(&rig, episode, "src/made.js");
    assert_eq!(made["status"], "added", "{made:#}");
    turn_over(&rig);
    let target = json!({ "kind": "file", "episode": episode, "path": "src/made.js" });
    let plan = preview(&rig, target);
    assert_eq!(plan["files"][0]["action"], "delete", "{plan:#}");
}

#[test]
fn a_file_the_person_made_between_two_turns() {
    let mut rig = Rig::new(&[]);
    begins(&mut rig);
    passes(&rig);
    stops(&rig);
    // In an editor that tells LEMON nothing.
    rig.put(FILE, OLD);
    sleep(A_WHILE);
    prompts(&rig);
    passes(&rig);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_a_change_of(&rig, OLD);
}

#[test]
fn a_file_the_person_changed_between_two_turns_keeps_that_change() {
    let mut rig = Rig::new(&[(FILE, "export const money = 0;\n")]);
    begins(&mut rig);
    passes(&rig);
    runs(&rig, "toolu_c1", || {
        replace(&rig, FILE, "export const money = 1;\n")
    });
    passes(&rig);
    stops(&rig);
    sleep(A_WHILE);
    rig.put(FILE, OLD);
    sleep(A_WHILE);
    prompts(&rig);
    passes(&rig);
    let outside = "SELECT COUNT(*) FROM versions WHERE origin='outside'";
    assert_eq!(
        rig.count(outside),
        1,
        "the person's change is nobody's edit"
    );
    runs(&rig, "toolu_c2", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_a_change_of(&rig, OLD);
}

#[test]
fn what_the_person_had_not_committed_is_not_the_commands() {
    let mut rig = Rig::new(&[(FILE, "export const money = 0;\n")]);
    rig.put(FILE, OLD);
    sleep(A_WHILE);
    begins(&mut rig);
    passes(&rig);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_a_change_of(&rig, OLD);
    // Written as the prompt was sent: the look cannot tell whose it is, and Git's text is not what
    // the command found.
    let mut rig = Rig::new(&[(FILE, "export const money = 0;\n")]);
    rig.put(FILE, OLD);
    begins(&mut rig);
    passes(&rig);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_unrecorded(&rig);
    // As it was committed, it is known without a version.
    let mut rig = Rig::new(&[(FILE, OLD)]);
    begins(&mut rig);
    passes(&rig);
    assert_eq!(rig.count("SELECT COUNT(*) FROM versions"), 0);
    runs(&rig, "toolu_c1", || replace(&rig, FILE, NEW));
    passes(&rig);
    is_a_change_of(&rig, OLD);
}

const COMMITTED: &str = "one\ntwo\nthree\nfour\nfive\n";
/// With a line of the person that nobody committed, and that with the change of the command.
const MINE: &str = "one\nmine\ntwo\nthree\nfour\nfive\n";
const BOTH: &str = "one\nmine\ntwo\nthree\nfour\nFIVE\n";
const ASSUMED: &str = "revert.also.assumedHead";

/// A command changes a file that holds a line of the person, with a look before it or without.
fn changes_my_file(rig: &mut Rig, looked: bool, paths: &[&str]) {
    for path in paths {
        rig.put(path, MINE);
    }
    sleep(A_WHILE);
    begins(rig);
    if looked {
        passes(rig);
    }
    runs(rig, "toolu_c1", || {
        for path in paths {
            replace(rig, path, BOTH);
        }
    });
    passes(rig);
    turn_over(rig);
}

fn notes(plan: &Value) -> Vec<&Value> {
    let also = plan["also"].as_array().unwrap().iter();
    also.filter(|a| a["text"]["code"].as_str().unwrap().starts_with(ASSUMED))
        .map(|a| &a["text"])
        .collect()
}

/// Applies a revert; `change` names it.
fn apply(rig: &Rig, plan: &Value, change: &str) {
    assert_eq!(plan["ok"], true, "{plan:#}");
    rig.call(
        "revert.apply",
        json!({
            "workspace": rig.ws, "preview": plan["id"], "digest": plan["digest"],
            "retire": [], "change": change,
        }),
    );
}

#[test]
fn a_revert_takes_back_the_change_of_the_command_alone() {
    let mut rig = Rig::new(&[(FILE, COMMITTED)]);
    changes_my_file(&mut rig, true, &[FILE]);
    let (episode, event) = newest(&rig);
    let file = view(&rig, episode, FILE);
    assert_eq!(file["baseText"], MINE, "{file:#}");
    assert_eq!((&file["added"], &file["removed"]), (&json!(1), &json!(1)));
    assert_eq!(file.get("assumedHead"), None, "{file:#}");
    let plan = preview(&rig, json!({ "kind": "edit", "event": event }));
    assert_eq!(notes(&plan), Vec::<&Value>::new(), "{plan:#}");
    apply(&rig, &plan, "r-1");
    assert_eq!(rig.read(FILE).as_deref(), Some(MINE));
}

#[test]
fn without_a_look_a_revert_says_that_what_was_not_committed_goes_too() {
    let mut rig = Rig::new(&[(FILE, COMMITTED)]);
    changes_my_file(&mut rig, false, &[FILE]);
    let (episode, event) = newest(&rig);
    let file = view(&rig, episode, FILE);
    assert_eq!(file["assumedHead"], true, "{file:#}");
    assert_eq!(file["baseText"], COMMITTED);
    let list = rig.call(
        "changes.list",
        json!({ "workspace": rig.ws, "scope": { "episode": episode } }),
    );
    assert_eq!(list["files"][0]["assumedHead"], true, "{list:#}");
    // The person reads it before anything is written, however the revert is asked for.
    for target in [
        json!({ "kind": "episode", "episode": episode }),
        json!({ "kind": "edit", "event": event }),
    ] {
        let plan = preview(&rig, target);
        let said = notes(&plan);
        assert_eq!(said.len(), 1, "{plan:#}");
        assert_eq!(said[0]["code"], ASSUMED);
        assert_eq!(said[0]["args"], json!({ "count": 1, "paths": FILE }));
        assert_eq!(
            said[0]["text"],
            "Where the command changed src/money.js, what was committed before it comes back. LEMON had not looked at it before the command, so changes you had not committed go too."
        );
        assert_eq!(rig.read(FILE).as_deref(), Some(BOTH));
    }
    let plan = preview(&rig, json!({ "kind": "edit", "event": event }));
    apply(&rig, &plan, "r-1");
    assert_eq!(rig.read(FILE).as_deref(), Some(COMMITTED));
    // The revert of that revert brings the line back, and has nothing to say of the command.
    let back = preview(&rig, json!({ "kind": "edit", "event": newest(&rig).1 }));
    assert_eq!(notes(&back), Vec::<&Value>::new(), "{back:#}");
    apply(&rig, &back, "r-2");
    assert_eq!(rig.read(FILE).as_deref(), Some(BOTH));
}

#[test]
fn several_files_nobody_looked_at_are_named_in_one_line() {
    let names = ["a.js", "b.js", "c.js", "d.js", "e.js"];
    let committed = names.map(|name| (name, COMMITTED));
    let mut rig = Rig::new(&committed);
    changes_my_file(&mut rig, false, &names);
    let plan = preview(
        &rig,
        json!({ "kind": "episode", "episode": newest(&rig).0 }),
    );
    let said = notes(&plan);
    assert_eq!(said.len(), 1, "{plan:#}");
    assert_eq!(said[0]["code"], "revert.also.assumedHeadMore");
    assert_eq!(said[0]["args"]["count"], 5);
    assert_eq!(said[0]["args"]["more"], 2);
    assert_eq!(said[0]["args"]["names"], names.join("\n"));
    // Two of them.
    let target = json!({
        "kind": "files", "episode": newest(&rig).0, "paths": ["a.js", "b.js"],
    });
    let plan = preview(&rig, target);
    assert_eq!(
        notes(&plan)[0]["args"],
        json!({ "count": 2, "paths": "a.js, b.js" })
    );
}

#[test]
fn a_change_of_the_agents_own_tool_or_in_the_worktree_of_a_run_is_no_assumption() {
    // The hook of an edit read the file before it.
    let mut rig = Rig::new(&[(FILE, COMMITTED)]);
    rig.put(FILE, MINE);
    sleep(A_WHILE);
    begins(&mut rig);
    rig.pre(Some(MINE));
    rig.put(FILE, BOTH);
    rig.post("update", BOTH);
    runs(&rig, "toolu_c1", || ());
    passes(&rig);
    let file = view(&rig, newest(&rig).0, FILE);
    assert_eq!(file.get("assumedHead"), None, "{file:#}");
    assert_eq!(file["baseText"], MINE);
    // LEMON made the worktree from a commit, and the person does not work there.
    let mut rig = Rig::new(&[(FILE, COMMITTED)]);
    begins(&mut rig);
    rig.shared
        .with(|j| {
            j.db_for_tests()
                .execute("UPDATE sessions SET run='run-1'", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
    runs(&rig, "toolu_c1", || {
        replace(&rig, FILE, BOTH);
        rig.put("src/made.js", NEW);
    });
    passes(&rig);
    let marked = "SELECT COUNT(*) FROM events WHERE detail LIKE '%assumedHead%'";
    assert_eq!((edits(&rig), rig.count(marked)), (2, 0));
    let made = "SELECT COUNT(*) FROM events WHERE json_extract(detail, '$.created')=1";
    assert_eq!(rig.count(made), 1);
}

#[test]
fn a_file_git_ignored_until_the_command() {
    for rule in ["money.js\n", "src/\n"] {
        let mut rig = Rig::new(&[(".gitignore", rule)]);
        rig.put(FILE, OLD);
        sleep(A_WHILE);
        begins(&mut rig);
        passes(&rig);
        assert_eq!(rig.count("SELECT COUNT(*) FROM versions"), 0, "not read");
        runs(&rig, "toolu_c1", || {
            rig.put(".gitignore", "");
            replace(&rig, FILE, NEW);
        });
        passes(&rig);
        let file = view(&rig, newest(&rig).0, FILE);
        assert_eq!(
            file["revertable"]["code"], "changes.revertable.noVersion",
            "{file:#}"
        );
        assert_eq!(file["status"], "modified", "{file:#}");
    }
}

#[test]
fn a_look_leaves_what_a_running_command_wrote_to_that_command() {
    let mut rig = Rig::new(&[(FILE, OLD)]);
    begins(&mut rig);
    passes(&rig);
    bash(&rig, "pre", "toolu_c1");
    replace(&rig, FILE, NEW);
    sleep(A_WHILE);
    // A turn of another agent begins in the same tree.
    let root = rig.repo.to_str().unwrap().to_owned();
    let doc = json!({
        "v": 1, "source": "codex", "phase": "post", "at": now_ms(), "cwd": root, "pid": 2,
        "payload": { "hook_event_name": "UserPromptSubmit", "session_id": "codex-1", "cwd": root,
                     "prompt": "Review the money" },
        "files": [],
    });
    let doc = serde_json::from_value(doc).unwrap();
    rig.shared
        .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
        .unwrap();
    passes(&rig);
    assert_eq!(rig.count("SELECT COUNT(*) FROM versions"), 0);
    bash(&rig, "post", "toolu_c1");
    passes(&rig);
    assert_eq!(edits(&rig), 1);
    is_a_change_of(&rig, OLD);
}

#[test]
fn a_folder_that_is_no_repository_is_not_listed_as_empty() {
    let mut rig = Rig::new(&[]);
    rig.put(FILE, OLD);
    fs::rename(rig.repo.join(".git"), rig.root.join("git")).unwrap();
    sleep(A_WHILE);
    begins(&mut rig);
    passes(&rig);
    // The command makes it one: every file was there before.
    runs(&rig, "toolu_c1", || {
        git(&rig.repo, &["init", "-q", "-b", "main"]);
        replace(&rig, FILE, NEW);
    });
    passes(&rig);
    is_unrecorded(&rig);
}

/// The cost of a look: the first prompt of a session in a tree of 5,000 files, with 40 that Git does
/// not have. Run it with `--ignored --nocapture`.
#[test]
#[ignore = "a measurement"]
fn the_cost_of_the_first_prompt_in_a_tree_of_5000_files() {
    let mut rig = Rig::new(&[]);
    for d in 0..50 {
        let dir = rig.repo.join(format!("src/m{d:02}"));
        fs::create_dir(&dir).unwrap();
        for f in 0..100 {
            fs::write(dir.join(format!("f{f:02}.js")), format!("line {d} {f}\n")).unwrap();
        }
    }
    git(&rig.repo, &["add", "-A"]);
    git(&rig.repo, &["commit", "-q", "-m", "many"]);
    for n in 0..40 {
        rig.put(&format!("note{n}.txt"), "a note\n");
    }
    sleep(A_WHILE);
    let started = std::time::Instant::now();
    begins(&mut rig);
    let prompt = started.elapsed();
    let started = std::time::Instant::now();
    passes(&rig);
    let look = started.elapsed();
    let mut others = Vec::new();
    for _ in 0..20 {
        let started = std::time::Instant::now();
        prompts(&rig);
        others.push(started.elapsed());
        passes(&rig);
    }
    others.sort();
    println!("start and first prompt stored in {prompt:?}; the look after it took {look:?}");
    println!(
        "a later prompt: median {:?}, slowest {:?}",
        others[10], others[19]
    );
    assert_eq!(rig.count("SELECT COUNT(*) FROM versions"), 40);
}
