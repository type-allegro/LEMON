//! A request for a permission (docs/desktop.md sections 7.2 to 7.7): the host shows it in the window
//! and answers what the person decided. Without an answer from here the agent asks by itself.
use super::{
    agent_process,
    event::{self, Event},
    link::Link,
    own,
};
use crate::mcp::{link::Proc, process};
use serde_json::{Value, json};
use std::{path::Path, thread, time::Duration};

/// How long the host may take for its first sign. Reading a large request takes time of its own.
const FIRST_SIGN: Duration = Duration::from_millis(500);
/// How long it may take for every answer after that.
const ANSWER: Duration = Duration::from_millis(2500);
/// How long one question for a decision waits in the host.
const STEP: Duration = Duration::from_secs(1);
/// The least time between two of them, whatever the host answers.
const PAUSE: Duration = Duration::from_millis(50);
/// What a denial without words says.
const DENIED: &str = "The person denied this in the LEMON window.";

/// The answer of the hook, `None` when it ends without one.
pub fn ask(root: &Path, event: &Event) -> Option<String> {
    let payload = event.payload()?;
    if own::is_ours(root, event.agent, &event.conversation, &payload) {
        return printed(event.agent, &payload, &json!({ "decision": "allow" }));
    }
    let process = agent_process();
    let mut link = Link::open(root, FIRST_SIGN)?;
    let request = json!({
        "agent": event.agent, "conversation": event.conversation, "payload": payload,
        "process": process, "at": event.at,
    });
    let asked = link.call("approval.request", &request, ANSWER)?;
    if asked["leave"] == true {
        return None;
    }
    if asked["decided"].is_object() {
        return printed(event.agent, &payload, &asked["decided"]);
    }
    let id = asked["approval"]["id"].as_str()?;
    let wait = json!({ "ids": [id], "timeoutMs": STEP.as_millis() as u64 });
    while is_waited_for(process) {
        let heard = link.call("approval.wait", &wait, ANSWER)?;
        let decided = heard["decided"].as_array()?;
        if let Some(decided) = decided.iter().find(|decided| decided["approval"] == id) {
            return printed(event.agent, &payload, decided);
        }
        if heard["leave"].as_array()?.iter().any(|left| left == id) {
            return None;
        }
        thread::sleep(PAUSE);
    }
    None
}

/// Whether the agent still waits. One that was killed ends no hook, and the card would stay.
fn is_waited_for(agent: Option<Proc>) -> bool {
    agent.is_none_or(process::alive) && is_read()
}

/// Whether somebody still reads what this hook prints.
#[cfg(unix)]
fn is_read() -> bool {
    let mut out = libc::pollfd {
        fd: libc::STDOUT_FILENO,
        events: 0,
        revents: 0,
    };
    // SAFETY: one valid entry is given, and 0 ms never waits.
    let found = unsafe { libc::poll(&raw mut out, 1, 0) };
    found <= 0 || out.revents & (libc::POLLERR | libc::POLLNVAL) == 0
}

/// Windows ends the hooks of an agent with it.
#[cfg(not(unix))]
fn is_read() -> bool {
    true
}

