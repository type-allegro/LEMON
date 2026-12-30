//! What of `git.*` and `branch.*` (section 9.1) and `app.checks` (section 12.2) is refused before git is
//! asked, and the check command as the journal has it. Commits, pushes, merges and the branch of a moment
//! are tried with the real host in `tests/app/git.test.mjs`, `branch.test.mjs` and `at.test.mjs`: only
//! there git has the configuration of the test.
use crate::support::{Rig, text};
use lemonade_host::api::ErrorKind;
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

fn project(rig: &Rig) -> (PathBuf, String) {
    let folder = rig.repo("notes");
    let call = rig.call(&rig.file("claude-code", "one", &folder));
    (folder, call["project"]["id"].as_str().unwrap().to_owned())
}

fn code(rig: &Rig, method: &str, params: Value) -> String {
    let error = rig.refused(method, params);
    error
        .coded
        .map_or_else(|| error.message, |coded| coded.code)
}

#[test]
fn what_only_a_program_can_ask_wrongly_is_invalid_and_has_no_sentence() {
    let rig = Rig::new();
    let (folder, project) = project(&rig);
    let root = text(&folder);
    let many = vec!["a.txt"; 50_001];
    let commit = json!({ "project": project, "message": "x", "files": ["a.txt"], "change": "one" });
    let with = |name: &str, value: Value| {
        let mut params = commit.clone();
        params[name] = value;
        params
    };
    let with_branch = |name: &str, value: Value| {
        let mut params =
            json!({ "project": project, "branch": "topic", "digest": "0", "change": "one" });
        params[name] = value;
        params
    };
    let with_preview = |name: &str, value: Value| {
        let mut params =
            json!({ "project": project, "preview": "p", "digest": "0", "change": "one" });
        params[name] = value;
        params
    };
    for (method, params) in [
        ("git.commit", with("change", json!("a b"))),
        ("git.commit", with("files", json!(many))),
        ("git.commit", with("amend", json!(true))),
        ("git.push", json!({ "project": project, "change": "" })),
        (
            "git.push",
            json!({ "project": project, "remote": 1, "change": "one" }),
        ),
        (
            "git.pull",
            json!({ "project": project, "name": 1, "change": "one" }),
        ),
        (
            "git.pull",
            json!({ "project": project, "remote": 1, "change": "one" }),
        ),
        (
            "git.fetch",
            json!({ "project": project, "name": "a", "change": "one" }),
        ),
        ("branch.apply", with_branch("name", json!(1))),
        ("branch.apply", with_branch("email", json!(["a"]))),
        (
            "git.push",
            json!({ "project": project, "change": "one", "force": true }),
        ),
        (
            "git.init",
            json!({ "root": root, "ignore": [], "change": "a/b" }),
        ),
        ("git.init", json!({ "root": root, "change": "one" })),
        ("git.look", json!({ "root": root, "project": project })),
        (
            "git.status",
            json!({ "project": project, "files": ["../a.txt"] }),
        ),
        ("git.status", json!({ "project": project, "files": many })),
        (
            "git.branches",
            json!({ "project": project, "remote": true }),
        ),
        (
            "git.fetch",
            json!({ "project": project, "remote": "origin", "change": "one" }),
        ),
        ("git.fetch", json!({ "project": project, "change": "a b" })),
        (
            "git.pull",
            json!({ "project": project, "rebase": true, "change": "one" }),
        ),
        ("git.pull", json!({ "project": project })),
        ("branch.preview", json!({ "project": project })),
        ("branch.preview", json!({ "project": project, "branch": 1 })),
        ("branch.apply", with_branch("digest", Value::Null)),
        ("branch.apply", with_branch("change", json!("a/b"))),
        ("branch.apply", with_branch("force", json!(true))),
        ("branch.at", with_preview("preview", Value::Null)),
        ("branch.at", with_preview("change", json!("a/b"))),
        ("branch.at", with_preview("branch", json!("topic"))),
    ] {
        let error = rig.refused(method, params);
        assert_eq!(error.kind, ErrorKind::Invalid, "{method}: {error}");
        assert!(error.coded.is_none(), "{method}: {error}");
    }
    for method in ["git.rebase", "branch.delete"] {
        let refused = rig.refused(method, json!({}));
        assert_eq!(refused.kind, ErrorKind::Unsupported, "{method}");
    }
}

