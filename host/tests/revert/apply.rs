//! RV3 to RV7, RV9 to RV11 and RV17 (docs/extension.md section 13.9): preview writes nothing,
//! the recheck, exactly once, restore / delete / recreate, a crash, a running session, and a
//! revert that is itself reverted.
use super::support::*;
use lemonade_host::{api::ErrorKind, revert::Reverts};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

/// Every file below `dir` with its content, and every row of every journal table.
fn snapshot(w: &World) -> (Vec<(String, Vec<u8>)>, String) {
    fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, Vec<u8>)>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, base, out);
            } else {
                let rel = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                out.push((rel, fs::read(&path).unwrap()));
            }
        }
    }
    let mut files = Vec::new();
    walk(w.dir.path(), w.dir.path(), &mut files);
    files.sort();
    let rows = w
        .shared
        .with(|j| {
            let c = j.db_for_tests();
            let mut tables: Vec<String> = c
                .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            tables.retain(|t| !t.starts_with("sqlite_"));
            let mut out = String::new();
            for table in tables {
                let mut stmt = c.prepare(&format!("SELECT * FROM {table}")).unwrap();
                let n = stmt.column_count();
                let rows = stmt
                    .query_map([], |r| {
                        let mut row = String::new();
                        for i in 0..n {
                            let v: rusqlite::types::Value = r.get(i)?;
                            row.push_str(&format!("{v:?}|"));
                        }
                        Ok(row)
                    })
                    .unwrap();
                for row in rows {
                    out.push_str(&format!("{table}: {}\n", row.unwrap()));
                }
            }
            Ok(out)
        })
        .unwrap();
    (files, rows)
}

/// Session `s1`, one episode that modified `src/a.ts`, created `src/b.ts` and deleted `src/c.ts`.
fn episode_world() -> (World, i64) {
    let w = World::new();
    w.put("src/a.ts", "x\ny\n");
    w.put("src/c.ts", "gone\n");
    w.prompt("s1", "Add the thing");
    w.agent_edit("s1", "src/a.ts", Some("x\ny\n"), "x\nY\nz\n");
    w.agent_edit("s1", "src/b.ts", None, "new\n");
    w.agent_edit("s1", "src/c.ts", Some("gone\n"), "gone2\n");
    w.plant_delete("s1", "src/c.ts");
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    (w, episode)
}

