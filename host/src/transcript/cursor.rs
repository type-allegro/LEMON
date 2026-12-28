//! Cursor transcripts (docs/extension.md section 11.4): `transcript_path` of the hook payloads,
//! `~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`. Lines are `{ role, message:
//! { content: [{ type: "text", text } | { type: "tool_use", name, input }] } }` and `{ type:
//! "turn_ended" }`. They carry no timestamps and no tokens (section 17.2).
//!
//! The file grows while a turn runs, and `turn_ended` is its last line until the next instruction:
//! then the whole file is written again without that line, and the instruction has its number.
use super::item::{End, Item};
use crate::{
    journal::cursor_call,
    session::Fact,
    steps::{
        Draft, Parsed, classify,
        list::{List, Said},
    },
};
use serde_json::Value;

/// The name of the tool that Cursor's agent keeps its to-do list with, and what a call that says
/// nothing of `merge` does: it changes the items it names and adds the new ones.
const TO_DOS: &str = "TodoWrite";

/// What stands in the place of reasoning that Cursor does not show, behind the text of a line.
const REDACTED: &str = "[REDACTED]";

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// What a user text holds: the text inside `<user_query>` (section 4.6), else the text itself
/// without a leading `<timestamp>` block.
pub fn prompt_text(body: &str) -> String {
    if let Some(start) = body.find("<user_query>") {
        let rest = &body[start + "<user_query>".len()..];
        let inner = rest.split("</user_query>").next().unwrap_or(rest);
        return inner.trim().to_owned();
    }
    let mut rest = body;
    while let Some(start) = rest.find("<timestamp>") {
        match rest[start..].find("</timestamp>") {
            Some(end) => {
                rest = &rest[start + end + "</timestamp>".len()..];
            }
            None => break,
        }
    }
    rest.trim().to_owned()
}

/// Whether a user text is the first one of an app chat: it has a `<message_address>` block.
pub fn is_app_chat_text(body: &str) -> bool {
    body.contains("<message_address>")
}

/// Whether a line says that a turn ended.
pub fn ends_turn(line: &str) -> bool {
    serde_json::from_str::<Value>(line).is_ok_and(|line| is_end(&line))
}

fn is_end(line: &Value) -> bool {
    text(line, "type") == Some("turn_ended")
}

/// What the agent said in a text block, without the mark of reasoning that is not shown.
fn said(body: &str) -> Option<&str> {
    let body = body.trim_end();
    let body = body.strip_suffix(REDACTED).unwrap_or(body);
    (!body.trim().is_empty()).then_some(body)
}

/// The reader of one Cursor transcript. A line has no ID, so the reader numbers them: `line` is
/// the zero-based line number in the file, which a re-read gives again.
#[derive(Debug, Default)]
pub struct Reader {
    /// The newest text of the turn that is not over yet.
    last_text: Option<String>,
    /// That text with its time until a call follows it.
    held: Option<(String, i64)>,
    /// The list the agent keeps with `TO_DOS`.
    list: List,
    /// The number of the line that ended the turn, while it is the last one read.
    over: Option<i64>,
    unknown: Vec<String>,
}

