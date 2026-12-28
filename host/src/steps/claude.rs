//! What the lines of Claude Code's stream or transcript say as steps (docs/extension.md section
//! 9.2): `report_step` calls, `TodoWrite` and task-list plans, `ExitPlanMode` plans, the text an
//! agent writes before a tool call, the denial of a call, the final message, and the thinking
//! facts. The reader takes lines in the order they come and keeps what it needs between them; it
//! reads the stream of `claude -p --output-format stream-json` and the session's transcript
//! alike, which share their message shapes.
use super::{
    Draft, KindBy, PlanItem, Provenance, classify, kind_name,
    list::{self, List, Said},
    plan, status_name,
};
use crate::{
    coded::{Coded, counted},
    session::background,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// The thinking of one message: a fact with its timing and token estimate, never a step.
#[derive(Debug, Clone, PartialEq)]
pub struct Thinking {
    pub at: i64,
    pub ms: Option<i64>,
    pub tokens: Option<i64>,
    /// The message or item the thinking belongs to (Claude Code's `message.id`, Codex's
    /// reasoning item ID): the stream and the transcript of one session store it once.
    pub key: Option<String>,
    /// The sub-agent that thought, when it was not the session's own agent.
    pub subagent: Option<String>,
}

impl Thinking {
    /// `Thinking 1.2 s, about 320 tokens`.
    pub fn coded(&self) -> Coded {
        let seconds = self
            .ms
            .map(|ms| format!("{:.1}", (ms.max(0) as f64) / 1000.0));
        match (&seconds, self.tokens) {
            (Some(s), Some(n)) => Coded::new(
                "steps.thinking",
                json!({"seconds": s, "tokens": n, "count": n}),
                format!("Thinking {s} s, about {}", counted(n, "token", "tokens")),
            ),
            (Some(s), None) => Coded::new(
                "steps.thinkingTime",
                json!({"seconds": s}),
                format!("Thinking {s} s"),
            ),
            (None, Some(n)) => Coded::new(
                "steps.thinkingTokens",
                json!({"tokens": n, "count": n}),
                format!("Thinking, about {}", counted(n, "token", "tokens")),
            ),
            (None, None) => Coded::new("steps.thinkingPlain", json!({}), "Thinking"),
        }
    }

    pub fn text(&self) -> String {
        self.coded().text
    }
}

/// What lines gave.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Parsed {
    pub steps: Vec<Draft>,
    pub thinking: Vec<Thinking>,
}

impl Parsed {
    fn merge(&mut self, other: Parsed) {
        self.steps.extend(other.steps);
        self.thinking.extend(other.thinking);
    }
}

/// A reader of one session's lines.
#[derive(Debug, Default)]
pub struct Reader {
    skip_report_step: bool,
    /// The newest `text` block, until a tool call follows it (then it is a claim) or the turn
    /// ends (then it is the final message).
    held: Option<(String, i64)>,
    calls: HashMap<String, (String, Value)>,
    /// What the agent keeps with `TodoWrite` or with its task tools.
    list: List,
    /// The number of its newest task: Claude Code counts them through the whole conversation.
    made: u64,
    think_since: Option<i64>,
    think_tokens: Option<i64>,
    thought: HashSet<String>,
    /// The sub-agents that work in the background: a turn that ends then is not done.
    pub background: background::Background,
}