fn actions(preview: &Value) -> Vec<(String, String)> {
    let mut all: Vec<(String, String)> = preview["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap().to_owned(),
                f["action"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    all.sort();
    all
}

#[test]
fn rv3_a_preview_writes_no_file_and_no_journal_row() {
    let (w, episode) = episode_world();
    let before = snapshot(&w);
    let first = w.preview(json!({ "kind": "episode", "episode": episode }));
    let again = w.preview(json!({ "kind": "episode", "episode": episode }));
    let edit = w.preview(json!({
        "kind": "edit",
        "event": w.count("SELECT MIN(id) FROM events WHERE kind='edit'"),
    }));
    assert_eq!(first["ok"], true);
    assert_eq!(first["digest"], again["digest"]);
    assert_ne!(first["id"], again["id"]);
    assert_eq!(edit["ok"], true);
    assert!(
        snapshot(&w) == before,
        "a preview changed a file or the journal"
    );
}

#[test]
fn rv7_an_episode_restores_deletes_and_recreates_as_specified() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], true);
    assert_eq!(
        actions(&preview),
        [
            ("src/a.ts".to_owned(), "restore".to_owned()),
            ("src/b.ts".to_owned(), "delete".to_owned()),
            ("src/c.ts".to_owned(), "recreate".to_owned()),
        ]
    );
    let rows = preview["files"].as_array().unwrap();
    let a = rows.iter().find(|f| f["path"] == "src/a.ts").unwrap();
    assert_eq!(a["current"]["sha256"], sha("x\nY\nz\n"));
    assert_eq!(a["result"]["text"], "x\ny\n");
    assert_eq!(a["why"]["code"], "revert.why.edited");
    assert_eq!(a["why"]["text"], "removes 2 lines, restores 1");
    let b = rows.iter().find(|f| f["path"] == "src/b.ts").unwrap();
    assert_eq!(b["why"]["code"], "revert.why.createdHere");
    assert_eq!(b["result"]["text"], Value::Null);
    assert_eq!(preview["title"]["code"], "revert.title.episode");
    assert_eq!(preview["pause"], Value::Null);
    let applied = w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\ny\n"));
    assert_eq!(w.read("src/b.ts"), None);
    assert_eq!(w.read("src/c.ts").as_deref(), Some("gone\n"));
    let mut files: Vec<&str> = applied["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f.as_str().unwrap())
        .collect();
    files.sort_unstable();
    assert_eq!(files, ["src/a.ts", "src/b.ts", "src/c.ts"]);
    // One person episode `Undo: <title>`, one `revert` event, three edit events `via` it.
    let revert_episode = applied["episode"].as_i64().unwrap();
    assert_eq!(
        w.count(&format!(
            "SELECT COUNT(*) FROM episodes WHERE id={revert_episode} AND actor='person'
               AND title='Undo: ' || (SELECT title FROM episodes WHERE id={episode})"
        )),
        1
    );
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
    assert_eq!(
        w.count(&format!(
            "SELECT COUNT(*) FROM events WHERE kind='edit' AND episode={revert_episode}
               AND actor='person' AND json_extract(detail, '$.via') =
               (SELECT id FROM events WHERE kind='revert')
               AND json_extract(confidence, '$.level')='exact'"
        )),
        3
    );
    assert_eq!(
        w.count(&format!(
            "SELECT COUNT(*) FROM sessions WHERE id={} AND actor='person'",
            applied["session"]
        )),
        1
    );
    // The reverted lines are blamed on the person's revert event.
    let blame = w
        .shared
        .with(|j| j.blame(&w.ws, "", "src/a.ts", "x\ny\n"))
        .unwrap();
    let revert_event: i64 = w.count("SELECT id FROM events WHERE kind='revert'");
    assert!(
        blame
            .ranges
            .iter()
            .all(|r| r.actor == "person" || r.event < revert_event),
        "{:?}",
        blame.ranges
    );
}

#[test]
fn rv7_a_file_and_several_files_are_reverted_alone() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({
        "kind": "file", "episode": episode, "path": "src/a.ts", "tree": "",
    }));
    assert_eq!(
        actions(&preview),
        [("src/a.ts".to_owned(), "restore".to_owned())]
    );
    w.apply(&preview, "c-file").unwrap();
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\ny\n"));
    assert_eq!(w.read("src/b.ts").as_deref(), Some("new\n"));
    let preview = w.preview(json!({
        "kind": "files", "episode": episode, "paths": ["src/b.ts", "src/c.ts"], "tree": "",
    }));
    assert_eq!(preview["ok"], true);
    w.apply(&preview, "c-files").unwrap();
    assert_eq!(w.read("src/b.ts"), None);
    assert_eq!(w.read("src/c.ts").as_deref(), Some("gone\n"));
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        2
    );
}

#[test]
fn rv4_a_file_that_changed_after_the_preview_is_stale_and_untouched() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    fs::write(w.path("src/a.ts"), "x\nY\nz\nmine\n").unwrap();
    let before = snapshot(&w);
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert_eq!(
        error.message,
        "Files changed since the preview: src/a.ts. Preview again."
    );
    assert!(snapshot(&w) == before, "a stale apply wrote something");
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\nY\nz\nmine\n"));
}

