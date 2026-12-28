//! Tests of journal.ingest (docs/extension.md section 21.1): O5, O6. Synthetic data only.
use super::support::*;
use lemonade_host::{
    journal::{Journal, Shared, call_method_from},
    rpc::Host,
    transport::Service,
};
use serde_json::{Value, json};
use std::{fs, path::Path};

/// A journal in memory for the checkout of `rig`.
fn shared_of(root: &Path) -> Shared {
    Shared::with_journal(root, Journal::memory().unwrap())
}

fn ingest(shared: &Shared, params: Value) -> Result<Value, String> {
    call_method_from(shared, "journal.ingest", &params, T0 + 1_000, false)
        .map_err(|e| format!("{}: {}", e.kind.as_str(), e.message))
}

fn params(rig: &Rig, change: &str, session: &str, events: Value) -> Value {
    json!({
        "workspace": rig.main, "tool": "my-agent", "session": session, "events": events,
        "change": change,
    })
}

fn count(shared: &Shared, sql: &str) -> i64 {
    shared
        .with(|j| Ok(j.db_for_tests().query_row(sql, [], |r| r.get(0)).unwrap()))
        .unwrap()
}

fn workspace_of(shared: &Shared) -> String {
    shared.with(|j| Ok(j.workspaces()?[0].id.clone())).unwrap()
}

/// `(kind, provenance, kindBy, text)` of every stored step, oldest first.
fn steps(shared: &Shared) -> Vec<(String, String, String, String)> {
    shared
        .with(|j| {
            let mut stmt = j
                .db_for_tests()
                .prepare("SELECT kind, provenance, kind_by, text FROM steps ORDER BY id")
                .unwrap();
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .unwrap();
            Ok(rows.map(Result::unwrap).collect())
        })
        .unwrap()
}

fn since(shared: &Shared, workspace: &str) -> Value {
    call_method_from(
        shared,
        "journal.since",
        &json!({"workspace": workspace, "after": 0, "limit": 500}),
        T0 + 5_000,
        false,
    )
    .unwrap()
}

