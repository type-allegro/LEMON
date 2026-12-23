//! The sentence of a command whose request waits or let nothing through (docs/extension.md section
//! 4.12), for both agents, through the real host: a command is stored when the agent names it, and
//! nothing ran before its request was approved.
use super::support::*;
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);

struct Case {
    tool: &'static str,
    answer: &'static str,
    command: String,
    session: i64,
    approval: String,
}

impl Case {
    fn name(&self) -> String {
        format!("{} {}", self.tool, self.answer)
    }
}

/// The command event of a session: its code, its sentence and its `seq`.
fn said(client: &mut Client, workspace: &str, session: i64) -> Option<(String, String, i64)> {
    let events = client.events(workspace);
    let event = events
        .iter()
        .find(|e| e["session"] == json!(session) && e["kind"] == "command")?;
    Some((
        event["summaryCode"]["code"].as_str()?.to_owned(),
        event["summary"].as_str()?.to_owned(),
        event["seq"].as_i64()?,
    ))
}

#[test]
fn a_command_that_waits_for_its_approval_did_not_run_yet() {
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    // An agent reads its scenario when it starts: the sessions start one by one, then play at once.
    let mut cases = Vec::new();
    for tool in ["claude-code", "codex"] {
        for answer in ["allow", "deny", "denyStop", "stop"] {
            let command = format!("sleep 2 # {answer}");
            rig.scenario(
                if tool == "codex" { "codex" } else { "claude" },
                json!([
                    {"expect": "user"},
                    {"approve": {"tool": "Bash", "input": {"command": command}}},
                    {"run": command},
                    {"result": "Over"}
                ]),
            );
            let session = client.ok(
                "session.start",
                json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go on",
                       "change": format!("asked-{tool}-{answer}")}),
            )["session"]
                .as_i64()
                .unwrap();
            let approval = wait_for(20 * SECOND, "the request", || {
                let pending = client.ok(
                    "approval.list",
                    json!({"workspace": workspace, "state": "pending"}),
                );
                pending["approvals"]
                    .as_array()?
                    .iter()
                    .find(|a| a["session"] == json!(session))
                    .map(|a| a["id"].as_str().unwrap().to_owned())
            });
            cases.push(Case {
                tool,
                answer,
                command,
                session,
                approval,
            });
        }
    }
    let mut waited = Vec::new();
    for case in &cases {
        let (code, text, seq) = wait_for(10 * SECOND, "the command", || {
            said(&mut client, &workspace, case.session)
        });
        assert_eq!(code, "summary.command.asked", "{}: {text}", case.name());
        assert_eq!(
            text,
            format!("Waiting for approval to run {}", case.command),
            "{}",
            case.name()
        );
        waited.push(seq);
    }
    for case in &cases {
        let change = format!("answer-{}-{}", case.tool, case.answer);
        if case.answer == "stop" {
            client.ok(
                "session.stop",
                json!({"session": case.session, "change": change}),
            );
        } else {
            client.ok(
                "approval.decide",
                json!({"approval": case.approval, "decision": case.answer, "change": change}),
            );
        }
        if case.answer == "allow" {
            // It runs from here on, and a window that read the event before reads it again.
            let (code, text, seq) = said(&mut client, &workspace, case.session).unwrap();
            assert_eq!(code, "summary.command.ran", "{}: {text}", case.name());
            let before = waited[cases
                .iter()
                .position(|c| c.session == case.session)
                .unwrap()];
            assert!(seq > before, "{}: {seq} after {before}", case.name());
        }
    }
    for case in &cases {
        let expected = if case.answer == "allow" {
            format!("Ran {}", case.command)
        } else {
            format!("Did not run {} (not allowed)", case.command)
        };
        wait_for(20 * SECOND, &format!("{}: {expected}", case.name()), || {
            let (_, text, _) = said(&mut client, &workspace, case.session)?;
            (text == expected).then_some(())
        });
    }
}

/// The read events of a session, oldest first.
fn reads(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    let mut found: Vec<Value> = client
        .events(workspace)
        .into_iter()
        .filter(|e| e["session"] == json!(session) && e["kind"] == "read")
        .collect();
    found.sort_by_key(|e| e["id"].as_i64());
    found
}

