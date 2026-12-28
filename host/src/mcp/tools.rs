//! The nine tools of `lemonade-host mcp` (docs/extension.md section 10.2): their fixed English
//! descriptions, their JSON Schema 2020-12 input and output schemas, and the check of arguments
//! against a schema. The same checker serves the server and the host, which re-validates every
//! call (the host never trusts what reaches it).
use crate::coded::counted;
use serde_json::{Value, json};

/// One tool as `tools/list` shows it.
pub struct Tool {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub input: Value,
    /// `None` for `request_approval`, whose answer is text only.
    pub output: Option<Value>,
}

/// The names of the nine tools, in the order of `tools/list`.
pub const NAMES: [&str; 9] = [
    "report_step",
    "note_assumption",
    "ask_decision",
    "get_decisions",
    "get_code_flow",
    "why_line",
    "recent_changes",
    "impact_of",
    "request_approval",
];

/// The step kinds an agent may report (section 10.2).
pub const STEP_KINDS: [&str; 8] = [
    "plan",
    "hypothesis",
    "cause",
    "decision",
    "verify",
    "next",
    "done",
    "blocked",
];

const STATUSES: [&str; 4] = ["pending", "in_progress", "completed", "blocked"];

fn string(min: u64, max: u64) -> Value {
    json!({"type": "string", "minLength": min, "maxLength": max})
}

fn nullable(inner: Value) -> Value {
    json!({"anyOf": [inner, {"type": "null"}]})
}

fn object(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false
    })
}

fn list(items: Value, max: u64) -> Value {
    json!({"type": "array", "items": items, "maxItems": max})
}

fn coded() -> Value {
    object(
        json!({
            "code": {"type": "string"},
            "args": {"type": "object"},
            "text": {"type": "string"}
        }),
        &["code", "text"],
    )
}