#[test]
fn o5_each_kind_is_stored_as_an_event_of_an_other_session() {
    let rig = Rig::new();
    fs::write(rig.main.join("src/a.txt"), "one\ntwo\nthree\n").unwrap();
    let shared = shared_of(&rig.main);
    let result = ingest(
        &shared,
        params(
            &rig,
            "c-1",
            "s1",
            json!([
                {"kind": "prompt", "summary": "Add the three lines", "at": T0},
                {"kind": "message", "summary": "I will add them now.", "at": T0 + 1},
                {"kind": "command", "summary": "npm test", "at": T0 + 2,
                 "detail": {"exitCode": 1, "output": "1 failed"}},
                {"kind": "tool", "summary": "Looked up the style guide", "at": T0 + 3,
                 "detail": {"name": "lookup", "input": {"q": "style"}}},
                {"kind": "step", "summary": "Plan: add three lines to a.txt", "at": T0 + 4,
                 "detail": {"stepKind": "plan"}},
                {"kind": "edit", "summary": "", "at": T0 + 5, "files": ["src/a.txt"]}
            ]),
        ),
    )
    .unwrap();
    assert_eq!(result["stored"], 6);
    let session = result["session"].as_i64().unwrap();
    assert!(result["episode"].as_i64().is_some());

    let workspace = workspace_of(&shared);
    let page = since(&shared, &workspace);
    let record = page["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == session)
        .unwrap()
        .clone();
    assert_eq!(record["actor"], "other");
    // Section 3.1: the tool of an other session is its label, the column `sessions.tool`.
    assert_eq!(record["tool"], "my-agent");
    assert_eq!(
        count(
            &shared,
            &format!("SELECT COUNT(*) FROM sessions WHERE id={session} AND tool='my-agent'")
        ),
        1
    );
    assert_eq!(record["agentSession"], "s1");
    assert_eq!(record["origin"], "ingest");
    assert_eq!(record["title"], "Add the three lines");
    assert_eq!(record["counts"]["prompts"], 1);
    assert_eq!(record["counts"]["edits"], 1);
    assert_eq!(record["counts"]["commands"], 1);
    assert_eq!(record["counts"]["failures"], 1);

    let kinds: Vec<&str> = page["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["prompt", "message", "command", "tool", "edit"]);
    for event in page["events"].as_array().unwrap() {
        assert_eq!(event["actor"], "other");
        assert!(event["summary"].as_str().unwrap().chars().count() <= 140);
    }
    // One prompt, one episode, and the other events joined it.
    assert_eq!(page["episodes"].as_array().unwrap().len(), 1);
    let episode = page["episodes"][0]["id"].as_i64().unwrap();
    assert!(
        page["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["episode"] == episode)
    );
    // The step is a claim, with the kind its sender named; the failed check beside it is a fact
    // (section 9.4: "`<check> failed (exit N)` (checks)").
    assert_eq!(
        steps(&shared),
        [
            (
                "plan".to_owned(),
                "claim".to_owned(),
                "agent".to_owned(),
                "Plan: add three lines to a.txt".to_owned()
            ),
            (
                "verify".to_owned(),
                "fact".to_owned(),
                "lemon".to_owned(),
                "npm test failed (exit 1)".to_owned()
            )
        ]
    );

    // The edit captured the file's content as a version with confidence exact.
    let edit = page["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "edit")
        .unwrap();
    assert_eq!(edit["confidence"]["level"], "exact");
    assert_eq!(edit["files"], json!(["src/a.txt"]));
    assert_eq!(edit["detail"]["added"], 3);
    let version = edit["detail"]["version"].as_i64().unwrap();
    let shown = call_method_from(
        &shared,
        "journal.version",
        &json!({"workspace": workspace, "id": version}),
        T0,
        false,
    )
    .unwrap();
    assert_eq!(shown["text"], "one\ntwo\nthree\n");
    // Blame names the ingested edit for each line.
    let blame = call_method_from(
        &shared,
        "journal.blame",
        &json!({"workspace": workspace, "tree": "", "path": "src/a.txt", "text": "one\ntwo\nthree\n"}),
        T0,
        false,
    )
    .unwrap();
    assert_eq!(blame["known"], true);
    assert_eq!(blame["ranges"][0]["event"], edit["id"]);
}

#[test]
fn o5_a_later_edit_changes_only_its_lines_and_an_unchanged_file_stores_no_version() {
    let rig = Rig::new();
    let file = rig.main.join("src/a.txt");
    fs::write(&file, "one\ntwo\n").unwrap();
    let shared = shared_of(&rig.main);
    let edit = |change: &str, at: i64| {
        params(
            &rig,
            change,
            "s1",
            json!([{"kind": "edit", "summary": "", "at": at, "files": [file]}]),
        )
    };
    ingest(&shared, edit("e-1", T0)).unwrap();
    fs::write(&file, "one\nTWO\nthree\n").unwrap();
    ingest(&shared, edit("e-2", T0 + 10)).unwrap();
    // The same content again is a tool event, not a version.
    ingest(&shared, edit("e-3", T0 + 20)).unwrap();
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM versions"), 2);
    assert_eq!(
        count(&shared, "SELECT COUNT(*) FROM events WHERE kind='edit'"),
        2
    );
    assert_eq!(
        count(&shared, "SELECT COUNT(*) FROM events WHERE kind='tool'"),
        1
    );
    // A session that never had a prompt has one episode, and the session counted two edits.
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM episodes"), 1);
    assert_eq!(count(&shared, "SELECT edits FROM sessions"), 2);
    assert_eq!(
        count(
            &shared,
            "SELECT COUNT(*) FROM events WHERE kind='edit' AND confidence LIKE '%exact%'"
        ),
        2
    );
    // The file is gone: its next version is empty.
    fs::remove_file(&file).unwrap();
    ingest(&shared, edit("e-4", T0 + 30)).unwrap();
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM versions"), 3);
}

#[test]
fn o5_the_same_change_twice_is_one_result_and_other_content_is_a_conflict() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let first = params(
        &rig,
        "same-change",
        "s1",
        json!([{"kind": "message", "summary": "Hello", "at": T0}]),
    );
    let one = ingest(&shared, first.clone()).unwrap();
    let events = count(&shared, "SELECT COUNT(*) FROM events");
    let two = ingest(&shared, first).unwrap();
    assert_eq!(one, two);
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM events"), events);
    let other = params(
        &rig,
        "same-change",
        "s1",
        json!([{"kind": "message", "summary": "Another", "at": T0}]),
    );
    let refused = ingest(&shared, other).unwrap_err();
    assert!(refused.starts_with("conflict:"), "{refused}");
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM events"), events);
}

#[test]
fn o5_one_session_per_tool_and_session_and_one_episode_per_prompt() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let call = |change: &str, tool: &str, session: &str, kind: &str, text: &str, at: i64| {
        let mut p = params(
            &rig,
            change,
            session,
            json!([{"kind": kind, "summary": text, "at": at}]),
        );
        p["tool"] = json!(tool);
        ingest(&shared, p).unwrap()
    };
    let a = call("c1", "tool-a", "s1", "message", "no prompt yet", T0);
    let a2 = call("c2", "tool-a", "s1", "prompt", "first instruction", T0 + 10);
    let a3 = call(
        "c3",
        "tool-a",
        "s1",
        "prompt",
        "second instruction",
        T0 + 20,
    );
    let b = call("c4", "tool-b", "s1", "message", "other tool", T0 + 30);
    let c = call("c5", "tool-a", "s2", "message", "other session", T0 + 40);
    assert_eq!(a["session"], a2["session"]);
    assert_eq!(a["session"], a3["session"]);
    assert_ne!(a["session"], b["session"]);
    assert_ne!(a["session"], c["session"]);
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM sessions"), 3);
    // The events before the first prompt are in the session's own episode, then one per prompt.
    let session = a["session"].as_i64().unwrap();
    assert_eq!(
        count(
            &shared,
            &format!("SELECT COUNT(*) FROM episodes WHERE session={session}")
        ),
        3
    );
    assert_eq!(
        count(
            &shared,
            &format!(
                "SELECT COUNT(*) FROM episodes WHERE session={session} AND instruction IS NOT NULL"
            )
        ),
        2
    );
    assert_ne!(a2["episode"], a3["episode"]);
    // Sessions of the same tool in two workspaces are two sessions.
    let other = Rig::new();
    let mut p = params(
        &other,
        "c6",
        "s1",
        json!([{"kind": "message", "summary": "elsewhere", "at": T0}]),
    );
    p["tool"] = json!("tool-a");
    let elsewhere = ingest(&shared, p).unwrap();
    assert_ne!(elsewhere["session"], a["session"]);
}

#[test]
fn o5_a_call_is_refused_before_it_stores_anything() {
    let rig = Rig::new();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("x.txt"), "x\n").unwrap();
    let shared = shared_of(&rig.main);
    let good = || json!({"kind": "message", "summary": "ok", "at": T0});
    let sentence = |p: Value| ingest(&shared, p).unwrap_err();
    let many: Vec<Value> = (0..101).map(|_| good()).collect();
    for (what, p, expected) in [
        (
            "no event",
            params(&rig, "r1", "s", json!([])),
            "invalid: A call carries 1 to 100 events.",
        ),
        (
            "101 events",
            params(&rig, "r2", "s", json!(many)),
            "invalid: A call carries 1 to 100 events.",
        ),
        (
            "unknown kind",
            params(&rig, "r3", "s", json!([{"kind": "read", "summary": "x"}])),
            "invalid: The kind of an event is not valid.",
        ),
        (
            "no summary",
            params(
                &rig,
                "r4",
                "s",
                json!([{"kind": "message", "summary": " "}]),
            ),
            "invalid: An event needs a summary.",
        ),
        (
            "edit without files",
            params(&rig, "r5", "s", json!([{"kind": "edit"}])),
            "invalid: An edit names its files.",
        ),
        (
            "a file outside the workspace",
            params(
                &rig,
                "r6",
                "s",
                json!([good(), {"kind": "edit", "files": [outside.path().join("x.txt")]}]),
            ),
            "invalid: A file of an edit is outside the workspace.",
        ),
        (
            "a file that climbs out",
            params(
                &rig,
                "r7",
                "s",
                json!([{"kind": "edit", "files": ["../x.txt"]}]),
            ),
            "invalid: A file of an edit is outside the workspace.",
        ),
        (
            "a file that never existed",
            params(
                &rig,
                "r8",
                "s",
                json!([good(), {"kind": "edit", "files": ["src/none.txt"]}]),
            ),
            "not_found: A file of an edit does not exist.",
        ),
        (
            "a usage event of another tool",
            params(
                &rig,
                "r9",
                "s",
                json!([{"kind": "usage", "detail": {"line": {"type": "result"}}}]),
            ),
            "invalid: A usage event belongs to a Cursor stream alone.",
        ),
        (
            "a bad change",
            params(&rig, "bad change!", "s", json!([good()])),
            "invalid: The change ID is not valid.",
        ),
        (
            "a relative workspace",
            {
                let mut p = params(&rig, "r10", "s", json!([good()]));
                p["workspace"] = json!("relative/dir");
                p
            },
            "invalid: The workspace is not an absolute folder path.",
        ),
        (
            "a workspace that does not exist",
            {
                let mut p = params(&rig, "r11", "s", json!([good()]));
                p["workspace"] = json!(rig.main.join("missing"));
                p
            },
            "not_found: The workspace folder does not exist.",
        ),
    ] {
        assert_eq!(sentence(p), expected, "{what}");
    }
    let unknown = ingest(
        &shared,
        json!({"workspace": rig.main, "tool": "t", "session": "s", "events": [good()],
               "change": "r12", "extra": 1}),
    )
    .unwrap_err();
    assert!(
        unknown.starts_with("invalid: The parameters are not valid"),
        "{unknown}"
    );
    // Nothing was stored, not even the message that came before a refused edit.
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM events"), 0);
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM sessions"), 0);
}

#[test]
fn o5_a_step_without_a_named_kind_is_classified_by_its_words() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let texts = [
        ("The root cause is a missing import", "cause"),
        ("I think the cache is stale", "hypothesis"),
        ("I'll use the stable API instead", "decision"),
        ("All tests pass now", "verify"),
        ("The shell command was declined", "blocked"),
        ("Next I will open the file", "next"),
        ("Reading the module", "progress"),
    ];
    for (index, (text, _)) in texts.iter().enumerate() {
        ingest(
            &shared,
            params(
                &rig,
                &format!("k-{index}"),
                "s1",
                json!([{"kind": "step", "summary": text, "at": T0 + index as i64}]),
            ),
        )
        .unwrap();
    }
    let stored = steps(&shared);
    assert_eq!(stored.len(), texts.len());
    for ((kind, provenance, by, text), (expected, expected_kind)) in stored.into_iter().zip(texts) {
        assert_eq!(text, expected);
        assert_eq!(kind, expected_kind, "{text}");
        assert_eq!(by, "lemon");
        assert_eq!(provenance, "claim");
    }
}

