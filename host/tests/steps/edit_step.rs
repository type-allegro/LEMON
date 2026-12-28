//! A `Not verified` inference is never the step of an edit (docs/extension.md sections 6.9 and
//! 9.4): the episode whose newest edit has no check after it gets the step `Not verified: no
//! check ran after the last edit`, which lists no event, so the step the Changes rows and the
//! CodeLens name for the edit is a work step of the episode or none, in the scope of a session,
//! an episode and a Run alike. Synthetic data only.
use crate::support::*;
use lemonade_host::{
    changes,
    journal::{Journal, Shared, SpoolDoc, SpoolFile},
    steps,
};
use rusqlite::params;
use serde_json::{Value, json};
use std::{collections::HashSet, fs};

const NOT_VERIFIED: &str = "Not verified: no check ran after the last edit";

/// The step of an edit as section 6.9 picks it when the episode has no plan: among the current
/// steps of its episode (a step another replaced is left out), the newest work step that lists
/// the edit and is at or before its time, else the earliest one after it. A `verify` or `done`
/// step is not a work step.
fn step_of_edit(steps: &[Value], episode: i64, edit: i64, at: i64) -> Option<Value> {
    let replaced: HashSet<i64> = steps
        .iter()
        .filter_map(|s| s["supersedes"].as_i64())
        .collect();
    let mut listing: Vec<&Value> = steps
        .iter()
        .filter(|s| s["episode"] == json!(episode))
        .filter(|s| !replaced.contains(&s["id"].as_i64().unwrap()))
        .filter(|s| s["kind"] != "verify" && s["kind"] != "done")
        .filter(|s| {
            s["events"]
                .as_array()
                .is_some_and(|events| events.contains(&json!(edit)))
        })
        .collect();
    listing.sort_by_key(|s| (s["at"].as_i64().unwrap(), s["id"].as_i64().unwrap()));
    let before = listing
        .iter()
        .rev()
        .find(|s| s["at"].as_i64().unwrap() <= at);
    before.or(listing.first()).map(|s| (*s).clone())
}

/// The newest edit event of the session: its ID, time and episode.
fn newest_edit(r: &Repo) -> (i64, i64, i64) {
    let edit = r
        .events()
        .into_iter()
        .rfind(|e| e.kind == "edit")
        .expect("an edit");
    (edit.id, edit.at, edit.episode.expect("its episode"))
}

fn not_verified(steps: &[Value]) -> Vec<&Value> {
    steps
        .iter()
        .filter(|s| s["source"] == "rule:unverified")
        .collect()
}

#[test]
fn the_not_verified_step_lists_no_edit_so_the_edit_has_no_step_of_its_own() {
    let mut r = Repo::new();
    r.prompt("Parse dd.mm.yyyy and yyyy-mm-dd");
    r.edit("src/a.ts", "export const a = 2;\n");
    r.stop("Parsed both formats.");
    let steps = r.steps();
    let not = not_verified(&steps);
    assert_eq!(not.len(), 1, "{:?}", texts(&steps));
    assert_eq!(not[0]["kind"], "next");
    assert_eq!(not[0]["provenance"], "inference");
    assert_eq!(not[0]["text"], NOT_VERIFIED);
    assert_eq!(not[0]["textCode"]["code"], "steps.unverified");
    assert_eq!(not[0]["events"], json!([]), "it lists no edit");
    // No step names the edit: the Changes row and the CodeLens show none, never `Step 1: Not
    // verified`.
    let (edit, at, episode) = newest_edit(&r);
    assert_eq!(step_of_edit(&steps, episode, edit, at), None);
    // The rules read every event again: nothing new, nothing doubled.
    let again: usize = r
        .episodes()
        .into_iter()
        .map(|e| steps::rules::run(r.j.db_for_tests(), e).unwrap())
        .sum();
    assert_eq!(again, 0);
    assert_eq!(not_verified(&r.steps()).len(), 1);
}

#[test]
fn the_step_of_an_unverified_edit_is_the_work_step_that_lists_it() {
    let mut r = Repo::new();
    r.prompt("Change a and b");
    r.edit("src/a.ts", "export const a = 5;\n");
    r.edit("src/b.ts", "export const b = 5;\n");
    r.stop("Changed both.");
    let steps = r.steps();
    let (edit, at, episode) = newest_edit(&r);
    let found = step_of_edit(&steps, episode, edit, at).expect("the work step");
    assert_eq!(found["source"], "rule:editing-module");
    assert_eq!(found["text"], "Changing src (2 files)");
    // The episode still says it was not verified, on a line of its own.
    let not = not_verified(&steps);
    assert_eq!(not.len(), 1, "{:?}", texts(&steps));
    assert_eq!(not[0]["events"], json!([]));
    // Every step that lists the edit is a work step.
    for s in steps.iter().filter(|s| {
        s["events"]
            .as_array()
            .is_some_and(|events| events.contains(&json!(edit)))
    }) {
        assert_ne!(s["source"], "rule:unverified", "{s}");
    }
}

#[test]
fn a_not_verified_step_an_earlier_host_stored_with_the_edit_is_not_stored_twice() {
    let mut r = Repo::new();
    r.prompt("Change a");
    r.edit("src/a.ts", "export const a = 6;\n");
    r.stop("Changed a.");
    let (edit, _, _) = newest_edit(&r);
    // The step as hosts before this one stored it: resting on the edit.
    r.j.db_for_tests()
        .execute(
            "UPDATE steps SET events=?1 WHERE source='rule:unverified'",
            [json!([edit]).to_string()],
        )
        .unwrap();
    for e in r.episodes() {
        steps::rules::run(r.j.db_for_tests(), e).unwrap();
    }
    let steps = r.steps();
    assert_eq!(not_verified(&steps).len(), 1, "{:?}", texts(&steps));
}

