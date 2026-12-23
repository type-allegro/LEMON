//! What the person does after a revert (docs/extension.md sections 3.1 and 13.5): the revert keeps
//! its episode and its title, and a save after it is no part of it. The rows of the revert are those
//! `host/src/revert/record.rs` stores; no file is reverted here.
use super::support::*;
use lemon_host::journal::Journal;
use rusqlite::params;

/// The person's revert of episode #14 at `at`, in `session`.
fn reverted(j: &mut Journal, ws: &str, session: i64, at: i64) {
    let db = j.db_for_tests();
    db.execute(
        "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via, state,
           started, ended, edits, commands, failures, checks, last_edit, seq)
         VALUES (90, ?1, ?2, 'person', 'Revert #14', NULL, NULL, 'done', ?3, ?3, 1, 0, 0, '[]', 0, 900)",
        params![ws, session, at],
    )
    .unwrap();
    let episode = db.last_insert_rowid();
    db.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (900, 900, ?1, ?2, ?3, ?4, 'person', 'revert', 'Reverted episode #14 (1 file)',
           NULL, '[\"src/a.txt\"]', '{\"kind\":\"revert\",\"revert\":\"r1\",\"files\":[\"src/a.txt\"]}',
           NULL, NULL, NULL)",
        params![ws, session, episode, at],
    )
    .unwrap();
}

/// The title of each episode of the session with the summaries of its events, oldest first.
fn episodes(j: &mut Journal, session: i64) -> Vec<(String, Vec<String>)> {
    let db = j.db_for_tests();
    let mut stmt = db
        .prepare("SELECT id, title FROM episodes WHERE session=?1 ORDER BY started, id")
        .unwrap();
    let rows: Vec<(i64, String)> = stmt
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let mut events = db
        .prepare("SELECT summary FROM events WHERE episode=?1 ORDER BY id")
        .unwrap();
    rows.into_iter()
        .map(|(id, title)| {
            let said = events.query_map([id], |r| r.get(0)).unwrap();
            (title, said.map(Result::unwrap).collect())
        })
        .collect()
}

#[test]
fn a_save_after_a_revert_leaves_the_revert_its_episode_and_its_title() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let root = rig.main.to_str().unwrap().to_owned();
    let j = &mut rig.journal;
    j.record_vscode(&root, "src/a.txt", "one\n", T0).unwrap();
    let session = j.sessions(&ws, 10, None, None, T0 + 1).unwrap()[0].id;
    reverted(j, &ws, session, T0 + 10);
    j.record_vscode(&root, "src/b.txt", "two\n", T0 + 20)
        .unwrap();
    j.record_vscode(&root, "src/b.txt", "two\nthree\n", T0 + 30)
        .unwrap();

    let found = episodes(j, session);
    let titles: Vec<&str> = found.iter().map(|(title, _)| title.as_str()).collect();
    assert_eq!(titles, ["Your edits", "Revert #14", "Your edits"]);
    assert_eq!(found[1].1, ["Reverted episode #14 (1 file)"]);
    // The saves after it share one episode.
    assert_eq!(found[2].1.len(), 2, "{found:?}");
    assert!(
        found[2]
            .1
            .iter()
            .all(|said| said.starts_with("Saved src/b.txt"))
    );
}
