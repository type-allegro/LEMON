//! What `DOING` says while an agent works (docs/extension.md section 6.4): the command that runs
//! and the text that is being written, for both agents, through the real host.
use super::support::*;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const SECOND: Duration = Duration::from_secs(1);

fn started(client: &mut Client, workspace: &str, tool: &str) -> i64 {
    client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go on", "change": format!("w-{tool}")}),
    )["session"]
        .as_i64()
        .unwrap()
}

/// The record of the session's `DOING` line and the `seq` it was read at.
fn now(client: &mut Client, session: i64) -> (Value, i64) {
    let shown = client.show(session)["session"].clone();
    (shown["now"].clone(), shown["seq"].as_i64().unwrap())
}

/// Every record until the turn ends, each once.
fn records(client: &mut Client, session: i64) -> Vec<Value> {
    let mut seen: Vec<Value> = Vec::new();
    let until = Instant::now() + 30 * SECOND;
    loop {
        let (record, _) = now(client, session);
        if seen.last() != Some(&record) {
            seen.push(record.clone());
        }
        if record["activity"] == "idle" {
            return seen;
        }
        assert!(Instant::now() < until, "{seen:?}");
        std::thread::sleep(Duration::from_millis(40));
    }
}

fn stored(rig: &Rig, session: i64) -> Option<String> {
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(5 * SECOND).unwrap();
    db.query_row("SELECT now FROM sessions WHERE id=?1", [session], |r| {
        r.get(0)
    })
    .unwrap()
}

