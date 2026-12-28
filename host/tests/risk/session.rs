//! K12 of docs/extension.md section 16.4: the risks of a whole session, as `journal.session` gives
//! its signals and every session record its counts.
use crate::support::*;
use lemonade_host::risk::{self, Call};
use rusqlite::params;
use serde_json::{Value, json};

/// The answers of the host, as a client reads them.
struct Read {
    /// `journal.session`: the kinds of the events it holds, its signals and its counts.
    events: Vec<String>,
    signals: Value,
    counts: Value,
    /// The counts of the same session in `journal.sessions` and in `journal.since`.
    listed: Value,
    since: Value,
}

fn read(r: &Repo) -> Read {
    let now = T0 + 1_000_000;
    let id = r.session_id();
    let view = r.j.session(&r.ws, id, None, None, now).unwrap();
    let view = serde_json::to_value(view).unwrap();
    let listed = r.j.sessions(&r.ws, 500, None, None, now).unwrap();
    let listed = serde_json::to_value(listed).unwrap();
    let last = view["session"]["seq"].as_i64().unwrap();
    let since = r.j.since(&r.ws, last - 1, 1000, now).unwrap();
    let since = serde_json::to_value(since).unwrap();
    let own = |list: &Value| {
        let of = |s: &&Value| s["id"] == json!(id);
        list.as_array().unwrap().iter().find(of).unwrap()["risks"].clone()
    };
    Read {
        events: view["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["detail"]["kind"].as_str().unwrap().to_owned())
            .collect(),
        signals: view["signals"].clone(),
        counts: view["session"]["risks"].clone(),
        listed: own(&listed),
        since: own(&since["sessions"]),
    }
}

/// `kind severity count` of each part of the counts.
fn said(counts: &Value) -> Vec<String> {
    let text = |v: &Value| v.as_str().unwrap().to_owned();
    counts
        .as_array()
        .unwrap_or_else(|| panic!("counts, not {counts}"))
        .iter()
        .map(|c| {
            let (kind, severity) = (text(&c["kind"]), text(&c["severity"]));
            format!("{kind} {severity} {}", c["count"])
        })
        .collect()
}

#[test]
fn k12_the_first_event_of_a_long_session_is_a_risk_of_it_in_every_answer() {
    let mut r = Repo::new(&[]);
    r.prompt(T0, "Look at the page");
    r.command(T0 + 10, "curl https://example.invalid/first");
    for i in 0..520 {
        r.command(T0 + 100 + i, "ls");
    }
    let got = read(&r);
    // The page holds the newest events, and the risk is not among them.
    assert_eq!(got.events.len(), 500);
    assert!(!got.events.iter().any(|kind| kind == "risk"));
    let signals = got.signals.as_array().expect("the signals of the session");
    assert_eq!(signals.len(), 1);
    assert_eq!(signals[0]["kind"], "network");
    assert_eq!(signals[0]["command"], "curl https://example.invalid/first");
    assert!(signals[0]["event"].is_i64());
    assert_eq!(
        got.counts,
        json!([{ "kind": "network", "severity": "warn", "count": 1, "text": signals[0]["text"] }])
    );
    assert_eq!(got.listed, got.counts);
    assert_eq!(got.since, got.counts);
}

/// Plants a request of the session in `state` and returns its signals.
fn request(r: &Repo, id: &str, command: &str, state: &str, at: i64) {
    let db = r.j.db_for_tests();
    let session = r.session_id();
    let input = json!({ "command": command });
    let call = format!("toolu_{id}");
    let call = Call {
        id: Some(&call),
        ..Call::new("Bash", &input)
    };
    let signals = risk::approval_signals(db, session, id, &call, at).unwrap();
    assert!(!signals.is_empty());
    db.execute(
        "INSERT INTO approvals(id, workspace, session, episode, tool, kind, tool_name, call,
           title, detail, risk, state, requested, seq)
         VALUES (?1, ?2, ?3, NULL, 'claude-code', 'command', 'Bash', ?4, 'Run it', '{}', ?5, ?6,
           ?7, (SELECT value FROM meta WHERE key='seq'))",
        params![
            id,
            r.ws,
            session,
            call.id,
            serde_json::to_string(&signals).unwrap(),
            state,
            at
        ],
    )
    .unwrap();
}

fn becomes(r: &Repo, id: &str, state: &str) {
    let db = r.j.db_for_tests();
    db.execute(
        "UPDATE approvals SET state=?2 WHERE id=?1",
        params![id, state],
    )
    .unwrap();
    if ["approved", "denied"].contains(&state) {
        risk::approval_decided(db, id).unwrap();
    }
}

