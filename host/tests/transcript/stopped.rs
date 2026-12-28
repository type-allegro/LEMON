//! An import that does not run through (docs/extension.md sections 5.1 and 11.5): a host that ends
//! or a commit that fails between two slices, and an agent that goes on with the session meanwhile.
//! What the journal holds then is held against the same import that nothing disturbed.
use crate::{
    long::{claude, codex, cursor, import, prompts_since, shown},
    support::*,
};
use lemonade_host::{
    journal::{Shared, SpoolDoc},
    transcript::{Pace, Transcripts},
};
use rusqlite::ffi;
use serde_json::{Value, json};
use std::{
    ffi::{CStr, c_char, c_int, c_void},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicI64, Ordering},
    thread,
    time::Duration,
};

/// Lets the commits of `rig` through up to the one that stores the first call of the model, and
/// refuses the next `fail`: a host that ends there, or one whose disk is full for a moment. How much
/// one slice holds is a matter of time, so the commits are not counted.
fn refuse_commits_after_a_call(rig: &Rig, fail: i64) {
    #[derive(Default)]
    struct Plan {
        /// The transaction that is open stores a call.
        call: AtomicBool,
        stored: AtomicBool,
        fail: AtomicI64,
    }
    unsafe extern "C" fn changed(
        plan: *mut c_void,
        _: c_int,
        _: *const c_char,
        table: *const c_char,
        _: i64,
    ) {
        // SAFETY: `plan` is the plan leaked below, and SQLite names the table.
        let (plan, table) = unsafe { (&*plan.cast::<Plan>(), CStr::from_ptr(table)) };
        if table == c"usage_events" {
            plan.call.store(true, Ordering::Relaxed);
        }
    }
    unsafe extern "C" fn refused(plan: *mut c_void) -> c_int {
        // SAFETY: `plan` is the plan leaked below.
        let plan = unsafe { &*plan.cast::<Plan>() };
        if !plan.stored.load(Ordering::Relaxed) {
            plan.stored
                .store(plan.call.load(Ordering::Relaxed), Ordering::Relaxed);
            return 0;
        }
        c_int::from(plan.fail.fetch_sub(1, Ordering::Relaxed) > 0)
    }
    let plan: &'static Plan = Box::leak(Box::new(Plan {
        fail: AtomicI64::new(fail),
        ..Plan::default()
    }));
    let plan = std::ptr::from_ref(plan).cast_mut().cast::<c_void>();
    // SAFETY: the connection is open, and both the functions and the plan live as long as it.
    rig.query(|c| unsafe {
        ffi::sqlite3_update_hook(c.handle(), Some(changed), plan);
        ffi::sqlite3_commit_hook(c.handle(), Some(refused), plan);
    });
}

/// An import whose record of the tokens is written with its last slice only, however long the
/// others take. A host writes it about once a second meanwhile.
fn without_sums(rig: &Rig) -> Transcripts {
    rig.at_pace(Pace {
        sum_every: Duration::from_secs(3600),
        ..Pace::default()
    })
}

fn try_import(rig: &Rig, t: &Transcripts, path: &Path, change: &str) -> Result<Value, String> {
    let params = json!({"workspace": rig.workspace, "path": path, "change": change});
    rig.rpc(t, "transcript.import", params)
}

/// The next host: the journal as the last one left it, and its first passes.
fn next_host(rig: &mut Rig) {
    rig.shared = Shared::open(&rig.root);
    let t = rig.transcripts();
    for _ in 0..200 {
        t.pass(&rig.shared, true);
        if rig.count("SELECT COUNT(*) FROM imports") == 0 {
            t.pass(&rig.shared, true);
            return;
        }
    }
    panic!("the next host did not read the rest of the import");
}

/// The rows of `sql`, their columns side by side, without the folder of the test.
fn rows(rig: &Rig, sql: &str) -> Vec<String> {
    let repo = rig.repo.to_string_lossy().into_owned();
    rig.query(|c| {
        let mut stmt = c.prepare(sql).unwrap();
        let columns = stmt.column_count();
        let rows = stmt.query_map([], |r| {
            let texts: Vec<String> = (0..columns)
                .map(|n| {
                    r.get_ref(n).map(|v| match v {
                        rusqlite::types::ValueRef::Null => "-".to_owned(),
                        rusqlite::types::ValueRef::Integer(n) => n.to_string(),
                        rusqlite::types::ValueRef::Real(n) => n.to_string(),
                        rusqlite::types::ValueRef::Text(t) | rusqlite::types::ValueRef::Blob(t) => {
                            String::from_utf8_lossy(t).into_owned()
                        }
                    })
                })
                .collect::<rusqlite::Result<_>>()?;
            Ok(texts.join(" | ").replace(&repo, "<repo>"))
        });
        rows.unwrap().map(Result::unwrap).collect()
    })
}