#[test]
fn o5_a_cursor_stream_result_lands_in_the_cursor_session_once() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    // The Cursor session of the conversation exists already: its hooks reported it.
    shared
        .with(|j| {
            j.ingest_document(
                &lemonade_host::journal::SpoolDoc {
                    v: 1,
                    source: "cursor".to_owned(),
                    phase: "post".to_owned(),
                    at: T0,
                    cwd: rig.main.to_string_lossy().into_owned(),
                    pid: 1,
                    payload: json!({"hook_event_name": "beforeSubmitPrompt", "conversation_id": "conv-1",
                                    "prompt": "Add a helper", "cwd": rig.main}),
                    files: vec![],
                },
                None,
            )
            .map_err(|_| lemonade_host::api::fail(lemonade_host::api::ErrorKind::Internal, "x"))
        })
        .unwrap();
    let hooked = count(&shared, "SELECT id FROM sessions WHERE actor='cursor'");
    let line = json!({"type": "result", "subtype": "success", "session_id": "conv-1",
                      "request_id": "r1", "duration_ms": 1200,
                      "usage": {"inputTokens": 1200, "outputTokens": 310, "cacheReadTokens": 4000,
                                "cacheWriteTokens": 90, "reasoningTokens": 12}});
    let stream = |change: &str| {
        let mut p = params(
            &rig,
            change,
            "conv-1",
            json!([{"kind": "usage", "summary": "", "at": T0 + 100, "detail": {"line": line}}]),
        );
        p["tool"] = json!("cursor");
        p
    };
    let first = ingest(&shared, stream("u-1")).unwrap();
    assert_eq!(first["session"], hooked);
    assert_eq!(first["stored"], 1);
    // The same result piped again, under another change ID, counts nothing.
    let again = ingest(&shared, stream("u-2")).unwrap();
    assert_eq!(again["stored"], 0);
    assert_eq!(count(&shared, "SELECT COUNT(*) FROM sessions"), 1);
    let workspace = workspace_of(&shared);
    let shown = lemonade_host::usage::call_method(
        &shared,
        "usage.show",
        &json!({"workspace": workspace, "session": hooked}),
        T0 + 200,
    )
    .unwrap();
    let usage = &shown["usage"];
    assert_eq!(usage["input"], 1200);
    assert_eq!(usage["output"], 310);
    assert_eq!(usage["cacheRead"], 4000);
    assert_eq!(usage["cacheWrite"], 90);
    assert_eq!(usage["reasoning"], 12);
    assert_eq!(usage["reported"], true);
    assert_eq!(usage["billing"], "subscription");
}