#[test]
fn a_file_whose_read_was_not_allowed_is_no_file_the_agent_has_read() {
    const FILES: [&str; 3] = [".env", "src/a.txt", "src/b.txt"];
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let mut steps = vec![json!({"expect": "user"})];
    for file in FILES {
        steps.push(
            json!({"approve": {"tool": "Read", "input": {"file_path": rig.repo.join(file)}}}),
        );
        steps.push(json!({"read": file}));
    }
    steps.push(json!({"result": "Over"}));
    steps.push(json!({"expect": "user"}));
    rig.scenario("claude", json!(steps));
    for answer in ["allow", "deny"] {
        let session = client.ok(
            "session.start",
            json!({"workspace": workspace, "tool": "claude-code", "mode": "direct",
                   "prompt": "Look around", "change": format!("read-{answer}")}),
        )["session"]
            .as_i64()
            .unwrap();
        for (n, file) in FILES.iter().enumerate() {
            let asked = wait_for(20 * SECOND, "the request of the read", || {
                client.ok(
                    "approval.list",
                    json!({"workspace": workspace, "state": "pending"}),
                )["approvals"]
                    .as_array()?
                    .first()
                    .cloned()
            });
            // The event is stored when the agent names the call, before or after its request comes:
            // nothing was read yet.
            let waits = wait_for(10 * SECOND, "the read", || {
                reads(&mut client, &workspace, session).get(n).cloned()
            });
            assert_eq!(
                waits["summary"],
                format!("Waiting for approval to read {file}"),
                "{waits}"
            );
            assert_eq!(waits["summaryCode"]["code"], "summary.read.asked");
            assert_eq!(waits["detail"]["paths"], json!([file]));
            assert_eq!(waits["detail"]["notRead"], true, "{waits}");
            client.ok(
                "approval.decide",
                json!({"approval": asked["id"], "decision": answer,
                       "change": format!("read-{answer}-{n}")}),
            );
        }
        client.wait_for_state(session, "idle", 20 * SECOND);
        let seen = reads(&mut client, &workspace, session);
        assert_eq!(seen.len(), 3, "{seen:?}");
        for (event, file) in seen.iter().zip(FILES) {
            if answer == "allow" {
                assert_eq!(event["summary"], format!("Read {file}"), "{event}");
                assert_eq!(event["summaryCode"], Value::Null);
                assert_eq!(event["detail"], json!({"kind": "read", "paths": [file]}));
            } else {
                assert_eq!(
                    event["summary"],
                    format!("Did not read {file} (not allowed)"),
                    "{event}"
                );
                assert_eq!(event["summaryCode"]["code"], "summary.read.notRead");
                assert_eq!(event["detail"]["declined"], true, "{event}");
                assert_eq!(event["detail"]["notRead"], true, "{event}");
            }
        }
        // Three reads are an investigation (section 9.4); three refused ones are none, and each
        // belongs to the step that says who declined it.
        let shown = client.ok(
            "journal.session",
            json!({"workspace": workspace, "id": session}),
        );
        let steps = shown["steps"].as_array().unwrap();
        let looked = steps
            .iter()
            .filter(|s| s["source"] == "rule:investigating")
            .count();
        assert_eq!(looked, usize::from(answer == "allow"), "{steps:?}");
        if answer == "deny" {
            for event in &seen {
                assert!(
                    steps.iter().any(|s| s["provenance"] == "fact"
                        && s["text"].as_str().unwrap().starts_with("You declined")
                        && s["events"].as_array().unwrap().contains(&event["id"])),
                    "{event} in {steps:?}"
                );
            }
        }
        // The secret file: the signal of a call is stored when the agent names it, and knows its
        // request, which says whether it was let through, as for a command.
        let risks: Vec<Value> = client
            .events(&workspace)
            .into_iter()
            .filter(|e| e["session"] == json!(session) && e["kind"] == "risk")
            .collect();
        assert_eq!(risks.len(), 1, "{risks:?}");
        assert!(
            risks[0]["detail"]["signal"]["approval"].is_string(),
            "{risks:?}"
        );
    }
}