/// Every event with the instruction whose episode it stands in, but for those of the instructions
/// in `but`.
fn events(rig: &Rig, but: &str) -> Vec<String> {
    rows(
        rig,
        &format!(
            "SELECT e.at, COALESCE(p.title, 'none'), e.kind, e.summary, json_extract(e.detail, '$.phase')
             FROM events e LEFT JOIN episodes p ON p.id=e.episode
             WHERE COALESCE(p.title, '') NOT IN ('{but}') ORDER BY e.at, e.kind, e.summary"
        ),
    )
}

/// Holds two lists of rows against each other and names only the rows that differ.
#[track_caller]
fn same(expected: &[String], got: &[String], what: &str) {
    let missing: Vec<_> = expected
        .iter()
        .filter(|r| !got.contains(r))
        .take(8)
        .collect();
    let extra: Vec<_> = got
        .iter()
        .filter(|r| !expected.contains(r))
        .take(8)
        .collect();
    assert!(
        expected == got,
        "{what}: {} rows, {} expected\nmissing: {missing:#?}\nextra: {extra:#?}",
        got.len(),
        expected.len()
    );
}

fn episodes(rig: &Rig, but: &str) -> Vec<String> {
    rows(
        rig,
        &format!(
            "SELECT title, state, started, ended, edits, commands, failures, json_array_length(checks)
             FROM episodes WHERE title NOT IN ('{but}') ORDER BY started, title"
        ),
    )
}

fn session(rig: &Rig) -> Vec<String> {
    rows(
        rig,
        "SELECT title, state, started, updated, ended, prompts, edits, commands, failures, usage
         FROM sessions",
    )
}

/// The tokens of the session's record, and the sums of its calls.
fn tokens(rig: &Rig) -> ([i64; 5], [i64; 5]) {
    let sums = "COALESCE(SUM(input),0), COALESCE(SUM(output),0), COALESCE(SUM(cache_read),0),
        COALESCE(SUM(cache_write),0), COALESCE(SUM(reasoning),0) FROM usage_events";
    let calls = rig.query(|c| {
        c.query_row(&format!("SELECT {sums}"), [], |r| {
            Ok([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?])
        })
        .unwrap()
    });
    let record: Option<String> = rig.query(|c| {
        c.query_row("SELECT usage FROM sessions", [], |r| r.get(0))
            .unwrap()
    });
    let record: Value = serde_json::from_str(record.as_deref().unwrap_or("null")).unwrap();
    let keys = ["input", "output", "cacheRead", "cacheWrite", "reasoning"];
    (keys.map(|key| record[key].as_i64().unwrap_or(-1)), calls)
}

/// A few turns with every kind of line and the calls of the model, then many instructions without
/// one: the slices after the first hold no call.
fn calls_first(rig: &Rig) -> PathBuf {
    let path = claude(rig, 2, 4);
    prompts_since(rig, 1_767_312_000_000 + 3_600_000, 5000..5800);
    path
}

/// Section 11.5: a host ends after the calls of the model are stored and before the record of the
/// session is written. The next one makes it whole, the record too.
#[test]
fn a_host_that_ends_in_an_import_leaves_no_old_usage() {
    for name in ["Claude Code", "Codex"] {
        let write = |rig: &Rig| match name {
            "Codex" => codex(rig, 40),
            _ => calls_first(rig),
        };
        let whole = Rig::new();
        import(&whole, &write(&whole));
        let (record, calls) = tokens(&whole);
        assert_eq!(record, calls, "{name}");

        let mut rig = Rig::new();
        let path = write(&rig);
        // The first call is stored, the record of them all is not, then the host ends.
        refuse_commits_after_a_call(&rig, i64::MAX);
        try_import(&rig, &without_sums(&rig), &path, "stopped").unwrap_err();
        let (record, calls) = tokens(&rig);
        assert!(calls[1] > 0, "{name}: no call is stored yet");
        assert_eq!(record, [-1; 5], "{name}: the record is written already");
        assert_eq!(rig.count("SELECT COUNT(*) FROM imports"), 1);

        next_host(&mut rig);
        let (record, calls) = tokens(&rig);
        assert_eq!(record, calls, "{name}");
        assert_eq!(tokens(&whole), tokens(&rig), "{name}");
        same(&episodes(&whole, ""), &episodes(&rig, ""), name);
        same(&events(&whole, ""), &events(&rig, ""), name);
        assert_eq!(session(&whole), session(&rig), "{name}");
    }
}

