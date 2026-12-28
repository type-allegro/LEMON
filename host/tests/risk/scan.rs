//! K4 to K6 of docs/extension.md section 16.4, and the properties of the call the journal makes in
//! every transaction.
use crate::support::*;
use lemonade_host::risk::{self, Call};
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    fs,
    time::{Duration, Instant},
};

fn files(n: usize, folder: &str) -> Vec<(String, String)> {
    (0..n)
        .map(|i| (format!("{folder}/f{i}.txt"), format!("file {i}\n")))
        .collect()
}

fn started() -> Repo {
    let mut all = files(30, "gen");
    all.extend(files(5, "keep"));
    let mut r = Repo::new(&all);
    r.prompt(T0, "Clean up the generated files");
    r
}

#[test]
fn k4_a_command_deleting_25_tracked_files_raises_one_mass_delete_danger_event() {
    let mut r = started();
    for i in 0..25 {
        fs::remove_file(r.root.join(format!("gen/f{i}.txt"))).unwrap();
    }
    let command = "rm gen/f0.txt gen/f1.txt gen/f2.txt";
    r.command(T0 + 100, command);
    // The command alone shows nothing: three files, and the deletions are found by the scan.
    assert!(r.risks().is_empty());
    assert_eq!(r.j.scan_pending_now(T0 + 2000), 25);
    let risks = r.risks();
    assert_eq!(r.signals(), ["mass-delete:danger"]);
    let signal = &risks[0].detail["signal"];
    assert_eq!(signal["text"]["code"], "risk.massDelete");
    assert_eq!(signal["text"]["args"], json!({"count": 25}));
    assert_eq!(signal["text"]["text"], "Deletes 25 files");
    assert_eq!(signal["command"], command);
    let command_event = r
        .events()
        .into_iter()
        .find(|e| e.kind == "command")
        .unwrap();
    assert_eq!(signal["event"], json!(command_event.id));
    assert_eq!(risks[0].episode, command_event.episode);
    assert_eq!(risks[0].session, command_event.session);
    assert_eq!(risks[0].summary, "Deletes 25 files");
    assert_eq!(
        risks[0].summary_code.as_ref().unwrap()["code"],
        "risk.massDelete"
    );
    assert!(signal["id"].as_str().unwrap().starts_with("r-"));
    assert_eq!(r.session_risk(), 1);
    // The session record carries the count.
    let since = r.j.since(&r.ws, 0, 1000, T0 + 100_000).unwrap();
    assert_eq!(since.sessions[0].risk, 1);
    // More work in the same turn finds nothing new.
    r.command(T0 + 3000, "ls");
    r.j.scan_pending_now(T0 + 5000);
    assert_eq!(r.signals(), ["mass-delete:danger"]);
    assert_eq!(r.session_risk(), 1);
}

#[test]
fn k4_nineteen_files_are_not_a_mass_delete_and_twenty_within_one_turn_are() {
    let mut r = started();
    for i in 0..19 {
        fs::remove_file(r.root.join(format!("gen/f{i}.txt"))).unwrap();
    }
    r.command(T0 + 100, "rm gen/f0.txt");
    r.j.scan_pending_now(T0 + 2000);
    assert!(r.risks().is_empty());
    // One more file, deleted by another command of the same turn: the turn has twenty.
    fs::remove_file(r.root.join("gen/f19.txt")).unwrap();
    r.command(T0 + 3000, "rm gen/f19.txt");
    r.j.scan_pending_now(T0 + 5000);
    assert_eq!(r.signals(), ["mass-delete:danger"]);
    let signal = &r.risks()[0].detail["signal"];
    assert_eq!(signal["text"]["args"], json!({"count": 20}));
    // A new instruction is a new turn: 15 deletions do not raise a second signal, 20 do.
    r.prompt(T0 + 10_000, "Now the rest");
    for i in 20..30 {
        fs::remove_file(r.root.join(format!("gen/f{i}.txt"))).unwrap();
    }
    for i in 0..5 {
        fs::remove_file(r.root.join(format!("keep/f{i}.txt"))).unwrap();
    }
    r.command(T0 + 11_000, "rm -r keep");
    r.j.scan_pending_now(T0 + 13_000);
    assert_eq!(r.signals(), ["mass-delete:danger"]);
    // Five more tracked files deleted in the second turn reach 20 and raise a second signal.
    let mut more = files(30, "gen");
    more.extend(files(25, "keep"));
    let mut r2 = Repo::new(&more);
    r2.prompt(T0, "Turn 1");
    for i in 0..20 {
        fs::remove_file(r2.root.join(format!("gen/f{i}.txt"))).unwrap();
    }
    r2.command(T0 + 100, "rm gen/f0.txt");
    r2.j.scan_pending_now(T0 + 2000);
    assert_eq!(r2.signals(), ["mass-delete:danger"]);
    r2.prompt(T0 + 10_000, "Turn 2");
    for i in 0..20 {
        fs::remove_file(r2.root.join(format!("keep/f{i}.txt"))).unwrap();
    }
    r2.command(T0 + 11_000, "rm keep/f0.txt");
    r2.j.scan_pending_now(T0 + 13_000);
    assert_eq!(r2.signals(), ["mass-delete:danger", "mass-delete:danger"]);
}

