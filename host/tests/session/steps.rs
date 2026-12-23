//! Steps of driven sessions (docs/extension.md section 9.2; host/src/steps/WIRING.md item 3): the
//! stream of a driven Claude Code or Codex stand-in, printed from the sanitized recordings of
//! tests/fixtures/steps, goes through the steps readers inside the transaction that stores it, and
//! a command the person declines is one step worded by its approval (section 9.4).
use super::support::*;
use serde_json::{Value, json};
use std::{fs, time::Duration};

const SECOND: Duration = Duration::from_secs(1);
const STEPS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/steps");

/// The lines of a recording of tests/fixtures/steps, each as a stand-in `emit` step.
fn emits(name: &str) -> Vec<Value> {
    fs::read_to_string(format!("{STEPS}/{name}"))
        .unwrap()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| json!({"emit": serde_json::from_str::<Value>(l).unwrap()}))
        .collect()
}

fn start(client: &mut Client, workspace: &str, tool: &str, prompt: &str) -> i64 {
    client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": prompt,
               "change": format!("steps-start-{tool}")}),
    )["session"]
        .as_i64()
        .unwrap()
}

/// The steps of the session, as `journal.session` shows them.
fn steps_of(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    client.ok(
        "journal.session",
        json!({"workspace": workspace, "id": session}),
    )["steps"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn shown(steps: &[Value]) -> Vec<String> {
    steps
        .iter()
        .map(|s| format!("{} {} {}", s["kind"], s["source"], s["text"]))
        .collect()
}

fn items(step: &Value) -> Vec<(String, String)> {
    step["items"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|i| {
                    (
                        i["text"].as_str().unwrap_or("").to_owned(),
                        i["status"].as_str().unwrap_or("").to_owned(),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
        .collect()
}

#[test]
fn a_driven_codex_mcp_plan_is_stored_by_lemon() {
    let mut rig = Rig::new();
    rig.scenario("codex", json!([
        {"expect": "user"},
        {"mcp": {"tool": "report_step", "arguments": {"kind": "plan", "text": "Two parts", "items": [
            {"text": "Read README", "status": "in_progress"},
            {"text": "Write notes", "status": "pending"}
        ]}}},
        {"result": "Done."}
    ]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "codex", "Make a plan");
    client.wait_state(session, "idle", 20 * SECOND);
    let called = rig
        .traffic("out")
        .into_iter()
        .find(|line| {
            line["method"] == "item/completed" && line["params"]["item"]["type"] == "mcpToolCall"
        })
        .expect("the completed MCP call");
    assert_eq!(called["params"]["item"]["status"], "completed", "{called}");
    assert_eq!(
        called["params"]["item"]["result"]["content"][0]["text"], "Noted for LEMON: plan",
        "{called}"
    );
    assert_eq!(
        called["params"]["item"]["result"]["structuredContent"]["recorded"], true,
        "{called}"
    );
    let steps = steps_of(&mut client, &workspace, session);
    let plans: Vec<_> = steps.iter().filter(|s| s["kind"] == "plan").collect();
    assert_eq!(plans.len(), 1, "{steps:?}");
    assert_eq!(plans[0]["source"], "report_step");
    let expected = pairs(&[("Read README", "in_progress"), ("Write notes", "pending")]);
    assert_eq!(items(plans[0]), expected);
    let plan = client.show(session)["session"]["plan"].clone();
    assert_eq!(items(&json!({"items": plan})), expected);
}

/// The thinking facts of the session (`telemetry` events named `thinking`).
fn thinking(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    client
        .events(workspace)
        .into_iter()
        .filter(|e| {
            e["session"] == json!(session)
                && e["kind"] == "telemetry"
                && e["detail"]["name"] == "thinking"
        })
        .collect()
}

#[cfg(unix)]
#[test]
fn a_driven_claude_code_stream_gives_its_plan_and_claims_and_a_declined_command_one_step_worded_by_its_approval()
 {
    let mut rig = Rig::new();
    let mut scenario = vec![json!({"expect": "user"})];
    scenario.extend(emits("claude-stream.jsonl"));
    scenario.extend([
        // LEMON's MCP server stores this step; the stream's copy of the call is left out.
        json!({"mcp": {"tool": "report_step", "arguments":
            {"kind": "next", "text": "Listing the files before the delete."}}}),
        json!({"approve": {"tool": "Bash"}}),
        json!({"run": "rm README.md"}),
        json!({"result": "Two of the three steps are done and the delete was declined."}),
    ]);
    rig.scenario("claude", Value::Array(scenario));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "claude-code", "Do the three steps");
    let approval = wait_for(20 * SECOND, "the approval of the delete", || {
        client.ok("approval.list", json!({"state": "pending"}))["approvals"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|a| a["session"] == json!(session))
                    .cloned()
            })
    });
    assert_eq!(approval["title"]["text"], "Run rm README.md");
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "deny", "change": "steps-deny"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(rig.repo.join("README.md").exists());

    let steps = wait_for(10 * SECOND, "the final step", || {
        let steps = steps_of(&mut client, &workspace, session);
        steps.iter().any(|s| s["kind"] == "done").then_some(steps)
    });
    let all = shown(&steps);
    // The text before the first tool call is a claim; the `TodoWrite` lists are one plan.
    assert!(
        steps.iter().any(|s| s["source"] == "assistant-text"
            && s["provenance"] == "claim"
            && s["text"]
                == "I will track the three steps in a list first, so each one shows its state."),
        "{all:#?}"
    );
    let plans: Vec<&Value> = steps
        .iter()
        .filter(|s| s["kind"] == "plan" && s["source"] == "todo")
        .collect();
    assert_eq!(plans.len(), 1, "{all:#?}");
    assert_eq!(
        items(plans[0]),
        pairs(&[
            ("List the files", "in_progress"),
            ("Write hello.txt", "pending"),
            ("Delete README.md", "pending"),
        ])
    );
    let plan = client.show(session)["session"]["plan"].clone();
    assert_eq!(
        items(&json!({"items": plan})),
        pairs(&[
            ("List the files", "completed"),
            ("Write hello.txt", "completed"),
            ("Delete README.md", "in_progress"),
        ])
    );
    // The `report_step` call is stored once, by the MCP server.
    assert_eq!(
        steps
            .iter()
            .filter(|s| s["text"] == "Listing the files before the delete.")
            .count(),
        1,
        "{all:#?}"
    );
    // The declined command: one fact, worded by the approval's title, resting on the approval
    // and on the failed command event of the declined call, which belongs to it.
    let declined: Vec<&Value> = steps
        .iter()
        .filter(|s| {
            s["text"]
                .as_str()
                .is_some_and(|t| t.contains("rm README.md"))
        })
        .collect();
    assert_eq!(declined.len(), 1, "{all:#?}");
    assert_eq!(declined[0]["text"], "You declined to run rm README.md");
    assert_eq!(declined[0]["provenance"], "fact");
    assert_eq!(declined[0]["textCode"]["code"], "steps.fact.declined");
    let events = client.events(&workspace);
    let call = events
        .iter()
        .find(|e| {
            e["session"] == json!(session)
                && e["kind"] == "command"
                && e["detail"]["declined"] == true
        })
        .expect("the declined command event");
    let rests: Vec<i64> = declined[0]["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_i64)
        .collect();
    assert!(
        rests.contains(&call["id"].as_i64().unwrap()),
        "{rests:?} {call}"
    );
    assert_eq!(call["step"], declined[0]["id"], "{call}");
    assert!(
        steps
            .iter()
            .all(|s| !s["text"].as_str().is_some_and(|t| t.contains("(failed)"))),
        "{all:#?}"
    );
    assert!(
        steps.iter().any(|s| s["kind"] == "done"
            && s["text"] == "Two of the three steps are done and the delete was declined."),
        "{all:#?}"
    );
    // The thinking of the message is a fact with the tokens the stream estimated.
    let thought = thinking(&mut client, &workspace, session);
    assert_eq!(thought.len(), 1, "{thought:?}");
    assert_eq!(thought[0]["detail"]["attributes"]["tokens"], 320);
    client.ok(
        "session.stop",
        json!({"session": session, "change": "steps-stop"}),
    );
}

#[test]
fn a_driven_codex_session_gives_its_plan_updates_commentary_and_reasoning() {
    let mut rig = Rig::new();
    let mut scenario = vec![json!({"expect": "user"})];
    scenario.extend(emits("codex-notifications.jsonl"));
    scenario.push(json!({"result": "Done."}));
    rig.scenario("codex", Value::Array(scenario));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = start(&mut client, &workspace, "codex", "Write the notes");
    client.wait_state(session, "idle", 20 * SECOND);
    let steps = wait_for(10 * SECOND, "the final step", || {
        let steps = steps_of(&mut client, &workspace, session);
        steps.iter().any(|s| s["kind"] == "done").then_some(steps)
    });
    let all = shown(&steps);
    let plans: Vec<&Value> = steps.iter().filter(|s| s["kind"] == "plan").collect();
    assert_eq!(plans.len(), 1, "{all:#?}");
    assert_eq!(plans[0]["source"], "codex-plan");
    assert_eq!(plans[0]["text"], "Three small steps for the notes file.");
    assert!(
        steps.iter().any(|s| s["source"] == "commentary"
            && s["provenance"] == "claim"
            && s["text"] == "I will read math.js first so the notes match the code."),
        "{all:#?}"
    );
    assert!(
        steps.iter().any(|s| s["kind"] == "done"
            && s["text"] == "I wrote notes.txt and the node check printed 5."),
        "{all:#?}"
    );
    let plan = client.show(session)["session"]["plan"].clone();
    assert_eq!(
        items(&json!({"items": plan})),
        pairs(&[
            ("Read math.js", "completed"),
            ("Write notes.txt", "completed"),
            ("Run the node check", "in_progress"),
        ])
    );
    assert_eq!(thinking(&mut client, &workspace, session).len(), 1);
    client.ok(
        "session.stop",
        json!({"session": session, "change": "steps-stop-codex"}),
    );
}