#[test]
fn o5_a_cursor_stream_for_an_unknown_conversation_creates_a_cursor_session() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let mut p = params(
        &rig,
        "u-1",
        "conv-new",
        json!([{"kind": "usage", "at": T0, "detail": {"line": {
            "type": "result", "session_id": "conv-new", "request_id": "r",
            "usage": {"inputTokens": 5, "outputTokens": 6}}}}]),
    );
    p["tool"] = json!("cursor");
    let result = ingest(&shared, p).unwrap();
    assert_eq!(result["stored"], 1);
    assert_eq!(
        count(
            &shared,
            "SELECT COUNT(*) FROM sessions WHERE actor='cursor' AND agent_session='conv-new'"
        ),
        1
    );
    // Its usage is all that is known: the whole ID names it until a hook tells the instruction.
    assert_eq!(titles(&shared), ["Cursor conv-new"]);
    // The native hook channel is the one that joins, as for every Cursor session.
    assert_eq!(
        count(
            &shared,
            "SELECT COUNT(*) FROM session_channels WHERE channel='hook'"
        ),
        1
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn o6_journal_ingest_from_a_remote_connection_is_unsupported() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let (stop, _stopping) = tokio::sync::watch::channel(false);
    let host = std::sync::Arc::new(Host::open(root.path(), stop).unwrap());
    let main = rig.main.clone();
    tokio::task::spawn_blocking(move || {
        let call = |remote: bool| {
            let frame = json!({"jsonrpc": "2.0", "protocol": 1, "id": "t1",
                               "method": "journal.ingest", "params": {
                "workspace": main, "tool": "t", "session": "s", "change": "o6",
                "events": [{"kind": "message", "summary": "hi", "at": T0}]}});
            let reply = host.request(frame.to_string().as_bytes(), remote);
            serde_json::from_slice::<Value>(&reply).unwrap()
        };
        let remote = call(true);
        assert_eq!(remote["error"]["data"]["kind"], "unsupported");
        assert_eq!(
            remote["error"]["message"],
            "journal.ingest is not available on this connection."
        );
        // Nothing was stored by the refused call; the same call on the local connection works.
        let status = |remote: bool| {
            let frame = json!({"jsonrpc": "2.0", "protocol": 1, "id": "t2",
                               "method": "journal.status", "params": {}});
            let reply = host.request(frame.to_string().as_bytes(), remote);
            serde_json::from_slice::<Value>(&reply).unwrap()["result"]["seq"].clone()
        };
        assert_eq!(status(false), 0);
        let local = call(false);
        assert_eq!(local["result"]["stored"], 1, "{local}");
        assert_ne!(status(false), 0);
    })
    .await
    .unwrap();
}

