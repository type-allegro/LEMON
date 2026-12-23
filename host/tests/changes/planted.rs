//! What an applied revert leaves in the folder and in the journal (`host/src/revert/record.rs`),
//! planted by the test: here no host reverts. `--test revert` runs the same tests (`reverted.rs`)
//! with reverts the host applies.
use super::support::*;
use rusqlite::params;
use serde_json::{Value, json};

/// Reverts `target` as its preview says.
pub fn revert(w: &World, target: Value) {
    let preview = w.preview(target);
    assert_eq!(preview["ok"], true, "{preview}");
    let at = w.tick();
    let files = preview["files"].as_array().unwrap();
    let names: Vec<String> = files
        .iter()
        .map(|f| match (f["tree"].as_str(), f["path"].as_str()) {
            (Some(""), Some(path)) => path.to_owned(),
            (tree, path) => format!("{}/{}", tree.unwrap(), path.unwrap()),
        })
        .collect();
    let (session, episode, event) = w
        .shared
        .with(|j| {
            let c = j.db_for_tests();
            let next = || -> i64 {
                c.query_row(
                    "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
            };
            let number: i64 = c
                .query_row(
                    "UPDATE workspaces SET next_episode=next_episode+1 WHERE id=?1
                     RETURNING next_episode-1",
                    [&w.ws],
                    |r| r.get(0),
                )
                .unwrap();
            c.execute(
                "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title,
                   title_set, model, tree, branch, state, started, updated, ended, prompts, edits,
                   commands, failures, checks, last_edit, origin, control, day, seq)
                 VALUES (?1, 'person', 'person', NULL, ?2, 'Your edits', 0, NULL, '', NULL, 'idle',
                   ?3, ?3, NULL, 0, 0, 0, 0, '[]', 0, 'person', NULL, 0, ?4)",
                params![w.ws, number, at, next()],
            )
            .unwrap();
            let session = c.last_insert_rowid();
            c.execute(
                "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via,
                   state, started, ended, edits, commands, failures, checks, last_edit, seq)
                 VALUES (?1, ?2, ?3, 'person', 'Revert', NULL, NULL, 'done', ?4, ?4, 0, 0, 0, '[]',
                   0, ?5)",
                params![number, w.ws, session, at, next()],
            )
            .unwrap();
            let episode = c.last_insert_rowid();
            let event = next();
            c.execute(
                "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
                   summary_code, files, detail, call, confidence, step)
                 VALUES (?1, ?1, ?2, ?3, ?4, ?5, 'person', 'revert', 'Reverted', NULL, ?6, ?7, NULL,
                   NULL, NULL)",
                params![
                    event,
                    w.ws,
                    session,
                    episode,
                    at,
                    json!(names).to_string(),
                    json!({ "kind": "revert", "target": preview["target"], "files": names })
                        .to_string(),
                ],
            )
            .unwrap();
            Ok((session, episode, event))
        })
        .unwrap();
    for file in files {
        let text = |of: &str| file[of]["text"].as_str().map(str::to_owned);
        let after = text("result").filter(|_| file["action"] != "delete");
        let edit = w.plant_edit(
            (session, episode),
            "person",
            file["tree"].as_str().unwrap(),
            file["path"].as_str().unwrap(),
            text("current").as_deref(),
            after.as_deref(),
        );
        w.shared
            .with(|j| {
                let c = j.db_for_tests();
                c.execute(
                    "UPDATE events SET detail=json_set(detail, '$.via', ?2) WHERE id=?1",
                    params![edit, event],
                )
                .unwrap();
                c.execute(
                    "UPDATE versions SET missing=?2 WHERE event=?1",
                    params![edit, after.is_none()],
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
    }
    w.shared
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "INSERT INTO reverts(id, workspace, change, target, digest, files, session,
                       episode, result, at, seq)
                     VALUES (?1, ?2, ?1, ?3, 'x', ?4, ?5, ?6, '{}', ?7, ?8)",
                    params![
                        format!("rv-{event}"),
                        w.ws,
                        preview["target"].to_string(),
                        json!(names).to_string(),
                        session,
                        episode,
                        at,
                        event
                    ],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
}
