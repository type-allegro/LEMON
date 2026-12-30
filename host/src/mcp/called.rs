//! The tools of a called conversation (docs/desktop.md section 8.5): six for every agent, and the
//! five that read for Claude Code. The other agents have those through the `lemonade` command. The
//! agents of work that was started in the app have the same, and `report_result` where several do
//! the same task.
//!
//! An agent pays for these words in every conversation, called or not (Codex and Cursor list them
//! always), so they are short: each tool says what it stores and when to call it, and each
//! parameter what goes into it. The bounds are not in the schemas. A call that breaks one is
//! refused with what to send instead.
use super::{
    plans,
    tools::{self, STEP_KINDS, Tool},
};
use crate::plan::OPS;
use serde_json::{Value, json};

/// The tools that every agent has.
pub const SIX: [&str; 6] = [
    "get_plan",
    "set_plan",
    "report_progress",
    "ask_decision",
    "note_assumption",
    "report_step",
];

/// The tool of agents that do the same task as others (section 7.14).
pub const REPORT: &str = "report_result";

/// The tool by which Claude Code asks for a permission in work that LEMON started.
pub const APPROVAL: &str = "request_approval";

/// The tools that read, of Claude Code.
pub const READING: [&str; 5] = [
    "get_decisions",
    "get_code_flow",
    "impact_of",
    "why_line",
    "recent_changes",
];

fn text(about: &str) -> Value {
    json!({"type": "string", "description": about})
}

fn texts(about: &str) -> Value {
    json!({"type": "array", "items": {"type": "string"}, "description": about})
}

fn size(about: &str) -> Value {
    json!({"type": "integer", "description": about})
}

fn many(items: Value, about: &str) -> Value {
    json!({"type": "array", "items": items, "description": about})
}

fn object(properties: Value, required: &[&str]) -> Value {
    let mut schema = json!({"type": "object", "properties": properties});
    if !required.is_empty() {
        schema["required"] = json!(required);
    }
    schema
}

/// One of the six, or `REPORT`.
fn own(name: &'static str) -> Option<Tool> {
    let (title, description, input) = match name {
        "get_plan" => (
            "Get the plan",
            "Read the plan of this project in the LEMON window: step IDs, sizes, states and order, who works on what, open tasks. Call it first when the person has opened LEMON in this conversation, and before you report on steps you did not make.",
            object(
                json!({
                    "feature": text("Name of a feature, for all of its steps when the plan was cut.")
                }),
                &[],
            ),
        ),
        "set_plan" => (
            "Make the plan",
            "Store the plan the person follows in the LEMON window: the whole way to the finished result they asked for. Call it before your first edit when get_plan shows no plan, with finished work as done. A plan in progress stays: use report_progress.",
            object(
                json!({
                    "title": text("What is being built, up to 80 characters."),
                    "features": many(
                        object(
                            json!({
                                "name": text("A part of the result in the person's language, up to 40 characters, no file names."),
                                "after": texts("Names of features that come before."),
                                "steps": many(
                                    object(
                                        json!({
                                            "id": text("Your own short word, such as read-dates."),
                                            "name": text("A result the person can recognise, such as Read dates. Same limits."),
                                            "size": size("Its work compared with other steps, 1 to 5."),
                                            "minutes": json!({"type": "number", "description": "Optional: the minutes you honestly expect it to take you, from which LEMON shows an estimated end."}),
                                            "after": texts("IDs of steps that come before."),
                                            "state": json!({"type": "string", "enum": ["todo", "doing", "done"], "description": "Default todo."}),
                                            "tasks": texts("Its parts, two to six short lines."),
                                        }),
                                        &["id", "name", "size"],
                                    ),
                                    "In their order.",
                                ),
                            }),
                            &["name", "steps"],
                        ),
                        "In their order.",
                    ),
                    "replace": text("Reason, when the person asked for a new plan while one is in progress."),
                    "ask": json!({"type": "boolean", "description": "true waits until the person starts the plan or asks for changes."}),
                }),
                &["title", "features"],
            ),
        ),
        "report_progress" => (
            "Report progress",
            "Report what changed in the plan, all of it in one call. Call it before the first tool call of each step, when the work in it changes, when a task or step is finished and when you leave the plan, not once at the end of a turn. If one change is wrong, none is stored.",
            object(
                json!({
                    "changes": many(
                        object(
                            json!({
                                "op": json!({"type": "string", "enum": OPS.map(|(op, _)| op), "description": fields_of_ops()}),
                                "step": text("ID of the step, for add a new one."),
                                "now": text("What is being built now, up to 60 characters, no file names."),
                                "text": text("The same, for op now."),
                                "share": json!({"type": "number", "description": "Finished part, 0 to 1, without tasks."}),
                                "task": text("The finished task."),
                                "name": text("The step's name."),
                                "size": size("As in set_plan."),
                                "minutes": json!({"type": "number", "description": "As in set_plan."}),
                                "feature": text("Name of its feature, made when new."),
                                "after": texts("IDs of steps that come before."),
                                "before": texts("IDs of steps that wait for it."),
                                "tasks": texts("Parts of the new step."),
                                "into": many(
                                    json!({"type": "object"}),
                                    "Two to eight steps in its place, as in set_plan.",
                                ),
                                "reason": text("Why, in one line. add, split, drop and resize need it."),
                            }),
                            &["op", "step"],
                        ),
                        "Up to 40, applied in order.",
                    ),
                }),
                &["changes"],
            ),
        ),
        "ask_decision" => (
            "Ask the person to decide",
            "Ask the person a question and wait for the answer. Use it when a choice changes behavior they would notice, deletes data, adds a dependency or costs money, not for what the code tells you.",
            object(
                json!({
                    "question": text("One short question."),
                    "options": many(
                        object(
                            json!({
                                "label": text("A few words."),
                                "value": text("What it means."),
                            }),
                            &["label"],
                        ),
                        "Two to four clear answers.",
                    ),
                    "default": text("What you do without an answer."),
                    "why": text("Why it matters."),
                    "key": text("A short name, such as date format."),
                }),
                &["question"],
            ),
        ),
        "note_assumption" => (
            "Note an assumption",
            "Record something you assumed that the person did not say: a default, a limit, a name, a format. Call it once for each.",
            object(
                json!({
                    "key": text("A short name, such as date format."),
                    "value": text("What you assumed."),
                    "why": text("Why."),
                    "paths": texts("Files it is about."),
                }),
                &["key", "value"],
            ),
        ),
        "report_step" => (
            "Report a step of thought",
            "Tell the person the why of your work in one line: a theory, a cause, a choice, a check and its result, what comes next, what came out, what stops you. The plan goes to report_progress.",
            object(
                json!({
                    "kind": json!({"type": "string", "enum": STEP_KINDS[1..], "description": "Which of these."}),
                    "text": text("One line for the person."),
                    "files": texts("Files it is about."),
                }),
                &["kind", "text"],
            ),
        ),
        REPORT => (
            "Report the result",
            "Tell the person what your version does, beside the version of the other agent with the same task. Call it once when your work is done and checked. A new report takes the place of the old one.",
            object(
                json!({
                    "says": text("What this version does, in one line of up to 60 characters in the person's language."),
                    "examples": many(
                        object(
                            json!({
                                "input": text("What goes in, as the task writes it, up to 40 characters."),
                                "command": text("The command that prints what comes out. You ran it in this folder."),
                            }),
                            &["input", "command"],
                        ),
                        "Up to 5, where versions can differ first.",
                    ),
                }),
                &["says"],
            ),
        ),
        _ => return None,
    };
    Some(Tool {
        name,
        title,
        description,
        input,
        output: None,
    })
}