#[test]
fn o5_a_note_is_an_assumption_of_the_session_once() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let note = |change: &str, value: &str| {
        params(
            &rig,
            change,
            "s1",
            json!([{"kind": "note", "summary": "", "at": T0,
                    "detail": {"key": "port", "value": value, "why": "the default",
                               "paths": ["src/a.txt"]}}]),
        )
    };
    assert_eq!(ingest(&shared, note("n-1", "8080")).unwrap()["stored"], 1);
    // The same key and value, from another call, stores nothing more.
    assert_eq!(ingest(&shared, note("n-2", "8080")).unwrap()["stored"], 0);
    assert_eq!(ingest(&shared, note("n-3", "9090")).unwrap()["stored"], 1);
    let workspace = workspace_of(&shared);
    let decisions = call_method_from(
        &shared,
        "journal.decisions",
        &json!({"workspace": workspace}),
        T0,
        false,
    )
    .unwrap();
    let list = decisions["decisions"].as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0]["status"], "assumption");
    assert_eq!(list[0]["actor"], "other");
    assert_eq!(list[0]["rationale"], "the default");
    assert_eq!(list[0]["paths"], json!(["src/a.txt"]));
    assert_eq!(
        count(&shared, "SELECT COUNT(*) FROM events WHERE kind='decision'"),
        2
    );
    let refused = ingest(
        &shared,
        params(
            &rig,
            "n-4",
            "s1",
            json!([{"kind": "note", "detail": {"key": "k"}}]),
        ),
    )
    .unwrap_err();
    assert_eq!(refused, "invalid: A note needs a key and a value.");
}

#[test]
fn o5_the_files_of_an_event_are_shown_relative_to_the_tree() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    // A file outside the tree, by an absolute path on every system: beside the checkout in the
    // rig's temporary folder (`/elsewhere/b.txt` has no drive, so Windows would join it to one).
    let outside = canon(rig.dir.path()).join("elsewhere").join("b.txt");
    fs::create_dir_all(outside.parent().unwrap()).unwrap();
    fs::write(&outside, "b\n").unwrap();
    ingest(
        &shared,
        params(
            &rig,
            "f-1",
            "s1",
            json!([{"kind": "message", "summary": "read two files", "at": T0,
                    "files": [rig.main.join("src/a.txt"), outside]}]),
        ),
    )
    .unwrap();
    let files: String = shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row("SELECT files FROM events WHERE kind='message'", [], |r| {
                    r.get(0)
                })
                .unwrap())
        })
        .unwrap();
    let files: Vec<String> = serde_json::from_str(&files).unwrap();
    assert_eq!(files[0], "src/a.txt");
    // Outside the tree the path stays absolute; compared as paths, whatever the separators.
    assert_eq!(Path::new(&files[1]), outside);
}

