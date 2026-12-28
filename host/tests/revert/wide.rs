//! A revert of files that several episodes and sessions changed (docs/extension.md section 13.5,
//! checks RV22 and RV23): applied once, all of it or nothing, with every running session paused.
use super::{several::*, support::*};
use lemonade_host::{api::ErrorKind, domain::valid_id, revert::Pauser};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    sync::{Arc, Barrier, Mutex},
    time::Duration,
};

fn reverts(w: &World) -> i64 {
    w.count("SELECT COUNT(*) FROM events WHERE kind='revert'")
}

fn texts(w: &World) -> Vec<Option<String>> {
    FILES.iter().map(|f| w.read(f)).collect()
}

/// What the Changes tab sends for the five files.
fn target(scope: &Value, who: Option<&str>) -> Value {
    let mut target = json!({ "kind": "files", "scope": scope, "paths": FILES, "tree": "" });
    if let Some(who) = who {
        target["who"] = json!(who);
    }
    target
}

#[test]
fn rv22_five_files_of_three_episodes_are_as_before_after_one_revert() {
    for scope in scopes() {
        for who in [None, Some("claude-code")] {
            let w = five();
            let preview = w.preview(target(&scope, who));
            assert_eq!(preview["ok"], true, "{preview}");
            let applied = w.apply(&preview, "c-1").unwrap();
            assert_eq!(texts(&w), vec![Some(BEFORE.to_owned()); 5], "{scope}");
            let written: BTreeSet<&str> = applied["files"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| f.as_str().unwrap())
                .collect();
            assert_eq!(written, BTreeSet::from(FILES));
            assert_eq!(reverts(&w), 1);
            // The second press of the same Apply answers with what the first did.
            assert_eq!(w.apply(&preview, "c-1").unwrap(), applied);
            assert_eq!(reverts(&w), 1);
            // The revert is one episode of the person's own, and can be undone as one.
            let own = json!({ "kind": "episode", "episode": applied["episode"] });
            let back = w.preview(own);
            w.apply(&back, "c-2").unwrap();
            assert_eq!(w.read(FILES[0]).as_deref(), Some(BOTH));
            assert_eq!(w.read(FILES[3]).as_deref(), Some(FIRST));
        }
    }
}

#[test]
fn rv22_a_change_between_the_preview_and_the_apply_writes_nothing() {
    let w = five();
    let preview = w.preview(target(&json!({ "since": T0 }), None));
    w.person_save(FILES[2], "ONE\ntwo\nmine\nfour\nfive\n");
    let before = texts(&w);
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert_eq!(
        error.message,
        "Files changed since the preview: src/c.txt. Preview again."
    );
    assert_eq!(texts(&w), before);
    assert_eq!(reverts(&w), 0);
}

#[test]
fn rv22_the_edit_of_another_author_stays_in_the_file() {
    let w = five();
    w.person_save(FILES[1], "ONE\ntwo\nMINE\nfour\nfive\n");
    let preview = w.preview(target(&json!({ "since": T0 }), Some("claude-code")));
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(
        w.read(FILES[1]).as_deref(),
        Some("one\ntwo\nMINE\nfour\nfive\n")
    );
    assert_eq!(w.read(FILES[0]).as_deref(), Some(BEFORE));
}

/// Pauses the sessions it knows, once all of `together` are asked, and records whom it was asked to.
struct Several {
    calls: Mutex<Vec<(i64, String)>>,
    fails: Option<i64>,
    together: Barrier,
}

impl Several {
    fn new(sessions: usize, fails: Option<i64>) -> Arc<Several> {
        Arc::new(Several {
            calls: Mutex::new(Vec::new()),
            fails,
            together: Barrier::new(sessions),
        })
    }

    fn asked(&self) -> BTreeSet<i64> {
        self.calls.lock().unwrap().iter().map(|c| c.0).collect()
    }

    fn ids(&self) -> BTreeSet<String> {
        let calls = self.calls.lock().unwrap();
        calls.iter().map(|c| c.1.clone()).collect()
    }
}

