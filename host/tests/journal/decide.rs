//! `journal.decide`: create, confirm, replace, retire, stale refusals and change IDs.
use super::support::*;
use lemonade_host::{
    api::ErrorKind,
    journal::{DecideParams, Journal},
};

fn params(ws: &str, change: &str, action: &str) -> DecideParams {
    DecideParams {
        workspace: ws.to_owned(),
        change: change.to_owned(),
        action: action.to_owned(),
        id: None,
        key: None,
        value: None,
        rationale: None,
        paths: None,
    }
}

fn kind<T: std::fmt::Debug>(r: Result<T, lemonade_host::api::ApiError>) -> ErrorKind {
    r.unwrap_err().kind
}

/// The code of a refusal a person can meet; its English sentence is the message itself.
fn code<T: std::fmt::Debug>(r: Result<T, lemonade_host::api::ApiError>) -> String {
    let error = r.unwrap_err();
    let Some(said) = &error.coded else {
        return String::new();
    };
    assert_eq!(said.text, error.message);
    said.code.clone()
}

fn setup() -> (Rig, String) {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    (rig, ws)
}

/// An assumption an agent wrote (the way `lemonade-host mcp` will in M2).
fn assumption(j: &mut Journal, ws: &str) -> i64 {
    j.db_for_tests()
        .execute(
            "INSERT INTO decisions(number, workspace, key, value, status, actor, session, event, rationale,
               paths, supersedes, replaced_by, created, confirmed, seq)
             VALUES (7, ?1, 'cache', 'none', 'assumption', 'claude-code', NULL, NULL, NULL, '[]', NULL, NULL, 1, NULL, 1)",
            [ws],
        )
        .unwrap();
    j.db_for_tests().last_insert_rowid()
}

#[test]
fn create_confirm_replace_and_retire_follow_the_invariants() {
    let (mut rig, ws) = setup();
    let j = &mut rig.journal;
    let mut p = params(&ws, "c-1", "create");
    p.key = Some("storage".into());
    p.value = Some("SQLite".into());
    p.rationale = Some("local first".into());
    p.paths = Some(vec!["host/src".into()]);
    let created = j.decide(&p, T0).unwrap();
    assert_eq!(
        (
            created.status.as_str(),
            created.actor.as_str(),
            created.number
        ),
        ("decided", "person", 1)
    );
    assert_eq!(created.paths, ["host/src"]);
    assert_eq!(created.created, T0);

    // An assumption stays one until a person confirms it. A passing check changes nothing.
    let a = assumption(j, &ws);
    let mut c = params(&ws, "c-2", "confirm");
    c.id = Some(a);
    let confirmed = j.decide(&c, T0 + 1).unwrap();
    assert_eq!(confirmed.status, "confirmed");
    assert_eq!(confirmed.confirmed, Some(T0 + 1));
    assert_eq!(confirmed.actor, "claude-code");
    // Only an assumption can be confirmed.
    let mut again = params(&ws, "c-3", "confirm");
    again.id = Some(created.id);
    assert_eq!(kind(j.decide(&again, T0 + 2)), ErrorKind::Invalid);

    // Replace: a new decided record that supersedes; the old one stays addressable.
    let mut r = params(&ws, "c-4", "replace");
    r.id = Some(created.id);
    r.value = Some("Postgres".into());
    let new = j.decide(&r, T0 + 3).unwrap();
    assert_eq!(
        (new.status.as_str(), new.supersedes, new.key.as_str()),
        ("decided", Some(created.id), "storage")
    );
    assert_eq!(new.paths, ["host/src"]);
    let list = j.decisions(&ws).unwrap();
    let old = list.iter().find(|d| d.id == created.id).unwrap();
    assert_eq!(
        (old.status.as_str(), old.replaced_by),
        ("replaced", Some(new.id))
    );
    // A record that is no longer current is stale for confirm, replace and retire.
    for (n, action) in ["confirm", "replace", "retire"].into_iter().enumerate() {
        let mut p = params(&ws, &format!("stale-{n}"), action);
        p.id = Some(created.id);
        p.value = Some("x".into());
        assert_eq!(kind(j.decide(&p, T0 + 4)), ErrorKind::Stale, "{action}");
    }
    let mut retire = params(&ws, "c-5", "retire");
    retire.id = Some(new.id);
    assert_eq!(j.decide(&retire, T0 + 5).unwrap().status, "retired");
    let mut again = params(&ws, "c-6", "retire");
    again.id = Some(new.id);
    assert_eq!(kind(j.decide(&again, T0 + 6)), ErrorKind::Stale);
    // Numbers count per workspace; newest first.
    let numbers: Vec<i64> = j.decisions(&ws).unwrap().iter().map(|d| d.number).collect();
    assert_eq!(numbers, [2, 7, 1]);
    // Each accepted call is an event; decisions and the episode carry their seq.
    let since = j.since(&ws, 0, 1000, T0 + 7).unwrap();
    let decisions = since.events.iter().filter(|e| e.kind == "decision").count();
    assert_eq!(decisions, 4);
    assert!(since.decisions.iter().all(|d| d.seq <= since.last));
}

