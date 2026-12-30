//! The request of what a partial approval left out (docs/inside.md section 5). What makes such a Run is
//! tested in `host/tests/coderun/rest.rs`, and with a window in `tests/app/rest.test.mjs`.
use crate::support::Rig;
use serde_json::{Value, json};

/// A verified Run whose result has `dist/app.js`, on `base`.
fn store(rig: &Rig, id: &str, base: &Value) {
    let root = rig.repo("shop");
    let root = root.to_str().unwrap();
    let opened = rig.journal.with(|j| j.open_workspace(root)).unwrap();
    let project = opened.id;
    let merge = json!({"state": "merged", "commit": "d", "conflicts": [], "changes": [
        {"path": "dist/app.js", "status": "added", "added": 3, "removed": 0}]});
    let at = rig.later(1_000);
    rig.sql(|db| {
        db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
        db.execute(
            "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base, state, stage,
               hold, interrupted, merge, created_at, updated_at, last_event, seq)
             VALUES (?1, 1, ?2, 'Dates as CSV', 't', 'x', ?3, 'verified', 'approve', 0, 0, ?4, ?5, ?5,
               1, (SELECT value FROM meta WHERE key='seq'))",
            rusqlite::params![id, project, base.to_string(), merge.to_string(), at],
        )
    });
}

#[test]
fn the_request_of_a_rest_says_whose_it_is_and_what_is_left() {
    let rig = Rig::new();
    let base = json!({"head": "a", "commit": "b", "dirty": false, "digest": "c"});
    let mut of_rest = base.clone();
    of_rest["rest"] = json!({"of": "r-1", "applied": ["src/a.ts"], "files": ["dist/app.js"]});
    store(&rig, "r-2", &base);
    store(&rig, "r-3", &of_rest);
    let state = rig.ok("app.state", json!({}));
    let request = |id: &str| {
        let requests = state["requests"].as_array().unwrap();
        requests.iter().find(|r| r["id"] == id).unwrap().clone()
    };
    let rest = request("r-3");
    assert_eq!(rest["title"]["text"], "Apply: Dates as CSV");
    assert_eq!(rest["detail"]["rest"], of_rest["rest"]);
    let whole = request("r-2");
    assert!(whole["detail"].get("rest").is_none(), "{whole:#}");
}