/// The item of `steps`, when there are some.
fn told(steps: Vec<Draft>) -> Option<Item> {
    let parsed = Parsed {
        steps,
        ..Parsed::default()
    };
    (!parsed.steps.is_empty()).then_some(Item::Steps { parsed })
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn take_unknown(&mut self) -> Vec<String> {
        std::mem::take(&mut self.unknown)
    }

    /// Whether the last line read is one that the next instruction takes the place of.
    pub fn gives_way(&self) -> bool {
        self.over.is_some()
    }

    /// What the end of a turn says of the last text of the agent: that was its reply.
    fn reply(&mut self, end: End, at: i64) -> Vec<Item> {
        let held = self.held.take();
        let step = held.and_then(|(text, at)| match end {
            End::Done => classify::done(&text, at),
            _ => classify::claim(&text, "assistant-text", at),
        });
        let last = self.last_text.take().map(|text| Item::Facts {
            at,
            facts: vec![Fact::Final { text }],
        });
        last.into_iter()
            .chain(told(step.into_iter().collect()))
            .collect()
    }

    /// What a call of a tool says about the work: the text before it is a claim about what the agent
    /// does next, and one tool changes its list.
    fn steps(&mut self, name: &str, input: &Value, at: i64) -> Option<Item> {
        let held = self.held.take();
        let claim = held.and_then(|(text, at)| classify::claim(&text, "assistant-text", at));
        let mut steps: Vec<Draft> = claim.into_iter().collect();
        if name == TO_DOS
            && let Some(items) = input.get("todos").and_then(Value::as_array)
        {
            let items = Said::all(items, "id", "content");
            let changes = match input.get("merge").and_then(Value::as_bool) {
                Some(false) => self.list.replace(items, "", at),
                _ => self.list.merge(items, at),
            };
            // No hook tells it, and all calls of one look at the file have the same time.
            steps.extend(changes.into_iter().map(|step| Draft { once: true, ..step }));
        }
        told(steps)
    }

    pub fn line(&mut self, line: &Value, number: i64, at: i64) -> Vec<Item> {
        let mut items = vec![Item::Line { line: number }];
        if is_end(line) {
            // The words of the `stop` hook (section 4.6).
            let end = match text(line, "status") {
                Some("aborted") => End::Interrupted,
                Some("error") => End::Failed,
                _ => End::Done,
            };
            // Read again while nothing followed it.
            if self.over.replace(number) != Some(number) {
                items.extend(self.reply(end, at));
                items.push(Item::Idle { at, end });
            }
            return items;
        }
        self.over = None;
        let blocks = line
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        match text(line, "role").unwrap_or("") {
            "user" => {
                let body: Vec<&str> = blocks
                    .iter()
                    .filter(|b| text(b, "type") == Some("text"))
                    .filter_map(|b| text(b, "text"))
                    .collect();
                let joined = body.join("\n");
                let prompt = prompt_text(&joined);
                if !prompt.is_empty() {
                    // The line that ended the turn before was gone before anybody read it.
                    let before = self.reply(End::Done, at);
                    if !before.is_empty() {
                        items = vec![Item::Line { line: number - 1 }];
                        items.extend(before);
                        items.push(Item::Line { line: number });
                    }
                    self.list.asked();
                    items.push(Item::Facts {
                        at,
                        facts: vec![Fact::Prompt {
                            id: None,
                            text: prompt,
                        }],
                    });
                }
            }
            "assistant" => {
                for (index, block) in blocks.iter().enumerate() {
                    match text(block, "type").unwrap_or("") {
                        "text" => {
                            if let Some(body) = text(block, "text").and_then(said) {
                                self.last_text = Some(body.to_owned());
                                self.held = Some((body.to_owned(), at));
                                items.push(Item::Facts {
                                    at,
                                    facts: vec![Fact::Message {
                                        id: Some(format!("cursor-{number}-{index}")),
                                        text: body.to_owned(),
                                        phase: Some("commentary"),
                                        subagent: None,
                                    }],
                                });
                            }
                        }
                        "tool_use" => {
                            let input = block.get("input").unwrap_or(&Value::Null);
                            let name = text(block, "name").unwrap_or("");
                            if let Some((name, input)) = cursor_call(name, input) {
                                items.extend(self.steps(&name, &input, at));
                                items.push(Item::Call {
                                    at,
                                    line: number,
                                    index,
                                    name,
                                    input,
                                });
                            }
                        }
                        "" => {}
                        other => self.unknown.push(format!("content/{other}")),
                    }
                }
            }
            "" => self
                .unknown
                .push(text(line, "type").unwrap_or("line").to_owned()),
            other => self.unknown.push(format!("role/{other}")),
        }
        items
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RECORDED: &str =
        include_str!("../../tests/journal/fixtures/cursor-agent-2026.12.15-transcript.jsonl");

    fn read(text: &str) -> (Vec<Item>, Vec<String>) {
        let mut reader = Reader::new();
        let mut items = Vec::new();
        for (n, line) in text.lines().filter(|l| !l.trim().is_empty()).enumerate() {
            items.extend(reader.line(
                &serde_json::from_str(line).unwrap(),
                n as i64,
                1000 + n as i64,
            ));
        }
        let unknown = reader.take_unknown();
        (items, unknown)
    }

    #[test]
    fn c4_the_recorded_transcript_has_prompts_claims_and_calls() {
        let (items, unknown) = read(RECORDED);
        assert!(unknown.is_empty(), "{unknown:?}");
        let prompts: Vec<&str> = items
            .iter()
            .filter_map(|i| match i {
                Item::Facts { facts, .. } => facts.iter().find_map(|f| match f {
                    Fact::Prompt { text, .. } => Some(text.as_str()),
                    _ => None,
                }),
                _ => None,
            })
            .collect();
        assert_eq!(prompts.len(), 1);
        assert!(prompts[0].starts_with("Run `npm test`"), "{}", prompts[0]);
        assert!(!prompts[0].contains("<user_query>"));
        let claims = items
            .iter()
            .filter(|i| matches!(i, Item::Facts { facts, .. } if matches!(facts[0], Fact::Message { .. })))
            .count();
        assert_eq!(claims, 3);
        let calls: Vec<&str> = items
            .iter()
            .filter_map(|i| match i {
                Item::Call { name, .. } => Some(name.as_str()),
                _ => None,
            })
            .collect();
        assert!(calls.contains(&"Shell") && calls.contains(&"StrReplace"));
        // The turn ended: the last claim is the final answer, then idle.
        assert!(items.iter().any(|i| matches!(i,
            Item::Facts { facts, .. } if matches!(&facts[0], Fact::Final { text } if text.starts_with("Tests pass")))));
        assert!(matches!(
            items.last(),
            Some(Item::Idle { end: End::Done, .. })
        ));
        for (status, end) in [("aborted", End::Interrupted), ("error", End::Failed)] {
            let line = serde_json::json!({"type": "turn_ended", "status": status});
            let items = Reader::new().line(&line, 0, 0);
            assert!(matches!(items.last(), Some(Item::Idle { end: e, .. }) if *e == end));
        }
    }

    fn lines(lines: &[Value]) -> Vec<Item> {
        let lines: Vec<String> = lines.iter().map(Value::to_string).collect();
        let (items, unknown) = read(&lines.join("\n"));
        assert!(unknown.is_empty(), "{unknown:?}");
        items
    }

    fn user(text: &str) -> Value {
        let text = format!("<user_query>\n{text}\n</user_query>");
        serde_json::json!({"role": "user", "message": {"content": [{"type": "text", "text": text}]}})
    }

    fn agent(text: &str) -> Value {
        serde_json::json!({"role": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
    }

    /// The kind and the words of each step.
    fn steps(items: &[Item]) -> Vec<(String, String)> {
        let of = |item: &Item| match item {
            Item::Steps { parsed } => parsed.steps.clone(),
            _ => Vec::new(),
        };
        let steps = items.iter().flat_map(of);
        steps
            .map(|step| (step.kind.to_owned(), step.text))
            .collect()
    }

    #[test]
    fn only_a_turn_that_ended_well_says_that_something_is_done() {
        for (status, kind) in [("success", "done"), ("aborted", "next"), ("error", "next")] {
            let end = serde_json::json!({"type": "turn_ended", "status": status});
            let items = lines(&[user("Add it"), agent("I will add the test now."), end]);
            let said = [(kind.to_owned(), "I will add the test now.".to_owned())];
            assert_eq!(steps(&items), said, "{status}");
        }
    }

    /// The next instruction can take the place of the line that ended a turn before anybody looks.
    #[test]
    fn an_instruction_ends_the_turn_before_it() {
        let items = lines(&[
            user("Add it"),
            agent("The test is there."),
            user("And now?"),
        ]);
        let done = [("done".to_owned(), "The test is there.".to_owned())];
        assert_eq!(steps(&items), done);
        let at = |wanted: fn(&Fact) -> bool| {
            items.iter().position(
                |item| matches!(item, Item::Facts { facts, .. } if facts.iter().any(wanted)),
            )
        };
        let end = at(|fact| matches!(fact, Fact::Final { .. })).unwrap();
        let next = at(|fact| matches!(fact, Fact::Prompt { text, .. } if text == "And now?"));
        assert!(end < next.unwrap());
        // The reply is one of the turn before: it stands in a line of that.
        let line = items[..end].iter().rev().find_map(|item| match item {
            Item::Line { line } => Some(*line),
            _ => None,
        });
        assert_eq!(line, Some(1));
    }

    #[test]
    fn reasoning_that_is_not_shown_is_no_text_of_the_agent() {
        let items = lines(&[
            user("Add it"),
            agent("[REDACTED]"),
            agent("I read the test.\n\n[REDACTED]"),
        ]);
        let said: Vec<&str> = items
            .iter()
            .filter_map(|item| match item {
                Item::Facts { facts, .. } => match &facts[0] {
                    Fact::Message { text, .. } => Some(text.as_str()),
                    _ => None,
                },
                _ => None,
            })
            .collect();
        assert_eq!(said, ["I read the test.\n\n"]);
    }

    #[test]
    fn c14_an_app_chat_and_a_cursor_agent_transcript_have_the_same_prompt_rule() {
        let app = r#"{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Thursday, Dec 17, 2026</timestamp>\n<message_address>chat-1</message_address>\n<user_query>\nAdd a Kelvin helper\n</user_query>"}]}}"#;
        let agent = r#"{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Thursday</timestamp>\n<user_query>\nFix the test\n</user_query>"}]}}"#;
        let body = |line: &str| {
            let v: Value = serde_json::from_str(line).unwrap();
            v["message"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        assert!(is_app_chat_text(&body(app)));
        assert!(!is_app_chat_text(&body(agent)));
        assert_eq!(prompt_text(&body(app)), "Add a Kelvin helper");
        assert_eq!(prompt_text(&body(agent)), "Fix the test");
        assert_eq!(prompt_text("<timestamp>x</timestamp>\nplain"), "plain");
    }
}