/// Every tool with its schemas.
pub fn all() -> Vec<Tool> {
    vec![
        Tool {
            name: "report_step",
            title: "Report a step",
            description: "Tell the person what you plan, suspect, found, decided, verified or will do next. Call it before you change code (kind plan, with items), when you form a theory (hypothesis), find the cause (cause), choose between approaches (decision), run checks (verify), and before you end your turn (next or done).",
            input: object(
                json!({
                    "kind": {"type": "string", "enum": STEP_KINDS},
                    "text": string(1, 2000),
                    "items": list(
                        object(
                            json!({"text": string(1, 300), "status": {"type": "string", "enum": STATUSES}}),
                            &["text"],
                        ),
                        30,
                    ),
                    "status": {"type": "string", "enum": STATUSES},
                    "files": list(string(1, 1000), 20)
                }),
                &["kind", "text"],
            ),
            output: Some(object(
                json!({
                    "recorded": {"type": "boolean"},
                    "step": nullable(json!({"type": "integer"})),
                    "queued": {"type": "boolean"},
                    "notFound": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Items you named that match no item of your plan. Name an item with the exact text it has in the plan."
                    },
                    "plan": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "The items your plan holds. Given with notFound."
                    }
                }),
                &["recorded", "step", "queued"],
            )),
        },
        Tool {
            name: "note_assumption",
            title: "Note an assumption",
            description: "Record something you assumed that the person did not say (a default, a limit, a name, a data format). Call it once per assumption, with a short key, the value you assumed and why.",
            input: object(
                json!({
                    "key": string(1, 200),
                    "value": string(1, 2000),
                    "why": string(0, 4000),
                    "paths": list(string(1, 1000), 20)
                }),
                &["key", "value"],
            ),
            output: Some(object(
                json!({
                    "decision": nullable(json!({"type": "integer"})),
                    "status": {"type": "string", "enum": ["assumption", "duplicate", "queued"]}
                }),
                &["decision", "status"],
            )),
        },
        Tool {
            name: "ask_decision",
            title: "Ask the person to decide",
            description: "Ask the person a question and wait for the answer. Use it when a choice changes behavior they would notice, deletes data, adds a dependency or costs money. Do not ask about what you can decide from the code. Give options when there are a few clear answers, and a default you will use when nobody answers.",
            input: object(
                json!({
                    "question": string(1, 1000),
                    "options": list(
                        object(
                            json!({"label": string(1, 100), "value": string(0, 2000)}),
                            &["label"],
                        ),
                        6,
                    ),
                    "default": string(0, 2000),
                    "why": string(0, 2000),
                    "key": string(1, 200)
                }),
                &["question"],
            ),
            output: Some(object(
                json!({
                    "answered": {"type": "boolean"},
                    "answer": nullable(json!({"type": "string"})),
                    "option": nullable(json!({"type": "integer"})),
                    "decision": nullable(json!({"type": "integer"})),
                    "reason": {"type": "string", "enum": ["answered", "dismissed", "cancelled", "no-host", "timeout"]}
                }),
                &["answered", "answer", "option", "decision", "reason"],
            )),
        },
        Tool {
            name: "get_decisions",
            title: "Get the decisions of this workspace",
            description: "List the decisions people made or confirmed in this workspace, and optionally the assumptions agents recorded. Call it before you start and follow the decided and confirmed ones. It also lists the answers people gave to your questions of this session, including those that came after ask_decision timed out.",
            input: object(
                json!({
                    "include": {"type": "string", "enum": ["current", "assumptions", "all"], "default": "current"},
                    "paths": list(json!({"type": "string"}), 20)
                }),
                &[],
            ),
            output: Some(object(
                json!({
                    "decisions": list(
                        object(
                            json!({
                                "id": {"type": "integer"},
                                "key": {"type": "string"},
                                "value": {"type": "string"},
                                "status": {"type": "string"},
                                "rationale": nullable(json!({"type": "string"})),
                                "actor": {"type": "string"},
                                "paths": list(json!({"type": "string"}), 1000)
                            }),
                            &["id", "key", "value", "status", "rationale", "actor", "paths"],
                        ),
                        200,
                    ),
                    "questions": list(
                        object(
                            json!({
                                "question": {"type": "string"},
                                "answer": {"type": "string"},
                                "at": {"type": "integer"}
                            }),
                            &["question", "answer", "at"],
                        ),
                        50,
                    )
                }),
                &["decisions"],
            )),
        },
        Tool {
            name: "get_code_flow",
            title: "Get the code flow",
            description: "Show how the code of a folder, module or file connects to the rest: what it imports and what imports it, and the entry points. Use it to find where a feature lives.",
            input: object(
                json!({
                    "path": string(0, 1000),
                    "level": {"type": "string", "enum": ["folder", "module", "file"], "default": "module"},
                    "direction": {"type": "string", "enum": ["out", "in", "both"], "default": "both"},
                    "depth": {"type": "integer", "minimum": 1, "maximum": 3, "default": 1}
                }),
                &[],
            ),
            output: Some(object(
                json!({
                    "nodes": list(
                        object(
                            json!({
                                "id": {"type": "string"},
                                "level": {"type": "string"},
                                "path": {"type": "string"},
                                "language": nullable(json!({"type": "string"})),
                                "entry": {"type": "boolean"}
                            }),
                            &["id", "level", "path", "language", "entry"],
                        ),
                        200,
                    ),
                    "edges": list(
                        object(
                            json!({
                                "from": {"type": "string"},
                                "to": {"type": "string"},
                                "kinds": list(json!({"type": "string"}), 20),
                                "count": {"type": "integer"}
                            }),
                            &["from", "to", "kinds", "count"],
                        ),
                        2000,
                    ),
                    "entryPoints": list(json!({"type": "string"}), 200)
                }),
                &["nodes", "edges", "entryPoints"],
            )),
        },
        Tool {
            name: "why_line",
            title: "Why is this line here",
            description: "Say who wrote a line, in which piece of work, and why: the instruction, the steps the agent reported and the decisions around it. Use it to learn why a line is the way it is.",
            input: object(
                json!({
                    "path": string(1, 1000),
                    "line": {"type": "integer", "minimum": 1},
                    "text": string(0, 2_000_000)
                }),
                &["path", "line"],
            ),
            output: Some(object(
                json!({
                    "known": {"type": "boolean"},
                    "unattributed": {"type": "boolean"},
                    "actor": nullable(json!({"type": "string"})),
                    "episode": nullable(object(
                        json!({"number": {"type": "integer"}, "title": {"type": "string"}}),
                        &["number", "title"],
                    )),
                    "at": nullable(json!({"type": "integer"})),
                    "confidence": nullable(json!({"type": "object"})),
                    "prompt": nullable(json!({"type": "string"})),
                    "message": nullable(json!({"type": "string"})),
                    "steps": list(
                        object(
                            json!({
                                "kind": {"type": "string"},
                                "text": {"type": "string"},
                                "provenance": {"type": "string"}
                            }),
                            &["kind", "text", "provenance"],
                        ),
                        200,
                    ),
                    "decisions": list(
                        object(
                            json!({
                                "key": {"type": "string"},
                                "value": {"type": "string"},
                                "status": {"type": "string"}
                            }),
                            &["key", "value", "status"],
                        ),
                        200,
                    )
                }),
                &[
                    "known",
                    "unattributed",
                    "actor",
                    "episode",
                    "at",
                    "confidence",
                    "prompt",
                    "message",
                    "steps",
                    "decisions",
                ],
            )),
        },
        Tool {
            name: "recent_changes",
            title: "Recent changes",
            description: "List the files that changed lately, who changed them, in which piece of work, with how many lines and whether a check passed afterwards. Use it to see what changed lately.",
            input: object(
                json!({
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
                    "path": string(0, 1000),
                    "sinceMs": {"type": "integer", "minimum": 0}
                }),
                &[],
            ),
            output: Some(object(
                json!({
                    "changes": list(
                        object(
                            json!({
                                "path": {"type": "string"},
                                "actor": nullable(json!({"type": "string"})),
                                "episode": nullable(json!({"type": "integer"})),
                                "at": nullable(json!({"type": "integer"})),
                                "added": {"type": "integer"},
                                "removed": {"type": "integer"},
                                "summary": nullable(json!({"type": "string"})),
                                "verification": nullable(json!({"type": "string"})),
                                "confidence": nullable(json!({"type": "string"}))
                            }),
                            &[
                                "path",
                                "actor",
                                "episode",
                                "at",
                                "added",
                                "removed",
                                "summary",
                                "verification",
                                "confidence",
                            ],
                        ),
                        50,
                    )
                }),
                &["changes"],
            )),
        },
        Tool {
            name: "impact_of",
            title: "Impact of a change",
            description: "Say what a change to these files can reach: the files and modules that depend on them, the tests that cover them, the commands people type and the decisions on the way. Call it before you change a module.",
            input: object(
                json!({
                    "paths": {"type": "array", "items": string(1, 1000), "minItems": 1, "maxItems": 20},
                    "symbols": list(string(1, 200), 20),
                    "depth": {"type": "integer", "minimum": 1, "maximum": 5, "default": 3}
                }),
                &["paths"],
            ),
            output: Some(impact_output()),
        },
        Tool {
            name: "request_approval",
            title: "Request approval",
            description: "Used by Claude Code's --permission-prompt-tool. Never call it yourself.",
            input: object(
                json!({
                    "tool_name": {"type": "string"},
                    "input": {"type": "object"},
                    "tool_use_id": {"type": "string"}
                }),
                &["tool_name", "input"],
            ),
            output: None,
        },
    ]
}

