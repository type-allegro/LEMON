//! The sub-agents Claude Code lets work in the background (docs/extension.md section 9.2). A turn
//! can end while one works. What the agent says last in such a turn is no outcome, and the next
//! turn is one Claude Code starts itself when the sub-agent reports. Read from the lines of the
//! stream and of the transcript, which tell it in different words, and from the texts of the hooks.

use super::fact::Fact;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// How the text begins that Claude Code gives the agent when background work ended.
const NOTIFICATION: &str = "<task-notification>";

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// Whether a prompt is a text Claude Code wrote itself, because background work ended. The hook
/// has no other sign of it.
pub fn is_notification(prompt: &str) -> bool {
    prompt.trim_start().starts_with(NOTIFICATION)
}

/// The text between `<name>` and `</name>`.
fn tag<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let (_, rest) = text.split_once(&format!("<{name}>"))?;
    let (inner, _) = rest.split_once(&format!("</{name}>"))?;
    Some(inner.trim())
}

/// The sub-agents a notification says are done. One of a command in the background has none.
/// `<result>` holds the sub-agent's own words, so nothing is read from there on.
pub fn reports(notification: &str) -> Vec<Fact> {
    let mut facts = Vec::new();
    let mut rest = notification.trim_start();
    while let Some(block) = rest.strip_prefix(NOTIFICATION) {
        let (block, after) = block
            .split_once("</task-notification>")
            .unwrap_or((block, ""));
        rest = after.trim_start();
        let head = block.split("<result>").next().unwrap_or(block);
        // `Agent "<description>" finished`, and for a command `Background command "..." ...`.
        let Some(said) = tag(head, "summary").and_then(|s| s.strip_prefix("Agent \"")) else {
            continue;
        };
        let Some(call) = tag(head, "tool-use-id").or_else(|| tag(head, "task-id")) else {
            continue;
        };
        facts.push(done(
            call,
            said.split_once("\" ").map_or(said, |(name, _)| name),
            None,
            tag(head, "status"),
        ));
    }
    facts
}

/// The end of a sub-agent. `status` is Claude Code's word, kept when it is not `completed`.
fn done(call: &str, description: &str, kind: Option<String>, status: Option<&str>) -> Fact {
    Fact::Subagent {
        call: call.to_owned(),
        phase: "end",
        agent: call.to_owned(),
        description: description.to_owned(),
        kind,
        status: status
            .filter(|status| !status.is_empty() && *status != "completed")
            .map(str::to_owned),
    }
}

/// Whether a sub-agent works in the background by the payload of a `Stop` hook.
pub fn at_stop(payload: &Value) -> bool {
    payload
        .get("background_tasks")
        .and_then(Value::as_array)
        .is_some_and(|tasks| {
            tasks
                .iter()
                .any(|task| text(task, "type") == Some("subagent"))
        })
}

/// The text of a user line that tells the agent about background work: no words of the person.
pub fn told(line: &Value) -> Option<&str> {
    let body = match text(line, "type")? {
        "user" => line.get("message")?.get("content")?.as_str()?,
        // The same text while a turn runs.
        "attachment" => text(line.get("attachment")?, "prompt")?,
        _ => return None,
    };
    is_notification(body).then_some(body)
}

/// Whether Claude Code itself started a turn with this user line, because background work ended.
pub fn starts_turn(line: &Value) -> bool {
    text(line, "type") == Some("user") && told(line).is_some()
}

/// The sub-agents that work in the background, by the ID of their task.
#[derive(Debug, Default)]
pub struct Background {
    agents: HashSet<String>,
    /// Every sub-agent the stream named: its call, its description and its type.
    known: HashMap<String, (String, String, Option<String>)>,
    /// What the session said last in the turn that runs, and whether a sub-agent worked then.
    last: Option<(String, bool)>,
    /// The same of earlier turns whose `result` is still to come: `claude -p` prints every
    /// `result` once the last sub-agent reported.
    ended: Vec<(String, bool)>,
}

impl Background {
    /// Whether a sub-agent works in the background now.
    pub fn works(&self) -> bool {
        !self.agents.is_empty()
    }

