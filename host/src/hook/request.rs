//! A request for a permission (docs/desktop.md sections 7.2 to 7.7): the host shows it in the window
//! and answers what the person decided. Without an answer from here the agent asks by itself.
use super::{
    agent_process,
    event::{self, Event},
    link::Link,
    own,
};
use crate::{
    approval::hooks::suggested_modes,
    mcp::{link::Proc, process},
};
use serde_json::{Value, json};
use std::{
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// How long the host may take for its first sign. Reading a large request takes time of its own.
const FIRST_SIGN: Duration = Duration::from_millis(500);
/// How long it may take for every answer after that.
const ANSWER: Duration = Duration::from_millis(2500);
/// How long one question for a decision waits in the host.
const STEP: Duration = Duration::from_secs(1);
/// The least time between two of them, whatever the host answers.
const PAUSE: Duration = Duration::from_millis(50);
/// For how long a hook looks for the next host when its own went away, and how often.
const NEXT_HOST: Duration = Duration::from_secs(20);
const LOOK: Duration = Duration::from_millis(250);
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
    let since = Instant::now();
    let mut request = json!({
        "agent": event.agent, "conversation": event.conversation, "payload": payload,
        "process": process, "at": event.at,
    });
    let mut asked = link.call("approval.request", &request, ANSWER)?;
    loop {
        if asked["leave"] == true {
            return None;
        }
        if asked["decided"].is_object() {
            return printed(event.agent, &payload, &asked["decided"]);
        }
        let id = asked["approval"]["id"].as_str()?;
        if let Some(decided) = decision(&mut link, id, process) {
            return printed(event.agent, &payload, &decided);
        }
        if !link.is_over() {
            return None;
        }
        request["again"] = json!({ "approval": id });
        (link, asked) = next_host(root, &link, &mut request, since, process)?;
    }
}

/// What the person decided about the request `id`. `None` when the host let the hook go, refused, said
/// nothing or went away, and when the agent waits no longer.
fn decision(link: &mut Link, id: &str, process: Option<Proc>) -> Option<Value> {
    let wait = json!({ "ids": [id], "timeoutMs": STEP.as_millis() as u64 });
    while is_waited_for(process) {
        let mut heard = link.call("approval.wait", &wait, ANSWER)?;
        let decided = heard["decided"].as_array_mut()?;
        if let Some(decided) = decided.iter_mut().find(|decided| decided["approval"] == id) {
            return Some(decided.take());
        }
        if heard["leave"].as_array()?.iter().any(|left| left == id) {
            return None;
        }
        thread::sleep(PAUSE);
    }
    None
}

/// The next host of the data folder and what it says of `request`, which the hook asked the one of
/// `gone` (docs/inside.md section 10). `None` when none comes in time, when it refuses, and when the
/// same host is still there: that one ended the connection, and has not gone away.
fn next_host(
    root: &Path,
    gone: &Link,
    request: &mut Value,
    since: Instant,
    process: Option<Proc>,
) -> Option<(Link, Value)> {
    let end = Instant::now() + NEXT_HOST;
    while Instant::now() < end && is_waited_for(process) {
        if let Some(mut link) = Link::open(root, FIRST_SIGN) {
            if link.is_of_the_host_of(gone) {
                return None;
            }
            request["again"]["waited"] = json!(since.elapsed().as_millis() as u64);
            match link.call("approval.request", request, ANSWER) {
                // Its window is not there yet.
                Some(asked) if asked["soon"] == true => {}
                Some(asked) => return Some((link, asked)),
                None if link.is_over() => {}
                None => return None,
            }
        }
        thread::sleep(LOOK);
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
        // The entry goes back as it came: Claude Code knows it by its own words (docs/inside.md 10).
        if let Some(mode) = decided["mode"].as_str() {
            let suggested = suggested_modes(agent, payload);
            let (_, entry) = suggested.into_iter().find(|(known, _)| *known == mode)?;
            answer["updatedPermissions"] = json!([entry]);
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

    #[test]
    fn a_mode_goes_back_as_the_entry_that_suggested_it() {
        let entry = json!({"type": "setMode", "mode": "acceptEdits", "destination": "session"});
        let other = json!({"type": "addRules", "rules": [], "destination": "localSettings"});
        let allow = json!({"decision": "allow", "message": null, "mode": "acceptEdits"});
        let plan = json!({"plan": "# One"});
        for (tool, input, back) in [
            ("Write", json!({"file_path": "/w/a"}), None),
            ("ExitPlanMode", plan.clone(), Some(plan)),
        ] {
            let payload = json!({
                "tool_name": tool, "tool_input": input, "permission_suggestions": [other, entry],
            });
            let mut expected = json!({"behavior": "allow", "updatedPermissions": [entry]});
            if let Some(input) = back {
                expected["updatedInput"] = input;
            }
            assert_eq!(
                answer(event::CLAUDE, &payload, &allow),
                Some(expected),
                "{tool}"
            );
            // The host never says one to Codex, and Codex would refuse the whole answer.
            let of_codex = answer(event::CODEX, &payload, &allow);
            assert_eq!(of_codex, Some(json!({"behavior": "allow"})));
            let unknown = json!({"decision": "allow", "mode": "bypassPermissions"});
            assert_eq!(answer(event::CLAUDE, &payload, &unknown), None);
        }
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