/// The result of `flow.impact` (section 12.9) as `impact_of` returns it.
fn impact_output() -> Value {
    // What a symbol is (`ChainNode::kind`): absent without a symbol and when the scan cannot tell.
    let kind = json!({
        "type": "string",
        "enum": ["function", "class", "interface", "type", "value"]
    });
    let symbols = |limit: u64| {
        list(
            object(
                json!({"path": {"type": "string"}, "symbol": {"type": "string"}, "kind": kind}),
                &["path", "symbol"],
            ),
            limit,
        )
    };
    object(
        json!({
            "level": {"type": "string", "enum": ["symbol", "file", "module"]},
            "start": object(
                json!({
                    "path": {"type": "string"},
                    "symbol": nullable(json!({"type": "string"})),
                    "kind": kind
                }),
                &["path", "symbol"],
            ),
            "alsoStarts": symbols(5000),
            "changedSymbols": symbols(100),
            "changedTotal": {"type": "integer"},
            "noDefinitions": {"type": "boolean"},
            "chain": list(
                object(
                    json!({
                        "path": {"type": "string"},
                        "symbol": nullable(json!({"type": "string"})),
                        "kind": kind,
                        "how": coded(),
                        "entry": {"type": "boolean"}
                    }),
                    &["path", "symbol", "how", "entry"],
                ),
                2000,
            ),
            "files": list(
                object(
                    json!({"path": {"type": "string"}, "distance": {"type": "integer"}}),
                    &["path", "distance"],
                ),
                5000,
            ),
            "modules": list(
                object(
                    json!({"node": {"type": "string"}, "distance": {"type": "integer"}}),
                    &["node", "distance"],
                ),
                2000,
            ),
            "tests": list(
                object(
                    json!({"path": {"type": "string"}, "covers": coded(), "result": coded()}),
                    &["path", "covers", "result"],
                ),
                2000,
            ),
            "decisions": list(json!({"type": "integer"}), 2000),
            "decisionDetails": list(
                object(
                    json!({
                        "id": {"type": "integer"},
                        "number": {"type": "integer"},
                        "key": {"type": "string"},
                        "value": {"type": "string"},
                        "status": {"type": "string"},
                        "actor": {"type": "string"},
                        "tool": nullable(json!({"type": "string"})),
                        "session": nullable(json!({"type": "integer"})),
                        "episode": nullable(json!({"type": "integer"}))
                    }),
                    &["id", "number", "key", "value", "status", "actor", "tool", "session", "episode"],
                ),
                2000,
            ),
            "episodes": list(json!({"type": "integer"}), 2000),
            "changedBy": list(
                object(
                    json!({
                        "episode": {"type": "integer"},
                        "number": {"type": "integer"},
                        "actor": {"type": "string"},
                        "tool": {"type": "string"},
                        "at": {"type": "integer"},
                        "step": nullable(object(
                            json!({
                                "kind": {"type": "string"},
                                "text": {"type": "string"},
                                "textCode": nullable(coded()),
                                "provenance": {"type": "string"}
                            }),
                            &["kind", "text", "textCode", "provenance"],
                        ))
                    }),
                    &["episode", "number", "actor", "tool", "at", "step"],
                ),
                2000,
            ),
            "entries": list(json!({"type": "string"}), 2000),
            "commands": list(
                object(
                    json!({
                        "name": {"type": "string"},
                        "entry": {"type": "string"},
                        "framework": {"type": "string"}
                    }),
                    &["name", "entry", "framework"],
                ),
                2000,
            ),
            "inferences": list(coded(), 2000),
            "run": list(json!({"type": "string"}), 100),
            "notReached": list(json!({"type": "string"}), 5000),
            "maybe": {
                "type": "array",
                "items": {"type": "string"},
                "maxItems": 5000,
                "description": "Files the change may reach only through an import LEMON could not draw."
            },
            "depth": {"type": "integer"}
        }),
        &[
            "level",
            "start",
            "chain",
            "files",
            "modules",
            "tests",
            "decisions",
            "entries",
            "commands",
            "notReached",
            "depth",
        ],
    )
}