#[test]
fn refusals_and_unknown_things() {
    let (mut rig, ws) = setup();
    let j = &mut rig.journal;
    let mut p = params(&ws, "x1", "create");
    assert_eq!(
        kind(j.decide(&p, T0)),
        ErrorKind::Invalid,
        "needs key and value"
    );
    p.key = Some("k".into());
    p.value = Some("v".into());
    p.id = Some(3);
    assert_eq!(kind(j.decide(&p, T0)), ErrorKind::Invalid);
    assert_eq!(
        kind(j.decide(&params(&ws, "x2", "confirm"), T0)),
        ErrorKind::Invalid
    );
    assert_eq!(
        kind(j.decide(&params(&ws, "x3", "dance"), T0)),
        ErrorKind::Invalid
    );
    assert_eq!(
        kind(j.decide(&params(&ws, "bad id!", "retire"), T0)),
        ErrorKind::Invalid
    );
    let mut missing = params(&ws, "x4", "retire");
    missing.id = Some(99);
    assert_eq!(kind(j.decide(&missing, T0)), ErrorKind::NotFound);
    let mut elsewhere = params("nope", "x5", "retire");
    elsewhere.id = Some(1);
    assert_eq!(kind(j.decide(&elsewhere, T0)), ErrorKind::NotFound);
    let mut replace = params(&ws, "x6", "replace");
    replace.id = Some(1);
    assert_eq!(
        kind(j.decide(&replace, T0)),
        ErrorKind::Invalid,
        "needs a value"
    );
}

/// What a person can type or choose wrong has a code, so that the window says it in their language
/// (docs/extension.md section 6.13).
#[test]
fn a_refusal_a_person_can_meet_has_a_code() {
    let (mut rig, ws) = setup();
    let j = &mut rig.journal;
    let mut p = params(&ws, "k1", "create");
    p.value = Some("v".into());
    assert_eq!(code(j.decide(&p, T0)), "journal.refused.needsKeyAndValue");
    p.key = Some("k".repeat(201));
    assert_eq!(code(j.decide(&p, T0)), "journal.refused.keyTooLong");
    p.key = Some("k".into());
    p.value = Some("v".repeat(8001));
    assert_eq!(code(j.decide(&p, T0)), "journal.refused.valueTooLong");
    p.value = Some("v".into());
    p.rationale = Some("r".repeat(8001));
    assert_eq!(code(j.decide(&p, T0)), "journal.refused.rationaleTooLong");
    p.rationale = None;
    p.workspace = "nope".into();
    assert_eq!(code(j.decide(&p, T0)), "journal.refused.unknownWorkspace");
    p.workspace.clone_from(&ws);
    let made = j.decide(&p, T0).unwrap();

    let on = |change: &str, action: &str, id: i64, value: &str| {
        let mut p = params(&ws, change, action);
        p.id = Some(id);
        p.value = Some(value.to_owned());
        p
    };
    for (change, action, id, value, expected) in [
        ("k2", "replace", made.id, " ", "needsValue"),
        ("k3", "retire", 99, "", "unknownDecision"),
        ("k4", "confirm", made.id, "", "notAssumption"),
    ] {
        assert_eq!(
            code(j.decide(&on(change, action, id, value), T0)),
            format!("journal.refused.{expected}")
        );
    }
    j.decide(&on("k5", "retire", made.id, ""), T0).unwrap();
    for (change, action) in [("k6", "confirm"), ("k7", "replace"), ("k8", "retire")] {
        assert_eq!(
            code(j.decide(&on(change, action, made.id, "v"), T0)),
            "journal.refused.notCurrent",
            "{action}"
        );
    }
    // Only a program sends these.
    assert_eq!(code(j.decide(&params(&ws, "k9", "dance"), T0)), "");
    assert_eq!(code(j.decide(&params(&ws, "bad id!", "retire"), T0)), "");
}