#[test]
fn a_path_or_a_folder_outside_the_projects_is_refused() {
    let rig = Rig::new();
    let (_, project) = project(&rig);
    for path in [
        "../shop/a.txt",
        "/etc/hosts",
        "",
        ".git/config",
        "a/.GIT/hooks/x",
        "a//b",
    ] {
        let params = json!({ "project": project, "message": "x", "files": ["a.txt", path],
                             "change": rig.change() });
        assert_eq!(
            code(&rig, "git.commit", params),
            "git.refused.outside",
            "{path}"
        );
    }
    // A folder of this computer that is no project of LEMON.
    let other = text(&rig.folder("other"));
    let gone = text(&rig.base.join("gone"));
    for root in [other.as_str(), gone.as_str(), "notes", ""] {
        let look = rig.refused("git.look", json!({ "root": root }));
        let init = json!({ "root": root, "ignore": [], "change": rig.change() });
        let init = rig.refused("git.init", init);
        assert_eq!([look.kind, init.kind], [ErrorKind::NotFound; 2], "{root}");
    }
    assert!(!rig.base.join("other/.git").exists());
    for (method, more) in [
        ("git.status", json!({})),
        ("git.push", json!({ "change": rig.change() })),
        ("git.branches", json!({})),
        ("git.fetch", json!({ "change": rig.change() })),
        ("git.pull", json!({ "change": rig.change() })),
        ("branch.preview", json!({ "branch": "topic" })),
        (
            "branch.apply",
            json!({ "branch": "topic", "digest": "0", "change": rig.change() }),
        ),
        (
            "branch.at",
            json!({ "preview": "p", "digest": "0", "change": rig.change() }),
        ),
    ] {
        let mut params = more;
        params["project"] = json!("none");
        let refused = rig.refused(method, params);
        assert_eq!(refused.kind, ErrorKind::NotFound, "{method}");
    }
}

#[test]
fn a_name_that_is_none_is_refused_for_a_merge_commit_as_for_a_commit() {
    let rig = Rig::new();
    let (_, project) = project(&rig);
    let long = "e".repeat(201);
    for (method, more) in [
        ("git.commit", json!({ "message": "x", "files": ["a.txt"] })),
        ("git.pull", json!({})),
        ("branch.apply", json!({ "branch": "topic", "digest": "0" })),
    ] {
        for (name, email) in [("a<b", "e"), ("a", "\n"), ("a", long.as_str())] {
            let mut params = more.clone();
            params["project"] = json!(project);
            params["change"] = json!(rig.change());
            params["name"] = json!(name);
            params["email"] = json!(email);
            let refused = code(&rig, method, params);
            assert_eq!(refused, "git.refused.identityWords", "{method}");
        }
    }
}

#[test]
fn the_check_command_of_the_person_stands_until_they_take_it_away() {
    let mut rig = Rig::new();
    let (folder, project) = project(&rig);
    fs::write(folder.join("Cargo.toml"), "[package]").unwrap();
    let set = |rig: &Rig, command: &str| {
        let params = json!({ "project": project, "command": command, "change": rig.change() });
        rig.ok("app.checks", params)
    };
    let runs =
        |rig: &Rig| rig.ok("check.command", json!({ "project": project }))["command"].clone();
    let found = runs(&rig);
    assert!(found.as_str().unwrap().contains("cargo"), "{found}");
    assert_eq!(
        rig.projects()[0]["checks"],
        json!({ "set": null, "found": found })
    );

    let before = rig.ok("app.state", json!({}))["seq"].as_i64().unwrap();
    let own = json!({ "set": "make check", "found": found });
    assert_eq!(set(&rig, " make check\t"), own);
    assert!(rig.ok("app.state", json!({}))["seq"].as_i64().unwrap() > before);
    rig.restart();
    assert_eq!(rig.projects()[0]["checks"], own);
    assert_eq!(runs(&rig), "make check");

    assert_eq!(set(&rig, "  "), json!({ "set": null, "found": found }));
    assert_eq!(runs(&rig), found);
    set(&rig, "make check");
    rig.ok(
        "app.empty",
        json!({ "project": project, "change": rig.change() }),
    );
    assert_eq!(rig.number("SELECT COUNT(*) FROM app_checks"), 0);
}

#[test]
fn a_check_command_is_one_line_and_belongs_to_a_project() {
    let rig = Rig::new();
    let (_, project) = project(&rig);
    let ask = |project: &str, command: &str| json!({ "project": project, "command": command, "change": rig.change() });
    for command in ["a\nb".to_owned(), "a\0b".to_owned(), "x".repeat(2_001)] {
        let refused = code(&rig, "app.checks", ask(&project, &command));
        assert_eq!(refused, "check.refused.command");
    }
    rig.ok("app.checks", ask(&project, &"가".repeat(2_000)));
    let unknown = rig.refused("app.checks", ask("none", "make"));
    assert_eq!(unknown.kind, ErrorKind::NotFound);
    assert_eq!(rig.number("SELECT COUNT(*) FROM app_checks"), 1);
}
