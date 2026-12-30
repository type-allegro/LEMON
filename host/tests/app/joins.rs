//! The projects whose conversations join (section 5.2): what the host writes for the hooks, and which
//! conversation that says it joined it takes in.
use crate::support::{Rig, text};
use lemonade_host::{
    api::ErrorKind,
    app::{
        App,
        callfile::{self, CallFile, Joined, Joining},
    },
};
use serde_json::{Value, json};
use std::path::Path;

/// The file a hook writes for a conversation that joins.
fn joined(rig: &Rig, conversation: &str, cwd: &Path) -> CallFile {
    CallFile {
        times: 0,
        joined: Some(Joined::Untold),
        ..rig.file("claude-code", conversation, cwd)
    }
}

/// What the hooks read: the projects that join, with the conversations that do not.
fn told(rig: &Rig) -> Vec<(String, Vec<String>)> {
    callfile::joins(&rig.root).map_or_else(Vec::new, |joins| {
        let parts = |of: Joining| (of.project, of.left);
        joins.projects.into_iter().map(parts).collect()
    })
}

fn id(project: &Value) -> String {
    project["id"].as_str().unwrap().to_owned()
}

fn turn(rig: &Rig, project: &str, joins: bool) {
    let change = rig.change();
    let params = json!({ "project": project, "joins": joins, "change": change });
    assert_eq!(rig.ok("app.joins", params), json!({}));
}

#[test]
fn a_project_joins_from_its_first_call_until_it_is_turned_off() {
    let rig = Rig::new();
    let (shop, blog) = (rig.repo("shop"), rig.repo("blog"));
    assert_eq!(told(&rig), []);
    let project = rig.call(&rig.file("claude-code", "c-1", &shop))["project"].clone();
    assert_eq!(project["joins"], true);
    let shop_id = id(&project);
    assert_eq!(told(&rig), [(shop_id.clone(), vec![])]);

    let blog_id = id(&rig.call(&rig.file("codex", "c-2", &blog))["project"]);
    turn(&rig, &shop_id, false);
    assert_eq!(told(&rig), [(blog_id.clone(), vec![])]);
    rig.later(10);
    let again = rig.call(&rig.file("claude-code", "c-3", &shop))["project"].clone();
    assert_eq!(again["joins"], false, "a call turns nothing on");
    turn(&rig, &blog_id, false);
    assert!(callfile::joins(&rig.root).is_none(), "nothing to look at");
    turn(&rig, &shop_id, true);
    assert_eq!(told(&rig), [(shop_id, vec![])]);
}

#[test]
fn a_folder_that_was_only_opened_joins_when_it_is_turned_on() {
    let rig = Rig::new();
    let shop = rig.repo("shop");
    let opened = rig.ok(
        "app.open",
        json!({ "root": text(&shop), "change": rig.change() }),
    );
    let project = opened["project"].as_str().unwrap();
    assert_eq!(rig.projects()[0]["joins"], false);
    assert_eq!(told(&rig), []);
    turn(&rig, project, true);
    assert_eq!(rig.projects()[0]["joins"], true);
    assert_eq!(told(&rig), [(project.to_owned(), vec![])]);
}

#[test]
fn a_project_that_is_not_listed_is_refused() {
    let rig = Rig::new();
    let project = id(&rig.call(&rig.file("codex", "c-1", &rig.repo("shop")))["project"]);
    let ask = |project: &str| json!({ "project": project, "joins": false, "change": rig.change() });
    let refused = rig.refused("app.joins", ask("nobody"));
    assert_eq!(refused.kind, ErrorKind::NotFound);
    assert_eq!(refused.coded.unwrap().code, "app.refused.unknownProject");
    rig.ok(
        "call.forget",
        json!({ "project": project, "change": rig.change() }),
    );
    assert_eq!(
        rig.refused("app.joins", ask(&project)).kind,
        ErrorKind::NotFound
    );
}

#[test]
fn a_conversation_that_joined_is_no_call_of_its_project() {
    let rig = Rig::new();
    let (shop, blog) = (rig.repo("shop"), rig.repo("blog"));
    rig.call(&rig.file("claude-code", "c-1", &shop));
    rig.later(10);
    rig.call(&rig.file("claude-code", "c-2", &blog));
    let before = rig.projects();
    rig.later(10);
    let file = joined(&rig, "c-3", &shop);
    let answer = rig.call(&file);
    assert_eq!(answer["project"]["id"], before[1]["id"]);
    assert_eq!(rig.projects(), before, "the menu keeps its order");
    let call = rig.listed("c-3");
    assert_eq!(call["called"], file.called);
    assert!(call["session"].is_i64());

    // The person calls in it: from now on it is a called one.
    rig.later(10);
    rig.call(&rig.file("claude-code", "c-3", &shop));
    assert_eq!(rig.projects()[0]["id"], before[1]["id"]);
    assert_eq!(
        rig.number("SELECT times FROM called WHERE conversation='c-3'"),
        1
    );
}