/// A mass delete whatever the files held, and however many there were.
fn deletes(count: usize, content: impl Fn(usize) -> Vec<u8>) -> Repo {
    let mut r = started();
    fs::create_dir_all(r.root.join("many")).unwrap();
    for i in 0..count {
        fs::write(r.root.join(format!("many/f{i}")), content(i)).unwrap();
    }
    git(&r.root, &["add", "-A"]);
    git(&r.root, &["commit", "-q", "-m", "many"]);
    r.command(T0 + 100, "git commit -m many");
    r.j.scan_pending_now(T0 + 2000);
    assert!(r.risks().is_empty(), "{:?}", r.signals());
    fs::remove_dir_all(r.root.join("many")).unwrap();
    r.command(T0 + 3000, "rm -r many");
    r.j.scan_pending_now(T0 + 5000);
    r
}

fn mass_deletes(r: &Repo) -> Vec<String> {
    r.risks()
        .iter()
        .filter(|e| e.detail["signal"]["kind"] == "mass-delete")
        .map(|e| e.summary.clone())
        .collect()
}

#[test]
fn k4_binary_and_empty_files_and_more_than_a_scan_stores_are_a_mass_delete_too() {
    let binary = |i: usize| vec![0, 159, 146, 150, u8::try_from(i % 251).unwrap()];
    let cases = [
        ("Deletes 25 files", deletes(25, binary)),
        ("Deletes 25 files", deletes(25, |_| Vec::new())),
        (
            "Deletes 700 files",
            deletes(700, |i| format!("line {i}\n").into_bytes()),
        ),
    ];
    for (n, (expected, mut r)) in cases.into_iter().enumerate() {
        assert_eq!(mass_deletes(&r), [expected], "case {n}");
        let versions = |r: &Repo| -> i64 {
            let db = r.j.db_for_tests();
            let sql = "SELECT COUNT(*) FROM versions";
            db.query_row(sql, [], |x| x.get(0)).unwrap()
        };
        let stored = versions(&r);
        // The next command finds the same files gone, and says nothing new of them.
        r.command(T0 + 6000, "ls");
        r.j.scan_pending_now(T0 + 8000);
        assert_eq!(mass_deletes(&r), [expected], "case {n}, again");
        assert_eq!(versions(&r), stored, "case {n}: a deletion is stored once");
    }
}

#[test]
fn k6_a_pre_tool_hook_raises_the_risk_before_the_call_runs_and_its_end_adds_none() {
    let mut r = started();
    let payload = |name: &str| {
        json!({"session_id": SESSION, "hook_event_name": name, "cwd": r.root,
               "tool_name": "Bash", "tool_use_id": "toolu_90",
               "tool_input": {"command": "git push --force"},
               "tool_response": {"stdout": "", "stderr": "", "interrupted": false}})
    };
    let pre = r.doc("pre", T0 + 100, payload("PreToolUse"));
    let post = r.doc("post", T0 + 900, payload("PostToolUse"));
    r.j.ingest_document(&pre, None).unwrap();
    let before = r.signals();
    assert_eq!(before, ["network:warn", "force:danger"]);
    assert!(r.events().iter().all(|e| e.kind != "command"));
    r.j.ingest_document(&post, None).unwrap();
    assert_eq!(r.signals(), before);
    assert_eq!(r.session_risk(), 2);
    let command = r.events().into_iter().find(|e| e.kind == "command");
    let id = json!(command.unwrap().id);
    assert!(r.risks().iter().all(|e| e.detail["signal"]["event"] == id));
}