impl Pauser for Several {
    fn pause(&self, session: i64, change: &str, within: Duration) -> Result<(), String> {
        assert_eq!(within, Duration::from_secs(60));
        assert!(valid_id(change), "session.pause takes it: {change}");
        self.calls
            .lock()
            .unwrap()
            .push((session, change.to_owned()));
        // Each waits for the others: asked one after the other, this would never end.
        self.together.wait();
        match self.fails {
            Some(fails) if fails == session => Err("timeout".to_owned()),
            _ => Ok(()),
        }
    }
}

fn three(w: &World) -> [Option<String>; 3] {
    let tree = fs::read_to_string(w.main.join(WT).join("c.txt")).ok();
    [w.read("a.txt"), w.read("b.txt"), tree]
}

#[test]
fn rv23_every_session_with_a_chosen_file_is_paused_at_once_and_no_other() {
    let (w, [one, two, three_]) = three_running();
    let all = files(&[("", "a.txt"), ("", "b.txt"), (WT, "c.txt")]);
    let preview = w.preview(all);
    assert_eq!(
        preview["pause"],
        json!({ "session": one, "sessions": [one, two, three_] })
    );
    let pauser = Several::new(3, None);
    w.reverts.set_pauser(pauser.clone());
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(pauser.asked(), BTreeSet::from([one, two, three_]));
    assert_eq!(pauser.ids().len(), 3, "a command of its own for each");
    assert_eq!(three(&w), [(); 3].map(|()| Some(BEFORE.to_owned())));

    // A session whose files are not chosen goes on with its work.
    let (w, [one, two, three_]) = three_running();
    let some = w.preview(files(&[("", "b.txt"), (WT, "c.txt")]));
    assert_eq!(some["pause"]["sessions"], json!([two, three_]));
    let pauser = Several::new(2, None);
    w.reverts.set_pauser(pauser.clone());
    w.apply(&some, "c-1").unwrap();
    assert!(!pauser.asked().contains(&one));
    assert_eq!(w.read("a.txt").as_deref(), Some(FIRST));
}

#[test]
fn rv23_nothing_is_written_when_one_session_does_not_reach_its_pause_point() {
    let (w, [one, two, three_]) = three_running();
    let preview = w.preview(files(&[("", "a.txt"), ("", "b.txt"), (WT, "c.txt")]));
    let pauser = Several::new(3, Some(two));
    w.reverts.set_pauser(pauser.clone());
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert_eq!(
        error.message,
        "Claude Code, “The second task”, did not reach a safe point to pause. Nothing was written."
    );
    assert_eq!(pauser.asked(), BTreeSet::from([one, two, three_]));
    assert_eq!(three(&w), [(); 3].map(|()| Some(FIRST.to_owned())));
    assert_eq!(reverts(&w), 0);
}

#[test]
fn rv23_no_session_is_paused_when_one_is_out_of_reach() {
    let (w, [_, two, _]) = three_running();
    let target = files(&[("", "a.txt"), ("", "b.txt"), (WT, "c.txt")]);
    let preview = w.preview(target.clone());
    out_of_reach(&w, two);
    let pauser = Several::new(3, None);
    w.reverts.set_pauser(pauser.clone());
    let said = "LEMON cannot pause the conversation “The second task” with Claude Code, because \
                LEMON's hooks have not run in it. Undo when its reply has ended, or stop it in \
                Claude Code first. Nothing was changed.";
    let error = w.apply(&preview, "c-1").unwrap_err();
    assert_eq!(error.kind, ErrorKind::Stale);
    assert_eq!(error.message, said);
    assert!(pauser.asked().is_empty());
    assert_eq!(three(&w), [(); 3].map(|()| Some(FIRST.to_owned())));
    // A preview made now says it before anything is pressed.
    let again = w.preview(target);
    assert_eq!(again["ok"], false);
    assert_eq!(again["pause"], Value::Null);
    assert_eq!(again["refusal"]["code"], "revert.refused.noHooksNamed");
    assert_eq!(again["refusal"]["text"], said);
}