/// The tool of a name.
pub fn find(name: &str) -> Option<Tool> {
    all().into_iter().find(|tool| tool.name == name)
}

/// `tools/list` entries.
pub fn listing() -> Vec<Value> {
    all()
        .into_iter()
        .map(|tool| {
            let mut entry = json!({
                "name": tool.name,
                "title": tool.title,
                "description": tool.description,
                "inputSchema": with_dialect(tool.input),
            });
            if let Some(output) = tool.output {
                entry["outputSchema"] = with_dialect(output);
            }
            entry
        })
        .collect()
}

fn with_dialect(mut schema: Value) -> Value {
    if let Some(map) = schema.as_object_mut() {
        map.insert(
            "$schema".to_owned(),
            json!("https://json-schema.org/draft/2020-12/schema"),
        );
    }
    schema
}

fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "a list",
        Value::Object(_) => "an object",
    }
}

fn is_integer(value: &Value) -> bool {
    value.is_i64()
        || value.is_u64()
        || value
            .as_f64()
            .is_some_and(|f| f.fract() == 0.0 && f.abs() < 9.0e15)
}

/// Checks `value` against `schema`, the subset of JSON Schema 2020-12 that section 10.2 uses
/// (`type`, `enum`, `anyOf`, string lengths in characters, number bounds, `items`, array sizes,
/// `properties`, `required` and `additionalProperties: false`). The error names the first
/// problem in one sentence, with `at` as the name of the value.
pub fn check(schema: &Value, value: &Value, at: &str) -> Result<(), String> {
    if let Some(options) = schema.get("anyOf").and_then(Value::as_array) {
        if options
            .iter()
            .any(|option| check(option, value, at).is_ok())
        {
            return Ok(());
        }
        return Err(format!("{at} is not valid."));
    }
    if let Some(kind) = schema.get("type").and_then(Value::as_str) {
        let fits = match kind {
            "object" => value.is_object(),
            "array" => value.is_array(),
            "string" => value.is_string(),
            "boolean" => value.is_boolean(),
            "integer" => is_integer(value),
            "number" => value.is_number(),
            "null" => value.is_null(),
            _ => true,
        };
        if !fits {
            let want = match kind {
                "object" => "an object",
                "array" => "a list",
                "string" => "a string",
                "boolean" => "true or false",
                "integer" => "a whole number",
                "number" => "a number",
                _ => "null",
            };
            return Err(format!("{at} must be {want}, not {}.", kind_of(value)));
        }
    }
    if let Some(allowed) = schema.get("enum").and_then(Value::as_array)
        && !allowed.contains(value)
    {
        let names: Vec<String> = allowed
            .iter()
            .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned))
            .collect();
        return Err(format!("{at} must be one of {}.", names.join(", ")));
    }
    if let Some(text) = value.as_str() {
        let length = text.chars().count() as u64;
        if let Some(min) = schema.get("minLength").and_then(Value::as_u64)
            && length < min
        {
            return Err(if min == 1 {
                format!("{at} must not be empty.")
            } else {
                format!(
                    "{at} must have at least {}.",
                    counted(min as i64, "character", "characters")
                )
            });
        }
        if let Some(max) = schema.get("maxLength").and_then(Value::as_u64)
            && length > max
        {
            return Err(format!(
                "{at} must have at most {}.",
                counted(max as i64, "character", "characters")
            ));
        }
    }
    if value.is_number() {
        let number = value.as_f64().unwrap_or(0.0);
        if let Some(min) = schema.get("minimum").and_then(Value::as_f64)
            && number < min
        {
            return Err(format!("{at} must be at least {min}."));
        }
        if let Some(max) = schema.get("maximum").and_then(Value::as_f64)
            && number > max
        {
            return Err(format!("{at} must be at most {max}."));
        }
    }
    if let Some(items) = value.as_array() {
        let length = items.len() as u64;
        if let Some(min) = schema.get("minItems").and_then(Value::as_u64)
            && length < min
        {
            return Err(format!(
                "{at} needs at least {}.",
                counted(min as i64, "entry", "entries")
            ));
        }
        if let Some(max) = schema.get("maxItems").and_then(Value::as_u64)
            && length > max
        {
            return Err(format!(
                "{at} can have at most {}.",
                counted(max as i64, "entry", "entries")
            ));
        }
        if let Some(each) = schema.get("items") {
            for (index, item) in items.iter().enumerate() {
                check(each, item, &format!("{at}[{index}]"))?;
            }
        }
    }
    if let Some(map) = value.as_object() {
        let properties = schema.get("properties").and_then(Value::as_object);
        if let Some(required) = schema.get("required").and_then(Value::as_array) {
            for name in required.iter().filter_map(Value::as_str) {
                if !map.contains_key(name) {
                    return Err(format!("{} is required.", member(at, name)));
                }
            }
        }
        for (name, member_value) in map {
            match properties.and_then(|p| p.get(name)) {
                Some(inner) => check(inner, member_value, &member(at, name))?,
                None if schema.get("additionalProperties") == Some(&Value::Bool(false)) => {
                    return Err(format!("{} is not a known argument.", member(at, name)));
                }
                None => {}
            }
        }
    }
    Ok(())
}