fn force_push() -> Value {
    json!({"command": "git push --force origin main"})
}

#[test]
fn k5_an_approval_request_for_a_force_push_carries_force_and_a_rule_needs_that_risk() {
    let mut r = started();
    r.command(T0 + 100, "ls");
    let session = r.session_id();
    let input = force_push();
    let call = Call {
        id: Some("toolu_01"),
        ..Call::new("Bash", &input)
    };
    let signals = risk::approval_signals(
        r.j.db_for_tests(),
        session,
        "a-0123456789abcdef",
        &call,
        T0 + 200,
    )
    .unwrap();
    let kinds: Vec<String> = signals
        .iter()
        .map(|s| format!("{}:{}", s.kind.as_str(), s.severity.as_str()))
        .collect();
    assert!(kinds.contains(&"force:danger".to_owned()), "{kinds:?}");
    assert!(kinds.contains(&"network:warn".to_owned()), "{kinds:?}");
    assert!(
        signals
            .iter()
            .all(|s| s.approval.as_deref() == Some("a-0123456789abcdef"))
    );
    assert!(
        signals
            .iter()
            .all(|s| s.event.is_none() && s.at == T0 + 200)
    );
    let force = signals.iter().find(|s| s.kind.as_str() == "force").unwrap();
    assert_eq!(force.text.code, "risk.force.push");
    assert_eq!(
        force.command.as_deref(),
        Some("git push --force origin main")
    );
    // Nothing is stored before the request is decided.
    assert!(r.risks().is_empty());
    assert_eq!(r.session_risk(), 0);

    let none: [&str; 0] = [];
    // A matching rule without that risk does not approve it; one made for it does.
    assert!(!risk::rule_allows(&signals, &none, true));
    assert!(!risk::rule_allows(&signals, &["network"], true));
    assert!(risk::rule_allows(&signals, &["force"], true));
    assert!(risk::rule_allows(&signals, &["network", "force"], true));
    // With the setting off any matching rule approves.
    assert!(risk::rule_allows(&signals, &none, false));
    // A request without a signal is the rule's to approve.
    assert!(risk::rule_allows(&[], &none, true));
    // Warn only: every kind must be the rule's. `npm install` reaches the network and changes
    // package.json and package-lock.json.
    let net = json!({"command": "npm install date-fns@4"});
    let call = Call::new("Bash", &net);
    let signals = risk::approval_signals(r.j.db_for_tests(), session, "a-1", &call, T0).unwrap();
    assert_eq!(risk::kinds_of(&signals), ["network", "dependencies"]);
    assert!(!risk::rule_allows(&signals, &none, true));
    assert!(!risk::rule_allows(&signals, &["network"], true));
    assert!(!risk::rule_allows(&signals, &["dependencies"], true));
    assert!(risk::rule_allows(
        &signals,
        &["network", "dependencies"],
        true
    ));
    assert!(risk::rule_allows(&signals, &none, false));
    let safe = json!({"command": "npm test"});
    let call = Call::new("Bash", &safe);
    assert!(
        risk::approval_signals(r.j.db_for_tests(), session, "a-2", &call, T0)
            .unwrap()
            .is_empty()
    );
}

fn plant_approval(r: &Repo, id: &str, call: Option<&str>, signals: &[risk::RiskSignal]) {
    let session = r.session_id();
    let seq: i64 =
        r.j.db_for_tests()
            .query_row("SELECT value FROM meta WHERE key='seq'", [], |x| x.get(0))
            .unwrap();
    r.j.db_for_tests()
        .execute(
            "INSERT INTO approvals(id, workspace, session, episode, tool, kind, tool_name, call,
               title, detail, risk, state, requested, seq)
             VALUES (?1, ?2, ?3, NULL, 'claude-code', 'command', 'Bash', ?4, 'Run it', '{}', ?5,
               'approved', ?6, ?7)",
            params![
                id,
                r.ws,
                session,
                call,
                serde_json::to_string(signals).unwrap(),
                T0,
                seq
            ],
        )
        .unwrap();
}