    /// Reads one line. A line that is read again changes nothing.
    pub fn line(&mut self, line: &Value) {
        // What a sub-agent starts itself is part of its own work.
        if line.get("isSidechain") == Some(&Value::Bool(true))
            || text(line, "parent_tool_use_id").is_some()
        {
            return;
        }
        match text(line, "type") {
            Some("system") => self.system(line),
            Some("assistant") if !super::claude::own_words(line) => {
                let blocks = line.pointer("/message/content").and_then(Value::as_array);
                let said = blocks
                    .into_iter()
                    .flatten()
                    .filter_map(|block| text(block, "text"))
                    .rfind(|said| !said.trim().is_empty());
                if let Some(said) = said {
                    self.last = Some((said.to_owned(), self.works()));
                }
            }
            Some("user" | "attachment") => {
                if let Some(body) = told(line) {
                    if let Some((id, _)) = body
                        .split_once("<task-id>")
                        .and_then(|(_, rest)| rest.split_once("</task-id>"))
                    {
                        self.agents.remove(id.trim());
                    }
                } else if let Some(result) = ["tool_use_result", "toolUseResult"]
                    .iter()
                    .find_map(|key| line.get(*key))
                    && text(result, "status") == Some("async_launched")
                    && let Some(id) = text(result, "agentId")
                {
                    self.agents.insert(id.to_owned());
                }
            }
            _ => {}
        }
    }

    fn system(&mut self, line: &Value) {
        match text(line, "subtype") {
            // The whole list each time. A command in the background, a server for example, may run
            // as long as it likes and holds no turn open.
            Some("background_tasks_changed") => {
                if let Some(tasks) = line.get("tasks").and_then(Value::as_array) {
                    self.agents = tasks
                        .iter()
                        .filter(|task| text(task, "task_type") == Some("local_agent"))
                        .filter_map(|task| text(task, "task_id").map(str::to_owned))
                        .collect();
                }
            }
            Some("task_started") if text(line, "task_type") == Some("local_agent") => {
                if let (Some(id), Some(call)) = (text(line, "task_id"), text(line, "tool_use_id")) {
                    let kind = text(line, "subagent_type").map(str::to_owned);
                    let description = text(line, "description").unwrap_or("").to_owned();
                    self.known
                        .insert(id.to_owned(), (call.to_owned(), description, kind));
                }
            }
            Some("task_notification") => {
                if let Some(id) = text(line, "task_id") {
                    self.agents.remove(id);
                }
            }
            Some("init") => self.ended.extend(self.last.take()),
            _ => {}
        }
    }

    /// The end of the sub-agent a `task_notification` line of the stream names. A command in the
    /// background has none.
    pub fn reported(&self, line: &Value) -> Option<Fact> {
        let (call, description, kind) = self.known.get(text(line, "task_id")?)?;
        Some(done(call, description, kind.clone(), text(line, "status")))
    }

    /// Whether a sub-agent works on, by the `turn_duration` line that ends a turn of an
    /// interactive session. It counts them and has no count when none does, so it also ends what
    /// a sub-agent that was stopped left behind. It names none, and a reader that began after the
    /// start of one does not know it either: whether the session waits, the journal says
    /// (`Journal::waits_for_agent`).
    pub fn at_duration(&mut self, line: &Value) -> bool {
        let count = line.get("pendingBackgroundAgentCount");
        if count.and_then(Value::as_i64).unwrap_or(0) > 0 {
            return true;
        }
        self.clear();
        false
    }

    /// The session ended, and its sub-agents with it.
    pub fn clear(&mut self) {
        self.agents.clear();
    }

