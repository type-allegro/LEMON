//! A change of the right to run, or from a file to a link, is a change like one of the text
//! (docs/extension.md sections 13.1, 14.4 and 14.5): it stands in the result, the preview, the
//! folder and Changes, also when the file was not edited otherwise. A checkout on Windows has neither:
//! no file there has the right to run, and git writes a link as a file with the target in it.
#![cfg(unix)]
use super::{
    apply::approve_here,
    folder::{does, revert, verified},
    stopped::tree,
    support::{Client, Rig, blocked, two_agents},
};
use serde_json::{Value, json};
use std::{fs, io::ErrorKind};

/// The kind of a file and the one it had, of a row of a list of files.
fn turned(row: &Value) -> (&str, &str) {
    let text = |key: &str| row[key].as_str().unwrap_or("-");
    (text("was"), text("kind"))
}

fn row<'a>(files: &'a Value, path: &str) -> &'a Value {
    let mut files = files.as_array().unwrap().iter();
    files
        .find(|f| f["path"] == path)
        .unwrap_or_else(|| panic!("no {path}"))
}

fn changes(client: &mut Client, workspace: &str, run: &str) -> Value {
    let scope = json!({"workspace": workspace, "scope": {"run": run}});
    client.ok("changes.list", scope)["files"].clone()
}

/// RN35
#[test]
fn rn35_a_change_of_the_right_to_run_alone_is_applied_shown_and_reverted() {
    let mut rig = Rig::new();
    for path in ["tool.sh", "was.sh", "gone.sh", "conf", "target"] {
        rig.file(path, "one\n");
    }
    rig.git(&["add", "-A"]);
    rig.git(&["update-index", "--chmod=+x", "was.sh", "gone.sh"]);
    rig.git(&["commit", "-q", "-m", "scripts"]);
    rig.git(&["checkout", "-q", "--", "."]);
    rig.scenario(
        "claude",
        None,
        does(
            &[],
            &[
                "chmod +x tool.sh && chmod -x was.sh && rm gone.sh",
                "ln -sf target conf && ln -s target new",
            ],
        ),
    );
    rig.scenario("codex", None, does(&[("b.txt", "from b\n")], &[]));
    let before = tree(&rig.repo);
    let (mut client, workspace, id) = verified(&mut rig);

    let expected = [
        ("b.txt", ("-", "file")),
        ("conf", ("file", "link")),
        ("gone.sh", ("program", "-")),
        ("new", ("-", "link")),
        ("tool.sh", ("file", "program")),
        ("was.sh", ("program", "file")),
    ];
    let preview = client.ok("coderun.preview", json!({"run": id}));
    let run = client.show(&id);
    let listed = changes(&mut client, &workspace, &id);
    for (path, kinds) in expected {
        assert_eq!(
            turned(row(&preview["files"], path)),
            kinds,
            "preview {path}"
        );
        assert_eq!(turned(row(&run["merge"]["changes"], path)), kinds, "{path}");
        let shown = &row(&listed, path)["run"];
        assert_eq!(turned(shown), kinds, "Changes {path}");
        assert_eq!(turned(&shown["parts"][0]), kinds, "Changes {path}");
    }
    let own = &run["agents"][0]["result"]["changes"];
    assert_eq!(turned(row(own, "tool.sh")), ("file", "program"));

    client.approve(&id, None, "approve-kinds").unwrap();
    let applied = tree(&rig.repo);
    assert_eq!(applied["tool.sh"], "program one\n");
    assert_eq!(applied["was.sh"], "file one\n");
    assert_eq!(applied["conf"], "link to target");
    assert_eq!(applied["new"], "link to target");
    // What the Run changed goes back, not only the text, and the revert can be reverted.
    let run = json!({"kind": "run", "run": id});
    let done = revert(&mut client, &workspace, run, "revert-kinds");
    assert_eq!(tree(&rig.repo), before);
    let own = json!({"kind": "episode", "episode": done["episode"]});
    revert(&mut client, &workspace, own, "revert-revert");
    assert_eq!(tree(&rig.repo), applied);
}