/// Section 3.3: a command waits for the edit before it in its message. When the transcript ends
/// before that edit has a result, the next host tells both, as an import that ran through does.
#[test]
fn a_command_that_waits_for_an_edit_is_there_after_the_next_host() {
    let write = |rig: &Rig| {
        let path = calls_first(rig);
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let input = json!({"file_path": rig.repo.join("src/held.js"), "old_string": "= 1",
            "new_string": "= 2"});
        for (call, name, input) in [
            ("toolu_held", "Edit", input),
            (
                "toolu_waits",
                "Bash",
                json!({"command": "npm test -- held"}),
            ),
        ] {
            let line = json!({"type": "assistant", "uuid": call, "sessionId": "long",
                "cwd": rig.repo, "timestamp": "2026-01-03T00:00:00.000Z",
                "message": {"id": "msg_held", "role": "assistant", "model": "claude-sonnet-5-6",
                    "content": [{"type": "tool_use", "id": call, "name": name, "input": input}]}});
            writeln!(file, "{line}").unwrap();
        }
        path
    };
    let whole = Rig::new();
    import(&whole, &write(&whole));
    let held = "SELECT COUNT(*) FROM events WHERE kind='command' AND detail LIKE '%-- held%'";
    assert_eq!(whole.count(held), 1);

    let mut rig = Rig::new();
    let path = write(&rig);
    refuse_commits_after_a_call(&rig, i64::MAX);
    try_import(&rig, &without_sums(&rig), &path, "stopped").unwrap_err();
    assert_eq!(rig.count(held), 0);
    next_host(&mut rig);
    assert_eq!(rig.count(held), 1);
    same(&events(&whole, ""), &events(&rig, ""), "events");
    same(&episodes(&whole, ""), &episodes(&rig, ""), "episodes");
    same(&session(&whole), &session(&rig), "session");
}

/// The same when one commit fails and the host goes on: its next pass, or the same import asked
/// again, brings the rest.
#[test]
fn a_slice_whose_commit_fails_is_stored_later() {
    let whole = Rig::new();
    import(&whole, &calls_first(&whole));
    for again in [true, false] {
        let rig = Rig::new();
        let path = calls_first(&rig);
        let t = without_sums(&rig);
        refuse_commits_after_a_call(&rig, 1);
        try_import(&rig, &t, &path, "one").unwrap_err();
        assert_eq!(tokens(&rig).0, [-1; 5]);
        if again {
            try_import(&rig, &t, &path, "one").unwrap();
        } else {
            for _ in 0..200 {
                t.pass(&rig.shared, true);
            }
        }
        assert_eq!(rig.count("SELECT COUNT(*) FROM imports"), 0);
        let (record, calls) = tokens(&rig);
        assert_eq!(record, calls, "asked again: {again}");
        same(&events(&whole, ""), &events(&rig, ""), "a failed commit");
        assert_eq!(session(&whole), session(&rig));
    }
}

/// An import of a session LEMON recorded a part of, long ago: hooks told its first instruction.
#[test]
fn a_host_that_ends_in_the_import_of_a_known_session_leaves_the_rest_to_the_next() {
    let known = |rig: &Rig| {
        rig.query(|_| ());
        rig.shared
            .with(|j| {
                let doc = |name: &str, extra: Value, at: i64| {
                    let mut payload = json!({"session_id": "long", "hook_event_name": name,
                        "cwd": rig.repo, "permission_mode": "default"});
                    payload
                        .as_object_mut()
                        .unwrap()
                        .extend(extra.as_object().unwrap().clone());
                    SpoolDoc {
                        v: 1,
                        source: "claude-code".to_owned(),
                        phase: "post".to_owned(),
                        at,
                        cwd: rig.repo.to_string_lossy().into_owned(),
                        pid: 4242,
                        payload,
                        files: Vec::new(),
                    }
                };
                let since = 1_767_312_000_000;
                j.ingest_document(
                    &doc("SessionStart", json!({"source": "startup"}), since),
                    None,
                )
                .unwrap();
                let end = doc("SessionEnd", json!({"reason": "exit"}), since + 100);
                j.ingest_document(&end, None).unwrap();
                Ok(())
            })
            .unwrap();
    };
    let whole = Rig::new();
    known(&whole);
    import(&whole, &calls_first(&whole));

    let mut rig = Rig::new();
    known(&rig);
    let path = calls_first(&rig);
    // The mark of the import and the first call are stored, then the host ends.
    refuse_commits_after_a_call(&rig, i64::MAX);
    try_import(&rig, &without_sums(&rig), &path, "stopped").unwrap_err();
    assert!(tokens(&rig).1[1] > 0, "no call is stored yet");
    next_host(&mut rig);
    assert_eq!(tokens(&whole), tokens(&rig));
    same(&events(&whole, ""), &events(&rig, ""), "a known session");
}