/// What each op takes beside the step, as the description of `op`.
/// The ops of `report_progress`, each with its fields beside `op` and `step`.
pub fn ops() -> [(&'static str, &'static [&'static str]); 11] {
    OPS
}

pub(crate) fn fields_of_ops() -> String {
    let each = OPS.map(|(op, fields)| {
        if fields.is_empty() {
            op.to_owned()
        } else {
            format!("{op}: {}", fields.join(", "))
        }
    });
    format!("With its fields: {}.", each.join("; "))
}

/// The tool of a name, as a called conversation has it.
pub fn find(name: &str) -> Option<Tool> {
    match SIX.iter().chain([&REPORT]).find(|own| **own == name) {
        Some(name) => own(name).map(|mut tool| {
            // Not in the list, where it costs its length six times.
            tool.input["additionalProperties"] = json!(false);
            tool
        }),
        None if READING.contains(&name) => tools::find(name),
        None => None,
    }
}

/// A tool as `tools/list` names it.
fn listed(name: &'static str) -> Option<Value> {
    own(name).map(|tool| {
        json!({
            "name": tool.name,
            "description": tool.description,
            "inputSchema": tool.input,
        })
    })
}

/// `tools/list` of an agent of work that was started in the app: `several` agents have its task.
pub fn listing_of_work(claude: bool, several: bool) -> Vec<Value> {
    let mut tools = listing(claude);
    tools.extend(several.then(|| listed(REPORT)).flatten());
    if claude {
        // Claude Code finds the tool of `--permission-prompt-tool` in the list.
        tools.extend(
            tools::listing()
                .into_iter()
                .filter(|t| t["name"] == APPROVAL),
        );
    }
    tools
}

/// `tools/list` of a called conversation. `reading` adds the tools that only read.
pub fn listing(reading: bool) -> Vec<Value> {
    let six = SIX.iter().filter_map(|name| listed(name));
    let others = tools::listing()
        .into_iter()
        .filter(|tool| reading && READING.iter().any(|name| tool["name"] == *name));
    six.chain(others).collect()
}

/// Checks the arguments of a call. The plan module reads those of the plan tools itself and says
/// what is wrong with them more exactly than a schema can, and so does the host with a report: it
/// keeps the examples that are right.
pub fn validate(tool: &Tool, arguments: &Value) -> Result<(), String> {
    if plans::TOOLS.contains(&tool.name) || tool.name == REPORT {
        return Ok(());
    }
    tools::validate(tool, arguments)?;
    // The bounds of the engine hold here too.
    match tools::find(tool.name) {
        Some(engine) => tools::validate(&engine, arguments),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every schema of an object below `schema`, with the names of its properties.
    fn parameters<'a>(schema: &'a Value, found: &mut Vec<(String, &'a Value)>) {
        if let Some(properties) = schema["properties"].as_object() {
            for (name, inner) in properties {
                found.push((name.clone(), inner));
                parameters(inner, found);
            }
        }
        if schema["items"].is_object() {
            parameters(&schema["items"], found);
        }
    }

    #[test]
    fn the_first_six_take_at_most_6250_characters_together() {
        let six = serde_json::to_string(&listing(false)).unwrap();
        let length = six.chars().count();
        println!("the six tools take {length} characters");
        assert!(length <= 6250, "{length}");
    }

    #[test]
    fn claude_code_gets_eleven_and_the_others_the_first_six() {
        let names = |reading| -> Vec<String> {
            let tools = listing(reading);
            let names = tools.iter().map(|t| t["name"].as_str().unwrap().to_owned());
            names.collect()
        };
        assert_eq!(names(false), SIX);
        let all = names(true);
        assert_eq!(all[..6], SIX);
        let mut others = all[6..].to_vec();
        others.sort();
        let mut reading = READING;
        reading.sort_unstable();
        assert_eq!(others, reading);
        for name in SIX.iter().chain(&READING) {
            assert_eq!(find(name).unwrap().name, *name);
        }
        for name in ["request_approval", "update_plan", ""] {
            assert!(find(name).is_none(), "{name}");
        }
    }

    #[test]
    fn every_tool_says_when_to_call_it_and_every_parameter_is_explained() {
        for name in SIX.into_iter().chain([REPORT]) {
            let tool = own(name).unwrap();
            assert!(
                ["Call it", "Use it", "Tell the person"]
                    .iter()
                    .any(|when| tool.description.contains(when)),
                "{name}"
            );
            let mut found = Vec::new();
            parameters(&tool.input, &mut found);
            assert!(!found.is_empty(), "{name}");
            for (parameter, schema) in found {
                let about = schema["description"].as_str().unwrap_or("");
                assert!(about.ends_with('.'), "{name}: {parameter}: {about:?}");
            }
        }
    }

    #[test]
    fn the_words_hold_no_path_and_no_dash_as_a_pause() {
        let words = serde_json::to_string(&listing_of_work(false, true)).unwrap();
        for bad in [
            "~",
            "\\\\",
            ".lemonade",
            ".md",
            ".ts",
            "src",
            "/",
            " - ",
            "—",
            "–",
        ] {
            assert!(!words.contains(bad), "{bad}");
        }
    }

    #[test]
    fn the_schemas_name_what_the_plan_module_reads() {
        let schema = own("report_progress").unwrap().input;
        let change = &schema["properties"]["changes"]["items"]["properties"];
        let mut known: Vec<&str> = OPS.iter().flat_map(|(_, fields)| fields.to_vec()).collect();
        known.extend(["op", "step"]);
        known.sort_unstable();
        known.dedup();
        let mut listed: Vec<&String> = change.as_object().unwrap().keys().collect();
        listed.sort();
        assert_eq!(listed, known);
    }

    #[test]
    fn the_tools_of_the_engine_keep_their_parameters_but_for_the_plan_of_report_step() {
        for name in ["ask_decision", "note_assumption"] {
            let (app, engine) = (own(name).unwrap(), tools::find(name).unwrap());
            let names = |schema: &Value| -> Vec<String> {
                schema["properties"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .cloned()
                    .collect()
            };
            assert_eq!(names(&app.input), names(&engine.input), "{name}");
            assert_eq!(app.input["required"], engine.input["required"], "{name}");
        }
        let step = find("report_step").unwrap();
        assert_eq!(
            validate(&step, &json!({"kind": "next", "text": "x", "items": []})).unwrap_err(),
            "report_step: `items` is not a known argument."
        );
        assert!(
            validate(
                &step,
                &json!({"kind": "cause", "text": "x", "files": ["a"]})
            )
            .is_ok()
        );
        assert_eq!(
            validate(&step, &json!({"kind": "plan", "text": "x"})).unwrap_err(),
            "report_step: `kind` must be one of hypothesis, cause, decision, verify, next, done, blocked."
        );
        assert_eq!(
            validate(&step, &json!({"kind": "next", "text": "x".repeat(2001)})).unwrap_err(),
            "report_step: `text` must have at most 2000 characters."
        );
    }
}
