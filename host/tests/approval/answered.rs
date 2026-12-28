//! A question the person answered is a fact of its session's timeline (docs/extension.md sections
//! 9.4 and 10.3, check A33): what was asked and what they answered, at the time of the answer.
use super::claude::Mcp;
use super::local::wait_for;
use super::support::{Client, Rig};
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);
const LONG: &str = "Keep it: the import still reads it.\n\nRename it after that.";

fn hook(rig: &Rig, name: &str) -> Value {
    json!({"session_id": "answered-session", "cwd": rig.repo, "hook_event_name": name,
           "source": "startup", "model": "synthetic-model", "prompt": "Go"})
}

fn session_of(client: &mut Client, workspace: &str, id: i64) -> Value {
    client.ok("journal.session", json!({"workspace": workspace, "id": id}))
}

fn questioned(client: &mut Client, text: &str) -> Value {
    wait_for(20 * SECOND, "the question", || {
        client.ok("question.list", json!({"state": "pending"}))["questions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|q| q["question"] == text)
            .cloned()
    })
}

#[test]
fn a33_what_the_person_answered_is_a_fact_of_the_session_that_asked() {
    let mut rig = Rig::new();
    if cfg!(windows) {
        // Windows keeps LEMON data inside the user profile, which the rig points at `home`.
        rig.root = rig.home.join("lemon");
        std::fs::create_dir_all(&rig.root).unwrap();
    }
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    rig.record("claude-code", "post", &hook(&rig, "SessionStart"));
    rig.record("claude-code", "post", &hook(&rig, "UserPromptSubmit"));
    let session = wait_for(10 * SECOND, "the recorded session", || {
        client.ok("session.list", json!({"workspace": workspace}))["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["agentSession"] == "answered-session")
            .and_then(|s| s["id"].as_i64())
    });
    // The prompt is another report than the start of the session, and it begins the turn whose steps
    // are looked at below.
    wait_for(10 * SECOND, "the prompt", || {
        session_of(&mut client, &workspace, session)["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["kind"] == "prompt")
            .then_some(())
    });
    let mut agent = Mcp::of(&rig, Some(session));
    agent.hello("claude-code");
    let answers = [
        // The label the person chose, not the value the agent gave it for itself.
        (
            json!({"question": "Which store should\nthe session use?", "options": [
                {"label": "Redis", "value": "store:redis"}, {"label": "Postgres", "value": "store:pg"}]}),
            json!({"option": 0}),
            "steps.fact.answered",
            json!({"question": "Which store should the session use?", "answer": "Redis"}),
            "You answered \"Which store should the session use?\": Redis",
        ),
        (
            json!({"question": "What about the old file?"}),
            json!({"answer": LONG}),
            "steps.fact.answered",
            json!({"question": "What about the old file?",
                   "answer": "Keep it: the import still reads it. Rename it after that."}),
            "You answered \"What about the old file?\": Keep it: the import still reads it. Rename it after that.",
        ),
        (
            json!({"question": "Tabs or spaces?"}),
            json!({"dismiss": true}),
            "steps.fact.leftToAgent",
            json!({"question": "Tabs or spaces?"}),
            "You let the agent decide: Tabs or spaces?",
        ),
    ];
    for (index, (ask, reply, code, args, text)) in answers.into_iter().enumerate() {
        agent.ask_decision(10 + index as i64, &ask);
        let question = questioned(&mut client, ask["question"].as_str().unwrap());
        let mut params = reply.clone();
        params["question"] = question["id"].clone();
        params["change"] = json!(format!("a33-{index}"));
        client.ok("question.answer", params.clone());
        // The same change again answers nothing twice.
        client.ok("question.answer", params);
        let shown = session_of(&mut client, &workspace, session);
        let facts: Vec<&Value> = shown["steps"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|step| step["textCode"]["code"] == code && step["textCode"]["args"] == args)
            .collect();
        assert_eq!(facts.len(), 1, "{:#}", shown["steps"]);
        let fact = facts[0];
        assert_eq!(fact["text"], text);
        assert_eq!(fact["provenance"], "fact");
        // It rests on the event of the answer, which has every word of both.
        let event = shown["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["detail"]["approval"] == question["id"])
            .unwrap();
        assert_eq!(fact["events"], json!([event["id"]]));
        assert_eq!(fact["at"], event["at"]);
        assert_eq!(event["actor"], "person");
        assert_eq!(event["detail"]["phase"], "decided");
        assert_eq!(event["detail"]["question"], ask["question"]);
        let said = match (&reply["answer"], &reply["option"]) {
            (Value::String(_), _) => json!(LONG),
            (_, Value::Number(_)) => json!("Redis"),
            _ => Value::Null,
        };
        assert_eq!(event["detail"]["answer"], said);
        assert!(event["at"].as_i64().unwrap() >= question["asked"].as_i64().unwrap());
    }
}