/// What the hooks of the resumed session say while its import runs: it starts, takes an instruction
/// and, with `stop`, answers it.
fn goes_on(rig: &Rig, actor: &str, agent: &str, path: &Path, stop: bool) {
    let hook = |name: &str, extra: Value| {
        let mut payload = json!({"session_id": agent, "hook_event_name": name, "cwd": rig.repo,
            "transcript_path": path, "permission_mode": "default"});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let doc = SpoolDoc {
            v: 1,
            source: actor.to_owned(),
            phase: "post".to_owned(),
            at: now(),
            cwd: rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: Vec::new(),
        };
        rig.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    };
    hook("SessionStart", json!({"source": "resume"}));
    hook("UserPromptSubmit", json!({"prompt": "Go on"}));
    if stop {
        hook("Stop", json!({"last_assistant_message": "Went on."}));
    }
}

/// Section 11.5: an agent goes on with a session while LEMON imports it. Each event of the older
/// lines stands in the episode of its own instruction, as when nobody went on, and the session is
/// what the hooks said last.
fn goes_on_during_the_import(actor: &str, agent: &str, write: fn(&Rig) -> PathBuf) {
    let whole = Rig::new();
    import(&whole, &write(&whole));
    let began = now().to_string();
    for stop in [false, true] {
        let rig = Rig::new();
        let path = write(&rig);
        thread::scope(|scope| {
            let importing = scope.spawn(|| import(&rig, &path));
            while shown(&rig).is_none() {
                thread::yield_now();
            }
            goes_on(&rig, actor, agent, &path, stop);
            assert!(!importing.is_finished(), "the import still runs");
            importing.join().unwrap();
        });
        let what = format!("answered: {stop}");
        // What the hooks told has the time of this test, the lines are from long before.
        let mut older = events(&rig, "Go on");
        older.retain(|row| row.as_str() < began.as_str());
        same(&events(&whole, "Go on"), &older, &what);
        same(&episodes(&whole, "Go on"), &episodes(&rig, "Go on"), &what);
        let (state, turn) = if stop {
            ("idle", "Go on | done | prompt,message")
        } else {
            ("running", "Go on | running | prompt")
        };
        let turns = rig.count("SELECT COUNT(*) FROM episodes");
        assert_eq!(shown(&rig), Some((state.to_owned(), turns)), "{what}");
        let last = rows(
            &rig,
            "SELECT p.title, p.state, group_concat(e.kind, ',') FROM episodes p
             JOIN events e ON e.episode=p.id WHERE p.title='Go on'",
        );
        assert_eq!(last, [turn], "{what}");
        let (record, calls) = tokens(&rig);
        assert_eq!(record, calls, "{what}");
    }
}

#[test]
fn what_an_import_stores_after_a_new_instruction_is_of_its_own_one() {
    goes_on_during_the_import("claude-code", "long", |rig| claude(rig, 60, 6));
}

#[test]
fn what_a_codex_import_stores_after_a_new_instruction_is_of_its_own_one() {
    let thread = "01a28553-3c3f-7b30-a599-52ef3a1b38fb";
    goes_on_during_the_import("codex", thread, |rig| codex(rig, 40));
}

/// The same for Cursor, whose lines have no time of their own.
#[test]
fn a_cursor_import_keeps_its_lines_in_their_turns() {
    let whole = Rig::new();
    import(&whole, &cursor(&whole, 40));
    let rig = Rig::new();
    let path = cursor(&rig, 40);
    let titles = |rig: &Rig| {
        rows(
            rig,
            "SELECT p.title, e.kind, e.summary FROM events e JOIN episodes p ON p.id=e.episode
             WHERE p.title<>'Go on' ORDER BY p.title, e.kind, e.summary",
        )
    };
    thread::scope(|scope| {
        let importing = scope.spawn(|| import(&rig, &path));
        while shown(&rig).is_none() {
            thread::yield_now();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "cursor".to_owned(),
            phase: "post".to_owned(),
            at: now(),
            cwd: rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload: json!({"conversation_id": "long", "generation_id": "g-new",
                "hook_event_name": "beforeSubmitPrompt", "prompt": "Go on",
                "workspace_roots": [rig.repo]}),
            files: Vec::new(),
        };
        rig.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
        assert!(!importing.is_finished(), "the import still runs");
        importing.join().unwrap();
    });
    same(&titles(&whole), &titles(&rig), "Cursor");
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM events WHERE kind='prompt'"),
        41
    );
}