#[test]
fn rv5_the_same_change_applies_once_and_returns_the_same_result() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let first = w.apply(&preview, "c-once").unwrap();
    // A person edits the file afterwards; pressing Revert again must not touch it.
    fs::write(w.path("src/a.ts"), "later\n").unwrap();
    let second = w.apply(&preview, "c-once").unwrap();
    assert_eq!(first, second);
    assert_eq!(w.read("src/a.ts").as_deref(), Some("later\n"));
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
    assert_eq!(w.count("SELECT COUNT(*) FROM reverts"), 1);
    // The same change with other content is a conflict, not a second apply.
    let other = w.preview(json!({ "kind": "episode", "episode": episode }));
    let error = w.apply(&other, "c-once").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Conflict);
}

#[test]
fn rv6_another_change_after_success_is_stale() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    w.apply(&preview, "c-1").unwrap();
    let error = w.apply(&preview, "c-2").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale, "{}", error.message);
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
}

#[test]
fn an_apply_needs_its_preview_its_digest_and_an_offered_retire() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let params = |preview_id: &str, digest: &str, retire: Value, change: &str| {
        json!({
            "workspace": w.ws, "preview": preview_id, "digest": digest,
            "retire": retire, "change": change,
        })
    };
    for (params, what) in [
        (
            params(
                "rp-none",
                preview["digest"].as_str().unwrap(),
                json!([]),
                "c-a",
            ),
            "no preview",
        ),
        (
            params(preview["id"].as_str().unwrap(), "0000", json!([]), "c-b"),
            "bad digest",
        ),
        (
            params(
                preview["id"].as_str().unwrap(),
                preview["digest"].as_str().unwrap(),
                json!([99]),
                "c-c",
            ),
            "retire not offered",
        ),
    ] {
        let error = w.call("revert.apply", params).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid, "{what}");
        assert_eq!(error.message, "Preview again.", "{what}");
    }
    let error = w
        .call(
            "revert.apply",
            params(
                preview["id"].as_str().unwrap(),
                preview["digest"].as_str().unwrap(),
                json!([]),
                "bad id!",
            ),
        )
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Invalid);
    // A preview older than 30 minutes is gone.
    let late = w
        .call_at(
            "revert.apply",
            params(
                preview["id"].as_str().unwrap(),
                preview["digest"].as_str().unwrap(),
                json!([]),
                "c-d",
            ),
            w.clock.get() + 31 * MIN,
        )
        .unwrap_err();
    assert_eq!(late.message, "Preview again.");
    // Within 30 minutes it applies.
    let soon = w
        .call_at(
            "revert.apply",
            params(
                preview["id"].as_str().unwrap(),
                preview["digest"].as_str().unwrap(),
                json!([]),
                "c-e",
            ),
            w.clock.get() + 29 * MIN,
        )
        .unwrap();
    assert_eq!(soon["files"].as_array().unwrap().len(), 3);
}

#[test]
fn rv9_a_crash_after_one_of_three_files_is_completed_at_the_next_start() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    w.reverts.crash_after_files(1);
    let error = w.apply(&preview, "c-crash").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Internal);
    // One file is written, the intent record is left, the journal knows nothing.
    let record = w.host_root.join("revert").join("c-crash.json");
    assert!(record.exists());
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        0
    );
    let written = ["src/a.ts", "src/b.ts", "src/c.ts"]
        .iter()
        .filter(|p| match **p {
            "src/a.ts" => w.read(p).as_deref() == Some("x\ny\n"),
            "src/b.ts" => w.read(p).is_none(),
            _ => w.read(p).as_deref() == Some("gone\n"),
        })
        .count();
    assert_eq!(written, 1);
    // A host start: a new module state on the same root finds the record and completes it.
    let restarted = Reverts::new(&w.host_root);
    restarted.recover(&w.shared, w.clock.get() + 1000);
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\ny\n"));
    assert_eq!(w.read("src/b.ts"), None);
    assert_eq!(w.read("src/c.ts").as_deref(), Some("gone\n"));
    assert!(!record.exists());
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='edit' AND actor='person'"),
        3
    );
    assert_eq!(w.count("SELECT COUNT(*) FROM reverts"), 1);
    let partial = w.count(
        "SELECT COUNT(*) FROM events WHERE kind='revert' AND json_extract(detail,'$.partial') IS NOT NULL",
    );
    assert_eq!(partial, 0);
    // The same change is stored: repeating it returns the result and writes nothing.
    let again = w.apply(&preview, "c-crash").unwrap();
    assert_eq!(again["files"].as_array().unwrap().len(), 3);
    // A second recovery finds nothing to do.
    restarted.recover(&w.shared, w.clock.get() + 2000);
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
}

