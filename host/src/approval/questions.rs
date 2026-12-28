//! Codex server requests that are questions (docs/extension.md sections 7.3 and 10.3):
//! `item/tool/requestUserInput` and an `mcpServer/elicitation/request` that does not ask before a
//! tool call. Each becomes a `Question` of the question module; the person's answer goes back to
//! the request in the shape of its schema (`ToolRequestUserInputResponse`, or the elicitation's
//! `{ action, content }`).
//!
//! A request of `item/tool/requestUserInput` can carry several questions: each is a `Question`, and
//! the request is answered once all of them are answered or dismissed.
use crate::question::{Ask, Choice, Question, own_words};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

/// The method of Codex's own questions.
pub const USER_INPUT: &str = "item/tool/requestUserInput";
/// The method of MCP elicitations.
pub const ELICITATION: &str = "mcpServer/elicitation/request";

/// Is this Codex server request a question (not an approval)?
pub fn is_question(method: &str, params: &Value) -> bool {
    method == USER_INPUT
        || (method == ELICITATION && crate::session::codex::tool_call(params).is_none())
}

/// The Codex request a stored question stands for.
#[derive(Debug, Clone, PartialEq)]
pub struct Link {
    pub session: i64,
    /// The JSON-RPC ID of the request.
    pub id: Value,
    pub method: String,
    /// The ID of this question inside a `requestUserInput` request.
    pub part: Option<String>,
    /// The questions of the same request, this one included.
    pub group: Vec<String>,
    /// The elicitation's `requestedSchema`.
    pub schema: Value,
    /// What the person answered while other questions of the request are open. The journal has the
    /// same, but not of a secret.
    pub answer: Option<String>,
    /// The person answered or dismissed this question.
    pub closed: bool,
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
}

/// Makes the words of each question of one request its own, because its answer goes by them
/// (docs/desktop.md section 7.4): one that another part asks too gets its header before it, and a
/// number where that says nothing new.
fn told_apart(asked: Vec<(Option<String>, Option<String>, Ask)>) -> Vec<(Option<String>, Ask)> {
    let mut times: HashMap<String, usize> = HashMap::new();
    for (_, _, ask) in &asked {
        *times.entry(ask.question.clone()).or_default() += 1;
    }
    let mut known = HashSet::new();
    let own = |(part, header, mut ask): (Option<String>, Option<String>, Ask)| {
        if times[&ask.question] > 1
            && let Some(header) = header
        {
            ask.question = format!("{header}: {}", ask.question);
        }
        ask.question = own_words(&mut known, &ask.question);
        (part, ask)
    };
    asked.into_iter().map(own).collect()
}