#[test]
fn k12_a_request_counts_while_it_waits_and_once_it_is_decided_and_not_when_it_expired() {
    let mut r = Repo::new(&[]);
    r.prompt(T0, "Push it");
    r.command(T0 + 10, "ls");
    assert_eq!(read(&r).counts, json!([]));
    let push = "git push --force origin main";
    request(&r, "a-1", push, "pending", T0 + 100);
    let both = ["network warn 1", "force danger 1"];
    assert_eq!(said(&read(&r).counts), both);
    // Denied, then asked again: the requests for one command are one risk of each kind.
    becomes(&r, "a-1", "denied");
    assert_eq!(said(&read(&r).counts), both);
    request(&r, "a-2", push, "pending", T0 + 200);
    let got = read(&r);
    assert_eq!(said(&got.counts), both);
    assert_eq!(got.listed, got.counts);
    assert_eq!(got.signals.as_array().unwrap().len(), 4);
    // Another command is another risk. Its request ends with no answer: nothing ran.
    request(&r, "a-3", "git fetch origin", "pending", T0 + 300);
    assert_eq!(said(&read(&r).counts), ["network warn 2", "force danger 1"]);
    becomes(&r, "a-3", "expired");
    assert_eq!(said(&read(&r).counts), both);
}

fn seq(r: &Repo) -> i64 {
    r.j.db_for_tests()
        .query_row("SELECT value FROM meta WHERE key='seq'", [], |x| x.get(0))
        .unwrap()
}

/// Stores `count` command events of the session past the check: `ls`, and `last` as the last one.
fn plant(r: &Repo, count: i64, last: &str) {
    let db = r.j.db_for_tests();
    db.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?4)
         INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         SELECT value+i, value+i, ?1, ?2, NULL, ?3+i, 'claude-code', 'command', 'Ran', NULL, '[]',
           json_object('kind', 'command', 'command', CASE WHEN i=?4 THEN ?5 ELSE 'ls' END,
             'exitCode', 0, 'failed', json('false'), 'check', json('false'), 'output', '',
             'durationMs', NULL),
           NULL, NULL, NULL FROM meta, n WHERE key='seq'",
        params![r.ws, r.session_id(), T0 + 20, count, last],
    )
    .unwrap();
    db.execute("UPDATE meta SET value=value+?1 WHERE key='seq'", [count])
        .unwrap();
}

#[test]
fn k12_the_counts_are_unknown_until_every_event_was_looked_at() {
    let mut r = Repo::new(&[]);
    r.prompt(T0, "Go on");
    r.command(T0 + 10, "ls");
    assert_eq!(read(&r).counts, json!([]));
    let db = r.j.db_for_tests();
    // More events in one transaction than the check of section 16.1 takes at a time, as an
    // import can store them.
    plant(&r, 1001, "curl https://example.invalid");
    assert_eq!(risk::catch_up(db).unwrap(), 0);
    let behind = read(&r);
    assert_eq!(behind.counts, Value::Null);
    assert_eq!(behind.listed, Value::Null);
    assert_eq!(risk::catch_up(db).unwrap(), 1);
    assert_eq!(said(&read(&r).counts), ["network warn 1"]);
}

#[test]
fn k12_a_client_that_read_unknown_counts_is_sent_the_record_again_when_they_are_known() {
    let mut r = Repo::new(&[]);
    r.prompt(T0, "Go on");
    r.command(T0 + 10, "curl https://example.invalid/first");
    let db = r.j.db_for_tests();
    let session = r.session_id();
    // The rest of the import raises nothing.
    plant(&r, 1001, "ls");
    risk::catch_up(db).unwrap();
    let behind = read(&r);
    assert_eq!(behind.counts, Value::Null);
    // The signal that is known is there all the same.
    assert_eq!(behind.signals.as_array().unwrap().len(), 1);
    let last = seq(&r);
    assert_eq!(risk::catch_up(db).unwrap(), 0);
    let page = r.j.since(&r.ws, last, 1000, T0 + 99_000).unwrap();
    let page = serde_json::to_value(page).unwrap();
    let sent = page["sessions"].as_array().unwrap();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0]["id"], json!(session));
    assert_eq!(said(&sent[0]["risks"]), ["network warn 1"]);
    // Once is enough: a journal that is up to date writes nothing.
    let last = seq(&r);
    risk::catch_up(db).unwrap();
    assert_eq!(seq(&r), last);
}

#[test]
fn k12_the_counts_are_the_rows_of_the_risk_region() {
    let cases: Value = serde_json::from_str(include_str!("counts.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let signals: Vec<risk::RiskSignal> =
            serde_json::from_value(case["signals"].clone()).unwrap();
        assert_eq!(
            serde_json::to_value(risk::count(&signals)).unwrap(),
            case["counts"],
            "{}",
            case["name"]
        );
    }
}