fn member(at: &str, name: &str) -> String {
    if at.is_empty() {
        format!("`{name}`")
    } else if at.starts_with('`') && !at.contains('.') && !at.contains('[') {
        format!("`{}.{name}`", at.trim_matches('`'))
    } else {
        format!("{at}.{name}")
    }
}

/// Checks the arguments of a tool call: `Err` holds the one sentence of an `isError` result.
pub fn validate(tool: &Tool, arguments: &Value) -> Result<(), String> {
    if !arguments.is_object() {
        return Err(format!("{}: the arguments must be an object.", tool.name));
    }
    check(&tool.input, arguments, "").map_err(|problem| format!("{}: {problem}", tool.name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_are_nine_tools_and_only_request_approval_has_no_output_schema() {
        let tools = all();
        assert_eq!(tools.len(), 9);
        assert_eq!(
            tools.iter().map(|t| t.name).collect::<Vec<_>>(),
            NAMES.to_vec()
        );
        for tool in &tools {
            assert_eq!(tool.output.is_none(), tool.name == "request_approval");
            assert_eq!(tool.input["additionalProperties"], json!(false));
        }
        let approval = find("request_approval").unwrap();
        assert_eq!(
            approval.description,
            "Used by Claude Code's --permission-prompt-tool. Never call it yourself."
        );
    }

    #[test]
    fn a_limit_of_one_reads_in_the_singular() {
        let text =
            |min: u64, max: u64| json!({"type": "string", "minLength": min, "maxLength": max});
        let list = |min: u64, max: u64| json!({"type": "array", "minItems": min, "maxItems": max});
        for (schema, value, sentence) in [
            (
                text(2, 5),
                json!("a"),
                "`x` must have at least 2 characters.",
            ),
            (
                text(0, 1),
                json!("ab"),
                "`x` must have at most 1 character.",
            ),
            (
                text(0, 5),
                json!("abcdef"),
                "`x` must have at most 5 characters.",
            ),
            (list(1, 3), json!([]), "`x` needs at least 1 entry."),
            (list(2, 3), json!([1]), "`x` needs at least 2 entries."),
            (list(0, 1), json!([1, 2]), "`x` can have at most 1 entry."),
            (
                list(0, 2),
                json!([1, 2, 3]),
                "`x` can have at most 2 entries.",
            ),
        ] {
            assert_eq!(check(&schema, &value, "`x`").unwrap_err(), sentence);
        }
    }

    #[test]
    fn arguments_are_checked_with_one_sentence() {
        let step = find("report_step").unwrap();
        assert!(validate(&step, &json!({"kind": "plan", "text": "x"})).is_ok());
        for (arguments, sentence) in [
            (
                json!({"kind": "bogus", "text": "x"}),
                "report_step: `kind` must be one of plan, hypothesis, cause, decision, verify, next, done, blocked.",
            ),
            (json!({"kind": "plan"}), "report_step: `text` is required."),
            (
                json!({"kind": "plan", "text": ""}),
                "report_step: `text` must not be empty.",
            ),
            (
                json!({"kind": "plan", "text": "x", "extra": 1}),
                "report_step: `extra` is not a known argument.",
            ),
            (
                json!({"kind": "plan", "text": "x", "items": [{"text": "a", "status": "nope"}]}),
                "report_step: `items`[0].status must be one of pending, in_progress, completed, blocked.",
            ),
        ] {
            assert_eq!(validate(&step, &arguments).unwrap_err(), sentence);
        }
        assert_eq!(
            validate(&step, &json!([])).unwrap_err(),
            "report_step: the arguments must be an object."
        );
    }

    #[test]
    fn bounds_count_characters_not_bytes() {
        let tool = find("note_assumption").unwrap();
        let key = "한".repeat(200);
        assert!(validate(&tool, &json!({"key": key, "value": "v"})).is_ok());
        let key = "한".repeat(201);
        assert!(validate(&tool, &json!({"key": key, "value": "v"})).is_err());
    }
}