/// The questions of a request: the part ID (for `requestUserInput`) and what is asked.
pub fn asks(method: &str, params: &Value) -> Vec<(Option<String>, Ask)> {
    if method == USER_INPUT {
        let asked = params
            .get("questions")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .enumerate()
                    .map(|(at, q)| {
                        let part = text(q, "id").unwrap_or_else(|| format!("q{at}"));
                        let question = text(q, "question")
                            .or_else(|| text(q, "header"))
                            .unwrap_or_else(|| "Codex asks a question.".to_owned());
                        let options = q
                            .get("options")
                            .and_then(Value::as_array)
                            .map(|options| {
                                options
                                    .iter()
                                    .filter_map(|o| {
                                        let label = text(o, "label")?;
                                        Some(Choice {
                                            value: label.clone(),
                                            label,
                                            about: text(o, "description"),
                                        })
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        (
                            Some(part),
                            text(q, "header"),
                            Ask {
                                question,
                                options,
                                secret: q.get("isSecret") == Some(&Value::Bool(true)),
                                ..Ask::default()
                            },
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        return told_apart(asked);
    }
    // An elicitation: its message, and the choices of a one-field form whose field is an enum.
    let mut question = text(params, "message").unwrap_or_else(|| {
        format!(
            "{} asks for input.",
            text(params, "serverName").unwrap_or_else(|| "An MCP server".to_owned())
        )
    });
    if let Some(url) = text(params, "url") {
        question = format!("{question} {url}");
    }
    let options = match single_field(&params["requestedSchema"]) {
        Some((_, field)) => field
            .get("enum")
            .and_then(Value::as_array)
            .map(|values| {
                values
                    .iter()
                    .map(|v| {
                        let label = v.as_str().map_or_else(|| v.to_string(), str::to_owned);
                        Choice {
                            value: label.clone(),
                            label,
                            about: None,
                        }
                    })
                    .collect()
            })
            .unwrap_or_default(),
        None => Vec::new(),
    };
    vec![(
        None,
        Ask {
            question,
            options,
            ..Ask::default()
        },
    )]
}

/// The one field of a form schema, when it has exactly one.
fn single_field(schema: &Value) -> Option<(&String, &Value)> {
    let properties = schema.get("properties")?.as_object()?;
    if properties.len() != 1 {
        return None;
    }
    properties.iter().next()
}

/// The answer of a field of type `type_`: a number or a boolean when the field asks for one and the
/// text reads as one, the text otherwise.
fn typed(type_: Option<&str>, answer: &str) -> Value {
    let trimmed = answer.trim();
    match type_ {
        Some("number") => trimmed
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map_or_else(|| json!(answer), Value::Number),
        Some("integer") => trimmed
            .parse::<i64>()
            .map_or_else(|_| json!(answer), |n| json!(n)),
        Some("boolean") => match trimmed.to_ascii_lowercase().as_str() {
            "true" | "yes" => json!(true),
            "false" | "no" => json!(false),
            _ => json!(answer),
        },
        _ => json!(answer),
    }
}

/// The `content` of an accepted elicitation: the answer as the one field of its form, the answer
/// itself when it is a JSON object, or an empty object for a form without fields.
fn content(schema: &Value, answer: &str) -> Value {
    if let Some((name, field)) = single_field(schema) {
        let mut out = Map::new();
        out.insert(
            name.clone(),
            typed(field.get("type").and_then(Value::as_str), answer),
        );
        return Value::Object(out);
    }
    match serde_json::from_str::<Value>(answer) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => json!({}),
    }
}

/// The result to send for a request whose questions are `closed` (each with its link), or
/// `None` while one is still pending or when the request is not to be answered (a question that
/// was cancelled or expired).
pub fn result(closed: &[(Link, Question)]) -> Option<String> {
    let (first, _) = closed.first()?;
    if closed.iter().any(|(_, q)| q.state == "pending") {
        return None;
    }
    if first.method == USER_INPUT {
        if closed
            .iter()
            .any(|(_, q)| q.state == "cancelled" || q.state == "expired")
        {
            return None;
        }
        let mut answers = Map::new();
        for (link, question) in closed {
            if question.state != "answered" {
                continue;
            }
            let (Some(part), Some(answer)) = (&link.part, &question.answer) else {
                continue;
            };
            answers.insert(part.clone(), json!({ "answers": [answer] }));
        }
        return Some(json!({ "answers": answers }).to_string());
    }
    let (link, question) = &closed[0];
    match (question.state.as_str(), &question.answer) {
        ("answered", Some(answer)) => Some(
            json!({ "action": "accept", "content": content(&link.schema, answer) }).to_string(),
        ),
        ("answered" | "dismissed", _) => Some(json!({ "action": "decline" }).to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(id: &str, state: &str, answer: Option<&str>) -> Question {
        Question {
            id: id.to_owned(),
            session: 1,
            episode: None,
            question: "Which?".to_owned(),
            options: Vec::new(),
            fallback: None,
            why: None,
            key: None,
            state: state.to_owned(),
            answer: answer.map(str::to_owned),
            option: None,
            decision: None,
            asked: 1,
            seq: 1,
        }
    }

    fn link(method: &str, part: Option<&str>, schema: Value) -> Link {
        Link {
            session: 1,
            id: json!(5),
            method: method.to_owned(),
            part: part.map(str::to_owned),
            group: Vec::new(),
            schema,
            answer: None,
            closed: false,
        }
    }

    #[test]
    fn user_input_questions_become_questions_with_their_options_and_answer_together() {
        let params = json!({"threadId": "t", "turnId": "u", "itemId": "i", "questions": [
            {"id": "db", "header": "Database", "question": "Which database?",
             "options": [{"label": "Postgres", "description": "relational"},
                         {"label": "SQLite", "description": "a file"}]},
            {"id": "name", "header": "Name", "question": "What name?"}]});
        let asked = asks(USER_INPUT, &params);
        assert_eq!(asked.len(), 2);
        assert_eq!(asked[0].0.as_deref(), Some("db"));
        assert_eq!(asked[0].1.question, "Which database?");
        assert_eq!(asked[0].1.options[1].label, "SQLite");
        assert_eq!(asked[0].1.options[1].value, "SQLite");
        assert_eq!(asked[0].1.options[1].about.as_deref(), Some("a file"));
        let first = link(USER_INPUT, Some("db"), Value::Null);
        let second = link(USER_INPUT, Some("name"), Value::Null);
        assert_eq!(
            result(&[
                (first.clone(), question("q-1", "answered", Some("Postgres"))),
                (second.clone(), question("q-2", "pending", None)),
            ]),
            None
        );
        let done = result(&[
            (first.clone(), question("q-1", "answered", Some("Postgres"))),
            (second.clone(), question("q-2", "dismissed", None)),
        ])
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&done).unwrap(),
            json!({"answers": {"db": {"answers": ["Postgres"]}}})
        );
        assert_eq!(
            result(&[(first, question("q-1", "cancelled", None))]),
            None,
            "a cancelled question is not answered"
        );
    }

    #[test]
    fn an_elicitation_is_accepted_with_its_one_field_or_declined_when_dismissed() {
        let schema = json!({"type": "object", "properties": {"count": {"type": "integer"}}});
        let params = json!({"threadId": "t", "serverName": "docs", "mode": "form",
            "message": "How many pages?", "requestedSchema": schema});
        assert!(is_question(ELICITATION, &params));
        let asked = asks(ELICITATION, &params);
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].1.question, "How many pages?");
        let l = link(ELICITATION, None, schema);
        assert_eq!(
            serde_json::from_str::<Value>(
                &result(&[(l.clone(), question("q-1", "answered", Some("12")))]).unwrap()
            )
            .unwrap(),
            json!({"action": "accept", "content": {"count": 12}})
        );
        assert_eq!(
            result(&[(l, question("q-1", "dismissed", None))]).unwrap(),
            r#"{"action":"decline"}"#
        );
        let tool_call = json!({"serverName": "github", "_meta": {
            "codex_approval_kind": "mcp_tool_call", "tool_name": "create_issue"}});
        assert!(
            !is_question(ELICITATION, &tool_call),
            "a tool call is an approval"
        );
        let choices = json!({"message": "Pick", "requestedSchema": {"type": "object",
            "properties": {"color": {"type": "string", "enum": ["red", "blue"]}}}});
        let asked = asks(ELICITATION, &choices);
        assert_eq!(asked[0].1.options.len(), 2);
        assert_eq!(asked[0].1.options[0].label, "red");
    }
}