#[test]
fn the_text_being_written_and_the_running_command_are_named() {
    for tool in ["claude-code", "codex"] {
        let mut rig = Rig::new();
        rig.scenario(
            if tool == "codex" { "codex" } else { "claude" },
            json!([
                {"expect": "user"},
                {"writing": ["I read ", "the file ", "first."], "ms": 900},
                {"run": "sleep 3"},
                {"result": "Done."}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let session = started(&mut client, &workspace, tool);
        let seen = records(&mut client, session);
        let written: Vec<&str> = seen
            .iter()
            .filter(|r| r["activity"] == "writing")
            .map(|r| r["text"]["args"]["text"].as_str().unwrap())
            // The stand-in's final message is written too, before it is complete.
            .filter(|text| *text != "Done.")
            .collect();
        assert_eq!(
            written,
            ["I read ", "I read the file ", "I read the file first."],
            "{tool}: {seen:?}"
        );
        for record in seen.iter().filter(|r| r["activity"] == "writing") {
            assert_eq!(record["text"]["code"], "now.writing", "{tool}");
            // The agent's words are its claim.
            assert_eq!(record["provenance"], "claim", "{tool}");
        }
        let running: Vec<&Value> = seen.iter().filter(|r| r["activity"] == "command").collect();
        assert!(!running.is_empty(), "{tool}: {seen:?}");
        for record in &running {
            assert_eq!(record["command"], "sleep 3", "{tool}");
            assert_eq!(record["provenance"], "fact", "{tool}");
            assert_eq!(record["since"], running[0]["since"], "{tool}");
        }
        // The seconds go on without a new event: the window counts from `since`.
        let last = running.last().unwrap()["text"]["args"]["seconds"].as_i64();
        assert!(last >= Some(2), "{tool}: {running:?}");
        // The text was shown and never kept: one event, that of the complete message.
        assert_eq!(stored(&rig, session), None, "{tool}");
        let messages: Vec<Value> = client
            .events(&workspace)
            .into_iter()
            .filter(|e| e["kind"] == "message" && e["detail"]["phase"] == "commentary")
            .collect();
        assert_eq!(messages.len(), 1, "{tool}: {messages:?}");
        assert_eq!(
            messages[0]["detail"]["text"], "I read the file first.",
            "{tool}"
        );
    }
}

/// Sixty pieces in three seconds are at most four updates a second, and the last one is shown
/// although nothing follows it.
#[test]
fn a_fast_writer_is_shown_at_most_four_times_a_second() {
    let mut rig = Rig::new();
    let mut steps = vec![json!({"expect": "user"})];
    for n in 0..60 {
        steps.push(json!({"emit": format!(
            r#"{{"type":"stream_event","event":{{"type":"content_block_delta","index":1,"delta":{{"type":"text_delta","text":"w{n} "}}}},"session_id":"{{{{session}}}}","parent_tool_use_id":null}}"#
        )}));
        steps.push(json!({"sleep": 50}));
    }
    steps.extend([json!({"sleep": 3000}), json!({"result": "Done."})]);
    rig.scenario("claude", Value::Array(steps));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    let begun = wait_for(10 * SECOND, "the first piece", || {
        let (record, seq) = now(&mut client, session);
        (record["activity"] == "writing").then(|| (Instant::now(), seq))
    });
    let (ended, last) = wait_for(20 * SECOND, "the last piece", || {
        let (record, seq) = now(&mut client, session);
        let text = record["text"]["args"]["text"].as_str().unwrap_or("");
        text.ends_with("w59 ").then(|| (Instant::now(), seq))
    });
    // Nothing else of the session is stored meanwhile, so each new `seq` is one update.
    let updates = last - begun.1;
    let most = (ended - begun.0).as_millis() / 250 + 2;
    assert!(
        updates >= 2 && updates <= i64::try_from(most).unwrap(),
        "{updates} updates, at most {most}"
    );
}

/// A host that is killed while an agent writes leaves no text that nobody writes.
#[test]
fn a_new_host_does_not_say_that_the_agent_still_writes() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"writing": ["Half a sen", "tence"], "ms": 20_000}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    wait_for(10 * SECOND, "the text", || {
        (now(&mut client, session).0["activity"] == "writing").then_some(())
    });
    assert!(stored(&rig, session).is_some());
    drop(client);
    rig.kill_host();
    let mut client = rig.serve();
    assert_eq!(now(&mut client, session).0["activity"], "ended");
    assert_eq!(stored(&rig, session), None);
}

/// Claude Code writes an assistant line of its own after a resume and for an API error, under the
/// model `<synthetic>`: neither is a reply, and the error is said as one.
#[test]
fn a_line_claude_code_writes_itself_is_no_reply_and_no_model() {
    let own = |text: &str, more: &str| {
        format!(
            r#"{{"type":"assistant","message":{{"id":"msg_own","model":"<synthetic>","role":"assistant","content":[{{"type":"text","text":"{text}"}}],"usage":{{"input_tokens":0,"output_tokens":0}}}},"parent_tool_use_id":null,"session_id":"{{{{session}}}}"{more}}}"#
        )
    };
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"emit": own("No response requested.", "")},
            {"emit": own("API Error: 529 Overloaded", r#","error":"server_error""#)},
            {"sleep": 1500},
            {"text": "Trying again."},
            {"result": "Done."},
            {"expect": "user"},
            {"result": "Done again."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    let notice = wait_for(10 * SECOND, "the error", || {
        let process = client.show(session)["session"]["process"].clone();
        (!process["notice"].is_null()).then_some(process)
    });
    assert_eq!(notice["notice"]["code"], "session.error.reported");
    assert_eq!(
        notice["notice"]["text"],
        "Claude Code reported an error: API Error: 529 Overloaded"
    );
    assert_eq!(notice["error"], Value::Null, "the session goes on");
    client.wait_state(session, "idle", 10 * SECOND);
    let shown = client.show(session)["session"].clone();
    assert_ne!(shown["model"], "<synthetic>", "{shown}");
    assert_ne!(shown["process"]["model"], "<synthetic>", "{shown}");
    let said: Vec<String> = client
        .events(&workspace)
        .iter()
        .filter(|e| matches!(e["kind"].as_str(), Some("message" | "model")))
        .map(|e| e["summary"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(
        said.iter()
            .all(|s| !s.contains("synthetic") && !s.contains("No response") && !s.contains("529")),
        "{said:?}"
    );
    // The next turn begins without the error of the last one.
    client.ok(
        "session.send",
        json!({"session": session, "text": "Go on", "change": "w-again"}),
    );
    wait_for(10 * SECOND, "the next turn", || {
        client.show(session)["session"]["process"]["notice"]
            .is_null()
            .then_some(())
    });
}

/// The codes of the session's facts, as the timeline lists them.
fn facts(client: &mut Client, workspace: &str, session: i64) -> Vec<String> {
    let page = client.ok(
        "journal.since",
        json!({"workspace": workspace, "after": 0, "limit": 500}),
    );
    page["steps"]
        .as_array()
        .unwrap_or_else(|| panic!("no steps: {page}"))
        .iter()
        .filter(|s| s["session"] == json!(session) && s["provenance"] == "fact")
        .map(|s| s["textCode"]["code"].as_str().unwrap_or("").to_owned())
        .collect()
}

#[test]
fn a_turn_the_person_stopped_says_so_in_the_timeline() {
    for tool in ["claude-code", "codex"] {
        let mut rig = Rig::new();
        rig.scenario(
            if tool == "codex" { "codex" } else { "claude" },
            json!([{"expect": "user"}, {"run": "sleep 30"}, {"expect": "user"}, {"result": "Done."}]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let session = started(&mut client, &workspace, tool);
        wait_for(10 * SECOND, "the command", || {
            (now(&mut client, session).0["activity"] == "command").then_some(())
        });
        client.ok(
            "session.interrupt",
            json!({"session": session, "change": "w-stop"}),
        );
        client.wait_state(session, "idle", 10 * SECOND);
        let seen = facts(&mut client, &workspace, session);
        assert!(
            seen.iter().any(|code| code == "steps.fact.turnStopped"),
            "{tool}: {seen:?}"
        );
        // The session goes on, and its next turn ends without such a row.
        client.ok(
            "session.send",
            json!({"session": session, "text": "Go on", "change": "w-next"}),
        );
        wait_for(10 * SECOND, "the next turn", || {
            let shown = client.show(session);
            (shown["session"]["now"]["text"]["code"] == "now.done").then_some(())
        });
        let again = facts(&mut client, &workspace, session);
        let rows = again
            .iter()
            .filter(|code| *code == "steps.fact.turnStopped")
            .count();
        assert_eq!(rows, 1, "{tool}: {again:?}");
        assert!(
            !again.iter().any(|code| code == "steps.fact.stopped"),
            "{tool}: {again:?}"
        );
    }
}

/// Codex ends a turn as interrupted by itself after `cancel`, and also when nobody asked.
const CODEX_INTERRUPTED: &str = r#"{"method":"turn/completed","params":{"threadId":"{{thread}}","turn":{"id":"{{turn}}","items":[],"itemsView":"notLoaded","status":"interrupted","error":null}}}"#;

/// An error ends a turn of each agent: a limit is reached.
const CLAUDE_FAILED: &str = r#"{"type":"result","subtype":"success","is_error":true,"num_turns":1,"result":"You have reached your limit.\nTry again at 3 pm.","session_id":"{{session}}"}"#;
const CODEX_FAILED: &str = r#"{"method":"turn/completed","params":{"threadId":"{{thread}}","turn":{"id":"{{turn}}","items":[],"itemsView":"notLoaded","status":"failed","error":{"message":"You have reached your limit.\nTry again at 3 pm.","codexErrorInfo":"usageLimitExceeded","additionalDetails":null}}}}"#;

/// Its process goes on, and the header and the events say why until the next turn begins.
#[test]
fn a_turn_that_an_error_ended_is_not_finished_and_says_why() {
    for (tool, name, label, failed) in [
        ("claude-code", "claude", "Claude Code", CLAUDE_FAILED),
        ("codex", "codex", "Codex", CODEX_FAILED),
    ] {
        let mut rig = Rig::new();
        rig.scenario(
            name,
            json!([
                {"expect": "user"},
                {"emit": failed},
                {"expect": "user"},
                {"result": "Done."}
            ]),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let session = started(&mut client, &workspace, tool);
        client.wait_state(session, "idle", 15 * SECOND);
        let shown = client.show(session);
        let states = |shown: &Value| -> Vec<Value> {
            let all = shown["episodes"].as_array().unwrap();
            all.iter().map(|one| one["state"].clone()).collect()
        };
        assert_eq!(states(&shown), ["interrupted"], "{tool}");
        assert_eq!(
            shown["session"]["process"]["notice"]["text"],
            format!("{label} reported an error: You have reached your limit."),
            "{tool}"
        );
        let stops = |client: &mut Client| {
            let all = client.events(&workspace);
            all.into_iter()
                .filter(|event| event["summary"] == "Agent stopped: You have reached your limit.")
                .count()
        };
        assert_eq!(stops(&mut client), 1, "{tool}");

        client.ok(
            "session.send",
            json!({"session": session, "text": "Go on", "change": "w-again"}),
        );
        let shown = wait_for(15 * SECOND, "the end of the next turn", || {
            let shown = client.show(session);
            (states(&shown).len() == 2 && shown["session"]["state"] == "idle").then_some(shown)
        });
        let mut all = states(&shown);
        all.sort_by_key(ToString::to_string);
        assert_eq!(all, ["done", "interrupted"], "{tool}");
        assert_eq!(shown["session"]["process"]["notice"], Value::Null, "{tool}");
        assert_eq!(stops(&mut client), 1, "{tool}");
    }
}

#[test]
fn deny_and_stop_says_that_the_turn_was_stopped_and_a_turn_the_agent_ended_does_not() {
    for (tool, asks) in [("claude-code", true), ("codex", true), ("codex", false)] {
        let mut rig = Rig::new();
        let mut steps = vec![json!({"expect": "user"})];
        if asks {
            steps.extend([
                json!({"approve": {"tool": "Bash"}}),
                json!({"run": "echo hi"}),
            ]);
        }
        if tool == "codex" {
            steps.push(json!({"emit": CODEX_INTERRUPTED}));
        }
        steps.push(json!({"sleep": 30_000}));
        rig.scenario(
            if tool == "codex" { "codex" } else { "claude" },
            Value::Array(steps),
        );
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let session = started(&mut client, &workspace, tool);
        if asks {
            let approval = wait_for(15 * SECOND, "the approval", || {
                let list = client.ok("approval.list", json!({"state": "pending"}));
                list["approvals"][0]["id"].as_str().map(str::to_owned)
            });
            client.ok(
                "approval.decide",
                json!({"approval": approval, "decision": "denyStop", "change": "w-deny"}),
            );
        }
        client.wait_state(session, "idle", 10 * SECOND);
        let rows = facts(&mut client, &workspace, session)
            .iter()
            .filter(|code| *code == "steps.fact.turnStopped")
            .count();
        assert_eq!(rows, usize::from(asks), "{tool}, asked: {asks}");
    }
}

/// The lines of one message that asks for an edit and then for a check, as the stream prints them.
fn edit_and_check(rig: &Rig) -> [Value; 2] {
    let used = |call: &str, name: &str, input: Value| {
        json!({"emit": json!({"type": "assistant", "parent_tool_use_id": null, "message": {
            "id": "msg_both", "role": "assistant", "model": "claude-sonnet-5-6",
            "content": [{"type": "tool_use", "id": call, "name": name, "input": input}]}})
        .to_string()})
    };
    let path = rig.repo.join("rate.js");
    std::fs::write(&path, "export const rate = 2;\n").unwrap();
    [
        used(
            "toolu_edit",
            "Write",
            json!({"file_path": path, "content": "export const rate = 2;\n"}),
        ),
        used("toolu_check", "Bash", json!({"command": "node --test"})),
    ]
}

/// Claude Code prints every call of a message before it runs the first: `DOING` names the check
/// once the edit before it is done, and the check verifies that edit (section 3.3).
#[test]
fn a_check_of_the_same_message_is_named_once_the_edit_is_done() {
    let mut rig = Rig::new();
    let [edit, check] = edit_and_check(&rig);
    let done = |call: &str| {
        json!({"emit": json!({"type": "user", "parent_tool_use_id": null, "message": {
            "role": "user", "content": [
                {"type": "tool_result", "tool_use_id": call, "content": "ok"}]}})
        .to_string()})
    };
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"}, edit, check, {"sleep": 700},
            done("toolu_edit"), {"sleep": 5000},
            done("toolu_check"), {"sleep": 300}, {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    let seen = records(&mut client, session);
    let running: Vec<&Value> = seen.iter().filter(|r| r["activity"] == "command").collect();
    assert!(!running.is_empty(), "{seen:?}");
    let events = client.events(&workspace);
    let of = |kind: &str| {
        events
            .iter()
            .find(|e| e["kind"] == kind)
            .unwrap_or_else(|| panic!("no {kind}: {events:?}"))
    };
    let (edit, check) = (of("edit"), of("command"));
    assert!(edit["id"].as_i64() < check["id"].as_i64(), "{events:?}");
    assert!(edit["at"].as_i64() <= check["at"].as_i64(), "{events:?}");
    // It runs since the edit was done, not since the message asked for it.
    assert_eq!(running[0]["since"], check["at"]);
    let shown = client.show(session);
    assert_eq!(shown["session"]["verification"]["state"], "passed");
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(5 * SECOND).unwrap();
    let unverified: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM steps WHERE text LIKE '%Not verified%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(unverified, 0);
}

/// A process that ends while the edit waits leaves the command that never ran in the record.
#[test]
fn a_process_that_ends_loses_no_command_that_waited_for_an_edit() {
    let mut rig = Rig::new();
    let [edit, check] = edit_and_check(&rig);
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, edit, check, {"sleep": 500}, {"exit": 1}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    client.wait_state(session, "failed", 30 * SECOND);
    let commands: Vec<Value> = client
        .events(&workspace)
        .into_iter()
        .filter(|e| e["kind"] == "command")
        .collect();
    assert_eq!(commands.len(), 1, "{commands:?}");
    assert_eq!(commands[0]["detail"]["command"], "node --test");
}

/// What the stream of Claude Code 2.1.355 said of a sub-agent in the background: the turn that
/// started it, the turn Claude Code started itself when the result came, and both `result` lines
/// (docs/extension.md section 9.2).
const BACKGROUND: &str =
    include_str!("../journal/fixtures/claude-code-2.1.355-background-stream.jsonl");

/// Before: the interim reply was the final message with a `done` step, and the session said `Done:
/// The Explore agent is still running …` while the sub-agent worked.
#[test]
fn a_turn_that_ends_while_a_sub_agent_works_in_the_background_is_not_done() {
    let lines: Vec<Value> = BACKGROUND
        .lines()
        .map(|line| json!({"emit": line.replace("32c625d5-0b7b-4c93-95cc-59051a4e1d30", "{{session}}")}))
        .collect();
    let said = |n: usize| -> String {
        let line: Value = serde_json::from_str(BACKGROUND.lines().nth(n).unwrap()).unwrap();
        line["result"].as_str().unwrap().to_owned()
    };
    let (interim, answer) = (said(14), said(15));
    // `claude -p` printed both results at the very end. A session that goes on may print the first
    // one when its turn ends.
    for at_once in [false, true] {
        let mut steps = vec![json!({"expect": "user"})];
        steps.extend_from_slice(&lines[1..=7]);
        if at_once {
            steps.push(lines[14].clone());
        }
        steps.push(json!({"sleep": 2500}));
        steps.extend_from_slice(&lines[8..=13]);
        if !at_once {
            steps.push(lines[14].clone());
        }
        steps.extend([lines[15].clone(), json!({"sleep": 30_000})]);
        let mut rig = Rig::new();
        rig.scenario("claude", Value::Array(steps));
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let session = started(&mut client, &workspace, "claude-code");
        let mut codes: Vec<String> = Vec::new();
        wait_for(20 * SECOND, "the answer", || {
            // One answer says both: between two of them the turn can end.
            let shown = client.show(session);
            let text = shown["session"]["now"]["text"].clone();
            let code = text["code"].as_str().unwrap_or("").to_owned();
            if codes.last() != Some(&code) {
                codes.push(code.clone());
            }
            if code == "now.background" {
                // A code Run takes an agent as finished once no episode of it runs.
                assert_eq!(shown["session"]["process"]["state"], "idle");
                assert_eq!(shown["episodes"][0]["state"], "running");
            }
            assert_ne!(text["args"]["text"], json!(interim), "{at_once}: {codes:?}");
            (code == "now.done" && text["args"]["text"] == json!(answer)).then_some(())
        });
        assert_eq!(
            codes.iter().any(|code| code == "now.background"),
            at_once,
            "{codes:?}"
        );
        let events = client.events(&workspace);
        let told: Vec<(&str, &str)> = events
            .iter()
            .filter(|e| e["kind"] == "message" && e["detail"]["subagent"].is_null())
            .map(|e| {
                (
                    e["detail"]["text"].as_str().unwrap(),
                    e["detail"]["phase"].as_str().unwrap_or("?"),
                )
            })
            .collect();
        assert_eq!(
            told,
            [(interim.as_str(), "commentary"), (answer.as_str(), "final")],
            "{at_once}"
        );
        assert_eq!(events.iter().filter(|e| e["kind"] == "prompt").count(), 1);
        // Its row says that it finished once its notification came, not when it was started.
        let rows: Vec<&str> = events
            .iter()
            .filter(|e| e["kind"] == "subagent")
            .map(|e| e["summary"].as_str().unwrap())
            .collect();
        assert_eq!(
            rows,
            [
                "Started a subagent: Find requires in src/index.js",
                "Finished a subagent: Find requires in src/index.js"
            ],
            "{at_once}"
        );
        let page = client.ok(
            "journal.since",
            json!({"workspace": workspace, "after": 0, "limit": 500}),
        );
        let done: Vec<&Value> = page["steps"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["kind"] == "done")
            .collect();
        assert_eq!(done.len(), 1, "{at_once}: {done:?}");
    }
}
