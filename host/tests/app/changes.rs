//! Methods that change something answer once per change ID (section 16.1), and the settings.
use crate::support::Rig;
use lemonade_host::api::ErrorKind;
use serde_json::json;

#[test]
fn a_setting_changes_once_per_change_and_only_to_a_value_of_the_window() {
    let rig = Rig::new();
    assert_eq!(
        rig.ok("app.settings", json!({})),
        json!({ "codexWaitMs": 60000 })
    );
    let first = json!({ "codexWaitMs": 30000, "change": "one" });
    assert_eq!(
        rig.ok("app.settings", first.clone()),
        json!({ "codexWaitMs": 30000 })
    );
    rig.ok(
        "app.settings",
        json!({ "codexWaitMs": 300000, "change": "two" }),
    );
    // The stored answer, and nothing is done again.
    assert_eq!(
        rig.ok("app.settings", first),
        json!({ "codexWaitMs": 30000 })
    );
    assert_eq!(
        rig.ok("app.settings", json!({})),
        json!({ "codexWaitMs": 300000 })
    );
    for (params, kind) in [
        (
            json!({ "codexWaitMs": 120000, "change": "one" }),
            ErrorKind::Conflict,
        ),
        (
            json!({ "codexWaitMs": 45000, "change": "three" }),
            ErrorKind::Invalid,
        ),
        (json!({ "codexWaitMs": 60000 }), ErrorKind::Invalid),
        (
            json!({ "codexWaitMs": 60000, "change": "no spaces" }),
            ErrorKind::Invalid,
        ),
        (json!({ "other": 1 }), ErrorKind::Invalid),
    ] {
        assert_eq!(
            rig.refused("app.settings", params.clone()).kind,
            kind,
            "{params}"
        );
    }
    assert_eq!(
        rig.ok("app.settings", json!({})),
        json!({ "codexWaitMs": 300000 })
    );
}

#[test]
fn a_change_of_one_method_is_no_change_of_another() {
    let rig = Rig::new();
    let project = rig.call(&rig.file("codex", "c-1", &rig.folder("a")))["project"]["id"].clone();
    rig.ok(
        "app.settings",
        json!({ "codexWaitMs": 30000, "change": "one" }),
    );
    for (method, params) in [
        (
            "call.forget",
            json!({ "call": "codex/c-1", "change": "one" }),
        ),
        (
            "call.forget",
            json!({ "project": project, "change": "one" }),
        ),
        ("app.empty", json!({ "project": project, "change": "one" })),
    ] {
        assert_eq!(
            rig.refused(method, params).kind,
            ErrorKind::Conflict,
            "{method}"
        );
    }
    assert_eq!(rig.calls().len(), 1);
    let both = json!({ "call": "codex/c-1", "project": project, "change": "two" });
    assert_eq!(rig.refused("call.forget", both).kind, ErrorKind::Invalid);
    assert_eq!(
        rig.refused("call.forget", json!({ "change": "two" })).kind,
        ErrorKind::Invalid
    );
}
