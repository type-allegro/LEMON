//! A refusal of `usage.show` that a person can meet carries its code, so that the window says it in
//! their language (docs/extension.md sections 6.13 and 22.1).
use super::support::*;
use serde_json::{Value, json};

#[test]
fn a_refusal_a_person_can_meet_has_a_code() {
    let rig = Rig::new();
    let ws = &rig.workspace;
    let refused = |params: Value| {
        lemonade_host::usage::call_method(&rig.shared, "usage.show", &params, now()).unwrap_err()
    };
    for (params, expected) in [
        (json!({"workspace": "nope"}), "unknownWorkspace"),
        (json!({"workspace": ws, "session": 99}), "unknownSession"),
        (json!({"workspace": ws, "episode": 99}), "unknownEpisode"),
    ] {
        let error = refused(params.clone());
        let said = error.coded.expect("a code");
        assert_eq!(said.code, format!("usage.refused.{expected}"), "{params}");
        assert_eq!(said.text, error.message);
    }
    // Only a program sends a parameter that does not exist.
    assert!(
        refused(json!({"workspace": ws, "color": "red"}))
            .coded
            .is_none()
    );
}