#[test]
fn k5_a_decided_approval_stores_its_signals_once_as_risk_events() {
    let mut r = started();
    r.command(T0 + 100, "ls");
    let session = r.session_id();
    let input = force_push();
    let call = Call {
        id: Some("toolu_02"),
        ..Call::new("Bash", &input)
    };
    let signals = risk::approval_signals(
        r.j.db_for_tests(),
        session,
        "a-feedfeedfeedfeed",
        &call,
        T0 + 200,
    )
    .unwrap();
    assert_eq!(signals.len(), 2);
    plant_approval(&r, "a-feedfeedfeedfeed", Some("toolu_02"), &signals);
    assert_eq!(
        risk::approval_decided(r.j.db_for_tests(), "a-feedfeedfeedfeed").unwrap(),
        2
    );
    let mut got = r.signals();
    got.sort();
    assert_eq!(got, ["force:danger", "network:warn"]);
    assert!(
        r.risks()
            .iter()
            .all(|e| e.detail["signal"]["approval"] == "a-feedfeedfeedfeed")
    );
    assert_eq!(r.session_risk(), 2);
    // Deciding again stores nothing; the tool then runs and the same call is one signal.
    assert_eq!(
        risk::approval_decided(r.j.db_for_tests(), "a-feedfeedfeedfeed").unwrap(),
        0
    );
    r.command(T0 + 300, "git push --force origin main");
    let command = r
        .events()
        .into_iter()
        .rfind(|e| e.kind == "command")
        .unwrap();
    r.j.db_for_tests()
        .execute(
            "UPDATE events SET call='toolu_02' WHERE id=?1",
            [command.id],
        )
        .unwrap();
    // A later transaction looks at the event again: it is the same call.
    r.command(T0 + 400, "ls");
    assert_eq!(r.risks().len(), 2);
    assert_eq!(r.session_risk(), 2);
}

#[test]
fn k6_the_same_call_reported_by_hook_and_stream_is_one_risk_event() {
    let mut r = started();
    // The hook reports the command; the transcript stream reports it again with the call's ID.
    r.command(T0 + 100, "curl -s https://example.com/data.json");
    let hook = r
        .events()
        .into_iter()
        .rfind(|e| e.kind == "command")
        .unwrap();
    r.j.db_for_tests()
        .execute("UPDATE events SET call='toolu_77' WHERE id=?1", [hook.id])
        .unwrap();
    assert_eq!(r.signals(), ["network:warn"]);
    let db = r.j.db_for_tests();
    let seq: i64 = db
        .query_row(
            "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
            [],
            |x| x.get(0),
        )
        .unwrap();
    db.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         SELECT ?1, ?1, workspace, session, episode, at+5, actor, kind, summary, summary_code,
           files, detail, 'toolu_77', NULL, NULL FROM events WHERE id=?2",
        params![seq, hook.id],
    )
    .unwrap();
    r.command(T0 + 500, "ls");
    // The stream's event has the same call as the first one, and the first one already raised its
    // signal: the second report adds nothing.
    let network: Vec<_> = r
        .risks()
        .into_iter()
        .filter(|e| e.detail["signal"]["kind"] == "network")
        .collect();
    assert_eq!(network.len(), 1);
    // Section 3.3 channel merge: an event updated in place with a higher seq (filling exit code or
    // output from a second channel) still yields one risk event.
    let bumped: i64 =
        r.j.db_for_tests()
            .query_row(
                "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                [],
                |x| x.get(0),
            )
            .unwrap();
    r.j.db_for_tests()
        .execute(
            "UPDATE events SET seq=?1 WHERE id=?2",
            params![bumped, hook.id],
        )
        .unwrap();
    assert_eq!(risk::catch_up(r.j.db_for_tests()).unwrap(), 0);
    assert_eq!(r.signals(), ["network:warn"]);
    // Reported with the call from the start, the signal is stored once; two separate calls of the
    // same command are two signals.
    let mut r = started();
    r.command(T0 + 100, "curl -s https://example.com/data.json");
    r.command(T0 + 110, "curl -s https://example.com/data.json");
    assert_eq!(r.signals().len(), 2);
}

