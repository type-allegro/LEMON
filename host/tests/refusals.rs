//! A refused project.edit says what is wrong and what to do (docs/protocol.md,
//! `invalid`). Each sentence is written out, so that a change of one is a
//! decision. A refusal changes nothing.
use lemonade_host::{
    api::{Api, CreateParams, EditParams, ErrorKind, OpenParams},
    domain::*,
};

fn sandbox() -> tempfile::TempDir {
    tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

fn frame_lab(api: &mut Api) -> String {
    let created = CreateParams {
        template: "frame-lab".into(),
        name: String::new(),
        goal: String::new(),
    };
    api.create(created).unwrap().blueprint.id
}

fn put_case(id: &str, inputs: &[&str]) -> Edit {
    Edit::PutCase {
        case: Case {
            id: id.into(),
            title: "Another check".into(),
            node: "pair".into(),
            inputs: inputs.iter().map(|s| (*s).to_owned()).collect(),
            assertion: Assertion::Groups,
            field: String::new(),
            expected: "1".into(),
        },
    }
}

/// The refusal of one edit on a fresh frame-lab project, and the proof that
/// the project is as it was.
fn refusal(edit: Edit) -> String {
    let dir = sandbox();
    let mut api = Api::open(dir.path()).unwrap();
    let project = frame_lab(&mut api);
    refuse(&mut api, &project, 1, edit)
}

fn refuse(api: &mut Api, project: &str, base: u64, edit: Edit) -> String {
    let before = api
        .open_project(OpenParams {
            project: project.into(),
            focus: None,
        })
        .unwrap()
        .blueprint;
    let error = api
        .edit(EditParams {
            project: project.into(),
            base,
            change: format!("refused-{}", before.revision),
            edit,
            instruction: false,
            focus: None,
        })
        .expect_err("a refusal");
    assert_eq!(error.kind, ErrorKind::Invalid, "{error}");
    let after = api
        .open_project(OpenParams {
            project: project.into(),
            focus: None,
        })
        .unwrap()
        .blueprint;
    assert_eq!(after, before, "a refusal changes nothing");
    error.message
}

#[test]
fn removing_a_feature_that_checks_use_names_the_feature_and_the_checks() {
    assert_eq!(
        refusal(Edit::RemoveNode {
            id: "reader-A".into()
        }),
        "CardReader A cannot be removed: cases T01, E05 and T04 use its items."
    );
    assert_eq!(
        refusal(Edit::RemoveNode {
            id: "reader-B".into()
        }),
        "CardReader B cannot be removed: cases E05 and T03 use its items."
    );
}

#[test]
fn more_than_three_checks_are_counted() {
    let dir = sandbox();
    let mut api = Api::open(dir.path()).unwrap();
    let project = frame_lab(&mut api);
    let mut base = 1;
    for id in ["X1", "X2", "X3"] {
        let change = EditParams {
            project: project.clone(),
            base,
            change: format!("add-{id}"),
            edit: put_case(id, &["a3"]),
            instruction: false,
            focus: None,
        };
        api.edit(change).unwrap();
        base += 1;
    }
    let remove = Edit::RemoveNode {
        id: "reader-A".into(),
    };
    assert_eq!(
        refuse(&mut api, &project, base, remove),
        "CardReader A cannot be removed: cases T01, E05, T04 and 3 more use its items."
    );
}

#[test]
fn a_node_that_no_check_uses_is_removed() {
    let dir = sandbox();
    let mut api = Api::open(dir.path()).unwrap();
    let project = frame_lab(&mut api);
    let edit = |id: &str| EditParams {
        project: project.clone(),
        base: 1,
        change: "remove-gallery".into(),
        edit: Edit::RemoveNode { id: id.into() },
        instruction: false,
        focus: None,
    };
    assert!(api.edit(edit("gallery")).is_ok());
}

#[test]
fn the_other_refusals_of_an_edit_name_what_they_refuse() {
    let node = |id: &str, title: &str, kind| Edit::AddNode {
        node: Node {
            id: id.into(),
            title: title.into(),
            detail: String::new(),
            kind,
            x: 0.0,
            y: 0.0,
            folded: false,
        },
    };
    let cases: Vec<(&str, Edit, &str)> = vec![
        (
            "an item that checks use",
            Edit::RemoveItem { id: "a1".into() },
            "Item a1 cannot be removed: cases T01 and T04 use it.",
        ),
        (
            "a feature that does not exist, renamed",
            Edit::Rename {
                id: "zz".into(),
                title: "T".into(),
                detail: String::new(),
            },
            "No feature has the ID zz. Choose one that exists.",
        ),
        (
            "a feature that does not exist, removed",
            Edit::RemoveNode { id: "zz".into() },
            "No feature has the ID zz. Choose one that exists.",
        ),
        (
            "a text that is not an ID, removed",
            Edit::RemoveNode { id: "../x".into() },
            "That is not the ID of a feature.",
        ),
        (
            "a connection that does not exist",
            Edit::Disconnect { id: "zz".into() },
            "No connection has the ID zz. Choose one that exists.",
        ),
        (
            "a check that does not exist",
            Edit::RemoveCase { id: "zz".into() },
            "No check has the ID zz. Choose one that exists.",
        ),
        (
            "an item that does not exist",
            Edit::RemoveItem { id: "zz".into() },
            "No item has the ID zz. Choose one that exists.",
        ),
        (
            "a check with an item that does not exist",
            put_case("T01", &["a1", "nope"]),
            "Check T01 lists the item nope, which does not exist. Remove it or add the item first.",
        ),
        (
            "a check that lists an item twice",
            put_case("T01", &["a1", "a1"]),
            "Check T01 lists the item a1 twice. List each item once.",
        ),
        (
            "a feature ID that is taken",
            node("pair", "Other", NodeKind::Feature),
            "The ID pair is used more than once. Give each feature, connection, item, check and record its own ID.",
        ),
        (
            "a feature ID that is not an ID",
            node("a b", "Other", NodeKind::Feature),
            "A feature ID must use only letters, digits, _ and -, at most 80 of them, and not be a reserved word.",
        ),
        (
            "a feature title that is too long",
            node("long", &"t".repeat(600), NodeKind::Feature),
            "A feature title must be at most 512 bytes and must not contain a NUL character.",
        ),
        (
            "a move of a feature that does not exist",
            Edit::Move {
                positions: vec![Position {
                    id: "zz".into(),
                    x: 1.0,
                    y: 1.0,
                }],
            },
            "No feature has the ID zz. Choose one that exists.",
        ),
        (
            "a fold of a feature twice",
            Edit::Fold {
                ids: vec!["pair".into(), "pair".into()],
                folded: true,
            },
            "A fold names the same feature twice. Name each feature once.",
        ),
        (
            "a connection from a feature that does not exist",
            Edit::Connect {
                edge: Edge {
                    id: "e9".into(),
                    from: "zz".into(),
                    out: "items".into(),
                    to: "pair".into(),
                    inlet: "in2".into(),
                },
            },
            "Connection e9 names the feature zz, which does not exist. Choose an existing feature.",
        ),
        (
            "a connection into an inlet that is taken",
            Edit::Connect {
                edge: Edge {
                    id: "e9".into(),
                    from: "reader-B".into(),
                    out: "items".into(),
                    to: "pair".into(),
                    inlet: "in0".into(),
                },
            },
            "Inlet in0 of feature pair is already connected. Disconnect it first or use another inlet.",
        ),
        (
            "a connection that joins ports that do not fit",
            Edit::Connect {
                edge: Edge {
                    id: "e9".into(),
                    from: "reader-A".into(),
                    out: "items".into(),
                    to: "gallery".into(),
                    inlet: "groups".into(),
                },
            },
            "Connection e9 joins ports that do not fit: groups of gallery cannot take what items of reader-A sends.",
        ),
        (
            "a second connection between two features",
            Edit::Connect {
                edge: Edge {
                    id: "e9".into(),
                    from: "reader-A".into(),
                    out: "items".into(),
                    to: "pair".into(),
                    inlet: "in2".into(),
                },
            },
            "Feature reader-A is already connected to feature pair.",
        ),
        (
            "an item from a feature that is no source",
            Edit::PutItem {
                item: Item {
                    id: "i9".into(),
                    source: "pair".into(),
                    bucket: "b".into(),
                    key: "k".into(),
                    variant: "v".into(),
                },
            },
            "Item i9 comes from feature pair, which is not a source. Use a source feature.",
        ),
    ];
    for (what, edit, sentence) in cases {
        assert_eq!(refusal(edit), sentence, "{what}");
    }
}
