//! The reverts of `host/tests/changes/reverted.rs`, applied by the host.
use super::support::*;
use serde_json::Value;

pub fn revert(w: &World, target: Value) {
    let preview = w.preview(target);
    assert_eq!(preview["ok"], true, "{preview}");
    w.tick();
    w.apply(&preview, &format!("c-{}", w.clock.get())).unwrap();
}