/// The name of an MCP tool without its server: `mcp__lemonade__report_step` is `report_step`.
fn tool_name(name: &str) -> &str {
    match name.strip_prefix("mcp__") {
        Some(rest) => rest.rsplit("__").next().unwrap_or(rest),
        None => name,
    }
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// What a tool call is called in a fact about it, in the words of the journal's own events.
fn title_of(name: &str, input: &Value) -> String {
    let line = |text: &str| classify::cut(text.lines().next().unwrap_or("").trim(), 100);
    match name {
        "Bash" => format!("Ran {}", line(input["command"].as_str().unwrap_or(""))),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => format!(
            "Edited {}",
            line(
                input["file_path"]
                    .as_str()
                    .or_else(|| input["notebook_path"].as_str())
                    .unwrap_or("a file")
            )
        ),
        other => format!("Used {}", tool_name(other)),
    }
}

/// The sub-agent a line is of (docs/extension.md section 4.2): its ID, else that of the call which
/// started it; `None` for a line of the session itself.
fn subagent_of(line: &Value) -> Option<&str> {
    let named = |key: &str| line.get(key).and_then(Value::as_str);
    named("agent_id").or_else(|| named("parent_tool_use_id"))
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    /// A reader that leaves `report_step` calls out: the MCP server stored them already.
    pub fn without_report_step() -> Self {
        Self {
            skip_report_step: true,
            ..Self::default()
        }
    }

    /// Reads one line (`at` is its time in milliseconds).
    pub fn line(&mut self, line: &Value, at: i64) -> Parsed {
        self.background.line(line);
        match line.get("type").and_then(Value::as_str) {
            // How far a sub-agent's thinking is says nothing about the session's.
            Some("system" | "stream_event") if subagent_of(line).is_some() => Parsed::default(),
            Some("system") => match line.get("subtype").and_then(Value::as_str) {
                Some("thinking_tokens") => {
                    self.think_since.get_or_insert(at);
                    if let Some(n) = line.get("estimated_tokens").and_then(Value::as_i64) {
                        self.think_tokens = Some(n);
                    }
                    Parsed::default()
                }
                // A transcript's turn ends with the summary of the `Stop` hooks and the turn's
                // duration: the text the agent wrote last is its final message.
                Some("turn_duration") => {
                    let interim = self.background.at_duration(line);
                    self.end_turn(interim)
                }
                // Whether a sub-agent works on is what the next line tells.
                Some("stop_hook_summary") if !self.background.works() => self.end_turn(false),
                _ => Parsed::default(),
            },
            Some("stream_event") => {
                let delta = &line["event"]["delta"];
                if delta.get("type").and_then(Value::as_str) == Some("thinking_delta") {
                    self.think_since.get_or_insert(at);
                }
                Parsed::default()
            }
            Some("assistant") => self.assistant(line, at),
            Some("user") => self.user(line, at),
            Some("result") => self.result(line, at),
            _ => Parsed::default(),
        }
    }

    /// The turn ended with no `result` line to say so (a transcript): the text the agent wrote
    /// last is its final message, or a claim like any other when a sub-agent works on
    /// (`interim`).
    pub fn end_turn(&mut self, interim: bool) -> Parsed {
        let mut out = Parsed::default();
        if let Some((text, held_at)) = self.held.take() {
            out.steps.extend(outcome(&text, interim, held_at));
        }
        self.think_since = None;
        self.think_tokens = None;
        out
    }

    fn assistant(&mut self, line: &Value, at: i64) -> Parsed {
        let mut out = Parsed::default();
        let message = &line["message"];
        let key = message
            .get("id")
            .or_else(|| line.get("uuid"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let Some(blocks) = message.get("content").and_then(Value::as_array) else {
            return out;
        };
        // A transcript line of a thinking block names how long the thinking took.
        let duration = line.get("thinkingDurationMs").and_then(Value::as_i64);
        if let Some(agent) = subagent_of(line) {
            self.subagent(agent, &key, blocks, duration, at, &mut out);
            return out;
        }
        for block in blocks {
            match block.get("type").and_then(Value::as_str) {
                Some("thinking") => {
                    if key.is_empty() || self.thought.insert(key.clone()) {
                        out.thinking.push(Thinking {
                            at,
                            ms: duration
                                .or_else(|| self.think_since.map(|since| (at - since).max(0))),
                            tokens: self.think_tokens,
                            key: (!key.is_empty()).then(|| key.clone()),
                            subagent: None,
                        });
                    }
                    self.think_since = None;
                    self.think_tokens = None;
                    // A version of Claude Code that writes the reasoning's text makes it a claim,
                    // as Codex's does; an empty text stays the timing fact alone.
                    let text = block.get("thinking").and_then(Value::as_str).unwrap_or("");
                    if let Some(step) = classify::claim(text, "reasoning", at) {
                        out.steps.push(step);
                    }
                }
                Some("text") => {
                    let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                    if !text.trim().is_empty() {
                        self.held = Some((text.to_owned(), at));
                    }
                }
                Some("tool_use") => {
                    // The text before a tool call is a claim about what the agent does next.
                    if let Some((text, held_at)) = self.held.take()
                        && let Some(step) = classify::claim(&text, "assistant-text", held_at)
                    {
                        out.steps.push(step);
                    }
                    let name = block.get("name").and_then(Value::as_str).unwrap_or("");
                    let input = block.get("input").cloned().unwrap_or(Value::Null);
                    if let Some(id) = block.get("id").and_then(Value::as_str) {
                        self.calls
                            .insert(id.to_owned(), (name.to_owned(), input.clone()));
                    }
                    out.merge(self.tool(name, &input, at));
                }
                _ => {}
            }
        }
        out
    }

    /// Reads what the sub-agent `agent` sent (section 7.2). That it thought is a fact with its
    /// mark, and its calls are kept, since the person may decline one. What it says, plans or
    /// reports is no step of the session.
    fn subagent(
        &mut self,
        agent: &str,
        key: &str,
        blocks: &[Value],
        ms: Option<i64>,
        at: i64,
        out: &mut Parsed,
    ) {
        for block in blocks {
            match block.get("type").and_then(Value::as_str) {
                Some("thinking") if key.is_empty() || self.thought.insert(key.to_owned()) => {
                    out.thinking.push(Thinking {
                        at,
                        ms,
                        tokens: None,
                        key: (!key.is_empty()).then(|| key.to_owned()),
                        subagent: Some(agent.to_owned()),
                    });
                }
                Some("tool_use") => {
                    if let Some(id) = block.get("id").and_then(Value::as_str) {
                        let name = block.get("name").and_then(Value::as_str).unwrap_or("");
                        let input = block.get("input").cloned().unwrap_or(Value::Null);
                        self.calls.insert(id.to_owned(), (name.to_owned(), input));
                    }
                }
                _ => {}
            }
        }
    }

    fn tool(&mut self, name: &str, input: &Value, at: i64) -> Parsed {
        let mut out = Parsed::default();
        match tool_name(name) {
            "report_step" if name.starts_with("mcp__") => {
                if !self.skip_report_step
                    && let Some(step) = report_step(input, at)
                {
                    out.steps.push(step);
                }
            }
            "TodoWrite" if name == "TodoWrite" => {
                if let Some(todos) = input.get("todos").and_then(Value::as_array) {
                    let said = Said::all(todos, "id", "content");
                    out.steps.extend(self.list.replace(said, "", at));
                }
            }
            "ExitPlanMode" => {
                if let Some(text) = input.get("plan").and_then(Value::as_str) {
                    let items = plan::items_from_text(text, "exit-plan");
                    if !items.is_empty() {
                        let lead = around_list(text);
                        out.steps.push(plan::draft(&lead, items, "exit-plan", at));
                    }
                }
            }
            _ => {}
        }
        out
    }

    /// What a call of the task tools did, once its `result` is there: only that names the task it made,
    /// and a call that failed changed nothing.
    fn task(&mut self, name: &str, input: &Value, id: Option<String>, at: i64) -> Vec<Draft> {
        match name {
            "TaskCreate" => {
                let id = id.unwrap_or_else(|| (self.made + 1).to_string());
                self.made = id.parse().unwrap_or(self.made);
                let said = Said {
                    id,
                    ..Said::of(input, "", "subject")
                };
                self.list.merge(vec![said], at)
            }
            "TaskUpdate" => {
                let named = ["taskId", "task_id", "id"];
                let id = named.into_iter().find(|id| input.get(*id).is_some());
                let said = Said::of(input, id.unwrap_or(named[0]), "subject");
                self.list.change(said, at)
            }
            _ => Vec::new(),
        }
    }

    fn user(&mut self, line: &Value, at: i64) -> Parsed {
        let mut out = Parsed::default();
        let content = &line["message"]["content"];
        let blocks: Vec<&Value> = match content {
            Value::Array(blocks) => blocks.iter().collect(),
            _ => Vec::new(),
        };
        let results: Vec<&Value> = blocks
            .iter()
            .copied()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
            .collect();
        if results.is_empty() && subagent_of(line).is_some() {
            // What the agent asked its sub-agent: the person said nothing.
            return out;
        }
        if results.is_empty() {
            // A person's instruction: the turn before it is over and a new episode begins.
            let prompt = text_of(content);
            if !prompt.trim().is_empty() {
                let interim = self.background.works();
                out.merge(self.end_turn(interim));
                if is_persons(line) {
                    self.list.asked();
                }
            }
            return out;
        }
        for result in results {
            let Some(id) = result.get("tool_use_id").and_then(Value::as_str) else {
                continue;
            };
            let Some((name, input)) = self.calls.remove(id) else {
                continue;
            };
            if !declined(line, result, id) {
                // The tasks of a sub-agent are its own.
                if subagent_of(line).is_none() && result["is_error"] != true {
                    let made = task_made(line, result);
                    out.steps.extend(self.task(&name, &input, made, at));
                }
                continue;
            }
            if crate::mcp::server::not_answered(&text_of(&result["content"])) {
                let what = match name.as_str() {
                    "Bash" => input["command"].as_str().unwrap_or("").lines().next(),
                    other => Some(tool_name(other)),
                };
                let what = classify::cut(what.unwrap_or("").trim(), 140);
                out.steps.push(super::rules::not_answered(&what, at));
                continue;
            }
            let title = title_of(&name, &input);
            out.steps.push(
                Draft::new(
                    "blocked",
                    super::rules::declined(&title),
                    Provenance::Fact,
                    "event",
                    at,
                )
                .by(KindBy::Lemon)
                .coded("steps.fact.declined", json!({"title": title})),
            );
        }
        out
    }

    fn result(&mut self, line: &Value, at: i64) -> Parsed {
        let mut out = Parsed::default();
        let failed = line
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || line
                .get("subtype")
                .and_then(Value::as_str)
                .is_some_and(|s| s != "success");
        let text = line.get("result").and_then(Value::as_str).unwrap_or("");
        self.held = None;
        let interim = self.background.at_result(text);
        if !failed {
            out.steps.extend(outcome(text, interim, at));
        }
        // The stream does not repeat what the person says next.
        if !interim {
            self.list.asked();
        }
        self.think_since = None;
        self.think_tokens = None;
        out
    }
}

/// The step of what the agent said last in a turn: `done`, or a claim about what goes on when the
/// turn ended while a sub-agent works in the background.
fn outcome(text: &str, interim: bool, at: i64) -> Option<Draft> {
    if interim {
        classify::claim(text, "assistant-text", at)
    } else {
        classify::done(text, at)
    }
}

/// Whether a user line without results is what the person said, and not what Claude Code put there itself:
/// the text of a skill, the summary of what was said before, news of work in the background.
fn is_persons(line: &Value) -> bool {
    let own = ["isMeta", "isSynthetic", "isCompactSummary"];
    !own.into_iter().any(|mark| line[mark] == true) && !background::starts_turn(line)
}

/// The ID of the task that the `result` of a `TaskCreate` names.
fn task_made(line: &Value, result: &Value) -> Option<String> {
    let mut data = ["toolUseResult", "tool_use_result"].into_iter();
    data.find_map(|key| list::id_of(&line[key]["task"]["id"]))
        .or_else(|| {
            let text = text_of(&result["content"]);
            let id = text.split_once("Task #")?.1.split_whitespace().next()?;
            Some(id.trim_end_matches(':').to_owned())
        })
}

/// Whether the person declined the call a `tool_result` answers: the permission decision
/// `reject` that the line's `tool_result_meta` carries, or an error that says it was declined.
fn declined(line: &Value, result: &Value, id: &str) -> bool {
    let rejected = line
        .get("tool_result_meta")
        .and_then(Value::as_array)
        .is_some_and(|meta| {
            meta.iter().any(|m| {
                m.get("id").and_then(Value::as_str) == Some(id)
                    && m["permission_decision"]["decision"].as_str() == Some("reject")
            })
        });
    if rejected {
        return true;
    }
    result.get("is_error").and_then(Value::as_bool) == Some(true)
        && text_of(&result["content"])
            .to_lowercase()
            .contains("declined")
}

/// What a text says around the lines of its list.
fn around_list(text: &str) -> String {
    let lines = text.lines().map(str::trim);
    lines
        .filter(|line| !line.is_empty() && plan::list_line(line).is_none())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The step of a `report_step` call: the agent's own kind, text, status and plan items.
pub fn report_step(input: &Value, at: i64) -> Option<Draft> {
    let text = input.get("text").and_then(Value::as_str)?.trim();
    if text.is_empty() {
        return None;
    }
    let kind = input
        .get("kind")
        .and_then(Value::as_str)
        .and_then(kind_name)
        .unwrap_or("progress");
    let items: Vec<PlanItem> = input
        .get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some(PlanItem::new(
                        item.get("text").and_then(Value::as_str)?,
                        item.get("status")
                            .and_then(Value::as_str)
                            .and_then(status_name)
                            .unwrap_or("pending"),
                        "report_step",
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let status = input
        .get("status")
        .and_then(Value::as_str)
        .and_then(status_name);
    Some(
        Draft::new(kind, text, Provenance::Claim, "report_step", at)
            .with_status(status)
            .with_items(items),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const STREAM: &str =
        include_str!("../../tests/journal/fixtures/claude-code-2.1.349-stream-json.jsonl");

    /// The lines the agent printed, with their time (`t` of the recording, in milliseconds).
    fn recorded() -> Vec<(Value, i64)> {
        STREAM
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|l| l["dir"] == "in")
            .map(|l| (l["msg"].clone(), l["t"].as_i64().unwrap()))
            .collect()
    }

    fn read_all(reader: &mut Reader, lines: &[(Value, i64)]) -> Parsed {
        let mut all = Parsed::default();
        for (line, at) in lines {
            all.merge(reader.line(line, *at));
        }
        all
    }

    /// One sub-agent has one value in every channel: its own ID, which 2.1.355 writes beside that
    /// of the call.
    #[test]
    fn what_a_subagent_thinks_has_the_id_the_line_names() {
        let mark = |agent: Value| {
            let line = json!({"type": "assistant", "parent_tool_use_id": "toolu_task",
                "agent_id": agent, "message": {"id": "msg_1", "role": "assistant",
                    "content": [{"type": "thinking", "thinking": ""}]}});
            let read = Reader::new().line(&line, 1);
            read.thinking[0].subagent.clone()
        };
        assert_eq!(mark(json!("b1")).as_deref(), Some("b1"));
        assert_eq!(mark(Value::Null).as_deref(), Some("toolu_task"));
    }

    #[test]
    fn i7_the_recorded_stream_gives_five_or_more_steps_of_the_right_provenance() {
        let parsed = read_all(&mut Reader::new(), &recorded());
        let steps = &parsed.steps;
        let describe: Vec<_> = steps
            .iter()
            .map(|s| (s.kind, s.provenance, s.source.as_str()))
            .collect();
        assert!(steps.len() >= 5, "{describe:?}");
        // Two report_step steps: the plan and the verify.
        let reported: Vec<_> = steps.iter().filter(|s| s.source == "report_step").collect();
        assert_eq!(reported.len(), 2);
        assert_eq!(reported[0].kind, "plan");
        assert_eq!(reported[1].kind, "verify");
        assert!(reported.iter().all(|s| s.provenance == Provenance::Claim));
        assert!(reported.iter().all(|s| s.kind_by == KindBy::Agent));
        // The text before the Write call is a decision the agent stated.
        let text = steps
            .iter()
            .find(|s| s.source == "assistant-text")
            .expect("an assistant-text step");
        assert_eq!(text.kind, "decision");
        assert_eq!(text.kind_by, KindBy::Lemon);
        assert!(text.text.starts_with("The shell command was declined"));
        // The denial is a fact.
        let fact = steps
            .iter()
            .find(|s| s.provenance == Provenance::Fact)
            .expect("a fact");
        assert!(
            fact.text.starts_with("You declined Ran printf"),
            "{}",
            fact.text
        );
        // The final message is the done step, its first sentence.
        let done = steps.iter().find(|s| s.kind == "done").expect("done");
        assert_eq!(done.source, "final");
        assert!(done.text.starts_with("I created hello.txt"));
        assert!(done.text.chars().count() <= 200);
        // No step has thinking text, and the same lines read twice by two readers agree.
        assert_eq!(read_all(&mut Reader::new(), &recorded()), parsed);
    }

    #[test]
    fn a_reader_that_leaves_report_step_out_keeps_the_rest() {
        let parsed = read_all(&mut Reader::without_report_step(), &recorded());
        assert!(parsed.steps.iter().all(|s| s.source != "report_step"));
        assert!(parsed.steps.len() >= 3);
    }

    fn assistant(blocks: Value) -> Value {
        json!({"type":"assistant","message":{"id":"m","content":blocks}})
    }

    fn tool(name: &str, input: Value) -> Value {
        assistant(json!([{"type":"tool_use","id":"t","name":name,"input":input}]))
    }

    #[test]
    fn i8_todowrite_calls_give_a_plan_then_status_updates_in_order() {
        let mut reader = Reader::new();
        let todos = |a: &str, b: &str, c: &str| {
            tool(
                "TodoWrite",
                json!({"todos":[
                    {"content":"Read storage","status":a,"activeForm":"Reading storage"},
                    {"content":"Add limits module","status":b,"activeForm":"Adding"},
                    {"content":"Run tests","status":c,"activeForm":"Running"}]}),
            )
        };
        let lines = [
            (todos("in_progress", "pending", "pending"), 1000),
            (todos("completed", "in_progress", "pending"), 2000),
            (todos("completed", "completed", "in_progress"), 3000),
        ];
        let steps = read_all(&mut reader, &lines).steps;
        let shown: Vec<_> = steps
            .iter()
            .map(|s| (s.kind, s.text.as_str(), s.status))
            .collect();
        assert_eq!(
            shown,
            [
                ("plan", "Read storage; Add limits module; Run tests", None),
                ("progress", "Completed: Read storage", Some("completed")),
                (
                    "progress",
                    "Started: Add limits module",
                    Some("in_progress")
                ),
                (
                    "progress",
                    "Completed: Add limits module",
                    Some("completed")
                ),
                ("progress", "Started: Run tests", Some("in_progress")),
            ]
        );
        assert_eq!(steps[0].items.len(), 3);
        assert_eq!(steps[0].items[0].status, "in_progress");
        assert!(
            steps
                .iter()
                .all(|s| s.source == "todo" && s.provenance == Provenance::Claim)
        );
        assert_eq!(steps[1].items[0].text, "Read storage");
        // A prompt starts the next episode: its first TodoWrite is a plan again.
        let again = read_all(
            &mut reader,
            &[
                (
                    json!({"type":"user","message":{"role":"user","content":"Now the docs"}}),
                    4000,
                ),
                (todos("pending", "pending", "pending"), 5000),
            ],
        );
        assert_eq!(again.steps.last().unwrap().kind, "plan");
    }

    /// A call of a task tool and its result, as Claude Code 2.1.358 writes them.
    fn task(name: &str, input: Value, told: &str, data: Value, at: i64) -> [(Value, i64); 2] {
        let id = format!("toolu_{at}");
        let call = assistant(json!([{"type":"tool_use","id":id,"name":name,"input":input}]));
        let result = json!({"type":"user","toolUseResult":data,"message":{"role":"user",
            "content":[{"type":"tool_result","tool_use_id":id,"content":told}]}});
        [(call, at), (result, at + 5)]
    }

    fn created(id: &str, subject: &str, at: i64) -> [(Value, i64); 2] {
        let input = json!({"subject":subject,"description":"d","activeForm":"Doing it"});
        let told = format!("Task #{id} created successfully: {subject}");
        let data = json!({"task":{"id":id,"subject":subject,"description":"d"}});
        task("TaskCreate", input, &told, data, at)
    }

    fn updated(id: &str, status: &str, at: i64) -> [(Value, i64); 2] {
        let input = json!({"taskId":id,"status":status});
        let told = format!("Updated task #{id} status");
        let data = json!({"success":true,"taskId":id,"updatedFields":["status"],
            "statusChange":{"from":"pending","to":status}});
        task("TaskUpdate", input, &told, data, at)
    }

    fn said(text: &str, at: i64) -> [(Value, i64); 1] {
        let message = json!({"role":"user","content":text});
        [(json!({"type":"user","message":message}), at)]
    }

    /// The plan after `steps`, as the store computes it.
    fn plan_of(steps: &[Draft]) -> Vec<(String, &'static str)> {
        let steps: Vec<_> = (0..)
            .zip(steps)
            .map(|(id, step)| plan::PlanStep {
                id,
                at: step.at,
                kind: step.kind.to_owned(),
                items: step.items.clone(),
            })
            .collect();
        let items = plan::compute(&steps);
        items.into_iter().map(|i| (i.text, i.status)).collect()
    }

    #[test]
    fn task_list_tools_give_a_plan_then_updates() {
        let lines = [
            created("1", "Parse the dates", 10),
            created("2", "Write the tests", 20),
            updated("1", "completed", 30),
            updated("2", "deleted", 40),
        ];
        let steps = read_all(&mut Reader::new(), &lines.concat()).steps;
        let shown: Vec<_> = steps
            .iter()
            .map(|s| (s.kind, s.text.as_str(), s.at))
            .collect();
        assert_eq!(
            shown,
            [
                ("plan", "Parse the dates", 15),
                ("progress", "Pending: Write the tests", 25),
                ("progress", "Completed: Parse the dates", 35),
                ("plan", "Parse the dates", 45),
            ]
        );
    }

    #[test]
    fn the_tasks_of_the_next_instruction_go_on_with_their_numbers() {
        let mut reader = Reader::new();
        let mut steps = Vec::new();
        let mut tell = |lines: Vec<(Value, i64)>| {
            steps.extend(read_all(&mut reader, &lines).steps);
            plan_of(&steps)
        };
        tell(said("Plan the midweek", 1).to_vec());
        tell(created("1", "Add Wednesday", 10).to_vec());
        tell(created("2", "Add Thursday", 20).to_vec());
        tell(updated("1", "completed", 30).to_vec());
        let first = tell(updated("2", "completed", 40).to_vec());
        assert!(first.iter().all(|(_, status)| *status == "completed"));
        tell(said("Now the weekend", 50).to_vec());
        tell(created("3", "Add Friday", 60).to_vec());
        tell(created("4", "Add Saturday", 70).to_vec());
        tell(created("5", "Read it again", 80).to_vec());
        tell(updated("3", "in_progress", 90).to_vec());
        tell(updated("3", "completed", 100).to_vec());
        let list = tell(updated("5", "deleted", 110).to_vec());
        let item = |text: &str, status| (text.to_owned(), status);
        assert_eq!(
            list,
            [
                item("Add Friday", "completed"),
                item("Add Saturday", "pending")
            ]
        );
        let list = tell(updated("4", "completed", 120).to_vec());
        assert!(list.iter().all(|(_, status)| *status == "completed"));
    }

    #[test]
    fn a_task_call_counts_when_its_result_says_it_did() {
        let mut reader = Reader::new();
        // The ID stands only in the text of the result, and another task got the number before.
        let mut first = created("7", "Add Friday", 10);
        first[1].0.as_object_mut().unwrap().remove("toolUseResult");
        let mut failed = created("8", "Add Saturday", 20);
        failed[1].0["message"]["content"][0]["is_error"] = json!(true);
        let mut subagents = created("9", "Look through the folder", 30);
        for (line, _) in &mut subagents {
            line["parent_tool_use_id"] = json!("toolu_task");
        }
        let call_alone = created("10", "Add Sunday", 40)[..1].to_vec();
        let of_nobody = updated("99", "completed", 50);
        let mut other_name = updated("7", "completed", 60);
        let input = &mut other_name[0].0["message"]["content"][0]["input"];
        *input = json!({"id": 7, "status": "completed"});
        let lines = [
            &first[..],
            &failed,
            &subagents,
            &call_alone,
            &of_nobody,
            &other_name,
        ];
        let steps = read_all(&mut reader, &lines.concat()).steps;
        let shown: Vec<_> = steps.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(shown, ["Add Friday", "Completed: Add Friday"]);
    }

    #[test]
    fn i9_exit_plan_mode_gives_one_plan_step_with_the_list_lines() {
        let plan = "I will split the work in three.\n\n1. Read the CSV importer\n2. Fix parseDate()\n- Run the tests\n\nThen report.";
        let steps = read_all(
            &mut Reader::new(),
            &[(tool("ExitPlanMode", json!({"plan": plan})), 10)],
        )
        .steps;
        assert_eq!(steps.len(), 1);
        let step = &steps[0];
        assert_eq!((step.kind, step.source.as_str()), ("plan", "exit-plan"));
        let items: Vec<_> = step.items.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(
            items,
            ["Read the CSV importer", "Fix parseDate()", "Run the tests"]
        );
        assert!(
            step.items
                .iter()
                .all(|i| i.status == "pending" && i.source == "exit-plan")
        );
        assert!(step.text.starts_with("I will split the work in three."));
        // A plan with no list is one item holding the whole text.
        let one = read_all(
            &mut Reader::new(),
            &[(
                tool(
                    "ExitPlanMode",
                    json!({"plan": "Rewrite the importer in one pass."}),
                ),
                11,
            )],
        )
        .steps;
        assert_eq!(one[0].items.len(), 1);
        assert_eq!(one[0].items[0].text, "Rewrite the importer in one pass.");
    }

    #[test]
    fn i10_empty_thinking_blocks_deltas_and_token_estimates_give_one_fact_per_message() {
        let mut reader = Reader::new();
        let tokens =
            |n: i64| json!({"type":"system","subtype":"thinking_tokens","estimated_tokens":n});
        let delta = json!({"type":"stream_event","event":{"type":"content_block_delta",
            "delta":{"type":"thinking_delta","thinking":""}}});
        let thinking = |id: &str| json!({"type":"assistant","message":{"id":id,"content":[{"type":"thinking","thinking":"","signature":"s"}]}});
        let parsed = read_all(
            &mut reader,
            &[
                (tokens(50), 1000),
                (tokens(239), 1500),
                (thinking("m1"), 2200),
                // The same message again (another line of it): no second fact.
                (thinking("m1"), 2210),
                (delta.clone(), 3000),
                (tokens(120), 3400),
                (thinking("m2"), 4000),
                // Thinking with no timing at all.
                (thinking("m3"), 9000),
            ],
        );
        assert!(parsed.steps.is_empty(), "thinking is never a step");
        let texts: Vec<_> = parsed.thinking.iter().map(Thinking::text).collect();
        assert_eq!(
            texts,
            [
                "Thinking 1.2 s, about 239 tokens",
                "Thinking 1.0 s, about 120 tokens",
                "Thinking",
            ]
        );
        assert_eq!(parsed.thinking[0].coded().code, "steps.thinking");
        // One token reads in the singular, and the count selects the catalog's plural form.
        let one = Thinking {
            at: 0,
            ms: Some(1200),
            tokens: Some(1),
            key: None,
            subagent: None,
        };
        assert_eq!(one.text(), "Thinking 1.2 s, about 1 token");
        assert_eq!(one.coded().args["count"], 1);
        let only = Thinking { ms: None, ..one };
        assert_eq!(only.text(), "Thinking, about 1 token");
        assert_eq!(only.coded().code, "steps.thinkingTokens");
        assert_eq!(only.coded().args["count"], 1);
        assert_eq!(parsed.thinking[2].coded().code, "steps.thinkingPlain");
    }

    #[test]
    fn a_call_nobody_answered_is_not_the_persons_choice() {
        let away = "LEMON is not running, so nobody can approve this. Open the LEMON app, or end this session.";
        let steps = read_all(
            &mut Reader::new(),
            &[
                (tool("Bash", json!({"command":"npm test\nnpm run lint"})), 1),
                (
                    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t",
                        "is_error":true,"content":away}]},
                        "tool_result_meta":[{"id":"t","permission_decision":{"decision":"reject"}}]}),
                    2,
                ),
            ],
        )
        .steps;
        let shown: Vec<_> = steps.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(shown, ["Not run: LEMON did not answer (npm test)"]);
    }

    /// A `Write` holds a whole file, and a conversation lasts for days.
    #[test]
    fn a_call_is_kept_until_its_result() {
        let mut reader = Reader::new();
        let result = |declined: bool| {
            let mut line = json!({"type":"user","message":{"content":[
                {"type":"tool_result","tool_use_id":"t","is_error":declined,"content":"x"}]}});
            if declined {
                line["tool_result_meta"] =
                    json!([{"id":"t","permission_decision":{"decision":"reject"}}]);
            }
            line
        };
        for declined in [false, true] {
            let call = tool("Write", json!({"file_path":"/work/a.js","content":"text"}));
            read_all(&mut reader, &[(call, 1)]);
            assert_eq!(reader.calls.len(), 1);
            let steps = read_all(&mut reader, &[(result(declined), 2)]).steps;
            assert_eq!(steps.len(), usize::from(declined));
            assert!(reader.calls.is_empty());
        }
    }

    #[test]
    fn the_text_of_a_thinking_block_is_a_claim_of_source_reasoning_beside_its_timing() {
        let thinking = |text: &str| {
            json!({"type":"assistant","thinkingDurationMs":1200,"message":{
            "id":"m1","content":[{"type":"thinking","thinking":text,"signature":"s"}]}})
        };
        let mut reader = Reader::new();
        let parsed = reader.line(
            &thinking("I think the date parsing is the problem. The month key uses UTC. More."),
            5000,
        );
        assert_eq!(parsed.steps.len(), 1);
        let step = &parsed.steps[0];
        assert_eq!(
            (step.kind, step.source.as_str()),
            ("hypothesis", "reasoning")
        );
        assert_eq!(step.provenance, Provenance::Claim);
        assert_eq!(step.kind_by, KindBy::Lemon);
        assert_eq!(
            step.text,
            "I think the date parsing is the problem. The month key uses UTC."
        );
        assert_eq!(parsed.thinking[0].text(), "Thinking 1.2 s");
        // Reasoning in the person's language is one too.
        let korean = Reader::new().line(&thinking("아마 날짜 파싱이 문제일 겁니다."), 5000);
        assert_eq!(korean.steps[0].kind, "hypothesis");
        // The text of a block is no claim about the next call: that is the text block's.
        let empty = Reader::new().line(&thinking(""), 5000);
        assert!(empty.steps.is_empty());
        assert_eq!(empty.thinking[0].text(), "Thinking 1.2 s");
    }

    #[test]
    fn a_denial_by_text_alone_and_a_final_message_with_no_result_line() {
        let mut reader = Reader::new();
        let steps = read_all(
            &mut reader,
            &[
                (tool("Edit", json!({"file_path":"/work/a.ts"})), 1),
                (
                    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t",
                        "is_error":true,"content":"The person declined this edit."}]}}),
                    2,
                ),
                (assistant(json!([{"type":"text","text":"I did not change a.ts. Anything else?"}])), 3),
                (json!({"type":"user","message":{"role":"user","content":"Try b.ts instead"}}), 4),
            ],
        )
        .steps;
        let shown: Vec<_> = steps
            .iter()
            .map(|s| (s.kind, s.text.as_str(), s.provenance))
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "blocked",
                    "You declined Edited /work/a.ts",
                    Provenance::Fact
                ),
                ("done", "I did not change a.ts.", Provenance::Claim),
            ]
        );
    }

    #[test]
    fn text_with_no_tool_call_after_it_and_short_text_are_not_claims() {
        let steps = read_all(
            &mut Reader::new(),
            &[
                (assistant(json!([{"type":"text","text":"Ok."},{"type":"tool_use","id":"a","name":"Read","input":{}}])), 1),
                (assistant(json!([{"type":"text","text":"Reading the config file now."}])), 2),
                (json!({"type":"result","subtype":"error_during_execution","is_error":true}), 3),
            ],
        )
        .steps;
        assert!(steps.is_empty(), "{steps:?}");
    }
}