/// The session of a call that stored one command `npm test` with this detail, and its steps.
fn command_with(detail: Value) -> (Value, Vec<(String, String, String, String)>) {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let mut event = json!({"kind": "command", "summary": "npm test", "at": T0});
    if !detail.is_null() {
        event["detail"] = detail;
    }
    ingest(&shared, params(&rig, "c-1", "s1", json!([event]))).unwrap();
    let page = since(&shared, &workspace_of(&shared));
    let mut session = page["sessions"][0].clone();
    session["event"] = page["events"][0].clone();
    (session, steps(&shared))
}

#[test]
fn b27_a_command_whose_result_nobody_told_is_no_pass() {
    for detail in [
        Value::Null,
        json!({}),
        json!({"output": "not ok 1 - adds\n# fail 1"}),
        json!({"exitCode": null, "failed": null, "durationMs": 1200}),
    ] {
        let (session, steps) = command_with(detail.clone());
        assert_eq!(session["verification"]["state"], "none", "{detail}");
        assert_eq!(session["verification"]["checks"], json!([]), "{detail}");
        assert_eq!(session["counts"]["failures"], 0, "{detail}");
        let stored = &session["event"]["detail"];
        assert_eq!(stored["check"], true, "it is a check that ran: {detail}");
        assert_eq!(stored["exitCode"], Value::Null, "{detail}");
        assert_eq!(stored["failed"], false, "{detail}");
        let said: Vec<&str> = steps.iter().map(|s| s.3.as_str()).collect();
        assert_eq!(said, ["npm test ran, its result was not told"], "{detail}");
        assert_eq!(
            (steps[0].0.as_str(), steps[0].1.as_str()),
            ("verify", "fact")
        );
    }
}

/// What the caller did tell counts, with or without a code. One that says both is failed when
/// either says so.
#[test]
fn b27_a_result_that_was_told_is_the_result() {
    for (detail, state, exit) in [
        (json!({"exitCode": 0}), "passed", json!(0)),
        (json!({"failed": false}), "passed", json!(0)),
        (json!({"exitCode": 0, "failed": false}), "passed", json!(0)),
        (json!({"exitCode": 1}), "failed", json!(1)),
        (json!({"failed": true}), "failed", Value::Null),
        (json!({"exitCode": 0, "failed": true}), "failed", json!(0)),
        (json!({"exitCode": 2, "failed": false}), "failed", json!(2)),
    ] {
        let (session, steps) = command_with(detail.clone());
        assert_eq!(session["verification"]["state"], state, "{detail}");
        let failed = state == "failed";
        assert_eq!(session["event"]["detail"]["failed"], failed, "{detail}");
        assert_eq!(session["event"]["detail"]["exitCode"], exit, "{detail}");
        assert_eq!(session["counts"]["failures"], i64::from(failed), "{detail}");
        assert_eq!(
            steps[0].3.contains("passed"),
            !failed,
            "{detail}: {steps:?}"
        );
    }
}

/// The refusal of a call that carries a good message and then one event of `kind` with `detail`.
fn refused(kind: &str, detail: &Value) -> lemonade_host::api::ApiError {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    fs::write(rig.main.join("a.txt"), "a\n").unwrap();
    let events = json!([
        {"kind": "message", "summary": "ok", "at": T0},
        {"kind": kind, "summary": "it", "at": T0, "detail": detail, "files": ["a.txt"]},
    ]);
    let call = params(&rig, "k-1", "s1", events);
    let refusal = call_method_from(&shared, "journal.ingest", &call, T0, false)
        .expect_err(&format!("{kind} {detail}"));
    for table in ["events", "sessions", "episodes", "commands", "versions"] {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        assert_eq!(count(&shared, &sql), 0, "{table} after {kind} {detail}");
    }
    refusal
}