/// The file that a hook read can be older than what the person did since.
#[test]
fn a_conversation_that_may_not_join_loses_its_file() {
    let rig = Rig::new();
    let shop = rig.repo("shop");
    let project = id(&rig.call(&rig.file("claude-code", "c-1", &shop))["project"]);
    turn(&rig, &project, false);
    let elsewhere = rig.repo("blog");
    for (conversation, cwd) in [("c-2", &shop), ("c-3", &elsewhere)] {
        let file = joined(&rig, conversation, cwd);
        callfile::write(&rig.root, &file).unwrap();
        let refused = rig.refused("call.open", json!({ "call": file }));
        assert_eq!(refused.kind, ErrorKind::NotFound, "{conversation}");
        assert!(!callfile::is_called(&rig.root, "claude-code", conversation));
        callfile::write(&rig.root, &file).unwrap();
        rig.look();
        assert!(!callfile::is_called(&rig.root, "claude-code", conversation));
    }
    assert_eq!(rig.calls().len(), 1);
    assert_eq!(rig.number("SELECT count(*) FROM sessions"), 1);
}

#[test]
fn a_file_says_either_that_it_was_called_or_that_it_joined() {
    let rig = Rig::new();
    let shop = rig.repo("shop");
    rig.call(&rig.file("claude-code", "c-1", &shop));
    let called = CallFile {
        times: 1,
        ..joined(&rig, "c-2", &shop)
    };
    let refused = rig.refused("call.open", json!({ "call": called }));
    assert_eq!(refused.kind, ErrorKind::Invalid);
}

#[test]
fn a_conversation_that_was_removed_joins_again_only_with_a_call() {
    let rig = Rig::new();
    let shop = rig.repo("shop");
    let project = id(&rig.call(&rig.file("claude-code", "c-1", &shop))["project"]);
    rig.call(&joined(&rig, "c-2", &shop));
    for call in ["claude-code/c-2", "claude-code/c-1"] {
        rig.ok(
            "call.forget",
            json!({ "call": call, "change": rig.change() }),
        );
    }
    let left = ["claude-code/c-1", "claude-code/c-2"].map(str::to_owned);
    assert_eq!(told(&rig), [(project.clone(), left.to_vec())]);
    let back = joined(&rig, "c-2", &shop);
    callfile::write(&rig.root, &back).unwrap();
    assert_eq!(
        rig.refused("call.open", json!({ "call": back })).kind,
        ErrorKind::NotFound
    );
    rig.later(10);
    rig.call(&rig.file("claude-code", "c-2", &shop));
    assert_eq!(told(&rig), [(project, left[..1].to_vec())]);
}

#[test]
fn a_project_that_left_the_menu_joins_again_with_its_next_call_as_it_was_set() {
    for joins in [true, false] {
        let rig = Rig::new();
        let shop = rig.repo("shop");
        let project = id(&rig.call(&rig.file("claude-code", "c-1", &shop))["project"]);
        turn(&rig, &project, joins);
        rig.ok(
            "call.forget",
            json!({ "project": project, "change": rig.change() }),
        );
        assert_eq!(told(&rig), [], "{joins}");
        rig.later(10);
        let back = rig.call(&rig.file("claude-code", "c-2", &shop))["project"].clone();
        assert_eq!(back["joins"], joins);
        let left = vec!["claude-code/c-1".to_owned()];
        let expected = if joins { vec![(project, left)] } else { vec![] };
        assert_eq!(told(&rig), expected, "the removed one stays out");
    }
}

/// The host was killed after the file went, and before the store said so.
#[test]
fn a_removal_that_was_cut_off_is_one() {
    let mut rig = Rig::new();
    let shop = rig.repo("shop");
    let project = id(&rig.call(&rig.file("claude-code", "c-1", &shop))["project"]);
    rig.call(&joined(&rig, "c-2", &shop));
    callfile::remove(&rig.root, "claude-code", "c-2");
    rig.restart();
    rig.look();
    let left = vec!["claude-code/c-2".to_owned()];
    assert_eq!(told(&rig), [(project, left)]);
}

/// The store of an older LEMON has calls and nothing about joining.
#[test]
fn the_projects_of_an_older_store_join() {
    let mut rig = Rig::new();
    let project = id(&rig.call(&rig.file("claude-code", "c-1", &rig.repo("shop")))["project"]);
    rig.sql(|db| db.execute_batch("DROP TABLE app_joins; DROP TABLE app_left;"));
    callfile::set_joins(&rig.root, vec![]).unwrap();
    rig.restart();
    rig.look();
    assert_eq!(told(&rig), [(project, vec![])]);
}

#[test]
fn a_host_without_a_window_tells_the_hooks_nothing() {
    let mut rig = Rig::new();
    rig.app = App::new(false);
    rig.call(&rig.file("claude-code", "c-1", &rig.repo("shop")));
    rig.look();
    assert!(callfile::joins(&rig.root).is_none());
}

#[test]
fn an_emptied_project_joins_no_more_until_it_is_called() {
    let rig = Rig::new();
    let shop = rig.repo("shop");
    let project = id(&rig.call(&rig.file("claude-code", "c-1", &shop))["project"]);
    turn(&rig, &project, false);
    rig.ok(
        "app.empty",
        json!({ "project": project, "change": rig.change() }),
    );
    assert_eq!(rig.number("SELECT count(*) FROM app_joins"), 0);
    assert_eq!(rig.number("SELECT count(*) FROM app_left"), 0);
    assert_eq!(told(&rig), []);
    let again = rig.call(&rig.file("claude-code", "c-2", &shop))["project"].clone();
    assert_eq!(again["joins"], true, "as with every first call");
}