/// One agent makes the script a program, the other edits it: the result has both, and Changes says
/// that it is merged from both.
#[test]
fn rn35_the_right_to_run_of_one_agent_and_the_text_of_the_other_are_merged() {
    let mut rig = Rig::new();
    rig.file("tool.sh", "one\n");
    rig.commit("a script");
    rig.scenario("claude", None, does(&[], &["chmod +x tool.sh"]));
    rig.scenario("codex", None, does(&[("tool.sh", "two\n")], &[]));
    let (mut client, workspace, id) = verified(&mut rig);
    let listed = changes(&mut client, &workspace, &id);
    let shown = &row(&listed, "tool.sh")["run"];
    assert_eq!(turned(shown), ("file", "program"));
    assert_eq!(shown["by"], Value::Null, "{shown:#}");
    assert_eq!(shown["parts"][0]["taken"], "merged", "{shown:#}");
    assert_eq!(shown["parts"][1]["taken"], "merged", "{shown:#}");
    client.approve(&id, None, "approve-both").unwrap();
    assert_eq!(tree(&rig.repo)["tool.sh"], "program two\n");
}

/// Both agents add the same script, one of them as a program: git calls it a conflict without a
/// line, and the version that is chosen keeps its right to run.
#[test]
fn rn35_the_version_chosen_in_a_conflict_keeps_its_right_to_run() {
    for (letter, entry) in [("a", "file one\n"), ("b", "program one\n")] {
        let mut rig = Rig::new();
        rig.scenario("claude", None, does(&[("new.sh", "one\n")], &[]));
        rig.scenario(
            "codex",
            None,
            does(&[("new.sh", "one\n")], &["chmod +x new.sh"]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let run = client.start_run(&workspace, two_agents(), "git --version", "start-both");
        let id = run["id"].as_str().unwrap().to_owned();
        let run = client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
        let conflict = &run["merge"]["conflicts"][0];
        assert_eq!(conflict["path"], "new.sh");
        let kinds: Vec<&Value> = conflict["sides"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| &s["kind"])
            .collect();
        assert_eq!(kinds, ["file", "program"], "{conflict:#}");
        let choice =
            json!({"run": id, "path": "new.sh", "choice": {"agent": letter}, "command": "choose"});
        client.ok("coderun.resolve", choice);
        client.wait_state(&id, "verified");
        client.approve(&id, None, "approve-chosen").unwrap();
        assert_eq!(tree(&rig.repo)["new.sh"], entry, "{letter}'s version");
    }
}

/// Two targets of one link: the chosen one is taken, and nothing is written into the file the link
/// leads to.
#[test]
fn rn35_a_link_chosen_in_a_conflict_is_a_link() {
    let mut rig = Rig::new();
    for path in ["one", "two", "three"] {
        rig.file(path, &format!("{path}\n"));
    }
    std::os::unix::fs::symlink("one", rig.repo.join("link")).unwrap();
    rig.commit("a link");
    rig.scenario("claude", None, does(&[], &["ln -sf two link"]));
    rig.scenario("codex", None, does(&[], &["ln -sf three link"]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-links");
    let id = run["id"].as_str().unwrap().to_owned();
    client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    let choice = json!({"run": id, "path": "link", "choice": {"agent": "b"}, "command": "choose"});
    client.ok("coderun.resolve", choice);
    client.wait_state(&id, "verified");
    let preview = client.ok("coderun.preview", json!({"run": id}));
    assert_eq!(preview["files"].as_array().unwrap().len(), 1, "{preview:#}");
    client.approve(&id, None, "approve-link").unwrap();
    let there = tree(&rig.repo);
    assert_eq!(there["link"], "link to three");
    assert_eq!(there["two"], "file two\n");
    assert_eq!(there["three"], "file three\n");
}

/// One agent makes a file a link, the other edits its text.
#[test]
fn rn35_a_file_and_a_link_at_one_path_are_a_conflict_a_person_can_settle() {
    for (letter, entry) in [("a", "link to one"), ("b", "file two\n")] {
        let mut rig = Rig::new();
        rig.file("one", "one\n");
        rig.file("conf", "conf\n");
        rig.commit("a file");
        rig.scenario("claude", None, does(&[], &["ln -sf one conf"]));
        rig.scenario("codex", None, does(&[("conf", "two\n")], &[]));
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let run = client.start_run(&workspace, two_agents(), "git --version", "start-types");
        let id = run["id"].as_str().unwrap().to_owned();
        let run = client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
        let conflicts = run["merge"]["conflicts"].as_array().unwrap();
        let paths: Vec<&str> = conflicts
            .iter()
            .map(|c| c["path"].as_str().unwrap())
            .collect();
        assert_eq!(paths, ["conf"], "{conflicts:#?}");
        let choice =
            json!({"run": id, "path": "conf", "choice": {"agent": letter}, "command": "choose"});
        client.ok("coderun.resolve", choice);
        client.wait_state(&id, "verified");
        client.approve(&id, None, "approve-types").unwrap();
        let there = tree(&rig.repo);
        assert_eq!(there["conf"], entry, "{letter}'s version");
        assert_eq!(there["one"], "file one\n");
        assert_eq!(
            there.keys().filter(|p| p.starts_with("conf")).count(),
            1,
            "{there:?}"
        );
    }
}

/// A revert gives a file its text back and leaves its mode alone.
#[test]
fn rn35_a_revert_keeps_the_mode_of_a_file() {
    use std::os::unix::fs::PermissionsExt;
    let mut rig = Rig::new();
    rig.file("tool.sh", "one\n");
    let tool = rig.repo.join("tool.sh");
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o750)).unwrap();
    rig.commit("a script");
    rig.scenario("claude", None, does(&[("tool.sh", "two\n")], &[]));
    rig.scenario("codex", None, does(&[("b.txt", "from b\n")], &[]));
    let (mut client, workspace, id) = verified(&mut rig);
    client.approve(&id, None, "approve-text").unwrap();
    let run = json!({"kind": "run", "run": id});
    revert(&mut client, &workspace, run, "revert-text");
    assert_eq!(rig.read("tool.sh").as_deref(), Some("one\n"));
    let mode = fs::metadata(&tool).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o750);
}

/// The right to run goes back also where nothing else does: one file of a Run, a Run of that file
/// alone, and what is left of a Run when the person took the rest back.
#[test]
fn rn35_the_right_to_run_alone_is_enough_for_a_revert() {
    let mut rig = Rig::new();
    for path in ["one.sh", "two.sh", "three.sh", "a.txt"] {
        rig.file(path, "one\n");
    }
    rig.commit("scripts");
    let before = tree(&rig.repo);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let applied = |rig: &mut Rig, client: &mut Client, step: Value, name: &str| {
        rig.scenario("claude", None, step);
        rig.scenario("codex", None, does(&[], &[]));
        let run = client.start_run(&workspace, two_agents(), "git --version", name);
        let id = run["id"].as_str().unwrap().to_owned();
        client.wait_state(&id, "verified");
        client
            .approve(&id, None, &format!("approve-{name}"))
            .unwrap();
        id
    };
    let runs = ["chmod +x one.sh two.sh three.sh"];
    let id = applied(
        &mut rig,
        &mut client,
        does(&[("a.txt", "two\n")], &runs),
        "both",
    );
    let program = "program one\n";
    let there = tree(&rig.repo);
    assert_eq!((&*there["one.sh"], &*there["two.sh"]), (program, program));
    let rows = changes(&mut client, &workspace, &id);
    assert_eq!(row(&rows, "one.sh")["revertable"], true);
    // One file, named alone and as one of a choice.
    let one = json!({"kind": "file", "path": "one.sh", "run": id});
    let two = json!({"kind": "files", "paths": ["two.sh"], "run": id});
    for (target, path, change) in [(one, "one.sh", "alone-one"), (two, "two.sh", "alone-two")] {
        let asked = json!({"workspace": workspace, "target": target});
        let preview = client.ok("revert.preview", asked);
        let file = row(&preview["files"], path);
        assert_eq!(file["why"]["code"], "revert.why.noProgram", "{preview:#}");
        let done = revert(&mut client, &workspace, target, change);
        assert_eq!(done["files"], json!([path]), "{done:#}");
        assert_eq!(tree(&rig.repo)[path], "file one\n");
        assert_eq!(tree(&rig.repo)["three.sh"], program);
    }
    // The person took the text back: the right to run is all that is left of the Run.
    rig.file("a.txt", "one\n");
    revert(
        &mut client,
        &workspace,
        json!({"kind": "run", "run": id}),
        "alone-rest",
    );
    assert_eq!(tree(&rig.repo), before);
    // A Run that changed nothing else.
    let id = applied(
        &mut rig,
        &mut client,
        does(&[], &["chmod +x one.sh"]),
        "only",
    );
    assert_eq!(tree(&rig.repo)["one.sh"], program);
    let run = json!({"kind": "run", "run": id});
    revert(&mut client, &workspace, run.clone(), "alone-only");
    assert_eq!(tree(&rig.repo), before);
    let again = json!({"workspace": workspace, "target": run});
    let preview = client.ok("revert.preview", again);
    assert_eq!(
        preview["refusal"]["code"], "revert.refused.reverted",
        "{preview:#}"
    );
}

/// Only the case of two names changes, one with its text. Each file is written, put back and reverted
/// by the very name the folder has for it; `names` has the same on a disk that ignores case. There
/// (macOS) git sees no rename that `mv` made (`core.ignorecase`): the Run has the new text alone, and
/// the folder keeps its names.
#[test]
fn rn35_a_rename_of_the_case_alone_is_put_back_applied_and_reverted() {
    let mut rig = Rig::new();
    rig.file("README.md", "one\n");
    rig.file("docs/a.md", "a\n");
    rig.commit("files");
    let before = tree(&rig.repo);
    let ignores_case = rig.repo.join("readme.md").exists();
    let rename = [
        "mv README.md Readme.md && echo two >> Readme.md",
        "mv docs Docs",
    ];
    rig.scenario("claude", None, does(&[], &rename));
    rig.scenario("codex", None, does(&[("b.txt", "from b\n")], &[]));
    let (client, workspace, id) = verified(&mut rig);
    drop(client);
    // The names the folder has after the Run, and those it has no more.
    let old = ["README.md", "docs", "docs/a.md"];
    let new = ["Readme.md", "Docs", "Docs/a.md"];
    let (now, gone) = if ignores_case { (old, new) } else { (new, old) };
    for path in [now[0], "b.txt"] {
        let fail = |runs: &lemonade_host::coderun::CodeRuns| {
            runs.fail_write(path, ErrorKind::StorageFull, false);
        };
        approve_here(&mut rig, &id, fail).unwrap_err();
        assert_eq!(tree(&rig.repo), before, "{path}");
    }
    let mut client = rig.serve();
    client.approve(&id, None, "approve-case").unwrap();
    let applied = tree(&rig.repo);
    let named: Vec<(&str, &str)> = applied.iter().map(|(k, v)| (&k[..], &v[..])).collect();
    let expected = [
        (now[1], "folder"),
        (now[2], "file a\n"),
        (now[0], "file one\ntwo\n"),
        ("b.txt", "file from b\n"),
        ("src", "folder"),
    ];
    for pair in expected {
        assert!(named.contains(&pair) || pair.1 == "folder", "{named:#?}");
    }
    assert!(!applied.contains_key(gone[0]) && !applied.contains_key(gone[2]));
    let run = json!({"kind": "run", "run": id});
    let done = revert(&mut client, &workspace, run, "revert-case");
    assert_eq!(tree(&rig.repo), before);
    let own = json!({"kind": "episode", "episode": done["episode"]});
    revert(&mut client, &workspace, own, "revert-case-revert");
    assert_eq!(tree(&rig.repo), applied);
}

/// Conflicts without a line to edit: a file and a program, two links, a file and a link, and a file
/// one agent deleted. The merge editor has nothing to open, and the other choices settle them.
#[test]
fn rn35_a_conflict_without_lines_has_no_merge_editor_and_the_other_choices_work() {
    let mut rig = Rig::new();
    for path in ["one", "two", "three", "conf", "gone.txt"] {
        rig.file(path, &format!("{path}\n"));
    }
    // A line under a heading is no conflict marker, whatever leads to it.
    rig.file("page.md", "Title\n=======\n");
    std::os::unix::fs::symlink("one", rig.repo.join("link")).unwrap();
    rig.commit("files");
    let a = [
        "ln -sf two link",
        "rm conf && ln -s one conf",
        "rm gone.txt",
        "echo one > new.sh",
    ];
    let b = ["ln -sf three link", "echo one > new.sh && chmod +x new.sh"];
    rig.scenario("claude", None, does(&[], &a));
    let edits = [("conf", "two\n"), ("gone.txt", "more\n")];
    rig.scenario("codex", None, does(&edits, &b));
    rig.scenario(
        "claude",
        Some("merge"),
        does(&[], &["ln -sfn page.md link"]),
    );
    let both = ["rm -f conf && echo both > conf"];
    rig.scenario("codex", Some("merge"), does(&[], &both));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-lines");
    let id = run["id"].as_str().unwrap().to_owned();
    let run = client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    let conflicts = run["merge"]["conflicts"].as_array().unwrap().clone();
    let paths = ["conf", "gone.txt", "link", "new.sh"];
    let found: Vec<&Value> = conflicts.iter().map(|c| &c["path"]).collect();
    assert_eq!(found, paths, "{conflicts:#?}");
    for path in paths {
        let editor = json!({"run": id, "path": path, "choice": "editor",
                            "command": format!("editor-{}", path.replace('.', "-"))});
        let (kind, refusal) = client.refused("coderun.resolve", editor);
        assert_eq!(kind, "invalid", "{path}");
        let why = format!("{path} has no conflicting line to edit");
        assert!(refusal.starts_with(&why), "{refusal}");
    }
    let after = client.show(&id);
    assert_eq!(after["merge"]["conflicts"], run["merge"]["conflicts"]);
    // A link says where it leads, and nothing else does.
    let targets: Vec<Vec<&Value>> = conflicts
        .iter()
        .map(|c| c["sides"].as_array().unwrap().iter())
        .map(|sides| sides.map(|side| &side["target"]).collect())
        .collect();
    let (none, to) = (Value::Null, |name: &str| json!(name));
    let expected = [
        [&to("one"), &none],
        [&none, &none],
        [&to("two"), &to("three")],
        [&none, &none],
    ];
    assert_eq!(targets, expected, "{conflicts:#?}");

    let mut settle = |path: &str, choice: Value, by: Option<&str>| {
        let mut asked = json!({"run": id, "path": path, "choice": choice,
                               "command": format!("settle-{}", path.replace('.', "-"))});
        if let Some(by) = by {
            asked["agent"] = json!(by);
        }
        client.ok("coderun.resolve", asked);
        client.wait_run(&id, path, |r| {
            let all = r["merge"]["conflicts"].as_array().unwrap();
            all.iter()
                .any(|c| c["path"] == path && c["resolved"] == true)
        });
    };
    settle("link", json!("agent-merge"), Some("a"));
    settle("conf", json!("agent-merge"), Some("b"));
    settle("gone.txt", json!({"agent": "a"}), None);
    settle("new.sh", json!({"agent": "b"}), None);
    client.wait_state(&id, "verified");
    // The agent is told what it finds: no marker is there to look for.
    let merge = client.kind(&id, "attempt.started");
    let merge = merge.iter().find(|e| e["body"]["why"] == "merge").unwrap();
    let session = client.ok("session.show", json!({"session": merge["body"]["session"]}));
    let told = session.to_string();
    assert!(told.contains("git cannot merge the versions"), "{told}");
    assert!(!told.contains("conflict marker"), "{told}");
    client.approve(&id, None, "approve-lines").unwrap();
    let there = tree(&rig.repo);
    assert_eq!(there["link"], "link to page.md");
    assert_eq!(there["conf"], "file both\n");
    assert_eq!(there["new.sh"], "program one\n");
    assert!(!there.contains_key("gone.txt"));
}