#[test]
fn b27_a_detail_key_lemon_does_not_read_is_refused_before_anything_is_stored() {
    let command = "command, exitCode, failed, output, durationMs";
    for (kind, detail, key, keys) in [
        (
            "command",
            json!({"exit": 1, "output": "1 failing"}),
            "exit",
            command,
        ),
        ("command", json!({"exit_code": 1}), "exit_code", command),
        (
            "command",
            json!({"exitCode": 0, "ExitCode": 1}),
            "ExitCode",
            command,
        ),
        ("command", json!({"text": null}), "text", command),
        ("message", json!({"body": "x"}), "body", "text, phase"),
        ("prompt", json!({"phase": "final"}), "phase", "text"),
        ("tool", json!({"args": {}}), "args", "name, input, failed"),
        ("step", json!({"kind": "plan"}), "kind", "stepKind"),
    ] {
        let refusal = refused(kind, &detail);
        assert_eq!(refusal.kind.as_str(), "invalid");
        let said = refusal.coded.expect("a coded refusal");
        assert_eq!(said.code, "journal.refused.detailKey", "{kind} {detail}");
        assert_eq!(said.args, json!({"kind": kind, "key": key, "keys": keys}));
        assert_eq!(said.text, refusal.message);
        assert_eq!(
            refusal.message,
            format!(
                "LEMON does not read \"{key}\" in the detail of a {kind} event. It reads: {keys}."
            )
        );
    }
    let refusal = refused("edit", &json!({"path": "a.txt"}));
    let said = refusal.coded.expect("a coded refusal");
    assert_eq!(said.code, "journal.refused.detailNoKeys");
    assert_eq!(
        refusal.message,
        "LEMON does not read \"path\" in the detail of an edit event. It reads no key there."
    );
}

#[test]
fn b27_a_detail_value_of_another_type_is_refused_with_its_key_and_type() {
    const WHOLE: &str = "a whole number";
    const TIME: &str = "a whole number of milliseconds, 0 or more";
    const FLAG: &str = "true or false";
    for (kind, detail, key, wants) in [
        ("command", json!({"exitCode": "1"}), "exitCode", WHOLE),
        ("command", json!({"exitCode": 1.5}), "exitCode", WHOLE),
        ("command", json!({"exitCode": true}), "exitCode", WHOLE),
        ("command", json!({"failed": 1}), "failed", FLAG),
        ("command", json!({"failed": "true"}), "failed", FLAG),
        ("command", json!({"durationMs": -1}), "durationMs", TIME),
        ("command", json!({"durationMs": 12.5}), "durationMs", TIME),
        ("command", json!({"output": ["x"]}), "output", "text"),
        ("command", json!({"command": 3}), "command", "text"),
        ("message", json!({"text": {}}), "text", "text"),
        (
            "message",
            json!({"phase": "last"}),
            "phase",
            "\"final\" or \"commentary\"",
        ),
        ("prompt", json!({"text": 1}), "text", "text"),
        ("tool", json!({"name": 1}), "name", "text"),
        ("tool", json!({"failed": "no"}), "failed", FLAG),
        ("step", json!({"stepKind": 1}), "stepKind", "text"),
    ] {
        let refusal = refused(kind, &detail);
        assert_eq!(refusal.kind.as_str(), "invalid");
        assert_eq!(
            refusal.message,
            format!("In the detail of a {kind} event, \"{key}\" must be {wants}.")
        );
        let said = refusal.coded.expect("a coded refusal");
        assert_eq!(said.args, json!({"kind": kind, "key": key}), "{detail}");
        assert!(said.code.starts_with("journal.refused.detail"), "{detail}");
    }
    // A key without a value is a key that was not told.
    let (session, _) = command_with(json!({"command": null, "exitCode": 0, "output": null}));
    assert_eq!(session["verification"]["state"], "passed");
}

/// The titles of the sessions, oldest first.
fn titles(shared: &Shared) -> Vec<String> {
    shared
        .with(|j| {
            let mut stmt = j
                .db_for_tests()
                .prepare("SELECT title FROM sessions ORDER BY id")
                .unwrap();
            let rows = stmt.query_map([], |r| r.get(0)).unwrap();
            Ok(rows.map(Result::unwrap).collect())
        })
        .unwrap()
}