#[test]
fn a_repeated_change_returns_the_stored_result_and_a_different_one_conflicts() {
    let (mut rig, ws) = setup();
    let j = &mut rig.journal;
    let mut p = params(&ws, "once", "create");
    p.key = Some("k".into());
    p.value = Some("v".into());
    let first = j.decide(&p, T0).unwrap();
    let seq = j.status(None).unwrap().seq;
    // Repeating it, later, applies nothing and returns the same record.
    assert_eq!(j.decide(&p, T0 + 99).unwrap(), first);
    assert_eq!(j.status(None).unwrap().seq, seq);
    assert_eq!(j.decisions(&ws).unwrap().len(), 1);
    // The stored result stays what it was even after the record changed.
    let mut retire = params(&ws, "retire-1", "retire");
    retire.id = Some(first.id);
    j.decide(&retire, T0 + 1).unwrap();
    assert_eq!(j.decide(&p, T0 + 2).unwrap().status, "decided");
    assert_eq!(j.decide(&retire, T0 + 3).unwrap().status, "retired");
    // Same ID, other content.
    let mut other = p.clone();
    other.value = Some("w".into());
    assert_eq!(kind(j.decide(&other, T0 + 4)), ErrorKind::Conflict);
    let mut elsewhere = retire.clone();
    elsewhere.action = "confirm".into();
    assert_eq!(kind(j.decide(&elsewhere, T0 + 4)), ErrorKind::Conflict);
}

fn titles(j: &Journal, ws: &str, now: i64) -> Vec<(String, String)> {
    j.sessions(ws, 10, None, None, now)
        .unwrap()
        .into_iter()
        .filter(|e| e.actor == "person")
        .map(|e| (e.title, e.state.to_owned()))
        .collect()
}

#[test]
fn a_person_episode_of_decisions_is_titled_your_decisions_until_it_has_an_edit() {
    let (mut rig, ws) = setup();
    let root = rig.main.to_str().unwrap().to_owned();
    let j = &mut rig.journal;
    let mut p = params(&ws, "d-1", "create");
    p.key = Some("storage".into());
    p.value = Some("SQLite".into());
    let first = j.decide(&p, T0).unwrap();
    assert_eq!(
        titles(j, &ws, T0 + 1),
        [("Your decisions".to_owned(), "idle".to_owned())]
    );
    // The decision event is in that episode, and a second decision joins it.
    let mut r = params(&ws, "d-2", "replace");
    r.id = Some(first.id);
    r.value = Some("Postgres".into());
    j.decide(&r, T0 + 10).unwrap();
    let eps = j.sessions(&ws, 10, None, None, T0 + 11).unwrap();
    assert_eq!(eps.len(), 1, "one person episode");
    let view = j.episode(&ws, eps[0].id, T0 + 11).unwrap();
    assert_eq!(
        view.events.iter().filter(|e| e.kind == "decision").count(),
        2
    );
    assert_eq!(view.episode.counts.edits, 0);
    assert_eq!(view.episode.title, "Your decisions");

    // The first save joins it and renames it.
    assert_eq!(
        j.record_vscode(&root, "src/a.txt", "one\n", T0 + 20)
            .unwrap(),
        1
    );
    let eps = j.sessions(&ws, 10, None, None, T0 + 21).unwrap();
    assert_eq!(eps.len(), 1);
    assert_eq!(
        (eps[0].title.as_str(), eps[0].counts.edits),
        ("Your edits", 1)
    );
    // A decision made after an edit leaves the title alone.
    let mut again = params(&ws, "d-3", "create");
    again.key = Some("cache".into());
    again.value = Some("none".into());
    j.decide(&again, T0 + 30).unwrap();
    assert_eq!(
        titles(j, &ws, T0 + 31),
        [("Your edits".to_owned(), "idle".to_owned())]
    );
}

#[test]
fn a_person_episode_that_starts_with_an_edit_is_titled_your_edits() {
    let (mut rig, ws) = setup();
    let root = rig.main.to_str().unwrap().to_owned();
    let j = &mut rig.journal;
    j.record_vscode(&root, "src/a.txt", "one\n", T0).unwrap();
    assert_eq!(
        titles(j, &ws, T0 + 1),
        [("Your edits".to_owned(), "idle".to_owned())]
    );
    // After 30 minutes without a save a decision starts a new episode of its own.
    let mut p = params(&ws, "e-1", "create");
    p.key = Some("k".into());
    p.value = Some("v".into());
    let later = T0 + 31 * 60 * 1000;
    j.decide(&p, later).unwrap();
    let mut names: Vec<String> = titles(j, &ws, later + 1).into_iter().map(|t| t.0).collect();
    names.sort();
    assert_eq!(names, ["Your decisions", "Your edits"]);
}