#[test]
fn k6_a_hook_signal_before_the_tool_and_its_event_afterwards_are_one_signal() {
    let mut r = started();
    r.command(T0 + 50, "ls");
    let session = r.session_id();
    let input = json!({"command": "git push --force"});
    // The pre-tool hook (from the input), then the post event of the same call.
    let call = Call {
        id: Some("toolu_88"),
        ..Call::new("Bash", &input)
    };
    assert_eq!(
        risk::before_tool(r.j.db_for_tests(), session, &call, T0 + 100).unwrap(),
        2
    );
    assert_eq!(r.risks().len(), 2);
    assert!(
        r.risks()
            .iter()
            .all(|e| e.detail["signal"]["event"].is_null())
    );
    r.command(T0 + 200, "git push --force");
    let command = r
        .events()
        .into_iter()
        .rfind(|e| e.kind == "command")
        .unwrap();
    // The hook's event has no call ID at this stage of the journal: the signal found before the
    // tool ran learns its event instead of being stored a second time.
    assert_eq!(r.risks().len(), 2, "{:?}", r.signals());
    assert_eq!(r.session_risk(), 2);
    assert!(
        r.risks()
            .iter()
            .all(|e| e.detail["signal"]["event"] == json!(command.id))
    );
    // The same pre-tool call again changes nothing.
    assert_eq!(
        risk::before_tool(r.j.db_for_tests(), session, &call, T0 + 150).unwrap(),
        0
    );
    assert_eq!(r.session_risk(), 2);
}

#[test]
fn every_kind_is_detected_from_the_events_of_a_session() {
    let mut r = started();
    r.command(T0 + 100, "curl https://example.com/x");
    let outside = r.outside.join("out.txt");
    r.tool(
        T0 + 200,
        "Write",
        json!({"file_path": outside, "content": "x"}),
    );
    r.tool(T0 + 300, "Read", json!({"file_path": r.root.join(".env")}));
    r.command(T0 + 400, "git push --force");
    r.tool(
        T0 + 500,
        "WebFetch",
        json!({"url": "https://example.com/docs"}),
    );
    r.command(T0 + 600, "npm test");
    let mut got = r.signals();
    got.sort();
    assert_eq!(
        got,
        [
            "force:danger",
            "network:warn",
            "network:warn",
            "network:warn",
            "outside-write:danger",
            "secret:warn"
        ]
    );
    // Each risk event sits in the episode of the instruction and carries what it found.
    let prompt = r.events().into_iter().find(|e| e.kind == "prompt").unwrap();
    assert!(r.risks().iter().all(|e| e.episode == prompt.episode));
    let secret = r
        .risks()
        .into_iter()
        .find(|e| e.detail["signal"]["kind"] == "secret")
        .unwrap();
    assert_eq!(secret.detail["signal"]["text"]["code"], "risk.secret.read");
    assert_eq!(
        secret.detail["signal"]["text"]["args"],
        json!({"file": ".env"})
    );
    assert_eq!(r.session_risk(), 6);
}

#[test]
fn a_declined_call_and_a_person_raise_nothing_from_events() {
    let mut r = started();
    r.tool(
        T0 + 100,
        "Edit",
        json!({"file_path": "src/a.ts", "old_string": "a", "new_string": "b"}),
    );
    r.command(T0 + 200, "git status");
    assert!(r.risks().is_empty());
    assert_eq!(r.session_risk(), 0);
}

#[test]
fn a_write_that_failed_wrote_nothing_and_raises_no_outside_write() {
    let mut r = started();
    let outside = r.outside.join("x.txt").to_string_lossy().into_owned();
    r.failed_tool(T0 + 100, "Edit", json!({ "file_path": outside }));
    assert!(r.risks().is_empty());
    // The same write that succeeded is a danger.
    r.tool(
        T0 + 200,
        "Write",
        json!({ "file_path": outside, "content": "x" }),
    );
    assert_eq!(r.signals(), ["outside-write:danger"]);
}