#[test]
fn rv9_a_file_changed_after_the_crash_is_left_alone_and_named() {
    let (w, episode) = episode_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    w.reverts.crash_after_files(1);
    assert!(w.apply(&preview, "c-crash").is_err());
    // Whichever file was not written yet, the person changes it before the host starts again.
    let pending = ["src/a.ts", "src/b.ts", "src/c.ts"]
        .into_iter()
        .find(|p| match *p {
            "src/a.ts" => w.read(p).as_deref() != Some("x\ny\n"),
            "src/b.ts" => w.read(p).is_some(),
            _ => w.read(p).is_none(),
        })
        .unwrap();
    fs::write(w.path(pending), "mine\n").unwrap();
    Reverts::new(&w.host_root).recover(&w.shared, w.clock.get() + 1000);
    assert_eq!(w.read(pending).as_deref(), Some("mine\n"));
    let detail: String = w
        .shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row("SELECT detail FROM events WHERE kind='revert'", [], |r| {
                    r.get(0)
                })
                .unwrap())
        })
        .unwrap();
    let detail: Value = serde_json::from_str(&detail).unwrap();
    assert_eq!(detail["partial"], json!([pending]));
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        1
    );
}

#[test]
fn rv10_a_binary_file_changed_since_is_not_revertable_and_is_refused() {
    let w = World::new();
    w.prompt("s1", "Binary");
    w.agent_edit("s1", "src/a.bin", None, "bytes\n");
    w.shared
        .with(|j| {
            j.db_for_tests().execute("DELETE FROM blobs", []).unwrap();
            Ok(())
        })
        .unwrap();
    fs::write(w.path("src/a.bin"), b"\xff\xfe changed since").unwrap();
    let episode = w.episode_id("s1", 1);
    let list = w.list(json!({ "episode": episode }));
    assert_eq!(
        list["files"][0]["revertable"]["code"],
        "changes.revertable.binaryChanged"
    );
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["files"][0]["action"], "refused");
    assert_eq!(preview["refusal"]["code"], "revert.refused.binary");
    assert_eq!(w.read("src/a.bin"), None, "it is not valid UTF-8 text");
    assert!(w.path("src/a.bin").exists());
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Invalid);
}

/// A pause that records its calls.
struct Fake {
    calls: Mutex<Vec<(i64, String, Duration)>>,
    result: Result<(), String>,
    during: Box<dyn Fn() + Send + Sync>,
}

impl lemonade_host::revert::Pauser for Fake {
    fn pause(&self, session: i64, change: &str, within: Duration) -> Result<(), String> {
        (self.during)();
        self.calls
            .lock()
            .unwrap()
            .push((session, change.to_owned(), within));
        self.result.clone()
    }
}

/// A session that is still running: no `Stop` came.
fn running_world() -> (World, i64) {
    let w = World::new();
    w.put("src/a.ts", "x\ny\n");
    w.prompt("s1", "Still working");
    w.agent_edit("s1", "src/a.ts", Some("x\ny\n"), "x\nY\n");
    let episode = w.episode_id("s1", 1);
    (w, episode)
}