/// Sessions of one tool on two days begin with the same letters and often with the same work: the
/// first 8 letters of their ids say nothing.
#[test]
fn o5_a_session_without_a_title_is_named_by_its_tool_and_what_it_did_first() {
    let rig = Rig::new();
    fs::write(rig.main.join("src/a.txt"), "one\ntwo\nthree\n").unwrap();
    let shared = shared_of(&rig.main);
    let log = |session: &str, events: Value| {
        let change = format!("c-{session}");
        ingest(&shared, params(&rig, &change, session, events)).unwrap();
    };
    log(
        "cli-2026-12-21",
        json!([{"kind": "command", "summary": "npm test"}, {"kind": "message", "summary": "Done"}]),
    );
    log(
        "cli-2026-12-22",
        json!([{"kind": "command", "summary": "npm test"}]),
    );
    log(
        "cli-2026-12-23",
        json!([{"kind": "command", "summary": "npm test"}]),
    );
    log(
        "cli-2026-12-24",
        json!([{"kind": "edit", "summary": "", "files": ["src/a.txt"]}]),
    );
    log(
        "cli-2026-12-25",
        json!([{"kind": "note", "summary": "", "detail": {"key": "port", "value": "8080"}}]),
    );
    let long = "word ".repeat(40);
    log("nightly-1", json!([{"kind": "message", "summary": long}]));
    log("nightly-2", json!([{"kind": "message", "summary": long}]));
    // A prompt is a title of its own, also when it comes after other work.
    log(
        "nightly-3",
        json!([{"kind": "message", "summary": "Hello"}, {"kind": "prompt", "summary": "Add a helper"}]),
    );
    let got = titles(&shared);
    assert_eq!(
        got[..5],
        [
            "my-agent: npm test",
            "my-agent: npm test (cli-2026-12-22)",
            "my-agent: npm test (cli-2026-12-23)",
            "my-agent: Edited src/a.txt",
            "my-agent: Noted assumption: port = 8080",
        ]
    );
    // A name the tool chose stays whole, and the work behind it is cut.
    for (title, name) in [(&got[5], "nightly-1"), (&got[6], "nightly-2")] {
        let begins = format!("my-agent {name}: word word");
        assert!(title.starts_with(&begins), "{title}");
        assert!(title.ends_with('…') && title.chars().count() <= 80);
    }
    assert_eq!(got[7], "Add a helper");
    // The session keeps its name when it does more.
    ingest(
        &shared,
        params(
            &rig,
            "c-more",
            "cli-2026-12-21",
            json!([{"kind": "message", "summary": "More"}]),
        ),
    )
    .unwrap();
    assert_eq!(titles(&shared)[0], "my-agent: npm test");
}

/// `lemonade log --tool budget-bot --session nightly-1`: the person gave the session its name, and reads
/// it whole. A UUID says nothing: its beginning tells two sessions apart, or, where two begin alike
/// (a version 7 of the same minute), the whole of it does.
#[test]
fn o5_the_title_keeps_the_name_a_tool_chose_for_its_session_and_shortens_a_uuid() {
    let rig = Rig::new();
    let shared = shared_of(&rig.main);
    let log = |tool: &str, session: &str, summary: &str| {
        let events = json!([{"kind": "command", "summary": summary}]);
        let mut params = params(&rig, &format!("c-{session}"), session, events);
        params["tool"] = json!(tool);
        ingest(&shared, params).unwrap();
    };
    let uuids = [
        "0199f3a1-7c2e-7d41-9a10-6f2b8c1d0e01",
        "0199f3a1-7c2e-7d41-9a10-6f2b8c1d0e02",
        "0199f3a1-7c2e-7d41-9a10-6f2b8c1d0e03",
    ];
    log("budget-bot", "nightly-1", "npm test");
    log(
        "budget-bot",
        "nightly-expense-import-of-the-week",
        "npm test",
    );
    for uuid in uuids {
        log("budget-bot", uuid, "npm test");
    }
    let whole = format!("budget-bot: npm test ({})", uuids[2]);
    assert_eq!(
        titles(&shared),
        [
            "budget-bot nightly-1: npm test",
            "budget-bot nightly-expense-import-of-the-week: npm test",
            "budget-bot: npm test",
            "budget-bot: npm test (0199f3a1)",
            whole.as_str(),
        ]
    );
    // A Cursor conversation known by its usage alone.
    for conversation in [uuids[0], uuids[1], "conv-new"] {
        let line = json!({"type": "result", "session_id": conversation, "request_id":
            format!("r-{conversation}"), "usage": {"inputTokens": 5, "outputTokens": 6}});
        let event = json!({"kind": "usage", "at": T0, "detail": {"line": line}});
        let change = format!("u-{conversation}");
        let mut params = params(&rig, &change, conversation, json!([event]));
        params["tool"] = json!("cursor");
        ingest(&shared, params).unwrap();
    }
    let whole = format!("Cursor {}", uuids[1]);
    assert_eq!(
        titles(&shared)[5..],
        ["Cursor 0199f3a1", whole.as_str(), "Cursor conv-new"]
    );
}
