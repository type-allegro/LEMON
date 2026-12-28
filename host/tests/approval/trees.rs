//! The paths of a request (docs/extension.md section 8.5): relative to the tree of the session
//! that asks, wherever that tree lies; a path outside it stays whole.
use super::local::{Local, canon, process};
use serde_json::{Value, json};
use std::{fs, path::Path};

const FILE: &str = "item/fileChange/requestApproval";

/// A worktree of the repository at `at`, as `git worktree add` lays one out.
fn worktree(local: &Local, at: &Path) -> String {
    let name = at.file_name().unwrap().to_string_lossy().into_owned();
    let gitdir = local.repo.join(".git/worktrees").join(&name);
    fs::create_dir_all(&gitdir).unwrap();
    fs::create_dir_all(at.join("src")).unwrap();
    fs::write(gitdir.join("HEAD"), "ref: refs/heads/other\n").unwrap();
    fs::write(gitdir.join("commondir"), "../..\n").unwrap();
    fs::write(
        gitdir.join("gitdir"),
        format!("{}\n", at.join(".git").display()),
    )
    .unwrap();
    fs::write(at.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
    let found = lemonade_host::journal::resolve(at);
    assert_eq!(found.root, local.repo, "{found:?}");
    assert!(!found.tree.is_empty() && !Path::new(&found.tree).is_absolute());
    found.tree
}

fn in_tree(local: &Local, session: i64, tree: &str) {
    local
        .journal
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "UPDATE sessions SET tree=?2 WHERE id=?1",
                    rusqlite::params![session, tree],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
}

/// An edit of `file` that a session working in `cwd` asks for.
fn edit(local: &Local, session: i64, cwd: &Path, file: &Path, call: &str) -> Value {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, "one\ntwo\n").unwrap();
    local.ok(
        "approval.request",
        json!({"link": {"session": session, "toolUseId": call, "ancestry": [], "cwd": cwd,
                        "client": {"name": "claude-code", "version": "2.1"}},
               "tool": "claude-code",
               "request": {"toolName": "Edit", "toolUseId": call,
                           "input": {"file_path": file, "old_string": "two\n",
                                     "new_string": "2\nthree\n"}}}),
    )["approval"]
        .clone()
}

fn names_it(approval: &Value, path: &str) {
    assert_eq!(
        approval["title"]["text"],
        format!("Edit {path} (+2 \u{2212}1)")
    );
    assert_eq!(approval["title"]["args"]["path"], path);
    assert_eq!(approval["detail"]["files"][0]["path"], path);
    let diff = approval["detail"]["diff"].as_str().unwrap();
    assert!(
        diff.starts_with(&format!("--- a/{path}\n+++ b/{path}\n")),
        "{diff}"
    );
}

#[test]
fn a26_a_request_names_its_file_from_the_tree_of_its_session() {
    let local = Local::new();
    let base = canon(local.dir.path());
    // An isolated Run: LEMON keeps its worktrees under its own root.
    let run = base.join("root/worktrees/cr-49744b24a90c4452/a");
    let run_tree = worktree(&local, &run);
    let session = local.session("claude-code", None);
    in_tree(&local, session, &run_tree);
    let asked = edit(&local, session, &run, &run.join("src/report.js"), "run");
    names_it(&asked, "src/report.js");
    assert_eq!(asked["risk"], json!([]), "inside its own tree: {asked}");
    // A worktree of the person, beside the repository.
    let beside = base.join("wt");
    let beside_tree = worktree(&local, &beside);
    in_tree(&local, session, &beside_tree);
    names_it(
        &edit(&local, session, &beside, &beside.join("src/a.ts"), "wt"),
        "src/a.ts",
    );
    // A session that works in a folder below the root: from the root still.
    in_tree(&local, session, "");
    let below = local.repo.join("packages/app");
    names_it(
        &edit(&local, session, &below, &below.join("src/b.ts"), "below"),
        "packages/app/src/b.ts",
    );
    // A file outside the tree of the session stays whole, the main checkout's too.
    in_tree(&local, session, &run_tree);
    for (at, file) in [base.join("notes/plan.md"), local.repo.join("src/c.ts")]
        .iter()
        .enumerate()
    {
        let outside = edit(&local, session, &run, file, &format!("outside-{at}"));
        let whole = file.to_string_lossy().replace('\\', "/");
        assert_eq!(outside["detail"]["files"][0]["path"], json!(whole));
        let diff = outside["detail"]["diff"].as_str().unwrap();
        assert!(
            diff.starts_with(&format!("--- {whole}\n+++ {whole}\n")),
            "{diff}"
        );
    }
}

#[test]
fn a26_a_path_that_leaves_the_tree_with_dots_stays_whole_and_no_folder_rule_covers_it() {
    let local = Local::new();
    let base = canon(local.dir.path());
    let session = local.session("claude-code", None);
    let first = edit(
        &local,
        session,
        &local.repo,
        &local.repo.join("src/a.ts"),
        "in",
    );
    names_it(&first, "src/a.ts");
    let rule = json!({"match": {"pathGlob": "src/**"}, "agent": "claude-code", "session": null,
                      "risk": ["outside-write"]});
    local.ok(
        "approval.decide",
        json!({"approval": first["id"], "decision": "allowAlways", "rule": rule, "change": "c1"}),
    );
    // Written with dots inside src/ it is a file of src/ still.
    let same = edit(
        &local,
        session,
        &local.repo,
        &local.repo.join("src/lib/../b.ts"),
        "dots",
    );
    names_it(&same, "src/b.ts");
    assert_eq!(same["decidedBy"], "rule", "{same}");
    for (call, written, shown) in [
        ("up", "src/../package.ts", "package.ts".to_owned()),
        (
            "out",
            "src/../../notes.md",
            base.join("notes.md").to_string_lossy().replace('\\', "/"),
        ),
    ] {
        let asked = edit(
            &local,
            session,
            &local.repo,
            &local.repo.join(written),
            call,
        );
        assert_eq!(asked["detail"]["files"][0]["path"], json!(shown));
        assert_eq!(asked["state"], "pending", "{asked}");
    }
}

#[test]
fn a26_a_codex_change_in_a_run_names_its_file_from_the_worktree() {
    let local = Local::new();
    let base = canon(local.dir.path());
    let run = base.join("root/worktrees/cr-1/b");
    let tree = worktree(&local, &run);
    let asking = json!({"edit": "ask", "bash": "ask", "web": "ask"});
    let session = local.session("codex", Some(process(&run, asking)));
    in_tree(&local, session, &tree);
    let asked = local.ask_codex(
        session,
        3,
        "applyPatchApproval",
        json!({"conversationId": "c", "callId": "call-run", "fileChanges": {
            run.join("src/a.ts").to_string_lossy(): {"add": {"content": "a\nb\n"}}}}),
    );
    assert_eq!(asked["title"]["text"], "Write src/a.ts (new file, 2 lines)");
    // A change of files names the thread's own folder too when the item was seen.
    let other = local.ask_codex(
        session,
        4,
        FILE,
        json!({"threadId": "thread-1", "turnId": "turn-1", "itemId": "unseen", "reason": null}),
    );
    assert_eq!(other["kind"], "edit");
}
