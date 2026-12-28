//! `project.history` with `before` reads older changes in pages: every change
//! once, newest first, and a place that is not a change of the project is
//! refused (docs/protocol.md, project.history).
use lemonade_host::{
    api::{Api, CreateParams, EditParams, ErrorKind, HistoryParams, RevertParams},
    domain::*,
    store::Step,
};
use std::path::Path;

fn sandbox() -> tempfile::TempDir {
    tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

fn project_in(api: &mut Api) -> String {
    api.create(CreateParams {
        template: "frame-lab".into(),
        name: String::new(),
        goal: String::new(),
    })
    .unwrap()
    .blueprint
    .id
}

fn mv(project: &str, base: u64, change: &str, x: f64) -> EditParams {
    EditParams {
        project: project.into(),
        base,
        change: change.into(),
        edit: Edit::Move {
            positions: vec![Position {
                id: "pair".into(),
                x,
                y: 1.0,
            }],
        },
        instruction: false,
        focus: None,
    }
}

/// A project with `n` moves, named `<prefix>-1` to `<prefix>-n`.
fn with_changes(api: &mut Api, prefix: &str, n: u64) -> String {
    let project = project_in(api);
    for i in 1..=n {
        api.edit(mv(&project, i, &format!("{prefix}-{i}"), i as f64))
            .unwrap();
    }
    project
}

fn page(api: &mut Api, project: &str, limit: u64, before: Option<&str>) -> Vec<String> {
    api.history(HistoryParams {
        project: project.into(),
        limit,
        before: before.map(Into::into),
    })
    .unwrap()
    .changes
    .into_iter()
    .map(|c| c.id)
    .collect()
}

fn refusal(api: &mut Api, project: &str, before: &str) -> lemonade_host::api::ApiError {
    api.history(HistoryParams {
        project: project.into(),
        limit: 3,
        before: Some(before.into()),
    })
    .expect_err("refused")
}

fn open(root: &Path) -> Api {
    Api::open(root).unwrap()
}

#[test]
fn pages_of_three_over_seven_changes_give_every_change_once_in_order() {
    let dir = sandbox();
    let mut api = open(dir.path());
    let project = with_changes(&mut api, "m", 7);
    let all = page(&mut api, &project, 500, None);
    assert_eq!(all, ["m-7", "m-6", "m-5", "m-4", "m-3", "m-2", "m-1"]);

    let mut got = page(&mut api, &project, 3, None);
    assert_eq!(got, ["m-7", "m-6", "m-5"]);
    let mut sizes = vec![got.len()];
    loop {
        let last = got.last().unwrap().clone();
        let next = page(&mut api, &project, 3, Some(&last));
        if next.is_empty() {
            break;
        }
        sizes.push(next.len());
        got.extend(next);
    }
    assert_eq!(sizes, [3, 3, 1], "the last page is short");
    assert_eq!(got, all);
}

#[test]
fn before_the_oldest_change_is_an_empty_list() {
    let dir = sandbox();
    let mut api = open(dir.path());
    let project = with_changes(&mut api, "m", 4);
    assert!(page(&mut api, &project, 3, Some("m-1")).is_empty());
    assert_eq!(page(&mut api, &project, 3, Some("m-2")), ["m-1"]);
    assert_eq!(page(&mut api, &project, 1, Some("m-4")), ["m-3"]);
}

#[test]
fn an_unknown_change_and_a_change_of_another_project_are_refused_as_invalid() {
    let dir = sandbox();
    let mut api = open(dir.path());
    let one = with_changes(&mut api, "a", 3);
    let two = with_changes(&mut api, "b", 3);
    let (rows_before, history) = (
        page(&mut api, &one, 10, None),
        page(&mut api, &two, 10, None),
    );
    for before in ["nothing", "b-1", "../x", "", "a b"] {
        let error = refusal(&mut api, &one, before);
        assert_eq!(error.kind, ErrorKind::Invalid, "{before}");
        assert_eq!(error.message, "Unknown change.", "{before}");
    }
    let long = "a".repeat(300);
    assert_eq!(refusal(&mut api, &one, &long).message, "Unknown change.");
    // The other project can still be read from its own change, and nothing changed.
    assert_eq!(page(&mut api, &two, 10, Some("b-3")), ["b-2", "b-1"]);
    assert_eq!(page(&mut api, &one, 10, None), rows_before);
    assert_eq!(page(&mut api, &two, 10, None), history);
    // A project that does not exist is still refused as before.
    let error = api
        .history(HistoryParams {
            project: "missing".into(),
            limit: 3,
            before: Some("a-1".into()),
        })
        .expect_err("refused");
    assert_eq!(error.kind, ErrorKind::NotFound);
}

#[test]
fn the_limit_still_has_to_be_between_one_and_five_hundred() {
    let dir = sandbox();
    let mut api = open(dir.path());
    let project = with_changes(&mut api, "m", 2);
    for limit in [0, 501] {
        let error = api
            .history(HistoryParams {
                project: project.clone(),
                limit,
                before: Some("m-2".into()),
            })
            .expect_err("refused");
        assert_eq!(error.kind, ErrorKind::Invalid, "{limit}");
    }
}

#[test]
fn a_reverted_change_stays_in_its_place_and_the_revert_is_a_change_of_its_own() {
    let dir = sandbox();
    let mut api = open(dir.path());
    let project = with_changes(&mut api, "m", 3);
    api.revert(RevertParams {
        project: project.clone(),
        base: 4,
        change: "undo-3".into(),
        target: "m-3".into(),
        focus: None,
    })
    .unwrap();
    let all = page(&mut api, &project, 500, None);
    assert_eq!(all, ["undo-3", "m-3", "m-2", "m-1"]);
    for (at, id) in all.iter().enumerate() {
        assert_eq!(
            page(&mut api, &project, 500, Some(id)),
            all[at + 1..],
            "before {id}"
        );
    }
}

#[test]
fn a_withdrawn_change_is_no_change_and_no_place() {
    let dir = sandbox();
    let mut api = open(dir.path());
    let project = with_changes(&mut api, "m", 2);
    let before = page(&mut api, &project, 500, None);
    api.store().fail_at(Some(Step::Intent));
    let refused = api
        .edit(mv(&project, 3, "withdrawn", 9.0))
        .expect_err("refused");
    api.store().fail_at(None);
    assert_eq!(refused.kind, ErrorKind::Internal);
    assert_eq!(page(&mut api, &project, 500, None), before);
    let error = refusal(&mut api, &project, "withdrawn");
    assert_eq!(error.kind, ErrorKind::Invalid);
    assert_eq!(error.message, "Unknown change.");
    assert_eq!(page(&mut api, &project, 500, Some("m-2")), ["m-1"]);
}
