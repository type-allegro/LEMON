//! Flow index changes share the journal sequence (sections 3.1 and 22.2).
use super::support::{Rig, T0, post};
use lemonade_host::{
    flow::{Flow, call_method as flow_call},
    journal::{Journal, Shared, call_method},
};
use serde_json::{Value, json};
use std::fs;

fn since(journal: &Shared, workspace: &str, after: i64, limit: i64) -> Value {
    call_method(
        journal,
        "journal.since",
        &json!({"workspace": workspace, "after": after, "limit": limit}),
        T0,
    )
    .unwrap()
}

fn seq(journal: &Shared) -> i64 {
    journal.with(|j| Ok(j.status(None)?.seq)).unwrap()
}

fn refresh(flow: &Flow, journal: &Shared, workspace: &str) -> Value {
    flow_call(
        flow,
        journal,
        "flow.refresh",
        &json!({"workspace": workspace}),
        T0,
    )
    .unwrap()
}

#[test]
fn since_flow_reports_only_new_revisions_of_the_workspace() {
    let rig = Rig::new();
    let other = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let journal = Shared::open(root.path());
    let workspace = journal
        .with(|j| j.open_workspace(rig.main.to_str().unwrap()))
        .unwrap()
        .id;
    let unrelated = journal
        .with(|j| j.open_workspace(other.main.to_str().unwrap()))
        .unwrap()
        .id;
    let flow = Flow::new(root.path());
    let before = seq(&journal);
    assert_eq!(
        since(&journal, &workspace, before, 100)["flow"],
        Value::Null
    );

    fs::write(rig.main.join("src/a.js"), "export function a() {}\n").unwrap();
    let first = refresh(&flow, &journal, &workspace)["revision"].clone();
    let after = seq(&journal);
    assert!(after > before);
    let page = since(&journal, &workspace, before, 100);
    assert_eq!(page["events"], json!([]));
    assert_eq!(page["flow"], json!({"revision": first}));
    assert_eq!(page["last"], after);
    assert_eq!(
        since(&journal, &unrelated, before, 100)["flow"],
        Value::Null
    );
    let waited = call_method(
        &journal,
        "journal.wait",
        &json!({"after": before, "timeoutMs": 0}),
        T0,
    )
    .unwrap();
    assert_eq!(waited, json!({"seq": after, "changed": [workspace]}));

    assert_eq!(refresh(&flow, &journal, &workspace)["revision"], first);
    assert_eq!(seq(&journal), after);
    assert_eq!(since(&journal, &workspace, after, 100)["flow"], Value::Null);

    // Two prompts force a paged response, followed by another index change.
    for n in 0..2 {
        journal
            .with(|j| {
                post(
                    j,
                    T0 + n,
                    &rig.main,
                    "session",
                    "UserPromptSubmit",
                    json!({"prompt": format!("Prompt {n}")}),
                );
                Ok(())
            })
            .unwrap();
    }
    fs::write(rig.main.join("src/b.js"), "export function b() {}\n").unwrap();
    let second = refresh(&flow, &journal, &workspace)["revision"].clone();
    assert_ne!(second, first);
    let latest = seq(&journal);
    let first_page = since(&journal, &workspace, after, 1);
    assert_eq!(first_page["flow"], Value::Null);
    let last_page = since(
        &journal,
        &workspace,
        first_page["last"].as_i64().unwrap(),
        100,
    );
    assert_eq!(last_page["flow"], json!({"revision": second}));
    assert_eq!(last_page["last"], latest);

    // The notification is stored, including across a host restart.
    drop(flow);
    drop(journal);
    let reopened = Shared::open(root.path());
    assert_eq!(
        since(&reopened, &workspace, after, 100)["flow"],
        json!({"revision": second})
    );
    assert_eq!(
        since(&reopened, &workspace, latest, 100)["flow"],
        Value::Null
    );
}

#[test]
fn since_flow_table_is_added_to_an_existing_schema_two_journal() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let mut journal = Journal::open(root.path()).unwrap();
    let workspace = journal.open_workspace(rig.main.to_str().unwrap()).unwrap();
    let before = journal.status(None).unwrap().seq;
    // A schema 2 journal from before flow changes were recorded.
    journal
        .db_for_tests()
        .execute_batch("DROP TABLE IF EXISTS flow_changes")
        .unwrap();
    drop(journal);
    let reopened = Journal::open(root.path()).unwrap();
    assert_eq!(reopened.workspaces().unwrap()[0].id, workspace.id);
    assert_eq!(reopened.status(None).unwrap().seq, before);
    let count: i64 = reopened
        .db_for_tests()
        .query_row("SELECT COUNT(*) FROM flow_changes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    assert!(
        reopened
            .since(&workspace.id, before, 100, T0)
            .unwrap()
            .flow
            .is_none()
    );
}