/// A decision in the agent's form. `None` for one the agent cannot take.
fn printed(agent: &str, payload: &Value, decided: &Value) -> Option<String> {
    let decision = decided["decision"].as_str()?;
    let allowed = match decision {
        "allow" | "allowSession" | "allowAlways" => true,
        "deny" | "denyStop" => false,
        _ => return None,
    };
    let message = decided["message"].as_str().unwrap_or(DENIED);
    if agent == event::CURSOR {
        // Cursor asks by its own rules also after an allow, so only a denial is said (7.7).
        return (!allowed).then(|| {
            let answer = json!({
                "permission": "deny", "user_message": message, "agent_message": message,
            });
            format!("{answer}\n")
        });
    }
    let mut answer = json!({ "behavior": if allowed { "allow" } else { "deny" } });
    if !allowed {
        answer["message"] = message.into();
        // Codex refuses every other member (7.6).
        if decision == "denyStop" && agent == event::CLAUDE {
            answer["interrupt"] = true.into();
        }
    } else if agent == event::CLAUDE {
        // These two take an allow only with their input. For every other tool Claude Code looks at an
        // input it gets back as at a new one: a protected file, a path behind a link and a rule that
        // says "ask" then refuse what the person has just allowed (E4).
        match payload["tool_name"].as_str() {
            Some("AskUserQuestion") => {
                let mut input = payload["tool_input"].as_object()?.clone();
                let answers = decided["answers"].as_object()?;
                input.insert("answers".to_owned(), answers.clone().into());
                answer["updatedInput"] = input.into();
            }
            Some("ExitPlanMode") => {
                answer["updatedInput"] = payload["tool_input"].as_object()?.clone().into();
            }
            _ => {}
        }
    }
    let output = json!({ "hookEventName": "PermissionRequest", "decision": answer });
    Some(format!("{}\n", json!({ "hookSpecificOutput": output })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(agent: &str, payload: &Value, decided: &Value) -> Option<Value> {
        let printed = printed(agent, payload, decided)?;
        let mut value: Value = serde_json::from_str(&printed).unwrap();
        Some(match value.get_mut("hookSpecificOutput") {
            Some(output) => output["decision"].take(),
            None => value,
        })
    }

    #[test]
    fn each_agent_gets_a_decision_in_its_form_and_nothing_more() {
        let payload = json!({"tool_name": "Bash", "tool_input": {"command": "ls", "n": 1.0}});
        let allow = json!({"decision": "allowAlways", "message": null});
        let deny = json!({"decision": "denyStop", "message": "No."});
        for (agent, decided, expected) in [
            (event::CLAUDE, &allow, json!({"behavior": "allow"})),
            (event::CODEX, &allow, json!({"behavior": "allow"})),
            (
                event::CLAUDE,
                &deny,
                json!({"behavior": "deny", "message": "No.", "interrupt": true}),
            ),
            (
                event::CODEX,
                &deny,
                json!({"behavior": "deny", "message": "No."}),
            ),
            (
                event::CURSOR,
                &deny,
                json!({"permission": "deny", "user_message": "No.", "agent_message": "No."}),
            ),
        ] {
            assert_eq!(answer(agent, &payload, decided), Some(expected), "{agent}");
        }
        assert_eq!(answer(event::CURSOR, &payload, &allow), None);
        let silent = answer(
            event::CODEX,
            &payload,
            &json!({"decision": "deny", "message": null}),
        );
        assert_eq!(silent.unwrap()["message"], DENIED);
    }

    /// Claude Code asks its rules again about an input that a hook gives back.
    #[test]
    fn only_a_plan_and_a_question_get_their_input_back() {
        let allow = json!({"decision": "allow", "answers": {}});
        for (tool, input) in [
            ("Bash", json!({"command": "echo x > .vscode/tasks.json"})),
            (
                "Write",
                json!({"file_path": "/w/.mcp.json", "content": "{}"}),
            ),
            ("mcp__docs__read", json!({"page": 1})),
            ("ExitPlanMode", json!({"plan": "# One"})),
            ("AskUserQuestion", json!({"questions": []})),
        ] {
            let payload = json!({"tool_name": tool, "tool_input": input});
            let printed = answer(event::CLAUDE, &payload, &allow).unwrap();
            let back = matches!(tool, "ExitPlanMode" | "AskUserQuestion");
            assert_eq!(printed.get("updatedInput").is_some(), back, "{tool}");
        }
    }

    #[test]
    fn a_decision_that_is_not_whole_is_no_answer() {
        let question = json!({"tool_name": "AskUserQuestion", "tool_input": {"questions": []}});
        let allow = json!({"decision": "allow"});
        assert_eq!(
            answer(event::CLAUDE, &question, &allow),
            None,
            "without answers"
        );
        let answered = json!({"decision": "allow", "answers": {"Which?": "Red, 파랑"}});
        assert_eq!(
            answer(event::CLAUDE, &question, &answered).unwrap()["updatedInput"],
            json!({"questions": [], "answers": {"Which?": "Red, 파랑"}})
        );
        for (tool, expected) in [
            ("AskUserQuestion", None),
            ("ExitPlanMode", None),
            // The person allowed it, and what Claude Code asked is known to itself.
            ("mcp__docs__list", Some(json!({"behavior": "allow"}))),
        ] {
            let bare = json!({"tool_name": tool});
            assert_eq!(answer(event::CLAUDE, &bare, &answered), expected, "{tool}");
        }
        assert_eq!(
            answer(event::CLAUDE, &question, &json!({"decision": "maybe"})),
            None
        );
    }
}