    /// Whether the turn whose `result` line says `said` ended while a sub-agent worked.
    pub fn at_result(&mut self, said: &str) -> bool {
        let turn = match self.ended.iter().position(|(text, _)| text == said) {
            Some(at) => self.ended.drain(..=at).next_back(),
            None => self.last.take(),
        };
        turn.is_some_and(|(_, works)| works)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tasks(list: Value) -> Value {
        json!({"type": "system", "subtype": "background_tasks_changed", "tasks": list})
    }

    fn says(said: &str) -> Value {
        json!({"type": "assistant", "parent_tool_use_id": null,
               "message": {"id": "m", "content": [{"type": "text", "text": said}]}})
    }

    #[test]
    fn a_command_in_the_background_holds_no_turn_open() {
        let mut background = Background::default();
        background.line(&tasks(
            json!([{"task_id": "b1", "task_type": "local_bash", "description": "npm run dev"}]),
        ));
        assert!(!background.works());
        background.line(&says("The server runs."));
        assert!(!background.at_result("The server runs."));
        background.line(&tasks(json!([
            {"task_id": "b1", "task_type": "local_bash"}, {"task_id": "a1", "task_type": "local_agent"}
        ])));
        assert!(background.works());
        background.line(&tasks(
            json!([{"task_id": "b1", "task_type": "local_bash"}]),
        ));
        assert!(!background.works());
    }

    /// Two sub-agents: `claude -p` prints the three `result` lines at the very end.
    #[test]
    fn each_result_is_that_of_its_own_turn() {
        let init = json!({"type": "system", "subtype": "init"});
        let agent = |id: &str| json!({"task_id": id, "task_type": "local_agent"});
        let mut background = Background::default();
        for line in [
            init.clone(),
            tasks(json!([agent("a1"), agent("a2")])),
            says("Both work."),
            tasks(json!([agent("a2")])),
            init.clone(),
            says("One is back."),
            tasks(json!([])),
            init,
            says("Both are back."),
        ] {
            background.line(&line);
        }
        assert!(background.at_result("Both work."));
        assert!(background.at_result("One is back."));
        assert!(!background.at_result("Both are back."));
    }

    #[test]
    fn what_a_sub_agent_starts_itself_and_a_person_s_words_change_nothing() {
        let mut background = Background::default();
        let started = |parent: Value| {
            json!({"type": "user", "parent_tool_use_id": parent,
                   "message": {"content": [{"type": "tool_result", "tool_use_id": "t"}]},
                   "tool_use_result": {"status": "async_launched", "agentId": "a1"}})
        };
        background.line(&started(json!("toolu_1")));
        assert!(!background.works());
        background.line(&started(Value::Null));
        assert!(background.works());
        let asks = |body: &str| json!({"type": "user", "message": {"content": body}});
        let person = asks("What is a <task-notification>?");
        assert!(!starts_turn(&person));
        background.line(&person);
        assert!(background.works());
        let told = asks("<task-notification>\n<task-id>a1</task-id>\n</task-notification>");
        assert!(starts_turn(&told));
        background.line(&told);
        assert!(!background.works());
    }

    fn row(fact: &Fact) -> (&str, &str, Option<&str>) {
        let Fact::Subagent {
            call,
            phase: "end",
            description,
            status,
            ..
        } = fact
        else {
            panic!("{fact:?}");
        };
        (call, description, status.as_deref())
    }

    #[test]
    fn a_notification_names_the_sub_agents_that_ended_and_how() {
        let told = |call: &str, status: &str, summary: &str, more: &str| {
            format!(
                "<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>{call}</tool-use-id>\n\
                 <status>{status}</status>\n<summary>{summary}</summary>\n{more}</task-notification>\n"
            )
        };
        let one = told(
            "toolu_1",
            "completed",
            "Agent \"Find requires\" finished",
            "<result><status>failed</status> of <summary>Agent \"X\" finished</summary></result>\n",
        );
        let two = told(
            "toolu_2",
            "failed",
            "Agent \"Run tests\" failed: \"boom\" ",
            "",
        );
        let three = told("toolu_3", "killed", "Agent \"Look around\" was stopped", "");
        let command = told(
            "toolu_4",
            "completed",
            "Background command \"npm test\" completed (exit code 0)",
            "",
        );
        let all = reports(&format!("{one}{command}{two}{three}"));
        assert_eq!(
            all.iter().map(row).collect::<Vec<_>>(),
            [
                ("toolu_1", "Find requires", None),
                ("toolu_2", "Run tests", Some("failed")),
                ("toolu_3", "Look around", Some("killed")),
            ]
        );
        assert!(reports(&command).is_empty());
        assert!(is_notification(&command));
        assert!(reports("Find <task-notification> in the code").is_empty());
    }

    #[test]
    fn a_stop_hook_names_what_works_on() {
        let stop = |tasks: Value| json!({"hook_event_name": "Stop", "background_tasks": tasks});
        let agent = json!({"id": "a1", "type": "subagent", "status": "running"});
        assert!(at_stop(&stop(json!([agent]))));
        assert!(!at_stop(&stop(
            json!([{"id": "b1", "type": "shell", "status": "running"}])
        )));
        assert!(!at_stop(&stop(json!([]))));
        assert!(!at_stop(&json!({"hook_event_name": "Stop"})));
    }
}