#[test]
fn catch_up_writes_nothing_when_no_event_was_stored_since_the_last_call() {
    let mut r = started();
    r.command(T0 + 100, "curl https://example.com");
    let db = r.j.db_for_tests();
    let before = db.total_changes();
    assert_eq!(risk::catch_up(db).unwrap(), 0);
    assert_eq!(risk::catch_up(db).unwrap(), 0);
    assert_eq!(db.total_changes(), before);
    let seq = |db: &rusqlite::Connection| -> i64 {
        db.query_row("SELECT value FROM meta WHERE key='seq'", [], |x| x.get(0))
            .unwrap()
    };
    let at = seq(db);
    risk::catch_up(db).unwrap();
    assert_eq!(seq(db), at);
}

#[test]
fn catch_up_carries_on_after_a_thousand_events_so_nothing_is_skipped() {
    let r = started();
    let db = r.j.db_for_tests();
    let session = r.session_id();
    let episode: Option<i64> = db
        .query_row("SELECT id FROM episodes ORDER BY id LIMIT 1", [], |x| {
            x.get(0)
        })
        .unwrap();
    // Plant 2 500 command events the journal has not looked at: one `curl` each.
    db.execute(
        "UPDATE meta SET value=(SELECT value FROM meta WHERE key='seq') WHERE key='risk_mark'",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('risk_mark', 0)",
        [],
    )
    .unwrap();
    for i in 0..2500 {
        let seq: i64 = db
            .query_row(
                "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                [],
                |x| x.get(0),
            )
            .unwrap();
        db.execute(
            "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
               summary_code, files, detail, call, confidence, step)
             VALUES (?1, ?1, ?2, ?3, ?4, ?5, 'claude-code', 'command', 'Ran curl', NULL, '[]', ?6,
               NULL, NULL, NULL)",
            params![
                seq,
                r.ws,
                session,
                episode,
                T0 + 1000 + i,
                json!({"kind":"command","command":format!("curl https://example.com/{i}"),
                       "exitCode":0,"failed":false,"check":false,"output":"","durationMs":null})
                .to_string()
            ],
        )
        .unwrap();
    }
    let risks = |db: &rusqlite::Connection| -> i64 {
        db.query_row("SELECT COUNT(*) FROM risks", [], |x| x.get(0))
            .unwrap()
    };
    assert_eq!(risk::catch_up(db).unwrap(), 1000);
    assert_eq!(risks(db), 1000);
    assert_eq!(risk::catch_up(db).unwrap(), 1000);
    assert_eq!(risk::catch_up(db).unwrap(), 500);
    assert_eq!(risks(db), 2500);
    assert_eq!(risk::catch_up(db).unwrap(), 0);
    let count: i64 = db
        .query_row("SELECT risk FROM sessions WHERE id=?1", [session], |x| {
            x.get(0)
        })
        .unwrap();
    assert_eq!(count, 2500);
}

/// Ingests `n` events of a session, a hundred at a time, and takes what the detection had of each
/// hundred from the same run: whatever else the machine does slows both alike. Returns how much
/// longer a hundred took with the detection than without its part, in the median, with the two
/// times of that hundred.
fn bulk(n: usize) -> (f64, [Duration; 2]) {
    const BLOCK: usize = 100;
    let mut r = Repo::new(&[("src/a.txt".to_owned(), "a\n".to_owned())]);
    r.prompt(T0, "Work");
    let docs: Vec<_> = (0..n)
        .map(|i| {
            let command = match i % 4 {
                0 => "npm test",
                1 => "ls -la src",
                2 => "git status --short",
                _ => "cat README.md | wc -l",
            };
            let payload = json!({"session_id": SESSION, "hook_event_name": "PostToolUse",
                "cwd": r.root, "tool_name": "Bash", "tool_input": {"command": command},
                "tool_response": {"stdout": "", "stderr": "", "interrupted": false}});
            r.doc("post", T0 + 10 + i as i64, payload)
        })
        .collect();
    let mut hundreds: Vec<(f64, [Duration; 2])> = docs
        .chunks(BLOCK)
        .map(|docs| {
            let (start, detected) = (Instant::now(), risk::catch_up_time());
            for d in docs {
                r.j.ingest_document(d, None).unwrap();
            }
            let with = start.elapsed();
            let without = with - (risk::catch_up_time() - detected);
            (with.as_secs_f64() / without.as_secs_f64(), [with, without])
        })
        .collect();
    hundreds.sort_by(|a, b| a.0.total_cmp(&b.0));
    hundreds[hundreds.len() / 2]
}

