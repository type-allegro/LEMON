//! Cursor transcripts (docs/extension.md section 11.4): `transcript_path` of the hook payloads,
//! `~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`. Lines are `{ role, message:
//! { content: [{ type: "text", text } | { type: "tool_use", name, input }] } }` and `{ type:
//! "turn_ended" }`. They carry no timestamps and no tokens (section 17.2).
use super::item::{End, Item};
use crate::{journal::cursor_call, session::Fact};
use serde_json::Value;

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

/// The reader of one Cursor transcript. A line has no ID, so the reader numbers them: `line` is
/// the zero-based line number in the file, which a re-read gives again.
#[derive(Debug, Default)]
pub struct Reader {
    last_text: Option<String>,
    unknown: Vec<String>,
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn take_unknown(&mut self) -> Vec<String> {
        std::mem::take(&mut self.unknown)
    }

    pub fn line(&mut self, line: &Value, number: i64, at: i64) -> Vec<Item> {
        let mut items = vec![Item::Line { line: number }];
        if text(line, "type") == Some("turn_ended") {
            if let Some(last) = self.last_text.take() {
                items.push(Item::Facts {
                    at,
                    facts: vec![Fact::Final { text: last }],
                });
            }
            // The words of the `stop` hook (section 4.6).
            let end = match text(line, "status") {
                Some("aborted") => End::Interrupted,
                Some("error") => End::Failed,
                _ => End::Done,
            };
            items.push(Item::Idle { at, end });
            return items;
        }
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
                            let body = text(block, "text").unwrap_or("");
                            if !body.trim().is_empty() {
                                self.last_text = Some(body.to_owned());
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