#[test]
fn rv11_a_running_session_is_paused_first_then_rechecked_and_written() {
    let (w, episode) = running_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let session = w.session_id("s1");
    assert_eq!(
        preview["pause"],
        json!({ "session": session, "sessions": [session] })
    );
    let seen_during = Arc::new(Mutex::new(None));
    let probe = seen_during.clone();
    let path = w.path("src/a.ts");
    let fake = Arc::new(Fake {
        calls: Mutex::new(Vec::new()),
        result: Ok(()),
        during: Box::new(move || {
            // At the pause point nothing has been written yet.
            *probe.lock().unwrap() = Some(fs::read_to_string(&path).unwrap());
        }),
    });
    w.reverts.set_pauser(fake.clone());
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(seen_during.lock().unwrap().as_deref(), Some("x\nY\n"));
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\ny\n"));
    let calls = fake.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, session);
    assert_eq!(calls[0].1, "c-1-pause");
    assert_eq!(calls[0].2, Duration::from_secs(60));
}

#[test]
fn rv11_the_agents_last_write_at_the_pause_point_is_caught_by_the_recheck() {
    let (w, episode) = running_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let path = w.path("src/a.ts");
    w.reverts.set_pauser(Arc::new(Fake {
        calls: Mutex::new(Vec::new()),
        result: Ok(()),
        // The tool call in progress finishes and writes while the agent pauses.
        during: Box::new(move || fs::write(&path, "x\nY\nlast write\n").unwrap()),
    }));
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert!(
        error
            .message
            .starts_with("Files changed since the preview: src/a.ts.")
    );
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\nY\nlast write\n"));
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        0
    );
}

#[test]
fn rv11_a_pause_that_is_not_reached_cancels_the_apply() {
    let (w, episode) = running_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    w.reverts.set_pauser(Arc::new(Fake {
        calls: Mutex::new(Vec::new()),
        result: Err("timeout".to_owned()),
        during: Box::new(|| {}),
    }));
    let before = snapshot(&w);
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert_eq!(
        error.message,
        "Claude Code did not reach a safe point to pause. Nothing was written."
    );
    assert!(snapshot(&w) == before);
}

#[test]
fn rv11_without_a_pause_wired_a_running_session_stops_the_apply() {
    let (w, episode) = running_world();
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\nY\n"));
}

#[test]
fn a_session_that_stopped_is_not_paused() {
    let (w, episode) = running_world();
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["pause"], Value::Null);
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\ny\n"));
}

#[test]
fn rv17_a_revert_is_itself_reverted_and_both_are_person_episodes() {
    let (w, episode) = episode_world();
    let first = w.preview(json!({ "kind": "episode", "episode": episode }));
    let r1 = w.apply(&first, "c-1").unwrap();
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\ny\n"));
    assert_eq!(w.read("src/b.ts"), None);
    // The person's `Revert #n` episode is a change like any other: revert it whole.
    let revert_episode = r1["episode"].as_i64().unwrap();
    let second = w.preview(json!({ "kind": "episode", "episode": revert_episode }));
    assert_eq!(second["ok"], true, "{second}");
    assert_eq!(
        actions(&second),
        [
            ("src/a.ts".to_owned(), "restore".to_owned()),
            ("src/b.ts".to_owned(), "recreate".to_owned()),
            ("src/c.ts".to_owned(), "delete".to_owned()),
        ]
    );
    let r2 = w.apply(&second, "c-2").unwrap();
    assert_eq!(w.read("src/a.ts").as_deref(), Some("x\nY\nz\n"));
    assert_eq!(w.read("src/b.ts").as_deref(), Some("new\n"));
    assert_eq!(w.read("src/c.ts"), None);
    assert_eq!(
        w.count("SELECT COUNT(*) FROM events WHERE kind='revert'"),
        2
    );
    for r in [&r1, &r2] {
        let id = r["episode"].as_i64().unwrap();
        assert_eq!(
            w.count(&format!(
                "SELECT COUNT(*) FROM episodes WHERE id={id} AND actor='person'
                   AND title LIKE 'Undo: %'"
            )),
            1
        );
    }
    // One edit of the revert can be reverted alone as well.
    let edit = w.count(&format!(
        "SELECT MIN(id) FROM events WHERE kind='edit' AND episode={}",
        r2["episode"]
    ));
    let alone = w.preview(json!({ "kind": "edit", "event": edit }));
    assert_eq!(alone["files"].as_array().unwrap().len(), 1);
}