/// A checkout with a `.git` folder, a journal shared as the host shares it, and Claude Code
/// hooks of one agent session (`agent`).
struct RunWorld {
    _dir: tempfile::TempDir,
    main: std::path::PathBuf,
    shared: Shared,
    ws: String,
    clock: std::cell::Cell<i64>,
}

impl RunWorld {
    fn new() -> RunWorld {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        let base = match base.to_string_lossy().strip_prefix("\\\\?\\") {
            Some(rest) => std::path::PathBuf::from(rest),
            None => base.clone(),
        };
        let main = base.join("main");
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::create_dir_all(main.join("src")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let host = base.join("host");
        fs::create_dir_all(&host).unwrap();
        let shared = Shared::with_journal(&host, Journal::memory().unwrap());
        let ws = shared
            .with(|j| j.open_workspace(main.to_str().unwrap()))
            .unwrap()
            .id;
        RunWorld {
            _dir: dir,
            main,
            shared,
            ws,
            clock: std::cell::Cell::new(T0),
        }
    }

    fn tick(&self) -> i64 {
        self.clock.set(self.clock.get() + 1000);
        self.clock.get()
    }

    fn hook(&self, phase: &str, name: &str, extra: Value, files: Vec<SpoolFile>) {
        let mut payload =
            json!({ "session_id": "agent", "hook_event_name": name, "cwd": self.main });
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: phase.to_owned(),
            at: self.tick(),
            cwd: self.main.to_string_lossy().into_owned(),
            pid: 1,
            payload,
            files,
        };
        self.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn file(&self, rel: &str, text: Option<&str>) -> SpoolFile {
        SpoolFile {
            path: self.main.join(rel).to_string_lossy().into_owned(),
            text: text.map(str::to_owned),
            hash: text.map(|t| hex::encode(<sha2::Sha256 as sha2::Digest>::digest(t))),
            size: text.map(|t| t.len() as u64),
        }
    }

    fn edit(&self, rel: &str, after: &str) {
        let input = json!({ "file_path": self.main.join(rel), "content": "dropped" });
        let before = fs::read_to_string(self.main.join(rel)).ok();
        self.hook(
            "pre",
            "PreToolUse",
            json!({ "tool_name": "Write", "tool_input": input }),
            vec![self.file(rel, before.as_deref())],
        );
        fs::write(self.main.join(rel), after).unwrap();
        self.hook(
            "post",
            "PostToolUse",
            json!({ "tool_name": "Write", "tool_input": input, "tool_response": { "type": "update" } }),
            vec![self.file(rel, Some(after))],
        );
    }
}

#[test]
fn a_run_agent_whose_worktree_check_passed_names_no_not_verified_step_for_its_edit() {
    let w = RunWorld::new();
    w.hook(
        "post",
        "UserPromptSubmit",
        json!({ "prompt": "Parse dd.mm.yyyy and yyyy-mm-dd" }),
        vec![],
    );
    w.edit("src/dates.ts", "export const parse = 1;\n");
    w.hook(
        "post",
        "Stop",
        json!({ "last_assistant_message": "Parsed both formats." }),
        vec![],
    );
    // The Run checked the agent's worktree itself and passed: the session ran no check.
    w.shared
        .with(|j| {
            let c = j.db_for_tests();
            c.execute(
                "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base, verify,
                   state, stage, block, hold, interrupted, merge, verification, disposition, applied,
                   successor, created_at, updated_at, last_event, seq)
                 VALUES ('cr-7', 7, ?1, 'Fix CSV import dates', 'task', 'x', '{}', 'npm test',
                   'verified', 'approve', NULL, 0, 0, ?2, ?3, NULL, NULL, NULL, ?4, ?4, 0, 1)",
                params![
                    w.ws,
                    json!({ "state": "merged", "conflicts": [] }).to_string(),
                    json!({ "passed": true, "command": "npm test", "exitCode": 0, "at": T0 })
                        .to_string(),
                    T0
                ],
            )
            .unwrap();
            c.execute("UPDATE sessions SET run='cr-7' WHERE agent_session='agent'", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
    let (session, steps): (i64, Vec<Value>) = w
        .shared
        .with(|j| {
            let c = j.db_for_tests();
            let session: i64 = c
                .query_row(
                    "SELECT id FROM sessions WHERE agent_session='agent'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            Ok((session, steps::store::of_session(c, session).unwrap()))
        })
        .unwrap();
    let list = changes::call_method(
        &w.shared,
        "changes.list",
        &json!({ "workspace": w.ws, "scope": { "run": "cr-7" } }),
        w.tick(),
    )
    .unwrap();
    let file = list["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["path"] == "src/dates.ts")
        .unwrap_or_else(|| panic!("the agent's file: {list}"));
    assert_eq!(file["verification"]["now"], "passed", "{file}");
    let edit = file["edits"].as_array().unwrap().last().unwrap();
    assert_eq!(edit["session"], json!(session));
    let (id, at, episode) = (
        edit["event"].as_i64().unwrap(),
        edit["at"].as_i64().unwrap(),
        edit["episode"].as_i64().unwrap(),
    );
    // The row's step: the one the host stored with the edit, and the one section 6.9 picks.
    assert_ne!(edit["step"]["text"], NOT_VERIFIED, "{edit}");
    assert_eq!(step_of_edit(&steps, episode, id, at), None, "{steps:?}");
    let not = not_verified(&steps);
    assert_eq!(not.len(), 1, "{:?}", texts(&steps));
    assert_eq!(not[0]["events"], json!([]));
}