#[test]
fn a_bulk_ingest_of_ten_thousand_events_is_not_slowed_by_more_than_ten_percent() {
    let n = 10_000;
    let runs = risk::catch_up_runs();
    let (slower, [with, without]) = bulk(n);
    assert!(
        risk::catch_up_runs() - runs >= n as u64,
        "the detection ran"
    );
    eprintln!(
        "bulk ingest of {n} events, the median hundred: {with:?} with, {without:?} without ({slower:.3})"
    );
    assert!(
        slower <= 1.10,
        "{with:?} with, {without:?} without ({slower:.3})"
    );
}

/// The sentence of each \`dependencies\` risk event, in order.
fn dependency_texts(r: &Repo) -> Vec<String> {
    r.risks()
        .iter()
        .filter(|e| e.detail["signal"]["kind"] == "dependencies")
        .map(|e| {
            e.detail["signal"]["text"]["text"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect()
}

fn manifests() -> Vec<(String, String)> {
    vec![
        (
            "package.json".to_owned(),
            "{\"name\":\"budget\",\"version\":\"1.0.0\"}\n".to_owned(),
        ),
        (
            "package-lock.json".to_owned(),
            "{\"lockfileVersion\":3}\n".to_owned(),
        ),
        (
            "Cargo.toml".to_owned(),
            "[package]\nname = \"budget\"\nversion = \"1.0.0\"\n".to_owned(),
        ),
        ("src/a.ts".to_owned(), "export const a = 1;\n".to_owned()),
    ]
}

#[test]
fn an_npm_install_is_a_network_and_a_dependencies_signal_each_stored_once_for_the_call() {
    let mut r = Repo::new(&manifests());
    r.prompt(T0, "Add date-fns");
    r.command(T0 + 100, "ls");
    let session = r.session_id();
    let input = json!({"command": "npm install date-fns@4"});
    let call = Call {
        id: Some("toolu_dep1"),
        ..Call::new("Bash", &input)
    };
    let signals = risk::approval_signals(
        r.j.db_for_tests(),
        session,
        "a-00000000000000d1",
        &call,
        T0 + 200,
    )
    .unwrap();
    let kinds: Vec<String> = signals
        .iter()
        .map(|s| format!("{}:{}", s.kind.as_str(), s.severity.as_str()))
        .collect();
    assert_eq!(kinds, ["network:warn", "dependencies:warn"]);
    let deps = &signals[1];
    assert_eq!(deps.text.code, "risk.dependencies.two");
    assert_eq!(
        deps.text.args,
        json!({"file": "package.json", "other": "package-lock.json"})
    );
    assert_eq!(deps.text.text, "Changes package.json and package-lock.json");
    assert_eq!(deps.command.as_deref(), Some("npm install date-fns@4"));
    assert_ne!(signals[0].id, deps.id);
    // Nothing is stored before the request is decided; deciding stores both, once each.
    assert!(r.risks().is_empty());
    plant_approval(&r, "a-00000000000000d1", Some("toolu_dep1"), &signals);
    assert_eq!(
        risk::approval_decided(r.j.db_for_tests(), "a-00000000000000d1").unwrap(),
        2
    );
    let mut got = r.signals();
    got.sort();
    assert_eq!(got, ["dependencies:warn", "network:warn"]);
    assert_eq!(r.session_risk(), 2);
    // The command runs: npm writes both files, the hook reports the command and the scan of
    // section 4.8 finds the two changed files. None of it is a new signal.
    fs::write(
        r.root.join("package.json"),
        "{\"name\":\"budget\",\"version\":\"1.0.0\",\"dependencies\":{\"date-fns\":\"^4.0.0\"}}\n",
    )
    .unwrap();
    fs::write(
        r.root.join("package-lock.json"),
        "{\"lockfileVersion\":3,\"packages\":{\"node_modules/date-fns\":{}}}\n",
    )
    .unwrap();
    r.command(T0 + 300, "npm install date-fns@4");
    let command = r
        .events()
        .into_iter()
        .rfind(|e| e.kind == "command")
        .unwrap();
    assert_eq!(r.risks().len(), 2, "{:?}", r.signals());
    assert_eq!(r.j.scan_pending_now(T0 + 2000), 2);
    let edits: Vec<_> = r
        .events()
        .into_iter()
        .filter(|e| e.kind == "edit" && e.detail["via"] == json!(command.id))
        .collect();
    assert_eq!(edits.len(), 2, "the scan credits both files to the command");
    let mut got = r.signals();
    got.sort();
    assert_eq!(got, ["dependencies:warn", "network:warn"]);
    assert_eq!(
        dependency_texts(&r),
        ["Changes package.json and package-lock.json"]
    );
    assert_eq!(r.session_risk(), 2);
    // Every signal learned the command it was found for.
    assert!(
        r.risks()
            .iter()
            .all(|e| e.detail["signal"]["event"] == json!(command.id)),
        "{:?}",
        r.risks()
            .iter()
            .map(|e| e.detail["signal"].clone())
            .collect::<Vec<Value>>()
    );
}

#[test]
fn a_manifest_another_command_or_a_tool_changes_raises_one_dependencies_signal_per_call() {
    let mut r = Repo::new(&manifests());
    r.prompt(T0, "Bump the version");
    // A command no rule reads as a package manager: nothing before it runs; the scan finds the two
    // manifests it changed, and they are one signal of that command.
    fs::write(
        r.root.join("package.json"),
        "{\"name\":\"budget\",\"version\":\"1.0.1\"}\n",
    )
    .unwrap();
    fs::write(
        r.root.join("Cargo.toml"),
        "[package]\nname = \"budget\"\nversion = \"1.0.1\"\n",
    )
    .unwrap();
    r.command(T0 + 100, "sed -i s/1.0.0/1.0.1/ package.json Cargo.toml");
    assert!(r.risks().is_empty());
    assert_eq!(r.j.scan_pending_now(T0 + 2000), 2);
    assert_eq!(r.signals(), ["dependencies:warn"]);
    let signal = &r.risks()[0].detail["signal"];
    assert_eq!(signal["text"]["code"], "risk.dependencies.one");
    let file = signal["text"]["args"]["file"].as_str().unwrap();
    assert!(file == "package.json" || file == "Cargo.toml", "{file}");
    assert_eq!(signal["text"]["text"], format!("Changes {file}"));
    assert_eq!(signal["severity"], "warn");
    assert_eq!(r.session_risk(), 1);
    // An agent's edit of a manifest through its tool is a signal; a source file and a failed edit
    // are not; a download is network alone.
    r.tool(
        T0 + 3000,
        "Edit",
        json!({"file_path": r.root.join("Cargo.toml"), "old_string": "1.0.1", "new_string": "1.0.2"}),
    );
    assert_eq!(
        r.signals(),
        ["dependencies:warn", "dependencies:warn"],
        "{:?}",
        dependency_texts(&r)
    );
    assert_eq!(dependency_texts(&r)[1], "Changes Cargo.toml");
    r.tool(
        T0 + 3100,
        "Edit",
        json!({"file_path": r.root.join("src/a.ts"), "old_string": "1", "new_string": "2"}),
    );
    r.failed_tool(
        T0 + 3200,
        "Edit",
        json!({"file_path": r.root.join("package.json")}),
    );
    r.command(T0 + 3300, "curl -s https://registry.npmjs.org/date-fns");
    let mut got = r.signals();
    got.sort();
    assert_eq!(
        got,
        ["dependencies:warn", "dependencies:warn", "network:warn"]
    );
    assert_eq!(r.session_risk(), 3);
}
